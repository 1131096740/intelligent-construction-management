-- Migration #413:
-- 1. Extend PaymentPlanItem_subject_source_chk so formal construction-enterprise (affiliate)
--    contracts stored in public."Contract" (including confirmed historical-takeover contracts
--    and newly signed system affiliate contracts) can enter the affiliate section of a project
--    fund plan via signed_settlement / settlement / contract_due, while still hard-forbidding
--    contract_advance on affiliate items and requiring plannedPayerAccountScopeKey IS NULL.
-- 2. Extend PaymentRequest_remaining_withdrawn_cents_check and
--    jg_guard_payment_remaining_withdrawal_v1() to include 'settlement' so formal opening and
--    ordinary settlements also support one-time unpaid remainder withdrawal.

BEGIN;

ALTER TABLE public."PaymentPlanItem"
  DROP CONSTRAINT IF EXISTS "PaymentPlanItem_subject_source_chk",
  ADD CONSTRAINT "PaymentPlanItem_subject_source_chk"
    CHECK (
      (
        "paymentSubjectType" = 'our_company'
        AND "sourceType" IN ('signed_settlement', 'settlement', 'contract_advance', 'contract_due')
        AND "contractId" IS NOT NULL
        AND "affiliateContractLedgerId" IS NULL
        AND "affiliateContractFactId" IS NULL
        AND "affiliateSettlementFactId" IS NULL
        AND "plannedPayerAccountScopeKey" IS NOT NULL
        AND length(btrim("plannedPayerAccountScopeKey")) > 0
        AND ("plannedPayerAccountScopeKey" = 'public_cash' OR "plannedPayerAccountScopeKey" LIKE 'company:%')
      )
      OR (
        "paymentSubjectType" = 'affiliate'
        AND "sourceType" IN ('signed_settlement', 'affiliate_settlement_fact', 'affiliate_direct_payment')
        AND "sourceType" <> 'contract_advance'
        AND "affiliateContractLedgerId" IS NOT NULL
        AND "contractId" IS NULL
        AND "contractVersionId" IS NULL
        AND "settlementId" IS NULL
        AND "plannedPayerAccountScopeKey" IS NULL
        AND "plannedPayerAccountNameSnapshot" IS NULL
      )
      OR (
        "paymentSubjectType" = 'affiliate'
        AND "sourceType" IN ('signed_settlement', 'settlement', 'contract_due')
        AND "sourceType" <> 'contract_advance'
        AND "contractId" IS NOT NULL
        AND "affiliateContractLedgerId" IS NULL
        AND "affiliateContractFactId" IS NULL
        AND "affiliateSettlementFactId" IS NULL
        AND "plannedPayerAccountScopeKey" IS NULL
        AND "plannedPayerAccountNameSnapshot" IS NULL
      )
    );

ALTER TABLE public."PaymentRequest"
  DROP CONSTRAINT IF EXISTS "PaymentRequest_remaining_withdrawn_cents_check",
  ADD CONSTRAINT "PaymentRequest_remaining_withdrawn_cents_check" CHECK (
    "remainingWithdrawnCents" IS NULL OR (
      "sourceType" IN (
        'settlement',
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
        'settlement',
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

COMMIT;
