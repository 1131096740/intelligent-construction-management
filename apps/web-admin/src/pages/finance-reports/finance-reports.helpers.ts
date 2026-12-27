import type { RoleKey } from "@jiangkong/shared-domain";
import type { RouteLocationRaw, Router } from "vue-router";
import type {
  CompanySubledgerSummaryRow,
  InterCompanyMatrixRow,
  InterCompanyNetPairRow,
  ProjectsOverviewModeFilter
} from "../../api/finance-reports.api";
import {
  formatCentsDisplay,
  formatYuanDisplay,
  sumDecimalYuanTexts
} from "../../lib/money";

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

export const FINANCE_REPORT_TAB_SCOPED_QUERY_KEYS = [
  "q",
  "scope",
  "mode",
  "year",
  "month"
] as const;

const KEYWORD_ENABLED_REPORT_TABS = new Set<FinanceReportTabKey>([
  "counterparties",
  "projects"
]);

export type FinanceReportTabKeywordMap = Partial<Record<FinanceReportTabKey, string>>;

export function tabSupportsKeywordSearch(tab: FinanceReportTabKey): boolean {
  return KEYWORD_ENABLED_REPORT_TABS.has(tab);
}

function readQueryText(value: unknown): string {
  if (Array.isArray(value)) {
    return typeof value[0] === "string" ? value[0].trim() : "";
  }
  return typeof value === "string" ? value.trim() : "";
}

export function buildFinanceReportTabSwitchQuery(options: {
  currentQuery: Record<string, unknown>;
  fromTab: FinanceReportTabKey;
  toTab: FinanceReportTabKey;
  savedKeywords?: FinanceReportTabKeywordMap;
  fromTabKeyword?: string;
  projectId?: string;
}): {
  nextQuery: Record<string, string>;
  nextSavedKeywords: FinanceReportTabKeywordMap;
} {
  const nextSavedKeywords: FinanceReportTabKeywordMap = {
    ...(options.savedKeywords ?? {})
  };

  if (tabSupportsKeywordSearch(options.fromTab)) {
    const rawFromKeyword =
      options.fromTabKeyword !== undefined
        ? options.fromTabKeyword.trim()
        : readQueryText(options.currentQuery.q);
    if (rawFromKeyword) {
      nextSavedKeywords[options.fromTab] = rawFromKeyword;
    } else {
      delete nextSavedKeywords[options.fromTab];
    }
  }

  const strippedKeys = new Set<string>([
    ...FINANCE_REPORT_TAB_SCOPED_QUERY_KEYS,
    "project",
    "projectId",
    "tab"
  ]);
  const nextQuery: Record<string, string> = {};
  for (const [key, value] of Object.entries(options.currentQuery)) {
    if (strippedKeys.has(key) || value === undefined || value === null) continue;
    const text = readQueryText(value);
    if (text) {
      nextQuery[key] = text;
    }
  }

  const canonicalProjectId =
    options.projectId !== undefined
      ? options.projectId.trim()
      : readQueryText(options.currentQuery.projectId) ||
        readQueryText(options.currentQuery.project);
  if (canonicalProjectId) {
    nextQuery.projectId = canonicalProjectId;
  }

  nextQuery.tab = options.toTab;

  if (tabSupportsKeywordSearch(options.toTab)) {
    const restoredKeyword = nextSavedKeywords[options.toTab]?.trim();
    if (restoredKeyword) {
      nextQuery.q = restoredKeyword;
    }
  }

  return { nextQuery, nextSavedKeywords };
}

export interface FocusedProjectBannerInfo {
  title: string;
  message: string;
}

