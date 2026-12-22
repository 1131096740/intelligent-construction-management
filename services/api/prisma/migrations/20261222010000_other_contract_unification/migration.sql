-- Migration #414: Unify "其他合同" (`other`, settlement-required) and "直接付款合同" (`general_direct_payment`, direct-payment)
-- across upward/outside/inside contract ledgers, signed settlement guards, exact operating cost validation,
-- text-agreement direct payment guard, and contract work-completion guards.
--
-- Safety invariants:
--   1. Single-transaction, idempotent forward migration; ZERO mutations to existing confirmed/effective rows.
--   2. Leaves all 8 SHA-256 closure-pinned tables (Contract, ContractVersion, Project, PaymentTermsVersion,
--      ContractArchiveFile, ContractArchiveEvidenceFile, ContractDraftAttachment, FileObject) and
--      jg_file_business_binding_columns() 100% untouched.
--   3. Preserves OID, SECURITY DEFINER, search_path, and existing jiangkong_runtime EXECUTE grants
--      on all replaced/patched routines; revokes PUBLIC EXECUTE on every routine.

BEGIN;
SET LOCAL search_path TO pg_catalog, pg_temp;

-- =============================================================================
-- 1. ProjectAffiliateCompanyContract: add upward contractType (default 'other')
-- =============================================================================
-- PG 16 metadata-only instant ADD COLUMN with NOT NULL DEFAULT 'other':
-- defaults all existing rows to 'other' without firing BEFORE UPDATE immutability triggers.
ALTER TABLE public."ProjectAffiliateCompanyContract"
  ADD COLUMN IF NOT EXISTS "contractType" TEXT NOT NULL DEFAULT 'other';

ALTER TABLE public."ProjectAffiliateCompanyContract"
  DROP CONSTRAINT IF EXISTS "ProjectAffiliateCompanyContract_business_check";

ALTER TABLE public."ProjectAffiliateCompanyContract"
  ADD CONSTRAINT "ProjectAffiliateCompanyContract_business_check" CHECK (
    length(btrim("contractReference")) > 0
    AND length(btrim("contractName")) > 0
    AND "contractType" IN (
      'material_purchase',
      'equipment_rental',
      'labor_subcontract',
      'professional_subcontract',
      'other'
    )
    AND length(btrim("rightsObligationsSummary")) > 0
    AND length(btrim("affiliateNameSnapshot")) > 0
    AND length(btrim("companyEntityNameSnapshot")) > 0
    AND length(btrim("companyEntityCreditCodeSnapshot")) > 0
    AND "documentVersion" >= 1
    AND "recordedByRoleKey" IN ('contract_staff', 'contract_director')
    AND "status" IN ('pending_confirm', 'confirmed')
  );

CREATE OR REPLACE FUNCTION public."project_affiliate_company_contract_immutable_guard"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF OLD."status" = 'confirmed' THEN
    RAISE EXCEPTION 'confirmed affiliate-company contracts are append-only';
  END IF;
  IF ROW(
    NEW."projectId", NEW."contractReference", NEW."contractName", NEW."contractType", NEW."signedAt",
    NEW."rightsObligationsSummary", NEW."affiliateAssignmentId",
    NEW."affiliateBusinessPartyVersionId", NEW."affiliateNameSnapshot",
    NEW."affiliateCreditCodeSnapshot", NEW."companyEntityId",
    NEW."companyEntityVersionId", NEW."companyEntityNameSnapshot",
    NEW."companyEntityCreditCodeSnapshot",
    NEW."companyEntityRegisteredAddressSnapshot", NEW."fileId",
    NEW."documentVersion", NEW."fileContentSha256Snapshot",
    NEW."idempotencyKey", NEW."requestFingerprint", NEW."recordedByUserId",
    NEW."recordedByRoleKey"
  ) IS DISTINCT FROM ROW(
    OLD."projectId", OLD."contractReference", OLD."contractName", OLD."contractType", OLD."signedAt",
    OLD."rightsObligationsSummary", OLD."affiliateAssignmentId",
    OLD."affiliateBusinessPartyVersionId", OLD."affiliateNameSnapshot",
    OLD."affiliateCreditCodeSnapshot", OLD."companyEntityId",
    OLD."companyEntityVersionId", OLD."companyEntityNameSnapshot",
    OLD."companyEntityCreditCodeSnapshot",
    OLD."companyEntityRegisteredAddressSnapshot", OLD."fileId",
    OLD."documentVersion", OLD."fileContentSha256Snapshot",
    OLD."idempotencyKey", OLD."requestFingerprint", OLD."recordedByUserId",
    OLD."recordedByRoleKey"
  ) THEN
    RAISE EXCEPTION 'affiliate-company contract business fields are immutable';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public."project_affiliate_company_contract_immutable_guard"() FROM PUBLIC;

-- =============================================================================
-- 2. ProjectAffiliateContractFact: widen contractType to include canonical 'other'
-- =============================================================================
ALTER TABLE public."ProjectAffiliateContractFact"
  DROP CONSTRAINT IF EXISTS "ProjectAffiliateContractFact_business_check";

ALTER TABLE public."ProjectAffiliateContractFact"
  ADD CONSTRAINT "ProjectAffiliateContractFact_business_check" CHECK (
    "entryKind" IN ('original', 'correction', 'reversal')
    AND "effectDirection" IN ('increase', 'decrease')
    AND "contractType" IN (
      'material_purchase',
      'equipment_rental',
      'labor_subcontract',
      'professional_subcontract',
      'other',
      'general_settlement',
      'general_direct_payment'
    )
    AND "amountNature" IN ('fixed', 'uncapped')
    AND (
      ("amountNature" = 'fixed' AND "amountCents" IS NOT NULL AND "amountCents" > 0)
      OR ("amountNature" = 'uncapped' AND "amountCents" IS NULL)
    )
    AND (
      ("entryKind" = 'original' AND "adjustsFactId" IS NULL AND "effectDirection" = 'increase')
      OR ("entryKind" <> 'original' AND "adjustsFactId" IS NOT NULL)
    )
    AND (
      ("advanceAllowed" = false
        AND "advanceLimitCents" IS NULL
        AND "advanceTermsSummary" IS NULL)
      OR
      ("advanceAllowed" = true
        AND "contractType" <> 'general_direct_payment'
        AND "advanceLimitCents" IS NOT NULL
        AND "advanceLimitCents" > 0
        AND "advanceTermsSummary" IS NOT NULL
        AND length(btrim("advanceTermsSummary")) > 0)
    )
    AND "basisType" IN ('written', 'oral')
    AND "documentVersion" >= 1
    AND length("requestFingerprint") = 64
    AND (
      ("basisType" = 'written'
        AND "evidenceFileId" IS NOT NULL
        AND "fileContentSha256Snapshot" IS NOT NULL
        AND length("fileContentSha256Snapshot") = 64)
      OR
      ("basisType" = 'oral'
        AND (
          ("evidenceFileId" IS NULL AND "fileContentSha256Snapshot" IS NULL)
          OR ("evidenceFileId" IS NOT NULL
            AND "fileContentSha256Snapshot" IS NOT NULL
            AND length("fileContentSha256Snapshot") = 64)
        ))
    )
    AND (
      ("status" = 'pending_confirm'
        AND "confirmedByUserId" IS NULL
        AND "confirmedAt" IS NULL
        AND "confirmationActionId" IS NULL
        AND "confirmationSignatureVersionId" IS NULL
        AND "confirmationSignatureFileId" IS NULL
        AND "confirmationSignatureSha256" IS NULL
        AND "voidedAt" IS NULL
        AND "voidedByUserId" IS NULL
        AND "voidReason" IS NULL)
      OR
      ("status" = 'confirmed'
        AND "confirmedByUserId" IS NOT NULL
        AND "confirmedAt" IS NOT NULL
        AND "confirmationActionId" IS NOT NULL
        AND "confirmationSignatureVersionId" IS NOT NULL
        AND "confirmationSignatureFileId" IS NOT NULL
        AND length("confirmationSignatureSha256") = 64
        AND "voidedAt" IS NULL
        AND "voidedByUserId" IS NULL
        AND "voidReason" IS NULL)
      OR
      ("status" = 'voided'
        AND "confirmedByUserId" IS NULL
        AND "confirmedAt" IS NULL
        AND "confirmationActionId" IS NULL
        AND "confirmationSignatureVersionId" IS NULL
        AND "confirmationSignatureFileId" IS NULL
        AND "confirmationSignatureSha256" IS NULL
        AND "selfConfirmed" = false
        AND "selfConfirmReason" IS NULL
        AND "voidedAt" IS NOT NULL
        AND "voidedByUserId" IS NOT NULL
        AND btrim("voidedByUserId") <> ''
        AND "voidReason" IS NOT NULL
        AND btrim("voidReason") <> '')
    )
  );

-- =============================================================================
-- 3. ExternalContractApplication: add 'other' & forbid 'general_direct_payment' on upward
-- =============================================================================
ALTER TABLE public."ExternalContractApplication"
  DROP CONSTRAINT IF EXISTS "ExternalContractApplication_business_check";

