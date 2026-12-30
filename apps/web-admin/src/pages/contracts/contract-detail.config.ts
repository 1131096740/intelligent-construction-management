import {
  canPerform,
  CONTRACT_RELATIONSHIP_LABELS,
  hasNavigationEntryAccess,
  navigationEntryRoleKeys,
  type ContractSettlementMode,
  type NavigationEntryKey,
  type RoleKey
} from "@jiangkong/shared-domain";
import type { PrimaryTableCol } from "tdesign-vue-next";
import { formatCentsDisplay, formatYuanDisplay } from "../../lib/money";
import { formatRmbUppercaseFromTenThousandths } from "../../lib/rmb-uppercase";
import { LEDGER_PENDING_HANDLER_COLUMN_TITLE, sanitizeLedgerDisplayText } from "../../lib/ledger-plain-text";
import type { BusinessStatusSummaryItem, BusinessSummaryTone } from "../../components/business-status-summary.config";
import {
  resolveContractTypeDisplayBadges,
  type ContractPickerRelationship,
  type ContractTypeDisplayBadges
} from "../../components/contract-type-picker.config";
import type { SimpleContractForm, SimpleContractParty } from "../../api/contract-detail.api";

export type DetailTone = "default" | "primary" | "warning" | "danger" | "success";

export interface DetailMetaItem {
  label: string;
  value: string;
  tone?: DetailTone;
}

export interface EffectivenessStep {
  label: string;
  status: string;
  tone: DetailTone;
}

export interface PaymentTermStage {
  id: string;
  version: string;
  status: string;
  contractVersion: string;
  basis: string;
  ratio: string;
  accountPeriod: string;
  triggerEvent: string;
  advanceDeductionMode?: string;
  advanceDeductionRatioBps?: number | null;
  advanceDeductionStartRatioBps?: number | null;
}

export interface ContractSettlementLedgerRow {
  id: string;
  settlementNo: string;
  period: string;
  settlementDate: string;
  settlementMethod: string;
  currentAmount: string;
  deductionAmount?: string;
  retentionWithheldAmount?: string;
  payableAmount?: string;
  cumulativeBeforeAmount: string;
  cumulativeAfterAmount: string;
  approvalStatus: string;
  archiveStatus: string;
  detailPath?: string;
}

export interface ContractPaymentLedgerRow {
  id: string;
  paymentNo: string;
  settlementNo: string;
  requestedAmount: string;
  approvedAmount: string;
  paidAmount: string;
  paymentDate: string;
  approvalStatus: string;
  paymentStatus: string;
  voucherStatus: string;
  detailPath?: string;
}

export interface ContractFundTimelineItem {
  id: string;
  type: "settlement" | "payment";
  title: string;
  date: string;
  amount: string;
  description: string;
  tone: DetailTone;
}

export interface ContractDetailHeaderView {
  businessCode: string;
  title: string;
  status: string;
  statusTone: DetailTone;
  owner: string;
  currentNode: string;
  nextStep: string;
  amount: string;
}

export const contractDetailTabs = [
  { value: "overview", label: "概览" },
  { value: "process", label: "流程办理" },
  { value: "versions", label: "版本与条款" },
  { value: "evidence", label: "凭证资料" },
  { value: "funds", label: "结算与付款" },
  { value: "audit", label: "关联与审计" }
];

export const detailEvidenceKinds = [
  "counterparty_signed_approval",
  "mutually_signed_final",
  "approval_form"
] as const;

const contractActionLabels: Record<string, string> = {
  approve_seal: "同意用章",
  complete_seal: "确认已完成我方签署与盖章",
  upload_final_contract: "上传双方最终版",
  return_final_contract: "退回补正",
  confirm_final_contract: "确认归档",
  download_approval_form: "审批单下载"
};

export function contractActionLabel(key: string, fallback: string, governed = true) {
  if (key === "approve_seal" && !governed) return fallback;
  return contractActionLabels[key] ?? fallback;
}

