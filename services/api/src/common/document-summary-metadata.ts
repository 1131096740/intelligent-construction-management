import {
  GENERAL_PROCUREMENT_CATEGORIES,
  canonicalContractTypeLabel
} from "@jiangkong/shared-domain";

export const SUMMARY_TAG_MAX_ITEMS = 4;
export const SUMMARY_TAG_MAX_LENGTH = 14;

export function cleanSummaryText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function clipSummaryTag(text: string, maxLen: number): string {
  const chars = Array.from(text);
  if (chars.length <= maxLen) return text;
  if (maxLen <= 1) return chars.slice(0, maxLen).join("");
  return `${chars.slice(0, maxLen - 1).join("")}…`;
}

export function buildSummaryTags(
  candidates: ReadonlyArray<string | null | undefined>,
  maxItems = SUMMARY_TAG_MAX_ITEMS,
  maxLen = SUMMARY_TAG_MAX_LENGTH
): string[] | undefined {
  const tags: string[] = [];
  const seen = new Set<string>();
  for (const raw of candidates) {
    const clean = cleanSummaryText(raw);
    if (!clean) continue;
    const clipped = clipSummaryTag(clean, maxLen);
    if (seen.has(clipped)) continue;
    seen.add(clipped);
    tags.push(clipped);
    if (tags.length >= maxItems) break;
  }
  return tags.length ? tags : undefined;
}

export function formatContractTypeShortLabel(
  contractTypeKey?: string | null,
  settlementMode?: string | null,
  relationship?: "inside" | "outside" | "upward" | null
): string | null {
  const label = canonicalContractTypeLabel(contractTypeKey, settlementMode, {
    relationship,
    short: true,
    fallback: ""
  });
  return label || null;
}

export function formatSigningSubjectTag(
  signingSubjectType?: string | null
): string | null {
  if (signingSubjectType === "our_company") return "表内";
  if (signingSubjectType === "affiliate") return "表外";
  if (signingSubjectType === "upward") return "对上";
  return null;
}

export function formatContractChangeTag(
  changeType?: string | null,
  changeDirection?: string | null
): string | null {
  if (changeType === "original") return "新签";
  if (changeType === "change") {
    if (changeDirection === "increase") return "重大变更·调增";
    if (changeDirection === "decrease") return "重大变更·调减";
    return "重大变更";
  }
  if (changeType === "supplement") return "补充协议";
  if (changeType === "historical_takeover") return "历史接管";
  return null;
}

export function formatContractSummary(
  contractName: string | null | undefined,
  changeType?: string | null,
  changeDirection?: string | null,
  changeReason?: string | null
): string | null {
  const name = cleanSummaryText(contractName);
  const reason = cleanSummaryText(changeReason);
  if ((changeType === "change" || changeType === "supplement") && reason) {
    const prefix =
      changeType === "supplement"
        ? "【补充协议】"
        : changeDirection === "increase"
          ? "【变更·调增】"
          : changeDirection === "decrease"
            ? "【变更·调减】"
            : "【变更】";
    if (!name) return `${prefix}${reason}`;
    if (reason === name) return `${prefix}${name}`;
    return `${prefix}${name} · ${reason}`;
  }
  return name;
}

export function formatDecimalPercent(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const raw =
    typeof value === "object" && value !== null && "toString" in value
      ? String(value)
      : String(value);
  const trimmed = raw.trim().replace(/%$/u, "");
  if (!trimmed || !/^\d+(?:\.\d+)?$/u.test(trimmed)) return null;
  const normalized = trimmed
    .replace(/(\.\d*?[1-9])0+$/u, "$1")
    .replace(/\.0+$/u, "");
  return `${normalized}%`;
}

