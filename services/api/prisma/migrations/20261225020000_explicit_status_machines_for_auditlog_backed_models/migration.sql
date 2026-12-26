-- Migration #423: Explicit Status Machines for AuditLog-Backed Models (Issue #917)
--
-- Scope:
--   1. `public."FundMovement"`: explicit `abandoned` status + withdraw/abandon audit columns,
--      updated lifecycle/leg/relationship triggers (supporting direct `submitted -> draft`
--      and `draft -> abandoned` while preserving `submitted -> review_returned -> draft`).
--   2. `public."CompanyHistoryExpenseBatch"`: explicit `status` column (`draft | under_review |
--      partially_activated | activated | abandoned`) + withdraw/abandon audit columns + lifecycle guards.
--   3. `public."PublicCashHandover"`: explicit `status` column (`pending | confirmed |
--      awaiting_reconciliation | withdrawn | superseded`) + withdraw audit columns +
--      Task407-safe `SECURITY DEFINER` sync/supersede triggers (zero `UPDATE` needed by `jg_task01_runtime`).
--   4. `public."ProjectCloseDecisionSubmission"`: explicit `status` column (`submitted | withdrawn |
--      confirmed`) + withdraw audit columns + DB-level confirmation guard rejecting withdrawn submissions +
--      auto-confirmed `AFTER INSERT` sync triggers.
--
-- Safety guarantees:
--   - 100% forward-compatible additive DDL in a single atomic transaction (NO CREATE INDEX CONCURRENTLY).
--   - Zero destructive DDL, zero modifications or deletions on `public."AuditLog"`.
--   - Double-apply idempotent.
--   - All identifiers <= 63 ASCII bytes.
--   - Least-privilege column-scoped UPDATE grants ONLY to `jiangkong_runtime` (NEVER PUBLIC / `jg_task01_runtime`).

BEGIN;

SET LOCAL search_path TO pg_catalog, public, pg_temp;

-- ============================================================================
-- 1. FundMovement
-- ============================================================================

ALTER TABLE public."FundMovement"
  ADD COLUMN IF NOT EXISTS "lastWithdrawnByUserId" TEXT,
  ADD COLUMN IF NOT EXISTS "lastWithdrawnAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "withdrawReason" TEXT,
  ADD COLUMN IF NOT EXISTS "abandonedByUserId" TEXT,
  ADD COLUMN IF NOT EXISTS "abandonedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "abandonReason" TEXT;

DO $fund_movement_fks$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint
    WHERE connamespace = 'public'::regnamespace
      AND conname = 'FundMovement_last_withdrawn_by_fkey'
  ) THEN
    ALTER TABLE public."FundMovement"
      ADD CONSTRAINT "FundMovement_last_withdrawn_by_fkey"
      FOREIGN KEY ("lastWithdrawnByUserId") REFERENCES public."User"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint
    WHERE connamespace = 'public'::regnamespace
      AND conname = 'FundMovement_abandoned_by_fkey'
  ) THEN
    ALTER TABLE public."FundMovement"
      ADD CONSTRAINT "FundMovement_abandoned_by_fkey"
      FOREIGN KEY ("abandonedByUserId") REFERENCES public."User"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END;
$fund_movement_fks$;

ALTER TABLE public."FundMovement"
  DROP CONSTRAINT IF EXISTS "FundMovement_status_check",
  ADD CONSTRAINT "FundMovement_status_check"
    CHECK ("status" IN ('draft', 'submitted', 'review_returned', 'confirmed', 'abandoned')),
  DROP CONSTRAINT IF EXISTS "FundMovement_lifecycle_audit_check",
  ADD CONSTRAINT "FundMovement_lifecycle_audit_check"
    CHECK (
      ("status" = 'draft'
        AND "submittedByUserId" IS NULL
        AND "submittedAt" IS NULL
        AND "confirmedByUserId" IS NULL
        AND "confirmedAt" IS NULL
        AND "abandonedByUserId" IS NULL
        AND "abandonedAt" IS NULL
        AND "abandonReason" IS NULL)
      OR ("status" IN ('submitted', 'review_returned')
        AND btrim(COALESCE("submittedByUserId", '')) <> ''
        AND "submittedAt" IS NOT NULL
        AND "confirmedByUserId" IS NULL
        AND "confirmedAt" IS NULL
        AND "abandonedByUserId" IS NULL
        AND "abandonedAt" IS NULL
        AND "abandonReason" IS NULL)
      OR ("status" = 'confirmed'
        AND btrim(COALESCE("submittedByUserId", '')) <> ''
        AND "submittedAt" IS NOT NULL
        AND btrim(COALESCE("confirmedByUserId", '')) <> ''
        AND "confirmedAt" IS NOT NULL
        AND "abandonedByUserId" IS NULL
        AND "abandonedAt" IS NULL
        AND "abandonReason" IS NULL)
      OR ("status" = 'abandoned'
        AND "submittedByUserId" IS NULL
        AND "submittedAt" IS NULL
        AND "confirmedByUserId" IS NULL
        AND "confirmedAt" IS NULL
        AND btrim(COALESCE("abandonedByUserId", '')) <> ''
        AND "abandonedAt" IS NOT NULL)
    );

-- Temporarily disable write-context and lifecycle triggers strictly inside this
-- atomic transaction so historical rows can be backfilled without altering their
-- `revision` (preserving exact `FundMovementCommandReceipt.responseSnapshot` parity).
ALTER TABLE public."FundMovement" DISABLE TRIGGER "FundMovement_require_write_context";
ALTER TABLE public."FundMovement" DISABLE TRIGGER "FundMovement_insert_forces_draft";

-- 1a. Idempotent backfill of withdraw metadata from latest `fund_movement.withdraw` audit.
UPDATE public."FundMovement" fm
SET
  "lastWithdrawnByUserId" = COALESCE(
    (SELECT u."id" FROM public."User" u WHERE u."id" = NULLIF(btrim(w."actorUserId"), '')),
    fm."createdByUserId"
  ),
  "lastWithdrawnAt" = w."createdAt",
  "withdrawReason" = NULLIF(btrim(w."metadata"->>'reason'), '')
FROM (
  SELECT DISTINCT ON ("businessId")
    "businessId",
    "actorUserId",
    "createdAt",
    "metadata"
  FROM public."AuditLog"
  WHERE "businessType" = 'fund_movement'
    AND "action" = 'fund_movement.withdraw'
    AND "businessId" IS NOT NULL
  ORDER BY "businessId", "createdAt" DESC, "id" DESC
) w
WHERE fm."id" = w."businessId"
  AND fm."lastWithdrawnAt" IS NULL;

-- 1b. Idempotent backfill of `abandoned` status from latest `fund_movement.abandon` audit.
UPDATE public."FundMovement" fm
SET
  "status" = 'abandoned',
  "abandonedByUserId" = COALESCE(
    (SELECT u."id" FROM public."User" u WHERE u."id" = NULLIF(btrim(a."actorUserId"), '')),
    fm."createdByUserId"
  ),
  "abandonedAt" = a."createdAt",
  "abandonReason" = NULLIF(btrim(a."metadata"->>'reason'), '')
FROM (
  SELECT DISTINCT ON ("businessId")
    "businessId",
    "actorUserId",
    "createdAt",
    "metadata"
  FROM public."AuditLog"
  WHERE "businessType" = 'fund_movement'
    AND "action" = 'fund_movement.abandon'
    AND "businessId" IS NOT NULL
  ORDER BY "businessId", "createdAt" DESC, "id" DESC
) a
WHERE fm."id" = a."businessId"
  AND fm."status" = 'draft';

-- Flush deferred constraint trigger events queued by the backfill UPDATEs
-- before running `ALTER TABLE ... ENABLE TRIGGER` in the same transaction.
SET CONSTRAINTS "FundMovement_confirmed_lineage_guard" IMMEDIATE;

-- Immediately re-enable both triggers.
ALTER TABLE public."FundMovement" ENABLE TRIGGER "FundMovement_require_write_context";
ALTER TABLE public."FundMovement" ENABLE TRIGGER "FundMovement_insert_forces_draft";

SET CONSTRAINTS "FundMovement_confirmed_lineage_guard" DEFERRED;

