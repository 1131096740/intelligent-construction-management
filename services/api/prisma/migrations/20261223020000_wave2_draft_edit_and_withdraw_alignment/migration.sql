-- Migration #418: Wave 2 draft editing & pre-first-approval withdrawal alignment
-- Strictly backward-compatible forward migration covering 12 database alignments:
--   1. PaymentRequest & PaymentRequestAgreementSnapshot: allow draft/rejected/withdrawn
--      (with approvedAmountCents IS NULL) to edit contract/source/due-basis fields and
--      refresh/delete agreement snapshots; keep approved/pending-payment/paid 100% immutable.
--   2. SignedContractSettlement: upgrade jg_save_signed_settlement_draft_v1 (preserving
--      SECURITY DEFINER, signature & jiangkong_runtime EXECUTE) to allow draft/returned
--      same-project contract switch (keeping matching attachments) and cross-project move
--      (checking actor permission on both old & new projects and clearing old-project
--      attachments before updating projectId) without weakening jg_guard_signed_settlement_attachment.
--   3. ContractWorkCompletion: upgrade jg_contract_work_completion_approval_v1 (based on #417)
--      with operation = 'withdraw' (in_approval, applicant only, currentNodeIndex = 0,
--      zero approve logs / zero approvedRoleKeys -> completion='draft', ApprovalInstance='withdrawn',
--      ApprovalActionLog(action='withdraw')).
--   4. TemporaryContractAdvance & TemporaryContractAdvanceExpenseConversion: extend status_check
--      with 'draft' (and 'abandoned' on conversion table).
--   5. ProjectFinancingQuota & ProjectSettlementExceptionQuota: extend status_check with
--      'draft'/'abandoned', relax ApprovalInstance_project_financing_quota_lifecycle_key to
--      exclude 'withdrawn' rounds for resubmission, and update
--      project_financing_quota_request_immutable_guard() for approval_pending->draft and draft edits.
--   6. ActualPurchaseBatchCorrection: extend status_check & confirm_state_check with
--      'draft'/'abandoned', and update jg_actual_purchase_batch_correction_guard() for
--      pending_confirm->draft and draft edits/resubmit/abandon while keeping confirmed immutable.
--   7. OutboundLoan: extend OutboundLoan_mode_tuple_chk with 'draft'/'abandoned' and update
--      jg_outbound_loan_immutable() for approval_pending->draft and draft edits/resubmit/abandon
--      while keeping approved_pending_disbursement/partially_disbursed/disbursed immutable.
--   8. CompanyTransfer: extend status CHECK with 'draft'/'abandoned', update
--      guard_company_transfer() and guard_company_proxy_repayment_approval() for submitted->draft
--      and draft edits/resubmit/abandon (keeping approved/rejected/withdrawn immutable; draft/abandoned
--      occupy zero original debt capacity).
--   9. RegisteredPrincipalReturnApplication: allow nullable approvalInstanceId in draft/abandoned,
--      extend status CHECK & RegisteredPrincipalReturnCommand_action_check, update
--      jg_registered_principal_return_immutable() and jg_registered_principal_return_application_check()
--      for pending->draft and draft edits/resubmit/abandon (keeping approved/partially_paid/paid
--      immutable; draft/abandoned occupy zero principal capacity; draft->pending re-enforces
--      both origin and contributor rolling caps).
--  10. OutboundLoanWriteOff: allow nullable approvalInstanceId in draft/abandoned, extend
--      OutboundLoanWriteOff_status_tuple_chk, update jg_outbound_loan_write_off_immutable()
--      for approval_pending->draft and draft edits/resubmit/abandon (keeping approved/rejected immutable).
--  11. ProjectExpenseRequest: extend ProjectExpenseRequest_status_check with 'draft'/'abandoned'.
--  12. FundExecutionCase & FundExecutionCommandReceipt & assert_fund_execution_case_contract(text):
--      support auditAction = 'withdraw_case' (submitted->draft by submitter before any approve log,
--      with ApprovalInstance='withdrawn' and ApprovalActionLog(action='withdraw')).
--
-- Safety invariants:
--   - Single transaction, idempotent forward DDL; ZERO mutations to existing business rows.
--   - Leaves all SHA-256-pinned tables, jg_file_business_binding_columns(), and FileObject
--     triggers 100% untouched.
--   - Pins SET search_path and REVOKE ALL FROM PUBLIC on every replaced function.

BEGIN;
SET LOCAL search_path TO pg_catalog, public, pg_temp;

-- =============================================================================
-- 1. PaymentRequest & PaymentRequestAgreementSnapshot
-- =============================================================================
CREATE OR REPLACE FUNCTION public.jg_guard_payment_text_agreement_v1() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  is_editable_draft boolean;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW."id" IS DISTINCT FROM OLD."id" THEN
      RAISE EXCEPTION '付款申请冻结的合同约定不可变更' USING ERRCODE = '23514';
    END IF;

    is_editable_draft := (
      OLD."status" IN ('draft', 'approval_rejected', 'withdrawn')
      AND OLD."approvedAmountCents" IS NULL
    );

    IF NOT is_editable_draft THEN
      IF NEW."contractDueBasis" IS DISTINCT FROM OLD."contractDueBasis" OR (
        OLD."contractDueBasis" IS NOT NULL AND
        (NEW."projectId", NEW."contractId", NEW."contractVersionId", NEW."paymentTermsVersionId", NEW."paymentSubjectType")
          IS DISTINCT FROM
        (OLD."projectId", OLD."contractId", OLD."contractVersionId", OLD."paymentTermsVersionId", OLD."paymentSubjectType")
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

    -- Editable draft/rejected/withdrawn without approval: cannot directly set approvedAmountCents or paidAmountCents.
    IF (OLD."contractDueBasis" IS NOT NULL OR NEW."contractDueBasis" IS NOT NULL)
       AND (NEW."approvedAmountCents" IS NOT NULL OR NEW."paidAmountCents" <> 0) THEN
      RAISE EXCEPTION '付款申请的批准金额不可变更' USING ERRCODE = '23514';
    END IF;

    IF NEW."contractDueBasis" IS NOT NULL
       AND NEW."status" IN ('draft', 'approval_pending')
       AND (
         NEW."status" = 'approval_pending'
         OR NEW."contractDueBasis" IS DISTINCT FROM OLD."contractDueBasis"
         OR (NEW."projectId", NEW."contractId", NEW."contractVersionId", NEW."paymentTermsVersionId", NEW."paymentSubjectType")
              IS DISTINCT FROM
            (OLD."projectId", OLD."contractId", OLD."contractVersionId", OLD."paymentTermsVersionId", OLD."paymentSubjectType")
       ) THEN
      PERFORM 1 FROM public."Contract" contract WHERE contract."id" = NEW."contractId" FOR UPDATE;
      IF NOT EXISTS (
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
  END IF;

  IF NEW."contractDueBasis" IS NOT NULL THEN
    -- The same contract lock orders approval of signed changes and freezing a new request.
    PERFORM 1 FROM public."Contract" contract WHERE contract."id" = NEW."contractId" FOR UPDATE;
    IF NEW."status" NOT IN ('draft', 'approval_pending')
       OR NEW."approvedAmountCents" IS NOT NULL OR NEW."paidAmountCents" <> 0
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

CREATE OR REPLACE FUNCTION public.jg_payment_agreement_snapshot_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."paymentRequestId" IS DISTINCT FROM OLD."paymentRequestId" THEN
    RAISE EXCEPTION '付款申请提交时的付款约定不可修改或删除' USING ERRCODE = '23514';
  END IF;

  IF pg_catalog.current_setting('jg.payment_agreement_snapshot_refresh', true) = OLD."paymentRequestId" THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public."PaymentRequest" req
    WHERE req."id" = OLD."paymentRequestId"
      AND req."status" IN ('draft', 'approval_rejected', 'withdrawn')
      AND req."approvedAmountCents" IS NULL
  ) THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;

  RAISE EXCEPTION '付款申请提交时的付款约定不可修改或删除' USING ERRCODE = '23514';
END;
$$;
REVOKE ALL ON FUNCTION public.jg_payment_agreement_snapshot_immutable() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.jg_freeze_signed_payment_agreement_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NOT (
      OLD."status" IN ('draft', 'approval_rejected', 'withdrawn')
      AND OLD."approvedAmountCents" IS NULL
    ) THEN
      RETURN NEW;
    END IF;
    IF NEW."contractId" IS NOT DISTINCT FROM OLD."contractId"
       AND NEW."contractVersionId" IS NOT DISTINCT FROM OLD."contractVersionId"
       AND NEW."paymentTermsVersionId" IS NOT DISTINCT FROM OLD."paymentTermsVersionId"
       AND NEW."contractDueBasis" IS NOT DISTINCT FROM OLD."contractDueBasis"
       AND NOT (OLD."status" <> 'approval_pending' AND NEW."status" = 'approval_pending')
    THEN
      RETURN NEW;
    END IF;

    PERFORM pg_catalog.set_config('jg.payment_agreement_snapshot_refresh', NEW."id", true);
    DELETE FROM public."PaymentRequestAgreementSnapshot" WHERE "paymentRequestId" = NEW."id";
    PERFORM pg_catalog.set_config('jg.payment_agreement_snapshot_refresh', '', true);
  END IF;

  IF NEW."contractId" IS NOT NULL THEN
    INSERT INTO public."PaymentRequestAgreementSnapshot" ("paymentRequestId", "agreementText")
    SELECT NEW."id", change."paymentAgreementText"
    FROM public."ContractSignedChange" AS change
    WHERE change."contractId" = NEW."contractId" AND change."status" = 'approved'
      AND change."paymentAgreementText" IS NOT NULL
    ORDER BY change."sequenceNo" DESC LIMIT 1;
    IF NOT FOUND AND NEW."contractDueBasis" = 'text_agreement_v1' THEN
      INSERT INTO public."PaymentRequestAgreementSnapshot" ("paymentRequestId", "agreementText")
      SELECT NEW."id", terms."originalText" FROM public."PaymentTermsVersion" terms
      WHERE terms."id" = NEW."paymentTermsVersionId" AND terms."contractVersionId" = NEW."contractVersionId";
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.jg_freeze_signed_payment_agreement_v1() FROM PUBLIC;

DROP TRIGGER IF EXISTS jg_freeze_signed_payment_agreement ON public."PaymentRequest";
CREATE TRIGGER jg_freeze_signed_payment_agreement
  AFTER INSERT OR UPDATE OF "contractId", "contractVersionId", "paymentTermsVersionId", "contractDueBasis", "status"
  ON public."PaymentRequest"
  FOR EACH ROW EXECUTE FUNCTION public.jg_freeze_signed_payment_agreement_v1();

-- =============================================================================
-- 2. SignedContractSettlement: jg_save_signed_settlement_draft_v1
-- =============================================================================
CREATE OR REPLACE FUNCTION public.jg_save_signed_settlement_draft_v1(
  p_project text, p_actor text, p_settlement text, p_revision integer, p_kind text, p_contract text,
  p_number text, p_amount text, p_file_json text, p_expiry text, p_proof text
)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $save$
DECLARE
  key_bytes bytea;
  payload bytea;
  now_seconds bigint := floor(extract(epoch FROM clock_timestamp()))::bigint;
  version record;
  historical record;
  draft public."SignedContractSettlement"%ROWTYPE;
  files text[];
  files_json jsonb;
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
      'signed_settlement_draft_save_v1',current_database()::text,session_user::text,
      pg_current_xact_id()::text,pg_backend_pid()::text,p_expiry,
      p_project,p_actor,p_settlement,p_revision::text,p_kind,p_contract,p_number,p_amount,p_file_json
    ]) WITH ORDINALITY fields(value,ordinal);
  IF key_bytes IS NULL OR encode(public.hmac(payload,key_bytes,'sha256'),'hex') IS DISTINCT FROM p_proof
  THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_DRAFT_WITNESS' USING ERRCODE='42501'; END IF;

  IF NOT coalesce(p_kind IN ('downstream','outside_fact','upward'),false)
    OR (p_number IS NOT NULL AND (length(p_number)>100 OR btrim(p_number)=''))
    OR (p_amount IS NOT NULL AND p_amount !~ '^-?(0|[1-9][0-9]{0,19})\.[0-9]{4}$')
    OR (p_settlement IS NULL AND p_revision IS NOT NULL)
    OR (p_settlement IS NOT NULL AND NOT coalesce(p_revision>0,false))
  THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_DRAFT_INPUT' USING ERRCODE='22023'; END IF;
  files_json := p_file_json::jsonb;
  IF jsonb_typeof(files_json) IS DISTINCT FROM 'array' OR jsonb_array_length(files_json)>30
    OR EXISTS (SELECT FROM jsonb_array_elements(files_json) f(value) WHERE jsonb_typeof(f.value)<>'string')
  THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_DRAFT_INPUT' USING ERRCODE='22023'; END IF;
  files := ARRAY(SELECT jsonb_array_elements_text(files_json));
  IF cardinality(files)<>(SELECT count(DISTINCT f.id) FROM unnest(files) f(id))
    OR EXISTS (SELECT FROM unnest(files) f(id) WHERE btrim(f.id)='' OR length(f.id)>128)
  THEN RAISE EXCEPTION 'SIGNED_SETTLEMENT_DRAFT_INPUT' USING ERRCODE='22023'; END IF;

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
    INSERT INTO public."SignedContractSettlement"(id,"projectId","contractKind","contractId","ownerUserId",number,"amountYuan","createdAt","updatedAt")
      VALUES(gen_random_uuid()::text,p_project,p_kind,p_contract,p_actor,p_number,p_amount::numeric,changed_at,changed_at)
      RETURNING * INTO draft;
  ELSE
    IF project_changed THEN
      -- Cross-project move: remove attachments bound under the previous project path before updating projectId.
      DELETE FROM public."SignedContractSettlementAttachment" a WHERE a."settlementId"=draft.id;
    END IF;
    UPDATE public."SignedContractSettlement" s
      SET state='draft',"projectId"=p_project,"contractKind"=p_kind,"contractId"=p_contract,
          number=p_number,"amountYuan"=p_amount::numeric,revision=s.revision+1,"updatedAt"=changed_at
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
    'amountYuan',draft."amountYuan"::text,'confirmationNo',draft."confirmationNo"::text,'attachments',attachments,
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
$save$;
REVOKE ALL ON FUNCTION public.jg_save_signed_settlement_draft_v1(text,text,text,integer,text,text,text,text,text,text,text) FROM PUBLIC;

