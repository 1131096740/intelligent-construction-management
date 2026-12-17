-- Migration #410: Phase 3 Formal Principal Return Payment Reversal & Regular Expense Claim Payment Reversal
-- Strictly additive & backward-compatible on top of Migration #409.
--
-- Scope:
--   1. Extend FundAccountBalanceRegistration_transfer_kind_check with
--      'principal_return_reversal' and 'expense_payment_reversal' (preserving all #408 kinds).
--   2. Add additive reversal tracking columns & constraints to RegisteredPrincipalReturnPayment,
--      relax RegisteredPrincipalReturnCommand action/paymentId uniqueness to support 'reverse_payment',
--      upgrade jg_registered_principal_return_immutable() & jg_registered_principal_return_application_check(),
--      and add predecessor + deferred lineage conservation guards for 'principal_return_reversal'.
--   3. Add additive reversal tracking columns & constraints to ExpenseClaimPaymentExecution,
--      add ExpenseClaimPaymentExecution_reversal_immutable trigger, upgrade batch/capacity/refund guards,
--      and add predecessor + deferred lineage conservation guards for 'expense_payment_reversal'.
--   4. Least-privilege column-level UPDATE grants for jiangkong_runtime and PUBLIC-execute leak verification.
--   NOTE: Never modifies SHA-256-sealed jg_file_business_binding_columns() or FileObject triggers.

BEGIN;

-- =============================================================================
-- 1. Extend FundAccountBalanceRegistration_transfer_kind_check
-- =============================================================================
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
      'principal_return_reversal',
      'operational_payment',
      'expense_payment_reversal',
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
      'temporary_contract_advance_refund',
      'company_pool_receipt',
      'company_pool_receipt_reversal'
    ) AND "transferId" IS NULL AND "approvalInstanceId" IS NULL AND "version" > 1 AND "previousRegistrationId" IS NOT NULL AND "status" = 'confirmed' AND "balanceYuan" IS NOT NULL)
  );

-- =============================================================================
-- 2. Formal Principal Return Payment Reversal
-- =============================================================================
ALTER TABLE public."RegisteredPrincipalReturnPayment"
  ADD COLUMN IF NOT EXISTS "status" TEXT NOT NULL DEFAULT 'confirmed',
  ADD COLUMN IF NOT EXISTS "reversedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "reversedByUserId" TEXT,
  ADD COLUMN IF NOT EXISTS "reversalReason" TEXT,
  ADD COLUMN IF NOT EXISTS "reversalRegistrationId" TEXT,
  ADD COLUMN IF NOT EXISTS "reversalIdempotencyKey" TEXT;

ALTER TABLE public."RegisteredPrincipalReturnPayment"
  DROP CONSTRAINT IF EXISTS "RegisteredPrincipalReturnPayment_status_check",
  ADD CONSTRAINT "RegisteredPrincipalReturnPayment_status_check"
    CHECK ("status" IN ('confirmed', 'reversed'));

ALTER TABLE public."RegisteredPrincipalReturnPayment"
  DROP CONSTRAINT IF EXISTS "RegisteredPrincipalReturnPayment_reversedByUserId_fkey",
  ADD CONSTRAINT "RegisteredPrincipalReturnPayment_reversedByUserId_fkey"
    FOREIGN KEY ("reversedByUserId") REFERENCES public."User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE public."RegisteredPrincipalReturnPayment"
  DROP CONSTRAINT IF EXISTS "RegisteredPrincipalReturnPayment_reversalRegistrationId_fkey",
  ADD CONSTRAINT "RegisteredPrincipalReturnPayment_reversalRegistrationId_fkey"
    FOREIGN KEY ("reversalRegistrationId") REFERENCES public."FundAccountBalanceRegistration"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE UNIQUE INDEX IF NOT EXISTS "RegisteredPrincipalReturnPayment_reversalRegistrationId_key"
  ON public."RegisteredPrincipalReturnPayment"("reversalRegistrationId");

CREATE UNIQUE INDEX IF NOT EXISTS "RegisteredPrincipalReturnPayment_reversalIdempotencyKey_key"
  ON public."RegisteredPrincipalReturnPayment"("reversalIdempotencyKey");

ALTER TABLE public."RegisteredPrincipalReturnPayment"
  DROP CONSTRAINT IF EXISTS "RegisteredPrincipalReturnPayment_reversal_state_check",
  ADD CONSTRAINT "RegisteredPrincipalReturnPayment_reversal_state_check" CHECK (
    (
      "status" = 'confirmed'
      AND "reversedAt" IS NULL
      AND "reversedByUserId" IS NULL
      AND "reversalReason" IS NULL
      AND "reversalRegistrationId" IS NULL
      AND "reversalIdempotencyKey" IS NULL
    ) OR (
      "status" = 'reversed'
      AND "reversedAt" IS NOT NULL
      AND "reversedByUserId" IS NOT NULL
      AND "reversalReason" IS NOT NULL
      AND length(btrim("reversalReason")) > 0
      AND "reversalRegistrationId" IS NOT NULL
      AND "reversalIdempotencyKey" IS NOT NULL
      AND length(btrim("reversalIdempotencyKey")) > 0
    )
  );

-- Allow RegisteredPrincipalReturnCommand to record 'reverse_payment' referencing the same paymentId
ALTER TABLE public."RegisteredPrincipalReturnCommand"
  DROP CONSTRAINT IF EXISTS "RegisteredPrincipalReturnCommand_paymentId_key";

DO $$
DECLARE
  rec RECORD;
BEGIN
  FOR rec IN
    SELECT c.conname
    FROM pg_catalog.pg_constraint c
    WHERE c.conrelid = 'public."RegisteredPrincipalReturnCommand"'::regclass
      AND c.contype = 'c'
      AND (
        pg_catalog.pg_get_constraintdef(c.oid) LIKE '%''apply''%'
        OR pg_catalog.pg_get_constraintdef(c.oid) LIKE '%paymentId%'
      )
  LOOP
    EXECUTE pg_catalog.format(
      'ALTER TABLE public."RegisteredPrincipalReturnCommand" DROP CONSTRAINT %I',
      rec.conname
    );
  END LOOP;
END
$$;

ALTER TABLE public."RegisteredPrincipalReturnCommand"
  ADD CONSTRAINT "RegisteredPrincipalReturnCommand_action_check"
    CHECK ("action" IN ('apply', 'approve', 'reject', 'withdraw', 'reduce', 'pay', 'reverse_payment')),
  ADD CONSTRAINT "RegisteredPrincipalReturnCommand_payment_action_check"
    CHECK (("action" IN ('pay', 'reverse_payment')) = ("paymentId" IS NOT NULL));

