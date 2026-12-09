-- #635: Offline-approved and already-paid non-contract voucher backfill records
-- Supports both public_cash and company accounts, pre-opening (included_in_opening,
-- non-deducting) and post-opening (post_opening_deduct, atomic balance & source-batch debit),
-- employee loan offset states (none / partial / full), dual-track custody/review governance,
-- and immutable one-time reversal restoring exact fund balance, source batches, and loan balance.

BEGIN;

CREATE TABLE public."OfflinePaidBackfillRecord" (
  "id" TEXT PRIMARY KEY,
  "code" TEXT NOT NULL UNIQUE,
  "status" TEXT NOT NULL,
  "businessType" TEXT NOT NULL,
  "accountId" TEXT NOT NULL REFERENCES public."RegisteredFundAccount"("id") ON DELETE RESTRICT,
  "scopeKey" TEXT NOT NULL,
  "accountKind" TEXT NOT NULL,
  "accountNameSnapshot" TEXT NOT NULL,
  "companyEntityId" TEXT REFERENCES public."CompanyEntity"("id") ON DELETE RESTRICT,
  "openingTreatment" TEXT NOT NULL,
  "paidOn" TEXT NOT NULL CHECK ("paidOn" ~ '^\d{4}-\d{2}-\d{2}$'),
  "paidAmountCents" BIGINT NOT NULL CHECK ("paidAmountCents" > 0),
  "projectId" TEXT REFERENCES public."Project"("id") ON DELETE RESTRICT,
  "projectNameSnapshot" TEXT,
  "expenseCategory" TEXT,
  "costCategoryCode" TEXT,
  "payeeName" TEXT NOT NULL CHECK (length(btrim("payeeName")) > 0),
  "loanBorrowerUserId" TEXT REFERENCES public."User"("id") ON DELETE RESTRICT,
  "loanOffsetStatus" TEXT,
  "loanOffsetAmountCents" BIGINT NOT NULL DEFAULT 0,
  "loanRepaidAmountCents" BIGINT NOT NULL DEFAULT 0,
  "remainingLoanAmountCents" BIGINT NOT NULL DEFAULT 0,
  "summary" TEXT NOT NULL CHECK (length(btrim("summary")) > 0),
  "reason" TEXT NOT NULL CHECK (length(btrim("reason")) > 0),
  "offlineDocumentNo" TEXT,
  "note" TEXT,
  "combinedApprovalAndPaymentProof" BOOLEAN NOT NULL DEFAULT false,
  "approvalProofFileId" TEXT NOT NULL REFERENCES public."FileObject"("id") ON DELETE RESTRICT,
  "paymentVoucherFileId" TEXT REFERENCES public."FileObject"("id") ON DELETE RESTRICT,
  "invoiceFileId" TEXT REFERENCES public."FileObject"("id") ON DELETE RESTRICT,
  "repaymentVoucherFileId" TEXT REFERENCES public."FileObject"("id") ON DELETE RESTRICT,
  "plannedSourceAllocations" JSONB,
  "paymentRegistrationId" TEXT UNIQUE REFERENCES public."FundAccountBalanceRegistration"("id") ON DELETE RESTRICT,
  "loanEntryId" TEXT UNIQUE,
  "createdByUserId" TEXT NOT NULL REFERENCES public."User"("id") ON DELETE RESTRICT,
  "createdByNameSnapshot" TEXT NOT NULL,
  "createdByRoleKey" TEXT NOT NULL,
  "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "confirmedAt" TIMESTAMP(3),
  "confirmedByUserId" TEXT REFERENCES public."User"("id") ON DELETE RESTRICT,
  "confirmedByNameSnapshot" TEXT,
  "reviewNote" TEXT,
  "selfReviewReason" TEXT,
  "returnedAt" TIMESTAMP(3),
  "returnedByUserId" TEXT REFERENCES public."User"("id") ON DELETE RESTRICT,
  "returnedByNameSnapshot" TEXT,
  "returnReason" TEXT,
  "reversedAt" TIMESTAMP(3),
  "reversedByUserId" TEXT REFERENCES public."User"("id") ON DELETE RESTRICT,
  "reversedByNameSnapshot" TEXT,
  "reversalReason" TEXT,
  "reversalRegistrationId" TEXT UNIQUE REFERENCES public."FundAccountBalanceRegistration"("id") ON DELETE RESTRICT,
  "reversalLoanEntryId" TEXT UNIQUE,
  "reversalIdempotencyKey" TEXT UNIQUE,
  "idempotencyKey" TEXT NOT NULL UNIQUE,
  "payloadFingerprint" TEXT NOT NULL CHECK ("payloadFingerprint" ~ '^[a-f0-9]{64}$'),
  "revision" INTEGER NOT NULL DEFAULT 1 CHECK ("revision" > 0),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "OfflinePaidBackfillRecord_status_check" CHECK (
    "status" IN ('pending_review', 'returned', 'confirmed', 'reversed')
  ),
  CONSTRAINT "OfflinePaidBackfillRecord_businessType_check" CHECK (
    "businessType" IN ('expense_reimbursement', 'incidental_expense', 'spot_procurement_payment', 'employee_loan')
  ),
  CONSTRAINT "OfflinePaidBackfillRecord_account_scope_check" CHECK (
    ("accountKind" = 'public_cash' AND "scopeKey" = 'public_cash' AND "companyEntityId" IS NULL)
    OR ("accountKind" = 'company' AND "companyEntityId" IS NOT NULL AND "scopeKey" = 'company:' || "companyEntityId")
  ),
  CONSTRAINT "OfflinePaidBackfillRecord_openingTreatment_check" CHECK (
    "openingTreatment" IN ('post_opening_deduct', 'included_in_opening')
  ),
  CONSTRAINT "OfflinePaidBackfillRecord_proof_tuple_check" CHECK (
    ("combinedApprovalAndPaymentProof" = true AND "paymentVoucherFileId" IS NULL)
    OR ("combinedApprovalAndPaymentProof" = false AND "paymentVoucherFileId" IS NOT NULL AND "paymentVoucherFileId" <> "approvalProofFileId")
  ),
  CONSTRAINT "OfflinePaidBackfillRecord_loan_tuple_check" CHECK (
    (
      "businessType" <> 'employee_loan'
      AND "loanBorrowerUserId" IS NULL
      AND "loanOffsetStatus" IS NULL
      AND "loanOffsetAmountCents" = 0
      AND "loanRepaidAmountCents" = 0
      AND "remainingLoanAmountCents" = 0
    ) OR (
      "businessType" = 'employee_loan'
      AND "loanBorrowerUserId" IS NOT NULL
      AND "loanOffsetStatus" IN ('none', 'partial', 'full')
      AND "loanOffsetAmountCents" >= 0
      AND "loanRepaidAmountCents" >= 0
      AND "remainingLoanAmountCents" >= 0
      AND "loanOffsetAmountCents" + "loanRepaidAmountCents" + "remainingLoanAmountCents" = "paidAmountCents"
      AND (
        ("loanOffsetStatus" = 'none' AND "loanOffsetAmountCents" = 0 AND "loanRepaidAmountCents" = 0 AND "remainingLoanAmountCents" = "paidAmountCents")
        OR ("loanOffsetStatus" = 'full' AND "loanOffsetAmountCents" = "paidAmountCents" AND "loanRepaidAmountCents" = 0 AND "remainingLoanAmountCents" = 0)
        OR ("loanOffsetStatus" = 'partial' AND ("loanOffsetAmountCents" > 0 OR "loanRepaidAmountCents" > 0))
      )
    )
  ),
  CONSTRAINT "OfflinePaidBackfillRecord_registration_tuple_check" CHECK (
    (
      "status" IN ('pending_review', 'returned')
      AND "paymentRegistrationId" IS NULL
      AND "reversalRegistrationId" IS NULL
      AND "loanEntryId" IS NULL
      AND "reversalLoanEntryId" IS NULL
      AND "confirmedAt" IS NULL
      AND "reversedAt" IS NULL
    ) OR (
      "status" = 'confirmed'
      AND "confirmedAt" IS NOT NULL
      AND "confirmedByUserId" IS NOT NULL
      AND "reversedAt" IS NULL
      AND "reversalRegistrationId" IS NULL
      AND "reversalLoanEntryId" IS NULL
      AND "reversalIdempotencyKey" IS NULL
      AND (
        ("openingTreatment" = 'post_opening_deduct' AND "paymentRegistrationId" IS NOT NULL)
        OR ("openingTreatment" = 'included_in_opening' AND "paymentRegistrationId" IS NULL)
      )
    ) OR (
      "status" = 'reversed'
      AND "confirmedAt" IS NOT NULL
      AND "confirmedByUserId" IS NOT NULL
      AND "reversedAt" IS NOT NULL
      AND "reversedByUserId" IS NOT NULL
      AND "reversalReason" IS NOT NULL AND length(btrim("reversalReason")) > 0
      AND "reversalIdempotencyKey" IS NOT NULL AND length(btrim("reversalIdempotencyKey")) > 0
      AND (
        ("openingTreatment" = 'post_opening_deduct' AND "paymentRegistrationId" IS NOT NULL AND "reversalRegistrationId" IS NOT NULL)
        OR ("openingTreatment" = 'included_in_opening' AND "paymentRegistrationId" IS NULL AND "reversalRegistrationId" IS NULL)
      )
    )
  )
);

