-- Migration #408: Phase 2 Legacy Debt Offset, Company Pool Receipt, and Multi-Project Cash Return Pool
-- Strictly additive & backward-compatible on top of Migration #407.
--
-- Scope:
--   1. Extend FundAccountBalanceRegistration_transfer_kind_check with
--      'company_pool_receipt' and 'company_pool_receipt_reversal' (preserving all #407 kinds).
--   2. Create ContractLegacyDebtOffset table (Channel 1: 5-state workflow, finance_director confirmation,
--      operating-projection confirmed_cost deduction without mutating contract paper totals or fund balances),
--      plus 5-state immutability trigger, operating projection watermark triggers, and exclusive file guard.
--   3. Create CompanyPoolReceipt table (Channel 2: 5-state workflow, three-state date guard,
--      company_pool FundAccountSourceBatch with projectStatus='pending' & projectId IS NULL,
--      never creates external debt or project operating profit), plus predecessor, balance conservation,
--      cross-correction & occupancy reversal, immutability, and exclusive file guards.
--   4. Upgrade ProjectCashReturnRegistration (Channel 3: nullable projectId + attributionScope
--      'project' | 'company_pool' with strict CHECK & upgraded cash_return_receipt source batch guard).
--   5. Least-privilege grants for jiangkong_runtime (SELECT, INSERT, UPDATE; NO DELETE)
--      and jiangkong_backup_reader (SELECT only), plus PUBLIC-execute leak self-check.
--   NOTE: Never modifies SHA-256-sealed jg_file_business_binding_columns() or FileObject triggers.

BEGIN;

-- =============================================================================
-- 1. Extend FundAccountBalanceRegistration_transfer_kind_check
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
      'outbound_loan_repayment_reversal',
      'owner_direct_receipt',
      'owner_direct_correction',
      'owner_direct_reversal',
      'temporary_contract_advance_payment',
      'temporary_contract_advance_refund',
      'company_pool_receipt',
      'company_pool_receipt_reversal'
    ) AND "transferId" IS NULL AND "approvalInstanceId" IS NULL AND "version" > 1 AND "previousRegistrationId" IS NOT NULL AND "status" = 'confirmed' AND "balanceYuan" IS NOT NULL)
  );

-- =============================================================================
-- 2. Channel 1: ContractLegacyDebtOffset
-- =============================================================================
CREATE TABLE public."ContractLegacyDebtOffset" (
  "id"                        TEXT PRIMARY KEY,
  "code"                      TEXT NOT NULL UNIQUE,
  "status"                    TEXT NOT NULL,
  "revision"                  INTEGER NOT NULL DEFAULT 1 CHECK ("revision" > 0),
  "projectId"                 TEXT NOT NULL REFERENCES public."Project"("id") ON DELETE RESTRICT,
  "sourceKind"                TEXT NOT NULL,
  "contractId"                TEXT REFERENCES public."Contract"("id") ON DELETE RESTRICT,
  "affiliateContractFactId"   TEXT REFERENCES public."ProjectAffiliateContractFact"("id") ON DELETE RESTRICT,
  "linkedCompanyEntityId"     TEXT REFERENCES public."CompanyEntity"("id") ON DELETE RESTRICT,
  "linkedCompanyNameSnapshot" TEXT,
  "contractCodeSnapshot"      TEXT,
  "contractNameSnapshot"      TEXT,
  "supplierName"              TEXT NOT NULL CHECK (length(btrim("supplierName")) > 0),
  "legacyProjectName"         TEXT NOT NULL CHECK (length(btrim("legacyProjectName")) > 0),
  "amountCents"               BIGINT NOT NULL CHECK ("amountCents" > 0),
  "occurredOn"                TEXT NOT NULL CHECK ("occurredOn" ~ '^\d{4}-\d{2}-\d{2}$'),
  "evidenceReference"         TEXT NOT NULL CHECK (length(btrim("evidenceReference")) > 0),
  "evidenceFileId"            TEXT UNIQUE REFERENCES public."FileObject"("id") ON DELETE RESTRICT,
  "note"                      TEXT,
  "createdByUserId"           TEXT NOT NULL REFERENCES public."User"("id") ON DELETE RESTRICT,
  "confirmedAt"               TIMESTAMP(3),
  "confirmedByUserId"         TEXT REFERENCES public."User"("id") ON DELETE RESTRICT,
  "reviewNote"                TEXT,
  "returnedAt"                TIMESTAMP(3),
  "returnedByUserId"          TEXT REFERENCES public."User"("id") ON DELETE RESTRICT,
  "returnReason"              TEXT,
  "cancelledAt"               TIMESTAMP(3),
  "cancelledByUserId"         TEXT REFERENCES public."User"("id") ON DELETE RESTRICT,
  "cancelReason"              TEXT,
  "reversedAt"                TIMESTAMP(3),
  "reversedByUserId"          TEXT REFERENCES public."User"("id") ON DELETE RESTRICT,
  "reversalReason"            TEXT,
  "reversalIdempotencyKey"    TEXT UNIQUE,
  "idempotencyKey"            TEXT NOT NULL UNIQUE,
  "payloadFingerprint"        TEXT NOT NULL CHECK ("payloadFingerprint" ~ '^[a-f0-9]{64}$'),
  "createdAt"                 TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"                 TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "ContractLegacyDebtOffset_status_check" CHECK (
    "status" IN ('pending_review', 'returned', 'confirmed', 'reversed', 'cancelled')
  ),
  CONSTRAINT "ContractLegacyDebtOffset_sourceKind_check" CHECK (
    "sourceKind" IN ('inside_contract', 'outside_contract')
  ),
  CONSTRAINT "ContractLegacyDebtOffset_contract_link_check" CHECK (
    (
      "sourceKind" = 'inside_contract'
      AND "contractId" IS NOT NULL
      AND "affiliateContractFactId" IS NULL
    ) OR (
      "sourceKind" = 'outside_contract'
      AND (
        ("affiliateContractFactId" IS NOT NULL AND "contractId" IS NULL)
        OR ("contractId" IS NOT NULL AND "affiliateContractFactId" IS NULL)
      )
      AND "linkedCompanyEntityId" IS NULL
      AND "linkedCompanyNameSnapshot" IS NULL
    )
  ),
  CONSTRAINT "ContractLegacyDebtOffset_company_snapshot_check" CHECK (
    ("linkedCompanyEntityId" IS NULL AND "linkedCompanyNameSnapshot" IS NULL)
    OR (
      "linkedCompanyEntityId" IS NOT NULL
      AND "linkedCompanyNameSnapshot" IS NOT NULL
      AND length(btrim("linkedCompanyNameSnapshot")) > 0
    )
  ),
  CONSTRAINT "ContractLegacyDebtOffset_state_tuple_check" CHECK (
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
  )
);

