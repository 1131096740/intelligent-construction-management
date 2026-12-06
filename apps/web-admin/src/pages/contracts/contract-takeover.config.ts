import { normalizeTaxRatePercent } from "@jiangkong/shared-domain";
import type { PrimaryTableCol } from "tdesign-vue-next";
import type {
  ContractInvoiceType,
  ContractLifecycleStatus,
  ContractTakeoverPerformanceStatus,
  ContractTakeoverCentsValue,
  ContractTakeoverBatchAbandonmentPreviewReadModel,
  ContractTakeoverLevel,
  ContractTakeoverReadModel,
  HistoricalCompanyEntityCandidateReadModel,
  ContractTakeoverStatus,
  ContractTaxFactSource,
  ContractTaxMode,
  HistoricalTakeoverDirectPaymentStagePayload,
  HistoricalPricingItemPayload,
  PrecheckContractTakeoverImportRowPayload
} from "../../api/core-flow-read.api";
import { centsTextToYuanText, yuanTextToCentsText } from "../../lib/money";

export type ContractTakeoverTone = "default" | "primary" | "warning" | "danger" | "success";

export interface TakeoverDepartmentAccess {
  canEditContract: boolean;
  canConfirmContract: boolean;
  canEditFinance: boolean;
  canConfirmFinance: boolean;
}

export function contractTakeoverRouteSelection(query: {
  projectId?: unknown;
  takeoverId?: unknown;
}): { projectId: string; takeoverId: string } | null {
  if (typeof query.projectId !== "string" || typeof query.takeoverId !== "string") {
    return null;
  }
  const projectId = query.projectId.trim();
  const takeoverId = query.takeoverId.trim();
  return projectId && takeoverId ? { projectId, takeoverId } : null;
}

export interface ContractTakeoverSelectionRequest {
  generation: number;
  projectId: string;
  takeoverId: string;
}

export function createContractTakeoverSelectionRequestOwner() {
  let generation = 0;
  return {
    begin(projectId: string, takeoverId: string): ContractTakeoverSelectionRequest {
      return { generation: ++generation, projectId, takeoverId };
    },
    invalidate() {
      generation += 1;
    },
    isCurrent(
      request: ContractTakeoverSelectionRequest,
      projectId = request.projectId,
      takeoverId = request.takeoverId
    ) {
      return request.generation === generation &&
        request.projectId === projectId &&
        request.takeoverId === takeoverId;
    }
  };
}

export function contractTakeoverPerformanceStatus(
  lifecycleStatus: ContractLifecycleStatus
): ContractTakeoverPerformanceStatus {
  if (lifecycleStatus === "signed_not_started") return "not_started";
  if (lifecycleStatus === "suspended") return "suspended";
  if (lifecycleStatus === "completed") return "completed";
  if (lifecycleStatus === "terminated") return "terminated";
  return "performing";
}

export function takeoverDepartmentAccess(
  roleKeys: string[],
  activated: boolean,
  noGrade = false
): TakeoverDepartmentAccess {
  if (activated) {
    return {
      canEditContract: false,
      canConfirmContract: false,
      canEditFinance: false,
      canConfirmFinance: false
    };
  }
  return {
    canEditContract:
      roleKeys.includes("contract_staff") ||
      roleKeys.includes("contract_director"),
    canConfirmContract: roleKeys.includes("contract_director"),
    canEditFinance:
      roleKeys.includes("finance_staff") ||
      roleKeys.includes("finance_director"),
    canConfirmFinance:
      roleKeys.includes("finance_director") ||
      (noGrade && roleKeys.includes("finance_staff"))
  };
}

export function takeoverFinanceBasisStatus(
  contractRevision: number,
  financeBasisRevision: number,
  basedOnContractRevision: number,
  basedOnFinanceBasisRevision: number
): {
  status: "current" | "contract_revision_advanced" | "stale";
  label: string;
} {
  if (financeBasisRevision !== basedOnFinanceBasisRevision) {
    return {
      status: "stale",
      label: "财务依据已过期，请重新读取并核对"
    };
  }
  if (contractRevision !== basedOnContractRevision) {
    return {
      status: "contract_revision_advanced",
      label: "非财务字段已更新、确认仍有效"
    };
  }
  return {
    status: "current",
    label: "财务依据与合同侧当前口径一致"
  };
}

export interface ContractTakeoverOption<T extends string> {
  value: T;
  label: string;
}

export interface ContractTakeoverTableRow {
  id: string;
  contractNo: string;
  contractName: string;
  batchNo: string;
  importRowNo: string;
  partyA: string;
  counterparty: string;
  initiatorName: string;
  amount: string;
  relationshipLabel: string;
  historicalFactStatusLabel: string;
  historicalPaidTotalCents: string;
  historicalOverpaidCents: string;
  historicalOverpaymentLabel: string;
  historicalReceiptsCents: string;
  historicalOverReceivedCents: string;
  takeoverLevel: ContractTakeoverLevel;
  takeoverLevelLabel: string;
  suggestedTakeoverLevelLabel: string;
  takeoverStatus: ContractTakeoverStatus;
  takeoverStatusLabel: string;
  takeoverStatusTone: ContractTakeoverTone;
  lifecycleStatus: ContractLifecycleStatus;
  lifecycleStatusLabel: string;
  signedAt: string;
  takeoverCutoffDate: string;
  historicalSettled: string;
  historicalPaid: string;
  historicalPending: string;
  historicalProxyPaid: string;
  updatedAt: string;
  takeover: ContractTakeoverReadModel;
}

export interface TakeoverWorkbenchStep {
  label: string;
  status: string;
  tone: ContractTakeoverTone;
  description: string;
}

export interface TakeoverOperationSection {
  id: string;
  label: string;
  description: string;
}

export interface TakeoverConfirmationSummary {
  items: Array<{ label: string; value: string }>;
  consequence: string;
  levelReviewText: string;
  riskText: string;
  paymentBlockingText: string;
  taxGapText: string;
  taxImpactText: string;
  evidenceGapText: string;
  evidenceText: string;
  reviewText: string;
  acceptanceText: string;
  responsibleText: string;
}

export interface TakeoverPostConfirmationChecklist {
  title: string;
  description: string;
  items: string[];
}

export interface TakeoverPostConfirmationVerificationView {
  statusLabel: string;
  summaryText: string;
  items: Array<{ label: string; value: string }>;
}

export interface TakeoverLevelSuggestionDraft {
  lifecycleStatus: ContractLifecycleStatus;
  balanceSourceSummary: string;
  evidenceSummary: string;
  historicalApprovalPendingPaymentYuan: string;
  historicalApprovedPendingPaymentYuan: string;
  historicalProxyPaidYuan: string;
  historicalRetentionWithheldYuan: string;
  otherConfirmedOccupancyYuan: string;
}

