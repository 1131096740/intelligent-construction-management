-- Batch 2: Pre-seal document-upload approval workflow for off-book (BW-) and upward (DS-) contracts.
-- Creates standalone ExternalContractApplication and ExternalContractApplicationFile tables,
-- plus sourceMode/approvalApplicationId traceability columns on ProjectAffiliateContractFact
-- and ProjectAffiliateCompanyContract.
-- Leaves all 8 SHA-256-pinned tables and jg_file_business_binding_columns() untouched.

BEGIN;

-- 1. Source traceability on authoritative off-book & upward contract ledgers
ALTER TABLE public."ProjectAffiliateContractFact"
  ADD COLUMN "sourceMode" TEXT NOT NULL DEFAULT 'post_sign_record',
  ADD COLUMN "approvalApplicationId" TEXT;

ALTER TABLE public."ProjectAffiliateContractFact"
  ADD CONSTRAINT "ProjectAffiliateContractFact_source_mode_check" CHECK (
    "sourceMode" IN ('post_sign_record', 'approved_new_contract')
  );

CREATE UNIQUE INDEX "ProjectAffiliateContractFact_approvalApplicationId_key"
  ON public."ProjectAffiliateContractFact"("approvalApplicationId")
  WHERE "approvalApplicationId" IS NOT NULL;

ALTER TABLE public."ProjectAffiliateCompanyContract"
  ADD COLUMN "sourceMode" TEXT NOT NULL DEFAULT 'post_sign_record',
  ADD COLUMN "approvalApplicationId" TEXT;

ALTER TABLE public."ProjectAffiliateCompanyContract"
  ADD CONSTRAINT "ProjectAffiliateCompanyContract_source_mode_check" CHECK (
    "sourceMode" IN ('post_sign_record', 'approved_new_contract')
  );

CREATE UNIQUE INDEX "ProjectAffiliateCompanyContract_approvalApplicationId_key"
  ON public."ProjectAffiliateCompanyContract"("approvalApplicationId")
  WHERE "approvalApplicationId" IS NOT NULL;

