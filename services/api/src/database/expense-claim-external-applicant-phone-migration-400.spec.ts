import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const ROOT = join(__dirname, "..", "..");
const MIGRATION_DIR = join(ROOT, "prisma", "migrations");
const MIGRATION_399 = "20261215150000_outbound_loan_core_and_repayment";
const MIGRATION_400 = "20261215180000_expense_claim_external_applicant_phone_optional";
const MIGRATION_400_PATH = join(MIGRATION_DIR, MIGRATION_400, "migration.sql");
const MANIFEST_PATH = join(ROOT, "prisma", "database-dynamic-gate-manifest.json");
const STAGED_TAIL_PATH = join(ROOT, "prisma", "local-staged-tail-qualification.cjs");
const GATE_353_PATH = join(ROOT, "prisma", "dynamic-gate-353.cjs");

describe("Migration #400 (expense_claim_external_applicant_phone_optional)", () => {
  const sql = readFileSync(MIGRATION_400_PATH, "utf8");

  it("places migration #400 strictly after #399 at index 399", () => {
    const dirs = readdirSync(MIGRATION_DIR)
      .filter((entry) => /^\d{14}_/u.test(entry))
      .sort();
    expect(dirs.indexOf(MIGRATION_399)).toBe(398);
    expect(dirs.indexOf(MIGRATION_400)).toBe(399);
    expect(dirs.length).toBeGreaterThanOrEqual(400);
  });

  it("relaxes ExpenseClaim_applicant_identity_check to allow NULL phone for no-account external applicants while rejecting blank strings", () => {
    expect(sql).toContain('DROP CONSTRAINT IF EXISTS "ExpenseClaim_applicant_identity_check"');
    expect(sql).toContain('ADD CONSTRAINT "ExpenseClaim_applicant_identity_check" CHECK');
    expect(sql).toContain('"applicantUserId" IS NULL');
    expect(sql).toContain('btrim("applicantNameSnapshot") <> \'\'');
    expect(sql).toContain('"applicantPhoneSnapshot" IS NULL OR btrim("applicantPhoneSnapshot") <> \'\'');
  });

  it("syncs dynamic gate manifest, dynamic-gate-353.cjs, and local-staged-tail-qualification.cjs at #400", () => {
    const migrationNames = readdirSync(MIGRATION_DIR)
      .filter((entry) => /^\d{14}_/u.test(entry))
      .sort();
    const ledger400 = migrationNames.slice(0, 400).map((name) => ({
      name,
      sha256: createHash("sha256")
        .update(readFileSync(join(MIGRATION_DIR, name, "migration.sql")))
        .digest("hex"),
      finished: true,
      rolledBack: false
    }));
    const candidate400 = createHash("sha256")
      .update(JSON.stringify(ledger400))
      .digest("hex");
    const checksum400 = ledger400[399]!.sha256;

    const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8")) as {
      migrationBaseline: {
        expectedDirectoryCount: number;
        terminalMigration: string;
        terminalMigrationChecksum: string;
      };
    };
    expect(manifest.migrationBaseline.expectedDirectoryCount).toBeGreaterThanOrEqual(400);
    if (manifest.migrationBaseline.expectedDirectoryCount === 400) {
      expect(manifest.migrationBaseline.terminalMigration).toBe(MIGRATION_400);
      expect(manifest.migrationBaseline.terminalMigrationChecksum).toBe(checksum400);
    }

    const stagedTail = readFileSync(STAGED_TAIL_PATH, "utf8");
    expect(stagedTail).toContain(`CANDIDATE400='${candidate400}'`);
    expect(stagedTail).toContain("fullLedger.length===400&&fullHash===CANDIDATE400");

    const requireFromHere = createRequire(__filename);
    const gate353 = requireFromHere(GATE_353_PATH) as {
      matchesBaseline400?: (baseline: unknown) => boolean;
      commandFor400?: unknown;
      unadmittedGroups400?: unknown;
    };
    expect(typeof gate353.matchesBaseline400).toBe("function");
    expect(typeof gate353.commandFor400).toBe("function");
    expect(typeof gate353.unadmittedGroups400).toBe("function");
    if (manifest.migrationBaseline.expectedDirectoryCount === 400) {
      expect(gate353.matchesBaseline400?.(manifest.migrationBaseline)).toBe(true);
    }
  });
});
