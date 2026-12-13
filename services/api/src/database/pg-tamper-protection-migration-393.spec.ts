import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = process.cwd();
const REPO_ROOT = resolve(ROOT, "../..");
const MIGRATIONS_DIR = join(ROOT, "prisma/migrations");
const MIGRATION_393_NAME = "20261213170000_pg_tamper_guards_and_immutable_logs";
const MIGRATION_393_PATH = join(MIGRATIONS_DIR, MIGRATION_393_NAME, "migration.sql");
const MANIFEST_PATH = join(ROOT, "prisma/database-dynamic-gate-manifest.json");
const STAGED_TAIL_PATH = join(ROOT, "prisma/local-staged-tail-qualification.cjs");
const GATE_353_PATH = join(ROOT, "prisma/dynamic-gate-353.cjs");
const RUNTIME_ROLE_SCRIPT_PATH = join(
  REPO_ROOT,
  "scripts/ops/configure-operating-ledger-runtime-role.sh"
);

function extractFunctionBody(sql: string, fnSignaturePrefix: string): string {
  const start = sql.indexOf(fnSignaturePrefix);
  expect(start).toBeGreaterThanOrEqual(0);
  const bodyStart = sql.indexOf("$$", start);
  expect(bodyStart).toBeGreaterThan(start);
  const bodyEnd = sql.indexOf("$$;", bodyStart + 2);
  expect(bodyEnd).toBeGreaterThan(bodyStart);
  return sql.slice(start, bodyEnd + 3);
}

