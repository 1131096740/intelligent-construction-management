-- Migration #419: Wave 3 dual-track fund & independent review withdraw-to-draft alignment
-- Strictly backward-compatible forward migration covering 22 main tables + 6 child/support tables:
--   1. Class A — FundAccountBalanceRegistration (kind = 'correction') & FundAccountSourceBatch:
--      allow pending_review -> draft, draft edits (including source snapshots), draft -> pending_review,
--      and draft -> abandoned/cancelled; keep confirmed/returned/withdrawn & all other kinds 100% immutable.
--   2. Class B1/B2 — ProjectOwnerContract & ProjectOwnerContractSupplement:
--      extend status & confirmation CHECKs with 'draft' and 'abandoned'; keep effective/voided 100% immutable.
--   3. Class D1-D11 — All 11 dual-track fund review tables + 4 source allocation sub-tables:
--      BankFeeRegistration (+ BankFeeSourceAllocation), NonOperatingIncomeRegistration,
--      CompanyPoolReceipt, RegisteredFundAdvanceReceipt, ProjectCashReturnRegistration,
--      OutboundLoan (backfill branch + OutboundLoanBackfillSourceAllocation; preserves Wave 2 approval branch),
--      OutboundLoanRepayment, LoanBilateralOffsetRecord (explicitly allowing counterpartyKey + 4 snapshot columns
--      to change during draft & returned edit/resubmit), OfflinePaidBackfillRecord (+ 'draft'/'cancelled' +
--      OfflinePaidBackfillAllocation guard), PrincipalRepaymentBackfillRecord (+ PrincipalRepaymentBackfillSourceAllocation),
--      ContractLegacyDebtOffset. All support pending_review -> draft, draft edits & allocation edits,
--      draft -> pending_review (revision+1), draft -> cancelled; confirmed/reversed/cancelled stay 100% immutable.
--   4. Class E1-E2 — ContractSignedChange & ContractV2ArchiveReview:
--      ContractSignedChange allows pending_review -> draft and draft edit/resubmit/abandon/cancel while keeping
--      approved/rejected 100% immutable; ContractV2ArchiveReview extends status_check with 'draft'/'withdrawn'/'abandoned'
--      so submitter withdrawal releases the pending_confirm unique index on ContractVersion.
--   5. Class F5 — 5 Contract Ledger Review tables:
--      ContractEconomicReview (incl. direct-review guard), ContractBankVerificationRequest,
--      ContractProxyExecution (incl. enterprise bank event guard), UpwardContractAmountRevision,
--      UpwardReceiptMatch: extend status CHECKs, relax partial unique indexes to exclude draft/abandoned/cancelled,
--      and allow pending -> draft, draft edit/resubmit/abandon/cancel while keeping confirmed/returned 100% immutable.
--   6. Class F10 — 5 Supplemental Independent Review Ledgers:
--      RegisteredFundTransfer (+ Action & Line), PaymentExecutionCorrection,
--      OperatingCostAttributionConfirmation, ProjectNecessaryExpenseReserveEntry (+ CommandReceipt),
--      ProjectFundDisputeEntry (+ CommandReceipt): allow pre-decision withdraw to draft and draft edit/resubmit/abandon
--      while keeping confirmed/received/attested/rejected records 100% immutable.
--   7. Minimal least-privilege grants for jiangkong_runtime (no DELETE on append-only main tables;
--      UPDATE/DELETE granted on draft-editable allocation/source-batch/transfer-line tables protected by triggers).
--
-- Safety invariants:
--   - Single transaction, idempotent forward DDL; ZERO mutations to existing business rows.
--   - Leaves all 8 SHA-256 closure-pinned tables (Contract, ContractVersion, Project, PaymentTermsVersion,
--     ContractArchiveFile, ContractArchiveEvidenceFile, ContractDraftAttachment, FileObject),
--     jg_file_business_binding_columns(), and FileObject triggers 100% untouched.
--   - Pins SET search_path = pg_catalog, public, pg_temp and REVOKE ALL FROM PUBLIC on every replaced/created function.

BEGIN;
SET LOCAL search_path TO pg_catalog, public, pg_temp;

-- =============================================================================
-- 1. Class A: FundAccountBalanceRegistration (kind = 'correction') & FundAccountSourceBatch
-- =============================================================================
ALTER TABLE public."FundAccountBalanceRegistration"
  DROP CONSTRAINT IF EXISTS "FundAccountBalanceRegistration_transfer_kind_check",
  ADD CONSTRAINT "FundAccountBalanceRegistration_transfer_kind_check" CHECK (
    (
      "kind" = 'opening'
      AND "transferId" IS NULL
      AND "approvalInstanceId" IS NULL
      AND "version" = 1
      AND "previousRegistrationId" IS NULL
      AND "status" = 'confirmed'
    ) OR (
      "kind" = 'correction'
      AND "transferId" IS NULL
      AND "version" > 1
      AND "previousRegistrationId" IS NOT NULL
      AND (
        (
          "status" IN ('pending_review', 'confirmed', 'returned', 'withdrawn')
          AND "approvalInstanceId" IS NOT NULL
        ) OR (
          "status" IN ('draft', 'abandoned', 'cancelled')
        )
      )
    ) OR (
      "kind" = 'transfer'
      AND "transferId" IS NOT NULL
      AND "approvalInstanceId" IS NULL
      AND "version" > 1
      AND "previousRegistrationId" IS NOT NULL
      AND "status" = 'confirmed'
      AND "balanceYuan" IS NOT NULL
    ) OR (
      "kind" IN (
        'advance_receipt',
        'advance_reversal',
        'principal_return',
        'principal_return_reversal',
        'operational_payment',
        'expense_payment_reversal',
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
        'bank_fee_reversal',
        'outbound_loan_disbursement',
        'outbound_loan_disbursement_reversal',
        'outbound_loan_repayment',
        'outbound_loan_repayment_reversal',
        'owner_direct_receipt',
        'owner_direct_correction',
        'owner_direct_reversal',
        'temporary_contract_advance_payment',
        'temporary_contract_advance_refund',
        'company_pool_receipt',
        'company_pool_receipt_reversal'
      )
      AND "transferId" IS NULL
      AND "approvalInstanceId" IS NULL
      AND "version" > 1
      AND "previousRegistrationId" IS NOT NULL
      AND "status" = 'confirmed'
      AND "balanceYuan" IS NOT NULL
    )
  );

ALTER TABLE public."FundAccountBalanceRegistration"
  DROP CONSTRAINT IF EXISTS "FundAccountBalanceRegistration_check3",
  ADD CONSTRAINT "FundAccountBalanceRegistration_check3" CHECK (
    (
      "status" = 'confirmed'
      AND "confirmedByUserId" IS NOT NULL
      AND "confirmedAt" IS NOT NULL
    ) OR (
      "status" IN ('draft', 'pending_review', 'returned', 'withdrawn', 'abandoned', 'cancelled')
      AND "confirmedByUserId" IS NULL
      AND "confirmedAt" IS NULL
    )
  );

ALTER TABLE public."FundAccountBalanceRegistration"
  DROP CONSTRAINT IF EXISTS "FundAccountBalanceRegistration_check4",
  ADD CONSTRAINT "FundAccountBalanceRegistration_check4" CHECK (
    (
      "status" IN ('returned', 'withdrawn')
      AND "closedByUserId" IS NOT NULL
      AND "closedAt" IS NOT NULL
      AND "closeReason" IS NOT NULL
      AND length(btrim("closeReason")) > 0
    ) OR (
      "status" IN ('abandoned', 'cancelled')
      AND (
        ("closedByUserId" IS NULL AND "closedAt" IS NULL AND "closeReason" IS NULL)
        OR ("closedByUserId" IS NOT NULL AND "closedAt" IS NOT NULL)
      )
    ) OR (
      "status" IN ('draft', 'pending_review', 'confirmed')
      AND "closedByUserId" IS NULL
      AND "closedAt" IS NULL
      AND "closeReason" IS NULL
    )
  );

CREATE OR REPLACE FUNCTION public."jg_registered_fund_registration_insert"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW."kind" = 'correction' AND (
    NEW."status" NOT IN ('draft', 'pending_review')
    OR NOT EXISTS (
      SELECT 1 FROM public."FundAccountBalanceRegistration" p
      WHERE p."id" = NEW."previousRegistrationId"
        AND p."accountId" = NEW."accountId"
        AND p."status" = 'confirmed'
        AND p."version" < NEW."version"
        AND p."asOfDate" <= NEW."asOfDate"
    )
  ) THEN
    RAISE EXCEPTION 'correction requires its confirmed same-account predecessor';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public."jg_registered_fund_registration_insert"() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public."jg_registered_fund_immutable"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_TABLE_NAME = 'FundAccountSourceBatch' THEN
    IF EXISTS (
      SELECT 1 FROM public."FundAccountBalanceRegistration" r
      WHERE r."id" = OLD."registrationId"
        AND r."kind" = 'correction'
        AND r."status" = 'draft'
    ) THEN
      IF TG_OP = 'DELETE' THEN
        RETURN OLD;
      END IF;
      IF NEW."registrationId" IS DISTINCT FROM OLD."registrationId" THEN
        RAISE EXCEPTION 'registered fund identity and source snapshots are immutable';
      END IF;
      RETURN NEW;
    END IF;
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'registered fund history is append-only';
    END IF;
    RAISE EXCEPTION 'registered fund identity and source snapshots are immutable';
  END IF;

  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'registered fund history is append-only';
  END IF;

  IF TG_TABLE_NAME = 'RegisteredFundAccount' THEN
    IF TG_OP = 'UPDATE' AND
       (to_jsonb(NEW) - 'writeRevision') IS NOT DISTINCT FROM (to_jsonb(OLD) - 'writeRevision') AND
       NEW."writeRevision" = OLD."writeRevision" + 1 THEN
      RETURN NEW;
    END IF;
  END IF;

  IF TG_TABLE_NAME <> 'FundAccountBalanceRegistration' THEN
    RAISE EXCEPTION 'registered fund identity and source snapshots are immutable';
  END IF;

  IF OLD."kind" <> 'correction' THEN
    RAISE EXCEPTION 'only pending reconciliation confirmation is allowed';
  END IF;

  IF OLD."status" = 'pending_review' THEN
    IF NEW."status" IN ('confirmed', 'returned', 'withdrawn') THEN
      IF (to_jsonb(NEW) - ARRAY['status','confirmedByUserId','confirmedAt','reviewNote','closedByUserId','closedAt','closeReason'])
         IS DISTINCT FROM
         (to_jsonb(OLD) - ARRAY['status','confirmedByUserId','confirmedAt','reviewNote','closedByUserId','closedAt','closeReason']) THEN
        RAISE EXCEPTION 'only pending reconciliation confirmation is allowed';
      END IF;
      IF NEW."status" = 'confirmed' AND (
        NOT EXISTS (
          SELECT 1 FROM public."FundAccountBalanceRegistration" p
          WHERE p."id" = NEW."previousRegistrationId"
            AND p."accountId" = NEW."accountId"
            AND p."status" = 'confirmed'
        ) OR EXISTS (
          SELECT 1 FROM public."FundAccountBalanceRegistration" p
          WHERE p."accountId" = NEW."accountId"
            AND p."status" = 'confirmed'
            AND p."version" >= NEW."version"
        )
      ) THEN
        RAISE EXCEPTION 'reconciliation predecessor changed';
      END IF;
      RETURN NEW;
    ELSIF NEW."status" = 'draft' THEN
      IF (to_jsonb(NEW) - ARRAY['status','approvalInstanceId','closedByUserId','closedAt','closeReason'])
         IS DISTINCT FROM
         (to_jsonb(OLD) - ARRAY['status','approvalInstanceId','closedByUserId','closedAt','closeReason']) THEN
        RAISE EXCEPTION 'only pending reconciliation confirmation is allowed';
      END IF;
      RETURN NEW;
    ELSE
      RAISE EXCEPTION 'only pending reconciliation confirmation is allowed';
    END IF;
  ELSIF OLD."status" = 'draft' THEN
    IF NEW."status" NOT IN ('draft', 'pending_review', 'abandoned', 'cancelled') THEN
      RAISE EXCEPTION 'only pending reconciliation confirmation is allowed';
    END IF;
    IF NEW."id" IS DISTINCT FROM OLD."id"
       OR NEW."accountId" IS DISTINCT FROM OLD."accountId"
       OR NEW."version" IS DISTINCT FROM OLD."version"
       OR NEW."kind" IS DISTINCT FROM OLD."kind"
       OR NEW."previousRegistrationId" IS DISTINCT FROM OLD."previousRegistrationId"
       OR NEW."createdByUserId" IS DISTINCT FROM OLD."createdByUserId"
       OR NEW."idempotencyKey" IS DISTINCT FROM OLD."idempotencyKey"
       OR NEW."transferId" IS DISTINCT FROM OLD."transferId"
       OR NEW."confirmedByUserId" IS NOT NULL
       OR NEW."confirmedAt" IS NOT NULL THEN
      RAISE EXCEPTION 'registered fund identity and source snapshots are immutable';
    END IF;
    IF NEW."status" IN ('abandoned', 'cancelled') THEN
      IF (to_jsonb(NEW) - ARRAY['status','approvalInstanceId','closedByUserId','closedAt','closeReason'])
         IS DISTINCT FROM
         (to_jsonb(OLD) - ARRAY['status','approvalInstanceId','closedByUserId','closedAt','closeReason']) THEN
        RAISE EXCEPTION 'only pending reconciliation confirmation is allowed';
      END IF;
    ELSIF NEW."status" = 'pending_review' THEN
      IF NOT EXISTS (
        SELECT 1 FROM public."FundAccountBalanceRegistration" p
        WHERE p."id" = NEW."previousRegistrationId"
          AND p."accountId" = NEW."accountId"
          AND p."status" = 'confirmed'
          AND p."version" < NEW."version"
          AND p."asOfDate" <= NEW."asOfDate"
      ) THEN
        RAISE EXCEPTION 'reconciliation predecessor changed';
      END IF;
    END IF;
    RETURN NEW;
  ELSE
    RAISE EXCEPTION 'only pending reconciliation confirmation is allowed';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public."jg_registered_fund_immutable"() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public."jg_registered_fund_source_insert"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  parent public."FundAccountBalanceRegistration";
BEGIN
  SELECT * INTO STRICT parent FROM public."FundAccountBalanceRegistration" WHERE "id" = NEW."registrationId";
  IF NOT (parent."kind" = 'correction' AND parent."status" = 'draft') THEN
    IF NOT EXISTS (
      SELECT 1 FROM public."FundAccountBalanceRegistration"
      WHERE "id" = NEW."registrationId"
        AND xmin::text = (txid_current() % 4294967296)::text
    ) THEN
      RAISE EXCEPTION 'source snapshots must be created atomically with their registration';
    END IF;
  END IF;
  IF parent."kind" = 'correction' AND parent."status" NOT IN ('draft', 'pending_review') THEN
    RAISE EXCEPTION 'terminal correction source snapshots are immutable';
  END IF;
  IF parent."kind" <> 'transfer' AND NEW."receivedTransferLineId" IS NOT NULL THEN
    RAISE EXCEPTION 'received transfer source requires an atomic transfer registration';
  END IF;
  IF (parent."kind" = 'opening' AND NEW."previousSourceBatchId" IS NOT NULL) OR
     (parent."kind" IN ('correction', 'transfer') AND NEW."receivedTransferLineId" IS NULL AND (
       (EXISTS (SELECT 1 FROM public."FundAccountSourceBatch" WHERE "registrationId" = parent."previousRegistrationId") AND
        NOT EXISTS (SELECT 1 FROM public."FundAccountSourceBatch" WHERE "id" = NEW."previousSourceBatchId" AND "registrationId" = parent."previousRegistrationId")) OR
       (NOT EXISTS (SELECT 1 FROM public."FundAccountSourceBatch" WHERE "registrationId" = parent."previousRegistrationId") AND NEW."previousSourceBatchId" IS NOT NULL)
     )) THEN
    RAISE EXCEPTION 'source snapshot must retain the previous reconciliation lineage';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public."jg_registered_fund_source_insert"() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public."jg_fund_review_evidence"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  r public."FundAccountBalanceRegistration";
  a public."ApprovalInstance";
  l public."ApprovalActionLog";
  expected TEXT;
BEGIN
  SELECT * INTO STRICT r FROM public."FundAccountBalanceRegistration" WHERE "id" = NEW."id";
  IF r."kind" <> 'correction' THEN
    RETURN NULL;
  END IF;
  IF r."status" IN ('draft', 'abandoned', 'cancelled') THEN
    IF r."approvalInstanceId" IS NOT NULL THEN
      SELECT * INTO a FROM public."ApprovalInstance" WHERE "id" = r."approvalInstanceId";
      IF a."id" IS NULL
         OR a."businessType" <> 'fund_account_balance_registration'
         OR a."flowType" <> 'fund_account_balance_correction'
         OR a."businessId" <> r."id"
         OR a."applicantUserId" <> r."createdByUserId"
         OR a."status" = 'approved' THEN
        RAISE EXCEPTION 'fund reconciliation requires its exact formal review round';
      END IF;
    END IF;
    RETURN NULL;
  END IF;

  SELECT * INTO a FROM public."ApprovalInstance" WHERE "id" = r."approvalInstanceId";
  IF a."id" IS NULL
     OR a."businessType" <> 'fund_account_balance_registration'
     OR a."flowType" <> 'fund_account_balance_correction'
     OR a."businessId" <> r."id"
     OR a."applicantUserId" <> r."createdByUserId" THEN
    RAISE EXCEPTION 'fund reconciliation requires its exact formal review round';
  END IF;
  IF r."status" = 'pending_review' THEN
    IF a."status" NOT IN ('approval_pending', 'in_progress') THEN
      RAISE EXCEPTION 'pending reconciliation round is closed';
    END IF;
    RETURN NULL;
  END IF;
  expected := CASE r."status" WHEN 'confirmed' THEN 'approve' WHEN 'returned' THEN 'reject' ELSE 'withdraw' END;
  SELECT * INTO l FROM public."ApprovalActionLog"
   WHERE "approvalInstanceId" = a."id"
     AND "action" = expected
     AND "metadata"->>'fundReviewCommandKind' = 'fund_account_balance_review_v1';
  IF l."id" IS NULL
     OR l."actorUserId" IS DISTINCT FROM coalesce(r."confirmedByUserId", r."closedByUserId")
     OR l."representedUserId" IS NULL
     OR nullif(l."metadata"->>'fundReviewCommandKey', '') IS NULL
     OR NOT coalesce((l."metadata"->>'fundReviewPayloadFingerprint') ~ '^[a-f0-9]{64}$', false)
     OR l."metadata"->'fundReviewReceipt'->>'id' IS DISTINCT FROM r."id"
     OR l."metadata"->'fundReviewReceipt'->>'approvalInstanceId' IS DISTINCT FROM a."id"
     OR l."metadata"->'fundReviewReceipt'->>'status' IS DISTINCT FROM r."status"
     OR a."status" IS DISTINCT FROM (CASE expected WHEN 'approve' THEN 'approved' WHEN 'reject' THEN 'rejected' ELSE 'withdrawn' END) THEN
    RAISE EXCEPTION 'fund reconciliation requires atomic frozen action evidence';
  END IF;
  IF expected = 'approve' AND (
    l."approvedRoleKey" IS DISTINCT FROM 'finance_director'
    OR l."signatureVersionIdSnapshot" IS NULL
    OR l."signatureFileIdSnapshot" IS NULL
    OR l."signatureSha256Snapshot" IS NULL
  ) THEN
    RAISE EXCEPTION 'fund approval requires the actual actor signature snapshot';
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public."jg_fund_review_evidence"() FROM PUBLIC;

-- =============================================================================
-- 2. Class B1/B2: ProjectOwnerContract & ProjectOwnerContractSupplement
-- =============================================================================
ALTER TABLE public."ProjectOwnerContract"
  DROP CONSTRAINT IF EXISTS "ProjectOwnerContract_status_check",
  DROP CONSTRAINT IF EXISTS "ProjectOwnerContract_external_confirmation_check",
  ADD CONSTRAINT "ProjectOwnerContract_status_check" CHECK (
    "status" IN ('draft', 'pending_confirm', 'effective', 'returned', 'withdrawn', 'voided', 'abandoned')
  ),
  ADD CONSTRAINT "ProjectOwnerContract_external_confirmation_check" CHECK (
    "documentVersion" >= 1
    AND "fileContentSha256Snapshot" IS NOT NULL
    AND length("fileContentSha256Snapshot") = 64
    AND (
      (
        "status" IN ('draft', 'pending_confirm', 'returned', 'withdrawn', 'abandoned')
        AND "confirmedByUserId" IS NULL
        AND "confirmedAt" IS NULL
      ) OR (
        "status" = 'effective'
        AND "confirmedByUserId" IS NOT NULL
        AND "confirmedAt" IS NOT NULL
      ) OR (
        "status" = 'voided'
        AND "voidedAt" IS NOT NULL
        AND "voidedByUserId" IS NOT NULL
      )
    )
  );

ALTER TABLE public."ProjectOwnerContractSupplement"
  DROP CONSTRAINT IF EXISTS "ProjectOwnerContractSupplement_business_check",
  ADD CONSTRAINT "ProjectOwnerContractSupplement_business_check" CHECK (
    length(btrim("supplementCode")) > 0
    AND length(btrim("supplementName")) > 0
    AND length(btrim("summary")) > 0
    AND "documentVersion" >= 1
    AND length("fileContentSha256Snapshot") = 64
    AND "recordedByRoleKey" IN ('contract_staff', 'contract_director')
    AND "changeDirection" IN ('increase', 'decrease', 'unchanged')
    AND (
      ("changeDirection" IN ('increase', 'decrease') AND "amountDeltaCents" > 0)
      OR ("changeDirection" = 'unchanged' AND "amountDeltaCents" = 0)
    )
    AND "status" IN ('draft', 'pending_confirm', 'effective', 'returned', 'withdrawn', 'voided', 'abandoned')
    AND (
      (
        "status" IN ('draft', 'pending_confirm', 'returned', 'withdrawn', 'abandoned')
        AND "confirmedByUserId" IS NULL
        AND "confirmedAt" IS NULL
      ) OR (
        "status" = 'effective'
        AND "confirmedByUserId" IS NOT NULL
        AND "confirmedAt" IS NOT NULL
      ) OR (
        "status" = 'voided'
        AND "voidedAt" IS NOT NULL
        AND "voidedByUserId" IS NOT NULL
      )
    )
    AND (
      "selfConfirmed" = FALSE
      OR (
        "selfConfirmed" = TRUE
        AND "confirmedByUserId" = "recordedByUserId"
        AND "selfConfirmReason" IS NOT NULL
        AND length(btrim("selfConfirmReason")) > 0
      )
    )
  );

-- =============================================================================
-- 3. Class D1-D11: All 11 Dual-Track Fund Tables + 4 Source Allocation Sub-tables
-- =============================================================================

-- D1: BankFeeRegistration & BankFeeSourceAllocation
ALTER TABLE public."BankFeeRegistration"
  DROP CONSTRAINT IF EXISTS "BankFeeRegistration_status_chk",
  DROP CONSTRAINT IF EXISTS "BankFeeRegistration_state_tuple_chk",
  ADD CONSTRAINT "BankFeeRegistration_status_chk" CHECK (
    "status" IN ('draft', 'pending_review', 'returned', 'confirmed', 'reversed', 'cancelled')
  ),
  ADD CONSTRAINT "BankFeeRegistration_state_tuple_chk" CHECK (
    (
      "status" IN ('draft', 'pending_review')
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
  );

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
    ELSIF NEW."status" = 'draft' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'updatedAt']) THEN
        RAISE EXCEPTION 'pending_review bank fee core facts cannot be altered when withdrawn to draft' USING ERRCODE = '23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'pending_review bank fee registration can only be confirmed, returned, or withdrawn to draft' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD."status" = 'draft' THEN
    IF NEW."status" = 'draft' THEN
      IF NEW."revision" < OLD."revision"
        OR NEW."entryMode" IS DISTINCT FROM OLD."entryMode"
        OR NEW."openingTreatment" IS DISTINCT FROM OLD."openingTreatment"
        OR NEW."id" <> OLD."id"
        OR NEW."code" <> OLD."code"
        OR NEW."createdByUserId" <> OLD."createdByUserId"
        OR NEW."idempotencyKey" <> OLD."idempotencyKey"
        OR NEW."sourceBusinessType" IS DISTINCT FROM OLD."sourceBusinessType"
        OR NEW."sourceBusinessId" IS DISTINCT FROM OLD."sourceBusinessId" THEN
        RAISE EXCEPTION 'draft bank fee edit must retain identity & openingTreatment' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status" = 'pending_review' THEN
      IF NEW."revision" <> OLD."revision" + 1
        OR NEW."entryMode" IS DISTINCT FROM OLD."entryMode"
        OR NEW."openingTreatment" IS DISTINCT FROM OLD."openingTreatment"
        OR NEW."id" <> OLD."id"
        OR NEW."code" <> OLD."code"
        OR NEW."createdByUserId" <> OLD."createdByUserId"
        OR NEW."idempotencyKey" <> OLD."idempotencyKey"
        OR NEW."sourceBusinessType" IS DISTINCT FROM OLD."sourceBusinessType"
        OR NEW."sourceBusinessId" IS DISTINCT FROM OLD."sourceBusinessId" THEN
        RAISE EXCEPTION 'draft bank fee resubmit must increment revision and retain identity & openingTreatment' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status" = 'cancelled' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'cancelledAt', 'cancelledByUserId', 'cancelReason', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'cancelledAt', 'cancelledByUserId', 'cancelReason', 'updatedAt']) THEN
        RAISE EXCEPTION 'draft bank fee core facts cannot be altered when cancelled' USING ERRCODE = '23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'draft bank fee registration can only be edited, resubmitted, or cancelled' USING ERRCODE = '23514';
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