-- =============================================================================
-- 3. ContractWorkCompletion: jg_contract_work_completion_approval_v1 (+ withdraw)
-- =============================================================================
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
  duty_idx int;
  decision text;
  valid_duty_order boolean;
  target_node jsonb;
  expected_nodes jsonb;
  withdraw_reason text;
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
        'flowType',round."flowType",'applicantUserId',round."applicantUserId",'currentNodeIndex',round."currentNodeIndex",
        'frozenNodes',round."frozenNodes") END);
  END IF;

  IF current_setting('jg.contract_work_completion_approval_lock',true) IS DISTINCT FROM phase_witness THEN
    RAISE EXCEPTION '履约确认缺少本事务锁' USING ERRCODE='42501';
  END IF;
  PERFORM set_config('jg.contract_work_completion_approval_lock','',true);
  data := coalesce(nullif(btrim(payload),''),'{}')::jsonb;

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

  IF operation='withdraw' THEN
    IF saved.status<>'in_approval' OR round.id IS NULL OR round.status<>'in_progress'
       OR (nullif(data->>'roundId','') IS NOT NULL AND round.id IS DISTINCT FROM data->>'roundId') THEN
      RAISE EXCEPTION '原履约确认轮次已变化' USING ERRCODE='23514';
    END IF;
    IF round."applicantUserId" IS DISTINCT FROM actor_id THEN
      RAISE EXCEPTION '只有发起人可以撤回审批' USING ERRCODE='42501';
    END IF;
    IF round."currentNodeIndex" <> 0
       OR EXISTS (
         SELECT 1 FROM public."ApprovalActionLog" l
         WHERE l."approvalInstanceId" = round.id AND l.action = 'approve'
       )
       OR EXISTS (
         SELECT 1 FROM jsonb_array_elements(
           CASE WHEN jsonb_typeof(round."frozenNodes") = 'array' THEN round."frozenNodes" ELSE '[]'::jsonb END
         ) AS n(node)
         WHERE coalesce(jsonb_array_length(n.node->'approvedRoleKeys'), 0) > 0
       ) THEN
      RAISE EXCEPTION '首个审批节点已处理，不能撤回' USING ERRCODE='23514';
    END IF;
    action_id := gen_random_uuid()::text;
    withdraw_reason := nullif(btrim(coalesce(data->>'reason', data->>'comment', '')), '');
    INSERT INTO public."ApprovalActionLog" (id,"approvalInstanceId","actorUserId","approvedRoleKey","representedUserId",action,comment,metadata)
    VALUES (action_id, round.id, actor_id, NULL, NULL, 'withdraw', withdraw_reason,
      coalesce(data->'metadata', '{}'::jsonb) || jsonb_build_object('nodeIndex', 0));
    UPDATE public."ApprovalInstance" SET status='withdrawn', "updatedAt"=CURRENT_TIMESTAMP WHERE id=round.id;
    UPDATE public."ContractWorkCompletion" SET status='draft' WHERE id=saved.id;
    INSERT INTO public."AuditLog" (id,"actorUserId",action,"businessType","businessId",metadata)
    VALUES (gen_random_uuid()::text, actor_id, 'contract.work_completion.withdraw', 'contract_work_completion', saved.id,
      jsonb_build_object('approvalInstanceId', round.id, 'contractVersionId', version_id,
        'approvalActionId', action_id, 'reason', withdraw_reason));
    RETURN jsonb_build_object('id', saved.id, 'approvalInstanceId', round.id, 'status', 'draft');
  END IF;

  decision := data->>'decision';
  IF operation<>'review' OR round.id IS DISTINCT FROM data->>'roundId' OR saved.status<>'in_approval'
    OR round.status<>'in_progress'
    OR NOT coalesce(decision IN ('approve','reject','return_to_previous'),false)
    OR NOT coalesce(data->>'dutyIndex' IN ('0','1','2'),false)
    OR jsonb_typeof(round."frozenNodes") IS DISTINCT FROM 'array'
    OR jsonb_array_length(round."frozenNodes") <> 3
  THEN RAISE EXCEPTION '原履约确认轮次已变化' USING ERRCODE='23514'; END IF;

  duty_idx := (data->>'dutyIndex')::int;
  valid_duty_order := (
    (round."frozenNodes"->0->'roleKeys' = '["project_manager"]'::jsonb
      AND round."frozenNodes"->1->'roleKeys' = '["contract_director"]'::jsonb
      AND round."frozenNodes"->2->'roleKeys' IN ('["finance_director"]'::jsonb,'["finance_staff","finance_director"]'::jsonb))
    OR
    (round."frozenNodes"->0->'roleKeys' = '["contract_director"]'::jsonb
      AND round."frozenNodes"->1->'roleKeys' = '["project_manager"]'::jsonb
      AND round."frozenNodes"->2->'roleKeys' IN ('["finance_director"]'::jsonb,'["finance_staff","finance_director"]'::jsonb))
  );
  target_node := round."frozenNodes"->duty_idx;
  IF NOT coalesce(valid_duty_order,false)
    OR NOT coalesce((target_node->'roleKeys') ? (data->>'approvedRoleKey'),false)
    OR coalesce(jsonb_array_length(target_node->'approvedRoleKeys'),0) <> 0
  THEN RAISE EXCEPTION '原履约确认轮次已变化' USING ERRCODE='23514'; END IF;

  IF decision = 'return_to_previous' THEN
    IF round."frozenNodes"->0->>'executionMode' IS DISTINCT FROM 'serial'
      OR duty_idx < 1
      OR (data->>'nextIndex') IS DISTINCT FROM (duty_idx - 1)::text
      OR nullif(btrim(data->>'comment'),'') IS NULL
    THEN RAISE EXCEPTION '原履约确认轮次已变化' USING ERRCODE='23514'; END IF;
    expected_nodes := jsonb_set(round."frozenNodes", ARRAY[(duty_idx - 1)::text, 'approvedRoleKeys'], '[]'::jsonb);
    IF data->'nodes' IS DISTINCT FROM expected_nodes THEN
      RAISE EXCEPTION '原履约确认轮次已变化' USING ERRCODE='23514';
    END IF;
    next_status := 'in_approval';
  ELSIF decision = 'reject' THEN
    IF data->'nodes' IS DISTINCT FROM round."frozenNodes" THEN
      RAISE EXCEPTION '原履约确认轮次已变化' USING ERRCODE='23514';
    END IF;
    next_status := 'draft';
  ELSE
    expected_nodes := jsonb_set(round."frozenNodes", ARRAY[duty_idx::text, 'approvedRoleKeys'], jsonb_build_array(data->>'approvedRoleKey'));
    IF data->'nodes' IS DISTINCT FROM expected_nodes THEN
      RAISE EXCEPTION '原履约确认轮次已变化' USING ERRCODE='23514';
    END IF;
    next_status := CASE
      WHEN coalesce(jsonb_array_length(data->'nodes'->0->'approvedRoleKeys'),0) > 0
       AND coalesce(jsonb_array_length(data->'nodes'->1->'approvedRoleKeys'),0) > 0
       AND coalesce(jsonb_array_length(data->'nodes'->2->'approvedRoleKeys'),0) > 0
      THEN 'confirmed' ELSE 'in_approval' END;
  END IF;

  action_id := gen_random_uuid()::text;
  INSERT INTO public."ApprovalActionLog" (id,"approvalInstanceId","actorUserId","approvedRoleKey","representedUserId",action,comment,metadata)
  VALUES (action_id,round.id,actor_id,data->>'approvedRoleKey',data->>'representedUserId',
    decision,data->>'comment',data->'metadata' || jsonb_build_object('nodeIndex',duty_idx));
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
  VALUES (gen_random_uuid()::text,actor_id,'contract.work_completion.' || decision,
    'contract_work_completion',saved.id,data->'metadata' || jsonb_build_object('approvalInstanceId',round.id,
      'nodeIndex',duty_idx,'representedUserId',data->>'representedUserId','approvalActionId',action_id));
  RETURN jsonb_build_object('id',saved.id,'approvalInstanceId',round.id,'status',next_status);
END;
$$;
REVOKE ALL ON FUNCTION public.jg_contract_work_completion_approval_v1(text,text,text,text,text,text,text) FROM PUBLIC;

