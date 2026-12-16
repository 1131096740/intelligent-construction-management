-- Support 1-step password-confirmed owner settlements and owner actual payments,
-- including historical periods before project.operatingLedgerEffectiveDate.
--
-- Changes:
--   1. Add nullable "periodLabel" and "remark" to "ProjectOwnerSettlementEntry"
--      (append-only triggers remain untouched).
--   2. Update public."requireProjectOwnerSettlementSource"() on "OperatingFact" so
--      owner settlements may carry any real date <= today (including dates before
--      project."operatingLedgerEffectiveDate") while still requiring the project's
--      operating ledger to be enabled and enforcing all amount/subject/voucher/
--      non-negative-cumulative invariants.
--   3. Add nullable "periodLabel" to "ProjectUpstreamFundFact", preserve its
--      immutability in public."guard_project_upstream_fund_fact_update"(), and
--      allow written confirmed "owner_payment_to_affiliate" rows to omit the
--      optional handwritten signature snapshot (all 3 signature columns either
--      present together or NULL together) while keeping strict signature checks
--      for all other upstream fund fact types.
--
-- Leaves all 8 SHA-256-pinned tables and jg_file_business_binding_columns() untouched.

BEGIN;

ALTER TABLE public."ProjectOwnerSettlementEntry"
  ADD COLUMN "periodLabel" TEXT,
  ADD COLUMN "remark" TEXT;

CREATE OR REPLACE FUNCTION public."requireProjectOwnerSettlementSource"()
RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  source public."ProjectOwnerSettlementEntry"%ROWTYPE;
  enterprise_id text;
  cumulative numeric;
BEGIN
  IF NEW."sourceType" <> 'project_owner_settlement_entry' THEN
    RETURN NEW;
  END IF;
  -- Serialize against project lock before reading history and appending
  -- the signed entry. Historical dates before operatingLedgerEffectiveDate
  -- are now allowed once the project operating ledger is enabled.
  PERFORM 1 FROM public."Project" p WHERE p.id = NEW."projectId"
    AND p."isActive" AND p."operatingLedgerEffectiveDate" IS NOT NULL
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '项目经营账尚未启用，不能登记业主结算' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO source FROM public."ProjectOwnerSettlementEntry"
  WHERE id = NEW."sourceBusinessId" AND "projectId" = NEW."projectId";
  IF NOT FOUND OR NEW."numericProtocolVersion" IS DISTINCT FROM 2
    OR NEW."sourceVersion" IS DISTINCT FROM 1
    OR NEW."occurredAt" IS DISTINCT FROM source."settledAt"
    OR NEW."confirmedAt" IS DISTINCT FROM source."recordedAt"
    OR NEW."confirmedByUserId" IS DISTINCT FROM source."recordedByUserId"
    OR NEW."affiliateAssignmentId" IS DISTINCT FROM source."affiliateAssignmentId"
    OR NEW."affiliateBusinessPartyVersionId" IS DISTINCT FROM source."affiliateBusinessPartyVersionId"
    OR NEW."creditorSubjectId" IS DISTINCT FROM source."affiliateBusinessPartyVersionId"
    OR NEW."debtorSubjectId" IS DISTINCT FROM source."ownerSubjectId"
    OR source."ownerSubjectId" IS DISTINCT FROM ('owner:' || btrim(source."ownerName"))
    OR NEW."amountYuan" IS DISTINCT FROM abs(source."amountYuan")
    OR NEW.direction IS DISTINCT FROM (CASE WHEN source."amountYuan" < 0 THEN 'outflow' ELSE 'inflow' END)
    OR NEW."basisSnapshot" ->> 'voucherFileId' IS DISTINCT FROM source."voucherFileId"
    OR NEW."basisSnapshot" ->> 'voucherSha256' IS DISTINCT FROM source."voucherSha256" THEN
    RAISE EXCEPTION '业主结算金额、主体或凭证与登记来源不一致' USING ERRCODE = '23514';
  END IF;

  IF source."amountYuan" < 0 THEN
    SELECT a."businessPartyId" INTO STRICT enterprise_id FROM public."ProjectAffiliateAssignment" a
    WHERE a.id = source."affiliateAssignmentId" AND a."projectId" = source."projectId";
    SELECT COALESCE(SUM(
      CASE i.direction WHEN 'decrease' THEN -1 ELSE 1 END *
      CASE i."numericProtocolVersion" WHEN 1 THEN i."amountCents"::numeric / 100
        WHEN 2 THEN i."amountYuan" END
    ), 0) INTO cumulative
    FROM public."OperatingFact" f
    JOIN public."OperatingImpactEntry" i ON i."factId" = f.id AND i."projectId" = f."projectId"
    JOIN public."ProjectAffiliateAssignment" a ON a.id = f."affiliateAssignmentId" AND a."projectId" = f."projectId"
    WHERE f."projectId" = source."projectId" AND f.status = 'confirmed' AND f."evidenceLevel" IN ('A', 'B')
      AND f."factKind" = 'owner_settlement' AND f."debtorSubjectKind" = 'owner' AND f."debtorSubjectId" = source."ownerSubjectId"
      AND a."businessPartyId" = enterprise_id AND i."impactKind" = 'confirmed_income'
      AND i.direction IN ('increase', 'decrease');
    IF cumulative + source."amountYuan" < 0 THEN
      RAISE EXCEPTION '业主累计结算不能低于零' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public."requireProjectOwnerSettlementSource"() FROM PUBLIC;

ALTER TABLE public."ProjectUpstreamFundFact"
  ADD COLUMN "periodLabel" TEXT;