export function canRequestContractChangeEligibility(roleKeys: readonly RoleKey[]) {
  return canPerform("contract.create", roleKeys);
}

const COUNTERPARTY_STATEMENT_ROLE_KEYS = new Set<RoleKey>([
  "chairman",
  "general_manager",
  "deputy_general_manager",
  "contract_director",
  "finance_director",
  "finance_accountant",
  "finance_staff",
  "comprehensive_director",
  "project_manager"
]);

export function canGenerateCounterpartyStatementEligibility(roleKeys: readonly RoleKey[]) {
  return roleKeys.some((role) => COUNTERPARTY_STATEMENT_ROLE_KEYS.has(role));
}

export const contractPaymentTermColumns: PrimaryTableCol<PaymentTermStage>[] = [
  { colKey: "version", title: "版本", width: 72 },
  { colKey: "status", title: "状态", width: 112 },
  { colKey: "contractVersion", title: "适用合同版本", width: 132 },
  { colKey: "basis", title: "计算依据", width: 120 },
  { colKey: "ratio", title: "比例", width: 82 },
  { colKey: "accountPeriod", title: "账期", width: 92 },
  { colKey: "triggerEvent", title: "触发事件", minWidth: 148 },
  { colKey: "operation", title: "操作", width: 72, fixed: "right" }
];

export const contractSettlementBlockMessage =
  "合同尚未生效，暂不可发起结算；结算未生效前不可创建付款申请。";

export function buildContractFlowSummary(
  meta: readonly DetailMetaItem[],
  baseInfo: readonly DetailMetaItem[]
): BusinessStatusSummaryItem[] {
  return [
    pickSummaryItem(meta, "当前状态"),
    pickSummaryItem(meta, "当前版本"),
    pickSummaryItem(baseInfo, "合同金额"),
    pickSummaryItem(meta, LEDGER_PENDING_HANDLER_COLUMN_TITLE, ["当前处理人"]),
    pickSummaryItem(meta, "下一步动作")
  ];
}

export function buildContractDetailHeader(
  routeCode: string,
  title: string,
  meta: readonly DetailMetaItem[],
  baseInfo: readonly DetailMetaItem[]
): ContractDetailHeaderView {
  const businessCode = valueFor(baseInfo, "合同编号", routeCode || "-");
  const status = valueFor(meta, "当前状态", "状态待读取");
  const handler = valueFor(meta, LEDGER_PENDING_HANDLER_COLUMN_TITLE, "-", ["当前处理人"]);
  const creator = valueFor(baseInfo, "创建人", "-", ["经办人", "发起人"]);
  const person = handler !== "-" ? handler : creator;
  const department = valueFor(meta, "责任部门", "-");
  return {
    businessCode,
    title: compactContractTitle(title, businessCode),
    status,
    statusTone: meta.find((item) => item.label === "当前状态")?.tone ?? "default",
    owner: [person, department].filter((value, index, values) =>
      value !== "-" && values.indexOf(value) === index
    ).join(" · ") || "-",
    currentNode: status,
    nextStep: valueFor(meta, "下一步动作", "-"),
    amount: valueFor(baseInfo, "合同金额", "-")
  };
}

export function contractOverviewBaseInfo(items: readonly DetailMetaItem[]) {
  return items.filter((item) => !["合同编号", "合同金额"].includes(item.label));
}

export const richContractTypeLabels: Record<SimpleContractForm["contractTypeKey"], string> = {
  material_purchase: "材料采购合同",
  equipment_rental: "设备租赁合同",
  labor_subcontract: "劳务分包合同",
  professional_subcontract: "专业分包合同",
  other: "其他合同",
  general_direct_payment: "直接付款合同",
  generic: "其他合同",
  change_supplement: "变更与补充协议"
};

