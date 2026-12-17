-- Migration #407: Phase 1 Ledger, Balance, Payment Correction/Refund & Temporary Contract Advance Hardening
-- Backward-compatible additive migration:
--   1. Add append-only RegisteredPaymentProjectAdvanceAdjustment table + guard trigger and
--      subtract confirmed adjustments in jg_registered_principal_return_application_check()
--      so downward payment corrections & refunds never leave overstated company advance receivables.
--   2. Extend InterEntityRelationshipEntry with append-only 'proxy_payment_reversal' so downward
--      payment corrections & refunds safely reverse cross-company proxy_payment debt while enforcing
--      non-negative balance against already-repaid/reserved CompanyTransfer rows.
--   3. Extend FundAccountBalanceRegistration_transfer_kind_check with
--      'temporary_contract_advance_payment' and 'temporary_contract_advance_refund', plus additive
--      nullable fund linkage columns on TemporaryContractAdvanceExecution & TemporaryContractAdvanceRefund.

BEGIN;

-- =============================================================================
-- 1. Append-only RegisteredPaymentProjectAdvanceAdjustment + guard trigger
-- =============================================================================
CREATE TABLE public."RegisteredPaymentProjectAdvanceAdjustment" (
  "id" TEXT NOT NULL,
  "executionId" TEXT NOT NULL,
  "projectId" TEXT NOT NULL,
  "creditorCompanyId" TEXT NOT NULL,
  "sourceType" TEXT NOT NULL,
  "sourceAggregateId" TEXT NOT NULL,
  "amountCents" BIGINT NOT NULL,
  "reason" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "createdByUserId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "RegisteredPaymentProjectAdvanceAdjustment_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "RegisteredPaymentProjectAdvanceAdjustment_idempotencyKey_key" UNIQUE ("idempotencyKey"),
  CONSTRAINT "RegisteredPaymentProjectAdvanceAdjustment_sourceType_check"
    CHECK ("sourceType" IN ('payment_correction', 'payment_refund')),
  CONSTRAINT "RegisteredPaymentProjectAdvanceAdjustment_sourceAggregateId_check"
    CHECK (length(btrim("sourceAggregateId")) > 0),
  CONSTRAINT "RegisteredPaymentProjectAdvanceAdjustment_amountCents_check"
    CHECK ("amountCents" > 0),
  CONSTRAINT "RegisteredPaymentProjectAdvanceAdjustment_reason_check"
    CHECK (length(btrim("reason")) > 0),
  CONSTRAINT "RegisteredPaymentProjectAdvanceAdjustment_idempotencyKey_check"
    CHECK (length(btrim("idempotencyKey")) > 0),
  CONSTRAINT "RegisteredPaymentProjectAdvanceAdjustment_executionId_fkey"
    FOREIGN KEY ("executionId") REFERENCES public."RegisteredPaymentProjectAdvance"("executionId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "RegisteredPaymentProjectAdvanceAdjustment_projectId_fkey"
    FOREIGN KEY ("projectId") REFERENCES public."Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "RegisteredPaymentProjectAdvanceAdjustment_creditorCompanyId_fkey"
    FOREIGN KEY ("creditorCompanyId") REFERENCES public."CompanyEntity"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "RegisteredPaymentProjectAdvanceAdjustment_createdByUserId_fkey"
    FOREIGN KEY ("createdByUserId") REFERENCES public."User"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "RegisteredPaymentProjectAdvanceAdjustment_executionId_idx"
  ON public."RegisteredPaymentProjectAdvanceAdjustment"("executionId");
CREATE INDEX "RegisteredPaymentProjectAdvanceAdjustment_creditorCompanyId_idx"
  ON public."RegisteredPaymentProjectAdvanceAdjustment"("creditorCompanyId");

CREATE OR REPLACE FUNCTION public."jg_registered_payment_project_advance_adjustment_guard"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  adv public."RegisteredPaymentProjectAdvance";
  prior_adjusted BIGINT;
  occupied_cents BIGINT;
BEGIN
  IF TG_OP = 'UPDATE' OR TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'registered_payment_project_advance_adjustment_is_append_only' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO adv
  FROM public."RegisteredPaymentProjectAdvance"
  WHERE "executionId" = NEW."executionId"
  FOR UPDATE;

  IF adv."executionId" IS NULL
    OR adv."projectId" IS DISTINCT FROM NEW."projectId"
    OR adv."creditorCompanyId" IS DISTINCT FROM NEW."creditorCompanyId" THEN
    RAISE EXCEPTION 'registered_payment_project_advance_adjustment_origin_mismatch' USING ERRCODE = '23514';
  END IF;

  SELECT coalesce(sum("amountCents"), 0)::bigint
  INTO prior_adjusted
  FROM public."RegisteredPaymentProjectAdvanceAdjustment"
  WHERE "executionId" = adv."executionId";

  SELECT coalesce(round(sum(
    CASE WHEN candidate."status" = 'pending' THEN candidate."requestedYuan"
         ELSE coalesce(candidate."approvedYuan", 0) END
  ) * 100), 0)::bigint
  INTO occupied_cents
  FROM public."RegisteredPrincipalReturnApplication" candidate
  WHERE candidate."sourceKind" = 'payment_advance'
    AND candidate."sourceId" = adv."executionId";

  IF prior_adjusted + NEW."amountCents" + occupied_cents > adv."amountCents" THEN
    RAISE EXCEPTION 'registered_payment_project_advance_adjustment_exceeds_available' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public."jg_registered_payment_project_advance_adjustment_guard"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "RegisteredPaymentProjectAdvanceAdjustment_guard" ON public."RegisteredPaymentProjectAdvanceAdjustment";
CREATE TRIGGER "RegisteredPaymentProjectAdvanceAdjustment_guard"
  BEFORE INSERT OR UPDATE OR DELETE ON public."RegisteredPaymentProjectAdvanceAdjustment"
  FOR EACH ROW EXECUTE FUNCTION public."jg_registered_payment_project_advance_adjustment_guard"();

-- Upgrade jg_registered_principal_return_application_check() to deduct confirmed adjustments
CREATE OR REPLACE FUNCTION public."jg_registered_principal_return_application_check"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  app public."RegisteredPrincipalReturnApplication";
  principal_amount NUMERIC;
  origin_project TEXT;
  origin_name TEXT;
  origin_contributor_key TEXT;
  occupied NUMERIC;
  contrib_effective_principal NUMERIC;
  contrib_formal_occupied NUMERIC;
  contrib_backfill_total NUMERIC;
  contrib_bilateral_offset_total NUMERIC;
BEGIN
  SELECT * INTO STRICT app FROM public."RegisteredPrincipalReturnApplication" WHERE "id" = NEW."id";

  IF NOT EXISTS (
    SELECT 1 FROM public."RegisteredPrincipalReturnSource" src
    WHERE src."kind" = app."sourceKind"
      AND src."sourceId" = app."sourceId"
      AND src.xmin::text = (txid_current() % 4294967296)::text
  ) THEN
    RAISE EXCEPTION 'principal return application requires current origin write revision';
  END IF;

  IF app."sourceKind" = 'advance_receipt' THEN
    SELECT (receipt."amountYuan" - receipt."historicalRepaidYuan"),
           receipt."projectId",
           receipt."contributorNameSnapshot",
           receipt."contributorKey"
      INTO principal_amount, origin_project, origin_name, origin_contributor_key
    FROM public."RegisteredFundAdvanceReceipt" receipt
    WHERE receipt."id" = app."sourceId"
      AND receipt."status" = 'confirmed'
      AND receipt."reversedAt" IS NULL
      AND receipt."historicalRepaymentStatus" <> 'full'
      AND (receipt."amountYuan" - receipt."historicalRepaidYuan") > 0
      AND receipt."contributorKind" <> 'unknown'
      AND receipt."contributorKey" IS NOT NULL
      AND receipt."contributorId" IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM public."RegisteredFundCompanyOwnedReceipt" owned
        WHERE owned."receiptId" = receipt."id"
      );
  ELSE
    SELECT greatest(
             0,
             (
               advance."amountCents" - coalesce((
                 SELECT sum(adj."amountCents")
                 FROM public."RegisteredPaymentProjectAdvanceAdjustment" adj
                 WHERE adj."executionId" = advance."executionId"
               ), 0)
             )::numeric / 100
           ),
           advance."projectId",
           funding."actualPayerSnapshot"->>'name',
           ('company:' || advance."creditorCompanyId")
      INTO principal_amount, origin_project, origin_name, origin_contributor_key
    FROM public."RegisteredPaymentProjectAdvance" advance
    JOIN public."RegisteredPaymentFunding" funding
      ON funding."executionId" = advance."executionId"
     AND funding."actualPayerId" = advance."creditorCompanyId"
    WHERE advance."executionId" = app."sourceId";
  END IF;

  IF principal_amount IS NULL
    OR nullif(btrim(origin_name), '') IS NULL
    OR nullif(btrim(origin_contributor_key), '') IS NULL
    OR app."projectId" IS DISTINCT FROM origin_project
    OR (TG_OP = 'INSERT' AND app."contributorName" IS DISTINCT FROM origin_name) THEN
    RAISE EXCEPTION 'principal return requires confirmed contributor and original principal';
  END IF;

  SELECT coalesce(sum(CASE WHEN candidate."status" = 'pending' THEN candidate."requestedYuan"
    ELSE coalesce(candidate."approvedYuan", 0) END), 0)
  INTO occupied
  FROM public."RegisteredPrincipalReturnApplication" candidate
  WHERE candidate."sourceKind" = app."sourceKind"
    AND candidate."sourceId" = app."sourceId";

  IF occupied > principal_amount OR app."paidYuan" <> (
    SELECT coalesce(sum(payment."amountYuan"), 0)
    FROM public."RegisteredPrincipalReturnPayment" payment
    WHERE payment."applicationId" = app."id"
  ) THEN
    RAISE EXCEPTION 'principal return reservation or payment exceeds original principal';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NOT EXISTS (
      SELECT 1 FROM public."RegisteredPrincipalContributorLock" lock_row
      WHERE lock_row."contributorKey" = origin_contributor_key
        AND lock_row.xmin::text = (txid_current() % 4294967296)::text
    ) THEN
      RAISE EXCEPTION 'principal return application requires current contributor write lock';
    END IF;

    SELECT coalesce(sum(orig_sum.principal_amt), 0)
    INTO contrib_effective_principal
    FROM (
      SELECT (r."amountYuan" - r."historicalRepaidYuan") AS principal_amt
      FROM public."RegisteredFundAdvanceReceipt" r
      WHERE r."contributorKey" = origin_contributor_key
        AND r."status" = 'confirmed'
        AND r."reversedAt" IS NULL
        AND r."historicalRepaymentStatus" <> 'full'
        AND (r."amountYuan" - r."historicalRepaidYuan") > 0
        AND r."contributorKind" <> 'unknown'
        AND NOT EXISTS (
          SELECT 1 FROM public."RegisteredFundCompanyOwnedReceipt" owned
          WHERE owned."receiptId" = r."id"
        )
      UNION ALL
      SELECT greatest(
               0,
               (
                 p."amountCents" - coalesce((
                   SELECT sum(adj."amountCents")
                   FROM public."RegisteredPaymentProjectAdvanceAdjustment" adj
                   WHERE adj."executionId" = p."executionId"
                 ), 0)
               )::numeric / 100
             ) AS principal_amt
      FROM public."RegisteredPaymentProjectAdvance" p
      WHERE ('company:' || p."creditorCompanyId") = origin_contributor_key
    ) AS orig_sum;

    SELECT coalesce(sum(CASE WHEN cand."status" = 'pending' THEN cand."requestedYuan"
      ELSE coalesce(cand."approvedYuan", 0) END), 0)
    INTO contrib_formal_occupied
    FROM public."RegisteredPrincipalReturnApplication" cand
    WHERE (
      cand."sourceKind" = 'advance_receipt'
      AND EXISTS (
        SELECT 1 FROM public."RegisteredFundAdvanceReceipt" r
        WHERE r."id" = cand."sourceId"
          AND r."contributorKey" = origin_contributor_key
          AND r."status" = 'confirmed'
          AND r."reversedAt" IS NULL
          AND r."historicalRepaymentStatus" <> 'full'
          AND (r."amountYuan" - r."historicalRepaidYuan") > 0
          AND r."contributorKind" <> 'unknown'
          AND NOT EXISTS (
            SELECT 1 FROM public."RegisteredFundCompanyOwnedReceipt" owned
            WHERE owned."receiptId" = r."id"
          )
      )
    ) OR (
      cand."sourceKind" = 'payment_advance'
      AND EXISTS (
        SELECT 1 FROM public."RegisteredPaymentProjectAdvance" p
        WHERE p."executionId" = cand."sourceId"
          AND ('company:' || p."creditorCompanyId") = origin_contributor_key
      )
    );

    SELECT coalesce(sum(b."amountYuan"), 0)
    INTO contrib_backfill_total
    FROM public."PrincipalRepaymentBackfillRecord" b
    WHERE b."contributorKey" = origin_contributor_key
      AND b."status" = 'confirmed';

    SELECT coalesce(sum(o."amountYuan"), 0)
    INTO contrib_bilateral_offset_total
    FROM public."LoanBilateralOffsetRecord" o
    WHERE o."counterpartyKey" = origin_contributor_key
      AND o."status" = 'confirmed'
      AND o."reversedAt" IS NULL;

    IF contrib_formal_occupied + contrib_backfill_total + contrib_bilateral_offset_total > contrib_effective_principal THEN
      RAISE EXCEPTION 'principal return exceeds contributor remaining principal after repayment backfill and bilateral offset';
    END IF;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public."ApprovalInstance" round
    WHERE round."id" = app."approvalInstanceId"
      AND round."businessType" = 'registered_principal_return'
      AND round."flowType" = 'registered_principal_return'
      AND round."businessId" = app."id"
      AND round."applicantUserId" = app."createdByUserId"
      AND (
        (app."status" = 'pending' AND round."status" = 'approval_pending')
        OR (app."status" = 'rejected' AND round."status" = 'rejected')
        OR (app."status" = 'withdrawn' AND round."status" IN ('withdrawn', 'approved'))
        OR (app."status" IN ('approved', 'partially_paid', 'paid') AND round."status" = 'approved')
      )
  ) OR NOT EXISTS (
    SELECT 1 FROM public."RegisteredPrincipalReturnCommand" command
    WHERE command."applicationId" = app."id"
      AND command."applicationRevision" = app."revision"
  ) THEN
    RAISE EXCEPTION 'principal return requires its exact approval and command evidence';
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public."jg_registered_principal_return_application_check"() FROM PUBLIC;

