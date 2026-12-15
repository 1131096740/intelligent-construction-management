-- Migration #400: Outbound Loan Linkages (Contract Offset, Write-Off) & Bilateral Offset (Batch 2)
-- Strictly follows #399 (20261215150000_outbound_loan_core_and_repayment).
--
-- Scope:
--   1. Create 4 Batch-2 tables (leaving PaymentExecution table DDL & PaymentExecution_amount_positive_check
--      100% untouched; PaymentExecution.amountCents = cashPaidCents + offsetAmountCents > 0):
--        - PaymentExecutionOutboundLoanOffset (1:1 contract payment offset header, cash + offset split)
--        - PaymentExecutionOutboundLoanOffsetSlice (immutable FIFO cross-pocket slice snapshot)
--        - OutboundLoanWriteOff (bad-debt write-off approval & operating ledger linkage)
--        - LoanBilateralOffsetRecord (5-state explicit bilateral offset between inbound & outbound pools)
--   2. Extend InterEntityRelationshipEntry (add outbound_loan_offset & outbound_loan_offset_reversal kinds
--      without altering sealed registered-payment proofs or legacy trigger function bodies) and extend
--      OperatingFact_fact_kind_check ('outbound_loan_write_off') &
--      OperatingImpactEntry_cost_category_check ('bad_debt_loss')
--   3. Deploy immutability, conservation, origin-validation, Shanghai future-date guard, and bilateral cap triggers
--   4. Upgrade jg_registered_principal_return_application_check() to include confirmed LoanBilateralOffsetRecord
--      in the inbound contributor reduction pool
--   5. Deploy 3 new independent jg_efb_* cross-table private file guards and symmetrically upgrade all 13
--      existing independent guards (+ ExpenseClaimPaymentBatch & 2 public cash procs) WITHOUT touching
--      SHA-256 sealed jg_file_business_binding_columns() or FileObject triggers
--   6. Least-privilege grants for jiangkong_runtime (SELECT, INSERT, UPDATE only; NO DELETE)
--      and jiangkong_backup_reader (SELECT only)

BEGIN;

