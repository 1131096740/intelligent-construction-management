-- Phase 2: Public Cash Unified Pool & Same-Account Cross-Project Auto-Allocation
--
-- Scope:
-- 1. Upgrade `public.jg_registered_operational_payment_conservation()`:
--    - Public cash (`actualPayerCompanyId IS NULL`) and same-company corporate payments
--      (`actualPayerCompanyId IS NOT NULL AND (originalDebtorCompanyId IS NULL OR actualPayerCompanyId = originalDebtorCompanyId)`)
--      may deduct from any source batch belonging to `prior.id` (`project`, `pending`, `company_daily`)
--      so intra-account cross-project liquidity is settled via the internal-bank ledger without
--      blocking payments on physical batch tags.
--    - Cross-company proxy payments (`originalDebtorCompanyId IS NOT NULL AND actualPayerCompanyId IS NOT NULL
--      AND originalDebtorCompanyId <> actualPayerCompanyId`) strictly preserve the original corporate
--      compliance redline (same-project batch or continuously verified company-owned non-project batch).
--    - All conservation, actor/custodian, openingTreatment, and per-batch subtraction invariants remain unchanged.
-- 2. Upgrade `public."jg_offline_backfill_payment_check"()`:
--    - Allow any source batch belonging to `prior.id` (`project`, `pending`, `company_daily`) while
--      preserving exact balance conservation and per-batch subtraction invariants.
-- 3. Conditionally upgrade `public."jg_registered_payment_allocation_insert"()` when installed
--    (task16 / production PG16):
--    - Allow `company_daily` and other-project batches within the same account for public_cash and
--      same-company contract payments while keeping the strict redline for cross-company proxy payments.

-- =============================================================================
-- 1. Operational payment conservation trigger
-- =============================================================================
CREATE OR REPLACE FUNCTION public.jg_registered_operational_payment_conservation()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  fact public."RegisteredOperationalPayment";
  prior public."FundAccountBalanceRegistration";
  snapshot public."FundAccountBalanceRegistration";
  execution_id TEXT;
  execution_type TEXT;
