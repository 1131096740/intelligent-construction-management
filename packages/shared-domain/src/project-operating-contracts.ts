function freezeCatalog<const T extends readonly Readonly<Record<string, unknown>>[]>(
  catalog: T
): T {
  for (const item of catalog) Object.freeze(item);
  return Object.freeze(catalog);
}

export const OPERATING_FACT_KINDS = Object.freeze([
  "owner_settlement",
  "owner_payment",
  "downstream_contract",
  "downstream_settlement",
  "downstream_payment",
  "expense",
  "employee_loan",
  "project_wage",
  "construction_enterprise_deduction",
  "invoice",
  "fund_movement",
  "company_transfer",
  "profit_distribution",
  "project_cash_restriction",
  "historical_gap",
  "non_operating_income",
  "outbound_loan_write_off"
] as const);

export type OperatingFactKind = (typeof OPERATING_FACT_KINDS)[number];

export const OPERATING_FACT_KIND_LABELS = Object.freeze({
  owner_settlement: "业主结算",
  owner_payment: "业主付款",
  downstream_contract: "下游合同",
  downstream_settlement: "下游结算",
  downstream_payment: "下游付款",
  expense: "项目费用",
  employee_loan: "员工借款往来",
  project_wage: "项目工资承担",
  construction_enterprise_deduction: "施工企业扣费",
  invoice: "发票事实",
  fund_movement: "项目资金流动",
  company_transfer: "公司互转资金",
  profit_distribution: "项目盈亏分配",
  project_cash_restriction: "项目现金使用限制",
  historical_gap: "历史资料缺口",
  non_operating_income: "营业外收入",
  outbound_loan_write_off: "对外出借坏账核销"
} as const satisfies Readonly<Record<OperatingFactKind, string>>);

export const OPERATING_IMPACT_KINDS = Object.freeze([
  "confirmed_income",
  "non_operating_income",
  "confirmed_cost",
  "contract_commitment_reference",
  "estimated_clearing_expense",
  "necessary_expense_reserve_increase",
  "necessary_expense_reserve_decrease",
  "project_disputed_funds_increase",
  "project_disputed_funds_decrease",
  "receivable_increase",
  "receivable_decrease",
  "payable_increase",
  "payable_decrease",
  "construction_enterprise_funds_increase",
  "construction_enterprise_funds_decrease",
  "construction_enterprise_funds_freeze",
  "construction_enterprise_funds_release",
  "company_project_funds_increase",
  "company_project_funds_decrease",
  "public_cash_funds_increase",
  "public_cash_funds_decrease",
  "company_advance_for_project_increase",
  "company_advance_for_project_decrease",
  "company_returnable_to_project_increase",
  "company_returnable_to_project_decrease",
  "inter_subject_balance_increase",
  "inter_subject_balance_decrease",
  "temporary_profit_distribution",
  "final_profit_distribution",
  "profit_distribution_adjustment",
  "invoice_reference",
  "evidence_gap_notice"
] as const);

export type OperatingImpactKind = (typeof OPERATING_IMPACT_KINDS)[number];

export const OPERATING_IMPACT_KIND_LABELS = Object.freeze({
  confirmed_income: "已确认收入",
  non_operating_income: "营业外收入",
  confirmed_cost: "已确认成本",
  contract_commitment_reference: "合同承诺引用",
  estimated_clearing_expense: "预计待清算费用",
  necessary_expense_reserve_increase: "必要费用准备增加",
  necessary_expense_reserve_decrease: "必要费用准备减少",
  project_disputed_funds_increase: "一般争议资金占用增加",
  project_disputed_funds_decrease: "一般争议资金占用减少",
  receivable_increase: "应收增加",
  receivable_decrease: "应收减少",
  payable_increase: "应付增加",
  payable_decrease: "应付减少",
  construction_enterprise_funds_increase: "施工企业项目资金增加",
  construction_enterprise_funds_decrease: "施工企业项目资金减少",
  construction_enterprise_funds_freeze: "施工企业项目资金冻结",
  construction_enterprise_funds_release: "施工企业项目资金解除冻结",
  company_project_funds_increase: "我方公司项目资金增加",
  company_project_funds_decrease: "我方公司项目资金减少",
  public_cash_funds_increase: "公共现金项目资金增加",
  public_cash_funds_decrease: "公共现金支付项目资金减少",
  company_advance_for_project_increase: "公司为项目垫资增加",
  company_advance_for_project_decrease: "公司为项目垫资减少",
  company_returnable_to_project_increase: "公司应归还项目款增加",
  company_returnable_to_project_decrease: "公司应归还项目款减少",
  inter_subject_balance_increase: "主体间往来增加",
  inter_subject_balance_decrease: "主体间往来减少",
  temporary_profit_distribution: "暂分利润",
  final_profit_distribution: "最终利润分配",
  profit_distribution_adjustment: "盈亏分配退补",
  invoice_reference: "发票登记依据",
  evidence_gap_notice: "历史资料缺口提示"
} as const satisfies Readonly<Record<OperatingImpactKind, string>>);

