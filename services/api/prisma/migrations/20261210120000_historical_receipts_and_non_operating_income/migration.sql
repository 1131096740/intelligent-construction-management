-- Issue #687 / #688 (Migration #383):
-- 1. Extend FundAccountBalanceRegistration allowed kinds for advance_reversal,
--    non_operating_income_receipt, and non_operating_income_reversal.
-- 2. Upgrade ProjectCashReturnRegistration and RegisteredFundAdvanceReceipt for
--    three-state opening treatment (post_opening_add | included_in_opening),
--    5-state dual-track workflow (pending_review | returned | confirmed | reversed | cancelled),
--    #665 historical outside-contract link compatibility, historicalRepaidYuan tracking,
--    cross-correction reversal guard, company_owned immutability isolation, and principal return guards.
-- 3. Create NonOperatingIncomeRegistration table with full conservation, predecessor,
--    immutability, and dedicated file-binding guards.
-- 4. Upgrade all 4 dedicated fund voucher file guards (jg_efb_*) to cross-check each other
--    without mutating the SHA-256-sealed jg_file_business_binding_columns() or FileObject triggers.
-- 5. Grant least-privilege runtime/backup permissions (never granting UPDATE/DELETE on
--    RegisteredFundCompanyOwnedReceipt, never granting to PUBLIC or WITH GRANT OPTION).

BEGIN;

-- =============================================================================
-- 1. Extend FundAccountBalanceRegistration_transfer_kind_check
-- =============================================================================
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
      'non_operating_income_reversal'
    ) AND "transferId" IS NULL AND "approvalInstanceId" IS NULL AND "version" > 1 AND "previousRegistrationId" IS NOT NULL AND "status" = 'confirmed' AND "balanceYuan" IS NOT NULL)
  );

-- =============================================================================
-- 2. Upgrade ProjectCashReturnRegistration
-- =============================================================================
DROP TRIGGER IF EXISTS "ProjectCashReturnRegistration_immutable" ON public."ProjectCashReturnRegistration";
DROP TRIGGER IF EXISTS "ProjectCashReturnRegistration_reversal_check" ON public."ProjectCashReturnRegistration";

ALTER TABLE public."ProjectCashReturnRegistration"
  ALTER COLUMN "registrationId" DROP NOT NULL,
  ALTER COLUMN "sourceBatchId" DROP NOT NULL,
  ALTER COLUMN "custodianUserId" DROP NOT NULL,
  ADD COLUMN "status" TEXT,
  ADD COLUMN "openingTreatment" TEXT,
  ADD COLUMN "anchorAsOfDate" TEXT,
  ADD COLUMN "revision" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "confirmedAt" TIMESTAMP(3),
  ADD COLUMN "confirmedByUserId" TEXT REFERENCES public."User"("id") ON DELETE RESTRICT,
  ADD COLUMN "reviewNote" TEXT,
  ADD COLUMN "returnedAt" TIMESTAMP(3),
  ADD COLUMN "returnedByUserId" TEXT REFERENCES public."User"("id") ON DELETE RESTRICT,
  ADD COLUMN "returnReason" TEXT,
  ADD COLUMN "cancelledAt" TIMESTAMP(3),
  ADD COLUMN "cancelledByUserId" TEXT REFERENCES public."User"("id") ON DELETE RESTRICT,
  ADD COLUMN "cancelReason" TEXT,
  ADD COLUMN "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- Backfill existing rows strictly as post_opening_add (all pre-#383 rows already incremented balance).
UPDATE public."ProjectCashReturnRegistration" AS target
SET
  "openingTreatment" = 'post_opening_add',
  "status" = CASE WHEN target."reversedAt" IS NOT NULL THEN 'reversed' ELSE 'confirmed' END,
  "anchorAsOfDate" = COALESCE(
    (SELECT reg."asOfDate" FROM public."FundAccountBalanceRegistration" reg WHERE reg."id" = target."registrationId"),
    target."receivedOn"
  ),
  "confirmedAt" = COALESCE(
    (SELECT reg."confirmedAt" FROM public."FundAccountBalanceRegistration" reg WHERE reg."id" = target."registrationId"),
    target."createdAt"
  ),
  "confirmedByUserId" = COALESCE(
    (SELECT reg."confirmedByUserId" FROM public."FundAccountBalanceRegistration" reg WHERE reg."id" = target."registrationId"),
    target."createdByUserId"
  ),
  "updatedAt" = COALESCE(target."reversedAt", target."createdAt")
WHERE target."status" IS NULL
   OR target."openingTreatment" IS NULL
   OR target."anchorAsOfDate" IS NULL;

ALTER TABLE public."ProjectCashReturnRegistration"
  ALTER COLUMN "status" SET NOT NULL,
  ALTER COLUMN "openingTreatment" SET NOT NULL,
  ALTER COLUMN "anchorAsOfDate" SET NOT NULL,
  DROP CONSTRAINT IF EXISTS "ProjectCashReturnRegistration_contract_link_check",
  DROP CONSTRAINT IF EXISTS "ProjectCashReturnRegistration_reversal_tuple_check",
  ADD CONSTRAINT "ProjectCashReturnRegistration_status_check" CHECK (
    "status" IN ('pending_review', 'returned', 'confirmed', 'reversed', 'cancelled')
  ),
  ADD CONSTRAINT "ProjectCashReturnRegistration_openingTreatment_check" CHECK (
    "openingTreatment" IN ('post_opening_add', 'included_in_opening')
  ),
  ADD CONSTRAINT "ProjectCashReturnRegistration_anchorAsOfDate_check" CHECK (
    "anchorAsOfDate" ~ '^\d{4}-\d{2}-\d{2}$'
  ),
  ADD CONSTRAINT "ProjectCashReturnRegistration_revision_check" CHECK ("revision" > 0),
  ADD CONSTRAINT "ProjectCashReturnRegistration_contract_link_check" CHECK (
    ("sourceKind" = 'inside_contract' AND "affiliateContractFactId" IS NULL)
    OR (
      "sourceKind" = 'outside_contract'
      AND NOT ("contractId" IS NOT NULL AND "affiliateContractFactId" IS NOT NULL)
      AND "linkedCompanyEntityId" IS NULL
      AND "linkedCompanyNameSnapshot" IS NULL
    )
    OR (
      "sourceKind" = 'other'
      AND "contractId" IS NULL
      AND "affiliateContractFactId" IS NULL
      AND "linkedCompanyEntityId" IS NULL
      AND "linkedCompanyNameSnapshot" IS NULL
    )
  ),
  ADD CONSTRAINT "ProjectCashReturnRegistration_reversal_tuple_check" CHECK (
    (
      "status" = 'pending_review'
      AND "openingTreatment" = 'included_in_opening'
      AND "registrationId" IS NULL
      AND "sourceBatchId" IS NULL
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
      AND "openingTreatment" = 'included_in_opening'
      AND "registrationId" IS NULL
      AND "sourceBatchId" IS NULL
      AND "confirmedAt" IS NULL
      AND "confirmedByUserId" IS NULL
      AND "returnedAt" IS NOT NULL
      AND "returnedByUserId" IS NOT NULL
      AND "returnReason" IS NOT NULL AND length(btrim("returnReason")) > 0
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
      AND "openingTreatment" = 'included_in_opening'
      AND "registrationId" IS NULL
      AND "sourceBatchId" IS NULL
      AND "confirmedAt" IS NULL
      AND "confirmedByUserId" IS NULL
      AND "cancelledAt" IS NOT NULL
      AND "cancelledByUserId" IS NOT NULL
      AND "cancelReason" IS NOT NULL AND length(btrim("cancelReason")) > 0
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
        ("openingTreatment" = 'post_opening_add' AND "registrationId" IS NOT NULL AND "sourceBatchId" IS NOT NULL AND "custodianUserId" IS NOT NULL)
        OR ("openingTreatment" = 'included_in_opening' AND "registrationId" IS NULL AND "sourceBatchId" IS NULL)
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
      AND "reversalReason" IS NOT NULL AND length(btrim("reversalReason")) > 0
      AND "reversalIdempotencyKey" IS NOT NULL AND length(btrim("reversalIdempotencyKey")) > 0
      AND (
        ("openingTreatment" = 'post_opening_add' AND "registrationId" IS NOT NULL AND "sourceBatchId" IS NOT NULL AND "custodianUserId" IS NOT NULL AND "reversalRegistrationId" IS NOT NULL)
        OR ("openingTreatment" = 'included_in_opening' AND "registrationId" IS NULL AND "sourceBatchId" IS NULL AND "reversalRegistrationId" IS NULL)
      )
    )
  );

CREATE INDEX "ProjectCashReturnRegistration_accountId_status_idx"
  ON public."ProjectCashReturnRegistration"("accountId", "status", "createdAt");

CREATE INDEX "ProjectCashReturnRegistration_status_updatedAt_idx"
  ON public."ProjectCashReturnRegistration"("status", "updatedAt");

-- Three-state date guard on ProjectCashReturnRegistration (applies to all new inserts and date/treatment edits).
CREATE OR REPLACE FUNCTION public."jg_project_cash_return_date_guard"() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW."openingTreatment" = 'post_opening_add' AND NEW."receivedOn" < NEW."anchorAsOfDate" THEN
    RAISE EXCEPTION 'post_opening_add project cash return date cannot precede anchorAsOfDate' USING ERRCODE = '23514';
  END IF;
  IF NEW."openingTreatment" = 'included_in_opening' AND NEW."receivedOn" > NEW."anchorAsOfDate" THEN
    RAISE EXCEPTION 'included_in_opening project cash return date cannot exceed anchorAsOfDate' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION public."jg_project_cash_return_date_guard"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "ProjectCashReturnRegistration_date_guard" ON public."ProjectCashReturnRegistration";
CREATE TRIGGER "ProjectCashReturnRegistration_date_guard"
  BEFORE INSERT OR UPDATE OF "receivedOn", "openingTreatment", "anchorAsOfDate"
  ON public."ProjectCashReturnRegistration"
  FOR EACH ROW EXECUTE FUNCTION public."jg_project_cash_return_date_guard"();

-- Upgrade cash_return predecessor guard:
--   cash_return_receipt  -> active public_cash comprehensive_director custodian ONLY
--   cash_return_reversal -> active public_cash comprehensive_director custodian OR active finance_director
CREATE OR REPLACE FUNCTION public."jg_project_cash_return_predecessor"() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  known public."FundAccountBalanceRegistration";
  actor_is_custodian BOOLEAN := false;
  actor_is_finance_director BOOLEAN := false;
BEGIN
  IF NEW."kind" NOT IN ('cash_return_receipt', 'cash_return_reversal') THEN
    RETURN NEW;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public."RegisteredFundAccount" account
    WHERE account.id = NEW."accountId"
      AND account.kind = 'public_cash'
      AND account."scopeKey" = 'public_cash'
      AND account."companyEntityId" IS NULL
      AND account.xmin::text = (txid_current() % 4294967296)::text
      AND NEW."confirmedByUserId" = NEW."createdByUserId"
  ) THEN
    RAISE EXCEPTION 'project cash return requires locked public_cash account' USING ERRCODE = '42501';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public."PublicCashCustody" custody
    JOIN public."User" keeper ON keeper.id = custody."currentCustodianId" AND keeper."isActive"
    JOIN public."UserPosition" assignment ON assignment."userId" = keeper.id AND assignment."projectId" IS NULL
    JOIN public."Position" position ON position.id = assignment."positionId" AND position.key = 'comprehensive_director'
    WHERE custody."accountId" = NEW."accountId"
      AND keeper.id = NEW."createdByUserId"
  ) INTO actor_is_custodian;

  IF NEW."kind" = 'cash_return_receipt' THEN
    IF NOT actor_is_custodian THEN
      RAISE EXCEPTION 'project cash return receipt requires active comprehensive_director custodian' USING ERRCODE = '42501';
    END IF;
  ELSE
    SELECT EXISTS (
      SELECT 1
      FROM public."User" actor
      JOIN public."UserPosition" assignment ON assignment."userId" = actor.id AND assignment."projectId" IS NULL
      JOIN public."Position" position ON position.id = assignment."positionId" AND position.key = 'finance_director'
      WHERE actor.id = NEW."createdByUserId"
        AND actor."isActive"
    ) INTO actor_is_finance_director;
    IF NOT (actor_is_custodian OR actor_is_finance_director) THEN
      RAISE EXCEPTION 'project cash return reversal requires active custodian or finance_director' USING ERRCODE = '42501';
    END IF;
  END IF;

  SELECT * INTO known
  FROM public."FundAccountBalanceRegistration"
  WHERE "accountId" = NEW."accountId" AND "status" = 'confirmed'
  ORDER BY "version" DESC
  LIMIT 1;
  IF known.id IS DISTINCT FROM NEW."previousRegistrationId"
    OR known."balanceYuan" IS NULL
    OR known."coveredExecutionIds" IS DISTINCT FROM NEW."coveredExecutionIds"
    OR known."asOfDate" IS DISTINCT FROM NEW."asOfDate"
    OR EXISTS (
      SELECT 1 FROM public."FundAccountBalanceRegistration"
      WHERE "accountId" = NEW."accountId"
        AND ("status" = 'pending_review' OR "version" >= NEW."version")
    ) THEN
    RAISE EXCEPTION 'project cash return requires a current known balance with no pending reconciliation' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION public."jg_project_cash_return_predecessor"() FROM PUBLIC;

