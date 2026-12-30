import { FUND_ACCOUNT_READ_ROLE_KEYS, type RoleKey } from "@jiangkong/shared-domain";
import type {
  LoanLedgerCompanyTransferItem,
  LoanLedgerSummaryResponse,
  OutboundLoanBorrowerKind,
  OutboundLoanEntryMode,
  OutboundLoanFundingChannel,
  OutboundLoanStatus
} from "../../api/outbound-loan.api";
import type { JgLedgerCardTab } from "../../components/jg-ledger-card.config";
import { sanitizeLedgerDisplayText } from "../../lib/ledger-plain-text";

export type LoanLedgerTabKey = "outbound" | "employee" | "inbound" | "company_transfers";

export const LOAN_LEDGER_VALID_TABS: readonly LoanLedgerTabKey[] = [
  "outbound",
  "employee",
  "inbound",
  "company_transfers"
];

export const LOAN_LEDGER_TAB_LABELS: Readonly<Record<LoanLedgerTabKey, string>> = {
  outbound: "别人欠我们（对外出借）",
  employee: "员工欠我们（暂支备用金）",
  inbound: "我们欠别人（外部垫资借入）",
  company_transfers: "公司内部互转借款"
};

export interface LoanLedgerActionPermissions {
  canCreateApprovalLoan: boolean;
  canCreateBackfillLoan: boolean;
  canCreateRepayment: boolean;
  canCreateBilateralOffset: boolean;
  canCreateInboundAdvance: boolean;
  canCreatePrincipalBackfill: boolean;
  canOpenFundAccounts: boolean;
  isReadOnly: boolean;
}

const APPROVAL_LOAN_WRITE_ROLES: ReadonlySet<RoleKey> = new Set<RoleKey>([
  "comprehensive_director",
  "comprehensive_staff",
  "finance_director",
  "finance_staff"
]);

const FUND_WRITE_ROLES: ReadonlySet<RoleKey> = new Set<RoleKey>([
  "comprehensive_director",
  "finance_director",
  "finance_staff"
]);

const BILATERAL_OFFSET_WRITE_ROLES: ReadonlySet<RoleKey> = new Set<RoleKey>([
  "finance_director",
  "finance_staff"
]);

const FUND_ACCOUNT_READ_ROLES: ReadonlySet<RoleKey> = new Set<RoleKey>(
  FUND_ACCOUNT_READ_ROLE_KEYS
);

export function normalizeLoanLedgerTab(raw: unknown): LoanLedgerTabKey {
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (
      trimmed === "outbound" ||
      trimmed === "employee" ||
      trimmed === "inbound" ||
      trimmed === "company_transfers"
    ) {
      return trimmed;
    }
  }
  return "outbound";
}

/**
 * 严格按 D11 与各写接口后端权限计算借款总台账写按钮显隐：
 * - 财务会计（`finance_accountant`）与高管（`chairman`、`general_manager`、`deputy_general_manager`）全量只读；
 * - `comprehensive_director` 可发起对外出借/补录/收款/垫资/还本补录，但不可发起同人双向显式互抵（仅财务主管/出纳）；
 * - `finance_director` / `finance_staff` 具备对外出借、补录、收款、双向互抵与垫资写入口。
 */
export function resolveLoanLedgerActionPermissions(
  roleKeys: readonly RoleKey[] | undefined
): LoanLedgerActionPermissions {
  const roles = roleKeys ?? [];
  const hasAny = (allowed: ReadonlySet<RoleKey>) => roles.some((role) => allowed.has(role));

  const canCreateApprovalLoan = hasAny(APPROVAL_LOAN_WRITE_ROLES);
  const canCreateBackfillLoan = hasAny(FUND_WRITE_ROLES);
  const canCreateRepayment = hasAny(FUND_WRITE_ROLES);
  const canCreateBilateralOffset = hasAny(BILATERAL_OFFSET_WRITE_ROLES);
  const canCreateInboundAdvance = hasAny(FUND_WRITE_ROLES);
  const canCreatePrincipalBackfill = hasAny(FUND_WRITE_ROLES);
  const canOpenFundAccounts = hasAny(FUND_ACCOUNT_READ_ROLES);

  const isReadOnly =
    !canCreateApprovalLoan &&
    !canCreateBackfillLoan &&
    !canCreateRepayment &&
    !canCreateBilateralOffset &&
    !canCreateInboundAdvance &&
    !canCreatePrincipalBackfill;

  return {
    canCreateApprovalLoan,
    canCreateBackfillLoan,
    canCreateRepayment,
    canCreateBilateralOffset,
    canCreateInboundAdvance,
    canCreatePrincipalBackfill,
    canOpenFundAccounts,
    isReadOnly
  };
}

/**
 * 解析金额字符串为万分之一元（1e-4）BigInt，避免浮点精度误差。
 */
export function parseYuanTenThousandths(value: string | null | undefined): bigint | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim().replace(/,/gu, "");
  if (!trimmed) return null;
  const match = /^([+-]?)(\d+)(?:\.(\d+))?$/u.exec(trimmed);
  if (!match) return null;
  const sign = match[1] === "-" ? -1n : 1n;
  const intPart = BigInt(match[2]!);
  const fracRaw = (match[3] ?? "").slice(0, 4).padEnd(4, "0");
  return sign * (intPart * 10000n + BigInt(fracRaw));
}

export function isPositiveYuan(value: string | null | undefined): boolean {
  const units = parseYuanTenThousandths(value);
  return units !== null && units > 0n;
}

