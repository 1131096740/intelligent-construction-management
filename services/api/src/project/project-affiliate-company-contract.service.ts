import { upwardAmountRevisions } from "../contract-ledger/upward-contract-amount.service";
import { lockMasterDataRow } from "../master-data/master-data-lifecycle";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
  Optional
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
  isUpwardContractTypeKey,
  normalizeContractTypeKey,
  type RoleKey,
  type UpwardContractTypeKey
} from "@jiangkong/shared-domain";
import { createHash, randomUUID } from "node:crypto";
import { AuditService } from "../audit/audit.service";
import {
  IndependentRejectionNotificationService,
  loadActiveRoleHolderUserIds
} from "../approval/independent-rejection-notification.service";
import { snapshotApprovalSignature } from "../approval/approval-signature-snapshot";
import { AuthService } from "../auth/auth.service";
import { prepareDeferredOutOfTxPasswordCheck } from "../auth/password-crypto";
import { PrismaService } from "../database/prisma.service";
import { isPostgresSerializationFailure } from "./project-operating-constraint";
import {
  acquireFileBusinessBindingTransactionLock,
  hasNonReceiptBusinessFileBinding
} from "../file/file-business-binding";
import type { ConfirmProjectAffiliateBusinessFactDto } from "./dto/confirm-project-affiliate-business-fact.dto";
import type { RecordProjectAffiliateCompanyContractDto } from "./dto/record-project-affiliate-company-contract.dto";
import {
  resolveCurrentProjectAffiliate,
  SELF_OPERATED_NO_EXTERNAL_AFFILIATE_MESSAGE
} from "./project-affiliate-subject";

type AffiliateCompanyContractRow = {
  id: string;
  projectId: string;
  contractType?: string;
  contractReference: string;
  contractName: string;
  signedAt: Date;
  rightsObligationsSummary: string;
  amountNature?: string;
  amountCents?: bigint | null;
  affiliateAssignmentId: string;
  affiliateBusinessPartyVersionId: string;
  affiliateNameSnapshot: string;
  affiliateCreditCodeSnapshot: string | null;
  companyEntityId: string;
  companyEntityVersionId: string;
  companyEntityNameSnapshot: string;
  companyEntityCreditCodeSnapshot: string;
  companyEntityRegisteredAddressSnapshot: string | null;
  fileId: string;
  documentVersion: number;
  fileContentSha256Snapshot: string;
  idempotencyKey: string;
  requestFingerprint: string;
  recordedByUserId: string;
  recordedByRoleKey: string;
  status: string;
  confirmedByUserId: string | null;
  confirmedAt: Date | null;
  confirmationActionId: string | null;
  confirmationSignatureVersionId: string | null;
  confirmationSignatureFileId: string | null;
  confirmationSignatureSha256: string | null;
  selfConfirmed?: boolean;
  selfConfirmReason?: string | null;
  createdAt: Date;
  updatedAt: Date;
};

