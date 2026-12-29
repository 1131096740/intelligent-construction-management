-- Migration #425: Contract V2 archive image support (PDF/JPEG/PNG/WEBP),
-- optional pre-approval counterparty scans (0..20), and company/project-level
-- contract_staff scope for signed supplemental agreements.
--
-- Scope:
--   1. Relax public."ContractArchiveEvidenceFile" mimeType CHECK constraint to
--      allow ('application/pdf','image/jpeg','image/png','image/webp').
--   2. Patch public.jg_contract_archive_v2_parent_guard() to accept those 4 MIME
--      types in fileManifest while preserving OID, metadata, and all 8 sealed
--      table triggers (zero new triggers).
--   3. Update public.jg_assert_contract_archive_v2_manifest(text) so rich_html_pdf
--      allows 0..20 pre-approval counterpartySignedFiles (fixes PR #900 regression
--      when counterparty scan is omitted before approval).
--   4. Update public.jg_submit_contract_signed_change_v1(...) to authorize
--      company-level or project-level UserPosition contract_staff in addition to
--      ProjectMember contract_staff and global contract_director, preserving
--      SECURITY DEFINER, search_path, REVOKE ALL FROM PUBLIC, and jiangkong_runtime
--      EXECUTE grant.
--   5. Conditionally advance the 3-function sealed upward closure verifier chain
--      (#424 -> #425) when protocolVersion = 2 closure row is installed.
--
-- Safety guarantees:
--   - Single atomic transaction, zero destructive DDL, double-apply idempotent.
--   - All identifiers <= 63 ASCII bytes.

BEGIN;

SET LOCAL search_path TO pg_catalog, public, pg_temp;

-- ============================================================================
-- 1. Allow PDF / JPEG / PNG / WEBP in public."ContractArchiveEvidenceFile"
-- ============================================================================
DO $evidence_mime_check$
DECLARE
  constraint_row RECORD;
BEGIN
  FOR constraint_row IN
    SELECT c.conname
    FROM pg_catalog.pg_constraint c
    WHERE c.conrelid = 'public."ContractArchiveEvidenceFile"'::regclass
      AND c.contype = 'c'
      AND pg_catalog.pg_get_constraintdef(c.oid) LIKE '%mimeType%'
  LOOP
    EXECUTE pg_catalog.format(
      'ALTER TABLE public."ContractArchiveEvidenceFile" DROP CONSTRAINT %I',
      constraint_row.conname
    );
  END LOOP;

  ALTER TABLE public."ContractArchiveEvidenceFile"
    ADD CONSTRAINT "ContractArchiveEvidenceFile_mimeType_check"
    CHECK ("mimeType" IN ('application/pdf','image/jpeg','image/png','image/webp'));
END;
$evidence_mime_check$;

-- ============================================================================
-- 2. Patch public.jg_contract_archive_v2_parent_guard() to allow PDF + images
-- ============================================================================
DO $parent_patch$
DECLARE
  target REGPROCEDURE := 'public.jg_contract_archive_v2_parent_guard()'::REGPROCEDURE;
  definition TEXT := pg_catalog.pg_get_functiondef(target);
  prior TEXT := $prior$    OR item ->> 'mimeType' IS DISTINCT FROM 'application/pdf') THEN
    RAISE EXCEPTION '本阶段生成审批合同只接受完整双方签章PDF原件' USING ERRCODE='23514';$prior$;
  successor TEXT := $successor$    OR item ->> 'mimeType' NOT IN ('application/pdf','image/jpeg','image/png','image/webp')) THEN
    RAISE EXCEPTION '本阶段生成审批合同仅接受双方签章PDF或图片原件' USING ERRCODE='23514';$successor$;
BEGIN
  IF pg_catalog.strpos(definition, successor) > 0 THEN
    RETURN;
  END IF;
  IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, prior)) <> 2 THEN
    RAISE EXCEPTION '归档父记录原件格式守卫定义已变化' USING ERRCODE = '55000';
  END IF;
  EXECUTE pg_catalog.replace(definition, prior, successor);
END;
$parent_patch$;