export function toContractPickerRelationship(
  relationship: SimpleContractForm["contractRelationship"]
): ContractPickerRelationship | null {
  if (relationship === "in_ledger") return "inside";
  if (relationship === "upward") return "upward";
  if (relationship === "affiliate") return "outside";
  return null;
}

function inferRelationshipFromLabel(label: string | undefined): ContractPickerRelationship | null {
  const clean = label?.trim() ?? "";
  if (!clean) return null;
  if (clean.includes("对上") || clean.includes("业主")) return "upward";
  if (clean.includes("表外")) return "outside";
  if (clean.includes("表内")) return "inside";
  return null;
}

function resolveContractTypeKeyFromBaseLabel(baseLabel: string): string | null {
  const clean = baseLabel.trim();
  if (!clean) return null;
  if (
    [
      "material_purchase",
      "equipment_rental",
      "labor_subcontract",
      "professional_subcontract",
      "other",
      "general_direct_payment",
      "direct_payment",
      "generic",
      "generic_contract",
      "general_settlement",
      "change_supplement"
    ].includes(clean)
  ) {
    return clean;
  }
  if (/变更|补充协议/u.test(clean)) return "change_supplement";
  if (/直接付款/u.test(clean)) return "general_direct_payment";
  if (/材料采购/u.test(clean)) return "material_purchase";
  if (/设备租赁/u.test(clean)) return "equipment_rental";
  if (/劳务分包/u.test(clean)) return "labor_subcontract";
  if (/专业分包/u.test(clean)) return "professional_subcontract";
  if (/其他合同|通用/u.test(clean)) return "other";
  return null;
}

export function resolveContractDetailTypeBadges(input: {
  contractTypeKey?: string | null;
  settlementMode?: ContractSettlementMode | null;
  simpleForm?: Pick<SimpleContractForm, "contractTypeKey" | "contractRelationship"> | null;
  baseInfo?: readonly DetailMetaItem[];
  meta?: readonly DetailMetaItem[];
}): ContractTypeDisplayBadges | null {
  const relationship =
    toContractPickerRelationship(input.simpleForm?.contractRelationship) ??
    inferRelationshipFromLabel(input.meta?.find((item) => item.label === "合同分类")?.value) ??
    "inside";
  const settlementMode = input.settlementMode ?? null;
  const effectiveTypeKey =
    input.contractTypeKey?.trim() || input.simpleForm?.contractTypeKey?.trim() || "";

  if (effectiveTypeKey) {
    return resolveContractTypeDisplayBadges(effectiveTypeKey, {
      relationship,
      settlementMode
    });
  }

  const baseLabel = input.baseInfo?.find((item) => item.label === "合同类型")?.value?.trim();
  if (!baseLabel || baseLabel === "-" || baseLabel === "—") {
    return null;
  }
  const resolvedKey = resolveContractTypeKeyFromBaseLabel(baseLabel);
  if (resolvedKey) {
    return resolveContractTypeDisplayBadges(resolvedKey, {
      relationship,
      settlementMode
    });
  }
  return {
    categoryLabel: baseLabel,
    settlementBadge: null,
    combinedLabel: baseLabel
  };
}

export function simpleContractRelationshipLabel(relationship: SimpleContractForm["contractRelationship"]) {
  const keys = { in_ledger: "inside", upward: "upward", affiliate: "outside" } as const;
  return relationship ? CONTRACT_RELATIONSHIP_LABELS[keys[relationship]] : "";
}

export function formatContractDetailYuan(amount: number | string | null | undefined): string {
  if (amount === null || amount === undefined) return "—";
  if (typeof amount === "number") {
    if (!Number.isFinite(amount)) return "—";
    return formatYuanDisplay(amount.toFixed(4), { mode: "summary" });
  }
  return formatYuanDisplay(amount, { mode: "summary" });
}

