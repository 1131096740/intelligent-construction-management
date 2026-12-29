import type {
  ContractAdvanceSummaryReadModel,
  ContractPaymentApplicationPreviewReadModel,
  ContractPaymentStageOptionReadModel
} from "@jiangkong/shared-domain";
import type { PrimaryTableCol } from "tdesign-vue-next";
import type {
  PaymentWorkbenchUnifiedRow,
  PaymentWorkbenchUnifiedStageFilter
} from "../../api/payment-core.api";
import type { PersonalTableSort } from "../../app/personal-table-preferences";
import type { JgLedgerColumnDefinition } from "../../app/use-table-preferences";
import { centsTextToYuanText, yuanTextToCentsText } from "../../lib/money";
import { formatBeijingDate, formatBeijingDateTime } from "../../lib/date-display";
import { LEDGER_PENDING_HANDLER_COLUMN_TITLE } from "../../lib/ledger-plain-text";

export type PaymentTone = "default" | "primary" | "warning" | "danger" | "success";

export interface PaymentLedgerFilters {
  projectId: string;
  dateFrom: string;
  dateTo: string;
  status: string;
  keyword: string;
}

export type PaymentFilterKey = keyof PaymentLedgerFilters;

export interface PaymentFilterField {
  key: PaymentFilterKey;
  label: string;
  placeholder: string;
  type: "select" | "keyword" | "date";
}

export interface PaymentSummaryItem {
  label: string;
  value: string;
  tone: PaymentTone;
}

export interface GenericDirectCapacityItem {
  label: string;
  value: string;
}

export type PaymentCreateSourceType =
  | "settlement"
  | "signed_settlement"
  | "contract_due"
  | "contract_advance"
  | "affiliate_settlement_fact"
  | "affiliate_direct_payment";

export interface PaymentCreateSourceOption {
  value: PaymentCreateSourceType;
  label: string;
}

export interface PaymentLedgerRow {
  [key: string]: unknown;
  contractRelationshipLabel?: string;
  contractTypeLabel?: string;
  paymentSourceLabel?: string;
  projectId?: string;
  signingParty?: string;
  counterparty?: string;
  contractName?: string;
  paymentMatter?: string;
  initiatorName?: string;
  id: string;
  paymentNo: string;
  contractNo: string;
  settlementNo: string;
  project: string;
  requestedAmount: string;
  paidAmountCents?: string;
  approvalStatus: string;
  approvalTone: PaymentTone;
  paymentStatus: string;
  paymentTone: PaymentTone;
  currentNode: string;
  currentHandlerNames?: string[];
  currentHandlerMode?: "single" | "any" | "all";
  currentHandlerSubtitle?: string | null;
  myApprovalTurnState?: "current" | "upcoming" | "none" | null;
  nodesAheadCount?: number | null;
  myUpcomingNodeName?: string | null;
  ownerDepartment: string;
  pendingOwner: string;
  stalledFor: string;
  returnReason: string;
  nextAction: string;
  createdAt?: string;
  updatedAt: string;
  sourceType?: string;
  sourceLabel?: string;
  detailPath?: string;
  paymentPlanId?: string | null;
  paymentPlanCode?: string | null;
  paymentPlanTitle?: string | null;
  plannedFundAccountLabel?: string | null;
}

export type PaymentApplicationPreviewSection =
  ContractPaymentApplicationPreviewReadModel["sections"][number];

export interface PaymentApplicationPreviewRow {
  id: string;
  source: string;
  currentSettlementAmount: string;
  cumulativeBeforeAmount: string;
  cumulativeAfterAmount: string;
  effectiveAt: string;
  expectedPayableAt: string;
  paymentRule: string;
  invoiceRequirement: string;
  dueStatus: string;
  includableAmount: string;
  isDue: boolean;
}

export type PaymentCapacityExplanationOperator =
  ContractPaymentApplicationPreviewReadModel["capacityExplanation"][number]["operator"];

export interface PaymentCapacityExplanationItem {
  label: string;
  value: string;
  operator: PaymentCapacityExplanationOperator;
  note: string;
  tone: PaymentTone;
}