-- =============================================================================
-- 1. Batch-2 Core Tables
-- =============================================================================
CREATE TABLE public."PaymentExecutionOutboundLoanOffset" (
  "id"                       TEXT PRIMARY KEY,
  "code"                     TEXT NOT NULL,
  "paymentExecutionId"       TEXT NOT NULL,
  "paymentRequestId"         TEXT NOT NULL,
  "projectId"                TEXT NOT NULL,
  "debtorCompanyEntityId"    TEXT NOT NULL,
  "counterpartyKey"          TEXT NOT NULL,
  "borrowerKind"             TEXT NOT NULL,
  "borrowerNameSnapshot"     TEXT NOT NULL,
  "borrowerBusinessPartyId"  TEXT,
  "borrowerUserId"           TEXT,
  "cashPaidCents"            BIGINT NOT NULL,
  "offsetAmountCents"        BIGINT NOT NULL,
  "offsetAmountYuan"         NUMERIC(24,4) NOT NULL,
  "isCrossParty"             BOOLEAN NOT NULL DEFAULT false,
  "offsetNote"               TEXT NOT NULL,
  "crossPartyBasis"          TEXT,
  "crossPartyEvidenceFileId" TEXT,
  "status"                   TEXT NOT NULL,
  "confirmedByUserId"        TEXT NOT NULL,
  "confirmedAt"              TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "reversedByUserId"         TEXT,
  "reversedAt"               TIMESTAMP(3),
  "reversalReason"           TEXT,
  "reversalIdempotencyKey"   TEXT,
  "idempotencyKey"           TEXT NOT NULL,
  "payloadFingerprint"       TEXT NOT NULL,
  "createdAt"                TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"                TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "PaymentExecOutboundLoanOffset_code_key" UNIQUE ("code"),
  CONSTRAINT "PaymentExecOutboundLoanOffset_execId_key" UNIQUE ("paymentExecutionId"),
  CONSTRAINT "PaymentExecOutboundLoanOffset_evidenceFileId_key" UNIQUE ("crossPartyEvidenceFileId"),
  CONSTRAINT "PaymentExecOutboundLoanOffset_revIdemKey_key" UNIQUE ("reversalIdempotencyKey"),
  CONSTRAINT "PaymentExecOutboundLoanOffset_idemKey_key" UNIQUE ("idempotencyKey"),

  CONSTRAINT "PaymentExecLoanOffset_execId_fkey"
    FOREIGN KEY ("paymentExecutionId") REFERENCES public."PaymentExecution"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "PaymentExecLoanOffset_reqId_fkey"
    FOREIGN KEY ("paymentRequestId") REFERENCES public."PaymentRequest"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "PaymentExecLoanOffset_projectId_fkey"
    FOREIGN KEY ("projectId") REFERENCES public."Project"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "PaymentExecLoanOffset_debtorCompany_fkey"
    FOREIGN KEY ("debtorCompanyEntityId") REFERENCES public."CompanyEntity"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "PaymentExecLoanOffset_borrowerParty_fkey"
    FOREIGN KEY ("borrowerBusinessPartyId") REFERENCES public."BusinessParty"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "PaymentExecLoanOffset_borrowerUser_fkey"
    FOREIGN KEY ("borrowerUserId") REFERENCES public."User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "PaymentExecLoanOffset_evidenceFile_fkey"
    FOREIGN KEY ("crossPartyEvidenceFileId") REFERENCES public."FileObject"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "PaymentExecLoanOffset_confirmedBy_fkey"
    FOREIGN KEY ("confirmedByUserId") REFERENCES public."User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "PaymentExecLoanOffset_reversedBy_fkey"
    FOREIGN KEY ("reversedByUserId") REFERENCES public."User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,

  CONSTRAINT "PaymentExecLoanOffset_amount_chk" CHECK (
    "cashPaidCents" >= 0
    AND "offsetAmountCents" > 0
    AND "offsetAmountYuan" > 0
    AND "offsetAmountYuan" <> 'NaN'::numeric
    AND ("offsetAmountYuan" * 100)::numeric = "offsetAmountCents"::numeric
  ),
  CONSTRAINT "PaymentExecLoanOffset_borrower_chk" CHECK (
    "borrowerKind" IN ('construction_enterprise', 'person', 'other')
    AND nullif(btrim("counterpartyKey"), '') IS NOT NULL
    AND nullif(btrim("borrowerNameSnapshot"), '') IS NOT NULL
    AND NOT ("counterpartyKey" LIKE 'company:%')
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
  CONSTRAINT "PaymentExecLoanOffset_cross_party_chk" CHECK (
    ("isCrossParty" = false AND "crossPartyBasis" IS NULL AND "crossPartyEvidenceFileId" IS NULL)
    OR ("isCrossParty" = true AND nullif(btrim("crossPartyBasis"), '') IS NOT NULL)
  ),
  CONSTRAINT "PaymentExecLoanOffset_note_chk" CHECK (
    nullif(btrim("offsetNote"), '') IS NOT NULL
    AND "payloadFingerprint" ~ '^[0-9a-f]{64}$'
  ),
  CONSTRAINT "PaymentExecLoanOffset_status_tuple_chk" CHECK (
    (
      "status" = 'confirmed'
      AND "reversedByUserId" IS NULL
      AND "reversedAt" IS NULL
      AND "reversalReason" IS NULL
      AND "reversalIdempotencyKey" IS NULL
    ) OR (
      "status" = 'reversed'
      AND "reversedByUserId" IS NOT NULL
      AND "reversedAt" IS NOT NULL
      AND nullif(btrim("reversalReason"), '') IS NOT NULL
      AND nullif(btrim("reversalIdempotencyKey"), '') IS NOT NULL
    )
  )
);

CREATE INDEX "PaymentExecLoanOffset_cp_status_idx"
  ON public."PaymentExecutionOutboundLoanOffset"("counterpartyKey", "status");
CREATE INDEX "PaymentExecLoanOffset_req_status_idx"
  ON public."PaymentExecutionOutboundLoanOffset"("paymentRequestId", "status");
CREATE INDEX "PaymentExecLoanOffset_proj_status_idx"
  ON public."PaymentExecutionOutboundLoanOffset"("projectId", "status");
CREATE INDEX "PaymentExecLoanOffset_debtor_status_idx"
  ON public."PaymentExecutionOutboundLoanOffset"("debtorCompanyEntityId", "status");

REVOKE ALL ON TABLE public."PaymentExecutionOutboundLoanOffset" FROM PUBLIC;

CREATE TABLE public."PaymentExecutionOutboundLoanOffsetSlice" (
  "id"                         TEXT PRIMARY KEY,
  "offsetId"                   TEXT NOT NULL,
  "sliceOrder"                 INTEGER NOT NULL,
  "originKind"                 TEXT NOT NULL,
  "outboundLoanId"             TEXT NOT NULL,
  "outboundLoanDisbursementId" TEXT,
  "fundingChannel"             TEXT NOT NULL,
  "sourceCompanyEntityId"      TEXT,
  "sliceAmountYuan"            NUMERIC(24,4) NOT NULL,
  "sliceAmountCents"           BIGINT NOT NULL,
  "interEntityEntryId"         TEXT,
  "createdAt"                  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "PaymentExecLoanOffsetSlice_offset_order_key" UNIQUE ("offsetId", "sliceOrder"),

  CONSTRAINT "PaymentExecLoanOffsetSlice_offsetId_fkey"
    FOREIGN KEY ("offsetId") REFERENCES public."PaymentExecutionOutboundLoanOffset"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "PaymentExecLoanOffsetSlice_loanId_fkey"
    FOREIGN KEY ("outboundLoanId") REFERENCES public."OutboundLoan"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "PaymentExecLoanOffsetSlice_disbId_fkey"
    FOREIGN KEY ("outboundLoanDisbursementId") REFERENCES public."OutboundLoanDisbursement"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "PaymentExecLoanOffsetSlice_srcCompany_fkey"
    FOREIGN KEY ("sourceCompanyEntityId") REFERENCES public."CompanyEntity"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "PaymentExecLoanOffsetSlice_interEntity_fkey"
    FOREIGN KEY ("interEntityEntryId") REFERENCES public."InterEntityRelationshipEntry"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,

  CONSTRAINT "PaymentExecLoanOffsetSlice_order_chk" CHECK ("sliceOrder" > 0),
  CONSTRAINT "PaymentExecLoanOffsetSlice_origin_chk" CHECK (
    (
      "originKind" = 'approved_disbursement'
      AND "outboundLoanDisbursementId" IS NOT NULL
      AND "fundingChannel" IN ('company', 'public_cash')
    ) OR (
      "originKind" = 'backfill_loan'
      AND "outboundLoanDisbursementId" IS NULL
      AND "fundingChannel" IN ('company', 'public_cash', 'external_channel')
    )
  ),
  CONSTRAINT "PaymentExecLoanOffsetSlice_channel_chk" CHECK (
    ("fundingChannel" = 'company' AND "sourceCompanyEntityId" IS NOT NULL)
    OR ("fundingChannel" IN ('public_cash', 'external_channel') AND "sourceCompanyEntityId" IS NULL AND "interEntityEntryId" IS NULL)
  ),
  CONSTRAINT "PaymentExecLoanOffsetSlice_amount_chk" CHECK (
    "sliceAmountYuan" > 0
    AND "sliceAmountYuan" <> 'NaN'::numeric
    AND "sliceAmountCents" > 0
    AND ("sliceAmountYuan" * 100)::numeric = "sliceAmountCents"::numeric
  )
);

CREATE INDEX "PaymentExecLoanOffsetSlice_offset_idx"
  ON public."PaymentExecutionOutboundLoanOffsetSlice"("offsetId");
CREATE INDEX "PaymentExecLoanOffsetSlice_loan_idx"
  ON public."PaymentExecutionOutboundLoanOffsetSlice"("outboundLoanId");
CREATE INDEX "PaymentExecLoanOffsetSlice_disb_idx"
  ON public."PaymentExecutionOutboundLoanOffsetSlice"("outboundLoanDisbursementId");
CREATE INDEX "PaymentExecLoanOffsetSlice_interEntity_idx"
  ON public."PaymentExecutionOutboundLoanOffsetSlice"("interEntityEntryId");
CREATE UNIQUE INDEX "PaymentExecLoanOffsetSlice_offset_disb_key"
  ON public."PaymentExecutionOutboundLoanOffsetSlice"("offsetId", "outboundLoanDisbursementId")
  WHERE "outboundLoanDisbursementId" IS NOT NULL;
CREATE UNIQUE INDEX "PaymentExecLoanOffsetSlice_offset_backfill_key"
  ON public."PaymentExecutionOutboundLoanOffsetSlice"("offsetId", "outboundLoanId")
  WHERE "outboundLoanDisbursementId" IS NULL;

REVOKE ALL ON TABLE public."PaymentExecutionOutboundLoanOffsetSlice" FROM PUBLIC;

CREATE TABLE public."OutboundLoanWriteOff" (
  "id"                         TEXT PRIMARY KEY,
  "code"                       TEXT NOT NULL,
  "outboundLoanId"             TEXT NOT NULL,
  "originKind"                 TEXT NOT NULL,
  "outboundLoanDisbursementId" TEXT,
  "counterpartyKey"            TEXT NOT NULL,
  "borrowerKind"               TEXT NOT NULL,
  "borrowerNameSnapshot"       TEXT NOT NULL,
  "projectId"                  TEXT,
  "projectNameSnapshot"        TEXT,
  "fundingChannel"             TEXT NOT NULL,
  "sourceCompanyEntityId"      TEXT,
  "amountYuan"                 NUMERIC(24,4) NOT NULL,
  "reason"                     TEXT NOT NULL,
  "note"                       TEXT,
  "evidenceFileId"             TEXT,
  "status"                     TEXT NOT NULL,
  "approvalInstanceId"         TEXT NOT NULL,
  "operatingFactId"            TEXT,
  "operatingImpactEntryId"     TEXT,
  "requestedByUserId"          TEXT NOT NULL,
  "approvedByUserId"           TEXT,
  "approvedAt"                 TIMESTAMP(3),
  "rejectedAt"                 TIMESTAMP(3),
  "withdrawnAt"                TIMESTAMP(3),
  "idempotencyKey"             TEXT NOT NULL,
  "payloadFingerprint"         TEXT NOT NULL,
  "createdAt"                  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"                  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "OutboundLoanWriteOff_code_key" UNIQUE ("code"),
  CONSTRAINT "OutboundLoanWriteOff_evidenceFileId_key" UNIQUE ("evidenceFileId"),
  CONSTRAINT "OutboundLoanWriteOff_approvalInstanceId_key" UNIQUE ("approvalInstanceId"),
  CONSTRAINT "OutboundLoanWriteOff_operatingFactId_key" UNIQUE ("operatingFactId"),
  CONSTRAINT "OutboundLoanWriteOff_operatingImpactEntryId_key" UNIQUE ("operatingImpactEntryId"),
  CONSTRAINT "OutboundLoanWriteOff_idempotencyKey_key" UNIQUE ("idempotencyKey"),

  CONSTRAINT "OutboundLoanWriteOff_loanId_fkey"
    FOREIGN KEY ("outboundLoanId") REFERENCES public."OutboundLoan"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "OutboundLoanWriteOff_disbId_fkey"
    FOREIGN KEY ("outboundLoanDisbursementId") REFERENCES public."OutboundLoanDisbursement"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "OutboundLoanWriteOff_projectId_fkey"
    FOREIGN KEY ("projectId") REFERENCES public."Project"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "OutboundLoanWriteOff_srcCompany_fkey"
    FOREIGN KEY ("sourceCompanyEntityId") REFERENCES public."CompanyEntity"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "OutboundLoanWriteOff_evidenceFile_fkey"
    FOREIGN KEY ("evidenceFileId") REFERENCES public."FileObject"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "OutboundLoanWriteOff_approval_fkey"
    FOREIGN KEY ("approvalInstanceId") REFERENCES public."ApprovalInstance"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "OutboundLoanWriteOff_opFact_fkey"
    FOREIGN KEY ("operatingFactId") REFERENCES public."OperatingFact"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "OutboundLoanWriteOff_opImpact_fkey"
    FOREIGN KEY ("operatingImpactEntryId") REFERENCES public."OperatingImpactEntry"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "OutboundLoanWriteOff_requestedBy_fkey"
    FOREIGN KEY ("requestedByUserId") REFERENCES public."User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "OutboundLoanWriteOff_approvedBy_fkey"
    FOREIGN KEY ("approvedByUserId") REFERENCES public."User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,

  CONSTRAINT "OutboundLoanWriteOff_origin_chk" CHECK (
    (
      "originKind" = 'approved_disbursement'
      AND "outboundLoanDisbursementId" IS NOT NULL
      AND "fundingChannel" IN ('company', 'public_cash')
    ) OR (
      "originKind" = 'backfill_loan'
      AND "outboundLoanDisbursementId" IS NULL
      AND "fundingChannel" IN ('company', 'public_cash', 'external_channel')
    )
  ),
  CONSTRAINT "OutboundLoanWriteOff_channel_chk" CHECK (
    ("fundingChannel" = 'company' AND "sourceCompanyEntityId" IS NOT NULL)
    OR ("fundingChannel" IN ('public_cash', 'external_channel') AND "sourceCompanyEntityId" IS NULL)
  ),
  CONSTRAINT "OutboundLoanWriteOff_borrower_chk" CHECK (
    "borrowerKind" IN ('construction_enterprise', 'person', 'other')
    AND nullif(btrim("counterpartyKey"), '') IS NOT NULL
    AND nullif(btrim("borrowerNameSnapshot"), '') IS NOT NULL
    AND NOT ("counterpartyKey" LIKE 'company:%')
    AND "counterpartyKey" LIKE ("borrowerKind" || ':%')
    AND length("counterpartyKey") > length("borrowerKind") + 1
  ),
  CONSTRAINT "OutboundLoanWriteOff_project_chk" CHECK (
    ("projectId" IS NULL AND "projectNameSnapshot" IS NULL)
    OR ("projectId" IS NOT NULL AND nullif(btrim("projectNameSnapshot"), '') IS NOT NULL)
  ),
  CONSTRAINT "OutboundLoanWriteOff_amount_chk" CHECK (
    "amountYuan" > 0 AND "amountYuan" <> 'NaN'::numeric
  ),
  CONSTRAINT "OutboundLoanWriteOff_reason_chk" CHECK (
    nullif(btrim("reason"), '') IS NOT NULL
    AND "payloadFingerprint" ~ '^[0-9a-f]{64}$'
  ),
  CONSTRAINT "OutboundLoanWriteOff_status_tuple_chk" CHECK (
    (
      "status" = 'approval_pending'
      AND "approvedByUserId" IS NULL
      AND "approvedAt" IS NULL
      AND "rejectedAt" IS NULL
      AND "withdrawnAt" IS NULL
      AND "operatingFactId" IS NULL
      AND "operatingImpactEntryId" IS NULL
    ) OR (
      "status" = 'approved'
      AND "approvedByUserId" IS NOT NULL
      AND "approvedAt" IS NOT NULL
      AND "rejectedAt" IS NULL
      AND "withdrawnAt" IS NULL
      AND (("operatingFactId" IS NULL) = ("operatingImpactEntryId" IS NULL))
      AND ("projectId" IS NOT NULL OR ("operatingFactId" IS NULL AND "operatingImpactEntryId" IS NULL))
    ) OR (
      "status" = 'rejected'
      AND "approvedByUserId" IS NULL
      AND "approvedAt" IS NULL
      AND "rejectedAt" IS NOT NULL
      AND "withdrawnAt" IS NULL
      AND "operatingFactId" IS NULL
      AND "operatingImpactEntryId" IS NULL
    ) OR (
      "status" = 'withdrawn'
      AND "approvedByUserId" IS NULL
      AND "approvedAt" IS NULL
      AND "rejectedAt" IS NULL
      AND "withdrawnAt" IS NOT NULL
      AND "operatingFactId" IS NULL
      AND "operatingImpactEntryId" IS NULL
    )
  )
);

CREATE INDEX "OutboundLoanWriteOff_loan_status_idx"
  ON public."OutboundLoanWriteOff"("outboundLoanId", "status");
CREATE INDEX "OutboundLoanWriteOff_disb_status_idx"
  ON public."OutboundLoanWriteOff"("outboundLoanDisbursementId", "status");
CREATE INDEX "OutboundLoanWriteOff_cp_status_idx"
  ON public."OutboundLoanWriteOff"("counterpartyKey", "status");
CREATE INDEX "OutboundLoanWriteOff_proj_status_idx"
  ON public."OutboundLoanWriteOff"("projectId", "status");
CREATE INDEX "OutboundLoanWriteOff_status_updatedAt_idx"
  ON public."OutboundLoanWriteOff"("status", "updatedAt");

REVOKE ALL ON TABLE public."OutboundLoanWriteOff" FROM PUBLIC;

CREATE TABLE public."LoanBilateralOffsetRecord" (
  "id"                       TEXT PRIMARY KEY,
  "code"                     TEXT NOT NULL,
  "status"                   TEXT NOT NULL,
  "revision"                 INTEGER NOT NULL DEFAULT 1,
  "counterpartyKey"          TEXT NOT NULL,
  "counterpartyKind"         TEXT NOT NULL,
  "counterpartyId"           TEXT,
  "counterpartyNameSnapshot" TEXT NOT NULL,
  "amountYuan"               NUMERIC(24,4) NOT NULL,
  "offsetOn"                 TEXT NOT NULL,
  "basisText"                TEXT NOT NULL,
  "note"                     TEXT,
  "evidenceFileId"           TEXT,
  "createdByUserId"          TEXT NOT NULL,
  "confirmedAt"              TIMESTAMP(3),
  "confirmedByUserId"        TEXT,
  "reviewNote"               TEXT,
  "returnedAt"               TIMESTAMP(3),
  "returnedByUserId"         TEXT,
  "returnReason"             TEXT,
  "cancelledAt"              TIMESTAMP(3),
  "cancelledByUserId"        TEXT,
  "cancelReason"             TEXT,
  "reversedAt"               TIMESTAMP(3),
  "reversedByUserId"         TEXT,
  "reversalReason"           TEXT,
  "reversalIdempotencyKey"   TEXT,
  "idempotencyKey"           TEXT NOT NULL,
  "payloadFingerprint"       TEXT NOT NULL,
  "createdAt"                TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"                TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "LoanBilateralOffsetRecord_code_key" UNIQUE ("code"),
  CONSTRAINT "LoanBilateralOffsetRecord_evidenceFileId_key" UNIQUE ("evidenceFileId"),
  CONSTRAINT "LoanBilateralOffsetRecord_revIdemKey_key" UNIQUE ("reversalIdempotencyKey"),
  CONSTRAINT "LoanBilateralOffsetRecord_idemKey_key" UNIQUE ("idempotencyKey"),

  CONSTRAINT "LoanBilateralOffset_evidenceFile_fkey"
    FOREIGN KEY ("evidenceFileId") REFERENCES public."FileObject"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "LoanBilateralOffset_createdBy_fkey"
    FOREIGN KEY ("createdByUserId") REFERENCES public."User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "LoanBilateralOffset_confirmedBy_fkey"
    FOREIGN KEY ("confirmedByUserId") REFERENCES public."User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "LoanBilateralOffset_returnedBy_fkey"
    FOREIGN KEY ("returnedByUserId") REFERENCES public."User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "LoanBilateralOffset_cancelledBy_fkey"
    FOREIGN KEY ("cancelledByUserId") REFERENCES public."User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "LoanBilateralOffset_reversedBy_fkey"
    FOREIGN KEY ("reversedByUserId") REFERENCES public."User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,

  CONSTRAINT "LoanBilateralOffset_status_chk" CHECK (
    "status" IN ('pending_review', 'returned', 'confirmed', 'reversed', 'cancelled')
  ),
  CONSTRAINT "LoanBilateralOffset_revision_chk" CHECK ("revision" > 0),
  CONSTRAINT "LoanBilateralOffset_counterparty_chk" CHECK (
    "counterpartyKind" IN ('construction_enterprise', 'person', 'other')
    AND nullif(btrim("counterpartyKey"), '') IS NOT NULL
    AND nullif(btrim("counterpartyNameSnapshot"), '') IS NOT NULL
    AND NOT ("counterpartyKey" LIKE 'company:%')
    AND "counterpartyKey" LIKE ("counterpartyKind" || ':%')
    AND length("counterpartyKey") > length("counterpartyKind") + 1
    AND ("counterpartyId" IS NULL OR nullif(btrim("counterpartyId"), '') IS NOT NULL)
    AND (
      "counterpartyKind" <> 'construction_enterprise'
      OR (
        nullif(btrim("counterpartyId"), '') IS NOT NULL
        AND "counterpartyKey" = 'construction_enterprise:' || btrim("counterpartyId")
      )
    )
  ),
  CONSTRAINT "LoanBilateralOffset_amount_chk" CHECK (
    "amountYuan" > 0 AND "amountYuan" <> 'NaN'::numeric
  ),
  CONSTRAINT "LoanBilateralOffset_offsetOn_chk" CHECK (
    "offsetOn" ~ '^\d{4}-\d{2}-\d{2}$'
  ),
  CONSTRAINT "LoanBilateralOffset_basis_chk" CHECK (
    nullif(btrim("basisText"), '') IS NOT NULL
    AND "payloadFingerprint" ~ '^[0-9a-f]{64}$'
  ),
  CONSTRAINT "LoanBilateralOffset_state_tuple_chk" CHECK (
    (
      "status" = 'pending_review'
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
  )
);

CREATE INDEX "LoanBilateralOffset_cp_status_offset_idx"
  ON public."LoanBilateralOffsetRecord"("counterpartyKey", "status", "offsetOn");
CREATE INDEX "LoanBilateralOffset_status_updatedAt_idx"
  ON public."LoanBilateralOffsetRecord"("status", "updatedAt");

REVOKE ALL ON TABLE public."LoanBilateralOffsetRecord" FROM PUBLIC;

-- =============================================================================
-- 2. Extend InterEntityRelationshipEntry & OperatingFact/OperatingImpactEntry
--    (Strictly preserves all existing rules, triggers & sealed payment proofs)
-- =============================================================================
ALTER TABLE public."InterEntityRelationshipEntry"
  ALTER COLUMN "evidenceFileId" DROP NOT NULL,
  DROP CONSTRAINT IF EXISTS "InterEntityRelationshipEntry_kind_check",
  ADD CONSTRAINT "InterEntityRelationshipEntry_kind_check" CHECK (
    "entryKind" IN ('proxy_payment', 'proxy_return', 'outbound_loan_offset', 'outbound_loan_offset_reversal')
  );

DO $$
DECLARE
  constraint_name TEXT;
  definition TEXT;
  is_valid BOOLEAN;
  offset_shape TEXT;
BEGIN
  offset_shape := '(("entryKind" = ''outbound_loan_offset'' AND "direction" = ''increase'' AND "status" = ''confirmed'' AND "adjustsEntryId" IS NULL AND "paymentExecutionId" IS NOT NULL AND "settlementCaseId" IS NULL AND "fundExecutionId" IS NULL AND "fundExecutionCaseId" IS NULL AND "executionAllocationLineId" IS NULL AND "evidenceFileId" IS NULL AND "sourceType" = ''outbound_loan_offset'' AND nullif(btrim("sourceAggregateId"), '''') IS NOT NULL AND "confirmedByUserId" IS NOT NULL AND "confirmedAt" IS NOT NULL) OR ("entryKind" = ''outbound_loan_offset_reversal'' AND "direction" = ''decrease'' AND "status" = ''confirmed'' AND "adjustsEntryId" IS NOT NULL AND "paymentExecutionId" IS NULL AND "settlementCaseId" IS NULL AND "fundExecutionId" IS NULL AND "fundExecutionCaseId" IS NULL AND "executionAllocationLineId" IS NULL AND "evidenceFileId" IS NULL AND "sourceType" = ''outbound_loan_offset_reversal'' AND nullif(btrim("sourceAggregateId"), '''') IS NOT NULL AND "confirmedByUserId" IS NOT NULL AND "confirmedAt" IS NOT NULL))';

  FOREACH constraint_name IN ARRAY ARRAY[
    'InterEntityRelationshipEntry_reference_check',
    'InterEntityRelationshipEntry_shape_check',
    'InterEntityRelationshipEntry_payer_attestation_check',
    'InterEntityRelationshipEntry_return_evidence_claim_check',
    'InterEntityRelationshipEntry_source_snapshot_shape_check'
  ] LOOP
    SELECT pg_catalog.pg_get_expr(k.conbin, k.conrelid), k.convalidated
    INTO STRICT definition, is_valid
    FROM pg_catalog.pg_constraint k
    WHERE k.conrelid = 'public."InterEntityRelationshipEntry"'::regclass
      AND k.conname = constraint_name
      AND k.contype = 'c';

    IF pg_catalog.strpos(definition, '''outbound_loan_offset''') = 0 THEN
      EXECUTE pg_catalog.format(
        'ALTER TABLE public."InterEntityRelationshipEntry" DROP CONSTRAINT %I, ADD CONSTRAINT %I CHECK ((%s) OR (%s))%s',
        constraint_name,
        constraint_name,
        definition,
        offset_shape,
        CASE WHEN is_valid THEN '' ELSE ' NOT VALID' END
      );
    END IF;
  END LOOP;
END
$$;

CREATE UNIQUE INDEX IF NOT EXISTS "InterEntityRel_outbound_loan_offset_key"
  ON public."InterEntityRelationshipEntry"("paymentExecutionId", "creditorCompanyId")
  WHERE "entryKind" = 'outbound_loan_offset';

-- Narrow WHEN clauses of legacy payment-path triggers without altering their function bodies
DROP TRIGGER IF EXISTS inter_entity_relationship_entry_guard_payment_write ON public."InterEntityRelationshipEntry";
CREATE TRIGGER inter_entity_relationship_entry_guard_payment_write
  BEFORE INSERT OR UPDATE ON public."InterEntityRelationshipEntry"
  FOR EACH ROW
  WHEN (
    NEW."fundExecutionId" IS NULL
    AND NEW."executionAllocationLineId" IS NULL
    AND NEW."entryKind" NOT IN ('outbound_loan_offset', 'outbound_loan_offset_reversal')
  )
  EXECUTE FUNCTION public.guard_inter_entity_relationship_entry();

DROP TRIGGER IF EXISTS inter_entity_relationship_entry_guard_payment_delete ON public."InterEntityRelationshipEntry";
CREATE TRIGGER inter_entity_relationship_entry_guard_payment_delete
  BEFORE DELETE ON public."InterEntityRelationshipEntry"
  FOR EACH ROW
  WHEN (
    OLD."fundExecutionId" IS NULL
    AND OLD."executionAllocationLineId" IS NULL
    AND OLD."entryKind" NOT IN ('outbound_loan_offset', 'outbound_loan_offset_reversal')
  )
  EXECUTE FUNCTION public.guard_inter_entity_relationship_entry();

DROP TRIGGER IF EXISTS "zz_inter_entity_relationship_source_snapshot_guard" ON public."InterEntityRelationshipEntry";
CREATE TRIGGER "zz_inter_entity_relationship_source_snapshot_guard"
  BEFORE INSERT OR UPDATE ON public."InterEntityRelationshipEntry"
  FOR EACH ROW
  WHEN (
    NEW."fundExecutionId" IS NULL
    AND NEW."executionAllocationLineId" IS NULL
    AND NEW."entryKind" NOT IN ('outbound_loan_offset', 'outbound_loan_offset_reversal')
  )
  EXECUTE FUNCTION public.guard_inter_entity_relationship_source_snapshot();

DROP TRIGGER IF EXISTS "zzz_inter_entity_relationship_proxy_authorization_guard" ON public."InterEntityRelationshipEntry";
CREATE TRIGGER "zzz_inter_entity_relationship_proxy_authorization_guard"
  BEFORE INSERT OR UPDATE ON public."InterEntityRelationshipEntry"
  FOR EACH ROW
  WHEN (
    NEW."fundExecutionId" IS NULL
    AND NEW."executionAllocationLineId" IS NULL
    AND NEW."entryKind" NOT IN ('outbound_loan_offset', 'outbound_loan_offset_reversal')
  )
  EXECUTE FUNCTION public.guard_inter_entity_relationship_proxy_authorization();

CREATE OR REPLACE FUNCTION public."jg_inter_entity_outbound_loan_offset_guard"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  orig public."InterEntityRelationshipEntry";
  decreased BIGINT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."entryKind" IN ('outbound_loan_offset', 'outbound_loan_offset_reversal') THEN
      RAISE EXCEPTION 'outbound_loan_offset inter-entity entries are append-only' USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD."entryKind" IN ('outbound_loan_offset', 'outbound_loan_offset_reversal')
      OR NEW."entryKind" IN ('outbound_loan_offset', 'outbound_loan_offset_reversal') THEN
      RAISE EXCEPTION 'outbound_loan_offset inter-entity entries are permanently immutable' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW."entryKind" = 'outbound_loan_offset' THEN
    IF NEW."status" <> 'confirmed'
      OR NEW."direction" <> 'increase'
      OR NEW."adjustsEntryId" IS NOT NULL
      OR NEW."paymentExecutionId" IS NULL
      OR NEW."originalDebtorCompanyId" = NEW."creditorCompanyId"
      OR NEW."confirmedByUserId" IS NULL
      OR NEW."confirmedAt" IS NULL
      OR NEW."sourceType" IS DISTINCT FROM 'outbound_loan_offset' THEN
      RAISE EXCEPTION 'outbound_loan_offset inter-entity entry violates append-only contract' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW."entryKind" = 'outbound_loan_offset_reversal' THEN
    IF NEW."status" <> 'confirmed'
      OR NEW."direction" <> 'decrease'
      OR NEW."adjustsEntryId" IS NULL
      OR NEW."paymentExecutionId" IS NOT NULL
      OR NEW."confirmedByUserId" IS NULL
      OR NEW."confirmedAt" IS NULL
      OR NEW."sourceType" IS DISTINCT FROM 'outbound_loan_offset_reversal' THEN
      RAISE EXCEPTION 'outbound_loan_offset_reversal inter-entity entry violates reversal contract' USING ERRCODE = '23514';
    END IF;

    SELECT * INTO orig
    FROM public."InterEntityRelationshipEntry"
    WHERE "id" = NEW."adjustsEntryId"
    FOR UPDATE;

    IF orig."id" IS NULL
      OR orig."entryKind" <> 'outbound_loan_offset'
      OR orig."status" <> 'confirmed'
      OR orig."originalDebtorCompanyId" <> NEW."originalDebtorCompanyId"
      OR orig."creditorCompanyId" <> NEW."creditorCompanyId" THEN
      RAISE EXCEPTION 'outbound_loan_offset_reversal must reference a matching confirmed outbound_loan_offset root' USING ERRCODE = '23514';
    END IF;

    SELECT coalesce(sum("amountCents"), 0)::bigint
    INTO decreased
    FROM public."InterEntityRelationshipEntry"
    WHERE "adjustsEntryId" = orig."id"
      AND "status" = 'confirmed'
      AND "direction" = 'decrease';

    IF decreased + NEW."amountCents" > orig."amountCents" THEN
      RAISE EXCEPTION 'outbound_loan_offset_reversal exceeds original inter-entity offset amount' USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public."jg_inter_entity_outbound_loan_offset_guard"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "InterEntityRel_outbound_loan_offset_guard" ON public."InterEntityRelationshipEntry";
CREATE TRIGGER "InterEntityRel_outbound_loan_offset_guard"
  BEFORE INSERT OR UPDATE OR DELETE ON public."InterEntityRelationshipEntry"
  FOR EACH ROW EXECUTE FUNCTION public."jg_inter_entity_outbound_loan_offset_guard"();

-- Extend OperatingFact_fact_kind_check with 'outbound_loan_write_off'
ALTER TABLE public."OperatingFact"
  DROP CONSTRAINT IF EXISTS "OperatingFact_fact_kind_check",
  ADD CONSTRAINT "OperatingFact_fact_kind_check" CHECK (
    "factKind" IN (
      'owner_settlement',
      'owner_payment',
      'downstream_contract',
      'downstream_settlement',
      'downstream_payment',
      'expense',
      'employee_loan',
      'project_wage',
      'construction_enterprise_deduction',
      'invoice',
      'fund_movement',
      'company_transfer',
      'profit_distribution',
      'project_cash_restriction',
      'historical_gap',
      'outbound_loan_write_off'
    )
  );

-- Extend OperatingImpactEntry_cost_category_check with 'bad_debt_loss'
ALTER TABLE public."OperatingImpactEntry"
  DROP CONSTRAINT IF EXISTS "OperatingImpactEntry_cost_category_check",
  ADD CONSTRAINT "OperatingImpactEntry_cost_category_check" CHECK (
    "costCategoryCode" IS NULL OR "costCategoryCode" IN (
      'material',
      'crew_and_labor',
      'professional_subcontract',
      'machinery_and_rental',
      'site_construction_and_measures',
      'project_daily_expense',
      'construction_enterprise_deduction',
      'other_project_cost',
      'bad_debt_loss'
    )
  );

-- When task16 registered-payment triggers/proofs are installed (e.g. production & task16 PG16),
-- extend all 5 registered-payment guards in lockstep with fail-closed anchor assertions:
--   1) jg_registered_payment_pending_voucher(): allow 0-cash full-offset PaymentExecution without voucherFileId
--   2) jg_registered_payment_conservation(): conserve RegisteredFundPaymentAllocation against expected cashPaidCents
--   3) jg_registered_payment_source_matches(): allow amount_cents IN (e.amountCents, expected_cash) & alloc sum = expected_cash
--   4) jg_assert_registered_payment_relationship(): match intercompany cash proxy debt root against expected_cash
--   5) jg_assert_registered_payment_intercompany_complete(): match :funds and :proxy impacts against expected_cash
--      (while keeping OperatingFact.amountCents and payable_decrease on full e.amountCents)
DO $$
DECLARE
  fn_oid OID;
  fn_def TEXT;
  next_def TEXT;
  anchor TEXT;
  replacement TEXT;
  step RECORD;
