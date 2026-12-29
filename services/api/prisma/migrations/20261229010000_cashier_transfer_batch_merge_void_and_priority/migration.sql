-- Migration #425: Cashier workflow upgrades
--   1. Company transfer V2: allow merging multiple same-scope source allocations into a single
--      destination source batch per execution, while preserving exact per-batch debit/reversal
--      conservation and provenance guards.
--   2. Payment queue priority: shared server-side priority table (urgent / normal / deferred)
--      for approved pending-payment work items across Home and Funds Workbench.
--   3. Short-close / void-remaining & approved-unpaid full void support across all 7 payable
--      models (ExpenseClaim, PaymentRequest, SpotProcurementPayment, TemporaryContractAdvance,
--      CompanyTransfer V2, OutboundLoan approval, plus RegisteredPrincipalReturnApplication).

BEGIN;

-- =============================================================================
-- 1. PaymentQueuePriority (Requirement 3: urgent / normal / deferred queue priority)
-- =============================================================================
CREATE TABLE IF NOT EXISTS public."PaymentQueuePriority" (
  "id" TEXT NOT NULL,
  "businessType" TEXT NOT NULL,
  "businessId" TEXT NOT NULL,
  "priority" TEXT NOT NULL DEFAULT 'normal',
  "note" TEXT,
  "updatedByUserId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PaymentQueuePriority_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PaymentQueuePriority_businessType_check" CHECK (
    "businessType" IN (
      'payment_request',
      'expense_claim',
      'spot_procurement_payment',
      'temporary_contract_advance',
      'company_transfer',
      'registered_principal_return',
      'outbound_loan'
    )
  ),
  CONSTRAINT "PaymentQueuePriority_priority_check" CHECK (
    "priority" IN ('urgent', 'normal', 'deferred')
  ),
  CONSTRAINT "PaymentQueuePriority_note_length_check" CHECK (
    "note" IS NULL OR char_length(btrim("note")) <= 200
  ),
  CONSTRAINT "PaymentQueuePriority_updatedByUserId_fkey"
    FOREIGN KEY ("updatedByUserId") REFERENCES public."User"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "PaymentQueuePriority_business_key"
  ON public."PaymentQueuePriority"("businessType", "businessId");

CREATE INDEX IF NOT EXISTS "PaymentQueuePriority_priority_updatedAt_idx"
  ON public."PaymentQueuePriority"("priority", "updatedAt" DESC);

REVOKE ALL ON TABLE public."PaymentQueuePriority" FROM PUBLIC;

-- =============================================================================
-- 2. Short-close / void-remaining columns across payable tables (Requirement 2)
-- =============================================================================

-- 2a. ExpenseClaim
ALTER TABLE public."ExpenseClaim"
  ADD COLUMN IF NOT EXISTS "voidedRemainingAmountCents" BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "closedShortAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "closedShortByUserId" TEXT,
  ADD COLUMN IF NOT EXISTS "closedShortReason" TEXT;

ALTER TABLE public."ExpenseClaim"
  DROP CONSTRAINT IF EXISTS "ExpenseClaim_voided_remaining_check",
  ADD CONSTRAINT "ExpenseClaim_voided_remaining_check" CHECK (
    "voidedRemainingAmountCents" >= 0
    AND (
      (
        "voidedRemainingAmountCents" = 0
        AND "closedShortAt" IS NULL
        AND "closedShortByUserId" IS NULL
        AND "closedShortReason" IS NULL
      )
      OR (
        "voidedRemainingAmountCents" > 0
        AND "closedShortAt" IS NOT NULL
        AND "closedShortByUserId" IS NOT NULL
        AND nullif(btrim("closedShortReason"), '') IS NOT NULL
      )
    )
  );

-- Allow void-remaining OperatingFact corrections (and replay of full-voided originals) for
-- project-borne / unassigned cost-bearer ExpenseClaims whose original approval fact has no
-- costBearingCompany.
DO $patch_operating_fact_validator$
DECLARE
  owner_oid oid := current_user::regrole::oid;
  current_body text;
  definition text;
  next_body text;
  old_clause CONSTANT text := $old_v$          AND (expense."status" IN ('approved_pending_payment', 'partially_paid', 'paid')
            OR (expense."claimType" = 'reimbursement' AND expense."status" = 'offset_completed'))
          AND expense."voidedAt" IS NULL
          AND expense."costBearingCompanySpecified" AND expense."costBearingCompanyEntityId" IS NULL
      ), false)
    THEN
      RAISE EXCEPTION '费用事实必须填写成本承担公司' USING ERRCODE = '23514';
    END IF;$old_v$;
  new_clause CONSTANT text := $new_v$          AND (
            (
              (expense."status" IN ('approved_pending_payment', 'partially_paid', 'paid')
                OR (expense."claimType" = 'reimbursement' AND expense."status" = 'offset_completed'))
              AND expense."voidedAt" IS NULL
            )
            OR (
              expense."status" = 'voided'
              AND expense."approvedAt" IS NOT NULL
              AND expense."voidedRemainingAmountCents" > 0
              AND expense."closedShortAt" IS NOT NULL
            )
          )
          AND expense."costBearingCompanySpecified" AND expense."costBearingCompanyEntityId" IS NULL
      ), false)
      AND NOT coalesce(
        NEW."sourceType" = 'expense_claim_approval'
        AND NEW."entryKind" = 'correction'
        AND NEW."adjustsFactId" IS NOT NULL
        AND NEW."historicalTakeoverBatchId" IS NULL
        AND NEW."numericProtocolVersion" = 1
        AND NEW."status" = 'confirmed'
        AND NEW."operatingLevel" = 'project'
        AND NEW."evidenceLevel" = 'A'
        AND NEW."direction" = 'inflow'
        AND NEW."sourceVersion" >= 2
        AND NEW."idempotencyKey" = ('expense_claim_approval:' || NEW."sourceBusinessId")
        AND NEW."sourceSnapshot"->>'formalStatus' = 'confirmed'
        AND EXISTS (
          SELECT 1
          FROM public."OperatingFact" original
          JOIN public."ExpenseClaim" expense
            ON expense."id" = original."sourceBusinessId"
          WHERE original."id" = NEW."adjustsFactId"
            AND original."projectId" = NEW."projectId"
            AND original."sourceType" = 'expense_claim_approval'
            AND original."entryKind" = 'original'
            AND original."factKind" = 'expense'
            AND original."status" = 'confirmed'
            AND original."costBearingCompanySubjectKind" IS NULL
            AND original."costBearingCompanySubjectId" IS NULL
            AND NEW."sourceBusinessId" = (original."sourceBusinessId" || ':void_remaining')
            AND expense."projectId" = NEW."projectId"
            AND expense."claimType" IN ('reimbursement', 'incidental_expense')
            AND expense."costBearingCompanyEntityId" IS NULL
            AND expense."voidedRemainingAmountCents" > 0
            AND expense."voidedRemainingAmountCents" = NEW."amountCents"
            AND expense."closedShortAt" IS NOT NULL
            AND expense."closedShortByUserId" IS NOT NULL
            AND nullif(btrim(expense."closedShortReason"), '') IS NOT NULL
        ), false)
    THEN
      RAISE EXCEPTION '费用事实必须填写成本承担公司' USING ERRCODE = '23514';
    END IF;$new_v$;
BEGIN
  SELECT p.prosrc, pg_get_functiondef(p.oid) INTO STRICT current_body, definition
  FROM pg_proc p
  WHERE p.oid = 'public."validateOperatingFactReferences"()'::regprocedure
    AND p.proowner = owner_oid;
  IF strpos(current_body, new_clause) > 0 THEN
    NULL;
  ELSIF strpos(current_body, old_clause) > 0 THEN
    next_body := replace(current_body, old_clause, new_clause);
    EXECUTE replace(definition, current_body, next_body);
  ELSE
    RAISE EXCEPTION 'EXPENSE_VOID_REMAINING_VALIDATOR_PREIMAGE' USING ERRCODE = '55000';
  END IF;
END;
$patch_operating_fact_validator$;
REVOKE ALL ON FUNCTION public."validateOperatingFactReferences"() FROM PUBLIC;

-- Release ActualPurchaseBatch exposure when an ExpenseClaim is short-closed / voided remaining
CREATE OR REPLACE FUNCTION public."guard_general_procurement_payment"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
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
    -- Allow #388 historical backfill to clear legacy reimbursement columns once the link row is materialized.
    IF NOT (
      OLD."claimType" = 'reimbursement'
      AND OLD."actualPurchaseBatchId" IS NULL
      AND OLD."generalProcurementId" IS NOT NULL
      AND NEW."claimType" = 'reimbursement'
      AND NEW."generalProcurementId" IS NULL
      AND NEW."generalProcurementRequestKey" IS NULL
      AND NEW."generalProcurementFingerprint" IS NULL
      AND NEW."linkedProcurementKind" = 'general'
      AND EXISTS (
        SELECT 1 FROM public."ExpenseClaimProcurementLink" l
        WHERE l."expenseClaimId" = NEW."id"
          AND l."procurementKind" = 'general'
          AND l."generalProcurementId" = OLD."generalProcurementId"
      )
    ) THEN
      RAISE EXCEPTION 'procurement payment source is immutable' USING ERRCODE = '23514';
    END IF;
  END IF;

  IF NEW."generalProcurementId" IS NULL THEN RETURN NEW; END IF;

  IF NEW."claimType" IS DISTINCT FROM 'incidental_expense' THEN
    RAISE EXCEPTION 'procurement payment source mismatch' USING ERRCODE = '23514';
  END IF;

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

    -- ActualPurchaseBatch remains mutually exclusive with active reimbursement links.
    IF (
      TG_OP = 'INSERT'
      OR (
        NEW."voidedAt" IS NULL
        AND NEW."status" NOT IN ('rejected', 'voided', 'withdrawn')
        AND OLD."status" = 'draft'
      )
    ) AND EXISTS (
      SELECT 1 FROM public."ExpenseClaimProcurementLink" l
      WHERE l."generalProcurementId" = source."id" AND l."isActive" = true
    ) THEN
      RAISE EXCEPTION '该综合采购申请已关联员工垫付报销，不能再发起实际采购批次付款' USING ERRCODE = '23514';
    END IF;

    next_exposure := NEW."fundedAmountCents" + CASE WHEN NEW."status" = ANY(active_claims)
      THEN greatest(NEW."requestedAmountCents" - NEW."voidedRemainingAmountCents" - NEW."fundedAmountCents", 0) ELSE 0 END;
    IF TG_OP = 'UPDATE' THEN
      previous_exposure := OLD."fundedAmountCents" + CASE WHEN OLD."status" = ANY(active_claims)
        THEN greatest(OLD."requestedAmountCents" - OLD."voidedRemainingAmountCents" - OLD."fundedAmountCents", 0) ELSE 0 END;
    END IF;
    IF next_exposure > previous_exposure THEN
      SELECT coalesce(sum(c."fundedAmountCents" + CASE WHEN c."status" = ANY(active_claims)
        THEN greatest(c."requestedAmountCents" - c."voidedRemainingAmountCents" - c."fundedAmountCents", 0) ELSE 0 END), 0)
      INTO batch_used FROM public."ExpenseClaim" c
      WHERE c."actualPurchaseBatchId" = batch."id" AND c."id" <> NEW."id";
      SELECT coalesce(sum(r."amountCents"), 0) INTO batch_refunded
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
      OR NEW."claimType" IS DISTINCT FROM 'incidental_expense'
      OR NEW."projectId" IS DISTINCT FROM source."projectId"
      OR NEW."incidentalExpenseCategory" IS DISTINCT FROM ('procurement_' || source."category")
      OR nullif(btrim(NEW."generalProcurementRequestKey"),'') IS NULL
      OR NOT coalesce(NEW."generalProcurementFingerprint" ~ '^[a-f0-9]{64}$', false)
    THEN
      RAISE EXCEPTION 'procurement payment source mismatch' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF source."requestProtocolVersion" = 1 THEN
    IF (TG_OP = 'INSERT' AND source."status" IS DISTINCT FROM 'archived')
      OR (TG_OP = 'UPDATE' AND source."status" NOT IN ('archived', 'closed'))
      OR (TG_OP = 'UPDATE' AND source."status" = 'closed' AND OLD."status" = 'draft' AND NEW."status" NOT IN ('rejected', 'voided'))
      OR NEW."claimType" IS DISTINCT FROM 'incidental_expense'
      OR source."projectId" IS NULL
      OR NEW."projectId" IS DISTINCT FROM source."projectId"
      OR NEW."incidentalExpenseCategory" IS DISTINCT FROM ('procurement_' || source."category")
      OR nullif(btrim(NEW."generalProcurementRequestKey"),'') IS NULL
      OR NOT coalesce(NEW."generalProcurementFingerprint" ~ '^[a-f0-9]{64}$', false)
    THEN
      RAISE EXCEPTION 'procurement payment source mismatch' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'procurement payment source mismatch' USING ERRCODE = '23514';