function uppercaseContractTenThousandths(units: bigint): string {
  if (units < 0n) return "—";
  const formatted = formatRmbUppercaseFromTenThousandths(units);
  return formatted ? `人民币${formatted}` : "—";
}

function parseDisplayYuan4Units(raw: string): bigint | null {
  const cleaned = raw
    .trim()
    .replace(/[,，\s]/gu, "")
    .replace(/^([+-]?)[¥￥]/u, "$1")
    .replace(/元$/u, "");
  const match = /^(-?\d+)(?:\.(\d{1,4}))?$/u.exec(cleaned);
  if (!match) return null;
  const [, rawWhole, rawFrac = ""] = match;
  const negative = rawWhole.startsWith("-");
  const whole = BigInt(negative ? rawWhole.slice(1) : rawWhole);
  const frac = BigInt(rawFrac.padEnd(4, "0"));
  const total = whole * 10_000n + frac;
  return negative ? -total : total;
}

function formatYuan4Display(units: bigint): string {
  const negative = units < 0n;
  const abs = negative ? -units : units;
  const decimalText = `${negative ? "-" : ""}${(abs / 10_000n).toString()}.${(abs % 10_000n).toString().padStart(4, "0")}`;
  return formatYuanDisplay(decimalText, { mode: "fixed4" });
}

export function simpleContractSummary(
  form: SimpleContractForm,
  baseInfo?: readonly DetailMetaItem[],
  options?: {
    contractTypeKey?: string | null;
    settlementMode?: ContractSettlementMode | null;
  }
) {
  const isUncapped = form.contractTypeKey !== "change_supplement" && form.amountNature === "uncapped";
  const originalVersionAmountItem = baseInfo?.find((item) => item.label === "原版本合同金额");
  const effectiveBaseAmountItem = originalVersionAmountItem
    ? baseInfo?.find((item) => item.label === "合同金额")
    : undefined;
  const effectiveUnits =
    effectiveBaseAmountItem && !isUncapped
      ? parseDisplayYuan4Units(effectiveBaseAmountItem.value)
      : null;

  let contractAmountDisplay: string;
  let contractAmountUppercase: string;
  let originalContractAmountDisplay: string | null = null;

  if (effectiveBaseAmountItem) {
    if (isUncapped || effectiveBaseAmountItem.value === "无固定总价") {
      contractAmountDisplay = "无固定总价";
      contractAmountUppercase = "—";
    } else if (effectiveUnits !== null) {
      contractAmountDisplay = formatYuan4Display(effectiveUnits);
      contractAmountUppercase = uppercaseContractTenThousandths(effectiveUnits);
    } else {
      contractAmountDisplay = effectiveBaseAmountItem.value || "待确定";
      contractAmountUppercase = "—";
    }
    const origVal = originalVersionAmountItem?.value?.trim();
    if (origVal) {
      const origUnits = parseDisplayYuan4Units(origVal);
      originalContractAmountDisplay = origUnits !== null ? formatYuan4Display(origUnits) : origVal;
    }
  } else {
    const amountCents = isUncapped || form.amountYuan === null ? null : Math.round(form.amountYuan * 100);
    contractAmountDisplay =
      isUncapped ? "无固定总价" : amountCents === null ? "待确定" : formatCentsDisplay(String(amountCents));
    contractAmountUppercase =
      isUncapped || amountCents === null ? "—" : uppercaseContractTenThousandths(BigInt(amountCents) * 100n);
  }

  const effectiveTypeKey = options?.contractTypeKey?.trim() || form.contractTypeKey;
  const typeBadges = resolveContractTypeDisplayBadges(effectiveTypeKey, {
    relationship: toContractPickerRelationship(form.contractRelationship),
    settlementMode: options?.settlementMode ?? null
  });
  const systemSettlementModeValue =
    typeBadges.settlementBadge?.label ??
    (effectiveTypeKey === "change_supplement" ? "沿用原合同口径" : "—");
  const systemSettlementModeBadgeTone: BusinessSummaryTone | undefined =
    typeBadges.settlementBadge?.tone;
  const partyFacts = (party: SimpleContractParty) => [
    { label: "名称", value: party.name || "—" },
    { label: "联系人", value: party.contactName },
    { label: "联系电话", value: party.contactPhone },
    { label: "开户行", value: party.bankName },
    { label: "账户名称", value: party.bankAccountName },
    { label: "银行账号", value: party.bankAccountNo }
  ].filter(item => item.value);
  return {
    parties: [{ label: "甲方", facts: partyFacts(form.partyA) }, { label: "乙方", facts: partyFacts(form.partyB) }],
    terms: [
      { label: "合同金额", value: contractAmountDisplay },
      ...(originalContractAmountDisplay
        ? [{ label: "原合同金额", value: originalContractAmountDisplay }]
        : []),
      { label: "金额大写", value: contractAmountUppercase },
      ...(isUncapped && form.advanceLimitYuan && form.advanceLimitYuan > 0
        ? [{ label: "约定预付款上限", value: formatContractDetailYuan(form.advanceLimitYuan) }]
        : []),
      { label: "税率", value: form.taxRatePercent ? `${form.taxRatePercent}%` : "—" },
      { label: "发票类型", value: form.invoiceType || "—" },
      { label: "计价方式", value: ({ tax_inclusive: "含税", tax_exclusive: "不含税" } as Record<string, string>)[form.pricingMode] ?? sanitizeLedgerDisplayText(form.pricingMode, "—") },
      { label: "签订日期", value: form.signDate || "—" },
      { label: "开始日期", value: form.startDate || "—" },
      { label: "结束日期", value: form.endDate || "—" },
      { label: "交付地点", value: form.deliveryLocation || "—" },
      { label: "质量要求", value: form.qualityRequirement || "—" },
      {
        label: "系统结算口径",
        value: systemSettlementModeValue,
        ...(systemSettlementModeBadgeTone ? { badgeTone: systemSettlementModeBadgeTone } : {})
      },
      { label: "合同约定结算条款", value: form.settlementMethod || "—" },
      { label: "付款条款", value: form.paymentTermsText || "—" }
    ]
  };
}

