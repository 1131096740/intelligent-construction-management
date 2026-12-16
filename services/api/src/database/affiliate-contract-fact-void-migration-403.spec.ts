import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const ROOT = join(__dirname, "..", "..");
const SCHEMA_PATH = join(ROOT, "prisma", "schema.prisma");
const MIGRATION_DIR = join(ROOT, "prisma", "migrations");
const MIGRATION_402 = "20261215190000_petty_cash_external_borrower";
const MIGRATION_403 = "20261216163000_affiliate_contract_fact_pending_void";
const MIGRATION_403_PATH = join(MIGRATION_DIR, MIGRATION_403, "migration.sql");
const MANIFEST_PATH = join(ROOT, "prisma", "database-dynamic-gate-manifest.json");
const STAGED_TAIL_PATH = join(ROOT, "prisma", "local-staged-tail-qualification.cjs");
const GATE_353_PATH = join(ROOT, "prisma", "dynamic-gate-353.cjs");

describe("Migration #403 (affiliate_contract_fact_pending_void)", () => {
  const schema = readFileSync(SCHEMA_PATH, "utf8");
  const sql = readFileSync(MIGRATION_403_PATH, "utf8");

  const normalizedModel = (name: string) =>
    (schema.match(new RegExp(`model ${name} \\{([\\s\\S]*?)\\n\\}`, "u"))?.[1] ?? "")
      .replace(/[ \t]+/gu, " ");

  it("places migration #403 strictly after #402 at index 402", () => {
    const dirs = readdirSync(MIGRATION_DIR)
      .filter((entry) => /^\d{14}_/u.test(entry))
      .sort();
    expect(dirs.indexOf(MIGRATION_402)).toBe(401);
    expect(dirs.indexOf(MIGRATION_403)).toBe(402);
    expect(dirs.length).toBeGreaterThanOrEqual(403);
  });

  it("adds voidedAt, voidedByUserId, voidReason and status index to ProjectAffiliateContractFact in schema.prisma", () => {
    const model = normalizedModel("ProjectAffiliateContractFact");
    expect(model).toContain("voidedAt DateTime?");
    expect(model).toContain("voidedByUserId String?");
    expect(model).toContain("voidReason String?");
    expect(model).toContain("@@index([projectId, status, voidedAt])");
  });

  it("enforces append-only, no-DELETE, confirmed-immutable, voided-terminal, and strict pending_confirm -> voided invariants", () => {
    expect(sql).toContain('ADD COLUMN "voidedAt" TIMESTAMP(3)');
    expect(sql).toContain('ADD COLUMN "voidedByUserId" TEXT');
    expect(sql).toContain('ADD COLUMN "voidReason" TEXT');
    expect(sql).toContain('DROP CONSTRAINT IF EXISTS "ProjectAffiliateContractFact_business_check"');
    expect(sql).toContain('ADD CONSTRAINT "ProjectAffiliateContractFact_business_check" CHECK');
    expect(sql).toContain("\"status\" = 'voided'");
    expect(sql).toContain("IF TG_OP = 'DELETE' THEN");
    expect(sql).toContain("affiliate contract facts cannot be deleted");
    expect(sql).toContain("IF OLD.\"status\" = 'confirmed' THEN");
    expect(sql).toContain("confirmed affiliate contract facts are append-only");
    expect(sql).toContain("IF OLD.\"status\" = 'voided' THEN");
    expect(sql).toContain("voided affiliate contract facts are terminal and immutable");
    expect(sql).toContain("SET search_path = pg_catalog, public, pg_temp");
    expect(sql).toContain("WHERE \"entryKind\" = 'original' AND \"status\" <> 'voided'");
    expect(sql).toContain("WHERE \"entryKind\" = 'reversal' AND \"status\" <> 'voided'");
  });

  it("syncs dynamic gate manifest, dynamic-gate-353.cjs, and local-staged-tail-qualification.cjs at #403", () => {
    const migrationNames = readdirSync(MIGRATION_DIR)
      .filter((entry) => /^\d{14}_/u.test(entry))
      .sort();
    const ledger403 = migrationNames.slice(0, 403).map((name) => ({
      name,
      sha256: createHash("sha256")
        .update(readFileSync(join(MIGRATION_DIR, name, "migration.sql")))
        .digest("hex"),
      finished: true,
      rolledBack: false
    }));
    const candidate403 = createHash("sha256")
      .update(JSON.stringify(ledger403))
      .digest("hex");
    const checksum403 = ledger403[402]!.sha256;

    const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8")) as {
      migrationBaseline: {
        expectedDirectoryCount: number;
        terminalMigration: string;
        terminalMigrationChecksum: string;
      };
    };
    expect(manifest.migrationBaseline.expectedDirectoryCount).toBeGreaterThanOrEqual(403);
    if (manifest.migrationBaseline.expectedDirectoryCount === 403) {
      expect(manifest.migrationBaseline.terminalMigration).toBe(MIGRATION_403);
      expect(manifest.migrationBaseline.terminalMigrationChecksum).toBe(checksum403);
    }

    const stagedTail = readFileSync(STAGED_TAIL_PATH, "utf8");
    expect(stagedTail).toContain(`CANDIDATE403='${candidate403}'`);
    expect(stagedTail).toContain("fullLedger.length===403&&fullHash===CANDIDATE403");

    const requireFromHere = createRequire(__filename);
    const gate353 = requireFromHere(GATE_353_PATH) as {
      matchesBaseline403?: (baseline: unknown) => boolean;
      commandFor403?: unknown;
      unadmittedGroups403?: unknown;
    };
    expect(typeof gate353.matchesBaseline403).toBe("function");
    expect(typeof gate353.commandFor403).toBe("function");
    expect(typeof gate353.unadmittedGroups403).toBe("function");
    if (manifest.migrationBaseline.expectedDirectoryCount === 403) {
      expect(gate353.matchesBaseline403?.(manifest.migrationBaseline)).toBe(true);
    }
  });
});
