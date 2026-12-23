import { chinaDateOnly, chinaDateTimeInput } from "@jiangkong/shared-domain";
import * as ExcelJS from "exceljs";
import { escapeSpreadsheetText } from "../core-flow/ledger-excel";

export const FUND_ACCOUNT_LEDGER_XLSX_MIME =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
export const FUND_ACCOUNT_LEDGER_MONEY_FORMAT = "#,##0.00";
export const FUND_ACCOUNT_LEDGER_DEFAULT_SHEET_NAME = "资金业务明细账";

export type FundAccountLedgerExportDirection = "inflow" | "outflow" | "baseline" | "none";

export type FundAccountLedgerExportBusinessKind =
  | "opening"
  | "correction"
  | "upward_remittance_receipt"
  | "upward_remittance_correction"
  | "upward_remittance_reversal"
  | "owner_direct_receipt"
  | "owner_direct_correction"
  | "owner_direct_reversal"
  | "expense_reimbursement"
  | "expense_payment_reversal"
  | "incidental_expense"
  | "spot_procurement_payment"
  | "contract_payment"
  | "employee_loan_disbursement"
  | "employee_loan_repayment"
  | "employee_loan_repayment_reversal"
  | "cash_return_receipt"
  | "cash_return_reversal"
  | "transfer_in"
  | "transfer_out"
  | "advance_receipt"
  | "advance_reversal"
  | "principal_return"
  | "principal_return_reversal"
  | "non_operating_income"
  | "non_operating_income_reversal"
  | "company_pool_receipt"
  | "company_pool_receipt_reversal"
  | "payment_refund"
  | "payment_correction"
  | "offline_backfill_payment"
  | "offline_backfill_reversal"
  | "company_transfer_out"
  | "company_transfer_in"
  | "company_transfer_out_reversal"
  | "company_transfer_in_reversal"
  | "principal_repayment_backfill"
  | "principal_repayment_backfill_reversal"
  | "bank_fee"
  | "bank_fee_reversal"
  | "outbound_loan_disbursement"
  | "outbound_loan_disbursement_reversal"
  | "outbound_loan_repayment"
  | "outbound_loan_repayment_reversal"
  | "temporary_contract_advance_payment"
  | "temporary_contract_advance_refund";

export const FUND_ACCOUNT_LEDGER_BUSINESS_KIND_FILTER_VALUES = [
  "",
  "upward_remittance",
  "upward_remittance_receipt",
  "upward_remittance_correction",
  "upward_remittance_reversal",
  "owner_direct",
  "owner_direct_receipt",
  "owner_direct_correction",
  "owner_direct_reversal",
  "expense_reimbursement",
  "incidental_expense",
  "spot_procurement_payment",
  "contract_payment",
  "employee_loan",
  "cash_return",
  "transfer",
  "company_transfer",
  "advance_and_return",
  "principal_repayment_backfill",
  "principal_repayment_backfill_reversal",
  "bank_fee",
  "bank_fee_reversal",
  "outbound_loan",
  "outbound_loan_disbursement",
  "outbound_loan_disbursement_reversal",
  "outbound_loan_repayment",
  "outbound_loan_repayment_reversal",
  "temporary_contract_advance",
  "temporary_contract_advance_payment",
  "temporary_contract_advance_refund",
  "non_operating_income",
  "company_pool_receipt",
  "refund_and_correction",
  "offline_backfill",
  "opening_and_correction"
] as const;

export type FundAccountLedgerBusinessKindFilter =
  (typeof FUND_ACCOUNT_LEDGER_BUSINESS_KIND_FILTER_VALUES)[number];

