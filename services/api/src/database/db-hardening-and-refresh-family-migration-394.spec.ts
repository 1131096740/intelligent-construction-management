import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(__dirname, "../../../..");
const MIGRATION_394_NAME = "20261214010000_s2_a_db_hardening_and_refresh_family";
const MIGRATIONS_DIR = resolve(ROOT, "services/api/prisma/migrations");
const MIGRATION_394_PATH = resolve(MIGRATIONS_DIR, MIGRATION_394_NAME, "migration.sql");
const SCHEMA_PATH = resolve(ROOT, "services/api/prisma/schema.prisma");
const MANIFEST_PATH = resolve(ROOT, "services/api/prisma/database-dynamic-gate-manifest.json");

function stripSqlComments(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//gu, "")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n");
}

describe("Migration #394 S2-A DB hardening, RefreshToken familyId & ApprovalInstance invariants", () => {
  const rawSql = readFileSync(MIGRATION_394_PATH, "utf8");
  const executableSql = stripSqlComments(rawSql);
  const schema = readFileSync(SCHEMA_PATH, "utf8");

  it("declares RefreshToken.familyId and its composite indexes in Prisma schema", () => {
    const modelBlock = schema.match(/model RefreshToken \{[\s\S]*?\n\}/u)?.[0] ?? "";
    expect(modelBlock).toMatch(/familyId\s+String\s+@default\(uuid\(\)\)/u);
    expect(modelBlock).toContain('@@index([familyId], map: "RefreshToken_familyId_idx")');
    expect(modelBlock).toContain(
      '@@index([userId, familyId, revokedAt], map: "RefreshToken_userId_familyId_revokedAt_idx")'
    );
  });

  it("runs inside a single transaction without CONCURRENTLY and updates RefreshToken idempotently", () => {
    expect(executableSql).toMatch(/^\s*BEGIN;/u);
    expect(executableSql.trimEnd()).toMatch(/COMMIT;$/u);
    expect(executableSql).not.toMatch(/\bCONCURRENTLY\b/iu);
    expect(executableSql).toContain('ALTER TABLE public."RefreshToken" ADD COLUMN IF NOT EXISTS "familyId" TEXT;');
    expect(executableSql).toContain('UPDATE public."RefreshToken" SET "familyId" = "id" WHERE "familyId" IS NULL;');
    expect(executableSql).toContain(
      'ALTER TABLE public."RefreshToken" ALTER COLUMN "familyId" SET DEFAULT pg_catalog.gen_random_uuid()::text;'
    );
    expect(executableSql).toContain('ALTER TABLE public."RefreshToken" ALTER COLUMN "familyId" SET NOT NULL;');
    expect(executableSql).toContain(
      'CREATE INDEX IF NOT EXISTS "RefreshToken_familyId_idx"\n  ON public."RefreshToken"("familyId");'
    );
    expect(executableSql).toContain(
      'CREATE INDEX IF NOT EXISTS "RefreshToken_userId_familyId_revokedAt_idx"\n  ON public."RefreshToken"("userId", "familyId", "revokedAt");'
    );
  });

  it("hardens all 78 non-frozen SECURITY DEFINER functions without mutating frozen contracts", () => {
    const alterMatches = [
      ...executableSql.matchAll(
        /ALTER FUNCTION\s+([^\n]+)\n\s+SET search_path = pg_catalog, public, pg_temp;/gu
      )
    ];
    expect(alterMatches).toHaveLength(78);

    // Sample key routines across public, pg_temp (11), business/guards (21), and watermark (45)
    for (const signature of [
      "public.jg_delete_unsubmitted_operating_batch(text, text, text, integer)",
      "public.jg_delete_unsubmitted_expense_claim(text, text, timestamp without time zone)",
      "public.jg_delete_unsubmitted_general_procurement(text, text, integer)",
      "public.guard_payment_execution_payer_verification()",
      "public.issue_contract_bank_holder(text, text, text, text, text)",
      "public.issue_contract_bank_holder(text, text, text, text, text, text)",
      'public."authorizeOperatingLedgerWrite"(text, text)',
      'public."assertOperatingLedgerWriteContext"(text)',
      "public.assert_fund_movement_write_context()",
      "public.require_fund_movement_write_context()",
      "public.jg_registered_fund_verified_own_candidates(text)",
      'public."jg_sync_duty_outbox_from_action_log_v1"()',
      'public."jg_plwm_recompute_next_boundary_utc_v1"(text)',
      'public."jg_plwm_touch_global_v1"()'
    ]) {
      expect(executableSql).toContain(
        `ALTER FUNCTION ${signature}\n  SET search_path = pg_catalog, public, pg_temp;`
      );
    }

    // Frozen / stricter proconfig contracts must never be altered
    for (const frozenName of [
      "jg_create_fund_balance_correction_round",
      "jg_validate_fund_balance_correction_round",
      "jg_guard_fund_balance_notice_dispatch_v1",
      "jg_lock_fund_balance_notice_v1",
      "appendOperatingFactThroughService",
      "appendOperatingImpactThroughService",
      "jg_project_owner_settlement_voucher_bound",
      "jg_guard_project_owner_settlement_voucher",
      "jg_guard_signed_settlement_replacement_target",
      "serializeProjectParticipatingCompanyMutation"
    ]) {
      expect(executableSql).not.toContain(frozenName);
    }
  });

  it("adds production-safe ApprovalInstance status CHECK (NOT VALID) and active partial unique index", () => {
    expect(executableSql).toContain(
      'ALTER TABLE public."ApprovalInstance"\n  DROP CONSTRAINT IF EXISTS "ApprovalInstance_status_check";'
    );
    expect(executableSql).toContain('ADD CONSTRAINT "ApprovalInstance_status_check"');
    expect(executableSql).toContain(") NOT VALID;");
    for (const status of [
      "in_progress",
      "approval_pending",
      "approved",
      "rejected",
      "returned",
      "returned_to_applicant",
      "withdrawn",
      "terminated",
      "voided",
      "cancelled",
      "governance_transition_terminated",
      "pending",
      "abandoned",
      "invalidated"
    ]) {
      expect(executableSql).toContain(`'${status}'`);
    }
    expect(executableSql).toContain("APPROVAL_INSTANCE_DUPLICATE_IN_PROGRESS");
    expect(executableSql).toContain(
      'CREATE UNIQUE INDEX IF NOT EXISTS "ApprovalInstance_active_business_uidx"\n  ON public."ApprovalInstance" ("businessType", "businessId")\n  WHERE "status" = \'in_progress\';'
    );
  });

  it("keeps database migration baseline & dynamic gate manifest synchronized at >= 394", () => {
    const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8"));
    const dirs = readdirSync(MIGRATIONS_DIR)
      .filter((entry) => /^\d{14}_[a-z0-9_]+$/u.test(entry))
      .sort();
    const expectedChecksum = createHash("sha256").update(rawSql).digest("hex");
    expect(dirs.length).toBeGreaterThanOrEqual(394);
    expect(dirs).toContain(MIGRATION_394_NAME);
    expect(manifest.migrationBaseline.expectedDirectoryCount).toBe(dirs.length);
    if (manifest.migrationBaseline.expectedDirectoryCount === 394) {
      expect(manifest.migrationBaseline.terminalMigration).toBe(MIGRATION_394_NAME);
      expect(manifest.migrationBaseline.terminalMigrationChecksum).toBe(expectedChecksum);
    }
  });
});