BEGIN
  IF TG_TABLE_NAME = 'FundAccountBalanceRegistration' THEN
    SELECT * INTO STRICT fact FROM public."RegisteredOperationalPayment" WHERE "registrationId" = NEW.id;
  ELSE
    SELECT * INTO STRICT fact FROM public."RegisteredOperationalPayment" WHERE id = NEW.id;
  END IF;
  SELECT * INTO STRICT prior FROM public."FundAccountBalanceRegistration" WHERE id = fact."previousRegistrationId";

  IF fact."expenseExecutionId" IS NOT NULL THEN
    execution_id := fact."expenseExecutionId";
    execution_type := 'expense_claim_payment_execution';
    IF NOT EXISTS (
      SELECT 1 FROM public."ExpenseClaimPaymentExecution" execution
      JOIN public."ExpenseClaim" claim ON claim.id = execution."expenseClaimId"
      WHERE execution.id = execution_id AND execution."amountCents" = fact."amountCents"
        AND execution."paidAt" = fact."paidAt" AND execution."recordedByUserId" = fact."actorUserId"
        AND execution.xmin::text = (txid_current() % 4294967296)::text
        AND claim."projectId" IS NOT DISTINCT FROM fact."projectId"
        AND claim."companyEntityId" IS NOT DISTINCT FROM fact."originalDebtorCompanyId"
    ) THEN
      RAISE EXCEPTION 'registered expense payment does not match its original execution';
    END IF;
  ELSE
    execution_id := fact."spotExecutionId";
    execution_type := 'spot_procurement_payment_execution';
    IF NOT EXISTS (
      SELECT 1 FROM public."SpotProcurementPaymentExecution" execution
      JOIN public."SpotProcurementPayment" request ON request.id = execution."paymentId"
      WHERE execution.id = execution_id AND execution."amountCents" = fact."amountCents"
        AND execution."paidAt" = fact."paidAt" AND execution."executedByUserId" = fact."actorUserId"
        AND execution.xmin::text = (txid_current() % 4294967296)::text
        AND request."projectId" = fact."projectId"
        AND (
          (request."originalDebtorCompanyId" IS NOT NULL
            AND request."originalDebtorApprovalId" IS NOT NULL
            AND request."originalDebtorCompanyId" = fact."originalDebtorCompanyId")
          OR (request."originalDebtorCompanyId" IS NULL
            AND request."approvedAt" IS NOT NULL
            AND fact."originalDebtorCompanyId" IS NULL
            AND (request."payerAccountKind" IN ('public_cash', 'pending') OR request."payerCompanyEntityId" IS NULL))
        )
    ) THEN
      RAISE EXCEPTION 'registered procurement payment does not match its original execution';
    END IF;
  END IF;

  IF prior."accountId" <> fact."accountId"
    OR prior.status <> 'confirmed'
    OR NOT EXISTS (
      SELECT 1 FROM public."RegisteredFundAccount" account
      LEFT JOIN public."CompanyEntity" company ON company.id = account."companyEntityId"
      WHERE account.id = fact."accountId" AND (
        (account.kind = 'company' AND company.id = fact."actualPayerCompanyId" AND company.name = fact."actualPayerName")
        OR (account.kind = 'public_cash' AND account."scopeKey" = 'public_cash' AND account."companyEntityId" IS NULL
          AND fact."actualPayerCompanyId" IS NULL
          AND (fact."expenseExecutionId" IS NOT NULL OR fact."spotExecutionId" IS NOT NULL)
          AND EXISTS (
            SELECT 1 FROM public."PublicCashCustody" custody
            JOIN public."User" keeper ON keeper.id = custody."currentCustodianId" AND keeper."isActive"
            JOIN public."UserPosition" assignment ON assignment."userId" = keeper.id AND assignment."projectId" IS NULL
            JOIN public."Position" position ON position.id = assignment."positionId" AND position.key = 'comprehensive_director'
            WHERE custody."accountId" = account.id AND keeper.id = fact."actorUserId"
          )
        )
      )
    )
    OR EXISTS (SELECT 1 FROM public."ProjectFundingAllocation" legacy WHERE legacy."executionId" = execution_id AND legacy."executionType" = execution_type)
  THEN
    RAISE EXCEPTION 'registered operational payment requires valid account, actor and exclusive funding';
  END IF;

  IF fact."openingTreatment" = 'included_in_opening' THEN
    IF TG_TABLE_NAME = 'FundAccountBalanceRegistration'
      OR fact."registrationId" IS NOT NULL
      OR nullif(btrim(fact."openingReason"), '') IS NULL
      OR ((fact."paidAt" + interval '8 hours')::date)::text > prior."asOfDate"
      OR EXISTS (SELECT 1 FROM public."RegisteredOperationalPaymentAllocation" line WHERE line."paymentId" = fact.id)
    THEN
      RAISE EXCEPTION 'included_in_opening operational payment must not debit balance, must have zero allocations, and paidAt must not exceed asOfDate';
    END IF;
    RETURN NULL;
  END IF;

  SELECT * INTO STRICT snapshot FROM public."FundAccountBalanceRegistration" WHERE id = fact."registrationId";
  IF snapshot.kind <> 'operational_payment' OR snapshot."accountId" <> fact."accountId"
    OR snapshot."previousRegistrationId" IS DISTINCT FROM prior.id OR prior."balanceYuan" IS NULL
    OR ((fact."paidAt" + interval '8 hours')::date)::text < prior."asOfDate"
    OR snapshot."balanceYuan" <> prior."balanceYuan" - fact."amountCents"::numeric / 100
    OR snapshot."coveredExecutionIds" IS DISTINCT FROM prior."coveredExecutionIds" OR snapshot."asOfDate" IS DISTINCT FROM prior."asOfDate"
    OR snapshot."createdByUserId" IS DISTINCT FROM fact."actorUserId" OR snapshot."confirmedByUserId" IS DISTINCT FROM fact."actorUserId"
    OR fact."amountCents" <> (SELECT coalesce(sum(line."amountCents"), 0) FROM public."RegisteredOperationalPaymentAllocation" line WHERE line."paymentId" = fact.id)
  THEN
    RAISE EXCEPTION 'registered operational payment requires exactly one balanced funding debit';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public."RegisteredOperationalPaymentAllocation" line
    JOIN public."FundAccountSourceBatch" batch ON batch.id = line."sourceBatchId"
    WHERE line."paymentId" = fact.id AND (
      batch."registrationId" <> prior.id OR NOT (
        -- 1. Public cash unified pool: any source batch in this account snapshot
        (fact."actualPayerCompanyId" IS NULL AND batch."projectStatus" IN ('project', 'pending', 'company_daily'))
        -- 2. Same-company corporate account (non-cross-company): any source batch in this account snapshot
        OR (fact."actualPayerCompanyId" IS NOT NULL
          AND (fact."originalDebtorCompanyId" IS NULL OR fact."actualPayerCompanyId" = fact."originalDebtorCompanyId")
          AND batch."projectStatus" IN ('project', 'pending', 'company_daily'))
        -- 3. Cross-company proxy redline: same-project batch OR continuously verified company-owned non-project batch
        OR (fact."originalDebtorCompanyId" IS NOT NULL
          AND fact."actualPayerCompanyId" IS NOT NULL
          AND fact."originalDebtorCompanyId" <> fact."actualPayerCompanyId"
          AND (
            (fact."projectId" IS NOT NULL AND batch."projectStatus" = 'project' AND batch."projectId" IS NOT DISTINCT FROM fact."projectId")
            OR (batch."projectStatus" <> 'project'
              AND EXISTS (
                SELECT 1 FROM public."jg_registered_fund_source_ownership"(ARRAY[batch.id]) source
                WHERE source."companyId" = fact."actualPayerCompanyId" AND source.continuous
              ))
          ))
      )
    )
  ) OR (SELECT count(*) FROM public."FundAccountSourceBatch" batch WHERE batch."registrationId" = snapshot.id) <>
    (SELECT count(*) FROM public."FundAccountSourceBatch" batch WHERE batch."registrationId" = prior.id)
    OR EXISTS (
      SELECT 1 FROM public."FundAccountSourceBatch" parent
      LEFT JOIN LATERAL (
        SELECT count(*) AS matches FROM public."FundAccountSourceBatch" child
        WHERE child."registrationId" = snapshot.id AND child."previousSourceBatchId" = parent.id
          AND child."lineNo" = parent."lineNo" AND child."sourceStatus" = parent."sourceStatus"
          AND child."sourceName" IS NOT DISTINCT FROM parent."sourceName" AND child."projectStatus" = parent."projectStatus"
          AND child."projectId" IS NOT DISTINCT FROM parent."projectId"
          AND child."amountYuan" = parent."amountYuan" - coalesce((
            SELECT line."amountCents"::numeric / 100 FROM public."RegisteredOperationalPaymentAllocation" line
            WHERE line."sourceBatchId" = parent.id AND line."paymentId" = fact.id
          ), 0)
      ) children ON true
      WHERE parent."registrationId" = prior.id AND children.matches <> 1
    ) THEN
    RAISE EXCEPTION 'registered operational payment changes its project source identity';
  END IF;
  RETURN NULL;
