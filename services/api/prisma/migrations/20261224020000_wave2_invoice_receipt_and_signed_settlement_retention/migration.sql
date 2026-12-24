-- Migration #421: Wave 2 Contract Invoice Receipt (Decision 2) & SignedContractSettlement Retention/Deduction (Decision 3)
-- 100% backward-compatible: zero UPDATE on existing confirmed rows; v1 save routine preserved verbatim.

BEGIN;

SET LOCAL search_path TO pg_catalog, public, pg_temp;

-- ============================================================================
-- 1. ContractTakeover: Opening Historical Invoiced Amount (Decision 2)
-- ============================================================================

ALTER TABLE public."ContractTakeover"
  ADD COLUMN IF NOT EXISTS "historicalInvoicedCents" BIGINT NOT NULL DEFAULT 0;

ALTER TABLE public."ContractTakeover"
  DROP CONSTRAINT IF EXISTS "ContractTakeover_historicalInvoicedCents_chk",
  ADD CONSTRAINT "ContractTakeover_historicalInvoicedCents_chk"
    CHECK ("historicalInvoicedCents" >= 0);

-- ============================================================================
-- 2. ContractInvoiceReceipt: Lightweight Invoice Receipt & Red-Offset Ledger
-- ============================================================================

CREATE TABLE IF NOT EXISTS public."ContractInvoiceReceipt" (
  "id" TEXT NOT NULL,
  "projectId" TEXT NOT NULL,
  "contractId" TEXT NOT NULL,
  "companyEntityId" TEXT,
  "entryKind" TEXT NOT NULL DEFAULT 'receipt',
  "invoiceType" TEXT NOT NULL DEFAULT 'vat_special',
  "invoiceNumber" TEXT,
  "invoiceDate" DATE NOT NULL,
  "amountCents" BIGINT NOT NULL,
  "taxRateBps" INTEGER,
  "taxAmountCents" BIGINT,
  "sellerName" TEXT,
  "note" TEXT,
  "attachmentFileId" TEXT,
  "reversesReceiptId" TEXT,
  "status" TEXT NOT NULL DEFAULT 'active',
  "createdByUserId" TEXT NOT NULL,
  "voidedAt" TIMESTAMP(3),
  "voidedByUserId" TEXT,
  "voidReason" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ContractInvoiceReceipt_pkey" PRIMARY KEY ("id")
);

ALTER TABLE public."ContractInvoiceReceipt"
  DROP CONSTRAINT IF EXISTS "ContractInvoiceReceipt_entryKind_chk",
  ADD CONSTRAINT "ContractInvoiceReceipt_entryKind_chk"
    CHECK ("entryKind" IN ('receipt', 'red_offset')),
  DROP CONSTRAINT IF EXISTS "ContractInvoiceReceipt_invoiceType_chk",
  ADD CONSTRAINT "ContractInvoiceReceipt_invoiceType_chk"
    CHECK ("invoiceType" IN ('vat_special', 'vat_general', 'other_receipt')),
  DROP CONSTRAINT IF EXISTS "ContractInvoiceReceipt_status_chk",
  ADD CONSTRAINT "ContractInvoiceReceipt_status_chk"
    CHECK ("status" IN ('active', 'voided')),
  DROP CONSTRAINT IF EXISTS "ContractInvoiceReceipt_amountCents_chk",
  ADD CONSTRAINT "ContractInvoiceReceipt_amountCents_chk"
    CHECK (
      ("entryKind" = 'receipt' AND "amountCents" > 0)
      OR ("entryKind" = 'red_offset' AND "amountCents" < 0)
    ),
  DROP CONSTRAINT IF EXISTS "ContractInvoiceReceipt_taxRateBps_chk",
  ADD CONSTRAINT "ContractInvoiceReceipt_taxRateBps_chk"
    CHECK ("taxRateBps" IS NULL OR ("taxRateBps" >= 0 AND "taxRateBps" <= 10000)),
  DROP CONSTRAINT IF EXISTS "ContractInvoiceReceipt_taxAmountCents_chk",
  ADD CONSTRAINT "ContractInvoiceReceipt_taxAmountCents_chk"
    CHECK (
      "taxAmountCents" IS NULL
      OR (
        abs("taxAmountCents"::numeric) <= abs("amountCents"::numeric)
        AND (
          ("entryKind" = 'receipt' AND "taxAmountCents" >= 0)
          OR ("entryKind" = 'red_offset' AND "taxAmountCents" <= 0)
        )
      )
    ),
  DROP CONSTRAINT IF EXISTS "ContractInvoiceReceipt_red_offset_chk",
  ADD CONSTRAINT "ContractInvoiceReceipt_red_offset_chk"
    CHECK (
      ("entryKind" = 'receipt' AND "reversesReceiptId" IS NULL)
      OR (
        "entryKind" = 'red_offset'
        AND "note" IS NOT NULL
        AND length(btrim("note")) > 0
        AND ("reversesReceiptId" IS NULL OR "reversesReceiptId" <> "id")
      )
    ),
  DROP CONSTRAINT IF EXISTS "ContractInvoiceReceipt_void_chk",
  ADD CONSTRAINT "ContractInvoiceReceipt_void_chk"
    CHECK (
      ("status" = 'active' AND "voidedAt" IS NULL AND "voidedByUserId" IS NULL AND "voidReason" IS NULL)
      OR (
        "status" = 'voided'
        AND "voidedAt" IS NOT NULL
        AND "voidedByUserId" IS NOT NULL
        AND "voidReason" IS NOT NULL
        AND length(btrim("voidReason")) > 0
      )
    ),
  DROP CONSTRAINT IF EXISTS "ContractInvoiceReceipt_projectId_fkey",
  ADD CONSTRAINT "ContractInvoiceReceipt_projectId_fkey"
    FOREIGN KEY ("projectId") REFERENCES public."Project"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  DROP CONSTRAINT IF EXISTS "ContractInvoiceReceipt_contractId_fkey",
  ADD CONSTRAINT "ContractInvoiceReceipt_contractId_fkey"
    FOREIGN KEY ("contractId") REFERENCES public."Contract"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  DROP CONSTRAINT IF EXISTS "ContractInvoiceReceipt_companyEntityId_fkey",
  ADD CONSTRAINT "ContractInvoiceReceipt_companyEntityId_fkey"
    FOREIGN KEY ("companyEntityId") REFERENCES public."CompanyEntity"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  DROP CONSTRAINT IF EXISTS "ContractInvoiceReceipt_attachmentFileId_fkey",
  ADD CONSTRAINT "ContractInvoiceReceipt_attachmentFileId_fkey"
    FOREIGN KEY ("attachmentFileId") REFERENCES public."FileObject"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  DROP CONSTRAINT IF EXISTS "ContractInvoiceReceipt_reversesReceiptId_fkey",
  ADD CONSTRAINT "ContractInvoiceReceipt_reversesReceiptId_fkey"
    FOREIGN KEY ("reversesReceiptId") REFERENCES public."ContractInvoiceReceipt"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  DROP CONSTRAINT IF EXISTS "ContractInvoiceReceipt_createdByUserId_fkey",
  ADD CONSTRAINT "ContractInvoiceReceipt_createdByUserId_fkey"
    FOREIGN KEY ("createdByUserId") REFERENCES public."User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  DROP CONSTRAINT IF EXISTS "ContractInvoiceReceipt_voidedByUserId_fkey",
  ADD CONSTRAINT "ContractInvoiceReceipt_voidedByUserId_fkey"
    FOREIGN KEY ("voidedByUserId") REFERENCES public."User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE INDEX IF NOT EXISTS "ContractInvoiceReceipt_projectId_contractId_status_idx"
  ON public."ContractInvoiceReceipt"("projectId", "contractId", "status");

CREATE INDEX IF NOT EXISTS "ContractInvoiceReceipt_contractId_status_invoiceDate_idx"
  ON public."ContractInvoiceReceipt"("contractId", "status", "invoiceDate");

CREATE INDEX IF NOT EXISTS "ContractInvoiceReceipt_companyEntityId_status_idx"
  ON public."ContractInvoiceReceipt"("companyEntityId", "status");

CREATE INDEX IF NOT EXISTS "ContractInvoiceReceipt_reversesReceiptId_idx"
  ON public."ContractInvoiceReceipt"("reversesReceiptId");

CREATE INDEX IF NOT EXISTS "ContractInvoiceReceipt_attachmentFileId_idx"
  ON public."ContractInvoiceReceipt"("attachmentFileId");

CREATE OR REPLACE FUNCTION public.jg_guard_contract_invoice_receipt_immutable()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $guard$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'CONTRACT_INVOICE_RECEIPT_DELETE_FORBIDDEN' USING ERRCODE = '23514';
  END IF;

  IF OLD."status" <> 'active' THEN
    RAISE EXCEPTION 'CONTRACT_INVOICE_RECEIPT_VOIDED_IMMUTABLE' USING ERRCODE = '23514';
  END IF;

  IF NEW."status" IS DISTINCT FROM 'voided' THEN
    RAISE EXCEPTION 'CONTRACT_INVOICE_RECEIPT_IMMUTABLE' USING ERRCODE = '23514';
  END IF;

  IF NEW."id" IS DISTINCT FROM OLD."id"
    OR NEW."projectId" IS DISTINCT FROM OLD."projectId"
    OR NEW."contractId" IS DISTINCT FROM OLD."contractId"
    OR NEW."companyEntityId" IS DISTINCT FROM OLD."companyEntityId"
    OR NEW."entryKind" IS DISTINCT FROM OLD."entryKind"
    OR NEW."invoiceType" IS DISTINCT FROM OLD."invoiceType"
    OR NEW."invoiceNumber" IS DISTINCT FROM OLD."invoiceNumber"
    OR NEW."invoiceDate" IS DISTINCT FROM OLD."invoiceDate"
    OR NEW."amountCents" IS DISTINCT FROM OLD."amountCents"
    OR NEW."taxRateBps" IS DISTINCT FROM OLD."taxRateBps"
    OR NEW."taxAmountCents" IS DISTINCT FROM OLD."taxAmountCents"
    OR NEW."sellerName" IS DISTINCT FROM OLD."sellerName"
    OR NEW."note" IS DISTINCT FROM OLD."note"
    OR NEW."attachmentFileId" IS DISTINCT FROM OLD."attachmentFileId"
    OR NEW."reversesReceiptId" IS DISTINCT FROM OLD."reversesReceiptId"
    OR NEW."createdByUserId" IS DISTINCT FROM OLD."createdByUserId"
    OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt"
  THEN
    RAISE EXCEPTION 'CONTRACT_INVOICE_RECEIPT_BUSINESS_FIELDS_IMMUTABLE' USING ERRCODE = '23514';
  END IF;

  IF NEW."voidedAt" IS NULL
    OR NEW."voidedByUserId" IS NULL
    OR NEW."voidReason" IS NULL
    OR length(btrim(NEW."voidReason")) = 0
  THEN
    RAISE EXCEPTION 'CONTRACT_INVOICE_RECEIPT_VOID_FIELDS_REQUIRED' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$guard$;

REVOKE ALL ON FUNCTION public.jg_guard_contract_invoice_receipt_immutable() FROM PUBLIC;

DROP TRIGGER IF EXISTS "ContractInvoiceReceipt_immutable" ON public."ContractInvoiceReceipt";
CREATE TRIGGER "ContractInvoiceReceipt_immutable"
  BEFORE UPDATE OR DELETE ON public."ContractInvoiceReceipt"
  FOR EACH ROW
  EXECUTE FUNCTION public.jg_guard_contract_invoice_receipt_immutable();

-- ============================================================================
-- 3. SignedContractSettlement: Retention & Deduction Columns + Checks (Decision 3)
--    Zero UPDATE on existing rows (compatible with SignedContractSettlement_confirmed_immutable).
-- ============================================================================

ALTER TABLE public."SignedContractSettlement"
  ADD COLUMN IF NOT EXISTS "settlementCategory" TEXT,
  ADD COLUMN IF NOT EXISTS "grossAmountYuan" DECIMAL(24,4),
  ADD COLUMN IF NOT EXISTS "deductionAmountYuan" DECIMAL(24,4) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "retentionWithheldYuan" DECIMAL(24,4) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "retentionReleasedYuan" DECIMAL(24,4) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "payableAmountYuan" DECIMAL(24,4),
  ADD COLUMN IF NOT EXISTS "accountingNote" TEXT;

