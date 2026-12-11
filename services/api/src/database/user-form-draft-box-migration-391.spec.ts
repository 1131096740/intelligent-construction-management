import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { NON_RECEIPT_FILE_BINDINGS } from "../file/file-business-binding";
import { OPERATIONAL_WRITE_CONTROLLER_MODULES } from "../operational-write-freeze/operational-write-freeze.registry";

const requireCjs = createRequire(__filename);
const ROOT = process.cwd();
const MIGRATION_391_NAME = "20261211150000_user_form_draft_box";
const MIGRATION_391_PATH = join(
  ROOT,
  `prisma/migrations/${MIGRATION_391_NAME}/migration.sql`
);

describe("Migration #391 UserFormDraft box contract", () => {
  const sql = readFileSync(MIGRATION_391_PATH, "utf8");

  it("uses a single transaction without CONCURRENTLY and keeps every identifier <= 63 bytes", () => {
    const sqlWithoutComments = sql.replace(/^\s*--.*$/gm, "");
    expect(sqlWithoutComments).toMatch(/^\s*BEGIN;/m);
    expect(sqlWithoutComments).toMatch(/^\s*COMMIT;\s*$/m);
    expect(sqlWithoutComments).not.toMatch(/CONCURRENTLY/i);

    const identifiers = [
      "UserFormDraft",
      "UserFormDraft_pkey",
      "UserFormDraft_ownerUserId_fkey",
      "UserFormDraft_formKey_check",
      "UserFormDraft_schemaVersion_check",
      "UserFormDraft_revision_check",
      "UserFormDraft_payload_object_check",
      "UserFormDraft_ownerUserId_formKey_updatedAt_idx",
      "UserFormDraft_ownerUserId_updatedAt_idx",
      "UserFormDraftAttachment",
      "UserFormDraftAttachment_pkey",
      "UserFormDraftAttachment_draftId_fkey",
      "UserFormDraftAttachment_fileId_fkey",
      "UserFormDraftAttachment_slotKey_check",
      "UserFormDraftAttachment_draftId_slotKey_fileId_key",
      "UserFormDraftAttachment_fileId_idx"
    ];
    for (const id of identifiers) {
      expect(Buffer.byteLength(id, "utf8")).toBeLessThanOrEqual(63);
      expect(sql).toContain(id);
    }
  });

  it("never alters sealed SHA-256 file guard objects, FileObject, or existing financial tables", () => {
    expect(sql).not.toMatch(/CREATE\s+(OR\s+REPLACE\s+)?FUNCTION\s+public\.jg_file_business_binding_columns/i);
    expect(sql).not.toMatch(/CREATE\s+(OR\s+REPLACE\s+)?FUNCTION\s+public\.jg_project_owner_settlement_voucher_bound/i);
    expect(sql).not.toMatch(/CREATE\s+(OR\s+REPLACE\s+)?FUNCTION\s+public\.jg_enforce_exclusive_file_business_binding/i);
    expect(sql).not.toMatch(/ALTER\s+TABLE\s+public\."FileObject"/i);
    expect(sql).not.toMatch(/ALTER\s+TABLE\s+public\."(?:ProjectCashReturnRegistration|RegisteredFundAdvanceReceipt|NonOperatingIncomeRegistration|OfflinePaidBackfillRecord|PaymentRequest|TemporaryContractAdvance)"/i);
  });

  it("enforces least-privilege runtime and backup grants on both draft tables", () => {
    expect(sql).toContain('REVOKE ALL ON TABLE public."UserFormDraft" FROM PUBLIC;');
    expect(sql).toContain('REVOKE ALL ON TABLE public."UserFormDraftAttachment" FROM PUBLIC;');
    expect(sql).toContain('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public."UserFormDraft" TO jiangkong_runtime;');
    expect(sql).toContain('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public."UserFormDraftAttachment" TO jiangkong_runtime;');
    expect(sql).toContain('GRANT SELECT ON TABLE public."UserFormDraft" TO jiangkong_backup_reader;');
    expect(sql).toContain('GRANT SELECT ON TABLE public."UserFormDraftAttachment" TO jiangkong_backup_reader;');
  });

  it("keeps UserFormDraftAttachment out of NON_RECEIPT_FILE_BINDINGS and syncs manifest, zeroing policy, and write-freeze registry", () => {
    expect(
      NON_RECEIPT_FILE_BINDINGS.some((spec) => String(spec.table) === "UserFormDraftAttachment")
    ).toBe(false);

    const manifest = JSON.parse(
      readFileSync(join(ROOT, "prisma/database-dynamic-gate-manifest.json"), "utf8")
    ) as {
      migrationBaseline: { expectedDirectoryCount: number; terminalMigration: string };
    };
    expect(manifest.migrationBaseline.expectedDirectoryCount).toBeGreaterThanOrEqual(391);
    if (manifest.migrationBaseline.expectedDirectoryCount === 391) {
      expect(manifest.migrationBaseline.terminalMigration).toBe(MIGRATION_391_NAME);
    }

    const zeroingPolicy = requireCjs(join(ROOT, "scripts/business-zeroing-policy.cjs")) as {
      protectedTables: Record<string, string>;
    };
    expect(zeroingPolicy.protectedTables).toHaveProperty("UserFormDraft");
    expect(zeroingPolicy.protectedTables).toHaveProperty("UserFormDraftAttachment");

    expect(OPERATIONAL_WRITE_CONTROLLER_MODULES.UserFormDraftController).toBe("account");
  });
});
