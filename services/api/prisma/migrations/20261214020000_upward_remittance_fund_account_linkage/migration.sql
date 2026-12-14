BEGIN;

-- =============================================================================
-- Migration #395: Upward remittance (affiliate_remittance_to_company) 3-state
-- fund-account linkage & OPS-09 correction/reversal fund conservation guards.
-- Strictly preserves jg_file_business_binding_columns() and FileObject triggers.
-- =============================================================================

-- 1. Extend FundAccountBalanceRegistration_transfer_kind_check
ALTER TABLE public."FundAccountBalanceRegistration"
  DROP CONSTRAINT IF EXISTS "FundAccountBalanceRegistration_transfer_kind_check",
  ADD CONSTRAINT "FundAccountBalanceRegistration_transfer_kind_check" CHECK (
    ("kind" = 'opening' AND "transferId" IS NULL AND "approvalInstanceId" IS NULL AND "version" = 1 AND "previousRegistrationId" IS NULL AND "status" = 'confirmed')
    OR ("kind" = 'correction' AND "transferId" IS NULL AND "approvalInstanceId" IS NOT NULL AND "version" > 1 AND "previousRegistrationId" IS NOT NULL AND "status" IN ('pending_review', 'confirmed', 'returned', 'withdrawn'))
    OR ("kind" = 'transfer' AND "transferId" IS NOT NULL AND "approvalInstanceId" IS NULL AND "version" > 1 AND "previousRegistrationId" IS NOT NULL AND "status" = 'confirmed' AND "balanceYuan" IS NOT NULL)
    OR ("kind" IN (
      'advance_receipt',
      'advance_reversal',
      'principal_return',
      'operational_payment',
      'payment_refund',
      'payment_correction',
      'employee_loan_disbursement',
      'employee_loan_repayment',
      'employee_loan_repayment_reversal',
      'cash_return_receipt',
      'cash_return_reversal',
      'offline_backfill_payment',
      'offline_backfill_reversal',
      'non_operating_income_receipt',
      'non_operating_income_reversal',
      'upward_remittance_receipt',
      'upward_remittance_correction',
      'upward_remittance_reversal'
    ) AND "transferId" IS NULL AND "approvalInstanceId" IS NULL AND "version" > 1 AND "previousRegistrationId" IS NOT NULL AND "status" = 'confirmed' AND "balanceYuan" IS NOT NULL)
  );

-- 2. Extend ProjectUpstreamFundFact columns, foreign keys, unique/query indexes
ALTER TABLE public."ProjectUpstreamFundFact"
  ADD COLUMN IF NOT EXISTS "evidenceReference" TEXT,
  ADD COLUMN IF NOT EXISTS "fundOpeningTreatment" TEXT,
  ADD COLUMN IF NOT EXISTS "fundAnchorAsOfDate" TEXT,
  ADD COLUMN IF NOT EXISTS "fundAccountId" TEXT,
  ADD COLUMN IF NOT EXISTS "fundRegistrationId" TEXT,
  ADD COLUMN IF NOT EXISTS "fundSourceBatchId" TEXT,
  ADD COLUMN IF NOT EXISTS "fundBalanceSkippedReason" TEXT;

DO $fk$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conname = 'ProjectUpstreamFundFact_fundAccountId_fkey'
      AND conrelid = 'public."ProjectUpstreamFundFact"'::regclass
  ) THEN
    ALTER TABLE public."ProjectUpstreamFundFact"
      ADD CONSTRAINT "ProjectUpstreamFundFact_fundAccountId_fkey"
      FOREIGN KEY ("fundAccountId")
      REFERENCES public."RegisteredFundAccount"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conname = 'ProjectUpstreamFundFact_fundRegistrationId_fkey'
      AND conrelid = 'public."ProjectUpstreamFundFact"'::regclass
  ) THEN
    ALTER TABLE public."ProjectUpstreamFundFact"
      ADD CONSTRAINT "ProjectUpstreamFundFact_fundRegistrationId_fkey"
      FOREIGN KEY ("fundRegistrationId")
      REFERENCES public."FundAccountBalanceRegistration"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conname = 'ProjectUpstreamFundFact_fundSourceBatchId_fkey'
      AND conrelid = 'public."ProjectUpstreamFundFact"'::regclass
  ) THEN
    ALTER TABLE public."ProjectUpstreamFundFact"
      ADD CONSTRAINT "ProjectUpstreamFundFact_fundSourceBatchId_fkey"
      FOREIGN KEY ("fundSourceBatchId")
      REFERENCES public."FundAccountSourceBatch"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $fk$;

CREATE UNIQUE INDEX IF NOT EXISTS "ProjectUpstreamFundFact_fundRegistrationId_key"
  ON public."ProjectUpstreamFundFact"("fundRegistrationId");

CREATE UNIQUE INDEX IF NOT EXISTS "ProjectUpstreamFundFact_fundSourceBatchId_key"
  ON public."ProjectUpstreamFundFact"("fundSourceBatchId");

CREATE INDEX IF NOT EXISTS "ProjectUpstreamFundFact_fundAccountId_status_occurredAt_idx"
  ON public."ProjectUpstreamFundFact"("fundAccountId", "status", "occurredAt");

-- 3. Safe backfill for existing affiliate_remittance_to_company facts (never touches balances)
ALTER TABLE public."ProjectUpstreamFundFact"
  DISABLE TRIGGER "ProjectUpstreamFundFact_append_only";

UPDATE public."ProjectUpstreamFundFact"
SET "fundOpeningTreatment" = 'included_in_opening'
WHERE "factType" = 'affiliate_remittance_to_company'
  AND "fundOpeningTreatment" IS NULL;

ALTER TABLE public."ProjectUpstreamFundFact"
  ENABLE TRIGGER "ProjectUpstreamFundFact_append_only";

