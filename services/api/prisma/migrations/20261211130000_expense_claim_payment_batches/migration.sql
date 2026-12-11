-- Migration #389: Phase 2 Expense Claim Batch Payments (`ExpenseClaimPaymentBatch`)
-- Issue: #710 (Epic #707)
--
-- Safety guarantees:
--   1. Single-transaction DDL (`BEGIN; ... COMMIT;`), NO `CREATE INDEX CONCURRENTLY`.
--   2. Double-apply idempotent (`IF NOT EXISTS`, `CREATE OR REPLACE`, `DROP ... IF EXISTS`).
--   3. All identifiers <= 63 ASCII bytes.
--   4. ZERO modifications to sealed SHA-256 objects (`jg_file_business_binding_columns`,
--      `jg_project_owner_settlement_voucher_bound`, `jg_enforce_exclusive_file_business_binding`,
--      `FileObject` triggers, 9-param signature of `jg_record_expense_public_cash_voucher`,
--      `jg_validate_expense_public_cash_impact_v1`).
--   5. Full bidirectional exclusive file guard across `jg_file_business_collision_columns()`,
--      replacement chains, derived/indirect tables, `#372+` 6 tables, `#385` 4 tables, and self.
--   6. Preserves `#387` (`#704`) `openingTreatment` ('not_included' | 'included_in_opening') invariants.
--   7. Least privilege: `jiangkong_runtime` gets `SELECT, INSERT` ONLY on `ExpenseClaimPaymentBatch`
--      and `EXECUTE` on `jg_record_expense_public_cash_batch_voucher`; `jiangkong_backup_reader`
--      gets `SELECT` ONLY on `ExpenseClaimPaymentBatch`; NEITHER role gets any access to
--      `jg_expense_public_cash_batch_witness`.

BEGIN;
SET LOCAL search_path = pg_catalog, public;

-- ============================================================================
-- 1. Append-only table `public."ExpenseClaimPaymentBatch"`
-- ============================================================================

CREATE TABLE IF NOT EXISTS public."ExpenseClaimPaymentBatch" (
  "id" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "payloadFingerprint" TEXT NOT NULL,
  "voucherFileId" TEXT NOT NULL,
  "accountId" TEXT NOT NULL,
  "scopeKey" TEXT NOT NULL,
  "actualPayerCompanyId" TEXT,
  "actualPayerName" TEXT NOT NULL,
  "payeeIdentityKey" TEXT NOT NULL,
  "payeeDisplayName" TEXT NOT NULL,
  "paymentMethod" TEXT NOT NULL,
  "paidAt" TIMESTAMP(3) NOT NULL,
  "totalAmountCents" BIGINT NOT NULL,
  "claimCount" INTEGER NOT NULL,
  "note" TEXT,
  "recordedByUserId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ExpenseClaimPaymentBatch_pkey" PRIMARY KEY ("id")
);

ALTER TABLE public."ExpenseClaimPaymentBatch"
  DROP CONSTRAINT IF EXISTS "ExpenseClaimPaymentBatch_fingerprint_chk",
  ADD CONSTRAINT "ExpenseClaimPaymentBatch_fingerprint_chk"
    CHECK ("payloadFingerprint" ~ '^[0-9a-f]{64}$'),
  DROP CONSTRAINT IF EXISTS "ExpenseClaimPaymentBatch_totalAmount_chk",
  ADD CONSTRAINT "ExpenseClaimPaymentBatch_totalAmount_chk"
    CHECK ("totalAmountCents" > 0),
  DROP CONSTRAINT IF EXISTS "ExpenseClaimPaymentBatch_claimCount_chk",
  ADD CONSTRAINT "ExpenseClaimPaymentBatch_claimCount_chk"
    CHECK ("claimCount" >= 2 AND "claimCount" <= 50),
  DROP CONSTRAINT IF EXISTS "ExpenseClaimPaymentBatch_voucherFileId_fkey",
  ADD CONSTRAINT "ExpenseClaimPaymentBatch_voucherFileId_fkey"
    FOREIGN KEY ("voucherFileId") REFERENCES public."FileObject"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  DROP CONSTRAINT IF EXISTS "ExpenseClaimPaymentBatch_accountId_fkey",
  ADD CONSTRAINT "ExpenseClaimPaymentBatch_accountId_fkey"
    FOREIGN KEY ("accountId") REFERENCES public."RegisteredFundAccount"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  DROP CONSTRAINT IF EXISTS "ExpenseClaimPaymentBatch_actualPayerCompanyId_fkey",
  ADD CONSTRAINT "ExpenseClaimPaymentBatch_actualPayerCompanyId_fkey"
    FOREIGN KEY ("actualPayerCompanyId") REFERENCES public."CompanyEntity"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  DROP CONSTRAINT IF EXISTS "ExpenseClaimPaymentBatch_recordedByUserId_fkey",
  ADD CONSTRAINT "ExpenseClaimPaymentBatch_recordedByUserId_fkey"
    FOREIGN KEY ("recordedByUserId") REFERENCES public."User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE UNIQUE INDEX IF NOT EXISTS "ExpenseClaimPaymentBatch_code_key"
  ON public."ExpenseClaimPaymentBatch"("code");

