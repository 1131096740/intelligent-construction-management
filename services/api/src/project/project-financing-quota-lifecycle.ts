import { BadRequestException, ConflictException } from "@nestjs/common";
import { Prisma, type ApprovalActionLog, type ProjectFinancingQuota } from "@prisma/client";
import { createHash } from "node:crypto";
import { type FinancingQuotaApprovalInstanceSnapshot } from "./project-financing-quota-approval";
import { isUniqueConstraintError, parseDateInput } from "./project-common";

export interface FinancingQuotaLedgerRow {
  id: string;
  projectId: string;
  executionType: string;
  executionId: string;
  businessType: string;
  businessId: string;
  sourceType: string;
  sourceKey: string;
  sourceId: string | null;
  direction: string;
  amountCents: bigint;
  occurredAt: Date;
  createdByUserId: string;
  reversalOfAllocationId: string | null;
  reversalKey: string;
  reason: string | null;
  createdAt: Date;
}

export function financingQuotaLifecycleToken(
  quota: {
    id: string;
    projectId: string;
    status: string;
    amountCents: bigint;
    reason: string;
    validUntil: Date | null;
    attachmentFileId: string;
    attachmentFileSha256Snapshot: string | null;
    requestedByUserId: string;
    requestedByRoleKey: string | null;
    updatedAt: Date;
  },
  approval: FinancingQuotaApprovalInstanceSnapshot | null,
  netUsedAmountCents?: bigint
) {
  const requiresFundingState =
    quota.status === "approved" || quota.status === "terminated";
  if (requiresFundingState && netUsedAmountCents === undefined) {
    throw new ConflictException(
      "项目垫资额度生命周期令牌缺少占用事实"
    );
  }
  const terminalFundingState = requiresFundingState
    ? { netUsedAmountCents: netUsedAmountCents!.toString() }
    : {};
  return createHash("sha256").update(JSON.stringify({
    quota: {
      id: quota.id,
      projectId: quota.projectId,
      status: quota.status,
      amountCents: quota.amountCents.toString(),
      reason: quota.reason,
      validUntil: quota.validUntil?.toISOString() ?? null,
      attachmentFileId: quota.attachmentFileId,
      attachmentFileSha256Snapshot: quota.attachmentFileSha256Snapshot,
      requestedByUserId: quota.requestedByUserId,
      requestedByRoleKey: quota.requestedByRoleKey,
      updatedAt: quota.updatedAt.toISOString(),
      ...terminalFundingState
    },
    approval: approval
      ? {
          id: approval.id,
          businessId: approval.businessId,
          applicantUserId: approval.applicantUserId,
          status: approval.status,
          currentNodeIndex: approval.currentNodeIndex,
          frozenNodes: approval.frozenNodes,
          updatedAt: approval.updatedAt.toISOString()
        }
      : null
  })).digest("hex");
}

