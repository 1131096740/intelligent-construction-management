-- Batch 2: Project cash return registration (项目现金回流登记)
-- Credits project-scoped public_cash funds directly under active comprehensive_director custodian,
-- supports full/partial downstream return with handling fee, optional cost-offset toggle,
-- and same-registrant custodian reversal protected by balance/lineage conservation triggers.

BEGIN;

CREATE TABLE public."ProjectCashReturnRegistration" (
  "id" TEXT PRIMARY KEY,
  "code" TEXT NOT NULL UNIQUE,
  "projectId" TEXT NOT NULL REFERENCES public."Project"("id") ON DELETE RESTRICT,
  "accountId" TEXT NOT NULL REFERENCES public."RegisteredFundAccount"("id") ON DELETE RESTRICT,
  "registrationId" TEXT NOT NULL UNIQUE REFERENCES public."FundAccountBalanceRegistration"("id") ON DELETE RESTRICT,
  "sourceBatchId" TEXT NOT NULL UNIQUE REFERENCES public."FundAccountSourceBatch"("id") ON DELETE RESTRICT,
  "sourceKind" TEXT NOT NULL,
  "contractId" TEXT REFERENCES public."Contract"("id") ON DELETE RESTRICT,
  "affiliateContractFactId" TEXT REFERENCES public."ProjectAffiliateContractFact"("id") ON DELETE RESTRICT,
  "linkedCompanyEntityId" TEXT REFERENCES public."CompanyEntity"("id") ON DELETE RESTRICT,
  "linkedCompanyNameSnapshot" TEXT,
  "contractCodeSnapshot" TEXT,
  "contractNameSnapshot" TEXT,
  "counterpartyName" TEXT,
  "grossReturnedAmountCents" BIGINT NOT NULL CHECK ("grossReturnedAmountCents" > 0),
  "handlingFeeAmountCents" BIGINT NOT NULL CHECK ("handlingFeeAmountCents" >= 0),
  "netCashReceivedCents" BIGINT NOT NULL CHECK ("netCashReceivedCents" > 0),
  "receivedOn" TEXT NOT NULL CHECK ("receivedOn" ~ '^\d{4}-\d{2}-\d{2}$'),
  "reduceOriginalCost" BOOLEAN NOT NULL DEFAULT true,
  "evidenceReference" TEXT NOT NULL CHECK (length(btrim("evidenceReference")) > 0),
  "evidenceFileId" TEXT UNIQUE REFERENCES public."FileObject"("id") ON DELETE RESTRICT,
  "note" TEXT,
  "custodianUserId" TEXT NOT NULL REFERENCES public."User"("id") ON DELETE RESTRICT,
  "createdByUserId" TEXT NOT NULL REFERENCES public."User"("id") ON DELETE RESTRICT,
  "idempotencyKey" TEXT NOT NULL UNIQUE,
  "payloadFingerprint" TEXT NOT NULL CHECK ("payloadFingerprint" ~ '^[a-f0-9]{64}$'),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "reversedAt" TIMESTAMP(3),
  "reversedByUserId" TEXT REFERENCES public."User"("id") ON DELETE RESTRICT,
  "reversalReason" TEXT,
  "reversalRegistrationId" TEXT UNIQUE REFERENCES public."FundAccountBalanceRegistration"("id") ON DELETE RESTRICT,
  "reversalIdempotencyKey" TEXT UNIQUE,
  CONSTRAINT "ProjectCashReturnRegistration_sourceKind_check" CHECK (
    "sourceKind" IN ('inside_contract', 'outside_contract', 'other')
  ),
  CONSTRAINT "ProjectCashReturnRegistration_amount_conservation_check" CHECK (
    "grossReturnedAmountCents" = "netCashReceivedCents" + "handlingFeeAmountCents"
  ),
  CONSTRAINT "ProjectCashReturnRegistration_contract_link_check" CHECK (
    ("sourceKind" = 'inside_contract' AND "affiliateContractFactId" IS NULL)
    OR ("sourceKind" = 'outside_contract' AND "contractId" IS NULL AND "linkedCompanyEntityId" IS NULL AND "linkedCompanyNameSnapshot" IS NULL)
    OR ("sourceKind" = 'other' AND "contractId" IS NULL AND "affiliateContractFactId" IS NULL AND "linkedCompanyEntityId" IS NULL AND "linkedCompanyNameSnapshot" IS NULL)
  ),
  CONSTRAINT "ProjectCashReturnRegistration_company_snapshot_check" CHECK (
    ("linkedCompanyEntityId" IS NULL AND "linkedCompanyNameSnapshot" IS NULL)
    OR ("linkedCompanyEntityId" IS NOT NULL AND "linkedCompanyNameSnapshot" IS NOT NULL AND length(btrim("linkedCompanyNameSnapshot")) > 0)
  ),
  CONSTRAINT "ProjectCashReturnRegistration_reversal_tuple_check" CHECK (
    (
      "reversedAt" IS NULL
      AND "reversedByUserId" IS NULL
      AND "reversalReason" IS NULL
      AND "reversalRegistrationId" IS NULL
      AND "reversalIdempotencyKey" IS NULL
    ) OR (
      "reversedAt" IS NOT NULL
      AND "reversedByUserId" IS NOT NULL
      AND "reversalReason" IS NOT NULL AND length(btrim("reversalReason")) > 0
      AND "reversalRegistrationId" IS NOT NULL
      AND "reversalIdempotencyKey" IS NOT NULL AND length(btrim("reversalIdempotencyKey")) > 0
    )
  )
);

