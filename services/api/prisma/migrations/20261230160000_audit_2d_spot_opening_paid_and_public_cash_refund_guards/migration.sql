-- Audit 2D (P1-F):
-- 1. P1-30: Allow included_in_opening spot procurement public_cash executions in
--    jg_validate_spot_public_cash_fact_v1() and jg_validate_spot_public_cash_impact_v1()
--    so opening_paid_notice facts are persisted and projected into openingPaid without
--    double-deducting post-opening public cash funds.
-- 2. Public-cash refunds & executions for spot_procurement_refund and
--    temporary_contract_advance_event: enforce DB-level source-truth triggers and extend
--    OperatingFact / OperatingImpactEntry CHECK constraints and reference validators for
--    public_cash_funds_increase and public_cash payee / actualPayer.
-- 3. Unassigned-company expense_claim_approval corrections: allow sequential
--    :void_remaining:<n> (after refund/correction reopening) and :correction:*
--    amount_correction facts in validateOperatingFactReferences().
-- 4. Maintain least-privilege function ACLs (no PUBLIC or runtime grants).

BEGIN;

-- =============================================================================
-- 1. P1-30: Spot procurement public_cash fact validator (allow included_in_opening)
-- =============================================================================
CREATE OR REPLACE FUNCTION public.jg_validate_spot_public_cash_fact_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $spot_cash$
DECLARE
  source record;
BEGIN
  IF TG_RELID <> 'public."OperatingFact"'::regclass OR TG_OP <> 'INSERT'
    OR current_setting('session_replication_role') <> 'origin' THEN
    RAISE EXCEPTION 'SPOT_PUBLIC_CASH_FACT_TRIGGER_SCOPE' USING ERRCODE = '42501';
  END IF;
  IF NEW."sourceType" IS DISTINCT FROM 'spot_procurement_payment_execution' THEN
    RAISE EXCEPTION 'SPOT_PUBLIC_CASH_FACT_TRIGGER_SCOPE' USING ERRCODE = '42501';
  END IF;
  SELECT execution.id, execution."paidAt", execution."createdAt", execution."executedByUserId",
    execution."amountCents", request.id AS payment_id, request."projectId", request."paymentType",
    request."payeeUserId",
    operational.id AS operational_payment_id, operational."originalDebtorCompanyId",
    operational."openingTreatment"
  INTO source
  FROM public."SpotProcurementPaymentExecution" execution
  JOIN public."SpotProcurementPayment" request ON request.id = execution."paymentId"
  JOIN public."RegisteredOperationalPayment" operational ON operational."spotExecutionId" = execution.id
  JOIN public."RegisteredFundAccount" account ON account.id = operational."accountId"
  WHERE execution.id = NEW."sourceBusinessId"
    AND operational."projectId" = request."projectId"
    AND operational."originalDebtorCompanyId" IS NOT DISTINCT FROM request."originalDebtorCompanyId"
    AND operational."actorUserId" = execution."executedByUserId"
    AND operational."amountCents" = execution."amountCents"
    AND operational."paidAt" = execution."paidAt"
    AND operational."actualPayerCompanyId" IS NULL
    AND operational."actualPayerName" = '公共现金'
    AND operational."openingTreatment" IN ('not_included', 'included_in_opening')
    AND account.kind = 'public_cash' AND account."scopeKey" = 'public_cash'
    AND account."companyEntityId" IS NULL;
  IF NOT FOUND THEN
    IF NEW."actualPayerSubjectKind" = 'public_cash' THEN
      RAISE EXCEPTION 'SPOT_PUBLIC_CASH_FACT_SOURCE' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NOT coalesce(
    NEW."sourceVersion" = 1 AND NEW."entryKind" = 'original' AND NEW."adjustsFactId" IS NULL
    AND NEW."status" = 'confirmed' AND NEW."numericProtocolVersion" = 1
    AND NEW."factKind" = 'downstream_payment' AND NEW."operatingLevel" = 'project'
    AND NEW."evidenceLevel" = 'A' AND NEW."currencyCode" = 'CNY' AND NEW."direction" = 'outflow'
    AND NEW."actualPayerSubjectKind" = 'public_cash' AND NEW."actualPayerSubjectId" = 'public_cash'
    AND (
      (source."originalDebtorCompanyId" IS NULL AND NEW."debtorSubjectKind" IS NULL AND NEW."debtorSubjectId" IS NULL)
      OR (source."originalDebtorCompanyId" IS NOT NULL AND NEW."debtorSubjectKind" = 'participating_company'
        AND NEW."debtorSubjectId" = source."originalDebtorCompanyId")
    )
    AND NEW."creditorSubjectKind" IS NULL
    AND NEW."approvedPayerSubjectKind" IS NULL AND NEW."costBearingCompanySubjectKind" IS NULL
    AND NEW."payeeSubjectKind" = CASE WHEN source."payeeUserId" IS NOT NULL THEN 'employee' ELSE 'downstream_counterparty' END
    AND NEW."projectId" = source."projectId" AND NEW."amountCents" = source."amountCents"
    AND NEW."occurredAt" = source."paidAt" AND NEW."confirmedAt" = source."createdAt"
    AND NEW."confirmedByUserId" = source."executedByUserId"
    AND NEW."idempotencyKey" = 'spot_procurement_payment_execution:' || source.id
    AND NEW."basisSnapshot"->>'authority' = 'spot_procurement_payment_execution'
    AND NEW."sourceSnapshot"->>'formalStatus' = 'confirmed'
    AND NEW."sourceSnapshot"->>'paymentId' = source.payment_id
    AND NEW."sourceSnapshot"->>'actualPayerKind' = 'public_cash'
    AND NEW."sourceSnapshot"->>'registeredOperationalPaymentId' = source.operational_payment_id
    AND NEW."sourceSnapshot"->>'amountCents' = source."amountCents"::text
    AND NEW."sourceSnapshot"->>'executedByUserId' = source."executedByUserId"
    AND coalesce(NEW."sourceSnapshot"->>'openingTreatment', 'not_included') = source."openingTreatment", false
  ) THEN
    RAISE EXCEPTION 'SPOT_PUBLIC_CASH_FACT_SOURCE' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$spot_cash$;

REVOKE ALL ON FUNCTION public.jg_validate_spot_public_cash_fact_v1() FROM PUBLIC;

-- =============================================================================
-- 2. P1-30: Spot procurement public_cash impact validator (opening_paid_notice)
-- =============================================================================
CREATE OR REPLACE FUNCTION public.jg_validate_spot_public_cash_impact_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $spot_cash$
DECLARE
  source record;
