-- Issue #657 (Wave 0B / T1): ActualPurchaseBatch cross-channel capacity guards,
-- PaymentExecutionRefund execution-row locking, and actualPurchaseBatchId indexes.
--
-- Notes:
--   1. Never use CREATE INDEX CONCURRENTLY inside Prisma migration.sql (SQLSTATE 25001).
--   2. Both SpotProcurementPaymentExecution_actual_batch_capacity and
--      ExpenseClaimPaymentExecution_actual_batch_capacity fire on BEFORE INSERT OR UPDATE,
--      lock ActualPurchaseBatch FOR UPDATE, sum net paid across BOTH payment channels
--      (spot + expense claim), exclude the row being updated on UPDATE, and filter out
--      refunds belonging to voided spot executions so voided rows never inflate capacity.
--   3. Both jg_payment_execution_refund_guard and jg_payment_refund_effective_capacity_v1
--      lock the target execution row FOR UPDATE before summing prior refunds so concurrent
--      double-refunds cannot exceed execution amount under Read Committed isolation.
--   4. Preserves least-privilege grants for jiangkong_runtime without granting to PUBLIC
--      or WITH GRANT OPTION.

BEGIN;
SET LOCAL search_path = pg_catalog, public;

CREATE INDEX IF NOT EXISTS "SpotProcurementPayment_actual_batch_idx"
  ON public."SpotProcurementPayment"("actualPurchaseBatchId");

CREATE INDEX IF NOT EXISTS "ExpenseClaim_actual_batch_idx"
  ON public."ExpenseClaim"("actualPurchaseBatchId");

-- Cross-channel actual purchase batch capacity guard for spot procurement executions.
CREATE OR REPLACE FUNCTION public."jg_actual_purchase_batch_spot_capacity_guard"()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  batch_id TEXT;
  batch_total BIGINT;
  batch_status TEXT;
  spot_net_paid NUMERIC;
  claim_net_paid NUMERIC;
  paid_total NUMERIC;
BEGIN
  IF NEW."voidedAt" IS NOT NULL THEN RETURN NEW; END IF;

  SELECT p."actualPurchaseBatchId" INTO batch_id
  FROM public."SpotProcurementPayment" p WHERE p."id" = NEW."paymentId";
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
  WHERE p."actualPurchaseBatchId" = batch_id
    AND e."voidedAt" IS NULL
    AND (TG_OP <> 'UPDATE' OR e."id" <> OLD."id");

  SELECT COALESCE(SUM(e."amountCents"), 0) - COALESCE((
      SELECT SUM(r."amountCents")
      FROM public."PaymentExecutionRefund" r
      JOIN public."ExpenseClaimPaymentExecution" re ON re."id" = r."expenseClaimPaymentExecutionId"
      JOIN public."ExpenseClaim" rc ON rc."id" = re."expenseClaimId"
      WHERE rc."actualPurchaseBatchId" = batch_id
        AND r."executionType" = 'expense_claim_payment_execution'
    ), 0)
  INTO claim_net_paid
  FROM public."ExpenseClaimPaymentExecution" e
  JOIN public."ExpenseClaim" c ON c."id" = e."expenseClaimId"
  WHERE c."actualPurchaseBatchId" = batch_id;

  paid_total := spot_net_paid + claim_net_paid;
  IF paid_total + NEW."amountCents" > batch_total THEN
    RAISE EXCEPTION 'actual_purchase_batch_overpay' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS "SpotProcurementPaymentExecution_actual_batch_capacity"
  ON public."SpotProcurementPaymentExecution";
CREATE TRIGGER "SpotProcurementPaymentExecution_actual_batch_capacity"
BEFORE INSERT OR UPDATE OF "paymentId", "amountCents", "voidedAt"
ON public."SpotProcurementPaymentExecution"
FOR EACH ROW EXECUTE FUNCTION public."jg_actual_purchase_batch_spot_capacity_guard"();

-- Cross-channel actual purchase batch capacity guard for expense claim executions.
CREATE OR REPLACE FUNCTION public."jg_actual_purchase_batch_claim_capacity_guard"()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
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
    ), 0)
  INTO claim_net_paid
  FROM public."ExpenseClaimPaymentExecution" e
  JOIN public."ExpenseClaim" c ON c."id" = e."expenseClaimId"
  WHERE c."actualPurchaseBatchId" = batch_id
    AND (TG_OP <> 'UPDATE' OR e."id" <> OLD."id");

  paid_total := spot_net_paid + claim_net_paid;
  IF paid_total + NEW."amountCents" > batch_total THEN
    RAISE EXCEPTION 'actual_purchase_batch_overpay' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS "ExpenseClaimPaymentExecution_actual_batch_capacity"
  ON public."ExpenseClaimPaymentExecution";
