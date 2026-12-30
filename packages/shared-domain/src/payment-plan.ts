import { FINAL_APPROVAL_ROLES } from "./permissions";
import type { ContractSettlementMode } from "./contract-settlement-mode";
import type { RoleKey } from "./roles";
import type { PaymentRequestStatus } from "./statuses";
import type { BusinessEntrySceneDefinition } from "./business-entry-definition";

export const PAYMENT_PLAN_NUMBER_PREFIX = "ZJJH" as const;
export const PAYMENT_PLAN_APPROVAL_BUSINESS_TYPE = "project_fund_plan" as const;
export const PAYMENT_PLAN_APPROVAL_FLOW_TYPE = "payment_plan.approve" as const;
export const PAYMENT_PLAN_HEADER_ENTRY_SCENE_KEY = "project_fund_plan.header_v1" as const;
export const PAYMENT_PLAN_LINE_ENTRY_SCENE_KEY = "project_fund_plan.line_v1" as const;

export const PAYMENT_PLAN_STATUSES = [
  "draft",
  "in_approval",
  "approved",
  "rejected",
  "withdrawn",
  "voided"
] as const;

export type PaymentPlanStatus = (typeof PAYMENT_PLAN_STATUSES)[number];

export const PAYMENT_PLAN_EDITABLE_STATUSES = [
  "draft",
  "rejected",
  "withdrawn"
] as const satisfies readonly PaymentPlanStatus[];

export const PAYMENT_PLAN_STATUS_LABELS: Readonly<Record<PaymentPlanStatus, string>> =
  Object.freeze({
    draft: "草稿",
    in_approval: "审批中",
    approved: "已通过",
    rejected: "已驳回",
    withdrawn: "已撤回",
    voided: "已作废"
  });

export const PAYMENT_PLAN_PERIOD_TYPES = [
  "weekly",
  "biweekly",
  "monthly",
  "custom"
] as const;

export type PaymentPlanPeriodType = (typeof PAYMENT_PLAN_PERIOD_TYPES)[number];

export const PAYMENT_PLAN_PERIOD_TYPE_LABELS: Readonly<
  Record<PaymentPlanPeriodType, string>
> = Object.freeze({
  weekly: "按周",
  biweekly: "按半月",
  monthly: "按月",
  custom: "自定义周期"
});

export const PAYMENT_PLAN_SUBJECT_TYPES = ["our_company", "affiliate"] as const;

export type PaymentPlanSubjectType = (typeof PAYMENT_PLAN_SUBJECT_TYPES)[number];

export const PAYMENT_PLAN_SUBJECT_TYPE_LABELS: Readonly<
  Record<PaymentPlanSubjectType, string>
> = Object.freeze({
  our_company: "我方公司付款（表内合同）",
  affiliate: "施工企业付款（表外合同）"
});

export const PAYMENT_PLAN_OUR_COMPANY_SOURCE_TYPES = [
  "signed_settlement",
  "settlement",
  "contract_advance",
  "contract_due"
] as const;

export type PaymentPlanOurCompanySourceType =
  (typeof PAYMENT_PLAN_OUR_COMPANY_SOURCE_TYPES)[number];

/** 表外施工企业付款严禁新增合同预付款（contract_advance），支持主合同表与台账补录表两类正式表外合同。 */
export const PAYMENT_PLAN_AFFILIATE_SOURCE_TYPES = [
  "signed_settlement",
  "settlement",
  "contract_due",
  "affiliate_settlement_fact",
  "affiliate_direct_payment"
] as const;

export type PaymentPlanAffiliateSourceType =
  (typeof PAYMENT_PLAN_AFFILIATE_SOURCE_TYPES)[number];

export const PAYMENT_PLAN_SOURCE_TYPES = [
  "signed_settlement",
  "settlement",
  "contract_advance",
  "contract_due",
  "affiliate_settlement_fact",
  "affiliate_direct_payment"
] as const;

export type PaymentPlanSourceType = (typeof PAYMENT_PLAN_SOURCE_TYPES)[number];

export const PAYMENT_PLAN_SOURCE_TYPE_LABELS: Readonly<
  Record<PaymentPlanSourceType, string>
