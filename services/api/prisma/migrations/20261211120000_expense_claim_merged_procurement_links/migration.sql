-- Migration #388: Phase 1 Merged Procurement Reimbursement Links (`ExpenseClaimProcurementLink`)
-- Issue: #708 (Epic #707)
--
-- Safety guarantees:
--   1. Runs inside a single Prisma transaction (NO CREATE INDEX CONCURRENTLY).
--   2. Double-apply idempotent (IF NOT EXISTS / CREATE OR REPLACE / DROP ... IF EXISTS / NOT EXISTS backfill).
--   3. All identifiers <= 63 ASCII bytes.
--   4. Step A re-installs `ExpenseClaim_lock_standalone_assignment` (and `ExpenseClaim_lock_construction_enterprise`)
--      with explicit column filtering BEFORE Step B historical backfill so clearing legacy columns on
--      historical approved rows never re-triggers `ProjectAffiliateAssignment` checks.
--   5. `ExpenseClaim.generalProcurementId` now belongs exclusively to `incidental_expense` direct payments;
--      all `reimbursement` procurement links live exclusively in `ExpenseClaimProcurementLink` + `linkedProcurementKind`.
--   6. Least privilege: `jiangkong_runtime` receives `SELECT, INSERT, UPDATE` ONLY (NO `DELETE`) on
--      `ExpenseClaimProcurementLink`; `jiangkong_backup_reader` receives `SELECT` ONLY; all new/updated
--      functions revoke `PUBLIC` privileges.

BEGIN;
SET LOCAL search_path = pg_catalog, public;

-- ============================================================================
-- 1. Table `public."ExpenseClaimProcurementLink"` (single source of truth)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public."ExpenseClaimProcurementLink" (
  "id" TEXT NOT NULL,
  "expenseClaimId" TEXT NOT NULL,
  "procurementKind" TEXT NOT NULL,
  "generalProcurementId" TEXT,
  "spotProcurementId" TEXT,
  "sortOrder" INTEGER NOT NULL DEFAULT 1,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "releasedAt" TIMESTAMP(3),
  "releasedByUserId" TEXT,
  "releaseReason" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ExpenseClaimProcurementLink_pkey" PRIMARY KEY ("id")
);

ALTER TABLE public."ExpenseClaimProcurementLink"
  DROP CONSTRAINT IF EXISTS "ExpenseClaimProcurementLink_kind_chk",
  ADD CONSTRAINT "ExpenseClaimProcurementLink_kind_chk"
    CHECK ("procurementKind" IN ('general', 'spot_material')),
  DROP CONSTRAINT IF EXISTS "ExpenseClaimProcurementLink_sort_chk",
  ADD CONSTRAINT "ExpenseClaimProcurementLink_sort_chk"
    CHECK ("sortOrder" >= 1),
  DROP CONSTRAINT IF EXISTS "ExpenseClaimProcurementLink_kind_target_chk",
  ADD CONSTRAINT "ExpenseClaimProcurementLink_kind_target_chk"
    CHECK (
      ("procurementKind" = 'general' AND "generalProcurementId" IS NOT NULL AND "spotProcurementId" IS NULL)
      OR ("procurementKind" = 'spot_material' AND "spotProcurementId" IS NOT NULL AND "generalProcurementId" IS NULL)
    ),
  DROP CONSTRAINT IF EXISTS "ExpenseClaimProcurementLink_active_release_chk",
  ADD CONSTRAINT "ExpenseClaimProcurementLink_active_release_chk"
    CHECK (("isActive" = true) = ("releasedAt" IS NULL)),
  DROP CONSTRAINT IF EXISTS "ExpenseClaimProcurementLink_expenseClaimId_fkey",
  ADD CONSTRAINT "ExpenseClaimProcurementLink_expenseClaimId_fkey"
    FOREIGN KEY ("expenseClaimId") REFERENCES public."ExpenseClaim"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  DROP CONSTRAINT IF EXISTS "ExpenseClaimProcurementLink_generalProcurementId_fkey",
  ADD CONSTRAINT "ExpenseClaimProcurementLink_generalProcurementId_fkey"
    FOREIGN KEY ("generalProcurementId") REFERENCES public."GeneralProcurement"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  DROP CONSTRAINT IF EXISTS "ExpenseClaimProcurementLink_spotProcurementId_fkey",
  ADD CONSTRAINT "ExpenseClaimProcurementLink_spotProcurementId_fkey"
    FOREIGN KEY ("spotProcurementId") REFERENCES public."SpotProcurement"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE INDEX IF NOT EXISTS "ExpenseClaimProcurementLink_claim_idx"
  ON public."ExpenseClaimProcurementLink"("expenseClaimId", "isActive", "sortOrder");

CREATE INDEX IF NOT EXISTS "ExpenseClaimProcurementLink_gp_idx"
  ON public."ExpenseClaimProcurementLink"("generalProcurementId");

CREATE INDEX IF NOT EXISTS "ExpenseClaimProcurementLink_sp_idx"
  ON public."ExpenseClaimProcurementLink"("spotProcurementId");

-- ============================================================================
-- 2. Step A: Pre-backfill trigger & schema upgrade (MUST execute BEFORE Step B)
-- ============================================================================

DO $step_a_lock_triggers$
DECLARE
  has_legacy_lock boolean := to_regprocedure('public."lockProjectConstructionEnterpriseFromFormalFact"()') IS NOT NULL;
