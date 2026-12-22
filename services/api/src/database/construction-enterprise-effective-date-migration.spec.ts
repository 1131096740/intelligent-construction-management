import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const ROOT = join(__dirname, "..", "..");
const MIGRATION_DIR = join(ROOT, "prisma", "migrations");
const MIGRATION_413 = "20261221010000_project_fund_plan_system_affiliate_contracts";
const MIGRATION_414 = "20261222010000_allow_backdating_construction_enterprise_effective_from";
const MIGRATION_414_PATH = join(MIGRATION_DIR, MIGRATION_414, "migration.sql");
const MANIFEST_PATH = join(ROOT, "prisma", "database-dynamic-gate-manifest.json");
const STAGED_TAIL_PATH = join(ROOT, "prisma", "local-staged-tail-qualification.cjs");
const GATE_353_PATH = join(ROOT, "prisma", "dynamic-gate-353.cjs");

describe("Migration #414 (allow_backdating_construction_enterprise_effective_from)", () => {
  const sql = readFileSync(MIGRATION_414_PATH, "utf8");

  it("places migration #414 strictly after #413 at index 413 (414th migration)", () => {
    const dirs = readdirSync(MIGRATION_DIR)
      .filter((entry) => /^\d{14}_/u.test(entry))
      .sort((a, b) => a.localeCompare(b, "en"));
    expect(dirs.indexOf(MIGRATION_413)).toBe(412);
    expect(dirs.indexOf(MIGRATION_414)).toBe(413);
    expect(dirs.length).toBeGreaterThanOrEqual(414);
  });

  it("allows only strictly earlier effectiveFrom on active external_affiliate while keeping identity, endedAt, and forward moves locked", () => {
    expect(sql).toContain('CREATE OR REPLACE FUNCTION "protectLockedProjectConstructionEnterprise"()');
    expect(sql).toContain('OLD."assignmentKind" = \'external_affiliate\'');
    expect(sql).toContain('OLD."endedAt" IS NULL');
    expect(sql).toContain('NEW."effectiveFrom" < OLD."effectiveFrom"');
    expect(sql).toContain('OLD."businessPartyId" IS DISTINCT FROM NEW."businessPartyId"');
    expect(sql).toContain('OLD."businessPartyVersionId" IS DISTINCT FROM NEW."businessPartyVersionId"');
    expect(sql).toContain('OLD."endedAt" IS DISTINCT FROM NEW."endedAt"');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION "validateProjectConstructionEnterprisePeriod"()');
    expect(sql).toContain("施工企业生效日不能早于历史施工企业记录的结束时间");
    expect(sql).not.toMatch(/\bCONCURRENTLY\b/iu);
  });

  it("syncs manifest, dynamic-gate-353.cjs, and local-staged-tail-qualification.cjs at #414", () => {
    const migrationNames = readdirSync(MIGRATION_DIR, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b, "en"));
    expect(migrationNames.indexOf(MIGRATION_414)).toBe(413);

    const ledger414 = migrationNames.slice(0, 414).map((name) => ({
      name,
      sha256: createHash("sha256")
        .update(readFileSync(join(MIGRATION_DIR, name, "migration.sql")))
        .digest("hex"),
      finished: true,
      rolledBack: false
    }));
    const candidate414 = createHash("sha256")
      .update(JSON.stringify(ledger414))
      .digest("hex");
    const m414Checksum = ledger414[413]!.sha256;

    const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8")) as {
      migrationBaseline: {
        expectedDirectoryCount: number;
        terminalMigration: string;
        terminalMigrationChecksum: string;
      };
    };
    expect(manifest.migrationBaseline.expectedDirectoryCount).toBeGreaterThanOrEqual(414);
    if (manifest.migrationBaseline.expectedDirectoryCount === 414) {
      expect(manifest.migrationBaseline.terminalMigration).toBe(MIGRATION_414);
      expect(manifest.migrationBaseline.terminalMigrationChecksum).toBe(m414Checksum);
    }

    const stagedTail = readFileSync(STAGED_TAIL_PATH, "utf8");
    expect(stagedTail).toContain(`CANDIDATE414='${candidate414}'`);
    expect(stagedTail).toContain("fullLedger.length===414&&fullHash===CANDIDATE414");

    const requireFromHere = createRequire(__filename);
    const gate353 = requireFromHere(GATE_353_PATH) as {
      matchesBaseline414?: (baseline: unknown) => boolean;
    };
    expect(typeof gate353.matchesBaseline414).toBe("function");
    if (manifest.migrationBaseline.expectedDirectoryCount === 414) {
      expect(gate353.matchesBaseline414?.(manifest.migrationBaseline)).toBe(true);
    }
  });
});
