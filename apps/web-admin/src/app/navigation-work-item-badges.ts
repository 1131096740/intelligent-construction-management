import type { WorkItemReadModel, WorkItemsReadModel } from "../api/core-flow-read.api";

const TARGET_PATH_PREFIX_TO_NAV_PATH: ReadonlyArray<readonly [prefix: string, navPath: string]> = [
  ["/合同工作台/已签补录", "/合同工作台/已签补录"],
  ["/合同管理/老项目旧欠抵扣", "/合同管理/老项目旧欠抵扣"],
  ["/合同工作台", "/合同工作台"],
  ["/合同管理", "/合同工作台"],
  ["/合同台账", "/合同工作台"],
  ["/contracts", "/合同工作台"],
  ["/历史合同接管", "/历史合同接管"],
  ["/contract-takeovers", "/历史合同接管"],
  ["/结算工作台", "/结算工作台"],
  ["/结算管理", "/结算工作台"],
  ["/结算台账", "/结算工作台"],
  ["/settlements", "/结算工作台"],
  ["/合同模板库", "/合同模板库"],
  ["/合同业务场景", "/合同模板库"],
  ["/结算模板工作台", "/合同模板库"],
  ["/结算模板库", "/合同模板库"],
  ["/contract-templates", "/合同模板库"],
  ["/contract-layout-templates", "/合同模板库"],
  ["/settlement-templates", "/合同模板库"],
  ["/standard-clauses", "/合同模板库"],
  ["/contract-number-rules", "/合同模板库"],
  ["/零星采购工作台", "/零星采购工作台"],
  ["/零星采购", "/零星采购工作台"],
  ["/零星材料付款工作台", "/零星采购工作台"],
  ["/零星材料付款", "/零星采购工作台"],
  ["/收货确认工作台", "/零星采购工作台"],
  ["/spot-procurements", "/零星采购工作台"],
  ["/spot-procurement-payments", "/零星采购工作台"],
  ["/综合采购申请", "/综合采购申请"],
  ["/费用与报销/合并登记实付", "/统一资金办理工作台"],
  ["/费用与报销工作台", "/费用与报销工作台"],
  ["/费用与报销", "/费用与报销工作台"],
  ["/线下已付补录", "/费用与报销工作台"],
  ["/其他项目付款", "/费用与报销工作台"],
  ["/项目资金计划", "/项目资金计划"],
  ["/project-fund-plans", "/项目资金计划"],
  ["/付款工作台", "/付款工作台"],
  ["/付款管理", "/付款工作台"],
  ["/payments", "/付款工作台"],
  ["/待补合同暂付款", "/待补合同暂付款"],
  ["/temporary-contract-advances", "/待补合同暂付款"],
  ["/统一资金办理工作台", "/统一资金办理工作台"],
  ["/资金执行案件", "/资金执行案件"],
  ["/公司互转台账", "/公司互转台账"],
  ["/资金移动工作台", "/资金移动工作台"],
  ["/更正中心", "/更正中心"],
  ["/资金账户", "/资金账户"],
  ["/借款总台账", "/借款总台账"],
  ["/资金余额复核", "/资金账户"],
  ["/垫资本金归还", "/资金账户"],
  ["/资金流水", "/资金流水"],
  ["/项目经营", "/项目经营"],
  ["/项目支出", "/项目经营"],
  ["/项目花名册", "/项目经营"],
  ["/历史经营接管", "/历史经营接管"],
  ["/历史费用核实入账", "/历史费用核实入账"],
  ["/清分工作台", "/清分工作台"],
  ["/必要费用准备", "/必要费用准备"],
  ["/一般争议资金", "/一般争议资金"],
  ["/全局发票与清分分配", "/全局发票与清分分配"],
  ["/资料库", "/资料库"],
  ["/archives", "/资料库"],
  ["/审批单留存", "/审批单留存"],
  ["/委托台账", "/委托台账"],
  ["/delegations", "/委托台账"],
  ["/审计日志", "/审计日志"],
  ["/audit", "/审计日志"],
  ["/我方公司主体", "/我方公司主体"],
  ["/合作单位档案", "/合作单位档案"],
  ["/business-parties", "/合作单位档案"],
  ["/员工管理", "/员工管理"],
  ["/组织权限", "/员工管理"],
  ["/organization", "/员工管理"],
  ["/系统配置", "/系统配置"],
  ["/settings", "/系统配置"]
];