END;
$$;
REVOKE ALL ON FUNCTION public."guard_general_procurement_payment"() FROM PUBLIC;

-- 2b. PaymentRequest (extends existing remainingWithdrawnCents with audit columns & all sourceTypes)
ALTER TABLE public."PaymentRequest"
  ADD COLUMN IF NOT EXISTS "remainingVoidedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "remainingVoidedByUserId" TEXT,
  ADD COLUMN IF NOT EXISTS "remainingVoidReason" TEXT;

ALTER TABLE public."PaymentRequest"
  DROP CONSTRAINT IF EXISTS "PaymentRequest_remaining_withdrawn_cents_check",
  ADD CONSTRAINT "PaymentRequest_remaining_withdrawn_cents_check" CHECK (
    "remainingWithdrawnCents" IS NULL OR (
      "approvedAmountCents" IS NOT NULL
      AND "remainingWithdrawnCents" BETWEEN 1 AND "approvedAmountCents"
      AND "paidAmountCents" + "remainingWithdrawnCents" <= "approvedAmountCents"
    )
  );

CREATE OR REPLACE FUNCTION public.jg_guard_payment_remaining_withdrawal_v1() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."remainingWithdrawnCents" IS NOT NULL THEN
      RAISE EXCEPTION '付款申请的未付款须在原审批通过后撤回或作废' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD."remainingWithdrawnCents" IS DISTINCT FROM NEW."remainingWithdrawnCents" THEN
    IF OLD."remainingWithdrawnCents" IS NOT NULL
      OR OLD."status" NOT IN ('approved_pending_payment', 'partially_paid')
      OR OLD."approvedAmountCents" IS NULL
      OR NEW."remainingWithdrawnCents" IS DISTINCT FROM OLD."approvedAmountCents" - OLD."paidAmountCents"
      OR NEW."approvedAmountCents" IS DISTINCT FROM OLD."approvedAmountCents"
      OR NEW."paidAmountCents" IS DISTINCT FROM OLD."paidAmountCents"
    THEN
      RAISE EXCEPTION '付款申请只能一次性撤回或作废原审批尚未支付的部分' USING ERRCODE = '23514';
    END IF;
    IF OLD."paymentSubjectType" = 'affiliate' AND EXISTS (
      SELECT 1
      FROM public."ProjectAffiliatePaymentFact" fact
      WHERE fact."paymentRequestId" = OLD."id"
        AND fact."status" = 'pending_confirm'
    ) THEN
      RAISE EXCEPTION '该施工企业付款申请存在待确认的实付记录，请先处理后再撤回或作废未付余款' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.jg_guard_payment_remaining_withdrawal_v1() FROM PUBLIC;

-- 2c. SpotProcurementPayment
ALTER TABLE public."SpotProcurementPayment"
  ADD COLUMN IF NOT EXISTS "closedShortAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "closedShortByUserId" TEXT,
  ADD COLUMN IF NOT EXISTS "closedShortReason" TEXT;

-- 2d. TemporaryContractAdvance (partial-paid short-close -> paid_open/closed; 0-paid full void -> abandoned)
ALTER TABLE public."TemporaryContractAdvance"
  ADD COLUMN IF NOT EXISTS "voidedRemainingAmountCents" BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "closedShortAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "closedShortByUserId" TEXT,
  ADD COLUMN IF NOT EXISTS "closedShortReason" TEXT;

ALTER TABLE public."TemporaryContractAdvance"
  DROP CONSTRAINT IF EXISTS "TemporaryContractAdvance_voided_remaining_check",
  ADD CONSTRAINT "TemporaryContractAdvance_voided_remaining_check" CHECK (
    "voidedRemainingAmountCents" >= 0
    AND (
      (
        "voidedRemainingAmountCents" = 0
        AND "closedShortAt" IS NULL
        AND "closedShortByUserId" IS NULL
        AND "closedShortReason" IS NULL
      )
      OR (
        "voidedRemainingAmountCents" > 0
        AND "approvedAmountCents" IS NOT NULL
        AND "paidAmountCents" > 0
        AND "paidAmountCents" + "voidedRemainingAmountCents" = "approvedAmountCents"
        AND "status" IN ('paid_open', 'closed')
        AND "closedShortAt" IS NOT NULL
        AND "closedShortByUserId" IS NOT NULL
        AND nullif(btrim("closedShortReason"), '') IS NOT NULL
      )
      OR (
        "status" = 'abandoned'
        AND "paidAmountCents" = 0
        AND "approvedAmountCents" IS NOT NULL
        AND "voidedRemainingAmountCents" > 0
        AND "voidedRemainingAmountCents" = "approvedAmountCents"
        AND "closedShortAt" IS NOT NULL
        AND "closedShortByUserId" IS NOT NULL
        AND nullif(btrim("closedShortReason"), '') IS NOT NULL
      )
    )
  );

-- 2e. CompanyTransfer V2 (short-close & 0-paid void + merged destination batch conservation)
ALTER TABLE public."CompanyTransfer"
  ADD COLUMN IF NOT EXISTS "voidedRemainingAmountCents" BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "closedShortAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "closedShortByUserId" TEXT,
  ADD COLUMN IF NOT EXISTS "closedShortReason" TEXT;

ALTER TABLE public."CompanyTransfer"
  DROP CONSTRAINT IF EXISTS "CompanyTransfer_voided_remaining_check",
  ADD CONSTRAINT "CompanyTransfer_voided_remaining_check" CHECK (
    "voidedRemainingAmountCents" >= 0
    AND "voidedRemainingAmountCents" <= "amountCents"
    AND (
      (
        "voidedRemainingAmountCents" = 0
        AND "closedShortAt" IS NULL
        AND "closedShortByUserId" IS NULL
        AND "closedShortReason" IS NULL
      )
      OR (
        "voidedRemainingAmountCents" > 0
        AND "protocolVersion" = 2
        AND "status" IN ('approved', 'abandoned')
        AND "closedShortAt" IS NOT NULL
        AND "closedShortByUserId" IS NOT NULL
        AND nullif(btrim("closedShortReason"), '') IS NOT NULL
      )
    )
  );

CREATE OR REPLACE FUNCTION public.guard_company_transfer()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  a public."ApprovalInstance"%ROWTYPE;
  v2_confirmed BIGINT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'company_transfer_immutable';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW."id" IS DISTINCT FROM OLD."id"
       OR NEW."code" IS DISTINCT FROM OLD."code"
       OR NEW."applicantUserId" IS DISTINCT FROM OLD."applicantUserId"
       OR NEW."idempotencyKey" IS DISTINCT FROM OLD."idempotencyKey"
       OR NEW."protocolVersion" IS DISTINCT FROM OLD."protocolVersion" THEN
      RAISE EXCEPTION 'company_transfer_terms_immutable';
    END IF;

    IF OLD."status" = 'draft' THEN
      IF NEW."status" NOT IN ('draft', 'submitted', 'abandoned')
         OR NEW."approvedByUserId" IS NOT NULL
         OR NEW."approvedAt" IS NOT NULL
         OR NEW."voidedRemainingAmountCents" <> 0 THEN
        RAISE EXCEPTION 'company_transfer_decision_final';
      END IF;
      RETURN NEW;
    END IF;

    -- Allow one-time V2 post-approval remaining void / full void when not already short-closed
    IF OLD."status" = 'approved'
       AND OLD."protocolVersion" = 2
       AND OLD."voidedRemainingAmountCents" = 0
       AND NEW."voidedRemainingAmountCents" > 0 THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'voidedRemainingAmountCents', 'closedShortAt', 'closedShortByUserId', 'closedShortReason'])
        IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'voidedRemainingAmountCents', 'closedShortAt', 'closedShortByUserId', 'closedShortReason']) THEN
        RAISE EXCEPTION 'company_transfer_terms_immutable';
      END IF;
      SELECT coalesce(sum("amountCents"), 0) INTO v2_confirmed
      FROM public."RegisteredCompanyTransferExecution"
      WHERE "transferId" = OLD."id" AND "status" = 'confirmed';
      IF v2_confirmed = 0 THEN
        IF NEW."status" <> 'abandoned' OR NEW."voidedRemainingAmountCents" <> OLD."amountCents" THEN
          RAISE EXCEPTION 'company_transfer_decision_final';
        END IF;
      ELSE
        IF NEW."status" <> 'approved' OR v2_confirmed + NEW."voidedRemainingAmountCents" <> OLD."amountCents" THEN
          RAISE EXCEPTION 'company_transfer_decision_final';
        END IF;
      END IF;
      RETURN NEW;
    END IF;

    IF OLD."status" <> 'submitted' THEN
      RAISE EXCEPTION 'company_transfer_decision_final';
    END IF;

    IF (to_jsonb(NEW) - ARRAY['status', 'approvalInstanceId', 'approvedByUserId', 'approvedAt'])
      IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'approvalInstanceId', 'approvedByUserId', 'approvedAt']) THEN
      RAISE EXCEPTION 'company_transfer_terms_immutable';
    END IF;

    IF NEW."status" NOT IN ('submitted', 'draft', 'approved', 'rejected', 'withdrawn')
       OR (NEW."status" = 'draft' AND (NEW."approvedByUserId" IS NOT NULL OR NEW."approvedAt" IS NOT NULL)) THEN
      RAISE EXCEPTION 'company_transfer_decision_final';
    END IF;
  END IF;

  IF NEW."status" = 'approved' THEN
    SELECT * INTO a FROM public."ApprovalInstance" WHERE "id" = NEW."approvalInstanceId";
    IF a."businessType" IS DISTINCT FROM 'company_transfer'
      OR a."businessId" IS DISTINCT FROM NEW."id"
      OR a."status" IS DISTINCT FROM 'approved'
      OR NEW."approvedByUserId" IS NULL
      OR (NEW."protocolVersion" = 1 AND NOT NEW."requiresParallelRepaymentApproval" AND NEW."approvedByUserId" = NEW."applicantUserId")
      OR NEW."approvedAt" IS NULL
      OR NOT EXISTS (
        SELECT 1
        FROM public."ApprovalActionLog"
        WHERE "approvalInstanceId" = a."id"
          AND "action" = 'approve'
          AND "actorUserId" = NEW."approvedByUserId"
          AND "approvedRoleKey" IN ('chairman', 'general_manager')
          AND "signatureVersionIdSnapshot" IS NOT NULL
      ) THEN
      RAISE EXCEPTION 'company_transfer_leader_approval_required';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.guard_company_transfer() FROM PUBLIC;