CREATE UNIQUE INDEX IF NOT EXISTS "ExpenseClaimPaymentBatch_idempotencyKey_key"
  ON public."ExpenseClaimPaymentBatch"("idempotencyKey");

CREATE UNIQUE INDEX IF NOT EXISTS "ExpenseClaimPaymentBatch_voucherFileId_key"
  ON public."ExpenseClaimPaymentBatch"("voucherFileId");

CREATE INDEX IF NOT EXISTS "ExpenseClaimPaymentBatch_accountId_paidAt_idx"
  ON public."ExpenseClaimPaymentBatch"("accountId", "paidAt");

CREATE INDEX IF NOT EXISTS "ExpenseClaimPaymentBatch_recordedByUserId_idx"
  ON public."ExpenseClaimPaymentBatch"("recordedByUserId");

CREATE INDEX IF NOT EXISTS "ExpenseClaimPaymentBatch_payeeIdentityKey_idx"
  ON public."ExpenseClaimPaymentBatch"("payeeIdentityKey");

CREATE OR REPLACE FUNCTION public.jg_expense_claim_payment_batch_immutable()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  RAISE EXCEPTION '合并实付总单记录不可修改或删除' USING ERRCODE = '23514';
END;
$$;

REVOKE ALL ON FUNCTION public.jg_expense_claim_payment_batch_immutable() FROM PUBLIC;

DROP TRIGGER IF EXISTS "ExpenseClaimPaymentBatch_immutable_trg" ON public."ExpenseClaimPaymentBatch";
CREATE TRIGGER "ExpenseClaimPaymentBatch_immutable_trg"
  BEFORE UPDATE OR DELETE ON public."ExpenseClaimPaymentBatch"
  FOR EACH ROW EXECUTE FUNCTION public.jg_expense_claim_payment_batch_immutable();

-- ============================================================================
-- 2. Alter `public."ExpenseClaimPaymentExecution"` (nullable voucher + batch FK)
-- ============================================================================

ALTER TABLE public."ExpenseClaimPaymentExecution"
  ALTER COLUMN "voucherFileId" DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS "paymentBatchId" TEXT;

ALTER TABLE public."ExpenseClaimPaymentExecution"
  DROP CONSTRAINT IF EXISTS "ExpenseClaimPaymentExecution_paymentBatchId_fkey",
  ADD CONSTRAINT "ExpenseClaimPaymentExecution_paymentBatchId_fkey"
    FOREIGN KEY ("paymentBatchId") REFERENCES public."ExpenseClaimPaymentBatch"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  DROP CONSTRAINT IF EXISTS "ExpenseClaimPaymentExecution_voucher_or_batch_chk",
  ADD CONSTRAINT "ExpenseClaimPaymentExecution_voucher_or_batch_chk"
    CHECK (num_nonnulls("voucherFileId", "paymentBatchId") = 1);

CREATE UNIQUE INDEX IF NOT EXISTS "ExpenseClaimPaymentExecution_batch_claim_uniq"
  ON public."ExpenseClaimPaymentExecution"("paymentBatchId", "expenseClaimId")
  WHERE "paymentBatchId" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "ExpenseClaimPaymentExecution_paymentBatchId_idx"
  ON public."ExpenseClaimPaymentExecution"("paymentBatchId");

