import type { ContractRelationship } from "./contract-relationship";

/**
 * 结算工作台统一状态机（方案 B 第 3 期单一真相源，根治 B12/B15/B22 隐式状态机）。
 *
 * 核心不变量（老板拍板 S1 / 1A 迁出）：
 * - 已确认/已生效的正式结算绝不进入「结算工作台」，统一沉淀于「结算台账」；
 * - 一次性收口 4 套真实在办结算源表（`SignedContractSettlement`、`ProjectAffiliateSettlementFact`、
 *   `ProjectUpstreamSettlement`、旧 `Settlement` 非生效态），彻底剔除点开必报 404 的旧 `SettlementDraft`（B12）；
 * - 所有状态归桶、阶段划分、正负方向、中文状态标签一律经本模块纯函数导出，禁止前端与其他 Service 各自猜状态。
 */

export const SETTLEMENT_WORKBENCH_BUCKETS = [
  "in_progress",
  "my_drafts",
  "returned_for_revision",
  "ended"
] as const;

export type SettlementWorkbenchBucket = (typeof SETTLEMENT_WORKBENCH_BUCKETS)[number];

export const SETTLEMENT_WORKBENCH_BUCKET_LABELS: Readonly<
  Record<SettlementWorkbenchBucket, string>
> = Object.freeze({
  in_progress: "办理中",
  my_drafts: "我的草稿",
  returned_for_revision: "退回待修改",
  ended: "已结束/已作废"
});

export const SETTLEMENT_WORKBENCH_STAGES = [
  "pending_review",
  "pending_confirm",
  "legacy_in_progress",
  "draft",
  "returned",
  "ended"
] as const;

export type SettlementWorkbenchStage = (typeof SETTLEMENT_WORKBENCH_STAGES)[number];

export const SETTLEMENT_WORKBENCH_STAGE_LABELS: Readonly<Record<SettlementWorkbenchStage, string>> =
  Object.freeze({
    pending_review: "待合同主管复核",
    pending_confirm: "表外/对上/业主待确认",
    legacy_in_progress: "旧流程在办",
    draft: "草稿待提交",
    returned: "退回待修改",
    ended: "已结束"
  });

export const SETTLEMENT_WORKBENCH_STAGE_FILTERS = [
  "pending_review",
  "pending_confirm",
  "legacy_in_progress",
  "returned_for_revision"
] as const;

export type SettlementWorkbenchStageFilter = (typeof SETTLEMENT_WORKBENCH_STAGE_FILTERS)[number];

export const SETTLEMENT_WORKBENCH_DIRECTIONS = ["positive", "negative"] as const;

export type SettlementWorkbenchDirectionFilter = (typeof SETTLEMENT_WORKBENCH_DIRECTIONS)[number];
export type SettlementWorkbenchDirection = SettlementWorkbenchDirectionFilter | "unknown";

export const SETTLEMENT_WORKBENCH_DIRECTION_LABELS: Readonly<
  Record<SettlementWorkbenchDirection, string>
> = Object.freeze({
  positive: "正数结算",
  negative: "负数冲减",
  unknown: "待填写"
});

export const SETTLEMENT_WORKBENCH_RECORD_KINDS = [
  "signed_contract_settlement",
  "affiliate_settlement_fact",
  "upstream_owner_settlement",
  "legacy_settlement"
] as const;

export type SettlementWorkbenchRecordKind = (typeof SETTLEMENT_WORKBENCH_RECORD_KINDS)[number];

export const SETTLEMENT_WORKBENCH_SOURCE_MODES = [
  "signed_settlement",
  "affiliate_settlement_record",
  "owner_settlement_record",
  "legacy_system_settlement"
] as const;

export type SettlementWorkbenchSourceMode = (typeof SETTLEMENT_WORKBENCH_SOURCE_MODES)[number];

export const SETTLEMENT_WORKBENCH_SOURCE_MODE_LABELS: Readonly<
  Record<SettlementWorkbenchSourceMode, string>
> = Object.freeze({
  signed_settlement: "已签结算登记",
  affiliate_settlement_record: "表外/对上结算补录",
  owner_settlement_record: "业主结算登记",
  legacy_system_settlement: "旧流程结算"
});