-- Update jg_company_transfer_original_used to exclude voidedRemainingAmountCents
CREATE OR REPLACE FUNCTION public.jg_company_transfer_original_used(original_source TEXT, cutoff TIMESTAMP DEFAULT NULL, excluded_transfer TEXT DEFAULT NULL)
RETURNS BIGINT LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT coalesce(sum(
    CASE WHEN cutoff IS NULL THEN (t."amountCents" - t."voidedRemainingAmountCents") - actual.returned ELSE actual.sent - actual.returned END
  ),0)::BIGINT + public.jg_company_transfer_correction_delta(original_source, cutoff, FALSE, excluded_transfer)
  FROM public."CompanyTransfer" t
  LEFT JOIN LATERAL (
    SELECT coalesce(sum(e."amountCents") FILTER (WHERE e.kind = 'outgoing'),0) AS sent,
      coalesce(sum(e."amountCents") FILTER (WHERE e.kind = 'returned'),0) AS returned
    FROM public."CompanyTransferEvent" e WHERE e."transferId" = t.id AND (cutoff IS NULL OR e."occurredAt" <= cutoff)
  ) actual ON TRUE
  WHERE t.status IN ('submitted','approved') AND public.jg_company_transfer_original_source(t) = original_source
    AND (excluded_transfer IS NULL OR t.id <> excluded_transfer);
$$;
REVOKE ALL ON FUNCTION public.jg_company_transfer_original_used(text, timestamp without time zone, text) FROM PUBLIC;

-- Update guard_company_transfer_original_reservation to exclude voidedRemainingAmountCents
CREATE OR REPLACE FUNCTION public.guard_company_transfer_original_reservation()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE cap BIGINT;
BEGIN
  IF NEW.kind <> 'repayment' OR NEW.status NOT IN ('submitted','approved') THEN RETURN NEW; END IF;
  cap := public.company_transfer_debt_limit(NEW, NULL);
  IF public.jg_company_transfer_original_used(public.jg_company_transfer_original_source(NEW), NULL, NEW.id) + (NEW."amountCents" - NEW."voidedRemainingAmountCents") > cap THEN
    RAISE EXCEPTION 'company_transfer_original_capacity';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.guard_company_transfer_original_reservation() FROM PUBLIC;

-- 2f. RegisteredPrincipalReturnApplication (short-close audit columns & post-short-close reversal guard)
ALTER TABLE public."RegisteredPrincipalReturnApplication"
  ADD COLUMN IF NOT EXISTS "closedShortAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "closedShortByUserId" TEXT,
  ADD COLUMN IF NOT EXISTS "closedShortReason" TEXT;

ALTER TABLE public."RegisteredPrincipalReturnApplication"
  DROP CONSTRAINT IF EXISTS "RegisteredPrincipalReturnApplication_closed_short_check",
  ADD CONSTRAINT "RegisteredPrincipalReturnApplication_closed_short_check" CHECK (
    (
      "closedShortAt" IS NULL
      AND "closedShortByUserId" IS NULL
      AND "closedShortReason" IS NULL
    )
    OR (
      "closedShortAt" IS NOT NULL
      AND "closedShortByUserId" IS NOT NULL
      AND nullif(btrim("closedShortReason"), '') IS NOT NULL
      AND "status" IN ('paid', 'withdrawn')
      AND "approvedYuan" IS NOT NULL
      AND "approvedYuan" = "paidYuan"
    )
  );

CREATE OR REPLACE FUNCTION public."jg_registered_principal_return_immutable"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND TG_TABLE_NAME = 'RegisteredPrincipalReturnApplication' THEN
    IF NEW."revision" = OLD."revision" + 1 THEN
      IF OLD."status" = 'draft'
         AND NEW."status" IN ('draft', 'pending', 'abandoned')
         AND NEW."id" = OLD."id"
         AND NEW."createdByUserId" = OLD."createdByUserId"
         AND NEW."createdAt" = OLD."createdAt"
         AND NEW."approvedYuan" IS NULL
         AND NEW."paidYuan" = 0
         AND NEW."closedShortAt" IS NULL
         AND NEW."closedShortByUserId" IS NULL
         AND NEW."closedShortReason" IS NULL THEN
        RETURN NEW;
      END IF;

      IF (to_jsonb(NEW) - ARRAY['status','approvedYuan','paidYuan','revision','closedShortAt','closedShortByUserId','closedShortReason']) =
         (to_jsonb(OLD) - ARRAY['status','approvedYuan','paidYuan','revision','closedShortAt','closedShortByUserId','closedShortReason']) AND (
        (
          NEW."paidYuan" >= OLD."paidYuan"
          AND OLD."closedShortAt" IS NULL
          AND (
            (
              OLD."status" = 'pending'
              AND NEW."status" IN ('pending','draft','rejected','withdrawn','approved')
              AND NEW."closedShortAt" IS NULL
              AND NEW."closedShortByUserId" IS NULL
              AND NEW."closedShortReason" IS NULL
            ) OR (
              OLD."status" IN ('approved','partially_paid')
              AND NEW."status" IN ('approved','partially_paid','paid','withdrawn')
              AND NEW."approvedYuan" <= OLD."approvedYuan"
              AND (
                (
                  NEW."closedShortAt" IS NULL
                  AND NEW."closedShortByUserId" IS NULL
                  AND NEW."closedShortReason" IS NULL
                ) OR (
                  NEW."closedShortAt" IS NOT NULL
                  AND NEW."closedShortByUserId" IS NOT NULL
                  AND nullif(btrim(NEW."closedShortReason"), '') IS NOT NULL
                  AND NEW."approvedYuan" < OLD."approvedYuan"
                  AND NEW."approvedYuan" = NEW."paidYuan"
                  AND NEW."status" IN ('paid', 'withdrawn')
                )
              )
            )
          )
        ) OR (
          OLD."status" IN ('partially_paid', 'paid')
          AND OLD."closedShortAt" IS NULL
          AND NEW."closedShortAt" IS NULL
          AND NEW."closedShortByUserId" IS NULL
          AND NEW."closedShortReason" IS NULL
          AND NEW."status" IN ('approved', 'partially_paid')
          AND NEW."approvedYuan" IS NOT DISTINCT FROM OLD."approvedYuan"
          AND NEW."paidYuan" >= 0
          AND NEW."paidYuan" < OLD."paidYuan"
        )
      ) THEN
        RETURN NEW;
      END IF;
    END IF;
  ELSIF TG_OP = 'UPDATE' AND TG_TABLE_NAME = 'RegisteredPrincipalReturnPayment' THEN
    IF OLD."status" = 'confirmed' AND NEW."status" = 'reversed' AND
      (to_jsonb(NEW) - ARRAY['status','reversedAt','reversedByUserId','reversalReason','reversalRegistrationId','reversalIdempotencyKey']) =
      (to_jsonb(OLD) - ARRAY['status','reversedAt','reversedByUserId','reversalReason','reversalRegistrationId','reversalIdempotencyKey']) THEN
      IF EXISTS (
        SELECT 1
        FROM public."RegisteredPrincipalReturnApplication" app
        WHERE app."id" = OLD."applicationId"
          AND app."closedShortAt" IS NOT NULL
      ) THEN
        RAISE EXCEPTION 'principal_return_reversal_blocked_after_short_close' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END IF;
  END IF;

  RAISE EXCEPTION 'principal return facts are append-only' USING ERRCODE = '23514';
END;
$$;
REVOKE ALL ON FUNCTION public."jg_registered_principal_return_immutable"() FROM PUBLIC;

-- =============================================================================
-- 3. CompanyTransfer V2 merged destination source batch (Requirement 1)
-- =============================================================================
DO $$
DECLARE
  rec RECORD;
BEGIN
  -- Drop any UNIQUE constraint on RegisteredCompanyTransferExecutionAllocation("receivedSourceBatchId")
  FOR rec IN
    SELECT c.conname
    FROM pg_catalog.pg_constraint c
    JOIN pg_catalog.pg_attribute a
      ON a.attrelid = c.conrelid
     AND a.attnum = ANY(c.conkey)
    WHERE c.conrelid = 'public."RegisteredCompanyTransferExecutionAllocation"'::regclass
      AND c.contype = 'u'
      AND array_length(c.conkey, 1) = 1
      AND a.attname = 'receivedSourceBatchId'
  LOOP
    EXECUTE pg_catalog.format(
      'ALTER TABLE public."RegisteredCompanyTransferExecutionAllocation" DROP CONSTRAINT %I',
      rec.conname
    );
  END LOOP;

  -- Fallback: drop any standalone unique index solely on ("receivedSourceBatchId")
  FOR rec IN
    SELECT idx_cls.relname AS index_name
    FROM pg_catalog.pg_index idx
    JOIN pg_catalog.pg_class idx_cls ON idx_cls.oid = idx.indexrelid
    JOIN pg_catalog.pg_attribute a
      ON a.attrelid = idx.indrelid
     AND a.attnum = ANY(idx.indkey)
    LEFT JOIN pg_catalog.pg_constraint c ON c.conindid = idx.indexrelid
    WHERE idx.indrelid = 'public."RegisteredCompanyTransferExecutionAllocation"'::regclass
      AND idx.indisunique
      AND NOT idx.indisprimary
      AND idx.indnkeyatts = 1
      AND idx.indnatts = 1
      AND a.attname = 'receivedSourceBatchId'
      AND c.oid IS NULL
  LOOP
    EXECUTE pg_catalog.format('DROP INDEX IF EXISTS public.%I', rec.index_name);
  END LOOP;
END
$$;
CREATE INDEX IF NOT EXISTS "RegCompanyTransferExecAlloc_receivedBatchId_idx"
  ON public."RegisteredCompanyTransferExecutionAllocation"("receivedSourceBatchId");

CREATE OR REPLACE FUNCTION public."jg_registered_company_transfer_execution_check"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  exec public."RegisteredCompanyTransferExecution";
  transfer public."CompanyTransfer";
  src_prior public."FundAccountBalanceRegistration";
  src_reg public."FundAccountBalanceRegistration";
  dst_prior public."FundAccountBalanceRegistration";
  dst_reg public."FundAccountBalanceRegistration";
  expected_yuan NUMERIC(24,4);
  confirmed_total BIGINT;
  alloc_total BIGINT;
  alloc_count INTEGER;
  distinct_received_count INTEGER;
  actor_is_finance_staff BOOLEAN := FALSE;
  alloc_row RECORD;
  recv_grp RECORD;
  held_transfer_yuan NUMERIC(24,4);
  legacy_alloc_yuan NUMERIC(24,4);
  src_batch_yuan NUMERIC(24,4);
