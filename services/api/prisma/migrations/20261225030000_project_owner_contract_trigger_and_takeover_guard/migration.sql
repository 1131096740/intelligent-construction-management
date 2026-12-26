-- Migration #424: Fix ProjectOwnerContract trigger status check & add Project takeover completed date guard (Issue #919 Part 3, Option A)
--
-- Scope:
--   1. Update public."activateProjectOperatingLedger"() so both ProjectOwnerContract queries
--      match formal effective non-voided contracts (status = 'effective' AND "voidedAt" IS NULL)
--      instead of the nonexistent status 'confirmed'.
--   2. Preserve pg_proc metadata (to_jsonb(p) - 'prosrc') and exact 2 triggers on public."Project"
--      (zero sealed-trigger-count drift).
--   3. Add Project_takeover_completed_date_check CHECK constraint on public."Project" idempotently:
--      "takeoverStatus" <> 'takeover_completed' OR "takeoverCompletedDate" IS NOT NULL.
--   4. Conditionally advance the 3-function sealed upward closure verifier chain when an active
--      protocolVersion = 2 closure row is installed, admitting ONLY the exact successor SHA-256
--      of public."activateProjectOperatingLedger"().
--
-- Safety guarantees:
--   - Single atomic transaction, zero destructive DDL, double-apply idempotent.
--   - All identifiers <= 63 ASCII bytes.

BEGIN;

SET LOCAL search_path TO pg_catalog, public, pg_temp;

-- ============================================================================
-- 1. Fix ProjectOwnerContract status predicate in activateProjectOperatingLedger()
-- ============================================================================
CREATE OR REPLACE FUNCTION public."activateProjectOperatingLedger"()
RETURNS TRIGGER AS $$
DECLARE
  first_formal_fact_at TIMESTAMP(3);
  current_assignment_id TEXT;
  current_assignment_version_id TEXT;
  assignment_effective_from DATE;
  company_fact RECORD;
