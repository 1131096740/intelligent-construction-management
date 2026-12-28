import type { ApprovalDutySmsIntent } from "./approval-duty-sms-intent";

export const APPROVAL_SMS_DOMAINS = [
  "contract",
  "settlement",
  "payment",
  "procurement",
  "expense",
  "fund_ledger",
  "payment_execution",
  "seal_archive",
  "employee_onboarding",
  "generic"
] as const;

export type ApprovalSmsDomain = (typeof APPROVAL_SMS_DOMAINS)[number];

export type ApprovalSmsTemplateKind =
  | "duty"
  | "rejected"
  | "overdue"
  | "remind"
  | "morning_digest"
  | "afternoon_digest"
  | "overdue_with_new";

export interface ApprovalSmsRoute {
  domain: ApprovalSmsDomain;
  kind: ApprovalSmsTemplateKind;
}

export function isApprovalSmsDomain(value: unknown): value is ApprovalSmsDomain {
  return typeof value === "string" && (APPROVAL_SMS_DOMAINS as readonly string[]).includes(value);
}

const DUTY_ENV_KEYS: Record<ApprovalSmsDomain, string> = {
  contract: "APPROVAL_SMS_TEMPLATE_CONTRACT_DUTY_ID",
  settlement: "APPROVAL_SMS_TEMPLATE_SETTLEMENT_DUTY_ID",
  payment: "APPROVAL_SMS_TEMPLATE_PAYMENT_DUTY_ID",
  procurement: "APPROVAL_SMS_TEMPLATE_PROCUREMENT_DUTY_ID",
  expense: "APPROVAL_SMS_TEMPLATE_EXPENSE_DUTY_ID",
  fund_ledger: "APPROVAL_SMS_TEMPLATE_FUND_LEDGER_DUTY_ID",
  payment_execution: "APPROVAL_SMS_TEMPLATE_PAYMENT_EXECUTION_DUTY_ID",
  seal_archive: "APPROVAL_SMS_TEMPLATE_SEAL_ARCHIVE_DUTY_ID",
  employee_onboarding: "APPROVAL_SMS_TEMPLATE_EMPLOYEE_ONBOARDING_DUTY_ID",
  generic: "APPROVAL_SMS_GENERIC_TEMPLATE_ID"
};

const DUTY_PARENT_FALLBACK_DOMAIN: Partial<Record<ApprovalSmsDomain, ApprovalSmsDomain>> = {
  payment_execution: "payment",
  seal_archive: "contract"
};

const REJECTED_ENV_KEYS: Record<ApprovalSmsDomain, string> = {
  contract: "APPROVAL_SMS_TEMPLATE_CONTRACT_REJECTED_ID",
  settlement: "APPROVAL_SMS_TEMPLATE_SETTLEMENT_REJECTED_ID",
  payment: "APPROVAL_SMS_TEMPLATE_PAYMENT_REJECTED_ID",
  procurement: "APPROVAL_SMS_TEMPLATE_PROCUREMENT_REJECTED_ID",
  expense: "APPROVAL_SMS_TEMPLATE_EXPENSE_REJECTED_ID",
  fund_ledger: "APPROVAL_SMS_TEMPLATE_FUND_LEDGER_REJECTED_ID",
  payment_execution: "APPROVAL_SMS_TEMPLATE_PAYMENT_REJECTED_ID",
  seal_archive: "APPROVAL_SMS_TEMPLATE_CONTRACT_REJECTED_ID",
  employee_onboarding: "APPROVAL_SMS_TEMPLATE_GENERIC_REJECTED_ID",
  generic: "APPROVAL_SMS_TEMPLATE_GENERIC_REJECTED_ID"
};

