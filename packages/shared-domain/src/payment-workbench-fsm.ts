/**
 * 付款工作台统一状态机（方案 B 第 2 期单一真相源，根治 B2/B15/B22 隐式状态机）。
 *
 * 核心不变量（老板拍板 P1 / 1A 迁出）：
 * - 已全额付清（且无未决退款回退）的付款申请单彻底退出「付款工作台」，实付事实沉淀于「合同付款台账」；
 * - 审批中、已批待付、部分付款（未短结）、容量暂停中以及 3 类待确认实付/更正保留在「付款工作台 · 办理中」；
 * - `#1009` 主动短结/整单作废（与旧余款撤回）不会改写 `PaymentRequest.status`，
 *   本模块必须显式结合 `status`、`remainingWithdrawnCents`、`remainingVoidedAt`、`paidAmountCents`、`approvedAmountCents`
 *   进行唯一权威归桶与文案投影，禁止各服务和前端各自拼写 `if/else`。
 */

export const PAYMENT_WORKBENCH_BUCKETS = [
  "in_progress",
  "my_drafts",
  "returned_for_revision",
  "ended"
] as const;

export type PaymentWorkbenchBucket = (typeof PAYMENT_WORKBENCH_BUCKETS)[number];

export const PAYMENT_WORKBENCH_BUCKET_LABELS: Readonly<Record<PaymentWorkbenchBucket, string>> =
  Object.freeze({
    in_progress: "办理中",
    my_drafts: "我的草稿",
    returned_for_revision: "退回待修改",
    ended: "已结束/已作废"
  });

export const PAYMENT_WORKBENCH_STAGES = [
  "in_approval",
  "approved_pending_payment",
  "partially_paid",
  "pending_confirm",
  "paused",
  "draft",
  "returned",
  "ended"
] as const;

export type PaymentWorkbenchStage = (typeof PAYMENT_WORKBENCH_STAGES)[number];

export const PAYMENT_WORKBENCH_STAGE_LABELS: Readonly<Record<PaymentWorkbenchStage, string>> =
  Object.freeze({
    in_approval: "审批中",
    approved_pending_payment: "已批待付",
    partially_paid: "部分付款",
    pending_confirm: "待确认补录/更正",
    paused: "容量暂停中",
    draft: "草稿待提交",
    returned: "退回待修改",
    ended: "已结束"
  });

export const PAYMENT_WORKBENCH_STAGE_FILTERS = [
  "in_approval",
  "approved_pending_payment",
  "partially_paid",
  "pending_confirm",
  "returned_for_revision"
] as const;

export type PaymentWorkbenchStageFilter = (typeof PAYMENT_WORKBENCH_STAGE_FILTERS)[number];

export const PAYMENT_WORKBENCH_RELATIONSHIPS = [
  "inside",
  "outside",
  "non_contract",
  "unclassified"
] as const;

export type PaymentWorkbenchRelationship = (typeof PAYMENT_WORKBENCH_RELATIONSHIPS)[number];

export const PAYMENT_WORKBENCH_RELATIONSHIP_LABELS: Readonly<
  Record<PaymentWorkbenchRelationship, string>
> = Object.freeze({
  inside: "表内合同（我方签约）",
  outside: "表外合同（施工企业签约）",
  non_contract: "无合同支出",
  unclassified: "待确认分类"
});

export const PAYMENT_WORKBENCH_RECORD_KINDS = [
  "payment_request",
  "user_form_draft",
  "affiliate_payment_fact",
  "contract_proxy_execution",
  "payment_execution_correction"
] as const;

export type PaymentWorkbenchRecordKind = (typeof PAYMENT_WORKBENCH_RECORD_KINDS)[number];

export const PAYMENT_WORKBENCH_SOURCE_MODES = [
  "payment_request",
  "fund_plan_payment",
  "form_draft",
  "affiliate_payment_record",
  "proxy_execution",
  "execution_correction"
] as const;

export type PaymentWorkbenchSourceMode = (typeof PAYMENT_WORKBENCH_SOURCE_MODES)[number];

export const PAYMENT_WORKBENCH_SOURCE_MODE_LABELS: Readonly<
  Record<PaymentWorkbenchSourceMode, string>
> = Object.freeze({
  payment_request: "合同付款申请",
  fund_plan_payment: "资金计划子付款",
  form_draft: "暂存表单草稿",
  affiliate_payment_record: "表外实付补录",
  proxy_execution: "跨主体代付登记",
  execution_correction: "实付更正复核"
});