-- ============================================================================
-- 3. Allow 0..20 pre-approval counterpartySignedFiles in rich_html_pdf manifest
-- ============================================================================
CREATE OR REPLACE FUNCTION public.jg_assert_contract_archive_v2_manifest(p_archive_id TEXT) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = pg_catalog, public AS $manifest$
DECLARE a RECORD; v RECORD; c RECORD; r RECORD; t RECORD; e JSONB; x JSONB; l JSONB; actual JSONB; s JSONB; word_ref JSONB; pdf_ref JSONB; participant RECORD; n BIGINT; review RECORD; review_document JSONB; coverage_row JSONB; review_sources JSONB := '[]'::JSONB; seen_pairs JSONB := '[]'::JSONB; review_pair JSONB; side TEXT; left_yuan NUMERIC; right_yuan NUMERIC; excluded_yuan NUMERIC := 0; commitment_delta NUMERIC;
BEGIN
  SELECT "id", "contractVersionId", "fileId", "uploadedByUserId", "confirmedByUserId", "confirmedAt", "status", "archiveProtocolVersion", "archiveSource", "approvalInstanceId", "sealTaskId", "idempotencyKey", "requestSha256", "sourceRevision", "documentContentRevision", "documentContentFingerprint", "authoritySnapshot", "authoritySha256", "fileManifestSha256", "responseSnapshot"
    INTO a FROM public."ContractArchiveFile" WHERE "id" = p_archive_id;
  IF NOT FOUND OR a."archiveProtocolVersion" IS DISTINCT FROM 2 OR a."archiveSource" IS DISTINCT FROM 'generated_approval' THEN
    RAISE EXCEPTION '未找到可用的新版合同归档权威' USING ERRCODE = '23514';
  END IF;
  SELECT "id", "contractId", "versionNo", "changeType", "numericProtocolVersion", "signingSubjectType", "documentContentRevision", "documentContentFingerprint", "companyEntityIdSnapshot", "companyEntityVersionId", "companyEntityNameSnapshot", "companyEntityCreditCodeSnapshot", "companyEntityRegisteredAddressSnapshot", "amountYuan", "amountLimitType", "pricingNature", "amountSource"
    INTO v FROM public."ContractVersion" WHERE "id" = a."contractVersionId";
  SELECT "id", "projectId", "ownerUserId", "voidedAt", "code" INTO c FROM public."Contract" WHERE "id" = v."contractId";
  SELECT "id", "businessId", "businessType", "flowType", "status", "applicantUserId", "frozenNodes" INTO r FROM public."ApprovalInstance" WHERE "id" = a."approvalInstanceId";
  SELECT "id", "contractVersionId", "approvalInstanceId", "handlerUserId", "status", "completedByUserId", "completedAt" INTO t FROM public."ContractSealTask" WHERE "id" = a."sealTaskId";
  e := a."authoritySnapshot"; x := e -> 'sourceBasis'; l := e -> 'fileManifest';
  IF v."id" IS NULL OR c."id" IS NULL OR c."voidedAt" IS NOT NULL OR v."numericProtocolVersion" IS DISTINCT FROM 2 OR v."changeType" IS DISTINCT FROM 'original' OR v."signingSubjectType" IS DISTINCT FROM 'our_company'
    OR a."status" IS DISTINCT FROM 'confirmed' OR a."fileId" IS NOT NULL OR a."confirmedAt" IS NULL OR a."confirmedByUserId" IS DISTINCT FROM a."uploadedByUserId"
    OR e ->> 'authorityProtocolVersion' IS DISTINCT FROM '1' OR e ->> 'projectId' IS DISTINCT FROM c."projectId" OR e ->> 'contractId' IS DISTINCT FROM c."id" OR e ->> 'contractVersionId' IS DISTINCT FROM v."id"
    OR e ->> 'archiveSource' IS DISTINCT FROM a."archiveSource" OR e ->> 'handlerUserId' IS DISTINCT FROM a."uploadedByUserId" OR e ->> 'requestSha256' IS DISTINCT FROM a."requestSha256"
    OR (e ->> 'sourceRevision') IS DISTINCT FROM a."sourceRevision"::TEXT OR (e ->> 'documentContentRevision') IS DISTINCT FROM a."documentContentRevision"::TEXT
    OR e ->> 'documentContentFingerprint' IS DISTINCT FROM a."documentContentFingerprint" OR e ->> 'approvalInstanceId' IS DISTINCT FROM a."approvalInstanceId" OR e ->> 'sealTaskId' IS DISTINCT FROM a."sealTaskId"
    OR (e ->> 'archivedAt')::TIMESTAMPTZ IS DISTINCT FROM (a."confirmedAt" AT TIME ZONE 'UTC')
    OR r."id" IS NULL OR r."businessId" IS DISTINCT FROM v."id" OR r."businessType" IS DISTINCT FROM 'contract_version' OR r."flowType" IS DISTINCT FROM 'contract.approve' OR r."status" IS DISTINCT FROM 'approved'
    OR t."id" IS NULL OR t."contractVersionId" IS DISTINCT FROM v."id" OR t."approvalInstanceId" IS DISTINCT FROM r."id" OR t."status" IS DISTINCT FROM 'completed' OR t."completedByUserId" IS NULL OR t."completedAt" IS NULL
    OR t."handlerUserId" IS DISTINCT FROM a."uploadedByUserId" OR r."applicantUserId" IS DISTINCT FROM a."uploadedByUserId" OR c."ownerUserId" IS DISTINCT FROM a."uploadedByUserId"
    OR v."documentContentRevision" IS DISTINCT FROM a."documentContentRevision" OR v."documentContentFingerprint" IS DISTINCT FROM a."documentContentFingerprint" THEN
    RAISE EXCEPTION '归档轮次、经办或正文来源不一致' USING ERRCODE = '23514';
  END IF;
  IF jsonb_typeof(r."frozenNodes") IS DISTINCT FROM 'array' THEN RAISE EXCEPTION '审批轮次冻结来源缺失' USING ERRCODE = '23514'; END IF;
  SELECT count(*), jsonb_agg(node -> 'submissionSnapshot') -> 0 INTO n, s FROM jsonb_array_elements(r."frozenNodes") node WHERE node ? 'submissionSnapshot';
  IF n IS DISTINCT FROM 1 OR s ->> 'submissionProtocolVersion' IS DISTINCT FROM '2' OR s ->> 'contractVersionId' IS DISTINCT FROM v."id"
    OR s ->> 'documentContentRevision' IS DISTINCT FROM a."documentContentRevision"::TEXT OR s ->> 'documentContentFingerprint' IS DISTINCT FROM a."documentContentFingerprint"
    OR s ->> 'draftRevision' IS DISTINCT FROM a."sourceRevision"::TEXT THEN
    RAISE EXCEPTION '归档必须使用唯一真实本轮提交来源' USING ERRCODE = '23514';
  END IF;
  IF x #>> '{sourceLocator,projectId}' IS DISTINCT FROM c."projectId" OR x #>> '{sourceLocator,contractId}' IS DISTINCT FROM c."id" OR x #>> '{sourceLocator,contractVersionId}' IS DISTINCT FROM v."id"
    OR x #>> '{sourceLocator,sourceType}' IS DISTINCT FROM 'contract_version' OR x #>> '{sourceLocator,sourceBusinessId}' IS DISTINCT FROM v."id" OR x #>> '{sourceLocator,entryKind}' IS DISTINCT FROM 'original'
    OR x #>> '{sourceLocator,sourceVersion}' IS DISTINCT FROM v."versionNo"::TEXT OR x #>> '{sourceLocator,versionNo}' IS DISTINCT FROM v."versionNo"::TEXT OR x #>> '{sourceLocator,changeType}' IS DISTINCT FROM 'original'
    OR x #>> '{sourceLocator,formalCode}' IS DISTINCT FROM c."code"
    OR x #>> '{versionEvidence,generatedDocumentId}' IS DISTINCT FROM s ->> 'generatedDocumentId'
    OR x #>> '{versionEvidence,documentContentRevision}' IS DISTINCT FROM s ->> 'documentContentRevision'
    OR x #>> '{versionEvidence,documentContentFingerprint}' IS DISTINCT FROM s ->> 'documentContentFingerprint'
    OR x #>> '{versionEvidence,draftRevision}' IS DISTINCT FROM s ->> 'draftRevision'
    OR x #>> '{versionEvidence,businessTemplateVersionId}' IS DISTINCT FROM s ->> 'businessTemplateVersionId'
    OR x #>> '{versionEvidence,layoutTemplateVersionId}' IS DISTINCT FROM s ->> 'layoutTemplateVersionId'
    OR x #>> '{versionEvidence,sourceSha256}' IS DISTINCT FROM s ->> 'sourceSha256'
    OR x #>> '{versionEvidence,approvalInstanceId}' IS DISTINCT FROM a."approvalInstanceId"
    OR x #>> '{versionEvidence,sealTaskId}' IS DISTINCT FROM a."sealTaskId"
    OR x #>> '{businessTime,handlerUserId}' IS DISTINCT FROM a."uploadedByUserId"
    OR x #>> '{businessTime,archivedAt}' IS DISTINCT FROM e ->> 'archivedAt'
    OR (x #> '{termsAndTax,paymentTerms}') IS DISTINCT FROM s -> 'paymentTerms'
    OR (x #> '{termsAndTax,taxFacts}') IS DISTINCT FROM s -> 'taxFacts'
    OR (x #> '{subjects,signingIdentity}') IS DISTINCT FROM s -> 'signingIdentity'
    OR (x #> '{subjects,parties}') IS DISTINCT FROM s -> 'parties'
    OR (s #>> '{versionFacts,companyEntityVersionId}') IS DISTINCT FROM v."companyEntityVersionId"
    OR (s #>> '{versionFacts,companyEntityIdSnapshot}') IS DISTINCT FROM v."companyEntityIdSnapshot"
    OR (s #>> '{versionFacts,companyEntityNameSnapshot}') IS DISTINCT FROM v."companyEntityNameSnapshot"
    OR (s #>> '{versionFacts,companyEntityCreditCodeSnapshot}') IS DISTINCT FROM v."companyEntityCreditCodeSnapshot"
    OR (s #>> '{versionFacts,companyEntityRegisteredAddressSnapshot}') IS DISTINCT FROM v."companyEntityRegisteredAddressSnapshot" THEN
    RAISE EXCEPTION '独立业务依据必须来自原冻结版本，经营版本沿versionNo' USING ERRCODE = '23514';
  END IF;
  IF (x #>> '{money,numericProtocolVersion}') IS DISTINCT FROM '2'
    OR (x #> '{money,amountCents}') IS DISTINCT FROM 'null'::JSONB
    OR (x #>> '{money,amountLimitType}') IS DISTINCT FROM v."amountLimitType"
    OR (x #>> '{money,pricingNature}') IS DISTINCT FROM v."pricingNature"
    OR (x #>> '{money,amountSource}') IS DISTINCT FROM v."amountSource"
    OR NOT COALESCE((x -> 'money') ? 'amountYuan', FALSE)
    OR NOT COALESCE((x -> 'money') ? 'commitmentDeltaYuan', FALSE)
    OR (x #> '{money,predecessor}') IS DISTINCT FROM 'null'::JSONB
    OR (CASE WHEN v."amountYuan" IS NULL THEN
      (x #>> '{money,amountState}') IS DISTINCT FROM 'unknown' OR (x #> '{money,amountYuan}') IS DISTINCT FROM 'null'::JSONB
      OR (x #> '{money,commitmentDeltaYuan}') IS DISTINCT FROM 'null'::JSONB
    ELSE (x #>> '{money,amountState}') IS DISTINCT FROM 'known'
      OR CASE WHEN (x #>> '{money,amountYuan}') ~ '^(0|[1-9][0-9]{0,19})(\.[0-9]{1,4})?$'
        THEN (x #>> '{money,amountYuan}')::NUMERIC IS DISTINCT FROM v."amountYuan" ELSE TRUE END END) THEN
    RAISE EXCEPTION '独立来源金额必须保真实四位与未知，不得按分或补零' USING ERRCODE='23514';
  END IF;
  FOR review IN
    SELECT candidate.* FROM (
      SELECT er."id", er."revision", er."confirmedAt", er."leftSourceRef", er."rightSourceRef", er."coverage", er."frozenSources",
        max(er."confirmedAt") OVER (PARTITION BY er."leftSourceRef", er."rightSourceRef") AS latest_confirmed_at
      FROM public."ContractEconomicReview" er
      WHERE er."projectId" = c."projectId" AND er."status" = 'confirmed' AND er."confirmedAt" <= a."confirmedAt"
        AND ('contract:' || c."id") IN (er."leftSourceRef", er."rightSourceRef")
        AND EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(er."frozenSources") = 'array' THEN er."frozenSources" ELSE '[]'::JSONB END) d
          WHERE d ->> 'ref' = 'contract:' || c."id" AND d ->> 'version' = v."id" || ':' || v."documentContentRevision"::TEXT)
    ) candidate WHERE candidate."confirmedAt" = candidate.latest_confirmed_at ORDER BY candidate."id"
  LOOP
    review_pair := jsonb_build_array(review."leftSourceRef", review."rightSourceRef");
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(seen_pairs) pair WHERE pair = review_pair) THEN RAISE EXCEPTION '同一履约文书范围存在同时确认的歧义，不能任取排除金额' USING ERRCODE='23514'; END IF;
    seen_pairs := seen_pairs || jsonb_build_array(review_pair);
    IF review."revision" IS NULL OR review."leftSourceRef" IS NOT DISTINCT FROM review."rightSourceRef"
      OR jsonb_typeof(review."coverage") IS DISTINCT FROM 'array' OR jsonb_typeof(review."frozenSources") IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION '已确认履约排除来源不完整' USING ERRCODE='23514';
    END IF;
    SELECT count(*), jsonb_agg(d) -> 0 INTO n, review_document FROM jsonb_array_elements(review."frozenSources") d WHERE d ->> 'ref' = 'contract:' || c."id";
    IF n IS DISTINCT FROM 1 OR review_document ->> 'version' IS DISTINCT FROM v."id" || ':' || v."documentContentRevision"::TEXT THEN
      RAISE EXCEPTION '履约排除必须来自唯一适用版本的冻结文书' USING ERRCODE='23514';
    END IF;
    review_sources := review_sources || jsonb_build_array(jsonb_build_object('reviewId',review."id",'revision',review."revision",
      'confirmedAt',to_char(review."confirmedAt",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'leftSourceRef',review."leftSourceRef",'rightSourceRef',review."rightSourceRef",
      'frozenDocument',review_document,'coverage',review."coverage"));
    side := CASE WHEN review."leftSourceRef" = 'contract:' || c."id" THEN 'left' ELSE 'right' END;
    FOR coverage_row IN SELECT value FROM jsonb_array_elements(review."coverage") LOOP
      IF jsonb_typeof(coverage_row) IS DISTINCT FROM 'object' OR NOT COALESCE(coverage_row ->> 'owner' IN ('left','right'),FALSE) THEN
        RAISE EXCEPTION '已确认覆盖分项缺少真实归属' USING ERRCODE='23514';
      END IF;
      IF coverage_row -> 'numericProtocolVersion' = '2'::JSONB THEN
        IF coverage_row -> 'leftAmountCents' IS DISTINCT FROM 'null'::JSONB OR coverage_row -> 'rightAmountCents' IS DISTINCT FROM 'null'::JSONB
          OR jsonb_typeof(coverage_row -> 'leftAmountYuan') IS DISTINCT FROM 'string' OR jsonb_typeof(coverage_row -> 'rightAmountYuan') IS DISTINCT FROM 'string'
          OR NOT COALESCE(coverage_row ->> 'leftAmountYuan' ~ '^(0|[1-9][0-9]{0,19})(\.[0-9]{1,4})?$',FALSE)
          OR NOT COALESCE(coverage_row ->> 'rightAmountYuan' ~ '^(0|[1-9][0-9]{0,19})(\.[0-9]{1,4})?$',FALSE) THEN
          RAISE EXCEPTION '履约覆盖四位金额协议不完整，不能按零或分补齐' USING ERRCODE='23514';
        END IF;
        left_yuan := (coverage_row ->> 'leftAmountYuan')::NUMERIC; right_yuan := (coverage_row ->> 'rightAmountYuan')::NUMERIC;
      ELSE
        IF (coverage_row ? 'numericProtocolVersion' AND coverage_row -> 'numericProtocolVersion' IS DISTINCT FROM '1'::JSONB)
          OR jsonb_typeof(coverage_row -> 'leftAmountCents') IS DISTINCT FROM 'string' OR jsonb_typeof(coverage_row -> 'rightAmountCents') IS DISTINCT FROM 'string'
          OR NOT COALESCE(coverage_row ->> 'leftAmountCents' ~ '^(0|[1-9][0-9]*)$',FALSE)
          OR NOT COALESCE(coverage_row ->> 'rightAmountCents' ~ '^(0|[1-9][0-9]*)$',FALSE) THEN
          RAISE EXCEPTION '旧履约覆盖必须保真实分金额，再精确除以一百' USING ERRCODE='23514';
        END IF;
        left_yuan := (coverage_row ->> 'leftAmountCents')::NUMERIC / 100; right_yuan := (coverage_row ->> 'rightAmountCents')::NUMERIC / 100;
      END IF;
      IF coverage_row ->> 'owner' IS DISTINCT FROM side THEN excluded_yuan := excluded_yuan + CASE WHEN side = 'left' THEN left_yuan ELSE right_yuan END; END IF;
    END LOOP;
  END LOOP;
  IF x #> '{money,economicReviewSources}' IS DISTINCT FROM review_sources
    OR jsonb_typeof(x #> '{money,economicExcludedYuan}') IS DISTINCT FROM 'string'
    OR (CASE WHEN x #>> '{money,economicExcludedYuan}' ~ '^(0|[1-9][0-9]{0,19})(\.[0-9]{1,4})?$'
      THEN (x #>> '{money,economicExcludedYuan}')::NUMERIC IS DISTINCT FROM excluded_yuan ELSE TRUE END) THEN
    RAISE EXCEPTION '归档经济排除须与真实已确认适用复核及四位总和一致' USING ERRCODE='23514';
  END IF;
  IF v."amountYuan" IS NOT NULL AND excluded_yuan > v."amountYuan" THEN RAISE EXCEPTION '已确认重叠范围超过合同金额，不能伪造承诺余额' USING ERRCODE='23514'; END IF;
  commitment_delta := CASE WHEN v."amountYuan" IS NULL THEN NULL ELSE v."amountYuan" - excluded_yuan END;
  IF (CASE WHEN commitment_delta IS NULL THEN x #> '{money,commitmentDeltaYuan}' IS DISTINCT FROM 'null'::JSONB
      ELSE CASE WHEN jsonb_typeof(x #> '{money,commitmentDeltaYuan}') = 'string' AND x #>> '{money,commitmentDeltaYuan}' ~ '^-?(0|[1-9][0-9]{0,19})(\.[0-9]{1,4})?$'
        THEN (x #>> '{money,commitmentDeltaYuan}')::NUMERIC IS DISTINCT FROM commitment_delta ELSE TRUE END END)
    OR x #>> '{money,direction}' IS DISTINCT FROM (CASE WHEN commitment_delta IS NULL THEN 'notice' WHEN commitment_delta < 0 THEN 'decrease' ELSE 'increase' END) THEN
    RAISE EXCEPTION '承诺净额及影响方向必须保原金额减真实排除，未知不补零' USING ERRCODE='23514';
  END IF;
  SELECT "id", "projectId", "companyEntityId", "companyEntityVersionId", "effectiveFrom", "endedAt" INTO participant
    FROM public."ProjectParticipatingCompany" WHERE "id" = s #>> '{signingIdentity,company,projectParticipatingCompanyId}';
  IF participant."id" IS NULL OR participant."projectId" IS DISTINCT FROM c."projectId" OR participant."companyEntityId" IS DISTINCT FROM v."companyEntityIdSnapshot"
    OR (x #> '{subjects,participation}') IS DISTINCT FROM jsonb_build_object('id',participant."id",'companyEntityId',participant."companyEntityId",'companyEntityVersionId',participant."companyEntityVersionId",'effectiveFrom',participant."effectiveFrom")
    OR x #>> '{businessTime,businessDay}' IS DISTINCT FROM to_char((a."confirmedAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD')
    OR participant."effectiveFrom" > (((a."confirmedAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Shanghai')::DATE)
    OR (participant."endedAt" IS NOT NULL AND participant."endedAt" <= (((a."confirmedAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Shanghai')::DATE)) THEN
    RAISE EXCEPTION '归档须分别保留真实加入版本与当前签约版本及北京日参与资格' USING ERRCODE='23514';
  END IF;
  IF s ->> 'bodySource' = 'rich_html_pdf' THEN
    IF jsonb_typeof(s -> 'files') IS DISTINCT FROM 'array'
      OR jsonb_typeof(s -> 'counterpartySignedFiles') IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION '本轮合同正文或乙方盖章回传件缺失' USING ERRCODE = '23514';
    END IF;
    pdf_ref := s -> 'files' -> 0;
    IF jsonb_array_length(s -> 'files') <> 1
      OR jsonb_array_length(s -> 'counterpartySignedFiles') NOT BETWEEN 0 AND 20
      OR pdf_ref ->> 'mimeType' IS DISTINCT FROM 'application/pdf'
      OR NULLIF(pdf_ref ->> 'fileId', '') IS NULL
      OR x #> '{versionEvidence,bodySource}' IS DISTINCT FROM '"rich_html_pdf"'::JSONB
      OR x #> '{versionEvidence,generatedDocumentFiles,pdf}' IS DISTINCT FROM pdf_ref
      OR COALESCE(x #> '{versionEvidence,generatedDocumentFiles,word}', 'null'::JSONB) <> 'null'::JSONB
      OR x #> '{versionEvidence,counterpartySignedFiles}' IS DISTINCT FROM s -> 'counterpartySignedFiles'
      OR NOT EXISTS (SELECT 1 FROM public."FileObject" f WHERE f."id" = pdf_ref ->> 'fileId'
        AND f."storageStatus" = 'active' AND f."supersedesFileObjectId" IS NULL
        AND f."mimeType" = 'application/pdf' AND f."sizeBytes" > 0 AND f."sizeBytes"::TEXT = pdf_ref ->> 'sizeBytes'
        AND f."contentSha256" ~ '^[a-f0-9]{64}$' AND f."contentSha256" = pdf_ref ->> 'contentSha256'
        AND starts_with(f."objectKey", 'uploads/contract-rich-body/' || v."id" || '/'))
      OR EXISTS (SELECT 1 FROM jsonb_array_elements(s -> 'counterpartySignedFiles') WITH ORDINALITY scan(item, seq)
        WHERE scan.item ->> 'fileId' IS NOT DISTINCT FROM pdf_ref ->> 'fileId'
          OR scan.item ->> 'displayOrder' IS DISTINCT FROM (scan.seq - 1)::TEXT
          OR NOT EXISTS (SELECT 1 FROM public."FileObject" f WHERE f."id" = scan.item ->> 'fileId'
            AND f."storageStatus" = 'active' AND f."supersedesFileObjectId" IS NULL
            AND f."mimeType" IN ('application/pdf', 'image/jpeg', 'image/png', 'image/webp')
            AND f."mimeType" = scan.item ->> 'mimeType'
            AND f."sizeBytes" > 0 AND f."sizeBytes"::TEXT = scan.item ->> 'sizeBytes'
            AND f."originalName" = scan.item ->> 'originalName'
            AND f."contentSha256" ~ '^[a-f0-9]{64}$' AND f."contentSha256" = scan.item ->> 'contentSha256'
            AND starts_with(f."objectKey", 'uploads/contract-counterparty-scan/' || v."id" || '/')))
      OR (SELECT count(DISTINCT scan ->> 'fileId') FROM jsonb_array_elements(s -> 'counterpartySignedFiles') scan)
        <> jsonb_array_length(s -> 'counterpartySignedFiles')
      OR EXISTS (SELECT 1 FROM jsonb_array_elements(l) item
        WHERE item ->> 'fileId' = pdf_ref ->> 'fileId'
          OR EXISTS (SELECT 1 FROM jsonb_array_elements(s -> 'counterpartySignedFiles') scan
            WHERE scan ->> 'fileId' = item ->> 'fileId')) THEN
      RAISE EXCEPTION '归档依据与本轮合同正文或乙方盖章回传件不一致' USING ERRCODE = '23514';
    END IF;
  ELSIF COALESCE(s ->> 'bodySource', 'legacy_docx') = 'legacy_docx' THEN
    IF jsonb_typeof(s -> 'files') IS DISTINCT FROM 'array' OR jsonb_array_length(s -> 'files') IS DISTINCT FROM 2 THEN RAISE EXCEPTION '当前Word/PDF双格式引用缺失' USING ERRCODE = '23514'; END IF;
    SELECT jsonb_agg(f) -> 0, count(*) INTO word_ref, n FROM jsonb_array_elements(s -> 'files') f WHERE f ->> 'mimeType' = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    IF n IS DISTINCT FROM 1 THEN RAISE EXCEPTION '当前Word引用必须唯一' USING ERRCODE = '23514'; END IF;
    SELECT jsonb_agg(f) -> 0, count(*) INTO pdf_ref, n FROM jsonb_array_elements(s -> 'files') f WHERE f ->> 'mimeType' = 'application/pdf';
    IF n IS DISTINCT FROM 1 OR word_ref ->> 'fileId' IS NOT DISTINCT FROM pdf_ref ->> 'fileId'
      OR (x #> '{versionEvidence,generatedDocumentFiles,word}') IS DISTINCT FROM word_ref OR (x #> '{versionEvidence,generatedDocumentFiles,pdf}') IS DISTINCT FROM pdf_ref THEN
      RAISE EXCEPTION '独立依据不可丢失或拼接当前Word/PDF双引用' USING ERRCODE = '23514';
    END IF;
  ELSE
    RAISE EXCEPTION '当前合同正文来源不支持归档' USING ERRCODE = '23514';
  END IF;
  IF (x -> 'fileManifest') IS DISTINCT FROM l OR e ->> 'sourceBasisSha256' IS DISTINCT FROM encode(public.digest(convert_to(x::TEXT,'UTF8'),'sha256'),'hex')
    OR e ->> 'fileManifestSha256' IS DISTINCT FROM encode(public.digest(convert_to(l::TEXT,'UTF8'),'sha256'),'hex')
    OR a."fileManifestSha256" IS DISTINCT FROM e ->> 'fileManifestSha256'
    OR a."authoritySha256" IS DISTINCT FROM encode(public.digest(convert_to(e::TEXT,'UTF8'),'sha256'),'hex') THEN
    RAISE EXCEPTION '独立依据或归档摘要不一致' USING ERRCODE = '23514';
  END IF;
  SELECT count(*), jsonb_agg(jsonb_build_object('fileId', q."fileId", 'displayOrder', q."displayOrder", 'mimeType', q."mimeType", 'sizeBytes', q."sizeBytes", 'contentSha256', q."contentSha256") ORDER BY q."displayOrder") INTO n, actual FROM public."ContractArchiveEvidenceFile" q WHERE q."archiveFileId" = a."id" AND q."contractVersionId" = v."id";
  IF n = 0 OR actual IS DISTINCT FROM l OR EXISTS (SELECT 1 FROM public."ContractArchiveEvidenceFile" q LEFT JOIN public."FileObject" f ON f."id" = q."fileId" WHERE q."archiveFileId" = a."id" AND (f."id" IS NULL OR f."storageStatus" IS DISTINCT FROM 'active' OR f."supersedesFileObjectId" IS NOT NULL OR f."mimeType" IS DISTINCT FROM q."mimeType" OR f."sizeBytes" IS DISTINCT FROM q."sizeBytes" OR f."contentSha256" IS DISTINCT FROM q."contentSha256"))
    OR EXISTS (SELECT 1 FROM jsonb_array_elements(l) WITH ORDINALITY v(item, seq) WHERE (item ->> 'displayOrder') IS DISTINCT FROM (seq - 1)::TEXT) THEN
    RAISE EXCEPTION '归档原件必须非空、连续有序且与冻结全集合等值' USING ERRCODE = '23514';
  END IF;
END;
$manifest$;
REVOKE ALL ON FUNCTION public.jg_assert_contract_archive_v2_manifest(TEXT) FROM PUBLIC;

-- ============================================================================
-- 4. Align jg_submit_contract_signed_change_v1 with company/project contract_staff
-- ============================================================================
DO $signed_change_patch$
BEGIN
  IF pg_catalog.to_regclass('public.jg_contract_signed_change_submit_witness') IS NULL THEN
    RETURN;
  END IF;

  EXECUTE $fn$
    CREATE OR REPLACE FUNCTION public.jg_submit_contract_signed_change_v1(
      project_id text, contract_id text, version_id text, actor_id text, file_id text,
      file_sha text, file_size integer, page_count integer, summary text, agreement text,
      delta text, expiry text, proof text
    ) RETURNS SETOF public."ContractSignedChange"
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $body$
    DECLARE
      binding public.jg_contract_signed_change_submit_witness%ROWTYPE;
      version public."ContractVersion"%ROWTYPE;
      file_object public."FileObject"%ROWTYPE;
      entry record;
      has_binding boolean;
      previous_amount numeric;
      result_amount numeric;
      next_sequence integer;
      appendix_id text := gen_random_uuid()::text;
      change_row public."ContractSignedChange"%ROWTYPE;
      now_seconds bigint := floor(extract(epoch FROM clock_timestamp()))::bigint;
      declared_at timestamp(3) := clock_timestamp();
    BEGIN
      SELECT * INTO binding FROM public.jg_contract_signed_change_submit_witness WHERE singleton;
      IF binding."databaseOid" IS DISTINCT FROM (SELECT oid FROM pg_database WHERE datname=current_database())
        OR binding."runtimeRoleOid" IS DISTINCT FROM session_user::regrole::oid
        OR session_user = current_user OR has_schema_privilege(session_user, 'public', 'CREATE')
        OR NOT coalesce(expiry ~ '^[0-9]{10}$', false)
        OR NOT coalesce(proof ~ '^[a-f0-9]{64}$', false)
        OR nullif(actor_id, '') IS NULL OR nullif(file_id, '') IS NULL
        OR nullif(contract_id, '') IS NULL OR nullif(version_id, '') IS NULL OR nullif(project_id, '') IS NULL
      THEN
        RAISE EXCEPTION '补充协议提交资格缺失' USING ERRCODE = '42501';
      END IF;
      IF expiry::bigint NOT BETWEEN now_seconds AND now_seconds + 30 OR
        encode(public.hmac(convert_to(public.jg_fund_balance_correction_fields(ARRAY[
          'contract_signed_change_submit_v1', current_database()::text, session_user::text,
          pg_current_xact_id()::text, pg_backend_pid()::text, expiry,
          project_id, contract_id, version_id, actor_id, file_id, file_sha, file_size::text, page_count::text,
          summary, agreement, delta
        ]), 'UTF8'), binding."key", 'sha256'), 'hex') IS DISTINCT FROM proof
      THEN
        RAISE EXCEPTION '补充协议提交凭证不匹配' USING ERRCODE = '42501';
      END IF;
      IF NOT coalesce(file_sha ~ '^[a-f0-9]{64}$', false) OR file_size IS NULL OR file_size <= 0
        OR page_count IS NULL OR page_count <= 0
        OR summary IS NULL OR length(btrim(summary)) NOT BETWEEN 1 AND 1000
        OR (agreement IS NOT NULL AND length(btrim(agreement)) NOT BETWEEN 1 AND 5000)
        OR NOT coalesce(delta ~ '^-?(0|[1-9][0-9]{0,19})(\.[0-9]{1,4})?$', false)
      THEN
        RAISE EXCEPTION '补充协议提交资料不完整' USING ERRCODE = '23514';
      END IF;

      PERFORM 1 FROM public."Contract" c
      WHERE c."id"=contract_id AND c."projectId"=project_id AND c."voidedAt" IS NULL FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION '合同已变化' USING ERRCODE = '23514'; END IF;
      SELECT v.* INTO version FROM public."ContractVersion" v
      WHERE v."contractId"=contract_id AND v."status"='effective'
      ORDER BY v."versionNo" DESC LIMIT 1 FOR UPDATE;
      IF version."id" IS DISTINCT FROM version_id THEN
        RAISE EXCEPTION '当前生效合同版本已变化' USING ERRCODE = '23514';
      END IF;
      PERFORM 1 FROM public."User" u, public."Project" p
      WHERE u."id"=actor_id AND u."isActive" AND p."id"=project_id AND p."isActive" FOR SHARE OF u,p;
      IF NOT FOUND THEN RAISE EXCEPTION '合同经办人或项目已停用' USING ERRCODE = '42501'; END IF;
      IF EXISTS (
        SELECT 1 FROM public."UserPosition" up JOIN public."Position" pos ON pos."id"=up."positionId"
        WHERE up."userId"=actor_id AND pos."key"='super_admin'
      ) THEN
        RAISE EXCEPTION '技术管理员不能提交补充协议' USING ERRCODE = '42501';
      END IF;
      PERFORM 1 FROM public."UserPosition" up JOIN public."Position" pos ON pos."id"=up."positionId"
      WHERE up."userId"=actor_id
        AND (
          (up."projectId" IS NULL AND pos."key"='contract_director')
          OR ((up."projectId" IS NULL OR up."projectId"=project_id) AND pos."key"='contract_staff')
        )
      FOR SHARE OF up,pos;
      IF NOT FOUND THEN
        PERFORM 1 FROM public."ProjectMember" member
        WHERE member."userId"=actor_id AND member."projectId"=project_id AND member."positionKey"='contract_staff' FOR SHARE;
        IF NOT FOUND THEN RAISE EXCEPTION '合同经办角色已变化' USING ERRCODE = '42501'; END IF;
      END IF;
      IF EXISTS (SELECT FROM public."ContractSignedChange" c WHERE c."contractId"=contract_id AND c."status"='pending_review') THEN
        RAISE EXCEPTION '该合同已有待复核的补充协议' USING ERRCODE = '23505', CONSTRAINT = 'ContractSignedChange_one_pending';
      END IF;

      PERFORM pg_advisory_xact_lock(190731, 13);
      SELECT f.* INTO file_object FROM public."FileObject" f WHERE f."id"=file_id FOR UPDATE;
      IF NOT FOUND OR file_object."uploadedByUserId" IS DISTINCT FROM actor_id
        OR file_object."mimeType" IS DISTINCT FROM 'application/pdf'
        OR file_object."storageStatus" IS DISTINCT FROM 'active'
        OR file_object."contentSha256" IS DISTINCT FROM file_sha
        OR file_object."sizeBytes" IS DISTINCT FROM file_size
        OR file_object."supersedesFileObjectId" IS NOT NULL
        OR EXISTS(SELECT FROM public."FileObject" f WHERE f."supersedesFileObjectId"=file_id)
        OR public.jg_project_owner_settlement_voucher_bound(file_id)
      THEN
        RAISE EXCEPTION '已核验的补充协议原件已变化或被占用' USING ERRCODE = '23514';
      END IF;
      FOR entry IN SELECT * FROM public.jg_file_business_collision_columns() LOOP
        EXECUTE format('SELECT EXISTS (SELECT FROM public.%I WHERE %I = $1)', entry."tableName", entry."columnName")
          INTO has_binding USING file_id;
        IF has_binding THEN
          RAISE EXCEPTION '补充协议原件已绑定其他业务' USING ERRCODE = '23514';
        END IF;
      END LOOP;

      SELECT c."effectiveAmountYuan" INTO previous_amount FROM public."ContractSignedChange" c
      WHERE c."contractId"=contract_id AND c."baseVersionId"=version_id AND c."status"='approved'
      ORDER BY c."sequenceNo" DESC LIMIT 1;
      IF NOT FOUND THEN
        previous_amount := CASE
          WHEN version."pricingNature"='framework' AND version."amountLimitType"='unlimited' THEN NULL
          WHEN version."numericProtocolVersion"=2 THEN version."amountYuan"
          ELSE version."amountCents"::numeric / 100 END;
      END IF;
      result_amount := previous_amount + delta::numeric;
      IF result_amount < 0 OR result_amount >= 100000000000000000000::numeric THEN
        RAISE EXCEPTION '变更后的合同金额超出可保存范围' USING ERRCODE = '23514';
      END IF;
      SELECT coalesce(max(c."sequenceNo"),0)+1 INTO next_sequence FROM public."ContractSignedChange" c WHERE c."contractId"=contract_id;

      INSERT INTO public."ContractFormalFile" (
        "id","contractVersionId","purpose","fileId","contentSha256","pageCount","sourceRevision","status",
        "uploadedByUserId","declaredByUserId","declaredAt","declarationSnapshot"
      ) VALUES (
        appendix_id,version_id,'signed_change_appendix',file_id,file_sha,page_count,version."draftRevision",'active',
        actor_id,actor_id,declared_at,jsonb_build_object('includesMutualSignatures',true,'baseVersionId',version_id)
      );
      INSERT INTO public."ContractSignedChange" (
        "id","contractId","baseVersionId","appendixFormalFileId","sequenceNo","summary","paymentAgreementText",
        "amountDeltaYuan","precedingAmountYuan","effectiveAmountYuan","submittedByUserId"
      ) VALUES (
        gen_random_uuid()::text,contract_id,version_id,appendix_id,next_sequence,summary,agreement,
        delta::numeric,previous_amount,result_amount,actor_id
      ) RETURNING * INTO change_row;
      INSERT INTO public."AuditLog" ("id","actorUserId","action","businessType","businessId","metadata")
      VALUES(gen_random_uuid()::text,actor_id,'contract.signed_change.submit','contract_version',version_id,
        jsonb_build_object('changeId',change_row."id",'contractId',contract_id,'appendixFormalFileId',appendix_id));
      RETURN NEXT change_row;
    END;
    $body$;
  $fn$;

  EXECUTE 'REVOKE ALL ON FUNCTION public.jg_submit_contract_signed_change_v1(text,text,text,text,text,text,integer,integer,text,text,text,text,text) FROM PUBLIC';
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'jiangkong_runtime') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.jg_submit_contract_signed_change_v1(text,text,text,text,text,text,integer,integer,text,text,text,text,text) TO jiangkong_runtime';
  END IF;
END;
$signed_change_patch$;

-- ============================================================================
-- 5. Conditional sealed upward closure pin advance (#424 -> #425)
-- ============================================================================
DO $closure_patch$
DECLARE
  item RECORD; body TEXT; definition TEXT; patched TEXT; target REGPROCEDURE; has_closure BOOLEAN := FALSE; body_sha TEXT;
BEGIN
  FOR item IN SELECT * FROM (VALUES
    (
      'public.jg_require_contract_direct_upward_source_v2()',
      '61561ef151ea3448032dd8a5fee3d20fd82d95593388794314fdaf28266ea32d',
      'a2433a7cb4071f44a7b42c12514d2607cfb4ffa262f67288ae9cbf0b0648f6c8',
      $pin1$AND encode(public.digest(convert_to(actual.prosrc,'UTF8'),'sha256'),'hex')='4ac269deb55906d12b5abbbd8c1a98d7af18240d4f964bd5f7a535f5723a3d7d')) THEN$pin1$,
      $repl1$AND encode(public.digest(convert_to(actual.prosrc,'UTF8'),'sha256'),'hex') IN ('4ac269deb55906d12b5abbbd8c1a98d7af18240d4f964bd5f7a535f5723a3d7d','ae996bb90dc67e430a6ac1733b54fe0ca79fc4dab22512c48e55e605379919b9'))) THEN$repl1$,
      $pin2$AND (encode(public.digest(convert_to(p.prosrc,'UTF8'),'sha256'),'hex')=item->>'routineBodySha256'$pin2$,
      $repl2$AND (encode(public.digest(convert_to(p.prosrc,'UTF8'),'sha256'),'hex')=item->>'routineBodySha256'
          OR (t.tgrelid='public."ContractArchiveFile"'::regclass AND t.tgname='ContractArchiveFile_v2_immutable'
            AND p.oid=to_regprocedure('public.jg_contract_archive_v2_parent_guard()')
            AND p.proowner=binding."anchorOwnerOid" AND p.pronamespace=binding."namespaceOid"
            AND item->>'routineBodySha256'='cbc9b7890e3fe02c730c1fa8617eb8b13b74a401c962083506d8a3372ec7a522'
            AND encode(public.digest(convert_to(p.prosrc,'UTF8'),'sha256'),'hex') IN ('4ac269deb55906d12b5abbbd8c1a98d7af18240d4f964bd5f7a535f5723a3d7d','ae996bb90dc67e430a6ac1733b54fe0ca79fc4dab22512c48e55e605379919b9'))$repl2$
    ),
    (
      'public.jg_upward_archive_catalog_projection_v2()',
      'a709c84e2ed33649ee4e402b570db5b7f00b90042da9f4323076f950945aa67f',
      '3d90a320bb5257b99d3751862991e93372a000b6a1f717f9d3ec3059db885182',
      '61561ef151ea3448032dd8a5fee3d20fd82d95593388794314fdaf28266ea32d',
      'a2433a7cb4071f44a7b42c12514d2607cfb4ffa262f67288ae9cbf0b0648f6c8',
      NULL,
      NULL
    ),
    (
      'public.jg_upward_direct_archive_admission_v1()',
      '0fc58c4484a71cc64fac35583a9ee8f6ac28db1f709c401522a81a2980aa1685',
      'd569744ac5f34f406654b93f5ea620d707033e73899824e3c3992924a244abf5',
      'a709c84e2ed33649ee4e402b570db5b7f00b90042da9f4323076f950945aa67f',
      '3d90a320bb5257b99d3751862991e93372a000b6a1f717f9d3ec3059db885182',
      NULL,
      NULL
    )
  ) AS pins(signature, prior_sha, successor_sha, needle1, replacement1, needle2, replacement2) LOOP
    target := pg_catalog.to_regprocedure(item.signature);
    SELECT p.prosrc INTO body FROM pg_catalog.pg_proc p WHERE p.oid=target;
    -- The closure is active only after the staged historical role installation.
    IF item.signature = 'public.jg_require_contract_direct_upward_source_v2()' THEN
      IF body IS NULL OR pg_catalog.to_regclass('public.jg_contract_direct_upward_closure_v2') IS NULL THEN
        EXIT;
      END IF;
      EXECUTE 'SELECT EXISTS (SELECT 1 FROM public.jg_contract_direct_upward_closure_v2 WHERE "protocolVersion"=2)' INTO has_closure;
      IF NOT has_closure THEN
        EXIT;
      END IF;
    END IF;
    body_sha := encode(public.digest(convert_to(body,'UTF8'),'sha256'),'hex');
    IF body_sha = item.successor_sha THEN
      CONTINUE;
    END IF;
    definition := pg_catalog.pg_get_functiondef(target);
    patched := replace(body, item.needle1, item.replacement1);
    IF item.needle2 IS NOT NULL THEN
      patched := replace(patched, item.needle2, item.replacement2);
    END IF;
    IF body_sha IS DISTINCT FROM item.prior_sha
      OR encode(public.digest(convert_to(patched,'UTF8'),'sha256'),'hex') IS DISTINCT FROM item.successor_sha
      OR cardinality(string_to_array(definition, body)) <> 2 THEN
      RAISE EXCEPTION '归档来源资格已变化' USING ERRCODE='55000';
    END IF;
    EXECUTE replace(definition, body, patched);
  END LOOP;
END;
$closure_patch$;

COMMIT;
