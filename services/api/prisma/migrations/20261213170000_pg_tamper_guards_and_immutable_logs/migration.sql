-- Migration #393: Harden PostgreSQL tamper guards against GUC bypass on POL unsubmitted draft deletions
-- and enforce global append-only immutability on public."AuditLog" and public."ApprovalActionLog".
--
-- Security invariants:
-- 1. Rebuild prevent_clearing_immutable_row_change(), reject_fund_execution_controlled_mutation(),
--    pol279_command_receipt_immutable(), pol279_entry_guard(), pol279_reserve_identity_guard(),
--    pol280_command_receipt_immutable(), pol280_entry_guard(), pol280_dispute_identity_guard(),
--    and guard_pol115_entry_snapshot_immutable() with explicit search_path = pg_catalog, public, pg_temp.
-- 2. Close GUC bypass (app.jg_pristine_draft_delete = '1'): every permitted draft delete now validates
--    strict pristine unsubmitted draft invariants on the row/parent/command receipt, zero downstream facts,
--    and a same-transaction audited draft-deletion AuditLog record. FundExecutionEntrySnapshot is 100% immutable.
-- 3. Fix jg_delete_unsubmitted_fund_execution_draft() deletion order (delete BankTransactionClaim and
--    FundExecutionCommandReceipt while FundExecutionCase is still present for parent-state validation, and
--    fix the ExecutionAllocationAxisEffect / ExecutionAllocationConsequence join predicates) and tighten
--    all four jg_delete_unsubmitted_* SECURITY DEFINER functions with pg_catalog search_path.
-- 4. Add global BEFORE UPDATE OR DELETE / BEFORE TRUNCATE triggers ("zz_AuditLog_global_immutable*" and
--    "zz_ApprovalActionLog_global_immutable*") plus deferred signature-clearing constraint trigger
--    ("zz_ApprovalActionLog_clear_signature_state_guard") preserving legacy trigger error precedence
--    and legitimate controlled workflows (clearApprovalRoundSignatureSnapshots / clearCurrentRoundSignatures,
--    PristineDraftDeletionService, ContractEndedApplicationPurgeService).

BEGIN;

-- 1. Entry snapshot trigger remains unconditionally append-only with locked search_path.
CREATE OR REPLACE FUNCTION public.guard_pol115_entry_snapshot_immutable()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'domain_entry_snapshot_immutable';
END;
$$;

-- 2. POL-11A clearing tamper guard: validate pristine draft state + same-tx audit proof.
CREATE OR REPLACE FUNCTION public."prevent_clearing_immutable_row_change"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  current_write_xid TEXT;
BEGIN
  IF TG_OP = 'DELETE'
     AND pg_catalog.current_setting('app.jg_pristine_draft_delete', true) = '1'
     AND TG_TABLE_NAME IN ('ClearingEventVersion', 'ClearingCommandReceipt') THEN
    current_write_xid := pg_catalog.mod(pg_catalog.pg_current_xact_id()::text::numeric, 4294967296::numeric)::text;

    IF TG_TABLE_NAME = 'ClearingEventVersion' THEN
      IF OLD."workflowStatus" = 'draft'
         AND OLD."versionNo" = 1
         AND OLD."previousVersionId" IS NULL
         AND EXISTS (
           SELECT 1
             FROM public."ClearingEvent" e
            WHERE e."id" = OLD."clearingEventId"
              AND e."workflowStatus" = 'draft'
              AND e."currentVersionNo" = 1
         )
         AND NOT EXISTS (
           SELECT 1
             FROM public."ClearingEventVersion" other_v
            WHERE other_v."clearingEventId" = OLD."clearingEventId"
              AND other_v."id" <> OLD."id"
         )
         AND NOT EXISTS (
           SELECT 1 FROM public."ClearingConfirmation" cc WHERE cc."eventVersionId" = OLD."id"
         )
         AND NOT EXISTS (
           SELECT 1 FROM public."ClearingEvidenceAttestation" cea WHERE cea."eventVersionId" = OLD."id"
         )
         AND NOT EXISTS (
           SELECT 1
             FROM public."ClearingAllocation" ca
            WHERE ca."eventVersionId" = OLD."id"
               OR ca."sourceEventVersionId" = OLD."id"
         )
         AND NOT EXISTS (
           SELECT 1 FROM public."ClearingImpactLink" cil WHERE cil."eventVersionId" = OLD."id"
         )
         AND NOT EXISTS (
           SELECT 1
             FROM public."ClearingCommandReceipt" r
            WHERE r."aggregateId" = OLD."clearingEventId"
              AND r."action" <> 'clearing.event.prepare'
         )
         AND EXISTS (
           SELECT 1
             FROM public."AuditLog" al
            WHERE al."action" = 'clearing.draft.delete'
              AND al."businessType" = 'clearing_event'
              AND al."businessId" = OLD."clearingEventId"
              AND al."metadata"->>'previousStatus' = 'draft'
              AND al."xmin"::text = current_write_xid
         ) THEN
        RETURN OLD;
      END IF;
    ELSIF TG_TABLE_NAME = 'ClearingCommandReceipt' THEN
      IF OLD."action" = 'clearing.event.prepare'
         AND EXISTS (
           SELECT 1
             FROM public."ClearingEvent" e
            WHERE e."id" = OLD."aggregateId"
              AND e."workflowStatus" = 'draft'
              AND e."currentVersionNo" = 1
         )
         AND NOT EXISTS (
           SELECT 1
             FROM public."ClearingEventVersion" v
            WHERE v."clearingEventId" = OLD."aggregateId"
              AND (
                v."workflowStatus" <> 'draft'
                OR v."versionNo" <> 1
                OR v."previousVersionId" IS NOT NULL
              )
         )
         AND NOT EXISTS (
           SELECT 1
             FROM public."ClearingEventVersion" v
            WHERE v."clearingEventId" = OLD."aggregateId"
              AND (
                EXISTS (SELECT 1 FROM public."ClearingConfirmation" cc WHERE cc."eventVersionId" = v."id")
                OR EXISTS (SELECT 1 FROM public."ClearingEvidenceAttestation" cea WHERE cea."eventVersionId" = v."id")
                OR EXISTS (
                  SELECT 1
                    FROM public."ClearingAllocation" ca
                   WHERE ca."eventVersionId" = v."id"
                      OR ca."sourceEventVersionId" = v."id"
                )
                OR EXISTS (SELECT 1 FROM public."ClearingImpactLink" cil WHERE cil."eventVersionId" = v."id")
              )
         )
         AND NOT EXISTS (
           SELECT 1
             FROM public."ClearingCommandReceipt" other_r
            WHERE other_r."aggregateId" = OLD."aggregateId"
              AND other_r."action" <> 'clearing.event.prepare'
         )
         AND EXISTS (
           SELECT 1
             FROM public."AuditLog" al
            WHERE al."action" = 'clearing.draft.delete'
              AND al."businessType" = 'clearing_event'
              AND al."businessId" = OLD."aggregateId"
              AND al."metadata"->>'previousStatus' = 'draft'
              AND al."xmin"::text = current_write_xid
         ) THEN
        RETURN OLD;
      END IF;
    END IF;
  END IF;

  RAISE EXCEPTION 'clearing immutable rows cannot be updated or deleted';
END;
$$;

