-- Migration #383: Unified DutyNotificationOutbox + transactional LISTEN/NOTIFY wakeup triggers
-- Issue: #659 (Wave 1B)
-- Safety guarantees:
--   1. Runs inside standard Prisma transaction (NO CREATE INDEX CONCURRENTLY).
--   2. Fully idempotent / double-apply safe (IF NOT EXISTS / CREATE OR REPLACE / ON CONFLICT DO NOTHING).
--   3. Purely additive table, partial indexes, and AFTER triggers; zero mutations to existing
--      AuditLog / ApprovalActionLog rows, jg_enforce_exclusive_file_business_binding(), or 20261119003600 locks.
--   4. Explicit least-privilege grants for jiangkong_runtime and jiangkong_backup_reader;
--      never grants to PUBLIC and never grants WITH GRANT OPTION.

BEGIN;

-- ============================================================================
-- 1. Unified DutyNotificationOutbox table (replaces 19x60s AuditLog/ApprovalActionLog scans)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public."DutyNotificationOutbox" (
  "id" TEXT NOT NULL,
  "dedupeKey" TEXT NOT NULL,
  "noticeKind" TEXT NOT NULL,
  "sourceTable" TEXT NOT NULL,
  "sourceIntentId" TEXT NOT NULL,
  "businessId" TEXT,
  "status" TEXT NOT NULL DEFAULT 'pending',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lockedAt" TIMESTAMP(3),
  "dispatchedAt" TIMESTAMP(3),
  "lastError" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "DutyNotificationOutbox_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "DutyNotificationOutbox_sourceTable_check"
    CHECK ("sourceTable" IN ('AuditLog', 'ApprovalActionLog')),
  CONSTRAINT "DutyNotificationOutbox_status_check"
    CHECK ("status" IN ('pending', 'processing', 'dispatched', 'dead')),
  CONSTRAINT "DutyNotificationOutbox_attempts_check"
    CHECK ("attempts" >= 0)
);

CREATE UNIQUE INDEX IF NOT EXISTS "DutyNotificationOutbox_dedupeKey_key"
  ON public."DutyNotificationOutbox" ("dedupeKey");

CREATE INDEX IF NOT EXISTS "DutyNotificationOutbox_status_nextAttemptAt_id_idx"
  ON public."DutyNotificationOutbox" ("status", "nextAttemptAt", "id");

CREATE INDEX IF NOT EXISTS "DutyNotificationOutbox_kind_status_nextAttemptAt_idx"
  ON public."DutyNotificationOutbox" ("noticeKind", "status", "nextAttemptAt");

-- Tiny partial indexes: zero-byte when idle, sub-millisecond FOR UPDATE SKIP LOCKED claims when busy.
CREATE INDEX IF NOT EXISTS "DutyNotificationOutbox_pending_due_idx"
  ON public."DutyNotificationOutbox" ("nextAttemptAt", "id")
  WHERE "status" = 'pending';

CREATE INDEX IF NOT EXISTS "DutyNotificationOutbox_processing_lockedAt_idx"
  ON public."DutyNotificationOutbox" ("lockedAt")
  WHERE "status" = 'processing';

-- ============================================================================
-- 2. Partial active-job indexes for ContractDocumentProcessor (zero-byte when idle)
-- ============================================================================

CREATE INDEX IF NOT EXISTS "ContractLayoutPreviewJob_active_status_idx"
  ON public."ContractLayoutPreviewJob" ("status", "createdAt")
  WHERE "status" IN ('queued', 'processing');

CREATE INDEX IF NOT EXISTS "ContractGeneratedDocument_active_status_idx"
  ON public."ContractGeneratedDocument" ("status", "createdAt")
  WHERE "status" IN ('queued', 'processing');

CREATE INDEX IF NOT EXISTS "ContractOfflineRevision_active_status_idx"
  ON public."ContractOfflineRevision" ("status", "createdAt")
  WHERE "status" IN ('queued', 'processing');