export interface TakeoverLevelSuggestion {
  level: ContractTakeoverLevel;
  reason: string;
}

export type TakeoverAction = "edit" | "submit_review";

export interface ImportPrecheckMessageInput {
  readyRows: number;
  blockedRows: number;
  warningRows: number;
}

export interface ImportDraftsMessageInput {
  batchNo: string;
  createdCount: number;
  skippedCount: number;
  warningRows: number;
}

export interface HistoricalPricingItemDraft {
  billKey: string;
  billName: string;
  rowKey: string;
  itemCode: string;
  itemName: string;
  specification: string;
  unit: string;
  estimatedQuantity: string;
  taxInclusiveUnitPrice: string;
  taxRatePercentOverride: string;
  isProvisional: boolean;
  settlementBasis: string;
}

export type TakeoverContractTypeKey =
  | "material_purchase"
  | "equipment_rental"
  | "labor_subcontract"
  | "professional_subcontract"
  | "generic_contract";

export interface TakeoverDirectPaymentStageDraft {
  rowKey: string;
  name: string;
  amountMode: "ratio" | "fixed";
  ratioPercent: string;
  fixedAmountYuan: string;
  dueDays: string;
  requiresInvoice: boolean;
  allowsEarlyPayment: boolean;
  allowsInstallments: boolean;
}

export function companyEntityMatchOptionLabel(
  entity: HistoricalCompanyEntityCandidateReadModel
) {
  const code = entity.unifiedSocialCreditCode?.trim() || "信用代码待补全";
  const status = !entity.isActive
    ? "已停用"
    : entity.dataStatus === "legacy_incomplete"
      ? "资料待补全"
      : "可用";
  return `${entity.name} · ${code} · ${status}`;
}

export function companyEntityMatchStatus(
  entity: HistoricalCompanyEntityCandidateReadModel | undefined
): { label: string; tone: "success" | "warning" | "default" } {
  if (!entity) return { label: "尚未匹配", tone: "default" };
  if (!entity.isActive) return { label: "已停用（仅历史匹配）", tone: "warning" };
  if (entity.dataStatus === "legacy_incomplete") {
    return { label: "资料待补全（仅历史匹配）", tone: "warning" };
  }
  return { label: "已匹配", tone: "success" };
}

export interface TakeoverCorrectionDraft {
  reason: string;
  responsibleUserId: string;
  afterSummary: string;
  hasAttachment: boolean;
  currentPassword: string;
}

export interface TakeoverEvidenceDownloadDraft {
  fileId: string;
  password: string;
  downloadReason: string;
  availableFileIds: string[];
  hasFiles: boolean;
}

export interface TakeoverCorrectionRow {
  id: string;
  title: string;
  reason: string;
  beforeSummary: string;
  afterSummary: string;
  responsibleText: string;
  createdByText: string;
  attachmentText: string;
}

export const takeoverLevelOptions: Array<ContractTakeoverOption<ContractTakeoverLevel>> = [
  { value: "NONE", label: "无等级：按合同、财务和复核分工接管" },
  { value: "A", label: "A级（历史兼容）：申报资料完整" },
  { value: "B", label: "B级（历史兼容）：申报资料基本完整" },
  { value: "C", label: "C级（历史兼容）：资料缺口明显" }
];

export const lifecycleStatusOptions: Array<ContractTakeoverOption<ContractLifecycleStatus>> = [
  { value: "signed_not_started", label: "已签未开工" },
  { value: "in_progress", label: "履约中" },
  { value: "suspended", label: "暂停履约" },
  { value: "completed", label: "已履约完成" },
  { value: "terminated", label: "已终止" },
  { value: "disputed", label: "争议中" }
];

export const takeoverContractTypeOptions: Array<ContractTakeoverOption<TakeoverContractTypeKey>> = [
  { value: "material_purchase", label: "材料采购合同" },
  { value: "equipment_rental", label: "工程机械设备租赁合同" },
  { value: "labor_subcontract", label: "劳务分包合同" },
  { value: "professional_subcontract", label: "专业分包合同" },
  { value: "generic_contract", label: "通用合同" }
];

export function normalizeTakeoverDirectPaymentStages(
  stages: TakeoverDirectPaymentStageDraft[]
): HistoricalTakeoverDirectPaymentStagePayload[] {
  if (!stages.length) {
    throw new Error("通用合同必须录入至少一个直接付款阶段");
  }
  return stages.map((stage, index) => {
    const label = `第 ${index + 1} 个付款阶段`;
    const name = stage.name.trim();
    if (!name) throw new Error(`${label}请填写名称`);
    if (!/^\d+$/.test(stage.dueDays.trim())) {
      throw new Error(`${label}的付款期限必须是 0 或更大的整数天`);
    }
    const dueDays = Number(stage.dueDays);
    if (!Number.isSafeInteger(dueDays) || dueDays > 2_147_483_647) {
      throw new Error(`${label}的付款期限超出可用范围`);
    }
    const common = {
      name,
      dueDays,
      requiresInvoice: stage.requiresInvoice,
      allowsEarlyPayment: stage.allowsEarlyPayment,
      allowsInstallments: stage.allowsInstallments
    };
    if (stage.amountMode === "fixed") {
      const fixedAmountCents = yuanToCents(
        stage.fixedAmountYuan,
        `${label}固定金额`
      );
      if (fixedAmountCents === "0") throw new Error(`${label}的固定金额必须大于 0`);
      return { ...common, fixedAmountCents };
    }
    const ratioText = stage.ratioPercent.trim();
    if (!/^(?:\d|[1-9]\d|100)(?:\.\d{1,2})?$/.test(ratioText)) {
      throw new Error(`${label}的付款比例必须大于 0% 且不超过 100%，最多两位小数`);
    }
    const ratioBps = Math.round(Number(ratioText) * 100);
    if (ratioBps <= 0 || ratioBps > 10000) {
      throw new Error(`${label}的付款比例必须大于 0% 且不超过 100%`);
    }
    return { ...common, ratioBps };
  });
}

export const invoiceTypeOptions: Array<ContractTakeoverOption<ContractInvoiceType>> = [
  { value: "vat_general", label: "增值税普通发票" },
  { value: "vat_special", label: "增值税专用发票" }
];

export const taxModeOptions: Array<ContractTakeoverOption<ContractTaxMode>> = [
  { value: "single_rate", label: "单一税率" },
  { value: "multiple_rate", label: "特殊多税率" }
];

export const taxFactSourceOptions: Array<ContractTakeoverOption<ContractTaxFactSource>> = [
  { value: "contract_document", label: "原合同文件" },
  { value: "supplement_evidence", label: "补充依据" },
  { value: "business_finance_confirmation", label: "业务与财务共同确认" }
];