/** 覆盖结算域全部源表状态（根治 B15：永久驳回明确区分于退回待修改）。 */
export const SETTLEMENT_WORKBENCH_STATUS_LABELS: Readonly<Record<string, string>> = Object.freeze({
  draft: "草稿待提交",
  pending_review: "待合同主管复核",
  pending_confirm: "待主管复核确认",
  returned: "退回待修改",
  returned_for_revision: "退回待修改",
  withdrawn: "已撤回待修改",
  in_approval: "审批中",
  approval_pending: "审批中",
  pending_generation: "待生成结算文件",
  approved_pending_archive: "待上传签认件",
  archive_pending: "待归档确认",
  pending_archive_confirm: "待归档确认",
  confirmed: "已确认生效",
  effective: "已生效",
  partially_paid: "部分付款",
  paid: "已付清",
  approval_rejected: "审批已驳回",
  rejected: "审批已驳回",
  voided: "已作废",
  abandoned: "已放弃"
});

export function isSettlementWorkbenchBucket(value: unknown): value is SettlementWorkbenchBucket {
  return (
    typeof value === "string" &&
    (SETTLEMENT_WORKBENCH_BUCKETS as readonly string[]).includes(value)
  );
}

export function isSettlementWorkbenchStageFilter(
  value: unknown
): value is SettlementWorkbenchStageFilter {
  return (
    typeof value === "string" &&
    (SETTLEMENT_WORKBENCH_STAGE_FILTERS as readonly string[]).includes(value)
  );
}

export function isSettlementWorkbenchDirectionFilter(
  value: unknown
): value is SettlementWorkbenchDirectionFilter {
  return (
    typeof value === "string" &&
    (SETTLEMENT_WORKBENCH_DIRECTIONS as readonly string[]).includes(value)
  );
}

export function isSettlementWorkbenchSourceMode(
  value: unknown
): value is SettlementWorkbenchSourceMode {
  return (
    typeof value === "string" &&
    (SETTLEMENT_WORKBENCH_SOURCE_MODES as readonly string[]).includes(value)
  );
}

export function settlementWorkbenchBucketLabel(bucket: SettlementWorkbenchBucket): string {
  return SETTLEMENT_WORKBENCH_BUCKET_LABELS[bucket];
}

export function settlementWorkbenchStageLabel(stage: SettlementWorkbenchStage): string {
  return SETTLEMENT_WORKBENCH_STAGE_LABELS[stage];
}

export function settlementWorkbenchDirectionLabel(
  direction: SettlementWorkbenchDirection
): string {
  return SETTLEMENT_WORKBENCH_DIRECTION_LABELS[direction];
}

export function settlementWorkbenchSourceModeLabel(mode: SettlementWorkbenchSourceMode): string {
  return SETTLEMENT_WORKBENCH_SOURCE_MODE_LABELS[mode];
}

export function settlementWorkbenchStatusLabel(
  status: string,
  options?: {
    bucket?: SettlementWorkbenchBucket | null;
  }
): string {
  if (status === "draft" && options?.bucket === "returned_for_revision") {
    return "退回待修改";
  }
  return SETTLEMENT_WORKBENCH_STATUS_LABELS[status] ?? "状态待核对";
}

export function matchesSettlementWorkbenchStageFilter(
  stage: SettlementWorkbenchStage,
  bucket: SettlementWorkbenchBucket,
  filter: SettlementWorkbenchStageFilter
): boolean {
  if (filter === "pending_review") {
    return bucket === "in_progress" && stage === "pending_review";
  }
  if (filter === "pending_confirm") {
    return bucket === "in_progress" && stage === "pending_confirm";
  }
  if (filter === "legacy_in_progress") {
    return bucket === "in_progress" && stage === "legacy_in_progress";
  }
  return bucket === "returned_for_revision";
}

export function resolveSettlementDirectionFromUnits(
  units: bigint | null
): SettlementWorkbenchDirection {
  if (units === null || units === 0n) return "unknown";
  return units > 0n ? "positive" : "negative";
}

export interface SettlementWorkbenchClassificationResult {
  includeInWorkbench: boolean;
  bucket: SettlementWorkbenchBucket | null;
  stage: SettlementWorkbenchStage | null;
  effectiveStatus: string;
  statusLabel: string;
}

function excludedSettlementResult(status: string): SettlementWorkbenchClassificationResult {
  return {
    includeInWorkbench: false,
    bucket: null,
    stage: null,
    effectiveStatus: status,
    statusLabel: settlementWorkbenchStatusLabel(status)
  };
}

/**
 * 权威分类：`SignedContractSettlement`（已签结算登记主力源表）。
 * - `confirmed` 按 S1（1A 迁出）彻底退出工作台，沉淀于「结算台账」；
 * - `draft` 进 `my_drafts`；`pending_review` 进 `in_progress / pending_review`；
 * - `returned` 进 `returned_for_revision`；作废/放弃/驳回终态进 `ended`。
 */