export function formatTaxRateBpsTag(
  taxRateBps: number | null | undefined
): string | null {
  if (typeof taxRateBps !== "number" || !Number.isFinite(taxRateBps) || taxRateBps <= 0) {
    return null;
  }
  const intBps = Math.trunc(taxRateBps);
  const whole = Math.trunc(intBps / 100);
  const frac = Math.abs(intBps % 100);
  const pct =
    frac === 0
      ? `${whole}%`
      : `${whole}.${String(frac).padStart(2, "0").replace(/0+$/u, "")}%`;
  return `税率 ${pct}`;
}

export function formatContractInvoiceTaxTag(
  invoiceType?: string | null,
  defaultTaxRatePercent?: unknown
): string | null {
  const invoiceShort =
    invoiceType === "vat_special"
      ? "专票"
      : invoiceType === "vat_general"
        ? "普票"
        : invoiceType === "no_invoice"
          ? "无票"
          : null;
  const rateText = formatDecimalPercent(defaultTaxRatePercent);
  if (invoiceShort && rateText && invoiceShort !== "无票") {
    return `${invoiceShort} ${rateText}`;
  }
  if (invoiceShort) return invoiceShort;
  if (rateText) return `税率 ${rateText}`;
  return null;
}

export function formatPaymentRequestNatureShortTag(
  sourceType?: string | null,
  settlementId?: string | null
): string | null {
  if (sourceType === "contract_advance") return "合同预付";
  if (sourceType === "contract_due") return "按约直付";
  if (sourceType === "affiliate_direct_payment") return "表外直付";
  if (
    sourceType === "settlement" ||
    sourceType === "signed_settlement" ||
    sourceType === "affiliate_settlement_fact"
  ) {
    return "结算付款";
  }
  if (settlementId) return "结算付款";
  return null;
}

export function formatPaymentLedgerSourceLabel(
  sourceType?: string | null,
  settlementId?: string | null,
  signedSettlementId?: string | null
): string {
  if (sourceType === "contract_advance") return "合同预付款";
  if (sourceType === "contract_due") return "按合同约定直付";
  if (sourceType === "affiliate_settlement_fact") return "表外结算付款";
  if (sourceType === "affiliate_direct_payment") return "表外直接付款";
  if (sourceType === "historical_takeover") return "历史接管期初";
  if (
    sourceType === "settlement" ||
    sourceType === "signed_settlement" ||
    settlementId ||
    signedSettlementId
  ) {
    return "结算付款";
  }
  return "合同付款";
}

export function buildPaymentSummaryTags(input: {
  sourceType?: string | null;
  settlementId?: string | null;
  signingSubjectType?: string | null;
  paymentSubjectType?: string | null;
  affiliateContractFactId?: string | null;
  contractTypeKey?: string | null;
  settlementMode?: string | null;
  order?: "nature_first" | "subject_first";
}): string[] | undefined {
  const natureTag = formatPaymentRequestNatureShortTag(
    input.sourceType,
    input.settlementId
  );
  const isAffiliate =
    input.signingSubjectType === "affiliate" ||
    input.paymentSubjectType === "affiliate" ||
    Boolean(input.affiliateContractFactId) ||
    input.sourceType === "affiliate_direct_payment" ||
    input.sourceType === "affiliate_settlement_fact";
  const rawSubjectTag =
    formatSigningSubjectTag(input.signingSubjectType) ??
    (isAffiliate
      ? "表外"
      : input.paymentSubjectType === "our_company"
        ? "表内"
        : null);
  const subjectTag =
    natureTag === "表外直付" && rawSubjectTag === "表外"
      ? null
      : rawSubjectTag;
  const contractTypeTag = formatContractTypeShortLabel(
    input.contractTypeKey,
    input.settlementMode,
    isAffiliate ? "outside" : "inside"
  );
  if (input.order === "subject_first") {
    return buildSummaryTags([subjectTag, contractTypeTag, natureTag]);
  }
  return buildSummaryTags([natureTag, subjectTag, contractTypeTag]);
}

export function formatItemListSummary(
  names: ReadonlyArray<string | null | undefined>
): string | null {
  const clean = names
    .map((name) => cleanSummaryText(name))
    .filter((name): name is string => Boolean(name));
  if (!clean.length) return null;
  if (clean.length <= 2) return clean.join("、");
  return `${clean.slice(0, 2).join("、")}等${clean.length}项`;
}