export const contractSettlementLedgerColumns: PrimaryTableCol<ContractSettlementLedgerRow>[] = [
  { colKey: "settlementNo", title: "结算编号", width: 150 },
  { colKey: "period", title: "期次", width: 112 },
  { colKey: "settlementDate", title: "更新时间", width: 150 },
  { colKey: "settlementMethod", title: "结算方式", width: 120 },
  { colKey: "currentAmount", title: "本期结算金额", width: 140, align: "right" },
  { colKey: "cumulativeBeforeAmount", title: "期前累计结算", width: 140, align: "right" },
  { colKey: "cumulativeAfterAmount", title: "期后累计结算", width: 140, align: "right" },
  { colKey: "approvalStatus", title: "审批状态", width: 112 },
  { colKey: "archiveStatus", title: "归档状态", width: 112 },
  { colKey: "operation", title: "操作", width: 72, fixed: "right" }
];

export const contractPaymentLedgerColumns: PrimaryTableCol<ContractPaymentLedgerRow>[] = [
  { colKey: "paymentNo", title: "付款申请单号", width: 150 },
  { colKey: "settlementNo", title: "关联结算", width: 150 },
  { colKey: "requestedAmount", title: "申请金额", width: 120, align: "right" },
  { colKey: "approvedAmount", title: "已批金额", width: 120, align: "right" },
  { colKey: "paidAmount", title: "已实付金额", width: 120, align: "right" },
  { colKey: "paymentDate", title: "最近付款日期", width: 150 },
  { colKey: "approvalStatus", title: "审批状态", width: 112 },
  { colKey: "paymentStatus", title: "付款状态", width: 112 },
  { colKey: "voucherStatus", title: "凭证状态", width: 112 },
  { colKey: "operation", title: "操作", width: 72, fixed: "right" }
];

