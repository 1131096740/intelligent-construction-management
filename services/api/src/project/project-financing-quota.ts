import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException
} from "@nestjs/common";
import { Prisma, type ProjectFinancingQuota } from "@prisma/client";
import { canPerform } from "@jiangkong/shared-domain";
import { snapshotApprovalSignature } from "../approval/approval-signature-snapshot";
import { assertCanWithdrawApprovalInstanceBeforeFirstApproval } from "../approval/approval-withdrawal-guard";
import { prepareDeferredOutOfTxPasswordCheck } from "../auth/password-crypto";
import { withSerializableRetry } from "../database/serializable-transaction";
import {
  acquireFileBusinessBindingTransactionLock,
  hasAnyBusinessFileBinding
} from "../file/file-business-binding";
import { dbMoneyToBigInt, moneyCentsToApi } from "../money/decimal-money";
import type {
  AbandonProjectQuotaDto,
  ResubmitProjectFinancingQuotaDto,
  UpdateProjectFinancingQuotaDraftDto,
  WithdrawProjectQuotaDto
} from "./dto/project-quota-draft.dto";
import type { RequestProjectFinancingQuotaDto } from "./dto/request-project-financing-quota.dto";
import type { TerminateProjectFinancingQuotaDto } from "./dto/terminate-project-financing-quota.dto";
import {
  assertProjectFinancingQuotaApprovalLifecycle,
  indexProjectFinancingQuotaApprovalInstances,
  PROJECT_FINANCING_QUOTA_SERIAL_APPROVAL_NODES
} from "./project-financing-quota-approval";
import {
  loadActorRoleKeys,
  normalizePositiveMoneyCents,
  type ProjectDependencies,
  requiredTrimmed
} from "./project-common";
import {
  assertProjectFinancingQuotaTerminationReplay,
  financingQuotaLifecycleToken,
  isLowercaseSha256,
  isProjectFinancingQuotaRequestIdempotencyConflict,
  isProjectFinancingQuotaReviewConcurrencyConflict,
  isProjectFinancingQuotaTerminationActionIdConflict,
  lockActiveProjectForFinancingQuotaMutation,
  lockProjectFinancingQuotaApprovalInstances,
  lockProjectFinancingQuotaAttachment,
  lockProjectFinancingQuotaForReview,
  normalizeLowercaseSha256,
  normalizeUuidV4,
  parseProjectFinancingQuotaValidUntil,
  projectFinancingQuotaRequestFingerprint,
  projectFinancingQuotaRequestReceipt,
  projectFinancingQuotaTerminationReceipt,
  projectFinancingQuotaTerminationRequestFingerprint
} from "./project-financing-quota-lifecycle";

