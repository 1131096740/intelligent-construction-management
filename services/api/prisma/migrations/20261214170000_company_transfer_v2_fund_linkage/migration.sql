-- Migration #397: Company Transfer V2 (2-node parallel approval) & Fund Account Linkage
-- Strictly follows #396 (20261214150000_principal_repayment_backfill_and_rolling_ledger).
-- Safety guarantees:
--   1. Runs inside a single transaction (BEGIN; ... COMMIT;) without CONCURRENTLY.
--   2. 100% backwards-compatible with V1 CompanyTransfer records (protocolVersion = 1).
--   3. Preserves SHA-256-sealed jg_file_business_binding_columns() and FileObject triggers;
--      follows Migration #385/#389/#396 dedicated cross-checked jg_efb_* file guard pattern.
--   4. All SECURITY DEFINER routines pin SET search_path = pg_catalog, public, pg_temp and
--      REVOKE ALL FROM PUBLIC (body-only back-patches on public_cash procs preserve exact grants).
--      Least-privilege runtime/backup grants follow S2-A.

BEGIN;

-- =============================================================================
-- 1. Upgrade CompanyTransfer schema for V2 protocol & optional bank/evidence
-- =============================================================================
ALTER TABLE public."CompanyTransfer"
  ADD COLUMN IF NOT EXISTS "protocolVersion" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS "accountRemark" TEXT,
  ALTER COLUMN "sourceAccountHash" DROP NOT NULL,
  ALTER COLUMN "destinationAccountHash" DROP NOT NULL,
  ALTER COLUMN "sourceAccountLast4" DROP NOT NULL,
  ALTER COLUMN "destinationAccountLast4" DROP NOT NULL,
  ALTER COLUMN "evidenceFileId" DROP NOT NULL,
  ALTER COLUMN "evidenceSha256" DROP NOT NULL;

ALTER TABLE public."CompanyTransfer"
  DROP CONSTRAINT IF EXISTS "CompanyTransfer_protocolVersion_check",
  DROP CONSTRAINT IF EXISTS "CompanyTransfer_protocol_fields_check",
  ADD CONSTRAINT "CompanyTransfer_protocolVersion_check" CHECK ("protocolVersion" IN (1, 2)),
  ADD CONSTRAINT "CompanyTransfer_protocol_fields_check" CHECK (
    (
      "protocolVersion" = 1
      AND "sourceAccountHash" IS NOT NULL
      AND "destinationAccountHash" IS NOT NULL
      AND "sourceAccountLast4" IS NOT NULL
      AND "destinationAccountLast4" IS NOT NULL
      AND "evidenceFileId" IS NOT NULL
      AND "evidenceSha256" IS NOT NULL
    )
    OR (
      "protocolVersion" = 2
      AND (("evidenceFileId" IS NULL) = ("evidenceSha256" IS NULL))
      AND (("sourceAccountHash" IS NULL) = ("sourceAccountLast4" IS NULL))
      AND (("destinationAccountHash" IS NULL) = ("destinationAccountLast4" IS NULL))
    )
  );

-- =============================================================================
-- 2. Upgrade CompanyTransfer approval & event guards (V1 preserved, V2 2-node parallel)
-- =============================================================================
CREATE OR REPLACE FUNCTION public.guard_company_transfer()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  a public."ApprovalInstance"%ROWTYPE;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'company_transfer_immutable';
  END IF;
  IF TG_OP = 'UPDATE' AND (to_jsonb(NEW) - ARRAY['status', 'approvalInstanceId', 'approvedByUserId', 'approvedAt'])
    IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'approvalInstanceId', 'approvedByUserId', 'approvedAt']) THEN
    RAISE EXCEPTION 'company_transfer_terms_immutable';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD."status" <> 'submitted' THEN
    RAISE EXCEPTION 'company_transfer_decision_final';
  END IF;
  IF NEW."status" = 'approved' THEN
    SELECT * INTO a FROM public."ApprovalInstance" WHERE "id" = NEW."approvalInstanceId";
    IF a."businessType" IS DISTINCT FROM 'company_transfer'
      OR a."businessId" IS DISTINCT FROM NEW."id"
      OR a."status" IS DISTINCT FROM 'approved'
      OR NEW."approvedByUserId" IS NULL
      OR (NEW."protocolVersion" = 1 AND NOT NEW."requiresParallelRepaymentApproval" AND NEW."approvedByUserId" = NEW."applicantUserId")
      OR NEW."approvedAt" IS NULL
      OR NOT EXISTS (
        SELECT 1
        FROM public."ApprovalActionLog"
        WHERE "approvalInstanceId" = a."id"
          AND "action" = 'approve'
          AND "actorUserId" = NEW."approvedByUserId"
          AND "approvedRoleKey" IN ('chairman', 'general_manager')
          AND "signatureVersionIdSnapshot" IS NOT NULL
      ) THEN
      RAISE EXCEPTION 'company_transfer_leader_approval_required';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.guard_company_proxy_repayment_approval()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  approval public."ApprovalInstance"%ROWTYPE;
  duty RECORD;
  node JSONB;