-- 4. Update business check (allow optional evidenceFileId on written affiliate_remittance_to_company)
--    and enforce fund-linkage column invariants.
ALTER TABLE public."ProjectUpstreamFundFact"
  DROP CONSTRAINT IF EXISTS "ProjectUpstreamFundFact_business_check",
  ADD CONSTRAINT "ProjectUpstreamFundFact_business_check" CHECK (
    "amountCents" > 0
    AND "factType" IN (
      'owner_payment_to_affiliate',
      'affiliate_remittance_to_company',
      'affiliate_deduction',
      'unreconciled_receipt_difference'
    )
    AND "entryKind" IN ('original', 'correction', 'reversal', 'reclassification')
    AND "effectDirection" IN ('increase', 'decrease')
    AND "basisType" IN ('written', 'oral')
    AND "status" IN ('pending_confirm', 'confirmed', 'pending_reconciliation')
    AND "documentVersion" >= 1
    AND length("requestFingerprint") = 64
    AND (
      ("entryKind" = 'original' AND "adjustsFactId" IS NULL)
      OR
      ("entryKind" <> 'original' AND "adjustsFactId" IS NOT NULL)
    )
    AND (
      ("factType" = 'affiliate_deduction' AND "deductionCategory" IN (
        'management_fee',
        'tax',
        'deposit',
        'insurance',
        'other'
      ))
      OR
      ("factType" <> 'affiliate_deduction' AND "deductionCategory" IS NULL)
    )
    AND (
      ("basisType" = 'written'
        AND (
          ("evidenceFileId" IS NOT NULL
            AND "fileContentSha256Snapshot" IS NOT NULL
            AND length("fileContentSha256Snapshot") = 64)
          OR
          ("factType" = 'affiliate_remittance_to_company'
            AND "evidenceFileId" IS NULL
            AND "fileContentSha256Snapshot" IS NULL)
        ))
      OR
      ("basisType" = 'oral'
        AND (
          ("evidenceFileId" IS NULL AND "fileContentSha256Snapshot" IS NULL)
          OR
          ("evidenceFileId" IS NOT NULL
            AND "fileContentSha256Snapshot" IS NOT NULL
            AND length("fileContentSha256Snapshot") = 64)
        ))
    )
    AND (
      ("factType" = 'unreconciled_receipt_difference'
        AND "status" = 'pending_reconciliation'
        AND "confirmedByUserId" IS NULL
        AND "confirmedAt" IS NULL
        AND "confirmationActionId" IS NULL
        AND "confirmationSignatureVersionId" IS NULL
        AND "confirmationSignatureFileId" IS NULL
        AND "confirmationSignatureSha256" IS NULL)
      OR
      ("factType" <> 'unreconciled_receipt_difference'
        AND (
          ("status" = 'pending_confirm'
            AND "confirmedByUserId" IS NULL
            AND "confirmedAt" IS NULL
            AND "confirmationActionId" IS NULL
            AND "confirmationSignatureVersionId" IS NULL
            AND "confirmationSignatureFileId" IS NULL
            AND "confirmationSignatureSha256" IS NULL)
          OR
          ("status" = 'confirmed'
            AND "confirmedByUserId" IS NOT NULL
            AND "confirmedAt" IS NOT NULL
            AND "confirmationActionId" IS NOT NULL
            AND "confirmationSignatureVersionId" IS NOT NULL
            AND "confirmationSignatureFileId" IS NOT NULL
            AND length("confirmationSignatureSha256") = 64)
        ))
    )
  ),
  DROP CONSTRAINT IF EXISTS "ProjectUpstreamFundFact_fundOpeningTreatment_check",
  ADD CONSTRAINT "ProjectUpstreamFundFact_fundOpeningTreatment_check" CHECK (
    "fundOpeningTreatment" IS NULL
    OR "fundOpeningTreatment" IN ('post_opening_add', 'included_in_opening')
  ),
  DROP CONSTRAINT IF EXISTS "ProjectUpstreamFundFact_fundAnchorAsOfDate_check",
  ADD CONSTRAINT "ProjectUpstreamFundFact_fundAnchorAsOfDate_check" CHECK (
    "fundAnchorAsOfDate" IS NULL
    OR "fundAnchorAsOfDate" ~ '^\d{4}-\d{2}-\d{2}$'
  ),
  DROP CONSTRAINT IF EXISTS "ProjectUpstreamFundFact_fund_linkage_check",
  ADD CONSTRAINT "ProjectUpstreamFundFact_fund_linkage_check" CHECK (
    (
      "factType" <> 'affiliate_remittance_to_company'
      AND "fundOpeningTreatment" IS NULL
      AND "fundAnchorAsOfDate" IS NULL
      AND "fundAccountId" IS NULL
      AND "fundRegistrationId" IS NULL
      AND "fundSourceBatchId" IS NULL
      AND "fundBalanceSkippedReason" IS NULL
    )
    OR (
      "factType" = 'affiliate_remittance_to_company'
      AND (
        "fundBalanceSkippedReason" IS NULL
        OR (
          length(btrim("fundBalanceSkippedReason")) > 0
          AND "entryKind" IN ('reversal', 'correction')
          AND "fundRegistrationId" IS NULL
          AND "fundSourceBatchId" IS NULL
        )
      )
      AND (
        (
          "fundOpeningTreatment" IS NULL
          AND "fundAnchorAsOfDate" IS NULL
          AND "fundAccountId" IS NULL
          AND "fundRegistrationId" IS NULL
          AND "fundSourceBatchId" IS NULL
          AND "fundBalanceSkippedReason" IS NULL
        )
        OR (
          "fundOpeningTreatment" = 'included_in_opening'
          AND "fundRegistrationId" IS NULL
          AND "fundSourceBatchId" IS NULL
        )
        OR (
          "fundOpeningTreatment" = 'post_opening_add'
          AND (
            "fundBalanceSkippedReason" IS NOT NULL
            OR "fundAccountId" IS NOT NULL
          )
          AND (
            "status" <> 'confirmed'
            OR "fundBalanceSkippedReason" IS NOT NULL
            OR (
              "entryKind" IN ('original', 'correction')
              AND "fundRegistrationId" IS NOT NULL
              AND "fundSourceBatchId" IS NOT NULL
            )
            OR (
              "entryKind" = 'reversal'
              AND "fundSourceBatchId" IS NULL
            )
          )
        )
      )
    )
  );

-- 5. Keep existing append-only immutability guard hardened and lock evidenceReference on pending_confirm transitions
CREATE OR REPLACE FUNCTION public."guard_project_upstream_fund_fact_update"()
RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'upstream fund facts cannot be deleted';
  END IF;

  IF OLD."status" IN ('confirmed', 'pending_reconciliation') THEN
    RAISE EXCEPTION 'confirmed upstream fund facts are append-only';
  END IF;

  IF ROW(
    NEW."projectId", NEW."factType", NEW."entryKind", NEW."adjustsFactId",
    NEW."effectDirection", NEW."occurredAt", NEW."amountCents",
    NEW."counterpartyName", NEW."basisType", NEW."deductionCategory",
    NEW."upstreamSettlementId", NEW."affiliateAssignmentId",
    NEW."affiliateBusinessPartyVersionId", NEW."affiliateNameSnapshot",
    NEW."description", NEW."evidenceFileId", NEW."evidenceReference", NEW."documentVersion",
    NEW."fileContentSha256Snapshot", NEW."idempotencyKey",
    NEW."requestFingerprint",
    NEW."recordedByUserId", NEW."recordedByRoleKey"
  ) IS DISTINCT FROM ROW(
    OLD."projectId", OLD."factType", OLD."entryKind", OLD."adjustsFactId",
    OLD."effectDirection", OLD."occurredAt", OLD."amountCents",
    OLD."counterpartyName", OLD."basisType", OLD."deductionCategory",
    OLD."upstreamSettlementId", OLD."affiliateAssignmentId",
    OLD."affiliateBusinessPartyVersionId", OLD."affiliateNameSnapshot",
    OLD."description", OLD."evidenceFileId", OLD."evidenceReference", OLD."documentVersion",
    OLD."fileContentSha256Snapshot", OLD."idempotencyKey",
    OLD."requestFingerprint",
    OLD."recordedByUserId", OLD."recordedByRoleKey"
  ) THEN
    RAISE EXCEPTION 'upstream fund business facts are immutable';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public."guard_project_upstream_fund_fact_update"() FROM PUBLIC;

