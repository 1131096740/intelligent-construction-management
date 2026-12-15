-- Migration #399: Outbound Loans Core & Principal Repayment Ledger (Batch 1)
-- Strictly follows #398 (20261214180000_company_bank_fee_accounting).
--
-- Scope:
--   1. Create 5 Batch-1 tables:
--        - OutboundLoan (approval & backfill modes, strict borrower counterpartyKey namespace)
--        - OutboundLoanDisbursement (partial & cross-pocket disbursements against approved loans)
--        - OutboundLoanDisbursementSourceAllocation (source-batch allocations for approval disbursements)
--        - OutboundLoanBackfillSourceAllocation (source-batch allocations for backfill deductions)
--        - OutboundLoanRepayment (5-state principal repayment with 3-state date guard & third-party payer)
--   2. Extend FundAccountBalanceRegistration_transfer_kind_check (preserving all #398 kinds + 4 outbound_loan_* kinds)
--      and extend BankFeeRegistration_source_mode_chk with outbound_loan_disbursement & outbound_loan_backfill
--   3. Deploy predecessor, balance conservation, source-batch lineage reversal, batch occupancy, cross-correction block,
--      approval disbursement cap/sync, three-state date guard, and 5-state/lifecycle immutability triggers
--   4. Deploy 3 new independent jg_efb_* cross-table private file guards and upgrade all existing #398 guards
--      (+ ExpenseClaimPaymentBatch & public cash procs) WITHOUT modifying SHA-256 sealed
--      jg_file_business_binding_columns() or FileObject triggers
--   5. Least-privilege grants for jiangkong_runtime (SELECT, INSERT, UPDATE only; NO DELETE)
--      and jiangkong_backup_reader (SELECT only)

BEGIN;

-- =============================================================================
-- 1. Core Tables: OutboundLoan, OutboundLoanDisbursement, Source Allocations, OutboundLoanRepayment
-- =============================================================================
CREATE TABLE public."OutboundLoan" (
  "id"                      TEXT PRIMARY KEY,
  "code"                    TEXT NOT NULL,
  "entryMode"               TEXT NOT NULL,
  "status"                  TEXT NOT NULL,
  "revision"                INTEGER NOT NULL DEFAULT 1,
  "counterpartyKey"         TEXT NOT NULL,
  "borrowerKind"            TEXT NOT NULL,
  "borrowerNameSnapshot"    TEXT NOT NULL,
  "borrowerBusinessPartyId" TEXT,
  "borrowerUserId"          TEXT,
  "projectId"               TEXT,
  "projectNameSnapshot"     TEXT,
  "amountYuan"              NUMERIC(24,4) NOT NULL,
  "disbursedYuan"           NUMERIC(24,4) NOT NULL DEFAULT 0,
  "expectedRepayOn"         TEXT,
  "preferredFundingChannel" TEXT,
  "reason"                  TEXT NOT NULL,
  "interestNote"            TEXT,
  "note"                    TEXT,
  "evidenceFileId"          TEXT,
  "approvalInstanceId"      TEXT,
  "approvedAt"              TIMESTAMP(3),
  "rejectedAt"              TIMESTAMP(3),
  "withdrawnAt"             TIMESTAMP(3),
  "disbursedOn"             TEXT,
  "fundingChannel"          TEXT,
  "openingTreatment"        TEXT,
  "anchorAsOfDate"          TEXT,
  "accountId"               TEXT,
  "scopeKey"                TEXT,
  "accountNameSnapshot"     TEXT,
  "companyEntityId"         TEXT,
  "externalChannelLabel"    TEXT,
  "evidenceReference"       TEXT,
  "custodianUserId"         TEXT,
  "registrationId"          TEXT,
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
  "createdByUserId"         TEXT NOT NULL,
  "idempotencyKey"          TEXT NOT NULL,
  "payloadFingerprint"      TEXT NOT NULL,
  "createdAt"               TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"               TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "OutboundLoan_code_key" UNIQUE ("code"),
  CONSTRAINT "OutboundLoan_evidenceFileId_key" UNIQUE ("evidenceFileId"),
  CONSTRAINT "OutboundLoan_approvalInstanceId_key" UNIQUE ("approvalInstanceId"),
  CONSTRAINT "OutboundLoan_registrationId_key" UNIQUE ("registrationId"),
  CONSTRAINT "OutboundLoan_reversalRegistrationId_key" UNIQUE ("reversalRegistrationId"),
  CONSTRAINT "OutboundLoan_reversalIdempotencyKey_key" UNIQUE ("reversalIdempotencyKey"),
  CONSTRAINT "OutboundLoan_idempotencyKey_key" UNIQUE ("idempotencyKey"),

  CONSTRAINT "OutboundLoan_borrowerBusinessPartyId_fkey"
    FOREIGN KEY ("borrowerBusinessPartyId") REFERENCES public."BusinessParty"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "OutboundLoan_borrowerUserId_fkey"
    FOREIGN KEY ("borrowerUserId") REFERENCES public."User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "OutboundLoan_projectId_fkey"
    FOREIGN KEY ("projectId") REFERENCES public."Project"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "OutboundLoan_accountId_fkey"
    FOREIGN KEY ("accountId") REFERENCES public."RegisteredFundAccount"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "OutboundLoan_companyEntityId_fkey"
    FOREIGN KEY ("companyEntityId") REFERENCES public."CompanyEntity"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "OutboundLoan_evidenceFileId_fkey"
    FOREIGN KEY ("evidenceFileId") REFERENCES public."FileObject"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "OutboundLoan_approvalInstanceId_fkey"
    FOREIGN KEY ("approvalInstanceId") REFERENCES public."ApprovalInstance"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "OutboundLoan_registrationId_fkey"
    FOREIGN KEY ("registrationId") REFERENCES public."FundAccountBalanceRegistration"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "OutboundLoan_reversalRegistrationId_fkey"
    FOREIGN KEY ("reversalRegistrationId") REFERENCES public."FundAccountBalanceRegistration"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "OutboundLoan_custodianUserId_fkey"
    FOREIGN KEY ("custodianUserId") REFERENCES public."User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "OutboundLoan_createdByUserId_fkey"
    FOREIGN KEY ("createdByUserId") REFERENCES public."User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "OutboundLoan_confirmedByUserId_fkey"
    FOREIGN KEY ("confirmedByUserId") REFERENCES public."User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "OutboundLoan_returnedByUserId_fkey"
    FOREIGN KEY ("returnedByUserId") REFERENCES public."User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "OutboundLoan_cancelledByUserId_fkey"
    FOREIGN KEY ("cancelledByUserId") REFERENCES public."User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "OutboundLoan_reversedByUserId_fkey"
    FOREIGN KEY ("reversedByUserId") REFERENCES public."User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,

  CONSTRAINT "OutboundLoan_entry_mode_chk" CHECK (
    "entryMode" IN ('approval', 'backfill')
  ),
  CONSTRAINT "OutboundLoan_revision_chk" CHECK ("revision" > 0),
  CONSTRAINT "OutboundLoan_amount_chk" CHECK (
    "amountYuan" > 0
    AND "amountYuan" <> 'NaN'::numeric
    AND "disbursedYuan" >= 0
    AND "disbursedYuan" <> 'NaN'::numeric
    AND "disbursedYuan" <= "amountYuan"
  ),
  CONSTRAINT "OutboundLoan_borrower_chk" CHECK (
    "borrowerKind" IN ('construction_enterprise', 'person', 'other')
    AND nullif(btrim("counterpartyKey"), '') IS NOT NULL
    AND nullif(btrim("borrowerNameSnapshot"), '') IS NOT NULL
    AND "counterpartyKey" LIKE ("borrowerKind" || ':%')
    AND length("counterpartyKey") > length("borrowerKind") + 1
    AND (
      (
        "borrowerKind" = 'construction_enterprise'
        AND "borrowerBusinessPartyId" IS NOT NULL
        AND "borrowerUserId" IS NULL
        AND "counterpartyKey" = 'construction_enterprise:' || btrim("borrowerBusinessPartyId")
      ) OR (
        "borrowerKind" = 'person'
        AND "borrowerBusinessPartyId" IS NULL
      ) OR (
        "borrowerKind" = 'other'
        AND "borrowerUserId" IS NULL
      )
    )
  ),
  CONSTRAINT "OutboundLoan_project_chk" CHECK (
    ("projectId" IS NULL AND "projectNameSnapshot" IS NULL)
    OR ("projectId" IS NOT NULL AND nullif(btrim("projectNameSnapshot"), '') IS NOT NULL)
  ),
  CONSTRAINT "OutboundLoan_expected_repay_chk" CHECK (
    "expectedRepayOn" IS NULL OR "expectedRepayOn" ~ '^\d{4}-\d{2}-\d{2}$'
  ),
  CONSTRAINT "OutboundLoan_reason_fingerprint_chk" CHECK (
    nullif(btrim("reason"), '') IS NOT NULL
    AND "payloadFingerprint" ~ '^[0-9a-f]{64}$'
  ),
  CONSTRAINT "OutboundLoan_mode_tuple_chk" CHECK (
    (
      "entryMode" = 'approval'
      AND "preferredFundingChannel" IN ('company', 'public_cash')
      AND "approvalInstanceId" IS NOT NULL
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
        ("status" = 'approval_pending' AND "approvedAt" IS NULL AND "rejectedAt" IS NULL AND "withdrawnAt" IS NULL AND "disbursedYuan" = 0)
        OR ("status" = 'rejected' AND "approvedAt" IS NULL AND "rejectedAt" IS NOT NULL AND "withdrawnAt" IS NULL AND "disbursedYuan" = 0)
        OR ("status" = 'withdrawn' AND "approvedAt" IS NULL AND "rejectedAt" IS NULL AND "withdrawnAt" IS NOT NULL AND "disbursedYuan" = 0)
        OR ("status" = 'approved_pending_disbursement' AND "approvedAt" IS NOT NULL AND "rejectedAt" IS NULL AND "withdrawnAt" IS NULL AND "disbursedYuan" = 0)
        OR ("status" = 'partially_disbursed' AND "approvedAt" IS NOT NULL AND "rejectedAt" IS NULL AND "withdrawnAt" IS NULL AND "disbursedYuan" > 0 AND "disbursedYuan" < "amountYuan")
        OR ("status" = 'disbursed' AND "approvedAt" IS NOT NULL AND "rejectedAt" IS NULL AND "withdrawnAt" IS NULL AND "disbursedYuan" = "amountYuan")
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
          "status" = 'pending_review'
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
  )
);

CREATE INDEX "OutboundLoan_cp_mode_status_idx"
  ON public."OutboundLoan"("counterpartyKey", "entryMode", "status");

CREATE INDEX "OutboundLoan_mode_status_updatedAt_idx"
  ON public."OutboundLoan"("entryMode", "status", "updatedAt");

CREATE INDEX "OutboundLoan_project_status_idx"
  ON public."OutboundLoan"("projectId", "status");

CREATE INDEX "OutboundLoan_account_status_created_idx"
  ON public."OutboundLoan"("accountId", "status", "createdAt");

CREATE INDEX "OutboundLoan_expectedRepayOn_status_idx"
  ON public."OutboundLoan"("expectedRepayOn", "status");

REVOKE ALL ON TABLE public."OutboundLoan" FROM PUBLIC;

CREATE TABLE public."OutboundLoanDisbursement" (
  "id"                      TEXT PRIMARY KEY,
  "code"                    TEXT NOT NULL,
  "outboundLoanId"          TEXT NOT NULL,
  "status"                  TEXT NOT NULL,
  "fundingChannel"          TEXT NOT NULL,
  "openingTreatment"        TEXT NOT NULL,
  "anchorAsOfDate"          TEXT NOT NULL,
  "accountId"               TEXT NOT NULL,
  "scopeKey"                TEXT NOT NULL,
  "accountNameSnapshot"     TEXT NOT NULL,
  "companyEntityId"         TEXT,
  "amountYuan"              NUMERIC(24,4) NOT NULL,
  "paidOn"                  TEXT NOT NULL,
  "paymentMethod"           TEXT NOT NULL,
  "directorProxyReason"     TEXT,
  "evidenceReference"       TEXT NOT NULL,
  "voucherFileId"           TEXT,
  "voucherUploadedAt"       TIMESTAMP(3),
  "voucherUploadedByUserId" TEXT,
  "note"                    TEXT,
  "custodianUserId"         TEXT,
  "registrationId"          TEXT,
  "executedByUserId"        TEXT NOT NULL,
  "executedAt"              TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "reversedAt"              TIMESTAMP(3),
  "reversedByUserId"        TEXT,
  "reversalReason"          TEXT,
  "reversalRegistrationId"  TEXT,
  "reversalIdempotencyKey"  TEXT,
  "idempotencyKey"          TEXT NOT NULL,
  "payloadFingerprint"      TEXT NOT NULL,
  "createdAt"               TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"               TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "OutboundLoanDisbursement_code_key" UNIQUE ("code"),
  CONSTRAINT "OutboundLoanDisbursement_voucherFileId_key" UNIQUE ("voucherFileId"),
  CONSTRAINT "OutboundLoanDisbursement_registrationId_key" UNIQUE ("registrationId"),
  CONSTRAINT "OutboundLoanDisbursement_reversalRegistrationId_key" UNIQUE ("reversalRegistrationId"),
  CONSTRAINT "OutboundLoanDisbursement_reversalIdempotencyKey_key" UNIQUE ("reversalIdempotencyKey"),
  CONSTRAINT "OutboundLoanDisbursement_idempotencyKey_key" UNIQUE ("idempotencyKey"),

  CONSTRAINT "OutboundLoanDisbursement_outboundLoanId_fkey"
    FOREIGN KEY ("outboundLoanId") REFERENCES public."OutboundLoan"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "OutboundLoanDisbursement_accountId_fkey"
    FOREIGN KEY ("accountId") REFERENCES public."RegisteredFundAccount"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "OutboundLoanDisbursement_companyEntityId_fkey"
    FOREIGN KEY ("companyEntityId") REFERENCES public."CompanyEntity"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "OutboundLoanDisbursement_voucherFileId_fkey"
    FOREIGN KEY ("voucherFileId") REFERENCES public."FileObject"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "OutboundLoanDisbursement_voucherUploadedByUserId_fkey"
    FOREIGN KEY ("voucherUploadedByUserId") REFERENCES public."User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "OutboundLoanDisbursement_custodianUserId_fkey"
    FOREIGN KEY ("custodianUserId") REFERENCES public."User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "OutboundLoanDisbursement_registrationId_fkey"
    FOREIGN KEY ("registrationId") REFERENCES public."FundAccountBalanceRegistration"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "OutboundLoanDisbursement_reversalRegistrationId_fkey"
    FOREIGN KEY ("reversalRegistrationId") REFERENCES public."FundAccountBalanceRegistration"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "OutboundLoanDisbursement_executedByUserId_fkey"
    FOREIGN KEY ("executedByUserId") REFERENCES public."User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "OutboundLoanDisbursement_reversedByUserId_fkey"
    FOREIGN KEY ("reversedByUserId") REFERENCES public."User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,

  CONSTRAINT "OutboundLoanDisb_status_chk" CHECK (
    "status" IN ('confirmed', 'reversed')
  ),
  CONSTRAINT "OutboundLoanDisb_channel_chk" CHECK (
    (
      "fundingChannel" = 'public_cash'
      AND "scopeKey" = 'public_cash'
      AND "companyEntityId" IS NULL
      AND "directorProxyReason" IS NULL
      AND "custodianUserId" = "executedByUserId"
    ) OR (
      "fundingChannel" = 'company'
      AND "companyEntityId" IS NOT NULL
      AND "scopeKey" = ('company:' || "companyEntityId")
      AND "custodianUserId" IS NULL
    )
  ),
  CONSTRAINT "OutboundLoanDisb_treatment_chk" CHECK (
    "openingTreatment" IN ('post_opening_deduct', 'included_in_opening')
  ),
  CONSTRAINT "OutboundLoanDisb_amount_chk" CHECK (
    "amountYuan" > 0 AND "amountYuan" <> 'NaN'::numeric
  ),
  CONSTRAINT "OutboundLoanDisb_dates_chk" CHECK (
    "paidOn" ~ '^\d{4}-\d{2}-\d{2}$'
    AND "anchorAsOfDate" ~ '^\d{4}-\d{2}-\d{2}$'
  ),
  CONSTRAINT "OutboundLoanDisb_date_order_chk" CHECK (
    ("openingTreatment" = 'post_opening_deduct' AND "paidOn" >= "anchorAsOfDate")
    OR ("openingTreatment" = 'included_in_opening' AND "paidOn" <= "anchorAsOfDate")
  ),
  CONSTRAINT "OutboundLoanDisb_evidence_chk" CHECK (
    nullif(btrim("accountNameSnapshot"), '') IS NOT NULL
    AND nullif(btrim("paymentMethod"), '') IS NOT NULL
    AND nullif(btrim("evidenceReference"), '') IS NOT NULL
    AND "payloadFingerprint" ~ '^[0-9a-f]{64}$'
  ),
  CONSTRAINT "OutboundLoanDisb_voucher_tuple_chk" CHECK (
    ("voucherFileId" IS NULL AND "voucherUploadedAt" IS NULL AND "voucherUploadedByUserId" IS NULL)
    OR ("voucherFileId" IS NOT NULL AND "voucherUploadedAt" IS NOT NULL AND "voucherUploadedByUserId" IS NOT NULL)
  ),
  CONSTRAINT "OutboundLoanDisb_state_tuple_chk" CHECK (
    (
      "status" = 'confirmed'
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

CREATE INDEX "OutboundLoanDisb_loan_status_paid_idx"
  ON public."OutboundLoanDisbursement"("outboundLoanId", "status", "paidOn");

CREATE INDEX "OutboundLoanDisb_account_status_paid_idx"
  ON public."OutboundLoanDisbursement"("accountId", "status", "paidOn");

REVOKE ALL ON TABLE public."OutboundLoanDisbursement" FROM PUBLIC;

CREATE TABLE public."OutboundLoanDisbursementSourceAllocation" (
  "id"             TEXT PRIMARY KEY,
  "disbursementId" TEXT NOT NULL,
  "sourceBatchId"  TEXT NOT NULL,
  "amountYuan"     NUMERIC(24,4) NOT NULL,

  CONSTRAINT "OutboundLoanDisbAlloc_disbId_fkey"
    FOREIGN KEY ("disbursementId") REFERENCES public."OutboundLoanDisbursement"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "OutboundLoanDisbAlloc_sourceBatchId_fkey"
    FOREIGN KEY ("sourceBatchId") REFERENCES public."FundAccountSourceBatch"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "OutboundLoanDisbAlloc_amount_chk" CHECK (
    "amountYuan" > 0 AND "amountYuan" <> 'NaN'::numeric
  ),
  CONSTRAINT "OutboundLoanDisbAlloc_disb_batch_key" UNIQUE ("disbursementId", "sourceBatchId")
);

REVOKE ALL ON TABLE public."OutboundLoanDisbursementSourceAllocation" FROM PUBLIC;

CREATE TABLE public."OutboundLoanBackfillSourceAllocation" (
  "id"             TEXT PRIMARY KEY,
  "outboundLoanId" TEXT NOT NULL,
  "sourceBatchId"  TEXT NOT NULL,
  "amountYuan"     NUMERIC(24,4) NOT NULL,

  CONSTRAINT "OutboundLoanBackfillAlloc_loanId_fkey"
    FOREIGN KEY ("outboundLoanId") REFERENCES public."OutboundLoan"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "OutboundLoanBackfillAlloc_sourceBatchId_fkey"
    FOREIGN KEY ("sourceBatchId") REFERENCES public."FundAccountSourceBatch"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "OutboundLoanBackfillAlloc_amount_chk" CHECK (
    "amountYuan" > 0 AND "amountYuan" <> 'NaN'::numeric
  ),
  CONSTRAINT "OutboundLoanBackfillAlloc_loan_batch_key" UNIQUE ("outboundLoanId", "sourceBatchId")
);

REVOKE ALL ON TABLE public."OutboundLoanBackfillSourceAllocation" FROM PUBLIC;

CREATE TABLE public."OutboundLoanRepayment" (
  "id"                      TEXT PRIMARY KEY,
  "code"                    TEXT NOT NULL,
  "status"                  TEXT NOT NULL,
  "revision"                INTEGER NOT NULL DEFAULT 1,
  "counterpartyKey"         TEXT NOT NULL,
  "borrowerKind"            TEXT NOT NULL,
  "borrowerNameSnapshot"    TEXT NOT NULL,
  "borrowerBusinessPartyId" TEXT,
  "borrowerUserId"          TEXT,
  "projectId"               TEXT,
  "projectNameSnapshot"     TEXT,
  "amountYuan"              NUMERIC(24,4) NOT NULL,
  "receivedOn"              TEXT NOT NULL,
  "receiptChannel"          TEXT NOT NULL,
  "openingTreatment"        TEXT NOT NULL,
  "anchorAsOfDate"          TEXT,
  "accountId"               TEXT,
  "scopeKey"                TEXT,
  "accountNameSnapshot"     TEXT,
  "companyEntityId"         TEXT,
  "externalChannelLabel"    TEXT,
  "thirdPartyPayerEnabled"  BOOLEAN NOT NULL DEFAULT false,
  "actualPayerName"         TEXT,
  "thirdPartyPayerBasis"    TEXT,
  "evidenceReference"       TEXT NOT NULL,
  "evidenceFileId"          TEXT,
  "note"                    TEXT,
  "custodianUserId"         TEXT,
  "registrationId"          TEXT,
  "sourceBatchId"           TEXT,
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

  CONSTRAINT "OutboundLoanRepayment_code_key" UNIQUE ("code"),
  CONSTRAINT "OutboundLoanRepayment_evidenceFileId_key" UNIQUE ("evidenceFileId"),
  CONSTRAINT "OutboundLoanRepayment_registrationId_key" UNIQUE ("registrationId"),
  CONSTRAINT "OutboundLoanRepayment_sourceBatchId_key" UNIQUE ("sourceBatchId"),
  CONSTRAINT "OutboundLoanRepayment_reversalRegistrationId_key" UNIQUE ("reversalRegistrationId"),
  CONSTRAINT "OutboundLoanRepayment_reversalIdempotencyKey_key" UNIQUE ("reversalIdempotencyKey"),
  CONSTRAINT "OutboundLoanRepayment_idempotencyKey_key" UNIQUE ("idempotencyKey"),

  CONSTRAINT "OutboundLoanRepayment_borrowerBusinessPartyId_fkey"
    FOREIGN KEY ("borrowerBusinessPartyId") REFERENCES public."BusinessParty"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "OutboundLoanRepayment_borrowerUserId_fkey"
    FOREIGN KEY ("borrowerUserId") REFERENCES public."User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "OutboundLoanRepayment_projectId_fkey"
    FOREIGN KEY ("projectId") REFERENCES public."Project"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "OutboundLoanRepayment_accountId_fkey"
    FOREIGN KEY ("accountId") REFERENCES public."RegisteredFundAccount"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "OutboundLoanRepayment_companyEntityId_fkey"
    FOREIGN KEY ("companyEntityId") REFERENCES public."CompanyEntity"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "OutboundLoanRepayment_evidenceFileId_fkey"
    FOREIGN KEY ("evidenceFileId") REFERENCES public."FileObject"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "OutboundLoanRepayment_registrationId_fkey"
    FOREIGN KEY ("registrationId") REFERENCES public."FundAccountBalanceRegistration"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "OutboundLoanRepayment_sourceBatchId_fkey"
    FOREIGN KEY ("sourceBatchId") REFERENCES public."FundAccountSourceBatch"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "OutboundLoanRepayment_reversalRegId_fkey"
    FOREIGN KEY ("reversalRegistrationId") REFERENCES public."FundAccountBalanceRegistration"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "OutboundLoanRepayment_custodianUserId_fkey"
    FOREIGN KEY ("custodianUserId") REFERENCES public."User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "OutboundLoanRepayment_createdByUserId_fkey"
    FOREIGN KEY ("createdByUserId") REFERENCES public."User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "OutboundLoanRepayment_confirmedByUserId_fkey"
    FOREIGN KEY ("confirmedByUserId") REFERENCES public."User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "OutboundLoanRepayment_returnedByUserId_fkey"
    FOREIGN KEY ("returnedByUserId") REFERENCES public."User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "OutboundLoanRepayment_cancelledByUserId_fkey"
    FOREIGN KEY ("cancelledByUserId") REFERENCES public."User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "OutboundLoanRepayment_reversedByUserId_fkey"
    FOREIGN KEY ("reversedByUserId") REFERENCES public."User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,

  CONSTRAINT "OutboundLoanRepay_status_chk" CHECK (
    "status" IN ('pending_review', 'returned', 'confirmed', 'reversed', 'cancelled')
  ),
  CONSTRAINT "OutboundLoanRepay_revision_chk" CHECK ("revision" > 0),
  CONSTRAINT "OutboundLoanRepay_borrower_chk" CHECK (
    "borrowerKind" IN ('construction_enterprise', 'person', 'other')
    AND nullif(btrim("counterpartyKey"), '') IS NOT NULL
    AND nullif(btrim("borrowerNameSnapshot"), '') IS NOT NULL
    AND "counterpartyKey" LIKE ("borrowerKind" || ':%')
    AND length("counterpartyKey") > length("borrowerKind") + 1
    AND (
      (
        "borrowerKind" = 'construction_enterprise'
        AND "borrowerBusinessPartyId" IS NOT NULL
        AND "borrowerUserId" IS NULL
        AND "counterpartyKey" = 'construction_enterprise:' || btrim("borrowerBusinessPartyId")
      ) OR (
        "borrowerKind" = 'person'
        AND "borrowerBusinessPartyId" IS NULL
      ) OR (
        "borrowerKind" = 'other'
        AND "borrowerUserId" IS NULL
      )
    )
  ),
  CONSTRAINT "OutboundLoanRepay_project_chk" CHECK (
    ("projectId" IS NULL AND "projectNameSnapshot" IS NULL)
    OR ("projectId" IS NOT NULL AND nullif(btrim("projectNameSnapshot"), '') IS NOT NULL)
  ),
  CONSTRAINT "OutboundLoanRepay_amount_chk" CHECK (
    "amountYuan" > 0 AND "amountYuan" <> 'NaN'::numeric
  ),
  CONSTRAINT "OutboundLoanRepay_receivedOn_chk" CHECK (
    "receivedOn" ~ '^\d{4}-\d{2}-\d{2}$'
  ),
  CONSTRAINT "OutboundLoanRepay_channel_chk" CHECK (
    (
      "receiptChannel" = 'public_cash'
      AND "openingTreatment" IN ('included_in_opening', 'post_opening_add')
      AND "anchorAsOfDate" IS NOT NULL AND "anchorAsOfDate" ~ '^\d{4}-\d{2}-\d{2}$'
      AND "accountId" IS NOT NULL
      AND "scopeKey" = 'public_cash'
      AND nullif(btrim("accountNameSnapshot"), '') IS NOT NULL
      AND "companyEntityId" IS NULL
      AND "externalChannelLabel" IS NULL
    ) OR (
      "receiptChannel" = 'company'
      AND "openingTreatment" IN ('included_in_opening', 'post_opening_add')
      AND "anchorAsOfDate" IS NOT NULL AND "anchorAsOfDate" ~ '^\d{4}-\d{2}-\d{2}$'
      AND "accountId" IS NOT NULL
      AND "companyEntityId" IS NOT NULL
      AND "scopeKey" = ('company:' || "companyEntityId")
      AND nullif(btrim("accountNameSnapshot"), '') IS NOT NULL
      AND "externalChannelLabel" IS NULL
    ) OR (
      "receiptChannel" = 'external_channel'
      AND "openingTreatment" = 'included_in_opening'
      AND "anchorAsOfDate" IS NULL
      AND "accountId" IS NULL
      AND "scopeKey" IS NULL
      AND "accountNameSnapshot" IS NULL
      AND "companyEntityId" IS NULL
      AND nullif(btrim("externalChannelLabel"), '') IS NOT NULL
      AND "custodianUserId" IS NULL
      AND "registrationId" IS NULL
      AND "sourceBatchId" IS NULL
      AND "reversalRegistrationId" IS NULL
    )
  ),
  CONSTRAINT "OutboundLoanRepay_date_order_chk" CHECK (
    "receiptChannel" = 'external_channel'
    OR ("openingTreatment" = 'included_in_opening' AND "receivedOn" <= "anchorAsOfDate")
    OR ("openingTreatment" = 'post_opening_add' AND "receivedOn" >= "anchorAsOfDate")
  ),
  CONSTRAINT "OutboundLoanRepay_third_party_chk" CHECK (
    ("thirdPartyPayerEnabled" = false AND "actualPayerName" IS NULL AND "thirdPartyPayerBasis" IS NULL)
    OR (
      "thirdPartyPayerEnabled" = true
      AND nullif(btrim("actualPayerName"), '') IS NOT NULL
      AND nullif(btrim("thirdPartyPayerBasis"), '') IS NOT NULL
    )
  ),
  CONSTRAINT "OutboundLoanRepay_evidence_chk" CHECK (
    nullif(btrim("evidenceReference"), '') IS NOT NULL
    AND "payloadFingerprint" ~ '^[0-9a-f]{64}$'
  ),
  CONSTRAINT "OutboundLoanRepay_state_tuple_chk" CHECK (
    (
      "status" = 'pending_review'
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
  )
);

CREATE INDEX "OutboundLoanRepay_cp_status_received_idx"
  ON public."OutboundLoanRepayment"("counterpartyKey", "status", "receivedOn");

CREATE INDEX "OutboundLoanRepay_account_status_created_idx"
  ON public."OutboundLoanRepayment"("accountId", "status", "createdAt");

CREATE INDEX "OutboundLoanRepay_status_updatedAt_idx"
  ON public."OutboundLoanRepayment"("status", "updatedAt");

REVOKE ALL ON TABLE public."OutboundLoanRepayment" FROM PUBLIC;

-- =============================================================================
-- 2. Extend FundAccountBalanceRegistration_transfer_kind_check & BankFeeRegistration_source_mode_chk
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
      'bank_fee_reversal',
      'outbound_loan_disbursement',
      'outbound_loan_disbursement_reversal',
      'outbound_loan_repayment',
      'outbound_loan_repayment_reversal'
    ) AND "transferId" IS NULL AND "approvalInstanceId" IS NULL AND "version" > 1 AND "previousRegistrationId" IS NOT NULL AND "status" = 'confirmed' AND "balanceYuan" IS NOT NULL)
  );

ALTER TABLE public."BankFeeRegistration"
  DROP CONSTRAINT IF EXISTS "BankFeeRegistration_source_mode_chk",
  ADD CONSTRAINT "BankFeeRegistration_source_mode_chk" CHECK (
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
        'offline_paid_backfill',
        'outbound_loan_disbursement',
        'outbound_loan_backfill'
      )
      AND nullif(btrim("sourceBusinessId"), '') IS NOT NULL
    )
  );

-- =============================================================================
-- 3. Predecessor, Balance Conservation, Lineage Reversal & Cross-Correction Block Triggers
-- =============================================================================
CREATE OR REPLACE FUNCTION public."jg_outbound_loan_balance_predecessor"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  account public."RegisteredFundAccount";
  company public."CompanyEntity";
  known public."FundAccountBalanceRegistration";
  actor_is_custodian BOOLEAN := false;
  actor_is_finance_staff BOOLEAN := false;
  actor_is_finance_director BOOLEAN := false;
BEGIN
  IF NEW."kind" NOT IN (
    'outbound_loan_disbursement',
    'outbound_loan_disbursement_reversal',
    'outbound_loan_repayment',
    'outbound_loan_repayment_reversal'
  ) THEN
    RETURN NEW;
  END IF;

  SELECT * INTO account
  FROM public."RegisteredFundAccount" a
  WHERE a."id" = NEW."accountId"
    AND a.xmin::text = (txid_current() % 4294967296)::text;

  IF account."id" IS NULL OR NEW."confirmedByUserId" IS DISTINCT FROM NEW."createdByUserId" THEN
    RAISE EXCEPTION 'outbound loan balance mutation requires locked fund account' USING ERRCODE = '42501';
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

    IF NEW."kind" IN ('outbound_loan_disbursement', 'outbound_loan_repayment') AND NOT actor_is_custodian THEN
      RAISE EXCEPTION 'public_cash outbound loan mutation requires active comprehensive_director custodian' USING ERRCODE = '42501';
    END IF;
    IF NEW."kind" IN ('outbound_loan_disbursement_reversal', 'outbound_loan_repayment_reversal')
      AND NOT (actor_is_custodian OR actor_is_finance_director) THEN
      RAISE EXCEPTION 'public_cash outbound loan reversal requires active custodian or finance_director' USING ERRCODE = '42501';
    END IF;
  ELSE
    SELECT * INTO company
    FROM public."CompanyEntity" c
    WHERE c."id" = account."companyEntityId"
      AND c."isActive" = true;
    IF company."id" IS NULL THEN
      RAISE EXCEPTION 'outbound loan company account mutation requires an active company entity' USING ERRCODE = '23514';
    END IF;

    SELECT EXISTS (
      SELECT 1
      FROM public."User" actor
      JOIN public."UserPosition" assignment ON assignment."userId" = actor."id" AND assignment."projectId" IS NULL
      JOIN public."Position" position ON position."id" = assignment."positionId" AND position."key" = 'finance_staff'
      WHERE actor."id" = NEW."createdByUserId" AND actor."isActive"
    ) INTO actor_is_finance_staff;

    IF NEW."kind" = 'outbound_loan_disbursement' AND NOT (actor_is_finance_staff OR actor_is_finance_director) THEN
      RAISE EXCEPTION 'company account outbound loan disbursement requires active finance_staff or finance_director' USING ERRCODE = '42501';
    END IF;
    IF NEW."kind" IN ('outbound_loan_disbursement_reversal', 'outbound_loan_repayment', 'outbound_loan_repayment_reversal')
      AND NOT actor_is_finance_director THEN
      RAISE EXCEPTION 'company account outbound loan repayment or reversal requires active finance_director' USING ERRCODE = '42501';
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
    RAISE EXCEPTION 'outbound loan balance mutation requires a current known balance with no pending correction' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public."jg_outbound_loan_balance_predecessor"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "FundAccountBalanceReg_outbound_loan_predecessor" ON public."FundAccountBalanceRegistration";
CREATE TRIGGER "FundAccountBalanceReg_outbound_loan_predecessor"
  BEFORE INSERT ON public."FundAccountBalanceRegistration"
  FOR EACH ROW EXECUTE FUNCTION public."jg_outbound_loan_balance_predecessor"();

-- Deferred conservation guard for outbound_loan_disbursement (approval disbursement OR backfill deduction)
CREATE OR REPLACE FUNCTION public."jg_outbound_loan_disb_deduct_check"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  registration_id TEXT;
  registered public."FundAccountBalanceRegistration";
  prior public."FundAccountBalanceRegistration";
  disb public."OutboundLoanDisbursement";
  backfill public."OutboundLoan";
  rec_amount NUMERIC(24,4);
  rec_account_id TEXT;
  rec_scope_key TEXT;
  rec_channel TEXT;
  rec_company_id TEXT;
  rec_custodian_id TEXT;
  rec_actor_id TEXT;
  rec_occurred_on TEXT;
  rec_anchor_date TEXT;
  rec_evidence TEXT;
  alloc_total NUMERIC(24,4);
  alloc_count INTEGER;
  actor_is_finance_director BOOLEAN := false;
BEGIN
  IF TG_TABLE_NAME = 'FundAccountBalanceRegistration' THEN
    IF NEW."kind" <> 'outbound_loan_disbursement' THEN
      RETURN NULL;
    END IF;
    registration_id := NEW."id";
  ELSIF TG_TABLE_NAME = 'OutboundLoan' THEN
    IF NEW."entryMode" <> 'backfill' OR NEW."openingTreatment" <> 'post_opening_deduct' OR NEW."status" NOT IN ('confirmed', 'reversed') THEN
      RETURN NULL;
    END IF;
    IF NEW."registrationId" IS NULL THEN
      RAISE EXCEPTION 'confirmed post_opening_deduct outbound loan backfill requires registrationId' USING ERRCODE = '23514';
    END IF;
    registration_id := NEW."registrationId";
  ELSIF TG_TABLE_NAME = 'OutboundLoanBackfillSourceAllocation' THEN
    SELECT * INTO STRICT backfill FROM public."OutboundLoan" WHERE "id" = NEW."outboundLoanId";
    IF backfill."entryMode" <> 'backfill'
      OR backfill."openingTreatment" <> 'post_opening_deduct'
      OR backfill."status" NOT IN ('confirmed', 'reversed')
      OR backfill."registrationId" IS NULL THEN
      RAISE EXCEPTION 'outbound loan backfill allocations require confirmed post_opening_deduct backfill record' USING ERRCODE = '23514';
    END IF;
    registration_id := backfill."registrationId";
  ELSIF TG_TABLE_NAME = 'OutboundLoanDisbursement' THEN
    IF NEW."openingTreatment" <> 'post_opening_deduct' OR NEW."status" NOT IN ('confirmed', 'reversed') THEN
      RETURN NULL;
    END IF;
    IF NEW."registrationId" IS NULL THEN
      RAISE EXCEPTION 'post_opening_deduct outbound loan disbursement requires registrationId' USING ERRCODE = '23514';
    END IF;
    registration_id := NEW."registrationId";
  ELSE
    SELECT * INTO STRICT disb FROM public."OutboundLoanDisbursement" WHERE "id" = NEW."disbursementId";
    IF disb."openingTreatment" <> 'post_opening_deduct'
      OR disb."status" NOT IN ('confirmed', 'reversed')
      OR disb."registrationId" IS NULL THEN
      RAISE EXCEPTION 'outbound loan disbursement allocations require post_opening_deduct disbursement record' USING ERRCODE = '23514';
    END IF;
    registration_id := disb."registrationId";
  END IF;

  SELECT * INTO STRICT registered FROM public."FundAccountBalanceRegistration" WHERE "id" = registration_id;
  IF registered."kind" <> 'outbound_loan_disbursement' THEN
    IF TG_TABLE_NAME <> 'FundAccountBalanceRegistration' THEN
      RAISE EXCEPTION 'outbound loan deduction requires outbound_loan_disbursement registration' USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
  END IF;

  SELECT * INTO STRICT prior FROM public."FundAccountBalanceRegistration" WHERE "id" = registered."previousRegistrationId";
  SELECT * INTO disb FROM public."OutboundLoanDisbursement" WHERE "registrationId" = registration_id;
  SELECT * INTO backfill FROM public."OutboundLoan" WHERE "entryMode" = 'backfill' AND "registrationId" = registration_id;

  IF (disb."id" IS NOT NULL) = (backfill."id" IS NOT NULL) THEN
    RAISE EXCEPTION 'outbound_loan_disbursement registration must match exactly one disbursement or backfill record' USING ERRCODE = '23514';
  END IF;

  IF disb."id" IS NOT NULL THEN
    rec_amount := disb."amountYuan";
    rec_account_id := disb."accountId";
    rec_scope_key := disb."scopeKey";
    rec_channel := disb."fundingChannel";
    rec_company_id := disb."companyEntityId";
    rec_custodian_id := disb."custodianUserId";
    rec_actor_id := disb."executedByUserId";
    rec_occurred_on := disb."paidOn";
    rec_anchor_date := disb."anchorAsOfDate";
    rec_evidence := disb."evidenceReference";

    SELECT coalesce(sum("amountYuan"), 0), count(*)::int
    INTO alloc_total, alloc_count
    FROM public."OutboundLoanDisbursementSourceAllocation"
    WHERE "disbursementId" = disb."id";
  ELSE
    rec_amount := backfill."amountYuan";
    rec_account_id := backfill."accountId";
    rec_scope_key := backfill."scopeKey";
    rec_channel := backfill."fundingChannel";
    rec_company_id := backfill."companyEntityId";
    rec_custodian_id := backfill."custodianUserId";
    rec_actor_id := backfill."confirmedByUserId";
    rec_occurred_on := backfill."disbursedOn";
    rec_anchor_date := backfill."anchorAsOfDate";
    rec_evidence := backfill."evidenceReference";

    IF backfill."fundingChannel" = 'company' THEN
      SELECT EXISTS (
        SELECT 1
        FROM public."User" actor
        JOIN public."UserPosition" assignment ON assignment."userId" = actor."id" AND assignment."projectId" IS NULL
        JOIN public."Position" position ON position."id" = assignment."positionId" AND position."key" = 'finance_director'
        WHERE actor."id" = backfill."confirmedByUserId" AND actor."isActive"
      ) INTO actor_is_finance_director;
      IF NOT actor_is_finance_director THEN
        RAISE EXCEPTION 'company account outbound loan backfill deduction requires active finance_director confirmation' USING ERRCODE = '42501';
      END IF;
    END IF;

    SELECT coalesce(sum("amountYuan"), 0), count(*)::int
    INTO alloc_total, alloc_count
    FROM public."OutboundLoanBackfillSourceAllocation"
    WHERE "outboundLoanId" = backfill."id";
  END IF;

  IF rec_channel NOT IN ('public_cash', 'company')
    OR rec_account_id IS DISTINCT FROM registered."accountId"
    OR rec_actor_id IS DISTINCT FROM registered."createdByUserId"
    OR registered."confirmedByUserId" IS DISTINCT FROM registered."createdByUserId"
    OR rec_evidence IS DISTINCT FROM registered."evidenceReference"
    OR rec_occurred_on < prior."asOfDate"
    OR rec_anchor_date IS DISTINCT FROM prior."asOfDate"
    OR registered."asOfDate" IS DISTINCT FROM prior."asOfDate"
    OR registered."balanceYuan" < 0
    OR registered."balanceYuan" <> prior."balanceYuan" - rec_amount
    OR alloc_count < 1
    OR alloc_total <> rec_amount
    OR NOT EXISTS (
      SELECT 1 FROM public."RegisteredFundAccount" account
      WHERE account."id" = rec_account_id
        AND account."scopeKey" = rec_scope_key
        AND account."kind" = rec_channel
        AND account."companyEntityId" IS NOT DISTINCT FROM rec_company_id
        AND (
          (account."kind" = 'public_cash' AND rec_custodian_id = rec_actor_id)
          OR (account."kind" = 'company' AND rec_custodian_id IS NULL)
        )
    ) THEN
    RAISE EXCEPTION 'outbound loan disbursement deduction violates balance or channel conservation' USING ERRCODE = '23514';
  END IF;

  IF disb."id" IS NOT NULL THEN
    IF EXISTS (
      SELECT 1 FROM public."OutboundLoanDisbursementSourceAllocation" alloc
      JOIN public."FundAccountSourceBatch" batch ON batch."id" = alloc."sourceBatchId"
      WHERE alloc."disbursementId" = disb."id"
        AND batch."registrationId" <> prior."id"
    ) OR (SELECT count(*) FROM public."FundAccountSourceBatch" b WHERE b."registrationId" = registered."id") <>
         (SELECT count(*) FROM public."FundAccountSourceBatch" b WHERE b."registrationId" = prior."id")
      OR EXISTS (
        SELECT 1 FROM public."FundAccountSourceBatch" parent
        LEFT JOIN public."OutboundLoanDisbursementSourceAllocation" alloc
          ON alloc."disbursementId" = disb."id" AND alloc."sourceBatchId" = parent."id"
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
      RAISE EXCEPTION 'outbound loan disbursement deduction must conserve every source batch' USING ERRCODE = '23514';
    END IF;
  ELSE
    IF EXISTS (
      SELECT 1 FROM public."OutboundLoanBackfillSourceAllocation" alloc
      JOIN public."FundAccountSourceBatch" batch ON batch."id" = alloc."sourceBatchId"
      WHERE alloc."outboundLoanId" = backfill."id"
        AND batch."registrationId" <> prior."id"
    ) OR (SELECT count(*) FROM public."FundAccountSourceBatch" b WHERE b."registrationId" = registered."id") <>
         (SELECT count(*) FROM public."FundAccountSourceBatch" b WHERE b."registrationId" = prior."id")
      OR EXISTS (
        SELECT 1 FROM public."FundAccountSourceBatch" parent
        LEFT JOIN public."OutboundLoanBackfillSourceAllocation" alloc
          ON alloc."outboundLoanId" = backfill."id" AND alloc."sourceBatchId" = parent."id"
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
      RAISE EXCEPTION 'outbound loan backfill deduction must conserve every source batch' USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public."jg_outbound_loan_disb_deduct_check"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "FundAccountBalanceReg_outbound_loan_disb" ON public."FundAccountBalanceRegistration";
CREATE CONSTRAINT TRIGGER "FundAccountBalanceReg_outbound_loan_disb"
  AFTER INSERT ON public."FundAccountBalanceRegistration"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_outbound_loan_disb_deduct_check"();

DROP TRIGGER IF EXISTS "OutboundLoan_backfill_deduct_check" ON public."OutboundLoan";
CREATE CONSTRAINT TRIGGER "OutboundLoan_backfill_deduct_check"
  AFTER INSERT OR UPDATE OF "status", "registrationId" ON public."OutboundLoan"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_outbound_loan_disb_deduct_check"();

DROP TRIGGER IF EXISTS "OutboundLoanBackfillAlloc_deduct_check" ON public."OutboundLoanBackfillSourceAllocation";
CREATE CONSTRAINT TRIGGER "OutboundLoanBackfillAlloc_deduct_check"
  AFTER INSERT ON public."OutboundLoanBackfillSourceAllocation"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_outbound_loan_disb_deduct_check"();

DROP TRIGGER IF EXISTS "OutboundLoanDisbursement_deduct_check" ON public."OutboundLoanDisbursement";
CREATE CONSTRAINT TRIGGER "OutboundLoanDisbursement_deduct_check"
  AFTER INSERT OR UPDATE OF "status", "registrationId" ON public."OutboundLoanDisbursement"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_outbound_loan_disb_deduct_check"();

DROP TRIGGER IF EXISTS "OutboundLoanDisbAlloc_deduct_check" ON public."OutboundLoanDisbursementSourceAllocation";
CREATE CONSTRAINT TRIGGER "OutboundLoanDisbAlloc_deduct_check"
  AFTER INSERT ON public."OutboundLoanDisbursementSourceAllocation"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_outbound_loan_disb_deduct_check"();

-- Deferred reversal + cross-correction block for outbound_loan_disbursement_reversal
CREATE OR REPLACE FUNCTION public."jg_outbound_loan_disb_reversal_check"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  registration_id TEXT;
  registered public."FundAccountBalanceRegistration";
  prior public."FundAccountBalanceRegistration";
  origin_reg public."FundAccountBalanceRegistration";
  disb public."OutboundLoanDisbursement";
  backfill public."OutboundLoan";
  rec_amount NUMERIC(24,4);
  rec_account_id TEXT;
  rec_origin_reg_id TEXT;
  rec_reverser_id TEXT;
  alloc_count INTEGER;
  mapped_count INTEGER;
  restore_sum NUMERIC(24,4);
BEGIN
  IF TG_TABLE_NAME = 'FundAccountBalanceRegistration' THEN
    IF NEW."kind" <> 'outbound_loan_disbursement_reversal' THEN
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
  IF registered."kind" <> 'outbound_loan_disbursement_reversal' THEN
    IF TG_TABLE_NAME <> 'FundAccountBalanceRegistration' THEN
      RAISE EXCEPTION 'outbound loan disbursement reversal requires outbound_loan_disbursement_reversal registration' USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
  END IF;

  SELECT * INTO STRICT prior FROM public."FundAccountBalanceRegistration" WHERE "id" = registered."previousRegistrationId";
  SELECT * INTO disb FROM public."OutboundLoanDisbursement" WHERE "reversalRegistrationId" = registration_id;
  SELECT * INTO backfill FROM public."OutboundLoan" WHERE "entryMode" = 'backfill' AND "reversalRegistrationId" = registration_id;

  IF (disb."id" IS NOT NULL) = (backfill."id" IS NOT NULL) THEN
    RAISE EXCEPTION 'outbound_loan_disbursement_reversal must match exactly one reversed disbursement or backfill record' USING ERRCODE = '23514';
  END IF;

  IF disb."id" IS NOT NULL THEN
    IF disb."status" <> 'reversed' OR disb."openingTreatment" <> 'post_opening_deduct' OR disb."registrationId" IS NULL THEN
      RAISE EXCEPTION 'outbound loan disbursement reversal requires reversed post_opening_deduct record' USING ERRCODE = '23514';
    END IF;
    rec_amount := disb."amountYuan";
    rec_account_id := disb."accountId";
    rec_origin_reg_id := disb."registrationId";
    rec_reverser_id := disb."reversedByUserId";
  ELSE
    IF backfill."status" <> 'reversed' OR backfill."openingTreatment" <> 'post_opening_deduct' OR backfill."registrationId" IS NULL THEN
      RAISE EXCEPTION 'outbound loan backfill reversal requires reversed post_opening_deduct record' USING ERRCODE = '23514';
    END IF;
    rec_amount := backfill."amountYuan";
    rec_account_id := backfill."accountId";
    rec_origin_reg_id := backfill."registrationId";
    rec_reverser_id := backfill."reversedByUserId";
  END IF;

  IF rec_account_id IS DISTINCT FROM registered."accountId"
    OR rec_reverser_id IS DISTINCT FROM registered."createdByUserId"
    OR registered."confirmedByUserId" IS DISTINCT FROM registered."createdByUserId"
    OR registered."asOfDate" IS DISTINCT FROM prior."asOfDate"
    OR registered."balanceYuan" <> prior."balanceYuan" + rec_amount THEN
    RAISE EXCEPTION 'outbound loan disbursement reversal violates balance conservation' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO STRICT origin_reg FROM public."FundAccountBalanceRegistration" WHERE "id" = rec_origin_reg_id;
  IF EXISTS (
    SELECT 1
    FROM public."FundAccountBalanceRegistration" corr
    WHERE corr."accountId" = rec_account_id
      AND corr."status" = 'confirmed'
      AND corr."kind" = 'correction'
      AND corr."version" > origin_reg."version"
  ) THEN
    RAISE EXCEPTION 'post_opening_deduct outbound loan cannot be reversed after a confirmed balance correction' USING ERRCODE = '23514';
  END IF;

  IF disb."id" IS NOT NULL THEN
    SELECT count(*)::int INTO alloc_count
    FROM public."OutboundLoanDisbursementSourceAllocation"
    WHERE "disbursementId" = disb."id";

    WITH RECURSIVE origin_children AS (
      SELECT alloc."id" AS alloc_id, alloc."amountYuan", child."id" AS origin_child_id
      FROM public."OutboundLoanDisbursementSourceAllocation" alloc
      JOIN public."FundAccountSourceBatch" child
        ON child."registrationId" = origin_reg."id"
       AND child."previousSourceBatchId" = alloc."sourceBatchId"
      WHERE alloc."disbursementId" = disb."id"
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

    IF alloc_count < 1 OR mapped_count <> alloc_count OR restore_sum <> rec_amount THEN
      RAISE EXCEPTION 'outbound loan disbursement reversal cannot resolve source batch lineage' USING ERRCODE = '23514';
    END IF;

    IF (SELECT count(*) FROM public."FundAccountSourceBatch" b WHERE b."registrationId" = registered."id") <>
       (SELECT count(*) FROM public."FundAccountSourceBatch" b WHERE b."registrationId" = prior."id")
      OR EXISTS (
        WITH RECURSIVE origin_children AS (
          SELECT alloc."id" AS alloc_id, alloc."amountYuan", child."id" AS origin_child_id
          FROM public."OutboundLoanDisbursementSourceAllocation" alloc
          JOIN public."FundAccountSourceBatch" child
            ON child."registrationId" = origin_reg."id"
           AND child."previousSourceBatchId" = alloc."sourceBatchId"
          WHERE alloc."disbursementId" = disb."id"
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
      RAISE EXCEPTION 'outbound loan disbursement reversal must restore exact source batch amounts' USING ERRCODE = '23514';
    END IF;
  ELSE
    SELECT count(*)::int INTO alloc_count
    FROM public."OutboundLoanBackfillSourceAllocation"
    WHERE "outboundLoanId" = backfill."id";

    WITH RECURSIVE origin_children AS (
      SELECT alloc."id" AS alloc_id, alloc."amountYuan", child."id" AS origin_child_id
      FROM public."OutboundLoanBackfillSourceAllocation" alloc
      JOIN public."FundAccountSourceBatch" child
        ON child."registrationId" = origin_reg."id"
       AND child."previousSourceBatchId" = alloc."sourceBatchId"
      WHERE alloc."outboundLoanId" = backfill."id"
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

    IF alloc_count < 1 OR mapped_count <> alloc_count OR restore_sum <> rec_amount THEN
      RAISE EXCEPTION 'outbound loan backfill reversal cannot resolve source batch lineage' USING ERRCODE = '23514';
    END IF;

    IF (SELECT count(*) FROM public."FundAccountSourceBatch" b WHERE b."registrationId" = registered."id") <>
       (SELECT count(*) FROM public."FundAccountSourceBatch" b WHERE b."registrationId" = prior."id")
      OR EXISTS (
        WITH RECURSIVE origin_children AS (
          SELECT alloc."id" AS alloc_id, alloc."amountYuan", child."id" AS origin_child_id
          FROM public."OutboundLoanBackfillSourceAllocation" alloc
          JOIN public."FundAccountSourceBatch" child
            ON child."registrationId" = origin_reg."id"
           AND child."previousSourceBatchId" = alloc."sourceBatchId"
          WHERE alloc."outboundLoanId" = backfill."id"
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
      RAISE EXCEPTION 'outbound loan backfill reversal must restore exact source batch amounts' USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public."jg_outbound_loan_disb_reversal_check"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "FundAccountBalanceReg_outbound_loan_disb_rev" ON public."FundAccountBalanceRegistration";
CREATE CONSTRAINT TRIGGER "FundAccountBalanceReg_outbound_loan_disb_rev"
  AFTER INSERT ON public."FundAccountBalanceRegistration"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_outbound_loan_disb_reversal_check"();

DROP TRIGGER IF EXISTS "OutboundLoan_backfill_reversal_check" ON public."OutboundLoan";
CREATE CONSTRAINT TRIGGER "OutboundLoan_backfill_reversal_check"
  AFTER UPDATE OF "reversalRegistrationId", "status" ON public."OutboundLoan"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_outbound_loan_disb_reversal_check"();

DROP TRIGGER IF EXISTS "OutboundLoanDisbursement_reversal_check" ON public."OutboundLoanDisbursement";
CREATE CONSTRAINT TRIGGER "OutboundLoanDisbursement_reversal_check"
  AFTER UPDATE OF "reversalRegistrationId", "status" ON public."OutboundLoanDisbursement"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_outbound_loan_disb_reversal_check"();

-- Deferred conservation guard for outbound_loan_repayment (post_opening_add)
CREATE OR REPLACE FUNCTION public."jg_outbound_loan_repay_add_check"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  registration_id TEXT;
  registered public."FundAccountBalanceRegistration";
  prior public."FundAccountBalanceRegistration";
  rec public."OutboundLoanRepayment";
BEGIN
  IF TG_TABLE_NAME = 'FundAccountBalanceRegistration' THEN
    IF NEW."kind" <> 'outbound_loan_repayment' THEN
      RETURN NULL;
    END IF;
    registration_id := NEW."id";
  ELSE
    IF NEW."openingTreatment" <> 'post_opening_add' OR NEW."status" NOT IN ('confirmed', 'reversed') THEN
      RETURN NULL;
    END IF;
    IF NEW."registrationId" IS NULL OR NEW."sourceBatchId" IS NULL THEN
      RAISE EXCEPTION 'confirmed post_opening_add outbound loan repayment requires registrationId and sourceBatchId' USING ERRCODE = '23514';
    END IF;
    registration_id := NEW."registrationId";
  END IF;

  SELECT * INTO STRICT registered FROM public."FundAccountBalanceRegistration" WHERE "id" = registration_id;
  IF registered."kind" <> 'outbound_loan_repayment' THEN
    IF TG_TABLE_NAME = 'OutboundLoanRepayment' THEN
      RAISE EXCEPTION 'outbound loan repayment requires outbound_loan_repayment registration' USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
  END IF;

  SELECT * INTO STRICT prior FROM public."FundAccountBalanceRegistration" WHERE "id" = registered."previousRegistrationId";
  SELECT * INTO rec FROM public."OutboundLoanRepayment" WHERE "registrationId" = registration_id;
  IF rec."id" IS NULL THEN
    RAISE EXCEPTION 'outbound_loan_repayment registration requires matching OutboundLoanRepayment' USING ERRCODE = '23514';
  END IF;

  IF rec."openingTreatment" <> 'post_opening_add'
    OR rec."status" NOT IN ('confirmed', 'reversed')
    OR rec."receiptChannel" NOT IN ('public_cash', 'company')
    OR rec."accountId" IS DISTINCT FROM registered."accountId"
    OR rec."confirmedByUserId" IS DISTINCT FROM registered."createdByUserId"
    OR registered."confirmedByUserId" IS DISTINCT FROM registered."createdByUserId"
    OR rec."evidenceReference" IS DISTINCT FROM registered."evidenceReference"
    OR rec."receivedOn" < prior."asOfDate"
    OR rec."anchorAsOfDate" IS DISTINCT FROM prior."asOfDate"
    OR registered."asOfDate" IS DISTINCT FROM prior."asOfDate"
    OR registered."balanceYuan" <> prior."balanceYuan" + rec."amountYuan"
    OR NOT EXISTS (
      SELECT 1 FROM public."RegisteredFundAccount" account
      WHERE account."id" = rec."accountId"
        AND account."scopeKey" = rec."scopeKey"
        AND account."kind" = rec."receiptChannel"
        AND account."companyEntityId" IS NOT DISTINCT FROM rec."companyEntityId"
        AND (
          (account."kind" = 'public_cash' AND rec."custodianUserId" = rec."confirmedByUserId")
          OR (account."kind" = 'company' AND rec."custodianUserId" IS NULL)
        )
    )
    OR NOT EXISTS (
      SELECT 1 FROM public."FundAccountSourceBatch" root
      WHERE root."id" = rec."sourceBatchId"
        AND root."registrationId" = registered."id"
        AND root."previousSourceBatchId" IS NULL
        AND root."receivedTransferLineId" IS NULL
        AND root."amountYuan" = rec."amountYuan"
        AND root."sourceStatus" = 'known'
        AND nullif(btrim(root."sourceName"), '') IS NOT NULL
        AND root."projectId" IS NOT DISTINCT FROM rec."projectId"
        AND root."projectStatus" = CASE WHEN rec."projectId" IS NULL THEN 'pending' ELSE 'project' END
    ) THEN
    RAISE EXCEPTION 'outbound loan repayment receipt and source facts violate conservation' USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    (SELECT previous_batch."id", previous_batch."lineNo", previous_batch."amountYuan", previous_batch."sourceStatus", previous_batch."sourceName", previous_batch."projectStatus", previous_batch."projectId"
     FROM public."FundAccountSourceBatch" previous_batch WHERE previous_batch."registrationId" = prior."id"
     EXCEPT ALL
     SELECT next."previousSourceBatchId", next."lineNo", next."amountYuan", next."sourceStatus", next."sourceName", next."projectStatus", next."projectId"
     FROM public."FundAccountSourceBatch" next WHERE next."registrationId" = registered."id" AND next."id" <> rec."sourceBatchId")
    UNION ALL
    (SELECT next."previousSourceBatchId", next."lineNo", next."amountYuan", next."sourceStatus", next."sourceName", next."projectStatus", next."projectId"
     FROM public."FundAccountSourceBatch" next WHERE next."registrationId" = registered."id" AND next."id" <> rec."sourceBatchId"
     EXCEPT ALL
     SELECT previous_batch."id", previous_batch."lineNo", previous_batch."amountYuan", previous_batch."sourceStatus", previous_batch."sourceName", previous_batch."projectStatus", previous_batch."projectId"
     FROM public."FundAccountSourceBatch" previous_batch WHERE previous_batch."registrationId" = prior."id")
  ) THEN
    RAISE EXCEPTION 'outbound loan repayment receipt must carry all previous source rows unchanged' USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public."jg_outbound_loan_repay_add_check"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "FundAccountBalanceReg_outbound_loan_repay" ON public."FundAccountBalanceRegistration";
CREATE CONSTRAINT TRIGGER "FundAccountBalanceReg_outbound_loan_repay"
  AFTER INSERT ON public."FundAccountBalanceRegistration"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_outbound_loan_repay_add_check"();

DROP TRIGGER IF EXISTS "OutboundLoanRepayment_add_check" ON public."OutboundLoanRepayment";
CREATE CONSTRAINT TRIGGER "OutboundLoanRepayment_add_check"
  AFTER INSERT OR UPDATE OF "status", "registrationId", "sourceBatchId" ON public."OutboundLoanRepayment"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_outbound_loan_repay_add_check"();

-- Deferred reversal, source-batch occupancy & cross-correction block for outbound_loan_repayment_reversal
CREATE OR REPLACE FUNCTION public."jg_outbound_loan_repay_rev_check"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  registration_id TEXT;
  registered public."FundAccountBalanceRegistration";
  prior public."FundAccountBalanceRegistration";
  origin_reg public."FundAccountBalanceRegistration";
  rec public."OutboundLoanRepayment";
  descendant_id TEXT;
  descendant_count INTEGER;
  descendant_amount NUMERIC(24,4);
  held_transfer_yuan NUMERIC(24,4);
  legacy_alloc_yuan NUMERIC(24,4);
BEGIN
  IF TG_TABLE_NAME = 'FundAccountBalanceRegistration' THEN
    IF NEW."kind" <> 'outbound_loan_repayment_reversal' THEN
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
  IF registered."kind" <> 'outbound_loan_repayment_reversal' THEN
    IF TG_TABLE_NAME = 'OutboundLoanRepayment' THEN
      RAISE EXCEPTION 'outbound loan repayment reversal requires outbound_loan_repayment_reversal registration' USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
  END IF;

  SELECT * INTO STRICT prior FROM public."FundAccountBalanceRegistration" WHERE "id" = registered."previousRegistrationId";
  SELECT * INTO rec FROM public."OutboundLoanRepayment" WHERE "reversalRegistrationId" = registration_id;
  IF rec."id" IS NULL THEN
    RAISE EXCEPTION 'outbound_loan_repayment_reversal registration requires matching reversed OutboundLoanRepayment' USING ERRCODE = '23514';
  END IF;

  IF rec."status" <> 'reversed'
    OR rec."openingTreatment" <> 'post_opening_add'
    OR rec."registrationId" IS NULL
    OR rec."sourceBatchId" IS NULL
    OR rec."accountId" IS DISTINCT FROM registered."accountId"
    OR rec."reversedByUserId" IS DISTINCT FROM registered."createdByUserId"
    OR registered."confirmedByUserId" IS DISTINCT FROM registered."createdByUserId"
    OR registered."asOfDate" IS DISTINCT FROM prior."asOfDate"
    OR registered."balanceYuan" < 0
    OR registered."balanceYuan" <> prior."balanceYuan" - rec."amountYuan" THEN
    RAISE EXCEPTION 'outbound loan repayment reversal violates balance conservation' USING ERRCODE = '23514';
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
    RAISE EXCEPTION 'post_opening_add outbound loan repayment cannot be reversed after a confirmed balance correction' USING ERRCODE = '23514';
  END IF;

  WITH RECURSIVE descendants("batchId", visited) AS (
    SELECT rec."sourceBatchId", ARRAY[rec."sourceBatchId"]
    UNION ALL
    SELECT child."id", descendants.visited || child."id"
    FROM descendants
    JOIN public."FundAccountSourceBatch" child
      ON child."previousSourceBatchId" = descendants."batchId"
    WHERE NOT child."id" = ANY(descendants.visited)
  )
  SELECT count(*)::int, min(b."id"), min(b."amountYuan")
  INTO descendant_count, descendant_id, descendant_amount
  FROM public."FundAccountSourceBatch" b
  JOIN descendants d ON d."batchId" = b."id"
  WHERE b."registrationId" = prior."id";

  IF descendant_count <> 1 OR descendant_id IS NULL OR descendant_amount < rec."amountYuan" THEN
    RAISE EXCEPTION 'outbound loan repayment batch has insufficient remaining balance for reversal' USING ERRCODE = '23514';
  END IF;

  WITH RECURSIVE lineage("batchId", visited) AS (
    SELECT rec."sourceBatchId", ARRAY[rec."sourceBatchId"]
    UNION ALL
    SELECT child."id", lineage.visited || child."id"
    FROM lineage
    JOIN public."FundAccountSourceBatch" child
      ON child."previousSourceBatchId" = lineage."batchId"
    WHERE NOT child."id" = ANY(lineage.visited)
  )
  SELECT coalesce(sum(line."amountYuan"), 0)
  INTO held_transfer_yuan
  FROM public."RegisteredFundTransferLine" line
  JOIN public."RegisteredFundTransfer" transfer ON transfer."id" = line."transferId"
  JOIN lineage l ON l."batchId" = line."sourceBatchId"
  WHERE transfer."sourceAccountId" = rec."accountId"
    AND transfer."status" IN ('pending_receipt', 'rejected_held');

  WITH RECURSIVE lineage("batchId", visited) AS (
    SELECT rec."sourceBatchId", ARRAY[rec."sourceBatchId"]
    UNION ALL
    SELECT child."id", lineage.visited || child."id"
    FROM lineage
    JOIN public."FundAccountSourceBatch" child
      ON child."previousSourceBatchId" = lineage."batchId"
    WHERE NOT child."id" = ANY(lineage.visited)
  )
  SELECT coalesce(sum(alloc."amountCents"), 0)::numeric / 100
  INTO legacy_alloc_yuan
  FROM public."RegisteredFundPaymentAllocation" alloc
  JOIN lineage l ON l."batchId" = alloc."sourceBatchId"
  WHERE alloc."accountId" = rec."accountId"
    AND NOT (alloc."executionId" = ANY(coalesce(prior."coveredExecutionIds", ARRAY[]::TEXT[])));

  IF descendant_amount - held_transfer_yuan - legacy_alloc_yuan < rec."amountYuan" THEN
    RAISE EXCEPTION 'outbound loan repayment batch is partially consumed by payments or held transfers' USING ERRCODE = '23514';
  END IF;

  IF (SELECT count(*) FROM public."FundAccountSourceBatch" b WHERE b."registrationId" = registered."id")
    <> (SELECT count(*) FROM public."FundAccountSourceBatch" b WHERE b."registrationId" = prior."id")
    OR EXISTS (
      SELECT 1 FROM public."FundAccountSourceBatch" parent
      LEFT JOIN LATERAL (
        SELECT count(*) AS matches FROM public."FundAccountSourceBatch" child
        WHERE child."registrationId" = registered."id"
          AND child."previousSourceBatchId" = parent."id"
          AND child."lineNo" = parent."lineNo"
          AND child."sourceStatus" = parent."sourceStatus"
          AND child."sourceName" IS NOT DISTINCT FROM parent."sourceName"
          AND child."projectStatus" = parent."projectStatus"
          AND child."projectId" IS NOT DISTINCT FROM parent."projectId"
          AND child."amountYuan" = CASE
            WHEN parent."id" = descendant_id THEN parent."amountYuan" - rec."amountYuan"
            ELSE parent."amountYuan"
          END
          AND child."amountYuan" >= 0
      ) children ON true
      WHERE parent."registrationId" = prior."id" AND children.matches <> 1
    ) THEN
    RAISE EXCEPTION 'outbound loan repayment reversal must debit only its own source batch and preserve all other rows' USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public."jg_outbound_loan_repay_rev_check"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "FundAccountBalanceReg_outbound_loan_repay_rev" ON public."FundAccountBalanceRegistration";
CREATE CONSTRAINT TRIGGER "FundAccountBalanceReg_outbound_loan_repay_rev"
  AFTER INSERT ON public."FundAccountBalanceRegistration"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_outbound_loan_repay_rev_check"();

DROP TRIGGER IF EXISTS "OutboundLoanRepayment_reversal_check" ON public."OutboundLoanRepayment";
CREATE CONSTRAINT TRIGGER "OutboundLoanRepayment_reversal_check"
  AFTER UPDATE OF "reversalRegistrationId", "status" ON public."OutboundLoanRepayment"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_outbound_loan_repay_rev_check"();

-- =============================================================================
-- 4. Approval Disbursement Cap/Sync, Three-State Date Guards & Immutability Triggers
-- =============================================================================
CREATE OR REPLACE FUNCTION public."jg_outbound_loan_disb_cap_check"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  loan_id TEXT;
  loan public."OutboundLoan";
  total_rows INTEGER;
  confirmed_sum NUMERIC(24,4);
BEGIN
  IF TG_TABLE_NAME = 'OutboundLoan' THEN
    loan_id := NEW."id";
  ELSE
    loan_id := NEW."outboundLoanId";
  END IF;

  SELECT * INTO STRICT loan FROM public."OutboundLoan" WHERE "id" = loan_id;

  SELECT count(*)::int,
         coalesce(sum(CASE WHEN d."status" = 'confirmed' THEN d."amountYuan" ELSE 0 END), 0)
  INTO total_rows, confirmed_sum
  FROM public."OutboundLoanDisbursement" d
  WHERE d."outboundLoanId" = loan."id";

  IF loan."entryMode" = 'backfill' THEN
    IF total_rows > 0 OR loan."disbursedYuan" <> 0 THEN
      RAISE EXCEPTION 'backfill outbound loan cannot have OutboundLoanDisbursement rows' USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
  END IF;

  IF loan."approvedAt" IS NULL THEN
    IF total_rows > 0 OR loan."disbursedYuan" <> 0 THEN
      RAISE EXCEPTION 'unapproved outbound loan cannot have disbursement rows' USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
  END IF;

  IF confirmed_sum > loan."amountYuan"
    OR loan."disbursedYuan" <> confirmed_sum
    OR (confirmed_sum = 0 AND loan."status" <> 'approved_pending_disbursement')
    OR (confirmed_sum > 0 AND confirmed_sum < loan."amountYuan" AND loan."status" <> 'partially_disbursed')
    OR (confirmed_sum = loan."amountYuan" AND loan."status" <> 'disbursed') THEN
    RAISE EXCEPTION 'outbound loan disbursed amount or status violates approved principal cap' USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public."jg_outbound_loan_disb_cap_check"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "OutboundLoan_disb_cap_check" ON public."OutboundLoan";
CREATE CONSTRAINT TRIGGER "OutboundLoan_disb_cap_check"
  AFTER INSERT OR UPDATE OF "status", "disbursedYuan", "amountYuan", "approvedAt" ON public."OutboundLoan"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_outbound_loan_disb_cap_check"();

DROP TRIGGER IF EXISTS "OutboundLoanDisbursement_cap_check" ON public."OutboundLoanDisbursement";
CREATE CONSTRAINT TRIGGER "OutboundLoanDisbursement_cap_check"
  AFTER INSERT OR UPDATE OF "status", "amountYuan", "outboundLoanId" ON public."OutboundLoanDisbursement"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_outbound_loan_disb_cap_check"();

-- Three-state date guard on OutboundLoan (backfill mode)
CREATE OR REPLACE FUNCTION public."jg_outbound_loan_date_guard"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW."entryMode" = 'backfill' AND NEW."fundingChannel" IN ('public_cash', 'company') THEN
    IF NEW."openingTreatment" = 'post_opening_deduct' AND NEW."disbursedOn" < NEW."anchorAsOfDate" THEN
      RAISE EXCEPTION 'post_opening_deduct outbound loan backfill date cannot precede anchorAsOfDate' USING ERRCODE = '23514';
    END IF;
    IF NEW."openingTreatment" = 'included_in_opening' AND NEW."disbursedOn" > NEW."anchorAsOfDate" THEN
      RAISE EXCEPTION 'included_in_opening outbound loan backfill date cannot exceed anchorAsOfDate' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public."jg_outbound_loan_date_guard"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "OutboundLoan_date_guard" ON public."OutboundLoan";
CREATE TRIGGER "OutboundLoan_date_guard"
  BEFORE INSERT OR UPDATE OF "disbursedOn", "openingTreatment", "anchorAsOfDate", "fundingChannel"
  ON public."OutboundLoan"
  FOR EACH ROW EXECUTE FUNCTION public."jg_outbound_loan_date_guard"();

-- Three-state date guard on OutboundLoanDisbursement
CREATE OR REPLACE FUNCTION public."jg_outbound_loan_disb_date_guard"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW."openingTreatment" = 'post_opening_deduct' AND NEW."paidOn" < NEW."anchorAsOfDate" THEN
    RAISE EXCEPTION 'post_opening_deduct outbound loan disbursement date cannot precede anchorAsOfDate' USING ERRCODE = '23514';
  END IF;
  IF NEW."openingTreatment" = 'included_in_opening' AND NEW."paidOn" > NEW."anchorAsOfDate" THEN
    RAISE EXCEPTION 'included_in_opening outbound loan disbursement date cannot exceed anchorAsOfDate' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public."jg_outbound_loan_disb_date_guard"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "OutboundLoanDisbursement_date_guard" ON public."OutboundLoanDisbursement";
CREATE TRIGGER "OutboundLoanDisbursement_date_guard"
  BEFORE INSERT OR UPDATE OF "paidOn", "openingTreatment", "anchorAsOfDate"
  ON public."OutboundLoanDisbursement"
  FOR EACH ROW EXECUTE FUNCTION public."jg_outbound_loan_disb_date_guard"();

-- Three-state date guard on OutboundLoanRepayment
CREATE OR REPLACE FUNCTION public."jg_outbound_loan_repay_date_guard"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW."receiptChannel" IN ('public_cash', 'company') THEN
    IF NEW."openingTreatment" = 'post_opening_add' AND NEW."receivedOn" < NEW."anchorAsOfDate" THEN
      RAISE EXCEPTION 'post_opening_add outbound loan repayment date cannot precede anchorAsOfDate' USING ERRCODE = '23514';
    END IF;
    IF NEW."openingTreatment" = 'included_in_opening' AND NEW."receivedOn" > NEW."anchorAsOfDate" THEN
      RAISE EXCEPTION 'included_in_opening outbound loan repayment date cannot exceed anchorAsOfDate' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public."jg_outbound_loan_repay_date_guard"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "OutboundLoanRepayment_date_guard" ON public."OutboundLoanRepayment";
CREATE TRIGGER "OutboundLoanRepayment_date_guard"
  BEFORE INSERT OR UPDATE OF "receivedOn", "openingTreatment", "anchorAsOfDate", "receiptChannel"
  ON public."OutboundLoanRepayment"
  FOR EACH ROW EXECUTE FUNCTION public."jg_outbound_loan_repay_date_guard"();

-- Lifecycle & 5-state immutability guard on OutboundLoan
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
      ELSE
        RAISE EXCEPTION 'pending_review outbound loan backfill can only be confirmed or returned' USING ERRCODE = '23514';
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
    -- approval mode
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
      ELSIF NEW."status" = 'withdrawn' THEN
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

DROP TRIGGER IF EXISTS "OutboundLoan_immutable" ON public."OutboundLoan";
CREATE TRIGGER "OutboundLoan_immutable"
  BEFORE UPDATE OR DELETE ON public."OutboundLoan"
  FOR EACH ROW EXECUTE FUNCTION public."jg_outbound_loan_immutable"();

-- Immutability guard on OutboundLoanDisbursement (allows one-time voucher post-upload & confirmed -> reversed)
CREATE OR REPLACE FUNCTION public."jg_outbound_loan_disb_immutable"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'outbound loan disbursement records cannot be deleted' USING ERRCODE = '23514';
  END IF;
  IF OLD."status" = 'reversed' THEN
    RAISE EXCEPTION 'reversed outbound loan disbursement record is permanently immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD."status" = 'confirmed' THEN
    IF NEW."status" = 'confirmed' THEN
      IF OLD."voucherFileId" IS NOT NULL OR NEW."voucherFileId" IS NULL THEN
        RAISE EXCEPTION 'confirmed outbound loan disbursement only permits one-time voucher post-upload' USING ERRCODE = '23514';
      END IF;
      IF (to_jsonb(NEW) - ARRAY['voucherFileId', 'voucherUploadedAt', 'voucherUploadedByUserId', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['voucherFileId', 'voucherUploadedAt', 'voucherUploadedByUserId', 'updatedAt']) THEN
        RAISE EXCEPTION 'confirmed outbound loan disbursement core facts are immutable during voucher upload' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status" = 'reversed' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'reversedAt', 'reversedByUserId', 'reversalReason', 'reversalRegistrationId', 'reversalIdempotencyKey', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'reversedAt', 'reversedByUserId', 'reversalReason', 'reversalRegistrationId', 'reversalIdempotencyKey', 'updatedAt']) THEN
        RAISE EXCEPTION 'confirmed outbound loan disbursement core facts are immutable during reversal' USING ERRCODE = '23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'confirmed outbound loan disbursement can only transition to reversed' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public."jg_outbound_loan_disb_immutable"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "OutboundLoanDisbursement_immutable" ON public."OutboundLoanDisbursement";
CREATE TRIGGER "OutboundLoanDisbursement_immutable"
  BEFORE UPDATE OR DELETE ON public."OutboundLoanDisbursement"
  FOR EACH ROW EXECUTE FUNCTION public."jg_outbound_loan_disb_immutable"();

-- Source allocation immutability guards
CREATE OR REPLACE FUNCTION public."jg_outbound_loan_disb_alloc_immutable"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'outbound loan disbursement source allocations are immutable' USING ERRCODE = '23514';
END;
$$;

REVOKE ALL ON FUNCTION public."jg_outbound_loan_disb_alloc_immutable"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "OutboundLoanDisbAlloc_immutable" ON public."OutboundLoanDisbursementSourceAllocation";
CREATE TRIGGER "OutboundLoanDisbAlloc_immutable"
  BEFORE UPDATE OR DELETE ON public."OutboundLoanDisbursementSourceAllocation"
  FOR EACH ROW EXECUTE FUNCTION public."jg_outbound_loan_disb_alloc_immutable"();

CREATE OR REPLACE FUNCTION public."jg_outbound_loan_backfill_alloc_immutable"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'outbound loan backfill source allocations are immutable' USING ERRCODE = '23514';
END;
$$;

REVOKE ALL ON FUNCTION public."jg_outbound_loan_backfill_alloc_immutable"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "OutboundLoanBackfillAlloc_immutable" ON public."OutboundLoanBackfillSourceAllocation";
CREATE TRIGGER "OutboundLoanBackfillAlloc_immutable"
  BEFORE UPDATE OR DELETE ON public."OutboundLoanBackfillSourceAllocation"
  FOR EACH ROW EXECUTE FUNCTION public."jg_outbound_loan_backfill_alloc_immutable"();

-- 5-state immutability guard on OutboundLoanRepayment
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
    ELSE
      RAISE EXCEPTION 'pending_review outbound loan repayment can only be confirmed or returned' USING ERRCODE = '23514';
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

DROP TRIGGER IF EXISTS "OutboundLoanRepayment_immutable" ON public."OutboundLoanRepayment";
CREATE TRIGGER "OutboundLoanRepayment_immutable"
  BEFORE UPDATE OR DELETE ON public."OutboundLoanRepayment"
  FOR EACH ROW EXECUTE FUNCTION public."jg_outbound_loan_repay_immutable"();

-- =============================================================================
-- 5. Independent jg_efb_* Cross-Table Private File Guards (10-table + batch + public cash procs)
--    Strictly does NOT modify sealed jg_file_business_binding_columns() or FileObject triggers.
-- =============================================================================
CREATE OR REPLACE FUNCTION public.jg_guard_outbound_loan_evidence()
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
    RAISE EXCEPTION '对外出借单据仅允许绑定在库有效凭证文件' USING ERRCODE = '23514';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public."FileObject" r WHERE r."supersedesFileObjectId" = fid
  ) THEN
    RAISE EXCEPTION '该文件已接入文件替换链，不能绑定至对外出借单据'
      USING ERRCODE = '23505', CONSTRAINT = 'exclusive_file_business_binding_guard';
  END IF;
  IF public.jg_has_exclusive_file_business_binding(fid)
    OR EXISTS (SELECT 1 FROM public."OutboundLoan" x WHERE x."evidenceFileId" = fid AND x."id" <> NEW."id")
    OR EXISTS (SELECT 1 FROM public."OutboundLoanDisbursement" x WHERE x."voucherFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."OutboundLoanRepayment" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."BankFeeRegistration" x WHERE x."evidenceFileId" = fid)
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

REVOKE ALL ON FUNCTION public.jg_guard_outbound_loan_evidence() FROM PUBLIC;

DROP TRIGGER IF EXISTS jg_efb_outbound_loan_evidence ON public."OutboundLoan";
CREATE TRIGGER jg_efb_outbound_loan_evidence
  BEFORE INSERT OR UPDATE OF "evidenceFileId" ON public."OutboundLoan"
  FOR EACH ROW EXECUTE FUNCTION public.jg_guard_outbound_loan_evidence();

CREATE OR REPLACE FUNCTION public.jg_guard_outbound_loan_disb_voucher()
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
    RAISE EXCEPTION '对外出借放款实付仅允许绑定在库有效回单文件' USING ERRCODE = '23514';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public."FileObject" r WHERE r."supersedesFileObjectId" = fid
  ) THEN
    RAISE EXCEPTION '该文件已接入文件替换链，不能绑定至对外出借放款单据'
      USING ERRCODE = '23505', CONSTRAINT = 'exclusive_file_business_binding_guard';
  END IF;
  IF public.jg_has_exclusive_file_business_binding(fid)
    OR EXISTS (SELECT 1 FROM public."OutboundLoanDisbursement" x WHERE x."voucherFileId" = fid AND x."id" <> NEW."id")
    OR EXISTS (SELECT 1 FROM public."OutboundLoan" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."OutboundLoanRepayment" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."BankFeeRegistration" x WHERE x."evidenceFileId" = fid)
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

REVOKE ALL ON FUNCTION public.jg_guard_outbound_loan_disb_voucher() FROM PUBLIC;

DROP TRIGGER IF EXISTS jg_efb_outbound_loan_disb_voucher ON public."OutboundLoanDisbursement";
CREATE TRIGGER jg_efb_outbound_loan_disb_voucher
  BEFORE INSERT OR UPDATE OF "voucherFileId" ON public."OutboundLoanDisbursement"
  FOR EACH ROW EXECUTE FUNCTION public.jg_guard_outbound_loan_disb_voucher();

CREATE OR REPLACE FUNCTION public.jg_guard_outbound_loan_repay_evidence()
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
    RAISE EXCEPTION '收回出借本金登记仅允许绑定在库有效凭证文件' USING ERRCODE = '23514';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public."FileObject" r WHERE r."supersedesFileObjectId" = fid
  ) THEN
    RAISE EXCEPTION '该文件已接入文件替换链，不能绑定至收回出借本金单据'
      USING ERRCODE = '23505', CONSTRAINT = 'exclusive_file_business_binding_guard';
  END IF;
  IF public.jg_has_exclusive_file_business_binding(fid)
    OR EXISTS (SELECT 1 FROM public."OutboundLoanRepayment" x WHERE x."evidenceFileId" = fid AND x."id" <> NEW."id")
    OR EXISTS (SELECT 1 FROM public."OutboundLoan" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."OutboundLoanDisbursement" x WHERE x."voucherFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."BankFeeRegistration" x WHERE x."evidenceFileId" = fid)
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

REVOKE ALL ON FUNCTION public.jg_guard_outbound_loan_repay_evidence() FROM PUBLIC;

DROP TRIGGER IF EXISTS jg_efb_outbound_loan_repay_evidence ON public."OutboundLoanRepayment";
CREATE TRIGGER jg_efb_outbound_loan_repay_evidence
  BEFORE INSERT OR UPDATE OF "evidenceFileId" ON public."OutboundLoanRepayment"
  FOR EACH ROW EXECUTE FUNCTION public.jg_guard_outbound_loan_repay_evidence();

-- Upgrade all existing #398 independent guards to cross-check OutboundLoan, OutboundLoanDisbursement, OutboundLoanRepayment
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
    OR EXISTS (SELECT 1 FROM public."OutboundLoan" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."OutboundLoanDisbursement" x WHERE x."voucherFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."OutboundLoanRepayment" x WHERE x."evidenceFileId" = fid)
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
    OR EXISTS (SELECT 1 FROM public."OutboundLoan" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."OutboundLoanDisbursement" x WHERE x."voucherFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."OutboundLoanRepayment" x WHERE x."evidenceFileId" = fid)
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
    OR EXISTS (SELECT 1 FROM public."OutboundLoan" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."OutboundLoanDisbursement" x WHERE x."voucherFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."OutboundLoanRepayment" x WHERE x."evidenceFileId" = fid)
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
    OR EXISTS (SELECT 1 FROM public."OutboundLoan" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."OutboundLoanDisbursement" x WHERE x."voucherFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."OutboundLoanRepayment" x WHERE x."evidenceFileId" = fid)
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
      OR EXISTS (SELECT 1 FROM public."OutboundLoan" x WHERE x."evidenceFileId" = fid)
      OR EXISTS (SELECT 1 FROM public."OutboundLoanDisbursement" x WHERE x."voucherFileId" = fid)
      OR EXISTS (SELECT 1 FROM public."OutboundLoanRepayment" x WHERE x."evidenceFileId" = fid)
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
    OR EXISTS (SELECT 1 FROM public."OutboundLoan" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."OutboundLoanDisbursement" x WHERE x."voucherFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."OutboundLoanRepayment" x WHERE x."evidenceFileId" = fid)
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
    OR EXISTS (SELECT 1 FROM public."OutboundLoan" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."OutboundLoanDisbursement" x WHERE x."voucherFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."OutboundLoanRepayment" x WHERE x."evidenceFileId" = fid)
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
    OR EXISTS (SELECT 1 FROM public."OutboundLoan" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."OutboundLoanDisbursement" x WHERE x."voucherFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."OutboundLoanRepayment" x WHERE x."evidenceFileId" = fid)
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
    OR EXISTS (SELECT FROM public."OutboundLoan" x WHERE x."evidenceFileId" = p_file)
    OR EXISTS (SELECT FROM public."OutboundLoanDisbursement" x WHERE x."voucherFileId" = p_file)
    OR EXISTS (SELECT FROM public."OutboundLoanRepayment" x WHERE x."evidenceFileId" = p_file)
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
    OR EXISTS (SELECT FROM public."OutboundLoan" x WHERE x."evidenceFileId" = p_file)
    OR EXISTS (SELECT FROM public."OutboundLoanDisbursement" x WHERE x."voucherFileId" = p_file)
    OR EXISTS (SELECT FROM public."OutboundLoanRepayment" x WHERE x."evidenceFileId" = p_file)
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
-- 6. Least-privilege runtime & backup grants
-- =============================================================================
DO $$
DECLARE
  runtime_oid REGROLE := to_regrole('jiangkong_runtime');
  backup_oid REGROLE := to_regrole('jiangkong_backup_reader');
BEGIN
  IF runtime_oid IS NOT NULL THEN
    REVOKE ALL ON TABLE public."OutboundLoan" FROM jiangkong_runtime;
    REVOKE ALL ON TABLE public."OutboundLoanDisbursement" FROM jiangkong_runtime;
    REVOKE ALL ON TABLE public."OutboundLoanDisbursementSourceAllocation" FROM jiangkong_runtime;
    REVOKE ALL ON TABLE public."OutboundLoanBackfillSourceAllocation" FROM jiangkong_runtime;
    REVOKE ALL ON TABLE public."OutboundLoanRepayment" FROM jiangkong_runtime;

    GRANT SELECT, INSERT, UPDATE ON TABLE public."OutboundLoan" TO jiangkong_runtime;
    GRANT SELECT, INSERT, UPDATE ON TABLE public."OutboundLoanDisbursement" TO jiangkong_runtime;
    GRANT SELECT, INSERT, UPDATE ON TABLE public."OutboundLoanDisbursementSourceAllocation" TO jiangkong_runtime;
    GRANT SELECT, INSERT, UPDATE ON TABLE public."OutboundLoanBackfillSourceAllocation" TO jiangkong_runtime;
    GRANT SELECT, INSERT, UPDATE ON TABLE public."OutboundLoanRepayment" TO jiangkong_runtime;

    IF pg_catalog.has_table_privilege(runtime_oid, 'public."OutboundLoan"', 'DELETE')
      OR pg_catalog.has_table_privilege(runtime_oid, 'public."OutboundLoanDisbursement"', 'DELETE')
      OR pg_catalog.has_table_privilege(runtime_oid, 'public."OutboundLoanDisbursementSourceAllocation"', 'DELETE')
      OR pg_catalog.has_table_privilege(runtime_oid, 'public."OutboundLoanBackfillSourceAllocation"', 'DELETE')
      OR pg_catalog.has_table_privilege(runtime_oid, 'public."OutboundLoanRepayment"', 'DELETE') THEN
      RAISE EXCEPTION 'jiangkong_runtime must NOT hold DELETE privilege on outbound loan tables';
    END IF;
  END IF;

  IF backup_oid IS NOT NULL THEN
    REVOKE ALL ON TABLE public."OutboundLoan" FROM jiangkong_backup_reader;
    REVOKE ALL ON TABLE public."OutboundLoanDisbursement" FROM jiangkong_backup_reader;
    REVOKE ALL ON TABLE public."OutboundLoanDisbursementSourceAllocation" FROM jiangkong_backup_reader;
    REVOKE ALL ON TABLE public."OutboundLoanBackfillSourceAllocation" FROM jiangkong_backup_reader;
    REVOKE ALL ON TABLE public."OutboundLoanRepayment" FROM jiangkong_backup_reader;

    GRANT SELECT ON TABLE public."OutboundLoan" TO jiangkong_backup_reader;
    GRANT SELECT ON TABLE public."OutboundLoanDisbursement" TO jiangkong_backup_reader;
    GRANT SELECT ON TABLE public."OutboundLoanDisbursementSourceAllocation" TO jiangkong_backup_reader;
    GRANT SELECT ON TABLE public."OutboundLoanBackfillSourceAllocation" TO jiangkong_backup_reader;
    GRANT SELECT ON TABLE public."OutboundLoanRepayment" TO jiangkong_backup_reader;
  END IF;
END
$$;

COMMIT;