export const contractTakeoverColumns: PrimaryTableCol<ContractTakeoverTableRow>[] = [
  { colKey: "contractNo", title: "合同编号", width: 132 },
  { colKey: "contractName", title: "合同名称", minWidth: 180 },
  { colKey: "batchNo", title: "接管批次", width: 140 },
  { colKey: "partyA", title: "甲方", minWidth: 140 },
  { colKey: "counterparty", title: "乙方", minWidth: 140 },
  { colKey: "initiatorName", title: "经办人", width: 100 },
  { colKey: "amount", title: "合同金额", width: 116, align: "right" },
  { colKey: "takeoverStatusLabel", title: "接管状态", width: 104 },
  { colKey: "lifecycleStatusLabel", title: "履约状态", width: 104 },
  { colKey: "takeoverCutoffDate", title: "接管截止日", width: 112 },
  { colKey: "historicalPaid", title: "历史已付", width: 116, align: "right" },
  { colKey: "historicalPending", title: "在途/待付", width: 116, align: "right" },
  { colKey: "updatedAt", title: "更新时间", width: 112 },
  { colKey: "operation", title: "操作", width: 248, fixed: "right" }
];

export function takeoverLevelLabel(value: ContractTakeoverLevel | string): string {
  const labels: Record<string, string> = {
    NONE: "无等级",
    A: "A级",
    B: "B级",
    C: "C级"
  };
  return labels[value] ?? "等级未读取";
}

export function invoiceTypeLabel(value: ContractInvoiceType | string | null): string {
  if (!value) return "原合同未明确";
  return invoiceTypeOptions.find((option) => option.value === value)?.label ?? "原合同未明确";
}

export function taxModeLabel(value: ContractTaxMode | string | null): string {
  if (!value) return "—";
  return taxModeOptions.find((option) => option.value === value)?.label ?? "—";
}

export function taxFactSourceLabel(value: ContractTaxFactSource | string | null): string {
  if (!value) return "—";
  return taxFactSourceOptions.find((option) => option.value === value)?.label ?? "—";
}

export function normalizeHistoricalPricingItems(
  rows: HistoricalPricingItemDraft[]
): HistoricalPricingItemPayload[] {
  return rows.map((row, index) => {
    const rowNo = index + 1;
    const billKey = requiredPricingText(row.billKey, `第 ${rowNo} 行清单标识`);
    const billName = requiredPricingText(row.billName, `第 ${rowNo} 行清单名称`);
    const rowKey = requiredPricingText(row.rowKey, `第 ${rowNo} 行项目标识`);
    const itemName = requiredPricingText(row.itemName, `第 ${rowNo} 行项目名称`);
    const unit = requiredPricingText(row.unit, `第 ${rowNo} 行计量单位`);
    const estimatedQuantity = optionalTwoDecimal(
      row.estimatedQuantity,
      `第 ${rowNo} 行预计数量`
    );
    const taxInclusiveUnitPrice = optionalTwoDecimal(
      row.taxInclusiveUnitPrice,
      `第 ${rowNo} 行含税单价`
    );
    const taxRatePercentOverride = optionalTaxRate(
      row.taxRatePercentOverride,
      `第 ${rowNo} 行例外税率`
    );

    return {
      billKey,
      billName,
      rowKey,
      itemCode: optionalPricingText(row.itemCode),
      itemName,
      specification: optionalPricingText(row.specification),
      unit,
      estimatedQuantity,
      taxInclusiveUnitPrice,
      taxRatePercentOverride,
      isProvisional: row.isProvisional,
      settlementBasis: optionalPricingText(row.settlementBasis)
    };
  });
}

export function normalizeOptionalTaxRate(value: string, label = "默认税率"): string | undefined {
  return optionalTaxRate(value, label);
}

export function takeoverSuggestedLevelLabel(takeover: ContractTakeoverReadModel): string {
  if (takeover.takeoverLevel === "NONE") {
    return "—";
  }
  const suggestion =
    takeover.suggestedTakeoverLevel ??
    suggestTakeoverLevel({
      lifecycleStatus: takeover.lifecycleStatus,
      balanceSourceSummary: takeover.balanceSourceSummary ?? "",
      evidenceSummary: takeover.evidenceSummary ?? "",
      historicalApprovalPendingPaymentYuan: centsToPlainYuan(
        takeover.historicalApprovalPendingPaymentCents ?? "0"
      ),
      historicalApprovedPendingPaymentYuan: centsToPlainYuan(
        takeover.historicalApprovedPendingPaymentCents ?? "0"
      ),
      historicalProxyPaidYuan: centsToPlainYuan(takeover.historicalProxyPaidCents ?? "0"),
      historicalRetentionWithheldYuan: centsToPlainYuan(takeover.historicalRetentionWithheldCents ?? "0"),
      otherConfirmedOccupancyYuan: centsToPlainYuan(takeover.otherConfirmedOccupancyCents ?? "0")
    }).level;

  return takeoverLevelLabel(suggestion);
}

export function buildImportPrecheckMessage(result: ImportPrecheckMessageInput): {
  message: string;
  tone: "success" | "default";
} {
  return {
    message: `导入预检完成：${result.readyRows} 行可生成草稿，${result.blockedRows} 行需修改，${result.warningRows} 行需要补充说明`,
    tone: result.blockedRows === 0 && result.warningRows === 0 ? "success" : "default"
  };
}

export function buildImportDraftsMessage(result: ImportDraftsMessageInput): string {
  const warningText =
    result.warningRows > 0 ? `，含 ${result.warningRows} 行需要复核说明` : "";
  const skippedText =
    result.skippedCount > 0 ? `，已跳过重复行 ${result.skippedCount} 行` : "";
  return `${result.batchNo} 已生成 ${result.createdCount} 份接管草稿${warningText}${skippedText}，请进入草稿核对后再提交复核。`;
}

export function takeoverBatchAbandonmentDisabledReason(
  preview: Pick<ContractTakeoverBatchAbandonmentPreviewReadModel, "eligible" | "blocked">
): string {
  if (preview.blocked > 0) {
    return "批次清理采用全有或全无规则。当前仍有被阻断记录，请先逐条处理全部阻断，再重新预览。";
  }
  if (preview.eligible === 0) {
    return "本次预览没有可清理记录，系统不会改变任何接管记录。";
  }
  return "";
}

export function importPrecheckRowStatusLabel(status: string): string {
  return status === "ready" ? "可生成草稿" : "需修正";
}

export function lifecycleStatusLabel(value: ContractLifecycleStatus | string): string {
  return lifecycleStatusOptions.find((option) => option.value === value)?.label ?? "履约状态未读取";
}

