import {
  isSettlementInApprovalStatus,
  type DetailActionReadModel,
  type EvidenceFileReadModel,
  type SettlementDetailReadModel,
  type SettlementPaymentEligibilityReadModel,
  type SettlementSignatureGenerationStateReadModel
} from "@jiangkong/shared-domain";
import type { PrimaryTableCol } from "tdesign-vue-next";
import { formatLedgerStatusToken } from "../../lib/ledger-plain-text";
import { parseDisplayAmountToCents } from "../../lib/ledger-totals";

export const SETTLEMENT_REMAINING_EXHAUSTED_MESSAGE =
  "当前应付款已全额申请（未到期质保金待到期后申请）";
export const SETTLEMENT_REMAINING_EXHAUSTED_NO_RETENTION_MESSAGE =
  "当前应付款已全额申请";
export const SETTLEMENT_NON_PAYABLE_NEGATIVE_MESSAGE =
  "当前为负数/追回款结算，无正向可付金额，无需发起付款申请";
export const SETTLEMENT_NON_PAYABLE_ZERO_MESSAGE =
  "当前本期可付金额为 ¥0.00，无正向可付余额，无需发起付款申请";

export interface SettlementDraftExcelEligibilityInput {
  status?: string | null;
  draftExcelAvailable?: boolean | null;
}

/** 与后端 exportDraftExcel 允许状态（approval_pending / in_approval / approval_rejected）保持一致。 */
export function isSettlementDraftExcelAvailable(
  statusOrOptions: SettlementDraftExcelEligibilityInput | string | null | undefined
): boolean {
  if (statusOrOptions && typeof statusOrOptions === "object") {
    if (typeof statusOrOptions.draftExcelAvailable === "boolean") {
      return statusOrOptions.draftExcelAvailable;
    }
    return isSettlementDraftExcelAvailable(statusOrOptions.status);
  }
  const normalized = typeof statusOrOptions === "string" ? statusOrOptions.trim() : "";
  if (!normalized) return false;
  return isSettlementInApprovalStatus(normalized) || normalized === "approval_rejected";
}

/** 识别负数/追回款或零应付结算（无正向可付金额，不属于“已全额申请”）。 */
export function isSettlementNonPayable(
  items: readonly { label: string; value: string }[]
): "negative" | "zero" | null {
  const payableItem = items.find(
    (item) => item.label === "抵扣后可申请金额" || item.label === "本期可付金额"
  );
  if (payableItem) {
    const payableCents = parseDisplayAmountToCents(payableItem.value);
    if (payableCents !== null && payableCents < 0n) return "negative";
    if (payableCents !== null && payableCents === 0n) return "zero";
  }
  const settlementAmountItem = items.find((item) => item.label === "本期结算金额");
  if (!payableItem && settlementAmountItem) {
    const amountCents = parseDisplayAmountToCents(settlementAmountItem.value);
    if (amountCents !== null && amountCents < 0n) return "negative";
    if (amountCents !== null && amountCents === 0n) return "zero";
  }
  return null;
}

/** 根据后端核定的「剩余可申请」展示值判断正向可付结算是否已全额申请。 */
export function isSettlementRemainingRequestableExhausted(
  items: readonly { label: string; value: string }[]
): boolean {
  if (isSettlementNonPayable(items) !== null) return false;
  const remainingItem = items.find((item) => item.label === "剩余可申请");
  if (!remainingItem) return false;
  const cents = parseDisplayAmountToCents(remainingItem.value);
  return cents !== null && cents <= 0n;
}