export async function requestProjectFinancingQuota(
  deps: Pick<ProjectDependencies, "approvalNotifications" | "audit" | "prisma">,
  projectId: string,
  actorUserId: string,
  input: RequestProjectFinancingQuotaDto
) {
  const amountCents = normalizePositiveMoneyCents(
    input.amountCents,
    "项目垫资额度金额必须大于零"
  );
  const reason = requiredTrimmed(input.reason, "项目垫资额度申请原因必填");
  const validUntil = input.validUntil === undefined
    ? null
    : parseProjectFinancingQuotaValidUntil(
        input.validUntil,
        "项目垫资额度有效期无效"
      );
  const attachmentFileId = requiredTrimmed(
    input.attachmentFileId,
    "项目垫资额度附件必填"
  );
  const idempotencyKey = normalizeUuidV4(
    input.idempotencyKey,
    "项目垫资申请幂等键必须是 UUID"
  );
  const normalizedRequest = {
    projectId,
    actorUserId,
    amountCents,
    reason,
    validUntil,
    attachmentFileId,
    idempotencyKey
  };

  let noticeQueued = false;
  try {
    const result = await deps.prisma.$transaction(async (tx) => {
      const requestedByRoleKey = await requireProjectFinancingQuotaRequester(
        tx,
        projectId,
        actorUserId
      );
      const replay = await tx.projectFinancingQuota.findUnique({
        where: { requestIdempotencyKey: idempotencyKey }
      });
      if (replay) {
        return toProjectFinancingQuotaRequestReplay(
          tx,
          replay,
          normalizedRequest
        );
      }

      await acquireFileBusinessBindingTransactionLock(tx);
      const replayAfterFileBindingLock =
        await tx.projectFinancingQuota.findUnique({
          where: { requestIdempotencyKey: idempotencyKey }
        });
      if (replayAfterFileBindingLock) {
        return toProjectFinancingQuotaRequestReplay(
          tx,
          replayAfterFileBindingLock,
          normalizedRequest
        );
      }

      if (validUntil && validUntil.getTime() <= Date.now()) {
        throw new BadRequestException(
          "项目垫资额度有效期必须晚于当前时间"
        );
      }

      const file = await lockProjectFinancingQuotaAttachment(
        tx,
        attachmentFileId
      );
      if (!file) {
        throw new NotFoundException("项目垫资额度附件不存在");
      }
      if (file.uploadedByUserId !== actorUserId) {
        throw new BadRequestException(
          "项目垫资额度附件必须由申请人本人上传"
        );
      }
      if (file.storageStatus !== "active") {
        throw new BadRequestException("项目垫资额度附件尚未完成存储");
      }
      if (!isLowercaseSha256(file.contentSha256)) {
        throw new BadRequestException(
          "项目垫资额度附件缺少有效 SHA-256"
        );
      }
      if (await hasAnyBusinessFileBinding(tx, [attachmentFileId])) {
        throw new ConflictException("项目垫资额度附件已绑定其他业务事实");
      }

      const attachmentFileSha256Snapshot = file.contentSha256;
      const requestFingerprint = projectFinancingQuotaRequestFingerprint({
        projectId,
        actorUserId,
        requestedByRoleKey,
        amountCents: moneyCentsToApi(amountCents),
        reason,
        validUntil: validUntil?.toISOString() ?? null,
        attachmentFileId,
        attachmentFileSha256Snapshot
      });
      const quota = await tx.projectFinancingQuota.create({
        data: {
          projectId,
          amountCents,
          reason,
          validUntil,
          attachmentFileId,
          attachmentFileSha256Snapshot,
          requestedByUserId: actorUserId,
          requestedByRoleKey,
          requestIdempotencyKey: idempotencyKey,
          requestFingerprint,
          status: "approval_pending"
        }
      });

      const round = await tx.approvalInstance.create({
        data: {
          flowType: "project_financing_quota.approve",
          businessType: "project_financing_quota",
          businessId: quota.id,
          status: "in_progress",
          currentNodeIndex: 0,
          frozenNodes:
            PROJECT_FINANCING_QUOTA_SERIAL_APPROVAL_NODES as unknown as Prisma.InputJsonValue,
          applicantUserId: actorUserId
        }
      });

      await deps.audit.record(tx, {
        actorUserId,
        action: "project.financing_quota.request",
        businessType: "project_financing_quota",
        businessId: quota.id,
        metadata: {
          projectId,
          amountCents: moneyCentsToApi(amountCents),
          validUntil: validUntil?.toISOString() ?? null,
          attachmentFileId,
          attachmentFileSha256Snapshot,
          requestedByRoleKey,
          requestIdempotencyKey: idempotencyKey,
          requestFingerprint
        }
      });

      noticeQueued = await deps.approvalNotifications?.queue(tx, round.id, actorUserId) ?? false;
      return projectFinancingQuotaRequestReceipt(quota, "created");
    });
    if (noticeQueued) void deps.approvalNotifications?.afterCommit();
    return result;
  } catch (error) {
    if (!isProjectFinancingQuotaRequestIdempotencyConflict(error)) throw error;
    return deps.prisma.$transaction(async (tx) => {
      await requireProjectFinancingQuotaRequester(
        tx,
        projectId,
        actorUserId
      );
      const replay = await tx.projectFinancingQuota.findUnique({
        where: { requestIdempotencyKey: idempotencyKey }
      });
      if (!replay) {
        throw new ConflictException(
          "项目垫资额度申请发生并发冲突，请刷新后重试"
        );
      }
      return toProjectFinancingQuotaRequestReplay(
        tx,
        replay,
        normalizedRequest
      );
    });
  }
}