-- ============================================================================
-- 3. Full Bidirectional Exclusive File Guard + Batch Execution Guard
-- ============================================================================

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

  -- Check FileObject replacement chain (neither superseded nor superseding)
  IF EXISTS (
    SELECT 1
    FROM public."FileObject" r
    WHERE r."supersedesFileObjectId" = fid
  ) THEN
    RAISE EXCEPTION '该文件已接入文件替换链，不能再绑定独占业务事实'
      USING ERRCODE = '23505', CONSTRAINT = 'exclusive_file_business_binding_guard';
  END IF;

  -- Scan full central collision registry (both exclusive = true and exclusive = false)
  FOR binding IN
    SELECT * FROM public.jg_file_business_collision_columns()
  LOOP
    IF binding."tableName" = 'ContractSignedChange' THEN
      -- appendixFormalFileId references ContractFormalFile.id; resolved below via ContractFormalFile.fileId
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

  -- Scan derived, indirect, #372+ 6 tables, #385 4 tables, and self-table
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
    OR EXISTS (SELECT 1 FROM public."ExpenseClaimPaymentBatch" x WHERE x."voucherFileId" = fid AND x."id" <> NEW."id")
  THEN
    RAISE EXCEPTION '该文件已绑定其他资金凭证或独占业务事实，不能重复使用'
      USING ERRCODE = '23505', CONSTRAINT = 'exclusive_file_business_binding_guard';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.jg_efb_expense_claim_payment_batch_voucher() FROM PUBLIC;

DROP TRIGGER IF EXISTS "ExpenseClaimPaymentBatch_voucher_guard_trg" ON public."ExpenseClaimPaymentBatch";
CREATE TRIGGER "ExpenseClaimPaymentBatch_voucher_guard_trg"
  BEFORE INSERT OR UPDATE OF "voucherFileId" ON public."ExpenseClaimPaymentBatch"
  FOR EACH ROW EXECUTE FUNCTION public.jg_efb_expense_claim_payment_batch_voucher();

CREATE OR REPLACE FUNCTION public.jg_expense_claim_payment_batch_require_executions()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  exec_count integer;
  exec_total bigint;
BEGIN
  SELECT count(*)::integer, coalesce(sum(e."amountCents"), 0)::bigint
  INTO exec_count, exec_total
  FROM public."ExpenseClaimPaymentExecution" e
  WHERE e."paymentBatchId" = NEW."id";

  IF exec_count IS DISTINCT FROM NEW."claimCount"
    OR exec_count < 2
    OR exec_total IS DISTINCT FROM NEW."totalAmountCents" THEN
    RAISE EXCEPTION '合并实付批次必须包含完整且金额守恒的明细实付记录'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public."ExpenseClaimPaymentExecution" e
    JOIN public."RegisteredOperationalPayment" p
      ON p."expenseExecutionId" = e."id"
    WHERE e."paymentBatchId" = NEW."id"
      AND (
        p."accountId" IS DISTINCT FROM NEW."accountId"
        OR p."actualPayerCompanyId" IS DISTINCT FROM NEW."actualPayerCompanyId"
        OR p."actualPayerName" IS DISTINCT FROM NEW."actualPayerName"
      )
  ) THEN
    RAISE EXCEPTION '合并实付批次与资金账户实付记录不一致'
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.jg_expense_claim_payment_batch_require_executions() FROM PUBLIC;

DROP TRIGGER IF EXISTS "ExpenseClaimPaymentBatch_require_executions_trg" ON public."ExpenseClaimPaymentBatch";
CREATE CONSTRAINT TRIGGER "ExpenseClaimPaymentBatch_require_executions_trg"
  AFTER INSERT ON public."ExpenseClaimPaymentBatch"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.jg_expense_claim_payment_batch_require_executions();