export const PAYMENT_WORKBENCH_CLOSURE_KINDS = [
  "paid_full",
  "short_closed_void",
  "short_closed_withdrawn",
  "full_unpaid_void",
  "full_unpaid_withdrawn",
  "terminal_status"
] as const;

export type PaymentWorkbenchClosureKind = (typeof PAYMENT_WORKBENCH_CLOSURE_KINDS)[number];

/** 覆盖付款域全部源表状态（补齐 `in_approval`/`withdrawn`/`voided` 及 `#1009` 短结/整单作废，修复 B15）。 */
export const PAYMENT_WORKBENCH_STATUS_LABELS: Readonly<Record<string, string>> = Object.freeze({
  draft: "草稿待提交",
  in_approval: "审批中",
  approval_pending: "审批中",
  approved_pending_payment: "已批待付",
  partially_paid: "部分付款",
  paid: "已全额付清",
  completed: "已完成",
  capacity_suspended: "结算调减暂停中",
  pending_confirm: "待主管复核确认",
  returned: "已退回待修改",
  returned_for_revision: "退回待修改",
  withdrawn_for_revision: "撤回待修改",
  approval_rejected: "审批已驳回",
  rejected: "审批已驳回",
  withdrawn: "已撤回",
  voided: "已作废",
  abandoned: "已放弃",
  cancelled: "已取消",
  voided_full_unpaid: "已整单作废（未付）",
  remainder_withdrawn_full: "余款已整单撤回（未付）",
  short_closed_void: "已按实结清（余款已作废）",
  short_closed_withdrawn: "已按实结清（余款已撤回）"
});

export function isPaymentWorkbenchBucket(value: unknown): value is PaymentWorkbenchBucket {
  return (
    typeof value === "string" &&
    (PAYMENT_WORKBENCH_BUCKETS as readonly string[]).includes(value)
  );
}

export function isPaymentWorkbenchStageFilter(
  value: unknown
): value is PaymentWorkbenchStageFilter {
  return (
    typeof value === "string" &&
    (PAYMENT_WORKBENCH_STAGE_FILTERS as readonly string[]).includes(value)
  );
}

export function isPaymentWorkbenchRelationship(
  value: unknown
): value is PaymentWorkbenchRelationship {
  return (
    typeof value === "string" &&
    (PAYMENT_WORKBENCH_RELATIONSHIPS as readonly string[]).includes(value)
  );
}

export function isPaymentWorkbenchSourceMode(
  value: unknown
): value is PaymentWorkbenchSourceMode {
  return (
    typeof value === "string" &&
    (PAYMENT_WORKBENCH_SOURCE_MODES as readonly string[]).includes(value)
  );
}

export function paymentWorkbenchBucketLabel(bucket: PaymentWorkbenchBucket): string {
  return PAYMENT_WORKBENCH_BUCKET_LABELS[bucket];
}

export function paymentWorkbenchStageLabel(stage: PaymentWorkbenchStage): string {
  return PAYMENT_WORKBENCH_STAGE_LABELS[stage];
}

export function paymentWorkbenchRelationshipLabel(
  relationship: PaymentWorkbenchRelationship
): string {
  return PAYMENT_WORKBENCH_RELATIONSHIP_LABELS[relationship];
}

export function paymentWorkbenchSourceModeLabel(mode: PaymentWorkbenchSourceMode): string {
  return PAYMENT_WORKBENCH_SOURCE_MODE_LABELS[mode];
}

export function paymentWorkbenchStatusLabel(
  status: string,
  options?: {
    bucket?: PaymentWorkbenchBucket | null;
    isWithdrawn?: boolean;
  }
): string {
  if (status === "draft" && options?.bucket === "returned_for_revision") {
    return options.isWithdrawn ? "撤回待修改" : "退回待修改";
  }
  return PAYMENT_WORKBENCH_STATUS_LABELS[status] ?? "状态待核对";
}

export function formatPaymentCentsDisplay(cents: bigint): string {
  const negative = cents < 0n;
  const abs = negative ? -cents : cents;
  const yuan = abs / 100n;
  const fen = String(abs % 100n).padStart(2, "0");
  const formattedYuan = yuan.toString().replace(/\B(?=(\d{3})+(?!\d))/gu, ",");
  return `${negative ? "-¥" : "¥"}${formattedYuan}.${fen}`;
}