BEGIN
  DROP TRIGGER IF EXISTS "ExpenseClaim_lock_standalone_assignment" ON public."ExpenseClaim";
  CREATE TRIGGER "ExpenseClaim_lock_standalone_assignment"
    AFTER INSERT OR UPDATE OF "projectId", "claimType", "actualPurchaseBatchId", "status", "voidedAt", "approvedAt"
    ON public."ExpenseClaim"
    FOR EACH ROW WHEN (
      NEW."projectId" IS NOT NULL AND NEW."claimType" IN ('reimbursement', 'incidental_expense')
      AND NEW."actualPurchaseBatchId" IS NULL
      AND NEW."voidedAt" IS NULL AND (
        NEW."status" IN ('approved_pending_payment', 'partially_paid', 'paid')
        OR (NEW."claimType" = 'reimbursement' AND NEW."status" = 'offset_completed')
      )
    ) EXECUTE FUNCTION public.jg_lock_standalone_expense_assignment_v1();

  IF has_legacy_lock THEN
    DROP TRIGGER IF EXISTS "ExpenseClaim_lock_construction_enterprise" ON public."ExpenseClaim";
    CREATE TRIGGER "ExpenseClaim_lock_construction_enterprise"
      AFTER INSERT OR UPDATE OF "projectId", "claimType", "actualPurchaseBatchId", "status", "voidedAt", "approvedAt"
      ON public."ExpenseClaim"
      FOR EACH ROW WHEN (NOT (
        NEW."projectId" IS NOT NULL AND NEW."claimType" IN ('reimbursement', 'incidental_expense')
        AND NEW."actualPurchaseBatchId" IS NULL
        AND NEW."voidedAt" IS NULL AND (
          NEW."status" IN ('approved_pending_payment', 'partially_paid', 'paid')
          OR (NEW."claimType" = 'reimbursement' AND NEW."status" = 'offset_completed')
        )
      )) EXECUTE FUNCTION public."lockProjectConstructionEnterpriseFromFormalFact"();
  END IF;
END;
$step_a_lock_triggers$;

ALTER TABLE public."ExpenseClaim"
  ADD COLUMN IF NOT EXISTS "linkedProcurementKind" TEXT;

ALTER TABLE public."ExpenseClaim"
  DROP CONSTRAINT IF EXISTS "ExpenseClaim_linkedProcurementKind_chk",
  ADD CONSTRAINT "ExpenseClaim_linkedProcurementKind_chk"
    CHECK ("linkedProcurementKind" IS NULL OR "linkedProcurementKind" IN ('general', 'spot_material'));

CREATE INDEX IF NOT EXISTS "ExpenseClaim_linkedProcurementKind_idx"
  ON public."ExpenseClaim"("linkedProcurementKind", "status")
  WHERE "linkedProcurementKind" IS NOT NULL;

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
      RAISE EXCEPTION '该综合采购申请已关联员工垫付报销，不能再发起对公直付' USING ERRCODE = '23514';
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
    RAISE EXCEPTION '该综合采购申请已关联员工垫付报销，不能再发起对公直付' USING ERRCODE = '23514';
  END IF;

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

DROP TRIGGER IF EXISTS "ExpenseClaim_general_procurement_guard" ON public."ExpenseClaim";
CREATE TRIGGER "ExpenseClaim_general_procurement_guard"
  BEFORE INSERT OR UPDATE ON public."ExpenseClaim"
  FOR EACH ROW EXECUTE FUNCTION public."guard_general_procurement_payment"();

CREATE OR REPLACE FUNCTION public."guard_spot_procurement_expense_claim"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."spotProcurementId" IS DISTINCT FROM OLD."spotProcurementId" THEN
    IF NOT (
      OLD."claimType" = 'reimbursement'
      AND OLD."actualPurchaseBatchId" IS NULL
      AND OLD."spotProcurementId" IS NOT NULL
      AND NEW."claimType" = 'reimbursement'
      AND NEW."spotProcurementId" IS NULL
      AND NEW."linkedProcurementKind" = 'spot_material'
      AND EXISTS (
        SELECT 1 FROM public."ExpenseClaimProcurementLink" l
        WHERE l."expenseClaimId" = NEW."id"
          AND l."procurementKind" = 'spot_material'
          AND l."spotProcurementId" = OLD."spotProcurementId"
      )
    ) THEN
      RAISE EXCEPTION 'spot procurement reimbursement source is immutable' USING ERRCODE = '23514';
    END IF;
  END IF;

  IF NEW."spotProcurementId" IS NOT NULL THEN
    RAISE EXCEPTION 'spot procurement reimbursement source mismatch' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public."guard_spot_procurement_expense_claim"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "ExpenseClaim_spot_procurement_guard" ON public."ExpenseClaim";
CREATE TRIGGER "ExpenseClaim_spot_procurement_guard"
  BEFORE INSERT OR UPDATE ON public."ExpenseClaim"
  FOR EACH ROW EXECUTE FUNCTION public."guard_spot_procurement_expense_claim"();

-- Relax legacy checks temporarily for Step B column purification, then re-install strict CHECKs right after backfill.
ALTER TABLE public."ExpenseClaim"
  DROP CONSTRAINT IF EXISTS "ExpenseClaim_incidental_expense_category_check",
  DROP CONSTRAINT IF EXISTS "ExpenseClaim_general_procurement_identity_check",
  DROP CONSTRAINT IF EXISTS "ExpenseClaim_cost_bearing_company_check";

-- ============================================================================
-- 3. Step B: Precheck & Historical Backfill (NO "abandonedAt" on ExpenseClaim!)
-- ============================================================================

DO $step_b_precheck_and_backfill$
DECLARE
  dup_gp_code TEXT;
  dup_sp_code TEXT;
  mixed_gp_code TEXT;
  mixed_sp_code TEXT;
