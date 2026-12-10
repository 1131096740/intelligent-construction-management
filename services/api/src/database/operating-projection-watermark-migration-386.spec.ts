import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const REPO_ROOT = resolve(__dirname, "../../../..");
const MIGRATIONS_DIR = join(REPO_ROOT, "services/api/prisma/migrations");
const MIGRATION_386_NAME = "20261210170000_operating_projection_watermark_and_storage_tuning";
const MIGRATION_386_PATH = join(MIGRATIONS_DIR, MIGRATION_386_NAME, "migration.sql");
const SCHEMA_PATH = join(REPO_ROOT, "services/api/prisma/schema.prisma");
const STAGED_TAIL_PATH = join(
  REPO_ROOT,
  "services/api/prisma/local-staged-tail-qualification.cjs"
);

function stripSqlComments(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//gu, "")
    .replace(/--[^\n]*/gu, "");
}

describe("Migration #386 SQL contract (ProjectLedgerWatermark, ProjectOperatingProjectionSnapshot & storage tuning)", () => {
  it("exists, runs transactionally without CONCURRENTLY, and stays double-apply idempotent", () => {
    expect(existsSync(MIGRATION_386_PATH)).toBe(true);
    const sql = readFileSync(MIGRATION_386_PATH, "utf8");
    const executableSql = stripSqlComments(sql);

    expect(executableSql).not.toMatch(/\bCONCURRENTLY\b/iu);
    expect(executableSql).toMatch(/\bBEGIN;/u);
    expect(executableSql).toMatch(/\bCOMMIT;/u);
    expect(executableSql).toContain('CREATE TABLE IF NOT EXISTS public."ProjectLedgerWatermark"');
    expect(executableSql).toContain('CREATE TABLE IF NOT EXISTS public."ProjectOperatingProjectionSnapshot"');
    expect(executableSql).toContain('CREATE INDEX IF NOT EXISTS "ProjectOperatingProjectionSnapshot_businessDate_updatedAt_idx"');
    expect(executableSql).toContain("ON CONFLICT DO NOTHING");
    expect(executableSql).toContain('ON CONFLICT ("projectId") DO UPDATE');
  });

  it("compares TIMESTAMP(3) boundary columns strictly in UTC and refreshes expired nextBoundaryAt", () => {
    const executableSql = stripSqlComments(readFileSync(MIGRATION_386_PATH, "utf8"));

    expect(executableSql).toContain("AT TIME ZONE 'UTC'");
    expect(executableSql).toContain('public."jg_plwm_recompute_next_boundary_utc_v1"');
    // Must NEVER compare Prisma UTC TIMESTAMP(3) columns against raw TIMESTAMPTZ CURRENT_TIMESTAMP
    expect(executableSql).not.toMatch(/"occurredAt"\s*>\s*CURRENT_TIMESTAMP/u);
    expect(executableSql).not.toMatch(/"effectiveFrom"\s*>\s*CURRENT_TIMESTAMP/u);
    expect(executableSql).not.toMatch(/"endedAt"\s*>\s*CURRENT_TIMESTAMP/u);
    expect(executableSql).not.toMatch(/"paidAt"\s*>\s*CURRENT_TIMESTAMP/u);
  });

  it("installs statement-level watermark triggers on all unsealed OperatingProjection sources and NEVER attaches triggers to sealed tables", () => {
    const executableSql = stripSqlComments(readFileSync(MIGRATION_386_PATH, "utf8"));

    expect(executableSql).toContain('CREATE TRIGGER "jg_plwm_operating_fact_ins"');
    expect(executableSql).toContain('CREATE TRIGGER "jg_plwm_affiliate_assignment_ins"');
    expect(executableSql).toContain('CREATE TRIGGER "jg_plwm_operational_payment_ins"');
    expect(executableSql).toContain('CREATE TRIGGER "jg_plwm_payment_refund_ins"');
    expect(executableSql).toContain("('ClearingEvent', 'clearing_ev')");
    expect(executableSql).toContain("('RegisteredPaymentVoucher', 'payment_voucher')");
    expect(executableSql).toContain("('RegisteredPaymentFunding', 'payment_funding')");
    expect(executableSql).toContain('CREATE TRIGGER "jg_plwm_company_entity_version"');
    expect(executableSql).toContain('CREATE TRIGGER "jg_plwm_registered_fund_account"');
    expect(executableSql).toContain('CREATE TRIGGER "jg_plwm_payment_exec_ins"');
    expect(executableSql).toContain("FOR EACH STATEMENT");
    expect(executableSql).toContain('ORDER BY r."projectId"');

    // NEVER attach triggers to sealed contract/project/file tables verified by jg_require_contract_direct_upward_source_v2()
    for (const sealedTable of [
      "Project",
      "Contract",
      "ContractVersion",
      "PaymentTermsVersion",
      "ContractArchiveFile",
      "ContractArchiveEvidenceFile",
      "ContractDraftAttachment",
      "FileObject"
    ]) {
      const triggerPattern = new RegExp(`CREATE\\s+TRIGGER[\\s\\S]{0,200}ON\\s+public\\."${sealedTable}"`, "iu");
      expect(executableSql).not.toMatch(triggerPattern);
    }

    // NEVER attach triggers or ALTER TABLE to the 7 jg_pol275_owner-owned ClearingReconciliation* tables
    // (preserves POL-275 owner isolation and allows non-superuser `jiangkong` migration deployment)
    for (const pol275Table of [
      "ClearingReconciliationItem",
      "ClearingReconciliationRevision",
      "ClearingReconciliationCoverage",
      "ClearingReconciliationResolution",
      "ClearingReconciliationDefinitionReversal",
      "ClearingReconciliationResolutionLine",
      "ClearingReconciliationDecisionSeal"
    ]) {
      expect(executableSql).not.toContain(pol275Table);
    }
  });

  it("applies non-blocking fillfactor and autovacuum tuning to high-churn wide tables", () => {
    const executableSql = stripSqlComments(readFileSync(MIGRATION_386_PATH, "utf8"));

    expect(executableSql).toContain('ALTER TABLE public."ContractVersion" SET (');
    expect(executableSql).toContain('ALTER TABLE public."ApprovalInstance" SET (');
    expect(executableSql).toContain('ALTER TABLE public."PaymentRequest" SET (');
    expect(executableSql).toContain("fillfactor = 80");
    expect(executableSql).toContain("autovacuum_vacuum_scale_factor = 0.05");
  });

  it("enforces least-privilege grants, revokes function execute from PUBLIC, and never mutates red-line SQL objects", () => {
    const executableSql = stripSqlComments(readFileSync(MIGRATION_386_PATH, "utf8"));

    expect(executableSql).toContain('GRANT SELECT, INSERT, UPDATE ON TABLE public."ProjectLedgerWatermark" TO jiangkong_runtime');
    expect(executableSql).toContain('GRANT SELECT, INSERT, UPDATE ON TABLE public."ProjectOperatingProjectionSnapshot" TO jiangkong_runtime');
    expect(executableSql).toContain('GRANT SELECT ON TABLE public."ProjectLedgerWatermark" TO jiangkong_backup_reader');
    expect(executableSql).toContain('GRANT SELECT ON TABLE public."ProjectOperatingProjectionSnapshot" TO jiangkong_backup_reader');
    expect(executableSql).toContain('REVOKE ALL ON FUNCTION public."jg_plwm_recompute_next_boundary_utc_v1"(TEXT) FROM PUBLIC');
    expect(executableSql).toContain('REVOKE ALL ON FUNCTION public."jg_plwm_touch_direct_ins_v1"() FROM PUBLIC');
    expect(executableSql).toContain('REVOKE ALL ON FUNCTION public."jg_plwm_touch_fact_ins_v1"() FROM PUBLIC');
    expect(executableSql).toContain('REVOKE ALL ON FUNCTION public."jg_plwm_touch_op_pay_ins_v1"() FROM PUBLIC');
    expect(executableSql).toContain('REVOKE ALL ON FUNCTION public."jg_plwm_touch_payment_refund_ins_v1"() FROM PUBLIC');
    expect(executableSql).toContain('REVOKE ALL ON FUNCTION public."jg_plwm_touch_payment_exec_child_ins_v1"() FROM PUBLIC');
    expect(executableSql).toContain('REVOKE ALL ON FUNCTION public."jg_plwm_touch_global_v1"() FROM PUBLIC');

    expect(executableSql).not.toMatch(/GRANT\b[\s\S]*?\bTO\s+PUBLIC\b/iu);
    expect(executableSql).not.toMatch(/\bWITH\s+GRANT\s+OPTION\b/iu);

    // Must never alter file-binding trigger functions or 20261119003600 fund-balance notice lock objects
    expect(executableSql).not.toContain("jg_enforce_exclusive_file_business_binding");
    expect(executableSql).not.toContain("jg_file_business_binding_columns");
    expect(executableSql).not.toContain("jg_lock_fund_balance_notice_v1");
    expect(executableSql).not.toContain("jg_guard_fund_balance_notice_dispatch_v1");
  });

  it("keeps schema.prisma synchronized with ProjectLedgerWatermark and ProjectOperatingProjectionSnapshot", () => {
    const schema = readFileSync(SCHEMA_PATH, "utf8");
    expect(schema).toContain("model ProjectLedgerWatermark {");
    expect(schema).toContain("model ProjectOperatingProjectionSnapshot {");
    expect(schema).toContain("ProjectOperatingProjectionSnapshot_businessDate_updatedAt_idx");
  });

  it("keeps CANDIDATE386 in local-staged-tail-qualification.cjs synchronized with the 386-migration ledger hash", () => {
    const migrationNames = readdirSync(MIGRATIONS_DIR)
      .filter((name) => existsSync(join(MIGRATIONS_DIR, name, "migration.sql")))
      .sort();
    const index386 = migrationNames.indexOf(MIGRATION_386_NAME);
    expect(index386).toBe(385);

    const ledger386 = migrationNames.slice(0, 386).map((name) => ({
      name,
      sha256: createHash("sha256")
        .update(readFileSync(join(MIGRATIONS_DIR, name, "migration.sql")))
        .digest("hex"),
      finished: true,
      rolledBack: false
    }));
    const expectedCandidate386 = createHash("sha256")
      .update(JSON.stringify(ledger386))
      .digest("hex");

    const stagedTailSource = readFileSync(STAGED_TAIL_PATH, "utf8");
    const match = /\bCANDIDATE386='([a-f0-9]{64})'/u.exec(stagedTailSource);
    expect(match?.[1]).toBe(expectedCandidate386);
  });
});
