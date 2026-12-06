-- Controlled unsubmitted pristine-draft deletion for POL-11A (ClearingEvent),
-- POL-13D (FundExecutionCase), POL-279 (ProjectNecessaryExpenseReserveEntry),
-- and POL-280 (ProjectFundDisputeEntry).
--
-- Security invariants:
-- 1. Submitted, attested, confirmed, and returned rows remain 100% append-only & immutable.
-- 2. Direct DELETE outside the SECURITY DEFINER functions continues to raise the original trigger errors.
-- 3. Each SECURITY DEFINER function locks the row FOR UPDATE, verifies active creator ownership,
--    strictly proves the draft was never submitted / attested / confirmed / returned and has zero
--    downstream accounting or approval references, writes an immutable AuditLog entry, deletes only
--    the pristine draft rows, and resets the transaction-local guard flag immediately.

BEGIN;

-- 1. Update append-only trigger functions to permit ONLY controlled pristine-draft DELETE
--    when invoked inside the audited SECURITY DEFINER functions below.

CREATE OR REPLACE FUNCTION "prevent_clearing_immutable_row_change"()
RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE'
     AND current_setting('app.jg_pristine_draft_delete', true) = '1'
     AND TG_TABLE_NAME IN ('ClearingEventVersion', 'ClearingCommandReceipt') THEN
    IF TG_TABLE_NAME = 'ClearingEventVersion' AND OLD."workflowStatus" <> 'draft' THEN
      RAISE EXCEPTION 'clearing immutable rows cannot be updated or deleted';
    END IF;
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'clearing immutable rows cannot be updated or deleted';
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION reject_fund_execution_controlled_mutation()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'DELETE'
     AND current_setting('app.jg_pristine_draft_delete', true) = '1'
     AND TG_TABLE_NAME IN (
       'FundExecution',
       'BankTransactionClaim',
       'FundExecutionCase',
       'FundExecutionCaseAxisSelection',
       'FundExecutionCommandReceipt',
       'FundExecutionEntrySnapshot'
     ) THEN
    IF TG_TABLE_NAME = 'FundExecutionCase' AND OLD."status" <> 'draft' THEN
      RAISE EXCEPTION 'fund_execution_append_only';
    END IF;
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'fund_execution_append_only';
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION "pol279_command_receipt_immutable"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('app.jg_pristine_draft_delete', true) = '1' THEN
    RETURN OLD;
  END IF;
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'POL-279 command receipts are append-only' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION "pol279_entry_guard"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  target_entry public."ProjectNecessaryExpenseReserveEntry"%ROWTYPE;
  consumed BIGINT;
  entry_count INTEGER;
  establishment_confirmed BOOLEAN;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_setting('app.jg_pristine_draft_delete', true) = '1'
       AND OLD."status" = 'draft'
       AND OLD."submittedAt" IS NULL
       AND OLD."attestedAt" IS NULL
       AND OLD."confirmedAt" IS NULL
       AND OLD."returnedAt" IS NULL THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'POL-279 reserve entries are append-only' USING ERRCODE = '55000';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD."status" = 'confirmed' THEN
    RAISE EXCEPTION 'POL-279 confirmed reserve entries are immutable' USING ERRCODE = '55000';
  END IF;
  IF TG_OP = 'INSERT' AND NEW."status" <> 'draft' THEN
    RAISE EXCEPTION 'POL-279 reserve entries must start as draft' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'INSERT' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('pol279:reserve:' || NEW."reserveId", 0));
    SELECT COUNT(*) INTO entry_count
      FROM public."ProjectNecessaryExpenseReserveEntry"
     WHERE "reserveId" = NEW."reserveId";
    IF entry_count = 0 AND NEW."entryKind" <> 'establish' THEN
      RAISE EXCEPTION 'POL-279 first reserve entry must establish the reserve' USING ERRCODE = '23514';
    END IF;
    IF entry_count > 0 AND NEW."entryKind" = 'establish' THEN
      RAISE EXCEPTION 'POL-279 reserve has already been established' USING ERRCODE = '23514';
    END IF;
    IF NEW."entryKind" = 'increase' THEN
      SELECT EXISTS (
        SELECT 1
          FROM public."ProjectNecessaryExpenseReserveEntry"
         WHERE "reserveId" = NEW."reserveId"
           AND "entryKind" = 'establish'
           AND "status" = 'confirmed'
      ) INTO establishment_confirmed;
      IF NOT establishment_confirmed THEN
        RAISE EXCEPTION 'POL-279 reserve establishment must be confirmed before an increase' USING ERRCODE = '23514';
      END IF;
    END IF;
  END IF;
  IF TG_OP = 'UPDATE' AND NOT (
    (OLD."status" = 'draft' AND NEW."status" IN ('draft', 'submitted'))
    OR (OLD."status" = 'submitted' AND NEW."status" IN ('attested', 'returned'))
    OR (OLD."status" = 'attested' AND NEW."status" IN ('confirmed', 'returned'))
    OR (OLD."status" = 'returned' AND NEW."status" IN ('draft', 'submitted'))
  ) THEN
    RAISE EXCEPTION 'POL-279 reserve entry status transition is invalid' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'UPDATE' AND (
    NEW."id" <> OLD."id" OR NEW."reserveId" <> OLD."reserveId"
    OR NEW."sequenceNo" <> OLD."sequenceNo" OR NEW."entryKind" <> OLD."entryKind"
    OR NEW."adjustsEntryId" IS DISTINCT FROM OLD."adjustsEntryId"
    OR NEW."preparedByUserId" <> OLD."preparedByUserId"
    OR NEW."idempotencyKey" <> OLD."idempotencyKey"
  ) THEN
    RAISE EXCEPTION 'POL-279 reserve entry identity is immutable' USING ERRCODE = '55000';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD."status" IN ('submitted', 'attested') AND ROW(
    NEW."draftRevision", NEW."amountCents", NEW."currencyCode", NEW."occurredAt",
    NEW."reason", NEW."evidenceLevel", NEW."evidenceFileId", NEW."evidenceSha256",
    NEW."payloadSnapshot", NEW."fingerprint"
  ) IS DISTINCT FROM ROW(
    OLD."draftRevision", OLD."amountCents", OLD."currencyCode", OLD."occurredAt",
    OLD."reason", OLD."evidenceLevel", OLD."evidenceFileId", OLD."evidenceSha256",
    OLD."payloadSnapshot", OLD."fingerprint"
  ) THEN
    RAISE EXCEPTION 'POL-279 submitted reserve payload is frozen' USING ERRCODE = '55000';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW."entryKind" = 'increase' AND NEW."status" = 'confirmed' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('pol279:reserve:' || NEW."reserveId", 0));
    SELECT EXISTS (
      SELECT 1
        FROM public."ProjectNecessaryExpenseReserveEntry"
       WHERE "reserveId" = NEW."reserveId"
         AND "entryKind" = 'establish'
         AND "status" = 'confirmed'
    ) INTO establishment_confirmed;
    IF NOT establishment_confirmed THEN
      RAISE EXCEPTION 'POL-279 reserve establishment must be confirmed before an increase' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW."status" = 'confirmed' AND NEW."adjustsEntryId" IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('pol279:entry:' || NEW."adjustsEntryId", 0));
    SELECT * INTO target_entry
      FROM public."ProjectNecessaryExpenseReserveEntry"
     WHERE "id" = NEW."adjustsEntryId"
     FOR UPDATE;
    IF NOT FOUND OR target_entry."status" <> 'confirmed'
       OR target_entry."reserveId" <> NEW."reserveId"
       OR target_entry."entryKind" NOT IN ('establish', 'increase') THEN
      RAISE EXCEPTION 'POL-279 adjustment target is not an exact confirmed reserve increase' USING ERRCODE = '23514';
    END IF;
    SELECT COALESCE(SUM("amountCents"), 0) INTO consumed
      FROM public."ProjectNecessaryExpenseReserveEntry"
     WHERE "adjustsEntryId" = NEW."adjustsEntryId"
       AND "status" = 'confirmed'
       AND "id" <> NEW."id";
    IF NEW."entryKind" = 'technical_reversal' AND NEW."amountCents" <> target_entry."amountCents" THEN
      RAISE EXCEPTION 'POL-279 technical reversal must exactly reverse the prior entry' USING ERRCODE = '23514';
    END IF;
    IF consumed + NEW."amountCents" > target_entry."amountCents" THEN
      RAISE EXCEPTION 'POL-279 release or reversal exceeds remaining reserve capacity' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION "pol279_reserve_identity_guard"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_setting('app.jg_pristine_draft_delete', true) = '1'
       AND NOT EXISTS (
         SELECT 1 FROM public."ProjectNecessaryExpenseReserveEntry" WHERE "reserveId" = OLD."id"
       ) THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'POL-279 reserve roots cannot be deleted' USING ERRCODE = '55000';
  END IF;
  IF ROW(
    NEW."projectId", NEW."affiliateAssignmentId", NEW."affiliateBusinessPartyVersionId",
    NEW."affiliateNameSnapshot", NEW."affiliateCreditCodeSnapshot",
    NEW."fundHolderKind", NEW."fundHolderId", NEW."businessCode", NEW."reasonKind",
    NEW."basisKind", NEW."basisBusinessIdOrEvidenceSha256",
    NEW."economicIdentityKey", NEW."sourceIdentityKey", NEW."createdByUserId", NEW."createdAt"
  ) IS DISTINCT FROM ROW(
    OLD."projectId", OLD."affiliateAssignmentId", OLD."affiliateBusinessPartyVersionId",
    OLD."affiliateNameSnapshot", OLD."affiliateCreditCodeSnapshot",
    OLD."fundHolderKind", OLD."fundHolderId", OLD."businessCode", OLD."reasonKind",
    OLD."basisKind", OLD."basisBusinessIdOrEvidenceSha256",
    OLD."economicIdentityKey", OLD."sourceIdentityKey", OLD."createdByUserId", OLD."createdAt"
  ) THEN
    RAISE EXCEPTION 'POL-279 reserve root identity is immutable' USING ERRCODE = '55000';
  END IF;
  IF ROW(NEW."title", NEW."basisSummary") IS DISTINCT FROM ROW(OLD."title", OLD."basisSummary")
     AND (
       (SELECT COUNT(*) FROM public."ProjectNecessaryExpenseReserveEntry" WHERE "reserveId" = OLD."id") <> 1
       OR EXISTS (
         SELECT 1 FROM public."ProjectNecessaryExpenseReserveEntry"
          WHERE "reserveId" = OLD."id" AND "status" NOT IN ('draft', 'returned')
       )
     ) THEN
    RAISE EXCEPTION 'POL-279 reserve description is frozen outside its sole editable draft'
      USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION "pol280_command_receipt_immutable"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('app.jg_pristine_draft_delete', true) = '1' THEN
    RETURN OLD;
  END IF;
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'POL-280 command receipts are append-only' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION "pol280_entry_guard"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  target_entry public."ProjectFundDisputeEntry"%ROWTYPE;
  consumed BIGINT;
  entry_count INTEGER;
  establishment_confirmed BOOLEAN;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_setting('app.jg_pristine_draft_delete', true) = '1'
       AND OLD."status" = 'draft'
       AND OLD."submittedAt" IS NULL
       AND OLD."attestedAt" IS NULL
       AND OLD."confirmedAt" IS NULL
       AND OLD."returnedAt" IS NULL THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'POL-280 dispute entries are append-only' USING ERRCODE = '55000';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD."status" = 'confirmed' THEN
    RAISE EXCEPTION 'POL-280 confirmed dispute entries are immutable' USING ERRCODE = '55000';
  END IF;
  IF TG_OP = 'INSERT' AND NEW."status" <> 'draft' THEN
    RAISE EXCEPTION 'POL-280 dispute entries must start as draft' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'INSERT' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('pol280:dispute:' || NEW."disputeId", 0));
    SELECT COUNT(*) INTO entry_count FROM public."ProjectFundDisputeEntry"
     WHERE "disputeId" = NEW."disputeId";
    IF entry_count = 0 AND NEW."entryKind" <> 'establish' THEN
      RAISE EXCEPTION 'POL-280 first dispute entry must establish the dispute' USING ERRCODE = '23514';
    END IF;
    IF entry_count > 0 AND NEW."entryKind" = 'establish' THEN
      RAISE EXCEPTION 'POL-280 dispute has already been established' USING ERRCODE = '23514';
    END IF;
    IF NEW."entryKind" = 'increase' THEN
      SELECT EXISTS (
        SELECT 1 FROM public."ProjectFundDisputeEntry"
         WHERE "disputeId" = NEW."disputeId"
           AND "entryKind" = 'establish' AND "status" = 'confirmed'
      ) INTO establishment_confirmed;
      IF NOT establishment_confirmed THEN
        RAISE EXCEPTION 'POL-280 dispute establishment must be confirmed before an increase' USING ERRCODE = '23514';
      END IF;
    END IF;
  END IF;
  IF TG_OP = 'UPDATE' AND NOT (
    (OLD."status" = 'draft' AND NEW."status" IN ('draft', 'submitted'))
    OR (OLD."status" = 'submitted' AND NEW."status" IN ('attested', 'returned'))
    OR (OLD."status" = 'attested' AND NEW."status" IN ('confirmed', 'returned'))
    OR (OLD."status" = 'returned' AND NEW."status" IN ('draft', 'submitted'))
  ) THEN
    RAISE EXCEPTION 'POL-280 dispute entry status transition is invalid' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'UPDATE' AND (
    NEW."id" <> OLD."id" OR NEW."disputeId" <> OLD."disputeId"
    OR NEW."sequenceNo" <> OLD."sequenceNo" OR NEW."entryKind" <> OLD."entryKind"
    OR NEW."adjustsEntryId" IS DISTINCT FROM OLD."adjustsEntryId"
    OR NEW."preparedByUserId" <> OLD."preparedByUserId"
    OR NEW."idempotencyKey" <> OLD."idempotencyKey"
  ) THEN
    RAISE EXCEPTION 'POL-280 dispute entry identity is immutable' USING ERRCODE = '55000';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD."status" IN ('submitted', 'attested') AND ROW(
    NEW."draftRevision", NEW."amountCents", NEW."currencyCode", NEW."occurredAt",
    NEW."disputeSummary", NEW."resolutionBasisSummary", NEW."evidenceLevel",
    NEW."evidenceFileId", NEW."evidenceSha256", NEW."payloadSnapshot", NEW."fingerprint"
  ) IS DISTINCT FROM ROW(
    OLD."draftRevision", OLD."amountCents", OLD."currencyCode", OLD."occurredAt",
    OLD."disputeSummary", OLD."resolutionBasisSummary", OLD."evidenceLevel",
    OLD."evidenceFileId", OLD."evidenceSha256", OLD."payloadSnapshot", OLD."fingerprint"
  ) THEN
    RAISE EXCEPTION 'POL-280 submitted dispute payload is frozen' USING ERRCODE = '55000';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW."entryKind" = 'increase' AND NEW."status" = 'confirmed' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('pol280:dispute:' || NEW."disputeId", 0));
    SELECT EXISTS (
      SELECT 1 FROM public."ProjectFundDisputeEntry"
       WHERE "disputeId" = NEW."disputeId"
         AND "entryKind" = 'establish' AND "status" = 'confirmed'
    ) INTO establishment_confirmed;
    IF NOT establishment_confirmed THEN
      RAISE EXCEPTION 'POL-280 dispute establishment must be confirmed before an increase' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW."status" = 'confirmed' AND NEW."adjustsEntryId" IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('pol280:entry:' || NEW."adjustsEntryId", 0));
    SELECT * INTO target_entry FROM public."ProjectFundDisputeEntry"
     WHERE "id" = NEW."adjustsEntryId" FOR UPDATE;
    IF NOT FOUND OR target_entry."status" <> 'confirmed'
       OR target_entry."disputeId" <> NEW."disputeId"
       OR target_entry."entryKind" NOT IN ('establish', 'increase') THEN
      RAISE EXCEPTION 'POL-280 adjustment target is not an exact confirmed dispute increase' USING ERRCODE = '23514';
    END IF;
    SELECT COALESCE(SUM("amountCents"), 0) INTO consumed
      FROM public."ProjectFundDisputeEntry"
     WHERE "adjustsEntryId" = NEW."adjustsEntryId"
       AND "status" = 'confirmed' AND "id" <> NEW."id";
    IF NEW."entryKind" = 'technical_reversal' AND NEW."amountCents" <> target_entry."amountCents" THEN
      RAISE EXCEPTION 'POL-280 technical reversal must exactly reverse the prior entry' USING ERRCODE = '23514';
    END IF;
    IF consumed + NEW."amountCents" > target_entry."amountCents" THEN
      RAISE EXCEPTION 'POL-280 release or reversal exceeds remaining dispute capacity' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION "pol280_dispute_identity_guard"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_setting('app.jg_pristine_draft_delete', true) = '1'
       AND NOT EXISTS (
         SELECT 1 FROM public."ProjectFundDisputeEntry" WHERE "disputeId" = OLD."id"
       ) THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'POL-280 dispute roots cannot be deleted' USING ERRCODE = '55000';
  END IF;
  IF ROW(
    NEW."projectId", NEW."affiliateAssignmentId", NEW."affiliateBusinessPartyVersionId",
    NEW."affiliateNameSnapshot", NEW."affiliateCreditCodeSnapshot",
    NEW."fundHolderKind", NEW."fundHolderId", NEW."counterpartyKind", NEW."counterpartyId",
    NEW."businessCode", NEW."disputeKind", NEW."basisKind",
    NEW."basisBusinessIdOrEvidenceSha256", NEW."economicIdentityKey",
    NEW."sourceIdentityKey", NEW."createdByUserId", NEW."createdAt"
  ) IS DISTINCT FROM ROW(
    OLD."projectId", OLD."affiliateAssignmentId", OLD."affiliateBusinessPartyVersionId",
    OLD."affiliateNameSnapshot", OLD."affiliateCreditCodeSnapshot",
    OLD."fundHolderKind", OLD."fundHolderId", OLD."counterpartyKind", OLD."counterpartyId",
    OLD."businessCode", OLD."disputeKind", OLD."basisKind",
    OLD."basisBusinessIdOrEvidenceSha256", OLD."economicIdentityKey",
    OLD."sourceIdentityKey", OLD."createdByUserId", OLD."createdAt"
  ) THEN
    RAISE EXCEPTION 'POL-280 dispute root identity is immutable' USING ERRCODE = '55000';
  END IF;
  IF ROW(NEW."counterpartyNameSnapshot", NEW."referenceCode") IS DISTINCT FROM
     ROW(OLD."counterpartyNameSnapshot", OLD."referenceCode") AND (
       (SELECT COUNT(*) FROM public."ProjectFundDisputeEntry" WHERE "disputeId" = OLD."id") <> 1
       OR EXISTS (
         SELECT 1 FROM public."ProjectFundDisputeEntry"
          WHERE "disputeId" = OLD."id" AND "status" NOT IN ('draft', 'returned')
       )
     ) THEN
    RAISE EXCEPTION 'POL-280 dispute description is frozen outside its sole editable draft'
      USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;