CREATE OR REPLACE FUNCTION public.guard_fund_movement_lifecycle()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW."status" := 'draft';
    NEW."submittedByUserId" := NULL;
    NEW."submittedAt" := NULL;
    NEW."confirmedByUserId" := NULL;
    NEW."confirmedAt" := NULL;
    NEW."lastWithdrawnByUserId" := NULL;
    NEW."lastWithdrawnAt" := NULL;
    NEW."withdrawReason" := NULL;
    NEW."abandonedByUserId" := NULL;
    NEW."abandonedAt" := NULL;
    NEW."abandonReason" := NULL;
    PERFORM public.assert_fund_movement_sod(NEW."createdByUserId", NULL, NULL);
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'FundMovement_confirmed_immutable';
  END IF;

  IF OLD."status" IN ('confirmed', 'abandoned') THEN
    RAISE EXCEPTION 'FundMovement_confirmed_immutable';
  END IF;

  IF NOT (
    (OLD."status" = 'draft' AND NEW."status" IN ('draft', 'submitted', 'abandoned'))
    OR (OLD."status" = 'submitted' AND NEW."status" IN ('submitted', 'confirmed', 'review_returned', 'draft'))
    OR (OLD."status" = 'review_returned' AND NEW."status" IN ('review_returned', 'draft'))
  ) THEN
    RAISE EXCEPTION 'FundMovement_invalid_transition';
  END IF;

  IF OLD."status" = 'review_returned'
     AND NEW."status" = 'draft'
     AND NEW."revision" <= OLD."revision" THEN
    RAISE EXCEPTION 'FundMovement_revision_must_increase';
  END IF;

  IF OLD."status" = 'submitted'
     AND NEW."status" = 'draft'
     AND NEW."revision" <= OLD."revision" THEN
    RAISE EXCEPTION 'FundMovement_revision_must_increase';
  END IF;

  IF OLD."status" = 'draft'
     AND NEW."status" IN ('submitted', 'abandoned')
     AND NEW."revision" <= OLD."revision" THEN
    RAISE EXCEPTION 'FundMovement_revision_must_increase';
  END IF;

  IF NEW."id" IS DISTINCT FROM OLD."id"
     OR NEW."createdByUserId" IS DISTINCT FROM OLD."createdByUserId"
     OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt"
     OR NEW."idempotencyKey" IS DISTINCT FROM OLD."idempotencyKey" THEN
    RAISE EXCEPTION 'FundMovement_confirmed_immutable';
  END IF;

  -- A submitted payload is frozen (including direct withdraw `submitted -> draft`).
  -- Abandoning a draft (`draft -> abandoned`) also freezes all payload fields.
  IF OLD."status" = 'submitted'
     OR (OLD."status" = 'review_returned' AND NEW."status" = 'review_returned')
     OR (OLD."status" = 'draft' AND NEW."status" = 'abandoned') THEN
    IF NEW."kind" IS DISTINCT FROM OLD."kind"
       OR (
         NEW."revision" IS DISTINCT FROM OLD."revision"
         AND NOT (
           (OLD."status" = 'submitted'
             AND NEW."status" = 'confirmed'
             AND NEW."revision" = OLD."revision" + 1)
           OR (OLD."status" = 'submitted'
             AND NEW."status" = 'draft'
             AND NEW."revision" > OLD."revision")
           OR (OLD."status" = 'draft'
             AND NEW."status" = 'abandoned'
             AND NEW."revision" > OLD."revision")
         )
       )
       OR NEW."paymentExecutionId" IS DISTINCT FROM OLD."paymentExecutionId"
       OR NEW."sourceProjectId" IS DISTINCT FROM OLD."sourceProjectId"
       OR NEW."beneficiaryProjectId" IS DISTINCT FROM OLD."beneficiaryProjectId"
       OR NEW."sourceCompanyEntityId" IS DISTINCT FROM OLD."sourceCompanyEntityId"
       OR NEW."beneficiaryCompanyEntityId" IS DISTINCT FROM OLD."beneficiaryCompanyEntityId"
       OR NEW."paymentAmountCents" IS DISTINCT FROM OLD."paymentAmountCents"
       OR NEW."projectFundUsedCents" IS DISTINCT FROM OLD."projectFundUsedCents"
       OR NEW."companyAdvanceCents" IS DISTINCT FROM OLD."companyAdvanceCents"
       OR NEW."profitAuthorizationId" IS DISTINCT FROM OLD."profitAuthorizationId"
       OR NEW."payloadFingerprint" IS DISTINCT FROM OLD."payloadFingerprint" THEN
      RAISE EXCEPTION 'FundMovement_confirmed_immutable';
    END IF;

    IF OLD."status" = 'submitted' AND NEW."status" = 'draft' THEN
      IF NEW."submittedByUserId" IS NOT NULL
         OR NEW."submittedAt" IS NOT NULL
         OR NEW."lastWithdrawnByUserId" IS DISTINCT FROM OLD."submittedByUserId"
         OR NEW."lastWithdrawnAt" IS NULL THEN
        RAISE EXCEPTION 'FundMovement_invalid_transition';
      END IF;
    ELSIF OLD."status" = 'submitted'
       OR (OLD."status" = 'review_returned' AND NEW."status" = 'review_returned') THEN
      IF NEW."submittedByUserId" IS DISTINCT FROM OLD."submittedByUserId"
         OR NEW."submittedAt" IS DISTINCT FROM OLD."submittedAt" THEN
        RAISE EXCEPTION 'FundMovement_confirmed_immutable';
      END IF;
    END IF;
  END IF;

  IF OLD."status" = 'submitted'
     AND NEW."status" = 'confirmed'
     AND NEW."revision" <> OLD."revision" + 1 THEN
    RAISE EXCEPTION 'FundMovement_revision_must_increase';
  END IF;

  IF NEW."status" = 'draft' THEN
    IF NEW."submittedByUserId" IS NOT NULL
       OR NEW."submittedAt" IS NOT NULL
       OR NEW."confirmedByUserId" IS NOT NULL
       OR NEW."confirmedAt" IS NOT NULL
       OR NEW."abandonedByUserId" IS NOT NULL
       OR NEW."abandonedAt" IS NOT NULL
       OR NEW."abandonReason" IS NOT NULL THEN
      RAISE EXCEPTION 'FundMovement_invalid_transition';
    END IF;
  ELSIF NEW."status" IN ('submitted', 'review_returned') THEN
    IF NULLIF(btrim(COALESCE(NEW."submittedByUserId", '')), '') IS NULL
       OR NEW."submittedAt" IS NULL
       OR NEW."confirmedByUserId" IS NOT NULL
       OR NEW."confirmedAt" IS NOT NULL
       OR NEW."abandonedByUserId" IS NOT NULL
       OR NEW."abandonedAt" IS NOT NULL
       OR NEW."abandonReason" IS NOT NULL THEN
      RAISE EXCEPTION 'FundMovement_invalid_transition';
    END IF;
  ELSIF NEW."status" = 'confirmed' THEN
    IF NULLIF(btrim(COALESCE(NEW."submittedByUserId", '')), '') IS NULL
       OR NEW."submittedAt" IS NULL
       OR NULLIF(btrim(COALESCE(NEW."confirmedByUserId", '')), '') IS NULL
       OR NEW."confirmedAt" IS NULL
       OR NEW."abandonedByUserId" IS NOT NULL
       OR NEW."abandonedAt" IS NOT NULL
       OR NEW."abandonReason" IS NOT NULL THEN
      RAISE EXCEPTION 'FundMovement_invalid_transition';
    END IF;
  ELSIF NEW."status" = 'abandoned' THEN
    IF NEW."submittedByUserId" IS NOT NULL
       OR NEW."submittedAt" IS NOT NULL
       OR NEW."confirmedByUserId" IS NOT NULL
       OR NEW."confirmedAt" IS NOT NULL
       OR NULLIF(btrim(COALESCE(NEW."abandonedByUserId", '')), '') IS NULL
       OR NEW."abandonedAt" IS NULL THEN
      RAISE EXCEPTION 'FundMovement_invalid_transition';
    END IF;
  END IF;

  PERFORM public.assert_fund_movement_sod(
    NEW."createdByUserId",
    NEW."submittedByUserId",
    NEW."confirmedByUserId"
  );
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.guard_fund_movement_leg_immutable()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  movement_status TEXT;
  movement_kind TEXT;
  movement_payment_execution_id TEXT;
  operating_fact_project_id TEXT;
  operating_fact_kind TEXT;
  operating_fact_source_type TEXT;
  operating_fact_source_business_id TEXT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'fund_movement_leg_append_only';
  END IF;

  SELECT movement."status", movement."kind", movement."paymentExecutionId"
  INTO movement_status, movement_kind, movement_payment_execution_id
  FROM public."FundMovement" movement
  WHERE movement."id" = NEW."movementId"
  FOR KEY SHARE;
  IF NOT FOUND OR movement_status IN ('confirmed', 'abandoned') THEN
    RAISE EXCEPTION 'fund_movement_leg_movement_invalid';
  END IF;
  IF TG_OP = 'INSERT' AND movement_status <> 'draft' THEN
    RAISE EXCEPTION 'fund_movement_leg_insert_requires_draft';
  END IF;
  IF movement_status IN ('draft', 'review_returned')
     AND NEW."operatingFactId" IS NOT NULL THEN
    RAISE EXCEPTION 'fund_movement_operating_fact_requires_confirmed_movement';
  END IF;
  IF movement_status IN ('draft', 'review_returned')
     AND NEW."sourceSnapshot"->>'authority' = 'payment_execution_source' THEN
    RAISE EXCEPTION 'fund_movement_snapshot_projection_context_invalid';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW."id" IS DISTINCT FROM OLD."id"
       OR NEW."movementId" IS DISTINCT FROM OLD."movementId"
       OR NEW."legNo" IS DISTINCT FROM OLD."legNo"
       OR NEW."createdByUserId" IS DISTINCT FROM OLD."createdByUserId"
       OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt"
       OR NEW."idempotencyKey" IS DISTINCT FROM OLD."idempotencyKey" THEN
      RAISE EXCEPTION 'fund_movement_leg_immutable';
    END IF;
    IF movement_status IN ('submitted', 'review_returned') THEN
      IF NEW."role" IS DISTINCT FROM OLD."role"
         OR NEW."projectId" IS DISTINCT FROM OLD."projectId"
         OR NEW."companyEntityId" IS DISTINCT FROM OLD."companyEntityId"
         OR NEW."counterpartyProjectId" IS DISTINCT FROM OLD."counterpartyProjectId"
         OR NEW."counterpartyCompanyEntityId" IS DISTINCT FROM OLD."counterpartyCompanyEntityId"
         OR NEW."direction" IS DISTINCT FROM OLD."direction"
         OR NEW."amountCents" IS DISTINCT FROM OLD."amountCents"
         OR NEW."projectFundUsedCents" IS DISTINCT FROM OLD."projectFundUsedCents"
         OR NEW."companyAdvanceCents" IS DISTINCT FROM OLD."companyAdvanceCents"
         OR NEW."paymentExecutionId" IS DISTINCT FROM OLD."paymentExecutionId"
         OR NEW."relationshipEntryId" IS DISTINCT FROM OLD."relationshipEntryId"
         OR NEW."sourceType" IS DISTINCT FROM OLD."sourceType"
         OR NEW."sourceAggregateId" IS DISTINCT FROM OLD."sourceAggregateId"
         OR NEW."sourceAllocationCount" IS DISTINCT FROM OLD."sourceAllocationCount"
         OR NEW."sourceAllocationAmountCents" IS DISTINCT FROM OLD."sourceAllocationAmountCents"
         OR NEW."contractId" IS DISTINCT FROM OLD."contractId"
         OR NEW."contractVersionId" IS DISTINCT FROM OLD."contractVersionId" THEN
        RAISE EXCEPTION 'fund_movement_leg_immutable';
      END IF;
      IF NEW."sourceSnapshot" IS DISTINCT FROM OLD."sourceSnapshot" THEN
        IF movement_status <> 'submitted'
           OR movement_kind <> 'cross_project_payment' THEN
          RAISE EXCEPTION 'fund_movement_leg_immutable';
        END IF;
        PERFORM public.assert_fund_movement_source_snapshot_projection_context(
          NEW."movementId",
          movement_payment_execution_id,
          OLD."sourceSnapshot",
          NEW."sourceSnapshot"
        );
      END IF;
      IF (movement_status = 'review_returned'
          OR OLD."operatingFactId" IS NOT NULL)
         AND NEW."operatingFactId" IS DISTINCT FROM OLD."operatingFactId" THEN
        RAISE EXCEPTION 'fund_movement_leg_immutable';
      END IF;
    ELSIF OLD."operatingFactId" IS NOT NULL
      AND NEW."operatingFactId" IS DISTINCT FROM OLD."operatingFactId" THEN
      RAISE EXCEPTION 'fund_movement_leg_immutable';
    END IF;
  END IF;

  IF NEW."operatingFactId" IS NOT NULL THEN
    SELECT fact."projectId", fact."factKind", fact."sourceType", fact."sourceBusinessId"
    INTO operating_fact_project_id, operating_fact_kind,
         operating_fact_source_type, operating_fact_source_business_id
    FROM public."OperatingFact" fact
    WHERE fact."id" = NEW."operatingFactId"
    FOR KEY SHARE;
    IF NOT FOUND
       OR operating_fact_project_id IS DISTINCT FROM NEW."projectId"
       OR operating_fact_kind IS DISTINCT FROM 'fund_movement'
       OR operating_fact_source_type IS DISTINCT FROM 'fund_movement_leg'
       OR operating_fact_source_business_id IS DISTINCT FROM NEW."id" THEN
      RAISE EXCEPTION 'fund_movement_operating_fact_scope_invalid';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.guard_fund_movement_relationship_immutable()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  movement_status TEXT;
  movement_kind TEXT;
  movement_payment_execution_id TEXT;
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW."status" := 'draft';
    NEW."confirmedByUserId" := NULL;
    NEW."confirmedAt" := NULL;
  ELSIF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'fund_movement_relationship_append_only';
  ELSIF OLD."status" = 'confirmed' THEN
    RAISE EXCEPTION 'fund_movement_relationship_immutable';
  ELSE
    IF NEW."id" IS DISTINCT FROM OLD."id"
       OR NEW."movementId" IS DISTINCT FROM OLD."movementId"
       OR NEW."createdByUserId" IS DISTINCT FROM OLD."createdByUserId"
       OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt"
       OR NEW."idempotencyKey" IS DISTINCT FROM OLD."idempotencyKey" THEN
      RAISE EXCEPTION 'fund_movement_relationship_immutable';
    END IF;
    IF NOT (OLD."status" = 'draft' AND NEW."status" IN ('draft', 'confirmed')) THEN
      RAISE EXCEPTION 'fund_movement_relationship_transition_invalid';
    END IF;
  END IF;

  SELECT movement."status", movement."kind", movement."paymentExecutionId"
  INTO movement_status, movement_kind, movement_payment_execution_id
  FROM public."FundMovement" movement
  WHERE movement."id" = NEW."movementId"
  FOR KEY SHARE;
  IF NOT FOUND OR movement_status IN ('confirmed', 'abandoned') THEN
    RAISE EXCEPTION 'fund_movement_relationship_movement_invalid';
  END IF;
  IF TG_OP = 'INSERT' AND movement_status <> 'draft' THEN
    RAISE EXCEPTION 'fund_movement_relationship_insert_requires_draft';
  END IF;
  IF movement_status IN ('draft', 'review_returned')
     AND NEW."sourceSnapshot"->>'authority' = 'payment_execution_source' THEN
    RAISE EXCEPTION 'fund_movement_snapshot_projection_context_invalid';
  END IF;
  IF NEW."status" = 'confirmed' AND movement_status <> 'submitted' THEN
    RAISE EXCEPTION 'fund_movement_relationship_parent_transition_invalid';
  END IF;

  IF TG_OP = 'UPDATE' AND movement_status IN ('submitted', 'review_returned') THEN
    IF NEW."id" IS DISTINCT FROM OLD."id"
       OR NEW."movementId" IS DISTINCT FROM OLD."movementId"
       OR NEW."legId" IS DISTINCT FROM OLD."legId"
       OR NEW."entryKind" IS DISTINCT FROM OLD."entryKind"
       OR NEW."direction" IS DISTINCT FROM OLD."direction"
       OR NEW."adjustsEntryId" IS DISTINCT FROM OLD."adjustsEntryId"
       OR NEW."sourceProjectId" IS DISTINCT FROM OLD."sourceProjectId"
       OR NEW."beneficiaryProjectId" IS DISTINCT FROM OLD."beneficiaryProjectId"
       OR NEW."debtorCompanyEntityId" IS DISTINCT FROM OLD."debtorCompanyEntityId"
       OR NEW."creditorCompanyEntityId" IS DISTINCT FROM OLD."creditorCompanyEntityId"
       OR NEW."sourceType" IS DISTINCT FROM OLD."sourceType"
       OR NEW."sourceAggregateId" IS DISTINCT FROM OLD."sourceAggregateId"
       OR NEW."sourceAllocationCount" IS DISTINCT FROM OLD."sourceAllocationCount"
       OR NEW."sourceAllocationAmountCents" IS DISTINCT FROM OLD."sourceAllocationAmountCents"
       OR NEW."contractId" IS DISTINCT FROM OLD."contractId"
       OR NEW."contractVersionId" IS DISTINCT FROM OLD."contractVersionId"
       OR NEW."amountCents" IS DISTINCT FROM OLD."amountCents"
       OR NEW."currencyCode" IS DISTINCT FROM OLD."currencyCode"
       OR NEW."payloadFingerprint" IS DISTINCT FROM OLD."payloadFingerprint"
       OR NEW."createdByUserId" IS DISTINCT FROM OLD."createdByUserId"
       OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt"
       OR NEW."idempotencyKey" IS DISTINCT FROM OLD."idempotencyKey" THEN
      RAISE EXCEPTION 'fund_movement_relationship_immutable';
    END IF;
    IF NEW."sourceSnapshot" IS DISTINCT FROM OLD."sourceSnapshot" THEN
      IF movement_status <> 'submitted'
         OR movement_kind <> 'cross_project_payment' THEN
        RAISE EXCEPTION 'fund_movement_relationship_immutable';
      END IF;
      PERFORM public.assert_fund_movement_source_snapshot_projection_context(
        NEW."movementId",
        movement_payment_execution_id,
        OLD."sourceSnapshot",
        NEW."sourceSnapshot"
      );
    END IF;
  END IF;

  IF NEW."legId" IS NOT NULL AND NOT EXISTS (
    SELECT 1
    FROM public."FundMovementLeg" leg
    WHERE leg."id" = NEW."legId"
      AND leg."movementId" = NEW."movementId"
  ) THEN
    RAISE EXCEPTION 'fund_movement_relationship_leg_scope_invalid';
  END IF;

  IF NEW."status" = 'draft' THEN
    IF NEW."confirmedByUserId" IS NOT NULL OR NEW."confirmedAt" IS NOT NULL THEN
      RAISE EXCEPTION 'fund_movement_relationship_transition_invalid';
    END IF;
  ELSE
    IF NULLIF(btrim(COALESCE(NEW."confirmedByUserId", '')), '') IS NULL
       OR NEW."confirmedAt" IS NULL THEN
      RAISE EXCEPTION 'fund_movement_relationship_transition_invalid';
    END IF;
    IF NEW."createdByUserId" = NEW."confirmedByUserId" THEN
      RAISE EXCEPTION 'fund_movement_relationship_sod_invalid';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_fund_movement_lifecycle() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.guard_fund_movement_leg_immutable() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.guard_fund_movement_relationship_immutable() FROM PUBLIC;

