-- Audit 3C (Migration #430):
-- Allow confirmed third-party on-behalf repayments (`kind = 'repayment'`,
-- `repaymentDebtorCompanyId IS NOT NULL`, `repaymentDebtorCompanyId <> sourceCompanyId`)
-- to serve as `originalTransferId` for subsequent repayment transfers (A -> C, or
-- subsequent on-behalf repayment D -> C for A) in both:
--   1. `public.company_transfer_debt_limit(public."CompanyTransfer", timestamp without time zone)`
--   2. `public.jg_company_repayment_ownership_date(text, text, text)`
--
-- Safety & security guarantees:
--   - Based strictly on the latest #407 (`20261218010000`) definitions (preserving
--     `outbound_loan_offset`, V2 `RegisteredCompanyTransferExecution`, and all existing
--     ordinary-loan / proxy / movement / operational / inter-entity invariants).
--   - Locks the newly created A -> C debt direction to:
--       new creditor = original."sourceCompanyId" (C)
--       new debtor   = original."repaymentDebtorCompanyId" (A)
--       project scope (both debtor & creditor legs) = original."sourceProjectId"
--   - Rejects non-approved / voided / ordinary-repayment / storage / self-referencing
--     sources, wrong creditor/debtor/project, self-repayment, and over-repayment.
--   - Subtracts V1 `settled_return` (`kind = 'returned' AND "returnedIncomingEventId" IS NOT NULL`)
--     and excludes reversed V2 executions from both debt capacity and ownership dates.
--   - Pins `SET search_path = pg_catalog, public, pg_temp`, strips PUBLIC & all
--     inherited non-owner ACLs from both functions, and grants least-privilege
--     `EXECUTE` (no `WITH GRANT OPTION`) ONLY on the `SECURITY INVOKER` helper
--     `company_transfer_debt_limit` when restricted `jiangkong_runtime` exists
--     (mirroring #380/#413/#425); `jg_company_repayment_ownership_date` stays
--     strictly owner-only (0 non-owner ACLs).

BEGIN;

-- =============================================================================
-- 1. Upgrade company_transfer_debt_limit for third-party on-behalf repayments
-- =============================================================================
CREATE OR REPLACE FUNCTION public.company_transfer_debt_limit(t public."CompanyTransfer", cutoff TIMESTAMP DEFAULT NULL)
RETURNS BIGINT
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  loan public."CompanyTransfer"%ROWTYPE;
  proxy public."ContractProxyExecution"%ROWTYPE;
  movement public."FundMovementRelationshipEntry"%ROWTYPE;
  inter public."InterEntityRelationshipEntry"%ROWTYPE;
  operational public."RegisteredOperationalPayment"%ROWTYPE;
  cap BIGINT;
  v2_cap BIGINT;
  changes BIGINT;
  debtor TEXT;
  is_third_party_repayment BOOLEAN;
BEGIN
  IF t."kind" <> 'repayment' THEN RETURN NULL; END IF;
  IF t."sourceCompanyId" IS NOT DISTINCT FROM t."destinationCompanyId" THEN
    RAISE EXCEPTION 'company_transfer_original_mismatch';
  END IF;
  debtor := t."repaymentDebtorCompanyId";
  IF debtor IS NULL THEN debtor := t."sourceCompanyId"; END IF;
  IF debtor IS NOT DISTINCT FROM t."destinationCompanyId" THEN
    RAISE EXCEPTION 'company_transfer_original_mismatch';
  END IF;
  IF t."originalTransferId" IS NOT NULL THEN
    SELECT * INTO loan FROM public."CompanyTransfer" WHERE "id" = t."originalTransferId" FOR UPDATE;
    IF loan."id" IS NULL OR loan."id" = t."id" OR loan."status" IS DISTINCT FROM 'approved' THEN
      RAISE EXCEPTION 'company_transfer_original_mismatch';
    END IF;
    is_third_party_repayment :=
      loan."kind" = 'repayment'
      AND loan."repaymentDebtorCompanyId" IS NOT NULL
      AND loan."repaymentDebtorCompanyId" <> loan."sourceCompanyId";
    IF loan."kind" = 'loan' THEN
      IF loan."sourceCompanyId" <> t."destinationCompanyId"
        OR loan."destinationCompanyId" <> debtor
        OR loan."sourceProjectId" IS DISTINCT FROM t."destinationProjectId"
        OR loan."destinationProjectId" IS DISTINCT FROM t."sourceProjectId" THEN
        RAISE EXCEPTION 'company_transfer_original_mismatch';
      END IF;
    ELSIF is_third_party_repayment THEN
      -- Third-party on-behalf repayment R1:
      --   sourceCompanyId (C) paid on behalf of repaymentDebtorCompanyId (A),
      --   creating an A -> C debt scoped to R1."sourceProjectId" on both sides.
      IF loan."sourceCompanyId" <> t."destinationCompanyId"
        OR loan."repaymentDebtorCompanyId" <> debtor
        OR loan."sourceProjectId" IS DISTINCT FROM t."destinationProjectId"
        OR loan."sourceProjectId" IS DISTINCT FROM t."sourceProjectId" THEN
        RAISE EXCEPTION 'company_transfer_original_mismatch';
      END IF;
    ELSE
      RAISE EXCEPTION 'company_transfer_original_mismatch';
    END IF;
    SELECT coalesce(sum(
      CASE
        WHEN "kind" = 'incoming' THEN "amountCents"
        WHEN "kind" = 'returned' AND "returnedIncomingEventId" IS NOT NULL THEN -"amountCents"
        ELSE 0
      END
    ), 0) INTO cap
    FROM public."CompanyTransferEvent"
    WHERE "transferId" = loan."id"
      AND (cutoff IS NULL OR "occurredAt" <= cutoff);
    SELECT coalesce(sum("amountCents"), 0) INTO v2_cap
    FROM public."RegisteredCompanyTransferExecution"
    WHERE "transferId" = loan."id" AND "status" = 'confirmed'
      AND (cutoff IS NULL OR ("paidOn" || ' 00:00:00')::timestamp(3) <= cutoff);
    cap := greatest(cap + v2_cap, 0);
  ELSIF t."originalProxyId" IS NOT NULL THEN
    SELECT * INTO proxy FROM public."ContractProxyExecution" WHERE "id" = t."originalProxyId" FOR UPDATE;
    IF proxy."status" IS DISTINCT FROM 'confirmed' OR proxy."entryKind" IS DISTINCT FROM 'payment'
      OR proxy."frozenSource"#>>'{debtor,kind}' IS DISTINCT FROM 'participating_company'
      OR proxy."frozenSource"#>>'{actualPayer,kind}' IS DISTINCT FROM 'participating_company'
      OR proxy."frozenSource"#>>'{debtor,id}' IS DISTINCT FROM debtor
      OR proxy."frozenSource"#>>'{actualPayer,id}' IS DISTINCT FROM t."destinationCompanyId"
      OR proxy."projectId" IS DISTINCT FROM t."sourceProjectId"
      OR proxy."projectId" IS DISTINCT FROM t."destinationProjectId" THEN
      RAISE EXCEPTION 'company_transfer_original_mismatch';
    END IF;
    SELECT coalesce(sum("amountCents"), 0) INTO changes
    FROM public."ContractProxyExecution"
    WHERE "originalId" = proxy."id" AND "status" IN ('pending_confirm', 'confirmed')
      AND (cutoff IS NULL OR "occurredAt" <= cutoff);
    cap := CASE WHEN cutoff IS NULL OR proxy."occurredAt" <= cutoff THEN proxy."amountCents" ELSE 0 END - changes;
  ELSIF t."originalFundMovementRelationshipId" IS NOT NULL THEN
    SELECT * INTO movement FROM public."FundMovementRelationshipEntry" WHERE "id" = t."originalFundMovementRelationshipId" FOR UPDATE;
    IF movement."status" IS DISTINCT FROM 'confirmed' OR movement."direction" IS DISTINCT FROM 'increase'
      OR movement."adjustsEntryId" IS NOT NULL OR movement."debtorCompanyEntityId" IS DISTINCT FROM debtor
      OR movement."creditorCompanyEntityId" IS DISTINCT FROM t."destinationCompanyId"
      OR movement."beneficiaryProjectId" IS DISTINCT FROM t."sourceProjectId"
      OR movement."sourceProjectId" IS DISTINCT FROM t."destinationProjectId" THEN
      RAISE EXCEPTION 'company_transfer_original_mismatch';
    END IF;
    SELECT coalesce(sum("amountCents"), 0) INTO changes
    FROM public."FundMovementRelationshipEntry"
    WHERE "adjustsEntryId" = movement."id" AND "status" = 'confirmed' AND "direction" = 'decrease'
      AND (cutoff IS NULL OR "confirmedAt" <= cutoff);
    cap := CASE WHEN cutoff IS NULL OR coalesce(movement."confirmedAt", movement."createdAt") <= cutoff THEN movement."amountCents" ELSE 0 END - changes;
  ELSIF t."originalOperationalPaymentId" IS NOT NULL THEN
    SELECT * INTO operational FROM public."RegisteredOperationalPayment" WHERE id = t."originalOperationalPaymentId" FOR UPDATE;
    IF operational.id IS NULL OR operational."originalDebtorCompanyId" IS DISTINCT FROM debtor
      OR operational."actualPayerCompanyId" IS DISTINCT FROM t."destinationCompanyId"
      OR operational."projectId" IS DISTINCT FROM t."sourceProjectId"
      OR operational."projectId" IS DISTINCT FROM t."destinationProjectId"
      OR operational."originalDebtorCompanyId" = operational."actualPayerCompanyId" THEN
      RAISE EXCEPTION 'company_transfer_original_mismatch';
    END IF;
    cap := CASE WHEN cutoff IS NULL OR operational."paidAt" <= cutoff THEN operational."amountCents" ELSE 0 END;
  ELSE
    SELECT * INTO inter FROM public."InterEntityRelationshipEntry" WHERE "id" = t."originalInterEntityRelationshipId" FOR UPDATE;
    IF inter."status" IS DISTINCT FROM 'confirmed'
      OR inter."entryKind" NOT IN ('proxy_payment', 'outbound_loan_offset')
      OR inter."direction" IS DISTINCT FROM 'increase' OR inter."adjustsEntryId" IS NOT NULL
      OR inter."originalDebtorCompanyId" IS DISTINCT FROM debtor
      OR inter."creditorCompanyId" IS DISTINCT FROM t."destinationCompanyId"
      OR inter."projectId" IS NULL OR inter."projectId" IS DISTINCT FROM t."sourceProjectId"
      OR inter."projectId" IS DISTINCT FROM t."destinationProjectId" THEN
      RAISE EXCEPTION 'company_transfer_original_mismatch';
    END IF;
    SELECT coalesce(sum("amountCents"), 0) INTO changes
    FROM public."InterEntityRelationshipEntry"
    WHERE "adjustsEntryId" = inter."id" AND "status" = 'confirmed' AND "direction" = 'decrease'
      AND (cutoff IS NULL OR "confirmedAt" <= cutoff);
    cap := CASE WHEN cutoff IS NULL OR coalesce(inter."confirmedAt", inter."createdAt") <= cutoff THEN inter."amountCents" ELSE 0 END - changes;
  END IF;
  RETURN cap;
END;
$$;

REVOKE ALL ON FUNCTION public.company_transfer_debt_limit(public."CompanyTransfer", timestamp without time zone) FROM PUBLIC;

-- =============================================================================
-- 2. Upgrade jg_company_repayment_ownership_date for third-party repayments
-- =============================================================================
CREATE OR REPLACE FUNCTION public.jg_company_repayment_ownership_date(source_type TEXT, source_id TEXT, project_id TEXT)
RETURNS TIMESTAMP(3)
LANGUAGE plpgsql
STABLE
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  e public."CompanyTransferEvent"%ROWTYPE;
  v2_exec public."RegisteredCompanyTransferExecution"%ROWTYPE;
  t public."CompanyTransfer"%ROWTYPE;
  original public."CompanyTransfer"%ROWTYPE;
  proxy public."ContractProxyExecution"%ROWTYPE;
  movement public."FundMovementRelationshipEntry"%ROWTYPE;
  debt public."InterEntityRelationshipEntry"%ROWTYPE;
  ownership_at TIMESTAMP(3);
  v1_ownership_at TIMESTAMP(3);
  v2_ownership_at TIMESTAMP(3);
  marker TEXT := split_part(source_id, ':', 2);
  v2_kind TEXT := split_part(source_id, ':', 3);
  v2_leg TEXT := split_part(source_id, ':', 4);
  is_relationship BOOLEAN;
  destination_side BOOLEAN;
  is_third_party_original BOOLEAN;
  debtor_id TEXT;
BEGIN
  IF source_type <> 'company_transfer_event' THEN RETURN NULL; END IF;

  IF split_part(source_id, ':', 1) = 'v2' THEN
    SELECT * INTO v2_exec FROM public."RegisteredCompanyTransferExecution" WHERE "id" = marker;
    IF NOT FOUND THEN RAISE EXCEPTION '互转资金事实不存在' USING ERRCODE = '23514'; END IF;
    SELECT * INTO t FROM public."CompanyTransfer" WHERE "id" = v2_exec."transferId";
    IF t."kind" <> 'repayment' THEN RETURN NULL; END IF;
    debtor_id := coalesce(t."repaymentDebtorCompanyId", t."sourceCompanyId");
    is_relationship := v2_kind IN ('relationship', 'relationship_reversal');
    destination_side := v2_kind IN ('in', 'in_reversal');
    IF t."status" <> 'approved'
      OR (v2_kind IN ('out_reversal', 'in_reversal', 'relationship_reversal') AND v2_exec."status" <> 'reversed')
      OR (is_relationship AND t."originalFundMovementRelationshipId" IS NULL)
      OR (NOT is_relationship AND project_id IS DISTINCT FROM
        CASE WHEN destination_side THEN t."destinationProjectId" ELSE t."sourceProjectId" END) THEN
      RAISE EXCEPTION '归还事实与批准项目不一致' USING ERRCODE = '23514';
    END IF;
    IF t."originalTransferId" IS NOT NULL THEN
      SELECT * INTO original FROM public."CompanyTransfer" WHERE "id" = t."originalTransferId";
      IF original."id" IS NULL OR original."id" = t."id" OR original."status" <> 'approved' THEN
        RAISE EXCEPTION '归还主体与原借款不一致' USING ERRCODE = '23514';
      END IF;
      is_third_party_original :=
        original."kind" = 'repayment'
        AND original."repaymentDebtorCompanyId" IS NOT NULL
        AND original."repaymentDebtorCompanyId" <> original."sourceCompanyId";
      IF original."kind" = 'loan' THEN
        IF (original."sourceCompanyId", original."destinationCompanyId", original."sourceProjectId", original."destinationProjectId") IS DISTINCT FROM
          (t."destinationCompanyId", debtor_id, t."destinationProjectId", t."sourceProjectId") THEN
          RAISE EXCEPTION '归还主体与原借款不一致' USING ERRCODE = '23514';
        END IF;
        SELECT min("occurredAt") INTO v1_ownership_at FROM public."CompanyTransferEvent"
          WHERE "transferId" = original."id" AND "kind" = CASE WHEN destination_side THEN 'outgoing' ELSE 'incoming' END
            AND ("occurredAt" + interval '8 hours')::date <= v2_exec."paidOn"::date;
      ELSIF is_third_party_original THEN
        IF (original."sourceCompanyId", original."repaymentDebtorCompanyId", original."sourceProjectId", original."sourceProjectId") IS DISTINCT FROM
          (t."destinationCompanyId", debtor_id, t."destinationProjectId", t."sourceProjectId") THEN
          RAISE EXCEPTION '归还主体与原借款不一致' USING ERRCODE = '23514';
        END IF;
        SELECT min(inc."occurredAt") INTO v1_ownership_at FROM public."CompanyTransferEvent" inc
          WHERE inc."transferId" = original."id"
            AND inc."kind" = 'incoming'
            AND (inc."occurredAt" + interval '8 hours')::date <= v2_exec."paidOn"::date
            AND inc."amountCents" > coalesce((
              SELECT sum(ret."amountCents") FROM public."CompanyTransferEvent" ret
              WHERE ret."returnedIncomingEventId" = inc."id"
            ), 0);
      ELSE
        RAISE EXCEPTION '归还主体与原借款不一致' USING ERRCODE = '23514';
      END IF;
      SELECT min(("paidOn" || ' 00:00:00')::timestamp(3)) INTO v2_ownership_at FROM public."RegisteredCompanyTransferExecution"
        WHERE "transferId" = original."id" AND "status" = 'confirmed' AND "paidOn" <= v2_exec."paidOn";
      ownership_at := least(v1_ownership_at, v2_ownership_at);
    ELSIF t."originalProxyId" IS NOT NULL THEN
      SELECT * INTO proxy FROM public."ContractProxyExecution" WHERE "id" = t."originalProxyId";
      IF proxy."status" <> 'confirmed' OR proxy."entryKind" <> 'payment' OR proxy."projectId" IS DISTINCT FROM project_id OR
        proxy."frozenSource"#>>'{debtor,id}' IS DISTINCT FROM debtor_id OR proxy."frozenSource"#>>'{actualPayer,id}' IS DISTINCT FROM t."destinationCompanyId" THEN
        RAISE EXCEPTION '归还主体与原代付不一致' USING ERRCODE = '23514';
      END IF;
      ownership_at := proxy."occurredAt";
    ELSIF t."originalFundMovementRelationshipId" IS NOT NULL THEN
      SELECT * INTO movement FROM public."FundMovementRelationshipEntry" WHERE "id" = t."originalFundMovementRelationshipId";
      IF movement."status" <> 'confirmed' OR movement."direction" <> 'increase' OR movement."adjustsEntryId" IS NOT NULL OR
        (movement."debtorCompanyEntityId", movement."creditorCompanyEntityId", movement."beneficiaryProjectId", movement."sourceProjectId") IS DISTINCT FROM
        (debtor_id, t."destinationCompanyId", t."sourceProjectId", t."destinationProjectId") THEN
        RAISE EXCEPTION '归还主体与原资金往来不一致' USING ERRCODE = '23514';
      END IF;
      SELECT f."occurredAt" INTO ownership_at FROM public."FundMovementLeg" l JOIN public."OperatingFact" f ON f."id" = l."operatingFactId"
        WHERE l."movementId" = movement."movementId" AND l."projectId" = project_id AND (NOT is_relationship OR l."id" = v2_leg) ORDER BY l."id" LIMIT 1;
    ELSIF t."originalOperationalPaymentId" IS NOT NULL THEN
      SELECT "paidAt" INTO ownership_at FROM public."RegisteredOperationalPayment"
        WHERE "id" = t."originalOperationalPaymentId" AND "originalDebtorCompanyId" = debtor_id
          AND "actualPayerCompanyId" = t."destinationCompanyId" AND "projectId" = project_id;
    ELSIF t."originalInterEntityRelationshipId" IS NOT NULL THEN
      SELECT * INTO debt FROM public."InterEntityRelationshipEntry" WHERE "id" = t."originalInterEntityRelationshipId";
      IF debt."status" <> 'confirmed'
        OR debt."entryKind" NOT IN ('proxy_payment', 'outbound_loan_offset')
        OR debt."direction" <> 'increase' OR debt."adjustsEntryId" IS NOT NULL OR
        (debt."originalDebtorCompanyId", debt."creditorCompanyId", debt."projectId", debt."projectId") IS DISTINCT FROM
        (debtor_id, t."destinationCompanyId", t."sourceProjectId", t."destinationProjectId") OR debt."projectId" IS DISTINCT FROM project_id THEN
        RAISE EXCEPTION '归还主体与原跨主体往来不一致' USING ERRCODE = '23514';
      END IF;
      IF debt."paymentExecutionId" IS NOT NULL THEN SELECT "paidAt" INTO ownership_at FROM public."PaymentExecution" WHERE "id" = debt."paymentExecutionId";
      ELSIF debt."fundExecutionId" IS NOT NULL THEN SELECT "occurredAt" INTO ownership_at FROM public."FundExecution" WHERE "id" = debt."fundExecutionId";
      ELSE ownership_at := coalesce(debt."confirmedAt", debt."createdAt"); END IF;
    END IF;
    IF ownership_at IS NULL OR (ownership_at + interval '8 hours')::date > v2_exec."paidOn"::date THEN
      RAISE EXCEPTION '缺少原债有效归属依据' USING ERRCODE = '23514';
    END IF;
    RETURN ownership_at;
  END IF;

  -- Legacy V1 event path
  is_relationship := marker = 'relationship';
  SELECT * INTO e FROM public."CompanyTransferEvent" WHERE "id" = split_part(source_id, ':', 1);
  IF NOT FOUND THEN RAISE EXCEPTION '互转资金事实不存在' USING ERRCODE = '23514'; END IF;
  SELECT * INTO t FROM public."CompanyTransfer" WHERE "id" = e."transferId";
  IF t."kind" <> 'repayment' THEN RETURN NULL; END IF;
  debtor_id := coalesce(t."repaymentDebtorCompanyId", t."sourceCompanyId");
  destination_side := e."kind" = 'incoming' OR marker = 'refund_destination';
  IF t."status" <> 'approved'
    OR (marker = 'refund_destination' AND e."returnedIncomingEventId" IS NULL)
    OR (is_relationship AND (t."originalFundMovementRelationshipId" IS NULL
      OR (e."kind" <> 'incoming' AND e."returnedIncomingEventId" IS NULL)))
    OR (NOT is_relationship AND project_id IS DISTINCT FROM
      CASE WHEN destination_side THEN t."destinationProjectId" ELSE t."sourceProjectId" END) THEN
    RAISE EXCEPTION '归还事实与批准项目不一致' USING ERRCODE = '23514';
  END IF;
  IF t."originalTransferId" IS NOT NULL THEN
    SELECT * INTO original FROM public."CompanyTransfer" WHERE "id" = t."originalTransferId";
    IF original."id" IS NULL OR original."id" = t."id" OR original."status" <> 'approved' THEN
      RAISE EXCEPTION '归还主体与原借款不一致' USING ERRCODE = '23514';
    END IF;
    is_third_party_original :=
      original."kind" = 'repayment'
      AND original."repaymentDebtorCompanyId" IS NOT NULL
      AND original."repaymentDebtorCompanyId" <> original."sourceCompanyId";
    IF original."kind" = 'loan' THEN
      IF (original."sourceCompanyId", original."destinationCompanyId", original."sourceProjectId", original."destinationProjectId") IS DISTINCT FROM
        (t."destinationCompanyId", debtor_id, t."destinationProjectId", t."sourceProjectId") THEN
        RAISE EXCEPTION '归还主体与原借款不一致' USING ERRCODE = '23514';
      END IF;
      SELECT min("occurredAt") INTO v1_ownership_at FROM public."CompanyTransferEvent"
        WHERE "transferId" = original."id" AND "kind" = CASE WHEN destination_side THEN 'outgoing' ELSE 'incoming' END AND "occurredAt" <= e."occurredAt";
    ELSIF is_third_party_original THEN
      IF (original."sourceCompanyId", original."repaymentDebtorCompanyId", original."sourceProjectId", original."sourceProjectId") IS DISTINCT FROM
        (t."destinationCompanyId", debtor_id, t."destinationProjectId", t."sourceProjectId") THEN
        RAISE EXCEPTION '归还主体与原借款不一致' USING ERRCODE = '23514';
      END IF;
      SELECT min(inc."occurredAt") INTO v1_ownership_at FROM public."CompanyTransferEvent" inc
        WHERE inc."transferId" = original."id"
          AND inc."kind" = 'incoming'
          AND inc."occurredAt" <= e."occurredAt"
          AND inc."amountCents" > coalesce((
            SELECT sum(ret."amountCents") FROM public."CompanyTransferEvent" ret
            WHERE ret."returnedIncomingEventId" = inc."id"
          ), 0);
    ELSE
      RAISE EXCEPTION '归还主体与原借款不一致' USING ERRCODE = '23514';
    END IF;
    SELECT min(("paidOn" || ' 00:00:00')::timestamp(3)) INTO v2_ownership_at FROM public."RegisteredCompanyTransferExecution"
      WHERE "transferId" = original."id" AND "status" = 'confirmed' AND ("paidOn" || ' 00:00:00')::timestamp(3) <= e."occurredAt";
    ownership_at := least(v1_ownership_at, v2_ownership_at);
  ELSIF t."originalProxyId" IS NOT NULL THEN
    SELECT * INTO proxy FROM public."ContractProxyExecution" WHERE "id" = t."originalProxyId";
    IF proxy."status" <> 'confirmed' OR proxy."entryKind" <> 'payment' OR proxy."projectId" IS DISTINCT FROM project_id OR
      proxy."frozenSource"#>>'{debtor,id}' IS DISTINCT FROM debtor_id OR proxy."frozenSource"#>>'{actualPayer,id}' IS DISTINCT FROM t."destinationCompanyId" THEN
      RAISE EXCEPTION '归还主体与原代付不一致' USING ERRCODE = '23514';
    END IF;
    ownership_at := proxy."occurredAt";
  ELSIF t."originalFundMovementRelationshipId" IS NOT NULL THEN
    SELECT * INTO movement FROM public."FundMovementRelationshipEntry" WHERE "id" = t."originalFundMovementRelationshipId";
    IF movement."status" <> 'confirmed' OR movement."direction" <> 'increase' OR movement."adjustsEntryId" IS NOT NULL OR
      (movement."debtorCompanyEntityId", movement."creditorCompanyEntityId", movement."beneficiaryProjectId", movement."sourceProjectId") IS DISTINCT FROM
      (debtor_id, t."destinationCompanyId", t."sourceProjectId", t."destinationProjectId") THEN
      RAISE EXCEPTION '归还主体与原资金往来不一致' USING ERRCODE = '23514';
    END IF;
    SELECT f."occurredAt" INTO ownership_at FROM public."FundMovementLeg" l JOIN public."OperatingFact" f ON f."id" = l."operatingFactId"
      WHERE l."movementId" = movement."movementId" AND l."projectId" = project_id AND (NOT is_relationship OR l."id" = split_part(source_id, ':', 3)) ORDER BY l."id" LIMIT 1;
  ELSIF t."originalOperationalPaymentId" IS NOT NULL THEN
    SELECT "paidAt" INTO ownership_at FROM public."RegisteredOperationalPayment"
      WHERE "id" = t."originalOperationalPaymentId" AND "originalDebtorCompanyId" = debtor_id
        AND "actualPayerCompanyId" = t."destinationCompanyId" AND "projectId" = project_id;
  ELSIF t."originalInterEntityRelationshipId" IS NOT NULL THEN
    SELECT * INTO debt FROM public."InterEntityRelationshipEntry" WHERE "id" = t."originalInterEntityRelationshipId";
    IF debt."status" <> 'confirmed'
      OR debt."entryKind" NOT IN ('proxy_payment', 'outbound_loan_offset')
      OR debt."direction" <> 'increase' OR debt."adjustsEntryId" IS NOT NULL OR
      (debt."originalDebtorCompanyId", debt."creditorCompanyId", debt."projectId", debt."projectId") IS DISTINCT FROM
      (debtor_id, t."destinationCompanyId", t."sourceProjectId", t."destinationProjectId") OR debt."projectId" IS DISTINCT FROM project_id THEN
      RAISE EXCEPTION '归还主体与原跨主体往来不一致' USING ERRCODE = '23514';
    END IF;
    IF debt."paymentExecutionId" IS NOT NULL THEN SELECT "paidAt" INTO ownership_at FROM public."PaymentExecution" WHERE "id" = debt."paymentExecutionId";
    ELSIF debt."fundExecutionId" IS NOT NULL THEN SELECT "occurredAt" INTO ownership_at FROM public."FundExecution" WHERE "id" = debt."fundExecutionId";
    ELSE ownership_at := coalesce(debt."confirmedAt", debt."createdAt"); END IF;
  END IF;
  IF ownership_at IS NULL OR ownership_at > e."occurredAt" THEN RAISE EXCEPTION '缺少原债有效归属依据' USING ERRCODE = '23514'; END IF;
  RETURN ownership_at;
END;
$$;

REVOKE ALL ON FUNCTION public.jg_company_repayment_ownership_date(text, text, text) FROM PUBLIC;

-- =============================================================================
-- 3. Strip all non-owner ACLs, then restore least-privilege runtime EXECUTE ONLY
--    on the SECURITY INVOKER helper company_transfer_debt_limit (when restricted
--    jiangkong_runtime exists, matching #380/#413/#425).
-- =============================================================================
DO $acl_cleanup$
DECLARE
  owner_oid oid := current_user::regrole::oid;
  target record;
  guarded_oids oid[] := ARRAY[
    'public.company_transfer_debt_limit(public."CompanyTransfer",timestamp without time zone)'::regprocedure::oid,
    'public.jg_company_repayment_ownership_date(text,text,text)'::regprocedure::oid
  ];
BEGIN
  FOR target IN
    SELECT p.oid::regprocedure::text AS routine, acl.grantee
    FROM pg_catalog.pg_proc p
    CROSS JOIN LATERAL pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) acl
    WHERE p.oid = ANY (guarded_oids)
      AND acl.grantee <> owner_oid
  LOOP
    EXECUTE format(
      'REVOKE ALL ON FUNCTION %s FROM %s',
      target.routine,
      CASE WHEN target.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(target.grantee)) END
    );
  END LOOP;