CREATE OR REPLACE FUNCTION public."jg_bank_fee_alloc_immutable"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public."BankFeeRegistration" r
    WHERE r."id" = OLD."bankFeeId"
      AND r."status" IN ('draft', 'returned')
  ) THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    IF NEW."bankFeeId" IS DISTINCT FROM OLD."bankFeeId" THEN
      RAISE EXCEPTION 'bank fee source allocations are immutable' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'bank fee source allocations are immutable' USING ERRCODE = '23514';
END;
$$;
REVOKE ALL ON FUNCTION public."jg_bank_fee_alloc_immutable"() FROM PUBLIC;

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
    IF NOT EXISTS (SELECT 1 FROM public."BankFeeSourceAllocation" WHERE "id" = NEW."id") THEN
      RETURN NULL;
    END IF;
    SELECT * INTO STRICT rec FROM public."BankFeeRegistration" WHERE "id" = NEW."bankFeeId";
    IF rec."status" IN ('draft', 'returned') THEN
      RETURN NULL;
    END IF;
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

-- D2: NonOperatingIncomeRegistration
ALTER TABLE public."NonOperatingIncomeRegistration"
  DROP CONSTRAINT IF EXISTS "NonOperatingIncomeRegistration_status_check",
  DROP CONSTRAINT IF EXISTS "NonOperatingIncomeRegistration_state_tuple_check",
  ADD CONSTRAINT "NonOperatingIncomeRegistration_status_check" CHECK (
    "status" IN ('draft', 'pending_review', 'returned', 'confirmed', 'reversed', 'cancelled')
  ),
  ADD CONSTRAINT "NonOperatingIncomeRegistration_state_tuple_check" CHECK (
    (
      "status" IN ('draft', 'pending_review')
      AND "openingTreatment" = 'included_in_opening'
      AND "registrationId" IS NULL
      AND "sourceBatchId" IS NULL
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
      AND "openingTreatment" = 'included_in_opening'
      AND "registrationId" IS NULL
      AND "sourceBatchId" IS NULL
      AND "confirmedAt" IS NULL
      AND "confirmedByUserId" IS NULL
      AND "returnedAt" IS NOT NULL
      AND "returnedByUserId" IS NOT NULL
      AND "returnReason" IS NOT NULL AND length(btrim("returnReason")) > 0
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
      AND "openingTreatment" = 'included_in_opening'
      AND "registrationId" IS NULL
      AND "sourceBatchId" IS NULL
      AND "confirmedAt" IS NULL
      AND "confirmedByUserId" IS NULL
      AND "cancelledAt" IS NOT NULL
      AND "cancelledByUserId" IS NOT NULL
      AND "cancelReason" IS NOT NULL AND length(btrim("cancelReason")) > 0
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
        ("openingTreatment" = 'post_opening_add' AND "registrationId" IS NOT NULL AND "sourceBatchId" IS NOT NULL)
        OR ("openingTreatment" = 'included_in_opening' AND "registrationId" IS NULL AND "sourceBatchId" IS NULL)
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
      AND "reversalReason" IS NOT NULL AND length(btrim("reversalReason")) > 0
      AND "reversalIdempotencyKey" IS NOT NULL AND length(btrim("reversalIdempotencyKey")) > 0
      AND (
        ("openingTreatment" = 'post_opening_add' AND "registrationId" IS NOT NULL AND "sourceBatchId" IS NOT NULL AND "reversalRegistrationId" IS NOT NULL)
        OR ("openingTreatment" = 'included_in_opening' AND "registrationId" IS NULL AND "sourceBatchId" IS NULL AND "reversalRegistrationId" IS NULL)
      )
    )
  );

CREATE OR REPLACE FUNCTION public."jg_non_operating_income_immutable"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'non-operating income registrations cannot be deleted' USING ERRCODE = '23514';
  END IF;
  IF OLD."status" IN ('reversed', 'cancelled') THEN
    RAISE EXCEPTION 'terminal non-operating income registration is permanently immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD."status" = 'confirmed' THEN
    IF NEW."status" <> 'reversed' THEN
      RAISE EXCEPTION 'confirmed non-operating income registration can only transition to reversed' USING ERRCODE = '23514';
    END IF;
    IF (to_jsonb(NEW) - ARRAY['status', 'reversedAt', 'reversedByUserId', 'reversalReason', 'reversalRegistrationId', 'reversalIdempotencyKey', 'updatedAt'])
      IS DISTINCT FROM
      (to_jsonb(OLD) - ARRAY['status', 'reversedAt', 'reversedByUserId', 'reversalReason', 'reversalRegistrationId', 'reversalIdempotencyKey', 'updatedAt']) THEN
      RAISE EXCEPTION 'confirmed non-operating income core facts are immutable during reversal' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD."status" = 'pending_review' THEN
    IF NEW."status" = 'confirmed' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'confirmedAt', 'confirmedByUserId', 'reviewNote', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'confirmedAt', 'confirmedByUserId', 'reviewNote', 'updatedAt']) THEN
        RAISE EXCEPTION 'pending_review non-operating income core facts cannot be altered during confirmation' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status" = 'returned' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'returnedAt', 'returnedByUserId', 'returnReason', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'returnedAt', 'returnedByUserId', 'returnReason', 'updatedAt']) THEN
        RAISE EXCEPTION 'pending_review non-operating income core facts cannot be altered when returned' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status" = 'draft' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'updatedAt']) THEN
        RAISE EXCEPTION 'pending_review non-operating income core facts cannot be altered when withdrawn to draft' USING ERRCODE = '23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'pending_review non-operating income can only be confirmed, returned, or withdrawn to draft' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD."status" = 'draft' THEN
    IF NEW."status" = 'draft' THEN
      IF NEW."revision" < OLD."revision"
        OR NEW."openingTreatment" <> 'included_in_opening'
        OR NEW."id" <> OLD."id"
        OR NEW."code" <> OLD."code"
        OR NEW."createdByUserId" <> OLD."createdByUserId"
        OR NEW."idempotencyKey" <> OLD."idempotencyKey" THEN
        RAISE EXCEPTION 'draft non-operating income edit must retain identity' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status" = 'pending_review' THEN
      IF NEW."revision" <> OLD."revision" + 1
        OR NEW."openingTreatment" <> 'included_in_opening'
        OR NEW."id" <> OLD."id"
        OR NEW."code" <> OLD."code"
        OR NEW."createdByUserId" <> OLD."createdByUserId"
        OR NEW."idempotencyKey" <> OLD."idempotencyKey" THEN
        RAISE EXCEPTION 'draft non-operating income resubmit must increment revision and retain identity' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status" = 'cancelled' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'cancelledAt', 'cancelledByUserId', 'cancelReason', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'cancelledAt', 'cancelledByUserId', 'cancelReason', 'updatedAt']) THEN
        RAISE EXCEPTION 'draft non-operating income core facts cannot be altered when cancelled' USING ERRCODE = '23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'draft non-operating income can only be edited, resubmitted, or cancelled' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD."status" = 'returned' THEN
    IF NEW."status" = 'pending_review' THEN
      IF NEW."revision" <> OLD."revision" + 1
        OR NEW."openingTreatment" <> 'included_in_opening'
        OR NEW."id" <> OLD."id"
        OR NEW."code" <> OLD."code"
        OR NEW."createdByUserId" <> OLD."createdByUserId"
        OR NEW."idempotencyKey" <> OLD."idempotencyKey" THEN
        RAISE EXCEPTION 'returned non-operating income resubmit must increment revision and retain identity' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status" = 'cancelled' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'cancelledAt', 'cancelledByUserId', 'cancelReason', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'cancelledAt', 'cancelledByUserId', 'cancelReason', 'updatedAt']) THEN
        RAISE EXCEPTION 'returned non-operating income core facts cannot be altered when cancelled' USING ERRCODE = '23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'returned non-operating income can only be resubmitted or cancelled' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public."jg_non_operating_income_immutable"() FROM PUBLIC;

-- D3: CompanyPoolReceipt
ALTER TABLE public."CompanyPoolReceipt"
  DROP CONSTRAINT IF EXISTS "CompanyPoolReceipt_status_check",
  DROP CONSTRAINT IF EXISTS "CompanyPoolReceipt_state_tuple_check",
  ADD CONSTRAINT "CompanyPoolReceipt_status_check" CHECK (
    "status" IN ('draft', 'pending_review', 'returned', 'confirmed', 'reversed', 'cancelled')
  ),
  ADD CONSTRAINT "CompanyPoolReceipt_state_tuple_check" CHECK (
    (
      "status" IN ('draft', 'pending_review')
      AND NOT ("accountKind" = 'public_cash' AND "openingTreatment" = 'post_opening_add')
      AND "registrationId" IS NULL
      AND "sourceBatchId" IS NULL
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
      AND NOT ("accountKind" = 'public_cash' AND "openingTreatment" = 'post_opening_add')
      AND "registrationId" IS NULL
      AND "sourceBatchId" IS NULL
      AND "confirmedAt" IS NULL
      AND "confirmedByUserId" IS NULL
      AND "returnedAt" IS NOT NULL
      AND "returnedByUserId" IS NOT NULL
      AND "returnReason" IS NOT NULL AND length(btrim("returnReason")) > 0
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
      AND NOT ("accountKind" = 'public_cash' AND "openingTreatment" = 'post_opening_add')
      AND "registrationId" IS NULL
      AND "sourceBatchId" IS NULL
      AND "confirmedAt" IS NULL
      AND "confirmedByUserId" IS NULL
      AND "cancelledAt" IS NOT NULL
      AND "cancelledByUserId" IS NOT NULL
      AND "cancelReason" IS NOT NULL AND length(btrim("cancelReason")) > 0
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
        ("openingTreatment" = 'post_opening_add' AND "registrationId" IS NOT NULL AND "sourceBatchId" IS NOT NULL)
        OR ("openingTreatment" = 'included_in_opening' AND "registrationId" IS NULL AND "sourceBatchId" IS NULL)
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
      AND "reversalReason" IS NOT NULL AND length(btrim("reversalReason")) > 0
      AND "reversalIdempotencyKey" IS NOT NULL AND length(btrim("reversalIdempotencyKey")) > 0
      AND (
        ("openingTreatment" = 'post_opening_add' AND "registrationId" IS NOT NULL AND "sourceBatchId" IS NOT NULL AND "reversalRegistrationId" IS NOT NULL)
        OR ("openingTreatment" = 'included_in_opening' AND "registrationId" IS NULL AND "sourceBatchId" IS NULL AND "reversalRegistrationId" IS NULL)
      )
    )
  );

CREATE OR REPLACE FUNCTION public."jg_company_pool_receipt_immutable"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'company pool receipt records cannot be deleted' USING ERRCODE = '23514';
  END IF;
  IF OLD."status" IN ('reversed', 'cancelled') THEN
    RAISE EXCEPTION 'terminal company pool receipt record is permanently immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD."status" = 'confirmed' THEN
    IF NEW."status" <> 'reversed' THEN
      RAISE EXCEPTION 'confirmed company pool receipt can only transition to reversed' USING ERRCODE = '23514';
    END IF;
    IF (to_jsonb(NEW) - ARRAY['status', 'reversedAt', 'reversedByUserId', 'reversalReason', 'reversalRegistrationId', 'reversalIdempotencyKey', 'updatedAt'])
      IS DISTINCT FROM
      (to_jsonb(OLD) - ARRAY['status', 'reversedAt', 'reversedByUserId', 'reversalReason', 'reversalRegistrationId', 'reversalIdempotencyKey', 'updatedAt']) THEN
      RAISE EXCEPTION 'confirmed company pool receipt core facts are immutable during reversal' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD."status" = 'pending_review' THEN
    IF NEW."status" = 'confirmed' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'anchorAsOfDate', 'registrationId', 'sourceBatchId', 'confirmedAt', 'confirmedByUserId', 'reviewNote', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'anchorAsOfDate', 'registrationId', 'sourceBatchId', 'confirmedAt', 'confirmedByUserId', 'reviewNote', 'updatedAt']) THEN
        RAISE EXCEPTION 'pending_review company pool receipt core facts cannot be altered during confirmation' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status" = 'returned' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'returnedAt', 'returnedByUserId', 'returnReason', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'returnedAt', 'returnedByUserId', 'returnReason', 'updatedAt']) THEN
        RAISE EXCEPTION 'pending_review company pool receipt core facts cannot be altered when returned' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status" = 'draft' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'updatedAt']) THEN
        RAISE EXCEPTION 'pending_review company pool receipt core facts cannot be altered when withdrawn to draft' USING ERRCODE = '23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'pending_review company pool receipt can only be confirmed, returned, or withdrawn to draft' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD."status" = 'draft' THEN
    IF NEW."status" = 'draft' THEN
      IF NEW."revision" < OLD."revision"
        OR NEW."id" <> OLD."id"
        OR NEW."code" <> OLD."code"
        OR NEW."createdByUserId" <> OLD."createdByUserId"
        OR NEW."idempotencyKey" <> OLD."idempotencyKey" THEN
        RAISE EXCEPTION 'draft company pool receipt edit must retain identity' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status" = 'pending_review' THEN
      IF NEW."revision" <> OLD."revision" + 1
        OR NEW."id" <> OLD."id"
        OR NEW."code" <> OLD."code"
        OR NEW."createdByUserId" <> OLD."createdByUserId"
        OR NEW."idempotencyKey" <> OLD."idempotencyKey" THEN
        RAISE EXCEPTION 'draft company pool receipt resubmit must increment revision and retain identity' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status" = 'cancelled' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'cancelledAt', 'cancelledByUserId', 'cancelReason', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'cancelledAt', 'cancelledByUserId', 'cancelReason', 'updatedAt']) THEN
        RAISE EXCEPTION 'draft company pool receipt core facts cannot be altered when cancelled' USING ERRCODE = '23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'draft company pool receipt can only be edited, resubmitted, or cancelled' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD."status" = 'returned' THEN
    IF NEW."status" = 'pending_review' THEN
      IF NEW."revision" <> OLD."revision" + 1
        OR NEW."id" <> OLD."id"
        OR NEW."code" <> OLD."code"
        OR NEW."createdByUserId" <> OLD."createdByUserId"
        OR NEW."idempotencyKey" <> OLD."idempotencyKey" THEN
        RAISE EXCEPTION 'returned company pool receipt resubmit must increment revision and retain identity' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status" = 'cancelled' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'cancelledAt', 'cancelledByUserId', 'cancelReason', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'cancelledAt', 'cancelledByUserId', 'cancelReason', 'updatedAt']) THEN
        RAISE EXCEPTION 'returned company pool receipt core facts cannot be altered when cancelled' USING ERRCODE = '23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'returned company pool receipt can only be resubmitted or cancelled' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public."jg_company_pool_receipt_immutable"() FROM PUBLIC;

-- D4: RegisteredFundAdvanceReceipt
ALTER TABLE public."RegisteredFundAdvanceReceipt"
  DROP CONSTRAINT IF EXISTS "RegisteredFundAdvanceReceipt_status_check",
  DROP CONSTRAINT IF EXISTS "RegisteredFundAdvanceReceipt_state_tuple_check",
  ADD CONSTRAINT "RegisteredFundAdvanceReceipt_status_check" CHECK (
    "status" IN ('draft', 'pending_review', 'returned', 'confirmed', 'reversed', 'cancelled')
  ),
  ADD CONSTRAINT "RegisteredFundAdvanceReceipt_state_tuple_check" CHECK (
    (
      "status" IN ('draft', 'pending_review')
      AND "openingTreatment" = 'included_in_opening'
      AND "registrationId" IS NULL
      AND "sourceBatchId" IS NULL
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
      AND "openingTreatment" = 'included_in_opening'
      AND "registrationId" IS NULL
      AND "sourceBatchId" IS NULL
      AND "confirmedAt" IS NULL
      AND "confirmedByUserId" IS NULL
      AND "returnedAt" IS NOT NULL
      AND "returnedByUserId" IS NOT NULL
      AND "returnReason" IS NOT NULL AND length(btrim("returnReason")) > 0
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
      AND "openingTreatment" = 'included_in_opening'
      AND "registrationId" IS NULL
      AND "sourceBatchId" IS NULL
      AND "confirmedAt" IS NULL
      AND "confirmedByUserId" IS NULL
      AND "cancelledAt" IS NOT NULL
      AND "cancelledByUserId" IS NOT NULL
      AND "cancelReason" IS NOT NULL AND length(btrim("cancelReason")) > 0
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
        ("openingTreatment" = 'post_opening_add' AND "registrationId" IS NOT NULL AND "sourceBatchId" IS NOT NULL)
        OR ("openingTreatment" = 'included_in_opening' AND "registrationId" IS NULL AND "sourceBatchId" IS NULL)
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
      AND "reversalReason" IS NOT NULL AND length(btrim("reversalReason")) > 0
      AND "reversalIdempotencyKey" IS NOT NULL AND length(btrim("reversalIdempotencyKey")) > 0
      AND (
        ("openingTreatment" = 'post_opening_add' AND "registrationId" IS NOT NULL AND "sourceBatchId" IS NOT NULL AND "reversalRegistrationId" IS NOT NULL)
        OR ("openingTreatment" = 'included_in_opening' AND "registrationId" IS NULL AND "sourceBatchId" IS NULL AND "reversalRegistrationId" IS NULL)
      )
    )
  );

CREATE OR REPLACE FUNCTION public."jg_registered_fund_advance_immutable"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'advance receipts cannot be deleted' USING ERRCODE = '23514';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public."RegisteredFundCompanyOwnedReceipt" owned
    WHERE owned."receiptId" = OLD.id
  ) THEN
    RAISE EXCEPTION 'company-owned fund receipts are permanently immutable and cannot be modified or reversed' USING ERRCODE = '23514';
  END IF;
  IF OLD."status" IN ('reversed', 'cancelled') THEN
    RAISE EXCEPTION 'terminal advance receipt is permanently immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD."status" = 'confirmed' THEN
    IF NEW."status" <> 'reversed' THEN
      RAISE EXCEPTION 'confirmed advance receipt can only transition to reversed' USING ERRCODE = '23514';
    END IF;
    IF (to_jsonb(NEW) - ARRAY['status', 'reversedAt', 'reversedByUserId', 'reversalReason', 'reversalRegistrationId', 'reversalIdempotencyKey', 'updatedAt'])
      IS DISTINCT FROM
      (to_jsonb(OLD) - ARRAY['status', 'reversedAt', 'reversedByUserId', 'reversalReason', 'reversalRegistrationId', 'reversalIdempotencyKey', 'updatedAt']) THEN
      RAISE EXCEPTION 'confirmed advance receipt core facts are immutable during reversal' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD."status" = 'pending_review' THEN
    IF NEW."status" = 'confirmed' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'confirmedAt', 'confirmedByUserId', 'reviewNote', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'confirmedAt', 'confirmedByUserId', 'reviewNote', 'updatedAt']) THEN
        RAISE EXCEPTION 'pending_review advance receipt core facts cannot be altered during confirmation' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status" = 'returned' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'returnedAt', 'returnedByUserId', 'returnReason', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'returnedAt', 'returnedByUserId', 'returnReason', 'updatedAt']) THEN
        RAISE EXCEPTION 'pending_review advance receipt core facts cannot be altered when returned' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status" = 'draft' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'updatedAt']) THEN
        RAISE EXCEPTION 'pending_review advance receipt core facts cannot be altered when withdrawn to draft' USING ERRCODE = '23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'pending_review advance receipt can only be confirmed, returned, or withdrawn to draft' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD."status" = 'draft' THEN
    IF NEW."status" = 'draft' THEN
      IF NEW."revision" < OLD."revision"
        OR NEW."openingTreatment" <> 'included_in_opening'
        OR NEW."id" <> OLD."id"
        OR NEW."code" <> OLD."code"
        OR NEW."createdByUserId" <> OLD."createdByUserId"
        OR NEW."idempotencyKey" <> OLD."idempotencyKey" THEN
        RAISE EXCEPTION 'draft advance receipt edit must retain identity' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status" = 'pending_review' THEN
      IF NEW."revision" <> OLD."revision" + 1
        OR NEW."openingTreatment" <> 'included_in_opening'
        OR NEW."id" <> OLD."id"
        OR NEW."code" <> OLD."code"
        OR NEW."createdByUserId" <> OLD."createdByUserId"
        OR NEW."idempotencyKey" <> OLD."idempotencyKey" THEN
        RAISE EXCEPTION 'draft advance receipt resubmit must increment revision and retain identity' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status" = 'cancelled' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'cancelledAt', 'cancelledByUserId', 'cancelReason', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'cancelledAt', 'cancelledByUserId', 'cancelReason', 'updatedAt']) THEN
        RAISE EXCEPTION 'draft advance receipt core facts cannot be altered when cancelled' USING ERRCODE = '23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'draft advance receipt can only be edited, resubmitted, or cancelled' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD."status" = 'returned' THEN
    IF NEW."status" = 'pending_review' THEN
      IF NEW."revision" <> OLD."revision" + 1
        OR NEW."openingTreatment" <> 'included_in_opening'
        OR NEW."id" <> OLD."id"
        OR NEW."code" <> OLD."code"
        OR NEW."createdByUserId" <> OLD."createdByUserId"
        OR NEW."idempotencyKey" <> OLD."idempotencyKey" THEN
        RAISE EXCEPTION 'returned advance receipt resubmit must increment revision and retain identity' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status" = 'cancelled' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'cancelledAt', 'cancelledByUserId', 'cancelReason', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'cancelledAt', 'cancelledByUserId', 'cancelReason', 'updatedAt']) THEN
        RAISE EXCEPTION 'returned advance receipt core facts cannot be altered when cancelled' USING ERRCODE = '23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'returned advance receipt can only be resubmitted or cancelled' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public."jg_registered_fund_advance_immutable"() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public."jg_registered_fund_advance_rolling_guard"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT'
     OR (TG_OP = 'UPDATE' AND OLD."status" IN ('draft', 'returned') AND NEW."status" = 'pending_review') THEN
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

-- D5: ProjectCashReturnRegistration
ALTER TABLE public."ProjectCashReturnRegistration"
  DROP CONSTRAINT IF EXISTS "ProjectCashReturnRegistration_status_check",
  DROP CONSTRAINT IF EXISTS "ProjectCashReturnRegistration_reversal_tuple_check",
  ADD CONSTRAINT "ProjectCashReturnRegistration_status_check" CHECK (
    "status" IN ('draft', 'pending_review', 'returned', 'confirmed', 'reversed', 'cancelled')
  ),
  ADD CONSTRAINT "ProjectCashReturnRegistration_reversal_tuple_check" CHECK (
    (
      "status" IN ('draft', 'pending_review')
      AND "openingTreatment" = 'included_in_opening'
      AND "registrationId" IS NULL
      AND "sourceBatchId" IS NULL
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
      AND "openingTreatment" = 'included_in_opening'
      AND "registrationId" IS NULL
      AND "sourceBatchId" IS NULL
      AND "confirmedAt" IS NULL
      AND "confirmedByUserId" IS NULL
      AND "returnedAt" IS NOT NULL
      AND "returnedByUserId" IS NOT NULL
      AND "returnReason" IS NOT NULL AND length(btrim("returnReason")) > 0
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
      AND "openingTreatment" = 'included_in_opening'
      AND "registrationId" IS NULL
      AND "sourceBatchId" IS NULL
      AND "confirmedAt" IS NULL
      AND "confirmedByUserId" IS NULL
      AND "cancelledAt" IS NOT NULL
      AND "cancelledByUserId" IS NOT NULL
      AND "cancelReason" IS NOT NULL AND length(btrim("cancelReason")) > 0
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
        ("openingTreatment" = 'post_opening_add' AND "registrationId" IS NOT NULL AND "sourceBatchId" IS NOT NULL AND "custodianUserId" IS NOT NULL)
        OR ("openingTreatment" = 'included_in_opening' AND "registrationId" IS NULL AND "sourceBatchId" IS NULL)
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
      AND "reversalReason" IS NOT NULL AND length(btrim("reversalReason")) > 0
      AND "reversalIdempotencyKey" IS NOT NULL AND length(btrim("reversalIdempotencyKey")) > 0
      AND (
        ("openingTreatment" = 'post_opening_add' AND "registrationId" IS NOT NULL AND "sourceBatchId" IS NOT NULL AND "custodianUserId" IS NOT NULL AND "reversalRegistrationId" IS NOT NULL)
        OR ("openingTreatment" = 'included_in_opening' AND "registrationId" IS NULL AND "sourceBatchId" IS NULL AND "reversalRegistrationId" IS NULL)
      )
    )
  );