/** 返回不可继续发起付款申请时的准确中文提示，避免负数/零应付或无质保金场景误报质保金文案。 */
export function settlementNoPayableMessage(
  items: readonly { label: string; value: string }[],
  eligibility?: SettlementPaymentEligibilityReadModel | null
): string {
  if (eligibility) {
    if (
      eligibility.blockCode === "non_payable_negative" ||
      eligibility.payableState === "non_payable_negative"
    ) {
      return SETTLEMENT_NON_PAYABLE_NEGATIVE_MESSAGE;
    }
    if (
      eligibility.blockCode === "non_payable_zero" ||
      eligibility.blockCode === "non_payable_zero_retention_withheld" ||
      eligibility.payableState === "non_payable_zero"
    ) {
      return SETTLEMENT_NON_PAYABLE_ZERO_MESSAGE;
    }
    if (
      eligibility.blockCode === "remaining_exhausted_retention_pending" ||
      (eligibility.payableState === "exhausted" && eligibility.hasRetentionWithheld)
    ) {
      return SETTLEMENT_REMAINING_EXHAUSTED_MESSAGE;
    }
    if (
      eligibility.blockCode === "remaining_exhausted" ||
      eligibility.payableState === "exhausted"
    ) {
      return SETTLEMENT_REMAINING_EXHAUSTED_NO_RETENTION_MESSAGE;
    }
  }
  const nonPayable = isSettlementNonPayable(items);
  if (nonPayable === "negative") return SETTLEMENT_NON_PAYABLE_NEGATIVE_MESSAGE;
  if (nonPayable === "zero") return SETTLEMENT_NON_PAYABLE_ZERO_MESSAGE;
  const settlementAmountItem = items.find((item) => item.label === "本期结算金额");
  const payableItem = items.find(
    (item) => item.label === "抵扣后可申请金额" || item.label === "本期可付金额"
  );
  const settlementAmountCents = settlementAmountItem
    ? parseDisplayAmountToCents(settlementAmountItem.value)
    : null;
  const payableCents = payableItem ? parseDisplayAmountToCents(payableItem.value) : null;
  if (
    settlementAmountCents !== null &&
    payableCents !== null &&
    payableCents > 0n &&
    settlementAmountCents <= payableCents
  ) {
    return SETTLEMENT_REMAINING_EXHAUSTED_NO_RETENTION_MESSAGE;
  }
  return SETTLEMENT_REMAINING_EXHAUSTED_MESSAGE;
}

export type SettlementDetailTone = "default" | "primary" | "warning" | "danger" | "success";

export interface SettlementDetailMetaItem {
  label: string;
  value: string;
  tone?: SettlementDetailTone;
}

export interface SettlementEffectivenessStep {
  label: string;
  status: string;
  tone: SettlementDetailTone;
}

export interface SettlementPaymentRule {
  id: string;
  stage: string;
  ratio: string;
  accountPeriod: string;
  invoiceRequirement: string;
  triggerCondition: string;
  paymentRequestStatus: string;
}

export interface SettlementLineRow {
  id: string;
  sourceLabel: string;
  name: string;
  unit: string;
  quantity: string;
  unitPrice: string;
  taxInclusiveUnitPrice: string;
  taxExclusiveUnitPrice: string;
  taxRate: string;
  amount: string;
  taxInclusiveAmount: string;
  taxExclusiveAmount: string;
  taxAmount: string;
  taxBreakdownNote: string;
  reason: string;
  overageReason: string;
  remark: string;
}

export interface SettlementFlowSummaryItem {
  label: string;
  value: string;
  tone?: SettlementDetailTone;
}

export interface SettlementAttachmentTemplateAction {
  key: string;
  label: string;
}

export interface SettlementDetailHeaderView {
  businessCode: string;
  title: string;
  status: string;
  statusTone: SettlementDetailTone;
  owner: string;
  currentNode: string;
  nextStep: string;
  amount: string;
}

export const settlementSignatureEvidenceKinds = [
  "counterparty_signed_original",
  "final_internal_signed_copy"
] as const;

export type SettlementSignatureEvidenceKind = typeof settlementSignatureEvidenceKinds[number];
export type SettlementSignatureGenerationState = SettlementSignatureGenerationStateReadModel;

export interface SettlementSignatureGenerationStateOptions {
  signatureGenerationState?: SettlementSignatureGenerationState | null;
  status?: string | null;
}

export interface SettlementSignatureEvidenceSlot {
  kind: SettlementSignatureEvidenceKind;
  title: string;
  description: string;
  emptyText: string;
  files: EvidenceFileReadModel[];
}

export function isGovernedSettlementEvidence(files: readonly EvidenceFileReadModel[]) {
  return files.some((file) =>
    file.purposeKey === "counterparty_signed_original" ||
    file.purposeKey === "final_internal_signed_copy"
  );
}

/** 仅依据结构化治理版本、生成中状态、治理证据或重试动作判断是否为受控内部签名流（绝不因默认 signatureGenerationState 误判旧版结算）。 */
export function isGovernedSettlementSignatureFlow(
  detail:
    | Pick<
        SettlementDetailReadModel,
        "governanceVersion" | "status" | "archiveFiles" | "availableActions"
      >
    | null
    | undefined
): boolean {
  if (!detail) return false;
  return (
    (typeof detail.governanceVersion === "number" && detail.governanceVersion >= 1) ||
    detail.status === "pending_generation" ||
    isGovernedSettlementEvidence(detail.archiveFiles ?? []) ||
    detail.availableActions.some(
      (action) => action.key === "retry_signed_document_generation"
    )
  );
}