const BUSINESS_TYPE_TO_NAV_PATH: Readonly<Record<string, string>> = {
  contract: "/合同工作台",
  contract_version: "/合同工作台",
  contract_seal: "/合同工作台",
  contract_archive: "/合同工作台",
  external_contract_application: "/合同工作台",
  contract_signed_change: "/合同工作台",
  contract_work_completion: "/合同工作台",
  contract_economic_review: "/合同工作台",
  upward_contract_amount_revision: "/合同工作台",
  contract_bank_verification: "/合同工作台",
  contract_proxy_execution: "/合同工作台",
  upward_receipt_match: "/合同工作台",
  contract_tax_fact_revision: "/合同工作台",
  contract_takeover: "/历史合同接管",
  contract_takeover_batch: "/历史合同接管",
  contract_takeover_contract_facts: "/历史合同接管",
  contract_takeover_finance_facts: "/历史合同接管",
  contract_takeover_correction: "/历史合同接管",
  settlement: "/结算工作台",
  settlement_archive: "/结算工作台",
  signed_contract_settlement: "/结算工作台",
  template: "/合同模板库",
  contract_business_template: "/合同模板库",
  contract_layout_template: "/合同模板库",
  standard_clause: "/合同模板库",
  settlement_template: "/合同模板库",
  spot_procurement: "/零星采购工作台",
  spot_procurement_version: "/零星采购工作台",
  spot_procurement_payment: "/零星采购工作台",
  spot_payment: "/零星采购工作台",
  spot_procurement_receipt: "/零星采购工作台",
  receipt_review: "/零星采购工作台",
  spot_procurement_abnormal_termination: "/零星采购工作台",
  no_invoice_confirmation: "/零星采购工作台",
  invoice_exception_confirmation: "/零星采购工作台",
  actual_purchase_batch_correction: "/零星采购工作台",
  general_procurement: "/综合采购申请",
  procurement: "/综合采购申请",
  expense_claim: "/费用与报销工作台",
  offline_paid_backfill: "/费用与报销工作台",
  payment: "/付款工作台",
  payment_request: "/付款工作台",
  project_fund_plan: "/项目资金计划",
  payment_execution: "/付款工作台",
  payment_execution_correction: "/更正中心",
  temporary_contract_advance: "/待补合同暂付款",
  temporary_contract_advance_expense_conversion: "/待补合同暂付款",
  fund_account_balance_registration: "/资金账户",
  registered_principal_return: "/资金账户",
  public_cash_handover: "/资金账户",
  registered_fund_transfer: "/资金账户",
  project_cash_return: "/资金账户",
  fund_advance_receipt: "/资金账户",
  non_operating_income: "/资金账户",
  outbound_loan: "/借款总台账",
  outbound_loan_backfill: "/借款总台账",
  outbound_loan_repayment: "/借款总台账",
  outbound_loan_disbursement: "/借款总台账",
  outbound_loan_write_off: "/借款总台账",
  loan_bilateral_offset: "/借款总台账",
  fund_execution_case: "/资金执行案件",
  company_transfer: "/公司互转台账",
  company_transfer_correction: "/公司互转台账",
  fund_movement: "/资金移动工作台",
  project_expense_request: "/项目经营",
  project_financing_quota: "/项目经营",
  project_settlement_exception_quota: "/项目经营",
  operating_cost_attribution_confirmation: "/项目经营",
  project_upstream_fund_fact: "/项目经营",
  project_affiliate_contract_fact: "/项目经营",
  project_affiliate_settlement_fact: "/项目经营",
  project_affiliate_payment_fact: "/项目经营",
  project_affiliate_company_contract: "/项目经营",
  project_upstream_settlement: "/项目经营",
  project_owner_contract: "/项目经营",
  project_owner_contract_supplement: "/项目经营",
  project_construction_payment_correction: "/项目经营",
  project_close_decision_submission: "/项目经营",
  operating_takeover_batch: "/历史经营接管",
  company_history_expense_batch: "/历史费用核实入账",
  clearing_event: "/清分工作台",
  affiliate_clearing_authority: "/清分工作台",
  necessary_expense_reserve: "/必要费用准备",
  project_fund_dispute: "/一般争议资金",
  employee_registration: "/员工管理"
};

