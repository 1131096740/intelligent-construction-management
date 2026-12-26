import {
  DEFAULT_CJK_FONT_STACK,
  DEFAULT_SERIF_TITLE_FONT_STACK,
  PDF_FOOTER_SYSTEM_FONT_STACK,
  escapeHtml
} from "./html-to-pdf";

/**
 * 建工智管 V3 正式凭证级 PDF 共享视觉令牌（沉淀自工程款对账单与 V3.1 审批单已验证规范）。
 */
export const VOUCHER_PDF_TOKENS = {
  outerBorderColor: "#111827",
  outerBorderWidth: "1.5px",
  innerBorderColor: "#475569",
  innerBorderWidth: "0.75px",
  headerDividerColor: "#334155",
  theadBg: "#f1f5f9",
  labelBg: "#f8fafc",
  sectionBannerBg: "#e2e8f0",
  moneyHighlightBg: "#fcfcfd",
  textPrimary: "#0f172a",
  textStrong: "#020617",
  textSecondary: "#334155",
  textMuted: "#475569",
  textSubtle: "#64748b",
  dangerInk: "#991b1b",
  successInk: "#166534",
  bodyFontStack: DEFAULT_CJK_FONT_STACK,
  titleFontStack: DEFAULT_SERIF_TITLE_FONT_STACK,
  monoFontStack:
    '"JG PDF Inter", "Inter", ui-monospace, SFMono-Regular, Menlo, Consolas, "Noto Sans CJK SC", "Source Han Sans SC", "Noto Sans SC", monospace',
  footerSystemFontStack: PDF_FOOTER_SYSTEM_FONT_STACK
} as const;

export const VOUCHER_EMPTY_TEXT = "—";
export const VOUCHER_CURRENCY_SYMBOL = "¥";

/** 统一空值格式化：缺失或空白一律展示全角破折号 `—`。 */
export function formatVoucherDisplay(
  value: string | null | undefined,
  fallback: string = VOUCHER_EMPTY_TEXT
): string {
  const trimmed = value?.trim();
  return trimmed ? trimmed : fallback;
}

/**
 * 统一半角人民币前缀格式化：
 * - 清除任何误传全角 `￥` 或多余前缀空白；
 * - 负号始终置于 `¥` 之前（`-¥12,500.00`），杜绝 `¥-12,500.00` 错位。
 */
export function formatVoucherCurrency(yuanText: string): string {
  const trimmed = yuanText.trim().replaceAll("￥", VOUCHER_CURRENCY_SYMBOL);
  if (!trimmed) return VOUCHER_EMPTY_TEXT;
  if (trimmed.startsWith(`-${VOUCHER_CURRENCY_SYMBOL}`) || trimmed.startsWith(`−${VOUCHER_CURRENCY_SYMBOL}`)) {
    return trimmed;
  }
  if (trimmed.startsWith(`${VOUCHER_CURRENCY_SYMBOL}-`)) {
    return `-${VOUCHER_CURRENCY_SYMBOL}${trimmed.slice(2)}`;
  }
  if (trimmed.startsWith("-")) {
    return `-${VOUCHER_CURRENCY_SYMBOL}${trimmed.slice(1)}`;
  }
  if (trimmed.startsWith(VOUCHER_CURRENCY_SYMBOL)) {
    return trimmed;
  }
  return `${VOUCHER_CURRENCY_SYMBOL}${trimmed}`;
}

export interface BuildVoucherBaseCssOptions {
  /** 正文字号，默认 `9pt` */
  fontSize?: string;
  /** 正文行高，默认 `1.42` */
  lineHeight?: string;
  /** 标题字号，默认 `17pt` */
  titleFontSize?: string;
  /** 外框线宽，默认 `1.5px` */
  outerBorderWidth?: string;
  /** 单元格默认内边距，默认 `4.5px 7px` */
  cellPadding?: string;
  /** 表头字号，默认 `8.5pt` */
  theadFontSize?: string;
  /** 标签列字号，默认 `8.5pt` */
  labelFontSize?: string;
  /** 正文字体栈覆盖 */
  bodyFontStack?: string;
  /** 标题字体栈覆盖 */
  titleFontStack?: string;
}

/**
 * 生成共享 V3 凭证级 CSS 底座：
 * - 宋体/衬线粗标题 + 3px 双底线；
 * - `#111827 1.5px` 单元格级四边外框（`border-collapse: separate` 防跨页断框）+ `#475569 0.75px` 内线；
 * - 表头 `#f1f5f9 / 600`、标签列 `#f8fafc / 500`、`vertical-align: middle`；
 * - `tabular-nums lining-nums` + `font-feature-settings: "tnum" 1, "lnum" 1`、金额右对齐；
 * - `line-break: strict`、`orphans: 3; widows: 3`、西文/数字优先字体栈。
 */