CREATE INDEX "ContractLegacyDebtOffset_project_status_occurred_idx"
  ON public."ContractLegacyDebtOffset"("projectId", "status", "occurredOn");
CREATE INDEX "ContractLegacyDebtOffset_contract_status_idx"
  ON public."ContractLegacyDebtOffset"("contractId", "status")
  WHERE "contractId" IS NOT NULL;
CREATE INDEX "ContractLegacyDebtOffset_affiliate_status_idx"
  ON public."ContractLegacyDebtOffset"("affiliateContractFactId", "status")
  WHERE "affiliateContractFactId" IS NOT NULL;
CREATE INDEX "ContractLegacyDebtOffset_supplier_status_idx"
  ON public."ContractLegacyDebtOffset"("supplierName", "status");
CREATE INDEX "ContractLegacyDebtOffset_legacy_project_status_idx"
  ON public."ContractLegacyDebtOffset"("legacyProjectName", "status");
CREATE INDEX "ContractLegacyDebtOffset_status_updatedAt_idx"
  ON public."ContractLegacyDebtOffset"("status", "updatedAt");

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
    ELSE
      RAISE EXCEPTION 'pending_review contract legacy debt offset can only be confirmed or returned' USING ERRCODE = '23514';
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

DROP TRIGGER IF EXISTS "ContractLegacyDebtOffset_immutable" ON public."ContractLegacyDebtOffset";
CREATE TRIGGER "ContractLegacyDebtOffset_immutable"
  BEFORE UPDATE OR DELETE ON public."ContractLegacyDebtOffset"
  FOR EACH ROW EXECUTE FUNCTION public."jg_contract_legacy_debt_offset_immutable"();

-- Attach operating projection watermark triggers to ContractLegacyDebtOffset
DROP TRIGGER IF EXISTS "jg_plwm_contract_legacy_debt_offset_ins" ON public."ContractLegacyDebtOffset";
CREATE TRIGGER "jg_plwm_contract_legacy_debt_offset_ins"
  AFTER INSERT ON public."ContractLegacyDebtOffset"
  REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT
  EXECUTE FUNCTION public."jg_plwm_touch_direct_ins_v1"();

DROP TRIGGER IF EXISTS "jg_plwm_contract_legacy_debt_offset_upd" ON public."ContractLegacyDebtOffset";
CREATE TRIGGER "jg_plwm_contract_legacy_debt_offset_upd"
  AFTER UPDATE ON public."ContractLegacyDebtOffset"
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
  FOR EACH STATEMENT
  EXECUTE FUNCTION public."jg_plwm_touch_direct_upd_v1"();

DROP TRIGGER IF EXISTS "jg_plwm_contract_legacy_debt_offset_del" ON public."ContractLegacyDebtOffset";
CREATE TRIGGER "jg_plwm_contract_legacy_debt_offset_del"
  AFTER DELETE ON public."ContractLegacyDebtOffset"
  REFERENCING OLD TABLE AS old_rows
  FOR EACH STATEMENT
  EXECUTE FUNCTION public."jg_plwm_touch_direct_del_v1"();

