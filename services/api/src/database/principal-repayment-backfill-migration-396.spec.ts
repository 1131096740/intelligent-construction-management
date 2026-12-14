import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(__dirname, "../../../..");
const MIGRATION_396_NAME = "20261214150000_principal_repayment_backfill_and_rolling_ledger";
const MIGRATIONS_DIR = resolve(ROOT, "services/api/prisma/migrations");
const MIGRATION_396_PATH = resolve(MIGRATIONS_DIR, MIGRATION_396_NAME, "migration.sql");
const SCHEMA_PATH = resolve(ROOT, "services/api/prisma/schema.prisma");
const MANIFEST_PATH = resolve(ROOT, "services/api/prisma/database-dynamic-gate-manifest.json");
const STAGED_TAIL_PATH = resolve(ROOT, "services/api/prisma/local-staged-tail-qualification.cjs");
const GATE_353_PATH = resolve(ROOT, "services/api/prisma/dynamic-gate-353.cjs");

function stripSqlComments(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//gu, "")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n");
}

describe("Migration #396 principal repayment backfill & contributor rolling ledger", () => {
  const rawSql = readFileSync(MIGRATION_396_PATH, "utf8");
  const sql = stripSqlComments(rawSql);
  const schema = readFileSync(SCHEMA_PATH, "utf8");

  it("declares RegisteredPrincipalContributorLock, PrincipalRepaymentBackfillRecord, SourceAllocation and contributorKey in schema.prisma", () => {
    expect(schema).toContain("model RegisteredPrincipalContributorLock {");
    expect(schema).toContain("model PrincipalRepaymentBackfillRecord {");
    expect(schema).toContain("model PrincipalRepaymentBackfillSourceAllocation {");

    const advanceModel = schema.match(/model RegisteredFundAdvanceReceipt \{[\s\S]*?\n\}/u)?.[0] ?? "";
    expect(advanceModel).toContain("contributorKey            String?");
    expect(advanceModel).toContain(
      '@@index([contributorKey, status, receivedOn], map: "RegisteredFundAdvance_contrib_status_received_idx")'
    );
  });

  it("runs inside a single transaction without CONCURRENTLY and keeps all identifiers <= 63 ASCII bytes", () => {
    expect(sql).toMatch(/^\s*BEGIN;/u);
    expect(sql.trimEnd()).toMatch(/COMMIT;$/u);
    expect(sql).not.toMatch(/\bCONCURRENTLY\b/iu);

    const quotedIdentifiers = [...sql.matchAll(/"([A-Za-z0-9_]+)"/gu)].map((m) => m[1]!);
    const over63 = quotedIdentifiers.filter((id) => Buffer.byteLength(id, "utf8") > 63);
    expect(over63).toEqual([]);
  });

  it("never alters SHA-256 sealed jg_file_business_binding_columns or FileObject triggers", () => {
    expect(sql).not.toContain("jg_file_business_binding_columns");
    expect(sql).not.toMatch(/CREATE TRIGGER[\s\S]*?ON\s+(?:public\.)?"FileObject"/iu);
  });

  it("extends FundAccountBalanceRegistration_transfer_kind_check and installs contributor cap + 5-table jg_efb_* guards", () => {
    expect(sql).toContain("'principal_repayment_backfill'");
    expect(sql).toContain("'principal_repayment_backfill_reversal'");
    expect(sql).toContain("jg_registered_principal_return_application_check");
    expect(sql).toContain("RegisteredPrincipalContributorLock");

    for (const tableName of [
      "PrincipalRepaymentBackfillRecord",
      "ProjectCashReturnRegistration",
      "OfflinePaidBackfillRecord",
      "RegisteredFundAdvanceReceipt",
      "NonOperatingIncomeRegistration",
      "ExpenseClaimPaymentBatch"
    ]) {
      expect(sql).toContain(`public."${tableName}"`);
    }

    for (const fnName of [
      "jg_registered_fund_advance_rolling_guard",
      "jg_principal_repayment_backfill_predecessor",
      "jg_principal_repayment_backfill_deduct_check",
      "jg_principal_repayment_backfill_reversal_check",
      "jg_principal_repayment_backfill_immutable",
      "jg_principal_repayment_backfill_alloc_immutable",
      "jg_registered_principal_return_application_check"
    ]) {
      expect(sql).toContain(`FUNCTION public."${fnName}"()`);
      expect(sql).toContain(`REVOKE ALL ON FUNCTION public."${fnName}"() FROM PUBLIC`);
    }

    for (const fnName of [
      "jg_guard_principal_repayment_backfill_evidence",
      "jg_guard_project_cash_return_evidence",
      "jg_guard_registered_fund_advance_evidence",
      "jg_guard_non_operating_income_evidence",
      "jg_efb_expense_claim_payment_batch_voucher"
    ]) {
      expect(sql).toContain(`FUNCTION public.${fnName}()`);
      expect(sql).toContain(`REVOKE ALL ON FUNCTION public.${fnName}() FROM PUBLIC`);
    }

    expect(sql).toContain("SET search_path = pg_catalog, public, pg_temp");
    expect(sql).toContain(
      "GRANT SELECT, INSERT, UPDATE ON TABLE public.\"PrincipalRepaymentBackfillRecord\" TO jiangkong_runtime"
    );
    expect(sql).toContain(
      "has_table_privilege(runtime_oid, 'public.\"PrincipalRepaymentBackfillRecord\"', 'DELETE')"
    );
  });

  it("syncs database-dynamic-gate-manifest.json, dynamic-gate-353.cjs, and CANDIDATE396 in local-staged-tail-qualification.cjs", () => {
    const migrationNames = readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b, "en"));
    expect(migrationNames.indexOf(MIGRATION_396_NAME)).toBe(395);

    const ledger396 = migrationNames.slice(0, 396).map((name) => ({
      name,
      sha256: createHash("sha256")
        .update(readFileSync(resolve(MIGRATIONS_DIR, name, "migration.sql")))
        .digest("hex"),
      finished: true,
      rolledBack: false
    }));
    const candidate396 = createHash("sha256")
      .update(JSON.stringify(ledger396))
      .digest("hex");
    const m396Checksum = ledger396[395]!.sha256;

    const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8")) as {
      migrationBaseline: {
        expectedDirectoryCount: number;
        terminalMigration: string;
        terminalMigrationChecksum: string;
      };
    };
    expect(manifest.migrationBaseline.expectedDirectoryCount).toBeGreaterThanOrEqual(396);
    if (manifest.migrationBaseline.expectedDirectoryCount === 396) {
      expect(manifest.migrationBaseline.terminalMigration).toBe(MIGRATION_396_NAME);
      expect(manifest.migrationBaseline.terminalMigrationChecksum).toBe(m396Checksum);
    }

    const stagedTail = readFileSync(STAGED_TAIL_PATH, "utf8");
    expect(stagedTail).toContain(`CANDIDATE396='${candidate396}'`);
    expect(stagedTail).toContain("fullLedger.length===396&&fullHash===CANDIDATE396");

    const gate353 = readFileSync(GATE_353_PATH, "utf8");
    expect(gate353).toContain("matchesBaseline396");
    expect(gate353).toContain(MIGRATION_396_NAME);
    expect(gate353).toContain(m396Checksum);
  });
});
