-- Migration #420: Procurement Multi-Reimbursement / Mixed Direct-Payment Alignment (Wave D Decision C)
-- & Optional Procurement Close Attachments (`GeneralProcurementCloseAttachment`, `SpotProcurementCloseAttachment`)
--
-- Safety guarantees:
--   1. Runs inside a single Prisma transaction (NO CREATE INDEX CONCURRENTLY).
--   2. Double-apply idempotent (IF NOT EXISTS / CREATE OR REPLACE / DROP ... IF EXISTS / ADD COLUMN IF NOT EXISTS).
--   3. All identifiers <= 63 ASCII bytes.
--   4. Relaxes #388 single-reimbursement unique indexes on `ExpenseClaimProcurementLink` to per-claim uniqueness
--      (`(expenseClaimId, generalProcurementId)` / `(expenseClaimId, spotProcurementId)`) while allowing multiple
--      reimbursements and direct payments to coexist on the same open procurement.
--   5. Updates #388's 3 triggers (`guard_general_procurement_payment`, `jg_guard_expense_claim_procurement_link`,
--      `jg_guard_spot_payment_claim_link_mutex`) to allow mixed direct payments + multiple employee reimbursements
--      on open procurements while preserving all safety invariants (status/closed/voided, no general+spot mix,
--      same project/scope, max 20 links per claim, ActualPurchaseBatch mutex, SpotProcurementReceipt mutex,
--      pending SpotProcurementVersion mutex).
--   6. Adds optional `closeNote` / `closedByUserId` columns and append-only close attachment tables with
--      least-privilege grants (`jiangkong_runtime`: SELECT, INSERT only; `jiangkong_backup_reader`: SELECT only;
--      NO PUBLIC privileges).

BEGIN;
SET LOCAL search_path = pg_catalog, public;

-- ============================================================================
-- 1. Relax #388 partial unique indexes to per-claim uniqueness
-- ============================================================================

DROP INDEX IF EXISTS public."ExpenseClaimProcurementLink_active_gp_uniq";
DROP INDEX IF EXISTS public."ExpenseClaimProcurementLink_active_sp_uniq";

CREATE UNIQUE INDEX IF NOT EXISTS "ExpenseClaimProcurementLink_claim_active_gp_uniq"
  ON public."ExpenseClaimProcurementLink"("expenseClaimId", "generalProcurementId")
  WHERE "isActive" = true AND "generalProcurementId" IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "ExpenseClaimProcurementLink_claim_active_sp_uniq"
  ON public."ExpenseClaimProcurementLink"("expenseClaimId", "spotProcurementId")
  WHERE "isActive" = true AND "spotProcurementId" IS NOT NULL;

-- ============================================================================
-- 2. Update #388 triggers for Decision C (mixed direct payment + multi-reimbursement)
-- ============================================================================

