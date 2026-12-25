import { computeExpensePayeeIdentity, normName } from "@jiangkong/shared-domain";

export interface ExpensePayeeDisplayInput {
  applicantUserId?: string | null;
  applicantNameSnapshot?: string | null;
  payeeNameSnapshot?: string | null;
  payeeAccountNameSnapshot?: string | null;
}

/**
 * 统一费用收款方展示解析口径：
 * 优先取收款对象（payeeNameSnapshot），其次收款户名（payeeAccountNameSnapshot），
 * 最后回退至实际报销人 / 借款人（applicantNameSnapshot）。
 */
export function resolveExpensePayeeDisplay(
  row: ExpensePayeeDisplayInput | null | undefined,
  fallback = "未填写"
): string {
  if (!row) return fallback;
  const resolved = computeExpensePayeeIdentity({
    applicantUserId: row.applicantUserId,
    applicantNameSnapshot: row.applicantNameSnapshot,
    payeeNameSnapshot: row.payeeNameSnapshot,
    payeeAccountNameSnapshot: row.payeeAccountNameSnapshot
  }).effectivePayeeName;
  return resolved || fallback;
}

/**
 * 统一资金工作台收款对象列展示口径（与顶部按收款人一键全选、批量条一致）：
 * 优先取 effectivePayeeName，其次 payeeName，最后回退至「未登记」。
 */
export function resolveFundsWorkbenchPayeeDisplay(
  row: { effectivePayeeName?: string | null; payeeName?: string | null } | null | undefined,
  fallback = "未登记"
): string {
  if (!row) return fallback;
  return normName(row.effectivePayeeName) || normName(row.payeeName) || fallback;
}

/**
 * 统一资金工作台付款主体列展示口径：
 * 去除空白后无有效名称时统一回退至「来源单据补全」。
 */
export function resolveFundsWorkbenchPayerDisplay(
  row: { payerName?: string | null } | null | undefined,
  fallback = "来源单据补全"
): string {
  if (!row) return fallback;
  return normName(row.payerName) || fallback;
}

/**
 * 将费用单收款方式归一化为标准枚举值（bank_transfer / cash / wechat / alipay），
 * 兼容历史上写入的中文文案（如「银行转账」「微信收款」「支付宝收款」「现金收款」）。
 */
export function normalizeExpensePaymentMethod(
  value: string | null | undefined,
  fallback = "bank_transfer"
): string {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!trimmed) return fallback;
  if (trimmed === "bank_transfer" || trimmed === "银行转账") return "bank_transfer";
  if (trimmed === "cash" || trimmed === "现金" || trimmed === "现金收款") return "cash";
  if (trimmed === "wechat" || trimmed === "微信" || trimmed === "微信收款") return "wechat";
  if (trimmed === "alipay" || trimmed === "支付宝" || trimmed === "支付宝收款") return "alipay";
  return trimmed;
}

export function formatExpensePaymentMethodLabel(
  value: string | null | undefined,
  fallback = "未填写"
): string {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!trimmed) return fallback;
  if (trimmed === "bank_transfer") return "银行转账";
  if (trimmed === "cash") return "现金";
  if (trimmed === "wechat") return "微信";
  if (trimmed === "alipay") return "支付宝";
  return /[\u4e00-\u9fff]/u.test(trimmed) && !/[A-Za-z_]/u.test(trimmed)
    ? trimmed
    : "其他方式";
}

export function isExpenseProxySubmission(
  applicantName: string | null | undefined,
  handlerName: string | null | undefined
): boolean {
  const applicant = normName(applicantName);
  const handler = normName(handlerName);
  return Boolean(applicant && handler && applicant !== handler);
}

export function formatExpenseOwnerDisplay(
  applicantName: string | null | undefined,
  handlerName: string | null | undefined
): string {
  const applicant = normName(applicantName);
  const handler = normName(handlerName);
  if (applicant && handler && applicant !== handler) {
    return `${applicant}（${handler}代办）`;
  }
  return applicant || handler || "";
}
