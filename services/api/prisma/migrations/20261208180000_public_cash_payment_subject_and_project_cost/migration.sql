-- Batch 1: Include public cash as a first-class payment subject across expense claims,
-- general procurement payments, and spot procurement payments; allow project-borne
-- costs without forcing a single company entity; and allow spot procurement payments
-- and non-project daily expense claims to execute via registered accounts cleanly.
BEGIN;

ALTER TABLE public."ExpenseClaim"
  ALTER COLUMN "companyEntityId" DROP NOT NULL,
  ALTER COLUMN "companyEntityNameSnapshot" DROP NOT NULL,
  DROP CONSTRAINT IF EXISTS "ExpenseClaim_company_entity_required_check",
  ADD CONSTRAINT "ExpenseClaim_company_entity_required_check" CHECK (
    (
      ("companyEntityId" IS NULL AND "companyEntityNameSnapshot" IS NULL)
      OR ("companyEntityId" IS NOT NULL AND "companyEntityNameSnapshot" IS NOT NULL AND btrim("companyEntityNameSnapshot") <> '')
    )
    AND (
      "claimType" = 'loan'
      OR "projectId" IS NOT NULL
      OR "paymentSubject" IN ('public_cash', 'pending')
      OR ("companyEntityId" IS NOT NULL AND "companyEntityNameSnapshot" IS NOT NULL AND btrim("companyEntityNameSnapshot") <> '')
    )
  ),
  DROP CONSTRAINT IF EXISTS "ExpenseClaim_cost_bearing_company_check",
  ADD CONSTRAINT "ExpenseClaim_cost_bearing_company_check" CHECK (
    ("costBearingCompanySpecified" AND "projectId" IS NOT NULL AND "claimType" IN ('reimbursement', 'incidental_expense')
      AND ("costBearingCompanyEntityId" IS NULL OR ("actualPurchaseBatchId" IS NULL AND "generalProcurementId" IS NULL)))
    OR (NOT "costBearingCompanySpecified" AND "costBearingCompanyEntityId" IS NULL)
  );

CREATE OR REPLACE FUNCTION public.jg_expense_cost_bearing_company_frozen()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF (OLD.status <> 'draft' OR NEW.status <> 'draft') AND (
    NEW."costBearingCompanySpecified" IS DISTINCT FROM OLD."costBearingCompanySpecified"
    OR NEW."costBearingCompanyEntityId" IS DISTINCT FROM OLD."costBearingCompanyEntityId"
  ) THEN
    -- Allow controlled retroactive release from a legacy company-borne project claim
    -- to project-borne (costBearingCompanySpecified = true, costBearingCompanyEntityId IS NULL)
    -- while still unpaid (approved_pending_payment, fundedAmountCents = 0) with full
    -- payment-subject adjustment audit metadata (e.g. BX-20261208-004).
    IF NOT (
      OLD.status = 'approved_pending_payment'
      AND NEW.status = 'approved_pending_payment'
      AND OLD."fundedAmountCents" = 0
      AND NEW."fundedAmountCents" = 0
      AND OLD."projectId" IS NOT NULL
      AND NEW."projectId" IS NOT DISTINCT FROM OLD."projectId"
      AND OLD."claimType" IN ('reimbursement', 'incidental_expense')
      AND NEW."costBearingCompanySpecified" IS TRUE
      AND NEW."costBearingCompanyEntityId" IS NULL
      AND NEW."paymentSubjectAdjustedAt" IS NOT NULL
      AND NEW."paymentSubjectAdjustedByUserId" IS NOT NULL
      AND nullif(btrim(NEW."paymentSubjectAdjustmentReason"), '') IS NOT NULL
    ) THEN
      RAISE EXCEPTION 'expense cost bearing company is frozen after submission' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