ALTER TABLE public."ExternalContractApplication"
  ADD CONSTRAINT "ExternalContractApplication_business_check" CHECK (
    length(btrim("applicationCode")) > 0
    AND "applicationType" IN ('outside', 'upward')
    AND "contractTypeKey" IN (
      'material_purchase',
      'equipment_rental',
      'labor_subcontract',
      'professional_subcontract',
      'other',
      'generic_contract',
      'general_settlement',
      'general_direct_payment'
    )
    AND ("applicationType" <> 'upward' OR "contractTypeKey" <> 'general_direct_payment')
    AND length(btrim("contractName")) > 0
    AND length(btrim("affiliateNameSnapshot")) > 0
    AND length(btrim("counterpartyName")) > 0
    AND length(btrim("summary")) > 0
    AND "amountNature" IN ('fixed', 'uncapped')
    AND (
      ("amountNature" = 'fixed' AND "amountCents" IS NOT NULL AND "amountCents" > 0)
      OR ("amountNature" = 'uncapped' AND "amountCents" IS NULL)
    )
    AND ("taxRateBps" IS NULL OR ("taxRateBps" >= 0 AND "taxRateBps" <= 10000))
    AND "applicantRoleKey" IN ('contract_staff', 'contract_director')
    AND "status" IN (
      'draft',
      'in_approval',
      'returned_for_revision',
      'rejected',
      'abandoned',
      'approved_pending_seal',
      'seal_approved_pending_archive',
      'pending_archive_confirm',
      'effective'
    )
    AND (
      ("applicationType" = 'outside' AND "companyEntityId" IS NULL AND "status" <> 'approved_pending_seal')
      OR (
        "applicationType" = 'upward'
        AND "companyEntityId" IS NOT NULL
        AND "companyEntityVersionId" IS NOT NULL
        AND "companyEntityNameSnapshot" IS NOT NULL
        AND "companyEntityCreditCodeSnapshot" IS NOT NULL
      )
    )
    AND (
      "advanceAllowed" = FALSE
      OR (
        "applicationType" = 'outside'
        AND "contractTypeKey" <> 'general_direct_payment'
        AND "advanceLimitCents" IS NOT NULL
        AND "advanceLimitCents" > 0
        AND "advanceTermsSummary" IS NOT NULL
        AND length(btrim("advanceTermsSummary")) > 0
      )
    )
    AND (
      "status" <> 'effective'
      OR (
        "applicationType" = 'outside'
        AND "materializedAffiliateFactId" IS NOT NULL
        AND "materializedAffiliateCompanyContractId" IS NULL
      )
      OR (
        "applicationType" = 'upward'
        AND "materializedAffiliateCompanyContractId" IS NOT NULL
        AND "materializedAffiliateFactId" IS NULL
      )
    )
  );

-- =============================================================================
-- 4. OperatingFact exact signed-settlement validator: admit 'other' (+ legacy settlement aliases)
-- =============================================================================
CREATE OR REPLACE FUNCTION public.jg_validate_signed_settlement_exact_fact()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  source_row public."SignedContractSettlement"%ROWTYPE;
  source_contract jsonb;
  frozen jsonb;
  before_yuan numeric;
  after_yuan numeric;
  payable_cents numeric;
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

  before_yuan := (frozen->>'cumulativeBeforeYuan')::numeric;
  after_yuan := (frozen->>'cumulativeAfterYuan')::numeric;
  payable_cents := (frozen->>'payableDeltaCents')::numeric;
  debtor_id := CASE source_contract->>'payerKind'
    WHEN 'construction_enterprise' THEN NEW."affiliateBusinessPartyVersionId"
    WHEN 'participating_company' THEN source_contract->>'payerVersionId' END;
  IF source_row."amountYuan" IS NULL OR source_row."amountYuan" = 'NaN'::numeric
    OR trunc(source_row."amountYuan", 2) = source_row."amountYuan"
    OR after_yuan - before_yuan IS DISTINCT FROM source_row."amountYuan"
    OR payable_cents IS DISTINCT FROM (CASE WHEN source_row."contractKind" = 'upward' THEN 0
      ELSE round(after_yuan * 100) - round(before_yuan * 100) END)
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

-- =============================================================================
-- 5. Text-agreement direct payment guard: allow canonical 'general_direct_payment' + legacy keys
-- =============================================================================
CREATE OR REPLACE FUNCTION public.jg_guard_payment_text_agreement_v1() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW."contractDueBasis" IS DISTINCT FROM OLD."contractDueBasis" OR (
      OLD."contractDueBasis" IS NOT NULL AND
      (NEW."id", NEW."projectId", NEW."contractId", NEW."contractVersionId", NEW."paymentTermsVersionId", NEW."paymentSubjectType")
        IS DISTINCT FROM
      (OLD."id", OLD."projectId", OLD."contractId", OLD."contractVersionId", OLD."paymentTermsVersionId", OLD."paymentSubjectType")
    ) THEN
      RAISE EXCEPTION '付款申请冻结的合同约定不可变更' USING ERRCODE = '23514';
    END IF;
    IF OLD."contractDueBasis" IS NOT NULL AND (
      (OLD."approvedAmountCents" IS NOT NULL AND
        (NEW."approvedAmountCents", NEW."requestedAmountCents")
          IS DISTINCT FROM (OLD."approvedAmountCents", OLD."requestedAmountCents"))
      OR (OLD."approvedAmountCents" IS NULL AND NEW."approvedAmountCents" IS NOT NULL
         AND NEW."status" <> 'approved_pending_payment')
    ) THEN
      RAISE EXCEPTION '付款申请的批准金额不可变更' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW."contractDueBasis" IS NOT NULL THEN
    -- The same contract lock orders approval of signed changes and freezing a new request.
    PERFORM 1 FROM public."Contract" contract WHERE contract."id" = NEW."contractId" FOR UPDATE;
    IF NEW."status" <> 'approval_pending' OR NEW."approvedAmountCents" IS NOT NULL OR NEW."paidAmountCents" <> 0
       OR NOT EXISTS (
      SELECT 1 FROM public."Contract" contract
      JOIN public."ContractVersion" version ON version."contractId" = contract."id"
      JOIN public."PaymentTermsVersion" terms ON terms."contractVersionId" = version."id" AND terms."contractId" = contract."id"
      WHERE contract."id" = NEW."contractId" AND contract."projectId" = NEW."projectId"
        AND contract."contractTypeKey" IN ('other', 'generic_contract', 'general_direct_payment') AND contract."voidedAt" IS NULL
        AND version."id" = NEW."contractVersionId" AND version."numericProtocolVersion" = 2
        AND version."status" = 'effective' AND version."effectiveAt" IS NOT NULL
        AND version."signingSubjectType" = NEW."paymentSubjectType"
        AND version."settlementMode" = 'direct_payment' AND version."settlementModeConfirmedAt" IS NOT NULL
        AND version."settlementModeConfirmedByUserId" IS NOT NULL
        AND terms."id" = NEW."paymentTermsVersionId" AND terms."status" = 'effective' AND length(btrim(terms."originalText")) > 0
        AND NOT EXISTS (SELECT 1 FROM public."PaymentTermsVersion" newer
          WHERE newer."contractVersionId" = version."id" AND newer."status" = 'effective' AND newer."versionNo" > terms."versionNo")
        AND NOT EXISTS (SELECT 1 FROM public."PaymentTermsStage" stage WHERE stage."paymentTermsVersionId" = terms."id")
    ) THEN
      RAISE EXCEPTION '付款申请未绑定已确认且无阶段的合同付款约定' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.jg_guard_payment_text_agreement_v1() FROM PUBLIC;