export function matchesPaymentWorkbenchStageFilter(
  stage: PaymentWorkbenchStage,
  bucket: PaymentWorkbenchBucket,
  filter: PaymentWorkbenchStageFilter,
  paidAmountCents: bigint = 0n
): boolean {
  if (filter === "in_approval") {
    return bucket === "in_progress" && stage === "in_approval";
  }
  if (filter === "approved_pending_payment") {
    return (
      bucket === "in_progress" &&
      (stage === "approved_pending_payment" || (stage === "paused" && paidAmountCents <= 0n))
    );
  }
  if (filter === "partially_paid") {
    return (
      bucket === "in_progress" &&
      (stage === "partially_paid" || (stage === "paused" && paidAmountCents > 0n))
    );
  }
  if (filter === "pending_confirm") {
    return bucket === "in_progress" && stage === "pending_confirm";
  }
  return bucket === "returned_for_revision";
}

export interface PaymentRequestWorkbenchClassificationResult {
  includeInWorkbench: boolean;
  bucket: PaymentWorkbenchBucket | null;
  stage: PaymentWorkbenchStage | null;
  closureKind: PaymentWorkbenchClosureKind | null;
  effectiveStatus: string;
  statusLabel: string;
  payableAmountCents: bigint;
  netPaidAmountCents: bigint;
  remainingAmountCents: bigint;
  voidedRemainingAmountCents: bigint | null;
  isRemainingVoided: boolean;
  paymentProgressSummary: string | null;
}

export interface ClassifyPaymentRequestWorkbenchInput {
  status: string;
  requestedAmountCents: bigint;
  approvedAmountCents?: bigint | null;
  paidAmountCents: bigint;
  remainingWithdrawnCents?: bigint | null;
  remainingVoidedAt?: Date | string | null;
  hasReturnedApprovalFacts?: boolean;
  latestApprovalStatus?: string | null;
  isCapacitySuspended?: boolean;
}

/**
 * 权威分类：`PaymentRequest` 付款工作台状态机（含 `#1009` 短结/整单作废、P1 全额付清迁出、退款重开待付）。
 */
