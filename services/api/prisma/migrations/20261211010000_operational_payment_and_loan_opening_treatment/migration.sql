-- Issue #704 (Migration #387):
-- 1. Support `openingTreatment` ('not_included' | 'included_in_opening') on
--    `RegisteredOperationalPayment` (BX / LXFY / LXFK) and `EmployeeProjectLoanEntry` (JK)
--    so approved historical pending-payment documents already settled offline before
--    an account's balance reconciliation date (`asOfDate`) can be closed out with
--    original vouchers without double-debiting current account balances or double-counting
--    project operating funds.
-- 2. Enforce strict database-level conservation & three-state date boundaries in
--    `jg_registered_operational_payment_conservation()`,
--    `jg_registered_operational_payment_allocation()`,
--    `jg_validate_expense_public_cash_fact_v1()`,
--    `jg_validate_expense_public_cash_impact_v1()`,
--    `jg_validate_spot_public_cash_fact_v1()`, and
--    `jg_employee_loan_opening_treatment_guard()`.

BEGIN;

-- =============================================================================
-- 1. RegisteredOperationalPayment: nullable registrationId + openingTreatment
-- =============================================================================
ALTER TABLE public."RegisteredOperationalPayment"
  ALTER COLUMN "registrationId" DROP NOT NULL,
  ADD COLUMN "openingTreatment" TEXT NOT NULL DEFAULT 'not_included',
  ADD COLUMN "openingReason" TEXT,
  ADD COLUMN "openingEvidence" TEXT;

ALTER TABLE public."RegisteredOperationalPayment"
  DROP CONSTRAINT IF EXISTS "RegisteredOperationalPayment_opening_treatment_check",
  ADD CONSTRAINT "RegisteredOperationalPayment_opening_treatment_check" CHECK (
    (
      "openingTreatment" = 'not_included'
      AND "registrationId" IS NOT NULL
      AND "openingReason" IS NULL
      AND "openingEvidence" IS NULL
    ) OR (
      "openingTreatment" = 'included_in_opening'
      AND "registrationId" IS NULL
      AND "openingReason" IS NOT NULL
      AND length(btrim("openingReason")) > 0
      AND ("openingEvidence" IS NULL OR length(btrim("openingEvidence")) > 0)
    )
  );

CREATE INDEX IF NOT EXISTS "RegisteredOperationalPayment_accountId_openingTreatment_idx"
  ON public."RegisteredOperationalPayment"("accountId", "openingTreatment");

-- Block any source allocation rows attached to an included_in_opening payment.
CREATE OR REPLACE FUNCTION public.jg_registered_operational_payment_allocation()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public."RegisteredOperationalPayment" payment
    WHERE payment.id = NEW."paymentId"
      AND payment.xmin::text = (txid_current() % 4294967296)::text
      AND payment."openingTreatment" = 'not_included'
  ) THEN
    RAISE EXCEPTION 'registered operational payment allocations require same transaction and non-opening treatment';
  END IF;
  RETURN NEW;
END
$$;

-- Upgrade conservation trigger for both 'included_in_opening' and 'not_included' (with same-day choice).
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
        (fact."projectId" IS NOT NULL AND batch."projectStatus" = 'project' AND batch."projectId" IS NOT DISTINCT FROM fact."projectId")
        OR (batch."projectStatus" IN ('pending', 'company_daily') AND fact."actualPayerCompanyId" IS NULL)
        OR (batch."projectStatus" IN ('pending', 'company_daily')
          AND fact."actualPayerCompanyId" IS NOT NULL
          AND (fact."originalDebtorCompanyId" IS NULL OR fact."actualPayerCompanyId" = fact."originalDebtorCompanyId"))
        OR (batch."projectStatus" <> 'project'
          AND fact."originalDebtorCompanyId" IS NOT NULL
          AND fact."actualPayerCompanyId" IS NOT NULL
          AND fact."originalDebtorCompanyId" <> fact."actualPayerCompanyId"
          AND EXISTS (
            SELECT 1 FROM public."jg_registered_fund_source_ownership"(ARRAY[batch.id]) source
            WHERE source."companyId" = fact."actualPayerCompanyId" AND source.continuous
          )
        )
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