export interface FundAccountLedgerExportEntry {
  id: string;
  scopeKey: string;
  accountName: string;
  businessKind: FundAccountLedgerExportBusinessKind;
  businessKindLabel: string;
  status: "confirmed" | "pending_review" | "returned" | "withdrawn" | "draft" | "abandoned" | "cancelled";
  statusLabel: string;
  affectsBalance: boolean;
  includedInOpening: boolean;
  direction: FundAccountLedgerExportDirection;
  changeYuan: string | null;
  originalAmountYuan: string | null;
  balanceAfterYuan: string | null;
  occurredDate: string;
  recordedAt: string;
  sequenceOrder: number;
  businessCode: string | null;
  projectName: string | null;
  summary: string;
  payerName: string;
  payeeName: string;
  reason: string;
  evidenceReference: string | null;
  actorName: string;
  confirmedByName: string | null;
}

export interface FundAccountLedgerFilterOptions {
  scopeKey: string;
  dateFrom: string;
  dateTo: string;
  direction: "" | "inflow" | "outflow";
  businessKindGroup: FundAccountLedgerBusinessKindFilter;
  keyword: string;
  includeNonEffective: boolean;
  includeOpeningIncluded: boolean;
}

export interface FundAccountLedgerExportSummary {
  totalCount: number;
  businessCount: number;
  inflowYuan: string;
  outflowYuan: string;
  netYuan: string;
  netSign: "positive" | "negative" | "zero";
}

export interface FundAccountLedgerExcelColumnSpec {
  key: string;
  header: string;
  kind: "text" | "number";
  numFmt?: string;
  align?: "left" | "center" | "right";
  minWidth: number;
  maxWidth: number;
}

export const FUND_ACCOUNT_LEDGER_EXPORT_COLUMNS: readonly FundAccountLedgerExcelColumnSpec[] = [
  { key: "occurredDate", header: "业务日期", kind: "text", align: "center", minWidth: 12, maxWidth: 16 },
  { key: "accountName", header: "资金账户", kind: "text", align: "left", minWidth: 16, maxWidth: 34 },
  { key: "businessKindLabel", header: "业务类型", kind: "text", align: "left", minWidth: 18, maxWidth: 30 },
  { key: "statusLabel", header: "状态", kind: "text", align: "center", minWidth: 14, maxWidth: 26 },
  {
    key: "treatmentDisplay",
    header: "口径（实时动余额 / 已含期初）",
    kind: "text",
    align: "center",
    minWidth: 24,
    maxWidth: 30
  },
  { key: "businessCode", header: "业务单号", kind: "text", align: "left", minWidth: 16, maxWidth: 28 },
  { key: "projectName", header: "关联项目", kind: "text", align: "left", minWidth: 16, maxWidth: 38 },
  { key: "summary", header: "业务摘要", kind: "text", align: "left", minWidth: 24, maxWidth: 50 },
  { key: "payerName", header: "付款方", kind: "text", align: "left", minWidth: 18, maxWidth: 38 },
  { key: "payeeName", header: "收款方", kind: "text", align: "left", minWidth: 18, maxWidth: 38 },
  { key: "reason", header: "付款/变动原因", kind: "text", align: "left", minWidth: 22, maxWidth: 50 },
  {
    key: "originalAmountYuan",
    header: "原单金额（元）",
    kind: "number",
    numFmt: FUND_ACCOUNT_LEDGER_MONEY_FORMAT,
    align: "right",
    minWidth: 16,
    maxWidth: 24
  },
  {
    key: "changeYuan",
    header: "本次变动金额（元）",
    kind: "number",
    numFmt: FUND_ACCOUNT_LEDGER_MONEY_FORMAT,
    align: "right",
    minWidth: 18,
    maxWidth: 24
  },
  {
    key: "balanceAfterYuan",
    header: "变动后余额（元）",
    kind: "number",
    numFmt: FUND_ACCOUNT_LEDGER_MONEY_FORMAT,
    align: "right",
    minWidth: 18,
    maxWidth: 24
  },
  { key: "actorName", header: "经办人", kind: "text", align: "left", minWidth: 12, maxWidth: 22 },
  { key: "confirmedByName", header: "核对/复核人", kind: "text", align: "left", minWidth: 14, maxWidth: 22 },
  { key: "recordedBeijing", header: "登记时间（北京）", kind: "text", align: "center", minWidth: 20, maxWidth: 24 },
  { key: "evidenceReference", header: "核对依据", kind: "text", align: "left", minWidth: 18, maxWidth: 42 }
];