-- =============================================================================
-- 4. TemporaryContractAdvance & TemporaryContractAdvanceExpenseConversion
-- =============================================================================
ALTER TABLE public."TemporaryContractAdvance"
  DROP CONSTRAINT IF EXISTS "TemporaryContractAdvance_status_check",
  ADD CONSTRAINT "TemporaryContractAdvance_status_check" CHECK (
    "status" IN (
      'draft',
      'approval_pending',
      'returned_for_revision',
      'abandoned',
      'rejected',
      'approved_pending_payment',
      'partially_paid',
      'paid_open',
      'closed'
    )
  );

ALTER TABLE public."TemporaryContractAdvanceExpenseConversion"
  DROP CONSTRAINT IF EXISTS "TemporaryContractAdvanceExpenseConversion_status_check",
  ADD CONSTRAINT "TemporaryContractAdvanceExpenseConversion_status_check" CHECK (
    "status" IN ('draft', 'approval_pending', 'approved', 'rejected', 'withdrawn', 'abandoned')
  );

-- =============================================================================
-- 5. ProjectFinancingQuota & ProjectSettlementExceptionQuota
-- =============================================================================
ALTER TABLE public."ProjectFinancingQuota"
  DROP CONSTRAINT IF EXISTS "ProjectFinancingQuota_status_check",
  ADD CONSTRAINT "ProjectFinancingQuota_status_check" CHECK (
    "status" IN ('draft', 'approval_pending', 'approved', 'rejected', 'terminated', 'abandoned')
  );

ALTER TABLE public."ProjectSettlementExceptionQuota"
  DROP CONSTRAINT IF EXISTS "ProjectSettlementExceptionQuota_status_check",
  ADD CONSTRAINT "ProjectSettlementExceptionQuota_status_check" CHECK (
    "status" IN ('draft', 'approval_pending', 'approved', 'rejected', 'abandoned')
  );

-- Allow resubmitting a withdrawn ProjectFinancingQuota with a new ApprovalInstance while
-- preserving at-most-one non-withdrawn lifecycle instance per quota.
DROP INDEX IF EXISTS public."ApprovalInstance_project_financing_quota_lifecycle_key";
CREATE UNIQUE INDEX "ApprovalInstance_project_financing_quota_lifecycle_key"
  ON public."ApprovalInstance"("businessType", "businessId")
  WHERE "businessType" = 'project_financing_quota' AND "status" <> 'withdrawn';

CREATE OR REPLACE FUNCTION public.project_financing_quota_request_immutable_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF OLD."status" = 'abandoned' THEN
    RAISE EXCEPTION 'abandoned project financing quota is permanently immutable' USING ERRCODE = '23514';
  END IF;

  IF OLD."status" = 'draft' THEN
    IF NEW."status" NOT IN ('draft', 'approval_pending', 'abandoned') THEN
      RAISE EXCEPTION 'project financing quota draft can only stay draft, submit to approval_pending, or be abandoned'
        USING ERRCODE = '23514';
    END IF;
    IF NEW."id" IS DISTINCT FROM OLD."id"
       OR NEW."requestedByUserId" IS DISTINCT FROM OLD."requestedByUserId"
       OR NEW."approvedByUserId" IS NOT NULL
       OR NEW."approvedAt" IS NOT NULL THEN
      RAISE EXCEPTION 'project financing quota request facts are immutable' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD."status" IN ('approved', 'rejected', 'terminated')
     AND NEW."status" IN ('draft', 'abandoned') THEN
    RAISE EXCEPTION 'decided project financing quota cannot revert to draft or abandoned' USING ERRCODE = '23514';
  END IF;

  IF ROW(
    NEW."projectId", NEW."amountCents", NEW."reason", NEW."validUntil",
    NEW."attachmentFileId", NEW."attachmentFileSha256Snapshot",
    NEW."requestedByUserId", NEW."requestedByRoleKey",
    NEW."requestIdempotencyKey", NEW."requestFingerprint"
  ) IS DISTINCT FROM ROW(
    OLD."projectId", OLD."amountCents", OLD."reason", OLD."validUntil",
    OLD."attachmentFileId", OLD."attachmentFileSha256Snapshot",
    OLD."requestedByUserId", OLD."requestedByRoleKey",
    OLD."requestIdempotencyKey", OLD."requestFingerprint"
  ) THEN
    RAISE EXCEPTION 'project financing quota request facts are immutable';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.project_financing_quota_request_immutable_guard() FROM PUBLIC;

-- =============================================================================
-- 6. ActualPurchaseBatchCorrection
-- =============================================================================
ALTER TABLE public."ActualPurchaseBatchCorrection"
  DROP CONSTRAINT IF EXISTS "ActualPurchaseBatchCorrection_status_check",
  DROP CONSTRAINT IF EXISTS "ActualPurchaseBatchCorrection_confirm_state_check",
  ADD CONSTRAINT "ActualPurchaseBatchCorrection_status_check"
    CHECK ("status" IN ('draft', 'pending_confirm', 'confirmed', 'abandoned')),
  ADD CONSTRAINT "ActualPurchaseBatchCorrection_confirm_state_check" CHECK (
    ("status" IN ('draft', 'pending_confirm', 'abandoned') AND "confirmedByUserId" IS NULL AND "confirmedAt" IS NULL AND "confirmationKey" IS NULL)
    OR ("status" = 'confirmed' AND "confirmedByUserId" IS NOT NULL AND "confirmedAt" IS NOT NULL AND "confirmationKey" IS NOT NULL)
  );

CREATE OR REPLACE FUNCTION public."jg_actual_purchase_batch_correction_guard"()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'actual_purchase_batch_correction_is_append_only' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF OLD."status" IN ('confirmed', 'abandoned') THEN
      RAISE EXCEPTION 'actual_purchase_batch_correction_invalid_transition' USING ERRCODE = '23514';
    END IF;
    IF OLD."status" = 'pending_confirm' THEN
      IF NEW."status" = 'confirmed' THEN
        IF (to_jsonb(NEW) - ARRAY['status','confirmedByUserId','confirmedAt','confirmationKey','reviewNote','selfReviewReason','updatedAt'])
           IS DISTINCT FROM
           (to_jsonb(OLD) - ARRAY['status','confirmedByUserId','confirmedAt','confirmationKey','reviewNote','selfReviewReason','updatedAt']) THEN
          RAISE EXCEPTION 'actual_purchase_batch_correction_snapshot_immutable' USING ERRCODE = '23514';
        END IF;
      ELSIF NEW."status" = 'draft' THEN
        IF (to_jsonb(NEW) - ARRAY['status','updatedAt'])
           IS DISTINCT FROM
           (to_jsonb(OLD) - ARRAY['status','updatedAt']) THEN
          RAISE EXCEPTION 'actual_purchase_batch_correction_snapshot_immutable' USING ERRCODE = '23514';
        END IF;
      ELSE
        RAISE EXCEPTION 'actual_purchase_batch_correction_invalid_transition' USING ERRCODE = '23514';
      END IF;
    ELSIF OLD."status" = 'draft' THEN
      IF NEW."status" NOT IN ('draft', 'pending_confirm', 'abandoned') THEN
        RAISE EXCEPTION 'actual_purchase_batch_correction_invalid_transition' USING ERRCODE = '23514';
      END IF;
      IF NEW."id" IS DISTINCT FROM OLD."id"
         OR NEW."batchId" IS DISTINCT FROM OLD."batchId"
         OR NEW."requestedByUserId" IS DISTINCT FROM OLD."requestedByUserId"
         OR NEW."confirmedByUserId" IS NOT NULL
         OR NEW."confirmedAt" IS NOT NULL
         OR NEW."confirmationKey" IS NOT NULL THEN
        RAISE EXCEPTION 'actual_purchase_batch_correction_snapshot_immutable' USING ERRCODE = '23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'actual_purchase_batch_correction_invalid_transition' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public."jg_actual_purchase_batch_correction_guard"() FROM PUBLIC;

-- =============================================================================
-- 7. OutboundLoan
-- =============================================================================
ALTER TABLE public."OutboundLoan"
  DROP CONSTRAINT IF EXISTS "OutboundLoan_mode_tuple_chk",
  ADD CONSTRAINT "OutboundLoan_mode_tuple_chk" CHECK (
    (
      "entryMode" = 'approval'
      AND "preferredFundingChannel" IN ('company', 'public_cash')
      AND "disbursedOn" IS NULL
      AND "fundingChannel" IS NULL
      AND "openingTreatment" IS NULL
      AND "anchorAsOfDate" IS NULL
      AND "accountId" IS NULL
      AND "scopeKey" IS NULL
      AND "accountNameSnapshot" IS NULL
      AND "companyEntityId" IS NULL
      AND "externalChannelLabel" IS NULL
      AND "evidenceReference" IS NULL
      AND "custodianUserId" IS NULL
      AND "registrationId" IS NULL
      AND "confirmedAt" IS NULL
      AND "confirmedByUserId" IS NULL
      AND "reviewNote" IS NULL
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
      AND (
        ("status" IN ('draft', 'abandoned') AND "approvedAt" IS NULL AND "rejectedAt" IS NULL AND "disbursedYuan" = 0)
        OR ("status" = 'approval_pending' AND "approvalInstanceId" IS NOT NULL AND "approvedAt" IS NULL AND "rejectedAt" IS NULL AND "withdrawnAt" IS NULL AND "disbursedYuan" = 0)
        OR ("status" = 'rejected' AND "approvalInstanceId" IS NOT NULL AND "approvedAt" IS NULL AND "rejectedAt" IS NOT NULL AND "withdrawnAt" IS NULL AND "disbursedYuan" = 0)
        OR ("status" = 'withdrawn' AND "approvalInstanceId" IS NOT NULL AND "approvedAt" IS NULL AND "rejectedAt" IS NULL AND "withdrawnAt" IS NOT NULL AND "disbursedYuan" = 0)
        OR ("status" = 'approved_pending_disbursement' AND "approvalInstanceId" IS NOT NULL AND "approvedAt" IS NOT NULL AND "rejectedAt" IS NULL AND "withdrawnAt" IS NULL AND "disbursedYuan" = 0)
        OR ("status" = 'partially_disbursed' AND "approvalInstanceId" IS NOT NULL AND "approvedAt" IS NOT NULL AND "rejectedAt" IS NULL AND "withdrawnAt" IS NULL AND "disbursedYuan" > 0 AND "disbursedYuan" < "amountYuan")
        OR ("status" = 'disbursed' AND "approvalInstanceId" IS NOT NULL AND "approvedAt" IS NOT NULL AND "rejectedAt" IS NULL AND "withdrawnAt" IS NULL AND "disbursedYuan" = "amountYuan")
      )
    ) OR (
      "entryMode" = 'backfill'
      AND "disbursedYuan" = 0
      AND "preferredFundingChannel" IS NULL
      AND "approvalInstanceId" IS NULL
      AND "approvedAt" IS NULL
      AND "rejectedAt" IS NULL
      AND "withdrawnAt" IS NULL
      AND "disbursedOn" IS NOT NULL AND "disbursedOn" ~ '^\d{4}-\d{2}-\d{2}$'
      AND nullif(btrim("evidenceReference"), '') IS NOT NULL
      AND (
        (
          "fundingChannel" = 'public_cash'
          AND "openingTreatment" IN ('included_in_opening', 'post_opening_deduct')
          AND "anchorAsOfDate" IS NOT NULL AND "anchorAsOfDate" ~ '^\d{4}-\d{2}-\d{2}$'
          AND "accountId" IS NOT NULL
          AND "scopeKey" = 'public_cash'
          AND nullif(btrim("accountNameSnapshot"), '') IS NOT NULL
          AND "companyEntityId" IS NULL
          AND "externalChannelLabel" IS NULL
        ) OR (
          "fundingChannel" = 'company'
          AND "openingTreatment" IN ('included_in_opening', 'post_opening_deduct')
          AND "anchorAsOfDate" IS NOT NULL AND "anchorAsOfDate" ~ '^\d{4}-\d{2}-\d{2}$'
          AND "accountId" IS NOT NULL
          AND "companyEntityId" IS NOT NULL
          AND "scopeKey" = ('company:' || "companyEntityId")
          AND nullif(btrim("accountNameSnapshot"), '') IS NOT NULL
          AND "externalChannelLabel" IS NULL
        ) OR (
          "fundingChannel" = 'external_channel'
          AND "openingTreatment" = 'included_in_opening'
          AND "anchorAsOfDate" IS NULL
          AND "accountId" IS NULL
          AND "scopeKey" IS NULL
          AND "accountNameSnapshot" IS NULL
          AND "companyEntityId" IS NULL
          AND nullif(btrim("externalChannelLabel"), '') IS NOT NULL
          AND "custodianUserId" IS NULL
          AND "registrationId" IS NULL
          AND "reversalRegistrationId" IS NULL
        )
      )
      AND (
        "fundingChannel" = 'external_channel'
        OR ("openingTreatment" = 'included_in_opening' AND "disbursedOn" <= "anchorAsOfDate")
        OR ("openingTreatment" = 'post_opening_deduct' AND "disbursedOn" >= "anchorAsOfDate")
      )
      AND (
        (
          "status" = 'pending_review'
          AND ("fundingChannel" <> 'public_cash' OR "openingTreatment" = 'included_in_opening')
          AND "registrationId" IS NULL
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
          AND ("fundingChannel" <> 'public_cash' OR "openingTreatment" = 'included_in_opening')
          AND "registrationId" IS NULL
          AND "confirmedAt" IS NULL
          AND "confirmedByUserId" IS NULL
          AND "returnedAt" IS NOT NULL
          AND "returnedByUserId" IS NOT NULL
          AND nullif(btrim("returnReason"), '') IS NOT NULL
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
          AND ("fundingChannel" <> 'public_cash' OR "openingTreatment" = 'included_in_opening')
          AND "registrationId" IS NULL
          AND "confirmedAt" IS NULL
          AND "confirmedByUserId" IS NULL
          AND "cancelledAt" IS NOT NULL
          AND "cancelledByUserId" IS NOT NULL
          AND nullif(btrim("cancelReason"), '') IS NOT NULL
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
            ("openingTreatment" = 'post_opening_deduct' AND "registrationId" IS NOT NULL)
            OR ("openingTreatment" = 'included_in_opening' AND "registrationId" IS NULL)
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
          AND nullif(btrim("reversalReason"), '') IS NOT NULL
          AND nullif(btrim("reversalIdempotencyKey"), '') IS NOT NULL
          AND (
            ("openingTreatment" = 'post_opening_deduct' AND "registrationId" IS NOT NULL AND "reversalRegistrationId" IS NOT NULL)
            OR ("openingTreatment" = 'included_in_opening' AND "registrationId" IS NULL AND "reversalRegistrationId" IS NULL)
          )
        )
      )
    )
  );