BEGIN
  IF TG_TABLE_NAME = 'FundAccountBalanceRegistration' THEN
    IF NEW."kind" = 'company_transfer_out' THEN
      SELECT * INTO exec FROM public."RegisteredCompanyTransferExecution" WHERE "sourceRegistrationId" = NEW."id";
    ELSIF NEW."kind" = 'company_transfer_in' THEN
      SELECT * INTO exec FROM public."RegisteredCompanyTransferExecution" WHERE "destinationRegistrationId" = NEW."id";
    ELSE
      RETURN NULL;
    END IF;
    IF exec."id" IS NULL THEN
      RAISE EXCEPTION 'company_transfer_registration_requires_execution_fact' USING ERRCODE = '23514';
    END IF;
  ELSE
    SELECT * INTO STRICT exec FROM public."RegisteredCompanyTransferExecution" WHERE "id" = NEW."id";
  END IF;

  SELECT * INTO STRICT transfer FROM public."CompanyTransfer" WHERE "id" = exec."transferId";
  IF transfer."protocolVersion" <> 2 OR transfer."status" <> 'approved' THEN
    RAISE EXCEPTION 'company_transfer_v2_approved_required' USING ERRCODE = '23514';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public."User" actor
    JOIN public."UserPosition" assignment ON assignment."userId" = actor."id" AND assignment."projectId" IS NULL
    JOIN public."Position" position ON position."id" = assignment."positionId" AND position."key" = 'finance_staff'
    WHERE actor."id" = exec."executedByUserId" AND actor."isActive"
  ) INTO actor_is_finance_staff;

  IF NOT actor_is_finance_staff AND NOT exec."executedAsDirectorProxy" THEN
    RAISE EXCEPTION 'company_transfer_director_proxy_flag_required' USING ERRCODE = '23514';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public."RegisteredFundAccount" a
    WHERE a."id" = exec."sourceAccountId" AND a."kind" = 'company' AND a."companyEntityId" = transfer."sourceCompanyId"
  ) OR NOT EXISTS (
    SELECT 1 FROM public."RegisteredFundAccount" a
    WHERE a."id" = exec."destinationAccountId" AND a."kind" = 'company' AND a."companyEntityId" = transfer."destinationCompanyId"
  ) THEN
    RAISE EXCEPTION 'company_transfer_accounts_do_not_match_companies' USING ERRCODE = '23514';
  END IF;

  SELECT coalesce(sum("amountCents"), 0) INTO confirmed_total
  FROM public."RegisteredCompanyTransferExecution"
  WHERE "transferId" = transfer."id" AND "status" = 'confirmed';
  IF confirmed_total > transfer."amountCents" - transfer."voidedRemainingAmountCents" THEN
    RAISE EXCEPTION 'company_transfer_v2_approved_capacity_exceeded' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO STRICT src_prior FROM public."FundAccountBalanceRegistration" WHERE "id" = exec."sourcePreviousRegistrationId";
  SELECT * INTO STRICT src_reg FROM public."FundAccountBalanceRegistration" WHERE "id" = exec."sourceRegistrationId";
  SELECT * INTO STRICT dst_prior FROM public."FundAccountBalanceRegistration" WHERE "id" = exec."destinationPreviousRegistrationId";
  SELECT * INTO STRICT dst_reg FROM public."FundAccountBalanceRegistration" WHERE "id" = exec."destinationRegistrationId";

  expected_yuan := (exec."amountCents"::numeric / 100)::numeric(24,4);

  IF src_reg."kind" <> 'company_transfer_out'
    OR dst_reg."kind" <> 'company_transfer_in'
    OR src_reg."accountId" <> exec."sourceAccountId"
    OR src_prior."accountId" <> exec."sourceAccountId"
    OR src_reg."previousRegistrationId" IS DISTINCT FROM src_prior."id"
    OR dst_reg."accountId" <> exec."destinationAccountId"
    OR dst_prior."accountId" <> exec."destinationAccountId"
    OR dst_reg."previousRegistrationId" IS DISTINCT FROM dst_prior."id"
    OR src_reg."createdByUserId" <> exec."executedByUserId"
    OR dst_reg."createdByUserId" <> exec."executedByUserId"
    OR src_prior."balanceYuan" IS NULL
    OR dst_prior."balanceYuan" IS NULL
    OR exec."paidOn" < src_prior."asOfDate"
    OR exec."paidOn" < dst_prior."asOfDate"
    OR src_reg."balanceYuan" < 0
    OR src_reg."balanceYuan" <> src_prior."balanceYuan" - expected_yuan
    OR dst_reg."balanceYuan" <> dst_prior."balanceYuan" + expected_yuan THEN
    RAISE EXCEPTION 'company_transfer_v2_balance_or_date_conservation_failed' USING ERRCODE = '23514';
  END IF;

  SELECT coalesce(sum("amountCents"), 0), count(*)::int, count(DISTINCT "receivedSourceBatchId")::int
  INTO alloc_total, alloc_count, distinct_received_count
  FROM public."RegisteredCompanyTransferExecutionAllocation"
  WHERE "executionId" = exec."id";

  IF alloc_count <= 0 OR alloc_total <> exec."amountCents" THEN
    RAISE EXCEPTION 'company_transfer_v2_allocation_sum_mismatch' USING ERRCODE = '23514';
  END IF;

  -- Check every source batch belongs to src_prior and has sufficient unencumbered available balance
  FOR alloc_row IN
    SELECT a."sourceBatchId", a."receivedSourceBatchId", a."amountCents",
           (a."amountCents"::numeric / 100)::numeric(24,4) AS alloc_yuan,
           sb."registrationId" AS src_batch_reg_id,
           sb."amountYuan" AS src_batch_amount_yuan
    FROM public."RegisteredCompanyTransferExecutionAllocation" a
    JOIN public."FundAccountSourceBatch" sb ON sb."id" = a."sourceBatchId"
    WHERE a."executionId" = exec."id"
  LOOP
    IF alloc_row.src_batch_reg_id <> src_prior."id" THEN
      RAISE EXCEPTION 'company_transfer_v2_source_batch_not_in_prior' USING ERRCODE = '23514';
    END IF;

    WITH RECURSIVE ancestors("batchId", visited) AS (
      SELECT alloc_row."sourceBatchId", ARRAY[alloc_row."sourceBatchId"]
      UNION ALL
      SELECT parent."previousSourceBatchId", ancestors.visited || parent."previousSourceBatchId"
      FROM ancestors
      JOIN public."FundAccountSourceBatch" parent ON parent."id" = ancestors."batchId"
      WHERE parent."previousSourceBatchId" IS NOT NULL
        AND NOT parent."previousSourceBatchId" = ANY(ancestors.visited)
    )
    SELECT coalesce(sum(line."amountYuan"), 0)
    INTO held_transfer_yuan
    FROM public."RegisteredFundTransferLine" line
    JOIN public."RegisteredFundTransfer" tr ON tr."id" = line."transferId"
    JOIN ancestors anc ON anc."batchId" = line."sourceBatchId"
    WHERE tr."sourceAccountId" = exec."sourceAccountId"
      AND tr."status" IN ('pending_receipt', 'rejected_held');

    WITH RECURSIVE ancestors("batchId", visited) AS (
      SELECT alloc_row."sourceBatchId", ARRAY[alloc_row."sourceBatchId"]
      UNION ALL
      SELECT parent."previousSourceBatchId", ancestors.visited || parent."previousSourceBatchId"
      FROM ancestors
      JOIN public."FundAccountSourceBatch" parent ON parent."id" = ancestors."batchId"
      WHERE parent."previousSourceBatchId" IS NOT NULL
        AND NOT parent."previousSourceBatchId" = ANY(ancestors.visited)
    )
    SELECT coalesce(sum(pa."amountCents"), 0)::numeric / 100
    INTO legacy_alloc_yuan
    FROM public."RegisteredFundPaymentAllocation" pa
    JOIN ancestors anc ON anc."batchId" = pa."sourceBatchId"
    WHERE pa."accountId" = exec."sourceAccountId"
      AND NOT (pa."executionId" = ANY(coalesce(src_prior."coveredExecutionIds", ARRAY[]::TEXT[])));

    src_batch_yuan := alloc_row.src_batch_amount_yuan - held_transfer_yuan - legacy_alloc_yuan;
    IF src_batch_yuan < alloc_row.alloc_yuan THEN
      RAISE EXCEPTION 'company_transfer_v2_source_batch_insufficient_available' USING ERRCODE = '23514';
    END IF;
  END LOOP;

  -- Check each merged destination receivedSourceBatch group
  FOR recv_grp IN
    SELECT a."receivedSourceBatchId",
           count(*)::int AS cnt,
           (sum(a."amountCents")::numeric / 100)::numeric(24,4) AS group_yuan,
           count(DISTINCT sb."projectStatus")::int AS distinct_proj_status_cnt,
           count(DISTINCT coalesce(sb."projectId", ''))::int AS distinct_proj_id_cnt,
           min(sb."projectStatus") AS proj_status,
           min(sb."projectId") AS proj_id,
           min(sb."sourceStatus") AS single_status,
           min(sb."sourceName") AS single_name,
           bool_and(sb."sourceStatus" = 'known') AS all_known
    FROM public."RegisteredCompanyTransferExecutionAllocation" a
    JOIN public."FundAccountSourceBatch" sb ON sb."id" = a."sourceBatchId"
    WHERE a."executionId" = exec."id"
    GROUP BY a."receivedSourceBatchId"
  LOOP
    IF transfer."kind" = 'storage' AND (recv_grp.distinct_proj_status_cnt <> 1 OR recv_grp.distinct_proj_id_cnt <> 1) THEN
      RAISE EXCEPTION 'company_transfer_v2_destination_batch_provenance_mismatch' USING ERRCODE = '23514';
    END IF;

    IF NOT EXISTS (
      SELECT 1
      FROM public."FundAccountSourceBatch" rb
      WHERE rb."id" = recv_grp."receivedSourceBatchId"
        AND rb."registrationId" = dst_reg."id"
        AND rb."previousSourceBatchId" IS NULL
        AND rb."receivedTransferLineId" IS NULL
        AND rb."amountYuan" = recv_grp.group_yuan
        AND (
          (
            transfer."kind" = 'storage'
            AND rb."projectStatus" = recv_grp.proj_status
            AND rb."projectId" IS NOT DISTINCT FROM recv_grp.proj_id
            AND (
              (
                recv_grp.cnt = 1
                AND rb."sourceStatus" = recv_grp.single_status
                AND rb."sourceName" IS NOT DISTINCT FROM recv_grp.single_name
              )
              OR (
                recv_grp.cnt > 1
                AND (
                  (
                    recv_grp.all_known
                    AND rb."sourceStatus" = 'known'
                    AND rb."sourceName" IS NOT NULL
                    AND length(btrim(rb."sourceName")) > 0
                  )
                  OR (
                    NOT recv_grp.all_known
                    AND rb."sourceStatus" = 'pending'
                    AND rb."sourceName" IS NULL
                  )
                )
              )
            )
          )
          OR (
            transfer."kind" IN ('loan', 'repayment')
            AND rb."sourceStatus" = 'known'
            AND rb."sourceName" IS NOT NULL AND length(btrim(rb."sourceName")) > 0
            AND rb."projectId" IS NOT DISTINCT FROM transfer."destinationProjectId"
            AND rb."projectStatus" = CASE WHEN transfer."destinationProjectId" IS NULL THEN 'pending' ELSE 'project' END
          )
        )
    ) THEN
      RAISE EXCEPTION 'company_transfer_v2_destination_batch_provenance_mismatch' USING ERRCODE = '23514';
    END IF;
  END LOOP;

  -- Source batches carried 1:1 with exact debit and >= 0
  IF (SELECT count(*) FROM public."FundAccountSourceBatch" b WHERE b."registrationId" = src_reg."id")
    <> (SELECT count(*) FROM public."FundAccountSourceBatch" b WHERE b."registrationId" = src_prior."id")
    OR EXISTS (
      SELECT 1 FROM public."FundAccountSourceBatch" parent
      LEFT JOIN LATERAL (
        SELECT count(*) AS matches FROM public."FundAccountSourceBatch" child
        WHERE child."registrationId" = src_reg."id"
          AND child."previousSourceBatchId" = parent."id"
          AND child."lineNo" = parent."lineNo"
          AND child."sourceStatus" = parent."sourceStatus"
          AND child."sourceName" IS NOT DISTINCT FROM parent."sourceName"
          AND child."projectStatus" = parent."projectStatus"
          AND child."projectId" IS NOT DISTINCT FROM parent."projectId"
          AND child."amountYuan" = parent."amountYuan" - coalesce((
            SELECT (a."amountCents"::numeric / 100)::numeric(24,4)
            FROM public."RegisteredCompanyTransferExecutionAllocation" a
            WHERE a."executionId" = exec."id" AND a."sourceBatchId" = parent."id"
          ), 0)
          AND child."amountYuan" >= 0
      ) children ON true
      WHERE parent."registrationId" = src_prior."id" AND children.matches <> 1
    ) THEN
    RAISE EXCEPTION 'company_transfer_v2_source_batch_conservation_failed' USING ERRCODE = '23514';
  END IF;

  -- Destination carries all previous batches unchanged + exactly distinct_received_count received batches
  IF (SELECT count(*) FROM public."FundAccountSourceBatch" b WHERE b."registrationId" = dst_reg."id")
    <> (SELECT count(*) FROM public."FundAccountSourceBatch" b WHERE b."registrationId" = dst_prior."id") + distinct_received_count
    OR EXISTS (
      SELECT 1 FROM public."FundAccountSourceBatch" parent
      LEFT JOIN LATERAL (
        SELECT count(*) AS matches FROM public."FundAccountSourceBatch" child
        WHERE child."registrationId" = dst_reg."id"
          AND child."previousSourceBatchId" = parent."id"
          AND child."lineNo" = parent."lineNo"
          AND child."sourceStatus" = parent."sourceStatus"
          AND child."sourceName" IS NOT DISTINCT FROM parent."sourceName"
          AND child."projectStatus" = parent."projectStatus"
          AND child."projectId" IS NOT DISTINCT FROM parent."projectId"
          AND child."amountYuan" = parent."amountYuan"
      ) children ON true
      WHERE parent."registrationId" = dst_prior."id" AND children.matches <> 1
    ) THEN
    RAISE EXCEPTION 'company_transfer_v2_destination_batch_conservation_failed' USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public."jg_registered_company_transfer_execution_check"() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public."jg_registered_company_transfer_reversal_check"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  exec public."RegisteredCompanyTransferExecution";
  transfer public."CompanyTransfer";
  src_origin_reg public."FundAccountBalanceRegistration";
  dst_origin_reg public."FundAccountBalanceRegistration";
  src_rev_reg public."FundAccountBalanceRegistration";
  src_rev_prior public."FundAccountBalanceRegistration";
  dst_rev_reg public."FundAccountBalanceRegistration";
  dst_rev_prior public."FundAccountBalanceRegistration";
  expected_yuan NUMERIC(24,4);
  dst_grp RECORD;
  src_row RECORD;
  dst_desc_count INTEGER;
  dst_desc_id TEXT;
  dst_desc_amount NUMERIC(24,4);
  src_desc_count INTEGER;
  src_desc_id TEXT;
  held_transfer_yuan NUMERIC(24,4);
  legacy_alloc_yuan NUMERIC(24,4);
