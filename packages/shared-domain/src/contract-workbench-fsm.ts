import type { ContractRelationship } from "./contract-relationship";

/**
 * 合同工作台统一状态机（方案 B 第 1 期单一真相源，根治 B22 隐式状态机）。
 *
 * 核心不变量（老板拍板 1A）：
 * - 已归档/已确认生效的正式合同绝不进入工作台，统一落入「合同台账」；
 * - 若已生效合同 v1 正在发起 v2 变更，v1 留在台账，v2 作为在途/草稿/退回/结束变更行进入工作台；
 * - 全部 6 类源表（Contract/ContractVersion、ExternalContractApplication、
 *   ProjectAffiliateContractFact、ProjectAffiliateCompanyContract + UpwardContractAmountRevision、
 *   ProjectOwnerContract + ProjectOwnerContractSupplement、ContractSignedChange）
 *   一律经本模块纯函数归桶、定阶段、映射中文标签，禁止业务层与前端各猜状态。
 */

export const CONTRACT_WORKBENCH_BUCKETS = [
  "in_progress",
  "my_drafts",
  "returned_for_revision",
  "ended"
] as const;

export type ContractWorkbenchBucket = (typeof CONTRACT_WORKBENCH_BUCKETS)[number];

export const CONTRACT_WORKBENCH_BUCKET_LABELS: Readonly<Record<ContractWorkbenchBucket, string>> = Object.freeze({
  in_progress: "办理中",
  my_drafts: "我的草稿",
  returned_for_revision: "退回待修改",
  ended: "已结束/已作废"
});

export const CONTRACT_WORKBENCH_STAGES = [
  "in_approval",
  "pending_seal",
  "pending_archive_upload",
  "pending_archive_confirm",
  "pending_confirm",
  "draft",
  "returned",
  "ended"
] as const;

export type ContractWorkbenchStage = (typeof CONTRACT_WORKBENCH_STAGES)[number];

export const CONTRACT_WORKBENCH_STAGE_LABELS: Readonly<Record<ContractWorkbenchStage, string>> = Object.freeze({
  in_approval: "审批中",
  pending_seal: "待盖章",
  pending_archive_upload: "待传双签件",
  pending_archive_confirm: "待归档确认",
  pending_confirm: "待复核确认",
  draft: "草稿待提交",
  returned: "退回待修改",
  ended: "已结束"
});

export const CONTRACT_WORKBENCH_STAGE_FILTERS = [
  "in_approval",
  "pending_seal",
  "pending_archive_upload",
  "pending_archive_confirm_or_confirm",
  "returned_for_revision"
] as const;

export type ContractWorkbenchStageFilter = (typeof CONTRACT_WORKBENCH_STAGE_FILTERS)[number];

export const CONTRACT_WORKBENCH_SOURCE_MODES = [
  "new_approval",
  "signed_record",
  "legacy_takeover",
  "supplement_change"
] as const;

export type ContractWorkbenchSourceMode = (typeof CONTRACT_WORKBENCH_SOURCE_MODES)[number];

export const CONTRACT_WORKBENCH_SOURCE_MODE_LABELS: Readonly<Record<ContractWorkbenchSourceMode, string>> =
  Object.freeze({
    new_approval: "新签送审",
    signed_record: "已签补录",
    legacy_takeover: "历史接管",
    supplement_change: "补充协议/变更"
  });

export const CONTRACT_WORKBENCH_RECORD_KINDS = [
  "contract_version",
  "external_application",
  "affiliate_contract_fact",
  "affiliate_company_contract",
  "upward_amount_revision",
  "owner_contract",
  "owner_contract_supplement",
  "contract_signed_change"
] as const;

export type ContractWorkbenchRecordKind = (typeof CONTRACT_WORKBENCH_RECORD_KINDS)[number];

/** 覆盖全站合同域全部源表状态（补齐 abandoned、sealed_pending_archive 等，修复 B15）。 */
export const CONTRACT_WORKBENCH_STATUS_LABELS: Readonly<Record<string, string>> = Object.freeze({
  draft: "草稿待提交",
  in_approval: "审批中",
  approval_pending: "审批中",
  approval_rejected: "审批已驳回",
  rejected: "审批已驳回",
  returned: "已退回待修改",
  returned_for_revision: "已退回待修改",
  withdrawn: "已撤回待修改",
  approved: "待确认用章",
  approved_pending_seal: "待确认用章",
  in_seal: "用章办理中",
  approved_pending_archive: "待上传双签件",
  seal_approved_pending_archive: "待上传双签件",
  sealed_pending_archive: "待归档确认",
  pending_archive_confirm: "待归档确认",
  pending_confirm: "待主管复核确认",
  pending_review: "待主管复核",
  pending_cashier: "待出纳填报",
  pending_finance_review: "待财务主管复核",
  pending_finance: "待财务核对",
  needs_supplement: "退回待补充",
  effective: "已生效",
  confirmed: "已确认生效",
  approved_effective: "已生效",
  superseded: "已被新版本替代",
  voided: "已作废",
  abandoned: "已放弃",
  cancelled: "已取消",
  deleting: "删除处理中"
});

