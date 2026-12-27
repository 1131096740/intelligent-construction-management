export type ApprovalPeekTabKey = "pendingApproval" | "startedByMe" | "participated" | "viewable";
export type ApprovalPeekStatusTheme = "default" | "primary" | "warning" | "danger" | "success";

export interface ApprovalPeekRow {
  businessType?: string;
  businessTypeLabel: string;
  projectName: string;
  scopeDisplayText?: string;
  summary: string;
  summaryTags?: string[];
  amountText: string;
  statusLabel: string;
  statusTheme: ApprovalPeekStatusTheme;
  overdue: boolean;
  overdueText: string;
  parallelCompletionText: string;
  currentHandlerSubtitle?: string | null;
  currentHandlerNames?: string[];
  currentHandlerMode?: "single" | "any" | "all";
  currentNode: string;
  payerName: string;
  payeeName: string;
  payerLabel: string;
  payeeLabel: string;
  isRejected: boolean;
  nextAction: string;
  handlerName: string;
  purchaserName?: string;
  applicantName: string;
  applicantRoleLabel?: string;
  businessCode: string;
  submittedAt: string | null;
  submittedAtText: string;
  stayedText: string;
  targetPath: string | null;
  actionGroup?: "approval" | "review";
  workItem?: {
    actionGroup?: string;
    type?: string;
  };
  latestInAppReminder?: {
    id: string;
    actorName: string;
    remindedAt: string;
    note: string | null;
  } | null;
}

export interface ApprovalPeopleSummaryInput {
  handlerName?: string | null;
  applicantName?: string | null;
  purchaserName?: string | null;
  businessType?: string | null;
  businessTypeLabel?: string | null;
}

export interface ApprovalPeopleSummary {
  handlerName: string;
  applicantName: string;
  purchaserName: string;
  peoplePrimaryText: string;
  peopleSubText: string;
  showDistinctPurchaser: boolean;
  isHandlerAlsoPurchaser: boolean;
  showDistinctApplicant: boolean;
  applicantRoleLabel: string;
}

const EMPTY_SUMMARY_PLACEHOLDERS = new Set(["", "-", "—"]);

const COMPANY_OWN_FUNDS_BUSINESS_TYPES = new Set([
  "company_transfer",
  "fund_account_balance_registration",
  "registered_principal_return",
  "outbound_loan",
  "outbound_loan_write_off",
  "outbound_loan_backfill",
  "outbound_loan_repayment",
  "loan_bilateral_offset"
]);

const COMPANY_DAILY_BUSINESS_TYPES = new Set([
  "expense_claim",
  "general_procurement"
]);

const PREFORMATTED_YUAN_AMOUNT_RE =
  /^([-+−]?)\s*[¥￥]\s*([-+−]?)\s*(\d[\d,]*(?:\.\d+)?)(?:\s*元)?$/u;
const PREFORMATTED_YUAN_SUFFIX_RE =
  /^([-+−]?)\s*(\d[\d,]*(?:\.\d+)?)\s*元$/u;

function cleanText(value: string | null | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

export function normalizeSummaryTags(tags?: readonly string[] | null): string[] {
  if (!Array.isArray(tags)) return [];
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const raw of tags) {
    const text = cleanText(raw);
    if (!text || EMPTY_SUMMARY_PLACEHOLDERS.has(text) || seen.has(text)) continue;
    seen.add(text);
    normalized.push(text);
  }
  return normalized;
}

export function isSummaryRiskTag(tag: string): boolean {
  const text = cleanText(tag);
  if (!text) return false;
  return (
    text.includes("无票") ||
    text.includes("无发票") ||
    text.includes("待补票") ||
    text.includes("欠票") ||
    text.includes("坏账")
  );
}

export function resolveVisibleSummaryTags(
  tags: readonly string[] | undefined,
  businessTypeLabel?: string | null,
  limit = 4
): string[] {
  const typeLabel = cleanText(businessTypeLabel);
  return normalizeSummaryTags(tags)
    .filter((tag) => tag !== typeLabel && !(typeLabel && tag.length >= 2 && typeLabel.includes(tag)))
    .slice(0, limit);
}