function normalizeSpotRateLabel(raw?: string | null): string | null {
  const clean = cleanSummaryText(raw);
  if (!clean) return null;
  const pctMatch = /(\d+(?:\.\d+)?)\s*%/u.exec(clean);
  if (pctMatch) {
    return formatDecimalPercent(pctMatch[1]);
  }
  return formatDecimalPercent(clean);
}

function collapseSpotInvoiceTags(tags: readonly string[]): string | null {
  const unique = [...new Set(tags.filter(Boolean))];
  if (!unique.length) return null;
  if (unique.length === 1) return unique[0]!;
  if (unique.every((tag) => tag.startsWith("专票"))) return "专票·多税率";
  if (unique.every((tag) => tag.startsWith("普票"))) return "普票·多税率";
  return "混合票据";
}

export function summarizeSpotProcurementVersionInvoiceTag(
  lines: ReadonlyArray<{
    invoiceMode?: string | null;
    invoiceType?: string | null;
    vatRateLabelSnapshot?: string | null;
  }>
): string | null {
  const tags: string[] = [];
  for (const line of lines) {
    const rate = normalizeSpotRateLabel(line.vatRateLabelSnapshot);
    if (line.invoiceType === "vat_special") {
      tags.push(rate ? `专票 ${rate}` : "专票");
    } else if (line.invoiceType === "vat_general") {
      tags.push(rate ? `普票 ${rate}` : "普票");
    } else if (line.invoiceMode === "no_invoice") {
      tags.push("无票");
    }
  }
  return collapseSpotInvoiceTags(tags);
}

export function summarizeSpotPaymentInvoiceTag(
  lines: ReadonlyArray<{
    expectedInvoiceCondition?: string | null;
    vatRateLabelSnapshot?: string | null;
  }>
): string | null {
  const tags: string[] = [];
  for (const line of lines) {
    const rate = normalizeSpotRateLabel(line.vatRateLabelSnapshot);
    if (line.expectedInvoiceCondition === "vat_special") {
      tags.push(rate ? `专票 ${rate}` : "专票");
    } else if (line.expectedInvoiceCondition === "vat_general") {
      tags.push(rate ? `普票 ${rate}` : "普票");
    } else if (line.expectedInvoiceCondition === "no_invoice") {
      tags.push("无票");
    } else if (line.expectedInvoiceCondition === "expected") {
      tags.push("预计开票");
    } else if (line.expectedInvoiceCondition === "not_required") {
      tags.push("无需开票");
    }
  }
  return collapseSpotInvoiceTags(tags);
}

export function formatGeneralProcurementCategoryLabel(
  category?: string | null
): string | null {
  const clean = cleanSummaryText(category);
  if (!clean) return null;
  const matched = GENERAL_PROCUREMENT_CATEGORIES.find(
    (item) => item.key === clean
  );
  if (matched) return matched.label;
  return /[\u4e00-\u9fff]/u.test(clean) ? clean : null;
}

export function extractGeneralProcurementLineNames(lines: unknown): string[] {
  if (!Array.isArray(lines)) return [];
  const names: string[] = [];
  for (const raw of lines) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const record = raw as Record<string, unknown>;
    const candidate =
      cleanSummaryText(record.name) ??
      cleanSummaryText(record.itemName) ??
      cleanSummaryText(record.materialName);
    if (candidate) names.push(candidate);
  }
  return names;
}

export function formatGeneralProcurementSummary(
  reason: string | null | undefined,
  lines: unknown,
  fallback?: string | null
): string | null {
  const cleanReason = cleanSummaryText(reason);
  const itemSummary = formatItemListSummary(
    extractGeneralProcurementLineNames(lines)
  );
  if (cleanReason && itemSummary) {
    if (cleanReason.includes(itemSummary)) return cleanReason;
    if (itemSummary.includes(cleanReason)) return itemSummary;
    return `${cleanReason} · ${itemSummary}`;
  }
  return cleanReason ?? itemSummary ?? cleanSummaryText(fallback);
}