export function isContractWorkbenchBucket(value: unknown): value is ContractWorkbenchBucket {
  return (
    typeof value === "string" &&
    (CONTRACT_WORKBENCH_BUCKETS as readonly string[]).includes(value)
  );
}

export function isContractWorkbenchStageFilter(value: unknown): value is ContractWorkbenchStageFilter {
  return (
    typeof value === "string" &&
    (CONTRACT_WORKBENCH_STAGE_FILTERS as readonly string[]).includes(value)
  );
}

export function isContractWorkbenchSourceMode(value: unknown): value is ContractWorkbenchSourceMode {
  return (
    typeof value === "string" &&
    (CONTRACT_WORKBENCH_SOURCE_MODES as readonly string[]).includes(value)
  );
}

export function contractWorkbenchBucketLabel(bucket: ContractWorkbenchBucket): string {
  return CONTRACT_WORKBENCH_BUCKET_LABELS[bucket];
}

export function contractWorkbenchStageLabel(stage: ContractWorkbenchStage): string {
  return CONTRACT_WORKBENCH_STAGE_LABELS[stage];
}

export function contractWorkbenchSourceModeLabel(mode: ContractWorkbenchSourceMode): string {
  return CONTRACT_WORKBENCH_SOURCE_MODE_LABELS[mode];
}

export function contractWorkbenchStatusLabel(
  status: string,
  options?: {
    bucket?: ContractWorkbenchBucket | null;
    isWithdrawn?: boolean;
  }
): string {
  if (status === "draft" && options?.bucket === "returned_for_revision") {
    return options.isWithdrawn ? "已撤回待修改" : "已退回待修改";
  }
  return CONTRACT_WORKBENCH_STATUS_LABELS[status] ?? "状态待核对";
}

export function matchesContractWorkbenchStageFilter(
  stage: ContractWorkbenchStage,
  bucket: ContractWorkbenchBucket,
  filter: ContractWorkbenchStageFilter
): boolean {
  if (filter === "in_approval") {
    return bucket === "in_progress" && stage === "in_approval";
  }
  if (filter === "pending_seal") {
    return bucket === "in_progress" && stage === "pending_seal";
  }
  if (filter === "pending_archive_upload") {
    return bucket === "in_progress" && stage === "pending_archive_upload";
  }
  if (filter === "pending_archive_confirm_or_confirm") {
    return (
      bucket === "in_progress" &&
      (stage === "pending_archive_confirm" || stage === "pending_confirm")
    );
  }
  return bucket === "returned_for_revision";
}

export interface ContractWorkbenchClassificationResult {
  includeInWorkbench: boolean;
  bucket: ContractWorkbenchBucket | null;
  stage: ContractWorkbenchStage | null;
  effectiveStatus: string;
}

const EXCLUDED_RESULT: ContractWorkbenchClassificationResult = Object.freeze({
  includeInWorkbench: false,
  bucket: null,
  stage: null,
  effectiveStatus: "effective"
});

export interface ClassifyContractVersionWorkbenchInput {
  versionStatus: string;
  contractVoided?: boolean;
  hasPendingV2ArchiveReview?: boolean;
  isHistoricalTakeover?: boolean;
  takeoverStatus?: string | null;
  hasApprovalFacts?: boolean;
  isDeleting?: boolean;
  isLegacyDeleteAuthorized?: boolean;
  isBridgedSupplementCarrier?: boolean;
}

/**
 * 权威分类：`Contract` + `ContractVersion`（含普通新签、v2 变更、V2 归档复核隐式态、历史接管）。
 */