-- =============================================================================
-- 6. ContractWorkCompletion (5 routines): require settlementMode = 'direct_payment'
--    AND contractTypeKey IN ('generic_contract','other','general_direct_payment')
-- =============================================================================
CREATE OR REPLACE FUNCTION public.jg_create_contract_work_completion_draft_v1(
  version_id text, actor_id text, request_key text, work_text text, amount_text text, expiry text, proof text
) RETURNS TABLE(id text, status text, work text, "amountYuan" numeric, "exceedsContractAmount" boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  binding public.jg_contract_work_completion_witness%ROWTYPE;
  parent_id text;
  target_project text;
  contract_type text;
  version public."ContractVersion"%ROWTYPE;
  saved public."ContractWorkCompletion"%ROWTYPE;
  contract_amount numeric;
  inserted boolean;
  now_seconds bigint := floor(extract(epoch FROM clock_timestamp()))::bigint;
BEGIN
  SELECT * INTO binding FROM public.jg_contract_work_completion_witness WHERE singleton;
  IF binding."databaseOid" IS DISTINCT FROM (SELECT oid FROM pg_database WHERE datname=current_database())
    OR binding."runtimeRoleOid" IS DISTINCT FROM session_user::regrole::oid
    OR session_user = current_user OR has_schema_privilege(session_user,'public','CREATE')
    OR NOT coalesce(expiry ~ '^[0-9]{10}$',false) OR NOT coalesce(proof ~ '^[a-f0-9]{64}$',false)
  THEN
    RAISE EXCEPTION '履约登记资格缺失' USING ERRCODE='42501';
  END IF;
  IF expiry::bigint NOT BETWEEN now_seconds AND now_seconds+30
    OR encode(public.hmac(convert_to(public.jg_fund_balance_correction_fields(ARRAY[
      'contract_work_completion_draft_v1',current_database()::text,session_user::text,
      pg_current_xact_id()::text,pg_backend_pid()::text,expiry,version_id,actor_id,request_key,work_text,amount_text
    ]),'UTF8'),binding."key",'sha256'),'hex') IS DISTINCT FROM proof
  THEN
    RAISE EXCEPTION '履约登记凭证不匹配' USING ERRCODE='42501';
  END IF;
  IF NOT coalesce(length(btrim(work_text)) BETWEEN 1 AND 2000,false)
    OR NOT coalesce(length(btrim(request_key)) BETWEEN 1 AND 120,false)
    OR NOT coalesce(amount_text ~ '^(0|[1-9][0-9]{0,19})\.[0-9]{4}$',false)
  THEN
    RAISE EXCEPTION '履约登记资料不完整' USING ERRCODE='23514';
  END IF;
  IF amount_text::numeric <= 0 THEN
    RAISE EXCEPTION '履约金额必须为正数' USING ERRCODE='23514';
  END IF;

  SELECT v."contractId" INTO parent_id FROM public."ContractVersion" v WHERE v.id=version_id;
  SELECT c."projectId",c."contractTypeKey" INTO target_project,contract_type
  FROM public."Contract" c WHERE c.id=parent_id AND c."voidedAt" IS NULL FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION '未找到有效合同' USING ERRCODE='P0002'; END IF;

  PERFORM 1 FROM public."User" u, public."Project" p
  WHERE u.id=actor_id AND u."isActive" AND p.id=target_project AND p."isActive" FOR SHARE OF u,p;
  IF NOT FOUND THEN RAISE EXCEPTION '履约登记岗位或项目已停用' USING ERRCODE='42501'; END IF;
  PERFORM 1 FROM public."UserPosition" up JOIN public."Position" pos ON pos.id=up."positionId"
  WHERE up."userId"=actor_id AND up."projectId" IS NULL AND pos.key='contract_director' FOR SHARE OF up,pos;
  IF NOT FOUND THEN
    PERFORM 1 FROM public."ProjectMember" pm
    WHERE pm."userId"=actor_id AND pm."projectId"=target_project AND pm."positionKey"='contract_staff' FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION '当前岗位无权登记该合同履约' USING ERRCODE='42501'; END IF;
  END IF;
  SELECT v.* INTO version FROM public."ContractVersion" v
  WHERE v."contractId"=parent_id AND v.status='effective'
  ORDER BY v."versionNo" DESC LIMIT 1 FOR SHARE;
  IF version.id IS DISTINCT FROM version_id OR contract_type IS NULL
    OR contract_type NOT IN ('generic_contract','other','general_direct_payment')
    OR version."settlementMode" IS DISTINCT FROM 'direct_payment'
  THEN
    RAISE EXCEPTION '只允许登记当前生效的直接付款合同履约' USING ERRCODE='23514';
  END IF;

  INSERT INTO public."ContractWorkCompletion" AS draft (id,"contractVersionId","createdByUserId","requestKey",work,"amountYuan")
  VALUES (gen_random_uuid()::text,version_id,actor_id,request_key,work_text,amount_text::numeric)
  ON CONFLICT ("contractVersionId","createdByUserId","requestKey") DO NOTHING RETURNING draft.* INTO saved;
  inserted := FOUND;
  IF NOT inserted THEN
    SELECT draft.* INTO STRICT saved FROM public."ContractWorkCompletion" draft
    WHERE draft."contractVersionId"=version_id AND draft."createdByUserId"=actor_id AND draft."requestKey"=request_key;
    IF saved.work IS DISTINCT FROM work_text OR saved."amountYuan" IS DISTINCT FROM amount_text::numeric THEN
      RAISE EXCEPTION '同一次登记已保存不同内容' USING ERRCODE='23505';
    END IF;
  END IF;
  IF inserted THEN
    INSERT INTO public."AuditLog" (id,"actorUserId",action,"businessType","businessId",metadata)
    VALUES (gen_random_uuid()::text,actor_id,'contract.work_completion.draft.create','contract_version',version_id,
      jsonb_build_object('completionId',saved.id));
  END IF;
  contract_amount := CASE WHEN version."amountLimitType"='unlimited' THEN NULL
    WHEN version."numericProtocolVersion"=2 THEN version."amountYuan" ELSE version."amountCents"::numeric / 100 END;
  RETURN QUERY SELECT saved.id,saved.status,saved.work,saved."amountYuan",
    coalesce(saved."amountYuan" > contract_amount,false);
END;
$$;
REVOKE ALL ON FUNCTION public.jg_create_contract_work_completion_draft_v1(text,text,text,text,text,text,text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.jg_contract_work_completion_approval_v1(
  operation text, version_id text, completion_id text, actor_id text, payload text, expiry text, proof text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  binding public.jg_contract_work_completion_witness%ROWTYPE;
  saved public."ContractWorkCompletion"%ROWTYPE;
  round public."ApprovalInstance"%ROWTYPE;
  parent_id text;
  project_id text;
  action_id text;
  data jsonb;
  next_status text;
  phase_witness text;
  now_seconds bigint := floor(extract(epoch FROM clock_timestamp()))::bigint;
BEGIN
  SELECT * INTO binding FROM public.jg_contract_work_completion_witness WHERE singleton;
  IF binding."databaseOid" IS DISTINCT FROM (SELECT oid FROM pg_database WHERE datname=current_database())
    OR binding."runtimeRoleOid" IS DISTINCT FROM session_user::regrole::oid
    OR session_user = current_user OR has_schema_privilege(session_user,'public','CREATE')
    OR NOT coalesce(expiry ~ '^[0-9]{10}$',false) OR NOT coalesce(proof ~ '^[a-f0-9]{64}$',false)
  THEN RAISE EXCEPTION '履约确认资格缺失' USING ERRCODE='42501'; END IF;
  IF expiry::bigint NOT BETWEEN now_seconds AND now_seconds+30
    OR encode(public.hmac(convert_to(public.jg_fund_balance_correction_fields(ARRAY[
      'contract_work_completion_approval_v1',current_database()::text,session_user::text,
      pg_current_xact_id()::text,pg_backend_pid()::text,expiry,operation,version_id,completion_id,actor_id,payload
    ]),'UTF8'),binding."key",'sha256'),'hex') IS DISTINCT FROM proof
  THEN RAISE EXCEPTION '履约确认凭证不匹配' USING ERRCODE='42501'; END IF;

  SELECT d.* INTO saved FROM public."ContractWorkCompletion" d
  WHERE d.id=completion_id AND d."contractVersionId"=version_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '未找到履约登记' USING ERRCODE='P0002'; END IF;
  SELECT c.id, c."projectId" INTO parent_id, project_id
  FROM public."ContractVersion" v JOIN public."Contract" c ON c.id=v."contractId"
  JOIN public."Project" p ON p.id=c."projectId"
  WHERE v.id=version_id AND v.status='effective' AND c."voidedAt" IS NULL
    AND c."contractTypeKey" IN ('generic_contract','other','general_direct_payment')
    AND v."settlementMode" = 'direct_payment' AND p."isActive"
  FOR SHARE OF v,c,p;
  IF NOT FOUND OR version_id IS DISTINCT FROM (
    SELECT id FROM public."ContractVersion" WHERE "contractId"=parent_id AND status='effective'
    ORDER BY "versionNo" DESC LIMIT 1
  ) THEN RAISE EXCEPTION '项目或生效合同版本已变化' USING ERRCODE='23514'; END IF;

  IF saved."approvalInstanceId" IS NOT NULL THEN
    SELECT a.* INTO round FROM public."ApprovalInstance" a
    WHERE a.id=saved."approvalInstanceId" AND a."businessId"=saved.id
      AND a."businessType"='contract_work_completion' AND a."flowType"='contract.work_completion.approve' FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION '履约审批轮次不匹配' USING ERRCODE='23514'; END IF;
  END IF;

  phase_witness := encode(public.hmac(convert_to(public.jg_fund_balance_correction_fields(ARRAY[
    'contract_work_completion_approval_lock_v1',current_database()::text,session_user::text,
    pg_current_xact_id()::text,pg_backend_pid()::text,version_id,completion_id,actor_id,round.id
  ]),'UTF8'),binding."key",'sha256'),'hex');
  IF operation='lock' THEN
    PERFORM FROM public."User" WHERE id=actor_id AND "isActive" FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION '履约账号已停用' USING ERRCODE='42501'; END IF;
    PERFORM FROM public."ApprovalDelegation"
    WHERE "toUserId"=actor_id AND enabled AND "actionKey" IS NULL AND "resourceType" IS NULL AND "resourceId" IS NULL
    FOR SHARE;
    PERFORM FROM public."ProjectMember" m JOIN public."User" u ON u.id=m."userId"
    WHERE m."projectId"=project_id AND m."positionKey" IN
      ('contract_staff','contract_director','project_manager','finance_staff','finance_director') FOR SHARE OF m,u;
    PERFORM FROM public."UserPosition" up JOIN public."Position" p ON p.id=up."positionId"
    JOIN public."User" u ON u.id=up."userId"
    WHERE (up."projectId"=project_id OR up."projectId" IS NULL) AND p.key IN
      ('contract_director','project_manager','finance_staff','finance_director') FOR SHARE OF up,p,u;
    PERFORM set_config('jg.contract_work_completion_approval_lock',phase_witness,true);
    RETURN jsonb_build_object('completion',jsonb_build_object(
      'id',saved.id,'status',saved.status,'createdByUserId',saved."createdByUserId",
      'approvalInstanceId',saved."approvalInstanceId"),'projectId',project_id,'round',
      CASE WHEN round.id IS NULL THEN NULL ELSE jsonb_build_object(
        'id',round.id,'status',round.status,'businessType',round."businessType",'businessId',round."businessId",
        'flowType',round."flowType",'applicantUserId',round."applicantUserId",'frozenNodes',round."frozenNodes") END);
  END IF;

  IF current_setting('jg.contract_work_completion_approval_lock',true) IS DISTINCT FROM phase_witness THEN
    RAISE EXCEPTION '履约确认缺少本事务锁' USING ERRCODE='42501';
  END IF;
  PERFORM set_config('jg.contract_work_completion_approval_lock','',true);
  data := payload::jsonb;
  IF operation='submit' THEN
    IF saved."createdByUserId" IS DISTINCT FROM actor_id THEN
      RAISE EXCEPTION '只有当前经办人可以提交' USING ERRCODE='42501';
    END IF;
    IF saved.status='in_approval' AND round."applicantUserId"=actor_id THEN
      RETURN jsonb_build_object('id',saved.id,'approvalInstanceId',round.id,'status',saved.status);
    END IF;
    IF saved.status<>'draft' THEN RAISE EXCEPTION '该履约登记已确认' USING ERRCODE='23514'; END IF;
    INSERT INTO public."ApprovalInstance" (id,"businessType","flowType","businessId",status,
      "currentNodeIndex","applicantUserId","frozenNodes","updatedAt")
    VALUES (gen_random_uuid()::text,'contract_work_completion','contract.work_completion.approve',
      saved.id,'in_progress',0,actor_id,data->'nodes',CURRENT_TIMESTAMP) RETURNING * INTO round;
    UPDATE public."ContractWorkCompletion" SET status='in_approval',"approvalInstanceId"=round.id WHERE id=saved.id;
    INSERT INTO public."AuditLog" (id,"actorUserId",action,"businessType","businessId",metadata)
    VALUES (gen_random_uuid()::text,actor_id,'contract.work_completion.submit','contract_work_completion',saved.id,
      jsonb_build_object('approvalInstanceId',round.id,'contractVersionId',version_id,'work',saved.work,'amountYuan',saved."amountYuan"::text));
    RETURN jsonb_build_object('id',saved.id,'approvalInstanceId',round.id,'status','in_approval');
  END IF;

  IF operation<>'review' OR round.id IS DISTINCT FROM data->>'roundId' OR saved.status<>'in_approval'
    OR round.status<>'in_progress' OR NOT coalesce(data->>'decision' IN ('approve','reject'),false)
    OR NOT coalesce((data->>'dutyIndex'='0' AND data->>'approvedRoleKey'='contract_director')
      OR (data->>'dutyIndex'='1' AND data->>'approvedRoleKey'='project_manager')
      OR (data->>'dutyIndex'='2' AND data->>'approvedRoleKey' IN ('finance_staff','finance_director')),false)
    OR EXISTS (
      SELECT FROM public."ApprovalActionLog" l WHERE l."approvalInstanceId"=round.id
      AND l.metadata->>'nodeIndex'=data->>'dutyIndex')
  THEN RAISE EXCEPTION '原履约确认轮次已变化' USING ERRCODE='23514'; END IF;
  next_status := CASE WHEN data->>'decision'='reject' THEN 'draft'
    WHEN (SELECT count(*) FROM public."ApprovalActionLog" l WHERE l."approvalInstanceId"=round.id AND l.action='approve')=2
      THEN 'confirmed' ELSE 'in_approval' END;
  action_id := gen_random_uuid()::text;
  INSERT INTO public."ApprovalActionLog" (id,"approvalInstanceId","actorUserId","approvedRoleKey","representedUserId",action,comment,metadata)
  VALUES (action_id,round.id,actor_id,data->>'approvedRoleKey',data->>'representedUserId',
    data->>'decision',data->>'comment',data->'metadata' || jsonb_build_object('nodeIndex',(data->>'dutyIndex')::int));
  UPDATE public."ApprovalInstance" SET "frozenNodes"=data->'nodes',"currentNodeIndex"=(data->>'nextIndex')::int,
    status=CASE next_status WHEN 'confirmed' THEN 'approved' WHEN 'draft' THEN 'rejected' ELSE 'in_progress' END,
    "updatedAt"=CURRENT_TIMESTAMP WHERE id=round.id;
  UPDATE public."ContractWorkCompletion" SET status=next_status WHERE id=saved.id;
  IF next_status='confirmed' THEN
    INSERT INTO public."ContractWorkCompletionFact" (id,"completionId","contractVersionId","projectId",
      "approvalInstanceId","finalActionId",work,"amountYuan")
    VALUES (gen_random_uuid()::text,saved.id,version_id,project_id,round.id,action_id,saved.work,saved."amountYuan");
  END IF;
  INSERT INTO public."AuditLog" (id,"actorUserId",action,"businessType","businessId",metadata)
  VALUES (gen_random_uuid()::text,actor_id,'contract.work_completion.' || (data->>'decision'),
    'contract_work_completion',saved.id,data->'metadata' || jsonb_build_object('approvalInstanceId',round.id,
      'nodeIndex',(data->>'dutyIndex')::int,'representedUserId',data->>'representedUserId','approvalActionId',action_id));
  RETURN jsonb_build_object('id',saved.id,'approvalInstanceId',round.id,'status',next_status);
END;
$$;
REVOKE ALL ON FUNCTION public.jg_contract_work_completion_approval_v1(text,text,text,text,text,text,text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.jg_contract_work_completion_cost_snapshot_v1() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  basis record;
  assignment public."ProjectAffiliateAssignment"%ROWTYPE;
  candidate public."ProjectAffiliateAssignment"%ROWTYPE;
  debtor_kind text;
  debtor_id text;
BEGIN
  SELECT v."effectiveAt",v."signingSubjectType",v."companyEntityVersionId",c.code,
    p.id AS project_id,p."operatingLedgerEffectiveDate",v."affiliateAssignmentId",v."affiliateBusinessPartyVersionId",
    v."affiliateNameSnapshot",v."affiliateCreditCodeSnapshot",
    counterparty."businessPartyVersionId" AS counterparty_version,log."actorUserId",log."createdAt" AS confirmed_at
  INTO basis FROM public."ContractVersion" v
  JOIN public."Contract" c ON c.id=v."contractId" AND c."projectId"=NEW."projectId"
  JOIN public."Project" p ON p.id=c."projectId" AND p."isActive"
  JOIN public."ApprovalActionLog" log ON log.id=NEW."finalActionId" AND log."approvalInstanceId"=NEW."approvalInstanceId"
  JOIN LATERAL (SELECT s."businessPartyVersionId" FROM public."ContractPartySnapshot" s
    WHERE s."contractVersionId"=v.id AND s."roleKey"='party_b'
    ORDER BY s."displayOrder" LIMIT 1) counterparty ON true
  WHERE v.id=NEW."contractVersionId"
    AND c."contractTypeKey" IN ('generic_contract','other','general_direct_payment')
    AND v."settlementMode" = 'direct_payment';
  IF NOT FOUND OR basis."operatingLedgerEffectiveDate" IS NULL OR basis.code IS NULL
    OR basis.counterparty_version IS NULL OR basis.confirmed_at IS NULL OR basis."effectiveAt" IS NULL THEN
    RAISE EXCEPTION '履约成本缺少原合同签约主体、确认日期或经营账启用资料' USING ERRCODE='23514';
  END IF;
  CASE basis."signingSubjectType"
    WHEN 'our_company' THEN
      debtor_kind := 'participating_company';
      debtor_id := basis."companyEntityVersionId";
      FOR candidate IN
        SELECT a.* FROM public."ProjectAffiliateAssignment" a
        WHERE a."projectId"=basis.project_id AND a."effectiveFrom"<=basis."effectiveAt"
          AND (a."endedAt" IS NULL OR a."endedAt">basis."effectiveAt")
        ORDER BY a.id FOR SHARE
      LOOP
        IF assignment.id IS NOT NULL THEN
          RAISE EXCEPTION '合同生效时项目施工企业关系不唯一，请核对历史资料' USING ERRCODE='23514',
            CONSTRAINT='JG415_COST_PROJECT_AFFILIATE_AMBIGUOUS';
        END IF;
        assignment := candidate;
      END LOOP;
      IF assignment.id IS NULL THEN
        RAISE EXCEPTION '合同生效时缺少项目施工企业关系，请核对历史资料' USING ERRCODE='23514',
          CONSTRAINT='JG415_COST_PROJECT_AFFILIATE_MISSING';
      END IF;

    WHEN 'affiliate' THEN
      debtor_kind := 'construction_enterprise';
      debtor_id := basis."affiliateBusinessPartyVersionId";
      SELECT a.* INTO assignment FROM public."ProjectAffiliateAssignment" a
      WHERE a.id=basis."affiliateAssignmentId" AND a."projectId"=basis.project_id
        AND a."businessPartyVersionId"=basis."affiliateBusinessPartyVersionId"
        AND a."affiliateNameSnapshot" IS NOT DISTINCT FROM basis."affiliateNameSnapshot"
        AND a."affiliateCreditCodeSnapshot" IS NOT DISTINCT FROM basis."affiliateCreditCodeSnapshot"
        AND a."effectiveFrom"<=basis."effectiveAt" AND (a."endedAt" IS NULL OR a."endedAt">basis."effectiveAt")
      FOR SHARE;
      IF NOT FOUND THEN
        RAISE EXCEPTION '原合同施工企业签约快照不匹配，请核对归属' USING ERRCODE='23514',
          CONSTRAINT='JG415_COST_SIGNED_AFFILIATE_MISMATCH';
      END IF;
    ELSE
      RAISE EXCEPTION '履约成本缺少合格的下游合同签约主体' USING ERRCODE='23514';
  END CASE;
  IF debtor_id IS NULL THEN RAISE EXCEPTION '履约成本缺少原签约主体版本' USING ERRCODE='23514'; END IF;
  IF assignment."effectiveFrom">basis.confirmed_at OR (assignment."endedAt" IS NOT NULL AND assignment."endedAt"<=basis.confirmed_at) THEN
    RAISE EXCEPTION '原合同施工企业在履约确认日期已变更，请先核对归属' USING ERRCODE='23514',
      CONSTRAINT='JG415_COST_AFFILIATE_DISCONTINUOUS';
  END IF;
  NEW."costSnapshot" := jsonb_build_object(
    'contractVersionId',NEW."contractVersionId",'approvalInstanceId',NEW."approvalInstanceId",'finalActionId',NEW."finalActionId",
    'completionId',NEW."completionId",'businessCode',basis.code,'work',NEW.work,
    'confirmedAt',to_char(basis.confirmed_at,'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'ownershipAt',to_char(basis."effectiveAt",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'operatingLedgerEffectiveDate',to_char(basis."operatingLedgerEffectiveDate",'YYYY-MM-DD"T"00:00:00.000"Z"'),
    'confirmedByUserId',basis."actorUserId",'affiliate',jsonb_build_object('assignmentId',assignment.id,
      'businessPartyVersionId',assignment."businessPartyVersionId",'name',assignment."affiliateNameSnapshot",'creditCode',assignment."affiliateCreditCodeSnapshot"),
    'debtorKind',debtor_kind,'debtorId',debtor_id,'creditorId',basis.counterparty_version,
    'numericFacts',jsonb_build_object('protocolVersion',2,'amountState','known','amountYuan',NEW."amountYuan"::text));
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.jg_contract_work_completion_cost_snapshot_v1() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.jg_revise_contract_work_completion_draft_v1(
  version_id text, completion_id text, actor_id text, work_text text, amount_text text,
  expiry text, proof text
) RETURNS TABLE(id text, status text, work text, "amountYuan" numeric, "exceedsContractAmount" boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  binding public.jg_contract_work_completion_witness%ROWTYPE;
  saved public."ContractWorkCompletion"%ROWTYPE;
  parent_id text;
  target_project text;
  contract_type text;
  version public."ContractVersion"%ROWTYPE;
  contract_amount numeric;
  previous_work text;
  previous_amount numeric;
  now_seconds bigint := floor(extract(epoch FROM clock_timestamp()))::bigint;
BEGIN
  SELECT * INTO binding FROM public.jg_contract_work_completion_witness WHERE singleton;
  IF binding."databaseOid" IS DISTINCT FROM (SELECT oid FROM pg_database WHERE datname=current_database())
    OR binding."runtimeRoleOid" IS DISTINCT FROM session_user::regrole::oid
    OR session_user = current_user OR has_schema_privilege(session_user,'public','CREATE')
    OR NOT coalesce(expiry ~ '^[0-9]{10}$',false) OR NOT coalesce(proof ~ '^[a-f0-9]{64}$',false)
  THEN
    RAISE EXCEPTION '履约登记资格缺失' USING ERRCODE='42501';
  END IF;
  IF expiry::bigint NOT BETWEEN now_seconds AND now_seconds+30
    OR encode(public.hmac(convert_to(public.jg_fund_balance_correction_fields(ARRAY[
      'contract_work_completion_revise_v1',current_database()::text,session_user::text,
      pg_current_xact_id()::text,pg_backend_pid()::text,expiry,version_id,completion_id,actor_id,work_text,amount_text
    ]),'UTF8'),binding."key",'sha256'),'hex') IS DISTINCT FROM proof
  THEN
    RAISE EXCEPTION '履约登记凭证不匹配' USING ERRCODE='42501';
  END IF;
  IF NOT coalesce(length(btrim(work_text)) BETWEEN 1 AND 2000,false)
    OR NOT coalesce(amount_text ~ '^(0|[1-9][0-9]{0,19})\.[0-9]{4}$',false)
  THEN
    RAISE EXCEPTION '履约登记资料不完整' USING ERRCODE='23514';
  END IF;
  IF amount_text::numeric <= 0 THEN
    RAISE EXCEPTION '履约金额必须为正数' USING ERRCODE='23514';
  END IF;

  SELECT d.* INTO saved FROM public."ContractWorkCompletion" d
  WHERE d.id=completion_id AND d."contractVersionId"=version_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '未找到履约登记' USING ERRCODE='P0002'; END IF;
  IF saved."createdByUserId" IS DISTINCT FROM actor_id THEN
    RAISE EXCEPTION '只有原经办人可以修订履约草稿' USING ERRCODE='42501';
  END IF;
  IF saved.status IS DISTINCT FROM 'draft' THEN
    RAISE EXCEPTION '只有未提交或已驳回的履约草稿可以修订' USING ERRCODE='23514';
  END IF;

  SELECT v."contractId" INTO parent_id FROM public."ContractVersion" v WHERE v.id=version_id;
  SELECT c."projectId",c."contractTypeKey" INTO target_project,contract_type
  FROM public."Contract" c WHERE c.id=parent_id AND c."voidedAt" IS NULL FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION '未找到有效合同' USING ERRCODE='P0002'; END IF;

  PERFORM 1 FROM public."User" u, public."Project" p
  WHERE u.id=actor_id AND u."isActive" AND p.id=target_project AND p."isActive" FOR SHARE OF u,p;
  IF NOT FOUND THEN RAISE EXCEPTION '履约登记岗位或项目已停用' USING ERRCODE='42501'; END IF;
  PERFORM 1 FROM public."UserPosition" up JOIN public."Position" pos ON pos.id=up."positionId"
  WHERE up."userId"=actor_id AND up."projectId" IS NULL AND pos.key='contract_director' FOR SHARE OF up,pos;
  IF NOT FOUND THEN
    PERFORM 1 FROM public."ProjectMember" pm
    WHERE pm."userId"=actor_id AND pm."projectId"=target_project AND pm."positionKey"='contract_staff' FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION '当前岗位无权登记该合同履约' USING ERRCODE='42501'; END IF;
  END IF;
  SELECT v.* INTO version FROM public."ContractVersion" v
  WHERE v."contractId"=parent_id AND v.status='effective'
  ORDER BY v."versionNo" DESC LIMIT 1 FOR SHARE;
  IF version.id IS DISTINCT FROM version_id OR contract_type IS NULL
    OR contract_type NOT IN ('generic_contract','other','general_direct_payment')
    OR version."settlementMode" IS DISTINCT FROM 'direct_payment'
  THEN
    RAISE EXCEPTION '只允许修订当前生效的直接付款合同履约' USING ERRCODE='23514';
  END IF;

  previous_work := saved.work;
  previous_amount := saved."amountYuan";
  UPDATE public."ContractWorkCompletion" AS d
  SET work=work_text, "amountYuan"=amount_text::numeric
  WHERE d.id=saved.id AND d.status='draft'
  RETURNING d.* INTO saved;
  IF NOT FOUND THEN RAISE EXCEPTION '只有未提交或已驳回的履约草稿可以修订' USING ERRCODE='23514'; END IF;

  INSERT INTO public."AuditLog" (id,"actorUserId",action,"businessType","businessId",metadata)
  VALUES (gen_random_uuid()::text,actor_id,'contract.work_completion.draft.revise','contract_version',version_id,
    jsonb_build_object('completionId',saved.id,'approvalInstanceId',saved."approvalInstanceId",
      'previousWork',previous_work,'previousAmountYuan',previous_amount::text,
      'work',saved.work,'amountYuan',saved."amountYuan"::text));

  contract_amount := CASE WHEN version."amountLimitType"='unlimited' THEN NULL
    WHEN version."numericProtocolVersion"=2 THEN version."amountYuan" ELSE version."amountCents"::numeric / 100 END;
  RETURN QUERY SELECT saved.id,saved.status,saved.work,saved."amountYuan",
    coalesce(saved."amountYuan" > contract_amount,false);
END;
$$;
REVOKE ALL ON FUNCTION public.jg_revise_contract_work_completion_draft_v1(text,text,text,text,text,text,text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.jg_contract_work_completion_view_v1(version_id text, actor_id text, expiry text, proof text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  binding public.jg_contract_work_completion_witness%ROWTYPE;
  now_seconds bigint := floor(extract(epoch FROM clock_timestamp()))::bigint;
  scope record;
BEGIN
  SELECT * INTO binding FROM public.jg_contract_work_completion_witness WHERE singleton;
  IF binding."databaseOid" IS DISTINCT FROM (SELECT oid FROM pg_database WHERE datname=current_database())
    OR binding."runtimeRoleOid" IS DISTINCT FROM session_user::regrole::oid
    OR session_user = current_user OR has_schema_privilege(session_user,'public','CREATE')
    OR NOT coalesce(expiry ~ '^[0-9]{10}$',false) OR NOT coalesce(proof ~ '^[a-f0-9]{64}$',false)
  THEN RAISE EXCEPTION '履约确认资格缺失' USING ERRCODE='42501'; END IF;
  IF expiry::bigint NOT BETWEEN now_seconds AND now_seconds+30
    OR encode(public.hmac(convert_to(public.jg_fund_balance_correction_fields(ARRAY[
      'contract_work_completion_view_v1',current_database()::text,session_user::text,
      pg_current_xact_id()::text,pg_backend_pid()::text,expiry,version_id,actor_id
    ]),'UTF8'),binding."key",'sha256'),'hex') IS DISTINCT FROM proof
  THEN RAISE EXCEPTION '履约确认凭证不匹配' USING ERRCODE='42501'; END IF;

  SELECT c."projectId" AS project_id,
    CASE WHEN v."amountLimitType"='unlimited' THEN NULL WHEN v."numericProtocolVersion"=2 THEN v."amountYuan"
      ELSE v."amountCents"::numeric/100 END AS amount
  INTO scope FROM public."ContractVersion" v JOIN public."Contract" c ON c.id=v."contractId"
  JOIN public."Project" p ON p.id=c."projectId"
  JOIN public."User" u ON u.id=actor_id AND u."isActive"
  WHERE v.id=version_id AND v.status='effective' AND c."voidedAt" IS NULL AND p."isActive"
    AND c."contractTypeKey" IN ('generic_contract','other','general_direct_payment')
    AND v."settlementMode" = 'direct_payment'
    AND v.id=(SELECT newest.id FROM public."ContractVersion" newest
      WHERE newest."contractId"=c.id AND newest.status='effective' ORDER BY newest."versionNo" DESC LIMIT 1);
  IF NOT FOUND THEN RETURN NULL; END IF;

  RETURN jsonb_build_object('projectId',scope.project_id,'entries',coalesce((
    SELECT jsonb_agg(jsonb_build_object('id',d.id,'work',d.work,'amountYuan',d."amountYuan"::text,
      'exceedsContractAmount',coalesce(d."amountYuan">scope.amount,false),'status',d.status,
      'createdByUserId',d."createdByUserId",'approvalInstanceId',d."approvalInstanceId",
      'applicantUserId',r."applicantUserId",'frozenNodes',r."frozenNodes",
      'rejectionReason',(SELECT l.comment FROM public."ApprovalActionLog" l
        WHERE l."approvalInstanceId"=d."approvalInstanceId" AND l.action='reject'
        ORDER BY l."createdAt" DESC,l.id DESC LIMIT 1)) ORDER BY d."createdAt" DESC,d.id)
    FROM public."ContractWorkCompletion" d
    LEFT JOIN public."ApprovalInstance" r ON r.id=d."approvalInstanceId" AND r."businessId"=d.id
      AND r."businessType"='contract_work_completion' AND r."flowType"='contract.work_completion.approve'
    WHERE d."contractVersionId"=version_id
  ),'[]'::jsonb));
END;
$$;
REVOKE ALL ON FUNCTION public.jg_contract_work_completion_view_v1(text,text,text,text) FROM PUBLIC;

-- =============================================================================
-- 7. Historical signed-settlement source: exclude direct-payment historical takeovers
-- =============================================================================
CREATE OR REPLACE FUNCTION public.jg_historical_signed_settlement_source_v1(p_project text, p_contract text)
RETURNS TABLE(contract_id text, kind text, source jsonb)
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $source$
  WITH history AS (
    SELECT c.id, c.name, c.counterparty, c."contractTypeKey", v.id AS version_id, v."versionNo",
      t.id AS takeover_id,
      t."signedAt"::date AS company_day,
      t."signedAt"::date::timestamp AS affiliate_ts,
      v."draftData"->>'relationship' AS relationship,
      v."draftData"->'historicalSettlementAuthority' AS downstream,
      v."draftData"->'historicalUpwardAuthority' AS upward,
      f."contractFactsSnapshot" AS facts,
      false AS is_simple_upward
    FROM public."Contract" c
    JOIN LATERAL (
      SELECT ver.* FROM public."ContractVersion" ver
      WHERE ver."contractId"=c.id AND ver.status='effective'
      ORDER BY ver."versionNo" DESC LIMIT 1
    ) v ON v."changeType"='historical_takeover'
    JOIN public."ContractTakeover" t ON t."projectId"=c."projectId" AND t."contractId"=c.id
      AND t."contractVersionId"=v.id AND t."takeoverLevel"='NONE' AND t."takeoverStatus"='confirmed'
      AND t."activatedAt"=v."effectiveAt" AND t."historicalBalanceConfirmedAt"=t."activatedAt"
    JOIN public."ContractTakeoverContractFacts" f ON f."takeoverId"=t.id AND f."confirmedRevision"=f.revision
      AND f."signedAt"=t."signedAt" AND f."historicalSettledCents"=t."historicalSettledCents"
    JOIN public."ContractTakeoverFinanceFacts" g ON g."takeoverId"=t.id AND g."confirmedRevision"=g.revision
      AND g."confirmedFinanceBasisRevision"=f."financeBasisRevision"
    WHERE c."projectId"=p_project AND (p_contract IS NULL OR c.id=p_contract)
      AND c.source='historical_takeover' AND c."voidedAt" IS NULL
      AND v."draftData"->>'historicalTakeover'='true'
      AND (v."draftData"->>'relationship'='upward'
        OR (v."settlementMode" IS DISTINCT FROM 'direct_payment'
          AND c."contractTypeKey" IS DISTINCT FROM 'general_direct_payment'))
      AND (v."draftData"->>'relationship' IN ('upward','outside')
        OR (v."draftData"->>'relationship'='inside' AND v."draftData"?'historicalSettlementAuthority'))

    UNION ALL

    SELECT c.id, c.name, c.counterparty, c."contractTypeKey", v.id AS version_id, v."versionNo",
      t.id AS takeover_id,
      tv."effectiveAt"::date AS company_day,
      tv."effectiveAt" AS affiliate_ts,
      'upward'::text AS relationship,
      NULL::jsonb AS downstream,
      tv."draftData"->'historicalUpwardAuthority' AS upward,
      NULL::jsonb AS facts,
      true AS is_simple_upward
    FROM public."Contract" c
    JOIN LATERAL (
      SELECT ver.* FROM public."ContractVersion" ver
      WHERE ver."contractId"=c.id AND ver.status='effective'
      ORDER BY ver."versionNo" DESC LIMIT 1
    ) v ON true
    JOIN public."ContractTakeover" t ON t."projectId"=c."projectId" AND t."contractId"=c.id
      AND t."takeoverLevel"='A' AND t."takeoverStatus"='confirmed'
      AND t."historicalBalanceConfirmedAt" IS NOT NULL
    JOIN public."ContractVersion" tv ON tv.id=t."contractVersionId" AND tv."contractId"=c.id
      AND tv."changeType"='original' AND tv.status IN ('effective','superseded')
      AND t."activatedAt"=tv."effectiveAt"
    WHERE c."projectId"=p_project AND (p_contract IS NULL OR c.id=p_contract)
      AND c.source='historical_takeover' AND c."voidedAt" IS NULL
      AND tv."draftData"->>'historicalTakeover'='true'
      AND tv."draftData"->>'relationship'='upward'
      AND tv."draftData"->'simpleTakeover'->>'entry'='simple_takeover'
  ), authority AS (
    SELECT h.*,
      CASE WHEN h.relationship='upward' THEN h.upward#>>'{affiliate,assignmentId}'
        ELSE h.downstream->>'affiliateAssignmentId' END AS assignment_id,
      CASE WHEN h.relationship='upward' THEN h.upward#>>'{affiliate,businessPartyVersionId}'
        ELSE h.downstream->>'affiliateBusinessPartyVersionId' END AS affiliate_version_id,
      CASE WHEN h.relationship='upward' THEN h.upward->>'companyEntityId'
        ELSE h.downstream->>'companyEntityId' END AS company_id,
      CASE WHEN h.relationship='upward' THEN h.upward->>'companyEntityVersionId'
        WHEN h.relationship='inside' THEN h.downstream->>'payerVersionId' END AS company_version_id
    FROM history h
  )
  SELECT h.id, CASE h.relationship WHEN 'upward' THEN 'upward' WHEN 'outside' THEN 'outside_fact' ELSE 'downstream' END,
    CASE WHEN EXISTS (
      SELECT FROM public."ProjectAffiliateCompanyContract" live
      WHERE live.id=h.id AND live."projectId"=p_project AND live.status='confirmed'
    ) OR EXISTS (
      SELECT FROM public."ProjectAffiliateContractFact" live
      WHERE live."ledgerId"=h.id AND live."projectId"=p_project AND live.status='confirmed' AND live."entryKind"='original'
    ) THEN NULL
    WHEN h.relationship='upward' AND affiliate.id IS NOT NULL AND company.id IS NOT NULL
      AND ((NOT h.is_simple_upward AND h.counterparty=affiliate."affiliateNameSnapshot")
        OR (h.is_simple_upward AND h.counterparty=company."companyNameSnapshot"))
      AND h.upward#>>'{affiliate,name}'=affiliate."affiliateNameSnapshot"
      AND h.upward->>'companyName'=company."companyNameSnapshot"
    THEN jsonb_build_object(
      'relationship','upward','name',h.name,'signingParty',affiliate."affiliateNameSnapshot",
      'counterparty',company."companyNameSnapshot",'payerKind','construction_enterprise',
      'payerVersionId',h.affiliate_version_id,'counterpartyKind','participating_company',
      'counterpartyVersionId',h.company_version_id,'companyEntityId',h.company_id,
      'affiliateAssignmentId',h.assignment_id,'affiliateBusinessPartyVersionId',h.affiliate_version_id,
      'sourceRecordId',h.version_id,'sourceVersion',h."versionNo",'contractTypeKey',h."contractTypeKey",
      'historicalTakeoverId',h.takeover_id)
    WHEN NOT h.is_simple_upward AND h.relationship IN ('inside','outside') AND h.downstream->>'status'='verified'
      AND h.downstream->>'relationship'=h.relationship AND affiliate.id IS NOT NULL
      AND partner.snapshot->>'name'=h.counterparty AND h.facts->>'counterpartyVersionId'=partner.id
      AND h.downstream->>'counterparty'=h.counterparty AND h.downstream->>'counterpartyKind'='downstream_counterparty'
      AND (
        (h.relationship='inside' AND company.id IS NOT NULL
          AND h.downstream->>'signingParty'=company."companyNameSnapshot"
          AND h.downstream->>'payerKind'='participating_company')
        OR
        (h.relationship='outside' AND h.company_id IS NULL
          AND h.downstream->>'payerKind'='construction_enterprise'
          AND h.downstream->>'payerVersionId'=h.affiliate_version_id
          AND h.facts->>'signingPartyVersionId'=h.affiliate_version_id
          AND h.downstream->>'signingParty'=affiliate."affiliateNameSnapshot"
          AND partner."businessPartyId"<>affiliate."businessPartyId")
      )
    THEN h.downstream - 'status' || jsonb_build_object(
      'name',h.name,'sourceRecordId',h.version_id,'sourceVersion',h."versionNo",'contractTypeKey',h."contractTypeKey",
      'historicalTakeoverId',h.takeover_id)
    END
  FROM authority h
  LEFT JOIN public."ProjectAffiliateAssignment" affiliate
    ON affiliate.id=h.assignment_id AND affiliate."projectId"=p_project
      AND affiliate."businessPartyVersionId"=h.affiliate_version_id AND affiliate."effectiveFrom"<=h.affiliate_ts
      AND (affiliate."endedAt" IS NULL OR affiliate."endedAt">h.affiliate_ts)
  LEFT JOIN public."BusinessPartyVersion" partner ON partner.id=h.downstream->>'counterpartyVersionId'
  LEFT JOIN public."ProjectParticipatingCompany" company ON company."projectId"=p_project
    AND company."companyEntityId"=h.company_id AND company."companyEntityVersionId"=h.company_version_id
    AND company."effectiveFrom"<=h.company_day AND (company."endedAt" IS NULL OR company."endedAt">h.company_day)
$source$;
REVOKE ALL ON FUNCTION public.jg_historical_signed_settlement_source_v1(text,text) FROM PUBLIC;

-- =============================================================================
-- 8. In-place hash-checked patches for 4 signed-settlement SECURITY DEFINER RPCs:
--    - Exclude direct-payment contracts (downstream & outside_fact)
--    - Populate upward ProjectAffiliateCompanyContract.contractType in review snapshot
--    - Preserve OID, owner, SECURITY DEFINER, search_path, and jiangkong_runtime ACL
-- =============================================================================
CREATE FUNCTION pg_temp.jg_patch_signed_settlement_other_contract_v1(
  routine regprocedure, old_hash text, new_hash text, replacements text[][]
) RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $patch$
DECLARE
  before_row record;
  current_hash text;
  updated text;
  replacement text[];
BEGIN
  SELECT p.prosrc, pg_get_functiondef(p.oid) AS definition, to_jsonb(p) - 'prosrc' AS metadata
    INTO STRICT before_row
    FROM pg_proc p
   WHERE p.oid = routine::oid AND p.prosecdef;
  current_hash := encode(sha256(convert_to(before_row.prosrc, 'UTF8')), 'hex');
  IF current_hash = new_hash THEN
    RETURN;
  END IF;
  IF current_hash <> old_hash THEN
    RAISE EXCEPTION 'signed settlement other-contract routine predecessor drift: %', routine::text
      USING ERRCODE = '55000';
  END IF;
  updated := before_row.prosrc;
  FOREACH replacement SLICE 1 IN ARRAY replacements LOOP
    IF length(updated) - length(replace(updated, replacement[1], '')) <> length(replacement[1]) THEN
      RAISE EXCEPTION 'signed settlement other-contract routine anchor drift: %', routine::text
        USING ERRCODE = '55000';
    END IF;
    updated := replace(updated, replacement[1], replacement[2]);
  END LOOP;
  IF length(before_row.definition) - length(replace(before_row.definition, before_row.prosrc, '')) <> length(before_row.prosrc)
    OR encode(sha256(convert_to(updated, 'UTF8')), 'hex') <> new_hash THEN
    RAISE EXCEPTION 'signed settlement other-contract routine successor drift: %', routine::text
      USING ERRCODE = '55000';
  END IF;
  EXECUTE replace(before_row.definition, before_row.prosrc, updated);
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p
     WHERE p.oid = routine::oid
       AND p.prosrc = updated
       AND (to_jsonb(p) - 'prosrc') = before_row.metadata
  ) THEN
    RAISE EXCEPTION 'signed settlement other-contract routine postimage metadata drift: %', routine::text
      USING ERRCODE = '55000';
  END IF;
END;
$patch$;

SELECT pg_temp.jg_patch_signed_settlement_other_contract_v1(
  'public.jg_save_signed_settlement_draft_v1(text,text,text,integer,text,text,text,text,text,text,text)'::regprocedure,
  'abda6a5843cc80510e8b662a88a6f45dd4057d05221e6efb2c23ffc7b5bae0b7',
  '38098214d594b6d2b54248663c1f20dcef1b833e6b31c120ccd3f6b11e55b474',
  ARRAY[
    ARRAY[$old$    SELECT v."signingSubjectType",v."companyEntityIdSnapshot",v."companyEntityVersionId",
      v."affiliateAssignmentId",v."affiliateBusinessPartyVersionId" INTO version$old$,$new$    SELECT v."signingSubjectType",v."companyEntityIdSnapshot",v."companyEntityVersionId",
      v."affiliateAssignmentId",v."affiliateBusinessPartyVersionId",v."settlementMode",c."contractTypeKey" INTO version$new$],
    ARRAY[$old$    IF NOT FOUND OR NOT coalesce(
      (version."signingSubjectType"='our_company' AND (nullif(version."companyEntityIdSnapshot",'') IS NOT NULL OR nullif(version."companyEntityVersionId",'') IS NOT NULL))
      OR (version."signingSubjectType"='affiliate' AND nullif(version."affiliateAssignmentId",'') IS NOT NULL AND nullif(version."affiliateBusinessPartyVersionId",'') IS NOT NULL),false)
    THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_DRAFT_CONTRACT' USING ERRCODE='P0002'; END IF;$old$,$new$    IF NOT FOUND OR version."settlementMode"='direct_payment' OR version."contractTypeKey"='general_direct_payment' OR NOT coalesce(
      (version."signingSubjectType"='our_company' AND (nullif(version."companyEntityIdSnapshot",'') IS NOT NULL OR nullif(version."companyEntityVersionId",'') IS NOT NULL))
      OR (version."signingSubjectType"='affiliate' AND nullif(version."affiliateAssignmentId",'') IS NOT NULL AND nullif(version."affiliateBusinessPartyVersionId",'') IS NOT NULL),false)
    THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_DRAFT_CONTRACT' USING ERRCODE='P0002'; END IF;$new$],
    ARRAY[$old$    PERFORM FROM public."ProjectAffiliateContractFact" c WHERE c."projectId"=p_project AND c."ledgerId"=p_contract
      AND c."entryKind"='original' AND c.status='confirmed' FOR SHARE OF c;$old$,$new$    PERFORM FROM public."ProjectAffiliateContractFact" c WHERE c."projectId"=p_project AND c."ledgerId"=p_contract
      AND c."entryKind"='original' AND c.status='confirmed' AND c."contractType"<>'general_direct_payment' FOR SHARE OF c;$new$]
  ]);

SELECT pg_temp.jg_patch_signed_settlement_other_contract_v1(
  'public.jg_submit_signed_settlement_draft_v1(text,text,text,integer,text,text)'::regprocedure,
  '97b25a1c285f8fa1cfc0438017ba97e28b447a3236578e900ae29d187a2151ed',
  '4375b76901d1587675b22249123ed573928cc923e564baf0cd3980014b4989d5',
  ARRAY[
    ARRAY[$old$    SELECT v."signingSubjectType",v."companyEntityIdSnapshot",v."companyEntityVersionId",
      v."affiliateAssignmentId",v."affiliateBusinessPartyVersionId" INTO version$old$,$new$    SELECT v."signingSubjectType",v."companyEntityIdSnapshot",v."companyEntityVersionId",
      v."affiliateAssignmentId",v."affiliateBusinessPartyVersionId",v."settlementMode",c."contractTypeKey" INTO version$new$],
    ARRAY[$old$    IF NOT FOUND OR NOT coalesce(
      (version."signingSubjectType"='our_company' AND (nullif(version."companyEntityIdSnapshot",'') IS NOT NULL OR nullif(version."companyEntityVersionId",'') IS NOT NULL))
      OR (version."signingSubjectType"='affiliate' AND nullif(version."affiliateAssignmentId",'') IS NOT NULL AND nullif(version."affiliateBusinessPartyVersionId",'') IS NOT NULL),false)
    THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_SUBMIT_CONTRACT' USING ERRCODE='P0002'; END IF;$old$,$new$    IF NOT FOUND OR version."settlementMode"='direct_payment' OR version."contractTypeKey"='general_direct_payment' OR NOT coalesce(
      (version."signingSubjectType"='our_company' AND (nullif(version."companyEntityIdSnapshot",'') IS NOT NULL OR nullif(version."companyEntityVersionId",'') IS NOT NULL))
      OR (version."signingSubjectType"='affiliate' AND nullif(version."affiliateAssignmentId",'') IS NOT NULL AND nullif(version."affiliateBusinessPartyVersionId",'') IS NOT NULL),false)
    THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_SUBMIT_CONTRACT' USING ERRCODE='P0002'; END IF;$new$],
    ARRAY[$old$      PERFORM FROM public."ProjectAffiliateContractFact" c WHERE c."projectId"=p_project AND c."ledgerId"=draft."contractId"
        AND c."entryKind"='original' AND c.status='confirmed' FOR SHARE OF c;$old$,$new$      PERFORM FROM public."ProjectAffiliateContractFact" c WHERE c."projectId"=p_project AND c."ledgerId"=draft."contractId"
        AND c."entryKind"='original' AND c.status='confirmed' AND c."contractType"<>'general_direct_payment' FOR SHARE OF c;$new$]
  ]);

SELECT pg_temp.jg_patch_signed_settlement_other_contract_v1(
  'public.jg_review_signed_settlement_draft_v1(text,text,text,integer,text,text,boolean,text,text)'::regprocedure,
  '05fbb37f45cc8b3a19a695d9e410b5f9725be11537c8497e9e34233aee73ca57',
  '54f0ac68db1aeab3a4b164eca01ffa6a3792afd05d0bba9776aebd6c4ae70c4b',
  ARRAY[
    ARRAY[$old$    SELECT v.id,v."versionNo",c.name,c.counterparty,c."contractTypeKey",v."signingSubjectType",v."companyEntityIdSnapshot",
      v."companyEntityVersionId",v."affiliateAssignmentId",v."affiliateBusinessPartyVersionId",v."affiliateNameSnapshot",
      v."companyEntityNameSnapshot" INTO version$old$,$new$    SELECT v.id,v."versionNo",c.name,c.counterparty,c."contractTypeKey",v."settlementMode",v."signingSubjectType",v."companyEntityIdSnapshot",
      v."companyEntityVersionId",v."affiliateAssignmentId",v."affiliateBusinessPartyVersionId",v."affiliateNameSnapshot",
      v."companyEntityNameSnapshot" INTO version$new$],
    ARRAY[$old$    IF NOT FOUND OR NOT coalesce(
      (version."signingSubjectType"='our_company' AND (nullif(version."companyEntityIdSnapshot",'') IS NOT NULL OR nullif(version."companyEntityVersionId",'') IS NOT NULL))
      OR (version."signingSubjectType"='affiliate' AND nullif(version."affiliateAssignmentId",'') IS NOT NULL AND nullif(version."affiliateBusinessPartyVersionId",'') IS NOT NULL),false)
    THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_REVIEW_CONTRACT' USING ERRCODE='P0002'; END IF;$old$,$new$    IF NOT FOUND OR version."settlementMode"='direct_payment' OR version."contractTypeKey"='general_direct_payment' OR NOT coalesce(
      (version."signingSubjectType"='our_company' AND (nullif(version."companyEntityIdSnapshot",'') IS NOT NULL OR nullif(version."companyEntityVersionId",'') IS NOT NULL))
      OR (version."signingSubjectType"='affiliate' AND nullif(version."affiliateAssignmentId",'') IS NOT NULL AND nullif(version."affiliateBusinessPartyVersionId",'') IS NOT NULL),false)
    THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_REVIEW_CONTRACT' USING ERRCODE='P0002'; END IF;$new$],
    ARRAY[$old$        WHERE c."projectId"=p_project AND c."ledgerId"=draft."contractId" AND c."entryKind"='original' AND c.status='confirmed'
        LIMIT 1 FOR SHARE OF c;$old$,$new$        WHERE c."projectId"=p_project AND c."ledgerId"=draft."contractId" AND c."entryKind"='original' AND c.status='confirmed' AND c."contractType"<>'general_direct_payment'
        LIMIT 1 FOR SHARE OF c;$new$],
    ARRAY[$old$        'relationship','upward','sourceRecordId',c.id,'sourceVersion',c."documentVersion",'contractTypeKey',NULL,$old$,$new$        'relationship','upward','sourceRecordId',c.id,'sourceVersion',c."documentVersion",'contractTypeKey',c."contractType",$new$]
  ]);

SELECT pg_temp.jg_patch_signed_settlement_other_contract_v1(
  'public.jg_signed_settlement_contract_read_v1(text,text,text,text,text,text,text)'::regprocedure,
  '4a7c406130c883f8b35376b006158b18649d6012924cf9f2c1b1396c560680a4',
  'eab9e6bf21099a2cb449313727a52ffd259930dd49e12d01e05c3e6806aafde1',
  ARRAY[
    ARRAY[$old$    SELECT FROM public."ProjectAffiliateContractFact" c WHERE c."projectId"=p_project AND c."ledgerId"=p_contract
      AND c."entryKind"='original' AND c.status='confirmed'$old$,$new$    SELECT FROM public."ProjectAffiliateContractFact" c WHERE c."projectId"=p_project AND c."ledgerId"=p_contract
      AND c."entryKind"='original' AND c.status='confirmed' AND c."contractType"<>'general_direct_payment'$new$],
    ARRAY[$old$      SELECT v.id,v."signingSubjectType",v."companyEntityIdSnapshot",v."companyEntityVersionId",
        v."affiliateAssignmentId",v."affiliateBusinessPartyVersionId",v."affiliateNameSnapshot",v."companyEntityNameSnapshot"
      FROM public."ContractVersion" v WHERE v."contractId"=c.id AND v.status='effective'$old$,$new$      SELECT v.id,v."settlementMode",v."signingSubjectType",v."companyEntityIdSnapshot",v."companyEntityVersionId",
        v."affiliateAssignmentId",v."affiliateBusinessPartyVersionId",v."affiliateNameSnapshot",v."companyEntityNameSnapshot"
      FROM public."ContractVersion" v WHERE v."contractId"=c.id AND v.status='effective'$new$],
    ARRAY[$old$    WHERE c."projectId"=p_project AND c."voidedAt" IS NULL
      AND (p_view='picker' OR (p_kind='downstream' AND c.id=p_contract))$old$,$new$    WHERE c."projectId"=p_project AND c."voidedAt" IS NULL
      AND v."settlementMode" IS DISTINCT FROM 'direct_payment'
      AND c."contractTypeKey" IS DISTINCT FROM 'general_direct_payment'
      AND (p_view='picker' OR (p_kind='downstream' AND c.id=p_contract))$new$],
    ARRAY[$old$    WHERE c."projectId"=p_project AND c."entryKind"='original' AND c.status='confirmed'
      AND (p_view='picker' OR (p_kind='outside_fact' AND c."ledgerId"=p_contract))$old$,$new$    WHERE c."projectId"=p_project AND c."entryKind"='original' AND c.status='confirmed'
      AND c."contractType"<>'general_direct_payment'
      AND (p_view='picker' OR (p_kind='outside_fact' AND c."ledgerId"=p_contract))$new$]
  ]);

DROP FUNCTION pg_temp.jg_patch_signed_settlement_other_contract_v1(regprocedure,text,text,text[][]);

COMMIT;