BEGIN
  -- 1) jg_registered_payment_pending_voucher()
  fn_oid := pg_catalog.to_regprocedure('public."jg_registered_payment_pending_voucher"()');
  IF fn_oid IS NOT NULL THEN
    SELECT pg_catalog.pg_get_functiondef(fn_oid) INTO STRICT fn_def;
    IF pg_catalog.strpos(fn_def, 'PaymentExecutionOutboundLoanOffset') = 0 THEN
      anchor := 'IF NEW."voucherFileId" IS NULL AND NOT EXISTS (SELECT 1 FROM public."RegisteredPaymentFunding" WHERE "executionId" = NEW."id") THEN';
      replacement := 'IF NEW."voucherFileId" IS NULL AND NOT EXISTS (SELECT 1 FROM public."RegisteredPaymentFunding" WHERE "executionId" = NEW."id") AND NOT EXISTS (SELECT 1 FROM public."PaymentExecutionOutboundLoanOffset" o WHERE o."paymentExecutionId" = NEW."id" AND o."cashPaidCents" = 0 AND o."offsetAmountCents" = NEW."amountCents") THEN';
      IF (pg_catalog.length(fn_def) - pg_catalog.length(pg_catalog.replace(fn_def, anchor, ''))) <> pg_catalog.length(anchor) THEN
        RAISE EXCEPTION 'migration #400 anchor drifted in jg_registered_payment_pending_voucher()' USING ERRCODE = '23514';
      END IF;
      EXECUTE pg_catalog.replace(fn_def, anchor, replacement);
    END IF;
  END IF;

  -- 2) jg_registered_payment_conservation()
  fn_oid := pg_catalog.to_regprocedure('public."jg_registered_payment_conservation"()');
  IF fn_oid IS NOT NULL THEN
    SELECT pg_catalog.pg_get_functiondef(fn_oid) INTO STRICT fn_def;
    IF pg_catalog.strpos(fn_def, 'PaymentExecutionOutboundLoanOffset') = 0 THEN
      anchor := '(f."openingTreatment" = ''not_included'' AND (line_count = 0 OR total <> e."amountCents"))';
      replacement := '(f."openingTreatment" = ''not_included'' AND (line_count = 0 OR total <> coalesce((SELECT o."cashPaidCents" FROM public."PaymentExecutionOutboundLoanOffset" o WHERE o."paymentExecutionId" = eid), e."amountCents")))';
      IF (pg_catalog.length(fn_def) - pg_catalog.length(pg_catalog.replace(fn_def, anchor, ''))) <> pg_catalog.length(anchor) THEN
        RAISE EXCEPTION 'migration #400 anchor drifted in jg_registered_payment_conservation()' USING ERRCODE = '23514';
      END IF;
      EXECUTE pg_catalog.replace(fn_def, anchor, replacement);
    END IF;
  END IF;

  -- 3) jg_registered_payment_source_matches(text, text, bigint, text, text)
  fn_oid := pg_catalog.to_regprocedure('public."jg_registered_payment_source_matches"(text,text,bigint,text,text)');
  IF fn_oid IS NOT NULL THEN
    SELECT pg_catalog.pg_get_functiondef(fn_oid) INTO STRICT fn_def;
    IF pg_catalog.strpos(fn_def, 'PaymentExecutionOutboundLoanOffset') = 0 THEN
      next_def := fn_def;
      FOR step IN SELECT * FROM (VALUES
        (
          'AND request."projectId" = project_id AND e."amountCents" = amount_cents AND amount_cents > 0',
          'AND request."projectId" = project_id AND amount_cents > 0 AND coalesce((SELECT o."cashPaidCents" FROM public."PaymentExecutionOutboundLoanOffset" o WHERE o."paymentExecutionId" = e."id"), e."amountCents") > 0 AND amount_cents IN (e."amountCents", coalesce((SELECT o."cashPaidCents" FROM public."PaymentExecutionOutboundLoanOffset" o WHERE o."paymentExecutionId" = e."id"), e."amountCents"))'
        ),
        (
          'OR (f."openingTreatment" = ''not_included'' AND (SELECT coalesce(pg_catalog.sum(p."amountCents"),0) FROM public."RegisteredFundPaymentAllocation" p WHERE p."executionId" = e."id") = amount_cents))',
          'OR (f."openingTreatment" = ''not_included'' AND (SELECT coalesce(pg_catalog.sum(p."amountCents"),0) FROM public."RegisteredFundPaymentAllocation" p WHERE p."executionId" = e."id") = coalesce((SELECT o."cashPaidCents" FROM public."PaymentExecutionOutboundLoanOffset" o WHERE o."paymentExecutionId" = e."id"), e."amountCents")))'
        )
      ) AS t(old_txt, new_txt) LOOP
        IF (pg_catalog.length(next_def) - pg_catalog.length(pg_catalog.replace(next_def, step.old_txt, ''))) <> pg_catalog.length(step.old_txt) THEN
          RAISE EXCEPTION 'migration #400 anchor drifted in jg_registered_payment_source_matches()' USING ERRCODE = '23514';
        END IF;
        next_def := pg_catalog.replace(next_def, step.old_txt, step.new_txt);
      END LOOP;
      EXECUTE next_def;
    END IF;
  END IF;

  -- 4) jg_assert_registered_payment_relationship(public."InterEntityRelationshipEntry")
  fn_oid := pg_catalog.to_regprocedure('public."jg_assert_registered_payment_relationship"(public."InterEntityRelationshipEntry")');
  IF fn_oid IS NOT NULL THEN
    SELECT pg_catalog.pg_get_functiondef(fn_oid) INTO STRICT fn_def;
    IF pg_catalog.strpos(fn_def, 'PaymentExecutionOutboundLoanOffset') = 0 THEN
      next_def := fn_def;
      FOR step IN SELECT * FROM (VALUES
        (
          'DECLARE e public."PaymentExecution"; f public."RegisteredPaymentFunding"; request public."PaymentRequest";',
          'DECLARE e public."PaymentExecution"; f public."RegisteredPaymentFunding"; request public."PaymentRequest"; expected_cash BIGINT;'
        ),
        (
          'SELECT * INTO STRICT request FROM public."PaymentRequest" WHERE "id" = e."paymentRequestId";',
          'SELECT * INTO STRICT request FROM public."PaymentRequest" WHERE "id" = e."paymentRequestId"; expected_cash := coalesce((SELECT o."cashPaidCents" FROM public."PaymentExecutionOutboundLoanOffset" o WHERE o."paymentExecutionId" = e."id"), e."amountCents");'
        ),
        (
          'AND entry."amountCents" = e."amountCents" AND entry."currencyCode" = ''CNY''',
          'AND expected_cash > 0 AND entry."amountCents" = expected_cash AND entry."currencyCode" = ''CNY'''
        ),
        (
          'AND entry."sourceAllocationCount" = 1 AND entry."sourceAllocationAmountCents" = e."amountCents"',
          'AND entry."sourceAllocationCount" = 1 AND entry."sourceAllocationAmountCents" = expected_cash'
        ),
        (
          'AND public."jg_registered_payment_source_matches"(e."id",request."projectId",e."amountCents",''participating_company'',entry."creditorCompanyId")',
          'AND public."jg_registered_payment_source_matches"(e."id",request."projectId",expected_cash,''participating_company'',entry."creditorCompanyId")'
        )
      ) AS t(old_txt, new_txt) LOOP
        IF (pg_catalog.length(next_def) - pg_catalog.length(pg_catalog.replace(next_def, step.old_txt, ''))) <> pg_catalog.length(step.old_txt) THEN
          RAISE EXCEPTION 'migration #400 anchor drifted in jg_assert_registered_payment_relationship()' USING ERRCODE = '23514';
        END IF;
        next_def := pg_catalog.replace(next_def, step.old_txt, step.new_txt);
      END LOOP;
      EXECUTE next_def;
    END IF;
  END IF;

  -- 5) jg_assert_registered_payment_intercompany_complete(text)
  fn_oid := pg_catalog.to_regprocedure('public."jg_assert_registered_payment_intercompany_complete"(text)');
  IF fn_oid IS NOT NULL THEN
    SELECT pg_catalog.pg_get_functiondef(fn_oid) INTO STRICT fn_def;
    IF pg_catalog.strpos(fn_def, 'PaymentExecutionOutboundLoanOffset') = 0 THEN
      next_def := fn_def;
      FOR step IN SELECT * FROM (VALUES
        (
          'payable_count BIGINT := 0; funds_count BIGINT := 0; proxy_count BIGINT := 0; source_id TEXT; funds_kind TEXT;',
          'payable_count BIGINT := 0; funds_count BIGINT := 0; proxy_count BIGINT := 0; source_id TEXT; funds_kind TEXT; expected_cash BIGINT;'
        ),
        (
          'SELECT * INTO STRICT request FROM public."PaymentRequest" WHERE "id" = e."paymentRequestId";',
          'SELECT * INTO STRICT request FROM public."PaymentRequest" WHERE "id" = e."paymentRequestId"; expected_cash := coalesce((SELECT o."cashPaidCents" FROM public."PaymentExecutionOutboundLoanOffset" o WHERE o."paymentExecutionId" = execution_id), e."amountCents");'
        ),
        (
          'AND effect."idempotencyKey"=''payment_execution:''||execution_id||'':funds'' AND effect."amountCents"=e."amountCents"',
          'AND effect."idempotencyKey"=''payment_execution:''||execution_id||'':funds'' AND expected_cash>0 AND effect."amountCents"=expected_cash'
        ),
        (
          'AND effect."idempotencyKey"=''payment_execution:''||execution_id||'':proxy'' AND effect."amountCents"=e."amountCents"',
          'AND effect."idempotencyKey"=''payment_execution:''||execution_id||'':proxy'' AND expected_cash>0 AND effect."amountCents"=expected_cash'
        )
      ) AS t(old_txt, new_txt) LOOP
        IF (pg_catalog.length(next_def) - pg_catalog.length(pg_catalog.replace(next_def, step.old_txt, ''))) <> pg_catalog.length(step.old_txt) THEN
          RAISE EXCEPTION 'migration #400 anchor drifted in jg_assert_registered_payment_intercompany_complete()' USING ERRCODE = '23514';
        END IF;
        next_def := pg_catalog.replace(next_def, step.old_txt, step.new_txt);
      END LOOP;
      EXECUTE next_def;
    END IF;
  END IF;