export const OPERATING_SUBJECT_KINDS = Object.freeze([
  "owner",
  "construction_enterprise",
  "participating_company",
  "downstream_counterparty",
  "employee",
  "wage_external_creditor",
  "public_cash"
] as const);

export type OperatingSubjectKind = (typeof OPERATING_SUBJECT_KINDS)[number];

export const OPERATING_SUBJECT_KIND_LABELS = Object.freeze({
  owner: "业主",
  construction_enterprise: "施工企业",
  participating_company: "我方参与公司",
  downstream_counterparty: "下游相对方",
  employee: "员工或其他个人",
  wage_external_creditor: "工资外部债权人",
  public_cash: "公共现金"
} as const satisfies Readonly<Record<OperatingSubjectKind, string>>);

export const OPERATING_SUBJECT_ROLES = Object.freeze([
  "debtor",
  "creditor",
  "approved_payer",
  "actual_payer",
  "payee",
  "cost_bearing_company",
  "fund_holder"
] as const);

export type OperatingSubjectRole = (typeof OPERATING_SUBJECT_ROLES)[number];

export const OPERATING_SUBJECT_ROLE_LABELS = Object.freeze({
  debtor: "债务主体",
  creditor: "债权主体",
  approved_payer: "批准付款主体",
  actual_payer: "实际付款主体",
  payee: "收款主体",
  cost_bearing_company: "成本承担公司",
  fund_holder: "资金持有主体"
} as const satisfies Readonly<Record<OperatingSubjectRole, string>>);

export const EVIDENCE_LEVELS = Object.freeze(["A", "B", "C"] as const);
export type EvidenceLevel = (typeof EVIDENCE_LEVELS)[number];

export const EVIDENCE_LEVEL_LABELS = Object.freeze({
  A: "A级逐笔可靠事实",
  B: "B级受控汇总事实",
  C: "C级历史资料缺口"
} as const satisfies Readonly<Record<EvidenceLevel, string>>);

export const DEDUCTION_LIFECYCLES = Object.freeze([
  "estimated",
  "withheld",
  "final_confirmed",
  "supplemental",
  "returned",
  "pending_reconciliation"
] as const);

export type DeductionLifecycle = (typeof DEDUCTION_LIFECYCLES)[number];

export const DEDUCTION_LIFECYCLE_LABELS = Object.freeze({
  estimated: "预计扣费",
  withheld: "暂扣或预结算",
  final_confirmed: "最终确认",
  supplemental: "补扣",
  returned: "退回",
  pending_reconciliation: "待核对扣费"
} as const satisfies Readonly<Record<DeductionLifecycle, string>>);

export const PROJECT_STAGES = Object.freeze([
  "construction_completed",
  "owner_settlement_completed",
  "downstream_cost_confirmed",
  "tax_and_enterprise_clearing_completed",
  "final_profit_confirmed",
  "profit_distribution_completed",
  "project_funds_cleared"
] as const);

export type ProjectStage = (typeof PROJECT_STAGES)[number];

export const PROJECT_STAGE_LABELS = Object.freeze({
  construction_completed: "工程完工",
  owner_settlement_completed: "对上结算完成",
  downstream_cost_confirmed: "下游成本确认完成",
  tax_and_enterprise_clearing_completed: "税费和施工企业清算完成",
  final_profit_confirmed: "项目最终盈亏确认",
  profit_distribution_completed: "盈亏分配完成",
  project_funds_cleared: "项目资金结清"
} as const satisfies Readonly<Record<ProjectStage, string>>);