export function classifyPaymentRequestForWorkbench(
  input: ClassifyPaymentRequestWorkbenchInput
): PaymentRequestWorkbenchClassificationResult {
  const status = input.status;
  const payableAmountCents = input.approvedAmountCents ?? input.requestedAmountCents;
  const netPaidAmountCents = input.paidAmountCents > 0n ? input.paidAmountCents : 0n;
  const hasRemainderClosed =
    input.remainingWithdrawnCents !== null && input.remainingWithdrawnCents !== undefined;
  const voidedRemainingAmountCents = hasRemainderClosed
    ? input.remainingWithdrawnCents!
    : null;
  const isRemainingVoided =
    hasRemainderClosed &&
    input.remainingVoidedAt !== null &&
    input.remainingVoidedAt !== undefined;

  // 1. 明确终态（驳回 / 撤回 / 作废 / 放弃） -> ended
  if (
    status === "approval_rejected" ||
    status === "rejected" ||
    status === "withdrawn" ||
    status === "voided" ||
    status === "abandoned"
  ) {
    return {
      includeInWorkbench: true,
      bucket: "ended",
      stage: "ended",
      closureKind: "terminal_status",
      effectiveStatus: status,
      statusLabel: paymentWorkbenchStatusLabel(status),
      payableAmountCents,
      netPaidAmountCents,
      remainingAmountCents: 0n,
      voidedRemainingAmountCents,
      isRemainingVoided,
      paymentProgressSummary: null
    };
  }

  // 2. 草稿态：区分审批退回/撤回待改 vs 普通未送审草稿（根治 B9）
  if (status === "draft") {
    const isWithdrawn = input.latestApprovalStatus === "withdrawn";
    const isReturned =
      Boolean(input.hasReturnedApprovalFacts) ||
      input.latestApprovalStatus === "returned" ||
      isWithdrawn;
    if (isReturned) {
      const effectiveStatus = isWithdrawn ? "withdrawn_for_revision" : "returned_for_revision";
      return {
        includeInWorkbench: true,
        bucket: "returned_for_revision",
        stage: "returned",
        closureKind: null,
        effectiveStatus,
        statusLabel: paymentWorkbenchStatusLabel(effectiveStatus),
        payableAmountCents,
        netPaidAmountCents,
        remainingAmountCents: payableAmountCents > 0n ? payableAmountCents : 0n,
        voidedRemainingAmountCents: null,
        isRemainingVoided: false,
        paymentProgressSummary: null
      };
    }
    return {
      includeInWorkbench: true,
      bucket: "my_drafts",
      stage: "draft",
      closureKind: null,
      effectiveStatus: "draft",
      statusLabel: paymentWorkbenchStatusLabel("draft"),
      payableAmountCents,
      netPaidAmountCents,
      remainingAmountCents: payableAmountCents > 0n ? payableAmountCents : 0n,
      voidedRemainingAmountCents: null,
      isRemainingVoided: false,
      paymentProgressSummary: null
    };
  }

  // 3. 审批中（兼容 `approval_pending` 与 `in_approval`）
  if (status === "approval_pending" || status === "in_approval") {
    return {
      includeInWorkbench: true,
      bucket: "in_progress",
      stage: "in_approval",
      closureKind: null,
      effectiveStatus: "approval_pending",
      statusLabel: paymentWorkbenchStatusLabel("approval_pending"),
      payableAmountCents,
      netPaidAmountCents,
      remainingAmountCents:
        payableAmountCents > netPaidAmountCents ? payableAmountCents - netPaidAmountCents : 0n,
      voidedRemainingAmountCents: null,
      isRemainingVoided: false,
      paymentProgressSummary: null
    };
  }

  // 4. `#1009` 短结/整单作废（或旧余款撤回）：不改 DB status，必须显式检查 remainingWithdrawnCents！
  if (hasRemainderClosed) {
    const voidedAmount = voidedRemainingAmountCents ?? 0n;
    if (netPaidAmountCents === 0n) {
      const effectiveStatus = isRemainingVoided ? "voided_full_unpaid" : "remainder_withdrawn_full";
      const closureKind: PaymentWorkbenchClosureKind = isRemainingVoided
        ? "full_unpaid_void"
        : "full_unpaid_withdrawn";
      const actionWord = isRemainingVoided ? "整单作废" : "余款已整单撤回";
      return {
        includeInWorkbench: true,
        bucket: "ended",
        stage: "ended",
        closureKind,
        effectiveStatus,
        statusLabel: paymentWorkbenchStatusLabel(effectiveStatus),
        payableAmountCents,
        netPaidAmountCents: 0n,
        remainingAmountCents: 0n,
        voidedRemainingAmountCents: voidedAmount,
        isRemainingVoided,
        paymentProgressSummary: `0 实付 · ${actionWord} ${formatPaymentCentsDisplay(voidedAmount)}`
      };
    }

    const effectiveStatus = isRemainingVoided ? "short_closed_void" : "short_closed_withdrawn";
    const closureKind: PaymentWorkbenchClosureKind = isRemainingVoided
      ? "short_closed_void"
      : "short_closed_withdrawn";
    const tailWord = isRemainingVoided ? "作废" : "撤回";
    return {
      includeInWorkbench: true,
      bucket: "ended",
      stage: "ended",
      closureKind,
      effectiveStatus,
      statusLabel: paymentWorkbenchStatusLabel(effectiveStatus),
      payableAmountCents,
      netPaidAmountCents,
      remainingAmountCents: 0n,
      voidedRemainingAmountCents: voidedAmount,
      isRemainingVoided,
      paymentProgressSummary: `已实付 ${formatPaymentCentsDisplay(netPaidAmountCents)} · 余款 ${formatPaymentCentsDisplay(voidedAmount)} ${tailWord}`
    };
  }

  // 5. 全额付清（P1 / 1A）：彻底退出工作台，落入合同付款台账；
  //    若曾标记 paid 但退款/负向更正后 netPaid < payable，则自动重回待续付！
  const remainingAmountCents =
    payableAmountCents > netPaidAmountCents ? payableAmountCents - netPaidAmountCents : 0n;
  const isFullyPaid =
    (status === "paid" && remainingAmountCents === 0n) ||
    ((status === "approved_pending_payment" || status === "partially_paid") &&
      remainingAmountCents === 0n);

  if (isFullyPaid) {
    return {
      includeInWorkbench: false,
      bucket: null,
      stage: null,
      closureKind: "paid_full",
      effectiveStatus: "paid",
      statusLabel: paymentWorkbenchStatusLabel("paid"),
      payableAmountCents,
      netPaidAmountCents,
      remainingAmountCents: 0n,
      voidedRemainingAmountCents: null,
      isRemainingVoided: false,
      paymentProgressSummary: null
    };
  }

  // 6. 已批待付 / 部分付款（含退款回退重开与结算调减暂停中）
  if (
    status === "approved_pending_payment" ||
    status === "partially_paid" ||
    status === "paid"
  ) {
    if (input.isCapacitySuspended) {
      return {
        includeInWorkbench: true,
        bucket: "in_progress",
        stage: "paused",
        closureKind: null,
        effectiveStatus: "capacity_suspended",
        statusLabel: paymentWorkbenchStatusLabel("capacity_suspended"),
        payableAmountCents,
        netPaidAmountCents,
        remainingAmountCents,
        voidedRemainingAmountCents: null,
        isRemainingVoided: false,
        paymentProgressSummary:
          netPaidAmountCents > 0n
            ? `已付 ${formatPaymentCentsDisplay(netPaidAmountCents)} · 待付 ${formatPaymentCentsDisplay(remainingAmountCents)}（容量暂停）`
            : `待付 ${formatPaymentCentsDisplay(remainingAmountCents)}（容量暂停）`
      };
    }

    if (netPaidAmountCents > 0n) {
      return {
        includeInWorkbench: true,
        bucket: "in_progress",
        stage: "partially_paid",
        closureKind: null,
        effectiveStatus: "partially_paid",
        statusLabel: paymentWorkbenchStatusLabel("partially_paid"),
        payableAmountCents,
        netPaidAmountCents,
        remainingAmountCents,
        voidedRemainingAmountCents: null,
        isRemainingVoided: false,
        paymentProgressSummary: `已付 ${formatPaymentCentsDisplay(netPaidAmountCents)} · 待付 ${formatPaymentCentsDisplay(remainingAmountCents)}`
      };
    }

    return {
      includeInWorkbench: true,
      bucket: "in_progress",
      stage: "approved_pending_payment",
      closureKind: null,
      effectiveStatus: "approved_pending_payment",
      statusLabel: paymentWorkbenchStatusLabel("approved_pending_payment"),
      payableAmountCents,
      netPaidAmountCents: 0n,
      remainingAmountCents,
      voidedRemainingAmountCents: null,
      isRemainingVoided: false,
      paymentProgressSummary: `待付 ${formatPaymentCentsDisplay(remainingAmountCents)}`
    };
  }

  return {
    includeInWorkbench: false,
    bucket: null,
    stage: null,
    closureKind: null,
    effectiveStatus: status,
    statusLabel: paymentWorkbenchStatusLabel(status),
    payableAmountCents,
    netPaidAmountCents,
    remainingAmountCents,
    voidedRemainingAmountCents,
    isRemainingVoided,
    paymentProgressSummary: null
  };
}