export function classifySignedContractSettlementForWorkbench(input: {
  state: string;
}): SettlementWorkbenchClassificationResult {
  const { state } = input;
  if (state === "confirmed") {
    return excludedSettlementResult("confirmed");
  }
  if (state === "draft") {
    return {
      includeInWorkbench: true,
      bucket: "my_drafts",
      stage: "draft",
      effectiveStatus: "draft",
      statusLabel: settlementWorkbenchStatusLabel("draft")
    };
  }
  if (state === "pending_review") {
    return {
      includeInWorkbench: true,
      bucket: "in_progress",
      stage: "pending_review",
      effectiveStatus: "pending_review",
      statusLabel: settlementWorkbenchStatusLabel("pending_review")
    };
  }
  if (state === "returned") {
    return {
      includeInWorkbench: true,
      bucket: "returned_for_revision",
      stage: "returned",
      effectiveStatus: "returned",
      statusLabel: settlementWorkbenchStatusLabel("returned")
    };
  }
  if (state === "voided" || state === "abandoned" || state === "rejected") {
    return {
      includeInWorkbench: true,
      bucket: "ended",
      stage: "ended",
      effectiveStatus: state,
      statusLabel: settlementWorkbenchStatusLabel(state)
    };
  }
  return excludedSettlementResult(state);
}

/**
 * 权威分类：`ProjectAffiliateSettlementFact`（表外/对上结算补录）。
 * - `confirmed` 退出工作台落「结算台账」；
 * - `pending_confirm` 进 `in_progress / pending_confirm`；
 * - `voided` / `rejected` / `abandoned` 进 `ended`。
 */
export function classifyAffiliateSettlementFactForWorkbench(input: {
  status: string;
}): SettlementWorkbenchClassificationResult {
  const { status } = input;
  if (status === "confirmed") {
    return excludedSettlementResult("confirmed");
  }
  if (status === "pending_confirm") {
    return {
      includeInWorkbench: true,
      bucket: "in_progress",
      stage: "pending_confirm",
      effectiveStatus: "pending_confirm",
      statusLabel: settlementWorkbenchStatusLabel("pending_confirm")
    };
  }
  if (status === "returned") {
    return {
      includeInWorkbench: true,
      bucket: "returned_for_revision",
      stage: "returned",
      effectiveStatus: "returned",
      statusLabel: settlementWorkbenchStatusLabel("returned")
    };
  }
  if (status === "voided" || status === "rejected" || status === "abandoned") {
    return {
      includeInWorkbench: true,
      bucket: "ended",
      stage: "ended",
      effectiveStatus: status,
      statusLabel: settlementWorkbenchStatusLabel(status)
    };
  }
  return excludedSettlementResult(status);
}

/**
 * 权威分类：`ProjectUpstreamSettlement`（历史业主结算表）。
 * - `voided` 或 `voidedAt != null` 进 `ended`；
 * - `confirmed` 退出工作台落「结算台账」；
 * - `pending_confirm` 进 `in_progress / pending_confirm`。
 */
export function classifyUpstreamOwnerSettlementForWorkbench(input: {
  status: string;
  voidedAt?: Date | string | null;
}): SettlementWorkbenchClassificationResult {
  const { status, voidedAt } = input;
  if (voidedAt != null || status === "voided") {
    return {
      includeInWorkbench: true,
      bucket: "ended",
      stage: "ended",
      effectiveStatus: "voided",
      statusLabel: settlementWorkbenchStatusLabel("voided")
    };
  }
  if (status === "confirmed") {
    return excludedSettlementResult("confirmed");
  }
  if (status === "pending_confirm") {
    return {
      includeInWorkbench: true,
      bucket: "in_progress",
      stage: "pending_confirm",
      effectiveStatus: "pending_confirm",
      statusLabel: settlementWorkbenchStatusLabel("pending_confirm")
    };
  }
  if (status === "returned") {
    return {
      includeInWorkbench: true,
      bucket: "returned_for_revision",
      stage: "returned",
      effectiveStatus: "returned",
      statusLabel: settlementWorkbenchStatusLabel("returned")
    };
  }
  if (status === "rejected" || status === "abandoned") {
    return {
      includeInWorkbench: true,
      bucket: "ended",
      stage: "ended",
      effectiveStatus: status,
      statusLabel: settlementWorkbenchStatusLabel(status)
    };
  }
  return excludedSettlementResult(status);
}