export function takeoverStatusLabel(status: ContractTakeoverStatus | string): string {
  const labels: Record<ContractTakeoverStatus, string> = {
    draft: "草稿",
    pending_finance: "待财务填写",
    pending_review: "待复核",
    confirmed: "已接管",
    needs_supplement: "待补充",
    voided: "已作废"
  };

  return labels[status as ContractTakeoverStatus] ?? "接管状态未读取";
}

export function takeoverStatusTone(status: ContractTakeoverStatus): ContractTakeoverTone {
  const tones: Record<ContractTakeoverStatus, ContractTakeoverTone> = {
    draft: "default",
    pending_finance: "primary",
    pending_review: "warning",
    confirmed: "success",
    needs_supplement: "primary",
    voided: "danger"
  };

  return tones[status] ?? "default";
}

export function takeoverResponsibleUserText(takeover: ContractTakeoverReadModel): string {
  if (takeover.responsibleUserName?.trim()) return takeover.responsibleUserName.trim();
  if (takeover.responsibleUserId?.trim()) return "已指定责任人";
  return "未填写";
}

export function canSubmitTakeoverReview(
  takeover: Pick<ContractTakeoverReadModel, "takeoverStatus" | "takeoverLevel" | "contractSide">
) {
  return (takeover.takeoverStatus === "draft" || takeover.takeoverStatus === "needs_supplement") &&
    (takeover.takeoverLevel !== "NONE" || Boolean(takeover.contractSide));
}

export function canReturnTakeoverForSupplement(
  takeover: Pick<ContractTakeoverReadModel, "takeoverStatus">
) {
  return takeover.takeoverStatus === "pending_review";
}

export function canReturnTakeoverForFinanceSupplement(
  takeover: Pick<ContractTakeoverReadModel, "takeoverStatus">
) {
  return takeover.takeoverStatus === "pending_finance";
}

export function takeoverResponsibleUserOptions(
  users: readonly { id: string; name: string }[],
  currentUser: { id: string; name: string } | null | undefined
): Array<{ label: string; value: string }> {
  const options: Array<{ label: string; value: string }> = [];
  const includedIds = new Set<string>();
  const currentUserId = currentUser?.id.trim() ?? "";
  const currentUserName = currentUser?.name.trim() ?? "";

  if (currentUserId && currentUserName) {
    options.push({ label: `${currentUserName}（本人）`, value: currentUserId });
    includedIds.add(currentUserId);
  }

  for (const user of users) {
    const id = user.id.trim();
    const name = user.name.trim();
    if (!id || !name || includedIds.has(id)) continue;
    options.push({ label: name, value: id });
    includedIds.add(id);
  }

  return options;
}

export interface HistoricalChangeBaselineView {
  status: "unconfirmed" | "confirmed" | "invalid";
  statusLabel: string;
  originalSignedAmountText: string;
  preTakeoverPositiveIncreaseText: string;
}

function isCanonicalNonNegativeCents(value: unknown): value is string {
  return typeof value === "string" && /^(0|[1-9]\d*)$/.test(value) &&
    (value.length < 19 || (value.length === 19 && value <= "9223372036854775807"));
}

export function historicalChangeBaselineView(
  takeover: Pick<ContractTakeoverReadModel,
    "changeBaselineConfirmed" | "originalBaseAmountCents" | "preTakeoverPositiveIncreaseCents">
): HistoricalChangeBaselineView {
  if (takeover.changeBaselineConfirmed === false &&
      takeover.originalBaseAmountCents === null &&
      takeover.preTakeoverPositiveIncreaseCents === null) {
    return {
      status: "unconfirmed",
      statusLabel: "尚未确认",
      originalSignedAmountText: "—",
      preTakeoverPositiveIncreaseText: "—"
    };
  }
  if (takeover.changeBaselineConfirmed === true &&
      isCanonicalNonNegativeCents(takeover.originalBaseAmountCents) &&
      isCanonicalNonNegativeCents(takeover.preTakeoverPositiveIncreaseCents)) {
    return {
      status: "confirmed",
      statusLabel: "已一次性确认",
      originalSignedAmountText: centsToYuanText(takeover.originalBaseAmountCents),
      preTakeoverPositiveIncreaseText: centsToYuanText(takeover.preTakeoverPositiveIncreaseCents)
    };
  }
  return {
    status: "invalid",
    statusLabel: "数据异常，请联系管理员核对",
    originalSignedAmountText: "—",
    preTakeoverPositiveIncreaseText: "—"
  };
}

export function canConfirmHistoricalChangeBaseline(
  takeover: Pick<ContractTakeoverReadModel,
    "takeoverStatus" | "changeBaselineConfirmed" | "originalBaseAmountCents" |
    "preTakeoverPositiveIncreaseCents">,
  hasConfirmPermission: boolean
) {
  return hasConfirmPermission && takeover.takeoverStatus === "confirmed" &&
    historicalChangeBaselineView(takeover).status === "unconfirmed";
}

export function canEditTakeover(takeover: Pick<ContractTakeoverReadModel, "takeoverStatus">) {
  return takeover.takeoverStatus === "draft" || takeover.takeoverStatus === "needs_supplement";
}

export function takeoverActionDisabledReason(
  takeover: Pick<ContractTakeoverReadModel, "takeoverStatus" | "takeoverLevel" | "contractSide">,
  action: TakeoverAction
): string {
  if (action === "edit") {
    if (canEditTakeover(takeover)) return "";
    if (takeover.takeoverStatus === "pending_review") return "已提交复核，需退回补充后才能编辑";
    if (takeover.takeoverStatus === "confirmed") return "已完成主管确认，期初事实不能直接编辑";
    if (takeover.takeoverStatus === "voided") return "接管记录已作废，不能继续编辑";
  }
  if (action === "submit_review") {
    if (canSubmitTakeoverReview(takeover)) return "";
    if ((takeover.takeoverStatus === "draft" || takeover.takeoverStatus === "needs_supplement")
        && takeover.takeoverLevel === "NONE" && !takeover.contractSide) {
      return "请先核实并保存历史累计结算，再提交财务核对";
    }
    if (takeover.takeoverStatus === "pending_review") return "已在复核中，无需重复提交";
    if (takeover.takeoverStatus === "confirmed") return "已完成主管确认，无需再提交复核";
    if (takeover.takeoverStatus === "voided") return "接管记录已作废，不能提交复核";
  }
  return "当前状态不能办理该动作";
}

