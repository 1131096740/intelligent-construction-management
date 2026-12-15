import type { RouteLocationRaw } from "vue-router";
import type { FundFlowRow } from "../../api/fund-flow.api";
import { isSafeInternalHref } from "../../lib/new-tab-navigation";

function withProjectQuery(path: string, projectId: string, queryKey = "project"): RouteLocationRaw {
  return projectId ? { path, query: { [queryKey]: projectId } } : { path };
}

export function resolveFundFlowSourceLocation(row: FundFlowRow): RouteLocationRaw {
  const targetPath = typeof row.targetPath === "string" ? row.targetPath.trim() : "";
  if (targetPath && isSafeInternalHref(targetPath)) {
    return targetPath;
  }

  const sourceType = (row.sourceType ?? "").trim();

  if (
    sourceType === "payment_execution" ||
    sourceType === "payment_refund" ||
    sourceType === "payment_correction"
  ) {
    const paymentRequestId =
      typeof row.paymentRequestId === "string" ? row.paymentRequestId.trim() : "";
    if (paymentRequestId) {
      return { path: `/付款管理/${encodeURIComponent(paymentRequestId)}` };
    }
    return withProjectQuery("/付款管理", row.projectId);
  }

  // 业主结算/业主收款/施工企业收付款归属项目经营，绝不误跳下游分包结算工作台
  if (
    sourceType.startsWith("owner_") ||
    sourceType.startsWith("construction_enterprise") ||
    sourceType.startsWith("upward_")
  ) {
    return withProjectQuery("/项目经营", row.projectId);
  }

  if (sourceType.includes("settlement")) {
    return withProjectQuery("/结算工作台", row.projectId);
  }

  if (
    sourceType.startsWith("expense_claim") ||
    sourceType.startsWith("employee_loan") ||
    sourceType.startsWith("incidental_expense")
  ) {
    return withProjectQuery("/费用与报销工作台", row.projectId);
  }

  if (sourceType.startsWith("spot_procurement")) {
    return withProjectQuery("/零星材料付款工作台", row.projectId);
  }

  if (sourceType.startsWith("temporary_contract_advance")) {
    return withProjectQuery("/待补合同暂付款", row.projectId);
  }

  if (sourceType.startsWith("company_transfer")) {
    return withProjectQuery("/公司互转台账", row.projectId, "projectId");
  }

  if (sourceType.startsWith("fund_movement")) {
    return withProjectQuery("/资金移动工作台", row.projectId);
  }

  if (sourceType.startsWith("fund_execution")) {
    return { path: "/资金执行案件" };
  }

  if (
    sourceType.startsWith("principal_return") ||
    sourceType.startsWith("fund_account") ||
    sourceType.startsWith("advance_receipt") ||
    sourceType.startsWith("cash_return") ||
    sourceType.startsWith("non_operating_income")
  ) {
    return { path: "/资金账户" };
  }

  return withProjectQuery("/项目经营", row.projectId);
}