export const paymentFilterFields: PaymentFilterField[] = [
  {
    key: "projectId",
    label: "项目",
    placeholder: "全部项目",
    type: "select"
  },
  {
    key: "dateFrom",
    label: "开始日期",
    placeholder: "不限",
    type: "date"
  },
  {
    key: "dateTo",
    label: "结束日期",
    placeholder: "不限",
    type: "date"
  },
  {
    key: "status",
    label: "审批/实付状态",
    placeholder: "全部状态",
    type: "select"
  },
  {
    key: "keyword",
    label: "关键词",
    placeholder: "编号/合同/付款方/收款方/事由/经办人",
    type: "keyword"
  }
];

export const paymentSummaryItems: PaymentSummaryItem[] = [
  { label: "正式申请金额", value: "0", tone: "default" },
  { label: "已实付金额", value: "0", tone: "success" },
  { label: "待审批", value: "0", tone: "warning" },
  { label: "已批待付", value: "0", tone: "warning" },
  { label: "部分付款", value: "0", tone: "warning" },
  { label: "已实付", value: "0", tone: "success" }
];

export const paymentCreateSourceOptions: PaymentCreateSourceOption[] = [
  { value: "contract_due", label: "按合同付款约定直接付款" },
  { value: "contract_advance", label: "合同预付款（先款后货）" },
  { value: "signed_settlement", label: "已签结算最近确认一期" },
  { value: "settlement", label: "单张结算付款" }
];

export const affiliatePaymentCreateSourceOptions: PaymentCreateSourceOption[] = [
  { value: "affiliate_settlement_fact", label: "表外合同已确认结算" },
  { value: "signed_settlement", label: "已签结算最近确认一期" },
  { value: "affiliate_direct_payment", label: "表外直接付款（无结算）" }
];

export const DEFAULT_PAYMENT_LEDGER_SORT: PersonalTableSort = {
  key: "createdAt",
  direction: "desc"
};

export const PAYMENT_LEDGER_COLUMN_DEFINITIONS: readonly JgLedgerColumnDefinition<PaymentLedgerRow>[] =
  [
    {
      key: "matterSummary",
      label: "事项与归属",
      required: true,
      cellRole: "full-name",
      defaultWidth: 268,
      minWidth: 220
    },
    {
      key: "counterparty",
      label: "付款方 / 收款方",
      defaultVisible: true,
      cellRole: "full-name",
      defaultWidth: 236,
      minWidth: 192
    },
    {
      key: "requestedAmount",
      label: "申请金额（元）",
      defaultVisible: true,
      cellRole: "money",
      defaultWidth: 152,
      minWidth: 136,
      align: "right",
      sortable: true,
      foot: "requestedAmountFoot"
    },
    {
      key: "initiatorName",
      label: "经办与日期",
      defaultVisible: true,
      cellRole: "short",
      defaultWidth: 120,
      minWidth: 100,
      sortable: true
    },
    {
      key: "paymentStatus",
      label: "状态与待办",
      defaultVisible: true,
      cellRole: "full-name",
      defaultWidth: 150,
      minWidth: 136
    },
    {
      key: "paymentNo",
      label: "付款编号",
      defaultVisible: false,
      cellRole: "code",
      defaultWidth: 192,
      minWidth: 164
    },
    {
      key: "project",
      label: "项目",
      defaultVisible: false,
      cellRole: "full-name",
      defaultWidth: 220,
      minWidth: 160
    },
    {
      key: "contractName",
      label: "合同名称",
      defaultVisible: false,
      cellRole: "full-name",
      defaultWidth: 220,
      minWidth: 160
    },
    {
      key: "paymentMatter",
      label: "付款事由",
      defaultVisible: false,
      cellRole: "summary",
      defaultWidth: 240,
      minWidth: 180
    },
    {
      key: "paidAmountCents",
      label: "已实付金额（元）",
      defaultVisible: false,
      cellRole: "money",
      defaultWidth: 164,
      minWidth: 140,
      align: "right",
      sortable: true,
      foot: "paidAmountFoot"
    },
    {
      key: "approvalStatus",
      label: "审批状态",
      defaultVisible: false,
      cellRole: "short",
      defaultWidth: 108,
      minWidth: 92
    },
    {
      key: "pendingOwner",
      label: LEDGER_PENDING_HANDLER_COLUMN_TITLE,
      defaultVisible: false,
      cellRole: "full-name",
      defaultWidth: 168,
      minWidth: 124
    },
    {
      key: "createdAt",
      label: "提交时间",
      defaultVisible: false,
      cellRole: "time",
      defaultWidth: 156,
      minWidth: 140,
      sortable: true
    },
    {
      key: "signingParty",
      label: "我方付款主体（甲方）",
      defaultVisible: false,
      cellRole: "full-name",
      defaultWidth: 196,
      minWidth: 156
    },
    {
      key: "contractRelationshipLabel",
      label: "合同分类",
      defaultVisible: false,
      cellRole: "short",
      defaultWidth: 148,
      minWidth: 120
    },
    {
      key: "contractNo",
      label: "关联合同",
      defaultVisible: false,
      cellRole: "code",
      defaultWidth: 184,
      minWidth: 152
    },
    {
      key: "settlementNo",
      label: "付款来源",
      defaultVisible: false,
      cellRole: "code",
      defaultWidth: 156,
      minWidth: 128
    },
    {
      key: "currentNode",
      label: "当前环节",
      defaultVisible: false,
      cellRole: "short",
      defaultWidth: 124,
      minWidth: 100
    },
    {
      key: "stalledFor",
      label: "停留时长",
      defaultVisible: false,
      cellRole: "time",
      defaultWidth: 96,
      minWidth: 84
    },
    {
      key: "returnReason",
      label: "退回原因",
      defaultVisible: false,
      cellRole: "summary",
      defaultWidth: 200,
      minWidth: 150
    },
    {
      key: "nextAction",
      label: "下一步动作",
      defaultVisible: false,
      cellRole: "short",
      defaultWidth: 124,
      minWidth: 100
    },
    {
      key: "updatedAt",
      label: "更新时间",
      defaultVisible: false,
      cellRole: "time",
      defaultWidth: 156,
      minWidth: 140,
      sortable: true
    },
    {
      key: "operation",
      label: "操作",
      required: true,
      fixed: "right",
      cellRole: "actions",
      defaultWidth: 88,
      minWidth: 80,
      resizable: false
    }
  ];

