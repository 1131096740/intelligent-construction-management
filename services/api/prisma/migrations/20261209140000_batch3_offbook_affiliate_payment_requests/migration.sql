-- Batch 3: Enable Payment Workbench off-book construction-enterprise payment requests
-- (施工企业付款需求审批单) for confirmed ProjectAffiliateContractFact ledgers (both
-- pre-seal approved new off-book contracts and post-sign registered off-book contracts),
-- alongside historically taken-over affiliate Contract rows.

BEGIN;

ALTER TABLE public."PaymentRequest"
  ALTER COLUMN "contractId" DROP NOT NULL,
  ALTER COLUMN "contractVersionId" DROP NOT NULL,
  ALTER COLUMN "paymentTermsVersionId" DROP NOT NULL,
  ADD COLUMN "affiliateContractFactId" TEXT,
  ADD COLUMN "affiliateContractLedgerId" TEXT,
  ADD COLUMN "affiliateSettlementFactId" TEXT;

ALTER TABLE public."PaymentRequest"
  ADD CONSTRAINT "PaymentRequest_affiliateContractFactId_fkey"
    FOREIGN KEY ("affiliateContractFactId")
    REFERENCES public."ProjectAffiliateContractFact"("id")
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "PaymentRequest_affiliateSettlementFactId_fkey"
    FOREIGN KEY ("affiliateSettlementFactId")
    REFERENCES public."ProjectAffiliateSettlementFact"("id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE public."PaymentRequest"
  DROP CONSTRAINT IF EXISTS "PaymentRequest_sourceType_check";
ALTER TABLE public."PaymentRequest"
  ADD CONSTRAINT "PaymentRequest_sourceType_check"
  CHECK (
    "sourceType" IN (
      'settlement',
      'signed_settlement',
      'contract_advance',
      'contract_due',
      'affiliate_settlement_fact',
      'affiliate_direct_payment'
    )
  );

ALTER TABLE public."PaymentRequest"
  DROP CONSTRAINT IF EXISTS "PaymentRequest_source_settlement_check";
ALTER TABLE public."PaymentRequest"
  ADD CONSTRAINT "PaymentRequest_source_settlement_check"
  CHECK (
    ("sourceType" = 'settlement' AND "settlementId" IS NOT NULL)
    OR ("sourceType" <> 'settlement' AND "settlementId" IS NULL)
  );

ALTER TABLE public."PaymentRequest"
  ADD CONSTRAINT "PaymentRequest_contract_binding_check"
  CHECK (
    (
      "contractId" IS NOT NULL
      AND "contractVersionId" IS NOT NULL
      AND "paymentTermsVersionId" IS NOT NULL
      AND "affiliateContractFactId" IS NULL
      AND "affiliateContractLedgerId" IS NULL
      AND "affiliateSettlementFactId" IS NULL
      AND "sourceType" IN ('settlement', 'signed_settlement', 'contract_advance', 'contract_due')
    )
    OR
    (
      "contractId" IS NULL
      AND "contractVersionId" IS NULL
      AND "paymentTermsVersionId" IS NULL
      AND "paymentSubjectType" = 'affiliate'
      AND "affiliateContractFactId" IS NOT NULL
      AND "affiliateContractLedgerId" IS NOT NULL
      AND length(btrim("affiliateContractLedgerId")) > 0
      AND "sourceType" IN ('signed_settlement', 'affiliate_settlement_fact', 'affiliate_direct_payment')
    )
  );

ALTER TABLE public."PaymentRequest"
  ADD CONSTRAINT "PaymentRequest_affiliate_settlement_source_check"
  CHECK (
    ("sourceType" = 'affiliate_settlement_fact') = ("affiliateSettlementFactId" IS NOT NULL)
  );

CREATE INDEX "PaymentRequest_affiliateContractLedgerId_status_idx"
  ON public."PaymentRequest"("affiliateContractLedgerId", "status")
  WHERE "affiliateContractLedgerId" IS NOT NULL;

CREATE INDEX "PaymentRequest_affiliateContractFactId_idx"
  ON public."PaymentRequest"("affiliateContractFactId")
  WHERE "affiliateContractFactId" IS NOT NULL;

CREATE INDEX "PaymentRequest_affiliateSettlementFactId_idx"
  ON public."PaymentRequest"("affiliateSettlementFactId")
  WHERE "affiliateSettlementFactId" IS NOT NULL;

COMMIT;