export function buildVoucherBaseCss(options: BuildVoucherBaseCssOptions = {}): string {
  const fontSize = options.fontSize ?? "9pt";
  const lineHeight = options.lineHeight ?? "1.42";
  const titleFontSize = options.titleFontSize ?? "17pt";
  const outerW = options.outerBorderWidth ?? VOUCHER_PDF_TOKENS.outerBorderWidth;
  const cellPad = options.cellPadding ?? "4.5px 7px";
  const theadFontSize = options.theadFontSize ?? "8.5pt";
  const labelFontSize = options.labelFontSize ?? "8.5pt";
  const bodyFont = options.bodyFontStack ?? VOUCHER_PDF_TOKENS.bodyFontStack;
  const titleFont = options.titleFontStack ?? VOUCHER_PDF_TOKENS.titleFontStack;
  const T = VOUCHER_PDF_TOKENS;

  return `
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      background: #ffffff;
      color: ${T.textPrimary};
    }
    body {
      font-family: ${bodyFont};
      font-size: ${fontSize};
      line-height: ${lineHeight};
      line-break: strict;
      font-synthesis: weight style;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    p, dd, li {
      orphans: 3;
      widows: 3;
    }
    .v-sheet {
      position: relative;
      width: 100%;
    }
    .v-header {
      text-align: center;
      margin-bottom: 8px;
    }
    .v-title {
      font-family: ${titleFont};
      font-size: ${titleFontSize};
      font-weight: 700;
      letter-spacing: 0.12em;
      color: ${T.textPrimary};
      display: inline-block;
      margin: 0;
      padding: 0 16px 4px 16px;
      border-bottom: 3px double ${T.outerBorderColor};
      line-height: 1.16;
    }
    .v-meta-bar {
      margin-top: 6px;
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 12px;
      font-size: 8.3pt;
      color: ${T.textSecondary};
    }
    .v-meta-bar strong {
      color: ${T.textPrimary};
      font-weight: 600;
    }
    .v-section {
      margin-top: 9px;
    }
    .v-section-heading {
      margin: 0 0 4px 0;
      font-size: 9.5pt;
      font-weight: 700;
      color: ${T.textPrimary};
      padding-left: 7px;
      border-left: 3px solid ${T.outerBorderColor};
      line-height: 1.25;
      break-after: avoid;
      page-break-after: avoid;
    }
    /* 单元格级四边外框绘制法（border-collapse: separate），防跨页断框与右边界裁切 */
    .v-table {
      width: 100%;
      border-collapse: separate;
      border-spacing: 0;
      table-layout: fixed;
      border: none;
    }
    .v-table th,
    .v-table td {
      border-right: ${T.innerBorderWidth} solid ${T.innerBorderColor};
      border-bottom: ${T.innerBorderWidth} solid ${T.innerBorderColor};
      padding: ${cellPad};
      vertical-align: middle;
      color: ${T.textPrimary};
      word-break: break-word;
      overflow-wrap: anywhere;
    }
    .v-table tr:not(.rowspan-continuation) > :first-child {
      border-left: ${outerW} solid ${T.outerBorderColor};
    }
    .v-table tr > :last-child {
      border-right: ${outerW} solid ${T.outerBorderColor};
    }
    .v-table thead {
      display: table-header-group;
    }
    .v-table thead th {
      background: ${T.theadBg};
      color: ${T.textPrimary};
      font-weight: 600;
      font-size: ${theadFontSize};
      border-top: ${outerW} solid ${T.outerBorderColor};
      border-bottom: 1px solid ${T.headerDividerColor};
    }
    .v-table.no-thead tbody tr:first-child > th,
    .v-table.no-thead tbody tr:first-child > td {
      border-top: ${outerW} solid ${T.outerBorderColor};
    }
    .v-table tbody tr:last-child > th,
    .v-table tbody tr:last-child > td,
    .v-table .cell-rowspan-full {
      border-bottom: ${outerW} solid ${T.outerBorderColor};
    }
    .v-table tr {
      break-inside: avoid;
      page-break-inside: avoid;
    }
    .v-label {
      background: ${T.labelBg};
      color: ${T.textSecondary};
      font-weight: 500;
      font-size: ${labelFontSize};
      text-align: center;
      white-space: nowrap;
    }
    .v-strong {
      font-weight: 600;
      color: ${T.textPrimary};
    }
    .v-num {
      font-variant-numeric: tabular-nums lining-nums;
      font-feature-settings: "tnum" 1, "lnum" 1;
    }
    .v-mono {
      font-family: ${T.monoFontStack};
      font-variant-numeric: tabular-nums lining-nums;
      font-feature-settings: "tnum" 1, "lnum" 1;
    }
    .v-amount {
      text-align: right;
      font-weight: 600;
      color: ${T.textStrong};
      white-space: nowrap;
      font-variant-numeric: tabular-nums lining-nums;
      font-feature-settings: "tnum" 1, "lnum" 1;
    }
    .v-money-row td:not(.v-label) {
      background: ${T.moneyHighlightBg};
    }
    .v-total-row td,
    .v-total-row th {
      background: ${T.theadBg};
      font-weight: 700;
      color: ${T.textStrong};
      border-top: 1px solid ${T.headerDividerColor};
    }
    .v-align-left { text-align: left; }
    .v-align-center { text-align: center; }
    .v-align-right { text-align: right; }
    .v-nowrap { white-space: nowrap; }
    .v-empty {
      text-align: center;
      color: ${T.textSubtle};
      padding: 8px;
    }
    .v-footer-note {
      margin-top: 7px;
      font-size: 7.8pt;
      line-height: 1.4;
      color: ${T.textMuted};
    }
  `.trim();
}