-- Upgrade deferred conservation guard for cash_return_receipt (early-return when registrationId IS NULL).
CREATE OR REPLACE FUNCTION public."jg_project_cash_return_receipt_check"() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  registration_id TEXT;
  registered public."FundAccountBalanceRegistration";
  prior public."FundAccountBalanceRegistration";
  receipt public."ProjectCashReturnRegistration";
  expected_yuan NUMERIC(24,4);
BEGIN
  IF TG_TABLE_NAME = 'FundAccountBalanceRegistration' THEN
    IF NEW."kind" <> 'cash_return_receipt' THEN
      RETURN NULL;
    END IF;
    registration_id := NEW.id;
  ELSE
    IF NEW."registrationId" IS NULL THEN
      RETURN NULL;
    END IF;
    registration_id := NEW."registrationId";
  END IF;

  SELECT * INTO STRICT registered FROM public."FundAccountBalanceRegistration" WHERE id = registration_id;
  IF registered."kind" <> 'cash_return_receipt' THEN
    IF TG_TABLE_NAME = 'ProjectCashReturnRegistration' THEN
      RAISE EXCEPTION 'project cash return requires its own cash_return_receipt registration' USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
  END IF;

  SELECT * INTO STRICT prior FROM public."FundAccountBalanceRegistration" WHERE id = registered."previousRegistrationId";
  SELECT * INTO receipt FROM public."ProjectCashReturnRegistration" WHERE "registrationId" = registration_id;
  IF receipt.id IS NULL THEN
    RAISE EXCEPTION 'cash_return_receipt registration requires matching ProjectCashReturnRegistration' USING ERRCODE = '23514';
  END IF;

  expected_yuan := (receipt."netCashReceivedCents"::numeric / 100)::numeric(24,4);
  IF receipt."openingTreatment" <> 'post_opening_add'
    OR receipt."status" NOT IN ('confirmed', 'reversed')
    OR receipt."accountId" <> registered."accountId"
    OR receipt."createdByUserId" <> registered."createdByUserId"
    OR receipt."custodianUserId" IS DISTINCT FROM receipt."createdByUserId"
    OR receipt."evidenceReference" <> registered."evidenceReference"
    OR receipt."payloadFingerprint" <> registered."payloadFingerprint"
    OR registered."asOfDate" IS DISTINCT FROM prior."asOfDate"
    OR receipt."anchorAsOfDate" IS DISTINCT FROM prior."asOfDate"
    OR receipt."receivedOn" < prior."asOfDate"
    OR registered."balanceYuan" <> prior."balanceYuan" + expected_yuan
    OR NOT EXISTS (
      SELECT 1 FROM public."FundAccountSourceBatch" root
      WHERE root.id = receipt."sourceBatchId"
        AND root."registrationId" = registered.id
        AND root."previousSourceBatchId" IS NULL
        AND root."receivedTransferLineId" IS NULL
        AND root."amountYuan" = expected_yuan
        AND root."sourceStatus" = 'known'
        AND root."sourceName" IS NOT NULL AND length(btrim(root."sourceName")) > 0
        AND root."projectStatus" = 'project'
        AND root."projectId" = receipt."projectId"
    ) THEN
    RAISE EXCEPTION 'project cash return receipt and public_cash source facts do not match' USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    (SELECT previous_batch.id, previous_batch."lineNo", previous_batch."amountYuan", previous_batch."sourceStatus", previous_batch."sourceName", previous_batch."projectStatus", previous_batch."projectId"
     FROM public."FundAccountSourceBatch" previous_batch WHERE previous_batch."registrationId" = registered."previousRegistrationId"
     EXCEPT ALL
     SELECT next."previousSourceBatchId", next."lineNo", next."amountYuan", next."sourceStatus", next."sourceName", next."projectStatus", next."projectId"
     FROM public."FundAccountSourceBatch" next WHERE next."registrationId" = registered.id AND next.id <> receipt."sourceBatchId")
    UNION ALL
    (SELECT next."previousSourceBatchId", next."lineNo", next."amountYuan", next."sourceStatus", next."sourceName", next."projectStatus", next."projectId"
     FROM public."FundAccountSourceBatch" next WHERE next."registrationId" = registered.id AND next.id <> receipt."sourceBatchId"
     EXCEPT ALL
     SELECT previous_batch.id, previous_batch."lineNo", previous_batch."amountYuan", previous_batch."sourceStatus", previous_batch."sourceName", previous_batch."projectStatus", previous_batch."projectId"
     FROM public."FundAccountSourceBatch" previous_batch WHERE previous_batch."registrationId" = registered."previousRegistrationId")
  ) THEN
    RAISE EXCEPTION 'project cash return receipt must carry all previous source rows unchanged' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;

REVOKE ALL ON FUNCTION public."jg_project_cash_return_receipt_check"() FROM PUBLIC;

-- Upgrade deferred conservation guard for cash_return_reversal:
--   removes createdByUserId lock, enforces cross-correction block, retains 3-part occupancy & 1-to-1 batch debit.
CREATE OR REPLACE FUNCTION public."jg_project_cash_return_reversal_check"() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  registration_id TEXT;
  registered public."FundAccountBalanceRegistration";
  prior public."FundAccountBalanceRegistration";
  origin_reg public."FundAccountBalanceRegistration";
  receipt public."ProjectCashReturnRegistration";
  expected_yuan NUMERIC(24,4);
  descendant_id TEXT;
  descendant_count INTEGER;
  descendant_amount NUMERIC(24,4);
  held_transfer_yuan NUMERIC(24,4);
  legacy_alloc_yuan NUMERIC(24,4);
