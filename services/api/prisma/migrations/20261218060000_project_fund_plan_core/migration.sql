-- Migration #412: Project Fund Plan Core (`PaymentPlan`, `PaymentPlanItem`,
-- `PaymentRequest.paymentPlanId`) and native fail-closed upgrade of the 3
-- registered-payment / text-agreement allocation authority DB functions.
--
-- Safety guarantees:
--   1. Purely additive DDL + fail-closed function anchor replacement in a single
--      transaction (`BEGIN; ... COMMIT;`), NO `CREATE INDEX CONCURRENTLY`.
--   2. All PostgreSQL identifiers <= 63 ASCII bytes.
--   3. ZERO modifications to sealed `jg_file_business_binding_columns()` or
--      any `FileObject` trigger/table.
--   4. Hard DB CHECK forbidding `contract_advance` on off-book (`affiliate`) lines
--      and requiring positive `requestedAmountCents`.
--   5. Least-privilege grants for `jiangkong_runtime` and `jiangkong_backup_reader`;
--      `REVOKE ALL FROM PUBLIC` preserved on all upgraded & new functions.

BEGIN;
SET LOCAL search_path = pg_catalog, public;

-- ============================================================================
-- 1. `public."PaymentPlan"`
-- ============================================================================

CREATE TABLE IF NOT EXISTS public."PaymentPlan" (
  "id" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "projectId" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "periodType" TEXT NOT NULL,
  "periodStartDate" TEXT NOT NULL,
  "periodEndDate" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'draft',
  "remark" TEXT,
  "ourCompanyTotalCents" BIGINT NOT NULL DEFAULT 0,
  "affiliateTotalCents" BIGINT NOT NULL DEFAULT 0,
  "itemCount" INTEGER NOT NULL DEFAULT 0,
  "currentApprovalInstanceId" TEXT,
  "submissionCount" INTEGER NOT NULL DEFAULT 0,
  "createdByUserId" TEXT NOT NULL,
  "submittedByUserId" TEXT,
  "submittedAt" TIMESTAMP(3),
  "approvedAt" TIMESTAMP(3),
  "voidedAt" TIMESTAMP(3),
  "voidedByUserId" TEXT,
  "voidReason" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PaymentPlan_pkey" PRIMARY KEY ("id")
);

ALTER TABLE public."PaymentPlan"
  DROP CONSTRAINT IF EXISTS "PaymentPlan_projectId_fkey",
  ADD CONSTRAINT "PaymentPlan_projectId_fkey"
    FOREIGN KEY ("projectId") REFERENCES public."Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  DROP CONSTRAINT IF EXISTS "PaymentPlan_periodType_chk",
  ADD CONSTRAINT "PaymentPlan_periodType_chk"
    CHECK ("periodType" IN ('weekly', 'biweekly', 'monthly', 'custom')),
  DROP CONSTRAINT IF EXISTS "PaymentPlan_periodDate_fmt_chk",
  ADD CONSTRAINT "PaymentPlan_periodDate_fmt_chk"
    CHECK (
      "periodStartDate" ~ '^\d{4}-\d{2}-\d{2}$'
      AND "periodEndDate" ~ '^\d{4}-\d{2}-\d{2}$'
      AND "periodStartDate" <= "periodEndDate"
    ),
  DROP CONSTRAINT IF EXISTS "PaymentPlan_status_chk",
  ADD CONSTRAINT "PaymentPlan_status_chk"
    CHECK ("status" IN ('draft', 'in_approval', 'approved', 'rejected', 'withdrawn', 'voided')),
  DROP CONSTRAINT IF EXISTS "PaymentPlan_totals_chk",
  ADD CONSTRAINT "PaymentPlan_totals_chk"
    CHECK (
      "ourCompanyTotalCents" >= 0
      AND "affiliateTotalCents" >= 0
      AND "itemCount" >= 0
      AND "submissionCount" >= 0
    ),
  DROP CONSTRAINT IF EXISTS "PaymentPlan_void_tuple_chk",
  ADD CONSTRAINT "PaymentPlan_void_tuple_chk"
    CHECK (
      ("status" = 'voided' AND "voidedAt" IS NOT NULL AND "voidedByUserId" IS NOT NULL)
      OR ("status" <> 'voided' AND "voidedAt" IS NULL AND "voidedByUserId" IS NULL AND "voidReason" IS NULL)
    );

