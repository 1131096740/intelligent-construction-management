import {
  hasNavigationEntryAccess,
  type NavigationEntryKey,
  type RoleKey
} from "@jiangkong/shared-domain";
import type { ApprovalProgress } from "../../api/approval-progress.api";
import type { JgLedgerColumnDefinition } from "../../app/use-table-preferences";
import { splitBeijingDateTime } from "../../lib/date-display";
import {
  approvalProgressToApprovalCenterRow,
  type ApprovalCenterRow
} from "./approval-center-view";

export type ApprovalArchiveTabKey = "approved" | "rejected_or_withdrawn";
export type ApprovalArchiveApprovedScope = "pdf_forms" | "all_ended";

export interface ApprovalArchiveEndedRow extends ApprovalCenterRow {
  outcomeComment: string;
  outcomeActorName: string;
  endedAtText: string;
  endedDateKey: string;
}

export interface ApprovalArchiveEndedFilters {
  keyword: string;
  docType: string;
  projectId: string;
  applicant: string;
  dateFrom: string;
  dateTo: string;
}

export interface StandardApprovalDocTypeOption {
  label: string;
  value: string;
  access: NavigationEntryKey;
}

export const STANDARD_APPROVAL_DOC_TYPES: readonly StandardApprovalDocTypeOption[] = [
  { label: "合同审批单", value: "contract_version", access: "ledger_contract" },
  { label: "履约确认审批单", value: "contract_work_completion", access: "ledger_contract" },
  { label: "新签表外/对上合同审批单", value: "external_contract_application", access: "ledger_contract" },
  { label: "用章审批单", value: "contract_seal", access: "ledger_contract" },
  { label: "结算单", value: "settlement", access: "ledger_settlement" },
  { label: "结算例外额度审批单", value: "project_settlement_exception_quota", access: "ledger_settlement" },
  { label: "项目付款审批表", value: "payment_request", access: "ledger_payment" },
  { label: "项目资金计划审批单", value: "project_fund_plan", access: "project_fund_plan" },
  { label: "待补合同暂付款审批单", value: "temporary_contract_advance", access: "temporary_contract_advance" },
  { label: "暂付款转无合同费用审批单", value: "temporary_contract_advance_expense_conversion", access: "temporary_contract_advance" },
  { label: "费用申请审批单", value: "expense_claim", access: "expense_claim_workbench" },
  { label: "综合采购申请单", value: "general_procurement", access: "general_procurement_request" },
  { label: "项目零星材料采购申请单", value: "spot_procurement_version", access: "spot_procurement_workbench" },
  { label: "项目零星材料付款审批单", value: "spot_procurement_payment", access: "spot_procurement_workbench" },
  { label: "零星材料到货审批单", value: "spot_procurement_receipt", access: "spot_procurement_workbench" },
  { label: "公司互转审批单", value: "company_transfer", access: "company_transfer_ledger" },
  { label: "对外出借审批单", value: "outbound_loan", access: "loan_ledger" },
  { label: "对外出借坏账核销审批单", value: "outbound_loan_write_off", access: "loan_ledger" },
  { label: "垫资本金归还审批单", value: "registered_principal_return", access: "loan_ledger" },
  { label: "资金账户余额复核单", value: "fund_account_balance_registration", access: "fund_account" },
  { label: "履约范围复核单", value: "contract_economic_review", access: "ledger_contract" },
  { label: "银行流水核验单", value: "contract_bank_verification", access: "ledger_contract" },
  { label: "代付及往来确认单", value: "contract_proxy_execution", access: "ledger_payment" },
  { label: "对上合同金额修订单", value: "upward_contract_amount_revision", access: "ledger_contract" },
  { label: "对上到账核销单", value: "upward_receipt_match", access: "ledger_contract" },
  { label: "历史承接更正审批单", value: "contract_takeover_correction", access: "historical_contract_takeover" },
  { label: "历史我方主体更正审批单", value: "contract_company_correction", access: "historical_contract_takeover" },
  { label: "历史税务事实审批单", value: "contract_tax_fact_revision", access: "ledger_contract" },
  { label: "历史合同导入批次验收单", value: "contract_takeover_batch", access: "historical_contract_takeover" },
  { label: "无票确认审批单", value: "no_invoice_confirmation", access: "ledger_payment" },
  { label: "发票例外审批单", value: "invoice_exception_confirmation", access: "ledger_payment" },
  { label: "员工入职审批单", value: "employee_registration", access: "employee_management" }
] as const;

export const APPROVAL_ARCHIVE_ENDED_COLUMNS: readonly JgLedgerColumnDefinition<ApprovalArchiveEndedRow>[] = [
  { key: "subject", label: "审批事项", required: true, defaultWidth: 260, minWidth: 196, cellRole: "summary" },
  { key: "project", label: "项目 / 归属", defaultWidth: 210, minWidth: 156, cellRole: "full-name" },
  { key: "document", label: "单据类型与单号", defaultWidth: 204, minWidth: 164, cellRole: "code" },
  { key: "people", label: "经办人 / 提交人", defaultWidth: 152, minWidth: 120, cellRole: "short" },
  { key: "amount", label: "金额", defaultWidth: 140, minWidth: 120, cellRole: "money", align: "right", sortable: true },
  { key: "result", label: "审批结果与说明", defaultWidth: 256, minWidth: 188, cellRole: "summary" },
  { key: "endedAt", label: "办结时间", defaultWidth: 172, minWidth: 148, cellRole: "time", sortable: true },
  { key: "operation", label: "操作", required: true, fixed: "right", defaultWidth: 164, minWidth: 152, cellRole: "actions", align: "right", resizable: false }
];