-- =============================================================================
-- 2. Public-cash OperatingFact / OperatingImpactEntry guards for openingTreatment
-- =============================================================================
CREATE OR REPLACE FUNCTION public.jg_validate_expense_public_cash_fact_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $expense_cash$
DECLARE
  source record;
  subject_whitespace CONSTANT text := U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF';
BEGIN
  IF TG_RELID <> 'public."OperatingFact"'::regclass OR TG_OP <> 'INSERT'
    OR current_setting('session_replication_role') <> 'origin' THEN
    RAISE EXCEPTION 'EXPENSE_PUBLIC_CASH_FACT_TRIGGER_SCOPE' USING ERRCODE = '42501';
  END IF;
  IF NEW."sourceType" IS DISTINCT FROM 'expense_claim_payment_execution' THEN
    RAISE EXCEPTION 'EXPENSE_PUBLIC_CASH_FACT_TRIGGER_SCOPE' USING ERRCODE = '42501';
  END IF;
  SELECT execution.id, execution."paidAt", execution."createdAt", execution."recordedByUserId",
    execution."amountCents", execution."voucherFileId", claim.id AS claim_id, claim.code,
    claim."claimType", payment.id AS payment_id, payment."originalDebtorCompanyId",
    payment."openingTreatment",
    claim."projectId",
    CASE
      WHEN claim."claimType" = 'incidental_expense' THEN
        'downstream_counterparty:' || nullif(btrim(claim."payeeNameSnapshot", subject_whitespace), '')
      WHEN nullif(btrim(claim."applicantUserId", subject_whitespace), '') IS NOT NULL THEN claim."applicantUserId"
      ELSE 'employee:' || btrim(nullif(btrim(claim."applicantNameSnapshot", subject_whitespace), '') || '/'
        || coalesce(claim."applicantPhoneSnapshot", ''), subject_whitespace)
    END AS payee_id
  INTO source
  FROM public."ExpenseClaimPaymentExecution" execution
  JOIN public."ExpenseClaim" claim ON claim.id = execution."expenseClaimId"
  JOIN public."RegisteredOperationalPayment" payment ON payment."expenseExecutionId" = execution.id
  JOIN public."RegisteredFundAccount" account ON account.id = payment."accountId"
  WHERE execution.id = NEW."sourceBusinessId"
    AND claim."claimType" IN ('reimbursement', 'incidental_expense')
    AND payment."projectId" = claim."projectId"
    AND payment."originalDebtorCompanyId" IS NOT DISTINCT FROM claim."companyEntityId"
    AND payment."actorUserId" = execution."recordedByUserId"
    AND payment."amountCents" = execution."amountCents" AND payment."paidAt" = execution."paidAt"
    AND payment."actualPayerCompanyId" IS NULL AND payment."actualPayerName" = '公共现金'
    AND account.kind = 'public_cash' AND account."scopeKey" = 'public_cash'
    AND account."companyEntityId" IS NULL;
  IF NOT FOUND THEN
    IF NEW."actualPayerSubjectKind" = 'public_cash' THEN
      RAISE EXCEPTION 'EXPENSE_PUBLIC_CASH_FACT_SOURCE' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NOT coalesce(
    NEW."sourceVersion" = 1 AND NEW."entryKind" = 'original' AND NEW."adjustsFactId" IS NULL
    AND NEW."status" = 'confirmed' AND NEW."numericProtocolVersion" = 1
    AND NEW."factKind" = 'downstream_payment' AND NEW."operatingLevel" = 'project'
    AND NEW."evidenceLevel" = 'A' AND NEW."currencyCode" = 'CNY' AND NEW."direction" = 'outflow'
    AND NEW."actualPayerSubjectKind" = 'public_cash' AND NEW."actualPayerSubjectId" = 'public_cash'
    AND NEW."debtorSubjectKind" IS NULL AND NEW."creditorSubjectKind" IS NULL
    AND NEW."approvedPayerSubjectKind" IS NULL AND NEW."costBearingCompanySubjectKind" IS NULL
    AND NEW."payeeSubjectKind" = CASE source."claimType" WHEN 'reimbursement' THEN 'employee' ELSE 'downstream_counterparty' END
    AND NEW."payeeSubjectId" = source.payee_id
    AND NEW."projectId" = source."projectId" AND NEW."amountCents" = source."amountCents"
    AND NEW."occurredAt" = source."paidAt" AND NEW."confirmedAt" = source."createdAt"
    AND NEW."confirmedByUserId" = source."recordedByUserId"
    AND NEW."sourceBusinessCode" = source.code || '/实付/' || source.id
    AND NEW."idempotencyKey" = 'expense_claim_payment_execution:' || source.id
    AND NEW."basisSnapshot"->>'authority' = 'expense_claim_payment_execution'
    AND NEW."basisSnapshot"->>'voucherFileId' = source."voucherFileId"
    AND NEW."sourceSnapshot"->>'formalStatus' = 'confirmed'
    AND NEW."sourceSnapshot"->>'expenseClaimId' = source.claim_id
    AND NEW."sourceSnapshot"->>'claimType' = source."claimType"
    AND NEW."sourceSnapshot"->>'amountCents' = source."amountCents"::text
    AND NEW."sourceSnapshot"->>'recordedByUserId' = source."recordedByUserId"
    AND NEW."sourceSnapshot"->'registeredFunding' = jsonb_build_object(
      'id', source.payment_id, 'actualPayerCompanyId', NULL::text, 'actualPayerName', '公共现金',
      'originalDebtorCompanyId', source."originalDebtorCompanyId"
    )
    AND (
      (source."openingTreatment" = 'included_in_opening' AND NEW."sourceSnapshot"->>'openingTreatment' = 'included_in_opening')
      OR (source."openingTreatment" = 'not_included' AND NEW."sourceSnapshot"->'openingTreatment' IS NULL)
    ), false
  ) THEN
    RAISE EXCEPTION 'EXPENSE_PUBLIC_CASH_FACT_SOURCE' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$expense_cash$;