export const defaultPaymentLedgerColumnKeys = [
  "matterSummary",
  "counterparty",
  "requestedAmount",
  "initiatorName",
  "paymentStatus"
] as const;

export function expandPaymentExportColumnKeys(visibleColumnKeys: readonly string[]): string[] {
  const visibleSet = new Set(visibleColumnKeys);
  const expanded: string[] = [];
  const pushUnique = (key: string) => {
    if (!expanded.includes(key)) {
      expanded.push(key);
    }
  };

  for (const key of visibleColumnKeys) {
    if (key === "operation") continue;
    if (key === "matterSummary") {
      pushUnique("paymentNo");
      pushUnique("project");
      pushUnique("contractName");
      pushUnique("paymentMatter");
      continue;
    }
    if (key === "requestedAmount") {
      pushUnique("requestedAmountYuan");
      if (!visibleSet.has("paidAmountCents")) {
        pushUnique("paidAmountYuan");
      }
      continue;
    }
    if (key === "paidAmountCents") {
      pushUnique("paidAmountYuan");
      continue;
    }
    if (key === "paymentStatus") {
      pushUnique("paymentStatus");
      if (!visibleSet.has("approvalStatus")) {
        pushUnique("approvalStatus");
      }
      if (!visibleSet.has("pendingOwner")) {
        pushUnique("pendingOwner");
      }
      continue;
    }
    if (key === "initiatorName") {
      pushUnique("initiatorName");
      if (!visibleSet.has("createdAt")) {
        pushUnique("createdAtIso");
      }
      continue;
    }
    if (key === "createdAt") {
      pushUnique("createdAtIso");
      continue;
    }
    if (key === "updatedAt") {
      pushUnique("updatedAtIso");
      continue;
    }
    pushUnique(key);
  }

  return expanded;
}

export const paymentLedgerColumns: PrimaryTableCol<PaymentLedgerRow>[] =
  PAYMENT_LEDGER_COLUMN_DEFINITIONS.map((column) => ({
    colKey: column.key,
    title: column.label,
    width: column.defaultWidth,
    minWidth: column.minWidth,
    align: column.align,
    fixed: column.fixed,
    ellipsis: false,
    ...(column.sortable ? { sorter: column.sortable } : {})
  }));

