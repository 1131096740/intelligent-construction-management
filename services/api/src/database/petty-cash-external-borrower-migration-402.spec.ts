import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const ROOT = join(__dirname, "..", "..");
const SCHEMA_PATH = join(ROOT, "prisma", "schema.prisma");
const MIGRATION_DIR = join(ROOT, "prisma", "migrations");
const MIGRATION_401 = "20261215180000_outbound_loan_linkages_and_bilateral_offset";
const MIGRATION_402 = "20261215190000_petty_cash_external_borrower";
const MIGRATION_402_PATH = join(MIGRATION_DIR, MIGRATION_402, "migration.sql");
const MANIFEST_PATH = join(ROOT, "prisma", "database-dynamic-gate-manifest.json");
const STAGED_TAIL_PATH = join(ROOT, "prisma", "local-staged-tail-qualification.cjs");
const GATE_353_PATH = join(ROOT, "prisma", "dynamic-gate-353.cjs");

describe("Migration #402 (petty_cash_external_borrower)", () => {
  const schema = readFileSync(SCHEMA_PATH, "utf8");
  const sql = readFileSync(MIGRATION_402_PATH, "utf8");

  const normalizedModel = (name: string) =>
    (schema.match(new RegExp(`model ${name} \\{([\\s\\S]*?)\\n\\}`, "u"))?.[1] ?? "")
      .replace(/[ \t]+/gu, " ");

  it("places migration #402 strictly after #401 at index 401", () => {
    const dirs = readdirSync(MIGRATION_DIR)
      .filter((entry) => /^\d{14}_/u.test(entry))
      .sort();
    expect(dirs.indexOf(MIGRATION_401)).toBe(400);
    expect(dirs.indexOf(MIGRATION_402)).toBe(401);
    expect(dirs.length).toBeGreaterThanOrEqual(402);
  });

  it("updates EmployeeProjectLoanAccount and OfflinePaidBackfillRecord in schema.prisma", () => {
    const loanAccount = normalizedModel("EmployeeProjectLoanAccount");
    expect(loanAccount).toContain("userId String?");
    expect(loanAccount).toContain('borrowerKind String @default("system_user")');
    expect(loanAccount).toContain("borrowerKey String");
    expect(loanAccount).toContain("borrowerNameSnapshot String?");
    expect(loanAccount).toContain("borrowerPhoneSnapshot String?");
    expect(loanAccount).toContain("@@unique([borrowerKey, scopeKey])");
    expect(loanAccount).not.toContain("@@unique([userId, scopeKey])");
    expect(loanAccount).toContain("@@index([userId, scopeKey])");
    expect(loanAccount).toContain("@@index([projectId, userId])");
    expect(loanAccount).toContain("@@index([companyEntityId, userId])");
    expect(loanAccount).toContain("@@index([borrowerKind, borrowerKey])");

    const backfill = normalizedModel("OfflinePaidBackfillRecord");
    expect(backfill).toContain("loanBorrowerUserId String?");
    expect(backfill).toContain("loanBorrowerNameSnapshot String?");
    expect(backfill).toContain("loanBorrowerPhoneSnapshot String?");
    expect(backfill).toContain("@@index([loanBorrowerNameSnapshot])");
  });

  it("backfills EmployeeProjectLoanAccount system users, swaps unique key, and enforces borrower_identity_check", () => {
    expect(sql).toContain('ADD COLUMN "borrowerKind" TEXT DEFAULT \'system_user\'');
    expect(sql).toContain('ADD COLUMN "borrowerKey" TEXT');
    expect(sql).toContain('ADD COLUMN "borrowerNameSnapshot" TEXT');
    expect(sql).toContain('ADD COLUMN "borrowerPhoneSnapshot" TEXT');
    expect(sql).toContain('"borrowerKey" = \'user:\' || a."userId"');
    expect(sql).toContain('ALTER COLUMN "userId" DROP NOT NULL');
    expect(sql).toContain('DROP CONSTRAINT IF EXISTS "EmployeeProjectLoanAccount_userId_scopeKey_key"');
    expect(sql).toContain('CREATE UNIQUE INDEX "EmployeeProjectLoanAccount_borrowerKey_scopeKey_key"');
    expect(sql).toContain('CREATE INDEX "EmployeeProjectLoanAccount_userId_scopeKey_idx"');
    expect(sql).toContain('CREATE INDEX "EmployeeProjectLoanAccount_borrowerKind_borrowerKey_idx"');
    expect(sql).toContain('ADD CONSTRAINT "EmployeeProjectLoanAccount_borrower_identity_check" CHECK');
    expect(sql).toContain("\"borrowerKind\" = 'system_user'");
    expect(sql).toContain("\"borrowerKind\" = 'external_person'");
    expect(sql).toContain("\"borrowerKey\" LIKE 'external:%'");
    expect(sql).toContain('btrim("borrowerNameSnapshot") <> \'\'');
    expect(sql).toContain('"borrowerPhoneSnapshot" IS NULL OR btrim("borrowerPhoneSnapshot") <> \'\'');
  });

  it("adds external borrower snapshot columns and enforces strict XOR in OfflinePaidBackfillRecord_loan_tuple_check", () => {
    expect(sql).toContain('ADD COLUMN "loanBorrowerNameSnapshot" TEXT');
    expect(sql).toContain('ADD COLUMN "loanBorrowerPhoneSnapshot" TEXT');
    expect(sql).toContain('DROP CONSTRAINT IF EXISTS "OfflinePaidBackfillRecord_loan_tuple_check"');
    expect(sql).toContain('ADD CONSTRAINT "OfflinePaidBackfillRecord_loan_tuple_check" CHECK');
    expect(sql).toContain('"loanBorrowerNameSnapshot" IS NULL');
    expect(sql).toContain('"loanBorrowerPhoneSnapshot" IS NULL');
    expect(sql).toMatch(
      /"loanBorrowerUserId" IS NOT NULL\s+AND "loanBorrowerNameSnapshot" IS NULL\s+AND "loanBorrowerPhoneSnapshot" IS NULL/u
    );
    expect(sql).toMatch(
      /"loanBorrowerUserId" IS NULL\s+AND "loanBorrowerNameSnapshot" IS NOT NULL\s+AND btrim\("loanBorrowerNameSnapshot"\) <> ''/u
    );
    expect(sql).toContain('"loanBorrowerPhoneSnapshot" IS NULL OR btrim("loanBorrowerPhoneSnapshot") <> \'\'');
  });

  it("syncs dynamic gate manifest, dynamic-gate-353.cjs, and local-staged-tail-qualification.cjs at #402", () => {
    const migrationNames = readdirSync(MIGRATION_DIR)
      .filter((entry) => /^\d{14}_/u.test(entry))
      .sort();
    const ledger402 = migrationNames.slice(0, 402).map((name) => ({
      name,
      sha256: createHash("sha256")
        .update(readFileSync(join(MIGRATION_DIR, name, "migration.sql")))
        .digest("hex"),
      finished: true,
      rolledBack: false
    }));
    const candidate402 = createHash("sha256")
      .update(JSON.stringify(ledger402))
      .digest("hex");
    const checksum402 = ledger402[401]!.sha256;

    const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8")) as {
      migrationBaseline: {
        expectedDirectoryCount: number;
        terminalMigration: string;
        terminalMigrationChecksum: string;
      };
    };
    expect(manifest.migrationBaseline.expectedDirectoryCount).toBeGreaterThanOrEqual(402);
    if (manifest.migrationBaseline.expectedDirectoryCount === 402) {
      expect(manifest.migrationBaseline.terminalMigration).toBe(MIGRATION_402);
      expect(manifest.migrationBaseline.terminalMigrationChecksum).toBe(checksum402);
    }

    const stagedTail = readFileSync(STAGED_TAIL_PATH, "utf8");
    expect(stagedTail).toContain(`CANDIDATE402='${candidate402}'`);
    expect(stagedTail).toContain("fullLedger.length===402&&fullHash===CANDIDATE402");

    const requireFromHere = createRequire(__filename);
    const gate353 = requireFromHere(GATE_353_PATH) as {
      matchesBaseline402?: (baseline: unknown) => boolean;
      commandFor402?: unknown;
      unadmittedGroups402?: unknown;
    };
    expect(typeof gate353.matchesBaseline402).toBe("function");
    expect(typeof gate353.commandFor402).toBe("function");
    expect(typeof gate353.unadmittedGroups402).toBe("function");
    if (manifest.migrationBaseline.expectedDirectoryCount === 402) {
      expect(gate353.matchesBaseline402?.(manifest.migrationBaseline)).toBe(true);
    }
  });
});