export function takeoverEvidenceUploadDisabledReason(
  takeover: Pick<ContractTakeoverReadModel, "takeoverStatus">,
  hasFile: boolean
): string {
  if (!canEditTakeover(takeover)) {
    if (takeover.takeoverStatus === "pending_review") {
      return "已提交复核，需退回补充后才能继续上传资料";
    }
    if (takeover.takeoverStatus === "confirmed") {
      return "已完成主管确认，接管资料不能静默补充，请发起更正记录并保留原因、责任人和附件";
    }
    if (takeover.takeoverStatus === "voided") return "接管记录已作废，不能上传资料";
  }
  if (!hasFile) return "请先选择要上传的接管资料文件";
  return "";
}

export function historicalPaymentVoucherUploadDisabledReason(
  takeover: Pick<ContractTakeoverReadModel, "takeoverStatus" | "evidenceChecklist">,
  hasFile: boolean
): string {
  const paymentVoucher = takeover.evidenceChecklist.find(
    (item) => item.purpose === "historical_payment_voucher"
  );
  if (!paymentVoucher?.required) return "当前接管记录不需要补充历史付款凭证";
  if (paymentVoucher.uploaded) return "历史付款凭证已补齐，请由合同岗核对并重新提交复核";
  if (takeover.takeoverStatus !== "needs_supplement") {
    if (takeover.takeoverStatus === "pending_review") {
      return "请等待合同部主管退回补充后，再由财务补充付款凭证";
    }
    if (takeover.takeoverStatus === "confirmed") return "已完成主管确认，不能静默补充历史付款凭证";
    if (takeover.takeoverStatus === "voided") return "接管记录已作废，不能补充历史付款凭证";
    return "请等待合同岗提交复核并由主管退回补充";
  }
  if (!hasFile) return "请先选择历史付款凭证文件";
  return "";
}

export function takeoverEvidenceDownloadDisabledReason(
  draft: TakeoverEvidenceDownloadDraft
): string {
  if (!draft.hasFiles) return "暂无接管资料可下载";
  if (draft.availableFileIds.length === 0) return "当前接管资料暂不可下载，请确认资料状态或权限";
  if (!draft.fileId.trim()) return "请选择需要下载的接管资料";
  if (!draft.availableFileIds.includes(draft.fileId)) return "所选接管资料暂不可下载，请重新选择";
  if (!draft.password.trim()) return "请填写当前登录密码后再下载资料";
  if (!draft.downloadReason.trim()) return "请填写下载原因后再下载资料";
  return "";
}

export function takeoverCorrectionDisabledReason(
  takeover: Pick<ContractTakeoverReadModel, "takeoverStatus">,
  draft: TakeoverCorrectionDraft
): string {
  if (takeover.takeoverStatus !== "confirmed") {
    if (takeover.takeoverStatus === "draft" || takeover.takeoverStatus === "needs_supplement") {
      return "接管尚未主管确认，请直接在草稿或待补充阶段修改资料";
    }
    if (takeover.takeoverStatus === "pending_review") {
      return "接管正在复核，请退回补充或完成主管确认后再发起更正";
    }
    if (takeover.takeoverStatus === "voided") return "接管记录已作废，不能发起更正";
    return "当前接管状态不能发起更正";
  }
  if (!draft.reason.trim()) return "请填写更正原因";
  if (!draft.responsibleUserId.trim()) return "请填写更正责任人";
  if (!draft.afterSummary.trim()) return "请填写更正后的事实说明";
  if (!draft.hasAttachment) return "请上传更正依据附件";
  if (!draft.currentPassword.trim()) return "请填写当前登录密码后再保存更正记录";
  return "";
}

export function takeoverCorrectionRows(takeover: ContractTakeoverReadModel): TakeoverCorrectionRow[] {
  return takeover.corrections.map((correction) => ({
    id: correction.id,
    title: `${correction.correctionTypeLabel} · ${formatTakeoverDate(correction.createdAt)}`,
    reason: correction.reason,
    beforeSummary: correction.beforeSummary,
    afterSummary: correction.afterSummary,
    responsibleText: `更正责任人：${correction.responsibleUserName || "未读取"}`,
    createdByText: `记录人：${correction.createdByName || "未读取"}`,
    attachmentText: `依据附件：${correction.attachmentFileName || "未读取"}`
  }));
}

export function suggestTakeoverLevel(draft: TakeoverLevelSuggestionDraft): TakeoverLevelSuggestion {
  const text = `${draft.balanceSourceSummary} ${draft.evidenceSummary}`;

  if (draft.lifecycleStatus === "disputed" || /争议|缺|待补|受限|无法|不一致/.test(text)) {
    return {
      level: "C",
      reason: "存在争议、资料缺口或受限说明，建议按 C级受限接管并重点跟踪。"
    };
  }

  const hasHistoricalOccupancy = [
    draft.historicalApprovalPendingPaymentYuan,
    draft.historicalApprovedPendingPaymentYuan,
    draft.historicalProxyPaidYuan,
    draft.historicalRetentionWithheldYuan,
    draft.otherConfirmedOccupancyYuan
  ].some(hasPositiveYuan);

  if (hasHistoricalOccupancy) {
    return {
      level: "B",
      reason: "存在历史在途、待付、代付、质保金或其他占用，建议按 B级接管并持续核对。"
    };
  }

  if (!draft.balanceSourceSummary.trim() || !draft.evidenceSummary.trim()) {
    return {
      level: "B",
      reason: "余额来源或证据说明尚未补齐，建议先按 B级复核。"
    };
  }

  return {
    level: "A",
    reason: "资料和余额说明较完整，且暂无明显历史占用，建议按 A级接管。"
  };
}

export function takeoverLevelAdjustmentDisabledReason(
  selectedLevel: ContractTakeoverLevel,
  suggestion: TakeoverLevelSuggestion,
  adjustmentReason: string
): string {
  if (selectedLevel === "NONE" || selectedLevel === suggestion.level || adjustmentReason.trim()) return "";
  if (takeoverLevelRiskRank(selectedLevel) < takeoverLevelRiskRank(suggestion.level)) {
    return "确认等级低于系统建议，请说明资料已核验、风险由谁确认，以及是否仍需限制付款";
  }
  return "确认等级与系统建议不一致，请在等级调整说明中说明调整原因";
}

export function takeoverLevelSelectionHint(
  selectedLevel: ContractTakeoverLevel,
  suggestion: TakeoverLevelSuggestion
): string {
  const selected = takeoverLevelLabel(selectedLevel);
  const suggested = takeoverLevelLabel(suggestion.level);
  if (selectedLevel === "NONE") {
    return "无等级接管不要求选择 A/B/C；请登记合同、财务和复核负责人，后续按新分工继续办理。";
  }
  if (selectedLevel === suggestion.level) {
    return `当前确认${selected}，与系统建议一致；复核时仍需核对资料清单、缺口说明和付款阻断提示。`;
  }

  if (takeoverLevelRiskRank(selectedLevel) < takeoverLevelRiskRank(suggestion.level)) {
    return `当前确认${selected}，低于系统建议${suggested}；需说明资料已核验、风险责任和付款限制，主管确认前不会自动解除风险。`;
  }

  return `当前确认${selected}，与系统建议${suggested}不一致；等级调整说明会进入复核记录和主管确认依据。`;
}