CREATE UNIQUE INDEX IF NOT EXISTS "PaymentPlan_code_key"
  ON public."PaymentPlan"("code");

CREATE INDEX IF NOT EXISTS "PaymentPlan_projectId_status_updatedAt_idx"
  ON public."PaymentPlan"("projectId", "status", "updatedAt" DESC);

CREATE INDEX IF NOT EXISTS "PaymentPlan_status_updatedAt_idx"
  ON public."PaymentPlan"("status", "updatedAt" DESC);

CREATE INDEX IF NOT EXISTS "PaymentPlan_createdByUserId_status_idx"
  ON public."PaymentPlan"("createdByUserId", "status");

CREATE INDEX IF NOT EXISTS "PaymentPlan_currentApprovalInstanceId_idx"
  ON public."PaymentPlan"("currentApprovalInstanceId");

-- ============================================================================
-- 2. `public."PaymentPlanItem"`
-- ============================================================================

CREATE TABLE IF NOT EXISTS public."PaymentPlanItem" (
  "id" TEXT NOT NULL,
  "paymentPlanId" TEXT NOT NULL,
  "lineNo" INTEGER NOT NULL,
  "paymentSubjectType" TEXT NOT NULL,
  "sourceType" TEXT NOT NULL,
  "contractId" TEXT,
  "contractVersionId" TEXT,
  "affiliateContractLedgerId" TEXT,
  "affiliateContractFactId" TEXT,
  "settlementId" TEXT,
  "signedSettlementId" TEXT,
  "affiliateSettlementFactId" TEXT,
  "contractTypeKeySnapshot" TEXT NOT NULL,
  "contractNameSnapshot" TEXT NOT NULL,
  "payeeNameSnapshot" TEXT NOT NULL,
  "plannedPayerAccountScopeKey" TEXT,
  "plannedPayerAccountNameSnapshot" TEXT,
  "requestedAmountCents" BIGINT NOT NULL,
  "paymentMatter" TEXT,
  "amountCalculationExplanation" TEXT,
  "remark" TEXT,
  "paymentRequestId" TEXT,
  "lastPaymentRequestId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PaymentPlanItem_pkey" PRIMARY KEY ("id")
);

ALTER TABLE public."PaymentPlanItem"
  DROP CONSTRAINT IF EXISTS "PaymentPlanItem_paymentPlanId_fkey",
  ADD CONSTRAINT "PaymentPlanItem_paymentPlanId_fkey"
    FOREIGN KEY ("paymentPlanId") REFERENCES public."PaymentPlan"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  DROP CONSTRAINT IF EXISTS "PaymentPlanItem_paymentRequestId_fkey",
  ADD CONSTRAINT "PaymentPlanItem_paymentRequestId_fkey"
    FOREIGN KEY ("paymentRequestId") REFERENCES public."PaymentRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  DROP CONSTRAINT IF EXISTS "PaymentPlanItem_lineNo_chk",
  ADD CONSTRAINT "PaymentPlanItem_lineNo_chk"
    CHECK ("lineNo" >= 1),
  DROP CONSTRAINT IF EXISTS "PaymentPlanItem_amount_pos_chk",
  ADD CONSTRAINT "PaymentPlanItem_amount_pos_chk"
    CHECK ("requestedAmountCents" > 0),
  DROP CONSTRAINT IF EXISTS "PaymentPlanItem_subject_source_chk",
  ADD CONSTRAINT "PaymentPlanItem_subject_source_chk"
    CHECK (
      (
        "paymentSubjectType" = 'our_company'
        AND "sourceType" IN ('signed_settlement', 'settlement', 'contract_advance', 'contract_due')
        AND "contractId" IS NOT NULL
        AND "affiliateContractLedgerId" IS NULL
        AND "affiliateContractFactId" IS NULL
        AND "affiliateSettlementFactId" IS NULL
        AND "plannedPayerAccountScopeKey" IS NOT NULL
        AND length(btrim("plannedPayerAccountScopeKey")) > 0
        AND ("plannedPayerAccountScopeKey" = 'public_cash' OR "plannedPayerAccountScopeKey" LIKE 'company:%')
      )
      OR (
        "paymentSubjectType" = 'affiliate'
        AND "sourceType" IN ('signed_settlement', 'affiliate_settlement_fact', 'affiliate_direct_payment')
        AND "sourceType" <> 'contract_advance'
        AND "affiliateContractLedgerId" IS NOT NULL
        AND "contractId" IS NULL
        AND "contractVersionId" IS NULL
        AND "settlementId" IS NULL
        AND "plannedPayerAccountScopeKey" IS NULL
        AND "plannedPayerAccountNameSnapshot" IS NULL
      )
    ),
  DROP CONSTRAINT IF EXISTS "PaymentPlanItem_snapshots_chk",
  ADD CONSTRAINT "PaymentPlanItem_snapshots_chk"
    CHECK (
      length(btrim("contractTypeKeySnapshot")) > 0
      AND length(btrim("contractNameSnapshot")) > 0
      AND length(btrim("payeeNameSnapshot")) > 0
    );