export function resolveNextPaymentTableSort(
  incomingSort: PersonalTableSort | null,
  previousSort: PersonalTableSort | null,
  defaultSort: PersonalTableSort = DEFAULT_PAYMENT_LEDGER_SORT
): PersonalTableSort {
  if (incomingSort) {
    return { ...incomingSort };
  }
  const prev = previousSort ?? defaultSort;
  if (
    prev.key === defaultSort.key &&
    prev.direction === "desc" &&
    defaultSort.direction === "desc"
  ) {
    return { key: defaultSort.key, direction: "asc" };
  }
  return { ...defaultSort };
}

export function toPaymentSortQueryParam(sort: PersonalTableSort | null): string | undefined {
  if (!sort) return undefined;
  const fieldMap: Record<string, string> = {
    createdAt: "createdAt",
    initiatorName: "createdAt",
    updatedAt: "updatedAt",
    requestedAmount: "requestedAmountCents",
    paidAmountCents: "paidAmountCents"
  };
  const backendField = fieldMap[sort.key];
  if (!backendField) return undefined;
  return `${backendField}:${sort.direction}`;
}

export function formatPaymentDateTime(value: string | null | undefined): string {
  const trimmed = (value ?? "").trim();
  if (!trimmed || trimmed === "-" || trimmed === "—") return "—";
  return formatBeijingDateTime(trimmed);
}

export const paymentApplicationPreviewColumns: PrimaryTableCol<PaymentApplicationPreviewRow>[] = [
  { colKey: "source", title: "来源", width: 120 },
  { colKey: "currentSettlementAmount", title: "本期结算金额", width: 124, align: "right" },
  { colKey: "cumulativeBeforeAmount", title: "期前累计结算金额", width: 140, align: "right" },
  { colKey: "cumulativeAfterAmount", title: "期后累计结算金额", width: 140, align: "right" },
  { colKey: "effectiveAt", title: "生效日期", width: 108 },
  { colKey: "expectedPayableAt", title: "预计可付日", width: 108 },
  { colKey: "paymentRule", title: "付款规则", minWidth: 168 },
  { colKey: "invoiceRequirement", title: "发票要求", width: 112 },
  { colKey: "dueStatus", title: "当前是否到账期", width: 124 },
  { colKey: "includableAmount", title: "本行可计入金额", width: 132, align: "right" }
];

export const paymentLedgerRows: PaymentLedgerRow[] = [];

export const paymentRules = [
  "普通付款按合同累计已生效结算发起，单张结算入口保留兼容",
  "所有付款审批需董事长或总经理任一人审批",
  "审批通过后进入已批待付，不代表已付款",
  "出纳/财务登记实付并上传付款凭证"
];

export const paymentPaginationBlockReason =
  "系统按当前筛选和权限分页；统计覆盖符合条件的全部记录。";

/** 服务端筛选的项目选项来自台账返回行；状态合并审批与实付标签。 */
export function paymentLedgerFilterOptions(rows: readonly PaymentLedgerRow[]) {
  return {
    projectId: ledgerSelectOptions(
      rows.map((row) => row.projectId ?? ""),
      "全部项目"
    ),
    status: ledgerSelectOptions(
      [...rows.map((row) => row.approvalStatus), ...rows.map((row) => row.paymentStatus)],
      "全部状态"
    )
  };
}

const PAYMENT_STATUS_QUERY_ALIASES: Record<string, string> = {
  paid: "已付款",
  partially_paid: "部分付款",
  approved_pending_payment: "已批待付",
  pending_payment: "已批待付",
  approval_pending: "审批中",
  pending_approval: "审批中",
  in_approval: "审批中",
  returned: "已退回",
  returned_for_revision: "已退回",
  rejected: "已退回",
  approved: "已通过"
};

export function normalizePaymentStatusQuery(raw: unknown): string {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value) return "";
  return PAYMENT_STATUS_QUERY_ALIASES[value.toLowerCase()] ?? value;
}

export function emptyPaymentLedgerFilters(): PaymentLedgerFilters {
  return {
    projectId: "",
    dateFrom: "",
    dateTo: "",
    status: "",
    keyword: ""
  };
}