CREATE OR REPLACE FUNCTION public."guard_general_procurement_payment"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  source public."GeneralProcurement"%ROWTYPE;
  batch public."ActualPurchaseBatch"%ROWTYPE;
  batch_used NUMERIC;
  batch_refunded NUMERIC;
  next_exposure NUMERIC;
  previous_exposure NUMERIC := 0;
  active_claims CONSTANT TEXT[] := ARRAY['approval_pending','approved_pending_payment','partially_paid','paid','offset_completed'];
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW."generalProcurementId", NEW."generalProcurementRequestKey", NEW."generalProcurementFingerprint") IS DISTINCT FROM (OLD."generalProcurementId", OLD."generalProcurementRequestKey", OLD."generalProcurementFingerprint") THEN
    -- Allow #388 historical backfill to clear legacy reimbursement columns once the link row is materialized.
    IF NOT (
      OLD."claimType" = 'reimbursement'
      AND OLD."actualPurchaseBatchId" IS NULL
      AND OLD."generalProcurementId" IS NOT NULL
      AND NEW."claimType" = 'reimbursement'
      AND NEW."generalProcurementId" IS NULL
      AND NEW."generalProcurementRequestKey" IS NULL
      AND NEW."generalProcurementFingerprint" IS NULL
      AND NEW."linkedProcurementKind" = 'general'
      AND EXISTS (
        SELECT 1 FROM public."ExpenseClaimProcurementLink" l
        WHERE l."expenseClaimId" = NEW."id"
          AND l."procurementKind" = 'general'
          AND l."generalProcurementId" = OLD."generalProcurementId"
      )
    ) THEN
      RAISE EXCEPTION 'procurement payment source is immutable' USING ERRCODE = '23514';
    END IF;
  END IF;

  IF NEW."generalProcurementId" IS NULL THEN RETURN NEW; END IF;

  IF NEW."claimType" IS DISTINCT FROM 'incidental_expense' THEN
    RAISE EXCEPTION 'procurement payment source mismatch' USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'UPDATE' AND NEW."actualPurchaseBatchId" IS DISTINCT FROM OLD."actualPurchaseBatchId" THEN
    RAISE EXCEPTION 'procurement payment batch is immutable' USING ERRCODE = '23514';
  END IF;

  IF NEW."actualPurchaseBatchId" IS NOT NULL THEN
    SELECT * INTO batch FROM public."ActualPurchaseBatch" WHERE "id" = NEW."actualPurchaseBatchId" FOR UPDATE;
    SELECT * INTO source FROM public."GeneralProcurement" WHERE "id" = NEW."generalProcurementId" FOR KEY SHARE;
    IF batch."kind" IS DISTINCT FROM 'general' OR batch."procurementId" IS DISTINCT FROM source."id"
      OR batch."status" = 'voided'
      OR source."requestProtocolVersion" IS DISTINCT FROM 2
      OR (TG_OP = 'INSERT' AND source."status" IS DISTINCT FROM 'approved_pending_procurement')
      OR (TG_OP = 'UPDATE' AND source."status" NOT IN ('approved_pending_procurement', 'closed'))
      OR (TG_OP = 'UPDATE' AND source."status" = 'closed' AND OLD."status" = 'draft' AND NEW."status" NOT IN ('rejected', 'voided'))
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

    -- ActualPurchaseBatch remains mutually exclusive with active reimbursement links.
    IF (
      TG_OP = 'INSERT'
      OR (
        NEW."voidedAt" IS NULL
        AND NEW."status" NOT IN ('rejected', 'voided', 'withdrawn')
        AND OLD."status" = 'draft'
      )
    ) AND EXISTS (
      SELECT 1 FROM public."ExpenseClaimProcurementLink" l
      WHERE l."generalProcurementId" = source."id" AND l."isActive" = true
    ) THEN
      RAISE EXCEPTION '该综合采购申请已关联员工垫付报销，不能再发起实际采购批次付款' USING ERRCODE = '23514';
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

  SELECT * INTO source FROM public."GeneralProcurement" WHERE "id" = NEW."generalProcurementId" FOR UPDATE;

  IF source."requestProtocolVersion" = 2 THEN
    IF (TG_OP = 'INSERT' AND source."status" IS DISTINCT FROM 'approved_pending_procurement')
      OR (TG_OP = 'UPDATE' AND source."status" NOT IN ('approved_pending_procurement', 'closed'))
      OR (TG_OP = 'UPDATE' AND source."status" = 'closed' AND OLD."status" = 'draft' AND NEW."status" NOT IN ('rejected', 'voided'))
      OR NEW."claimType" IS DISTINCT FROM 'incidental_expense'
      OR NEW."projectId" IS DISTINCT FROM source."projectId"
      OR NEW."incidentalExpenseCategory" IS DISTINCT FROM ('procurement_' || source."category")
      OR nullif(btrim(NEW."generalProcurementRequestKey"),'') IS NULL
      OR NOT coalesce(NEW."generalProcurementFingerprint" ~ '^[a-f0-9]{64}$', false)
    THEN
      RAISE EXCEPTION 'procurement payment source mismatch' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF source."requestProtocolVersion" = 1 THEN
    IF (TG_OP = 'INSERT' AND source."status" IS DISTINCT FROM 'archived')
      OR (TG_OP = 'UPDATE' AND source."status" NOT IN ('archived', 'closed'))
      OR (TG_OP = 'UPDATE' AND source."status" = 'closed' AND OLD."status" = 'draft' AND NEW."status" NOT IN ('rejected', 'voided'))
      OR NEW."claimType" IS DISTINCT FROM 'incidental_expense'
      OR source."projectId" IS NULL
      OR NEW."projectId" IS DISTINCT FROM source."projectId"
      OR NEW."incidentalExpenseCategory" IS DISTINCT FROM ('procurement_' || source."category")
      OR nullif(btrim(NEW."generalProcurementRequestKey"),'') IS NULL
      OR NOT coalesce(NEW."generalProcurementFingerprint" ~ '^[a-f0-9]{64}$', false)
    THEN
      RAISE EXCEPTION 'procurement payment source mismatch' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'procurement payment source mismatch' USING ERRCODE = '23514';