CREATE OR REPLACE FUNCTION public.jg_registered_operational_payment_batch_consistency()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  batch_row record;
BEGIN
  IF NEW."expenseExecutionId" IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT b."id", b."accountId", b."scopeKey", b."actualPayerCompanyId", b."actualPayerName"
  INTO batch_row
  FROM public."ExpenseClaimPaymentExecution" e
  JOIN public."ExpenseClaimPaymentBatch" b ON b."id" = e."paymentBatchId"
  WHERE e."id" = NEW."expenseExecutionId";

  IF FOUND THEN
    IF NEW."accountId" IS DISTINCT FROM batch_row."accountId"
      OR NEW."actualPayerCompanyId" IS DISTINCT FROM batch_row."actualPayerCompanyId"
      OR NEW."actualPayerName" IS DISTINCT FROM batch_row."actualPayerName" THEN
      RAISE EXCEPTION '合并实付资金扣减账户必须与合并实付批次账户一致'
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.jg_registered_operational_payment_batch_consistency() FROM PUBLIC;

DROP TRIGGER IF EXISTS "RegisteredOperationalPayment_batch_consistency_trg" ON public."RegisteredOperationalPayment";
CREATE TRIGGER "RegisteredOperationalPayment_batch_consistency_trg"
  BEFORE INSERT OR UPDATE OF "expenseExecutionId", "accountId", "actualPayerCompanyId", "actualPayerName"
  ON public."RegisteredOperationalPayment"
  FOR EACH ROW EXECUTE FUNCTION public.jg_registered_operational_payment_batch_consistency();

-- Back-patch the 4 #385 dedicated fund voucher triggers to also reject files bound to ExpenseClaimPaymentBatch
CREATE OR REPLACE FUNCTION public.jg_guard_project_cash_return_evidence() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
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
    OR EXISTS (SELECT 1 FROM public."ExpenseClaimPaymentBatch" x WHERE x."voucherFileId" = fid) THEN
    RAISE EXCEPTION '该文件已绑定其他资金凭证或独占业务事实，不能重复使用'
      USING ERRCODE = '23505', CONSTRAINT = 'exclusive_file_business_binding_guard';
  END IF;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION public.jg_guard_project_cash_return_evidence() FROM PUBLIC;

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
    IF public.jg_has_exclusive_file_business_binding(fid)
      OR EXISTS (
        SELECT 1 FROM public."OfflinePaidBackfillRecord" x
        WHERE x."id" <> NEW."id"
          AND fid IN (x."approvalProofFileId", x."paymentVoucherFileId", x."invoiceFileId", x."repaymentVoucherFileId")
      )
      OR EXISTS (SELECT 1 FROM public."ProjectCashReturnRegistration" x WHERE x."evidenceFileId" = fid)
      OR EXISTS (SELECT 1 FROM public."RegisteredFundAdvanceReceipt" x WHERE x."evidenceFileId" = fid)
      OR EXISTS (SELECT 1 FROM public."NonOperatingIncomeRegistration" x WHERE x."evidenceFileId" = fid)
      OR EXISTS (SELECT 1 FROM public."ExpenseClaimPaymentBatch" x WHERE x."voucherFileId" = fid) THEN
      RAISE EXCEPTION '该文件已绑定其他资金凭证或独占业务事实，不能重复用于补录单据'
        USING ERRCODE = '23505', CONSTRAINT = 'exclusive_file_business_binding_guard';
    END IF;
  END LOOP;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION public."jg_guard_offline_paid_backfill_files"() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.jg_guard_registered_fund_advance_evidence() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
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
    OR EXISTS (SELECT 1 FROM public."ExpenseClaimPaymentBatch" x WHERE x."voucherFileId" = fid) THEN
    RAISE EXCEPTION '该文件已绑定其他资金凭证或独占业务事实，不能重复使用'
      USING ERRCODE = '23505', CONSTRAINT = 'exclusive_file_business_binding_guard';
  END IF;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION public.jg_guard_registered_fund_advance_evidence() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.jg_guard_non_operating_income_evidence() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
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
    OR EXISTS (SELECT 1 FROM public."ExpenseClaimPaymentBatch" x WHERE x."voucherFileId" = fid) THEN
    RAISE EXCEPTION '该文件已绑定其他资金凭证或独占业务事实，不能重复使用'
      USING ERRCODE = '23505', CONSTRAINT = 'exclusive_file_business_binding_guard';
  END IF;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION public.jg_guard_non_operating_income_evidence() FROM PUBLIC;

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