async function requireProjectFinancingQuotaRequester(
  tx: Prisma.TransactionClient,
  projectId: string,
  actorUserId: string
): Promise<"finance_director" | "finance_accountant"> {
  const project = await lockActiveProjectForFinancingQuotaMutation(tx, projectId);
  if (!project) {
    throw new NotFoundException("项目不存在或已停用");
  }
  const activeUser = await tx.user.findFirst({
    where: { id: actorUserId, isActive: true },
    select: { id: true }
  });
  if (!activeUser) {
    throw new ForbiddenException("当前账号已停用或不存在");
  }
  const actorRoleKeys = await loadActorRoleKeys(
    tx,
    actorUserId,
    projectId
  );
  if (!canPerform("project.financing_quota.request", actorRoleKeys)) {
    throw new ForbiddenException(
      "只有财务人员或财务主管可以申请项目垫资额度"
    );
  }
  return actorRoleKeys.includes("finance_director")
    ? "finance_director"
    : "finance_accountant";
}

async function toProjectFinancingQuotaRequestReplay(
  tx: Prisma.TransactionClient,
  quota: ProjectFinancingQuota,
  request: {
    projectId: string;
    actorUserId: string;
    amountCents: bigint;
    reason: string;
    validUntil: Date | null;
    attachmentFileId: string;
    idempotencyKey: string;
  }
) {
  if (
    quota.projectId !== request.projectId ||
    quota.requestedByUserId !== request.actorUserId ||
    quota.requestIdempotencyKey !== request.idempotencyKey ||
    quota.amountCents !== request.amountCents ||
    quota.reason !== request.reason ||
    quota.validUntil?.toISOString() !== request.validUntil?.toISOString() ||
    quota.attachmentFileId !== request.attachmentFileId ||
    (quota.requestedByRoleKey !== "finance_staff" &&
      quota.requestedByRoleKey !== "finance_accountant" &&
      quota.requestedByRoleKey !== "finance_director") ||
    !isLowercaseSha256(quota.attachmentFileSha256Snapshot)
  ) {
    throw new ConflictException("项目垫资额度申请幂等键与已有事实不一致");
  }
  const expectedFingerprint = projectFinancingQuotaRequestFingerprint({
    projectId: request.projectId,
    actorUserId: request.actorUserId,
    requestedByRoleKey: quota.requestedByRoleKey,
    amountCents: moneyCentsToApi(request.amountCents),
    reason: request.reason,
    validUntil: request.validUntil?.toISOString() ?? null,
    attachmentFileId: request.attachmentFileId,
    attachmentFileSha256Snapshot: quota.attachmentFileSha256Snapshot
  });
  if (quota.requestFingerprint !== expectedFingerprint) {
    throw new ConflictException("项目垫资额度申请幂等键与已有事实不一致");
  }
  const approvalInstances = await tx.approvalInstance.findMany({
    where: {
      businessType: "project_financing_quota",
      flowType: "project_financing_quota.approve",
      businessId: quota.id
    },
    orderBy: [{ createdAt: "desc" }, { id: "asc" }]
  });
  const approvalByQuotaId = indexProjectFinancingQuotaApprovalInstances(
    approvalInstances
  );
  assertProjectFinancingQuotaApprovalLifecycle(
    quota,
    approvalByQuotaId.get(quota.id)
  );
  return projectFinancingQuotaRequestReceipt(quota, "replayed");
}