CREATE UNIQUE INDEX IF NOT EXISTS "RegisteredPrincipalReturnCommand_paymentId_action_key"
  ON public."RegisteredPrincipalReturnCommand"("paymentId", "action")
  WHERE "paymentId" IS NOT NULL;

-- Upgrade immutability guard to permit controlled payment reversal transitions
CREATE OR REPLACE FUNCTION public."jg_registered_principal_return_immutable"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND TG_TABLE_NAME = 'RegisteredPrincipalReturnApplication' AND
    (to_jsonb(NEW) - ARRAY['status','approvedYuan','paidYuan','revision']) =
    (to_jsonb(OLD) - ARRAY['status','approvedYuan','paidYuan','revision']) AND
    NEW."revision" = OLD."revision" + 1 AND (
      (
        NEW."paidYuan" >= OLD."paidYuan" AND (
          (OLD."status" = 'pending' AND NEW."status" IN ('pending','rejected','withdrawn','approved')) OR
          (OLD."status" IN ('approved','partially_paid') AND NEW."status" IN ('approved','partially_paid','paid','withdrawn')
            AND NEW."approvedYuan" <= OLD."approvedYuan")
        )
      ) OR (
        OLD."status" IN ('partially_paid', 'paid')
        AND NEW."status" IN ('approved', 'partially_paid')
        AND NEW."approvedYuan" IS NOT DISTINCT FROM OLD."approvedYuan"
        AND NEW."paidYuan" >= 0
        AND NEW."paidYuan" < OLD."paidYuan"
      )
    ) THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' AND TG_TABLE_NAME = 'RegisteredPrincipalReturnPayment' AND
    OLD."status" = 'confirmed' AND NEW."status" = 'reversed' AND
    (to_jsonb(NEW) - ARRAY['status','reversedAt','reversedByUserId','reversalReason','reversalRegistrationId','reversalIdempotencyKey']) =
    (to_jsonb(OLD) - ARRAY['status','reversedAt','reversedByUserId','reversalReason','reversalRegistrationId','reversalIdempotencyKey']) THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'principal return facts are append-only' USING ERRCODE = '23514';
END;
$$;

REVOKE ALL ON FUNCTION public."jg_registered_principal_return_immutable"() FROM PUBLIC;

-- Upgrade application conservation check: count only confirmed (non-reversed) payments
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
      AND payment."status" = 'confirmed'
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

-- Predecessor & authority guard for principal_return_reversal
CREATE OR REPLACE FUNCTION public."jg_principal_return_reversal_predecessor"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  account public."RegisteredFundAccount";
  known public."FundAccountBalanceRegistration";
  actor_is_finance_director BOOLEAN := false;
  actor_is_custodian BOOLEAN := false;
BEGIN
  IF NEW."kind" <> 'principal_return_reversal' THEN
    RETURN NEW;
  END IF;

  SELECT * INTO account
  FROM public."RegisteredFundAccount" a
  WHERE a."id" = NEW."accountId"
    AND a.xmin::text = (txid_current() % 4294967296)::text;

  IF account."id" IS NULL OR NEW."confirmedByUserId" IS DISTINCT FROM NEW."createdByUserId" THEN
    RAISE EXCEPTION 'principal return reversal requires locked fund account' USING ERRCODE = '42501';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public."User" actor
    JOIN public."UserPosition" assignment ON assignment."userId" = actor."id" AND assignment."projectId" IS NULL
    JOIN public."Position" position ON position."id" = assignment."positionId" AND position."key" = 'finance_director'
    WHERE actor."id" = NEW."createdByUserId" AND actor."isActive"
  ) INTO actor_is_finance_director;

  IF account."kind" = 'public_cash' THEN
    SELECT EXISTS (
      SELECT 1
      FROM public."PublicCashCustody" custody
      JOIN public."User" keeper ON keeper."id" = custody."currentCustodianId" AND keeper."isActive"
      JOIN public."UserPosition" assignment ON assignment."userId" = keeper."id" AND assignment."projectId" IS NULL
      JOIN public."Position" position ON position."id" = assignment."positionId" AND position."key" = 'comprehensive_director'
      WHERE custody."accountId" = account."id"
        AND keeper."id" = NEW."createdByUserId"
    ) INTO actor_is_custodian;

    IF NOT (actor_is_custodian OR actor_is_finance_director) THEN
      RAISE EXCEPTION 'public_cash principal return reversal requires active comprehensive_director custodian or finance_director' USING ERRCODE = '42501';
    END IF;
  ELSE
    IF NOT actor_is_finance_director THEN
      RAISE EXCEPTION 'company principal return reversal requires active finance_director' USING ERRCODE = '42501';
    END IF;
  END IF;

  SELECT * INTO known
  FROM public."FundAccountBalanceRegistration"
  WHERE "accountId" = NEW."accountId" AND "status" = 'confirmed'
  ORDER BY "version" DESC
  LIMIT 1;

  IF known."id" IS DISTINCT FROM NEW."previousRegistrationId"
    OR known."balanceYuan" IS NULL
    OR known."coveredExecutionIds" IS DISTINCT FROM NEW."coveredExecutionIds"
    OR known."asOfDate" IS DISTINCT FROM NEW."asOfDate"
    OR EXISTS (
      SELECT 1 FROM public."FundAccountBalanceRegistration"
      WHERE "accountId" = NEW."accountId"
        AND ("status" = 'pending_review' OR "version" >= NEW."version")
    ) THEN
    RAISE EXCEPTION 'principal return reversal requires current known balance with no pending reconciliation' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public."jg_principal_return_reversal_predecessor"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "FundAccountBalanceRegistration_principal_return_reversal_predecessor" ON public."FundAccountBalanceRegistration";
CREATE TRIGGER "FundAccountBalanceRegistration_principal_return_reversal_predecessor"
  BEFORE INSERT ON public."FundAccountBalanceRegistration"
  FOR EACH ROW EXECUTE FUNCTION public."jg_principal_return_reversal_predecessor"();

-- Deferred conservation & cross-correction guard for principal_return_reversal
CREATE OR REPLACE FUNCTION public."jg_principal_return_reversal_check"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  registration_id TEXT;
  registered public."FundAccountBalanceRegistration";
  prior public."FundAccountBalanceRegistration";
  origin_reg public."FundAccountBalanceRegistration";
  payment public."RegisteredPrincipalReturnPayment";
  alloc_count INTEGER;
  mapped_count INTEGER;
  restore_sum NUMERIC(24,4);