-- =============================================================================
-- 3. Channel 2: CompanyPoolReceipt
-- =============================================================================
CREATE TABLE public."CompanyPoolReceipt" (
  "id"                     TEXT PRIMARY KEY,
  "code"                   TEXT NOT NULL UNIQUE,
  "status"                 TEXT NOT NULL,
  "revision"               INTEGER NOT NULL DEFAULT 1 CHECK ("revision" > 0),
  "openingTreatment"       TEXT NOT NULL,
  "anchorAsOfDate"         TEXT NOT NULL CHECK ("anchorAsOfDate" ~ '^\d{4}-\d{2}-\d{2}$'),
  "accountId"              TEXT NOT NULL REFERENCES public."RegisteredFundAccount"("id") ON DELETE RESTRICT,
  "scopeKey"               TEXT NOT NULL,
  "accountKind"            TEXT NOT NULL,
  "accountNameSnapshot"    TEXT NOT NULL CHECK (length(btrim("accountNameSnapshot")) > 0),
  "companyEntityId"        TEXT REFERENCES public."CompanyEntity"("id") ON DELETE RESTRICT,
  "receiptCategory"        TEXT NOT NULL,
  "sourceLabel"            TEXT NOT NULL CHECK (length(btrim("sourceLabel")) > 0),
  "payerName"              TEXT NOT NULL CHECK (length(btrim("payerName")) > 0),
  "amountCents"            BIGINT NOT NULL CHECK ("amountCents" > 0),
  "receivedOn"             TEXT NOT NULL CHECK ("receivedOn" ~ '^\d{4}-\d{2}-\d{2}$'),
  "evidenceReference"      TEXT NOT NULL CHECK (length(btrim("evidenceReference")) > 0),
  "evidenceFileId"         TEXT UNIQUE REFERENCES public."FileObject"("id") ON DELETE RESTRICT,
  "note"                   TEXT,
  "custodianUserId"        TEXT REFERENCES public."User"("id") ON DELETE RESTRICT,
  "registrationId"         TEXT UNIQUE REFERENCES public."FundAccountBalanceRegistration"("id") ON DELETE RESTRICT,
  "sourceBatchId"          TEXT UNIQUE REFERENCES public."FundAccountSourceBatch"("id") ON DELETE RESTRICT,
  "createdByUserId"        TEXT NOT NULL REFERENCES public."User"("id") ON DELETE RESTRICT,
  "confirmedAt"            TIMESTAMP(3),
  "confirmedByUserId"      TEXT REFERENCES public."User"("id") ON DELETE RESTRICT,
  "reviewNote"             TEXT,
  "returnedAt"             TIMESTAMP(3),
  "returnedByUserId"       TEXT REFERENCES public."User"("id") ON DELETE RESTRICT,
  "returnReason"           TEXT,
  "cancelledAt"            TIMESTAMP(3),
  "cancelledByUserId"      TEXT REFERENCES public."User"("id") ON DELETE RESTRICT,
  "cancelReason"           TEXT,
  "reversedAt"             TIMESTAMP(3),
  "reversedByUserId"       TEXT REFERENCES public."User"("id") ON DELETE RESTRICT,
  "reversalReason"         TEXT,
  "reversalRegistrationId" TEXT UNIQUE REFERENCES public."FundAccountBalanceRegistration"("id") ON DELETE RESTRICT,
  "reversalIdempotencyKey" TEXT UNIQUE,
  "idempotencyKey"         TEXT NOT NULL UNIQUE,
  "payloadFingerprint"     TEXT NOT NULL CHECK ("payloadFingerprint" ~ '^[a-f0-9]{64}$'),
  "createdAt"              TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"              TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "CompanyPoolReceipt_status_check" CHECK (
    "status" IN ('pending_review', 'returned', 'confirmed', 'reversed', 'cancelled')
  ),
  CONSTRAINT "CompanyPoolReceipt_openingTreatment_check" CHECK (
    "openingTreatment" IN ('post_opening_add', 'included_in_opening')
  ),
  CONSTRAINT "CompanyPoolReceipt_receiptCategory_check" CHECK (
    "receiptCategory" IN ('legacy_project_collection', 'company_pool_injection', 'other_pool_receipt')
  ),
  CONSTRAINT "CompanyPoolReceipt_account_scope_check" CHECK (
    ("accountKind" = 'public_cash' AND "scopeKey" = 'public_cash' AND "companyEntityId" IS NULL)
    OR ("accountKind" = 'company' AND "companyEntityId" IS NOT NULL AND "scopeKey" = 'company:' || "companyEntityId")
  ),
  CONSTRAINT "CompanyPoolReceipt_date_opening_check" CHECK (
    ("openingTreatment" = 'post_opening_add' AND "receivedOn" >= "anchorAsOfDate")
    OR ("openingTreatment" = 'included_in_opening' AND "receivedOn" <= "anchorAsOfDate")
  ),
  CONSTRAINT "CompanyPoolReceipt_state_tuple_check" CHECK (
    (
      "status" = 'pending_review'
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
  )
);

CREATE INDEX "CompanyPoolReceipt_account_status_createdAt_idx"
  ON public."CompanyPoolReceipt"("accountId", "status", "createdAt");
CREATE INDEX "CompanyPoolReceipt_category_status_receivedOn_idx"
  ON public."CompanyPoolReceipt"("receiptCategory", "status", "receivedOn");
CREATE INDEX "CompanyPoolReceipt_status_updatedAt_idx"
  ON public."CompanyPoolReceipt"("status", "updatedAt");

-- Predecessor guard for company_pool_receipt & company_pool_receipt_reversal
CREATE OR REPLACE FUNCTION public."jg_company_pool_receipt_predecessor"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  account public."RegisteredFundAccount";
  known public."FundAccountBalanceRegistration";
  actor_is_custodian BOOLEAN := false;
  actor_is_finance_director BOOLEAN := false;