CREATE OR REPLACE FUNCTION public."jg_outbound_loan_immutable"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  allow_evidence_post_upload BOOLEAN := false;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'outbound loan records cannot be deleted' USING ERRCODE = '23514';
  END IF;

  IF NEW."entryMode" IS DISTINCT FROM OLD."entryMode"
    OR NEW."id" <> OLD."id"
    OR NEW."code" <> OLD."code"
    OR NEW."createdByUserId" <> OLD."createdByUserId"
    OR NEW."idempotencyKey" <> OLD."idempotencyKey" THEN
    RAISE EXCEPTION 'outbound loan identity and entryMode are permanently immutable' USING ERRCODE = '23514';
  END IF;

  IF OLD."entryMode" = 'backfill' THEN
    IF OLD."status" IN ('reversed', 'cancelled') THEN
      RAISE EXCEPTION 'terminal outbound loan backfill record is permanently immutable' USING ERRCODE = '23514';
    END IF;
    IF OLD."status" = 'confirmed' THEN
      IF NEW."status" <> 'reversed' THEN
        RAISE EXCEPTION 'confirmed outbound loan backfill record can only transition to reversed' USING ERRCODE = '23514';
      END IF;
      IF (to_jsonb(NEW) - ARRAY['status', 'reversedAt', 'reversedByUserId', 'reversalReason', 'reversalRegistrationId', 'reversalIdempotencyKey', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'reversedAt', 'reversedByUserId', 'reversalReason', 'reversalRegistrationId', 'reversalIdempotencyKey', 'updatedAt']) THEN
        RAISE EXCEPTION 'confirmed outbound loan backfill core facts are immutable during reversal' USING ERRCODE = '23514';
      END IF;
    ELSIF OLD."status" = 'pending_review' THEN
      IF NEW."status" = 'confirmed' THEN
        IF OLD."openingTreatment" = 'post_opening_deduct' THEN
          IF (to_jsonb(NEW) - ARRAY['status', 'confirmedAt', 'confirmedByUserId', 'reviewNote', 'registrationId', 'updatedAt'])
            IS DISTINCT FROM
            (to_jsonb(OLD) - ARRAY['status', 'confirmedAt', 'confirmedByUserId', 'reviewNote', 'registrationId', 'updatedAt']) THEN
            RAISE EXCEPTION 'pending_review post_opening_deduct outbound loan backfill core facts cannot be altered during confirmation' USING ERRCODE = '23514';
          END IF;
        ELSE
          IF (to_jsonb(NEW) - ARRAY['status', 'confirmedAt', 'confirmedByUserId', 'reviewNote', 'updatedAt'])
            IS DISTINCT FROM
            (to_jsonb(OLD) - ARRAY['status', 'confirmedAt', 'confirmedByUserId', 'reviewNote', 'updatedAt']) THEN
            RAISE EXCEPTION 'pending_review outbound loan backfill core facts cannot be altered during confirmation' USING ERRCODE = '23514';
          END IF;
        END IF;
      ELSIF NEW."status" = 'returned' THEN
        IF (to_jsonb(NEW) - ARRAY['status', 'returnedAt', 'returnedByUserId', 'returnReason', 'updatedAt'])
          IS DISTINCT FROM
          (to_jsonb(OLD) - ARRAY['status', 'returnedAt', 'returnedByUserId', 'returnReason', 'updatedAt']) THEN
          RAISE EXCEPTION 'pending_review outbound loan backfill core facts cannot be altered when returned' USING ERRCODE = '23514';
        END IF;
      ELSE
        RAISE EXCEPTION 'pending_review outbound loan backfill can only be confirmed or returned' USING ERRCODE = '23514';
      END IF;
    ELSIF OLD."status" = 'returned' THEN
      IF NEW."status" = 'pending_review' THEN
        IF NEW."revision" <> OLD."revision" + 1
          OR NEW."openingTreatment" IS DISTINCT FROM OLD."openingTreatment" THEN
          RAISE EXCEPTION 'returned outbound loan backfill resubmit must increment revision and retain openingTreatment' USING ERRCODE = '23514';
        END IF;
      ELSIF NEW."status" = 'cancelled' THEN
        IF (to_jsonb(NEW) - ARRAY['status', 'cancelledAt', 'cancelledByUserId', 'cancelReason', 'updatedAt'])
          IS DISTINCT FROM
          (to_jsonb(OLD) - ARRAY['status', 'cancelledAt', 'cancelledByUserId', 'cancelReason', 'updatedAt']) THEN
          RAISE EXCEPTION 'returned outbound loan backfill core facts cannot be altered when cancelled' USING ERRCODE = '23514';
        END IF;
      ELSE
        RAISE EXCEPTION 'returned outbound loan backfill can only be resubmitted or cancelled' USING ERRCODE = '23514';
      END IF;
    END IF;
  ELSE
    -- approval mode
    allow_evidence_post_upload := (OLD."evidenceFileId" IS NULL AND NEW."evidenceFileId" IS NOT NULL);
    IF OLD."status" = 'approval_pending' THEN
      IF NEW."status" = 'approved_pending_disbursement' THEN
        IF (to_jsonb(NEW) - CASE WHEN allow_evidence_post_upload THEN ARRAY['status', 'approvedAt', 'evidenceFileId', 'updatedAt'] ELSE ARRAY['status', 'approvedAt', 'updatedAt'] END)
          IS DISTINCT FROM
          (to_jsonb(OLD) - CASE WHEN allow_evidence_post_upload THEN ARRAY['status', 'approvedAt', 'evidenceFileId', 'updatedAt'] ELSE ARRAY['status', 'approvedAt', 'updatedAt'] END) THEN
          RAISE EXCEPTION 'approval_pending outbound loan core facts are immutable during approval' USING ERRCODE = '23514';
        END IF;
      ELSIF NEW."status" = 'rejected' THEN
        IF (to_jsonb(NEW) - CASE WHEN allow_evidence_post_upload THEN ARRAY['status', 'rejectedAt', 'evidenceFileId', 'updatedAt'] ELSE ARRAY['status', 'rejectedAt', 'updatedAt'] END)
          IS DISTINCT FROM
          (to_jsonb(OLD) - CASE WHEN allow_evidence_post_upload THEN ARRAY['status', 'rejectedAt', 'evidenceFileId', 'updatedAt'] ELSE ARRAY['status', 'rejectedAt', 'updatedAt'] END) THEN
          RAISE EXCEPTION 'approval_pending outbound loan core facts are immutable during rejection' USING ERRCODE = '23514';
        END IF;
      ELSIF NEW."status" IN ('withdrawn', 'draft') THEN
        IF (to_jsonb(NEW) - CASE WHEN allow_evidence_post_upload THEN ARRAY['status', 'withdrawnAt', 'evidenceFileId', 'updatedAt'] ELSE ARRAY['status', 'withdrawnAt', 'updatedAt'] END)
          IS DISTINCT FROM
          (to_jsonb(OLD) - CASE WHEN allow_evidence_post_upload THEN ARRAY['status', 'withdrawnAt', 'evidenceFileId', 'updatedAt'] ELSE ARRAY['status', 'withdrawnAt', 'updatedAt'] END) THEN
          RAISE EXCEPTION 'approval_pending outbound loan core facts are immutable during withdrawal' USING ERRCODE = '23514';
        END IF;
      ELSIF NEW."status" = 'approval_pending' AND allow_evidence_post_upload THEN
        IF (to_jsonb(NEW) - ARRAY['evidenceFileId', 'updatedAt'])
          IS DISTINCT FROM
          (to_jsonb(OLD) - ARRAY['evidenceFileId', 'updatedAt']) THEN
          RAISE EXCEPTION 'approval_pending outbound loan core facts cannot be altered during evidence upload' USING ERRCODE = '23514';
        END IF;
      ELSE
        RAISE EXCEPTION 'invalid status transition from approval_pending outbound loan' USING ERRCODE = '23514';
      END IF;
    ELSIF OLD."status" = 'draft' THEN
      IF NEW."status" NOT IN ('draft', 'approval_pending', 'abandoned') THEN
        RAISE EXCEPTION 'draft outbound loan can only stay draft, submit to approval_pending, or be abandoned' USING ERRCODE = '23514';
      END IF;
      IF NEW."revision" < OLD."revision" OR NEW."disbursedYuan" <> 0 OR NEW."approvedAt" IS NOT NULL OR NEW."rejectedAt" IS NOT NULL THEN
        RAISE EXCEPTION 'draft outbound loan transition invariants violated' USING ERRCODE = '23514';
      END IF;
    ELSIF OLD."status" = 'abandoned' THEN
      RAISE EXCEPTION 'abandoned outbound loan is permanently immutable' USING ERRCODE = '23514';
    ELSIF OLD."status" IN ('rejected', 'withdrawn') THEN
      IF NEW."status" <> 'approval_pending' OR NEW."revision" <> OLD."revision" + 1 THEN
        RAISE EXCEPTION 'rejected or withdrawn outbound loan can only be resubmitted with incremented revision' USING ERRCODE = '23514';
      END IF;
    ELSIF OLD."status" IN ('approved_pending_disbursement', 'partially_disbursed', 'disbursed') THEN
      IF NEW."status" NOT IN ('approved_pending_disbursement', 'partially_disbursed', 'disbursed') THEN
        RAISE EXCEPTION 'approved outbound loan cannot revert to pre-approval status' USING ERRCODE = '23514';
      END IF;
      IF (to_jsonb(NEW) - CASE WHEN allow_evidence_post_upload THEN ARRAY['status', 'disbursedYuan', 'evidenceFileId', 'updatedAt'] ELSE ARRAY['status', 'disbursedYuan', 'updatedAt'] END)
        IS DISTINCT FROM
        (to_jsonb(OLD) - CASE WHEN allow_evidence_post_upload THEN ARRAY['status', 'disbursedYuan', 'evidenceFileId', 'updatedAt'] ELSE ARRAY['status', 'disbursedYuan', 'updatedAt'] END) THEN
        RAISE EXCEPTION 'approved outbound loan core facts are permanently immutable' USING ERRCODE = '23514';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public."jg_outbound_loan_immutable"() FROM PUBLIC;

