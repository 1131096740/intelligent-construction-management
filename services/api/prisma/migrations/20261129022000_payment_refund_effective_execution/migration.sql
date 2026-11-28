-- Authoritative state is derived from every confirmed immutable edge.  Until a
-- database-verifiable legacy evidence contract exists, mismatched DATE/snapshot
-- facts are rejected rather than guessed.
CREATE FUNCTION public.jg_payment_effective_state_v1(execution_id text, read_at timestamptz DEFAULT statement_timestamp())
RETURNS TABLE (effective_amount bigint, effective_day date, chain_digest text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE original_amount bigint; original_day date; start_node text; bad boolean;
BEGIN
  IF read_at IS NULL OR NOT isfinite(read_at) OR read_at > clock_timestamp() THEN
    RAISE EXCEPTION 'payment_projection_read_time_invalid' USING ERRCODE='22023';
  END IF;
  SELECT e."amountCents", ((e."paidAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Shanghai')::date
    INTO original_amount, original_day FROM public."PaymentExecution" e
    WHERE e.id = execution_id AND e."createdAt" <= (read_at AT TIME ZONE 'UTC');
  IF NOT FOUND THEN RAISE EXCEPTION 'payment_execution_not_found' USING ERRCODE='23503'; END IF;
  IF EXISTS (SELECT 1 FROM public."PaymentExecutionCorrection" c
    JOIN public."PaymentExecution" e ON e.id=c."paymentExecutionId"
    JOIN public."PaymentRequest" p ON p.id=e."paymentRequestId"
    LEFT JOIN public."RegisteredPaymentFunding" f ON f."executionId"=e.id
    WHERE c."paymentExecutionId"=execution_id AND c.status='confirmed'
    AND c."confirmedAt" <= (read_at AT TIME ZONE 'UTC') AND c."createdAt" <= (read_at AT TIME ZONE 'UTC')
    AND (c."paymentRequestId" IS DISTINCT FROM e."paymentRequestId" OR c."projectId" IS DISTINCT FROM p."projectId"
      OR c."amountDeltaCents" <> c."correctedAmountCents" - c."originalAmountCents"
      OR c."originalSnapshot"->>'paidAt' IS DISTINCT FROM c."originalPaidAt"::text
      OR c."reversalSnapshot"->>'paidAt' IS DISTINCT FROM c."originalPaidAt"::text
      OR c."correctionSnapshot"->>'paidAt' IS DISTINCT FROM c."correctedPaidAt"::text
      OR c."originalSnapshot"->>'entryKind' IS DISTINCT FROM 'original'
      OR c."reversalSnapshot"->>'entryKind' IS DISTINCT FROM 'reversal'
      OR c."correctionSnapshot"->>'entryKind' IS DISTINCT FROM 'correction'
      OR c."originalSnapshot"->>'executionId' IS DISTINCT FROM e.id
      OR c."reversalSnapshot"->>'executionId' IS DISTINCT FROM e.id
      OR c."correctionSnapshot"->>'executionId' IS DISTINCT FROM e.id
      OR c."originalSnapshot"->>'paymentRequestId' IS DISTINCT FROM p.id
      OR c."reversalSnapshot"->>'paymentRequestId' IS DISTINCT FROM p.id
      OR c."correctionSnapshot"->>'paymentRequestId' IS DISTINCT FROM p.id
      OR c."originalSnapshot"->>'projectId' IS DISTINCT FROM p."projectId"
      OR c."originalSnapshot"->>'amountCents' IS DISTINCT FROM c."originalAmountCents"::text
      OR c."reversalSnapshot"->>'amountCents' IS DISTINCT FROM c."originalAmountCents"::text
      OR c."correctionSnapshot"->>'amountCents' IS DISTINCT FROM c."correctedAmountCents"::text
      OR c."originalSnapshot"->>'executedByUserId' IS DISTINCT FROM e."executedByUserId"
      OR c."originalSnapshot"->>'companyEntityIdSnapshot' IS DISTINCT FROM e."companyEntityIdSnapshot"
      OR c."originalSnapshot"->>'fundingAccountId' IS DISTINCT FROM f."accountId"
      OR c."originalSnapshot"->'correctionOf' IS DISTINCT FROM 'null'::jsonb
      OR c."reversalSnapshot"->>'reason' IS DISTINCT FROM c."correctionReason"
      OR c."correctionSnapshot"->>'reason' IS DISTINCT FROM c."correctionReason"
      OR c."reversalSnapshot"->>'adjusts' IS DISTINCT FROM 'original'
      OR c."correctionSnapshot"->>'adjusts' IS DISTINCT FROM 'original'
      OR c."payloadFingerprint" IS DISTINCT FROM encode(public.digest(convert_to(
        '{"kind":"correction-request","paymentId":' || to_json(c."paymentRequestId")::text ||
        ',"executionId":' || to_json(c."paymentExecutionId")::text ||
        ',"actorUserId":' || to_json(c."requestedByUserId")::text ||
        ',"correctedAmountCents":' || to_json(c."correctedAmountCents"::text)::text ||
        ',"correctedPaidAt":' || to_json(c."correctedPaidAt"::text)::text ||
        ',"correctionReason":' || to_json(c."correctionReason")::text || '}', 'UTF8'), 'sha256'), 'hex'))) THEN
    RAISE EXCEPTION 'payment_correction_history_requires_review' USING ERRCODE='23514';
  END IF;
  start_node := original_amount::text || ':' || original_day::text;
  WITH RECURSIVE edges AS (
    SELECT c."originalAmountCents"::text || ':' || c."originalPaidAt"::text AS a,
           c."correctedAmountCents"::text || ':' || c."correctedPaidAt"::text AS b,
           c."amountDeltaCents" AS delta
    FROM public."PaymentExecutionCorrection" c WHERE c."paymentExecutionId"=execution_id AND c.status='confirmed'
      AND c."confirmedAt" <= (read_at AT TIME ZONE 'UTC') AND c."createdAt" <= (read_at AT TIME ZONE 'UTC')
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
      c."originalPaidAt"::text, c."correctedPaidAt"::text, c."confirmedAt"::text) ORDER BY c.id)
      FILTER (WHERE c.id IS NOT NULL), '[]'::jsonb))::text, 'UTF8'), 'sha256'), 'hex') INTO chain_digest
  FROM public."PaymentExecutionCorrection" c
  WHERE c."paymentExecutionId"=execution_id AND c.status='confirmed' AND c."confirmedAt" <= (read_at AT TIME ZONE 'UTC')
    AND c."createdAt" <= (read_at AT TIME ZONE 'UTC');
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
      AND (SELECT count(*) FROM public."AuditLog" a
        WHERE a.action='payment.execution.refund' AND a."businessType"='payment_request'
          AND a."businessId"=r."paymentRequestId" AND a.metadata->>'refundId'=r.id
          AND a.metadata->>'executionId'=execution_id AND a.metadata->>'amountCents'=r."amountCents"::text
          AND a.metadata->>'receivedAt'=r."receivedAt"::text) <> 1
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
BEGIN
  IF OLD.status = 'pending_confirm' AND NEW.status = 'confirmed' THEN
    PERFORM 1 FROM public."PaymentExecution" WHERE id = NEW."paymentExecutionId" FOR UPDATE;
    SELECT effective_amount, effective_day INTO current_amount, current_day FROM public.jg_payment_effective_state_v1(NEW."paymentExecutionId");
    IF NEW."originalAmountCents" <> current_amount OR NEW."originalPaidAt" <> current_day OR
       NEW."originalSnapshot"->>'paidAt' IS DISTINCT FROM NEW."originalPaidAt"::text OR
       NEW."reversalSnapshot"->>'paidAt' IS DISTINCT FROM NEW."originalPaidAt"::text OR
       NEW."correctionSnapshot"->>'paidAt' IS DISTINCT FROM NEW."correctedPaidAt"::text THEN
      RAISE EXCEPTION 'payment_correction_stale_state' USING ERRCODE = '23514';
    END IF;
    SELECT COALESCE(SUM("amountCents"), 0) INTO refunded
    FROM public."PaymentExecutionRefund"
    WHERE "executionType" = 'payment_execution' AND "paymentExecutionId" = NEW."paymentExecutionId";
    IF NEW."correctedAmountCents" < refunded THEN
      RAISE EXCEPTION 'payment_correction_below_refunded' USING ERRCODE = '23514';
    END IF;
    first_refund_day := public.jg_verified_refund_earliest_v1(NEW."paymentExecutionId");
    IF first_refund_day IS NOT NULL AND NEW."correctedPaidAt" > first_refund_day THEN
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
      c."originalPaidAt", c."correctedPaidAt", c."confirmedAt", state.chain_digest
      FROM public."PaymentExecutionCorrection" c WHERE c."paymentExecutionId"=requested_id AND c.status='confirmed'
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