BEGIN
  IF TG_TABLE_NAME = 'FundAccountBalanceRegistration' THEN
    IF NEW."kind" = 'company_transfer_out_reversal' THEN
      SELECT * INTO exec FROM public."RegisteredCompanyTransferExecution" WHERE "sourceReversalRegistrationId" = NEW."id";
    ELSIF NEW."kind" = 'company_transfer_in_reversal' THEN
      SELECT * INTO exec FROM public."RegisteredCompanyTransferExecution" WHERE "destinationReversalRegistrationId" = NEW."id";
    ELSE
      RETURN NULL;
    END IF;
    IF exec."id" IS NULL THEN
      RAISE EXCEPTION 'company_transfer_reversal_registration_requires_reversed_execution' USING ERRCODE = '23514';
    END IF;
  ELSE
    IF NEW."status" <> 'reversed' THEN
      RETURN NULL;
    END IF;
    SELECT * INTO STRICT exec FROM public."RegisteredCompanyTransferExecution" WHERE "id" = NEW."id";
  END IF;

  IF exec."status" <> 'reversed'
    OR exec."sourceReversalRegistrationId" IS NULL
    OR exec."destinationReversalRegistrationId" IS NULL THEN
    RAISE EXCEPTION 'company_transfer_reversal_incomplete' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO STRICT transfer FROM public."CompanyTransfer" WHERE "id" = exec."transferId";
  IF transfer."voidedRemainingAmountCents" > 0 OR transfer."closedShortAt" IS NOT NULL THEN
    RAISE EXCEPTION 'company_transfer_reversal_blocked_after_short_close' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO STRICT src_origin_reg FROM public."FundAccountBalanceRegistration" WHERE "id" = exec."sourceRegistrationId";
  SELECT * INTO STRICT dst_origin_reg FROM public."FundAccountBalanceRegistration" WHERE "id" = exec."destinationRegistrationId";
  SELECT * INTO STRICT src_rev_reg FROM public."FundAccountBalanceRegistration" WHERE "id" = exec."sourceReversalRegistrationId";
  SELECT * INTO STRICT src_rev_prior FROM public."FundAccountBalanceRegistration" WHERE "id" = src_rev_reg."previousRegistrationId";
  SELECT * INTO STRICT dst_rev_reg FROM public."FundAccountBalanceRegistration" WHERE "id" = exec."destinationReversalRegistrationId";
  SELECT * INTO STRICT dst_rev_prior FROM public."FundAccountBalanceRegistration" WHERE "id" = dst_rev_reg."previousRegistrationId";

  IF EXISTS (
    SELECT 1 FROM public."FundAccountBalanceRegistration" corr
    WHERE corr."accountId" = exec."sourceAccountId"
      AND corr."status" = 'confirmed'
      AND corr."kind" = 'correction'
      AND corr."version" > src_origin_reg."version"
  ) OR EXISTS (
    SELECT 1 FROM public."FundAccountBalanceRegistration" corr
    WHERE corr."accountId" = exec."destinationAccountId"
      AND corr."status" = 'confirmed'
      AND corr."kind" = 'correction'
      AND corr."version" > dst_origin_reg."version"
  ) THEN
    RAISE EXCEPTION 'company_transfer_reversal_blocked_by_subsequent_correction' USING ERRCODE = '23514';
  END IF;

  expected_yuan := (exec."amountCents"::numeric / 100)::numeric(24,4);

  IF src_rev_reg."kind" <> 'company_transfer_out_reversal'
    OR dst_rev_reg."kind" <> 'company_transfer_in_reversal'
    OR src_rev_reg."accountId" <> exec."sourceAccountId"
    OR dst_rev_reg."accountId" <> exec."destinationAccountId"
    OR src_rev_reg."createdByUserId" <> exec."reversedByUserId"
    OR dst_rev_reg."createdByUserId" <> exec."reversedByUserId"
    OR src_rev_reg."balanceYuan" <> src_rev_prior."balanceYuan" + expected_yuan
    OR dst_rev_reg."balanceYuan" < 0
    OR dst_rev_reg."balanceYuan" <> dst_rev_prior."balanceYuan" - expected_yuan THEN
    RAISE EXCEPTION 'company_transfer_reversal_balance_conservation_failed' USING ERRCODE = '23514';
  END IF;

  CREATE TEMP TABLE IF NOT EXISTS pg_temp."jg_ct_rev_deltas" (
    "side" TEXT NOT NULL,
    "parentBatchId" TEXT NOT NULL,
    "deltaYuan" NUMERIC(24,4) NOT NULL
  ) ON COMMIT DROP;
  DELETE FROM pg_temp."jg_ct_rev_deltas";

  -- Destination received batches grouped by receivedSourceBatchId
  FOR dst_grp IN
    SELECT a."receivedSourceBatchId",
           (sum(a."amountCents")::numeric / 100)::numeric(24,4) AS total_yuan
    FROM public."RegisteredCompanyTransferExecutionAllocation" a
    WHERE a."executionId" = exec."id"
    GROUP BY a."receivedSourceBatchId"
  LOOP
    WITH RECURSIVE descendants("batchId", visited) AS (
      SELECT dst_grp."receivedSourceBatchId", ARRAY[dst_grp."receivedSourceBatchId"]
      UNION ALL
      SELECT child."id", descendants.visited || child."id"
      FROM descendants
      JOIN public."FundAccountSourceBatch" child
        ON child."previousSourceBatchId" = descendants."batchId"
      WHERE NOT child."id" = ANY(descendants.visited)
    )
    SELECT count(*)::int, min(b."id"), min(b."amountYuan")
    INTO dst_desc_count, dst_desc_id, dst_desc_amount
    FROM public."FundAccountSourceBatch" b
    JOIN descendants d ON d."batchId" = b."id"
    WHERE b."registrationId" = dst_rev_prior."id";

    IF dst_desc_count <> 1 OR dst_desc_id IS NULL OR dst_desc_amount < dst_grp.total_yuan THEN
      RAISE EXCEPTION 'company_transfer_reversal_destination_batch_consumed' USING ERRCODE = '23514';
    END IF;

    WITH RECURSIVE lineage("batchId", visited) AS (
      SELECT dst_grp."receivedSourceBatchId", ARRAY[dst_grp."receivedSourceBatchId"]
      UNION ALL
      SELECT child."id", lineage.visited || child."id"
      FROM lineage
      JOIN public."FundAccountSourceBatch" child
        ON child."previousSourceBatchId" = lineage."batchId"
      WHERE NOT child."id" = ANY(lineage.visited)
    )
    SELECT coalesce(sum(line."amountYuan"), 0)
    INTO held_transfer_yuan
    FROM public."RegisteredFundTransferLine" line
    JOIN public."RegisteredFundTransfer" tr ON tr."id" = line."transferId"
    JOIN lineage l ON l."batchId" = line."sourceBatchId"
    WHERE tr."sourceAccountId" = exec."destinationAccountId"
      AND tr."status" IN ('pending_receipt', 'rejected_held');

    WITH RECURSIVE lineage("batchId", visited) AS (
      SELECT dst_grp."receivedSourceBatchId", ARRAY[dst_grp."receivedSourceBatchId"]
      UNION ALL
      SELECT child."id", lineage.visited || child."id"
      FROM lineage
      JOIN public."FundAccountSourceBatch" child
        ON child."previousSourceBatchId" = lineage."batchId"
      WHERE NOT child."id" = ANY(lineage.visited)
    )
    SELECT coalesce(sum(pa."amountCents"), 0)::numeric / 100
    INTO legacy_alloc_yuan
    FROM public."RegisteredFundPaymentAllocation" pa
    JOIN lineage l ON l."batchId" = pa."sourceBatchId"
    WHERE pa."accountId" = exec."destinationAccountId"
      AND NOT (pa."executionId" = ANY(coalesce(dst_rev_prior."coveredExecutionIds", ARRAY[]::TEXT[])));

    IF dst_desc_amount - held_transfer_yuan - legacy_alloc_yuan < dst_grp.total_yuan THEN
      RAISE EXCEPTION 'company_transfer_reversal_destination_batch_occupied' USING ERRCODE = '23514';
    END IF;

    INSERT INTO pg_temp."jg_ct_rev_deltas" ("side", "parentBatchId", "deltaYuan")
    VALUES ('dst', dst_desc_id, -dst_grp.total_yuan);
  END LOOP;

  -- Source original batches restored individually
  FOR src_row IN
    SELECT a."sourceBatchId",
           (a."amountCents"::numeric / 100)::numeric(24,4) AS alloc_yuan
    FROM public."RegisteredCompanyTransferExecutionAllocation" a
    WHERE a."executionId" = exec."id"
  LOOP
    WITH RECURSIVE descendants("batchId", visited) AS (
      SELECT src_row."sourceBatchId", ARRAY[src_row."sourceBatchId"]
      UNION ALL
      SELECT child."id", descendants.visited || child."id"
      FROM descendants
      JOIN public."FundAccountSourceBatch" child
        ON child."previousSourceBatchId" = descendants."batchId"
      WHERE NOT child."id" = ANY(descendants.visited)
    )
    SELECT count(*)::int, min(b."id")
    INTO src_desc_count, src_desc_id
    FROM public."FundAccountSourceBatch" b
    JOIN descendants d ON d."batchId" = b."id"
    WHERE b."registrationId" = src_rev_prior."id";

    IF src_desc_count <> 1 OR src_desc_id IS NULL THEN
      RAISE EXCEPTION 'company_transfer_reversal_source_lineage_missing' USING ERRCODE = '23514';
    END IF;

    INSERT INTO pg_temp."jg_ct_rev_deltas" ("side", "parentBatchId", "deltaYuan")
    VALUES ('src', src_desc_id, src_row.alloc_yuan);
  END LOOP;

  IF (SELECT count(*) FROM public."FundAccountSourceBatch" b WHERE b."registrationId" = dst_rev_reg."id")
    <> (SELECT count(*) FROM public."FundAccountSourceBatch" b WHERE b."registrationId" = dst_rev_prior."id")
    OR EXISTS (
      SELECT 1 FROM public."FundAccountSourceBatch" parent
      LEFT JOIN LATERAL (
        SELECT count(*) AS matches FROM public."FundAccountSourceBatch" child
        WHERE child."registrationId" = dst_rev_reg."id"
          AND child."previousSourceBatchId" = parent."id"
          AND child."lineNo" = parent."lineNo"
          AND child."sourceStatus" = parent."sourceStatus"
          AND child."sourceName" IS NOT DISTINCT FROM parent."sourceName"
          AND child."projectStatus" = parent."projectStatus"
          AND child."projectId" IS NOT DISTINCT FROM parent."projectId"
          AND child."amountYuan" = parent."amountYuan" + coalesce((
            SELECT sum(d."deltaYuan") FROM pg_temp."jg_ct_rev_deltas" d
            WHERE d."side" = 'dst' AND d."parentBatchId" = parent."id"
          ), 0)
          AND child."amountYuan" >= 0
      ) children ON true
      WHERE parent."registrationId" = dst_rev_prior."id" AND children.matches <> 1
    ) THEN
    RAISE EXCEPTION 'company_transfer_reversal_destination_batches_invalid' USING ERRCODE = '23514';
  END IF;

  IF (SELECT count(*) FROM public."FundAccountSourceBatch" b WHERE b."registrationId" = src_rev_reg."id")
    <> (SELECT count(*) FROM public."FundAccountSourceBatch" b WHERE b."registrationId" = src_rev_prior."id")
    OR EXISTS (
      SELECT 1 FROM public."FundAccountSourceBatch" parent
      LEFT JOIN LATERAL (
        SELECT count(*) AS matches FROM public."FundAccountSourceBatch" child
        WHERE child."registrationId" = src_rev_reg."id"
          AND child."previousSourceBatchId" = parent."id"
          AND child."lineNo" = parent."lineNo"
          AND child."sourceStatus" = parent."sourceStatus"
          AND child."sourceName" IS NOT DISTINCT FROM parent."sourceName"
          AND child."projectStatus" = parent."projectStatus"
          AND child."projectId" IS NOT DISTINCT FROM parent."projectId"
          AND child."amountYuan" = parent."amountYuan" + coalesce((
            SELECT sum(d."deltaYuan") FROM pg_temp."jg_ct_rev_deltas" d
            WHERE d."side" = 'src' AND d."parentBatchId" = parent."id"
          ), 0)
          AND child."amountYuan" >= 0
      ) children ON true
      WHERE parent."registrationId" = src_rev_prior."id" AND children.matches <> 1
    ) THEN
    RAISE EXCEPTION 'company_transfer_reversal_source_batches_invalid' USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public."jg_registered_company_transfer_reversal_check"() FROM PUBLIC;