export function buildContractFundTimeline(
  settlementRows: readonly ContractSettlementLedgerRow[],
  paymentRows: readonly ContractPaymentLedgerRow[]
): ContractFundTimelineItem[] {
  const settlementItems = settlementRows.map((row) => ({
    id: `settlement:${row.id}`,
    type: "settlement" as const,
    title: `结算 ${row.settlementNo}`,
    date: row.settlementDate,
    amount: row.currentAmount,
    description: `${row.period} · 累计 ${row.cumulativeAfterAmount} · ${row.archiveStatus}`,
    tone: toneFromStatus(`${row.approvalStatus} ${row.archiveStatus}`)
  }));
  const paymentItems = paymentRows.map((row) => ({
    id: `payment:${row.id}`,
    type: "payment" as const,
    title: `付款 ${row.paymentNo}`,
    date: row.paymentDate,
    amount: row.paidAmount,
    description: `申请 ${row.requestedAmount} · 已批 ${row.approvedAmount} · ${row.paymentStatus}`,
    tone: toneFromStatus(`${row.approvalStatus} ${row.paymentStatus} ${row.voucherStatus}`)
  }));

  return [...settlementItems, ...paymentItems].sort((left, right) => {
    const rightTime = sortableDateTime(right.date);
    const leftTime = sortableDateTime(left.date);
    if (rightTime !== leftTime) {
      return rightTime - leftTime;
    }
    return left.title.localeCompare(right.title, "zh-CN");
  });
}

function toneFromStatus(statusText: string): DetailTone {
  if (/驳回|阻断|作废|失败/.test(statusText)) return "danger";
  if (/待|审批中|未/.test(statusText)) return "warning";
  if (/生效|已批|已付|完成|已上传|已归档/.test(statusText)) return "success";
  return "default";
}

function sortableDateTime(value: string): number {
  const time = new Date(value).getTime();
  return Number.isNaN(time) ? 0 : time;
}

function pickSummaryItem(
  items: readonly DetailMetaItem[],
  label: string,
  aliases: readonly string[] = []
): BusinessStatusSummaryItem {
  const item = items.find(
    (candidate) => candidate.label === label || aliases.includes(candidate.label)
  );
  return { label, value: item?.value ?? "-", tone: item?.tone };
}

function valueFor(
  items: readonly DetailMetaItem[],
  label: string,
  fallback: string,
  aliases: readonly string[] = []
) {
  return (
    items.find((item) => item.label === label || aliases.includes(item.label))?.value ?? fallback
  );
}

export function matchesContractIdentity(
  capability: { id?: string | null; contractId?: string | null },
  requestedId: string | null | undefined
): boolean {
  const target = typeof requestedId === "string" ? requestedId.trim() : "";
  if (!target) return false;
  if (capability.id === target) return true;
  return Boolean(capability.contractId && capability.contractId === target);
}

function compactContractTitle(title: string, businessCode: string) {
  const prefix = `${businessCode} · `;
  return title.startsWith(prefix) ? title.slice(prefix.length) : title;
}

export interface ContractDetailChainLink {
  label: string;
  to: string;
}

