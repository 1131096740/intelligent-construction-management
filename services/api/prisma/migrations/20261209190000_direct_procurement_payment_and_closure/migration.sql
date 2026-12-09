-- Direct procurement payment & closure:
-- 1. SpotProcurementPayment.actualLines stores optional actual purchased line items for direct V2 payments.
-- 2. GeneralProcurement supports explicit manual closure (status = 'closed', closedAt, closedByUserId).
-- 3. ExpenseClaim.spotProcurementId allows direct employee advance reimbursement against an approved V2 SpotProcurement without an ActualPurchaseBatch.
-- 4. ExpenseClaim allows direct V2 GeneralProcurement payment (incidental_expense, project or company_daily) and employee advance reimbursement (reimbursement, project or company_daily) across all 10 procurement categories without ActualPurchaseBatch.

BEGIN;

ALTER TABLE public."SpotProcurementPayment"
  ADD COLUMN IF NOT EXISTS "actualLines" JSONB;

ALTER TABLE public."GeneralProcurement"
  ADD COLUMN IF NOT EXISTS "closedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "closedByUserId" TEXT;

ALTER TABLE public."GeneralProcurement"
  DROP CONSTRAINT IF EXISTS "GeneralProcurement_closedByUserId_fkey",
  ADD CONSTRAINT "GeneralProcurement_closedByUserId_fkey"
    FOREIGN KEY ("closedByUserId") REFERENCES public."User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE public."GeneralProcurement"
  DROP CONSTRAINT IF EXISTS "GeneralProcurement_request_protocol_check",
  ADD CONSTRAINT "GeneralProcurement_request_protocol_check" CHECK (
    ("requestProtocolVersion" = 1 AND "scope" = 'project' AND "projectId" IS NOT NULL
      AND "companyEntityId" IS NOT NULL AND "companyNameSnapshot" IS NOT NULL AND "requestedAmountCents" > 0
      AND "requestedAmountCents" IS NOT NULL AND "estimatedAmount" IS NULL
      AND "category" IN ('office_supplies','construction_tools','gifts','logistics','meals','utilities','other')
      AND "status" IN ('draft','approval_pending','returned','approved_pending_archive','archived','abandoned'))
    OR ("requestProtocolVersion" = 2 AND (("scope" = 'project' AND "projectId" IS NOT NULL) OR ("scope" = 'company_daily' AND "projectId" IS NULL))
      AND (("companyEntityId" IS NULL AND "companyNameSnapshot" IS NULL) OR ("companyEntityId" IS NOT NULL AND "companyNameSnapshot" IS NOT NULL))
      AND "requestedAmountCents" IS NULL AND ("estimatedAmount" IS NULL OR "estimatedAmount" >= 0)
      AND "status" IN ('draft','approval_pending','returned','approved_pending_procurement','closed','abandoned')
      AND jg_general_request_lines_valid("lines"))
  ),
  DROP CONSTRAINT IF EXISTS "GeneralProcurement_closed_tuple_check",
  ADD CONSTRAINT "GeneralProcurement_closed_tuple_check" CHECK (
    ("status" = 'closed') = ("closedAt" IS NOT NULL AND "closedByUserId" IS NOT NULL)
  );

ALTER TABLE public."ExpenseClaim"
  ADD COLUMN IF NOT EXISTS "spotProcurementId" TEXT;

ALTER TABLE public."ExpenseClaim"
  DROP CONSTRAINT IF EXISTS "ExpenseClaim_spotProcurementId_fkey",
  ADD CONSTRAINT "ExpenseClaim_spotProcurementId_fkey"
    FOREIGN KEY ("spotProcurementId") REFERENCES public."SpotProcurement"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE INDEX IF NOT EXISTS "ExpenseClaim_spotProcurementId_idx"
  ON public."ExpenseClaim"("spotProcurementId")
  WHERE "spotProcurementId" IS NOT NULL;