-- ============================================================================
-- 2. CompanyHistoryExpenseBatch
-- ============================================================================

ALTER TABLE public."CompanyHistoryExpenseBatch"
  ADD COLUMN IF NOT EXISTS "status" TEXT NOT NULL DEFAULT 'under_review',
  ADD COLUMN IF NOT EXISTS "withdrawnAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "withdrawnByUserId" TEXT,
  ADD COLUMN IF NOT EXISTS "withdrawReason" TEXT,
  ADD COLUMN IF NOT EXISTS "abandonedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "abandonedByUserId" TEXT,
  ADD COLUMN IF NOT EXISTS "abandonReason" TEXT;

DO $history_expense_batch_fks$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint
    WHERE connamespace = 'public'::regnamespace
      AND conname = 'CompanyHistoryExpenseBatch_withdrawn_by_fkey'
  ) THEN
    ALTER TABLE public."CompanyHistoryExpenseBatch"
      ADD CONSTRAINT "CompanyHistoryExpenseBatch_withdrawn_by_fkey"
      FOREIGN KEY ("withdrawnByUserId") REFERENCES public."User"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint
    WHERE connamespace = 'public'::regnamespace
      AND conname = 'CompanyHistoryExpenseBatch_abandoned_by_fkey'
  ) THEN
    ALTER TABLE public."CompanyHistoryExpenseBatch"
      ADD CONSTRAINT "CompanyHistoryExpenseBatch_abandoned_by_fkey"
      FOREIGN KEY ("abandonedByUserId") REFERENCES public."User"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END;
