import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

const API_ROOT = resolve(__dirname, "../..");
const REPO_ROOT = resolve(API_ROOT, "../..");
const MIGRATIONS_ROOT = join(API_ROOT, "prisma", "migrations");
const MIGRATION_429 = "20261230180000_work_completion_fact_serial_trigger_alignment";
const MIGRATION_430 = "20261230183000_audit_3c_third_party_repayment_triggers";
const MIGRATION_430_SQL_PATH = join(MIGRATIONS_ROOT, MIGRATION_430, "migration.sql");
const MANIFEST_PATH = join(API_ROOT, "prisma", "database-dynamic-gate-manifest.json");
const STAGED_TAIL_PATH = join(API_ROOT, "prisma", "local-staged-tail-qualification.cjs");
const GATE_353_PATH = join(API_ROOT, "prisma", "dynamic-gate-353.cjs");
const DYNAMIC_RUNNER_PATH = join(API_ROOT, "prisma", "run-database-dynamic-gate-local.cjs");
const POL21_PATH = join(REPO_ROOT, "scripts", "lib", "pol21-cross-domain-acceptance.mjs");

const EXPECTED_TERMINAL_CHECKSUM =
  "0287aef4a5e790a1412caa1086ff3b967bc716eb0a965295556a3e1ca4c15b2c";
const EXPECTED_CANDIDATE430 =
  "bd83b0b05106b9cd4d7187ba84dd9cfbb36250eb46258d062a5fc6b31ee04cad";

