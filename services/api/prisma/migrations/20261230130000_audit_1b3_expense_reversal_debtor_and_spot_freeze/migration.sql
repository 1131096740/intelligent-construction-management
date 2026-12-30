-- Audit 1B-3 (Migration #427):
-- 1. P0-8: Allow legitimate public-cash expense payment execution reversals
--    (entryKind = 'reversal', sourceVersion = 2, direction = 'inflow') through
--    jg_validate_expense_public_cash_fact_v1(), jg_validate_expense_public_cash_impact_v1(),
--    and non-Task16 OperatingImpactEntry CHECK constraints (direction = 'increase'
--    strictly gated by the reversal trigger).
-- 2. P0-9: Align ExpenseClaim debtor company resolution across operational payment
--    conservation, single/batch public-cash voucher completion, and public-cash
--    OperatingFact validation to use the canonical effective debtor formula:
--      CASE WHEN claim."costBearingCompanySpecified"
--        THEN claim."costBearingCompanyEntityId"
--        ELSE claim."companyEntityId"
--      END
--    and allow jg_validate_expense_public_cash_fact_v1() to match debtorSubjectKind/Id
--    with originalDebtorCompanyId (matching jg_validate_spot_public_cash_fact_v1()).
-- 3. P0-10: Upgrade jg_spot_freeze_original_debtor() so SpotProcurementPayment rows
--    approved with payerAccountKind IN ('pending', 'public_cash') (originalDebtor* IS NULL)
--    atomically freeze originalDebtorCompanyId/Name/ApprovalId on first post-approval
--    unpaid company assignment, while strictly preserving immutability once frozen.

BEGIN;

-- =============================================================================
-- 1. Operational payment conservation trigger (effective expense debtor alignment)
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
        AND (
          CASE WHEN claim."costBearingCompanySpecified"
            THEN claim."costBearingCompanyEntityId"
            ELSE claim."companyEntityId"
          END
        ) IS NOT DISTINCT FROM fact."originalDebtorCompanyId"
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
-- 2. Single & batch public-cash voucher completion triggers (effective debtor)
-- =============================================================================
CREATE OR REPLACE FUNCTION public.jg_finish_expense_public_cash_voucher()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $cash_voucher$
BEGIN
  IF NEW.transaction_id IS DISTINCT FROM txid_current() OR NOT EXISTS (
    SELECT FROM public."ExpenseClaimPaymentExecution" execution
    JOIN public."ExpenseClaim" claim ON claim.id = execution."expenseClaimId"
    JOIN public."RegisteredOperationalPayment" payment ON payment."expenseExecutionId" = execution.id
    JOIN public."RegisteredFundAccount" account ON account.id = payment."accountId"
    WHERE execution.id = NEW.execution_id
      AND execution.xmin::text = (txid_current() % 4294967296)::text
      AND payment.xmin::text = (txid_current() % 4294967296)::text
      AND payment."previousRegistrationId" = NEW.previous_registration_id
      AND payment."projectId" IS NOT DISTINCT FROM claim."projectId"
      AND payment."originalDebtorCompanyId" IS NOT DISTINCT FROM (
        CASE WHEN claim."costBearingCompanySpecified"
          THEN claim."costBearingCompanyEntityId"
          ELSE claim."companyEntityId"
        END
      )
      AND payment."actorUserId" = execution."recordedByUserId"
      AND payment."amountCents" = execution."amountCents"
      AND payment."paidAt" = execution."paidAt"
      AND account.kind = 'public_cash' AND account."scopeKey" = 'public_cash'
      AND account."companyEntityId" IS NULL AND payment."actualPayerCompanyId" IS NULL
      AND payment."actualPayerName" = '公共现金'
  ) THEN
    RAISE EXCEPTION 'EXPENSE_PUBLIC_CASH_VOUCHER_DEBIT_REQUIRED' USING ERRCODE = '23514';
  END IF;
  DELETE FROM public.jg_expense_public_cash_voucher_witness WHERE execution_id = NEW.execution_id;
  RETURN NULL;
END;
$cash_voucher$;

REVOKE ALL ON FUNCTION public.jg_finish_expense_public_cash_voucher() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.jg_finish_expense_public_cash_batch_voucher()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $cash_batch_finish$
DECLARE
  batch_row public."ExpenseClaimPaymentBatch"%ROWTYPE;
  matched_count integer;
  matched_total numeric;
  opening_count integer;
  opening_match_count integer;
  chain_count integer;
  chain_max_depth integer;
  chain_prev_count integer;
  cur_txid text := (txid_current() % 4294967296)::text;
BEGIN
  IF NEW.transaction_id IS DISTINCT FROM txid_current() THEN
    RAISE EXCEPTION 'EXPENSE_PUBLIC_CASH_BATCH_DEBIT_REQUIRED' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO batch_row
  FROM public."ExpenseClaimPaymentBatch" b
  WHERE b."id" = NEW.batch_id
    AND b.xmin::text = cur_txid
    AND b."totalAmountCents" = NEW.expected_total_cents
    AND b."claimCount" = NEW.expected_count;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'EXPENSE_PUBLIC_CASH_BATCH_DEBIT_REQUIRED' USING ERRCODE = '23514';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public."RegisteredFundAccount" account
    WHERE account.id = batch_row."accountId"
      AND account.kind = 'public_cash'
      AND account."scopeKey" = 'public_cash'
      AND account."companyEntityId" IS NULL
  ) THEN
    RAISE EXCEPTION 'EXPENSE_PUBLIC_CASH_BATCH_DEBIT_REQUIRED' USING ERRCODE = '23514';
  END IF;

  SELECT count(*)::integer, coalesce(sum(execution."amountCents"), 0)
  INTO matched_count, matched_total
  FROM public."ExpenseClaimPaymentExecution" execution
  JOIN public."ExpenseClaim" claim ON claim.id = execution."expenseClaimId"
  JOIN public."RegisteredOperationalPayment" payment ON payment."expenseExecutionId" = execution.id
  WHERE execution."paymentBatchId" = NEW.batch_id
    AND execution."voucherFileId" IS NULL
    AND execution.xmin::text = cur_txid
    AND payment.xmin::text = cur_txid
    AND payment."accountId" = batch_row."accountId"
    AND payment."projectId" IS NOT DISTINCT FROM claim."projectId"
    AND payment."originalDebtorCompanyId" IS NOT DISTINCT FROM (
      CASE WHEN claim."costBearingCompanySpecified"
        THEN claim."costBearingCompanyEntityId"
        ELSE claim."companyEntityId"
      END
    )
    AND payment."actorUserId" = execution."recordedByUserId"
    AND payment."amountCents" = execution."amountCents"
    AND payment."paidAt" = execution."paidAt"
    AND payment."actualPayerCompanyId" IS NULL
    AND payment."actualPayerName" = '公共现金'
    AND payment."openingTreatment" = NEW.opening_treatment;

  IF matched_count IS DISTINCT FROM NEW.expected_count
    OR matched_total IS DISTINCT FROM NEW.expected_total_cents THEN
    RAISE EXCEPTION 'EXPENSE_PUBLIC_CASH_BATCH_DEBIT_REQUIRED' USING ERRCODE = '23514';
  END IF;

  IF NEW.opening_treatment = 'included_in_opening' THEN
    SELECT count(*)::integer,
           count(*) FILTER (
             WHERE payment."registrationId" IS NULL
               AND payment."previousRegistrationId" = NEW.expected_registration_id
               AND payment."openingTreatment" = 'included_in_opening'
           )::integer
    INTO opening_count, opening_match_count
    FROM public."ExpenseClaimPaymentExecution" execution
    JOIN public."RegisteredOperationalPayment" payment ON payment."expenseExecutionId" = execution.id
    WHERE execution."paymentBatchId" = NEW.batch_id;

    IF opening_count IS DISTINCT FROM NEW.expected_count
      OR opening_match_count IS DISTINCT FROM NEW.expected_count THEN
      RAISE EXCEPTION 'EXPENSE_PUBLIC_CASH_BATCH_DEBIT_REQUIRED' USING ERRCODE = '23514';
    END IF;
  ELSE
    WITH RECURSIVE chain(reg_id, prev_id, depth, visited) AS (
      SELECT r.id, r."previousRegistrationId", 1, ARRAY[r.id]
      FROM public."FundAccountBalanceRegistration" r
      WHERE r."accountId" = batch_row."accountId"
        AND r."previousRegistrationId" = NEW.expected_registration_id
        AND r.kind = 'operational_payment'
        AND r.status = 'confirmed'
        AND r.xmin::text = cur_txid
      UNION ALL
      SELECT r.id, r."previousRegistrationId", c.depth + 1, c.visited || r.id
      FROM chain c
      JOIN public."FundAccountBalanceRegistration" r
        ON r."previousRegistrationId" = c.reg_id
      WHERE r."accountId" = batch_row."accountId"
        AND r.kind = 'operational_payment'
        AND r.status = 'confirmed'
        AND r.xmin::text = cur_txid
        AND NOT (r.id = ANY(c.visited))
        AND c.depth < NEW.expected_count
    )
    SELECT count(DISTINCT c.reg_id)::integer,
           coalesce(max(c.depth), 0)::integer,
           count(DISTINCT c.prev_id)::integer
    INTO chain_count, chain_max_depth, chain_prev_count
    FROM chain c
    WHERE c.reg_id IN (
      SELECT payment."registrationId"
      FROM public."ExpenseClaimPaymentExecution" execution
      JOIN public."RegisteredOperationalPayment" payment ON payment."expenseExecutionId" = execution.id
      WHERE execution."paymentBatchId" = NEW.batch_id
        AND payment."registrationId" IS NOT NULL
    );

    IF chain_count IS DISTINCT FROM NEW.expected_count
      OR chain_max_depth IS DISTINCT FROM NEW.expected_count
      OR chain_prev_count IS DISTINCT FROM NEW.expected_count THEN
      RAISE EXCEPTION 'EXPENSE_PUBLIC_CASH_BATCH_DEBIT_REQUIRED' USING ERRCODE = '23514';
    END IF;
  END IF;

  DELETE FROM public.jg_expense_public_cash_batch_witness WHERE batch_id = NEW.batch_id;
  RETURN NULL;
