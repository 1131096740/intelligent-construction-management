import type { RoleKey } from "@jiangkong/shared-domain";
import type { RouteLocationRaw, Router } from "vue-router";
import type {
  CompanySubledgerSummaryRow,
  InterCompanyMatrixRow,
  InterCompanyNetPairRow,
  ProjectsOverviewModeFilter
} from "../../api/finance-reports.api";

export type FinanceReportTabKey = "counterparties" | "projects" | "companies" | "overhead";

export interface FinanceReportTabOption {
  value: FinanceReportTabKey;
  label: string;
  shortLabel: string;
  description: string;
}

export const FINANCE_REPORT_TAB_OPTIONS: readonly FinanceReportTabOption[] = [
  {
    value: "counterparties",
    label: "供应商全局对账总账",
    shortLabel: "供应商对账",
    description: "按往来单位跨项目汇总签约、结算、实付、老项目旧欠抵扣、零星与借贷往来"
  },
  {
    value: "projects",
    label: "多项目经营与现金流对比",
    shortLabel: "多项目对比",
    description: "一屏横排对比全部项目的收入、成本、毛利率、施工企业留存与内部银行净头寸"
  },
  {
    value: "companies",
    label: "各公司分账与法人往来",
    shortLabel: "各公司分账",
    description: "核对各我方公司独立分账经营与法人间互转、跨公司代付及抵扣净欠款"
  },
  {
    value: "overhead",
    label: "公司日常费用与财务费用",
    shortLabel: "日常费用",
    description: "汇总非项目公司级日常报销、综合采购、银行手续费、回流费用与营业外收支"
  }
];

const VALID_TABS = new Set<FinanceReportTabKey>([
  "counterparties",
  "projects",
  "companies",
  "overhead"
]);

export function normalizeFinanceReportTab(raw: unknown): FinanceReportTabKey {
  if (typeof raw === "string") {
    const trimmed = raw.trim() as FinanceReportTabKey;
    if (VALID_TABS.has(trimmed)) {
      return trimmed;
    }
  }
  return "counterparties";
}

export const PROJECT_MODE_FILTER_OPTIONS: ReadonlyArray<{
  label: string;
  value: ProjectsOverviewModeFilter;
}> = [
  { label: "全部工程模式", value: "all" },
  { label: "施工企业合作模式", value: "external_construction_enterprise" },
  { label: "我方自营总包模式", value: "self_operated_general_contractor" }
];

export const OVERHEAD_MONTH_OPTIONS: ReadonlyArray<{
  label: string;
  value: number | "";
}> = [
  { label: "全年合计", value: "" },
  ...Array.from({ length: 12 }, (_, idx) => ({
    label: `${idx + 1} 月`,
    value: idx + 1
  }))
];

export function buildOverheadYearOptions(baseYear = new Date().getFullYear()): Array<{
  label: string;
  value: number;
}> {
  const years: Array<{ label: string; value: number }> = [];
  for (let year = baseYear + 1; year >= baseYear - 5; year -= 1) {
    years.push({ label: `${year} 年`, value: year });
  }
  return years;
}

export function parseReportAmountNumber(raw: string | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  const cleaned = raw.trim().replace(/[¥￥,\s]/gu, "");
  if (!cleaned) return null;
  const numeric = Number(cleaned);
  return Number.isFinite(numeric) ? numeric : null;
}