BEGIN
  IF TG_TABLE_NAME = 'FundAccountBalanceRegistration' THEN
    IF NEW."kind" <> 'principal_return_reversal' THEN
      RETURN NULL;
    END IF;
    registration_id := NEW."id";
  ELSE
    IF NEW."reversalRegistrationId" IS NULL THEN
      RETURN NULL;
    END IF;
    registration_id := NEW."reversalRegistrationId";
  END IF;

  SELECT * INTO STRICT registered FROM public."FundAccountBalanceRegistration" WHERE "id" = registration_id;
  IF registered."kind" <> 'principal_return_reversal' THEN
    IF TG_TABLE_NAME = 'RegisteredPrincipalReturnPayment' THEN
      RAISE EXCEPTION 'principal return reversal requires principal_return_reversal registration' USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
  END IF;

  SELECT * INTO STRICT prior FROM public."FundAccountBalanceRegistration" WHERE "id" = registered."previousRegistrationId";
  SELECT * INTO payment FROM public."RegisteredPrincipalReturnPayment" WHERE "reversalRegistrationId" = registration_id;
  IF payment."id" IS NULL THEN
    RAISE EXCEPTION 'principal_return_reversal registration requires matching reversed RegisteredPrincipalReturnPayment' USING ERRCODE = '23514';
  END IF;

  IF payment."status" <> 'reversed'
    OR payment."accountId" IS DISTINCT FROM registered."accountId"
    OR payment."reversedByUserId" IS DISTINCT FROM registered."createdByUserId"
    OR registered."confirmedByUserId" IS DISTINCT FROM registered."createdByUserId"
    OR registered."asOfDate" IS DISTINCT FROM prior."asOfDate"
    OR registered."balanceYuan" <> prior."balanceYuan" + payment."amountYuan"
    OR NOT EXISTS (
      SELECT 1 FROM public."RegisteredPrincipalReturnCommand" command
      WHERE command."paymentId" = payment."id"
        AND command."applicationId" = payment."applicationId"
        AND command."actorUserId" = payment."reversedByUserId"
        AND command."action" = 'reverse_payment'
    )
    OR NOT EXISTS (
      SELECT 1 FROM public."RegisteredPrincipalReturnApplication" app
      WHERE app."id" = payment."applicationId"
        AND app.xmin::text = (txid_current() % 4294967296)::text
    ) THEN
    RAISE EXCEPTION 'principal return reversal violates balance or command conservation' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO STRICT origin_reg FROM public."FundAccountBalanceRegistration" WHERE "id" = payment."registrationId";
  IF EXISTS (
    SELECT 1
    FROM public."FundAccountBalanceRegistration" corr
    WHERE corr."accountId" = payment."accountId"
      AND corr."status" = 'confirmed'
      AND corr."kind" = 'correction'
      AND corr."version" > origin_reg."version"
  ) THEN
    RAISE EXCEPTION 'principal return payment cannot be reversed after a confirmed balance correction' USING ERRCODE = '23514';
  END IF;

  SELECT count(*)::int INTO alloc_count
  FROM public."RegisteredPrincipalReturnAllocation"
  WHERE "paymentId" = payment."id";

  WITH RECURSIVE origin_children AS (
    SELECT alloc."sourceBatchId" AS alloc_source_id, alloc."amountYuan", child."id" AS origin_child_id
    FROM public."RegisteredPrincipalReturnAllocation" alloc
    JOIN public."FundAccountSourceBatch" child
      ON child."registrationId" = origin_reg."id"
     AND child."previousSourceBatchId" = alloc."sourceBatchId"
    WHERE alloc."paymentId" = payment."id"
  ),
  descendants(alloc_source_id, amount_yuan, batch_id, visited) AS (
    SELECT oc.alloc_source_id, oc."amountYuan", oc.origin_child_id, ARRAY[oc.origin_child_id]
    FROM origin_children oc
    UNION ALL
    SELECT d.alloc_source_id, d.amount_yuan, child."id", d.visited || child."id"
    FROM descendants d
    JOIN public."FundAccountSourceBatch" child
      ON child."previousSourceBatchId" = d.batch_id
    WHERE NOT child."id" = ANY(d.visited)
  ),
  prior_hits AS (
    SELECT d.alloc_source_id, d.amount_yuan, b."id" AS prior_batch_id
    FROM descendants d
    JOIN public."FundAccountSourceBatch" b ON b."id" = d.batch_id
    WHERE b."registrationId" = prior."id"
  )
  SELECT count(*)::int, coalesce(sum(amount_yuan), 0)
  INTO mapped_count, restore_sum
  FROM prior_hits;

  IF alloc_count < 1 OR mapped_count <> alloc_count OR restore_sum <> payment."amountYuan" THEN
    RAISE EXCEPTION 'principal return reversal cannot resolve source batch lineage' USING ERRCODE = '23514';
  END IF;

  IF (SELECT count(*) FROM public."FundAccountSourceBatch" b WHERE b."registrationId" = registered."id") <>
     (SELECT count(*) FROM public."FundAccountSourceBatch" b WHERE b."registrationId" = prior."id")
    OR EXISTS (
      WITH RECURSIVE origin_children AS (
        SELECT alloc."sourceBatchId" AS alloc_source_id, alloc."amountYuan", child."id" AS origin_child_id
        FROM public."RegisteredPrincipalReturnAllocation" alloc
        JOIN public."FundAccountSourceBatch" child
          ON child."registrationId" = origin_reg."id"
         AND child."previousSourceBatchId" = alloc."sourceBatchId"
        WHERE alloc."paymentId" = payment."id"
      ),
      descendants(alloc_source_id, amount_yuan, batch_id, visited) AS (
        SELECT oc.alloc_source_id, oc."amountYuan", oc.origin_child_id, ARRAY[oc.origin_child_id]
        FROM origin_children oc
        UNION ALL
        SELECT d.alloc_source_id, d.amount_yuan, child."id", d.visited || child."id"
        FROM descendants d
        JOIN public."FundAccountSourceBatch" child
          ON child."previousSourceBatchId" = d.batch_id
        WHERE NOT child."id" = ANY(d.visited)
      ),
      restore_per_parent AS (
        SELECT b."id" AS prior_batch_id, coalesce(sum(d.amount_yuan), 0) AS restore_yuan
        FROM public."FundAccountSourceBatch" b
        LEFT JOIN descendants d ON d.batch_id = b."id"
        WHERE b."registrationId" = prior."id"
        GROUP BY b."id"
      )
      SELECT 1 FROM public."FundAccountSourceBatch" parent
      JOIN restore_per_parent rpp ON rpp.prior_batch_id = parent."id"
      LEFT JOIN LATERAL (
        SELECT count(*) AS matches FROM public."FundAccountSourceBatch" child
        WHERE child."registrationId" = registered."id"
          AND child."previousSourceBatchId" = parent."id"
          AND child."lineNo" = parent."lineNo"
          AND child."sourceStatus" = parent."sourceStatus"
          AND child."sourceName" IS NOT DISTINCT FROM parent."sourceName"
          AND child."projectStatus" = parent."projectStatus"
          AND child."projectId" IS NOT DISTINCT FROM parent."projectId"
          AND child."amountYuan" = parent."amountYuan" + rpp.restore_yuan
      ) children ON true
      WHERE parent."registrationId" = prior."id" AND children.matches <> 1
    ) THEN
    RAISE EXCEPTION 'principal return reversal must restore exact source batch amounts' USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public."jg_principal_return_reversal_check"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "FundAccountBalanceRegistration_principal_return_reversal" ON public."FundAccountBalanceRegistration";