/** 兼容旧单测的纯函数；页面筛选以服务端为准，不在此扩大可见范围。 */
export function filterPaymentLedgerRows(
  rows: readonly PaymentLedgerRow[],
  filters: PaymentLedgerFilters
): PaymentLedgerRow[] {
  return rows.filter((row) => {
    const keywordText = [
      row.paymentNo,
      row.contractNo,
      row.contractName ?? "",
      row.contractRelationshipLabel ?? "",
      row.contractTypeLabel ?? "",
      row.paymentSourceLabel ?? "",
      row.signingParty ?? "",
      row.counterparty ?? "",
      row.paymentMatter ?? "",
      row.initiatorName ?? "",
      row.settlementNo,
      row.project,
      row.approvalStatus,
      row.paymentStatus,
      row.currentNode,
      row.pendingOwner,
      row.nextAction
    ].join(" ");

    return (
      (!filters.projectId || (row.projectId ?? "") === filters.projectId) &&
      includesText(`${row.approvalStatus} ${row.paymentStatus}`, filters.status) &&
      includesText(keywordText, filters.keyword)
    );
  });
}

function includesText(value: string, query: string) {
  const normalized = query.trim().toLocaleLowerCase();
  if (!normalized) {
    return true;
  }

  return value.toLocaleLowerCase().includes(normalized);
}

function ledgerSelectOptions(values: readonly string[], allLabel: string) {
  const unique = [...new Set(values.filter(Boolean))].sort((left, right) =>
    left.localeCompare(right, "zh-CN")
  );
  return [{ label: allLabel, value: "" }, ...unique.map((value) => ({ label: value, value }))];
}

function formatPaymentCents(amountCents: string | null) {
  return amountCents === null ? "无法计算余额" : `¥${centsTextToYuanText(amountCents)}`;
}

function formatPaymentDate(value: string | null, fallback: string) {
  return formatBeijingDate(value, fallback);
}

export function toPaymentApplicationPreviewRows(
  section: PaymentApplicationPreviewSection
): PaymentApplicationPreviewRow[] {
  return section.rows.map((row) => ({
    id: row.id,
    source: row.source,
    currentSettlementAmount: formatPaymentCents(row.currentSettlementAmountCents),
    cumulativeBeforeAmount: formatPaymentCents(row.cumulativeBeforeAmountCents),
    cumulativeAfterAmount: formatPaymentCents(row.cumulativeAfterAmountCents),
    effectiveAt: formatPaymentDate(row.effectiveAt, "未生效"),
    expectedPayableAt: formatPaymentDate(row.expectedPayableAt, "待计算"),
    paymentRule: row.paymentRule,
    invoiceRequirement: row.invoiceRequirement,
    dueStatus: row.isDue ? "已到账期" : "未到账期",
    includableAmount: formatPaymentCents(row.includableAmountCents),
    isDue: row.isDue
  }));
}

export function toPaymentCapacityExplanationItems(
  preview: ContractPaymentApplicationPreviewReadModel
): PaymentCapacityExplanationItem[] {
  return preview.capacityExplanation.map((item) => ({
    label: item.label,
    value: formatCapacityExplanationAmount(item.amountCents, item.operator),
    operator: item.operator,
    note: item.note ?? "",
    tone: item.tone ?? "default"
  }));
}

export function resolveDefaultDirectPaymentStage(
  preview: ContractPaymentApplicationPreviewReadModel | null
): ContractPaymentStageOptionReadModel | null {
  if (!preview || preview.paymentMode !== "generic_contract_stage") {
    return null;
  }
  return (
    preview.availableStages.find((stage) => !stage.disabledReason) ??
    preview.availableStages[0] ??
    null
  );
}

export function toGenericDirectCapacityItems(
  preview: ContractPaymentApplicationPreviewReadModel,
  stage: ContractPaymentStageOptionReadModel | null
): GenericDirectCapacityItem[] {
  return [
    {
      label: "合同金额",
      value: formatPaymentCents(preview.genericContractCapacity.contractAmountCents)
    },
    {
      label: "合同累计占用",
      value: formatPaymentCents(preview.genericContractCapacity.contractOccupiedCents)
    },
    {
      label: "合同剩余额度",
      value: formatPaymentCents(preview.genericContractCapacity.contractRemainingCents)
    },
    {
      label: "本次最多可申请",
      value: stage
        ? formatPaymentCents(stage.maxRequestableCents)
        : formatPaymentCents(preview.genericContractCapacity.contractRemainingCents)
    }
  ];
}

export function paymentApplicationPreviewRowClassName(row: Pick<PaymentApplicationPreviewRow, "isDue">) {
  return row.isDue ? "" : "preview-row-not-due";
}