CREATE INDEX IF NOT EXISTS "ContractDocumentComparison_processing_startedAt_idx"
  ON public."ContractDocumentComparison" ("startedAt")
  WHERE "status" = 'processing';

-- ============================================================================
-- 3. Transactional Outbox Sync + pg_notify Triggers on AuditLog & ApprovalActionLog
--    (SECURITY DEFINER so restricted roles such as fund_balance_notice_worker can
--     record AuditLog receipts without needing direct writes to DutyNotificationOutbox.)
-- ============================================================================

CREATE OR REPLACE FUNCTION public."jg_sync_duty_outbox_from_audit_log_v1"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_intent_id TEXT;
BEGIN
  IF NULLIF(NEW."businessType", '') IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW."action" = 'queued' THEN
    INSERT INTO public."DutyNotificationOutbox" (
      "id",
      "dedupeKey",
      "noticeKind",
      "sourceTable",
      "sourceIntentId",
      "businessId",
      "status",
      "nextAttemptAt",
      "createdAt",
      "updatedAt"
    )
    VALUES (
      'audit:' || NEW."id",
      'AuditLog:' || NEW."businessType" || ':' || NEW."id",
      NEW."businessType",
      'AuditLog',
      NEW."id",
      NEW."businessId",
      'pending',
      CURRENT_TIMESTAMP,
      COALESCE(NEW."createdAt", CURRENT_TIMESTAMP),
      CURRENT_TIMESTAMP
    )
    ON CONFLICT DO NOTHING;

    PERFORM pg_catalog.pg_notify(
      'jg_duty_notification_outbox',
      pg_catalog.left(COALESCE(NEW."businessType", ''), 200)
    );
  ELSIF NEW."action" IN ('dispatch_claimed', 'accepted', 'failed', 'unknown', 'cancelled')
    AND NEW."metadata" IS NOT NULL
    AND pg_catalog.jsonb_typeof(NEW."metadata") = 'object'
    AND pg_catalog.jsonb_typeof(NEW."metadata"->'intentId') = 'string'
  THEN
    v_intent_id := NULLIF(NEW."metadata"->>'intentId', '');
    IF v_intent_id IS NOT NULL THEN
      UPDATE public."DutyNotificationOutbox"
      SET "status" = 'dispatched',
          "dispatchedAt" = COALESCE("dispatchedAt", CURRENT_TIMESTAMP),
          "lockedAt" = NULL,
          "lastError" = NULL,
          "updatedAt" = CURRENT_TIMESTAMP
      WHERE "dedupeKey" = 'AuditLog:' || NEW."businessType" || ':' || v_intent_id
        AND "status" <> 'dispatched';
    END IF;
  END IF;

  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION public."jg_sync_duty_outbox_from_audit_log_v1"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "jg_duty_outbox_audit_log_sync" ON public."AuditLog";
CREATE TRIGGER "jg_duty_outbox_audit_log_sync"
  AFTER INSERT ON public."AuditLog"
  FOR EACH ROW
  EXECUTE FUNCTION public."jg_sync_duty_outbox_from_audit_log_v1"();

CREATE OR REPLACE FUNCTION public."jg_sync_duty_outbox_from_action_log_v1"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_kind TEXT;
  v_event TEXT;
  v_intent_id TEXT;