BEGIN
  IF TG_TABLE_NAME = 'FundAccountBalanceRegistration' THEN
    IF NEW."kind" <> 'cash_return_reversal' THEN
      RETURN NULL;
    END IF;
    registration_id := NEW.id;
  ELSE
    IF NEW."reversalRegistrationId" IS NULL THEN
      RETURN NULL;
    END IF;
    registration_id := NEW."reversalRegistrationId";
  END IF;

  SELECT * INTO STRICT registered FROM public."FundAccountBalanceRegistration" WHERE id = registration_id;
  IF registered."kind" <> 'cash_return_reversal' THEN
    IF TG_TABLE_NAME = 'ProjectCashReturnRegistration' THEN
      RAISE EXCEPTION 'project cash return reversal requires a cash_return_reversal registration' USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
  END IF;

  SELECT * INTO STRICT prior FROM public."FundAccountBalanceRegistration" WHERE id = registered."previousRegistrationId";
  SELECT * INTO receipt FROM public."ProjectCashReturnRegistration" WHERE "reversalRegistrationId" = registration_id;
  IF receipt.id IS NULL THEN
    RAISE EXCEPTION 'cash_return_reversal registration requires matching reversed ProjectCashReturnRegistration' USING ERRCODE = '23514';
  END IF;

  expected_yuan := (receipt."netCashReceivedCents"::numeric / 100)::numeric(24,4);
  IF receipt."status" <> 'reversed'
    OR receipt."openingTreatment" <> 'post_opening_add'
    OR receipt."registrationId" IS NULL
    OR receipt."sourceBatchId" IS NULL
    OR receipt."accountId" <> registered."accountId"
    OR receipt."reversedByUserId" <> registered."createdByUserId"
    OR registered."asOfDate" IS DISTINCT FROM prior."asOfDate"
    OR registered."balanceYuan" < 0
    OR registered."balanceYuan" <> prior."balanceYuan" - expected_yuan THEN
    RAISE EXCEPTION 'project cash return reversal does not match balance conservation' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO STRICT origin_reg FROM public."FundAccountBalanceRegistration" WHERE id = receipt."registrationId";
  IF EXISTS (
    SELECT 1
    FROM public."FundAccountBalanceRegistration" corr
    WHERE corr."accountId" = receipt."accountId"
      AND corr."status" = 'confirmed'
      AND corr."kind" = 'correction'
      AND corr."version" > origin_reg."version"
  ) THEN
    RAISE EXCEPTION 'post_opening_add project cash return cannot be reversed after a confirmed balance correction' USING ERRCODE = '23514';
  END IF;

  WITH RECURSIVE descendants("batchId", visited) AS (
    SELECT receipt."sourceBatchId", ARRAY[receipt."sourceBatchId"]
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
    RAISE EXCEPTION 'project cash return batch has insufficient remaining balance for reversal' USING ERRCODE = '23514';
  END IF;

  WITH RECURSIVE lineage("batchId", visited) AS (
    SELECT receipt."sourceBatchId", ARRAY[receipt."sourceBatchId"]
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
  WHERE transfer."sourceAccountId" = receipt."accountId"
    AND transfer.status IN ('pending_receipt', 'rejected_held');

  WITH RECURSIVE lineage("batchId", visited) AS (
    SELECT receipt."sourceBatchId", ARRAY[receipt."sourceBatchId"]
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
  WHERE alloc."accountId" = receipt."accountId"
    AND NOT (alloc."executionId" = ANY(coalesce(prior."coveredExecutionIds", ARRAY[]::TEXT[])));

  IF descendant_amount - held_transfer_yuan - legacy_alloc_yuan < expected_yuan THEN
    RAISE EXCEPTION 'project cash return batch is partially consumed by payments or held transfers' USING ERRCODE = '23514';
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
    RAISE EXCEPTION 'project cash return reversal must debit only its own source batch and preserve all other rows' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;

REVOKE ALL ON FUNCTION public."jg_project_cash_return_reversal_check"() FROM PUBLIC;

CREATE CONSTRAINT TRIGGER "ProjectCashReturnRegistration_reversal_check"
  AFTER UPDATE OF "reversalRegistrationId", "status" ON public."ProjectCashReturnRegistration"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_project_cash_return_reversal_check"();

-- Upgrade 5-state immutability guard on ProjectCashReturnRegistration.
CREATE OR REPLACE FUNCTION public."jg_project_cash_return_immutable"() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'project cash return registrations cannot be deleted' USING ERRCODE = '23514';
  END IF;
  IF OLD."status" IN ('reversed', 'cancelled') THEN
    RAISE EXCEPTION 'terminal project cash return registration is permanently immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD."status" = 'confirmed' THEN
    IF NEW."status" <> 'reversed' THEN
      RAISE EXCEPTION 'confirmed project cash return registration can only transition to reversed' USING ERRCODE = '23514';
    END IF;
    IF (to_jsonb(NEW) - ARRAY['status', 'reversedAt', 'reversedByUserId', 'reversalReason', 'reversalRegistrationId', 'reversalIdempotencyKey', 'updatedAt'])
      IS DISTINCT FROM
      (to_jsonb(OLD) - ARRAY['status', 'reversedAt', 'reversedByUserId', 'reversalReason', 'reversalRegistrationId', 'reversalIdempotencyKey', 'updatedAt']) THEN
      RAISE EXCEPTION 'confirmed project cash return core facts are immutable during reversal' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD."status" = 'pending_review' THEN
    IF NEW."status" = 'confirmed' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'confirmedAt', 'confirmedByUserId', 'reviewNote', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'confirmedAt', 'confirmedByUserId', 'reviewNote', 'updatedAt']) THEN
        RAISE EXCEPTION 'pending_review project cash return core facts cannot be altered during confirmation' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status" = 'returned' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'returnedAt', 'returnedByUserId', 'returnReason', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'returnedAt', 'returnedByUserId', 'returnReason', 'updatedAt']) THEN
        RAISE EXCEPTION 'pending_review project cash return core facts cannot be altered when returned' USING ERRCODE = '23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'pending_review project cash return can only be confirmed or returned' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD."status" = 'returned' THEN
    IF NEW."status" = 'pending_review' THEN
      IF NEW."revision" <> OLD."revision" + 1
        OR NEW."openingTreatment" <> 'included_in_opening'
        OR NEW."id" <> OLD."id"
        OR NEW."code" <> OLD."code"
        OR NEW."accountId" <> OLD."accountId"
        OR NEW."createdByUserId" <> OLD."createdByUserId"
        OR NEW."idempotencyKey" <> OLD."idempotencyKey" THEN
        RAISE EXCEPTION 'returned project cash return resubmit must increment revision and retain identity' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status" = 'cancelled' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'cancelledAt', 'cancelledByUserId', 'cancelReason', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'cancelledAt', 'cancelledByUserId', 'cancelReason', 'updatedAt']) THEN
        RAISE EXCEPTION 'returned project cash return core facts cannot be altered when cancelled' USING ERRCODE = '23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'returned project cash return can only be resubmitted or cancelled' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION public."jg_project_cash_return_immutable"() FROM PUBLIC;

CREATE TRIGGER "ProjectCashReturnRegistration_immutable"
  BEFORE UPDATE OR DELETE ON public."ProjectCashReturnRegistration"
  FOR EACH ROW EXECUTE FUNCTION public."jg_project_cash_return_immutable"();

-- =============================================================================
-- 3. Upgrade RegisteredFundAdvanceReceipt, RegisteredFundCompanyOwnedReceipt,
--    and RegisteredPrincipalReturnApplication
-- =============================================================================
DROP TRIGGER IF EXISTS "RegisteredFundAdvanceReceipt_immutable" ON public."RegisteredFundAdvanceReceipt";

ALTER TABLE public."RegisteredFundAdvanceReceipt"
  ALTER COLUMN "registrationId" DROP NOT NULL,
  ALTER COLUMN "sourceBatchId" DROP NOT NULL,
  ADD COLUMN "code" TEXT,
  ADD COLUMN "status" TEXT,
  ADD COLUMN "openingTreatment" TEXT,
  ADD COLUMN "anchorAsOfDate" TEXT,
  ADD COLUMN "revision" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "historicalRepaymentStatus" TEXT NOT NULL DEFAULT 'unrepaid',
  ADD COLUMN "historicalRepaidYuan" DECIMAL(24,4) NOT NULL DEFAULT 0,
  ADD COLUMN "evidenceFileId" TEXT UNIQUE REFERENCES public."FileObject"("id") ON DELETE RESTRICT,
  ADD COLUMN "note" TEXT,
  ADD COLUMN "confirmedAt" TIMESTAMP(3),
  ADD COLUMN "confirmedByUserId" TEXT REFERENCES public."User"("id") ON DELETE RESTRICT,
  ADD COLUMN "reviewNote" TEXT,
  ADD COLUMN "returnedAt" TIMESTAMP(3),
  ADD COLUMN "returnedByUserId" TEXT REFERENCES public."User"("id") ON DELETE RESTRICT,
  ADD COLUMN "returnReason" TEXT,
  ADD COLUMN "cancelledAt" TIMESTAMP(3),
  ADD COLUMN "cancelledByUserId" TEXT REFERENCES public."User"("id") ON DELETE RESTRICT,
  ADD COLUMN "cancelReason" TEXT,
  ADD COLUMN "reversedAt" TIMESTAMP(3),
  ADD COLUMN "reversedByUserId" TEXT REFERENCES public."User"("id") ON DELETE RESTRICT,
  ADD COLUMN "reversalReason" TEXT,
  ADD COLUMN "reversalRegistrationId" TEXT UNIQUE REFERENCES public."FundAccountBalanceRegistration"("id") ON DELETE RESTRICT,
  ADD COLUMN "reversalIdempotencyKey" TEXT UNIQUE,
  ADD COLUMN "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- Backfill existing advance receipts strictly as post_opening_add + confirmed + unrepaid + 0.
WITH numbered AS (
  SELECT
    r."id",
    'DZJK-' || replace(r."receivedOn", '-', '') || '-' ||
      lpad((row_number() OVER (PARTITION BY r."receivedOn" ORDER BY r."createdAt" ASC, r."id" ASC))::text, 3, '0') AS generated_code
  FROM public."RegisteredFundAdvanceReceipt" r
  WHERE r."code" IS NULL
)
UPDATE public."RegisteredFundAdvanceReceipt" AS target
SET
  "code" = COALESCE(target."code", numbered.generated_code),
  "openingTreatment" = 'post_opening_add',
  "status" = 'confirmed',
  "historicalRepaymentStatus" = 'unrepaid',
  "historicalRepaidYuan" = 0,
  "anchorAsOfDate" = COALESCE(
    (SELECT reg."asOfDate" FROM public."FundAccountBalanceRegistration" reg WHERE reg."id" = target."registrationId"),
    target."receivedOn"
  ),
  "confirmedAt" = COALESCE(
    (SELECT reg."confirmedAt" FROM public."FundAccountBalanceRegistration" reg WHERE reg."id" = target."registrationId"),
    target."createdAt"
  ),
  "confirmedByUserId" = COALESCE(
    (SELECT reg."confirmedByUserId" FROM public."FundAccountBalanceRegistration" reg WHERE reg."id" = target."registrationId"),
    target."createdByUserId"
  ),
  "updatedAt" = target."createdAt"
FROM numbered
WHERE target."id" = numbered."id";

ALTER TABLE public."RegisteredFundAdvanceReceipt"
  ALTER COLUMN "code" SET NOT NULL,
  ALTER COLUMN "status" SET NOT NULL,
  ALTER COLUMN "openingTreatment" SET NOT NULL,
  ALTER COLUMN "anchorAsOfDate" SET NOT NULL,
  ADD CONSTRAINT "RegisteredFundAdvanceReceipt_code_key" UNIQUE ("code"),
  ADD CONSTRAINT "RegisteredFundAdvanceReceipt_status_check" CHECK (
    "status" IN ('pending_review', 'returned', 'confirmed', 'reversed', 'cancelled')
  ),
  ADD CONSTRAINT "RegisteredFundAdvanceReceipt_openingTreatment_check" CHECK (
    "openingTreatment" IN ('post_opening_add', 'included_in_opening')
  ),
  ADD CONSTRAINT "RegisteredFundAdvanceReceipt_anchorAsOfDate_check" CHECK (
    "anchorAsOfDate" ~ '^\d{4}-\d{2}-\d{2}$'
  ),
  ADD CONSTRAINT "RegisteredFundAdvanceReceipt_revision_check" CHECK ("revision" > 0),
  ADD CONSTRAINT "RegisteredFundAdvanceReceipt_historical_repayment_check" CHECK (
    "historicalRepaymentStatus" IN ('unrepaid', 'partial', 'full')
    AND "historicalRepaidYuan" >= 0
    AND "historicalRepaidYuan" <> 'NaN'::numeric
    AND (
      ("openingTreatment" = 'post_opening_add' AND "historicalRepaymentStatus" = 'unrepaid' AND "historicalRepaidYuan" = 0)
      OR (
        "openingTreatment" = 'included_in_opening' AND (
          ("historicalRepaymentStatus" = 'unrepaid' AND "historicalRepaidYuan" = 0 AND "contributorKind" <> 'unknown')
          OR ("historicalRepaymentStatus" = 'partial' AND "historicalRepaidYuan" > 0 AND "historicalRepaidYuan" < "amountYuan" AND "contributorKind" <> 'unknown')
          OR ("historicalRepaymentStatus" = 'full' AND "historicalRepaidYuan" = "amountYuan")
        )
      )
    )
  ),
  ADD CONSTRAINT "RegisteredFundAdvanceReceipt_state_tuple_check" CHECK (
    (
      "status" = 'pending_review'
      AND "openingTreatment" = 'included_in_opening'
      AND "registrationId" IS NULL
      AND "sourceBatchId" IS NULL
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
      AND "openingTreatment" = 'included_in_opening'
      AND "registrationId" IS NULL
      AND "sourceBatchId" IS NULL
      AND "confirmedAt" IS NULL
      AND "confirmedByUserId" IS NULL
      AND "returnedAt" IS NOT NULL
      AND "returnedByUserId" IS NOT NULL
      AND "returnReason" IS NOT NULL AND length(btrim("returnReason")) > 0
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
      AND "openingTreatment" = 'included_in_opening'
      AND "registrationId" IS NULL
      AND "sourceBatchId" IS NULL
      AND "confirmedAt" IS NULL
      AND "confirmedByUserId" IS NULL
      AND "cancelledAt" IS NOT NULL
      AND "cancelledByUserId" IS NOT NULL
      AND "cancelReason" IS NOT NULL AND length(btrim("cancelReason")) > 0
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
        ("openingTreatment" = 'post_opening_add' AND "registrationId" IS NOT NULL AND "sourceBatchId" IS NOT NULL)
        OR ("openingTreatment" = 'included_in_opening' AND "registrationId" IS NULL AND "sourceBatchId" IS NULL)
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
      AND "reversalReason" IS NOT NULL AND length(btrim("reversalReason")) > 0
      AND "reversalIdempotencyKey" IS NOT NULL AND length(btrim("reversalIdempotencyKey")) > 0
      AND (
        ("openingTreatment" = 'post_opening_add' AND "registrationId" IS NOT NULL AND "sourceBatchId" IS NOT NULL AND "reversalRegistrationId" IS NOT NULL)
        OR ("openingTreatment" = 'included_in_opening' AND "registrationId" IS NULL AND "sourceBatchId" IS NULL AND "reversalRegistrationId" IS NULL)
      )
    )
  );

CREATE INDEX "RegisteredFundAdvanceReceipt_accountId_status_idx"
  ON public."RegisteredFundAdvanceReceipt"("accountId", "status", "createdAt");

CREATE INDEX "RegisteredFundAdvanceReceipt_status_updatedAt_idx"
  ON public."RegisteredFundAdvanceReceipt"("status", "updatedAt");

CREATE INDEX "RegisteredFundAdvanceReceipt_projectId_receivedOn_idx"
  ON public."RegisteredFundAdvanceReceipt"("projectId", "receivedOn");

-- Three-state date guard on RegisteredFundAdvanceReceipt.
CREATE OR REPLACE FUNCTION public."jg_registered_fund_advance_date_guard"() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW."openingTreatment" = 'post_opening_add' AND NEW."receivedOn" < NEW."anchorAsOfDate" THEN
    RAISE EXCEPTION 'post_opening_add advance receipt date cannot precede anchorAsOfDate' USING ERRCODE = '23514';
  END IF;
  IF NEW."openingTreatment" = 'included_in_opening' AND NEW."receivedOn" > NEW."anchorAsOfDate" THEN
    RAISE EXCEPTION 'included_in_opening advance receipt date cannot exceed anchorAsOfDate' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION public."jg_registered_fund_advance_date_guard"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "RegisteredFundAdvanceReceipt_date_guard" ON public."RegisteredFundAdvanceReceipt";
CREATE TRIGGER "RegisteredFundAdvanceReceipt_date_guard"
  BEFORE INSERT OR UPDATE OF "receivedOn", "openingTreatment", "anchorAsOfDate"
  ON public."RegisteredFundAdvanceReceipt"
  FOR EACH ROW EXECUTE FUNCTION public."jg_registered_fund_advance_date_guard"();

-- Upgrade advance predecessor guard for both advance_receipt and advance_reversal.
CREATE OR REPLACE FUNCTION public."jg_registered_fund_advance_predecessor"() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  account public."RegisteredFundAccount";
  known public."FundAccountBalanceRegistration";
  has_custody BOOLEAN := false;
  actor_is_custodian BOOLEAN := false;
  actor_is_comprehensive BOOLEAN := false;
  actor_is_finance_staff BOOLEAN := false;
  actor_is_finance_director BOOLEAN := false;
BEGIN
  IF NEW."kind" NOT IN ('advance_receipt', 'advance_reversal') THEN
    RETURN NEW;
  END IF;

  SELECT * INTO account
  FROM public."RegisteredFundAccount" a
  WHERE a.id = NEW."accountId"
    AND a.xmin::text = (txid_current() % 4294967296)::text;

  IF account.id IS NULL OR NEW."confirmedByUserId" IS DISTINCT FROM NEW."createdByUserId" THEN
    RAISE EXCEPTION 'advance receipt or reversal requires a locked registered account write revision' USING ERRCODE = '42501';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public."User" actor
    JOIN public."UserPosition" assignment ON assignment."userId" = actor.id AND assignment."projectId" IS NULL
    JOIN public."Position" position ON position.id = assignment."positionId" AND position.key = 'finance_director'
    WHERE actor.id = NEW."createdByUserId" AND actor."isActive"
  ) INTO actor_is_finance_director;

  IF account.kind = 'public_cash' THEN
    SELECT EXISTS (
      SELECT 1 FROM public."PublicCashCustody" c WHERE c."accountId" = account.id
    ) INTO has_custody;

    SELECT EXISTS (
      SELECT 1
      FROM public."User" actor
      JOIN public."UserPosition" assignment ON assignment."userId" = actor.id AND assignment."projectId" IS NULL
      JOIN public."Position" position ON position.id = assignment."positionId" AND position.key = 'comprehensive_director'
      WHERE actor.id = NEW."createdByUserId" AND actor."isActive"
    ) INTO actor_is_comprehensive;

    IF has_custody THEN
      SELECT EXISTS (
        SELECT 1
        FROM public."PublicCashCustody" custody
        JOIN public."User" keeper ON keeper.id = custody."currentCustodianId" AND keeper."isActive"
        WHERE custody."accountId" = account.id
          AND keeper.id = NEW."createdByUserId"
          AND actor_is_comprehensive
      ) INTO actor_is_custodian;
    ELSE
      actor_is_custodian := actor_is_comprehensive;
    END IF;

    IF NEW."kind" = 'advance_receipt' AND NOT actor_is_custodian THEN
      RAISE EXCEPTION 'public_cash advance receipt requires active comprehensive_director custodian' USING ERRCODE = '42501';
    END IF;
    IF NEW."kind" = 'advance_reversal' AND NOT (actor_is_custodian OR actor_is_finance_director) THEN
      RAISE EXCEPTION 'public_cash advance reversal requires active custodian or finance_director' USING ERRCODE = '42501';
    END IF;
  ELSE
    SELECT EXISTS (
      SELECT 1
      FROM public."User" actor
      JOIN public."UserPosition" assignment ON assignment."userId" = actor.id AND assignment."projectId" IS NULL
      JOIN public."Position" position ON position.id = assignment."positionId" AND position.key = 'finance_staff'
      WHERE actor.id = NEW."createdByUserId" AND actor."isActive"
    ) INTO actor_is_finance_staff;

    IF NEW."kind" = 'advance_receipt' AND NOT (actor_is_finance_staff OR actor_is_finance_director) THEN
      RAISE EXCEPTION 'company account advance receipt requires active finance_staff or finance_director' USING ERRCODE = '42501';
    END IF;
    IF NEW."kind" = 'advance_reversal' AND NOT actor_is_finance_director THEN
      RAISE EXCEPTION 'company account advance reversal requires active finance_director' USING ERRCODE = '42501';
    END IF;
  END IF;

  SELECT * INTO known
  FROM public."FundAccountBalanceRegistration"
  WHERE "accountId" = NEW."accountId" AND "status" = 'confirmed'
  ORDER BY "version" DESC
  LIMIT 1;
  IF known.id IS DISTINCT FROM NEW."previousRegistrationId"
    OR known."balanceYuan" IS NULL
    OR known."coveredExecutionIds" IS DISTINCT FROM NEW."coveredExecutionIds"
    OR known."asOfDate" IS DISTINCT FROM NEW."asOfDate"
    OR EXISTS (
      SELECT 1 FROM public."FundAccountBalanceRegistration"
      WHERE "accountId" = NEW."accountId"
        AND ("status" = 'pending_review' OR "version" >= NEW."version")
    ) THEN
    RAISE EXCEPTION 'advance receipt or reversal requires a current known balance with no pending reconciliation' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION public."jg_registered_fund_advance_predecessor"() FROM PUBLIC;