BEGIN
  -- Precheck 1: No GeneralProcurement has >= 2 active reimbursements
  SELECT gp."code" INTO dup_gp_code
  FROM (
    SELECT c."generalProcurementId" AS gp_id, c."id" AS claim_id
    FROM public."ExpenseClaim" c
    WHERE c."claimType" = 'reimbursement'
      AND c."actualPurchaseBatchId" IS NULL
      AND c."generalProcurementId" IS NOT NULL
      AND c."voidedAt" IS NULL
      AND c."status" NOT IN ('voided', 'rejected', 'withdrawn')
    UNION
    SELECT l."generalProcurementId" AS gp_id, l."expenseClaimId" AS claim_id
    FROM public."ExpenseClaimProcurementLink" l
    WHERE l."isActive" = true AND l."generalProcurementId" IS NOT NULL
  ) active_gp
  JOIN public."GeneralProcurement" gp ON gp."id" = active_gp.gp_id
  GROUP BY gp."id", gp."code"
  HAVING COUNT(*) >= 2
  LIMIT 1;
  IF dup_gp_code IS NOT NULL THEN
    RAISE EXCEPTION '综合采购单 % 存在多张未作废报销单，请先处理冲突后再执行迁移 #388', dup_gp_code
      USING ERRCODE = '23505';
  END IF;

  -- Precheck 2: No SpotProcurement has >= 2 active reimbursements
  SELECT sp."code" INTO dup_sp_code
  FROM (
    SELECT c."spotProcurementId" AS sp_id, c."id" AS claim_id
    FROM public."ExpenseClaim" c
    WHERE c."claimType" = 'reimbursement'
      AND c."actualPurchaseBatchId" IS NULL
      AND c."spotProcurementId" IS NOT NULL
      AND c."voidedAt" IS NULL
      AND c."status" NOT IN ('voided', 'rejected', 'withdrawn')
    UNION
    SELECT l."spotProcurementId" AS sp_id, l."expenseClaimId" AS claim_id
    FROM public."ExpenseClaimProcurementLink" l
    WHERE l."isActive" = true AND l."spotProcurementId" IS NOT NULL
  ) active_sp
  JOIN public."SpotProcurement" sp ON sp."id" = active_sp.sp_id
  GROUP BY sp."id", sp."code"
  HAVING COUNT(*) >= 2
  LIMIT 1;
  IF dup_sp_code IS NOT NULL THEN
    RAISE EXCEPTION '零星材料采购单 % 存在多张未作废报销单，请先处理冲突后再执行迁移 #388', dup_sp_code
      USING ERRCODE = '23505';
  END IF;

  -- Precheck 3: No GeneralProcurement mixes active reimbursement with active direct payment / cost-confirmed batch
  SELECT gp."code" INTO mixed_gp_code
  FROM public."GeneralProcurement" gp
  WHERE (
    EXISTS (
      SELECT 1 FROM public."ExpenseClaim" c
      WHERE c."claimType" = 'reimbursement'
        AND c."actualPurchaseBatchId" IS NULL
        AND c."generalProcurementId" = gp."id"
        AND c."voidedAt" IS NULL
        AND c."status" NOT IN ('voided', 'rejected', 'withdrawn')
    )
    OR EXISTS (
      SELECT 1 FROM public."ExpenseClaimProcurementLink" l
      WHERE l."generalProcurementId" = gp."id" AND l."isActive" = true
    )
  )
  AND (
    EXISTS (
      SELECT 1 FROM public."ExpenseClaim" d
      WHERE d."claimType" = 'incidental_expense'
        AND d."generalProcurementId" = gp."id"
        AND d."voidedAt" IS NULL
        AND d."status" NOT IN ('voided', 'rejected', 'withdrawn')
    )
    OR EXISTS (
      SELECT 1 FROM public."ActualPurchaseBatch" b
      WHERE b."kind" = 'general'
        AND b."procurementId" = gp."id"
        AND b."status" <> 'voided'
        AND (
          b."status" = 'cost_confirmed'
          OR EXISTS (
            SELECT 1 FROM public."ExpenseClaim" bc
            WHERE bc."actualPurchaseBatchId" = b."id"
              AND bc."voidedAt" IS NULL
              AND bc."status" NOT IN ('voided', 'rejected', 'withdrawn')
          )
        )
    )
  )
  LIMIT 1;
  IF mixed_gp_code IS NOT NULL THEN
    RAISE EXCEPTION '综合采购单 % 同时存在有效员工报销与对公直付/采购批次成本，请先处理冲突后再执行迁移 #388', mixed_gp_code
      USING ERRCODE = '23514';
  END IF;

  -- Precheck 4: No SpotProcurement mixes active reimbursement with active direct payment / receipt / batch
  SELECT sp."code" INTO mixed_sp_code
  FROM public."SpotProcurement" sp
  WHERE (
    EXISTS (
      SELECT 1 FROM public."ExpenseClaim" c
      WHERE c."claimType" = 'reimbursement'
        AND c."actualPurchaseBatchId" IS NULL
        AND c."spotProcurementId" = sp."id"
        AND c."voidedAt" IS NULL
        AND c."status" NOT IN ('voided', 'rejected', 'withdrawn')
    )
    OR EXISTS (
      SELECT 1 FROM public."ExpenseClaimProcurementLink" l
      WHERE l."spotProcurementId" = sp."id" AND l."isActive" = true
    )
  )
  AND (
    EXISTS (
      SELECT 1 FROM public."SpotProcurementPayment" p
      WHERE p."procurementId" = sp."id"
        AND p."status" IN ('draft','approval_pending','approved','approved_pending_payment','partially_paid','paid','settled')
        AND NOT (
          p."status" = 'draft'
          AND p."draftOrigin" = 'auto_after_procurement_approval'
          AND p."submittedAt" IS NULL
          AND p."settlementAmountCents" = 0
          AND p."approvalAmountCents" = 0
          AND p."companyPaymentAmountCents" = 0
          AND p."supplierBalanceAmountCents" = 0
          AND p."paymentType" IS NULL
          AND p."merchantNameSnapshot" IS NULL
          AND p."payeeNameSnapshot" IS NULL
          AND p."actualPurchaseBatchId" IS NULL
          AND NOT EXISTS (SELECT 1 FROM public."SpotProcurementPaymentLine" l WHERE l."paymentId" = p."id")
          AND NOT EXISTS (SELECT 1 FROM public."SpotProcurementPaymentChannel" ch WHERE ch."paymentId" = p."id")
          AND NOT EXISTS (SELECT 1 FROM public."SpotProcurementPaymentAttachment" att WHERE att."paymentId" = p."id")
          AND NOT EXISTS (SELECT 1 FROM public."SupplierBalanceReservation" r WHERE r."paymentId" = p."id" AND r."status" <> 'released')
        )
    )
    OR EXISTS (
      SELECT 1 FROM public."SpotProcurementReceipt" r
      WHERE r."procurementId" = sp."id"
        AND r."invalidatedAt" IS NULL
        AND (r."status" IN ('submitted', 'reviewed', 'locked') OR r."actualCostCents" > 0)
    )
    OR EXISTS (
      SELECT 1 FROM public."ActualPurchaseBatch" b
      WHERE b."kind" = 'spot_material'
        AND b."procurementId" = sp."id"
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
              AND bc."status" NOT IN ('voided', 'rejected', 'withdrawn')
          )
        )
    )
  )
  LIMIT 1;
  IF mixed_sp_code IS NOT NULL THEN
    RAISE EXCEPTION '零星材料采购单 % 同时存在有效员工报销与对公直付/收货/批次成本，请先处理冲突后再执行迁移 #388', mixed_sp_code
      USING ERRCODE = '23514';
  END IF;

  -- Backfill #377+ reimbursement procurement rows (actualPurchaseBatchId IS NULL) into ExpenseClaimProcurementLink
  INSERT INTO public."ExpenseClaimProcurementLink" (
    "id",
    "expenseClaimId",
    "procurementKind",
    "generalProcurementId",
    "spotProcurementId",
    "sortOrder",
    "isActive",
    "releasedAt",
    "releasedByUserId",
    "releaseReason",
    "createdAt",
    "updatedAt"
  )
  SELECT
    gen_random_uuid()::TEXT,
    c."id",
    CASE WHEN c."generalProcurementId" IS NOT NULL THEN 'general' ELSE 'spot_material' END,
    c."generalProcurementId",
    c."spotProcurementId",
    1,
    (c."voidedAt" IS NULL AND c."status" NOT IN ('rejected', 'voided', 'withdrawn')),
    CASE
      WHEN c."voidedAt" IS NULL AND c."status" NOT IN ('rejected', 'voided', 'withdrawn') THEN NULL
      ELSE COALESCE(c."voidedAt", c."updatedAt", CURRENT_TIMESTAMP)
    END,
    CASE
      WHEN c."voidedAt" IS NULL AND c."status" NOT IN ('rejected', 'voided', 'withdrawn') THEN NULL
      ELSE c."voidedByUserId"
    END,
    CASE
      WHEN c."voidedAt" IS NULL AND c."status" NOT IN ('rejected', 'voided', 'withdrawn') THEN NULL
      WHEN c."voidedAt" IS NOT NULL AND c."status" NOT IN ('rejected', 'voided', 'withdrawn') THEN 'historical_backfill_voided'
      ELSE 'historical_backfill_' || c."status"
    END,
    c."createdAt",
    COALESCE(c."updatedAt", c."createdAt", CURRENT_TIMESTAMP)
  FROM public."ExpenseClaim" c
  WHERE c."claimType" = 'reimbursement'
    AND c."actualPurchaseBatchId" IS NULL
    AND (c."generalProcurementId" IS NOT NULL OR c."spotProcurementId" IS NOT NULL)
    AND NOT EXISTS (
      SELECT 1 FROM public."ExpenseClaimProcurementLink" existing_link
      WHERE existing_link."expenseClaimId" = c."id"
        AND (
          (c."generalProcurementId" IS NOT NULL AND existing_link."generalProcurementId" = c."generalProcurementId")
          OR (c."spotProcurementId" IS NOT NULL AND existing_link."spotProcurementId" = c."spotProcurementId")
        )
    );

  -- Set linkedProcurementKind and CLEAR legacy single-value columns on reimbursement rows
  UPDATE public."ExpenseClaim" c
  SET "linkedProcurementKind" = CASE WHEN c."generalProcurementId" IS NOT NULL THEN 'general' ELSE 'spot_material' END,
      "generalProcurementId" = NULL,
      "spotProcurementId" = NULL,
      "generalProcurementRequestKey" = NULL,
      "generalProcurementFingerprint" = NULL
  WHERE c."claimType" = 'reimbursement'
    AND c."actualPurchaseBatchId" IS NULL
    AND (c."generalProcurementId" IS NOT NULL OR c."spotProcurementId" IS NOT NULL);
