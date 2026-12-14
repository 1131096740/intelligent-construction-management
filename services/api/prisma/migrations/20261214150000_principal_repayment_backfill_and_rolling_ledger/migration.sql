-- Migration #396: Principal Repayment Backfill & Contributor Rolling Principal Ledger (#784)
-- Strictly follows #395 (20261214020000_upward_remittance_fund_account_linkage).
--
-- Scope:
--   1. RegisteredPrincipalContributorLock (canonical contributor serialization lock)
--   2. RegisteredFundAdvanceReceipt.contributorKey backfill + new-write guard
--   3. PrincipalRepaymentBackfillRecord & PrincipalRepaymentBackfillSourceAllocation
--   4. Extend FundAccountBalanceRegistration_transfer_kind_check
--      with principal_repayment_backfill & principal_repayment_backfill_reversal
--   5. Balance conservation, source batch lineage reversal & cross-correction block triggers
--   6. Upgrade jg_registered_principal_return_application_check() for contributor-level INSERT cap
--   7. Upgrade independent 5-table jg_efb_* file guards (+ ExpenseClaimPaymentBatch procs)
--      WITHOUT touching sealed jg_file_business_binding_columns() or FileObject triggers
--   8. Least-privilege grants for jiangkong_runtime and jiangkong_backup_reader

BEGIN;

-- =============================================================================
-- 1. RegisteredPrincipalContributorLock
-- =============================================================================
CREATE TABLE public."RegisteredPrincipalContributorLock" (
  "contributorKey" TEXT PRIMARY KEY,
  "writeRevision"  BIGINT NOT NULL DEFAULT 1,
  "updatedAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "RegisteredPrincipalContributorLock_key_chk" CHECK (
    nullif(btrim("contributorKey"), '') IS NOT NULL
  )
);

REVOKE ALL ON TABLE public."RegisteredPrincipalContributorLock" FROM PUBLIC;

-- =============================================================================
-- 2. Upgrade RegisteredFundAdvanceReceipt with contributorKey backfill & guard
-- =============================================================================
ALTER TABLE public."RegisteredFundAdvanceReceipt"
  ADD COLUMN "contributorKey" TEXT;

ALTER TABLE public."RegisteredFundAdvanceReceipt"
  DISABLE TRIGGER "RegisteredFundAdvanceReceipt_immutable";

UPDATE public."RegisteredFundAdvanceReceipt"
SET "contributorKey" = CASE
  WHEN "contributorKind" IN ('company', 'construction_enterprise')
    THEN "contributorKind" || ':' || btrim("contributorId")
  WHEN "contributorKind" IN ('person', 'other')
    THEN "contributorKind" || ':' || regexp_replace(
      btrim(replace(coalesce("contributorNameSnapshot", ''), chr(12288), ' ')),
      '\s+',
      ' ',
      'g'
    )
  ELSE NULL
END;

ALTER TABLE public."RegisteredFundAdvanceReceipt"
  ENABLE TRIGGER "RegisteredFundAdvanceReceipt_immutable";

ALTER TABLE public."RegisteredFundAdvanceReceipt"
  DROP CONSTRAINT IF EXISTS "RegisteredFundAdvanceReceipt_contributorKey_check",
  ADD CONSTRAINT "RegisteredFundAdvanceReceipt_contributorKey_check" CHECK (
    ("contributorKind" = 'unknown' AND "contributorKey" IS NULL)
    OR (
      "contributorKind" <> 'unknown'
      AND "contributorKey" IS NOT NULL
      AND nullif(btrim("contributorKey"), '') IS NOT NULL
      AND "contributorKey" LIKE ("contributorKind" || ':%')
      AND length("contributorKey") > length("contributorKind") + 1
    )
  );

CREATE INDEX IF NOT EXISTS "RegisteredFundAdvance_contrib_status_received_idx"
  ON public."RegisteredFundAdvanceReceipt"("contributorKey", "status", "receivedOn");

CREATE OR REPLACE FUNCTION public."jg_registered_fund_advance_rolling_guard"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' OR (TG_OP = 'UPDATE' AND OLD."status" = 'returned' AND NEW."status" = 'pending_review') THEN
    IF NEW."historicalRepaymentStatus" <> 'unrepaid' OR NEW."historicalRepaidYuan" <> 0 THEN
      RAISE EXCEPTION '新建或重提垫资/借款单不得自带接管前已还金额，请使用已归还本金补录单登记' USING ERRCODE = '23514';
    END IF;
    IF NEW."openingTreatment" = 'included_in_opening' AND NEW."contributorKind" = 'unknown' THEN
      RAISE EXCEPTION '历史未归还垫资/借款单必须明确具体出资方（不可为待核对/未知）' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public."jg_registered_fund_advance_rolling_guard"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "RegisteredFundAdvanceReceipt_rolling_guard" ON public."RegisteredFundAdvanceReceipt";
CREATE TRIGGER "RegisteredFundAdvanceReceipt_rolling_guard"
  BEFORE INSERT OR UPDATE ON public."RegisteredFundAdvanceReceipt"
  FOR EACH ROW EXECUTE FUNCTION public."jg_registered_fund_advance_rolling_guard"();