END;
$cash_batch_finish$;

REVOKE ALL ON FUNCTION public.jg_finish_expense_public_cash_batch_voucher() FROM PUBLIC;

-- =============================================================================
-- 3. Public-cash OperatingFact & OperatingImpactEntry guards (P0-8 + P0-9)
-- =============================================================================
CREATE OR REPLACE FUNCTION public.jg_validate_expense_public_cash_fact_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $expense_cash$
DECLARE
  source record;
  base_exec_id text;
  subject_whitespace CONSTANT text := U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF';
BEGIN
  IF TG_RELID <> 'public."OperatingFact"'::regclass OR TG_OP <> 'INSERT'
    OR current_setting('session_replication_role') <> 'origin' THEN
    RAISE EXCEPTION 'EXPENSE_PUBLIC_CASH_FACT_TRIGGER_SCOPE' USING ERRCODE = '42501';
  END IF;
  IF NEW."sourceType" IS DISTINCT FROM 'expense_claim_payment_execution' THEN
    RAISE EXCEPTION 'EXPENSE_PUBLIC_CASH_FACT_TRIGGER_SCOPE' USING ERRCODE = '42501';
  END IF;

  -- Branch A: Reversal of a confirmed public-cash expense payment execution
  IF NEW."entryKind" = 'reversal' THEN
    IF right(NEW."sourceBusinessId", 9) <> ':reversal' OR length(NEW."sourceBusinessId") <= 9 THEN
      IF NEW."actualPayerSubjectKind" = 'public_cash' THEN
        RAISE EXCEPTION 'EXPENSE_PUBLIC_CASH_FACT_SOURCE' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END IF;
    base_exec_id := left(NEW."sourceBusinessId", length(NEW."sourceBusinessId") - 9);
    SELECT execution.id, execution."amountCents", execution."reversedAt",
      execution."reversedByUserId", execution."reversalRegistrationId",
      claim.id AS claim_id, claim.code, claim."claimType", claim."projectId",
      payment."accountId", payment."openingTreatment",
      orig.id AS orig_fact_id, orig."debtorSubjectKind" AS orig_debtor_kind,
      orig."debtorSubjectId" AS orig_debtor_id,
      orig."payeeSubjectKind" AS orig_payee_kind, orig."payeeSubjectId" AS orig_payee_id
    INTO source
    FROM public."ExpenseClaimPaymentExecution" execution
    JOIN public."ExpenseClaim" claim ON claim.id = execution."expenseClaimId"
    JOIN public."RegisteredOperationalPayment" payment ON payment."expenseExecutionId" = execution.id
    JOIN public."RegisteredFundAccount" account ON account.id = payment."accountId"
    JOIN public."OperatingFact" orig ON orig.id = NEW."adjustsFactId"
    WHERE execution.id = base_exec_id
      AND execution.status = 'reversed'
      AND execution."reversedAt" IS NOT NULL
      AND claim."claimType" = 'reimbursement'
      AND payment."projectId" = claim."projectId"
      AND (
        payment."originalDebtorCompanyId" IS NOT DISTINCT FROM (
          CASE WHEN claim."costBearingCompanySpecified"
            THEN claim."costBearingCompanyEntityId"
            ELSE claim."companyEntityId"
          END
        )
        OR payment."originalDebtorCompanyId" IS NOT DISTINCT FROM claim."companyEntityId"
      )
      AND payment."amountCents" = execution."amountCents"
      AND payment."paidAt" = execution."paidAt"
      AND payment."actualPayerCompanyId" IS NULL AND payment."actualPayerName" = '公共现金'
      AND account.kind = 'public_cash' AND account."scopeKey" = 'public_cash'
      AND account."companyEntityId" IS NULL
      AND orig."projectId" = claim."projectId"
      AND orig."sourceType" = 'expense_claim_payment_execution'
      AND orig."sourceBusinessId" = execution.id
      AND orig."entryKind" = 'original'
      AND orig."status" = 'confirmed'
      AND orig."actualPayerSubjectKind" = 'public_cash'
      AND orig."actualPayerSubjectId" = 'public_cash'
      AND orig."amountCents" = execution."amountCents";
    IF NOT FOUND THEN
      IF NEW."actualPayerSubjectKind" = 'public_cash' THEN
        RAISE EXCEPTION 'EXPENSE_PUBLIC_CASH_FACT_SOURCE' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END IF;
    IF NOT coalesce(
      NEW."sourceVersion" = 2 AND NEW."entryKind" = 'reversal'
      AND NEW."adjustsFactId" = source.orig_fact_id
      AND NEW."status" = 'confirmed' AND NEW."numericProtocolVersion" = 1
      AND NEW."factKind" = 'downstream_payment' AND NEW."operatingLevel" = 'project'
      AND NEW."evidenceLevel" = 'A' AND NEW."currencyCode" = 'CNY' AND NEW."direction" = 'inflow'
      AND NEW."actualPayerSubjectKind" = 'public_cash' AND NEW."actualPayerSubjectId" = 'public_cash'
      AND NEW."debtorSubjectKind" IS NOT DISTINCT FROM source.orig_debtor_kind
      AND NEW."debtorSubjectId" IS NOT DISTINCT FROM source.orig_debtor_id
      AND NEW."creditorSubjectKind" IS NULL
      AND NEW."approvedPayerSubjectKind" IS NULL AND NEW."costBearingCompanySubjectKind" IS NULL
      AND NEW."payeeSubjectKind" = source.orig_payee_kind
      AND NEW."payeeSubjectId" = source.orig_payee_id
      AND NEW."projectId" = source."projectId" AND NEW."amountCents" = source."amountCents"
      AND NEW."occurredAt" = source."reversedAt" AND NEW."confirmedAt" = source."reversedAt"
      AND NEW."confirmedByUserId" = source."reversedByUserId"
      AND NEW."sourceBusinessCode" = source.code || '/实付冲销/' || source.id
      AND NEW."idempotencyKey" = 'expense_claim_payment_execution:' || source.id || ':reversal'
      AND NEW."basisSnapshot"->>'authority' = 'expense_claim_payment_execution_reversal'
      AND NEW."sourceSnapshot"->>'formalStatus' = 'confirmed'
      AND NEW."sourceSnapshot"->>'claimId' = source.claim_id
      AND NEW."sourceSnapshot"->>'executionId' = source.id
      AND NEW."sourceSnapshot"->>'originalOperatingFactId' = source.orig_fact_id
      AND (
        (source."openingTreatment" = 'included_in_opening'
          AND source."reversalRegistrationId" IS NULL
          AND NEW."sourceSnapshot"->>'openingTreatment' = 'included_in_opening')
        OR (source."openingTreatment" = 'not_included'
          AND source."reversalRegistrationId" IS NOT NULL
          AND NEW."sourceSnapshot"->'openingTreatment' IS NULL
          AND EXISTS (
            SELECT 1 FROM public."FundAccountBalanceRegistration" reg
            WHERE reg.id = source."reversalRegistrationId"
              AND reg."accountId" = source."accountId"
              AND reg.kind = 'expense_payment_reversal'
              AND reg.status = 'confirmed'
          ))
      ), false
    ) THEN
      RAISE EXCEPTION 'EXPENSE_PUBLIC_CASH_FACT_SOURCE' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  -- Branch B: Original public-cash expense payment execution
  SELECT execution.id, execution."paidAt", execution."createdAt", execution."recordedByUserId",
    execution."amountCents", COALESCE(execution."voucherFileId", batch."voucherFileId") AS "voucherFileId",
    claim.id AS claim_id, claim.code,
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
  LEFT JOIN public."ExpenseClaimPaymentBatch" batch ON batch.id = execution."paymentBatchId"
  JOIN public."ExpenseClaim" claim ON claim.id = execution."expenseClaimId"
  JOIN public."RegisteredOperationalPayment" payment ON payment."expenseExecutionId" = execution.id
  JOIN public."RegisteredFundAccount" account ON account.id = payment."accountId"
  WHERE execution.id = NEW."sourceBusinessId"
    AND claim."claimType" IN ('reimbursement', 'incidental_expense')
    AND payment."projectId" = claim."projectId"
    AND payment."originalDebtorCompanyId" IS NOT DISTINCT FROM (
      CASE WHEN claim."costBearingCompanySpecified"
        THEN claim."costBearingCompanyEntityId"
        ELSE claim."companyEntityId"
      END
    )
    AND payment."actorUserId" = execution."recordedByUserId"
    AND payment."amountCents" = execution."amountCents" AND payment."paidAt" = execution."paidAt"
    AND payment."actualPayerCompanyId" IS NULL AND payment."actualPayerName" = '公共现金'
    AND account.kind = 'public_cash' AND account."scopeKey" = 'public_cash'
    AND account."companyEntityId" IS NULL
    AND (
      execution."paymentBatchId" IS NULL
      OR (
        batch."accountId" = payment."accountId"
        AND batch."scopeKey" = 'public_cash'
        AND batch."actualPayerCompanyId" IS NULL
        AND batch."actualPayerName" = '公共现金'
      )
    );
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
    AND (
      (source."originalDebtorCompanyId" IS NULL AND NEW."debtorSubjectKind" IS NULL AND NEW."debtorSubjectId" IS NULL)
      OR (source."originalDebtorCompanyId" IS NOT NULL AND NEW."debtorSubjectKind" = 'participating_company'
        AND NEW."debtorSubjectId" = source."originalDebtorCompanyId")
    )
    AND NEW."creditorSubjectKind" IS NULL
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