CREATE TRIGGER "ExpenseClaimPaymentExecution_actual_batch_capacity"
BEFORE INSERT OR UPDATE OF "expenseClaimId", "amountCents"
ON public."ExpenseClaimPaymentExecution"
FOR EACH ROW EXECUTE FUNCTION public."jg_actual_purchase_batch_claim_capacity_guard"();

-- Refund guard: serialize concurrent refunds by locking the target execution row FOR UPDATE
-- before checking cumulative refunded total.
CREATE OR REPLACE FUNCTION public."jg_payment_execution_refund_guard"()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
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
    -- The transfer guard locks the parent and enforces the receipt cap at full timestamp precision.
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

DROP TRIGGER IF EXISTS "PaymentExecutionRefund_guard" ON public."PaymentExecutionRefund";
CREATE TRIGGER "PaymentExecutionRefund_guard"
BEFORE INSERT OR UPDATE OR DELETE ON public."PaymentExecutionRefund"
FOR EACH ROW EXECUTE FUNCTION public."jg_payment_execution_refund_guard"();

-- Effective capacity trigger (SECURITY DEFINER): runs before PaymentExecutionRefund_guard
-- alphabetically and locks the execution row FOR UPDATE across all execution channels.
CREATE OR REPLACE FUNCTION public.jg_payment_refund_effective_capacity_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE maximum bigint; current_day date; refunded numeric;
BEGIN
  IF NEW."executionType" = 'payment_execution' THEN
    PERFORM 1 FROM public."PaymentExecution" WHERE id = NEW."paymentExecutionId" FOR UPDATE;
    SELECT effective_amount, effective_day INTO maximum, current_day
      FROM public.jg_payment_effective_state_v1(NEW."paymentExecutionId");
    PERFORM public.jg_verified_refund_earliest_v1(NEW."paymentExecutionId");
    IF NEW."receivedAt" < current_day THEN
      RAISE EXCEPTION 'payment_execution_refund_before_payment' USING ERRCODE = '23514';
    END IF;
    SELECT COALESCE(SUM("amountCents"), 0) INTO refunded FROM public."PaymentExecutionRefund"
      WHERE "executionType" = 'payment_execution' AND "paymentExecutionId" = NEW."paymentExecutionId";
    IF refunded + NEW."amountCents" > maximum THEN
      RAISE EXCEPTION 'payment_execution_refund_cap_exceeded' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW."executionType" = 'spot_procurement_payment_execution' THEN
    PERFORM 1 FROM public."SpotProcurementPaymentExecution"
      WHERE id = NEW."spotProcurementPaymentExecutionId" AND "voidedAt" IS NULL FOR UPDATE;
  ELSIF NEW."executionType" = 'expense_claim_payment_execution' THEN
    PERFORM 1 FROM public."ExpenseClaimPaymentExecution"
      WHERE id = NEW."expenseClaimPaymentExecutionId" FOR UPDATE;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.jg_payment_refund_effective_capacity_v1() FROM PUBLIC;

DROP TRIGGER IF EXISTS "PaymentExecutionRefund_effective_capacity" ON public."PaymentExecutionRefund";
CREATE TRIGGER "PaymentExecutionRefund_effective_capacity"
BEFORE INSERT ON public."PaymentExecutionRefund"
FOR EACH ROW EXECUTE FUNCTION public.jg_payment_refund_effective_capacity_v1();

-- Ensure jiangkong_runtime holds least-privilege column UPDATE ("id") on batch/execution
-- tables so SELECT ... FOR UPDATE row locks never fail under restricted runtime roles.
DO $runtime_grants$
DECLARE
  runtime_oid oid;
  owner_oid oid := current_user::regrole::oid;
BEGIN
  SELECT oid INTO runtime_oid
  FROM pg_catalog.pg_roles
  WHERE rolname = 'jiangkong_runtime';

  IF runtime_oid IS NULL THEN
    RETURN;
  END IF;

  IF runtime_oid = owner_oid OR EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles
    WHERE oid = runtime_oid
      AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION 'RUNTIME_ROLE_NOT_RESTRICTED: jiangkong_runtime must be a distinct non-superuser role'
      USING ERRCODE = '55000';
  END IF;

  IF pg_catalog.to_regclass('public."ActualPurchaseBatch"') IS NOT NULL THEN
    GRANT UPDATE ("id") ON TABLE public."ActualPurchaseBatch" TO jiangkong_runtime;
  END IF;
  IF pg_catalog.to_regclass('public."SpotProcurementPaymentExecution"') IS NOT NULL THEN
    GRANT UPDATE ("id") ON TABLE public."SpotProcurementPaymentExecution" TO jiangkong_runtime;
  END IF;
  IF pg_catalog.to_regclass('public."ExpenseClaimPaymentExecution"') IS NOT NULL THEN
    GRANT UPDATE ("id") ON TABLE public."ExpenseClaimPaymentExecution" TO jiangkong_runtime;
  END IF;
END;
$runtime_grants$;

COMMIT;