export function buildSettlementSignatureEvidenceSlots(
  files: readonly EvidenceFileReadModel[]
): SettlementSignatureEvidenceSlot[] {
  return [
    {
      kind: "counterparty_signed_original",
      title: "乙方签章原件",
      description: "提交审批前归档留存的乙方签字、盖章完整扫描件。",
      emptyText: "尚未读取到乙方签章原件。",
      files: files.filter((file) => file.purposeKey === "counterparty_signed_original")
    },
    {
      kind: "final_internal_signed_copy",
      title: "最终内部签名合成件",
      description: "审批通过后由系统在归档留存原件上合成我方审批签名。",
      emptyText: "审批完成后由系统生成，无需人工上传。",
      files: files.filter((file) => file.purposeKey === "final_internal_signed_copy")
    }
  ];
}

export function settlementSignatureGenerationState(
  files: readonly EvidenceFileReadModel[],
  actions: readonly DetailActionReadModel[],
  context?: SettlementSignatureGenerationStateOptions | string | null
): SettlementSignatureGenerationState {
  const structuredState =
    typeof context === "object" && context !== null
      ? context.signatureGenerationState
      : undefined;
  if (structuredState) return structuredState;
  const status =
    typeof context === "object" && context !== null
      ? context.status
      : typeof context === "string"
        ? context
        : undefined;
  const finalFile = files.find((file) => file.purposeKey === "final_internal_signed_copy");
  if (finalFile?.generationStatus === "completed" && finalFile.canDownload) return "completed";
  if (actions.some((action) => action.key === "retry_signed_document_generation")) return "failed";
  if (finalFile?.generationStatus === "failed") return "failed";
  if (
    status === "pending_generation" ||
    finalFile?.downloadability === "pending_generation" ||
    ["pending", "generating"].includes(finalFile?.generationStatus ?? "")
  ) {
    return "generating";
  }
  return finalFile?.canDownload ? "completed" : "waiting";
}

export const settlementDetailTabs = [
  { value: "overview", label: "结算详情与归档" },
  { value: "related", label: "关联付款与回收台账" }
];

const SETTLEMENT_HT_OPEN_UUID_PATTERN =
  /\bHT-OPEN-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/giu;
const SETTLEMENT_HT_OPEN_GENERIC_PATTERN = /\bHT-OPEN-[A-Za-z0-9_-]+\b/gu;
const SETTLEMENT_RAW_UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export function sanitizeSettlementCodeDisplay(
  raw: string | null | undefined,
  contractCode?: string | null,
  fallback = "—"
): string {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (!trimmed) return fallback;
  if (/^seed[-_]/iu.test(trimmed)) return fallback;
  if (SETTLEMENT_RAW_UUID_PATTERN.test(trimmed)) return fallback;
  const openingLabel = contractCode?.trim()
    ? `${contractCode.trim()} · 历史期初结算`
    : "历史期初结算";
  if (
    SETTLEMENT_HT_OPEN_UUID_PATTERN.test(trimmed) ||
    SETTLEMENT_HT_OPEN_GENERIC_PATTERN.test(trimmed)
  ) {
    const cleaned = trimmed
      .replace(SETTLEMENT_HT_OPEN_UUID_PATTERN, openingLabel)
      .replace(SETTLEMENT_HT_OPEN_GENERIC_PATTERN, openingLabel)
      .replace(/\s*·\s*历史接管期初(?:结算单?)?/gu, "")
      .replace(/\s*·\s*结算单$/gu, "")
      .trim();
    return cleaned || openingLabel;
  }
  return trimmed;
}

export const settlementDetailTitle = "JS-2026-018 · 5月材料结算单";

export const settlementDetailMeta: SettlementDetailMetaItem[] = [
  { label: "当前状态", value: "待归档确认", tone: "primary" },
  { label: "关联合同版本", value: "合同 v1" },
  { label: "结算期间", value: "2026-05" },
  { label: "责任部门", value: "合同部" },
  { label: "下一步动作", value: "主管确认归档", tone: "primary" }
];