CREATE OR REPLACE FUNCTION public."jg_project_cash_return_immutable"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'project cash return registrations cannot be deleted' USING ERRCODE = '23514';
  END IF;
  IF OLD."status" IN ('reversed', 'cancelled') THEN
    RAISE EXCEPTION 'terminal project cash return registration is permanently immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD."status" = 'confirmed' THEN
    IF NEW."status" <> 'reversed' THEN
      RAISE EXCEPTION 'confirmed project cash return registration can only transition to reversed' USING ERRCODE = '23514';
    END IF;
    IF (to_jsonb(NEW) - ARRAY['status', 'reversedAt', 'reversedByUserId', 'reversalReason', 'reversalRegistrationId', 'reversalIdempotencyKey', 'updatedAt'])
      IS DISTINCT FROM
      (to_jsonb(OLD) - ARRAY['status', 'reversedAt', 'reversedByUserId', 'reversalReason', 'reversalRegistrationId', 'reversalIdempotencyKey', 'updatedAt']) THEN
      RAISE EXCEPTION 'confirmed project cash return core facts are immutable during reversal' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD."status" = 'pending_review' THEN
    IF NEW."status" = 'confirmed' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'confirmedAt', 'confirmedByUserId', 'reviewNote', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'confirmedAt', 'confirmedByUserId', 'reviewNote', 'updatedAt']) THEN
        RAISE EXCEPTION 'pending_review project cash return core facts cannot be altered during confirmation' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status" = 'returned' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'returnedAt', 'returnedByUserId', 'returnReason', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'returnedAt', 'returnedByUserId', 'returnReason', 'updatedAt']) THEN
        RAISE EXCEPTION 'pending_review project cash return core facts cannot be altered when returned' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status" = 'draft' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'updatedAt']) THEN
        RAISE EXCEPTION 'pending_review project cash return core facts cannot be altered when withdrawn to draft' USING ERRCODE = '23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'pending_review project cash return can only be confirmed, returned, or withdrawn to draft' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD."status" = 'draft' THEN
    IF NEW."status" = 'draft' THEN
      IF NEW."revision" < OLD."revision"
        OR NEW."openingTreatment" <> 'included_in_opening'
        OR NEW."id" <> OLD."id"
        OR NEW."code" <> OLD."code"
        OR NEW."accountId" <> OLD."accountId"
        OR NEW."createdByUserId" <> OLD."createdByUserId"
        OR NEW."idempotencyKey" <> OLD."idempotencyKey" THEN
        RAISE EXCEPTION 'draft project cash return edit must retain identity' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status" = 'pending_review' THEN
      IF NEW."revision" <> OLD."revision" + 1
        OR NEW."openingTreatment" <> 'included_in_opening'
        OR NEW."id" <> OLD."id"
        OR NEW."code" <> OLD."code"
        OR NEW."accountId" <> OLD."accountId"
        OR NEW."createdByUserId" <> OLD."createdByUserId"
        OR NEW."idempotencyKey" <> OLD."idempotencyKey" THEN
        RAISE EXCEPTION 'draft project cash return resubmit must increment revision and retain identity' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status" = 'cancelled' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'cancelledAt', 'cancelledByUserId', 'cancelReason', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'cancelledAt', 'cancelledByUserId', 'cancelReason', 'updatedAt']) THEN
        RAISE EXCEPTION 'draft project cash return core facts cannot be altered when cancelled' USING ERRCODE = '23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'draft project cash return can only be edited, resubmitted, or cancelled' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD."status" = 'returned' THEN
    IF NEW."status" = 'pending_review' THEN
      IF NEW."revision" <> OLD."revision" + 1
        OR NEW."openingTreatment" <> 'included_in_opening'
        OR NEW."id" <> OLD."id"
        OR NEW."code" <> OLD."code"
        OR NEW."accountId" <> OLD."accountId"
        OR NEW."createdByUserId" <> OLD."createdByUserId"
        OR NEW."idempotencyKey" <> OLD."idempotencyKey" THEN
        RAISE EXCEPTION 'returned project cash return resubmit must increment revision and retain identity' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status" = 'cancelled' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'cancelledAt', 'cancelledByUserId', 'cancelReason', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'cancelledAt', 'cancelledByUserId', 'cancelReason', 'updatedAt']) THEN
        RAISE EXCEPTION 'returned project cash return core facts cannot be altered when cancelled' USING ERRCODE = '23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'returned project cash return can only be resubmitted or cancelled' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public."jg_project_cash_return_immutable"() FROM PUBLIC;

-- D6: OutboundLoan (backfill branch + OutboundLoanBackfillSourceAllocation; preserves Wave 2 approval branch verbatim)
ALTER TABLE public."OutboundLoan"
  DROP CONSTRAINT IF EXISTS "OutboundLoan_mode_tuple_chk",
  ADD CONSTRAINT "OutboundLoan_mode_tuple_chk" CHECK (
    (
      "entryMode" = 'approval'
      AND "preferredFundingChannel" IN ('company', 'public_cash')
      AND "disbursedOn" IS NULL
      AND "fundingChannel" IS NULL
      AND "openingTreatment" IS NULL
      AND "anchorAsOfDate" IS NULL
      AND "accountId" IS NULL
      AND "scopeKey" IS NULL
      AND "accountNameSnapshot" IS NULL
      AND "companyEntityId" IS NULL
      AND "externalChannelLabel" IS NULL
      AND "evidenceReference" IS NULL
      AND "custodianUserId" IS NULL
      AND "registrationId" IS NULL
      AND "confirmedAt" IS NULL
      AND "confirmedByUserId" IS NULL
      AND "reviewNote" IS NULL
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
      AND (
        ("status" IN ('draft', 'abandoned') AND "approvedAt" IS NULL AND "rejectedAt" IS NULL AND "disbursedYuan" = 0)
        OR ("status" = 'approval_pending' AND "approvalInstanceId" IS NOT NULL AND "approvedAt" IS NULL AND "rejectedAt" IS NULL AND "withdrawnAt" IS NULL AND "disbursedYuan" = 0)
        OR ("status" = 'rejected' AND "approvalInstanceId" IS NOT NULL AND "approvedAt" IS NULL AND "rejectedAt" IS NOT NULL AND "withdrawnAt" IS NULL AND "disbursedYuan" = 0)
        OR ("status" = 'withdrawn' AND "approvalInstanceId" IS NOT NULL AND "approvedAt" IS NULL AND "rejectedAt" IS NULL AND "withdrawnAt" IS NOT NULL AND "disbursedYuan" = 0)
        OR ("status" = 'approved_pending_disbursement' AND "approvalInstanceId" IS NOT NULL AND "approvedAt" IS NOT NULL AND "rejectedAt" IS NULL AND "withdrawnAt" IS NULL AND "disbursedYuan" = 0)
        OR ("status" = 'partially_disbursed' AND "approvalInstanceId" IS NOT NULL AND "approvedAt" IS NOT NULL AND "rejectedAt" IS NULL AND "withdrawnAt" IS NULL AND "disbursedYuan" > 0 AND "disbursedYuan" < "amountYuan")
        OR ("status" = 'disbursed' AND "approvalInstanceId" IS NOT NULL AND "approvedAt" IS NOT NULL AND "rejectedAt" IS NULL AND "withdrawnAt" IS NULL AND "disbursedYuan" = "amountYuan")
      )
    ) OR (
      "entryMode" = 'backfill'
      AND "disbursedYuan" = 0
      AND "preferredFundingChannel" IS NULL
      AND "approvalInstanceId" IS NULL
      AND "approvedAt" IS NULL
      AND "rejectedAt" IS NULL
      AND "withdrawnAt" IS NULL
      AND "disbursedOn" IS NOT NULL AND "disbursedOn" ~ '^\d{4}-\d{2}-\d{2}$'
      AND nullif(btrim("evidenceReference"), '') IS NOT NULL
      AND (
        (
          "fundingChannel" = 'public_cash'
          AND "openingTreatment" IN ('included_in_opening', 'post_opening_deduct')
          AND "anchorAsOfDate" IS NOT NULL AND "anchorAsOfDate" ~ '^\d{4}-\d{2}-\d{2}$'
          AND "accountId" IS NOT NULL
          AND "scopeKey" = 'public_cash'
          AND nullif(btrim("accountNameSnapshot"), '') IS NOT NULL
          AND "companyEntityId" IS NULL
          AND "externalChannelLabel" IS NULL
        ) OR (
          "fundingChannel" = 'company'
          AND "openingTreatment" IN ('included_in_opening', 'post_opening_deduct')
          AND "anchorAsOfDate" IS NOT NULL AND "anchorAsOfDate" ~ '^\d{4}-\d{2}-\d{2}$'
          AND "accountId" IS NOT NULL
          AND "companyEntityId" IS NOT NULL
          AND "scopeKey" = ('company:' || "companyEntityId")
          AND nullif(btrim("accountNameSnapshot"), '') IS NOT NULL
          AND "externalChannelLabel" IS NULL
        ) OR (
          "fundingChannel" = 'external_channel'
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
      )
      AND (
        "fundingChannel" = 'external_channel'
        OR ("openingTreatment" = 'included_in_opening' AND "disbursedOn" <= "anchorAsOfDate")
        OR ("openingTreatment" = 'post_opening_deduct' AND "disbursedOn" >= "anchorAsOfDate")
      )
      AND (
        (
          "status" IN ('draft', 'pending_review')
          AND ("fundingChannel" <> 'public_cash' OR "openingTreatment" = 'included_in_opening')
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
          AND ("fundingChannel" <> 'public_cash' OR "openingTreatment" = 'included_in_opening')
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
          AND ("fundingChannel" <> 'public_cash' OR "openingTreatment" = 'included_in_opening')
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
    )
  );

CREATE OR REPLACE FUNCTION public."jg_outbound_loan_immutable"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  allow_evidence_post_upload BOOLEAN := false;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'outbound loan records cannot be deleted' USING ERRCODE = '23514';
  END IF;

  IF NEW."entryMode" IS DISTINCT FROM OLD."entryMode"
    OR NEW."id" <> OLD."id"
    OR NEW."code" <> OLD."code"
    OR NEW."createdByUserId" <> OLD."createdByUserId"
    OR NEW."idempotencyKey" <> OLD."idempotencyKey" THEN
    RAISE EXCEPTION 'outbound loan identity and entryMode are permanently immutable' USING ERRCODE = '23514';
  END IF;

  IF OLD."entryMode" = 'backfill' THEN
    IF OLD."status" IN ('reversed', 'cancelled') THEN
      RAISE EXCEPTION 'terminal outbound loan backfill record is permanently immutable' USING ERRCODE = '23514';
    END IF;
    IF OLD."status" = 'confirmed' THEN
      IF NEW."status" <> 'reversed' THEN
        RAISE EXCEPTION 'confirmed outbound loan backfill record can only transition to reversed' USING ERRCODE = '23514';
      END IF;
      IF (to_jsonb(NEW) - ARRAY['status', 'reversedAt', 'reversedByUserId', 'reversalReason', 'reversalRegistrationId', 'reversalIdempotencyKey', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'reversedAt', 'reversedByUserId', 'reversalReason', 'reversalRegistrationId', 'reversalIdempotencyKey', 'updatedAt']) THEN
        RAISE EXCEPTION 'confirmed outbound loan backfill core facts are immutable during reversal' USING ERRCODE = '23514';
      END IF;
    ELSIF OLD."status" = 'pending_review' THEN
      IF NEW."status" = 'confirmed' THEN
        IF OLD."openingTreatment" = 'post_opening_deduct' THEN
          IF (to_jsonb(NEW) - ARRAY['status', 'confirmedAt', 'confirmedByUserId', 'reviewNote', 'registrationId', 'updatedAt'])
            IS DISTINCT FROM
            (to_jsonb(OLD) - ARRAY['status', 'confirmedAt', 'confirmedByUserId', 'reviewNote', 'registrationId', 'updatedAt']) THEN
            RAISE EXCEPTION 'pending_review post_opening_deduct outbound loan backfill core facts cannot be altered during confirmation' USING ERRCODE = '23514';
          END IF;
        ELSE
          IF (to_jsonb(NEW) - ARRAY['status', 'confirmedAt', 'confirmedByUserId', 'reviewNote', 'updatedAt'])
            IS DISTINCT FROM
            (to_jsonb(OLD) - ARRAY['status', 'confirmedAt', 'confirmedByUserId', 'reviewNote', 'updatedAt']) THEN
            RAISE EXCEPTION 'pending_review outbound loan backfill core facts cannot be altered during confirmation' USING ERRCODE = '23514';
          END IF;
        END IF;
      ELSIF NEW."status" = 'returned' THEN
        IF (to_jsonb(NEW) - ARRAY['status', 'returnedAt', 'returnedByUserId', 'returnReason', 'updatedAt'])
          IS DISTINCT FROM
          (to_jsonb(OLD) - ARRAY['status', 'returnedAt', 'returnedByUserId', 'returnReason', 'updatedAt']) THEN
          RAISE EXCEPTION 'pending_review outbound loan backfill core facts cannot be altered when returned' USING ERRCODE = '23514';
        END IF;
      ELSIF NEW."status" = 'draft' THEN
        IF (to_jsonb(NEW) - ARRAY['status', 'updatedAt'])
          IS DISTINCT FROM
          (to_jsonb(OLD) - ARRAY['status', 'updatedAt']) THEN
          RAISE EXCEPTION 'pending_review outbound loan backfill core facts cannot be altered when withdrawn to draft' USING ERRCODE = '23514';
        END IF;
      ELSE
        RAISE EXCEPTION 'pending_review outbound loan backfill can only be confirmed, returned, or withdrawn to draft' USING ERRCODE = '23514';
      END IF;
    ELSIF OLD."status" = 'draft' THEN
      IF NEW."status" = 'draft' THEN
        IF NEW."revision" < OLD."revision"
          OR NEW."openingTreatment" IS DISTINCT FROM OLD."openingTreatment" THEN
          RAISE EXCEPTION 'draft outbound loan backfill edit must retain openingTreatment' USING ERRCODE = '23514';
        END IF;
      ELSIF NEW."status" = 'pending_review' THEN
        IF NEW."revision" <> OLD."revision" + 1
          OR NEW."openingTreatment" IS DISTINCT FROM OLD."openingTreatment" THEN
          RAISE EXCEPTION 'draft outbound loan backfill resubmit must increment revision and retain openingTreatment' USING ERRCODE = '23514';
        END IF;
      ELSIF NEW."status" = 'cancelled' THEN
        IF (to_jsonb(NEW) - ARRAY['status', 'cancelledAt', 'cancelledByUserId', 'cancelReason', 'updatedAt'])
          IS DISTINCT FROM
          (to_jsonb(OLD) - ARRAY['status', 'cancelledAt', 'cancelledByUserId', 'cancelReason', 'updatedAt']) THEN
          RAISE EXCEPTION 'draft outbound loan backfill core facts cannot be altered when cancelled' USING ERRCODE = '23514';
        END IF;
      ELSE
        RAISE EXCEPTION 'draft outbound loan backfill can only be edited, resubmitted, or cancelled' USING ERRCODE = '23514';
      END IF;
    ELSIF OLD."status" = 'returned' THEN
      IF NEW."status" = 'pending_review' THEN
        IF NEW."revision" <> OLD."revision" + 1
          OR NEW."openingTreatment" IS DISTINCT FROM OLD."openingTreatment" THEN
          RAISE EXCEPTION 'returned outbound loan backfill resubmit must increment revision and retain openingTreatment' USING ERRCODE = '23514';
        END IF;
      ELSIF NEW."status" = 'cancelled' THEN
        IF (to_jsonb(NEW) - ARRAY['status', 'cancelledAt', 'cancelledByUserId', 'cancelReason', 'updatedAt'])
          IS DISTINCT FROM
          (to_jsonb(OLD) - ARRAY['status', 'cancelledAt', 'cancelledByUserId', 'cancelReason', 'updatedAt']) THEN
          RAISE EXCEPTION 'returned outbound loan backfill core facts cannot be altered when cancelled' USING ERRCODE = '23514';
        END IF;
      ELSE
        RAISE EXCEPTION 'returned outbound loan backfill can only be resubmitted or cancelled' USING ERRCODE = '23514';
      END IF;
    END IF;
  ELSE
    -- approval mode (preserved verbatim from #418)
    allow_evidence_post_upload := (OLD."evidenceFileId" IS NULL AND NEW."evidenceFileId" IS NOT NULL);
    IF OLD."status" = 'approval_pending' THEN
      IF NEW."status" = 'approved_pending_disbursement' THEN
        IF (to_jsonb(NEW) - CASE WHEN allow_evidence_post_upload THEN ARRAY['status', 'approvedAt', 'evidenceFileId', 'updatedAt'] ELSE ARRAY['status', 'approvedAt', 'updatedAt'] END)
          IS DISTINCT FROM
          (to_jsonb(OLD) - CASE WHEN allow_evidence_post_upload THEN ARRAY['status', 'approvedAt', 'evidenceFileId', 'updatedAt'] ELSE ARRAY['status', 'approvedAt', 'updatedAt'] END) THEN
          RAISE EXCEPTION 'approval_pending outbound loan core facts are immutable during approval' USING ERRCODE = '23514';
        END IF;
      ELSIF NEW."status" = 'rejected' THEN
        IF (to_jsonb(NEW) - CASE WHEN allow_evidence_post_upload THEN ARRAY['status', 'rejectedAt', 'evidenceFileId', 'updatedAt'] ELSE ARRAY['status', 'rejectedAt', 'updatedAt'] END)
          IS DISTINCT FROM
          (to_jsonb(OLD) - CASE WHEN allow_evidence_post_upload THEN ARRAY['status', 'rejectedAt', 'evidenceFileId', 'updatedAt'] ELSE ARRAY['status', 'rejectedAt', 'updatedAt'] END) THEN
          RAISE EXCEPTION 'approval_pending outbound loan core facts are immutable during rejection' USING ERRCODE = '23514';
        END IF;
      ELSIF NEW."status" IN ('withdrawn', 'draft') THEN
        IF (to_jsonb(NEW) - CASE WHEN allow_evidence_post_upload THEN ARRAY['status', 'withdrawnAt', 'evidenceFileId', 'updatedAt'] ELSE ARRAY['status', 'withdrawnAt', 'updatedAt'] END)
          IS DISTINCT FROM
          (to_jsonb(OLD) - CASE WHEN allow_evidence_post_upload THEN ARRAY['status', 'withdrawnAt', 'evidenceFileId', 'updatedAt'] ELSE ARRAY['status', 'withdrawnAt', 'updatedAt'] END) THEN
          RAISE EXCEPTION 'approval_pending outbound loan core facts are immutable during withdrawal' USING ERRCODE = '23514';
        END IF;
      ELSIF NEW."status" = 'approval_pending' AND allow_evidence_post_upload THEN
        IF (to_jsonb(NEW) - ARRAY['evidenceFileId', 'updatedAt'])
          IS DISTINCT FROM
          (to_jsonb(OLD) - ARRAY['evidenceFileId', 'updatedAt']) THEN
          RAISE EXCEPTION 'approval_pending outbound loan core facts cannot be altered during evidence upload' USING ERRCODE = '23514';
        END IF;
      ELSE
        RAISE EXCEPTION 'invalid status transition from approval_pending outbound loan' USING ERRCODE = '23514';
      END IF;
    ELSIF OLD."status" = 'draft' THEN
      IF NEW."status" NOT IN ('draft', 'approval_pending', 'abandoned') THEN
        RAISE EXCEPTION 'draft outbound loan can only stay draft, submit to approval_pending, or be abandoned' USING ERRCODE = '23514';
      END IF;
      IF NEW."revision" < OLD."revision" OR NEW."disbursedYuan" <> 0 OR NEW."approvedAt" IS NOT NULL OR NEW."rejectedAt" IS NOT NULL THEN
        RAISE EXCEPTION 'draft outbound loan transition invariants violated' USING ERRCODE = '23514';
      END IF;
    ELSIF OLD."status" = 'abandoned' THEN
      RAISE EXCEPTION 'abandoned outbound loan is permanently immutable' USING ERRCODE = '23514';
    ELSIF OLD."status" IN ('rejected', 'withdrawn') THEN
      IF NEW."status" <> 'approval_pending' OR NEW."revision" <> OLD."revision" + 1 THEN
        RAISE EXCEPTION 'rejected or withdrawn outbound loan can only be resubmitted with incremented revision' USING ERRCODE = '23514';
      END IF;
    ELSIF OLD."status" IN ('approved_pending_disbursement', 'partially_disbursed', 'disbursed') THEN
      IF NEW."status" NOT IN ('approved_pending_disbursement', 'partially_disbursed', 'disbursed') THEN
        RAISE EXCEPTION 'approved outbound loan cannot revert to pre-approval status' USING ERRCODE = '23514';
      END IF;
      IF (to_jsonb(NEW) - CASE WHEN allow_evidence_post_upload THEN ARRAY['status', 'disbursedYuan', 'evidenceFileId', 'updatedAt'] ELSE ARRAY['status', 'disbursedYuan', 'updatedAt'] END)
        IS DISTINCT FROM
        (to_jsonb(OLD) - CASE WHEN allow_evidence_post_upload THEN ARRAY['status', 'disbursedYuan', 'evidenceFileId', 'updatedAt'] ELSE ARRAY['status', 'disbursedYuan', 'updatedAt'] END) THEN
        RAISE EXCEPTION 'approved outbound loan core facts are permanently immutable' USING ERRCODE = '23514';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public."jg_outbound_loan_immutable"() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public."jg_outbound_loan_backfill_alloc_immutable"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public."OutboundLoan" l
    WHERE l."id" = OLD."outboundLoanId"
      AND l."entryMode" = 'backfill'
      AND l."status" IN ('draft', 'returned')
  ) THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    IF NEW."outboundLoanId" IS DISTINCT FROM OLD."outboundLoanId" THEN
      RAISE EXCEPTION 'outbound loan backfill source allocations are immutable' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'outbound loan backfill source allocations are immutable' USING ERRCODE = '23514';
END;
$$;
REVOKE ALL ON FUNCTION public."jg_outbound_loan_backfill_alloc_immutable"() FROM PUBLIC;

-- Allow draft/returned OutboundLoanBackfillSourceAllocation edits before confirmation
-- while keeping confirmed/reversed conservation 100% untouched.
DO $patch_outbound_deduct$
DECLARE
  fn_oid regprocedure := 'public.jg_outbound_loan_disb_deduct_check()'::regprocedure;
  fn_src text;
  old_snippet text := E'  ELSIF TG_TABLE_NAME = ''OutboundLoanBackfillSourceAllocation'' THEN\n    SELECT * INTO STRICT backfill FROM public."OutboundLoan" WHERE "id" = NEW."outboundLoanId";\n    IF backfill."entryMode" <> ''backfill''';
  new_snippet text := E'  ELSIF TG_TABLE_NAME = ''OutboundLoanBackfillSourceAllocation'' THEN\n    IF NOT EXISTS (SELECT 1 FROM public."OutboundLoanBackfillSourceAllocation" WHERE "id" = NEW."id") THEN\n      RETURN NULL;\n    END IF;\n    SELECT * INTO STRICT backfill FROM public."OutboundLoan" WHERE "id" = NEW."outboundLoanId";\n    IF backfill."entryMode" = ''backfill'' AND backfill."status" IN (''draft'', ''returned'') THEN\n      RETURN NULL;\n    END IF;\n    IF backfill."entryMode" <> ''backfill''';
BEGIN
  fn_src := pg_catalog.pg_get_functiondef(fn_oid);
  IF strpos(fn_src, new_snippet) = 0 THEN
    IF strpos(fn_src, old_snippet) = 0 THEN
      RAISE EXCEPTION 'migration #419 anchor drifted in jg_outbound_loan_disb_deduct_check()' USING ERRCODE = '23514';
    END IF;
    fn_src := replace(fn_src, old_snippet, new_snippet);
    EXECUTE fn_src;
    EXECUTE 'REVOKE ALL ON FUNCTION public."jg_outbound_loan_disb_deduct_check"() FROM PUBLIC';
  END IF;
END $patch_outbound_deduct$;

-- D7: OutboundLoanRepayment
ALTER TABLE public."OutboundLoanRepayment"
  DROP CONSTRAINT IF EXISTS "OutboundLoanRepay_status_chk",
  DROP CONSTRAINT IF EXISTS "OutboundLoanRepay_state_tuple_chk",
  ADD CONSTRAINT "OutboundLoanRepay_status_chk" CHECK (
    "status" IN ('draft', 'pending_review', 'returned', 'confirmed', 'reversed', 'cancelled')
  ),
  ADD CONSTRAINT "OutboundLoanRepay_state_tuple_chk" CHECK (
    (
      "status" IN ('draft', 'pending_review')
      AND ("receiptChannel" <> 'public_cash' OR "openingTreatment" = 'included_in_opening')
      AND "registrationId" IS NULL
      AND "sourceBatchId" IS NULL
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
      AND ("receiptChannel" <> 'public_cash' OR "openingTreatment" = 'included_in_opening')
      AND "registrationId" IS NULL
      AND "sourceBatchId" IS NULL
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
      AND ("receiptChannel" <> 'public_cash' OR "openingTreatment" = 'included_in_opening')
      AND "registrationId" IS NULL
      AND "sourceBatchId" IS NULL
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
        ("openingTreatment" = 'post_opening_add' AND "registrationId" IS NOT NULL AND "sourceBatchId" IS NOT NULL)
        OR ("openingTreatment" = 'included_in_opening' AND "registrationId" IS NULL AND "sourceBatchId" IS NULL)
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
        ("openingTreatment" = 'post_opening_add' AND "registrationId" IS NOT NULL AND "sourceBatchId" IS NOT NULL AND "reversalRegistrationId" IS NOT NULL)
        OR ("openingTreatment" = 'included_in_opening' AND "registrationId" IS NULL AND "sourceBatchId" IS NULL AND "reversalRegistrationId" IS NULL)
      )
    )
  );

CREATE OR REPLACE FUNCTION public."jg_outbound_loan_repay_immutable"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'outbound loan repayment records cannot be deleted' USING ERRCODE = '23514';
  END IF;
  IF OLD."status" IN ('reversed', 'cancelled') THEN
    RAISE EXCEPTION 'terminal outbound loan repayment record is permanently immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD."status" = 'confirmed' THEN
    IF NEW."status" <> 'reversed' THEN
      RAISE EXCEPTION 'confirmed outbound loan repayment record can only transition to reversed' USING ERRCODE = '23514';
    END IF;
    IF (to_jsonb(NEW) - ARRAY['status', 'reversedAt', 'reversedByUserId', 'reversalReason', 'reversalRegistrationId', 'reversalIdempotencyKey', 'updatedAt'])
      IS DISTINCT FROM
      (to_jsonb(OLD) - ARRAY['status', 'reversedAt', 'reversedByUserId', 'reversalReason', 'reversalRegistrationId', 'reversalIdempotencyKey', 'updatedAt']) THEN
      RAISE EXCEPTION 'confirmed outbound loan repayment core facts are immutable during reversal' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD."status" = 'pending_review' THEN
    IF NEW."status" = 'confirmed' THEN
      IF OLD."openingTreatment" = 'post_opening_add' THEN
        IF (to_jsonb(NEW) - ARRAY['status', 'confirmedAt', 'confirmedByUserId', 'reviewNote', 'registrationId', 'sourceBatchId', 'updatedAt'])
          IS DISTINCT FROM
          (to_jsonb(OLD) - ARRAY['status', 'confirmedAt', 'confirmedByUserId', 'reviewNote', 'registrationId', 'sourceBatchId', 'updatedAt']) THEN
          RAISE EXCEPTION 'pending_review post_opening_add outbound loan repayment core facts cannot be altered during confirmation' USING ERRCODE = '23514';
        END IF;
      ELSE
        IF (to_jsonb(NEW) - ARRAY['status', 'confirmedAt', 'confirmedByUserId', 'reviewNote', 'updatedAt'])
          IS DISTINCT FROM
          (to_jsonb(OLD) - ARRAY['status', 'confirmedAt', 'confirmedByUserId', 'reviewNote', 'updatedAt']) THEN
          RAISE EXCEPTION 'pending_review outbound loan repayment core facts cannot be altered during confirmation' USING ERRCODE = '23514';
        END IF;
      END IF;
    ELSIF NEW."status" = 'returned' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'returnedAt', 'returnedByUserId', 'returnReason', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'returnedAt', 'returnedByUserId', 'returnReason', 'updatedAt']) THEN
        RAISE EXCEPTION 'pending_review outbound loan repayment core facts cannot be altered when returned' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status" = 'draft' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'updatedAt']) THEN
        RAISE EXCEPTION 'pending_review outbound loan repayment core facts cannot be altered when withdrawn to draft' USING ERRCODE = '23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'pending_review outbound loan repayment can only be confirmed, returned, or withdrawn to draft' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD."status" = 'draft' THEN
    IF NEW."status" = 'draft' THEN
      IF NEW."revision" < OLD."revision"
        OR NEW."openingTreatment" IS DISTINCT FROM OLD."openingTreatment"
        OR NEW."id" <> OLD."id"
        OR NEW."code" <> OLD."code"
        OR NEW."createdByUserId" <> OLD."createdByUserId"
        OR NEW."idempotencyKey" <> OLD."idempotencyKey" THEN
        RAISE EXCEPTION 'draft outbound loan repayment edit must retain identity & openingTreatment' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status" = 'pending_review' THEN
      IF NEW."revision" <> OLD."revision" + 1
        OR NEW."openingTreatment" IS DISTINCT FROM OLD."openingTreatment"
        OR NEW."id" <> OLD."id"
        OR NEW."code" <> OLD."code"
        OR NEW."createdByUserId" <> OLD."createdByUserId"
        OR NEW."idempotencyKey" <> OLD."idempotencyKey" THEN
        RAISE EXCEPTION 'draft outbound loan repayment resubmit must increment revision and retain identity & openingTreatment' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status" = 'cancelled' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'cancelledAt', 'cancelledByUserId', 'cancelReason', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'cancelledAt', 'cancelledByUserId', 'cancelReason', 'updatedAt']) THEN
        RAISE EXCEPTION 'draft outbound loan repayment core facts cannot be altered when cancelled' USING ERRCODE = '23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'draft outbound loan repayment can only be edited, resubmitted, or cancelled' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD."status" = 'returned' THEN
    IF NEW."status" = 'pending_review' THEN
      IF NEW."revision" <> OLD."revision" + 1
        OR NEW."openingTreatment" IS DISTINCT FROM OLD."openingTreatment"
        OR NEW."id" <> OLD."id"
        OR NEW."code" <> OLD."code"
        OR NEW."createdByUserId" <> OLD."createdByUserId"
        OR NEW."idempotencyKey" <> OLD."idempotencyKey" THEN
        RAISE EXCEPTION 'returned outbound loan repayment resubmit must increment revision and retain identity & openingTreatment' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status" = 'cancelled' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'cancelledAt', 'cancelledByUserId', 'cancelReason', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'cancelledAt', 'cancelledByUserId', 'cancelReason', 'updatedAt']) THEN
        RAISE EXCEPTION 'returned outbound loan repayment core facts cannot be altered when cancelled' USING ERRCODE = '23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'returned outbound loan repayment can only be resubmitted or cancelled' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public."jg_outbound_loan_repay_immutable"() FROM PUBLIC;

