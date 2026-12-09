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
  ),
  DROP CONSTRAINT IF EXISTS "ExpenseClaim_fact_witness_tuple_check",
  ADD CONSTRAINT "ExpenseClaim_fact_witness_tuple_check" CHECK (
    ("projectId" IS NOT NULL AND "factWitnessUserId" IS NULL AND "factWitnessNameSnapshot" IS NULL)
    OR (
      "projectId" IS NULL
      AND (
        ("factWitnessUserId" IS NOT NULL AND "factWitnessNameSnapshot" IS NOT NULL
          AND btrim("factWitnessNameSnapshot") <> '')
        OR (
          (
            ("claimType" = 'reimbursement' AND "actualPurchaseBatchId" IS NULL)
            OR ("claimType" = 'incidental_expense' AND "generalProcurementId" IS NOT NULL AND "actualPurchaseBatchId" IS NULL)
          )
          AND "factWitnessUserId" IS NULL AND "factWitnessNameSnapshot" IS NULL
        )
      )
    )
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

-- Allow direct GP-linked and SP-linked project reimbursements (actualPurchaseBatchId IS NULL)
-- to pass the exact reimbursement operating cost trigger on approval.
CREATE OR REPLACE FUNCTION public.jg_validate_reimbursement_exact_cost_source()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  claim_record record;
  source_lines jsonb;
  expected_bearer text;
BEGIN
  SELECT c.*, r.id AS approved_round_id INTO STRICT claim_record
  FROM public."ExpenseClaim" c
  JOIN public."ApprovalInstance" r ON r.id = c."approvalInstanceId"
    AND r."businessId" = c.id AND r."businessType" = 'expense_claim'
    AND r."flowType" = 'expense_claim.approve' AND r.status = 'approved'
  WHERE c.id = NEW."sourceBusinessId" AND c.code = NEW."sourceBusinessCode"
    AND c."projectId" = NEW."projectId" AND c."approvedAt" = NEW."occurredAt"
    AND c."claimType" = 'reimbursement' AND c."requestedAmountYuan" = NEW."amountYuan"
    AND c."actualPurchaseBatchId" IS NULL
    AND c."voidedAt" IS NULL AND c.status IN ('approved_pending_payment', 'partially_paid', 'paid', 'offset_completed');

  expected_bearer := CASE WHEN claim_record."costBearingCompanySpecified"
    THEN claim_record."costBearingCompanyEntityId" ELSE claim_record."companyEntityId" END;
  SELECT jsonb_agg(jsonb_build_object(
    'id', l.id, 'sortOrder', l."sortOrder"::text, 'expenseCategory', l."expenseCategory", 'purpose', l.purpose,
    'amountCents', l."amountCents"::text, 'amountYuan', l."amountYuan"::text
  ) ORDER BY l."sortOrder") INTO source_lines
  FROM public."ExpenseClaimLine" l WHERE l."expenseClaimId" = claim_record.id;

  IF NEW."sourceSnapshot"->>'formalStatus' IS DISTINCT FROM 'confirmed'
    OR NEW."sourceSnapshot"->>'claimType' IS DISTINCT FROM 'reimbursement'
    OR NEW."sourceSnapshot"->>'requestedAmountCents' IS DISTINCT FROM claim_record."requestedAmountCents"::text
    OR NEW."sourceSnapshot"->>'companyPayableAmountCents' IS DISTINCT FROM claim_record."companyPayableAmountCents"::text
    OR NEW."costBearingCompanySubjectId" IS DISTINCT FROM expected_bearer
    OR NEW."costBearingCompanySubjectKind" IS DISTINCT FROM (CASE WHEN expected_bearer IS NULL THEN NULL ELSE 'participating_company' END)
    OR NEW."idempotencyKey" IS DISTINCT FROM 'expense_claim_approval:' || claim_record.id
    OR source_lines IS NULL
    OR (SELECT jsonb_agg(item - 'occurredOn' ORDER BY ordinality)
        FROM jsonb_array_elements(NEW."sourceSnapshot"->'reimbursementLines') WITH ORDINALITY AS lines(item, ordinality))
      IS DISTINCT FROM source_lines
    OR NOT EXISTS (
      SELECT 1 FROM public."ApprovalActionLog" a
      WHERE a."approvalInstanceId" = claim_record.approved_round_id AND a.action = 'approve'
        AND a."actorUserId" = NEW."confirmedByUserId" AND a."createdAt" = NEW."confirmedAt"
    )
  THEN
    RAISE EXCEPTION 'reimbursement exact operating source mismatch' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
EXCEPTION WHEN no_data_found THEN
  RAISE EXCEPTION 'reimbursement exact operating source not approved' USING ERRCODE = '23514';
END;
$$;

-- Extend SECURITY DEFINER construction-enterprise assignment lock triggers to cover:
-- 1) Direct GP-linked / SP-linked ExpenseClaim approvals (actualPurchaseBatchId IS NULL)
-- 2) Direct V2 SpotProcurementPayment approvals under restricted runtime DB roles.
CREATE OR REPLACE FUNCTION public.jg_lock_standalone_expense_assignment_v1()
RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $lock$
DECLARE
  assignment_id text;
  fact_day date;