END
$$;

-- =============================================================================
-- 3. Immutability, Origin, Date Guard & Mathematical Conservation Triggers
-- =============================================================================

-- 3a. PaymentExecutionOutboundLoanOffset immutability
CREATE OR REPLACE FUNCTION public."jg_exec_outbound_loan_offset_immutable"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'payment execution outbound loan offset records cannot be deleted' USING ERRCODE = '23514';
  END IF;
  IF OLD."status" = 'reversed' THEN
    RAISE EXCEPTION 'reversed payment execution outbound loan offset record is permanently immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD."status" = 'confirmed' THEN
    IF NEW."status" <> 'reversed' THEN
      RAISE EXCEPTION 'confirmed payment execution outbound loan offset can only transition to reversed' USING ERRCODE = '23514';
    END IF;
    IF (to_jsonb(NEW) - ARRAY['status', 'reversedAt', 'reversedByUserId', 'reversalReason', 'reversalIdempotencyKey', 'updatedAt'])
      IS DISTINCT FROM
      (to_jsonb(OLD) - ARRAY['status', 'reversedAt', 'reversedByUserId', 'reversalReason', 'reversalIdempotencyKey', 'updatedAt']) THEN
      RAISE EXCEPTION 'confirmed payment execution outbound loan offset core facts are immutable during reversal' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public."jg_exec_outbound_loan_offset_immutable"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "PaymentExecLoanOffset_immutable" ON public."PaymentExecutionOutboundLoanOffset";