export async function lockActiveProjectForFinancingQuotaMutation(
  tx: Prisma.TransactionClient,
  projectId: string
): Promise<{ id: string } | null> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT "id"
    FROM "Project"
    WHERE "id" = ${projectId}
      AND "isActive" = TRUE
    FOR UPDATE
  `);
  return rows[0] ?? null;
}

export async function lockProjectFinancingQuotaForReview(
  tx: Prisma.TransactionClient,
  projectId: string,
  quotaId: string
): Promise<ProjectFinancingQuota | null> {
  const rows = await tx.$queryRaw<ProjectFinancingQuota[]>(Prisma.sql`
    SELECT *
    FROM "ProjectFinancingQuota"
    WHERE "id" = ${quotaId}
      AND "projectId" = ${projectId}
    FOR UPDATE
  `);
  return rows[0] ?? null;
}

export async function lockProjectFinancingQuotaApprovalInstances(
  tx: Prisma.TransactionClient,
  quotaId: string
): Promise<FinancingQuotaApprovalInstanceSnapshot[]> {
  return tx.$queryRaw<FinancingQuotaApprovalInstanceSnapshot[]>(Prisma.sql`
    SELECT
      "id",
      "businessId",
      "applicantUserId",
      "status",
      "currentNodeIndex",
      "frozenNodes",
      "createdAt",
      "updatedAt"
    FROM "ApprovalInstance"
    WHERE "businessType" = 'project_financing_quota'
      AND "flowType" = 'project_financing_quota.approve'
      AND "businessId" = ${quotaId}
    ORDER BY "createdAt" DESC, "id" ASC
    FOR UPDATE
  `);
}

export async function lockProjectFinancingQuotaAttachment(
  tx: Prisma.TransactionClient,
  attachmentFileId: string
): Promise<{
  id: string;
  uploadedByUserId: string;
  storageStatus: string;
  contentSha256: string | null;
} | null> {
  const rows = await tx.$queryRaw<Array<{
    id: string;
    uploadedByUserId: string;
    storageStatus: string;
    contentSha256: string | null;
  }>>(Prisma.sql`
    SELECT "id", "uploadedByUserId", "storageStatus", "contentSha256"
    FROM "FileObject"
    WHERE "id" = ${attachmentFileId}
    FOR UPDATE
  `);
  return rows[0] ?? null;
}

export function normalizeUuidV4(value: unknown, message: string): string {
  const normalized = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(
      normalized
    )
  ) {
    throw new BadRequestException(message);
  }
  return normalized;
}

export function isLowercaseSha256(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/u.test(value);
}

export function projectFinancingQuotaRequestFingerprint(value: {
  projectId: string;
  actorUserId: string;
  requestedByRoleKey: "finance_staff" | "finance_accountant" | "finance_director";
  amountCents: string;
  reason: string;
  validUntil: string | null;
  attachmentFileId: string;
  attachmentFileSha256Snapshot: string;
}) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function projectFinancingQuotaRequestReceipt(
  quota: Pick<ProjectFinancingQuota, "id" | "projectId" | "requestIdempotencyKey">,
  kind: "created" | "replayed"
) {
  if (!quota.requestIdempotencyKey) {
    throw new ConflictException("项目垫资额度申请回执缺少幂等键");
  }
  return {
    kind,
    idempotencyKey: quota.requestIdempotencyKey,
    projectId: quota.projectId,
    quotaId: quota.id
  };
}

export function projectFinancingQuotaReviewRequestFingerprint(value: {
  actionId: string;
  projectId: string;
  quotaId: string;
  actorUserId: string;
  expectedLifecycleToken: string;
  decision: "approve" | "reject" | "return_to_previous" | "reject_previous";
  comment: string | null;
  selfReviewReason: string | null;
  expectedNodeIndex?: number;
}) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function projectFinancingQuotaReviewReceipt(input: {
  kind: "applied" | "replayed";
  actionId: string;
  projectId: string;
  quotaId: string;
}) {
  return input;
}

export function projectFinancingQuotaTerminationRequestFingerprint(value: {
  actionId: string;
  projectId: string;
  quotaId: string;
  actorUserId: string;
  expectedLifecycleToken: string;
  reason: string;
}) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function projectFinancingQuotaTerminationReceipt(input: {
  kind: "applied" | "replayed";
  actionId: string;
  projectId: string;
  quotaId: string;
}) {
  return input;
}

export function assertProjectFinancingQuotaTerminationReplay(
  quota: ProjectFinancingQuota,
  expected: {
    actionId: string;
    projectId: string;
    quotaId: string;
    actorUserId: string;
    requestFingerprint: string;
    reason: string;
  }
) {
  if (
    quota.id !== expected.quotaId ||
    quota.projectId !== expected.projectId ||
    quota.status !== "terminated" ||
    quota.terminationActionId !== expected.actionId ||
    quota.terminationRequestFingerprint !== expected.requestFingerprint ||
    quota.terminatedByUserId !== expected.actorUserId ||
    quota.terminationReason !== expected.reason ||
    !(quota.terminatedAt instanceof Date) ||
    Number.isNaN(quota.terminatedAt.getTime()) ||
    !quota.terminationSignatureFileId ||
    !quota.terminationSignatureVersionId ||
    !isLowercaseSha256(quota.terminationSignatureSha256)
  ) {
    throw new ConflictException(
      "项目垫资额度终止 actionId 与已有终止事实不一致"
    );
  }
}

export function assertProjectFinancingQuotaReviewReplay(
  action: ApprovalActionLog,
  expected: {
    actionId: string;
    projectId: string;
    quotaId: string;
    actorUserId: string;
    approvalInstanceId: string;
    decision: "approve" | "reject" | "return_to_previous" | "reject_previous";
    expectedLifecycleToken: string;
    requestFingerprint: string;
  }
) {
  const metadata = isPlainRecord(action.metadata) ? action.metadata : null;
  const expectedAction =
    expected.decision === "reject_previous" ? "return_to_previous" : expected.decision;
  const requiresSignature = expectedAction !== "return_to_previous";
  if (
    action.id !== expected.actionId ||
    action.approvalInstanceId !== expected.approvalInstanceId ||
    action.actorUserId !== expected.actorUserId ||
    action.action !== expectedAction ||
    (requiresSignature &&
      (!action.signatureFileIdSnapshot ||
        !action.signatureVersionIdSnapshot ||
        !isLowercaseSha256(action.signatureSha256Snapshot))) ||
    !metadata ||
    metadata.actionId !== expected.actionId ||
    metadata.projectId !== expected.projectId ||
    metadata.quotaId !== expected.quotaId ||
    metadata.decision !== expected.decision ||
    metadata.expectedLifecycleToken !== expected.expectedLifecycleToken ||
    metadata.requestFingerprint !== expected.requestFingerprint
  ) {
    throw new ConflictException(
      "项目垫资额度审批 actionId 与已有审批事实不一致"
    );
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function normalizeLowercaseSha256(value: unknown, message: string): string {
  if (!isLowercaseSha256(value)) {
    throw new BadRequestException(message);
  }
  return value;
}

export function parseProjectFinancingQuotaValidUntil(
  value: unknown,
  invalidMessage: string
): Date {
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/u.test(value)) {
    const selectedDate = new Date(`${value}T00:00:00.000Z`);
    if (
      Number.isNaN(selectedDate.getTime()) ||
      selectedDate.toISOString().slice(0, 10) !== value
    ) {
      throw new BadRequestException(invalidMessage);
    }
    return new Date(
      selectedDate.getTime() + 16 * 60 * 60 * 1000 - 1
    );
  }
  if (
    typeof value !== "string" ||
    !/(?:Z|[+-]\d{2}:\d{2})$/u.test(value)
  ) {
    throw new BadRequestException(invalidMessage);
  }
  return parseDateInput(value, invalidMessage);
}

export function isProjectFinancingQuotaRequestIdempotencyConflict(
  error: unknown
): boolean {
  if (!isUniqueConstraintError(error)) return false;
  const target = error.meta?.target;
  if (Array.isArray(target)) {
    return target.length === 1 && target[0] === "requestIdempotencyKey";
  }
  return target === "requestIdempotencyKey" ||
    target === "ProjectFinancingQuota_requestIdempotencyKey_key";
}

export function isProjectFinancingQuotaReviewConcurrencyConflict(error: unknown) {
  if (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2034"
  ) {
    return true;
  }
  if (!isPlainRecord(error) || typeof error.code !== "string") return false;
  if (
    error.code === "P2034" ||
    error.code === "40001" ||
    error.code === "40P01"
  ) {
    return true;
  }
  if (error.code !== "P2010" || !isPlainRecord(error.meta)) return false;
  return error.meta.code === "40001" || error.meta.code === "40P01";
}

export function isProjectFinancingQuotaReviewActionIdConflict(error: unknown) {
  if (!isUniqueConstraintError(error)) return false;
  const target = error.meta?.target;
  if (Array.isArray(target)) {
    return target.length === 1 && target[0] === "id";
  }
  return target === "id" || target === "ApprovalActionLog_pkey";
}

export function isProjectFinancingQuotaTerminationActionIdConflict(error: unknown) {
  if (!isUniqueConstraintError(error)) return false;
  const target = error.meta?.target;
  if (Array.isArray(target)) {
    return target.length === 1 && target[0] === "terminationActionId";
  }
  return target === "terminationActionId" ||
    target === "ProjectFinancingQuota_terminationActionId_key";
}