BEGIN
  IF TG_RELID <> 'public."OperatingImpactEntry"'::regclass OR TG_OP <> 'INSERT'
    OR current_setting('session_replication_role') <> 'origin' THEN
    RAISE EXCEPTION 'SPOT_PUBLIC_CASH_IMPACT_TRIGGER_SCOPE' USING ERRCODE = '42501';
  END IF;
  IF NEW."sourceType" IS DISTINCT FROM 'spot_procurement_payment_execution' THEN
    RAISE EXCEPTION 'SPOT_PUBLIC_CASH_IMPACT_TRIGGER_SCOPE' USING ERRCODE = '42501';
  END IF;
  SELECT fact."amountCents",
    fact."payeeSubjectKind",
    fact."payeeSubjectId",
    coalesce(fact."sourceSnapshot"->>'openingTreatment', 'not_included') AS opening_treatment
  INTO source
  FROM public."OperatingFact" fact
  WHERE fact.id = NEW."factId" AND fact."projectId" = NEW."projectId"
    AND fact."sourceType" = NEW."sourceType" AND fact."sourceBusinessId" = NEW."sourceBusinessId"
    AND fact."actualPayerSubjectKind" = 'public_cash' AND fact."actualPayerSubjectId" = 'public_cash';
  IF NOT FOUND THEN
    IF NEW."subjectKind" = 'public_cash' OR NEW."impactKind" = 'public_cash_funds_decrease' THEN
      RAISE EXCEPTION 'SPOT_PUBLIC_CASH_IMPACT_SOURCE' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF source.opening_treatment = 'included_in_opening' THEN
    IF NOT coalesce(
      NEW."numericProtocolVersion" = 1 AND NEW."amountCents" = source."amountCents"
      AND NEW.direction = 'notice'
      AND NEW."impactKind" = 'evidence_gap_notice'
      AND NEW."subjectRole" = 'payee'
      AND NEW."subjectKind" = source."payeeSubjectKind"
      AND NEW."subjectId" = source."payeeSubjectId"
      AND NEW."sourceImpactKey" = 'opening_paid_notice'
      AND NEW."idempotencyKey" = 'spot_procurement_payment_execution:' || NEW."sourceBusinessId" || ':opening_paid', false
    ) THEN
      RAISE EXCEPTION 'SPOT_PUBLIC_CASH_IMPACT_SOURCE' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NOT coalesce(
    NEW."numericProtocolVersion" = 1 AND NEW."amountCents" = source."amountCents"
    AND NEW.direction = 'decrease'
    AND NEW."impactKind" = 'public_cash_funds_decrease'
    AND NEW."subjectRole" = 'actual_payer'
    AND NEW."subjectKind" = 'public_cash' AND NEW."subjectId" = 'public_cash'
    AND NEW."sourceImpactKey" = 'public_cash_funds_decrease'
    AND NEW."idempotencyKey" = 'spot_procurement_payment_execution:' || NEW."sourceBusinessId" || ':funds', false
  ) THEN
    RAISE EXCEPTION 'SPOT_PUBLIC_CASH_IMPACT_SOURCE' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$spot_cash$;

REVOKE ALL ON FUNCTION public.jg_validate_spot_public_cash_impact_v1() FROM PUBLIC;

-- =============================================================================
-- 3. Spot procurement public_cash refund source-truth triggers
-- =============================================================================
CREATE OR REPLACE FUNCTION public.jg_validate_spot_refund_public_cash_fact_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $spot_refund_cash$
DECLARE
  source record;
BEGIN
  IF TG_RELID <> 'public."OperatingFact"'::regclass OR TG_OP <> 'INSERT'
    OR current_setting('session_replication_role') <> 'origin' THEN
    RAISE EXCEPTION 'SPOT_REFUND_PUBLIC_CASH_FACT_TRIGGER_SCOPE' USING ERRCODE = '42501';
  END IF;
  IF NEW."sourceType" IS DISTINCT FROM 'spot_procurement_refund' THEN
    RAISE EXCEPTION 'SPOT_REFUND_PUBLIC_CASH_FACT_TRIGGER_SCOPE' USING ERRCODE = '42501';
  END IF;
  IF coalesce(NEW."debtorSubjectKind" = 'public_cash', false)
    OR coalesce(NEW."creditorSubjectKind" = 'public_cash', false)
    OR coalesce(NEW."approvedPayerSubjectKind" = 'public_cash', false)
    OR coalesce(NEW."actualPayerSubjectKind" = 'public_cash', false)
    OR coalesce(NEW."costBearingCompanySubjectKind" = 'public_cash', false) THEN
    RAISE EXCEPTION 'SPOT_REFUND_PUBLIC_CASH_FACT_SOURCE' USING ERRCODE = '23514';
  END IF;
  IF NEW."payeeSubjectKind" IS DISTINCT FROM 'public_cash' THEN
    RETURN NEW;
  END IF;
  SELECT refund.id, refund."amountCents", refund."receivedAt", refund."createdAt",
    refund."recordedByUserId", payment.id AS payment_id, payment."projectId"
  INTO source
  FROM public."SpotProcurementRefund" refund
  JOIN public."SpotProcurementPayment" payment ON payment.id = refund."paymentId"
  WHERE refund.id = NEW."sourceBusinessId"
    AND payment."projectId" = NEW."projectId"
    AND payment."procurementId" = refund."procurementId"
    AND (
      payment."payerAccountKind" = 'public_cash'
      OR EXISTS (
        SELECT 1
        FROM public."SpotProcurementPaymentExecution" exec_row
        JOIN public."RegisteredOperationalPayment" op ON op."spotExecutionId" = exec_row.id
        JOIN public."RegisteredFundAccount" account ON account.id = op."accountId"
        WHERE exec_row."paymentId" = payment.id
          AND exec_row."voidedAt" IS NULL
          AND op."actualPayerCompanyId" IS NULL
          AND account.kind = 'public_cash'
          AND account."companyEntityId" IS NULL
      )
    );
  IF NOT FOUND THEN
    RAISE EXCEPTION 'SPOT_REFUND_PUBLIC_CASH_FACT_SOURCE' USING ERRCODE = '23514';
  END IF;
  IF NOT coalesce(
    NEW."sourceVersion" = 1 AND NEW."entryKind" = 'original' AND NEW."adjustsFactId" IS NULL
    AND NEW."status" = 'confirmed' AND NEW."numericProtocolVersion" = 1
    AND NEW."factKind" = 'fund_movement' AND NEW."operatingLevel" = 'project'
    AND NEW."evidenceLevel" = 'A' AND NEW."currencyCode" = 'CNY' AND NEW."direction" = 'inflow'
    AND NEW."payeeSubjectKind" = 'public_cash' AND NEW."payeeSubjectId" = 'public_cash'
    AND NEW."amountCents" = source."amountCents"
    AND NEW."occurredAt" = source."receivedAt"
    AND NEW."confirmedAt" = source."createdAt"
    AND NEW."confirmedByUserId" = source."recordedByUserId"
    AND NEW."idempotencyKey" = 'spot_procurement_refund:' || source.id, false
  ) THEN
    RAISE EXCEPTION 'SPOT_REFUND_PUBLIC_CASH_FACT_SOURCE' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$spot_refund_cash$;

