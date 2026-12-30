import type { TransferRow } from "../../api/company-transfer.api";
import type { BusinessSummaryTone } from "../../components/business-status-summary.config";

export type CompanyTransferStatusFilter =
  | ""
  | "draft"
  | "pending"
  | "approved"
  | "in_progress"
  | "completed"
  | "returned_funds"
  | "rejected"
  | "abandoned";

export const COMPANY_TRANSFER_STATUS_OPTIONS: ReadonlyArray<{
  value: CompanyTransferStatusFilter;
  label: string;
}> = [
  { value: "", label: "全部状态" },
  { value: "draft", label: "草稿" },
  { value: "pending", label: "审批中" },
  { value: "approved", label: "已通过待转账" },
  { value: "in_progress", label: "执行中 / 在途" },
  { value: "completed", label: "已完成" },
  { value: "returned_funds", label: "款项已退回" },
  { value: "rejected", label: "已退回 / 驳回" },
  { value: "abandoned", label: "已放弃 / 撤回" }
];

export function classifyCompanyTransferStatus(
  status: string,
  statusLabel = ""
): Exclude<CompanyTransferStatusFilter, ""> {
  const code = (status ?? "").trim().toLowerCase();
  const label = (statusLabel ?? "").trim();

  if (code === "draft" || label === "草稿") return "draft";
  if (code === "approved" && /已按实结清|已结清/u.test(label)) {
    return "completed";
  }
  if (code === "returned_funds" || /款项已退回/u.test(label)) {
    return "returned_funds";
  }
  if (
    code === "abandoned" ||
    code === "withdrawn" ||
    code === "cancelled" ||
    code === "voided" ||
    /放弃|撤回|作废/u.test(label)
  ) {
    return "abandoned";
  }
  if (
    code === "rejected" ||
    code === "returned" ||
    code === "returned_for_revision" ||
    /驳回|退回/u.test(label)
  ) {
    return "rejected";
  }
  if (
    code === "completed" ||
    code === "settled" ||
    code === "paid" ||
    code === "closed" ||
    /已完成|执行完成|已结清|已付清|已全额/u.test(label)
  ) {
    return "completed";
  }
  if (
    code === "in_progress" ||
    code === "in_transit" ||
    code === "partially_paid" ||
    code === "partially_executed" ||
    /在途|部分|执行中|已出款待到账|待到账/u.test(label)
  ) {
    return "in_progress";
  }
  if (
    code === "approved" ||
    code === "approved_pending_payment" ||
    code === "approved_pending_execution" ||
    /已通过|已批准|待转账|待出款|待实付/u.test(label)
  ) {
    return "approved";
  }
  return "pending";
}

export function resolveCompanyTransferStatusTone(
  status: string,
  statusLabel = ""
): BusinessSummaryTone {
  const bucket = classifyCompanyTransferStatus(status, statusLabel);
  if (bucket === "completed") return "success";
  if (bucket === "approved" || bucket === "in_progress") return "primary";
  if (bucket === "pending" || bucket === "returned_funds") return "warning";
  if (bucket === "rejected") return "danger";
  return "default";
}

export interface CompanyTransferClientFilters {
  keyword?: string;
  status?: string;
}

export function filterCompanyTransferRows(
  rows: readonly TransferRow[],
  filters: CompanyTransferClientFilters
): TransferRow[] {
  const statusFilter = (filters.status ?? "").trim() as CompanyTransferStatusFilter;
  const terms = (filters.keyword ?? "")
    .trim()
    .toLowerCase()
    .split(/\s+/u)
    .filter(Boolean);

  return rows.filter((row) => {
    if (statusFilter) {
      const bucket = classifyCompanyTransferStatus(row.status, row.statusLabel);
      if (bucket !== statusFilter) {
        return false;
      }
    }
    if (!terms.length) return true;

    const haystack = [
      row.code,
      row.kindLabel,
      row.sourceCompany,
      row.destinationCompany,
      row.repaymentDebtorCompany,
      row.sourceScope,
      row.destinationScope,
      row.reason,
      row.accountRemark,
      row.originalReference,
      row.statusLabel,
      ...(row.currentHandlerNames ?? []),
      ...(row.approvalActions ?? []).map((action) => action.actorName),
      ...(row.registeredExecutions ?? []).map((exec) => exec.executedByName)
    ]
      .filter((part): part is string => typeof part === "string" && part.trim().length > 0)
      .join(" ")
      .toLowerCase();

    return terms.every((term) => haystack.includes(term));
  });
}