-- Bidirectional guard on ExpenseClaimPaymentExecution
CREATE OR REPLACE FUNCTION public.jg_expense_claim_payment_execution_batch_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  batch_row public."ExpenseClaimPaymentBatch"%ROWTYPE;
  claim_type TEXT;
BEGIN
  IF NEW."voucherFileId" IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(190731, 13);
    IF EXISTS (
      SELECT 1 FROM public."ExpenseClaimPaymentBatch" b
      WHERE b."voucherFileId" = NEW."voucherFileId"
    ) THEN
      RAISE EXCEPTION '该文件已绑定其他业务记录，不能重复使用'
        USING ERRCODE = '23505', CONSTRAINT = 'exclusive_file_business_binding_guard';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW."paymentBatchId" IS NULL THEN
    RAISE EXCEPTION '实付明细必须关联个人回单或合并实付批次' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO batch_row
  FROM public."ExpenseClaimPaymentBatch" b
  WHERE b."id" = NEW."paymentBatchId";

  IF NOT FOUND
    OR batch_row.xmin::text IS DISTINCT FROM (txid_current() % 4294967296)::text
    OR batch_row."paidAt" IS DISTINCT FROM NEW."paidAt"
    OR batch_row."paymentMethod" IS DISTINCT FROM NEW."paymentMethod"
    OR batch_row."recordedByUserId" IS DISTINCT FROM NEW."recordedByUserId"
  THEN
    RAISE EXCEPTION '合并实付明细必须与同事务合并总单事实一致' USING ERRCODE = '23514';
  END IF;

  SELECT c."claimType" INTO claim_type
  FROM public."ExpenseClaim" c
  WHERE c."id" = NEW."expenseClaimId";

  IF claim_type IS DISTINCT FROM 'reimbursement' THEN
    RAISE EXCEPTION '合并实付仅支持员工垫付/费用报销单' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.jg_expense_claim_payment_execution_batch_guard() FROM PUBLIC;

DROP TRIGGER IF EXISTS "ExpenseClaimPaymentExecution_batch_guard_trg" ON public."ExpenseClaimPaymentExecution";
CREATE TRIGGER "ExpenseClaimPaymentExecution_batch_guard_trg"
  BEFORE INSERT OR UPDATE ON public."ExpenseClaimPaymentExecution"
  FOR EACH ROW EXECUTE FUNCTION public.jg_expense_claim_payment_execution_batch_guard();

-- ============================================================================
-- 4. Public Cash Batch Witness, Deferred Trigger, Procedure & #387 Fact Guard
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.jg_expense_public_cash_batch_witness (
  batch_id text PRIMARY KEY,
  expected_registration_id text NOT NULL,
  opening_treatment text NOT NULL CHECK (opening_treatment IN ('not_included', 'included_in_opening')),
  expected_count integer NOT NULL CHECK (expected_count >= 2 AND expected_count <= 50),
  expected_total_cents bigint NOT NULL CHECK (expected_total_cents > 0),
  transaction_id bigint NOT NULL
);

REVOKE ALL ON TABLE public.jg_expense_public_cash_batch_witness FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.jg_finish_expense_public_cash_batch_voucher()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $cash_batch_finish$
DECLARE
  batch_row public."ExpenseClaimPaymentBatch"%ROWTYPE;
  matched_count integer;
  matched_total numeric;
  opening_count integer;
  opening_match_count integer;
  chain_count integer;
  chain_max_depth integer;
  chain_prev_count integer;
  cur_txid text := (txid_current() % 4294967296)::text;