$history_expense_batch_fks$;

CREATE INDEX IF NOT EXISTS "CompanyHistoryExpenseBatch_company_status_idx"
  ON public."CompanyHistoryExpenseBatch"("companyEntityId", "status", "createdAt");

-- Drop lifecycle trigger & check before idempotent backfill (for clean double-apply).
DROP TRIGGER IF EXISTS "CompanyHistoryExpenseBatch_lifecycle_guard"
  ON public."CompanyHistoryExpenseBatch";
ALTER TABLE public."CompanyHistoryExpenseBatch"
  DROP CONSTRAINT IF EXISTS "CompanyHistoryExpenseBatch_lifecycle_check";

WITH row_stats AS (
  SELECT
    r."batchId",
    count(*) FILTER (WHERE r."reviewStatus" IN ('pending', 'verified')) AS remaining_cnt,
    bool_and(r."reviewStatus" = 'pending') AS all_pending
  FROM public."CompanyHistoryExpenseRow" r
  GROUP BY r."batchId"
),
latest_lifecycle AS (
  SELECT DISTINCT ON (al."businessId")
    al."businessId",
    al."action",
    al."actorUserId",
    al."createdAt",
    NULLIF(btrim(al."metadata"->>'reason'), '') AS reason
  FROM public."AuditLog" al
  WHERE al."businessType" = 'company_history_expense_batch'
    AND al."action" IN (
      'company_history_expense.withdraw',
      'company_history_expense.resubmit',
      'company_history_expense.abandon'
    )
    AND al."businessId" IS NOT NULL
  ORDER BY
    al."businessId",
    al."createdAt" DESC,
    CASE
      WHEN al."metadata"->>'previousRevision' ~ '^-?[0-9]+(\.[0-9]+)?$'
        THEN (al."metadata"->>'previousRevision')::NUMERIC
      ELSE -1
    END DESC,
    CASE al."action"
      WHEN 'company_history_expense.abandon' THEN 3
      WHEN 'company_history_expense.resubmit' THEN 2
      WHEN 'company_history_expense.withdraw' THEN 1
      ELSE 0
    END DESC,
    al."id" DESC
),
computed AS (
  SELECT
    b."id",
    CASE
      WHEN b."activatedAt" IS NOT NULL THEN
        CASE WHEN COALESCE(rs.remaining_cnt, 0) > 0 THEN 'partially_activated' ELSE 'activated' END
      WHEN ll."action" = 'company_history_expense.abandon'
        AND b."confirmedAt" IS NULL
        AND b."confirmedRevision" IS NULL
        AND COALESCE(rs.all_pending, true)
        THEN 'abandoned'
      WHEN ll."action" = 'company_history_expense.withdraw'
        AND b."confirmedAt" IS NULL
        AND b."confirmedRevision" IS NULL
        AND COALESCE(rs.all_pending, true)
        THEN 'draft'
      ELSE 'under_review'
    END AS target_status,
    ll."createdAt" AS latest_at,
    COALESCE(
      (SELECT u."id" FROM public."User" u WHERE u."id" = NULLIF(btrim(ll."actorUserId"), '')),
      (SELECT u."id" FROM public."User" u WHERE u."id" = NULLIF(btrim(b."createdByUserId"), ''))
    ) AS latest_actor_id,
    ll.reason AS latest_reason
  FROM public."CompanyHistoryExpenseBatch" b
  LEFT JOIN row_stats rs ON rs."batchId" = b."id"
  LEFT JOIN latest_lifecycle ll ON ll."businessId" = b."id"
)
UPDATE public."CompanyHistoryExpenseBatch" b
SET
  "status" = c.target_status,
  "withdrawnAt" = CASE
    WHEN c.target_status = 'draft' THEN COALESCE(b."withdrawnAt", c.latest_at)
    ELSE b."withdrawnAt"
  END,
  "withdrawnByUserId" = CASE
    WHEN c.target_status = 'draft' THEN COALESCE(b."withdrawnByUserId", c.latest_actor_id)
    ELSE b."withdrawnByUserId"
  END,
  "withdrawReason" = CASE
    WHEN c.target_status = 'draft' THEN COALESCE(b."withdrawReason", c.latest_reason)
    ELSE b."withdrawReason"
  END,
  "abandonedAt" = CASE
    WHEN c.target_status = 'abandoned' THEN COALESCE(b."abandonedAt", c.latest_at)
    ELSE b."abandonedAt"
  END,
  "abandonedByUserId" = CASE
    WHEN c.target_status = 'abandoned' THEN COALESCE(b."abandonedByUserId", c.latest_actor_id)
    ELSE b."abandonedByUserId"
  END,
  "abandonReason" = CASE
    WHEN c.target_status = 'abandoned' THEN COALESCE(b."abandonReason", c.latest_reason)
    ELSE b."abandonReason"
  END
FROM computed c
WHERE b."id" = c."id"
  AND b."status" <> 'abandoned'
  AND (
    b."status" IS DISTINCT FROM c.target_status
    OR (c.target_status = 'draft' AND b."withdrawnAt" IS NULL)
    OR (c.target_status = 'abandoned' AND b."abandonedAt" IS NULL)
  );

ALTER TABLE public."CompanyHistoryExpenseBatch"
  DROP CONSTRAINT IF EXISTS "CompanyHistoryExpenseBatch_status_check",
  ADD CONSTRAINT "CompanyHistoryExpenseBatch_status_check"
    CHECK ("status" IN ('draft', 'under_review', 'partially_activated', 'activated', 'abandoned')),
  DROP CONSTRAINT IF EXISTS "CompanyHistoryExpenseBatch_lifecycle_check",
  ADD CONSTRAINT "CompanyHistoryExpenseBatch_lifecycle_check"
    CHECK (
      ("status" = 'draft'
        AND "activatedAt" IS NULL
        AND "confirmedAt" IS NULL
        AND "confirmedRevision" IS NULL
        AND "abandonedAt" IS NULL
        AND "abandonedByUserId" IS NULL
        AND "abandonReason" IS NULL)
      OR ("status" = 'under_review'
        AND "activatedAt" IS NULL
        AND "abandonedAt" IS NULL
        AND "abandonedByUserId" IS NULL
        AND "abandonReason" IS NULL)
      OR ("status" IN ('partially_activated', 'activated')
        AND "activatedAt" IS NOT NULL
        AND "abandonedAt" IS NULL
        AND "abandonedByUserId" IS NULL
        AND "abandonReason" IS NULL)
      OR ("status" = 'abandoned'
        AND "activatedAt" IS NULL
        AND "confirmedAt" IS NULL
        AND "confirmedRevision" IS NULL
        AND "abandonedAt" IS NOT NULL
        AND NULLIF(btrim(COALESCE("abandonedByUserId", '')), '') IS NOT NULL)
    );

CREATE OR REPLACE FUNCTION public.jg_company_history_expense_batch_lifecycle()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF OLD."status" = 'abandoned' THEN
    RAISE EXCEPTION 'company_history_expense_batch_abandoned_immutable' USING ERRCODE = '23514';
  END IF;

  IF NOT (
    (OLD."status" = 'draft' AND NEW."status" IN ('draft', 'under_review', 'abandoned'))
    OR (OLD."status" = 'under_review' AND NEW."status" IN ('under_review', 'draft', 'partially_activated', 'activated'))
    OR (OLD."status" = 'partially_activated' AND NEW."status" IN ('partially_activated', 'activated'))
    OR (OLD."status" = 'activated' AND NEW."status" IN ('activated', 'partially_activated'))
  ) THEN
    RAISE EXCEPTION 'company_history_expense_batch_invalid_transition' USING ERRCODE = '23514';
  END IF;

  IF OLD."status" = 'under_review' AND NEW."status" = 'draft' THEN
    IF OLD."activatedAt" IS NOT NULL
       OR OLD."confirmedAt" IS NOT NULL
       OR OLD."confirmedRevision" IS NOT NULL
       OR EXISTS (
         SELECT 1
         FROM public."CompanyHistoryExpenseRow" r
         WHERE r."batchId" = OLD."id"
           AND r."reviewStatus" <> 'pending'
       ) THEN
      RAISE EXCEPTION 'company_history_expense_batch_cannot_withdraw_reviewed' USING ERRCODE = '23514';
    END IF;
  END IF;

  IF NEW."status" = 'abandoned' THEN
    IF OLD."activatedAt" IS NOT NULL
       OR OLD."confirmedAt" IS NOT NULL
       OR OLD."confirmedRevision" IS NOT NULL
       OR EXISTS (
         SELECT 1
         FROM public."CompanyHistoryExpenseRow" r
         WHERE r."batchId" = OLD."id"
           AND r."reviewStatus" <> 'pending'
       ) THEN
      RAISE EXCEPTION 'company_history_expense_batch_cannot_abandon_reviewed' USING ERRCODE = '23514';
    END IF;
  END IF;

  IF NEW."status" IN ('partially_activated', 'activated') AND NEW."activatedAt" IS NULL THEN
    RAISE EXCEPTION 'company_history_expense_batch_activation_required' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "CompanyHistoryExpenseBatch_lifecycle_guard"
BEFORE UPDATE ON public."CompanyHistoryExpenseBatch"
FOR EACH ROW EXECUTE FUNCTION public.jg_company_history_expense_batch_lifecycle();

