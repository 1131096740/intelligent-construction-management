import {
  BadRequestException,
  ConflictException,
  ForbiddenException
} from "@nestjs/common";
import {
  PROJECT_FUND_DISPUTE_ENTRY_KINDS,
  PROJECT_FUND_DISPUTE_KINDS,
  PROJECT_FUND_DISPUTE_SOURCE_TYPE,
  type ProjectFundDisputeEntryKind,
  type ProjectFundDisputeFundHolderKind,
  type ProjectFundDisputeKind,
  type ProjectFundDisputeStatus,
  type ProjectFundDisputeTransitionAction,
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

export interface ProjectFundDisputeIdentityInput {
  projectId: string;
  affiliateAssignmentId: string;
  fundHolderKind: ProjectFundDisputeFundHolderKind;
  fundHolderId: string;
  basisKind: string;
  basisBusinessIdOrEvidenceSha256: string;
  currencyCode: "CNY";
}

export function buildProjectFundDisputeIdentity(input: ProjectFundDisputeIdentityInput) {
  return buildProjectCashRestrictionIdentity(input, PROJECT_FUND_DISPUTE_SOURCE_TYPE);
}

export interface ProjectFundDisputeDraftCommand {
  disputeId?: string;
  entryId?: string;
  projectId: string;
  businessCode: string;
  affiliateAssignmentId: string;
  fundHolderKind: ProjectFundDisputeFundHolderKind;
  fundHolderId: string;
  disputeKind: ProjectFundDisputeKind;
  counterpartyKind: string;
  counterpartyId: string;
  counterpartyNameSnapshot: string;
  referenceCode: string;
  basisKind: string;
  basisBusinessIdOrEvidenceSha256: string;
  entryKind: ProjectFundDisputeEntryKind;
  adjustsEntryId?: string;
  amountCents: string;
  occurredAt: string;
  evidenceLevel: "A" | "B" | "C";
  evidenceFileId: string;
  evidenceSha256: string;
  disputeSummary: string;
  resolutionBasisSummary?: string;
  replacementImpacts?: Array<{
    operatingImpactEntryId: string;
    amountCents: string;
  }>;
  idempotencyKey: string;
  expectedRevision?: number;
}

export interface ValidatedProjectFundDisputeDraft
  extends Omit<ProjectFundDisputeDraftCommand, "amountCents" | "evidenceLevel"> {
  amountCents: bigint;
  evidenceLevel: "A" | "B";
  occurredAtDate: Date;
}

export function assertProjectFundDisputeDraft(
  input: ProjectFundDisputeDraftCommand
): ValidatedProjectFundDisputeDraft {
  const projectId = requiredText(input.projectId, "项目不能为空");
  const businessCode = requiredText(input.businessCode, "争议资金业务编号不能为空");
  const affiliateAssignmentId = requiredText(
    input.affiliateAssignmentId,
    "施工企业档案不能为空"
  );
  validateCashRestrictionFundHolderKind(input.fundHolderKind);
  const fundHolderId = requiredText(input.fundHolderId, "资金持有主体不能为空");
  if (!PROJECT_FUND_DISPUTE_KINDS.includes(input.disputeKind)) {
    throw new BadRequestException("争议类型不正确");
  }
  if (!PROJECT_FUND_DISPUTE_ENTRY_KINDS.includes(input.entryKind)) {
    throw new BadRequestException("争议资金分录类型不正确");
  }
  const disputeId = input.disputeId?.trim() || undefined;
  if (!disputeId && input.entryKind !== "establish") {
    throw new BadRequestException("争议资金首笔分录必须先建立争议");
  }
  const amountCents = parsePositiveMoney(input.amountCents);
  if (input.evidenceLevel !== "A" && input.evidenceLevel !== "B") {
    throw new BadRequestException("一般争议资金只有 A 级或 B 级证据可以产生金额");
  }
  const occurredAtDate = validateCashRestrictionEvidence(input);
  const { adjustsEntryId, replacementImpacts } = validateCashRestrictionAdjustment(input);
  const resolutionBasisSummary = input.resolutionBasisSummary?.trim() || undefined;
  if (input.entryKind === "release" && !resolutionBasisSummary) {
    throw new BadRequestException("解除争议必须填写解决依据");
  }
  if (input.entryKind !== "release" && resolutionBasisSummary) {
    throw new BadRequestException("只有解除争议分录可以填写解决依据");
  }
  return {
    ...input,
    disputeId,
    projectId,
    businessCode,
    affiliateAssignmentId,
    fundHolderId,
    counterpartyKind: requiredText(input.counterpartyKind, "争议相对方类型不能为空"),
    counterpartyId: requiredText(input.counterpartyId, "争议相对方不能为空"),
    counterpartyNameSnapshot: requiredText(
      input.counterpartyNameSnapshot,
      "争议相对方名称不能为空"
    ),
    referenceCode: requiredText(input.referenceCode, "外部案号或内部依据编号不能为空"),
    basisKind: requiredText(input.basisKind, "依据类型不能为空"),
    basisBusinessIdOrEvidenceSha256: requiredText(
      input.basisBusinessIdOrEvidenceSha256,
      "依据业务编号或证据哈希不能为空"
    ),
    evidenceFileId: requiredText(input.evidenceFileId, "私有证据文件不能为空"),
    disputeSummary: requiredText(input.disputeSummary, "争议摘要不能为空"),
    resolutionBasisSummary,
    adjustsEntryId,
    replacementImpacts,
    amountCents,
    evidenceLevel: input.evidenceLevel,
    occurredAtDate
  };
}

export function buildProjectFundDisputeFingerprint(
  input: ValidatedProjectFundDisputeDraft
): string {
  return sha256Jcs({
    projectId: input.projectId,
    businessCode: input.businessCode,
    affiliateAssignmentId: input.affiliateAssignmentId,
    fundHolderKind: input.fundHolderKind,
    fundHolderId: input.fundHolderId,
    disputeKind: input.disputeKind,
    counterpartyKind: input.counterpartyKind,
    counterpartyId: input.counterpartyId,
    counterpartyNameSnapshot: input.counterpartyNameSnapshot,
    referenceCode: input.referenceCode,
    basisKind: input.basisKind,
    basisBusinessIdOrEvidenceSha256: input.basisBusinessIdOrEvidenceSha256,
    entryKind: input.entryKind,
    adjustsEntryId: input.adjustsEntryId ?? null,
    amountCents: input.amountCents.toString(),
    occurredAt: input.occurredAt,
    evidenceLevel: input.evidenceLevel,
    evidenceFileId: input.evidenceFileId,
    evidenceSha256: input.evidenceSha256,
    disputeSummary: input.disputeSummary,
    resolutionBasisSummary: input.resolutionBasisSummary ?? null,
    replacementImpacts: input.replacementImpacts ?? []
  });
}

export function assertProjectFundDisputeTransition(input: {
  action: ProjectFundDisputeTransitionAction;
  status: ProjectFundDisputeStatus;
  preparedByUserId: string;
  attestedByUserId?: string | null;
  actorUserId: string;
  actorRoles: readonly RoleKey[];
  fingerprint: string;
  expectedFingerprint: string;
}): ProjectFundDisputeStatus {
  if (!SHA256.test(input.expectedFingerprint) || input.fingerprint !== input.expectedFingerprint) {
    throw new ConflictException("争议资金冻结指纹已变化，请刷新后重试");
  }
  const allowedRolesByAction: Record<ProjectFundDisputeTransitionAction, readonly RoleKey[]> = {
    submit: ["contract_staff", "contract_director", "finance_staff", "finance_director"],
    attest: ["project_manager", "contract_director"],
    confirm: ["finance_director"],
    return: ["finance_director"]
  };
  if (!allowedRolesByAction[input.action].some((role) => input.actorRoles.includes(role))) {
    throw new ForbiddenException("当前岗位不能执行该争议资金动作");
  }
  if (input.action === "submit" && !new Set(["draft", "returned"]).has(input.status)) {
    throw new ConflictException("当前状态不能提交");
  }
  if (input.action === "attest") {
    if (input.status !== "submitted") throw new ConflictException("只有待见证分录可以见证");
    if (input.preparedByUserId === input.actorUserId) {
      throw new ConflictException("准备人与争议见证人必须是不同自然人");
    }
  }
  if (input.action === "confirm") {
    if (input.status !== "attested" || !input.attestedByUserId) {
      throw new ConflictException("争议资金必须先由项目经理或合同总监独立见证");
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
  }[input.action] as ProjectFundDisputeStatus;
}