CREATE CONSTRAINT TRIGGER "FundAccountBalanceRegistration_principal_return_reversal"
  AFTER INSERT ON public."FundAccountBalanceRegistration"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_principal_return_reversal_check"();

DROP TRIGGER IF EXISTS "RegisteredPrincipalReturnPayment_reversal_check" ON public."RegisteredPrincipalReturnPayment";
CREATE CONSTRAINT TRIGGER "RegisteredPrincipalReturnPayment_reversal_check"
  AFTER UPDATE OF "status", "reversalRegistrationId" ON public."RegisteredPrincipalReturnPayment"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_principal_return_reversal_check"();

-- =============================================================================
-- 3. Regular Expense Claim Payment Execution Reversal
-- =============================================================================
ALTER TABLE public."ExpenseClaimPaymentExecution"
  ADD COLUMN IF NOT EXISTS "status" TEXT NOT NULL DEFAULT 'confirmed',
  ADD COLUMN IF NOT EXISTS "reversedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "reversedByUserId" TEXT,
  ADD COLUMN IF NOT EXISTS "reversalReason" TEXT,
  ADD COLUMN IF NOT EXISTS "reversalRegistrationId" TEXT,
  ADD COLUMN IF NOT EXISTS "reversalIdempotencyKey" TEXT;

ALTER TABLE public."ExpenseClaimPaymentExecution"
  DROP CONSTRAINT IF EXISTS "ExpenseClaimPaymentExecution_status_check",
  ADD CONSTRAINT "ExpenseClaimPaymentExecution_status_check"
    CHECK ("status" IN ('confirmed', 'reversed'));

ALTER TABLE public."ExpenseClaimPaymentExecution"
  DROP CONSTRAINT IF EXISTS "ExpenseClaimPaymentExecution_reversedByUserId_fkey",
  ADD CONSTRAINT "ExpenseClaimPaymentExecution_reversedByUserId_fkey"
    FOREIGN KEY ("reversedByUserId") REFERENCES public."User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE public."ExpenseClaimPaymentExecution"
  DROP CONSTRAINT IF EXISTS "ExpenseClaimPaymentExecution_reversalRegistrationId_fkey",
  ADD CONSTRAINT "ExpenseClaimPaymentExecution_reversalRegistrationId_fkey"
    FOREIGN KEY ("reversalRegistrationId") REFERENCES public."FundAccountBalanceRegistration"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE UNIQUE INDEX IF NOT EXISTS "ExpenseClaimPaymentExecution_reversalRegistrationId_key"
  ON public."ExpenseClaimPaymentExecution"("reversalRegistrationId");

CREATE UNIQUE INDEX IF NOT EXISTS "ExpenseClaimPaymentExecution_reversalIdempotencyKey_key"
  ON public."ExpenseClaimPaymentExecution"("reversalIdempotencyKey");

ALTER TABLE public."ExpenseClaimPaymentExecution"
  DROP CONSTRAINT IF EXISTS "ExpenseClaimPaymentExecution_reversal_state_check",
  ADD CONSTRAINT "ExpenseClaimPaymentExecution_reversal_state_check" CHECK (
    (
      "status" = 'confirmed'
      AND "reversedAt" IS NULL
      AND "reversedByUserId" IS NULL
      AND "reversalReason" IS NULL
      AND "reversalRegistrationId" IS NULL
      AND "reversalIdempotencyKey" IS NULL
    ) OR (
      "status" = 'reversed'
      AND "reversedAt" IS NOT NULL
      AND "reversedByUserId" IS NOT NULL
      AND "reversalReason" IS NOT NULL
      AND length(btrim("reversalReason")) > 0
      AND "reversalIdempotencyKey" IS NOT NULL
      AND length(btrim("reversalIdempotencyKey")) > 0
    )
  );

-- Immutability trigger on ExpenseClaimPaymentExecution
CREATE OR REPLACE FUNCTION public."jg_expense_claim_payment_execution_reversal_immutable"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'expense claim payment executions cannot be deleted' USING ERRCODE = '23514';
  END IF;

  IF OLD."status" = 'reversed' THEN
    RAISE EXCEPTION 'reversed expense claim payment execution is permanently immutable' USING ERRCODE = '23514';
  END IF;

  IF to_jsonb(NEW) = to_jsonb(OLD) THEN
    RETURN NEW;
  END IF;

  IF OLD."status" = 'confirmed' AND NEW."status" = 'reversed'
    AND (to_jsonb(NEW) - ARRAY['status','reversedAt','reversedByUserId','reversalReason','reversalRegistrationId','reversalIdempotencyKey'])
      = (to_jsonb(OLD) - ARRAY['status','reversedAt','reversedByUserId','reversalReason','reversalRegistrationId','reversalIdempotencyKey']) THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'expense claim payment execution core facts are immutable' USING ERRCODE = '23514';
END;
$$;

REVOKE ALL ON FUNCTION public."jg_expense_claim_payment_execution_reversal_immutable"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "ExpenseClaimPaymentExecution_reversal_immutable" ON public."ExpenseClaimPaymentExecution";
CREATE TRIGGER "ExpenseClaimPaymentExecution_reversal_immutable"
  BEFORE UPDATE OR DELETE ON public."ExpenseClaimPaymentExecution"
  FOR EACH ROW EXECUTE FUNCTION public."jg_expense_claim_payment_execution_reversal_immutable"();