export async function terminateProjectFinancingQuota(
  deps: Pick<ProjectDependencies, "audit" | "auth" | "funding" | "prisma">,
  projectId: string,
  quotaId: string,
  actorUserId: string,
  input: TerminateProjectFinancingQuotaDto
) {
  const actionId = normalizeUuidV4(
    input.actionId,
    "项目垫资额度终止 actionId 必须是 UUIDv4"
  );
  const expectedLifecycleToken = normalizeLowercaseSha256(
    input.expectedLifecycleToken,
    "项目垫资额度终止生命周期令牌无效"
  );
  const reason = requiredTrimmed(
    input.reason,
    "请填写项目垫资额度终止原因"
  );
  if (Array.from(reason).length > 500) {
    throw new BadRequestException(
      "项目垫资额度终止原因不能超过 500 个字符"
    );
  }
  const confirmationPassword = input.confirmationPassword;
  if (
    typeof confirmationPassword !== "string" ||
    confirmationPassword.trim().length === 0
  ) {
    throw new BadRequestException(
      "项目垫资额度终止需要当前登录密码确认"
    );
  }
  if (Array.from(confirmationPassword).length > 256) {
    throw new BadRequestException("当前登录密码格式不正确");
  }
  if (!deps.auth) {
    throw new Error("项目垫资额度终止缺少身份确认服务");
  }
  const requestFingerprint = projectFinancingQuotaTerminationRequestFingerprint({
    actionId,
    projectId,
    quotaId,
    actorUserId,
    expectedLifecycleToken,
    reason
  });

  let skipPasswordForReplay = false;
  if (
    typeof (deps.prisma as unknown as { project?: { findFirst?: unknown } })?.project?.findFirst === "function" &&
    typeof (deps.prisma as unknown as { projectFinancingQuota?: { findFirst?: unknown } })?.projectFinancingQuota?.findFirst === "function" &&
    typeof (deps.prisma as unknown as { userPosition?: { findMany?: unknown } })?.userPosition?.findMany === "function"
  ) {
    const project = await deps.prisma.project.findFirst({
      where: { id: projectId, isActive: true },
      select: { id: true }
    });
    if (project === null) {
      throw new NotFoundException("项目不存在或已停用");
    }
    const quota = await deps.prisma.projectFinancingQuota.findFirst({
      where: { id: quotaId, projectId }
    });
    if (quota === null) {
      throw new NotFoundException("项目垫资额度不存在");
    }
    if (quota) {
      const actorRoleKeys = await loadActorRoleKeys(
        deps.prisma as unknown as Prisma.TransactionClient,
        actorUserId,
        projectId
      );
      if (!actorRoleKeys.includes("finance_director")) {
        throw new ForbiddenException("只有财务主管可以终止项目垫资额度");
      }
      if (quota.terminationActionId) {
        assertProjectFinancingQuotaTerminationReplay(quota, {
          actionId,
          projectId,
          quotaId,
          actorUserId,
          requestFingerprint,
          reason
        });
        skipPasswordForReplay = true;
      } else if (quota.status === "terminated") {
        throw new ConflictException("历史项目垫资额度终止事实缺少耐久 actionId，不能自动重放");
      } else if (quota.status !== "approved") {
        throw new ConflictException("只有已批准的项目垫资额度可以终止");
      }
    }
  }

  const verifyPasswordInTx = skipPasswordForReplay
    ? null
    : await prepareDeferredOutOfTxPasswordCheck(
        deps.auth,
        actorUserId,
        confirmationPassword,
        { passTxToLegacyMock: true }
      );

  try {
    return await withSerializableRetry(deps.prisma, async (tx) => {
      const project = await lockActiveProjectForFinancingQuotaMutation(
        tx,
        projectId
      );
      if (!project) {
        throw new NotFoundException("项目不存在或已停用");
      }
      const quota = await lockProjectFinancingQuotaForReview(
        tx,
        projectId,
        quotaId
      );
      if (!quota) {
        throw new NotFoundException("项目垫资额度不存在");
      }
      const approvalInstances =
        await lockProjectFinancingQuotaApprovalInstances(tx, quotaId);
      const approvalByQuotaId = indexProjectFinancingQuotaApprovalInstances(
        approvalInstances
      );
      const { instance: approval } =
        assertProjectFinancingQuotaApprovalLifecycle(
          quota,
          approvalByQuotaId.get(quota.id)
        );

      const actorRoleKeys = await loadActorRoleKeys(
        tx,
        actorUserId,
        projectId
      );
      if (!actorRoleKeys.includes("finance_director")) {
        throw new ForbiddenException(
          "只有财务主管可以终止项目垫资额度"
        );
      }

      if (quota.terminationActionId) {
        assertProjectFinancingQuotaTerminationReplay(quota, {
          actionId,
          projectId,
          quotaId,
          actorUserId,
          requestFingerprint,
          reason
        });
        return projectFinancingQuotaTerminationReceipt({
          kind: "replayed",
          actionId,
          projectId,
          quotaId
        });
      }
      if (verifyPasswordInTx) {
        await verifyPasswordInTx(tx);
      } else {
        await deps.auth!.confirmPassword(actorUserId, confirmationPassword, tx);
      }
      if (quota.status === "terminated") {
        throw new ConflictException(
          "历史项目垫资额度终止事实缺少耐久 actionId，不能自动重放"
        );
      }
      if (quota.status !== "approved") {
        throw new ConflictException(
          "只有已批准的项目垫资额度可以终止"
        );
      }
      if (approval.status !== "approved") {
        throw new ConflictException(
          "项目垫资额度审批生命周期不完整"
        );
      }
      const { allocationSummary } =
        await deps.funding.assertPersistedProjectFundingLedgerCoverage(
          tx,
          projectId
        );
      const amountCents = dbMoneyToBigInt(
        quota.amountCents,
        "项目垫资额度"
      );
      const netUsedAmountCents =
        allocationSummary.netUsedBySource.get(
          `financing_quota:${quota.id}`
        ) ?? 0n;
      if (
        netUsedAmountCents < 0n ||
        netUsedAmountCents > amountCents
      ) {
        throw new ConflictException(
          "项目垫资额度占用事实不完整，请先核对资金账本"
        );
      }
      if (
        financingQuotaLifecycleToken(
          quota,
          approval,
          netUsedAmountCents
        ) !== expectedLifecycleToken
      ) {
        throw new ConflictException(
          "项目垫资额度终止事实已变化，请刷新后重试"
        );
      }
      const signature = await snapshotApprovalSignature(tx, actorUserId, {
        required: true
      });
      if (!isLowercaseSha256(signature.sha256)) {
        throw new ConflictException(
          "项目垫资额度终止签名 SHA-256 无效"
        );
      }
      const remainingAmountCents = amountCents - netUsedAmountCents;
      const terminatedAt = new Date();
      const updated = await tx.projectFinancingQuota.updateMany({
        where: {
          id: quota.id,
          projectId,
          status: "approved",
          updatedAt: quota.updatedAt,
          terminatedAt: null,
          terminatedByUserId: null,
          terminationReason: null,
          terminationSignatureFileId: null,
          terminationSignatureSha256: null,
          terminationSignatureVersionId: null,
          terminationActionId: null,
          terminationRequestFingerprint: null
        },
        data: {
          status: "terminated",
          terminatedAt,
          terminatedByUserId: actorUserId,
          terminationReason: reason,
          terminationSignatureFileId: signature.fileId,
          terminationSignatureSha256: signature.sha256,
          terminationSignatureVersionId: signature.versionId,
          terminationActionId: actionId,
          terminationRequestFingerprint: requestFingerprint
        }
      });
      if (updated.count !== 1) {
        throw new ConflictException(
          "项目垫资额度终止事实已变化，请刷新后重试"
        );
      }
      await deps.audit.record(tx, {
        actorUserId,
        action: "project.financing_quota.terminate",
        businessType: "project_financing_quota",
        businessId: quota.id,
        metadata: {
          actionId,
          projectId,
          quotaId,
          approvalInstanceId: approval.id,
          expectedLifecycleToken,
          requestFingerprint,
          fromStatus: quota.status,
          toStatus: "terminated",
          reason,
          terminatedAt: terminatedAt.toISOString(),
          netUsedAmountCents: moneyCentsToApi(netUsedAmountCents),
          remainingAmountCents: moneyCentsToApi(remainingAmountCents),
          terminationSignatureFileId: signature.fileId,
          terminationSignatureSha256: signature.sha256,
          terminationSignatureVersionId: signature.versionId
        }
      });
      return projectFinancingQuotaTerminationReceipt({
        kind: "applied",
        actionId,
        projectId,
        quotaId
      });
    }, { label: "project_financing_quota.terminate", rethrowRawOnExhausted: true });
  } catch (error) {
    if (isProjectFinancingQuotaReviewConcurrencyConflict(error)) {
      throw new ConflictException(
        "项目垫资额度终止发生并发冲突，请刷新后重试"
      );
    }
    if (isProjectFinancingQuotaTerminationActionIdConflict(error)) {
      throw new ConflictException(
        "项目垫资额度终止 actionId 已被其他额度使用"
      );
    }
    throw error;
  }
}