-- Upgrade deferred conservation guard for advance_receipt (early-return when registrationId IS NULL,
-- preserves projectStatus = 'pending' for company_owned and projectless ordinary advances).
CREATE OR REPLACE FUNCTION public."jg_registered_fund_advance_receipt_check"() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  registration_id TEXT;
  registered public."FundAccountBalanceRegistration";
  prior public."FundAccountBalanceRegistration";
  receipt public."RegisteredFundAdvanceReceipt";
BEGIN
  IF TG_TABLE_NAME = 'FundAccountBalanceRegistration' THEN
    IF NEW."kind" <> 'advance_receipt' THEN
      RETURN NULL;
    END IF;
    registration_id := NEW.id;
  ELSE
    IF NEW."registrationId" IS NULL THEN
      RETURN NULL;
    END IF;
    registration_id := NEW."registrationId";
  END IF;

  SELECT * INTO STRICT registered FROM public."FundAccountBalanceRegistration" WHERE id = registration_id;
  IF registered."kind" <> 'advance_receipt' THEN
    IF TG_TABLE_NAME = 'RegisteredFundAdvanceReceipt' THEN
      RAISE EXCEPTION 'advance receipt requires its own registration' USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
  END IF;

  SELECT * INTO STRICT prior FROM public."FundAccountBalanceRegistration" WHERE id = registered."previousRegistrationId";
  SELECT * INTO receipt FROM public."RegisteredFundAdvanceReceipt" WHERE "registrationId" = registration_id;
  IF receipt.id IS NULL
    OR receipt."openingTreatment" <> 'post_opening_add'
    OR receipt."status" NOT IN ('confirmed', 'reversed')
    OR receipt."historicalRepaymentStatus" <> 'unrepaid'
    OR receipt."historicalRepaidYuan" <> 0
    OR receipt."accountId" <> registered."accountId"
    OR receipt."createdByUserId" <> registered."createdByUserId"
    OR receipt."createdByUserId" IS DISTINCT FROM registered."confirmedByUserId"
    OR receipt."evidenceReference" <> registered."evidenceReference"
    OR receipt."payloadFingerprint" <> registered."payloadFingerprint"
    OR registered."asOfDate" IS DISTINCT FROM prior."asOfDate"
    OR receipt."anchorAsOfDate" IS DISTINCT FROM prior."asOfDate"
    OR receipt."receivedOn" < prior."asOfDate"
    OR registered."balanceYuan" <> prior."balanceYuan" + receipt."amountYuan"
    OR NOT EXISTS (
      SELECT 1 FROM public."RegisteredFundAccount" account
      WHERE account.id = receipt."accountId"
        AND (
          (account.kind = 'public_cash' AND receipt."custodianUserId" = receipt."createdByUserId")
          OR (account.kind = 'company' AND receipt."custodianUserId" IS NULL)
        )
    )
    OR NOT EXISTS (
      SELECT 1 FROM public."FundAccountSourceBatch" root
      WHERE root.id = receipt."sourceBatchId"
        AND root."registrationId" = registered.id
        AND root."previousSourceBatchId" IS NULL
        AND root."receivedTransferLineId" IS NULL
        AND root."amountYuan" = receipt."amountYuan"
        AND root."sourceName" IS NOT DISTINCT FROM receipt."contributorNameSnapshot"
        AND root."sourceStatus" = CASE WHEN receipt."contributorKind" = 'unknown' THEN 'pending' ELSE 'known' END
        AND root."projectId" IS NOT DISTINCT FROM receipt."projectId"
        AND root."projectStatus" = CASE WHEN receipt."projectId" IS NULL THEN 'pending' ELSE 'project' END
    ) THEN
    RAISE EXCEPTION 'advance receipt and root source facts do not match' USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    (SELECT previous_batch.id, previous_batch."lineNo", previous_batch."amountYuan", previous_batch."sourceStatus", previous_batch."sourceName", previous_batch."projectStatus", previous_batch."projectId"
     FROM public."FundAccountSourceBatch" previous_batch WHERE previous_batch."registrationId" = registered."previousRegistrationId"
     EXCEPT ALL
     SELECT next."previousSourceBatchId", next."lineNo", next."amountYuan", next."sourceStatus", next."sourceName", next."projectStatus", next."projectId"
     FROM public."FundAccountSourceBatch" next WHERE next."registrationId" = registered.id AND next.id <> receipt."sourceBatchId")
    UNION ALL
    (SELECT next."previousSourceBatchId", next."lineNo", next."amountYuan", next."sourceStatus", next."sourceName", next."projectStatus", next."projectId"
     FROM public."FundAccountSourceBatch" next WHERE next."registrationId" = registered.id AND next.id <> receipt."sourceBatchId"
     EXCEPT ALL
     SELECT previous_batch.id, previous_batch."lineNo", previous_batch."amountYuan", previous_batch."sourceStatus", previous_batch."sourceName", previous_batch."projectStatus", previous_batch."projectId"
     FROM public."FundAccountSourceBatch" previous_batch WHERE previous_batch."registrationId" = registered."previousRegistrationId")
  ) THEN
    RAISE EXCEPTION 'advance receipt must carry all previous source rows unchanged' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;

REVOKE ALL ON FUNCTION public."jg_registered_fund_advance_receipt_check"() FROM PUBLIC;

-- Deferred conservation & principal-return exclusion guard for advance_reversal.
CREATE OR REPLACE FUNCTION public."jg_registered_fund_advance_reversal_check"() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  registration_id TEXT;
  registered public."FundAccountBalanceRegistration";
  prior public."FundAccountBalanceRegistration";
  origin_reg public."FundAccountBalanceRegistration";
  receipt public."RegisteredFundAdvanceReceipt";
  descendant_id TEXT;
  descendant_count INTEGER;
  descendant_amount NUMERIC(24,4);
  held_transfer_yuan NUMERIC(24,4);
  legacy_alloc_yuan NUMERIC(24,4);
