-- Batch 1:
-- 1. BusinessParty multi-tag categories and auto-creation source metadata.
-- 2. ProjectOwnerContract support for fixed/uncapped amounts, return/withdraw/void lifecycle,
--    contract_director direct recording & self-confirmation metadata, and ProjectOwnerContractSupplement.
-- 3. Allow contract_director to record ProjectAffiliateCompanyContract and record self-confirm metadata
--    on both ProjectAffiliateCompanyContract and ProjectAffiliateContractFact.
-- Leaves all 8 SHA-256-pinned tables and jg_file_business_binding_columns() untouched.

BEGIN;

-- 1. BusinessParty multi-tag categories & auto-creation provenance
ALTER TABLE public."BusinessParty"
  ADD COLUMN "categories" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "autoCreatedSource" TEXT;

ALTER TABLE public."BusinessParty"
  ADD CONSTRAINT "BusinessParty_categories_valid_check" CHECK (
    "categories" <@ ARRAY[
      'material_supplier',
      'equipment_lessor',
      'labor_subcontractor',
      'professional_subcontractor',
      'general_partner'
    ]::TEXT[]
  );

CREATE INDEX "BusinessParty_categories_gin_idx"
  ON public."BusinessParty" USING GIN ("categories");

-- 2. ProjectOwnerContract full lifecycle & uncapped amount support
ALTER TABLE public."ProjectOwnerContract"
  ALTER COLUMN "amountCents" DROP NOT NULL;

ALTER TABLE public."ProjectOwnerContract"
  ADD COLUMN "amountNature" TEXT NOT NULL DEFAULT 'fixed',
  ADD COLUMN "estimatedAmountCents" BIGINT,
  ADD COLUMN "recordedByRoleKey" TEXT,
  ADD COLUMN "selfConfirmed" BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN "selfConfirmReason" TEXT,
  ADD COLUMN "returnReason" TEXT,
  ADD COLUMN "returnedByUserId" TEXT,
  ADD COLUMN "returnedAt" TIMESTAMP(3),
  ADD COLUMN "withdrawnByUserId" TEXT,
  ADD COLUMN "withdrawnAt" TIMESTAMP(3),
  ADD COLUMN "withdrawReason" TEXT;

UPDATE public."ProjectOwnerContract"
SET "recordedByRoleKey" = 'contract_staff'
WHERE "recordedByRoleKey" IS NULL;

ALTER TABLE public."ProjectOwnerContract"
  DROP CONSTRAINT IF EXISTS "ProjectOwnerContract_amountCents_positive_check",
  DROP CONSTRAINT IF EXISTS "ProjectOwnerContract_status_check",
  DROP CONSTRAINT IF EXISTS "ProjectOwnerContract_external_confirmation_check";

ALTER TABLE public."ProjectOwnerContract"
  ADD CONSTRAINT "ProjectOwnerContract_amount_shape_check" CHECK (
    (
      "amountNature" = 'fixed'
      AND "amountCents" IS NOT NULL
      AND "amountCents" > 0
      AND "estimatedAmountCents" IS NULL
    )
    OR (
      "amountNature" = 'uncapped'
      AND "amountCents" IS NULL
      AND ("estimatedAmountCents" IS NULL OR "estimatedAmountCents" > 0)
    )
  ),
  ADD CONSTRAINT "ProjectOwnerContract_status_check" CHECK (
    "status" IN ('pending_confirm', 'effective', 'returned', 'withdrawn', 'voided')
  ),
  ADD CONSTRAINT "ProjectOwnerContract_external_confirmation_check" CHECK (
    "documentVersion" >= 1
    AND "fileContentSha256Snapshot" IS NOT NULL
    AND length("fileContentSha256Snapshot") = 64
    AND (
      (
        "status" IN ('pending_confirm', 'returned', 'withdrawn')
        AND "confirmedByUserId" IS NULL
        AND "confirmedAt" IS NULL
      )
      OR (
        "status" = 'effective'
        AND "confirmedByUserId" IS NOT NULL
        AND "confirmedAt" IS NOT NULL
      )
      OR (
        "status" = 'voided'
        AND "voidedAt" IS NOT NULL
        AND "voidedByUserId" IS NOT NULL
      )
    )
  ),
  ADD CONSTRAINT "ProjectOwnerContract_recorded_role_check" CHECK (
    "recordedByRoleKey" IS NULL OR "recordedByRoleKey" IN ('contract_staff', 'contract_director')
  ),
  ADD CONSTRAINT "ProjectOwnerContract_self_confirm_check" CHECK (
    "selfConfirmed" = FALSE
    OR (
      "selfConfirmed" = TRUE
      AND "confirmedByUserId" = "recordedByUserId"
      AND "selfConfirmReason" IS NOT NULL
      AND length(btrim("selfConfirmReason")) > 0
    )
  );