CREATE INDEX "ProjectCashReturnRegistration_projectId_receivedOn_idx"
  ON public."ProjectCashReturnRegistration"("projectId", "receivedOn");

CREATE INDEX "ProjectCashReturnRegistration_accountId_createdAt_idx"
  ON public."ProjectCashReturnRegistration"("accountId", "createdAt");

CREATE INDEX "ProjectCashReturnRegistration_linkedCompanyEntityId_idx"
  ON public."ProjectCashReturnRegistration"("linkedCompanyEntityId")
  WHERE "linkedCompanyEntityId" IS NOT NULL;

-- Extend FundAccountBalanceRegistration allowed kinds to include cash_return_receipt and cash_return_reversal.
ALTER TABLE public."FundAccountBalanceRegistration"
  DROP CONSTRAINT IF EXISTS "FundAccountBalanceRegistration_transfer_kind_check",
  ADD CONSTRAINT "FundAccountBalanceRegistration_transfer_kind_check" CHECK (
    ("kind" = 'opening' AND "transferId" IS NULL AND "approvalInstanceId" IS NULL AND "version" = 1 AND "previousRegistrationId" IS NULL AND "status" = 'confirmed')
    OR ("kind" = 'correction' AND "transferId" IS NULL AND "approvalInstanceId" IS NOT NULL AND "version" > 1 AND "previousRegistrationId" IS NOT NULL AND "status" IN ('pending_review', 'confirmed', 'returned', 'withdrawn'))
    OR ("kind" = 'transfer' AND "transferId" IS NOT NULL AND "approvalInstanceId" IS NULL AND "version" > 1 AND "previousRegistrationId" IS NOT NULL AND "status" = 'confirmed' AND "balanceYuan" IS NOT NULL)
    OR ("kind" IN ('advance_receipt', 'principal_return', 'operational_payment', 'payment_refund', 'payment_correction', 'employee_loan_disbursement', 'employee_loan_repayment', 'employee_loan_repayment_reversal', 'cash_return_receipt', 'cash_return_reversal') AND "transferId" IS NULL AND "approvalInstanceId" IS NULL AND "version" > 1 AND "previousRegistrationId" IS NOT NULL AND "status" = 'confirmed' AND "balanceYuan" IS NOT NULL)
  );

