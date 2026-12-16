import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const ROOT = join(__dirname, "..", "..");
const SCHEMA_PATH = join(ROOT, "prisma", "schema.prisma");
const MIGRATION_DIR = join(ROOT, "prisma", "migrations");
const MIGRATION_403 = "20261216163000_affiliate_contract_fact_pending_void";
const MIGRATION_404 = "20261216180000_owner_settlement_payment_1step_and_history";
const MIGRATION_404_PATH = join(MIGRATION_DIR, MIGRATION_404, "migration.sql");
const MANIFEST_PATH = join(ROOT, "prisma", "database-dynamic-gate-manifest.json");
const STAGED_TAIL_PATH = join(ROOT, "prisma", "local-staged-tail-qualification.cjs");
const GATE_353_PATH = join(ROOT, "prisma", "dynamic-gate-353.cjs");

describe("Migration #404 (owner_settlement_payment_1step_and_history)", () => {
  const schema = readFileSync(SCHEMA_PATH, "utf8");
  const sql = readFileSync(MIGRATION_404_PATH, "utf8");

  const normalizedModel = (name: string) =>
    (schema.match(new RegExp(`model ${name} \\{([\\s\\S]*?)\\n\\}`, "u"))?.[1] ?? "")
      .replace(/[ \t]+/gu, " ");

  it("places migration #404 strictly after #403 at index 403", () => {
    const dirs = readdirSync(MIGRATION_DIR)
      .filter((entry) => /^\d{14}_/u.test(entry))
      .sort();
    expect(dirs.indexOf(MIGRATION_403)).toBe(402);
    expect(dirs.indexOf(MIGRATION_404)).toBe(403);
    expect(dirs.length).toBeGreaterThanOrEqual(404);
  });

  it("adds nullable periodLabel and remark to ProjectOwnerSettlementEntry and periodLabel to ProjectUpstreamFundFact in schema.prisma", () => {
    const ownerSettlementModel = normalizedModel("ProjectOwnerSettlementEntry");
    expect(ownerSettlementModel).toContain("periodLabel String?");
    expect(ownerSettlementModel).toContain("remark String?");

    const upstreamFundModel = normalizedModel("ProjectUpstreamFundFact");
    expect(upstreamFundModel).toContain("periodLabel String?");
  });

  it("lifts historical date block in requireProjectOwnerSettlementSource and preserves upstream fund immutability and strict non-owner signature checks", () => {
    expect(sql).toContain('ADD COLUMN "periodLabel" TEXT');
    expect(sql).toContain('ADD COLUMN "remark" TEXT');
    expect(sql).toContain('p."operatingLedgerEffectiveDate" IS NOT NULL');
    expect(sql).not.toContain('p."operatingLedgerEffectiveDate" <= NEW."occurredAt"');
    expect(sql).toContain('REVOKE ALL ON FUNCTION public."requireProjectOwnerSettlementSource"() FROM PUBLIC');
    expect(sql).toContain("\"factType\" = 'owner_payment_to_affiliate'");
    expect(sql).toContain("\"basisType\" = 'written'");
    expect(sql).toContain('NEW."periodLabel"');
    expect(sql).toContain('OLD."periodLabel"');
    expect(sql).toContain('REVOKE ALL ON FUNCTION public."guard_project_upstream_fund_fact_update"() FROM PUBLIC');
  });

  it("syncs dynamic gate manifest, dynamic-gate-353.cjs, and local-staged-tail-qualification.cjs at #404", () => {
    const migrationNames = readdirSync(MIGRATION_DIR)
      .filter((entry) => /^\d{14}_/u.test(entry))
      .sort();
    const ledger404 = migrationNames.slice(0, 404).map((name) => ({
      name,
      sha256: createHash("sha256")
        .update(readFileSync(join(MIGRATION_DIR, name, "migration.sql")))
        .digest("hex"),
      finished: true,
      rolledBack: false
    }));
    const candidate404 = createHash("sha256")
      .update(JSON.stringify(ledger404))
      .digest("hex");
    const checksum404 = ledger404[403]!.sha256;

    const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8")) as {
      migrationBaseline: {
        expectedDirectoryCount: number;
        terminalMigration: string;
        terminalMigrationChecksum: string;
      };
    };
    expect(manifest.migrationBaseline.expectedDirectoryCount).toBeGreaterThanOrEqual(404);
    if (manifest.migrationBaseline.expectedDirectoryCount === 404) {
      expect(manifest.migrationBaseline.terminalMigration).toBe(MIGRATION_404);
      expect(manifest.migrationBaseline.terminalMigrationChecksum).toBe(checksum404);
    }

    const stagedTail = readFileSync(STAGED_TAIL_PATH, "utf8");
    expect(stagedTail).toContain(`CANDIDATE404='${candidate404}'`);
    expect(stagedTail).toContain("fullLedger.length===404&&fullHash===CANDIDATE404");

    const requireFromHere = createRequire(__filename);
    const gate353 = requireFromHere(GATE_353_PATH) as {
      matchesBaseline404?: (baseline: unknown) => boolean;
      commandFor404?: unknown;
      unadmittedGroups404?: unknown;
    };
    expect(typeof gate353.matchesBaseline404).toBe("function");
    expect(typeof gate353.commandFor404).toBe("function");
    expect(typeof gate353.unadmittedGroups404).toBe("function");
    if (manifest.migrationBaseline.expectedDirectoryCount === 404) {
      expect(gate353.matchesBaseline404?.(manifest.migrationBaseline)).toBe(true);
    }
  });
});
