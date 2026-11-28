-- Authoritative state is derived from every confirmed immutable edge.  Until a
-- database-verifiable legacy evidence contract exists, mismatched DATE/snapshot
-- facts are rejected rather than guessed.
-- Normalize only evidence whose frozen snapshots and request fingerprint agree.
-- Ambiguous historical DATE values and already-posted funding remain blocked.
CREATE FUNCTION public.jg_normalize_payment_correction_v1(
  c public."PaymentExecutionCorrection", e public."PaymentExecution", project_id text, funding_id text
) RETURNS TABLE (original_day date, corrected_day date)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE original_text text; corrected_text text; fingerprint text; original_instant_day date;
BEGIN
  original_text := c."originalSnapshot"->>'paidAt';
  corrected_text := c."correctionSnapshot"->>'paidAt';
  IF original_text IS NULL OR corrected_text IS NULL OR original_text !~ '^\d{4}-\d{2}-\d{2}$'
      OR corrected_text !~ '^\d{4}-\d{2}-\d{2}$' OR NOT pg_input_is_valid(original_text,'date')
      OR NOT pg_input_is_valid(corrected_text,'date') THEN
    RAISE EXCEPTION 'payment_correction_history_requires_review' USING ERRCODE='23514';
  END IF;
  original_day := original_text::date; corrected_day := corrected_text::date;
  IF to_char(original_day,'YYYY-MM-DD') <> original_text OR to_char(corrected_day,'YYYY-MM-DD') <> corrected_text THEN
    RAISE EXCEPTION 'payment_correction_history_requires_review' USING ERRCODE='23514';
  END IF;
  fingerprint := encode(public.digest(convert_to(
    '{"kind":"correction-request","paymentId":' || to_json(c."paymentRequestId")::text ||
    ',"executionId":' || to_json(c."paymentExecutionId")::text ||
    ',"actorUserId":' || to_json(c."requestedByUserId")::text ||
    ',"correctedAmountCents":' || to_json(c."correctedAmountCents"::text)::text ||
    ',"correctedPaidAt":' || to_json(corrected_text)::text ||
    ',"correctionReason":' || to_json(c."correctionReason")::text || '}', 'UTF8'), 'sha256'), 'hex');
  IF c."paymentExecutionId" IS DISTINCT FROM e.id OR c."paymentRequestId" IS DISTINCT FROM e."paymentRequestId"
      OR c."projectId" IS DISTINCT FROM project_id OR c."amountDeltaCents" <> c."correctedAmountCents" - c."originalAmountCents"
      OR c."originalSnapshot"->>'entryKind' IS DISTINCT FROM 'original'
      OR c."reversalSnapshot"->>'entryKind' IS DISTINCT FROM 'reversal'
      OR c."correctionSnapshot"->>'entryKind' IS DISTINCT FROM 'correction'
      OR c."originalSnapshot"->>'executionId' IS DISTINCT FROM e.id
      OR c."reversalSnapshot"->>'executionId' IS DISTINCT FROM e.id
      OR c."correctionSnapshot"->>'executionId' IS DISTINCT FROM e.id
      OR c."originalSnapshot"->>'paymentRequestId' IS DISTINCT FROM e."paymentRequestId"
      OR c."reversalSnapshot"->>'paymentRequestId' IS DISTINCT FROM e."paymentRequestId"
      OR c."correctionSnapshot"->>'paymentRequestId' IS DISTINCT FROM e."paymentRequestId"
      OR c."originalSnapshot"->>'projectId' IS DISTINCT FROM project_id
      OR c."originalSnapshot"->>'amountCents' IS DISTINCT FROM c."originalAmountCents"::text
      OR c."reversalSnapshot"->>'amountCents' IS DISTINCT FROM c."originalAmountCents"::text
      OR c."correctionSnapshot"->>'amountCents' IS DISTINCT FROM c."correctedAmountCents"::text
      OR c."originalSnapshot"->>'executedByUserId' IS DISTINCT FROM e."executedByUserId"
      OR c."originalSnapshot"->>'companyEntityIdSnapshot' IS DISTINCT FROM e."companyEntityIdSnapshot"
      OR c."originalSnapshot"->>'fundingAccountId' IS DISTINCT FROM funding_id
      OR c."originalSnapshot"->'correctionOf' IS DISTINCT FROM 'null'::jsonb
      OR c."reversalSnapshot"->>'paidAt' IS DISTINCT FROM original_text
      OR c."reversalSnapshot"->>'reason' IS DISTINCT FROM c."correctionReason"
      OR c."correctionSnapshot"->>'reason' IS DISTINCT FROM c."correctionReason"
      OR c."reversalSnapshot"->>'adjusts' IS DISTINCT FROM 'original'
      OR c."correctionSnapshot"->>'adjusts' IS DISTINCT FROM 'original'
      OR c."payloadFingerprint" IS DISTINCT FROM fingerprint THEN
    RAISE EXCEPTION 'payment_correction_history_requires_review' USING ERRCODE='23514';
  END IF;
  IF c."originalPaidAt" = original_day AND c."correctedPaidAt" = corrected_day THEN RETURN NEXT; RETURN; END IF;
  original_instant_day := ((e."paidAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Shanghai')::date;
  IF c."originalAmountCents" <> e."amountCents" OR original_day <> original_instant_day
      OR c."originalPaidAt" <> e."paidAt"::date OR c."correctedPaidAt" NOT IN (corrected_day, corrected_day - 1) THEN
    RAISE EXCEPTION 'payment_correction_history_requires_review' USING ERRCODE='23514';
  END IF;
  IF c.status='confirmed' AND (c."fundRegistrationId" IS NOT NULL OR (funding_id IS NOT NULL AND c."amountDeltaCents" <> 0)) THEN
    IF funding_id IS NULL OR c."fundRegistrationId" IS NULL OR c."confirmedByUserId" IS NULL OR c."amountDeltaCents"=0 OR
       (SELECT count(*) FROM public."AuditLog" a WHERE a.action='payment.execution.correction.confirm'
          AND a."businessType"='payment_request' AND a."businessId"=c."paymentRequestId" AND a.metadata->>'correctionId'=c.id) <> 1 OR
       (SELECT count(*) FROM public."FundAccountBalanceRegistration" r
        JOIN public."AuditLog" a ON a.action='payment.execution.correction.confirm' AND a."businessType"='payment_request'
          AND a."businessId"=c."paymentRequestId" AND a."actorUserId"=c."confirmedByUserId"
          AND a.metadata->>'correctionId'=c.id AND a.metadata->>'executionId'=e.id
          AND a.metadata->>'fundRegistrationId'=r.id AND a.metadata->>'amountDeltaCents'=c."amountDeltaCents"::text
          AND a.metadata->>'originalAmountCents'=c."originalAmountCents"::text
          AND a.metadata->>'correctedAmountCents'=c."correctedAmountCents"::text
          AND a.metadata->>'confirmedByUserId'=c."confirmedByUserId" AND a.metadata->>'confirmationKey'=c."confirmationKey"
        WHERE r.id=c."fundRegistrationId" AND r."accountId"=funding_id AND r.kind='payment_correction' AND r.status='confirmed'
          AND r."asOfDate"=corrected_text AND r."evidenceReference"='payment_correction:' || c.id
          AND r."idempotencyKey"='payment_correction:' || c.id AND r."createdByUserId"=c."confirmedByUserId"
          AND r."confirmedByUserId"=c."confirmedByUserId" AND r."payloadFingerprint"=encode(public.digest(convert_to(
            '{"kind":"payment_correction","direction":' || to_json(CASE WHEN c."amountDeltaCents">0 THEN 'debit' ELSE 'credit' END)::text ||
            ',"accountId":' || to_json(funding_id)::text || ',"executionId":' || to_json(e.id)::text ||
            ',"referenceId":' || to_json(c.id)::text || ',"amountCents":' || to_json(abs(c."amountDeltaCents")::text)::text ||
            ',"occurredOn":' || to_json(corrected_text)::text || ',"actorUserId":' || to_json(c."confirmedByUserId")::text || '}',
            'UTF8'), 'sha256'), 'hex')) <> 1 THEN
      RAISE EXCEPTION 'payment_correction_history_requires_review' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEXT;
END;
$$;
REVOKE ALL ON FUNCTION public.jg_normalize_payment_correction_v1(public."PaymentExecutionCorrection",public."PaymentExecution",text,text) FROM PUBLIC;

-- The audit timestamp is the database transaction start, not its commit time.
-- If it is at or before the cutoff while the application timestamp is after it,
-- the historical visibility is unknowable even after the database clock catches up.
CREATE FUNCTION public.jg_payment_correction_cutoff_ambiguous_v1(c public."PaymentExecutionCorrection", read_at timestamptz)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT c."createdAt" <= (read_at AT TIME ZONE 'UTC')
    AND c."confirmedAt" > (read_at AT TIME ZONE 'UTC')
    AND NOT EXISTS (
      SELECT 1 FROM public."AuditLog" a
      WHERE a.action='payment.execution.correction.confirm' AND a."businessType"='payment_request'
        AND a."businessId"=c."paymentRequestId" AND a.metadata->>'correctionId'=c.id
        AND a."actorUserId"=c."confirmedByUserId" AND a.metadata->>'executionId'=c."paymentExecutionId"
        AND a.metadata->>'confirmationKey'=c."confirmationKey"
        AND a."createdAt" > (read_at AT TIME ZONE 'UTC')
        AND 1 = (SELECT count(*) FROM public."AuditLog" b
          WHERE b.action='payment.execution.correction.confirm' AND b."businessType"='payment_request'
            AND b."businessId"=c."paymentRequestId" AND b.metadata->>'correctionId'=c.id)
    );
$$;
REVOKE ALL ON FUNCTION public.jg_payment_correction_cutoff_ambiguous_v1(public."PaymentExecutionCorrection",timestamptz) FROM PUBLIC;

CREATE FUNCTION public.jg_payment_effective_state_v1(execution_id text, read_at timestamptz DEFAULT NULL)
RETURNS TABLE (effective_amount bigint, effective_day date, chain_digest text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE original_amount bigint; original_day date; start_node text; bad boolean;
BEGIN
  IF read_at IS NOT NULL AND (NOT isfinite(read_at) OR read_at > clock_timestamp()) THEN
    RAISE EXCEPTION 'payment_projection_read_time_invalid' USING ERRCODE='22023';
  END IF;
  SELECT e."amountCents", ((e."paidAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Shanghai')::date
    INTO original_amount, original_day FROM public."PaymentExecution" e
    WHERE e.id = execution_id AND (read_at IS NULL OR e."createdAt" <= (read_at AT TIME ZONE 'UTC'));
  IF NOT FOUND THEN RAISE EXCEPTION 'payment_execution_not_found' USING ERRCODE='23503'; END IF;
  -- Current financial state includes all committed confirmations, even old rows
  -- whose application-generated timestamps lie in the database's future.
  -- A historical cutoff cannot establish when an ambiguous row was confirmed.
  IF read_at IS NOT NULL AND EXISTS (
    SELECT 1 FROM public."PaymentExecutionCorrection" c
    WHERE c."paymentExecutionId"=execution_id AND c.status='confirmed'
      AND public.jg_payment_correction_cutoff_ambiguous_v1(c,read_at)
  ) THEN RAISE EXCEPTION 'payment_correction_history_requires_review' USING ERRCODE='23514'; END IF;
  -- Validate every visible edge through the same normalizer used by confirmation.
  PERFORM public.jg_normalize_payment_correction_v1(c,e,p."projectId",f."accountId")
  FROM public."PaymentExecutionCorrection" c
  JOIN public."PaymentExecution" e ON e.id=c."paymentExecutionId"
  JOIN public."PaymentRequest" p ON p.id=e."paymentRequestId"
  LEFT JOIN public."RegisteredPaymentFunding" f ON f."executionId"=e.id
  WHERE c."paymentExecutionId"=execution_id AND c.status='confirmed'
    AND (read_at IS NULL OR (c."confirmedAt" <= (read_at AT TIME ZONE 'UTC') AND c."createdAt" <= (read_at AT TIME ZONE 'UTC')));
  start_node := original_amount::text || ':' || original_day::text;
  WITH RECURSIVE edges AS (
    SELECT c."originalAmountCents"::text || ':' || normalized.original_day::text AS a,
           c."correctedAmountCents"::text || ':' || normalized.corrected_day::text AS b,
           c."amountDeltaCents" AS delta
    FROM public."PaymentExecutionCorrection" c
    JOIN public."PaymentExecution" e ON e.id=c."paymentExecutionId"
    JOIN public."PaymentRequest" p ON p.id=e."paymentRequestId"
    LEFT JOIN public."RegisteredPaymentFunding" f ON f."executionId"=e.id
    CROSS JOIN LATERAL public.jg_normalize_payment_correction_v1(c,e,p."projectId",f."accountId") normalized
    WHERE c."paymentExecutionId"=execution_id AND c.status='confirmed'
      AND (read_at IS NULL OR (c."confirmedAt" <= (read_at AT TIME ZONE 'UTC') AND c."createdAt" <= (read_at AT TIME ZONE 'UTC')))
  ), nodes AS (
    SELECT start_node AS node UNION SELECT a FROM edges UNION SELECT b FROM edges
  ), reach(node) AS (
    SELECT start_node UNION
    SELECT CASE WHEN e.a = r.node THEN e.b ELSE e.a END FROM reach r JOIN edges e ON e.a=r.node OR e.b=r.node
  ), degrees AS (
    SELECT n.node, (SELECT count(*) FROM edges e WHERE e.a=n.node) - (SELECT count(*) FROM edges e WHERE e.b=n.node) AS degree
    FROM nodes n
  )
  SELECT EXISTS(SELECT 1 FROM nodes n WHERE NOT EXISTS (SELECT 1 FROM reach r WHERE r.node=n.node))
    OR EXISTS(SELECT 1 FROM degrees d WHERE d.degree NOT BETWEEN -1 AND 1 OR (d.degree=1 AND d.node<>start_node))
    OR (SELECT count(*) FROM degrees WHERE degree=1) <> (SELECT count(*) FROM degrees WHERE degree=-1)
    OR (SELECT count(*) FROM degrees WHERE degree=-1)>1,
    (original_amount::numeric + COALESCE((SELECT sum(delta) FROM edges),0))::bigint,
    COALESCE((SELECT split_part(node, ':', 2)::date FROM degrees WHERE degree=-1 LIMIT 1), original_day)
    INTO bad, effective_amount, effective_day;
  IF bad OR effective_amount <= 0 THEN RAISE EXCEPTION 'payment_correction_history_requires_review' USING ERRCODE='23514'; END IF;
  SELECT encode(public.digest(convert_to(jsonb_build_array(execution_id, original_amount::text, original_day::text,
    COALESCE(jsonb_agg(jsonb_build_array(c.id, c."originalAmountCents"::text, c."correctedAmountCents"::text,
      c."originalSnapshot"->>'paidAt', c."correctionSnapshot"->>'paidAt', c."confirmedAt"::text) ORDER BY c.id)
      FILTER (WHERE c.id IS NOT NULL), '[]'::jsonb))::text, 'UTF8'), 'sha256'), 'hex') INTO chain_digest
  FROM public."PaymentExecutionCorrection" c
  WHERE c."paymentExecutionId"=execution_id AND c.status='confirmed'
    AND (read_at IS NULL OR (c."confirmedAt" <= (read_at AT TIME ZONE 'UTC') AND c."createdAt" <= (read_at AT TIME ZONE 'UTC')));
  RETURN NEXT;
END;
$$;
REVOKE ALL ON FUNCTION public.jg_payment_effective_state_v1(text,timestamptz) FROM PUBLIC;

-- Old DATE writes may have lost a day. Require the immutable refund audit to
-- agree with each stored day instead of guessing a correction for old data.
CREATE FUNCTION public.jg_verified_refund_earliest_v1(execution_id text)
RETURNS date LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE earliest date;
BEGIN
  IF EXISTS (
    SELECT 1 FROM public."PaymentExecutionRefund" r
    WHERE r."executionType"='payment_execution' AND r."paymentExecutionId"=execution_id
      AND ((SELECT count(*) FROM public."AuditLog" a WHERE a.action='payment.execution.refund'
        AND a."businessType"='payment_request' AND a."businessId"=r."paymentRequestId" AND a.metadata->>'refundId'=r.id) <> 1
      OR (SELECT count(*) FROM public."AuditLog" a
        WHERE a.action='payment.execution.refund' AND a."businessType"='payment_request'
          AND a."businessId"=r."paymentRequestId" AND a.metadata->>'refundId'=r.id
          AND a.metadata->>'executionId'=execution_id AND a.metadata->>'amountCents'=r."amountCents"::text
          AND a.metadata->>'receivedAt'=r."receivedAt"::text) <> 1)
  ) THEN RAISE EXCEPTION 'payment_refund_date_requires_review' USING ERRCODE='23514'; END IF;
  SELECT min(r."receivedAt") INTO earliest FROM public."PaymentExecutionRefund" r
    WHERE r."executionType"='payment_execution' AND r."paymentExecutionId"=execution_id;
  RETURN earliest;
END;
$$;
REVOKE ALL ON FUNCTION public.jg_verified_refund_earliest_v1(text) FROM PUBLIC;

-- A confirmed correction cannot reduce a single execution below its refunds.
-- The execution row is also locked by the refund path, so both transitions
-- serialize before reading the existing facts.
CREATE FUNCTION public.jg_payment_correction_refund_capacity()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE refunded NUMERIC; current_amount BIGINT; current_day DATE; first_refund_day DATE;
  execution_row public."PaymentExecution"; project_id text; funding_id text; normalized record;
BEGIN
  IF OLD.status = 'pending_confirm' AND NEW.status = 'confirmed' THEN
    PERFORM 1 FROM public."PaymentExecution" WHERE id = NEW."paymentExecutionId" FOR UPDATE;
    SELECT * INTO STRICT execution_row FROM public."PaymentExecution" WHERE id=NEW."paymentExecutionId";
    SELECT p."projectId" INTO STRICT project_id FROM public."PaymentRequest" p WHERE p.id=execution_row."paymentRequestId";
    SELECT f."accountId" INTO funding_id FROM public."RegisteredPaymentFunding" f WHERE f."executionId"=execution_row.id;
    SELECT * INTO normalized FROM public.jg_normalize_payment_correction_v1(OLD,execution_row,project_id,funding_id);
    SELECT effective_amount, effective_day INTO current_amount, current_day FROM public.jg_payment_effective_state_v1(NEW."paymentExecutionId");
    IF NEW."originalAmountCents" <> current_amount OR normalized.original_day <> current_day THEN
      RAISE EXCEPTION 'payment_correction_stale_state' USING ERRCODE = '23514';
    END IF;
    SELECT COALESCE(SUM("amountCents"), 0) INTO refunded
    FROM public."PaymentExecutionRefund"
    WHERE "executionType" = 'payment_execution' AND "paymentExecutionId" = NEW."paymentExecutionId";
    IF NEW."correctedAmountCents" < refunded THEN
      RAISE EXCEPTION 'payment_correction_below_refunded' USING ERRCODE = '23514';
    END IF;
    first_refund_day := public.jg_verified_refund_earliest_v1(NEW."paymentExecutionId");
    IF first_refund_day IS NOT NULL AND normalized.corrected_day > first_refund_day THEN
      RAISE EXCEPTION 'payment_correction_after_refund' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "PaymentExecutionCorrection_refund_capacity"
BEFORE UPDATE ON public."PaymentExecutionCorrection"
FOR EACH ROW EXECUTE FUNCTION public.jg_payment_correction_refund_capacity();

CREATE OR REPLACE FUNCTION public."jg_payment_execution_refund_guard"()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  execution_amount BIGINT;
  execution_paid_at DATE;
  already_refunded BIGINT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'payment_execution_refund_is_append_only' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'payment_execution_refund_is_append_only' USING ERRCODE = '23514';
  END IF;

  IF NEW."executionType" = 'company_transfer_repayment' THEN
    PERFORM public."assertOperatingLedgerWriteContext"(NEW."recordedByUserId");
    IF NOT EXISTS (
      SELECT 1
      FROM public."CompanyTransferEvent" returned
      JOIN public."CompanyTransfer" transfer ON transfer.id = returned."transferId"
      JOIN public."CompanyTransferBankClaim" claim
        ON claim."eventId" = returned.id AND claim."observationId" = returned."observationId"
      WHERE returned.id = NEW."companyTransferReturnEventId"
        AND returned.kind = 'returned'
        AND returned."returnedIncomingEventId" = NEW."companyTransferIncomingEventId"
        AND NEW."companyTransferDebtCorrectionId" IS NOT DISTINCT FROM (
          SELECT correction.id FROM public."CompanyTransferOriginalDebtCorrection" correction
          WHERE correction."outgoingEventId" = returned."outgoingEventId" AND correction.status = 'confirmed'
        )
        AND returned."amountCents" = NEW."amountCents"
        AND returned."recordedByUserId" = NEW."recordedByUserId"
        AND NEW."receivedAt" = ((returned."occurredAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Shanghai')::date
        AND NEW."receivedAt" <= (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Shanghai')::date
        AND NEW."projectId" IS NOT DISTINCT FROM transfer."sourceProjectId"
        AND NEW."evidenceReference" = returned."observationId"
        AND NEW."idempotencyKey" = returned."idempotencyKey"
        AND NEW."payloadFingerprint" = returned."requestFingerprint"
    ) THEN RAISE EXCEPTION 'payment_execution_refund_transfer_source_mismatch' USING ERRCODE = '23514'; END IF;
    -- The transfer guard locks the parent and enforces the receipt cap at full timestamp precision.
    RETURN NEW;
  END IF;

  IF NEW."executionType" = 'payment_execution' THEN
    SELECT "amountCents", "paidAt"::date INTO execution_amount, execution_paid_at
    FROM public."PaymentExecution" WHERE "id" = NEW."paymentExecutionId";
  ELSIF NEW."executionType" = 'spot_procurement_payment_execution' THEN
    SELECT "amountCents", "paidAt"::date INTO execution_amount, execution_paid_at
    FROM public."SpotProcurementPaymentExecution"
    WHERE "id" = NEW."spotProcurementPaymentExecutionId" AND "voidedAt" IS NULL;
  ELSE
    SELECT "amountCents", "paidAt"::date INTO execution_amount, execution_paid_at
    FROM public."ExpenseClaimPaymentExecution" WHERE "id" = NEW."expenseClaimPaymentExecutionId";
  END IF;

  IF execution_amount IS NULL THEN
    RAISE EXCEPTION 'payment_execution_refund_original_missing' USING ERRCODE = '23503';
  END IF;
  IF NEW."executionType" <> 'payment_execution' AND NEW."receivedAt" < execution_paid_at THEN
    RAISE EXCEPTION 'payment_execution_refund_before_payment' USING ERRCODE = '23514';
  END IF;
  IF NEW."receivedAt" > (CASE WHEN NEW."executionType" = 'payment_execution'
    THEN (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Shanghai')::date ELSE CURRENT_DATE END) THEN
    RAISE EXCEPTION 'payment_execution_refund_future_date' USING ERRCODE = '23514';
  END IF;

  IF NEW."executionType" = 'payment_execution' THEN
    SELECT COALESCE(SUM("amountCents"), 0) INTO already_refunded
    FROM public."PaymentExecutionRefund"
    WHERE "executionType" = 'payment_execution' AND "paymentExecutionId" = NEW."paymentExecutionId";
  ELSIF NEW."executionType" = 'spot_procurement_payment_execution' THEN
    SELECT COALESCE(SUM("amountCents"), 0) INTO already_refunded
    FROM public."PaymentExecutionRefund"
    WHERE "executionType" = 'spot_procurement_payment_execution'
      AND "spotProcurementPaymentExecutionId" = NEW."spotProcurementPaymentExecutionId";
  ELSE
    SELECT COALESCE(SUM("amountCents"), 0) INTO already_refunded
    FROM public."PaymentExecutionRefund"
    WHERE "executionType" = 'expense_claim_payment_execution'
      AND "expenseClaimPaymentExecutionId" = NEW."expenseClaimPaymentExecutionId";
  END IF;

  IF NEW."executionType" <> 'payment_execution' AND already_refunded + NEW."amountCents" > execution_amount THEN
    RAISE EXCEPTION 'payment_execution_refund_cap_exceeded' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;


-- Only the ordinary-payment capacity check needs elevated visibility.  The
-- existing multi-kind guard remains SECURITY INVOKER with its other checks.
CREATE FUNCTION public.jg_payment_refund_effective_capacity_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE maximum bigint; current_day date; refunded numeric;
BEGIN
  IF NEW."executionType" = 'payment_execution' THEN
    PERFORM 1 FROM public."PaymentExecution" WHERE id=NEW."paymentExecutionId" FOR UPDATE;
    SELECT effective_amount, effective_day INTO maximum, current_day FROM public.jg_payment_effective_state_v1(NEW."paymentExecutionId");
    PERFORM public.jg_verified_refund_earliest_v1(NEW."paymentExecutionId");
    IF NEW."receivedAt" < current_day THEN
      RAISE EXCEPTION 'payment_execution_refund_before_payment' USING ERRCODE='23514';
    END IF;
    SELECT COALESCE(SUM("amountCents"),0) INTO refunded FROM public."PaymentExecutionRefund"
      WHERE "executionType"='payment_execution' AND "paymentExecutionId"=NEW."paymentExecutionId";
    IF refunded + NEW."amountCents" > maximum THEN
      RAISE EXCEPTION 'payment_execution_refund_cap_exceeded' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.jg_payment_refund_effective_capacity_v1() FROM PUBLIC;
CREATE TRIGGER "PaymentExecutionRefund_effective_capacity" BEFORE INSERT ON public."PaymentExecutionRefund"
FOR EACH ROW EXECUTE FUNCTION public.jg_payment_refund_effective_capacity_v1();

-- The backend authenticates and authorizes the user before this selector.
-- It returns no snapshot, account, actor or audit information.
CREATE FUNCTION public.jg_read_payment_refund_capacity_v1(payment_id text, execution_id text)
RETURNS TABLE (effective_amount bigint, effective_day date, refunded_amount numeric, first_refund_day date)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NOT (pg_catalog.has_column_privilege(session_user, 'public."PaymentRequest"', 'id', 'SELECT')
      AND pg_catalog.has_column_privilege(session_user, 'public."PaymentExecution"', 'id', 'SELECT')
      AND pg_catalog.has_column_privilege(session_user, 'public."PaymentExecution"', 'paymentRequestId', 'SELECT')
      AND pg_catalog.has_column_privilege(session_user, 'public."PaymentExecutionRefund"', 'amountCents', 'SELECT')) THEN
    RAISE EXCEPTION 'payment_refund_capacity_read_denied' USING ERRCODE='42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public."PaymentExecution" e JOIN public."PaymentRequest" p ON p.id=e."paymentRequestId"
                 WHERE p.id=payment_id AND e.id=execution_id) THEN RETURN; END IF;
  RETURN QUERY SELECT s.effective_amount, s.effective_day,
    (SELECT COALESCE(SUM(r."amountCents"),0) FROM public."PaymentExecutionRefund" r
      WHERE r."executionType"='payment_execution' AND r."paymentExecutionId"=execution_id),
    public.jg_verified_refund_earliest_v1(execution_id)
  FROM public.jg_payment_effective_state_v1(execution_id) s;
END;
$$;
REVOKE ALL ON FUNCTION public.jg_read_payment_refund_capacity_v1(text,text) FROM PUBLIC;

-- Caller must already have authorized the project and payment details.  This
-- routine checks database role and native project/payment/execution binding;
-- a shared database login does not establish an individual user's identity.
CREATE FUNCTION public.jg_read_payment_projection_corrections_v1(project_id text, execution_ids text[], read_at timestamptz)
RETURNS TABLE (execution_id text, correction_id text, original_amount bigint, corrected_amount bigint,
  original_day date, corrected_day date, confirmed_at timestamp, chain_digest text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE requested_id text; state record; returned_count bigint;
BEGIN
  IF NOT (pg_catalog.has_column_privilege(session_user, 'public."PaymentRequest"', 'id', 'SELECT')
      AND pg_catalog.has_column_privilege(session_user, 'public."PaymentRequest"', 'projectId', 'SELECT')
      AND pg_catalog.has_column_privilege(session_user, 'public."PaymentExecution"', 'id', 'SELECT')
      AND pg_catalog.has_column_privilege(session_user, 'public."PaymentExecution"', 'paymentRequestId', 'SELECT')) THEN
    RAISE EXCEPTION 'payment_projection_read_denied' USING ERRCODE='42501';
  END IF;
  IF project_id IS NULL OR project_id = '' OR octet_length(project_id) > 128 OR execution_ids IS NULL OR cardinality(execution_ids) > 500
      OR octet_length(array_to_string(execution_ids, ',')) > 32768
      OR read_at IS NULL OR NOT isfinite(read_at) OR read_at > clock_timestamp()
      OR EXISTS (SELECT 1 FROM unnest(execution_ids) x WHERE x IS NULL OR x = '' OR octet_length(x) > 128)
      OR (SELECT count(DISTINCT x) FROM unnest(execution_ids) x) <> cardinality(execution_ids) THEN
    RAISE EXCEPTION 'payment_projection_input_invalid' USING ERRCODE='22023';
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(execution_ids) x
    LEFT JOIN public."PaymentExecution" e ON e.id=x
    LEFT JOIN public."PaymentRequest" p ON p.id=e."paymentRequestId"
    WHERE e.id IS NULL OR p.id IS NULL OR p."projectId" IS DISTINCT FROM project_id
      OR e."createdAt" > (read_at AT TIME ZONE 'UTC') OR p."createdAt" > (read_at AT TIME ZONE 'UTC')) THEN
    RAISE EXCEPTION 'payment_projection_scope_invalid' USING ERRCODE='23514';
  END IF;
  SELECT count(*) INTO returned_count FROM public."PaymentExecutionCorrection" c
    WHERE c."paymentExecutionId"=ANY(execution_ids) AND c.status='confirmed'
      AND c."confirmedAt" <= (read_at AT TIME ZONE 'UTC') AND c."createdAt" <= (read_at AT TIME ZONE 'UTC');
  IF returned_count > 20000 THEN RAISE EXCEPTION 'payment_projection_limit_exceeded' USING ERRCODE='54000'; END IF;
  FOREACH requested_id IN ARRAY execution_ids LOOP
    SELECT * INTO state FROM public.jg_payment_effective_state_v1(requested_id, read_at);
    RETURN QUERY SELECT c."paymentExecutionId", c.id, c."originalAmountCents", c."correctedAmountCents",
      normalized.original_day, normalized.corrected_day, c."confirmedAt", state.chain_digest
      FROM public."PaymentExecutionCorrection" c
      JOIN public."PaymentExecution" e ON e.id=c."paymentExecutionId"
      JOIN public."PaymentRequest" p ON p.id=e."paymentRequestId"
      LEFT JOIN public."RegisteredPaymentFunding" f ON f."executionId"=e.id
      CROSS JOIN LATERAL public.jg_normalize_payment_correction_v1(c,e,p."projectId",f."accountId") normalized
      WHERE c."paymentExecutionId"=requested_id AND c.status='confirmed'
        AND c."confirmedAt" <= (read_at AT TIME ZONE 'UTC') AND c."createdAt" <= (read_at AT TIME ZONE 'UTC')
      ORDER BY c.id;
  END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION public.jg_read_payment_projection_corrections_v1(text,text[],timestamptz) FROM PUBLIC;

-- Discover only executions that have a confirmed correction, including those
-- missing an OperatingFact so the authorized caller can report the gap.
CREATE FUNCTION public.jg_find_payment_projection_correction_executions_v1(
  project_id text, read_at timestamptz, after_execution_id text, page_limit integer
) RETURNS TABLE (execution_id text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NOT (pg_catalog.has_column_privilege(session_user, 'public."PaymentRequest"', 'id', 'SELECT')
      AND pg_catalog.has_column_privilege(session_user, 'public."PaymentRequest"', 'projectId', 'SELECT')
      AND pg_catalog.has_column_privilege(session_user, 'public."PaymentExecution"', 'id', 'SELECT')
      AND pg_catalog.has_column_privilege(session_user, 'public."PaymentExecution"', 'paymentRequestId', 'SELECT')) THEN
    RAISE EXCEPTION 'payment_projection_read_denied' USING ERRCODE='42501';
  END IF;
  IF project_id IS NULL OR project_id = '' OR octet_length(project_id) > 128 OR
      read_at IS NULL OR NOT isfinite(read_at) OR read_at > clock_timestamp() OR
      page_limit IS NULL OR page_limit < 1 OR page_limit > 500 OR
      (after_execution_id IS NOT NULL AND (after_execution_id = '' OR octet_length(after_execution_id) > 128)) THEN
    RAISE EXCEPTION 'payment_projection_input_invalid' USING ERRCODE='22023';
  END IF;
  IF EXISTS (SELECT 1 FROM public."PaymentExecutionCorrection" c
    JOIN public."PaymentExecution" e ON e.id=c."paymentExecutionId"
    JOIN public."PaymentRequest" p ON p.id=e."paymentRequestId"
    WHERE p."projectId"=project_id AND c.status='confirmed'
      AND public.jg_payment_correction_cutoff_ambiguous_v1(c,read_at)) THEN
    RAISE EXCEPTION 'payment_correction_history_requires_review' USING ERRCODE='23514';
  END IF;
  RETURN QUERY SELECT candidate.id FROM (
    SELECT DISTINCT c."paymentExecutionId" AS id FROM public."PaymentExecutionCorrection" c
    JOIN public."PaymentExecution" e ON e.id=c."paymentExecutionId"
    JOIN public."PaymentRequest" p ON p.id=e."paymentRequestId"
    WHERE p."projectId"=project_id AND c.status='confirmed'
      AND c."confirmedAt" <= (read_at AT TIME ZONE 'UTC') AND c."createdAt" <= (read_at AT TIME ZONE 'UTC')
      AND e."createdAt" <= (read_at AT TIME ZONE 'UTC') AND p."createdAt" <= (read_at AT TIME ZONE 'UTC')
      AND (after_execution_id IS NULL OR c."paymentExecutionId" COLLATE "C" > after_execution_id COLLATE "C")
  ) candidate ORDER BY candidate.id COLLATE "C" LIMIT page_limit;
END;
$$;
REVOKE ALL ON FUNCTION public.jg_find_payment_projection_correction_executions_v1(text,timestamptz,text,integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.jg_payment_correction_refund_capacity() FROM PUBLIC;
