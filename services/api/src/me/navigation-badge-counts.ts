import type { WorkItem } from "./me.service";
import { workItemActionGroup } from "./work-item-action-group";
import { workItemNoticeAt } from "./work-item-notice-order";

/**
 * 左侧菜单路由前缀匹配表（顺序敏感：更具体的路径排在前面）。
 * 键值为 `apps/web-admin/src/routes/route-records.ts` 中 `adminNavigationGroups` 的精确菜单 path。
 */
const TARGET_PATH_PREFIX_TO_NAV: ReadonlyArray<readonly [prefix: string, navPath: string]> = [
  ["/费用与报销/合并登记实付", "/统一资金办理工作台"],
  ["/合同工作台/已签补录", "/合同工作台/已签补录"],
  ["/合同工作台/表外对上", "/合同工作台"],
  ["/合同工作台", "/合同工作台"],
  ["/合同管理/老项目旧欠抵扣", "/合同管理/老项目旧欠抵扣"],
  ["/合同管理", "/合同工作台"],
  ["/contracts", "/合同工作台"],
  ["/历史合同接管", "/历史合同接管"],
  ["/contract-takeovers", "/历史合同接管"],
  ["/结算工作台", "/结算工作台"],
  ["/结算管理", "/结算工作台"],
  ["/settlements", "/结算工作台"],
  ["/合同模板库", "/合同模板库"],
  ["/结算模板库", "/合同模板库"],
  ["/结算模板工作台", "/合同模板库"],
  ["/contract-templates", "/合同模板库"],
  ["/settlement-templates", "/合同模板库"],
  ["/零星采购工作台", "/零星采购工作台"],
  ["/零星采购", "/零星采购工作台"],
  ["/零星材料付款", "/零星采购工作台"],
  ["/spot-procurement", "/零星采购工作台"],
  ["/综合采购申请", "/综合采购申请"],
  ["/费用与报销工作台", "/费用与报销工作台"],
  ["/费用与报销", "/费用与报销工作台"],
  ["/线下已付补录", "/费用与报销工作台"],
  ["/资金账户", "/资金账户"],
  ["/资金余额复核", "/资金账户"],
  ["/垫资本金归还", "/资金账户"],
  ["/借款总台账", "/借款总台账"],
  ["/资金流水", "/资金流水"],
  ["/项目资金计划", "/项目资金计划"],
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
  ["/项目经营", "/项目经营"],
  ["/项目支出", "/项目经营"],
  ["/历史经营接管", "/历史经营接管"],
  ["/历史费用核实入账", "/历史费用核实入账"],
  ["/清分工作台", "/清分工作台"],
  ["/必要费用准备", "/必要费用准备"],
  ["/一般争议资金", "/一般争议资金"],
  ["/全局发票与清分分配", "/全局发票与清分分配"],
  ["/员工管理", "/员工管理"],
  ["/合作单位档案", "/合作单位档案"],
  ["/我方公司主体", "/我方公司主体"],
  ["/资料库", "/资料库"]
];

const BUSINESS_TYPE_TO_NAV: Readonly<Record<string, string>> = {
  contract_version: "/合同工作台",
  contract: "/合同工作台",
  contract_seal: "/合同工作台",
  contract_archive: "/合同工作台",
  contract_work_completion: "/合同工作台",
  external_contract_application: "/合同工作台",
  contract_signed_change: "/合同工作台",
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
  contract_business_template: "/合同模板库",
  contract_layout_template: "/合同模板库",
  standard_clause: "/合同模板库",
  settlement_template: "/合同模板库",
  template: "/合同模板库",
  spot_procurement_version: "/零星采购工作台",
  spot_procurement_payment: "/零星采购工作台",
  spot_procurement: "/零星采购工作台",
  spot_payment: "/零星采购工作台",
  actual_purchase_batch_correction: "/零星采购工作台",
  receipt_review: "/零星采购工作台",
  spot_procurement_receipt: "/零星采购工作台",
  spot_procurement_abnormal_termination: "/零星采购工作台",
  no_invoice_confirmation: "/零星采购工作台",
  invoice_exception_confirmation: "/零星采购工作台",
  general_procurement: "/综合采购申请",
  expense_claim: "/费用与报销工作台",
  offline_paid_backfill: "/费用与报销工作台",
  fund_account_balance_registration: "/资金账户",
  registered_fund_transfer: "/资金账户",
  registered_principal_return: "/资金账户",
  project_cash_return: "/资金账户",
  fund_advance_receipt: "/资金账户",
  non_operating_income: "/资金账户",
  company_pool_receipt: "/资金账户",
  contract_legacy_debt_offset: "/合同管理/老项目旧欠抵扣",
  principal_repayment_backfill: "/资金账户",
  bank_fee_registration: "/资金账户",
  public_cash_handover: "/资金账户",
  outbound_loan: "/借款总台账",
  outbound_loan_backfill: "/借款总台账",
  outbound_loan_repayment: "/借款总台账",
  outbound_loan_disbursement: "/借款总台账",
  outbound_loan_write_off: "/借款总台账",
  loan_bilateral_offset: "/借款总台账",
  project_fund_plan: "/项目资金计划",
  payment_request: "/付款工作台",
  payment_execution: "/付款工作台",
  temporary_contract_advance: "/待补合同暂付款",
  temporary_contract_advance_expense_conversion: "/待补合同暂付款",
  fund_execution_case: "/资金执行案件",
  company_transfer: "/公司互转台账",
  company_transfer_correction: "/公司互转台账",
  fund_movement: "/资金移动工作台",
  payment_execution_correction: "/更正中心",
  project_expense_request: "/项目经营",
  project_financing_quota: "/项目经营",
  project_settlement_exception_quota: "/项目经营",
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
  operating_cost_attribution_confirmation: "/项目经营",
  operating_takeover_batch: "/历史经营接管",
  company_history_expense_batch: "/历史费用核实入账",
  clearing_event: "/清分工作台",
  affiliate_clearing_authority: "/清分工作台",
  necessary_expense_reserve: "/必要费用准备",
  project_fund_dispute: "/一般争议资金",
  employee_registration: "/员工管理"
};