@Injectable()
export class ProjectAffiliateCompanyContractService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional()
    private readonly audit: AuditService = new AuditService(),
    @Optional()
    private readonly auth?: AuthService,
    @Optional()
    private readonly independentNotifications?: IndependentRejectionNotificationService
  ) {}

  list(projectId: string, actorUserId: string) {
    return this.prisma.$transaction(async (tx) => {
      await requireActiveProject(tx, projectId);
      const roles = await loadActorRoleKeys(tx, actorUserId, projectId);
      const contracts = await tx.projectAffiliateCompanyContract.findMany({
        where: { projectId },
        orderBy: [{ signedAt: "desc" }, { createdAt: "desc" }, { id: "asc" }]
      });
      const revisions=await upwardAmountRevisions(tx,contracts.map(c=>c.id),new Date());
      return {
        availableActions:
          roles.includes("contract_staff") || roles.includes("contract_director")
            ? (["record_affiliate_company_contract"] as const)
            : [],
        contracts: contracts.map((contract) => {const revision=revisions.find(r=>r.contractId===contract.id);return {...toReadModel(contract, roles),originalAmountCents:contract.amountCents?.toString()??null,...(revision?{amountNature:revision.amountNature,amountCents:revision.amountCents?.toString()??null,amountRevisionId:revision.id}:{})};})
      };
    });
  }

  async record(
    projectId: string,
    actorUserId: string,
    input: RecordProjectAffiliateCompanyContractDto
  ) {
    if (!["fixed", "uncapped"].includes(input.amountNature)) {
      throw new BadRequestException("请选择对上合同金额性质，不能将未知金额记为零");
    }
    if (input.amountNature === "fixed" && !/^(0|[1-9]\d*)$/.test(input.amountCents ?? "")) {
      throw new BadRequestException("请填写对上合同的确定金额");
    }
    if (input.amountNature === "uncapped" && input.amountCents !== undefined) {
      throw new BadRequestException("未约定总额的合同不能同时填写固定金额");
    }
    const contractType = normalizeUpwardCompanyContractType(input.contractType);
    const amountCents = input.amountNature === "fixed" ? BigInt(input.amountCents!) : null;
    const contractReference = requiredTrimmed(
      input.contractReference,
      "请填写施工企业与我方线下合同编号"
    );
    const contractName = requiredTrimmed(
      input.contractName,
      "请填写施工企业与我方线下合同名称"
    );
    const signedAt = strictDateOnly(
      input.signedAt,
      "线下合同签订日期不正确，请重新选择"
    );
    const rightsObligationsSummary = requiredTrimmed(
      input.rightsObligationsSummary,
      "请填写施工企业与我方双方权利义务摘要"
    );
    const companyEntityId = requiredTrimmed(
      input.companyEntityId,
      "请选择我方签约主体"
    );
    const fileId = requiredTrimmed(input.fileId, "请上传已线下签署的正式合同文件");
    const idempotencyKey = requiredTrimmed(
      input.idempotencyKey,
      "请提供线下合同登记幂等键"
    );
    const requestFingerprint = fingerprint({
      projectId,
      actorUserId,
      ...(input.contractType !== undefined ? { contractType } : {}),
      contractReference,
      contractName,
      signedAt: signedAt.toISOString(),
      rightsObligationsSummary,
      amountNature: input.amountNature,
      amountCents: amountCents?.toString() ?? null,
      companyEntityId,
      fileId
    });

    const confirmImmediately = input.confirmImmediately === true;
    const immediatePassword = confirmImmediately
      ? requiredTrimmed(input.confirmationPassword, "主管自录自认必须输入当前登录密码")
      : undefined;
    const immediateSelfConfirmReason = confirmImmediately
      ? requiredTrimmed(input.selfConfirmReason, "合同部主管自录自认必须填写自确认说明")
      : undefined;
    let skipPasswordForReplay = false;
    if (
      confirmImmediately &&
      typeof (this.prisma as unknown as { projectAffiliateCompanyContract?: { findUnique?: unknown } })?.projectAffiliateCompanyContract?.findUnique === "function" &&
      typeof (this.prisma as unknown as { userPosition?: { findMany?: unknown } })?.userPosition?.findMany === "function"
    ) {
      const replay = await this.prisma.projectAffiliateCompanyContract.findUnique({ where: { idempotencyKey } });
      if (replay) {
        assertReplay(replay, projectId, actorUserId, requestFingerprint);
        skipPasswordForReplay = true;
      } else {
        if (typeof (this.prisma as unknown as { project?: { findFirst?: unknown } })?.project?.findFirst === "function") {
          await requireActiveProject(this.prisma as unknown as Prisma.TransactionClient, projectId, true);
        }
        const roles = await loadActorRoleKeys(this.prisma as unknown as Prisma.TransactionClient, actorUserId, projectId);
        if (!roles.includes("contract_staff") && !roles.includes("contract_director")) {
          throw new ForbiddenException("只有合同人员或合同部主管可以登记施工企业与我方已签线下合同");
        }
        if (!roles.includes("contract_director")) {
          throw new ForbiddenException("只有合同部主管可以保存并立即自确认施工企业与我方已签线下合同");
        }
      }
    }
    let assertPasswordInTx: ((tx: Prisma.TransactionClient) => Promise<void>) | null = null;
    if (confirmImmediately && !skipPasswordForReplay) {
      if (!this.auth) {
        throw new InternalServerErrorException("登录密码校验服务不可用，请稍后重试");
      }
      assertPasswordInTx =
        typeof (this.auth as unknown as { preparePasswordConfirmation?: unknown }).preparePasswordConfirmation === "function" &&
        typeof (this.auth as unknown as { assertConfirmedPasswordInTransaction?: unknown }).assertConfirmedPasswordInTransaction === "function"
          ? await prepareDeferredOutOfTxPasswordCheck(this.auth, actorUserId, immediatePassword!)
          : (await this.auth.confirmPassword(actorUserId, immediatePassword!), async () => undefined);
    }

    let queuedDutyNotice = false;
    try {
      const recorded = await this.prisma.$transaction(async (tx) => {
        const replay = await tx.projectAffiliateCompanyContract.findUnique({
          where: { idempotencyKey }
        });
        if (replay) {
          assertReplay(replay, projectId, actorUserId, requestFingerprint);
          return toReadModel(
            replay,
            await loadActorRoleKeys(tx, actorUserId, projectId)
          );
        }

        await requireActiveProject(tx, projectId, true);
        const roles = await loadActorRoleKeys(tx, actorUserId, projectId);
        if (!roles.includes("contract_staff") && !roles.includes("contract_director")) {
          throw new ForbiddenException(
            "只有合同人员或合同部主管可以登记施工企业与我方已签线下合同"
          );
        }
        if (confirmImmediately && !roles.includes("contract_director")) {
          throw new ForbiddenException(
            "只有合同部主管可以保存并立即自确认施工企业与我方已签线下合同"
          );
        }
        if (assertPasswordInTx) {
          await assertPasswordInTx(tx);
        }
        const recordedByRoleKey = roles.includes("contract_director")
          ? "contract_director"
          : "contract_staff";
        const affiliate = await resolveCurrentProjectAffiliate(tx, projectId);
        await acquireFileBusinessBindingTransactionLock(tx);
        const replayAfterFileBindingLock =
          await tx.projectAffiliateCompanyContract.findUnique({
            where: { idempotencyKey }
          });
        if (replayAfterFileBindingLock) {
          assertReplay(
            replayAfterFileBindingLock,
            projectId,
            actorUserId,
            requestFingerprint
          );
          return toReadModel(replayAfterFileBindingLock, roles);
        }
        const company = await lockAndLoadCompanyEntity(tx, companyEntityId);
        const file = await validateSignedFileAfterBindingLock(
          tx,
          actorUserId,
          fileId
        );
        const created = await tx.projectAffiliateCompanyContract.create({
          data: {
            projectId,
            contractType,
            contractReference,
            contractName,
            signedAt,
            rightsObligationsSummary,
            amountNature: input.amountNature,
            amountCents,
            affiliateAssignmentId: affiliate.assignmentId,
            affiliateBusinessPartyVersionId: affiliate.businessPartyVersionId,
            affiliateNameSnapshot: affiliate.name,
            affiliateCreditCodeSnapshot: affiliate.unifiedSocialCreditCode,
            companyEntityId: company.companyEntityId,
            companyEntityVersionId: company.id,
            companyEntityNameSnapshot: company.name,
            companyEntityCreditCodeSnapshot: company.unifiedSocialCreditCode,
            companyEntityRegisteredAddressSnapshot: company.registeredAddress,
            fileId,
            documentVersion: 1,
            fileContentSha256Snapshot: file.contentSha256,
            idempotencyKey,
            requestFingerprint,
            recordedByUserId: actorUserId,
            recordedByRoleKey,
            status: "pending_confirm"
          }
        });
        await this.audit.record(tx, {
          actorUserId,
          action: "project.affiliate_company_contract.record",
          businessType: "project_affiliate_company_contract",
          businessId: created.id,
          metadata: {
            projectId,
            contractType,
            contractReference,
            affiliateAssignmentId: affiliate.assignmentId,
            affiliateBusinessPartyVersionId: affiliate.businessPartyVersionId,
            companyEntityId: company.companyEntityId,
            companyEntityVersionId: company.id,
            fileId,
            fileContentSha256Snapshot: file.contentSha256,
            recordedByRoleKey,
            companyApprovalCreated: false,
            companySealCreated: false,
            ownerReceiptCreated: false,
            paymentWorkflowCreated: false
          }
        });
        if (!confirmImmediately && this.independentNotifications) {
          const directorIds = await loadActiveRoleHolderUserIds(tx, ["contract_director"], {
            projectId,
            scope: "global_or_project"
          });
          if (directorIds.length) {
            queuedDutyNotice = await this.independentNotifications.queueDuty(tx, {
              domain: "seal_archive",
              reviewKind: "affiliate_company_contract",
              businessId: created.id,
              recipientUserIds: directorIds,
              actorUserId,
              eventKey: `record:${created.id}`,
              stage: "confirm"
            });
          }
        }
        return toReadModel(created, roles);
      });
      if (confirmImmediately && recorded.status === "pending_confirm") {
        try {
          return await this.confirm(projectId, recorded.id, actorUserId, {
            confirmationPassword: immediatePassword!,
            confirmationActionId: input.confirmationActionId ?? randomUUID(),
            selfConfirmReason: immediateSelfConfirmReason!
          });
        } catch (confirmError) {
          if (this.independentNotifications) {
            try {
              const directorIds = await loadActiveRoleHolderUserIds(
                this.prisma as unknown as Prisma.TransactionClient,
                ["contract_director"],
                { projectId, scope: "global_or_project" }
              );
              if (directorIds.length) {
                const queued = await this.independentNotifications.queueDuty(
                  this.prisma as unknown as Prisma.TransactionClient,
                  {
                    domain: "seal_archive",
                    reviewKind: "affiliate_company_contract",
                    businessId: recorded.id,
                    recipientUserIds: directorIds,
                    actorUserId,
                    eventKey: `record:${recorded.id}`,
                    stage: "confirm"
                  }
                );
                if (queued) {
                  void this.independentNotifications.afterCommit();
                }
              }
            } catch {
              // 兜底补发待确认通知失败不影响原自确认异常透传
            }
          }
          throw confirmError;
        }
      }
      if (queuedDutyNotice && this.independentNotifications) {
        void this.independentNotifications.afterCommit();
      }
      return recorded;
    } catch (error) {
      if (!isUniqueConstraintError(error)) throw error;
      const replay = await this.prisma.projectAffiliateCompanyContract.findUnique({
        where: { idempotencyKey }
      });
      if (replay) {
        assertReplay(replay, projectId, actorUserId, requestFingerprint);
        return toReadModel(
          replay,
          await loadActorRoleKeys(this.prisma, actorUserId, projectId)
        );
      }
      throw new ConflictException(
        "该线下合同编号或正式文件已登记，不能跨项目或跨业务重复绑定"
      );
    }
  }

  async confirm(
    projectId: string,
    contractId: string,
    actorUserId: string,
    input: ConfirmProjectAffiliateBusinessFactDto,
    now: Date = new Date()
  ) {
    const confirmationPassword = requiredTrimmed(
      input.confirmationPassword,
      "请输入当前登录密码"
    );
    const confirmationActionId = requiredTrimmed(
      input.confirmationActionId,
      "请提供线下合同确认幂等键"
    );
    await this.prisma.$transaction(async (tx) => {
      await requireActiveProject(tx, projectId, false, true);
      const roles = await loadActorRoleKeys(tx, actorUserId, projectId);
      if (!roles.includes("contract_director")) {
        throw new ForbiddenException(
          "只有合同主管可以确认施工企业与我方已签线下合同"
        );
      }
    });
    if (!this.auth) {
      throw new Error("Auth service is required to confirm affiliate-company contract");
    }
    await this.auth.confirmPassword(actorUserId, confirmationPassword);

    try {
      return await this.prisma.$transaction(async (tx) => {
        const replay = await tx.projectAffiliateCompanyContract.findUnique({
          where: { confirmationActionId }
        });
        if (replay) {
          assertConfirmationReplay(
            replay,
            projectId,
            contractId,
            actorUserId
          );
          return toReadModel(
            replay,
            await loadActorRoleKeys(tx, actorUserId, projectId)
          );
        }

        await tx.$queryRaw(Prisma.sql`
          SELECT "id" FROM "ProjectAffiliateCompanyContract"
          WHERE "id" = ${contractId} AND "projectId" = ${projectId}
          FOR UPDATE
        `);
        const replayAfterLock =
          await tx.projectAffiliateCompanyContract.findUnique({
            where: { confirmationActionId }
          });
        if (replayAfterLock) {
          assertConfirmationReplay(
            replayAfterLock,
            projectId,
            contractId,
            actorUserId
          );
          return toReadModel(
            replayAfterLock,
            await loadActorRoleKeys(tx, actorUserId, projectId)
          );
        }
        const contract = await tx.projectAffiliateCompanyContract.findFirst({
          where: { id: contractId, projectId }
        });
        if (!contract) {
          throw new NotFoundException("待确认的施工企业与我方线下合同不存在");
        }
        if (contract.status !== "pending_confirm") {
          throw new BadRequestException("当前线下合同状态不可确认");
        }
        const roles = await loadActorRoleKeys(tx, actorUserId, projectId);
        if (!roles.includes("contract_director")) {
          throw new ForbiddenException(
            "只有合同主管可以确认施工企业与我方已签线下合同"
          );
        }
        const isSelfConfirm = contract.recordedByUserId === actorUserId;
        const selfConfirmReason = isSelfConfirm
          ? requiredTrimmed(
              input.selfConfirmReason,
              "合同部主管自录自认必须填写自确认说明"
            )
          : null;
        const signature = await snapshotApprovalSignature(tx, actorUserId, {
          required: true
        });
        const updated = await tx.projectAffiliateCompanyContract.updateMany({
          where: {
            id: contractId,
            projectId,
            status: "pending_confirm",
            confirmationActionId: null
          },
          data: {
            status: "confirmed",
            confirmedByUserId: actorUserId,
            confirmedAt: now,
            confirmationActionId,
            confirmationSignatureVersionId: signature.versionId,
            confirmationSignatureFileId: signature.fileId,
            confirmationSignatureSha256: signature.sha256,
            ...(isSelfConfirm ? { selfConfirmed: true, selfConfirmReason } : {})
          }
        });
        if (updated.count !== 1) {
          throw new ConflictException("线下合同已被其他操作确认，请刷新后核对");
        }
        const confirmed = await tx.projectAffiliateCompanyContract.findUnique({
          where: { id: contractId }
        });
        if (!confirmed) {
          throw new InternalServerErrorException("线下合同确认结果未正确保存");
        }
        await this.audit.record(tx, {
          actorUserId,
          action: "project.affiliate_company_contract.confirm",
          businessType: "project_affiliate_company_contract",
          businessId: contractId,
          metadata: {
            projectId,
            contractReference: confirmed.contractReference,
            confirmationActionId,
            confirmationSignatureVersionId: signature.versionId,
            confirmedAt: now.toISOString(),
            companyApprovalCreated: false,
            companySealCreated: false,
            ownerReceiptCreated: false,
            paymentWorkflowCreated: false,
            ...(isSelfConfirm
              ? {
                  selfConfirmed: true,
                  selfConfirmReason,
                  auditTag: "主管自录自认"
                }
              : {})
          }
        });
        return toReadModel(confirmed, roles);
      });
    } catch (error) {
      if (isPostgresSerializationFailure(error)) {
        throw new ConflictException(
          "线下合同确认遇到参与公司并发变化，请刷新后重试"
        );
      }
      if (!isUniqueConstraintError(error)) throw error;
      const replay =
        await this.prisma.projectAffiliateCompanyContract.findUnique({
          where: { confirmationActionId }
        });
      if (replay) {
        assertConfirmationReplay(
          replay,
          projectId,
          contractId,
          actorUserId
        );
        return toReadModel(replay, []);
      }
      throw new ConflictException("线下合同确认幂等键已用于不同动作");
    }
  }
}