REVOKE ALL ON FUNCTION public.jg_validate_spot_refund_public_cash_fact_v1() FROM PUBLIC;
DROP TRIGGER IF EXISTS "OperatingFact_spot_refund_public_cash_source" ON public."OperatingFact";
CREATE TRIGGER "OperatingFact_spot_refund_public_cash_source"
  BEFORE INSERT ON public."OperatingFact" FOR EACH ROW
  WHEN (NEW."sourceType" = 'spot_procurement_refund')
  EXECUTE FUNCTION public.jg_validate_spot_refund_public_cash_fact_v1();

CREATE OR REPLACE FUNCTION public.jg_validate_spot_refund_public_cash_impact_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $spot_refund_cash$
DECLARE
  source record;
BEGIN
  IF TG_RELID <> 'public."OperatingImpactEntry"'::regclass OR TG_OP <> 'INSERT'
    OR current_setting('session_replication_role') <> 'origin' THEN
    RAISE EXCEPTION 'SPOT_REFUND_PUBLIC_CASH_IMPACT_TRIGGER_SCOPE' USING ERRCODE = '42501';
  END IF;
  IF NEW."sourceType" IS DISTINCT FROM 'spot_procurement_refund' THEN
    RAISE EXCEPTION 'SPOT_REFUND_PUBLIC_CASH_IMPACT_TRIGGER_SCOPE' USING ERRCODE = '42501';
  END IF;
  SELECT fact."amountCents"
  INTO source
  FROM public."OperatingFact" fact
  WHERE fact.id = NEW."factId" AND fact."projectId" = NEW."projectId"
    AND fact."sourceType" = NEW."sourceType" AND fact."sourceBusinessId" = NEW."sourceBusinessId"
    AND fact."payeeSubjectKind" = 'public_cash' AND fact."payeeSubjectId" = 'public_cash';
  IF NOT FOUND THEN
    IF NEW."subjectKind" = 'public_cash'
      OR NEW."impactKind" IN ('public_cash_funds_increase', 'public_cash_funds_decrease') THEN
      RAISE EXCEPTION 'SPOT_REFUND_PUBLIC_CASH_IMPACT_SOURCE' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NOT coalesce(
    NEW."numericProtocolVersion" = 1 AND NEW."amountCents" = source."amountCents"
    AND NEW.direction = 'increase'
    AND NEW."impactKind" = 'public_cash_funds_increase'
    AND NEW."subjectRole" = 'payee'
    AND NEW."subjectKind" = 'public_cash' AND NEW."subjectId" = 'public_cash'
    AND NEW."sourceImpactKey" = 'public_cash_funds_increase'
    AND NEW."idempotencyKey" = 'spot_procurement_refund:' || NEW."sourceBusinessId" || ':funds', false
  ) THEN
    RAISE EXCEPTION 'SPOT_REFUND_PUBLIC_CASH_IMPACT_SOURCE' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$spot_refund_cash$;

REVOKE ALL ON FUNCTION public.jg_validate_spot_refund_public_cash_impact_v1() FROM PUBLIC;
DROP TRIGGER IF EXISTS "OperatingImpactEntry_spot_refund_public_cash_source" ON public."OperatingImpactEntry";
CREATE TRIGGER "OperatingImpactEntry_spot_refund_public_cash_source"
  BEFORE INSERT ON public."OperatingImpactEntry" FOR EACH ROW
  WHEN (NEW."sourceType" = 'spot_procurement_refund')
  EXECUTE FUNCTION public.jg_validate_spot_refund_public_cash_impact_v1();

-- =============================================================================
-- 4. Temporary contract advance public_cash execution & refund source-truth triggers
-- =============================================================================
CREATE OR REPLACE FUNCTION public.jg_validate_temp_advance_public_cash_fact_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $temp_adv_cash$
DECLARE
  source record;
BEGIN
  IF TG_RELID <> 'public."OperatingFact"'::regclass OR TG_OP <> 'INSERT'
    OR current_setting('session_replication_role') <> 'origin' THEN
    RAISE EXCEPTION 'TEMP_ADVANCE_PUBLIC_CASH_FACT_TRIGGER_SCOPE' USING ERRCODE = '42501';
  END IF;
  IF NEW."sourceType" IS DISTINCT FROM 'temporary_contract_advance_event' THEN
    RAISE EXCEPTION 'TEMP_ADVANCE_PUBLIC_CASH_FACT_TRIGGER_SCOPE' USING ERRCODE = '42501';
  END IF;
  IF coalesce(NEW."debtorSubjectKind" = 'public_cash', false)
    OR coalesce(NEW."creditorSubjectKind" = 'public_cash', false)
    OR coalesce(NEW."approvedPayerSubjectKind" = 'public_cash', false)
    OR coalesce(NEW."costBearingCompanySubjectKind" = 'public_cash', false) THEN
    RAISE EXCEPTION 'TEMP_ADVANCE_PUBLIC_CASH_FACT_SOURCE' USING ERRCODE = '23514';
  END IF;
  IF NEW."actualPayerSubjectKind" = 'public_cash' AND NEW."payeeSubjectKind" = 'public_cash' THEN
    RAISE EXCEPTION 'TEMP_ADVANCE_PUBLIC_CASH_FACT_SOURCE' USING ERRCODE = '23514';
  END IF;
  IF NEW."actualPayerSubjectKind" = 'public_cash' THEN
    IF left(NEW."sourceBusinessId", 5) <> 'exec:' THEN
      RAISE EXCEPTION 'TEMP_ADVANCE_PUBLIC_CASH_FACT_SOURCE' USING ERRCODE = '23514';
    END IF;
    SELECT exec_row.id, exec_row."amountCents", exec_row."paidAt", exec_row."createdAt",
      exec_row."executedByUserId"
    INTO source
    FROM public."TemporaryContractAdvanceExecution" exec_row
    JOIN public."TemporaryContractAdvance" adv ON adv.id = exec_row."temporaryAdvanceId"
    JOIN public."RegisteredFundAccount" account ON account.id = exec_row."accountId"
    WHERE exec_row.id = substring(NEW."sourceBusinessId" FROM 6)
      AND adv."projectId" = NEW."projectId"
      AND account.kind = 'public_cash'
      AND account."companyEntityId" IS NULL;
    IF NOT FOUND OR NOT coalesce(
      NEW."sourceVersion" = 1 AND NEW."entryKind" = 'original' AND NEW."adjustsFactId" IS NULL
      AND NEW."status" = 'confirmed' AND NEW."numericProtocolVersion" = 1
      AND NEW."factKind" = 'downstream_payment' AND NEW."operatingLevel" = 'project'
      AND NEW."evidenceLevel" = 'A' AND NEW."currencyCode" = 'CNY' AND NEW."direction" = 'outflow'
      AND NEW."actualPayerSubjectKind" = 'public_cash' AND NEW."actualPayerSubjectId" = 'public_cash'
      AND NEW."amountCents" = source."amountCents"
      AND NEW."occurredAt" = source."paidAt"
      AND NEW."confirmedAt" = source."createdAt"
      AND NEW."confirmedByUserId" = source."executedByUserId", false
    ) THEN
      RAISE EXCEPTION 'TEMP_ADVANCE_PUBLIC_CASH_FACT_SOURCE' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."payeeSubjectKind" = 'public_cash' THEN
    IF left(NEW."sourceBusinessId", 7) <> 'refund:' THEN
      RAISE EXCEPTION 'TEMP_ADVANCE_PUBLIC_CASH_FACT_SOURCE' USING ERRCODE = '23514';
    END IF;
    SELECT refund.id, refund."amountCents", refund."receivedAt", refund."createdAt",
      refund."recordedByUserId"
    INTO source
    FROM public."TemporaryContractAdvanceRefund" refund
    JOIN public."TemporaryContractAdvance" adv ON adv.id = refund."temporaryAdvanceId"
    JOIN public."RegisteredFundAccount" account ON account.id = refund."accountId"
    WHERE refund.id = substring(NEW."sourceBusinessId" FROM 8)
      AND adv."projectId" = NEW."projectId"
      AND account.kind = 'public_cash'
      AND account."companyEntityId" IS NULL;
    IF NOT FOUND OR NOT coalesce(
      NEW."sourceVersion" = 1 AND NEW."entryKind" = 'original' AND NEW."adjustsFactId" IS NULL
      AND NEW."status" = 'confirmed' AND NEW."numericProtocolVersion" = 1
      AND NEW."factKind" = 'fund_movement' AND NEW."operatingLevel" = 'project'
      AND NEW."evidenceLevel" = 'A' AND NEW."currencyCode" = 'CNY' AND NEW."direction" = 'inflow'
      AND NEW."payeeSubjectKind" = 'public_cash' AND NEW."payeeSubjectId" = 'public_cash'
      AND NEW."amountCents" = source."amountCents"
      AND NEW."occurredAt" = source."receivedAt"
      AND NEW."confirmedAt" = source."createdAt"
      AND NEW."confirmedByUserId" = source."recordedByUserId", false
    ) THEN
      RAISE EXCEPTION 'TEMP_ADVANCE_PUBLIC_CASH_FACT_SOURCE' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  RETURN NEW;