-- Allow controlled reversal UPDATE on batch-paid ExpenseClaimPaymentExecution rows
CREATE OR REPLACE FUNCTION public.jg_expense_claim_payment_execution_batch_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  batch_row public."ExpenseClaimPaymentBatch"%ROWTYPE;
  claim_type TEXT;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD."status" = 'confirmed' AND NEW."status" = 'reversed'
    AND (to_jsonb(NEW) - ARRAY['status','reversedAt','reversedByUserId','reversalReason','reversalRegistrationId','reversalIdempotencyKey'])
      = (to_jsonb(OLD) - ARRAY['status','reversedAt','reversedByUserId','reversalReason','reversalRegistrationId','reversalIdempotencyKey']) THEN
    RETURN NEW;
  END IF;

  IF NEW."voucherFileId" IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(190731, 13);
    IF EXISTS (
      SELECT 1 FROM public."ExpenseClaimPaymentBatch" b
      WHERE b."voucherFileId" = NEW."voucherFileId"
    ) THEN
      RAISE EXCEPTION '该文件已绑定其他业务记录，不能重复使用'
        USING ERRCODE = '23505', CONSTRAINT = 'exclusive_file_business_binding_guard';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW."paymentBatchId" IS NULL THEN
    RAISE EXCEPTION '实付明细必须关联个人回单或合并实付批次' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO batch_row
  FROM public."ExpenseClaimPaymentBatch" b
  WHERE b."id" = NEW."paymentBatchId";

  IF NOT FOUND
    OR batch_row.xmin::text IS DISTINCT FROM (txid_current() % 4294967296)::text
    OR batch_row."paidAt" IS DISTINCT FROM NEW."paidAt"
    OR batch_row."paymentMethod" IS DISTINCT FROM NEW."paymentMethod"
    OR batch_row."recordedByUserId" IS DISTINCT FROM NEW."recordedByUserId"
  THEN
    RAISE EXCEPTION '合并实付明细必须与同事务合并总单事实一致' USING ERRCODE = '23514';
  END IF;

  SELECT c."claimType" INTO claim_type
  FROM public."ExpenseClaim" c
  WHERE c."id" = NEW."expenseClaimId";

  IF claim_type IS DISTINCT FROM 'reimbursement' THEN
    RAISE EXCEPTION '合并实付仅支持员工垫付/费用报销单' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.jg_expense_claim_payment_execution_batch_guard() FROM PUBLIC;

-- Exclude reversed executions from actual purchase batch claim capacity sum
CREATE OR REPLACE FUNCTION public."jg_actual_purchase_batch_claim_capacity_guard"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  batch_id TEXT;
  batch_total BIGINT;
  batch_status TEXT;
  spot_net_paid NUMERIC;
  claim_net_paid NUMERIC;
  paid_total NUMERIC;
BEGIN
  SELECT c."actualPurchaseBatchId" INTO batch_id
  FROM public."ExpenseClaim" c WHERE c."id" = NEW."expenseClaimId";
  IF batch_id IS NULL THEN RETURN NEW; END IF;

  SELECT "effectiveTotalAmountCents", "status" INTO batch_total, batch_status
  FROM public."ActualPurchaseBatch" WHERE "id" = batch_id FOR UPDATE;
  IF batch_total IS NULL THEN
    RAISE EXCEPTION 'actual_purchase_batch_missing' USING ERRCODE = '23503';
  END IF;
  IF batch_status = 'voided' THEN
    RAISE EXCEPTION 'actual_purchase_batch_voided' USING ERRCODE = '23514';
  END IF;

  SELECT COALESCE(SUM(e."amountCents"), 0) - COALESCE((
      SELECT SUM(r."amountCents")
      FROM public."PaymentExecutionRefund" r
      JOIN public."SpotProcurementPaymentExecution" re ON re."id" = r."spotProcurementPaymentExecutionId"
      JOIN public."SpotProcurementPayment" rp ON rp."id" = re."paymentId"
      WHERE rp."actualPurchaseBatchId" = batch_id
        AND r."executionType" = 'spot_procurement_payment_execution'
        AND re."voidedAt" IS NULL
    ), 0)
  INTO spot_net_paid
  FROM public."SpotProcurementPaymentExecution" e
  JOIN public."SpotProcurementPayment" p ON p."id" = e."paymentId"
  WHERE p."actualPurchaseBatchId" = batch_id AND e."voidedAt" IS NULL;

  SELECT COALESCE(SUM(e."amountCents"), 0) - COALESCE((
      SELECT SUM(r."amountCents")
      FROM public."PaymentExecutionRefund" r
      JOIN public."ExpenseClaimPaymentExecution" re ON re."id" = r."expenseClaimPaymentExecutionId"
      JOIN public."ExpenseClaim" rc ON rc."id" = re."expenseClaimId"
      WHERE rc."actualPurchaseBatchId" = batch_id
        AND r."executionType" = 'expense_claim_payment_execution'
        AND re."status" = 'confirmed'
    ), 0)
  INTO claim_net_paid
  FROM public."ExpenseClaimPaymentExecution" e
  JOIN public."ExpenseClaim" c ON c."id" = e."expenseClaimId"
  WHERE c."actualPurchaseBatchId" = batch_id
    AND e."status" = 'confirmed'
    AND (TG_OP <> 'UPDATE' OR e."id" <> OLD."id");

  paid_total := spot_net_paid + claim_net_paid;
  IF paid_total + NEW."amountCents" > batch_total THEN
    RAISE EXCEPTION 'actual_purchase_batch_overpay' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public."jg_actual_purchase_batch_claim_capacity_guard"() FROM PUBLIC;