export function formatReportYuan(
  raw: string | null | undefined,
  options?: { signed?: boolean; emptyText?: string }
): string {
  const emptyText = options?.emptyText ?? "—";
  if (raw === null || raw === undefined || raw.trim() === "") {
    return emptyText;
  }
  const numeric = parseReportAmountNumber(raw);
  if (numeric === null) {
    return raw;
  }
  const absFormatted = Math.abs(numeric).toLocaleString("zh-CN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
  if (numeric < 0) {
    return `-¥${absFormatted}`;
  }
  if (numeric > 0 && options?.signed) {
    return `+¥${absFormatted}`;
  }
  return `¥${absFormatted}`;
}

export function reportAmountToneClass(
  raw: string | null | undefined,
  options?: { invert?: boolean }
): "fr-amount--positive" | "fr-amount--negative" | "fr-amount--neutral" {
  const numeric = parseReportAmountNumber(raw);
  if (numeric === null || numeric === 0) {
    return "fr-amount--neutral";
  }
  const positive = options?.invert ? numeric < 0 : numeric > 0;
  return positive ? "fr-amount--positive" : "fr-amount--negative";
}

export function internalBankPositionTag(raw: string | null | undefined): {
  label: string;
  theme: "success" | "danger" | "default";
} {
  const numeric = parseReportAmountNumber(raw);
  if (numeric === null || numeric === 0) {
    return { label: "资金持平", theme: "default" };
  }
  if (numeric > 0) {
    return { label: "存池结余", theme: "success" };
  }
  return { label: "占用资金池", theme: "danger" };
}

export function isNonZeroYuan(raw: string | null | undefined): boolean {
  const numeric = parseReportAmountNumber(raw);
  return numeric !== null && Math.abs(numeric) >= 0.005;
}

export interface CompanyMatrixGridRow {
  debtorCompanyId: string;
  debtorCompanyName: string;
  cells: Record<string, InterCompanyMatrixRow | null>;
}

export function buildCompanyMatrixGridRows(
  companies: readonly CompanySubledgerSummaryRow[],
  matrix: readonly InterCompanyMatrixRow[]
): CompanyMatrixGridRow[] {
  const lookup = new Map<string, InterCompanyMatrixRow>();
  for (const row of matrix) {
    lookup.set(`${row.debtorCompanyId}::${row.creditorCompanyId}`, row);
  }
  return companies.map((debtor) => {
    const cells: Record<string, InterCompanyMatrixRow | null> = {};
    for (const creditor of companies) {
      if (debtor.companyId === creditor.companyId) {
        cells[creditor.companyId] = null;
      } else {
        cells[creditor.companyId] =
          lookup.get(`${debtor.companyId}::${creditor.companyId}`) ?? null;
      }
    }
    return {
      debtorCompanyId: debtor.companyId,
      debtorCompanyName: debtor.companyName,
      cells
    };
  });
}

export function formatNetPairHeadline(pair: InterCompanyNetPairRow): string {
  if (
    pair.netDebtorCompanyName &&
    pair.netCreditorCompanyName &&
    isNonZeroYuan(pair.netAmountYuan)
  ) {
    return `${pair.netDebtorCompanyName} 净欠 ${pair.netCreditorCompanyName} ${formatReportYuan(pair.netAmountYuan)}`;
  }
  return `${pair.companyAName} 与 ${pair.companyBName} 往来已结清`;
}

export function findPairDirectedBreakdown(
  pair: InterCompanyNetPairRow,
  matrix: readonly InterCompanyMatrixRow[]
): {
  aToB: InterCompanyMatrixRow | null;
  bToA: InterCompanyMatrixRow | null;
} {
  const aToB =
    matrix.find(
      (row) =>
        row.debtorCompanyId === pair.companyAId && row.creditorCompanyId === pair.companyBId
    ) ?? null;
  const bToA =
    matrix.find(
      (row) =>
        row.debtorCompanyId === pair.companyBId && row.creditorCompanyId === pair.companyAId
    ) ?? null;
  return { aToB, bToA };
}

export function buildOverheadPeriodDateRange(
  year: number,
  month: number | ""
): { dateFrom: string; dateTo: string } {
  if (month === "") {
    return {
      dateFrom: `${year}-01-01`,
      dateTo: `${year}-12-31`
    };
  }
  const mm = String(month).padStart(2, "0");
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return {
    dateFrom: `${year}-${mm}-01`,
    dateTo: `${year}-${mm}-${String(lastDay).padStart(2, "0")}`
  };
}

export function buildReportDrilldownQuery(
  params: Record<string, string | number | undefined | null>
): Record<string, string> {
  const query: Record<string, string> = {};
  for (const [key, rawValue] of Object.entries(params)) {
    if (key === "project") continue;
    if (rawValue === undefined || rawValue === null) continue;
    const text = String(rawValue).trim();
    if (text) {
      query[key] = text;
    }
  }
  return query;
}

export function sumReportYuanStrings(values: ReadonlyArray<string | null | undefined>): string {
  const parsed: Array<{ negative: boolean; whole: string; frac: string }> = [];
  let maxScale = 2;
  for (const raw of values) {
    if (!raw) continue;
    const cleaned = raw.trim().replace(/[¥￥,\s]/gu, "");
    const match = /^([+-]?)(\d+)(?:\.(\d+))?$/u.exec(cleaned);
    if (!match) continue;
    const [, sign, whole, frac = ""] = match;
    parsed.push({ negative: sign === "-", whole, frac });
    if (frac.length > maxScale) {
      maxScale = frac.length;
    }
  }
  let totalScaled = 0n;
  for (const item of parsed) {
    const scaleFactor = 10n ** BigInt(maxScale);
    const fracScaled = BigInt((item.frac || "").padEnd(maxScale, "0"));
    const magnitude = BigInt(item.whole) * scaleFactor + fracScaled;
    totalScaled += item.negative ? -magnitude : magnitude;
  }
  const negative = totalScaled < 0n;
  const absDigits = (negative ? -totalScaled : totalScaled).toString().padStart(maxScale + 1, "0");
  const whole = absDigits.slice(0, -maxScale);
  const fracRaw = absDigits.slice(-maxScale);
  const fracTrimmed = fracRaw.replace(/0+$/u, "");
  const frac = fracTrimmed.length >= 2 ? fracTrimmed : fracRaw.slice(0, 2).padEnd(2, "0");
  return `${negative ? "-" : ""}${whole}.${frac}`;
}

export interface VerifiedBalanceAggregate {
  verifiedCount: number;
  pendingCount: number;
  totalCount: number;
  totalYuan: string | null;
  displayValue: string;
  statusNote: string | null;
}

export function summarizeRegisteredBalances(
  values: ReadonlyArray<string | null | undefined>
): VerifiedBalanceAggregate {
  const verified: string[] = [];
  let pendingCount = 0;
  for (const raw of values) {
    if (parseReportAmountNumber(raw) === null) {
      pendingCount += 1;
    } else {
      verified.push(raw as string);
    }
  }
  const totalCount = values.length;
  const verifiedCount = verified.length;
  if (totalCount > 0 && verifiedCount === 0) {
    return {
      verifiedCount: 0,
      pendingCount,
      totalCount,
      totalYuan: null,
      displayValue: "待核对",
      statusNote: `共 ${pendingCount} 项待核对`
    };
  }
  const totalYuan = sumReportYuanStrings(verified);
  if (pendingCount > 0) {
    return {
      verifiedCount,
      pendingCount,
      totalCount,
      totalYuan,
      displayValue: formatReportYuan(totalYuan),
      statusNote: `部分已核对（含 ${pendingCount} 项待核对）`
    };
  }
  return {
    verifiedCount,
    pendingCount: 0,
    totalCount,
    totalYuan,
    displayValue: formatReportYuan(totalYuan),
    statusNote: null
  };
}

export function subtractReportYuanStrings(
  left: string | null | undefined,
  right: string | null | undefined
): string {
  const negatedRight =
    right && right.trim()
      ? right.trim().startsWith("-")
        ? right.trim().slice(1)
        : `-${right.trim()}`
      : "0.00";
  return sumReportYuanStrings([left, negatedRight]);
}

export function resolveCounterpartyPayableAndRetention(row: {
  settledYuan?: string | null;
  payableYuan?: string | null;
  retentionWithheldYuan?: string | null;
}): { payableYuan: string; retentionWithheldYuan: string } {
  const settled = row.settledYuan ?? "0.00";
  if (row.payableYuan !== undefined && row.payableYuan !== null) {
    const retention =
      row.retentionWithheldYuan !== undefined && row.retentionWithheldYuan !== null
        ? row.retentionWithheldYuan
        : subtractReportYuanStrings(settled, row.payableYuan);
    return { payableYuan: row.payableYuan, retentionWithheldYuan: retention };
  }
  const retention =
    row.retentionWithheldYuan !== undefined && row.retentionWithheldYuan !== null
      ? row.retentionWithheldYuan
      : "0.00";
  const payable = subtractReportYuanStrings(settled, retention);
  return { payableYuan: payable, retentionWithheldYuan: retention };
}

export function canAccessReportRoute(
  router: Pick<Router, "resolve">,
  userRoles: { roleKeys?: readonly RoleKey[]; globalRoleKeys?: readonly RoleKey[] } | null | undefined,
  to: RouteLocationRaw
): boolean {
  const resolved = router.resolve(to);
  if (!resolved.matched.length) return false;
  const globalRoles = new Set<RoleKey>(userRoles?.globalRoleKeys ?? []);
  const allRoles = new Set<RoleKey>([...(userRoles?.roleKeys ?? []), ...globalRoles]);
  for (const record of resolved.matched) {
    const meta = record.meta as
      | {
          accessMode?: string;
          requiredGlobalRoleKeys?: readonly RoleKey[];
          requiredRoleKeys?: readonly RoleKey[];
        }
      | undefined;
    if (!meta || meta.accessMode !== "role_scoped") continue;
    if (Array.isArray(meta.requiredGlobalRoleKeys) && meta.requiredGlobalRoleKeys.length > 0) {
      if (!meta.requiredGlobalRoleKeys.some((role) => globalRoles.has(role))) {
        return false;
      }
    }
    if (Array.isArray(meta.requiredRoleKeys) && meta.requiredRoleKeys.length > 0) {
      if (!meta.requiredRoleKeys.some((role) => allRoles.has(role))) {
        return false;
      }
    }
  }
  return true;
}

export function resolveReportDrilldownTarget(options: {
  router: Pick<Router, "resolve">;
  userRoles: { roleKeys?: readonly RoleKey[]; globalRoleKeys?: readonly RoleKey[] } | null | undefined;
  to: RouteLocationRaw;
  hint: string;
  fallbackTo?: RouteLocationRaw | null;
  fallbackHint?: string;
  readonlyHint?: string;
}): { to: RouteLocationRaw | null; hint: string } {
  if (canAccessReportRoute(options.router, options.userRoles, options.to)) {
    return { to: options.to, hint: options.hint };
  }
  if (
    options.fallbackTo &&
    canAccessReportRoute(options.router, options.userRoles, options.fallbackTo)
  ) {
    return {
      to: options.fallbackTo,
      hint: options.fallbackHint ?? options.hint
    };
  }
  return {
    to: null,
    hint: options.readonlyHint ?? "当前岗位只读汇总"
  };
}
