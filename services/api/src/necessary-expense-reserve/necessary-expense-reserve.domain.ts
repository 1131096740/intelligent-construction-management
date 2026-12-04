import {
  BadRequestException,
  ConflictException,
  ForbiddenException
} from "@nestjs/common";
import {
  NECESSARY_EXPENSE_RESERVE_ENTRY_KINDS,
  NECESSARY_EXPENSE_RESERVE_REASON_KINDS,
  NECESSARY_EXPENSE_RESERVE_SOURCE_TYPE,
  type NecessaryExpenseReserveEntryKind,
  type NecessaryExpenseReserveFundHolderKind,
  type NecessaryExpenseReserveReasonKind,
  type NecessaryExpenseReserveStatus,
  type NecessaryExpenseReserveTransitionAction,
  type RoleKey
} from "@jiangkong/shared-domain";

import {
  buildProjectCashRestrictionIdentity,
  parsePositiveMoney,
  requiredText,
  sha256Jcs,
  validateCashRestrictionAdjustment,
  validateCashRestrictionEvidence,
  validateCashRestrictionFundHolderKind
} from "../project/project-cash-restriction";

export { hashEconomicAdvisoryCoordinate, sha256Jcs } from "../project/project-cash-restriction";

const SHA256 = /^[0-9a-f]{64}$/u;

export interface NecessaryExpenseReserveIdentityInput {
  projectId: string;
  affiliateAssignmentId: string;
  fundHolderKind: NecessaryExpenseReserveFundHolderKind;
  fundHolderId: string;
  basisKind: string;
  basisBusinessIdOrEvidenceSha256: string;
  currencyCode: "CNY";
}

export function buildNecessaryExpenseReserveIdentity(input: NecessaryExpenseReserveIdentityInput) {
  return buildProjectCashRestrictionIdentity(input, NECESSARY_EXPENSE_RESERVE_SOURCE_TYPE);
}

export interface NecessaryExpenseReserveDraftCommand {
  reserveId?: string;
  entryId?: string;
  projectId: string;
  businessCode: string;
  affiliateAssignmentId: string;
  fundHolderKind: NecessaryExpenseReserveFundHolderKind;
  fundHolderId: string;
  reasonKind: NecessaryExpenseReserveReasonKind;
  title: string;
  basisKind: string;
  basisBusinessIdOrEvidenceSha256: string;
  basisSummary: string;
  entryKind: NecessaryExpenseReserveEntryKind;
  adjustsEntryId?: string;
  amountCents: string;
  occurredAt: string;
  evidenceLevel: "A" | "B" | "C";
  evidenceFileId: string;
  evidenceSha256: string;
  reason: string;
  replacementImpacts?: Array<{
    operatingImpactEntryId: string;
    amountCents: string;
  }>;
  idempotencyKey: string;
  expectedRevision?: number;
}

export interface ValidatedNecessaryExpenseReserveDraft
  extends Omit<NecessaryExpenseReserveDraftCommand, "amountCents" | "evidenceLevel"> {
  amountCents: bigint;
  evidenceLevel: "A" | "B";
  occurredAtDate: Date;
}