BEGIN
  IF NEW."kind" NOT IN ('company_pool_receipt', 'company_pool_receipt_reversal') THEN
    RETURN NEW;
  END IF;

  SELECT * INTO account
  FROM public."RegisteredFundAccount" a
  WHERE a."id" = NEW."accountId"
    AND a.xmin::text = (txid_current() % 4294967296)::text;

  IF account."id" IS NULL OR NEW."confirmedByUserId" IS DISTINCT FROM NEW."createdByUserId" THEN
    RAISE EXCEPTION 'company pool receipt registration requires locked fund account' USING ERRCODE = '42501';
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

    IF NEW."kind" = 'company_pool_receipt' AND NOT actor_is_custodian THEN
      RAISE EXCEPTION 'public_cash company pool receipt requires active comprehensive_director custodian' USING ERRCODE = '42501';
    END IF;
    IF NEW."kind" = 'company_pool_receipt_reversal' AND NOT (actor_is_custodian OR actor_is_finance_director) THEN
      RAISE EXCEPTION 'public_cash company pool receipt reversal requires active custodian or finance_director' USING ERRCODE = '42501';
    END IF;
  ELSE
    IF NOT actor_is_finance_director THEN
      RAISE EXCEPTION 'company account pool receipt or reversal requires active finance_director confirmation' USING ERRCODE = '42501';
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
    RAISE EXCEPTION 'company pool receipt requires a current known balance with no pending reconciliation' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public."jg_company_pool_receipt_predecessor"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "FundAccountBalanceRegistration_company_pool_receipt_predecessor" ON public."FundAccountBalanceRegistration";
CREATE TRIGGER "FundAccountBalanceRegistration_company_pool_receipt_predecessor"
  BEFORE INSERT ON public."FundAccountBalanceRegistration"
  FOR EACH ROW EXECUTE FUNCTION public."jg_company_pool_receipt_predecessor"();

-- Deferred conservation guard for company_pool_receipt (projectStatus = 'pending', projectId IS NULL)
CREATE OR REPLACE FUNCTION public."jg_company_pool_receipt_check"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  registration_id TEXT;
  registered public."FundAccountBalanceRegistration";
  prior public."FundAccountBalanceRegistration";
  receipt public."CompanyPoolReceipt";
  expected_yuan NUMERIC(24,4);
BEGIN
  IF TG_TABLE_NAME = 'FundAccountBalanceRegistration' THEN
    IF NEW."kind" <> 'company_pool_receipt' THEN
      RETURN NULL;
    END IF;
    registration_id := NEW."id";
  ELSE
    IF NEW."registrationId" IS NULL THEN
      RETURN NULL;
    END IF;
    registration_id := NEW."registrationId";
  END IF;

  SELECT * INTO STRICT registered FROM public."FundAccountBalanceRegistration" WHERE "id" = registration_id;
  IF registered."kind" <> 'company_pool_receipt' THEN
    IF TG_TABLE_NAME = 'CompanyPoolReceipt' THEN
      RAISE EXCEPTION 'company pool receipt requires its own company_pool_receipt registration' USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
  END IF;

  SELECT * INTO STRICT prior FROM public."FundAccountBalanceRegistration" WHERE "id" = registered."previousRegistrationId";
  SELECT * INTO receipt FROM public."CompanyPoolReceipt" WHERE "registrationId" = registration_id;
  IF receipt."id" IS NULL THEN
    RAISE EXCEPTION 'company_pool_receipt registration requires matching CompanyPoolReceipt' USING ERRCODE = '23514';
  END IF;

  expected_yuan := (receipt."amountCents"::numeric / 100)::numeric(24,4);
  IF receipt."openingTreatment" <> 'post_opening_add'
    OR receipt."status" NOT IN ('confirmed', 'reversed')
    OR receipt."accountId" <> registered."accountId"
    OR receipt."confirmedByUserId" IS DISTINCT FROM registered."confirmedByUserId"
    OR receipt."evidenceReference" <> registered."evidenceReference"
    OR receipt."payloadFingerprint" <> registered."payloadFingerprint"
    OR registered."asOfDate" IS DISTINCT FROM prior."asOfDate"
    OR receipt."anchorAsOfDate" IS DISTINCT FROM prior."asOfDate"
    OR receipt."receivedOn" < prior."asOfDate"
    OR registered."balanceYuan" <> prior."balanceYuan" + expected_yuan
    OR NOT EXISTS (
      SELECT 1 FROM public."RegisteredFundAccount" account
      WHERE account."id" = receipt."accountId"
        AND account."scopeKey" = receipt."scopeKey"
        AND account."kind" = receipt."accountKind"
        AND account."companyEntityId" IS NOT DISTINCT FROM receipt."companyEntityId"
        AND (
          (account."kind" = 'public_cash' AND receipt."custodianUserId" = receipt."confirmedByUserId")
          OR (account."kind" = 'company' AND receipt."custodianUserId" IS NULL)
        )
    )
    OR NOT EXISTS (
      SELECT 1 FROM public."FundAccountSourceBatch" root
      WHERE root."id" = receipt."sourceBatchId"
        AND root."registrationId" = registered."id"
        AND root."previousSourceBatchId" IS NULL
        AND root."receivedTransferLineId" IS NULL
        AND root."amountYuan" = expected_yuan
        AND root."sourceStatus" = 'known'
        AND root."sourceName" IS NOT NULL AND length(btrim(root."sourceName")) > 0
        AND root."projectStatus" = 'pending'
        AND root."projectId" IS NULL
    ) THEN
    RAISE EXCEPTION 'company pool receipt and source batch facts do not match' USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    (SELECT previous_batch."id", previous_batch."lineNo", previous_batch."amountYuan", previous_batch."sourceStatus", previous_batch."sourceName", previous_batch."projectStatus", previous_batch."projectId"
     FROM public."FundAccountSourceBatch" previous_batch WHERE previous_batch."registrationId" = registered."previousRegistrationId"
     EXCEPT ALL
     SELECT next."previousSourceBatchId", next."lineNo", next."amountYuan", next."sourceStatus", next."sourceName", next."projectStatus", next."projectId"
     FROM public."FundAccountSourceBatch" next WHERE next."registrationId" = registered."id" AND next."id" <> receipt."sourceBatchId")
    UNION ALL
    (SELECT next."previousSourceBatchId", next."lineNo", next."amountYuan", next."sourceStatus", next."sourceName", next."projectStatus", next."projectId"
     FROM public."FundAccountSourceBatch" next WHERE next."registrationId" = registered."id" AND next."id" <> receipt."sourceBatchId"
     EXCEPT ALL
     SELECT previous_batch."id", previous_batch."lineNo", previous_batch."amountYuan", previous_batch."sourceStatus", previous_batch."sourceName", previous_batch."projectStatus", previous_batch."projectId"
     FROM public."FundAccountSourceBatch" previous_batch WHERE previous_batch."registrationId" = registered."previousRegistrationId")
  ) THEN
    RAISE EXCEPTION 'company pool receipt must carry all previous source rows unchanged' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public."jg_company_pool_receipt_check"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "FundAccountBalanceRegistration_company_pool_receipt" ON public."FundAccountBalanceRegistration";