CREATE OR REPLACE FUNCTION public."guard_general_procurement_payment"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  source public."GeneralProcurement"%ROWTYPE;
  batch public."ActualPurchaseBatch"%ROWTYPE;
  reserved BIGINT;
  batch_used NUMERIC;
  batch_refunded NUMERIC;
  next_exposure NUMERIC;
  previous_exposure NUMERIC := 0;
  active_claims CONSTANT TEXT[] := ARRAY['approval_pending','approved_pending_payment','partially_paid','paid','offset_completed'];
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW."generalProcurementId", NEW."generalProcurementRequestKey", NEW."generalProcurementFingerprint") IS DISTINCT FROM (OLD."generalProcurementId", OLD."generalProcurementRequestKey", OLD."generalProcurementFingerprint") THEN
    RAISE EXCEPTION 'procurement payment source is immutable' USING ERRCODE = '23514';
  END IF;
  IF NEW."generalProcurementId" IS NULL THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND NEW."actualPurchaseBatchId" IS DISTINCT FROM OLD."actualPurchaseBatchId" THEN
    RAISE EXCEPTION 'procurement payment batch is immutable' USING ERRCODE = '23514';
  END IF;
  IF NEW."actualPurchaseBatchId" IS NOT NULL THEN
    SELECT * INTO batch FROM public."ActualPurchaseBatch" WHERE "id" = NEW."actualPurchaseBatchId" FOR UPDATE;
    SELECT * INTO source FROM public."GeneralProcurement" WHERE "id" = NEW."generalProcurementId" FOR KEY SHARE;
    IF batch."kind" IS DISTINCT FROM 'general' OR batch."procurementId" IS DISTINCT FROM source."id"
      OR batch."status" = 'voided'
      OR source."requestProtocolVersion" IS DISTINCT FROM 2
      OR source."status" IS DISTINCT FROM 'approved_pending_procurement'
      OR NEW."claimType" IS DISTINCT FROM 'incidental_expense'
      OR NEW."projectId" IS DISTINCT FROM source."projectId"
      OR NEW."projectId" IS DISTINCT FROM batch."projectId"
      OR (batch."companyEntityId" IS NOT NULL AND NEW."companyEntityId" IS NOT NULL AND NEW."companyEntityId" IS DISTINCT FROM batch."companyEntityId")
      OR NEW."incidentalExpenseCategory" IS DISTINCT FROM ('procurement_' || source."category")
      OR nullif(btrim(NEW."generalProcurementRequestKey"),'') IS NULL
      OR NOT coalesce(NEW."generalProcurementFingerprint" ~ '^[a-f0-9]{64}$',false)
    THEN
      RAISE EXCEPTION 'procurement payment batch source mismatch' USING ERRCODE = '23514';
    END IF;

    next_exposure := NEW."fundedAmountCents" + CASE WHEN NEW."status" = ANY(active_claims)
      THEN greatest(NEW."requestedAmountCents" - NEW."fundedAmountCents",0) ELSE 0 END;
    IF TG_OP = 'UPDATE' THEN
      previous_exposure := OLD."fundedAmountCents" + CASE WHEN OLD."status" = ANY(active_claims)
        THEN greatest(OLD."requestedAmountCents" - OLD."fundedAmountCents",0) ELSE 0 END;
    END IF;
    IF next_exposure > previous_exposure THEN
      SELECT coalesce(sum(c."fundedAmountCents" + CASE WHEN c."status" = ANY(active_claims)
        THEN greatest(c."requestedAmountCents" - c."fundedAmountCents",0) ELSE 0 END),0)
      INTO batch_used FROM public."ExpenseClaim" c
      WHERE c."actualPurchaseBatchId" = batch."id" AND c."id" <> NEW."id";
      SELECT coalesce(sum(r."amountCents"),0) INTO batch_refunded
      FROM public."PaymentExecutionRefund" r
      JOIN public."ExpenseClaimPaymentExecution" e ON e."id" = r."expenseClaimPaymentExecutionId"
      JOIN public."ExpenseClaim" c ON c."id" = e."expenseClaimId"
      WHERE r."executionType" = 'expense_claim_payment_execution' AND c."actualPurchaseBatchId" = batch."id";
      IF batch_used + next_exposure - batch_refunded > batch."effectiveTotalAmountCents" THEN
        RAISE EXCEPTION 'procurement payment exceeds actual purchase batch amount' USING ERRCODE = '23514';
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  SELECT * INTO source FROM "GeneralProcurement" WHERE "id" = NEW."generalProcurementId" FOR UPDATE;
  IF source."status" IS DISTINCT FROM 'archived' OR NEW."projectId" IS DISTINCT FROM source."projectId"
    OR (source."companyEntityId" IS NOT NULL AND NEW."companyEntityId" IS NOT NULL AND NEW."companyEntityId" IS DISTINCT FROM source."companyEntityId")
    OR NEW."incidentalExpenseCategory" IS DISTINCT FROM ('procurement_' || source."category") THEN
    RAISE EXCEPTION 'procurement payment source mismatch' USING ERRCODE = '23514';
  END IF;
  SELECT COALESCE(SUM("requestedAmountCents"),0) INTO reserved FROM "ExpenseClaim" WHERE "generalProcurementId" = source."id" AND "id" <> NEW."id" AND "status" <> 'rejected';
  IF NEW."status" <> 'rejected' AND reserved + NEW."requestedAmountCents" > source."requestedAmountCents" THEN
    RAISE EXCEPTION 'procurement payment exceeds approved amount' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