CREATE UNIQUE INDEX IF NOT EXISTS "PaymentPlanItem_paymentRequestId_key"
  ON public."PaymentPlanItem"("paymentRequestId");

CREATE UNIQUE INDEX IF NOT EXISTS "PaymentPlanItem_paymentPlanId_lineNo_key"
  ON public."PaymentPlanItem"("paymentPlanId", "lineNo");

CREATE INDEX IF NOT EXISTS "PaymentPlanItem_plan_subject_lineNo_idx"
  ON public."PaymentPlanItem"("paymentPlanId", "paymentSubjectType", "lineNo");

CREATE INDEX IF NOT EXISTS "PaymentPlanItem_plannedPayerAccountScopeKey_idx"
  ON public."PaymentPlanItem"("plannedPayerAccountScopeKey");

CREATE INDEX IF NOT EXISTS "PaymentPlanItem_contractId_idx"
  ON public."PaymentPlanItem"("contractId");

CREATE INDEX IF NOT EXISTS "PaymentPlanItem_affiliateContractLedgerId_idx"
  ON public."PaymentPlanItem"("affiliateContractLedgerId");

-- ============================================================================
-- 3. `public."PaymentRequest"` additive foreign key & index
-- ============================================================================

ALTER TABLE public."PaymentRequest"
  ADD COLUMN IF NOT EXISTS "paymentPlanId" TEXT;

ALTER TABLE public."PaymentRequest"
  DROP CONSTRAINT IF EXISTS "PaymentRequest_paymentPlanId_fkey",
  ADD CONSTRAINT "PaymentRequest_paymentPlanId_fkey"
    FOREIGN KEY ("paymentPlanId") REFERENCES public."PaymentPlan"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX IF NOT EXISTS "PaymentRequest_paymentPlanId_status_idx"
  ON public."PaymentRequest"("paymentPlanId", "status");

-- ============================================================================
-- 4. Draft-only physical delete guards on `PaymentPlan` & `PaymentPlanItem`
-- ============================================================================

CREATE OR REPLACE FUNCTION public.jg_guard_payment_plan_delete_v1() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF OLD."status" <> 'draft' OR OLD."submissionCount" <> 0 THEN
    RAISE EXCEPTION '已提交或非草稿状态的项目资金计划表不允许物理删除，请作废保留审计轨迹'
      USING ERRCODE = '23514';
  END IF;
  RETURN OLD;
END;
$$;
REVOKE ALL ON FUNCTION public.jg_guard_payment_plan_delete_v1() FROM PUBLIC;

DROP TRIGGER IF EXISTS "PaymentPlan_delete_guard" ON public."PaymentPlan";
CREATE TRIGGER "PaymentPlan_delete_guard"
  BEFORE DELETE ON public."PaymentPlan"
  FOR EACH ROW EXECUTE FUNCTION public.jg_guard_payment_plan_delete_v1();

CREATE OR REPLACE FUNCTION public.jg_guard_payment_plan_item_delete_v1() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF OLD."paymentRequestId" IS NOT NULL THEN
    RAISE EXCEPTION '已绑定正式付款申请的资金计划明细不允许删除'
      USING ERRCODE = '23514';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM public."PaymentPlan" plan
    WHERE plan."id" = OLD."paymentPlanId"
      AND plan."status" NOT IN ('draft', 'rejected', 'withdrawn')
  ) THEN
    RAISE EXCEPTION '非可编辑状态的项目资金计划表明细不允许删除'
      USING ERRCODE = '23514';
  END IF;
  RETURN OLD;
