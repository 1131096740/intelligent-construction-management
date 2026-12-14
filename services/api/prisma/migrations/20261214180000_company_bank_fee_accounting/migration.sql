-- Migration #398: Company Bank Fee Accounting (#788)
-- Strictly follows #397 (20261214170000_company_transfer_v2_fund_linkage).
--
-- Scope:
--   1. BankFeeRegistration & BankFeeSourceAllocation (strictly active company accounts; bans public_cash)
--   2. Extend FundAccountBalanceRegistration_transfer_kind_check with bank_fee & bank_fee_reversal (preserving #397 V2 kinds)
--   3. 5-state immutability, predecessor lock, deduction conservation, and reversal + cross-correction block triggers
--   4. Upgrade independent #385/#389/#396/#397 fund voucher guards (+ ExpenseClaimPaymentBatch & public cash procs)
--      WITHOUT modifying SHA-256 sealed jg_file_business_binding_columns() or FileObject triggers
--   5. Least-privilege grants for jiangkong_runtime and jiangkong_backup_reader

BEGIN;

-- =============================================================================
-- 1. BankFeeRegistration & BankFeeSourceAllocation
-- =============================================================================
CREATE TABLE public."BankFeeRegistration" (
  "id"                         TEXT PRIMARY KEY,
  "code"                       TEXT NOT NULL,
  "status"                     TEXT NOT NULL,
  "revision"                   INTEGER NOT NULL DEFAULT 1,
  "entryMode"                  TEXT NOT NULL,
  "feeCategory"                TEXT NOT NULL,
  "accountId"                  TEXT NOT NULL,
  "scopeKey"                   TEXT NOT NULL,
  "companyEntityId"            TEXT NOT NULL,
  "accountNameSnapshot"        TEXT NOT NULL,
  "openingTreatment"           TEXT NOT NULL,
  "anchorAsOfDate"             TEXT NOT NULL,
  "amountCents"                BIGINT NOT NULL,
  "occurredOn"                 TEXT NOT NULL,
  "sourceBusinessType"         TEXT,
  "sourceBusinessId"           TEXT,
  "sourceBusinessCodeSnapshot" TEXT,
  "evidenceReference"          TEXT NOT NULL,
  "evidenceFileId"             TEXT,
  "note"                       TEXT,
  "registrationId"             TEXT,
  "reversalRegistrationId"     TEXT,
  "createdByUserId"            TEXT NOT NULL,
  "confirmedAt"                TIMESTAMP(3),
  "confirmedByUserId"          TEXT,
  "reviewNote"                 TEXT,
  "returnedAt"                 TIMESTAMP(3),
  "returnedByUserId"           TEXT,
  "returnReason"               TEXT,
  "cancelledAt"                TIMESTAMP(3),
  "cancelledByUserId"          TEXT,
  "cancelReason"               TEXT,
  "reversedAt"                 TIMESTAMP(3),
  "reversedByUserId"           TEXT,
  "reversalReason"             TEXT,
  "idempotencyKey"             TEXT NOT NULL,
  "reversalIdempotencyKey"     TEXT,
  "payloadFingerprint"         TEXT NOT NULL,
  "createdAt"                  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"                  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "BankFeeRegistration_code_key" UNIQUE ("code"),
  CONSTRAINT "BankFeeRegistration_evidenceFileId_key" UNIQUE ("evidenceFileId"),
  CONSTRAINT "BankFeeRegistration_registrationId_key" UNIQUE ("registrationId"),
  CONSTRAINT "BankFeeRegistration_reversalRegistrationId_key" UNIQUE ("reversalRegistrationId"),
  CONSTRAINT "BankFeeRegistration_idempotencyKey_key" UNIQUE ("idempotencyKey"),
  CONSTRAINT "BankFeeRegistration_reversalIdempotencyKey_key" UNIQUE ("reversalIdempotencyKey"),
  CONSTRAINT "BankFeeRegistration_source_business_key" UNIQUE ("sourceBusinessType", "sourceBusinessId"),

  CONSTRAINT "BankFeeRegistration_accountId_fkey"
    FOREIGN KEY ("accountId") REFERENCES public."RegisteredFundAccount"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "BankFeeRegistration_companyEntityId_fkey"
    FOREIGN KEY ("companyEntityId") REFERENCES public."CompanyEntity"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "BankFeeRegistration_evidenceFileId_fkey"
    FOREIGN KEY ("evidenceFileId") REFERENCES public."FileObject"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "BankFeeRegistration_registrationId_fkey"
    FOREIGN KEY ("registrationId") REFERENCES public."FundAccountBalanceRegistration"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "BankFeeRegistration_reversalRegistrationId_fkey"
    FOREIGN KEY ("reversalRegistrationId") REFERENCES public."FundAccountBalanceRegistration"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "BankFeeRegistration_createdByUserId_fkey"
    FOREIGN KEY ("createdByUserId") REFERENCES public."User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "BankFeeRegistration_confirmedByUserId_fkey"
    FOREIGN KEY ("confirmedByUserId") REFERENCES public."User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "BankFeeRegistration_returnedByUserId_fkey"
    FOREIGN KEY ("returnedByUserId") REFERENCES public."User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "BankFeeRegistration_cancelledByUserId_fkey"
    FOREIGN KEY ("cancelledByUserId") REFERENCES public."User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "BankFeeRegistration_reversedByUserId_fkey"
    FOREIGN KEY ("reversedByUserId") REFERENCES public."User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,

  CONSTRAINT "BankFeeRegistration_status_chk" CHECK (
    "status" IN ('pending_review', 'returned', 'confirmed', 'reversed', 'cancelled')
  ),
  CONSTRAINT "BankFeeRegistration_revision_chk" CHECK ("revision" > 0),
  CONSTRAINT "BankFeeRegistration_entry_mode_chk" CHECK (
    "entryMode" IN ('attached_to_payment', 'standalone')
  ),
  CONSTRAINT "BankFeeRegistration_fee_category_chk" CHECK (
    "feeCategory" IN (
      'transfer_fee',
      'account_management_fee',
      'online_banking_fee',
      'sms_fee',
      'receipt_fee',
      'other'
    )
  ),
  CONSTRAINT "BankFeeRegistration_treatment_chk" CHECK (
    "openingTreatment" IN ('post_opening_deduct', 'included_in_opening')
  ),
  CONSTRAINT "BankFeeRegistration_company_scope_chk" CHECK (
    nullif(btrim("companyEntityId"), '') IS NOT NULL
    AND "scopeKey" = ('company:' || "companyEntityId")
    AND "scopeKey" <> 'public_cash'
    AND nullif(btrim("accountNameSnapshot"), '') IS NOT NULL
  ),
  CONSTRAINT "BankFeeRegistration_amount_chk" CHECK ("amountCents" > 0),
  CONSTRAINT "BankFeeRegistration_dates_chk" CHECK (
    "occurredOn" ~ '^\d{4}-\d{2}-\d{2}$'
    AND "anchorAsOfDate" ~ '^\d{4}-\d{2}-\d{2}$'
  ),
  CONSTRAINT "BankFeeRegistration_date_order_chk" CHECK (
    ("openingTreatment" = 'post_opening_deduct' AND "occurredOn" >= "anchorAsOfDate")
    OR ("openingTreatment" = 'included_in_opening' AND "occurredOn" <= "anchorAsOfDate")
  ),
  CONSTRAINT "BankFeeRegistration_source_mode_chk" CHECK (
    (
      "entryMode" = 'standalone'
      AND "sourceBusinessType" IS NULL
      AND "sourceBusinessId" IS NULL
      AND "sourceBusinessCodeSnapshot" IS NULL
    ) OR (
      "entryMode" = 'attached_to_payment'
      AND "sourceBusinessType" IN (
        'contract_payment_execution',
        'operational_payment',
        'expense_claim_payment_batch',
        'employee_loan_disbursement',
        'fund_account_transfer',
        'company_transfer',
        'principal_return_payment',
        'offline_paid_backfill'
      )
      AND nullif(btrim("sourceBusinessId"), '') IS NOT NULL
    )
  ),
  CONSTRAINT "BankFeeRegistration_evidence_chk" CHECK (
    nullif(btrim("evidenceReference"), '') IS NOT NULL
    AND "payloadFingerprint" ~ '^[0-9a-f]{64}$'
  ),
  CONSTRAINT "BankFeeRegistration_state_tuple_chk" CHECK (
    (
      "status" = 'pending_review'
      AND ("entryMode" <> 'standalone' OR "openingTreatment" = 'included_in_opening')
      AND "registrationId" IS NULL
      AND "confirmedAt" IS NULL
      AND "confirmedByUserId" IS NULL
      AND "returnedAt" IS NULL
      AND "returnedByUserId" IS NULL
      AND "returnReason" IS NULL
      AND "cancelledAt" IS NULL
      AND "cancelledByUserId" IS NULL
      AND "cancelReason" IS NULL
      AND "reversedAt" IS NULL
      AND "reversedByUserId" IS NULL
      AND "reversalReason" IS NULL
      AND "reversalRegistrationId" IS NULL
      AND "reversalIdempotencyKey" IS NULL
    ) OR (
      "status" = 'returned'
      AND ("entryMode" <> 'standalone' OR "openingTreatment" = 'included_in_opening')
      AND "registrationId" IS NULL
      AND "confirmedAt" IS NULL
      AND "confirmedByUserId" IS NULL
      AND "returnedAt" IS NOT NULL
      AND "returnedByUserId" IS NOT NULL
      AND nullif(btrim("returnReason"), '') IS NOT NULL
      AND "cancelledAt" IS NULL
      AND "cancelledByUserId" IS NULL
      AND "cancelReason" IS NULL
      AND "reversedAt" IS NULL
      AND "reversedByUserId" IS NULL
      AND "reversalReason" IS NULL
      AND "reversalRegistrationId" IS NULL
      AND "reversalIdempotencyKey" IS NULL
    ) OR (
      "status" = 'cancelled'
      AND ("entryMode" <> 'standalone' OR "openingTreatment" = 'included_in_opening')
      AND "registrationId" IS NULL
      AND "confirmedAt" IS NULL
      AND "confirmedByUserId" IS NULL
      AND "cancelledAt" IS NOT NULL
      AND "cancelledByUserId" IS NOT NULL
      AND nullif(btrim("cancelReason"), '') IS NOT NULL
      AND "reversedAt" IS NULL
      AND "reversedByUserId" IS NULL
      AND "reversalReason" IS NULL
      AND "reversalRegistrationId" IS NULL
      AND "reversalIdempotencyKey" IS NULL
    ) OR (
      "status" = 'confirmed'
      AND "confirmedAt" IS NOT NULL
      AND "confirmedByUserId" IS NOT NULL
      AND "cancelledAt" IS NULL
      AND "cancelledByUserId" IS NULL
      AND "cancelReason" IS NULL
      AND "reversedAt" IS NULL
      AND "reversedByUserId" IS NULL
      AND "reversalReason" IS NULL
      AND "reversalRegistrationId" IS NULL
      AND "reversalIdempotencyKey" IS NULL
      AND (
        ("openingTreatment" = 'post_opening_deduct' AND "registrationId" IS NOT NULL)
        OR ("openingTreatment" = 'included_in_opening' AND "registrationId" IS NULL)
      )
    ) OR (
      "status" = 'reversed'
      AND "confirmedAt" IS NOT NULL
      AND "confirmedByUserId" IS NOT NULL
      AND "cancelledAt" IS NULL
      AND "cancelledByUserId" IS NULL
      AND "cancelReason" IS NULL
      AND "reversedAt" IS NOT NULL
      AND "reversedByUserId" IS NOT NULL
      AND nullif(btrim("reversalReason"), '') IS NOT NULL
      AND nullif(btrim("reversalIdempotencyKey"), '') IS NOT NULL
      AND (
        ("openingTreatment" = 'post_opening_deduct' AND "registrationId" IS NOT NULL AND "reversalRegistrationId" IS NOT NULL)
        OR ("openingTreatment" = 'included_in_opening' AND "registrationId" IS NULL AND "reversalRegistrationId" IS NULL)
      )
    )
  )
);

CREATE INDEX "BankFeeRegistration_account_status_occurred_idx"
  ON public."BankFeeRegistration"("accountId", "status", "occurredOn");

CREATE INDEX "BankFeeRegistration_company_status_occurred_idx"
  ON public."BankFeeRegistration"("companyEntityId", "status", "occurredOn");

CREATE INDEX "BankFeeRegistration_status_updatedAt_idx"
  ON public."BankFeeRegistration"("status", "updatedAt");

CREATE INDEX "BankFeeRegistration_mode_status_occurred_idx"
  ON public."BankFeeRegistration"("entryMode", "status", "occurredOn");

REVOKE ALL ON TABLE public."BankFeeRegistration" FROM PUBLIC;

CREATE TABLE public."BankFeeSourceAllocation" (
  "id"            TEXT PRIMARY KEY,
  "bankFeeId"     TEXT NOT NULL,
  "sourceBatchId" TEXT NOT NULL,
  "amountYuan"    NUMERIC(24,4) NOT NULL,

  CONSTRAINT "BankFeeSourceAllocation_bankFeeId_fkey"
    FOREIGN KEY ("bankFeeId") REFERENCES public."BankFeeRegistration"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "BankFeeSourceAllocation_sourceBatchId_fkey"
    FOREIGN KEY ("sourceBatchId") REFERENCES public."FundAccountSourceBatch"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "BankFeeSourceAllocation_amount_chk" CHECK (
    "amountYuan" > 0 AND "amountYuan" <> 'NaN'::numeric
  ),
  CONSTRAINT "BankFeeSourceAllocation_fee_batch_key" UNIQUE ("bankFeeId", "sourceBatchId")
);

REVOKE ALL ON TABLE public."BankFeeSourceAllocation" FROM PUBLIC;

-- =============================================================================
-- 2. Extend FundAccountBalanceRegistration_transfer_kind_check
-- =============================================================================
ALTER TABLE public."FundAccountBalanceRegistration"
  DROP CONSTRAINT IF EXISTS "FundAccountBalanceRegistration_transfer_kind_check",
  ADD CONSTRAINT "FundAccountBalanceRegistration_transfer_kind_check" CHECK (
    ("kind" = 'opening' AND "transferId" IS NULL AND "approvalInstanceId" IS NULL AND "version" = 1 AND "previousRegistrationId" IS NULL AND "status" = 'confirmed')
    OR ("kind" = 'correction' AND "transferId" IS NULL AND "approvalInstanceId" IS NOT NULL AND "version" > 1 AND "previousRegistrationId" IS NOT NULL AND "status" IN ('pending_review', 'confirmed', 'returned', 'withdrawn'))
    OR ("kind" = 'transfer' AND "transferId" IS NOT NULL AND "approvalInstanceId" IS NULL AND "version" > 1 AND "previousRegistrationId" IS NOT NULL AND "status" = 'confirmed' AND "balanceYuan" IS NOT NULL)
    OR ("kind" IN (
      'advance_receipt',
      'advance_reversal',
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
      'offline_backfill_reversal',
      'non_operating_income_receipt',
      'non_operating_income_reversal',
      'upward_remittance_receipt',
      'upward_remittance_correction',
      'upward_remittance_reversal',
      'principal_repayment_backfill',
      'principal_repayment_backfill_reversal',
      'company_transfer_out',
      'company_transfer_in',
      'company_transfer_out_reversal',
      'company_transfer_in_reversal',
      'bank_fee',
      'bank_fee_reversal'
    ) AND "transferId" IS NULL AND "approvalInstanceId" IS NULL AND "version" > 1 AND "previousRegistrationId" IS NOT NULL AND "status" = 'confirmed' AND "balanceYuan" IS NOT NULL)
  );

-- =============================================================================
-- 3. Triggers for BankFeeRegistration & Balance Conservation
-- =============================================================================
CREATE OR REPLACE FUNCTION public."jg_bank_fee_predecessor"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  account public."RegisteredFundAccount";
  company public."CompanyEntity";
  known public."FundAccountBalanceRegistration";
  actor_can_deduct BOOLEAN := false;
  actor_is_finance_director BOOLEAN := false;
BEGIN
  IF NEW."kind" NOT IN ('bank_fee', 'bank_fee_reversal') THEN
    RETURN NEW;
  END IF;

  SELECT * INTO account
  FROM public."RegisteredFundAccount" a
  WHERE a."id" = NEW."accountId"
    AND a.xmin::text = (txid_current() % 4294967296)::text;

  IF account."id" IS NULL OR NEW."confirmedByUserId" IS DISTINCT FROM NEW."createdByUserId" THEN
    RAISE EXCEPTION 'bank fee balance mutation requires locked fund account' USING ERRCODE = '42501';
  END IF;

  IF account."kind" <> 'company'
    OR account."companyEntityId" IS NULL
    OR account."scopeKey" <> ('company:' || account."companyEntityId")
    OR account."scopeKey" = 'public_cash' THEN
    RAISE EXCEPTION 'bank fee is strictly restricted to corporate bank accounts and forbidden on public_cash' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO company
  FROM public."CompanyEntity" c
  WHERE c."id" = account."companyEntityId"
    AND c."isActive" = true;
  IF company."id" IS NULL THEN
    RAISE EXCEPTION 'bank fee requires an active corporate company entity' USING ERRCODE = '23514';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public."User" actor
    JOIN public."UserPosition" assignment ON assignment."userId" = actor."id" AND assignment."projectId" IS NULL
    JOIN public."Position" position ON position."id" = assignment."positionId" AND position."key" IN ('finance_staff', 'finance_director')
    WHERE actor."id" = NEW."createdByUserId" AND actor."isActive"
  ) INTO actor_can_deduct;

  SELECT EXISTS (
    SELECT 1
    FROM public."User" actor
    JOIN public."UserPosition" assignment ON assignment."userId" = actor."id" AND assignment."projectId" IS NULL
    JOIN public."Position" position ON position."id" = assignment."positionId" AND position."key" = 'finance_director'
    WHERE actor."id" = NEW."createdByUserId" AND actor."isActive"
  ) INTO actor_is_finance_director;

  IF NEW."kind" = 'bank_fee' AND NOT actor_can_deduct THEN
    RAISE EXCEPTION 'bank_fee deduction requires active finance_staff or finance_director' USING ERRCODE = '42501';
  END IF;
  IF NEW."kind" = 'bank_fee_reversal' AND NOT actor_is_finance_director THEN
    RAISE EXCEPTION 'bank_fee_reversal requires active finance_director' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO known
  FROM public."FundAccountBalanceRegistration"
  WHERE "accountId" = NEW."accountId" AND "status" = 'confirmed'
  ORDER BY "version" DESC
  LIMIT 1;

  IF known."id" IS DISTINCT FROM NEW."previousRegistrationId"
    OR known."balanceYuan" IS NULL
    OR known."coveredExecutionIds" IS DISTINCT FROM NEW."coveredExecutionIds"
    OR known."asOfDate" IS DISTINCT FROM NEW."asOfDate"
    OR EXISTS (
      SELECT 1 FROM public."FundAccountBalanceRegistration"
      WHERE "accountId" = NEW."accountId"
        AND ("status" = 'pending_review' OR "version" >= NEW."version")
    ) THEN
    RAISE EXCEPTION 'bank fee requires a current known balance with no pending correction' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public."jg_bank_fee_predecessor"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "FundAccountBalanceReg_bank_fee_predecessor" ON public."FundAccountBalanceRegistration";