-- Enforce that cash_return_receipt / cash_return_reversal always target locked public_cash
-- under the current active comprehensive_director custodian with no pending correction review.
CREATE OR REPLACE FUNCTION public."jg_project_cash_return_predecessor"() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  known public."FundAccountBalanceRegistration";
BEGIN
  IF NEW."kind" NOT IN ('cash_return_receipt', 'cash_return_reversal') THEN
    RETURN NEW;
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM public."RegisteredFundAccount" account
    JOIN public."PublicCashCustody" custody ON custody."accountId" = account.id
    JOIN public."User" keeper ON keeper.id = custody."currentCustodianId" AND keeper."isActive"
    JOIN public."UserPosition" assignment ON assignment."userId" = keeper.id AND assignment."projectId" IS NULL
    JOIN public."Position" position ON position.id = assignment."positionId" AND position.key = 'comprehensive_director'
    WHERE account.id = NEW."accountId"
      AND account.kind = 'public_cash'
      AND account."scopeKey" = 'public_cash'
      AND account."companyEntityId" IS NULL
      AND account.xmin::text = (txid_current() % 4294967296)::text
      AND keeper.id = NEW."createdByUserId"
      AND NEW."confirmedByUserId" = NEW."createdByUserId"
  ) THEN
    RAISE EXCEPTION 'project cash return requires locked public_cash account and active comprehensive_director custodian' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO known
  FROM public."FundAccountBalanceRegistration"
  WHERE "accountId" = NEW."accountId" AND "status" = 'confirmed'
  ORDER BY "version" DESC
  LIMIT 1;
  IF known.id IS DISTINCT FROM NEW."previousRegistrationId"
    OR known."balanceYuan" IS NULL
    OR known."coveredExecutionIds" IS DISTINCT FROM NEW."coveredExecutionIds"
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

DROP TRIGGER IF EXISTS "FundAccountBalanceRegistration_cash_return_predecessor" ON public."FundAccountBalanceRegistration";
CREATE TRIGGER "FundAccountBalanceRegistration_cash_return_predecessor"
  BEFORE INSERT ON public."FundAccountBalanceRegistration"
  FOR EACH ROW EXECUTE FUNCTION public."jg_project_cash_return_predecessor"();

-- Deferred conservation guard for cash_return_receipt.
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
    registration_id := NEW.id;
  ELSE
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
  IF receipt."accountId" <> registered."accountId"
    OR receipt."createdByUserId" <> registered."createdByUserId"
    OR receipt."custodianUserId" <> receipt."createdByUserId"
    OR receipt."evidenceReference" <> registered."evidenceReference"
    OR receipt."payloadFingerprint" <> registered."payloadFingerprint"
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

DROP TRIGGER IF EXISTS "FundAccountBalanceRegistration_cash_return_receipt" ON public."FundAccountBalanceRegistration";
CREATE CONSTRAINT TRIGGER "FundAccountBalanceRegistration_cash_return_receipt"
  AFTER INSERT ON public."FundAccountBalanceRegistration"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_project_cash_return_receipt_check"();

DROP TRIGGER IF EXISTS "ProjectCashReturnRegistration_receipt_check" ON public."ProjectCashReturnRegistration";
CREATE CONSTRAINT TRIGGER "ProjectCashReturnRegistration_receipt_check"
  AFTER INSERT ON public."ProjectCashReturnRegistration"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_project_cash_return_receipt_check"();

-- Deferred conservation guard for cash_return_reversal.
CREATE OR REPLACE FUNCTION public."jg_project_cash_return_reversal_check"() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  registration_id TEXT;
  registered public."FundAccountBalanceRegistration";
  prior public."FundAccountBalanceRegistration";
  receipt public."ProjectCashReturnRegistration";
  expected_yuan NUMERIC(24,4);
  descendant_id TEXT;
  descendant_count INTEGER;
  descendant_amount NUMERIC(24,4);
  held_transfer_yuan NUMERIC(24,4);
  legacy_alloc_yuan NUMERIC(24,4);