export function classifyContractVersionForWorkbench(
  input: ClassifyContractVersionWorkbenchInput
): ContractWorkbenchClassificationResult {
  const rawStatus = input.versionStatus;
  if (
    input.isDeleting ||
    rawStatus === "deleting" ||
    input.isLegacyDeleteAuthorized ||
    input.isBridgedSupplementCarrier
  ) {
    return { ...EXCLUDED_RESULT, effectiveStatus: rawStatus };
  }

  if (input.contractVoided || rawStatus === "voided") {
    return {
      includeInWorkbench: true,
      bucket: "ended",
      stage: "ended",
      effectiveStatus: "voided"
    };
  }

  if (input.isHistoricalTakeover && input.takeoverStatus) {
    const tk = input.takeoverStatus;
    if (tk === "confirmed" && (rawStatus === "effective" || rawStatus === "superseded")) {
      return { ...EXCLUDED_RESULT, effectiveStatus: rawStatus };
    }
    if (tk === "voided" || tk === "abandoned" || rawStatus === "abandoned") {
      return {
        includeInWorkbench: true,
        bucket: "ended",
        stage: "ended",
        effectiveStatus: tk === "voided" ? "voided" : "abandoned"
      };
    }
    if (tk === "draft") {
      return {
        includeInWorkbench: true,
        bucket: "my_drafts",
        stage: "draft",
        effectiveStatus: "draft"
      };
    }
    if (tk === "needs_supplement" || tk === "returned") {
      return {
        includeInWorkbench: true,
        bucket: "returned_for_revision",
        stage: "returned",
        effectiveStatus: tk
      };
    }
    return {
      includeInWorkbench: true,
      bucket: "in_progress",
      stage: "pending_confirm",
      effectiveStatus: tk
    };
  }

  // 1A 铁律：已生效或已被替代的历史版本不进工作台。
  if (rawStatus === "effective" || rawStatus === "superseded") {
    return { ...EXCLUDED_RESULT, effectiveStatus: rawStatus };
  }

  if (rawStatus === "approval_rejected" || rawStatus === "abandoned") {
    return {
      includeInWorkbench: true,
      bucket: "ended",
      stage: "ended",
      effectiveStatus: rawStatus
    };
  }

  // B10：未提交过审批的派生 v2 草稿归 my_drafts；有审批记录（退回/撤回）才归 returned_for_revision。
  if (rawStatus === "draft") {
    if (input.hasApprovalFacts) {
      return {
        includeInWorkbench: true,
        bucket: "returned_for_revision",
        stage: "returned",
        effectiveStatus: "draft"
      };
    }
    return {
      includeInWorkbench: true,
      bucket: "my_drafts",
      stage: "draft",
      effectiveStatus: "draft"
    };
  }

  if (rawStatus === "in_approval" || rawStatus === "approval_pending") {
    return {
      includeInWorkbench: true,
      bucket: "in_progress",
      stage: "in_approval",
      effectiveStatus: "in_approval"
    };
  }

  if (rawStatus === "approved" || rawStatus === "approved_pending_seal" || rawStatus === "in_seal") {
    return {
      includeInWorkbench: true,
      bucket: "in_progress",
      stage: "pending_seal",
      effectiveStatus: rawStatus === "approved" ? "approved_pending_seal" : rawStatus
    };
  }

  // B14：V2 传完双签件后存在 pending_confirm 复核记录时，覆盖隐式态为 pending_archive_confirm。
  if (rawStatus === "seal_approved_pending_archive") {
    if (input.hasPendingV2ArchiveReview) {
      return {
        includeInWorkbench: true,
        bucket: "in_progress",
        stage: "pending_archive_confirm",
        effectiveStatus: "pending_archive_confirm"
      };
    }
    return {
      includeInWorkbench: true,
      bucket: "in_progress",
      stage: "pending_archive_upload",
      effectiveStatus: "seal_approved_pending_archive"
    };
  }

  if (rawStatus === "pending_archive_confirm" || rawStatus === "sealed_pending_archive") {
    return {
      includeInWorkbench: true,
      bucket: "in_progress",
      stage: "pending_archive_confirm",
      effectiveStatus: "pending_archive_confirm"
    };
  }

  return { ...EXCLUDED_RESULT, effectiveStatus: rawStatus };
}

/**
 * 权威分类：`ExternalContractApplication`（表外/对上新签申请，修复 B13/B15）。
 */