-- =============================================================================
-- 2. Extend InterEntityRelationshipEntry with 'proxy_payment_reversal'
-- =============================================================================
ALTER TABLE public."InterEntityRelationshipEntry"
  DROP CONSTRAINT IF EXISTS "InterEntityRelationshipEntry_kind_check",
  ADD CONSTRAINT "InterEntityRelationshipEntry_kind_check" CHECK (
    "entryKind" IN (
      'proxy_payment',
      'proxy_return',
      'outbound_loan_offset',
      'outbound_loan_offset_reversal',
      'proxy_payment_reversal'
    )
  );

DO $$
DECLARE
  constraint_name TEXT;
  definition TEXT;
  is_valid BOOLEAN;
  reversal_shape TEXT;
BEGIN
  reversal_shape := '("entryKind" = ''proxy_payment_reversal'' AND "direction" = ''decrease'' AND "status" = ''confirmed'' AND "adjustsEntryId" IS NOT NULL AND "paymentExecutionId" IS NULL AND "settlementCaseId" IS NULL AND "fundExecutionId" IS NULL AND "fundExecutionCaseId" IS NULL AND "executionAllocationLineId" IS NULL AND "evidenceFileId" IS NULL AND "sourceType" IN (''payment_correction'', ''payment_refund'') AND nullif(btrim("sourceAggregateId"), '''') IS NOT NULL AND "confirmedByUserId" IS NOT NULL AND "confirmedAt" IS NOT NULL)';

  FOREACH constraint_name IN ARRAY ARRAY[
    'InterEntityRelationshipEntry_reference_check',
    'InterEntityRelationshipEntry_shape_check',
    'InterEntityRelationshipEntry_payer_attestation_check',
    'InterEntityRelationshipEntry_return_evidence_claim_check',
    'InterEntityRelationshipEntry_source_snapshot_shape_check'
  ] LOOP
    SELECT pg_catalog.pg_get_expr(k.conbin, k.conrelid), k.convalidated
    INTO STRICT definition, is_valid
    FROM pg_catalog.pg_constraint k
    WHERE k.conrelid = 'public."InterEntityRelationshipEntry"'::regclass
      AND k.conname = constraint_name
      AND k.contype = 'c';

    IF pg_catalog.strpos(definition, '''proxy_payment_reversal''') = 0 THEN
      EXECUTE pg_catalog.format(
        'ALTER TABLE public."InterEntityRelationshipEntry" DROP CONSTRAINT %I, ADD CONSTRAINT %I CHECK ((%s) OR (%s))%s',
        constraint_name,
        constraint_name,
        definition,
        reversal_shape,
        CASE WHEN is_valid THEN '' ELSE ' NOT VALID' END
      );
    END IF;
  END LOOP;
END
$$;

DROP TRIGGER IF EXISTS inter_entity_relationship_entry_guard_payment_write ON public."InterEntityRelationshipEntry";
CREATE TRIGGER inter_entity_relationship_entry_guard_payment_write
  BEFORE INSERT OR UPDATE ON public."InterEntityRelationshipEntry"
  FOR EACH ROW
  WHEN (
    NEW."fundExecutionId" IS NULL
    AND NEW."executionAllocationLineId" IS NULL
    AND NEW."entryKind" NOT IN ('outbound_loan_offset', 'outbound_loan_offset_reversal', 'proxy_payment_reversal')
  )
  EXECUTE FUNCTION public.guard_inter_entity_relationship_entry();

DROP TRIGGER IF EXISTS inter_entity_relationship_entry_guard_payment_delete ON public."InterEntityRelationshipEntry";
CREATE TRIGGER inter_entity_relationship_entry_guard_payment_delete
  BEFORE DELETE ON public."InterEntityRelationshipEntry"
  FOR EACH ROW
  WHEN (
    OLD."fundExecutionId" IS NULL
    AND OLD."executionAllocationLineId" IS NULL
    AND OLD."entryKind" NOT IN ('outbound_loan_offset', 'outbound_loan_offset_reversal', 'proxy_payment_reversal')
  )
  EXECUTE FUNCTION public.guard_inter_entity_relationship_entry();

DROP TRIGGER IF EXISTS "zz_inter_entity_relationship_source_snapshot_guard" ON public."InterEntityRelationshipEntry";
CREATE TRIGGER "zz_inter_entity_relationship_source_snapshot_guard"
  BEFORE INSERT OR UPDATE ON public."InterEntityRelationshipEntry"
  FOR EACH ROW
  WHEN (
    NEW."fundExecutionId" IS NULL
    AND NEW."executionAllocationLineId" IS NULL
    AND NEW."entryKind" NOT IN ('outbound_loan_offset', 'outbound_loan_offset_reversal', 'proxy_payment_reversal')
  )
  EXECUTE FUNCTION public.guard_inter_entity_relationship_source_snapshot();

DROP TRIGGER IF EXISTS "zzz_inter_entity_relationship_proxy_authorization_guard" ON public."InterEntityRelationshipEntry";
CREATE TRIGGER "zzz_inter_entity_relationship_proxy_authorization_guard"
  BEFORE INSERT OR UPDATE ON public."InterEntityRelationshipEntry"
  FOR EACH ROW
  WHEN (
    NEW."fundExecutionId" IS NULL
    AND NEW."executionAllocationLineId" IS NULL
    AND NEW."entryKind" NOT IN ('outbound_loan_offset', 'outbound_loan_offset_reversal', 'proxy_payment_reversal')
  )
  EXECUTE FUNCTION public.guard_inter_entity_relationship_proxy_authorization();

CREATE OR REPLACE FUNCTION public."jg_inter_entity_proxy_payment_reversal_guard"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  orig public."InterEntityRelationshipEntry";
  decreased BIGINT;
  reserved BIGINT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."entryKind" = 'proxy_payment_reversal' THEN
      RAISE EXCEPTION 'proxy_payment_reversal inter-entity entries are append-only' USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD."entryKind" = 'proxy_payment_reversal' OR NEW."entryKind" = 'proxy_payment_reversal' THEN
      RAISE EXCEPTION 'proxy_payment_reversal inter-entity entries are permanently immutable' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW."entryKind" = 'proxy_payment_reversal' THEN
    IF NEW."status" <> 'confirmed'
      OR NEW."direction" <> 'decrease'
      OR NEW."adjustsEntryId" IS NULL
      OR NEW."paymentExecutionId" IS NOT NULL
      OR NEW."confirmedByUserId" IS NULL
      OR NEW."confirmedAt" IS NULL
      OR NEW."sourceType" NOT IN ('payment_correction', 'payment_refund') THEN
      RAISE EXCEPTION 'proxy_payment_reversal inter-entity entry violates reversal contract' USING ERRCODE = '23514';
    END IF;

    SELECT * INTO orig
    FROM public."InterEntityRelationshipEntry"
    WHERE "id" = NEW."adjustsEntryId"
    FOR UPDATE;

    IF orig."id" IS NULL
      OR orig."entryKind" <> 'proxy_payment'
      OR orig."direction" <> 'increase'
      OR orig."status" <> 'confirmed'
      OR orig."adjustsEntryId" IS NOT NULL
      OR orig."originalDebtorCompanyId" <> NEW."originalDebtorCompanyId"
      OR orig."creditorCompanyId" <> NEW."creditorCompanyId"
      OR orig."approvedPayerCompanyId" <> NEW."approvedPayerCompanyId" THEN
      RAISE EXCEPTION 'proxy_payment_reversal must reference a matching confirmed proxy_payment root' USING ERRCODE = '23514';
    END IF;

    SELECT coalesce(sum("amountCents"), 0)::bigint
    INTO decreased
    FROM public."InterEntityRelationshipEntry"
    WHERE "adjustsEntryId" = orig."id"
      AND "status" = 'confirmed'
      AND "direction" = 'decrease';

    SELECT coalesce(sum(
      t."amountCents" - coalesce((
        SELECT sum(e."amountCents")
        FROM public."CompanyTransferEvent" e
        WHERE e."transferId" = t."id" AND e."kind" = 'returned'
      ), 0)
    ), 0)::bigint
    INTO reserved
    FROM public."CompanyTransfer" t
    WHERE t."status" IN ('submitted', 'approved', 'completed')
      AND t."originalInterEntityRelationshipId" = orig."id";

    IF decreased + reserved + NEW."amountCents" > orig."amountCents" THEN
      RAISE EXCEPTION 'proxy_payment_reversal exceeds remaining unreserved proxy_payment balance' USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public."jg_inter_entity_proxy_payment_reversal_guard"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "InterEntityRel_proxy_payment_reversal_guard" ON public."InterEntityRelationshipEntry";
CREATE TRIGGER "InterEntityRel_proxy_payment_reversal_guard"
  BEFORE INSERT OR UPDATE OR DELETE ON public."InterEntityRelationshipEntry"
  FOR EACH ROW EXECUTE FUNCTION public."jg_inter_entity_proxy_payment_reversal_guard"();

-- =============================================================================
-- 3. TemporaryContractAdvance fund account linkage columns & registration kinds
-- =============================================================================
ALTER TABLE public."TemporaryContractAdvanceExecution"
  ADD COLUMN IF NOT EXISTS "accountId" TEXT,
  ADD COLUMN IF NOT EXISTS "fundRegistrationId" TEXT,
  ADD COLUMN IF NOT EXISTS "openingTreatment" TEXT;

ALTER TABLE public."TemporaryContractAdvanceExecution"
  DROP CONSTRAINT IF EXISTS "TemporaryContractAdvanceExecution_openingTreatment_check",
  ADD CONSTRAINT "TemporaryContractAdvanceExecution_openingTreatment_check"
    CHECK ("openingTreatment" IS NULL OR "openingTreatment" IN ('not_included', 'included_in_opening'));

ALTER TABLE public."TemporaryContractAdvanceExecution"
  DROP CONSTRAINT IF EXISTS "TemporaryContractAdvanceExecution_accountId_fkey",
  ADD CONSTRAINT "TemporaryContractAdvanceExecution_accountId_fkey"
    FOREIGN KEY ("accountId") REFERENCES public."RegisteredFundAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE public."TemporaryContractAdvanceExecution"
  DROP CONSTRAINT IF EXISTS "TemporaryContractAdvanceExecution_fundRegistrationId_fkey",
  ADD CONSTRAINT "TemporaryContractAdvanceExecution_fundRegistrationId_fkey"
    FOREIGN KEY ("fundRegistrationId") REFERENCES public."FundAccountBalanceRegistration"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX IF NOT EXISTS "TemporaryContractAdvanceExecution_accountId_idx"
  ON public."TemporaryContractAdvanceExecution"("accountId");
CREATE INDEX IF NOT EXISTS "TemporaryContractAdvanceExecution_fundRegistrationId_idx"
  ON public."TemporaryContractAdvanceExecution"("fundRegistrationId");

ALTER TABLE public."TemporaryContractAdvanceRefund"
  ADD COLUMN IF NOT EXISTS "accountId" TEXT,
  ADD COLUMN IF NOT EXISTS "fundRegistrationId" TEXT;

ALTER TABLE public."TemporaryContractAdvanceRefund"
  DROP CONSTRAINT IF EXISTS "TemporaryContractAdvanceRefund_accountId_fkey",
  ADD CONSTRAINT "TemporaryContractAdvanceRefund_accountId_fkey"
    FOREIGN KEY ("accountId") REFERENCES public."RegisteredFundAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE public."TemporaryContractAdvanceRefund"
  DROP CONSTRAINT IF EXISTS "TemporaryContractAdvanceRefund_fundRegistrationId_fkey",
  ADD CONSTRAINT "TemporaryContractAdvanceRefund_fundRegistrationId_fkey"
    FOREIGN KEY ("fundRegistrationId") REFERENCES public."FundAccountBalanceRegistration"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX IF NOT EXISTS "TemporaryContractAdvanceRefund_accountId_idx"
  ON public."TemporaryContractAdvanceRefund"("accountId");
CREATE INDEX IF NOT EXISTS "TemporaryContractAdvanceRefund_fundRegistrationId_idx"
  ON public."TemporaryContractAdvanceRefund"("fundRegistrationId");

ALTER TABLE public."FundAccountBalanceRegistration"
  DROP CONSTRAINT IF EXISTS "FundAccountBalanceRegistration_transfer_kind_check",
  ADD CONSTRAINT "FundAccountBalanceRegistration_transfer_kind_check" CHECK (
    ("kind" = 'opening' AND "transferId" IS NULL AND "approvalInstanceId" IS NULL AND "version" = 1 AND "previousRegistrationId" IS NULL AND "status" = 'confirmed')
    OR ("kind" = 'correction' AND "transferId" IS NULL AND "approvalInstanceId" IS NOT NULL AND "version" > 1 AND "previousRegistrationId" IS NOT NULL AND "status" IN ('pending_review', 'confirmed', 'returned', 'withdrawn'))
    OR ("kind" = 'transfer' AND "transferId" IS NOT NULL AND "approvalInstanceId" IS NULL AND "version" > 1 AND "previousRegistrationId" IS NOT NULL AND "status" = 'confirmed' AND "balanceYuan" IS NOT NULL)
    OR ("kind" IN (
      'advance_receipt',
      'advance_reversal',
      'principal_return',
      'operational_payment',
      'payment_refund',
      'payment_correction',
      'employee_loan_disbursement',
      'employee_loan_repayment',
      'employee_loan_repayment_reversal',
      'cash_return_receipt',
      'cash_return_reversal',
      'offline_backfill_payment',
      'offline_backfill_reversal',
      'non_operating_income_receipt',
      'non_operating_income_reversal',
      'upward_remittance_receipt',
      'upward_remittance_correction',
      'upward_remittance_reversal',
      'principal_repayment_backfill',
      'principal_repayment_backfill_reversal',
      'company_transfer_out',
      'company_transfer_in',
      'company_transfer_out_reversal',
      'company_transfer_in_reversal',
      'bank_fee',
      'bank_fee_reversal',
      'outbound_loan_disbursement',
      'outbound_loan_disbursement_reversal',
      'outbound_loan_repayment',
      'outbound_loan_repayment_reversal',
      'owner_direct_receipt',
      'owner_direct_correction',
      'owner_direct_reversal',
      'temporary_contract_advance_payment',
      'temporary_contract_advance_refund'
    ) AND "transferId" IS NULL AND "approvalInstanceId" IS NULL AND "version" > 1 AND "previousRegistrationId" IS NOT NULL AND "status" = 'confirmed' AND "balanceYuan" IS NOT NULL)
  );

-- =============================================================================
-- 3.5 Support 'outbound_loan_offset' in company transfer debt limit & ownership
-- =============================================================================
CREATE OR REPLACE FUNCTION public.company_transfer_debt_limit(t public."CompanyTransfer", cutoff TIMESTAMP DEFAULT NULL)
RETURNS BIGINT
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  loan public."CompanyTransfer"%ROWTYPE;
  proxy public."ContractProxyExecution"%ROWTYPE;
  movement public."FundMovementRelationshipEntry"%ROWTYPE;
  inter public."InterEntityRelationshipEntry"%ROWTYPE;
  operational public."RegisteredOperationalPayment"%ROWTYPE;
  cap BIGINT;
  v2_cap BIGINT;
  changes BIGINT;
  debtor TEXT;
BEGIN
  IF t."kind" <> 'repayment' THEN RETURN NULL; END IF;
  debtor := t."repaymentDebtorCompanyId";
  IF debtor IS NULL THEN debtor := t."sourceCompanyId"; END IF;
  IF t."originalTransferId" IS NOT NULL THEN
    SELECT * INTO loan FROM public."CompanyTransfer" WHERE "id" = t."originalTransferId" FOR UPDATE;
    IF loan."kind" IS DISTINCT FROM 'loan' OR loan."status" IS DISTINCT FROM 'approved'
      OR loan."sourceCompanyId" <> t."destinationCompanyId" OR loan."destinationCompanyId" <> debtor
      OR loan."sourceProjectId" IS DISTINCT FROM t."destinationProjectId"
      OR loan."destinationProjectId" IS DISTINCT FROM t."sourceProjectId" THEN
      RAISE EXCEPTION 'company_transfer_original_mismatch';
    END IF;
    SELECT coalesce(sum("amountCents"), 0) INTO cap
    FROM public."CompanyTransferEvent"
    WHERE "transferId" = loan."id" AND "kind" = 'incoming'
      AND (cutoff IS NULL OR "occurredAt" <= cutoff);
    SELECT coalesce(sum("amountCents"), 0) INTO v2_cap
    FROM public."RegisteredCompanyTransferExecution"
    WHERE "transferId" = loan."id" AND "status" = 'confirmed'
      AND (cutoff IS NULL OR ("paidOn" || ' 00:00:00')::timestamp(3) <= cutoff);
    cap := cap + v2_cap;
  ELSIF t."originalProxyId" IS NOT NULL THEN
    SELECT * INTO proxy FROM public."ContractProxyExecution" WHERE "id" = t."originalProxyId" FOR UPDATE;
    IF proxy."status" IS DISTINCT FROM 'confirmed' OR proxy."entryKind" IS DISTINCT FROM 'payment'
      OR proxy."frozenSource"#>>'{debtor,kind}' IS DISTINCT FROM 'participating_company'
      OR proxy."frozenSource"#>>'{actualPayer,kind}' IS DISTINCT FROM 'participating_company'
      OR proxy."frozenSource"#>>'{debtor,id}' IS DISTINCT FROM debtor
      OR proxy."frozenSource"#>>'{actualPayer,id}' IS DISTINCT FROM t."destinationCompanyId"
      OR proxy."projectId" IS DISTINCT FROM t."sourceProjectId"
      OR proxy."projectId" IS DISTINCT FROM t."destinationProjectId" THEN
      RAISE EXCEPTION 'company_transfer_original_mismatch';
    END IF;
    SELECT coalesce(sum("amountCents"), 0) INTO changes
    FROM public."ContractProxyExecution"
    WHERE "originalId" = proxy."id" AND "status" IN ('pending_confirm', 'confirmed')
      AND (cutoff IS NULL OR "occurredAt" <= cutoff);
    cap := CASE WHEN cutoff IS NULL OR proxy."occurredAt" <= cutoff THEN proxy."amountCents" ELSE 0 END - changes;
  ELSIF t."originalFundMovementRelationshipId" IS NOT NULL THEN
    SELECT * INTO movement FROM public."FundMovementRelationshipEntry" WHERE "id" = t."originalFundMovementRelationshipId" FOR UPDATE;
    IF movement."status" IS DISTINCT FROM 'confirmed' OR movement."direction" IS DISTINCT FROM 'increase'
      OR movement."adjustsEntryId" IS NOT NULL OR movement."debtorCompanyEntityId" IS DISTINCT FROM debtor
      OR movement."creditorCompanyEntityId" IS DISTINCT FROM t."destinationCompanyId"
      OR movement."beneficiaryProjectId" IS DISTINCT FROM t."sourceProjectId"
      OR movement."sourceProjectId" IS DISTINCT FROM t."destinationProjectId" THEN
      RAISE EXCEPTION 'company_transfer_original_mismatch';
    END IF;
    SELECT coalesce(sum("amountCents"), 0) INTO changes
    FROM public."FundMovementRelationshipEntry"
    WHERE "adjustsEntryId" = movement."id" AND "status" = 'confirmed' AND "direction" = 'decrease'
      AND (cutoff IS NULL OR "confirmedAt" <= cutoff);
    cap := CASE WHEN cutoff IS NULL OR coalesce(movement."confirmedAt", movement."createdAt") <= cutoff THEN movement."amountCents" ELSE 0 END - changes;
  ELSIF t."originalOperationalPaymentId" IS NOT NULL THEN
    SELECT * INTO operational FROM public."RegisteredOperationalPayment" WHERE id = t."originalOperationalPaymentId" FOR UPDATE;
    IF operational.id IS NULL OR operational."originalDebtorCompanyId" IS DISTINCT FROM debtor
      OR operational."actualPayerCompanyId" IS DISTINCT FROM t."destinationCompanyId"
      OR operational."projectId" IS DISTINCT FROM t."sourceProjectId"
      OR operational."projectId" IS DISTINCT FROM t."destinationProjectId"
      OR operational."originalDebtorCompanyId" = operational."actualPayerCompanyId" THEN
      RAISE EXCEPTION 'company_transfer_original_mismatch';
    END IF;
    cap := CASE WHEN cutoff IS NULL OR operational."paidAt" <= cutoff THEN operational."amountCents" ELSE 0 END;
  ELSE
    SELECT * INTO inter FROM public."InterEntityRelationshipEntry" WHERE "id" = t."originalInterEntityRelationshipId" FOR UPDATE;
    IF inter."status" IS DISTINCT FROM 'confirmed'
      OR inter."entryKind" NOT IN ('proxy_payment', 'outbound_loan_offset')
      OR inter."direction" IS DISTINCT FROM 'increase' OR inter."adjustsEntryId" IS NOT NULL
      OR inter."originalDebtorCompanyId" IS DISTINCT FROM debtor
      OR inter."creditorCompanyId" IS DISTINCT FROM t."destinationCompanyId"
      OR inter."projectId" IS NULL OR inter."projectId" IS DISTINCT FROM t."sourceProjectId"
      OR inter."projectId" IS DISTINCT FROM t."destinationProjectId" THEN
      RAISE EXCEPTION 'company_transfer_original_mismatch';
    END IF;
    SELECT coalesce(sum("amountCents"), 0) INTO changes
    FROM public."InterEntityRelationshipEntry"
    WHERE "adjustsEntryId" = inter."id" AND "status" = 'confirmed' AND "direction" = 'decrease'
      AND (cutoff IS NULL OR "confirmedAt" <= cutoff);
    cap := CASE WHEN cutoff IS NULL OR coalesce(inter."confirmedAt", inter."createdAt") <= cutoff THEN inter."amountCents" ELSE 0 END - changes;
  END IF;
  RETURN cap;
END;
$$;

CREATE OR REPLACE FUNCTION public.jg_company_repayment_ownership_date(source_type TEXT, source_id TEXT, project_id TEXT)
RETURNS TIMESTAMP(3)
LANGUAGE plpgsql
STABLE
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  e public."CompanyTransferEvent"%ROWTYPE;
  v2_exec public."RegisteredCompanyTransferExecution"%ROWTYPE;
  t public."CompanyTransfer"%ROWTYPE;
  original public."CompanyTransfer"%ROWTYPE;
  proxy public."ContractProxyExecution"%ROWTYPE;
  movement public."FundMovementRelationshipEntry"%ROWTYPE;
  debt public."InterEntityRelationshipEntry"%ROWTYPE;
  ownership_at TIMESTAMP(3);
  v1_ownership_at TIMESTAMP(3);
  v2_ownership_at TIMESTAMP(3);
  marker TEXT := split_part(source_id, ':', 2);
  v2_kind TEXT := split_part(source_id, ':', 3);
  v2_leg TEXT := split_part(source_id, ':', 4);
  is_relationship BOOLEAN;
  destination_side BOOLEAN;
  debtor_id TEXT;
BEGIN
  IF source_type <> 'company_transfer_event' THEN RETURN NULL; END IF;

  IF split_part(source_id, ':', 1) = 'v2' THEN
    SELECT * INTO v2_exec FROM public."RegisteredCompanyTransferExecution" WHERE "id" = marker;
    IF NOT FOUND THEN RAISE EXCEPTION '互转资金事实不存在' USING ERRCODE = '23514'; END IF;
    SELECT * INTO t FROM public."CompanyTransfer" WHERE "id" = v2_exec."transferId";
    IF t."kind" <> 'repayment' THEN RETURN NULL; END IF;
    debtor_id := coalesce(t."repaymentDebtorCompanyId", t."sourceCompanyId");
    is_relationship := v2_kind IN ('relationship', 'relationship_reversal');
    destination_side := v2_kind IN ('in', 'in_reversal');
    IF t."status" <> 'approved'
      OR (v2_kind IN ('out_reversal', 'in_reversal', 'relationship_reversal') AND v2_exec."status" <> 'reversed')
      OR (is_relationship AND t."originalFundMovementRelationshipId" IS NULL)
      OR (NOT is_relationship AND project_id IS DISTINCT FROM
        CASE WHEN destination_side THEN t."destinationProjectId" ELSE t."sourceProjectId" END) THEN
      RAISE EXCEPTION '归还事实与批准项目不一致' USING ERRCODE = '23514';
    END IF;
    IF t."originalTransferId" IS NOT NULL THEN
      SELECT * INTO original FROM public."CompanyTransfer" WHERE "id" = t."originalTransferId";
      IF original."kind" <> 'loan' OR original."status" <> 'approved' OR
        (original."sourceCompanyId", original."destinationCompanyId", original."sourceProjectId", original."destinationProjectId") IS DISTINCT FROM
        (t."destinationCompanyId", debtor_id, t."destinationProjectId", t."sourceProjectId") THEN
        RAISE EXCEPTION '归还主体与原借款不一致' USING ERRCODE = '23514';
      END IF;
      SELECT min("occurredAt") INTO v1_ownership_at FROM public."CompanyTransferEvent"
        WHERE "transferId" = original."id" AND "kind" = CASE WHEN destination_side THEN 'outgoing' ELSE 'incoming' END
          AND ("occurredAt" + interval '8 hours')::date <= v2_exec."paidOn"::date;
      SELECT min(("paidOn" || ' 00:00:00')::timestamp(3)) INTO v2_ownership_at FROM public."RegisteredCompanyTransferExecution"
        WHERE "transferId" = original."id" AND "status" = 'confirmed' AND "paidOn" <= v2_exec."paidOn";
      ownership_at := least(v1_ownership_at, v2_ownership_at);
    ELSIF t."originalProxyId" IS NOT NULL THEN
      SELECT * INTO proxy FROM public."ContractProxyExecution" WHERE "id" = t."originalProxyId";
      IF proxy."status" <> 'confirmed' OR proxy."entryKind" <> 'payment' OR proxy."projectId" IS DISTINCT FROM project_id OR
        proxy."frozenSource"#>>'{debtor,id}' IS DISTINCT FROM debtor_id OR proxy."frozenSource"#>>'{actualPayer,id}' IS DISTINCT FROM t."destinationCompanyId" THEN
        RAISE EXCEPTION '归还主体与原代付不一致' USING ERRCODE = '23514';
      END IF;
      ownership_at := proxy."occurredAt";
    ELSIF t."originalFundMovementRelationshipId" IS NOT NULL THEN
      SELECT * INTO movement FROM public."FundMovementRelationshipEntry" WHERE "id" = t."originalFundMovementRelationshipId";
      IF movement."status" <> 'confirmed' OR movement."direction" <> 'increase' OR movement."adjustsEntryId" IS NOT NULL OR
        (movement."debtorCompanyEntityId", movement."creditorCompanyEntityId", movement."beneficiaryProjectId", movement."sourceProjectId") IS DISTINCT FROM
        (debtor_id, t."destinationCompanyId", t."sourceProjectId", t."destinationProjectId") THEN
        RAISE EXCEPTION '归还主体与原资金往来不一致' USING ERRCODE = '23514';
      END IF;
      SELECT f."occurredAt" INTO ownership_at FROM public."FundMovementLeg" l JOIN public."OperatingFact" f ON f."id" = l."operatingFactId"
        WHERE l."movementId" = movement."movementId" AND l."projectId" = project_id AND (NOT is_relationship OR l."id" = v2_leg) ORDER BY l."id" LIMIT 1;
    ELSIF t."originalOperationalPaymentId" IS NOT NULL THEN
      SELECT "paidAt" INTO ownership_at FROM public."RegisteredOperationalPayment"
        WHERE "id" = t."originalOperationalPaymentId" AND "originalDebtorCompanyId" = debtor_id
          AND "actualPayerCompanyId" = t."destinationCompanyId" AND "projectId" = project_id;
    ELSIF t."originalInterEntityRelationshipId" IS NOT NULL THEN
      SELECT * INTO debt FROM public."InterEntityRelationshipEntry" WHERE "id" = t."originalInterEntityRelationshipId";
      IF debt."status" <> 'confirmed'
        OR debt."entryKind" NOT IN ('proxy_payment', 'outbound_loan_offset')
        OR debt."direction" <> 'increase' OR debt."adjustsEntryId" IS NOT NULL OR
        (debt."originalDebtorCompanyId", debt."creditorCompanyId", debt."projectId", debt."projectId") IS DISTINCT FROM
        (debtor_id, t."destinationCompanyId", t."sourceProjectId", t."destinationProjectId") OR debt."projectId" IS DISTINCT FROM project_id THEN
        RAISE EXCEPTION '归还主体与原跨主体往来不一致' USING ERRCODE = '23514';
      END IF;
      IF debt."paymentExecutionId" IS NOT NULL THEN SELECT "paidAt" INTO ownership_at FROM public."PaymentExecution" WHERE "id" = debt."paymentExecutionId";
      ELSIF debt."fundExecutionId" IS NOT NULL THEN SELECT "occurredAt" INTO ownership_at FROM public."FundExecution" WHERE "id" = debt."fundExecutionId";
      ELSE ownership_at := coalesce(debt."confirmedAt", debt."createdAt"); END IF;
    END IF;
    IF ownership_at IS NULL OR (ownership_at + interval '8 hours')::date > v2_exec."paidOn"::date THEN
      RAISE EXCEPTION '缺少原债有效归属依据' USING ERRCODE = '23514';
    END IF;
    RETURN ownership_at;
  END IF;

  -- Legacy V1 event path
  is_relationship := marker = 'relationship';
  SELECT * INTO e FROM public."CompanyTransferEvent" WHERE "id" = split_part(source_id, ':', 1);
  IF NOT FOUND THEN RAISE EXCEPTION '互转资金事实不存在' USING ERRCODE = '23514'; END IF;
  SELECT * INTO t FROM public."CompanyTransfer" WHERE "id" = e."transferId";
  IF t."kind" <> 'repayment' THEN RETURN NULL; END IF;
  debtor_id := coalesce(t."repaymentDebtorCompanyId", t."sourceCompanyId");
  destination_side := e."kind" = 'incoming' OR marker = 'refund_destination';
  IF t."status" <> 'approved'
    OR (marker = 'refund_destination' AND e."returnedIncomingEventId" IS NULL)
    OR (is_relationship AND (t."originalFundMovementRelationshipId" IS NULL
      OR (e."kind" <> 'incoming' AND e."returnedIncomingEventId" IS NULL)))
    OR (NOT is_relationship AND project_id IS DISTINCT FROM
      CASE WHEN destination_side THEN t."destinationProjectId" ELSE t."sourceProjectId" END) THEN
    RAISE EXCEPTION '归还事实与批准项目不一致' USING ERRCODE = '23514';
  END IF;
  IF t."originalTransferId" IS NOT NULL THEN
    SELECT * INTO original FROM public."CompanyTransfer" WHERE "id" = t."originalTransferId";
    IF original."kind" <> 'loan' OR original."status" <> 'approved' OR
      (original."sourceCompanyId", original."destinationCompanyId", original."sourceProjectId", original."destinationProjectId") IS DISTINCT FROM
      (t."destinationCompanyId", debtor_id, t."destinationProjectId", t."sourceProjectId") THEN
      RAISE EXCEPTION '归还主体与原借款不一致' USING ERRCODE = '23514';
    END IF;
    SELECT min("occurredAt") INTO v1_ownership_at FROM public."CompanyTransferEvent"
      WHERE "transferId" = original."id" AND "kind" = CASE WHEN destination_side THEN 'outgoing' ELSE 'incoming' END AND "occurredAt" <= e."occurredAt";
    SELECT min(("paidOn" || ' 00:00:00')::timestamp(3)) INTO v2_ownership_at FROM public."RegisteredCompanyTransferExecution"
      WHERE "transferId" = original."id" AND "status" = 'confirmed' AND ("paidOn" || ' 00:00:00')::timestamp(3) <= e."occurredAt";
    ownership_at := least(v1_ownership_at, v2_ownership_at);
  ELSIF t."originalProxyId" IS NOT NULL THEN
    SELECT * INTO proxy FROM public."ContractProxyExecution" WHERE "id" = t."originalProxyId";
    IF proxy."status" <> 'confirmed' OR proxy."entryKind" <> 'payment' OR proxy."projectId" IS DISTINCT FROM project_id OR
      proxy."frozenSource"#>>'{debtor,id}' IS DISTINCT FROM debtor_id OR proxy."frozenSource"#>>'{actualPayer,id}' IS DISTINCT FROM t."destinationCompanyId" THEN
      RAISE EXCEPTION '归还主体与原代付不一致' USING ERRCODE = '23514';
    END IF;
    ownership_at := proxy."occurredAt";
  ELSIF t."originalFundMovementRelationshipId" IS NOT NULL THEN
    SELECT * INTO movement FROM public."FundMovementRelationshipEntry" WHERE "id" = t."originalFundMovementRelationshipId";
    IF movement."status" <> 'confirmed' OR movement."direction" <> 'increase' OR movement."adjustsEntryId" IS NOT NULL OR
      (movement."debtorCompanyEntityId", movement."creditorCompanyEntityId", movement."beneficiaryProjectId", movement."sourceProjectId") IS DISTINCT FROM
      (debtor_id, t."destinationCompanyId", t."sourceProjectId", t."destinationProjectId") THEN
      RAISE EXCEPTION '归还主体与原资金往来不一致' USING ERRCODE = '23514';
    END IF;
    SELECT f."occurredAt" INTO ownership_at FROM public."FundMovementLeg" l JOIN public."OperatingFact" f ON f."id" = l."operatingFactId"
      WHERE l."movementId" = movement."movementId" AND l."projectId" = project_id AND (NOT is_relationship OR l."id" = split_part(source_id, ':', 3)) ORDER BY l."id" LIMIT 1;
  ELSIF t."originalOperationalPaymentId" IS NOT NULL THEN
    SELECT "paidAt" INTO ownership_at FROM public."RegisteredOperationalPayment"
      WHERE "id" = t."originalOperationalPaymentId" AND "originalDebtorCompanyId" = debtor_id
        AND "actualPayerCompanyId" = t."destinationCompanyId" AND "projectId" = project_id;
  ELSIF t."originalInterEntityRelationshipId" IS NOT NULL THEN
    SELECT * INTO debt FROM public."InterEntityRelationshipEntry" WHERE "id" = t."originalInterEntityRelationshipId";
    IF debt."status" <> 'confirmed'
      OR debt."entryKind" NOT IN ('proxy_payment', 'outbound_loan_offset')
      OR debt."direction" <> 'increase' OR debt."adjustsEntryId" IS NOT NULL OR
      (debt."originalDebtorCompanyId", debt."creditorCompanyId", debt."projectId", debt."projectId") IS DISTINCT FROM
      (debtor_id, t."destinationCompanyId", t."sourceProjectId", t."destinationProjectId") OR debt."projectId" IS DISTINCT FROM project_id THEN
      RAISE EXCEPTION '归还主体与原跨主体往来不一致' USING ERRCODE = '23514';
    END IF;
    IF debt."paymentExecutionId" IS NOT NULL THEN SELECT "paidAt" INTO ownership_at FROM public."PaymentExecution" WHERE "id" = debt."paymentExecutionId";
    ELSIF debt."fundExecutionId" IS NOT NULL THEN SELECT "occurredAt" INTO ownership_at FROM public."FundExecution" WHERE "id" = debt."fundExecutionId";
    ELSE ownership_at := coalesce(debt."confirmedAt", debt."createdAt"); END IF;
  END IF;
  IF ownership_at IS NULL OR ownership_at > e."occurredAt" THEN RAISE EXCEPTION '缺少原债有效归属依据' USING ERRCODE = '23514'; END IF;
  RETURN ownership_at;
END;
$$;

-- =============================================================================
-- 4. Least-privilege grants & PUBLIC-leak verification
-- =============================================================================
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'jiangkong_runtime') THEN
    GRANT SELECT, INSERT ON TABLE public."RegisteredPaymentProjectAdvanceAdjustment" TO jiangkong_runtime;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'jiangkong_backup_reader') THEN
    GRANT SELECT ON TABLE public."RegisteredPaymentProjectAdvanceAdjustment" TO jiangkong_backup_reader;
  END IF;
END
$$;

DO $privilege_verify$
DECLARE
  fn_sig TEXT;
  fn_oid OID;
BEGIN
  FOREACH fn_sig IN ARRAY ARRAY[
    'public."jg_registered_payment_project_advance_adjustment_guard"()',
    'public."jg_registered_principal_return_application_check"()',
    'public."jg_inter_entity_proxy_payment_reversal_guard"()'
  ]
  LOOP
    fn_oid := pg_catalog.to_regprocedure(fn_sig);
    IF fn_oid IS NULL THEN
      RAISE EXCEPTION 'MIGRATION_407_MISSING_FUNCTION: %', fn_sig USING ERRCODE = '55000';
    END IF;
    IF EXISTS (
      SELECT 1
      FROM pg_catalog.pg_proc p
      CROSS JOIN LATERAL pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
      WHERE p.oid = fn_oid AND a.grantee = 0 AND a.privilege_type = 'EXECUTE'
    ) THEN
      RAISE EXCEPTION 'MIGRATION_407_PUBLIC_EXECUTE_LEAK: %', fn_sig USING ERRCODE = '55000';
    END IF;
  END LOOP;
END $privilege_verify$;

COMMIT;