-- =============================================================================
-- 3. PrincipalRepaymentBackfillRecord & PrincipalRepaymentBackfillSourceAllocation
-- =============================================================================
CREATE TABLE public."PrincipalRepaymentBackfillRecord" (
  "id"                      TEXT PRIMARY KEY,
  "code"                    TEXT NOT NULL,
  "status"                  TEXT NOT NULL,
  "revision"                INTEGER NOT NULL DEFAULT 1,
  "contributorKey"          TEXT NOT NULL,
  "contributorKind"         TEXT NOT NULL,
  "contributorId"           TEXT,
  "contributorNameSnapshot" TEXT NOT NULL,
  "amountYuan"              NUMERIC(24,4) NOT NULL,
  "paidOn"                  TEXT NOT NULL,
  "paymentChannel"          TEXT NOT NULL,
  "openingTreatment"        TEXT NOT NULL,
  "anchorAsOfDate"          TEXT,
  "accountId"               TEXT,
  "scopeKey"                TEXT,
  "accountNameSnapshot"     TEXT,
  "companyEntityId"         TEXT,
  "externalChannelLabel"    TEXT,
  "thirdPartyPayeeEnabled"  BOOLEAN NOT NULL DEFAULT false,
  "actualPayeeName"         TEXT,
  "thirdPartyPayeeBasis"    TEXT,
  "evidenceReference"       TEXT NOT NULL,
  "evidenceFileId"          TEXT,
  "note"                    TEXT,
  "custodianUserId"         TEXT,
  "registrationId"          TEXT,
  "createdByUserId"         TEXT NOT NULL,
  "confirmedAt"             TIMESTAMP(3),
  "confirmedByUserId"       TEXT,
  "reviewNote"              TEXT,
  "returnedAt"              TIMESTAMP(3),
  "returnedByUserId"        TEXT,
  "returnReason"            TEXT,
  "cancelledAt"             TIMESTAMP(3),
  "cancelledByUserId"       TEXT,
  "cancelReason"            TEXT,
  "reversedAt"              TIMESTAMP(3),
  "reversedByUserId"        TEXT,
  "reversalReason"          TEXT,
  "reversalRegistrationId"  TEXT,
  "reversalIdempotencyKey"  TEXT,
  "idempotencyKey"          TEXT NOT NULL,
  "payloadFingerprint"      TEXT NOT NULL,
  "createdAt"               TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"               TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "PrincipalRepaymentBackfillRecord_code_key" UNIQUE ("code"),
  CONSTRAINT "PrincipalRepaymentBackfillRecord_evidenceFileId_key" UNIQUE ("evidenceFileId"),
  CONSTRAINT "PrincipalRepaymentBackfillRecord_registrationId_key" UNIQUE ("registrationId"),
  CONSTRAINT "PrincipalRepaymentBackfillRecord_reversalRegistrationId_key" UNIQUE ("reversalRegistrationId"),
  CONSTRAINT "PrincipalRepaymentBackfillRecord_reversalIdempotencyKey_key" UNIQUE ("reversalIdempotencyKey"),
  CONSTRAINT "PrincipalRepaymentBackfillRecord_idempotencyKey_key" UNIQUE ("idempotencyKey"),

  CONSTRAINT "PrincipalRepaymentBackfill_accountId_fkey"
    FOREIGN KEY ("accountId") REFERENCES public."RegisteredFundAccount"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "PrincipalRepaymentBackfill_companyEntityId_fkey"
    FOREIGN KEY ("companyEntityId") REFERENCES public."CompanyEntity"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "PrincipalRepaymentBackfill_evidenceFileId_fkey"
    FOREIGN KEY ("evidenceFileId") REFERENCES public."FileObject"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "PrincipalRepaymentBackfill_registrationId_fkey"
    FOREIGN KEY ("registrationId") REFERENCES public."FundAccountBalanceRegistration"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "PrincipalRepaymentBackfill_reversalRegId_fkey"
    FOREIGN KEY ("reversalRegistrationId") REFERENCES public."FundAccountBalanceRegistration"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "PrincipalRepaymentBackfill_custodianUserId_fkey"
    FOREIGN KEY ("custodianUserId") REFERENCES public."User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "PrincipalRepaymentBackfill_createdByUserId_fkey"
    FOREIGN KEY ("createdByUserId") REFERENCES public."User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "PrincipalRepaymentBackfill_confirmedByUserId_fkey"
    FOREIGN KEY ("confirmedByUserId") REFERENCES public."User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "PrincipalRepaymentBackfill_returnedByUserId_fkey"
    FOREIGN KEY ("returnedByUserId") REFERENCES public."User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "PrincipalRepaymentBackfill_cancelledByUserId_fkey"
    FOREIGN KEY ("cancelledByUserId") REFERENCES public."User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "PrincipalRepaymentBackfill_reversedByUserId_fkey"
    FOREIGN KEY ("reversedByUserId") REFERENCES public."User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,

  CONSTRAINT "PrincipalRepaymentBackfill_status_chk" CHECK (
    "status" IN ('pending_review', 'returned', 'confirmed', 'reversed', 'cancelled')
  ),
  CONSTRAINT "PrincipalRepaymentBackfill_revision_chk" CHECK ("revision" > 0),
  CONSTRAINT "PrincipalRepaymentBackfill_contributor_chk" CHECK (
    "contributorKind" IN ('company', 'construction_enterprise', 'person', 'other')
    AND nullif(btrim("contributorKey"), '') IS NOT NULL
    AND nullif(btrim("contributorNameSnapshot"), '') IS NOT NULL
    AND "contributorKey" LIKE ("contributorKind" || ':%')
    AND length("contributorKey") > length("contributorKind") + 1
    AND (
      (
        "contributorKind" IN ('company', 'construction_enterprise')
        AND nullif(btrim("contributorId"), '') IS NOT NULL
        AND "contributorKey" = "contributorKind" || ':' || btrim("contributorId")
      )
      OR (
        "contributorKind" IN ('person', 'other')
        AND "contributorId" IS NULL
      )
    )
  ),
  CONSTRAINT "PrincipalRepaymentBackfill_amount_chk" CHECK (
    "amountYuan" > 0 AND "amountYuan" <> 'NaN'::numeric
  ),
  CONSTRAINT "PrincipalRepaymentBackfill_paidOn_chk" CHECK (
    "paidOn" ~ '^\d{4}-\d{2}-\d{2}$'
  ),
  CONSTRAINT "PrincipalRepaymentBackfill_channel_chk" CHECK (
    (
      "paymentChannel" = 'public_cash'
      AND "openingTreatment" IN ('included_in_opening', 'post_opening_deduct')
      AND "anchorAsOfDate" IS NOT NULL AND "anchorAsOfDate" ~ '^\d{4}-\d{2}-\d{2}$'
      AND "accountId" IS NOT NULL
      AND "scopeKey" = 'public_cash'
      AND nullif(btrim("accountNameSnapshot"), '') IS NOT NULL
      AND "companyEntityId" IS NULL
      AND "externalChannelLabel" IS NULL
    ) OR (
      "paymentChannel" = 'company'
      AND "openingTreatment" IN ('included_in_opening', 'post_opening_deduct')
      AND "anchorAsOfDate" IS NOT NULL AND "anchorAsOfDate" ~ '^\d{4}-\d{2}-\d{2}$'
      AND "accountId" IS NOT NULL
      AND "companyEntityId" IS NOT NULL
      AND "scopeKey" = ('company:' || "companyEntityId")
      AND nullif(btrim("accountNameSnapshot"), '') IS NOT NULL
      AND "externalChannelLabel" IS NULL
    ) OR (
      "paymentChannel" = 'external_channel'
      AND "openingTreatment" = 'included_in_opening'
      AND "anchorAsOfDate" IS NULL
      AND "accountId" IS NULL
      AND "scopeKey" IS NULL
      AND "accountNameSnapshot" IS NULL
      AND "companyEntityId" IS NULL
      AND nullif(btrim("externalChannelLabel"), '') IS NOT NULL
      AND "custodianUserId" IS NULL
      AND "registrationId" IS NULL
      AND "reversalRegistrationId" IS NULL
    )
  ),
  CONSTRAINT "PrincipalRepaymentBackfill_date_order_chk" CHECK (
    "paymentChannel" = 'external_channel'
    OR ("openingTreatment" = 'included_in_opening' AND "paidOn" <= "anchorAsOfDate")
    OR ("openingTreatment" = 'post_opening_deduct' AND "paidOn" >= "anchorAsOfDate")
  ),
  CONSTRAINT "PrincipalRepaymentBackfill_third_party_chk" CHECK (
    ("thirdPartyPayeeEnabled" = false AND "actualPayeeName" IS NULL AND "thirdPartyPayeeBasis" IS NULL)
    OR (
      "thirdPartyPayeeEnabled" = true
      AND nullif(btrim("actualPayeeName"), '') IS NOT NULL
      AND nullif(btrim("thirdPartyPayeeBasis"), '') IS NOT NULL
    )
  ),
  CONSTRAINT "PrincipalRepaymentBackfill_evidence_chk" CHECK (
    nullif(btrim("evidenceReference"), '') IS NOT NULL
    AND "payloadFingerprint" ~ '^[0-9a-f]{64}$'
  ),
  CONSTRAINT "PrincipalRepaymentBackfill_state_tuple_chk" CHECK (
    (
      "status" = 'pending_review'
      AND ("paymentChannel" <> 'public_cash' OR "openingTreatment" = 'included_in_opening')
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
      AND ("paymentChannel" <> 'public_cash' OR "openingTreatment" = 'included_in_opening')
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
      AND ("paymentChannel" <> 'public_cash' OR "openingTreatment" = 'included_in_opening')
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

CREATE INDEX "PrincipalRepaymentBackfill_contrib_status_paid_idx"
  ON public."PrincipalRepaymentBackfillRecord"("contributorKey", "status", "paidOn");

CREATE INDEX "PrincipalRepaymentBackfill_account_status_created_idx"
  ON public."PrincipalRepaymentBackfillRecord"("accountId", "status", "createdAt");

CREATE INDEX "PrincipalRepaymentBackfill_status_updatedAt_idx"
  ON public."PrincipalRepaymentBackfillRecord"("status", "updatedAt");

REVOKE ALL ON TABLE public."PrincipalRepaymentBackfillRecord" FROM PUBLIC;

CREATE TABLE public."PrincipalRepaymentBackfillSourceAllocation" (
  "id"            TEXT PRIMARY KEY,
  "backfillId"    TEXT NOT NULL,
  "sourceBatchId" TEXT NOT NULL,
  "amountYuan"    NUMERIC(24,4) NOT NULL,

  CONSTRAINT "PrincipalRepaymentBackfillAlloc_backfillId_fkey"
    FOREIGN KEY ("backfillId") REFERENCES public."PrincipalRepaymentBackfillRecord"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "PrincipalRepaymentBackfillAlloc_sourceBatchId_fkey"
    FOREIGN KEY ("sourceBatchId") REFERENCES public."FundAccountSourceBatch"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "PrincipalRepaymentBackfillAlloc_amount_chk" CHECK (
    "amountYuan" > 0 AND "amountYuan" <> 'NaN'::numeric
  ),
  CONSTRAINT "PrincipalRepaymentBackfillAlloc_backfill_batch_key" UNIQUE ("backfillId", "sourceBatchId")
);

REVOKE ALL ON TABLE public."PrincipalRepaymentBackfillSourceAllocation" FROM PUBLIC;

-- =============================================================================
-- 4. Extend FundAccountBalanceRegistration_transfer_kind_check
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
      'principal_repayment_backfill_reversal'
    ) AND "transferId" IS NULL AND "approvalInstanceId" IS NULL AND "version" > 1 AND "previousRegistrationId" IS NOT NULL AND "status" = 'confirmed' AND "balanceYuan" IS NOT NULL)
  );