BEGIN
  IF TG_TABLE_NAME = 'FundAccountBalanceRegistration' THEN
    IF NEW."kind" <> 'advance_reversal' THEN
      RETURN NULL;
    END IF;
    registration_id := NEW.id;
  ELSE
    IF NEW."status" = 'reversed' THEN
      IF EXISTS (
        SELECT 1 FROM public."RegisteredFundCompanyOwnedReceipt" owned WHERE owned."receiptId" = NEW.id
      ) THEN
        RAISE EXCEPTION 'company-owned fund receipt cannot be reversed' USING ERRCODE = '23514';
      END IF;
      IF EXISTS (
        SELECT 1 FROM public."RegisteredPrincipalReturnApplication" app
        WHERE app."sourceKind" = 'advance_receipt'
          AND app."sourceId" = NEW.id
          AND app."status" NOT IN ('rejected', 'withdrawn')
      ) THEN
        RAISE EXCEPTION 'advance receipt with active or paid principal return application cannot be reversed' USING ERRCODE = '23514';
      END IF;
    END IF;
    IF NEW."reversalRegistrationId" IS NULL THEN
      RETURN NULL;
    END IF;
    registration_id := NEW."reversalRegistrationId";
  END IF;

  SELECT * INTO STRICT registered FROM public."FundAccountBalanceRegistration" WHERE id = registration_id;
  IF registered."kind" <> 'advance_reversal' THEN
    IF TG_TABLE_NAME = 'RegisteredFundAdvanceReceipt' THEN
      RAISE EXCEPTION 'advance receipt reversal requires an advance_reversal registration' USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
  END IF;

  SELECT * INTO STRICT prior FROM public."FundAccountBalanceRegistration" WHERE id = registered."previousRegistrationId";
  SELECT * INTO receipt FROM public."RegisteredFundAdvanceReceipt" WHERE "reversalRegistrationId" = registration_id;
  IF receipt.id IS NULL THEN
    RAISE EXCEPTION 'advance_reversal registration requires matching reversed RegisteredFundAdvanceReceipt' USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public."RegisteredFundCompanyOwnedReceipt" owned WHERE owned."receiptId" = receipt.id
  ) THEN
    RAISE EXCEPTION 'company-owned fund receipt cannot be reversed' USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public."RegisteredPrincipalReturnApplication" app
    WHERE app."sourceKind" = 'advance_receipt'
      AND app."sourceId" = receipt.id
      AND app."status" NOT IN ('rejected', 'withdrawn')
  ) THEN
    RAISE EXCEPTION 'advance receipt with active or paid principal return application cannot be reversed' USING ERRCODE = '23514';
  END IF;

  IF receipt."status" <> 'reversed'
    OR receipt."openingTreatment" <> 'post_opening_add'
    OR receipt."registrationId" IS NULL
    OR receipt."sourceBatchId" IS NULL
    OR receipt."accountId" <> registered."accountId"
    OR receipt."reversedByUserId" <> registered."createdByUserId"
    OR registered."asOfDate" IS DISTINCT FROM prior."asOfDate"
    OR registered."balanceYuan" < 0
    OR registered."balanceYuan" <> prior."balanceYuan" - receipt."amountYuan" THEN
    RAISE EXCEPTION 'advance receipt reversal does not match balance conservation' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO STRICT origin_reg FROM public."FundAccountBalanceRegistration" WHERE id = receipt."registrationId";
  IF EXISTS (
    SELECT 1
    FROM public."FundAccountBalanceRegistration" corr
    WHERE corr."accountId" = receipt."accountId"
      AND corr."status" = 'confirmed'
      AND corr."kind" = 'correction'
      AND corr."version" > origin_reg."version"
  ) THEN
    RAISE EXCEPTION 'post_opening_add advance receipt cannot be reversed after a confirmed balance correction' USING ERRCODE = '23514';
  END IF;

  WITH RECURSIVE descendants("batchId", visited) AS (
    SELECT receipt."sourceBatchId", ARRAY[receipt."sourceBatchId"]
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

  IF descendant_count <> 1 OR descendant_id IS NULL OR descendant_amount < receipt."amountYuan" THEN
    RAISE EXCEPTION 'advance receipt batch has insufficient remaining balance for reversal' USING ERRCODE = '23514';
  END IF;

  WITH RECURSIVE lineage("batchId", visited) AS (
    SELECT receipt."sourceBatchId", ARRAY[receipt."sourceBatchId"]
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
  WHERE transfer."sourceAccountId" = receipt."accountId"
    AND transfer.status IN ('pending_receipt', 'rejected_held');

  WITH RECURSIVE lineage("batchId", visited) AS (
    SELECT receipt."sourceBatchId", ARRAY[receipt."sourceBatchId"]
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
  WHERE alloc."accountId" = receipt."accountId"
    AND NOT (alloc."executionId" = ANY(coalesce(prior."coveredExecutionIds", ARRAY[]::TEXT[])));

  IF descendant_amount - held_transfer_yuan - legacy_alloc_yuan < receipt."amountYuan" THEN
    RAISE EXCEPTION 'advance receipt batch is partially consumed by payments or held transfers' USING ERRCODE = '23514';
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
            WHEN parent.id = descendant_id THEN parent."amountYuan" - receipt."amountYuan"
            ELSE parent."amountYuan"
          END
          AND child."amountYuan" >= 0
      ) children ON true
      WHERE parent."registrationId" = prior.id AND children.matches <> 1
    ) THEN
    RAISE EXCEPTION 'advance receipt reversal must debit only its own source batch and preserve all other rows' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;

REVOKE ALL ON FUNCTION public."jg_registered_fund_advance_reversal_check"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "FundAccountBalanceRegistration_advance_reversal" ON public."FundAccountBalanceRegistration";
CREATE CONSTRAINT TRIGGER "FundAccountBalanceRegistration_advance_reversal"
  AFTER INSERT ON public."FundAccountBalanceRegistration"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_registered_fund_advance_reversal_check"();

DROP TRIGGER IF EXISTS "RegisteredFundAdvanceReceipt_reversal_check" ON public."RegisteredFundAdvanceReceipt";
CREATE CONSTRAINT TRIGGER "RegisteredFundAdvanceReceipt_reversal_check"
  AFTER UPDATE OF "reversalRegistrationId", "status" ON public."RegisteredFundAdvanceReceipt"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_registered_fund_advance_reversal_check"();

-- Dedicated 5-state immutability guard on RegisteredFundAdvanceReceipt with hard company_owned lock.
CREATE OR REPLACE FUNCTION public."jg_registered_fund_advance_immutable"() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'advance receipts cannot be deleted' USING ERRCODE = '23514';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public."RegisteredFundCompanyOwnedReceipt" owned
    WHERE owned."receiptId" = OLD.id
  ) THEN
    RAISE EXCEPTION 'company-owned fund receipts are permanently immutable and cannot be modified or reversed' USING ERRCODE = '23514';
  END IF;
  IF OLD."status" IN ('reversed', 'cancelled') THEN
    RAISE EXCEPTION 'terminal advance receipt is permanently immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD."status" = 'confirmed' THEN
    IF NEW."status" <> 'reversed' THEN
      RAISE EXCEPTION 'confirmed advance receipt can only transition to reversed' USING ERRCODE = '23514';
    END IF;
    IF (to_jsonb(NEW) - ARRAY['status', 'reversedAt', 'reversedByUserId', 'reversalReason', 'reversalRegistrationId', 'reversalIdempotencyKey', 'updatedAt'])
      IS DISTINCT FROM
      (to_jsonb(OLD) - ARRAY['status', 'reversedAt', 'reversedByUserId', 'reversalReason', 'reversalRegistrationId', 'reversalIdempotencyKey', 'updatedAt']) THEN
      RAISE EXCEPTION 'confirmed advance receipt core facts are immutable during reversal' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD."status" = 'pending_review' THEN
    IF NEW."status" = 'confirmed' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'confirmedAt', 'confirmedByUserId', 'reviewNote', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'confirmedAt', 'confirmedByUserId', 'reviewNote', 'updatedAt']) THEN
        RAISE EXCEPTION 'pending_review advance receipt core facts cannot be altered during confirmation' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status" = 'returned' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'returnedAt', 'returnedByUserId', 'returnReason', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'returnedAt', 'returnedByUserId', 'returnReason', 'updatedAt']) THEN
        RAISE EXCEPTION 'pending_review advance receipt core facts cannot be altered when returned' USING ERRCODE = '23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'pending_review advance receipt can only be confirmed or returned' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD."status" = 'returned' THEN
    IF NEW."status" = 'pending_review' THEN
      IF NEW."revision" <> OLD."revision" + 1
        OR NEW."openingTreatment" <> 'included_in_opening'
        OR NEW."id" <> OLD."id"
        OR NEW."code" <> OLD."code"
        OR NEW."createdByUserId" <> OLD."createdByUserId"
        OR NEW."idempotencyKey" <> OLD."idempotencyKey" THEN
        RAISE EXCEPTION 'returned advance receipt resubmit must increment revision and retain identity' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status" = 'cancelled' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'cancelledAt', 'cancelledByUserId', 'cancelReason', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'cancelledAt', 'cancelledByUserId', 'cancelReason', 'updatedAt']) THEN
        RAISE EXCEPTION 'returned advance receipt core facts cannot be altered when cancelled' USING ERRCODE = '23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'returned advance receipt can only be resubmitted or cancelled' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION public."jg_registered_fund_advance_immutable"() FROM PUBLIC;

CREATE TRIGGER "RegisteredFundAdvanceReceipt_immutable"
  BEFORE UPDATE OR DELETE ON public."RegisteredFundAdvanceReceipt"
  FOR EACH ROW EXECUTE FUNCTION public."jg_registered_fund_advance_immutable"();

-- Harden RegisteredFundCompanyOwnedReceipt_bank to enforce post_opening_add + confirmed + unrepaid + 0.
CREATE OR REPLACE FUNCTION public."jg_registered_fund_company_owned_receipt"() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE observation public."VerifiedBankTransactionObservation";
BEGIN
 SELECT * INTO STRICT observation FROM public."VerifiedBankTransactionObservation"
 WHERE id = NEW."observationId" FOR UPDATE;
 IF NOT EXISTS (
  SELECT 1 FROM public."RegisteredFundAdvanceReceipt" receipt
  JOIN public."RegisteredFundAccount" account ON account.id = receipt."accountId"
  JOIN public."ContractBankVerificationRequest" bank ON bank.id = observation."transactionSourceId"
  WHERE receipt.id = NEW."receiptId" AND receipt.xmin::text = (txid_current() % 4294967296)::text
   AND receipt."openingTreatment" = 'post_opening_add'
   AND receipt."status" = 'confirmed'
   AND receipt."historicalRepaymentStatus" = 'unrepaid'
   AND receipt."historicalRepaidYuan" = 0
   AND receipt."reversedAt" IS NULL
   AND receipt."projectId" IS NULL AND receipt."contributorKind" = 'company'
   AND account.kind = 'company' AND account."companyEntityId" = NEW."companyId"
   AND receipt."contributorId" = NEW."companyId" AND observation."holderCompanyEntityId" = NEW."companyId"
   AND observation.direction = 'inflow' AND observation."currencyCode" = 'CNY'
   AND observation."amountCents" = receipt."amountYuan" * 100
   AND (observation."occurredAt" + interval '8 hours')::date::text = receipt."receivedOn"
   AND observation."transactionSourceType" = 'contract_bank_verification'
   AND bank.status = 'confirmed' AND bank."projectId" IS NULL AND bank."observationId" = observation.id
   AND bank."companyEntityId" = NEW."companyId"
   AND bank."confirmedByUserId" IS NOT NULL AND bank."confirmedByUserId" <> bank."recordedByUserId"
   AND EXISTS (SELECT 1 FROM public."UserPosition" assignment JOIN public."Position" position ON position.id = assignment."positionId"
    WHERE assignment."userId" = receipt."createdByUserId" AND assignment."projectId" IS NULL AND position.key = 'finance_director')
 ) OR EXISTS (SELECT 1 FROM public."CompanyTransferBankClaim" WHERE "observationId" = observation.id)
   OR EXISTS (SELECT 1 FROM public."BankTransactionClaim" WHERE "observationId" = observation.id)
   OR EXISTS (SELECT 1 FROM public."ContractProxyBankClaim" WHERE "observationId" = observation.id)
   OR EXISTS (SELECT 1 FROM public."ContractBankEventClaim" WHERE "observationId" = observation.id) THEN
  RAISE EXCEPTION 'company principal requires unclaimed verified bank inflow and ownership evidence';
 END IF;
 RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION public."jg_registered_fund_company_owned_receipt"() FROM PUBLIC;

-- Upgrade principal return application guard:
--   filter status='confirmed', reversedAt IS NULL, historicalRepaymentStatus <> 'full',
--   and cap remaining principal at (amountYuan - historicalRepaidYuan).
CREATE OR REPLACE FUNCTION public."jg_registered_principal_return_application_check"() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE app public."RegisteredPrincipalReturnApplication"; principal_amount NUMERIC; origin_project TEXT; origin_name TEXT; occupied NUMERIC;
BEGIN
 SELECT * INTO STRICT app FROM public."RegisteredPrincipalReturnApplication" WHERE id = NEW.id;
 IF NOT EXISTS (SELECT 1 FROM public."RegisteredPrincipalReturnSource" src WHERE src.kind = app."sourceKind"
   AND src."sourceId" = app."sourceId" AND src.xmin::text = (txid_current() % 4294967296)::text) THEN
   RAISE EXCEPTION 'principal return application requires current origin write revision';
 END IF;
 IF app."sourceKind" = 'advance_receipt' THEN
   SELECT (receipt."amountYuan" - receipt."historicalRepaidYuan"),
          receipt."projectId",
          receipt."contributorNameSnapshot"
     INTO principal_amount, origin_project, origin_name
   FROM public."RegisteredFundAdvanceReceipt" receipt
   WHERE receipt.id = app."sourceId"
     AND receipt."status" = 'confirmed'
     AND receipt."reversedAt" IS NULL
     AND receipt."historicalRepaymentStatus" <> 'full'
     AND (receipt."amountYuan" - receipt."historicalRepaidYuan") > 0
     AND receipt."contributorId" IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public."RegisteredFundCompanyOwnedReceipt" owned WHERE owned."receiptId" = receipt.id);
 ELSE
   SELECT advance."amountCents"::numeric / 100, advance."projectId", funding."actualPayerSnapshot"->>'name'
     INTO principal_amount, origin_project, origin_name
   FROM public."RegisteredPaymentProjectAdvance" advance JOIN public."RegisteredPaymentFunding" funding
    ON funding."executionId" = advance."executionId" AND funding."actualPayerId" = advance."creditorCompanyId"
   WHERE advance."executionId" = app."sourceId";
 END IF;
 IF principal_amount IS NULL OR nullif(btrim(origin_name),'') IS NULL OR app."projectId" IS DISTINCT FROM origin_project OR
   (TG_OP = 'INSERT' AND app."contributorName" IS DISTINCT FROM origin_name) THEN
   RAISE EXCEPTION 'principal return requires confirmed contributor and original principal';
 END IF;
 SELECT coalesce(sum(CASE WHEN candidate."status" = 'pending' THEN candidate."requestedYuan"
   ELSE coalesce(candidate."approvedYuan",0) END),0) INTO occupied
 FROM public."RegisteredPrincipalReturnApplication" candidate WHERE candidate."sourceKind" = app."sourceKind" AND candidate."sourceId" = app."sourceId";
 IF occupied > principal_amount OR app."paidYuan" <> (SELECT coalesce(sum(payment."amountYuan"),0)
   FROM public."RegisteredPrincipalReturnPayment" payment WHERE payment."applicationId" = app.id) THEN
   RAISE EXCEPTION 'principal return reservation or payment exceeds original principal';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM public."ApprovalInstance" round WHERE round.id = app."approvalInstanceId"
   AND round."businessType" = 'registered_principal_return' AND round."flowType" = 'registered_principal_return'
   AND round."businessId" = app.id AND round."applicantUserId" = app."createdByUserId"
   AND ((app.status = 'pending' AND round.status = 'approval_pending') OR
     (app.status = 'rejected' AND round.status = 'rejected') OR
     (app.status = 'withdrawn' AND round.status IN ('withdrawn','approved')) OR
     (app.status IN ('approved','partially_paid','paid') AND round.status = 'approved')))
   OR NOT EXISTS (SELECT 1 FROM public."RegisteredPrincipalReturnCommand" command
     WHERE command."applicationId" = app.id AND command."applicationRevision" = app.revision) THEN
   RAISE EXCEPTION 'principal return requires its exact approval and command evidence';
 END IF;
 RETURN NULL;
