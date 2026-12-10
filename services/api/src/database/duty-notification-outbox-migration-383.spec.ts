import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const REPO_ROOT = resolve(__dirname, "../../../..");
const MIGRATIONS_DIR = join(REPO_ROOT, "services/api/prisma/migrations");
const MIGRATION_383_NAME = "20261210080000_duty_notification_outbox_and_job_notify";
const MIGRATION_383_PATH = join(MIGRATIONS_DIR, MIGRATION_383_NAME, "migration.sql");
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

describe("Migration #383 SQL contract (DutyNotificationOutbox & LISTEN/NOTIFY wakeup)", () => {
  it("exists, runs transactionally without CONCURRENTLY, and stays double-apply idempotent", () => {
    expect(existsSync(MIGRATION_383_PATH)).toBe(true);
    const sql = readFileSync(MIGRATION_383_PATH, "utf8");
    const executableSql = stripSqlComments(sql);

    expect(executableSql).not.toMatch(/\bCONCURRENTLY\b/iu);
    expect(executableSql).toMatch(/\bBEGIN;/u);
    expect(executableSql).toMatch(/\bCOMMIT;/u);
    expect(executableSql).toContain('CREATE TABLE IF NOT EXISTS public."DutyNotificationOutbox"');
    expect(executableSql).toContain('CREATE UNIQUE INDEX IF NOT EXISTS "DutyNotificationOutbox_dedupeKey_key"');
    expect(executableSql).toContain('CREATE INDEX IF NOT EXISTS "DutyNotificationOutbox_pending_due_idx"');
    expect(executableSql).toContain('WHERE "status" = \'pending\'');
    expect(executableSql).toContain('CREATE INDEX IF NOT EXISTS "DutyNotificationOutbox_processing_lockedAt_idx"');
    expect(executableSql).toContain('WHERE "status" = \'processing\'');
    // Unconstrained ON CONFLICT DO NOTHING prevents both PK ("id") and unique ("dedupeKey") 23505 commit aborts
    expect(executableSql).toContain("ON CONFLICT DO NOTHING");
    expect(executableSql).not.toMatch(/ON\s+CONFLICT\s*\(/iu);
  });

  it("guards triggers and backfill against commit-crashing pg_notify overflow and malformed JSON metadata", () => {
    const executableSql = stripSqlComments(readFileSync(MIGRATION_383_PATH, "utf8"));

    expect(executableSql).toContain("NULLIF(NEW.\"businessType\", '') IS NULL");
    expect(executableSql).toContain("pg_catalog.jsonb_typeof(NEW.\"metadata\"->'kind') <> 'string'");
    expect(executableSql).toContain("pg_catalog.jsonb_typeof(NEW.\"metadata\"->'event') <> 'string'");
    expect(executableSql).toContain("pg_catalog.jsonb_typeof(NEW.\"metadata\"->'intentId') = 'string'");
    expect(executableSql).toContain("pg_catalog.left(COALESCE(NEW.\"businessType\", ''), 200)");
    expect(executableSql).toContain("pg_catalog.left(COALESCE(v_kind, ''), 200)");
    expect(executableSql).toContain("pg_catalog.left(COALESCE(TG_TABLE_NAME || ':' || NEW.\"id\", ''), 200)");
    // Every pg_notify call must truncate its payload well under PG's 8000-byte limit
    const notifyCalls = executableSql.match(/pg_catalog\.pg_notify\([^;]+\);/gu) ?? [];
    expect(notifyCalls.length).toBe(3);
    for (const call of notifyCalls) {
      expect(call).toContain("pg_catalog.left(");
    }
  });

  it("installs partial active-job indexes and transactional pg_notify triggers for contract document jobs", () => {
    const executableSql = stripSqlComments(readFileSync(MIGRATION_383_PATH, "utf8"));

    expect(executableSql).toContain('CREATE INDEX IF NOT EXISTS "ContractLayoutPreviewJob_active_status_idx"');
    expect(executableSql).toContain('CREATE INDEX IF NOT EXISTS "ContractGeneratedDocument_active_status_idx"');
    expect(executableSql).toContain('CREATE INDEX IF NOT EXISTS "ContractOfflineRevision_active_status_idx"');
    expect(executableSql).toContain('CREATE INDEX IF NOT EXISTS "ContractDocumentComparison_processing_startedAt_idx"');

    expect(executableSql).toMatch(/pg_catalog\.pg_notify\(\s*'jg_contract_document_jobs'/u);
    expect(executableSql).toMatch(/pg_catalog\.pg_notify\(\s*'jg_duty_notification_outbox'/u);
    expect(executableSql).toContain('CREATE TRIGGER "jg_duty_outbox_audit_log_sync"');
    expect(executableSql).toContain('CREATE TRIGGER "jg_duty_outbox_action_log_sync"');
    expect(executableSql).toContain('CREATE TRIGGER "jg_notify_contract_layout_preview_job"');
    expect(executableSql).toContain('CREATE TRIGGER "jg_notify_contract_generated_document_job"');
    expect(executableSql).toContain('CREATE TRIGGER "jg_notify_contract_offline_revision_job"');
  });

  it("enforces least-privilege grants, revokes function execute from PUBLIC, and never mutates red-line SQL objects", () => {
    const executableSql = stripSqlComments(readFileSync(MIGRATION_383_PATH, "utf8"));

    expect(executableSql).toContain('REVOKE ALL ON FUNCTION public."jg_sync_duty_outbox_from_audit_log_v1"() FROM PUBLIC');
    expect(executableSql).toContain('REVOKE ALL ON FUNCTION public."jg_sync_duty_outbox_from_action_log_v1"() FROM PUBLIC');
    expect(executableSql).toContain('REVOKE ALL ON FUNCTION public."jg_notify_contract_document_job_v1"() FROM PUBLIC');
    expect(executableSql).toContain('GRANT SELECT, INSERT, UPDATE ON TABLE public."DutyNotificationOutbox" TO jiangkong_runtime');
    expect(executableSql).toContain('GRANT SELECT ON TABLE public."DutyNotificationOutbox" TO jiangkong_backup_reader');

    expect(executableSql).not.toMatch(/GRANT\b[\s\S]*?\bTO\s+PUBLIC\b/iu);
    expect(executableSql).not.toMatch(/\bWITH\s+GRANT\s+OPTION\b/iu);

    // Must never alter file-binding trigger functions or 20261119003600 fund-balance notice lock objects
    expect(executableSql).not.toContain("jg_enforce_exclusive_file_business_binding");
    expect(executableSql).not.toContain("jg_file_business_binding_columns");
    expect(executableSql).not.toContain("jg_lock_fund_balance_notice_v1");
    expect(executableSql).not.toContain("jg_guard_fund_balance_notice_dispatch_v1");
  });

  it("keeps schema.prisma synchronized with DutyNotificationOutbox", () => {
    const schema = readFileSync(SCHEMA_PATH, "utf8");
    expect(schema).toContain("model DutyNotificationOutbox {");
    expect(schema).toContain("dedupeKey      String    @unique");
    expect(schema).toContain("DutyNotificationOutbox_status_nextAttemptAt_id_idx");
    expect(schema).toContain("DutyNotificationOutbox_kind_status_nextAttemptAt_idx");
  });

  it("keeps CANDIDATE383 in local-staged-tail-qualification.cjs synchronized with the 383-migration ledger hash", () => {
    const migrationNames = readdirSync(MIGRATIONS_DIR)
      .filter((name) => existsSync(join(MIGRATIONS_DIR, name, "migration.sql")))
      .sort();
    const index383 = migrationNames.indexOf(MIGRATION_383_NAME);
    expect(index383).toBe(382);

    const ledger383 = migrationNames.slice(0, 383).map((name) => ({
      name,
      sha256: createHash("sha256")
        .update(readFileSync(join(MIGRATIONS_DIR, name, "migration.sql")))
        .digest("hex"),
      finished: true,
      rolledBack: false
    }));
    const expectedCandidate383 = createHash("sha256")
      .update(JSON.stringify(ledger383))
      .digest("hex");

    const stagedTailSource = readFileSync(STAGED_TAIL_PATH, "utf8");
    const match = /\bCANDIDATE383='([a-f0-9]{64})'/u.exec(stagedTailSource);
    expect(match?.[1]).toBe(expectedCandidate383);
  });
});