const REMIND_ENV_KEYS: Record<ApprovalSmsDomain, string> = {
  contract: "APPROVAL_SMS_TEMPLATE_CONTRACT_REMIND_ID",
  settlement: "APPROVAL_SMS_TEMPLATE_SETTLEMENT_REMIND_ID",
  payment: "APPROVAL_SMS_TEMPLATE_PAYMENT_REMIND_ID",
  procurement: "APPROVAL_SMS_TEMPLATE_PROCUREMENT_REMIND_ID",
  expense: "APPROVAL_SMS_TEMPLATE_EXPENSE_REMIND_ID",
  fund_ledger: "APPROVAL_SMS_TEMPLATE_FUND_LEDGER_REMIND_ID",
  payment_execution: "APPROVAL_SMS_TEMPLATE_PAYMENT_REMIND_ID",
  seal_archive: "APPROVAL_SMS_TEMPLATE_SEAL_ARCHIVE_REMIND_ID",
  employee_onboarding: "APPROVAL_SMS_TEMPLATE_EMPLOYEE_ONBOARDING_REMIND_ID",
  generic: "APPROVAL_SMS_TEMPLATE_GENERIC_REMIND_ID"
};

export const APPROVAL_SMS_OVERDUE_TEMPLATE_ENV = "APPROVAL_SMS_TEMPLATE_OVERDUE_ID";
export const APPROVAL_SMS_OVERDUE_WITH_NEW_TEMPLATE_ENV = "APPROVAL_SMS_TEMPLATE_OVERDUE_WITH_NEW_ID";
export const APPROVAL_SMS_MORNING_DIGEST_TEMPLATE_ENV = "APPROVAL_SMS_TEMPLATE_MORNING_DIGEST_ID";
export const APPROVAL_SMS_AFTERNOON_DIGEST_TEMPLATE_ENV = "APPROVAL_SMS_TEMPLATE_AFTERNOON_DIGEST_ID";
export const APPROVAL_SMS_GENERIC_REJECTED_TEMPLATE_ENV = "APPROVAL_SMS_TEMPLATE_GENERIC_REJECTED_ID";
export const APPROVAL_SMS_GENERIC_REMIND_TEMPLATE_ENV = "APPROVAL_SMS_TEMPLATE_GENERIC_REMIND_ID";