REVOKE ALL ON FUNCTION public.jg_validate_expense_public_cash_fact_v1() FROM PUBLIC;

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
  SELECT fact."entryKind",
    coalesce(fact."sourceSnapshot"->>'expenseClaimId', fact."sourceSnapshot"->>'claimId') AS claim_id,
    fact."amountCents",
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
  IF source."entryKind" = 'original' THEN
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
  END IF;
  IF source."entryKind" = 'reversal' THEN
    IF NOT coalesce(
      NEW."numericProtocolVersion" = 1 AND NEW."amountCents" = source."amountCents"
      AND NEW.direction = 'increase'
      AND (
        (source.opening_treatment <> 'included_in_opening'
          AND NEW."impactKind" = 'public_cash_funds_decrease' AND NEW."subjectRole" = 'actual_payer'
          AND NEW."subjectKind" = 'public_cash' AND NEW."subjectId" = 'public_cash'
          AND NEW."sourceImpactKey" = 'public_cash_funds_decrease'
          AND NEW."idempotencyKey" IN (
            'expense_claim_payment_execution:' || NEW."sourceBusinessId" || ':public_cash_funds_decrease',
            'expense_claim_payment_execution:' || NEW."sourceBusinessId" || ':funds'
          ))
        OR
        (NEW."impactKind" = 'payable_decrease' AND NEW."subjectRole" = 'payee'
          AND NEW."subjectKind" = source."payeeSubjectKind" AND NEW."subjectId" = source."payeeSubjectId"
          AND NEW."sourceImpactKey" = 'payable:' || source.claim_id
          AND NEW."idempotencyKey" IN (
            'expense_claim_payment_execution:' || NEW."sourceBusinessId" || ':payable:' || source.claim_id,
            'expense_claim_payment_execution:' || NEW."sourceBusinessId" || ':payable'
          ))
      ), false
    ) THEN
      RAISE EXCEPTION 'EXPENSE_PUBLIC_CASH_IMPACT_SOURCE' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'EXPENSE_PUBLIC_CASH_IMPACT_SOURCE' USING ERRCODE = '23514';