CREATE OR REPLACE FUNCTION public.jg_validate_expense_public_cash_impact_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $expense_cash$
DECLARE source record;
BEGIN
  IF TG_RELID <> 'public."OperatingImpactEntry"'::regclass OR TG_OP <> 'INSERT'
    OR current_setting('session_replication_role') <> 'origin' THEN
    RAISE EXCEPTION 'EXPENSE_PUBLIC_CASH_IMPACT_TRIGGER_SCOPE' USING ERRCODE = '42501';
  END IF;
  IF NEW."sourceType" IS DISTINCT FROM 'expense_claim_payment_execution' THEN
    RAISE EXCEPTION 'EXPENSE_PUBLIC_CASH_IMPACT_TRIGGER_SCOPE' USING ERRCODE = '42501';
  END IF;
  SELECT fact."sourceSnapshot"->>'expenseClaimId' AS claim_id, fact."amountCents",
    fact."payeeSubjectKind", fact."payeeSubjectId",
    coalesce(fact."sourceSnapshot"->>'openingTreatment', 'not_included') AS opening_treatment
  INTO source
  FROM public."OperatingFact" fact
  WHERE fact.id = NEW."factId" AND fact."projectId" = NEW."projectId"
    AND fact."sourceType" = NEW."sourceType" AND fact."sourceBusinessId" = NEW."sourceBusinessId"
    AND fact."actualPayerSubjectKind" = 'public_cash' AND fact."actualPayerSubjectId" = 'public_cash';
  IF NOT FOUND THEN
    IF NEW."subjectKind" = 'public_cash' OR NEW."impactKind" = 'public_cash_funds_decrease' THEN
      RAISE EXCEPTION 'EXPENSE_PUBLIC_CASH_IMPACT_SOURCE' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NOT coalesce(
    NEW."numericProtocolVersion" = 1 AND NEW."amountCents" = source."amountCents"
    AND NEW.direction = 'decrease'
    AND (
      (source.opening_treatment <> 'included_in_opening'
        AND NEW."impactKind" = 'public_cash_funds_decrease' AND NEW."subjectRole" = 'actual_payer'
        AND NEW."subjectKind" = 'public_cash' AND NEW."subjectId" = 'public_cash'
        AND NEW."sourceImpactKey" = 'public_cash_funds_decrease'
        AND NEW."idempotencyKey" = 'expense_claim_payment_execution:' || NEW."sourceBusinessId" || ':funds')
      OR
      (NEW."impactKind" = 'payable_decrease' AND NEW."subjectRole" = 'payee'
        AND NEW."subjectKind" = source."payeeSubjectKind" AND NEW."subjectId" = source."payeeSubjectId"
        AND NEW."sourceImpactKey" = 'payable:' || source.claim_id
        AND NEW."idempotencyKey" = 'expense_claim_payment_execution:' || NEW."sourceBusinessId" || ':payable')
    ), false
  ) THEN
    RAISE EXCEPTION 'EXPENSE_PUBLIC_CASH_IMPACT_SOURCE' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$expense_cash$;