-- D8: LoanBilateralOffsetRecord (explicitly allows editing counterpartyKey + 4 counterparty snapshot columns in draft & returned)
ALTER TABLE public."LoanBilateralOffsetRecord"
  DROP CONSTRAINT IF EXISTS "LoanBilateralOffset_status_chk",
  DROP CONSTRAINT IF EXISTS "LoanBilateralOffset_state_tuple_chk",
  ADD CONSTRAINT "LoanBilateralOffset_status_chk" CHECK (
    "status" IN ('draft', 'pending_review', 'returned', 'confirmed', 'reversed', 'cancelled')
  ),
  ADD CONSTRAINT "LoanBilateralOffset_state_tuple_chk" CHECK (
    (
      "status" IN ('draft', 'pending_review')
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
      AND "reversalIdempotencyKey" IS NULL
    ) OR (
      "status" = 'returned'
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
      AND "reversalIdempotencyKey" IS NULL
    ) OR (
      "status" = 'cancelled'
      AND "confirmedAt" IS NULL
      AND "confirmedByUserId" IS NULL
      AND "cancelledAt" IS NOT NULL
      AND "cancelledByUserId" IS NOT NULL
      AND nullif(btrim("cancelReason"), '') IS NOT NULL
      AND "reversedAt" IS NULL
      AND "reversedByUserId" IS NULL
      AND "reversalReason" IS NULL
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
      AND "reversalIdempotencyKey" IS NULL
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
    )
  );

CREATE OR REPLACE FUNCTION public."jg_loan_bilateral_offset_immutable"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'loan bilateral offset records cannot be deleted' USING ERRCODE = '23514';
  END IF;
  IF OLD."status" IN ('reversed', 'cancelled') THEN
    RAISE EXCEPTION 'terminal loan bilateral offset record is permanently immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD."status" = 'confirmed' THEN
    IF NEW."status" <> 'reversed' THEN
      RAISE EXCEPTION 'confirmed loan bilateral offset record can only transition to reversed' USING ERRCODE = '23514';
    END IF;
    IF (to_jsonb(NEW) - ARRAY['status', 'reversedAt', 'reversedByUserId', 'reversalReason', 'reversalIdempotencyKey', 'updatedAt'])
      IS DISTINCT FROM
      (to_jsonb(OLD) - ARRAY['status', 'reversedAt', 'reversedByUserId', 'reversalReason', 'reversalIdempotencyKey', 'updatedAt']) THEN
      RAISE EXCEPTION 'confirmed loan bilateral offset core facts are immutable during reversal' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD."status" = 'pending_review' THEN
    IF NEW."status" = 'confirmed' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'confirmedAt', 'confirmedByUserId', 'reviewNote', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'confirmedAt', 'confirmedByUserId', 'reviewNote', 'updatedAt']) THEN
        RAISE EXCEPTION 'pending_review loan bilateral offset core facts cannot be altered during confirmation' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status" = 'returned' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'returnedAt', 'returnedByUserId', 'returnReason', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'returnedAt', 'returnedByUserId', 'returnReason', 'updatedAt']) THEN
        RAISE EXCEPTION 'pending_review loan bilateral offset core facts cannot be altered when returned' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status" = 'draft' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'updatedAt']) THEN
        RAISE EXCEPTION 'pending_review loan bilateral offset core facts cannot be altered when withdrawn to draft' USING ERRCODE = '23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'pending_review loan bilateral offset can only be confirmed, returned, or withdrawn to draft' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD."status" = 'draft' THEN
    -- Allows editing counterpartyKey, counterpartyKind, counterpartyId, counterpartyNameSnapshot, and all business fields.
    IF NEW."status" = 'draft' THEN
      IF NEW."revision" < OLD."revision"
        OR NEW."id" <> OLD."id"
        OR NEW."code" <> OLD."code"
        OR NEW."createdByUserId" <> OLD."createdByUserId"
        OR NEW."idempotencyKey" <> OLD."idempotencyKey" THEN
        RAISE EXCEPTION 'draft loan bilateral offset edit must retain identity' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status" = 'pending_review' THEN
      IF NEW."revision" <> OLD."revision" + 1
        OR NEW."id" <> OLD."id"
        OR NEW."code" <> OLD."code"
        OR NEW."createdByUserId" <> OLD."createdByUserId"
        OR NEW."idempotencyKey" <> OLD."idempotencyKey" THEN
        RAISE EXCEPTION 'draft loan bilateral offset resubmit must increment revision and retain identity' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status" = 'cancelled' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'cancelledAt', 'cancelledByUserId', 'cancelReason', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'cancelledAt', 'cancelledByUserId', 'cancelReason', 'updatedAt']) THEN
        RAISE EXCEPTION 'draft loan bilateral offset core facts cannot be altered when cancelled' USING ERRCODE = '23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'draft loan bilateral offset can only be edited, resubmitted, or cancelled' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD."status" = 'returned' THEN
    -- Allows editing counterpartyKey, counterpartyKind, counterpartyId, counterpartyNameSnapshot, and all business fields.
    IF NEW."status" = 'pending_review' THEN
      IF NEW."revision" <> OLD."revision" + 1
        OR NEW."id" <> OLD."id"
        OR NEW."code" <> OLD."code"
        OR NEW."createdByUserId" <> OLD."createdByUserId"
        OR NEW."idempotencyKey" <> OLD."idempotencyKey" THEN
        RAISE EXCEPTION 'returned loan bilateral offset resubmit must increment revision and retain identity' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status" = 'cancelled' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'cancelledAt', 'cancelledByUserId', 'cancelReason', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'cancelledAt', 'cancelledByUserId', 'cancelReason', 'updatedAt']) THEN
        RAISE EXCEPTION 'returned loan bilateral offset core facts cannot be altered when cancelled' USING ERRCODE = '23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'returned loan bilateral offset can only be resubmitted or cancelled' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public."jg_loan_bilateral_offset_immutable"() FROM PUBLIC;

-- D9: OfflinePaidBackfillRecord (+ 'draft' & 'cancelled') & OfflinePaidBackfillAllocation
ALTER TABLE public."OfflinePaidBackfillRecord"
  DROP CONSTRAINT IF EXISTS "OfflinePaidBackfillRecord_status_check",
  DROP CONSTRAINT IF EXISTS "OfflinePaidBackfillRecord_registration_tuple_check",
  ADD CONSTRAINT "OfflinePaidBackfillRecord_status_check" CHECK (
    "status" IN ('draft', 'pending_review', 'returned', 'confirmed', 'reversed', 'cancelled')
  ),
  ADD CONSTRAINT "OfflinePaidBackfillRecord_registration_tuple_check" CHECK (
    (
      "status" IN ('draft', 'pending_review', 'returned', 'cancelled')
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
  );

CREATE OR REPLACE FUNCTION public."jg_offline_backfill_record_immutable"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'offline paid backfill records cannot be deleted' USING ERRCODE = '23514';
  END IF;
  IF OLD."status" IN ('reversed', 'cancelled') THEN
    RAISE EXCEPTION 'terminal offline paid backfill record is permanently immutable' USING ERRCODE = '23514';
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
    IF NEW."status" IN ('confirmed', 'returned') THEN
      NULL;
    ELSIF NEW."status" = 'draft' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'updatedAt']) THEN
        RAISE EXCEPTION 'pending_review offline paid backfill core facts cannot be altered when withdrawn to draft' USING ERRCODE = '23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'pending_review offline paid backfill record can only be confirmed, returned, or withdrawn to draft' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD."status" = 'draft' THEN
    IF NEW."status" = 'draft' THEN
      IF NEW."revision" < OLD."revision"
        OR NEW."id" <> OLD."id"
        OR NEW."code" <> OLD."code"
        OR NEW."createdByUserId" <> OLD."createdByUserId"
        OR NEW."idempotencyKey" <> OLD."idempotencyKey" THEN
        RAISE EXCEPTION 'draft offline paid backfill edit must retain identity' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status" = 'pending_review' THEN
      IF NEW."revision" <= OLD."revision"
        OR NEW."id" <> OLD."id"
        OR NEW."code" <> OLD."code"
        OR NEW."createdByUserId" <> OLD."createdByUserId"
        OR NEW."idempotencyKey" <> OLD."idempotencyKey" THEN
        RAISE EXCEPTION 'draft offline paid backfill resubmit must increment revision and retain identity' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status" = 'cancelled' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'note', 'returnReason', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'note', 'returnReason', 'updatedAt']) THEN
        RAISE EXCEPTION 'draft offline paid backfill core facts cannot be altered when cancelled' USING ERRCODE = '23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'draft offline paid backfill record can only be edited, resubmitted, or cancelled' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD."status" = 'returned' THEN
    IF NEW."status" = 'pending_review' THEN
      IF NEW."revision" <= OLD."revision" THEN
        RAISE EXCEPTION 'returned offline paid backfill record can only be resubmitted with incremented revision' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status" = 'cancelled' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'note', 'returnReason', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'note', 'returnReason', 'updatedAt']) THEN
        RAISE EXCEPTION 'returned offline paid backfill core facts cannot be altered when cancelled' USING ERRCODE = '23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'returned offline paid backfill record can only be resubmitted or cancelled' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public."jg_offline_backfill_record_immutable"() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public."jg_offline_backfill_alloc_immutable"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public."OfflinePaidBackfillRecord" r
    WHERE r."id" = OLD."recordId"
      AND r."status" IN ('draft', 'returned')
  ) THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    IF NEW."recordId" IS DISTINCT FROM OLD."recordId" THEN
      RAISE EXCEPTION 'offline paid backfill allocations are immutable' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'offline paid backfill allocations are immutable' USING ERRCODE = '23514';
END;
$$;
REVOKE ALL ON FUNCTION public."jg_offline_backfill_alloc_immutable"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "OfflinePaidBackfillAllocation_immutable" ON public."OfflinePaidBackfillAllocation";
CREATE TRIGGER "OfflinePaidBackfillAllocation_immutable"
  BEFORE UPDATE OR DELETE ON public."OfflinePaidBackfillAllocation"
  FOR EACH ROW EXECUTE FUNCTION public."jg_offline_backfill_alloc_immutable"();

-- D10: PrincipalRepaymentBackfillRecord & PrincipalRepaymentBackfillSourceAllocation
ALTER TABLE public."PrincipalRepaymentBackfillRecord"
  DROP CONSTRAINT IF EXISTS "PrincipalRepaymentBackfill_status_chk",
  DROP CONSTRAINT IF EXISTS "PrincipalRepaymentBackfill_state_tuple_chk",
  ADD CONSTRAINT "PrincipalRepaymentBackfill_status_chk" CHECK (
    "status" IN ('draft', 'pending_review', 'returned', 'confirmed', 'reversed', 'cancelled')
  ),
  ADD CONSTRAINT "PrincipalRepaymentBackfill_state_tuple_chk" CHECK (
    (
      "status" IN ('draft', 'pending_review')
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
  );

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
    ELSIF NEW."status" = 'draft' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'updatedAt']) THEN
        RAISE EXCEPTION 'pending_review principal repayment backfill core facts cannot be altered when withdrawn to draft' USING ERRCODE = '23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'pending_review principal repayment backfill can only be confirmed, returned, or withdrawn to draft' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD."status" = 'draft' THEN
    IF NEW."status" = 'draft' THEN
      IF NEW."revision" < OLD."revision"
        OR NEW."openingTreatment" IS DISTINCT FROM OLD."openingTreatment"
        OR NEW."id" <> OLD."id"
        OR NEW."code" <> OLD."code"
        OR NEW."createdByUserId" <> OLD."createdByUserId"
        OR NEW."idempotencyKey" <> OLD."idempotencyKey" THEN
        RAISE EXCEPTION 'draft principal repayment backfill edit must retain identity & openingTreatment' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status" = 'pending_review' THEN
      IF NEW."revision" <> OLD."revision" + 1
        OR NEW."openingTreatment" IS DISTINCT FROM OLD."openingTreatment"
        OR NEW."id" <> OLD."id"
        OR NEW."code" <> OLD."code"
        OR NEW."createdByUserId" <> OLD."createdByUserId"
        OR NEW."idempotencyKey" <> OLD."idempotencyKey" THEN
        RAISE EXCEPTION 'draft principal repayment backfill resubmit must increment revision and retain identity & openingTreatment' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status" = 'cancelled' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'cancelledAt', 'cancelledByUserId', 'cancelReason', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'cancelledAt', 'cancelledByUserId', 'cancelReason', 'updatedAt']) THEN
        RAISE EXCEPTION 'draft principal repayment backfill core facts cannot be altered when cancelled' USING ERRCODE = '23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'draft principal repayment backfill can only be edited, resubmitted, or cancelled' USING ERRCODE = '23514';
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

CREATE OR REPLACE FUNCTION public."jg_principal_repayment_backfill_alloc_immutable"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public."PrincipalRepaymentBackfillRecord" r
    WHERE r."id" = OLD."backfillId"
      AND r."status" IN ('draft', 'returned')
  ) THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    IF NEW."backfillId" IS DISTINCT FROM OLD."backfillId" THEN
      RAISE EXCEPTION 'principal repayment backfill source allocations are immutable' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'principal repayment backfill source allocations are immutable' USING ERRCODE = '23514';
END;
$$;
REVOKE ALL ON FUNCTION public."jg_principal_repayment_backfill_alloc_immutable"() FROM PUBLIC;

-- Allow draft/returned PrincipalRepaymentBackfillSourceAllocation edits before confirmation
-- while keeping confirmed/reversed conservation 100% untouched.
DO $patch_pr_backfill_deduct$
DECLARE
  fn_oid regprocedure := 'public.jg_principal_repayment_backfill_deduct_check()'::regprocedure;
  fn_src text;
  old_snippet text := E'  ELSE\n    SELECT * INTO STRICT rec FROM public."PrincipalRepaymentBackfillRecord" WHERE "id" = NEW."backfillId";\n    IF rec."openingTreatment" <> ''post_opening_deduct''';
  new_snippet text := E'  ELSE\n    IF NOT EXISTS (SELECT 1 FROM public."PrincipalRepaymentBackfillSourceAllocation" WHERE "id" = NEW."id") THEN\n      RETURN NULL;\n    END IF;\n    SELECT * INTO STRICT rec FROM public."PrincipalRepaymentBackfillRecord" WHERE "id" = NEW."backfillId";\n    IF rec."status" IN (''draft'', ''returned'') THEN\n      RETURN NULL;\n    END IF;\n    IF rec."openingTreatment" <> ''post_opening_deduct''';
BEGIN
  fn_src := pg_catalog.pg_get_functiondef(fn_oid);
  IF strpos(fn_src, new_snippet) = 0 THEN
    IF strpos(fn_src, old_snippet) = 0 THEN
      RAISE EXCEPTION 'migration #419 anchor drifted in jg_principal_repayment_backfill_deduct_check()' USING ERRCODE = '23514';
    END IF;
    fn_src := replace(fn_src, old_snippet, new_snippet);
    EXECUTE fn_src;
    EXECUTE 'REVOKE ALL ON FUNCTION public."jg_principal_repayment_backfill_deduct_check"() FROM PUBLIC';
  END IF;
END $patch_pr_backfill_deduct$;

-- D11: ContractLegacyDebtOffset
ALTER TABLE public."ContractLegacyDebtOffset"
  DROP CONSTRAINT IF EXISTS "ContractLegacyDebtOffset_status_check",
  DROP CONSTRAINT IF EXISTS "ContractLegacyDebtOffset_state_tuple_check",
  ADD CONSTRAINT "ContractLegacyDebtOffset_status_check" CHECK (
    "status" IN ('draft', 'pending_review', 'returned', 'confirmed', 'reversed', 'cancelled')
  ),
  ADD CONSTRAINT "ContractLegacyDebtOffset_state_tuple_check" CHECK (
    (
      "status" IN ('draft', 'pending_review')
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
      AND "reversalIdempotencyKey" IS NULL
    ) OR (
      "status" = 'returned'
      AND "confirmedAt" IS NULL
      AND "confirmedByUserId" IS NULL
      AND "returnedAt" IS NOT NULL
      AND "returnedByUserId" IS NOT NULL
      AND "returnReason" IS NOT NULL AND length(btrim("returnReason")) > 0
      AND "cancelledAt" IS NULL
      AND "cancelledByUserId" IS NULL
      AND "cancelReason" IS NULL
      AND "reversedAt" IS NULL
      AND "reversedByUserId" IS NULL
      AND "reversalReason" IS NULL
      AND "reversalIdempotencyKey" IS NULL
    ) OR (
      "status" = 'cancelled'
      AND "confirmedAt" IS NULL
      AND "confirmedByUserId" IS NULL
      AND "cancelledAt" IS NOT NULL
      AND "cancelledByUserId" IS NOT NULL
      AND "cancelReason" IS NOT NULL AND length(btrim("cancelReason")) > 0
      AND "reversedAt" IS NULL
      AND "reversedByUserId" IS NULL
      AND "reversalReason" IS NULL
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
      AND "reversalIdempotencyKey" IS NULL
    ) OR (
      "status" = 'reversed'
      AND "confirmedAt" IS NOT NULL
      AND "confirmedByUserId" IS NOT NULL
      AND "cancelledAt" IS NULL
      AND "cancelledByUserId" IS NULL
      AND "cancelReason" IS NULL
      AND "reversedAt" IS NOT NULL
      AND "reversedByUserId" IS NOT NULL
      AND "reversalReason" IS NOT NULL AND length(btrim("reversalReason")) > 0
      AND "reversalIdempotencyKey" IS NOT NULL AND length(btrim("reversalIdempotencyKey")) > 0
    )
  );