END;
$step_b_precheck_and_backfill$;

-- Re-install strict CHECK constraints on ExpenseClaim post-backfill
ALTER TABLE public."ExpenseClaim"
  ADD CONSTRAINT "ExpenseClaim_incidental_expense_category_check" CHECK (
    (
      "claimType" = 'incidental_expense'
      AND "spotProcurementId" IS NULL
      AND "linkedProcurementKind" IS NULL
      AND (
        (
          "generalProcurementId" IS NULL
          AND "incidentalExpenseCategory" IN ('temporary_service','temporary_machinery_shift','sporadic_labor','other_incidental')
        )
        OR (
          "generalProcurementId" IS NOT NULL
          AND "incidentalExpenseCategory" IN (
            'procurement_office_supplies',
            'procurement_construction_tools',
            'procurement_equipment',
            'procurement_software',
            'procurement_services',
            'procurement_gifts',
            'procurement_logistics',
            'procurement_meals',
            'procurement_utilities',
            'procurement_other'
          )
        )
      )
    )
    OR (
      "claimType" = 'reimbursement'
      AND "incidentalExpenseCategory" IS NULL
      AND "generalProcurementId" IS NULL
      AND "spotProcurementId" IS NULL
      AND (
        "linkedProcurementKind" IS NULL
        OR (
          "actualPurchaseBatchId" IS NULL
          AND "linkedProcurementKind" IN ('general', 'spot_material')
          AND ("linkedProcurementKind" <> 'spot_material' OR "projectId" IS NOT NULL)
        )
      )
    )
    OR (
      "claimType" NOT IN ('incidental_expense', 'reimbursement')
      AND "incidentalExpenseCategory" IS NULL
      AND "generalProcurementId" IS NULL
      AND "spotProcurementId" IS NULL
      AND "linkedProcurementKind" IS NULL
    )
  ),
  ADD CONSTRAINT "ExpenseClaim_general_procurement_identity_check" CHECK (
    ("generalProcurementId" IS NULL AND "generalProcurementRequestKey" IS NULL AND "generalProcurementFingerprint" IS NULL)
    OR (
      "generalProcurementId" IS NOT NULL
      AND "claimType" = 'incidental_expense'
      AND "generalProcurementRequestKey" IS NOT NULL
      AND "generalProcurementFingerprint" IS NOT NULL
    )
  ),
  ADD CONSTRAINT "ExpenseClaim_cost_bearing_company_check" CHECK (
    (
      "costBearingCompanySpecified"
      AND "projectId" IS NOT NULL
      AND "claimType" IN ('reimbursement', 'incidental_expense')
      AND (
        "costBearingCompanyEntityId" IS NULL
        OR ("actualPurchaseBatchId" IS NULL AND "generalProcurementId" IS NULL AND "spotProcurementId" IS NULL AND "linkedProcurementKind" IS NULL)
      )
    )
    OR (NOT "costBearingCompanySpecified" AND "costBearingCompanyEntityId" IS NULL)
  );