export const settlementBaseInfo: SettlementDetailMetaItem[] = [
  { label: "结算编号", value: "JS-2026-018" },
  { label: "关联合同", value: "HT-2026-001 · 钢材采购合同" },
  { label: "结算性质", value: "月度结算" },
  { label: "是否最终结算", value: "否" },
  { label: "结算金额", value: "¥320,000.00" },
  { label: "创建人", value: "项目经理 张工" }
];

export const settlementEffectivenessSteps: SettlementEffectivenessStep[] = [
  { label: "结算审批", status: "已通过", tone: "success" },
  { label: "签字盖章归档上传", status: "已上传", tone: "success" },
  { label: "合同部主管确认", status: "待处理", tone: "primary" },
  { label: "结算生效", status: "阻塞", tone: "danger" }
];

export const settlementArchiveResponsibilities = [
  "结算审批不经过董事长/总经理",
  "结算归档件由合同部成员上传",
  "归档由合同部主管确认",
  "财务只读取业务归档件"
];

export const settlementAttachmentTemplates: SettlementAttachmentTemplateAction[] = [
  { key: "receipt-form", label: "收方单" },
  { key: "labor-signoff", label: "签工单" },
  { key: "sporadic-machinery-confirmation", label: "零星机械签认单" },
  { key: "shift-record", label: "台班记录表" }
];

export const settlementPaymentRuleColumns: PrimaryTableCol<SettlementPaymentRule>[] = [
  { colKey: "stage", title: "规则阶段", minWidth: 160 },
  { colKey: "ratio", title: "付款比例", width: 110 },
  { colKey: "accountPeriod", title: "付款账期", width: 110 },
  { colKey: "invoiceRequirement", title: "发票要求", width: 120 },
  { colKey: "triggerCondition", title: "触发条件", minWidth: 180 },
  { colKey: "paymentRequestStatus", title: "付款申请状态", width: 132 }
];

export const settlementLineColumns: PrimaryTableCol<SettlementLineRow>[] = [
  { colKey: "sourceLabel", title: "来源", width: 104 },
  { colKey: "name", title: "结算内容", minWidth: 168 },
  { colKey: "unit", title: "单位", width: 72 },
  { colKey: "quantity", title: "本期工程量", width: 112, align: "right" },
  { colKey: "taxInclusiveUnitPrice", title: "含税单价", width: 120, align: "right" },
  { colKey: "taxExclusiveUnitPrice", title: "不含税单价", width: 120, align: "right" },
  { colKey: "taxRate", title: "税率", width: 80, align: "right" },
  { colKey: "taxInclusiveAmount", title: "含税金额", width: 132, align: "right" },
  { colKey: "taxExclusiveAmount", title: "不含税金额", width: 132, align: "right" },
  { colKey: "taxAmount", title: "税额", width: 120, align: "right" },
  { colKey: "reason", title: "依据/原因", minWidth: 160 },
  { colKey: "overageReason", title: "框架超量说明", minWidth: 200 },
  { colKey: "remark", title: "备注", minWidth: 160 }
];

export const settlementPaymentRules: SettlementPaymentRule[] = [
  {
    id: "current-settlement-payment",
    stage: "当期结算款",
    ratio: "80%",
    accountPeriod: "30天",
    invoiceRequirement: "需提供发票",
    triggerCondition: "结算归档确认生效",
    paymentRequestStatus: "未开放"
  },
  {
    id: "retention-payment",
    stage: "质保金",
    ratio: "20%",
    accountPeriod: "365天",
    invoiceRequirement: "不要求发票",
    triggerCondition: "质保期满",
    paymentRequestStatus: "未开放"
  }
];

export const settlementPaymentBlockMessage =
  "结算尚未生效，暂不可创建付款申请；付款比例和账期按关联合同的付款约定执行。";

export function buildSettlementFlowSummary(
  meta: readonly SettlementDetailMetaItem[],
  baseInfo: readonly SettlementDetailMetaItem[]
): SettlementFlowSummaryItem[] {
  return [
    pickSummaryItem(meta, "当前状态"),
    pickSummaryItem(meta, "关联合同版本"),
    pickSummaryItem(baseInfo, "结算金额"),
    pickSummaryItem(meta, "责任部门"),
    pickSummaryItem(meta, "下一步动作")
  ];
}