ALTER TABLE public."SignedContractSettlement"
  DROP CONSTRAINT IF EXISTS "SignedContractSettlement_settlementCategory_chk",
  ADD CONSTRAINT "SignedContractSettlement_settlementCategory_chk"
    CHECK ("settlementCategory" IS NULL OR "settlementCategory" IN ('progress', 'final')),
  DROP CONSTRAINT IF EXISTS "SignedContractSettlement_retention_nonneg_chk",
  ADD CONSTRAINT "SignedContractSettlement_retention_nonneg_chk"
    CHECK (
      "deductionAmountYuan" <> 'NaN'::numeric
      AND "retentionWithheldYuan" <> 'NaN'::numeric
      AND "retentionReleasedYuan" <> 'NaN'::numeric
      AND "deductionAmountYuan" >= 0
      AND "retentionWithheldYuan" >= 0
      AND "retentionReleasedYuan" >= 0
      AND "retentionReleasedYuan" <= "retentionWithheldYuan"
    ),
  DROP CONSTRAINT IF EXISTS "SignedContractSettlement_gross_deduction_chk",
  ADD CONSTRAINT "SignedContractSettlement_gross_deduction_chk"
    CHECK (
      "grossAmountYuan" IS NULL
      OR (
        "grossAmountYuan" <> 'NaN'::numeric
        AND ("amountYuan" IS NULL OR "grossAmountYuan" - "deductionAmountYuan" = "amountYuan")
      )
    ),
  DROP CONSTRAINT IF EXISTS "SignedContractSettlement_negative_adjustment_chk",
  ADD CONSTRAINT "SignedContractSettlement_negative_adjustment_chk"
    CHECK (
      "amountYuan" IS NULL
      OR "amountYuan" > 0
      OR ("deductionAmountYuan" = 0 AND "retentionWithheldYuan" = 0 AND "grossAmountYuan" IS NULL)
    ),
  DROP CONSTRAINT IF EXISTS "SignedContractSettlement_retention_cap_chk",
  ADD CONSTRAINT "SignedContractSettlement_retention_cap_chk"
    CHECK (
      ("contractKind" <> 'upward' OR "retentionWithheldYuan" = 0)
      AND ("amountYuan" IS NULL OR "amountYuan" < 0 OR "retentionWithheldYuan" <= "amountYuan")
    ),
  DROP CONSTRAINT IF EXISTS "SignedContractSettlement_payableAmountYuan_chk",
  ADD CONSTRAINT "SignedContractSettlement_payableAmountYuan_chk"
    CHECK (
      "payableAmountYuan" IS NULL
      OR (
        "payableAmountYuan" <> 'NaN'::numeric
        AND "amountYuan" IS NOT NULL
        AND "payableAmountYuan" = "amountYuan" - "retentionWithheldYuan" + "retentionReleasedYuan"
      )
    );

-- ============================================================================
-- 4.1 SignedContractSettlement: NEW jg_save_signed_settlement_draft_v2 (12 params)
--     Retains jg_save_signed_settlement_draft_v1 (11 params) untouched.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.jg_save_signed_settlement_draft_v2(
  p_project text, p_actor text, p_settlement text, p_revision integer, p_kind text, p_contract text,
  p_number text, p_amount text, p_file_json text, p_expiry text, p_proof text, p_accounting_json text
)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $save_v2$
DECLARE
  key_bytes bytea;
  payload bytea;
  now_seconds bigint := floor(extract(epoch FROM clock_timestamp()))::bigint;
  version record;
  historical record;
  draft public."SignedContractSettlement"%ROWTYPE;
  files text[];
  files_json jsonb;
  acct_json jsonb;
  v_amount_yuan numeric(24,4);
  v_settlement_category text;
  v_gross_amount_yuan numeric(24,4);
  v_deduction_amount_yuan numeric(24,4) := 0;
  v_retention_withheld_yuan numeric(24,4) := 0;
  v_payable_amount_yuan numeric(24,4);
  v_accounting_note text;
  eligible_count bigint;
  attachments jsonb;
  changed_at timestamp(3) := clock_timestamp() AT TIME ZONE 'UTC';
  project_changed boolean := false;
