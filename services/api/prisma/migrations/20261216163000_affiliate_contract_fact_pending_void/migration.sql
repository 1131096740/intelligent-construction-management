-- Append-only withdrawal/void for unconfirmed (pending_confirm) ProjectAffiliateContractFact rows.
-- Security & immutability invariants:
--   1. DELETE remains strictly forbidden on ProjectAffiliateContractFact.
--   2. Confirmed rows remain forever append-only and cannot be updated or voided.
--   3. Voided rows are terminal and immutable (cannot be resurrected or modified).
--   4. Only pending_confirm -> voided is allowed (besides pending_confirm -> confirmed),
--      requiring non-null voidedAt, non-blank voidedByUserId, non-blank voidReason,
--      null confirmation columns, and zero mutations to all business/identity fields.
--   5. Partial unique indexes exclude voided rows so a mistaken unconfirmed record can be
--      re-entered cleanly with the same externalContractReference after voiding.
-- Leaves all 8 SHA-256-pinned tables and jg_file_business_binding_columns() untouched.

BEGIN;

ALTER TABLE public."ProjectAffiliateContractFact"
  ADD COLUMN "voidedAt" TIMESTAMP(3),
  ADD COLUMN "voidedByUserId" TEXT,
  ADD COLUMN "voidReason" TEXT;

ALTER TABLE public."ProjectAffiliateContractFact"
  DROP CONSTRAINT IF EXISTS "ProjectAffiliateContractFact_business_check";

ALTER TABLE public."ProjectAffiliateContractFact"
  ADD CONSTRAINT "ProjectAffiliateContractFact_business_check" CHECK (
    "entryKind" IN ('original', 'correction', 'reversal')
    AND "effectDirection" IN ('increase', 'decrease')
    AND "contractType" IN (
      'material_purchase',
      'equipment_rental',
      'labor_subcontract',
      'professional_subcontract',
      'general_settlement',
      'general_direct_payment'
    )
    AND "amountNature" IN ('fixed', 'uncapped')
    AND (
      ("amountNature" = 'fixed' AND "amountCents" IS NOT NULL AND "amountCents" > 0)
      OR ("amountNature" = 'uncapped' AND "amountCents" IS NULL)
    )
    AND (
      ("entryKind" = 'original' AND "adjustsFactId" IS NULL AND "effectDirection" = 'increase')
      OR ("entryKind" <> 'original' AND "adjustsFactId" IS NOT NULL)
    )
    AND (
      ("advanceAllowed" = false
        AND "advanceLimitCents" IS NULL
        AND "advanceTermsSummary" IS NULL)
      OR
      ("advanceAllowed" = true
        AND "contractType" <> 'general_direct_payment'
        AND "advanceLimitCents" IS NOT NULL
        AND "advanceLimitCents" > 0
        AND "advanceTermsSummary" IS NOT NULL
        AND length(btrim("advanceTermsSummary")) > 0)
    )
    AND "basisType" IN ('written', 'oral')
    AND "documentVersion" >= 1
    AND length("requestFingerprint") = 64
    AND (
      ("basisType" = 'written'
        AND "evidenceFileId" IS NOT NULL
        AND "fileContentSha256Snapshot" IS NOT NULL
        AND length("fileContentSha256Snapshot") = 64)
      OR
      ("basisType" = 'oral'
        AND (
          ("evidenceFileId" IS NULL AND "fileContentSha256Snapshot" IS NULL)
          OR ("evidenceFileId" IS NOT NULL
            AND "fileContentSha256Snapshot" IS NOT NULL
            AND length("fileContentSha256Snapshot") = 64)
        ))
    )
    AND (
      ("status" = 'pending_confirm'
        AND "confirmedByUserId" IS NULL
        AND "confirmedAt" IS NULL
        AND "confirmationActionId" IS NULL
        AND "confirmationSignatureVersionId" IS NULL
        AND "confirmationSignatureFileId" IS NULL
        AND "confirmationSignatureSha256" IS NULL
        AND "voidedAt" IS NULL
        AND "voidedByUserId" IS NULL
        AND "voidReason" IS NULL)
      OR
      ("status" = 'confirmed'
        AND "confirmedByUserId" IS NOT NULL
        AND "confirmedAt" IS NOT NULL
        AND "confirmationActionId" IS NOT NULL
        AND "confirmationSignatureVersionId" IS NOT NULL
        AND "confirmationSignatureFileId" IS NOT NULL
        AND length("confirmationSignatureSha256") = 64
        AND "voidedAt" IS NULL
        AND "voidedByUserId" IS NULL
        AND "voidReason" IS NULL)
      OR
      ("status" = 'voided'
        AND "confirmedByUserId" IS NULL
        AND "confirmedAt" IS NULL
        AND "confirmationActionId" IS NULL
        AND "confirmationSignatureVersionId" IS NULL
        AND "confirmationSignatureFileId" IS NULL
        AND "confirmationSignatureSha256" IS NULL
        AND "selfConfirmed" = false
        AND "selfConfirmReason" IS NULL
        AND "voidedAt" IS NOT NULL
        AND "voidedByUserId" IS NOT NULL
        AND btrim("voidedByUserId") <> ''
        AND "voidReason" IS NOT NULL
        AND btrim("voidReason") <> '')
    )
  );