function formatCapacityExplanationAmount(
  amountCents: string,
  operator: PaymentCapacityExplanationOperator
) {
  const amount = formatPaymentCents(amountCents);
  if (operator === "subtract") {
    return `-${amount}`;
  }
  if (operator === "result") {
    return `=${amount}`;
  }

  return `+${amount}`;
}

export interface LiveContractAdvanceEvaluation {
  unlimitedTotal: boolean;
  exceedsContractLimit: boolean;
  exceedsThreshold: boolean;
  singleRequestExceedsThreshold: boolean;
  cumulativeExceedsThreshold: boolean;
  singlePercentText: string | null;
  cumulativePercentText: string | null;
  projectedCumulativeAdvanceCents: string;
  limitErrorMessage: string | null;
  warningLabel: string | null;
  warningMessage: string | null;
}

const CLIENT_ADVANCE_WARNING_RATIO_BPS = 3000n;

function formatClientRatioBps(amountCents: bigint, contractAmountCents: bigint, exceedsThreshold: boolean): string {
  const safeAmount = amountCents > 0n ? amountCents : 0n;
  const rounded = (safeAmount * 10000n + contractAmountCents / 2n) / contractAmountCents;
  const clamped =
    exceedsThreshold && rounded <= CLIENT_ADVANCE_WARNING_RATIO_BPS
      ? CLIENT_ADVANCE_WARNING_RATIO_BPS + 1n
      : rounded;
  const value = Number(clamped);
  return `${Math.floor(value / 100)}.${String(value % 100).padStart(2, "0")}%`;
}

export function evaluateClientAdvanceWarning(
  advanceSummary: ContractAdvanceSummaryReadModel | null | undefined,
  requestedAmountYuan: string
): LiveContractAdvanceEvaluation | null {
  if (!advanceSummary) return null;
  let currentCents = 0n;
  if (requestedAmountYuan.trim()) {
    try {
      currentCents = BigInt(yuanTextToCentsText(requestedAmountYuan));
    } catch {
      currentCents = 0n;
    }
  }
  const existing = BigInt(advanceSummary.existingAdvanceOccupiedCents || "0");
  const projected = existing + currentCents;

  if (advanceSummary.unlimitedTotal || !advanceSummary.contractAmountCents) {
    return {
      unlimitedTotal: true,
      exceedsContractLimit: false,
      exceedsThreshold: false,
      singleRequestExceedsThreshold: false,
      cumulativeExceedsThreshold: false,
      singlePercentText: null,
      cumulativePercentText: null,
      projectedCumulativeAdvanceCents: projected.toString(),
      limitErrorMessage: null,
      warningLabel: advanceSummary.currentWarning.label ?? "无固定总价合同",
      warningMessage:
        advanceSummary.currentWarning.message ??
        "当前合同无固定总价，不按比例计算预付红线，请结合合同付款约定与金额说明提交审批。"
    };
  }

  const contractAmountCents = BigInt(advanceSummary.contractAmountCents);
  const remainingCents = BigInt(advanceSummary.contractRemainingCents ?? "0");
  const exceedsContractLimit = currentCents > 0n && currentCents > remainingCents;
  const limitErrorMessage = exceedsContractLimit
    ? `本次申请超过有效合同当前剩余额度，最多可申请 ${formatPaymentCents(advanceSummary.contractRemainingCents)}。`
    : null;

  if (contractAmountCents <= 0n) {
    return {
      unlimitedTotal: true,
      exceedsContractLimit,
      exceedsThreshold: false,
      singleRequestExceedsThreshold: false,
      cumulativeExceedsThreshold: false,
      singlePercentText: null,
      cumulativePercentText: null,
      projectedCumulativeAdvanceCents: projected.toString(),
      limitErrorMessage,
      warningLabel: "无固定总价合同",
      warningMessage: "当前合同无固定总价，请结合合同付款约定与金额说明提交审批。"
    };
  }

  const singleRequestExceedsThreshold =
    currentCents * 10000n > contractAmountCents * CLIENT_ADVANCE_WARNING_RATIO_BPS;
  const cumulativeExceedsThreshold =
    projected * 10000n > contractAmountCents * CLIENT_ADVANCE_WARNING_RATIO_BPS;
  const exceedsThreshold = singleRequestExceedsThreshold || cumulativeExceedsThreshold;
  const singlePercentText = formatClientRatioBps(
    currentCents,
    contractAmountCents,
    singleRequestExceedsThreshold
  );
  const cumulativePercentText = formatClientRatioBps(
    projected,
    contractAmountCents,
    cumulativeExceedsThreshold
  );

  let warningMessage: string | null = null;
  if (exceedsThreshold) {
    if (singleRequestExceedsThreshold && existing > 0n) {
      warningMessage = `本次预付占合同有效总额 ${singlePercentText}，累计预付占合同有效总额 ${cumulativePercentText}（已超过 30% 重点关注线），提交后将标红提醒审批人重点把关。`;
    } else if (singleRequestExceedsThreshold) {
      warningMessage = `本次预付占合同有效总额 ${singlePercentText}（已超过 30% 重点关注线），提交后将标红提醒审批人重点把关。`;
    } else {
      warningMessage = `计入本次申请后，累计预付占合同有效总额 ${cumulativePercentText}（已超过 30% 重点关注线），提交后将标红提醒审批人重点把关。`;
    }
  }

  return {
    unlimitedTotal: false,
    exceedsContractLimit,
    exceedsThreshold,
    singleRequestExceedsThreshold,
    cumulativeExceedsThreshold,
    singlePercentText,
    cumulativePercentText,
    projectedCumulativeAdvanceCents: projected.toString(),
    limitErrorMessage,
    warningLabel: exceedsThreshold ? "预付超 30% 重点关注" : null,
    warningMessage
  };
}