-- =============================================================================
-- 5. Triggers for PrincipalRepaymentBackfillRecord & Balance Conservation
-- =============================================================================
CREATE OR REPLACE FUNCTION public."jg_principal_repayment_backfill_predecessor"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  account public."RegisteredFundAccount";
  known public."FundAccountBalanceRegistration";
  actor_is_custodian BOOLEAN := false;
  actor_is_finance_director BOOLEAN := false;
BEGIN
  IF NEW."kind" NOT IN ('principal_repayment_backfill', 'principal_repayment_backfill_reversal') THEN
    RETURN NEW;
  END IF;

  SELECT * INTO account
  FROM public."RegisteredFundAccount" a
  WHERE a."id" = NEW."accountId"
    AND a.xmin::text = (txid_current() % 4294967296)::text;

  IF account."id" IS NULL OR NEW."confirmedByUserId" IS DISTINCT FROM NEW."createdByUserId" THEN
    RAISE EXCEPTION 'principal repayment backfill requires locked fund account' USING ERRCODE = '42501';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public."User" actor
    JOIN public."UserPosition" assignment ON assignment."userId" = actor."id" AND assignment."projectId" IS NULL
    JOIN public."Position" position ON position."id" = assignment."positionId" AND position."key" = 'finance_director'
    WHERE actor."id" = NEW."createdByUserId" AND actor."isActive"
  ) INTO actor_is_finance_director;

  IF account."kind" = 'public_cash' THEN
    SELECT EXISTS (
      SELECT 1
      FROM public."PublicCashCustody" custody
      JOIN public."User" keeper ON keeper."id" = custody."currentCustodianId" AND keeper."isActive"
      JOIN public."UserPosition" assignment ON assignment."userId" = keeper."id" AND assignment."projectId" IS NULL
      JOIN public."Position" position ON position."id" = assignment."positionId" AND position."key" = 'comprehensive_director'
      WHERE custody."accountId" = account."id"
        AND keeper."id" = NEW."createdByUserId"
    ) INTO actor_is_custodian;

    IF NEW."kind" = 'principal_repayment_backfill' AND NOT actor_is_custodian THEN
      RAISE EXCEPTION 'public_cash principal repayment backfill deduction requires active custodian' USING ERRCODE = '42501';
    END IF;
    IF NEW."kind" = 'principal_repayment_backfill_reversal' AND NOT (actor_is_custodian OR actor_is_finance_director) THEN
      RAISE EXCEPTION 'public_cash principal repayment backfill reversal requires active custodian or finance_director' USING ERRCODE = '42501';
    END IF;
  ELSE
    IF NOT actor_is_finance_director THEN
      RAISE EXCEPTION 'company account principal repayment backfill balance mutation requires active finance_director' USING ERRCODE = '42501';
    END IF;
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
    RAISE EXCEPTION 'principal repayment backfill requires a current known balance with no pending correction' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public."jg_principal_repayment_backfill_predecessor"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "FundAccountBalanceReg_pr_backfill_predecessor" ON public."FundAccountBalanceRegistration";
