import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const MIGRATION_PATH = resolve(
  __dirname,
  "../../prisma/migrations/20261218030000_phase2_legacy_debt_offset_and_pool_receipt/migration.sql"
);

describe("Migration #408: Phase 2 legacy debt offset, company pool receipt, and multi-project cash return", () => {
  const sql = readFileSync(MIGRATION_PATH, "utf8");

  it("creates ContractLegacyDebtOffset with 5-state machine, positive amount, watermark triggers, and exclusive evidence file guard", () => {
    expect(sql).toContain('CREATE TABLE public."ContractLegacyDebtOffset"');
    expect(sql).toContain("pending_review");
    expect(sql).toContain("returned");
    expect(sql).toContain("confirmed");
    expect(sql).toContain("reversed");
    expect(sql).toContain("cancelled");
    expect(sql).toContain('"amountCents" > 0');
    expect(sql).toContain('"sourceKind" IN (\'inside_contract\', \'outside_contract\')');
    expect(sql).toContain("jg_guard_contract_legacy_debt_offset_evidence");
    expect(sql).toContain("jg_plwm_touch_direct_ins_v1");
    expect(sql).toContain("jg_plwm_touch_direct_upd_v1");
    expect(sql).toContain("jg_plwm_touch_direct_del_v1");
  });

  it("creates CompanyPoolReceipt with 5-state machine, receipt categories, opening treatments, and independent triggers", () => {
    expect(sql).toContain('CREATE TABLE public."CompanyPoolReceipt"');
    expect(sql).toContain("legacy_project_collection");
    expect(sql).toContain("company_pool_injection");
    expect(sql).toContain("other_pool_receipt");
    expect(sql).toContain("included_in_opening");
    expect(sql).toContain("post_opening_add");
    expect(sql).toContain("jg_guard_company_pool_receipt_evidence");
    expect(sql).toContain("jg_company_pool_receipt_check");
  });

  it("extends FundAccountBalanceRegistration_transfer_kind_check with company_pool_receipt and company_pool_receipt_reversal while preserving prior kinds", () => {
    expect(sql).toContain("FundAccountBalanceRegistration_transfer_kind_check");
    expect(sql).toContain("'company_pool_receipt'");
    expect(sql).toContain("'company_pool_receipt_reversal'");
    // Preserves key #407 kinds
    expect(sql).toContain("'cash_return_receipt'");
    expect(sql).toContain("'cash_return_reversal'");
    expect(sql).toContain("'bank_fee'");
    expect(sql).toContain("'bank_fee_reversal'");
    expect(sql).toContain("'temporary_contract_advance_payment'");
    expect(sql).toContain("'temporary_contract_advance_refund'");
    expect(sql).toContain("'outbound_loan_disbursement'");
    expect(sql).toContain("'outbound_loan_repayment'");
    expect(sql).toContain("'non_operating_income_receipt'");
  });

  it("upgrades ProjectCashReturnRegistration with nullable projectId and attributionScope CHECK constraint", () => {
    expect(sql).toContain('ALTER TABLE public."ProjectCashReturnRegistration"');
    expect(sql).toContain('ALTER COLUMN "projectId" DROP NOT NULL');
    expect(sql).toContain('ADD COLUMN "attributionScope" TEXT NOT NULL DEFAULT \'project\'');
    expect(sql).toContain("ProjectCashReturnRegistration_attribution_scope_check");
    expect(sql).toContain('"attributionScope" = \'project\' AND "projectId" IS NOT NULL');
    expect(sql).toMatch(
      /"attributionScope"\s*=\s*'company_pool'\s+AND\s+"projectId"\s+IS\s+NULL\s+AND\s+"sourceKind"\s*=\s*'other'\s+AND\s+"reduceOriginalCost"\s*=\s*false/i
    );
  });

  it("never alters the sealed jg_file_business_binding_columns registry or FileObject triggers", () => {
    expect(sql).not.toMatch(/CREATE\s+OR\s+REPLACE\s+FUNCTION\s+jg_file_business_binding_columns/i);
    expect(sql).not.toMatch(/DROP\s+TRIGGER.*ON\s+"FileObject"/i);
  });

  it("enforces least-privilege SQL grants (REVOKE ALL FROM PUBLIC + runtime/backup_reader grants + privilege_verify self-check)", () => {
    expect(sql).toContain('REVOKE ALL ON TABLE public."ContractLegacyDebtOffset" FROM PUBLIC');
    expect(sql).toContain('REVOKE ALL ON TABLE public."CompanyPoolReceipt" FROM PUBLIC');
    expect(sql).toContain("jiangkong_runtime");
    expect(sql).toContain("jiangkong_backup_reader");
    expect(sql).toContain("$privilege_verify$");
  });
});