END;
$$;

REVOKE ALL ON FUNCTION public."guard_general_procurement_payment"() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public."jg_guard_expense_claim_procurement_link"()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  claim_row public."ExpenseClaim"%ROWTYPE;
  gp_row public."GeneralProcurement"%ROWTYPE;
  sp_row public."SpotProcurement"%ROWTYPE;
  active_link_count INTEGER;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_setting('app.jg_deleting_unsubmitted_expense_claim', true) IS DISTINCT FROM OLD."expenseClaimId" THEN
      RAISE EXCEPTION '不能直接物理删除采购关联记录，请通过草稿移除或删除草稿流程操作'
        USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF (NEW."id", NEW."expenseClaimId", NEW."procurementKind", NEW."generalProcurementId", NEW."spotProcurementId", NEW."createdAt")
      IS DISTINCT FROM (OLD."id", OLD."expenseClaimId", OLD."procurementKind", OLD."generalProcurementId", OLD."spotProcurementId", OLD."createdAt")
    THEN
      RAISE EXCEPTION '采购关联记录的主体标识不可修改' USING ERRCODE = '23514';
    END IF;

    IF OLD."isActive" = false THEN
      IF NEW IS DISTINCT FROM OLD THEN
        RAISE EXCEPTION '已释放的采购关联记录不可重新激活或修改' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END IF;
  END IF;

  SELECT * INTO claim_row
  FROM public."ExpenseClaim"
  WHERE "id" = NEW."expenseClaimId"
  FOR KEY SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '关联的费用报销单不存在' USING ERRCODE = '23503';
  END IF;

  IF NEW."isActive" = false THEN
    IF TG_OP = 'INSERT' THEN
      RAISE EXCEPTION '不能直接插入已释放状态的采购关联记录' USING ERRCODE = '23514';
    END IF;
    IF NOT (
      (claim_row."status" = 'draft' AND claim_row."voidedAt" IS NULL)
      OR claim_row."voidedAt" IS NOT NULL
      OR claim_row."status" IN ('rejected', 'voided', 'withdrawn')
    ) THEN
      RAISE EXCEPTION '只有草稿态移除或报销单终止后才能释放关联采购单' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  -- Active link validation (INSERT or UPDATE keeping isActive = true)
  IF claim_row."status" IS DISTINCT FROM 'draft'
    OR claim_row."claimType" IS DISTINCT FROM 'reimbursement'
    OR claim_row."actualPurchaseBatchId" IS NOT NULL
    OR claim_row."voidedAt" IS NOT NULL
    OR claim_row."linkedProcurementKind" IS DISTINCT FROM NEW."procurementKind"
  THEN
    RAISE EXCEPTION '仅草稿态且未关联采购批次的员工垫付报销单可关联采购申请' USING ERRCODE = '23514';
  END IF;

  -- On UPDATE of sortOrder/updatedAt for an already-active link, parent/target eligibility was already verified at link creation
  -- (and if procurement became closed/changed later, submit/editReturnedDraft enforces current eligibility).
  IF TG_OP = 'UPDATE' AND OLD."isActive" = true AND NEW."isActive" = true THEN
    RETURN NEW;
  END IF;

  -- Enforce max 20 active links per expense claim
  SELECT COUNT(*) INTO active_link_count
  FROM public."ExpenseClaimProcurementLink" l
  WHERE l."expenseClaimId" = NEW."expenseClaimId"
    AND l."isActive" = true;
  IF active_link_count >= 20 THEN
    RAISE EXCEPTION '单张报销单最多只能关联 20 笔采购申请' USING ERRCODE = '23514';
  END IF;

  IF NEW."procurementKind" = 'general' THEN
    SELECT * INTO gp_row
    FROM public."GeneralProcurement"
    WHERE "id" = NEW."generalProcurementId"
    FOR KEY SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION '关联的综合采购申请不存在' USING ERRCODE = '23503';
    END IF;
    IF claim_row."projectId" IS DISTINCT FROM gp_row."projectId" THEN
      RAISE EXCEPTION '合并报销的所有综合采购申请必须与报销单所属项目/公司日常一致' USING ERRCODE = '23514';
    END IF;
    IF NOT (
      (gp_row."requestProtocolVersion" = 2 AND gp_row."status" = 'approved_pending_procurement')
      OR (gp_row."requestProtocolVersion" = 1 AND gp_row."status" = 'archived')
    ) THEN
      RAISE EXCEPTION '只有审批通过待办理（或已归档）的综合采购申请可关联员工垫付报销' USING ERRCODE = '23514';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public."ActualPurchaseBatch" b
      WHERE b."kind" = 'general'
        AND b."procurementId" = gp_row."id"
        AND b."status" <> 'voided'
        AND (
          b."status" = 'cost_confirmed'
          OR EXISTS (
            SELECT 1 FROM public."ExpenseClaim" bc
            WHERE bc."actualPurchaseBatchId" = b."id"
              AND bc."voidedAt" IS NULL
              AND bc."status" NOT IN ('rejected', 'voided', 'withdrawn')
          )
        )
    ) THEN
      RAISE EXCEPTION '该综合采购申请已有实际采购批次占用，不能关联员工垫付报销' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW."procurementKind" = 'spot_material' THEN
    SELECT * INTO sp_row
    FROM public."SpotProcurement"
    WHERE "id" = NEW."spotProcurementId"
    FOR KEY SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION '关联的零星材料采购申请不存在' USING ERRCODE = '23503';
    END IF;
    IF claim_row."projectId" IS NULL OR claim_row."projectId" IS DISTINCT FROM sp_row."projectId" THEN
      RAISE EXCEPTION '合并报销的所有零星材料采购申请必须属于同一项目' USING ERRCODE = '23514';
    END IF;
    IF sp_row."status" IS DISTINCT FROM 'approved_in_progress'
      OR sp_row."closedAt" IS NOT NULL
      OR sp_row."abandonedAt" IS NOT NULL
      OR sp_row."voidedAt" IS NOT NULL
      OR NOT EXISTS (
        SELECT 1 FROM public."SpotProcurementVersion" v
        WHERE v."id" = sp_row."currentVersionId"
          AND v."status" = 'approved'
          AND v."requestProtocolVersion" IN (1, 2)
      )
    THEN
      RAISE EXCEPTION '只有审批通过办理中的零星材料采购申请可关联员工垫付报销' USING ERRCODE = '23514';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public."SpotProcurementVersion" v
      WHERE v."procurementId" = sp_row."id" AND v."status" = 'approval_pending'
    ) THEN
      RAISE EXCEPTION '该零星材料采购申请存在审批中的修订版本，不能关联员工垫付报销' USING ERRCODE = '23514';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public."SpotProcurementReceipt" r
      WHERE r."procurementId" = sp_row."id"
        AND r."invalidatedAt" IS NULL
        AND (r."status" IN ('submitted', 'reviewed', 'locked') OR r."actualCostCents" > 0)
    ) THEN
      RAISE EXCEPTION '该零星材料采购申请已确认收货成本，不能关联员工垫付报销' USING ERRCODE = '23514';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public."ActualPurchaseBatch" b
      WHERE b."kind" = 'spot_material'
        AND b."procurementId" = sp_row."id"
        AND b."status" <> 'voided'
        AND (
          b."status" = 'cost_confirmed'
          OR EXISTS (
            SELECT 1 FROM public."SpotProcurementPayment" bp
            WHERE bp."actualPurchaseBatchId" = b."id"
              AND bp."status" IN ('draft','approval_pending','approved','approved_pending_payment','partially_paid','paid','settled')
          )
          OR EXISTS (
            SELECT 1 FROM public."ExpenseClaim" bc
            WHERE bc."actualPurchaseBatchId" = b."id"
              AND bc."voidedAt" IS NULL
              AND bc."status" NOT IN ('rejected', 'voided', 'withdrawn')
          )
        )
    ) THEN
      RAISE EXCEPTION '该零星材料采购申请已有实际采购批次占用，不能关联员工垫付报销' USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public."jg_guard_expense_claim_procurement_link"() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public."jg_guard_spot_payment_claim_link_mutex"()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW."status" = 'invalidated' OR NEW."status" IN ('voided', 'withdrawn', 'rejected', 'returned') THEN
    RETURN NEW;
  END IF;

  -- Non-batch direct spot payments may coexist with employee reimbursements under Decision C.
  -- Only ActualPurchaseBatch payments remain mutually exclusive with active reimbursement links.
  IF NEW."actualPurchaseBatchId" IS NULL THEN
    RETURN NEW;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public."ExpenseClaimProcurementLink" l
    WHERE l."spotProcurementId" = NEW."procurementId"
      AND l."isActive" = true
  ) THEN
    RAISE EXCEPTION '该零星材料采购申请已关联员工垫付报销，不能再发起实际采购批次付款'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public."jg_guard_spot_payment_claim_link_mutex"() FROM PUBLIC;

