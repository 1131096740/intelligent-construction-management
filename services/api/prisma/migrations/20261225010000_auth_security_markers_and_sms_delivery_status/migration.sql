-- Migration #422: Auth Security Markers Separation & SmsChallenge Delivery State (Issue #918)
--
-- Safety guarantees:
--   1. 100% forward-compatible & rollback-safe: zero destructive DDL, zero drops/renames,
--      zero UPDATE/DELETE on existing `public."AuthRateLimit"` rows.
--   2. Runs inside a single Prisma transaction (NO CREATE INDEX CONCURRENTLY).
--   3. Double-apply idempotent (IF NOT EXISTS / DROP CONSTRAINT IF EXISTS / ON CONFLICT DO NOTHING /
--      column-existence guarded backfill for `SmsChallenge."deliveryStatus"`).
--   4. All identifiers <= 63 ASCII bytes.
--   5. Least-privilege grants on `public."AuthSecurityMarker"`:
--      - `PUBLIC`: REVOKE ALL
--      - `jiangkong_runtime`: SELECT, INSERT, UPDATE only (NO DELETE, NO TRUNCATE, NO WITH GRANT OPTION)
--      - `jiangkong_backup_reader`: SELECT only

BEGIN;

SET LOCAL search_path TO pg_catalog, public, pg_temp;

-- ============================================================================
-- 1. Create `public."AuthSecurityMarker"`
-- ============================================================================

CREATE TABLE IF NOT EXISTS public."AuthSecurityMarker" (
  "key" TEXT NOT NULL,
  "markerType" TEXT NOT NULL,
  "userId" TEXT,
  "subjectId" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "invalidatedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "AuthSecurityMarker_pkey" PRIMARY KEY ("key")
);

ALTER TABLE public."AuthSecurityMarker"
  DROP CONSTRAINT IF EXISTS "AuthSecurityMarker_markerType_check",
  ADD CONSTRAINT "AuthSecurityMarker_markerType_check"
    CHECK ("markerType" IN (
      'session_rotated',
      'session_revoked',
      'user_revoke_others',
      'trusted_device_active',
      'trusted_device_revoked',
      'trusted_device_revoked_before',
      'trusted_device_exempt',
      'recovery_escape_active'
    )),
  DROP CONSTRAINT IF EXISTS "AuthSecurityMarker_key_nonempty_check",
  ADD CONSTRAINT "AuthSecurityMarker_key_nonempty_check"
    CHECK (length(btrim("key")) > 0 AND length(btrim("subjectId")) > 0);

CREATE INDEX IF NOT EXISTS "AuthSecurityMarker_markerType_expiresAt_idx"
  ON public."AuthSecurityMarker"("markerType", "expiresAt");

CREATE INDEX IF NOT EXISTS "AuthSecurityMarker_userId_markerType_idx"
  ON public."AuthSecurityMarker"("userId", "markerType");

CREATE INDEX IF NOT EXISTS "AuthSecurityMarker_expiresAt_idx"
  ON public."AuthSecurityMarker"("expiresAt");

