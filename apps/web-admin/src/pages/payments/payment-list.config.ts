import type {
  ContractAdvanceSummaryReadModel,
  ContractPaymentApplicationPreviewReadModel,
  ContractPaymentStageOptionReadModel
} from "@jiangkong/shared-domain";
import type { PrimaryTableCol } from "tdesign-vue-next";
import { centsTextToYuanText, yuanTextToCentsText } from "../../lib/money";
import { formatBeijingDate } from "../../lib/date-display";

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
  contractRelationshipLabel?: string;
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
  approvalStatus: string;
  approvalTone: PaymentTone;
  paymentStatus: string;
  paymentTone: PaymentTone;
  currentNode: string;
  ownerDepartment: string;
  pendingOwner: string;
  stalledFor: string;
  returnReason: string;
  nextAction: string;
  updatedAt: string;
  sourceType?: string;
  sourceLabel?: string;
  detailPath?: string;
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
    placeholder: "编号/合同/收款方/事由/经办人",
    type: "keyword"
  }
];

export const paymentSummaryItems: PaymentSummaryItem[] = [
  { label: "正式申请金额", value: "0", tone: "default" },
  { label: "已实付金额", value: "0", tone: "success" },
  { label: "待审批", value: "0", tone: "warning" },
  { label: "已批待付", value: "0", tone: "warning" },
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
  { value: "affiliate_direct_payment", label: "表外通用直接付款（无结算）" }
];

export const defaultPaymentLedgerColumnKeys = [
  "paymentNo",
  "counterparty",
  "project",
  "requestedAmount",
  "paidAmountCents",
  "approvalStatus",
  "paymentStatus"
] as const;

export const paymentLedgerColumns: PrimaryTableCol<PaymentLedgerRow>[] = [
  { colKey: "counterparty", title: "相对方（乙方）", minWidth: 160, ellipsis: true },
  { colKey: "signingParty", title: "我方付款主体（甲方）", minWidth: 176, ellipsis: true },
  { colKey: "paymentNo", title: "付款编号", width: 184, minWidth: 184, ellipsis: true },
  { colKey: "project", title: "项目", minWidth: 180, ellipsis: true },
  { colKey: "contractName", title: "合同名称", minWidth: 180, ellipsis: true },
  { colKey: "paymentMatter", title: "付款事由", minWidth: 180, ellipsis: true },
  { colKey: "initiatorName", title: "发起人 / 经办人", width: 124 },
  { colKey: "requestedAmount", title: "申请金额", width: 164, minWidth: 164, align: "right" },
  { colKey: "paidAmountCents", title: "已实付金额", width: 164, minWidth: 164, align: "right" },
  { colKey: "approvalStatus", title: "审批状态", width: 104 },
  { colKey: "paymentStatus", title: "实付状态", width: 104 },
  { colKey: "contractRelationshipLabel", title: "合同分类", minWidth: 144 },
  { colKey: "contractNo", title: "关联合同", minWidth: 168, ellipsis: true },
  { colKey: "settlementNo", title: "付款来源", width: 140, ellipsis: true },
  { colKey: "currentNode", title: "当前节点", width: 120 },
  { colKey: "pendingOwner", title: "当前处理人", width: 108 },
  { colKey: "stalledFor", title: "停留时长", width: 88 },
  { colKey: "returnReason", title: "退回原因", minWidth: 144 },
  { colKey: "nextAction", title: "下一步动作", width: 120 },
  { colKey: "updatedAt", title: "更新时间", width: 148 },
  { colKey: "operation", title: "操作", width: 108, fixed: "right" }
];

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
  "所有付款审批需董事长/总经理二选一或签",
  "审批通过后进入已批待付，不代表已付款",
  "出纳/财务登记实付并上传付款凭证"
];

export const paymentPaginationBlockReason =
  "服务端按当前筛选和权限分页；统计覆盖符合条件的全部记录。";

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
