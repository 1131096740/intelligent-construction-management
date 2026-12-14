import {
  inferSmsDomainFromLabel,
  resolveSmsDomainFromBusinessType,
  resolveTencentSmsTemplateId
} from "./approval-sms-template-routing";

describe("approval-sms-template-routing (high-frequency duty SMS domains)", () => {
  it("maps all 5 high-frequency business types and duty notice kinds to existing SMS domains", () => {
    // 1. 已签合同结算复核 -> settlement
    expect(resolveSmsDomainFromBusinessType("signed_settlement")).toBe("settlement");
    expect(resolveSmsDomainFromBusinessType("signed_contract_settlement")).toBe("settlement");

    // 2. 已签合同补充协议复核 -> contract
    expect(resolveSmsDomainFromBusinessType("contract_signed_change")).toBe("contract");
    expect(resolveSmsDomainFromBusinessType("contract_signed_change_duty_notification")).toBe("contract");

    // 3. 待补合同暂付款审批（含暂付款转无合同费用） -> payment
    expect(resolveSmsDomainFromBusinessType("temporary_contract_advance")).toBe("payment");
    expect(resolveSmsDomainFromBusinessType("temporary_contract_advance_expense_conversion")).toBe("payment");
    expect(resolveSmsDomainFromBusinessType("temporary_contract_advance_duty_notification")).toBe("payment");

    // 4. 资金历史收款 / 线下已付补录复核 (4 类) -> fund_ledger
    expect(resolveSmsDomainFromBusinessType("project_cash_return")).toBe("fund_ledger");
    expect(resolveSmsDomainFromBusinessType("fund_advance_receipt")).toBe("fund_ledger");
    expect(resolveSmsDomainFromBusinessType("registered_fund_advance_receipt")).toBe("fund_ledger");
    expect(resolveSmsDomainFromBusinessType("non_operating_income")).toBe("fund_ledger");
    expect(resolveSmsDomainFromBusinessType("offline_paid_backfill")).toBe("fund_ledger");
    expect(resolveSmsDomainFromBusinessType("principal_repayment_backfill")).toBe("fund_ledger");
    expect(resolveSmsDomainFromBusinessType("bank_fee_registration")).toBe("fund_ledger");
    expect(resolveSmsDomainFromBusinessType("fund_receipt_review_duty_notification")).toBe("fund_ledger");

    // 5. 员工入职审核 -> employee_onboarding
    expect(resolveSmsDomainFromBusinessType("employee_registration")).toBe("employee_onboarding");
    expect(resolveSmsDomainFromBusinessType("employee_onboarding")).toBe("employee_onboarding");
  });

  it("infers domains cleanly from Chinese labels and target paths without introducing new domains", () => {
    expect(inferSmsDomainFromLabel("待补合同暂付款审批", "/待补合同暂付款/adv-1")).toBe("payment");
    expect(inferSmsDomainFromLabel("暂付款转无合同费用审批")).toBe("payment");
    expect(inferSmsDomainFromLabel("补充协议复核")).toBe("contract");
    expect(inferSmsDomainFromLabel("历史项目现金回流复核")).toBe("fund_ledger");
    expect(inferSmsDomainFromLabel("营业外收入复核")).toBe("fund_ledger");
    expect(inferSmsDomainFromLabel("线下已付补录复核")).toBe("fund_ledger");
    expect(inferSmsDomainFromLabel("员工入职审核")).toBe("employee_onboarding");
  });

  it("resolves existing Tencent Cloud template IDs for all 5 domains with fallback to generic", () => {
    const env: NodeJS.ProcessEnv = {
      APPROVAL_SMS_GENERIC_TEMPLATE_ID: "tpl-generic",
      APPROVAL_SMS_TEMPLATE_SETTLEMENT_DUTY_ID: "tpl-settlement",
      APPROVAL_SMS_TEMPLATE_CONTRACT_DUTY_ID: "tpl-contract",
      APPROVAL_SMS_TEMPLATE_PAYMENT_DUTY_ID: "tpl-payment",
      APPROVAL_SMS_TEMPLATE_FUND_LEDGER_DUTY_ID: "tpl-fund-ledger",
      APPROVAL_SMS_TEMPLATE_EMPLOYEE_ONBOARDING_DUTY_ID: "tpl-onboarding"
    };
    expect(resolveTencentSmsTemplateId({ domain: "settlement", kind: "duty" }, env)).toBe("tpl-settlement");
    expect(resolveTencentSmsTemplateId({ domain: "contract", kind: "duty" }, env)).toBe("tpl-contract");
    expect(resolveTencentSmsTemplateId({ domain: "payment", kind: "duty" }, env)).toBe("tpl-payment");
    expect(resolveTencentSmsTemplateId({ domain: "fund_ledger", kind: "duty" }, env)).toBe("tpl-fund-ledger");
    expect(resolveTencentSmsTemplateId({ domain: "employee_onboarding", kind: "duty" }, env)).toBe("tpl-onboarding");
  });
});