CREATE OR REPLACE FUNCTION public.jg_company_history_expense_row_batch_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  batch_status TEXT;
BEGIN
  SELECT b."status"
  INTO batch_status
  FROM public."CompanyHistoryExpenseBatch" b
  WHERE b."id" = NEW."batchId"
  FOR KEY SHARE;

  IF batch_status = 'abandoned' THEN
    RAISE EXCEPTION 'company_history_expense_batch_abandoned_immutable' USING ERRCODE = '23514';
  END IF;

  IF batch_status = 'draft' AND NEW."reviewStatus" <> 'pending' THEN
    RAISE EXCEPTION 'company_history_expense_batch_draft_cannot_review' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS "CompanyHistoryExpenseRow_batch_status_guard"
  ON public."CompanyHistoryExpenseRow";
CREATE TRIGGER "CompanyHistoryExpenseRow_batch_status_guard"
BEFORE INSERT OR UPDATE ON public."CompanyHistoryExpenseRow"
FOR EACH ROW EXECUTE FUNCTION public.jg_company_history_expense_row_batch_guard();

REVOKE ALL ON FUNCTION public.jg_company_history_expense_batch_lifecycle() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.jg_company_history_expense_row_batch_guard() FROM PUBLIC;

-- ============================================================================
-- 3. PublicCashHandover (Task407-safe: zero UPDATE needed by jg_task01_runtime)
-- ============================================================================

ALTER TABLE public."PublicCashHandover"
  ADD COLUMN IF NOT EXISTS "status" TEXT NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS "withdrawnAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "withdrawnByUserId" TEXT,
  ADD COLUMN IF NOT EXISTS "withdrawReason" TEXT;

DO $public_cash_handover_fk$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint
    WHERE connamespace = 'public'::regnamespace
      AND conname = 'PublicCashHandover_withdrawn_by_fkey'
  ) THEN
    ALTER TABLE public."PublicCashHandover"
      ADD CONSTRAINT "PublicCashHandover_withdrawn_by_fkey"
      FOREIGN KEY ("withdrawnByUserId") REFERENCES public."User"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END;
$public_cash_handover_fk$;

ALTER TABLE public."PublicCashHandover"
  DROP CONSTRAINT IF EXISTS "PublicCashHandover_status_check",
  ADD CONSTRAINT "PublicCashHandover_status_check"
    CHECK ("status" IN ('pending', 'confirmed', 'awaiting_reconciliation', 'withdrawn', 'superseded')),
  DROP CONSTRAINT IF EXISTS "PublicCashHandover_withdraw_audit_check",
  ADD CONSTRAINT "PublicCashHandover_withdraw_audit_check"
    CHECK (
      ("status" = 'withdrawn'
        AND "withdrawnAt" IS NOT NULL
        AND NULLIF(btrim(COALESCE("withdrawnByUserId", '')), '') IS NOT NULL)
      OR ("status" <> 'withdrawn'
        AND "withdrawnAt" IS NULL
        AND "withdrawnByUserId" IS NULL
        AND "withdrawReason" IS NULL)
    );

CREATE INDEX IF NOT EXISTS "PublicCashHandover_account_status_idx"
  ON public."PublicCashHandover"("accountId", "status", "startedRevision");

CREATE OR REPLACE FUNCTION public.jg_cash_handover_insert()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW."status" IS DISTINCT FROM 'pending'
     OR NEW."withdrawnAt" IS NOT NULL
     OR NEW."withdrawnByUserId" IS NOT NULL
     OR NEW."withdrawReason" IS NOT NULL THEN
    RAISE EXCEPTION 'Public cash handover must start in pending status' USING ERRCODE = '23514';
  END IF;
  PERFORM 1 FROM public."RegisteredFundAccount" a
  JOIN public."PublicCashCustody" c ON c."accountId" = a."id"
  WHERE a."id" = NEW."accountId" AND a."kind" = 'public_cash'
    AND c."currentCustodianId" = NEW."fromCustodianId" AND a."writeRevision" = NEW."startedRevision"
  FOR UPDATE OF a;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Public cash handover does not match current custody' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

-- Keep `public.jg_cash_handover_readonly()` intact for `PublicCashHandoverReceipt_immutable`.
CREATE OR REPLACE FUNCTION public.jg_cash_handover_lifecycle_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Public cash handover history is immutable' USING ERRCODE = '23514';
  END IF;

  IF (
    NEW."id",
    NEW."accountId",
    NEW."fromCustodianId",
    NEW."toCustodianId",
    NEW."startedByUserId",
    NEW."startedRevision",
    NEW."deliveredYuan",
    NEW."expectedBalanceYuan",
    NEW."evidenceReference",
    NEW."idempotencyKey",
    NEW."payloadFingerprint",
    NEW."createdAt"
  ) IS DISTINCT FROM (
    OLD."id",
    OLD."accountId",
    OLD."fromCustodianId",
    OLD."toCustodianId",
    OLD."startedByUserId",
    OLD."startedRevision",
    OLD."deliveredYuan",
    OLD."expectedBalanceYuan",
    OLD."evidenceReference",
    OLD."idempotencyKey",
    OLD."payloadFingerprint",
    OLD."createdAt"
  ) THEN
    RAISE EXCEPTION 'Public cash handover history is immutable' USING ERRCODE = '23514';
  END IF;

  IF OLD."status" <> 'pending' THEN
    RAISE EXCEPTION 'Public cash handover history is immutable' USING ERRCODE = '23514';
  END IF;

  IF NEW."status" = 'confirmed' THEN
    IF NEW."withdrawnAt" IS NOT NULL
       OR NEW."withdrawnByUserId" IS NOT NULL
       OR NEW."withdrawReason" IS NOT NULL
       OR NOT EXISTS (
         SELECT 1
         FROM public."PublicCashHandoverReceipt" r
         WHERE r."handoverId" = OLD."id"
           AND (r."discrepancyYuan" IS NULL OR r."discrepancyYuan" = 0)
           AND r."amountReceivedYuan" = OLD."deliveredYuan"
       ) THEN
      RAISE EXCEPTION 'Public cash handover history is immutable' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW."status" = 'awaiting_reconciliation' THEN
    IF NEW."withdrawnAt" IS NOT NULL
       OR NEW."withdrawnByUserId" IS NOT NULL
       OR NEW."withdrawReason" IS NOT NULL
       OR NOT EXISTS (
         SELECT 1
         FROM public."PublicCashHandoverReceipt" r
         WHERE r."handoverId" = OLD."id"
           AND NOT (
             (r."discrepancyYuan" IS NULL OR r."discrepancyYuan" = 0)
             AND r."amountReceivedYuan" = OLD."deliveredYuan"
           )
       ) THEN
      RAISE EXCEPTION 'Public cash handover history is immutable' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW."status" = 'withdrawn' THEN
    IF NEW."withdrawnAt" IS NULL
       OR NEW."withdrawnByUserId" IS DISTINCT FROM OLD."startedByUserId"
       OR EXISTS (
         SELECT 1
         FROM public."PublicCashHandoverReceipt" r
         WHERE r."handoverId" = OLD."id"
       ) THEN
      RAISE EXCEPTION 'Public cash handover history is immutable' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW."status" = 'superseded' THEN
    IF NEW."withdrawnAt" IS NOT NULL
       OR NEW."withdrawnByUserId" IS NOT NULL
       OR NEW."withdrawReason" IS NOT NULL
       OR EXISTS (
         SELECT 1
         FROM public."PublicCashHandoverReceipt" r
         WHERE r."handoverId" = OLD."id"
       )
       OR NOT EXISTS (
         SELECT 1
         FROM public."RegisteredFundAccount" a
         LEFT JOIN public."PublicCashCustody" c ON c."accountId" = a."id"
         WHERE a."id" = OLD."accountId"
           AND (
             (
               NULLIF(to_jsonb(a)->>'writeRevision', '') IS NOT NULL
               AND (to_jsonb(a)->>'writeRevision')::INTEGER <> OLD."startedRevision"
             )
             OR c."currentCustodianId" IS DISTINCT FROM OLD."fromCustodianId"
           )
       ) THEN
      RAISE EXCEPTION 'Public cash handover history is immutable' USING ERRCODE = '23514';
    END IF;
  ELSE
    RAISE EXCEPTION 'Public cash handover history is immutable' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS "PublicCashHandover_immutable" ON public."PublicCashHandover";
CREATE TRIGGER "PublicCashHandover_immutable"
BEFORE UPDATE OR DELETE ON public."PublicCashHandover"
FOR EACH ROW EXECUTE FUNCTION public.jg_cash_handover_lifecycle_guard();

CREATE OR REPLACE FUNCTION public.jg_cash_handover_receipt_insert()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  PERFORM 1 FROM public."PublicCashHandover" h
  JOIN public."RegisteredFundAccount" a ON a."id" = h."accountId"
  JOIN public."PublicCashCustody" c ON c."accountId" = a."id"
  WHERE h."id" = NEW."handoverId"
    AND h."status" = 'pending'
    AND a."kind" = 'public_cash'
    AND h."toCustodianId" = NEW."confirmedByUserId"
    AND c."currentCustodianId" = h."fromCustodianId"
    AND a."writeRevision" = h."startedRevision"
    AND NEW."discrepancyYuan" IS NOT DISTINCT FROM NEW."amountReceivedYuan" - h."expectedBalanceYuan"
  FOR UPDATE OF a;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Public cash handover receipt does not match current custody and count' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.jg_cash_handover_sync_on_receipt()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  UPDATE public."PublicCashHandover"
  SET "status" = CASE
    WHEN (NEW."discrepancyYuan" IS NULL OR NEW."discrepancyYuan" = 0)
      AND NEW."amountReceivedYuan" = "deliveredYuan"
    THEN 'confirmed'
    ELSE 'awaiting_reconciliation'
  END
  WHERE "id" = NEW."handoverId"
    AND "status" = 'pending';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Public cash handover receipt does not match current custody and count' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS "PublicCashHandoverReceipt_sync_handover_status"
  ON public."PublicCashHandoverReceipt";