const CONTRACT_CHAIN_ROUTE_CANONICAL_MAP: ReadonlyArray<{
  pattern: RegExp;
  replace: (match: RegExpExecArray) => string;
  accessKey?: NavigationEntryKey;
  globalOnly?: boolean;
}> = [
  {
    pattern: /^\/contracts(?:\/)?(\?.*)?$/u,
    replace: (match) => `/合同工作台${match[1] ?? ""}`,
    accessKey: "contract_workbench"
  },
  {
    pattern: /^\/合同工作台(?:\/)?(\?.*)?$/u,
    replace: (match) => `/合同工作台${match[1] ?? ""}`,
    accessKey: "contract_workbench"
  },
  {
    pattern: /^\/settlements\/([^/?#]+)(\?.*)?$/u,
    replace: (match) => `/结算管理/${match[1]}${match[2] ?? ""}`
  },
  {
    pattern: /^\/settlements(?:\/)?(\?.*)?$/u,
    replace: (match) => `/结算工作台${match[1] ?? ""}`,
    accessKey: "settlement_workbench"
  },
  {
    pattern: /^\/结算工作台(?:\/)?(\?.*)?$/u,
    replace: (match) => `/结算工作台${match[1] ?? ""}`,
    accessKey: "settlement_workbench"
  },
  {
    pattern: /^\/archives(?:\/)?(\?.*)?$/u,
    replace: (match) => `/资料库${match[1] ?? ""}`,
    accessKey: "archives"
  },
  {
    pattern: /^\/资料库(?:\/)?(\?.*)?$/u,
    replace: (match) => `/资料库${match[1] ?? ""}`,
    accessKey: "archives"
  },
  {
    pattern: /^\/audit(?:\/)?(\?.*)?$/u,
    replace: (match) => `/审计日志${match[1] ?? ""}`,
    accessKey: "audit_logs",
    globalOnly: true
  },
  {
    pattern: /^\/审计日志(?:\/)?(\?.*)?$/u,
    replace: (match) => `/审计日志${match[1] ?? ""}`,
    accessKey: "audit_logs",
    globalOnly: true
  }
];

/**
 * 将合同「关联与审计」链路的旧英文别名规范为中文路径，并按当前用户真实角色过滤无权访问的链接。
 */
export function normalizeAndFilterContractChainLinks(
  links: readonly ContractDetailChainLink[],
  roleKeys: readonly RoleKey[] | undefined,
  globalRoleKeys: readonly RoleKey[] = roleKeys ?? []
): ContractDetailChainLink[] {
  const effectiveRoles = roleKeys ?? [];
  const effectiveGlobalRoles = globalRoleKeys.length ? globalRoleKeys : effectiveRoles;
  const result: ContractDetailChainLink[] = [];
  for (const link of links) {
    const rawTo = link.to.trim();
    if (!rawTo) continue;
    let normalizedTo = rawTo;
    let allowed = true;
    for (const rule of CONTRACT_CHAIN_ROUTE_CANONICAL_MAP) {
      const match = rule.pattern.exec(rawTo);
      if (!match) continue;
      normalizedTo = rule.replace(match);
      if (rule.accessKey) {
        if (rule.globalOnly) {
          const requiredGlobal = navigationEntryRoleKeys(rule.accessKey) ?? [];
          allowed = requiredGlobal.some((role) => effectiveGlobalRoles.includes(role));
        } else {
          allowed = hasNavigationEntryAccess(rule.accessKey, effectiveRoles, effectiveGlobalRoles);
        }
      }
      break;
    }
    if (allowed) {
      result.push({ ...link, to: normalizedTo });
    }
  }
  return result;
}

/**
 * 协调合同详情顶部「下一步」与概览底部「结算前置说明」，避免同时出现「可发起结算」与「不支持结算」。
 */
export function resolveContractHeaderNextStep(
  rawNextStep: string,
  settlementBlockMessage: string
): string {
  if (!/发起结算/.test(rawNextStep)) {
    return rawNextStep;
  }
  if (/合同类型未明确|不支持结算/.test(settlementBlockMessage)) {
    return "请先核对合同类型";
  }
  if (/已完成最终结算/.test(settlementBlockMessage)) {
    return "已完成最终结算";
  }
  if (/直接按.*申请付款/.test(settlementBlockMessage)) {
    return "按付款条款发起付款";
  }
  if (/尚未生效|不能发起结算|暂不可|不可发起结算/.test(settlementBlockMessage)) {
    return "暂不可发起结算";
  }
  return rawNextStep;
}