export async function withdrawProjectFinancingQuota(
  deps: Pick<ProjectDependencies, "audit" | "prisma">,
  projectId: string,
  quotaId: string,
  actorUserId: string,
  input: WithdrawProjectQuotaDto = {}
) {
  const reason = input?.reason?.trim() || null;
  return deps.prisma.$transaction(async (tx) => {
    const project = await lockActiveProjectForFinancingQuotaMutation(tx, projectId);
    if (!project) {
      throw new NotFoundException("项目不存在或已停用");
    }
    const quota = await lockProjectFinancingQuotaForReview(tx, projectId, quotaId);
    if (!quota) {
      throw new NotFoundException("项目垫资额度不存在");
    }
    if (quota.status !== "approval_pending") {
      throw new ConflictException("当前项目垫资额度状态不可撤回");
    }
    if (quota.requestedByUserId !== actorUserId) {
      throw new ForbiddenException("只有发起人可以撤回项目垫资额度审批");
    }
    const approvalInstances = await lockProjectFinancingQuotaApprovalInstances(tx, quota.id);
    const activeInstance = approvalInstances.find(
      (item) => item.status === "in_progress" || item.status === "approval_pending"
    );
    if (!activeInstance) {
      throw new ConflictException("项目垫资额度审批实例不存在或已结束");
    }
    await assertCanWithdrawApprovalInstanceBeforeFirstApproval(tx, activeInstance);

    await tx.approvalInstance.update({
      where: { id: activeInstance.id },
      data: { status: "withdrawn" }
    });
    await tx.approvalActionLog.create({
      data: {
        approvalInstanceId: activeInstance.id,
        actorUserId,
        action: "withdraw",
        comment: reason,
        metadata: {
          nodeIndex: 0,
          projectId,
          quotaId: quota.id
        } as Prisma.InputJsonValue
      }
    });
    const updated = await tx.projectFinancingQuota.update({
      where: { id: quota.id },
      data: { status: "draft" }
    });
    await deps.audit.record(tx, {
      actorUserId,
      action: "project.financing_quota.withdraw",
      businessType: "project_financing_quota",
      businessId: quota.id,
      metadata: {
        projectId,
        approvalInstanceId: activeInstance.id,
        reason
      }
    });
    return {
      id: updated.id,
      projectId: updated.projectId,
      status: updated.status,
      approvalInstanceId: activeInstance.id
    };
  });
}