DROP INDEX IF EXISTS public."ProjectOwnerContract_projectId_contractCode_active_key";
CREATE UNIQUE INDEX "ProjectOwnerContract_projectId_contractCode_active_key"
  ON public."ProjectOwnerContract"("projectId", "contractCode")
  WHERE "voidedAt" IS NULL AND "status" IN ('pending_confirm', 'effective');

DROP INDEX IF EXISTS public."ProjectOwnerContract_fileId_active_key";
CREATE UNIQUE INDEX "ProjectOwnerContract_fileId_active_key"
  ON public."ProjectOwnerContract"("fileId")
  WHERE "voidedAt" IS NULL AND "status" IN ('pending_confirm', 'effective');

-- 3. ProjectOwnerContractSupplement table
CREATE TABLE public."ProjectOwnerContractSupplement" (
  "id" TEXT NOT NULL,
  "projectId" TEXT NOT NULL,
  "ownerContractId" TEXT NOT NULL,
  "supplementCode" TEXT NOT NULL,
  "supplementName" TEXT NOT NULL,
  "signedAt" TIMESTAMP(3) NOT NULL,
  "changeDirection" TEXT NOT NULL,
  "amountDeltaCents" BIGINT NOT NULL,
  "summary" TEXT NOT NULL,
  "fileId" TEXT NOT NULL,
  "documentVersion" INTEGER NOT NULL DEFAULT 1,
  "fileContentSha256Snapshot" TEXT NOT NULL,
  "recordedByUserId" TEXT NOT NULL,
  "recordedByRoleKey" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'pending_confirm',
  "confirmedByUserId" TEXT,
  "confirmedAt" TIMESTAMP(3),
  "selfConfirmed" BOOLEAN NOT NULL DEFAULT FALSE,
  "selfConfirmReason" TEXT,
  "returnReason" TEXT,
  "returnedByUserId" TEXT,
  "returnedAt" TIMESTAMP(3),
  "withdrawnByUserId" TEXT,
  "withdrawnAt" TIMESTAMP(3),
  "withdrawReason" TEXT,
  "voidedAt" TIMESTAMP(3),
  "voidedByUserId" TEXT,
  "voidReason" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "ProjectOwnerContractSupplement_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ProjectOwnerContractSupplement_ownerContractId_fkey"
    FOREIGN KEY ("ownerContractId") REFERENCES public."ProjectOwnerContract"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ProjectOwnerContractSupplement_fileId_fkey"
    FOREIGN KEY ("fileId") REFERENCES public."FileObject"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "ProjectOwnerContractSupplement_business_check" CHECK (
    length(btrim("supplementCode")) > 0
    AND length(btrim("supplementName")) > 0
    AND length(btrim("summary")) > 0
    AND "documentVersion" >= 1
    AND length("fileContentSha256Snapshot") = 64
    AND "recordedByRoleKey" IN ('contract_staff', 'contract_director')
    AND "changeDirection" IN ('increase', 'decrease', 'unchanged')
    AND (
      ("changeDirection" IN ('increase', 'decrease') AND "amountDeltaCents" > 0)
      OR ("changeDirection" = 'unchanged' AND "amountDeltaCents" = 0)
    )
    AND "status" IN ('pending_confirm', 'effective', 'returned', 'withdrawn', 'voided')
    AND (
      (
        "status" IN ('pending_confirm', 'returned', 'withdrawn')
        AND "confirmedByUserId" IS NULL
        AND "confirmedAt" IS NULL
      )
      OR (
        "status" = 'effective'
        AND "confirmedByUserId" IS NOT NULL
        AND "confirmedAt" IS NOT NULL
      )
      OR (
        "status" = 'voided'
        AND "voidedAt" IS NOT NULL
        AND "voidedByUserId" IS NOT NULL
      )
    )
    AND (
      "selfConfirmed" = FALSE
      OR (
        "selfConfirmed" = TRUE
        AND "confirmedByUserId" = "recordedByUserId"
        AND "selfConfirmReason" IS NOT NULL
        AND length(btrim("selfConfirmReason")) > 0
      )
    )
  )
);

CREATE INDEX "ProjectOwnerContractSupplement_ownerContractId_signedAt_idx"
  ON public."ProjectOwnerContractSupplement"("ownerContractId", "signedAt");
CREATE INDEX "ProjectOwnerContractSupplement_projectId_status_idx"
  ON public."ProjectOwnerContractSupplement"("projectId", "status");
CREATE INDEX "ProjectOwnerContractSupplement_fileId_idx"
  ON public."ProjectOwnerContractSupplement"("fileId");
CREATE UNIQUE INDEX "ProjectOwnerContractSupplement_ownerContractId_code_active_key"
  ON public."ProjectOwnerContractSupplement"("ownerContractId", "supplementCode")
  WHERE "voidedAt" IS NULL AND "status" IN ('pending_confirm', 'effective');
CREATE UNIQUE INDEX "ProjectOwnerContractSupplement_fileId_active_key"
  ON public."ProjectOwnerContractSupplement"("fileId")
  WHERE "voidedAt" IS NULL AND "status" IN ('pending_confirm', 'effective');