END;
$temp_adv_cash$;

REVOKE ALL ON FUNCTION public.jg_validate_temp_advance_public_cash_fact_v1() FROM PUBLIC;
DROP TRIGGER IF EXISTS "OperatingFact_temp_advance_public_cash_source" ON public."OperatingFact";
CREATE TRIGGER "OperatingFact_temp_advance_public_cash_source"
  BEFORE INSERT ON public."OperatingFact" FOR EACH ROW
  WHEN (NEW."sourceType" = 'temporary_contract_advance_event')
  EXECUTE FUNCTION public.jg_validate_temp_advance_public_cash_fact_v1();

CREATE OR REPLACE FUNCTION public.jg_validate_temp_advance_public_cash_impact_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $temp_adv_cash$
DECLARE
  source record;
BEGIN
  IF TG_RELID <> 'public."OperatingImpactEntry"'::regclass OR TG_OP <> 'INSERT'
    OR current_setting('session_replication_role') <> 'origin' THEN
    RAISE EXCEPTION 'TEMP_ADVANCE_PUBLIC_CASH_IMPACT_TRIGGER_SCOPE' USING ERRCODE = '42501';
  END IF;
  IF NEW."sourceType" IS DISTINCT FROM 'temporary_contract_advance_event' THEN
    RAISE EXCEPTION 'TEMP_ADVANCE_PUBLIC_CASH_IMPACT_TRIGGER_SCOPE' USING ERRCODE = '42501';
  END IF;
  IF NEW."subjectKind" IS DISTINCT FROM 'public_cash'
    AND NEW."impactKind" NOT IN ('public_cash_funds_decrease', 'public_cash_funds_increase') THEN
    RETURN NEW;
  END IF;
  SELECT fact."amountCents",
    fact."actualPayerSubjectKind",
    fact."actualPayerSubjectId",
    fact."payeeSubjectKind",
    fact."payeeSubjectId"
  INTO source
  FROM public."OperatingFact" fact
  WHERE fact.id = NEW."factId" AND fact."projectId" = NEW."projectId"
    AND fact."sourceType" = NEW."sourceType" AND fact."sourceBusinessId" = NEW."sourceBusinessId";
  IF NOT FOUND THEN
    RAISE EXCEPTION 'TEMP_ADVANCE_PUBLIC_CASH_IMPACT_SOURCE' USING ERRCODE = '23514';
  END IF;
  IF source."actualPayerSubjectKind" = 'public_cash' AND source."actualPayerSubjectId" = 'public_cash' THEN
    IF NOT coalesce(
      NEW."numericProtocolVersion" = 1 AND NEW."amountCents" = source."amountCents"
      AND NEW.direction = 'decrease'
      AND NEW."impactKind" = 'public_cash_funds_decrease'
      AND NEW."subjectRole" = 'actual_payer'
      AND NEW."subjectKind" = 'public_cash' AND NEW."subjectId" = 'public_cash'
      AND NEW."sourceImpactKey" = 'funds'
      AND NEW."idempotencyKey" = 'temporary_contract_advance_event:' || NEW."sourceBusinessId" || ':funds', false
    ) THEN
      RAISE EXCEPTION 'TEMP_ADVANCE_PUBLIC_CASH_IMPACT_SOURCE' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF source."payeeSubjectKind" = 'public_cash' AND source."payeeSubjectId" = 'public_cash' THEN
    IF NOT coalesce(
      NEW."numericProtocolVersion" = 1 AND NEW."amountCents" = source."amountCents"
      AND NEW.direction = 'increase'
      AND NEW."impactKind" = 'public_cash_funds_increase'
      AND NEW."subjectRole" = 'payee'
      AND NEW."subjectKind" = 'public_cash' AND NEW."subjectId" = 'public_cash'
      AND NEW."sourceImpactKey" = 'funds'
      AND NEW."idempotencyKey" = 'temporary_contract_advance_event:' || NEW."sourceBusinessId" || ':funds', false
    ) THEN
      RAISE EXCEPTION 'TEMP_ADVANCE_PUBLIC_CASH_IMPACT_SOURCE' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'TEMP_ADVANCE_PUBLIC_CASH_IMPACT_SOURCE' USING ERRCODE = '23514';
END;
$temp_adv_cash$;

REVOKE ALL ON FUNCTION public.jg_validate_temp_advance_public_cash_impact_v1() FROM PUBLIC;
DROP TRIGGER IF EXISTS "OperatingImpactEntry_temp_advance_public_cash_source" ON public."OperatingImpactEntry";
CREATE TRIGGER "OperatingImpactEntry_temp_advance_public_cash_source"
  BEFORE INSERT ON public."OperatingImpactEntry" FOR EACH ROW
  WHEN (NEW."sourceType" = 'temporary_contract_advance_event')
  EXECUTE FUNCTION public.jg_validate_temp_advance_public_cash_impact_v1();