function stripPathQueryAndHash(rawPath: string | undefined): string {
  if (!rawPath) return "";
  const withoutHash = rawPath.split("#", 1)[0] ?? "";
  const withoutQuery = withoutHash.split("?", 1)[0] ?? "";
  const trimmed = withoutQuery.trim();
  if (!trimmed) return "";
  let decoded = trimmed;
  try {
    decoded = decodeURIComponent(trimmed);
  } catch {
    decoded = trimmed;
  }
  return decoded.length > 1 && decoded.endsWith("/") ? decoded.slice(0, -1) : decoded;
}

/**
 * 将工作项映射到左侧导航栏中对应的业务工作台菜单 path（来自 route-records.ts）。
 * 优先按 targetPath 精确/前缀匹配，缺失或指向审批中心时按 businessType / type 兜底。
 */
export function resolveNavigationPathForWorkItem(
  item: Pick<WorkItemReadModel, "targetPath" | "businessType" | "type">
): string | null {
  const path = stripPathQueryAndHash(item.targetPath);
  if (path) {
    for (const [prefix, navPath] of TARGET_PATH_PREFIX_TO_NAV_PATH) {
      if (path === prefix || path.startsWith(`${prefix}/`)) {
        return navPath;
      }
    }
  }
  const businessType = item.businessType?.trim();
  if (businessType && BUSINESS_TYPE_TO_NAV_PATH[businessType]) {
    return BUSINESS_TYPE_TO_NAV_PATH[businessType];
  }
  if (item.type && BUSINESS_TYPE_TO_NAV_PATH[item.type]) {
    return BUSINESS_TYPE_TO_NAV_PATH[item.type];
  }
  return null;
}

export function navigationWorkItemBadgeCounts(
  workItems: WorkItemsReadModel | null | undefined
): Record<string, number> {
  if (!workItems) {
    return {
      "/首页": 0,
      "/审批中心": 0
    };
  }

  const pendingItems = workItems.queues?.pending ?? [];
  const totalPending = normalizeCount(
    workItems.queueMeta?.pending?.total ?? pendingItems.length
  );
  const fallbackApprovalCount = normalizeCount(
    workItems.approvalCenterMeta?.pendingApprovalTotal ??
      workItems.approvalCenter?.pendingApproval?.length ??
      0
  );

  // 左侧栏仅保留两处完全互斥不重复的角标：
  // - "/审批中心": 仅统计待审批/待复核条数
  // - "/首页": 仅统计非审批类待办条数（如待付款、待填期初已付、待归档、被退回重提等）
  // 彻底清理 20+ 业务工作台菜单项的重复红点。
  const backendBadges = workItems.navBadgeCounts;
  const approvalCount =
    backendBadges && typeof backendBadges["/审批中心"] === "number"
      ? normalizeCount(backendBadges["/审批中心"])
      : fallbackApprovalCount;

  const backendOnlyCoreKeys =
    Boolean(backendBadges) &&
    Object.keys(backendBadges!).every((key) => key === "/首页" || key === "/审批中心");

  let homeNonApprovalCount: number;
  if (backendBadges && backendOnlyCoreKeys) {
    homeNonApprovalCount =
      typeof backendBadges["/首页"] === "number"
        ? normalizeCount(backendBadges["/首页"])
        : 0;
  } else if (
    !workItems.queueMeta?.pending?.truncated &&
    pendingItems.length > 0 &&
    pendingItems.some((item) => Boolean(item.actionGroup))
  ) {
    homeNonApprovalCount = pendingItems.filter(
      (item) => item.actionGroup !== "approval" && item.actionGroup !== "review"
    ).length;
  } else {
    const rawHomeTotal =
      backendBadges && typeof backendBadges["/首页"] === "number"
        ? normalizeCount(backendBadges["/首页"])
        : totalPending;
    homeNonApprovalCount = Math.max(0, rawHomeTotal - approvalCount);
  }

  return {
    "/首页": homeNonApprovalCount,
    "/审批中心": approvalCount
  };
}

function normalizeCount(value: number) {
  return Number.isSafeInteger(value) && value > 0 ? value : 0;
}