const BUSINESS_TYPE_DOMAIN_MAP: Record<string, ApprovalSmsDomain> = {
  // Contract
  contract_version: "contract",
  external_contract_application: "contract",
  owner_contract_supplement: "contract",
  contract_work_completion: "contract",
  contract_economic_review: "contract",
  contract_template: "contract",
  layout_template: "contract",
  standard_clause: "contract",
  contract_duty_notification: "contract",
  contract_v2_inside_duty_notification: "contract",
  contract_work_completion_duty_notification: "contract",
  economic_finance_duty_notification: "contract",
  contract_economic_finance_duty_notification: "contract",
  contract_signed_change: "contract",
  contract_signed_change_duty_notification: "contract",
  // Seal & Archive
  contract_seal: "seal_archive",
  contract_archive: "seal_archive",
  external_contract_seal: "seal_archive",
  external_contract_archive: "seal_archive",
  settlement_archive: "seal_archive",
  settlement_signed_archive_duty_notification: "seal_archive",
  // Settlement
  settlement: "settlement",
  project_settlement_exception_quota: "settlement",
  signed_settlement: "settlement",
  signed_contract_settlement: "settlement",
  affiliate_settlement: "settlement",
  upstream_settlement: "settlement",
  settlement_template: "settlement",
  signed_settlement_duty_notification: "settlement",
  // Payment (approval)
  payment_request: "payment",
  project_fund_plan: "payment",
  spot_procurement_payment: "payment",
  payment_approval_notification: "payment",
  payment_duty_notification_v1: "payment",
  spot_payment_rejection_duty_notification: "payment",
  temporary_contract_advance: "payment",
  temporary_contract_advance_expense_conversion: "payment",
  temporary_contract_advance_duty_notification: "payment",
  // Payment Execution (cashier disbursement after approval)
  registered_payment_execution: "payment_execution",
  registered_payment_execution_notification_v1: "payment_execution",
  spot_payment_execution_duty_notification: "payment_execution",
  expense_claim_funding_duty_notification: "payment_execution",
  outbound_loan_disbursement: "payment_execution",
  outbound_loan_disbursement_duty_notification: "payment_execution",
  outbound_loan_funding_duty_notification: "payment_execution",
  // Procurement
  spot_procurement_version: "procurement",
  general_procurement: "procurement",
  receipt_review: "procurement",
  spot_procurement_receipt: "procurement",
  abnormal_termination: "procurement",
  actual_purchase_batch: "procurement",
  actual_purchase_batch_correction: "procurement",
  general_request_duty_notification_v2: "procurement",
  spot_parallel_notification_v1: "procurement",
  spot_procurement_receipt_review_duty_notification: "procurement",
  spot_receipt_review_duty_notification: "procurement",
  // Expense (approval)
  expense_claim: "expense",
  project_expense_request: "expense",
  loan_repayment: "expense",
  expense_claim_approval_duty_notification: "expense",
  // Fund & Ledger
  fund_execution_case: "fund_ledger",
  company_transfer: "fund_ledger",
  company_transfer_final_review_duty_notification: "fund_ledger",
  company_transfer_cash_duty_notification: "fund_ledger",
  company_transfer_correction_duty_notification: "fund_ledger",
  project_financing_quota: "fund_ledger",
  contract_bank_verification: "fund_ledger",
  owned_bank_verification_duty_notification: "fund_ledger",
  project_bank_verification_duty_notification: "fund_ledger",
  contract_proxy_execution: "fund_ledger",
  contract_proxy_confirmation_duty_notification: "fund_ledger",
  upward_contract_amount_revision: "fund_ledger",
  upward_amount_revision_duty_notification: "fund_ledger",
  upward_receipt_match: "fund_ledger",
  upward_receipt_match_duty_notification: "fund_ledger",
  tax_fact_review: "fund_ledger",
  contract_tax_fact_revision: "fund_ledger",
  takeover_review: "fund_ledger",
  takeover_batch_review: "fund_ledger",
  takeover_contract_confirm: "fund_ledger",
  takeover_finance_confirm: "fund_ledger",
  takeover_contract_confirmation: "fund_ledger",
  takeover_finance_confirmation: "fund_ledger",
  contract_simple_takeover_cashier: "fund_ledger",
  contract_simple_takeover_finance_review: "fund_ledger",
  contract_simple_takeover_finance: "fund_ledger",
  contract_simple_takeover_review: "fund_ledger",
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
  fund_account_balance_registration: "fund_ledger",
  fund_balance_review_duty_notification: "fund_ledger",
  registered_principal_return: "fund_ledger",
  fund_principal_return_duty_notification: "fund_ledger",
  principal_return_duty_notification: "fund_ledger",
  registered_fund_transfer: "fund_ledger",
  public_cash_handover: "fund_ledger",
  company_transfer_original_debt_correction: "fund_ledger",
  operating_cost_attribution: "fund_ledger",
  payment_execution_correction: "fund_ledger",
  clearing_event: "fund_ledger",
  affiliate_clearing_authority: "fund_ledger",
  fund_movement: "fund_ledger",
  necessary_expense_reserve: "fund_ledger",
  project_fund_dispute: "fund_ledger",
  project_close_profit: "fund_ledger",
  operating_takeover_batch: "fund_ledger",
  company_history_expense_batch: "fund_ledger",
  contract_legacy_debt_offset: "fund_ledger",
  company_pool_receipt: "fund_ledger",
  fund_account_transfer_duty_notification: "fund_ledger",
  registered_fund_transfer_duty_notification: "fund_ledger",
  company_transfer_duty_notification: "fund_ledger",
  contract_bank_verification_duty_notification: "fund_ledger",
  contract_proxy_execution_duty_notification: "fund_ledger",
  upward_contract_amount_duty_notification: "fund_ledger",
  project_cash_return: "fund_ledger",
  fund_advance_receipt: "fund_ledger",
  registered_fund_advance_receipt: "fund_ledger",
  non_operating_income: "fund_ledger",
  offline_paid_backfill: "fund_ledger",
  principal_repayment_backfill: "fund_ledger",
  bank_fee_registration: "fund_ledger",
  outbound_loan: "fund_ledger",
  outbound_loan_approval_duty_notification: "fund_ledger",
  outbound_loan_duty_notification: "fund_ledger",
  outbound_loan_backfill: "fund_ledger",
  outbound_loan_backfill_duty_notification: "fund_ledger",
  outbound_loan_repayment: "fund_ledger",
  outbound_loan_repayment_duty_notification: "fund_ledger",
  outbound_loan_write_off: "fund_ledger",
  outbound_loan_write_off_duty_notification: "fund_ledger",
  loan_bilateral_offset: "fund_ledger",
  loan_bilateral_offset_duty_notification: "fund_ledger",
  fund_receipt_review_duty_notification: "fund_ledger",
  independent_rejection_duty_notification: "fund_ledger",
  // Employee Onboarding
  employee_registration: "employee_onboarding",
  employee_onboarding: "employee_onboarding"
};