BEGIN
  IF current_setting('session_replication_role') <> 'origin'
    OR has_schema_privilege(session_user,'public','CREATE')
    OR NOT coalesce(p_expiry ~ '^[0-9]{10}$' AND p_proof ~ '^[0-9a-f]{64}$',false)
  THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_DRAFT_WITNESS' USING ERRCODE='42501'; END IF;
  IF p_expiry::bigint NOT BETWEEN now_seconds AND now_seconds+30
  THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_DRAFT_WITNESS' USING ERRCODE='42501'; END IF;
  SELECT "key" INTO key_bytes FROM public.jg_signed_settlement_draft_witness_key WHERE singleton;
  SELECT convert_to(string_agg(coalesce(encode(convert_to(value,'UTF8'),'hex'),'-'),':' ORDER BY ordinal),'UTF8')
    INTO payload
    FROM unnest(ARRAY[
      'signed_settlement_draft_save_v2',current_database()::text,session_user::text,
      pg_current_xact_id()::text,pg_backend_pid()::text,p_expiry,
      p_project,p_actor,p_settlement,p_revision::text,p_kind,p_contract,p_number,p_amount,p_file_json,p_accounting_json
    ]) WITH ORDINALITY fields(value,ordinal);
  IF key_bytes IS NULL OR encode(public.hmac(payload,key_bytes,'sha256'),'hex') IS DISTINCT FROM p_proof
  THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_DRAFT_WITNESS' USING ERRCODE='42501'; END IF;

  IF NOT coalesce(p_kind IN ('downstream','outside_fact','upward'),false)
    OR (p_number IS NOT NULL AND (length(p_number)>100 OR btrim(p_number)=''))
    OR (p_amount IS NOT NULL AND p_amount !~ '^-?(0|[1-9][0-9]{0,19})\.[0-9]{4}$')
    OR (p_settlement IS NULL AND p_revision IS NOT NULL)
    OR (p_settlement IS NOT NULL AND NOT coalesce(p_revision>0,false))
  THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_DRAFT_INPUT' USING ERRCODE='22023'; END IF;

  BEGIN
    files_json := p_file_json::jsonb;
  EXCEPTION WHEN invalid_text_representation THEN
    RAISE EXCEPTION 'SIGNED_SETTLEMENT_DRAFT_INPUT' USING ERRCODE='22023';
  END;
  IF jsonb_typeof(files_json) IS DISTINCT FROM 'array' OR jsonb_array_length(files_json)>30
    OR EXISTS (SELECT FROM jsonb_array_elements(files_json) f(value) WHERE jsonb_typeof(f.value)<>'string')
  THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_DRAFT_INPUT' USING ERRCODE='22023'; END IF;
  files := ARRAY(SELECT jsonb_array_elements_text(files_json));
  IF cardinality(files)<>(SELECT count(DISTINCT f.id) FROM unnest(files) f(id))
    OR EXISTS (SELECT FROM unnest(files) f(id) WHERE btrim(f.id)='' OR length(f.id)>128)
  THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_DRAFT_INPUT' USING ERRCODE='22023'; END IF;

  IF p_accounting_json IS NULL THEN
    acct_json := '{}'::jsonb;
  ELSE
    BEGIN
      acct_json := p_accounting_json::jsonb;
    EXCEPTION WHEN invalid_text_representation THEN
      RAISE EXCEPTION 'SIGNED_SETTLEMENT_DRAFT_INPUT' USING ERRCODE='22023';
    END;
    IF jsonb_typeof(acct_json) IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'SIGNED_SETTLEMENT_DRAFT_INPUT' USING ERRCODE='22023';
    END IF;
  END IF;

  IF EXISTS (
    SELECT FROM jsonb_object_keys(acct_json) k(key)
    WHERE k.key NOT IN ('settlementCategory','grossAmountYuan','deductionAmountYuan','retentionWithheldYuan','accountingNote')
  ) THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_DRAFT_INPUT' USING ERRCODE='22023'; END IF;

  IF acct_json ? 'settlementCategory' AND acct_json->'settlementCategory' <> 'null'::jsonb THEN
    IF jsonb_typeof(acct_json->'settlementCategory') <> 'string'
      OR (acct_json->>'settlementCategory') NOT IN ('progress','final')
    THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_DRAFT_INPUT' USING ERRCODE='22023'; END IF;
    v_settlement_category := acct_json->>'settlementCategory';
  END IF;

  IF acct_json ? 'grossAmountYuan' AND acct_json->'grossAmountYuan' <> 'null'::jsonb THEN
    IF jsonb_typeof(acct_json->'grossAmountYuan') <> 'string'
      OR (acct_json->>'grossAmountYuan') !~ '^(0|[1-9][0-9]{0,19})\.[0-9]{4}$'
    THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_DRAFT_INPUT' USING ERRCODE='22023'; END IF;
    v_gross_amount_yuan := (acct_json->>'grossAmountYuan')::numeric(24,4);
  END IF;

  IF acct_json ? 'deductionAmountYuan' AND acct_json->'deductionAmountYuan' <> 'null'::jsonb THEN
    IF jsonb_typeof(acct_json->'deductionAmountYuan') <> 'string'
      OR (acct_json->>'deductionAmountYuan') !~ '^(0|[1-9][0-9]{0,19})\.[0-9]{4}$'
    THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_DRAFT_INPUT' USING ERRCODE='22023'; END IF;
    v_deduction_amount_yuan := (acct_json->>'deductionAmountYuan')::numeric(24,4);
  END IF;

  IF acct_json ? 'retentionWithheldYuan' AND acct_json->'retentionWithheldYuan' <> 'null'::jsonb THEN
    IF jsonb_typeof(acct_json->'retentionWithheldYuan') <> 'string'
      OR (acct_json->>'retentionWithheldYuan') !~ '^(0|[1-9][0-9]{0,19})\.[0-9]{4}$'
    THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_DRAFT_INPUT' USING ERRCODE='22023'; END IF;
    v_retention_withheld_yuan := (acct_json->>'retentionWithheldYuan')::numeric(24,4);
  END IF;

  IF acct_json ? 'accountingNote' AND acct_json->'accountingNote' <> 'null'::jsonb THEN
    IF jsonb_typeof(acct_json->'accountingNote') <> 'string' THEN
      RAISE EXCEPTION 'SIGNED_SETTLEMENT_DRAFT_INPUT' USING ERRCODE='22023';
    END IF;
    v_accounting_note := nullif(btrim(acct_json->>'accountingNote'), '');
    IF v_accounting_note IS NOT NULL AND length(v_accounting_note) > 1000 THEN
      RAISE EXCEPTION 'SIGNED_SETTLEMENT_DRAFT_INPUT' USING ERRCODE='22023';
    END IF;
  END IF;

  v_amount_yuan := CASE WHEN p_amount IS NULL THEN NULL ELSE p_amount::numeric(24,4) END;
  IF (v_gross_amount_yuan IS NOT NULL AND v_gross_amount_yuan < v_deduction_amount_yuan)
    OR (v_gross_amount_yuan IS NOT NULL AND v_amount_yuan IS NOT NULL AND v_gross_amount_yuan - v_deduction_amount_yuan <> v_amount_yuan)
    OR (v_amount_yuan IS NOT NULL AND v_amount_yuan <= 0 AND (v_deduction_amount_yuan <> 0 OR v_retention_withheld_yuan <> 0 OR v_gross_amount_yuan IS NOT NULL))
    OR (p_kind = 'upward' AND v_retention_withheld_yuan <> 0)
    OR (v_amount_yuan IS NOT NULL AND v_amount_yuan >= 0 AND v_retention_withheld_yuan > v_amount_yuan)
  THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_DRAFT_INPUT' USING ERRCODE='22023'; END IF;

  v_payable_amount_yuan := CASE WHEN v_amount_yuan IS NULL THEN NULL ELSE v_amount_yuan - v_retention_withheld_yuan END;

  PERFORM FROM public."Project" p JOIN public."User" actor ON actor.id=p_actor AND actor."isActive"
    WHERE p.id=p_project AND p."isActive"
      AND (EXISTS (
        SELECT FROM public."UserPosition" up JOIN public."Position" pos ON pos.id=up."positionId"
        WHERE up."userId"=actor.id AND (up."projectId" IS NULL OR up."projectId"=p.id)
          AND pos.key IN ('contract_staff','contract_director')
        FOR SHARE OF up,pos
      ) OR EXISTS (
        SELECT FROM public."ProjectMember" m WHERE m."projectId"=p.id AND m."userId"=actor.id
          AND m."positionKey" IN ('contract_staff','contract_director') FOR SHARE OF m
      )) FOR SHARE OF p,actor;
  IF NOT FOUND THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_DRAFT_DENIED' USING ERRCODE='42501'; END IF;

  SELECT h.kind, h.source INTO historical FROM public.jg_historical_signed_settlement_source_v1(p_project, p_contract) h;
  IF FOUND THEN
    IF historical.kind IS DISTINCT FROM p_kind OR historical.source IS NULL THEN
      RAISE EXCEPTION 'SIGNED_SETTLEMENT_DRAFT_CONTRACT' USING ERRCODE='P0002';
    END IF;
    PERFORM FROM public."Contract" c JOIN public."ContractVersion" v ON v."contractId"=c.id
      AND v.id=historical.source->>'sourceRecordId' AND v.status='effective'
      WHERE c.id=p_contract AND c."projectId"=p_project AND c."voidedAt" IS NULL FOR SHARE OF c,v;
    IF NOT FOUND THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_DRAFT_CONTRACT' USING ERRCODE='P0002'; END IF;
  END IF;

  IF historical.source IS NOT NULL THEN
    -- The activated historical version was checked and locked above.
    NULL;
  ELSIF p_kind='downstream' THEN
    SELECT v."signingSubjectType",v."companyEntityIdSnapshot",v."companyEntityVersionId",
      v."affiliateAssignmentId",v."affiliateBusinessPartyVersionId",v."settlementMode",c."contractTypeKey" INTO version
      FROM public."ContractVersion" v
      JOIN public."Contract" c ON c.id=v."contractId" AND c."projectId"=p_project AND c."voidedAt" IS NULL
      WHERE c.id=p_contract AND v.status='effective' ORDER BY v."versionNo" DESC LIMIT 1 FOR SHARE OF v,c;
    IF NOT FOUND OR version."settlementMode"='direct_payment' OR version."contractTypeKey"='general_direct_payment' OR NOT coalesce(
      (version."signingSubjectType"='our_company' AND (nullif(version."companyEntityIdSnapshot",'') IS NOT NULL OR nullif(version."companyEntityVersionId",'') IS NOT NULL))
      OR (version."signingSubjectType"='affiliate' AND nullif(version."affiliateAssignmentId",'') IS NOT NULL AND nullif(version."affiliateBusinessPartyVersionId",'') IS NOT NULL),false)
    THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_DRAFT_CONTRACT' USING ERRCODE='P0002'; END IF;
  ELSIF p_kind='outside_fact' THEN
    PERFORM FROM public."ProjectAffiliateContractFact" c WHERE c."projectId"=p_project AND c."ledgerId"=p_contract
      AND c."entryKind"='original' AND c.status='confirmed' AND c."contractType"<>'general_direct_payment' FOR SHARE OF c;
    IF NOT FOUND THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_DRAFT_CONTRACT' USING ERRCODE='P0002'; END IF;
    IF EXISTS (SELECT FROM public."ProjectAffiliateSettlementFact" s WHERE s."projectId"=p_project AND s."contractLedgerId"=p_contract
      AND s.status='confirmed' AND s."affiliateCompanyContractId" IS NOT NULL)
    THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_DRAFT_CONTRACT_ALIAS' USING ERRCODE='23514'; END IF;
  ELSE
    PERFORM FROM public."ProjectAffiliateCompanyContract" c WHERE c.id=p_contract AND c."projectId"=p_project AND c.status='confirmed' FOR SHARE OF c;
    IF NOT FOUND THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_DRAFT_CONTRACT' USING ERRCODE='P0002'; END IF;
  END IF;

  PERFORM pg_advisory_xact_lock(190731,13);
  IF p_settlement IS NOT NULL THEN
    SELECT s.* INTO draft FROM public."SignedContractSettlement" s
      WHERE s.id=p_settlement FOR UPDATE OF s;
    IF NOT FOUND THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_DRAFT_MISSING' USING ERRCODE='P0002'; END IF;
    IF draft."projectId" IS DISTINCT FROM p_project THEN
      project_changed := true;
      PERFORM FROM public."Project" old_p JOIN public."User" actor ON actor.id=p_actor AND actor."isActive"
        WHERE old_p.id=draft."projectId" AND old_p."isActive"
          AND (EXISTS (
            SELECT FROM public."UserPosition" up JOIN public."Position" pos ON pos.id=up."positionId"
            WHERE up."userId"=actor.id AND (up."projectId" IS NULL OR up."projectId"=old_p.id)
              AND pos.key IN ('contract_staff','contract_director')
            FOR SHARE OF up,pos
          ) OR EXISTS (
            SELECT FROM public."ProjectMember" m WHERE m."projectId"=old_p.id AND m."userId"=actor.id
              AND m."positionKey" IN ('contract_staff','contract_director') FOR SHARE OF m
          )) FOR SHARE OF old_p,actor;
      IF NOT FOUND THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_DRAFT_DENIED' USING ERRCODE='42501'; END IF;
    END IF;
    IF draft."ownerUserId"<>p_actor
    THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_DRAFT_OWNER' USING ERRCODE='42501'; END IF;
    IF draft.state NOT IN ('draft','returned') OR draft.revision<>p_revision
    THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_DRAFT_CONFLICT' USING ERRCODE='23514'; END IF;
  END IF;

  SELECT count(*) INTO eligible_count FROM (
    SELECT f.id FROM public."FileObject" f WHERE f.id=ANY(files)
      AND f."uploadedByUserId"=p_actor AND f."storageStatus"='active'
      AND f."contentSha256" ~ '^[0-9a-f]{64}$' AND f."sizeBytes">0 AND f."supersedesFileObjectId" IS NULL
      AND f."mimeType" IN ('application/pdf','image/png','image/jpeg')
      AND starts_with(f."objectKey",'uploads/signed-contract-settlement/' || encode(sha256(convert_to(p_project,'UTF8')),'hex') || '/')
    FOR SHARE OF f
  ) eligible;
  IF cardinality(files)<>eligible_count
  THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_DRAFT_FILE' USING ERRCODE='23514'; END IF;
  IF EXISTS (SELECT FROM public."SignedContractSettlementAttachment" a
    WHERE a."fileId"=ANY(files) AND a."settlementId" IS DISTINCT FROM p_settlement)
  THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_DRAFT_FILE_BOUND' USING ERRCODE='23505'; END IF;

  IF p_settlement IS NULL THEN
    INSERT INTO public."SignedContractSettlement"(
      id,"projectId","contractKind","contractId","ownerUserId",number,"amountYuan",
      "settlementCategory","grossAmountYuan","deductionAmountYuan","retentionWithheldYuan",
      "retentionReleasedYuan","payableAmountYuan","accountingNote","createdAt","updatedAt"
    )
    VALUES(
      gen_random_uuid()::text,p_project,p_kind,p_contract,p_actor,p_number,v_amount_yuan,
      v_settlement_category,v_gross_amount_yuan,v_deduction_amount_yuan,v_retention_withheld_yuan,
      0,v_payable_amount_yuan,v_accounting_note,changed_at,changed_at
    )
    RETURNING * INTO draft;
  ELSE
    IF project_changed THEN
      -- Cross-project move: remove attachments bound under the previous project path before updating projectId.
      DELETE FROM public."SignedContractSettlementAttachment" a WHERE a."settlementId"=draft.id;
    END IF;
    UPDATE public."SignedContractSettlement" s
      SET state='draft',"projectId"=p_project,"contractKind"=p_kind,"contractId"=p_contract,
          number=p_number,"amountYuan"=v_amount_yuan,
          "settlementCategory"=v_settlement_category,
          "grossAmountYuan"=v_gross_amount_yuan,
          "deductionAmountYuan"=v_deduction_amount_yuan,
          "retentionWithheldYuan"=v_retention_withheld_yuan,
          "retentionReleasedYuan"=0,
          "payableAmountYuan"=v_payable_amount_yuan,
          "accountingNote"=v_accounting_note,
          revision=s.revision+1,"updatedAt"=changed_at
      WHERE s.id=draft.id
      RETURNING s.* INTO draft;
  END IF;
  DELETE FROM public."SignedContractSettlementAttachment" a WHERE a."settlementId"=draft.id AND NOT (a."fileId"=ANY(files));
  INSERT INTO public."SignedContractSettlementAttachment"("settlementId","fileId",sha256)
    SELECT draft.id,f.id,f."contentSha256" FROM public."FileObject" f WHERE f.id=ANY(files)
      AND NOT EXISTS (SELECT FROM public."SignedContractSettlementAttachment" a WHERE a."settlementId"=draft.id AND a."fileId"=f.id);
  INSERT INTO public."AuditLog"(id,"actorUserId",action,"businessType","businessId","createdAt")
    VALUES(gen_random_uuid()::text,p_actor,'settlement.signed_draft_saved','settlement',draft.id,changed_at);
  SELECT coalesce(jsonb_agg(jsonb_build_object('fileId',f.id,'originalName',f."originalName",'mimeType',f."mimeType") ORDER BY requested.ordinal),'[]'::jsonb)
    INTO attachments FROM unnest(files) WITH ORDINALITY requested(id,ordinal) JOIN public."FileObject" f ON f.id=requested.id;
  RETURN to_jsonb(draft) || jsonb_build_object(
    'amountYuan',draft."amountYuan"::text,
    'grossAmountYuan',draft."grossAmountYuan"::text,
    'deductionAmountYuan',draft."deductionAmountYuan"::text,
    'retentionWithheldYuan',draft."retentionWithheldYuan"::text,
    'retentionReleasedYuan',draft."retentionReleasedYuan"::text,
    'payableAmountYuan',coalesce(draft."payableAmountYuan",draft."amountYuan"-draft."retentionWithheldYuan"+draft."retentionReleasedYuan")::text,
    'confirmationNo',draft."confirmationNo"::text,'attachments',attachments,
    'createdAt',to_char(draft."createdAt",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'updatedAt',to_char(draft."updatedAt",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'submittedAt',to_char(draft."submittedAt",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'reviewedAt',to_char(draft."reviewedAt",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'canUpdate',true,'canReview',false,'selfReview',true,'duplicateNumber',EXISTS (
      SELECT FROM public."SignedContractSettlement" original WHERE original.id<>draft.id
        AND original."projectId"=p_project AND original."contractKind"=p_kind AND original."contractId"=p_contract AND original.number=p_number
    )
  );
END;
$save_v2$;

REVOKE ALL ON FUNCTION public.jg_save_signed_settlement_draft_v2(text,text,text,integer,text,text,text,text,text,text,text,text) FROM PUBLIC;

-- ============================================================================
-- 4.2 SignedContractSettlement: jg_submit_signed_settlement_draft_v1 (6 params)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.jg_submit_signed_settlement_draft_v1(
  p_project text, p_settlement text, p_actor text, p_revision integer, p_expiry text, p_proof text
)
RETURNS jsonb LANGUAGE plpgsql VOLATILE STRICT SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $submit$
DECLARE
  key_bytes bytea;
  payload bytea;
  now_seconds bigint := floor(extract(epoch FROM clock_timestamp()))::bigint;
  submitted_at timestamp(3);
  draft public."SignedContractSettlement"%ROWTYPE;
  version record;
  historical record;
  position_roles record;
  membership_roles record;
  source_count bigint;
  historical_cents numeric;
  historical_payable_cents numeric;
  legacy_cents numeric;
  legacy_payable_cents numeric;
  confirmed_yuan numeric;
  pending_deductions numeric;
  expected_yuan numeric;
  confirmed_payable_yuan numeric;
  pending_payable_deductions numeric;
  draft_payable_yuan numeric;
  expected_payable_yuan numeric;
  attachments jsonb;
  attachment_count bigint;
BEGIN
  IF current_setting('session_replication_role') <> 'origin'
    OR current_setting('transaction_isolation') <> 'read committed'
    OR p_expiry !~ '^[0-9]{10}$' OR p_proof !~ '^[0-9a-f]{64}$'
  THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_SUBMIT_WITNESS' USING ERRCODE='42501'; END IF;
  IF p_expiry::bigint NOT BETWEEN now_seconds AND now_seconds+30
  THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_SUBMIT_WITNESS' USING ERRCODE='42501'; END IF;
  SELECT "key" INTO key_bytes FROM public.jg_signed_settlement_draft_witness_key WHERE singleton;
  SELECT convert_to(string_agg(encode(convert_to(value,'UTF8'),'hex'),':' ORDER BY ordinal),'UTF8')
    INTO payload
    FROM unnest(ARRAY[
      'signed_settlement_draft_submit_v1',current_database()::text,session_user::text,
      pg_current_xact_id()::text,pg_backend_pid()::text,p_expiry,p_project,p_settlement,p_actor,p_revision::text
    ]) WITH ORDINALITY fields(value,ordinal);
  IF key_bytes IS NULL OR encode(public.hmac(payload,key_bytes,'sha256'),'hex') IS DISTINCT FROM p_proof
  THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_SUBMIT_WITNESS' USING ERRCODE='42501'; END IF;

  PERFORM FROM public."Project" p JOIN public."User" actor ON actor.id=p_actor AND actor."isActive"
    WHERE p.id=p_project AND p."isActive" FOR SHARE OF p,actor;
  IF NOT FOUND THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_SUBMIT_DENIED' USING ERRCODE='42501'; END IF;
  SELECT count(*) AS allowed,coalesce(bool_or(scoped.role='contract_director'),false) AS director INTO position_roles
    FROM (
      SELECT pos.key AS role FROM public."UserPosition" up JOIN public."Position" pos ON pos.id=up."positionId"
      WHERE up."userId"=p_actor AND (up."projectId" IS NULL OR up."projectId"=p_project)
        AND pos.key IN ('contract_staff','contract_director') FOR SHARE OF up,pos
    ) scoped;
  SELECT count(*) AS allowed,coalesce(bool_or(scoped.role='contract_director'),false) AS director INTO membership_roles
    FROM (
      SELECT m."positionKey" AS role FROM public."ProjectMember" m
      WHERE m."projectId"=p_project AND m."userId"=p_actor AND m."positionKey" IN ('contract_staff','contract_director') FOR SHARE OF m
    ) scoped;
  IF position_roles.allowed+membership_roles.allowed=0
  THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_SUBMIT_DENIED' USING ERRCODE='42501'; END IF;

  SELECT s.* INTO draft FROM public."SignedContractSettlement" s WHERE s.id=p_settlement AND s."projectId"=p_project;
  IF NOT FOUND THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_SUBMIT_MISSING' USING ERRCODE='P0002'; END IF;
  IF draft."ownerUserId"<>p_actor THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_SUBMIT_OWNER' USING ERRCODE='42501'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('signed-settlement:'||draft."contractKind"||':'||draft."contractId",0));
  SELECT s.* INTO draft FROM public."SignedContractSettlement" s
    WHERE s.id=p_settlement AND s."projectId"=p_project FOR UPDATE OF s;
  IF NOT FOUND THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_SUBMIT_MISSING' USING ERRCODE='P0002'; END IF;
  IF draft."ownerUserId"<>p_actor THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_SUBMIT_OWNER' USING ERRCODE='42501'; END IF;
  IF draft.state NOT IN ('draft','returned') OR draft.revision<>p_revision
  THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_SUBMIT_CONFLICT' USING ERRCODE='23514'; END IF;
  IF draft.number IS NULL OR btrim(draft.number)='' OR draft."amountYuan" IS NULL OR draft."amountYuan"=0
  THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_SUBMIT_REQUIRED' USING ERRCODE='22023'; END IF;

  IF coalesce(draft."deductionAmountYuan",0)<0
    OR coalesce(draft."retentionWithheldYuan",0)<0
    OR coalesce(draft."retentionReleasedYuan",0)<0
    OR coalesce(draft."retentionReleasedYuan",0)>coalesce(draft."retentionWithheldYuan",0)
    OR (draft."grossAmountYuan" IS NOT NULL AND draft."grossAmountYuan"-coalesce(draft."deductionAmountYuan",0)<>draft."amountYuan")
    OR (draft."amountYuan"<0 AND (coalesce(draft."deductionAmountYuan",0)<>0 OR coalesce(draft."retentionWithheldYuan",0)<>0 OR draft."grossAmountYuan" IS NOT NULL))
    OR (draft."contractKind"='upward' AND coalesce(draft."retentionWithheldYuan",0)<>0)
    OR (draft."amountYuan">0 AND coalesce(draft."retentionWithheldYuan",0)>draft."amountYuan")
  THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_SUBMIT_REQUIRED' USING ERRCODE='22023'; END IF;
  draft_payable_yuan := draft."amountYuan"-coalesce(draft."retentionWithheldYuan",0)+coalesce(draft."retentionReleasedYuan",0);

  SELECT h.kind, h.source INTO historical FROM public.jg_historical_signed_settlement_source_v1(p_project, draft."contractId") h;
  IF FOUND THEN
    IF historical.kind IS DISTINCT FROM draft."contractKind" OR historical.source IS NULL THEN
      RAISE EXCEPTION 'SIGNED_SETTLEMENT_SUBMIT_CONTRACT' USING ERRCODE='P0002';
    END IF;
    PERFORM FROM public."Contract" c JOIN public."ContractVersion" v ON v."contractId"=c.id
      AND v.id=historical.source->>'sourceRecordId' AND v.status='effective'
      WHERE c.id=draft."contractId" AND c."projectId"=p_project AND c."voidedAt" IS NULL FOR SHARE OF c,v;
    IF NOT FOUND THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_SUBMIT_CONTRACT' USING ERRCODE='P0002'; END IF;
  END IF;

  IF historical.source IS NOT NULL OR draft."contractKind"='downstream' THEN
    IF historical.source IS NULL THEN
    SELECT v."signingSubjectType",v."companyEntityIdSnapshot",v."companyEntityVersionId",
      v."affiliateAssignmentId",v."affiliateBusinessPartyVersionId",v."settlementMode",c."contractTypeKey" INTO version
      FROM public."ContractVersion" v
      JOIN public."Contract" c ON c.id=v."contractId" AND c."projectId"=p_project AND c."voidedAt" IS NULL
      WHERE c.id=draft."contractId" AND v.status='effective' ORDER BY v."versionNo" DESC LIMIT 1 FOR SHARE OF v,c;
    IF NOT FOUND OR version."settlementMode"='direct_payment' OR version."contractTypeKey"='general_direct_payment' OR NOT coalesce(
      (version."signingSubjectType"='our_company' AND (nullif(version."companyEntityIdSnapshot",'') IS NOT NULL OR nullif(version."companyEntityVersionId",'') IS NOT NULL))
      OR (version."signingSubjectType"='affiliate' AND nullif(version."affiliateAssignmentId",'') IS NOT NULL AND nullif(version."affiliateBusinessPartyVersionId",'') IS NOT NULL),false)
    THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_SUBMIT_CONTRACT' USING ERRCODE='P0002'; END IF;
    END IF;

    SELECT count(*),
      coalesce(sum(t."historicalSettledCents"),0),
      coalesce(sum(t."historicalSettledCents"-greatest(t."historicalRetentionWithheldCents"-t."historicalRetentionReleasedCents",0)),0)
      INTO source_count,historical_cents,historical_payable_cents
      FROM public."ContractTakeover" t WHERE t."projectId"=p_project AND t."contractId"=draft."contractId"
        AND t."takeoverStatus"='confirmed' AND t."historicalBalanceConfirmedAt" IS NOT NULL;
    IF source_count>1 THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_SUBMIT_LEGACY' USING ERRCODE='23514'; END IF;
    SELECT coalesce(sum(s."amountCents"),0)+historical_cents,
      coalesce(sum(s."payableAmountCents"),0)+historical_payable_cents
      INTO legacy_cents,legacy_payable_cents
      FROM public."Settlement" s WHERE s."projectId"=p_project AND s."contractId"=draft."contractId"
      AND s.status IN ('effective','partially_paid','paid') AND s."sourceTakeoverId" IS NULL AND s."sourceType"<>'historical_takeover';
  ELSE
    IF draft."contractKind"='outside_fact' THEN
      PERFORM FROM public."ProjectAffiliateContractFact" c WHERE c."projectId"=p_project AND c."ledgerId"=draft."contractId"
        AND c."entryKind"='original' AND c.status='confirmed' AND c."contractType"<>'general_direct_payment' FOR SHARE OF c;
      IF NOT FOUND THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_SUBMIT_CONTRACT' USING ERRCODE='P0002'; END IF;
      IF EXISTS (SELECT FROM public."ProjectAffiliateSettlementFact" s WHERE s."projectId"=p_project AND s."contractLedgerId"=draft."contractId"
        AND s.status='confirmed' AND s."affiliateCompanyContractId" IS NOT NULL)
      THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_SUBMIT_ALIAS' USING ERRCODE='23514'; END IF;
    ELSE
      PERFORM FROM public."ProjectAffiliateCompanyContract" c WHERE c.id=draft."contractId" AND c."projectId"=p_project AND c.status='confirmed' FOR SHARE OF c;
      IF NOT FOUND THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_SUBMIT_CONTRACT' USING ERRCODE='P0002'; END IF;
    END IF;
    SELECT coalesce(sum(CASE s."effectDirection" WHEN 'increase' THEN s."amountCents"::numeric WHEN 'decrease' THEN -s."amountCents"::numeric END),0),
      count(*) FILTER (WHERE NOT coalesce(s."effectDirection" IN ('increase','decrease'),false))
      INTO legacy_cents,source_count FROM public."ProjectAffiliateSettlementFact" s
      WHERE s."projectId"=p_project AND s.status='confirmed'
        AND ((draft."contractKind"='upward' AND s."affiliateCompanyContractId"=draft."contractId")
          OR (draft."contractKind"='outside_fact' AND s."contractLedgerId"=draft."contractId" AND s."affiliateCompanyContractId" IS NULL));
    IF source_count>0 THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_SUBMIT_LEGACY' USING ERRCODE='23514'; END IF;
    legacy_payable_cents := legacy_cents;
  END IF;

  SELECT count(*),jsonb_agg(jsonb_build_object('fileId',f.id,'originalName',f."originalName",'mimeType',f."mimeType") ORDER BY f.id)
    INTO attachment_count,attachments FROM (
      SELECT file.id,file."originalName",file."mimeType" FROM public."SignedContractSettlementAttachment" a
      JOIN public."FileObject" file ON file.id=a."fileId" AND file."storageStatus"='active' AND file."contentSha256"=a.sha256
      WHERE a."settlementId"=draft.id FOR SHARE OF a,file
    ) f;
  IF attachment_count=0 OR attachment_count<>(SELECT count(*) FROM public."SignedContractSettlementAttachment" a WHERE a."settlementId"=draft.id)
  THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_SUBMIT_FILE' USING ERRCODE='22023'; END IF;

  SELECT coalesce(sum(s."amountYuan") FILTER (WHERE s.state='confirmed'),0)+legacy_cents/100,
    coalesce(sum(s."amountYuan") FILTER (WHERE s.state='pending_review' AND s."amountYuan"<0),0),
    coalesce(sum(coalesce(s."payableAmountYuan",s."amountYuan"-coalesce(s."retentionWithheldYuan",0)+coalesce(s."retentionReleasedYuan",0))) FILTER (WHERE s.state='confirmed'),0)+legacy_payable_cents/100,
    coalesce(sum(coalesce(s."payableAmountYuan",s."amountYuan"-coalesce(s."retentionWithheldYuan",0)+coalesce(s."retentionReleasedYuan",0))) FILTER (WHERE s.state='pending_review' AND coalesce(s."payableAmountYuan",s."amountYuan"-coalesce(s."retentionWithheldYuan",0)+coalesce(s."retentionReleasedYuan",0))<0),0)
    INTO confirmed_yuan,pending_deductions,confirmed_payable_yuan,pending_payable_deductions
    FROM public."SignedContractSettlement" s WHERE s."projectId"=p_project AND s."contractKind"=draft."contractKind"
      AND s."contractId"=draft."contractId" AND s.state IN ('confirmed','pending_review') AND s.id<>draft.id;
  expected_yuan := confirmed_yuan+draft."amountYuan";
  expected_payable_yuan := confirmed_payable_yuan+draft_payable_yuan;
  IF expected_yuan<0 OR (draft."amountYuan"<0 AND expected_yuan+pending_deductions<0)
    OR (draft."contractKind"<>'upward' AND (draft."amountYuan"<0 OR coalesce(draft."retentionWithheldYuan",0)>0)
      AND (expected_payable_yuan<0 OR (draft_payable_yuan<0 AND expected_payable_yuan+pending_payable_deductions<0)))
  THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_SUBMIT_CAPACITY' USING ERRCODE='23514'; END IF;

  submitted_at := clock_timestamp() AT TIME ZONE 'UTC';
  UPDATE public."SignedContractSettlement" s SET state='pending_review',"submittedAt"=submitted_at,
    "reviewedAt"=NULL,"reviewedByUserId"=NULL,"reviewReason"=NULL,revision=s.revision+1,"updatedAt"=submitted_at
    WHERE s.id=draft.id RETURNING s.* INTO draft;
  INSERT INTO public."AuditLog"(id,"actorUserId",action,"businessType","businessId","createdAt")
    VALUES(gen_random_uuid()::text,p_actor,'settlement.signed_submitted','settlement',draft.id,submitted_at);
  RETURN to_jsonb(draft) || jsonb_build_object(
    'amountYuan',draft."amountYuan"::text,
    'grossAmountYuan',draft."grossAmountYuan"::text,
    'deductionAmountYuan',draft."deductionAmountYuan"::text,
    'retentionWithheldYuan',draft."retentionWithheldYuan"::text,
    'retentionReleasedYuan',draft."retentionReleasedYuan"::text,
    'payableAmountYuan',coalesce(draft."payableAmountYuan",draft."amountYuan"-draft."retentionWithheldYuan"+draft."retentionReleasedYuan")::text,
    'confirmationNo',draft."confirmationNo"::text,'attachments',attachments,
    'createdAt',to_char(draft."createdAt",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'updatedAt',to_char(draft."updatedAt",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'submittedAt',to_char(draft."submittedAt",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'canUpdate',false,'canReview',position_roles.director OR membership_roles.director,'selfReview',true,
    'confirmedYuan',round(confirmed_yuan,4)::text,'expectedYuan',round(expected_yuan,4)::text,
    'duplicateNumber',EXISTS (
      SELECT FROM public."SignedContractSettlement" original WHERE original.id<>draft.id
        AND original."projectId"=p_project AND original."contractKind"=draft."contractKind"
        AND original."contractId"=draft."contractId" AND original.number=draft.number
    )
  );
END;
$submit$;

REVOKE ALL ON FUNCTION public.jg_submit_signed_settlement_draft_v1(text,text,text,integer,text,text) FROM PUBLIC;

-- ============================================================================
-- 4.3 SignedContractSettlement: jg_review_signed_settlement_draft_v1 (9 params)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.jg_review_signed_settlement_draft_v1(
  p_project text, p_settlement text, p_actor text, p_revision integer, p_decision text, p_reason text,
  p_password_proven boolean, p_expiry text, p_proof text
)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $review$
DECLARE
  key_bytes bytea;
  payload bytea;
  now_seconds bigint := floor(extract(epoch FROM clock_timestamp()))::bigint;
  reviewed_at timestamp(3);
  credential text;
  locked_credential text;
  self_review boolean;
  frozen_source jsonb;
  confirmation_no bigint;
  counterparty_version text;
  draft public."SignedContractSettlement"%ROWTYPE;
  version record;
  historical record;
  source_count bigint;
  historical_cents numeric;
  historical_payable_cents numeric;
  legacy_cents numeric;
  legacy_payable_cents numeric;
  confirmed_yuan numeric;
  confirmed_payable_yuan numeric;
  has_prior_signed_retention boolean;
  draft_payable_yuan numeric;
  payable_delta_cents numeric;
  attachments jsonb;
  attachment_count bigint;
BEGIN
  IF current_setting('session_replication_role') <> 'origin'
    OR current_setting('transaction_isolation') <> 'read committed'
    OR NOT coalesce(p_expiry ~ '^[0-9]{10}$' AND p_proof ~ '^[0-9a-f]{64}$',false)
  THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_REVIEW_WITNESS' USING ERRCODE='42501'; END IF;
  IF p_expiry::bigint NOT BETWEEN now_seconds AND now_seconds+30
  THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_REVIEW_WITNESS' USING ERRCODE='42501'; END IF;
  IF NOT coalesce(p_decision IN ('confirm','return') AND p_revision>0,false)
    OR p_password_proven IS NULL OR (p_reason IS NOT NULL AND (btrim(p_reason)='' OR length(p_reason)>500))
  THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_REVIEW_INPUT' USING ERRCODE='22023'; END IF;
  IF p_decision='return' AND p_reason IS NULL
  THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_REVIEW_REASON' USING ERRCODE='22023'; END IF;

  IF p_password_proven THEN
    SELECT actor."passwordHash" INTO credential FROM public."User" actor WHERE actor.id=p_actor;
  END IF;
  SELECT "key" INTO key_bytes FROM public.jg_signed_settlement_draft_witness_key WHERE singleton;
  SELECT convert_to(string_agg(coalesce(encode(convert_to(value,'UTF8'),'hex'),'-'),':' ORDER BY ordinal),'UTF8')
    INTO payload
    FROM unnest(ARRAY[
      'signed_settlement_draft_review_v1',current_database()::text,session_user::text,
      pg_current_xact_id()::text,pg_backend_pid()::text,p_expiry,p_project,p_settlement,p_actor,p_revision::text,
      p_decision,p_reason,CASE WHEN p_password_proven THEN 'proven' ELSE 'none' END,credential
    ]) WITH ORDINALITY fields(value,ordinal);
  IF key_bytes IS NULL THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_REVIEW_UNAVAILABLE' USING ERRCODE='42501'; END IF;
  IF encode(public.hmac(payload,key_bytes,'sha256'),'hex') IS DISTINCT FROM p_proof THEN
    IF p_password_proven THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_REVIEW_CREDENTIAL' USING ERRCODE='23514'; END IF;
    RAISE EXCEPTION 'SIGNED_SETTLEMENT_REVIEW_WITNESS' USING ERRCODE='42501';
  END IF;

  SELECT CASE WHEN p_password_proven THEN actor."passwordHash" ELSE NULL END INTO locked_credential
    FROM public."Project" p JOIN public."User" actor ON actor.id=p_actor AND actor."isActive"
    WHERE p.id=p_project AND p."isActive" FOR SHARE OF p,actor;
  IF NOT FOUND THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_REVIEW_DENIED' USING ERRCODE='42501'; END IF;
  IF p_password_proven AND locked_credential IS DISTINCT FROM credential
  THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_REVIEW_CREDENTIAL' USING ERRCODE='23514'; END IF;
  IF NOT (EXISTS (
    SELECT FROM public."UserPosition" up JOIN public."Position" pos ON pos.id=up."positionId"
    WHERE up."userId"=p_actor AND (up."projectId" IS NULL OR up."projectId"=p_project)
      AND pos.key='contract_director' FOR SHARE OF up,pos
  ) OR EXISTS (
    SELECT FROM public."ProjectMember" m
    WHERE m."projectId"=p_project AND m."userId"=p_actor AND m."positionKey"='contract_director' FOR SHARE OF m
  )) THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_REVIEW_DENIED' USING ERRCODE='42501'; END IF;

  SELECT s.* INTO draft FROM public."SignedContractSettlement" s WHERE s.id=p_settlement AND s."projectId"=p_project;
  IF NOT FOUND THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_REVIEW_MISSING' USING ERRCODE='P0002'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('signed-settlement:'||draft."contractKind"||':'||draft."contractId",0));
  SELECT s.* INTO draft FROM public."SignedContractSettlement" s
    WHERE s.id=p_settlement AND s."projectId"=p_project FOR UPDATE OF s;
  IF NOT FOUND THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_REVIEW_MISSING' USING ERRCODE='P0002'; END IF;
  IF draft.state<>'pending_review' OR draft.revision<>p_revision
  THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_REVIEW_CONFLICT' USING ERRCODE='23514'; END IF;
  self_review := draft."ownerUserId"=p_actor;
  IF self_review AND (p_reason IS NULL OR NOT p_password_proven OR credential IS NULL)
  THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_REVIEW_SELF' USING ERRCODE='22023'; END IF;
  IF p_decision='confirm' AND (draft.number IS NULL OR btrim(draft.number)='' OR draft."amountYuan" IS NULL OR draft."amountYuan"=0)
  THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_REVIEW_REQUIRED' USING ERRCODE='22023'; END IF;

  IF p_decision='confirm' THEN
    IF coalesce(draft."deductionAmountYuan",0)<0
      OR coalesce(draft."retentionWithheldYuan",0)<0
      OR coalesce(draft."retentionReleasedYuan",0)<0
      OR coalesce(draft."retentionReleasedYuan",0)>coalesce(draft."retentionWithheldYuan",0)
      OR (draft."grossAmountYuan" IS NOT NULL AND draft."grossAmountYuan"-coalesce(draft."deductionAmountYuan",0)<>draft."amountYuan")
      OR (draft."amountYuan"<0 AND (coalesce(draft."deductionAmountYuan",0)<>0 OR coalesce(draft."retentionWithheldYuan",0)<>0 OR draft."grossAmountYuan" IS NOT NULL))
      OR (draft."contractKind"='upward' AND coalesce(draft."retentionWithheldYuan",0)<>0)
      OR (draft."amountYuan">0 AND coalesce(draft."retentionWithheldYuan",0)>draft."amountYuan")
    THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_REVIEW_REQUIRED' USING ERRCODE='22023'; END IF;
    draft_payable_yuan := draft."amountYuan"-coalesce(draft."retentionWithheldYuan",0)+coalesce(draft."retentionReleasedYuan",0);
  END IF;

  SELECT h.kind, h.source INTO historical FROM public.jg_historical_signed_settlement_source_v1(p_project, draft."contractId") h;
  IF FOUND THEN
    IF historical.kind IS DISTINCT FROM draft."contractKind" OR historical.source IS NULL THEN
      RAISE EXCEPTION 'SIGNED_SETTLEMENT_REVIEW_CONTRACT' USING ERRCODE='P0002';
    END IF;
    PERFORM FROM public."Contract" c JOIN public."ContractVersion" v ON v."contractId"=c.id
      AND v.id=historical.source->>'sourceRecordId' AND v.status='effective'
      WHERE c.id=draft."contractId" AND c."projectId"=p_project AND c."voidedAt" IS NULL FOR SHARE OF c,v;
    IF NOT FOUND THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_REVIEW_CONTRACT' USING ERRCODE='P0002'; END IF;
  END IF;

  IF historical.source IS NOT NULL OR draft."contractKind"='downstream' THEN
    IF historical.source IS NULL THEN
    SELECT v.id,v."versionNo",c.name,c.counterparty,c."contractTypeKey",v."settlementMode",v."signingSubjectType",v."companyEntityIdSnapshot",
      v."companyEntityVersionId",v."affiliateAssignmentId",v."affiliateBusinessPartyVersionId",v."affiliateNameSnapshot",
      v."companyEntityNameSnapshot" INTO version
      FROM public."ContractVersion" v
      JOIN public."Contract" c ON c.id=v."contractId" AND c."projectId"=p_project AND c."voidedAt" IS NULL
      WHERE c.id=draft."contractId" AND v.status='effective' ORDER BY v."versionNo" DESC LIMIT 1 FOR SHARE OF v,c;
    IF NOT FOUND OR version."settlementMode"='direct_payment' OR version."contractTypeKey"='general_direct_payment' OR NOT coalesce(
      (version."signingSubjectType"='our_company' AND (nullif(version."companyEntityIdSnapshot",'') IS NOT NULL OR nullif(version."companyEntityVersionId",'') IS NOT NULL))
      OR (version."signingSubjectType"='affiliate' AND nullif(version."affiliateAssignmentId",'') IS NOT NULL AND nullif(version."affiliateBusinessPartyVersionId",'') IS NOT NULL),false)
    THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_REVIEW_CONTRACT' USING ERRCODE='P0002'; END IF;
    END IF;

    IF p_decision='confirm' THEN
      IF historical.source IS NOT NULL THEN
        frozen_source := historical.source;
      ELSE
      SELECT party."businessPartyVersionId" INTO counterparty_version FROM public."ContractPartySnapshot" party
        WHERE party."contractVersionId"=version.id AND party."roleKey"='party_b'
        ORDER BY party."displayOrder" LIMIT 1 FOR SHARE OF party;
      frozen_source := jsonb_build_object(
        'relationship',CASE WHEN version."signingSubjectType"='affiliate' THEN 'outside' ELSE 'inside' END,
        'sourceRecordId',version.id,'sourceVersion',version."versionNo",'contractTypeKey',version."contractTypeKey",
        'name',version.name,'signingParty',CASE WHEN version."signingSubjectType"='affiliate' THEN version."affiliateNameSnapshot" ELSE version."companyEntityNameSnapshot" END,
        'counterparty',version.counterparty,'payerKind',CASE WHEN version."signingSubjectType"='affiliate' THEN 'construction_enterprise' ELSE 'participating_company' END,
        'payerVersionId',CASE WHEN version."signingSubjectType"='affiliate' THEN version."affiliateBusinessPartyVersionId" ELSE version."companyEntityVersionId" END,
        'counterpartyKind','downstream_counterparty','counterpartyVersionId',counterparty_version,
        'companyEntityId',CASE WHEN version."signingSubjectType"='affiliate' THEN NULL ELSE version."companyEntityIdSnapshot" END,
        'affiliateAssignmentId',version."affiliateAssignmentId",'affiliateBusinessPartyVersionId',version."affiliateBusinessPartyVersionId"
      );
      END IF;
      SELECT count(*),
        coalesce(sum(t."historicalSettledCents"),0),
        coalesce(sum(t."historicalSettledCents"-greatest(t."historicalRetentionWithheldCents"-t."historicalRetentionReleasedCents",0)),0)
        INTO source_count,historical_cents,historical_payable_cents
        FROM public."ContractTakeover" t WHERE t."projectId"=p_project AND t."contractId"=draft."contractId"
          AND t."takeoverStatus"='confirmed' AND t."historicalBalanceConfirmedAt" IS NOT NULL;
      IF source_count>1 THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_REVIEW_LEGACY' USING ERRCODE='23514'; END IF;
      SELECT coalesce(sum(s."amountCents"),0)+historical_cents,
        coalesce(sum(s."payableAmountCents"),0)+historical_payable_cents
        INTO legacy_cents,legacy_payable_cents
        FROM public."Settlement" s WHERE s."projectId"=p_project AND s."contractId"=draft."contractId"
        AND s.status IN ('effective','partially_paid','paid') AND s."sourceTakeoverId" IS NULL AND s."sourceType"<>'historical_takeover';
    END IF;
  ELSE
    IF draft."contractKind"='outside_fact' THEN
      SELECT jsonb_build_object(
        'relationship','outside','sourceRecordId',c.id,'sourceVersion',c."documentVersion",'contractTypeKey',c."contractType",
        'name',c."externalContractReference",'signingParty',c."affiliateNameSnapshot",'counterparty',c."counterpartyName",
        'payerKind','construction_enterprise','payerVersionId',c."affiliateBusinessPartyVersionId",
        'counterpartyKind','downstream_counterparty','counterpartyVersionId',c."counterpartyVersionId",'companyEntityId',NULL,
        'affiliateAssignmentId',c."affiliateAssignmentId",'affiliateBusinessPartyVersionId',c."affiliateBusinessPartyVersionId"
      ) INTO frozen_source FROM public."ProjectAffiliateContractFact" c
        WHERE c."projectId"=p_project AND c."ledgerId"=draft."contractId" AND c."entryKind"='original' AND c.status='confirmed' AND c."contractType"<>'general_direct_payment'
        LIMIT 1 FOR SHARE OF c;
      IF NOT FOUND THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_REVIEW_CONTRACT' USING ERRCODE='P0002'; END IF;
      IF EXISTS (SELECT FROM public."ProjectAffiliateSettlementFact" s WHERE s."projectId"=p_project AND s."contractLedgerId"=draft."contractId"
        AND s.status='confirmed' AND s."affiliateCompanyContractId" IS NOT NULL)
      THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_REVIEW_ALIAS' USING ERRCODE='23514'; END IF;
    ELSE
      SELECT jsonb_build_object(
        'relationship','upward','sourceRecordId',c.id,'sourceVersion',c."documentVersion",'contractTypeKey',c."contractType",
        'name',c."contractName",'signingParty',c."affiliateNameSnapshot",'counterparty',c."companyEntityNameSnapshot",
        'payerKind','construction_enterprise','payerVersionId',c."affiliateBusinessPartyVersionId",
        'counterpartyKind','participating_company','counterpartyVersionId',c."companyEntityVersionId",'companyEntityId',c."companyEntityId",
        'affiliateAssignmentId',c."affiliateAssignmentId",'affiliateBusinessPartyVersionId',c."affiliateBusinessPartyVersionId"
      ) INTO frozen_source FROM public."ProjectAffiliateCompanyContract" c
        WHERE c.id=draft."contractId" AND c."projectId"=p_project AND c.status='confirmed' FOR SHARE OF c;
      IF NOT FOUND THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_REVIEW_CONTRACT' USING ERRCODE='P0002'; END IF;
    END IF;
    IF p_decision='confirm' THEN
      SELECT coalesce(sum(CASE s."effectDirection" WHEN 'increase' THEN s."amountCents"::numeric WHEN 'decrease' THEN -s."amountCents"::numeric END),0),
        count(*) FILTER (WHERE NOT coalesce(s."effectDirection" IN ('increase','decrease'),false))
        INTO legacy_cents,source_count FROM public."ProjectAffiliateSettlementFact" s
        WHERE s."projectId"=p_project AND s.status='confirmed'
          AND ((draft."contractKind"='upward' AND s."affiliateCompanyContractId"=draft."contractId")
            OR (draft."contractKind"='outside_fact' AND s."contractLedgerId"=draft."contractId" AND s."affiliateCompanyContractId" IS NULL));
      IF source_count>0 THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_REVIEW_LEGACY' USING ERRCODE='23514'; END IF;
      legacy_payable_cents := legacy_cents;
    END IF;
  END IF;

  SELECT count(*),coalesce(jsonb_agg(jsonb_build_object('fileId',f.id,'originalName',f."originalName",'mimeType',f."mimeType") ORDER BY f.id),'[]'::jsonb)
    INTO attachment_count,attachments FROM (
      SELECT file.id,file."originalName",file."mimeType" FROM public."SignedContractSettlementAttachment" a
      JOIN public."FileObject" file ON file.id=a."fileId"
      WHERE a."settlementId"=draft.id AND (p_decision='return' OR (file."storageStatus"='active' AND file."contentSha256"=a.sha256))
      FOR SHARE OF a,file
    ) f;
  IF p_decision='confirm' THEN
    IF attachment_count=0 OR attachment_count<>(SELECT count(*) FROM public."SignedContractSettlementAttachment" a WHERE a."settlementId"=draft.id)
    THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_REVIEW_FILE' USING ERRCODE='22023'; END IF;
    SELECT coalesce(sum(s."amountYuan"),0)+legacy_cents/100,
      coalesce(sum(coalesce(s."payableAmountYuan",s."amountYuan"-coalesce(s."retentionWithheldYuan",0)+coalesce(s."retentionReleasedYuan",0))),0)+legacy_payable_cents/100,
      coalesce(bool_or(coalesce(s."retentionWithheldYuan",0)<>0),false),
      coalesce(max(s."confirmationNo"),0)+1
      INTO confirmed_yuan,confirmed_payable_yuan,has_prior_signed_retention,confirmation_no
      FROM public."SignedContractSettlement" s
      WHERE s."projectId"=p_project AND s."contractKind"=draft."contractKind" AND s."contractId"=draft."contractId" AND s.state='confirmed';
    IF confirmed_yuan+draft."amountYuan"<0
      OR (draft."contractKind"<>'upward' AND (draft."amountYuan"<0 OR coalesce(draft."retentionWithheldYuan",0)>0)
        AND confirmed_payable_yuan+draft_payable_yuan<0)
    THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_REVIEW_CAPACITY' USING ERRCODE='23514'; END IF;

    IF trunc(draft."amountYuan", 2) <> draft."amountYuan"
      OR trunc(draft_payable_yuan, 2) <> draft_payable_yuan THEN
      IF confirmed_yuan < 0 THEN
        RAISE EXCEPTION 'SIGNED_SETTLEMENT_REVIEW_CAPACITY' USING ERRCODE = '23514';
      END IF;
      IF coalesce(draft."retentionWithheldYuan", 0) <> 0 OR has_prior_signed_retention THEN
        IF draft."contractKind" <> 'upward' AND (confirmed_payable_yuan < 0 OR confirmed_payable_yuan + draft_payable_yuan < 0) THEN
          RAISE EXCEPTION 'SIGNED_SETTLEMENT_REVIEW_CAPACITY' USING ERRCODE = '23514';
        END IF;
        payable_delta_cents := round((confirmed_payable_yuan + draft_payable_yuan) * 100) - round(confirmed_payable_yuan * 100);
        IF draft."contractKind" <> 'upward' AND abs(payable_delta_cents) >= 10000000000000000000000 THEN
          RAISE EXCEPTION 'SIGNED_SETTLEMENT_REVIEW_OPERATING_RANGE' USING ERRCODE = '22003';
        END IF;
        frozen_source := frozen_source || jsonb_build_object('operatingNumericFacts', jsonb_build_object(
          'protocolVersion', 2,
          'cumulativeBeforeYuan', round(confirmed_yuan, 4)::text,
          'cumulativeAfterYuan', round(confirmed_yuan + draft."amountYuan", 4)::text,
          'payableCumulativeBeforeYuan', round(confirmed_payable_yuan, 4)::text,
          'payableCumulativeAfterYuan', round(confirmed_payable_yuan + draft_payable_yuan, 4)::text,
          'payableDeltaCents', CASE WHEN draft."contractKind" = 'upward' THEN '0' ELSE payable_delta_cents::text END
        ));
      ELSE
        payable_delta_cents := round((confirmed_yuan + draft."amountYuan") * 100) - round(confirmed_yuan * 100);
        IF draft."contractKind" <> 'upward' AND abs(payable_delta_cents) >= 10000000000000000000000 THEN
          RAISE EXCEPTION 'SIGNED_SETTLEMENT_REVIEW_OPERATING_RANGE' USING ERRCODE = '22003';
        END IF;
        frozen_source := frozen_source || jsonb_build_object('operatingNumericFacts', jsonb_build_object(
          'protocolVersion', 2,
          'cumulativeBeforeYuan', round(confirmed_yuan, 4)::text,
          'cumulativeAfterYuan', round(confirmed_yuan + draft."amountYuan", 4)::text,
          'payableDeltaCents', CASE WHEN draft."contractKind" = 'upward' THEN '0' ELSE payable_delta_cents::text END
        ));
      END IF;
    END IF;
  END IF;

  reviewed_at := clock_timestamp() AT TIME ZONE 'UTC';
  UPDATE public."SignedContractSettlement" s SET state=CASE WHEN p_decision='confirm' THEN 'confirmed' ELSE 'returned' END,
    "reviewedAt"=reviewed_at,"reviewedByUserId"=p_actor,"reviewReason"=p_reason,
    "confirmationNo"=confirmation_no,"confirmedContractSource"=CASE WHEN p_decision='confirm' THEN frozen_source ELSE NULL END,
    "payableAmountYuan"=CASE WHEN p_decision='confirm' THEN draft_payable_yuan ELSE s."payableAmountYuan" END,
    revision=s.revision+1,"updatedAt"=reviewed_at
    WHERE s.id=draft.id RETURNING s.* INTO draft;
  INSERT INTO public."AuditLog"(id,"actorUserId",action,"businessType","businessId",metadata,"createdAt")
    VALUES(gen_random_uuid()::text,p_actor,CASE WHEN p_decision='confirm' THEN 'settlement.signed_confirmed' ELSE 'settlement.signed_returned' END,
      'settlement',draft.id,jsonb_build_object(
        'reason',p_reason,'selfReview',self_review,'amountYuan',draft."amountYuan"::text,
        'retentionWithheldYuan',draft."retentionWithheldYuan"::text,
        'payableAmountYuan',coalesce(draft."payableAmountYuan",draft."amountYuan"-draft."retentionWithheldYuan"+draft."retentionReleasedYuan")::text
      ),reviewed_at);
  RETURN to_jsonb(draft) || jsonb_build_object(
    'amountYuan',draft."amountYuan"::text,
    'grossAmountYuan',draft."grossAmountYuan"::text,
    'deductionAmountYuan',draft."deductionAmountYuan"::text,
    'retentionWithheldYuan',draft."retentionWithheldYuan"::text,
    'retentionReleasedYuan',draft."retentionReleasedYuan"::text,
    'payableAmountYuan',coalesce(draft."payableAmountYuan",draft."amountYuan"-draft."retentionWithheldYuan"+draft."retentionReleasedYuan")::text,
    'confirmationNo',draft."confirmationNo"::text,'attachments',attachments,
    'createdAt',to_char(draft."createdAt",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'updatedAt',to_char(draft."updatedAt",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'submittedAt',to_char(draft."submittedAt",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'reviewedAt',to_char(draft."reviewedAt",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'canUpdate',self_review AND p_decision='return','canReview',false,'selfReview',self_review
  );
END;
$review$;

REVOKE ALL ON FUNCTION public.jg_review_signed_settlement_draft_v1(text,text,text,integer,text,text,boolean,text,text) FROM PUBLIC;

-- ============================================================================
-- 4.4 OperatingFact Exact Signed-Settlement Validator Trigger Function
-- ============================================================================

CREATE OR REPLACE FUNCTION public.jg_validate_signed_settlement_exact_fact()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  source_row public."SignedContractSettlement"%ROWTYPE;
  source_contract jsonb;
  frozen jsonb;
  before_yuan numeric;
  after_yuan numeric;
  payable_before_yuan numeric;
  payable_after_yuan numeric;
  source_payable_yuan numeric;
  has_payable_series boolean;
  payable_cents numeric;
  expected_payable_cents numeric;
  debtor_id text;
BEGIN
  SELECT s.* INTO source_row FROM public."SignedContractSettlement" s
    WHERE s.id = NEW."sourceBusinessId" FOR SHARE OF s;
  source_contract := source_row."confirmedContractSource";
  frozen := source_contract->'operatingNumericFacts';

  IF NEW."numericProtocolVersion" = 1 THEN
    IF frozen IS NOT NULL OR NEW."sourceSnapshot" ? 'operatingNumericFacts'
    THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_EXACT_FACT_LEGACY' USING ERRCODE = '23514'; END IF;
    RETURN NEW;
  END IF;

  IF source_row.state IS DISTINCT FROM 'confirmed'
    OR jsonb_typeof(frozen) IS DISTINCT FROM 'object'
    OR frozen->'protocolVersion' IS DISTINCT FROM '2'::jsonb
    OR NEW."sourceSnapshot"->'operatingNumericFacts' IS DISTINCT FROM frozen
    OR NOT coalesce(jsonb_typeof(frozen->'cumulativeBeforeYuan') = 'string'
      AND jsonb_typeof(frozen->'cumulativeAfterYuan') = 'string'
      AND jsonb_typeof(frozen->'payableDeltaCents') = 'string'
      AND frozen->>'cumulativeBeforeYuan' ~ '^(0|[1-9][0-9]*)\.[0-9]{4}$'
      AND frozen->>'cumulativeAfterYuan' ~ '^(0|[1-9][0-9]*)\.[0-9]{4}$'
      AND frozen->>'payableDeltaCents' ~ '^(0|-?[1-9][0-9]*)$', false)
  THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_EXACT_FACT_SOURCE' USING ERRCODE = '23514'; END IF;

  source_payable_yuan := source_row."amountYuan"
    - coalesce(source_row."retentionWithheldYuan", 0)
    + coalesce(source_row."retentionReleasedYuan", 0);
  has_payable_series := (frozen ? 'payableCumulativeBeforeYuan')
    OR (frozen ? 'payableCumulativeAfterYuan')
    OR coalesce(source_row."retentionWithheldYuan", 0) <> 0;

  before_yuan := (frozen->>'cumulativeBeforeYuan')::numeric;
  after_yuan := (frozen->>'cumulativeAfterYuan')::numeric;
  payable_cents := (frozen->>'payableDeltaCents')::numeric;

  IF has_payable_series THEN
    IF NOT coalesce(jsonb_typeof(frozen->'payableCumulativeBeforeYuan') = 'string'
      AND jsonb_typeof(frozen->'payableCumulativeAfterYuan') = 'string'
      AND frozen->>'payableCumulativeBeforeYuan' ~ '^(0|[1-9][0-9]*)\.[0-9]{4}$'
      AND frozen->>'payableCumulativeAfterYuan' ~ '^(0|[1-9][0-9]*)\.[0-9]{4}$', false)
    THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_EXACT_FACT_SOURCE' USING ERRCODE = '23514'; END IF;
    payable_before_yuan := (frozen->>'payableCumulativeBeforeYuan')::numeric;
    payable_after_yuan := (frozen->>'payableCumulativeAfterYuan')::numeric;
    IF payable_after_yuan - payable_before_yuan IS DISTINCT FROM source_payable_yuan THEN
      RAISE EXCEPTION 'SIGNED_SETTLEMENT_EXACT_FACT_MISMATCH' USING ERRCODE = '23514';
    END IF;
    expected_payable_cents := CASE WHEN source_row."contractKind" = 'upward' THEN 0
      ELSE round(payable_after_yuan * 100) - round(payable_before_yuan * 100) END;
  ELSE
    expected_payable_cents := CASE WHEN source_row."contractKind" = 'upward' THEN 0
      ELSE round(after_yuan * 100) - round(before_yuan * 100) END;
  END IF;

  debtor_id := CASE source_contract->>'payerKind'
    WHEN 'construction_enterprise' THEN NEW."affiliateBusinessPartyVersionId"
    WHEN 'participating_company' THEN source_contract->>'payerVersionId' END;
  IF source_row."amountYuan" IS NULL OR source_row."amountYuan" = 'NaN'::numeric
    OR (trunc(source_row."amountYuan", 2) = source_row."amountYuan"
      AND trunc(source_payable_yuan, 2) = source_payable_yuan)
    OR after_yuan - before_yuan IS DISTINCT FROM source_row."amountYuan"
    OR payable_cents IS DISTINCT FROM expected_payable_cents
    OR abs(payable_cents) >= 10000000000000000000000
    OR NOT coalesce(
      (source_row."contractKind" = 'downstream' AND source_contract->>'relationship' IN ('inside','outside')
        AND source_contract->>'contractTypeKey' IN (
          'material_purchase','equipment_rental','labor_subcontract','professional_subcontract',
          'other','generic_contract','general_settlement'
        ))
      OR (source_row."contractKind" = 'outside_fact' AND source_contract->>'relationship' = 'outside')
      OR (source_row."contractKind" = 'upward' AND source_contract->>'relationship' = 'upward'), false)
    OR debtor_id IS NULL OR nullif(source_contract->>'counterpartyVersionId','') IS NULL
    OR NEW."projectId" IS DISTINCT FROM source_row."projectId"
    OR NEW."sourceVersion"::bigint IS DISTINCT FROM source_row."confirmationNo"
    OR NEW."sourceBusinessCode" IS DISTINCT FROM source_row.number
    OR NEW."confirmedAt" IS DISTINCT FROM source_row."reviewedAt"
    OR NEW."occurredAt" IS DISTINCT FROM source_row."reviewedAt"
    OR NEW."confirmedByUserId" IS DISTINCT FROM source_row."reviewedByUserId"
    OR NEW."amountYuan" IS DISTINCT FROM abs(source_row."amountYuan")
    OR NEW."idempotencyKey" IS DISTINCT FROM 'signed_contract_settlement:' || source_row.id
    OR NEW."operatingLevel" IS DISTINCT FROM (CASE WHEN source_row."contractKind" = 'upward' THEN 'participating_company' ELSE 'project' END)
    OR NEW."debtorSubjectKind" IS DISTINCT FROM source_contract->>'payerKind'
    OR NEW."debtorSubjectId" IS DISTINCT FROM debtor_id
    OR NEW."creditorSubjectKind" IS DISTINCT FROM (CASE WHEN source_row."contractKind" = 'upward' THEN 'participating_company' ELSE 'downstream_counterparty' END)
    OR NEW."creditorSubjectId" IS DISTINCT FROM source_contract->>'counterpartyVersionId'
    OR (source_contract->>'affiliateAssignmentId' IS NOT NULL
      AND NEW."affiliateAssignmentId" IS DISTINCT FROM source_contract->>'affiliateAssignmentId')
    OR (source_contract->>'affiliateBusinessPartyVersionId' IS NOT NULL
      AND NEW."affiliateBusinessPartyVersionId" IS DISTINCT FROM source_contract->>'affiliateBusinessPartyVersionId')
    OR NEW."sourceSnapshot"->>'formalStatus' IS DISTINCT FROM 'confirmed'
    OR NEW."sourceSnapshot"->>'settlementId' IS DISTINCT FROM source_row.id
    OR NEW."sourceSnapshot"->>'settlementNumber' IS DISTINCT FROM source_row.number
    OR NEW."sourceSnapshot"->>'contractKind' IS DISTINCT FROM source_row."contractKind"
    OR NEW."sourceSnapshot"->>'contractId' IS DISTINCT FROM source_row."contractId"
    OR NEW."sourceSnapshot"->>'contractVersionId' IS DISTINCT FROM source_contract->>'sourceRecordId'
    OR NEW."sourceSnapshot"->>'contractVersionNo' IS DISTINCT FROM source_contract->>'sourceVersion'
    OR NEW."sourceSnapshot"->>'contractTypeKey' IS DISTINCT FROM source_contract->>'contractTypeKey'
    OR NEW."sourceSnapshot"->>'relationship' IS DISTINCT FROM source_contract->>'relationship'
    OR NEW."sourceSnapshot"->>'signedAmountYuan' IS DISTINCT FROM source_row."amountYuan"::text
    OR NEW."sourceSnapshot"->'signedAmountYuan' IS DISTINCT FROM to_jsonb(source_row."amountYuan"::text)
  THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_EXACT_FACT_MISMATCH' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.jg_validate_signed_settlement_exact_fact() FROM PUBLIC;

-- ============================================================================
-- 4.5 SignedContractSettlement: jg_signed_settlement_confirmed_projection_v1 (7 params)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.jg_signed_settlement_confirmed_projection_v1(
  p_project text, p_actor text, p_kind text, p_contract text, p_view text, p_expiry text, p_proof text
)
RETURNS jsonb LANGUAGE plpgsql VOLATILE STRICT SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $projection$
DECLARE
  key_bytes bytea;
  historical record;
  payload bytea;
  now_seconds bigint := floor(extract(epoch FROM clock_timestamp()))::bigint;
  position_roles record;
  membership_roles record;
  can_read_attachments boolean;
  signed_yuan numeric;
  signed_retention_yuan numeric;
  signed_payable_yuan numeric;
  legacy_cents numeric;
  legacy_payable_cents numeric;
  legacy_retention_cents numeric;
  historical_cents numeric;
  historical_retention_net_cents numeric;
  source_count bigint;
  visible_rows jsonb;
BEGIN
  IF current_setting('session_replication_role')<>'origin'
    OR p_expiry !~ '^[0-9]{10}$' OR p_proof !~ '^[0-9a-f]{64}$'
  THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_PROJECTION_WITNESS' USING ERRCODE='42501'; END IF;
  IF p_view NOT IN ('overview','payment') OR p_kind NOT IN ('downstream','outside_fact','upward')
  THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_PROJECTION_INPUT' USING ERRCODE='22023'; END IF;
  IF p_expiry::bigint NOT BETWEEN now_seconds AND now_seconds+30
  THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_PROJECTION_WITNESS' USING ERRCODE='42501'; END IF;
  SELECT "key" INTO key_bytes FROM public.jg_signed_settlement_attachment_witness_key WHERE singleton;
  SELECT convert_to(string_agg(encode(convert_to(value,'UTF8'),'hex'),':' ORDER BY ordinal),'UTF8')
    INTO payload
    FROM unnest(ARRAY[
      'signed_settlement_confirmed_projection_v1',current_database()::text,session_user::text,
      pg_current_xact_id()::text,pg_backend_pid()::text,p_expiry,p_project,p_actor,p_kind,p_contract,p_view
    ]) WITH ORDINALITY fields(value,ordinal);
  IF key_bytes IS NULL OR encode(public.hmac(payload,key_bytes,'sha256'),'hex') IS DISTINCT FROM p_proof
  THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_PROJECTION_WITNESS' USING ERRCODE='42501'; END IF;

  PERFORM FROM public."User" actor WHERE actor.id=p_actor AND actor."isActive" FOR SHARE OF actor;
  IF NOT FOUND THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_PROJECTION_DENIED' USING ERRCODE='42501'; END IF;
  SELECT count(*) AS allowed,coalesce(bool_or(scoped.role IN ('contract_director','contract_staff')),false) AS contract_role INTO position_roles
    FROM (
      SELECT pos.key AS role FROM public."UserPosition" up JOIN public."Position" pos ON pos.id=up."positionId"
      WHERE up."userId"=p_actor AND (up."projectId" IS NULL OR up."projectId"=p_project)
        AND (pos.key IN ('contract_staff','contract_director')
          OR (p_view='payment' AND (
            (up."projectId"=p_project AND pos.key='project_manager')
            OR pos.key IN ('comprehensive_director','comprehensive_staff')
          ))) FOR SHARE OF up,pos
    ) scoped;
  SELECT count(*) AS allowed,coalesce(bool_or(scoped.role IN ('contract_director','contract_staff')),false) AS contract_role INTO membership_roles
    FROM (
      SELECT m."positionKey" AS role FROM public."ProjectMember" m
      WHERE m."projectId"=p_project AND m."userId"=p_actor AND (m."positionKey" IN ('contract_staff','contract_director')
          OR (p_view='payment' AND m."positionKey" IN ('project_manager','comprehensive_director','comprehensive_staff'))) FOR SHARE OF m
    ) scoped;
  IF position_roles.allowed+membership_roles.allowed=0
  THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_PROJECTION_DENIED' USING ERRCODE='42501'; END IF;
  PERFORM FROM public."Project" p WHERE p.id=p_project AND p."isActive" FOR SHARE OF p;
  IF NOT FOUND THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_PROJECTION_PROJECT' USING ERRCODE='P0002'; END IF;
  can_read_attachments := position_roles.contract_role OR membership_roles.contract_role;

  SELECT h.kind, h.source INTO historical FROM public.jg_historical_signed_settlement_source_v1(p_project, p_contract) h;
  IF FOUND AND (historical.kind<>p_kind OR historical.source IS NULL) THEN
    RAISE EXCEPTION 'SIGNED_SETTLEMENT_PROJECTION_LEGACY' USING ERRCODE='23514';
  END IF;
  IF historical.source IS NOT NULL OR p_kind='downstream' THEN
    SELECT count(*),
      coalesce(sum(t."historicalSettledCents"),0),
      coalesce(sum(greatest(t."historicalRetentionWithheldCents"-t."historicalRetentionReleasedCents",0)),0)
      INTO source_count,historical_cents,historical_retention_net_cents
      FROM public."ContractTakeover" t WHERE t."projectId"=p_project AND t."contractId"=p_contract
        AND t."takeoverStatus"='confirmed' AND t."historicalBalanceConfirmedAt" IS NOT NULL;
    IF source_count>1 THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_PROJECTION_LEGACY' USING ERRCODE='23514'; END IF;
    SELECT coalesce(sum(s."amountCents"),0)+historical_cents,
      coalesce(sum(s."payableAmountCents"),0)+(historical_cents-historical_retention_net_cents)
      INTO legacy_cents,legacy_payable_cents
      FROM public."Settlement" s WHERE s."projectId"=p_project AND s."contractId"=p_contract
        AND s.status IN ('effective','partially_paid','paid') AND s."sourceTakeoverId" IS NULL AND s."sourceType"<>'historical_takeover';
    legacy_retention_cents := legacy_cents - legacy_payable_cents;
  ELSE
    SELECT coalesce(sum(CASE s."effectDirection" WHEN 'increase' THEN s."amountCents"::numeric WHEN 'decrease' THEN -s."amountCents"::numeric END),0),
      count(*) FILTER (WHERE NOT coalesce(s."effectDirection" IN ('increase','decrease'),false))
      INTO legacy_cents,source_count FROM public."ProjectAffiliateSettlementFact" s
      WHERE s."projectId"=p_project AND s.status='confirmed'
        AND ((p_kind='upward' AND s."affiliateCompanyContractId"=p_contract)
          OR (p_kind='outside_fact' AND s."contractLedgerId"=p_contract AND s."affiliateCompanyContractId" IS NULL));
    IF source_count>0 THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_PROJECTION_LEGACY' USING ERRCODE='23514'; END IF;
    legacy_payable_cents := legacy_cents;
    legacy_retention_cents := 0;
  END IF;

  SELECT coalesce(sum(s."amountYuan"),0),
    coalesce(sum(coalesce(s."retentionWithheldYuan",0)-coalesce(s."retentionReleasedYuan",0)),0),
    coalesce(sum(coalesce(s."payableAmountYuan",s."amountYuan"-coalesce(s."retentionWithheldYuan",0)+coalesce(s."retentionReleasedYuan",0))),0)
    INTO signed_yuan,signed_retention_yuan,signed_payable_yuan
    FROM public."SignedContractSettlement" s
    WHERE s."projectId"=p_project AND s."contractKind"=p_kind AND s."contractId"=p_contract AND s.state='confirmed';
  visible_rows := '[]'::jsonb;
  IF p_view='payment' THEN
    IF EXISTS (SELECT FROM public."SignedContractSettlement" s
      WHERE s."projectId"=p_project AND s."contractKind"=p_kind AND s."contractId"=p_contract AND s.state='confirmed'
        AND (s.number IS NULL OR s."amountYuan" IS NULL OR s."reviewedAt" IS NULL OR s."confirmationNo" IS NULL))
    THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_PROJECTION_RECORD' USING ERRCODE='23514'; END IF;
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'id',s.id,'number',s.number,'amountYuan',s."amountYuan"::text,
      'settlementCategory',s."settlementCategory",
      'grossAmountYuan',s."grossAmountYuan"::text,
      'deductionAmountYuan',s."deductionAmountYuan"::text,
      'retentionWithheldYuan',s."retentionWithheldYuan"::text,
      'retentionReleasedYuan',s."retentionReleasedYuan"::text,
      'payableAmountYuan',coalesce(s."payableAmountYuan",s."amountYuan"-s."retentionWithheldYuan"+s."retentionReleasedYuan")::text,
      'accountingNote',s."accountingNote",
      'confirmationNo',s."confirmationNo"::text,
      'confirmedAt',to_char(s."reviewedAt",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'attachmentFileIds',CASE WHEN can_read_attachments THEN (
        SELECT coalesce(jsonb_agg(a."fileId" ORDER BY a."fileId"),'[]'::jsonb)
        FROM public."SignedContractSettlementAttachment" a WHERE a."settlementId"=s.id
      ) ELSE '[]'::jsonb END
    )),'[]'::jsonb) INTO visible_rows FROM public."SignedContractSettlement" s
    WHERE s."projectId"=p_project AND s."contractKind"=p_kind AND s."contractId"=p_contract AND s.state='confirmed';
  END IF;
  RETURN jsonb_build_object(
    'confirmedYuan',round(signed_yuan+legacy_cents/100,4)::text,
    'retentionWithheldYuan',round(signed_retention_yuan+legacy_retention_cents/100,4)::text,
    'payableYuan',round(signed_payable_yuan+legacy_payable_cents/100,4)::text,
    'canReadSignedAttachments',can_read_attachments,
    'rows',visible_rows
  );
END;
$projection$;

REVOKE ALL ON FUNCTION public.jg_signed_settlement_confirmed_projection_v1(text,text,text,text,text,text,text) FROM PUBLIC;

-- ============================================================================
-- 4.6 SignedContractSettlement: jg_list_signed_settlements_v1 (4 params)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.jg_list_signed_settlements_v1(
  p_project text, p_actor text, p_expiry text, p_proof text
)
RETURNS jsonb LANGUAGE plpgsql VOLATILE STRICT SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $list$
DECLARE
  key_bytes bytea;
  payload bytea;
  now_seconds bigint := floor(extract(epoch FROM clock_timestamp()))::bigint;
  position_roles record;
  membership_roles record;
  director boolean;
  visible_rows jsonb;
BEGIN
  IF current_setting('session_replication_role')<>'origin'
    OR p_expiry !~ '^[0-9]{10}$' OR p_proof !~ '^[0-9a-f]{64}$'
  THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_LIST_WITNESS' USING ERRCODE='42501'; END IF;
  IF p_expiry::bigint NOT BETWEEN now_seconds AND now_seconds+30
  THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_LIST_WITNESS' USING ERRCODE='42501'; END IF;
  SELECT "key" INTO key_bytes FROM public.jg_signed_settlement_attachment_witness_key WHERE singleton;
  SELECT convert_to(string_agg(encode(convert_to(value,'UTF8'),'hex'),':' ORDER BY ordinal),'UTF8')
    INTO payload
    FROM unnest(ARRAY[
      'signed_settlement_list_v1',current_database()::text,session_user::text,
      pg_current_xact_id()::text,pg_backend_pid()::text,p_expiry,p_project,p_actor
    ]) WITH ORDINALITY fields(value,ordinal);
  IF key_bytes IS NULL OR encode(public.hmac(payload,key_bytes,'sha256'),'hex') IS DISTINCT FROM p_proof
  THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_LIST_WITNESS' USING ERRCODE='42501'; END IF;

  PERFORM FROM public."User" actor WHERE actor.id=p_actor AND actor."isActive" FOR SHARE OF actor;
  IF NOT FOUND THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_LIST_DENIED' USING ERRCODE='42501'; END IF;
  SELECT count(*) AS allowed,coalesce(bool_or(scoped.role='contract_director'),false) AS director INTO position_roles
    FROM (
      SELECT pos.key AS role FROM public."UserPosition" up JOIN public."Position" pos ON pos.id=up."positionId"
      WHERE up."userId"=p_actor AND (up."projectId" IS NULL OR up."projectId"=p_project)
        AND pos.key IN ('contract_staff','contract_director') FOR SHARE OF up,pos
    ) scoped;
  SELECT count(*) AS allowed,coalesce(bool_or(scoped.role='contract_director'),false) AS director INTO membership_roles
    FROM (
      SELECT m."positionKey" AS role FROM public."ProjectMember" m
      WHERE m."projectId"=p_project AND m."userId"=p_actor AND m."positionKey" IN ('contract_staff','contract_director') FOR SHARE OF m
    ) scoped;
  IF position_roles.allowed+membership_roles.allowed=0
  THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_LIST_DENIED' USING ERRCODE='42501'; END IF;
  PERFORM FROM public."Project" p WHERE p.id=p_project AND p."isActive" FOR SHARE OF p;
  IF NOT FOUND THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_LIST_PROJECT' USING ERRCODE='P0002'; END IF;
  director := position_roles.director OR membership_roles.director;

  SELECT coalesce(jsonb_agg(to_jsonb(s) || jsonb_build_object(
      'amountYuan',s."amountYuan"::text,
      'settlementCategory',s."settlementCategory",
      'grossAmountYuan',s."grossAmountYuan"::text,
      'deductionAmountYuan',s."deductionAmountYuan"::text,
      'retentionWithheldYuan',s."retentionWithheldYuan"::text,
      'retentionReleasedYuan',s."retentionReleasedYuan"::text,
      'payableAmountYuan',coalesce(s."payableAmountYuan",s."amountYuan"-s."retentionWithheldYuan"+s."retentionReleasedYuan")::text,
      'accountingNote',s."accountingNote",
      'confirmationNo',s."confirmationNo"::text,
      'createdAt',to_char(s."createdAt",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'updatedAt',to_char(s."updatedAt",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'submittedAt',to_char(s."submittedAt",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'reviewedAt',to_char(s."reviewedAt",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'canUpdate',s."ownerUserId"=p_actor AND s.state IN ('draft','returned'),
      'canReview',director AND s.state='pending_review',
      'selfReview',s."ownerUserId"=p_actor,
      'attachments',(SELECT coalesce(jsonb_agg(jsonb_build_object(
        'fileId',file.id,'originalName',file."originalName",'mimeType',file."mimeType"
      ) ORDER BY file.id),'[]'::jsonb)
        FROM public."SignedContractSettlementAttachment" a JOIN public."FileObject" file ON file.id=a."fileId"
        WHERE a."settlementId"=s.id)
    ) ORDER BY s."createdAt" DESC,s.id DESC),'[]'::jsonb)
    INTO visible_rows FROM public."SignedContractSettlement" s
    WHERE s."projectId"=p_project AND (director OR s."ownerUserId"=p_actor OR s.state='confirmed');
  RETURN visible_rows;
END;
$list$;

REVOKE ALL ON FUNCTION public.jg_list_signed_settlements_v1(text,text,text,text) FROM PUBLIC;

-- ============================================================================
-- 4.7 SignedContractSettlement: jg_read_signed_settlement_relationship_ledger_v1 (5 params)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.jg_read_signed_settlement_relationship_ledger_v1(
  p_projects text, p_actor text, p_cutoff text, p_expiry text, p_proof text
)
RETURNS jsonb LANGUAGE plpgsql VOLATILE STRICT SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $ledger$
DECLARE
  key_bytes bytea;
  payload bytea;
  now_seconds bigint := floor(extract(epoch FROM clock_timestamp()))::bigint;
  cutoff timestamp without time zone;
  projects jsonb;
  rows jsonb;
BEGIN
  IF current_setting('session_replication_role') <> 'origin'
    OR p_expiry !~ '^[0-9]{10}$' OR p_proof !~ '^[0-9a-f]{64}$'
    OR p_cutoff !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$'
  THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_LEDGER_WITNESS' USING ERRCODE='42501'; END IF;
  IF p_expiry::bigint NOT BETWEEN now_seconds AND now_seconds+30
  THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_LEDGER_WITNESS' USING ERRCODE='42501'; END IF;

  SELECT "key" INTO key_bytes FROM public.jg_signed_settlement_attachment_witness_key WHERE singleton;
  SELECT convert_to(string_agg(encode(convert_to(value,'UTF8'),'hex'),':' ORDER BY ordinal),'UTF8')
    INTO payload
    FROM unnest(ARRAY[
      'signed_settlement_relationship_ledger_v1',current_database()::text,session_user::text,
      pg_current_xact_id()::text,pg_backend_pid()::text,p_expiry,p_projects,p_actor,p_cutoff
    ]) WITH ORDINALITY fields(value,ordinal);
  IF key_bytes IS NULL OR encode(public.hmac(payload,key_bytes,'sha256'),'hex') IS DISTINCT FROM p_proof
  THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_LEDGER_WITNESS' USING ERRCODE='42501'; END IF;

  PERFORM FROM public."User" u WHERE u.id=p_actor AND u."isActive";
  IF NOT FOUND THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_LEDGER_ACTOR' USING ERRCODE='42501'; END IF;
  cutoff := p_cutoff::timestamptz AT TIME ZONE 'UTC';
  projects := p_projects::jsonb;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id',s.id,'projectId',s."projectId",'contractKind',s."contractKind",'number',s.number,
    'amountYuan',s."amountYuan"::text,
    'settlementCategory',s."settlementCategory",
    'grossAmountYuan',s."grossAmountYuan"::text,
    'deductionAmountYuan',s."deductionAmountYuan"::text,
    'retentionWithheldYuan',s."retentionWithheldYuan"::text,
    'retentionReleasedYuan',s."retentionReleasedYuan"::text,
    'payableAmountYuan',coalesce(s."payableAmountYuan",s."amountYuan"-s."retentionWithheldYuan"+s."retentionReleasedYuan")::text,
    'accountingNote',s."accountingNote",
    'reviewedAt',to_char(s."reviewedAt",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'confirmedContractSource',s."confirmedContractSource"
  )),'[]'::jsonb) INTO rows
  FROM (
    SELECT f.id,f."projectId",f."contractKind",f.number,f."amountYuan",
      f."settlementCategory",f."grossAmountYuan",f."deductionAmountYuan",
      f."retentionWithheldYuan",f."retentionReleasedYuan",f."payableAmountYuan",f."accountingNote",
      f."reviewedAt",f."confirmedContractSource"
    FROM public."SignedContractSettlement" f
    WHERE f.state='confirmed' AND f."reviewedAt" <= cutoff
      AND f."projectId" IN (SELECT jsonb_array_elements_text(projects))
      AND EXISTS (SELECT FROM public."Project" p WHERE p.id=f."projectId" AND p."isActive")
    LIMIT 10001
  ) s;
  RETURN rows;
END;
$ledger$;

REVOKE ALL ON FUNCTION public.jg_read_signed_settlement_relationship_ledger_v1(text,text,text,text,text) FROM PUBLIC;

-- ============================================================================
-- 5. Least-Privilege Grants & Assertions (NO PUBLIC, NO DELETE, NO WITH GRANT OPTION)
-- ============================================================================

REVOKE ALL ON TABLE public."ContractInvoiceReceipt" FROM PUBLIC;

DO $wave2_acl$
DECLARE
  acl RECORD;
  runtime_oid oid;
  fn_sig text;
BEGIN
  FOR acl IN
    SELECT DISTINCT grantee, table_name
    FROM information_schema.role_table_grants
    WHERE table_schema = 'public'
      AND table_name = 'ContractInvoiceReceipt'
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
    GRANT SELECT, INSERT, UPDATE ON TABLE public."ContractInvoiceReceipt" TO jiangkong_runtime;

    IF NOT has_table_privilege(runtime_oid, 'public."ContractInvoiceReceipt"', 'SELECT')
      OR NOT has_table_privilege(runtime_oid, 'public."ContractInvoiceReceipt"', 'INSERT')
      OR NOT has_table_privilege(runtime_oid, 'public."ContractInvoiceReceipt"', 'UPDATE')
      OR has_table_privilege(runtime_oid, 'public."ContractInvoiceReceipt"', 'DELETE')
      OR has_table_privilege(runtime_oid, 'public."ContractInvoiceReceipt"', 'TRUNCATE')
      OR has_table_privilege(runtime_oid, 'public."ContractInvoiceReceipt"', 'REFERENCES')
      OR has_table_privilege(runtime_oid, 'public."ContractInvoiceReceipt"', 'TRIGGER')
      OR has_table_privilege(runtime_oid, 'public."ContractInvoiceReceipt"', 'SELECT WITH GRANT OPTION')
      OR has_table_privilege(runtime_oid, 'public."ContractInvoiceReceipt"', 'INSERT WITH GRANT OPTION')
      OR has_table_privilege(runtime_oid, 'public."ContractInvoiceReceipt"', 'UPDATE WITH GRANT OPTION')
    THEN
      RAISE EXCEPTION 'RUNTIME_ROLE_CONTRACT_INVOICE_RECEIPT_GRANT_VERIFY_FAILED' USING ERRCODE = '55000';
    END IF;

    FOREACH fn_sig IN ARRAY ARRAY[
      'public.jg_save_signed_settlement_draft_v2(text,text,text,integer,text,text,text,text,text,text,text,text)',
      'public.jg_submit_signed_settlement_draft_v1(text,text,text,integer,text,text)',
      'public.jg_review_signed_settlement_draft_v1(text,text,text,integer,text,text,boolean,text,text)',
      'public.jg_signed_settlement_confirmed_projection_v1(text,text,text,text,text,text,text)',
      'public.jg_list_signed_settlements_v1(text,text,text,text)',
      'public.jg_read_signed_settlement_relationship_ledger_v1(text,text,text,text,text)'
    ] LOOP
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO jiangkong_runtime', fn_sig);
      IF NOT has_function_privilege(runtime_oid, fn_sig, 'EXECUTE')
        OR has_function_privilege(runtime_oid, fn_sig, 'EXECUTE WITH GRANT OPTION')
        OR has_function_privilege('public', fn_sig, 'EXECUTE')
      THEN
        RAISE EXCEPTION 'RUNTIME_ROLE_SIGNED_SETTLEMENT_FN_GRANT_VERIFY_FAILED_%', fn_sig USING ERRCODE = '55000';
      END IF;
    END LOOP;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'jiangkong_backup_reader') THEN
    GRANT SELECT ON TABLE public."ContractInvoiceReceipt" TO jiangkong_backup_reader;
  END IF;
END;
$wave2_acl$;

COMMIT;