-- Partial unique indexes preventing concurrent duplicate active reimbursement links
CREATE UNIQUE INDEX IF NOT EXISTS "ExpenseClaimProcurementLink_active_gp_uniq"
  ON public."ExpenseClaimProcurementLink"("generalProcurementId")
  WHERE "isActive" = true AND "generalProcurementId" IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "ExpenseClaimProcurementLink_active_sp_uniq"
  ON public."ExpenseClaimProcurementLink"("spotProcurementId")
  WHERE "isActive" = true AND "spotProcurementId" IS NOT NULL;

-- ============================================================================
-- 4. Bidirectional Guards, Auto-Release, Spot Mutex & Draft Deletion Functions
-- ============================================================================

-- 4a. ExpenseClaimProcurementLink BEFORE INSERT OR UPDATE OR DELETE guard
CREATE OR REPLACE FUNCTION public."jg_guard_expense_claim_procurement_link"()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  claim_row public."ExpenseClaim"%ROWTYPE;
  gp_row public."GeneralProcurement"%ROWTYPE;
  sp_row public."SpotProcurement"%ROWTYPE;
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
      SELECT 1 FROM public."ExpenseClaim" d
      WHERE d."claimType" = 'incidental_expense'
        AND d."generalProcurementId" = gp_row."id"
        AND d."voidedAt" IS NULL
        AND d."status" NOT IN ('rejected', 'voided', 'withdrawn')
    ) THEN
      RAISE EXCEPTION '该综合采购申请已存在有效对公付款单，不能发起员工垫付报销' USING ERRCODE = '23514';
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
      SELECT 1 FROM public."SpotProcurementPayment" p
      WHERE p."procurementId" = sp_row."id"
        AND p."status" IN ('draft','approval_pending','approved','approved_pending_payment','partially_paid','paid','settled')
        AND NOT (
          p."status" = 'draft'
          AND p."draftOrigin" = 'auto_after_procurement_approval'
          AND p."submittedAt" IS NULL
          AND p."settlementAmountCents" = 0
          AND p."approvalAmountCents" = 0
          AND p."companyPaymentAmountCents" = 0
          AND p."supplierBalanceAmountCents" = 0
          AND p."paymentType" IS NULL
          AND p."merchantNameSnapshot" IS NULL
          AND p."payeeNameSnapshot" IS NULL
          AND p."actualPurchaseBatchId" IS NULL
          AND NOT EXISTS (SELECT 1 FROM public."SpotProcurementPaymentLine" l WHERE l."paymentId" = p."id")
          AND NOT EXISTS (SELECT 1 FROM public."SpotProcurementPaymentChannel" ch WHERE ch."paymentId" = p."id")
          AND NOT EXISTS (SELECT 1 FROM public."SpotProcurementPaymentAttachment" att WHERE att."paymentId" = p."id")
          AND NOT EXISTS (SELECT 1 FROM public."SupplierBalanceReservation" r WHERE r."paymentId" = p."id" AND r."status" <> 'released')
        )
    ) THEN
      RAISE EXCEPTION '该零星材料采购申请已存在有效对公付款申请，不能关联员工垫付报销' USING ERRCODE = '23514';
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