CREATE CONSTRAINT TRIGGER "FundAccountBalanceRegistration_company_pool_receipt"
  AFTER INSERT ON public."FundAccountBalanceRegistration"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_company_pool_receipt_check"();

DROP TRIGGER IF EXISTS "CompanyPoolReceipt_receipt_check" ON public."CompanyPoolReceipt";
CREATE CONSTRAINT TRIGGER "CompanyPoolReceipt_receipt_check"
  AFTER INSERT OR UPDATE OF "registrationId", "status" ON public."CompanyPoolReceipt"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_company_pool_receipt_check"();

-- Deferred conservation guard for company_pool_receipt_reversal (cross-correction + batch occupancy)
CREATE OR REPLACE FUNCTION public."jg_company_pool_receipt_reversal_check"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  registration_id TEXT;
  registered public."FundAccountBalanceRegistration";
  prior public."FundAccountBalanceRegistration";
  origin_reg public."FundAccountBalanceRegistration";
  receipt public."CompanyPoolReceipt";
  expected_yuan NUMERIC(24,4);
  descendant_id TEXT;
  descendant_count INTEGER;
  descendant_amount NUMERIC(24,4);
  held_transfer_yuan NUMERIC(24,4);
  legacy_alloc_yuan NUMERIC(24,4);