-- 3. POL-13D fund-execution & bank-claim tamper guard: remove FundExecutionEntrySnapshot entirely
--    and strictly validate pristine draft invariants across all 5 tables.
CREATE OR REPLACE FUNCTION public.reject_fund_execution_controlled_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  current_write_xid TEXT;
BEGIN
  IF TG_OP = 'DELETE'
     AND pg_catalog.current_setting('app.jg_pristine_draft_delete', true) = '1'
     AND TG_TABLE_NAME IN (
       'FundExecution',
       'BankTransactionClaim',
       'FundExecutionCase',
       'FundExecutionCaseAxisSelection',
       'FundExecutionCommandReceipt'
     ) THEN
    current_write_xid := pg_catalog.mod(pg_catalog.pg_current_xact_id()::text::numeric, 4294967296::numeric)::text;

    IF TG_TABLE_NAME = 'FundExecutionCase' THEN
      IF OLD."status" = 'draft'
         AND OLD."revision" = 1
         AND OLD."submittedAt" IS NULL
         AND OLD."returnedAt" IS NULL
         AND OLD."confirmedAt" IS NULL
         AND OLD."approvalInstanceId" IS NULL
         AND OLD."predecessorCaseId" IS NULL
         AND OLD."returnedFromCaseId" IS NULL
         AND OLD."auditAction" IN ('create_case', 'update_case')
         AND NOT EXISTS (
           SELECT 1
             FROM public."FundExecutionCase" succ
            WHERE succ."predecessorCaseId" = OLD."id"
               OR succ."returnedFromCaseId" = OLD."id"
         )
         AND NOT EXISTS (
           SELECT 1 FROM public."FundExecutionEntrySnapshot" snap WHERE snap."fundExecutionCaseId" = OLD."id"
         )
         AND NOT EXISTS (
           SELECT 1 FROM public."ExecutionAllocationLine" line WHERE line."fundExecutionCaseId" = OLD."id"
         )
         AND NOT EXISTS (
           SELECT 1 FROM public."PayableSettlementAllocation" psa WHERE psa."fundExecutionCaseId" = OLD."id"
         )
         AND NOT EXISTS (
           SELECT 1 FROM public."InterEntityRelationshipEntry" ier WHERE ier."fundExecutionCaseId" = OLD."id"
         )
         AND NOT EXISTS (
           SELECT 1 FROM public."OperatingFact" ofact WHERE ofact."fundExecutionCaseId" = OLD."id"
         )
         AND NOT EXISTS (
           SELECT 1 FROM public."OperatingImpactEntry" oie WHERE oie."fundExecutionCaseId" = OLD."id"
         )
         AND NOT EXISTS (
           SELECT 1
             FROM public."FundExecutionCommandReceipt" cmd
            WHERE (cmd."fundExecutionCaseId" = OLD."id" OR cmd."fundExecutionId" = OLD."fundExecutionId")
              AND cmd."action" NOT IN ('create_case', 'update_case')
         )
         AND EXISTS (
           SELECT 1
             FROM public."AuditLog" al
            WHERE al."action" = 'fund_execution.draft.delete'
              AND al."businessType" = 'fund_execution_case'
              AND al."businessId" = OLD."id"
              AND al."metadata"->>'fundExecutionId' = OLD."fundExecutionId"
              AND al."metadata"->>'previousStatus' = 'draft'
              AND al."metadata"->>'revision' = '1'
              AND al."xmin"::text = current_write_xid
         ) THEN
        RETURN OLD;
      END IF;

    ELSIF TG_TABLE_NAME = 'FundExecutionCaseAxisSelection' THEN
      IF EXISTS (
           SELECT 1
             FROM public."FundExecutionCase" c
            WHERE c."id" = OLD."fundExecutionCaseId"
              AND c."status" = 'draft'
              AND c."revision" = 1
              AND c."submittedAt" IS NULL
              AND c."returnedAt" IS NULL
              AND c."confirmedAt" IS NULL
              AND c."approvalInstanceId" IS NULL
              AND c."predecessorCaseId" IS NULL
              AND c."returnedFromCaseId" IS NULL
              AND c."auditAction" IN ('create_case', 'update_case')
         )
         AND NOT EXISTS (
           SELECT 1 FROM public."FundExecutionEntrySnapshot" snap WHERE snap."fundExecutionCaseId" = OLD."fundExecutionCaseId"
         )
         AND NOT EXISTS (
           SELECT 1 FROM public."ExecutionAllocationLine" line WHERE line."fundExecutionCaseId" = OLD."fundExecutionCaseId"
         )
         AND NOT EXISTS (
           SELECT 1
             FROM public."FundExecutionCommandReceipt" cmd
            WHERE cmd."fundExecutionCaseId" = OLD."fundExecutionCaseId"
              AND cmd."action" NOT IN ('create_case', 'update_case')
         )
         AND EXISTS (
           SELECT 1
             FROM public."AuditLog" al
            WHERE al."action" = 'fund_execution.draft.delete'
              AND al."businessType" = 'fund_execution_case'
              AND al."businessId" = OLD."fundExecutionCaseId"
              AND al."metadata"->>'previousStatus' = 'draft'
              AND al."metadata"->>'revision' = '1'
              AND al."xmin"::text = current_write_xid
         ) THEN
        RETURN OLD;
      END IF;

    ELSIF TG_TABLE_NAME = 'FundExecutionCommandReceipt' THEN
      IF OLD."action" IN ('create_case', 'update_case')
         AND OLD."fundExecutionCaseId" IS NOT NULL
         AND EXISTS (
           SELECT 1
             FROM public."FundExecutionCase" c
            WHERE c."id" = OLD."fundExecutionCaseId"
              AND c."fundExecutionId" = OLD."fundExecutionId"
              AND c."status" = 'draft'
              AND c."revision" = 1
              AND c."submittedAt" IS NULL
              AND c."returnedAt" IS NULL
              AND c."confirmedAt" IS NULL
              AND c."approvalInstanceId" IS NULL
              AND c."predecessorCaseId" IS NULL
              AND c."returnedFromCaseId" IS NULL
              AND c."auditAction" IN ('create_case', 'update_case')
         )
         AND NOT EXISTS (
           SELECT 1 FROM public."FundExecutionEntrySnapshot" snap WHERE snap."fundExecutionCaseId" = OLD."fundExecutionCaseId"
         )
         AND NOT EXISTS (
           SELECT 1 FROM public."ExecutionAllocationLine" line WHERE line."fundExecutionId" = OLD."fundExecutionId"
         )
         AND NOT EXISTS (
           SELECT 1
             FROM public."FundExecutionCommandReceipt" cmd
            WHERE cmd."fundExecutionId" = OLD."fundExecutionId"
              AND cmd."action" NOT IN ('create_case', 'update_case')
         )
         AND EXISTS (
           SELECT 1
             FROM public."AuditLog" al
            WHERE al."action" = 'fund_execution.draft.delete'
              AND al."businessType" = 'fund_execution_case'
              AND al."businessId" = OLD."fundExecutionCaseId"
              AND al."metadata"->>'fundExecutionId' = OLD."fundExecutionId"
              AND al."metadata"->>'previousStatus' = 'draft'
              AND al."metadata"->>'revision' = '1'
              AND al."xmin"::text = current_write_xid
         ) THEN
        RETURN OLD;
      END IF;

    ELSIF TG_TABLE_NAME = 'BankTransactionClaim' THEN
      IF OLD."targetType" = 'fund_execution'
         AND OLD."fundExecutionId" IS NOT NULL
         AND OLD."paymentExecutionId" IS NULL
         AND EXISTS (
           SELECT 1
             FROM public."FundExecutionCase" c
            WHERE c."fundExecutionId" = OLD."fundExecutionId"
              AND c."status" = 'draft'
              AND c."revision" = 1
              AND c."submittedAt" IS NULL
              AND c."returnedAt" IS NULL
              AND c."confirmedAt" IS NULL
              AND c."approvalInstanceId" IS NULL
              AND c."predecessorCaseId" IS NULL
              AND c."returnedFromCaseId" IS NULL
              AND c."auditAction" IN ('create_case', 'update_case')
              AND NOT EXISTS (
                SELECT 1
                  FROM public."FundExecutionCase" other_c
                 WHERE other_c."fundExecutionId" = OLD."fundExecutionId"
                   AND other_c."id" <> c."id"
              )
              AND NOT EXISTS (
                SELECT 1 FROM public."FundExecutionEntrySnapshot" snap WHERE snap."fundExecutionCaseId" = c."id"
              )
         )
         AND NOT EXISTS (
           SELECT 1 FROM public."ExecutionAllocationLine" line WHERE line."fundExecutionId" = OLD."fundExecutionId"
         )
         AND NOT EXISTS (
           SELECT 1 FROM public."PayableSettlementAllocation" psa WHERE psa."fundExecutionId" = OLD."fundExecutionId"
         )
         AND NOT EXISTS (
           SELECT 1 FROM public."InterEntityRelationshipEntry" ier WHERE ier."fundExecutionId" = OLD."fundExecutionId"
         )
         AND NOT EXISTS (
           SELECT 1 FROM public."OperatingFact" ofact WHERE ofact."fundExecutionId" = OLD."fundExecutionId"
         )
         AND NOT EXISTS (
           SELECT 1 FROM public."OperatingImpactEntry" oie WHERE oie."fundExecutionId" = OLD."fundExecutionId"
         )
         AND NOT EXISTS (
           SELECT 1
             FROM public."FundExecutionCommandReceipt" cmd
            WHERE cmd."fundExecutionId" = OLD."fundExecutionId"
              AND cmd."action" NOT IN ('create_case', 'update_case')
         )
         AND EXISTS (
           SELECT 1
             FROM public."AuditLog" al
            WHERE al."action" = 'fund_execution.draft.delete'
              AND al."businessType" = 'fund_execution_case'
              AND al."metadata"->>'fundExecutionId' = OLD."fundExecutionId"
              AND al."metadata"->>'previousStatus' = 'draft'
              AND al."metadata"->>'revision' = '1'
              AND al."xmin"::text = current_write_xid
         ) THEN
        RETURN OLD;
      END IF;

    ELSIF TG_TABLE_NAME = 'FundExecution' THEN
      IF OLD."executionKind" IN ('bank_transaction', 'reversal')
         AND OLD."auditAction" = 'create_case'
         AND NOT EXISTS (
           SELECT 1 FROM public."FundExecutionCase" c WHERE c."fundExecutionId" = OLD."id"
         )
         AND NOT EXISTS (
           SELECT 1 FROM public."BankTransactionClaim" btc WHERE btc."fundExecutionId" = OLD."id"
         )
         AND NOT EXISTS (
           SELECT 1 FROM public."FundExecutionCommandReceipt" cmd WHERE cmd."fundExecutionId" = OLD."id"
         )
         AND NOT EXISTS (
           SELECT 1 FROM public."ExecutionAllocationLine" line WHERE line."fundExecutionId" = OLD."id"
         )
         AND NOT EXISTS (
           SELECT 1 FROM public."PayableSettlementAllocation" psa WHERE psa."fundExecutionId" = OLD."id"
         )
         AND NOT EXISTS (
           SELECT 1 FROM public."InterEntityRelationshipEntry" ier WHERE ier."fundExecutionId" = OLD."id"
         )
         AND NOT EXISTS (
           SELECT 1 FROM public."OperatingFact" ofact WHERE ofact."fundExecutionId" = OLD."id"
         )
         AND NOT EXISTS (
           SELECT 1 FROM public."OperatingImpactEntry" oie WHERE oie."fundExecutionId" = OLD."id"
         )
         AND NOT EXISTS (
           SELECT 1 FROM public."FundExecution" rev WHERE rev."reversesFundExecutionId" = OLD."id"
         )
         AND EXISTS (
           SELECT 1
             FROM public."AuditLog" al
            WHERE al."action" = 'fund_execution.draft.delete'
              AND al."businessType" = 'fund_execution_case'
              AND al."metadata"->>'fundExecutionId' = OLD."id"
              AND al."metadata"->>'previousStatus' = 'draft'
              AND al."metadata"->>'revision' = '1'
              AND al."xmin"::text = current_write_xid
         ) THEN
        RETURN OLD;
      END IF;
    END IF;
  END IF;

  RAISE EXCEPTION 'fund_execution_append_only';