-- ============================================================================
-- 3. Optional Procurement Close Metadata & Close Attachment Tables
-- ============================================================================

ALTER TABLE public."GeneralProcurement"
  ADD COLUMN IF NOT EXISTS "closeNote" TEXT;

ALTER TABLE public."SpotProcurement"
  ADD COLUMN IF NOT EXISTS "closedByUserId" TEXT,
  ADD COLUMN IF NOT EXISTS "closeNote" TEXT;

CREATE TABLE IF NOT EXISTS public."GeneralProcurementCloseAttachment" (
  "id" TEXT NOT NULL,
  "procurementId" TEXT NOT NULL,
  "fileId" TEXT NOT NULL,
  "uploadedByUserId" TEXT NOT NULL,
  "sortOrder" INTEGER NOT NULL DEFAULT 1,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "GeneralProcurementCloseAttachment_pkey" PRIMARY KEY ("id")
);

ALTER TABLE public."GeneralProcurementCloseAttachment"
  DROP CONSTRAINT IF EXISTS "GeneralProcurementCloseAttachment_sort_chk",
  ADD CONSTRAINT "GeneralProcurementCloseAttachment_sort_chk"
    CHECK ("sortOrder" >= 1),
  DROP CONSTRAINT IF EXISTS "GeneralProcurementCloseAttachment_procurementId_fkey",
  ADD CONSTRAINT "GeneralProcurementCloseAttachment_procurementId_fkey"
    FOREIGN KEY ("procurementId") REFERENCES public."GeneralProcurement"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  DROP CONSTRAINT IF EXISTS "GeneralProcurementCloseAttachment_fileId_fkey",
  ADD CONSTRAINT "GeneralProcurementCloseAttachment_fileId_fkey"
    FOREIGN KEY ("fileId") REFERENCES public."FileObject"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  DROP CONSTRAINT IF EXISTS "GeneralProcurementCloseAttachment_uploadedByUserId_fkey",
  ADD CONSTRAINT "GeneralProcurementCloseAttachment_uploadedByUserId_fkey"
    FOREIGN KEY ("uploadedByUserId") REFERENCES public."User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE UNIQUE INDEX IF NOT EXISTS "GeneralProcurementCloseAttachment_proc_file_uniq"
  ON public."GeneralProcurementCloseAttachment"("procurementId", "fileId");