export function assertNecessaryExpenseReserveDraft(
  input: NecessaryExpenseReserveDraftCommand
): ValidatedNecessaryExpenseReserveDraft {
  const projectId = requiredText(input.projectId, "项目不能为空");
  const businessCode = requiredText(input.businessCode, "必要准备业务编号不能为空");
  const affiliateAssignmentId = requiredText(
    input.affiliateAssignmentId,
    "施工企业档案不能为空"
  );
  validateCashRestrictionFundHolderKind(input.fundHolderKind);
  const fundHolderId = requiredText(input.fundHolderId, "资金持有主体不能为空");
  if (!NECESSARY_EXPENSE_RESERVE_REASON_KINDS.includes(input.reasonKind)) {
    throw new BadRequestException("必要准备原因类型不正确");
  }
  if (!NECESSARY_EXPENSE_RESERVE_ENTRY_KINDS.includes(input.entryKind)) {
    throw new BadRequestException("必要准备分录类型不正确");
  }
  const reserveId = input.reserveId?.trim() || undefined;
  if (!reserveId && input.entryKind !== "establish") {
    throw new BadRequestException("必要准备首笔分录必须先建立准备");
  }
  const amountCents = parsePositiveMoney(input.amountCents);
  if (input.evidenceLevel !== "A" && input.evidenceLevel !== "B") {
    throw new BadRequestException("必要费用准备只有 A 级或 B 级证据可以产生金额");
  }
  const occurredAtDate = validateCashRestrictionEvidence(input);
  const { adjustsEntryId, replacementImpacts } = validateCashRestrictionAdjustment(input);
  return {
    ...input,
    reserveId,
    projectId,
    businessCode,
    affiliateAssignmentId,
    fundHolderId,
    title: requiredText(input.title, "必要准备标题不能为空"),
    basisKind: requiredText(input.basisKind, "依据类型不能为空"),
    basisBusinessIdOrEvidenceSha256: requiredText(
      input.basisBusinessIdOrEvidenceSha256,
      "依据业务编号或证据哈希不能为空"
    ),
    basisSummary: requiredText(input.basisSummary, "依据摘要不能为空"),
    evidenceFileId: requiredText(input.evidenceFileId, "私有证据文件不能为空"),
    reason: requiredText(input.reason, "本次准备原因不能为空"),
    adjustsEntryId,
    replacementImpacts,
    amountCents,
    evidenceLevel: input.evidenceLevel,
    occurredAtDate
  };
}

export function buildNecessaryExpenseReserveFingerprint(
  input: ValidatedNecessaryExpenseReserveDraft
): string {
  return sha256Jcs({
    projectId: input.projectId,
    businessCode: input.businessCode,
    affiliateAssignmentId: input.affiliateAssignmentId,
    fundHolderKind: input.fundHolderKind,
    fundHolderId: input.fundHolderId,
    reasonKind: input.reasonKind,
    title: input.title,
    basisKind: input.basisKind,
    basisBusinessIdOrEvidenceSha256: input.basisBusinessIdOrEvidenceSha256,
    basisSummary: input.basisSummary,
    entryKind: input.entryKind,
    adjustsEntryId: input.adjustsEntryId ?? null,
    amountCents: input.amountCents.toString(),
    occurredAt: input.occurredAt,
    evidenceLevel: input.evidenceLevel,
    evidenceFileId: input.evidenceFileId,
    evidenceSha256: input.evidenceSha256,
    reason: input.reason,
    replacementImpacts: input.replacementImpacts ?? []
  });
}

export function assertNecessaryExpenseReserveTransition(input: {
  action: NecessaryExpenseReserveTransitionAction;
  status: NecessaryExpenseReserveStatus;
  preparedByUserId: string;
  attestedByUserId?: string | null;
  actorUserId: string;
  actorRoles: readonly RoleKey[];
  fingerprint: string;
  expectedFingerprint: string;
}): NecessaryExpenseReserveStatus {
  if (!SHA256.test(input.expectedFingerprint) || input.fingerprint !== input.expectedFingerprint) {
    throw new ConflictException("必要准备冻结指纹已变化，请刷新后重试");
  }
  const requiredRoleByAction: Record<NecessaryExpenseReserveTransitionAction, RoleKey> = {
    submit: input.actorRoles.includes("finance_director") ? "finance_director" : "finance_staff",
    attest: "project_manager",
    confirm: "finance_director",
    return: "finance_director"
  };
  if (!input.actorRoles.includes(requiredRoleByAction[input.action])) {
    throw new ForbiddenException("当前岗位不能执行该必要准备动作");
  }
  if (input.action === "submit" && !new Set(["draft", "returned"]).has(input.status)) {
    throw new ConflictException("当前状态不能提交");
  }
  if (input.action === "attest") {
    if (input.status !== "submitted") throw new ConflictException("只有待见证分录可以见证");
    if (input.preparedByUserId === input.actorUserId) {
      throw new ConflictException("准备人与项目经理见证人必须是不同自然人");
    }
  }
  if (input.action === "confirm") {
    if (input.status !== "attested" || !input.attestedByUserId) {
      throw new ConflictException("必要准备必须先由独立项目经理见证");
    }
  }
  if (input.action === "return" && !new Set(["submitted", "attested"]).has(input.status)) {
    throw new ConflictException("只有待见证或待确认分录可以退回");
  }
  return {
    submit: "submitted",
    attest: "attested",
    confirm: "confirmed",
    return: "returned"
  }[input.action] as NecessaryExpenseReserveStatus;
}