export function canShowContractPaymentApplicationPreview(
  sourceType: PaymentCreateSourceType,
  preview: ContractPaymentApplicationPreviewReadModel | null,
  previewContractVersionId: string,
  currentContractVersionId: string
) {
  if (
    !preview ||
    previewContractVersionId.trim() === "" ||
    previewContractVersionId.trim() !== currentContractVersionId.trim()
  ) {
    return false;
  }
  if (sourceType === "contract_advance") {
    return preview.paymentMode === "contract_advance";
  }
  if (sourceType === "contract_due") {
    return preview.paymentMode !== "contract_advance";
  }
  return false;
}

export const PAYMENT_WORKBENCH_UNIFIED_DEFAULT_SORT: PersonalTableSort = {
  key: "updatedAt",
  direction: "desc"
};

export const paymentWorkbenchStageFilterOptions: ReadonlyArray<{
  value: "" | Exclude<PaymentWorkbenchUnifiedStageFilter, "returned_for_revision">;
  label: string;
}> = [
  { value: "", label: "全部阶段" },
  { value: "in_approval", label: "审批中" },
  { value: "approved_pending_payment", label: "已批待付" },
  { value: "partially_paid", label: "部分付款" },
  { value: "pending_confirm", label: "待确认补录/更正" }
];

export const paymentWorkbenchSortOptions: ReadonlyArray<{ value: string; label: string }> = [
  { value: "", label: "最近更新倒序（默认）" },
  { value: "updatedAt:asc", label: "最近更新正序" },
  { value: "createdAt:desc", label: "发起时间倒序" },
  { value: "createdAt:asc", label: "发起时间正序" },
  { value: "amount:desc", label: "金额从高到低" },
  { value: "amount:asc", label: "金额从低到高" },
  { value: "projectName:asc", label: "所属项目正序" },
  { value: "projectName:desc", label: "所属项目倒序" }
];

