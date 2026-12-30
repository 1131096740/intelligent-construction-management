import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

const API_ROOT = resolve(__dirname, "../..");
const REPO_ROOT = resolve(API_ROOT, "../..");
const MIGRATIONS_ROOT = join(API_ROOT, "prisma", "migrations");
const MIGRATION_426 = "20261229020000_contract_v2_archive_images_and_staff_scope";
const MIGRATION_427 = "20261230130000_audit_1b3_expense_reversal_debtor_and_spot_freeze";
const MIGRATION_427_SQL_PATH = join(MIGRATIONS_ROOT, MIGRATION_427, "migration.sql");
const MANIFEST_PATH = join(API_ROOT, "prisma", "database-dynamic-gate-manifest.json");
const STAGED_TAIL_PATH = join(API_ROOT, "prisma", "local-staged-tail-qualification.cjs");
const GATE_353_PATH = join(API_ROOT, "prisma", "dynamic-gate-353.cjs");
const DYNAMIC_RUNNER_PATH = join(API_ROOT, "prisma", "run-database-dynamic-gate-local.cjs");
const POL21_PATH = join(REPO_ROOT, "scripts", "lib", "pol21-cross-domain-acceptance.mjs");

const EXPECTED_TERMINAL_CHECKSUM =
  "54502a58bdc7fc2f8b9dab7afbc3b13e14edaf9458ce3f33cd81bfde40154ccd";
const EXPECTED_CANDIDATE427 =
  "75932f25f2ae7af1286ab16319639e579ef6fc153f84ed5fb104864fdb93d88c";

function sha256Hex(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

function stripSqlComments(sql: string): string {
  return sql.replace(/\/\*[\s\S]*?\*\//gu, "").replace(/--[^\n]*/gu, "");
}

describe("Migration #427 (Audit 1B-3: P0-8, P0-9, P0-10) static contract", () => {
  const sql = readFileSync(MIGRATION_427_SQL_PATH, "utf8");
  const executableSql = stripSqlComments(sql);
  const requireFromHere = createRequire(__filename);

  it("synchronizes ledger, manifest, staged tail CANDIDATE427, dynamic-gate-353, runner, POL-21, and runtime-role contract", () => {
    const dirs = readdirSync(MIGRATIONS_ROOT, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && /^\d{14}_/u.test(entry.name))
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b, "en"));

    expect(dirs.indexOf(MIGRATION_426)).toBe(425);
    expect(dirs.indexOf(MIGRATION_427)).toBe(426);
    expect(dirs.length).toBeGreaterThanOrEqual(427);

    const ledger427 = dirs.slice(0, 427).map((name) => ({
      name,
      sha256: sha256Hex(readFileSync(join(MIGRATIONS_ROOT, name, "migration.sql"))),
      finished: true,
      rolledBack: false
    }));
    expect(ledger427[426]?.name).toBe(MIGRATION_427);
    expect(ledger427[426]?.sha256).toBe(EXPECTED_TERMINAL_CHECKSUM);
    expect(sha256Hex(JSON.stringify(ledger427))).toBe(EXPECTED_CANDIDATE427);

    const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8")) as {
      migrationBaseline: {
        expectedDirectoryCount: number;
        terminalMigration: string;
        terminalMigrationChecksum: string;
      };
    };
    expect(manifest.migrationBaseline.expectedDirectoryCount).toBeGreaterThanOrEqual(427);
    if (manifest.migrationBaseline.expectedDirectoryCount === 427) {
      expect(manifest.migrationBaseline.terminalMigration).toBe(MIGRATION_427);
      expect(manifest.migrationBaseline.terminalMigrationChecksum).toBe(EXPECTED_TERMINAL_CHECKSUM);
    }

    const stagedTail = readFileSync(STAGED_TAIL_PATH, "utf8");
    expect(stagedTail).toContain(`CANDIDATE427='${EXPECTED_CANDIDATE427}'`);
    expect(stagedTail).toContain("fullLedger.length===427&&fullHash===CANDIDATE427");

    const gate353 = requireFromHere(GATE_353_PATH) as {
      commandFor427?: unknown;
      unadmittedGroups427?: unknown;
      matchesBaseline427?: (baseline: unknown) => boolean;
    };
    expect(typeof gate353.commandFor427).toBe("function");
    expect(typeof gate353.unadmittedGroups427).toBe("function");
    expect(typeof gate353.matchesBaseline427).toBe("function");
    if (manifest.migrationBaseline.expectedDirectoryCount === 427) {
      expect(gate353.matchesBaseline427?.(manifest.migrationBaseline)).toBe(true);
    }

    const runner = readFileSync(DYNAMIC_RUNNER_PATH, "utf8");
    expect(runner).toContain("matchesBaseline427");

    const pol21 = readFileSync(POL21_PATH, "utf8");
    expect(pol21).toContain("migrationCount === 427");
    expect(pol21).toContain("gate353.matchesBaseline427");

    const runtimeContract = requireFromHere(join(API_ROOT, "prisma/runtime-role-function-contract.cjs")) as {
      auditRuntimeRoleFunctionCoverage: (repoRoot: string) => {
        ungranted: Array<{ name: string }>;
      };
    };
    const coverage = runtimeContract.auditRuntimeRoleFunctionCoverage(REPO_ROOT);
    expect(coverage.ungranted).toEqual([]);
  });

  it("satisfies transaction safety, least-privilege trigger ACLs, and P0-8/P0-9/P0-10 trigger invariants", () => {
    expect(executableSql).toMatch(/^\s*BEGIN;/mu);
    expect(executableSql).toMatch(/\bCOMMIT;\s*$/u);
    expect(executableSql).not.toMatch(/\bCONCURRENTLY\b/iu);
    expect(executableSql).not.toMatch(/GRANT\b[\s\S]*?\bTO\s+PUBLIC\b/iu);
    expect(executableSql).not.toMatch(/GRANT\s+EXECUTE\s+ON\s+FUNCTION[\s\S]*?TO\s+jiangkong_runtime/iu);

    // P0-8: reversal branches on expense public cash fact & impact triggers + non-Task16 CHECK patch
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.jg_validate_expense_public_cash_fact_v1()");
    expect(sql).toContain("NEW.\"entryKind\" = 'reversal'");
    expect(sql).toContain("expense_payment_reversal");
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.jg_validate_expense_public_cash_impact_v1()");
    expect(sql).toContain("source.\"entryKind\" = 'reversal'");
    expect(sql).toContain("OperatingImpactEntry_subject_check");
    expect(sql).toContain("OperatingImpactEntry_supported_subject_check");
    expect(sql).toContain("OperatingImpactEntry_impact_kind_check");

    // P0-9: effective debtor formula across conservation, voucher, batch voucher, and public-cash fact triggers
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.jg_registered_operational_payment_conservation()");
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.jg_finish_expense_public_cash_voucher()");
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.jg_finish_expense_public_cash_batch_voucher()");
    expect(sql).toMatch(
      /CASE\s+WHEN\s+claim\."costBearingCompanySpecified"\s+THEN\s+claim\."costBearingCompanyEntityId"\s+ELSE\s+claim\."companyEntityId"\s+END/u
    );

    // P0-10: post-approval first-time freeze from NULL while preserving immutability once frozen
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.jg_spot_freeze_original_debtor()");
    expect(sql).toContain("spot_original_debtor_immutable");
    expect(sql).toContain('OLD."originalDebtorCompanyId" IS NULL');
    expect(sql).toContain("OLD.status = 'approved_pending_payment'");
    expect(sql).toContain('OLD."paidAmountCents" = 0');
  });
});