CREATE FUNCTION public."jg_guard_owner_contract_supplement_file_binding_v1"()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  candidate_file_id TEXT;
  previous_file_id TEXT;
BEGIN
  candidate_file_id := NEW."fileId";
  previous_file_id := CASE WHEN TG_OP = 'UPDATE' THEN OLD."fileId" ELSE NULL END;

  IF candidate_file_id IS NULL OR (TG_OP = 'UPDATE' AND candidate_file_id = previous_file_id) THEN
    RETURN NEW;
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(190731, 13);

  IF EXISTS (
    SELECT 1 FROM public."FileObject" f
    WHERE f."id" = candidate_file_id AND f."supersedesFileObjectId" IS NOT NULL
  ) OR EXISTS (
    SELECT 1 FROM public."FileObject" f
    WHERE f."supersedesFileObjectId" = candidate_file_id
  ) THEN
    RAISE EXCEPTION '文件已被替换或属于替换链文件，不能绑定到业主主合同补充协议' USING ERRCODE = '23514';
  END IF;

  IF pg_catalog.to_regprocedure('public.jg_has_exclusive_file_business_binding(text)') IS NOT NULL
     AND pg_catalog.has_function_privilege(
       current_user,
       'public.jg_has_exclusive_file_business_binding(text)',
       'EXECUTE'
     )
     AND public.jg_has_exclusive_file_business_binding(candidate_file_id)
  THEN
    RAISE EXCEPTION '该文件已被其他独占业务记录绑定，不能重复用于业主主合同补充协议' USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public."ProjectOwnerContract" c
    WHERE c."fileId" = candidate_file_id AND c."voidedAt" IS NULL AND c."status" IN ('pending_confirm', 'effective')
  ) THEN
    RAISE EXCEPTION '该文件已绑定到业主主合同，不能重复用于补充协议' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public."jg_guard_owner_contract_supplement_file_binding_v1"() FROM PUBLIC;

CREATE TRIGGER "ProjectOwnerContractSupplement_file_binding_guard_v1"
  BEFORE INSERT OR UPDATE OF "fileId" ON public."ProjectOwnerContractSupplement"
  FOR EACH ROW EXECUTE FUNCTION public."jg_guard_owner_contract_supplement_file_binding_v1"();

-- 4. Allow contract_director to record upward & off-book post-sign contracts with self-confirm metadata
ALTER TABLE public."ProjectAffiliateCompanyContract"
  ADD COLUMN "selfConfirmed" BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN "selfConfirmReason" TEXT;

ALTER TABLE public."ProjectAffiliateCompanyContract"
  DROP CONSTRAINT IF EXISTS "ProjectAffiliateCompanyContract_business_check";

ALTER TABLE public."ProjectAffiliateCompanyContract"
  ADD CONSTRAINT "ProjectAffiliateCompanyContract_business_check" CHECK (
    length(btrim("contractReference")) > 0
    AND length(btrim("contractName")) > 0
    AND length(btrim("rightsObligationsSummary")) > 0
    AND length(btrim("affiliateNameSnapshot")) > 0
    AND length(btrim("companyEntityNameSnapshot")) > 0
    AND length(btrim("companyEntityCreditCodeSnapshot")) > 0
    AND "documentVersion" >= 1
    AND "recordedByRoleKey" IN ('contract_staff', 'contract_director')
    AND "status" IN ('pending_confirm', 'confirmed')
  ),
  ADD CONSTRAINT "ProjectAffiliateCompanyContract_self_confirm_check" CHECK (
    "selfConfirmed" = FALSE
    OR (
      "selfConfirmed" = TRUE
      AND "confirmedByUserId" = "recordedByUserId"
      AND "selfConfirmReason" IS NOT NULL
      AND length(btrim("selfConfirmReason")) > 0
    )
  );

ALTER TABLE public."ProjectAffiliateContractFact"
  ADD COLUMN "selfConfirmed" BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN "selfConfirmReason" TEXT;

ALTER TABLE public."ProjectAffiliateContractFact"
  ADD CONSTRAINT "ProjectAffiliateContractFact_self_confirm_check" CHECK (
    "selfConfirmed" = FALSE
    OR (
      "selfConfirmed" = TRUE
      AND "confirmedByUserId" = "recordedByUserId"
      AND "selfConfirmReason" IS NOT NULL
      AND length(btrim("selfConfirmReason")) > 0
    )
  );

-- 5. Least-privilege grants for production restricted roles
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'jiangkong_runtime') THEN
    GRANT SELECT, INSERT, UPDATE ON TABLE public."ProjectOwnerContractSupplement" TO jiangkong_runtime;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'jiangkong_backup_reader') THEN
    GRANT SELECT ON TABLE public."ProjectOwnerContractSupplement" TO jiangkong_backup_reader;
  END IF;
END $$;

COMMIT;