CREATE OR REPLACE FUNCTION public.jg_validate_spot_public_cash_fact_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $spot_cash$
DECLARE
  source record;
BEGIN
  IF TG_RELID <> 'public."OperatingFact"'::regclass OR TG_OP <> 'INSERT'
    OR current_setting('session_replication_role') <> 'origin' THEN
    RAISE EXCEPTION 'SPOT_PUBLIC_CASH_FACT_TRIGGER_SCOPE' USING ERRCODE = '42501';
  END IF;
  IF NEW."sourceType" IS DISTINCT FROM 'spot_procurement_payment_execution' THEN
    RAISE EXCEPTION 'SPOT_PUBLIC_CASH_FACT_TRIGGER_SCOPE' USING ERRCODE = '42501';
  END IF;
  SELECT execution.id, execution."paidAt", execution."createdAt", execution."executedByUserId",
    execution."amountCents", request.id AS payment_id, request."projectId", request."paymentType",
    request."payeeUserId",
    operational.id AS operational_payment_id, operational."originalDebtorCompanyId",
    operational."openingTreatment"
  INTO source
  FROM public."SpotProcurementPaymentExecution" execution
  JOIN public."SpotProcurementPayment" request ON request.id = execution."paymentId"
  JOIN public."RegisteredOperationalPayment" operational ON operational."spotExecutionId" = execution.id
  JOIN public."RegisteredFundAccount" account ON account.id = operational."accountId"
  WHERE execution.id = NEW."sourceBusinessId"
    AND operational."projectId" = request."projectId"
    AND operational."originalDebtorCompanyId" IS NOT DISTINCT FROM request."originalDebtorCompanyId"
    AND operational."actorUserId" = execution."executedByUserId"
    AND operational."amountCents" = execution."amountCents"
    AND operational."paidAt" = execution."paidAt"
    AND operational."actualPayerCompanyId" IS NULL
    AND operational."actualPayerName" = '公共现金'
    AND operational."openingTreatment" = 'not_included'
    AND account.kind = 'public_cash' AND account."scopeKey" = 'public_cash'
    AND account."companyEntityId" IS NULL;
  IF NOT FOUND THEN
    IF NEW."actualPayerSubjectKind" = 'public_cash' THEN
      RAISE EXCEPTION 'SPOT_PUBLIC_CASH_FACT_SOURCE' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NOT coalesce(
    NEW."sourceVersion" = 1 AND NEW."entryKind" = 'original' AND NEW."adjustsFactId" IS NULL
    AND NEW."status" = 'confirmed' AND NEW."numericProtocolVersion" = 1
    AND NEW."factKind" = 'downstream_payment' AND NEW."operatingLevel" = 'project'
    AND NEW."evidenceLevel" = 'A' AND NEW."currencyCode" = 'CNY' AND NEW."direction" = 'outflow'
    AND NEW."actualPayerSubjectKind" = 'public_cash' AND NEW."actualPayerSubjectId" = 'public_cash'
    AND (
      (source."originalDebtorCompanyId" IS NULL AND NEW."debtorSubjectKind" IS NULL AND NEW."debtorSubjectId" IS NULL)
      OR (source."originalDebtorCompanyId" IS NOT NULL AND NEW."debtorSubjectKind" = 'participating_company'
        AND NEW."debtorSubjectId" = source."originalDebtorCompanyId")
    )
    AND NEW."creditorSubjectKind" IS NULL
    AND NEW."approvedPayerSubjectKind" IS NULL AND NEW."costBearingCompanySubjectKind" IS NULL
    AND NEW."payeeSubjectKind" = CASE WHEN source."payeeUserId" IS NOT NULL THEN 'employee' ELSE 'downstream_counterparty' END
    AND NEW."projectId" = source."projectId" AND NEW."amountCents" = source."amountCents"
    AND NEW."occurredAt" = source."paidAt" AND NEW."confirmedAt" = source."createdAt"
    AND NEW."confirmedByUserId" = source."executedByUserId"
    AND NEW."idempotencyKey" = 'spot_procurement_payment_execution:' || source.id
    AND NEW."basisSnapshot"->>'authority' = 'spot_procurement_payment_execution'
    AND NEW."sourceSnapshot"->>'formalStatus' = 'confirmed'
    AND NEW."sourceSnapshot"->>'paymentId' = source.payment_id
    AND NEW."sourceSnapshot"->>'actualPayerKind' = 'public_cash'
    AND NEW."sourceSnapshot"->>'registeredOperationalPaymentId' = source.operational_payment_id
    AND NEW."sourceSnapshot"->>'amountCents' = source."amountCents"::text
    AND NEW."sourceSnapshot"->>'executedByUserId' = source."executedByUserId", false
  ) THEN
    RAISE EXCEPTION 'SPOT_PUBLIC_CASH_FACT_SOURCE' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$spot_cash$;