END
$$;

REVOKE ALL ON FUNCTION public.jg_registered_operational_payment_conservation() FROM PUBLIC;

-- =============================================================================
-- 2. Offline paid backfill payment conservation trigger
-- =============================================================================
CREATE OR REPLACE FUNCTION public."jg_offline_backfill_payment_check"() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  registration_id TEXT;
  registered public."FundAccountBalanceRegistration";
  prior public."FundAccountBalanceRegistration";
  rec public."OfflinePaidBackfillRecord";
  expected_yuan NUMERIC(24,4);
  alloc_total BIGINT;
BEGIN
  IF TG_TABLE_NAME = 'FundAccountBalanceRegistration' THEN
    IF NEW."kind" <> 'offline_backfill_payment' THEN
      RETURN NULL;
    END IF;
    registration_id := NEW.id;
  ELSE
    IF NEW."paymentRegistrationId" IS NULL THEN
      RETURN NULL;
    END IF;
    registration_id := NEW."paymentRegistrationId";
  END IF;

  SELECT * INTO STRICT registered FROM public."FundAccountBalanceRegistration" WHERE id = registration_id;
  IF registered."kind" <> 'offline_backfill_payment' THEN
    RETURN NULL;
  END IF;
  SELECT * INTO STRICT prior FROM public."FundAccountBalanceRegistration" WHERE id = registered."previousRegistrationId";
  SELECT * INTO STRICT rec FROM public."OfflinePaidBackfillRecord" WHERE "paymentRegistrationId" = registration_id;

  expected_yuan := rec."paidAmountCents"::numeric / 100;
  SELECT coalesce(sum("amountCents"), 0) INTO alloc_total
  FROM public."OfflinePaidBackfillAllocation"
  WHERE "recordId" = rec.id;

  IF rec."openingTreatment" <> 'post_opening_deduct'
    OR rec."status" NOT IN ('confirmed', 'reversed')
    OR rec."accountId" <> registered."accountId"
    OR rec."paidOn" < prior."asOfDate"
    OR registered."asOfDate" IS DISTINCT FROM prior."asOfDate"
    OR registered."balanceYuan" <> prior."balanceYuan" - expected_yuan
    OR registered."balanceYuan" < 0
    OR alloc_total <> rec."paidAmountCents" THEN
    RAISE EXCEPTION 'offline backfill payment violates balance or allocation conservation' USING ERRCODE = '23514';
  END IF;

  -- Enforce source batch membership in prior registration and exact per-batch subtraction
  IF EXISTS (
    SELECT 1 FROM public."OfflinePaidBackfillAllocation" alloc
    JOIN public."FundAccountSourceBatch" batch ON batch.id = alloc."sourceBatchId"
    WHERE alloc."recordId" = rec.id AND (
      batch."registrationId" <> prior.id
      OR batch."projectStatus" NOT IN ('project', 'pending', 'company_daily')
    )
  ) OR (SELECT count(*) FROM public."FundAccountSourceBatch" b WHERE b."registrationId" = registered.id) <>
       (SELECT count(*) FROM public."FundAccountSourceBatch" b WHERE b."registrationId" = prior.id)
    OR EXISTS (
      SELECT 1 FROM public."FundAccountSourceBatch" parent
      LEFT JOIN public."OfflinePaidBackfillAllocation" alloc
        ON alloc."recordId" = rec.id AND alloc."sourceBatchId" = parent.id
      LEFT JOIN LATERAL (
        SELECT count(*) AS matches FROM public."FundAccountSourceBatch" child
        WHERE child."registrationId" = registered.id
          AND child."previousSourceBatchId" = parent.id
          AND child."lineNo" = parent."lineNo"
          AND child."sourceStatus" = parent."sourceStatus"
          AND child."sourceName" IS NOT DISTINCT FROM parent."sourceName"
          AND child."projectStatus" = parent."projectStatus"
          AND child."projectId" IS NOT DISTINCT FROM parent."projectId"
          AND child."amountYuan" = parent."amountYuan" - coalesce(alloc."amountCents", 0)::numeric / 100
          AND child."amountYuan" >= 0
      ) children ON true
      WHERE parent."registrationId" = prior.id AND children.matches <> 1
    ) THEN
    RAISE EXCEPTION 'offline backfill payment source batches must conserve every batch without cross-project misuse' USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END $$;