-- =============================================================================
-- 5. Patch OperatingFact / OperatingImpactEntry validators, Task16 adapters & CHECKs
-- =============================================================================
DO $audit_2d_ledger_guards$
DECLARE
  owner_oid oid := current_user::regrole::oid;
  registered_fact oid := to_regprocedure('public.jg_registered_payment_fact_guard()');
  registered_impact oid := to_regprocedure('public.jg_registered_payment_cash_impact_guard()');
  prepared boolean := registered_fact IS NOT NULL AND registered_impact IS NOT NULL;
  current_body text;
  definition text;
  next_body text;
  target record;
  constraint_expression text;
  constraint_valid boolean;

  -- (a) Unassigned-company expense_claim_approval corrections (:void_remaining:<n> & :correction:*)
  old_unassigned_corr CONSTANT text := $old_uc$      AND NOT coalesce(
        NEW."sourceType" = 'expense_claim_approval'
        AND NEW."entryKind" = 'correction'
        AND NEW."adjustsFactId" IS NOT NULL
        AND NEW."historicalTakeoverBatchId" IS NULL
        AND NEW."numericProtocolVersion" = 1
        AND NEW."status" = 'confirmed'
        AND NEW."operatingLevel" = 'project'
        AND NEW."evidenceLevel" = 'A'
        AND NEW."direction" = 'inflow'
        AND NEW."sourceVersion" >= 2
        AND NEW."idempotencyKey" = ('expense_claim_approval:' || NEW."sourceBusinessId")
        AND NEW."sourceSnapshot"->>'formalStatus' = 'confirmed'
        AND EXISTS (
          SELECT 1
          FROM public."OperatingFact" original
          JOIN public."ExpenseClaim" expense
            ON expense."id" = original."sourceBusinessId"
          WHERE original."id" = NEW."adjustsFactId"
            AND original."projectId" = NEW."projectId"
            AND original."sourceType" = 'expense_claim_approval'
            AND original."entryKind" = 'original'
            AND original."factKind" = 'expense'
            AND original."status" = 'confirmed'
            AND original."costBearingCompanySubjectKind" IS NULL
            AND original."costBearingCompanySubjectId" IS NULL
            AND NEW."sourceBusinessId" = (original."sourceBusinessId" || ':void_remaining')
            AND expense."projectId" = NEW."projectId"
            AND expense."claimType" IN ('reimbursement', 'incidental_expense')
            AND expense."costBearingCompanyEntityId" IS NULL
            AND expense."voidedRemainingAmountCents" > 0
            AND expense."voidedRemainingAmountCents" = NEW."amountCents"
            AND expense."closedShortAt" IS NOT NULL
            AND expense."closedShortByUserId" IS NOT NULL
            AND nullif(btrim(expense."closedShortReason"), '') IS NOT NULL
        ), false)$old_uc$;
  new_unassigned_corr CONSTANT text := $new_uc$      AND NOT coalesce(
        NEW."sourceType" = 'expense_claim_approval'
        AND NEW."entryKind" = 'correction'
        AND NEW."adjustsFactId" IS NOT NULL
        AND NEW."historicalTakeoverBatchId" IS NULL
        AND NEW."numericProtocolVersion" = 1
        AND NEW."status" = 'confirmed'
        AND NEW."operatingLevel" = 'project'
        AND NEW."evidenceLevel" = 'A'
        AND NEW."direction" IN ('inflow', 'outflow')
        AND NEW."sourceVersion" >= 2
        AND NEW."idempotencyKey" = ('expense_claim_approval:' || NEW."sourceBusinessId")
        AND NEW."sourceSnapshot"->>'formalStatus' = 'confirmed'
        AND EXISTS (
          SELECT 1
          FROM public."OperatingFact" original
          JOIN public."ExpenseClaim" expense
            ON expense."id" = original."sourceBusinessId"
          WHERE original."id" = NEW."adjustsFactId"
            AND original."projectId" = NEW."projectId"
            AND original."sourceType" = 'expense_claim_approval'
            AND original."entryKind" = 'original'
            AND original."factKind" = 'expense'
            AND original."status" = 'confirmed'
            AND original."costBearingCompanySubjectKind" IS NULL
            AND original."costBearingCompanySubjectId" IS NULL
            AND expense."projectId" = NEW."projectId"
            AND expense."claimType" IN ('reimbursement', 'incidental_expense')
            AND expense."costBearingCompanyEntityId" IS NULL
            AND (
              (
                NEW."direction" = 'inflow'
                AND (
                  NEW."sourceBusinessId" = (original."sourceBusinessId" || ':void_remaining')
                  OR NEW."sourceBusinessId" ~ ('^' || original."sourceBusinessId" || ':void_remaining:[2-9][0-9]*$')
                )
                AND expense."voidedRemainingAmountCents" > 0
                AND expense."voidedRemainingAmountCents" >= NEW."amountCents"
                AND (
                  (
                    expense."closedShortAt" IS NULL
                    AND expense."closedShortByUserId" IS NULL
                    AND expense."closedShortReason" IS NULL
                  )
                  OR (
                    expense."closedShortAt" IS NOT NULL
                    AND expense."closedShortByUserId" IS NOT NULL
                    AND nullif(btrim(expense."closedShortReason"), '') IS NOT NULL
                  )
                )
              )
              OR (
                NEW."sourceBusinessId" LIKE (original."sourceBusinessId" || ':correction:%')
                AND NEW."sourceSnapshot"->>'correctionKind' = 'amount_correction'
                AND NEW."amountCents" > 0
              )
            )
        ), false)$new_uc$;

  -- (b) Non-prepared validateOperatingFactReferences() public_cash subject clause
  old_fact_cash CONSTANT text := $old_fc$AND NOT (NEW."sourceType" IN ('expense_claim_payment_execution', 'spot_procurement_payment_execution') AND candidate_subject->>'role' = 'actualPayer'
        AND candidate_subject->>'kind' = 'public_cash' AND candidate_subject->>'id' = 'public_cash')$old_fc$;
  new_fact_cash CONSTANT text := $new_fc$AND NOT (
        candidate_subject->>'kind' = 'public_cash' AND candidate_subject->>'id' = 'public_cash' AND (
          (NEW."sourceType" IN ('expense_claim_payment_execution', 'spot_procurement_payment_execution', 'temporary_contract_advance_event')
            AND candidate_subject->>'role' = 'actualPayer')
          OR (NEW."sourceType" IN ('spot_procurement_refund', 'temporary_contract_advance_event')
            AND candidate_subject->>'role' = 'payee')
        )
      )$new_fc$;

  -- (c) Non-prepared validateOperatingImpactEntryReferences() public_cash subject clause
  old_impact_cash CONSTANT text := $old_ic$AND NOT (NEW."sourceType" IN ('expense_claim_payment_execution', 'spot_procurement_payment_execution') AND NEW."subjectKind" = 'public_cash'
       AND NEW."subjectId" = 'public_cash' AND NEW."subjectRole" = 'actual_payer'
       AND NEW."impactKind" = 'public_cash_funds_decrease')$old_ic$;
  new_impact_cash CONSTANT text := $new_ic$AND NOT (
       NEW."subjectKind" = 'public_cash' AND NEW."subjectId" = 'public_cash' AND (
         (NEW."sourceType" IN ('expense_claim_payment_execution', 'spot_procurement_payment_execution', 'temporary_contract_advance_event')
           AND NEW."subjectRole" = 'actual_payer' AND NEW."impactKind" = 'public_cash_funds_decrease')
         OR (NEW."sourceType" IN ('spot_procurement_refund', 'temporary_contract_advance_event')
           AND NEW."subjectRole" = 'payee' AND NEW."impactKind" = 'public_cash_funds_increase')
       )
     )$new_ic$;

  -- (d) Task16 prepared adapter clauses
  old_adapter_clause CONSTANT text := $old_ad$AND NEW."sourceType" NOT IN ('expense_claim_payment_execution', 'spot_procurement_payment_execution')$old_ad$;
  new_adapter_clause CONSTANT text := $new_ad$AND NEW."sourceType" NOT IN ('expense_claim_payment_execution', 'spot_procurement_payment_execution', 'spot_procurement_refund', 'temporary_contract_advance_event')$new_ad$;
  old_adapter_payee_block CONSTANT text := $old_apb$OR coalesce(NEW."approvedPayerSubjectKind" = 'public_cash',FALSE) OR coalesce(NEW."payeeSubjectKind" = 'public_cash',FALSE)$old_apb$;
  new_adapter_payee_block CONSTANT text := $new_apb$OR coalesce(NEW."approvedPayerSubjectKind" = 'public_cash',FALSE) OR (coalesce(NEW."payeeSubjectKind" = 'public_cash',FALSE) AND NEW."sourceType" NOT IN ('spot_procurement_refund', 'temporary_contract_advance_event'))$new_apb$;

  -- (e) OperatingImpactEntry CHECK branch for public_cash_funds_increase & temporary_contract_advance_event
  public_cash_refund_impact_branch CONSTANT text := '("sourceType" = ''spot_procurement_refund''
    AND "numericProtocolVersion" = 1 AND "subjectKind" = ''public_cash''
    AND "subjectId" = ''public_cash'' AND "subjectRole" = ''payee''
    AND "impactKind" = ''public_cash_funds_increase'' AND direction = ''increase'')
    OR ("sourceType" = ''temporary_contract_advance_event''
    AND "numericProtocolVersion" = 1 AND "subjectKind" = ''public_cash''
    AND "subjectId" = ''public_cash'' AND (
      ("subjectRole" = ''actual_payer'' AND "impactKind" = ''public_cash_funds_decrease'' AND direction = ''decrease'')
      OR ("subjectRole" = ''payee'' AND "impactKind" = ''public_cash_funds_increase'' AND direction = ''increase'')
    ))';