describe("Migration #393 PostgreSQL tamper guards & immutable AuditLog/ApprovalActionLog", () => {
  const sql = readFileSync(MIGRATION_393_PATH, "utf8");
  const sqlWithoutComments = sql.replace(/^\s*--.*$/gm, "");

  it("wraps all DDL/DML changes inside a single idempotent transaction with pg_catalog search_path", () => {
    expect(sqlWithoutComments).toMatch(/^\s*BEGIN;/m);
    expect(sqlWithoutComments).toMatch(/^\s*COMMIT;\s*$/m);
    expect(sqlWithoutComments).not.toMatch(/CONCURRENTLY/i);
    expect(sqlWithoutComments).not.toMatch(/\bDROP\s+FUNCTION\b/i);

    const createFnCount = (
      sqlWithoutComments.match(/\bCREATE\s+OR\s+REPLACE\s+FUNCTION\b/gi) ?? []
    ).length;
    const lockedSearchPathCount = (
      sqlWithoutComments.match(/\bSET\s+search_path\s*=\s*pg_catalog,\s*public,\s*pg_temp\b/gi) ?? []
    ).length;
    expect(createFnCount).toBe(16);
    expect(lockedSearchPathCount).toBe(createFnCount);
  });

  it("closes GUC bypasses on POL-11A, POL-13D, POL-279, and POL-280 triggers and keeps FundExecutionEntrySnapshot 100% immutable", () => {
    const entrySnapshotFn = extractFunctionBody(
      sql,
      'CREATE OR REPLACE FUNCTION public.guard_pol115_entry_snapshot_immutable()'
    );
    expect(entrySnapshotFn).toContain("RAISE EXCEPTION 'domain_entry_snapshot_immutable'");
    expect(entrySnapshotFn).not.toContain("jg_pristine_draft_delete");

    const clearingFn = extractFunctionBody(
      sql,
      'CREATE OR REPLACE FUNCTION public."prevent_clearing_immutable_row_change"()'
    );
    expect(clearingFn).toContain("'ClearingEventVersion', 'ClearingCommandReceipt'");
    expect(clearingFn).toContain("OLD.\"action\" = 'clearing.event.prepare'");
    expect(clearingFn).toContain('FROM public."ClearingEvent" e');
    expect(clearingFn).toContain('e."workflowStatus" = \'draft\'');
    expect(clearingFn).toContain('al."action" = \'clearing.draft.delete\'');

    const fundExecFn = extractFunctionBody(
      sql,
      "CREATE OR REPLACE FUNCTION public.reject_fund_execution_controlled_mutation()"
    );
    expect(fundExecFn).toContain("'FundExecution'");
    expect(fundExecFn).toContain("'BankTransactionClaim'");
    expect(fundExecFn).toContain("'FundExecutionCase'");
    expect(fundExecFn).toContain("'FundExecutionCaseAxisSelection'");
    expect(fundExecFn).toContain("'FundExecutionCommandReceipt'");
    expect(fundExecFn).not.toContain("FundExecutionEntrySnapshot'\n");
    expect(fundExecFn).toContain('FROM public."FundExecutionEntrySnapshot" snap');
    expect(fundExecFn).toContain("OLD.\"auditAction\" IN ('create_case', 'update_case')");
    expect(fundExecFn).toContain("OLD.\"action\" IN ('create_case', 'update_case')");
    expect(fundExecFn).toContain('OLD."returnedAt" IS NULL');
    expect(fundExecFn).toContain('OLD."confirmedAt" IS NULL');
    expect(fundExecFn).toContain('al."action" = \'fund_execution.draft.delete\'');

    const pol279ReceiptFn = extractFunctionBody(
      sql,
      'CREATE OR REPLACE FUNCTION public."pol279_command_receipt_immutable"()'
    );
    expect(pol279ReceiptFn).toContain("OLD.\"action\" IN ('create_draft', 'update_draft')");
    expect(pol279ReceiptFn).toContain('FROM public."ProjectNecessaryExpenseReserveEntry" e');
    expect(pol279ReceiptFn).toContain('e."returnedAt" IS NULL');
    expect(pol279ReceiptFn).toContain('al."action" = \'necessary_expense_reserve.draft.delete\'');

    const pol280ReceiptFn = extractFunctionBody(
      sql,
      'CREATE OR REPLACE FUNCTION public."pol280_command_receipt_immutable"()'
    );
    expect(pol280ReceiptFn).toContain("OLD.\"action\" IN ('create_draft', 'update_draft')");
    expect(pol280ReceiptFn).toContain('FROM public."ProjectFundDisputeEntry" e');
    expect(pol280ReceiptFn).toContain('e."returnedAt" IS NULL');
    expect(pol280ReceiptFn).toContain('al."action" = \'project_fund_dispute.draft.delete\'');

    const deleteFundDraftFn = extractFunctionBody(
      sql,
      "CREATE OR REPLACE FUNCTION public.jg_delete_unsubmitted_fund_execution_draft("
    );
    // Regression guard: #358 referenced non-existent "ExecutionAllocationAxisEffect"."fundExecutionCaseId"
    // and deleted FundExecutionCase before BankTransactionClaim.
    expect(deleteFundDraftFn).toContain('JOIN public."ExecutionAllocationLine" line');
    const claimDeleteIdx = deleteFundDraftFn.indexOf(
      'DELETE FROM public."BankTransactionClaim"'
    );
    const caseDeleteIdx = deleteFundDraftFn.indexOf(
      'DELETE FROM public."FundExecutionCase"'
    );
    const executionDeleteIdx = deleteFundDraftFn.indexOf(
      'DELETE FROM public."FundExecution"'
    );
    expect(claimDeleteIdx).toBeGreaterThan(-1);
    expect(caseDeleteIdx).toBeGreaterThan(claimDeleteIdx);
    expect(executionDeleteIdx).toBeGreaterThan(caseDeleteIdx);
    expect(sql).toContain(
      "GRANT EXECUTE ON FUNCTION public.jg_delete_unsubmitted_fund_execution_draft(TEXT, TEXT, INTEGER) TO jiangkong_runtime;"
    );
  });

  it("enforces global AuditLog & ApprovalActionLog immutability with zz_ trigger precedence and controlled workflows", () => {
    expect(sql).toContain(
      'REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public."AuditLog", public."ApprovalActionLog" FROM PUBLIC;'
    );

    // Trigger names start with zz_ so existing A.../P... triggers run first and preserve legacy error codes.
    expect(sql).toContain('CREATE TRIGGER "zz_AuditLog_global_immutable"');
    expect(sql).toContain('CREATE TRIGGER "zz_AuditLog_global_immutable_truncate"');
    expect(sql).toContain('CREATE TRIGGER "zz_ApprovalActionLog_global_immutable"');
    expect(sql).toContain('CREATE TRIGGER "zz_ApprovalActionLog_global_immutable_truncate"');
    expect(sql).toContain('CREATE CONSTRAINT TRIGGER "zz_ApprovalActionLog_clear_signature_state_guard"');
    expect(sql).toContain("DEFERRABLE INITIALLY DEFERRED");

    const auditFn = extractFunctionBody(
      sql,
      "CREATE OR REPLACE FUNCTION public.zz_audit_log_global_immutable()"
    );
    expect(auditFn).toContain("RAISE EXCEPTION 'audit_log_truncate_forbidden'");
    expect(auditFn).toContain("RAISE EXCEPTION 'audit_log_immutable_update'");
    expect(auditFn).toContain("RAISE EXCEPTION 'audit_log_immutable_delete'");
    expect(auditFn).toContain('public."ContractPristineDraftDeletionReceipt"');
    expect(auditFn).toContain('public."ContractEndedApplicationPurgeReceipt"');
    for (const businessType of [
      "contract",
      "contract_version",
      "contract_bill",
      "contract_bill_import",
      "contract_negotiation_round",
      "contract_offline_revision",
      "contract_generated_document",
      "contract_document_difference",
      "contract_tax_fact_revision"
    ]) {
      expect(auditFn).toContain(`'${businessType}'`);
    }
    expect(auditFn).toContain("OLD.\"action\" = 'contract.authorization.update'");

    const approvalFn = extractFunctionBody(
      sql,
      "CREATE OR REPLACE FUNCTION public.zz_approval_action_log_global_immutable()"
    );
    expect(approvalFn).toContain("RAISE EXCEPTION 'approval_action_log_truncate_forbidden'");
    expect(approvalFn).toContain("RAISE EXCEPTION 'approval_action_log_immutable_update'");
    expect(approvalFn).toContain("RAISE EXCEPTION 'approval_action_log_immutable_delete'");
    expect(approvalFn).toContain('NEW."signatureFileIdSnapshot" IS NULL');
    expect(approvalFn).toContain('NEW."signatureSha256Snapshot" IS NULL');
    expect(approvalFn).toContain('NEW."signatureVersionIdSnapshot" IS NULL');
    expect(approvalFn).toContain("ai.\"businessType\" IN ('contract_version', 'general_procurement')");
    expect(approvalFn).toContain('public."ContractEndedApplicationPurgeReceipt"');

    const clearGuardFn = extractFunctionBody(
      sql,
      "CREATE OR REPLACE FUNCTION public.zz_approval_action_log_clear_signature_state_guard()"
    );
    expect(clearGuardFn).toContain("ai.\"status\" IN ('rejected', 'returned', 'withdrawn')");
    expect(clearGuardFn).toContain(
      "terminal_log.\"action\" IN ('reject', 'return_to_applicant', 'return', 'withdraw')"
    );
    expect(clearGuardFn).toContain("RAISE EXCEPTION 'approval_action_log_signature_clear_state_invalid'");
  });

  it("revokes TRUNCATE (leaving row-level UPDATE/DELETE to Migration #393 triggers) on AuditLog & ApprovalActionLog in configure-operating-ledger-runtime-role.sh", () => {
    const script = readFileSync(RUNTIME_ROLE_SCRIPT_PATH, "utf8");
    expect(script).toContain(
      "relname IN ('OperatingFact', 'OperatingImpactEntry', 'AuditLog', 'ApprovalActionLog')"
    );
    expect(script).toContain(
      "EXECUTE format('REVOKE TRUNCATE ON TABLE public.\"AuditLog\", public.\"ApprovalActionLog\" FROM %I', runtime_role);"
    );
    expect(script).not.toContain(
      "EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.\"AuditLog\", public.\"ApprovalActionLog\" FROM %I', runtime_role);"
    );
  });

  it("syncs database-dynamic-gate-manifest.json, dynamic-gate-353.cjs, and CANDIDATE393", () => {
    const migrationNames = readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    expect(migrationNames.indexOf(MIGRATION_393_NAME)).toBe(392);

    const ledger393 = migrationNames.slice(0, 393).map((name) => ({
      name,
      sha256: createHash("sha256")
        .update(readFileSync(join(MIGRATIONS_DIR, name, "migration.sql")))
        .digest("hex"),
      finished: true,
      rolledBack: false
    }));
    const expectedCandidate393 = createHash("sha256")
      .update(JSON.stringify(ledger393))
      .digest("hex");
    const stagedTailSource = readFileSync(STAGED_TAIL_PATH, "utf8");
    const match = /\bCANDIDATE393='([a-f0-9]{64})'/u.exec(stagedTailSource);
    expect(match?.[1]).toBe(expectedCandidate393);

    const actualChecksum = createHash("sha256").update(sql).digest("hex");
    const gate353Source = readFileSync(GATE_353_PATH, "utf8");
    expect(gate353Source).toContain("matchesBaseline393");
    expect(gate353Source).toContain(actualChecksum);

    const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8")) as {
      migrationBaseline: {
        expectedDirectoryCount: number;
        terminalMigration: string;
        terminalMigrationChecksum: string;
      };
    };
    expect(manifest.migrationBaseline.expectedDirectoryCount).toBeGreaterThanOrEqual(393);
    if (manifest.migrationBaseline.expectedDirectoryCount === 393) {
      expect(manifest.migrationBaseline.terminalMigration).toBe(MIGRATION_393_NAME);
      expect(manifest.migrationBaseline.terminalMigrationChecksum).toBe(actualChecksum);
    }
  });
});