-- =============================================================================
-- 3. EmployeeProjectLoanEntry: openingTreatment + prior anchor guard
-- =============================================================================
ALTER TABLE public."EmployeeProjectLoanEntry"
  ADD COLUMN "openingTreatment" TEXT NOT NULL DEFAULT 'not_included',
  ADD COLUMN "previousFundRegistrationId" TEXT,
  ADD COLUMN "openingReason" TEXT,
  ADD COLUMN "openingEvidence" TEXT;

ALTER TABLE public."EmployeeProjectLoanEntry"
  DROP CONSTRAINT IF EXISTS "EmployeeProjectLoanEntry_funding_channel_check",
  ADD CONSTRAINT "EmployeeProjectLoanEntry_funding_channel_check" CHECK (
    (
      "fundingChannel" IS NULL
      AND "fundAccountId" IS NULL
      AND "fundRegistrationId" IS NULL
      AND "openingTreatment" = 'not_included'
    ) OR (
      "entryType" IN ('disbursement', 'repayment', 'reversal')
      AND "fundingChannel" IN ('public_cash', 'company')
      AND "fundAccountId" IS NOT NULL
      AND (
        ("openingTreatment" = 'not_included' AND "fundRegistrationId" IS NOT NULL)
        OR ("openingTreatment" = 'included_in_opening' AND "entryType" = 'disbursement' AND "fundRegistrationId" IS NULL)
      )
    )
  ),
  DROP CONSTRAINT IF EXISTS "EmployeeProjectLoanEntry_opening_treatment_check",
  ADD CONSTRAINT "EmployeeProjectLoanEntry_opening_treatment_check" CHECK (
    (
      "openingTreatment" = 'not_included'
      AND "previousFundRegistrationId" IS NULL
      AND "openingReason" IS NULL
      AND "openingEvidence" IS NULL
    ) OR (
      "openingTreatment" = 'included_in_opening'
      AND "entryType" = 'disbursement'
      AND "fundingChannel" IN ('public_cash', 'company')
      AND "fundAccountId" IS NOT NULL
      AND "fundRegistrationId" IS NULL
      AND "previousFundRegistrationId" IS NOT NULL
      AND "openingReason" IS NOT NULL
      AND length(btrim("openingReason")) > 0
      AND ("openingEvidence" IS NULL OR length(btrim("openingEvidence")) > 0)
    )
  ),
  ADD CONSTRAINT "EmployeeProjectLoanEntry_previousFundRegistrationId_fkey"
    FOREIGN KEY ("previousFundRegistrationId") REFERENCES public."FundAccountBalanceRegistration"("id") ON DELETE RESTRICT;