CREATE TRIGGER "FundAccountBalanceReg_bank_fee_predecessor"
  BEFORE INSERT ON public."FundAccountBalanceRegistration"
  FOR EACH ROW EXECUTE FUNCTION public."jg_bank_fee_predecessor"();

CREATE OR REPLACE FUNCTION public."jg_bank_fee_deduct_check"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  registration_id TEXT;
  registered public."FundAccountBalanceRegistration";
  prior public."FundAccountBalanceRegistration";
  rec public."BankFeeRegistration";
  fee_yuan NUMERIC(24,4);
  alloc_total NUMERIC(24,4);
  alloc_count INTEGER;
BEGIN
  IF TG_TABLE_NAME = 'FundAccountBalanceRegistration' THEN
    IF NEW."kind" <> 'bank_fee' THEN
      RETURN NULL;
    END IF;
    registration_id := NEW."id";
  ELSIF TG_TABLE_NAME = 'BankFeeRegistration' THEN
    IF NEW."openingTreatment" <> 'post_opening_deduct' OR NEW."status" NOT IN ('confirmed', 'reversed') THEN
      RETURN NULL;
    END IF;
    IF NEW."registrationId" IS NULL THEN
      RAISE EXCEPTION 'confirmed post_opening_deduct bank fee requires registrationId' USING ERRCODE = '23514';
    END IF;
    registration_id := NEW."registrationId";
  ELSE
    SELECT * INTO STRICT rec FROM public."BankFeeRegistration" WHERE "id" = NEW."bankFeeId";
    IF rec."openingTreatment" <> 'post_opening_deduct' OR rec."status" NOT IN ('confirmed', 'reversed') OR rec."registrationId" IS NULL THEN
      RAISE EXCEPTION 'bank fee source allocations require confirmed post_opening_deduct BankFeeRegistration' USING ERRCODE = '23514';
    END IF;
    registration_id := rec."registrationId";
  END IF;

  SELECT * INTO STRICT registered FROM public."FundAccountBalanceRegistration" WHERE "id" = registration_id;
  IF registered."kind" <> 'bank_fee' THEN
    IF TG_TABLE_NAME <> 'FundAccountBalanceRegistration' THEN
      RAISE EXCEPTION 'bank fee requires bank_fee registration' USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
  END IF;

  SELECT * INTO STRICT prior FROM public."FundAccountBalanceRegistration" WHERE "id" = registered."previousRegistrationId";
  SELECT * INTO rec FROM public."BankFeeRegistration" WHERE "registrationId" = registration_id;
  IF rec."id" IS NULL THEN
    RAISE EXCEPTION 'bank_fee registration requires matching BankFeeRegistration' USING ERRCODE = '23514';
  END IF;

  fee_yuan := (rec."amountCents"::numeric / 100)::numeric(24,4);

  SELECT coalesce(sum("amountYuan"), 0), count(*)::int
  INTO alloc_total, alloc_count
  FROM public."BankFeeSourceAllocation"
  WHERE "bankFeeId" = rec."id";

  IF rec."openingTreatment" <> 'post_opening_deduct'
    OR rec."status" NOT IN ('confirmed', 'reversed')
    OR rec."accountId" IS DISTINCT FROM registered."accountId"
    OR rec."confirmedByUserId" IS DISTINCT FROM registered."createdByUserId"
    OR registered."confirmedByUserId" IS DISTINCT FROM registered."createdByUserId"
    OR (rec."entryMode" = 'standalone' AND rec."confirmedByUserId" IS DISTINCT FROM rec."createdByUserId")
    OR rec."occurredOn" < prior."asOfDate"
    OR rec."anchorAsOfDate" IS DISTINCT FROM prior."asOfDate"
    OR registered."asOfDate" IS DISTINCT FROM prior."asOfDate"
    OR registered."balanceYuan" < 0
    OR registered."balanceYuan" <> prior."balanceYuan" - fee_yuan
    OR alloc_count < 1
    OR alloc_total <> fee_yuan
    OR NOT EXISTS (
      SELECT 1 FROM public."RegisteredFundAccount" account
      JOIN public."CompanyEntity" company ON company."id" = account."companyEntityId" AND company."isActive" = true
      WHERE account."id" = rec."accountId"
        AND account."kind" = 'company'
        AND account."scopeKey" = rec."scopeKey"
        AND account."companyEntityId" = rec."companyEntityId"
    ) THEN
    RAISE EXCEPTION 'bank fee deduction violates balance or corporate account conservation' USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public."BankFeeSourceAllocation" alloc
    JOIN public."FundAccountSourceBatch" batch ON batch."id" = alloc."sourceBatchId"
    WHERE alloc."bankFeeId" = rec."id"
      AND batch."registrationId" <> prior."id"
  ) OR (SELECT count(*) FROM public."FundAccountSourceBatch" b WHERE b."registrationId" = registered."id") <>
       (SELECT count(*) FROM public."FundAccountSourceBatch" b WHERE b."registrationId" = prior."id")
    OR EXISTS (
      SELECT 1 FROM public."FundAccountSourceBatch" parent
      LEFT JOIN public."BankFeeSourceAllocation" alloc
        ON alloc."bankFeeId" = rec."id" AND alloc."sourceBatchId" = parent."id"
      LEFT JOIN LATERAL (
        SELECT count(*) AS matches FROM public."FundAccountSourceBatch" child
        WHERE child."registrationId" = registered."id"
          AND child."previousSourceBatchId" = parent."id"
          AND child."lineNo" = parent."lineNo"
          AND child."sourceStatus" = parent."sourceStatus"
          AND child."sourceName" IS NOT DISTINCT FROM parent."sourceName"
          AND child."projectStatus" = parent."projectStatus"
          AND child."projectId" IS NOT DISTINCT FROM parent."projectId"
          AND child."amountYuan" = parent."amountYuan" - coalesce(alloc."amountYuan", 0)
          AND child."amountYuan" >= 0
      ) children ON true
      WHERE parent."registrationId" = prior."id" AND children.matches <> 1
    ) THEN
    RAISE EXCEPTION 'bank fee deduction must conserve every source batch' USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public."jg_bank_fee_deduct_check"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "FundAccountBalanceRegistration_bank_fee" ON public."FundAccountBalanceRegistration";
