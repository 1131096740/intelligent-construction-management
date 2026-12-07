import type { ApprovalDutySmsIntent } from "./approval-duty-sms-intent";

export type ApprovalSmsDomain =
  | "contract"
  | "settlement"
  | "payment"
  | "procurement"
  | "expense"
  | "fund_ledger"
  | "generic";

export type ApprovalSmsTemplateKind = "duty" | "rejected" | "overdue";

export interface ApprovalSmsRoute {
  domain: ApprovalSmsDomain;
  kind: ApprovalSmsTemplateKind;
}

const DUTY_ENV_KEYS: Record<ApprovalSmsDomain, string> = {
  contract: "APPROVAL_SMS_TEMPLATE_CONTRACT_DUTY_ID",
  settlement: "APPROVAL_SMS_TEMPLATE_SETTLEMENT_DUTY_ID",
  payment: "APPROVAL_SMS_TEMPLATE_PAYMENT_DUTY_ID",
  procurement: "APPROVAL_SMS_TEMPLATE_PROCUREMENT_DUTY_ID",
  expense: "APPROVAL_SMS_TEMPLATE_EXPENSE_DUTY_ID",
  fund_ledger: "APPROVAL_SMS_TEMPLATE_FUND_LEDGER_DUTY_ID",
  generic: "APPROVAL_SMS_GENERIC_TEMPLATE_ID"
};

const REJECTED_ENV_KEYS: Record<ApprovalSmsDomain, string> = {
  contract: "APPROVAL_SMS_TEMPLATE_CONTRACT_REJECTED_ID",
  settlement: "APPROVAL_SMS_TEMPLATE_SETTLEMENT_REJECTED_ID",
  payment: "APPROVAL_SMS_TEMPLATE_PAYMENT_REJECTED_ID",
  procurement: "APPROVAL_SMS_TEMPLATE_PROCUREMENT_REJECTED_ID",
  expense: "APPROVAL_SMS_TEMPLATE_EXPENSE_REJECTED_ID",
  fund_ledger: "APPROVAL_SMS_TEMPLATE_FUND_LEDGER_REJECTED_ID",
  generic: "APPROVAL_SMS_TEMPLATE_GENERIC_REJECTED_ID"
};

export const APPROVAL_SMS_OVERDUE_TEMPLATE_ENV = "APPROVAL_SMS_TEMPLATE_OVERDUE_ID";
export const APPROVAL_SMS_GENERIC_REJECTED_TEMPLATE_ENV = "APPROVAL_SMS_TEMPLATE_GENERIC_REJECTED_ID";

const BUSINESS_TYPE_DOMAIN_MAP: Record<string, ApprovalSmsDomain> = {
  // Contract
  contract_version: "contract",
  contract_work_completion: "contract",
  contract_economic_review: "contract",
  contract_seal: "contract",
  contract_archive: "contract",
  contract_template: "contract",
  layout_template: "contract",
  standard_clause: "contract",
  contract_duty_notification: "contract",
  contract_work_completion_duty_notification: "contract",
  economic_finance_duty_notification: "contract",
  // Settlement
  settlement: "settlement",
  project_settlement_exception_quota: "settlement",
  settlement_archive: "settlement",
  signed_settlement: "settlement",
  signed_contract_settlement: "settlement",
  affiliate_settlement: "settlement",
  upstream_settlement: "settlement",
  settlement_template: "settlement",
  settlement_signed_archive_duty_notification: "settlement",
  signed_settlement_duty_notification: "settlement",
  // Payment
  payment_request: "payment",
  spot_procurement_payment: "payment",
  payment_approval_notification: "payment",
  registered_payment_execution: "payment",
  spot_payment_execution_duty_notification: "payment",
  spot_payment_rejection_duty_notification: "payment",
  // Procurement
  spot_procurement_version: "procurement",
  general_procurement: "procurement",
  receipt_review: "procurement",
  spot_procurement_receipt: "procurement",
  abnormal_termination: "procurement",
  actual_purchase_batch: "procurement",
  spot_procurement_receipt_review_duty_notification: "procurement",
  // Expense
  expense_claim: "expense",
  project_expense_request: "expense",
  loan_repayment: "expense",
  expense_claim_funding_duty_notification: "expense",
  expense_claim_approval_duty_notification: "expense",
  // Fund & Ledger
  fund_execution_case: "fund_ledger",
  company_transfer: "fund_ledger",
  project_financing_quota: "fund_ledger",
  contract_bank_verification: "fund_ledger",
  contract_proxy_execution: "fund_ledger",
  upward_contract_amount_revision: "fund_ledger",
  upward_receipt_match: "fund_ledger",
  tax_fact_review: "fund_ledger",
  contract_tax_fact_revision: "fund_ledger",
  takeover_review: "fund_ledger",
  takeover_batch_review: "fund_ledger",
  takeover_contract_confirm: "fund_ledger",
  takeover_finance_confirm: "fund_ledger",
  takeover_correction: "fund_ledger",
  contract_takeover_correction: "fund_ledger",
  contract_takeover_batch: "fund_ledger",
  no_invoice: "fund_ledger",
  invoice_exception: "fund_ledger",
  no_invoice_confirmation: "fund_ledger",
  invoice_exception_confirmation: "fund_ledger",
  upstream_fund: "fund_ledger",
  affiliate_contract: "fund_ledger",
  affiliate_payment: "fund_ledger",
  affiliate_company_contract: "fund_ledger",
  owner_contract: "fund_ledger",
  fund_balance_review: "fund_ledger",
  fund_balance_review_duty_notification: "fund_ledger",
  fund_principal_return_duty_notification: "fund_ledger",
  fund_account_transfer_duty_notification: "fund_ledger",
  company_transfer_duty_notification: "fund_ledger",
  contract_bank_verification_duty_notification: "fund_ledger",
  contract_proxy_execution_duty_notification: "fund_ledger",
  upward_contract_amount_duty_notification: "fund_ledger",
  upward_receipt_match_duty_notification: "fund_ledger",
  independent_rejection_duty_notification: "fund_ledger",
  // Generic
  employee_registration: "generic"
};