-- =============================================================================
-- 4. OutboundLoan approval-mode short-close & 0-disbursed full void
-- =============================================================================
ALTER TABLE public."OutboundLoan"
  ADD COLUMN IF NOT EXISTS "voidedRemainingYuan" DECIMAL(24, 4) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "closedShortAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "closedShortByUserId" TEXT,
  ADD COLUMN IF NOT EXISTS "closedShortReason" TEXT;

ALTER TABLE public."OutboundLoan"
  DROP CONSTRAINT IF EXISTS "OutboundLoan_mode_tuple_chk",
  ADD CONSTRAINT "OutboundLoan_mode_tuple_chk" CHECK (
    "voidedRemainingYuan" >= 0
    AND (
      (
        "entryMode" = 'approval'
        AND "preferredFundingChannel" IN ('company', 'public_cash')
        AND "disbursedOn" IS NULL
        AND "fundingChannel" IS NULL
        AND "openingTreatment" IS NULL
        AND "anchorAsOfDate" IS NULL
        AND "accountId" IS NULL
        AND "scopeKey" IS NULL
        AND "accountNameSnapshot" IS NULL
        AND "companyEntityId" IS NULL
        AND "externalChannelLabel" IS NULL
        AND "evidenceReference" IS NULL
        AND "custodianUserId" IS NULL
        AND "registrationId" IS NULL
        AND "confirmedAt" IS NULL
        AND "confirmedByUserId" IS NULL
        AND "reviewNote" IS NULL
        AND "returnedAt" IS NULL
        AND "returnedByUserId" IS NULL
        AND "returnReason" IS NULL
        AND "cancelledAt" IS NULL
        AND "cancelledByUserId" IS NULL
        AND "cancelReason" IS NULL
        AND "reversedAt" IS NULL
        AND "reversedByUserId" IS NULL
        AND "reversalReason" IS NULL
        AND "reversalRegistrationId" IS NULL
        AND "reversalIdempotencyKey" IS NULL
        AND (
          ("status" = 'draft' AND "approvedAt" IS NULL AND "rejectedAt" IS NULL AND "disbursedYuan" = 0 AND "voidedRemainingYuan" = 0 AND "closedShortAt" IS NULL AND "closedShortByUserId" IS NULL AND "closedShortReason" IS NULL)
          OR (
            "status" = 'abandoned'
            AND "rejectedAt" IS NULL
            AND "disbursedYuan" = 0
            AND (
              ("approvedAt" IS NULL AND "voidedRemainingYuan" = 0 AND "closedShortAt" IS NULL AND "closedShortByUserId" IS NULL AND "closedShortReason" IS NULL)
              OR ("approvalInstanceId" IS NOT NULL AND "approvedAt" IS NOT NULL AND "withdrawnAt" IS NULL AND "voidedRemainingYuan" = "amountYuan" AND "closedShortAt" IS NOT NULL AND "closedShortByUserId" IS NOT NULL AND nullif(btrim("closedShortReason"), '') IS NOT NULL)
            )
          )
          OR ("status" = 'approval_pending' AND "approvalInstanceId" IS NOT NULL AND "approvedAt" IS NULL AND "rejectedAt" IS NULL AND "withdrawnAt" IS NULL AND "disbursedYuan" = 0 AND "voidedRemainingYuan" = 0 AND "closedShortAt" IS NULL AND "closedShortByUserId" IS NULL AND "closedShortReason" IS NULL)
          OR ("status" = 'rejected' AND "approvalInstanceId" IS NOT NULL AND "approvedAt" IS NULL AND "rejectedAt" IS NOT NULL AND "withdrawnAt" IS NULL AND "disbursedYuan" = 0 AND "voidedRemainingYuan" = 0 AND "closedShortAt" IS NULL AND "closedShortByUserId" IS NULL AND "closedShortReason" IS NULL)
          OR ("status" = 'withdrawn' AND "approvalInstanceId" IS NOT NULL AND "approvedAt" IS NULL AND "rejectedAt" IS NULL AND "withdrawnAt" IS NOT NULL AND "disbursedYuan" = 0 AND "voidedRemainingYuan" = 0 AND "closedShortAt" IS NULL AND "closedShortByUserId" IS NULL AND "closedShortReason" IS NULL)
          OR ("status" = 'approved_pending_disbursement' AND "approvalInstanceId" IS NOT NULL AND "approvedAt" IS NOT NULL AND "rejectedAt" IS NULL AND "withdrawnAt" IS NULL AND "disbursedYuan" = 0 AND "voidedRemainingYuan" = 0 AND "closedShortAt" IS NULL AND "closedShortByUserId" IS NULL AND "closedShortReason" IS NULL)
          OR ("status" = 'partially_disbursed' AND "approvalInstanceId" IS NOT NULL AND "approvedAt" IS NOT NULL AND "rejectedAt" IS NULL AND "withdrawnAt" IS NULL AND "disbursedYuan" > 0 AND "disbursedYuan" < "amountYuan" AND "voidedRemainingYuan" = 0 AND "closedShortAt" IS NULL AND "closedShortByUserId" IS NULL AND "closedShortReason" IS NULL)
          OR (
            "status" = 'disbursed'
            AND "approvalInstanceId" IS NOT NULL
            AND "approvedAt" IS NOT NULL
            AND "rejectedAt" IS NULL
            AND "withdrawnAt" IS NULL
            AND "disbursedYuan" > 0
            AND "disbursedYuan" + "voidedRemainingYuan" = "amountYuan"
            AND (
              ("voidedRemainingYuan" = 0 AND "closedShortAt" IS NULL AND "closedShortByUserId" IS NULL AND "closedShortReason" IS NULL)
              OR ("voidedRemainingYuan" > 0 AND "closedShortAt" IS NOT NULL AND "closedShortByUserId" IS NOT NULL AND nullif(btrim("closedShortReason"), '') IS NOT NULL)
            )
          )
        )
      ) OR (
        "entryMode" = 'backfill'
        AND "disbursedYuan" = 0
        AND "voidedRemainingYuan" = 0
        AND "closedShortAt" IS NULL
        AND "closedShortByUserId" IS NULL
        AND "closedShortReason" IS NULL
        AND "preferredFundingChannel" IS NULL
        AND "approvalInstanceId" IS NULL
        AND "approvedAt" IS NULL
        AND "rejectedAt" IS NULL
        AND "withdrawnAt" IS NULL
        AND "disbursedOn" IS NOT NULL AND "disbursedOn" ~ '^\d{4}-\d{2}-\d{2}$'
        AND nullif(btrim("evidenceReference"), '') IS NOT NULL
        AND (
          (
            "fundingChannel" = 'public_cash'
            AND "openingTreatment" IN ('included_in_opening', 'post_opening_deduct')
            AND "anchorAsOfDate" IS NOT NULL AND "anchorAsOfDate" ~ '^\d{4}-\d{2}-\d{2}$'
            AND "accountId" IS NOT NULL
            AND "scopeKey" = 'public_cash'
            AND nullif(btrim("accountNameSnapshot"), '') IS NOT NULL
            AND "companyEntityId" IS NULL
            AND "externalChannelLabel" IS NULL
          ) OR (
            "fundingChannel" = 'company'
            AND "openingTreatment" IN ('included_in_opening', 'post_opening_deduct')
            AND "anchorAsOfDate" IS NOT NULL AND "anchorAsOfDate" ~ '^\d{4}-\d{2}-\d{2}$'
            AND "accountId" IS NOT NULL
            AND "companyEntityId" IS NOT NULL
            AND "scopeKey" = ('company:' || "companyEntityId")
            AND nullif(btrim("accountNameSnapshot"), '') IS NOT NULL
            AND "externalChannelLabel" IS NULL
          ) OR (
            "fundingChannel" = 'external_channel'
            AND "openingTreatment" = 'included_in_opening'
            AND "anchorAsOfDate" IS NULL
            AND "accountId" IS NULL
            AND "scopeKey" IS NULL
            AND "accountNameSnapshot" IS NULL
            AND "companyEntityId" IS NULL
            AND nullif(btrim("externalChannelLabel"), '') IS NOT NULL
            AND "custodianUserId" IS NULL
            AND "registrationId" IS NULL
            AND "reversalRegistrationId" IS NULL
          )
        )
        AND (
          "fundingChannel" = 'external_channel'
          OR ("openingTreatment" = 'included_in_opening' AND "disbursedOn" <= "anchorAsOfDate")
          OR ("openingTreatment" = 'post_opening_deduct' AND "disbursedOn" >= "anchorAsOfDate")
        )
        AND (
          (
            "status" IN ('draft', 'pending_review')
            AND ("fundingChannel" <> 'public_cash' OR "openingTreatment" = 'included_in_opening')
            AND "registrationId" IS NULL
            AND "confirmedAt" IS NULL
            AND "confirmedByUserId" IS NULL
            AND "returnedAt" IS NULL
            AND "returnedByUserId" IS NULL
            AND "returnReason" IS NULL
            AND "cancelledAt" IS NULL
            AND "cancelledByUserId" IS NULL
            AND "cancelReason" IS NULL
            AND "reversedAt" IS NULL
            AND "reversedByUserId" IS NULL
            AND "reversalReason" IS NULL
            AND "reversalRegistrationId" IS NULL
            AND "reversalIdempotencyKey" IS NULL
          ) OR (
            "status" = 'returned'
            AND ("fundingChannel" <> 'public_cash' OR "openingTreatment" = 'included_in_opening')
            AND "registrationId" IS NULL
            AND "confirmedAt" IS NULL
            AND "confirmedByUserId" IS NULL
            AND "returnedAt" IS NOT NULL
            AND "returnedByUserId" IS NOT NULL
            AND nullif(btrim("returnReason"), '') IS NOT NULL
            AND "cancelledAt" IS NULL
            AND "cancelledByUserId" IS NULL
            AND "cancelReason" IS NULL
            AND "reversedAt" IS NULL
            AND "reversedByUserId" IS NULL
            AND "reversalReason" IS NULL
            AND "reversalRegistrationId" IS NULL
            AND "reversalIdempotencyKey" IS NULL
          ) OR (
            "status" = 'cancelled'
            AND ("fundingChannel" <> 'public_cash' OR "openingTreatment" = 'included_in_opening')
            AND "registrationId" IS NULL
            AND "confirmedAt" IS NULL
            AND "confirmedByUserId" IS NULL
            AND "cancelledAt" IS NOT NULL
            AND "cancelledByUserId" IS NOT NULL
            AND nullif(btrim("cancelReason"), '') IS NOT NULL
            AND "reversedAt" IS NULL
            AND "reversedByUserId" IS NULL
            AND "reversalReason" IS NULL
            AND "reversalRegistrationId" IS NULL
            AND "reversalIdempotencyKey" IS NULL
          ) OR (
            "status" = 'confirmed'
            AND "confirmedAt" IS NOT NULL
            AND "confirmedByUserId" IS NOT NULL
            AND "cancelledAt" IS NULL
            AND "cancelledByUserId" IS NULL
            AND "cancelReason" IS NULL
            AND "reversedAt" IS NULL
            AND "reversedByUserId" IS NULL
            AND "reversalReason" IS NULL
            AND "reversalRegistrationId" IS NULL
            AND "reversalIdempotencyKey" IS NULL
            AND (
              ("openingTreatment" = 'post_opening_deduct' AND "registrationId" IS NOT NULL)
              OR ("openingTreatment" = 'included_in_opening' AND "registrationId" IS NULL)
            )
          ) OR (
            "status" = 'reversed'
            AND "confirmedAt" IS NOT NULL
            AND "confirmedByUserId" IS NOT NULL
            AND "cancelledAt" IS NULL
            AND "cancelledByUserId" IS NULL
            AND "cancelReason" IS NULL
            AND "reversedAt" IS NOT NULL
            AND "reversedByUserId" IS NOT NULL
            AND nullif(btrim("reversalReason"), '') IS NOT NULL
            AND nullif(btrim("reversalIdempotencyKey"), '') IS NOT NULL
            AND (
              ("openingTreatment" = 'post_opening_deduct' AND "registrationId" IS NOT NULL AND "reversalRegistrationId" IS NOT NULL)
              OR ("openingTreatment" = 'included_in_opening' AND "registrationId" IS NULL AND "reversalRegistrationId" IS NULL)
            )
          )
        )
      )
    )
  );