END $$;

REVOKE ALL ON FUNCTION public."jg_registered_principal_return_application_check"() FROM PUBLIC;

-- =============================================================================
-- 4. Create NonOperatingIncomeRegistration table + triggers
-- =============================================================================
CREATE TABLE public."NonOperatingIncomeRegistration" (
  "id" TEXT PRIMARY KEY,
  "code" TEXT NOT NULL UNIQUE,
  "status" TEXT NOT NULL,
  "revision" INTEGER NOT NULL DEFAULT 1 CHECK ("revision" > 0),
  "openingTreatment" TEXT NOT NULL,
  "anchorAsOfDate" TEXT NOT NULL CHECK ("anchorAsOfDate" ~ '^\d{4}-\d{2}-\d{2}$'),
  "accountId" TEXT NOT NULL REFERENCES public."RegisteredFundAccount"("id") ON DELETE RESTRICT,
  "scopeKey" TEXT NOT NULL,
  "accountKind" TEXT NOT NULL,
  "accountNameSnapshot" TEXT NOT NULL CHECK (length(btrim("accountNameSnapshot")) > 0),
  "companyEntityId" TEXT REFERENCES public."CompanyEntity"("id") ON DELETE RESTRICT,
  "projectId" TEXT REFERENCES public."Project"("id") ON DELETE RESTRICT,
  "projectNameSnapshot" TEXT,
  "incomeCategory" TEXT NOT NULL CHECK (length(btrim("incomeCategory")) > 0),
  "payerName" TEXT NOT NULL CHECK (length(btrim("payerName")) > 0),
  "amountCents" BIGINT NOT NULL CHECK ("amountCents" > 0),
  "receivedOn" TEXT NOT NULL CHECK ("receivedOn" ~ '^\d{4}-\d{2}-\d{2}$'),
  "evidenceReference" TEXT NOT NULL CHECK (length(btrim("evidenceReference")) > 0),
  "evidenceFileId" TEXT UNIQUE REFERENCES public."FileObject"("id") ON DELETE RESTRICT,
  "note" TEXT,
  "custodianUserId" TEXT REFERENCES public."User"("id") ON DELETE RESTRICT,
  "registrationId" TEXT UNIQUE REFERENCES public."FundAccountBalanceRegistration"("id") ON DELETE RESTRICT,
  "sourceBatchId" TEXT UNIQUE REFERENCES public."FundAccountSourceBatch"("id") ON DELETE RESTRICT,
  "createdByUserId" TEXT NOT NULL REFERENCES public."User"("id") ON DELETE RESTRICT,
  "confirmedAt" TIMESTAMP(3),
  "confirmedByUserId" TEXT REFERENCES public."User"("id") ON DELETE RESTRICT,
  "reviewNote" TEXT,
  "returnedAt" TIMESTAMP(3),
  "returnedByUserId" TEXT REFERENCES public."User"("id") ON DELETE RESTRICT,
  "returnReason" TEXT,
  "cancelledAt" TIMESTAMP(3),
  "cancelledByUserId" TEXT REFERENCES public."User"("id") ON DELETE RESTRICT,
  "cancelReason" TEXT,
  "reversedAt" TIMESTAMP(3),
  "reversedByUserId" TEXT REFERENCES public."User"("id") ON DELETE RESTRICT,
  "reversalReason" TEXT,
  "reversalRegistrationId" TEXT UNIQUE REFERENCES public."FundAccountBalanceRegistration"("id") ON DELETE RESTRICT,
  "reversalIdempotencyKey" TEXT UNIQUE,
  "idempotencyKey" TEXT NOT NULL UNIQUE,
  "payloadFingerprint" TEXT NOT NULL CHECK ("payloadFingerprint" ~ '^[a-f0-9]{64}$'),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "NonOperatingIncomeRegistration_status_check" CHECK (
    "status" IN ('pending_review', 'returned', 'confirmed', 'reversed', 'cancelled')
  ),
  CONSTRAINT "NonOperatingIncomeRegistration_openingTreatment_check" CHECK (
    "openingTreatment" IN ('post_opening_add', 'included_in_opening')
  ),
  CONSTRAINT "NonOperatingIncomeRegistration_account_scope_check" CHECK (
    ("accountKind" = 'public_cash' AND "scopeKey" = 'public_cash' AND "companyEntityId" IS NULL)
    OR ("accountKind" = 'company' AND "companyEntityId" IS NOT NULL AND "scopeKey" = 'company:' || "companyEntityId")
  ),
  CONSTRAINT "NonOperatingIncomeRegistration_project_snapshot_check" CHECK (
    ("projectId" IS NULL AND "projectNameSnapshot" IS NULL)
    OR ("projectId" IS NOT NULL AND "projectNameSnapshot" IS NOT NULL AND length(btrim("projectNameSnapshot")) > 0)
  ),
  CONSTRAINT "NonOperatingIncomeRegistration_date_opening_check" CHECK (
    ("openingTreatment" = 'post_opening_add' AND "receivedOn" >= "anchorAsOfDate")
    OR ("openingTreatment" = 'included_in_opening' AND "receivedOn" <= "anchorAsOfDate")
  ),
  CONSTRAINT "NonOperatingIncomeRegistration_state_tuple_check" CHECK (
    (
      "status" = 'pending_review'
      AND "openingTreatment" = 'included_in_opening'
      AND "registrationId" IS NULL
      AND "sourceBatchId" IS NULL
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
      AND "openingTreatment" = 'included_in_opening'
      AND "registrationId" IS NULL
      AND "sourceBatchId" IS NULL
      AND "confirmedAt" IS NULL
      AND "confirmedByUserId" IS NULL
      AND "returnedAt" IS NOT NULL
      AND "returnedByUserId" IS NOT NULL
      AND "returnReason" IS NOT NULL AND length(btrim("returnReason")) > 0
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
      AND "openingTreatment" = 'included_in_opening'
      AND "registrationId" IS NULL
      AND "sourceBatchId" IS NULL
      AND "confirmedAt" IS NULL
      AND "confirmedByUserId" IS NULL
      AND "cancelledAt" IS NOT NULL
      AND "cancelledByUserId" IS NOT NULL
      AND "cancelReason" IS NOT NULL AND length(btrim("cancelReason")) > 0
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
        ("openingTreatment" = 'post_opening_add' AND "registrationId" IS NOT NULL AND "sourceBatchId" IS NOT NULL)
        OR ("openingTreatment" = 'included_in_opening' AND "registrationId" IS NULL AND "sourceBatchId" IS NULL)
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
      AND "reversalReason" IS NOT NULL AND length(btrim("reversalReason")) > 0
      AND "reversalIdempotencyKey" IS NOT NULL AND length(btrim("reversalIdempotencyKey")) > 0
      AND (
        ("openingTreatment" = 'post_opening_add' AND "registrationId" IS NOT NULL AND "sourceBatchId" IS NOT NULL AND "reversalRegistrationId" IS NOT NULL)
        OR ("openingTreatment" = 'included_in_opening' AND "registrationId" IS NULL AND "sourceBatchId" IS NULL AND "reversalRegistrationId" IS NULL)
      )
    )
  )
);

CREATE INDEX "NonOperatingIncomeRegistration_accountId_status_idx"
  ON public."NonOperatingIncomeRegistration"("accountId", "status", "createdAt");

CREATE INDEX "NonOperatingIncomeRegistration_projectId_status_receivedOn_idx"
  ON public."NonOperatingIncomeRegistration"("projectId", "status", "receivedOn");

CREATE INDEX "NonOperatingIncomeRegistration_status_updatedAt_idx"
  ON public."NonOperatingIncomeRegistration"("status", "updatedAt");

-- Predecessor guard for non_operating_income_receipt & non_operating_income_reversal.
CREATE OR REPLACE FUNCTION public."jg_non_operating_income_predecessor"() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  account public."RegisteredFundAccount";
  known public."FundAccountBalanceRegistration";
  actor_is_custodian BOOLEAN := false;
  actor_is_finance_staff BOOLEAN := false;
  actor_is_finance_director BOOLEAN := false;
BEGIN
  IF NEW."kind" NOT IN ('non_operating_income_receipt', 'non_operating_income_reversal') THEN
    RETURN NEW;
  END IF;

  SELECT * INTO account
  FROM public."RegisteredFundAccount" a
  WHERE a.id = NEW."accountId"
    AND a.xmin::text = (txid_current() % 4294967296)::text;

  IF account.id IS NULL OR NEW."confirmedByUserId" IS DISTINCT FROM NEW."createdByUserId" THEN
    RAISE EXCEPTION 'non-operating income registration requires locked fund account' USING ERRCODE = '42501';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public."User" actor
    JOIN public."UserPosition" assignment ON assignment."userId" = actor.id AND assignment."projectId" IS NULL
    JOIN public."Position" position ON position.id = assignment."positionId" AND position.key = 'finance_director'
    WHERE actor.id = NEW."createdByUserId" AND actor."isActive"
  ) INTO actor_is_finance_director;

  IF account.kind = 'public_cash' THEN
    SELECT EXISTS (
      SELECT 1
      FROM public."PublicCashCustody" custody
      JOIN public."User" keeper ON keeper.id = custody."currentCustodianId" AND keeper."isActive"
      JOIN public."UserPosition" assignment ON assignment."userId" = keeper.id AND assignment."projectId" IS NULL
      JOIN public."Position" position ON position.id = assignment."positionId" AND position.key = 'comprehensive_director'
      WHERE custody."accountId" = account.id
        AND keeper.id = NEW."createdByUserId"
    ) INTO actor_is_custodian;

    IF NEW."kind" = 'non_operating_income_receipt' AND NOT actor_is_custodian THEN
      RAISE EXCEPTION 'public_cash non-operating income receipt requires active comprehensive_director custodian' USING ERRCODE = '42501';
    END IF;
    IF NEW."kind" = 'non_operating_income_reversal' AND NOT (actor_is_custodian OR actor_is_finance_director) THEN
      RAISE EXCEPTION 'public_cash non-operating income reversal requires active custodian or finance_director' USING ERRCODE = '42501';
    END IF;
  ELSE
    SELECT EXISTS (
      SELECT 1
      FROM public."User" actor
      JOIN public."UserPosition" assignment ON assignment."userId" = actor.id AND assignment."projectId" IS NULL
      JOIN public."Position" position ON position.id = assignment."positionId" AND position.key = 'finance_staff'
      WHERE actor.id = NEW."createdByUserId" AND actor."isActive"
    ) INTO actor_is_finance_staff;

    IF NEW."kind" = 'non_operating_income_receipt' AND NOT (actor_is_finance_staff OR actor_is_finance_director) THEN
      RAISE EXCEPTION 'company account non-operating income receipt requires active finance_staff or finance_director' USING ERRCODE = '42501';
    END IF;
    IF NEW."kind" = 'non_operating_income_reversal' AND NOT actor_is_finance_director THEN
      RAISE EXCEPTION 'company account non-operating income reversal requires active finance_director' USING ERRCODE = '42501';
    END IF;
  END IF;

  SELECT * INTO known
  FROM public."FundAccountBalanceRegistration"
  WHERE "accountId" = NEW."accountId" AND "status" = 'confirmed'
  ORDER BY "version" DESC
  LIMIT 1;
  IF known.id IS DISTINCT FROM NEW."previousRegistrationId"
    OR known."balanceYuan" IS NULL
    OR known."coveredExecutionIds" IS DISTINCT FROM NEW."coveredExecutionIds"
    OR known."asOfDate" IS DISTINCT FROM NEW."asOfDate"
    OR EXISTS (
      SELECT 1 FROM public."FundAccountBalanceRegistration"
      WHERE "accountId" = NEW."accountId"
        AND ("status" = 'pending_review' OR "version" >= NEW."version")
    ) THEN
    RAISE EXCEPTION 'non-operating income registration requires a current known balance with no pending reconciliation' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION public."jg_non_operating_income_predecessor"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "FundAccountBalanceRegistration_non_operating_income_predecessor" ON public."FundAccountBalanceRegistration";