export interface PendingConfirmPaymentWorkbenchResult {
  includeInWorkbench: boolean;
  bucket: PaymentWorkbenchBucket | null;
  stage: PaymentWorkbenchStage | null;
  effectiveStatus: string;
  statusLabel: string;
}

/** 权威分类：表外施工企业实付待确认 / 跨主体代付待确认 / 实付更正待复核。 */
export function classifyPendingConfirmPaymentForWorkbench(input: {
  status: string;
}): PendingConfirmPaymentWorkbenchResult {
  if (input.status === "pending_confirm") {
    return {
      includeInWorkbench: true,
      bucket: "in_progress",
      stage: "pending_confirm",
      effectiveStatus: "pending_confirm",
      statusLabel: paymentWorkbenchStatusLabel("pending_confirm")
    };
  }
  if (input.status === "draft") {
    return {
      includeInWorkbench: true,
      bucket: "my_drafts",
      stage: "draft",
      effectiveStatus: "draft",
      statusLabel: paymentWorkbenchStatusLabel("draft")
    };
  }
  if (input.status === "returned" || input.status === "withdrawn") {
    return {
      includeInWorkbench: true,
      bucket: "returned_for_revision",
      stage: "returned",
      effectiveStatus: input.status,
      statusLabel: paymentWorkbenchStatusLabel(input.status)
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
      effectiveStatus: input.status,
      statusLabel: paymentWorkbenchStatusLabel(input.status)
    };
  }
  return {
    includeInWorkbench: false,
    bucket: null,
    stage: null,
    effectiveStatus: input.status,
    statusLabel: paymentWorkbenchStatusLabel(input.status)
  };
}