export const PROJECT_CLOSE_STAGE_STATUSES = Object.freeze([
  "pending",
  "ready",
  "completed",
  "needs_reconfirmation"
] as const);

export type ProjectCloseStageStatus =
  (typeof PROJECT_CLOSE_STAGE_STATUSES)[number];

export type ProjectCloseStageTimelineItem = Readonly<{
  stage: ProjectStage;
  status: ProjectCloseStageStatus;
}>;

export function buildProjectCloseStageTimeline(
  completedStages: readonly ProjectStage[],
  affectedStages: readonly ProjectStage[] = []
): readonly ProjectCloseStageTimelineItem[] {
  const completed = new Set(completedStages);
  const affected = new Set(affectedStages);
  const firstIncomplete = PROJECT_STAGES.findIndex((stage) => !completed.has(stage));

  return PROJECT_STAGES.map((stage, index) => Object.freeze({
    stage,
    status: affected.has(stage)
      ? "needs_reconfirmation"
      : completed.has(stage)
        ? "completed"
      : index === firstIncomplete
        ? "ready"
        : "pending"
  }));
}

export type CurrentDistributableProfitInput = Readonly<{
  availableProjectCashCents: bigint;
  unpaidDownstreamCents: bigint;
  unsettledExpenseCents: bigint;
  necessaryReserveCents: bigint;
  restrictedFundsCents: bigint;
  unresolvedDifferenceCents: bigint;
  companyAdvanceCents: bigint;
  temporaryDistributedCents: bigint;
  currentExpectedProfitCents: bigint;
}>;

export type CurrentDistributableProfit = Readonly<{
  cashConstraintCents: bigint;
  profitConstraintCents: bigint;
  currentDistributableProfitCents: bigint;
}>;

export function calculateCurrentDistributableProfit(
  input: CurrentDistributableProfitInput
): CurrentDistributableProfit {
  const deductions = [
    input.unpaidDownstreamCents,
    input.unsettledExpenseCents,
    input.necessaryReserveCents,
    input.restrictedFundsCents,
    input.unresolvedDifferenceCents,
    input.companyAdvanceCents,
    input.temporaryDistributedCents
  ];
  if (deductions.some((value) => value < 0n)) {
    throw new Error("可分配利润扣减项不能为负数");
  }
  const cashConstraintCents = maxZero(
    maxZero(input.availableProjectCashCents) -
      input.unpaidDownstreamCents -
      input.unsettledExpenseCents -
      input.necessaryReserveCents -
      input.restrictedFundsCents -
      input.unresolvedDifferenceCents -
      input.companyAdvanceCents -
      input.temporaryDistributedCents
  );
  const profitConstraintCents = maxZero(
    input.currentExpectedProfitCents - input.temporaryDistributedCents
  );

  return Object.freeze({
    cashConstraintCents,
    profitConstraintCents,
    currentDistributableProfitCents:
      cashConstraintCents < profitConstraintCents
        ? cashConstraintCents
        : profitConstraintCents
  });
}

function maxZero(value: bigint) {
  return value > 0n ? value : 0n;
}

export const PROJECT_CONTRACTING_MODES = Object.freeze([
  "unconfigured",
  "external_construction_enterprise",
  "self_operated"
] as const);

export type ProjectContractingMode =
  (typeof PROJECT_CONTRACTING_MODES)[number];

export const PROJECT_CONTRACTING_MODE_LABELS = Object.freeze({
  unconfigured: "待配置",
  external_construction_enterprise: "外部施工企业总包",
  self_operated: "我方公司自营总包"
} as const satisfies Readonly<Record<ProjectContractingMode, string>>);

export const PROJECT_OPERATING_TAKEOVER_STATUSES = Object.freeze([
  "preparing",
  "operating_with_takeover",
  "balance_review",
  "takeover_completed",
  "supplemental_review"
] as const);

export type ProjectOperatingTakeoverStatus =
  (typeof PROJECT_OPERATING_TAKEOVER_STATUSES)[number];