BEGIN
  IF NEW."action" <> 'system_notification'
    OR NEW."metadata" IS NULL
    OR pg_catalog.jsonb_typeof(NEW."metadata") <> 'object'
    OR pg_catalog.jsonb_typeof(NEW."metadata"->'kind') <> 'string'
    OR pg_catalog.jsonb_typeof(NEW."metadata"->'event') <> 'string'
  THEN
    RETURN NEW;
  END IF;

  v_kind := NULLIF(NEW."metadata"->>'kind', '');
  v_event := NULLIF(NEW."metadata"->>'event', '');
  IF v_kind IS NULL OR v_event IS NULL THEN
    RETURN NEW;
  END IF;

  IF v_event = 'queued' THEN
    INSERT INTO public."DutyNotificationOutbox" (
      "id",
      "dedupeKey",
      "noticeKind",
      "sourceTable",
      "sourceIntentId",
      "businessId",
      "status",
      "nextAttemptAt",
      "createdAt",
      "updatedAt"
    )
    VALUES (
      'action:' || NEW."id",
      'ApprovalActionLog:' || v_kind || ':' || NEW."id",
      v_kind,
      'ApprovalActionLog',
      NEW."id",
      NEW."approvalInstanceId",
      'pending',
      CURRENT_TIMESTAMP,
      COALESCE(NEW."createdAt", CURRENT_TIMESTAMP),
      CURRENT_TIMESTAMP
    )
    ON CONFLICT DO NOTHING;

    PERFORM pg_catalog.pg_notify(
      'jg_duty_notification_outbox',
      pg_catalog.left(COALESCE(v_kind, ''), 200)
    );
  ELSIF v_event IN (
    'dispatch_claimed',
    'dispatch_started',
    'accepted',
    'failed',
    'unknown',
    'cancelled',
    'dispatch_result'
  ) AND pg_catalog.jsonb_typeof(NEW."metadata"->'intentId') = 'string' THEN
    v_intent_id := NULLIF(NEW."metadata"->>'intentId', '');
    IF v_intent_id IS NOT NULL THEN
      UPDATE public."DutyNotificationOutbox"
      SET "status" = 'dispatched',
          "dispatchedAt" = COALESCE("dispatchedAt", CURRENT_TIMESTAMP),
          "lockedAt" = NULL,
          "lastError" = NULL,
          "updatedAt" = CURRENT_TIMESTAMP
      WHERE "dedupeKey" = 'ApprovalActionLog:' || v_kind || ':' || v_intent_id
        AND "status" <> 'dispatched';
    END IF;
  END IF;

  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION public."jg_sync_duty_outbox_from_action_log_v1"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "jg_duty_outbox_action_log_sync" ON public."ApprovalActionLog";
CREATE TRIGGER "jg_duty_outbox_action_log_sync"
  AFTER INSERT ON public."ApprovalActionLog"
  FOR EACH ROW
  EXECUTE FUNCTION public."jg_sync_duty_outbox_from_action_log_v1"();

-- ============================================================================
-- 4. Transactional pg_notify Triggers for ContractDocumentProcessor wakeup
-- ============================================================================

CREATE OR REPLACE FUNCTION public."jg_notify_contract_document_job_v1"()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NEW."status" = 'queued' AND (TG_OP = 'INSERT' OR OLD."status" IS DISTINCT FROM 'queued') THEN
    PERFORM pg_catalog.pg_notify(
      'jg_contract_document_jobs',
      pg_catalog.left(COALESCE(TG_TABLE_NAME || ':' || NEW."id", ''), 200)
    );
  END IF;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION public."jg_notify_contract_document_job_v1"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "jg_notify_contract_layout_preview_job" ON public."ContractLayoutPreviewJob";
CREATE TRIGGER "jg_notify_contract_layout_preview_job"
  AFTER INSERT OR UPDATE OF "status" ON public."ContractLayoutPreviewJob"
  FOR EACH ROW
  EXECUTE FUNCTION public."jg_notify_contract_document_job_v1"();

DROP TRIGGER IF EXISTS "jg_notify_contract_generated_document_job" ON public."ContractGeneratedDocument";
CREATE TRIGGER "jg_notify_contract_generated_document_job"
  AFTER INSERT OR UPDATE OF "status" ON public."ContractGeneratedDocument"
  FOR EACH ROW
  EXECUTE FUNCTION public."jg_notify_contract_document_job_v1"();

DROP TRIGGER IF EXISTS "jg_notify_contract_offline_revision_job" ON public."ContractOfflineRevision";
CREATE TRIGGER "jg_notify_contract_offline_revision_job"
  AFTER INSERT OR UPDATE OF "status" ON public."ContractOfflineRevision"
  FOR EACH ROW
  EXECUTE FUNCTION public."jg_notify_contract_document_job_v1"();

-- ============================================================================
-- 5. One-time idempotent backfill of any pre-existing undispatched queued intents
-- ============================================================================