/** 资金工作台合同付款短结/整单作废口径（与工作台、详情页保持单一真相源，根治 B2）。 */
export function classifyContractPaymentForFundsWorkbench(input: {
  status: string;
  paidAmountCents: bigint | null;
  remainingWithdrawnCents?: bigint | null;
  remainingVoidedAt?: Date | string | null;
}): {
  isShortClosed: boolean;
  isFullUnpaidVoid: boolean;
  isVoidedRemainder: boolean;
  statusLabel: string | null;
} {
  const hasRemainderClosed =
    input.remainingWithdrawnCents !== null && input.remainingWithdrawnCents !== undefined;
  if (!hasRemainderClosed) {
    return {
      isShortClosed: false,
      isFullUnpaidVoid: false,
      isVoidedRemainder: false,
      statusLabel: null
    };
  }
  const isVoidedRemainder =
    input.remainingVoidedAt !== null && input.remainingVoidedAt !== undefined;
  const paidCents = input.paidAmountCents ?? 0n;
  if (paidCents === 0n) {
    return {
      isShortClosed: false,
      isFullUnpaidVoid: true,
      isVoidedRemainder,
      statusLabel: isVoidedRemainder ? "已整单作废" : "余款已撤回"
    };
  }
  return {
    isShortClosed: true,
    isFullUnpaidVoid: false,
    isVoidedRemainder,
    statusLabel: isVoidedRemainder ? "已作废未付余款" : "余款已撤回"
  };
}

export interface PaymentWorkbenchUnifiedRow {
  rowKey: string;
  recordKind: PaymentWorkbenchRecordKind;
  entityId: string;
  paymentRequestId: string | null;
  draftId: string | null;
  code: string;
  title: string;
  relationship: PaymentWorkbenchRelationship;
  relationshipLabel: string;
  sourceMode: PaymentWorkbenchSourceMode;
  sourceModeLabel: string;
  projectId: string | null;
  projectName: string;
  projectContractingMode: string | null;
  contractId: string | null;
  contractNo: string | null;
  contractName: string | null;
  signingParty: string;
  payeeName: string;
  requestedAmountCents: string | null;
  approvedAmountCents: string | null;
  payableAmountCents: string | null;
  paidAmountCents: string;
  remainingAmountCents: string;
  voidedRemainingAmountCents: string | null;
  isRemainingVoided: boolean;
  amountDisplay: string;
  paymentProgressSummary: string | null;
  status: string;
  statusLabel: string;
  bucket: PaymentWorkbenchBucket;
  stage: PaymentWorkbenchStage;
  stageLabel: string;
  closureKind: PaymentWorkbenchClosureKind | null;
  capacitySuspended: boolean;
  currentHandlerLabel: string;
  currentHandlerNames?: string[];
  currentHandlerMode?: "single" | "any" | "all";
  currentHandlerSubtitle?: string | null;
  myApprovalTurnState?: "current" | "upcoming" | "none" | null;
  nodesAheadCount?: number | null;
  myUpcomingNodeName?: string | null;
  isMyTurn: boolean;
  returnReason: string | null;
  paymentPlanId: string | null;
  paymentPlanCode: string | null;
  paymentPlanTitle: string | null;
  paymentSubjectType: string | null;
  ownerUserId: string | null;
  ownerName: string;
  createdAt: string;
  updatedAt: string;
  targetPath: string;
  primaryActionLabel: string;
  canDeleteDraft: boolean;
  canAbandonReturned: boolean;
}

export interface PaymentWorkbenchUnifiedViewCounts {
  in_progress: number;
  my_drafts: number;
  returned_for_revision: number;
  ended: number;
}

export interface PaymentWorkbenchUnifiedStageCounts {
  in_approval: number;
  approved_pending_payment: number;
  partially_paid: number;
  pending_confirm: number;
  returned_for_revision: number;
}

export interface PaymentLedgerCategoryCounts {
  inside: number;
  outside: number;
  non_contract: number;
}

export interface PaymentLedgerPaidCrossCount {
  canReadLedger: boolean;
  paidTotal: number;
  paidByCategory: PaymentLedgerCategoryCounts;
  unclassifiedCount: number;
}

export interface PaymentWorkbenchUnifiedResponse {
  items: PaymentWorkbenchUnifiedRow[];
  meta: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
  viewCounts: PaymentWorkbenchUnifiedViewCounts;
  stageCounts: PaymentWorkbenchUnifiedStageCounts;
  paidLedgerCrossCount: PaymentLedgerPaidCrossCount;
}

export interface PaymentLedgerInProgressStageCounts {
  in_approval: number;
  approved_pending_payment: number;
  partially_paid: number;
  pending_confirm: number;
}

export interface PaymentLedgerCrossCountsResponse {
  paidTotal: number;
  paidByCategory: PaymentLedgerCategoryCounts;
  unclassifiedCount: number;
  inProgressTotal: number;
  inProgressByStage: PaymentLedgerInProgressStageCounts;
}