BEGIN
  IF TG_RELID <> 'public."ExpenseClaim"'::regclass OR TG_WHEN <> 'AFTER'
    OR TG_LEVEL <> 'ROW' OR TG_OP NOT IN ('INSERT', 'UPDATE') OR TG_NARGS <> 0
    OR current_setting('session_replication_role') <> 'origin'
  THEN
    RAISE EXCEPTION 'EXPENSE_STANDALONE_ASSIGNMENT_LOCK_TRIGGER' USING ERRCODE = '42501';
  END IF;

  IF NEW."projectId" IS NULL OR NEW."claimType" NOT IN ('reimbursement', 'incidental_expense')
    OR NEW."actualPurchaseBatchId" IS NOT NULL
    OR NEW."voidedAt" IS NOT NULL
    OR NOT (
      NEW."status" IN ('approved_pending_payment', 'partially_paid', 'paid')
      OR (NEW."claimType" = 'reimbursement' AND NEW."status" = 'offset_completed')
    )
  THEN
    RAISE EXCEPTION 'EXPENSE_STANDALONE_ASSIGNMENT_LOCK_SOURCE' USING ERRCODE = '42501';
  END IF;

  fact_day := COALESCE(NEW."approvedAt", NEW."createdAt")::date;
  PERFORM 1 FROM public."Project" WHERE "id" = NEW."projectId" FOR UPDATE;
  SELECT "id" INTO assignment_id
  FROM public."ProjectAffiliateAssignment"
  WHERE "projectId" = NEW."projectId" AND "effectiveFrom" <= fact_day AND "endedAt" IS NULL
  FOR KEY SHARE;
  IF assignment_id IS NULL THEN
    RAISE EXCEPTION '正式经营事实发生前必须先设置唯一施工企业' USING ERRCODE = '23514';
  END IF;

  UPDATE public."Project"
  SET "constructionEnterpriseLockedAt" = COALESCE("constructionEnterpriseLockedAt", CURRENT_TIMESTAMP)
  WHERE "id" = NEW."projectId";
  RETURN NEW;
END;
$lock$;

CREATE OR REPLACE FUNCTION public.jg_lock_spot_payment_assignment_v1()
RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $spot_lock$
DECLARE
  assignment_id text;
  fact_day date;
BEGIN
  IF TG_RELID <> 'public."SpotProcurementPayment"'::regclass OR TG_WHEN <> 'AFTER'
    OR TG_LEVEL <> 'ROW' OR TG_OP NOT IN ('INSERT', 'UPDATE') OR TG_NARGS <> 0
    OR current_setting('session_replication_role') <> 'origin'
  THEN
    RAISE EXCEPTION 'SPOT_PAYMENT_ASSIGNMENT_LOCK_TRIGGER' USING ERRCODE = '42501';
  END IF;

  IF NEW."projectId" IS NULL
    OR NEW."invalidatedAt" IS NOT NULL
    OR NEW."status" NOT IN ('approved_pending_payment', 'partially_paid', 'paid')
  THEN
    RAISE EXCEPTION 'SPOT_PAYMENT_ASSIGNMENT_LOCK_SOURCE' USING ERRCODE = '42501';
  END IF;

  fact_day := COALESCE(NEW."approvedAt", NEW."createdAt")::date;
  PERFORM 1 FROM public."Project" WHERE "id" = NEW."projectId" FOR UPDATE;
  SELECT "id" INTO assignment_id
  FROM public."ProjectAffiliateAssignment"
  WHERE "projectId" = NEW."projectId" AND "effectiveFrom" <= fact_day AND "endedAt" IS NULL
  FOR KEY SHARE;
  IF assignment_id IS NULL THEN
    RAISE EXCEPTION '正式经营事实发生前必须先设置唯一施工企业' USING ERRCODE = '23514';
  END IF;

  UPDATE public."Project"
  SET "constructionEnterpriseLockedAt" = COALESCE("constructionEnterpriseLockedAt", CURRENT_TIMESTAMP)
  WHERE "id" = NEW."projectId";
  RETURN NEW;