export function resolveSmsDomainFromBusinessType(businessType: string | null | undefined): ApprovalSmsDomain {
  if (!businessType) return "generic";
  return BUSINESS_TYPE_DOMAIN_MAP[businessType.trim()] ?? "generic";
}

function isRejectedText(text: string): boolean {
  return /退回|驳回/u.test(text);
}

export function inferSmsDomainFromLabel(label?: string, targetPath?: string, dutyName?: string): ApprovalSmsDomain {
  const combined = `${label ?? ""} ${dutyName ?? ""}`.trim();
  if (/员工入职|入职审核|入职申请/u.test(combined)) return "employee_onboarding";
  if (/确认已盖章|上传双方签章原件归档|合同用章|用章审批|合同归档|结算归档|确认最终结算文件/u.test(combined)) {
    return "seal_archive";
  }
  if (/实际付款登记|零星材料待实付|登记实付|出纳放款|待出纳放款|待公共现金放款|公共现金放款|对公户放款|登记放款实付|对外出借待放款|对外出借放款/u.test(combined)) {
    return "payment_execution";
  }
  if (targetPath) {
    if (targetPath.startsWith("/合同管理/")) return "contract";
    if (targetPath.startsWith("/结算管理/")) return "settlement";
    if (targetPath.startsWith("/付款管理/") || targetPath.startsWith("/零星材料付款/") || targetPath.startsWith("/待补合同暂付款") || targetPath.startsWith("/项目资金计划")) return "payment";
    if (targetPath.startsWith("/零星采购/") || targetPath.startsWith("/零星采购收货/") || targetPath.startsWith("/综合采购申请/")) {
      return "procurement";
    }
    if (targetPath.startsWith("/费用与报销/")) return "expense";
    if (targetPath.startsWith("/资金余额复核/") || targetPath.startsWith("/垫资本金归还/") || targetPath.startsWith("/资金账户") || targetPath.startsWith("/公司互转台账") || targetPath.startsWith("/借款总台账")) {
      return "fund_ledger";
    }
    if (targetPath.startsWith("/审批中心?review=")) {
      const match = /independent(?:%3A|:)([a-z_]+)(?:%3A|:)/u.exec(targetPath);
      if (match) return resolveSmsDomainFromBusinessType(match[1]);
    }
  }
  const text = (label ?? "").trim();
  if (!text) return "generic";
  if (/项目资金计划|资金计划表|零采付款|零星材料付款|零星材料待实付|待补合同暂付款|暂付款转无合同费用|付款申请|付款审批|付款待办|实际付款|出纳付款/u.test(text)) return "payment";
  if (/已签结算|结算例外额度|结算审批|结算归档|结算模板|上游结算|施工企业结算|结算业务|结算待办/u.test(text)) return "settlement";
  if (/零星采购|零采|综合采购|收货复核|采购批次|异常终止/u.test(text)) return "procurement";
  if (/对外出借|补录已出借|收回出借本金|收回本金|借款总台账|双向互抵/u.test(text)) return "fund_ledger";
  if (/费用报销|费用审批|费用待办|项目支出|员工还款|借款|暂支/u.test(text)) return "expense";
  if (/资金|公司互转|垫资|现金回流|营业外收入|线下已付补录|银行流水|代付|对上合同金额|对上到账|历史接管|税务|票据|上游资金|挂靠公司合同|施工企业合同|施工企业付款|业主主合同/u.test(text)) {
    return "fund_ledger";
  }
  if (/合同|补充协议|用章|履约|版式模板|标准条款/u.test(text)) return "contract";
  return "generic";
}

