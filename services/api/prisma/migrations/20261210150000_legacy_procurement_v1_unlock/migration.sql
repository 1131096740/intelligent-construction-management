-- #677 Legacy procurement (V1) database guard alignment (Migration #381):
-- Non-destructive, idempotent update to align PostgreSQL triggers, CHECK constraints,
-- and partial unique indexes with the unlocked V1 general procurement & V1/V2 spot
-- procurement direct-payment / reimbursement / closure rules.
--
-- Changes:
-- 1. GeneralProcurement_request_protocol_check: allow status = 'closed' on V1 (requestProtocolVersion = 1).
-- 2. GeneralProcurement_archive_check: allow V1 closed rows to retain their 4 archive columns non-null
--    while continuing to forbid non-archived V1 rows and all V2 rows from holding archive metadata.
-- 3. guard_general_procurement_archive(): allow only the controlled V1 archived -> closed transition
--    (status = 'closed', closedAt/closedByUserId non-null, revision = OLD.revision + 1, all content &
--    archive columns immutable); continue rejecting arbitrary edits, closed-row edits, and deletes.
-- 4. guard_general_procurement_payment(): align V1 (actualPurchaseBatchId IS NULL) with V2:
--    - INSERT requires source.status = 'archived'; UPDATE allows source.status IN ('archived', 'closed');
--    - block editing or submitting a retained draft once the parent procurement is 'closed' across
--      batch, V2, and V1 branches (allowing only draft -> rejected/voided, deletions, and post-close
--      updates on already-submitted/approved claims);
--    - allow claimType IN ('incidental_expense', 'reimbursement');
--    - preserve projectId match, incidental_expense category & requestKey/fingerprint checks;
--    - remove V1 companyEntityId equality lock and V1 requestedAmountCents cap.
-- 5. guard_spot_procurement_expense_claim(): likewise block editing or submitting a retained draft
--    once the parent SpotProcurement is 'closed' (allowing only draft -> rejected/voided and updates
--    on already-submitted/approved claims).
-- 6. SpotProcurementPayment_one_current_per_procurement_non_batch: exclude direct_v2 drafts/payments
--    (COALESCE("draftOrigin", '') <> 'direct_v2') so legacy single-draft protection remains intact while
--    V1 with an unsubmitted legacy draft and multi-payment direct_v2 flows succeed without 23505 conflicts.

BEGIN;

ALTER TABLE public."GeneralProcurement"
  DROP CONSTRAINT IF EXISTS "GeneralProcurement_request_protocol_check",
  ADD CONSTRAINT "GeneralProcurement_request_protocol_check" CHECK (
    (
      "requestProtocolVersion" = 1
      AND "scope" = 'project'
      AND "projectId" IS NOT NULL
      AND "companyEntityId" IS NOT NULL
      AND "companyNameSnapshot" IS NOT NULL
      AND "requestedAmountCents" > 0
      AND "requestedAmountCents" IS NOT NULL
      AND "estimatedAmount" IS NULL
      AND "category" IN ('office_supplies','construction_tools','gifts','logistics','meals','utilities','other')
      AND "status" IN ('draft','approval_pending','returned','approved_pending_archive','archived','closed','abandoned')
    )
    OR (
      "requestProtocolVersion" = 2
      AND (
        ("scope" = 'project' AND "projectId" IS NOT NULL)
        OR ("scope" = 'company_daily' AND "projectId" IS NULL)
      )
      AND (
        ("companyEntityId" IS NULL AND "companyNameSnapshot" IS NULL)
        OR ("companyEntityId" IS NOT NULL AND "companyNameSnapshot" IS NOT NULL)
      )
      AND "requestedAmountCents" IS NULL
      AND ("estimatedAmount" IS NULL OR "estimatedAmount" >= 0)
      AND "status" IN ('draft','approval_pending','returned','approved_pending_procurement','closed','abandoned')
      AND public.jg_general_request_lines_valid("lines")
    )
  ),
  DROP CONSTRAINT IF EXISTS "GeneralProcurement_archive_check",
  ADD CONSTRAINT "GeneralProcurement_archive_check" CHECK (
    (
      "requestProtocolVersion" = 1
      AND "status" IN ('archived', 'closed')
      AND "archivedAt" IS NOT NULL
      AND "archivedByUserId" IS NOT NULL
      AND "archiveFileId" IS NOT NULL
      AND "archiveNote" IS NOT NULL
    )
    OR (
      NOT ("requestProtocolVersion" = 1 AND "status" IN ('archived', 'closed'))
      AND "archivedAt" IS NULL
      AND "archivedByUserId" IS NULL
      AND "archiveFileId" IS NULL
      AND "archiveNote" IS NULL
    )
  );