function assertConfirmationReplay(
  replay: AffiliateCompanyContractRow,
  projectId: string,
  contractId: string,
  actorUserId: string
) {
  if (
    replay.id !== contractId ||
    replay.projectId !== projectId ||
    replay.confirmedByUserId !== actorUserId
  ) {
    throw new ConflictException("线下合同确认幂等键已用于不同动作");
  }
}

async function requireActiveProject(
  tx: Prisma.TransactionClient,
  projectId: string,
  lock = false,
  forbidSelfOperated = lock
) {
  if (lock) await lockMasterDataRow(tx, "Project", projectId);
  const project = await tx.project.findFirst({
    where: { id: projectId, isActive: true },
    select: { id: true, contractingMode: true }
  });
  if (!project) {
    throw new NotFoundException("项目不存在或已停用，请刷新后重试");
  }
  if (forbidSelfOperated && project.contractingMode === "self_operated") {
    throw new BadRequestException(SELF_OPERATED_NO_EXTERNAL_AFFILIATE_MESSAGE);
  }
}

async function lockAndLoadCompanyEntity(
  tx: Prisma.TransactionClient,
  companyEntityId: string
) {
  await tx.$queryRaw(Prisma.sql`
    SELECT "id" FROM "CompanyEntity"
    WHERE "id" = ${companyEntityId}
    FOR UPDATE
  `);
  const entity = await tx.companyEntity.findUnique({
    where: { id: companyEntityId },
    select: {
      id: true,
      currentVersionNo: true,
      isActive: true,
      dataStatus: true
    }
  });
  if (!entity?.isActive || entity.dataStatus !== "complete") {
    throw new BadRequestException(
      "所选我方签约主体不存在、已停用或资料不完整，请先完成主体治理"
    );
  }
  const version = await tx.companyEntityVersion.findUnique({
    where: {
      companyEntityId_versionNo: {
        companyEntityId: entity.id,
        versionNo: entity.currentVersionNo
      }
    },
    select: {
      id: true,
      companyEntityId: true,
      name: true,
      unifiedSocialCreditCode: true,
      registeredAddress: true
    }
  });
  if (!version?.unifiedSocialCreditCode?.trim()) {
    throw new BadRequestException(
      "所选我方签约主体当前版本缺少统一社会信用代码，不能冻结线下合同主体"
    );
  }
  return {
    ...version,
    unifiedSocialCreditCode: version.unifiedSocialCreditCode.trim()
  };
}