ALTER TABLE public."SpotProcurementPayment"
  ADD COLUMN IF NOT EXISTS "payerAccountKind" TEXT;

ALTER TABLE public."SpotProcurementPayment"
  DROP CONSTRAINT IF EXISTS "SpotProcurementPayment_payerAccountKind_check";

ALTER TABLE public."SpotProcurementPayment"
  ADD CONSTRAINT "SpotProcurementPayment_payerAccountKind_check"
  CHECK ("payerAccountKind" IS NULL OR "payerAccountKind" IN ('company', 'public_cash', 'pending'));

ALTER TABLE public."RegisteredOperationalPayment"
  ALTER COLUMN "projectId" DROP NOT NULL,
  ALTER COLUMN "originalDebtorCompanyId" DROP NOT NULL,
  DROP CONSTRAINT IF EXISTS "RegisteredOperationalPayment_public_cash_payer",
  ADD CONSTRAINT "RegisteredOperationalPayment_public_cash_payer" CHECK (
    "actualPayerCompanyId" IS NOT NULL OR (
      ("expenseExecutionId" IS NOT NULL OR "spotExecutionId" IS NOT NULL)
      AND "actualPayerName" = '公共现金'
    )
  );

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

-- Allow project-borne expense claims (where companyEntityId IS NULL and
-- originalDebtorCompanyId IS NULL) to post public_cash operating facts.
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
    ), false
  ) THEN
    RAISE EXCEPTION 'EXPENSE_PUBLIC_CASH_FACT_SOURCE' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$expense_cash$;

-- Validate public_cash payer facts & impacts posted for spot procurement payment executions.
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
    operational.id AS operational_payment_id, operational."originalDebtorCompanyId"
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
REVOKE ALL ON FUNCTION public.jg_validate_spot_public_cash_fact_v1() FROM PUBLIC;
DROP TRIGGER IF EXISTS "OperatingFact_spot_public_cash_source" ON public."OperatingFact";
CREATE TRIGGER "OperatingFact_spot_public_cash_source"
  BEFORE INSERT ON public."OperatingFact" FOR EACH ROW
  WHEN (NEW."sourceType" = 'spot_procurement_payment_execution')
  EXECUTE FUNCTION public.jg_validate_spot_public_cash_fact_v1();

CREATE OR REPLACE FUNCTION public.jg_validate_spot_public_cash_impact_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $spot_cash$
DECLARE source record;
BEGIN
  IF TG_RELID <> 'public."OperatingImpactEntry"'::regclass OR TG_OP <> 'INSERT'
    OR current_setting('session_replication_role') <> 'origin' THEN
    RAISE EXCEPTION 'SPOT_PUBLIC_CASH_IMPACT_TRIGGER_SCOPE' USING ERRCODE = '42501';
  END IF;
  IF NEW."sourceType" IS DISTINCT FROM 'spot_procurement_payment_execution' THEN
    RAISE EXCEPTION 'SPOT_PUBLIC_CASH_IMPACT_TRIGGER_SCOPE' USING ERRCODE = '42501';
  END IF;
  SELECT fact."amountCents"
  INTO source
  FROM public."OperatingFact" fact
  WHERE fact.id = NEW."factId" AND fact."projectId" = NEW."projectId"
    AND fact."sourceType" = NEW."sourceType" AND fact."sourceBusinessId" = NEW."sourceBusinessId"
    AND fact."actualPayerSubjectKind" = 'public_cash' AND fact."actualPayerSubjectId" = 'public_cash';
  IF NOT FOUND THEN
    IF NEW."subjectKind" = 'public_cash' OR NEW."impactKind" = 'public_cash_funds_decrease' THEN
      RAISE EXCEPTION 'SPOT_PUBLIC_CASH_IMPACT_SOURCE' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NOT coalesce(
    NEW."numericProtocolVersion" = 1 AND NEW."amountCents" = source."amountCents"
    AND NEW.direction = 'decrease'
    AND NEW."impactKind" = 'public_cash_funds_decrease'
    AND NEW."subjectRole" = 'actual_payer'
    AND NEW."subjectKind" = 'public_cash' AND NEW."subjectId" = 'public_cash'
    AND NEW."sourceImpactKey" = 'public_cash_funds_decrease'
    AND NEW."idempotencyKey" = 'spot_procurement_payment_execution:' || NEW."sourceBusinessId" || ':funds', false
  ) THEN
    RAISE EXCEPTION 'SPOT_PUBLIC_CASH_IMPACT_SOURCE' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$spot_cash$;