function takeoverLevelRiskRank(level: ContractTakeoverLevel): number {
  return { NONE: 0, A: 1, B: 2, C: 3 }[level];
}

export function takeoverSuggestionApplyDisabledReason(
  selectedLevel: ContractTakeoverLevel,
  suggestion: TakeoverLevelSuggestion
): string {
  if (selectedLevel === "NONE") return "无等级接管不使用系统 A/B/C 建议";
  if (selectedLevel !== suggestion.level) return "";
  return "当前确认等级已采用系统建议";
}

export function takeoverLevelReviewText(takeover: ContractTakeoverReadModel): string {
  const suggestion = suggestTakeoverLevel({
    lifecycleStatus: takeover.lifecycleStatus,
    balanceSourceSummary: takeover.balanceSourceSummary ?? "",
    evidenceSummary: takeover.evidenceSummary ?? "",
    historicalApprovalPendingPaymentYuan: centsToPlainYuan(takeover.historicalApprovalPendingPaymentCents),
    historicalApprovedPendingPaymentYuan: centsToPlainYuan(takeover.historicalApprovedPendingPaymentCents),
    historicalProxyPaidYuan: centsToPlainYuan(takeover.historicalProxyPaidCents),
    historicalRetentionWithheldYuan: centsToPlainYuan(takeover.historicalRetentionWithheldCents),
    otherConfirmedOccupancyYuan: centsToPlainYuan(takeover.otherConfirmedOccupancyCents)
  });
  const savedSuggestedLevel = takeover.suggestedTakeoverLevel ?? suggestion.level;
  const suggestedLevel = takeoverLevelLabel(savedSuggestedLevel);
  const selectedLevel = takeoverLevelLabel(takeover.takeoverLevel);

  if (takeover.takeoverLevel === "NONE") {
    return "无等级接管不按 A/B/C 分级；登记合同、财务和复核负责人后按新分工继续办理，历史事实不变。";
  }

  if (takeover.takeoverLevel === savedSuggestedLevel) {
    if (savedSuggestedLevel !== suggestion.level) {
      return `确认接管等级与系统建议一致：${selectedLevel}。系统建议按接管时保存的资料快照展示，后续资料补录不会改写已保存建议。`;
    }
    return `确认接管等级与系统建议一致：${selectedLevel}。${suggestion.reason}`;
  }

  return `确认接管等级由系统建议${suggestedLevel}调整为${selectedLevel}，调整原因：${
    takeover.takeoverLevelAdjustmentReason?.trim() || takeover.reviewComment?.trim() || "未填写"
  }`;
}

export function takeoverWorkbenchSteps(
  takeover: Pick<ContractTakeoverReadModel, "takeoverStatus"> | null
): TakeoverWorkbenchStep[] {
  const activeIndexByStatus: Record<ContractTakeoverStatus, number> = {
    draft: 0,
    needs_supplement: 1,
    pending_finance: 2,
    pending_review: 2,
    confirmed: 3,
    voided: 1
  };
  const activeIndex = takeover ? activeIndexByStatus[takeover.takeoverStatus] : 0;
  const isConfirmed = takeover?.takeoverStatus === "confirmed";

  return [
    ["草稿录入", "录入历史合同基本信息、甲乙方及期初金额"],
    ["资料核验", "上传并核对原合同、历史结算与付款凭证"],
    ["复核确认", "主管核对必需资料；缺资料点“退回补充”，齐全后输入当前密码确认"],
    ["已接管生效", "正式进入唯一账本，可继续办理后续结算与付款"]
  ].map(([label, description], index) => {
    if (isConfirmed) {
      return { label, description, status: "已完成", tone: "success" };
    }
    if (index < activeIndex) {
      return { label, description, status: "已完成", tone: "success" };
    }
    if (index === activeIndex) {
      return {
        label,
        description,
        status: takeover?.takeoverStatus === "voided" ? "已终止" : "处理中",
        tone: takeover?.takeoverStatus === "voided" ? "danger" : "warning"
      };
    }
    return { label, description, status: "未开始", tone: "default" };
  });
}

export const takeoverOperationSections: TakeoverOperationSection[] = [
  {
    id: "takeover-step-ready",
    label: "草稿录入",
    description: "手工新增或导入预检生成历史合同接管草稿，明确甲乙方与经办人。"
  },
  {
    id: "takeover-step-evidence",
    label: "资料核验",
    description: "补录单合同事实，核对原合同、历史结算与付款凭证。"
  },
  {
    id: "takeover-step-review",
    label: "复核确认",
    description: "主管核对必需资料；缺资料退回补充，资料齐全后再输入当前密码确认接管。"
  },
  {
    id: "takeover-step-after",
    label: "已接管生效",
    description: "用新结算、付款、实付和入账验证唯一账本。"
  }
];