export function classifyExternalContractApplicationForWorkbench(input: {
  status: string;
  latestApprovalStatus?: string | null;
}): ContractWorkbenchClassificationResult {
  const { status, latestApprovalStatus } = input;
  if (status === "effective") {
    return { ...EXCLUDED_RESULT, effectiveStatus: "effective" };
  }
  if (status === "rejected" || status === "abandoned" || status === "voided") {
    return {
      includeInWorkbench: true,
      bucket: "ended",
      stage: "ended",
      effectiveStatus: status
    };
  }
  if (status === "returned_for_revision") {
    return {
      includeInWorkbench: true,
      bucket: "returned_for_revision",
      stage: "returned",
      effectiveStatus: "returned_for_revision"
    };
  }
  if (status === "draft") {
    // B13：表外/对上撤回后主表写成 draft，但审批实例为 withdrawn/returned -> 归退回待修改。
    if (latestApprovalStatus === "withdrawn" || latestApprovalStatus === "returned") {
      return {
        includeInWorkbench: true,
        bucket: "returned_for_revision",
        stage: "returned",
        effectiveStatus: "draft"
      };
    }
    return {
      includeInWorkbench: true,
      bucket: "my_drafts",
      stage: "draft",
      effectiveStatus: "draft"
    };
  }
  if (status === "in_approval") {
    return {
      includeInWorkbench: true,
      bucket: "in_progress",
      stage: "in_approval",
      effectiveStatus: "in_approval"
    };
  }
  if (status === "approved_pending_seal") {
    return {
      includeInWorkbench: true,
      bucket: "in_progress",
      stage: "pending_seal",
      effectiveStatus: "approved_pending_seal"
    };
  }
  if (status === "seal_approved_pending_archive" || status === "approved_pending_archive") {
    return {
      includeInWorkbench: true,
      bucket: "in_progress",
      stage: "pending_archive_upload",
      effectiveStatus: status
    };
  }
  if (status === "pending_archive_confirm") {
    return {
      includeInWorkbench: true,
      bucket: "in_progress",
      stage: "pending_archive_confirm",
      effectiveStatus: "pending_archive_confirm"
    };
  }
  return { ...EXCLUDED_RESULT, effectiveStatus: status };
}

/**
 * 权威分类：表外/对上已签补录及对上金额修订（`ProjectAffiliateContractFact` /
 * `ProjectAffiliateCompanyContract` / `UpwardContractAmountRevision`）。
 */
export function classifyPendingConfirmRecordForWorkbench(input: {
  status: string;
  voidedAt?: Date | string | null;
}): ContractWorkbenchClassificationResult {
  if (input.voidedAt != null || input.status === "voided" || input.status === "confirmed") {
    return { ...EXCLUDED_RESULT, effectiveStatus: input.status };
  }
  if (input.status === "pending_confirm") {
    return {
      includeInWorkbench: true,
      bucket: "in_progress",
      stage: "pending_confirm",
      effectiveStatus: "pending_confirm"
    };
  }
  if (input.status === "draft") {
    return {
      includeInWorkbench: true,
      bucket: "my_drafts",
      stage: "draft",
      effectiveStatus: "draft"
    };
  }
  if (input.status === "returned" || input.status === "withdrawn") {
    return {
      includeInWorkbench: true,
      bucket: "returned_for_revision",
      stage: "returned",
      effectiveStatus: input.status
    };
  }
  if (
    input.status === "rejected" ||
    input.status === "abandoned" ||
    input.status === "cancelled"
  ) {
    return {
      includeInWorkbench: true,
      bucket: "ended",
      stage: "ended",
      effectiveStatus: input.status
    };
  }
  return { ...EXCLUDED_RESULT, effectiveStatus: input.status };
}

/**
 * 权威分类：业主主合同与业主合同补充协议（`ProjectOwnerContract` / `ProjectOwnerContractSupplement`）。
 */
export function classifyOwnerContractForWorkbench(input: {
  status: string;
  voidedAt?: Date | string | null;
  withdrawnAt?: Date | string | null;
}): ContractWorkbenchClassificationResult {
  const { status, voidedAt, withdrawnAt } = input;
  if (voidedAt != null || status === "voided" || status === "abandoned") {
    return {
      includeInWorkbench: true,
      bucket: "ended",
      stage: "ended",
      effectiveStatus: voidedAt != null || status === "voided" ? "voided" : "abandoned"
    };
  }
  if (status === "effective" || status === "confirmed") {
    return { ...EXCLUDED_RESULT, effectiveStatus: status };
  }
  if (status === "pending_confirm") {
    return {
      includeInWorkbench: true,
      bucket: "in_progress",
      stage: "pending_confirm",
      effectiveStatus: "pending_confirm"
    };
  }
  if (
    status === "returned" ||
    status === "withdrawn" ||
    (status === "draft" && withdrawnAt != null)
  ) {
    return {
      includeInWorkbench: true,
      bucket: "returned_for_revision",
      stage: "returned",
      effectiveStatus: status
    };
  }
  if (status === "draft") {
    return {
      includeInWorkbench: true,
      bucket: "my_drafts",
      stage: "draft",
      effectiveStatus: "draft"
    };
  }
  return { ...EXCLUDED_RESULT, effectiveStatus: status };
}