CREATE INDEX IF NOT EXISTS "GeneralProcurementCloseAttachment_fileId_idx"
  ON public."GeneralProcurementCloseAttachment"("fileId");

CREATE INDEX IF NOT EXISTS "GeneralProcurementCloseAttachment_proc_sort_idx"
  ON public."GeneralProcurementCloseAttachment"("procurementId", "sortOrder");

CREATE TABLE IF NOT EXISTS public."SpotProcurementCloseAttachment" (
  "id" TEXT NOT NULL,
  "procurementId" TEXT NOT NULL,
  "fileId" TEXT NOT NULL,
  "uploadedByUserId" TEXT NOT NULL,
  "sortOrder" INTEGER NOT NULL DEFAULT 1,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SpotProcurementCloseAttachment_pkey" PRIMARY KEY ("id")
);

ALTER TABLE public."SpotProcurementCloseAttachment"
  DROP CONSTRAINT IF EXISTS "SpotProcurementCloseAttachment_sort_chk",
  ADD CONSTRAINT "SpotProcurementCloseAttachment_sort_chk"
    CHECK ("sortOrder" >= 1),
  DROP CONSTRAINT IF EXISTS "SpotProcurementCloseAttachment_procurementId_fkey",
  ADD CONSTRAINT "SpotProcurementCloseAttachment_procurementId_fkey"
    FOREIGN KEY ("procurementId") REFERENCES public."SpotProcurement"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  DROP CONSTRAINT IF EXISTS "SpotProcurementCloseAttachment_fileId_fkey",
  ADD CONSTRAINT "SpotProcurementCloseAttachment_fileId_fkey"
    FOREIGN KEY ("fileId") REFERENCES public."FileObject"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  DROP CONSTRAINT IF EXISTS "SpotProcurementCloseAttachment_uploadedByUserId_fkey",
  ADD CONSTRAINT "SpotProcurementCloseAttachment_uploadedByUserId_fkey"
    FOREIGN KEY ("uploadedByUserId") REFERENCES public."User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE UNIQUE INDEX IF NOT EXISTS "SpotProcurementCloseAttachment_proc_file_uniq"
  ON public."SpotProcurementCloseAttachment"("procurementId", "fileId");

