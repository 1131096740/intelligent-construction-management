-- Migration #411: Allow one-time unpaid remainder withdrawal (`remainingWithdrawnCents`)
-- for direct contract payments (`contract_due`) and construction-enterprise (`affiliate`)
-- payment requests (including off-book signed settlements, affiliate settlement facts,
-- and affiliate direct payments), while blocking withdrawal when pending_confirm
-- ProjectAffiliatePaymentFact rows exist and blocking new original affiliate payment facts
-- once a payment request's unpaid remainder has been withdrawn.

BEGIN;

ALTER TABLE public."PaymentRequest"
  DROP CONSTRAINT IF EXISTS "PaymentRequest_remaining_withdrawn_cents_check",
  ADD CONSTRAINT "PaymentRequest_remaining_withdrawn_cents_check" CHECK (
    "remainingWithdrawnCents" IS NULL OR (
      "sourceType" IN (
        'signed_settlement',
        'contract_advance',
        'contract_due',
        'affiliate_settlement_fact',
        'affiliate_direct_payment'
      )
      AND "approvedAmountCents" IS NOT NULL
      AND "remainingWithdrawnCents" BETWEEN 1 AND "approvedAmountCents"
      AND "paidAmountCents" + "remainingWithdrawnCents" <= "approvedAmountCents"
    )
  );

CREATE OR REPLACE FUNCTION public.jg_guard_payment_remaining_withdrawal_v1() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."remainingWithdrawnCents" IS NOT NULL THEN
      RAISE EXCEPTION '付款申请的未付款须在原审批通过后撤回' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD."remainingWithdrawnCents" IS DISTINCT FROM NEW."remainingWithdrawnCents" THEN
    IF OLD."remainingWithdrawnCents" IS NOT NULL
      OR OLD."sourceType" NOT IN (
        'signed_settlement',
        'contract_advance',
        'contract_due',
        'affiliate_settlement_fact',
        'affiliate_direct_payment'
      )
      OR OLD."status" NOT IN ('approved_pending_payment', 'partially_paid')
      OR OLD."approvedAmountCents" IS NULL
      OR NEW."remainingWithdrawnCents" IS DISTINCT FROM OLD."approvedAmountCents" - OLD."paidAmountCents"
      OR NEW."approvedAmountCents" IS DISTINCT FROM OLD."approvedAmountCents"
      OR NEW."paidAmountCents" IS DISTINCT FROM OLD."paidAmountCents"
    THEN
      RAISE EXCEPTION '付款申请只能一次性撤回原审批尚未支付的部分' USING ERRCODE = '23514';
    END IF;
    IF OLD."paymentSubjectType" = 'affiliate' AND EXISTS (
      SELECT 1
      FROM public."ProjectAffiliatePaymentFact" fact
      WHERE fact."paymentRequestId" = OLD."id"
        AND fact."status" = 'pending_confirm'
    ) THEN
      RAISE EXCEPTION '该施工企业付款申请存在待确认的实付记录，请先处理后再撤回未付余款' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.jg_guard_payment_remaining_withdrawal_v1() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.jg_guard_withdrawn_affiliate_payment_fact_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  withdrawn_cents bigint;
BEGIN
  IF NEW."paymentRequestId" IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT request."remainingWithdrawnCents" INTO withdrawn_cents
  FROM public."PaymentRequest" request
  WHERE request."id" = NEW."paymentRequestId"
  FOR UPDATE OF request;
  IF withdrawn_cents IS NOT NULL AND NEW."entryKind" = 'original' THEN
    RAISE EXCEPTION '原付款申请的未付金额已撤回，不能继续登记施工企业实付' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.jg_guard_withdrawn_affiliate_payment_fact_v1() FROM PUBLIC;

DROP TRIGGER IF EXISTS "ProjectAffiliatePaymentFact_withdrawn_remainder_guard"
  ON public."ProjectAffiliatePaymentFact";
CREATE TRIGGER "ProjectAffiliatePaymentFact_withdrawn_remainder_guard"
  BEFORE INSERT ON public."ProjectAffiliatePaymentFact"
  FOR EACH ROW EXECUTE FUNCTION public.jg_guard_withdrawn_affiliate_payment_fact_v1();

COMMIT;