async function validateSignedFileAfterBindingLock(
  tx: Prisma.TransactionClient,
  actorUserId: string,
  fileId: string
) {
  const rows = await tx.$queryRaw<
    Array<{
      id: string;
      uploadedByUserId: string;
      storageStatus: string;
      contentSha256: string | null;
    }>
  >(Prisma.sql`
    SELECT "id", "uploadedByUserId", "storageStatus", "contentSha256"
    FROM "FileObject"
    WHERE "id" = ${fileId}
    FOR UPDATE
  `);
  const file = rows[0];
  if (!file) throw new NotFoundException("已签线下合同文件不存在，请重新上传");
  if (await hasNonReceiptBusinessFileBinding(tx, [fileId])) {
    throw new ConflictException(
      "已签线下合同文件已绑定其他项目或业务事实，不能重复使用"
    );
  }
  if (file.uploadedByUserId !== actorUserId) {
    throw new BadRequestException("只能使用本人上传的已签线下合同文件");
  }
  if (
    file.storageStatus !== "active" ||
    typeof file.contentSha256 !== "string" ||
    !/^[0-9a-f]{64}$/u.test(file.contentSha256)
  ) {
    throw new BadRequestException("已签线下合同文件尚未完成有效性校验");
  }
  return { id: file.id, contentSha256: file.contentSha256 };
}