BEGIN
  -- 5.1 Update validateOperatingFactReferences() (fail-closed if neither preimage nor postimage found)
  SELECT p.prosrc, pg_get_functiondef(p.oid) INTO STRICT current_body, definition
  FROM pg_proc p
  WHERE p.oid = 'public."validateOperatingFactReferences"()'::regprocedure
    AND p.proowner = owner_oid;
  next_body := current_body;
  IF strpos(next_body, old_unassigned_corr) > 0 THEN
    next_body := replace(next_body, old_unassigned_corr, new_unassigned_corr);
  ELSIF strpos(next_body, new_unassigned_corr) = 0 THEN
    RAISE EXCEPTION 'AUDIT_2D_UNASSIGNED_CORR_PREIMAGE' USING ERRCODE = '55000';
  END IF;
  IF NOT prepared THEN
    IF strpos(next_body, old_fact_cash) > 0 THEN
      next_body := replace(next_body, old_fact_cash, new_fact_cash);
    ELSIF strpos(next_body, new_fact_cash) = 0 THEN
      RAISE EXCEPTION 'AUDIT_2D_FACT_CASH_PREIMAGE' USING ERRCODE = '55000';
    END IF;
  END IF;
  IF next_body IS DISTINCT FROM current_body THEN
    EXECUTE replace(definition, current_body, next_body);
  END IF;

  -- 5.2 Update validateOperatingImpactEntryReferences() or Task16 prepared guards (fail-closed)
  IF prepared THEN
    FOR target IN
      SELECT oid FROM pg_proc WHERE oid IN (registered_fact, registered_impact) AND proowner = owner_oid
    LOOP
      SELECT p.prosrc, pg_get_functiondef(p.oid) INTO STRICT current_body, definition
      FROM pg_proc p WHERE p.oid = target.oid;
      next_body := current_body;
      IF strpos(next_body, old_adapter_clause) > 0 THEN
        next_body := replace(next_body, old_adapter_clause, new_adapter_clause);
      ELSIF strpos(next_body, new_adapter_clause) = 0 THEN
        RAISE EXCEPTION 'AUDIT_2D_PREPARED_ADAPTER_PREIMAGE' USING ERRCODE = '55000';
      END IF;
      IF target.oid = registered_fact THEN
        IF strpos(next_body, old_adapter_payee_block) > 0 THEN
          next_body := replace(next_body, old_adapter_payee_block, new_adapter_payee_block);
        ELSIF strpos(next_body, new_adapter_payee_block) = 0 THEN
          RAISE EXCEPTION 'AUDIT_2D_PREPARED_PAYEE_PREIMAGE' USING ERRCODE = '55000';
        END IF;
      END IF;
      IF next_body IS DISTINCT FROM current_body THEN
        EXECUTE replace(definition, current_body, next_body);
      END IF;
    END LOOP;
  ELSE
    SELECT p.prosrc, pg_get_functiondef(p.oid) INTO STRICT current_body, definition
    FROM pg_proc p
    WHERE p.oid = 'public."validateOperatingImpactEntryReferences"()'::regprocedure
      AND p.proowner = owner_oid;
    IF strpos(current_body, old_impact_cash) > 0 THEN
      next_body := replace(current_body, old_impact_cash, new_impact_cash);
      EXECUTE replace(definition, current_body, next_body);
    ELSIF strpos(current_body, new_impact_cash) = 0 THEN
      RAISE EXCEPTION 'AUDIT_2D_IMPACT_CASH_PREIMAGE' USING ERRCODE = '55000';
    END IF;
  END IF;

  -- 5.3 Update OperatingFact CHECK constraints for payee=public_cash (and non-prepared actualPayer=temporary_contract_advance_event)
  FOR target IN SELECT * FROM (VALUES
    ('OperatingFact', 'OperatingFact_subject_kind_check'),
    ('OperatingFact', 'OperatingFact_supported_subject_check')
  ) recipe(relation, constraint_name)
  LOOP
    SELECT pg_get_expr(k.conbin, k.conrelid), k.convalidated
      INTO STRICT constraint_expression, constraint_valid
    FROM pg_constraint k
    JOIN pg_class c ON c.oid = k.conrelid
    WHERE c.relnamespace = 'public'::regnamespace
      AND c.relname = target.relation
      AND c.relowner = owner_oid
      AND k.conname = target.constraint_name
      AND k.contype = 'c';

    next_body := constraint_expression;
    IF NOT prepared AND strpos(next_body, '''temporary_contract_advance_event''') = 0 THEN
      IF strpos(next_body, 'ARRAY[''expense_claim_payment_execution''::text, ''spot_procurement_payment_execution''::text]') > 0 THEN
        next_body := replace(
          next_body,
          'ARRAY[''expense_claim_payment_execution''::text, ''spot_procurement_payment_execution''::text]',
          'ARRAY[''expense_claim_payment_execution''::text, ''spot_procurement_payment_execution''::text, ''temporary_contract_advance_event''::text]'
        );
      END IF;
    END IF;
    IF target.constraint_name = 'OperatingFact_supported_subject_check'
      AND strpos(next_body, '"actualPayerSubjectKind" = ''downstream_counterparty''::text') = 0 THEN
      IF strpos(next_body, 'NULLIF("actualPayerSubjectKind", ''public_cash''::text) = ANY') > 0 THEN
        next_body := replace(
          next_body,
          'NULLIF("actualPayerSubjectKind", ''public_cash''::text) = ANY',
          '(CASE WHEN "sourceType" = ''spot_procurement_refund''::text AND "actualPayerSubjectKind" = ''downstream_counterparty''::text THEN NULL::text ELSE NULLIF("actualPayerSubjectKind", ''public_cash''::text) END) = ANY'
        );
      ELSIF strpos(next_body, 'ELSE "actualPayerSubjectKind"') > 0 THEN
        next_body := replace(
          next_body,
          'ELSE "actualPayerSubjectKind"',
          'WHEN (("sourceType" = ''spot_procurement_refund''::text) AND ("actualPayerSubjectKind" = ''downstream_counterparty''::text)) THEN NULL::text ELSE "actualPayerSubjectKind"'
        );
      ELSIF strpos(next_body, '"actualPayerSubjectKind" = ANY') > 0 THEN
        next_body := replace(
          next_body,
          '"actualPayerSubjectKind" = ANY',
          '(CASE WHEN "sourceType" = ''spot_procurement_refund''::text AND "actualPayerSubjectKind" = ''downstream_counterparty''::text THEN NULL::text ELSE "actualPayerSubjectKind" END) = ANY'
        );
      ELSE
        RAISE EXCEPTION 'AUDIT_2D_FACT_ACTUAL_PAYER_CONSTRAINT_PREIMAGE' USING ERRCODE = '55000';
      END IF;
    END IF;
    IF strpos(next_body, '"payeeSubjectKind" = ''public_cash''::text') = 0 THEN
      IF strpos(next_body, '"payeeSubjectKind" = ANY') > 0 THEN
        next_body := replace(
          next_body,
          '"payeeSubjectKind" = ANY',
          '(CASE WHEN "sourceType" = ANY (ARRAY[''spot_procurement_refund''::text, ''temporary_contract_advance_event''::text]) AND "payeeSubjectKind" = ''public_cash''::text AND "payeeSubjectId" = ''public_cash''::text THEN NULL::text ELSE "payeeSubjectKind" END) = ANY'
        );
      ELSE
        RAISE EXCEPTION 'AUDIT_2D_FACT_PAYEE_CONSTRAINT_PREIMAGE' USING ERRCODE = '55000';
      END IF;
    END IF;
    IF next_body IS DISTINCT FROM constraint_expression THEN
      EXECUTE format(
        'ALTER TABLE public.%I DROP CONSTRAINT %I, ADD CONSTRAINT %I CHECK (%s)%s',
        target.relation,
        target.constraint_name,
        target.constraint_name,
        next_body,
        CASE WHEN constraint_valid THEN '' ELSE ' NOT VALID' END
      );
    END IF;
  END LOOP;

  -- 5.4 Update OperatingImpactEntry CHECK constraints for public_cash_funds_increase & temporary_contract_advance_event
  FOR target IN SELECT * FROM (VALUES
    ('OperatingImpactEntry', 'OperatingImpactEntry_subject_check'),
    ('OperatingImpactEntry', 'OperatingImpactEntry_supported_subject_check'),
    ('OperatingImpactEntry', 'OperatingImpactEntry_impact_kind_check')
  ) recipe(relation, constraint_name)
  LOOP
    SELECT pg_get_expr(k.conbin, k.conrelid), k.convalidated
      INTO STRICT constraint_expression, constraint_valid
    FROM pg_constraint k
    JOIN pg_class c ON c.oid = k.conrelid
    WHERE c.relnamespace = 'public'::regnamespace
      AND c.relname = target.relation
      AND c.relowner = owner_oid
      AND k.conname = target.constraint_name
      AND k.contype = 'c';

    IF strpos(constraint_expression, '''public_cash_funds_increase''') = 0 THEN
      next_body := '(' || constraint_expression || ') OR (' || public_cash_refund_impact_branch || ')';
      EXECUTE format(
        'ALTER TABLE public.%I DROP CONSTRAINT %I, ADD CONSTRAINT %I CHECK (%s)%s',
        target.relation,
        target.constraint_name,
        target.constraint_name,
        next_body,
        CASE WHEN constraint_valid THEN '' ELSE ' NOT VALID' END
      );
    END IF;
  END LOOP;