CREATE OR REPLACE FUNCTION public."guard_general_procurement_archive"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."submissions" <> '[]'::jsonb OR OLD."status" IN ('archived', 'closed') THEN
      RAISE EXCEPTION 'submitted procurement history cannot be deleted' USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD."status" = 'closed' AND NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'closed procurement cannot be changed' USING ERRCODE = '23514';
  END IF;

  IF OLD."status" = 'archived' AND NEW IS DISTINCT FROM OLD THEN
    IF OLD."requestProtocolVersion" = 1
      AND NEW."status" = 'closed'
      AND NEW."closedAt" IS NOT NULL
      AND NEW."closedByUserId" IS NOT NULL
      AND NEW."revision" = OLD."revision" + 1
      AND (
        NEW."id", NEW."code", NEW."requestKey", NEW."creationFingerprint",
        NEW."requestProtocolVersion", NEW."scope", NEW."projectId",
        NEW."companyEntityId", NEW."companyNameSnapshot",
        NEW."applicantUserId", NEW."applicantNameSnapshot",
        NEW."category", NEW."reason", NEW."requestedAmountCents",
        NEW."estimatedAmount", NEW."lines", NEW."approvalInstanceId",
        NEW."submissions", NEW."archivedByUserId", NEW."archivedAt",
        NEW."archiveFileId", NEW."archiveNote", NEW."createdAt"
      ) IS NOT DISTINCT FROM (
        OLD."id", OLD."code", OLD."requestKey", OLD."creationFingerprint",
        OLD."requestProtocolVersion", OLD."scope", OLD."projectId",
        OLD."companyEntityId", OLD."companyNameSnapshot",
        OLD."applicantUserId", OLD."applicantNameSnapshot",
        OLD."category", OLD."reason", OLD."requestedAmountCents",
        OLD."estimatedAmount", OLD."lines", OLD."approvalInstanceId",
        OLD."submissions", OLD."archivedByUserId", OLD."archivedAt",
        OLD."archiveFileId", OLD."archiveNote", OLD."createdAt"
      )
    THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'archived procurement cannot be changed' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS "GeneralProcurement_archive_guard" ON public."GeneralProcurement";
CREATE TRIGGER "GeneralProcurement_archive_guard"
  BEFORE UPDATE OR DELETE ON public."GeneralProcurement"
  FOR EACH ROW EXECUTE FUNCTION public."guard_general_procurement_archive"();