CREATE TRIGGER "PaymentExecLoanOffset_immutable"
  BEFORE UPDATE OR DELETE ON public."PaymentExecutionOutboundLoanOffset"
  FOR EACH ROW EXECUTE FUNCTION public."jg_exec_outbound_loan_offset_immutable"();

-- 3b. PaymentExecutionOutboundLoanOffsetSlice immutability
CREATE OR REPLACE FUNCTION public."jg_exec_loan_offset_slice_immutable"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'payment execution outbound loan offset slices are permanently immutable' USING ERRCODE = '23514';
END;
$$;

REVOKE ALL ON FUNCTION public."jg_exec_loan_offset_slice_immutable"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "PaymentExecLoanOffsetSlice_immutable" ON public."PaymentExecutionOutboundLoanOffsetSlice";
CREATE TRIGGER "PaymentExecLoanOffsetSlice_immutable"
  BEFORE UPDATE OR DELETE ON public."PaymentExecutionOutboundLoanOffsetSlice"
  FOR EACH ROW EXECUTE FUNCTION public."jg_exec_loan_offset_slice_immutable"();

-- 3c. PaymentExecutionOutboundLoanOffsetSlice origin & inter-entity validation
CREATE OR REPLACE FUNCTION public."jg_exec_loan_offset_slice_origin_check"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  hdr public."PaymentExecutionOutboundLoanOffset";
  loan public."OutboundLoan";
  disb public."OutboundLoanDisbursement";
  ier public."InterEntityRelationshipEntry";
BEGIN
  SELECT * INTO STRICT hdr FROM public."PaymentExecutionOutboundLoanOffset" WHERE "id" = NEW."offsetId";
  SELECT * INTO STRICT loan FROM public."OutboundLoan" WHERE "id" = NEW."outboundLoanId";

  IF loan."counterpartyKey" IS DISTINCT FROM hdr."counterpartyKey" THEN
    RAISE EXCEPTION 'offset slice outbound loan counterpartyKey must match offset header' USING ERRCODE = '23514';
  END IF;

  IF NEW."originKind" = 'approved_disbursement' THEN
    IF loan."entryMode" <> 'approval' THEN
      RAISE EXCEPTION 'approved_disbursement offset slice requires approval-mode OutboundLoan' USING ERRCODE = '23514';
    END IF;
    SELECT * INTO STRICT disb FROM public."OutboundLoanDisbursement" WHERE "id" = NEW."outboundLoanDisbursementId";
    IF disb."outboundLoanId" <> loan."id"
      OR disb."status" <> 'confirmed'
      OR disb."fundingChannel" IS DISTINCT FROM NEW."fundingChannel"
      OR disb."companyEntityId" IS DISTINCT FROM NEW."sourceCompanyEntityId" THEN
      RAISE EXCEPTION 'approved_disbursement offset slice mismatches OutboundLoanDisbursement facts' USING ERRCODE = '23514';
    END IF;
  ELSE
    IF loan."entryMode" <> 'backfill'
      OR loan."status" <> 'confirmed'
      OR loan."fundingChannel" IS DISTINCT FROM NEW."fundingChannel"
      OR loan."companyEntityId" IS DISTINCT FROM NEW."sourceCompanyEntityId" THEN
      RAISE EXCEPTION 'backfill_loan offset slice mismatches confirmed backfill OutboundLoan facts' USING ERRCODE = '23514';
    END IF;
  END IF;

  IF NEW."interEntityEntryId" IS NOT NULL THEN
    IF NEW."fundingChannel" <> 'company'
      OR NEW."sourceCompanyEntityId" IS NULL
      OR NEW."sourceCompanyEntityId" = hdr."debtorCompanyEntityId" THEN
      RAISE EXCEPTION 'interEntityEntryId is only permitted for cross-company company-channel slices' USING ERRCODE = '23514';
    END IF;
    SELECT * INTO STRICT ier FROM public."InterEntityRelationshipEntry" WHERE "id" = NEW."interEntityEntryId";
    IF ier."entryKind" <> 'outbound_loan_offset'
      OR ier."direction" <> 'increase'
      OR ier."status" <> 'confirmed'
      OR ier."paymentExecutionId" IS DISTINCT FROM hdr."paymentExecutionId"
      OR ier."originalDebtorCompanyId" IS DISTINCT FROM hdr."debtorCompanyEntityId"
      OR ier."creditorCompanyId" IS DISTINCT FROM NEW."sourceCompanyEntityId" THEN
      RAISE EXCEPTION 'offset slice interEntityEntryId does not match cross-company relationship root' USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public."jg_exec_loan_offset_slice_origin_check"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "PaymentExecLoanOffsetSlice_origin_check" ON public."PaymentExecutionOutboundLoanOffsetSlice";
CREATE TRIGGER "PaymentExecLoanOffsetSlice_origin_check"
  BEFORE INSERT ON public."PaymentExecutionOutboundLoanOffsetSlice"
  FOR EACH ROW EXECUTE FUNCTION public."jg_exec_loan_offset_slice_origin_check"();

-- 3d. Deferred PaymentExecutionOutboundLoanOffset conservation & outbound cap check
CREATE OR REPLACE FUNCTION public."jg_exec_outbound_loan_offset_check"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  target_offset_id TEXT;
  hdr public."PaymentExecutionOutboundLoanOffset";
  exec_row public."PaymentExecution";
  req_row public."PaymentRequest";
  slice_count INTEGER;
  slice_yuan NUMERIC(24,4);
  slice_cents BIGINT;
  outbound_principal NUMERIC(24,4);
  approved_write_offs NUMERIC(24,4);
  confirmed_repaid NUMERIC(24,4);
  confirmed_contract_offsets NUMERIC(24,4);
  confirmed_bilateral_offsets NUMERIC(24,4);
  has_registered_funding BOOLEAN;