-- =============================================================================
-- 8. CompanyTransfer
-- =============================================================================
DO $$
DECLARE
  rec RECORD;
BEGIN
  FOR rec IN
    SELECT c.conname
    FROM pg_catalog.pg_constraint c
    WHERE c.conrelid = 'public."CompanyTransfer"'::regclass
      AND c.contype = 'c'
      AND pg_catalog.pg_get_constraintdef(c.oid) LIKE '%''submitted''%'
      AND pg_catalog.pg_get_constraintdef(c.oid) LIKE '%''approved''%'
  LOOP
    EXECUTE pg_catalog.format('ALTER TABLE public."CompanyTransfer" DROP CONSTRAINT %I', rec.conname);
  END LOOP;
END
$$;

ALTER TABLE public."CompanyTransfer"
  ADD CONSTRAINT "CompanyTransfer_status_check"
  CHECK ("status" IN ('draft', 'submitted', 'approved', 'rejected', 'withdrawn', 'abandoned'));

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

  IF TG_OP = 'UPDATE' THEN
    IF NEW."id" IS DISTINCT FROM OLD."id"
       OR NEW."code" IS DISTINCT FROM OLD."code"
       OR NEW."applicantUserId" IS DISTINCT FROM OLD."applicantUserId"
       OR NEW."idempotencyKey" IS DISTINCT FROM OLD."idempotencyKey"
       OR NEW."protocolVersion" IS DISTINCT FROM OLD."protocolVersion" THEN
      RAISE EXCEPTION 'company_transfer_terms_immutable';
    END IF;

    IF OLD."status" = 'draft' THEN
      IF NEW."status" NOT IN ('draft', 'submitted', 'abandoned')
         OR NEW."approvedByUserId" IS NOT NULL
         OR NEW."approvedAt" IS NOT NULL THEN
        RAISE EXCEPTION 'company_transfer_decision_final';
      END IF;
      RETURN NEW;
    END IF;

    IF OLD."status" <> 'submitted' THEN
      RAISE EXCEPTION 'company_transfer_decision_final';
    END IF;

    IF (to_jsonb(NEW) - ARRAY['status', 'approvalInstanceId', 'approvedByUserId', 'approvedAt'])
      IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'approvalInstanceId', 'approvedByUserId', 'approvedAt']) THEN
      RAISE EXCEPTION 'company_transfer_terms_immutable';
    END IF;

    IF NEW."status" NOT IN ('submitted', 'draft', 'approved', 'rejected', 'withdrawn')
       OR (NEW."status" = 'draft' AND (NEW."approvedByUserId" IS NOT NULL OR NEW."approvedAt" IS NOT NULL)) THEN
      RAISE EXCEPTION 'company_transfer_decision_final';
    END IF;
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
REVOKE ALL ON FUNCTION public.guard_company_transfer() FROM PUBLIC;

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
  IF NEW."status" IN ('draft', 'abandoned') THEN
    RETURN NEW;
  END IF;

  IF NEW."protocolVersion" = 2 THEN
    IF TG_OP = 'UPDATE' AND OLD."status" <> 'draft'
       AND NEW."approvalInstanceId" IS DISTINCT FROM OLD."approvalInstanceId" THEN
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
        OR NOT coalesce(node ->> 'executionMode' IN ('parallel', 'serial'), false)
        OR node ->> 'mode' IS DISTINCT FROM 'any'
        OR node -> 'roleKeys' IS DISTINCT FROM to_jsonb(duty.roles)
        OR node -> 'roleScopesByRole' IS DISTINCT FROM duty.scopes
      THEN
        RAISE EXCEPTION 'company_transfer_v2_duty_protocol_required';
      END IF;
      IF (TG_OP = 'INSERT' OR (TG_OP = 'UPDATE' AND OLD."status" = 'draft'))
         AND (NEW."status" <> 'submitted' OR node -> 'approvedRoleKeys' IS DISTINCT FROM '[]'::jsonb) THEN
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
  IF (TG_OP = 'INSERT' OR (TG_OP = 'UPDATE' AND OLD."status" = 'draft'))
     AND NEW."requiresParallelRepaymentApproval" IS DISTINCT FROM (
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
  IF TG_OP = 'UPDATE' AND OLD."status" <> 'draft'
     AND NEW."approvalInstanceId" IS DISTINCT FROM OLD."approvalInstanceId" THEN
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
      OR NOT coalesce(node ->> 'executionMode' IN ('parallel', 'serial'), false)
      OR node ->> 'mode' IS DISTINCT FROM 'any'
      OR node -> 'roleKeys' IS DISTINCT FROM to_jsonb(duty.roles)
      OR node -> 'roleScopesByRole' IS DISTINCT FROM duty.scopes
    THEN
      RAISE EXCEPTION 'company_proxy_repayment_duty_protocol_required';
    END IF;
    IF (TG_OP = 'INSERT' OR (TG_OP = 'UPDATE' AND OLD."status" = 'draft'))
       AND (NEW."status" <> 'submitted' OR node -> 'approvedRoleKeys' IS DISTINCT FROM '[]'::jsonb) THEN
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
REVOKE ALL ON FUNCTION public.guard_company_proxy_repayment_approval() FROM PUBLIC;

-- =============================================================================
-- 9. RegisteredPrincipalReturnApplication & RegisteredPrincipalReturnCommand
-- =============================================================================
ALTER TABLE public."RegisteredPrincipalReturnApplication"
  ALTER COLUMN "approvalInstanceId" DROP NOT NULL;

DO $$
DECLARE
  rec RECORD;
BEGIN
  FOR rec IN
    SELECT c.conname
    FROM pg_catalog.pg_constraint c
    WHERE c.conrelid = 'public."RegisteredPrincipalReturnApplication"'::regclass
      AND c.contype = 'c'
      AND pg_catalog.pg_get_constraintdef(c.oid) LIKE '%''partially_paid''%'
      AND pg_catalog.pg_get_constraintdef(c.oid) LIKE '%''pending''%'
  LOOP
    EXECUTE pg_catalog.format('ALTER TABLE public."RegisteredPrincipalReturnApplication" DROP CONSTRAINT %I', rec.conname);
  END LOOP;
END
$$;

ALTER TABLE public."RegisteredPrincipalReturnApplication"
  ADD CONSTRAINT "RegisteredPrincipalReturnApplication_status_check" CHECK (
    ("status" IN ('draft', 'abandoned') AND "approvedYuan" IS NULL AND "paidYuan" = 0)
    OR ("status" IN ('pending', 'rejected') AND "approvalInstanceId" IS NOT NULL AND "approvedYuan" IS NULL AND "paidYuan" = 0)
    OR ("status" = 'withdrawn' AND "approvalInstanceId" IS NOT NULL AND coalesce("approvedYuan", 0) = 0 AND "paidYuan" = 0)
    OR ("status" = 'approved' AND "approvalInstanceId" IS NOT NULL AND "approvedYuan" IS NOT NULL AND "approvedYuan" > 0 AND "paidYuan" = 0)
    OR ("status" = 'partially_paid' AND "approvalInstanceId" IS NOT NULL AND "approvedYuan" IS NOT NULL AND "paidYuan" > 0 AND "paidYuan" < "approvedYuan")
    OR ("status" = 'paid' AND "approvalInstanceId" IS NOT NULL AND "approvedYuan" IS NOT NULL AND "paidYuan" > 0 AND "paidYuan" = "approvedYuan")
  );

ALTER TABLE public."RegisteredPrincipalReturnCommand"
  DROP CONSTRAINT IF EXISTS "RegisteredPrincipalReturnCommand_action_check",
  ADD CONSTRAINT "RegisteredPrincipalReturnCommand_action_check"
    CHECK ("action" IN (
      'apply', 'save_draft', 'edit_draft', 'resubmit', 'abandon',
      'approve', 'reject', 'withdraw', 'reduce', 'pay', 'reverse_payment'
    ));

CREATE OR REPLACE FUNCTION public."jg_registered_principal_return_immutable"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND TG_TABLE_NAME = 'RegisteredPrincipalReturnApplication'
     AND NEW."revision" = OLD."revision" + 1 THEN
    IF OLD."status" = 'draft'
       AND NEW."status" IN ('draft', 'pending', 'abandoned')
       AND NEW."id" = OLD."id"
       AND NEW."createdByUserId" = OLD."createdByUserId"
       AND NEW."createdAt" = OLD."createdAt"
       AND NEW."approvedYuan" IS NULL
       AND NEW."paidYuan" = 0 THEN
      RETURN NEW;
    END IF;

    IF (to_jsonb(NEW) - ARRAY['status','approvedYuan','paidYuan','revision']) =
       (to_jsonb(OLD) - ARRAY['status','approvedYuan','paidYuan','revision']) AND (
      (
        NEW."paidYuan" >= OLD."paidYuan" AND (
          (OLD."status" = 'pending' AND NEW."status" IN ('pending','draft','rejected','withdrawn','approved')) OR
          (OLD."status" IN ('approved','partially_paid') AND NEW."status" IN ('approved','partially_paid','paid','withdrawn')
            AND NEW."approvedYuan" <= OLD."approvedYuan")
        )
      ) OR (
        OLD."status" IN ('partially_paid', 'paid')
        AND NEW."status" IN ('approved', 'partially_paid')
        AND NEW."approvedYuan" IS NOT DISTINCT FROM OLD."approvedYuan"
        AND NEW."paidYuan" >= 0
        AND NEW."paidYuan" < OLD."paidYuan"
      )
    ) THEN
      RETURN NEW;
    END IF;
  END IF;

  IF TG_OP = 'UPDATE' AND TG_TABLE_NAME = 'RegisteredPrincipalReturnPayment' AND
    OLD."status" = 'confirmed' AND NEW."status" = 'reversed' AND
    (to_jsonb(NEW) - ARRAY['status','reversedAt','reversedByUserId','reversalReason','reversalRegistrationId','reversalIdempotencyKey']) =
    (to_jsonb(OLD) - ARRAY['status','reversedAt','reversedByUserId','reversalReason','reversalRegistrationId','reversalIdempotencyKey']) THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'principal return facts are append-only' USING ERRCODE = '23514';
END;
$$;
REVOKE ALL ON FUNCTION public."jg_registered_principal_return_immutable"() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public."jg_registered_principal_return_application_check"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  app public."RegisteredPrincipalReturnApplication";
  principal_amount NUMERIC;
  origin_project TEXT;
  origin_name TEXT;
  origin_contributor_key TEXT;
  occupied NUMERIC;
  contrib_effective_principal NUMERIC;
  contrib_formal_occupied NUMERIC;
  contrib_backfill_total NUMERIC;
  contrib_bilateral_offset_total NUMERIC;
BEGIN
  SELECT * INTO STRICT app FROM public."RegisteredPrincipalReturnApplication" WHERE "id" = NEW."id";

  -- Draft and abandoned applications never occupy principal capacity or hold payments.
  IF app."status" IN ('draft', 'abandoned') THEN
    IF app."paidYuan" <> 0 OR EXISTS (
      SELECT 1 FROM public."RegisteredPrincipalReturnPayment" payment
      WHERE payment."applicationId" = app."id" AND payment."status" = 'confirmed'
    ) THEN
      RAISE EXCEPTION 'principal return reservation or payment exceeds original principal';
    END IF;
    IF app."approvalInstanceId" IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public."ApprovalInstance" round
      WHERE round."id" = app."approvalInstanceId"
        AND round."businessType" = 'registered_principal_return'
        AND round."flowType" = 'registered_principal_return'
        AND round."businessId" = app."id"
        AND round."applicantUserId" = app."createdByUserId"
        AND round."status" = 'withdrawn'
    ) THEN
      RAISE EXCEPTION 'principal return requires its exact approval and command evidence';
    END IF;
    RETURN NULL;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public."RegisteredPrincipalReturnSource" src
    WHERE src."kind" = app."sourceKind"
      AND src."sourceId" = app."sourceId"
      AND src.xmin::text = (txid_current() % 4294967296)::text
  ) THEN
    RAISE EXCEPTION 'principal return application requires current origin write revision';
  END IF;

  IF app."sourceKind" = 'advance_receipt' THEN
    SELECT (receipt."amountYuan" - receipt."historicalRepaidYuan"),
           receipt."projectId",
           receipt."contributorNameSnapshot",
           receipt."contributorKey"
      INTO principal_amount, origin_project, origin_name, origin_contributor_key
    FROM public."RegisteredFundAdvanceReceipt" receipt
    WHERE receipt."id" = app."sourceId"
      AND receipt."status" = 'confirmed'
      AND receipt."reversedAt" IS NULL
      AND receipt."historicalRepaymentStatus" <> 'full'
      AND (receipt."amountYuan" - receipt."historicalRepaidYuan") > 0
      AND receipt."contributorKind" <> 'unknown'
      AND receipt."contributorKey" IS NOT NULL
      AND receipt."contributorId" IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM public."RegisteredFundCompanyOwnedReceipt" owned
        WHERE owned."receiptId" = receipt."id"
      );
  ELSE
    SELECT greatest(
             0,
             (
               advance."amountCents" - coalesce((
                 SELECT sum(adj."amountCents")
                 FROM public."RegisteredPaymentProjectAdvanceAdjustment" adj
                 WHERE adj."executionId" = advance."executionId"
               ), 0)
             )::numeric / 100
           ),
           advance."projectId",
           funding."actualPayerSnapshot"->>'name',
           ('company:' || advance."creditorCompanyId")
      INTO principal_amount, origin_project, origin_name, origin_contributor_key
    FROM public."RegisteredPaymentProjectAdvance" advance
    JOIN public."RegisteredPaymentFunding" funding
      ON funding."executionId" = advance."executionId"
     AND funding."actualPayerId" = advance."creditorCompanyId"
    WHERE advance."executionId" = app."sourceId";
  END IF;

  IF principal_amount IS NULL
    OR nullif(btrim(origin_name), '') IS NULL
    OR nullif(btrim(origin_contributor_key), '') IS NULL
    OR app."projectId" IS DISTINCT FROM origin_project
    OR ((TG_OP = 'INSERT' OR (TG_OP = 'UPDATE' AND OLD."status" = 'draft'))
        AND app."contributorName" IS DISTINCT FROM origin_name) THEN
    RAISE EXCEPTION 'principal return requires confirmed contributor and original principal';
  END IF;

  SELECT coalesce(sum(CASE WHEN candidate."status" = 'pending' THEN candidate."requestedYuan"
    WHEN candidate."status" IN ('draft', 'abandoned') THEN 0
    ELSE coalesce(candidate."approvedYuan", 0) END), 0)
  INTO occupied
  FROM public."RegisteredPrincipalReturnApplication" candidate
  WHERE candidate."sourceKind" = app."sourceKind"
    AND candidate."sourceId" = app."sourceId";

  IF occupied > principal_amount OR app."paidYuan" <> (
    SELECT coalesce(sum(payment."amountYuan"), 0)
    FROM public."RegisteredPrincipalReturnPayment" payment
    WHERE payment."applicationId" = app."id"
      AND payment."status" = 'confirmed'
  ) THEN
    RAISE EXCEPTION 'principal return reservation or payment exceeds original principal';
  END IF;

  IF (TG_OP = 'INSERT' AND app."status" = 'pending')
     OR (TG_OP = 'UPDATE' AND OLD."status" = 'draft' AND app."status" = 'pending') THEN
    IF NOT EXISTS (
      SELECT 1 FROM public."RegisteredPrincipalContributorLock" lock_row
      WHERE lock_row."contributorKey" = origin_contributor_key
        AND lock_row.xmin::text = (txid_current() % 4294967296)::text
    ) THEN
      RAISE EXCEPTION 'principal return application requires current contributor write lock';
    END IF;

    SELECT coalesce(sum(orig_sum.principal_amt), 0)
    INTO contrib_effective_principal
    FROM (
      SELECT (r."amountYuan" - r."historicalRepaidYuan") AS principal_amt
      FROM public."RegisteredFundAdvanceReceipt" r
      WHERE r."contributorKey" = origin_contributor_key
        AND r."status" = 'confirmed'
        AND r."reversedAt" IS NULL
        AND r."historicalRepaymentStatus" <> 'full'
        AND (r."amountYuan" - r."historicalRepaidYuan") > 0
        AND r."contributorKind" <> 'unknown'
        AND NOT EXISTS (
          SELECT 1 FROM public."RegisteredFundCompanyOwnedReceipt" owned
          WHERE owned."receiptId" = r."id"
        )
      UNION ALL
      SELECT greatest(
               0,
               (
                 p."amountCents" - coalesce((
                   SELECT sum(adj."amountCents")
                   FROM public."RegisteredPaymentProjectAdvanceAdjustment" adj
                   WHERE adj."executionId" = p."executionId"
                 ), 0)
               )::numeric / 100
             ) AS principal_amt
      FROM public."RegisteredPaymentProjectAdvance" p
      WHERE ('company:' || p."creditorCompanyId") = origin_contributor_key
    ) AS orig_sum;

    SELECT coalesce(sum(CASE WHEN cand."status" = 'pending' THEN cand."requestedYuan"
      WHEN cand."status" IN ('draft', 'abandoned') THEN 0
      ELSE coalesce(cand."approvedYuan", 0) END), 0)
    INTO contrib_formal_occupied
    FROM public."RegisteredPrincipalReturnApplication" cand
    WHERE (
      cand."sourceKind" = 'advance_receipt'
      AND EXISTS (
        SELECT 1 FROM public."RegisteredFundAdvanceReceipt" r
        WHERE r."id" = cand."sourceId"
          AND r."contributorKey" = origin_contributor_key
          AND r."status" = 'confirmed'
          AND r."reversedAt" IS NULL
          AND r."historicalRepaymentStatus" <> 'full'
          AND (r."amountYuan" - r."historicalRepaidYuan") > 0
          AND r."contributorKind" <> 'unknown'
          AND NOT EXISTS (
            SELECT 1 FROM public."RegisteredFundCompanyOwnedReceipt" owned
            WHERE owned."receiptId" = r."id"
          )
      )
    ) OR (
      cand."sourceKind" = 'payment_advance'
      AND EXISTS (
        SELECT 1 FROM public."RegisteredPaymentProjectAdvance" p
        WHERE p."executionId" = cand."sourceId"
          AND ('company:' || p."creditorCompanyId") = origin_contributor_key
      )
    );

    SELECT coalesce(sum(b."amountYuan"), 0)
    INTO contrib_backfill_total
    FROM public."PrincipalRepaymentBackfillRecord" b
    WHERE b."contributorKey" = origin_contributor_key
      AND b."status" = 'confirmed';

    SELECT coalesce(sum(o."amountYuan"), 0)
    INTO contrib_bilateral_offset_total
    FROM public."LoanBilateralOffsetRecord" o
    WHERE o."counterpartyKey" = origin_contributor_key
      AND o."status" = 'confirmed'
      AND o."reversedAt" IS NULL;

    IF contrib_formal_occupied + contrib_backfill_total + contrib_bilateral_offset_total > contrib_effective_principal THEN
      RAISE EXCEPTION 'principal return exceeds contributor remaining principal after repayment backfill and bilateral offset';
    END IF;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public."ApprovalInstance" round
    WHERE round."id" = app."approvalInstanceId"
      AND round."businessType" = 'registered_principal_return'
      AND round."flowType" = 'registered_principal_return'
      AND round."businessId" = app."id"
      AND round."applicantUserId" = app."createdByUserId"
      AND (
        (app."status" = 'pending' AND round."status" IN ('approval_pending', 'in_progress'))
        OR (app."status" = 'rejected' AND round."status" = 'rejected')
        OR (app."status" = 'withdrawn' AND round."status" IN ('withdrawn', 'approved'))
        OR (app."status" IN ('approved', 'partially_paid', 'paid') AND round."status" = 'approved')
      )
  ) OR NOT EXISTS (
    SELECT 1 FROM public."RegisteredPrincipalReturnCommand" command
    WHERE command."applicationId" = app."id"
      AND command."applicationRevision" = app."revision"
  ) THEN
    RAISE EXCEPTION 'principal return requires its exact approval and command evidence';
  END IF;

  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public."jg_registered_principal_return_application_check"() FROM PUBLIC;