-- 2. Standalone approval/seal/archive table for off-book (BW-) and upward (DS-) new contracts
CREATE TABLE public."ExternalContractApplication" (
  "id" TEXT NOT NULL,
  "applicationCode" TEXT NOT NULL,
  "paperContractNumber" TEXT,
  "applicationType" TEXT NOT NULL,
  "projectId" TEXT NOT NULL,
  "contractTypeKey" TEXT NOT NULL,
  "contractName" TEXT NOT NULL,
  "affiliateAssignmentId" TEXT NOT NULL,
  "affiliateBusinessPartyVersionId" TEXT NOT NULL,
  "affiliateNameSnapshot" TEXT NOT NULL,
  "affiliateCreditCodeSnapshot" TEXT,
  "counterpartyName" TEXT NOT NULL,
  "counterpartyVersionId" TEXT,
  "counterpartyContactName" TEXT,
  "counterpartyContactPhone" TEXT,
  "counterpartyBankName" TEXT,
  "counterpartyBankAccountName" TEXT,
  "counterpartyBankAccountNo" TEXT,
  "companyEntityId" TEXT,
  "companyEntityVersionId" TEXT,
  "companyEntityNameSnapshot" TEXT,
  "companyEntityCreditCodeSnapshot" TEXT,
  "companyEntityRegisteredAddressSnapshot" TEXT,
  "amountNature" TEXT NOT NULL,
  "amountCents" BIGINT,
  "taxRateBps" INTEGER,
  "summary" TEXT NOT NULL,
  "paymentTermsSummary" TEXT,
  "advanceAllowed" BOOLEAN NOT NULL DEFAULT FALSE,
  "advanceLimitCents" BIGINT,
  "advanceTermsSummary" TEXT,
  "status" TEXT NOT NULL DEFAULT 'draft',
  "applicantUserId" TEXT NOT NULL,
  "applicantRoleKey" TEXT NOT NULL,
  "approvalInstanceId" TEXT,
  "submittedAt" TIMESTAMP(3),
  "approvedAt" TIMESTAMP(3),
  "sealConfirmedByUserId" TEXT,
  "sealConfirmedAt" TIMESTAMP(3),
  "sealComment" TEXT,
  "signedAt" TIMESTAMP(3),
  "archiveUploadedByUserId" TEXT,
  "archiveUploadedAt" TIMESTAMP(3),
  "archiveConfirmedByUserId" TEXT,
  "archiveConfirmedAt" TIMESTAMP(3),
  "archiveSelfConfirmed" BOOLEAN NOT NULL DEFAULT FALSE,
  "archiveSelfConfirmReason" TEXT,
  "materializedAffiliateFactId" TEXT,
  "materializedAffiliateCompanyContractId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "ExternalContractApplication_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ExternalContractApplication_applicationCode_key" UNIQUE ("applicationCode"),
  CONSTRAINT "ExternalContractApplication_materializedAffiliateFactId_key" UNIQUE ("materializedAffiliateFactId"),
  CONSTRAINT "ExternalContractApplication_materializedAffiliateCompanyContractId_key" UNIQUE ("materializedAffiliateCompanyContractId"),
  CONSTRAINT "ExternalContractApplication_projectId_fkey"
    FOREIGN KEY ("projectId") REFERENCES public."Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ExternalContractApplication_materializedAffiliateFactId_fkey"
    FOREIGN KEY ("materializedAffiliateFactId") REFERENCES public."ProjectAffiliateContractFact"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ExternalContractApplication_materializedAffiliateCompanyContractId_fkey"
    FOREIGN KEY ("materializedAffiliateCompanyContractId") REFERENCES public."ProjectAffiliateCompanyContract"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ExternalContractApplication_business_check" CHECK (
    length(btrim("applicationCode")) > 0
    AND "applicationType" IN ('outside', 'upward')
    AND "contractTypeKey" IN (
      'material_purchase',
      'equipment_rental',
      'labor_subcontract',
      'professional_subcontract',
      'generic_contract',
      'general_settlement',
      'general_direct_payment'
    )
    AND length(btrim("contractName")) > 0
    AND length(btrim("affiliateNameSnapshot")) > 0
    AND length(btrim("counterpartyName")) > 0
    AND length(btrim("summary")) > 0
    AND "amountNature" IN ('fixed', 'uncapped')
    AND (
      ("amountNature" = 'fixed' AND "amountCents" IS NOT NULL AND "amountCents" > 0)
      OR ("amountNature" = 'uncapped' AND "amountCents" IS NULL)
    )
    AND ("taxRateBps" IS NULL OR ("taxRateBps" >= 0 AND "taxRateBps" <= 10000))
    AND "applicantRoleKey" IN ('contract_staff', 'contract_director')
    AND "status" IN (
      'draft',
      'in_approval',
      'returned_for_revision',
      'rejected',
      'abandoned',
      'approved_pending_seal',
      'seal_approved_pending_archive',
      'pending_archive_confirm',
      'effective'
    )
    AND (
      ("applicationType" = 'outside' AND "companyEntityId" IS NULL AND "status" <> 'approved_pending_seal')
      OR (
        "applicationType" = 'upward'
        AND "companyEntityId" IS NOT NULL
        AND "companyEntityVersionId" IS NOT NULL
        AND "companyEntityNameSnapshot" IS NOT NULL
        AND "companyEntityCreditCodeSnapshot" IS NOT NULL
      )
    )
    AND (
      "advanceAllowed" = FALSE
      OR (
        "applicationType" = 'outside'
        AND "contractTypeKey" <> 'general_direct_payment'
        AND "advanceLimitCents" IS NOT NULL
        AND "advanceLimitCents" > 0
        AND "advanceTermsSummary" IS NOT NULL
        AND length(btrim("advanceTermsSummary")) > 0
      )
    )
    AND (
      "status" <> 'effective'
      OR (
        "applicationType" = 'outside'
        AND "materializedAffiliateFactId" IS NOT NULL
        AND "materializedAffiliateCompanyContractId" IS NULL
      )
      OR (
        "applicationType" = 'upward'
        AND "materializedAffiliateCompanyContractId" IS NOT NULL
        AND "materializedAffiliateFactId" IS NULL
      )
    )
  )
);