END;
$acl_cleanup$;

DO $runtime_grants$
DECLARE
  owner_oid oid := current_user::regrole::oid;
  runtime_oid oid;
  debt_limit_oid oid := 'public.company_transfer_debt_limit(public."CompanyTransfer",timestamp without time zone)'::regprocedure::oid;
  ownership_oid oid := 'public.jg_company_repayment_ownership_date(text,text,text)'::regprocedure::oid;
BEGIN
  SELECT oid INTO runtime_oid
  FROM pg_catalog.pg_roles
  WHERE rolname = 'jiangkong_runtime';

  IF runtime_oid IS NOT NULL THEN
    IF runtime_oid = owner_oid OR EXISTS (
      SELECT 1 FROM pg_catalog.pg_roles
      WHERE oid = runtime_oid
        AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
    ) THEN
      RAISE EXCEPTION 'RUNTIME_ROLE_NOT_RESTRICTED: jiangkong_runtime must be a distinct non-superuser role'
        USING ERRCODE = '55000';
    END IF;

    -- Keep SECURITY INVOKER helper callable from guard_company_transfer_original_reservation()
    -- and jg_company_transfer_correction_validate() running under jiangkong_runtime.
    GRANT EXECUTE ON FUNCTION public.company_transfer_debt_limit(public."CompanyTransfer", timestamp without time zone)
      TO jiangkong_runtime;

    IF NOT pg_catalog.has_function_privilege(runtime_oid, debt_limit_oid, 'EXECUTE')
      OR pg_catalog.has_function_privilege(runtime_oid, debt_limit_oid, 'EXECUTE WITH GRANT OPTION')
    THEN
      RAISE EXCEPTION 'MIGRATION_430_RUNTIME_GRANT_VERIFY_FAILED' USING ERRCODE = '55000';
    END IF;
  END IF;

  -- Verify zero PUBLIC EXECUTE leaks on both functions and zero non-owner ACLs on ownership helper
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_proc p
    CROSS JOIN LATERAL pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
    WHERE p.oid IN (debt_limit_oid, ownership_oid)
      AND a.grantee = 0
      AND a.privilege_type = 'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'MIGRATION_430_PUBLIC_EXECUTE_LEAK' USING ERRCODE = '55000';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_proc p
    CROSS JOIN LATERAL pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
    WHERE p.oid = ownership_oid
      AND a.grantee <> owner_oid
  ) THEN
    RAISE EXCEPTION 'MIGRATION_430_OWNERSHIP_NON_OWNER_ACL' USING ERRCODE = '55000';
  END IF;
END;
$runtime_grants$;

COMMIT;