CREATE TRIGGER "FundAccountBalanceRegistration_non_operating_income_predecessor"
  BEFORE INSERT ON public."FundAccountBalanceRegistration"
  FOR EACH ROW EXECUTE FUNCTION public."jg_non_operating_income_predecessor"();

-- Deferred conservation guard for non_operating_income_receipt.
CREATE OR REPLACE FUNCTION public."jg_non_operating_income_receipt_check"() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  registration_id TEXT;
  registered public."FundAccountBalanceRegistration";
  prior public."FundAccountBalanceRegistration";
  receipt public."NonOperatingIncomeRegistration";
  expected_yuan NUMERIC(24,4);
BEGIN
  IF TG_TABLE_NAME = 'FundAccountBalanceRegistration' THEN
    IF NEW."kind" <> 'non_operating_income_receipt' THEN
      RETURN NULL;
    END IF;
    registration_id := NEW.id;
  ELSE
    IF NEW."registrationId" IS NULL THEN
      RETURN NULL;
    END IF;
    registration_id := NEW."registrationId";
  END IF;

  SELECT * INTO STRICT registered FROM public."FundAccountBalanceRegistration" WHERE id = registration_id;
  IF registered."kind" <> 'non_operating_income_receipt' THEN
    IF TG_TABLE_NAME = 'NonOperatingIncomeRegistration' THEN
      RAISE EXCEPTION 'non-operating income requires its own non_operating_income_receipt registration' USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
  END IF;

  SELECT * INTO STRICT prior FROM public."FundAccountBalanceRegistration" WHERE id = registered."previousRegistrationId";
  SELECT * INTO receipt FROM public."NonOperatingIncomeRegistration" WHERE "registrationId" = registration_id;
  IF receipt.id IS NULL THEN
    RAISE EXCEPTION 'non_operating_income_receipt registration requires matching NonOperatingIncomeRegistration' USING ERRCODE = '23514';
  END IF;

  expected_yuan := (receipt."amountCents"::numeric / 100)::numeric(24,4);
  IF receipt."openingTreatment" <> 'post_opening_add'
    OR receipt."status" NOT IN ('confirmed', 'reversed')
    OR receipt."accountId" <> registered."accountId"
    OR receipt."createdByUserId" <> registered."createdByUserId"
    OR receipt."createdByUserId" IS DISTINCT FROM registered."confirmedByUserId"
    OR receipt."evidenceReference" <> registered."evidenceReference"
    OR receipt."payloadFingerprint" <> registered."payloadFingerprint"
    OR registered."asOfDate" IS DISTINCT FROM prior."asOfDate"
    OR receipt."anchorAsOfDate" IS DISTINCT FROM prior."asOfDate"
    OR receipt."receivedOn" < prior."asOfDate"
    OR registered."balanceYuan" <> prior."balanceYuan" + expected_yuan
    OR NOT EXISTS (
      SELECT 1 FROM public."RegisteredFundAccount" account
      WHERE account.id = receipt."accountId"
        AND account."scopeKey" = receipt."scopeKey"
        AND account.kind = receipt."accountKind"
        AND account."companyEntityId" IS NOT DISTINCT FROM receipt."companyEntityId"
        AND (
          (account.kind = 'public_cash' AND receipt."custodianUserId" = receipt."createdByUserId")
          OR (account.kind = 'company' AND receipt."custodianUserId" IS NULL)
        )
    )
    OR NOT EXISTS (
      SELECT 1 FROM public."FundAccountSourceBatch" root
      WHERE root.id = receipt."sourceBatchId"
        AND root."registrationId" = registered.id
        AND root."previousSourceBatchId" IS NULL
        AND root."receivedTransferLineId" IS NULL
        AND root."amountYuan" = expected_yuan
        AND root."sourceStatus" = 'known'
        AND root."sourceName" IS NOT NULL AND length(btrim(root."sourceName")) > 0
        AND root."projectId" IS NOT DISTINCT FROM receipt."projectId"
        AND root."projectStatus" = CASE WHEN receipt."projectId" IS NULL THEN 'company_daily' ELSE 'project' END
    ) THEN
    RAISE EXCEPTION 'non-operating income receipt and source facts do not match' USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    (SELECT previous_batch.id, previous_batch."lineNo", previous_batch."amountYuan", previous_batch."sourceStatus", previous_batch."sourceName", previous_batch."projectStatus", previous_batch."projectId"
     FROM public."FundAccountSourceBatch" previous_batch WHERE previous_batch."registrationId" = registered."previousRegistrationId"
     EXCEPT ALL
     SELECT next."previousSourceBatchId", next."lineNo", next."amountYuan", next."sourceStatus", next."sourceName", next."projectStatus", next."projectId"
     FROM public."FundAccountSourceBatch" next WHERE next."registrationId" = registered.id AND next.id <> receipt."sourceBatchId")
    UNION ALL
    (SELECT next."previousSourceBatchId", next."lineNo", next."amountYuan", next."sourceStatus", next."sourceName", next."projectStatus", next."projectId"
     FROM public."FundAccountSourceBatch" next WHERE next."registrationId" = registered.id AND next.id <> receipt."sourceBatchId"
     EXCEPT ALL
     SELECT previous_batch.id, previous_batch."lineNo", previous_batch."amountYuan", previous_batch."sourceStatus", previous_batch."sourceName", previous_batch."projectStatus", previous_batch."projectId"
     FROM public."FundAccountSourceBatch" previous_batch WHERE previous_batch."registrationId" = registered."previousRegistrationId")
  ) THEN
    RAISE EXCEPTION 'non-operating income receipt must carry all previous source rows unchanged' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;

REVOKE ALL ON FUNCTION public."jg_non_operating_income_receipt_check"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "FundAccountBalanceRegistration_non_operating_income_receipt" ON public."FundAccountBalanceRegistration";
CREATE CONSTRAINT TRIGGER "FundAccountBalanceRegistration_non_operating_income_receipt"
  AFTER INSERT ON public."FundAccountBalanceRegistration"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_non_operating_income_receipt_check"();

DROP TRIGGER IF EXISTS "NonOperatingIncomeRegistration_receipt_check" ON public."NonOperatingIncomeRegistration";
CREATE CONSTRAINT TRIGGER "NonOperatingIncomeRegistration_receipt_check"
  AFTER INSERT ON public."NonOperatingIncomeRegistration"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_non_operating_income_receipt_check"();

-- Deferred conservation guard for non_operating_income_reversal.
CREATE OR REPLACE FUNCTION public."jg_non_operating_income_reversal_check"() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  registration_id TEXT;
  registered public."FundAccountBalanceRegistration";
  prior public."FundAccountBalanceRegistration";
  origin_reg public."FundAccountBalanceRegistration";
  receipt public."NonOperatingIncomeRegistration";
  expected_yuan NUMERIC(24,4);
  descendant_id TEXT;
  descendant_count INTEGER;
  descendant_amount NUMERIC(24,4);
  held_transfer_yuan NUMERIC(24,4);
  legacy_alloc_yuan NUMERIC(24,4);