END;
$expense_cash$;

REVOKE ALL ON FUNCTION public.jg_validate_expense_public_cash_impact_v1() FROM PUBLIC;

-- Non-Task16 deployments scoped OperatingImpactEntry CHECK constraints to direction = 'decrease'
-- for public_cash_funds_decrease. Idempotently extend those 3 CHECK constraints to allow
-- direction = 'increase' for expense_claim_payment_execution reversals (which remain strictly
-- guarded by jg_validate_expense_public_cash_impact_v1()).
DO $public_cash_reversal_checks$
DECLARE
  owner_oid oid := current_user::regrole::oid;
  prepared boolean := to_regprocedure('public.jg_registered_payment_cash_impact_guard()') IS NOT NULL;
  target record;
  constraint_expression text;
  constraint_valid boolean;
  reversal_branch CONSTANT text := '"sourceType" = ''expense_claim_payment_execution''
    AND "numericProtocolVersion" = 1 AND "subjectKind" = ''public_cash''
    AND "subjectId" = ''public_cash'' AND "subjectRole" = ''actual_payer''
    AND "impactKind" = ''public_cash_funds_decrease'' AND direction = ''increase''';
BEGIN
  IF prepared THEN
    RETURN;
  END IF;
  FOR target IN SELECT * FROM (VALUES
    ('OperatingImpactEntry', 'OperatingImpactEntry_subject_check'),
    ('OperatingImpactEntry', 'OperatingImpactEntry_supported_subject_check'),
    ('OperatingImpactEntry', 'OperatingImpactEntry_impact_kind_check')
  ) recipe(relation, constraint_name)
  LOOP
    SELECT pg_get_expr(k.conbin, k.conrelid), k.convalidated
      INTO STRICT constraint_expression, constraint_valid
    FROM pg_constraint k
    JOIN pg_class c ON c.oid = k.conrelid
    WHERE c.relnamespace = 'public'::regnamespace
      AND c.relname = target.relation
      AND c.relowner = owner_oid
      AND k.conname = target.constraint_name
      AND k.contype = 'c';
    IF strpos(constraint_expression, '''expense_claim_payment_execution''') > 0
      AND strpos(constraint_expression, '''public_cash_funds_decrease''') > 0
      AND strpos(constraint_expression, 'public_cash_funds_decrease''::text) AND (direction = ''increase''::text)') = 0 THEN
      constraint_expression := '(' || constraint_expression || ') OR (' || reversal_branch || ')';
      EXECUTE format(
        'ALTER TABLE public.%I DROP CONSTRAINT %I, ADD CONSTRAINT %I CHECK (%s)%s',
        target.relation,
        target.constraint_name,
        target.constraint_name,
        constraint_expression,
        CASE WHEN constraint_valid THEN '' ELSE ' NOT VALID' END
      );
    END IF;
  END LOOP;
END;
$public_cash_reversal_checks$;

-- =============================================================================
-- 4. SpotProcurementPayment original debtor freeze (P0-10)
-- =============================================================================
CREATE OR REPLACE FUNCTION public.jg_spot_freeze_original_debtor()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE approval_id TEXT;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF num_nonnulls(NEW."originalDebtorCompanyId",NEW."originalDebtorCompanyName",NEW."originalDebtorApprovalId") <> 0 THEN
      RAISE EXCEPTION 'spot_original_debtor_requires_first_approval';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW."originalDebtorCompanyId",NEW."originalDebtorCompanyName",NEW."originalDebtorApprovalId") IS DISTINCT FROM
     (OLD."originalDebtorCompanyId",OLD."originalDebtorCompanyName",OLD."originalDebtorApprovalId") THEN
    RAISE EXCEPTION 'spot_original_debtor_immutable';
  END IF;

  -- Branch 1: First approval when a company payer was already selected before approval
  IF OLD."approvedAt" IS NULL
    AND OLD."originalDebtorApprovalId" IS NULL
    AND OLD.status = 'approval_pending'
    AND NEW.status = 'approved_pending_payment'
    AND NEW."approvedAt" IS NOT NULL
    AND OLD."paymentType" IS NOT NULL
    AND OLD."factsFrozenAt" IS NOT NULL
    AND OLD."payerCompanyEntityId" IS NOT NULL
    AND nullif(btrim(OLD."payerCompanyNameSnapshot"),'') IS NOT NULL
  THEN
    IF (NEW."payerCompanyEntityId",NEW."payerCompanyNameSnapshot") IS DISTINCT FROM
       (OLD."payerCompanyEntityId",OLD."payerCompanyNameSnapshot") THEN
      RAISE EXCEPTION 'spot_original_debtor_approval_payer_changed';
    END IF;

    SELECT round.id INTO approval_id FROM public."ApprovalInstance" round
    WHERE round."businessType" = 'spot_procurement_payment' AND round."businessId" = NEW.id AND round.status = 'approved'
      AND round.xmin::text = (txid_current() % 4294967296)::text
      AND EXISTS (SELECT 1 FROM public."ApprovalActionLog" action WHERE action."approvalInstanceId" = round.id
        AND action.action = 'approve' AND action."signatureVersionIdSnapshot" IS NOT NULL
        AND action.xmin::text = (txid_current() % 4294967296)::text)
    ORDER BY round."createdAt" DESC, round.id DESC LIMIT 1;
    IF approval_id IS NULL THEN RAISE EXCEPTION 'spot_original_debtor_requires_first_approval'; END IF;

    NEW."originalDebtorCompanyId" := OLD."payerCompanyEntityId";
    NEW."originalDebtorCompanyName" := OLD."payerCompanyNameSnapshot";
    NEW."originalDebtorApprovalId" := approval_id;
    RETURN NEW;
  END IF;

  -- Branch 2: First post-approval unpaid company assignment for payments approved with
  -- payerAccountKind IN ('pending', 'public_cash') (originalDebtor* still NULL).
  -- Once frozen here, OLD."originalDebtorApprovalId" IS NOT NULL and remains immutable forever.
  IF OLD."approvedAt" IS NOT NULL
    AND NEW."approvedAt" IS NOT DISTINCT FROM OLD."approvedAt"
    AND OLD."originalDebtorApprovalId" IS NULL
    AND OLD."originalDebtorCompanyId" IS NULL
    AND OLD.status = 'approved_pending_payment'
    AND NEW.status = 'approved_pending_payment'
    AND OLD."paidAmountCents" = 0
    AND NEW."paidAmountCents" = 0
    AND OLD."paymentType" IS NOT NULL
    AND OLD."factsFrozenAt" IS NOT NULL
    AND NEW."payerAccountKind" = 'company'
    AND NEW."payerCompanyEntityId" IS NOT NULL
    AND nullif(btrim(NEW."payerCompanyNameSnapshot"),'') IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM public."SpotProcurementPaymentExecution" exec_row
      WHERE exec_row."paymentId" = NEW.id AND exec_row."voidedAt" IS NULL
    )
  THEN
    IF NOT EXISTS (
      SELECT 1 FROM public."CompanyEntity" company
      WHERE company.id = NEW."payerCompanyEntityId"
        AND company.name = NEW."payerCompanyNameSnapshot"
    ) THEN
      RAISE EXCEPTION 'spot_original_debtor_requires_valid_company';
    END IF;

    SELECT round.id INTO approval_id FROM public."ApprovalInstance" round
    WHERE round."businessType" = 'spot_procurement_payment' AND round."businessId" = NEW.id AND round.status = 'approved'
      AND EXISTS (SELECT 1 FROM public."ApprovalActionLog" action WHERE action."approvalInstanceId" = round.id
        AND action.action = 'approve' AND action."signatureVersionIdSnapshot" IS NOT NULL)
    ORDER BY round."createdAt" DESC, round.id DESC LIMIT 1;
    IF approval_id IS NULL THEN RAISE EXCEPTION 'spot_original_debtor_requires_first_approval'; END IF;

    NEW."originalDebtorCompanyId" := NEW."payerCompanyEntityId";
    NEW."originalDebtorCompanyName" := NEW."payerCompanyNameSnapshot";
    NEW."originalDebtorApprovalId" := approval_id;
    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.jg_spot_freeze_original_debtor() FROM PUBLIC;

-- =============================================================================
-- 5. Strip any inherited non-owner ACLs from replaced trigger functions
-- =============================================================================
DO $acl_cleanup$
DECLARE
  owner_oid oid := current_user::regrole::oid;
  target record;
BEGIN
  FOR target IN
    SELECT p.oid::regprocedure::text AS routine, acl.grantee
    FROM pg_catalog.pg_proc p
    CROSS JOIN LATERAL pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) acl
    WHERE p.oid IN (
      'public.jg_registered_operational_payment_conservation()'::regprocedure,
      'public.jg_finish_expense_public_cash_voucher()'::regprocedure,
      'public.jg_finish_expense_public_cash_batch_voucher()'::regprocedure,
      'public.jg_validate_expense_public_cash_fact_v1()'::regprocedure,
      'public.jg_validate_expense_public_cash_impact_v1()'::regprocedure,
      'public.jg_spot_freeze_original_debtor()'::regprocedure
    )
      AND acl.grantee <> owner_oid
  LOOP
    EXECUTE format(
      'REVOKE ALL ON FUNCTION %s FROM %s',
      target.routine,
      CASE WHEN target.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(target.grantee)) END
    );
  END LOOP;
END;
$acl_cleanup$;

COMMIT;