END;
$$;

-- 4. POL-279 necessary expense reserve triggers: validate parent entry draft state + same-tx audit proof.
CREATE OR REPLACE FUNCTION public."pol279_command_receipt_immutable"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  current_write_xid TEXT;
BEGIN
  IF TG_OP = 'DELETE'
     AND pg_catalog.current_setting('app.jg_pristine_draft_delete', true) = '1'
     AND OLD."action" IN ('create_draft', 'update_draft') THEN
    current_write_xid := pg_catalog.mod(pg_catalog.pg_current_xact_id()::text::numeric, 4294967296::numeric)::text;
    IF EXISTS (
         SELECT 1
           FROM public."ProjectNecessaryExpenseReserveEntry" e
          WHERE e."id" = OLD."entryId"
            AND e."status" = 'draft'
            AND e."submittedAt" IS NULL
            AND e."attestedAt" IS NULL
            AND e."confirmedAt" IS NULL
            AND e."returnedAt" IS NULL
            AND NOT EXISTS (
              SELECT 1 FROM public."ProjectNecessaryExpenseReserveEntry" adj WHERE adj."adjustsEntryId" = e."id"
            )
            AND NOT EXISTS (
              SELECT 1 FROM public."ProjectNecessaryExpenseReserveReplacement" rep WHERE rep."reserveEntryId" = e."id"
            )
            AND NOT EXISTS (
              SELECT 1
                FROM public."ProjectNecessaryExpenseReserveCommandReceipt" other_r
               WHERE other_r."entryId" = e."id"
                 AND other_r."action" NOT IN ('create_draft', 'update_draft')
            )
       )
       AND EXISTS (
         SELECT 1
           FROM public."AuditLog" al
          WHERE al."action" = 'necessary_expense_reserve.draft.delete'
            AND al."businessType" = 'necessary_expense_reserve_entry'
            AND al."businessId" = OLD."entryId"
            AND al."metadata"->>'previousStatus' = 'draft'
            AND al."xmin"::text = current_write_xid
       ) THEN
      RETURN OLD;
    END IF;
  END IF;
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'POL-279 command receipts are append-only' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public."pol279_entry_guard"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  target_entry public."ProjectNecessaryExpenseReserveEntry"%ROWTYPE;
  consumed BIGINT;
  entry_count INTEGER;
  establishment_confirmed BOOLEAN;
  current_write_xid TEXT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_catalog.current_setting('app.jg_pristine_draft_delete', true) = '1'
       AND OLD."status" = 'draft'
       AND OLD."submittedAt" IS NULL
       AND OLD."attestedAt" IS NULL
       AND OLD."confirmedAt" IS NULL
       AND OLD."returnedAt" IS NULL THEN
      current_write_xid := pg_catalog.mod(pg_catalog.pg_current_xact_id()::text::numeric, 4294967296::numeric)::text;
      IF NOT EXISTS (
           SELECT 1 FROM public."ProjectNecessaryExpenseReserveEntry" adj WHERE adj."adjustsEntryId" = OLD."id"
         )
         AND NOT EXISTS (
           SELECT 1 FROM public."ProjectNecessaryExpenseReserveReplacement" rep WHERE rep."reserveEntryId" = OLD."id"
         )
         AND NOT EXISTS (
           SELECT 1
             FROM public."ProjectNecessaryExpenseReserveCommandReceipt" r
            WHERE r."entryId" = OLD."id"
              AND r."action" NOT IN ('create_draft', 'update_draft')
         )
         AND EXISTS (
           SELECT 1
             FROM public."AuditLog" al
            WHERE al."action" = 'necessary_expense_reserve.draft.delete'
              AND al."businessType" = 'necessary_expense_reserve_entry'
              AND al."businessId" = OLD."id"
              AND al."metadata"->>'reserveId' = OLD."reserveId"
              AND al."metadata"->>'previousStatus' = 'draft'
              AND al."xmin"::text = current_write_xid
         ) THEN
        RETURN OLD;
      END IF;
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
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('pol279:reserve:' || NEW."reserveId", 0));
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
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('pol279:reserve:' || NEW."reserveId", 0));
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
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('pol279:entry:' || NEW."adjustsEntryId", 0));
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