async function loadActorRoleKeys(
  tx: Pick<Prisma.TransactionClient, "userPosition" | "projectMember" | "position">,
  actorUserId: string,
  projectId: string
): Promise<RoleKey[]> {
  const [globalPositions, projectPositions, projectMembers] = await Promise.all([
    tx.userPosition.findMany({ where: { userId: actorUserId, projectId: null } }),
    tx.userPosition.findMany({ where: { userId: actorUserId, projectId } }),
    tx.projectMember.findMany({ where: { userId: actorUserId, projectId } })
  ]);
  const positionIds = [
    ...new Set(
      [...globalPositions, ...projectPositions].map((position) => position.positionId)
    )
  ];
  const positions = positionIds.length
    ? await tx.position.findMany({ where: { id: { in: positionIds } } })
    : [];
  return [
    ...new Set([
      ...positions.map((position) => position.key as RoleKey),
      ...projectMembers.map((member) => member.positionKey as RoleKey)
    ])
  ];
}

function toReadModel(
  contract: AffiliateCompanyContractRow,
  roles: readonly RoleKey[]
) {
  return {
    ...contract,
    contractType: contract.contractType ?? "other",
    amountNature: contract.amountNature ?? "unconfirmed",
    amountCents: contract.amountCents?.toString() ?? null,
    contractRelationship: "upward" as const,
    agreementScope: "affiliate_to_our_company" as const,
    ownerContractReplacementAllowed: false,
    ownerReceiptCreated: false,
    companyApprovalCreated: false,
    companySealCreated: false,
    companyPaymentWorkflowCreated: false,
    affiliateRemittanceRequiresContractSettlement: false,
    availableActions:
      contract.status === "pending_confirm" &&
      roles.includes("contract_director")
        ? (["confirm"] as const)
        : []
  };
}