export function buildVisibleApprovalDocTypeOptions(
  roleKeys: readonly RoleKey[] | undefined,
  globalRoleKeys: readonly RoleKey[] = [],
  seenDocTypes: ReadonlyArray<{ label: string; value: string }> = []
): Array<{ label: string; value: string }> {
  const map = new Map<string, string>();
  for (const item of STANDARD_APPROVAL_DOC_TYPES) {
    if (hasNavigationEntryAccess(item.access, roleKeys, globalRoleKeys)) {
      map.set(item.value, item.label);
    }
  }
  for (const item of seenDocTypes) {
    if (!map.has(item.value)) {
      map.set(item.value, item.label);
    }
  }
  return [...map.entries()].map(([value, label]) => ({ label, value }));
}

function isRejectionOrWithdrawHistoryAction(rawAction: string): boolean {
  const normalized = rawAction.trim().toLowerCase();
  return (
    normalized === "reject" ||
    normalized === "rejected" ||
    normalized === "return_to_applicant" ||
    normalized === "returned" ||
    normalized === "return" ||
    normalized === "withdraw" ||
    normalized === "withdrawn" ||
    rawAction.includes("驳回") ||
    rawAction.includes("退回") ||
    rawAction.includes("撤回")
  );
}

export function extractEndedRecordComment(item: ApprovalProgress): {
  comment: string;
  actorName: string;
} {
  const roundComment = item.rejection?.comment?.trim();
  if (roundComment) {
    return {
      comment: roundComment,
      actorName: item.rejection?.actor?.name?.trim() ?? ""
    };
  }
  for (let idx = (item.nodes?.length ?? 0) - 1; idx >= 0; idx -= 1) {
    const nodeRej = item.nodes[idx]?.rejection;
    const nodeComment = nodeRej?.comment?.trim();
    if (nodeComment) {
      return {
        comment: nodeComment,
        actorName: nodeRej?.actor?.name?.trim() ?? ""
      };
    }
  }
  for (let idx = (item.history?.length ?? 0) - 1; idx >= 0; idx -= 1) {
    const entry = item.history[idx];
    if (!entry || !isRejectionOrWithdrawHistoryAction(entry.action)) continue;
    const comment = entry.comment?.trim();
    if (comment) {
      return {
        comment,
        actorName: entry.actor?.name?.trim() ?? ""
      };
    }
  }
  return { comment: "", actorName: "" };
}

export function approvalProgressToArchiveRow(item: ApprovalProgress): ApprovalArchiveEndedRow {
  const base = approvalProgressToApprovalCenterRow(item);
  const { comment, actorName } = extractEndedRecordComment(item);
  const endedIso = item.rejection?.actedAt || item.updatedAt || item.createdAt;
  const dateParts = endedIso ? splitBeijingDateTime(endedIso) : null;
  return {
    ...base,
    outcomeComment: comment,
    outcomeActorName: actorName,
    endedAtText: base.updatedAtText !== "—" ? base.updatedAtText : base.submittedAtText,
    endedDateKey: dateParts?.date ?? ""
  };
}

export function filterApprovalArchiveEndedRows(
  rows: readonly ApprovalArchiveEndedRow[],
  filters: ApprovalArchiveEndedFilters
): ApprovalArchiveEndedRow[] {
  const keyword = filters.keyword.trim().toLowerCase();
  const docType = filters.docType.trim();
  const projectId = filters.projectId.trim();
  const applicant = filters.applicant.trim();
  const dateFrom = filters.dateFrom.trim();
  const dateTo = filters.dateTo.trim();

  return rows.filter((row) => {
    if (docType && row.businessType !== docType && row.businessTypeLabel !== docType) {
      return false;
    }
    if (projectId && row.projectId !== projectId) {
      return false;
    }
    if (
      applicant &&
      row.applicantName !== applicant &&
      row.handlerName !== applicant &&
      row.purchaserName !== applicant
    ) {
      return false;
    }
    if (dateFrom && (!row.endedDateKey || row.endedDateKey < dateFrom)) {
      return false;
    }
    if (dateTo && (!row.endedDateKey || row.endedDateKey > dateTo)) {
      return false;
    }
    if (!keyword) return true;
    return [
      row.summary,
      row.title,
      row.businessCode,
      row.businessTypeLabel,
      row.projectName,
      row.scopeDisplayText,
      row.payerName,
      row.payeeName,
      row.handlerName,
      row.applicantName,
      row.outcomeComment,
      row.outcomeActorName,
      row.statusLabel
    ].some((field) => (field ?? "").toLowerCase().includes(keyword));
  });
}
