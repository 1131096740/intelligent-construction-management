import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(__dirname, "../../../..");
const MIGRATION_395_NAME = "20261214020000_upward_remittance_fund_account_linkage";
const MIGRATIONS_DIR = resolve(ROOT, "services/api/prisma/migrations");
const MIGRATION_395_PATH = resolve(MIGRATIONS_DIR, MIGRATION_395_NAME, "migration.sql");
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

describe("Migration #395 upward remittance 3-state fund-account linkage & OPS-09 conservation guards", () => {
  const rawSql = readFileSync(MIGRATION_395_PATH, "utf8");
  const sql = stripSqlComments(rawSql);
  const schema = readFileSync(SCHEMA_PATH, "utf8");

  it("declares ProjectUpstreamFundFact linkage columns, FKs, unique keys, and index in schema.prisma", () => {
    const modelBlock = schema.match(/model ProjectUpstreamFundFact \{[\s\S]*?\n\}/u)?.[0] ?? "";
    expect(modelBlock).toContain("evidenceReference               String?");
    expect(modelBlock).toContain("fundOpeningTreatment            String?");
    expect(modelBlock).toContain("fundAnchorAsOfDate              String?");
    expect(modelBlock).toContain("fundAccountId                   String?");
    expect(modelBlock).toContain("fundRegistrationId              String?                         @unique");
    expect(modelBlock).toContain("fundSourceBatchId               String?                         @unique");
    expect(modelBlock).toContain("fundBalanceSkippedReason        String?");
    expect(modelBlock).toContain("@@index([fundAccountId, status, occurredAt])");
  });

  it("runs inside a single transaction without CONCURRENTLY and extends transfer_kind_check", () => {
    expect(sql).toMatch(/^\s*BEGIN;/u);
    expect(sql.trimEnd()).toMatch(/COMMIT;$/u);
    expect(sql).not.toMatch(/\bCONCURRENTLY\b/iu);
    expect(sql).toContain("'upward_remittance_receipt'");
    expect(sql).toContain("'upward_remittance_correction'");
    expect(sql).toContain("'upward_remittance_reversal'");
  });

  it("never alters SHA-256 sealed jg_file_business_binding_columns or FileObject triggers", () => {
    expect(sql).not.toContain("jg_file_business_binding_columns");
    expect(sql).not.toMatch(/ON\s+(?:public\.)?"FileObject"/iu);
  });

  it("adds linkage columns, ON DELETE RESTRICT FKs, index, safe backfill, and table CHECKs", () => {
    expect(sql).toContain('"evidenceReference" TEXT');
    expect(sql).toContain('"fundOpeningTreatment" TEXT');
    expect(sql).toContain('"fundAnchorAsOfDate" TEXT');
    expect(sql).toContain('"fundAccountId" TEXT');
    expect(sql).toContain('"fundRegistrationId" TEXT');
    expect(sql).toContain('"fundSourceBatchId" TEXT');
    expect(sql).toContain('"fundBalanceSkippedReason" TEXT');
    expect(sql).toContain('REFERENCES public."RegisteredFundAccount"("id")');
    expect(sql).toContain('REFERENCES public."FundAccountBalanceRegistration"("id")');
    expect(sql).toContain('REFERENCES public."FundAccountSourceBatch"("id")');
    expect(sql).toContain("ProjectUpstreamFundFact_fundAccountId_status_occurredAt_idx");
    expect(sql).toContain(`SET "fundOpeningTreatment" = 'included_in_opening'`);
    expect(sql).toContain("ProjectUpstreamFundFact_fundOpeningTreatment_check");
    expect(sql).toContain("ProjectUpstreamFundFact_fundAnchorAsOfDate_check");
    expect(sql).toContain("ProjectUpstreamFundFact_fund_linkage_check");
  });

  it("defines hardened 3-state, predecessor, and 3 deferred balance triggers with PUBLIC revoked", () => {
    for (const fnName of [
      "guard_project_upstream_fund_fact_update",
      "jg_guard_upward_remittance_3state_date",
      "jg_upward_remittance_fund_predecessor",
      "jg_upward_remittance_receipt_check",
      "jg_upward_remittance_correction_check",
      "jg_upward_remittance_reversal_check"
    ]) {
      expect(sql).toContain(`FUNCTION public."${fnName}"()`);
      expect(sql).toContain(`REVOKE ALL ON FUNCTION public."${fnName}"() FROM PUBLIC`);
    }
    expect(sql).toContain("SET search_path = pg_catalog, public, pg_temp");
    expect(sql).toContain("FundAccountBalanceRegistration_upward_remittance_receipt");
    expect(sql).toContain("FundAccountBalanceRegistration_upward_remittance_correction");
    expect(sql).toContain("FundAccountBalanceRegistration_upward_remittance_reversal");
    expect(sql).toContain("ProjectUpstreamFundFact_3state_date_guard");
  });

  it("syncs database-dynamic-gate-manifest.json, dynamic-gate-353.cjs, and CANDIDATE395 in local-staged-tail-qualification.cjs", () => {
    const migrationNames = readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b, "en"));
    expect(migrationNames.indexOf(MIGRATION_395_NAME)).toBe(394);

    const ledger395 = migrationNames.slice(0, 395).map((name) => ({
      name,
      sha256: createHash("sha256")
        .update(readFileSync(resolve(MIGRATIONS_DIR, name, "migration.sql")))
        .digest("hex"),
      finished: true,
      rolledBack: false
    }));
    const expectedCandidate395 = createHash("sha256")
      .update(JSON.stringify(ledger395))
      .digest("hex");
    const stagedTailSource = readFileSync(STAGED_TAIL_PATH, "utf8");
    const match = /\bCANDIDATE395='([a-f0-9]{64})'/u.exec(stagedTailSource);
    expect(match?.[1]).toBe(expectedCandidate395);

    const actualChecksum = createHash("sha256").update(readFileSync(MIGRATION_395_PATH)).digest("hex");
    const gate353Source = readFileSync(GATE_353_PATH, "utf8");
    expect(gate353Source).toContain("matchesBaseline395");
    expect(gate353Source).toContain(actualChecksum);

    const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8")) as {
      migrationBaseline: {
        expectedDirectoryCount: number;
        terminalMigration: string;
        terminalMigrationChecksum: string;
      };
    };
    expect(manifest.migrationBaseline.expectedDirectoryCount).toBeGreaterThanOrEqual(395);
    if (manifest.migrationBaseline.expectedDirectoryCount === 395) {
      expect(manifest.migrationBaseline.terminalMigration).toBe(MIGRATION_395_NAME);
      expect(manifest.migrationBaseline.terminalMigrationChecksum).toBe(actualChecksum);
    }
  });
});