export const FUND_ACCOUNT_LEDGER_CALIBER_NOTE =
  "口径说明：期间收入小计、期间支出小计及期间净变动仅汇总已生效且实时动余额的业务记录，不含期初余额登记、余额核对更正、未生效记录及已含期初历史记录；历史已含期初记录单列「原单金额（元）」，其「本次变动金额（元）」为 0.00。";

const FORMULA_INJECTION_PREFIX = /^[\s\p{Cc}\p{Cf}]*[=+\-@\t\r]/u;
const THIN_CELL_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: "thin", color: { argb: "FFDCDCDC" } },
  left: { style: "thin", color: { argb: "FFDCDCDC" } },
  bottom: { style: "thin", color: { argb: "FFDCDCDC" } },
  right: { style: "thin", color: { argb: "FFDCDCDC" } }
};

/**
 * 防 Excel 公式注入转义（OWASP：`=`、`+`、`-`、`@`、`\t`、`\r` 及前导空白/全角空格/控制字符）。
 *
 * 先复用核心 `escapeSpreadsheetText`，同时对裸 `\t` / `\r` 前导文本补齐单引号转义，
 * 不影响空串及普通中文文本。
 */
export function escapeFundLedgerCellText(value: string): string {
  if (typeof value !== "string" || value.length === 0) return value;
  const baseEscaped = escapeSpreadsheetText(value);
  if (baseEscaped !== value) return baseEscaped;
  return FORMULA_INJECTION_PREFIX.test(value) ? `'${value}` : value;
}

/**
 * 解析十进制金额文本为「万分之一元」（1e-4）BigInt，确保期间小计汇总零浮点误差。
 */
export function parseFundLedgerYuanToTenThousandths(value: string | null | undefined): bigint | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim().replace(/[¥￥,\s]/gu, "");
  if (!trimmed) return null;
  const match = /^([+-]?)(\d+)(?:\.(\d+))?$/u.exec(trimmed);
  if (!match) return null;
  const sign = match[1] === "-" ? -1n : 1n;
  const intPart = BigInt(match[2]);
  const fracRaw = (match[3] ?? "").slice(0, 4).padEnd(4, "0");
  return sign * (intPart * 10000n + BigInt(fracRaw));
}

export function formatTenThousandthsToDecimal(units: bigint, showPlus = false): string {
  const negative = units < 0n;
  const abs = negative ? -units : units;
  const intPart = abs / 10000n;
  const fracPart = (abs % 10000n).toString().padStart(4, "0");
  const prefix = negative ? "-" : showPlus && units > 0n ? "+" : "";
  return `${prefix}${intPart.toString()}.${fracPart}`;
}