export function resolveSmsDomainFromBusinessType(businessType: string | null | undefined): ApprovalSmsDomain {
  if (!businessType) return "generic";
  return BUSINESS_TYPE_DOMAIN_MAP[businessType.trim()] ?? "generic";
}

function isRejectedText(text: string): boolean {
  return /退回|驳回/u.test(text);
}

export function inferSmsDomainFromLabel(label?: string, targetPath?: string): ApprovalSmsDomain {
  if (targetPath) {
    if (targetPath.startsWith("/合同管理/")) return "contract";
    if (targetPath.startsWith("/结算管理/")) return "settlement";
    if (targetPath.startsWith("/付款管理/") || targetPath.startsWith("/零星材料付款/")) return "payment";
    if (targetPath.startsWith("/零星采购/") || targetPath.startsWith("/零星采购收货/") || targetPath.startsWith("/综合采购申请/")) {
      return "procurement";
    }
    if (targetPath.startsWith("/费用与报销/")) return "expense";
    if (targetPath.startsWith("/资金余额复核/") || targetPath.startsWith("/垫资本金归还/") || targetPath.startsWith("/资金账户") || targetPath.startsWith("/公司互转台账")) {
      return "fund_ledger";
    }
    if (targetPath.startsWith("/审批中心?review=")) {
      const match = /independent(?:%3A|:)([a-z_]+)(?:%3A|:)/u.exec(targetPath);
      if (match) return resolveSmsDomainFromBusinessType(match[1]);
    }
  }
  const text = (label ?? "").trim();
  if (!text) return "generic";
  if (/员工入职|入职审核|入职申请/u.test(text)) return "generic";
  if (/零采付款|零星材料付款|零星材料待实付|付款申请|付款审批|付款待办|实际付款|出纳付款/u.test(text)) return "payment";
  if (/已签结算|结算例外额度|结算审批|结算归档|结算模板|上游结算|施工企业结算|结算业务|结算待办/u.test(text)) return "settlement";
  if (/零星采购|零采|综合采购|收货复核|采购批次|异常终止/u.test(text)) return "procurement";
  if (/费用报销|费用审批|费用待办|项目支出|员工还款|借款/u.test(text)) return "expense";
  if (/资金|公司互转|垫资|银行流水|代付|对上合同金额|对上到账|历史接管|税务|票据|上游资金|挂靠公司合同|施工企业合同|施工企业付款|业主主合同/u.test(text)) {
    return "fund_ledger";
  }
  if (/合同|用章|履约|版式模板|标准条款/u.test(text)) return "contract";
  return "generic";
}

export function inferSmsRouteFromDutyIntent(intent: ApprovalDutySmsIntent): ApprovalSmsRoute {
  if (intent.smsRoute) return intent.smsRoute;
  const domain = inferSmsDomainFromLabel(intent.businessLabel, intent.targetPath);
  const kind: ApprovalSmsTemplateKind = isRejectedText(`${intent.businessLabel} ${intent.dutyName}`) ? "rejected" : "duty";
  return { domain, kind };
}

export function inferSmsRouteFromLegacyLabel(businessLabel?: string, nodeName?: string): ApprovalSmsRoute {
  const domain = inferSmsDomainFromLabel(businessLabel);
  const kind: ApprovalSmsTemplateKind = isRejectedText(`${businessLabel ?? ""} ${nodeName ?? ""}`) ? "rejected" : "duty";
  return { domain, kind };
}

function validTemplateId(raw: string | undefined, env: NodeJS.ProcessEnv): string | null {
  const id = raw?.trim();
  if (!id) return null;
  if (id === env.APPROVAL_SMS_TEMPLATE_ID?.trim() || id === env.APPROVAL_SMS_RICH_TEMPLATE_ID?.trim()) return null;
  return id;
}

export function resolveGenericApprovalSmsTemplateId(env: NodeJS.ProcessEnv = process.env): string | null {
  return validTemplateId(env.APPROVAL_SMS_GENERIC_TEMPLATE_ID, env);
}

/**
 * Resolve the pure-text Tencent Cloud template ID for a route with graceful fallback:
 * - duty(domain)     -> domain duty -> generic duty
 * - rejected(domain) -> domain rejected -> generic rejected -> generic duty
 * - overdue          -> overdue -> generic duty
 * Always refuses legacy parameterized template IDs (APPROVAL_SMS_TEMPLATE_ID / APPROVAL_SMS_RICH_TEMPLATE_ID).
 */
export function resolveTencentSmsTemplateId(
  route: ApprovalSmsRoute,
  env: NodeJS.ProcessEnv = process.env
): string | null {
  const genericId = resolveGenericApprovalSmsTemplateId(env);
  if (!genericId) return null;

  if (route.kind === "overdue") {
    return validTemplateId(env[APPROVAL_SMS_OVERDUE_TEMPLATE_ENV], env) ?? genericId;
  }
  if (route.kind === "rejected") {
    return (
      validTemplateId(env[REJECTED_ENV_KEYS[route.domain]], env) ??
      validTemplateId(env[APPROVAL_SMS_GENERIC_REJECTED_TEMPLATE_ENV], env) ??
      genericId
    );
  }
  return validTemplateId(env[DUTY_ENV_KEYS[route.domain]], env) ?? genericId;
}