CREATE INDEX IF NOT EXISTS "EmployeeProjectLoanEntry_fundAccountId_openingTreatment_idx"
  ON public."EmployeeProjectLoanEntry"("fundAccountId", "openingTreatment");

CREATE OR REPLACE FUNCTION public.jg_employee_loan_opening_treatment_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  prior public."FundAccountBalanceRegistration";
BEGIN
  IF NEW."openingTreatment" <> 'included_in_opening' THEN
    RETURN NEW;
  END IF;
  IF NEW."entryType" <> 'disbursement'
    OR NEW."fundRegistrationId" IS NOT NULL
    OR NEW."previousFundRegistrationId" IS NULL
    OR nullif(btrim(NEW."openingReason"), '') IS NULL
  THEN
    RAISE EXCEPTION 'included_in_opening loan entry is only valid for disbursements without balance registration';
  END IF;
  SELECT * INTO prior FROM public."FundAccountBalanceRegistration" WHERE id = NEW."previousFundRegistrationId";
  IF NOT FOUND
    OR prior."accountId" <> NEW."fundAccountId"
    OR prior.status <> 'confirmed'
    OR ((NEW."occurredAt" + interval '8 hours')::date)::text > prior."asOfDate"
  THEN
    RAISE EXCEPTION 'included_in_opening loan disbursement occurredAt must not exceed confirmed account asOfDate';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public."RegisteredFundAccount" account
    LEFT JOIN public."CompanyEntity" company ON company.id = account."companyEntityId"
    WHERE account.id = NEW."fundAccountId" AND (
      (NEW."fundingChannel" = 'company' AND account.kind = 'company' AND company.id IS NOT NULL AND company."isActive")
      OR (NEW."fundingChannel" = 'public_cash' AND account.kind = 'public_cash' AND account."scopeKey" = 'public_cash' AND account."companyEntityId" IS NULL
        AND EXISTS (
          SELECT 1 FROM public."PublicCashCustody" custody
          JOIN public."User" keeper ON keeper.id = custody."currentCustodianId" AND keeper."isActive"
          JOIN public."UserPosition" assignment ON assignment."userId" = keeper.id AND assignment."projectId" IS NULL
          JOIN public."Position" position ON position.id = assignment."positionId" AND position.key = 'comprehensive_director'
          WHERE custody."accountId" = account.id AND keeper.id = NEW."createdByUserId"
        )
      )
    )
  ) THEN
    RAISE EXCEPTION 'included_in_opening loan disbursement requires valid account and authorized actor';
  END IF;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS "EmployeeProjectLoanEntry_opening_treatment_guard" ON public."EmployeeProjectLoanEntry";
CREATE TRIGGER "EmployeeProjectLoanEntry_opening_treatment_guard"
  BEFORE INSERT ON public."EmployeeProjectLoanEntry"
  FOR EACH ROW
  WHEN (NEW."openingTreatment" = 'included_in_opening')
  EXECUTE FUNCTION public.jg_employee_loan_opening_treatment_guard();

-- Strip non-owner default ACLs on updated/new trigger functions
DO $acl$
DECLARE
  owner_oid oid := current_user::regrole::oid;
  target record;
BEGIN
  FOR target IN
    SELECT p.oid::regprocedure::text AS routine, acl.grantee
    FROM pg_proc p
    CROSS JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl
    WHERE p.oid IN (
      'public.jg_validate_expense_public_cash_fact_v1()'::regprocedure,
      'public.jg_validate_expense_public_cash_impact_v1()'::regprocedure,
      'public.jg_validate_spot_public_cash_fact_v1()'::regprocedure,
      'public.jg_employee_loan_opening_treatment_guard()'::regprocedure
    ) AND acl.grantee <> owner_oid
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %s', target.routine,
      CASE WHEN target.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(target.grantee)) END);
  END LOOP;
END;
$acl$;

COMMIT;