END;
$audit_2d_ledger_guards$;

-- =============================================================================
-- 6. SpotProcurementAbnormalTermination: allow 'withdrawn' lifecycle transition
-- =============================================================================
ALTER TABLE public."SpotProcurementAbnormalTermination"
  DROP CONSTRAINT IF EXISTS "SpotProcurementAbnormalTermination_status_check",
  ADD CONSTRAINT "SpotProcurementAbnormalTermination_status_check"
    CHECK ("status" IN ('requested', 'confirmed', 'rejected', 'withdrawn')),
  DROP CONSTRAINT IF EXISTS "SpotProcurementAbnormalTermination_lifecycle_check",
  ADD CONSTRAINT "SpotProcurementAbnormalTermination_lifecycle_check"
    CHECK (
      (
        "status" = 'requested'
        AND "confirmedAt" IS NULL
        AND "confirmedByUserId" IS NULL
        AND "rejectedAt" IS NULL
        AND "rejectedByUserId" IS NULL
        AND "rejectionReason" IS NULL
      )
      OR (
        "status" = 'confirmed'
        AND "confirmedAt" IS NOT NULL
        AND "confirmedByUserId" IS NOT NULL
        AND "rejectedAt" IS NULL
        AND "rejectedByUserId" IS NULL
        AND "rejectionReason" IS NULL
      )
      OR (
        "status" IN ('rejected', 'withdrawn')
        AND "confirmedAt" IS NULL
        AND "confirmedByUserId" IS NULL
        AND "rejectedAt" IS NOT NULL
        AND "rejectedByUserId" IS NOT NULL
        AND "rejectionReason" IS NOT NULL
      )
    );