export function buildTakeoverConfirmationSummary(
  takeover: ContractTakeoverReadModel
): TakeoverConfirmationSummary {
  const historicalPendingCents =
    centsValueToBigInt(takeover.historicalApprovalPendingPaymentCents) +
    centsValueToBigInt(takeover.historicalApprovedPendingPaymentCents);

  return {
    items: [
      { label: "接管截止日", value: formatTakeoverDate(takeover.takeoverCutoffDate) },
      { label: "合同关系", value: takeover.relationshipLabel },
      { label: "历史事实状态", value: takeover.historicalFactStatusLabel },
      { label: "发票类型", value: invoiceTypeLabel(takeover.invoiceType) },
      { label: "计税模式", value: taxModeLabel(takeover.taxMode) },
      {
        label: "默认税率",
        value: takeover.defaultTaxRatePercent ? `${takeover.defaultTaxRatePercent}%` : "原合同未明确"
      },
      { label: "历史计价项目", value: `${takeover.pricingItems.length} 项` },
      { label: "历史累计结算", value: centsToYuanText(takeover.historicalSettledCents) },
      { label: "历史累计已付", value: centsToYuanText(takeover.historicalPaidCents) },
      ...(takeover.relationship === "upward"
        ? [{
            label: "对上历史实收/超收",
            value: `${centsToYuanText(takeover.historicalReceiptsCents)} / ${centsToYuanText(
              takeover.historicalOverReceivedCents
            )}${takeover.historicalOverReceivedPendingVerification ? "（保留事实，待核对，不自动退款）" : ""}`
          }]
        : []),
      {
        label: "历史已付/结算/超付",
        value: `${centsToYuanText(takeover.historicalPaidTotalCents)} / ${centsToYuanText(
          takeover.historicalSettledCents
        )} / ${centsToYuanText(takeover.historicalOverpaidCents)}（${takeover.historicalOverpaymentLabel}）`
      },
      { label: "历史在途/待付", value: centsToYuanText(historicalPendingCents) },
      {
        label: "历史预付款已付/已扣回",
        value: `${centsToYuanText(takeover.historicalAdvancePaidCents)} / ${centsToYuanText(
          takeover.historicalAdvanceDeductedCents
        )}`
      },
      {
        label: "历史质保金扣留/释放",
        value: `${centsToYuanText(takeover.historicalRetentionWithheldCents)} / ${centsToYuanText(
          takeover.historicalRetentionReleasedCents
        )}`
      }
    ],
    consequence:
      "确认后会形成系统期初事实，后续结算、付款申请、实付和审计都会以这些历史金额和资料作为约束依据；接管截止日后的新结算、付款和资料补正必须从系统办理，已确认的金额和资料不能静默覆盖。",
    levelReviewText: takeoverLevelReviewText(takeover),
    riskText: takeover.levelRiskText || takeoverLevelRiskText(takeover.takeoverLevel),
    paymentBlockingText: takeover.paymentBlockingHint,
    taxGapText: takeover.taxFactMissingFields.length
      ? takeover.taxFactMissingFields.join("、")
      : "无",
    taxImpactText: takeover.taxFactMissingFields.length
      ? "缺失税务事实不会阻断本次历史合同接管，但在补齐并确认前，相关结算不能提交审批。"
      : "税务事实已记录，后续结算仍以合同版本和清单事实为准。",
    evidenceGapText: takeover.evidenceGapSummary,
    evidenceText: takeover.evidenceSummary?.trim() || "未填写",
    reviewText: takeover.reviewComment?.trim() || "未填写",
    acceptanceText: takeover.acceptanceConclusion?.trim() || "未填写",
    responsibleText: takeoverResponsibleUserText(takeover)
  };
}

function requiredPricingText(value: string, label: string): string {
  const normalized = value.trim();
  if (!normalized) throw new Error(`请填写${label}`);
  return normalized;
}

function optionalPricingText(value: string): string | undefined {
  return value.trim() || undefined;
}

function optionalTwoDecimal(value: string, label: string): string | undefined {
  const normalized = value.trim();
  if (!normalized) return undefined;
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/u.test(normalized)) {
    throw new Error(`${label}必须是非负数字且最多保留 2 位小数`);
  }
  return normalized;
}

function optionalTaxRate(value: string, label: string): string | undefined {
  const normalized = value.trim();
  if (!normalized) return undefined;
  try {
    return normalizeTaxRatePercent(normalized);
  } catch (error) {
    const message = error instanceof Error ? error.message : "税率格式不正确";
    throw new Error(message.replace(/^税率/u, label));
  }
}

export function buildTakeoverPostConfirmationChecklist(
  takeover: Pick<ContractTakeoverReadModel, "takeoverStatus">
): TakeoverPostConfirmationChecklist | null {
  if (takeover.takeoverStatus !== "confirmed") return null;

  return {
    title: "接管后核验",
    description: "主管确认只代表期初事实已进入系统，仍需用接管后的真实业务单据验证账本。",
    items: [
      "发起一笔新结算，并确认结算金额由系统账本重算。",
      "从有效结算和合同付款条款发起付款申请，核对历史已付、已批待付和其他占用是否扣减。",
      "完成实付登记和凭证上传，确认资料下载仍要求当前密码、下载原因和审计留痕。",
      "财务入账后查看付款、凭证、PDF 归档和审计记录是否能串回这份接管合同。"
    ]
  };
}

export function takeoverPostConfirmationVerificationView(
  takeover: ContractTakeoverReadModel
): TakeoverPostConfirmationVerificationView {
  const verification = takeover.postConfirmationVerification;
  return {
    statusLabel: verification.statusLabel,
    summaryText: verification.summaryText,
    items: [
      { label: "接管后新结算", value: `${verification.newSettlementCount} 单` },
      { label: "付款申请", value: `${verification.paymentRequestCount} 笔` },
      { label: "实付凭证", value: `${verification.paymentExecutionCount} 笔` },
      { label: "财务入账", value: `${verification.financeRecordCount} 笔` }
    ]
  };
}

function takeoverLevelRiskText(level: ContractTakeoverLevel): string {
  const texts: Record<ContractTakeoverLevel, string> = {
    NONE: "无等级接管不改变历史事实；完成分工登记后，由合同、财务和复核负责人接续办理。",
    A: "A级为历史兼容等级，确认后可作为后续结算付款依据，仍需保留原始资料备查。",
    B: "B级为历史兼容等级，仍有少量资料或说明需要跟踪，缺口事项要继续补齐。",
    C: "C级为历史兼容等级，资料缺口明显，后续付款前应重点核验缺资料和争议说明。"
  };

  return texts[level] ?? "请按接管等级复核资料完整性和后续付款风险。";
}

export function yuanToCents(
  value: string,
  label: string,
  options: { allowZero?: boolean } = {}
): string {
  const trimmed = value.trim();
  if (!trimmed && options.allowZero) {
    return "0";
  }
  let amountCents: string;
  try {
    amountCents = yuanTextToCentsText(trimmed);
  } catch {
    throw new Error(`${label}必须是非负数字，最多保留两位小数`);
  }
  if (!options.allowZero && amountCents === "0") {
    throw new Error(`${label}必须大于 0`);
  }
  return amountCents;
}

export function centsToYuanText(value: ContractTakeoverCentsValue | bigint): string {
  try {
    return `¥${centsTextToYuanText(value.toString())}`;
  } catch {
    throw new Error("金额数据格式不正确，请刷新后重试");
  }
}

export function formatTakeoverDate(value: string | null | undefined): string {
  if (!value) {
    return "未记录";
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "未记录";
  }

  return value.slice(0, 10);
}

