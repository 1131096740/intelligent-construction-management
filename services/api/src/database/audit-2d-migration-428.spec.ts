import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

const API_ROOT = resolve(__dirname, "../..");
const REPO_ROOT = resolve(API_ROOT, "../..");
const MIGRATIONS_ROOT = join(API_ROOT, "prisma", "migrations");
const MIGRATION_427 = "20261230130000_audit_1b3_expense_reversal_debtor_and_spot_freeze";
const MIGRATION_428 = "20261230160000_audit_2d_spot_opening_paid_and_public_cash_refund_guards";
const MIGRATION_428_SQL_PATH = join(MIGRATIONS_ROOT, MIGRATION_428, "migration.sql");
const MANIFEST_PATH = join(API_ROOT, "prisma", "database-dynamic-gate-manifest.json");
const STAGED_TAIL_PATH = join(API_ROOT, "prisma", "local-staged-tail-qualification.cjs");
const GATE_353_PATH = join(API_ROOT, "prisma", "dynamic-gate-353.cjs");
const DYNAMIC_RUNNER_PATH = join(API_ROOT, "prisma", "run-database-dynamic-gate-local.cjs");
const POL21_PATH = join(REPO_ROOT, "scripts", "lib", "pol21-cross-domain-acceptance.mjs");

const EXPECTED_TERMINAL_CHECKSUM =
  "4b6a2e213008bd7a87a458bc41b2876951c7ee81ec30665d0c5dfcb9af25bd8e";
const EXPECTED_CANDIDATE428 =
  "0047a032540ee55dfdbc08dc5bc0d5829f7a59c09501adf08bc6bfa747554533";