export function matchesFundLedgerBusinessKindGroup(
  kind: FundAccountLedgerExportBusinessKind,
  group: FundAccountLedgerBusinessKindFilter
): boolean {
  if (!group) return true;
  if (group === "upward_remittance") {
    return (
      kind === "upward_remittance_receipt" ||
      kind === "upward_remittance_correction" ||
      kind === "upward_remittance_reversal"
    );
  }
  if (group === "owner_direct") {
    return (
      kind === "owner_direct_receipt" ||
      kind === "owner_direct_correction" ||
      kind === "owner_direct_reversal"
    );
  }
  if (group === "employee_loan") {
    return (
      kind === "employee_loan_disbursement" ||
      kind === "employee_loan_repayment" ||
      kind === "employee_loan_repayment_reversal"
    );
  }
  if (group === "cash_return") {
    return kind === "cash_return_receipt" || kind === "cash_return_reversal";
  }
  if (group === "transfer") {
    return kind === "transfer_in" || kind === "transfer_out";
  }
  if (group === "company_transfer") {
    return (
      kind === "company_transfer_out" ||
      kind === "company_transfer_in" ||
      kind === "company_transfer_out_reversal" ||
      kind === "company_transfer_in_reversal"
    );
  }
  if (group === "expense_reimbursement") {
    return kind === "expense_reimbursement" || kind === "expense_payment_reversal";
  }
  if (group === "advance_and_return") {
    return (
      kind === "advance_receipt" ||
      kind === "advance_reversal" ||
      kind === "principal_return" ||
      kind === "principal_return_reversal"
    );
  }
  if (group === "principal_repayment_backfill") {
    return kind === "principal_repayment_backfill" || kind === "principal_repayment_backfill_reversal";
  }
  if (group === "bank_fee") {
    return kind === "bank_fee" || kind === "bank_fee_reversal";
  }
  if (group === "outbound_loan") {
    return (
      kind === "outbound_loan_disbursement" ||
      kind === "outbound_loan_disbursement_reversal" ||
      kind === "outbound_loan_repayment" ||
      kind === "outbound_loan_repayment_reversal"
    );
  }
  if (group === "outbound_loan_disbursement") {
    return kind === "outbound_loan_disbursement" || kind === "outbound_loan_disbursement_reversal";
  }
  if (group === "outbound_loan_repayment") {
    return kind === "outbound_loan_repayment" || kind === "outbound_loan_repayment_reversal";
  }
  if (group === "temporary_contract_advance") {
    return (
      kind === "temporary_contract_advance_payment" ||
      kind === "temporary_contract_advance_refund"
    );
  }
  if (group === "non_operating_income") {
    return kind === "non_operating_income" || kind === "non_operating_income_reversal";
  }
  if (group === "company_pool_receipt") {
    return kind === "company_pool_receipt" || kind === "company_pool_receipt_reversal";
  }
  if (group === "refund_and_correction") {
    return kind === "payment_refund" || kind === "payment_correction";
  }
  if (group === "offline_backfill") {
    return kind === "offline_backfill_payment" || kind === "offline_backfill_reversal";
  }
  if (group === "opening_and_correction") {
    return kind === "opening" || kind === "correction";
  }
  return kind === group;
}

export function normalizeFundAccountLedgerFilterOptions(
  raw?: Partial<FundAccountLedgerFilterOptions>
): FundAccountLedgerFilterOptions {
  return {
    scopeKey: raw?.scopeKey?.trim() ?? "",
    dateFrom: raw?.dateFrom?.trim() ?? "",
    dateTo: raw?.dateTo?.trim() ?? "",
    direction: raw?.direction === "inflow" || raw?.direction === "outflow" ? raw.direction : "",
    businessKindGroup: raw?.businessKindGroup ?? "",
    keyword: raw?.keyword?.trim() ?? "",
    includeNonEffective: Boolean(raw?.includeNonEffective),
    includeOpeningIncluded: Boolean(raw?.includeOpeningIncluded)
  };
}

/**
 * 与前端 `FundAccountLedgerPanel` 完全一致的筛选与排序口径。
 */
export function filterFundAccountLedgerEntries<T extends FundAccountLedgerExportEntry>(
  entries: readonly T[],
  rawFilters?: Partial<FundAccountLedgerFilterOptions>
): T[] {
  const filters = normalizeFundAccountLedgerFilterOptions(rawFilters);
  const keyword = filters.keyword.toLowerCase();

  const filtered = entries.filter((entry) => {
    if (filters.scopeKey && entry.scopeKey !== filters.scopeKey) return false;
    if (entry.status !== "confirmed" && !filters.includeNonEffective) return false;
    if (entry.includedInOpening && !filters.includeOpeningIncluded) return false;
    if (!entry.affectsBalance && !entry.includedInOpening && !filters.includeNonEffective) return false;
    if (filters.dateFrom && entry.occurredDate < filters.dateFrom) return false;
    if (filters.dateTo && entry.occurredDate > filters.dateTo) return false;
    if (filters.direction && entry.direction !== filters.direction) return false;
    if (!matchesFundLedgerBusinessKindGroup(entry.businessKind, filters.businessKindGroup)) return false;
    if (keyword) {
      const haystack = [
        entry.accountName,
        entry.businessKindLabel,
        entry.businessCode,
        entry.projectName,
        entry.summary,
        entry.payerName,
        entry.payeeName,
        entry.reason,
        entry.evidenceReference,
        entry.actorName
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(keyword)) return false;
    }
    return true;
  });

  if (filters.scopeKey) {
    return [...filtered].sort((a, b) => {
      if (a.affectsBalance && b.affectsBalance) {
        return b.sequenceOrder - a.sequenceOrder;
      }
      const timeDiff = new Date(b.recordedAt).getTime() - new Date(a.recordedAt).getTime();
      return timeDiff !== 0 ? timeDiff : b.sequenceOrder - a.sequenceOrder;
    });
  }

  return [...filtered].sort((a, b) => {
    const timeDiff = new Date(b.recordedAt).getTime() - new Date(a.recordedAt).getTime();
    if (timeDiff !== 0) return timeDiff;
    if (a.scopeKey !== b.scopeKey) return a.scopeKey.localeCompare(b.scopeKey);
    return b.sequenceOrder - a.sequenceOrder;
  });
}