DROP TRIGGER IF EXISTS "ExpenseClaimProcurementLink_before_write_guard_trg" ON public."ExpenseClaimProcurementLink";
CREATE TRIGGER "ExpenseClaimProcurementLink_before_write_guard_trg"
  BEFORE INSERT OR UPDATE OR DELETE ON public."ExpenseClaimProcurementLink"
  FOR EACH ROW EXECUTE FUNCTION public."jg_guard_expense_claim_procurement_link"();

-- 4b. Reverse drift guard on ExpenseClaim
CREATE OR REPLACE FUNCTION public."jg_expense_claim_linked_procurement_guard"()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF (NEW."projectId", NEW."claimType", NEW."linkedProcurementKind", NEW."actualPurchaseBatchId")
    IS DISTINCT FROM (OLD."projectId", OLD."claimType", OLD."linkedProcurementKind", OLD."actualPurchaseBatchId")
  THEN
    IF EXISTS (
      SELECT 1 FROM public."ExpenseClaimProcurementLink" l
      WHERE l."expenseClaimId" = NEW."id" AND l."isActive" = true
    ) THEN
      RAISE EXCEPTION '存在有效关联采购单时不能修改项目、报销类型、采购类型或采购批次'
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public."jg_expense_claim_linked_procurement_guard"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "ExpenseClaim_linked_procurement_guard" ON public."ExpenseClaim";
CREATE TRIGGER "ExpenseClaim_linked_procurement_guard"
  BEFORE UPDATE OF "projectId", "claimType", "linkedProcurementKind", "actualPurchaseBatchId"
  ON public."ExpenseClaim"
  FOR EACH ROW EXECUTE FUNCTION public."jg_expense_claim_linked_procurement_guard"();

-- 4c. Auto-release trigger on ExpenseClaim terminal status / voidedAt
CREATE OR REPLACE FUNCTION public."jg_release_expense_claim_procurement_links"()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  UPDATE public."ExpenseClaimProcurementLink"
  SET "isActive" = false,
      "releasedAt" = COALESCE(NEW."voidedAt", CURRENT_TIMESTAMP),
      "releasedByUserId" = COALESCE(NEW."voidedByUserId", "releasedByUserId"),
      "releaseReason" = CASE
        WHEN NEW."voidedAt" IS NOT NULL AND NEW."status" NOT IN ('rejected', 'voided', 'withdrawn') THEN 'claim_voided'
        ELSE 'claim_' || NEW."status"
      END,
      "updatedAt" = CURRENT_TIMESTAMP
  WHERE "expenseClaimId" = NEW."id"
    AND "isActive" = true;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public."jg_release_expense_claim_procurement_links"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "ExpenseClaim_after_status_release_links_trg" ON public."ExpenseClaim";
CREATE TRIGGER "ExpenseClaim_after_status_release_links_trg"
  AFTER UPDATE OF "status", "voidedAt" ON public."ExpenseClaim"
  FOR EACH ROW WHEN (NEW."voidedAt" IS NOT NULL OR NEW."status" IN ('rejected', 'voided', 'withdrawn'))
  EXECUTE FUNCTION public."jg_release_expense_claim_procurement_links"();

-- 4d. Direct-payment DB mutex trigger on SpotProcurementPayment
CREATE OR REPLACE FUNCTION public."jg_guard_spot_payment_claim_link_mutex"()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW."status" = 'invalidated' OR NEW."status" IN ('voided', 'withdrawn', 'rejected', 'returned') THEN
    RETURN NEW;
  END IF;

  IF NEW."status" = 'draft'
    AND NEW."draftOrigin" = 'auto_after_procurement_approval'
    AND NEW."submittedAt" IS NULL
    AND NEW."settlementAmountCents" = 0
    AND NEW."approvalAmountCents" = 0
    AND NEW."companyPaymentAmountCents" = 0
    AND NEW."supplierBalanceAmountCents" = 0
    AND NEW."paymentType" IS NULL
    AND NEW."merchantNameSnapshot" IS NULL
    AND NEW."payeeNameSnapshot" IS NULL
    AND NEW."actualPurchaseBatchId" IS NULL
    AND NOT EXISTS (SELECT 1 FROM public."SpotProcurementPaymentLine" l WHERE l."paymentId" = NEW."id")
    AND NOT EXISTS (SELECT 1 FROM public."SpotProcurementPaymentChannel" ch WHERE ch."paymentId" = NEW."id")
    AND NOT EXISTS (SELECT 1 FROM public."SpotProcurementPaymentAttachment" att WHERE att."paymentId" = NEW."id")
    AND NOT EXISTS (SELECT 1 FROM public."SupplierBalanceReservation" r WHERE r."paymentId" = NEW."id" AND r."status" <> 'released')
  THEN
    RETURN NEW;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public."ExpenseClaimProcurementLink" l
    WHERE l."spotProcurementId" = NEW."procurementId"
      AND l."isActive" = true
  ) THEN
    RAISE EXCEPTION '该零星材料采购申请已关联员工垫付报销，不能再发起或修改对公付款'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public."jg_guard_spot_payment_claim_link_mutex"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "SpotProcurementPayment_expense_claim_link_mutex_trg" ON public."SpotProcurementPayment";
CREATE TRIGGER "SpotProcurementPayment_expense_claim_link_mutex_trg"
  BEFORE INSERT OR UPDATE ON public."SpotProcurementPayment"
  FOR EACH ROW EXECUTE FUNCTION public."jg_guard_spot_payment_claim_link_mutex"();

