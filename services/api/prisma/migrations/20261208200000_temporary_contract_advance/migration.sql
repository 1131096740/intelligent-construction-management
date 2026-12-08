-- Issue #560: Phase 2 controlled「待补合同暂付款」(TemporaryContractAdvance)
-- Purely additive domain tables + ProjectFundingAllocation executionType extension +
-- PaymentRequest remaining-withdrawal constraint extension for contract_advance.
-- Leaves all 8 SHA-256-pinned tables and jg_file_business_binding_columns() untouched.

BEGIN;

CREATE TABLE "TemporaryContractAdvance" (
  "id" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "projectId" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'approval_pending',
  "payerCompanyEntityId" TEXT NOT NULL,
  "payerCompanyEntityVersionId" TEXT NOT NULL,
  "payerCompanyNameSnapshot" TEXT NOT NULL,
  "payerCompanyCreditCodeSnapshot" TEXT NOT NULL,
  "payeeBusinessPartyId" TEXT,
  "payeeBusinessPartyVersionId" TEXT,
  "payeeNameSnapshot" TEXT NOT NULL,
  "payeeNormalizedName" TEXT NOT NULL,
  "payeeCreditCodeSnapshot" TEXT,
  "payeeBankName" TEXT,
  "payeeBankAccount" TEXT,
  "expectedContractSummary" TEXT NOT NULL,
  "urgencyReason" TEXT NOT NULL,
  "expectedSignDate" DATE NOT NULL,
  "requestedAmountCents" BIGINT NOT NULL,
  "approvedAmountCents" BIGINT,
  "paidAmountCents" BIGINT NOT NULL DEFAULT 0,
  "convertedAmountCents" BIGINT NOT NULL DEFAULT 0,
  "refundedAmountCents" BIGINT NOT NULL DEFAULT 0,
  "expenseConvertedAmountCents" BIGINT NOT NULL DEFAULT 0,
  "applicantUserId" TEXT NOT NULL,
  "closedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "TemporaryContractAdvance_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "TemporaryContractAdvance_status_check" CHECK (
    "status" IN (
      'approval_pending',
      'returned_for_revision',
      'abandoned',
      'rejected',
      'approved_pending_payment',
      'partially_paid',
      'paid_open',
      'closed'
    )
  ),
  CONSTRAINT "TemporaryContractAdvance_amounts_check" CHECK (
    "requestedAmountCents" > 0
    AND ("approvedAmountCents" IS NULL OR ("approvedAmountCents" > 0 AND "approvedAmountCents" <= "requestedAmountCents"))
    AND "paidAmountCents" >= 0
    AND "convertedAmountCents" >= 0
    AND "refundedAmountCents" >= 0
    AND "expenseConvertedAmountCents" >= 0
    AND ("convertedAmountCents" + "refundedAmountCents" + "expenseConvertedAmountCents") <= "paidAmountCents"
  ),
  CONSTRAINT "TemporaryContractAdvance_text_check" CHECK (
    length(btrim("payeeNameSnapshot")) BETWEEN 1 AND 120
    AND length(btrim("payeeNormalizedName")) BETWEEN 1 AND 120
    AND length(btrim("expectedContractSummary")) BETWEEN 1 AND 500
    AND length(btrim("urgencyReason")) BETWEEN 1 AND 1000
  )
);

CREATE UNIQUE INDEX "TemporaryContractAdvance_code_key" ON "TemporaryContractAdvance"("code");
CREATE INDEX "TemporaryContractAdvance_projectId_status_expectedSignDate_idx"
  ON "TemporaryContractAdvance"("projectId", "status", "expectedSignDate");
CREATE INDEX "TemporaryContractAdvance_projectId_payeeNormalizedName_idx"
  ON "TemporaryContractAdvance"("projectId", "payeeNormalizedName");
CREATE INDEX "TemporaryContractAdvance_projectId_payeeBusinessPartyId_idx"
  ON "TemporaryContractAdvance"("projectId", "payeeBusinessPartyId");
CREATE INDEX "TemporaryContractAdvance_projectId_createdAt_idx"
  ON "TemporaryContractAdvance"("projectId", "createdAt");