BEGIN
  IF TG_TABLE_NAME = 'FundAccountBalanceRegistration' THEN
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
  IF receipt."accountId" <> registered."accountId"
    OR receipt."reversedByUserId" <> receipt."createdByUserId"
    OR receipt."reversedByUserId" <> registered."createdByUserId"
    OR registered."balanceYuan" < 0
    OR registered."balanceYuan" <> prior."balanceYuan" - expected_yuan THEN
    RAISE EXCEPTION 'project cash return reversal does not match registrant or balance conservation' USING ERRCODE = '23514';
  END IF;

  -- Locate the unique current descendant source batch of this cash return in prior registration.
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

  -- Reject reversal if held transfers or unallocated legacy payments consume any part of this batch lineage.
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

  -- Every prior row must map 1-to-1; only descendant_id is debited by expected_yuan.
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

DROP TRIGGER IF EXISTS "FundAccountBalanceRegistration_cash_return_reversal" ON public."FundAccountBalanceRegistration";
CREATE CONSTRAINT TRIGGER "FundAccountBalanceRegistration_cash_return_reversal"
  AFTER INSERT ON public."FundAccountBalanceRegistration"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_project_cash_return_reversal_check"();

DROP TRIGGER IF EXISTS "ProjectCashReturnRegistration_reversal_check" ON public."ProjectCashReturnRegistration";
CREATE CONSTRAINT TRIGGER "ProjectCashReturnRegistration_reversal_check"
  AFTER UPDATE ON public."ProjectCashReturnRegistration"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION public."jg_project_cash_return_reversal_check"();

-- Append-only immutability on ProjectCashReturnRegistration:
-- DELETE forbidden; UPDATE allowed strictly once to populate reversal columns.
CREATE OR REPLACE FUNCTION public."jg_project_cash_return_immutable"() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'project cash return registrations cannot be deleted' USING ERRCODE = '23514';
  END IF;
  IF OLD."reversedAt" IS NOT NULL THEN
    RAISE EXCEPTION 'reversed project cash return registration is permanently immutable' USING ERRCODE = '23514';
  END IF;
  IF NEW."reversedAt" IS NULL THEN
    RAISE EXCEPTION 'project cash return registration can only be updated for one-time reversal' USING ERRCODE = '23514';
  END IF;
  IF (to_jsonb(NEW) - ARRAY['reversedAt', 'reversedByUserId', 'reversalReason', 'reversalRegistrationId', 'reversalIdempotencyKey'])
    IS DISTINCT FROM
    (to_jsonb(OLD) - ARRAY['reversedAt', 'reversedByUserId', 'reversalReason', 'reversalRegistrationId', 'reversalIdempotencyKey']) THEN
    RAISE EXCEPTION 'project cash return core facts are immutable during reversal' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION public."jg_project_cash_return_immutable"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "ProjectCashReturnRegistration_immutable" ON public."ProjectCashReturnRegistration";
CREATE TRIGGER "ProjectCashReturnRegistration_immutable"
  BEFORE UPDATE OR DELETE ON public."ProjectCashReturnRegistration"
  FOR EACH ROW EXECUTE FUNCTION public."jg_project_cash_return_immutable"();

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'jiangkong_runtime') THEN
    GRANT SELECT, INSERT, UPDATE ON TABLE public."ProjectCashReturnRegistration" TO jiangkong_runtime;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'jiangkong_backup_reader') THEN
    GRANT SELECT ON TABLE public."ProjectCashReturnRegistration" TO jiangkong_backup_reader;
  END IF;
END $$;

-- Register ProjectCashReturnRegistration.evidenceFileId in the central file business binding guard.
SELECT pg_advisory_xact_lock(190731, 13);
DO $registry$
DECLARE
  old_oid oid := 'public.jg_file_business_binding_columns()'::regprocedure;
  owner_id oid;
  owner_name TEXT;
  original_acl aclitem[];
  installer TEXT := current_user;
  privilege RECORD;
