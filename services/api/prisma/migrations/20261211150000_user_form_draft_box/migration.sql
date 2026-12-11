-- Migration #391: Unified Server-Side Form Draft Box (`UserFormDraft`, `UserFormDraftAttachment`)
--
-- Safety guarantees:
--   1. Purely additive single-transaction DDL (`BEGIN; ... COMMIT;`), NO `CREATE INDEX CONCURRENTLY`.
--   2. Double-apply idempotent (`IF NOT EXISTS`, `DROP CONSTRAINT IF EXISTS`).
--   3. All identifiers <= 63 ASCII bytes.
--   4. ZERO modifications to any existing formal financial/business table, constraint, or trigger.
--   5. ZERO modifications to SHA-256 sealed objects (`jg_file_business_binding_columns`,
--      `jg_project_owner_settlement_voucher_bound`, `jg_enforce_exclusive_file_business_binding`,
--      or `FileObject` triggers).
--   6. `UserFormDraftAttachment` is intentionally NOT added to `NON_RECEIPT_FILE_BINDINGS`;
--      two-phase attachment protection is enforced in `draft-retention.service.ts` and `file.service.ts`.
--   7. Least privilege: `REVOKE ALL FROM PUBLIC`; `jiangkong_runtime` receives `SELECT, INSERT, UPDATE, DELETE`
--      on both draft tables; `jiangkong_backup_reader` receives read-only `SELECT`.

BEGIN;
SET LOCAL search_path = pg_catalog, public;

-- ============================================================================
-- 1. `public."UserFormDraft"`
-- ============================================================================

CREATE TABLE IF NOT EXISTS public."UserFormDraft" (
  "id" TEXT NOT NULL,
  "ownerUserId" TEXT NOT NULL,
  "formKey" TEXT NOT NULL,
  "schemaVersion" INTEGER NOT NULL DEFAULT 1,
  "revision" INTEGER NOT NULL DEFAULT 1,
  "title" TEXT NOT NULL,
  "amountText" TEXT,
  "projectId" TEXT,
  "scopeKey" TEXT,
  "payload" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "UserFormDraft_pkey" PRIMARY KEY ("id")
);

ALTER TABLE public."UserFormDraft"
  DROP CONSTRAINT IF EXISTS "UserFormDraft_ownerUserId_fkey",
  ADD CONSTRAINT "UserFormDraft_ownerUserId_fkey"
    FOREIGN KEY ("ownerUserId") REFERENCES public."User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  DROP CONSTRAINT IF EXISTS "UserFormDraft_formKey_check",
  ADD CONSTRAINT "UserFormDraft_formKey_check"
    CHECK ("formKey" ~ '^[a-z][a-z0-9_]{1,63}$'),
  DROP CONSTRAINT IF EXISTS "UserFormDraft_schemaVersion_check",
  ADD CONSTRAINT "UserFormDraft_schemaVersion_check"
    CHECK ("schemaVersion" >= 1),
  DROP CONSTRAINT IF EXISTS "UserFormDraft_revision_check",
  ADD CONSTRAINT "UserFormDraft_revision_check"
    CHECK ("revision" >= 1),
  DROP CONSTRAINT IF EXISTS "UserFormDraft_payload_object_check",
  ADD CONSTRAINT "UserFormDraft_payload_object_check"
    CHECK (jsonb_typeof("payload") = 'object');

CREATE INDEX IF NOT EXISTS "UserFormDraft_ownerUserId_formKey_updatedAt_idx"
  ON public."UserFormDraft"("ownerUserId", "formKey", "updatedAt" DESC);

CREATE INDEX IF NOT EXISTS "UserFormDraft_ownerUserId_updatedAt_idx"
  ON public."UserFormDraft"("ownerUserId", "updatedAt" DESC);

-- ============================================================================
-- 2. `public."UserFormDraftAttachment"`
-- ============================================================================

CREATE TABLE IF NOT EXISTS public."UserFormDraftAttachment" (
  "id" TEXT NOT NULL,
  "draftId" TEXT NOT NULL,
  "slotKey" TEXT NOT NULL,
  "fileId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "UserFormDraftAttachment_pkey" PRIMARY KEY ("id")
);