CREATE CONSTRAINT TRIGGER "FundAccountBalanceRegistration_bank_fee"
  AFTER INSERT ON public."FundAccountBalanceRegistration"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_bank_fee_deduct_check"();

DROP TRIGGER IF EXISTS "BankFeeRegistration_deduct_check" ON public."BankFeeRegistration";
CREATE CONSTRAINT TRIGGER "BankFeeRegistration_deduct_check"
  AFTER INSERT OR UPDATE OF "status", "registrationId" ON public."BankFeeRegistration"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_bank_fee_deduct_check"();

DROP TRIGGER IF EXISTS "BankFeeSourceAllocation_deduct_check" ON public."BankFeeSourceAllocation";
CREATE CONSTRAINT TRIGGER "BankFeeSourceAllocation_deduct_check"
  AFTER INSERT ON public."BankFeeSourceAllocation"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_bank_fee_deduct_check"();

CREATE OR REPLACE FUNCTION public."jg_bank_fee_reversal_check"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  registration_id TEXT;
  registered public."FundAccountBalanceRegistration";
  prior public."FundAccountBalanceRegistration";
  origin_reg public."FundAccountBalanceRegistration";
  rec public."BankFeeRegistration";
  fee_yuan NUMERIC(24,4);
  alloc_count INTEGER;
  mapped_count INTEGER;
  restore_sum NUMERIC(24,4);