CREATE TRIGGER "PublicCashHandoverReceipt_sync_handover_status"
AFTER INSERT ON public."PublicCashHandoverReceipt"
FOR EACH ROW EXECUTE FUNCTION public.jg_cash_handover_sync_on_receipt();

CREATE OR REPLACE FUNCTION public.jg_cash_handover_supersede_on_revision()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_old_rev INTEGER;
  v_new_rev INTEGER;
BEGIN
  IF NEW."kind" = 'public_cash' THEN
    v_old_rev := NULLIF(to_jsonb(OLD)->>'writeRevision', '')::INTEGER;
    v_new_rev := NULLIF(to_jsonb(NEW)->>'writeRevision', '')::INTEGER;
    IF v_old_rev IS NOT NULL AND v_new_rev IS NOT NULL AND v_new_rev > v_old_rev THEN
      UPDATE public."PublicCashHandover"
      SET "status" = 'superseded'
      WHERE "accountId" = NEW."id"
        AND "status" = 'pending'
        AND "startedRevision" < v_new_rev;
    END IF;
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS "RegisteredFundAccount_supersede_cash_handover"
  ON public."RegisteredFundAccount";
CREATE TRIGGER "RegisteredFundAccount_supersede_cash_handover"
AFTER UPDATE ON public."RegisteredFundAccount"
FOR EACH ROW EXECUTE FUNCTION public.jg_cash_handover_supersede_on_revision();

REVOKE ALL ON FUNCTION public.jg_cash_handover_insert() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.jg_cash_handover_lifecycle_guard() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.jg_cash_handover_receipt_insert() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.jg_cash_handover_sync_on_receipt() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.jg_cash_handover_supersede_on_revision() FROM PUBLIC;

-- Idempotent backfill for PublicCashHandover (runs through `jg_cash_handover_lifecycle_guard()`).
-- 3a. Rows with receipts -> `confirmed` or `awaiting_reconciliation` (with null-discrepancy fix).
UPDATE public."PublicCashHandover" h
SET "status" = CASE
  WHEN (r."discrepancyYuan" IS NULL OR r."discrepancyYuan" = 0)
    AND r."amountReceivedYuan" = h."deliveredYuan"
  THEN 'confirmed'
  ELSE 'awaiting_reconciliation'
END
FROM public."PublicCashHandoverReceipt" r
WHERE r."handoverId" = h."id"
  AND h."status" = 'pending';

-- 3b. Remaining pending rows with withdraw audit -> `withdrawn`.
UPDATE public."PublicCashHandover" h
SET
  "status" = 'withdrawn',
  "withdrawnAt" = w."createdAt",
  "withdrawnByUserId" = h."startedByUserId",
  "withdrawReason" = NULLIF(btrim(w."metadata"->>'reason'), '')
FROM (
  SELECT DISTINCT ON ("businessId")
    "businessId",
    "actorUserId",
    "createdAt",
    "metadata"
  FROM public."AuditLog"
  WHERE "businessType" = 'public_cash_handover'
    AND "action" = 'fund_account.cash_handover.withdraw'
    AND "businessId" IS NOT NULL
  ORDER BY "businessId", "createdAt" DESC, "id" DESC
) w
WHERE h."id" = w."businessId"
  AND h."status" = 'pending'
  AND NOT EXISTS (
    SELECT 1 FROM public."PublicCashHandoverReceipt" r WHERE r."handoverId" = h."id"
  );

-- 3c. Remaining pending rows whose account revision or custodian moved on -> `superseded`.
UPDATE public."PublicCashHandover" h
SET "status" = 'superseded'
FROM public."RegisteredFundAccount" a
LEFT JOIN public."PublicCashCustody" c ON c."accountId" = a."id"
WHERE a."id" = h."accountId"
  AND h."status" = 'pending'
  AND NOT EXISTS (
    SELECT 1 FROM public."PublicCashHandoverReceipt" r WHERE r."handoverId" = h."id"
  )
  AND (
    (
      NULLIF(to_jsonb(a)->>'writeRevision', '') IS NOT NULL
      AND (to_jsonb(a)->>'writeRevision')::INTEGER <> h."startedRevision"
    )
    OR c."currentCustodianId" IS DISTINCT FROM h."fromCustodianId"
  );

-- ============================================================================
-- 4. ProjectCloseDecisionSubmission
-- ============================================================================

ALTER TABLE public."ProjectCloseDecisionSubmission"
  ADD COLUMN IF NOT EXISTS "status" TEXT NOT NULL DEFAULT 'submitted',
  ADD COLUMN IF NOT EXISTS "withdrawnAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "withdrawnByUserId" TEXT,
  ADD COLUMN IF NOT EXISTS "withdrawReason" TEXT;

DO $project_close_submission_fk$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint
    WHERE connamespace = 'public'::regnamespace
      AND conname = 'ProjectCloseDecisionSubmission_withdrawn_by_fkey'
  ) THEN
    ALTER TABLE public."ProjectCloseDecisionSubmission"
      ADD CONSTRAINT "ProjectCloseDecisionSubmission_withdrawn_by_fkey"
      FOREIGN KEY ("withdrawnByUserId") REFERENCES public."User"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END;
$project_close_submission_fk$;

ALTER TABLE public."ProjectCloseDecisionSubmission"
  DROP CONSTRAINT IF EXISTS "ProjectCloseDecisionSubmission_status_check",
  ADD CONSTRAINT "ProjectCloseDecisionSubmission_status_check"
    CHECK ("status" IN ('submitted', 'withdrawn', 'confirmed')),
  DROP CONSTRAINT IF EXISTS "ProjectCloseDecisionSubmission_withdraw_audit_check",
  ADD CONSTRAINT "ProjectCloseDecisionSubmission_withdraw_audit_check"
    CHECK (
      ("status" = 'withdrawn'
        AND "withdrawnAt" IS NOT NULL
        AND NULLIF(btrim(COALESCE("withdrawnByUserId", '')), '') IS NOT NULL)
      OR ("status" <> 'withdrawn'
        AND "withdrawnAt" IS NULL
        AND "withdrawnByUserId" IS NULL
        AND "withdrawReason" IS NULL)
    );

CREATE INDEX IF NOT EXISTS "ProjectCloseDecisionSubmission_project_kind_status_idx"
  ON public."ProjectCloseDecisionSubmission"("projectId", "decisionKind", "status", "revision");

CREATE OR REPLACE FUNCTION public."pol109_validate_decision_submission_lineage"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  latest_id TEXT;
  latest_revision INTEGER;
  expected_prerequisites TEXT[];
  current_profit_stage_id TEXT;
  current_profit_stage_status TEXT;
  current_profit_confirmation_id TEXT;
BEGIN
  IF NEW."status" IS DISTINCT FROM 'submitted'
     OR NEW."withdrawnAt" IS NOT NULL
     OR NEW."withdrawnByUserId" IS NOT NULL
     OR NEW."withdrawReason" IS NOT NULL THEN
    RAISE EXCEPTION 'POL-109 new decision submission must start in submitted status' USING ERRCODE = '23514';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(
    'pol109-decision-submission:' || NEW."projectId" || ':' || NEW."decisionKind", 0
  ));
  SELECT s."id", s."revision" INTO latest_id, latest_revision
  FROM public."ProjectCloseDecisionSubmission" s
  WHERE s."projectId" = NEW."projectId" AND s."decisionKind" = NEW."decisionKind"
  ORDER BY s."revision" DESC LIMIT 1;
  IF latest_revision IS NULL THEN
    IF NEW."revision" <> 1 OR NEW."previousSubmissionId" IS NOT NULL THEN
      RAISE EXCEPTION 'POL-109 first decision submission revision must start at one' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW."revision" <> latest_revision + 1
     OR NEW."previousSubmissionId" IS DISTINCT FROM latest_id THEN
    RAISE EXCEPTION 'POL-109 decision submission lineage is not contiguous' USING ERRCODE = '23514';
  END IF;
  IF NEW."decisionKind" = 'final_profit' THEN
    SELECT array_agg(current_stage."id" ORDER BY current_stage.stage_order)
      INTO expected_prerequisites
    FROM (
      SELECT DISTINCT ON (v."stageKey") v."id",
        CASE v."stageKey"
          WHEN 'construction_completed' THEN 1
          WHEN 'owner_settlement_completed' THEN 2
          WHEN 'downstream_cost_confirmed' THEN 3
          WHEN 'tax_and_enterprise_clearing_completed' THEN 4
        END AS stage_order,
        v."status"
      FROM public."ProjectCloseStageVersion" v
      WHERE v."projectId" = NEW."projectId"
        AND v."stageKey" IN (
          'construction_completed', 'owner_settlement_completed',
          'downstream_cost_confirmed', 'tax_and_enterprise_clearing_completed'
        )
      ORDER BY v."stageKey", v."revision" DESC
    ) current_stage
    WHERE current_stage."status" = 'completed';
    IF COALESCE(array_length(expected_prerequisites, 1), 0) <> 4
       OR NEW."prerequisiteStageVersionIds" <> to_jsonb(expected_prerequisites) THEN
      RAISE EXCEPTION 'POL-109 final profit submission prerequisites are not exact' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW."decisionKind" = 'distribution' THEN
    SELECT v."id", v."status" INTO current_profit_stage_id, current_profit_stage_status
    FROM public."ProjectCloseStageVersion" v
    WHERE v."projectId" = NEW."projectId"
      AND v."stageKey" = 'final_profit_confirmed'
    ORDER BY v."revision" DESC LIMIT 1;
    SELECT c."id" INTO current_profit_confirmation_id
    FROM public."ProjectCloseProfitConfirmation" c
    WHERE c."projectId" = NEW."projectId"
      AND c."stageVersionId" = current_profit_stage_id
    ORDER BY c."revision" DESC LIMIT 1;
    IF current_profit_stage_status IS DISTINCT FROM 'completed'
       OR NEW."profitStageVersionId" IS DISTINCT FROM current_profit_stage_id
       OR NEW."profitConfirmationId" IS DISTINCT FROM current_profit_confirmation_id THEN
      RAISE EXCEPTION 'POL-109 distribution submission profit basis is stale' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