/**
 * 权威分类：已签线下补充协议（`ContractSignedChange`）。
 */
export function classifyContractSignedChangeForWorkbench(input: {
  status: string;
}): ContractWorkbenchClassificationResult {
  const { status } = input;
  if (status === "approved") {
    return { ...EXCLUDED_RESULT, effectiveStatus: "approved" };
  }
  if (status === "pending_review") {
    return {
      includeInWorkbench: true,
      bucket: "in_progress",
      stage: "pending_confirm",
      effectiveStatus: "pending_review"
    };
  }
  if (status === "draft") {
    return {
      includeInWorkbench: true,
      bucket: "my_drafts",
      stage: "draft",
      effectiveStatus: "draft"
    };
  }
  if (status === "rejected" || status === "abandoned" || status === "cancelled") {
    return {
      includeInWorkbench: true,
      bucket: "ended",
      stage: "ended",
      effectiveStatus: status
    };
  }
  return { ...EXCLUDED_RESULT, effectiveStatus: status };
}

export interface ContractWorkbenchUnifiedRow {
  rowKey: string;
  recordKind: ContractWorkbenchRecordKind;
  /** 永远是真实 Contract.id（非 Contract 体系源表为 null），绝非 versionId。 */
  contractId: string | null;
  entityId: string;
  relationship: ContractRelationship;
  relationshipLabel: string;
  sourceMode: ContractWorkbenchSourceMode;
  sourceModeLabel: string;
  code: string;
  name: string;
  versionNo: number | null;
  isSupplementOrChange: boolean;
  projectId: string;
  projectName: string;
  projectContractingMode: string | null;
  partyAName: string;
  partyBName: string;
  amountYuan: string | null;
  amountDisplay: string;
  status: string;
  statusLabel: string;
  bucket: ContractWorkbenchBucket;
  stage: ContractWorkbenchStage;
  stageLabel: string;
  currentHandlerLabel: string;
  currentHandlerNames?: string[];
  currentHandlerMode?: "single" | "any" | "all";
  currentHandlerSubtitle?: string | null;
  myApprovalTurnState?: "current" | "upcoming" | "none" | null;
  nodesAheadCount?: number | null;
  myUpcomingNodeName?: string | null;
  isMyTurn: boolean;
  returnReason: string | null;
  ownerUserId: string | null;
  ownerName: string;
  createdAt: string;
  updatedAt: string;
  targetPath: string;
  primaryActionLabel: string;
  canDeleteDraft: boolean;
  draftRevision?: number | null;
  endedAt: string | null;
  retentionProtected: boolean;
  canToggleRetention: boolean;
  /** 工作台不含已生效合同，永远为 false。 */
  canInitiatePayment: false;
}

export interface ContractWorkbenchUnifiedViewCounts {
  in_progress: number;
  my_drafts: number;
  returned_for_revision: number;
  ended: number;
}

export interface ContractWorkbenchUnifiedStageCounts {
  in_approval: number;
  pending_seal: number;
  pending_archive_upload: number;
  pending_archive_confirm_or_confirm: number;
  returned_for_revision: number;
}

export interface ContractLedgerCategoryCounts {
  inside: number;
  outside: number;
  upward: number;
  owner: number;
}

export interface ContractLedgerEffectiveCrossCount {
  effectiveTotal: number;
  effectiveByCategory: ContractLedgerCategoryCounts;
  unclassifiedCount: number;
}

export interface ContractWorkbenchUnifiedResponse {
  items: ContractWorkbenchUnifiedRow[];
  meta: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
  viewCounts: ContractWorkbenchUnifiedViewCounts;
  stageCounts: ContractWorkbenchUnifiedStageCounts;
  effectiveCrossCount: ContractLedgerEffectiveCrossCount;
}

export interface ContractLedgerCrossCountsResponse extends ContractLedgerEffectiveCrossCount {
  inProgressTotal: number;
  inProgressByCategory: ContractLedgerCategoryCounts;
  inProgressUnclassifiedCount?: number;
}