CREATE OR REPLACE FUNCTION public."pol279_reserve_identity_guard"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  current_write_xid TEXT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_catalog.current_setting('app.jg_pristine_draft_delete', true) = '1'
       AND NOT EXISTS (
         SELECT 1 FROM public."ProjectNecessaryExpenseReserveEntry" WHERE "reserveId" = OLD."id"
       ) THEN
      current_write_xid := pg_catalog.mod(pg_catalog.pg_current_xact_id()::text::numeric, 4294967296::numeric)::text;
      IF EXISTS (
        SELECT 1
          FROM public."AuditLog" al
         WHERE al."action" = 'necessary_expense_reserve.draft.delete'
           AND al."businessType" = 'necessary_expense_reserve_entry'
           AND al."metadata"->>'reserveId' = OLD."id"
           AND al."metadata"->>'previousStatus' = 'draft'
           AND al."xmin"::text = current_write_xid
      ) THEN
        RETURN OLD;
      END IF;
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

-- 5. POL-280 project fund dispute triggers: validate parent entry draft state + same-tx audit proof.
CREATE OR REPLACE FUNCTION public."pol280_command_receipt_immutable"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  current_write_xid TEXT;
BEGIN
  IF TG_OP = 'DELETE'
     AND pg_catalog.current_setting('app.jg_pristine_draft_delete', true) = '1'
     AND OLD."action" IN ('create_draft', 'update_draft') THEN
    current_write_xid := pg_catalog.mod(pg_catalog.pg_current_xact_id()::text::numeric, 4294967296::numeric)::text;
    IF EXISTS (
         SELECT 1
           FROM public."ProjectFundDisputeEntry" e
          WHERE e."id" = OLD."entryId"
            AND e."status" = 'draft'
            AND e."submittedAt" IS NULL
            AND e."attestedAt" IS NULL
            AND e."confirmedAt" IS NULL
            AND e."returnedAt" IS NULL
            AND NOT EXISTS (
              SELECT 1 FROM public."ProjectFundDisputeEntry" adj WHERE adj."adjustsEntryId" = e."id"
            )
            AND NOT EXISTS (
              SELECT 1 FROM public."ProjectFundDisputeReplacement" rep WHERE rep."disputeEntryId" = e."id"
            )
            AND NOT EXISTS (
              SELECT 1
                FROM public."ProjectFundDisputeCommandReceipt" other_r
               WHERE other_r."entryId" = e."id"
                 AND other_r."action" NOT IN ('create_draft', 'update_draft')
            )
       )
       AND EXISTS (
         SELECT 1
           FROM public."AuditLog" al
          WHERE al."action" = 'project_fund_dispute.draft.delete'
            AND al."businessType" = 'project_fund_dispute_entry'
            AND al."businessId" = OLD."entryId"
            AND al."metadata"->>'previousStatus' = 'draft'
            AND al."xmin"::text = current_write_xid
       ) THEN
      RETURN OLD;
    END IF;
  END IF;
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'POL-280 command receipts are append-only' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public."pol280_entry_guard"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  target_entry public."ProjectFundDisputeEntry"%ROWTYPE;
  consumed BIGINT;
  entry_count INTEGER;
  establishment_confirmed BOOLEAN;
  current_write_xid TEXT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_catalog.current_setting('app.jg_pristine_draft_delete', true) = '1'
       AND OLD."status" = 'draft'
       AND OLD."submittedAt" IS NULL
       AND OLD."attestedAt" IS NULL
       AND OLD."confirmedAt" IS NULL
       AND OLD."returnedAt" IS NULL THEN
      current_write_xid := pg_catalog.mod(pg_catalog.pg_current_xact_id()::text::numeric, 4294967296::numeric)::text;
      IF NOT EXISTS (
           SELECT 1 FROM public."ProjectFundDisputeEntry" adj WHERE adj."adjustsEntryId" = OLD."id"
         )
         AND NOT EXISTS (
           SELECT 1 FROM public."ProjectFundDisputeReplacement" rep WHERE rep."disputeEntryId" = OLD."id"
         )
         AND NOT EXISTS (
           SELECT 1
             FROM public."ProjectFundDisputeCommandReceipt" r
            WHERE r."entryId" = OLD."id"
              AND r."action" NOT IN ('create_draft', 'update_draft')
         )
         AND EXISTS (
           SELECT 1
             FROM public."AuditLog" al
            WHERE al."action" = 'project_fund_dispute.draft.delete'
              AND al."businessType" = 'project_fund_dispute_entry'
              AND al."businessId" = OLD."id"
              AND al."metadata"->>'disputeId' = OLD."disputeId"
              AND al."metadata"->>'previousStatus' = 'draft'
              AND al."xmin"::text = current_write_xid
         ) THEN
        RETURN OLD;
      END IF;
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
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('pol280:dispute:' || NEW."disputeId", 0));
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
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('pol280:dispute:' || NEW."disputeId", 0));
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
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('pol280:entry:' || NEW."adjustsEntryId", 0));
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

CREATE OR REPLACE FUNCTION public."pol280_dispute_identity_guard"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  current_write_xid TEXT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_catalog.current_setting('app.jg_pristine_draft_delete', true) = '1'
       AND NOT EXISTS (
         SELECT 1 FROM public."ProjectFundDisputeEntry" WHERE "disputeId" = OLD."id"
       ) THEN
      current_write_xid := pg_catalog.mod(pg_catalog.pg_current_xact_id()::text::numeric, 4294967296::numeric)::text;
      IF EXISTS (
        SELECT 1
          FROM public."AuditLog" al
         WHERE al."action" = 'project_fund_dispute.draft.delete'
           AND al."businessType" = 'project_fund_dispute_entry'
           AND al."metadata"->>'disputeId' = OLD."id"
           AND al."metadata"->>'previousStatus' = 'draft'
           AND al."xmin"::text = current_write_xid
      ) THEN
        RETURN OLD;
      END IF;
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