> = Object.freeze({
  signed_settlement: "已签结算付款",
  settlement: "结算付款",
  contract_advance: "合同预付款",
  contract_due: "按合同直接付款",
  affiliate_settlement_fact: "施工企业结算事实付款",
  affiliate_direct_payment: "施工企业直接付款"
});

export function isPaymentPlanEditableStatus(status: string): boolean {
  return (PAYMENT_PLAN_EDITABLE_STATUSES as readonly string[]).includes(status);
}

export function isAllowedPaymentPlanSourceType(
  subjectType: PaymentPlanSubjectType,
  sourceType: string
): boolean {
  if (subjectType === "our_company") {
    return (PAYMENT_PLAN_OUR_COMPANY_SOURCE_TYPES as readonly string[]).includes(
      sourceType
    );
  }
  if (sourceType === "contract_advance") {
    return false;
  }
  return (PAYMENT_PLAN_AFFILIATE_SOURCE_TYPES as readonly string[]).includes(
    sourceType
  );
}

export const PAYMENT_PLAN_BALANCE_VISIBILITIES = [
  "full",
  "affiliate_only",
  "hidden"
] as const;

export type PaymentPlanBalanceVisibility =
  (typeof PAYMENT_PLAN_BALANCE_VISIBILITIES)[number];

/** 可见完整表内账户实时余额与双口径测算 + 非自营项目表外留存资金的角色。 */
export const PAYMENT_PLAN_FULL_BALANCE_ROLE_KEYS = [
  "finance_director",
  "finance_accountant",
  "finance_staff",
  "comprehensive_director",
  "chairman",
  "general_manager",
  "deputy_general_manager"
] as const satisfies readonly RoleKey[];

/** 仅可见本项目表外施工企业留存资金参考、不可见我方账户实时余额的角色。 */
export const PAYMENT_PLAN_AFFILIATE_ONLY_BALANCE_ROLE_KEYS = [
  "project_manager",
  "contract_director"
] as const satisfies readonly RoleKey[];

/**
 * 依据当前用户在目标项目上的有效岗位集合，计算《项目资金计划表》余额可见性分级。
 *
 * - 财务部（主管/会计/出纳）、综合部主管、三高管 → `"full"`
 * - 项目经理、合同部主管 → `"affiliate_only"`
 * - 合同员、综合部职员、物资部主管、技术管理员等其余角色 → `"hidden"`
 */
export function resolvePaymentPlanBalanceVisibility(
  effectiveRoleKeys: readonly RoleKey[]
): PaymentPlanBalanceVisibility {
  if (
    effectiveRoleKeys.some((role) =>
      (PAYMENT_PLAN_FULL_BALANCE_ROLE_KEYS as readonly string[]).includes(role)
    )
  ) {
    return "full";
  }
  if (
    effectiveRoleKeys.some((role) =>
      (PAYMENT_PLAN_AFFILIATE_ONLY_BALANCE_ROLE_KEYS as readonly string[]).includes(role)
    )
  ) {
    return "affiliate_only";
  }
  return "hidden";
}

/** 资金计划表固定必经的前置并联岗（另含董事长/总经理二选一终审节点）。 */
export const PAYMENT_PLAN_FIXED_SINGLE_APPROVAL_ROLES = [
  "project_manager",
  "contract_director",
  "finance_director",
  "deputy_general_manager"
] as const satisfies readonly RoleKey[];

/** 资金计划表终审或签岗位（董事长 / 总经理二选一）。 */
export const PAYMENT_PLAN_FINAL_OR_APPROVAL_ROLES: readonly RoleKey[] =
  FINAL_APPROVAL_ROLES;

/** 触发并入物资部主管（`material_director`）的合同类型。 */
export const PAYMENT_PLAN_MATERIAL_EQUIPMENT_CONTRACT_TYPES = [
  "material_purchase",
  "equipment_rental"
] as const;

export type PaymentPlanConditionalApprovalRole =
  | "material_director"
  | "comprehensive_director";

/**
 * 根据计划表明细涉及的合同类型并集，计算需要自动并入的条件并联审批岗位：
 * - 含材料采购 / 机械租赁（`material_purchase` / `equipment_rental`）→ 并入 `material_director`
 * - 含其余任意合同类型（劳务分包 / 专业分包 / 其他合同 / 直接付款合同等）→ 并入 `comprehensive_director`
 */
