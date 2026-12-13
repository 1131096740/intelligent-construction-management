-- Migration #394: S2-A DB hardening, RefreshToken familyId, SECURITY DEFINER search_path & ApprovalInstance invariants
-- Issue: #763
-- Safety guarantees:
--   1. Runs inside a single Prisma transaction (NO CREATE INDEX CONCURRENTLY).
--   2. Fully idempotent / double-apply safe (IF NOT EXISTS / DROP CONSTRAINT IF EXISTS / idempotent ALTER FUNCTION).
--   3. Preserves all frozen / contract-sealed SECURITY DEFINER routines whose proconfig is pinned by existing proofs
--      or already uses a stricter search_path without public:
--        * search_path=pg_catalog (4 frozen / stricter lock & round routines):
--          - public.jg_create_fund_balance_correction_round()
--          - public.jg_validate_fund_balance_correction_round()
--          - public.jg_guard_fund_balance_notice_dispatch_v1()
--          - public.jg_lock_fund_balance_notice_v1(text,text,text,text,text,text,text,text,text)
--        * search_path=pg_catalog, pg_temp (55 stricter routines without public, incl. contract-archive-v2 /
--          signed-settlement / voucher / clearing / expense-public-cash & serializeProjectParticipatingCompanyMutation(text)):
--          intentionally NOT widened to include public.
--        * search_path=pg_catalog, public (7 frozen contract routines pinned to ARRAY['search_path=pg_catalog, public']):
--          - public."appendOperatingFactThroughService"(public."OperatingLedgerFactWritePayload",text,text)
--          - public."appendOperatingImpactThroughService"(public."OperatingLedgerImpactWritePayload",text,text)
--          - public."appendOperatingFactThroughService"(public."OperatingLedgerFactWritePayloadV2",text,text)
--          - public."appendOperatingImpactThroughService"(public."OperatingLedgerImpactWritePayloadV2",text,text)
--          - public.jg_project_owner_settlement_voucher_bound(text)
--          - public.jg_guard_project_owner_settlement_voucher()
--          - public.jg_guard_signed_settlement_replacement_target()
--   4. ApprovalInstance_status_check is added as NOT VALID so historical rows never block deployment while all new
--      INSERT/UPDATE writes enforce the complete status allowlist immediately.

BEGIN;

-- ============================================================================
-- A. RefreshToken.familyId (refresh token rotation family tracking)
-- ============================================================================

ALTER TABLE public."RefreshToken" ADD COLUMN IF NOT EXISTS "familyId" TEXT;
UPDATE public."RefreshToken" SET "familyId" = "id" WHERE "familyId" IS NULL;
ALTER TABLE public."RefreshToken" ALTER COLUMN "familyId" SET DEFAULT pg_catalog.gen_random_uuid()::text;
ALTER TABLE public."RefreshToken" ALTER COLUMN "familyId" SET NOT NULL;

CREATE INDEX IF NOT EXISTS "RefreshToken_familyId_idx"
  ON public."RefreshToken"("familyId");

CREATE INDEX IF NOT EXISTS "RefreshToken_userId_familyId_revokedAt_idx"
  ON public."RefreshToken"("userId", "familyId", "revokedAt");

-- ============================================================================
-- B. SECURITY DEFINER search_path hardening -> pg_catalog, public, pg_temp
-- ============================================================================

-- B.1 Remaining 11 routines missing pg_catalog (currently search_path = public, pg_temp)
ALTER FUNCTION public.jg_delete_unsubmitted_operating_batch(text, text, text, integer)
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.jg_delete_unsubmitted_settlement(text, text, integer)
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.jg_delete_unsubmitted_spot_payment(text, text, timestamp without time zone, text)
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.jg_delete_unsubmitted_spot_procurement(text, text)
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.jg_delete_unsubmitted_takeover(text, text, timestamp without time zone)
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.jg_delete_unsubmitted_tax_revision(text, text, timestamp without time zone)
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.jg_spot_audit_source_insert()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.jg_spot_ledger_delete_guard()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.jg_supplier_balance_live_source()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.jg_delete_unsubmitted_expense_claim(text, text, timestamp without time zone)
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.jg_delete_unsubmitted_general_procurement(text, text, integer)
  SET search_path = pg_catalog, public, pg_temp;

-- B.2 Non-frozen 22 business/guard routines previously pinned without pg_temp (search_path = pg_catalog, public)
ALTER FUNCTION public."assertOperatingLedgerWriteContext"(text)
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.jg_issue_payment_execution_payer_verification_trusted(jsonb)
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.assert_fund_movement_write_context()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.require_fund_movement_write_context()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.assert_fund_execution_server_context(text, text, text)
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public."authorizeOperatingLedgerWrite"(text, text)
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.guard_payment_execution_payer_verification()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.append_company_transfer_event(jsonb, text)
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.issue_contract_bank_holder(text, text, text, text, text)
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.issue_contract_bank_holder(text, text, text, text, text, text)
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.record_verified_bank_observation(jsonb, text)
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.jg_registered_fund_bank_claim_exclusion()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.jg_registered_fund_verified_own_candidates(text)
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.jg_registered_operational_payment_exclusive_debit()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.jg_registered_operational_spot_payment_immutable()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public."jg_sync_duty_outbox_from_action_log_v1"()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public."jg_sync_duty_outbox_from_audit_log_v1"()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public."jg_registered_fund_company_owned_receipt"()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.jg_guard_non_operating_income_evidence()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public."jg_guard_offline_paid_backfill_files"()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.jg_guard_project_cash_return_evidence()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.jg_guard_registered_fund_advance_evidence()
  SET search_path = pg_catalog, public, pg_temp;