export async function updateProjectFinancingQuotaDraft(
  deps: Pick<ProjectDependencies, "audit" | "prisma">,
  projectId: string,
  quotaId: string,
  actorUserId: string,
  input: UpdateProjectFinancingQuotaDraftDto
) {
  const amountCents = normalizePositiveMoneyCents(
    input.amountCents,
    "项目垫资额度金额必须大于零"
  );
  const reason = requiredTrimmed(input.reason, "项目垫资额度申请原因必填");
  const validUntil =
    input.validUntil === undefined || input.validUntil === null || input.validUntil === ""
      ? null
      : parseProjectFinancingQuotaValidUntil(
          input.validUntil,
          "项目垫资额度有效期无效"
        );
  return deps.prisma.$transaction(async (tx) => {
    const project = await lockActiveProjectForFinancingQuotaMutation(tx, projectId);
    if (!project) {
      throw new NotFoundException("项目不存在或已停用");
    }
    const quota = await lockProjectFinancingQuotaForReview(tx, projectId, quotaId);
    if (!quota) {
      throw new NotFoundException("项目垫资额度不存在");
    }
    if (quota.status !== "draft") {
      throw new ConflictException("只有草稿状态的项目垫资额度可以编辑");
    }
    if (quota.requestedByUserId !== actorUserId) {
      throw new ForbiddenException("只有发起人可以编辑项目垫资额度草稿");
    }
    if (validUntil && validUntil.getTime() <= Date.now()) {
      throw new BadRequestException("项目垫资额度有效期必须晚于当前时间");
    }

    let attachmentFileId = quota.attachmentFileId;
    let attachmentFileSha256Snapshot = quota.attachmentFileSha256Snapshot ?? "";
    const nextFileId = input.attachmentFileId?.trim();
    if (nextFileId && nextFileId !== quota.attachmentFileId) {
      await acquireFileBusinessBindingTransactionLock(tx);
      const file = await lockProjectFinancingQuotaAttachment(tx, nextFileId);
      if (!file) throw new NotFoundException("项目垫资额度附件不存在");
      if (file.uploadedByUserId !== actorUserId) {
        throw new BadRequestException("项目垫资额度附件必须由申请人本人上传");
      }
      if (file.storageStatus !== "active") {
        throw new BadRequestException("项目垫资额度附件尚未完成存储");
      }
      if (!isLowercaseSha256(file.contentSha256)) {
        throw new BadRequestException("项目垫资额度附件缺少有效 SHA-256");
      }
      if (await hasAnyBusinessFileBinding(tx, [nextFileId])) {
        throw new ConflictException("项目垫资额度附件已绑定其他业务事实");
      }
      attachmentFileId = nextFileId;
      attachmentFileSha256Snapshot = file.contentSha256;
    }

    const requestedByRoleKey =
      quota.requestedByRoleKey === "finance_director" ||
      quota.requestedByRoleKey === "finance_accountant" ||
      quota.requestedByRoleKey === "finance_staff"
        ? quota.requestedByRoleKey
        : "finance_accountant";
    const requestFingerprint = projectFinancingQuotaRequestFingerprint({
      projectId,
      actorUserId,
      requestedByRoleKey,
      amountCents: moneyCentsToApi(amountCents),
      reason,
      validUntil: validUntil?.toISOString() ?? null,
      attachmentFileId,
      attachmentFileSha256Snapshot
    });

    const updated = await tx.projectFinancingQuota.update({
      where: { id: quota.id },
      data: {
        amountCents,
        reason,
        validUntil,
        attachmentFileId,
        attachmentFileSha256Snapshot: attachmentFileSha256Snapshot || quota.attachmentFileSha256Snapshot,
        requestFingerprint
      }
    });
    await deps.audit.record(tx, {
      actorUserId,
      action: "project.financing_quota.draft_update",
      businessType: "project_financing_quota",
      businessId: quota.id,
      metadata: {
        projectId,
        amountCents: moneyCentsToApi(amountCents),
        reason,
        validUntil: validUntil?.toISOString() ?? null,
        attachmentFileId
      }
    });
    return {
      id: updated.id,
      projectId: updated.projectId,
      status: updated.status,
      amountCents: moneyCentsToApi(dbMoneyToBigInt(updated.amountCents, "项目垫资额度")),
      reason: updated.reason,
      validUntil: updated.validUntil?.toISOString() ?? null
    };
  });
}