export interface PdfFooterTemplateOptions {
  /** 页脚字号，默认 `7.5pt` */
  fontSize?: string;
  /** 左侧补充说明（为空时页码居中展示） */
  leftText?: string;
  /** 左右内边距，默认 `12mm` */
  paddingX?: string;
}

/**
 * 构建 Chromium 独立帧页脚模板（`第 X 页 / 共 Y 页`，`7.5pt`）。
 * 显式声明独立帧系统字体栈（不依赖主文档 `@font-face`）与 `tabular-nums lining-nums`。
 */
export function buildPdfPageNumberFooterTemplate(
  options: PdfFooterTemplateOptions = {}
): string {
  const fontSize = options.fontSize ?? "7.5pt";
  const paddingX = options.paddingX ?? "12mm";
  const baseStyle = [
    "width:100%",
    `font-family:${VOUCHER_PDF_TOKENS.footerSystemFontStack}`,
    `font-size:${fontSize}`,
    "font-variant-numeric:tabular-nums lining-nums",
    "font-feature-settings:'tnum' 1,'lnum' 1",
    `color:${VOUCHER_PDF_TOKENS.textMuted}`,
    "box-sizing:border-box"
  ].join(";");

  if (options.leftText) {
    return `
      <div style="${baseStyle};display:flex;justify-content:space-between;align-items:center;padding:0 ${paddingX};">
        <span>${escapeHtml(options.leftText)}</span>
        <span>第 <span class="pageNumber"></span> 页 / 共 <span class="totalPages"></span> 页</span>
      </div>
    `.trim();
  }

  return `
    <div style="${baseStyle};text-align:center;">
      第 <span class="pageNumber"></span> 页 / 共 <span class="totalPages"></span> 页
    </div>
  `.trim();
}

export interface PdfHeaderTemplateOptions {
  leftText?: string;
  rightText?: string;
  fontSize?: string;
  paddingX?: string;
}

/**
 * 构建 Chromium 独立帧页眉模板（用于多页附页、历史收货单与照片证据页的单号标识）。
 * 显式声明独立帧系统字体栈（不依赖主文档 `@font-face`）。
 */
export function buildPdfHeaderTemplate(options: PdfHeaderTemplateOptions): string {
  const fontSize = options.fontSize ?? "7.5pt";
  const paddingX = options.paddingX ?? "12mm";
  const style = [
    "width:100%",
    "display:flex",
    "justify-content:space-between",
    "align-items:center",
    `padding:0 ${paddingX}`,
    `font-family:${VOUCHER_PDF_TOKENS.footerSystemFontStack}`,
    `font-size:${fontSize}`,
    "font-variant-numeric:tabular-nums lining-nums",
    "font-feature-settings:'tnum' 1,'lnum' 1",
    `color:${VOUCHER_PDF_TOKENS.textMuted}`,
    "box-sizing:border-box"
  ].join(";");
  return `
    <div style="${style}">
      <span>${escapeHtml(options.leftText ?? "")}</span>
      <span>${escapeHtml(options.rightText ?? "")}</span>
    </div>
  `.trim();
}