BEGIN
  IF TG_TABLE_NAME = 'FundAccountBalanceRegistration' THEN
    IF NEW."kind" <> 'company_pool_receipt_reversal' THEN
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
  IF registered."kind" <> 'company_pool_receipt_reversal' THEN
    IF TG_TABLE_NAME = 'CompanyPoolReceipt' THEN
      RAISE EXCEPTION 'company pool receipt reversal requires a company_pool_receipt_reversal registration' USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
  END IF;

  SELECT * INTO STRICT prior FROM public."FundAccountBalanceRegistration" WHERE "id" = registered."previousRegistrationId";
  SELECT * INTO receipt FROM public."CompanyPoolReceipt" WHERE "reversalRegistrationId" = registration_id;
  IF receipt."id" IS NULL THEN
    RAISE EXCEPTION 'company_pool_receipt_reversal registration requires matching reversed CompanyPoolReceipt' USING ERRCODE = '23514';
  END IF;

  expected_yuan := (receipt."amountCents"::numeric / 100)::numeric(24,4);
  IF receipt."status" <> 'reversed'
    OR receipt."openingTreatment" <> 'post_opening_add'
    OR receipt."registrationId" IS NULL
    OR receipt."sourceBatchId" IS NULL
    OR receipt."accountId" <> registered."accountId"
    OR receipt."reversedByUserId" <> registered."createdByUserId"
    OR registered."asOfDate" IS DISTINCT FROM prior."asOfDate"
    OR registered."balanceYuan" < 0
    OR registered."balanceYuan" <> prior."balanceYuan" - expected_yuan THEN
    RAISE EXCEPTION 'company pool receipt reversal does not match balance conservation' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO STRICT origin_reg FROM public."FundAccountBalanceRegistration" WHERE "id" = receipt."registrationId";
  IF EXISTS (
    SELECT 1
    FROM public."FundAccountBalanceRegistration" corr
    WHERE corr."accountId" = receipt."accountId"
      AND corr."status" = 'confirmed'
      AND corr."kind" = 'correction'
      AND corr."version" > origin_reg."version"
  ) THEN
    RAISE EXCEPTION 'post_opening_add company pool receipt cannot be reversed after a confirmed balance correction' USING ERRCODE = '23514';
  END IF;

  WITH RECURSIVE descendants("batchId", visited) AS (
    SELECT receipt."sourceBatchId", ARRAY[receipt."sourceBatchId"]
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

  IF descendant_count <> 1 OR descendant_id IS NULL OR descendant_amount < expected_yuan THEN
    RAISE EXCEPTION 'company pool receipt batch has insufficient remaining balance for reversal' USING ERRCODE = '23514';
  END IF;

  WITH RECURSIVE lineage("batchId", visited) AS (
    SELECT receipt."sourceBatchId", ARRAY[receipt."sourceBatchId"]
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
  WHERE transfer."sourceAccountId" = receipt."accountId"
    AND transfer."status" IN ('pending_receipt', 'rejected_held');

  WITH RECURSIVE lineage("batchId", visited) AS (
    SELECT receipt."sourceBatchId", ARRAY[receipt."sourceBatchId"]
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
  WHERE alloc."accountId" = receipt."accountId"
    AND NOT (alloc."executionId" = ANY(coalesce(prior."coveredExecutionIds", ARRAY[]::TEXT[])));

  IF descendant_amount - held_transfer_yuan - legacy_alloc_yuan < expected_yuan THEN
    RAISE EXCEPTION 'company pool receipt batch is partially consumed by payments or held transfers' USING ERRCODE = '23514';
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
            WHEN parent."id" = descendant_id THEN parent."amountYuan" - expected_yuan
            ELSE parent."amountYuan"
          END
          AND child."amountYuan" >= 0
      ) children ON true
      WHERE parent."registrationId" = prior."id" AND children.matches <> 1
    ) THEN
    RAISE EXCEPTION 'company pool receipt reversal must debit only its own source batch and preserve all other rows' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public."jg_company_pool_receipt_reversal_check"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "FundAccountBalanceRegistration_company_pool_receipt_reversal" ON public."FundAccountBalanceRegistration";
CREATE CONSTRAINT TRIGGER "FundAccountBalanceRegistration_company_pool_receipt_reversal"
  AFTER INSERT ON public."FundAccountBalanceRegistration"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_company_pool_receipt_reversal_check"();

DROP TRIGGER IF EXISTS "CompanyPoolReceipt_reversal_check" ON public."CompanyPoolReceipt";
CREATE CONSTRAINT TRIGGER "CompanyPoolReceipt_reversal_check"
  AFTER UPDATE OF "reversalRegistrationId", "status" ON public."CompanyPoolReceipt"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_company_pool_receipt_reversal_check"();

-- 5-state immutability guard on CompanyPoolReceipt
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
    ELSE
      RAISE EXCEPTION 'pending_review company pool receipt can only be confirmed or returned' USING ERRCODE = '23514';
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

DROP TRIGGER IF EXISTS "CompanyPoolReceipt_immutable" ON public."CompanyPoolReceipt";
CREATE TRIGGER "CompanyPoolReceipt_immutable"
  BEFORE UPDATE OR DELETE ON public."CompanyPoolReceipt"
  FOR EACH ROW EXECUTE FUNCTION public."jg_company_pool_receipt_immutable"();

-- =============================================================================
-- 4. Channel 3: Upgrade ProjectCashReturnRegistration for Multi-Project Company Pool
-- =============================================================================
ALTER TABLE public."ProjectCashReturnRegistration"
  ALTER COLUMN "projectId" DROP NOT NULL,
  ADD COLUMN "attributionScope" TEXT NOT NULL DEFAULT 'project',
  ADD CONSTRAINT "ProjectCashReturnRegistration_attribution_scope_check" CHECK (
    ("attributionScope" = 'project' AND "projectId" IS NOT NULL)
    OR (
      "attributionScope" = 'company_pool'
      AND "projectId" IS NULL
      AND "sourceKind" = 'other'
      AND "reduceOriginalCost" = false
    )
  );

-- Upgrade deferred conservation guard for cash_return_receipt to support both:
--   attributionScope = 'project'      -> FundAccountSourceBatch(projectStatus='project', projectId=receipt.projectId)
--   attributionScope = 'company_pool' -> FundAccountSourceBatch(projectStatus='pending', projectId IS NULL)
CREATE OR REPLACE FUNCTION public."jg_project_cash_return_receipt_check"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  registration_id TEXT;
  registered public."FundAccountBalanceRegistration";
  prior public."FundAccountBalanceRegistration";
  receipt public."ProjectCashReturnRegistration";
  expected_yuan NUMERIC(24,4);
BEGIN
  IF TG_TABLE_NAME = 'FundAccountBalanceRegistration' THEN
    IF NEW."kind" <> 'cash_return_receipt' THEN
      RETURN NULL;
    END IF;
    registration_id := NEW."id";
  ELSE
    IF NEW."registrationId" IS NULL THEN
      RETURN NULL;
    END IF;
    registration_id := NEW."registrationId";
  END IF;

  SELECT * INTO STRICT registered FROM public."FundAccountBalanceRegistration" WHERE "id" = registration_id;
  IF registered."kind" <> 'cash_return_receipt' THEN
    IF TG_TABLE_NAME = 'ProjectCashReturnRegistration' THEN
      RAISE EXCEPTION 'project cash return requires its own cash_return_receipt registration' USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
  END IF;

  SELECT * INTO STRICT prior FROM public."FundAccountBalanceRegistration" WHERE "id" = registered."previousRegistrationId";
  SELECT * INTO receipt FROM public."ProjectCashReturnRegistration" WHERE "registrationId" = registration_id;
  IF receipt."id" IS NULL THEN
    RAISE EXCEPTION 'cash_return_receipt registration requires matching ProjectCashReturnRegistration' USING ERRCODE = '23514';
  END IF;

  expected_yuan := (receipt."netCashReceivedCents"::numeric / 100)::numeric(24,4);
  IF receipt."openingTreatment" <> 'post_opening_add'
    OR receipt."status" NOT IN ('confirmed', 'reversed')
    OR receipt."accountId" <> registered."accountId"
    OR receipt."createdByUserId" <> registered."createdByUserId"
    OR receipt."custodianUserId" IS DISTINCT FROM receipt."createdByUserId"
    OR receipt."evidenceReference" <> registered."evidenceReference"
    OR receipt."payloadFingerprint" <> registered."payloadFingerprint"
    OR registered."asOfDate" IS DISTINCT FROM prior."asOfDate"
    OR receipt."anchorAsOfDate" IS DISTINCT FROM prior."asOfDate"
    OR receipt."receivedOn" < prior."asOfDate"
    OR registered."balanceYuan" <> prior."balanceYuan" + expected_yuan
    OR NOT EXISTS (
      SELECT 1 FROM public."FundAccountSourceBatch" root
      WHERE root."id" = receipt."sourceBatchId"
        AND root."registrationId" = registered."id"
        AND root."previousSourceBatchId" IS NULL
        AND root."receivedTransferLineId" IS NULL
        AND root."amountYuan" = expected_yuan
        AND root."sourceStatus" = 'known'
        AND root."sourceName" IS NOT NULL AND length(btrim(root."sourceName")) > 0
        AND (
          (receipt."attributionScope" = 'project' AND root."projectStatus" = 'project' AND root."projectId" = receipt."projectId")
          OR (receipt."attributionScope" = 'company_pool' AND root."projectStatus" = 'pending' AND root."projectId" IS NULL)
        )
    ) THEN
    RAISE EXCEPTION 'project cash return receipt and public_cash source facts do not match' USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    (SELECT previous_batch."id", previous_batch."lineNo", previous_batch."amountYuan", previous_batch."sourceStatus", previous_batch."sourceName", previous_batch."projectStatus", previous_batch."projectId"
     FROM public."FundAccountSourceBatch" previous_batch WHERE previous_batch."registrationId" = registered."previousRegistrationId"
     EXCEPT ALL
     SELECT next."previousSourceBatchId", next."lineNo", next."amountYuan", next."sourceStatus", next."sourceName", next."projectStatus", next."projectId"
     FROM public."FundAccountSourceBatch" next WHERE next."registrationId" = registered."id" AND next."id" <> receipt."sourceBatchId")
    UNION ALL
    (SELECT next."previousSourceBatchId", next."lineNo", next."amountYuan", next."sourceStatus", next."sourceName", next."projectStatus", next."projectId"
     FROM public."FundAccountSourceBatch" next WHERE next."registrationId" = registered."id" AND next."id" <> receipt."sourceBatchId"
     EXCEPT ALL
     SELECT previous_batch."id", previous_batch."lineNo", previous_batch."amountYuan", previous_batch."sourceStatus", previous_batch."sourceName", previous_batch."projectStatus", previous_batch."projectId"
     FROM public."FundAccountSourceBatch" previous_batch WHERE previous_batch."registrationId" = registered."previousRegistrationId")
  ) THEN
    RAISE EXCEPTION 'project cash return receipt must carry all previous source rows unchanged' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public."jg_project_cash_return_receipt_check"() FROM PUBLIC;

