import {
  createOperatingSourceRegistry,
  OPERATING_SOURCE_TYPES
} from "./operating-ledger.module";

describe("OperatingLedgerModule formal source registry", () => {
  it("registers historical operating takeover with the formal sources without treating FinanceRecord as an economic fact", () => {
    const registry = createOperatingSourceRegistry();

    expect(registry.list().map((adapter) => adapter.sourceType).sort()).toEqual(
      [...OPERATING_SOURCE_TYPES].sort()
    );
    expect(OPERATING_SOURCE_TYPES).toEqual([
      "contract_version",
      "contract_signed_change",
      "contract_economic_review",
      "contract_work_completion",
      "contract_proxy_execution", "company_transfer_event", "company_transfer_debt_correction", "upward_receipt_match",
      "fund_execution_counterparty",
      "project_owner_settlement_entry",
      "project_upstream_settlement",
      "project_upstream_fund_fact",
      "construction_enterprise_fee",
      "project_affiliate_contract_fact",
      "project_affiliate_settlement_fact",
      "project_affiliate_payment_fact",
      "settlement",
      "signed_contract_settlement",
      "payment_execution",
      "project_proxy_payment",
      "expense_claim_approval",
      "expense_claim_payment_execution",
      "employee_project_loan_entry",
      "spot_procurement_receipt_review",
      "spot_procurement_payment_approval",
      "spot_procurement_payment_execution",
      "spot_procurement_refund",
      "spot_procurement_invoice_record",
      "contract_takeover_historical_payment",
      "operating_takeover",
      "history_expense_batch",
      "history_expense_correction",
      "project_necessary_expense_reserve_entry",
      "project_fund_dispute_entry",
      "temporary_contract_advance_event"
    ]);
    expect(registry.require("contract_signed_change").sourceType).toBe(
      "contract_signed_change"
    );
    expect(() => registry.require("wage_statement_version")).toThrow(
      "缺少经营来源适配器"
    );
    expect(registry.require("project_necessary_expense_reserve_entry").sourceType).toBe(
      "project_necessary_expense_reserve_entry"
    );
    expect(registry.require("project_fund_dispute_entry").sourceType).toBe(
      "project_fund_dispute_entry"
    );
    expect(registry.require("history_expense_batch").sourceType).toBe(
      "history_expense_batch"
    );
    expect(registry.require("history_expense_correction").sourceType).toBe(
      "history_expense_correction"
    );
    expect(() => registry.assertComplete()).not.toThrow();
    expect(() => registry.require("finance_record")).toThrow(
      "缺少经营来源适配器"
    );
  });
});