BEGIN
  IF NEW."protocolVersion" = 2 THEN
    IF TG_OP = 'UPDATE' AND NEW."approvalInstanceId" IS DISTINCT FROM OLD."approvalInstanceId" THEN
      RAISE EXCEPTION 'company_transfer_v2_approval_round_immutable';
    END IF;

    SELECT * INTO approval FROM public."ApprovalInstance" WHERE "id" = NEW."approvalInstanceId";
    IF approval."businessType" IS DISTINCT FROM 'company_transfer'
      OR approval."businessId" IS DISTINCT FROM NEW."id"
      OR approval."flowType" IS DISTINCT FROM 'company_transfer.approve'
      OR approval."applicantUserId" IS DISTINCT FROM NEW."applicantUserId"
      OR jsonb_typeof(approval."frozenNodes") IS DISTINCT FROM 'array'
    THEN
      RAISE EXCEPTION 'company_transfer_v2_approval_round_required';
    END IF;
    IF jsonb_array_length(approval."frozenNodes") <> 2 THEN
      RAISE EXCEPTION 'company_transfer_v2_two_duties_required';
    END IF;

    FOR duty IN SELECT * FROM (VALUES
      (0, ARRAY['finance_director'], '{"finance_director":"global"}'::jsonb),
      (1, ARRAY['chairman','general_manager'], '{"chairman":"global","general_manager":"global"}'::jsonb)
    ) AS duties(index, roles, scopes)
    LOOP
      node := approval."frozenNodes" -> duty.index;
      IF node -> 'protocolVersion' IS DISTINCT FROM '1'::jsonb
        OR node ->> 'executionMode' IS DISTINCT FROM 'parallel'
        OR node ->> 'mode' IS DISTINCT FROM 'any'
        OR node -> 'roleKeys' IS DISTINCT FROM to_jsonb(duty.roles)
        OR node -> 'roleScopesByRole' IS DISTINCT FROM duty.scopes
      THEN
        RAISE EXCEPTION 'company_transfer_v2_duty_protocol_required';
      END IF;
      IF TG_OP = 'INSERT' AND (NEW."status" <> 'submitted' OR node -> 'approvedRoleKeys' IS DISTINCT FROM '[]'::jsonb) THEN
        RAISE EXCEPTION 'company_transfer_v2_initial_duties_must_be_pending';
      END IF;
      IF NEW."status" = 'approved' AND NOT EXISTS (
        SELECT 1 FROM public."ApprovalActionLog" signed
        WHERE signed."approvalInstanceId" = approval."id"
          AND signed."action" = 'approve'
          AND (
            signed."actorUserId" <> NEW."applicantUserId"
            OR (signed."metadata" -> 'selfReview' = 'true'::jsonb
              AND length(btrim(signed."metadata" ->> 'selfReviewReason')) > 0)
          )
          AND signed."approvedRoleKey" = ANY(duty.roles)
          AND signed."signatureVersionIdSnapshot" IS NOT NULL
          AND signed."metadata" -> 'nodeIndex' = to_jsonb(duty.index)
          AND node -> 'approvedRoleKeys' = jsonb_build_array(signed."approvedRoleKey")
          AND (duty.index <> 1 OR signed."actorUserId" = NEW."approvedByUserId")
      ) THEN
        RAISE EXCEPTION 'company_transfer_v2_two_signed_duties_required';
      END IF;
    END LOOP;
    RETURN NEW;
  END IF;

  -- Legacy protocolVersion = 1 rules preserved intact
  IF TG_OP = 'INSERT' AND NEW."requiresParallelRepaymentApproval" IS DISTINCT FROM (
    NEW."kind" = 'repayment' AND NEW."sourceProjectId" IS NOT NULL
    AND NEW."sourceProjectId" IS NOT DISTINCT FROM NEW."destinationProjectId"
    AND (
      NEW."originalProxyId" IS NOT NULL OR NEW."originalInterEntityRelationshipId" IS NOT NULL
      OR NEW."originalOperationalPaymentId" IS NOT NULL
      OR EXISTS (SELECT 1 FROM public."FundMovementRelationshipEntry" move
        WHERE move."id" = NEW."originalFundMovementRelationshipId" AND move."entryKind" = 'proxy_payment')
    )
  ) THEN
    RAISE EXCEPTION 'company_proxy_repayment_parallel_approval_required';
  END IF;
  IF NOT NEW."requiresParallelRepaymentApproval" THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW."approvalInstanceId" IS DISTINCT FROM OLD."approvalInstanceId" THEN
    RAISE EXCEPTION 'company_proxy_repayment_approval_round_immutable';
  END IF;

  SELECT * INTO approval FROM public."ApprovalInstance" WHERE "id" = NEW."approvalInstanceId";
  IF approval."businessType" IS DISTINCT FROM 'company_transfer'
    OR approval."businessId" IS DISTINCT FROM NEW."id"
    OR approval."flowType" IS DISTINCT FROM 'company_transfer.approve'
    OR approval."applicantUserId" IS DISTINCT FROM NEW."applicantUserId"
    OR jsonb_typeof(approval."frozenNodes") IS DISTINCT FROM 'array'
  THEN
    RAISE EXCEPTION 'company_proxy_repayment_approval_round_required';
  END IF;
  IF jsonb_array_length(approval."frozenNodes") <> 4 THEN
    RAISE EXCEPTION 'company_proxy_repayment_four_duties_required';
  END IF;

  FOR duty IN SELECT * FROM (VALUES
    (0, ARRAY['comprehensive_director'], '{"comprehensive_director":"global"}'::jsonb),
    (1, ARRAY['project_manager'], '{"project_manager":"project"}'::jsonb),
    (2, ARRAY['finance_director'], '{"finance_director":"global"}'::jsonb),
    (3, ARRAY['chairman','general_manager'], '{"chairman":"global","general_manager":"global"}'::jsonb)
  ) AS duties(index, roles, scopes)
  LOOP
    node := approval."frozenNodes" -> duty.index;
    IF node -> 'protocolVersion' IS DISTINCT FROM '1'::jsonb
      OR node ->> 'executionMode' IS DISTINCT FROM 'parallel'
      OR node ->> 'mode' IS DISTINCT FROM 'any'
      OR node -> 'roleKeys' IS DISTINCT FROM to_jsonb(duty.roles)
      OR node -> 'roleScopesByRole' IS DISTINCT FROM duty.scopes
    THEN
      RAISE EXCEPTION 'company_proxy_repayment_duty_protocol_required';
    END IF;
    IF TG_OP = 'INSERT' AND (NEW."status" <> 'submitted' OR node -> 'approvedRoleKeys' IS DISTINCT FROM '[]'::jsonb) THEN
      RAISE EXCEPTION 'company_proxy_repayment_initial_duties_must_be_pending';
    END IF;
    IF NEW."status" = 'approved' AND NOT EXISTS (
      SELECT 1 FROM public."ApprovalActionLog" signed
      WHERE signed."approvalInstanceId" = approval."id"
        AND signed."action" = 'approve'
        AND (
          signed."actorUserId" <> NEW."applicantUserId"
          OR (signed."metadata" -> 'selfReview' = 'true'::jsonb
            AND length(btrim(signed."metadata" ->> 'selfReviewReason')) > 0)
        )
        AND signed."approvedRoleKey" = ANY(duty.roles)
        AND signed."signatureVersionIdSnapshot" IS NOT NULL
        AND signed."metadata" -> 'nodeIndex' = to_jsonb(duty.index)
        AND node -> 'approvedRoleKeys' = jsonb_build_array(signed."approvedRoleKey")
        AND (duty.index <> 3 OR signed."actorUserId" = NEW."approvedByUserId")
    ) THEN
      RAISE EXCEPTION 'company_proxy_repayment_four_signed_duties_required';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.guard_company_transfer_event()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  t public."CompanyTransfer"%ROWTYPE;
  o public."VerifiedBankTransactionObservation"%ROWTYPE;
  r public."ContractBankVerificationRequest"%ROWTYPE;
  original public."CompanyTransferEvent"%ROWTYPE;
  receipt public."CompanyTransferEvent"%ROWTYPE;
  expected_company TEXT;
  expected_project TEXT;
  expected_account TEXT;
  used BIGINT;
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'company_transfer_event_immutable'; END IF;
  PERFORM public."assertOperatingLedgerWriteContext"(NEW."recordedByUserId");
  SELECT * INTO t FROM public."CompanyTransfer" WHERE "id" = NEW."transferId" FOR UPDATE;
  IF t."protocolVersion" IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'company_transfer_v2_uses_registered_execution'; END IF;
  IF t."status" IS DISTINCT FROM 'approved' THEN RAISE EXCEPTION 'company_transfer_not_approved'; END IF;
  SELECT * INTO o FROM public."VerifiedBankTransactionObservation" WHERE "id" = NEW."observationId" FOR UPDATE;
  SELECT * INTO r FROM public."ContractBankVerificationRequest" WHERE "observationId" = o."id" AND "status" = 'confirmed';
  expected_company := CASE WHEN NEW."kind" = 'incoming' THEN t."destinationCompanyId" ELSE t."sourceCompanyId" END;
  expected_project := CASE WHEN NEW."kind" = 'incoming' THEN t."destinationProjectId" ELSE t."sourceProjectId" END;
  expected_account := CASE WHEN NEW."kind" = 'incoming' THEN t."destinationAccountHash" ELSE t."sourceAccountHash" END;
  IF r."id" IS NULL OR r."companyEntityId" <> expected_company OR r."projectId" IS DISTINCT FROM expected_project OR r."accountHash" <> expected_account OR o."amountCents" <> NEW."amountCents" OR o."occurredAt" <> NEW."occurredAt" OR o."direction" <> (CASE WHEN NEW."kind" = 'outgoing' THEN 'outflow' ELSE 'inflow' END) THEN RAISE EXCEPTION 'company_transfer_bank_mismatch'; END IF;
  IF NEW."kind" = 'outgoing' THEN
    SELECT coalesce(sum("amountCents"), 0) INTO used FROM public."CompanyTransferEvent" WHERE "transferId" = t."id" AND "kind" = 'outgoing';
    IF used + NEW."amountCents" > t."amountCents" THEN RAISE EXCEPTION 'company_transfer_approved_capacity'; END IF;
  ELSE
    SELECT * INTO original FROM public."CompanyTransferEvent" WHERE "id" = NEW."outgoingEventId";
    IF original."transferId" IS DISTINCT FROM t."id" OR original."kind" IS DISTINCT FROM 'outgoing' OR NEW."occurredAt" < original."occurredAt" OR NEW."recordedByUserId" = original."recordedByUserId" THEN RAISE EXCEPTION 'company_transfer_independent_reconciliation_required'; END IF;
    IF NEW."returnedIncomingEventId" IS NULL THEN
      SELECT coalesce(sum("amountCents"), 0) INTO used FROM public."CompanyTransferEvent"
        WHERE "outgoingEventId" = original.id AND "returnedIncomingEventId" IS NULL;
      IF used + NEW."amountCents" > original."amountCents" THEN RAISE EXCEPTION 'company_transfer_receipt_capacity'; END IF;
    ELSE
      SELECT * INTO receipt FROM public."CompanyTransferEvent" WHERE id = NEW."returnedIncomingEventId";
      IF NEW.kind <> 'returned' OR t.kind <> 'repayment'
        OR o."holderCompanyEntityId" IS DISTINCT FROM t."sourceCompanyId"
        OR t."repaymentDebtorCompanyId" IS NULL
        OR t."repaymentDebtorCompanyId" IN (t."sourceCompanyId", t."destinationCompanyId")
        OR receipt.kind IS DISTINCT FROM 'incoming'
        OR receipt."transferId" IS DISTINCT FROM t.id
        OR receipt."outgoingEventId" IS DISTINCT FROM original.id
        OR NEW."occurredAt" < receipt."occurredAt"
        OR NOT EXISTS (SELECT 1 FROM public."CompanyTransferBankClaim" claim
          WHERE claim."eventId" = receipt.id AND claim."observationId" = receipt."observationId")
      THEN RAISE EXCEPTION 'company_transfer_settled_return_source_mismatch'; END IF;
      SELECT coalesce(sum("amountCents"), 0) INTO used FROM public."CompanyTransferEvent"
        WHERE "returnedIncomingEventId" = receipt.id;
      IF used + NEW."amountCents" > receipt."amountCents" THEN
        RAISE EXCEPTION 'company_transfer_settled_return_capacity';
      END IF;
    END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM public."VerifiedBankTransactionObservation" observed JOIN public."CompanyEntity" c ON c."id" = observed."holderCompanyEntityId" WHERE observed."id" = NEW."observationId" AND NOT c."isActive") AND t."kind" <> 'repayment' THEN RAISE EXCEPTION 'inactive_company_repayment_only'; END IF;
  RETURN NEW;
END;
$$;

-- =============================================================================
-- 3. Extend FundAccountBalanceRegistration_transfer_kind_check with V2 kinds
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
      'company_transfer_in_reversal'
    ) AND "transferId" IS NULL AND "approvalInstanceId" IS NULL AND "version" > 1 AND "previousRegistrationId" IS NOT NULL AND "status" = 'confirmed' AND "balanceYuan" IS NOT NULL)
  );

-- =============================================================================
-- 4. Create RegisteredCompanyTransferExecution & Allocation tables
-- =============================================================================
CREATE TABLE public."RegisteredCompanyTransferExecution" (
  "id" TEXT PRIMARY KEY,
  "transferId" TEXT NOT NULL REFERENCES public."CompanyTransfer"("id") ON DELETE RESTRICT,
  "sourceAccountId" TEXT NOT NULL REFERENCES public."RegisteredFundAccount"("id") ON DELETE RESTRICT,
  "destinationAccountId" TEXT NOT NULL REFERENCES public."RegisteredFundAccount"("id") ON DELETE RESTRICT,
  "sourcePreviousRegistrationId" TEXT NOT NULL REFERENCES public."FundAccountBalanceRegistration"("id") ON DELETE RESTRICT,
  "sourceRegistrationId" TEXT NOT NULL UNIQUE REFERENCES public."FundAccountBalanceRegistration"("id") ON DELETE RESTRICT,
  "destinationPreviousRegistrationId" TEXT NOT NULL REFERENCES public."FundAccountBalanceRegistration"("id") ON DELETE RESTRICT,
  "destinationRegistrationId" TEXT NOT NULL UNIQUE REFERENCES public."FundAccountBalanceRegistration"("id") ON DELETE RESTRICT,
  "amountCents" BIGINT NOT NULL CHECK ("amountCents" > 0),
  "paidOn" TEXT NOT NULL CHECK ("paidOn" ~ '^\d{4}-\d{2}-\d{2}$'),
  "voucherFileId" TEXT NOT NULL UNIQUE REFERENCES public."FileObject"("id") ON DELETE RESTRICT,
  "voucherSha256" TEXT NOT NULL CHECK (length(btrim("voucherSha256")) > 0),
  "executedByUserId" TEXT NOT NULL REFERENCES public."User"("id") ON DELETE RESTRICT,
  "executedAsDirectorProxy" BOOLEAN NOT NULL DEFAULT FALSE,
  "directorProxyReason" TEXT,
  "status" TEXT NOT NULL DEFAULT 'confirmed' CHECK ("status" IN ('confirmed', 'reversed')),
  "reversedAt" TIMESTAMP(3),
  "reversedByUserId" TEXT REFERENCES public."User"("id") ON DELETE RESTRICT,
  "reversalReason" TEXT,
  "reversalIdempotencyKey" TEXT UNIQUE,
  "reversalRequestFingerprint" TEXT,
  "sourceReversalRegistrationId" TEXT UNIQUE REFERENCES public."FundAccountBalanceRegistration"("id") ON DELETE RESTRICT,
  "destinationReversalRegistrationId" TEXT UNIQUE REFERENCES public."FundAccountBalanceRegistration"("id") ON DELETE RESTRICT,
  "idempotencyKey" TEXT NOT NULL UNIQUE,
  "requestFingerprint" TEXT NOT NULL CHECK ("requestFingerprint" ~ '^[a-f0-9]{64}$'),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "RegCompanyTransferExec_accounts_distinct_chk"
    CHECK ("sourceAccountId" <> "destinationAccountId"),
  CONSTRAINT "RegCompanyTransferExec_director_proxy_chk"
    CHECK (
      ("executedAsDirectorProxy" = FALSE AND "directorProxyReason" IS NULL)
      OR ("executedAsDirectorProxy" = TRUE AND "directorProxyReason" IS NOT NULL AND length(btrim("directorProxyReason")) BETWEEN 2 AND 500)
    ),
  CONSTRAINT "RegCompanyTransferExec_reversal_tuple_chk"
    CHECK (
      (
        "status" = 'confirmed'
        AND "reversedAt" IS NULL
        AND "reversedByUserId" IS NULL
        AND "reversalReason" IS NULL
        AND "reversalIdempotencyKey" IS NULL
        AND "reversalRequestFingerprint" IS NULL
        AND "sourceReversalRegistrationId" IS NULL
        AND "destinationReversalRegistrationId" IS NULL
      )
      OR (
        "status" = 'reversed'
        AND "reversedAt" IS NOT NULL
        AND "reversedByUserId" IS NOT NULL
        AND "reversalReason" IS NOT NULL AND length(btrim("reversalReason")) > 0
        AND "reversalIdempotencyKey" IS NOT NULL AND length(btrim("reversalIdempotencyKey")) > 0
        AND "reversalRequestFingerprint" IS NOT NULL AND "reversalRequestFingerprint" ~ '^[a-f0-9]{64}$'
        AND "sourceReversalRegistrationId" IS NOT NULL
        AND "destinationReversalRegistrationId" IS NOT NULL
      )
    )
);