-- ============================================================================
-- 2. Idempotent Forward-Compatible Backfill from `public."AuthRateLimit"`
--    (Zero UPDATE/DELETE on `AuthRateLimit` so rollback to pre-#918 app is safe)
-- ============================================================================

WITH parsed AS (
  SELECT
    r."key",
    CASE
      WHEN r."key" LIKE 'session-rotated:%' THEN 'session_rotated'
      WHEN r."key" LIKE 'session-revoked:%' THEN 'session_revoked'
      WHEN r."key" LIKE 'user-revoke-others:%' THEN 'user_revoke_others'
      WHEN r."key" LIKE 'trusted-device-active:%:%' THEN 'trusted_device_active'
      WHEN r."key" LIKE 'trusted-device-revoked:%:%' THEN 'trusted_device_revoked'
      WHEN r."key" LIKE 'trusted-device-revoked-before:%' THEN 'trusted_device_revoked_before'
      WHEN r."key" LIKE 'trusted-device-exempt:%:%' THEN 'trusted_device_exempt'
      WHEN r."key" LIKE 'recovery-escape-active:%:%' THEN 'recovery_escape_active'
      ELSE NULL
    END AS "markerType",
    CASE
      WHEN r."key" LIKE 'session-rotated:%' THEN (
        SELECT rt."userId"
        FROM public."RefreshToken" rt
        WHERE rt."id" = substring(r."key" FROM length('session-rotated:') + 1)
        LIMIT 1
      )
      WHEN r."key" LIKE 'session-revoked:%' THEN (
        SELECT rt."userId"
        FROM public."RefreshToken" rt
        WHERE rt."id" = substring(r."key" FROM length('session-revoked:') + 1)
        LIMIT 1
      )
      WHEN r."key" LIKE 'user-revoke-others:%' THEN NULLIF(substring(r."key" FROM length('user-revoke-others:') + 1), '')
      WHEN r."key" LIKE 'trusted-device-revoked-before:%' THEN NULLIF(substring(r."key" FROM length('trusted-device-revoked-before:') + 1), '')
      WHEN r."key" LIKE 'trusted-device-active:%:%'
        OR r."key" LIKE 'trusted-device-revoked:%:%'
        OR r."key" LIKE 'trusted-device-exempt:%:%'
        OR r."key" LIKE 'recovery-escape-active:%:%' THEN NULLIF(split_part(r."key", ':', 2), '')
      ELSE NULL
    END AS "userId",
    CASE
      WHEN r."key" LIKE 'session-rotated:%' THEN substring(r."key" FROM length('session-rotated:') + 1)
      WHEN r."key" LIKE 'session-revoked:%' THEN substring(r."key" FROM length('session-revoked:') + 1)
      WHEN r."key" LIKE 'user-revoke-others:%' THEN substring(r."key" FROM length('user-revoke-others:') + 1)
      WHEN r."key" LIKE 'trusted-device-revoked-before:%' THEN substring(r."key" FROM length('trusted-device-revoked-before:') + 1)
      WHEN r."key" LIKE 'trusted-device-active:%:%'
        OR r."key" LIKE 'trusted-device-revoked:%:%'
        OR r."key" LIKE 'trusted-device-exempt:%:%'
        OR r."key" LIKE 'recovery-escape-active:%:%' THEN
        substring(r."key" FROM length(split_part(r."key", ':', 1)) + length(split_part(r."key", ':', 2)) + 3)
      ELSE ''
    END AS "subjectId",
    r."expiresAt"
  FROM public."AuthRateLimit" r
  WHERE r."expiresAt" > (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')
)
INSERT INTO public."AuthSecurityMarker" (
  "key",
  "markerType",
  "userId",
  "subjectId",
  "expiresAt",
  "invalidatedAt",
  "createdAt",
  "updatedAt"
)
SELECT
  p."key",
  p."markerType",
  p."userId",
  p."subjectId",
  p."expiresAt",
  NULL,
  (CURRENT_TIMESTAMP AT TIME ZONE 'UTC'),
  (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')
FROM parsed p
WHERE p."markerType" IS NOT NULL
  AND length(btrim(p."key")) > 0
  AND length(btrim(p."subjectId")) > 0
ON CONFLICT ("key") DO NOTHING;

-- ============================================================================
-- 3. Add `public."SmsChallenge"."deliveryStatus"` (Idempotent & Rollback-Safe)
-- ============================================================================

DO $sms_delivery_status$
DECLARE
  col_exists boolean;
BEGIN
  SELECT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'SmsChallenge'
      AND column_name = 'deliveryStatus'
  ) INTO col_exists;

  IF NOT col_exists THEN
    ALTER TABLE public."SmsChallenge"
      ADD COLUMN "deliveryStatus" TEXT NOT NULL DEFAULT 'sending';

    UPDATE public."SmsChallenge"
      SET "deliveryStatus" = CASE WHEN "delivered" THEN 'delivered' ELSE 'failed' END;
  END IF;
END;
$sms_delivery_status$;

ALTER TABLE public."SmsChallenge"
  DROP CONSTRAINT IF EXISTS "SmsChallenge_deliveryStatus_check",
  ADD CONSTRAINT "SmsChallenge_deliveryStatus_check"
    CHECK ("deliveryStatus" IN ('sending', 'delivered', 'failed'));

-- ============================================================================
-- 4. Least-Privilege Grants & Assertions (NO PUBLIC, NO DELETE, NO GRANT OPTION)
-- ============================================================================

REVOKE ALL ON TABLE public."AuthSecurityMarker" FROM PUBLIC;

DO $auth_security_marker_acl$
DECLARE
  acl RECORD;
  owner_oid oid := current_user::regrole::oid;
  runtime_oid oid;
  backup_oid oid;
BEGIN
  FOR acl IN
    SELECT DISTINCT grantee, table_name
    FROM information_schema.role_table_grants
    WHERE table_schema = 'public'
      AND table_name = 'AuthSecurityMarker'
      AND grantee <> current_user
  LOOP
    IF acl.grantee = 'PUBLIC' THEN
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC', acl.table_name);
    ELSE
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM %I', acl.table_name, acl.grantee);
    END IF;
  END LOOP;

  IF has_table_privilege('public', 'public."AuthSecurityMarker"', 'SELECT')
    OR has_table_privilege('public', 'public."AuthSecurityMarker"', 'INSERT')
    OR has_table_privilege('public', 'public."AuthSecurityMarker"', 'UPDATE')
    OR has_table_privilege('public', 'public."AuthSecurityMarker"', 'DELETE')
  THEN
    RAISE EXCEPTION 'PUBLIC_AUTH_SECURITY_MARKER_GRANT_VERIFY_FAILED' USING ERRCODE = '55000';
  END IF;

  SELECT oid INTO runtime_oid FROM pg_catalog.pg_roles WHERE rolname = 'jiangkong_runtime';
  IF runtime_oid IS NOT NULL THEN
    IF runtime_oid = owner_oid OR EXISTS (
      SELECT 1 FROM pg_catalog.pg_roles
      WHERE oid = runtime_oid
        AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
    ) THEN
      RAISE EXCEPTION 'RUNTIME_ROLE_NOT_RESTRICTED: jiangkong_runtime must be a distinct non-superuser role'
        USING ERRCODE = '55000';
    END IF;

    GRANT SELECT, INSERT, UPDATE ON TABLE public."AuthSecurityMarker" TO jiangkong_runtime;

    IF NOT has_table_privilege(runtime_oid, 'public."AuthSecurityMarker"', 'SELECT')
      OR NOT has_table_privilege(runtime_oid, 'public."AuthSecurityMarker"', 'INSERT')
      OR NOT has_table_privilege(runtime_oid, 'public."AuthSecurityMarker"', 'UPDATE')
      OR has_table_privilege(runtime_oid, 'public."AuthSecurityMarker"', 'DELETE')
      OR has_table_privilege(runtime_oid, 'public."AuthSecurityMarker"', 'TRUNCATE')
      OR has_table_privilege(runtime_oid, 'public."AuthSecurityMarker"', 'REFERENCES')
      OR has_table_privilege(runtime_oid, 'public."AuthSecurityMarker"', 'TRIGGER')
      OR has_table_privilege(runtime_oid, 'public."AuthSecurityMarker"', 'SELECT WITH GRANT OPTION')
      OR has_table_privilege(runtime_oid, 'public."AuthSecurityMarker"', 'INSERT WITH GRANT OPTION')
      OR has_table_privilege(runtime_oid, 'public."AuthSecurityMarker"', 'UPDATE WITH GRANT OPTION')
    THEN
      RAISE EXCEPTION 'RUNTIME_ROLE_AUTH_SECURITY_MARKER_GRANT_VERIFY_FAILED' USING ERRCODE = '55000';
    END IF;
  END IF;

  SELECT oid INTO backup_oid FROM pg_catalog.pg_roles WHERE rolname = 'jiangkong_backup_reader';
  IF backup_oid IS NOT NULL THEN
    GRANT SELECT ON TABLE public."AuthSecurityMarker" TO jiangkong_backup_reader;

    IF NOT has_table_privilege(backup_oid, 'public."AuthSecurityMarker"', 'SELECT')
      OR has_table_privilege(backup_oid, 'public."AuthSecurityMarker"', 'INSERT')
      OR has_table_privilege(backup_oid, 'public."AuthSecurityMarker"', 'UPDATE')
      OR has_table_privilege(backup_oid, 'public."AuthSecurityMarker"', 'DELETE')
      OR has_table_privilege(backup_oid, 'public."AuthSecurityMarker"', 'TRUNCATE')
      OR has_table_privilege(backup_oid, 'public."AuthSecurityMarker"', 'REFERENCES')
      OR has_table_privilege(backup_oid, 'public."AuthSecurityMarker"', 'TRIGGER')
      OR has_table_privilege(backup_oid, 'public."AuthSecurityMarker"', 'SELECT WITH GRANT OPTION')
    THEN
      RAISE EXCEPTION 'BACKUP_ROLE_AUTH_SECURITY_MARKER_GRANT_VERIFY_FAILED' USING ERRCODE = '55000';
    END IF;
  END IF;
END;
$auth_security_marker_acl$;

COMMIT;