BEGIN
  IF TG_TABLE_NAME = 'FundAccountBalanceRegistration' THEN
    IF NEW."kind" <> 'non_operating_income_reversal' THEN
      RETURN NULL;
    END IF;
    registration_id := NEW.id;
  ELSE
    IF NEW."reversalRegistrationId" IS NULL THEN
      RETURN NULL;
    END IF;
    registration_id := NEW."reversalRegistrationId";
  END IF;

  SELECT * INTO STRICT registered FROM public."FundAccountBalanceRegistration" WHERE id = registration_id;
  IF registered."kind" <> 'non_operating_income_reversal' THEN
    IF TG_TABLE_NAME = 'NonOperatingIncomeRegistration' THEN
      RAISE EXCEPTION 'non-operating income reversal requires a non_operating_income_reversal registration' USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
  END IF;

  SELECT * INTO STRICT prior FROM public."FundAccountBalanceRegistration" WHERE id = registered."previousRegistrationId";
  SELECT * INTO receipt FROM public."NonOperatingIncomeRegistration" WHERE "reversalRegistrationId" = registration_id;
  IF receipt.id IS NULL THEN
    RAISE EXCEPTION 'non_operating_income_reversal registration requires matching reversed NonOperatingIncomeRegistration' USING ERRCODE = '23514';
  END IF;

  expected_yuan := (receipt."amountCents"::numeric / 100)::numeric(24,4);
  IF receipt."status" <> 'reversed'
    OR receipt."openingTreatment" <> 'post_opening_add'
    OR receipt."registrationId" IS NULL
    OR receipt."sourceBatchId" IS NULL
    OR receipt."accountId" <> registered."accountId"
    OR receipt."reversedByUserId" <> registered."createdByUserId"
    OR registered."asOfDate" IS DISTINCT FROM prior."asOfDate"
    OR registered."balanceYuan" < 0
    OR registered."balanceYuan" <> prior."balanceYuan" - expected_yuan THEN
    RAISE EXCEPTION 'non-operating income reversal does not match balance conservation' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO STRICT origin_reg FROM public."FundAccountBalanceRegistration" WHERE id = receipt."registrationId";
  IF EXISTS (
    SELECT 1
    FROM public."FundAccountBalanceRegistration" corr
    WHERE corr."accountId" = receipt."accountId"
      AND corr."status" = 'confirmed'
      AND corr."kind" = 'correction'
      AND corr."version" > origin_reg."version"
  ) THEN
    RAISE EXCEPTION 'post_opening_add non-operating income cannot be reversed after a confirmed balance correction' USING ERRCODE = '23514';
  END IF;

  WITH RECURSIVE descendants("batchId", visited) AS (
    SELECT receipt."sourceBatchId", ARRAY[receipt."sourceBatchId"]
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
    RAISE EXCEPTION 'non-operating income batch has insufficient remaining balance for reversal' USING ERRCODE = '23514';
  END IF;

  WITH RECURSIVE lineage("batchId", visited) AS (
    SELECT receipt."sourceBatchId", ARRAY[receipt."sourceBatchId"]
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
  WHERE transfer."sourceAccountId" = receipt."accountId"
    AND transfer.status IN ('pending_receipt', 'rejected_held');

  WITH RECURSIVE lineage("batchId", visited) AS (
    SELECT receipt."sourceBatchId", ARRAY[receipt."sourceBatchId"]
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
  WHERE alloc."accountId" = receipt."accountId"
    AND NOT (alloc."executionId" = ANY(coalesce(prior."coveredExecutionIds", ARRAY[]::TEXT[])));

  IF descendant_amount - held_transfer_yuan - legacy_alloc_yuan < expected_yuan THEN
    RAISE EXCEPTION 'non-operating income batch is partially consumed by payments or held transfers' USING ERRCODE = '23514';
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
    RAISE EXCEPTION 'non-operating income reversal must debit only its own source batch and preserve all other rows' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;

REVOKE ALL ON FUNCTION public."jg_non_operating_income_reversal_check"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "FundAccountBalanceRegistration_non_operating_income_reversal" ON public."FundAccountBalanceRegistration";
CREATE CONSTRAINT TRIGGER "FundAccountBalanceRegistration_non_operating_income_reversal"
  AFTER INSERT ON public."FundAccountBalanceRegistration"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_non_operating_income_reversal_check"();

DROP TRIGGER IF EXISTS "NonOperatingIncomeRegistration_reversal_check" ON public."NonOperatingIncomeRegistration";
CREATE CONSTRAINT TRIGGER "NonOperatingIncomeRegistration_reversal_check"
  AFTER UPDATE OF "reversalRegistrationId", "status" ON public."NonOperatingIncomeRegistration"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_non_operating_income_reversal_check"();

-- 5-state immutability guard on NonOperatingIncomeRegistration.
CREATE OR REPLACE FUNCTION public."jg_non_operating_income_immutable"() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'non-operating income registrations cannot be deleted' USING ERRCODE = '23514';
  END IF;
  IF OLD."status" IN ('reversed', 'cancelled') THEN
    RAISE EXCEPTION 'terminal non-operating income registration is permanently immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD."status" = 'confirmed' THEN
    IF NEW."status" <> 'reversed' THEN
      RAISE EXCEPTION 'confirmed non-operating income registration can only transition to reversed' USING ERRCODE = '23514';
    END IF;
    IF (to_jsonb(NEW) - ARRAY['status', 'reversedAt', 'reversedByUserId', 'reversalReason', 'reversalRegistrationId', 'reversalIdempotencyKey', 'updatedAt'])
      IS DISTINCT FROM
      (to_jsonb(OLD) - ARRAY['status', 'reversedAt', 'reversedByUserId', 'reversalReason', 'reversalRegistrationId', 'reversalIdempotencyKey', 'updatedAt']) THEN
      RAISE EXCEPTION 'confirmed non-operating income core facts are immutable during reversal' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD."status" = 'pending_review' THEN
    IF NEW."status" = 'confirmed' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'confirmedAt', 'confirmedByUserId', 'reviewNote', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'confirmedAt', 'confirmedByUserId', 'reviewNote', 'updatedAt']) THEN
        RAISE EXCEPTION 'pending_review non-operating income core facts cannot be altered during confirmation' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status" = 'returned' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'returnedAt', 'returnedByUserId', 'returnReason', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'returnedAt', 'returnedByUserId', 'returnReason', 'updatedAt']) THEN
        RAISE EXCEPTION 'pending_review non-operating income core facts cannot be altered when returned' USING ERRCODE = '23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'pending_review non-operating income can only be confirmed or returned' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD."status" = 'returned' THEN
    IF NEW."status" = 'pending_review' THEN
      IF NEW."revision" <> OLD."revision" + 1
        OR NEW."openingTreatment" <> 'included_in_opening'
        OR NEW."id" <> OLD."id"
        OR NEW."code" <> OLD."code"
        OR NEW."createdByUserId" <> OLD."createdByUserId"
        OR NEW."idempotencyKey" <> OLD."idempotencyKey" THEN
        RAISE EXCEPTION 'returned non-operating income resubmit must increment revision and retain identity' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status" = 'cancelled' THEN
      IF (to_jsonb(NEW) - ARRAY['status', 'cancelledAt', 'cancelledByUserId', 'cancelReason', 'updatedAt'])
        IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status', 'cancelledAt', 'cancelledByUserId', 'cancelReason', 'updatedAt']) THEN
        RAISE EXCEPTION 'returned non-operating income core facts cannot be altered when cancelled' USING ERRCODE = '23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'returned non-operating income can only be resubmitted or cancelled' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION public."jg_non_operating_income_immutable"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "NonOperatingIncomeRegistration_immutable" ON public."NonOperatingIncomeRegistration";
CREATE TRIGGER "NonOperatingIncomeRegistration_immutable"
  BEFORE UPDATE OR DELETE ON public."NonOperatingIncomeRegistration"
  FOR EACH ROW EXECUTE FUNCTION public."jg_non_operating_income_immutable"();

-- =============================================================================
-- 5. Dedicated 4-table cross-checked file guards (jg_efb_*)
--    Strictly does NOT modify sealed jg_file_business_binding_columns() or FileObject triggers.
-- =============================================================================
CREATE OR REPLACE FUNCTION public.jg_guard_project_cash_return_evidence() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  fid TEXT := NEW."evidenceFileId";
BEGIN
  IF fid IS NULL THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(190731, 13);
  IF NOT EXISTS (
    SELECT 1 FROM public."FileObject" f
    WHERE f."id" = fid
      AND f."storageStatus" = 'active'
      AND f."purgeReceiptId" IS NULL
      AND f."supersedesFileObjectId" IS NULL
  ) THEN
    RAISE EXCEPTION '项目现金回流登记仅允许绑定在库有效凭证文件' USING ERRCODE = '23514';
  END IF;
  IF public.jg_has_exclusive_file_business_binding(fid)
    OR EXISTS (SELECT 1 FROM public."ProjectCashReturnRegistration" x WHERE x."evidenceFileId" = fid AND x."id" <> NEW."id")
    OR EXISTS (
      SELECT 1 FROM public."OfflinePaidBackfillRecord" x
      WHERE fid IN (x."approvalProofFileId", x."paymentVoucherFileId", x."invoiceFileId", x."repaymentVoucherFileId")
    )
    OR EXISTS (SELECT 1 FROM public."RegisteredFundAdvanceReceipt" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (SELECT 1 FROM public."NonOperatingIncomeRegistration" x WHERE x."evidenceFileId" = fid) THEN
    RAISE EXCEPTION '该文件已绑定其他资金凭证或独占业务事实，不能重复使用'
      USING ERRCODE = '23505', CONSTRAINT = 'exclusive_file_business_binding_guard';
  END IF;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION public.jg_guard_project_cash_return_evidence() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public."jg_guard_offline_paid_backfill_files"() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  fid TEXT;
BEGIN
  PERFORM pg_advisory_xact_lock(190731, 13);
  FOREACH fid IN ARRAY ARRAY[NEW."approvalProofFileId", NEW."paymentVoucherFileId", NEW."invoiceFileId", NEW."repaymentVoucherFileId"] LOOP
    IF fid IS NULL THEN
      CONTINUE;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public."FileObject" f
      WHERE f."id" = fid
        AND f."storageStatus" = 'active'
        AND f."purgeReceiptId" IS NULL
        AND f."supersedesFileObjectId" IS NULL
    ) THEN
      RAISE EXCEPTION '线下补录单据仅允许绑定在库有效凭证文件' USING ERRCODE = '23514';
    END IF;
    IF public.jg_has_exclusive_file_business_binding(fid)
      OR EXISTS (
        SELECT 1 FROM public."OfflinePaidBackfillRecord" x
        WHERE x."id" <> NEW."id"
          AND fid IN (x."approvalProofFileId", x."paymentVoucherFileId", x."invoiceFileId", x."repaymentVoucherFileId")
      )
      OR EXISTS (SELECT 1 FROM public."ProjectCashReturnRegistration" x WHERE x."evidenceFileId" = fid)
      OR EXISTS (SELECT 1 FROM public."RegisteredFundAdvanceReceipt" x WHERE x."evidenceFileId" = fid)
      OR EXISTS (SELECT 1 FROM public."NonOperatingIncomeRegistration" x WHERE x."evidenceFileId" = fid) THEN
      RAISE EXCEPTION '该文件已绑定其他资金凭证或独占业务事实，不能重复用于补录单据'
        USING ERRCODE = '23505', CONSTRAINT = 'exclusive_file_business_binding_guard';
    END IF;
  END LOOP;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION public."jg_guard_offline_paid_backfill_files"() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.jg_guard_registered_fund_advance_evidence() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  fid TEXT := NEW."evidenceFileId";
BEGIN
  IF fid IS NULL THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(190731, 13);
  IF NOT EXISTS (
    SELECT 1 FROM public."FileObject" f
    WHERE f."id" = fid
      AND f."storageStatus" = 'active'
      AND f."purgeReceiptId" IS NULL
      AND f."supersedesFileObjectId" IS NULL
  ) THEN
    RAISE EXCEPTION '垫资/借款登记仅允许绑定在库有效凭证文件' USING ERRCODE = '23514';
  END IF;
  IF public.jg_has_exclusive_file_business_binding(fid)
    OR EXISTS (SELECT 1 FROM public."RegisteredFundAdvanceReceipt" x WHERE x."evidenceFileId" = fid AND x."id" <> NEW."id")
    OR EXISTS (SELECT 1 FROM public."ProjectCashReturnRegistration" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (
      SELECT 1 FROM public."OfflinePaidBackfillRecord" x
      WHERE fid IN (x."approvalProofFileId", x."paymentVoucherFileId", x."invoiceFileId", x."repaymentVoucherFileId")
    )
    OR EXISTS (SELECT 1 FROM public."NonOperatingIncomeRegistration" x WHERE x."evidenceFileId" = fid) THEN
    RAISE EXCEPTION '该文件已绑定其他资金凭证或独占业务事实，不能重复使用'
      USING ERRCODE = '23505', CONSTRAINT = 'exclusive_file_business_binding_guard';
  END IF;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION public.jg_guard_registered_fund_advance_evidence() FROM PUBLIC;

DROP TRIGGER IF EXISTS jg_efb_registered_fund_advance_evidence ON public."RegisteredFundAdvanceReceipt";
CREATE TRIGGER jg_efb_registered_fund_advance_evidence
  BEFORE INSERT OR UPDATE OF "evidenceFileId" ON public."RegisteredFundAdvanceReceipt"
  FOR EACH ROW EXECUTE FUNCTION public.jg_guard_registered_fund_advance_evidence();

CREATE OR REPLACE FUNCTION public.jg_guard_non_operating_income_evidence() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  fid TEXT := NEW."evidenceFileId";
BEGIN
  IF fid IS NULL THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(190731, 13);
  IF NOT EXISTS (
    SELECT 1 FROM public."FileObject" f
    WHERE f."id" = fid
      AND f."storageStatus" = 'active'
      AND f."purgeReceiptId" IS NULL
      AND f."supersedesFileObjectId" IS NULL
  ) THEN
    RAISE EXCEPTION '营业外收入登记仅允许绑定在库有效凭证文件' USING ERRCODE = '23514';
  END IF;
  IF public.jg_has_exclusive_file_business_binding(fid)
    OR EXISTS (SELECT 1 FROM public."NonOperatingIncomeRegistration" x WHERE x."evidenceFileId" = fid AND x."id" <> NEW."id")
    OR EXISTS (SELECT 1 FROM public."ProjectCashReturnRegistration" x WHERE x."evidenceFileId" = fid)
    OR EXISTS (
      SELECT 1 FROM public."OfflinePaidBackfillRecord" x
      WHERE fid IN (x."approvalProofFileId", x."paymentVoucherFileId", x."invoiceFileId", x."repaymentVoucherFileId")
    )
    OR EXISTS (SELECT 1 FROM public."RegisteredFundAdvanceReceipt" x WHERE x."evidenceFileId" = fid) THEN
    RAISE EXCEPTION '该文件已绑定其他资金凭证或独占业务事实，不能重复使用'
      USING ERRCODE = '23505', CONSTRAINT = 'exclusive_file_business_binding_guard';
  END IF;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION public.jg_guard_non_operating_income_evidence() FROM PUBLIC;

DROP TRIGGER IF EXISTS jg_efb_non_operating_income_evidence ON public."NonOperatingIncomeRegistration";
CREATE TRIGGER jg_efb_non_operating_income_evidence
  BEFORE INSERT OR UPDATE OF "evidenceFileId" ON public."NonOperatingIncomeRegistration"
  FOR EACH ROW EXECUTE FUNCTION public.jg_guard_non_operating_income_evidence();

-- =============================================================================
-- 6. Least-privilege runtime & backup role grants
-- =============================================================================
DO $fund_grants$
DECLARE
  runtime_oid oid;
  owner_oid oid := current_user::regrole::oid;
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

    -- Explicitly grant UPDATE on RegisteredFundAdvanceReceipt (never on RegisteredFundCompanyOwnedReceipt!)
    GRANT SELECT, INSERT, UPDATE ON TABLE public."RegisteredFundAdvanceReceipt" TO jiangkong_runtime;
    GRANT SELECT, INSERT, UPDATE ON TABLE public."ProjectCashReturnRegistration" TO jiangkong_runtime;
    GRANT SELECT, INSERT, UPDATE ON TABLE public."NonOperatingIncomeRegistration" TO jiangkong_runtime;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'jiangkong_backup_reader') THEN
    GRANT SELECT ON TABLE public."RegisteredFundAdvanceReceipt" TO jiangkong_backup_reader;
    GRANT SELECT ON TABLE public."ProjectCashReturnRegistration" TO jiangkong_backup_reader;
    GRANT SELECT ON TABLE public."NonOperatingIncomeRegistration" TO jiangkong_backup_reader;
  END IF;
END;
$fund_grants$;

COMMIT;