BEGIN
  IF TG_TABLE_NAME = 'PaymentExecutionOutboundLoanOffset' THEN
    target_offset_id := NEW."id";
  ELSE
    target_offset_id := NEW."offsetId";
  END IF;

  SELECT * INTO STRICT hdr FROM public."PaymentExecutionOutboundLoanOffset" WHERE "id" = target_offset_id;
  SELECT * INTO STRICT exec_row FROM public."PaymentExecution" WHERE "id" = hdr."paymentExecutionId";
  SELECT * INTO STRICT req_row FROM public."PaymentRequest" WHERE "id" = hdr."paymentRequestId";

  IF exec_row."paymentRequestId" IS DISTINCT FROM hdr."paymentRequestId"
    OR req_row."projectId" IS DISTINCT FROM hdr."projectId"
    OR exec_row."companyEntityIdSnapshot" IS DISTINCT FROM hdr."debtorCompanyEntityId"
    OR (hdr."cashPaidCents" + hdr."offsetAmountCents") <> exec_row."amountCents" THEN
    RAISE EXCEPTION 'payment execution outbound loan offset violates PaymentExecution amount or scope conservation' USING ERRCODE = '23514';
  END IF;

  IF hdr."cashPaidCents" = 0
    AND pg_catalog.to_regclass('public."RegisteredPaymentFunding"') IS NOT NULL THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM public."RegisteredPaymentFunding" WHERE "executionId" = $1)'
      INTO has_registered_funding
      USING hdr."paymentExecutionId";
    IF has_registered_funding THEN
      RAISE EXCEPTION 'zero-cash full outbound loan offset cannot bind RegisteredPaymentFunding' USING ERRCODE = '23514';
    END IF;
  END IF;

  SELECT count(*)::int, coalesce(sum("sliceAmountYuan"), 0), coalesce(sum("sliceAmountCents"), 0)::bigint
  INTO slice_count, slice_yuan, slice_cents
  FROM public."PaymentExecutionOutboundLoanOffsetSlice"
  WHERE "offsetId" = hdr."id";

  IF slice_count < 1 OR slice_yuan <> hdr."offsetAmountYuan" OR slice_cents <> hdr."offsetAmountCents" THEN
    RAISE EXCEPTION 'payment execution outbound loan offset slices must conserve exact offset amount' USING ERRCODE = '23514';
  END IF;

  IF hdr."status" = 'confirmed' THEN
    SELECT coalesce(sum(orig.amt), 0)
    INTO outbound_principal
    FROM (
      SELECT d."amountYuan" AS amt
      FROM public."OutboundLoanDisbursement" d
      JOIN public."OutboundLoan" l ON l."id" = d."outboundLoanId"
      WHERE l."counterpartyKey" = hdr."counterpartyKey"
        AND l."entryMode" = 'approval'
        AND d."status" = 'confirmed'
        AND d."reversedAt" IS NULL
      UNION ALL
      SELECT l."amountYuan" AS amt
      FROM public."OutboundLoan" l
      WHERE l."counterpartyKey" = hdr."counterpartyKey"
        AND l."entryMode" = 'backfill'
        AND l."status" = 'confirmed'
        AND l."reversedAt" IS NULL
    ) orig;

    SELECT coalesce(sum(w."amountYuan"), 0)
    INTO approved_write_offs
    FROM public."OutboundLoanWriteOff" w
    WHERE w."counterpartyKey" = hdr."counterpartyKey"
      AND w."status" = 'approved';

    SELECT coalesce(sum(r."amountYuan"), 0)
    INTO confirmed_repaid
    FROM public."OutboundLoanRepayment" r
    WHERE r."counterpartyKey" = hdr."counterpartyKey"
      AND r."status" = 'confirmed'
      AND r."reversedAt" IS NULL;

    SELECT coalesce(sum(o."offsetAmountYuan"), 0)
    INTO confirmed_contract_offsets
    FROM public."PaymentExecutionOutboundLoanOffset" o
    WHERE o."counterpartyKey" = hdr."counterpartyKey"
      AND o."status" = 'confirmed'
      AND o."reversedAt" IS NULL;

    SELECT coalesce(sum(b."amountYuan"), 0)
    INTO confirmed_bilateral_offsets
    FROM public."LoanBilateralOffsetRecord" b
    WHERE b."counterpartyKey" = hdr."counterpartyKey"
      AND b."status" = 'confirmed'
      AND b."reversedAt" IS NULL;

    IF confirmed_repaid + confirmed_contract_offsets + confirmed_bilateral_offsets > (outbound_principal - approved_write_offs) THEN
      RAISE EXCEPTION 'contract payment outbound loan offset exceeds borrower remaining collectible principal' USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public."jg_exec_outbound_loan_offset_check"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "PaymentExecLoanOffset_check" ON public."PaymentExecutionOutboundLoanOffset";
CREATE CONSTRAINT TRIGGER "PaymentExecLoanOffset_check"
  AFTER INSERT OR UPDATE OF "status", "offsetAmountYuan", "offsetAmountCents", "cashPaidCents"
  ON public."PaymentExecutionOutboundLoanOffset"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_exec_outbound_loan_offset_check"();

DROP TRIGGER IF EXISTS "PaymentExecLoanOffsetSlice_sum_check" ON public."PaymentExecutionOutboundLoanOffsetSlice";
CREATE CONSTRAINT TRIGGER "PaymentExecLoanOffsetSlice_sum_check"
  AFTER INSERT ON public."PaymentExecutionOutboundLoanOffsetSlice"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_exec_outbound_loan_offset_check"();

-- 3e. OutboundLoanWriteOff origin, counterparty recoverable cap & immutability
CREATE OR REPLACE FUNCTION public."jg_outbound_loan_write_off_origin_check"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  loan public."OutboundLoan";
  disb public."OutboundLoanDisbursement";
  origin_principal NUMERIC(24,4);
  occupied_origin_write_off NUMERIC(24,4);
  outbound_principal NUMERIC(24,4);
  confirmed_repaid NUMERIC(24,4);
  confirmed_contract_offsets NUMERIC(24,4);
  confirmed_bilateral_offsets NUMERIC(24,4);
  occupied_counterparty_write_off NUMERIC(24,4);
BEGIN
  IF NEW."status" NOT IN ('approval_pending', 'approved') THEN
    RETURN NEW;
  END IF;

  SELECT * INTO STRICT loan FROM public."OutboundLoan" WHERE "id" = NEW."outboundLoanId" FOR UPDATE;

  IF loan."counterpartyKey" IS DISTINCT FROM NEW."counterpartyKey"
    OR loan."borrowerKind" IS DISTINCT FROM NEW."borrowerKind"
    OR loan."projectId" IS DISTINCT FROM NEW."projectId" THEN
    RAISE EXCEPTION 'outbound loan write-off counterparty or project does not match parent OutboundLoan' USING ERRCODE = '23514';
  END IF;

  IF NEW."originKind" = 'approved_disbursement' THEN
    IF loan."entryMode" <> 'approval' THEN
      RAISE EXCEPTION 'approved_disbursement write-off requires approval-mode OutboundLoan' USING ERRCODE = '23514';
    END IF;
    SELECT * INTO STRICT disb FROM public."OutboundLoanDisbursement" WHERE "id" = NEW."outboundLoanDisbursementId" FOR UPDATE;
    IF disb."outboundLoanId" <> loan."id"
      OR disb."status" <> 'confirmed'
      OR disb."fundingChannel" IS DISTINCT FROM NEW."fundingChannel"
      OR disb."companyEntityId" IS DISTINCT FROM NEW."sourceCompanyEntityId" THEN
      RAISE EXCEPTION 'approved_disbursement write-off mismatches confirmed OutboundLoanDisbursement' USING ERRCODE = '23514';
    END IF;
    origin_principal := disb."amountYuan";

    SELECT coalesce(sum(w."amountYuan"), 0)
    INTO occupied_origin_write_off
    FROM public."OutboundLoanWriteOff" w
    WHERE w."originKind" = 'approved_disbursement'
      AND w."outboundLoanDisbursementId" = NEW."outboundLoanDisbursementId"
      AND w."status" IN ('approval_pending', 'approved')
      AND w."id" <> NEW."id";
  ELSE
    IF loan."entryMode" <> 'backfill'
      OR loan."status" <> 'confirmed'
      OR loan."fundingChannel" IS DISTINCT FROM NEW."fundingChannel"
      OR loan."companyEntityId" IS DISTINCT FROM NEW."sourceCompanyEntityId" THEN
      RAISE EXCEPTION 'backfill_loan write-off mismatches confirmed backfill OutboundLoan' USING ERRCODE = '23514';
    END IF;
    origin_principal := loan."amountYuan";

    SELECT coalesce(sum(w."amountYuan"), 0)
    INTO occupied_origin_write_off
    FROM public."OutboundLoanWriteOff" w
    WHERE w."originKind" = 'backfill_loan'
      AND w."outboundLoanId" = NEW."outboundLoanId"
      AND w."outboundLoanDisbursementId" IS NULL
      AND w."status" IN ('approval_pending', 'approved')
      AND w."id" <> NEW."id";
  END IF;

  IF occupied_origin_write_off + NEW."amountYuan" > origin_principal THEN
    RAISE EXCEPTION 'outbound loan write-off exceeds origin principal capacity' USING ERRCODE = '23514';
  END IF;

  SELECT coalesce(sum(orig.amt), 0)
  INTO outbound_principal
  FROM (
    SELECT d."amountYuan" AS amt
    FROM public."OutboundLoanDisbursement" d
    JOIN public."OutboundLoan" l ON l."id" = d."outboundLoanId"
    WHERE l."counterpartyKey" = NEW."counterpartyKey"
      AND l."entryMode" = 'approval'
      AND d."status" = 'confirmed'
      AND d."reversedAt" IS NULL
    UNION ALL
    SELECT l."amountYuan" AS amt
    FROM public."OutboundLoan" l
    WHERE l."counterpartyKey" = NEW."counterpartyKey"
      AND l."entryMode" = 'backfill'
      AND l."status" = 'confirmed'
      AND l."reversedAt" IS NULL
  ) orig;

  SELECT coalesce(sum(r."amountYuan"), 0)
  INTO confirmed_repaid
  FROM public."OutboundLoanRepayment" r
  WHERE r."counterpartyKey" = NEW."counterpartyKey"
    AND r."status" = 'confirmed'
    AND r."reversedAt" IS NULL;

  SELECT coalesce(sum(o."offsetAmountYuan"), 0)
  INTO confirmed_contract_offsets
  FROM public."PaymentExecutionOutboundLoanOffset" o
  WHERE o."counterpartyKey" = NEW."counterpartyKey"
    AND o."status" = 'confirmed'
    AND o."reversedAt" IS NULL;

  SELECT coalesce(sum(b."amountYuan"), 0)
  INTO confirmed_bilateral_offsets
  FROM public."LoanBilateralOffsetRecord" b
  WHERE b."counterpartyKey" = NEW."counterpartyKey"
    AND b."status" = 'confirmed'
    AND b."reversedAt" IS NULL;

  SELECT coalesce(sum(w."amountYuan"), 0)
  INTO occupied_counterparty_write_off
  FROM public."OutboundLoanWriteOff" w
  WHERE w."counterpartyKey" = NEW."counterpartyKey"
    AND w."status" IN ('approval_pending', 'approved')
    AND w."id" <> NEW."id";

  IF occupied_counterparty_write_off + NEW."amountYuan" >
    (outbound_principal - confirmed_repaid - confirmed_contract_offsets - confirmed_bilateral_offsets) THEN
    RAISE EXCEPTION 'outbound loan write-off exceeds counterparty remaining recoverable principal' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public."jg_outbound_loan_write_off_origin_check"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "OutboundLoanWriteOff_origin_check" ON public."OutboundLoanWriteOff";