-- =============================================================================
-- 5. Independent cross-table private file guards (jg_efb_*)
--    Never alters SHA-256-sealed jg_file_business_binding_columns() or FileObject triggers.
-- =============================================================================
CREATE OR REPLACE FUNCTION public."jg_guard_contract_legacy_debt_offset_evidence"()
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
    RAISE EXCEPTION '老项目旧欠抵扣核销仅允许绑定在库有效佐证文件' USING ERRCODE = '23514';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public."FileObject" r WHERE r."supersedesFileObjectId" = fid
  ) THEN
    RAISE EXCEPTION '该文件已接入文件替换链，不能绑定至老项目旧欠抵扣核销'
      USING ERRCODE = '23505', CONSTRAINT = 'exclusive_file_business_binding_guard';
  END IF;
  IF public.jg_has_exclusive_file_business_binding(fid)
    OR EXISTS (SELECT 1 FROM public."ContractLegacyDebtOffset" x WHERE x."evidenceFileId" = fid AND x."id" <> NEW."id")
    OR EXISTS (SELECT 1 FROM public."CompanyPoolReceipt" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."OutboundLoanWriteOff" x WHERE x."evidenceFileId" = fid)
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

REVOKE ALL ON FUNCTION public."jg_guard_contract_legacy_debt_offset_evidence"() FROM PUBLIC;

DROP TRIGGER IF EXISTS jg_efb_contract_legacy_debt_offset_evidence ON public."ContractLegacyDebtOffset";
CREATE TRIGGER jg_efb_contract_legacy_debt_offset_evidence
  BEFORE INSERT OR UPDATE OF "evidenceFileId" ON public."ContractLegacyDebtOffset"
  FOR EACH ROW EXECUTE FUNCTION public."jg_guard_contract_legacy_debt_offset_evidence"();

