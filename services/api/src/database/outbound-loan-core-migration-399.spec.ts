import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import {
  FUND_VOUCHER_FILE_BINDING_CATALOG_KEYS,
  NON_RECEIPT_FILE_BINDINGS
} from "../file/file-business-binding";

const ROOT = join(__dirname, "..", "..");
const REPO_ROOT = resolve(ROOT, "..", "..");
const SCHEMA_PATH = join(ROOT, "prisma", "schema.prisma");
const MIGRATION_DIR = join(ROOT, "prisma", "migrations");
const MIGRATION_398 = "20261214180000_company_bank_fee_accounting";
const MIGRATION_399 = "20261215150000_outbound_loan_core_and_repayment";
const MIGRATION_399_PATH = join(MIGRATION_DIR, MIGRATION_399, "migration.sql");
const MANIFEST_PATH = join(ROOT, "prisma", "database-dynamic-gate-manifest.json");
const STAGED_TAIL_PATH = join(ROOT, "prisma", "local-staged-tail-qualification.cjs");
const GATE_353_PATH = join(ROOT, "prisma", "dynamic-gate-353.cjs");

function stripSqlComments(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//gu, "")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n");
}

describe("Migration #399 (outbound_loan_core_and_repayment) schema, constraints, triggers & baseline", () => {
  const schema = readFileSync(SCHEMA_PATH, "utf8");
  const rawSql = readFileSync(MIGRATION_399_PATH, "utf8");
  const sql = stripSqlComments(rawSql);

  it("places migration #399 strictly after #398 at index 398", () => {
    const dirs = readdirSync(MIGRATION_DIR)
      .filter((entry) => /^\d{14}_/u.test(entry))
      .sort();
    expect(dirs.indexOf(MIGRATION_398)).toBe(397);
    expect(dirs.indexOf(MIGRATION_399)).toBe(398);
    expect(dirs.length).toBeGreaterThanOrEqual(399);
  });

  it("declares all 5 Batch-1 outbound loan models and relations in schema.prisma", () => {
    for (const modelName of [
      "OutboundLoan",
      "OutboundLoanDisbursement",
      "OutboundLoanDisbursementSourceAllocation",
      "OutboundLoanBackfillSourceAllocation",
      "OutboundLoanRepayment"
    ]) {
      expect(schema).toContain(`model ${modelName} {`);
    }
    expect(schema).toContain("outboundLoanBackfillDeduct");
    expect(schema).toContain("outboundLoanBackfillReversal");
    expect(schema).toContain("outboundLoanDisbursementDeduct");
    expect(schema).toContain("outboundLoanDisbursementReversal");
    expect(schema).toContain("outboundLoanRepaymentReceipt");
    expect(schema).toContain("outboundLoanRepaymentReversal");
    expect(schema).toContain("outboundLoanDisbAllocations");
    expect(schema).toContain("outboundLoanBackfillAllocations");
    expect(schema).toContain("outboundLoanEvidence");
    expect(schema).toContain("outboundLoanDisbursementVoucher");
    expect(schema).toContain("outboundLoanRepaymentEvidence");
  });

  it("runs inside a single transaction without CONCURRENTLY and keeps all PostgreSQL identifiers <= 63 bytes", () => {
    expect(sql).toMatch(/^\s*BEGIN;/u);
    expect(sql.trimEnd()).toMatch(/COMMIT;$/u);
    expect(sql).not.toMatch(/\bCONCURRENTLY\b/iu);

    const quotedPattern =
      /(?:CONSTRAINT|INDEX|TRIGGER|FUNCTION|TABLE)\s+(?:IF EXISTS\s+|IF NOT EXISTS\s+)?(?:public\.)?"([^"]+)"/gu;
    const unquotedPattern =
      /(?:CONSTRAINT|INDEX|TRIGGER|FUNCTION|TABLE)\s+(?:IF EXISTS\s+|IF NOT EXISTS\s+)?(?:public\.)?([a-zA-Z_][a-zA-Z0-9_]*)\b/gu;

    const names = new Set<string>();
    for (const match of sql.matchAll(quotedPattern)) {
      if (match[1]) names.add(match[1]);
    }
    for (const match of sql.matchAll(unquotedPattern)) {
      if (match[1]) names.add(match[1]);
    }
    expect(names.size).toBeGreaterThan(30);
    for (const name of names) {
      expect(Buffer.byteLength(name, "utf8")).toBeLessThanOrEqual(63);
    }

    const allQuoted = [...sql.matchAll(/"([A-Za-z0-9_]+)"/gu)].map((m) => m[1]!);
    const over63 = allQuoted.filter((id) => Buffer.byteLength(id, "utf8") > 63);
    expect(over63).toEqual([]);
  });

  it("enforces strict CHECK constraints for 5-state tuples, channels, external_channel opening lock, third-party payer pairs, and positive amounts", () => {
    // OutboundLoan constraints
    expect(sql).toContain("OutboundLoan_entry_mode_chk");
    expect(sql).toContain("OutboundLoan_amount_chk");
    expect(sql).toContain("OutboundLoan_borrower_chk");
    expect(sql).toContain("OutboundLoan_mode_tuple_chk");
    expect(sql).toContain("'construction_enterprise', 'person', 'other'");
    expect(sql).toContain(`"fundingChannel" = 'external_channel'`);
    expect(sql).toContain(`"openingTreatment" = 'included_in_opening'`);

    // OutboundLoanDisbursement constraints
    expect(sql).toContain("OutboundLoanDisb_status_chk");
    expect(sql).toContain("OutboundLoanDisb_channel_chk");
    expect(sql).toContain("OutboundLoanDisb_date_order_chk");
    expect(sql).toContain("OutboundLoanDisb_voucher_tuple_chk");
    expect(sql).toContain("OutboundLoanDisb_state_tuple_chk");

    // OutboundLoanRepayment constraints
    expect(sql).toContain("OutboundLoanRepay_status_chk");
    expect(sql).toContain("OutboundLoanRepay_borrower_chk");
    expect(sql).toContain("OutboundLoanRepay_channel_chk");
    expect(sql).toContain("OutboundLoanRepay_date_order_chk");
    expect(sql).toContain("OutboundLoanRepay_third_party_chk");
    expect(sql).toContain("OutboundLoanRepay_state_tuple_chk");
    expect(sql).toContain(`"thirdPartyPayerEnabled" = true`);
    expect(sql).toContain(`"actualPayerName"`);
    expect(sql).toContain(`"thirdPartyPayerBasis"`);
  });

  it("preserves ALL #398 FundAccountBalanceRegistration kinds, adds ONLY the 4 outbound_loan_* kinds, and extends BankFeeRegistration_source_mode_chk", () => {
    const preservedKinds = [
      "advance_receipt",
      "advance_reversal",
      "principal_return",
      "operational_payment",
      "payment_refund",
      "payment_correction",
      "employee_loan_disbursement",
      "employee_loan_repayment",
      "employee_loan_repayment_reversal",
      "cash_return_receipt",
      "cash_return_reversal",
      "offline_backfill_payment",
      "offline_backfill_reversal",
      "non_operating_income_receipt",
      "non_operating_income_reversal",
      "upward_remittance_receipt",
      "upward_remittance_correction",
      "upward_remittance_reversal",
      "principal_repayment_backfill",
      "principal_repayment_backfill_reversal",
      "company_transfer_out",
      "company_transfer_in",
      "company_transfer_out_reversal",
      "company_transfer_in_reversal",
      "bank_fee",
      "bank_fee_reversal"
    ];
    const newKinds = [
      "outbound_loan_disbursement",
      "outbound_loan_disbursement_reversal",
      "outbound_loan_repayment",
      "outbound_loan_repayment_reversal"
    ];

    const checkBlock =
      sql.match(/ADD CONSTRAINT "FundAccountBalanceRegistration_transfer_kind_check"[\s\S]*?\);/u)?.[0] ?? "";
    expect(checkBlock.length).toBeGreaterThan(100);
    for (const kind of [...preservedKinds, ...newKinds]) {
      expect(checkBlock).toContain(`'${kind}'`);
    }

    const inListBlock = checkBlock.match(/"kind" IN \(([\s\S]*?)\)/u)?.[1] ?? "";
    const parsedKinds = [...inListBlock.matchAll(/'([^']+)'/gu)].map((m) => m[1]!);
    expect(parsedKinds).toEqual([...preservedKinds, ...newKinds]);

    expect(sql).toContain("BankFeeRegistration_source_mode_chk");
    expect(sql).toContain("'outbound_loan_disbursement'");
    expect(sql).toContain("'outbound_loan_backfill'");
  });

  it("deploys predecessor, conservation, reversal + cross-correction block, cap, date guard, and immutability triggers", () => {
    const requiredQuotedFunctions = [
      "jg_outbound_loan_balance_predecessor",
      "jg_outbound_loan_disb_deduct_check",
      "jg_outbound_loan_disb_reversal_check",
      "jg_outbound_loan_repay_add_check",
      "jg_outbound_loan_repay_rev_check",
      "jg_outbound_loan_disb_cap_check",
      "jg_outbound_loan_date_guard",
      "jg_outbound_loan_disb_date_guard",
      "jg_outbound_loan_repay_date_guard",
      "jg_outbound_loan_immutable",
      "jg_outbound_loan_disb_immutable",
      "jg_outbound_loan_disb_alloc_immutable",
      "jg_outbound_loan_backfill_alloc_immutable",
      "jg_outbound_loan_repay_immutable"
    ];
    for (const fn of requiredQuotedFunctions) {
      expect(sql).toContain(`FUNCTION public."${fn}"()`);
      expect(sql).toContain(`REVOKE ALL ON FUNCTION public."${fn}"() FROM PUBLIC;`);
    }
    expect(sql).toContain("cannot be reversed after a confirmed balance correction");
    expect(sql).toContain("SET search_path = pg_catalog, public, pg_temp");
  });

  it("NEVER modifies sealed jg_file_business_binding_columns() or FileObject triggers, and installs independent jg_efb_* cross-table guards", () => {
    // P0 Redline
    expect(sql).not.toMatch(/CREATE\s+(OR\s+REPLACE\s+)?FUNCTION\s+.*jg_file_business_binding_columns/iu);
    expect(sql).not.toMatch(/CREATE\s+(CONSTRAINT\s+)?TRIGGER\s+.*\s+ON\s+(?:public\.)?"?FileObject"?\b/iu);
    expect(sql).not.toMatch(/ALTER\s+TABLE\s+(?:public\.)?"?FileObject"?\b/iu);

    // 3 new independent triggers
    expect(sql).toContain("CREATE TRIGGER jg_efb_outbound_loan_evidence");
    expect(sql).toContain("CREATE TRIGGER jg_efb_outbound_loan_disb_voucher");
    expect(sql).toContain("CREATE TRIGGER jg_efb_outbound_loan_repay_evidence");
    expect(sql).toContain("pg_advisory_xact_lock(190731, 13)");

    // All existing independent guards upgraded to cross-check the 3 new tables
    for (const fn of [
      "jg_guard_outbound_loan_evidence",
      "jg_guard_outbound_loan_disb_voucher",
      "jg_guard_outbound_loan_repay_evidence",
      "jg_guard_bank_fee_evidence",
      "jg_guard_company_transfer_execution_voucher",
      "jg_guard_principal_repayment_backfill_evidence",
      "jg_guard_project_cash_return_evidence",
      "jg_guard_registered_fund_advance_evidence",
      "jg_guard_non_operating_income_evidence",
      "jg_efb_expense_claim_payment_batch_voucher"
    ]) {
      expect(sql).toContain(`FUNCTION public.${fn}()`);
      expect(sql).toContain(`REVOKE ALL ON FUNCTION public.${fn}() FROM PUBLIC;`);
    }
    expect(sql).toContain(`FUNCTION public."jg_guard_offline_paid_backfill_files"()`);
    expect(sql).toContain("public.jg_record_expense_public_cash_voucher(");
    expect(sql).toContain("public.jg_record_expense_public_cash_batch_voucher(");
  });

  it("grants least-privilege DML only (NO DELETE) to jiangkong_runtime and SELECT-only to jiangkong_backup_reader", () => {
    for (const table of [
      "OutboundLoan",
      "OutboundLoanDisbursement",
      "OutboundLoanDisbursementSourceAllocation",
      "OutboundLoanBackfillSourceAllocation",
      "OutboundLoanRepayment"
    ]) {
      expect(sql).toContain(`REVOKE ALL ON TABLE public."${table}" FROM PUBLIC;`);
      expect(sql).toContain(
        `GRANT SELECT, INSERT, UPDATE ON TABLE public."${table}" TO jiangkong_runtime;`
      );
      expect(sql).toContain(
        `GRANT SELECT ON TABLE public."${table}" TO jiangkong_backup_reader;`
      );
      expect(sql).not.toMatch(new RegExp(`GRANT[^;]*DELETE[^;]*${table}`, "u"));
      expect(sql).toContain(
        `has_table_privilege(runtime_oid, 'public."${table}"', 'DELETE')`
      );
    }
  });

  it("syncs NON_RECEIPT_FILE_BINDINGS, manifest, dynamic-gate-353.cjs, local-staged-tail-qualification.cjs, business-zeroing-policy, and runtime contract at #399", () => {
    const bindingKeys = NON_RECEIPT_FILE_BINDINGS.flatMap(({ table, columns }) =>
      columns.map((column) => `${table}.${column}`)
    );
    expect(bindingKeys).toContain("OutboundLoan.evidenceFileId");
    expect(bindingKeys).toContain("OutboundLoanDisbursement.voucherFileId");
    expect(bindingKeys).toContain("OutboundLoanRepayment.evidenceFileId");
    expect(FUND_VOUCHER_FILE_BINDING_CATALOG_KEYS.OutboundLoan).toBe("outboundLoanFileBindings");
    expect(FUND_VOUCHER_FILE_BINDING_CATALOG_KEYS.OutboundLoanDisbursement).toBe(
      "outboundLoanDisbursementFileBindings"
    );
    expect(FUND_VOUCHER_FILE_BINDING_CATALOG_KEYS.OutboundLoanRepayment).toBe(
      "outboundLoanRepaymentFileBindings"
    );

    const migrationNames = readdirSync(MIGRATION_DIR, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b, "en"));
    expect(migrationNames.indexOf(MIGRATION_399)).toBe(398);

    const ledger399 = migrationNames.slice(0, 399).map((name) => ({
      name,
      sha256: createHash("sha256")
        .update(readFileSync(join(MIGRATION_DIR, name, "migration.sql")))
        .digest("hex"),
      finished: true,
      rolledBack: false
    }));
    const candidate399 = createHash("sha256")
      .update(JSON.stringify(ledger399))
      .digest("hex");
    const m399Checksum = ledger399[398]!.sha256;

    const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8")) as {
      migrationBaseline: {
        expectedDirectoryCount: number;
        terminalMigration: string;
        terminalMigrationChecksum: string;
      };
    };
    expect(manifest.migrationBaseline.expectedDirectoryCount).toBeGreaterThanOrEqual(399);
    if (manifest.migrationBaseline.expectedDirectoryCount === 399) {
      expect(manifest.migrationBaseline.terminalMigration).toBe(MIGRATION_399);
      expect(manifest.migrationBaseline.terminalMigrationChecksum).toBe(m399Checksum);
    }

    const stagedTail = readFileSync(STAGED_TAIL_PATH, "utf8");
    expect(stagedTail).toContain(`CANDIDATE399='${candidate399}'`);
    expect(stagedTail).toContain("fullLedger.length===399&&fullHash===CANDIDATE399");

    const requireFromHere = createRequire(__filename);
    const gate353 = requireFromHere(GATE_353_PATH) as {
      matchesBaseline399?: (baseline: unknown) => boolean;
    };
    expect(typeof gate353.matchesBaseline399).toBe("function");
    if (manifest.migrationBaseline.expectedDirectoryCount === 399) {
      expect(gate353.matchesBaseline399?.(manifest.migrationBaseline)).toBe(true);
    }

    const zeroingPolicy = requireFromHere("../../scripts/business-zeroing-policy.cjs") as {
      protectedTables: Record<string, string>;
    };
    for (const table of [
      "OutboundLoan",
      "OutboundLoanDisbursement",
      "OutboundLoanDisbursementSourceAllocation",
      "OutboundLoanBackfillSourceAllocation",
      "OutboundLoanRepayment"
    ]) {
      expect(Object.keys(zeroingPolicy.protectedTables)).toContain(table);
    }

    const runtimeContract = requireFromHere("../../prisma/runtime-role-function-contract.cjs") as {
      auditRuntimeRoleFunctionCoverage: (repoRoot: string) => {
        ungranted: Array<{ name: string }>;
      };
    };
    expect(runtimeContract.auditRuntimeRoleFunctionCoverage(REPO_ROOT).ungranted).toEqual([]);
  });
});