CREATE INDEX "OfflinePaidBackfillRecord_accountId_status_idx"
  ON public."OfflinePaidBackfillRecord"("accountId", "status", "createdAt");

CREATE INDEX "OfflinePaidBackfillRecord_projectId_status_paidOn_idx"
  ON public."OfflinePaidBackfillRecord"("projectId", "status", "paidOn");

CREATE INDEX "OfflinePaidBackfillRecord_status_updatedAt_idx"
  ON public."OfflinePaidBackfillRecord"("status", "updatedAt");

CREATE INDEX "OfflinePaidBackfillRecord_loanBorrowerUserId_idx"
  ON public."OfflinePaidBackfillRecord"("loanBorrowerUserId")
  WHERE "loanBorrowerUserId" IS NOT NULL;

CREATE TABLE public."OfflinePaidBackfillAllocation" (
  "id" TEXT PRIMARY KEY,
  "recordId" TEXT NOT NULL REFERENCES public."OfflinePaidBackfillRecord"("id") ON DELETE RESTRICT,
  "sourceBatchId" TEXT NOT NULL REFERENCES public."FundAccountSourceBatch"("id") ON DELETE RESTRICT,
  "amountCents" BIGINT NOT NULL CHECK ("amountCents" > 0),
  CONSTRAINT "OfflinePaidBackfillAllocation_record_batch_key" UNIQUE ("recordId", "sourceBatchId")
);