CREATE OR REPLACE FUNCTION public."guard_general_procurement_payment"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  source public."GeneralProcurement"%ROWTYPE;
  batch public."ActualPurchaseBatch"%ROWTYPE;
  batch_used NUMERIC;
  batch_refunded NUMERIC;
  next_exposure NUMERIC;
  previous_exposure NUMERIC := 0;
  active_claims CONSTANT TEXT[] := ARRAY['approval_pending','approved_pending_payment','partially_paid','paid','offset_completed'];
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW."generalProcurementId", NEW."generalProcurementRequestKey", NEW."generalProcurementFingerprint") IS DISTINCT FROM (OLD."generalProcurementId", OLD."generalProcurementRequestKey", OLD."generalProcurementFingerprint") THEN
    RAISE EXCEPTION 'procurement payment source is immutable' USING ERRCODE = '23514';
  END IF;
  IF NEW."generalProcurementId" IS NULL THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND NEW."actualPurchaseBatchId" IS DISTINCT FROM OLD."actualPurchaseBatchId" THEN
    RAISE EXCEPTION 'procurement payment batch is immutable' USING ERRCODE = '23514';
  END IF;
  IF NEW."actualPurchaseBatchId" IS NOT NULL THEN
    SELECT * INTO batch FROM public."ActualPurchaseBatch" WHERE "id" = NEW."actualPurchaseBatchId" FOR UPDATE;
    SELECT * INTO source FROM public."GeneralProcurement" WHERE "id" = NEW."generalProcurementId" FOR KEY SHARE;
    IF batch."kind" IS DISTINCT FROM 'general' OR batch."procurementId" IS DISTINCT FROM source."id"
      OR batch."status" = 'voided'
      OR source."requestProtocolVersion" IS DISTINCT FROM 2
      OR (TG_OP = 'INSERT' AND source."status" IS DISTINCT FROM 'approved_pending_procurement')
      OR (TG_OP = 'UPDATE' AND source."status" NOT IN ('approved_pending_procurement', 'closed'))
      OR (TG_OP = 'UPDATE' AND source."status" = 'closed' AND OLD."status" = 'draft' AND NEW."status" NOT IN ('rejected', 'voided'))
      OR NEW."claimType" IS DISTINCT FROM 'incidental_expense'
      OR NEW."projectId" IS DISTINCT FROM source."projectId"
      OR NEW."projectId" IS DISTINCT FROM batch."projectId"
      OR (batch."companyEntityId" IS NOT NULL AND NEW."companyEntityId" IS NOT NULL AND NEW."companyEntityId" IS DISTINCT FROM batch."companyEntityId")
      OR NEW."incidentalExpenseCategory" IS DISTINCT FROM ('procurement_' || source."category")
      OR nullif(btrim(NEW."generalProcurementRequestKey"),'') IS NULL
      OR NOT coalesce(NEW."generalProcurementFingerprint" ~ '^[a-f0-9]{64}$',false)
    THEN
      RAISE EXCEPTION 'procurement payment batch source mismatch' USING ERRCODE = '23514';
    END IF;

    next_exposure := NEW."fundedAmountCents" + CASE WHEN NEW."status" = ANY(active_claims)
      THEN greatest(NEW."requestedAmountCents" - NEW."fundedAmountCents",0) ELSE 0 END;
    IF TG_OP = 'UPDATE' THEN
      previous_exposure := OLD."fundedAmountCents" + CASE WHEN OLD."status" = ANY(active_claims)
        THEN greatest(OLD."requestedAmountCents" - OLD."fundedAmountCents",0) ELSE 0 END;
    END IF;
    IF next_exposure > previous_exposure THEN
      SELECT coalesce(sum(c."fundedAmountCents" + CASE WHEN c."status" = ANY(active_claims)
        THEN greatest(c."requestedAmountCents" - c."fundedAmountCents",0) ELSE 0 END),0)
      INTO batch_used FROM public."ExpenseClaim" c
      WHERE c."actualPurchaseBatchId" = batch."id" AND c."id" <> NEW."id";
      SELECT coalesce(sum(r."amountCents"),0) INTO batch_refunded
      FROM public."PaymentExecutionRefund" r
      JOIN public."ExpenseClaimPaymentExecution" e ON e."id" = r."expenseClaimPaymentExecutionId"
      JOIN public."ExpenseClaim" c ON c."id" = e."expenseClaimId"
      WHERE r."executionType" = 'expense_claim_payment_execution' AND c."actualPurchaseBatchId" = batch."id";
      IF batch_used + next_exposure - batch_refunded > batch."effectiveTotalAmountCents" THEN
        RAISE EXCEPTION 'procurement payment exceeds actual purchase batch amount' USING ERRCODE = '23514';
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  SELECT * INTO source FROM public."GeneralProcurement" WHERE "id" = NEW."generalProcurementId" FOR UPDATE;
  IF source."requestProtocolVersion" = 2 THEN
    IF (TG_OP = 'INSERT' AND source."status" IS DISTINCT FROM 'approved_pending_procurement')
      OR (TG_OP = 'UPDATE' AND source."status" NOT IN ('approved_pending_procurement', 'closed'))
      OR (TG_OP = 'UPDATE' AND source."status" = 'closed' AND OLD."status" = 'draft' AND NEW."status" NOT IN ('rejected', 'voided'))
      OR NEW."claimType" NOT IN ('incidental_expense', 'reimbursement')
      OR NEW."projectId" IS DISTINCT FROM source."projectId"
      OR (NEW."claimType" = 'incidental_expense' AND NEW."incidentalExpenseCategory" IS DISTINCT FROM ('procurement_' || source."category"))
      OR (NEW."claimType" = 'incidental_expense' AND (nullif(btrim(NEW."generalProcurementRequestKey"),'') IS NULL OR NOT coalesce(NEW."generalProcurementFingerprint" ~ '^[a-f0-9]{64}$', false)))
    THEN
      RAISE EXCEPTION 'procurement payment source mismatch' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF source."requestProtocolVersion" = 1 THEN
    IF (TG_OP = 'INSERT' AND source."status" IS DISTINCT FROM 'archived')
      OR (TG_OP = 'UPDATE' AND source."status" NOT IN ('archived', 'closed'))
      OR (TG_OP = 'UPDATE' AND source."status" = 'closed' AND OLD."status" = 'draft' AND NEW."status" NOT IN ('rejected', 'voided'))
      OR NEW."claimType" NOT IN ('incidental_expense', 'reimbursement')
      OR source."projectId" IS NULL
      OR NEW."projectId" IS DISTINCT FROM source."projectId"
      OR (NEW."claimType" = 'incidental_expense' AND NEW."incidentalExpenseCategory" IS DISTINCT FROM ('procurement_' || source."category"))
      OR (NEW."claimType" = 'incidental_expense' AND (nullif(btrim(NEW."generalProcurementRequestKey"),'') IS NULL OR NOT coalesce(NEW."generalProcurementFingerprint" ~ '^[a-f0-9]{64}$', false)))
    THEN
      RAISE EXCEPTION 'procurement payment source mismatch' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'procurement payment source mismatch' USING ERRCODE = '23514';