export function formatExternalContractSummary(
  contractName: string | null | undefined,
  summary: string | null | undefined,
  fallback?: string | null
): string | null {
  const cleanName = cleanSummaryText(contractName);
  const cleanDetail = cleanSummaryText(summary);
  if (
    cleanName &&
    cleanDetail &&
    cleanDetail !== cleanName &&
    !cleanName.includes(cleanDetail)
  ) {
    return `${cleanName} · ${cleanDetail}`;
  }
  return cleanName ?? cleanDetail ?? cleanSummaryText(fallback);
}

export function formatSpotPaymentSummary(
  materialSummary: string | null | undefined,
  paymentNote: string | null | undefined,
  payeeName: string | null | undefined,
  code: string | null | undefined
): string | null {
  const cleanMat = cleanSummaryText(materialSummary);
  const cleanNote = cleanSummaryText(paymentNote);
  const parts = [
    cleanMat,
    cleanNote && cleanNote !== cleanMat ? cleanNote : null
  ].filter((part): part is string => Boolean(part));
  if (parts.length) return parts.join(" · ");
  const cleanPayee = cleanSummaryText(payeeName);
  if (cleanPayee) return `零星材料付款（${cleanPayee}）`;
  return cleanSummaryText(code);
}

export function summarizeExpenseClaimLines(
  lines: ReadonlyArray<{
    evidenceType?: string | null;
    receiptCount?: number | null;
    expenseCategory?: string | null;
  }>
): { invoiceSummary: string | null; primaryCategory: string | null } {
  if (!lines.length) {
    return { invoiceSummary: null, primaryCategory: null };
  }
  const invoiceLines = lines.filter((line) => line.evidenceType === "invoice");
  const otherLines = lines.filter(
    (line) => line.evidenceType === "receipt_or_other"
  );
  const noneLines = lines.filter((line) => line.evidenceType === "none");
  const invoiceReceiptCount = invoiceLines.reduce(
    (sum, line) => sum + Math.max(0, Math.trunc(Number(line.receiptCount ?? 0) || 0)),
    0
  );
  const otherReceiptCount = otherLines.reduce(
    (sum, line) => sum + Math.max(0, Math.trunc(Number(line.receiptCount ?? 0) || 0)),
    0
  );

  let invoiceSummary: string | null = null;
  if (
    invoiceLines.length > 0 &&
    noneLines.length === 0 &&
    otherLines.length === 0
  ) {
    invoiceSummary =
      invoiceReceiptCount > 0 ? `有发票（${invoiceReceiptCount}张）` : "有发票";
  } else if (
    noneLines.length > 0 &&
    (invoiceLines.length > 0 || otherLines.length > 0)
  ) {
    invoiceSummary = "含无票明细";
  } else if (invoiceLines.length > 0 && otherLines.length > 0) {
    invoiceSummary =
      invoiceReceiptCount > 0
        ? `有发票（${invoiceReceiptCount}张）`
        : "有发票·含收据";
  } else if (otherLines.length > 0) {
    invoiceSummary =
      otherReceiptCount > 0
        ? `收据凭证（${otherReceiptCount}张）`
        : "收据/其他凭证";
  } else if (noneLines.length > 0) {
    invoiceSummary = "无发票";
  }

  let primaryCategory: string | null = null;
  for (const line of lines) {
    const rawCat = cleanSummaryText(line.expenseCategory);
    if (!rawCat) continue;
    if (rawCat.startsWith("procurement_")) {
      const mapped = formatGeneralProcurementCategoryLabel(
        rawCat.slice("procurement_".length)
      );
      primaryCategory = mapped ?? rawCat;
    } else {
      primaryCategory = rawCat;
    }
    break;
  }

  return { invoiceSummary, primaryCategory };
}