BEGIN
  IF TG_TABLE_NAME = 'FundAccountBalanceRegistration' THEN
    IF NEW."kind" <> 'bank_fee_reversal' THEN
      RETURN NULL;
    END IF;
    registration_id := NEW."id";
  ELSE
    IF NEW."reversalRegistrationId" IS NULL THEN
      RETURN NULL;
    END IF;
    registration_id := NEW."reversalRegistrationId";
  END IF;

  SELECT * INTO STRICT registered FROM public."FundAccountBalanceRegistration" WHERE "id" = registration_id;
  IF registered."kind" <> 'bank_fee_reversal' THEN
    IF TG_TABLE_NAME = 'BankFeeRegistration' THEN
      RAISE EXCEPTION 'bank fee reversal requires bank_fee_reversal registration' USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
  END IF;

  SELECT * INTO STRICT prior FROM public."FundAccountBalanceRegistration" WHERE "id" = registered."previousRegistrationId";
  SELECT * INTO rec FROM public."BankFeeRegistration" WHERE "reversalRegistrationId" = registration_id;
  IF rec."id" IS NULL THEN
    RAISE EXCEPTION 'bank_fee_reversal registration requires matching reversed BankFeeRegistration' USING ERRCODE = '23514';
  END IF;

  fee_yuan := (rec."amountCents"::numeric / 100)::numeric(24,4);

  IF rec."status" <> 'reversed'
    OR rec."openingTreatment" <> 'post_opening_deduct'
    OR rec."registrationId" IS NULL
    OR rec."accountId" IS DISTINCT FROM registered."accountId"
    OR rec."reversedByUserId" IS DISTINCT FROM registered."createdByUserId"
    OR registered."confirmedByUserId" IS DISTINCT FROM registered."createdByUserId"
    OR registered."asOfDate" IS DISTINCT FROM prior."asOfDate"
    OR registered."balanceYuan" <> prior."balanceYuan" + fee_yuan THEN
    RAISE EXCEPTION 'bank fee reversal violates balance conservation' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO STRICT origin_reg FROM public."FundAccountBalanceRegistration" WHERE "id" = rec."registrationId";
  IF EXISTS (
    SELECT 1
    FROM public."FundAccountBalanceRegistration" corr
    WHERE corr."accountId" = rec."accountId"
      AND corr."status" = 'confirmed'
      AND corr."kind" = 'correction'
      AND corr."version" > origin_reg."version"
  ) THEN
    RAISE EXCEPTION 'post_opening_deduct bank fee cannot be reversed after a confirmed balance correction' USING ERRCODE = '23514';
  END IF;

  SELECT count(*)::int INTO alloc_count
  FROM public."BankFeeSourceAllocation"
  WHERE "bankFeeId" = rec."id";

  WITH RECURSIVE origin_children AS (
    SELECT alloc."id" AS alloc_id, alloc."amountYuan", child."id" AS origin_child_id
    FROM public."BankFeeSourceAllocation" alloc
    JOIN public."FundAccountSourceBatch" child
      ON child."registrationId" = origin_reg."id"
     AND child."previousSourceBatchId" = alloc."sourceBatchId"
    WHERE alloc."bankFeeId" = rec."id"
  ),
  descendants(alloc_id, amount_yuan, batch_id, visited) AS (
    SELECT oc.alloc_id, oc."amountYuan", oc.origin_child_id, ARRAY[oc.origin_child_id]
    FROM origin_children oc
    UNION ALL
    SELECT d.alloc_id, d.amount_yuan, child."id", d.visited || child."id"
    FROM descendants d
    JOIN public."FundAccountSourceBatch" child
      ON child."previousSourceBatchId" = d.batch_id
    WHERE NOT child."id" = ANY(d.visited)
  ),
  prior_hits AS (
    SELECT d.alloc_id, d.amount_yuan, b."id" AS prior_batch_id
    FROM descendants d
    JOIN public."FundAccountSourceBatch" b ON b."id" = d.batch_id
    WHERE b."registrationId" = prior."id"
  )
  SELECT count(*)::int, coalesce(sum(amount_yuan), 0)
  INTO mapped_count, restore_sum
  FROM prior_hits;

  IF alloc_count < 1 OR mapped_count <> alloc_count OR restore_sum <> fee_yuan THEN
    RAISE EXCEPTION 'bank fee reversal cannot resolve source batch lineage' USING ERRCODE = '23514';
  END IF;

  IF (SELECT count(*) FROM public."FundAccountSourceBatch" b WHERE b."registrationId" = registered."id") <>
     (SELECT count(*) FROM public."FundAccountSourceBatch" b WHERE b."registrationId" = prior."id")
    OR EXISTS (
      WITH RECURSIVE origin_children AS (
        SELECT alloc."id" AS alloc_id, alloc."amountYuan", child."id" AS origin_child_id
        FROM public."BankFeeSourceAllocation" alloc
        JOIN public."FundAccountSourceBatch" child
          ON child."registrationId" = origin_reg."id"
         AND child."previousSourceBatchId" = alloc."sourceBatchId"
        WHERE alloc."bankFeeId" = rec."id"
      ),
      descendants(alloc_id, amount_yuan, batch_id, visited) AS (
        SELECT oc.alloc_id, oc."amountYuan", oc.origin_child_id, ARRAY[oc.origin_child_id]
        FROM origin_children oc
        UNION ALL
        SELECT d.alloc_id, d.amount_yuan, child."id", d.visited || child."id"
        FROM descendants d
        JOIN public."FundAccountSourceBatch" child
          ON child."previousSourceBatchId" = d.batch_id
        WHERE NOT child."id" = ANY(d.visited)
      ),
      restore_per_parent AS (
        SELECT b."id" AS prior_batch_id, coalesce(sum(d.amount_yuan), 0) AS restore_yuan
        FROM public."FundAccountSourceBatch" b
        LEFT JOIN descendants d ON d.batch_id = b."id"
        WHERE b."registrationId" = prior."id"
        GROUP BY b."id"
      )
      SELECT 1 FROM public."FundAccountSourceBatch" parent
      JOIN restore_per_parent rpp ON rpp.prior_batch_id = parent."id"
      LEFT JOIN LATERAL (
        SELECT count(*) AS matches FROM public."FundAccountSourceBatch" child
        WHERE child."registrationId" = registered."id"
          AND child."previousSourceBatchId" = parent."id"
          AND child."lineNo" = parent."lineNo"
          AND child."sourceStatus" = parent."sourceStatus"
          AND child."sourceName" IS NOT DISTINCT FROM parent."sourceName"
          AND child."projectStatus" = parent."projectStatus"
          AND child."projectId" IS NOT DISTINCT FROM parent."projectId"
          AND child."amountYuan" = parent."amountYuan" + rpp.restore_yuan
      ) children ON true
      WHERE parent."registrationId" = prior."id" AND children.matches <> 1
    ) THEN
    RAISE EXCEPTION 'bank fee reversal must restore exact source batch amounts' USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public."jg_bank_fee_reversal_check"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "FundAccountBalanceRegistration_bank_fee_reversal" ON public."FundAccountBalanceRegistration";
CREATE CONSTRAINT TRIGGER "FundAccountBalanceRegistration_bank_fee_reversal"
  AFTER INSERT ON public."FundAccountBalanceRegistration"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_bank_fee_reversal_check"();

DROP TRIGGER IF EXISTS "BankFeeRegistration_reversal_check" ON public."BankFeeRegistration";
CREATE CONSTRAINT TRIGGER "BankFeeRegistration_reversal_check"
  AFTER UPDATE OF "reversalRegistrationId", "status" ON public."BankFeeRegistration"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_bank_fee_reversal_check"();

-- 5-state immutability guard on BankFeeRegistration
CREATE OR REPLACE FUNCTION public."jg_bank_fee_immutable"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'bank fee registration records cannot be deleted' USING ERRCODE = '23514';
  END IF;
  IF OLD."status" IN ('reversed', 'cancelled') THEN
    RAISE EXCEPTION 'terminal bank fee registration record is permanently immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD."status" = 'confirmed' THEN
    IF NEW."status" <> 'reversed' THEN
      RAISE EXCEPTION 'confirmed bank fee registration can only transition to reversed' USING ERRCODE = '23514';
    END IF;
    IF (to_jsonb(NEW) - ARRAY['status', 'reversedAt', 'reversedByUserId', 'reversalReason', 'reversalRegistrationId', 'reversalIdempotencyKey', 'updatedAt'])
      IS DISTINCT FROM
      (to_jsonb(OLD) - ARRAY['status', 'reversedAt', 'reversedByUserId', 'reversalReason', 'reversalRegistrationId', 'reversalIdempotencyKey', 'updatedAt']) THEN
      RAISE EXCEPTION 'confirmed bank fee registration core facts are immutable during reversal' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD."status" = 'pending_review' THEN
    IF NEW."status" = 'confirmed' THEN
      IF OLD."openingTreatment" = 'post_opening_deduct' THEN
        IF (to_jsonb(NEW) - ARRAY['status', 'confirmedAt', 'confirmedByUserId', 'reviewNote', 'registrationId', 'updatedAt'])
          IS DISTINCT FROM
          (to_jsonb(OLD) - ARRAY['status', 'confirmedAt', 'confirmedByUserId', 'reviewNote', 'registrationId', 'updatedAt']) THEN
          RAISE EXCEPTION 'pending_review post_opening_deduct bank fee core facts cannot be altered during confirmation' USING ERRCODE = '23514';
        END IF;
      ELSE
        IF (to_jsonb(NEW) - ARRAY['status', 'confirmedAt', 'confirmedByUserId', 'reviewNote', 'updatedAt'])
          IS DISTINCT FROM
          (to_jsonb(OLD) - ARRAY['status', 'confirmedAt', 'confirmedByUserId', 'reviewNote', 'updatedAt']) THEN
          RAISE EXCEPTION 'pending_review bank fee core facts cannot be altered during confirmation' USING ERRCODE = '23514';
        END IF;
      END IF;
    ELSIF NEW."status" = 'returned' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'returnedAt', 'returnedByUserId', 'returnReason', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'returnedAt', 'returnedByUserId', 'returnReason', 'updatedAt']) THEN
        RAISE EXCEPTION 'pending_review bank fee core facts cannot be altered when returned' USING ERRCODE = '23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'pending_review bank fee registration can only be confirmed or returned' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD."status" = 'returned' THEN
    IF NEW."status" = 'pending_review' THEN
      IF NEW."revision" <> OLD."revision" + 1
        OR NEW."entryMode" IS DISTINCT FROM OLD."entryMode"
        OR NEW."openingTreatment" IS DISTINCT FROM OLD."openingTreatment"
        OR NEW."id" <> OLD."id"
        OR NEW."code" <> OLD."code"
        OR NEW."createdByUserId" <> OLD."createdByUserId"
        OR NEW."idempotencyKey" <> OLD."idempotencyKey"
        OR NEW."sourceBusinessType" IS DISTINCT FROM OLD."sourceBusinessType"
        OR NEW."sourceBusinessId" IS DISTINCT FROM OLD."sourceBusinessId" THEN
        RAISE EXCEPTION 'returned bank fee resubmit must increment revision and retain identity & openingTreatment' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status" = 'cancelled' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'cancelledAt', 'cancelledByUserId', 'cancelReason', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'cancelledAt', 'cancelledByUserId', 'cancelReason', 'updatedAt']) THEN
        RAISE EXCEPTION 'returned bank fee core facts cannot be altered when cancelled' USING ERRCODE = '23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'returned bank fee registration can only be resubmitted or cancelled' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public."jg_bank_fee_immutable"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "BankFeeRegistration_immutable" ON public."BankFeeRegistration";