function sha256Hex(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

function stripSqlComments(sql: string): string {
  return sql.replace(/\/\*[\s\S]*?\*\//gu, "").replace(/--[^\n]*/gu, "");
}

describe("Migration #428 (Audit 2D: P1-30 spot openingPaid + public_cash refunds + unassigned expense corrections) static contract", () => {
  const sql = readFileSync(MIGRATION_428_SQL_PATH, "utf8");
  const executableSql = stripSqlComments(sql);
  const requireFromHere = createRequire(__filename);

  it("synchronizes ledger, manifest, staged tail CANDIDATE428, dynamic-gate-353, runner, POL-21, and runtime-role contract", () => {
    const dirs = readdirSync(MIGRATIONS_ROOT, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && /^\d{14}_/u.test(entry.name))
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b, "en"));

    expect(dirs.indexOf(MIGRATION_427)).toBe(426);
    expect(dirs.indexOf(MIGRATION_428)).toBe(427);
    expect(dirs.length).toBeGreaterThanOrEqual(428);

    const ledger428 = dirs.slice(0, 428).map((name) => ({
      name,
      sha256: sha256Hex(readFileSync(join(MIGRATIONS_ROOT, name, "migration.sql"))),
      finished: true,
      rolledBack: false
    }));
    expect(ledger428[427]?.name).toBe(MIGRATION_428);
    expect(ledger428[427]?.sha256).toBe(EXPECTED_TERMINAL_CHECKSUM);
    expect(sha256Hex(JSON.stringify(ledger428))).toBe(EXPECTED_CANDIDATE428);

    const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8")) as {
      migrationBaseline: {
        expectedDirectoryCount: number;
        terminalMigration: string;
        terminalMigrationChecksum: string;
      };
    };
    expect(manifest.migrationBaseline.expectedDirectoryCount).toBeGreaterThanOrEqual(428);
    if (manifest.migrationBaseline.expectedDirectoryCount === 428) {
      expect(manifest.migrationBaseline.terminalMigration).toBe(MIGRATION_428);
      expect(manifest.migrationBaseline.terminalMigrationChecksum).toBe(EXPECTED_TERMINAL_CHECKSUM);
    }

    const stagedTail = readFileSync(STAGED_TAIL_PATH, "utf8");
    expect(stagedTail).toContain(`CANDIDATE428='${EXPECTED_CANDIDATE428}'`);
    expect(stagedTail).toContain("fullLedger.length===428&&fullHash===CANDIDATE428");

    const gate353 = requireFromHere(GATE_353_PATH) as {
      commandFor428?: unknown;
      unadmittedGroups428?: unknown;
      matchesBaseline428?: (baseline: unknown) => boolean;
    };
    expect(typeof gate353.commandFor428).toBe("function");
    expect(typeof gate353.unadmittedGroups428).toBe("function");
    expect(typeof gate353.matchesBaseline428).toBe("function");
    if (manifest.migrationBaseline.expectedDirectoryCount === 428) {
      expect(gate353.matchesBaseline428?.(manifest.migrationBaseline)).toBe(true);
    }

    const runner = readFileSync(DYNAMIC_RUNNER_PATH, "utf8");
    expect(runner).toContain("matchesBaseline428");

    const pol21 = readFileSync(POL21_PATH, "utf8");
    expect(pol21).toContain("migrationCount === 428");
    expect(pol21).toContain("gate353.matchesBaseline428");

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

  it("satisfies transaction safety, least-privilege trigger ACLs, and P1-30 / public_cash refund / correction invariants", () => {
    expect(executableSql).toMatch(/^\s*BEGIN;/mu);
    expect(executableSql).toMatch(/\bCOMMIT;\s*$/u);
    expect(executableSql).not.toMatch(/\bCONCURRENTLY\b/iu);
    expect(executableSql).not.toMatch(/GRANT\b[\s\S]*?\bTO\s+PUBLIC\b/iu);
    expect(executableSql).not.toMatch(
      /GRANT\s+EXECUTE\s+ON\s+FUNCTION[\s\S]*?TO\s+jiangkong_runtime/iu
    );

    // P1-30: spot public_cash fact & impact triggers accept included_in_opening + opening_paid_notice
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.jg_validate_spot_public_cash_fact_v1()");
    expect(sql).toContain("operational.\"openingTreatment\" IN ('not_included', 'included_in_opening')");
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.jg_validate_spot_public_cash_impact_v1()");
    expect(sql).toContain("opening_paid_notice");
    expect(sql).toContain("evidence_gap_notice");

    // Public cash refunds & temporary advance executions/refunds
    expect(sql).toContain(
      "CREATE OR REPLACE FUNCTION public.jg_validate_spot_refund_public_cash_fact_v1()"
    );
    expect(sql).toContain(
      "CREATE OR REPLACE FUNCTION public.jg_validate_spot_refund_public_cash_impact_v1()"
    );
    expect(sql).toContain(
      "CREATE OR REPLACE FUNCTION public.jg_validate_temp_advance_public_cash_fact_v1()"
    );
    expect(sql).toContain(
      "CREATE OR REPLACE FUNCTION public.jg_validate_temp_advance_public_cash_impact_v1()"
    );
    expect(sql).toContain("public_cash_funds_increase");
    expect(sql).toContain("OperatingFact_subject_kind_check");
    expect(sql).toContain("OperatingImpactEntry_impact_kind_check");

    // Unassigned-company sequential void_remaining & amount_correction support (including reopened short-close replay)
    expect(sql).toContain(":void_remaining:[2-9][0-9]*$");
    expect(sql).toContain("amount_correction");
    expect(sql).toContain("AUDIT_2D_UNASSIGNED_CORR_PREIMAGE");
    expect(sql).toContain("AUDIT_2D_FACT_CASH_PREIMAGE");
    expect(sql).toContain("AUDIT_2D_IMPACT_CASH_PREIMAGE");

    // Verifier blockers 1-3: abnormal termination withdrawn, ExpenseClaim reopened short-close, GeneralProcurement controlled reopen
    expect(sql).toContain("SpotProcurementAbnormalTermination_status_check");
    expect(sql).toContain("SpotProcurementAbnormalTermination_lifecycle_check");
    expect(sql).toContain("'requested', 'confirmed', 'rejected', 'withdrawn'");
    expect(sql).toContain("ExpenseClaim_voided_remaining_check");
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public."guard_general_procurement_archive"()');
    expect(sql).toContain('REVOKE ALL ON FUNCTION public."guard_general_procurement_archive"() FROM PUBLIC;');
    expect(sql).toContain("public.jg_registered_payment_fact_guard()");
    expect(sql).toContain("public.jg_registered_payment_cash_impact_guard()");
  });
});