END;
$$;
REVOKE ALL ON FUNCTION public.jg_guard_payment_plan_item_delete_v1() FROM PUBLIC;

DROP TRIGGER IF EXISTS "PaymentPlanItem_delete_guard" ON public."PaymentPlanItem";
CREATE TRIGGER "PaymentPlanItem_delete_guard"
  BEFORE DELETE ON public."PaymentPlanItem"
  FOR EACH ROW EXECUTE FUNCTION public.jg_guard_payment_plan_item_delete_v1();

-- ============================================================================
-- 5. Fail-closed upgrade of the 3 registered-payment / direct-allocation DB functions
--    (Migration #400 `pg_get_functiondef` + exact single-anchor replacement pattern)
-- ============================================================================

DO $payment_plan_fn_upgrade$
DECLARE
  fn_oid regprocedure;
  fn_def text;
  anchor text;
  replacement text;
BEGIN
  -- 1) public."jg_assert_registered_payment_write_authority"(text, jsonb, boolean)
  fn_oid := pg_catalog.to_regprocedure('public."jg_assert_registered_payment_write_authority"(text,jsonb,boolean)');
  IF fn_oid IS NOT NULL THEN
    SELECT pg_catalog.pg_get_functiondef(fn_oid) INTO STRICT fn_def;
    IF pg_catalog.strpos(fn_def, 'project_fund_plan') = 0 THEN
      anchor := $anchor_wa$ SELECT pg_catalog.max("createdAt") INTO newest_time FROM public."ApprovalInstance" WHERE "businessType" = 'payment_request' AND "businessId" = request."id" AND "flowType" = 'payment.approve';
 SELECT pg_catalog.count(*) INTO newest_count FROM public."ApprovalInstance" WHERE "businessType" = 'payment_request' AND "businessId" = request."id" AND "flowType" = 'payment.approve' AND "createdAt" = newest_time;
 IF newest_count <> 1 THEN RAISE EXCEPTION 'registered payment latest approval round is missing or ambiguous'; END IF;
 SELECT * INTO STRICT round FROM public."ApprovalInstance" WHERE "businessType" = 'payment_request' AND "businessId" = request."id" AND "flowType" = 'payment.approve' AND "createdAt" = newest_time FOR SHARE;$anchor_wa$;

      replacement := $repl_wa$ IF request."paymentPlanId" IS NULL THEN
   SELECT pg_catalog.max("createdAt") INTO newest_time FROM public."ApprovalInstance" WHERE "businessType" = 'payment_request' AND "businessId" = request."id" AND "flowType" = 'payment.approve';
   SELECT pg_catalog.count(*) INTO newest_count FROM public."ApprovalInstance" WHERE "businessType" = 'payment_request' AND "businessId" = request."id" AND "flowType" = 'payment.approve' AND "createdAt" = newest_time;
   IF newest_count <> 1 THEN RAISE EXCEPTION 'registered payment latest approval round is missing or ambiguous'; END IF;
   SELECT * INTO STRICT round FROM public."ApprovalInstance" WHERE "businessType" = 'payment_request' AND "businessId" = request."id" AND "flowType" = 'payment.approve' AND "createdAt" = newest_time FOR SHARE;
 ELSE
   IF NOT EXISTS (
     SELECT 1
     FROM public."PaymentPlan" plan
     JOIN public."PaymentPlanItem" item ON item."paymentPlanId" = plan."id"
     WHERE plan."id" = request."paymentPlanId"
       AND plan."projectId" = request."projectId"
       AND plan."status" = 'approved'
       AND item."paymentRequestId" = request."id"
   ) THEN
     RAISE EXCEPTION 'registered payment parent fund plan binding or status is invalid';
   END IF;
   PERFORM 1 FROM public."PaymentPlan" WHERE "id" = request."paymentPlanId" FOR SHARE;
   PERFORM 1 FROM public."PaymentPlanItem" WHERE "paymentRequestId" = request."id" FOR SHARE;
   SELECT pg_catalog.max("createdAt") INTO newest_time FROM public."ApprovalInstance" WHERE "businessType" = 'project_fund_plan' AND "businessId" = request."paymentPlanId" AND "flowType" = 'payment_plan.approve';
   SELECT pg_catalog.count(*) INTO newest_count FROM public."ApprovalInstance" WHERE "businessType" = 'project_fund_plan' AND "businessId" = request."paymentPlanId" AND "flowType" = 'payment_plan.approve' AND "createdAt" = newest_time;
   IF newest_count <> 1 THEN RAISE EXCEPTION 'registered payment latest approval round is missing or ambiguous'; END IF;
   SELECT * INTO STRICT round FROM public."ApprovalInstance" WHERE "businessType" = 'project_fund_plan' AND "businessId" = request."paymentPlanId" AND "flowType" = 'payment_plan.approve' AND "createdAt" = newest_time FOR SHARE;
 END IF;$repl_wa$;

      IF (pg_catalog.length(fn_def) - pg_catalog.length(pg_catalog.replace(fn_def, anchor, ''))) <> pg_catalog.length(anchor) THEN
        RAISE EXCEPTION 'migration #412 anchor drifted in jg_assert_registered_payment_write_authority()' USING ERRCODE = '23514';
      END IF;
      EXECUTE pg_catalog.replace(fn_def, anchor, replacement);
    END IF;
    EXECUTE 'REVOKE ALL ON FUNCTION public."jg_assert_registered_payment_write_authority"(text,jsonb,boolean) FROM PUBLIC';
  END IF;

  -- 2) public."jg_registered_payment_source_matches"(text, text, bigint, text, text)
  fn_oid := pg_catalog.to_regprocedure('public."jg_registered_payment_source_matches"(text,text,bigint,text,text)');
  IF fn_oid IS NOT NULL THEN
    SELECT pg_catalog.pg_get_functiondef(fn_oid) INTO STRICT fn_def;
    IF pg_catalog.strpos(fn_def, 'project_fund_plan') = 0 THEN
      anchor := $anchor_sm$       AND event."payload"->'writeAuthority'->'approvalRound'->>'businessType' = 'payment_request'
       AND event."payload"->'writeAuthority'->'approvalRound'->>'businessId' = e."paymentRequestId"
       AND event."payload"->'writeAuthority'->'approvalRound'->>'flowType' = 'payment.approve'
       AND event."payload"->'writeAuthority'->'approvalRound'->>'status' = 'approved'
       AND approved_round."businessType" = 'payment_request' AND approved_round."businessId" = e."paymentRequestId" AND approved_round."flowType" = 'payment.approve'$anchor_sm$;

      replacement := $repl_sm$       AND event."payload"->'writeAuthority'->'approvalRound'->>'status' = 'approved'
       AND (
         (
           request."paymentPlanId" IS NULL
           AND event."payload"->'writeAuthority'->'approvalRound'->>'businessType' = 'payment_request'
           AND event."payload"->'writeAuthority'->'approvalRound'->>'businessId' = e."paymentRequestId"
           AND event."payload"->'writeAuthority'->'approvalRound'->>'flowType' = 'payment.approve'
           AND approved_round."businessType" = 'payment_request'
           AND approved_round."businessId" = e."paymentRequestId"
           AND approved_round."flowType" = 'payment.approve'
         )
         OR (
           request."paymentPlanId" IS NOT NULL
           AND EXISTS (
             SELECT 1
             FROM public."PaymentPlan" plan
             JOIN public."PaymentPlanItem" item ON item."paymentPlanId" = plan."id"
             WHERE plan."id" = request."paymentPlanId"
               AND plan."projectId" = request."projectId"
               AND plan."status" = 'approved'
               AND item."paymentRequestId" = request."id"
           )
           AND event."payload"->'writeAuthority'->'approvalRound'->>'businessType' = 'project_fund_plan'
           AND event."payload"->'writeAuthority'->'approvalRound'->>'businessId' = request."paymentPlanId"
           AND event."payload"->'writeAuthority'->'approvalRound'->>'flowType' = 'payment_plan.approve'
           AND approved_round."businessType" = 'project_fund_plan'
           AND approved_round."businessId" = request."paymentPlanId"
           AND approved_round."flowType" = 'payment_plan.approve'
           AND approved_round."status" = 'approved'
           AND (
             SELECT pg_catalog.count(*) = 1
               AND pg_catalog.bool_and(latest_round."id" = approved_round."id" AND latest_round."status" = 'approved')
             FROM public."ApprovalInstance" latest_round
             WHERE latest_round."businessType" = 'project_fund_plan'
               AND latest_round."businessId" = request."paymentPlanId"
               AND latest_round."flowType" = 'payment_plan.approve'
               AND latest_round."createdAt" = (
                 SELECT pg_catalog.max(r2."createdAt")
                 FROM public."ApprovalInstance" r2
                 WHERE r2."businessType" = 'project_fund_plan'
                   AND r2."businessId" = request."paymentPlanId"
                   AND r2."flowType" = 'payment_plan.approve'
               )
           )
         )
       )$repl_sm$;

      IF (pg_catalog.length(fn_def) - pg_catalog.length(pg_catalog.replace(fn_def, anchor, ''))) <> pg_catalog.length(anchor) THEN
        RAISE EXCEPTION 'migration #412 anchor drifted in jg_registered_payment_source_matches()' USING ERRCODE = '23514';
      END IF;
      EXECUTE pg_catalog.replace(fn_def, anchor, replacement);
    END IF;
    EXECUTE 'REVOKE ALL ON FUNCTION public."jg_registered_payment_source_matches"(text,text,bigint,text,text) FROM PUBLIC';
  END IF;

  -- 3) public.jg_guard_approved_request_payment_allocation_v1()
  fn_oid := pg_catalog.to_regprocedure('public.jg_guard_approved_request_payment_allocation_v1()');
  IF fn_oid IS NULL THEN
    RAISE EXCEPTION 'migration #412 predecessor missing: jg_guard_approved_request_payment_allocation_v1()' USING ERRCODE = '23514';
  END IF;
  SELECT pg_catalog.pg_get_functiondef(fn_oid) INTO STRICT fn_def;
  IF pg_catalog.strpos(fn_def, 'project_fund_plan') = 0 THEN
    anchor := $anchor_alloc$        AND (SELECT count(*) = 1 AND bool_and(approval."status" = 'approved')
          FROM public."ApprovalInstance" approval
          WHERE approval."businessType" = 'payment_request' AND approval."businessId" = request."id"
            AND approval."flowType" = 'payment.approve'
            AND approval."createdAt" = (SELECT max(latest."createdAt") FROM public."ApprovalInstance" latest
              WHERE latest."businessType" = approval."businessType" AND latest."businessId" = approval."businessId"
                AND latest."flowType" = approval."flowType"))$anchor_alloc$;

    replacement := $repl_alloc$        AND (
          (
            request."paymentPlanId" IS NULL
            AND (SELECT count(*) = 1 AND bool_and(approval."status" = 'approved')
              FROM public."ApprovalInstance" approval
              WHERE approval."businessType" = 'payment_request' AND approval."businessId" = request."id"
                AND approval."flowType" = 'payment.approve'
                AND approval."createdAt" = (SELECT max(latest."createdAt") FROM public."ApprovalInstance" latest
                  WHERE latest."businessType" = approval."businessType" AND latest."businessId" = approval."businessId"
                    AND latest."flowType" = approval."flowType"))
          )
          OR (
            request."paymentPlanId" IS NOT NULL
            AND EXISTS (
              SELECT 1
              FROM public."PaymentPlan" plan
              JOIN public."PaymentPlanItem" item ON item."paymentPlanId" = plan."id"
              WHERE plan."id" = request."paymentPlanId"
                AND plan."projectId" = request."projectId"
                AND plan."status" = 'approved'
                AND item."paymentRequestId" = request."id"
            )
            AND (SELECT count(*) = 1 AND bool_and(approval."status" = 'approved')
              FROM public."ApprovalInstance" approval
              WHERE approval."businessType" = 'project_fund_plan' AND approval."businessId" = request."paymentPlanId"
                AND approval."flowType" = 'payment_plan.approve'
                AND approval."createdAt" = (SELECT max(latest."createdAt") FROM public."ApprovalInstance" latest
                  WHERE latest."businessType" = approval."businessType" AND latest."businessId" = approval."businessId"
                    AND latest."flowType" = approval."flowType"))
          )
        )$repl_alloc$;

    IF (pg_catalog.length(fn_def) - pg_catalog.length(pg_catalog.replace(fn_def, anchor, ''))) <> pg_catalog.length(anchor) THEN
      RAISE EXCEPTION 'migration #412 anchor drifted in jg_guard_approved_request_payment_allocation_v1()' USING ERRCODE = '23514';
    END IF;
    EXECUTE pg_catalog.replace(fn_def, anchor, replacement);
  END IF;
  EXECUTE 'REVOKE ALL ON FUNCTION public.jg_guard_approved_request_payment_allocation_v1() FROM PUBLIC';

  -- 4) public."jg_registered_payment_funding_insert"()
  --    (BEFORE INSERT trigger on RegisteredPaymentFunding also validates latest approval round)
  fn_oid := pg_catalog.to_regprocedure('public."jg_registered_payment_funding_insert"()');
  IF fn_oid IS NOT NULL THEN
    SELECT pg_catalog.pg_get_functiondef(fn_oid) INTO STRICT fn_def;
    IF pg_catalog.strpos(fn_def, 'project_fund_plan') = 0 THEN
      anchor := $anchor_fi_decl$DECLARE r public."FundAccountBalanceRegistration"; request_id TEXT; round_status TEXT; project_id TEXT; effective_date DATE;$anchor_fi_decl$;
      replacement := $repl_fi_decl$DECLARE r public."FundAccountBalanceRegistration"; request_id TEXT; plan_id TEXT; round_status TEXT; project_id TEXT; effective_date DATE;$repl_fi_decl$;
      IF (pg_catalog.length(fn_def) - pg_catalog.length(pg_catalog.replace(fn_def, anchor, ''))) <> pg_catalog.length(anchor) THEN
        RAISE EXCEPTION 'migration #412 anchor drifted in jg_registered_payment_funding_insert() [decl]' USING ERRCODE = '23514';
      END IF;
      fn_def := pg_catalog.replace(fn_def, anchor, replacement);

      anchor := $anchor_fi_body$ SELECT "projectId" INTO STRICT project_id FROM public."PaymentRequest" WHERE "id"=request_id;
 SELECT scope."effectiveDate" INTO STRICT effective_date FROM public."jg_registered_operating_scope_lock"(project_id) scope;
 IF NEW."operatingLedgerEffectiveDateAtRegistration" IS DISTINCT FROM effective_date THEN RAISE EXCEPTION 'registered operating scope must freeze the real native project date'; END IF;
 SELECT "status" INTO round_status FROM public."ApprovalInstance" WHERE "businessType" = 'payment_request' AND "businessId" = request_id AND "flowType" = 'payment.approve' ORDER BY "createdAt" DESC LIMIT 1 FOR SHARE;$anchor_fi_body$;

      replacement := $repl_fi_body$ SELECT "projectId", "paymentPlanId" INTO STRICT project_id, plan_id FROM public."PaymentRequest" WHERE "id"=request_id;
 SELECT scope."effectiveDate" INTO STRICT effective_date FROM public."jg_registered_operating_scope_lock"(project_id) scope;
 IF NEW."operatingLedgerEffectiveDateAtRegistration" IS DISTINCT FROM effective_date THEN RAISE EXCEPTION 'registered operating scope must freeze the real native project date'; END IF;
 IF plan_id IS NULL THEN
   SELECT "status" INTO round_status FROM public."ApprovalInstance" WHERE "businessType" = 'payment_request' AND "businessId" = request_id AND "flowType" = 'payment.approve' ORDER BY "createdAt" DESC LIMIT 1 FOR SHARE;
 ELSE
   IF NOT EXISTS (
     SELECT 1
     FROM public."PaymentPlan" plan
     JOIN public."PaymentPlanItem" item ON item."paymentPlanId" = plan."id"
     WHERE plan."id" = plan_id
       AND plan."projectId" = project_id
       AND plan."status" = 'approved'
       AND item."paymentRequestId" = request_id
   ) THEN
     RAISE EXCEPTION 'registered payment parent fund plan binding or status is invalid';
   END IF;
   SELECT "status" INTO round_status FROM public."ApprovalInstance" WHERE "businessType" = 'project_fund_plan' AND "businessId" = plan_id AND "flowType" = 'payment_plan.approve' ORDER BY "createdAt" DESC LIMIT 1 FOR SHARE;
 END IF;$repl_fi_body$;

      IF (pg_catalog.length(fn_def) - pg_catalog.length(pg_catalog.replace(fn_def, anchor, ''))) <> pg_catalog.length(anchor) THEN
        RAISE EXCEPTION 'migration #412 anchor drifted in jg_registered_payment_funding_insert() [body]' USING ERRCODE = '23514';
      END IF;
      EXECUTE pg_catalog.replace(fn_def, anchor, replacement);
    END IF;
    EXECUTE 'REVOKE ALL ON FUNCTION public."jg_registered_payment_funding_insert"() FROM PUBLIC';
  END IF;