-- Block refunds against reversed ExpenseClaimPaymentExecution rows
CREATE OR REPLACE FUNCTION public."jg_payment_execution_refund_guard"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  execution_amount BIGINT;
  execution_paid_at DATE;
  already_refunded NUMERIC;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'payment_execution_refund_is_append_only' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'payment_execution_refund_is_append_only' USING ERRCODE = '23514';
  END IF;

  IF NEW."executionType" = 'company_transfer_repayment' THEN
    PERFORM public."assertOperatingLedgerWriteContext"(NEW."recordedByUserId");
    IF NOT EXISTS (
      SELECT 1
      FROM public."CompanyTransferEvent" returned
      JOIN public."CompanyTransfer" transfer ON transfer.id = returned."transferId"
      JOIN public."CompanyTransferBankClaim" claim
        ON claim."eventId" = returned.id AND claim."observationId" = returned."observationId"
      WHERE returned.id = NEW."companyTransferReturnEventId"
        AND returned.kind = 'returned'
        AND returned."returnedIncomingEventId" = NEW."companyTransferIncomingEventId"
        AND NEW."companyTransferDebtCorrectionId" IS NOT DISTINCT FROM (
          SELECT correction.id FROM public."CompanyTransferOriginalDebtCorrection" correction
          WHERE correction."outgoingEventId" = returned."outgoingEventId" AND correction.status = 'confirmed'
        )
        AND returned."amountCents" = NEW."amountCents"
        AND returned."recordedByUserId" = NEW."recordedByUserId"
        AND NEW."receivedAt" = ((returned."occurredAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Shanghai')::date
        AND NEW."receivedAt" <= (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Shanghai')::date
        AND NEW."projectId" IS NOT DISTINCT FROM transfer."sourceProjectId"
        AND NEW."evidenceReference" = returned."observationId"
        AND NEW."idempotencyKey" = returned."idempotencyKey"
        AND NEW."payloadFingerprint" = returned."requestFingerprint"
    ) THEN RAISE EXCEPTION 'payment_execution_refund_transfer_source_mismatch' USING ERRCODE = '23514'; END IF;
    RETURN NEW;
  END IF;

  IF NEW."executionType" = 'payment_execution' THEN
    SELECT "amountCents", "paidAt"::date INTO execution_amount, execution_paid_at
    FROM public."PaymentExecution" WHERE "id" = NEW."paymentExecutionId";
  ELSIF NEW."executionType" = 'spot_procurement_payment_execution' THEN
    SELECT "amountCents", "paidAt"::date INTO execution_amount, execution_paid_at
    FROM public."SpotProcurementPaymentExecution"
    WHERE "id" = NEW."spotProcurementPaymentExecutionId" AND "voidedAt" IS NULL
    FOR UPDATE;
  ELSE
    SELECT "amountCents", "paidAt"::date INTO execution_amount, execution_paid_at
    FROM public."ExpenseClaimPaymentExecution"
    WHERE "id" = NEW."expenseClaimPaymentExecutionId"
      AND "status" = 'confirmed'
    FOR UPDATE;
  END IF;

  IF execution_amount IS NULL THEN
    RAISE EXCEPTION 'payment_execution_refund_original_missing' USING ERRCODE = '23503';
  END IF;
  IF NEW."executionType" <> 'payment_execution' AND NEW."receivedAt" < execution_paid_at THEN
    RAISE EXCEPTION 'payment_execution_refund_before_payment' USING ERRCODE = '23514';
  END IF;
  IF NEW."receivedAt" > (CASE WHEN NEW."executionType" = 'payment_execution'
    THEN (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Shanghai')::date ELSE CURRENT_DATE END) THEN
    RAISE EXCEPTION 'payment_execution_refund_future_date' USING ERRCODE = '23514';
  END IF;

  IF NEW."executionType" = 'payment_execution' THEN
    SELECT COALESCE(SUM("amountCents"), 0) INTO already_refunded
    FROM public."PaymentExecutionRefund"
    WHERE "executionType" = 'payment_execution' AND "paymentExecutionId" = NEW."paymentExecutionId";
  ELSIF NEW."executionType" = 'spot_procurement_payment_execution' THEN
    SELECT COALESCE(SUM("amountCents"), 0) INTO already_refunded
    FROM public."PaymentExecutionRefund"
    WHERE "executionType" = 'spot_procurement_payment_execution'
      AND "spotProcurementPaymentExecutionId" = NEW."spotProcurementPaymentExecutionId";
  ELSE
    SELECT COALESCE(SUM("amountCents"), 0) INTO already_refunded
    FROM public."PaymentExecutionRefund"
    WHERE "executionType" = 'expense_claim_payment_execution'
      AND "expenseClaimPaymentExecutionId" = NEW."expenseClaimPaymentExecutionId";
  END IF;

  IF NEW."executionType" <> 'payment_execution' AND already_refunded + NEW."amountCents" > execution_amount THEN
    RAISE EXCEPTION 'payment_execution_refund_cap_exceeded' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public."jg_payment_execution_refund_guard"() FROM PUBLIC;

-- Predecessor & strict account role boundary guard for expense_payment_reversal
CREATE OR REPLACE FUNCTION public."jg_expense_payment_reversal_predecessor"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  account public."RegisteredFundAccount";
  known public."FundAccountBalanceRegistration";
  actor_is_finance_director BOOLEAN := false;
  actor_is_custodian BOOLEAN := false;
BEGIN
  IF NEW."kind" <> 'expense_payment_reversal' THEN
    RETURN NEW;
  END IF;

  SELECT * INTO account
  FROM public."RegisteredFundAccount" a
  WHERE a."id" = NEW."accountId"
    AND a.xmin::text = (txid_current() % 4294967296)::text;

  IF account."id" IS NULL OR NEW."confirmedByUserId" IS DISTINCT FROM NEW."createdByUserId" THEN
    RAISE EXCEPTION 'expense payment reversal requires locked fund account' USING ERRCODE = '42501';
  END IF;

  IF account."kind" = 'public_cash' THEN
    SELECT EXISTS (
      SELECT 1
      FROM public."PublicCashCustody" custody
      JOIN public."User" keeper ON keeper."id" = custody."currentCustodianId" AND keeper."isActive"
      JOIN public."UserPosition" assignment ON assignment."userId" = keeper."id" AND assignment."projectId" IS NULL
      JOIN public."Position" position ON position."id" = assignment."positionId" AND position."key" = 'comprehensive_director'
      WHERE custody."accountId" = account."id"
        AND keeper."id" = NEW."createdByUserId"
    ) INTO actor_is_custodian;

    IF NOT actor_is_custodian THEN
      RAISE EXCEPTION 'public_cash expense payment reversal requires active comprehensive_director custodian' USING ERRCODE = '42501';
    END IF;
  ELSE
    SELECT EXISTS (
      SELECT 1
      FROM public."User" actor
      JOIN public."UserPosition" assignment ON assignment."userId" = actor."id" AND assignment."projectId" IS NULL
      JOIN public."Position" position ON position."id" = assignment."positionId" AND position."key" = 'finance_director'
      WHERE actor."id" = NEW."createdByUserId" AND actor."isActive"
    ) INTO actor_is_finance_director;

    IF NOT actor_is_finance_director THEN
      RAISE EXCEPTION 'company expense payment reversal requires active finance_director' USING ERRCODE = '42501';
    END IF;
  END IF;

  SELECT * INTO known
  FROM public."FundAccountBalanceRegistration"
  WHERE "accountId" = NEW."accountId" AND "status" = 'confirmed'
  ORDER BY "version" DESC
  LIMIT 1;

  IF known."id" IS DISTINCT FROM NEW."previousRegistrationId"
    OR known."balanceYuan" IS NULL
    OR known."coveredExecutionIds" IS DISTINCT FROM NEW."coveredExecutionIds"
    OR known."asOfDate" IS DISTINCT FROM NEW."asOfDate"
    OR EXISTS (
      SELECT 1 FROM public."FundAccountBalanceRegistration"
      WHERE "accountId" = NEW."accountId"
        AND ("status" = 'pending_review' OR "version" >= NEW."version")
    ) THEN
    RAISE EXCEPTION 'expense payment reversal requires current known balance with no pending reconciliation' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public."jg_expense_payment_reversal_predecessor"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "FundAccountBalanceRegistration_expense_payment_reversal_predecessor" ON public."FundAccountBalanceRegistration";
CREATE TRIGGER "FundAccountBalanceRegistration_expense_payment_reversal_predecessor"
  BEFORE INSERT ON public."FundAccountBalanceRegistration"
  FOR EACH ROW EXECUTE FUNCTION public."jg_expense_payment_reversal_predecessor"();

-- Deferred conservation, refund-block, & cross-correction guard for expense_payment_reversal
CREATE OR REPLACE FUNCTION public."jg_expense_payment_reversal_check"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  exec_row public."ExpenseClaimPaymentExecution";
  claim_type TEXT;
  op_row public."RegisteredOperationalPayment";
  registered public."FundAccountBalanceRegistration";
  prior public."FundAccountBalanceRegistration";
  origin_reg public."FundAccountBalanceRegistration";
  expected_yuan NUMERIC(24,4);
  alloc_count INTEGER;
  mapped_count INTEGER;
  restore_sum NUMERIC(24,4);
BEGIN
  IF TG_TABLE_NAME = 'FundAccountBalanceRegistration' THEN
    IF NEW."kind" <> 'expense_payment_reversal' THEN
      RETURN NULL;
    END IF;
    SELECT * INTO exec_row
    FROM public."ExpenseClaimPaymentExecution"
    WHERE "reversalRegistrationId" = NEW."id";
    IF exec_row."id" IS NULL THEN
      RAISE EXCEPTION 'expense_payment_reversal registration requires matching reversed ExpenseClaimPaymentExecution' USING ERRCODE = '23514';
    END IF;
  ELSE
    IF NEW."status" <> 'reversed' THEN
      RETURN NULL;
    END IF;
    SELECT * INTO STRICT exec_row
    FROM public."ExpenseClaimPaymentExecution"
    WHERE "id" = NEW."id";
  END IF;

  SELECT c."claimType" INTO claim_type
  FROM public."ExpenseClaim" c
  WHERE c."id" = exec_row."expenseClaimId";

  IF claim_type IS DISTINCT FROM 'reimbursement' THEN
    RAISE EXCEPTION 'only reimbursement expense claim payment executions can be reversed' USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public."PaymentExecutionRefund" r
    WHERE r."executionType" = 'expense_claim_payment_execution'
      AND r."expenseClaimPaymentExecutionId" = exec_row."id"
  ) THEN
    RAISE EXCEPTION 'expense claim payment execution with existing refund cannot be reversed' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO op_row
  FROM public."RegisteredOperationalPayment"
  WHERE "expenseExecutionId" = exec_row."id";

  IF op_row."id" IS NULL OR op_row."openingTreatment" = 'included_in_opening' OR op_row."registrationId" IS NULL THEN
    IF exec_row."reversalRegistrationId" IS NOT NULL THEN
      RAISE EXCEPTION 'included_in_opening or non-registered expense payment reversal must not mutate fund balance' USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
  END IF;

  IF exec_row."reversalRegistrationId" IS NULL THEN
    RAISE EXCEPTION 'balance-deducted expense payment reversal requires expense_payment_reversal registration' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO STRICT registered FROM public."FundAccountBalanceRegistration" WHERE "id" = exec_row."reversalRegistrationId";
  IF registered."kind" <> 'expense_payment_reversal' THEN
    RAISE EXCEPTION 'expense payment reversal requires expense_payment_reversal registration kind' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO STRICT prior FROM public."FundAccountBalanceRegistration" WHERE "id" = registered."previousRegistrationId";
  expected_yuan := (exec_row."amountCents"::numeric / 100)::numeric(24,4);

  IF op_row."accountId" IS DISTINCT FROM registered."accountId"
    OR exec_row."reversedByUserId" IS DISTINCT FROM registered."createdByUserId"
    OR registered."confirmedByUserId" IS DISTINCT FROM registered."createdByUserId"
    OR registered."asOfDate" IS DISTINCT FROM prior."asOfDate"
    OR registered."balanceYuan" <> prior."balanceYuan" + expected_yuan THEN
    RAISE EXCEPTION 'expense payment reversal violates balance conservation' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO STRICT origin_reg FROM public."FundAccountBalanceRegistration" WHERE "id" = op_row."registrationId";
  IF EXISTS (
    SELECT 1
    FROM public."FundAccountBalanceRegistration" corr
    WHERE corr."accountId" = op_row."accountId"
      AND corr."status" = 'confirmed'
      AND corr."kind" = 'correction'
      AND corr."version" > origin_reg."version"
  ) THEN
    RAISE EXCEPTION 'expense claim payment execution cannot be reversed after a confirmed balance correction' USING ERRCODE = '23514';
  END IF;

  SELECT count(*)::int INTO alloc_count
  FROM public."RegisteredOperationalPaymentAllocation"
  WHERE "paymentId" = op_row."id";

  WITH RECURSIVE origin_children AS (
    SELECT alloc."sourceBatchId" AS alloc_source_id,
           (alloc."amountCents"::numeric / 100)::numeric(24,4) AS amount_yuan,
           child."id" AS origin_child_id
    FROM public."RegisteredOperationalPaymentAllocation" alloc
    JOIN public."FundAccountSourceBatch" child
      ON child."registrationId" = origin_reg."id"
     AND child."previousSourceBatchId" = alloc."sourceBatchId"
    WHERE alloc."paymentId" = op_row."id"
  ),
  descendants(alloc_source_id, amount_yuan, batch_id, visited) AS (
    SELECT oc.alloc_source_id, oc.amount_yuan, oc.origin_child_id, ARRAY[oc.origin_child_id]
    FROM origin_children oc
    UNION ALL
    SELECT d.alloc_source_id, d.amount_yuan, child."id", d.visited || child."id"
    FROM descendants d
    JOIN public."FundAccountSourceBatch" child
      ON child."previousSourceBatchId" = d.batch_id
    WHERE NOT child."id" = ANY(d.visited)
  ),
  prior_hits AS (
    SELECT d.alloc_source_id, d.amount_yuan, b."id" AS prior_batch_id
    FROM descendants d
    JOIN public."FundAccountSourceBatch" b ON b."id" = d.batch_id
    WHERE b."registrationId" = prior."id"
  )
  SELECT count(*)::int, coalesce(sum(amount_yuan), 0)
  INTO mapped_count, restore_sum
  FROM prior_hits;

  IF alloc_count < 1 OR mapped_count <> alloc_count OR restore_sum <> expected_yuan THEN
    RAISE EXCEPTION 'expense payment reversal cannot resolve source batch lineage' USING ERRCODE = '23514';
  END IF;

  IF (SELECT count(*) FROM public."FundAccountSourceBatch" b WHERE b."registrationId" = registered."id") <>
     (SELECT count(*) FROM public."FundAccountSourceBatch" b WHERE b."registrationId" = prior."id")
    OR EXISTS (
      WITH RECURSIVE origin_children AS (
        SELECT alloc."sourceBatchId" AS alloc_source_id,
               (alloc."amountCents"::numeric / 100)::numeric(24,4) AS amount_yuan,
               child."id" AS origin_child_id
        FROM public."RegisteredOperationalPaymentAllocation" alloc
        JOIN public."FundAccountSourceBatch" child
          ON child."registrationId" = origin_reg."id"
         AND child."previousSourceBatchId" = alloc."sourceBatchId"
        WHERE alloc."paymentId" = op_row."id"
      ),
      descendants(alloc_source_id, amount_yuan, batch_id, visited) AS (
        SELECT oc.alloc_source_id, oc.amount_yuan, oc.origin_child_id, ARRAY[oc.origin_child_id]
        FROM origin_children oc
        UNION ALL
        SELECT d.alloc_source_id, d.amount_yuan, child."id", d.visited || child."id"
        FROM descendants d
        JOIN public."FundAccountSourceBatch" child
          ON child."previousSourceBatchId" = d.batch_id
        WHERE NOT child."id" = ANY(d.visited)
      ),
      restore_per_parent AS (
        SELECT b."id" AS prior_batch_id, coalesce(sum(d.amount_yuan), 0) AS restore_yuan
        FROM public."FundAccountSourceBatch" b
        LEFT JOIN descendants d ON d.batch_id = b."id"
        WHERE b."registrationId" = prior."id"
        GROUP BY b."id"
      )
      SELECT 1 FROM public."FundAccountSourceBatch" parent
      JOIN restore_per_parent rpp ON rpp.prior_batch_id = parent."id"
      LEFT JOIN LATERAL (
        SELECT count(*) AS matches FROM public."FundAccountSourceBatch" child
        WHERE child."registrationId" = registered."id"
          AND child."previousSourceBatchId" = parent."id"
          AND child."lineNo" = parent."lineNo"
          AND child."sourceStatus" = parent."sourceStatus"
          AND child."sourceName" IS NOT DISTINCT FROM parent."sourceName"
          AND child."projectStatus" = parent."projectStatus"
          AND child."projectId" IS NOT DISTINCT FROM parent."projectId"
          AND child."amountYuan" = parent."amountYuan" + rpp.restore_yuan
      ) children ON true
      WHERE parent."registrationId" = prior."id" AND children.matches <> 1
    ) THEN
    RAISE EXCEPTION 'expense payment reversal must restore exact source batch amounts' USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public."jg_expense_payment_reversal_check"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "FundAccountBalanceRegistration_expense_payment_reversal" ON public."FundAccountBalanceRegistration";
CREATE CONSTRAINT TRIGGER "FundAccountBalanceRegistration_expense_payment_reversal"
  AFTER INSERT ON public."FundAccountBalanceRegistration"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_expense_payment_reversal_check"();

DROP TRIGGER IF EXISTS "ExpenseClaimPaymentExecution_reversal_check" ON public."ExpenseClaimPaymentExecution";
CREATE CONSTRAINT TRIGGER "ExpenseClaimPaymentExecution_reversal_check"
  AFTER UPDATE OF "status", "reversalRegistrationId" ON public."ExpenseClaimPaymentExecution"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_expense_payment_reversal_check"();

-- =============================================================================
-- 4. Least-privilege grants & PUBLIC-execute leak verification
-- =============================================================================
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'jiangkong_runtime') THEN
    GRANT UPDATE ("status", "reversedAt", "reversedByUserId", "reversalReason", "reversalRegistrationId", "reversalIdempotencyKey")
      ON TABLE public."RegisteredPrincipalReturnPayment" TO jiangkong_runtime;
    GRANT UPDATE ("status", "reversedAt", "reversedByUserId", "reversalReason", "reversalRegistrationId", "reversalIdempotencyKey")
      ON TABLE public."ExpenseClaimPaymentExecution" TO jiangkong_runtime;
  END IF;
END
$$;

DO $privilege_verify$
DECLARE
  fn_sig TEXT;
  fn_oid OID;
BEGIN
  FOREACH fn_sig IN ARRAY ARRAY[
    'public."jg_registered_principal_return_immutable"()',
    'public."jg_registered_principal_return_application_check"()',
    'public."jg_principal_return_reversal_predecessor"()',
    'public."jg_principal_return_reversal_check"()',
    'public."jg_expense_claim_payment_execution_reversal_immutable"()',
    'public.jg_expense_claim_payment_execution_batch_guard()',
    'public."jg_actual_purchase_batch_claim_capacity_guard"()',
    'public."jg_payment_execution_refund_guard"()',
    'public."jg_expense_payment_reversal_predecessor"()',
    'public."jg_expense_payment_reversal_check"()'
  ]
  LOOP
    fn_oid := pg_catalog.to_regprocedure(fn_sig);
    IF fn_oid IS NULL THEN
      RAISE EXCEPTION 'MIGRATION_410_MISSING_FUNCTION: %', fn_sig USING ERRCODE = '55000';
    END IF;
    IF EXISTS (
      SELECT 1
      FROM pg_catalog.pg_proc p
      CROSS JOIN LATERAL pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
      WHERE p.oid = fn_oid AND a.grantee = 0 AND a.privilege_type = 'EXECUTE'
    ) THEN
      RAISE EXCEPTION 'MIGRATION_410_PUBLIC_EXECUTE_LEAK: %', fn_sig USING ERRCODE = '55000';
    END IF;
  END LOOP;
END $privilege_verify$;

COMMIT;