CREATE OR REPLACE FUNCTION public."jg_guard_company_pool_receipt_evidence"()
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
    RAISE EXCEPTION '统筹资金入账登记仅允许绑定在库有效凭证文件' USING ERRCODE = '23514';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public."FileObject" r WHERE r."supersedesFileObjectId" = fid
  ) THEN
    RAISE EXCEPTION '该文件已接入文件替换链，不能绑定至统筹资金入账登记'
      USING ERRCODE = '23505', CONSTRAINT = 'exclusive_file_business_binding_guard';
  END IF;
  IF public.jg_has_exclusive_file_business_binding(fid)
    OR EXISTS (SELECT 1 FROM public."CompanyPoolReceipt" x WHERE x."evidenceFileId" = fid AND x."id" <> NEW."id")
    OR EXISTS (SELECT 1 FROM public."ContractLegacyDebtOffset" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."OutboundLoanWriteOff" x WHERE x."evidenceFileId" = fid)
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

REVOKE ALL ON FUNCTION public."jg_guard_company_pool_receipt_evidence"() FROM PUBLIC;

DROP TRIGGER IF EXISTS jg_efb_company_pool_receipt_evidence ON public."CompanyPoolReceipt";
CREATE TRIGGER jg_efb_company_pool_receipt_evidence
  BEFORE INSERT OR UPDATE OF "evidenceFileId" ON public."CompanyPoolReceipt"
  FOR EACH ROW EXECUTE FUNCTION public."jg_guard_company_pool_receipt_evidence"();

-- Also update jg_guard_project_cash_return_evidence so it cross-checks the 2 new tables too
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
  IF EXISTS (
    SELECT 1 FROM public."FileObject" r WHERE r."supersedesFileObjectId" = fid
  ) THEN
    RAISE EXCEPTION '该文件已接入文件替换链，不能绑定至项目现金回流登记'
      USING ERRCODE = '23505', CONSTRAINT = 'exclusive_file_business_binding_guard';
  END IF;
  IF public.jg_has_exclusive_file_business_binding(fid)
    OR EXISTS (SELECT 1 FROM public."ProjectCashReturnRegistration" x WHERE x."evidenceFileId" = fid AND x."id" <> NEW."id")
    OR EXISTS (SELECT 1 FROM public."ContractLegacyDebtOffset" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."CompanyPoolReceipt" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."OutboundLoanWriteOff" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."PaymentExecutionOutboundLoanOffset" x WHERE x."crossPartyEvidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."LoanBilateralOffsetRecord" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."OutboundLoan" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."OutboundLoanDisbursement" x WHERE x."voucherFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."OutboundLoanRepayment" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."BankFeeRegistration" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."PrincipalRepaymentBackfillRecord" x WHERE x."evidenceFileId" = fid)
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

REVOKE ALL ON FUNCTION public.jg_guard_project_cash_return_evidence() FROM PUBLIC;

-- =============================================================================
-- 6. Least-privilege grants & PUBLIC-leak verification
-- =============================================================================
REVOKE ALL ON TABLE public."ContractLegacyDebtOffset" FROM PUBLIC;
REVOKE ALL ON TABLE public."CompanyPoolReceipt" FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'jiangkong_runtime') THEN
    GRANT SELECT, INSERT, UPDATE ON TABLE public."ContractLegacyDebtOffset" TO jiangkong_runtime;
    GRANT SELECT, INSERT, UPDATE ON TABLE public."CompanyPoolReceipt" TO jiangkong_runtime;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'jiangkong_backup_reader') THEN
    GRANT SELECT ON TABLE public."ContractLegacyDebtOffset" TO jiangkong_backup_reader;
    GRANT SELECT ON TABLE public."CompanyPoolReceipt" TO jiangkong_backup_reader;
  END IF;
END
$$;

DO $privilege_verify$
DECLARE
  fn_sig TEXT;
  fn_oid OID;
BEGIN
  FOREACH fn_sig IN ARRAY ARRAY[
    'public."jg_contract_legacy_debt_offset_immutable"()',
    'public."jg_company_pool_receipt_predecessor"()',
    'public."jg_company_pool_receipt_check"()',
    'public."jg_company_pool_receipt_reversal_check"()',
    'public."jg_company_pool_receipt_immutable"()',
    'public."jg_project_cash_return_receipt_check"()',
    'public."jg_guard_contract_legacy_debt_offset_evidence"()',
    'public."jg_guard_company_pool_receipt_evidence"()',
    'public.jg_guard_project_cash_return_evidence()'
  ]
  LOOP
    fn_oid := pg_catalog.to_regprocedure(fn_sig);
    IF fn_oid IS NULL THEN
      RAISE EXCEPTION 'MIGRATION_408_MISSING_FUNCTION: %', fn_sig USING ERRCODE = '55000';
    END IF;
    IF EXISTS (
      SELECT 1
      FROM pg_catalog.pg_proc p
      CROSS JOIN LATERAL pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
      WHERE p.oid = fn_oid AND a.grantee = 0 AND a.privilege_type = 'EXECUTE'
    ) THEN
      RAISE EXCEPTION 'MIGRATION_408_PUBLIC_EXECUTE_LEAK: %', fn_sig USING ERRCODE = '55000';
    END IF;
  END LOOP;
END $privilege_verify$;

COMMIT;
