-- Batch 1: Include public cash as a first-class payment subject across expense claims,
-- general procurement payments, and spot procurement payments; allow project-borne
-- costs without forcing a single company entity; and allow spot procurement payments
-- and non-project daily expense claims to execute via registered accounts cleanly.
BEGIN;

ALTER TABLE public."ExpenseClaim"
  ALTER COLUMN "companyEntityId" DROP NOT NULL,
  ALTER COLUMN "companyEntityNameSnapshot" DROP NOT NULL;

ALTER TABLE public."SpotProcurementPayment"
  ADD COLUMN IF NOT EXISTS "payerAccountKind" TEXT;

ALTER TABLE public."SpotProcurementPayment"
  DROP CONSTRAINT IF EXISTS "SpotProcurementPayment_payerAccountKind_check";

ALTER TABLE public."SpotProcurementPayment"
  ADD CONSTRAINT "SpotProcurementPayment_payerAccountKind_check"
  CHECK ("payerAccountKind" IS NULL OR "payerAccountKind" IN ('company', 'public_cash', 'pending'));

ALTER TABLE public."RegisteredOperationalPayment"
  ALTER COLUMN "projectId" DROP NOT NULL,
  ALTER COLUMN "originalDebtorCompanyId" DROP NOT NULL;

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
  SELECT * INTO STRICT snapshot FROM public."FundAccountBalanceRegistration" WHERE id = fact."registrationId";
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
  IF snapshot.kind <> 'operational_payment' OR snapshot."accountId" <> fact."accountId" OR prior."accountId" <> fact."accountId"
    OR snapshot."previousRegistrationId" IS DISTINCT FROM prior.id OR prior."balanceYuan" IS NULL
    OR ((fact."paidAt" + interval '8 hours')::date)::text <= prior."asOfDate"
    OR snapshot."balanceYuan" <> prior."balanceYuan" - fact."amountCents"::numeric / 100
    OR snapshot."coveredExecutionIds" IS DISTINCT FROM prior."coveredExecutionIds" OR snapshot."asOfDate" IS DISTINCT FROM prior."asOfDate"
    OR snapshot."createdByUserId" IS DISTINCT FROM fact."actorUserId" OR snapshot."confirmedByUserId" IS DISTINCT FROM fact."actorUserId"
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
    OR fact."amountCents" <> (SELECT coalesce(sum(line."amountCents"), 0) FROM public."RegisteredOperationalPaymentAllocation" line WHERE line."paymentId" = fact.id)
    OR EXISTS (SELECT 1 FROM public."ProjectFundingAllocation" legacy WHERE legacy."executionId" = execution_id AND legacy."executionType" = execution_type)
  THEN
    RAISE EXCEPTION 'registered operational payment requires exactly one balanced funding debit';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public."RegisteredOperationalPaymentAllocation" line
    JOIN public."FundAccountSourceBatch" batch ON batch.id = line."sourceBatchId"
    WHERE line."paymentId" = fact.id AND (
      batch."registrationId" <> prior.id OR NOT (
        (fact."projectId" IS NOT NULL AND batch."projectStatus" = 'project' AND batch."projectId" IS NOT DISTINCT FROM fact."projectId")
        OR (batch."projectStatus" = 'pending' AND fact."actualPayerCompanyId" IS NULL)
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
      AND payment."originalDebtorCompanyId" IS NOT DISTINCT FROM claim."companyEntityId"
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

CREATE OR REPLACE FUNCTION public.jg_record_expense_public_cash_voucher(
  p_claim text, p_actor text, p_amount bigint, p_paid_at timestamp, p_method text, p_file text,
  p_note text, p_previous_registration text, p_secret text
)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $cash_voucher$
DECLARE
  new_execution_id text := gen_random_uuid()::text;
  secret_hash text;
  claim_row record;
  amount_refunded numeric;
BEGIN
  SELECT "secretHash" INTO secret_hash FROM public."OperatingLedgerWriteSecret" WHERE id = 1;
  IF pg_trigger_depth() <> 0 OR current_setting('session_replication_role') <> 'origin'
    OR (session_user <> current_user AND has_schema_privilege(session_user, 'public', 'CREATE'))
    OR secret_hash IS NULL OR p_secret IS NULL
    OR public.crypt(p_secret, secret_hash) IS DISTINCT FROM secret_hash THEN
    RAISE EXCEPTION 'EXPENSE_PUBLIC_CASH_VOUCHER_AUTHORITY' USING ERRCODE = '42501';
  END IF;

  SELECT claim.id, claim."companyPayableAmountCents", claim."fundedAmountCents" INTO claim_row
  FROM public."ExpenseClaim" claim
  JOIN public."ApprovalInstance" approval ON approval.id = claim."approvalInstanceId"
    AND approval."businessId" = claim.id AND approval."businessType" = 'expense_claim'
    AND approval."flowType" = 'expense_claim.approve' AND approval.status = 'approved'
  WHERE claim.id = p_claim
    AND claim."approvedAt" IS NOT NULL AND claim."voidedAt" IS NULL
    AND claim."claimType" IN ('reimbursement', 'incidental_expense')
    AND claim.status IN ('approved_pending_payment', 'partially_paid')
  FOR UPDATE OF claim;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'EXPENSE_PUBLIC_CASH_VOUCHER_CLAIM' USING ERRCODE = '23514';
  END IF;

  SELECT coalesce(sum(refund."amountCents"), 0) INTO amount_refunded
  FROM public."PaymentExecutionRefund" refund
  JOIN public."ExpenseClaimPaymentExecution" execution ON execution.id = refund."expenseClaimPaymentExecutionId"
  WHERE refund."executionType" = 'expense_claim_payment_execution' AND execution."expenseClaimId" = p_claim;
  IF p_amount IS NULL OR p_amount <= 0 OR p_paid_at IS NULL
    OR p_paid_at > (clock_timestamp() AT TIME ZONE 'UTC')
    OR nullif(btrim(p_method), '') IS NULL OR nullif(btrim(p_previous_registration), '') IS NULL
    OR claim_row."companyPayableAmountCents" < 0 OR claim_row."fundedAmountCents" < 0
    OR amount_refunded < 0 OR amount_refunded > claim_row."fundedAmountCents"
    OR p_amount > claim_row."companyPayableAmountCents" - claim_row."fundedAmountCents" + amount_refunded THEN
    RAISE EXCEPTION 'EXPENSE_PUBLIC_CASH_VOUCHER_CLAIM' USING ERRCODE = '23514';
  END IF;

  IF NOT EXISTS (
    SELECT FROM public."RegisteredFundAccount" account
    JOIN public."PublicCashCustody" custody ON custody."accountId" = account.id
    JOIN public."User" keeper ON keeper.id = custody."currentCustodianId" AND keeper."isActive"
    JOIN public."UserPosition" assignment ON assignment."userId" = keeper.id AND assignment."projectId" IS NULL
    JOIN public."Position" position ON position.id = assignment."positionId" AND position.key = 'comprehensive_director'
    WHERE account.kind = 'public_cash' AND account."scopeKey" = 'public_cash'
      AND account."companyEntityId" IS NULL AND keeper.id = p_actor
  ) THEN
    RAISE EXCEPTION 'EXPENSE_PUBLIC_CASH_VOUCHER_KEEPER' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_advisory_xact_lock(190731, 13);
  PERFORM FROM public."FileObject" file
  WHERE file.id = p_file AND file."uploadedByUserId" = p_actor AND file."storageStatus" = 'active'
  FOR UPDATE OF file;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'EXPENSE_PUBLIC_CASH_VOUCHER_FILE' USING ERRCODE = '23514';
  END IF;

  IF EXISTS (SELECT FROM public."SpotProcurementPaymentArchiveFile" archive WHERE archive."fileId" = p_file)
    OR EXISTS (SELECT FROM public."InvoiceEvidenceRepairResolution" repair WHERE repair."replacementFileId" = p_file)
    OR EXISTS (
      SELECT FROM public."ContractSignedChange" change
      JOIN public."ContractFormalFile" formal ON formal.id = change."appendixFormalFileId"
      WHERE formal."fileId" = p_file
    ) THEN
    RAISE EXCEPTION 'EXPENSE_PUBLIC_CASH_VOUCHER_COLLISION'
      USING ERRCODE = 'P0A24';
  END IF;

  INSERT INTO public.jg_expense_public_cash_voucher_witness (execution_id, previous_registration_id, transaction_id)
  VALUES (new_execution_id, p_previous_registration, txid_current());
  INSERT INTO public."ExpenseClaimPaymentExecution" (
    id, "expenseClaimId", "amountCents", "paidAt", "paymentMethod", "voucherFileId", "recordedByUserId", note
  ) VALUES (new_execution_id, p_claim, p_amount, p_paid_at, p_method, p_file, p_actor, p_note);
  RETURN new_execution_id;
END;
$cash_voucher$;

COMMIT;