CREATE TRIGGER "OutboundLoanWriteOff_origin_check"
  BEFORE INSERT OR UPDATE OF "status" ON public."OutboundLoanWriteOff"
  FOR EACH ROW EXECUTE FUNCTION public."jg_outbound_loan_write_off_origin_check"();

CREATE OR REPLACE FUNCTION public."jg_outbound_loan_write_off_immutable"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'outbound loan write-off records cannot be deleted' USING ERRCODE = '23514';
  END IF;
  IF OLD."status" IN ('approved', 'rejected', 'withdrawn') THEN
    RAISE EXCEPTION 'terminal outbound loan write-off record is permanently immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD."status" = 'approval_pending' THEN
    IF NEW."status" = 'approved' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'approvedByUserId', 'approvedAt', 'operatingFactId', 'operatingImpactEntryId', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'approvedByUserId', 'approvedAt', 'operatingFactId', 'operatingImpactEntryId', 'updatedAt']) THEN
        RAISE EXCEPTION 'outbound loan write-off core facts are immutable during approval' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status" = 'rejected' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'rejectedAt', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'rejectedAt', 'updatedAt']) THEN
        RAISE EXCEPTION 'outbound loan write-off core facts are immutable during rejection' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status" = 'withdrawn' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'withdrawnAt', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'withdrawnAt', 'updatedAt']) THEN
        RAISE EXCEPTION 'outbound loan write-off core facts are immutable during withdrawal' USING ERRCODE = '23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'approval_pending outbound loan write-off can only transition to approved, rejected, or withdrawn' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public."jg_outbound_loan_write_off_immutable"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "OutboundLoanWriteOff_immutable" ON public."OutboundLoanWriteOff";
CREATE TRIGGER "OutboundLoanWriteOff_immutable"
  BEFORE UPDATE OR DELETE ON public."OutboundLoanWriteOff"
  FOR EACH ROW EXECUTE FUNCTION public."jg_outbound_loan_write_off_immutable"();

-- 3f. LoanBilateralOffsetRecord Shanghai future-date guard, 5-state immutability & dual-side cap guard
CREATE OR REPLACE FUNCTION public."jg_loan_bilateral_offset_date_guard"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  parsed_day DATE;
  shanghai_today DATE;
BEGIN
  BEGIN
    parsed_day := to_date(NEW."offsetOn", 'YYYY-MM-DD');
  EXCEPTION WHEN others THEN
    RAISE EXCEPTION 'bilateral offset date is not a valid calendar date' USING ERRCODE = '23514';
  END;
  IF to_char(parsed_day, 'YYYY-MM-DD') IS DISTINCT FROM NEW."offsetOn" THEN
    RAISE EXCEPTION 'bilateral offset date is not a valid calendar date' USING ERRCODE = '23514';
  END IF;

  shanghai_today := (clock_timestamp() AT TIME ZONE 'Asia/Shanghai')::date;
  IF parsed_day > shanghai_today THEN
    RAISE EXCEPTION 'bilateral offset date cannot be in the future' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public."jg_loan_bilateral_offset_date_guard"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "LoanBilateralOffset_date_guard" ON public."LoanBilateralOffsetRecord";
CREATE TRIGGER "LoanBilateralOffset_date_guard"
  BEFORE INSERT OR UPDATE OF "offsetOn" ON public."LoanBilateralOffsetRecord"
  FOR EACH ROW EXECUTE FUNCTION public."jg_loan_bilateral_offset_date_guard"();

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
    ELSE
      RAISE EXCEPTION 'pending_review loan bilateral offset can only be confirmed or returned' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD."status" = 'returned' THEN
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

DROP TRIGGER IF EXISTS "LoanBilateralOffset_immutable" ON public."LoanBilateralOffsetRecord";
CREATE TRIGGER "LoanBilateralOffset_immutable"
  BEFORE UPDATE OR DELETE ON public."LoanBilateralOffsetRecord"
  FOR EACH ROW EXECUTE FUNCTION public."jg_loan_bilateral_offset_immutable"();

CREATE OR REPLACE FUNCTION public."jg_loan_bilateral_offset_cap_check"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  rec public."LoanBilateralOffsetRecord";
  outbound_principal NUMERIC(24,4);
  approved_write_offs NUMERIC(24,4);
  confirmed_repaid NUMERIC(24,4);
  confirmed_contract_offsets NUMERIC(24,4);
  confirmed_bilateral_offsets NUMERIC(24,4);
  inbound_effective_principal NUMERIC(24,4);
  inbound_formal_occupied NUMERIC(24,4);
  inbound_backfill_total NUMERIC(24,4);
BEGIN
  SELECT * INTO STRICT rec FROM public."LoanBilateralOffsetRecord" WHERE "id" = NEW."id";
  IF rec."status" <> 'confirmed' OR rec."reversedAt" IS NOT NULL THEN
    RETURN NULL;
  END IF;

  -- Outbound side cap
  SELECT coalesce(sum(orig.amt), 0)
  INTO outbound_principal
  FROM (
    SELECT d."amountYuan" AS amt
    FROM public."OutboundLoanDisbursement" d
    JOIN public."OutboundLoan" l ON l."id" = d."outboundLoanId"
    WHERE l."counterpartyKey" = rec."counterpartyKey"
      AND l."entryMode" = 'approval'
      AND d."status" = 'confirmed'
      AND d."reversedAt" IS NULL
    UNION ALL
    SELECT l."amountYuan" AS amt
    FROM public."OutboundLoan" l
    WHERE l."counterpartyKey" = rec."counterpartyKey"
      AND l."entryMode" = 'backfill'
      AND l."status" = 'confirmed'
      AND l."reversedAt" IS NULL
  ) orig;

  SELECT coalesce(sum(w."amountYuan"), 0)
  INTO approved_write_offs
  FROM public."OutboundLoanWriteOff" w
  WHERE w."counterpartyKey" = rec."counterpartyKey"
    AND w."status" = 'approved';

  SELECT coalesce(sum(r."amountYuan"), 0)
  INTO confirmed_repaid
  FROM public."OutboundLoanRepayment" r
  WHERE r."counterpartyKey" = rec."counterpartyKey"
    AND r."status" = 'confirmed'
    AND r."reversedAt" IS NULL;

  SELECT coalesce(sum(o."offsetAmountYuan"), 0)
  INTO confirmed_contract_offsets
  FROM public."PaymentExecutionOutboundLoanOffset" o
  WHERE o."counterpartyKey" = rec."counterpartyKey"
    AND o."status" = 'confirmed'
    AND o."reversedAt" IS NULL;

  SELECT coalesce(sum(b."amountYuan"), 0)
  INTO confirmed_bilateral_offsets
  FROM public."LoanBilateralOffsetRecord" b
  WHERE b."counterpartyKey" = rec."counterpartyKey"
    AND b."status" = 'confirmed'
    AND b."reversedAt" IS NULL;

  IF confirmed_repaid + confirmed_contract_offsets + confirmed_bilateral_offsets > (outbound_principal - approved_write_offs) THEN
    RAISE EXCEPTION 'bilateral offset exceeds counterparty remaining outbound collectible principal' USING ERRCODE = '23514';
  END IF;

  -- Inbound side cap (mirrors #396 jg_registered_principal_return_application_check)
  SELECT coalesce(sum(r."amountYuan" - r."historicalRepaidYuan"), 0)
  INTO inbound_effective_principal
  FROM public."RegisteredFundAdvanceReceipt" r
  WHERE r."contributorKey" = rec."counterpartyKey"
    AND r."status" = 'confirmed'
    AND r."reversedAt" IS NULL
    AND r."historicalRepaymentStatus" <> 'full'
    AND (r."amountYuan" - r."historicalRepaidYuan") > 0
    AND r."contributorKind" <> 'unknown'
    AND NOT EXISTS (
      SELECT 1 FROM public."RegisteredFundCompanyOwnedReceipt" owned
      WHERE owned."receiptId" = r."id"
    );

  SELECT coalesce(sum(CASE WHEN cand."status" = 'pending' THEN cand."requestedYuan"
    ELSE coalesce(cand."approvedYuan", 0) END), 0)
  INTO inbound_formal_occupied
  FROM public."RegisteredPrincipalReturnApplication" cand
  WHERE cand."sourceKind" = 'advance_receipt'
    AND EXISTS (
      SELECT 1 FROM public."RegisteredFundAdvanceReceipt" r
      WHERE r."id" = cand."sourceId"
        AND r."contributorKey" = rec."counterpartyKey"
        AND r."status" = 'confirmed'
        AND r."reversedAt" IS NULL
        AND r."historicalRepaymentStatus" <> 'full'
        AND (r."amountYuan" - r."historicalRepaidYuan") > 0
        AND r."contributorKind" <> 'unknown'
        AND NOT EXISTS (
          SELECT 1 FROM public."RegisteredFundCompanyOwnedReceipt" owned
          WHERE owned."receiptId" = r."id"
        )
    );

  SELECT coalesce(sum(b."amountYuan"), 0)
  INTO inbound_backfill_total
  FROM public."PrincipalRepaymentBackfillRecord" b
  WHERE b."contributorKey" = rec."counterpartyKey"
    AND b."status" = 'confirmed';

  IF inbound_formal_occupied + inbound_backfill_total + confirmed_bilateral_offsets > inbound_effective_principal THEN
    RAISE EXCEPTION 'bilateral offset exceeds counterparty remaining inbound principal after formal returns and backfill' USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public."jg_loan_bilateral_offset_cap_check"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "LoanBilateralOffset_cap_check" ON public."LoanBilateralOffsetRecord";
CREATE CONSTRAINT TRIGGER "LoanBilateralOffset_cap_check"
  AFTER INSERT OR UPDATE OF "status" ON public."LoanBilateralOffsetRecord"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_loan_bilateral_offset_cap_check"();

-- =============================================================================
-- 4. Upgrade jg_registered_principal_return_application_check()
--    Include confirmed LoanBilateralOffsetRecord in inbound contributor pool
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
  contrib_bilateral_offset_total NUMERIC;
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

    SELECT coalesce(sum(o."amountYuan"), 0)
    INTO contrib_bilateral_offset_total
    FROM public."LoanBilateralOffsetRecord" o
    WHERE o."counterpartyKey" = origin_contributor_key
      AND o."status" = 'confirmed'
      AND o."reversedAt" IS NULL;

    IF contrib_formal_occupied + contrib_backfill_total + contrib_bilateral_offset_total > contrib_effective_principal THEN
      RAISE EXCEPTION 'principal return exceeds contributor remaining principal after repayment backfill and bilateral offset';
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
-- 5. Independent jg_efb_* Cross-Table Private File Guards (13-table + batch + public cash procs)
--    Strictly does NOT modify sealed jg_file_business_binding_columns() or FileObject triggers.
-- =============================================================================
CREATE OR REPLACE FUNCTION public.jg_guard_exec_outbound_loan_offset_evidence()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  fid TEXT := NEW."crossPartyEvidenceFileId";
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
    RAISE EXCEPTION '合同实付跨名抵扣仅允许绑定在库有效确认单文件' USING ERRCODE = '23514';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public."FileObject" r WHERE r."supersedesFileObjectId" = fid
  ) THEN
    RAISE EXCEPTION '该文件已接入文件替换链，不能绑定至合同实付跨名抵扣单据'
      USING ERRCODE = '23505', CONSTRAINT = 'exclusive_file_business_binding_guard';
  END IF;
  IF public.jg_has_exclusive_file_business_binding(fid)
    OR EXISTS (SELECT 1 FROM public."PaymentExecutionOutboundLoanOffset" x WHERE x."crossPartyEvidenceFileId" = fid AND x."id" <> NEW."id")
    OR EXISTS (SELECT 1 FROM public."OutboundLoanWriteOff" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."LoanBilateralOffsetRecord" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."OutboundLoan" x WHERE x."evidenceFileId" = fid)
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