export const paymentWorkbenchUnifiedColumnDefs: readonly JgLedgerColumnDefinition<PaymentWorkbenchUnifiedRow>[] =
  [
    { key: "relationship", label: "合同分类", defaultWidth: 104, minWidth: 92, cellRole: "short" },
    { key: "matterSummary", label: "事项与归属", required: true, defaultWidth: 268, minWidth: 220, cellRole: "full-name" },
    { key: "parties", label: "付款方 / 收款方", defaultWidth: 220, minWidth: 180, cellRole: "full-name" },
    { key: "amountDisplay", label: "申请/批复金额（元）", defaultWidth: 168, minWidth: 148, align: "right", cellRole: "money", sortable: true },
    { key: "statusLabel", label: "状态与待办", defaultWidth: 168, minWidth: 148, cellRole: "full-name" },
    { key: "ownerName", label: "经办与发起时间", defaultWidth: 132, minWidth: 112, cellRole: "short", sortable: true },
    { key: "sourceMode", label: "来源类型", defaultVisible: false, defaultWidth: 112, minWidth: 96, cellRole: "short" },
    { key: "projectName", label: "所属项目", defaultVisible: false, defaultWidth: 196, minWidth: 156, cellRole: "full-name", sortable: true },
    { key: "returnReason", label: "退回/作废原因", defaultVisible: false, defaultWidth: 200, minWidth: 152, cellRole: "summary" },
    { key: "updatedAt", label: "最近更新", defaultVisible: false, defaultWidth: 152, minWidth: 136, cellRole: "time", sortable: true },
    { key: "operation", label: "操作", required: true, fixed: "right", defaultWidth: 128, minWidth: 108, cellRole: "actions", resizable: false }
  ];

const WORKBENCH_SORT_COLUMN_TO_SERVER: Record<string, string> = {
  updatedAt: "updatedAt",
  ownerName: "createdAt",
  createdAt: "createdAt",
  amountDisplay: "amount",
  projectName: "projectName"
};

const SERVER_TO_WORKBENCH_SORT_COLUMN: Record<string, string> = {
  updatedAt: "updatedAt",
  createdAt: "ownerName",
  amount: "amountDisplay",
  projectName: "projectName"
};

export function mapPaymentWorkbenchSortToServerParam(sort: PersonalTableSort | null): string {
  if (!sort) return "";
  const field = WORKBENCH_SORT_COLUMN_TO_SERVER[sort.key];
  if (!field) return "";
  if (field === "updatedAt" && sort.direction === "desc") return "";
  return `${field}:${sort.direction}`;
}

export function parseServerSortToPaymentWorkbenchSort(rawSort: string): PersonalTableSort {
  const trimmed = rawSort.trim();
  if (!trimmed) return { ...PAYMENT_WORKBENCH_UNIFIED_DEFAULT_SORT };
  const [rawField, rawDirection] = trimmed.split(":");
  const key = SERVER_TO_WORKBENCH_SORT_COLUMN[rawField];
  if (!key) return { ...PAYMENT_WORKBENCH_UNIFIED_DEFAULT_SORT };
  return { key, direction: rawDirection === "asc" ? "asc" : "desc" };
}

export function expandPaymentWorkbenchExportColumnKeys(visibleColumnKeys: readonly string[]): string[] {
  const expanded: string[] = [];
  const pushUnique = (key: string) => {
    if (!expanded.includes(key)) expanded.push(key);
  };
  for (const key of visibleColumnKeys) {
    if (key === "operation") continue;
    if (key === "relationship") {
      pushUnique("relationshipLabel");
      continue;
    }
    if (key === "sourceMode") {
      pushUnique("sourceModeLabel");
      continue;
    }
    if (key === "matterSummary") {
      pushUnique("code");
      pushUnique("title");
      pushUnique("projectName");
      pushUnique("contractNo");
      continue;
    }
    if (key === "parties") {
      pushUnique("signingParty");
      pushUnique("payeeName");
      continue;
    }
    if (key === "amountDisplay") {
      pushUnique("payableAmountNumeric");
      pushUnique("paidAmountNumeric");
      pushUnique("remainingAmountNumeric");
      pushUnique("paymentProgressSummary");
      continue;
    }
    if (key === "statusLabel") {
      pushUnique("statusLabel");
      pushUnique("stageLabel");
      pushUnique("currentHandlerLabel");
      continue;
    }
    if (key === "ownerName") {
      pushUnique("ownerName");
      pushUnique("createdAt");
      continue;
    }
    pushUnique(key);
  }
  return expanded;
}

export const PAYMENT_WORKBENCH_LEGACY_CREATE_KEYS = [
  "draftId",
  "editPaymentId",
  "resubmitPaymentId",
  "contract",
  "project"
] as const;

export function hasLegacyPaymentCreateQuery(query: Record<string, unknown>): boolean {
  return PAYMENT_WORKBENCH_LEGACY_CREATE_KEYS.some((key) => {
    const value = query[key];
    if (Array.isArray(value)) {
      return value.some((item) => typeof item === "string" && item.trim().length > 0);
    }
    return typeof value === "string" && value.trim().length > 0;
  });
}