CREATE INDEX "RegCompanyTransferExec_transfer_status_created_idx"
  ON public."RegisteredCompanyTransferExecution"("transferId", "status", "createdAt");
CREATE INDEX "RegCompanyTransferExec_srcAccount_created_idx"
  ON public."RegisteredCompanyTransferExecution"("sourceAccountId", "createdAt");
CREATE INDEX "RegCompanyTransferExec_dstAccount_created_idx"
  ON public."RegisteredCompanyTransferExecution"("destinationAccountId", "createdAt");

REVOKE ALL ON TABLE public."RegisteredCompanyTransferExecution" FROM PUBLIC;

CREATE TABLE public."RegisteredCompanyTransferExecutionAllocation" (
  "executionId" TEXT NOT NULL REFERENCES public."RegisteredCompanyTransferExecution"("id") ON DELETE RESTRICT,
  "sourceBatchId" TEXT NOT NULL REFERENCES public."FundAccountSourceBatch"("id") ON DELETE RESTRICT,
  "receivedSourceBatchId" TEXT NOT NULL UNIQUE REFERENCES public."FundAccountSourceBatch"("id") ON DELETE RESTRICT,
  "amountCents" BIGINT NOT NULL CHECK ("amountCents" > 0),
  PRIMARY KEY ("executionId", "sourceBatchId")
);

CREATE INDEX "RegCompanyTransferExecAlloc_sourceBatchId_idx"
  ON public."RegisteredCompanyTransferExecutionAllocation"("sourceBatchId");

REVOKE ALL ON TABLE public."RegisteredCompanyTransferExecutionAllocation" FROM PUBLIC;

-- =============================================================================
-- 5. Immutability, Predecessor, Conservation & Reversal DB Triggers
-- =============================================================================
CREATE OR REPLACE FUNCTION public."jg_registered_company_transfer_execution_immutable"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'registered_company_transfer_execution_immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD."status" <> 'confirmed' OR NEW."status" <> 'reversed' THEN
    RAISE EXCEPTION 'registered_company_transfer_execution_only_confirmed_to_reversed' USING ERRCODE = '23514';
  END IF;
  IF (to_jsonb(NEW) - ARRAY[
      'status',
      'reversedAt',
      'reversedByUserId',
      'reversalReason',
      'reversalIdempotencyKey',
      'reversalRequestFingerprint',
      'sourceReversalRegistrationId',
      'destinationReversalRegistrationId'
    ])
    IS DISTINCT FROM
    (to_jsonb(OLD) - ARRAY[
      'status',
      'reversedAt',
      'reversedByUserId',
      'reversalReason',
      'reversalIdempotencyKey',
      'reversalRequestFingerprint',
      'sourceReversalRegistrationId',
      'destinationReversalRegistrationId'
    ]) THEN
    RAISE EXCEPTION 'registered_company_transfer_execution_core_facts_immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public."jg_registered_company_transfer_execution_immutable"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "RegisteredCompanyTransferExecution_immutable" ON public."RegisteredCompanyTransferExecution";
CREATE TRIGGER "RegisteredCompanyTransferExecution_immutable"
  BEFORE UPDATE OR DELETE ON public."RegisteredCompanyTransferExecution"
  FOR EACH ROW EXECUTE FUNCTION public."jg_registered_company_transfer_execution_immutable"();

CREATE OR REPLACE FUNCTION public."jg_registered_company_transfer_allocation_guard"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'registered_company_transfer_allocation_immutable' USING ERRCODE = '23514';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM public."RegisteredCompanyTransferExecution" exec
    WHERE exec."id" = NEW."executionId"
      AND exec.xmin::text = (txid_current() % 4294967296)::text
  ) THEN
    RAISE EXCEPTION 'registered_company_transfer_allocation_requires_same_tx' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public."jg_registered_company_transfer_allocation_guard"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "RegisteredCompanyTransferExecutionAllocation_guard" ON public."RegisteredCompanyTransferExecutionAllocation";
CREATE TRIGGER "RegisteredCompanyTransferExecutionAllocation_guard"
  BEFORE INSERT OR UPDATE OR DELETE ON public."RegisteredCompanyTransferExecutionAllocation"
  FOR EACH ROW EXECUTE FUNCTION public."jg_registered_company_transfer_allocation_guard"();

-- Predecessor & locked company account guard on FundAccountBalanceRegistration
CREATE OR REPLACE FUNCTION public."jg_company_transfer_registration_predecessor"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  known public."FundAccountBalanceRegistration";
  actor_is_finance_staff BOOLEAN := FALSE;
  actor_is_finance_director BOOLEAN := FALSE;
BEGIN
  IF NEW."kind" NOT IN (
    'company_transfer_out',
    'company_transfer_in',
    'company_transfer_out_reversal',
    'company_transfer_in_reversal'
  ) THEN
    RETURN NEW;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public."RegisteredFundAccount" account
    WHERE account."id" = NEW."accountId"
      AND account."kind" = 'company'
      AND account."companyEntityId" IS NOT NULL
      AND account.xmin::text = (txid_current() % 4294967296)::text
      AND NEW."confirmedByUserId" = NEW."createdByUserId"
  ) THEN
    RAISE EXCEPTION 'company_transfer_requires_locked_company_account' USING ERRCODE = '42501';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public."User" actor
    JOIN public."UserPosition" assignment ON assignment."userId" = actor."id" AND assignment."projectId" IS NULL
    JOIN public."Position" position ON position."id" = assignment."positionId" AND position."key" = 'finance_staff'
    WHERE actor."id" = NEW."createdByUserId" AND actor."isActive"
  ) INTO actor_is_finance_staff;

  SELECT EXISTS (
    SELECT 1
    FROM public."User" actor
    JOIN public."UserPosition" assignment ON assignment."userId" = actor."id" AND assignment."projectId" IS NULL
    JOIN public."Position" position ON position."id" = assignment."positionId" AND position."key" = 'finance_director'
    WHERE actor."id" = NEW."createdByUserId" AND actor."isActive"
  ) INTO actor_is_finance_director;

  IF NEW."kind" IN ('company_transfer_out', 'company_transfer_in') THEN
    IF NOT (actor_is_finance_staff OR actor_is_finance_director) THEN
      RAISE EXCEPTION 'company_transfer_execution_requires_global_finance' USING ERRCODE = '42501';
    END IF;
  ELSE
    IF NOT actor_is_finance_director THEN
      RAISE EXCEPTION 'company_transfer_reversal_requires_global_finance_director' USING ERRCODE = '42501';
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public."FundAccountBalanceRegistration" pending
    WHERE pending."accountId" = NEW."accountId"
      AND pending."status" = 'pending_review'
  ) THEN
    RAISE EXCEPTION 'company_transfer_blocked_by_pending_balance_review' USING ERRCODE = '23514';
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
    OR NEW."balanceYuan" < 0 THEN
    RAISE EXCEPTION 'company_transfer_predecessor_mismatch' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public."jg_company_transfer_registration_predecessor"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "FundAccountBalanceRegistration_company_transfer_predecessor" ON public."FundAccountBalanceRegistration";
CREATE TRIGGER "FundAccountBalanceRegistration_company_transfer_predecessor"
  BEFORE INSERT ON public."FundAccountBalanceRegistration"
  FOR EACH ROW
  WHEN (NEW."kind" IN ('company_transfer_out', 'company_transfer_in', 'company_transfer_out_reversal', 'company_transfer_in_reversal'))
  EXECUTE FUNCTION public."jg_company_transfer_registration_predecessor"();

-- Deferred conservation, capacity, date, provenance & proxy check for V2 execution
CREATE OR REPLACE FUNCTION public."jg_registered_company_transfer_execution_check"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  exec public."RegisteredCompanyTransferExecution";
  transfer public."CompanyTransfer";
  src_prior public."FundAccountBalanceRegistration";
  src_reg public."FundAccountBalanceRegistration";
  dst_prior public."FundAccountBalanceRegistration";
  dst_reg public."FundAccountBalanceRegistration";
  expected_yuan NUMERIC(24,4);
  confirmed_total BIGINT;
  alloc_total BIGINT;
  alloc_count INTEGER;
  actor_is_finance_staff BOOLEAN := FALSE;
  alloc_row RECORD;
  held_transfer_yuan NUMERIC(24,4);
  legacy_alloc_yuan NUMERIC(24,4);
  src_batch_yuan NUMERIC(24,4);