BEGIN
  IF OLD."operatingLedgerEffectiveDate" IS NOT NULL
     AND NEW."operatingLedgerEffectiveDate" IS NULL
     AND OLD."constructionEnterpriseLockedAt" IS NOT NULL THEN
    RAISE EXCEPTION '项目已有正式经营事实，经营账生效日不能清空'
      USING ERRCODE = '23514';
  END IF;
  IF NEW."operatingLedgerEffectiveDate" IS NOT NULL
     AND NEW."operatingLedgerEffectiveDate" IS DISTINCT FROM OLD."operatingLedgerEffectiveDate" THEN
    SELECT "id", "businessPartyVersionId", "effectiveFrom"
      INTO current_assignment_id, current_assignment_version_id, assignment_effective_from
      FROM "ProjectAffiliateAssignment"
      WHERE "projectId" = OLD."id" AND "endedAt" IS NULL
      FOR KEY SHARE;
    IF assignment_effective_from IS NULL THEN
      RAISE EXCEPTION '启用经营账前必须先设置唯一施工企业'
        USING ERRCODE = '23514';
    END IF;
    IF assignment_effective_from > NEW."operatingLedgerEffectiveDate" THEN
      RAISE EXCEPTION '施工企业生效日不得晚于经营账生效日'
        USING ERRCODE = '23514';
    END IF;
    PERFORM participant."id"
      FROM "ProjectParticipatingCompany" participant
      WHERE participant."projectId" = OLD."id"
      ORDER BY participant."id" FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION '启用经营账前必须至少设置一家我方参与公司'
        USING ERRCODE = '23514';
    END IF;
    IF NOT "hasProjectParticipatingCompanyCoverage"(
      OLD."id",
      NULL,
      NULL,
      NULL,
      NEW."operatingLedgerEffectiveDate"
    ) THEN
      RAISE EXCEPTION '启用经营账前必须保证自生效日起参与公司连续覆盖'
        USING ERRCODE = '23514';
    END IF;
    SELECT MIN(fact."occurredAt") INTO first_formal_fact_at FROM (
      SELECT COALESCE(version."effectiveAt", version."createdAt") AS "occurredAt"
        FROM "ContractVersion" version INNER JOIN "Contract" contract ON contract."id" = version."contractId"
        WHERE contract."projectId" = OLD."id" AND version."status" = 'effective'
      UNION ALL SELECT settlement."createdAt" FROM "Settlement" settlement WHERE settlement."projectId" = OLD."id" AND settlement."status" = 'effective'
      UNION ALL SELECT fact."occurredAt" FROM "ProjectUpstreamFundFact" fact WHERE fact."projectId" = OLD."id" AND fact."status" = 'confirmed'
      UNION ALL SELECT fact."signedAt" FROM "ProjectAffiliateContractFact" fact WHERE fact."projectId" = OLD."id" AND fact."status" = 'confirmed'
      UNION ALL SELECT fact."settledAt" FROM "ProjectAffiliateSettlementFact" fact WHERE fact."projectId" = OLD."id" AND fact."status" = 'confirmed'
      UNION ALL SELECT fact."paidAt" FROM "ProjectAffiliatePaymentFact" fact WHERE fact."projectId" = OLD."id" AND fact."status" = 'confirmed'
      UNION ALL SELECT fact."signedAt" FROM "ProjectAffiliateCompanyContract" fact WHERE fact."projectId" = OLD."id" AND fact."status" = 'confirmed'
      UNION ALL SELECT fact."settledAt" FROM "ProjectUpstreamSettlement" fact WHERE fact."projectId" = OLD."id" AND fact."status" = 'confirmed'
      UNION ALL SELECT fact."signedAt" FROM "ProjectOwnerContract" fact WHERE fact."projectId" = OLD."id" AND fact."status" = 'effective' AND fact."voidedAt" IS NULL
      UNION ALL SELECT payment."paidAt" FROM "ProjectProxyPayment" payment WHERE payment."projectId" = OLD."id" AND payment."voidedAt" IS NULL
      UNION ALL SELECT receipt."receivedAt" FROM "ProjectReceipt" receipt WHERE receipt."projectId" = OLD."id" AND receipt."voidedAt" IS NULL
      UNION ALL SELECT execution."paidAt" FROM "ProjectExpenseExecution" execution WHERE execution."projectId" = OLD."id"
      UNION ALL SELECT execution."paidAt" FROM "PaymentExecutionAllocation" allocation INNER JOIN "PaymentExecution" execution ON execution."id" = allocation."paymentExecutionId" WHERE allocation."projectId" = OLD."id"
      UNION ALL SELECT COALESCE(claim."approvedAt", claim."createdAt") FROM "ExpenseClaim" claim WHERE claim."projectId" = OLD."id" AND claim."voidedAt" IS NULL AND claim."status" IN ('approved_pending_payment','partially_paid','paid','approved_pending_disbursement','partially_disbursed','disbursed','offset_completed')
      UNION ALL SELECT COALESCE(payment."approvedAt", payment."createdAt") FROM "SpotProcurementPayment" payment WHERE payment."projectId" = OLD."id" AND payment."invalidatedAt" IS NULL AND payment."status" IN ('approved_pending_payment','partially_paid','paid')
    ) fact;
    IF first_formal_fact_at IS NOT NULL THEN
      IF assignment_effective_from > first_formal_fact_at::DATE THEN
        RAISE EXCEPTION '施工企业生效日不得晚于项目已有正式经营事实日期'
          USING ERRCODE = '23514';
      END IF;
      NEW."constructionEnterpriseLockedAt" := COALESCE(
        NEW."constructionEnterpriseLockedAt",
        first_formal_fact_at
      );
    END IF;

    IF EXISTS (
      SELECT 1 FROM (
        SELECT version."affiliateAssignmentId", version."affiliateBusinessPartyVersionId"
          FROM "ContractVersion" version INNER JOIN "Contract" contract ON contract."id" = version."contractId"
          WHERE contract."projectId" = OLD."id" AND version."status" = 'effective'
        UNION ALL SELECT fact."affiliateAssignmentId", fact."affiliateBusinessPartyVersionId"
          FROM "ProjectUpstreamFundFact" fact WHERE fact."projectId" = OLD."id" AND fact."status" = 'confirmed'
        UNION ALL SELECT fact."affiliateAssignmentId", fact."affiliateBusinessPartyVersionId"
          FROM "ProjectAffiliateContractFact" fact WHERE fact."projectId" = OLD."id" AND fact."status" = 'confirmed'
        UNION ALL SELECT fact."affiliateAssignmentId", fact."affiliateBusinessPartyVersionId"
          FROM "ProjectAffiliateSettlementFact" fact WHERE fact."projectId" = OLD."id" AND fact."status" = 'confirmed'
        UNION ALL SELECT fact."affiliateAssignmentId", fact."affiliateBusinessPartyVersionId"
          FROM "ProjectAffiliatePaymentFact" fact WHERE fact."projectId" = OLD."id" AND fact."status" = 'confirmed'
        UNION ALL SELECT fact."affiliateAssignmentId", fact."affiliateBusinessPartyVersionId"
          FROM "ProjectAffiliateCompanyContract" fact WHERE fact."projectId" = OLD."id" AND fact."status" = 'confirmed'
        UNION ALL SELECT payment."affiliateAssignmentId", payment."affiliateBusinessPartyVersionId"
          FROM "ProjectProxyPayment" payment WHERE payment."projectId" = OLD."id" AND payment."voidedAt" IS NULL
        UNION ALL SELECT receipt."affiliateAssignmentId", receipt."affiliateBusinessPartyVersionId"
          FROM "ProjectReceipt" receipt WHERE receipt."projectId" = OLD."id" AND receipt."voidedAt" IS NULL
        UNION ALL SELECT fact."affiliateAssignmentId", fact."affiliateBusinessPartyVersionId"
          FROM "ProjectUpstreamSettlement" fact WHERE fact."projectId" = OLD."id" AND fact."status" = 'confirmed'
        UNION ALL SELECT fact."affiliateAssignmentId", fact."affiliateBusinessPartyVersionId"
          FROM "ProjectOwnerContract" fact WHERE fact."projectId" = OLD."id" AND fact."status" = 'effective' AND fact."voidedAt" IS NULL
      ) reference
      WHERE (
        reference."affiliateAssignmentId" IS NOT NULL
        AND reference."affiliateAssignmentId" <> current_assignment_id
      ) OR (
        reference."affiliateBusinessPartyVersionId" IS NOT NULL
        AND reference."affiliateBusinessPartyVersionId" <> current_assignment_version_id
      )
    ) THEN
      RAISE EXCEPTION '项目已有正式经营事实引用的施工企业与当前映射不一致，请先人工修复'
        USING ERRCODE = '23514';
    END IF;

    PERFORM participant."id"
    FROM "ProjectParticipatingCompany" participant
    INNER JOIN (
      SELECT contract."companyEntityId" AS "companyEntityId", COALESCE(version."effectiveAt", version."createdAt") AS "occurredAt"
        FROM "ContractVersion" version INNER JOIN "Contract" contract ON contract."id" = version."contractId"
        WHERE contract."projectId" = OLD."id" AND version."status" = 'effective'
      UNION ALL SELECT version."companyEntityIdSnapshot", COALESCE(version."effectiveAt", version."createdAt")
        FROM "ContractVersion" version INNER JOIN "Contract" contract ON contract."id" = version."contractId"
        WHERE contract."projectId" = OLD."id" AND version."status" = 'effective'
      UNION ALL SELECT fact."companyEntityId", fact."signedAt" FROM "ProjectAffiliateCompanyContract" fact
        WHERE fact."projectId" = OLD."id" AND fact."status" = 'confirmed'
      UNION ALL SELECT claim."companyEntityId", COALESCE(claim."approvedAt", claim."createdAt") FROM "ExpenseClaim" claim
        WHERE claim."projectId" = OLD."id" AND claim."voidedAt" IS NULL AND claim."status" IN ('approved_pending_payment','partially_paid','paid','approved_pending_disbursement','partially_disbursed','disbursed','offset_completed')
      UNION ALL SELECT claim."paymentSubjectCompanyEntityId", COALESCE(claim."approvedAt", claim."createdAt") FROM "ExpenseClaim" claim
        WHERE claim."projectId" = OLD."id" AND claim."voidedAt" IS NULL AND claim."status" IN ('approved_pending_payment','partially_paid','paid','approved_pending_disbursement','partially_disbursed','disbursed','offset_completed')
      UNION ALL SELECT execution."companyEntityIdSnapshot", execution."paidAt" FROM "PaymentExecutionAllocation" allocation
        INNER JOIN "PaymentExecution" execution ON execution."id" = allocation."paymentExecutionId"
        WHERE allocation."projectId" = OLD."id"
      UNION ALL SELECT payment."payerCompanyEntityId", COALESCE(payment."approvedAt", payment."createdAt") FROM "SpotProcurementPayment" payment
        WHERE payment."projectId" = OLD."id" AND payment."invalidatedAt" IS NULL AND payment."status" IN ('approved_pending_payment','partially_paid','paid')
    ) company
      ON company."companyEntityId" IS NOT NULL
     AND participant."companyEntityId" = company."companyEntityId"
     AND participant."effectiveFrom" <= company."occurredAt"::DATE
     AND (
       participant."endedAt" IS NULL
       OR participant."endedAt" > company."occurredAt"::DATE
     )
    WHERE participant."projectId" = OLD."id"
    ORDER BY participant."id" FOR SHARE OF participant;

    FOR company_fact IN
      SELECT company."companyEntityId", company."occurredAt" FROM (
        SELECT contract."companyEntityId" AS "companyEntityId", COALESCE(version."effectiveAt", version."createdAt") AS "occurredAt"
          FROM "ContractVersion" version INNER JOIN "Contract" contract ON contract."id" = version."contractId"
          WHERE contract."projectId" = OLD."id" AND version."status" = 'effective'
        UNION ALL SELECT version."companyEntityIdSnapshot", COALESCE(version."effectiveAt", version."createdAt")
          FROM "ContractVersion" version INNER JOIN "Contract" contract ON contract."id" = version."contractId"
          WHERE contract."projectId" = OLD."id" AND version."status" = 'effective'
        UNION ALL SELECT fact."companyEntityId", fact."signedAt" FROM "ProjectAffiliateCompanyContract" fact
          WHERE fact."projectId" = OLD."id" AND fact."status" = 'confirmed'
        UNION ALL SELECT claim."companyEntityId", COALESCE(claim."approvedAt", claim."createdAt") FROM "ExpenseClaim" claim
          WHERE claim."projectId" = OLD."id" AND claim."voidedAt" IS NULL AND claim."status" IN ('approved_pending_payment','partially_paid','paid','approved_pending_disbursement','partially_disbursed','disbursed','offset_completed')
        UNION ALL SELECT claim."paymentSubjectCompanyEntityId", COALESCE(claim."approvedAt", claim."createdAt") FROM "ExpenseClaim" claim
          WHERE claim."projectId" = OLD."id" AND claim."voidedAt" IS NULL AND claim."status" IN ('approved_pending_payment','partially_paid','paid','approved_pending_disbursement','partially_disbursed','disbursed','offset_completed')
        UNION ALL SELECT execution."companyEntityIdSnapshot", execution."paidAt" FROM "PaymentExecutionAllocation" allocation
          INNER JOIN "PaymentExecution" execution ON execution."id" = allocation."paymentExecutionId"
          WHERE allocation."projectId" = OLD."id"
        UNION ALL SELECT payment."payerCompanyEntityId", COALESCE(payment."approvedAt", payment."createdAt") FROM "SpotProcurementPayment" payment
          WHERE payment."projectId" = OLD."id" AND payment."invalidatedAt" IS NULL AND payment."status" IN ('approved_pending_payment','partially_paid','paid')
      ) company
      WHERE company."companyEntityId" IS NOT NULL
    LOOP
      IF NOT EXISTS (
        SELECT 1 FROM "ProjectParticipatingCompany" participant
        WHERE participant."projectId" = OLD."id"
          AND participant."companyEntityId" = company_fact."companyEntityId"
          AND participant."effectiveFrom" <= company_fact."occurredAt"::DATE
          AND (
            participant."endedAt" IS NULL
            OR participant."endedAt" > company_fact."occurredAt"::DATE
          )
      ) THEN
        RAISE EXCEPTION '项目已有正式经营事实引用的公司未覆盖对应参与期间'
          USING ERRCODE = '23514';
      END IF;
    END LOOP;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ============================================================================