-- Dedicated lifecycle guard for ProjectCloseDecisionSubmission; `pol109_immutable_history_guard()`
-- remains untouched for all other 10 POL-109 immutable history tables.
CREATE OR REPLACE FUNCTION public."pol109_decision_submission_lifecycle_guard"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'POL-109 immutable history cannot be changed' USING ERRCODE = '55000';
  END IF;

  IF (
    NEW."id",
    NEW."projectId",
    NEW."decisionKind",
    NEW."revision",
    NEW."previousSubmissionId",
    NEW."prerequisiteStageVersionIds",
    NEW."profitConfirmationId",
    NEW."profitStageVersionId",
    NEW."projectionReadAt",
    NEW."projectionCutoffAt",
    NEW."projectionFingerprint",
    NEW."amountSnapshot",
    NEW."stateSnapshot",
    NEW."participantsSnapshot",
    NEW."proposalSnapshot",
    NEW."basisSnapshot",
    NEW."preparedByUserId",
    NEW."preparedAt",
    NEW."submittedByUserId",
    NEW."submittedAt",
    NEW."idempotencyKey",
    NEW."payloadFingerprint",
    NEW."createdAt"
  ) IS DISTINCT FROM (
    OLD."id",
    OLD."projectId",
    OLD."decisionKind",
    OLD."revision",
    OLD."previousSubmissionId",
    OLD."prerequisiteStageVersionIds",
    OLD."profitConfirmationId",
    OLD."profitStageVersionId",
    OLD."projectionReadAt",
    OLD."projectionCutoffAt",
    OLD."projectionFingerprint",
    OLD."amountSnapshot",
    OLD."stateSnapshot",
    OLD."participantsSnapshot",
    OLD."proposalSnapshot",
    OLD."basisSnapshot",
    OLD."preparedByUserId",
    OLD."preparedAt",
    OLD."submittedByUserId",
    OLD."submittedAt",
    OLD."idempotencyKey",
    OLD."payloadFingerprint",
    OLD."createdAt"
  ) THEN
    RAISE EXCEPTION 'POL-109 immutable history cannot be changed' USING ERRCODE = '55000';
  END IF;

  IF OLD."status" <> 'submitted' THEN
    RAISE EXCEPTION 'POL-109 immutable history cannot be changed' USING ERRCODE = '55000';
  END IF;

  IF NEW."status" = 'withdrawn' THEN
    IF NEW."withdrawnAt" IS NULL
       OR NEW."withdrawnByUserId" IS DISTINCT FROM OLD."submittedByUserId"
       OR EXISTS (
         SELECT 1 FROM public."ProjectCloseProfitConfirmation" p WHERE p."submissionId" = OLD."id"
       )
       OR EXISTS (
         SELECT 1 FROM public."ProjectCloseDistribution" d WHERE d."submissionId" = OLD."id"
       ) THEN
      RAISE EXCEPTION 'POL-109 immutable history cannot be changed' USING ERRCODE = '55000';
    END IF;
  ELSIF NEW."status" = 'confirmed' THEN
    IF NEW."withdrawnAt" IS NOT NULL
       OR NEW."withdrawnByUserId" IS NOT NULL
       OR NEW."withdrawReason" IS NOT NULL
       OR (
         NOT EXISTS (
           SELECT 1 FROM public."ProjectCloseProfitConfirmation" p WHERE p."submissionId" = OLD."id"
         )
         AND NOT EXISTS (
           SELECT 1 FROM public."ProjectCloseDistribution" d WHERE d."submissionId" = OLD."id"
         )
       ) THEN
      RAISE EXCEPTION 'POL-109 immutable history cannot be changed' USING ERRCODE = '55000';
    END IF;
  ELSE
    RAISE EXCEPTION 'POL-109 immutable history cannot be changed' USING ERRCODE = '55000';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS "ProjectCloseDecisionSubmission_immutable"
  ON public."ProjectCloseDecisionSubmission";
CREATE TRIGGER "ProjectCloseDecisionSubmission_immutable"
BEFORE UPDATE OR DELETE ON public."ProjectCloseDecisionSubmission"
FOR EACH ROW EXECUTE FUNCTION public."pol109_decision_submission_lifecycle_guard"();

-- Database-level block preventing confirmation of withdrawn or already-confirmed submissions.
CREATE OR REPLACE FUNCTION public."pol109_guard_confirmation_submission_status"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_expected_kind TEXT;
  v_status TEXT;
  v_decision_kind TEXT;
  v_project_id TEXT;
BEGIN
  IF TG_TABLE_NAME = 'ProjectCloseProfitConfirmation' THEN
    v_expected_kind := 'final_profit';
  ELSIF TG_TABLE_NAME = 'ProjectCloseDistribution' THEN
    v_expected_kind := 'distribution';
  ELSE
    RAISE EXCEPTION 'POL-109 unexpected confirmation table %', TG_TABLE_NAME USING ERRCODE = '55000';
  END IF;

  SELECT s."status", s."decisionKind", s."projectId"
    INTO v_status, v_decision_kind, v_project_id
  FROM public."ProjectCloseDecisionSubmission" s
  WHERE s."id" = NEW."submissionId"
  FOR UPDATE;

  IF NOT FOUND
     OR v_project_id IS DISTINCT FROM NEW."projectId"
     OR v_decision_kind IS DISTINCT FROM v_expected_kind
     OR v_status IS DISTINCT FROM 'submitted' THEN
    RAISE EXCEPTION 'POL-109 decision submission is withdrawn or already confirmed'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS "ProjectCloseProfitConfirmation_guard_submission_status"
  ON public."ProjectCloseProfitConfirmation";
CREATE TRIGGER "ProjectCloseProfitConfirmation_guard_submission_status"
BEFORE INSERT ON public."ProjectCloseProfitConfirmation"
FOR EACH ROW EXECUTE FUNCTION public."pol109_guard_confirmation_submission_status"();

DROP TRIGGER IF EXISTS "ProjectCloseDistribution_guard_submission_status"
  ON public."ProjectCloseDistribution";
CREATE TRIGGER "ProjectCloseDistribution_guard_submission_status"
BEFORE INSERT ON public."ProjectCloseDistribution"
FOR EACH ROW EXECUTE FUNCTION public."pol109_guard_confirmation_submission_status"();

-- Auto-mark decision submission `confirmed` on confirmation/distribution INSERT.
CREATE OR REPLACE FUNCTION public."pol109_mark_submission_confirmed"()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  UPDATE public."ProjectCloseDecisionSubmission"
  SET "status" = 'confirmed'
  WHERE "id" = NEW."submissionId"
    AND "status" = 'submitted';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'POL-109 decision submission is withdrawn or already confirmed'
      USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS "ProjectCloseProfitConfirmation_mark_submission_confirmed"
  ON public."ProjectCloseProfitConfirmation";
CREATE TRIGGER "ProjectCloseProfitConfirmation_mark_submission_confirmed"
AFTER INSERT ON public."ProjectCloseProfitConfirmation"
FOR EACH ROW EXECUTE FUNCTION public."pol109_mark_submission_confirmed"();

DROP TRIGGER IF EXISTS "ProjectCloseDistribution_mark_submission_confirmed"
  ON public."ProjectCloseDistribution";
CREATE TRIGGER "ProjectCloseDistribution_mark_submission_confirmed"
AFTER INSERT ON public."ProjectCloseDistribution"
FOR EACH ROW EXECUTE FUNCTION public."pol109_mark_submission_confirmed"();

-- Belt-and-suspenders: require `s."status" = 'confirmed'` in stage completion validation.
CREATE OR REPLACE FUNCTION public."pol109_validate_stage_completion"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  stage_order TEXT[] := ARRAY[
    'construction_completed',
    'owner_settlement_completed',
    'downstream_cost_confirmed',
    'tax_and_enterprise_clearing_completed',
    'final_profit_confirmed',
    'profit_distribution_completed',
    'project_funds_cleared'
  ];
  current_position INTEGER;
  required_stage TEXT;
  latest_status TEXT;
  latest_id TEXT;
  linked_count INTEGER;
  prerequisite_count INTEGER;