BEGIN
  IF TG_TABLE_NAME = 'FundAccountBalanceRegistration' THEN
    IF NEW."kind" = 'company_transfer_out' THEN
      SELECT * INTO exec FROM public."RegisteredCompanyTransferExecution" WHERE "sourceRegistrationId" = NEW."id";
    ELSIF NEW."kind" = 'company_transfer_in' THEN
      SELECT * INTO exec FROM public."RegisteredCompanyTransferExecution" WHERE "destinationRegistrationId" = NEW."id";
    ELSE
      RETURN NULL;
    END IF;
    IF exec."id" IS NULL THEN
      RAISE EXCEPTION 'company_transfer_registration_requires_execution_fact' USING ERRCODE = '23514';
    END IF;
  ELSE
    SELECT * INTO STRICT exec FROM public."RegisteredCompanyTransferExecution" WHERE "id" = NEW."id";
  END IF;

  SELECT * INTO STRICT transfer FROM public."CompanyTransfer" WHERE "id" = exec."transferId";
  IF transfer."protocolVersion" <> 2 OR transfer."status" <> 'approved' THEN
    RAISE EXCEPTION 'company_transfer_v2_approved_required' USING ERRCODE = '23514';
  END IF;

  -- Verify global finance_staff vs finance_director proxy rule
  SELECT EXISTS (
    SELECT 1
    FROM public."User" actor
    JOIN public."UserPosition" assignment ON assignment."userId" = actor."id" AND assignment."projectId" IS NULL
    JOIN public."Position" position ON position."id" = assignment."positionId" AND position."key" = 'finance_staff'
    WHERE actor."id" = exec."executedByUserId" AND actor."isActive"
  ) INTO actor_is_finance_staff;

  IF NOT actor_is_finance_staff AND NOT exec."executedAsDirectorProxy" THEN
    RAISE EXCEPTION 'company_transfer_director_proxy_flag_required' USING ERRCODE = '23514';
  END IF;

  -- Verify source & destination accounts match transfer companies
  IF NOT EXISTS (
    SELECT 1 FROM public."RegisteredFundAccount" a
    WHERE a."id" = exec."sourceAccountId" AND a."kind" = 'company' AND a."companyEntityId" = transfer."sourceCompanyId"
  ) OR NOT EXISTS (
    SELECT 1 FROM public."RegisteredFundAccount" a
    WHERE a."id" = exec."destinationAccountId" AND a."kind" = 'company' AND a."companyEntityId" = transfer."destinationCompanyId"
  ) THEN
    RAISE EXCEPTION 'company_transfer_accounts_do_not_match_companies' USING ERRCODE = '23514';
  END IF;

  -- Approved capacity check across all confirmed V2 executions
  SELECT coalesce(sum("amountCents"), 0) INTO confirmed_total
  FROM public."RegisteredCompanyTransferExecution"
  WHERE "transferId" = transfer."id" AND "status" = 'confirmed';
  IF confirmed_total > transfer."amountCents" THEN
    RAISE EXCEPTION 'company_transfer_v2_approved_capacity_exceeded' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO STRICT src_prior FROM public."FundAccountBalanceRegistration" WHERE "id" = exec."sourcePreviousRegistrationId";
  SELECT * INTO STRICT src_reg FROM public."FundAccountBalanceRegistration" WHERE "id" = exec."sourceRegistrationId";
  SELECT * INTO STRICT dst_prior FROM public."FundAccountBalanceRegistration" WHERE "id" = exec."destinationPreviousRegistrationId";
  SELECT * INTO STRICT dst_reg FROM public."FundAccountBalanceRegistration" WHERE "id" = exec."destinationRegistrationId";

  expected_yuan := (exec."amountCents"::numeric / 100)::numeric(24,4);

  IF src_reg."kind" <> 'company_transfer_out'
    OR dst_reg."kind" <> 'company_transfer_in'
    OR src_reg."accountId" <> exec."sourceAccountId"
    OR src_prior."accountId" <> exec."sourceAccountId"
    OR src_reg."previousRegistrationId" IS DISTINCT FROM src_prior."id"
    OR dst_reg."accountId" <> exec."destinationAccountId"
    OR dst_prior."accountId" <> exec."destinationAccountId"
    OR dst_reg."previousRegistrationId" IS DISTINCT FROM dst_prior."id"
    OR src_reg."createdByUserId" <> exec."executedByUserId"
    OR dst_reg."createdByUserId" <> exec."executedByUserId"
    OR src_prior."balanceYuan" IS NULL
    OR dst_prior."balanceYuan" IS NULL
    OR exec."paidOn" < src_prior."asOfDate"
    OR exec."paidOn" < dst_prior."asOfDate"
    OR src_reg."balanceYuan" < 0
    OR src_reg."balanceYuan" <> src_prior."balanceYuan" - expected_yuan
    OR dst_reg."balanceYuan" <> dst_prior."balanceYuan" + expected_yuan THEN
    RAISE EXCEPTION 'company_transfer_v2_balance_or_date_conservation_failed' USING ERRCODE = '23514';
  END IF;

  SELECT coalesce(sum("amountCents"), 0), count(*)::int
  INTO alloc_total, alloc_count
  FROM public."RegisteredCompanyTransferExecutionAllocation"
  WHERE "executionId" = exec."id";

  IF alloc_count <= 0 OR alloc_total <> exec."amountCents" THEN
    RAISE EXCEPTION 'company_transfer_v2_allocation_sum_mismatch' USING ERRCODE = '23514';
  END IF;

  -- Check every source batch belongs to src_prior and has sufficient unencumbered available balance
  FOR alloc_row IN
    SELECT a."sourceBatchId", a."receivedSourceBatchId", a."amountCents",
           (a."amountCents"::numeric / 100)::numeric(24,4) AS alloc_yuan,
           sb."registrationId" AS src_batch_reg_id,
           sb."amountYuan" AS src_batch_amount_yuan,
           sb."sourceStatus" AS src_status,
           sb."sourceName" AS src_name,
           sb."projectStatus" AS src_proj_status,
           sb."projectId" AS src_proj_id
    FROM public."RegisteredCompanyTransferExecutionAllocation" a
    JOIN public."FundAccountSourceBatch" sb ON sb."id" = a."sourceBatchId"
    WHERE a."executionId" = exec."id"
  LOOP
    IF alloc_row.src_batch_reg_id <> src_prior."id" THEN
      RAISE EXCEPTION 'company_transfer_v2_source_batch_not_in_prior' USING ERRCODE = '23514';
    END IF;

    -- Compute held transfer + uncovered legacy payment occupancy on this source batch's ancestor chain
    WITH RECURSIVE ancestors("batchId", visited) AS (
      SELECT alloc_row."sourceBatchId", ARRAY[alloc_row."sourceBatchId"]
      UNION ALL
      SELECT parent."previousSourceBatchId", ancestors.visited || parent."previousSourceBatchId"
      FROM ancestors
      JOIN public."FundAccountSourceBatch" parent ON parent."id" = ancestors."batchId"
      WHERE parent."previousSourceBatchId" IS NOT NULL
        AND NOT parent."previousSourceBatchId" = ANY(ancestors.visited)
    )
    SELECT coalesce(sum(line."amountYuan"), 0)
    INTO held_transfer_yuan
    FROM public."RegisteredFundTransferLine" line
    JOIN public."RegisteredFundTransfer" tr ON tr."id" = line."transferId"
    JOIN ancestors anc ON anc."batchId" = line."sourceBatchId"
    WHERE tr."sourceAccountId" = exec."sourceAccountId"
      AND tr."status" IN ('pending_receipt', 'rejected_held');

    WITH RECURSIVE ancestors("batchId", visited) AS (
      SELECT alloc_row."sourceBatchId", ARRAY[alloc_row."sourceBatchId"]
      UNION ALL
      SELECT parent."previousSourceBatchId", ancestors.visited || parent."previousSourceBatchId"
      FROM ancestors
      JOIN public."FundAccountSourceBatch" parent ON parent."id" = ancestors."batchId"
      WHERE parent."previousSourceBatchId" IS NOT NULL
        AND NOT parent."previousSourceBatchId" = ANY(ancestors.visited)
    )
    SELECT coalesce(sum(pa."amountCents"), 0)::numeric / 100
    INTO legacy_alloc_yuan
    FROM public."RegisteredFundPaymentAllocation" pa
    JOIN ancestors anc ON anc."batchId" = pa."sourceBatchId"
    WHERE pa."accountId" = exec."sourceAccountId"
      AND NOT (pa."executionId" = ANY(coalesce(src_prior."coveredExecutionIds", ARRAY[]::TEXT[])));

    src_batch_yuan := alloc_row.src_batch_amount_yuan - held_transfer_yuan - legacy_alloc_yuan;
    IF src_batch_yuan < alloc_row.alloc_yuan THEN
      RAISE EXCEPTION 'company_transfer_v2_source_batch_insufficient_available' USING ERRCODE = '23514';
    END IF;

    -- Verify receivedSourceBatch in dst_reg and provenance rules
    IF NOT EXISTS (
      SELECT 1
      FROM public."FundAccountSourceBatch" rb
      WHERE rb."id" = alloc_row."receivedSourceBatchId"
        AND rb."registrationId" = dst_reg."id"
        AND rb."previousSourceBatchId" IS NULL
        AND rb."receivedTransferLineId" IS NULL
        AND rb."amountYuan" = alloc_row.alloc_yuan
        AND (
          (
            transfer."kind" = 'storage'
            AND rb."sourceStatus" = alloc_row.src_status
            AND rb."sourceName" IS NOT DISTINCT FROM alloc_row.src_name
            AND rb."projectStatus" = alloc_row.src_proj_status
            AND rb."projectId" IS NOT DISTINCT FROM alloc_row.src_proj_id
          )
          OR (
            transfer."kind" IN ('loan', 'repayment')
            AND rb."sourceStatus" = 'known'
            AND rb."sourceName" IS NOT NULL AND length(btrim(rb."sourceName")) > 0
            AND rb."projectId" IS NOT DISTINCT FROM transfer."destinationProjectId"
            AND rb."projectStatus" = CASE WHEN transfer."destinationProjectId" IS NULL THEN 'pending' ELSE 'project' END
          )
        )
    ) THEN
      RAISE EXCEPTION 'company_transfer_v2_destination_batch_provenance_mismatch' USING ERRCODE = '23514';
    END IF;
  END LOOP;

  -- Source batches carried 1:1 with exact debit and >= 0
  IF (SELECT count(*) FROM public."FundAccountSourceBatch" b WHERE b."registrationId" = src_reg."id")
    <> (SELECT count(*) FROM public."FundAccountSourceBatch" b WHERE b."registrationId" = src_prior."id")
    OR EXISTS (
      SELECT 1 FROM public."FundAccountSourceBatch" parent
      LEFT JOIN LATERAL (
        SELECT count(*) AS matches FROM public."FundAccountSourceBatch" child
        WHERE child."registrationId" = src_reg."id"
          AND child."previousSourceBatchId" = parent."id"
          AND child."lineNo" = parent."lineNo"
          AND child."sourceStatus" = parent."sourceStatus"
          AND child."sourceName" IS NOT DISTINCT FROM parent."sourceName"
          AND child."projectStatus" = parent."projectStatus"
          AND child."projectId" IS NOT DISTINCT FROM parent."projectId"
          AND child."amountYuan" = parent."amountYuan" - coalesce((
            SELECT (a."amountCents"::numeric / 100)::numeric(24,4)
            FROM public."RegisteredCompanyTransferExecutionAllocation" a
            WHERE a."executionId" = exec."id" AND a."sourceBatchId" = parent."id"
          ), 0)
          AND child."amountYuan" >= 0
      ) children ON true
      WHERE parent."registrationId" = src_prior."id" AND children.matches <> 1
    ) THEN
    RAISE EXCEPTION 'company_transfer_v2_source_batch_conservation_failed' USING ERRCODE = '23514';
  END IF;

  -- Destination carries all previous batches unchanged + exactly alloc_count received batches
  IF (SELECT count(*) FROM public."FundAccountSourceBatch" b WHERE b."registrationId" = dst_reg."id")
    <> (SELECT count(*) FROM public."FundAccountSourceBatch" b WHERE b."registrationId" = dst_prior."id") + alloc_count
    OR EXISTS (
      SELECT 1 FROM public."FundAccountSourceBatch" parent
      LEFT JOIN LATERAL (
        SELECT count(*) AS matches FROM public."FundAccountSourceBatch" child
        WHERE child."registrationId" = dst_reg."id"
          AND child."previousSourceBatchId" = parent."id"
          AND child."lineNo" = parent."lineNo"
          AND child."sourceStatus" = parent."sourceStatus"
          AND child."sourceName" IS NOT DISTINCT FROM parent."sourceName"
          AND child."projectStatus" = parent."projectStatus"
          AND child."projectId" IS NOT DISTINCT FROM parent."projectId"
          AND child."amountYuan" = parent."amountYuan"
      ) children ON true
      WHERE parent."registrationId" = dst_prior."id" AND children.matches <> 1
    ) THEN
    RAISE EXCEPTION 'company_transfer_v2_destination_batch_conservation_failed' USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public."jg_registered_company_transfer_execution_check"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "RegisteredCompanyTransferExecution_conservation" ON public."RegisteredCompanyTransferExecution";
CREATE CONSTRAINT TRIGGER "RegisteredCompanyTransferExecution_conservation"
  AFTER INSERT ON public."RegisteredCompanyTransferExecution"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_registered_company_transfer_execution_check"();