CREATE OR REPLACE FUNCTION public."jg_outbound_loan_immutable"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  allow_evidence_post_upload BOOLEAN := false;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'outbound loan records cannot be deleted' USING ERRCODE = '23514';
  END IF;

  IF NEW."entryMode" IS DISTINCT FROM OLD."entryMode"
    OR NEW."id" <> OLD."id"
    OR NEW."code" <> OLD."code"
    OR NEW."createdByUserId" <> OLD."createdByUserId"
    OR NEW."idempotencyKey" <> OLD."idempotencyKey" THEN
    RAISE EXCEPTION 'outbound loan identity and entryMode are permanently immutable' USING ERRCODE = '23514';
  END IF;

  IF OLD."entryMode" = 'backfill' THEN
    IF OLD."status" IN ('reversed', 'cancelled') THEN
      RAISE EXCEPTION 'terminal outbound loan backfill record is permanently immutable' USING ERRCODE = '23514';
    END IF;
    IF OLD."status" = 'confirmed' THEN
      IF NEW."status" <> 'reversed' THEN
        RAISE EXCEPTION 'confirmed outbound loan backfill record can only transition to reversed' USING ERRCODE = '23514';
      END IF;
      IF (to_jsonb(NEW) - ARRAY['status', 'reversedAt', 'reversedByUserId', 'reversalReason', 'reversalRegistrationId', 'reversalIdempotencyKey', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'reversedAt', 'reversedByUserId', 'reversalReason', 'reversalRegistrationId', 'reversalIdempotencyKey', 'updatedAt']) THEN
        RAISE EXCEPTION 'confirmed outbound loan backfill core facts are immutable during reversal' USING ERRCODE = '23514';
      END IF;
    ELSIF OLD."status" = 'pending_review' THEN
      IF NEW."status" = 'confirmed' THEN
        IF OLD."openingTreatment" = 'post_opening_deduct' THEN
          IF (to_jsonb(NEW) - ARRAY['status', 'confirmedAt', 'confirmedByUserId', 'reviewNote', 'registrationId', 'updatedAt'])
            IS DISTINCT FROM
            (to_jsonb(OLD) - ARRAY['status', 'confirmedAt', 'confirmedByUserId', 'reviewNote', 'registrationId', 'updatedAt']) THEN
            RAISE EXCEPTION 'pending_review post_opening_deduct outbound loan backfill core facts cannot be altered during confirmation' USING ERRCODE = '23514';
          END IF;
        ELSE
          IF (to_jsonb(NEW) - ARRAY['status', 'confirmedAt', 'confirmedByUserId', 'reviewNote', 'updatedAt'])
            IS DISTINCT FROM
            (to_jsonb(OLD) - ARRAY['status', 'confirmedAt', 'confirmedByUserId', 'reviewNote', 'updatedAt']) THEN
            RAISE EXCEPTION 'pending_review outbound loan backfill core facts cannot be altered during confirmation' USING ERRCODE = '23514';
          END IF;
        END IF;
      ELSIF NEW."status" = 'returned' THEN
        IF (to_jsonb(NEW) - ARRAY['status', 'returnedAt', 'returnedByUserId', 'returnReason', 'updatedAt'])
          IS DISTINCT FROM
          (to_jsonb(OLD) - ARRAY['status', 'returnedAt', 'returnedByUserId', 'returnReason', 'updatedAt']) THEN
          RAISE EXCEPTION 'pending_review outbound loan backfill core facts cannot be altered when returned' USING ERRCODE = '23514';
        END IF;
      ELSIF NEW."status" = 'draft' THEN
        IF (to_jsonb(NEW) - ARRAY['status', 'updatedAt'])
          IS DISTINCT FROM
          (to_jsonb(OLD) - ARRAY['status', 'updatedAt']) THEN
          RAISE EXCEPTION 'pending_review outbound loan backfill core facts cannot be altered when withdrawn to draft' USING ERRCODE = '23514';
        END IF;
      ELSE
        RAISE EXCEPTION 'pending_review outbound loan backfill can only be confirmed, returned, or withdrawn to draft' USING ERRCODE = '23514';
      END IF;
    ELSIF OLD."status" = 'draft' THEN
      IF NEW."status" = 'draft' THEN
        IF NEW."revision" < OLD."revision"
          OR NEW."openingTreatment" IS DISTINCT FROM OLD."openingTreatment" THEN
          RAISE EXCEPTION 'draft outbound loan backfill edit must retain openingTreatment' USING ERRCODE = '23514';
        END IF;
      ELSIF NEW."status" = 'pending_review' THEN
        IF NEW."revision" <> OLD."revision" + 1
          OR NEW."openingTreatment" IS DISTINCT FROM OLD."openingTreatment" THEN
          RAISE EXCEPTION 'draft outbound loan backfill resubmit must increment revision and retain openingTreatment' USING ERRCODE = '23514';
        END IF;
      ELSIF NEW."status" = 'cancelled' THEN
        IF (to_jsonb(NEW) - ARRAY['status', 'cancelledAt', 'cancelledByUserId', 'cancelReason', 'updatedAt'])
          IS DISTINCT FROM
          (to_jsonb(OLD) - ARRAY['status', 'cancelledAt', 'cancelledByUserId', 'cancelReason', 'updatedAt']) THEN
          RAISE EXCEPTION 'draft outbound loan backfill core facts cannot be altered when cancelled' USING ERRCODE = '23514';
        END IF;
      ELSE
        RAISE EXCEPTION 'draft outbound loan backfill can only be edited, resubmitted, or cancelled' USING ERRCODE = '23514';
      END IF;
    ELSIF OLD."status" = 'returned' THEN
      IF NEW."status" = 'pending_review' THEN
        IF NEW."revision" <> OLD."revision" + 1
          OR NEW."openingTreatment" IS DISTINCT FROM OLD."openingTreatment" THEN
          RAISE EXCEPTION 'returned outbound loan backfill resubmit must increment revision and retain openingTreatment' USING ERRCODE = '23514';
        END IF;
      ELSIF NEW."status" = 'cancelled' THEN
        IF (to_jsonb(NEW) - ARRAY['status', 'cancelledAt', 'cancelledByUserId', 'cancelReason', 'updatedAt'])
          IS DISTINCT FROM
          (to_jsonb(OLD) - ARRAY['status', 'cancelledAt', 'cancelledByUserId', 'cancelReason', 'updatedAt']) THEN
          RAISE EXCEPTION 'returned outbound loan backfill core facts cannot be altered when cancelled' USING ERRCODE = '23514';
        END IF;
      ELSE
        RAISE EXCEPTION 'returned outbound loan backfill can only be resubmitted or cancelled' USING ERRCODE = '23514';
      END IF;
    END IF;
  ELSE
    allow_evidence_post_upload := (OLD."evidenceFileId" IS NULL AND NEW."evidenceFileId" IS NOT NULL);
    IF OLD."status" = 'approval_pending' THEN
      IF NEW."status" = 'approved_pending_disbursement' THEN
        IF (to_jsonb(NEW) - CASE WHEN allow_evidence_post_upload THEN ARRAY['status', 'approvedAt', 'evidenceFileId', 'updatedAt'] ELSE ARRAY['status', 'approvedAt', 'updatedAt'] END)
          IS DISTINCT FROM
          (to_jsonb(OLD) - CASE WHEN allow_evidence_post_upload THEN ARRAY['status', 'approvedAt', 'evidenceFileId', 'updatedAt'] ELSE ARRAY['status', 'approvedAt', 'updatedAt'] END) THEN
          RAISE EXCEPTION 'approval_pending outbound loan core facts are immutable during approval' USING ERRCODE = '23514';
        END IF;
      ELSIF NEW."status" = 'rejected' THEN
        IF (to_jsonb(NEW) - CASE WHEN allow_evidence_post_upload THEN ARRAY['status', 'rejectedAt', 'evidenceFileId', 'updatedAt'] ELSE ARRAY['status', 'rejectedAt', 'updatedAt'] END)
          IS DISTINCT FROM
          (to_jsonb(OLD) - CASE WHEN allow_evidence_post_upload THEN ARRAY['status', 'rejectedAt', 'evidenceFileId', 'updatedAt'] ELSE ARRAY['status', 'rejectedAt', 'updatedAt'] END) THEN
          RAISE EXCEPTION 'approval_pending outbound loan core facts are immutable during rejection' USING ERRCODE = '23514';
        END IF;
      ELSIF NEW."status" IN ('withdrawn', 'draft') THEN
        IF (to_jsonb(NEW) - CASE WHEN allow_evidence_post_upload THEN ARRAY['status', 'withdrawnAt', 'evidenceFileId', 'updatedAt'] ELSE ARRAY['status', 'withdrawnAt', 'updatedAt'] END)
          IS DISTINCT FROM
          (to_jsonb(OLD) - CASE WHEN allow_evidence_post_upload THEN ARRAY['status', 'withdrawnAt', 'evidenceFileId', 'updatedAt'] ELSE ARRAY['status', 'withdrawnAt', 'updatedAt'] END) THEN
          RAISE EXCEPTION 'approval_pending outbound loan core facts are immutable during withdrawal' USING ERRCODE = '23514';
        END IF;
      ELSIF NEW."status" = 'approval_pending' AND allow_evidence_post_upload THEN
        IF (to_jsonb(NEW) - ARRAY['evidenceFileId', 'updatedAt'])
          IS DISTINCT FROM
          (to_jsonb(OLD) - ARRAY['evidenceFileId', 'updatedAt']) THEN
          RAISE EXCEPTION 'approval_pending outbound loan core facts cannot be altered during evidence upload' USING ERRCODE = '23514';
        END IF;
      ELSE
        RAISE EXCEPTION 'invalid status transition from approval_pending outbound loan' USING ERRCODE = '23514';
      END IF;
    ELSIF OLD."status" = 'draft' THEN
      IF NEW."status" NOT IN ('draft', 'approval_pending', 'abandoned') THEN
        RAISE EXCEPTION 'draft outbound loan can only stay draft, submit to approval_pending, or be abandoned' USING ERRCODE = '23514';
      END IF;
      IF NEW."revision" < OLD."revision" OR NEW."disbursedYuan" <> 0 OR NEW."approvedAt" IS NOT NULL OR NEW."rejectedAt" IS NOT NULL THEN
        RAISE EXCEPTION 'draft outbound loan transition invariants violated' USING ERRCODE = '23514';
      END IF;
    ELSIF OLD."status" = 'abandoned' THEN
      RAISE EXCEPTION 'abandoned outbound loan is permanently immutable' USING ERRCODE = '23514';
    ELSIF OLD."status" IN ('rejected', 'withdrawn') THEN
      IF NEW."status" <> 'approval_pending' OR NEW."revision" <> OLD."revision" + 1 THEN
        RAISE EXCEPTION 'rejected or withdrawn outbound loan can only be resubmitted with incremented revision' USING ERRCODE = '23514';
      END IF;
    ELSIF OLD."status" IN ('approved_pending_disbursement', 'partially_disbursed', 'disbursed') THEN
      IF OLD."status" = 'approved_pending_disbursement' AND NEW."status" = 'abandoned' THEN
        IF OLD."disbursedYuan" <> 0 OR NEW."disbursedYuan" <> 0 OR NEW."voidedRemainingYuan" <> OLD."amountYuan" THEN
          RAISE EXCEPTION 'approved outbound loan full void requires zero disbursed amount' USING ERRCODE = '23514';
        END IF;
        IF (to_jsonb(NEW) - CASE WHEN allow_evidence_post_upload THEN ARRAY['status', 'voidedRemainingYuan', 'closedShortAt', 'closedShortByUserId', 'closedShortReason', 'evidenceFileId', 'updatedAt'] ELSE ARRAY['status', 'voidedRemainingYuan', 'closedShortAt', 'closedShortByUserId', 'closedShortReason', 'updatedAt'] END)
          IS DISTINCT FROM
          (to_jsonb(OLD) - CASE WHEN allow_evidence_post_upload THEN ARRAY['status', 'voidedRemainingYuan', 'closedShortAt', 'closedShortByUserId', 'closedShortReason', 'evidenceFileId', 'updatedAt'] ELSE ARRAY['status', 'voidedRemainingYuan', 'closedShortAt', 'closedShortByUserId', 'closedShortReason', 'updatedAt'] END) THEN
          RAISE EXCEPTION 'approved outbound loan core facts are permanently immutable' USING ERRCODE = '23514';
        END IF;
      ELSIF OLD."status" IN ('approved_pending_disbursement', 'partially_disbursed') AND NEW."status" = 'disbursed' AND NEW."voidedRemainingYuan" > 0 THEN
        IF OLD."voidedRemainingYuan" <> 0 OR NEW."disbursedYuan" <= 0 OR NEW."disbursedYuan" + NEW."voidedRemainingYuan" <> OLD."amountYuan" THEN
          RAISE EXCEPTION 'approved outbound loan short-close invariants violated' USING ERRCODE = '23514';
        END IF;
        IF (to_jsonb(NEW) - CASE WHEN allow_evidence_post_upload THEN ARRAY['status', 'disbursedYuan', 'voidedRemainingYuan', 'closedShortAt', 'closedShortByUserId', 'closedShortReason', 'evidenceFileId', 'updatedAt'] ELSE ARRAY['status', 'disbursedYuan', 'voidedRemainingYuan', 'closedShortAt', 'closedShortByUserId', 'closedShortReason', 'updatedAt'] END)
          IS DISTINCT FROM
          (to_jsonb(OLD) - CASE WHEN allow_evidence_post_upload THEN ARRAY['status', 'disbursedYuan', 'voidedRemainingYuan', 'closedShortAt', 'closedShortByUserId', 'closedShortReason', 'evidenceFileId', 'updatedAt'] ELSE ARRAY['status', 'disbursedYuan', 'voidedRemainingYuan', 'closedShortAt', 'closedShortByUserId', 'closedShortReason', 'updatedAt'] END) THEN
          RAISE EXCEPTION 'approved outbound loan core facts are permanently immutable' USING ERRCODE = '23514';
        END IF;
      ELSE
        IF NEW."status" NOT IN ('approved_pending_disbursement', 'partially_disbursed', 'disbursed') THEN
          RAISE EXCEPTION 'approved outbound loan cannot revert to pre-approval status' USING ERRCODE = '23514';
        END IF;
        IF (to_jsonb(NEW) - CASE WHEN allow_evidence_post_upload THEN ARRAY['status', 'disbursedYuan', 'evidenceFileId', 'updatedAt'] ELSE ARRAY['status', 'disbursedYuan', 'updatedAt'] END)
          IS DISTINCT FROM
          (to_jsonb(OLD) - CASE WHEN allow_evidence_post_upload THEN ARRAY['status', 'disbursedYuan', 'evidenceFileId', 'updatedAt'] ELSE ARRAY['status', 'disbursedYuan', 'updatedAt'] END) THEN
          RAISE EXCEPTION 'approved outbound loan core facts are permanently immutable' USING ERRCODE = '23514';
        END IF;
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public."jg_outbound_loan_immutable"() FROM PUBLIC;

