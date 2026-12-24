import type { PrimaryTableCol } from "tdesign-vue-next";

export type PaymentDetailTone = "default" | "primary" | "warning" | "danger" | "success";

export interface PaymentDetailMetaItem {
  label: string;
  value: string;
  tone?: PaymentDetailTone;
}

export interface PaymentDetailStep {
  label: string;
  status: string;
  owner: string;
  tone: PaymentDetailTone;
}

export interface PaymentFlowSummaryItem {
  label: string;
  value: string;
  tone?: PaymentDetailTone;
}

export interface PaymentDetailHeaderViewModel {
  businessCode: string;
  title: string;
  status: string;
  statusTone: PaymentDetailTone;
  owner: string;
  currentNode: string;
  nextStep: string;
}

export interface PaymentDetailHeaderEnhancements {
  applicantName?: string | null;
  currentHandlerNames?: readonly string[];
  currentNodeName?: string | null;
  contractName?: string | null;
}

export const paymentDetailTabs = [
  { value: "overview", label: "付款详情与办理" },
  { value: "execution", label: "实付与关联记录" }
] as const;

export interface PaymentExecutionAllocationRow {
  id: string;
  executionCode: string;
  settlementNo: string;
  stageName: string;
  allocationType: string;
  amount: string;
}

export interface PaymentExecutionCoverageRow {
  id: string;
  executionCode: string;
  paidAt: string;
  paidAmount: string;
  voucherName: string;
  financeRecordedAmount: string;
  unrecordedAmount: string;
  coverageStatus: string;
}

const HT_OPEN_UUID_PATTERN =
  /\bHT-OPEN-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/giu;
const HT_OPEN_GENERIC_PATTERN = /\bHT-OPEN-[A-Za-z0-9_-]+\b/gu;
const RAW_UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

const GENERIC_PAYMENT_TITLES = new Set([
  "付款申请",
  "付款详情",
  "合同累计结算付款申请",
  "合同预付款申请",
  "按合同约定直接付款申请",
  "合同冻结阶段直接付款申请",
  "施工企业付款需求审批单"
]);

/**
 * 屏蔽历史接管虚拟期初编码（HT-OPEN-<uuid>）与裸 UUID，输出业务可读文案。
 */
export function sanitizeOpeningSettlementDisplay(
  raw: string | null | undefined,
  contractCode?: string | null
): string {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (!trimmed) return "";
  const openingLabel = contractCode?.trim()
    ? `${contractCode.trim()} · 历史期初结算`
    : "历史期初结算";
  if (HT_OPEN_UUID_PATTERN.test(trimmed) || HT_OPEN_GENERIC_PATTERN.test(trimmed)) {
    const cleaned = trimmed
      .replace(HT_OPEN_UUID_PATTERN, openingLabel)
      .replace(HT_OPEN_GENERIC_PATTERN, openingLabel)
      .replace(/\s*·\s*历史接管期初(?:结算单?)?/gu, "")
      .replace(/\s*·\s*结算单$/gu, "")
      .trim();
    return cleaned || openingLabel;
  }
  if (RAW_UUID_PATTERN.test(trimmed)) {
    return "—";
  }
  return trimmed;
}

export const paymentDetailTitle = "FK-2026-006 · 5月材料结算付款申请";

export const paymentDetailMeta: PaymentDetailMetaItem[] = [
  { label: "审批状态", value: "已通过", tone: "success" },
  { label: "实付状态", value: "已批待付", tone: "warning" },
  { label: "关联合同版本", value: "合同 v1" },
  { label: "责任部门", value: "财务部" },
  { label: "下一步动作", value: "出纳付款登记", tone: "primary" }
];

export const paymentBaseInfo: PaymentDetailMetaItem[] = [
  { label: "付款编号", value: "FK-2026-006" },
  { label: "关联结算", value: "JS-2026-018 · 5月材料结算单" },
  { label: "结算状态", value: "已生效" },
  { label: "付款阶段", value: "当期结算款" },
  { label: "付款比例", value: "80%" },
  { label: "付款账期", value: "30天" },
  { label: "发票要求", value: "需提供发票" },
  { label: "申请金额", value: "¥256,000.00" },
  { label: "申请人", value: "项目经理 张工" }
];

export const paymentApprovalSteps: PaymentDetailStep[] = [
  { label: "付款申请", status: "已提交", owner: "经办人", tone: "success" },
  { label: "综合部主管审批", status: "已通过", owner: "综合部主管", tone: "success" },
  { label: "项目经理审批", status: "已通过", owner: "项目经理", tone: "success" },
  { label: "财务总监审批", status: "已通过", owner: "财务总监", tone: "success" },
  { label: "董事长或总经理任一人审批", status: "已通过", owner: "董事长或总经理", tone: "success" },
  { label: "审批通过", status: "已批待付", owner: "系统", tone: "warning" }
];

export const paymentExecutionSteps: PaymentDetailStep[] = [
  { label: "已批待付", status: "当前状态", owner: "财务部", tone: "warning" },
  { label: "出纳付款登记", status: "待处理", owner: "出纳/财务", tone: "primary" },
  { label: "付款凭证上传", status: "待处理", owner: "出纳/财务", tone: "default" },
  { label: "财务入账", status: "待处理", owner: "财务部", tone: "default" },
  { label: "付款完成", status: "未完成", owner: "系统", tone: "danger" }
];