-- Section 9b: Align jg_assert_principal_return_approval_binding() with serial
-- approval duties (owner decision 2026-12-23) and draft resubmission (revision >= 1,
-- status IN ('approval_pending', 'in_progress')), and grant jiangkong_runtime
-- column-level UPDATE privileges for draft edit / resubmit / abandon.
CREATE OR REPLACE FUNCTION public."jg_assert_principal_return_approval_binding"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  linked public."RegisteredPrincipalReturnApplication";
  expected_serial JSONB;
  expected_parallel JSONB;
BEGIN
  SELECT * INTO linked
  FROM public."RegisteredPrincipalReturnApplication" application
  WHERE application."approvalInstanceId" = NEW."id"
    AND application."id" = NEW."businessId"
    AND application."createdByUserId" = NEW."applicantUserId"
    AND application.xmin::text = (txid_current() % 4294967296)::text;

  IF linked."id" IS NULL
     OR NEW."flowType" <> 'registered_principal_return'
     OR NEW."status" NOT IN ('approval_pending', 'in_progress')
     OR NEW."currentNodeIndex" <> 0
     OR linked."status" <> 'pending'
     OR linked."revision" < 1 THEN
    RAISE EXCEPTION 'principal return approval round must originate from its same-transaction application';
  END IF;

  SELECT jsonb_agg(jsonb_build_object(
    'name', duties.duty_name,
    'protocolVersion', 1,
    'executionMode', 'serial',
    'mode', 'any',
    'roleKeys', duties.roles,
    'approvedRoleKeys', '[]'::jsonb,
    'roleScopesByRole', duties.scopes
  ) ORDER BY duties.ordinal)
  INTO expected_serial
  FROM (VALUES
    (1, '项目经理审批', '["project_manager"]'::jsonb, '{"project_manager":"project"}'::jsonb),
    (2, '综合部主管审批', '["comprehensive_director"]'::jsonb, '{"comprehensive_director":"global"}'::jsonb),
    (3, '财务主管审批', '["finance_director"]'::jsonb, '{"finance_director":"global"}'::jsonb),
    (4, '董事长或总经理任一人审批', '["general_manager","chairman"]'::jsonb, '{"general_manager":"global","chairman":"global"}'::jsonb)
  ) AS duties(ordinal, duty_name, roles, scopes)
  WHERE duties.ordinal <> 1 OR linked."projectId" IS NOT NULL;

  SELECT jsonb_agg(jsonb_build_object(
    'protocolVersion', 1,
    'executionMode', 'parallel',
    'mode', 'any',
    'roleKeys', duties.roles,
    'approvedRoleKeys', '[]'::jsonb,
    'roleScopesByRole', duties.scopes
  ) ORDER BY duties.ordinal)
  INTO expected_parallel
  FROM (VALUES
    (1, '["comprehensive_director"]'::jsonb, '{"comprehensive_director":"global"}'::jsonb),
    (2, '["project_manager"]'::jsonb, '{"project_manager":"project"}'::jsonb),
    (3, '["finance_director"]'::jsonb, '{"finance_director":"global"}'::jsonb),
    (4, '["general_manager","chairman"]'::jsonb, '{"general_manager":"global","chairman":"global"}'::jsonb)
  ) AS duties(ordinal, roles, scopes)
  WHERE duties.ordinal <> 2 OR linked."projectId" IS NOT NULL;

  IF NEW."frozenNodes" IS DISTINCT FROM expected_serial
     AND NEW."frozenNodes" IS DISTINCT FROM expected_parallel THEN
    RAISE EXCEPTION 'principal return approval requires the exact project or company duties';
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public."jg_assert_principal_return_approval_binding"() FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'jiangkong_runtime') THEN
    GRANT UPDATE (
      "sourceKind",
      "sourceId",
      "projectId",
      "contributorName",
      "requestedYuan",
      "reason",
      "status",
      "approvalInstanceId",
      "approvedYuan",
      "paidYuan",
      "revision"
    ) ON public."RegisteredPrincipalReturnApplication" TO jiangkong_runtime;
  END IF;