-- 4e. Update 3-arg jg_delete_unsubmitted_expense_claim & jg_delete_unsubmitted_general_procurement
CREATE OR REPLACE FUNCTION public.jg_delete_unsubmitted_expense_claim(p_id TEXT, p_actor TEXT, p_updated TIMESTAMP)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  item public."ExpenseClaim"%ROWTYPE;
  deletion_metadata JSONB;
  has_comprehensive_role BOOLEAN := false;
  has_gp_owner_or_comprehensive BOOLEAN := false;
BEGIN
  SELECT * INTO item FROM public."ExpenseClaim" WHERE "id" = p_id FOR UPDATE;
  IF NOT FOUND THEN RETURN FALSE; END IF;
  IF item."handledByUserId" <> p_actor OR NOT EXISTS (SELECT 1 FROM public."User" WHERE "id" = p_actor AND "isActive")
    OR p_updated IS NULL OR item."updatedAt" <> p_updated OR item."status" <> 'draft' OR item."submittedAt" IS NOT NULL
    OR item."approvalInstanceId" IS NOT NULL OR item."approvedAt" IS NOT NULL OR item."voidedAt" IS NOT NULL
    OR item."fundedAmountCents" <> 0 OR item."loanOffsetAmountCents" <> 0
    OR EXISTS (SELECT 1 FROM public."ApprovalInstance" WHERE "businessType" = 'expense_claim' AND "businessId" = p_id)
    OR EXISTS (SELECT 1 FROM public."ExpenseClaimEntrySnapshot" WHERE "expenseClaimId" = p_id)
    OR EXISTS (SELECT 1 FROM public."ExpenseClaimAttachment" WHERE "expenseClaimId" = p_id AND ("stage" <> 'draft' OR "frozenAt" IS NOT NULL))
    OR EXISTS (SELECT 1 FROM public."ExpenseClaimPaymentExecution" WHERE "expenseClaimId" = p_id)
    OR EXISTS (SELECT 1 FROM public."ExpenseLoanOffsetReservation" WHERE "expenseClaimId" = p_id)
    OR EXISTS (SELECT 1 FROM public."EmployeeProjectLoanEntry" WHERE "sourceExpenseClaimId" = p_id)
  THEN
    RETURN FALSE;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public."UserPosition" up
    JOIN public."Position" p ON p."id" = up."positionId"
    WHERE up."userId" = p_actor
      AND p."key" IN ('comprehensive_director', 'comprehensive_staff')
      AND (up."projectId" IS NULL OR (item."projectId" IS NOT NULL AND up."projectId" = item."projectId"))
  ) OR (
    item."projectId" IS NOT NULL AND EXISTS (
      SELECT 1 FROM public."ProjectMember" pm
      WHERE pm."userId" = p_actor
        AND pm."projectId" = item."projectId"
        AND pm."positionKey" IN ('comprehensive_director', 'comprehensive_staff')
    )
  ) INTO has_comprehensive_role;

  IF item."linkedProcurementKind" IS NOT NULL THEN
    IF item."applicantUserId" IS NULL OR (item."applicantUserId" <> p_actor AND NOT has_comprehensive_role) THEN
      RETURN FALSE;
    END IF;
  ELSIF item."actualPurchaseBatchId" IS NOT NULL AND item."claimType" = 'reimbursement' THEN
    IF item."applicantUserId" IS DISTINCT FROM p_actor THEN
      RETURN FALSE;
    END IF;
  ELSIF item."generalProcurementId" IS NOT NULL THEN
    SELECT (
      has_comprehensive_role
      OR EXISTS (
        SELECT 1 FROM public."GeneralProcurement" gp
        WHERE gp."id" = item."generalProcurementId" AND gp."applicantUserId" = p_actor
      )
    ) INTO has_gp_owner_or_comprehensive;
    IF NOT has_gp_owner_or_comprehensive THEN
      RETURN FALSE;
    END IF;
  END IF;

  deletion_metadata := jsonb_build_object(
    'code', item.code,
    'requestKey', item."generalProcurementRequestKey",
    'generalProcurementId', item."generalProcurementId",
    'linkedProcurementKind', item."linkedProcurementKind",
    'projectId', item."projectId",
    'companyEntityId', item."companyEntityId",
    'claimType', item."claimType",
    'previousStatus', item.status,
    'applicantUserId', item."applicantUserId",
    'handledByUserId', item."handledByUserId",
    'requestedAmountCents', item."requestedAmountCents"::text,
    'updatedAt', item."updatedAt",
    'deletedReferences', jsonb_build_object(
      'lineIds', ARRAY(SELECT id FROM public."ExpenseClaimLine" WHERE "expenseClaimId" = p_id ORDER BY id),
      'attachmentIds', ARRAY(SELECT id FROM public."ExpenseClaimAttachment" WHERE "expenseClaimId" = p_id ORDER BY id),
      'procurementLinkIds', ARRAY(SELECT id FROM public."ExpenseClaimProcurementLink" WHERE "expenseClaimId" = p_id ORDER BY id)
    ),
    'files', public.jg_draft_deletion_file_audit(ARRAY(SELECT "fileId" FROM public."ExpenseClaimAttachment" WHERE "expenseClaimId" = p_id))
  );

  PERFORM set_config('app.jg_deleting_unsubmitted_expense_claim', p_id, true);
  DELETE FROM public."ExpenseClaimProcurementLink" WHERE "expenseClaimId" = p_id;
  PERFORM set_config('app.jg_deleting_unsubmitted_expense_claim', '', true);

  DELETE FROM public."ExpenseClaimAttachment" WHERE "expenseClaimId" = p_id;
  DELETE FROM public."ExpenseClaimLine" WHERE "expenseClaimId" = p_id;
  DELETE FROM public."ExpenseClaim" WHERE "id" = p_id;
  INSERT INTO public."AuditLog" ("id", "actorUserId", "action", "businessType", "businessId", "metadata")
  VALUES (gen_random_uuid()::TEXT, p_actor, 'expense_claim.draft.delete', 'expense_claim', p_id, deletion_metadata);
  RETURN TRUE;