export function resolveApprovalScopeDisplayText(
  projectName?: string | null,
  summaryTags?: readonly string[],
  businessType?: string | null
): string {
  const project = cleanText(projectName);
  if (project && !EMPTY_SUMMARY_PLACEHOLDERS.has(project)) {
    return project;
  }
  const normalizedTags = normalizeSummaryTags(summaryTags);
  if (normalizedTags.includes("公司日常")) return "公司日常";
  if (normalizedTags.includes("公司自有资金")) return "公司自有资金";
  if (normalizedTags.includes("公司层面")) return "公司层面";
  const key = cleanText(businessType);
  if (COMPANY_OWN_FUNDS_BUSINESS_TYPES.has(key) || key.startsWith("outbound_loan")) {
    return "公司自有资金";
  }
  if (COMPANY_DAILY_BUSINESS_TYPES.has(key)) {
    return "公司日常";
  }
  return "公司层面";
}

export function resolveApprovalPeopleSummary(
  input: ApprovalPeopleSummaryInput
): ApprovalPeopleSummary {
  const rawHandler = cleanText(input.handlerName);
  const rawApplicant = cleanText(input.applicantName);
  const rawPurchaser = cleanText(input.purchaserName);
  const businessType = cleanText(input.businessType);
  const businessTypeLabel = cleanText(input.businessTypeLabel);

  const handler = rawHandler || rawApplicant || rawPurchaser || "—";
  const applicant = rawApplicant || rawHandler || "—";
  const purchaser = rawPurchaser;

  const isExpense =
    businessType === "expense_claim" ||
    businessType === "expense_reimbursement" ||
    businessTypeLabel.includes("报销");
  const applicantRoleLabel = isExpense ? "报销人" : "申请人";

  const isHandlerAlsoPurchaser = Boolean(purchaser && handler !== "—" && purchaser === handler);
  const showDistinctPurchaser = Boolean(purchaser && handler !== "—" && purchaser !== handler);
  const showDistinctApplicant = Boolean(
    rawApplicant &&
      handler !== "—" &&
      rawApplicant !== handler &&
      rawApplicant !== purchaser
  );

  let peoplePrimaryText = handler;
  if (handler !== "—") {
    if (isHandlerAlsoPurchaser) {
      peoplePrimaryText = `${handler}（采购）`;
    } else if (showDistinctApplicant) {
      peoplePrimaryText = `${handler}（代办）`;
    }
  }

  const subParts: string[] = [];
  if (isExpense) {
    if (showDistinctApplicant) subParts.push(`${applicantRoleLabel}：${rawApplicant}`);
    if (showDistinctPurchaser) subParts.push(`采购人：${purchaser}`);
  } else {
    if (showDistinctPurchaser) subParts.push(`采购人：${purchaser}`);
    if (showDistinctApplicant) subParts.push(`${applicantRoleLabel}：${rawApplicant}`);
  }

  return {
    handlerName: handler,
    applicantName: applicant,
    purchaserName: purchaser,
    peoplePrimaryText,
    peopleSubText: subParts.join(" · "),
    showDistinctPurchaser,
    isHandlerAlsoPurchaser,
    showDistinctApplicant,
    applicantRoleLabel
  };
}

export function normalizeApprovalAmount(
  amountText: string | null | undefined
): string | null {
  const trimmed = cleanText(amountText);
  if (!trimmed || trimmed === "—" || trimmed === "-") return null;
  const symbolMatch = PREFORMATTED_YUAN_AMOUNT_RE.exec(trimmed);
  if (symbolMatch) {
    const signRaw = symbolMatch[1] || symbolMatch[2] || "";
    const sign = signRaw === "-" || signRaw === "−" ? "-" : "";
    return `${sign}${symbolMatch[3]}`;
  }
  const suffixMatch = PREFORMATTED_YUAN_SUFFIX_RE.exec(trimmed);
  if (suffixMatch) {
    const sign = suffixMatch[1] === "-" || suffixMatch[1] === "−" ? "-" : "";
    return `${sign}${suffixMatch[2]}`;
  }
  return trimmed;
}

export function isApprovalPeekReviewItem(
  row: Pick<ApprovalPeekRow, "actionGroup" | "workItem">
): boolean {
  if (row.actionGroup === "review") return true;
  if (row.workItem?.actionGroup === "review") return true;
  if (row.workItem?.actionGroup === "approval") return false;
  return row.workItem?.type === "archive";
}