END;
$spot_lock$;

REVOKE ALL ON FUNCTION public.jg_lock_standalone_expense_assignment_v1() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.jg_lock_spot_payment_assignment_v1() FROM PUBLIC;

DO $lock_triggers$
DECLARE
  has_legacy_lock boolean := to_regprocedure('public."lockProjectConstructionEnterpriseFromFormalFact"()') IS NOT NULL;
BEGIN
  DROP TRIGGER IF EXISTS "ExpenseClaim_lock_standalone_assignment" ON public."ExpenseClaim";
  CREATE TRIGGER "ExpenseClaim_lock_standalone_assignment"
    AFTER INSERT OR UPDATE ON public."ExpenseClaim"
    FOR EACH ROW WHEN (
      NEW."projectId" IS NOT NULL AND NEW."claimType" IN ('reimbursement', 'incidental_expense')
      AND NEW."actualPurchaseBatchId" IS NULL
      AND NEW."voidedAt" IS NULL AND (
        NEW."status" IN ('approved_pending_payment', 'partially_paid', 'paid')
        OR (NEW."claimType" = 'reimbursement' AND NEW."status" = 'offset_completed')
      )
    ) EXECUTE FUNCTION public.jg_lock_standalone_expense_assignment_v1();

  DROP TRIGGER IF EXISTS "SpotProcurementPayment_lock_assignment" ON public."SpotProcurementPayment";
  CREATE TRIGGER "SpotProcurementPayment_lock_assignment"
    AFTER INSERT OR UPDATE ON public."SpotProcurementPayment"
    FOR EACH ROW WHEN (
      NEW."projectId" IS NOT NULL
      AND NEW."invalidatedAt" IS NULL
      AND NEW."status" IN ('approved_pending_payment', 'partially_paid', 'paid')
    ) EXECUTE FUNCTION public.jg_lock_spot_payment_assignment_v1();

  IF has_legacy_lock THEN
    DROP TRIGGER IF EXISTS "ExpenseClaim_lock_construction_enterprise" ON public."ExpenseClaim";
    CREATE TRIGGER "ExpenseClaim_lock_construction_enterprise"
      AFTER INSERT OR UPDATE ON public."ExpenseClaim"
      FOR EACH ROW WHEN (NOT (
        NEW."projectId" IS NOT NULL AND NEW."claimType" IN ('reimbursement', 'incidental_expense')
        AND NEW."actualPurchaseBatchId" IS NULL
        AND NEW."voidedAt" IS NULL AND (
          NEW."status" IN ('approved_pending_payment', 'partially_paid', 'paid')
          OR (NEW."claimType" = 'reimbursement' AND NEW."status" = 'offset_completed')
        )
      )) EXECUTE FUNCTION public."lockProjectConstructionEnterpriseFromFormalFact"();

    DROP TRIGGER IF EXISTS "SpotProcurementPayment_lock_construction_enterprise" ON public."SpotProcurementPayment";
    CREATE TRIGGER "SpotProcurementPayment_lock_construction_enterprise"
      AFTER INSERT OR UPDATE ON public."SpotProcurementPayment"
      FOR EACH ROW WHEN (NOT (
        NEW."projectId" IS NOT NULL
        AND NEW."invalidatedAt" IS NULL
        AND NEW."status" IN ('approved_pending_payment', 'partially_paid', 'paid')
      )) EXECUTE FUNCTION public."lockProjectConstructionEnterpriseFromFormalFact"();
  END IF;
END;
$lock_triggers$;

COMMIT;