CREATE INDEX "OfflinePaidBackfillAllocation_sourceBatchId_idx"
  ON public."OfflinePaidBackfillAllocation"("sourceBatchId");

-- Allow EmployeeProjectLoanEntry disbursements to originate from OfflinePaidBackfillRecord
ALTER TABLE public."EmployeeProjectLoanEntry"
  ADD COLUMN "sourceOfflineBackfillId" TEXT REFERENCES public."OfflinePaidBackfillRecord"("id") ON DELETE RESTRICT;

ALTER TABLE public."EmployeeProjectLoanEntry"
  DROP CONSTRAINT IF EXISTS "EmployeeProjectLoanEntry_source_check",
  ADD CONSTRAINT "EmployeeProjectLoanEntry_source_check" CHECK (
    (
      "entryType" = 'disbursement'
      AND (("sourceExpenseClaimId" IS NOT NULL) <> ("sourceOfflineBackfillId" IS NOT NULL))
      AND "sourceRepaymentId" IS NULL
      AND "sourceReservationId" IS NULL
      AND "reversalOfEntryId" IS NULL
    )
    OR ("entryType" = 'offset' AND "sourceExpenseClaimId" IS NOT NULL AND "sourceOfflineBackfillId" IS NULL AND "sourceRepaymentId" IS NULL AND "sourceReservationId" IS NOT NULL AND "reversalOfEntryId" IS NULL)
    OR ("entryType" = 'repayment' AND "sourceExpenseClaimId" IS NULL AND "sourceOfflineBackfillId" IS NULL AND "sourceRepaymentId" IS NOT NULL AND "sourceReservationId" IS NULL AND "reversalOfEntryId" IS NULL)
    OR ("entryType" = 'reversal' AND "sourceExpenseClaimId" IS NULL AND "sourceOfflineBackfillId" IS NULL AND "sourceRepaymentId" IS NULL AND "sourceReservationId" IS NULL AND "reversalOfEntryId" IS NOT NULL)
  );