-- 6. Rebuild SECURITY DEFINER pristine-draft deletion functions with locked search_path,
--    corrected ExecutionAllocationAxisEffect/Consequence joins, and child-before-parent order.
CREATE OR REPLACE FUNCTION public.jg_delete_unsubmitted_fund_execution_draft(
  p_case_id TEXT,
  p_actor TEXT,
  p_revision INTEGER
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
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
     OR item."returnedAt" IS NOT NULL
     OR item."confirmedAt" IS NOT NULL
     OR item."approvalInstanceId" IS NOT NULL
     OR item."predecessorCaseId" IS NOT NULL
     OR item."returnedFromCaseId" IS NOT NULL
     OR item."auditAction" NOT IN ('create_case', 'update_case')
     OR NOT EXISTS (SELECT 1 FROM public."User" WHERE "id" = p_actor AND "isActive")
     OR EXISTS (
       SELECT 1 FROM public."FundExecutionCase"
        WHERE "predecessorCaseId" = p_case_id OR "returnedFromCaseId" = p_case_id
     )
     OR EXISTS (SELECT 1 FROM public."FundExecutionEntrySnapshot" WHERE "fundExecutionCaseId" = p_case_id)
     OR EXISTS (SELECT 1 FROM public."ExecutionAllocationLine" WHERE "fundExecutionCaseId" = p_case_id)
     OR EXISTS (
       SELECT 1
         FROM public."ExecutionAllocationAxisEffect" eff
         JOIN public."ExecutionAllocationLine" line ON line."id" = eff."executionAllocationLineId"
        WHERE line."fundExecutionCaseId" = p_case_id
     )
     OR EXISTS (
       SELECT 1
         FROM public."ExecutionAllocationConsequence" cons
         JOIN public."ExecutionAllocationAxisEffect" eff ON eff."id" = cons."axisEffectId"
         JOIN public."ExecutionAllocationLine" line ON line."id" = eff."executionAllocationLineId"
        WHERE line."fundExecutionCaseId" = p_case_id
     )
     OR EXISTS (SELECT 1 FROM public."PayableSettlementAllocation" WHERE "fundExecutionCaseId" = p_case_id)
     OR EXISTS (SELECT 1 FROM public."InterEntityRelationshipEntry" WHERE "fundExecutionCaseId" = p_case_id)
     OR EXISTS (SELECT 1 FROM public."OperatingFact" WHERE "fundExecutionCaseId" = p_case_id)
     OR EXISTS (SELECT 1 FROM public."OperatingImpactEntry" WHERE "fundExecutionCaseId" = p_case_id)
     OR EXISTS (
       SELECT 1
         FROM public."FundExecutionCommandReceipt"
        WHERE ("fundExecutionCaseId" = p_case_id OR "fundExecutionId" = item."fundExecutionId")
          AND "action" NOT IN ('create_case', 'update_case')
     )
  THEN
    RETURN FALSE;
  END IF;

  INSERT INTO public."AuditLog"("id", "actorUserId", "action", "businessType", "businessId", "metadata")
  VALUES (
    pg_catalog.gen_random_uuid()::text,
    p_actor,
    'fund_execution.draft.delete',
    'fund_execution_case',
    p_case_id,
    pg_catalog.jsonb_build_object(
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

  PERFORM pg_catalog.set_config('app.jg_pristine_draft_delete', '1', true);
  DELETE FROM public."FundExecutionCaseAxisSelection" WHERE "fundExecutionCaseId" = p_case_id;
  DELETE FROM public."FundExecutionCommandReceipt" WHERE "fundExecutionCaseId" = p_case_id;
  IF NOT has_other_cases THEN
    DELETE FROM public."FundExecutionCommandReceipt" WHERE "fundExecutionId" = item."fundExecutionId";
    DELETE FROM public."BankTransactionClaim" WHERE "fundExecutionId" = item."fundExecutionId";
  END IF;
  DELETE FROM public."FundExecutionCase" WHERE "id" = p_case_id;
  IF NOT has_other_cases THEN
    DELETE FROM public."FundExecution" WHERE "id" = item."fundExecutionId";
  END IF;
  PERFORM pg_catalog.set_config('app.jg_pristine_draft_delete', '0', true);
  RETURN TRUE;
EXCEPTION WHEN foreign_key_violation OR check_violation THEN
  PERFORM pg_catalog.set_config('app.jg_pristine_draft_delete', '0', true);
  RETURN FALSE;
END;
$$;
REVOKE ALL ON FUNCTION public.jg_delete_unsubmitted_fund_execution_draft(TEXT, TEXT, INTEGER) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.jg_delete_unsubmitted_clearing_event_draft(
  p_event_id TEXT,
  p_actor TEXT,
  p_revision INTEGER
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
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
     OR EXISTS (
       SELECT 1 FROM public."ClearingEventVersion"
        WHERE "clearingEventId" = p_event_id
          AND ("workflowStatus" <> 'draft' OR "versionNo" <> 1 OR "previousVersionId" IS NOT NULL)
     )
     OR (SELECT COUNT(*) FROM public."ClearingEventVersion" WHERE "clearingEventId" = p_event_id) > 1
     OR EXISTS (SELECT 1 FROM public."ClearingConfirmation" WHERE "eventVersionId" IN (SELECT "id" FROM public."ClearingEventVersion" WHERE "clearingEventId" = p_event_id))
     OR EXISTS (SELECT 1 FROM public."ClearingEvidenceAttestation" WHERE "eventVersionId" IN (SELECT "id" FROM public."ClearingEventVersion" WHERE "clearingEventId" = p_event_id))
     OR EXISTS (
       SELECT 1 FROM public."ClearingAllocation"
        WHERE "eventVersionId" IN (SELECT "id" FROM public."ClearingEventVersion" WHERE "clearingEventId" = p_event_id)
           OR "sourceEventVersionId" IN (SELECT "id" FROM public."ClearingEventVersion" WHERE "clearingEventId" = p_event_id)
     )
     OR EXISTS (SELECT 1 FROM public."ClearingImpactLink" WHERE "eventVersionId" IN (SELECT "id" FROM public."ClearingEventVersion" WHERE "clearingEventId" = p_event_id))
     OR EXISTS (
       SELECT 1 FROM public."ClearingCommandReceipt"
        WHERE "aggregateId" = p_event_id
          AND "action" <> 'clearing.event.prepare'
     )
  THEN
    RETURN FALSE;
  END IF;

  INSERT INTO public."AuditLog"("id", "actorUserId", "action", "businessType", "businessId", "metadata")
  VALUES (
    pg_catalog.gen_random_uuid()::text,
    p_actor,
    'clearing.draft.delete',
    'clearing_event',
    p_event_id,
    pg_catalog.jsonb_build_object(
      'clearingCaseId', item."clearingCaseId",
      'kind', item."kind",
      'revision', item."revision",
      'previousStatus', item."workflowStatus"
    )
  );

  PERFORM pg_catalog.set_config('app.jg_pristine_draft_delete', '1', true);
  DELETE FROM public."ClearingCommandReceipt" WHERE "aggregateId" = p_event_id;
  DELETE FROM public."ClearingEventVersion" WHERE "clearingEventId" = p_event_id;
  DELETE FROM public."ClearingEvent" WHERE "id" = p_event_id;
  PERFORM pg_catalog.set_config('app.jg_pristine_draft_delete', '0', true);
  RETURN TRUE;
EXCEPTION WHEN foreign_key_violation OR check_violation THEN
  PERFORM pg_catalog.set_config('app.jg_pristine_draft_delete', '0', true);
  RETURN FALSE;
END;
$$;
REVOKE ALL ON FUNCTION public.jg_delete_unsubmitted_clearing_event_draft(TEXT, TEXT, INTEGER) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.jg_delete_unsubmitted_reserve_entry_draft(
  p_entry_id TEXT,
  p_actor TEXT,
  p_revision INTEGER
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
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
     OR EXISTS (
       SELECT 1 FROM public."ProjectNecessaryExpenseReserveCommandReceipt"
        WHERE "entryId" = p_entry_id AND "action" NOT IN ('create_draft', 'update_draft')
     )
  THEN
    RETURN FALSE;
  END IF;

  INSERT INTO public."AuditLog"("id", "actorUserId", "action", "businessType", "businessId", "metadata")
  VALUES (
    pg_catalog.gen_random_uuid()::text,
    p_actor,
    'necessary_expense_reserve.draft.delete',
    'necessary_expense_reserve_entry',
    p_entry_id,
    pg_catalog.jsonb_build_object(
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

  PERFORM pg_catalog.set_config('app.jg_pristine_draft_delete', '1', true);
  DELETE FROM public."ProjectNecessaryExpenseReserveCommandReceipt" WHERE "entryId" = p_entry_id;
  DELETE FROM public."ProjectNecessaryExpenseReserveEntry" WHERE "id" = p_entry_id;
  IF NOT has_other_entries THEN
    DELETE FROM public."ProjectNecessaryExpenseReserve" WHERE "id" = item."reserveId";
  END IF;
  PERFORM pg_catalog.set_config('app.jg_pristine_draft_delete', '0', true);
  RETURN TRUE;
EXCEPTION WHEN foreign_key_violation OR check_violation THEN
  PERFORM pg_catalog.set_config('app.jg_pristine_draft_delete', '0', true);
  RETURN FALSE;
END;
$$;
REVOKE ALL ON FUNCTION public.jg_delete_unsubmitted_reserve_entry_draft(TEXT, TEXT, INTEGER) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.jg_delete_unsubmitted_dispute_entry_draft(
  p_entry_id TEXT,
  p_actor TEXT,
  p_revision INTEGER
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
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
     OR EXISTS (
       SELECT 1 FROM public."ProjectFundDisputeCommandReceipt"
        WHERE "entryId" = p_entry_id AND "action" NOT IN ('create_draft', 'update_draft')
     )
  THEN
    RETURN FALSE;
  END IF;

  INSERT INTO public."AuditLog"("id", "actorUserId", "action", "businessType", "businessId", "metadata")
  VALUES (
    pg_catalog.gen_random_uuid()::text,
    p_actor,
    'project_fund_dispute.draft.delete',
    'project_fund_dispute_entry',
    p_entry_id,
    pg_catalog.jsonb_build_object(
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

  PERFORM pg_catalog.set_config('app.jg_pristine_draft_delete', '1', true);
  DELETE FROM public."ProjectFundDisputeCommandReceipt" WHERE "entryId" = p_entry_id;
  DELETE FROM public."ProjectFundDisputeEntry" WHERE "id" = p_entry_id;
  IF NOT has_other_entries THEN
    DELETE FROM public."ProjectFundDispute" WHERE "id" = item."disputeId";
  END IF;
  PERFORM pg_catalog.set_config('app.jg_pristine_draft_delete', '0', true);
  RETURN TRUE;
EXCEPTION WHEN foreign_key_violation OR check_violation THEN
  PERFORM pg_catalog.set_config('app.jg_pristine_draft_delete', '0', true);
  RETURN FALSE;
END;
$$;
REVOKE ALL ON FUNCTION public.jg_delete_unsubmitted_dispute_entry_draft(TEXT, TEXT, INTEGER) FROM PUBLIC;

DO $grant_runtime_draft_delete$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'jiangkong_runtime') THEN
    GRANT EXECUTE ON FUNCTION public.jg_delete_unsubmitted_fund_execution_draft(TEXT, TEXT, INTEGER) TO jiangkong_runtime;
    GRANT EXECUTE ON FUNCTION public.jg_delete_unsubmitted_clearing_event_draft(TEXT, TEXT, INTEGER) TO jiangkong_runtime;
    GRANT EXECUTE ON FUNCTION public.jg_delete_unsubmitted_reserve_entry_draft(TEXT, TEXT, INTEGER) TO jiangkong_runtime;
    GRANT EXECUTE ON FUNCTION public.jg_delete_unsubmitted_dispute_entry_draft(TEXT, TEXT, INTEGER) TO jiangkong_runtime;
  END IF;
END;
$grant_runtime_draft_delete$;

-- 7. Global append-only protections on public."AuditLog" and public."ApprovalActionLog".
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public."AuditLog", public."ApprovalActionLog" FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.zz_audit_log_global_immutable()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  deletable_action_prefix_match BOOLEAN;
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION 'audit_log_truncate_forbidden' USING ERRCODE = '55000';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'audit_log_immutable_update' USING ERRCODE = '55000';
  END IF;

  IF TG_OP = 'DELETE' THEN
    deletable_action_prefix_match := (
      OLD."action" LIKE 'contract.draft.%'
      OR OLD."action" LIKE 'contract.approval.%'
      OR OLD."action" LIKE 'contract.ended_retention.%'
      OR OLD."action" LIKE 'contract.bill.%'
      OR OLD."action" LIKE 'contract.document.%'
      OR OLD."action" LIKE 'contract.document_difference.%'
      OR OLD."action" LIKE 'contract.negotiation_round.%'
      OR OLD."action" LIKE 'contract.offline_revision.%'
      OR OLD."action" LIKE 'contract.tax_fact_revision.%'
    );

    -- Controlled exception A: PristineDraftDeletionService deleting never-submitted v1 contract draft logs
    IF OLD."businessType" = 'contract_version'
       AND OLD."businessId" IS NOT NULL
       AND EXISTS (
         SELECT 1
           FROM public."ContractVersion" v
           JOIN public."ContractPristineDraftDeletionReceipt" r
             ON r."contractVersionId" = v."id"
          WHERE v."id" = OLD."businessId"
            AND v."status" = 'deleting'
            AND r."status" = 'deleting'
            AND v."firstSubmittedAt" IS NULL
            AND v."effectiveAt" IS NULL
            AND v."changeType" = 'original'
            AND v."baseVersionId" IS NULL
            AND v."supersedesVersionId" IS NULL
            AND v."copiedFromContractVersionId" IS NULL
            AND NOT EXISTS (
              SELECT 1 FROM public."ApprovalInstance" ai
               WHERE ai."businessType" = 'contract_version' AND ai."businessId" = v."id"
            )
            AND NOT EXISTS (SELECT 1 FROM public."ContractArchiveFile" caf WHERE caf."contractVersionId" = v."id")
            AND NOT EXISTS (SELECT 1 FROM public."ContractFormalFile" cff WHERE cff."contractVersionId" = v."id")
            AND NOT EXISTS (SELECT 1 FROM public."ContractSealTask" cst WHERE cst."contractVersionId" = v."id")
            AND NOT EXISTS (SELECT 1 FROM public."ContractTakeover" ct WHERE ct."contractVersionId" = v."id")
            AND NOT EXISTS (SELECT 1 FROM public."Settlement" s WHERE s."contractVersionId" = v."id")
            AND NOT EXISTS (SELECT 1 FROM public."PaymentRequest" pr WHERE pr."contractVersionId" = v."id")
       ) THEN
      RETURN OLD;
    END IF;

    -- Controlled exception B1: ContractEndedApplicationPurgeService deleting contract_version audit logs
    IF OLD."businessType" = 'contract_version'
       AND OLD."businessId" IS NOT NULL
       AND EXISTS (
         SELECT 1
           FROM public."ContractVersion" v
           JOIN public."ContractEndedApplicationPurgeReceipt" r
             ON r."contractVersionId" = v."id"
          WHERE v."id" = OLD."businessId"
            AND r."status" = 'purging'
            AND v."status" IN ('abandoned', 'approval_rejected')
            AND v."effectiveAt" IS NULL
            AND v."changeType" = 'original'
            AND v."versionNo" = 1
            AND v."baseVersionId" IS NULL
            AND v."supersedesVersionId" IS NULL
            AND v."copiedFromContractVersionId" IS NULL
            AND (
              deletable_action_prefix_match
              OR (
                OLD."action" = 'contract.authorization.update'
                AND v."status" = 'abandoned'
                AND v."firstSubmittedAt" IS NULL
              )
            )
            AND NOT EXISTS (
              SELECT 1 FROM public."ContractVersion" sv
               WHERE sv."contractId" = v."contractId" AND sv."id" <> v."id"
            )
            AND NOT EXISTS (SELECT 1 FROM public."ContractTakeover" ct WHERE ct."contractVersionId" = v."id")
            AND NOT EXISTS (SELECT 1 FROM public."Settlement" s WHERE s."contractVersionId" = v."id")
            AND NOT EXISTS (SELECT 1 FROM public."PaymentRequest" pr WHERE pr."contractVersionId" = v."id")
            AND NOT EXISTS (
              SELECT 1 FROM public."ContractEndedApplicationRetentionHold" h
               WHERE h."contractVersionId" = v."id" AND h."releasedAt" IS NULL
            )
       ) THEN
      RETURN OLD;
    END IF;

    -- Controlled exception B2: ContractEndedApplicationPurgeService deleting root contract audit logs
    IF OLD."businessType" = 'contract'
       AND OLD."businessId" IS NOT NULL
       AND deletable_action_prefix_match
       AND EXISTS (
         SELECT 1
           FROM public."ContractVersion" v
           JOIN public."ContractEndedApplicationPurgeReceipt" r
             ON r."contractVersionId" = v."id"
          WHERE v."contractId" = OLD."businessId"
            AND r."contractId" = OLD."businessId"
            AND r."status" = 'purging'
            AND v."status" IN ('abandoned', 'approval_rejected')
            AND v."effectiveAt" IS NULL
            AND v."changeType" = 'original'
            AND v."versionNo" = 1
            AND v."baseVersionId" IS NULL
            AND v."supersedesVersionId" IS NULL
            AND v."copiedFromContractVersionId" IS NULL
            AND NOT EXISTS (
              SELECT 1 FROM public."ContractVersion" sv
               WHERE sv."contractId" = v."contractId" AND sv."id" <> v."id"
            )
            AND NOT EXISTS (SELECT 1 FROM public."ContractTakeover" ct WHERE ct."contractVersionId" = v."id")
            AND NOT EXISTS (SELECT 1 FROM public."Settlement" s WHERE s."contractVersionId" = v."id")
            AND NOT EXISTS (SELECT 1 FROM public."PaymentRequest" pr WHERE pr."contractVersionId" = v."id")
            AND NOT EXISTS (
              SELECT 1 FROM public."ContractEndedApplicationRetentionHold" h
               WHERE h."contractVersionId" = v."id" AND h."releasedAt" IS NULL
            )
       ) THEN
      RETURN OLD;
    END IF;

    -- Controlled exception B3: ContractEndedApplicationPurgeService deleting purged child-aggregate audit logs
    IF OLD."businessType" IN (
         'contract_bill',
         'contract_bill_import',
         'contract_negotiation_round',
         'contract_offline_revision',
         'contract_generated_document',
         'contract_document_difference',
         'contract_tax_fact_revision'
       )
       AND OLD."businessId" IS NOT NULL
       AND deletable_action_prefix_match
       AND EXISTS (
         SELECT 1
           FROM public."ContractEndedApplicationPurgeReceipt" r
           JOIN public."ContractVersion" v
             ON v."id" = r."contractVersionId"
          WHERE r."status" = 'purging'
            AND v."status" IN ('abandoned', 'approval_rejected')
            AND v."effectiveAt" IS NULL
            AND v."changeType" = 'original'
            AND v."versionNo" = 1
            AND v."baseVersionId" IS NULL
            AND v."supersedesVersionId" IS NULL
            AND v."copiedFromContractVersionId" IS NULL
            AND NOT EXISTS (SELECT 1 FROM public."ContractTakeover" ct WHERE ct."contractVersionId" = v."id")
            AND NOT EXISTS (SELECT 1 FROM public."Settlement" s WHERE s."contractVersionId" = v."id")
            AND NOT EXISTS (SELECT 1 FROM public."PaymentRequest" pr WHERE pr."contractVersionId" = v."id")
            AND NOT EXISTS (
              SELECT 1 FROM public."ContractEndedApplicationRetentionHold" h
               WHERE h."contractVersionId" = v."id" AND h."releasedAt" IS NULL
            )
       )
       AND (
         (OLD."businessType" = 'contract_bill' AND NOT EXISTS (SELECT 1 FROM public."ContractBill" row_t WHERE row_t."id" = OLD."businessId"))
         OR (OLD."businessType" = 'contract_bill_import' AND NOT EXISTS (SELECT 1 FROM public."ContractBillImport" row_t WHERE row_t."id" = OLD."businessId"))
         OR (OLD."businessType" = 'contract_negotiation_round' AND NOT EXISTS (SELECT 1 FROM public."ContractNegotiationRound" row_t WHERE row_t."id" = OLD."businessId"))
         OR (OLD."businessType" = 'contract_offline_revision' AND NOT EXISTS (SELECT 1 FROM public."ContractOfflineRevision" row_t WHERE row_t."id" = OLD."businessId"))
         OR (OLD."businessType" = 'contract_generated_document' AND NOT EXISTS (SELECT 1 FROM public."ContractGeneratedDocument" row_t WHERE row_t."id" = OLD."businessId"))
         OR (OLD."businessType" = 'contract_document_difference' AND NOT EXISTS (SELECT 1 FROM public."ContractDocumentDifference" row_t WHERE row_t."id" = OLD."businessId"))
         OR (OLD."businessType" = 'contract_tax_fact_revision' AND NOT EXISTS (SELECT 1 FROM public."ContractTaxFactRevision" row_t WHERE row_t."id" = OLD."businessId"))
       ) THEN
      RETURN OLD;
    END IF;

    RAISE EXCEPTION 'audit_log_immutable_delete' USING ERRCODE = '55000';
  END IF;

  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS "zz_AuditLog_global_immutable" ON public."AuditLog";
CREATE TRIGGER "zz_AuditLog_global_immutable"
  BEFORE UPDATE OR DELETE ON public."AuditLog"
  FOR EACH ROW
  EXECUTE FUNCTION public.zz_audit_log_global_immutable();

DROP TRIGGER IF EXISTS "zz_AuditLog_global_immutable_truncate" ON public."AuditLog";
CREATE TRIGGER "zz_AuditLog_global_immutable_truncate"
  BEFORE TRUNCATE ON public."AuditLog"
  FOR EACH STATEMENT
  EXECUTE FUNCTION public.zz_audit_log_global_immutable();

CREATE OR REPLACE FUNCTION public.zz_approval_action_log_global_immutable()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION 'approval_action_log_truncate_forbidden' USING ERRCODE = '55000';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD."action" = 'approve'
       AND NEW."id" = OLD."id"
       AND NEW."approvalInstanceId" = OLD."approvalInstanceId"
       AND NEW."action" = OLD."action"
       AND NEW."actorUserId" = OLD."actorUserId"
       AND NEW."comment" IS NOT DISTINCT FROM OLD."comment"
       AND NEW."metadata" IS NOT DISTINCT FROM OLD."metadata"
       AND NEW."approvedRoleKey" IS NOT DISTINCT FROM OLD."approvedRoleKey"
       AND NEW."representedUserId" IS NOT DISTINCT FROM OLD."representedUserId"
       AND NEW."createdAt" = OLD."createdAt"
       AND NEW."signatureFileIdSnapshot" IS NULL
       AND NEW."signatureSha256Snapshot" IS NULL
       AND NEW."signatureVersionIdSnapshot" IS NULL
       AND (OLD."metadata"->>'fundReviewCommandKind') IS DISTINCT FROM 'fund_account_balance_review_v1'
       AND NOT EXISTS (
         SELECT 1 FROM public."PaymentExecutionPayerAttestation" pa
          WHERE pa."reauthorizationApprovalActionLogId" = OLD."id"
       )
       AND NOT EXISTS (
         SELECT 1 FROM public."FundExecutionCase" fec
          WHERE fec."finalApprovalActionLogId" = OLD."id"
       )
       AND EXISTS (
         SELECT 1
           FROM public."ApprovalInstance" ai
          WHERE ai."id" = OLD."approvalInstanceId"
            AND ai."businessType" IN ('contract_version', 'general_procurement')
       ) THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'approval_action_log_immutable_update' USING ERRCODE = '55000';
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF (OLD."metadata"->>'fundReviewCommandKind') IS DISTINCT FROM 'fund_account_balance_review_v1'
       AND NOT EXISTS (
         SELECT 1 FROM public."PaymentExecutionPayerAttestation" pa
          WHERE pa."reauthorizationApprovalActionLogId" = OLD."id"
       )
       AND NOT EXISTS (
         SELECT 1 FROM public."FundExecutionCase" fec
          WHERE fec."finalApprovalActionLogId" = OLD."id"
       )
       AND EXISTS (
         SELECT 1
           FROM public."ApprovalInstance" ai
           JOIN public."ContractVersion" v
             ON ai."businessType" = 'contract_version'
            AND ai."businessId" = v."id"
           JOIN public."ContractEndedApplicationPurgeReceipt" r
             ON r."contractVersionId" = v."id"
          WHERE ai."id" = OLD."approvalInstanceId"
            AND r."status" = 'purging'
            AND v."status" IN ('abandoned', 'approval_rejected')
            AND v."effectiveAt" IS NULL
            AND v."changeType" = 'original'
            AND v."versionNo" = 1
            AND v."baseVersionId" IS NULL
            AND v."supersedesVersionId" IS NULL
            AND v."copiedFromContractVersionId" IS NULL
            AND NOT EXISTS (
              SELECT 1 FROM public."ContractVersion" sv
               WHERE sv."contractId" = v."contractId" AND sv."id" <> v."id"
            )
            AND NOT EXISTS (SELECT 1 FROM public."ContractArchiveFile" caf WHERE caf."contractVersionId" = v."id")
            AND NOT EXISTS (SELECT 1 FROM public."ContractFormalFile" cff WHERE cff."contractVersionId" = v."id")
            AND NOT EXISTS (SELECT 1 FROM public."ContractSealTask" cst WHERE cst."contractVersionId" = v."id")
            AND NOT EXISTS (SELECT 1 FROM public."ContractTakeover" ct WHERE ct."contractVersionId" = v."id")
            AND NOT EXISTS (SELECT 1 FROM public."Settlement" s WHERE s."contractVersionId" = v."id")
            AND NOT EXISTS (SELECT 1 FROM public."PaymentRequest" pr WHERE pr."contractVersionId" = v."id")
            AND NOT EXISTS (
              SELECT 1 FROM public."ContractEndedApplicationRetentionHold" h
               WHERE h."contractVersionId" = v."id" AND h."releasedAt" IS NULL
            )
       ) THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'approval_action_log_immutable_delete' USING ERRCODE = '55000';
  END IF;

  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.zz_approval_action_log_clear_signature_state_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  current_write_xid TEXT;
BEGIN
  current_write_xid := pg_catalog.mod(pg_catalog.pg_current_xact_id()::text::numeric, 4294967296::numeric)::text;

  IF NOT EXISTS (
    SELECT 1
      FROM public."ApprovalInstance" ai
     WHERE ai."id" = NEW."approvalInstanceId"
       AND ai."status" IN ('rejected', 'returned', 'withdrawn')
       AND (
         (
           ai."businessType" = 'contract_version'
           AND EXISTS (
             SELECT 1 FROM public."ContractVersion" v
              WHERE v."id" = ai."businessId"
                AND v."status" = 'draft'
                AND v."effectiveAt" IS NULL
           )
         )
         OR (
           ai."businessType" = 'general_procurement'
           AND EXISTS (
             SELECT 1 FROM public."GeneralProcurement" gp
              WHERE gp."id" = ai."businessId"
                AND gp."status" = 'returned'
           )
         )
       )
       AND EXISTS (
         SELECT 1
           FROM public."ApprovalActionLog" terminal_log
          WHERE terminal_log."approvalInstanceId" = NEW."approvalInstanceId"
            AND terminal_log."action" IN ('reject', 'return_to_applicant', 'return', 'withdraw')
            AND terminal_log."xmin"::text = current_write_xid
       )
  ) THEN
    RAISE EXCEPTION 'approval_action_log_signature_clear_state_invalid' USING ERRCODE = '55000';
  END IF;

  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS "zz_ApprovalActionLog_global_immutable" ON public."ApprovalActionLog";
CREATE TRIGGER "zz_ApprovalActionLog_global_immutable"
  BEFORE UPDATE OR DELETE ON public."ApprovalActionLog"
  FOR EACH ROW
  EXECUTE FUNCTION public.zz_approval_action_log_global_immutable();

DROP TRIGGER IF EXISTS "zz_ApprovalActionLog_global_immutable_truncate" ON public."ApprovalActionLog";
CREATE TRIGGER "zz_ApprovalActionLog_global_immutable_truncate"
  BEFORE TRUNCATE ON public."ApprovalActionLog"
  FOR EACH STATEMENT
  EXECUTE FUNCTION public.zz_approval_action_log_global_immutable();

DROP TRIGGER IF EXISTS "zz_ApprovalActionLog_clear_signature_state_guard" ON public."ApprovalActionLog";
CREATE CONSTRAINT TRIGGER "zz_ApprovalActionLog_clear_signature_state_guard"
  AFTER UPDATE ON public."ApprovalActionLog"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION public.zz_approval_action_log_clear_signature_state_guard();

COMMIT;