function assertReplay(
  existing: {
    projectId: string;
    recordedByUserId: string;
    requestFingerprint: string;
  },
  projectId: string,
  actorUserId: string,
  requestFingerprint: string
) {
  if (
    existing.projectId !== projectId ||
    existing.recordedByUserId !== actorUserId ||
    existing.requestFingerprint !== requestFingerprint
  ) {
    throw new ConflictException("线下合同登记幂等键已用于不同请求");
  }
}

function normalizeUpwardCompanyContractType(value: unknown): UpwardContractTypeKey {
  if (value === undefined || value === null || value === "") {
    return "other";
  }
  if (typeof value !== "string") {
    throw new BadRequestException("对上合同类型不正确，请选择材料采购、设备租赁、劳务分包、专业分包或其他合同");
  }
  const normalized = normalizeContractTypeKey(value, { relationship: "upward" });
  if (!normalized || !isUpwardContractTypeKey(normalized)) {
    throw new BadRequestException("对上合同类型不正确，请选择材料采购、设备租赁、劳务分包、专业分包或其他合同");
  }
  return normalized;
}

function requiredTrimmed(value: unknown, message: string) {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) throw new BadRequestException(message);
  return text;
}

function strictDateOnly(value: unknown, message: string) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) {
    throw new BadRequestException(message);
  }
  const [yearText, monthText, dayText] = value.split("-");
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    throw new BadRequestException(message);
  }
  return date;
}

function fingerprint(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function isUniqueConstraintError(error: unknown) {
  return (
    (error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002") ||
    (typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "P2002")
  );
}