DROP TRIGGER IF EXISTS "FundAccountBalanceRegistration_company_transfer_execution" ON public."FundAccountBalanceRegistration";
CREATE CONSTRAINT TRIGGER "FundAccountBalanceRegistration_company_transfer_execution"
  AFTER INSERT ON public."FundAccountBalanceRegistration"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (NEW."kind" IN ('company_transfer_out', 'company_transfer_in'))
  EXECUTE FUNCTION public."jg_registered_company_transfer_execution_check"();

-- Deferred reversal conservation, cross-correction & destination occupancy check
CREATE OR REPLACE FUNCTION public."jg_registered_company_transfer_reversal_check"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  exec public."RegisteredCompanyTransferExecution";
  src_origin_reg public."FundAccountBalanceRegistration";
  dst_origin_reg public."FundAccountBalanceRegistration";
  src_rev_reg public."FundAccountBalanceRegistration";
  src_rev_prior public."FundAccountBalanceRegistration";
  dst_rev_reg public."FundAccountBalanceRegistration";
  dst_rev_prior public."FundAccountBalanceRegistration";
  expected_yuan NUMERIC(24,4);
  alloc_row RECORD;
  dst_desc_count INTEGER;
  dst_desc_id TEXT;
  dst_desc_amount NUMERIC(24,4);
  src_desc_count INTEGER;
  src_desc_id TEXT;
  held_transfer_yuan NUMERIC(24,4);
  legacy_alloc_yuan NUMERIC(24,4);