export function resolvePaymentPlanConditionalApprovalRoles(
  contractTypeKeys: readonly string[]
): PaymentPlanConditionalApprovalRole[] {
  let needsMaterialDirector = false;
  let needsComprehensiveDirector = false;
  for (const rawKey of contractTypeKeys) {
    const key = rawKey.trim();
    if (!key) continue;
    if (
      (PAYMENT_PLAN_MATERIAL_EQUIPMENT_CONTRACT_TYPES as readonly string[]).includes(
        key
      )
    ) {
      needsMaterialDirector = true;
    } else {
      needsComprehensiveDirector = true;
    }
  }
  const result: PaymentPlanConditionalApprovalRole[] = [];
  if (needsMaterialDirector) result.push("material_director");
  if (needsComprehensiveDirector) result.push("comprehensive_director");
  return result;
}

// ============================================================================
// REST API Shared Contract Types (`/project-fund-plans`)
// ============================================================================

export type PaymentPlanPayerAccountKind = "company" | "public_cash";

export interface PaymentPlanPayerAccountOption {
  scopeKey: string;
  name: string;
  kind: PaymentPlanPayerAccountKind;
  companyEntityId: string | null;
  active: boolean;
}

export interface PaymentPlanDefaultPeriod {
  periodType: PaymentPlanPeriodType;
  periodStartDate: string;
  periodEndDate: string;
}

export interface PaymentPlanCreateCapabilityResponse {
  canCreate: boolean;
  blockedReason: string | null;
  businessEntry: {
    headerScene: typeof PAYMENT_PLAN_HEADER_ENTRY_SCENE_KEY;
    lineScene: typeof PAYMENT_PLAN_LINE_ENTRY_SCENE_KEY;
    definitions: readonly BusinessEntrySceneDefinition[];
  };
  defaultPeriod: PaymentPlanDefaultPeriod;
  balanceVisibility: PaymentPlanBalanceVisibility;
}

export interface PaymentPlanLatestSettlementSummary {
  id: string;
  code: string | null;
  confirmedAt: string | null;
}

export interface PaymentPlanOurCompanyCandidate {
  contractId: string;
  contractVersionId: string;
  code: string;
  name: string;
  contractTypeKey: string;
  settlementMode?: ContractSettlementMode | null;
  payeeName: string;
  defaultSourceType: PaymentPlanOurCompanySourceType;
  allowedSourceTypes: PaymentPlanOurCompanySourceType[];
  defaultPayerAccountScopeKey: string | null;
  contractAmountCents: string;
  settledAmountCents: string;
  /** Payable basis (legacy payableAmountCents + confirmed signed settlements + historical takeover settled); drives maxPayableCents. */
  payableAmountCents?: string;
  paidAmountCents: string;
  inTransitAmountCents: string;
  maxPayableCents: string;
  /** 按可选付款来源分别计算好的实时最大可付上限（供编制页切换结算/预付款即时刷新）。 */
  maxPayableBySourceType?: Partial<Record<PaymentPlanOurCompanySourceType, string | null>>;
  isUncapped?: boolean;
  advance30PercentLimitCents: string | null;
  latestSettlementSummary: PaymentPlanLatestSettlementSummary | null;
  paymentAgreementText: string | null;
  requiresMatterAndExplanation: boolean;
  ineligibleReason: string | null;
}

export interface PaymentPlanAffiliateCandidate {
  /** 正式合同来源：system_contract 表示主合同表里的施工企业合同，affiliate_fact 表示台账补录表外合同。 */
  contractSourceKind?: "system_contract" | "affiliate_fact";
  /** 前端唯一选择键：system_contract 为 `contract:<contractId>`，affiliate_fact 为 `ledgerId`。 */
  candidateKey?: string;
  contractId?: string | null;
  contractVersionId?: string | null;
  settlementId?: string | null;
  affiliateContractLedgerId: string | null;
  affiliateContractFactId: string | null;
  code: string;
  name: string;
  contractTypeKey: string;
  settlementMode?: ContractSettlementMode | null;
  payeeName: string;
  lockedSourceType: PaymentPlanAffiliateSourceType;
  signedSettlementId: string | null;
  affiliateSettlementFactId: string | null;
  contractAmountCents: string;
  settledAmountCents: string;
  payableAmountCents?: string;
  paidAmountCents: string;
  inTransitAmountCents: string;
  maxPayableCents: string;
  isUncapped?: boolean;
  latestSettlementSummary?: PaymentPlanLatestSettlementSummary | null;
  paymentAgreementText?: string | null;
  requiresMatterAndExplanation: boolean;
  ineligibleReason: string | null;
}