REVOKE ALL ON FUNCTION public.jg_guard_exec_outbound_loan_offset_evidence() FROM PUBLIC;

DROP TRIGGER IF EXISTS jg_efb_exec_outbound_loan_offset_evidence ON public."PaymentExecutionOutboundLoanOffset";
CREATE TRIGGER jg_efb_exec_outbound_loan_offset_evidence
  BEFORE INSERT OR UPDATE OF "crossPartyEvidenceFileId" ON public."PaymentExecutionOutboundLoanOffset"
  FOR EACH ROW EXECUTE FUNCTION public.jg_guard_exec_outbound_loan_offset_evidence();

CREATE OR REPLACE FUNCTION public.jg_guard_outbound_loan_write_off_evidence()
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
    RAISE EXCEPTION '坏账核销申请仅允许绑定在库有效佐证文件' USING ERRCODE = '23514';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public."FileObject" r WHERE r."supersedesFileObjectId" = fid
  ) THEN
    RAISE EXCEPTION '该文件已接入文件替换链，不能绑定至坏账核销申请'
      USING ERRCODE = '23505', CONSTRAINT = 'exclusive_file_business_binding_guard';
  END IF;
  IF public.jg_has_exclusive_file_business_binding(fid)
    OR EXISTS (SELECT 1 FROM public."OutboundLoanWriteOff" x WHERE x."evidenceFileId" = fid AND x."id" <> NEW."id")
    OR EXISTS (SELECT 1 FROM public."PaymentExecutionOutboundLoanOffset" x WHERE x."crossPartyEvidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."LoanBilateralOffsetRecord" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."OutboundLoan" x WHERE x."evidenceFileId" = fid)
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

REVOKE ALL ON FUNCTION public.jg_guard_outbound_loan_write_off_evidence() FROM PUBLIC;

DROP TRIGGER IF EXISTS jg_efb_outbound_loan_write_off_evidence ON public."OutboundLoanWriteOff";
CREATE TRIGGER jg_efb_outbound_loan_write_off_evidence
  BEFORE INSERT OR UPDATE OF "evidenceFileId" ON public."OutboundLoanWriteOff"
  FOR EACH ROW EXECUTE FUNCTION public.jg_guard_outbound_loan_write_off_evidence();

CREATE OR REPLACE FUNCTION public.jg_guard_loan_bilateral_offset_evidence()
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
    RAISE EXCEPTION '双向显式互抵单据仅允许绑定在库有效确认单文件' USING ERRCODE = '23514';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public."FileObject" r WHERE r."supersedesFileObjectId" = fid
  ) THEN
    RAISE EXCEPTION '该文件已接入文件替换链，不能绑定至双向显式互抵单据'
      USING ERRCODE = '23505', CONSTRAINT = 'exclusive_file_business_binding_guard';
  END IF;
  IF public.jg_has_exclusive_file_business_binding(fid)
    OR EXISTS (SELECT 1 FROM public."LoanBilateralOffsetRecord" x WHERE x."evidenceFileId" = fid AND x."id" <> NEW."id")
    OR EXISTS (SELECT 1 FROM public."PaymentExecutionOutboundLoanOffset" x WHERE x."crossPartyEvidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."OutboundLoanWriteOff" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."OutboundLoan" x WHERE x."evidenceFileId" = fid)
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

REVOKE ALL ON FUNCTION public.jg_guard_loan_bilateral_offset_evidence() FROM PUBLIC;

DROP TRIGGER IF EXISTS jg_efb_loan_bilateral_offset_evidence ON public."LoanBilateralOffsetRecord";
CREATE TRIGGER jg_efb_loan_bilateral_offset_evidence
  BEFORE INSERT OR UPDATE OF "evidenceFileId" ON public."LoanBilateralOffsetRecord"
  FOR EACH ROW EXECUTE FUNCTION public.jg_guard_loan_bilateral_offset_evidence();

-- Symmetrically upgrade all existing #399 independent guards to cross-check the 3 new Batch-2 tables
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
    OR EXISTS (SELECT 1 FROM public."PaymentExecutionOutboundLoanOffset" x WHERE x."crossPartyEvidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."OutboundLoanWriteOff" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."LoanBilateralOffsetRecord" x WHERE x."evidenceFileId" = fid)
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
    OR EXISTS (SELECT 1 FROM public."PaymentExecutionOutboundLoanOffset" x WHERE x."crossPartyEvidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."OutboundLoanWriteOff" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."LoanBilateralOffsetRecord" x WHERE x."evidenceFileId" = fid)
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
    OR EXISTS (SELECT 1 FROM public."PaymentExecutionOutboundLoanOffset" x WHERE x."crossPartyEvidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."OutboundLoanWriteOff" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."LoanBilateralOffsetRecord" x WHERE x."evidenceFileId" = fid)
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
    OR EXISTS (SELECT 1 FROM public."PaymentExecutionOutboundLoanOffset" x WHERE x."crossPartyEvidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."OutboundLoanWriteOff" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."LoanBilateralOffsetRecord" x WHERE x."evidenceFileId" = fid)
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
    OR EXISTS (SELECT 1 FROM public."PaymentExecutionOutboundLoanOffset" x WHERE x."crossPartyEvidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."OutboundLoanWriteOff" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."LoanBilateralOffsetRecord" x WHERE x."evidenceFileId" = fid)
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
    OR EXISTS (SELECT 1 FROM public."PaymentExecutionOutboundLoanOffset" x WHERE x."crossPartyEvidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."OutboundLoanWriteOff" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."LoanBilateralOffsetRecord" x WHERE x."evidenceFileId" = fid)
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
    OR EXISTS (SELECT 1 FROM public."PaymentExecutionOutboundLoanOffset" x WHERE x."crossPartyEvidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."OutboundLoanWriteOff" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."LoanBilateralOffsetRecord" x WHERE x."evidenceFileId" = fid)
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
      OR EXISTS (SELECT 1 FROM public."PaymentExecutionOutboundLoanOffset" x WHERE x."crossPartyEvidenceFileId" = fid)
      OR EXISTS (SELECT 1 FROM public."OutboundLoanWriteOff" x WHERE x."evidenceFileId" = fid)
      OR EXISTS (SELECT 1 FROM public."LoanBilateralOffsetRecord" x WHERE x."evidenceFileId" = fid)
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
    OR EXISTS (SELECT 1 FROM public."PaymentExecutionOutboundLoanOffset" x WHERE x."crossPartyEvidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."OutboundLoanWriteOff" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."LoanBilateralOffsetRecord" x WHERE x."evidenceFileId" = fid)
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
    OR EXISTS (SELECT 1 FROM public."PaymentExecutionOutboundLoanOffset" x WHERE x."crossPartyEvidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."OutboundLoanWriteOff" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."LoanBilateralOffsetRecord" x WHERE x."evidenceFileId" = fid)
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
    OR EXISTS (SELECT 1 FROM public."PaymentExecutionOutboundLoanOffset" x WHERE x."crossPartyEvidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."OutboundLoanWriteOff" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."LoanBilateralOffsetRecord" x WHERE x."evidenceFileId" = fid)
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
    OR EXISTS (SELECT FROM public."PaymentExecutionOutboundLoanOffset" x WHERE x."crossPartyEvidenceFileId" = p_file)
    OR EXISTS (SELECT FROM public."OutboundLoanWriteOff" x WHERE x."evidenceFileId" = p_file)
    OR EXISTS (SELECT FROM public."LoanBilateralOffsetRecord" x WHERE x."evidenceFileId" = p_file)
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
    OR EXISTS (SELECT FROM public."PaymentExecutionOutboundLoanOffset" x WHERE x."crossPartyEvidenceFileId" = p_file)
    OR EXISTS (SELECT FROM public."OutboundLoanWriteOff" x WHERE x."evidenceFileId" = p_file)
    OR EXISTS (SELECT FROM public."LoanBilateralOffsetRecord" x WHERE x."evidenceFileId" = p_file)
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
    REVOKE ALL ON TABLE public."PaymentExecutionOutboundLoanOffset" FROM jiangkong_runtime;
    REVOKE ALL ON TABLE public."PaymentExecutionOutboundLoanOffsetSlice" FROM jiangkong_runtime;
    REVOKE ALL ON TABLE public."OutboundLoanWriteOff" FROM jiangkong_runtime;
    REVOKE ALL ON TABLE public."LoanBilateralOffsetRecord" FROM jiangkong_runtime;

    GRANT SELECT, INSERT, UPDATE ON TABLE public."PaymentExecutionOutboundLoanOffset" TO jiangkong_runtime;
    GRANT SELECT, INSERT, UPDATE ON TABLE public."PaymentExecutionOutboundLoanOffsetSlice" TO jiangkong_runtime;
    GRANT SELECT, INSERT, UPDATE ON TABLE public."OutboundLoanWriteOff" TO jiangkong_runtime;
    GRANT SELECT, INSERT, UPDATE ON TABLE public."LoanBilateralOffsetRecord" TO jiangkong_runtime;

    IF pg_catalog.has_table_privilege(runtime_oid, 'public."PaymentExecutionOutboundLoanOffset"', 'DELETE')
      OR pg_catalog.has_table_privilege(runtime_oid, 'public."PaymentExecutionOutboundLoanOffsetSlice"', 'DELETE')
      OR pg_catalog.has_table_privilege(runtime_oid, 'public."OutboundLoanWriteOff"', 'DELETE')
      OR pg_catalog.has_table_privilege(runtime_oid, 'public."LoanBilateralOffsetRecord"', 'DELETE') THEN
      RAISE EXCEPTION 'jiangkong_runtime must NOT hold DELETE privilege on Batch-2 outbound loan tables';
    END IF;
  END IF;

  IF backup_oid IS NOT NULL THEN
    REVOKE ALL ON TABLE public."PaymentExecutionOutboundLoanOffset" FROM jiangkong_backup_reader;
    REVOKE ALL ON TABLE public."PaymentExecutionOutboundLoanOffsetSlice" FROM jiangkong_backup_reader;
    REVOKE ALL ON TABLE public."OutboundLoanWriteOff" FROM jiangkong_backup_reader;
    REVOKE ALL ON TABLE public."LoanBilateralOffsetRecord" FROM jiangkong_backup_reader;

    GRANT SELECT ON TABLE public."PaymentExecutionOutboundLoanOffset" TO jiangkong_backup_reader;
    GRANT SELECT ON TABLE public."PaymentExecutionOutboundLoanOffsetSlice" TO jiangkong_backup_reader;
    GRANT SELECT ON TABLE public."OutboundLoanWriteOff" TO jiangkong_backup_reader;
    GRANT SELECT ON TABLE public."LoanBilateralOffsetRecord" TO jiangkong_backup_reader;
  END IF;
END
$$;

COMMIT;
