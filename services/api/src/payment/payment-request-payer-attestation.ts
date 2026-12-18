import { assertFrozenCompanyIdentity } from "../company-entity/frozen-company-identity";
import { createHash, randomUUID } from "node:crypto";
import { BadRequestException, ConflictException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { RecordPaymentExecutionDto } from "./dto/record-payment-execution.dto";
import { type PayerAttestationAuthorization } from "../payable-registry/payer-attestation.domain";
import { type PaymentExecutionLockRow } from "./payment-request-common";

export type NormalizedPayerAttestation = Readonly<{
  bankAccountReference: string;
  authorization: PayerAttestationAuthorization | null;
  fingerprint: string;
}>;

export function normalizePayerAttestation(
  value: RecordPaymentExecutionDto["payerAttestation"] | undefined
): NormalizedPayerAttestation | null {
  if (!value) return null;
  const bankAccountReference = value.bankAccountReference?.trim();
  if (!bankAccountReference) throw new BadRequestException("服务端银行账户核验引用不能为空");
  const authorization = value.proxyAuthorization
    ? {
        reason: value.proxyAuthorization.reason?.trim() ?? "",
        evidenceFileId: value.proxyAuthorization.evidenceFileId?.trim() ?? "",
        reauthorizationReference:
          value.proxyAuthorization.reauthorizationReference?.trim() ?? "",
        reauthorizedByUserId:
          value.proxyAuthorization.reauthorizedByUserId?.trim() ?? "",
        reauthorizedAt: new Date(value.proxyAuthorization.reauthorizedAt)
      }
    : null;
  if (
    authorization &&
    (!authorization.reason ||
      !authorization.evidenceFileId ||
      !authorization.reauthorizationReference ||
      !authorization.reauthorizedByUserId ||
      Number.isNaN(authorization.reauthorizedAt.getTime()))
  ) {
    throw new BadRequestException("跨主体付款授权事实不完整");
  }
  const fingerprint = createHash("sha256")
    .update(
      JSON.stringify({
        bankAccountReference,
        authorization: authorization
          ? {
              reason: authorization.reason,
              evidenceFileId: authorization.evidenceFileId,
              reauthorizationReference: authorization.reauthorizationReference,
              reauthorizedByUserId: authorization.reauthorizedByUserId,
              reauthorizedAt: authorization.reauthorizedAt.toISOString()
            }
          : null
      })
    )
    .digest("hex");
  return {
    bankAccountReference,
    authorization,
    fingerprint
  };
}

export async function assertGlobalFinanceDirectorUser(
  tx: Prisma.TransactionClient,
  userId: string,
  message: string
): Promise<void> {
  const user = await tx.user.findUnique({
    where: { id: userId },
    select: { isActive: true }
  });
  if (!user?.isActive) throw new ConflictException(message);
  const assignments = await tx.userPosition.findMany({
    where: { userId, projectId: null },
    select: { positionId: true }
  });
  const positionIds = [...new Set(assignments.map(({ positionId }) => positionId))];
  if (!positionIds.length) throw new ConflictException(message);
  const positions = await tx.position.findMany({
    where: { id: { in: positionIds } },
    select: { key: true }
  });
  if (!positions.some(({ key }) => key === "finance_director")) {
    throw new ConflictException(message);
  }
}

export async function assertInactiveOriginalCompanyReference(tx: Prisma.TransactionClient, payment: Pick<PaymentExecutionLockRow, "status" | "projectId" | "contractProjectId" | "contractVersionStatus" | "companyEntityVersionId" | "companyEntityIdSnapshot" | "companyEntityNameSnapshot" | "companyEntityCreditCodeSnapshot">) {
  if (!payment.contractVersionStatus || !["effective", "superseded"].includes(payment.contractVersionStatus) || payment.contractProjectId !== payment.projectId ||
      !["approved_pending_payment", "partially_paid"].includes(payment.status)) {
    throw new ConflictException("原单尚未批准、合同未生效或项目来源不一致，不能沿停用主体继续付款");
  }
  if (!payment.companyEntityVersionId) {
    throw new ConflictException("原单缺少可核实的冻结主体版本");
  }
  const frozen = await tx.companyEntityVersion.findUnique({ where: { id: payment.companyEntityVersionId } });
  assertFrozenCompanyIdentity({ companyEntityId: payment.companyEntityIdSnapshot,
    nameSnapshot: payment.companyEntityNameSnapshot, creditCodeSnapshot: payment.companyEntityCreditCodeSnapshot }, frozen);
  return frozen!;
}

export async function assertInactiveDirectoryContinuation(
  tx: Prisma.TransactionClient,
  payment: PaymentExecutionLockRow,
  authority: { holderCompanyEntityId: string; holderNameSnapshot: string; holderCreditCodeSnapshot: string }
) {
  const frozen = await assertInactiveOriginalCompanyReference(tx, payment);
  if (authority.holderCompanyEntityId !== payment.companyEntityIdSnapshot) {
    throw new ConflictException("停用公司只能沿原单冻结主体继续办理，不能新选为付款主体");
  }
  if (authority.holderNameSnapshot !== frozen.name || authority.holderCreditCodeSnapshot !== frozen.unifiedSocialCreditCode) {
    throw new ConflictException("银行账户持有人与原单冻结公司身份不一致");
  }
}

export async function persistPayerAttestation(
  tx: Prisma.TransactionClient,
  paymentExecutionId: string,
  paymentRequestId: string,
  contractVersionId: string,
  actorUserId: string,
  attestation: NormalizedPayerAttestation,
  payment: PaymentExecutionLockRow
): Promise<void> {
  const now = new Date();
  const authorityClient = (tx as unknown as {
    paymentExecutionPayerVerification?: {
      findUnique(args: { where: { reference: string } }): Promise<{
        id: string;
        reference: string;
        holderCompanyEntityId: string;
        holderNameSnapshot: string;
        holderCreditCodeSnapshot: string;
        verificationReference: string;
        verifiedByUserId: string;
        verifiedAt: Date;
        verificationEvidenceFileId: string;
        verificationEvidenceContentSha256: string;
        status: string;
        sourceType: string;
        sourceRecordId: string;
      } | null>;
    };
  }).paymentExecutionPayerVerification;
  if (!authorityClient) {
    throw new ConflictException("银行账户核验权威服务暂不可用，请稍后重试");
  }
  const authority = await authorityClient.findUnique({
    where: { reference: attestation.bankAccountReference }
  });
  if (
    !authority ||
    authority.status !== "verified" ||
    authority.sourceType !== "bank_account_legal_holder" ||
    !authority.sourceRecordId.trim() ||
    authority.reference !== attestation.bankAccountReference ||
    authority.verifiedAt.getTime() > now.getTime()
  ) {
    throw new ConflictException("服务端银行账户核验引用不存在、已失效或来源不明确");
  }
  if (authority.verifiedByUserId === actorUserId) {
    throw new ConflictException("银行账户核验人与付款执行登记人必须职责分离");
  }
  await assertGlobalFinanceDirectorUser(
    tx,
    authority.verifiedByUserId,
    "银行账户核验人必须是有效的全系统财务负责人"
  );
  const holder = await tx.companyEntity.findUnique({
    where: { id: authority.holderCompanyEntityId },
    select: { id: true, isActive: true }
  });
  if (!holder) throw new ConflictException("银行账户法定持有人主体不存在");
  if (!holder.isActive) await assertInactiveDirectoryContinuation(tx, payment, authority);

  const verificationEvidence = await tx.fileObject.findUnique({
    where: { id: authority.verificationEvidenceFileId },
    select: { id: true, uploadedByUserId: true, storageStatus: true, contentSha256: true }
  });
  if (
    !verificationEvidence ||
    verificationEvidence.storageStatus !== "active" ||
    verificationEvidence.uploadedByUserId !== authority.verifiedByUserId ||
    verificationEvidence.contentSha256 !== authority.verificationEvidenceContentSha256 ||
    !/^[0-9a-f]{64}$/u.test(authority.verificationEvidenceContentSha256)
  ) {
    throw new ConflictException("银行账户核验证据不存在、已失效或内容已变化");
  }
  let approvalInstanceId: string | null = null;
  let approvalActionLogId: string | null = null;
  let authorizationEvidence: {
    id: string;
    uploadedByUserId: string;
    storageStatus: string;
    contentSha256: string | null;
  } | null = null;
  if (attestation.authorization) {
    const authorization = attestation.authorization;
    if (authorization.reauthorizedByUserId === actorUserId) {
      throw new ConflictException("重新授权人与付款执行登记人必须职责分离");
    }
    await assertGlobalFinanceDirectorUser(
      tx,
      authorization.reauthorizedByUserId,
      "重新授权人必须是有效的全系统财务负责人"
    );
    if (authorization.reauthorizedAt.getTime() > now.getTime()) {
      throw new ConflictException("重新授权时间不能晚于当前时间");
    }
    const actionLogClient = (tx as unknown as {
      approvalActionLog?: {
        findUnique(args: { where: { id: string } }): Promise<{
          id: string;
          approvalInstanceId: string;
          action: string;
          actorUserId: string;
          approvedRoleKey: string | null;
          createdAt: Date;
          metadata: unknown;
        } | null>;
      };
    }).approvalActionLog;
    const instanceClient = (tx as unknown as {
      approvalInstance?: {
        findUnique(args: { where: { id: string } }): Promise<{
          id: string;
          businessType: string;
          businessId: string;
          status: string;
        } | null>;
      };
    }).approvalInstance;
    if (!actionLogClient || !instanceClient) {
      throw new ConflictException("重新授权审批记录服务暂不可用，请稍后重试");
    }
    const actionLog = await actionLogClient.findUnique({
      where: { id: authorization.reauthorizationReference }
    });
    if (!actionLog) throw new ConflictException("重新授权审批记录不存在或已失效");
    const approvalInstance = await instanceClient.findUnique({
      where: { id: actionLog.approvalInstanceId }
    });
    const metadata = actionLog.metadata && typeof actionLog.metadata === "object"
      ? actionLog.metadata as Record<string, unknown>
      : {};
    const paymentForPlan =
      typeof (tx as unknown as { paymentRequest?: { findUnique?: unknown } }).paymentRequest?.findUnique === "function"
        ? await tx.paymentRequest.findUnique({
            where: { id: paymentRequestId },
            select: { paymentPlanId: true }
          })
        : null;
    const approvalMatchesTarget = Boolean(
      approvalInstance &&
      approvalInstance.status === "approved" &&
      (
        (approvalInstance.businessType === "payment_request" &&
          approvalInstance.businessId === paymentRequestId &&
          metadata.paymentRequestId === paymentRequestId &&
          metadata.contractVersionId === contractVersionId) ||
        (paymentForPlan?.paymentPlanId &&
          approvalInstance.businessType === "project_fund_plan" &&
          approvalInstance.businessId === paymentForPlan.paymentPlanId &&
          metadata.paymentPlanId === paymentForPlan.paymentPlanId)
      )
    );
    if (
      !approvalInstance ||
      !approvalMatchesTarget ||
      actionLog.action !== "approve" ||
      actionLog.actorUserId !== authorization.reauthorizedByUserId ||
      actionLog.approvedRoleKey !== "finance_director" ||
      actionLog.createdAt.getTime() > now.getTime()
    ) {
      throw new ConflictException("重新授权审批记录未绑定当前付款申请和合同版本");
    }
    approvalInstanceId = approvalInstance.id;
    approvalActionLogId = actionLog.id;
    authorizationEvidence = await tx.fileObject.findUnique({
      where: { id: authorization.evidenceFileId },
      select: { id: true, uploadedByUserId: true, storageStatus: true, contentSha256: true }
    });
    if (
      !authorizationEvidence ||
      authorizationEvidence.storageStatus !== "active" ||
      authorizationEvidence.uploadedByUserId !== authorization.reauthorizedByUserId ||
      !authorizationEvidence.contentSha256 ||
      !/^[0-9a-f]{64}$/u.test(authorizationEvidence.contentSha256)
    ) {
      throw new ConflictException("跨主体付款授权证据不存在、已失效或内容不完整");
    }
  }
  const attestationClient = (tx as unknown as {
    paymentExecutionPayerAttestation?: {
      create(args: { data: Record<string, unknown> }): Promise<unknown>;
    };
  }).paymentExecutionPayerAttestation;
  if (!attestationClient) {
    throw new ConflictException("付款主体核验服务暂不可用，请稍后重试");
  }
  await attestationClient.create({
    data: {
      id: randomUUID(),
      paymentExecutionId,
      payerVerificationId: authority.id,
      bankAccountReference: authority.reference,
      holderCompanyEntityId: authority.holderCompanyEntityId,
      holderNameSnapshot: authority.holderNameSnapshot,
      holderCreditCodeSnapshot: authority.holderCreditCodeSnapshot,
      verificationReference: authority.verificationReference,
      verifiedByUserId: authority.verifiedByUserId,
      verifiedAt: authority.verifiedAt,
      verificationEvidenceFileId: authority.verificationEvidenceFileId,
      verificationEvidenceContentSha256: authority.verificationEvidenceContentSha256,
      ...(attestation.authorization
        ? {
            proxyAuthorizationReason: attestation.authorization.reason,
            proxyAuthorizationEvidenceFileId: attestation.authorization.evidenceFileId,
            proxyAuthorizationEvidenceSha256: authorizationEvidence?.contentSha256,
            reauthorizationReference: attestation.authorization.reauthorizationReference,
            reauthorizationApprovalInstanceId: approvalInstanceId,
            reauthorizationApprovalActionLogId: approvalActionLogId,
            reauthorizationPaymentRequestId: paymentRequestId,
            reauthorizationContractVersionId: contractVersionId,
            reauthorizedByUserId: attestation.authorization.reauthorizedByUserId,
            reauthorizedAt: attestation.authorization.reauthorizedAt
          }
        : {})
    }
  });
}