-- 2. Enforce Project.takeoverCompletedDate presence when takeoverStatus = takeover_completed
-- ============================================================================
ALTER TABLE public."Project"
  DROP CONSTRAINT IF EXISTS "Project_takeover_completed_date_check",
  ADD CONSTRAINT "Project_takeover_completed_date_check" CHECK (
    "takeoverStatus" <> 'takeover_completed' OR "takeoverCompletedDate" IS NOT NULL
  );

-- ============================================================================
-- 3. Conditional sealed upward closure pin advance for Project_activate_operating_ledger
-- ============================================================================
DO $closure_patch$
DECLARE
  item RECORD; body TEXT; definition TEXT; patched TEXT; target REGPROCEDURE; has_closure BOOLEAN := FALSE; body_sha TEXT;
BEGIN
  FOR item IN SELECT * FROM (VALUES
    (
      'public.jg_require_contract_direct_upward_source_v2()',
      '32b67722186f326a80073f5680e1678faa9190151fd7912b62d34426da491234',
      '61561ef151ea3448032dd8a5fee3d20fd82d95593388794314fdaf28266ea32d',
      $pin$AND (encode(public.digest(convert_to(p.prosrc,'UTF8'),'sha256'),'hex')=item->>'routineBodySha256'$pin$,
      $replacement$AND (encode(public.digest(convert_to(p.prosrc,'UTF8'),'sha256'),'hex')=item->>'routineBodySha256'
          OR (t.tgrelid='public."Project"'::regclass AND t.tgname='Project_activate_operating_ledger'
            AND p.oid=to_regprocedure('public."activateProjectOperatingLedger"()')
            AND p.proowner=binding."anchorOwnerOid" AND p.pronamespace=binding."namespaceOid"
            AND item->>'routineBodySha256'='4998c32d38a9cd65d0ef6424b3aebb4239dbffd6651df6590be30b81f23c0129'
            AND encode(public.digest(convert_to(p.prosrc,'UTF8'),'sha256'),'hex')='d68cc71c455611ad330ac6de2429ac819f0f14a09b5422d20eb8fba64eda799b')$replacement$
    ),
    (
      'public.jg_upward_archive_catalog_projection_v2()',
      'a54e913fcd57bb5ba01fd882ad0c3c38025d68b64aae35d253459d0f43c8c0bc',
      'a709c84e2ed33649ee4e402b570db5b7f00b90042da9f4323076f950945aa67f',
      '32b67722186f326a80073f5680e1678faa9190151fd7912b62d34426da491234',
      '61561ef151ea3448032dd8a5fee3d20fd82d95593388794314fdaf28266ea32d'
    ),
    (
      'public.jg_upward_direct_archive_admission_v1()',
      '8278954328901b7736a883cd97dec5dc2337b0b49efe672257de481062bf817f',
      '0fc58c4484a71cc64fac35583a9ee8f6ac28db1f709c401522a81a2980aa1685',
      'a54e913fcd57bb5ba01fd882ad0c3c38025d68b64aae35d253459d0f43c8c0bc',
      'a709c84e2ed33649ee4e402b570db5b7f00b90042da9f4323076f950945aa67f'
    )
  ) AS pins(signature, prior_sha, successor_sha, needle, replacement) LOOP
    target := pg_catalog.to_regprocedure(item.signature);
    SELECT p.prosrc INTO body FROM pg_catalog.pg_proc p WHERE p.oid=target;
    -- The closure is active only after the staged historical role installation.
    IF item.signature = 'public.jg_require_contract_direct_upward_source_v2()' THEN
      IF body IS NULL OR pg_catalog.to_regclass('public.jg_contract_direct_upward_closure_v2') IS NULL THEN
        EXIT;
      END IF;
      EXECUTE 'SELECT EXISTS (SELECT 1 FROM public.jg_contract_direct_upward_closure_v2 WHERE "protocolVersion"=2)' INTO has_closure;
      IF NOT has_closure THEN
        EXIT;
      END IF;
    END IF;
    body_sha := encode(public.digest(convert_to(body,'UTF8'),'sha256'),'hex');
    IF body_sha = item.successor_sha THEN
      CONTINUE;
    END IF;
    definition := pg_catalog.pg_get_functiondef(target);
    patched := replace(body, item.needle, item.replacement);
    IF body_sha IS DISTINCT FROM item.prior_sha
      OR encode(public.digest(convert_to(patched,'UTF8'),'sha256'),'hex') IS DISTINCT FROM item.successor_sha
      OR cardinality(string_to_array(definition, body)) <> 2 THEN
      RAISE EXCEPTION '归档来源资格已变化' USING ERRCODE='55000';
    END IF;
    EXECUTE replace(definition, body, patched);
  END LOOP;
END;
$closure_patch$;

COMMIT;