-- Update jg_outbound_loan_disb_cap_check() and trigger to enforce voidedRemainingYuan cap & short-close / full-void states
CREATE OR REPLACE FUNCTION public."jg_outbound_loan_disb_cap_check"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  loan_id TEXT;
  loan public."OutboundLoan";
  total_rows INTEGER;
  confirmed_sum NUMERIC(24,4);
BEGIN
  IF TG_TABLE_NAME = 'OutboundLoan' THEN
    loan_id := NEW."id";
  ELSE
    loan_id := NEW."outboundLoanId";
  END IF;

  SELECT * INTO STRICT loan FROM public."OutboundLoan" WHERE "id" = loan_id;

  SELECT count(*)::int,
         coalesce(sum(CASE WHEN d."status" = 'confirmed' THEN d."amountYuan" ELSE 0 END), 0)
  INTO total_rows, confirmed_sum
  FROM public."OutboundLoanDisbursement" d
  WHERE d."outboundLoanId" = loan."id";

  IF loan."entryMode" = 'backfill' THEN
    IF total_rows > 0 OR loan."disbursedYuan" <> 0 THEN
      RAISE EXCEPTION 'backfill outbound loan cannot have OutboundLoanDisbursement rows' USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
  END IF;

  IF loan."approvedAt" IS NULL THEN
    IF total_rows > 0 OR loan."disbursedYuan" <> 0 THEN
      RAISE EXCEPTION 'unapproved outbound loan cannot have disbursement rows' USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
  END IF;

  IF confirmed_sum > loan."amountYuan" - loan."voidedRemainingYuan"
    OR loan."disbursedYuan" <> confirmed_sum
    OR (
      confirmed_sum = 0
      AND NOT (
        (loan."voidedRemainingYuan" = 0 AND loan."status" = 'approved_pending_disbursement')
        OR (loan."voidedRemainingYuan" = loan."amountYuan" AND loan."status" = 'abandoned')
      )
    )
    OR (
      confirmed_sum > 0
      AND confirmed_sum + loan."voidedRemainingYuan" < loan."amountYuan"
      AND NOT (loan."voidedRemainingYuan" = 0 AND loan."status" = 'partially_disbursed')
    )
    OR (
      confirmed_sum > 0
      AND confirmed_sum + loan."voidedRemainingYuan" = loan."amountYuan"
      AND loan."status" <> 'disbursed'
    ) THEN
    RAISE EXCEPTION 'outbound loan disbursed amount or status violates approved principal cap' USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public."jg_outbound_loan_disb_cap_check"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "OutboundLoan_disb_cap_check" ON public."OutboundLoan";
CREATE CONSTRAINT TRIGGER "OutboundLoan_disb_cap_check"
  AFTER INSERT OR UPDATE OF "status", "disbursedYuan", "amountYuan", "approvedAt", "voidedRemainingYuan" ON public."OutboundLoan"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_outbound_loan_disb_cap_check"();

-- =============================================================================
-- 5. Least-privilege grants for jiangkong_runtime & jiangkong_backup_reader
-- =============================================================================
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'jiangkong_runtime') THEN
    REVOKE ALL ON TABLE public."PaymentQueuePriority" FROM jiangkong_runtime;
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public."PaymentQueuePriority" TO jiangkong_runtime;
    GRANT UPDATE (
      "closedShortAt",
      "closedShortByUserId",
      "closedShortReason"
    ) ON TABLE public."RegisteredPrincipalReturnApplication" TO jiangkong_runtime;
    GRANT EXECUTE ON FUNCTION public."validateOperatingFactReferences"() TO jiangkong_runtime;
    GRANT EXECUTE ON FUNCTION public."guard_general_procurement_payment"() TO jiangkong_runtime;
    GRANT EXECUTE ON FUNCTION public.jg_guard_payment_remaining_withdrawal_v1() TO jiangkong_runtime;
    GRANT EXECUTE ON FUNCTION public.guard_company_transfer() TO jiangkong_runtime;
    GRANT EXECUTE ON FUNCTION public.jg_company_transfer_original_used(text, timestamp without time zone, text) TO jiangkong_runtime;
    GRANT EXECUTE ON FUNCTION public.guard_company_transfer_original_reservation() TO jiangkong_runtime;
    GRANT EXECUTE ON FUNCTION public."jg_registered_principal_return_immutable"() TO jiangkong_runtime;
    GRANT EXECUTE ON FUNCTION public."jg_registered_company_transfer_execution_check"() TO jiangkong_runtime;
    GRANT EXECUTE ON FUNCTION public."jg_registered_company_transfer_reversal_check"() TO jiangkong_runtime;
    GRANT EXECUTE ON FUNCTION public."jg_outbound_loan_immutable"() TO jiangkong_runtime;
    GRANT EXECUTE ON FUNCTION public."jg_outbound_loan_disb_cap_check"() TO jiangkong_runtime;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'jiangkong_backup_reader') THEN
    REVOKE ALL ON TABLE public."PaymentQueuePriority" FROM jiangkong_backup_reader;
    GRANT SELECT ON TABLE public."PaymentQueuePriority" TO jiangkong_backup_reader;
  END IF;
END
$$;

COMMIT;