-- 6. 3-state China date guard trigger for fund-linked affiliate_remittance_to_company facts
CREATE OR REPLACE FUNCTION public."jg_guard_upward_remittance_3state_date"() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  occurred_on TEXT;
BEGIN
  IF NEW."factType" <> 'affiliate_remittance_to_company'
    OR NEW."fundAccountId" IS NULL
    OR NEW."fundAnchorAsOfDate" IS NULL
    OR NEW."entryKind" NOT IN ('original', 'correction') THEN
    RETURN NEW;
  END IF;

  occurred_on := to_char((NEW."occurredAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD');
  IF NEW."fundOpeningTreatment" = 'post_opening_add' AND occurred_on < NEW."fundAnchorAsOfDate" THEN
    RAISE EXCEPTION 'upward remittance post_opening_add occurred date cannot precede fund anchor asOfDate' USING ERRCODE = '23514';
  END IF;
  IF NEW."fundOpeningTreatment" = 'included_in_opening' AND occurred_on > NEW."fundAnchorAsOfDate" THEN
    RAISE EXCEPTION 'upward remittance included_in_opening occurred date cannot exceed fund anchor asOfDate' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION public."jg_guard_upward_remittance_3state_date"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "ProjectUpstreamFundFact_3state_date_guard" ON public."ProjectUpstreamFundFact";
CREATE TRIGGER "ProjectUpstreamFundFact_3state_date_guard"
  BEFORE INSERT OR UPDATE ON public."ProjectUpstreamFundFact"
  FOR EACH ROW EXECUTE FUNCTION public."jg_guard_upward_remittance_3state_date"();

-- 7. Predecessor guard on FundAccountBalanceRegistration for upward_remittance_* kinds
CREATE OR REPLACE FUNCTION public."jg_upward_remittance_fund_predecessor"() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  account public."RegisteredFundAccount";
  known public."FundAccountBalanceRegistration";
  actor_is_finance_staff BOOLEAN := false;
  actor_is_finance_director BOOLEAN := false;
BEGIN
  IF NEW."kind" NOT IN (
    'upward_remittance_receipt',
    'upward_remittance_correction',
    'upward_remittance_reversal'
  ) THEN
    RETURN NEW;
  END IF;

  SELECT * INTO account
  FROM public."RegisteredFundAccount" a
  WHERE a.id = NEW."accountId"
    AND a.kind = 'company'
    AND a.xmin::text = (txid_current() % 4294967296)::text;

  IF account.id IS NULL
    OR NEW."confirmedByUserId" IS DISTINCT FROM NEW."createdByUserId"
    OR NEW."confirmedAt" IS NULL THEN
    RAISE EXCEPTION 'upward remittance registration requires a locked company fund account' USING ERRCODE = '42501';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public."User" actor
    JOIN public."UserPosition" assignment ON assignment."userId" = actor.id AND assignment."projectId" IS NULL
    JOIN public."Position" position ON position.id = assignment."positionId" AND position.key = 'finance_director'
    WHERE actor.id = NEW."createdByUserId" AND actor."isActive"
  ) INTO actor_is_finance_director;

  SELECT EXISTS (
    SELECT 1
    FROM public."User" actor
    JOIN public."UserPosition" assignment ON assignment."userId" = actor.id AND assignment."projectId" IS NULL
    JOIN public."Position" position ON position.id = assignment."positionId" AND position.key = 'finance_staff'
    WHERE actor.id = NEW."createdByUserId" AND actor."isActive"
  ) INTO actor_is_finance_staff;

  IF NEW."kind" = 'upward_remittance_receipt' AND NOT (actor_is_finance_staff OR actor_is_finance_director) THEN
    RAISE EXCEPTION 'upward remittance receipt requires active finance_staff or finance_director' USING ERRCODE = '42501';
  END IF;
  IF NEW."kind" IN ('upward_remittance_correction', 'upward_remittance_reversal') AND NOT actor_is_finance_director THEN
    RAISE EXCEPTION 'upward remittance correction or reversal requires active finance_director' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO known
  FROM public."FundAccountBalanceRegistration"
  WHERE "accountId" = NEW."accountId" AND "status" = 'confirmed'
  ORDER BY "version" DESC
  LIMIT 1;

  IF known.id IS NULL
    OR known.id IS DISTINCT FROM NEW."previousRegistrationId"
    OR known."balanceYuan" IS NULL
    OR known."coveredExecutionIds" IS DISTINCT FROM NEW."coveredExecutionIds"
    OR known."asOfDate" IS DISTINCT FROM NEW."asOfDate"
    OR NEW."version" <> known."version" + 1
    OR EXISTS (
      SELECT 1 FROM public."FundAccountBalanceRegistration" r
      WHERE r."accountId" = NEW."accountId"
        AND (r."status" = 'pending_review' OR r."version" >= NEW."version")
    ) THEN
    RAISE EXCEPTION 'upward remittance registration requires a current known balance with no pending reconciliation' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION public."jg_upward_remittance_fund_predecessor"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "FundAccountBalanceRegistration_upward_remittance_predecessor" ON public."FundAccountBalanceRegistration";
CREATE TRIGGER "FundAccountBalanceRegistration_upward_remittance_predecessor"
  BEFORE INSERT ON public."FundAccountBalanceRegistration"
  FOR EACH ROW EXECUTE FUNCTION public."jg_upward_remittance_fund_predecessor"();

-- 8. Deferred conservation guard for upward_remittance_receipt
CREATE OR REPLACE FUNCTION public."jg_upward_remittance_receipt_check"() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  registration_id TEXT;
  registered public."FundAccountBalanceRegistration";
  prior public."FundAccountBalanceRegistration";
  fact public."ProjectUpstreamFundFact";
  base_fact public."ProjectUpstreamFundFact";
  expected_yuan NUMERIC(24,4);
BEGIN
  IF TG_TABLE_NAME = 'FundAccountBalanceRegistration' THEN
    IF NEW."kind" <> 'upward_remittance_receipt' THEN
      RETURN NULL;
    END IF;
    registration_id := NEW.id;
  ELSE
    IF NEW."factType" <> 'affiliate_remittance_to_company'
      OR NEW."entryKind" NOT IN ('original', 'correction')
      OR NEW."status" <> 'confirmed'
      OR NEW."fundOpeningTreatment" <> 'post_opening_add'
      OR NEW."fundBalanceSkippedReason" IS NOT NULL THEN
      RETURN NULL;
    END IF;
    IF NEW."fundRegistrationId" IS NULL THEN
      RAISE EXCEPTION 'post_opening_add upward remittance requires fundRegistrationId' USING ERRCODE = '23514';
    END IF;
    SELECT * INTO STRICT registered FROM public."FundAccountBalanceRegistration" WHERE id = NEW."fundRegistrationId";
    IF NEW."entryKind" = 'correction' AND registered."kind" = 'upward_remittance_correction' THEN
      RETURN NULL;
    END IF;
    registration_id := NEW."fundRegistrationId";
  END IF;

  SELECT * INTO STRICT registered FROM public."FundAccountBalanceRegistration" WHERE id = registration_id;
  IF registered."kind" <> 'upward_remittance_receipt' THEN
    RAISE EXCEPTION 'upward remittance receipt requires an upward_remittance_receipt registration' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO STRICT prior FROM public."FundAccountBalanceRegistration" WHERE id = registered."previousRegistrationId";
  SELECT * INTO fact FROM public."ProjectUpstreamFundFact" WHERE "fundRegistrationId" = registration_id;
  IF fact.id IS NULL THEN
    RAISE EXCEPTION 'upward_remittance_receipt registration requires matching confirmed ProjectUpstreamFundFact' USING ERRCODE = '23514';
  END IF;

  expected_yuan := (fact."amountCents"::numeric / 100)::numeric(24,4);
  IF fact."factType" <> 'affiliate_remittance_to_company'
    OR fact."entryKind" NOT IN ('original', 'correction')
    OR fact."effectDirection" <> 'increase'
    OR fact."status" <> 'confirmed'
    OR fact."fundOpeningTreatment" <> 'post_opening_add'
    OR fact."fundBalanceSkippedReason" IS NOT NULL
    OR fact."fundAccountId" IS DISTINCT FROM registered."accountId"
    OR fact."fundSourceBatchId" IS NULL
    OR fact."confirmedByUserId" IS DISTINCT FROM registered."createdByUserId"
    OR fact."evidenceReference" IS NULL OR length(btrim(fact."evidenceReference")) = 0
    OR fact."fundAnchorAsOfDate" IS DISTINCT FROM prior."asOfDate"
    OR registered."asOfDate" IS DISTINCT FROM prior."asOfDate"
    OR to_char((fact."occurredAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD') < prior."asOfDate"
    OR registered."balanceYuan" <> prior."balanceYuan" + expected_yuan
    OR NOT EXISTS (
      SELECT 1 FROM public."RegisteredFundAccount" account
      WHERE account.id = fact."fundAccountId"
        AND account.kind = 'company'
        AND account."companyEntityId" IS NOT DISTINCT FROM fact."companyEntityId"
    )
    OR NOT EXISTS (
      SELECT 1 FROM public."FundAccountSourceBatch" root
      WHERE root.id = fact."fundSourceBatchId"
        AND root."registrationId" = registered.id
        AND root."previousSourceBatchId" IS NULL
        AND root."receivedTransferLineId" IS NULL
        AND root."amountYuan" = expected_yuan
        AND root."sourceStatus" = 'known'
        AND root."sourceName" IS NOT NULL AND length(btrim(root."sourceName")) > 0
        AND root."projectStatus" = 'project'
        AND root."projectId" = fact."projectId"
    ) THEN
    RAISE EXCEPTION 'upward remittance receipt and fund source batch invariants failed' USING ERRCODE = '23514';
  END IF;

  IF fact."entryKind" = 'correction' THEN
    SELECT * INTO STRICT base_fact FROM public."ProjectUpstreamFundFact" WHERE id = fact."adjustsFactId";
    IF base_fact."fundOpeningTreatment" = 'post_opening_add'
      AND base_fact."fundAccountId" IS NOT DISTINCT FROM fact."fundAccountId" THEN
      RAISE EXCEPTION 'same-company post_opening_add correction must use upward_remittance_correction net diff' USING ERRCODE = '23514';
    END IF;
  END IF;

  IF EXISTS (
    (SELECT previous_batch.id, previous_batch."lineNo", previous_batch."amountYuan", previous_batch."sourceStatus", previous_batch."sourceName", previous_batch."projectStatus", previous_batch."projectId"
     FROM public."FundAccountSourceBatch" previous_batch WHERE previous_batch."registrationId" = registered."previousRegistrationId"
     EXCEPT ALL
     SELECT next."previousSourceBatchId", next."lineNo", next."amountYuan", next."sourceStatus", next."sourceName", next."projectStatus", next."projectId"
     FROM public."FundAccountSourceBatch" next WHERE next."registrationId" = registered.id AND next.id <> fact."fundSourceBatchId")
    UNION ALL
    (SELECT next."previousSourceBatchId", next."lineNo", next."amountYuan", next."sourceStatus", next."sourceName", next."projectStatus", next."projectId"
     FROM public."FundAccountSourceBatch" next WHERE next."registrationId" = registered.id AND next.id <> fact."fundSourceBatchId"
     EXCEPT ALL
     SELECT previous_batch.id, previous_batch."lineNo", previous_batch."amountYuan", previous_batch."sourceStatus", previous_batch."sourceName", previous_batch."projectStatus", previous_batch."projectId"
     FROM public."FundAccountSourceBatch" previous_batch WHERE previous_batch."registrationId" = registered."previousRegistrationId")
  ) THEN
    RAISE EXCEPTION 'upward remittance receipt must carry all previous source batches unchanged' USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END $$;

REVOKE ALL ON FUNCTION public."jg_upward_remittance_receipt_check"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "FundAccountBalanceRegistration_upward_remittance_receipt" ON public."FundAccountBalanceRegistration";
CREATE CONSTRAINT TRIGGER "FundAccountBalanceRegistration_upward_remittance_receipt"
  AFTER INSERT ON public."FundAccountBalanceRegistration"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_upward_remittance_receipt_check"();

DROP TRIGGER IF EXISTS "ProjectUpstreamFundFact_upward_remittance_receipt" ON public."ProjectUpstreamFundFact";
CREATE CONSTRAINT TRIGGER "ProjectUpstreamFundFact_upward_remittance_receipt"
  AFTER INSERT OR UPDATE ON public."ProjectUpstreamFundFact"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_upward_remittance_receipt_check"();

-- 9. Deferred conservation & cross-correction guard for upward_remittance_correction
CREATE OR REPLACE FUNCTION public."jg_upward_remittance_correction_check"() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  registration_id TEXT;
  registered public."FundAccountBalanceRegistration";
  prior public."FundAccountBalanceRegistration";
  origin_reg public."FundAccountBalanceRegistration";
  fact public."ProjectUpstreamFundFact";
  base_fact public."ProjectUpstreamFundFact";
  sibling_rev public."ProjectUpstreamFundFact";
  delta_yuan NUMERIC(24,4);
  descendant_id TEXT;
  descendant_count INTEGER;
  descendant_amount NUMERIC(24,4);
  child_batch_id TEXT;
  held_transfer_yuan NUMERIC(24,4);
  legacy_alloc_yuan NUMERIC(24,4);
BEGIN
  IF TG_TABLE_NAME = 'FundAccountBalanceRegistration' THEN
    IF NEW."kind" <> 'upward_remittance_correction' THEN
      RETURN NULL;
    END IF;
    registration_id := NEW.id;
  ELSE
    IF NEW."factType" <> 'affiliate_remittance_to_company'
      OR NEW."entryKind" <> 'correction'
      OR NEW."status" <> 'confirmed' THEN
      RETURN NULL;
    END IF;
    IF NEW."fundBalanceSkippedReason" IS NOT NULL THEN
      WITH RECURSIVE lineage(
        id, "adjustsFactId", "fundOpeningTreatment", "fundAccountId",
        "fundRegistrationId", "fundBalanceSkippedReason", depth, visited
      ) AS (
        SELECT
          b.id, b."adjustsFactId", b."fundOpeningTreatment", b."fundAccountId",
          b."fundRegistrationId", b."fundBalanceSkippedReason", 1, ARRAY[b.id]
        FROM public."ProjectUpstreamFundFact" b
        WHERE b.id = NEW."adjustsFactId"
        UNION ALL
        SELECT
          p.id, p."adjustsFactId", p."fundOpeningTreatment", p."fundAccountId",
          p."fundRegistrationId", p."fundBalanceSkippedReason", l.depth + 1, l.visited || p.id
        FROM lineage l
        JOIN public."ProjectUpstreamFundFact" p ON p.id = l."adjustsFactId"
        WHERE l."fundRegistrationId" IS NULL
          AND l."fundBalanceSkippedReason" IS NOT NULL
          AND l."fundOpeningTreatment" = 'post_opening_add'
          AND p."fundAccountId" IS NOT DISTINCT FROM l."fundAccountId"
          AND l.depth < 64
          AND NOT p.id = ANY(l.visited)
      )
      SELECT * INTO base_fact
      FROM public."ProjectUpstreamFundFact" b
      WHERE b.id = (SELECT l.id FROM lineage l WHERE l."fundRegistrationId" IS NOT NULL LIMIT 1);

      IF base_fact.id IS NULL
        OR base_fact."fundOpeningTreatment" <> 'post_opening_add'
        OR base_fact."fundRegistrationId" IS NULL THEN
        RAISE EXCEPTION 'fundBalanceSkippedReason is only valid when base remittance adjusted fund balance' USING ERRCODE = '23514';
      END IF;
      SELECT * INTO STRICT origin_reg FROM public."FundAccountBalanceRegistration" WHERE id = base_fact."fundRegistrationId";
      IF NOT EXISTS (
        SELECT 1 FROM public."FundAccountBalanceRegistration" corr
        WHERE corr."accountId" = base_fact."fundAccountId"
          AND corr."status" = 'confirmed'
          AND corr."kind" = 'correction'
          AND corr."version" > origin_reg."version"
      ) THEN
        RAISE EXCEPTION 'fundBalanceSkippedReason requires a confirmed balance correction crossing the origin registration' USING ERRCODE = '23514';
      END IF;
      RETURN NULL;
    END IF;
    IF NEW."fundOpeningTreatment" <> 'post_opening_add' THEN
      RETURN NULL;
    END IF;
    SELECT * INTO STRICT registered FROM public."FundAccountBalanceRegistration" WHERE id = NEW."fundRegistrationId";
    IF registered."kind" = 'upward_remittance_receipt' THEN
      RETURN NULL;
    END IF;
    registration_id := NEW."fundRegistrationId";
  END IF;

  SELECT * INTO STRICT registered FROM public."FundAccountBalanceRegistration" WHERE id = registration_id;
  IF registered."kind" <> 'upward_remittance_correction' THEN
    RAISE EXCEPTION 'upward remittance same-company adjustment requires an upward_remittance_correction registration' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO STRICT prior FROM public."FundAccountBalanceRegistration" WHERE id = registered."previousRegistrationId";
  SELECT * INTO fact FROM public."ProjectUpstreamFundFact" WHERE "fundRegistrationId" = registration_id;
  IF fact.id IS NULL THEN
    RAISE EXCEPTION 'upward_remittance_correction registration requires matching ProjectUpstreamFundFact' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO STRICT base_fact FROM public."ProjectUpstreamFundFact" WHERE id = fact."adjustsFactId";
  SELECT * INTO sibling_rev
  FROM public."ProjectUpstreamFundFact" r
  WHERE r."adjustsFactId" = base_fact.id
    AND r."entryKind" = 'reversal'
    AND r."status" = 'confirmed'
  LIMIT 1;

  IF fact."factType" <> 'affiliate_remittance_to_company'
    OR fact."entryKind" <> 'correction'
    OR fact."effectDirection" <> 'increase'
    OR fact."status" <> 'confirmed'
    OR fact."fundOpeningTreatment" <> 'post_opening_add'
    OR fact."fundBalanceSkippedReason" IS NOT NULL
    OR fact."fundAccountId" IS DISTINCT FROM registered."accountId"
    OR fact."fundSourceBatchId" IS NULL
    OR fact."confirmedByUserId" IS DISTINCT FROM registered."createdByUserId"
    OR fact."fundAnchorAsOfDate" IS DISTINCT FROM prior."asOfDate"
    OR registered."asOfDate" IS DISTINCT FROM prior."asOfDate"
    OR to_char((fact."occurredAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD') < prior."asOfDate"
    OR base_fact."factType" <> 'affiliate_remittance_to_company'
    OR base_fact."status" <> 'confirmed'
    OR base_fact."fundOpeningTreatment" <> 'post_opening_add'
    OR base_fact."fundAccountId" IS DISTINCT FROM registered."accountId"
    OR base_fact."fundRegistrationId" IS NULL
    OR base_fact."fundSourceBatchId" IS NULL
    OR sibling_rev.id IS NULL
    OR sibling_rev."effectDirection" <> 'decrease'
    OR sibling_rev."amountCents" <> base_fact."amountCents"
    OR sibling_rev."fundRegistrationId" IS NOT NULL
    OR sibling_rev."fundBalanceSkippedReason" IS NOT NULL THEN
    RAISE EXCEPTION 'upward remittance correction metadata or matching reversal invalid' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO STRICT origin_reg FROM public."FundAccountBalanceRegistration" WHERE id = base_fact."fundRegistrationId";
  IF EXISTS (
    SELECT 1 FROM public."FundAccountBalanceRegistration" corr
    WHERE corr."accountId" = registered."accountId"
      AND corr."status" = 'confirmed'
      AND corr."kind" = 'correction'
      AND corr."version" > origin_reg."version"
  ) THEN
    RAISE EXCEPTION 'post_opening_add upward remittance cannot adjust fund balance after a confirmed balance correction' USING ERRCODE = '23514';
  END IF;

  delta_yuan := ((fact."amountCents" - base_fact."amountCents")::numeric / 100)::numeric(24,4);
  IF registered."balanceYuan" < 0
    OR registered."balanceYuan" <> prior."balanceYuan" + delta_yuan THEN
    RAISE EXCEPTION 'upward remittance correction does not match net balance conservation' USING ERRCODE = '23514';
  END IF;

  WITH RECURSIVE descendants("batchId", visited) AS (
    SELECT base_fact."fundSourceBatchId", ARRAY[base_fact."fundSourceBatchId"]
    UNION ALL
    SELECT child.id, descendants.visited || child.id
    FROM descendants
    JOIN public."FundAccountSourceBatch" child
      ON child."previousSourceBatchId" = descendants."batchId"
    WHERE NOT child.id = ANY(descendants.visited)
  )
  SELECT count(*)::int, min(b.id), min(b."amountYuan")
  INTO descendant_count, descendant_id, descendant_amount
  FROM public."FundAccountSourceBatch" b
  JOIN descendants d ON d."batchId" = b.id
  WHERE b."registrationId" = prior.id;

  IF descendant_count <> 1 OR descendant_id IS NULL THEN
    RAISE EXCEPTION 'upward remittance correction requires unique descendant batch in prior registration' USING ERRCODE = '23514';
  END IF;

  IF delta_yuan < 0 THEN
    IF descendant_amount < -delta_yuan THEN
      RAISE EXCEPTION 'upward remittance source batch has insufficient remaining balance for correction decrease' USING ERRCODE = '23514';
    END IF;

    WITH RECURSIVE lineage("batchId", visited) AS (
      SELECT base_fact."fundSourceBatchId", ARRAY[base_fact."fundSourceBatchId"]
      UNION ALL
      SELECT child.id, lineage.visited || child.id
      FROM lineage
      JOIN public."FundAccountSourceBatch" child
        ON child."previousSourceBatchId" = lineage."batchId"
      WHERE NOT child.id = ANY(lineage.visited)
    )
    SELECT coalesce(sum(line."amountYuan"), 0)
    INTO held_transfer_yuan
    FROM public."RegisteredFundTransferLine" line
    JOIN public."RegisteredFundTransfer" transfer ON transfer.id = line."transferId"
    JOIN lineage l ON l."batchId" = line."sourceBatchId"
    WHERE transfer."sourceAccountId" = registered."accountId"
      AND transfer.status IN ('pending_receipt', 'rejected_held');

    WITH RECURSIVE lineage("batchId", visited) AS (
      SELECT base_fact."fundSourceBatchId", ARRAY[base_fact."fundSourceBatchId"]
      UNION ALL
      SELECT child.id, lineage.visited || child.id
      FROM lineage
      JOIN public."FundAccountSourceBatch" child
        ON child."previousSourceBatchId" = lineage."batchId"
      WHERE NOT child.id = ANY(lineage.visited)
    )
    SELECT coalesce(sum(alloc."amountCents"), 0)::numeric / 100
    INTO legacy_alloc_yuan
    FROM public."RegisteredFundPaymentAllocation" alloc
    JOIN lineage l ON l."batchId" = alloc."sourceBatchId"
    WHERE alloc."accountId" = registered."accountId"
      AND NOT (alloc."executionId" = ANY(coalesce(prior."coveredExecutionIds", ARRAY[]::TEXT[])));

    IF descendant_amount - held_transfer_yuan - legacy_alloc_yuan < -delta_yuan THEN
      RAISE EXCEPTION 'upward remittance source batch is partially consumed by payments or held transfers' USING ERRCODE = '23514';
    END IF;
  END IF;

  SELECT child.id INTO child_batch_id
  FROM public."FundAccountSourceBatch" child
  WHERE child."registrationId" = registered.id
    AND child."previousSourceBatchId" = descendant_id;

  IF child_batch_id IS DISTINCT FROM fact."fundSourceBatchId" THEN
    RAISE EXCEPTION 'upward remittance correction fact fundSourceBatchId must point to updated descendant batch' USING ERRCODE = '23514';
  END IF;

  IF (SELECT count(*) FROM public."FundAccountSourceBatch" b WHERE b."registrationId" = registered.id)
    <> (SELECT count(*) FROM public."FundAccountSourceBatch" b WHERE b."registrationId" = prior.id)
    OR EXISTS (
      SELECT 1 FROM public."FundAccountSourceBatch" parent
      LEFT JOIN LATERAL (
        SELECT count(*) AS matches FROM public."FundAccountSourceBatch" child
        WHERE child."registrationId" = registered.id
          AND child."previousSourceBatchId" = parent.id
          AND child."lineNo" = parent."lineNo"
          AND child."sourceStatus" = parent."sourceStatus"
          AND child."sourceName" IS NOT DISTINCT FROM parent."sourceName"
          AND child."projectStatus" = parent."projectStatus"
          AND child."projectId" IS NOT DISTINCT FROM parent."projectId"
          AND child."amountYuan" = CASE
            WHEN parent.id = descendant_id THEN parent."amountYuan" + delta_yuan
            ELSE parent."amountYuan"
          END
          AND child."amountYuan" >= 0
      ) children ON true
      WHERE parent."registrationId" = prior.id AND children.matches <> 1
    ) THEN
    RAISE EXCEPTION 'upward remittance correction must adjust only its descendant batch and preserve all other batches' USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END $$;

REVOKE ALL ON FUNCTION public."jg_upward_remittance_correction_check"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "FundAccountBalanceRegistration_upward_remittance_correction" ON public."FundAccountBalanceRegistration";
CREATE CONSTRAINT TRIGGER "FundAccountBalanceRegistration_upward_remittance_correction"
  AFTER INSERT ON public."FundAccountBalanceRegistration"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_upward_remittance_correction_check"();

DROP TRIGGER IF EXISTS "ProjectUpstreamFundFact_upward_remittance_correction" ON public."ProjectUpstreamFundFact";
CREATE CONSTRAINT TRIGGER "ProjectUpstreamFundFact_upward_remittance_correction"
  AFTER INSERT OR UPDATE ON public."ProjectUpstreamFundFact"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_upward_remittance_correction_check"();

-- 10. Deferred conservation & cross-correction guard for upward_remittance_reversal
CREATE OR REPLACE FUNCTION public."jg_upward_remittance_reversal_check"() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  registration_id TEXT;
  registered public."FundAccountBalanceRegistration";
  prior public."FundAccountBalanceRegistration";
  origin_reg public."FundAccountBalanceRegistration";
  rev_fact public."ProjectUpstreamFundFact";
  base_fact public."ProjectUpstreamFundFact";
  expected_yuan NUMERIC(24,4);
  descendant_id TEXT;
  descendant_count INTEGER;
  descendant_amount NUMERIC(24,4);
  held_transfer_yuan NUMERIC(24,4);
  legacy_alloc_yuan NUMERIC(24,4);
BEGIN
  IF TG_TABLE_NAME = 'FundAccountBalanceRegistration' THEN
    IF NEW."kind" <> 'upward_remittance_reversal' THEN
      RETURN NULL;
    END IF;
    registration_id := NEW.id;
  ELSE
    IF NEW."factType" <> 'affiliate_remittance_to_company'
      OR NEW."entryKind" <> 'reversal'
      OR NEW."status" <> 'confirmed' THEN
      RETURN NULL;
    END IF;
    IF NEW."fundBalanceSkippedReason" IS NOT NULL THEN
      WITH RECURSIVE lineage(
        id, "adjustsFactId", "fundOpeningTreatment", "fundAccountId",
        "fundRegistrationId", "fundBalanceSkippedReason", depth, visited
      ) AS (
        SELECT
          b.id, b."adjustsFactId", b."fundOpeningTreatment", b."fundAccountId",
          b."fundRegistrationId", b."fundBalanceSkippedReason", 1, ARRAY[b.id]
        FROM public."ProjectUpstreamFundFact" b
        WHERE b.id = NEW."adjustsFactId"
        UNION ALL
        SELECT
          p.id, p."adjustsFactId", p."fundOpeningTreatment", p."fundAccountId",
          p."fundRegistrationId", p."fundBalanceSkippedReason", l.depth + 1, l.visited || p.id
        FROM lineage l
        JOIN public."ProjectUpstreamFundFact" p ON p.id = l."adjustsFactId"
        WHERE l."fundRegistrationId" IS NULL
          AND l."fundBalanceSkippedReason" IS NOT NULL
          AND l."fundOpeningTreatment" = 'post_opening_add'
          AND p."fundAccountId" IS NOT DISTINCT FROM l."fundAccountId"
          AND l.depth < 64
          AND NOT p.id = ANY(l.visited)
      )
      SELECT * INTO base_fact
      FROM public."ProjectUpstreamFundFact" b
      WHERE b.id = (SELECT l.id FROM lineage l WHERE l."fundRegistrationId" IS NOT NULL LIMIT 1);

      IF base_fact.id IS NULL
        OR base_fact."fundOpeningTreatment" <> 'post_opening_add'
        OR base_fact."fundRegistrationId" IS NULL THEN
        RAISE EXCEPTION 'fundBalanceSkippedReason is only valid when base remittance adjusted fund balance' USING ERRCODE = '23514';
      END IF;
      SELECT * INTO STRICT origin_reg FROM public."FundAccountBalanceRegistration" WHERE id = base_fact."fundRegistrationId";
      IF NOT EXISTS (
        SELECT 1 FROM public."FundAccountBalanceRegistration" corr
        WHERE corr."accountId" = base_fact."fundAccountId"
          AND corr."status" = 'confirmed'
          AND corr."kind" = 'correction'
          AND corr."version" > origin_reg."version"
      ) THEN
        RAISE EXCEPTION 'fundBalanceSkippedReason requires a confirmed balance correction crossing the origin registration' USING ERRCODE = '23514';
      END IF;
      RETURN NULL;
    END IF;
    IF NEW."fundOpeningTreatment" = 'included_in_opening' THEN
      SELECT * INTO STRICT base_fact FROM public."ProjectUpstreamFundFact" WHERE id = NEW."adjustsFactId";
      IF base_fact."fundOpeningTreatment" = 'post_opening_add' THEN
        RAISE EXCEPTION 'post_opening_add upward remittance reversal cannot downgrade to included_in_opening' USING ERRCODE = '23514';
      END IF;
      RETURN NULL;
    END IF;
    IF NEW."fundOpeningTreatment" IS NULL THEN
      RETURN NULL;
    END IF;
    IF NEW."fundRegistrationId" IS NULL THEN
      -- Valid only when paired with same-company upward_remittance_correction sibling
      IF NOT EXISTS (
        SELECT 1
        FROM public."ProjectUpstreamFundFact" corr_fact
        JOIN public."FundAccountBalanceRegistration" corr_reg
          ON corr_reg.id = corr_fact."fundRegistrationId"
        WHERE corr_fact."adjustsFactId" = NEW."adjustsFactId"
          AND corr_fact."entryKind" = 'correction'
          AND corr_fact."status" = 'confirmed'
          AND corr_fact."fundAccountId" = NEW."fundAccountId"
          AND corr_reg."kind" = 'upward_remittance_correction'
      ) THEN
        RAISE EXCEPTION 'post_opening_add upward remittance reversal requires upward_remittance_reversal or same-company upward_remittance_correction' USING ERRCODE = '23514';
      END IF;
      RETURN NULL;
    END IF;
    registration_id := NEW."fundRegistrationId";
  END IF;

  SELECT * INTO STRICT registered FROM public."FundAccountBalanceRegistration" WHERE id = registration_id;
  IF registered."kind" <> 'upward_remittance_reversal' THEN
    RAISE EXCEPTION 'upward remittance reversal requires an upward_remittance_reversal registration' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO STRICT prior FROM public."FundAccountBalanceRegistration" WHERE id = registered."previousRegistrationId";
  SELECT * INTO rev_fact FROM public."ProjectUpstreamFundFact" WHERE "fundRegistrationId" = registration_id;
  IF rev_fact.id IS NULL THEN
    RAISE EXCEPTION 'upward_remittance_reversal registration requires matching ProjectUpstreamFundFact' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO STRICT base_fact FROM public."ProjectUpstreamFundFact" WHERE id = rev_fact."adjustsFactId";
  expected_yuan := (base_fact."amountCents"::numeric / 100)::numeric(24,4);

  IF rev_fact."factType" <> 'affiliate_remittance_to_company'
    OR rev_fact."entryKind" <> 'reversal'
    OR rev_fact."effectDirection" <> 'decrease'
    OR rev_fact."status" <> 'confirmed'
    OR rev_fact."fundOpeningTreatment" <> 'post_opening_add'
    OR rev_fact."fundBalanceSkippedReason" IS NOT NULL
    OR rev_fact."fundAccountId" IS DISTINCT FROM registered."accountId"
    OR rev_fact."fundSourceBatchId" IS NOT NULL
    OR rev_fact."confirmedByUserId" IS DISTINCT FROM registered."createdByUserId"
    OR registered."asOfDate" IS DISTINCT FROM prior."asOfDate"
    OR base_fact."factType" <> 'affiliate_remittance_to_company'
    OR base_fact."status" <> 'confirmed'
    OR base_fact."fundOpeningTreatment" <> 'post_opening_add'
    OR base_fact."fundAccountId" IS DISTINCT FROM registered."accountId"
    OR base_fact."fundRegistrationId" IS NULL
    OR base_fact."fundSourceBatchId" IS NULL
    OR rev_fact."amountCents" <> base_fact."amountCents"
    OR registered."balanceYuan" < 0
    OR registered."balanceYuan" <> prior."balanceYuan" - expected_yuan THEN
    RAISE EXCEPTION 'upward remittance reversal does not match balance conservation' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO STRICT origin_reg FROM public."FundAccountBalanceRegistration" WHERE id = base_fact."fundRegistrationId";
  IF EXISTS (
    SELECT 1 FROM public."FundAccountBalanceRegistration" corr
    WHERE corr."accountId" = registered."accountId"
      AND corr."status" = 'confirmed'
      AND corr."kind" = 'correction'
      AND corr."version" > origin_reg."version"
  ) THEN
    RAISE EXCEPTION 'post_opening_add upward remittance cannot be reversed after a confirmed balance correction' USING ERRCODE = '23514';
  END IF;

  WITH RECURSIVE descendants("batchId", visited) AS (
    SELECT base_fact."fundSourceBatchId", ARRAY[base_fact."fundSourceBatchId"]
    UNION ALL
    SELECT child.id, descendants.visited || child.id
    FROM descendants
    JOIN public."FundAccountSourceBatch" child
      ON child."previousSourceBatchId" = descendants."batchId"
    WHERE NOT child.id = ANY(descendants.visited)
  )
  SELECT count(*)::int, min(b.id), min(b."amountYuan")
  INTO descendant_count, descendant_id, descendant_amount
  FROM public."FundAccountSourceBatch" b
  JOIN descendants d ON d."batchId" = b.id
  WHERE b."registrationId" = prior.id;

  IF descendant_count <> 1 OR descendant_id IS NULL OR descendant_amount < expected_yuan THEN
    RAISE EXCEPTION 'upward remittance batch has insufficient remaining balance for reversal' USING ERRCODE = '23514';
  END IF;

  WITH RECURSIVE lineage("batchId", visited) AS (
    SELECT base_fact."fundSourceBatchId", ARRAY[base_fact."fundSourceBatchId"]
    UNION ALL
    SELECT child.id, lineage.visited || child.id
    FROM lineage
    JOIN public."FundAccountSourceBatch" child
      ON child."previousSourceBatchId" = lineage."batchId"
    WHERE NOT child.id = ANY(lineage.visited)
  )
  SELECT coalesce(sum(line."amountYuan"), 0)
  INTO held_transfer_yuan
  FROM public."RegisteredFundTransferLine" line
  JOIN public."RegisteredFundTransfer" transfer ON transfer.id = line."transferId"
  JOIN lineage l ON l."batchId" = line."sourceBatchId"
  WHERE transfer."sourceAccountId" = registered."accountId"
    AND transfer.status IN ('pending_receipt', 'rejected_held');

  WITH RECURSIVE lineage("batchId", visited) AS (
    SELECT base_fact."fundSourceBatchId", ARRAY[base_fact."fundSourceBatchId"]
    UNION ALL
    SELECT child.id, lineage.visited || child.id
    FROM lineage
    JOIN public."FundAccountSourceBatch" child
      ON child."previousSourceBatchId" = lineage."batchId"
    WHERE NOT child.id = ANY(lineage.visited)
  )
  SELECT coalesce(sum(alloc."amountCents"), 0)::numeric / 100
  INTO legacy_alloc_yuan
  FROM public."RegisteredFundPaymentAllocation" alloc
  JOIN lineage l ON l."batchId" = alloc."sourceBatchId"
  WHERE alloc."accountId" = registered."accountId"
    AND NOT (alloc."executionId" = ANY(coalesce(prior."coveredExecutionIds", ARRAY[]::TEXT[])));

  IF descendant_amount - held_transfer_yuan - legacy_alloc_yuan < expected_yuan THEN
    RAISE EXCEPTION 'upward remittance batch is partially consumed by payments or held transfers' USING ERRCODE = '23514';
  END IF;

  IF (SELECT count(*) FROM public."FundAccountSourceBatch" b WHERE b."registrationId" = registered.id)
    <> (SELECT count(*) FROM public."FundAccountSourceBatch" b WHERE b."registrationId" = prior.id)
    OR EXISTS (
      SELECT 1 FROM public."FundAccountSourceBatch" parent
      LEFT JOIN LATERAL (
        SELECT count(*) AS matches FROM public."FundAccountSourceBatch" child
        WHERE child."registrationId" = registered.id
          AND child."previousSourceBatchId" = parent.id
          AND child."lineNo" = parent."lineNo"
          AND child."sourceStatus" = parent."sourceStatus"
          AND child."sourceName" IS NOT DISTINCT FROM parent."sourceName"
          AND child."projectStatus" = parent."projectStatus"
          AND child."projectId" IS NOT DISTINCT FROM parent."projectId"
          AND child."amountYuan" = CASE
            WHEN parent.id = descendant_id THEN parent."amountYuan" - expected_yuan
            ELSE parent."amountYuan"
          END
          AND child."amountYuan" >= 0
      ) children ON true
      WHERE parent."registrationId" = prior.id AND children.matches <> 1
    ) THEN
    RAISE EXCEPTION 'upward remittance reversal must debit only its own descendant batch and preserve all other rows' USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END $$;

REVOKE ALL ON FUNCTION public."jg_upward_remittance_reversal_check"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "FundAccountBalanceRegistration_upward_remittance_reversal" ON public."FundAccountBalanceRegistration";
CREATE CONSTRAINT TRIGGER "FundAccountBalanceRegistration_upward_remittance_reversal"
  AFTER INSERT ON public."FundAccountBalanceRegistration"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_upward_remittance_reversal_check"();

DROP TRIGGER IF EXISTS "ProjectUpstreamFundFact_upward_remittance_reversal" ON public."ProjectUpstreamFundFact";
CREATE CONSTRAINT TRIGGER "ProjectUpstreamFundFact_upward_remittance_reversal"
  AFTER INSERT OR UPDATE ON public."ProjectUpstreamFundFact"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_upward_remittance_reversal_check"();

COMMIT;