export function resolveFocusedProjectBannerInfo(
  projectId: string | null | undefined,
  rows: ReadonlyArray<{
    projectId: string;
    projectCode?: string | null;
    projectName: string;
  }> = [],
  loading = false
): FocusedProjectBannerInfo | null {
  const trimmedId = projectId?.trim() ?? "";
  if (!trimmedId) return null;

  const matched = rows.find((row) => row.projectId === trimmedId);
  if (matched) {
    const code = matched.projectCode?.trim();
    const label = code ? `${matched.projectName}（${code}）` : matched.projectName;
    return {
      title: `当前已按项目筛选：${label}`,
      message: "仅展示该项目经营盈亏与现金流数据，点击右侧「查看全部项目」可立即切换回全部项目横向对比。"
    };
  }
  if (loading) {
    return {
      title: "当前已按指定项目筛选",
      message: "正在读取该项目的经营盈亏与现金流数据，也可随时点击「查看全部项目」查看全部项目对比。"
    };
  }
  return {
    title: "当前已按指定项目筛选",
    message: "当前筛选条件下暂无匹配的项目记录，可点击「查看全部项目」清除项目筛选。"
  };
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

const VISUAL_MINUS = "\u2212";
const REPORT_DECIMAL_PATTERN = /^([+-]?)(\d+)(?:\.(\d+))?$/u;

interface ParsedReportDecimal {
  negative: boolean;
  isZero: boolean;
  normalized: string;
  whole: string;
  fraction: string;
  hasSubCentPrecision: boolean;
}

function parseReportDecimal(raw: string | null | undefined): ParsedReportDecimal | null {
  if (raw === null || raw === undefined) return null;
  const cleaned = raw
    .trim()
    .replace(/\u2212/gu, "-")
    .replace(/[,，\s]/gu, "")
    .replace(/^([+-]?)[¥￥]/u, "$1");
  if (!cleaned) return null;
  const match = REPORT_DECIMAL_PATTERN.exec(cleaned);
  if (!match) return null;
  const [, rawSign, rawWhole, rawFraction = ""] = match;
  const whole = rawWhole.replace(/^0+(?=\d)/u, "");
  const isZero = whole === "0" && /^0*$/u.test(rawFraction);
  const negative = rawSign === "-" && !isZero;
  const normalized = `${negative ? "-" : ""}${whole}${rawFraction ? `.${rawFraction}` : ""}`;
  const hasSubCentPrecision =
    rawFraction.length > 2 && !/^0+$/u.test(rawFraction.slice(2));
  return {
    negative,
    isZero,
    normalized,
    whole,
    fraction: rawFraction,
    hasSubCentPrecision
  };
}

function toVisualMinus(text: string): string {
  return text.startsWith("-") ? `${VISUAL_MINUS}${text.slice(1)}` : text;
}

export function hasReportAmountValue(raw: string | null | undefined): boolean {
  return parseReportDecimal(raw) !== null;
}

export function parseReportAmountNumber(raw: string | null | undefined): number | null {
  const parsed = parseReportDecimal(raw);
  if (!parsed) return null;
  const numeric = Number(parsed.normalized);
  return Number.isFinite(numeric) ? numeric : null;
}

export function formatReportYuan(
  raw: string | null | undefined,
  options?: { signed?: boolean; emptyText?: string; exact?: boolean }
): string {
  const emptyText = options?.emptyText ?? "—";
  if (raw === null || raw === undefined || raw.trim() === "") {
    return emptyText;
  }
  const parsed = parseReportDecimal(raw);
  if (!parsed) {
    return raw;
  }
  const exactAscii = formatYuanDisplay(parsed.normalized, {
    mode: "summary",
    emptyText
  });
  if (!parsed.hasSubCentPrecision || options?.exact) {
    const exactDisplay = toVisualMinus(exactAscii);
    if (!parsed.isZero && !parsed.negative && options?.signed) {
      return `+${exactDisplay}`;
    }
    return exactDisplay;
  }
  const unscaled = BigInt(`${parsed.whole}${parsed.fraction}`);
  const divisor = 10n ** BigInt(parsed.fraction.length - 2);
  const quotient = unscaled / divisor;
  const remainder = unscaled % divisor;
  const roundedAbsCents = remainder * 2n >= divisor ? quotient + 1n : quotient;
  const signedRoundedCents =
    roundedAbsCents === 0n ? 0n : parsed.negative ? -roundedAbsCents : roundedAbsCents;
  const roundedDisplay = toVisualMinus(formatCentsDisplay(signedRoundedCents, { emptyText }));
  const signPrefix = signedRoundedCents > 0n && options?.signed ? "+" : "";
  return `≈${signPrefix}${roundedDisplay}`;
}

export function formatReportYuanTitle(raw: string | null | undefined): string | undefined {
  const parsed = parseReportDecimal(raw);
  if (!parsed || !parsed.hasSubCentPrecision) return undefined;
  return `精确金额：${formatReportYuan(raw, { exact: true })}`;
}

export function reportAmountToneClass(
  raw: string | null | undefined,
  options?: { invert?: boolean }
): "fr-amount--positive" | "fr-amount--negative" | "fr-amount--neutral" {
  const parsed = parseReportDecimal(raw);
  if (!parsed || parsed.isZero) {
    return "fr-amount--neutral";
  }
  const positive = options?.invert ? parsed.negative : !parsed.negative;
  return positive ? "fr-amount--positive" : "fr-amount--negative";
}

/**
 * 应付/待付余额视觉降噪口径：
 * - 正常正数应付回归主墨黑（`jg-money--outflow`），避免满屏刺眼红；
 * - 仅负余额（超付/多付异常）标红预警（`fr-amount--negative`）。
 */
export function reportPayableToneClass(
  raw: string | null | undefined
): "fr-amount--negative" | "jg-money--outflow" | "fr-amount--neutral" {
  const parsed = parseReportDecimal(raw);
  if (!parsed || parsed.isZero) {
    return "fr-amount--neutral";
  }
  return parsed.negative ? "fr-amount--negative" : "jg-money--outflow";
}

/**
 * 常规费用/净费用视觉降噪口径：
 * - 常规日常费用支出回归主墨黑（`jg-money--outflow`）；
 * - 负值（营业外收入大于费用形成净收益）标绿（`fr-amount--positive`）；零值淡灰。
 */
export function reportExpenseToneClass(
  raw: string | null | undefined
): "fr-amount--positive" | "jg-money--outflow" | "fr-amount--muted" {
  const parsed = parseReportDecimal(raw);
  if (!parsed || parsed.isZero) {
    return "fr-amount--muted";
  }
  return parsed.negative ? "fr-amount--positive" : "jg-money--outflow";
}

export function internalBankPositionTag(raw: string | null | undefined): {
  label: string;
  theme: "success" | "danger" | "default";
} {
  const parsed = parseReportDecimal(raw);
  if (!parsed || parsed.isZero) {
    return { label: "资金持平", theme: "default" };
  }
  if (!parsed.negative) {
    return { label: "存池结余", theme: "success" };
  }
  return { label: "占用资金池", theme: "danger" };
}

export function isNonZeroYuan(raw: string | null | undefined): boolean {
  const parsed = parseReportDecimal(raw);
  return parsed !== null && !parsed.isZero;
}

export function isNegativeYuan(raw: string | null | undefined): boolean {
  const parsed = parseReportDecimal(raw);
  return Boolean(parsed?.negative);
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
  const normalizedValues: string[] = [];
  for (const raw of values) {
    const parsed = parseReportDecimal(raw);
    if (parsed) {
      normalizedValues.push(parsed.normalized);
    }
  }
  const sum = sumDecimalYuanTexts(normalizedValues);
  if (sum === null) {
    return "0.00";
  }
  const dotIdx = sum.indexOf(".");
  if (dotIdx < 0) {
    return `${sum}.00`;
  }
  const fracLen = sum.length - dotIdx - 1;
  return fracLen < 2 ? `${sum}${"0".repeat(2 - fracLen)}` : sum;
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
    if (!hasReportAmountValue(raw)) {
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