/**
 * 汇总期间业务收支小计：
 * 严格剔除「期初登记」「余额核对更正」「未生效记录」「已含期初历史记录」。
 */
export function summarizeFundAccountLedgerEntries(
  entries: readonly FundAccountLedgerExportEntry[]
): FundAccountLedgerExportSummary {
  let inflowUnits = 0n;
  let outflowUnits = 0n;
  let businessCount = 0;

  for (const entry of entries) {
    if (!entry.affectsBalance || entry.includedInOpening || entry.status !== "confirmed") continue;
    if (entry.businessKind === "opening" || entry.businessKind === "correction") continue;
    const units = parseFundLedgerYuanToTenThousandths(entry.changeYuan);
    if (units === null || units === 0n) continue;
    businessCount += 1;
    if (units > 0n) inflowUnits += units;
    else outflowUnits += -units;
  }

  const netUnits = inflowUnits - outflowUnits;
  return {
    totalCount: entries.length,
    businessCount,
    inflowYuan: formatTenThousandthsToDecimal(inflowUnits, false),
    outflowYuan: formatTenThousandthsToDecimal(outflowUnits, false),
    netYuan: formatTenThousandthsToDecimal(netUnits, true),
    netSign: netUnits > 0n ? "positive" : netUnits < 0n ? "negative" : "zero"
  };
}

type ParsedDecimal = { units: bigint; scale: number };

function parseDecimalValue(value: unknown): ParsedDecimal | null {
  if (typeof value === "object" && value !== null && "toFixed" in value && typeof value.toFixed === "function") {
    value = value.toString();
  }
  if (typeof value !== "string" && typeof value !== "number" && typeof value !== "bigint") return null;
  const text = String(value).trim().replace(/[¥￥,\s]/gu, "");
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/iu.test(text)) return null;
  const numeric = Number(text);
  if (!Number.isFinite(numeric)) return null;
  const [integer, fraction = ""] = text.split(".");
  return { units: BigInt(`${integer}${fraction}`), scale: fraction.length };
}

function writeCurrencyCell(cell: ExcelJS.Cell, raw: unknown, numFmt = FUND_ACCOUNT_LEDGER_MONEY_FORMAT): string {
  const parsed = parseDecimalValue(raw);
  if (parsed === null) {
    cell.value = null;
    cell.numFmt = numFmt;
    return "";
  }
  const { units, scale } = parsed;
  const unsignedDigits = (units < 0n ? -units : units).toString();
  const digits = unsignedDigits.padStart(scale + 1, "0");
  const magnitude = scale === 0 ? digits : `${digits.slice(0, -scale)}.${digits.slice(-scale)}`;
  const normalizedText = units < 0n ? `-${magnitude}` : magnitude;
  const significantDigits = unsignedDigits.replace(/0+$/u, "").length;
  const numeric = Number(normalizedText);

  if (significantDigits <= 15 && Number.isFinite(numeric) && (numeric !== 0 || units === 0n)) {
    cell.numFmt = numFmt;
    cell.value = numeric;
    return formatMoneyDisplayForWidth(numeric);
  }
  cell.numFmt = "@";
  cell.value = normalizedText;
  return normalizedText;
}