CREATE OR REPLACE FUNCTION public."jg_contract_legacy_debt_offset_immutable"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'contract legacy debt offset records cannot be deleted' USING ERRCODE = '23514';
  END IF;
  IF OLD."status" IN ('reversed', 'cancelled') THEN
    RAISE EXCEPTION 'terminal contract legacy debt offset record is permanently immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD."status" = 'confirmed' THEN
    IF NEW."status" <> 'reversed' THEN
      RAISE EXCEPTION 'confirmed contract legacy debt offset can only transition to reversed' USING ERRCODE = '23514';
    END IF;
    IF (to_jsonb(NEW) - ARRAY['status', 'reversedAt', 'reversedByUserId', 'reversalReason', 'reversalIdempotencyKey', 'updatedAt'])
      IS DISTINCT FROM
      (to_jsonb(OLD) - ARRAY['status', 'reversedAt', 'reversedByUserId', 'reversalReason', 'reversalIdempotencyKey', 'updatedAt']) THEN
      RAISE EXCEPTION 'confirmed contract legacy debt offset core facts are immutable during reversal' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD."status" = 'pending_review' THEN
    IF NEW."status" = 'confirmed' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'confirmedAt', 'confirmedByUserId', 'reviewNote', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'confirmedAt', 'confirmedByUserId', 'reviewNote', 'updatedAt']) THEN
        RAISE EXCEPTION 'pending_review contract legacy debt offset core facts cannot be altered during confirmation' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status" = 'returned' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'returnedAt', 'returnedByUserId', 'returnReason', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'returnedAt', 'returnedByUserId', 'returnReason', 'updatedAt']) THEN
        RAISE EXCEPTION 'pending_review contract legacy debt offset core facts cannot be altered when returned' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status" = 'draft' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'updatedAt']) THEN
        RAISE EXCEPTION 'pending_review contract legacy debt offset core facts cannot be altered when withdrawn to draft' USING ERRCODE = '23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'pending_review contract legacy debt offset can only be confirmed, returned, or withdrawn to draft' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD."status" = 'draft' THEN
    IF NEW."status" = 'draft' THEN
      IF NEW."revision" < OLD."revision"
        OR NEW."id" <> OLD."id"
        OR NEW."code" <> OLD."code"
        OR NEW."createdByUserId" <> OLD."createdByUserId"
        OR NEW."idempotencyKey" <> OLD."idempotencyKey" THEN
        RAISE EXCEPTION 'draft contract legacy debt offset edit must retain identity' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status" = 'pending_review' THEN
      IF NEW."revision" <> OLD."revision" + 1
        OR NEW."id" <> OLD."id"
        OR NEW."code" <> OLD."code"
        OR NEW."createdByUserId" <> OLD."createdByUserId"
        OR NEW."idempotencyKey" <> OLD."idempotencyKey" THEN
        RAISE EXCEPTION 'draft contract legacy debt offset resubmit must increment revision and retain identity' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status" = 'cancelled' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'cancelledAt', 'cancelledByUserId', 'cancelReason', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'cancelledAt', 'cancelledByUserId', 'cancelReason', 'updatedAt']) THEN
        RAISE EXCEPTION 'draft contract legacy debt offset core facts cannot be altered when cancelled' USING ERRCODE = '23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'draft contract legacy debt offset can only be edited, resubmitted, or cancelled' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD."status" = 'returned' THEN
    IF NEW."status" = 'pending_review' THEN
      IF NEW."revision" <> OLD."revision" + 1
        OR NEW."id" <> OLD."id"
        OR NEW."code" <> OLD."code"
        OR NEW."createdByUserId" <> OLD."createdByUserId"
        OR NEW."idempotencyKey" <> OLD."idempotencyKey" THEN
        RAISE EXCEPTION 'returned contract legacy debt offset resubmit must increment revision and retain identity' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status" = 'cancelled' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'cancelledAt', 'cancelledByUserId', 'cancelReason', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'cancelledAt', 'cancelledByUserId', 'cancelReason', 'updatedAt']) THEN
        RAISE EXCEPTION 'returned contract legacy debt offset core facts cannot be altered when cancelled' USING ERRCODE = '23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'returned contract legacy debt offset can only be resubmitted or cancelled' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public."jg_contract_legacy_debt_offset_immutable"() FROM PUBLIC;

-- =============================================================================
-- 4. Class E1-E2: ContractSignedChange & ContractV2ArchiveReview
-- =============================================================================

-- E1: ContractSignedChange
ALTER TABLE public."ContractSignedChange"
  DROP CONSTRAINT IF EXISTS "ContractSignedChange_status_check",
  DROP CONSTRAINT IF EXISTS "ContractSignedChange_review_check",
  ADD CONSTRAINT "ContractSignedChange_status_check" CHECK (
    "status" IN ('draft', 'pending_review', 'approved', 'rejected', 'abandoned', 'cancelled')
  ),
  ADD CONSTRAINT "ContractSignedChange_review_check" CHECK (
    (
      "status" = 'pending_review'
      AND "reviewedByUserId" IS NULL
      AND "reviewedAt" IS NULL
      AND "reviewReason" IS NULL
    ) OR (
      "status" IN ('draft', 'abandoned', 'cancelled')
      AND "reviewedByUserId" IS NULL
      AND "reviewedAt" IS NULL
    ) OR (
      "status" = 'approved'
      AND "reviewedByUserId" IS NOT NULL
      AND "reviewedAt" IS NOT NULL
      AND "reviewReason" IS NULL
    ) OR (
      "status" = 'rejected'
      AND "reviewedByUserId" IS NOT NULL
      AND "reviewedAt" IS NOT NULL
      AND coalesce(btrim("reviewReason"), '') <> ''
    )
  );

CREATE OR REPLACE FUNCTION public.jg_contract_signed_change_history_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '已提交的补充协议记录不可删除' USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD."status" IN ('approved', 'rejected', 'abandoned', 'cancelled') THEN
      RAISE EXCEPTION '补充协议提交事实或复核结果不可覆写' USING ERRCODE = '23514';
    END IF;

    IF OLD."status" = 'pending_review' THEN
      IF NEW."status" IN ('approved', 'rejected') THEN
        IF (to_jsonb(NEW) - ARRAY['status', 'reviewedByUserId', 'reviewedAt', 'reviewReason'])
           IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'reviewedByUserId', 'reviewedAt', 'reviewReason']) THEN
          RAISE EXCEPTION '补充协议提交事实或复核结果不可覆写' USING ERRCODE = '23514';
        END IF;
        IF NEW."status" = 'approved' AND NOT EXISTS (
          SELECT 1 FROM public."ContractVersion" v
          JOIN public."ContractFormalFile" f ON f."contractVersionId" = v."id"
          WHERE v."id" = NEW."baseVersionId" AND v."contractId" = NEW."contractId"
            AND v."status" = 'effective' AND f."id" = NEW."appendixFormalFileId"
            AND f."purpose" = 'signed_change_appendix' AND f."status" = 'active'
            AND f."confirmedByUserId" = NEW."reviewedByUserId" AND f."confirmedAt" = NEW."reviewedAt"
            AND f."confirmationSnapshot"->>'changeId' = NEW."id"
        ) THEN
          RAISE EXCEPTION '补充协议生效缺少同一文件及主管复核' USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
      ELSIF NEW."status" = 'draft' THEN
        IF (to_jsonb(NEW) - ARRAY['status', 'reviewReason'])
           IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'reviewReason']) THEN
          RAISE EXCEPTION '补充协议提交事实或复核结果不可覆写' USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
      ELSE
        RAISE EXCEPTION '补充协议提交事实或复核结果不可覆写' USING ERRCODE = '23514';
      END IF;
    ELSIF OLD."status" = 'draft' THEN
      IF NEW."status" NOT IN ('draft', 'pending_review', 'abandoned', 'cancelled') THEN
        RAISE EXCEPTION '补充协议提交事实或复核结果不可覆写' USING ERRCODE = '23514';
      END IF;
      IF NEW."id" IS DISTINCT FROM OLD."id"
         OR NEW."contractId" IS DISTINCT FROM OLD."contractId"
         OR NEW."baseVersionId" IS DISTINCT FROM OLD."baseVersionId"
         OR NEW."sequenceNo" IS DISTINCT FROM OLD."sequenceNo"
         OR NEW."submittedByUserId" IS DISTINCT FROM OLD."submittedByUserId"
         OR NEW."reviewedByUserId" IS NOT NULL
         OR NEW."reviewedAt" IS NOT NULL THEN
        RAISE EXCEPTION '补充协议提交事实或复核结果不可覆写' USING ERRCODE = '23514';
      END IF;
      IF NEW."status" IN ('abandoned', 'cancelled') THEN
        IF (to_jsonb(NEW) - ARRAY['status', 'reviewReason'])
           IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'reviewReason']) THEN
          RAISE EXCEPTION '补充协议提交事实或复核结果不可覆写' USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
      END IF;
      IF (NEW."status" = 'pending_review' OR NEW."appendixFormalFileId" IS DISTINCT FROM OLD."appendixFormalFileId")
         AND NOT EXISTS (
           SELECT 1 FROM public."ContractVersion" v
           JOIN public."ContractFormalFile" f ON f."contractVersionId" = v."id"
           WHERE v."id" = NEW."baseVersionId" AND v."contractId" = NEW."contractId"
             AND v."status" = 'effective' AND f."id" = NEW."appendixFormalFileId"
             AND f."purpose" = 'signed_change_appendix' AND f."status" = 'active'
             AND f."uploadedByUserId" = NEW."submittedByUserId"
         ) THEN
        RAISE EXCEPTION '补充协议必须绑定当前合同及本人提交的签署原件' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    ELSE
      RAISE EXCEPTION '补充协议提交事实或复核结果不可覆写' USING ERRCODE = '23514';
    END IF;
  END IF;

  IF NEW."status" NOT IN ('draft', 'pending_review') OR NOT EXISTS (
    SELECT 1 FROM public."ContractVersion" v
    JOIN public."ContractFormalFile" f ON f."contractVersionId" = v."id"
    WHERE v."id" = NEW."baseVersionId" AND v."contractId" = NEW."contractId"
      AND v."status" = 'effective' AND f."id" = NEW."appendixFormalFileId"
      AND f."purpose" = 'signed_change_appendix' AND f."status" = 'active'
      AND f."uploadedByUserId" = NEW."submittedByUserId"
  ) THEN
    RAISE EXCEPTION '补充协议必须绑定当前合同及本人提交的签署原件' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.jg_contract_signed_change_history_guard() FROM PUBLIC;

-- E2: ContractV2ArchiveReview
ALTER TABLE public."ContractV2ArchiveReview"
  DROP CONSTRAINT IF EXISTS "ContractV2ArchiveReview_status_check",
  ADD CONSTRAINT "ContractV2ArchiveReview_status_check" CHECK (
    "status" IN ('draft', 'pending_confirm', 'confirmed', 'returned', 'withdrawn', 'abandoned')
  );

-- =============================================================================
-- 5. Class F5: 5 Contract Ledger Review Tables
-- =============================================================================

-- F5-1: ContractEconomicReview
ALTER TABLE public."ContractEconomicReview"
  DROP CONSTRAINT IF EXISTS "ContractEconomicReview_status_check",
  ADD CONSTRAINT "ContractEconomicReview_status_check" CHECK (
    "status" IN ('draft', 'pending_review', 'pending_finance', 'confirmed', 'returned', 'abandoned', 'cancelled')
  );

CREATE OR REPLACE FUNCTION public."protectContractEconomicReview"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD."status" IN ('confirmed', 'returned', 'abandoned', 'cancelled') THEN
    RAISE EXCEPTION '履约复核记录不可删除或覆盖，请保留历史' USING ERRCODE = '23514';
  END IF;

  IF OLD."status" = 'draft' THEN
    IF NEW."status" NOT IN ('draft', 'pending_review', 'abandoned', 'cancelled') THEN
      RAISE EXCEPTION '履约复核记录不可删除或覆盖，请保留历史' USING ERRCODE = '23514';
    END IF;
    IF NEW."id" IS DISTINCT FROM OLD."id"
       OR NEW."projectId" IS DISTINCT FROM OLD."projectId"
       OR NEW."preparedByUserId" IS DISTINCT FROM OLD."preparedByUserId"
       OR NEW."idempotencyKey" IS DISTINCT FROM OLD."idempotencyKey"
       OR NEW."confirmedAt" IS NOT NULL
       OR NEW."contractReviewedById" IS NOT NULL
       OR NEW."financeReviewedById" IS NOT NULL
       OR NEW."frozenSources" IS NOT NULL THEN
      RAISE EXCEPTION '已送审履约范围不可改写，请退回后重新发起' USING ERRCODE = '23514';
    END IF;
    IF NEW."status" IN ('abandoned', 'cancelled') THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'returnReason', 'returnedAt', 'revision'])
         IS DISTINCT FROM
         (to_jsonb(OLD) - ARRAY['status', 'returnReason', 'returnedAt', 'revision']) THEN
        RAISE EXCEPTION '已送审履约范围不可改写，请退回后重新发起' USING ERRCODE = '23514';
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  -- OLD.status IN ('pending_review', 'pending_finance')
  IF OLD."status" = 'pending_review' AND NEW."status" = 'draft' THEN
    IF NEW."contractReviewedById" IS NOT NULL
       OR NEW."financeReviewedById" IS NOT NULL
       OR NEW."confirmedAt" IS NOT NULL
       OR ROW(NEW."targetSourceRef",NEW."targetVersionId",NEW."supersedesReviewId",NEW."projectId",NEW."leftSourceRef",NEW."rightSourceRef",NEW."leftFingerprint",NEW."rightFingerprint",NEW."relation",NEW."coverage",NEW."reason",NEW."preparedByUserId",NEW."idempotencyKey",NEW."requestFingerprint") IS DISTINCT FROM
          ROW(OLD."targetSourceRef",OLD."targetVersionId",OLD."supersedesReviewId",OLD."projectId",OLD."leftSourceRef",OLD."rightSourceRef",OLD."leftFingerprint",OLD."rightFingerprint",OLD."relation",OLD."coverage",OLD."reason",OLD."preparedByUserId",OLD."idempotencyKey",OLD."requestFingerprint") THEN
      RAISE EXCEPTION '已送审履约范围不可改写，请退回后重新发起' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW."status" IN ('draft', 'abandoned', 'cancelled') THEN
    RAISE EXCEPTION '履约复核记录不可删除或覆盖，请保留历史' USING ERRCODE = '23514';
  END IF;

  IF ROW(NEW."targetSourceRef",NEW."targetVersionId",NEW."supersedesReviewId",NEW."projectId",NEW."leftSourceRef",NEW."rightSourceRef",NEW."leftFingerprint",NEW."rightFingerprint",NEW."relation",NEW."coverage",NEW."reason",NEW."preparedByUserId",NEW."idempotencyKey",NEW."requestFingerprint") IS DISTINCT FROM
     ROW(OLD."targetSourceRef",OLD."targetVersionId",OLD."supersedesReviewId",OLD."projectId",OLD."leftSourceRef",OLD."rightSourceRef",OLD."leftFingerprint",OLD."rightFingerprint",OLD."relation",OLD."coverage",OLD."reason",OLD."preparedByUserId",OLD."idempotencyKey",OLD."requestFingerprint") THEN
    RAISE EXCEPTION '已送审履约范围不可改写，请退回后重新发起' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public."protectContractEconomicReview"() FROM PUBLIC;