BEGIN
  IF NEW.transaction_id IS DISTINCT FROM txid_current() THEN
    RAISE EXCEPTION 'EXPENSE_PUBLIC_CASH_BATCH_DEBIT_REQUIRED' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO batch_row
  FROM public."ExpenseClaimPaymentBatch" b
  WHERE b."id" = NEW.batch_id
    AND b.xmin::text = cur_txid
    AND b."totalAmountCents" = NEW.expected_total_cents
    AND b."claimCount" = NEW.expected_count;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'EXPENSE_PUBLIC_CASH_BATCH_DEBIT_REQUIRED' USING ERRCODE = '23514';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public."RegisteredFundAccount" account
    WHERE account.id = batch_row."accountId"
      AND account.kind = 'public_cash'
      AND account."scopeKey" = 'public_cash'
      AND account."companyEntityId" IS NULL
  ) THEN
    RAISE EXCEPTION 'EXPENSE_PUBLIC_CASH_BATCH_DEBIT_REQUIRED' USING ERRCODE = '23514';
  END IF;

  SELECT count(*)::integer, coalesce(sum(execution."amountCents"), 0)
  INTO matched_count, matched_total
  FROM public."ExpenseClaimPaymentExecution" execution
  JOIN public."ExpenseClaim" claim ON claim.id = execution."expenseClaimId"
  JOIN public."RegisteredOperationalPayment" payment ON payment."expenseExecutionId" = execution.id
  WHERE execution."paymentBatchId" = NEW.batch_id
    AND execution."voucherFileId" IS NULL
    AND execution.xmin::text = cur_txid
    AND payment.xmin::text = cur_txid
    AND payment."accountId" = batch_row."accountId"
    AND payment."projectId" IS NOT DISTINCT FROM claim."projectId"
    AND payment."originalDebtorCompanyId" IS NOT DISTINCT FROM claim."companyEntityId"
    AND payment."actorUserId" = execution."recordedByUserId"
    AND payment."amountCents" = execution."amountCents"
    AND payment."paidAt" = execution."paidAt"
    AND payment."actualPayerCompanyId" IS NULL
    AND payment."actualPayerName" = '公共现金'
    AND payment."openingTreatment" = NEW.opening_treatment;

  IF matched_count IS DISTINCT FROM NEW.expected_count
    OR matched_total IS DISTINCT FROM NEW.expected_total_cents THEN
    RAISE EXCEPTION 'EXPENSE_PUBLIC_CASH_BATCH_DEBIT_REQUIRED' USING ERRCODE = '23514';
  END IF;

  IF NEW.opening_treatment = 'included_in_opening' THEN
    SELECT count(*)::integer,
           count(*) FILTER (
             WHERE payment."registrationId" IS NULL
               AND payment."previousRegistrationId" = NEW.expected_registration_id
               AND payment."openingTreatment" = 'included_in_opening'
           )::integer
    INTO opening_count, opening_match_count
    FROM public."ExpenseClaimPaymentExecution" execution
    JOIN public."RegisteredOperationalPayment" payment ON payment."expenseExecutionId" = execution.id
    WHERE execution."paymentBatchId" = NEW.batch_id;

    IF opening_count IS DISTINCT FROM NEW.expected_count
      OR opening_match_count IS DISTINCT FROM NEW.expected_count THEN
      RAISE EXCEPTION 'EXPENSE_PUBLIC_CASH_BATCH_DEBIT_REQUIRED' USING ERRCODE = '23514';
    END IF;
  ELSE
    WITH RECURSIVE chain(reg_id, prev_id, depth, visited) AS (
      SELECT r.id, r."previousRegistrationId", 1, ARRAY[r.id]
      FROM public."FundAccountBalanceRegistration" r
      WHERE r."accountId" = batch_row."accountId"
        AND r."previousRegistrationId" = NEW.expected_registration_id
        AND r.kind = 'operational_payment'
        AND r.status = 'confirmed'
        AND r.xmin::text = cur_txid
      UNION ALL
      SELECT r.id, r."previousRegistrationId", c.depth + 1, c.visited || r.id
      FROM chain c
      JOIN public."FundAccountBalanceRegistration" r
        ON r."previousRegistrationId" = c.reg_id
      WHERE r."accountId" = batch_row."accountId"
        AND r.kind = 'operational_payment'
        AND r.status = 'confirmed'
        AND r.xmin::text = cur_txid
        AND NOT (r.id = ANY(c.visited))
        AND c.depth < NEW.expected_count
    )
    SELECT count(DISTINCT c.reg_id)::integer,
           coalesce(max(c.depth), 0)::integer,
           count(DISTINCT c.prev_id)::integer
    INTO chain_count, chain_max_depth, chain_prev_count
    FROM chain c
    WHERE c.reg_id IN (
      SELECT payment."registrationId"
      FROM public."ExpenseClaimPaymentExecution" execution
      JOIN public."RegisteredOperationalPayment" payment ON payment."expenseExecutionId" = execution.id
      WHERE execution."paymentBatchId" = NEW.batch_id
        AND payment."registrationId" IS NOT NULL
    );

    IF chain_count IS DISTINCT FROM NEW.expected_count
      OR chain_max_depth IS DISTINCT FROM NEW.expected_count
      OR chain_prev_count IS DISTINCT FROM NEW.expected_count THEN
      RAISE EXCEPTION 'EXPENSE_PUBLIC_CASH_BATCH_DEBIT_REQUIRED' USING ERRCODE = '23514';
    END IF;
  END IF;

  DELETE FROM public.jg_expense_public_cash_batch_witness WHERE batch_id = NEW.batch_id;
  RETURN NULL;