function formatMoneyDisplayForWidth(value: number): string {
  const abs = Math.abs(value);
  const formatted = abs.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
  return value < 0 ? `-${formatted}` : formatted;
}

/** 计算单元格显示宽度（中文/全角字符按 2 格计，ASCII 按 1 格计）。 */
export function computeExcelDisplayWidth(value: string): number {
  if (!value) return 0;
  let maxLineWidth = 0;
  for (const line of value.split(/\r?\n/gu)) {
    let lineWidth = 0;
    for (const ch of line) {
      const code = ch.codePointAt(0) ?? 0;
      const isWide =
        code > 0xff &&
        ((code >= 0x1100 && code <= 0x115f) ||
          code === 0x2329 ||
          code === 0x232a ||
          (code >= 0x2e80 && code <= 0xa4cf) ||
          (code >= 0xac00 && code <= 0xd7a3) ||
          (code >= 0xf900 && code <= 0xfaff) ||
          (code >= 0xfe10 && code <= 0xfe19) ||
          (code >= 0xfe30 && code <= 0xfe6f) ||
          (code >= 0xff00 && code <= 0xff60) ||
          (code >= 0xffe0 && code <= 0xffe6) ||
          code >= 0x20000);
      lineWidth += isWide ? 2 : 1;
    }
    if (lineWidth > maxLineWidth) maxLineWidth = lineWidth;
  }
  return maxLineWidth;
}

function formatRecordedBeijing(recordedAt: string): string {
  if (!recordedAt) return "";
  const parsed = new Date(recordedAt);
  if (!Number.isFinite(parsed.getTime())) return "";
  return chinaDateTimeInput(parsed);
}

function sanitizeWorksheetName(name: string): string {
  const cleaned = name.replace(/[[\]:*?/\\]/gu, " ").trim();
  return (cleaned || FUND_ACCOUNT_LEDGER_DEFAULT_SHEET_NAME).slice(0, 31);
}