CREATE OR REPLACE FUNCTION public."guard_project_affiliate_contract_fact_update"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'affiliate contract facts cannot be deleted';
  END IF;
  IF OLD."status" = 'confirmed' THEN
    RAISE EXCEPTION 'confirmed affiliate contract facts are append-only';
  END IF;
  IF OLD."status" = 'voided' THEN
    RAISE EXCEPTION 'voided affiliate contract facts are terminal and immutable';
  END IF;
  IF OLD."status" <> 'pending_confirm' THEN
    RAISE EXCEPTION 'unexpected affiliate contract fact status transition';
  END IF;
  IF ROW(
    NEW."id", NEW."ledgerId", NEW."projectId", NEW."entryKind", NEW."adjustsFactId",
    NEW."effectDirection", NEW."contractType", NEW."externalContractReference",
    NEW."counterpartyName", NEW."counterpartyVersionId", NEW."signedAt", NEW."amountNature",
    NEW."amountCents", NEW."advanceAllowed", NEW."advanceLimitCents", NEW."advanceTermsSummary",
    NEW."affiliateAssignmentId", NEW."affiliateBusinessPartyVersionId",
    NEW."affiliateNameSnapshot", NEW."basisType", NEW."description",
    NEW."evidenceFileId", NEW."documentVersion", NEW."fileContentSha256Snapshot",
    NEW."idempotencyKey", NEW."requestFingerprint", NEW."recordedByUserId",
    NEW."recordedByRoleKey", NEW."sourceMode", NEW."approvalApplicationId", NEW."createdAt"
  ) IS DISTINCT FROM ROW(
    OLD."id", OLD."ledgerId", OLD."projectId", OLD."entryKind", OLD."adjustsFactId",
    OLD."effectDirection", OLD."contractType", OLD."externalContractReference",
    OLD."counterpartyName", OLD."counterpartyVersionId", OLD."signedAt", OLD."amountNature",
    OLD."amountCents", OLD."advanceAllowed", OLD."advanceLimitCents", OLD."advanceTermsSummary",
    OLD."affiliateAssignmentId", OLD."affiliateBusinessPartyVersionId",
    OLD."affiliateNameSnapshot", OLD."basisType", OLD."description",
    OLD."evidenceFileId", OLD."documentVersion", OLD."fileContentSha256Snapshot",
    OLD."idempotencyKey", OLD."requestFingerprint", OLD."recordedByUserId",
    OLD."recordedByRoleKey", OLD."sourceMode", OLD."approvalApplicationId", OLD."createdAt"
  ) THEN
    RAISE EXCEPTION 'affiliate contract business fields are immutable';
  END IF;
  IF NEW."status" = 'confirmed' THEN
    IF NEW."voidedAt" IS NOT NULL
       OR NEW."voidedByUserId" IS NOT NULL
       OR NEW."voidReason" IS NOT NULL THEN
      RAISE EXCEPTION 'confirmed affiliate contract facts cannot carry void metadata';
    END IF;
  ELSIF NEW."status" = 'voided' THEN
    IF NEW."voidedAt" IS NULL
       OR NEW."voidedByUserId" IS NULL
       OR btrim(NEW."voidedByUserId") = ''
       OR btrim(COALESCE(NEW."voidReason", '')) = ''
       OR NEW."confirmedAt" IS NOT NULL
       OR NEW."confirmedByUserId" IS NOT NULL
       OR NEW."confirmationActionId" IS NOT NULL
       OR NEW."confirmationSignatureVersionId" IS NOT NULL
       OR NEW."confirmationSignatureFileId" IS NOT NULL
       OR NEW."confirmationSignatureSha256" IS NOT NULL
       OR NEW."selfConfirmed" IS DISTINCT FROM FALSE
       OR NEW."selfConfirmReason" IS NOT NULL THEN
      RAISE EXCEPTION 'invalid void transition for pending affiliate contract fact';
    END IF;
  ELSE
    RAISE EXCEPTION 'pending affiliate contract facts may only transition to confirmed or voided';
  END IF;
  RETURN NEW;
END;
$$;

DROP INDEX IF EXISTS public."ProjectAffiliateContractFact_externalReference_original_key";
CREATE UNIQUE INDEX "ProjectAffiliateContractFact_externalReference_original_key"
  ON public."ProjectAffiliateContractFact"("projectId", "externalContractReference")
  WHERE "entryKind" = 'original' AND "status" <> 'voided';

DROP INDEX IF EXISTS public."ProjectAffiliateContractFact_single_reversal_idx";
CREATE UNIQUE INDEX "ProjectAffiliateContractFact_single_reversal_idx"
  ON public."ProjectAffiliateContractFact"("adjustsFactId")
  WHERE "entryKind" = 'reversal' AND "status" <> 'voided';

CREATE INDEX "ProjectAffiliateContractFact_projectId_status_voidedAt_idx"
  ON public."ProjectAffiliateContractFact"("projectId", "status", "voidedAt");

COMMIT;