-- B.3 45 OperatingProjection watermark routines (20261210170000) without pg_temp
ALTER FUNCTION public."jg_plwm_recompute_next_boundary_utc_v1"(text)
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public."jg_plwm_touch_direct_ins_v1"()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public."jg_plwm_touch_direct_upd_v1"()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public."jg_plwm_touch_direct_del_v1"()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public."jg_plwm_touch_fact_ins_v1"()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public."jg_plwm_touch_fact_upd_v1"()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public."jg_plwm_touch_boundary_del_v1"()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public."jg_plwm_touch_affiliate_ins_v1"()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public."jg_plwm_touch_affiliate_upd_v1"()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public."jg_plwm_touch_op_pay_ins_v1"()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public."jg_plwm_touch_op_pay_upd_v1"()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public."jg_plwm_touch_payment_refund_ins_v1"()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public."jg_plwm_touch_payment_refund_upd_v1"()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public."jg_plwm_touch_payment_refund_del_v1"()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public."jg_plwm_touch_cash_link_ins_v1"()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public."jg_plwm_touch_cash_link_upd_v1"()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public."jg_plwm_touch_cash_link_del_v1"()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public."jg_plwm_touch_clearing_case_ins_v1"()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public."jg_plwm_touch_clearing_case_upd_v1"()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public."jg_plwm_touch_clearing_case_del_v1"()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public."jg_plwm_touch_clearing_ev_ins_v1"()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public."jg_plwm_touch_clearing_ev_upd_v1"()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public."jg_plwm_touch_clearing_ev_del_v1"()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public."jg_plwm_touch_reserve_entry_ins_v1"()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public."jg_plwm_touch_reserve_entry_upd_v1"()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public."jg_plwm_touch_reserve_entry_del_v1"()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public."jg_plwm_touch_reserve_rep_ins_v1"()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public."jg_plwm_touch_reserve_rep_upd_v1"()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public."jg_plwm_touch_reserve_rep_del_v1"()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public."jg_plwm_touch_dispute_entry_ins_v1"()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public."jg_plwm_touch_dispute_entry_upd_v1"()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public."jg_plwm_touch_dispute_entry_del_v1"()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public."jg_plwm_touch_dispute_rep_ins_v1"()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public."jg_plwm_touch_dispute_rep_upd_v1"()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public."jg_plwm_touch_dispute_rep_del_v1"()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public."jg_plwm_touch_takeover_batch_ins_v1"()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public."jg_plwm_touch_takeover_batch_upd_v1"()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public."jg_plwm_touch_takeover_batch_del_v1"()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public."jg_plwm_touch_payment_exec_ins_v1"()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public."jg_plwm_touch_payment_exec_upd_v1"()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public."jg_plwm_touch_payment_exec_del_v1"()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public."jg_plwm_touch_payment_exec_child_ins_v1"()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public."jg_plwm_touch_payment_exec_child_upd_v1"()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public."jg_plwm_touch_payment_exec_child_del_v1"()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public."jg_plwm_touch_global_v1"()
  SET search_path = pg_catalog, public, pg_temp;

-- ============================================================================
-- C. ApprovalInstance status CHECK (NOT VALID) & active partial unique index
-- ============================================================================

ALTER TABLE public."ApprovalInstance"
  DROP CONSTRAINT IF EXISTS "ApprovalInstance_status_check";

ALTER TABLE public."ApprovalInstance"
  ADD CONSTRAINT "ApprovalInstance_status_check"
  CHECK (
    "status" IN (
      'in_progress',
      'approval_pending',
      'approved',
      'rejected',
      'returned',
      'returned_to_applicant',
      'withdrawn',
      'terminated',
      'voided',
      'cancelled',
      'governance_transition_terminated',
      'pending',
      'abandoned',
      'invalidated'
    )
  ) NOT VALID;

DO $approval_uidx_precheck$
DECLARE
  v_duplicates TEXT;
BEGIN
  IF pg_catalog.to_regclass('public."ApprovalInstance_active_business_uidx"') IS NULL THEN
    SELECT pg_catalog.string_agg(
      pg_catalog.format('(%s, %s x%s)', d."businessType", d."businessId", d.cnt),
      ', ' ORDER BY d."businessType", d."businessId"
    )
    INTO v_duplicates
    FROM (
      SELECT "businessType", "businessId", count(*) AS cnt
      FROM public."ApprovalInstance"
      WHERE "status" = 'in_progress'
      GROUP BY "businessType", "businessId"
      HAVING count(*) > 1
      LIMIT 20
    ) d;
    IF v_duplicates IS NOT NULL THEN
      RAISE EXCEPTION 'APPROVAL_INSTANCE_DUPLICATE_IN_PROGRESS: historical duplicate active instances detected: %', v_duplicates
        USING ERRCODE = '23505';
    END IF;
  END IF;
END;
$approval_uidx_precheck$;

CREATE UNIQUE INDEX IF NOT EXISTS "ApprovalInstance_active_business_uidx"
  ON public."ApprovalInstance" ("businessType", "businessId")
  WHERE "status" = 'in_progress';

COMMIT;