export function formatFundAccountLedgerExportFileName(accountLabel?: string, now = new Date()): string {
  const safeLabel = (accountLabel ?? "全部资金账户")
    .replace(/[\p{Cc}\\/:*?"<>|]+/gu, "-")
    .replace(/\.{2,}/gu, ".")
    .replace(/\s+/gu, " ")
    .trim();
  const baseName = safeLabel || "全部资金账户";
  return `${baseName}-业务明细账-${chinaDateOnly(now)}.xlsx`;
}

export interface BuildFundAccountLedgerWorkbookBufferInput {
  entries: readonly FundAccountLedgerExportEntry[];
  sheetName?: string;
  includeSummaryFooter?: boolean;
}

export interface BuiltFundAccountLedgerWorkbook {
  buffer: Buffer;
  summary: FundAccountLedgerExportSummary;
  exportedRows: number;
  columnWidths: number[];
}

function buildRowValues(entry: FundAccountLedgerExportEntry): Record<string, string | number | null> {
  const treatmentDisplay = entry.includedInOpening
    ? "已含期初（不动余额）"
    : entry.affectsBalance
      ? "实时动余额"
      : entry.statusLabel;
  const changeSource = entry.includedInOpening
    ? "0.00"
    : entry.affectsBalance
      ? entry.changeYuan
      : null;
  const balanceSource = entry.affectsBalance ? entry.balanceAfterYuan : null;

  return {
    occurredDate: entry.occurredDate,
    accountName: entry.accountName,
    businessKindLabel: entry.businessKindLabel,
    statusLabel: entry.statusLabel,
    treatmentDisplay,
    businessCode: entry.businessCode ?? "",
    projectName: entry.projectName ?? "",
    summary: entry.summary,
    payerName: entry.payerName,
    payeeName: entry.payeeName,
    reason: entry.reason,
    originalAmountYuan: entry.originalAmountYuan,
    changeYuan: changeSource,
    balanceAfterYuan: balanceSource,
    actorName: entry.actorName,
    confirmedByName: entry.confirmedByName ?? "",
    recordedBeijing: formatRecordedBeijing(entry.recordedAt),
    evidenceReference: entry.evidenceReference ?? ""
  };
}

function styleHeaderRow(sheet: ExcelJS.Worksheet, columnCount: number) {
  const header = sheet.getRow(1);
  header.height = 24;
  header.font = { bold: true, color: { argb: "FF1F2329" } };
  header.fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FFF2F3F5" }
  };
  header.alignment = { vertical: "middle", horizontal: "center" };
  for (let col = 1; col <= columnCount; col += 1) {
    const cell = header.getCell(col);
    cell.border = THIN_CELL_BORDER;
  }
}

function appendSummaryFooterRows(
  sheet: ExcelJS.Worksheet,
  summary: FundAccountLedgerExportSummary,
  maxDisplayWidths: number[]
) {
  const changeColIdx = FUND_ACCOUNT_LEDGER_EXPORT_COLUMNS.findIndex((col) => col.key === "changeYuan") + 1;
  const colCount = FUND_ACCOUNT_LEDGER_EXPORT_COLUMNS.length;
  const outflowMagnitude = parseFundLedgerYuanToTenThousandths(summary.outflowYuan) ?? 0n;
  const outflowSignedYuan = outflowMagnitude > 0n ? `-${summary.outflowYuan}` : "0.0000";

  const footerItems: Array<{ label: string; amount: string }> = [
    {
      label: `期间收入小计（仅实时动余额业务，共 ${summary.businessCount} 笔）`,
      amount: summary.inflowYuan
    },
    {
      label: "期间支出小计（仅实时动余额业务）",
      amount: outflowSignedYuan
    },
    {
      label: "期间净变动（仅实时动余额业务）",
      amount: summary.netYuan
    }
  ];

  for (const item of footerItems) {
    const row = sheet.addRow(FUND_ACCOUNT_LEDGER_EXPORT_COLUMNS.map(() => null));
    row.height = 22;
    row.font = { bold: true, color: { argb: "FF1F2329" } };
    row.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FFFFF7E6" }
    };
    const labelCell = row.getCell(1);
    labelCell.value = escapeFundLedgerCellText(item.label);
    labelCell.alignment = { vertical: "middle", horizontal: "left" };

    const amountCell = row.getCell(changeColIdx);
    const displayText = writeCurrencyCell(amountCell, item.amount, FUND_ACCOUNT_LEDGER_MONEY_FORMAT);
    amountCell.alignment = { vertical: "middle", horizontal: "right" };
    amountCell.font = { bold: true, color: { argb: "FF1F2329" } };
    const displayWidth = computeExcelDisplayWidth(displayText);
    if (displayWidth > maxDisplayWidths[changeColIdx - 1]) {
      maxDisplayWidths[changeColIdx - 1] = displayWidth;
    }

    for (let col = 1; col <= colCount; col += 1) {
      row.getCell(col).border = THIN_CELL_BORDER;
    }
  }

  const noteRow = sheet.addRow(FUND_ACCOUNT_LEDGER_EXPORT_COLUMNS.map(() => null));
  noteRow.height = 24;
  const noteCell = noteRow.getCell(1);
  noteCell.value = escapeFundLedgerCellText(FUND_ACCOUNT_LEDGER_CALIBER_NOTE);
  noteCell.font = { size: 10, color: { argb: "FF4E5969" } };
  noteCell.alignment = { vertical: "middle", horizontal: "left", wrapText: true };
  sheet.mergeCells(noteRow.number, 1, noteRow.number, colCount);
  for (let col = 1; col <= colCount; col += 1) {
    noteRow.getCell(col).border = THIN_CELL_BORDER;
  }
}