END;
$payment_plan_fn_upgrade$;

-- ============================================================================
-- 6. Least-Privilege Role Grants
-- ============================================================================

REVOKE ALL ON TABLE public."PaymentPlan" FROM PUBLIC;
REVOKE ALL ON TABLE public."PaymentPlanItem" FROM PUBLIC;

DO $payment_plan_grants$
DECLARE
  owner_oid oid := current_user::regrole::oid;
  runtime_oid oid;
  backup_oid oid;
BEGIN
  SELECT oid INTO runtime_oid FROM pg_catalog.pg_roles WHERE rolname = 'jiangkong_runtime';
  SELECT oid INTO backup_oid FROM pg_catalog.pg_roles WHERE rolname = 'jiangkong_backup_reader';

  IF runtime_oid IS NOT NULL THEN
    IF runtime_oid = owner_oid OR EXISTS (
      SELECT 1 FROM pg_catalog.pg_roles
      WHERE oid = runtime_oid
        AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
    ) THEN
      RAISE EXCEPTION 'RUNTIME_ROLE_NOT_RESTRICTED: jiangkong_runtime must be a distinct non-superuser role'
        USING ERRCODE = '55000';
    END IF;

    REVOKE ALL ON TABLE public."PaymentPlan" FROM jiangkong_runtime;
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public."PaymentPlan" TO jiangkong_runtime;

    REVOKE ALL ON TABLE public."PaymentPlanItem" FROM jiangkong_runtime;
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public."PaymentPlanItem" TO jiangkong_runtime;

    IF pg_catalog.has_table_privilege(runtime_oid, 'public."PaymentPlan"', 'TRUNCATE')
      OR pg_catalog.has_table_privilege(runtime_oid, 'public."PaymentPlan"', 'REFERENCES')
      OR pg_catalog.has_table_privilege(runtime_oid, 'public."PaymentPlan"', 'TRIGGER')
      OR pg_catalog.has_table_privilege(runtime_oid, 'public."PaymentPlanItem"', 'TRUNCATE')
      OR pg_catalog.has_table_privilege(runtime_oid, 'public."PaymentPlanItem"', 'REFERENCES')
      OR pg_catalog.has_table_privilege(runtime_oid, 'public."PaymentPlanItem"', 'TRIGGER') THEN
      RAISE EXCEPTION 'LEAST_PRIVILEGE_VIOLATION: invalid jiangkong_runtime grants on #412 PaymentPlan tables'
        USING ERRCODE = '55000';
    END IF;

    -- Keep non-SECURITY-DEFINER registered-payment helper functions callable by
    -- SECURITY INVOKER triggers running under jiangkong_runtime after REVOKE FROM PUBLIC.
    IF pg_catalog.to_regprocedure('public."jg_assert_registered_payment_write_authority"(text,jsonb,boolean)') IS NOT NULL THEN
      EXECUTE 'GRANT EXECUTE ON FUNCTION public."jg_assert_registered_payment_write_authority"(text,jsonb,boolean) TO jiangkong_runtime';
    END IF;
    IF pg_catalog.to_regprocedure('public."jg_registered_payment_source_matches"(text,text,bigint,text,text)') IS NOT NULL THEN
      EXECUTE 'GRANT EXECUTE ON FUNCTION public."jg_registered_payment_source_matches"(text,text,bigint,text,text) TO jiangkong_runtime';
    END IF;
  END IF;

  IF backup_oid IS NOT NULL THEN
    REVOKE ALL ON TABLE public."PaymentPlan" FROM jiangkong_backup_reader;
    GRANT SELECT ON TABLE public."PaymentPlan" TO jiangkong_backup_reader;

    REVOKE ALL ON TABLE public."PaymentPlanItem" FROM jiangkong_backup_reader;
    GRANT SELECT ON TABLE public."PaymentPlanItem" TO jiangkong_backup_reader;
  END IF;
END;
$payment_plan_grants$;

COMMIT;