export function inferSmsRouteFromDutyIntent(intent: ApprovalDutySmsIntent): ApprovalSmsRoute {
  if (intent.smsRoute) return intent.smsRoute;
  const domain = inferSmsDomainFromLabel(intent.businessLabel, intent.targetPath, intent.dutyName);
  const kind: ApprovalSmsTemplateKind = isRejectedText(`${intent.businessLabel} ${intent.dutyName}`) ? "rejected" : "duty";
  return { domain, kind };
}

export function inferSmsRouteFromLegacyLabel(businessLabel?: string, nodeName?: string): ApprovalSmsRoute {
  const domain = inferSmsDomainFromLabel(businessLabel, undefined, nodeName);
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

function resolveDutyTemplateId(
  domain: ApprovalSmsDomain,
  env: NodeJS.ProcessEnv,
  genericId: string
): string {
  const direct = validTemplateId(env[DUTY_ENV_KEYS[domain]], env);
  if (direct) return direct;
  const parent = DUTY_PARENT_FALLBACK_DOMAIN[domain];
  if (parent) {
    const parentId = validTemplateId(env[DUTY_ENV_KEYS[parent]], env);
    if (parentId) return parentId;
  }
  return genericId;
}

/**
 * Resolve the pure-text Tencent Cloud template ID for a route with graceful fallback (spec 4.4.3):
 * - morning_digest          -> MORNING_DIGEST -> GENERIC
 * - afternoon_digest        -> AFTERNOON_DIGEST -> GENERIC
 * - overdue_with_new        -> OVERDUE_WITH_NEW -> OVERDUE -> GENERIC
 * - overdue                 -> OVERDUE -> GENERIC
 * - duty(payment_execution) -> PAYMENT_EXECUTION_DUTY -> PAYMENT_DUTY -> GENERIC
 * - duty(seal_archive)      -> SEAL_ARCHIVE_DUTY -> CONTRACT_DUTY -> GENERIC
 * - duty(employee_onboarding) -> EMPLOYEE_ONBOARDING_DUTY -> GENERIC
 * - duty(other domains)     -> <DOMAIN>_DUTY -> GENERIC
 * - remind(domain)          -> <DOMAIN>_REMIND -> GENERIC_REMIND -> duty(domain) chain -> GENERIC
 * - rejected(domain)        -> <DOMAIN>_REJECTED -> GENERIC_REJECTED -> GENERIC
 * Always refuses legacy parameterized template IDs (APPROVAL_SMS_TEMPLATE_ID / APPROVAL_SMS_RICH_TEMPLATE_ID).
 */
export function resolveTencentSmsTemplateId(
  route: ApprovalSmsRoute,
  env: NodeJS.ProcessEnv = process.env
): string | null {
  const genericId = resolveGenericApprovalSmsTemplateId(env);
  if (!genericId) return null;

  if (route.kind === "morning_digest") {
    return validTemplateId(env[APPROVAL_SMS_MORNING_DIGEST_TEMPLATE_ENV], env) ?? genericId;
  }
  if (route.kind === "afternoon_digest") {
    return validTemplateId(env[APPROVAL_SMS_AFTERNOON_DIGEST_TEMPLATE_ENV], env) ?? genericId;
  }
  if (route.kind === "overdue_with_new") {
    return (
      validTemplateId(env[APPROVAL_SMS_OVERDUE_WITH_NEW_TEMPLATE_ENV], env) ??
      validTemplateId(env[APPROVAL_SMS_OVERDUE_TEMPLATE_ENV], env) ??
      genericId
    );
  }
  if (route.kind === "overdue") {
    return validTemplateId(env[APPROVAL_SMS_OVERDUE_TEMPLATE_ENV], env) ?? genericId;
  }
  if (route.kind === "remind") {
    return (
      validTemplateId(env[REMIND_ENV_KEYS[route.domain]], env) ??
      validTemplateId(env[APPROVAL_SMS_GENERIC_REMIND_TEMPLATE_ENV], env) ??
      resolveDutyTemplateId(route.domain, env, genericId)
    );
  }
  if (route.kind === "rejected") {
    return (
      validTemplateId(env[REJECTED_ENV_KEYS[route.domain]], env) ??
      validTemplateId(env[APPROVAL_SMS_GENERIC_REJECTED_TEMPLATE_ENV], env) ??
      genericId
    );
  }
  return resolveDutyTemplateId(route.domain, env, genericId);
}