BEGIN
  SELECT proowner, proacl INTO STRICT owner_id, original_acl FROM pg_proc WHERE oid = old_oid;
  SELECT rolname INTO STRICT owner_name FROM pg_roles WHERE oid = owner_id;
  IF EXISTS (SELECT 1 FROM aclexplode(coalesce(original_acl, acldefault('f', owner_id))) WHERE grantor <> owner_id) THEN
    RAISE EXCEPTION 'project cash return evidence cannot change a third-party file registry grant';
  END IF;

  EXECUTE format('SET LOCAL ROLE %I', owner_name);
  ALTER FUNCTION public.jg_file_business_binding_columns()
    RENAME TO jg_file_business_binding_columns_before_project_cash_return;
  EXECUTE $new_registry$
    CREATE FUNCTION public.jg_file_business_binding_columns()
    RETURNS TABLE ("tableName" TEXT, "columnName" TEXT, "exclusive" BOOLEAN)
    LANGUAGE sql STABLE PARALLEL SAFE SET search_path = pg_catalog, public AS $body$
      SELECT * FROM public.jg_file_business_binding_columns_before_project_cash_return()
      UNION ALL
      VALUES ('ProjectCashReturnRegistration', 'evidenceFileId', FALSE);
    $body$;
  $new_registry$;
  FOR privilege IN SELECT grantee FROM aclexplode(coalesce((SELECT proacl FROM pg_proc
    WHERE oid = 'public.jg_file_business_binding_columns()'::regprocedure), acldefault('f', owner_id)))
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.jg_file_business_binding_columns() FROM %s',
      CASE WHEN privilege.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(privilege.grantee)) END);
  END LOOP;
  FOR privilege IN SELECT grantee, is_grantable FROM aclexplode(coalesce(original_acl, acldefault('f', owner_id)))
  LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.jg_file_business_binding_columns() TO %s%s',
      CASE WHEN privilege.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(privilege.grantee)) END,
      CASE WHEN privilege.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END);
  END LOOP;
  EXECUTE format('SET LOCAL ROLE %I', installer);
END;
$registry$;

CREATE FUNCTION public.jg_project_cash_return_evidence_bound(candidate TEXT)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public."ProjectCashReturnRegistration" WHERE "evidenceFileId" = candidate
  );
$$;

REVOKE ALL ON FUNCTION public.jg_project_cash_return_evidence_bound(TEXT) FROM PUBLIC;

DO $file_guard$
DECLARE
  definition TEXT := pg_get_functiondef('public.jg_enforce_exclusive_file_business_binding()'::regprocedure);
  previous TEXT := E'      ELSE\n        EXECUTE format(\n';
  replacement TEXT := E'      ELSIF current_binding."tableName" = ''ProjectCashReturnRegistration''\n'
    || E'        AND current_binding."columnName" = ''evidenceFileId'' THEN\n'
    || E'        binding_exists := public.jg_project_cash_return_evidence_bound(candidate_file_id);\n'
    || previous;
BEGIN
  IF cardinality(string_to_array(definition, previous)) <> 2 THEN
    RAISE EXCEPTION 'project cash return evidence expected the current central binding guard';
  END IF;
  EXECUTE replace(definition, previous, replacement);
END;
$file_guard$;

CREATE FUNCTION public.jg_guard_project_cash_return_evidence() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW."evidenceFileId" IS NULL THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(190731, 13);
  IF public.jg_has_exclusive_file_business_binding(NEW."evidenceFileId") THEN
    RAISE EXCEPTION '该文件已绑定独占业务事实，不能再用于其他业务'
      USING ERRCODE = '23505', CONSTRAINT = 'exclusive_file_business_binding_guard';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.jg_guard_project_cash_return_evidence() FROM PUBLIC;

CREATE TRIGGER jg_efb_project_cash_return_evidence
BEFORE INSERT OR UPDATE OF "evidenceFileId" ON public."ProjectCashReturnRegistration"
FOR EACH ROW EXECUTE FUNCTION public.jg_guard_project_cash_return_evidence();

COMMIT;