export type PaymentPlanAccountBalanceStatus = "known" | "unknown";

export interface PaymentPlanAccountBalanceItem {
  scopeKey: string;
  accountName: string;
  kind: PaymentPlanPayerAccountKind;
  balanceStatus: PaymentPlanAccountBalanceStatus;
  hasPendingReview: boolean;
  asOfDate: string | null;
  currentBalanceCents: string | null;
  existingApprovedPendingCents: string;
  otherInApprovalPlansCents: string;
  caliberNote: string | null;
}

export interface PaymentPlanAffiliateFundsPreview {
  constructionEnterpriseName: string | null;
  retainedFundsCents: string | null;
  frozenFundsCents: string;
  necessaryExpenseReserveCents: string;
  disputedFundsCents: string;
  existingApprovedPendingCents: string;
  otherInApprovalPlansCents: string;
  isDataIncomplete: boolean;
  incompleteNotice: string | null;
}

export interface PaymentPlanBalancePreview {
  balanceVisibility: PaymentPlanBalanceVisibility;
  /** 仅 `balanceVisibility === "full"` 时非空；其余角色后端必须返回 `null` 严禁下发余额数值。 */
  accountBalances: PaymentPlanAccountBalanceItem[] | null;
  /** 自营项目或 `balanceVisibility === "hidden"` 时必须为 `null`。 */
  affiliateFunds: PaymentPlanAffiliateFundsPreview | null;
}

export interface PaymentPlanApprovalRolePreviewItem {
  roleKey: string;
  roleLabel: string;
  isOrSign?: boolean;
  candidateCount: number;
  missing: boolean;
}

export interface PaymentPlanProjectCandidatesResponse {
  project: {
    id: string;
    name: string;
    contractingMode: string;
    hideAffiliateSection: boolean;
  };
  payerAccounts: PaymentPlanPayerAccountOption[];
  ourCompanyCandidates: PaymentPlanOurCompanyCandidate[];
  affiliateCandidates: PaymentPlanAffiliateCandidate[];
  balancePreview: PaymentPlanBalancePreview;
  approvalRolePreview: PaymentPlanApprovalRolePreviewItem[];
}

export interface PaymentPlanAccountSubtotal {
  scopeKey: string;
  accountName: string;
  itemCount: number;
  plannedAmountCents: string;
}

export interface PaymentPlanSummary {
  id: string;
  code: string;
  projectId: string;
  projectName: string;
  title: string;
  periodType: PaymentPlanPeriodType;
  periodStartDate: string;
  periodEndDate: string;
  status: PaymentPlanStatus;
  ourCompanyTotalCents: string;
  affiliateTotalCents: string;
  itemCount: number;
  submissionCount: number;
  createdByUserId: string;
  createdByUserName: string;
  submittedByUserId: string | null;
  submittedAt: string | null;
  approvedAt: string | null;
  createdAt: string;
  updatedAt: string;
  currentHandlerNames?: string[];
  currentHandlerMode?: "single" | "any" | "all";
  currentHandlerSubtitle?: string;
  myApprovalTurnState?: "current" | "upcoming" | "none";
  nodesAheadCount?: number | null;
  myUpcomingNodeName?: string | null;
  availableActions?: Pick<PaymentPlanAvailableActions, "canEdit">;
}

export interface PaymentPlanListQuery {
  projectId?: string;
  status?: PaymentPlanStatus;
  periodType?: PaymentPlanPeriodType;
  keyword?: string;
  mineOnly?: boolean;
  cursor?: string;
  limit?: number;
}

export interface PaymentPlanListResponse {
  items: PaymentPlanSummary[];
  nextCursor: string | null;
  total: number;
}