export const PROJECT_OPERATING_TAKEOVER_STATUS_LABELS = Object.freeze({
  preparing: "准备中",
  operating_with_takeover: "正式使用、历史接管中",
  balance_review: "余额复核中",
  takeover_completed: "经营接管完成",
  supplemental_review: "需要补充复核"
} as const satisfies Readonly<Record<ProjectOperatingTakeoverStatus, string>>);

export const FINANCIAL_RECONCILIATION_STATUSES = Object.freeze([
  "matched",
  "partially_matched",
  "not_matched",
  "difference_found"
] as const);

export type FinancialReconciliationStatus =
  (typeof FINANCIAL_RECONCILIATION_STATUSES)[number];

export const FINANCIAL_RECONCILIATION_STATUS_LABELS = Object.freeze({
  matched: "已与财务账核对",
  partially_matched: "部分核对",
  not_matched: "尚未核对",
  difference_found: "存在差异"
} as const satisfies Readonly<Record<FinancialReconciliationStatus, string>>);

export const PRIMARY_COST_CATEGORY_CODES = Object.freeze([
  "material",
  "crew_and_labor",
  "professional_subcontract",
  "machinery_and_rental",
  "site_construction_and_measures",
  "project_daily_expense",
  "construction_enterprise_deduction",
  "other_project_cost"
] as const);

export type PrimaryCostCategoryCode = (typeof PRIMARY_COST_CATEGORY_CODES)[number];

export const PRIMARY_COST_CATEGORY_LABELS = Object.freeze({
  material: "材料成本",
  crew_and_labor: "班组及人工成本",
  professional_subcontract: "专业分包成本",
  machinery_and_rental: "机械设备及租赁成本",
  site_construction_and_measures: "现场施工及措施费用",
  project_daily_expense: "项目日常费用",
  construction_enterprise_deduction: "施工企业扣费",
  other_project_cost: "其他项目成本"
} as const satisfies Readonly<Record<PrimaryCostCategoryCode, string>>);

export const PRIMARY_COST_CATEGORIES = freezeCatalog([
  { code: "material", name: "材料成本" },
  { code: "crew_and_labor", name: "班组及人工成本" },
  { code: "professional_subcontract", name: "专业分包成本" },
  { code: "machinery_and_rental", name: "机械设备及租赁成本" },
  { code: "site_construction_and_measures", name: "现场施工及措施费用" },
  { code: "project_daily_expense", name: "项目日常费用" },
  { code: "construction_enterprise_deduction", name: "施工企业扣费" },
  { code: "other_project_cost", name: "其他项目成本" }
] as const satisfies readonly {
  code: PrimaryCostCategoryCode;
  name: (typeof PRIMARY_COST_CATEGORY_LABELS)[PrimaryCostCategoryCode];
}[]);

export const CONTROLLED_SECONDARY_COST_CATEGORY_POLICY = Object.freeze({
  mustBelongToOnePrimaryCategory: true,
  nameMustUseChineseBusinessLanguage: true,
  projectMayCreatePrimaryCategory: false,
  projectMayRenamePrimaryCategory: false
} as const);

export const CONSTRUCTION_ENTERPRISE_DEDUCTION_SECONDARY_CATEGORIES = freezeCatalog([
  {
    code: "management_fee",
    name: "管理费",
    primaryCategoryCode: "construction_enterprise_deduction"
  },
  {
    code: "final_tax",
    name: "最终税费",
    primaryCategoryCode: "construction_enterprise_deduction"
  },
  {
    code: "deposit",
    name: "保证金",
    primaryCategoryCode: "construction_enterprise_deduction"
  },
  {
    code: "insurance_fee",
    name: "保险费",
    primaryCategoryCode: "construction_enterprise_deduction"
  },
  {
    code: "service_fee",
    name: "手续费",
    primaryCategoryCode: "construction_enterprise_deduction"
  },
  {
    code: "resident_management_wage",
    name: "派驻管理人员工资",
    primaryCategoryCode: "construction_enterprise_deduction"
  },
  {
    code: "other_deduction",
    name: "其他扣费",
    primaryCategoryCode: "construction_enterprise_deduction"
  }
] as const);

export const OPERATING_AMOUNT_UNIT_POLICY = Object.freeze({
  storedAndCalculated: "cent",
  apiAmountText: "cent",
  pageInputAndDisplay: "yuan",
  excelInputAndExport: "yuan"
} as const);