CREATE TRIGGER "FundAccountBalanceReg_pr_backfill_predecessor"
  BEFORE INSERT ON public."FundAccountBalanceRegistration"
  FOR EACH ROW EXECUTE FUNCTION public."jg_principal_repayment_backfill_predecessor"();

CREATE OR REPLACE FUNCTION public."jg_principal_repayment_backfill_deduct_check"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  registration_id TEXT;
  registered public."FundAccountBalanceRegistration";
  prior public."FundAccountBalanceRegistration";
  rec public."PrincipalRepaymentBackfillRecord";
  alloc_total NUMERIC(24,4);
  alloc_count INTEGER;
BEGIN
  IF TG_TABLE_NAME = 'FundAccountBalanceRegistration' THEN
    IF NEW."kind" <> 'principal_repayment_backfill' THEN
      RETURN NULL;
    END IF;
    registration_id := NEW."id";
  ELSIF TG_TABLE_NAME = 'PrincipalRepaymentBackfillRecord' THEN
    IF NEW."openingTreatment" <> 'post_opening_deduct' OR NEW."status" NOT IN ('confirmed', 'reversed') THEN
      RETURN NULL;
    END IF;
    IF NEW."registrationId" IS NULL THEN
      RAISE EXCEPTION 'confirmed post_opening_deduct principal backfill requires registrationId' USING ERRCODE = '23514';
    END IF;
    registration_id := NEW."registrationId";
  ELSE
    SELECT * INTO STRICT rec FROM public."PrincipalRepaymentBackfillRecord" WHERE "id" = NEW."backfillId";
    IF rec."openingTreatment" <> 'post_opening_deduct' OR rec."status" NOT IN ('confirmed', 'reversed') OR rec."registrationId" IS NULL THEN
      RAISE EXCEPTION 'principal backfill allocations require confirmed post_opening_deduct backfill record' USING ERRCODE = '23514';
    END IF;
    registration_id := rec."registrationId";
  END IF;

  SELECT * INTO STRICT registered FROM public."FundAccountBalanceRegistration" WHERE "id" = registration_id;
  IF registered."kind" <> 'principal_repayment_backfill' THEN
    IF TG_TABLE_NAME <> 'FundAccountBalanceRegistration' THEN
      RAISE EXCEPTION 'principal repayment backfill requires principal_repayment_backfill registration' USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
  END IF;

  SELECT * INTO STRICT prior FROM public."FundAccountBalanceRegistration" WHERE "id" = registered."previousRegistrationId";
  SELECT * INTO rec FROM public."PrincipalRepaymentBackfillRecord" WHERE "registrationId" = registration_id;
  IF rec."id" IS NULL THEN
    RAISE EXCEPTION 'principal_repayment_backfill registration requires matching PrincipalRepaymentBackfillRecord' USING ERRCODE = '23514';
  END IF;

  SELECT coalesce(sum("amountYuan"), 0), count(*)::int
  INTO alloc_total, alloc_count
  FROM public."PrincipalRepaymentBackfillSourceAllocation"
  WHERE "backfillId" = rec."id";

  IF rec."openingTreatment" <> 'post_opening_deduct'
    OR rec."status" NOT IN ('confirmed', 'reversed')
    OR rec."paymentChannel" NOT IN ('public_cash', 'company')
    OR rec."accountId" IS DISTINCT FROM registered."accountId"
    OR rec."confirmedByUserId" IS DISTINCT FROM registered."createdByUserId"
    OR registered."confirmedByUserId" IS DISTINCT FROM registered."createdByUserId"
    OR rec."evidenceReference" <> registered."evidenceReference"
    OR rec."paidOn" < prior."asOfDate"
    OR rec."anchorAsOfDate" IS DISTINCT FROM prior."asOfDate"
    OR registered."asOfDate" IS DISTINCT FROM prior."asOfDate"
    OR registered."balanceYuan" < 0
    OR registered."balanceYuan" <> prior."balanceYuan" - rec."amountYuan"
    OR alloc_count < 1
    OR alloc_total <> rec."amountYuan"
    OR NOT EXISTS (
      SELECT 1 FROM public."RegisteredFundAccount" account
      WHERE account."id" = rec."accountId"
        AND account."scopeKey" = rec."scopeKey"
        AND account."kind" = rec."paymentChannel"
        AND account."companyEntityId" IS NOT DISTINCT FROM rec."companyEntityId"
        AND (
          (account."kind" = 'public_cash' AND rec."custodianUserId" = rec."confirmedByUserId")
          OR (account."kind" = 'company' AND rec."custodianUserId" IS NULL)
        )
    ) THEN
    RAISE EXCEPTION 'principal repayment backfill deduction violates balance or channel conservation' USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public."PrincipalRepaymentBackfillSourceAllocation" alloc
    JOIN public."FundAccountSourceBatch" batch ON batch."id" = alloc."sourceBatchId"
    WHERE alloc."backfillId" = rec."id"
      AND batch."registrationId" <> prior."id"
  ) OR (SELECT count(*) FROM public."FundAccountSourceBatch" b WHERE b."registrationId" = registered."id") <>
       (SELECT count(*) FROM public."FundAccountSourceBatch" b WHERE b."registrationId" = prior."id")
    OR EXISTS (
      SELECT 1 FROM public."FundAccountSourceBatch" parent
      LEFT JOIN public."PrincipalRepaymentBackfillSourceAllocation" alloc
        ON alloc."backfillId" = rec."id" AND alloc."sourceBatchId" = parent."id"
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
    RAISE EXCEPTION 'principal repayment backfill deduction must conserve every source batch' USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public."jg_principal_repayment_backfill_deduct_check"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "FundAccountBalanceReg_pr_backfill_deduct" ON public."FundAccountBalanceRegistration";
CREATE CONSTRAINT TRIGGER "FundAccountBalanceReg_pr_backfill_deduct"
  AFTER INSERT ON public."FundAccountBalanceRegistration"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_principal_repayment_backfill_deduct_check"();

DROP TRIGGER IF EXISTS "PrincipalRepaymentBackfill_deduct_check" ON public."PrincipalRepaymentBackfillRecord";
CREATE CONSTRAINT TRIGGER "PrincipalRepaymentBackfill_deduct_check"
  AFTER INSERT OR UPDATE OF "status", "registrationId" ON public."PrincipalRepaymentBackfillRecord"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_principal_repayment_backfill_deduct_check"();

DROP TRIGGER IF EXISTS "PrincipalRepaymentBackfillAlloc_deduct_check" ON public."PrincipalRepaymentBackfillSourceAllocation";
CREATE CONSTRAINT TRIGGER "PrincipalRepaymentBackfillAlloc_deduct_check"
  AFTER INSERT ON public."PrincipalRepaymentBackfillSourceAllocation"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_principal_repayment_backfill_deduct_check"();

CREATE OR REPLACE FUNCTION public."jg_principal_repayment_backfill_reversal_check"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  registration_id TEXT;
  registered public."FundAccountBalanceRegistration";
  prior public."FundAccountBalanceRegistration";
  origin_reg public."FundAccountBalanceRegistration";
  rec public."PrincipalRepaymentBackfillRecord";
  alloc_count INTEGER;
  mapped_count INTEGER;
  restore_sum NUMERIC(24,4);
BEGIN
  IF TG_TABLE_NAME = 'FundAccountBalanceRegistration' THEN
    IF NEW."kind" <> 'principal_repayment_backfill_reversal' THEN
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
  IF registered."kind" <> 'principal_repayment_backfill_reversal' THEN
    IF TG_TABLE_NAME = 'PrincipalRepaymentBackfillRecord' THEN
      RAISE EXCEPTION 'principal repayment backfill reversal requires principal_repayment_backfill_reversal registration' USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
  END IF;

  SELECT * INTO STRICT prior FROM public."FundAccountBalanceRegistration" WHERE "id" = registered."previousRegistrationId";
  SELECT * INTO rec FROM public."PrincipalRepaymentBackfillRecord" WHERE "reversalRegistrationId" = registration_id;
  IF rec."id" IS NULL THEN
    RAISE EXCEPTION 'principal_repayment_backfill_reversal registration requires matching reversed backfill record' USING ERRCODE = '23514';
  END IF;

  IF rec."status" <> 'reversed'
    OR rec."openingTreatment" <> 'post_opening_deduct'
    OR rec."registrationId" IS NULL
    OR rec."accountId" IS DISTINCT FROM registered."accountId"
    OR rec."reversedByUserId" IS DISTINCT FROM registered."createdByUserId"
    OR registered."confirmedByUserId" IS DISTINCT FROM registered."createdByUserId"
    OR registered."asOfDate" IS DISTINCT FROM prior."asOfDate"
    OR registered."balanceYuan" <> prior."balanceYuan" + rec."amountYuan" THEN
    RAISE EXCEPTION 'principal repayment backfill reversal violates balance conservation' USING ERRCODE = '23514';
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
    RAISE EXCEPTION 'post_opening_deduct principal repayment backfill cannot be reversed after a confirmed balance correction' USING ERRCODE = '23514';
  END IF;

  SELECT count(*)::int INTO alloc_count
  FROM public."PrincipalRepaymentBackfillSourceAllocation"
  WHERE "backfillId" = rec."id";

  WITH RECURSIVE origin_children AS (
    SELECT alloc."id" AS alloc_id, alloc."amountYuan", child."id" AS origin_child_id
    FROM public."PrincipalRepaymentBackfillSourceAllocation" alloc
    JOIN public."FundAccountSourceBatch" child
      ON child."registrationId" = origin_reg."id"
     AND child."previousSourceBatchId" = alloc."sourceBatchId"
    WHERE alloc."backfillId" = rec."id"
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

  IF alloc_count < 1 OR mapped_count <> alloc_count OR restore_sum <> rec."amountYuan" THEN
    RAISE EXCEPTION 'principal repayment backfill reversal cannot resolve source batch lineage' USING ERRCODE = '23514';
  END IF;

  IF (SELECT count(*) FROM public."FundAccountSourceBatch" b WHERE b."registrationId" = registered."id") <>
     (SELECT count(*) FROM public."FundAccountSourceBatch" b WHERE b."registrationId" = prior."id")
    OR EXISTS (
      WITH RECURSIVE origin_children AS (
        SELECT alloc."id" AS alloc_id, alloc."amountYuan", child."id" AS origin_child_id
        FROM public."PrincipalRepaymentBackfillSourceAllocation" alloc
        JOIN public."FundAccountSourceBatch" child
          ON child."registrationId" = origin_reg."id"
         AND child."previousSourceBatchId" = alloc."sourceBatchId"
        WHERE alloc."backfillId" = rec."id"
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
    RAISE EXCEPTION 'principal repayment backfill reversal must restore exact source batch amounts' USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public."jg_principal_repayment_backfill_reversal_check"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "FundAccountBalanceReg_pr_backfill_reversal" ON public."FundAccountBalanceRegistration";
CREATE CONSTRAINT TRIGGER "FundAccountBalanceReg_pr_backfill_reversal"
  AFTER INSERT ON public."FundAccountBalanceRegistration"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_principal_repayment_backfill_reversal_check"();

DROP TRIGGER IF EXISTS "PrincipalRepaymentBackfill_reversal_check" ON public."PrincipalRepaymentBackfillRecord";
CREATE CONSTRAINT TRIGGER "PrincipalRepaymentBackfill_reversal_check"
  AFTER UPDATE OF "reversalRegistrationId", "status" ON public."PrincipalRepaymentBackfillRecord"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_principal_repayment_backfill_reversal_check"();

-- 5-state immutability guard on PrincipalRepaymentBackfillRecord
CREATE OR REPLACE FUNCTION public."jg_principal_repayment_backfill_immutable"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'principal repayment backfill records cannot be deleted' USING ERRCODE = '23514';
  END IF;
  IF OLD."status" IN ('reversed', 'cancelled') THEN
    RAISE EXCEPTION 'terminal principal repayment backfill record is permanently immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD."status" = 'confirmed' THEN
    IF NEW."status" <> 'reversed' THEN
      RAISE EXCEPTION 'confirmed principal repayment backfill record can only transition to reversed' USING ERRCODE = '23514';
    END IF;
    IF (to_jsonb(NEW) - ARRAY['status', 'reversedAt', 'reversedByUserId', 'reversalReason', 'reversalRegistrationId', 'reversalIdempotencyKey', 'updatedAt'])
      IS DISTINCT FROM
      (to_jsonb(OLD) - ARRAY['status', 'reversedAt', 'reversedByUserId', 'reversalReason', 'reversalRegistrationId', 'reversalIdempotencyKey', 'updatedAt']) THEN
      RAISE EXCEPTION 'confirmed principal repayment backfill core facts are immutable during reversal' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD."status" = 'pending_review' THEN
    IF NEW."status" = 'confirmed' THEN
      IF OLD."openingTreatment" = 'post_opening_deduct' THEN
        IF (to_jsonb(NEW) - ARRAY['status', 'confirmedAt', 'confirmedByUserId', 'reviewNote', 'registrationId', 'updatedAt'])
          IS DISTINCT FROM
          (to_jsonb(OLD) - ARRAY['status', 'confirmedAt', 'confirmedByUserId', 'reviewNote', 'registrationId', 'updatedAt']) THEN
          RAISE EXCEPTION 'pending_review post_opening_deduct backfill core facts cannot be altered during confirmation' USING ERRCODE = '23514';
        END IF;
      ELSE
        IF (to_jsonb(NEW) - ARRAY['status', 'confirmedAt', 'confirmedByUserId', 'reviewNote', 'updatedAt'])
          IS DISTINCT FROM
          (to_jsonb(OLD) - ARRAY['status', 'confirmedAt', 'confirmedByUserId', 'reviewNote', 'updatedAt']) THEN
          RAISE EXCEPTION 'pending_review principal repayment backfill core facts cannot be altered during confirmation' USING ERRCODE = '23514';
        END IF;
      END IF;
    ELSIF NEW."status" = 'returned' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'returnedAt', 'returnedByUserId', 'returnReason', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'returnedAt', 'returnedByUserId', 'returnReason', 'updatedAt']) THEN
        RAISE EXCEPTION 'pending_review principal repayment backfill core facts cannot be altered when returned' USING ERRCODE = '23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'pending_review principal repayment backfill can only be confirmed or returned' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD."status" = 'returned' THEN
    IF NEW."status" = 'pending_review' THEN
      IF NEW."revision" <> OLD."revision" + 1
        OR NEW."openingTreatment" IS DISTINCT FROM OLD."openingTreatment"
        OR NEW."id" <> OLD."id"
        OR NEW."code" <> OLD."code"
        OR NEW."createdByUserId" <> OLD."createdByUserId"
        OR NEW."idempotencyKey" <> OLD."idempotencyKey" THEN
        RAISE EXCEPTION 'returned principal repayment backfill resubmit must increment revision and retain identity & openingTreatment' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status" = 'cancelled' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'cancelledAt', 'cancelledByUserId', 'cancelReason', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'cancelledAt', 'cancelledByUserId', 'cancelReason', 'updatedAt']) THEN
        RAISE EXCEPTION 'returned principal repayment backfill core facts cannot be altered when cancelled' USING ERRCODE = '23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'returned principal repayment backfill can only be resubmitted or cancelled' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public."jg_principal_repayment_backfill_immutable"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "PrincipalRepaymentBackfill_immutable" ON public."PrincipalRepaymentBackfillRecord";
CREATE TRIGGER "PrincipalRepaymentBackfill_immutable"
  BEFORE UPDATE OR DELETE ON public."PrincipalRepaymentBackfillRecord"
  FOR EACH ROW EXECUTE FUNCTION public."jg_principal_repayment_backfill_immutable"();

CREATE OR REPLACE FUNCTION public."jg_principal_repayment_backfill_alloc_immutable"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'principal repayment backfill source allocations are immutable' USING ERRCODE = '23514';
END;
$$;

REVOKE ALL ON FUNCTION public."jg_principal_repayment_backfill_alloc_immutable"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "PrincipalRepaymentBackfillAlloc_immutable" ON public."PrincipalRepaymentBackfillSourceAllocation";
CREATE TRIGGER "PrincipalRepaymentBackfillAlloc_immutable"
  BEFORE UPDATE OR DELETE ON public."PrincipalRepaymentBackfillSourceAllocation"
  FOR EACH ROW EXECUTE FUNCTION public."jg_principal_repayment_backfill_alloc_immutable"();

-- =============================================================================
-- 6. Upgrade jg_registered_principal_return_application_check() for contributor-level INSERT cap
-- =============================================================================
CREATE OR REPLACE FUNCTION public."jg_registered_principal_return_application_check"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  app public."RegisteredPrincipalReturnApplication";
  principal_amount NUMERIC;
  origin_project TEXT;
  origin_name TEXT;
  origin_contributor_key TEXT;
  occupied NUMERIC;
  contrib_effective_principal NUMERIC;
  contrib_formal_occupied NUMERIC;
  contrib_backfill_total NUMERIC;
BEGIN
  SELECT * INTO STRICT app FROM public."RegisteredPrincipalReturnApplication" WHERE "id" = NEW."id";

  IF NOT EXISTS (
    SELECT 1 FROM public."RegisteredPrincipalReturnSource" src
    WHERE src."kind" = app."sourceKind"
      AND src."sourceId" = app."sourceId"
      AND src.xmin::text = (txid_current() % 4294967296)::text
  ) THEN
    RAISE EXCEPTION 'principal return application requires current origin write revision';
  END IF;

  IF app."sourceKind" = 'advance_receipt' THEN
    SELECT (receipt."amountYuan" - receipt."historicalRepaidYuan"),
           receipt."projectId",
           receipt."contributorNameSnapshot",
           receipt."contributorKey"
      INTO principal_amount, origin_project, origin_name, origin_contributor_key
    FROM public."RegisteredFundAdvanceReceipt" receipt
    WHERE receipt."id" = app."sourceId"
      AND receipt."status" = 'confirmed'
      AND receipt."reversedAt" IS NULL
      AND receipt."historicalRepaymentStatus" <> 'full'
      AND (receipt."amountYuan" - receipt."historicalRepaidYuan") > 0
      AND receipt."contributorKind" <> 'unknown'
      AND receipt."contributorKey" IS NOT NULL
      AND receipt."contributorId" IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM public."RegisteredFundCompanyOwnedReceipt" owned
        WHERE owned."receiptId" = receipt."id"
      );
  ELSE
    SELECT (advance."amountCents"::numeric / 100),
           advance."projectId",
           funding."actualPayerSnapshot"->>'name',
           ('company:' || advance."creditorCompanyId")
      INTO principal_amount, origin_project, origin_name, origin_contributor_key
    FROM public."RegisteredPaymentProjectAdvance" advance
    JOIN public."RegisteredPaymentFunding" funding
      ON funding."executionId" = advance."executionId"
     AND funding."actualPayerId" = advance."creditorCompanyId"
    WHERE advance."executionId" = app."sourceId";
  END IF;

  IF principal_amount IS NULL
    OR nullif(btrim(origin_name), '') IS NULL
    OR nullif(btrim(origin_contributor_key), '') IS NULL
    OR app."projectId" IS DISTINCT FROM origin_project
    OR (TG_OP = 'INSERT' AND app."contributorName" IS DISTINCT FROM origin_name) THEN
    RAISE EXCEPTION 'principal return requires confirmed contributor and original principal';
  END IF;

  SELECT coalesce(sum(CASE WHEN candidate."status" = 'pending' THEN candidate."requestedYuan"
    ELSE coalesce(candidate."approvedYuan", 0) END), 0)
  INTO occupied
  FROM public."RegisteredPrincipalReturnApplication" candidate
  WHERE candidate."sourceKind" = app."sourceKind"
    AND candidate."sourceId" = app."sourceId";

  IF occupied > principal_amount OR app."paidYuan" <> (
    SELECT coalesce(sum(payment."amountYuan"), 0)
    FROM public."RegisteredPrincipalReturnPayment" payment
    WHERE payment."applicationId" = app."id"
  ) THEN
    RAISE EXCEPTION 'principal return reservation or payment exceeds original principal';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NOT EXISTS (
      SELECT 1 FROM public."RegisteredPrincipalContributorLock" lock_row
      WHERE lock_row."contributorKey" = origin_contributor_key
        AND lock_row.xmin::text = (txid_current() % 4294967296)::text
    ) THEN
      RAISE EXCEPTION 'principal return application requires current contributor write lock';
    END IF;

    SELECT coalesce(sum(orig_sum.principal_amt), 0)
    INTO contrib_effective_principal
    FROM (
      SELECT (r."amountYuan" - r."historicalRepaidYuan") AS principal_amt
      FROM public."RegisteredFundAdvanceReceipt" r
      WHERE r."contributorKey" = origin_contributor_key
        AND r."status" = 'confirmed'
        AND r."reversedAt" IS NULL
        AND r."historicalRepaymentStatus" <> 'full'
        AND (r."amountYuan" - r."historicalRepaidYuan") > 0
        AND r."contributorKind" <> 'unknown'
        AND NOT EXISTS (
          SELECT 1 FROM public."RegisteredFundCompanyOwnedReceipt" owned
          WHERE owned."receiptId" = r."id"
        )
      UNION ALL
      SELECT (p."amountCents"::numeric / 100) AS principal_amt
      FROM public."RegisteredPaymentProjectAdvance" p
      WHERE ('company:' || p."creditorCompanyId") = origin_contributor_key
    ) AS orig_sum;

    SELECT coalesce(sum(CASE WHEN cand."status" = 'pending' THEN cand."requestedYuan"
      ELSE coalesce(cand."approvedYuan", 0) END), 0)
    INTO contrib_formal_occupied
    FROM public."RegisteredPrincipalReturnApplication" cand
    WHERE (
      cand."sourceKind" = 'advance_receipt'
      AND EXISTS (
        SELECT 1 FROM public."RegisteredFundAdvanceReceipt" r
        WHERE r."id" = cand."sourceId"
          AND r."contributorKey" = origin_contributor_key
          AND r."status" = 'confirmed'
          AND r."reversedAt" IS NULL
          AND r."historicalRepaymentStatus" <> 'full'
          AND (r."amountYuan" - r."historicalRepaidYuan") > 0
          AND r."contributorKind" <> 'unknown'
          AND NOT EXISTS (
            SELECT 1 FROM public."RegisteredFundCompanyOwnedReceipt" owned
            WHERE owned."receiptId" = r."id"
          )
      )
    ) OR (
      cand."sourceKind" = 'payment_advance'
      AND EXISTS (
        SELECT 1 FROM public."RegisteredPaymentProjectAdvance" p
        WHERE p."executionId" = cand."sourceId"
          AND ('company:' || p."creditorCompanyId") = origin_contributor_key
      )
    );

    SELECT coalesce(sum(b."amountYuan"), 0)
    INTO contrib_backfill_total
    FROM public."PrincipalRepaymentBackfillRecord" b
    WHERE b."contributorKey" = origin_contributor_key
      AND b."status" = 'confirmed';

    IF contrib_formal_occupied + contrib_backfill_total > contrib_effective_principal THEN
      RAISE EXCEPTION 'principal return exceeds contributor remaining principal after repayment backfill';
    END IF;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public."ApprovalInstance" round
    WHERE round."id" = app."approvalInstanceId"
      AND round."businessType" = 'registered_principal_return'
      AND round."flowType" = 'registered_principal_return'
      AND round."businessId" = app."id"
      AND round."applicantUserId" = app."createdByUserId"
      AND (
        (app."status" = 'pending' AND round."status" = 'approval_pending')
        OR (app."status" = 'rejected' AND round."status" = 'rejected')
        OR (app."status" = 'withdrawn' AND round."status" IN ('withdrawn', 'approved'))
        OR (app."status" IN ('approved', 'partially_paid', 'paid') AND round."status" = 'approved')
      )
  ) OR NOT EXISTS (
    SELECT 1 FROM public."RegisteredPrincipalReturnCommand" command
    WHERE command."applicationId" = app."id"
      AND command."applicationRevision" = app."revision"
  ) THEN
    RAISE EXCEPTION 'principal return requires its exact approval and command evidence';
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public."jg_registered_principal_return_application_check"() FROM PUBLIC;