export async function resubmitProjectFinancingQuota(
  deps: Pick<ProjectDependencies, "approvalNotifications" | "audit" | "prisma">,
  projectId: string,
  quotaId: string,
  actorUserId: string,
  input: ResubmitProjectFinancingQuotaDto = {}
) {
  let noticeQueued = false;
  const result = await deps.prisma.$transaction(async (tx) => {
    const project = await lockActiveProjectForFinancingQuotaMutation(tx, projectId);
    if (!project) {
      throw new NotFoundException("项目不存在或已停用");
    }
    const quota = await lockProjectFinancingQuotaForReview(tx, projectId, quotaId);
    if (!quota) {
      throw new NotFoundException("项目垫资额度不存在");
    }
    if (quota.status !== "draft") {
      throw new ConflictException("只有草稿状态的项目垫资额度可以重新提交");
    }
    if (quota.requestedByUserId !== actorUserId) {
      throw new ForbiddenException("只有发起人可以重新提交项目垫资额度");
    }

    const amountCents =
      input.amountCents !== undefined
        ? normalizePositiveMoneyCents(input.amountCents, "项目垫资额度金额必须大于零")
        : dbMoneyToBigInt(quota.amountCents, "项目垫资额度");
    const reason =
      input.reason !== undefined
        ? requiredTrimmed(input.reason, "项目垫资额度申请原因必填")
        : quota.reason;
    const validUntil =
      input.validUntil === undefined
        ? quota.validUntil
        : input.validUntil === null || input.validUntil === ""
          ? null
          : parseProjectFinancingQuotaValidUntil(input.validUntil, "项目垫资额度有效期无效");
    if (validUntil && validUntil.getTime() <= Date.now()) {
      throw new BadRequestException("项目垫资额度有效期必须晚于当前时间");
    }

    let attachmentFileId = quota.attachmentFileId;
    let attachmentFileSha256Snapshot = quota.attachmentFileSha256Snapshot ?? "";
    const nextFileId = input.attachmentFileId?.trim();
    if (nextFileId && nextFileId !== quota.attachmentFileId) {
      await acquireFileBusinessBindingTransactionLock(tx);
      const file = await lockProjectFinancingQuotaAttachment(tx, nextFileId);
      if (!file) throw new NotFoundException("项目垫资额度附件不存在");
      if (file.uploadedByUserId !== actorUserId) {
        throw new BadRequestException("项目垫资额度附件必须由申请人本人上传");
      }
      if (file.storageStatus !== "active") {
        throw new BadRequestException("项目垫资额度附件尚未完成存储");
      }
      if (!isLowercaseSha256(file.contentSha256)) {
        throw new BadRequestException("项目垫资额度附件缺少有效 SHA-256");
      }
      if (await hasAnyBusinessFileBinding(tx, [nextFileId])) {
        throw new ConflictException("项目垫资额度附件已绑定其他业务事实");
      }
      attachmentFileId = nextFileId;
      attachmentFileSha256Snapshot = file.contentSha256;
    }

    const requestedByRoleKey =
      quota.requestedByRoleKey === "finance_director" ||
      quota.requestedByRoleKey === "finance_accountant" ||
      quota.requestedByRoleKey === "finance_staff"
        ? quota.requestedByRoleKey
        : "finance_accountant";
    const requestFingerprint = projectFinancingQuotaRequestFingerprint({
      projectId,
      actorUserId,
      requestedByRoleKey,
      amountCents: moneyCentsToApi(amountCents),
      reason,
      validUntil: validUntil?.toISOString() ?? null,
      attachmentFileId,
      attachmentFileSha256Snapshot
    });

    const updated = await tx.projectFinancingQuota.update({
      where: { id: quota.id },
      data: {
        status: "approval_pending",
        amountCents,
        reason,
        validUntil,
        attachmentFileId,
        attachmentFileSha256Snapshot: attachmentFileSha256Snapshot || quota.attachmentFileSha256Snapshot,
        requestFingerprint
      }
    });
    const round = await tx.approvalInstance.create({
      data: {
        flowType: "project_financing_quota.approve",
        businessType: "project_financing_quota",
        businessId: quota.id,
        status: "in_progress",
        currentNodeIndex: 0,
        frozenNodes:
          PROJECT_FINANCING_QUOTA_SERIAL_APPROVAL_NODES as unknown as Prisma.InputJsonValue,
        applicantUserId: actorUserId
      }
    });
    await deps.audit.record(tx, {
      actorUserId,
      action: "project.financing_quota.resubmit",
      businessType: "project_financing_quota",
      businessId: quota.id,
      metadata: {
        projectId,
        approvalInstanceId: round.id,
        amountCents: moneyCentsToApi(amountCents),
        reason,
        validUntil: validUntil?.toISOString() ?? null,
        attachmentFileId
      }
    });
    noticeQueued = (await deps.approvalNotifications?.queue(tx, round.id, actorUserId)) ?? false;
    return {
      id: updated.id,
      projectId: updated.projectId,
      status: updated.status,
      approvalInstanceId: round.id
    };
  });
  if (noticeQueued) void deps.approvalNotifications?.afterCommit();
  return result;
}