CREATE TABLE "TemporaryContractAdvanceAttachment" (
  "id" TEXT NOT NULL,
  "temporaryAdvanceId" TEXT NOT NULL,
  "fileId" TEXT NOT NULL,
  "uploadedByUserId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "TemporaryContractAdvanceAttachment_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "TemporaryContractAdvanceAttachment_temporaryAdvanceId_fkey"
    FOREIGN KEY ("temporaryAdvanceId") REFERENCES "TemporaryContractAdvance"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "TemporaryContractAdvanceAttachment_temporaryAdvanceId_fileId_key"
  ON "TemporaryContractAdvanceAttachment"("temporaryAdvanceId", "fileId");
CREATE INDEX "TemporaryContractAdvanceAttachment_fileId_idx"
  ON "TemporaryContractAdvanceAttachment"("fileId");

CREATE TABLE "TemporaryContractAdvanceExecution" (
  "id" TEXT NOT NULL,
  "temporaryAdvanceId" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "amountCents" BIGINT NOT NULL,
  "paidAt" TIMESTAMP(3) NOT NULL,
  "voucherFileId" TEXT NOT NULL,
  "executedByUserId" TEXT NOT NULL,
  "companyEntityIdSnapshot" TEXT NOT NULL,
  "companyEntityNameSnapshot" TEXT NOT NULL,
  "companyEntityCreditCodeSnapshot" TEXT NOT NULL,
  "note" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "TemporaryContractAdvanceExecution_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "TemporaryContractAdvanceExecution_amount_check" CHECK ("amountCents" > 0),
  CONSTRAINT "TemporaryContractAdvanceExecution_temporaryAdvanceId_fkey"
    FOREIGN KEY ("temporaryAdvanceId") REFERENCES "TemporaryContractAdvance"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "TemporaryContractAdvanceExecution_idempotencyKey_key"
  ON "TemporaryContractAdvanceExecution"("idempotencyKey");
CREATE UNIQUE INDEX "TemporaryContractAdvanceExecution_voucherFileId_key"
  ON "TemporaryContractAdvanceExecution"("voucherFileId");
CREATE INDEX "TemporaryContractAdvanceExecution_temporaryAdvanceId_paidAt_idx"
  ON "TemporaryContractAdvanceExecution"("temporaryAdvanceId", "paidAt");

CREATE TABLE "TemporaryContractAdvanceContractConversion" (
  "id" TEXT NOT NULL,
  "temporaryAdvanceId" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "contractId" TEXT NOT NULL,
  "contractVersionId" TEXT NOT NULL,
  "amountCents" BIGINT NOT NULL,
  "note" TEXT NOT NULL,
  "advanceWarningExceeded" BOOLEAN NOT NULL DEFAULT FALSE,
  "advanceCumulativeRatioBps" INTEGER,
  "convertedByUserId" TEXT NOT NULL,
  "convertedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "TemporaryContractAdvanceContractConversion_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "TemporaryContractAdvanceContractConversion_amount_check" CHECK ("amountCents" > 0),
  CONSTRAINT "TemporaryContractAdvanceContractConversion_note_check" CHECK (length(btrim("note")) BETWEEN 1 AND 500),
  CONSTRAINT "TemporaryContractAdvanceContractConversion_temporaryAdvanceId_fkey"
    FOREIGN KEY ("temporaryAdvanceId") REFERENCES "TemporaryContractAdvance"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "TemporaryContractAdvanceContractConversion_idempotencyKey_key"
  ON "TemporaryContractAdvanceContractConversion"("idempotencyKey");
CREATE INDEX "TemporaryContractAdvanceContractConversion_temporaryAdvanceId_convertedAt_idx"
  ON "TemporaryContractAdvanceContractConversion"("temporaryAdvanceId", "convertedAt");
CREATE INDEX "TemporaryContractAdvanceContractConversion_contractId_convertedAt_idx"
  ON "TemporaryContractAdvanceContractConversion"("contractId", "convertedAt");
CREATE INDEX "TemporaryContractAdvanceContractConversion_contractVersionId_idx"
  ON "TemporaryContractAdvanceContractConversion"("contractVersionId");

CREATE TABLE "TemporaryContractAdvanceRefund" (
  "id" TEXT NOT NULL,
  "temporaryAdvanceId" TEXT NOT NULL,
  "executionId" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "amountCents" BIGINT NOT NULL,
  "receivedAt" DATE NOT NULL,
  "voucherFileId" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "recordedByUserId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "TemporaryContractAdvanceRefund_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "TemporaryContractAdvanceRefund_amount_check" CHECK ("amountCents" > 0),
  CONSTRAINT "TemporaryContractAdvanceRefund_reason_check" CHECK (length(btrim("reason")) BETWEEN 1 AND 500),
  CONSTRAINT "TemporaryContractAdvanceRefund_temporaryAdvanceId_fkey"
    FOREIGN KEY ("temporaryAdvanceId") REFERENCES "TemporaryContractAdvance"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "TemporaryContractAdvanceRefund_executionId_fkey"
    FOREIGN KEY ("executionId") REFERENCES "TemporaryContractAdvanceExecution"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "TemporaryContractAdvanceRefund_idempotencyKey_key"
  ON "TemporaryContractAdvanceRefund"("idempotencyKey");
CREATE UNIQUE INDEX "TemporaryContractAdvanceRefund_voucherFileId_key"
  ON "TemporaryContractAdvanceRefund"("voucherFileId");
CREATE INDEX "TemporaryContractAdvanceRefund_temporaryAdvanceId_receivedAt_idx"
  ON "TemporaryContractAdvanceRefund"("temporaryAdvanceId", "receivedAt");
CREATE INDEX "TemporaryContractAdvanceRefund_executionId_idx"
  ON "TemporaryContractAdvanceRefund"("executionId");

CREATE TABLE "TemporaryContractAdvanceExpenseConversion" (
  "id" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "temporaryAdvanceId" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "amountCents" BIGINT NOT NULL,
  "costCategoryCode" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'approval_pending',
  "requestedByUserId" TEXT NOT NULL,
  "approvedByUserId" TEXT,
  "approvedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "TemporaryContractAdvanceExpenseConversion_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "TemporaryContractAdvanceExpenseConversion_amount_check" CHECK ("amountCents" > 0),
  CONSTRAINT "TemporaryContractAdvanceExpenseConversion_status_check" CHECK (
    "status" IN ('approval_pending', 'approved', 'rejected', 'withdrawn')
  ),
  CONSTRAINT "TemporaryContractAdvanceExpenseConversion_reason_check" CHECK (length(btrim("reason")) BETWEEN 1 AND 500),
  CONSTRAINT "TemporaryContractAdvanceExpenseConversion_temporaryAdvanceId_fkey"
    FOREIGN KEY ("temporaryAdvanceId") REFERENCES "TemporaryContractAdvance"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "TemporaryContractAdvanceExpenseConversion_code_key"
  ON "TemporaryContractAdvanceExpenseConversion"("code");
CREATE UNIQUE INDEX "TemporaryContractAdvanceExpenseConversion_idempotencyKey_key"
  ON "TemporaryContractAdvanceExpenseConversion"("idempotencyKey");
CREATE INDEX "TemporaryContractAdvanceExpenseConversion_temporaryAdvanceId_status_idx"
  ON "TemporaryContractAdvanceExpenseConversion"("temporaryAdvanceId", "status");

-- Append-only immutability guard on the three financial fact child tables
CREATE FUNCTION public."jg_temporary_contract_advance_fact_append_only_v1"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '待补合同暂付款的实付、转挂和退款事实不可修改或删除' USING ERRCODE = '23514';
END;
$$;
REVOKE ALL ON FUNCTION public."jg_temporary_contract_advance_fact_append_only_v1"() FROM PUBLIC;

CREATE TRIGGER "TemporaryContractAdvanceExecution_append_only"
  BEFORE UPDATE OR DELETE ON public."TemporaryContractAdvanceExecution"
  FOR EACH ROW EXECUTE FUNCTION public."jg_temporary_contract_advance_fact_append_only_v1"();

CREATE TRIGGER "TemporaryContractAdvanceContractConversion_append_only"
  BEFORE UPDATE OR DELETE ON public."TemporaryContractAdvanceContractConversion"
  FOR EACH ROW EXECUTE FUNCTION public."jg_temporary_contract_advance_fact_append_only_v1"();

CREATE TRIGGER "TemporaryContractAdvanceRefund_append_only"
  BEFORE UPDATE OR DELETE ON public."TemporaryContractAdvanceRefund"
  FOR EACH ROW EXECUTE FUNCTION public."jg_temporary_contract_advance_fact_append_only_v1"();

-- Dedicated physical file-binding guard for TemporaryContractAdvance file columns
-- using the unified advisory lock (190731, 13) without modifying sealed closure routines.
CREATE FUNCTION public."jg_guard_temporary_advance_file_binding_v1"()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  column_name TEXT := TG_ARGV[0];
  is_exclusive BOOLEAN := TG_ARGV[1]::BOOLEAN;
  candidate_file_id TEXT;
  previous_file_id TEXT;
BEGIN
  IF column_name = 'fileId' THEN
    candidate_file_id := NEW."fileId";
    previous_file_id := CASE WHEN TG_OP = 'UPDATE' THEN OLD."fileId" ELSE NULL END;
  ELSIF column_name = 'voucherFileId' THEN
    candidate_file_id := NEW."voucherFileId";
    previous_file_id := CASE WHEN TG_OP = 'UPDATE' THEN OLD."voucherFileId" ELSE NULL END;
  ELSE
    RAISE EXCEPTION '待补合同暂付款文件绑定守卫配置无效' USING ERRCODE = '23514';
  END IF;

  IF candidate_file_id IS NULL OR (TG_OP = 'UPDATE' AND candidate_file_id = previous_file_id) THEN
    RETURN NEW;
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(190731, 13);

  IF EXISTS (
    SELECT 1 FROM public."FileObject" f
    WHERE f."id" = candidate_file_id AND f."supersedesFileObjectId" IS NOT NULL
  ) OR EXISTS (
    SELECT 1 FROM public."FileObject" f
    WHERE f."supersedesFileObjectId" = candidate_file_id
  ) THEN
    RAISE EXCEPTION '文件已被替换或属于替换链文件，不能绑定到待补合同暂付款' USING ERRCODE = '23514';
  END IF;

  IF pg_catalog.to_regprocedure('public.jg_has_exclusive_file_business_binding(text)') IS NOT NULL
     AND pg_catalog.has_function_privilege(
       current_user,
       'public.jg_has_exclusive_file_business_binding(text)',
       'EXECUTE'
     )
     AND public.jg_has_exclusive_file_business_binding(candidate_file_id)
  THEN
    RAISE EXCEPTION '该文件已被其他独占业务记录绑定，不能重复用于待补合同暂付款' USING ERRCODE = '23514';
  END IF;

  IF is_exclusive THEN
    IF EXISTS (
      SELECT 1 FROM public."TemporaryContractAdvanceExecution" e
      WHERE e."voucherFileId" = candidate_file_id
        AND NOT (TG_TABLE_NAME = 'TemporaryContractAdvanceExecution' AND e."id" = NEW."id")
    ) OR EXISTS (
      SELECT 1 FROM public."TemporaryContractAdvanceRefund" r
      WHERE r."voucherFileId" = candidate_file_id
        AND NOT (TG_TABLE_NAME = 'TemporaryContractAdvanceRefund' AND r."id" = NEW."id")
    ) OR EXISTS (
      SELECT 1 FROM public."TemporaryContractAdvanceAttachment" a
      WHERE a."fileId" = candidate_file_id
        AND NOT (TG_TABLE_NAME = 'TemporaryContractAdvanceAttachment' AND a."id" = NEW."id")
    ) THEN
      RAISE EXCEPTION '该回单文件已被其他待补合同暂付款记录绑定，不能重复使用' USING ERRCODE = '23514';
    END IF;
  ELSE
    IF EXISTS (
      SELECT 1 FROM public."TemporaryContractAdvanceExecution" e
      WHERE e."voucherFileId" = candidate_file_id
    ) OR EXISTS (
      SELECT 1 FROM public."TemporaryContractAdvanceRefund" r
      WHERE r."voucherFileId" = candidate_file_id
    ) THEN
      RAISE EXCEPTION '该文件已被用作待补合同暂付款银行回单，不能作为依据附件复用' USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public."jg_guard_temporary_advance_file_binding_v1"() FROM PUBLIC;

CREATE TRIGGER "TemporaryContractAdvanceAttachment_file_binding_guard_v1"
  BEFORE INSERT OR UPDATE OF "fileId" ON public."TemporaryContractAdvanceAttachment"
  FOR EACH ROW EXECUTE FUNCTION public."jg_guard_temporary_advance_file_binding_v1"('fileId', 'false');

CREATE TRIGGER "TemporaryContractAdvanceExecution_file_binding_guard_v1"
  BEFORE INSERT OR UPDATE OF "voucherFileId" ON public."TemporaryContractAdvanceExecution"
  FOR EACH ROW EXECUTE FUNCTION public."jg_guard_temporary_advance_file_binding_v1"('voucherFileId', 'true');

CREATE TRIGGER "TemporaryContractAdvanceRefund_file_binding_guard_v1"
  BEFORE INSERT OR UPDATE OF "voucherFileId" ON public."TemporaryContractAdvanceRefund"
  FOR EACH ROW EXECUTE FUNCTION public."jg_guard_temporary_advance_file_binding_v1"('voucherFileId', 'true');

-- Physical FileObject retention FKs (matching SpotProcurementRefund / ContractEconomicReviewFileReference)
ALTER TABLE public."TemporaryContractAdvanceAttachment"
  ADD CONSTRAINT "TemporaryContractAdvanceAttachment_fileId_fkey"
    FOREIGN KEY ("fileId") REFERENCES public."FileObject"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE public."TemporaryContractAdvanceExecution"
  ADD CONSTRAINT "TemporaryContractAdvanceExecution_voucherFileId_fkey"
    FOREIGN KEY ("voucherFileId") REFERENCES public."FileObject"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE public."TemporaryContractAdvanceRefund"
  ADD CONSTRAINT "TemporaryContractAdvanceRefund_voucherFileId_fkey"
    FOREIGN KEY ("voucherFileId") REFERENCES public."FileObject"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- Allow ProjectFundingAllocation to allocate and reverse temporary_contract_advance_execution
ALTER TABLE public."ProjectFundingAllocation"
  DROP CONSTRAINT IF EXISTS "ProjectFundingAllocation_execution_type_check",
  ADD CONSTRAINT "ProjectFundingAllocation_execution_type_check" CHECK (
    "executionType" IN (
      'payment_execution',
      'project_expense_execution',
      'spot_procurement_payment_execution',
      'expense_claim_payment_execution',
      'employee_loan_disbursement',
      'fund_execution',
      'fund_movement',
      'contract_proxy_execution',
      'temporary_contract_advance_execution'
    )
  );

-- Also extend PaymentRequest remaining-withdrawal constraint to allow contract_advance
-- so refunded Phase 1 contract advances can withdraw unused approved remainders cleanly.
ALTER TABLE public."PaymentRequest"
  DROP CONSTRAINT IF EXISTS "PaymentRequest_remaining_withdrawn_cents_check",
  ADD CONSTRAINT "PaymentRequest_remaining_withdrawn_cents_check" CHECK (
    "remainingWithdrawnCents" IS NULL OR (
      "sourceType" IN ('signed_settlement', 'contract_advance')
      AND "approvedAmountCents" IS NOT NULL
      AND "remainingWithdrawnCents" BETWEEN 1 AND "approvedAmountCents"
    )
  );

CREATE OR REPLACE FUNCTION public.jg_guard_payment_remaining_withdrawal_v1() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."remainingWithdrawnCents" IS NOT NULL THEN
      RAISE EXCEPTION '付款申请的未付款须在原审批通过后撤回' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD."remainingWithdrawnCents" IS DISTINCT FROM NEW."remainingWithdrawnCents" THEN
    IF OLD."remainingWithdrawnCents" IS NOT NULL
      OR OLD."sourceType" NOT IN ('signed_settlement', 'contract_advance')
      OR OLD."status" NOT IN ('approved_pending_payment', 'partially_paid')
      OR OLD."approvedAmountCents" IS NULL
      OR NEW."remainingWithdrawnCents" IS DISTINCT FROM OLD."approvedAmountCents" - OLD."paidAmountCents"
      OR NEW."approvedAmountCents" IS DISTINCT FROM OLD."approvedAmountCents"
      OR NEW."paidAmountCents" IS DISTINCT FROM OLD."paidAmountCents"
    THEN
      RAISE EXCEPTION '付款申请只能一次性撤回原审批尚未支付的部分' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.jg_guard_payment_remaining_withdrawal_v1() FROM PUBLIC;

-- Idempotent least-privilege grants for production restricted roles
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'jiangkong_runtime') THEN
    GRANT SELECT, INSERT, UPDATE ON TABLE public."TemporaryContractAdvance" TO jiangkong_runtime;
    GRANT SELECT, INSERT, DELETE ON TABLE public."TemporaryContractAdvanceAttachment" TO jiangkong_runtime;
    GRANT SELECT, INSERT ON TABLE public."TemporaryContractAdvanceExecution" TO jiangkong_runtime;
    GRANT SELECT, INSERT ON TABLE public."TemporaryContractAdvanceContractConversion" TO jiangkong_runtime;
    GRANT SELECT, INSERT ON TABLE public."TemporaryContractAdvanceRefund" TO jiangkong_runtime;
    GRANT SELECT, INSERT, UPDATE ON TABLE public."TemporaryContractAdvanceExpenseConversion" TO jiangkong_runtime;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'jiangkong_backup_reader') THEN
    GRANT SELECT ON TABLE public."TemporaryContractAdvance" TO jiangkong_backup_reader;
    GRANT SELECT ON TABLE public."TemporaryContractAdvanceAttachment" TO jiangkong_backup_reader;
    GRANT SELECT ON TABLE public."TemporaryContractAdvanceExecution" TO jiangkong_backup_reader;
    GRANT SELECT ON TABLE public."TemporaryContractAdvanceContractConversion" TO jiangkong_backup_reader;
    GRANT SELECT ON TABLE public."TemporaryContractAdvanceRefund" TO jiangkong_backup_reader;
    GRANT SELECT ON TABLE public."TemporaryContractAdvanceExpenseConversion" TO jiangkong_backup_reader;
  END IF;
END $$;

COMMIT;