export function resolveSidebarRouteForWorkItem(
  item: Pick<WorkItem, "targetPath" | "businessType" | "type">
): string | null {
  const rawPath = (item.targetPath ?? "").split("?", 1)[0].trim();
  if (rawPath) {
    let decodedPath = rawPath;
    try {
      decodedPath = decodeURIComponent(rawPath);
    } catch {
      decodedPath = rawPath;
    }
    for (const [prefix, navPath] of TARGET_PATH_PREFIX_TO_NAV) {
      if (
        decodedPath === prefix ||
        decodedPath.startsWith(`${prefix}/`)
      ) {
        return navPath;
      }
    }
  }
  if (item.businessType && BUSINESS_TYPE_TO_NAV[item.businessType]) {
    return BUSINESS_TYPE_TO_NAV[item.businessType];
  }
  return null;
}

/**
 * 基于全量未截断待办计算左侧导航红点计数，仅保留两个完全互斥、不重复统计的入口：
 * - `"/审批中心"` = 待我审批 + 待我复核条数（`pendingApproval.length`）
 * - `"/首页"` = 仅非审批类待办条数（剔除 `actionGroup === "approval" || actionGroup === "review"` 后的数量）
 * 彻底清空其余 20+ 个业务工作台菜单上的重复红点，省略值为 0 的键。
 */
export function computeNavBadgeCounts(
  pending: readonly WorkItem[],
  pendingApproval: readonly WorkItem[]
): Record<string, number> {
  const counts: Record<string, number> = {};
  const nonApprovalPendingCount = pending.filter((item) => {
    const group = item.actionGroup ?? workItemActionGroup(item);
    return group !== "approval" && group !== "review";
  }).length;
  if (nonApprovalPendingCount > 0) {
    counts["/首页"] = nonApprovalPendingCount;
  }
  if (pendingApproval.length > 0) {
    counts["/审批中心"] = pendingApproval.length;
  }
  return counts;
}

const REJECTED_OR_RETURNED_PATTERN = /已驳回|已退回|退回修改|修改退回的申请|驳回意见/;

function isRejectedOrReturnedWorkItem(item: WorkItem): boolean {
  if (
    item.id.startsWith("rejected-approval:") ||
    item.id.startsWith("general-request-correction:")
  ) {
    return true;
  }
  if (
    item.businessStatus === "rejected" ||
    item.businessStatus === "returned" ||
    item.businessStatus === "returned_for_revision" ||
    item.businessStatus === "returned_to_applicant"
  ) {
    return true;
  }
  return REJECTED_OR_RETURNED_PATTERN.test(
    `${item.title} ${item.currentNode} ${item.nextAction}`
  );
}

function pendingPriorityRank(item: WorkItem): number {
  if (item.overdue === true) return 0;
  if (isRejectedOrReturnedWorkItem(item)) return 1;
  const group = item.actionGroup ?? workItemActionGroup(item);
  if (group === "approval") return 2;
  if (group === "review") return 3;
  return 4;
}

/**
 * 确定性优先级排序：
 * overdue (0) < rejected/returned (1) < approval (2) < review (3) < other (4)，
 * 同优先级内按 `workItemNoticeAt` 倒序（最新在前），最后按 `id` 字典序兜底。
 */
export function sortPendingWorkItems(items: readonly WorkItem[]): WorkItem[] {
  return [...items].sort((left, right) => {
    const rankDiff = pendingPriorityRank(left) - pendingPriorityRank(right);
    if (rankDiff !== 0) return rankDiff;
    const rightTime = right[workItemNoticeAt]?.getTime() ?? 0;
    const leftTime = left[workItemNoticeAt]?.getTime() ?? 0;
    if (rightTime !== leftTime) return rightTime - leftTime;
    return left.id.localeCompare(right.id);
  });
}