-- =============================================================================
-- 7. Upgrade independent 5-table jg_efb_* file guards (+ ExpenseClaimPaymentBatch)
--    Strictly does NOT modify sealed jg_file_business_binding_columns() or FileObject triggers.
-- =============================================================================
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
    OR EXISTS (SELECT 1 FROM public."ProjectCashReturnRegistration" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (
      SELECT 1 FROM public."OfflinePaidBackfillRecord" x
      WHERE fid IN (x."approvalProofFileId", x."paymentVoucherFileId", x."invoiceFileId", x."repaymentVoucherFileId")
    )
    OR EXISTS (SELECT 1 FROM public."RegisteredFundAdvanceReceipt" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."NonOperatingIncomeRegistration" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."ExpenseClaimPaymentBatch" x WHERE x."voucherFileId" = fid) THEN
    RAISE EXCEPTION '该文件已绑定其他资金凭证或独占业务事实，不能重复使用'
      USING ERRCODE = '23505', CONSTRAINT = 'exclusive_file_business_binding_guard';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.jg_guard_principal_repayment_backfill_evidence() FROM PUBLIC;

DROP TRIGGER IF EXISTS jg_efb_principal_repayment_backfill_evidence ON public."PrincipalRepaymentBackfillRecord";
CREATE TRIGGER jg_efb_principal_repayment_backfill_evidence
  BEFORE INSERT OR UPDATE OF "evidenceFileId" ON public."PrincipalRepaymentBackfillRecord"
  FOR EACH ROW EXECUTE FUNCTION public.jg_guard_principal_repayment_backfill_evidence();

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
    OR EXISTS (SELECT 1 FROM public."ExpenseClaimPaymentBatch" x WHERE x."voucherFileId" = fid) THEN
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
      OR EXISTS (SELECT 1 FROM public."ExpenseClaimPaymentBatch" x WHERE x."voucherFileId" = fid) THEN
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
    OR EXISTS (SELECT 1 FROM public."ExpenseClaimPaymentBatch" x WHERE x."voucherFileId" = fid) THEN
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
    OR EXISTS (SELECT 1 FROM public."ExpenseClaimPaymentBatch" x WHERE x."voucherFileId" = fid) THEN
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
-- 8. Least-privilege runtime & backup grants (DO block like #385/#389/#395)
-- =============================================================================
DO $$
DECLARE
  runtime_oid REGROLE := to_regrole('jiangkong_runtime');
  backup_oid REGROLE := to_regrole('jiangkong_backup_reader');
BEGIN
  IF runtime_oid IS NOT NULL THEN
    REVOKE ALL ON TABLE public."RegisteredPrincipalContributorLock" FROM jiangkong_runtime;
    REVOKE ALL ON TABLE public."PrincipalRepaymentBackfillRecord" FROM jiangkong_runtime;
    REVOKE ALL ON TABLE public."PrincipalRepaymentBackfillSourceAllocation" FROM jiangkong_runtime;

    GRANT SELECT, INSERT, UPDATE ON TABLE public."RegisteredPrincipalContributorLock" TO jiangkong_runtime;
    GRANT SELECT, INSERT, UPDATE ON TABLE public."PrincipalRepaymentBackfillRecord" TO jiangkong_runtime;
    GRANT SELECT, INSERT, UPDATE ON TABLE public."PrincipalRepaymentBackfillSourceAllocation" TO jiangkong_runtime;

    IF pg_catalog.has_table_privilege(runtime_oid, 'public."RegisteredPrincipalContributorLock"', 'DELETE')
      OR pg_catalog.has_table_privilege(runtime_oid, 'public."PrincipalRepaymentBackfillRecord"', 'DELETE')
      OR pg_catalog.has_table_privilege(runtime_oid, 'public."PrincipalRepaymentBackfillSourceAllocation"', 'DELETE') THEN
      RAISE EXCEPTION 'jiangkong_runtime must NOT hold DELETE privilege on principal repayment backfill tables';
    END IF;
  END IF;

  IF backup_oid IS NOT NULL THEN
    REVOKE ALL ON TABLE public."RegisteredPrincipalContributorLock" FROM jiangkong_backup_reader;
    REVOKE ALL ON TABLE public."PrincipalRepaymentBackfillRecord" FROM jiangkong_backup_reader;
    REVOKE ALL ON TABLE public."PrincipalRepaymentBackfillSourceAllocation" FROM jiangkong_backup_reader;

    GRANT SELECT ON TABLE public."RegisteredPrincipalContributorLock" TO jiangkong_backup_reader;
    GRANT SELECT ON TABLE public."PrincipalRepaymentBackfillRecord" TO jiangkong_backup_reader;
    GRANT SELECT ON TABLE public."PrincipalRepaymentBackfillSourceAllocation" TO jiangkong_backup_reader;
  END IF;
END
$$;

COMMIT;