CREATE INDEX IF NOT EXISTS "SpotProcurementCloseAttachment_fileId_idx"
  ON public."SpotProcurementCloseAttachment"("fileId");

CREATE INDEX IF NOT EXISTS "SpotProcurementCloseAttachment_proc_sort_idx"
  ON public."SpotProcurementCloseAttachment"("procurementId", "sortOrder");

-- ============================================================================
-- 4. Least-Privilege Grants (NO PUBLIC, NO WITH GRANT OPTION, NO DELETE)
-- ============================================================================

REVOKE ALL ON TABLE public."GeneralProcurementCloseAttachment" FROM PUBLIC;
REVOKE ALL ON TABLE public."SpotProcurementCloseAttachment" FROM PUBLIC;

DO $close_attachment_acl$
DECLARE
  acl RECORD;
  runtime_oid oid;
  tbl TEXT;
BEGIN
  FOR acl IN
    SELECT DISTINCT grantee, table_name
    FROM information_schema.role_table_grants
    WHERE table_schema = 'public'
      AND table_name IN ('GeneralProcurementCloseAttachment', 'SpotProcurementCloseAttachment')
      AND grantee <> current_user
  LOOP
    IF acl.grantee = 'PUBLIC' THEN
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC', acl.table_name);
    ELSE
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM %I', acl.table_name, acl.grantee);
    END IF;
  END LOOP;

  SELECT oid INTO runtime_oid FROM pg_catalog.pg_roles WHERE rolname = 'jiangkong_runtime';
  IF runtime_oid IS NOT NULL THEN
    FOREACH tbl IN ARRAY ARRAY['GeneralProcurementCloseAttachment', 'SpotProcurementCloseAttachment'] LOOP
      EXECUTE format('GRANT SELECT, INSERT ON TABLE public.%I TO jiangkong_runtime', tbl);

      IF NOT has_table_privilege(runtime_oid, format('public.%I', tbl), 'SELECT')
        OR NOT has_table_privilege(runtime_oid, format('public.%I', tbl), 'INSERT')
        OR has_table_privilege(runtime_oid, format('public.%I', tbl), 'DELETE')
        OR has_table_privilege(runtime_oid, format('public.%I', tbl), 'TRUNCATE')
        OR has_table_privilege(runtime_oid, format('public.%I', tbl), 'REFERENCES')
        OR has_table_privilege(runtime_oid, format('public.%I', tbl), 'TRIGGER')
        OR has_table_privilege(runtime_oid, format('public.%I', tbl), 'SELECT WITH GRANT OPTION')
        OR has_table_privilege(runtime_oid, format('public.%I', tbl), 'INSERT WITH GRANT OPTION')
      THEN
        RAISE EXCEPTION 'RUNTIME_ROLE_CLOSE_ATTACHMENT_GRANT_VERIFY_FAILED_%', tbl USING ERRCODE = '55000';
      END IF;
    END LOOP;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'jiangkong_backup_reader') THEN
    GRANT SELECT ON TABLE public."GeneralProcurementCloseAttachment" TO jiangkong_backup_reader;
    GRANT SELECT ON TABLE public."SpotProcurementCloseAttachment" TO jiangkong_backup_reader;
  END IF;
END;
$close_attachment_acl$;

COMMIT;