ALTER TABLE public."ProjectUpstreamFundFact"
  DROP CONSTRAINT IF EXISTS "ProjectUpstreamFundFact_business_check",
  ADD CONSTRAINT "ProjectUpstreamFundFact_business_check" CHECK (
    "amountCents" > 0
    AND "factType" IN (
      'owner_payment_to_affiliate',
      'affiliate_remittance_to_company',
      'affiliate_deduction',
      'unreconciled_receipt_difference'
    )
    AND "entryKind" IN ('original', 'correction', 'reversal', 'reclassification')
    AND "effectDirection" IN ('increase', 'decrease')
    AND "basisType" IN ('written', 'oral')
    AND "status" IN ('pending_confirm', 'confirmed', 'pending_reconciliation')
    AND "documentVersion" >= 1
    AND length("requestFingerprint") = 64
    AND (
      ("entryKind" = 'original' AND "adjustsFactId" IS NULL)
      OR
      ("entryKind" <> 'original' AND "adjustsFactId" IS NOT NULL)
    )
    AND (
      ("factType" = 'affiliate_deduction' AND "deductionCategory" IN (
        'management_fee',
        'tax',
        'deposit',
        'insurance',
        'other'
      ))
      OR
      ("factType" <> 'affiliate_deduction' AND "deductionCategory" IS NULL)
    )
    AND (
      ("basisType" = 'written'
        AND (
          ("evidenceFileId" IS NOT NULL
            AND "fileContentSha256Snapshot" IS NOT NULL
            AND length("fileContentSha256Snapshot") = 64)
          OR
          ("factType" = 'affiliate_remittance_to_company'
            AND "evidenceFileId" IS NULL
            AND "fileContentSha256Snapshot" IS NULL)
        ))
      OR
      ("basisType" = 'oral'
        AND (
          ("evidenceFileId" IS NULL AND "fileContentSha256Snapshot" IS NULL)
          OR
          ("evidenceFileId" IS NOT NULL
            AND "fileContentSha256Snapshot" IS NOT NULL
            AND length("fileContentSha256Snapshot") = 64)
        ))
    )
    AND (
      ("factType" = 'unreconciled_receipt_difference'
        AND "status" = 'pending_reconciliation'
        AND "confirmedByUserId" IS NULL
        AND "confirmedAt" IS NULL
        AND "confirmationActionId" IS NULL
        AND "confirmationSignatureVersionId" IS NULL
        AND "confirmationSignatureFileId" IS NULL
        AND "confirmationSignatureSha256" IS NULL)
      OR
      ("factType" <> 'unreconciled_receipt_difference'
        AND (
          ("status" = 'pending_confirm'
            AND "confirmedByUserId" IS NULL
            AND "confirmedAt" IS NULL
            AND "confirmationActionId" IS NULL
            AND "confirmationSignatureVersionId" IS NULL
            AND "confirmationSignatureFileId" IS NULL
            AND "confirmationSignatureSha256" IS NULL)
          OR
          ("status" = 'confirmed'
            AND "confirmedByUserId" IS NOT NULL
            AND "confirmedAt" IS NOT NULL
            AND "confirmationActionId" IS NOT NULL
            AND (
              (
                "confirmationSignatureVersionId" IS NOT NULL
                AND "confirmationSignatureFileId" IS NOT NULL
                AND length("confirmationSignatureSha256") = 64
              )
              OR (
                "factType" = 'owner_payment_to_affiliate'
                AND "basisType" = 'written'
                AND "confirmationSignatureVersionId" IS NULL
                AND "confirmationSignatureFileId" IS NULL
                AND "confirmationSignatureSha256" IS NULL
              )
            ))
        ))
    )
  );

CREATE OR REPLACE FUNCTION public."guard_project_upstream_fund_fact_update"()
RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'upstream fund facts cannot be deleted';
  END IF;

  IF OLD."status" IN ('confirmed', 'pending_reconciliation') THEN
    RAISE EXCEPTION 'confirmed upstream fund facts are append-only';
  END IF;

  IF ROW(
    NEW."projectId", NEW."factType", NEW."entryKind", NEW."adjustsFactId",
    NEW."effectDirection", NEW."occurredAt", NEW."amountCents",
    NEW."counterpartyName", NEW."basisType", NEW."deductionCategory",
    NEW."upstreamSettlementId", NEW."affiliateAssignmentId",
    NEW."affiliateBusinessPartyVersionId", NEW."affiliateNameSnapshot",
    NEW."periodLabel", NEW."description", NEW."evidenceFileId", NEW."evidenceReference", NEW."documentVersion",
    NEW."fileContentSha256Snapshot", NEW."idempotencyKey",
    NEW."requestFingerprint",
    NEW."recordedByUserId", NEW."recordedByRoleKey"
  ) IS DISTINCT FROM ROW(
    OLD."projectId", OLD."factType", OLD."entryKind", OLD."adjustsFactId",
    OLD."effectDirection", OLD."occurredAt", OLD."amountCents",
    OLD."counterpartyName", OLD."basisType", OLD."deductionCategory",
    OLD."upstreamSettlementId", OLD."affiliateAssignmentId",
    OLD."affiliateBusinessPartyVersionId", OLD."affiliateNameSnapshot",
    OLD."periodLabel", OLD."description", OLD."evidenceFileId", OLD."evidenceReference", OLD."documentVersion",
    OLD."fileContentSha256Snapshot", OLD."idempotencyKey",
    OLD."requestFingerprint",
    OLD."recordedByUserId", OLD."recordedByRoleKey"
  ) THEN
    RAISE EXCEPTION 'upstream fund business facts are immutable';
  END IF;

  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public."guard_project_upstream_fund_fact_update"() FROM PUBLIC;

COMMIT;