END;
$cash_batch_finish$;

REVOKE ALL ON FUNCTION public.jg_finish_expense_public_cash_batch_voucher() FROM PUBLIC;

DROP TRIGGER IF EXISTS "jg_expense_public_cash_batch_debit_trg" ON public.jg_expense_public_cash_batch_witness;
CREATE CONSTRAINT TRIGGER "jg_expense_public_cash_batch_debit_trg"
  AFTER INSERT ON public.jg_expense_public_cash_batch_witness
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public.jg_finish_expense_public_cash_batch_voucher();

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

  -- Lock target ExpenseClaim rows in canonical ascending id order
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
    'executions', executions_json
  );
END;
$cash_batch_write$;

REVOKE ALL ON FUNCTION public.jg_record_expense_public_cash_batch_voucher(
  text, text, text, text, text, text, text, timestamp, text, text, text, text, jsonb, text, text
) FROM PUBLIC;

-- Upgrade jg_validate_expense_public_cash_fact_v1() to resolve batch voucherFileId
-- while strictly preserving #387 (#704) openingTreatment checks verbatim.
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
    execution."amountCents", COALESCE(execution."voucherFileId", batch."voucherFileId") AS "voucherFileId",
    claim.id AS claim_id, claim.code,
    claim."claimType", payment.id AS payment_id, payment."originalDebtorCompanyId",
    payment."openingTreatment",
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
  LEFT JOIN public."ExpenseClaimPaymentBatch" batch ON batch.id = execution."paymentBatchId"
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
    AND account."companyEntityId" IS NULL
    AND (
      execution."paymentBatchId" IS NULL
      OR (
        batch."accountId" = payment."accountId"
        AND batch."scopeKey" = 'public_cash'
        AND batch."actualPayerCompanyId" IS NULL
        AND batch."actualPayerName" = '公共现金'
      )
    );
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
    )
    AND (
      (source."openingTreatment" = 'included_in_opening' AND NEW."sourceSnapshot"->>'openingTreatment' = 'included_in_opening')
      OR (source."openingTreatment" = 'not_included' AND NEW."sourceSnapshot"->'openingTreatment' IS NULL)
    ), false
  ) THEN
    RAISE EXCEPTION 'EXPENSE_PUBLIC_CASH_FACT_SOURCE' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$expense_cash$;

REVOKE ALL ON FUNCTION public.jg_validate_expense_public_cash_fact_v1() FROM PUBLIC;

-- ============================================================================
-- 5. Least-Privilege Role Grants & Inherited Default ACL Cleanup
-- ============================================================================

REVOKE ALL ON TABLE public."ExpenseClaimPaymentBatch" FROM PUBLIC;

DO $batch_grants$
DECLARE
  owner_oid oid := current_user::regrole::oid;
  runtime_oid oid;
  backup_oid oid;
  routine_sig text := 'public.jg_record_expense_public_cash_batch_voucher(text,text,text,text,text,text,text,timestamp,text,text,text,text,jsonb,text,text)';
  target record;
