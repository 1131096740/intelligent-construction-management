import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { NON_RECEIPT_FILE_BINDINGS, nonReceiptBusinessFileBindingIds } from "../file/file-business-binding";

const requireCjs = createRequire(__filename);

const ROOT = process.cwd();
const MIGRATION_389_PATH = join(
  ROOT,
  "prisma/migrations/20261211130000_expense_claim_payment_batches/migration.sql"
);

describe("Migration #389 ExpenseClaimPaymentBatch contract", () => {
  const sql = readFileSync(MIGRATION_389_PATH, "utf8");

  it("wraps all DDL in a single transaction with double-apply idempotency guards", () => {
    expect(/^\s*BEGIN;/mu.test(sql)).toBe(true);
    expect(/\bCOMMIT;\s*$/u.test(sql)).toBe(true);
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS public."ExpenseClaimPaymentBatch"');
    expect(sql).toContain('DROP TRIGGER IF EXISTS "ExpenseClaimPaymentBatch_immutable_trg"');
    expect(sql).toContain('DROP TRIGGER IF EXISTS "ExpenseClaimPaymentBatch_voucher_guard_trg"');
    expect(sql).toContain('DROP TRIGGER IF EXISTS "ExpenseClaimPaymentBatch_require_executions_trg"');
    expect(sql).toContain('DROP TRIGGER IF EXISTS "ExpenseClaimPaymentExecution_batch_guard_trg"');
    expect(sql).toContain('DROP CONSTRAINT IF EXISTS "ExpenseClaimPaymentExecution_voucher_or_batch_chk"');
    expect(sql).toContain("jiangkong.public_cash_batch_xid");
  });

  it("keeps all PostgreSQL identifiers <= 63 ASCII bytes", () => {
    const identifiers = [
      "ExpenseClaimPaymentBatch",
      "ExpenseClaimPaymentBatch_pkey",
      "ExpenseClaimPaymentBatch_code_key",
      "ExpenseClaimPaymentBatch_idempotencyKey_key",
      "ExpenseClaimPaymentBatch_voucherFileId_key",
      "ExpenseClaimPaymentBatch_accountId_paidAt_idx",
      "ExpenseClaimPaymentBatch_recordedByUserId_idx",
      "ExpenseClaimPaymentBatch_payeeIdentityKey_idx",
      "ExpenseClaimPaymentBatch_immutable_trg",
      "ExpenseClaimPaymentBatch_voucher_guard_trg",
      "ExpenseClaimPaymentBatch_require_executions_trg",
      "ExpenseClaimPaymentExecution_voucher_or_batch_chk",
      "ExpenseClaimPaymentExecution_batch_claim_uniq",
      "ExpenseClaimPaymentExecution_paymentBatchId_idx",
      "ExpenseClaimPaymentExecution_batch_guard_trg",
      "jg_expense_claim_payment_batch_immutable",
      "jg_efb_expense_claim_payment_batch_voucher",
      "jg_expense_claim_payment_batch_require_executions",
      "jg_expense_claim_payment_execution_batch_guard",
      "jg_expense_public_cash_batch_witness",
      "jg_expense_public_cash_batch_debit_trg",
      "jg_finish_expense_public_cash_batch_voucher",
      "jg_record_expense_public_cash_batch_voucher"
    ];
    for (const id of identifiers) {
      expect(Buffer.byteLength(id, "utf8")).toBeLessThanOrEqual(63);
      expect(sql).toContain(id);
    }
  });

  it("never alters SHA-256 sealed guard objects or jg_validate_expense_public_cash_impact_v1", () => {
    expect(sql).not.toMatch(/CREATE\s+(OR\s+REPLACE\s+)?FUNCTION\s+public\.jg_file_business_binding_columns\s*\(/i);
    expect(sql).not.toMatch(/CREATE\s+(OR\s+REPLACE\s+)?FUNCTION\s+public\.jg_project_owner_settlement_voucher_bound\s*\(/i);
    expect(sql).not.toMatch(/CREATE\s+(OR\s+REPLACE\s+)?FUNCTION\s+public\.jg_enforce_exclusive_file_business_binding\s*\(/i);
    expect(sql).not.toMatch(/CREATE\s+(OR\s+REPLACE\s+)?FUNCTION\s+public\.jg_validate_expense_public_cash_impact_v1\s*\(/i);
    expect(sql).not.toMatch(/ALTER\s+TABLE\s+public\."FileObject"/i);
  });

  it("back-patches the 4 #385 triggers and 9-param jg_record_expense_public_cash_voucher body while preserving #387 openingTreatment", () => {
    expect(sql).toContain("jg_guard_project_cash_return_evidence()");
    expect(sql).toContain('jg_guard_offline_paid_backfill_files"()');
    expect(sql).toContain("jg_guard_registered_fund_advance_evidence()");
    expect(sql).toContain("jg_guard_non_operating_income_evidence()");
    expect(sql).toContain("public.jg_record_expense_public_cash_voucher(");
    expect(sql).toContain("p_claim text, p_actor text, p_amount bigint");
    expect(sql).toContain("p_opening_treatment text DEFAULT 'not_included'");
    expect(sql).toContain("public.jg_validate_expense_public_cash_fact_v1()");
    expect(sql).toContain('LEFT JOIN public."ExpenseClaimPaymentBatch" batch');
    expect(sql).toContain('COALESCE(execution."voucherFileId", batch."voucherFileId")');
    expect(sql).toContain("opening_treatment = 'included_in_opening'");
    expect(sql).toContain("('not_included', 'included_in_opening')");
  });

  it("enforces least-privilege runtime grants and witness table isolation", () => {
    expect(sql).toContain('REVOKE ALL ON TABLE public."ExpenseClaimPaymentBatch" FROM PUBLIC;');
    expect(sql).toContain('GRANT SELECT, INSERT ON TABLE public."ExpenseClaimPaymentBatch" TO jiangkong_runtime;');
    expect(sql).toContain("REVOKE ALL ON TABLE public.jg_expense_public_cash_batch_witness FROM PUBLIC");
    expect(sql).toContain("jiangkong_runtime");
    expect(sql).toContain("jiangkong_backup_reader");
    expect(sql).toContain("GRANT EXECUTE ON FUNCTION %s TO jiangkong_runtime");
  });

  it("keeps manifest, zeroing policy, runtime contract, and file-binding catalog in sync at #389", () => {
    const manifest = JSON.parse(
      readFileSync(join(ROOT, "prisma/database-dynamic-gate-manifest.json"), "utf8")
    ) as {
      migrationBaseline: { expectedDirectoryCount: number; terminalMigration: string };
      executionInventory: { ciEligible: { groups: number } };
    };
    expect(manifest.migrationBaseline.expectedDirectoryCount).toBeGreaterThanOrEqual(389);
    if (manifest.migrationBaseline.expectedDirectoryCount === 389) {
      expect(manifest.migrationBaseline.terminalMigration).toBe("20261211130000_expense_claim_payment_batches");
    }
    expect(manifest.executionInventory.ciEligible.groups).toBe(47);

    const zeroingPolicy = requireCjs(join(ROOT, "scripts/business-zeroing-policy.cjs")) as {
      protectedTables: Record<string, string>;
    };
    expect(Object.keys(zeroingPolicy.protectedTables).length).toBeGreaterThanOrEqual(173);
    expect(Object.keys(zeroingPolicy.protectedTables)).toContain("ExpenseClaimPaymentBatch");

    const runtimeContract = requireCjs(join(ROOT, "prisma/runtime-role-function-contract.cjs")) as {
      REDLINE_FORBIDDEN_RUNTIME_TABLES: readonly string[];
      auditRuntimeRoleFunctionCoverage: (repoRoot: string) => {
        ungranted: Array<{ name: string }>;
        coveredByMigrations: Array<{ name: string }>;
      };
    };
    expect(runtimeContract.REDLINE_FORBIDDEN_RUNTIME_TABLES).toContain("public.jg_expense_public_cash_batch_witness");
    const coverage = runtimeContract.auditRuntimeRoleFunctionCoverage(join(ROOT, "../.."));
    expect(coverage.ungranted).toEqual([]);
    expect(
      coverage.coveredByMigrations.some((item) => item.name === "jg_record_expense_public_cash_batch_voucher")
    ).toBe(true);

    const bindingCount = NON_RECEIPT_FILE_BINDINGS.reduce(
      (total, spec) => total + spec.columns.length,
      0
    );
    expect(bindingCount).toBeGreaterThanOrEqual(117);
    expect(typeof nonReceiptBusinessFileBindingIds).toBe("function");
    expect(
      NON_RECEIPT_FILE_BINDINGS.some(
        (spec) => spec.table === "ExpenseClaimPaymentBatch" && spec.columns.includes("voucherFileId")
      )
    ).toBe(true);
  });
});