-- Align jg_guard_contract_direct_review_v1() so direct-signed ContractEconomicReview also
-- supports pending_review -> draft and draft edit/resubmit/abandon/cancel while keeping
-- confirmed/returned direct review verification 100% intact.
CREATE OR REPLACE FUNCTION public.jg_guard_contract_direct_review_v1()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  direct_refs JSONB;
  checked_refs JSONB := '[]'::jsonb;
  pin JSONB;
  input JSONB;
  side JSONB;
  mixed_old_side JSONB;
  source_position BIGINT;
  sources JSONB;
  v JSONB;
  source_file JSONB;
  locked_file RECORD;
  side_count INTEGER;
  counterparty_name TEXT;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD."status" = 'pending_review' AND NEW."status" = 'draft' THEN
      IF NEW."directSourcePins" IS DISTINCT FROM OLD."directSourcePins"
         OR NEW."frozenSources" IS NOT NULL
         OR NEW."confirmedAt" IS NOT NULL
         OR NEW."contractReviewedById" IS NOT NULL
         OR NEW."financeReviewedById" IS NOT NULL THEN
        RAISE EXCEPTION '已送审的直签来源坐标不可改写' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END IF;

    IF OLD."status" = 'draft' AND NEW."status" IN ('draft', 'abandoned', 'cancelled') THEN
      IF NEW."frozenSources" IS NOT NULL
         OR NEW."confirmedAt" IS NOT NULL
         OR NEW."contractReviewedById" IS NOT NULL
         OR NEW."financeReviewedById" IS NOT NULL THEN
        RAISE EXCEPTION '直签复核来源不能由调用方写入' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END IF;

    IF OLD."status" <> 'draft' AND NEW."directSourcePins" IS DISTINCT FROM OLD."directSourcePins" THEN
      RAISE EXCEPTION '已送审的直签来源坐标不可改写' USING ERRCODE = '23514';
    END IF;

    IF OLD."status" <> 'draft' AND OLD."directSourcePins" IS NULL THEN
      IF jsonb_path_exists(NEW."frozenSources", '$[*] ? (exists (@.directInput))') THEN
        RAISE EXCEPTION '直签复核来源不能由调用方写入' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END IF;
  END IF;

  SELECT COALESCE(jsonb_agg(source_ref ORDER BY source_ref COLLATE "C"), '[]'::jsonb) INTO direct_refs
  FROM (SELECT DISTINCT 'contract:' || c."id" AS source_ref
        FROM public."Contract" c JOIN public."ContractVersion" cv ON cv."contractId" = c."id" AND cv."versionNo" = 1
        WHERE c."projectId" = NEW."projectId" AND 'contract:' || c."id" IN (NEW."leftSourceRef", NEW."rightSourceRef")
          AND cv."draftData" ? 'directSigningInput') AS sources;
  IF NEW."directSourcePins" IS NULL THEN
    IF direct_refs <> '[]'::jsonb OR jsonb_path_exists(NEW."frozenSources", '$[*] ? (exists (@.directInput))') THEN
      RAISE EXCEPTION '直签原文书须按实际来源修订复核' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.jg_contract_direct_review_retention_binding_v1 b
                 WHERE b."protocolVersion" = 1 AND b."applicationRoleOid" = current_user::regrole::oid
                   AND current_user = session_user
                   AND b."databaseOid" = (SELECT d.oid FROM pg_catalog.pg_database d WHERE d.datname = current_database())) THEN
    RAISE EXCEPTION '直签复核来源尚未具备办理资格' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."status" NOT IN ('draft', 'pending_review') OR NEW."revision" <> 1 OR NEW."frozenSources" IS NOT NULL
       OR NEW."financeRequired" OR NEW."contractReviewedById" IS NOT NULL OR NEW."financeReviewedById" IS NOT NULL
       OR NEW."confirmedAt" IS NOT NULL OR NEW."returnedAt" IS NOT NULL OR NEW."returnReason" IS NOT NULL THEN
      RAISE EXCEPTION '直签复核必须先发起再办理' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD."status" = 'draft' AND NEW."status" = 'pending_review' THEN
    IF NEW."frozenSources" IS NOT NULL OR NEW."financeRequired"
       OR NEW."contractReviewedById" IS NOT NULL OR NEW."financeReviewedById" IS NOT NULL
       OR NEW."confirmedAt" IS NOT NULL OR NEW."returnedAt" IS NOT NULL OR NEW."returnReason" IS NOT NULL THEN
      RAISE EXCEPTION '直签复核当前阶段不能办理该动作' USING ERRCODE = '23514';
    END IF;
  ELSE
    IF OLD."status" <> 'pending_review' OR NEW."status" NOT IN ('confirmed', 'returned')
       OR NEW."revision" <> OLD."revision" + 1 OR NEW."financeRequired" OR NEW."financeReviewedById" IS NOT NULL THEN
      RAISE EXCEPTION '直签复核当前阶段不能办理该动作' USING ERRCODE = '23514';
    END IF;
    IF NEW."status" = 'returned' THEN
      IF NEW."frozenSources" IS NOT NULL OR NEW."confirmedAt" IS NOT NULL OR NEW."contractReviewedById" IS NOT NULL
         OR NEW."returnedAt" IS NULL OR length(btrim(COALESCE(NEW."returnReason", ''))) = 0 THEN
        RAISE EXCEPTION '直签复核退回事实不完整' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END IF;
    IF NEW."returnedAt" IS NOT NULL OR NEW."returnReason" IS NOT NULL THEN
      RAISE EXCEPTION '直签复核不能同时确认和退回' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF jsonb_typeof(NEW."directSourcePins") IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION '直签来源坐标不完整' USING ERRCODE = '23514';
  END IF;
  IF jsonb_array_length(NEW."directSourcePins") NOT BETWEEN 1 AND 2
     OR (jsonb_array_length(NEW."directSourcePins") = 1 AND NEW."coverage" <> '[]'::jsonb)
     OR (NEW."status" = 'confirmed' AND jsonb_typeof(NEW."frozenSources") IS DISTINCT FROM 'array')
     OR (NEW."status" <> 'confirmed' AND NEW."frozenSources" IS NOT NULL)
     OR COALESCE(jsonb_path_exists(NEW."frozenSources", '$[*] ? (exists (@.directInput))'), false) THEN
    RAISE EXCEPTION '直签来源坐标或冻结事实不完整' USING ERRCODE = '23514';
  END IF;

  IF NEW."status" = 'confirmed' AND (
      jsonb_array_length(NEW."frozenSources") <> 2
      OR jsonb_typeof(NEW."frozenSources"->0) IS DISTINCT FROM 'object'
      OR jsonb_typeof(NEW."frozenSources"->1) IS DISTINCT FROM 'object'
      OR NEW."frozenSources"#>>'{0,ref}' IS DISTINCT FROM NEW."leftSourceRef"
      OR NEW."frozenSources"#>>'{1,ref}' IS DISTINCT FROM NEW."rightSourceRef") THEN
    RAISE EXCEPTION '履约复核冻结文书必须与实际左右来源一致' USING ERRCODE = '23514';
  END IF;

  SELECT jsonb_object_agg(cv."id", jsonb_build_object('contractId', c."id", 'draftRevision', cv."draftRevision", 'input', q.input))
    INTO sources
    FROM public."ContractVersion" cv
    JOIN public."Contract" c ON c."id" = cv."contractId"
    JOIN public."Project" p ON p."id" = c."projectId"
    CROSS JOIN LATERAL (SELECT public.jg_contract_direct_pending_input_v1(cv."id") AS input) q
    WHERE c."projectId" = NEW."projectId" AND c."voidedAt" IS NULL AND p."isActive"
      AND cv."versionNo" = 1 AND cv."changeType" = 'original' AND cv."numericProtocolVersion" = 2 AND cv."status" = 'draft'
      AND cv."effectiveAt" IS NULL AND cv."firstSubmittedAt" IS NULL AND cv."draftData" ? 'directSigningInput'
      AND cv."id" IN (SELECT item->>'contractVersionId' FROM jsonb_array_elements(NEW."directSourcePins") item);

  FOR pin IN SELECT value FROM jsonb_array_elements(NEW."directSourcePins") LOOP
    IF jsonb_typeof(pin) IS DISTINCT FROM 'object'
       OR NOT pin ?& ARRAY['sourceRef', 'contractVersionId', 'sourceRevision', 'inputSha256']
       OR (pin - ARRAY['sourceRef', 'contractVersionId', 'sourceRevision', 'inputSha256']) <> '{}'::jsonb
       OR jsonb_typeof(pin->'sourceRef') IS DISTINCT FROM 'string'
       OR jsonb_typeof(pin->'contractVersionId') IS DISTINCT FROM 'string'
       OR jsonb_typeof(pin->'inputSha256') IS DISTINCT FROM 'string'
       OR jsonb_typeof(pin->'sourceRevision') IS DISTINCT FROM 'number'
       OR NOT COALESCE(pin->>'inputSha256' ~ '^[a-f0-9]{64}$', false)
       OR NOT COALESCE(pin->>'sourceRevision' ~ '^[1-9][0-9]{0,9}$', false)
       OR (pin->>'sourceRef') IS NOT DISTINCT FROM NEW."targetSourceRef" THEN
      RAISE EXCEPTION '直签来源坐标不正确' USING ERRCODE = '23514';
    END IF;
    v := sources->(pin->>'contractVersionId');
    IF v IS NULL OR v->'draftRevision' IS DISTINCT FROM pin->'sourceRevision'
      OR ('contract:' || (v->>'contractId')) IS DISTINCT FROM pin->>'sourceRef' THEN
      RAISE EXCEPTION '已签原文书已变化，请按当前资料复核' USING ERRCODE = '23514';
    END IF;
    input := v->'input';
    IF input->>'state' IS DISTINCT FROM 'complete' OR input->'sourceRevision' IS DISTINCT FROM pin->'sourceRevision'
       OR input#>>'{Q,locator,projectId}' IS DISTINCT FROM NEW."projectId"
       OR input#>>'{Q,locator,contractId}' IS DISTINCT FROM (v->>'contractId')
       OR input#>>'{Q,locator,contractVersionId}' IS DISTINCT FROM (pin->>'contractVersionId')
       OR input#>'{Q,locator,draftRevision}' IS DISTINCT FROM pin->'sourceRevision'
       OR input->'inputSha256' IS DISTINCT FROM pin->'inputSha256'
       OR (CASE pin->>'sourceRef' WHEN NEW."leftSourceRef" THEN NEW."leftFingerprint" WHEN NEW."rightSourceRef" THEN NEW."rightFingerprint" END)
          IS DISTINCT FROM (pin->>'inputSha256') THEN
      RAISE EXCEPTION '已签原文书来源已变化，请重新核对' USING ERRCODE = '23514';
    END IF;
    checked_refs := checked_refs || jsonb_build_array(pin->'sourceRef');
    IF NEW."status" = 'confirmed' THEN
      SELECT count(*) INTO side_count FROM jsonb_array_elements(NEW."frozenSources") x WHERE x->>'ref' = pin->>'sourceRef';
      IF side_count <> 1 THEN
        RAISE EXCEPTION '直签复核冻结文书缺失或重复' USING ERRCODE = '23514';
      END IF;
      SELECT value, ordinality INTO side, source_position FROM jsonb_array_elements(NEW."frozenSources") WITH ORDINALITY
        WHERE value->>'ref' = pin->>'sourceRef';
      SELECT party#>>'{identity,name}' INTO counterparty_name
        FROM jsonb_array_elements(input#>'{Q,subjects,parties}') party
        WHERE party->>'cpsId' = input#>>'{Q,subjects,roles,counterpartyCpsId}';
      IF side->>'title' IS DISTINCT FROM input#>>'{Q,contract,name}'
         OR side->>'reference' IS DISTINCT FROM COALESCE(input#>>'{Q,contract,originalSignedNumber}', '未注明编号')
         OR side->>'counterparty' IS DISTINCT FROM counterparty_name
         OR side->>'version' IS DISTINCT FROM (pin->>'contractVersionId') || ':direct:' || (pin->>'sourceRevision') || ':' || (pin->>'inputSha256')
         OR side->>'projectId' IS DISTINCT FROM NEW."projectId"
         OR side->>'targetVersionId' IS DISTINCT FROM (pin->>'contractVersionId')
         OR side->'numericProtocolVersion' IS DISTINCT FROM '2'::jsonb
         OR side->'amountCents' IS DISTINCT FROM 'null'::jsonb
         OR side->'formal' IS DISTINCT FROM 'false'::jsonb
         OR side->'operatingBaseline' IS DISTINCT FROM 'null'::jsonb
         OR side->'amountYuan' IS DISTINCT FROM input#>'{Q,money,amountYuan}' THEN
        RAISE EXCEPTION '直签复核冻结事实不匹配' USING ERRCODE = '23514';
      END IF;
      FOR source_file IN SELECT value FROM jsonb_array_elements(input#>'{Q,signedFiles}') ORDER BY (value->>'fileId') COLLATE "C" LOOP
        SELECT f."id", f."objectKey", f."storageStatus", f."purgeReceiptId", f."contentSha256", f."sizeBytes", f."mimeType"
        INTO locked_file FROM public."FileObject" f WHERE f."id" = source_file->>'fileId' FOR UPDATE NOWAIT;
        IF NOT FOUND THEN
          RAISE EXCEPTION '直签原件不存在' USING ERRCODE = '23514';
        END IF;
        IF NOT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended(
            'jg:contract-direct-review-object-key-v1:' || locked_file."objectKey", 0)) THEN
          RAISE EXCEPTION '直签原件正在办理，请稍后重试' USING ERRCODE = '55P03';
        END IF;
        IF locked_file."storageStatus" <> 'active' OR locked_file."purgeReceiptId" IS NOT NULL
           OR locked_file."contentSha256" IS DISTINCT FROM source_file->>'contentSha256'
           OR to_jsonb(locked_file."sizeBytes") IS DISTINCT FROM source_file->'sizeBytes'
           OR locked_file."mimeType" IS DISTINCT FROM source_file->>'mimeType'
           OR EXISTS (SELECT 1 FROM public."FileObject" alias WHERE alias."objectKey" = locked_file."objectKey" AND alias."id" <> locked_file."id") THEN
          RAISE EXCEPTION '直签原件正在清理或存储来源有歧义' USING ERRCODE = '23514';
        END IF;
      END LOOP;
      NEW."frozenSources" := jsonb_set(NEW."frozenSources", ARRAY[(source_position - 1)::text],
        side || jsonb_build_object('directInput', jsonb_build_object('Q', input->'Q', 'inputSha256', input->'inputSha256')));
    END IF;
  END LOOP;

  IF checked_refs IS DISTINCT FROM direct_refs THEN
    RAISE EXCEPTION '直签复核必须使用实际完整文书范围' USING ERRCODE = '23514';
  END IF;
  IF NEW."status" = 'confirmed' AND jsonb_array_length(direct_refs) = 1 THEN
    mixed_old_side := CASE WHEN NEW."leftSourceRef" = direct_refs->>0
      THEN NEW."frozenSources"->1 ELSE NEW."frozenSources"->0 END;
    IF mixed_old_side->'coverageNumericProtocolVersion' IS DISTINCT FROM '2'::jsonb
       OR mixed_old_side->'excludedDeltaYuan' IS DISTINCT FROM to_jsonb('0.0000'::text)
       OR mixed_old_side ? 'excludedDeltaCents'
       OR mixed_old_side->'operatingBaseline' IS DISTINCT FROM 'null'::jsonb THEN
      RAISE EXCEPTION '混合来源复核不能冻结既有文书金额调整' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.jg_guard_contract_direct_review_v1() FROM PUBLIC;

-- F5-2: ContractBankVerificationRequest
ALTER TABLE public."ContractBankVerificationRequest"
  DROP CONSTRAINT IF EXISTS "ContractBankVerificationRequest_status_check",
  ADD CONSTRAINT "ContractBankVerificationRequest_status_check" CHECK (
    "status" IN ('draft', 'pending_confirm', 'confirmed', 'returned', 'abandoned', 'cancelled')
  );

DROP INDEX IF EXISTS public."ContractBankVerificationRequest_active_bank_identity";
CREATE UNIQUE INDEX "ContractBankVerificationRequest_active_bank_identity"
  ON public."ContractBankVerificationRequest"("bankIdentity")
  WHERE "status" IN ('pending_confirm', 'confirmed');

CREATE OR REPLACE FUNCTION public.guard_contract_bank_verification_request()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD."status" IN ('confirmed', 'returned', 'abandoned', 'cancelled') THEN
    RAISE EXCEPTION 'bank_verification_request_immutable';
  END IF;

  IF OLD."status" = 'draft' THEN
    IF NEW."status" NOT IN ('draft', 'pending_confirm', 'abandoned', 'cancelled') THEN
      RAISE EXCEPTION 'bank_verification_request_immutable';
    END IF;
    IF NEW."id" IS DISTINCT FROM OLD."id"
       OR NEW."recordedByUserId" IS DISTINCT FROM OLD."recordedByUserId"
       OR NEW."idempotencyKey" IS DISTINCT FROM OLD."idempotencyKey"
       OR NEW."confirmedByUserId" IS NOT NULL
       OR NEW."confirmedAt" IS NOT NULL
       OR NEW."signatureVersionId" IS NOT NULL
       OR NEW."holderEvidenceFileId" IS NOT NULL
       OR NEW."payerVerificationId" IS NOT NULL
       OR NEW."observationId" IS NOT NULL THEN
      RAISE EXCEPTION 'bank_verification_evidence_immutable';
    END IF;
    IF NEW."status" IN ('abandoned', 'cancelled') THEN
      IF (to_jsonb(NEW) - ARRAY['status']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status']) THEN
        RAISE EXCEPTION 'bank_verification_evidence_immutable';
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  -- OLD.status = 'pending_confirm'
  IF NEW."status" = 'draft' THEN
    IF (to_jsonb(NEW) - ARRAY['status']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status']) THEN
      RAISE EXCEPTION 'bank_verification_evidence_immutable';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW."status" NOT IN ('confirmed', 'returned') THEN
    RAISE EXCEPTION 'bank_verification_request_immutable';
  END IF;

  IF (to_jsonb(NEW) - ARRAY['status','confirmedByUserId','confirmedAt','signatureVersionId','holderEvidenceFileId','payerVerificationId','observationId'])
     IS DISTINCT FROM
     (to_jsonb(OLD) - ARRAY['status','confirmedByUserId','confirmedAt','signatureVersionId','holderEvidenceFileId','payerVerificationId','observationId']) THEN
    RAISE EXCEPTION 'bank_verification_evidence_immutable';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.guard_contract_bank_verification_request() FROM PUBLIC;

-- F5-3: ContractProxyExecution
ALTER TABLE public."ContractProxyExecution"
  DROP CONSTRAINT IF EXISTS "ContractProxyExecution_status_check",
  ADD CONSTRAINT "ContractProxyExecution_status_check" CHECK (
    "status" IN ('draft', 'pending_confirm', 'confirmed', 'returned', 'abandoned', 'cancelled')
  );

DROP INDEX IF EXISTS public."ContractProxyExecution_active_bank_reference";
CREATE UNIQUE INDEX "ContractProxyExecution_active_bank_reference"
  ON public."ContractProxyExecution"("actualPayerKey", "bankReference")
  WHERE "status" IN ('pending_confirm', 'confirmed');

CREATE OR REPLACE FUNCTION public.guard_enterprise_bank_event()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  party TEXT;
  reference TEXT;
BEGIN
  IF NEW."status" IN ('returned', 'draft', 'abandoned', 'cancelled') THEN
    RETURN NEW;
  END IF;
  IF TG_TABLE_NAME = 'ContractProxyExecution' THEN
    IF NEW."entryKind" <> 'payment' OR NEW."frozenSource"->'actualPayer'->>'kind' <> 'construction_enterprise' THEN
      RETURN NEW;
    END IF;
    party := public.enterprise_bank_party(NEW."frozenSource"->'actualPayer'->>'id');
    reference := public.enterprise_bank_reference(NEW."bankReference");
  ELSE
    IF NEW."entryKind" <> 'original' THEN
      RETURN NEW;
    END IF;
    party := public.enterprise_bank_party(NEW."affiliateBusinessPartyVersionId");
    reference := public.enterprise_bank_reference(NEW."externalPaymentReference");
  END IF;
  IF party IS NULL OR reference IS NULL OR reference = '' THEN
    RAISE EXCEPTION 'enterprise_bank_identity_required';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('enterprise-bank:' || party || ':' || reference, 0));
  IF EXISTS (
    SELECT 1 FROM public."ProjectAffiliatePaymentFact" p
    WHERE (TG_TABLE_NAME <> 'ProjectAffiliatePaymentFact' OR p."id" <> NEW."id")
      AND p."status" NOT IN ('returned', 'draft', 'abandoned', 'cancelled')
      AND p."entryKind" = 'original'
      AND public.enterprise_bank_party(p."affiliateBusinessPartyVersionId") = party
      AND public.enterprise_bank_reference(p."externalPaymentReference") = reference
  ) OR EXISTS (
    SELECT 1 FROM public."ContractProxyExecution" p
    WHERE (TG_TABLE_NAME <> 'ContractProxyExecution' OR p."id" <> NEW."id")
      AND p."status" NOT IN ('returned', 'draft', 'abandoned', 'cancelled')
      AND p."entryKind" = 'payment'
      AND p."frozenSource"->'actualPayer'->>'kind' = 'construction_enterprise'
      AND public.enterprise_bank_party(p."frozenSource"->'actualPayer'->>'id') = party
      AND public.enterprise_bank_reference(p."bankReference") = reference
  ) THEN
    RAISE EXCEPTION '施工企业该银行流水已登记，不得跨入口重复付款';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.guard_enterprise_bank_event() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.guard_contract_proxy_execution()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD."status" IN ('confirmed', 'returned', 'abandoned', 'cancelled') THEN
    RAISE EXCEPTION 'confirmed_proxy_execution_immutable';
  END IF;

  IF OLD."status" = 'draft' THEN
    IF NEW."status" NOT IN ('draft', 'pending_confirm', 'abandoned', 'cancelled') THEN
      RAISE EXCEPTION 'confirmed_proxy_execution_immutable';
    END IF;
    IF NEW."id" IS DISTINCT FROM OLD."id"
       OR NEW."recordedByUserId" IS DISTINCT FROM OLD."recordedByUserId"
       OR NEW."idempotencyKey" IS DISTINCT FROM OLD."idempotencyKey"
       OR NEW."confirmedByUserId" IS NOT NULL
       OR NEW."confirmedAt" IS NOT NULL
       OR NEW."confirmationSignatureVersionId" IS NOT NULL THEN
      RAISE EXCEPTION 'proxy_execution_source_immutable';
    END IF;
    IF NEW."status" IN ('abandoned', 'cancelled') THEN
      IF (to_jsonb(NEW) - ARRAY['status']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status']) THEN
        RAISE EXCEPTION 'proxy_execution_source_immutable';
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  -- OLD.status = 'pending_confirm'
  IF NEW."status" = 'draft' THEN
    IF (to_jsonb(NEW) - ARRAY['status']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status']) THEN
      RAISE EXCEPTION 'proxy_execution_source_immutable';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW."status" NOT IN ('confirmed', 'returned') THEN
    RAISE EXCEPTION 'confirmed_proxy_execution_immutable';
  END IF;

  IF (to_jsonb(NEW) - ARRAY['status','confirmedByUserId','confirmedAt','confirmationSignatureVersionId'])
     IS DISTINCT FROM
     (to_jsonb(OLD) - ARRAY['status','confirmedByUserId','confirmedAt','confirmationSignatureVersionId']) THEN
    RAISE EXCEPTION 'proxy_execution_source_immutable';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.guard_contract_proxy_execution() FROM PUBLIC;

-- F5-4: UpwardContractAmountRevision
ALTER TABLE public."UpwardContractAmountRevision"
  DROP CONSTRAINT IF EXISTS "UpwardContractAmountRevision_status_check",
  ADD CONSTRAINT "UpwardContractAmountRevision_status_check" CHECK (
    "status" IN ('draft', 'pending_confirm', 'confirmed', 'returned', 'abandoned', 'cancelled')
  );

CREATE OR REPLACE FUNCTION public.guard_upward_contract_amount_revision()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD."status" IN ('confirmed', 'returned', 'abandoned', 'cancelled') THEN
    RAISE EXCEPTION 'upward_amount_revision_immutable';
  END IF;

  IF OLD."status" = 'draft' THEN
    IF NEW."status" NOT IN ('draft', 'pending_confirm', 'abandoned', 'cancelled') THEN
      RAISE EXCEPTION 'upward_amount_revision_immutable';
    END IF;
    IF NEW."id" IS DISTINCT FROM OLD."id"
       OR NEW."recordedByUserId" IS DISTINCT FROM OLD."recordedByUserId"
       OR NEW."idempotencyKey" IS DISTINCT FROM OLD."idempotencyKey"
       OR NEW."confirmedByUserId" IS NOT NULL
       OR NEW."confirmedAt" IS NOT NULL
       OR NEW."confirmationSignatureVersionId" IS NOT NULL THEN
      RAISE EXCEPTION 'upward_amount_revision_source_immutable';
    END IF;
    IF NEW."status" IN ('abandoned', 'cancelled') THEN
      IF (to_jsonb(NEW) - ARRAY['status']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status']) THEN
        RAISE EXCEPTION 'upward_amount_revision_source_immutable';
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  -- OLD.status = 'pending_confirm'
  IF NEW."status" = 'draft' THEN
    IF (to_jsonb(NEW) - ARRAY['status']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status']) THEN
      RAISE EXCEPTION 'upward_amount_revision_source_immutable';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW."status" NOT IN ('confirmed', 'returned') THEN
    RAISE EXCEPTION 'upward_amount_revision_immutable';
  END IF;

  IF (to_jsonb(NEW) - ARRAY['status','confirmedByUserId','confirmedAt','confirmationSignatureVersionId'])
     IS DISTINCT FROM
     (to_jsonb(OLD) - ARRAY['status','confirmedByUserId','confirmedAt','confirmationSignatureVersionId']) THEN
    RAISE EXCEPTION 'upward_amount_revision_source_immutable';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.guard_upward_contract_amount_revision() FROM PUBLIC;

-- F5-5: UpwardReceiptMatch
ALTER TABLE public."UpwardReceiptMatch"
  DROP CONSTRAINT IF EXISTS "UpwardReceiptMatch_status_check",
  ADD CONSTRAINT "UpwardReceiptMatch_status_check" CHECK (
    "status" IN ('draft', 'pending_confirm', 'confirmed', 'returned', 'abandoned', 'cancelled')
  );

CREATE OR REPLACE FUNCTION public.guard_upward_receipt_match()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD."status" IN ('confirmed', 'returned', 'abandoned', 'cancelled') THEN
    RAISE EXCEPTION 'upward_receipt_match_immutable';
  END IF;

  IF OLD."status" = 'draft' THEN
    IF NEW."status" NOT IN ('draft', 'pending_confirm', 'abandoned', 'cancelled') THEN
      RAISE EXCEPTION 'upward_receipt_match_immutable';
    END IF;
    IF NEW."id" IS DISTINCT FROM OLD."id"
       OR NEW."recordedByUserId" IS DISTINCT FROM OLD."recordedByUserId"
       OR NEW."idempotencyKey" IS DISTINCT FROM OLD."idempotencyKey"
       OR NEW."confirmedByUserId" IS NOT NULL
       OR NEW."confirmedAt" IS NOT NULL
       OR NEW."confirmationSignatureVersionId" IS NOT NULL THEN
      RAISE EXCEPTION 'upward_receipt_match_source_immutable';
    END IF;
    IF NEW."status" IN ('abandoned', 'cancelled') THEN
      IF (to_jsonb(NEW) - ARRAY['status']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status']) THEN
        RAISE EXCEPTION 'upward_receipt_match_source_immutable';
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  -- OLD.status = 'pending_confirm'
  IF NEW."status" = 'draft' THEN
    IF (to_jsonb(NEW) - ARRAY['status']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status']) THEN
      RAISE EXCEPTION 'upward_receipt_match_source_immutable';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW."status" NOT IN ('confirmed', 'returned') THEN
    RAISE EXCEPTION 'upward_receipt_match_immutable';
  END IF;

  IF (to_jsonb(NEW) - ARRAY['status','confirmedByUserId','confirmedAt','confirmationSignatureVersionId'])
     IS DISTINCT FROM
     (to_jsonb(OLD) - ARRAY['status','confirmedByUserId','confirmedAt','confirmationSignatureVersionId']) THEN
    RAISE EXCEPTION 'upward_receipt_match_source_immutable';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.guard_upward_receipt_match() FROM PUBLIC;

-- =============================================================================
-- 6. Class F10: 5 Supplemental Independent Review Ledgers
-- =============================================================================

-- F10-1: RegisteredFundTransfer (+ Action & Line)
ALTER TABLE public."RegisteredFundTransfer"
  DROP CONSTRAINT IF EXISTS "RegisteredFundTransfer_status_check",
  ADD CONSTRAINT "RegisteredFundTransfer_status_check" CHECK (
    "status" IN ('draft', 'pending_receipt', 'rejected_held', 'received', 'returned', 'abandoned', 'cancelled')
  );

ALTER TABLE public."RegisteredFundTransferAction"
  DROP CONSTRAINT IF EXISTS "RegisteredFundTransferAction_status_check",
  DROP CONSTRAINT IF EXISTS "RegisteredFundTransferAction_action_check",
  ADD CONSTRAINT "RegisteredFundTransferAction_status_check" CHECK (
    "status" IN ('draft', 'pending_receipt', 'rejected_held', 'received', 'returned', 'abandoned', 'cancelled')
  ),
  ADD CONSTRAINT "RegisteredFundTransferAction_action_check" CHECK (
    "action" IN ('register', 'confirm', 'reject', 'resubmit', 'return', 'withdraw', 'edit_draft', 'abandon', 'cancel')
  );

CREATE OR REPLACE FUNCTION public."jg_registered_fund_transfer_mutation"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  expected TEXT;
BEGIN
  IF TG_TABLE_NAME = 'RegisteredFundTransferLine' THEN
    IF EXISTS (
      SELECT 1 FROM public."RegisteredFundTransfer" t
      WHERE t."id" = OLD."transferId" AND t."status" = 'draft'
    ) THEN
      IF TG_OP = 'DELETE' THEN
        RETURN OLD;
      END IF;
      IF NEW."transferId" IS DISTINCT FROM OLD."transferId" THEN
        RAISE EXCEPTION 'fund transfer evidence is immutable';
      END IF;
      RETURN NEW;
    END IF;
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'fund transfer history is append-only';
    END IF;
    RAISE EXCEPTION 'fund transfer evidence is immutable';
  END IF;

  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'fund transfer history is append-only';
  END IF;
  IF TG_TABLE_NAME <> 'RegisteredFundTransfer' THEN
    IF TG_OP = 'UPDATE' THEN
      RAISE EXCEPTION 'fund transfer evidence is immutable';
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW."status" NOT IN ('draft', 'pending_receipt') OR NEW."revision" <> 1 THEN
      RAISE EXCEPTION 'fund transfer must start held';
    END IF;
  ELSE
    IF OLD."status" IN ('received', 'returned', 'abandoned', 'cancelled') THEN
      RAISE EXCEPTION 'invalid fund transfer transition';
    END IF;

    IF OLD."status" = 'draft' THEN
      IF NEW."status" NOT IN ('draft', 'pending_receipt', 'abandoned', 'cancelled') THEN
        RAISE EXCEPTION 'invalid fund transfer transition';
      END IF;
      IF NEW."id" IS DISTINCT FROM OLD."id"
         OR NEW."createdByUserId" IS DISTINCT FROM OLD."createdByUserId"
         OR NEW."revision" <> OLD."revision" + 1 THEN
        RAISE EXCEPTION 'fund transfer facts are immutable';
      END IF;
      IF NEW."status" IN ('abandoned', 'cancelled') THEN
        IF (to_jsonb(NEW) - ARRAY['status', 'revision']) <> (to_jsonb(OLD) - ARRAY['status', 'revision']) THEN
          RAISE EXCEPTION 'fund transfer facts are immutable';
        END IF;
      END IF;
    ELSE
      IF (to_jsonb(NEW) - ARRAY['status', 'revision']) <> (to_jsonb(OLD) - ARRAY['status', 'revision'])
         OR NEW."revision" <> OLD."revision" + 1 THEN
        RAISE EXCEPTION 'fund transfer facts are immutable';
      END IF;
      expected := CASE
        WHEN OLD."status" = 'pending_receipt' AND NEW."status" IN ('received', 'rejected_held', 'draft') THEN NEW."status"
        WHEN OLD."status" = 'rejected_held' AND NEW."status" IN ('pending_receipt', 'returned') THEN NEW."status"
      END;
      IF expected IS NULL THEN
        RAISE EXCEPTION 'invalid fund transfer transition';
      END IF;
    END IF;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger
    WHERE tgrelid = to_regclass('public."RegisteredFundPaymentAllocation"')
      AND tgname = 'RegisteredFundPaymentAllocation_transfer_capacity'
      AND tgtype = 5 AND tgenabled IN ('O', 'A')
      AND tgfoid = 'public.jg_registered_fund_transfer_account_trigger()'::regprocedure
      AND tgdeferrable AND tginitdeferred
  ) THEN
    RAISE EXCEPTION 'registered payment transfer capacity fence is not installed';
  END IF;
  PERFORM 1 FROM public."RegisteredFundAccount" WHERE "id" IN (NEW."sourceAccountId", NEW."destinationAccountId") ORDER BY "id" FOR UPDATE;
  IF (SELECT count(*) FROM public."RegisteredFundAccount" a
      WHERE a."id" IN (NEW."sourceAccountId", NEW."destinationAccountId")
        AND a.xmin::text = (txid_current() % 4294967296)::text) <> 2 THEN
    RAISE EXCEPTION 'fund transfer requires both registered account write revisions';
  END IF;
  IF (SELECT count(*) FROM public."RegisteredFundAccount"
      WHERE "id" IN (NEW."sourceAccountId", NEW."destinationAccountId")
        AND "kind" = 'public_cash') <> 1 THEN
    RAISE EXCEPTION 'fund transfer requires public cash and one company account';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public."jg_registered_fund_transfer_mutation"() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public."jg_registered_fund_transfer_line_insert"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public."RegisteredFundTransfer" t
    JOIN public."FundAccountBalanceRegistration" r ON r."accountId" = t."sourceAccountId" AND r."status" = 'confirmed'
    JOIN public."FundAccountSourceBatch" s ON s."registrationId" = r."id" AND s."id" = NEW."sourceBatchId"
    WHERE t."id" = NEW."transferId"
      AND (
        (t."status" = 'pending_receipt' AND t."revision" = 1 AND t.xmin::text = (txid_current() % 4294967296)::text)
        OR t."status" = 'draft'
      )
      AND NOT EXISTS (
        SELECT 1 FROM public."FundAccountBalanceRegistration" later
        WHERE later."accountId" = r."accountId" AND later."status" = 'confirmed' AND later."version" > r."version"
      )
  ) THEN
    RAISE EXCEPTION 'fund transfer line requires its own current source';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public."jg_registered_fund_transfer_line_insert"() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public."jg_registered_fund_transfer_consistency"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  transfer_id TEXT;
  t public."RegisteredFundTransfer";
  command_receipt public."RegisteredFundTransferAction";
  receipt public."FundAccountBalanceRegistration";
  previous public."FundAccountBalanceRegistration";
  outgoing public."FundAccountBalanceRegistration";
  incoming public."FundAccountBalanceRegistration";
  action_valid BOOLEAN;
BEGIN
  IF TG_TABLE_NAME = 'RegisteredFundTransfer' THEN
    transfer_id := NEW."id";
  ELSE
    transfer_id := NEW."transferId";
  END IF;
  IF transfer_id IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT * INTO STRICT t FROM public."RegisteredFundTransfer" WHERE "id" = transfer_id;
  SELECT * INTO STRICT command_receipt FROM public."RegisteredFundTransferAction"
   WHERE "transferId" = transfer_id AND "revision" = t."revision";

  action_valid := CASE t."status"
    WHEN 'pending_receipt' THEN command_receipt."action" = (CASE WHEN t."revision" = 1 THEN 'register' ELSE 'resubmit' END)
    WHEN 'rejected_held' THEN command_receipt."action" = 'reject'
    WHEN 'received' THEN command_receipt."action" = 'confirm'
    WHEN 'returned' THEN command_receipt."action" = 'return'
    WHEN 'draft' THEN command_receipt."action" IN ('register', 'withdraw', 'edit_draft')
    WHEN 'abandoned' THEN command_receipt."action" = 'abandon'
    WHEN 'cancelled' THEN command_receipt."action" = 'cancel'
    ELSE false
  END;

  IF command_receipt."status" <> t."status"
     OR NOT coalesce(action_valid, false)
     OR (command_receipt."action" IN ('register', 'withdraw', 'edit_draft', 'abandon', 'cancel') AND command_receipt."actorUserId" <> t."createdByUserId")
     OR (SELECT count(*) FROM public."RegisteredFundTransferAction" WHERE "transferId" = transfer_id) <> t."revision"
     OR (SELECT coalesce(sum("amountYuan"), 0) FROM public."RegisteredFundTransferLine" WHERE "transferId" = transfer_id) <> t."amountYuan" THEN
    RAISE EXCEPTION 'fund transfer and its lines or action evidence do not agree';
  END IF;

  IF command_receipt."action" IN ('resubmit', 'return') AND command_receipt."actorUserId" <> t."createdByUserId" THEN
    IF NOT public."jg_public_cash_held_transfer_successor"(t."sourceAccountId", t."createdByUserId", command_receipt."actorUserId") THEN
      RAISE EXCEPTION 'fund transfer and its lines or action evidence do not agree';
    END IF;
  END IF;

  IF t."status" <> 'received' THEN
    IF EXISTS (SELECT 1 FROM public."FundAccountBalanceRegistration" WHERE "transferId" = transfer_id) THEN
      RAISE EXCEPTION 'fund transfer cannot post before actual receipt';
    END IF;
    PERFORM public."jg_registered_fund_transfer_capacity"(t."sourceAccountId");
    RETURN NULL;
  END IF;

  SELECT * INTO STRICT outgoing FROM public."FundAccountBalanceRegistration" WHERE "transferId" = transfer_id AND "accountId" = t."sourceAccountId";
  SELECT * INTO STRICT incoming FROM public."FundAccountBalanceRegistration" WHERE "transferId" = transfer_id AND "accountId" = t."destinationAccountId";
  IF (SELECT count(*) FROM public."FundAccountBalanceRegistration" WHERE "transferId" = transfer_id) <> 2 THEN
    RAISE EXCEPTION 'fund transfer has one debit and one credit';
  END IF;
  FOR receipt IN SELECT * FROM public."FundAccountBalanceRegistration" WHERE "transferId" = transfer_id LOOP
    SELECT * INTO STRICT previous FROM public."FundAccountBalanceRegistration" WHERE "id" = receipt."previousRegistrationId";
    IF previous."status" <> 'confirmed' OR previous."balanceYuan" IS NULL OR previous."version" >= receipt."version" OR EXISTS (
      SELECT 1 FROM public."FundAccountBalanceRegistration" other
      WHERE other."accountId" = receipt."accountId" AND other."status" = 'confirmed'
        AND other."version" > previous."version" AND other."version" < receipt."version"
    ) OR previous."coveredExecutionIds" <> receipt."coveredExecutionIds" OR previous."asOfDate" <> receipt."asOfDate"
      OR receipt."createdByUserId" <> command_receipt."actorUserId"
      OR receipt."confirmedByUserId" <> command_receipt."actorUserId"
      OR receipt."balanceYuan" <> previous."balanceYuan" + (CASE WHEN receipt."accountId" = t."sourceAccountId" THEN -t."amountYuan" ELSE t."amountYuan" END) THEN
      RAISE EXCEPTION 'fund transfer receipt changes only its own conserved balance';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public."FundAccountSourceBatch" prior_source
      LEFT JOIN public."FundAccountSourceBatch" next
        ON next."registrationId" = receipt."id" AND next."previousSourceBatchId" = prior_source."id"
      WHERE prior_source."registrationId" = previous."id"
      GROUP BY prior_source."id" HAVING count(next."id") <> 1
    ) OR EXISTS (
      SELECT 1 FROM public."FundAccountSourceBatch" next
      JOIN public."FundAccountSourceBatch" prior_source ON prior_source."id" = next."previousSourceBatchId"
      WHERE next."registrationId" = receipt."id" AND (
        (next."sourceStatus", next."sourceName", next."projectStatus", next."projectId") IS DISTINCT FROM
        (prior_source."sourceStatus", prior_source."sourceName", prior_source."projectStatus", prior_source."projectId")
        OR (receipt."accountId" = t."destinationAccountId" AND next."amountYuan" <> prior_source."amountYuan")
      )
    ) THEN
      RAISE EXCEPTION 'fund transfer changes existing source identity';
    END IF;
  END LOOP;
  IF EXISTS (
    WITH RECURSIVE ancestry(current_id, node_id, path) AS (
      SELECT s."id", s."id", ARRAY[s."id"] FROM public."FundAccountSourceBatch" s WHERE s."registrationId" = outgoing."previousRegistrationId"
      UNION ALL SELECT a.current_id, s."previousSourceBatchId", a.path || s."previousSourceBatchId"
      FROM ancestry a JOIN public."FundAccountSourceBatch" s ON s."id" = a.node_id
      WHERE s."previousSourceBatchId" IS NOT NULL AND NOT s."previousSourceBatchId" = ANY(a.path)
    ), debits AS (
      SELECT l."id", l."sourceBatchId", l."amountYuan", min(a.current_id) AS current_id, count(a.current_id) AS candidates
      FROM public."RegisteredFundTransferLine" l LEFT JOIN ancestry a ON a.node_id = l."sourceBatchId"
      WHERE l."transferId" = transfer_id GROUP BY l."id", l."sourceBatchId", l."amountYuan"
    )
    SELECT 1 FROM debits d
      JOIN public."FundAccountSourceBatch" origin ON origin."id" = d."sourceBatchId"
      LEFT JOIN public."FundAccountSourceBatch" active ON active."id" = d.current_id
      WHERE d.candidates <> 1 OR
        (active."sourceStatus", active."sourceName", active."projectStatus", active."projectId") IS DISTINCT FROM
        (origin."sourceStatus", origin."sourceName", origin."projectStatus", origin."projectId")
    UNION ALL SELECT 1 FROM public."FundAccountSourceBatch" next
      LEFT JOIN public."FundAccountSourceBatch" prior_source ON prior_source."id" = next."previousSourceBatchId"
      WHERE next."registrationId" = outgoing."id" AND (
        prior_source."id" IS NULL OR next."receivedTransferLineId" IS NOT NULL OR
        next."amountYuan" <> prior_source."amountYuan" - coalesce((SELECT sum(d."amountYuan") FROM debits d WHERE d.current_id = prior_source."id"), 0)
      )
  ) OR EXISTS (
    SELECT 1 FROM public."RegisteredFundTransferLine" l
    JOIN public."FundAccountSourceBatch" origin ON origin."id" = l."sourceBatchId"
    LEFT JOIN public."FundAccountSourceBatch" credited ON credited."receivedTransferLineId" = l."id"
    WHERE l."transferId" = transfer_id AND (
      credited."registrationId" IS DISTINCT FROM incoming."id" OR credited."previousSourceBatchId" IS NOT NULL OR
      credited."amountYuan" IS DISTINCT FROM l."amountYuan" OR
      (credited."sourceStatus", credited."sourceName", credited."projectStatus", credited."projectId") IS DISTINCT FROM
      (origin."sourceStatus", origin."sourceName", origin."projectStatus", origin."projectId")
    )
  ) OR EXISTS (
    SELECT 1 FROM public."FundAccountSourceBatch" s
    LEFT JOIN public."RegisteredFundTransferLine" l ON l."id" = s."receivedTransferLineId"
    WHERE s."registrationId" = incoming."id" AND s."previousSourceBatchId" IS NULL AND l."transferId" IS DISTINCT FROM transfer_id
  ) THEN
    RAISE EXCEPTION 'fund transfer source debit and credit do not match its original lines';
  END IF;
  PERFORM public."jg_registered_fund_transfer_capacity"(t."sourceAccountId");
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public."jg_registered_fund_transfer_consistency"() FROM PUBLIC;

-- F10-2: PaymentExecutionCorrection
ALTER TABLE public."PaymentExecutionCorrection"
  DROP CONSTRAINT IF EXISTS "PaymentExecutionCorrection_status_check",
  DROP CONSTRAINT IF EXISTS "PaymentExecutionCorrection_confirm_state_check",
  ADD CONSTRAINT "PaymentExecutionCorrection_status_check" CHECK (
    "status" IN ('draft', 'pending_confirm', 'confirmed', 'rejected', 'abandoned', 'cancelled')
  ),
  ADD CONSTRAINT "PaymentExecutionCorrection_confirm_state_check" CHECK (
    (
      "status" IN ('draft', 'pending_confirm', 'abandoned', 'cancelled')
      AND "confirmedByUserId" IS NULL
      AND "confirmedAt" IS NULL
      AND "confirmationKey" IS NULL
      AND "rejectedByUserId" IS NULL
      AND "rejectedAt" IS NULL
      AND "rejectionReason" IS NULL
      AND "rejectionKey" IS NULL
    ) OR (
      "status" = 'confirmed'
      AND "confirmedByUserId" IS NOT NULL
      AND "confirmedAt" IS NOT NULL
      AND "confirmationKey" IS NOT NULL
      AND "rejectedByUserId" IS NULL
      AND "rejectedAt" IS NULL
      AND "rejectionReason" IS NULL
      AND "rejectionKey" IS NULL
    ) OR (
      "status" = 'rejected'
      AND "confirmedByUserId" IS NULL
      AND "confirmedAt" IS NULL
      AND "confirmationKey" IS NULL
      AND "fundRegistrationId" IS NULL
      AND "selfReviewReason" IS NULL
      AND "rejectedByUserId" IS NOT NULL AND length(btrim("rejectedByUserId")) > 0
      AND "rejectedAt" IS NOT NULL
      AND "rejectionReason" IS NOT NULL AND length(btrim("rejectionReason")) > 0
      AND "rejectionKey" IS NOT NULL AND length(btrim("rejectionKey")) > 0
    )
  );

CREATE OR REPLACE FUNCTION public."jg_payment_execution_correction_guard"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'payment_execution_correction_is_append_only' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF OLD."status" IN ('confirmed', 'rejected', 'abandoned', 'cancelled') THEN
      RAISE EXCEPTION 'payment_execution_correction_invalid_transition' USING ERRCODE = '23514';
    END IF;
    IF OLD."status" = 'pending_confirm' THEN
      IF NEW."status" = 'confirmed' THEN
        IF (to_jsonb(NEW) - ARRAY['status','confirmedByUserId','confirmedAt','confirmationKey','reviewNote','selfReviewReason','fundRegistrationId','updatedAt'])
           IS DISTINCT FROM
           (to_jsonb(OLD) - ARRAY['status','confirmedByUserId','confirmedAt','confirmationKey','reviewNote','selfReviewReason','fundRegistrationId','updatedAt']) THEN
          RAISE EXCEPTION 'payment_execution_correction_snapshot_immutable' USING ERRCODE = '23514';
        END IF;
      ELSIF NEW."status" = 'rejected' THEN
        IF (to_jsonb(NEW) - ARRAY['status','rejectedByUserId','rejectedAt','rejectionReason','rejectionKey','reviewNote','updatedAt'])
           IS DISTINCT FROM
           (to_jsonb(OLD) - ARRAY['status','rejectedByUserId','rejectedAt','rejectionReason','rejectionKey','reviewNote','updatedAt']) THEN
          RAISE EXCEPTION 'payment_execution_correction_snapshot_immutable' USING ERRCODE = '23514';
        END IF;
      ELSIF NEW."status" = 'draft' THEN
        IF (to_jsonb(NEW) - ARRAY['status', 'updatedAt'])
           IS DISTINCT FROM
           (to_jsonb(OLD) - ARRAY['status', 'updatedAt']) THEN
          RAISE EXCEPTION 'payment_execution_correction_snapshot_immutable' USING ERRCODE = '23514';
        END IF;
      ELSE
        RAISE EXCEPTION 'payment_execution_correction_invalid_transition' USING ERRCODE = '23514';
      END IF;
    ELSIF OLD."status" = 'draft' THEN
      IF NEW."status" NOT IN ('draft', 'pending_confirm', 'abandoned', 'cancelled') THEN
        RAISE EXCEPTION 'payment_execution_correction_invalid_transition' USING ERRCODE = '23514';
      END IF;
      IF NEW."id" IS DISTINCT FROM OLD."id"
         OR NEW."idempotencyKey" IS DISTINCT FROM OLD."idempotencyKey"
         OR NEW."paymentExecutionId" IS DISTINCT FROM OLD."paymentExecutionId"
         OR NEW."paymentRequestId" IS DISTINCT FROM OLD."paymentRequestId"
         OR NEW."projectId" IS DISTINCT FROM OLD."projectId"
         OR NEW."requestedByUserId" IS DISTINCT FROM OLD."requestedByUserId"
         OR NEW."confirmedByUserId" IS NOT NULL
         OR NEW."confirmedAt" IS NOT NULL
         OR NEW."confirmationKey" IS NOT NULL
         OR NEW."rejectedByUserId" IS NOT NULL
         OR NEW."rejectedAt" IS NOT NULL
         OR NEW."rejectionReason" IS NOT NULL
         OR NEW."rejectionKey" IS NOT NULL
         OR NEW."fundRegistrationId" IS NOT NULL THEN
        RAISE EXCEPTION 'payment_execution_correction_snapshot_immutable' USING ERRCODE = '23514';
      END IF;
      IF NEW."status" IN ('abandoned', 'cancelled') THEN
        IF (to_jsonb(NEW) - ARRAY['status', 'reviewNote', 'updatedAt'])
           IS DISTINCT FROM
           (to_jsonb(OLD) - ARRAY['status', 'reviewNote', 'updatedAt']) THEN
          RAISE EXCEPTION 'payment_execution_correction_snapshot_immutable' USING ERRCODE = '23514';
        END IF;
      END IF;
    ELSE
      RAISE EXCEPTION 'payment_execution_correction_invalid_transition' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public."jg_payment_execution_correction_guard"() FROM PUBLIC;

-- F10-3: OperatingCostAttributionConfirmation
ALTER TABLE public."OperatingCostAttributionConfirmation"
  DROP CONSTRAINT IF EXISTS "OperatingCostAttributionConfirmation_status_check",
  DROP CONSTRAINT IF EXISTS "OperatingCostAttributionConfirmation_review_check",
  DROP CONSTRAINT IF EXISTS "OperatingCostAttributionConfirmation_active_key_check",
  ADD CONSTRAINT "OperatingCostAttributionConfirmation_status_check" CHECK (
    "status" IN ('draft', 'pending_review', 'confirmed', 'returned', 'abandoned', 'cancelled')
  ),
  ADD CONSTRAINT "OperatingCostAttributionConfirmation_review_check" CHECK (
    (
      "status" IN ('draft', 'pending_review', 'abandoned', 'cancelled')
      AND "reviewedByUserId" IS NULL
      AND "reviewedAt" IS NULL
    ) OR (
      "status" = 'confirmed'
      AND "reviewedByUserId" IS NOT NULL
      AND "reviewedAt" IS NOT NULL
    ) OR (
      "status" = 'returned'
      AND "reviewedByUserId" IS NOT NULL
      AND "reviewedAt" IS NOT NULL
      AND "reviewReason" IS NOT NULL AND btrim("reviewReason") <> ''
    )
  ),
  ADD CONSTRAINT "OperatingCostAttributionConfirmation_active_key_check" CHECK (
    (
      "expenseCashCostLinkId" IS NULL
      AND "attributedAmountCents" IS NULL
      AND (
        ("status" IN ('pending_review', 'confirmed') AND "activeKey" = 'active')
        OR ("status" IN ('draft', 'returned', 'abandoned', 'cancelled') AND "activeKey" IS NULL)
      )
    ) OR (
      "expenseCashCostLinkId" IS NOT NULL
      AND "attributedAmountCents" IS NOT NULL
      AND "attributedAmountCents" > 0
      AND (
        ("status" IN ('pending_review', 'confirmed') AND NOT ("activeKey" IS DISTINCT FROM ('cash:' || "expenseCashCostLinkId")))
        OR ("status" IN ('draft', 'returned', 'abandoned', 'cancelled') AND "activeKey" IS NULL)
      )
    )
  );

CREATE OR REPLACE FUNCTION public."jg_expense_cash_cost_attribution_check"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  expense_execution_id TEXT;
  payment_id TEXT;
  link_amount BIGINT;
  payment_amount BIGINT;
  refunded_amount BIGINT;
  available_amount BIGINT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."expenseCashCostLinkId" IS NOT NULL THEN
      RAISE EXCEPTION 'linked cash cost attribution history cannot be deleted' USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD."expenseCashCostLinkId" IS NOT NULL OR NEW."expenseCashCostLinkId" IS NOT NULL THEN
      IF OLD."status" IN ('confirmed', 'returned', 'abandoned', 'cancelled') THEN
        RAISE EXCEPTION 'linked cash cost attribution is frozen' USING ERRCODE = '23514';
      ELSIF OLD."status" = 'pending_review' AND NEW."status" = 'draft' THEN
        IF OLD."expenseCashCostLinkId" IS DISTINCT FROM NEW."expenseCashCostLinkId"
           OR OLD."attributedAmountCents" IS DISTINCT FROM NEW."attributedAmountCents"
           OR OLD."operatingFactId" IS DISTINCT FROM NEW."operatingFactId"
           OR OLD."projectId" IS DISTINCT FROM NEW."projectId"
           OR OLD."companyEntityId" IS DISTINCT FROM NEW."companyEntityId"
           OR OLD."companyEntityVersionId" IS DISTINCT FROM NEW."companyEntityVersionId"
           OR OLD."companyNameSnapshot" IS DISTINCT FROM NEW."companyNameSnapshot"
           OR OLD."companyCreditCodeSnapshot" IS DISTINCT FROM NEW."companyCreditCodeSnapshot"
           OR OLD."requestedByUserId" IS DISTINCT FROM NEW."requestedByUserId"
           OR OLD."requestedAt" IS DISTINCT FROM NEW."requestedAt"
           OR OLD."reason" IS DISTINCT FROM NEW."reason"
           OR OLD."idempotencyKey" IS DISTINCT FROM NEW."idempotencyKey"
           OR NEW."revision" < OLD."revision" THEN
          RAISE EXCEPTION 'linked cash cost attribution is frozen' USING ERRCODE = '23514';
        END IF;
      ELSIF OLD."status" = 'draft' AND NEW."status" IN ('draft', 'pending_review', 'abandoned', 'cancelled') THEN
        IF OLD."id" IS DISTINCT FROM NEW."id"
           OR OLD."expenseCashCostLinkId" IS DISTINCT FROM NEW."expenseCashCostLinkId"
           OR OLD."operatingFactId" IS DISTINCT FROM NEW."operatingFactId"
           OR OLD."operatingFactProjectId" IS DISTINCT FROM NEW."operatingFactProjectId"
           OR OLD."projectId" IS DISTINCT FROM NEW."projectId"
           OR OLD."requestedByUserId" IS DISTINCT FROM NEW."requestedByUserId"
           OR OLD."idempotencyKey" IS DISTINCT FROM NEW."idempotencyKey"
           OR NEW."revision" < OLD."revision"
           OR (NEW."status" = 'pending_review' AND NEW."revision" <> OLD."revision" + 1) THEN
          RAISE EXCEPTION 'linked cash cost attribution is frozen' USING ERRCODE = '23514';
        END IF;
      ELSIF (
        OLD."expenseCashCostLinkId" IS DISTINCT FROM NEW."expenseCashCostLinkId"
        OR OLD."attributedAmountCents" IS DISTINCT FROM NEW."attributedAmountCents"
        OR OLD."operatingFactId" IS DISTINCT FROM NEW."operatingFactId"
        OR OLD."projectId" IS DISTINCT FROM NEW."projectId"
        OR OLD."companyEntityId" IS DISTINCT FROM NEW."companyEntityId"
        OR OLD."companyEntityVersionId" IS DISTINCT FROM NEW."companyEntityVersionId"
        OR OLD."companyNameSnapshot" IS DISTINCT FROM NEW."companyNameSnapshot"
        OR OLD."companyCreditCodeSnapshot" IS DISTINCT FROM NEW."companyCreditCodeSnapshot"
        OR OLD."requestedByUserId" IS DISTINCT FROM NEW."requestedByUserId"
        OR OLD."requestedAt" IS DISTINCT FROM NEW."requestedAt"
        OR OLD."reason" IS DISTINCT FROM NEW."reason"
        OR OLD."idempotencyKey" IS DISTINCT FROM NEW."idempotencyKey"
        OR NEW."revision" <> OLD."revision" + 1
        OR OLD."status" <> 'pending_review'
        OR NEW."status" NOT IN ('confirmed', 'returned')
      ) THEN
        RAISE EXCEPTION 'linked cash cost attribution is frozen' USING ERRCODE = '23514';
      END IF;
    END IF;
  END IF;

  IF NEW."expenseCashCostLinkId" IS NULL OR NEW."status" IN ('returned', 'draft', 'abandoned', 'cancelled') THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' AND NEW."status" <> 'pending_review' THEN
    RAISE EXCEPTION 'linked cash cost attribution needs a request and review' USING ERRCODE = '23514';
  END IF;

  SELECT execution.id, payment.id, link."amountCents", payment."amountCents"
    INTO expense_execution_id, payment_id, link_amount, payment_amount
  FROM public."ExpensePublicCashCostLink" link
  JOIN public."OperatingImpactEntry" cost ON cost.id = link."costImpactId"
  JOIN public."OperatingFact" fact ON fact.id = cost."factId"
  JOIN public."RegisteredOperationalPayment" payment ON payment.id = link."operationalPaymentId"
  JOIN public."ExpenseClaimPaymentExecution" execution ON execution.id = payment."expenseExecutionId"
  JOIN public."ExpenseClaim" claim ON claim.id = execution."expenseClaimId"
  WHERE link.id = NEW."expenseCashCostLinkId" AND fact.id = NEW."operatingFactId"
    AND fact."projectId" = NEW."projectId" AND cost."projectId" = NEW."projectId"
    AND claim."projectId" = NEW."projectId" AND payment."projectId" = NEW."projectId"
    AND payment."actualPayerCompanyId" IS NULL
    AND fact."sourceType" = 'expense_claim_approval' AND fact."sourceBusinessId" = claim.id
    AND fact.status = 'confirmed' AND fact."entryKind" = 'original' AND fact."evidenceLevel" = 'A'
    AND NOT fact."isBeforeOperatingLedgerEffectiveDate"
    AND fact."costBearingCompanySubjectKind" IS NULL AND fact."costBearingCompanySubjectId" IS NULL
    AND cost."impactKind" = 'confirmed_cost' AND cost.direction = 'increase' AND (
      cost."numericProtocolVersion" = 1
      OR (cost."numericProtocolVersion" = 2 AND fact."numericProtocolVersion" = 2
        AND claim."claimType" = 'reimbursement' AND cost."amountYuan" > 0
        AND link."amountCents" <= floor(cost."amountYuan" * 100))
    )
    AND cost."subjectKind" IS NULL AND cost."subjectId" IS NULL
    AND NOT EXISTS (
      SELECT 1 FROM public."OperatingFact" adjustment
      WHERE adjustment."adjustsFactId" = fact.id AND adjustment.status = 'confirmed'
    )
  FOR UPDATE OF claim;

  IF expense_execution_id IS NULL THEN
    RAISE EXCEPTION 'linked cash cost attribution needs its original unassigned confirmed cost' USING ERRCODE = '23514';
  END IF;

  SELECT coalesce(sum(refund."amountCents"), 0) INTO refunded_amount
    FROM public."PaymentExecutionRefund" refund
    WHERE refund."expenseClaimPaymentExecutionId" = expense_execution_id;

  available_amount := CASE
    WHEN refunded_amount = 0 THEN link_amount
    WHEN link_amount = payment_amount AND 1 = (
      SELECT count(*) FROM public."ExpensePublicCashCostLink" link WHERE link."operationalPaymentId" = payment_id
    ) THEN greatest(link_amount - refunded_amount, 0)
    ELSE 0 END;

  IF available_amount <= 0 OR NEW."attributedAmountCents" IS DISTINCT FROM available_amount THEN
    RAISE EXCEPTION 'linked cash cost attribution exceeds current proven net payment' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public."jg_expense_cash_cost_attribution_check"() FROM PUBLIC;

-- F10-4: ProjectNecessaryExpenseReserveEntry & ProjectNecessaryExpenseReserveCommandReceipt
ALTER TABLE public."ProjectNecessaryExpenseReserveCommandReceipt"
  DROP CONSTRAINT IF EXISTS "ProjectNecessaryExpenseReserveCommandReceipt_shape_check",
  ADD CONSTRAINT "ProjectNecessaryExpenseReserveCommandReceipt_shape_check" CHECK (
    "action" IN ('create_draft', 'update_draft', 'submit', 'attest', 'confirm', 'return', 'withdraw', 'abandon', 'cancel')
    AND "idempotencyKey" ~* '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    AND "commandFingerprint" ~ '^[0-9a-f]{64}$'
    AND jsonb_typeof("resultSnapshot") = 'object'
  );

ALTER TABLE public."ProjectNecessaryExpenseReserveEntry"
  DROP CONSTRAINT IF EXISTS "ProjectNecessaryExpenseReserveEntry_shape_check",
  ADD CONSTRAINT "ProjectNecessaryExpenseReserveEntry_shape_check" CHECK (
    "sequenceNo" >= 1
    AND "draftRevision" >= 1
    AND "entryKind" IN ('establish', 'increase', 'release', 'technical_reversal')
    AND ("entryKind" IN ('release', 'technical_reversal')) = ("adjustsEntryId" IS NOT NULL)
    AND "amountCents" > 0
    AND "currencyCode" = 'CNY'
    AND length(btrim("reason")) > 0
    AND "evidenceLevel" IN ('A', 'B')
    AND "evidenceSha256" ~ '^[0-9a-f]{64}$'
    AND "idempotencyKey" ~* '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    AND "status" IN ('draft', 'submitted', 'attested', 'confirmed', 'returned', 'abandoned', 'cancelled')
    AND "fingerprint" ~ '^[0-9a-f]{64}$'
    AND (
      (
        "status" = 'draft'
        AND "submittedByUserId" IS NULL AND "submittedAt" IS NULL
        AND "attestedByUserId" IS NULL AND "attestedAt" IS NULL
        AND "confirmedByUserId" IS NULL AND "confirmedAt" IS NULL
        AND "returnedByUserId" IS NULL AND "returnedAt" IS NULL AND "returnReason" IS NULL
      ) OR (
        "status" IN ('abandoned', 'cancelled')
        AND "attestedByUserId" IS NULL AND "attestedAt" IS NULL
        AND "confirmedByUserId" IS NULL AND "confirmedAt" IS NULL
      ) OR (
        "status" = 'returned'
        AND "confirmedByUserId" IS NULL AND "confirmedAt" IS NULL
        AND "returnedByUserId" IS NOT NULL AND "returnedAt" IS NOT NULL AND length(btrim("returnReason")) > 0
      ) OR (
        "status" = 'submitted'
        AND "submittedByUserId" IS NOT NULL AND "submittedAt" IS NOT NULL
        AND "attestedByUserId" IS NULL AND "attestedAt" IS NULL
        AND "confirmedByUserId" IS NULL AND "confirmedAt" IS NULL
        AND "returnedByUserId" IS NULL AND "returnedAt" IS NULL AND "returnReason" IS NULL
        AND "payloadSnapshot" IS NOT NULL
      ) OR (
        "status" = 'attested'
        AND "submittedByUserId" IS NOT NULL AND "submittedAt" IS NOT NULL
        AND "attestedByUserId" IS NOT NULL AND "attestedAt" IS NOT NULL
        AND "confirmedByUserId" IS NULL AND "confirmedAt" IS NULL
        AND "returnedByUserId" IS NULL AND "returnedAt" IS NULL AND "returnReason" IS NULL
        AND "payloadSnapshot" IS NOT NULL
        AND "attestedByUserId" <> "preparedByUserId"
      ) OR (
        "status" = 'confirmed'
        AND "submittedByUserId" IS NOT NULL AND "submittedAt" IS NOT NULL
        AND "attestedByUserId" IS NOT NULL AND "attestedAt" IS NOT NULL
        AND "confirmedByUserId" IS NOT NULL AND "confirmedAt" IS NOT NULL
        AND "returnedByUserId" IS NULL AND "returnedAt" IS NULL AND "returnReason" IS NULL
        AND "payloadSnapshot" IS NOT NULL
        AND "attestedByUserId" <> "preparedByUserId"
      )
    )
  );

CREATE OR REPLACE FUNCTION public.pol279_entry_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  target_entry public."ProjectNecessaryExpenseReserveEntry"%ROWTYPE;
  consumed BIGINT;
  entry_count INTEGER;
  establishment_confirmed BOOLEAN;
  current_write_xid TEXT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_catalog.current_setting('app.jg_pristine_draft_delete', true) = '1'
       AND OLD."status" = 'draft'
       AND OLD."submittedAt" IS NULL
       AND OLD."attestedAt" IS NULL
       AND OLD."confirmedAt" IS NULL
       AND OLD."returnedAt" IS NULL THEN
      current_write_xid := pg_catalog.mod(pg_catalog.pg_current_xact_id()::text::numeric, 4294967296::numeric)::text;
      IF NOT EXISTS (
           SELECT 1 FROM public."ProjectNecessaryExpenseReserveEntry" adj WHERE adj."adjustsEntryId" = OLD."id"
         )
         AND NOT EXISTS (
           SELECT 1 FROM public."ProjectNecessaryExpenseReserveReplacement" rep WHERE rep."reserveEntryId" = OLD."id"
         )
         AND NOT EXISTS (
           SELECT 1
             FROM public."ProjectNecessaryExpenseReserveCommandReceipt" r
            WHERE r."entryId" = OLD."id"
              AND r."action" NOT IN ('create_draft', 'update_draft')
         )
         AND EXISTS (
           SELECT 1
             FROM public."AuditLog" al
            WHERE al."action" = 'necessary_expense_reserve.draft.delete'
              AND al."businessType" = 'necessary_expense_reserve_entry'
              AND al."businessId" = OLD."id"
              AND al."metadata"->>'reserveId' = OLD."reserveId"
              AND al."metadata"->>'previousStatus' = 'draft'
              AND al."xmin"::text = current_write_xid
         ) THEN
        RETURN OLD;
      END IF;
    END IF;
    RAISE EXCEPTION 'POL-279 reserve entries are append-only' USING ERRCODE = '55000';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD."status" IN ('confirmed', 'abandoned', 'cancelled') THEN
    RAISE EXCEPTION 'POL-279 confirmed reserve entries are immutable' USING ERRCODE = '55000';
  END IF;
  IF TG_OP = 'INSERT' AND NEW."status" <> 'draft' THEN
    RAISE EXCEPTION 'POL-279 reserve entries must start as draft' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'INSERT' THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('pol279:reserve:' || NEW."reserveId", 0));
    SELECT COUNT(*) INTO entry_count
      FROM public."ProjectNecessaryExpenseReserveEntry"
     WHERE "reserveId" = NEW."reserveId";
    IF entry_count = 0 AND NEW."entryKind" <> 'establish' THEN
      RAISE EXCEPTION 'POL-279 first reserve entry must establish the reserve' USING ERRCODE = '23514';
    END IF;
    IF entry_count > 0 AND NEW."entryKind" = 'establish' THEN
      RAISE EXCEPTION 'POL-279 reserve has already been established' USING ERRCODE = '23514';
    END IF;
    IF NEW."entryKind" = 'increase' THEN
      SELECT EXISTS (
        SELECT 1
          FROM public."ProjectNecessaryExpenseReserveEntry"
         WHERE "reserveId" = NEW."reserveId"
           AND "entryKind" = 'establish'
           AND "status" = 'confirmed'
      ) INTO establishment_confirmed;
      IF NOT establishment_confirmed THEN
        RAISE EXCEPTION 'POL-279 reserve establishment must be confirmed before an increase' USING ERRCODE = '23514';
      END IF;
    END IF;
  END IF;
  IF TG_OP = 'UPDATE' AND NOT (
    (OLD."status" = 'draft' AND NEW."status" IN ('draft', 'submitted', 'abandoned', 'cancelled'))
    OR (OLD."status" = 'submitted' AND NEW."status" IN ('draft', 'attested', 'returned'))
    OR (OLD."status" = 'attested' AND NEW."status" IN ('confirmed', 'returned'))
    OR (OLD."status" = 'returned' AND NEW."status" IN ('draft', 'submitted', 'abandoned', 'cancelled'))
  ) THEN
    RAISE EXCEPTION 'POL-279 reserve entry status transition is invalid' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'UPDATE' AND (
    NEW."id" <> OLD."id" OR NEW."reserveId" <> OLD."reserveId"
    OR NEW."sequenceNo" <> OLD."sequenceNo" OR NEW."entryKind" <> OLD."entryKind"
    OR NEW."adjustsEntryId" IS DISTINCT FROM OLD."adjustsEntryId"
    OR NEW."preparedByUserId" <> OLD."preparedByUserId"
    OR NEW."idempotencyKey" <> OLD."idempotencyKey"
  ) THEN
    RAISE EXCEPTION 'POL-279 reserve entry identity is immutable' USING ERRCODE = '55000';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD."status" IN ('submitted', 'attested') AND ROW(
    NEW."draftRevision", NEW."amountCents", NEW."currencyCode", NEW."occurredAt",
    NEW."reason", NEW."evidenceLevel", NEW."evidenceFileId", NEW."evidenceSha256",
    NEW."payloadSnapshot", NEW."fingerprint"
  ) IS DISTINCT FROM ROW(
    OLD."draftRevision", OLD."amountCents", OLD."currencyCode", OLD."occurredAt",
    OLD."reason", OLD."evidenceLevel", OLD."evidenceFileId", OLD."evidenceSha256",
    OLD."payloadSnapshot", OLD."fingerprint"
  ) THEN
    RAISE EXCEPTION 'POL-279 submitted reserve payload is frozen' USING ERRCODE = '55000';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW."entryKind" = 'increase' AND NEW."status" = 'confirmed' THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('pol279:reserve:' || NEW."reserveId", 0));
    SELECT EXISTS (
      SELECT 1
        FROM public."ProjectNecessaryExpenseReserveEntry"
       WHERE "reserveId" = NEW."reserveId"
         AND "entryKind" = 'establish'
         AND "status" = 'confirmed'
    ) INTO establishment_confirmed;
    IF NOT establishment_confirmed THEN
      RAISE EXCEPTION 'POL-279 reserve establishment must be confirmed before an increase' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW."status" = 'confirmed' AND NEW."adjustsEntryId" IS NOT NULL THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('pol279:entry:' || NEW."adjustsEntryId", 0));
    SELECT * INTO target_entry
      FROM public."ProjectNecessaryExpenseReserveEntry"
     WHERE "id" = NEW."adjustsEntryId"
     FOR UPDATE;
    IF NOT FOUND OR target_entry."status" <> 'confirmed'
       OR target_entry."reserveId" <> NEW."reserveId"
       OR target_entry."entryKind" NOT IN ('establish', 'increase') THEN
      RAISE EXCEPTION 'POL-279 adjustment target is not an exact confirmed reserve increase' USING ERRCODE = '23514';
    END IF;
    SELECT COALESCE(SUM("amountCents"), 0) INTO consumed
      FROM public."ProjectNecessaryExpenseReserveEntry"
     WHERE "adjustsEntryId" = NEW."adjustsEntryId"
       AND "status" = 'confirmed'
       AND "id" <> NEW."id";
    IF NEW."entryKind" = 'technical_reversal' AND NEW."amountCents" <> target_entry."amountCents" THEN
      RAISE EXCEPTION 'POL-279 technical reversal must exactly reverse the prior entry' USING ERRCODE = '23514';
    END IF;
    IF consumed + NEW."amountCents" > target_entry."amountCents" THEN
      RAISE EXCEPTION 'POL-279 release or reversal exceeds remaining reserve capacity' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.pol279_entry_guard() FROM PUBLIC;

-- F10-5: ProjectFundDisputeEntry & ProjectFundDisputeCommandReceipt
ALTER TABLE public."ProjectFundDisputeCommandReceipt"
  DROP CONSTRAINT IF EXISTS "ProjectFundDisputeCommandReceipt_shape_check",
  ADD CONSTRAINT "ProjectFundDisputeCommandReceipt_shape_check" CHECK (
    "action" IN ('create_draft', 'update_draft', 'submit', 'attest', 'confirm', 'return', 'withdraw', 'abandon', 'cancel')
    AND "idempotencyKey" ~* '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    AND "commandFingerprint" ~ '^[0-9a-f]{64}$'
    AND jsonb_typeof("resultSnapshot") = 'object'
  );

ALTER TABLE public."ProjectFundDisputeEntry"
  DROP CONSTRAINT IF EXISTS "ProjectFundDisputeEntry_shape_check",
  ADD CONSTRAINT "ProjectFundDisputeEntry_shape_check" CHECK (
    "sequenceNo" >= 1
    AND "draftRevision" >= 1
    AND "entryKind" IN ('establish', 'increase', 'release', 'technical_reversal')
    AND ("entryKind" IN ('release', 'technical_reversal')) = ("adjustsEntryId" IS NOT NULL)
    AND ("entryKind" = 'release') = (NULLIF(btrim("resolutionBasisSummary"), '') IS NOT NULL)
    AND "amountCents" > 0
    AND "currencyCode" = 'CNY'
    AND length(btrim("disputeSummary")) > 0
    AND "evidenceLevel" IN ('A', 'B')
    AND "evidenceSha256" ~ '^[0-9a-f]{64}$'
    AND "idempotencyKey" ~* '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    AND "status" IN ('draft', 'submitted', 'attested', 'confirmed', 'returned', 'abandoned', 'cancelled')
    AND "fingerprint" ~ '^[0-9a-f]{64}$'
    AND (
      (
        "status" = 'draft'
        AND "submittedByUserId" IS NULL AND "submittedAt" IS NULL
        AND "attestedByUserId" IS NULL AND "attestedAt" IS NULL
        AND "confirmedByUserId" IS NULL AND "confirmedAt" IS NULL
        AND "returnedByUserId" IS NULL AND "returnedAt" IS NULL AND "returnReason" IS NULL
      ) OR (
        "status" IN ('abandoned', 'cancelled')
        AND "attestedByUserId" IS NULL AND "attestedAt" IS NULL
        AND "confirmedByUserId" IS NULL AND "confirmedAt" IS NULL
      ) OR (
        "status" = 'returned'
        AND "confirmedByUserId" IS NULL AND "confirmedAt" IS NULL
        AND "returnedByUserId" IS NOT NULL AND "returnedAt" IS NOT NULL AND length(btrim("returnReason")) > 0
      ) OR (
        "status" = 'submitted'
        AND "submittedByUserId" IS NOT NULL AND "submittedAt" IS NOT NULL
        AND "attestedByUserId" IS NULL AND "attestedAt" IS NULL
        AND "confirmedByUserId" IS NULL AND "confirmedAt" IS NULL
        AND "returnedByUserId" IS NULL AND "returnedAt" IS NULL AND "returnReason" IS NULL
        AND "payloadSnapshot" IS NOT NULL
      ) OR (
        "status" = 'attested'
        AND "submittedByUserId" IS NOT NULL AND "submittedAt" IS NOT NULL
        AND "attestedByUserId" IS NOT NULL AND "attestedAt" IS NOT NULL
        AND "confirmedByUserId" IS NULL AND "confirmedAt" IS NULL
        AND "returnedByUserId" IS NULL AND "returnedAt" IS NULL AND "returnReason" IS NULL
        AND "payloadSnapshot" IS NOT NULL
        AND "attestedByUserId" <> "preparedByUserId"
      ) OR (
        "status" = 'confirmed'
        AND "submittedByUserId" IS NOT NULL AND "submittedAt" IS NOT NULL
        AND "attestedByUserId" IS NOT NULL AND "attestedAt" IS NOT NULL
        AND "confirmedByUserId" IS NOT NULL AND "confirmedAt" IS NOT NULL
        AND "returnedByUserId" IS NULL AND "returnedAt" IS NULL AND "returnReason" IS NULL
        AND "payloadSnapshot" IS NOT NULL
        AND "attestedByUserId" <> "preparedByUserId"
      )
    )
  );

CREATE OR REPLACE FUNCTION public.pol280_entry_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  target_entry public."ProjectFundDisputeEntry"%ROWTYPE;
  consumed BIGINT;
  entry_count INTEGER;
  establishment_confirmed BOOLEAN;
  current_write_xid TEXT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_catalog.current_setting('app.jg_pristine_draft_delete', true) = '1'
       AND OLD."status" = 'draft'
       AND OLD."submittedAt" IS NULL
       AND OLD."attestedAt" IS NULL
       AND OLD."confirmedAt" IS NULL
       AND OLD."returnedAt" IS NULL THEN
      current_write_xid := pg_catalog.mod(pg_catalog.pg_current_xact_id()::text::numeric, 4294967296::numeric)::text;
      IF NOT EXISTS (
           SELECT 1 FROM public."ProjectFundDisputeEntry" adj WHERE adj."adjustsEntryId" = OLD."id"
         )
         AND NOT EXISTS (
           SELECT 1 FROM public."ProjectFundDisputeReplacement" rep WHERE rep."disputeEntryId" = OLD."id"
         )
         AND NOT EXISTS (
           SELECT 1
             FROM public."ProjectFundDisputeCommandReceipt" r
            WHERE r."entryId" = OLD."id"
              AND r."action" NOT IN ('create_draft', 'update_draft')
         )
         AND EXISTS (
           SELECT 1
             FROM public."AuditLog" al
            WHERE al."action" = 'project_fund_dispute.draft.delete'
              AND al."businessType" = 'project_fund_dispute_entry'
              AND al."businessId" = OLD."id"
              AND al."metadata"->>'disputeId' = OLD."disputeId"
              AND al."metadata"->>'previousStatus' = 'draft'
              AND al."xmin"::text = current_write_xid
         ) THEN
        RETURN OLD;
      END IF;
    END IF;
    RAISE EXCEPTION 'POL-280 dispute entries are append-only' USING ERRCODE = '55000';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD."status" IN ('confirmed', 'abandoned', 'cancelled') THEN
    RAISE EXCEPTION 'POL-280 confirmed dispute entries are immutable' USING ERRCODE = '55000';
  END IF;
  IF TG_OP = 'INSERT' AND NEW."status" <> 'draft' THEN
    RAISE EXCEPTION 'POL-280 dispute entries must start as draft' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'INSERT' THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('pol280:dispute:' || NEW."disputeId", 0));
    SELECT COUNT(*) INTO entry_count FROM public."ProjectFundDisputeEntry"
     WHERE "disputeId" = NEW."disputeId";
    IF entry_count = 0 AND NEW."entryKind" <> 'establish' THEN
      RAISE EXCEPTION 'POL-280 first dispute entry must establish the dispute' USING ERRCODE = '23514';
    END IF;
    IF entry_count > 0 AND NEW."entryKind" = 'establish' THEN
      RAISE EXCEPTION 'POL-280 dispute has already been established' USING ERRCODE = '23514';
    END IF;
    IF NEW."entryKind" = 'increase' THEN
      SELECT EXISTS (
        SELECT 1 FROM public."ProjectFundDisputeEntry"
         WHERE "disputeId" = NEW."disputeId"
           AND "entryKind" = 'establish' AND "status" = 'confirmed'
      ) INTO establishment_confirmed;
      IF NOT establishment_confirmed THEN
        RAISE EXCEPTION 'POL-280 dispute establishment must be confirmed before an increase' USING ERRCODE = '23514';
      END IF;
    END IF;
  END IF;
  IF TG_OP = 'UPDATE' AND NOT (
    (OLD."status" = 'draft' AND NEW."status" IN ('draft', 'submitted', 'abandoned', 'cancelled'))
    OR (OLD."status" = 'submitted' AND NEW."status" IN ('draft', 'attested', 'returned'))
    OR (OLD."status" = 'attested' AND NEW."status" IN ('confirmed', 'returned'))
    OR (OLD."status" = 'returned' AND NEW."status" IN ('draft', 'submitted', 'abandoned', 'cancelled'))
  ) THEN
    RAISE EXCEPTION 'POL-280 dispute entry status transition is invalid' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'UPDATE' AND (
    NEW."id" <> OLD."id" OR NEW."disputeId" <> OLD."disputeId"
    OR NEW."sequenceNo" <> OLD."sequenceNo" OR NEW."entryKind" <> OLD."entryKind"
    OR NEW."adjustsEntryId" IS DISTINCT FROM OLD."adjustsEntryId"
    OR NEW."preparedByUserId" <> OLD."preparedByUserId"
    OR NEW."idempotencyKey" <> OLD."idempotencyKey"
  ) THEN
    RAISE EXCEPTION 'POL-280 dispute entry identity is immutable' USING ERRCODE = '55000';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD."status" IN ('submitted', 'attested') AND ROW(
    NEW."draftRevision", NEW."amountCents", NEW."currencyCode", NEW."occurredAt",
    NEW."disputeSummary", NEW."resolutionBasisSummary", NEW."evidenceLevel",
    NEW."evidenceFileId", NEW."evidenceSha256", NEW."payloadSnapshot", NEW."fingerprint"
  ) IS DISTINCT FROM ROW(
    OLD."draftRevision", OLD."amountCents", OLD."currencyCode", OLD."occurredAt",
    OLD."disputeSummary", OLD."resolutionBasisSummary", OLD."evidenceLevel",
    OLD."evidenceFileId", OLD."evidenceSha256", OLD."payloadSnapshot", OLD."fingerprint"
  ) THEN
    RAISE EXCEPTION 'POL-280 submitted dispute payload is frozen' USING ERRCODE = '55000';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW."entryKind" = 'increase' AND NEW."status" = 'confirmed' THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('pol280:dispute:' || NEW."disputeId", 0));
    SELECT EXISTS (
      SELECT 1 FROM public."ProjectFundDisputeEntry"
       WHERE "disputeId" = NEW."disputeId"
         AND "entryKind" = 'establish' AND "status" = 'confirmed'
    ) INTO establishment_confirmed;
    IF NOT establishment_confirmed THEN
      RAISE EXCEPTION 'POL-280 dispute establishment must be confirmed before an increase' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW."status" = 'confirmed' AND NEW."adjustsEntryId" IS NOT NULL THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('pol280:entry:' || NEW."adjustsEntryId", 0));
    SELECT * INTO target_entry FROM public."ProjectFundDisputeEntry"
     WHERE "id" = NEW."adjustsEntryId" FOR UPDATE;
    IF NOT FOUND OR target_entry."status" <> 'confirmed'
       OR target_entry."disputeId" <> NEW."disputeId"
       OR target_entry."entryKind" NOT IN ('establish', 'increase') THEN
      RAISE EXCEPTION 'POL-280 adjustment target is not an exact confirmed dispute increase' USING ERRCODE = '23514';
    END IF;
    SELECT COALESCE(SUM("amountCents"), 0) INTO consumed
      FROM public."ProjectFundDisputeEntry"
     WHERE "adjustsEntryId" = NEW."adjustsEntryId"
       AND "status" = 'confirmed' AND "id" <> NEW."id";
    IF NEW."entryKind" = 'technical_reversal' AND NEW."amountCents" <> target_entry."amountCents" THEN
      RAISE EXCEPTION 'POL-280 technical reversal must exactly reverse the prior entry' USING ERRCODE = '23514';
    END IF;
    IF consumed + NEW."amountCents" > target_entry."amountCents" THEN
      RAISE EXCEPTION 'POL-280 release or reversal exceeds remaining dispute capacity' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.pol280_entry_guard() FROM PUBLIC;

-- =============================================================================
-- 7. Least-privilege runtime grants for jiangkong_runtime
-- =============================================================================
DO $$
DECLARE
  runtime_oid OID;
BEGIN
  SELECT oid INTO runtime_oid FROM pg_catalog.pg_roles WHERE rolname = 'jiangkong_runtime';
  IF runtime_oid IS NOT NULL THEN
    -- Column-level UPDATE grants on FundAccountBalanceRegistration for correction draft editing/withdraw/resubmit/abandon
    GRANT UPDATE (
      "status",
      "approvalInstanceId",
      "balanceYuan",
      "asOfDate",
      "evidenceReference",
      "reconciliationNote",
      "reason",
      "coveredExecutionIds",
      "payloadFingerprint",
      "reviewNote",
      "closedByUserId",
      "closedAt",
      "closeReason"
    ) ON TABLE public."FundAccountBalanceRegistration" TO jiangkong_runtime;

    -- Draft-editable child/allocation/source-batch/transfer-line tables (non-draft rows protected by BEFORE UPDATE/DELETE triggers)
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
      public."FundAccountSourceBatch",
      public."BankFeeSourceAllocation",
      public."OutboundLoanBackfillSourceAllocation",
      public."PrincipalRepaymentBackfillSourceAllocation",
      public."OfflinePaidBackfillAllocation",
      public."RegisteredFundTransferLine"
    TO jiangkong_runtime;

    -- Ensure SELECT, INSERT, UPDATE (never adding DELETE) on all covered main business tables
    GRANT SELECT, INSERT, UPDATE ON TABLE
      public."ProjectOwnerContract",
      public."ProjectOwnerContractSupplement",
      public."BankFeeRegistration",
      public."NonOperatingIncomeRegistration",
      public."CompanyPoolReceipt",
      public."RegisteredFundAdvanceReceipt",
      public."ProjectCashReturnRegistration",
      public."OutboundLoan",
      public."OutboundLoanRepayment",
      public."LoanBilateralOffsetRecord",
      public."OfflinePaidBackfillRecord",
      public."PrincipalRepaymentBackfillRecord",
      public."ContractLegacyDebtOffset",
      public."ContractSignedChange",
      public."ContractV2ArchiveReview",
      public."ContractEconomicReview",
      public."ContractBankVerificationRequest",
      public."ContractProxyExecution",
      public."UpwardContractAmountRevision",
      public."UpwardReceiptMatch",
      public."RegisteredFundTransfer",
      public."RegisteredFundTransferAction",
      public."PaymentExecutionCorrection",
      public."OperatingCostAttributionConfirmation",
      public."ProjectNecessaryExpenseReserveEntry",
      public."ProjectNecessaryExpenseReserveCommandReceipt",
      public."ProjectFundDisputeEntry",
      public."ProjectFundDisputeCommandReceipt"
    TO jiangkong_runtime;
  END IF;
END $$;

COMMIT;
