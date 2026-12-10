import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const PRISMA_DIR = join(__dirname, "..", "..", "prisma");
const MIGRATIONS_DIR = join(PRISMA_DIR, "migrations");
const MIGRATION_387_NAME = "20261211010000_operational_payment_and_loan_opening_treatment";
const MIGRATION_387_PATH = join(MIGRATIONS_DIR, MIGRATION_387_NAME, "migration.sql");
const SCHEMA_PATH = join(PRISMA_DIR, "schema.prisma");
const STAGED_TAIL_PATH = join(PRISMA_DIR, "local-staged-tail-qualification.cjs");
const MANIFEST_PATH = join(PRISMA_DIR, "database-dynamic-gate-manifest.json");

describe("Migration #387 operational payment & employee loan openingTreatment (#704)", () => {
  const sql = readFileSync(MIGRATION_387_PATH, "utf8");

  it("adds openingTreatment columns, constraints, and guards for RegisteredOperationalPayment and EmployeeProjectLoanEntry", () => {
    expect(sql).toContain('ALTER COLUMN "registrationId" DROP NOT NULL');
    expect(sql).toContain('"RegisteredOperationalPayment_opening_treatment_check"');
    expect(sql).toContain("jg_registered_operational_payment_conservation()");
    expect(sql).toContain("jg_registered_operational_payment_allocation()");
    expect(sql).toContain("jg_validate_expense_public_cash_fact_v1()");
    expect(sql).toContain("jg_validate_expense_public_cash_impact_v1()");
    expect(sql).toContain("jg_validate_spot_public_cash_fact_v1()");
    expect(sql).toContain('"EmployeeProjectLoanEntry_opening_treatment_check"');
    expect(sql).toContain("jg_employee_loan_opening_treatment_guard()");
  });

  it("keeps schema.prisma synchronized with nullable registrationId and openingTreatment fields", () => {
    const schema = readFileSync(SCHEMA_PATH, "utf8");
    expect(schema).toContain("registrationId          String?                                  @unique");
    expect(schema).toContain("previousFundRegistrationId String?");
  });

  it("keeps manifest and CANDIDATE387 synchronized with the 387-migration ledger hash", () => {
    const migrationNames = readdirSync(MIGRATIONS_DIR)
      .filter((name) => existsSync(join(MIGRATIONS_DIR, name, "migration.sql")))
      .sort();
    expect(migrationNames.length).toBeGreaterThanOrEqual(387);
    const index387 = migrationNames.indexOf(MIGRATION_387_NAME);
    expect(index387).toBe(386);

    const ledger387 = migrationNames.slice(0, 387).map((name) => ({
      name,
      sha256: createHash("sha256")
        .update(readFileSync(join(MIGRATIONS_DIR, name, "migration.sql")))
        .digest("hex"),
      finished: true,
      rolledBack: false
    }));
    const expectedCandidate387 = createHash("sha256")
      .update(JSON.stringify(ledger387))
      .digest("hex");
    const expectedMigration387Sha = ledger387[386]!.sha256;

    const stagedTailSource = readFileSync(STAGED_TAIL_PATH, "utf8");
    const match = /\bCANDIDATE387='([a-f0-9]{64})'/u.exec(stagedTailSource);
    expect(match?.[1]).toBe(expectedCandidate387);

    const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8"));
    if (manifest.migrationBaseline.expectedDirectoryCount === 387) {
      expect(manifest.migrationBaseline.terminalMigration).toBe(MIGRATION_387_NAME);
      expect(manifest.migrationBaseline.terminalMigrationChecksum).toBe(expectedMigration387Sha);
    }
  });
});