/**
 * 权威分类：旧 `Settlement`（仅非生效态，且不吐出已下线的旧 `SettlementDraft`，根治 B12/B15）。
 * - `effective` / `partially_paid` / `paid` 按 S1（1A 迁出）彻底退出工作台；
 * - `in_approval` / `approval_pending` / `pending_generation` / `approved_pending_archive` /
 *   `archive_pending` / `pending_archive_confirm` 进 `in_progress / legacy_in_progress`；
 * - `draft` / `withdrawn` / `returned` 进 `returned_for_revision`；
 * - `approval_rejected` / `rejected` / `voided` / `abandoned` 进 `ended`（永久驳回绝不标「已退回待修改」）。
 */
export function classifyLegacySettlementForWorkbench(input: {
  status: string;
}): SettlementWorkbenchClassificationResult {
  const { status } = input;
  if (status === "effective" || status === "partially_paid" || status === "paid") {
    return excludedSettlementResult(status);
  }
  if (
    status === "in_approval" ||
    status === "approval_pending" ||
    status === "pending_generation" ||
    status === "approved_pending_archive" ||
    status === "archive_pending" ||
    status === "pending_archive_confirm"
  ) {
    return {
      includeInWorkbench: true,
      bucket: "in_progress",
      stage: "legacy_in_progress",
      effectiveStatus: status,
      statusLabel: settlementWorkbenchStatusLabel(status)
    };
  }
  if (status === "draft" || status === "withdrawn" || status === "returned") {
    return {
      includeInWorkbench: true,
      bucket: "returned_for_revision",
      stage: "returned",
      effectiveStatus: status,
      statusLabel: settlementWorkbenchStatusLabel(status, { bucket: "returned_for_revision" })
    };
  }
  if (
    status === "approval_rejected" ||
    status === "rejected" ||
    status === "voided" ||
    status === "abandoned"
  ) {
    return {
      includeInWorkbench: true,
      bucket: "ended",
      stage: "ended",
      effectiveStatus: status,
      statusLabel: settlementWorkbenchStatusLabel(status)
    };
  }
  return excludedSettlementResult(status);
}

export interface SettlementWorkbenchUnifiedRow {
  rowKey: string;
  recordKind: SettlementWorkbenchRecordKind;
  entityId: string;
  settlementId: string | null;
  sourceMode: SettlementWorkbenchSourceMode;
  sourceModeLabel: string;
  relationship: ContractRelationship;
  relationshipLabel: string;
  direction: SettlementWorkbenchDirection;
  code: string;
  title: string;
  period: string;
  projectId: string;
  projectName: string;
  projectContractingMode: string | null;
  contractKind: string | null;
  contractId: string | null;
  contractNo: string | null;
  contractName: string | null;
  signingParty: string;
  counterparty: string;
  settlementCategory: string | null;
  settlementCategoryLabel: string | null;
  amountCents: string | null;
  amountYuan: string | null;
  amountDisplay: string;
  payableAmountYuan: string | null;
  retentionWithheldYuan: string | null;
  deductionAmountYuan: string | null;
  status: string;
  statusLabel: string;
  bucket: SettlementWorkbenchBucket;
  stage: SettlementWorkbenchStage;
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
}

export interface SettlementWorkbenchUnifiedViewCounts {
  in_progress: number;
  my_drafts: number;
  returned_for_revision: number;
  ended: number;
}

export interface SettlementWorkbenchUnifiedStageCounts {
  pending_review: number;
  pending_confirm: number;
  legacy_in_progress: number;
  returned_for_revision: number;
}

export interface SettlementLedgerCategoryCounts {
  inside: number;
  outside: number;
  upward: number;
  owner: number;
}

export interface SettlementLedgerEffectiveCrossCount {
  canReadLedger: boolean;
  effectiveTotal: number;
  effectiveByCategory: SettlementLedgerCategoryCounts;
  unclassifiedCount: number;
}

export interface SettlementWorkbenchUnifiedResponse {
  items: SettlementWorkbenchUnifiedRow[];
  meta: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
  viewCounts: SettlementWorkbenchUnifiedViewCounts;
  stageCounts: SettlementWorkbenchUnifiedStageCounts;
  effectiveCrossCount: SettlementLedgerEffectiveCrossCount;
}

export interface SettlementLedgerInProgressStageCounts {
  pending_review: number;
  pending_confirm: number;
  legacy_in_progress: number;
}

export interface SettlementLedgerCrossCountsResponse {
  effectiveTotal: number;
  effectiveByCategory: SettlementLedgerCategoryCounts;
  unclassifiedCount: number;
  inProgressTotal: number;
  inProgressByStage: SettlementLedgerInProgressStageCounts;
}
