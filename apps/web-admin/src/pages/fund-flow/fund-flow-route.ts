import type { RouteLocationRaw } from "vue-router";
import type { FundFlowRow } from "../../api/fund-flow.api";
import { isSafeInternalHref } from "../../lib/new-tab-navigation";

export function resolveFundFlowSourceLocation(row: FundFlowRow): RouteLocationRaw {
  const targetPath = typeof row.targetPath === "string" ? row.targetPath.trim() : "";
  if (targetPath && isSafeInternalHref(targetPath)) {
    return targetPath;
  }

  if (row.sourceType === "payment_execution") {
    const paymentRequestId =
      typeof row.paymentRequestId === "string" ? row.paymentRequestId.trim() : "";
    if (paymentRequestId) {
      return { path: `/付款管理/${encodeURIComponent(paymentRequestId)}` };
    }
    return row.projectId
      ? { path: "/付款管理", query: { project: row.projectId } }
      : { path: "/付款管理" };
  }

  if (row.sourceType.includes("settlement")) {
    return { path: "/结算工作台", query: { project: row.projectId } };
  }
  if (row.sourceType === "company_transfer_event") {
    return { path: "/公司互转台账", query: { projectId: row.projectId } };
  }
  if (row.sourceType === "fund_movement") {
    return { path: "/资金移动工作台", query: { project: row.projectId } };
  }
  return { path: "/项目经营", query: { project: row.projectId } };
}