ALTER TABLE public."ExpenseClaim"
  DROP CONSTRAINT IF EXISTS "ExpenseClaim_incidental_expense_category_check",
  ADD CONSTRAINT "ExpenseClaim_incidental_expense_category_check" CHECK (
    (
      "claimType" = 'incidental_expense'
      AND "spotProcurementId" IS NULL
      AND (
        (
          "generalProcurementId" IS NULL
          AND "incidentalExpenseCategory" IN ('temporary_service','temporary_machinery_shift','sporadic_labor','other_incidental')
        )
        OR (
          "generalProcurementId" IS NOT NULL
          AND "incidentalExpenseCategory" IN (
            'procurement_office_supplies',
            'procurement_construction_tools',
            'procurement_equipment',
            'procurement_software',
            'procurement_services',
            'procurement_gifts',
            'procurement_logistics',
            'procurement_meals',
            'procurement_utilities',
            'procurement_other'
          )
        )
      )
    )
    OR (
      "claimType" = 'reimbursement'
      AND "incidentalExpenseCategory" IS NULL
      AND NOT ("generalProcurementId" IS NOT NULL AND "spotProcurementId" IS NOT NULL)
      AND ("spotProcurementId" IS NULL OR "projectId" IS NOT NULL)
    )
    OR (
      "claimType" NOT IN ('incidental_expense', 'reimbursement')
      AND "incidentalExpenseCategory" IS NULL
      AND "generalProcurementId" IS NULL
      AND "spotProcurementId" IS NULL
    )
  ),
  DROP CONSTRAINT IF EXISTS "ExpenseClaim_general_procurement_identity_check",
  ADD CONSTRAINT "ExpenseClaim_general_procurement_identity_check" CHECK (
    ("generalProcurementId" IS NULL AND "generalProcurementRequestKey" IS NULL AND "generalProcurementFingerprint" IS NULL)
    OR (
      "generalProcurementId" IS NOT NULL
      AND "claimType" = 'incidental_expense'
      AND "generalProcurementRequestKey" IS NOT NULL
      AND "generalProcurementFingerprint" IS NOT NULL
    )
    OR (
      "generalProcurementId" IS NOT NULL
      AND "claimType" = 'reimbursement'
      AND (
        ("generalProcurementRequestKey" IS NULL AND "generalProcurementFingerprint" IS NULL)
        OR ("generalProcurementRequestKey" IS NOT NULL AND "generalProcurementFingerprint" IS NOT NULL)
      )
    )
  ),
  DROP CONSTRAINT IF EXISTS "ExpenseClaim_cost_bearing_company_check",
  ADD CONSTRAINT "ExpenseClaim_cost_bearing_company_check" CHECK (
    (
      "costBearingCompanySpecified"
      AND "projectId" IS NOT NULL
      AND "claimType" IN ('reimbursement', 'incidental_expense')
      AND (
        "costBearingCompanyEntityId" IS NULL
        OR ("actualPurchaseBatchId" IS NULL AND "generalProcurementId" IS NULL AND "spotProcurementId" IS NULL)
      )
    )
    OR (NOT "costBearingCompanySpecified" AND "costBearingCompanyEntityId" IS NULL)
  );

CREATE OR REPLACE FUNCTION public."guard_general_procurement_payment"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  source public."GeneralProcurement"%ROWTYPE;
  batch public."ActualPurchaseBatch"%ROWTYPE;
  reserved BIGINT;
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
      OR NEW."claimType" NOT IN ('incidental_expense', 'reimbursement')
      OR NEW."projectId" IS DISTINCT FROM source."projectId"
      OR (NEW."claimType" = 'incidental_expense' AND NEW."incidentalExpenseCategory" IS DISTINCT FROM ('procurement_' || source."category"))
      OR (NEW."claimType" = 'incidental_expense' AND (nullif(btrim(NEW."generalProcurementRequestKey"),'') IS NULL OR NOT coalesce(NEW."generalProcurementFingerprint" ~ '^[a-f0-9]{64}$', false)))
    THEN
      RAISE EXCEPTION 'procurement payment source mismatch' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF source."status" IS DISTINCT FROM 'archived' OR NEW."projectId" IS DISTINCT FROM source."projectId"
    OR (source."companyEntityId" IS NOT NULL AND NEW."companyEntityId" IS NOT NULL AND NEW."companyEntityId" IS DISTINCT FROM source."companyEntityId")
    OR NEW."incidentalExpenseCategory" IS DISTINCT FROM ('procurement_' || source."category") THEN
    RAISE EXCEPTION 'procurement payment source mismatch' USING ERRCODE = '23514';
  END IF;
  SELECT COALESCE(SUM("requestedAmountCents"),0) INTO reserved FROM public."ExpenseClaim" WHERE "generalProcurementId" = source."id" AND "id" <> NEW."id" AND "status" <> 'rejected';
  IF NEW."status" <> 'rejected' AND reserved + NEW."requestedAmountCents" > source."requestedAmountCents" THEN
    RAISE EXCEPTION 'procurement payment exceeds approved amount' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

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

COMMIT;