CREATE INDEX "EmployeeProjectLoanEntry_sourceOfflineBackfillId_idx"
  ON public."EmployeeProjectLoanEntry"("sourceOfflineBackfillId")
  WHERE "sourceOfflineBackfillId" IS NOT NULL;

-- Extend FundAccountBalanceRegistration allowed kinds to include offline_backfill_payment and offline_backfill_reversal
ALTER TABLE public."FundAccountBalanceRegistration"
  DROP CONSTRAINT IF EXISTS "FundAccountBalanceRegistration_transfer_kind_check",
  ADD CONSTRAINT "FundAccountBalanceRegistration_transfer_kind_check" CHECK (
    ("kind" = 'opening' AND "transferId" IS NULL AND "approvalInstanceId" IS NULL AND "version" = 1 AND "previousRegistrationId" IS NULL AND "status" = 'confirmed')
    OR ("kind" = 'correction' AND "transferId" IS NULL AND "approvalInstanceId" IS NOT NULL AND "version" > 1 AND "previousRegistrationId" IS NOT NULL AND "status" IN ('pending_review', 'confirmed', 'returned', 'withdrawn'))
    OR ("kind" = 'transfer' AND "transferId" IS NOT NULL AND "approvalInstanceId" IS NULL AND "version" > 1 AND "previousRegistrationId" IS NOT NULL AND "status" = 'confirmed' AND "balanceYuan" IS NOT NULL)
    OR ("kind" IN (
      'advance_receipt',
      'principal_return',
      'operational_payment',
      'payment_refund',
      'payment_correction',
      'employee_loan_disbursement',
      'employee_loan_repayment',
      'employee_loan_repayment_reversal',
      'cash_return_receipt',
      'cash_return_reversal',
      'offline_backfill_payment',
      'offline_backfill_reversal'
    ) AND "transferId" IS NULL AND "approvalInstanceId" IS NULL AND "version" > 1 AND "previousRegistrationId" IS NOT NULL AND "status" = 'confirmed' AND "balanceYuan" IS NOT NULL)
  );

-- Enforce predecessor, lock, and no-pending-reconciliation guard for offline backfill fund registrations
CREATE OR REPLACE FUNCTION public."jg_offline_backfill_registration_predecessor"() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  known public."FundAccountBalanceRegistration";
BEGIN
  IF NEW."kind" NOT IN ('offline_backfill_payment', 'offline_backfill_reversal') THEN
    RETURN NEW;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public."RegisteredFundAccount" account
    WHERE account.id = NEW."accountId"
      AND account.xmin::text = (txid_current() % 4294967296)::text
  ) THEN
    RAISE EXCEPTION 'offline backfill registration requires locked fund account' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO known
  FROM public."FundAccountBalanceRegistration"
  WHERE "accountId" = NEW."accountId" AND "status" = 'confirmed'
  ORDER BY "version" DESC
  LIMIT 1;
  IF known.id IS DISTINCT FROM NEW."previousRegistrationId"
    OR known."balanceYuan" IS NULL
    OR known."coveredExecutionIds" IS DISTINCT FROM NEW."coveredExecutionIds"
    OR EXISTS (
      SELECT 1 FROM public."FundAccountBalanceRegistration"
      WHERE "accountId" = NEW."accountId"
        AND ("status" = 'pending_review' OR "version" >= NEW."version")
    ) THEN
    RAISE EXCEPTION 'offline backfill registration requires a current known balance with no pending reconciliation' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION public."jg_offline_backfill_registration_predecessor"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "FundAccountBalanceRegistration_offline_backfill_predecessor" ON public."FundAccountBalanceRegistration";
CREATE TRIGGER "FundAccountBalanceRegistration_offline_backfill_predecessor"
  BEFORE INSERT ON public."FundAccountBalanceRegistration"
  FOR EACH ROW EXECUTE FUNCTION public."jg_offline_backfill_registration_predecessor"();

