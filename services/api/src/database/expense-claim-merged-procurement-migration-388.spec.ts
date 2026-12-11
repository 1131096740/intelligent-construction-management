import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(__dirname, "../../../..");
const MIGRATION_DIR = "20261211120000_expense_claim_merged_procurement_links";
const MIGRATIONS_DIR = resolve(ROOT, "services/api/prisma/migrations");
const MIGRATION_PATH = resolve(MIGRATIONS_DIR, MIGRATION_DIR, "migration.sql");
const SCHEMA_PATH = resolve(ROOT, "services/api/prisma/schema.prisma");
const STAGED_TAIL_PATH = resolve(
  ROOT,
  "services/api/prisma/local-staged-tail-qualification.cjs"
);
const MANIFEST_PATH = resolve(
  ROOT,
  "services/api/prisma/database-dynamic-gate-manifest.json"
);

describe("migration #388: expense claim merged procurement links", () => {
  const sql = readFileSync(MIGRATION_PATH, "utf8");
  const schema = readFileSync(SCHEMA_PATH, "utf8");

  it("wraps DDL and backfill in a single transaction with idempotent guards and identifier lengths <= 63", () => {
    expect(sql).toMatch(/^\s*(?:--[^\n]*\n\s*)*BEGIN;/u);
    expect(sql.trimEnd().endsWith("COMMIT;")).toBe(true);

    const identifiers = [...sql.matchAll(/"([A-Za-z0-9_]+)"/g)].map(
      (match) => match[1]
    );
    for (const id of identifiers) {
      expect(Buffer.byteLength(id, "utf8")).toBeLessThanOrEqual(63);
    }

    expect(sql).toContain('CREATE TABLE IF NOT EXISTS public."ExpenseClaimProcurementLink"');
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS "linkedProcurementKind" TEXT');
    expect(sql).toContain("CREATE OR REPLACE FUNCTION");
  });

  it("enforces ON DELETE RESTRICT, check constraints, partial unique indexes, and least-privilege grants without DELETE for jiangkong_runtime", () => {
    expect(sql).toContain("ON DELETE RESTRICT ON UPDATE RESTRICT");
    expect(sql).toContain('"ExpenseClaimProcurementLink_kind_target_chk"');
    expect(sql).toContain('"ExpenseClaimProcurementLink_active_release_chk"');
    expect(sql).toContain('"ExpenseClaimProcurementLink_active_gp_uniq"');
    expect(sql).toContain('"ExpenseClaimProcurementLink_active_sp_uniq"');
    expect(sql).toContain(
      'REVOKE ALL ON TABLE public."ExpenseClaimProcurementLink" FROM PUBLIC;'
    );
    expect(sql).toContain(
      'GRANT SELECT, INSERT, UPDATE ON TABLE public."ExpenseClaimProcurementLink" TO jiangkong_runtime;'
    );
    expect(sql).toContain(
      "OR has_table_privilege(runtime_oid, 'public.\"ExpenseClaimProcurementLink\"', 'DELETE')"
    );
    expect(sql).toContain(
      'GRANT SELECT ON TABLE public."ExpenseClaimProcurementLink" TO jiangkong_backup_reader;'
    );
  });

  it("installs Step A assignment lock column filter before backfill and upgrades legacy exclusivity guards", () => {
    const stepAIdx = sql.indexOf("ExpenseClaim_lock_standalone_assignment");
    const stepBIdx = sql.indexOf("INSERT INTO public.\"ExpenseClaimProcurementLink\"");
    expect(stepAIdx).toBeGreaterThan(-1);
    expect(stepBIdx).toBeGreaterThan(stepAIdx);

    expect(sql).toContain(
      'AFTER INSERT OR UPDATE OF "projectId", "claimType", "actualPurchaseBatchId", "status", "voidedAt", "approvedAt"'
    );
    expect(sql).toContain('"ExpenseClaim_general_procurement_guard"');
    expect(sql).toContain('"ExpenseClaim_spot_procurement_guard"');
    expect(sql).toContain('"ExpenseClaim_general_procurement_identity_check"');
    expect(sql).toContain('"ExpenseClaim_incidental_expense_category_check"');
    expect(sql).toContain('"ExpenseClaim_cost_bearing_company_check"');
  });

  it("does not reference nonexistent abandonedAt column on ExpenseClaim and clears legacy GP/SP columns on migrated reimbursement claims", () => {
    expect(sql).not.toMatch(/\b(?:ec|claim_row|c)\."abandonedAt"/u);
    expect(sql).toContain("voidedAt");
    expect(sql).toContain("SET");
    expect(sql).toContain('"linkedProcurementKind" = CASE');
    expect(sql).toContain('"generalProcurementId" = NULL');
    expect(sql).toContain('"spotProcurementId" = NULL');
    expect(sql).toContain('"generalProcurementRequestKey" = NULL');
    expect(sql).toContain('"generalProcurementFingerprint" = NULL');
  });

  it("installs link guard, GUC-gated physical delete for unsubmitted drafts, auto-release trigger, and SpotProcurementPayment mutex", () => {
    expect(sql).toContain("app.jg_deleting_unsubmitted_expense_claim");
    expect(sql.toLowerCase()).toContain("public.jg_delete_unsubmitted_expense_claim(text, text, timestamp)");
    expect(sql.toLowerCase()).toContain("public.jg_delete_unsubmitted_general_procurement(text, text, integer)");
    expect(sql).toContain('"ExpenseClaimProcurementLink_before_write_guard_trg"');
    expect(sql).toContain('"ExpenseClaim_linked_procurement_guard"');
    expect(sql).toContain('"ExpenseClaim_after_status_release_links_trg"');
    expect(sql).toContain('"SpotProcurementPayment_expense_claim_link_mutex_trg"');
    expect(sql).toContain("auto_after_procurement_approval");
  });

  it("keeps schema.prisma and all dynamic gate/zeroing baseline files synchronized at >= 388", () => {
    expect(schema).toContain("model ExpenseClaimProcurementLink");
    expect(schema).toContain("linkedProcurementKind");

    const migrationNames = readdirSync(MIGRATIONS_DIR)
      .filter((name) => existsSync(join(MIGRATIONS_DIR, name, "migration.sql")))
      .sort();
    expect(migrationNames.length).toBeGreaterThanOrEqual(388);
    expect(migrationNames.indexOf(MIGRATION_DIR)).toBe(387);

    const ledger388 = migrationNames.slice(0, 388).map((name) => ({
      name,
      sha256: createHash("sha256")
        .update(readFileSync(join(MIGRATIONS_DIR, name, "migration.sql")))
        .digest("hex"),
      finished: true,
      rolledBack: false
    }));
    const expectedCandidate388 = createHash("sha256")
      .update(JSON.stringify(ledger388))
      .digest("hex");
    const stagedTailSource = readFileSync(STAGED_TAIL_PATH, "utf8");
    const match = /\bCANDIDATE388='([a-f0-9]{64})'/u.exec(stagedTailSource);
    expect(match?.[1]).toBe(expectedCandidate388);

    const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8")) as {
      migrationBaseline: {
        expectedDirectoryCount: number;
        terminalMigration: string;
        terminalMigrationChecksum: string;
      };
      executionInventory: { ciEligible: { groups: number } };
    };
    const actualChecksum = createHash("sha256").update(sql).digest("hex");
    expect(manifest.migrationBaseline.expectedDirectoryCount).toBeGreaterThanOrEqual(388);
    if (manifest.migrationBaseline.expectedDirectoryCount === 388) {
      expect(manifest.migrationBaseline.terminalMigration).toBe(MIGRATION_DIR);
      expect(manifest.migrationBaseline.terminalMigrationChecksum).toBe(actualChecksum);
    }
    expect(manifest.executionInventory.ciEligible.groups).toBe(47);

    const zeroingPolicy = readFileSync(
      resolve(ROOT, "services/api/scripts/business-zeroing-policy.cjs"),
      "utf8"
    );
    expect(zeroingPolicy).toContain("ExpenseClaimProcurementLink");
  });
});