export interface PaymentPlanItemDetail {
  id: string;
  lineNo: number;
  paymentSubjectType: PaymentPlanSubjectType;
  sourceType: PaymentPlanSourceType;
  contractId: string | null;
  contractVersionId: string | null;
  affiliateContractLedgerId: string | null;
  affiliateContractFactId: string | null;
  settlementId: string | null;
  signedSettlementId: string | null;
  affiliateSettlementFactId: string | null;
  contractTypeKeySnapshot: string;
  contractNameSnapshot: string;
  payeeNameSnapshot: string;
  plannedPayerAccountScopeKey: string | null;
  plannedPayerAccountNameSnapshot: string | null;
  requestedAmountCents: string;
  paymentMatter: string | null;
  amountCalculationExplanation: string | null;
  remark: string | null;
  paymentRequestId: string | null;
  paymentRequestCode: string | null;
  paymentRequestStatus: PaymentRequestStatus | null;
  paidAmountCents: string | null;
  remainingWithdrawnCents: string | null;
  remainingVoidedAt?: string | null;
  lastPaymentRequestId: string | null;
  maxPayableCents: string | null;
}

export interface PaymentPlanAvailableActions {
  canEdit: boolean;
  canDeleteOrVoid: boolean;
  canSubmit: boolean;
  canWithdraw: boolean;
  canApprove: boolean;
  canReject: boolean;
  canPreviewPdf: boolean;
  canDownloadPdf: boolean;
}

export interface PaymentPlanPdfCapability {
  canPreview: boolean;
  canDownload: boolean;
  hasRetainedPdf: boolean;
  retainedFileId: string | null;
}

export interface PaymentPlanRejectionBanner {
  rejectedAt: string;
  rejectedByUserId: string;
  rejectedByUserName: string;
  reason: string;
}

export interface PaymentPlanDetailResponse {
  plan: PaymentPlanSummary & {
    remark: string | null;
    contractingMode: string;
    hideAffiliateSection: boolean;
    currentApprovalInstanceId: string | null;
    voidedAt: string | null;
    voidedByUserId: string | null;
    voidReason: string | null;
  };
  ourCompanyItems: PaymentPlanItemDetail[];
  affiliateItems: PaymentPlanItemDetail[];
  accountSubtotals: PaymentPlanAccountSubtotal[];
  balancePreview: PaymentPlanBalancePreview;
  approvalProgress: unknown;
  requiresSelfPassword: boolean;
  rejectionBanner: PaymentPlanRejectionBanner | null;
  availableActions: PaymentPlanAvailableActions;
  pdfCapability: PaymentPlanPdfCapability;
}

export interface PaymentPlanItemInput {
  paymentSubjectType: PaymentPlanSubjectType;
  sourceType: PaymentPlanSourceType;
  contractId?: string | null;
  contractVersionId?: string | null;
  affiliateContractLedgerId?: string | null;
  affiliateContractFactId?: string | null;
  settlementId?: string | null;
  signedSettlementId?: string | null;
  affiliateSettlementFactId?: string | null;
  plannedPayerAccountScopeKey?: string | null;
  requestedAmountCents: string;
  paymentMatter?: string | null;
  amountCalculationExplanation?: string | null;
  remark?: string | null;
}

export interface CreatePaymentPlanInput {
  projectId: string;
  title?: string;
  periodType: PaymentPlanPeriodType;
  periodStartDate: string;
  periodEndDate: string;
  remark?: string | null;
  items: PaymentPlanItemInput[];
}

export interface UpdatePaymentPlanInput {
  title?: string;
  periodType?: PaymentPlanPeriodType;
  periodStartDate?: string;
  periodEndDate?: string;
  remark?: string | null;
  items: PaymentPlanItemInput[];
}

export interface DeletePaymentPlanInput {
  reason?: string;
}

export interface SubmitPaymentPlanInput {
  expectedUpdatedAt: string;
}

export interface WithdrawPaymentPlanInput {
  reason?: string;
}

export interface ApprovePaymentPlanInput {
  comment?: string;
  selfReviewReason?: string;
  confirmationPassword?: string;
  expectedApprovalInstanceId?: string;
}

export interface RejectPaymentPlanInput {
  reason: string;
  expectedApprovalInstanceId?: string;
}