export interface SettlementDetailHeaderEnhancements {
  applicantName?: string | null;
  currentHandlerNames?: readonly string[];
  currentNodeName?: string | null;
  contractCode?: string | null;
}

export function buildSettlementDetailHeader(
  routeCode: string,
  title: string,
  meta: readonly SettlementDetailMetaItem[],
  baseInfo: readonly SettlementDetailMetaItem[],
  enhancements?: SettlementDetailHeaderEnhancements
): SettlementDetailHeaderView {
  const rawCode = valueFor(baseInfo, "结算编号", routeCode || "-");
  const businessCode = sanitizeSettlementCodeDisplay(rawCode, enhancements?.contractCode, rawCode || "-");
  const status = valueFor(meta, "当前状态", "状态待读取");
  const rawTitle = compactSettlementTitle(title, rawCode);
  const cleanTitle = sanitizeSettlementCodeDisplay(rawTitle, enhancements?.contractCode, rawTitle || "结算详情");
  const applicantName = enhancements?.applicantName?.trim() ?? "";
  const handlerNames = (enhancements?.currentHandlerNames ?? [])
    .map((name) => name.trim())
    .filter(Boolean);
  const flowNodeName = enhancements?.currentNodeName?.trim() ?? "";
  const currentNode = handlerNames.length
    ? (flowNodeName && flowNodeName !== "流程已结束" && !flowNodeName.includes(handlerNames.join("、"))
      ? `${handlerNames.join("、")}（${flowNodeName}）`
      : handlerNames.join("、"))
    : status;
  return {
    businessCode,
    title: cleanTitle,
    status,
    statusTone: meta.find((item) => item.label === "当前状态")?.tone ?? "default",
    owner: applicantName || valueFor(meta, "责任部门", "-"),
    currentNode,
    nextStep: valueFor(meta, "下一步动作", "-"),
    amount: valueFor(baseInfo, "结算金额", "-")
  };
}

const SETTLEMENT_PAYMENT_REQUEST_STATUS_LABELS: Readonly<Record<string, string>> = Object.freeze({
  not_open: "未开放",
  not_started: "未发起",
  none: "未发起",
  draft: "草稿",
  approval_pending: "审批中",
  in_approval: "审批中",
  approved_pending_payment: "已审批待付款",
  partially_paid: "部分已付",
  paid: "已付清",
  rejected: "已退回",
  approval_rejected: "已退回",
  returned_for_revision: "退回待修改",
  withdrawn: "已撤回",
  withdrawn_for_revision: "已撤回",
  payment_blocked: "付款受阻",
  abandoned: "已作废",
  voided: "已作废"
});

const SETTLEMENT_TRIGGER_CONDITION_LABELS: Readonly<Record<string, string>> = Object.freeze({
  contract_effective: "合同归档生效",
  settlement_effective: "结算归档确认生效",
  final_settlement_effective: "最终结算归档生效",
  warranty_expired: "质保期满",
  acceptance_passed: "竣工验收通过"
});

export function formatSettlementPaymentRequestStatus(raw: string | null | undefined): string {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (!trimmed) return "未开放";
  const mapped = SETTLEMENT_PAYMENT_REQUEST_STATUS_LABELS[trimmed.toLowerCase()];
  if (mapped) return mapped;
  return formatLedgerStatusToken(trimmed, "状态待核对");
}

export function formatSettlementTriggerCondition(raw: string | null | undefined): string {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (!trimmed) return "按合同付款约定执行";
  const mapped = SETTLEMENT_TRIGGER_CONDITION_LABELS[trimmed.toLowerCase()];
  if (mapped) return mapped;
  return formatLedgerStatusToken(trimmed, "按合同付款约定执行");
}

export function settlementOverviewBaseInfo(items: readonly SettlementDetailMetaItem[]) {
  return items.filter((item) => !["结算编号", "结算金额"].includes(item.label));
}

function pickSummaryItem(
  items: readonly SettlementDetailMetaItem[],
  label: string
): SettlementFlowSummaryItem {
  const item = items.find((candidate) => candidate.label === label);
  return { label, value: item?.value ?? "-", tone: item?.tone };
}

function valueFor(items: readonly SettlementDetailMetaItem[], label: string, fallback: string) {
  return items.find((item) => item.label === label)?.value ?? fallback;
}

function compactSettlementTitle(title: string, businessCode: string) {
  const prefix = `${businessCode} · `;
  return title.startsWith(prefix) ? title.slice(prefix.length) : title;
}