ALTER TABLE public."UserFormDraftAttachment"
  DROP CONSTRAINT IF EXISTS "UserFormDraftAttachment_draftId_fkey",
  ADD CONSTRAINT "UserFormDraftAttachment_draftId_fkey"
    FOREIGN KEY ("draftId") REFERENCES public."UserFormDraft"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  DROP CONSTRAINT IF EXISTS "UserFormDraftAttachment_fileId_fkey",
  ADD CONSTRAINT "UserFormDraftAttachment_fileId_fkey"
    FOREIGN KEY ("fileId") REFERENCES public."FileObject"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  DROP CONSTRAINT IF EXISTS "UserFormDraftAttachment_slotKey_check",
  ADD CONSTRAINT "UserFormDraftAttachment_slotKey_check"
    CHECK ("slotKey" ~ '^[a-z][a-z0-9_]{0,63}$');

CREATE UNIQUE INDEX IF NOT EXISTS "UserFormDraftAttachment_draftId_slotKey_fileId_key"
  ON public."UserFormDraftAttachment"("draftId", "slotKey", "fileId");

CREATE INDEX IF NOT EXISTS "UserFormDraftAttachment_fileId_idx"
  ON public."UserFormDraftAttachment"("fileId");

-- ============================================================================
-- 3. Least-Privilege Role Grants
-- ============================================================================

REVOKE ALL ON TABLE public."UserFormDraft" FROM PUBLIC;
REVOKE ALL ON TABLE public."UserFormDraftAttachment" FROM PUBLIC;

DO $draft_box_grants$
DECLARE
  owner_oid oid := current_user::regrole::oid;
  runtime_oid oid;
  backup_oid oid;
BEGIN
  SELECT oid INTO runtime_oid FROM pg_catalog.pg_roles WHERE rolname = 'jiangkong_runtime';
  SELECT oid INTO backup_oid FROM pg_catalog.pg_roles WHERE rolname = 'jiangkong_backup_reader';

  IF runtime_oid IS NOT NULL THEN
    IF runtime_oid = owner_oid OR EXISTS (
      SELECT 1 FROM pg_catalog.pg_roles
      WHERE oid = runtime_oid
        AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
    ) THEN
      RAISE EXCEPTION 'RUNTIME_ROLE_NOT_RESTRICTED: jiangkong_runtime must be a distinct non-superuser role'
        USING ERRCODE = '55000';
    END IF;

    REVOKE ALL ON TABLE public."UserFormDraft" FROM jiangkong_runtime;
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public."UserFormDraft" TO jiangkong_runtime;

    REVOKE ALL ON TABLE public."UserFormDraftAttachment" FROM jiangkong_runtime;
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public."UserFormDraftAttachment" TO jiangkong_runtime;

    IF pg_catalog.has_table_privilege(runtime_oid, 'public."UserFormDraft"', 'TRUNCATE')
      OR pg_catalog.has_table_privilege(runtime_oid, 'public."UserFormDraft"', 'REFERENCES')
      OR pg_catalog.has_table_privilege(runtime_oid, 'public."UserFormDraft"', 'TRIGGER')
      OR pg_catalog.has_table_privilege(runtime_oid, 'public."UserFormDraftAttachment"', 'TRUNCATE')
      OR pg_catalog.has_table_privilege(runtime_oid, 'public."UserFormDraftAttachment"', 'REFERENCES')
      OR pg_catalog.has_table_privilege(runtime_oid, 'public."UserFormDraftAttachment"', 'TRIGGER') THEN
      RAISE EXCEPTION 'LEAST_PRIVILEGE_VIOLATION: invalid jiangkong_runtime grants on #391 draft tables'
        USING ERRCODE = '55000';
    END IF;
  END IF;

  IF backup_oid IS NOT NULL THEN
    REVOKE ALL ON TABLE public."UserFormDraft" FROM jiangkong_backup_reader;
    GRANT SELECT ON TABLE public."UserFormDraft" TO jiangkong_backup_reader;

    REVOKE ALL ON TABLE public."UserFormDraftAttachment" FROM jiangkong_backup_reader;
    GRANT SELECT ON TABLE public."UserFormDraftAttachment" TO jiangkong_backup_reader;
  END IF;
END;
$draft_box_grants$;

COMMIT;