BEGIN
  IF NEW."status" <> 'completed' THEN
    RETURN NULL;
  END IF;
  current_position := array_position(stage_order, NEW."stageKey");
  SELECT count(*)::INTEGER INTO prerequisite_count
  FROM jsonb_array_elements_text(NEW."prerequisiteStageVersionIds");
  IF prerequisite_count <> current_position - 1 THEN
    RAISE EXCEPTION 'POL-109 prerequisite stage snapshot is not exact' USING ERRCODE = '23514';
  END IF;
  IF current_position > 1 THEN
    FOREACH required_stage IN ARRAY stage_order[1:current_position - 1]
    LOOP
      SELECT v."id", v."status" INTO latest_id, latest_status
      FROM public."ProjectCloseStageVersion" v
      WHERE v."projectId" = NEW."projectId" AND v."stageKey" = required_stage
      ORDER BY v."revision" DESC
      LIMIT 1;
      IF latest_status IS DISTINCT FROM 'completed'
         OR NOT (NEW."prerequisiteStageVersionIds" ? latest_id) THEN
        RAISE EXCEPTION 'POL-109 prerequisite stage is not completed' USING ERRCODE = '23514';
      END IF;
    END LOOP;
  END IF;
  IF NEW."stageKey" = 'downstream_cost_confirmed' THEN
    SELECT count(*) INTO linked_count
    FROM public."ProjectCloseStageAttestationLink" l
    JOIN public."ProjectCloseProfessionalAttestation" a ON a."id" = l."attestationId"
    WHERE l."stageVersionId" = NEW."id"
      AND a."projectId" = NEW."projectId"
      AND a."projectionFingerprint" = NEW."projectionFingerprint"
      AND l."specialty" = a."specialty";
    IF linked_count <> 2 THEN
      RAISE EXCEPTION 'POL-109 downstream cost requires contract and finance attestations' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW."stageKey" = 'final_profit_confirmed' THEN
    IF NOT EXISTS (
      SELECT 1 FROM public."ProjectCloseProfitConfirmation" p
      JOIN public."ProjectCloseDecisionSubmission" s ON s."id" = p."submissionId"
      WHERE p."stageVersionId" = NEW."id" AND p."projectId" = NEW."projectId"
        AND p."projectionFingerprint" = NEW."projectionFingerprint"
        AND s."projectId" = NEW."projectId" AND s."decisionKind" = 'final_profit'
        AND s."status" = 'confirmed'
        AND s."projectionFingerprint" = NEW."projectionFingerprint"
        AND s."prerequisiteStageVersionIds" = NEW."prerequisiteStageVersionIds"
    ) THEN
      RAISE EXCEPTION 'POL-109 final profit stage requires confirmation' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW."stageKey" = 'profit_distribution_completed' THEN
    IF NOT EXISTS (
      SELECT 1 FROM public."ProjectCloseDistribution" d
      JOIN public."ProjectCloseDecisionSubmission" s ON s."id" = d."submissionId"
      WHERE d."stageVersionId" = NEW."id" AND d."projectId" = NEW."projectId"
        AND d."projectionFingerprint" = NEW."projectionFingerprint"
        AND s."projectId" = NEW."projectId" AND s."decisionKind" = 'distribution'
        AND s."status" = 'confirmed'
        AND s."projectionFingerprint" = NEW."projectionFingerprint"
        AND s."profitConfirmationId" = d."profitConfirmationId"
        AND s."profitStageVersionId" = (
          SELECT p."stageVersionId" FROM public."ProjectCloseProfitConfirmation" p
          WHERE p."id" = d."profitConfirmationId" AND p."projectId" = d."projectId"
        )
    ) THEN
      RAISE EXCEPTION 'POL-109 distribution stage requires distribution version' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public."pol109_validate_decision_submission_lineage"() FROM PUBLIC;
REVOKE ALL ON FUNCTION public."pol109_decision_submission_lifecycle_guard"() FROM PUBLIC;
REVOKE ALL ON FUNCTION public."pol109_guard_confirmation_submission_status"() FROM PUBLIC;
REVOKE ALL ON FUNCTION public."pol109_mark_submission_confirmed"() FROM PUBLIC;
REVOKE ALL ON FUNCTION public."pol109_validate_stage_completion"() FROM PUBLIC;

-- Idempotent backfill for ProjectCloseDecisionSubmission (runs through lifecycle guard).
-- 4a. Submissions with confirmation/distribution -> `confirmed`.
UPDATE public."ProjectCloseDecisionSubmission" s
SET "status" = 'confirmed'
WHERE s."status" = 'submitted'
  AND (
    EXISTS (
      SELECT 1 FROM public."ProjectCloseProfitConfirmation" p WHERE p."submissionId" = s."id"
    )
    OR EXISTS (
      SELECT 1 FROM public."ProjectCloseDistribution" d WHERE d."submissionId" = s."id"
    )
  );

-- 4b. Remaining submitted rows with withdraw audit -> `withdrawn`.
UPDATE public."ProjectCloseDecisionSubmission" s
SET
  "status" = 'withdrawn',
  "withdrawnAt" = w."createdAt",
  "withdrawnByUserId" = s."submittedByUserId",
  "withdrawReason" = NULLIF(btrim(w."metadata"->>'reason'), '')
FROM (
  SELECT DISTINCT ON ("businessId")
    "businessId",
    "actorUserId",
    "createdAt",
    "metadata"
  FROM public."AuditLog"
  WHERE "businessType" = 'project_close_decision_submission'
    AND "action" = 'project_close.submission.withdraw'
    AND "businessId" IS NOT NULL
  ORDER BY "businessId", "createdAt" DESC, "id" DESC
) w
WHERE s."id" = w."businessId"
  AND s."status" = 'submitted'
  AND NOT EXISTS (
    SELECT 1 FROM public."ProjectCloseProfitConfirmation" p WHERE p."submissionId" = s."id"
  )
  AND NOT EXISTS (
    SELECT 1 FROM public."ProjectCloseDistribution" d WHERE d."submissionId" = s."id"
  );

-- ============================================================================
-- 5. Least-Privilege Grants & Post-Migration Assertions
-- ============================================================================

-- Assert both temporarily-disabled FundMovement triggers are enabled (`tgenabled = 'O'`).
DO $verify_fund_movement_triggers$
DECLARE
  enabled_count integer;
BEGIN
  SELECT count(*) INTO enabled_count
  FROM pg_catalog.pg_trigger t
  WHERE t.tgrelid = 'public."FundMovement"'::regclass
    AND NOT t.tgisinternal
    AND t.tgname IN ('FundMovement_require_write_context', 'FundMovement_insert_forces_draft')
    AND t.tgenabled = 'O';

  IF enabled_count <> 2 THEN
    RAISE EXCEPTION 'FUND_MOVEMENT_TRIGGERS_NOT_ENABLED: expected 2 enabled triggers, found %', enabled_count
      USING ERRCODE = '55000';
  END IF;
END;
$verify_fund_movement_triggers$;

REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public."PublicCashHandover" FROM PUBLIC;
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public."ProjectCloseDecisionSubmission" FROM PUBLIC;

DO $issue917_runtime_acl$
DECLARE
  owner_oid oid := current_user::regrole::oid;
  runtime_oid oid;
BEGIN
  IF has_any_column_privilege('public', 'public."PublicCashHandover"', 'UPDATE')
    OR has_table_privilege('public', 'public."PublicCashHandover"', 'DELETE')
    OR has_any_column_privilege('public', 'public."ProjectCloseDecisionSubmission"', 'UPDATE')
    OR has_table_privilege('public', 'public."ProjectCloseDecisionSubmission"', 'DELETE')
  THEN
    RAISE EXCEPTION 'PUBLIC_ISSUE917_GRANT_VERIFY_FAILED' USING ERRCODE = '55000';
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

    -- Narrow to column-scoped UPDATE only (preserving SELECT/INSERT, zero DELETE/TRUNCATE).
    REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public."PublicCashHandover" FROM jiangkong_runtime;
    GRANT UPDATE ("status", "withdrawnAt", "withdrawnByUserId", "withdrawReason")
      ON TABLE public."PublicCashHandover" TO jiangkong_runtime;

    REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public."ProjectCloseDecisionSubmission" FROM jiangkong_runtime;
    GRANT UPDATE ("status", "withdrawnAt", "withdrawnByUserId", "withdrawReason")
      ON TABLE public."ProjectCloseDecisionSubmission" TO jiangkong_runtime;

    IF NOT has_column_privilege(runtime_oid, 'public."PublicCashHandover"', 'status', 'UPDATE')
      OR NOT has_column_privilege(runtime_oid, 'public."PublicCashHandover"', 'withdrawnAt', 'UPDATE')
      OR NOT has_column_privilege(runtime_oid, 'public."PublicCashHandover"', 'withdrawnByUserId', 'UPDATE')
      OR NOT has_column_privilege(runtime_oid, 'public."PublicCashHandover"', 'withdrawReason', 'UPDATE')
      OR has_column_privilege(runtime_oid, 'public."PublicCashHandover"', 'deliveredYuan', 'UPDATE')
      OR has_table_privilege(runtime_oid, 'public."PublicCashHandover"', 'DELETE')
      OR has_table_privilege(runtime_oid, 'public."PublicCashHandover"', 'TRUNCATE')
      OR has_column_privilege(runtime_oid, 'public."PublicCashHandover"', 'status', 'UPDATE WITH GRANT OPTION')
    THEN
      RAISE EXCEPTION 'RUNTIME_ROLE_PUBLIC_CASH_HANDOVER_GRANT_VERIFY_FAILED' USING ERRCODE = '55000';
    END IF;

    IF NOT has_column_privilege(runtime_oid, 'public."ProjectCloseDecisionSubmission"', 'status', 'UPDATE')
      OR NOT has_column_privilege(runtime_oid, 'public."ProjectCloseDecisionSubmission"', 'withdrawnAt', 'UPDATE')
      OR NOT has_column_privilege(runtime_oid, 'public."ProjectCloseDecisionSubmission"', 'withdrawnByUserId', 'UPDATE')
      OR NOT has_column_privilege(runtime_oid, 'public."ProjectCloseDecisionSubmission"', 'withdrawReason', 'UPDATE')
      OR has_column_privilege(runtime_oid, 'public."ProjectCloseDecisionSubmission"', 'amountSnapshot', 'UPDATE')
      OR has_table_privilege(runtime_oid, 'public."ProjectCloseDecisionSubmission"', 'DELETE')
      OR has_table_privilege(runtime_oid, 'public."ProjectCloseDecisionSubmission"', 'TRUNCATE')
      OR has_column_privilege(runtime_oid, 'public."ProjectCloseDecisionSubmission"', 'status', 'UPDATE WITH GRANT OPTION')
    THEN
      RAISE EXCEPTION 'RUNTIME_ROLE_DECISION_SUBMISSION_GRANT_VERIFY_FAILED' USING ERRCODE = '55000';
    END IF;
  END IF;
END;
$issue917_runtime_acl$;

COMMIT;
