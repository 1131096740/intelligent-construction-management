-- Migration #390: Recognize #682 Option A simple upward historical takeovers in
-- `public.jg_historical_signed_settlement_source_v1` so they are classified as
-- `upward` (not misclassified as ordinary `downstream / inside` contracts) in
-- the signed-settlement workbench, draft save/submit/review, and projection.
BEGIN;
SET LOCAL search_path TO pg_catalog, pg_temp;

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
      AND (v."draftData"->>'relationship' IN ('upward','outside')
        OR (v."draftData"->>'relationship'='inside' AND v."draftData"?'historicalSettlementAuthority'))

    UNION ALL

    -- #682 Option A simple upward historical takeover:
    -- Persisted with ContractVersion.changeType = 'original', signingSubjectType = 'our_company',
    -- ContractTakeover.takeoverLevel = 'A', and frozen upward authority in draftData.
    -- Joins the confirmed takeover root version (`tv`, effective or superseded) so a later
    -- effective contract change/supplement (`v`) still classifies as `upward` and never falls
    -- through into the ordinary downstream branch.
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

COMMIT;