CREATE TRIGGER "BankFeeRegistration_immutable"
  BEFORE UPDATE OR DELETE ON public."BankFeeRegistration"
  FOR EACH ROW EXECUTE FUNCTION public."jg_bank_fee_immutable"();

CREATE OR REPLACE FUNCTION public."jg_bank_fee_alloc_immutable"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'bank fee source allocations are immutable' USING ERRCODE = '23514';
END;
$$;

REVOKE ALL ON FUNCTION public."jg_bank_fee_alloc_immutable"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "BankFeeSourceAllocation_immutable" ON public."BankFeeSourceAllocation";
CREATE TRIGGER "BankFeeSourceAllocation_immutable"
  BEFORE UPDATE OR DELETE ON public."BankFeeSourceAllocation"
  FOR EACH ROW EXECUTE FUNCTION public."jg_bank_fee_alloc_immutable"();

-- =============================================================================
-- 4. Upgrade independent 6-table jg_efb_* file guards (+ ExpenseClaimPaymentBatch)
--    Strictly does NOT modify sealed jg_file_business_binding_columns() or FileObject triggers.
-- =============================================================================
CREATE OR REPLACE FUNCTION public.jg_guard_bank_fee_evidence()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  fid TEXT := NEW."evidenceFileId";
BEGIN
  IF fid IS NULL THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(190731, 13);
  IF NOT EXISTS (
    SELECT 1 FROM public."FileObject" f
    WHERE f."id" = fid
      AND f."storageStatus" = 'active'
      AND f."purgeReceiptId" IS NULL
      AND f."supersedesFileObjectId" IS NULL
  ) THEN
    RAISE EXCEPTION '银行扣费登记仅允许绑定在库有效凭证文件' USING ERRCODE = '23514';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public."FileObject" r WHERE r."supersedesFileObjectId" = fid
  ) THEN
    RAISE EXCEPTION '该文件已接入文件替换链，不能绑定至银行扣费单据'
      USING ERRCODE = '23505', CONSTRAINT = 'exclusive_file_business_binding_guard';
  END IF;
  IF public.jg_has_exclusive_file_business_binding(fid)
    OR EXISTS (SELECT 1 FROM public."BankFeeRegistration" x WHERE x."evidenceFileId" = fid AND x."id" <> NEW."id")
    OR EXISTS (SELECT 1 FROM public."PrincipalRepaymentBackfillRecord" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."ProjectCashReturnRegistration" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (
      SELECT 1 FROM public."OfflinePaidBackfillRecord" x
      WHERE fid IN (x."approvalProofFileId", x."paymentVoucherFileId", x."invoiceFileId", x."repaymentVoucherFileId")
    )
    OR EXISTS (SELECT 1 FROM public."RegisteredFundAdvanceReceipt" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."NonOperatingIncomeRegistration" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."RegisteredCompanyTransferExecution" x WHERE x."voucherFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."ExpenseClaimPaymentBatch" x WHERE x."voucherFileId" = fid) THEN
    RAISE EXCEPTION '该文件已绑定其他资金凭证或独占业务事实，不能重复使用'
      USING ERRCODE = '23505', CONSTRAINT = 'exclusive_file_business_binding_guard';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.jg_guard_bank_fee_evidence() FROM PUBLIC;

DROP TRIGGER IF EXISTS jg_efb_bank_fee_evidence ON public."BankFeeRegistration";
CREATE TRIGGER jg_efb_bank_fee_evidence
  BEFORE INSERT OR UPDATE OF "evidenceFileId" ON public."BankFeeRegistration"
  FOR EACH ROW EXECUTE FUNCTION public.jg_guard_bank_fee_evidence();

-- Upgrade #397 RegisteredCompanyTransferExecution voucher guard to cross-check BankFeeRegistration.evidenceFileId
CREATE OR REPLACE FUNCTION public.jg_guard_company_transfer_execution_voucher()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  fid TEXT := NEW."voucherFileId";
BEGIN
  IF fid IS NULL THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(190731, 13);
  IF NOT EXISTS (
    SELECT 1 FROM public."FileObject" f
    WHERE f."id" = fid
      AND f."storageStatus" = 'active'
      AND f."purgeReceiptId" IS NULL
      AND f."supersedesFileObjectId" IS NULL
  ) THEN
    RAISE EXCEPTION '公司互转实付仅允许绑定在库有效回单文件' USING ERRCODE = '23514';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public."FileObject" r WHERE r."supersedesFileObjectId" = fid
  ) THEN
    RAISE EXCEPTION '该文件已接入文件替换链，不能绑定至公司互转实付单据'
      USING ERRCODE = '23505', CONSTRAINT = 'exclusive_file_business_binding_guard';
  END IF;
  IF public.jg_has_exclusive_file_business_binding(fid)
    OR EXISTS (SELECT 1 FROM public."RegisteredCompanyTransferExecution" x WHERE x."voucherFileId" = fid AND x."id" <> NEW."id")
    OR EXISTS (SELECT 1 FROM public."BankFeeRegistration" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."ProjectCashReturnRegistration" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (
      SELECT 1 FROM public."OfflinePaidBackfillRecord" x
      WHERE fid IN (x."approvalProofFileId", x."paymentVoucherFileId", x."invoiceFileId", x."repaymentVoucherFileId")
    )
    OR EXISTS (SELECT 1 FROM public."RegisteredFundAdvanceReceipt" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."NonOperatingIncomeRegistration" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."PrincipalRepaymentBackfillRecord" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."ExpenseClaimPaymentBatch" x WHERE x."voucherFileId" = fid) THEN
    RAISE EXCEPTION '该文件已绑定其他资金凭证或独占业务事实，不能重复使用'
      USING ERRCODE = '23505', CONSTRAINT = 'exclusive_file_business_binding_guard';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.jg_guard_company_transfer_execution_voucher() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.jg_guard_principal_repayment_backfill_evidence()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  fid TEXT := NEW."evidenceFileId";
BEGIN
  IF fid IS NULL THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(190731, 13);
  IF NOT EXISTS (
    SELECT 1 FROM public."FileObject" f
    WHERE f."id" = fid
      AND f."storageStatus" = 'active'
      AND f."purgeReceiptId" IS NULL
      AND f."supersedesFileObjectId" IS NULL
  ) THEN
    RAISE EXCEPTION '已归还本金补录仅允许绑定在库有效凭证文件' USING ERRCODE = '23514';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public."FileObject" r WHERE r."supersedesFileObjectId" = fid
  ) THEN
    RAISE EXCEPTION '该文件已接入文件替换链，不能绑定至已归还本金补录单据'
      USING ERRCODE = '23505', CONSTRAINT = 'exclusive_file_business_binding_guard';
  END IF;
  IF public.jg_has_exclusive_file_business_binding(fid)
    OR EXISTS (SELECT 1 FROM public."PrincipalRepaymentBackfillRecord" x WHERE x."evidenceFileId" = fid AND x."id" <> NEW."id")
    OR EXISTS (SELECT 1 FROM public."BankFeeRegistration" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."ProjectCashReturnRegistration" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (
      SELECT 1 FROM public."OfflinePaidBackfillRecord" x
      WHERE fid IN (x."approvalProofFileId", x."paymentVoucherFileId", x."invoiceFileId", x."repaymentVoucherFileId")
    )
    OR EXISTS (SELECT 1 FROM public."RegisteredFundAdvanceReceipt" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."NonOperatingIncomeRegistration" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."ExpenseClaimPaymentBatch" x WHERE x."voucherFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."RegisteredCompanyTransferExecution" x WHERE x."voucherFileId" = fid) THEN
    RAISE EXCEPTION '该文件已绑定其他资金凭证或独占业务事实，不能重复使用'
      USING ERRCODE = '23505', CONSTRAINT = 'exclusive_file_business_binding_guard';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.jg_guard_principal_repayment_backfill_evidence() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.jg_guard_project_cash_return_evidence()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  fid TEXT := NEW."evidenceFileId";
BEGIN
  IF fid IS NULL THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(190731, 13);
  IF NOT EXISTS (
    SELECT 1 FROM public."FileObject" f
    WHERE f."id" = fid
      AND f."storageStatus" = 'active'
      AND f."purgeReceiptId" IS NULL
      AND f."supersedesFileObjectId" IS NULL
  ) THEN
    RAISE EXCEPTION '项目现金回流登记仅允许绑定在库有效凭证文件' USING ERRCODE = '23514';
  END IF;
  IF public.jg_has_exclusive_file_business_binding(fid)
    OR EXISTS (SELECT 1 FROM public."ProjectCashReturnRegistration" x WHERE x."evidenceFileId" = fid AND x."id" <> NEW."id")
    OR EXISTS (
      SELECT 1 FROM public."OfflinePaidBackfillRecord" x
      WHERE fid IN (x."approvalProofFileId", x."paymentVoucherFileId", x."invoiceFileId", x."repaymentVoucherFileId")
    )
    OR EXISTS (SELECT 1 FROM public."RegisteredFundAdvanceReceipt" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."NonOperatingIncomeRegistration" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."PrincipalRepaymentBackfillRecord" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."BankFeeRegistration" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."ExpenseClaimPaymentBatch" x WHERE x."voucherFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."RegisteredCompanyTransferExecution" x WHERE x."voucherFileId" = fid) THEN
    RAISE EXCEPTION '该文件已绑定其他资金凭证或独占业务事实，不能重复使用'
      USING ERRCODE = '23505', CONSTRAINT = 'exclusive_file_business_binding_guard';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.jg_guard_project_cash_return_evidence() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public."jg_guard_offline_paid_backfill_files"()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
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
    IF public.jg_has_exclusive_file_business_binding(fid)
      OR EXISTS (
        SELECT 1 FROM public."OfflinePaidBackfillRecord" x
        WHERE x."id" <> NEW."id"
          AND fid IN (x."approvalProofFileId", x."paymentVoucherFileId", x."invoiceFileId", x."repaymentVoucherFileId")
      )
      OR EXISTS (SELECT 1 FROM public."ProjectCashReturnRegistration" x WHERE x."evidenceFileId" = fid)
      OR EXISTS (SELECT 1 FROM public."RegisteredFundAdvanceReceipt" x WHERE x."evidenceFileId" = fid)
      OR EXISTS (SELECT 1 FROM public."NonOperatingIncomeRegistration" x WHERE x."evidenceFileId" = fid)
      OR EXISTS (SELECT 1 FROM public."PrincipalRepaymentBackfillRecord" x WHERE x."evidenceFileId" = fid)
      OR EXISTS (SELECT 1 FROM public."BankFeeRegistration" x WHERE x."evidenceFileId" = fid)
      OR EXISTS (SELECT 1 FROM public."ExpenseClaimPaymentBatch" x WHERE x."voucherFileId" = fid)
      OR EXISTS (SELECT 1 FROM public."RegisteredCompanyTransferExecution" x WHERE x."voucherFileId" = fid) THEN
      RAISE EXCEPTION '该文件已绑定其他资金凭证或独占业务事实，不能重复用于补录单据'
        USING ERRCODE = '23505', CONSTRAINT = 'exclusive_file_business_binding_guard';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public."jg_guard_offline_paid_backfill_files"() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.jg_guard_registered_fund_advance_evidence()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  fid TEXT := NEW."evidenceFileId";
BEGIN
  IF fid IS NULL THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(190731, 13);
  IF NOT EXISTS (
    SELECT 1 FROM public."FileObject" f
    WHERE f."id" = fid
      AND f."storageStatus" = 'active'
      AND f."purgeReceiptId" IS NULL
      AND f."supersedesFileObjectId" IS NULL
  ) THEN
    RAISE EXCEPTION '垫资/借款登记仅允许绑定在库有效凭证文件' USING ERRCODE = '23514';
  END IF;
  IF public.jg_has_exclusive_file_business_binding(fid)
    OR EXISTS (SELECT 1 FROM public."RegisteredFundAdvanceReceipt" x WHERE x."evidenceFileId" = fid AND x."id" <> NEW."id")
    OR EXISTS (SELECT 1 FROM public."ProjectCashReturnRegistration" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (
      SELECT 1 FROM public."OfflinePaidBackfillRecord" x
      WHERE fid IN (x."approvalProofFileId", x."paymentVoucherFileId", x."invoiceFileId", x."repaymentVoucherFileId")
    )
    OR EXISTS (SELECT 1 FROM public."NonOperatingIncomeRegistration" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."PrincipalRepaymentBackfillRecord" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."BankFeeRegistration" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."ExpenseClaimPaymentBatch" x WHERE x."voucherFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."RegisteredCompanyTransferExecution" x WHERE x."voucherFileId" = fid) THEN
    RAISE EXCEPTION '该文件已绑定其他资金凭证或独占业务事实，不能重复使用'
      USING ERRCODE = '23505', CONSTRAINT = 'exclusive_file_business_binding_guard';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.jg_guard_registered_fund_advance_evidence() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.jg_guard_non_operating_income_evidence()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  fid TEXT := NEW."evidenceFileId";
BEGIN
  IF fid IS NULL THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(190731, 13);
  IF NOT EXISTS (
    SELECT 1 FROM public."FileObject" f
    WHERE f."id" = fid
      AND f."storageStatus" = 'active'
      AND f."purgeReceiptId" IS NULL
      AND f."supersedesFileObjectId" IS NULL
  ) THEN
    RAISE EXCEPTION '营业外收入登记仅允许绑定在库有效凭证文件' USING ERRCODE = '23514';
  END IF;
  IF public.jg_has_exclusive_file_business_binding(fid)
    OR EXISTS (SELECT 1 FROM public."NonOperatingIncomeRegistration" x WHERE x."evidenceFileId" = fid AND x."id" <> NEW."id")
    OR EXISTS (SELECT 1 FROM public."ProjectCashReturnRegistration" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (
      SELECT 1 FROM public."OfflinePaidBackfillRecord" x
      WHERE fid IN (x."approvalProofFileId", x."paymentVoucherFileId", x."invoiceFileId", x."repaymentVoucherFileId")
    )
    OR EXISTS (SELECT 1 FROM public."RegisteredFundAdvanceReceipt" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."PrincipalRepaymentBackfillRecord" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."BankFeeRegistration" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."ExpenseClaimPaymentBatch" x WHERE x."voucherFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."RegisteredCompanyTransferExecution" x WHERE x."voucherFileId" = fid) THEN
    RAISE EXCEPTION '该文件已绑定其他资金凭证或独占业务事实，不能重复使用'
      USING ERRCODE = '23505', CONSTRAINT = 'exclusive_file_business_binding_guard';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.jg_guard_non_operating_income_evidence() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.jg_efb_expense_claim_payment_batch_voucher()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  fid TEXT := NULLIF(btrim(NEW."voucherFileId"), '');
  binding RECORD;
  binding_exists BOOLEAN;
BEGIN
  IF TG_OP = 'INSERT' AND (
    NEW."scopeKey" = 'public_cash'
    OR EXISTS (
      SELECT 1
      FROM public."RegisteredFundAccount" a
      WHERE a."id" = NEW."accountId"
        AND (a."kind" = 'public_cash' OR a."scopeKey" = 'public_cash')
    )
  ) THEN
    IF current_setting('jiangkong.public_cash_batch_xid', true) IS DISTINCT FROM txid_current()::text
      OR NOT EXISTS (
        SELECT 1
        FROM public.jg_expense_public_cash_batch_witness w
        WHERE w.batch_id = NEW."id"
          AND w.transaction_id = txid_current()
      ) THEN
      RAISE EXCEPTION '公共现金合并实付必须通过受控公共现金过程写入' USING ERRCODE = '42501';
    END IF;
  END IF;

  IF fid IS NULL THEN
    RAISE EXCEPTION '合并实付必须绑定共同付款凭证文件' USING ERRCODE = '23514';
  END IF;

  PERFORM pg_advisory_xact_lock(190731, 13);

  IF NOT EXISTS (
    SELECT 1
    FROM public."FileObject" f
    WHERE f."id" = fid
      AND f."storageStatus" = 'active'
      AND f."purgeReceiptId" IS NULL
      AND f."supersedesFileObjectId" IS NULL
      AND f."uploadedByUserId" = NEW."recordedByUserId"
    FOR UPDATE OF f
  ) THEN
    RAISE EXCEPTION '合并实付共同回单仅允许绑定登记人本人上传的在库有效文件' USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public."FileObject" r
    WHERE r."supersedesFileObjectId" = fid
  ) THEN
    RAISE EXCEPTION '该文件已接入文件替换链，不能再绑定独占业务事实'
      USING ERRCODE = '23505', CONSTRAINT = 'exclusive_file_business_binding_guard';
  END IF;

  FOR binding IN
    SELECT * FROM public.jg_file_business_collision_columns()
  LOOP
    IF binding."tableName" = 'ContractSignedChange' THEN
      CONTINUE;
    ELSIF binding."tableName" = 'ProjectOwnerSettlementEntry' AND binding."columnName" = 'voucherFileId' THEN
      binding_exists := public.jg_project_owner_settlement_voucher_bound(fid);
    ELSIF to_regclass(format('public.%I', binding."tableName")) IS NOT NULL THEN
      EXECUTE format(
        'SELECT EXISTS (SELECT 1 FROM public.%I WHERE %I = $1)',
        binding."tableName",
        binding."columnName"
      )
      INTO binding_exists
      USING fid;
    ELSE
      binding_exists := false;
    END IF;

    IF binding_exists THEN
      RAISE EXCEPTION '该文件已绑定其他业务记录，不能重复使用'
        USING ERRCODE = '23505', CONSTRAINT = 'exclusive_file_business_binding_guard';
    END IF;
  END LOOP;

  IF EXISTS (SELECT 1 FROM public."SpotProcurementPaymentArchiveFile" x WHERE x."fileId" = fid)
    OR EXISTS (SELECT 1 FROM public."InvoiceEvidenceRepairResolution" x WHERE x."replacementFileId" = fid)
    OR EXISTS (
      SELECT 1
      FROM public."ContractSignedChange" c
      JOIN public."ContractFormalFile" f ON f."id" = c."appendixFormalFileId"
      WHERE f."fileId" = fid
    )
    OR EXISTS (SELECT 1 FROM public."TemporaryContractAdvanceAttachment" x WHERE x."fileId" = fid)
    OR EXISTS (SELECT 1 FROM public."TemporaryContractAdvanceExecution" x WHERE x."voucherFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."TemporaryContractAdvanceRefund" x WHERE x."voucherFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."ContractEconomicReviewFileReference" x WHERE x."fileId" = fid)
    OR EXISTS (SELECT 1 FROM public."ProjectOwnerContractSupplement" x WHERE x."fileId" = fid)
    OR EXISTS (SELECT 1 FROM public."ExternalContractApplicationFile" x WHERE x."fileId" = fid)
    OR EXISTS (SELECT 1 FROM public."ProjectCashReturnRegistration" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (
      SELECT 1 FROM public."OfflinePaidBackfillRecord" x
      WHERE fid IN (x."approvalProofFileId", x."paymentVoucherFileId", x."invoiceFileId", x."repaymentVoucherFileId")
    )
    OR EXISTS (SELECT 1 FROM public."RegisteredFundAdvanceReceipt" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."NonOperatingIncomeRegistration" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."PrincipalRepaymentBackfillRecord" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."RegisteredCompanyTransferExecution" x WHERE x."voucherFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."BankFeeRegistration" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."ExpenseClaimPaymentBatch" x WHERE x."voucherFileId" = fid AND x."id" <> NEW."id")
  THEN
    RAISE EXCEPTION '该文件已绑定其他资金凭证或独占业务事实，不能重复使用'
      USING ERRCODE = '23505', CONSTRAINT = 'exclusive_file_business_binding_guard';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.jg_efb_expense_claim_payment_batch_voucher() FROM PUBLIC;

-- Back-patch body-only of 9-parameter jg_record_expense_public_cash_voucher (preserving exact signature & grants)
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
    OR p_paid_at::date > (clock_timestamp() AT TIME ZONE 'Asia/Shanghai')::date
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
    )
    OR EXISTS (SELECT FROM public."PrincipalRepaymentBackfillRecord" x WHERE x."evidenceFileId" = p_file)
    OR EXISTS (SELECT FROM public."RegisteredCompanyTransferExecution" x WHERE x."voucherFileId" = p_file)
    OR EXISTS (SELECT FROM public."BankFeeRegistration" x WHERE x."evidenceFileId" = p_file)
    OR EXISTS (SELECT FROM public."ExpenseClaimPaymentBatch" batch WHERE batch."voucherFileId" = p_file) THEN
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

-- Back-patch body-only of 15-parameter jg_record_expense_public_cash_batch_voucher (preserving exact signature & grants)
CREATE OR REPLACE FUNCTION public.jg_record_expense_public_cash_batch_voucher(
  p_batch_id text,
  p_code text,
  p_idempotency_key text,
  p_payload_fingerprint text,
  p_actor text,
  p_payee_identity_key text,
  p_payee_display_name text,
  p_paid_at timestamp,
  p_method text,
  p_file text,
  p_note text,
  p_previous_registration text,
  p_items jsonb,
  p_secret text,
  p_opening_treatment text DEFAULT 'not_included'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $cash_batch_write$
DECLARE
  secret_hash text;
  cash_account_id text;
  item_count integer;
  claim_ids text[];
  locked_count integer;
  claim_row record;
  item_record record;
  amount_refunded numeric;
  total_cents bigint := 0;
  new_execution_id text;
  executions_json jsonb := '[]'::jsonb;
  opening_treatment text := coalesce(nullif(btrim(p_opening_treatment), ''), 'not_included');
  binding RECORD;
  binding_exists BOOLEAN;
BEGIN
  SELECT "secretHash" INTO secret_hash FROM public."OperatingLedgerWriteSecret" WHERE id = 1;
  IF pg_trigger_depth() <> 0 OR current_setting('session_replication_role') <> 'origin'
    OR (session_user <> current_user AND has_schema_privilege(session_user, 'public', 'CREATE'))
    OR secret_hash IS NULL OR p_secret IS NULL
    OR public.crypt(p_secret, secret_hash) IS DISTINCT FROM secret_hash THEN
    RAISE EXCEPTION 'EXPENSE_PUBLIC_CASH_VOUCHER_AUTHORITY' USING ERRCODE = '42501';
  END IF;

  IF opening_treatment NOT IN ('not_included', 'included_in_opening') THEN
    RAISE EXCEPTION 'EXPENSE_PUBLIC_CASH_VOUCHER_CLAIM' USING ERRCODE = '23514';
  END IF;

  IF nullif(btrim(p_batch_id), '') IS NULL
    OR nullif(btrim(p_code), '') IS NULL
    OR nullif(btrim(p_idempotency_key), '') IS NULL
    OR NOT coalesce(p_payload_fingerprint ~ '^[0-9a-f]{64}$', false)
    OR nullif(btrim(p_payee_identity_key), '') IS NULL
    OR nullif(btrim(p_payee_display_name), '') IS NULL
    OR p_paid_at IS NULL
    OR p_paid_at::date > (clock_timestamp() AT TIME ZONE 'Asia/Shanghai')::date
    OR nullif(btrim(p_method), '') IS NULL
    OR nullif(btrim(p_previous_registration), '') IS NULL
    OR p_items IS NULL
    OR jsonb_typeof(p_items) <> 'array' THEN
    RAISE EXCEPTION 'EXPENSE_PUBLIC_CASH_VOUCHER_CLAIM' USING ERRCODE = '23514';
  END IF;

  item_count := jsonb_array_length(p_items);
  IF item_count < 2 OR item_count > 50 THEN
    RAISE EXCEPTION 'EXPENSE_PUBLIC_CASH_VOUCHER_CLAIM' USING ERRCODE = '23514';
  END IF;

  SELECT array_agg(elem->>'expenseClaimId' ORDER BY elem->>'expenseClaimId')
  INTO claim_ids
  FROM jsonb_array_elements(p_items) AS elem;

  IF claim_ids IS NULL OR cardinality(claim_ids) <> item_count
    OR (SELECT count(DISTINCT cid) FROM unnest(claim_ids) AS cid) <> item_count
    OR EXISTS (SELECT 1 FROM unnest(claim_ids) AS cid WHERE nullif(btrim(cid), '') IS NULL) THEN
    RAISE EXCEPTION 'EXPENSE_PUBLIC_CASH_VOUCHER_CLAIM' USING ERRCODE = '23514';
  END IF;

  SELECT account.id INTO cash_account_id
  FROM public."RegisteredFundAccount" account
  JOIN public."PublicCashCustody" custody ON custody."accountId" = account.id
  JOIN public."User" keeper ON keeper.id = custody."currentCustodianId" AND keeper."isActive"
  JOIN public."UserPosition" assignment ON assignment."userId" = keeper.id AND assignment."projectId" IS NULL
  JOIN public."Position" position ON position.id = assignment."positionId" AND position.key = 'comprehensive_director'
  WHERE account.kind = 'public_cash' AND account."scopeKey" = 'public_cash'
    AND account."companyEntityId" IS NULL AND keeper.id = p_actor;
  IF cash_account_id IS NULL THEN
    RAISE EXCEPTION 'EXPENSE_PUBLIC_CASH_VOUCHER_KEEPER' USING ERRCODE = '42501';
  END IF;

  locked_count := 0;
  FOR claim_row IN
    SELECT claim.id, claim."companyPayableAmountCents", claim."fundedAmountCents"
    FROM public."ExpenseClaim" claim
    JOIN public."ApprovalInstance" approval ON approval.id = claim."approvalInstanceId"
      AND approval."businessId" = claim.id AND approval."businessType" = 'expense_claim'
      AND approval."flowType" = 'expense_claim.approve' AND approval.status = 'approved'
    WHERE claim.id = ANY(claim_ids)
      AND claim."approvedAt" IS NOT NULL AND claim."voidedAt" IS NULL
      AND claim."claimType" = 'reimbursement'
      AND claim.status IN ('approved_pending_payment', 'partially_paid')
      AND (claim."companyEntityId" IS NULL OR btrim(coalesce(claim."companyEntityNameSnapshot", '')) <> '')
    ORDER BY claim.id ASC
    FOR UPDATE OF claim
  LOOP
    locked_count := locked_count + 1;
  END LOOP;

  IF locked_count <> item_count THEN
    RAISE EXCEPTION 'EXPENSE_PUBLIC_CASH_VOUCHER_CLAIM' USING ERRCODE = '23514';
  END IF;

  FOR item_record IN
    SELECT
      elem->>'expenseClaimId' AS claim_id,
      (elem->>'amountCents')::bigint AS item_amount_cents
    FROM jsonb_array_elements(p_items) AS elem
    ORDER BY elem->>'expenseClaimId' ASC
  LOOP
    SELECT claim.id, claim."companyPayableAmountCents", claim."fundedAmountCents"
    INTO STRICT claim_row
    FROM public."ExpenseClaim" claim
    WHERE claim.id = item_record.claim_id;

    SELECT coalesce(sum(refund."amountCents"), 0) INTO amount_refunded
    FROM public."PaymentExecutionRefund" refund
    JOIN public."ExpenseClaimPaymentExecution" execution ON execution.id = refund."expenseClaimPaymentExecutionId"
    WHERE refund."executionType" = 'expense_claim_payment_execution'
      AND execution."expenseClaimId" = item_record.claim_id;

    IF item_record.item_amount_cents IS NULL OR item_record.item_amount_cents <= 0
      OR claim_row."companyPayableAmountCents" < 0 OR claim_row."fundedAmountCents" < 0
      OR amount_refunded < 0 OR amount_refunded > claim_row."fundedAmountCents"
      OR item_record.item_amount_cents IS DISTINCT FROM (
        claim_row."companyPayableAmountCents" - claim_row."fundedAmountCents" + amount_refunded
      ) THEN
      RAISE EXCEPTION 'EXPENSE_PUBLIC_CASH_VOUCHER_CLAIM' USING ERRCODE = '23514';
    END IF;

    total_cents := total_cents + item_record.item_amount_cents;
  END LOOP;

  IF total_cents <= 0 THEN
    RAISE EXCEPTION 'EXPENSE_PUBLIC_CASH_VOUCHER_CLAIM' USING ERRCODE = '23514';
  END IF;

  PERFORM pg_advisory_xact_lock(190731, 13);
  PERFORM FROM public."FileObject" file
  WHERE file.id = p_file
    AND file."uploadedByUserId" = p_actor
    AND file."storageStatus" = 'active'
    AND file."purgeReceiptId" IS NULL
    AND file."supersedesFileObjectId" IS NULL
  FOR UPDATE OF file;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'EXPENSE_PUBLIC_CASH_VOUCHER_FILE' USING ERRCODE = '23514';
  END IF;

  IF EXISTS (SELECT 1 FROM public."FileObject" r WHERE r."supersedesFileObjectId" = p_file) THEN
    RAISE EXCEPTION 'EXPENSE_PUBLIC_CASH_VOUCHER_COLLISION' USING ERRCODE = 'P0A24';
  END IF;

  FOR binding IN
    SELECT * FROM public.jg_file_business_collision_columns()
  LOOP
    IF binding."tableName" = 'ContractSignedChange' THEN
      CONTINUE;
    ELSIF binding."tableName" = 'ProjectOwnerSettlementEntry' AND binding."columnName" = 'voucherFileId' THEN
      binding_exists := public.jg_project_owner_settlement_voucher_bound(p_file);
    ELSIF to_regclass(format('public.%I', binding."tableName")) IS NOT NULL THEN
      EXECUTE format(
        'SELECT EXISTS (SELECT 1 FROM public.%I WHERE %I = $1)',
        binding."tableName",
        binding."columnName"
      )
      INTO binding_exists
      USING p_file;
    ELSE
      binding_exists := false;
    END IF;
    IF binding_exists THEN
      RAISE EXCEPTION 'EXPENSE_PUBLIC_CASH_VOUCHER_COLLISION' USING ERRCODE = 'P0A24';
    END IF;
  END LOOP;

  IF EXISTS (SELECT FROM public."SpotProcurementPaymentArchiveFile" archive WHERE archive."fileId" = p_file)
    OR EXISTS (SELECT FROM public."InvoiceEvidenceRepairResolution" repair WHERE repair."replacementFileId" = p_file)
    OR EXISTS (
      SELECT FROM public."ContractSignedChange" change
      JOIN public."ContractFormalFile" formal ON formal.id = change."appendixFormalFileId"
      WHERE formal."fileId" = p_file
    )
    OR EXISTS (SELECT FROM public."TemporaryContractAdvanceAttachment" x WHERE x."fileId" = p_file)
    OR EXISTS (SELECT FROM public."TemporaryContractAdvanceExecution" x WHERE x."voucherFileId" = p_file)
    OR EXISTS (SELECT FROM public."TemporaryContractAdvanceRefund" x WHERE x."voucherFileId" = p_file)
    OR EXISTS (SELECT FROM public."ContractEconomicReviewFileReference" x WHERE x."fileId" = p_file)
    OR EXISTS (SELECT FROM public."ProjectOwnerContractSupplement" x WHERE x."fileId" = p_file)
    OR EXISTS (SELECT FROM public."ExternalContractApplicationFile" x WHERE x."fileId" = p_file)
    OR EXISTS (SELECT FROM public."ProjectCashReturnRegistration" x WHERE x."evidenceFileId" = p_file)
    OR EXISTS (
      SELECT FROM public."OfflinePaidBackfillRecord" x
      WHERE p_file IN (x."approvalProofFileId", x."paymentVoucherFileId", x."invoiceFileId", x."repaymentVoucherFileId")
    )
    OR EXISTS (SELECT FROM public."RegisteredFundAdvanceReceipt" x WHERE x."evidenceFileId" = p_file)
    OR EXISTS (SELECT FROM public."NonOperatingIncomeRegistration" x WHERE x."evidenceFileId" = p_file)
    OR EXISTS (SELECT FROM public."PrincipalRepaymentBackfillRecord" x WHERE x."evidenceFileId" = p_file)
    OR EXISTS (SELECT FROM public."RegisteredCompanyTransferExecution" x WHERE x."voucherFileId" = p_file)
    OR EXISTS (SELECT FROM public."BankFeeRegistration" x WHERE x."evidenceFileId" = p_file)
    OR EXISTS (SELECT FROM public."ExpenseClaimPaymentBatch" x WHERE x."voucherFileId" = p_file) THEN
    RAISE EXCEPTION 'EXPENSE_PUBLIC_CASH_VOUCHER_COLLISION' USING ERRCODE = 'P0A24';
  END IF;

  INSERT INTO public.jg_expense_public_cash_batch_witness (
    batch_id, expected_registration_id, opening_treatment, expected_count, expected_total_cents, transaction_id
  ) VALUES (
    p_batch_id, p_previous_registration, opening_treatment, item_count, total_cents, txid_current()
  );

  PERFORM set_config('jiangkong.public_cash_batch_xid', txid_current()::text, true);

  INSERT INTO public."ExpenseClaimPaymentBatch" (
    "id", "code", "idempotencyKey", "payloadFingerprint", "voucherFileId",
    "accountId", "scopeKey", "actualPayerCompanyId", "actualPayerName",
    "payeeIdentityKey", "payeeDisplayName", "paymentMethod", "paidAt",
    "totalAmountCents", "claimCount", "note", "recordedByUserId"
  ) VALUES (
    p_batch_id, p_code, p_idempotency_key, p_payload_fingerprint, p_file,
    cash_account_id, 'public_cash', NULL, '公共现金',
    p_payee_identity_key, p_payee_display_name, p_method, p_paid_at,
    total_cents, item_count, p_note, p_actor
  );

  PERFORM set_config('jiangkong.public_cash_batch_xid', '', true);

  FOR item_record IN
    SELECT
      elem->>'expenseClaimId' AS claim_id,
      (elem->>'amountCents')::bigint AS item_amount_cents
    FROM jsonb_array_elements(p_items) AS elem
    ORDER BY elem->>'expenseClaimId' ASC
  LOOP
    new_execution_id := gen_random_uuid()::text;
    INSERT INTO public."ExpenseClaimPaymentExecution" (
      "id", "expenseClaimId", "amountCents", "paidAt", "paymentMethod",
      "voucherFileId", "paymentBatchId", "recordedByUserId", "note"
    ) VALUES (
      new_execution_id, item_record.claim_id, item_record.item_amount_cents, p_paid_at, p_method,
      NULL, p_batch_id, p_actor, p_note
    );
    executions_json := executions_json || jsonb_build_array(
      jsonb_build_object(
        'id', new_execution_id,
        'expenseClaimId', item_record.claim_id,
        'amountCents', item_record.item_amount_cents::text
      )
    );
  END LOOP;

  RETURN jsonb_build_object(
    'batchId', p_batch_id,
    'executions', executions_json,
    'totalAmountCents', total_cents
  );
END;
$cash_batch_write$;

-- =============================================================================
-- 5. Least-privilege runtime & backup grants
-- =============================================================================
DO $$
DECLARE
  runtime_oid REGROLE := to_regrole('jiangkong_runtime');
  backup_oid REGROLE := to_regrole('jiangkong_backup_reader');
BEGIN
  IF runtime_oid IS NOT NULL THEN
    REVOKE ALL ON TABLE public."BankFeeRegistration" FROM jiangkong_runtime;
    REVOKE ALL ON TABLE public."BankFeeSourceAllocation" FROM jiangkong_runtime;

    GRANT SELECT, INSERT, UPDATE ON TABLE public."BankFeeRegistration" TO jiangkong_runtime;
    GRANT SELECT, INSERT, UPDATE ON TABLE public."BankFeeSourceAllocation" TO jiangkong_runtime;

    IF pg_catalog.has_table_privilege(runtime_oid, 'public."BankFeeRegistration"', 'DELETE')
      OR pg_catalog.has_table_privilege(runtime_oid, 'public."BankFeeSourceAllocation"', 'DELETE') THEN
      RAISE EXCEPTION 'jiangkong_runtime must NOT hold DELETE privilege on bank fee tables';
    END IF;
  END IF;

  IF backup_oid IS NOT NULL THEN
    REVOKE ALL ON TABLE public."BankFeeRegistration" FROM jiangkong_backup_reader;
    REVOKE ALL ON TABLE public."BankFeeSourceAllocation" FROM jiangkong_backup_reader;

    GRANT SELECT ON TABLE public."BankFeeRegistration" TO jiangkong_backup_reader;
    GRANT SELECT ON TABLE public."BankFeeSourceAllocation" TO jiangkong_backup_reader;
  END IF;
END
$$;

COMMIT;