export async function abandonProjectFinancingQuota(
  deps: Pick<ProjectDependencies, "audit" | "prisma">,
  projectId: string,
  quotaId: string,
  actorUserId: string,
  input: AbandonProjectQuotaDto = {}
) {
  const reason = input?.reason?.trim() || null;
  return deps.prisma.$transaction(async (tx) => {
    const project = await lockActiveProjectForFinancingQuotaMutation(tx, projectId);
    if (!project) {
      throw new NotFoundException("项目不存在或已停用");
    }
    const quota = await lockProjectFinancingQuotaForReview(tx, projectId, quotaId);
    if (!quota) {
      throw new NotFoundException("项目垫资额度不存在");
    }
    if (quota.status !== "draft") {
      throw new ConflictException("只有草稿状态的项目垫资额度可以放弃");
    }
    if (quota.requestedByUserId !== actorUserId) {
      throw new ForbiddenException("只有发起人可以放弃项目垫资额度草稿");
    }
    const updated = await tx.projectFinancingQuota.update({
      where: { id: quota.id },
      data: { status: "abandoned" }
    });
    await deps.audit.record(tx, {
      actorUserId,
      action: "project.financing_quota.abandon",
      businessType: "project_financing_quota",
      businessId: quota.id,
      metadata: {
        projectId,
        reason
      }
    });
    return {
      id: updated.id,
      projectId: updated.projectId,
      status: updated.status
    };
  });
}