export function toContractTakeoverTableRow(
  takeover: ContractTakeoverReadModel
): ContractTakeoverTableRow {
  return {
    id: takeover.id,
    contractNo: takeover.contractNo,
    contractName: takeover.contractName,
    batchNo: takeover.batchNo ?? "手工补录",
    importRowNo: takeover.importRowNo ? `第 ${takeover.importRowNo} 行` : "未记录",
    partyA: takeover.companyEntityName?.trim() || "待确定",
    counterparty: takeover.counterparty,
    initiatorName: takeover.responsibleUserName?.trim() || "—",
    amount: centsToYuanText(takeover.amountCents),
    relationshipLabel: takeover.relationshipLabel,
    historicalFactStatusLabel: takeover.historicalFactStatusLabel,
    historicalPaidTotalCents: centsToYuanText(takeover.historicalPaidTotalCents),
    historicalOverpaidCents: centsToYuanText(takeover.historicalOverpaidCents),
    historicalOverpaymentLabel: takeover.historicalOverpaymentLabel,
    historicalReceiptsCents: centsToYuanText(takeover.historicalReceiptsCents),
    historicalOverReceivedCents: centsToYuanText(takeover.historicalOverReceivedCents),
    takeoverLevel: takeover.takeoverLevel,
    takeoverLevelLabel: takeoverLevelLabel(takeover.takeoverLevel),
    suggestedTakeoverLevelLabel: takeoverSuggestedLevelLabel(takeover),
    takeoverStatus: takeover.takeoverStatus,
    takeoverStatusLabel: takeoverStatusLabel(takeover.takeoverStatus),
    takeoverStatusTone: takeoverStatusTone(takeover.takeoverStatus),
    lifecycleStatus: takeover.lifecycleStatus,
    lifecycleStatusLabel: lifecycleStatusLabel(takeover.lifecycleStatus),
    signedAt: formatTakeoverDate(takeover.signedAt),
    takeoverCutoffDate: formatTakeoverDate(takeover.takeoverCutoffDate),
    historicalSettled: centsToYuanText(takeover.historicalSettledCents),
    historicalPaid: centsToYuanText(takeover.historicalPaidCents),
    historicalPending: centsToYuanText(
      centsValueToBigInt(takeover.historicalApprovalPendingPaymentCents) +
        centsValueToBigInt(takeover.historicalApprovedPendingPaymentCents)
    ),
    historicalProxyPaid: centsToYuanText(takeover.historicalProxyPaidCents),
    updatedAt: formatTakeoverDate(takeover.updatedAt),
    takeover
  };
}

export function parseContractTakeoverImportPrecheckRows(
  text: string
): PrecheckContractTakeoverImportRowPayload[] {
  const lines = text.split(/\r?\n/).filter((line) => line.trim());
  if (!lines.length) {
    throw new Error("请粘贴需要预检的历史合同导入行");
  }

  const hasHeader = looksLikeImportHeader(lines[0]);
  const dataLines = hasHeader ? lines.slice(1) : lines;
  if (!dataLines.length) {
    throw new Error("请至少保留一行导入数据");
  }

  const startRowNo = hasHeader ? 2 : 1;
  return dataLines.map((line, index) => {
    const cells = splitImportLine(line);
    return {
      rowNo: startRowNo + index,
      code: textCell(cells, 0),
      name: textCell(cells, 1),
      counterparty: textCell(cells, 2),
      companyEntityName: textCell(cells, 3) || undefined,
      amountCents: yuanCell(cells, 4),
      signedAt: textCell(cells, 5),
      takeoverLevel: takeoverLevelInputValue(textCell(cells, 6)),
      lifecycleStatus: lifecycleStatusInputValue(textCell(cells, 7)),
      paymentTermsOriginalText: textCell(cells, 8),
      historicalSettledCents: optionalYuanCell(cells, 9),
      historicalApprovalPendingPaymentCents: optionalYuanCell(cells, 10),
      historicalApprovedPendingPaymentCents: optionalYuanCell(cells, 11),
      historicalPaidCents: optionalYuanCell(cells, 12),
      historicalProxyPaidCents: optionalYuanCell(cells, 13),
      historicalAdvancePaidCents: optionalYuanCell(cells, 14),
      historicalAdvanceDeductedCents: optionalYuanCell(cells, 15),
      historicalRetentionWithheldCents: optionalYuanCell(cells, 16),
      historicalRetentionReleasedCents: optionalYuanCell(cells, 17),
      otherConfirmedOccupancyCents: optionalYuanCell(cells, 18),
      balanceSourceSummary: textCell(cells, 19),
      evidenceSummary: textCell(cells, 20),
      evidenceChecklist: textCell(cells, 21),
      issueSummary: textCell(cells, 22)
    };
  });
}

function takeoverLevelInputValue(value: string): string {
  const trimmed = value.trim().toUpperCase();
  const matched = trimmed.match(/^([ABC])(?:级)?/u);
  return matched?.[1] ?? trimmed;
}

function lifecycleStatusInputValue(value: string): string {
  const trimmed = value.trim();
  const matched = lifecycleStatusOptions.find(
    (option) => option.value === trimmed || option.label === trimmed
  );
  return matched?.value ?? trimmed;
}

function centsValueToBigInt(value: ContractTakeoverCentsValue | bigint): bigint {
  if (typeof value === "bigint") {
    return value;
  }
  if (!/^-?\d+$/.test(value)) {
    throw new Error("金额数据格式不正确，请刷新后重试");
  }
  return BigInt(value);
}

function centsToPlainYuan(value: ContractTakeoverCentsValue | bigint): string {
  const amountCents = centsValueToBigInt(value);
  const sign = amountCents < 0n ? "-" : "";
  const absolute = amountCents < 0n ? -amountCents : amountCents;
  const yuan = absolute / 100n;
  const cents = absolute % 100n;
  return `${sign}${yuan}.${String(cents).padStart(2, "0")}`;
}

function splitImportLine(line: string): string[] {
  return line.includes("\t") ? line.split("\t") : splitCsvLine(line);
}

function splitCsvLine(line: string): string[] {
  const cells: string[] = [];
  let current = "";
  let quoted = false;

  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    const next = line[index + 1];
    if (char === "\"" && quoted && next === "\"") {
      current += "\"";
      index += 1;
    } else if (char === "\"") {
      quoted = !quoted;
    } else if (char === "," && !quoted) {
      cells.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  cells.push(current);

  return cells;
}

function looksLikeImportHeader(line: string): boolean {
  const firstCell = splitImportLine(line)[0]?.trim().toLowerCase() ?? "";
  return firstCell === "code" || firstCell.includes("合同编号");
}

function textCell(cells: string[], index: number): string {
  return cells[index]?.trim() ?? "";
}

function yuanCell(cells: string[], index: number): string | null {
  const value = parseYuanText(textCell(cells, index));
  return value ?? null;
}

function optionalYuanCell(cells: string[], index: number): string | null | undefined {
  const raw = textCell(cells, index);
  if (!raw) {
    return undefined;
  }
  return parseYuanText(raw) ?? null;
}

function parseYuanText(raw: string): string | null {
  const value = raw.replace(/,/g, "").trim();
  try {
    return yuanTextToCentsText(value);
  } catch {
    return null;
  }
}

function hasPositiveYuan(value: string): boolean {
  const amount = parseYuanText(value);
  return amount !== null && amount !== "0";
}