BEGIN
  SELECT oid INTO runtime_oid FROM pg_catalog.pg_roles WHERE rolname = 'jiangkong_runtime';
  SELECT oid INTO backup_oid FROM pg_catalog.pg_roles WHERE rolname = 'jiangkong_backup_reader';

  -- Strip any inherited default ACLs from private witness table and all trigger/security functions
  FOR target IN
    SELECT 'TABLE public.jg_expense_public_cash_batch_witness' AS obj, acl.grantee
    FROM pg_catalog.pg_class rel,
         LATERAL pg_catalog.aclexplode(coalesce(rel.relacl, pg_catalog.acldefault('r', rel.relowner))) acl
    WHERE rel.oid = 'public.jg_expense_public_cash_batch_witness'::regclass
      AND acl.grantee <> owner_oid
    UNION
    SELECT 'FUNCTION ' || p.oid::regprocedure::text AS obj, acl.grantee
    FROM pg_catalog.pg_proc p,
         LATERAL pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) acl
    WHERE p.oid IN (
      'public.jg_expense_claim_payment_batch_immutable()'::regprocedure,
      'public.jg_efb_expense_claim_payment_batch_voucher()'::regprocedure,
      'public.jg_expense_claim_payment_batch_require_executions()'::regprocedure,
      'public.jg_guard_project_cash_return_evidence()'::regprocedure,
      'public.jg_guard_offline_paid_backfill_files()'::regprocedure,
      'public.jg_guard_registered_fund_advance_evidence()'::regprocedure,
      'public.jg_guard_non_operating_income_evidence()'::regprocedure,
      'public.jg_expense_claim_payment_execution_batch_guard()'::regprocedure,
      'public.jg_finish_expense_public_cash_batch_voucher()'::regprocedure,
      'public.jg_validate_expense_public_cash_fact_v1()'::regprocedure,
      routine_sig::regprocedure
    )
      AND acl.grantee <> owner_oid
  LOOP
    EXECUTE format(
      'REVOKE ALL ON %s FROM %s',
      target.obj,
      CASE WHEN target.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(target.grantee)) END
    );
  END LOOP;

  IF runtime_oid IS NOT NULL THEN
    IF runtime_oid = owner_oid OR EXISTS (
      SELECT 1 FROM pg_catalog.pg_roles
      WHERE oid = runtime_oid
        AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
    ) THEN
      RAISE EXCEPTION 'RUNTIME_ROLE_NOT_RESTRICTED: jiangkong_runtime must be a distinct non-superuser role'
        USING ERRCODE = '55000';
    END IF;

    REVOKE ALL ON TABLE public."ExpenseClaimPaymentBatch" FROM jiangkong_runtime;
    GRANT SELECT, INSERT ON TABLE public."ExpenseClaimPaymentBatch" TO jiangkong_runtime;

    REVOKE ALL ON TABLE public.jg_expense_public_cash_batch_witness FROM jiangkong_runtime;
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO jiangkong_runtime', routine_sig);

    IF pg_catalog.has_table_privilege(runtime_oid, 'public."ExpenseClaimPaymentBatch"', 'UPDATE')
      OR pg_catalog.has_table_privilege(runtime_oid, 'public."ExpenseClaimPaymentBatch"', 'DELETE')
      OR pg_catalog.has_table_privilege(runtime_oid, 'public."ExpenseClaimPaymentBatch"', 'TRUNCATE')
      OR pg_catalog.has_table_privilege(runtime_oid, 'public.jg_expense_public_cash_batch_witness',
        'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
      OR pg_catalog.has_any_column_privilege(runtime_oid, 'public.jg_expense_public_cash_batch_witness',
        'SELECT, INSERT, UPDATE, REFERENCES') THEN
      RAISE EXCEPTION 'LEAST_PRIVILEGE_VIOLATION: invalid jiangkong_runtime grants on #389 tables'
        USING ERRCODE = '55000';
    END IF;
  END IF;

  IF backup_oid IS NOT NULL THEN
    REVOKE ALL ON TABLE public."ExpenseClaimPaymentBatch" FROM jiangkong_backup_reader;
    GRANT SELECT ON TABLE public."ExpenseClaimPaymentBatch" TO jiangkong_backup_reader;
    REVOKE ALL ON TABLE public.jg_expense_public_cash_batch_witness FROM jiangkong_backup_reader;
  END IF;
END;
$batch_grants$;

COMMIT;