export function buildPaymentFlowSummary(
  meta: readonly PaymentDetailMetaItem[],
  baseInfo: readonly PaymentDetailMetaItem[]
): PaymentFlowSummaryItem[] {
  return [
    pickSummaryItem(meta, "审批状态"),
    pickSummaryItem(meta, "实付状态"),
    pickSummaryItem(baseInfo, "申请金额"),
    pickSummaryItem(meta, "责任部门"),
    pickSummaryItem(meta, "下一步动作")
  ];
}

export function buildPaymentDetailHeader(
  businessCode: string,
  title: string,
  meta: readonly PaymentDetailMetaItem[],
  executionSteps: readonly PaymentDetailStep[],
  enhancements?: PaymentDetailHeaderEnhancements
): PaymentDetailHeaderViewModel {
  const paymentStatus = pickMetaItem(meta, "实付状态");
  const approvalStatus = pickMetaItem(meta, "审批状态");
  const visibleStatus = approvalStatus.value === "审批中" || paymentStatus.value === "-"
    ? approvalStatus
    : paymentStatus;
  const nextStep = pickMetaItem(meta, "下一步动作");
  const metaOwner = pickMetaItem(meta, "责任部门");
  const isTerminalPaidOrEnded = /^(?:已付款|已实付|已完成|已结束|已作废|已放弃)$/u.test(
    visibleStatus.value.trim()
  );
  const completedStep = isTerminalPaidOrEnded
    ? [...executionSteps].reverse().find((step) => step.tone === "success" || /完成|结束/u.test(step.label))
    : undefined;
  const currentStep = isTerminalPaidOrEnded
    ? undefined
    : executionSteps.find((step) =>
        step.status === "当前状态" || ["warning", "primary"].includes(step.tone)
      );
  let normalizedTitle = title.startsWith(`${businessCode} · `)
    ? title.slice(`${businessCode} · `.length)
    : title;
  normalizedTitle = sanitizeOpeningSettlementDisplay(normalizedTitle) || "付款详情";

  const contractName = enhancements?.contractName?.trim() ?? "";
  if (
    contractName &&
    !normalizedTitle.includes(contractName) &&
    (GENERIC_PAYMENT_TITLES.has(normalizedTitle) || normalizedTitle.endsWith("付款申请"))
  ) {
    normalizedTitle = `${contractName} · ${normalizedTitle}`;
  }

  const applicantName = enhancements?.applicantName?.trim() ?? "";
  const owner = applicantName || metaOwner.value;

  const handlerNames = (enhancements?.currentHandlerNames ?? [])
    .map((name) => name.trim())
    .filter(Boolean);
  const flowNodeName = enhancements?.currentNodeName?.trim() ?? "";
  let currentNode: string;
  if (isTerminalPaidOrEnded) {
    currentNode =
      completedStep?.label ??
      (nextStep.value && nextStep.value !== "-" ? nextStep.value : visibleStatus.value);
  } else if (handlerNames.length > 0) {
    const joined = handlerNames.join("、");
    currentNode =
      flowNodeName && flowNodeName !== "流程已结束" && !flowNodeName.includes(joined)
        ? `${joined}（${flowNodeName}）`
        : joined;
  } else if (flowNodeName && flowNodeName !== "流程已结束") {
    currentNode = flowNodeName;
  } else {
    currentNode = currentStep?.label ?? nextStep.value;
  }

  return {
    businessCode,
    title: normalizedTitle || "付款详情",
    status: visibleStatus.value,
    statusTone: visibleStatus.tone ?? "default",
    owner,
    currentNode,
    nextStep: nextStep.value
  };
}

export const paymentExecutionAllocationColumns: PrimaryTableCol<PaymentExecutionAllocationRow>[] = [
  { colKey: "executionCode", title: "实付记录", width: 128 },
  { colKey: "settlementNo", title: "结算单", width: 148 },
  { colKey: "stageName", title: "付款阶段", minWidth: 128 },
  { colKey: "allocationType", title: "分摊/抵扣类型", width: 128 },
  { colKey: "amount", title: "分摊金额", width: 112, align: "right" }
];

export const paymentExecutionCoverageColumns: PrimaryTableCol<PaymentExecutionCoverageRow>[] = [
  { colKey: "executionCode", title: "实付记录", width: 168 },
  { colKey: "paidAt", title: "实付时间", width: 124 },
  { colKey: "paidAmount", title: "实付金额", width: 136, align: "right" },
  { colKey: "voucherName", title: "付款凭证", minWidth: 180 },
  { colKey: "financeRecordedAmount", title: "已入账", width: 136, align: "right" },
  { colKey: "unrecordedAmount", title: "未入账", width: 136, align: "right" },
  { colKey: "coverageStatus", title: "覆盖状态", width: 112 }
];

function pickSummaryItem(
  items: readonly PaymentDetailMetaItem[],
  label: string
): PaymentFlowSummaryItem {
  const item = items.find((candidate) => candidate.label === label);
  return { label, value: item?.value ?? "-", tone: item?.tone };
}

function pickMetaItem(items: readonly PaymentDetailMetaItem[], label: string) {
  return items.find((candidate) => candidate.label === label) ?? { label, value: "-" };
}