/**
 * 构建资金账户业务明细账标准 Excel（`.xlsx`）工作簿：
 * - 冻结首行表头 + 自动筛选 + 打印横向自适应；
 * - 金额列写入真实数值单元格（`#,##0.00`），保留高精度与可 `SUM` 汇总；
 * - 文本列严格执行 OWASP 公式注入转义（`=`, `+`, `-`, `@`, `\t`, `\r` 及前导空白）；
 * - 底部追加「期间收入小计 / 期间支出小计 / 期间净变动」及口径说明（剔除期初/核对更正/未生效/已含期初）；
 * - 按各列内容自动计算合理列宽。
 */
export async function buildFundAccountLedgerWorkbookBuffer(
  input: BuildFundAccountLedgerWorkbookBufferInput
): Promise<BuiltFundAccountLedgerWorkbook> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "建工智管";
  workbook.lastModifiedBy = "建工智管";
  workbook.company = "建工智管";
  workbook.created = new Date();

  const sheet = workbook.addWorksheet(sanitizeWorksheetName(input.sheetName ?? FUND_ACCOUNT_LEDGER_DEFAULT_SHEET_NAME));
  sheet.columns = FUND_ACCOUNT_LEDGER_EXPORT_COLUMNS.map((column) => ({
    header: escapeFundLedgerCellText(column.header),
    key: column.key,
    width: column.minWidth
  }));

  sheet.views = [{ state: "frozen", ySplit: 1 }];
  sheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: 1, column: FUND_ACCOUNT_LEDGER_EXPORT_COLUMNS.length }
  };
  sheet.pageSetup = {
    paperSize: 9,
    orientation: "landscape",
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0,
    horizontalCentered: true,
    printTitlesRow: "1:1",
    margins: {
      left: 0.4,
      right: 0.4,
      top: 0.6,
      bottom: 0.6,
      header: 0.2,
      footer: 0.2
    }
  };

  styleHeaderRow(sheet, FUND_ACCOUNT_LEDGER_EXPORT_COLUMNS.length);

  const maxDisplayWidths = FUND_ACCOUNT_LEDGER_EXPORT_COLUMNS.map((column) =>
    computeExcelDisplayWidth(column.header)
  );

  for (const entry of input.entries) {
    const rowData = buildRowValues(entry);
    const worksheetRow = sheet.addRow(
      FUND_ACCOUNT_LEDGER_EXPORT_COLUMNS.map((column) => rowData[column.key] ?? null)
    );
    worksheetRow.height = 22;
    worksheetRow.alignment = { vertical: "middle", wrapText: true };

    FUND_ACCOUNT_LEDGER_EXPORT_COLUMNS.forEach((column, index) => {
      const cell = worksheetRow.getCell(index + 1);
      cell.alignment = { vertical: "middle", horizontal: column.align ?? "left", wrapText: true };
      cell.border = THIN_CELL_BORDER;
      const rawValue = rowData[column.key];

      if (column.kind === "number") {
        const displayText = writeCurrencyCell(cell, rawValue, column.numFmt ?? FUND_ACCOUNT_LEDGER_MONEY_FORMAT);
        const width = computeExcelDisplayWidth(displayText);
        if (width > maxDisplayWidths[index]) maxDisplayWidths[index] = width;
        return;
      }

      const textValue = rawValue === null || rawValue === undefined ? "" : String(rawValue);
      const escaped = escapeFundLedgerCellText(textValue);
      cell.value = escaped === "" ? null : escaped;
      const width = computeExcelDisplayWidth(escaped);
      if (width > maxDisplayWidths[index]) maxDisplayWidths[index] = width;
    });
  }

  const summary = summarizeFundAccountLedgerEntries(input.entries);
  if (input.includeSummaryFooter !== false) {
    appendSummaryFooterRows(sheet, summary, maxDisplayWidths);
  }

  const columnWidths = FUND_ACCOUNT_LEDGER_EXPORT_COLUMNS.map((column, index) => {
    const computed = Math.min(column.maxWidth, Math.max(column.minWidth, maxDisplayWidths[index] + 4));
    sheet.getColumn(index + 1).width = computed;
    return computed;
  });

  const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
  return {
    buffer,
    summary,
    exportedRows: input.entries.length,
    columnWidths
  };
}