REVOKE ALL ON FUNCTION public.jg_validate_spot_public_cash_impact_v1() FROM PUBLIC;
DROP TRIGGER IF EXISTS "OperatingImpactEntry_spot_public_cash_source" ON public."OperatingImpactEntry";
CREATE TRIGGER "OperatingImpactEntry_spot_public_cash_source"
  BEFORE INSERT ON public."OperatingImpactEntry" FOR EACH ROW
  WHEN (NEW."sourceType" = 'spot_procurement_payment_execution')
  EXECUTE FUNCTION public.jg_validate_spot_public_cash_impact_v1();

-- Extend OperatingFact / OperatingImpactEntry validation & check constraints to allow:
-- 1) project-borne expense claims (including general-procurement / actual-purchase-batch linked ones)
-- 2) spot_procurement_payment_execution paid by public_cash (matching expense_claim_payment_execution)
DO $spot_cash_and_cost$
DECLARE
  owner_oid oid := current_user::regrole::oid;
  registered_fact oid := to_regprocedure('public.jg_registered_payment_fact_guard()');
  registered_impact oid := to_regprocedure('public.jg_registered_payment_cash_impact_guard()');
  prepared boolean := registered_fact IS NOT NULL AND registered_impact IS NOT NULL;
  current_body text;
  definition text;
  next_body text;
  target record;
  constraint_expression text;
  constraint_valid boolean;
  old_linked_clause CONSTANT text := $old_linked$AND expense."voidedAt" IS NULL AND expense."actualPurchaseBatchId" IS NULL
          AND expense."generalProcurementId" IS NULL$old_linked$;
  new_linked_clause CONSTANT text := $new_linked$AND expense."voidedAt" IS NULL$new_linked$;
  old_fact_cash CONSTANT text := $old_fc$NEW."sourceType" = 'expense_claim_payment_execution' AND candidate_subject->>'role' = 'actualPayer'$old_fc$;
  new_fact_cash CONSTANT text := $new_fc$NEW."sourceType" IN ('expense_claim_payment_execution', 'spot_procurement_payment_execution') AND candidate_subject->>'role' = 'actualPayer'$new_fc$;
  old_impact_cash CONSTANT text := $old_ic$NEW."sourceType" = 'expense_claim_payment_execution' AND NEW."subjectKind" = 'public_cash'$old_ic$;
  new_impact_cash CONSTANT text := $new_ic$NEW."sourceType" IN ('expense_claim_payment_execution', 'spot_procurement_payment_execution') AND NEW."subjectKind" = 'public_cash'$new_ic$;
  old_adapter_clause CONSTANT text := $old_ad$AND NEW."sourceType" <> 'expense_claim_payment_execution'$old_ad$;
  new_adapter_clause CONSTANT text := $new_ad$AND NEW."sourceType" NOT IN ('expense_claim_payment_execution', 'spot_procurement_payment_execution')$new_ad$;
  scoped_spot_impact CONSTANT text := '"sourceType" = ''spot_procurement_payment_execution''
    AND "numericProtocolVersion" = 1 AND "subjectKind" = ''public_cash''
    AND "subjectId" = ''public_cash'' AND "subjectRole" = ''actual_payer''
    AND "impactKind" = ''public_cash_funds_decrease'' AND direction = ''decrease''';
BEGIN
  -- 1. Update validateOperatingFactReferences() for project-borne linked claims and (non-prepared) spot public_cash
  SELECT p.prosrc, pg_get_functiondef(p.oid) INTO STRICT current_body, definition
  FROM pg_proc p
  WHERE p.oid = 'public."validateOperatingFactReferences"()'::regprocedure AND p.proowner = owner_oid;
  next_body := current_body;
  IF strpos(next_body, old_linked_clause) > 0 THEN
    next_body := replace(next_body, old_linked_clause, new_linked_clause);
  END IF;
  IF NOT prepared AND strpos(next_body, old_fact_cash) > 0 THEN
    next_body := replace(next_body, old_fact_cash, new_fact_cash);
  END IF;
  IF next_body IS DISTINCT FROM current_body THEN
    EXECUTE replace(definition, current_body, next_body);
  END IF;

  -- 2. Update validateOperatingImpactEntryReferences() or Task16 adapter guards for spot public_cash
  IF prepared THEN
    FOR target IN
      SELECT oid FROM pg_proc WHERE oid IN (registered_fact, registered_impact) AND proowner = owner_oid
    LOOP
      SELECT p.prosrc, pg_get_functiondef(p.oid) INTO STRICT current_body, definition
      FROM pg_proc p WHERE p.oid = target.oid;
      IF strpos(current_body, old_adapter_clause) > 0 THEN
        next_body := replace(current_body, old_adapter_clause, new_adapter_clause);
        EXECUTE replace(definition, current_body, next_body);
      END IF;
    END LOOP;
  ELSE
    SELECT p.prosrc, pg_get_functiondef(p.oid) INTO STRICT current_body, definition
    FROM pg_proc p
    WHERE p.oid = 'public."validateOperatingImpactEntryReferences"()'::regprocedure AND p.proowner = owner_oid;
    IF strpos(current_body, old_impact_cash) > 0 THEN
      next_body := replace(current_body, old_impact_cash, new_impact_cash);
      EXECUTE replace(definition, current_body, next_body);
    END IF;

    -- 3. Update the 5 CHECK constraints on OperatingFact / OperatingImpactEntry for spot public_cash
    FOR target IN SELECT * FROM (VALUES
      ('OperatingFact', 'OperatingFact_subject_kind_check'),
      ('OperatingFact', 'OperatingFact_supported_subject_check'),
      ('OperatingImpactEntry', 'OperatingImpactEntry_subject_check'),
      ('OperatingImpactEntry', 'OperatingImpactEntry_supported_subject_check'),
      ('OperatingImpactEntry', 'OperatingImpactEntry_impact_kind_check')
    ) recipe(relation, constraint_name)
    LOOP
      SELECT pg_get_expr(k.conbin, k.conrelid), k.convalidated INTO STRICT constraint_expression, constraint_valid
      FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid
      WHERE c.relnamespace = 'public'::regnamespace AND c.relname = target.relation
        AND c.relowner = owner_oid AND k.conname = target.constraint_name AND k.contype = 'c';
      IF strpos(constraint_expression, '''spot_procurement_payment_execution''') <> 0 THEN
        CONTINUE;
      END IF;
      IF target.relation = 'OperatingFact' THEN
        IF strpos(constraint_expression, '"sourceType" = ''expense_claim_payment_execution''::text') > 0 THEN
          constraint_expression := replace(
            constraint_expression,
            '"sourceType" = ''expense_claim_payment_execution''::text',
            '"sourceType" = ANY (ARRAY[''expense_claim_payment_execution''::text, ''spot_procurement_payment_execution''::text])'
          );
        ELSIF strpos(constraint_expression, '"sourceType" = ''expense_claim_payment_execution''') > 0 THEN
          constraint_expression := replace(
            constraint_expression,
            '"sourceType" = ''expense_claim_payment_execution''',
            '"sourceType" = ANY (ARRAY[''expense_claim_payment_execution''::text, ''spot_procurement_payment_execution''::text])'
          );
        ELSE
          RAISE EXCEPTION 'SPOT_PUBLIC_CASH_FACT_CONSTRAINT_PREIMAGE' USING ERRCODE = '55000';
        END IF;
      ELSE
        constraint_expression := '(' || constraint_expression || ') OR (' || scoped_spot_impact || ')';
      END IF;
      EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT %I, ADD CONSTRAINT %I CHECK (%s)%s',
        target.relation, target.constraint_name, target.constraint_name, constraint_expression,
        CASE WHEN constraint_valid THEN '' ELSE ' NOT VALID' END);
    END LOOP;
  END IF;

  -- Strip non-owner default ACLs on the two new trigger functions
  FOR target IN
    SELECT p.oid::regprocedure::text AS routine, acl.grantee FROM pg_proc p
    CROSS JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl
    WHERE p.oid IN (
      'public.jg_validate_spot_public_cash_fact_v1()'::regprocedure,
      'public.jg_validate_spot_public_cash_impact_v1()'::regprocedure
    ) AND acl.grantee <> owner_oid
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %s', target.routine,
      CASE WHEN target.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(target.grantee)) END);
  END LOOP;
END;
$spot_cash_and_cost$;

COMMIT;