export function sumLoanLedgerYuan(values: readonly (string | null | undefined)[]): string {
  let total = 0n;
  for (const value of values) {
    const units = parseYuanTenThousandths(value);
    if (units !== null) total += units;
  }
  const negative = total < 0n;
  const abs = negative ? -total : total;
  const intPart = (abs / 10000n).toString();
  const fracPart = (abs % 10000n).toString().padStart(4, "0");
  return `${negative ? "-" : ""}${intPart}.${fracPart}`;
}

export function subtractNonNegativeLoanLedgerYuan(
  minuend: string | null | undefined,
  subtrahend: string | null | undefined
): string {
  const left = parseYuanTenThousandths(minuend) ?? 0n;
  const right = parseYuanTenThousandths(subtrahend) ?? 0n;
  const diff = left > right ? left - right : 0n;
  const intPart = (diff / 10000n).toString();
  const fracPart = (diff % 10000n).toString().padStart(4, "0");
  return `${intPart}.${fracPart}`;
}

export function formatLoanLedgerYuan(
  value: string | null | undefined,
  options?: { signed?: boolean; fallback?: string }
): string {
  const units = parseYuanTenThousandths(value);
  if (units === null) return options?.fallback ?? "—";
  const negative = units < 0n;
  const abs = negative ? -units : units;
  const intPart = (abs / 10000n).toString().replace(/\B(?=(\d{3})+(?!\d))/gu, ",");
  const frac4 = (abs % 10000n).toString().padStart(4, "0");
  const hasSubFen = frac4.slice(2) !== "00";
  const frac = hasSubFen ? frac4 : frac4.slice(0, 2);
  const sign = negative ? "-" : options?.signed && units > 0n ? "+" : "";
  return `${sign}¥${intPart}.${frac}`;
}

export function borrowerKindLabel(kind: OutboundLoanBorrowerKind | string): string {
  switch (kind) {
    case "construction_enterprise":
      return "施工企业";
    case "person":
      return "个人/员工";
    case "other":
      return "外部单位";
    default:
      return sanitizeLedgerDisplayText(kind, "其他对象");
  }
}

export function contributorKindLabel(kind: string): string {
  switch (kind) {
    case "company":
      return "关联公司";
    case "construction_enterprise":
      return "施工企业";
    case "person":
      return "个人";
    case "other":
      return "外部单位";
    default:
      return sanitizeLedgerDisplayText(kind, "其他出资方");
  }
}

export function fundingChannelLabel(channel: OutboundLoanFundingChannel | string | null): string {
  switch (channel) {
    case "company":
      return "公司对公户";
    case "public_cash":
      return "公共现金";
    case "external_channel":
      return "历史外部渠道";
    default:
      return sanitizeLedgerDisplayText(channel, "—");
  }
}

export function outboundEntryModeLabel(mode: OutboundLoanEntryMode | string): string {
  return mode === "backfill" ? "补录已出借" : "审批放款";
}

export function outboundStatusTagTheme(
  status: OutboundLoanStatus | string
): "default" | "primary" | "success" | "warning" | "danger" {
  switch (status) {
    case "disbursed":
    case "confirmed":
      return "success";
    case "draft":
      return "primary";
    case "approval_pending":
    case "pending_review":
    case "approved_pending_disbursement":
    case "partially_disbursed":
      return "warning";
    case "rejected":
    case "returned":
    case "reversed":
      return "danger";
    default:
      return "default";
  }
}

export function companyTransferStatusTagTheme(
  status: string
): "default" | "primary" | "success" | "warning" | "danger" {
  switch (status) {
    case "approved":
      return "success";
    case "draft":
      return "primary";
    case "submitted":
      return "warning";
    case "rejected":
      return "danger";
    default:
      return "default";
  }
}

export function buildLoanLedgerTabs(summary: LoanLedgerSummaryResponse | null): JgLedgerCardTab[] {
  return [
    {
      value: "outbound",
      label: LOAN_LEDGER_TAB_LABELS.outbound,
      count: summary ? summary.outboundOutstandingBorrowerCount : undefined
    },
    {
      value: "employee",
      label: LOAN_LEDGER_TAB_LABELS.employee,
      count: summary ? summary.employeeLoanOutstandingCount : undefined
    },
    {
      value: "inbound",
      label: LOAN_LEDGER_TAB_LABELS.inbound,
      count: summary ? summary.inboundOutstandingContributorCount : undefined
    },
    {
      value: "company_transfers",
      label: LOAN_LEDGER_TAB_LABELS.company_transfers,
      count: summary
        ? summary.companyInternalTransferLoanSummary.outstandingLoanCount +
          (summary.internalCompanyAdvanceSummary?.outstandingContributorCount ?? 0)
        : undefined
    }
  ];
}

export function buildBilateralOffsetCreateRoute(counterpartyKey?: string | null): string {
  const key = counterpartyKey?.trim();
  if (!key) return "/借款总台账/双向互抵/新建";
  return `/借款总台账/双向互抵/新建?counterpartyKey=${encodeURIComponent(key)}`;
}

export function buildRepaymentCreateRoute(counterpartyKey?: string | null): string {
  const key = counterpartyKey?.trim();
  if (!key) return "/借款总台账/收回本金/新建";
  return `/借款总台账/收回本金/新建?counterpartyKey=${encodeURIComponent(key)}`;
}

export function resolveCompanyTransferDetailRoute(
  item: Pick<LoanLedgerCompanyTransferItem, "id" | "detailRoute">
): string {
  if (item.detailRoute?.trim()) return item.detailRoute.trim();
  return `/公司互转台账?recordId=${encodeURIComponent(item.id)}`;
}