END;
$$;

DROP TRIGGER IF EXISTS "ExpenseClaim_general_procurement_guard" ON public."ExpenseClaim";
CREATE TRIGGER "ExpenseClaim_general_procurement_guard"
  BEFORE INSERT OR UPDATE ON public."ExpenseClaim"
  FOR EACH ROW EXECUTE FUNCTION public."guard_general_procurement_payment"();

CREATE OR REPLACE FUNCTION public."guard_spot_procurement_expense_claim"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  source public."SpotProcurement"%ROWTYPE;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."spotProcurementId" IS DISTINCT FROM OLD."spotProcurementId" THEN
    RAISE EXCEPTION 'spot procurement reimbursement source is immutable' USING ERRCODE = '23514';
  END IF;
  IF NEW."spotProcurementId" IS NULL THEN RETURN NEW; END IF;
  SELECT * INTO source FROM public."SpotProcurement" WHERE "id" = NEW."spotProcurementId" FOR KEY SHARE;
  IF NOT FOUND
    OR NEW."claimType" IS DISTINCT FROM 'reimbursement'
    OR NEW."generalProcurementId" IS NOT NULL
    OR NEW."actualPurchaseBatchId" IS NOT NULL
    OR NEW."projectId" IS DISTINCT FROM source."projectId"
    OR (TG_OP = 'INSERT' AND source."status" IS DISTINCT FROM 'approved_in_progress')
    OR (TG_OP = 'UPDATE' AND source."status" NOT IN ('approved_in_progress', 'closed'))
    OR (TG_OP = 'UPDATE' AND source."status" = 'closed' AND OLD."status" = 'draft' AND NEW."status" NOT IN ('rejected', 'voided'))
  THEN
    RAISE EXCEPTION 'spot procurement reimbursement source mismatch' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS "ExpenseClaim_spot_procurement_guard" ON public."ExpenseClaim";
CREATE TRIGGER "ExpenseClaim_spot_procurement_guard"
  BEFORE INSERT OR UPDATE ON public."ExpenseClaim"
  FOR EACH ROW EXECUTE FUNCTION public."guard_spot_procurement_expense_claim"();

DROP INDEX IF EXISTS public."SpotProcurementPayment_one_current_per_procurement_non_batch";
CREATE UNIQUE INDEX "SpotProcurementPayment_one_current_per_procurement_non_batch"
  ON public."SpotProcurementPayment"("procurementId")
  WHERE "status" NOT IN ('invalidated', 'voided', 'withdrawn', 'rejected', 'returned')
    AND "actualPurchaseBatchId" IS NULL
    AND COALESCE("draftOrigin", '') <> 'direct_v2';

COMMIT;