END
$$;

-- =============================================================================
-- 10. OutboundLoanWriteOff
-- =============================================================================
ALTER TABLE public."OutboundLoanWriteOff"
  ALTER COLUMN "approvalInstanceId" DROP NOT NULL;

ALTER TABLE public."OutboundLoanWriteOff"
  DROP CONSTRAINT IF EXISTS "OutboundLoanWriteOff_status_tuple_chk",
  ADD CONSTRAINT "OutboundLoanWriteOff_status_tuple_chk" CHECK (
    (
      "status" IN ('draft', 'abandoned')
      AND "approvedByUserId" IS NULL
      AND "approvedAt" IS NULL
      AND "rejectedAt" IS NULL
      AND "operatingFactId" IS NULL
      AND "operatingImpactEntryId" IS NULL
    ) OR (
      "status" = 'approval_pending'
      AND "approvalInstanceId" IS NOT NULL
      AND "approvedByUserId" IS NULL
      AND "approvedAt" IS NULL
      AND "rejectedAt" IS NULL
      AND "withdrawnAt" IS NULL
      AND "operatingFactId" IS NULL
      AND "operatingImpactEntryId" IS NULL
    ) OR (
      "status" = 'approved'
      AND "approvalInstanceId" IS NOT NULL
      AND "approvedByUserId" IS NOT NULL
      AND "approvedAt" IS NOT NULL
      AND "rejectedAt" IS NULL
      AND "withdrawnAt" IS NULL
      AND (("operatingFactId" IS NULL) = ("operatingImpactEntryId" IS NULL))
      AND ("projectId" IS NOT NULL OR ("operatingFactId" IS NULL AND "operatingImpactEntryId" IS NULL))
    ) OR (
      "status" = 'rejected'
      AND "approvalInstanceId" IS NOT NULL
      AND "approvedByUserId" IS NULL
      AND "approvedAt" IS NULL
      AND "rejectedAt" IS NOT NULL
      AND "withdrawnAt" IS NULL
      AND "operatingFactId" IS NULL
      AND "operatingImpactEntryId" IS NULL
    ) OR (
      "status" = 'withdrawn'
      AND "approvalInstanceId" IS NOT NULL
      AND "approvedByUserId" IS NULL
      AND "approvedAt" IS NULL
      AND "rejectedAt" IS NULL
      AND "withdrawnAt" IS NOT NULL
      AND "operatingFactId" IS NULL
      AND "operatingImpactEntryId" IS NULL
    )
  );

CREATE OR REPLACE FUNCTION public."jg_outbound_loan_write_off_immutable"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'outbound loan write-off records cannot be deleted' USING ERRCODE = '23514';
  END IF;
  IF OLD."status" IN ('approved', 'rejected', 'withdrawn', 'abandoned') THEN
    RAISE EXCEPTION 'terminal outbound loan write-off record is permanently immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD."status" = 'approval_pending' THEN
    IF NEW."status" = 'approved' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'approvedByUserId', 'approvedAt', 'operatingFactId', 'operatingImpactEntryId', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'approvedByUserId', 'approvedAt', 'operatingFactId', 'operatingImpactEntryId', 'updatedAt']) THEN
        RAISE EXCEPTION 'outbound loan write-off core facts are immutable during approval' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status" = 'rejected' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'rejectedAt', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'rejectedAt', 'updatedAt']) THEN
        RAISE EXCEPTION 'outbound loan write-off core facts are immutable during rejection' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status" IN ('withdrawn', 'draft') THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'withdrawnAt', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'withdrawnAt', 'updatedAt']) THEN
        RAISE EXCEPTION 'outbound loan write-off core facts are immutable during withdrawal' USING ERRCODE = '23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'approval_pending outbound loan write-off can only transition to approved, rejected, withdrawn, or draft' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD."status" = 'draft' THEN
    IF NEW."status" NOT IN ('draft', 'approval_pending', 'abandoned') THEN
      RAISE EXCEPTION 'draft outbound loan write-off can only stay draft, submit to approval_pending, or be abandoned' USING ERRCODE = '23514';
    END IF;
    IF NEW."id" IS DISTINCT FROM OLD."id"
       OR NEW."code" IS DISTINCT FROM OLD."code"
       OR NEW."requestedByUserId" IS DISTINCT FROM OLD."requestedByUserId"
       OR NEW."idempotencyKey" IS DISTINCT FROM OLD."idempotencyKey"
       OR NEW."approvedByUserId" IS NOT NULL
       OR NEW."approvedAt" IS NOT NULL
       OR NEW."rejectedAt" IS NOT NULL
       OR NEW."operatingFactId" IS NOT NULL
       OR NEW."operatingImpactEntryId" IS NOT NULL THEN
      RAISE EXCEPTION 'outbound loan write-off identity is permanently immutable' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public."jg_outbound_loan_write_off_immutable"() FROM PUBLIC;