CREATE INDEX "ExternalContractApplication_projectId_status_createdAt_idx"
  ON public."ExternalContractApplication"("projectId", "status", "createdAt");
CREATE INDEX "ExternalContractApplication_applicationType_status_createdAt_idx"
  ON public."ExternalContractApplication"("applicationType", "status", "createdAt");
CREATE INDEX "ExternalContractApplication_applicantUserId_createdAt_idx"
  ON public."ExternalContractApplication"("applicantUserId", "createdAt");

-- 3. Attached draft documents & final mutually-signed scans
CREATE TABLE public."ExternalContractApplicationFile" (
  "id" TEXT NOT NULL,
  "applicationId" TEXT NOT NULL,
  "fileRole" TEXT NOT NULL,
  "fileId" TEXT NOT NULL,
  "displayOrder" INTEGER NOT NULL DEFAULT 0,
  "uploadedByUserId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "ExternalContractApplicationFile_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ExternalContractApplicationFile_applicationId_fkey"
    FOREIGN KEY ("applicationId") REFERENCES public."ExternalContractApplication"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ExternalContractApplicationFile_fileId_fkey"
    FOREIGN KEY ("fileId") REFERENCES public."FileObject"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "ExternalContractApplicationFile_role_check" CHECK (
    "fileRole" IN ('draft_document', 'signed_archive')
    AND "displayOrder" >= 0
  )
);

CREATE UNIQUE INDEX "ExternalContractApplicationFile_applicationId_fileRole_fileId_key"
  ON public."ExternalContractApplicationFile"("applicationId", "fileRole", "fileId");
CREATE INDEX "ExternalContractApplicationFile_fileId_idx"
  ON public."ExternalContractApplicationFile"("fileId");

CREATE FUNCTION public."jg_guard_external_contract_app_file_v1"()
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
    RAISE EXCEPTION '文件已被替换或属于替换链文件，不能绑定到新签表外或对上合同申请' USING ERRCODE = '23514';
  END IF;

  IF pg_catalog.to_regprocedure('public.jg_has_exclusive_file_business_binding(text)') IS NOT NULL
     AND pg_catalog.has_function_privilege(
       current_user,
       'public.jg_has_exclusive_file_business_binding(text)',
       'EXECUTE'
     )
     AND public.jg_has_exclusive_file_business_binding(candidate_file_id)
  THEN
    RAISE EXCEPTION '该文件已被其他独占业务记录绑定，不能重复用于新签表外或对上合同申请' USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public."ExternalContractApplicationFile" other
    WHERE other."fileId" = candidate_file_id
      AND other."applicationId" <> NEW."applicationId"
  ) THEN
    RAISE EXCEPTION '该文件已被其他表外或对上合同申请绑定，不能跨申请复用' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public."jg_guard_external_contract_app_file_v1"() FROM PUBLIC;

CREATE TRIGGER "ExternalContractApplicationFile_file_binding_guard_v1"
  BEFORE INSERT OR UPDATE OF "fileId" ON public."ExternalContractApplicationFile"
  FOR EACH ROW EXECUTE FUNCTION public."jg_guard_external_contract_app_file_v1"();

-- 4. Idempotent least-privilege grants for production restricted roles
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'jiangkong_runtime') THEN
    GRANT SELECT, INSERT, UPDATE ON TABLE public."ExternalContractApplication" TO jiangkong_runtime;
    GRANT SELECT, INSERT, DELETE ON TABLE public."ExternalContractApplicationFile" TO jiangkong_runtime;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'jiangkong_backup_reader') THEN
    GRANT SELECT ON TABLE public."ExternalContractApplication" TO jiangkong_backup_reader;
    GRANT SELECT ON TABLE public."ExternalContractApplicationFile" TO jiangkong_backup_reader;
  END IF;
END $$;

COMMIT;