INSERT INTO public."DutyNotificationOutbox" (
  "id",
  "dedupeKey",
  "noticeKind",
  "sourceTable",
  "sourceIntentId",
  "businessId",
  "status",
  "nextAttemptAt",
  "createdAt",
  "updatedAt"
)
SELECT
  'audit:' || queued."id",
  'AuditLog:' || queued."businessType" || ':' || queued."id",
  queued."businessType",
  'AuditLog',
  queued."id",
  queued."businessId",
  'pending',
  CURRENT_TIMESTAMP,
  queued."createdAt",
  CURRENT_TIMESTAMP
FROM public."AuditLog" queued
WHERE queued."action" = 'queued'
  AND NULLIF(queued."businessType", '') IS NOT NULL
  AND NOT EXISTS (
    SELECT 1
    FROM public."AuditLog" outcome
    WHERE outcome."businessType" = queued."businessType"
      AND outcome."metadata" IS NOT NULL
      AND pg_catalog.jsonb_typeof(outcome."metadata") = 'object'
      AND pg_catalog.jsonb_typeof(outcome."metadata"->'intentId') = 'string'
      AND outcome."metadata"->>'intentId' = queued."id"
  )
ON CONFLICT DO NOTHING;

INSERT INTO public."DutyNotificationOutbox" (
  "id",
  "dedupeKey",
  "noticeKind",
  "sourceTable",
  "sourceIntentId",
  "businessId",
  "status",
  "nextAttemptAt",
  "createdAt",
  "updatedAt"
)
SELECT
  'action:' || queued."id",
  'ApprovalActionLog:' || (queued."metadata"->>'kind') || ':' || queued."id",
  queued."metadata"->>'kind',
  'ApprovalActionLog',
  queued."id",
  queued."approvalInstanceId",
  'pending',
  CURRENT_TIMESTAMP,
  queued."createdAt",
  CURRENT_TIMESTAMP
FROM public."ApprovalActionLog" queued
WHERE queued."action" = 'system_notification'
  AND queued."metadata" IS NOT NULL
  AND pg_catalog.jsonb_typeof(queued."metadata") = 'object'
  AND pg_catalog.jsonb_typeof(queued."metadata"->'kind') = 'string'
  AND NULLIF(queued."metadata"->>'kind', '') IS NOT NULL
  AND pg_catalog.jsonb_typeof(queued."metadata"->'event') = 'string'
  AND queued."metadata"->>'event' = 'queued'
  AND NOT EXISTS (
    SELECT 1
    FROM public."ApprovalActionLog" receipt
    WHERE receipt."approvalInstanceId" = queued."approvalInstanceId"
      AND receipt."action" = 'system_notification'
      AND receipt."metadata" IS NOT NULL
      AND pg_catalog.jsonb_typeof(receipt."metadata") = 'object'
      AND pg_catalog.jsonb_typeof(receipt."metadata"->'kind') = 'string'
      AND pg_catalog.jsonb_typeof(receipt."metadata"->'intentId') = 'string'
      AND pg_catalog.jsonb_typeof(receipt."metadata"->'event') = 'string'
      AND receipt."metadata"->>'kind' = queued."metadata"->>'kind'
      AND receipt."metadata"->>'intentId' = queued."id"
      AND receipt."metadata"->>'event' IN (
        'dispatch_claimed',
        'dispatch_started',
        'accepted',
        'failed',
        'unknown',
        'cancelled',
        'dispatch_result'
      )
  )
ON CONFLICT DO NOTHING;

-- ============================================================================
-- 6. Least-privilege grants for runtime & backup roles (never PUBLIC / WITH GRANT OPTION)
-- ============================================================================

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'jiangkong_runtime') THEN
    GRANT SELECT, INSERT, UPDATE ON TABLE public."DutyNotificationOutbox" TO jiangkong_runtime;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'jiangkong_backup_reader') THEN
    GRANT SELECT ON TABLE public."DutyNotificationOutbox" TO jiangkong_backup_reader;
  END IF;
END $$;

COMMIT;