-- =============================================================================
-- 7. ExpenseClaim_voided_remaining_check: allow reopened short-close state
--    (voidedRemainingAmountCents > 0 with closedShort* all NULL after refund /
--     upward correction, while keeping closedShort* tuple all-null or all-set
--     and forbidding closedShort* when voidedRemainingAmountCents = 0)
-- =============================================================================
ALTER TABLE public."ExpenseClaim"
  DROP CONSTRAINT IF EXISTS "ExpenseClaim_voided_remaining_check",
  ADD CONSTRAINT "ExpenseClaim_voided_remaining_check" CHECK (
    "voidedRemainingAmountCents" >= 0
    AND (
      (
        "closedShortAt" IS NULL
        AND "closedShortByUserId" IS NULL
        AND "closedShortReason" IS NULL
      )
      OR (
        "voidedRemainingAmountCents" > 0
        AND "closedShortAt" IS NOT NULL
        AND "closedShortByUserId" IS NOT NULL
        AND nullif(btrim("closedShortReason"), '') IS NOT NULL
      )
    )
  );

-- =============================================================================
-- 8. GeneralProcurement archive guard: allow controlled reopen from closed on
--    full-void of linked reimbursement (only when no active claims/links remain)
-- =============================================================================
CREATE OR REPLACE FUNCTION public."guard_general_procurement_archive"()
RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."submissions" <> '[]'::jsonb OR OLD."status" IN ('archived', 'closed') THEN
      RAISE EXCEPTION 'submitted procurement history cannot be deleted' USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD."status" = 'closed' AND NEW IS DISTINCT FROM OLD THEN
    IF (
        (OLD."requestProtocolVersion" = 1 AND NEW."status" = 'archived')
        OR (OLD."requestProtocolVersion" = 2 AND NEW."status" = 'approved_pending_procurement')
      )
      AND NEW."closedAt" IS NULL
      AND NEW."closedByUserId" IS NULL
      AND NEW."closeNote" IS NULL
      AND NEW."revision" = OLD."revision" + 1
      AND (
        NEW."id", NEW."code", NEW."requestKey", NEW."creationFingerprint",
        NEW."requestProtocolVersion", NEW."scope", NEW."projectId",
        NEW."companyEntityId", NEW."companyNameSnapshot",
        NEW."applicantUserId", NEW."applicantNameSnapshot",
        NEW."category", NEW."reason", NEW."requestedAmountCents",
        NEW."estimatedAmount", NEW."lines", NEW."approvalInstanceId",
        NEW."submissions", NEW."archivedByUserId", NEW."archivedAt",
        NEW."archiveFileId", NEW."archiveNote", NEW."createdAt"
      ) IS NOT DISTINCT FROM (
        OLD."id", OLD."code", OLD."requestKey", OLD."creationFingerprint",
        OLD."requestProtocolVersion", OLD."scope", OLD."projectId",
        OLD."companyEntityId", OLD."companyNameSnapshot",
        OLD."applicantUserId", OLD."applicantNameSnapshot",
        OLD."category", OLD."reason", OLD."requestedAmountCents",
        OLD."estimatedAmount", OLD."lines", OLD."approvalInstanceId",
        OLD."submissions", OLD."archivedByUserId", OLD."archivedAt",
        OLD."archiveFileId", OLD."archiveNote", OLD."createdAt"
      )
      AND NOT EXISTS (
        SELECT 1
        FROM public."ExpenseClaim" ec
        WHERE ec."generalProcurementId" = OLD."id"
          AND ec."status" NOT IN ('draft', 'rejected', 'voided', 'withdrawn', 'abandoned')
      )
      AND NOT EXISTS (
        SELECT 1
        FROM public."ExpenseClaimProcurementLink" lnk
        WHERE lnk."generalProcurementId" = OLD."id"
          AND lnk."isActive" = true
      )
    THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'closed procurement cannot be changed' USING ERRCODE = '23514';
  END IF;

  IF OLD."status" = 'archived' AND NEW IS DISTINCT FROM OLD THEN
    IF OLD."requestProtocolVersion" = 1
      AND NEW."status" = 'closed'
      AND NEW."closedAt" IS NOT NULL
      AND NEW."closedByUserId" IS NOT NULL
      AND NEW."revision" = OLD."revision" + 1
      AND (
        NEW."id", NEW."code", NEW."requestKey", NEW."creationFingerprint",
        NEW."requestProtocolVersion", NEW."scope", NEW."projectId",
        NEW."companyEntityId", NEW."companyNameSnapshot",
        NEW."applicantUserId", NEW."applicantNameSnapshot",
        NEW."category", NEW."reason", NEW."requestedAmountCents",
        NEW."estimatedAmount", NEW."lines", NEW."approvalInstanceId",
        NEW."submissions", NEW."archivedByUserId", NEW."archivedAt",
        NEW."archiveFileId", NEW."archiveNote", NEW."createdAt"
      ) IS NOT DISTINCT FROM (
        OLD."id", OLD."code", OLD."requestKey", OLD."creationFingerprint",
        OLD."requestProtocolVersion", OLD."scope", OLD."projectId",
        OLD."companyEntityId", OLD."companyNameSnapshot",
        OLD."applicantUserId", OLD."applicantNameSnapshot",
        OLD."category", OLD."reason", OLD."requestedAmountCents",
        OLD."estimatedAmount", OLD."lines", OLD."approvalInstanceId",
        OLD."submissions", OLD."archivedByUserId", OLD."archivedAt",
        OLD."archiveFileId", OLD."archiveNote", OLD."createdAt"
      )
    THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'archived procurement cannot be changed' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public."guard_general_procurement_archive"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "GeneralProcurement_archive_guard" ON public."GeneralProcurement";
CREATE TRIGGER "GeneralProcurement_archive_guard"
  BEFORE UPDATE OR DELETE ON public."GeneralProcurement"
  FOR EACH ROW EXECUTE FUNCTION public."guard_general_procurement_archive"();

-- =============================================================================
-- 9. Strip any inherited non-owner ACLs from created / patched trigger functions
-- =============================================================================
DO $acl_cleanup$
DECLARE
  owner_oid oid := current_user::regrole::oid;
  target record;
  guarded_oids oid[] := array_remove(ARRAY[
    'public.jg_validate_spot_public_cash_fact_v1()'::regprocedure::oid,
    'public.jg_validate_spot_public_cash_impact_v1()'::regprocedure::oid,
    'public.jg_validate_spot_refund_public_cash_fact_v1()'::regprocedure::oid,
    'public.jg_validate_spot_refund_public_cash_impact_v1()'::regprocedure::oid,
    'public.jg_validate_temp_advance_public_cash_fact_v1()'::regprocedure::oid,
    'public.jg_validate_temp_advance_public_cash_impact_v1()'::regprocedure::oid,
    'public."validateOperatingFactReferences"()'::regprocedure::oid,
    'public."validateOperatingImpactEntryReferences"()'::regprocedure::oid,
    'public."guard_general_procurement_archive"()'::regprocedure::oid,
    to_regprocedure('public.jg_registered_payment_fact_guard()')::oid,
    to_regprocedure('public.jg_registered_payment_cash_impact_guard()')::oid
  ], NULL);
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

COMMIT;