REVOKE ALL ON FUNCTION public."jg_offline_backfill_payment_check"() FROM PUBLIC;

-- =============================================================================
-- 3. Conditional patch for installed contract registered-payment allocation trigger
-- =============================================================================
DO $$
DECLARE
  fn_oid OID;
  fn_def TEXT;
  anchor TEXT;
  replacement TEXT;
BEGIN
  fn_oid := pg_catalog.to_regprocedure('public."jg_registered_payment_allocation_insert"()');
  IF fn_oid IS NOT NULL THEN
    SELECT pg_catalog.pg_get_functiondef(fn_oid) INTO STRICT fn_def;
    IF pg_catalog.strpos(fn_def, 'companyEntityIdSnapshot') = 0 THEN
      anchor := 'IF s."projectStatus" = ''company_daily'' OR (s."projectStatus" = ''project'' AND s."projectId" IS DISTINCT FROM project_id) THEN RAISE EXCEPTION ''payment project shortage cannot create an automatic advance or receipt''; END IF;';
      replacement := 'IF (f."actualPayerKind" = ''participating_company'' AND EXISTS (SELECT 1 FROM public."PaymentExecution" e WHERE e."id" = f."executionId" AND e."companyEntityIdSnapshot" IS NOT NULL AND f."actualPayerId" IS DISTINCT FROM e."companyEntityIdSnapshot")) AND (s."projectStatus" = ''company_daily'' OR (s."projectStatus" = ''project'' AND s."projectId" IS DISTINCT FROM project_id)) THEN RAISE EXCEPTION ''payment project shortage cannot create an automatic advance or receipt''; END IF;';
      IF (pg_catalog.length(fn_def) - pg_catalog.length(pg_catalog.replace(fn_def, anchor, ''))) <> pg_catalog.length(anchor) THEN
        RAISE EXCEPTION 'phase2 auto-pool anchor drifted in jg_registered_payment_allocation_insert()' USING ERRCODE = '23514';
      END IF;
      EXECUTE pg_catalog.replace(fn_def, anchor, replacement);
    END IF;
  END IF;
END $$;