-- Deferred conservation guard for offline_backfill_payment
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

  -- Enforce source batch pool eligibility and exact per-batch subtraction
  IF EXISTS (
    SELECT 1 FROM public."OfflinePaidBackfillAllocation" alloc
    JOIN public."FundAccountSourceBatch" batch ON batch.id = alloc."sourceBatchId"
    WHERE alloc."recordId" = rec.id AND (
      batch."registrationId" <> prior.id
      OR NOT (
        (rec."projectId" IS NOT NULL AND batch."projectStatus" = 'project' AND batch."projectId" = rec."projectId")
        OR batch."projectStatus" IN ('pending', 'company_daily')
      )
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

DROP TRIGGER IF EXISTS "FundAccountBalanceRegistration_offline_backfill_payment" ON public."FundAccountBalanceRegistration";
CREATE CONSTRAINT TRIGGER "FundAccountBalanceRegistration_offline_backfill_payment"
  AFTER INSERT ON public."FundAccountBalanceRegistration"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_offline_backfill_payment_check"();

DROP TRIGGER IF EXISTS "OfflinePaidBackfillRecord_payment_check" ON public."OfflinePaidBackfillRecord";
CREATE CONSTRAINT TRIGGER "OfflinePaidBackfillRecord_payment_check"
  AFTER INSERT OR UPDATE OF "paymentRegistrationId" ON public."OfflinePaidBackfillRecord"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_offline_backfill_payment_check"();

-- Deferred conservation guard for offline_backfill_reversal
CREATE OR REPLACE FUNCTION public."jg_offline_backfill_reversal_check"() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  registration_id TEXT;
  registered public."FundAccountBalanceRegistration";
  prior public."FundAccountBalanceRegistration";
  rec public."OfflinePaidBackfillRecord";
  expected_yuan NUMERIC(24,4);
  batch_sum NUMERIC(24,4);
BEGIN
  IF TG_TABLE_NAME = 'FundAccountBalanceRegistration' THEN
    IF NEW."kind" <> 'offline_backfill_reversal' THEN
      RETURN NULL;
    END IF;
    registration_id := NEW.id;
  ELSE
    IF NEW."reversalRegistrationId" IS NULL THEN
      RETURN NULL;
    END IF;
    registration_id := NEW."reversalRegistrationId";
  END IF;

  SELECT * INTO STRICT registered FROM public."FundAccountBalanceRegistration" WHERE id = registration_id;
  IF registered."kind" <> 'offline_backfill_reversal' THEN
    RETURN NULL;
  END IF;
  SELECT * INTO STRICT prior FROM public."FundAccountBalanceRegistration" WHERE id = registered."previousRegistrationId";
  SELECT * INTO STRICT rec FROM public."OfflinePaidBackfillRecord" WHERE "reversalRegistrationId" = registration_id;

  expected_yuan := rec."paidAmountCents"::numeric / 100;
  SELECT coalesce(sum("amountYuan"), 0) INTO batch_sum
  FROM public."FundAccountSourceBatch"
  WHERE "registrationId" = registered.id;

  IF rec."status" <> 'reversed'
    OR rec."openingTreatment" <> 'post_opening_deduct'
    OR rec."accountId" <> registered."accountId"
    OR registered."asOfDate" IS DISTINCT FROM prior."asOfDate"
    OR registered."balanceYuan" <> prior."balanceYuan" + expected_yuan
    OR batch_sum <> registered."balanceYuan" THEN
    RAISE EXCEPTION 'offline backfill reversal must restore exact balance and source batch sum' USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END $$;

REVOKE ALL ON FUNCTION public."jg_offline_backfill_reversal_check"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "FundAccountBalanceRegistration_offline_backfill_reversal" ON public."FundAccountBalanceRegistration";
CREATE CONSTRAINT TRIGGER "FundAccountBalanceRegistration_offline_backfill_reversal"
  AFTER INSERT ON public."FundAccountBalanceRegistration"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_offline_backfill_reversal_check"();

DROP TRIGGER IF EXISTS "OfflinePaidBackfillRecord_reversal_check" ON public."OfflinePaidBackfillRecord";
CREATE CONSTRAINT TRIGGER "OfflinePaidBackfillRecord_reversal_check"
  AFTER UPDATE OF "reversalRegistrationId" ON public."OfflinePaidBackfillRecord"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_offline_backfill_reversal_check"();

-- Append-only & state-machine immutability guard on OfflinePaidBackfillRecord
CREATE OR REPLACE FUNCTION public."jg_offline_backfill_record_immutable"() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'offline paid backfill records cannot be deleted' USING ERRCODE = '23514';
  END IF;
  IF OLD."status" = 'reversed' THEN
    RAISE EXCEPTION 'reversed offline paid backfill record is permanently immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD."status" = 'confirmed' THEN
    IF NEW."status" <> 'reversed' THEN
      RAISE EXCEPTION 'confirmed offline paid backfill record can only transition to reversed' USING ERRCODE = '23514';
    END IF;
    IF (to_jsonb(NEW) - ARRAY['status', 'reversedAt', 'reversedByUserId', 'reversedByNameSnapshot', 'reversalReason', 'reversalRegistrationId', 'reversalLoanEntryId', 'reversalIdempotencyKey', 'updatedAt'])
      IS DISTINCT FROM
      (to_jsonb(OLD) - ARRAY['status', 'reversedAt', 'reversedByUserId', 'reversedByNameSnapshot', 'reversalReason', 'reversalRegistrationId', 'reversalLoanEntryId', 'reversalIdempotencyKey', 'updatedAt']) THEN
      RAISE EXCEPTION 'confirmed offline paid backfill core facts are immutable during reversal' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD."status" = 'pending_review' THEN
    IF NEW."status" NOT IN ('confirmed', 'returned') THEN
      RAISE EXCEPTION 'pending_review offline paid backfill record can only be confirmed or returned' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD."status" = 'returned' THEN
    IF NEW."status" <> 'pending_review' OR NEW."revision" <= OLD."revision" THEN
      RAISE EXCEPTION 'returned offline paid backfill record can only be resubmitted with incremented revision' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION public."jg_offline_backfill_record_immutable"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "OfflinePaidBackfillRecord_immutable" ON public."OfflinePaidBackfillRecord";
CREATE TRIGGER "OfflinePaidBackfillRecord_immutable"
  BEFORE UPDATE OR DELETE ON public."OfflinePaidBackfillRecord"
  FOR EACH ROW EXECUTE FUNCTION public."jg_offline_backfill_record_immutable"();

-- Dedicated active-file & exclusive-collision guard for OfflinePaidBackfillRecord file columns
CREATE OR REPLACE FUNCTION public."jg_guard_offline_paid_backfill_files"() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  fid TEXT;
BEGIN
  PERFORM pg_advisory_xact_lock(190731, 13);
  FOREACH fid IN ARRAY ARRAY[NEW."approvalProofFileId", NEW."paymentVoucherFileId", NEW."invoiceFileId", NEW."repaymentVoucherFileId"] LOOP
    IF fid IS NULL THEN
      CONTINUE;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public."FileObject" f
      WHERE f."id" = fid
        AND f."storageStatus" = 'active'
        AND f."purgeReceiptId" IS NULL
        AND f."supersedesFileObjectId" IS NULL
    ) THEN
      RAISE EXCEPTION '线下补录单据仅允许绑定在库有效凭证文件' USING ERRCODE = '23514';
    END IF;
    IF public.jg_has_exclusive_file_business_binding(fid) THEN
      RAISE EXCEPTION '该文件已绑定其他独占业务事实，不能重复用于补录单据'
        USING ERRCODE = '23505', CONSTRAINT = 'exclusive_file_business_binding_guard';
    END IF;
  END LOOP;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION public."jg_guard_offline_paid_backfill_files"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "jg_efb_offline_paid_backfill_files" ON public."OfflinePaidBackfillRecord";
CREATE TRIGGER "jg_efb_offline_paid_backfill_files"
  BEFORE INSERT OR UPDATE OF "approvalProofFileId", "paymentVoucherFileId", "invoiceFileId", "repaymentVoucherFileId"
  ON public."OfflinePaidBackfillRecord"
  FOR EACH ROW EXECUTE FUNCTION public."jg_guard_offline_paid_backfill_files"();

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'jiangkong_runtime') THEN
    GRANT SELECT, INSERT, UPDATE ON TABLE public."OfflinePaidBackfillRecord" TO jiangkong_runtime;
    GRANT SELECT, INSERT ON TABLE public."OfflinePaidBackfillAllocation" TO jiangkong_runtime;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'jiangkong_backup_reader') THEN
    GRANT SELECT ON TABLE public."OfflinePaidBackfillRecord" TO jiangkong_backup_reader;
    GRANT SELECT ON TABLE public."OfflinePaidBackfillAllocation" TO jiangkong_backup_reader;
  END IF;
END $$;

COMMIT;