-- =============================================================================
-- 11. ProjectExpenseRequest (approved supplement from #41/#42)
-- =============================================================================
ALTER TABLE public."ProjectExpenseRequest"
  DROP CONSTRAINT IF EXISTS "ProjectExpenseRequest_status_check",
  ADD CONSTRAINT "ProjectExpenseRequest_status_check" CHECK (
    "status" IN (
      'draft',
      'approval_pending',
      'withdrawn',
      'rejected',
      'approved_pending_payment',
      'partially_paid',
      'paid',
      'voided',
      'payment_blocked',
      'abandoned'
    )
  );

-- =============================================================================
-- 12. FundExecutionCase & FundExecutionCommandReceipt & assert_fund_execution_case_contract
--     (approved supplement from #41/#42)
-- =============================================================================
ALTER TABLE public."FundExecutionCase"
  DROP CONSTRAINT IF EXISTS "FundExecutionCase_lifecycle_audit_check",
  DROP CONSTRAINT IF EXISTS "FundExecutionCase_approval_shape_check",
  ADD CONSTRAINT "FundExecutionCase_lifecycle_audit_check" CHECK (
    ("status" = 'draft'
      AND "auditAction" IN ('create_case', 'update_case', 'return_case', 'withdraw_case')
      AND (("auditAction" IN ('create_case', 'update_case')
            AND "submittedByUserId" IS NULL AND "submittedAt" IS NULL
            AND "returnedByUserId" IS NULL AND "returnedAt" IS NULL
            AND "returnReason" IS NULL)
        OR ("auditAction" = 'withdraw_case'
            AND "submittedByUserId" IS NULL AND "submittedAt" IS NULL
            AND "returnedByUserId" IS NULL AND "returnedAt" IS NULL)
        OR ("auditAction" = 'return_case'
            AND btrim("submittedByUserId") <> '' AND "submittedAt" IS NOT NULL
            AND btrim("returnedByUserId") <> '' AND "returnedAt" IS NOT NULL
            AND btrim("returnReason") <> ''))
      AND "confirmedByUserId" IS NULL AND "confirmedAt" IS NULL)
    OR ("status" = 'submitted'
      AND "auditAction" = 'submit_case'
      AND btrim("submittedByUserId") <> '' AND "submittedAt" IS NOT NULL
      AND "returnedByUserId" IS NULL AND "returnedAt" IS NULL AND "returnReason" IS NULL
      AND "confirmedByUserId" IS NULL AND "confirmedAt" IS NULL)
    OR ("status" = 'confirmed'
      AND "auditAction" = 'confirm_case'
      AND btrim("submittedByUserId") <> '' AND "submittedAt" IS NOT NULL
      AND "returnedByUserId" IS NULL AND "returnedAt" IS NULL AND "returnReason" IS NULL
      AND btrim("confirmedByUserId") <> '' AND "confirmedAt" IS NOT NULL)
  ),
  ADD CONSTRAINT "FundExecutionCase_approval_shape_check" CHECK (
    ("status" = 'draft' AND "auditAction" IN ('create_case', 'update_case', 'withdraw_case')
      AND "approvalInstanceId" IS NULL
      AND "approvalInstanceSnapshot" IS NULL
      AND "approvalInstanceFingerprint" IS NULL
      AND "approvalActionLogSnapshot" IS NULL
      AND "approvalActionLogCount" IS NULL
      AND "approvalActionLogFingerprint" IS NULL
      AND "finalApprovalActionLogId" IS NULL
      AND "finalApprovalActionFingerprint" IS NULL)
    OR ("status" = 'submitted'
      AND btrim("approvalInstanceId") <> ''
      AND "approvalInstanceSnapshot" IS NULL
      AND "approvalInstanceFingerprint" IS NULL
      AND "approvalActionLogSnapshot" IS NULL
      AND "approvalActionLogCount" IS NULL
      AND "approvalActionLogFingerprint" IS NULL
      AND "finalApprovalActionLogId" IS NULL
      AND "finalApprovalActionFingerprint" IS NULL)
    OR (("status" = 'confirmed'
          OR ("status" = 'draft' AND "auditAction" = 'return_case'))
      AND btrim("approvalInstanceId") <> ''
      AND jsonb_typeof("approvalInstanceSnapshot") = 'object'
      AND "approvalInstanceFingerprint" ~ '^[0-9a-f]{64}$'
      AND jsonb_typeof("approvalActionLogSnapshot") = 'array'
      AND "approvalActionLogCount" IS NOT NULL
      AND "approvalActionLogCount" >= 1
      AND jsonb_array_length("approvalActionLogSnapshot") = "approvalActionLogCount"
      AND "approvalActionLogFingerprint" ~ '^[0-9a-f]{64}$'
      AND btrim("finalApprovalActionLogId") <> ''
      AND "finalApprovalActionFingerprint" ~ '^[0-9a-f]{64}$')
  );

ALTER TABLE public."FundExecutionCommandReceipt"
  DROP CONSTRAINT IF EXISTS "FundExecutionCommandReceipt_action_check",
  DROP CONSTRAINT IF EXISTS "FundExecutionCommandReceipt_shape_check",
  ADD CONSTRAINT "FundExecutionCommandReceipt_action_check"
    CHECK ("action" IN (
      'create_case', 'update_case', 'submit_case', 'return_case', 'withdraw_case', 'confirm_case'
    )),
  ADD CONSTRAINT "FundExecutionCommandReceipt_shape_check" CHECK (
    "idempotencyKey" ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    AND "payloadFingerprint" ~ '^[0-9a-f]{64}$'
    AND btrim("fundExecutionId") <> ''
    AND jsonb_typeof("responseSnapshot") = 'object'
    AND btrim("createdByUserId") <> ''
    AND btrim("auditRequestId") <> ''
    AND "createdTransactionId" > 0
    AND "createdBackendPid" > 0
    AND (("action" = 'create_case' AND "expectedRevision" IS NULL
          AND "fundExecutionCaseId" IS NOT NULL)
      OR ("action" IN ('update_case', 'submit_case', 'return_case', 'withdraw_case', 'confirm_case')
        AND "fundExecutionCaseId" IS NOT NULL AND "expectedRevision" > 0))
  );

DO $$
DECLARE
  definition text;
  sod_anchor text := $a$AND revision_case."auditAction" IN (
           'create_case', 'update_case', 'submit_case', 'return_case'
         )$a$;
  sod_replacement text := $a$AND revision_case."auditAction" IN (
           'create_case', 'update_case', 'submit_case', 'return_case', 'withdraw_case'
         )$a$;
  trans_anchor text := $a$      OR (predecessor."status" = 'submitted'
        AND case_record."status" = 'confirmed'
        AND case_record."auditAction" = 'confirm_case'
        AND case_record."returnedFromCaseId" IS NULL)
    ) THEN
      RAISE EXCEPTION 'fund_execution_case_transition_invalid';
    END IF;
  END IF;$a$;
  trans_replacement text := $a$      OR (predecessor."status" = 'submitted'
        AND case_record."status" = 'draft'
        AND case_record."auditAction" = 'withdraw_case'
        AND case_record."returnedFromCaseId" IS NULL)
      OR (predecessor."status" = 'submitted'
        AND case_record."status" = 'confirmed'
        AND case_record."auditAction" = 'confirm_case'
        AND case_record."returnedFromCaseId" IS NULL)
    ) THEN
      RAISE EXCEPTION 'fund_execution_case_transition_invalid';
    END IF;
    IF case_record."auditAction" = 'withdraw_case' THEN
      IF case_record."commandActorUserId" IS DISTINCT FROM predecessor."submittedByUserId" THEN
        RAISE EXCEPTION 'fund_execution_case_withdraw_actor_invalid';
      END IF;
      SELECT instance.* INTO approval_record
        FROM "ApprovalInstance" instance
       WHERE instance."id" = predecessor."approvalInstanceId";
      IF NOT FOUND
         OR approval_record."flowType" IS DISTINCT FROM 'fund_execution_case.approve'
         OR approval_record."businessType" IS DISTINCT FROM 'fund_execution_case'
         OR approval_record."businessId" IS DISTINCT FROM case_record."caseKey"
         OR approval_record."applicantUserId" IS DISTINCT FROM predecessor."submittedByUserId"
         OR approval_record."status" IS DISTINCT FROM 'withdrawn'
         OR NOT EXISTS (
           SELECT 1 FROM "ApprovalActionLog" action_log
            WHERE action_log."approvalInstanceId" = approval_record."id"
              AND action_log."action" = 'withdraw'
              AND action_log."actorUserId" = case_record."commandActorUserId"
         )
         OR EXISTS (
           SELECT 1 FROM "ApprovalActionLog" action_log
            WHERE action_log."approvalInstanceId" = approval_record."id"
              AND action_log."action" = 'approve'
         ) THEN
        RAISE EXCEPTION 'fund_execution_case_withdraw_approval_invalid';
      END IF;
    END IF;
  END IF;$a$;
BEGIN
  SELECT pg_catalog.pg_get_functiondef('public.assert_fund_execution_case_contract(text)'::regprocedure) INTO STRICT definition;

  IF (pg_catalog.length(definition) - pg_catalog.length(pg_catalog.replace(definition, sod_anchor, ''))) <> pg_catalog.length(sod_anchor) THEN
    RAISE EXCEPTION 'Unexpected assert_fund_execution_case_contract SoD anchor';
  END IF;
  definition := pg_catalog.replace(definition, sod_anchor, sod_replacement);

  IF (pg_catalog.length(definition) - pg_catalog.length(pg_catalog.replace(definition, trans_anchor, ''))) <> pg_catalog.length(trans_anchor) THEN
    RAISE EXCEPTION 'Unexpected assert_fund_execution_case_contract transition anchor';
  END IF;
  definition := pg_catalog.replace(definition, trans_anchor, trans_replacement);

  EXECUTE definition;
END;
$$;

CREATE OR REPLACE FUNCTION public.guard_fund_execution_case_insert()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  context_request TEXT;
  context_action TEXT;
BEGIN
  context_request := NULLIF(btrim(current_setting('app.fund_execution_request_id', true)), '');
  context_action := NULLIF(btrim(current_setting('app.fund_execution_action', true)), '');
  PERFORM assert_fund_execution_server_context(
    NEW."commandActorUserId", context_request, context_action
  );
  IF context_action NOT IN (
       'create_case', 'update_case', 'submit_case', 'return_case', 'withdraw_case', 'confirm_case'
     )
     OR (NEW."status" = 'draft'
       AND context_action NOT IN ('create_case', 'update_case', 'return_case', 'withdraw_case'))
     OR (NEW."status" = 'submitted' AND context_action <> 'submit_case')
     OR (NEW."status" = 'confirmed' AND context_action <> 'confirm_case') THEN
    RAISE EXCEPTION 'fund_execution_case_action_invalid';
  END IF;
  NEW."auditAction" := context_action;
  NEW."auditRequestId" := context_request;
  NEW."createdTransactionId" := txid_current();
  NEW."createdBackendPid" := pg_backend_pid();
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.guard_fund_execution_case_insert() FROM PUBLIC;

-- =============================================================================
-- 12b. Preserve step ordering on identical createdAt in fund_execution_serial_approval_chain_valid
-- =============================================================================
CREATE OR REPLACE FUNCTION public.fund_execution_serial_approval_chain_valid(
  action_logs jsonb,
  expected_terminal text
)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  event jsonb;
  event_action text;
  event_role text;
  event_step integer;
  current_step integer := 1;
  terminal_state text := NULL;
BEGIN
  IF expected_terminal NOT IN ('approved', 'returned_to_applicant') THEN
    RETURN FALSE;
  END IF;
  IF jsonb_typeof(action_logs) IS DISTINCT FROM 'array' THEN
    RETURN FALSE;
  END IF;

  FOR event IN
    SELECT elem.value
    FROM jsonb_array_elements(action_logs) WITH ORDINALITY AS elem(value, ord)
    ORDER BY
      (elem.value->>'createdAt') ASC,
      CASE
        WHEN (elem.value->'metadata'->>'fundExecutionApprovalStep') ~ '^[12]$'
          THEN (elem.value->'metadata'->>'fundExecutionApprovalStep')::integer
        ELSE 99
      END ASC,
      elem.ord ASC
  LOOP
    event_action := event->>'action';
    IF event_action = 'remind'
       AND event->'metadata'->>'kind' IN ('sms_request', 'sms_result', 'sms_recipient_result') THEN
      CONTINUE;
    END IF;
    IF terminal_state IS NOT NULL THEN
      RETURN FALSE;
    END IF;

    event_role := event->>'approvedRoleKey';
    IF (event->'metadata'->>'fundExecutionApprovalStep') IS NULL
       OR (event->'metadata'->>'fundExecutionApprovalStep') !~ '^[12]$' THEN
      RETURN FALSE;
    END IF;
    event_step := (event->'metadata'->>'fundExecutionApprovalStep')::integer;
    IF ((event->'metadata') - 'approverName' - 'representedName' - 'selfReview' - 'selfReviewReason')
       IS DISTINCT FROM jsonb_build_object('fundExecutionApprovalStep', event_step) THEN
      RETURN FALSE;
    END IF;

    IF current_step = 1 THEN
      IF event_step <> 1 OR event_role IS DISTINCT FROM 'finance_director' THEN
        RETURN FALSE;
      END IF;
      IF event_action = 'approve' THEN
        current_step := 2;
      ELSIF event_action = 'return_to_applicant' THEN
        terminal_state := 'returned_to_applicant';
      ELSE
        RETURN FALSE;
      END IF;
    ELSIF current_step = 2 THEN
      IF event_step <> 2 OR event_role NOT IN ('chairman', 'general_manager') THEN
        RETURN FALSE;
      END IF;
      IF event_action = 'approve' THEN
        terminal_state := 'approved';
      ELSIF event_action = 'return_to_applicant' THEN
        terminal_state := 'returned_to_applicant';
      ELSIF event_action = 'return_to_previous' THEN
        IF nullif(btrim(event->>'comment'), '') IS NULL THEN
          RETURN FALSE;
        END IF;
        current_step := 1;
      ELSE
        RETURN FALSE;
      END IF;
    ELSE
      RETURN FALSE;
    END IF;
  END LOOP;

  RETURN terminal_state = expected_terminal;
END;
$$;
REVOKE ALL ON FUNCTION public.fund_execution_serial_approval_chain_valid(jsonb, text) FROM PUBLIC;

-- =============================================================================
-- 13. Preserve least-privilege EXECUTE grants for jiangkong_runtime
-- =============================================================================
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'jiangkong_runtime') THEN
    GRANT EXECUTE ON FUNCTION public.jg_save_signed_settlement_draft_v1(
      text, text, text, integer, text, text, text, text, text, text, text
    ) TO jiangkong_runtime;
    GRANT EXECUTE ON FUNCTION public.jg_contract_work_completion_approval_v1(
      text, text, text, text, text, text, text
    ) TO jiangkong_runtime;
    GRANT EXECUTE ON FUNCTION public.fund_execution_serial_approval_chain_valid(
      jsonb, text
    ) TO jiangkong_runtime;
  END IF;
END;
$$;

COMMIT;