BEGIN
  IF TG_TABLE_NAME = 'FundAccountBalanceRegistration' THEN
    IF NEW."kind" = 'company_transfer_out_reversal' THEN
      SELECT * INTO exec FROM public."RegisteredCompanyTransferExecution" WHERE "sourceReversalRegistrationId" = NEW."id";
    ELSIF NEW."kind" = 'company_transfer_in_reversal' THEN
      SELECT * INTO exec FROM public."RegisteredCompanyTransferExecution" WHERE "destinationReversalRegistrationId" = NEW."id";
    ELSE
      RETURN NULL;
    END IF;
    IF exec."id" IS NULL THEN
      RAISE EXCEPTION 'company_transfer_reversal_registration_requires_reversed_execution' USING ERRCODE = '23514';
    END IF;
  ELSE
    IF NEW."status" <> 'reversed' THEN
      RETURN NULL;
    END IF;
    SELECT * INTO STRICT exec FROM public."RegisteredCompanyTransferExecution" WHERE "id" = NEW."id";
  END IF;

  IF exec."status" <> 'reversed'
    OR exec."sourceReversalRegistrationId" IS NULL
    OR exec."destinationReversalRegistrationId" IS NULL THEN
    RAISE EXCEPTION 'company_transfer_reversal_incomplete' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO STRICT src_origin_reg FROM public."FundAccountBalanceRegistration" WHERE "id" = exec."sourceRegistrationId";
  SELECT * INTO STRICT dst_origin_reg FROM public."FundAccountBalanceRegistration" WHERE "id" = exec."destinationRegistrationId";
  SELECT * INTO STRICT src_rev_reg FROM public."FundAccountBalanceRegistration" WHERE "id" = exec."sourceReversalRegistrationId";
  SELECT * INTO STRICT src_rev_prior FROM public."FundAccountBalanceRegistration" WHERE "id" = src_rev_reg."previousRegistrationId";
  SELECT * INTO STRICT dst_rev_reg FROM public."FundAccountBalanceRegistration" WHERE "id" = exec."destinationReversalRegistrationId";
  SELECT * INTO STRICT dst_rev_prior FROM public."FundAccountBalanceRegistration" WHERE "id" = dst_rev_reg."previousRegistrationId";

  -- Cross-correction guard on BOTH accounts
  IF EXISTS (
    SELECT 1 FROM public."FundAccountBalanceRegistration" corr
    WHERE corr."accountId" = exec."sourceAccountId"
      AND corr."status" = 'confirmed'
      AND corr."kind" = 'correction'
      AND corr."version" > src_origin_reg."version"
  ) OR EXISTS (
    SELECT 1 FROM public."FundAccountBalanceRegistration" corr
    WHERE corr."accountId" = exec."destinationAccountId"
      AND corr."status" = 'confirmed'
      AND corr."kind" = 'correction'
      AND corr."version" > dst_origin_reg."version"
  ) THEN
    RAISE EXCEPTION 'company_transfer_reversal_blocked_by_subsequent_correction' USING ERRCODE = '23514';
  END IF;

  expected_yuan := (exec."amountCents"::numeric / 100)::numeric(24,4);

  IF src_rev_reg."kind" <> 'company_transfer_out_reversal'
    OR dst_rev_reg."kind" <> 'company_transfer_in_reversal'
    OR src_rev_reg."accountId" <> exec."sourceAccountId"
    OR dst_rev_reg."accountId" <> exec."destinationAccountId"
    OR src_rev_reg."createdByUserId" <> exec."reversedByUserId"
    OR dst_rev_reg."createdByUserId" <> exec."reversedByUserId"
    OR src_rev_reg."balanceYuan" <> src_rev_prior."balanceYuan" + expected_yuan
    OR dst_rev_reg."balanceYuan" < 0
    OR dst_rev_reg."balanceYuan" <> dst_rev_prior."balanceYuan" - expected_yuan THEN
    RAISE EXCEPTION 'company_transfer_reversal_balance_conservation_failed' USING ERRCODE = '23514';
  END IF;

  -- Verify every allocation's destination batch is unconsumed and source batch has unique descendant
  CREATE TEMP TABLE IF NOT EXISTS pg_temp."jg_ct_rev_deltas" (
    "side" TEXT NOT NULL,
    "parentBatchId" TEXT NOT NULL,
    "deltaYuan" NUMERIC(24,4) NOT NULL
  ) ON COMMIT DROP;
  DELETE FROM pg_temp."jg_ct_rev_deltas";

  FOR alloc_row IN
    SELECT a."sourceBatchId", a."receivedSourceBatchId",
           (a."amountCents"::numeric / 100)::numeric(24,4) AS alloc_yuan
    FROM public."RegisteredCompanyTransferExecutionAllocation" a
    WHERE a."executionId" = exec."id"
  LOOP
    -- Destination received batch descendant & occupancy check
    WITH RECURSIVE descendants("batchId", visited) AS (
      SELECT alloc_row."receivedSourceBatchId", ARRAY[alloc_row."receivedSourceBatchId"]
      UNION ALL
      SELECT child."id", descendants.visited || child."id"
      FROM descendants
      JOIN public."FundAccountSourceBatch" child
        ON child."previousSourceBatchId" = descendants."batchId"
      WHERE NOT child."id" = ANY(descendants.visited)
    )
    SELECT count(*)::int, min(b."id"), min(b."amountYuan")
    INTO dst_desc_count, dst_desc_id, dst_desc_amount
    FROM public."FundAccountSourceBatch" b
    JOIN descendants d ON d."batchId" = b."id"
    WHERE b."registrationId" = dst_rev_prior."id";

    IF dst_desc_count <> 1 OR dst_desc_id IS NULL OR dst_desc_amount < alloc_row.alloc_yuan THEN
      RAISE EXCEPTION 'company_transfer_reversal_destination_batch_consumed' USING ERRCODE = '23514';
    END IF;

    WITH RECURSIVE lineage("batchId", visited) AS (
      SELECT alloc_row."receivedSourceBatchId", ARRAY[alloc_row."receivedSourceBatchId"]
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
    JOIN public."RegisteredFundTransfer" tr ON tr."id" = line."transferId"
    JOIN lineage l ON l."batchId" = line."sourceBatchId"
    WHERE tr."sourceAccountId" = exec."destinationAccountId"
      AND tr."status" IN ('pending_receipt', 'rejected_held');

    WITH RECURSIVE lineage("batchId", visited) AS (
      SELECT alloc_row."receivedSourceBatchId", ARRAY[alloc_row."receivedSourceBatchId"]
      UNION ALL
      SELECT child."id", lineage.visited || child."id"
      FROM lineage
      JOIN public."FundAccountSourceBatch" child
        ON child."previousSourceBatchId" = lineage."batchId"
      WHERE NOT child."id" = ANY(lineage.visited)
    )
    SELECT coalesce(sum(pa."amountCents"), 0)::numeric / 100
    INTO legacy_alloc_yuan
    FROM public."RegisteredFundPaymentAllocation" pa
    JOIN lineage l ON l."batchId" = pa."sourceBatchId"
    WHERE pa."accountId" = exec."destinationAccountId"
      AND NOT (pa."executionId" = ANY(coalesce(dst_rev_prior."coveredExecutionIds", ARRAY[]::TEXT[])));

    IF dst_desc_amount - held_transfer_yuan - legacy_alloc_yuan < alloc_row.alloc_yuan THEN
      RAISE EXCEPTION 'company_transfer_reversal_destination_batch_occupied' USING ERRCODE = '23514';
    END IF;

    -- Source original batch descendant in src_rev_prior
    WITH RECURSIVE descendants("batchId", visited) AS (
      SELECT alloc_row."sourceBatchId", ARRAY[alloc_row."sourceBatchId"]
      UNION ALL
      SELECT child."id", descendants.visited || child."id"
      FROM descendants
      JOIN public."FundAccountSourceBatch" child
        ON child."previousSourceBatchId" = descendants."batchId"
      WHERE NOT child."id" = ANY(descendants.visited)
    )
    SELECT count(*)::int, min(b."id")
    INTO src_desc_count, src_desc_id
    FROM public."FundAccountSourceBatch" b
    JOIN descendants d ON d."batchId" = b."id"
    WHERE b."registrationId" = src_rev_prior."id";

    IF src_desc_count <> 1 OR src_desc_id IS NULL THEN
      RAISE EXCEPTION 'company_transfer_reversal_source_lineage_missing' USING ERRCODE = '23514';
    END IF;

    INSERT INTO pg_temp."jg_ct_rev_deltas" ("side", "parentBatchId", "deltaYuan")
    VALUES ('dst', dst_desc_id, -alloc_row.alloc_yuan),
           ('src', src_desc_id, alloc_row.alloc_yuan);
  END LOOP;

  -- Verify destination reversal batch conservation
  IF (SELECT count(*) FROM public."FundAccountSourceBatch" b WHERE b."registrationId" = dst_rev_reg."id")
    <> (SELECT count(*) FROM public."FundAccountSourceBatch" b WHERE b."registrationId" = dst_rev_prior."id")
    OR EXISTS (
      SELECT 1 FROM public."FundAccountSourceBatch" parent
      LEFT JOIN LATERAL (
        SELECT count(*) AS matches FROM public."FundAccountSourceBatch" child
        WHERE child."registrationId" = dst_rev_reg."id"
          AND child."previousSourceBatchId" = parent."id"
          AND child."lineNo" = parent."lineNo"
          AND child."sourceStatus" = parent."sourceStatus"
          AND child."sourceName" IS NOT DISTINCT FROM parent."sourceName"
          AND child."projectStatus" = parent."projectStatus"
          AND child."projectId" IS NOT DISTINCT FROM parent."projectId"
          AND child."amountYuan" = parent."amountYuan" + coalesce((
            SELECT sum(d."deltaYuan") FROM pg_temp."jg_ct_rev_deltas" d
            WHERE d."side" = 'dst' AND d."parentBatchId" = parent."id"
          ), 0)
          AND child."amountYuan" >= 0
      ) children ON true
      WHERE parent."registrationId" = dst_rev_prior."id" AND children.matches <> 1
    ) THEN
    RAISE EXCEPTION 'company_transfer_reversal_destination_batches_invalid' USING ERRCODE = '23514';
  END IF;

  -- Verify source reversal batch conservation
  IF (SELECT count(*) FROM public."FundAccountSourceBatch" b WHERE b."registrationId" = src_rev_reg."id")
    <> (SELECT count(*) FROM public."FundAccountSourceBatch" b WHERE b."registrationId" = src_rev_prior."id")
    OR EXISTS (
      SELECT 1 FROM public."FundAccountSourceBatch" parent
      LEFT JOIN LATERAL (
        SELECT count(*) AS matches FROM public."FundAccountSourceBatch" child
        WHERE child."registrationId" = src_rev_reg."id"
          AND child."previousSourceBatchId" = parent."id"
          AND child."lineNo" = parent."lineNo"
          AND child."sourceStatus" = parent."sourceStatus"
          AND child."sourceName" IS NOT DISTINCT FROM parent."sourceName"
          AND child."projectStatus" = parent."projectStatus"
          AND child."projectId" IS NOT DISTINCT FROM parent."projectId"
          AND child."amountYuan" = parent."amountYuan" + coalesce((
            SELECT sum(d."deltaYuan") FROM pg_temp."jg_ct_rev_deltas" d
            WHERE d."side" = 'src' AND d."parentBatchId" = parent."id"
          ), 0)
          AND child."amountYuan" >= 0
      ) children ON true
      WHERE parent."registrationId" = src_rev_prior."id" AND children.matches <> 1
    ) THEN
    RAISE EXCEPTION 'company_transfer_reversal_source_batches_invalid' USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public."jg_registered_company_transfer_reversal_check"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "RegisteredCompanyTransferExecution_reversal_conservation" ON public."RegisteredCompanyTransferExecution";
CREATE CONSTRAINT TRIGGER "RegisteredCompanyTransferExecution_reversal_conservation"
  AFTER UPDATE OF "status", "sourceReversalRegistrationId", "destinationReversalRegistrationId"
  ON public."RegisteredCompanyTransferExecution"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_registered_company_transfer_reversal_check"();

DROP TRIGGER IF EXISTS "FundAccountBalanceRegistration_company_transfer_reversal" ON public."FundAccountBalanceRegistration";
CREATE CONSTRAINT TRIGGER "FundAccountBalanceRegistration_company_transfer_reversal"
  AFTER INSERT ON public."FundAccountBalanceRegistration"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (NEW."kind" IN ('company_transfer_out_reversal', 'company_transfer_in_reversal'))
  EXECUTE FUNCTION public."jg_registered_company_transfer_reversal_check"();

-- =============================================================================
-- 6. Update debt limit & operating fact guards to support V2 executions
-- =============================================================================
CREATE OR REPLACE FUNCTION public.company_transfer_debt_limit(t public."CompanyTransfer", cutoff TIMESTAMP DEFAULT NULL)
RETURNS BIGINT
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  loan public."CompanyTransfer"%ROWTYPE;
  proxy public."ContractProxyExecution"%ROWTYPE;
  movement public."FundMovementRelationshipEntry"%ROWTYPE;
  inter public."InterEntityRelationshipEntry"%ROWTYPE;
  operational public."RegisteredOperationalPayment"%ROWTYPE;
  cap BIGINT;
  v2_cap BIGINT;
  changes BIGINT;
  debtor TEXT;
BEGIN
  IF t."kind" <> 'repayment' THEN RETURN NULL; END IF;
  debtor := t."repaymentDebtorCompanyId";
  IF debtor IS NULL THEN debtor := t."sourceCompanyId"; END IF;
  IF t."originalTransferId" IS NOT NULL THEN
    SELECT * INTO loan FROM public."CompanyTransfer" WHERE "id" = t."originalTransferId" FOR UPDATE;
    IF loan."kind" IS DISTINCT FROM 'loan' OR loan."status" IS DISTINCT FROM 'approved'
      OR loan."sourceCompanyId" <> t."destinationCompanyId" OR loan."destinationCompanyId" <> debtor
      OR loan."sourceProjectId" IS DISTINCT FROM t."destinationProjectId"
      OR loan."destinationProjectId" IS DISTINCT FROM t."sourceProjectId" THEN
      RAISE EXCEPTION 'company_transfer_original_mismatch';
    END IF;
    SELECT coalesce(sum("amountCents"), 0) INTO cap
    FROM public."CompanyTransferEvent"
    WHERE "transferId" = loan."id" AND "kind" = 'incoming'
      AND (cutoff IS NULL OR "occurredAt" <= cutoff);
    SELECT coalesce(sum("amountCents"), 0) INTO v2_cap
    FROM public."RegisteredCompanyTransferExecution"
    WHERE "transferId" = loan."id" AND "status" = 'confirmed'
      AND (cutoff IS NULL OR ("paidOn" || ' 00:00:00')::timestamp(3) <= cutoff);
    cap := cap + v2_cap;
  ELSIF t."originalProxyId" IS NOT NULL THEN
    SELECT * INTO proxy FROM public."ContractProxyExecution" WHERE "id" = t."originalProxyId" FOR UPDATE;
    IF proxy."status" IS DISTINCT FROM 'confirmed' OR proxy."entryKind" IS DISTINCT FROM 'payment'
      OR proxy."frozenSource"#>>'{debtor,kind}' IS DISTINCT FROM 'participating_company'
      OR proxy."frozenSource"#>>'{actualPayer,kind}' IS DISTINCT FROM 'participating_company'
      OR proxy."frozenSource"#>>'{debtor,id}' IS DISTINCT FROM debtor
      OR proxy."frozenSource"#>>'{actualPayer,id}' IS DISTINCT FROM t."destinationCompanyId"
      OR proxy."projectId" IS DISTINCT FROM t."sourceProjectId"
      OR proxy."projectId" IS DISTINCT FROM t."destinationProjectId" THEN
      RAISE EXCEPTION 'company_transfer_original_mismatch';
    END IF;
    SELECT coalesce(sum("amountCents"), 0) INTO changes
    FROM public."ContractProxyExecution"
    WHERE "originalId" = proxy."id" AND "status" IN ('pending_confirm', 'confirmed')
      AND (cutoff IS NULL OR "occurredAt" <= cutoff);
    cap := CASE WHEN cutoff IS NULL OR proxy."occurredAt" <= cutoff THEN proxy."amountCents" ELSE 0 END - changes;
  ELSIF t."originalFundMovementRelationshipId" IS NOT NULL THEN
    SELECT * INTO movement FROM public."FundMovementRelationshipEntry" WHERE "id" = t."originalFundMovementRelationshipId" FOR UPDATE;
    IF movement."status" IS DISTINCT FROM 'confirmed' OR movement."direction" IS DISTINCT FROM 'increase'
      OR movement."adjustsEntryId" IS NOT NULL OR movement."debtorCompanyEntityId" IS DISTINCT FROM debtor
      OR movement."creditorCompanyEntityId" IS DISTINCT FROM t."destinationCompanyId"
      OR movement."beneficiaryProjectId" IS DISTINCT FROM t."sourceProjectId"
      OR movement."sourceProjectId" IS DISTINCT FROM t."destinationProjectId" THEN
      RAISE EXCEPTION 'company_transfer_original_mismatch';
    END IF;
    SELECT coalesce(sum("amountCents"), 0) INTO changes
    FROM public."FundMovementRelationshipEntry"
    WHERE "adjustsEntryId" = movement."id" AND "status" = 'confirmed' AND "direction" = 'decrease'
      AND (cutoff IS NULL OR "confirmedAt" <= cutoff);
    cap := CASE WHEN cutoff IS NULL OR coalesce(movement."confirmedAt", movement."createdAt") <= cutoff THEN movement."amountCents" ELSE 0 END - changes;
  ELSIF t."originalOperationalPaymentId" IS NOT NULL THEN
    SELECT * INTO operational FROM public."RegisteredOperationalPayment" WHERE id = t."originalOperationalPaymentId" FOR UPDATE;
    IF operational.id IS NULL OR operational."originalDebtorCompanyId" IS DISTINCT FROM debtor
      OR operational."actualPayerCompanyId" IS DISTINCT FROM t."destinationCompanyId"
      OR operational."projectId" IS DISTINCT FROM t."sourceProjectId"
      OR operational."projectId" IS DISTINCT FROM t."destinationProjectId"
      OR operational."originalDebtorCompanyId" = operational."actualPayerCompanyId" THEN
      RAISE EXCEPTION 'company_transfer_original_mismatch';
    END IF;
    cap := CASE WHEN cutoff IS NULL OR operational."paidAt" <= cutoff THEN operational."amountCents" ELSE 0 END;
  ELSE
    SELECT * INTO inter FROM public."InterEntityRelationshipEntry" WHERE "id" = t."originalInterEntityRelationshipId" FOR UPDATE;
    IF inter."status" IS DISTINCT FROM 'confirmed' OR inter."entryKind" IS DISTINCT FROM 'proxy_payment'
      OR inter."direction" IS DISTINCT FROM 'increase' OR inter."adjustsEntryId" IS NOT NULL
      OR inter."originalDebtorCompanyId" IS DISTINCT FROM debtor
      OR inter."creditorCompanyId" IS DISTINCT FROM t."destinationCompanyId"
      OR inter."projectId" IS NULL OR inter."projectId" IS DISTINCT FROM t."sourceProjectId"
      OR inter."projectId" IS DISTINCT FROM t."destinationProjectId" THEN
      RAISE EXCEPTION 'company_transfer_original_mismatch';
    END IF;
    SELECT coalesce(sum("amountCents"), 0) INTO changes
    FROM public."InterEntityRelationshipEntry"
    WHERE "adjustsEntryId" = inter."id" AND "status" = 'confirmed' AND "direction" = 'decrease'
      AND (cutoff IS NULL OR "confirmedAt" <= cutoff);
    cap := CASE WHEN cutoff IS NULL OR coalesce(inter."confirmedAt", inter."createdAt") <= cutoff THEN inter."amountCents" ELSE 0 END - changes;
  END IF;
  RETURN cap;
END;
$$;

CREATE OR REPLACE FUNCTION public.jg_company_repayment_ownership_date(source_type TEXT, source_id TEXT, project_id TEXT)
RETURNS TIMESTAMP(3)
LANGUAGE plpgsql
STABLE
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  e public."CompanyTransferEvent"%ROWTYPE;
  v2_exec public."RegisteredCompanyTransferExecution"%ROWTYPE;
  t public."CompanyTransfer"%ROWTYPE;
  original public."CompanyTransfer"%ROWTYPE;
  proxy public."ContractProxyExecution"%ROWTYPE;
  movement public."FundMovementRelationshipEntry"%ROWTYPE;
  debt public."InterEntityRelationshipEntry"%ROWTYPE;
  ownership_at TIMESTAMP(3);
  v1_ownership_at TIMESTAMP(3);
  v2_ownership_at TIMESTAMP(3);
  marker TEXT := split_part(source_id, ':', 2);
  v2_kind TEXT := split_part(source_id, ':', 3);
  v2_leg TEXT := split_part(source_id, ':', 4);
  is_relationship BOOLEAN;
  destination_side BOOLEAN;
  debtor_id TEXT;
BEGIN
  IF source_type <> 'company_transfer_event' THEN RETURN NULL; END IF;

  IF split_part(source_id, ':', 1) = 'v2' THEN
    SELECT * INTO v2_exec FROM public."RegisteredCompanyTransferExecution" WHERE "id" = marker;
    IF NOT FOUND THEN RAISE EXCEPTION '互转资金事实不存在' USING ERRCODE = '23514'; END IF;
    SELECT * INTO t FROM public."CompanyTransfer" WHERE "id" = v2_exec."transferId";
    IF t."kind" <> 'repayment' THEN RETURN NULL; END IF;
    debtor_id := coalesce(t."repaymentDebtorCompanyId", t."sourceCompanyId");
    is_relationship := v2_kind IN ('relationship', 'relationship_reversal');
    destination_side := v2_kind IN ('in', 'in_reversal');
    IF t."status" <> 'approved'
      OR (v2_kind IN ('out_reversal', 'in_reversal', 'relationship_reversal') AND v2_exec."status" <> 'reversed')
      OR (is_relationship AND t."originalFundMovementRelationshipId" IS NULL)
      OR (NOT is_relationship AND project_id IS DISTINCT FROM
        CASE WHEN destination_side THEN t."destinationProjectId" ELSE t."sourceProjectId" END) THEN
      RAISE EXCEPTION '归还事实与批准项目不一致' USING ERRCODE = '23514';
    END IF;
    IF t."originalTransferId" IS NOT NULL THEN
      SELECT * INTO original FROM public."CompanyTransfer" WHERE "id" = t."originalTransferId";
      IF original."kind" <> 'loan' OR original."status" <> 'approved' OR
        (original."sourceCompanyId", original."destinationCompanyId", original."sourceProjectId", original."destinationProjectId") IS DISTINCT FROM
        (t."destinationCompanyId", debtor_id, t."destinationProjectId", t."sourceProjectId") THEN
        RAISE EXCEPTION '归还主体与原借款不一致' USING ERRCODE = '23514';
      END IF;
      SELECT min("occurredAt") INTO v1_ownership_at FROM public."CompanyTransferEvent"
        WHERE "transferId" = original."id" AND "kind" = CASE WHEN destination_side THEN 'outgoing' ELSE 'incoming' END
          AND ("occurredAt" + interval '8 hours')::date <= v2_exec."paidOn"::date;
      SELECT min(("paidOn" || ' 00:00:00')::timestamp(3)) INTO v2_ownership_at FROM public."RegisteredCompanyTransferExecution"
        WHERE "transferId" = original."id" AND "status" = 'confirmed' AND "paidOn" <= v2_exec."paidOn";
      ownership_at := least(v1_ownership_at, v2_ownership_at);
    ELSIF t."originalProxyId" IS NOT NULL THEN
      SELECT * INTO proxy FROM public."ContractProxyExecution" WHERE "id" = t."originalProxyId";
      IF proxy."status" <> 'confirmed' OR proxy."entryKind" <> 'payment' OR proxy."projectId" IS DISTINCT FROM project_id OR
        proxy."frozenSource"#>>'{debtor,id}' IS DISTINCT FROM debtor_id OR proxy."frozenSource"#>>'{actualPayer,id}' IS DISTINCT FROM t."destinationCompanyId" THEN
        RAISE EXCEPTION '归还主体与原代付不一致' USING ERRCODE = '23514';
      END IF;
      ownership_at := proxy."occurredAt";
    ELSIF t."originalFundMovementRelationshipId" IS NOT NULL THEN
      SELECT * INTO movement FROM public."FundMovementRelationshipEntry" WHERE "id" = t."originalFundMovementRelationshipId";
      IF movement."status" <> 'confirmed' OR movement."direction" <> 'increase' OR movement."adjustsEntryId" IS NOT NULL OR
        (movement."debtorCompanyEntityId", movement."creditorCompanyEntityId", movement."beneficiaryProjectId", movement."sourceProjectId") IS DISTINCT FROM
        (debtor_id, t."destinationCompanyId", t."sourceProjectId", t."destinationProjectId") THEN
        RAISE EXCEPTION '归还主体与原资金往来不一致' USING ERRCODE = '23514';
      END IF;
      SELECT f."occurredAt" INTO ownership_at FROM public."FundMovementLeg" l JOIN public."OperatingFact" f ON f."id" = l."operatingFactId"
        WHERE l."movementId" = movement."movementId" AND l."projectId" = project_id AND (NOT is_relationship OR l."id" = v2_leg) ORDER BY l."id" LIMIT 1;
    ELSIF t."originalOperationalPaymentId" IS NOT NULL THEN
      SELECT "paidAt" INTO ownership_at FROM public."RegisteredOperationalPayment"
        WHERE "id" = t."originalOperationalPaymentId" AND "originalDebtorCompanyId" = debtor_id
          AND "actualPayerCompanyId" = t."destinationCompanyId" AND "projectId" = project_id;
    ELSIF t."originalInterEntityRelationshipId" IS NOT NULL THEN
      SELECT * INTO debt FROM public."InterEntityRelationshipEntry" WHERE "id" = t."originalInterEntityRelationshipId";
      IF debt."status" <> 'confirmed' OR debt."entryKind" <> 'proxy_payment' OR debt."direction" <> 'increase' OR debt."adjustsEntryId" IS NOT NULL OR
        (debt."originalDebtorCompanyId", debt."creditorCompanyId", debt."projectId", debt."projectId") IS DISTINCT FROM
        (debtor_id, t."destinationCompanyId", t."sourceProjectId", t."destinationProjectId") OR debt."projectId" IS DISTINCT FROM project_id THEN
        RAISE EXCEPTION '归还主体与原跨主体往来不一致' USING ERRCODE = '23514';
      END IF;
      IF debt."paymentExecutionId" IS NOT NULL THEN SELECT "paidAt" INTO ownership_at FROM public."PaymentExecution" WHERE "id" = debt."paymentExecutionId";
      ELSE SELECT "occurredAt" INTO ownership_at FROM public."FundExecution" WHERE "id" = debt."fundExecutionId"; END IF;
    END IF;
    IF ownership_at IS NULL OR (ownership_at + interval '8 hours')::date > v2_exec."paidOn"::date THEN
      RAISE EXCEPTION '缺少原债有效归属依据' USING ERRCODE = '23514';
    END IF;
    RETURN ownership_at;
  END IF;

  -- Legacy V1 event path
  is_relationship := marker = 'relationship';
  SELECT * INTO e FROM public."CompanyTransferEvent" WHERE "id" = split_part(source_id, ':', 1);
  IF NOT FOUND THEN RAISE EXCEPTION '互转资金事实不存在' USING ERRCODE = '23514'; END IF;
  SELECT * INTO t FROM public."CompanyTransfer" WHERE "id" = e."transferId";
  IF t."kind" <> 'repayment' THEN RETURN NULL; END IF;
  debtor_id := coalesce(t."repaymentDebtorCompanyId", t."sourceCompanyId");
  destination_side := e."kind" = 'incoming' OR marker = 'refund_destination';
  IF t."status" <> 'approved'
    OR (marker = 'refund_destination' AND e."returnedIncomingEventId" IS NULL)
    OR (is_relationship AND (t."originalFundMovementRelationshipId" IS NULL
      OR (e."kind" <> 'incoming' AND e."returnedIncomingEventId" IS NULL)))
    OR (NOT is_relationship AND project_id IS DISTINCT FROM
      CASE WHEN destination_side THEN t."destinationProjectId" ELSE t."sourceProjectId" END) THEN
    RAISE EXCEPTION '归还事实与批准项目不一致' USING ERRCODE = '23514';
  END IF;
  IF t."originalTransferId" IS NOT NULL THEN
    SELECT * INTO original FROM public."CompanyTransfer" WHERE "id" = t."originalTransferId";
    IF original."kind" <> 'loan' OR original."status" <> 'approved' OR
      (original."sourceCompanyId", original."destinationCompanyId", original."sourceProjectId", original."destinationProjectId") IS DISTINCT FROM
      (t."destinationCompanyId", debtor_id, t."destinationProjectId", t."sourceProjectId") THEN
      RAISE EXCEPTION '归还主体与原借款不一致' USING ERRCODE = '23514';
    END IF;
    SELECT min("occurredAt") INTO v1_ownership_at FROM public."CompanyTransferEvent"
      WHERE "transferId" = original."id" AND "kind" = CASE WHEN destination_side THEN 'outgoing' ELSE 'incoming' END AND "occurredAt" <= e."occurredAt";
    SELECT min(("paidOn" || ' 00:00:00')::timestamp(3)) INTO v2_ownership_at FROM public."RegisteredCompanyTransferExecution"
      WHERE "transferId" = original."id" AND "status" = 'confirmed' AND ("paidOn" || ' 00:00:00')::timestamp(3) <= e."occurredAt";
    ownership_at := least(v1_ownership_at, v2_ownership_at);
  ELSIF t."originalProxyId" IS NOT NULL THEN
    SELECT * INTO proxy FROM public."ContractProxyExecution" WHERE "id" = t."originalProxyId";
    IF proxy."status" <> 'confirmed' OR proxy."entryKind" <> 'payment' OR proxy."projectId" IS DISTINCT FROM project_id OR
      proxy."frozenSource"#>>'{debtor,id}' IS DISTINCT FROM debtor_id OR proxy."frozenSource"#>>'{actualPayer,id}' IS DISTINCT FROM t."destinationCompanyId" THEN
      RAISE EXCEPTION '归还主体与原代付不一致' USING ERRCODE = '23514';
    END IF;
    ownership_at := proxy."occurredAt";
  ELSIF t."originalFundMovementRelationshipId" IS NOT NULL THEN
    SELECT * INTO movement FROM public."FundMovementRelationshipEntry" WHERE "id" = t."originalFundMovementRelationshipId";
    IF movement."status" <> 'confirmed' OR movement."direction" <> 'increase' OR movement."adjustsEntryId" IS NOT NULL OR
      (movement."debtorCompanyEntityId", movement."creditorCompanyEntityId", movement."beneficiaryProjectId", movement."sourceProjectId") IS DISTINCT FROM
      (debtor_id, t."destinationCompanyId", t."sourceProjectId", t."destinationProjectId") THEN
      RAISE EXCEPTION '归还主体与原资金往来不一致' USING ERRCODE = '23514';
    END IF;
    SELECT f."occurredAt" INTO ownership_at FROM public."FundMovementLeg" l JOIN public."OperatingFact" f ON f."id" = l."operatingFactId"
      WHERE l."movementId" = movement."movementId" AND l."projectId" = project_id AND (NOT is_relationship OR l."id" = split_part(source_id, ':', 3)) ORDER BY l."id" LIMIT 1;
  ELSIF t."originalOperationalPaymentId" IS NOT NULL THEN
    SELECT "paidAt" INTO ownership_at FROM public."RegisteredOperationalPayment"
      WHERE "id" = t."originalOperationalPaymentId" AND "originalDebtorCompanyId" = debtor_id
        AND "actualPayerCompanyId" = t."destinationCompanyId" AND "projectId" = project_id;
  ELSIF t."originalInterEntityRelationshipId" IS NOT NULL THEN
    SELECT * INTO debt FROM public."InterEntityRelationshipEntry" WHERE "id" = t."originalInterEntityRelationshipId";
    IF debt."status" <> 'confirmed' OR debt."entryKind" <> 'proxy_payment' OR debt."direction" <> 'increase' OR debt."adjustsEntryId" IS NOT NULL OR
      (debt."originalDebtorCompanyId", debt."creditorCompanyId", debt."projectId", debt."projectId") IS DISTINCT FROM
      (debtor_id, t."destinationCompanyId", t."sourceProjectId", t."destinationProjectId") OR debt."projectId" IS DISTINCT FROM project_id THEN
      RAISE EXCEPTION '归还主体与原跨主体往来不一致' USING ERRCODE = '23514';
    END IF;
    IF debt."paymentExecutionId" IS NOT NULL THEN SELECT "paidAt" INTO ownership_at FROM public."PaymentExecution" WHERE "id" = debt."paymentExecutionId";
    ELSE SELECT "occurredAt" INTO ownership_at FROM public."FundExecution" WHERE "id" = debt."fundExecutionId"; END IF;
  END IF;
  IF ownership_at IS NULL OR ownership_at > e."occurredAt" THEN RAISE EXCEPTION '缺少原债有效归属依据' USING ERRCODE = '23514'; END IF;
  RETURN ownership_at;
END;
$$;

CREATE OR REPLACE FUNCTION public.jg_validate_company_transfer_fact_identity()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  e public."CompanyTransferEvent"%ROWTYPE;
  v2_exec public."RegisteredCompanyTransferExecution"%ROWTYPE;
  t public."CompanyTransfer"%ROWTYPE;
  relation_leg TEXT;
  refund_destination BOOLEAN;
  refund_id TEXT;
  v2_exec_id TEXT;
  v2_kind TEXT;
  v2_leg TEXT;
  expected_occurred_at TIMESTAMP(3);
  expected_direction TEXT;
BEGIN
  IF NEW."sourceType" <> 'company_transfer_event' THEN RETURN NEW; END IF;

  IF split_part(NEW."sourceBusinessId", ':', 1) = 'v2' THEN
    v2_exec_id := split_part(NEW."sourceBusinessId", ':', 2);
    v2_kind := split_part(NEW."sourceBusinessId", ':', 3);
    v2_leg := split_part(NEW."sourceBusinessId", ':', 4);
    SELECT * INTO v2_exec FROM public."RegisteredCompanyTransferExecution" WHERE "id" = v2_exec_id;
    SELECT * INTO t FROM public."CompanyTransfer" WHERE "id" = v2_exec."transferId";
    IF v2_exec."id" IS NULL OR t."protocolVersion" <> 2 OR t."status" IS DISTINCT FROM 'approved' OR NEW."factKind" <> 'company_transfer' THEN
      RAISE EXCEPTION '经营事实须沿用已批准新版互转的真实实付记录' USING ERRCODE = '23514';
    END IF;
    IF v2_kind NOT IN ('out', 'in', 'out_reversal', 'in_reversal', 'relationship', 'relationship_reversal') THEN
      RAISE EXCEPTION '互转经营事实标识无效' USING ERRCODE = '23514';
    END IF;
    IF v2_kind IN ('out_reversal', 'in_reversal', 'relationship_reversal') AND v2_exec."status" <> 'reversed' THEN
      RAISE EXCEPTION '冲销经营事实须对应已冲销的新版互转实付' USING ERRCODE = '23514';
    END IF;
    expected_occurred_at := CASE
      WHEN v2_kind IN ('out_reversal', 'in_reversal', 'relationship_reversal') THEN v2_exec."reversedAt"
      ELSE (v2_exec."paidOn" || ' 00:00:00')::timestamp(3)
    END;
    expected_direction := CASE
      WHEN v2_kind IN ('out', 'in_reversal', 'relationship_reversal') THEN 'outflow'
      ELSE 'inflow'
    END;
    IF NEW."occurredAt" IS DISTINCT FROM expected_occurred_at
      OR NEW."amountCents" IS DISTINCT FROM v2_exec."amountCents"
      OR NEW."direction" IS DISTINCT FROM expected_direction THEN
      RAISE EXCEPTION '经营事实须沿用已批准新版互转的金额、日期和方向' USING ERRCODE = '23514';
    END IF;
    IF v2_kind IN ('relationship', 'relationship_reversal') THEN
      IF v2_leg = '' OR t."originalFundMovementRelationshipId" IS NULL THEN
        RAISE EXCEPTION '归还事实来源不正确' USING ERRCODE = '23514';
      END IF;
      PERFORM public.jg_company_repayment_ownership_date(NEW."sourceType", NEW."sourceBusinessId", NEW."projectId");
    ELSIF v2_kind IN ('in', 'in_reversal') THEN
      IF NEW."projectId" IS DISTINCT FROM t."destinationProjectId" THEN
        RAISE EXCEPTION '互转事实项目与批准资金归属不一致' USING ERRCODE = '23514';
      END IF;
      IF t."kind" = 'repayment' THEN
        PERFORM public.jg_company_repayment_ownership_date(NEW."sourceType", NEW."sourceBusinessId", NEW."projectId");
      END IF;
    ELSE
      IF NEW."projectId" IS DISTINCT FROM t."sourceProjectId" THEN
        RAISE EXCEPTION '互转事实项目与批准资金归属不一致' USING ERRCODE = '23514';
      END IF;
      IF t."kind" = 'repayment' THEN
        PERFORM public.jg_company_repayment_ownership_date(NEW."sourceType", NEW."sourceBusinessId", NEW."projectId");
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  -- Legacy V1 path
  SELECT * INTO e FROM public."CompanyTransferEvent" WHERE "id" = split_part(NEW."sourceBusinessId", ':', 1);
  SELECT * INTO t FROM public."CompanyTransfer" WHERE "id" = e."transferId";
  refund_destination := NEW."sourceBusinessId" = e."id" || ':refund_destination';
  IF e."returnedIncomingEventId" IS NOT NULL THEN
    SELECT "id" INTO refund_id FROM public."PaymentExecutionRefund" WHERE "companyTransferReturnEventId" = e."id";
    IF refund_id IS NULL OR NEW."sourceSnapshot"->>'refundId' IS DISTINCT FROM refund_id THEN
      RAISE EXCEPTION '经营事实须沿用已登记的代还退款' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF e."id" IS NULL OR t."status" IS DISTINCT FROM 'approved' OR NEW."factKind" <> 'company_transfer'
    OR NEW."occurredAt" IS DISTINCT FROM e."occurredAt" OR NEW."amountCents" IS DISTINCT FROM e."amountCents"
    OR NEW."direction" IS DISTINCT FROM (CASE WHEN e."kind" = 'outgoing' OR refund_destination THEN 'outflow' ELSE 'inflow' END) THEN
    RAISE EXCEPTION '经营事实须沿用已批准互转的真实收付事件' USING ERRCODE = '23514';
  END IF;
  relation_leg := split_part(NEW."sourceBusinessId", ':', 3);
  IF refund_destination THEN
    IF e."returnedIncomingEventId" IS NULL OR NEW."projectId" IS DISTINCT FROM t."destinationProjectId" THEN
      RAISE EXCEPTION '退款冲回项目与原代还到账归属不一致' USING ERRCODE = '23514';
    END IF;
    PERFORM public.jg_company_repayment_ownership_date(NEW."sourceType", NEW."sourceBusinessId", NEW."projectId");
  ELSIF NEW."sourceBusinessId" <> e."id" THEN
    IF NEW."sourceBusinessId" <> e."id" || ':relationship:' || relation_leg OR relation_leg = '' OR (e."kind" <> 'incoming' AND e."returnedIncomingEventId" IS NULL) OR t."originalFundMovementRelationshipId" IS NULL THEN
      RAISE EXCEPTION '归还事实来源不正确' USING ERRCODE = '23514';
    END IF;
    PERFORM public.jg_company_repayment_ownership_date(NEW."sourceType", NEW."sourceBusinessId", NEW."projectId");
  ELSIF NEW."projectId" IS DISTINCT FROM (CASE WHEN e."kind" = 'incoming' THEN t."destinationProjectId" ELSE t."sourceProjectId" END) THEN
    RAISE EXCEPTION '互转事实项目与批准资金归属不一致' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

-- =============================================================================
-- 7. Dedicated cross-checked file guards (jg_efb_* + ExpenseClaimPaymentBatch procs)
--    Strictly does NOT modify sealed jg_file_business_binding_columns() or FileObject triggers.
--    Preserves ALL #385/#389/#396 cross-checks (including PrincipalRepaymentBackfillRecord &
--    ExpenseClaimPaymentBatch) and adds RegisteredCompanyTransferExecution.voucherFileId.
-- =============================================================================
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