EXCEPTION WHEN foreign_key_violation OR check_violation THEN
  PERFORM set_config('app.jg_deleting_unsubmitted_expense_claim', '', true);
  RETURN FALSE;
END
$$;

REVOKE ALL ON FUNCTION public.jg_delete_unsubmitted_expense_claim(TEXT, TEXT, TIMESTAMP) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.jg_delete_unsubmitted_general_procurement(p_id TEXT, p_actor TEXT, p_revision INTEGER)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE item public."GeneralProcurement"%ROWTYPE;
BEGIN
  SELECT * INTO item FROM public."GeneralProcurement" WHERE "id" = p_id FOR UPDATE;
  IF NOT FOUND THEN RETURN FALSE; END IF;
  IF item."applicantUserId" <> p_actor OR NOT EXISTS (SELECT 1 FROM public."User" WHERE "id" = p_actor AND "isActive")
    OR p_revision IS NULL OR item."revision" <> p_revision OR item."status" <> 'draft' OR item."approvalInstanceId" IS NOT NULL
    OR item."submissions" <> '[]'::jsonb OR item."archivedAt" IS NOT NULL OR item."archiveFileId" IS NOT NULL
    OR EXISTS (SELECT 1 FROM public."ApprovalInstance" WHERE "businessType" = 'general_procurement' AND "businessId" = p_id)
    OR EXISTS (SELECT 1 FROM public."ExpenseClaim" WHERE "generalProcurementId" = p_id)
    OR EXISTS (SELECT 1 FROM public."ExpenseClaimProcurementLink" WHERE "generalProcurementId" = p_id)
  THEN RETURN FALSE; END IF;
  DELETE FROM public."GeneralProcurement" WHERE "id" = p_id;
  INSERT INTO public."AuditLog" ("id", "actorUserId", "action", "businessType", "businessId", "metadata")
  VALUES (gen_random_uuid()::TEXT, p_actor, 'general_procurement.draft.delete', 'general_procurement', p_id,
    jsonb_build_object('code',item.code,'requestKey',item."requestKey",'revision',item.revision,'projectId',item."projectId",'companyEntityId',item."companyEntityId",'applicantUserId',item."applicantUserId",'previousStatus',item.status,'category',item.category,'requestedAmountCents',item."requestedAmountCents"::text));
  RETURN TRUE;
EXCEPTION WHEN foreign_key_violation OR check_violation THEN RETURN FALSE;
END
$$;

REVOKE ALL ON FUNCTION public.jg_delete_unsubmitted_general_procurement(TEXT, TEXT, INTEGER) FROM PUBLIC;

-- ============================================================================
-- 5. Least-Privilege Grants (NO PUBLIC, NO WITH GRANT OPTION, NO DELETE for runtime)
-- ============================================================================

REVOKE ALL ON TABLE public."ExpenseClaimProcurementLink" FROM PUBLIC;

DO $acl_cleanup_and_grants$
DECLARE
  acl RECORD;
  runtime_oid oid;
BEGIN
  FOR acl IN
    SELECT DISTINCT grantee, table_name
    FROM information_schema.role_table_grants
    WHERE table_schema = 'public'
      AND table_name = 'ExpenseClaimProcurementLink'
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
    GRANT SELECT, INSERT, UPDATE ON TABLE public."ExpenseClaimProcurementLink" TO jiangkong_runtime;
    GRANT EXECUTE ON FUNCTION public.jg_delete_unsubmitted_expense_claim(TEXT, TEXT, TIMESTAMP) TO jiangkong_runtime;
    GRANT EXECUTE ON FUNCTION public.jg_delete_unsubmitted_general_procurement(TEXT, TEXT, INTEGER) TO jiangkong_runtime;

    IF NOT has_table_privilege(runtime_oid, 'public."ExpenseClaimProcurementLink"', 'SELECT')
      OR NOT has_table_privilege(runtime_oid, 'public."ExpenseClaimProcurementLink"', 'INSERT')
      OR NOT has_table_privilege(runtime_oid, 'public."ExpenseClaimProcurementLink"', 'UPDATE')
      OR has_table_privilege(runtime_oid, 'public."ExpenseClaimProcurementLink"', 'DELETE')
      OR has_table_privilege(runtime_oid, 'public."ExpenseClaimProcurementLink"', 'TRUNCATE')
      OR has_table_privilege(runtime_oid, 'public."ExpenseClaimProcurementLink"', 'REFERENCES')
      OR has_table_privilege(runtime_oid, 'public."ExpenseClaimProcurementLink"', 'TRIGGER')
      OR has_table_privilege(runtime_oid, 'public."ExpenseClaimProcurementLink"', 'SELECT WITH GRANT OPTION')
      OR has_table_privilege(runtime_oid, 'public."ExpenseClaimProcurementLink"', 'INSERT WITH GRANT OPTION')
      OR has_table_privilege(runtime_oid, 'public."ExpenseClaimProcurementLink"', 'UPDATE WITH GRANT OPTION')
    THEN
      RAISE EXCEPTION 'RUNTIME_ROLE_PROCUREMENT_LINK_GRANT_VERIFY_FAILED' USING ERRCODE = '55000';
    END IF;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'jiangkong_backup_reader') THEN
    GRANT SELECT ON TABLE public."ExpenseClaimProcurementLink" TO jiangkong_backup_reader;
  END IF;
END;
$acl_cleanup_and_grants$;

COMMIT;