-- 2. Audited SECURITY DEFINER pristine-draft deletion functions

CREATE FUNCTION public.jg_delete_unsubmitted_fund_execution_draft(
  p_case_id TEXT,
  p_actor TEXT,
  p_revision INTEGER
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  item public."FundExecutionCase"%ROWTYPE;
  has_other_cases BOOLEAN;
BEGIN
  SELECT * INTO item FROM public."FundExecutionCase" WHERE "id" = p_case_id FOR UPDATE;
  IF NOT FOUND THEN RETURN FALSE; END IF;
  IF item."createdByUserId" <> p_actor
     OR p_revision IS NULL OR item."revision" <> p_revision
     OR item."status" <> 'draft'
     OR item."revision" <> 1
     OR item."submittedAt" IS NOT NULL
     OR item."approvalInstanceId" IS NOT NULL
     OR item."predecessorCaseId" IS NOT NULL
     OR item."returnedFromCaseId" IS NOT NULL
     OR NOT EXISTS (SELECT 1 FROM public."User" WHERE "id" = p_actor AND "isActive")
     OR EXISTS (SELECT 1 FROM public."FundExecutionCase" WHERE "predecessorCaseId" = p_case_id OR "returnedFromCaseId" = p_case_id)
     OR EXISTS (SELECT 1 FROM public."ExecutionAllocationLine" WHERE "fundExecutionCaseId" = p_case_id)
     OR EXISTS (SELECT 1 FROM public."ExecutionAllocationAxisEffect" WHERE "fundExecutionCaseId" = p_case_id)
     OR EXISTS (SELECT 1 FROM public."ExecutionAllocationConsequence" WHERE "fundExecutionCaseId" = p_case_id)
  THEN
    RETURN FALSE;
  END IF;

  INSERT INTO public."AuditLog"("id", "actorUserId", "action", "businessType", "businessId", "metadata")
  VALUES (
    gen_random_uuid()::text,
    p_actor,
    'fund_execution.draft.delete',
    'fund_execution_case',
    p_case_id,
    jsonb_build_object(
      'caseKey', item."caseKey",
      'fundExecutionId', item."fundExecutionId",
      'revision', item."revision",
      'previousStatus', item."status"
    )
  );

  SELECT EXISTS (
    SELECT 1 FROM public."FundExecutionCase"
     WHERE "fundExecutionId" = item."fundExecutionId" AND "id" <> p_case_id
  ) INTO has_other_cases;

  PERFORM set_config('app.jg_pristine_draft_delete', '1', true);
  DELETE FROM public."FundExecutionEntrySnapshot" WHERE "fundExecutionCaseId" = p_case_id;
  DELETE FROM public."FundExecutionCaseAxisSelection" WHERE "fundExecutionCaseId" = p_case_id;
  DELETE FROM public."FundExecutionCommandReceipt" WHERE "fundExecutionCaseId" = p_case_id;
  DELETE FROM public."FundExecutionCase" WHERE "id" = p_case_id;
  IF NOT has_other_cases THEN
    DELETE FROM public."FundExecutionCommandReceipt" WHERE "fundExecutionId" = item."fundExecutionId";
    DELETE FROM public."BankTransactionClaim" WHERE "fundExecutionId" = item."fundExecutionId";
    DELETE FROM public."FundExecution" WHERE "id" = item."fundExecutionId";
  END IF;
  PERFORM set_config('app.jg_pristine_draft_delete', '0', true);
  RETURN TRUE;
EXCEPTION WHEN foreign_key_violation OR check_violation THEN
  PERFORM set_config('app.jg_pristine_draft_delete', '0', true);
  RETURN FALSE;
END;
$$;
REVOKE ALL ON FUNCTION public.jg_delete_unsubmitted_fund_execution_draft(TEXT, TEXT, INTEGER) FROM PUBLIC;

CREATE FUNCTION public.jg_delete_unsubmitted_clearing_event_draft(
  p_event_id TEXT,
  p_actor TEXT,
  p_revision INTEGER
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  item public."ClearingEvent"%ROWTYPE;
BEGIN
  SELECT * INTO item FROM public."ClearingEvent" WHERE "id" = p_event_id FOR UPDATE;
  IF NOT FOUND THEN RETURN FALSE; END IF;
  IF item."createdByUserId" <> p_actor
     OR p_revision IS NULL OR item."revision" <> p_revision
     OR item."workflowStatus" <> 'draft'
     OR item."currentVersionNo" <> 1
     OR NOT EXISTS (SELECT 1 FROM public."User" WHERE "id" = p_actor AND "isActive")
     OR EXISTS (SELECT 1 FROM public."ClearingEventVersion" WHERE "clearingEventId" = p_event_id AND "workflowStatus" <> 'draft')
     OR EXISTS (SELECT 1 FROM public."ClearingConfirmation" WHERE "eventVersionId" IN (SELECT "id" FROM public."ClearingEventVersion" WHERE "clearingEventId" = p_event_id))
     OR EXISTS (SELECT 1 FROM public."ClearingEvidenceAttestation" WHERE "eventVersionId" IN (SELECT "id" FROM public."ClearingEventVersion" WHERE "clearingEventId" = p_event_id))
     OR EXISTS (SELECT 1 FROM public."ClearingAllocation" WHERE "eventVersionId" IN (SELECT "id" FROM public."ClearingEventVersion" WHERE "clearingEventId" = p_event_id))
     OR EXISTS (SELECT 1 FROM public."ClearingImpactLink" WHERE "eventVersionId" IN (SELECT "id" FROM public."ClearingEventVersion" WHERE "clearingEventId" = p_event_id))
  THEN
    RETURN FALSE;
  END IF;

  INSERT INTO public."AuditLog"("id", "actorUserId", "action", "businessType", "businessId", "metadata")
  VALUES (
    gen_random_uuid()::text,
    p_actor,
    'clearing.draft.delete',
    'clearing_event',
    p_event_id,
    jsonb_build_object(
      'clearingCaseId', item."clearingCaseId",
      'kind', item."kind",
      'revision', item."revision",
      'previousStatus', item."workflowStatus"
    )
  );

  PERFORM set_config('app.jg_pristine_draft_delete', '1', true);
  DELETE FROM public."ClearingEventVersion" WHERE "clearingEventId" = p_event_id;
  DELETE FROM public."ClearingEvent" WHERE "id" = p_event_id;
  PERFORM set_config('app.jg_pristine_draft_delete', '0', true);
  RETURN TRUE;
EXCEPTION WHEN foreign_key_violation OR check_violation THEN
  PERFORM set_config('app.jg_pristine_draft_delete', '0', true);
  RETURN FALSE;
END;
$$;
REVOKE ALL ON FUNCTION public.jg_delete_unsubmitted_clearing_event_draft(TEXT, TEXT, INTEGER) FROM PUBLIC;

CREATE FUNCTION public.jg_delete_unsubmitted_reserve_entry_draft(
  p_entry_id TEXT,
  p_actor TEXT,
  p_revision INTEGER
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  item public."ProjectNecessaryExpenseReserveEntry"%ROWTYPE;
  has_other_entries BOOLEAN;
BEGIN
  SELECT * INTO item FROM public."ProjectNecessaryExpenseReserveEntry" WHERE "id" = p_entry_id FOR UPDATE;
  IF NOT FOUND THEN RETURN FALSE; END IF;
  IF item."preparedByUserId" <> p_actor
     OR p_revision IS NULL OR item."draftRevision" <> p_revision
     OR item."status" <> 'draft'
     OR item."submittedAt" IS NOT NULL
     OR item."attestedAt" IS NOT NULL
     OR item."confirmedAt" IS NOT NULL
     OR item."returnedAt" IS NOT NULL
     OR NOT EXISTS (SELECT 1 FROM public."User" WHERE "id" = p_actor AND "isActive")
     OR EXISTS (SELECT 1 FROM public."ProjectNecessaryExpenseReserveEntry" WHERE "adjustsEntryId" = p_entry_id)
     OR EXISTS (SELECT 1 FROM public."ProjectNecessaryExpenseReserveReplacement" WHERE "reserveEntryId" = p_entry_id)
     OR EXISTS (SELECT 1 FROM public."ProjectNecessaryExpenseReserveCommandReceipt" WHERE "entryId" = p_entry_id AND "action" IN ('submit', 'attest', 'confirm', 'return'))
  THEN
    RETURN FALSE;
  END IF;

  INSERT INTO public."AuditLog"("id", "actorUserId", "action", "businessType", "businessId", "metadata")
  VALUES (
    gen_random_uuid()::text,
    p_actor,
    'necessary_expense_reserve.draft.delete',
    'necessary_expense_reserve_entry',
    p_entry_id,
    jsonb_build_object(
      'reserveId', item."reserveId",
      'entryKind', item."entryKind",
      'draftRevision', item."draftRevision",
      'previousStatus', item."status"
    )
  );

  SELECT EXISTS (
    SELECT 1 FROM public."ProjectNecessaryExpenseReserveEntry"
     WHERE "reserveId" = item."reserveId" AND "id" <> p_entry_id
  ) INTO has_other_entries;

  PERFORM set_config('app.jg_pristine_draft_delete', '1', true);
  DELETE FROM public."ProjectNecessaryExpenseReserveCommandReceipt" WHERE "entryId" = p_entry_id;
  DELETE FROM public."ProjectNecessaryExpenseReserveEntry" WHERE "id" = p_entry_id;
  IF NOT has_other_entries THEN
    DELETE FROM public."ProjectNecessaryExpenseReserve" WHERE "id" = item."reserveId";
  END IF;
  PERFORM set_config('app.jg_pristine_draft_delete', '0', true);
  RETURN TRUE;
EXCEPTION WHEN foreign_key_violation OR check_violation THEN
  PERFORM set_config('app.jg_pristine_draft_delete', '0', true);
  RETURN FALSE;
END;
$$;
REVOKE ALL ON FUNCTION public.jg_delete_unsubmitted_reserve_entry_draft(TEXT, TEXT, INTEGER) FROM PUBLIC;

CREATE FUNCTION public.jg_delete_unsubmitted_dispute_entry_draft(
  p_entry_id TEXT,
  p_actor TEXT,
  p_revision INTEGER
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  item public."ProjectFundDisputeEntry"%ROWTYPE;
  has_other_entries BOOLEAN;
BEGIN
  SELECT * INTO item FROM public."ProjectFundDisputeEntry" WHERE "id" = p_entry_id FOR UPDATE;
  IF NOT FOUND THEN RETURN FALSE; END IF;
  IF item."preparedByUserId" <> p_actor
     OR p_revision IS NULL OR item."draftRevision" <> p_revision
     OR item."status" <> 'draft'
     OR item."submittedAt" IS NOT NULL
     OR item."attestedAt" IS NOT NULL
     OR item."confirmedAt" IS NOT NULL
     OR item."returnedAt" IS NOT NULL
     OR NOT EXISTS (SELECT 1 FROM public."User" WHERE "id" = p_actor AND "isActive")
     OR EXISTS (SELECT 1 FROM public."ProjectFundDisputeEntry" WHERE "adjustsEntryId" = p_entry_id)
     OR EXISTS (SELECT 1 FROM public."ProjectFundDisputeReplacement" WHERE "disputeEntryId" = p_entry_id)
     OR EXISTS (SELECT 1 FROM public."ProjectFundDisputeCommandReceipt" WHERE "entryId" = p_entry_id AND "action" IN ('submit', 'attest', 'confirm', 'return'))
  THEN
    RETURN FALSE;
  END IF;

  INSERT INTO public."AuditLog"("id", "actorUserId", "action", "businessType", "businessId", "metadata")
  VALUES (
    gen_random_uuid()::text,
    p_actor,
    'project_fund_dispute.draft.delete',
    'project_fund_dispute_entry',
    p_entry_id,
    jsonb_build_object(
      'disputeId', item."disputeId",
      'entryKind', item."entryKind",
      'draftRevision', item."draftRevision",
      'previousStatus', item."status"
    )
  );

  SELECT EXISTS (
    SELECT 1 FROM public."ProjectFundDisputeEntry"
     WHERE "disputeId" = item."disputeId" AND "id" <> p_entry_id
  ) INTO has_other_entries;

  PERFORM set_config('app.jg_pristine_draft_delete', '1', true);
  DELETE FROM public."ProjectFundDisputeCommandReceipt" WHERE "entryId" = p_entry_id;
  DELETE FROM public."ProjectFundDisputeEntry" WHERE "id" = p_entry_id;
  IF NOT has_other_entries THEN
    DELETE FROM public."ProjectFundDispute" WHERE "id" = item."disputeId";
  END IF;
  PERFORM set_config('app.jg_pristine_draft_delete', '0', true);
  RETURN TRUE;
EXCEPTION WHEN foreign_key_violation OR check_violation THEN
  PERFORM set_config('app.jg_pristine_draft_delete', '0', true);
  RETURN FALSE;
END;
$$;
REVOKE ALL ON FUNCTION public.jg_delete_unsubmitted_dispute_entry_draft(TEXT, TEXT, INTEGER) FROM PUBLIC;

COMMIT;