function sha256Hex(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

function stripSqlComments(sql: string): string {
  return sql.replace(/\/\*[\s\S]*?\*\//gu, "").replace(/--[^\n]*/gu, "");
}

describe("Migration #430 (Audit 3C: third-party on-behalf repayment debt-limit & ownership triggers) static contract", () => {
  const sql = readFileSync(MIGRATION_430_SQL_PATH, "utf8");
  const executableSql = stripSqlComments(sql);
  const requireFromHere = createRequire(__filename);

  it("synchronizes ledger, manifest, staged tail CANDIDATE430, dynamic-gate-353, runner, POL-21, and runtime-role contract", () => {
    const dirs = readdirSync(MIGRATIONS_ROOT, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && /^\d{14}_/u.test(entry.name))
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b, "en"));

    expect(dirs.indexOf(MIGRATION_429)).toBe(428);
    expect(dirs.indexOf(MIGRATION_430)).toBe(429);
    expect(dirs.length).toBeGreaterThanOrEqual(430);

    const ledger430 = dirs.slice(0, 430).map((name) => ({
      name,
      sha256: sha256Hex(readFileSync(join(MIGRATIONS_ROOT, name, "migration.sql"))),
      finished: true,
      rolledBack: false
    }));
    expect(ledger430[429]?.name).toBe(MIGRATION_430);
    expect(ledger430[429]?.sha256).toBe(EXPECTED_TERMINAL_CHECKSUM);
    expect(sha256Hex(JSON.stringify(ledger430))).toBe(EXPECTED_CANDIDATE430);

    const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8")) as {
      migrationBaseline: {
        expectedDirectoryCount: number;
        terminalMigration: string;
        terminalMigrationChecksum: string;
      };
    };
    expect(manifest.migrationBaseline.expectedDirectoryCount).toBeGreaterThanOrEqual(430);
    if (manifest.migrationBaseline.expectedDirectoryCount === 430) {
      expect(manifest.migrationBaseline.terminalMigration).toBe(MIGRATION_430);
      expect(manifest.migrationBaseline.terminalMigrationChecksum).toBe(EXPECTED_TERMINAL_CHECKSUM);
    }

    const stagedTail = readFileSync(STAGED_TAIL_PATH, "utf8");
    expect(stagedTail).toContain(`CANDIDATE430='${EXPECTED_CANDIDATE430}'`);
    expect(stagedTail).toContain("fullLedger.length===430&&fullHash===CANDIDATE430");

    const gate353 = requireFromHere(GATE_353_PATH) as {
      commandFor430?: unknown;
      unadmittedGroups430?: unknown;
      matchesBaseline430?: (baseline: unknown) => boolean;
    };
    expect(typeof gate353.commandFor430).toBe("function");
    expect(typeof gate353.unadmittedGroups430).toBe("function");
    expect(typeof gate353.matchesBaseline430).toBe("function");
    if (manifest.migrationBaseline.expectedDirectoryCount === 430) {
      expect(gate353.matchesBaseline430?.(manifest.migrationBaseline)).toBe(true);
    }

    const runner = readFileSync(DYNAMIC_RUNNER_PATH, "utf8");
    expect(runner).toContain("matchesBaseline430");

    const pol21 = readFileSync(POL21_PATH, "utf8");
    expect(pol21).toContain("migrationCount === 430");
    expect(pol21).toContain("gate353.matchesBaseline430");

    const runtimeContract = requireFromHere(
      join(API_ROOT, "prisma/runtime-role-function-contract.cjs")
    ) as {
      auditRuntimeRoleFunctionCoverage: (repoRoot: string) => {
        ungranted: Array<{ name: string }>;
      };
    };
    const coverage = runtimeContract.auditRuntimeRoleFunctionCoverage(REPO_ROOT);
    expect(coverage.ungranted).toEqual([]);
  });

  it("satisfies transaction safety, pinned search_path, least-privilege ACLs, and third-party repayment trigger invariants", () => {
    expect(executableSql).toMatch(/^\s*BEGIN;/mu);
    expect(executableSql).toMatch(/\bCOMMIT;\s*$/u);
    expect(executableSql).not.toMatch(/\bCONCURRENTLY\b/iu);
    expect(executableSql).not.toMatch(/GRANT\b[\s\S]*?\bTO\s+PUBLIC\b/iu);
    expect(executableSql).not.toMatch(/\bGRANT\b[^\n;]*\bWITH\s+GRANT\s+OPTION\b/iu);
    // Ownership date helper runs strictly inside SECURITY DEFINER appendOperatingFactThroughService
    expect(executableSql).not.toMatch(
      /GRANT\s+EXECUTE\s+ON\s+FUNCTION\s+public\.jg_company_repayment_ownership_date[\s\S]*?TO\s+jiangkong_runtime/iu
    );

    // Both functions pin search_path and revoke PUBLIC
    expect(sql).toContain(
      'CREATE OR REPLACE FUNCTION public.company_transfer_debt_limit(t public."CompanyTransfer", cutoff TIMESTAMP DEFAULT NULL)'
    );
    expect(sql).toContain(
      "CREATE OR REPLACE FUNCTION public.jg_company_repayment_ownership_date(source_type TEXT, source_id TEXT, project_id TEXT)"
    );
    expect(sql).toContain("SET search_path = pg_catalog, public, pg_temp");
    expect(sql).toContain(
      'REVOKE ALL ON FUNCTION public.company_transfer_debt_limit(public."CompanyTransfer", timestamp without time zone) FROM PUBLIC;'
    );
    expect(sql).toContain(
      "REVOKE ALL ON FUNCTION public.jg_company_repayment_ownership_date(text, text, text) FROM PUBLIC;"
    );

    // Third-party repayment debt direction & anti-regression guards
    expect(sql).toContain("is_third_party_repayment :=");
    expect(sql).toContain('loan."repaymentDebtorCompanyId" <> loan."sourceCompanyId"');
    expect(sql).toContain('loan."repaymentDebtorCompanyId" <> debtor');
    expect(sql).toContain('WHEN "kind" = \'returned\' AND "returnedIncomingEventId" IS NOT NULL THEN -"amountCents"');
    expect(sql).toContain("inter.\"entryKind\" NOT IN ('proxy_payment', 'outbound_loan_offset')");
    expect(sql).toContain("is_third_party_original :=");
    expect(sql).toContain("MIGRATION_430_PUBLIC_EXECUTE_LEAK");
    expect(sql).toContain("MIGRATION_430_OWNERSHIP_NON_OWNER_ACL");
    expect(sql).toContain("RUNTIME_ROLE_NOT_RESTRICTED");
  });
});