DROP TRIGGER IF EXISTS jg_efb_company_transfer_execution_voucher ON public."RegisteredCompanyTransferExecution";
CREATE TRIGGER jg_efb_company_transfer_execution_voucher
  BEFORE INSERT OR UPDATE OF "voucherFileId" ON public."RegisteredCompanyTransferExecution"
  FOR EACH ROW EXECUTE FUNCTION public.jg_guard_company_transfer_execution_voucher();

-- Upgrade #396 PrincipalRepaymentBackfillRecord guard & 4 existing #385/#389/#396 fund voucher guards
-- to preserve PrincipalRepaymentBackfillRecord + ExpenseClaimPaymentBatch AND cross-check RegisteredCompanyTransferExecution.voucherFileId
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
-- 8. Least-privilege runtime & backup role grants (matching S2-A)
-- =============================================================================
DO $company_transfer_v2_grants$
DECLARE
  runtime_oid oid;
  owner_oid oid := current_user::regrole::oid;
BEGIN
  SELECT oid INTO runtime_oid
  FROM pg_catalog.pg_roles
  WHERE rolname = 'jiangkong_runtime';

  IF runtime_oid IS NOT NULL THEN
    IF runtime_oid = owner_oid OR EXISTS (
      SELECT 1 FROM pg_catalog.pg_roles
      WHERE oid = runtime_oid
        AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
    ) THEN
      RAISE EXCEPTION 'RUNTIME_ROLE_NOT_RESTRICTED: jiangkong_runtime must be a distinct non-superuser role'
        USING ERRCODE = '55000';
    END IF;

    GRANT SELECT, INSERT, UPDATE ON TABLE public."RegisteredCompanyTransferExecution" TO jiangkong_runtime;
    GRANT SELECT, INSERT ON TABLE public."RegisteredCompanyTransferExecutionAllocation" TO jiangkong_runtime;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'jiangkong_backup_reader') THEN
    GRANT SELECT ON TABLE public."RegisteredCompanyTransferExecution" TO jiangkong_backup_reader;
    GRANT SELECT ON TABLE public."RegisteredCompanyTransferExecutionAllocation" TO jiangkong_backup_reader;
  END IF;
END;
$company_transfer_v2_grants$;

COMMIT;
