BEGIN;

-- =============================================================================
-- Migration #405: Self-operated general contractor (自营总包) foundation
--
-- Preserves all #404 (20261216180000_owner_settlement_payment_1step_and_history)
-- invariants:
--   - Historical owner settlement dates before Project.operatingLedgerEffectiveDate
--     remain allowed in requireProjectOwnerSettlementSource().
--   - Written confirmed owner_payment_to_affiliate rows without optional signature
--     snapshot remain allowed in ProjectUpstreamFundFact_business_check.
--
-- Red-line invariants strictly preserved:
--   1. ZERO triggers added, modified, or dropped on the 8 sealed tables
--      (Project, Contract, ContractVersion, PaymentTermsVersion,
--       ContractArchiveFile, ContractArchiveEvidenceFile,
--       ContractDraftAttachment, FileObject).
--   2. NEVER modifies validateOperatingFactReferences() or any
--      jg_pol275_owner-owned ClearingReconciliation* table.
--   3. Preserves all 30 existing non-opening/correction/transfer kinds in
--      FundAccountBalanceRegistration_transfer_kind_check (#399) and all 6
--      branches of OperatingFact/OperatingImpactEntry_numeric_protocol_check
--      and requireOperatingImpactMoneyProtocol() through 20261129019000.
--   4. All new and modified trigger functions use explicit search_path and
--      REVOKE ALL FROM PUBLIC.
-- =============================================================================

-- =============================================================================
-- 1. Project: additive contracting-mode columns, constraints, composite UNIQUEs
--    and accurate backfill of legacy projects (zero triggers on Project).
-- =============================================================================
ALTER TABLE public."Project"
  ADD COLUMN IF NOT EXISTS "contractingMode" TEXT NOT NULL DEFAULT 'unconfigured',
  ADD COLUMN IF NOT EXISTS "generalContractorCompanyEntityId" TEXT,
  ADD COLUMN IF NOT EXISTS "generalContractorCompanyEntityVersionId" TEXT;

ALTER TABLE public."Project"
  DROP CONSTRAINT IF EXISTS "Project_contractingMode_check",
  ADD CONSTRAINT "Project_contractingMode_check" CHECK (
    "contractingMode" IN ('unconfigured', 'external_construction_enterprise', 'self_operated')
  ),
  DROP CONSTRAINT IF EXISTS "Project_general_contractor_mode_check",
  ADD CONSTRAINT "Project_general_contractor_mode_check" CHECK (
    (
      "contractingMode" = 'self_operated'
      AND "generalContractorCompanyEntityId" IS NOT NULL
      AND "generalContractorCompanyEntityVersionId" IS NOT NULL
    )
    OR (
      "contractingMode" IN ('unconfigured', 'external_construction_enterprise')
      AND "generalContractorCompanyEntityId" IS NULL
      AND "generalContractorCompanyEntityVersionId" IS NULL
    )
  );

DO $project_constraints$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conname = 'Project_generalContractorCompanyEntityId_fkey'
      AND conrelid = 'public."Project"'::regclass
  ) THEN
    ALTER TABLE public."Project"
      ADD CONSTRAINT "Project_generalContractorCompanyEntityId_fkey"
      FOREIGN KEY ("generalContractorCompanyEntityId")
      REFERENCES public."CompanyEntity"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conname = 'Project_generalContractorCompanyEntityVersionId_fkey'
      AND conrelid = 'public."Project"'::regclass
  ) THEN
    ALTER TABLE public."Project"
      ADD CONSTRAINT "Project_generalContractorCompanyEntityVersionId_fkey"
      FOREIGN KEY ("generalContractorCompanyEntityVersionId")
      REFERENCES public."CompanyEntityVersion"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conname = 'Project_id_contractingMode_key'
      AND conrelid = 'public."Project"'::regclass
  ) THEN
    ALTER TABLE public."Project"
      ADD CONSTRAINT "Project_id_contractingMode_key"
      UNIQUE ("id", "contractingMode");
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conname = 'Project_id_generalContractorCompanyEntityId_key'
      AND conrelid = 'public."Project"'::regclass
  ) THEN
    ALTER TABLE public."Project"
      ADD CONSTRAINT "Project_id_generalContractorCompanyEntityId_key"
      UNIQUE ("id", "generalContractorCompanyEntityId");
  END IF;
END $project_constraints$;

CREATE INDEX IF NOT EXISTS "Project_generalContractorCompanyEntityId_idx"
  ON public."Project"("generalContractorCompanyEntityId");

-- Accurate backfill: only projects that already carry external construction
-- enterprise assignments, locks, operating ledger activation, or historical
-- contract/settlement/ledger facts become 'external_construction_enterprise'.
-- Blank unconfigured projects remain 'unconfigured' for one-time mode selection.
UPDATE public."Project" AS p
SET "contractingMode" = 'external_construction_enterprise'
WHERE p."contractingMode" = 'unconfigured'
  AND (
    p."constructionEnterpriseLockedAt" IS NOT NULL
    OR p."operatingLedgerEffectiveDate" IS NOT NULL
    OR EXISTS (SELECT 1 FROM public."ProjectAffiliateAssignment" a WHERE a."projectId" = p."id")
    OR EXISTS (SELECT 1 FROM public."Contract" c WHERE c."projectId" = p."id")
    OR EXISTS (SELECT 1 FROM public."ProjectOwnerContract" oc WHERE oc."projectId" = p."id")
    OR EXISTS (SELECT 1 FROM public."OperatingFact" f WHERE f."projectId" = p."id")
    OR EXISTS (SELECT 1 FROM public."ProjectUpstreamFundFact" uff WHERE uff."projectId" = p."id")
    OR EXISTS (SELECT 1 FROM public."ProjectUpstreamSettlement" us WHERE us."projectId" = p."id")
    OR EXISTS (SELECT 1 FROM public."ProjectOwnerSettlementEntry" ose WHERE ose."projectId" = p."id")
  );

-- =============================================================================
-- 2. ProjectAffiliateAssignment (unsealed): self_operated_anchor support,
--    composite ON UPDATE RESTRICT FKs to lock Project mode without touching
--    Project triggers, and BEFORE INSERT/UPDATE/DELETE guard trigger.
-- =============================================================================
ALTER TABLE public."ProjectAffiliateAssignment"
  ADD COLUMN IF NOT EXISTS "assignmentKind" TEXT NOT NULL DEFAULT 'external_affiliate',
  ADD COLUMN IF NOT EXISTS "projectContractingMode" TEXT NOT NULL DEFAULT 'external_construction_enterprise',
  ADD COLUMN IF NOT EXISTS "sourceCompanyEntityId" TEXT,
  ADD COLUMN IF NOT EXISTS "sourceCompanyEntityVersionId" TEXT;

ALTER TABLE public."ProjectAffiliateAssignment"
  DROP CONSTRAINT IF EXISTS "ProjectAffiliateAssignment_assignmentKind_check",
  ADD CONSTRAINT "ProjectAffiliateAssignment_assignmentKind_check" CHECK (
    "assignmentKind" IN ('external_affiliate', 'self_operated_anchor')
  ),
  DROP CONSTRAINT IF EXISTS "ProjectAffiliateAssignment_mode_binding_check",
  ADD CONSTRAINT "ProjectAffiliateAssignment_mode_binding_check" CHECK (
    (
      "assignmentKind" = 'external_affiliate'
      AND "projectContractingMode" = 'external_construction_enterprise'
      AND "sourceCompanyEntityId" IS NULL
      AND "sourceCompanyEntityVersionId" IS NULL
    )
    OR (
      "assignmentKind" = 'self_operated_anchor'
      AND "projectContractingMode" = 'self_operated'
      AND "sourceCompanyEntityId" IS NOT NULL
      AND "sourceCompanyEntityVersionId" IS NOT NULL
      AND "businessPartyId" = "sourceCompanyEntityId"
      AND "businessPartyVersionId" = "sourceCompanyEntityVersionId"
    )
  );

CREATE INDEX IF NOT EXISTS "ProjectAffiliateAssignment_projectId_assignmentKind_idx"
  ON public."ProjectAffiliateAssignment"("projectId", "assignmentKind");

CREATE INDEX IF NOT EXISTS "ProjectAffiliateAssignment_sourceCompanyEntityId_idx"
  ON public."ProjectAffiliateAssignment"("sourceCompanyEntityId");

DO $paa_fks$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conname = 'ProjectAffiliateAssignment_sourceCompanyEntityId_fkey'
      AND conrelid = 'public."ProjectAffiliateAssignment"'::regclass
  ) THEN
    ALTER TABLE public."ProjectAffiliateAssignment"
      ADD CONSTRAINT "ProjectAffiliateAssignment_sourceCompanyEntityId_fkey"
      FOREIGN KEY ("sourceCompanyEntityId")
      REFERENCES public."CompanyEntity"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conname = 'ProjectAffiliateAssignment_sourceCompanyEntityVersionId_fkey'
      AND conrelid = 'public."ProjectAffiliateAssignment"'::regclass
  ) THEN
    ALTER TABLE public."ProjectAffiliateAssignment"
      ADD CONSTRAINT "ProjectAffiliateAssignment_sourceCompanyEntityVersionId_fkey"
      FOREIGN KEY ("sourceCompanyEntityVersionId")
      REFERENCES public."CompanyEntityVersion"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conname = 'ProjectAffiliateAssignment_project_mode_fkey'
      AND conrelid = 'public."ProjectAffiliateAssignment"'::regclass
  ) THEN
    ALTER TABLE public."ProjectAffiliateAssignment"
      ADD CONSTRAINT "ProjectAffiliateAssignment_project_mode_fkey"
      FOREIGN KEY ("projectId", "projectContractingMode")
      REFERENCES public."Project"("id", "contractingMode")
      ON UPDATE RESTRICT ON DELETE RESTRICT;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conname = 'ProjectAffiliateAssignment_project_gc_fkey'
      AND conrelid = 'public."ProjectAffiliateAssignment"'::regclass
  ) THEN
    ALTER TABLE public."ProjectAffiliateAssignment"
      ADD CONSTRAINT "ProjectAffiliateAssignment_project_gc_fkey"
      FOREIGN KEY ("projectId", "sourceCompanyEntityId")
      REFERENCES public."Project"("id", "generalContractorCompanyEntityId")
      ON UPDATE RESTRICT ON DELETE RESTRICT;
  END IF;
END $paa_fks$;

CREATE OR REPLACE FUNCTION public."jg_guard_project_affiliate_contracting_mode_v1"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  project_row public."Project"%ROWTYPE;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."assignmentKind" = 'self_operated_anchor' THEN
      RAISE EXCEPTION '自营总包锚点不可删除' USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW."assignmentKind" IS DISTINCT FROM OLD."assignmentKind"
      OR NEW."projectContractingMode" IS DISTINCT FROM OLD."projectContractingMode"
      OR NEW."sourceCompanyEntityId" IS DISTINCT FROM OLD."sourceCompanyEntityId"
      OR NEW."sourceCompanyEntityVersionId" IS DISTINCT FROM OLD."sourceCompanyEntityVersionId" THEN
      RAISE EXCEPTION '项目承建模式、锚点类型及总包公司来源字段不可修改' USING ERRCODE = '23514';
    END IF;
    IF OLD."assignmentKind" = 'self_operated_anchor' AND (
      NEW."projectId" IS DISTINCT FROM OLD."projectId"
      OR NEW."businessPartyId" IS DISTINCT FROM OLD."businessPartyId"
      OR NEW."businessPartyVersionId" IS DISTINCT FROM OLD."businessPartyVersionId"
      OR NEW."endedAt" IS NOT NULL
    ) THEN
      RAISE EXCEPTION '自营总包锚点不可更换或结束' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  -- TG_OP = 'INSERT'
  SELECT p.* INTO project_row
  FROM public."Project" p
  WHERE p."id" = NEW."projectId"
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION '关联项目不存在' USING ERRCODE = '23503';
  END IF;

  IF NEW."assignmentKind" = 'external_affiliate' THEN
    IF NEW."projectContractingMode" IS DISTINCT FROM 'external_construction_enterprise' THEN
      RAISE EXCEPTION '外部施工企业映射必须绑定 external_construction_enterprise 模式' USING ERRCODE = '23514';
    END IF;
    IF project_row."contractingMode" = 'self_operated' THEN
      RAISE EXCEPTION '自营总包项目不可绑定外部施工企业' USING ERRCODE = '23514';
    END IF;
    IF project_row."contractingMode" = 'unconfigured' THEN
      UPDATE public."Project"
      SET "contractingMode" = 'external_construction_enterprise'
      WHERE "id" = NEW."projectId"
        AND "contractingMode" = 'unconfigured';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW."assignmentKind" = 'self_operated_anchor' THEN
    IF project_row."contractingMode" IS DISTINCT FROM 'self_operated'
      OR NEW."projectContractingMode" IS DISTINCT FROM 'self_operated'
      OR NEW."endedAt" IS NOT NULL
      OR NEW."sourceCompanyEntityId" IS NULL
      OR NEW."sourceCompanyEntityVersionId" IS NULL
      OR NEW."sourceCompanyEntityId" IS DISTINCT FROM project_row."generalContractorCompanyEntityId"
      OR NEW."sourceCompanyEntityVersionId" IS DISTINCT FROM project_row."generalContractorCompanyEntityVersionId"
      OR NEW."businessPartyId" IS DISTINCT FROM NEW."sourceCompanyEntityId"
      OR NEW."businessPartyVersionId" IS DISTINCT FROM NEW."sourceCompanyEntityVersionId" THEN
      RAISE EXCEPTION '自营总包锚点必须与项目的自营总包公司及版本精确一致' USING ERRCODE = '23514';
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM public."CompanyEntityVersion" v
      WHERE v."id" = NEW."sourceCompanyEntityVersionId"
        AND v."companyEntityId" = NEW."sourceCompanyEntityId"
    ) THEN
      RAISE EXCEPTION '自营总包锚点引用的我方公司版本与公司主体不匹配' USING ERRCODE = '23514';
    END IF;

    IF EXISTS (
      SELECT 1 FROM public."ProjectAffiliateAssignment" a
      WHERE a."projectId" = NEW."projectId"
        AND a."assignmentKind" = 'external_affiliate'
    ) THEN
      RAISE EXCEPTION '已存在外部施工企业映射的项目不可创建自营总包锚点' USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
  END IF;

  RAISE EXCEPTION '不支持的 ProjectAffiliateAssignment.assignmentKind: %', NEW."assignmentKind"
    USING ERRCODE = '23514';
END;
$$;

REVOKE ALL ON FUNCTION public."jg_guard_project_affiliate_contracting_mode_v1"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "ProjectAffiliateAssignment_contracting_mode_guard" ON public."ProjectAffiliateAssignment";
CREATE TRIGGER "ProjectAffiliateAssignment_contracting_mode_guard"
  BEFORE INSERT OR UPDATE OR DELETE ON public."ProjectAffiliateAssignment"
  FOR EACH ROW EXECUTE FUNCTION public."jg_guard_project_affiliate_contracting_mode_v1"();

-- =============================================================================
-- 3. ProjectOwnerContract: self-operated general contractor columns & checks
-- =============================================================================
ALTER TABLE public."ProjectOwnerContract"
  ADD COLUMN IF NOT EXISTS "generalContractorCompanyEntityId" TEXT,
  ADD COLUMN IF NOT EXISTS "generalContractorCompanyEntityVersionId" TEXT,
  ADD COLUMN IF NOT EXISTS "generalContractorNameSnapshot" TEXT,
  ADD COLUMN IF NOT EXISTS "generalContractorCreditCodeSnapshot" TEXT;

CREATE INDEX IF NOT EXISTS "ProjectOwnerContract_generalContractorCompanyEntityId_idx"
  ON public."ProjectOwnerContract"("generalContractorCompanyEntityId");

DO $poc_fks$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conname = 'ProjectOwnerContract_generalContractorCompanyEntityId_fkey'
      AND conrelid = 'public."ProjectOwnerContract"'::regclass
  ) THEN
    ALTER TABLE public."ProjectOwnerContract"
      ADD CONSTRAINT "ProjectOwnerContract_generalContractorCompanyEntityId_fkey"
      FOREIGN KEY ("generalContractorCompanyEntityId")
      REFERENCES public."CompanyEntity"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conname = 'ProjectOwnerContract_generalContractorCompanyEntityVersionId_fkey'
      AND conrelid = 'public."ProjectOwnerContract"'::regclass
  ) THEN
    ALTER TABLE public."ProjectOwnerContract"
      ADD CONSTRAINT "ProjectOwnerContract_generalContractorCompanyEntityVersionId_fkey"
      FOREIGN KEY ("generalContractorCompanyEntityVersionId")
      REFERENCES public."CompanyEntityVersion"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $poc_fks$;

ALTER TABLE public."ProjectOwnerContract"
  DROP CONSTRAINT IF EXISTS "ProjectOwnerContract_general_contractor_snapshot_check",
  ADD CONSTRAINT "ProjectOwnerContract_general_contractor_snapshot_check" CHECK (
    (
      "generalContractorCompanyEntityId" IS NULL
      AND "generalContractorCompanyEntityVersionId" IS NULL
      AND "generalContractorNameSnapshot" IS NULL
      AND "generalContractorCreditCodeSnapshot" IS NULL
    )
    OR (
      "generalContractorCompanyEntityId" IS NOT NULL
      AND "generalContractorCompanyEntityVersionId" IS NOT NULL
      AND "generalContractorNameSnapshot" IS NOT NULL
      AND length(btrim("generalContractorNameSnapshot")) > 0
    )
  ),
  DROP CONSTRAINT IF EXISTS "ProjectOwnerContract_contractor_party_exclusive_check",
  ADD CONSTRAINT "ProjectOwnerContract_contractor_party_exclusive_check" CHECK (
    NOT ("affiliateAssignmentId" IS NOT NULL AND "generalContractorCompanyEntityId" IS NOT NULL)
  );

CREATE OR REPLACE FUNCTION public."jg_guard_owner_contract_contracting_mode_v1"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  project_row public."Project"%ROWTYPE;
BEGIN
  SELECT p.* INTO project_row
  FROM public."Project" p
  WHERE p."id" = NEW."projectId"
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION '业主主合同关联项目不存在' USING ERRCODE = '23503';
  END IF;

  IF project_row."contractingMode" = 'self_operated' THEN
    IF NEW."affiliateAssignmentId" IS NOT NULL THEN
      RAISE EXCEPTION '自营总包项目的业主主合同不可填写外部施工企业字段' USING ERRCODE = '23514';
    END IF;
    IF NEW."generalContractorCompanyEntityId" IS NOT NULL AND (
      NEW."generalContractorCompanyEntityId" IS DISTINCT FROM project_row."generalContractorCompanyEntityId"
      OR NOT EXISTS (
        SELECT 1 FROM public."CompanyEntityVersion" v
        WHERE v."id" = NEW."generalContractorCompanyEntityVersionId"
          AND v."companyEntityId" = NEW."generalContractorCompanyEntityId"
      )
    ) THEN
      RAISE EXCEPTION '自营总包项目的业主主合同总包公司与项目自营总包配置不一致' USING ERRCODE = '23514';
    END IF;
  ELSE
    IF NEW."generalContractorCompanyEntityId" IS NOT NULL THEN
      RAISE EXCEPTION '非自营总包项目的业主主合同不可填写自营总包公司字段' USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public."jg_guard_owner_contract_contracting_mode_v1"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "ProjectOwnerContract_contracting_mode_guard" ON public."ProjectOwnerContract";
CREATE TRIGGER "ProjectOwnerContract_contracting_mode_guard"
  BEFORE INSERT OR UPDATE ON public."ProjectOwnerContract"
  FOR EACH ROW EXECUTE FUNCTION public."jg_guard_owner_contract_contracting_mode_v1"();

-- =============================================================================
-- 4. Independent DB-level self-operated firewall triggers
--    (NEVER modifies validateOperatingFactReferences())
-- =============================================================================

-- 4a. OperatingFact self-operated guard
CREATE OR REPLACE FUNCTION public."jg_guard_operating_fact_self_operated_v1"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  project_mode TEXT;
BEGIN
  SELECT p."contractingMode" INTO project_mode
  FROM public."Project" p
  WHERE p."id" = NEW."projectId";

  IF project_mode = 'self_operated' THEN
    IF NEW."operatingLevel" = 'construction_enterprise'
      OR NEW."debtorSubjectKind" = 'construction_enterprise'
      OR NEW."creditorSubjectKind" = 'construction_enterprise'
      OR NEW."approvedPayerSubjectKind" = 'construction_enterprise'
      OR NEW."actualPayerSubjectKind" = 'construction_enterprise'
      OR NEW."payeeSubjectKind" = 'construction_enterprise'
      OR NEW."costBearingCompanySubjectKind" = 'construction_enterprise' THEN
      RAISE EXCEPTION '自营总包项目禁止写入施工企业级或施工企业主体的经营事实'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public."jg_guard_operating_fact_self_operated_v1"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "OperatingFact_self_operated_guard" ON public."OperatingFact";
CREATE TRIGGER "OperatingFact_self_operated_guard"
  BEFORE INSERT OR UPDATE ON public."OperatingFact"
  FOR EACH ROW EXECUTE FUNCTION public."jg_guard_operating_fact_self_operated_v1"();

-- 4b. OperatingImpactEntry self-operated guard
CREATE OR REPLACE FUNCTION public."jg_guard_operating_impact_self_operated_v1"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  project_mode TEXT;
BEGIN
  SELECT p."contractingMode" INTO project_mode
  FROM public."Project" p
  WHERE p."id" = NEW."projectId";

  IF project_mode = 'self_operated' THEN
    IF NEW."subjectKind" = 'construction_enterprise'
      OR NEW."impactKind" IN (
        'construction_enterprise_funds_increase',
        'construction_enterprise_funds_decrease'
      ) THEN
      RAISE EXCEPTION '自营总包项目禁止写入施工企业主体或施工企业资金影响分录'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public."jg_guard_operating_impact_self_operated_v1"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "OperatingImpactEntry_self_operated_guard" ON public."OperatingImpactEntry";
CREATE TRIGGER "OperatingImpactEntry_self_operated_guard"
  BEFORE INSERT OR UPDATE ON public."OperatingImpactEntry"
  FOR EACH ROW EXECUTE FUNCTION public."jg_guard_operating_impact_self_operated_v1"();

-- 4c. ProjectParticipatingCompany general contractor protection trigger
CREATE OR REPLACE FUNCTION public."jg_guard_self_operated_gc_participant_v1"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  project_row public."Project"%ROWTYPE;
  anchor_effective_date DATE;
BEGIN
  SELECT p.* INTO project_row
  FROM public."Project" p
  WHERE p."id" = OLD."projectId";

  IF NOT FOUND
    OR project_row."contractingMode" <> 'self_operated'
    OR OLD."companyEntityId" IS DISTINCT FROM project_row."generalContractorCompanyEntityId" THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '自营总包项目的总包公司参与记录不可删除' USING ERRCODE = '23514';
  END IF;

  IF NEW."projectId" IS DISTINCT FROM OLD."projectId"
    OR NEW."companyEntityId" IS DISTINCT FROM OLD."companyEntityId" THEN
    RAISE EXCEPTION '自营总包项目的总包公司参与主体不可变更' USING ERRCODE = '23514';
  END IF;

  IF OLD."endedAt" IS NULL AND NEW."endedAt" IS NOT NULL THEN
    RAISE EXCEPTION '自营总包项目的总包公司参与记录不可停止' USING ERRCODE = '23514';
  END IF;

  SELECT a."effectiveFrom"::DATE INTO anchor_effective_date
  FROM public."ProjectAffiliateAssignment" a
  WHERE a."projectId" = OLD."projectId"
    AND a."assignmentKind" = 'self_operated_anchor'
    AND a."endedAt" IS NULL
  LIMIT 1;

  IF NEW."endedAt" IS NULL AND (
    (anchor_effective_date IS NOT NULL AND NEW."effectiveFrom" > anchor_effective_date)
    OR (project_row."operatingLedgerEffectiveDate" IS NOT NULL
        AND NEW."effectiveFrom" > project_row."operatingLedgerEffectiveDate")
  ) THEN
    RAISE EXCEPTION '自营总包公司的参与生效日不得晚于总包生效日或经营账生效日'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public."jg_guard_self_operated_gc_participant_v1"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "ProjectParticipatingCompany_self_operated_gc_guard" ON public."ProjectParticipatingCompany";
CREATE TRIGGER "ProjectParticipatingCompany_self_operated_gc_guard"
  BEFORE UPDATE OR DELETE ON public."ProjectParticipatingCompany"
  FOR EACH ROW EXECUTE FUNCTION public."jg_guard_self_operated_gc_participant_v1"();

-- 4d. 6 external-construction-enterprise-only tables hard-blocked for self_operated
CREATE OR REPLACE FUNCTION public."jg_forbid_external_only_on_self_operated_project_v1"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  project_mode TEXT;
BEGIN
  SELECT p."contractingMode" INTO project_mode
  FROM public."Project" p
  WHERE p."id" = NEW."projectId";

  IF project_mode = 'self_operated' THEN
    RAISE EXCEPTION '自营总包项目禁止写入外部施工企业专用业务表 (%)' , TG_TABLE_NAME
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public."jg_forbid_external_only_on_self_operated_project_v1"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "ProjectAffiliateContractFact_self_operated_guard" ON public."ProjectAffiliateContractFact";
CREATE TRIGGER "ProjectAffiliateContractFact_self_operated_guard"
  BEFORE INSERT OR UPDATE ON public."ProjectAffiliateContractFact"
  FOR EACH ROW EXECUTE FUNCTION public."jg_forbid_external_only_on_self_operated_project_v1"();

DROP TRIGGER IF EXISTS "ProjectAffiliateSettlementFact_self_operated_guard" ON public."ProjectAffiliateSettlementFact";
CREATE TRIGGER "ProjectAffiliateSettlementFact_self_operated_guard"
  BEFORE INSERT OR UPDATE ON public."ProjectAffiliateSettlementFact"
  FOR EACH ROW EXECUTE FUNCTION public."jg_forbid_external_only_on_self_operated_project_v1"();

DROP TRIGGER IF EXISTS "ProjectAffiliatePaymentFact_self_operated_guard" ON public."ProjectAffiliatePaymentFact";
CREATE TRIGGER "ProjectAffiliatePaymentFact_self_operated_guard"
  BEFORE INSERT OR UPDATE ON public."ProjectAffiliatePaymentFact"
  FOR EACH ROW EXECUTE FUNCTION public."jg_forbid_external_only_on_self_operated_project_v1"();

DROP TRIGGER IF EXISTS "ProjectAffiliateCompanyContract_self_operated_guard" ON public."ProjectAffiliateCompanyContract";
CREATE TRIGGER "ProjectAffiliateCompanyContract_self_operated_guard"
  BEFORE INSERT OR UPDATE ON public."ProjectAffiliateCompanyContract"
  FOR EACH ROW EXECUTE FUNCTION public."jg_forbid_external_only_on_self_operated_project_v1"();

DROP TRIGGER IF EXISTS "ExternalContractApplication_self_operated_guard" ON public."ExternalContractApplication";
CREATE TRIGGER "ExternalContractApplication_self_operated_guard"
  BEFORE INSERT OR UPDATE ON public."ExternalContractApplication"
  FOR EACH ROW EXECUTE FUNCTION public."jg_forbid_external_only_on_self_operated_project_v1"();

DROP TRIGGER IF EXISTS "AffiliateClearingAuthorityVersion_self_operated_guard" ON public."AffiliateClearingAuthorityVersion";
CREATE TRIGGER "AffiliateClearingAuthorityVersion_self_operated_guard"
  BEFORE INSERT OR UPDATE ON public."AffiliateClearingAuthorityVersion"
  FOR EACH ROW EXECUTE FUNCTION public."jg_forbid_external_only_on_self_operated_project_v1"();

-- =============================================================================
-- 5. Owner direct payment fund linkage (owner_payment_to_company <->
--    owner_direct_receipt / owner_direct_correction / owner_direct_reversal)
-- =============================================================================

-- 5a. Extend FundAccountBalanceRegistration_transfer_kind_check
--     (preserving all 30 existing non-opening/correction/transfer kinds from #399)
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
      'upward_remittance_reversal',
      'principal_repayment_backfill',
      'principal_repayment_backfill_reversal',
      'company_transfer_out',
      'company_transfer_in',
      'company_transfer_out_reversal',
      'company_transfer_in_reversal',
      'bank_fee',
      'bank_fee_reversal',
      'outbound_loan_disbursement',
      'outbound_loan_disbursement_reversal',
      'outbound_loan_repayment',
      'outbound_loan_repayment_reversal',
      'owner_direct_receipt',
      'owner_direct_correction',
      'owner_direct_reversal'
    ) AND "transferId" IS NULL AND "approvalInstanceId" IS NULL AND "version" > 1 AND "previousRegistrationId" IS NOT NULL AND "status" = 'confirmed' AND "balanceYuan" IS NOT NULL)
  );

-- 5b. Extend ProjectUpstreamFundFact_business_check & ProjectUpstreamFundFact_fund_linkage_check
ALTER TABLE public."ProjectUpstreamFundFact"
  DROP CONSTRAINT IF EXISTS "ProjectUpstreamFundFact_business_check",
  ADD CONSTRAINT "ProjectUpstreamFundFact_business_check" CHECK (
    "amountCents" > 0
    AND "factType" IN (
      'owner_payment_to_affiliate',
      'affiliate_remittance_to_company',
      'owner_payment_to_company',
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
      "factType" <> 'owner_payment_to_company'
      OR (
        "basisType" = 'written'
        AND "companyEntityId" IS NOT NULL
        AND "affiliateCompanyContractId" IS NULL
        AND "affiliateSettlementFactId" IS NULL
        AND "invoiceRecordId" IS NULL
      )
    )
    AND (
      ("basisType" = 'written'
        AND (
          ("evidenceFileId" IS NOT NULL
            AND "fileContentSha256Snapshot" IS NOT NULL
            AND length("fileContentSha256Snapshot") = 64)
          OR
          ("factType" IN ('affiliate_remittance_to_company', 'owner_payment_to_company')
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
            AND (
              (
                "confirmationSignatureVersionId" IS NOT NULL
                AND "confirmationSignatureFileId" IS NOT NULL
                AND length("confirmationSignatureSha256") = 64
              )
              OR (
                "factType" = 'owner_payment_to_affiliate'
                AND "basisType" = 'written'
                AND "confirmationSignatureVersionId" IS NULL
                AND "confirmationSignatureFileId" IS NULL
                AND "confirmationSignatureSha256" IS NULL
              )
            ))
        ))
    )
  ),
  DROP CONSTRAINT IF EXISTS "ProjectUpstreamFundFact_fund_linkage_check",
  ADD CONSTRAINT "ProjectUpstreamFundFact_fund_linkage_check" CHECK (
    (
      "factType" NOT IN ('affiliate_remittance_to_company', 'owner_payment_to_company')
      AND "fundOpeningTreatment" IS NULL
      AND "fundAnchorAsOfDate" IS NULL
      AND "fundAccountId" IS NULL
      AND "fundRegistrationId" IS NULL
      AND "fundSourceBatchId" IS NULL
      AND "fundBalanceSkippedReason" IS NULL
    )
    OR (
      "factType" IN ('affiliate_remittance_to_company', 'owner_payment_to_company')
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

-- 5c. Mode firewall on ProjectUpstreamFundFact:
--     self_operated allows ONLY owner_payment_to_company for Project.generalContractorCompanyEntityId;
--     non-self_operated forbids owner_payment_to_company.
CREATE OR REPLACE FUNCTION public."jg_guard_upstream_fund_fact_contracting_mode_v1"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  project_row public."Project"%ROWTYPE;
BEGIN
  SELECT p.* INTO project_row
  FROM public."Project" p
  WHERE p."id" = NEW."projectId"
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION '上游资金事实关联项目不存在' USING ERRCODE = '23503';
  END IF;

  IF project_row."contractingMode" = 'self_operated' THEN
    IF NEW."factType" <> 'owner_payment_to_company' THEN
      RAISE EXCEPTION '自营总包项目仅允许登记业主直付我方收款 (owner_payment_to_company)'
        USING ERRCODE = '23514';
    END IF;
    IF NEW."companyEntityId" IS DISTINCT FROM project_row."generalContractorCompanyEntityId" THEN
      RAISE EXCEPTION '自营总包项目业主直付收款公司必须为项目绑定的自营总包公司'
        USING ERRCODE = '23514';
    END IF;
  ELSE
    IF NEW."factType" = 'owner_payment_to_company' THEN
      RAISE EXCEPTION '非自营总包项目禁止登记业主直付我方收款 (owner_payment_to_company)'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public."jg_guard_upstream_fund_fact_contracting_mode_v1"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "ProjectUpstreamFundFact_self_operated_mode_guard" ON public."ProjectUpstreamFundFact";
CREATE TRIGGER "ProjectUpstreamFundFact_self_operated_mode_guard"
  BEFORE INSERT OR UPDATE ON public."ProjectUpstreamFundFact"
  FOR EACH ROW EXECUTE FUNCTION public."jg_guard_upstream_fund_fact_contracting_mode_v1"();

-- 5d. Extend all 5 trigger functions from #395 to support owner_payment_to_company
--     with strict 1-to-1 kind pairing and factType consistency across adjustments.

CREATE OR REPLACE FUNCTION public."jg_guard_upward_remittance_3state_date"() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  occurred_on TEXT;
BEGIN
  IF NEW."factType" NOT IN ('affiliate_remittance_to_company', 'owner_payment_to_company')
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
    'upward_remittance_reversal',
    'owner_direct_receipt',
    'owner_direct_correction',
    'owner_direct_reversal'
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

  IF NEW."kind" IN ('upward_remittance_receipt', 'owner_direct_receipt')
    AND NOT (actor_is_finance_staff OR actor_is_finance_director) THEN
    RAISE EXCEPTION 'upward remittance receipt requires active finance_staff or finance_director' USING ERRCODE = '42501';
  END IF;
  IF NEW."kind" IN (
    'upward_remittance_correction',
    'upward_remittance_reversal',
    'owner_direct_correction',
    'owner_direct_reversal'
  ) AND NOT actor_is_finance_director THEN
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

CREATE OR REPLACE FUNCTION public."jg_upward_remittance_receipt_check"() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  registration_id TEXT;
  registered public."FundAccountBalanceRegistration";
  prior public."FundAccountBalanceRegistration";
  fact public."ProjectUpstreamFundFact";
  base_fact public."ProjectUpstreamFundFact";
  expected_yuan NUMERIC(24,4);
  expected_fact_type TEXT;
  expected_corr_kind TEXT;
BEGIN
  IF TG_TABLE_NAME = 'FundAccountBalanceRegistration' THEN
    IF NEW."kind" NOT IN ('upward_remittance_receipt', 'owner_direct_receipt') THEN
      RETURN NULL;
    END IF;
    registration_id := NEW.id;
  ELSE
    IF NEW."factType" NOT IN ('affiliate_remittance_to_company', 'owner_payment_to_company')
      OR NEW."entryKind" NOT IN ('original', 'correction')
      OR NEW."status" <> 'confirmed'
      OR NEW."fundOpeningTreatment" <> 'post_opening_add'
      OR NEW."fundBalanceSkippedReason" IS NOT NULL THEN
      RETURN NULL;
    END IF;
    IF NEW."fundRegistrationId" IS NULL THEN
      RAISE EXCEPTION 'post_opening_add upstream receipt requires fundRegistrationId' USING ERRCODE = '23514';
    END IF;
    SELECT * INTO STRICT registered FROM public."FundAccountBalanceRegistration" WHERE id = NEW."fundRegistrationId";
    expected_corr_kind := CASE NEW."factType"
      WHEN 'owner_payment_to_company' THEN 'owner_direct_correction'
      ELSE 'upward_remittance_correction'
    END;
    IF NEW."entryKind" = 'correction' AND registered."kind" = expected_corr_kind THEN
      RETURN NULL;
    END IF;
    registration_id := NEW."fundRegistrationId";
  END IF;

  SELECT * INTO STRICT registered FROM public."FundAccountBalanceRegistration" WHERE id = registration_id;
  expected_fact_type := CASE registered."kind"
    WHEN 'upward_remittance_receipt' THEN 'affiliate_remittance_to_company'
    WHEN 'owner_direct_receipt' THEN 'owner_payment_to_company'
    ELSE NULL
  END;
  IF expected_fact_type IS NULL THEN
    RAISE EXCEPTION 'upstream receipt requires matching receipt registration kind' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO STRICT prior FROM public."FundAccountBalanceRegistration" WHERE id = registered."previousRegistrationId";
  SELECT * INTO fact FROM public."ProjectUpstreamFundFact" WHERE "fundRegistrationId" = registration_id;
  IF fact.id IS NULL THEN
    RAISE EXCEPTION 'receipt registration requires matching confirmed ProjectUpstreamFundFact' USING ERRCODE = '23514';
  END IF;

  expected_yuan := (fact."amountCents"::numeric / 100)::numeric(24,4);
  IF fact."factType" IS DISTINCT FROM expected_fact_type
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
    IF base_fact."factType" IS DISTINCT FROM fact."factType" THEN
      RAISE EXCEPTION 'correction factType must match base factType' USING ERRCODE = '23514';
    END IF;
    IF base_fact."fundOpeningTreatment" = 'post_opening_add'
      AND base_fact."fundAccountId" IS NOT DISTINCT FROM fact."fundAccountId" THEN
      RAISE EXCEPTION 'same-company post_opening_add correction must use matching correction net diff' USING ERRCODE = '23514';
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
    RAISE EXCEPTION 'upstream receipt must carry all previous source batches unchanged' USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END $$;

REVOKE ALL ON FUNCTION public."jg_upward_remittance_receipt_check"() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public."jg_upward_remittance_correction_check"() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  registration_id TEXT;
  registered public."FundAccountBalanceRegistration";
  prior public."FundAccountBalanceRegistration";
  origin_reg public."FundAccountBalanceRegistration";
  fact public."ProjectUpstreamFundFact";
  base_fact public."ProjectUpstreamFundFact";
  direct_base_fact public."ProjectUpstreamFundFact";
  sibling_rev public."ProjectUpstreamFundFact";
  delta_yuan NUMERIC(24,4);
  descendant_id TEXT;
  descendant_count INTEGER;
  descendant_amount NUMERIC(24,4);
  child_batch_id TEXT;
  held_transfer_yuan NUMERIC(24,4);
  legacy_alloc_yuan NUMERIC(24,4);
  expected_fact_type TEXT;
  expected_receipt_kind TEXT;
BEGIN
  IF TG_TABLE_NAME = 'FundAccountBalanceRegistration' THEN
    IF NEW."kind" NOT IN ('upward_remittance_correction', 'owner_direct_correction') THEN
      RETURN NULL;
    END IF;
    registration_id := NEW.id;
  ELSE
    IF NEW."factType" NOT IN ('affiliate_remittance_to_company', 'owner_payment_to_company')
      OR NEW."entryKind" <> 'correction'
      OR NEW."status" <> 'confirmed' THEN
      RETURN NULL;
    END IF;
    SELECT * INTO STRICT direct_base_fact FROM public."ProjectUpstreamFundFact" WHERE id = NEW."adjustsFactId";
    IF direct_base_fact."factType" IS DISTINCT FROM NEW."factType" THEN
      RAISE EXCEPTION 'correction factType must match base factType' USING ERRCODE = '23514';
    END IF;
    IF NEW."fundBalanceSkippedReason" IS NOT NULL THEN
      WITH RECURSIVE lineage(
        id, "factType", "adjustsFactId", "fundOpeningTreatment", "fundAccountId",
        "fundRegistrationId", "fundBalanceSkippedReason", depth, visited
      ) AS (
        SELECT
          b.id, b."factType", b."adjustsFactId", b."fundOpeningTreatment", b."fundAccountId",
          b."fundRegistrationId", b."fundBalanceSkippedReason", 1, ARRAY[b.id]
        FROM public."ProjectUpstreamFundFact" b
        WHERE b.id = NEW."adjustsFactId"
        UNION ALL
        SELECT
          p.id, p."factType", p."adjustsFactId", p."fundOpeningTreatment", p."fundAccountId",
          p."fundRegistrationId", p."fundBalanceSkippedReason", l.depth + 1, l.visited || p.id
        FROM lineage l
        JOIN public."ProjectUpstreamFundFact" p ON p.id = l."adjustsFactId"
        WHERE l."fundRegistrationId" IS NULL
          AND l."fundBalanceSkippedReason" IS NOT NULL
          AND l."fundOpeningTreatment" = 'post_opening_add'
          AND p."factType" = l."factType"
          AND p."fundAccountId" IS NOT DISTINCT FROM l."fundAccountId"
          AND l.depth < 64
          AND NOT p.id = ANY(l.visited)
      )
      SELECT * INTO base_fact
      FROM public."ProjectUpstreamFundFact" b
      WHERE b.id = (SELECT l.id FROM lineage l WHERE l."fundRegistrationId" IS NOT NULL LIMIT 1);

      IF base_fact.id IS NULL
        OR base_fact."factType" IS DISTINCT FROM NEW."factType"
        OR base_fact."fundOpeningTreatment" <> 'post_opening_add'
        OR base_fact."fundRegistrationId" IS NULL THEN
        RAISE EXCEPTION 'fundBalanceSkippedReason is only valid when base receipt adjusted fund balance' USING ERRCODE = '23514';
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
    expected_receipt_kind := CASE NEW."factType"
      WHEN 'owner_payment_to_company' THEN 'owner_direct_receipt'
      ELSE 'upward_remittance_receipt'
    END;
    IF registered."kind" = expected_receipt_kind THEN
      RETURN NULL;
    END IF;
    registration_id := NEW."fundRegistrationId";
  END IF;

  SELECT * INTO STRICT registered FROM public."FundAccountBalanceRegistration" WHERE id = registration_id;
  expected_fact_type := CASE registered."kind"
    WHEN 'upward_remittance_correction' THEN 'affiliate_remittance_to_company'
    WHEN 'owner_direct_correction' THEN 'owner_payment_to_company'
    ELSE NULL
  END;
  IF expected_fact_type IS NULL THEN
    RAISE EXCEPTION 'same-company adjustment requires matching correction registration kind' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO STRICT prior FROM public."FundAccountBalanceRegistration" WHERE id = registered."previousRegistrationId";
  SELECT * INTO fact FROM public."ProjectUpstreamFundFact" WHERE "fundRegistrationId" = registration_id;
  IF fact.id IS NULL THEN
    RAISE EXCEPTION 'correction registration requires matching ProjectUpstreamFundFact' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO STRICT base_fact FROM public."ProjectUpstreamFundFact" WHERE id = fact."adjustsFactId";
  SELECT * INTO sibling_rev
  FROM public."ProjectUpstreamFundFact" r
  WHERE r."adjustsFactId" = base_fact.id
    AND r."entryKind" = 'reversal'
    AND r."status" = 'confirmed'
  LIMIT 1;

  IF fact."factType" IS DISTINCT FROM expected_fact_type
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
    OR base_fact."factType" IS DISTINCT FROM expected_fact_type
    OR base_fact."status" <> 'confirmed'
    OR base_fact."fundOpeningTreatment" <> 'post_opening_add'
    OR base_fact."fundAccountId" IS DISTINCT FROM registered."accountId"
    OR base_fact."fundRegistrationId" IS NULL
    OR base_fact."fundSourceBatchId" IS NULL
    OR sibling_rev.id IS NULL
    OR sibling_rev."factType" IS DISTINCT FROM expected_fact_type
    OR sibling_rev."effectDirection" <> 'decrease'
    OR sibling_rev."amountCents" <> base_fact."amountCents"
    OR sibling_rev."fundRegistrationId" IS NOT NULL
    OR sibling_rev."fundBalanceSkippedReason" IS NOT NULL THEN
    RAISE EXCEPTION 'upstream correction metadata or matching reversal invalid' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO STRICT origin_reg FROM public."FundAccountBalanceRegistration" WHERE id = base_fact."fundRegistrationId";
  IF EXISTS (
    SELECT 1 FROM public."FundAccountBalanceRegistration" corr
    WHERE corr."accountId" = registered."accountId"
      AND corr."status" = 'confirmed'
      AND corr."kind" = 'correction'
      AND corr."version" > origin_reg."version"
  ) THEN
    RAISE EXCEPTION 'post_opening_add receipt cannot adjust fund balance after a confirmed balance correction' USING ERRCODE = '23514';
  END IF;

  delta_yuan := ((fact."amountCents" - base_fact."amountCents")::numeric / 100)::numeric(24,4);
  IF registered."balanceYuan" < 0
    OR registered."balanceYuan" <> prior."balanceYuan" + delta_yuan THEN
    RAISE EXCEPTION 'upstream correction does not match net balance conservation' USING ERRCODE = '23514';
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
    RAISE EXCEPTION 'upstream correction requires unique descendant batch in prior registration' USING ERRCODE = '23514';
  END IF;

  IF delta_yuan < 0 THEN
    IF descendant_amount < -delta_yuan THEN
      RAISE EXCEPTION 'upstream source batch has insufficient remaining balance for correction decrease' USING ERRCODE = '23514';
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
      RAISE EXCEPTION 'upstream source batch is partially consumed by payments or held transfers' USING ERRCODE = '23514';
    END IF;
  END IF;

  SELECT child.id INTO child_batch_id
  FROM public."FundAccountSourceBatch" child
  WHERE child."registrationId" = registered.id
    AND child."previousSourceBatchId" = descendant_id;

  IF child_batch_id IS DISTINCT FROM fact."fundSourceBatchId" THEN
    RAISE EXCEPTION 'upstream correction fact fundSourceBatchId must point to updated descendant batch' USING ERRCODE = '23514';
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
    RAISE EXCEPTION 'upstream correction must adjust only its descendant batch and preserve all other batches' USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END $$;

REVOKE ALL ON FUNCTION public."jg_upward_remittance_correction_check"() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public."jg_upward_remittance_reversal_check"() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  registration_id TEXT;
  registered public."FundAccountBalanceRegistration";
  prior public."FundAccountBalanceRegistration";
  origin_reg public."FundAccountBalanceRegistration";
  rev_fact public."ProjectUpstreamFundFact";
  base_fact public."ProjectUpstreamFundFact";
  direct_base_fact public."ProjectUpstreamFundFact";
  expected_yuan NUMERIC(24,4);
  descendant_id TEXT;
  descendant_count INTEGER;
  descendant_amount NUMERIC(24,4);
  held_transfer_yuan NUMERIC(24,4);
  legacy_alloc_yuan NUMERIC(24,4);
  expected_fact_type TEXT;
  expected_corr_kind TEXT;
BEGIN
  IF TG_TABLE_NAME = 'FundAccountBalanceRegistration' THEN
    IF NEW."kind" NOT IN ('upward_remittance_reversal', 'owner_direct_reversal') THEN
      RETURN NULL;
    END IF;
    registration_id := NEW.id;
  ELSE
    IF NEW."factType" NOT IN ('affiliate_remittance_to_company', 'owner_payment_to_company')
      OR NEW."entryKind" <> 'reversal'
      OR NEW."status" <> 'confirmed' THEN
      RETURN NULL;
    END IF;
    SELECT * INTO STRICT direct_base_fact FROM public."ProjectUpstreamFundFact" WHERE id = NEW."adjustsFactId";
    IF direct_base_fact."factType" IS DISTINCT FROM NEW."factType" THEN
      RAISE EXCEPTION 'reversal factType must match base factType' USING ERRCODE = '23514';
    END IF;
    IF NEW."fundBalanceSkippedReason" IS NOT NULL THEN
      WITH RECURSIVE lineage(
        id, "factType", "adjustsFactId", "fundOpeningTreatment", "fundAccountId",
        "fundRegistrationId", "fundBalanceSkippedReason", depth, visited
      ) AS (
        SELECT
          b.id, b."factType", b."adjustsFactId", b."fundOpeningTreatment", b."fundAccountId",
          b."fundRegistrationId", b."fundBalanceSkippedReason", 1, ARRAY[b.id]
        FROM public."ProjectUpstreamFundFact" b
        WHERE b.id = NEW."adjustsFactId"
        UNION ALL
        SELECT
          p.id, p."factType", p."adjustsFactId", p."fundOpeningTreatment", p."fundAccountId",
          p."fundRegistrationId", p."fundBalanceSkippedReason", l.depth + 1, l.visited || p.id
        FROM lineage l
        JOIN public."ProjectUpstreamFundFact" p ON p.id = l."adjustsFactId"
        WHERE l."fundRegistrationId" IS NULL
          AND l."fundBalanceSkippedReason" IS NOT NULL
          AND l."fundOpeningTreatment" = 'post_opening_add'
          AND p."factType" = l."factType"
          AND p."fundAccountId" IS NOT DISTINCT FROM l."fundAccountId"
          AND l.depth < 64
          AND NOT p.id = ANY(l.visited)
      )
      SELECT * INTO base_fact
      FROM public."ProjectUpstreamFundFact" b
      WHERE b.id = (SELECT l.id FROM lineage l WHERE l."fundRegistrationId" IS NOT NULL LIMIT 1);

      IF base_fact.id IS NULL
        OR base_fact."factType" IS DISTINCT FROM NEW."factType"
        OR base_fact."fundOpeningTreatment" <> 'post_opening_add'
        OR base_fact."fundRegistrationId" IS NULL THEN
        RAISE EXCEPTION 'fundBalanceSkippedReason is only valid when base receipt adjusted fund balance' USING ERRCODE = '23514';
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
      IF direct_base_fact."fundOpeningTreatment" = 'post_opening_add' THEN
        RAISE EXCEPTION 'post_opening_add receipt reversal cannot downgrade to included_in_opening' USING ERRCODE = '23514';
      END IF;
      RETURN NULL;
    END IF;
    IF NEW."fundOpeningTreatment" IS NULL THEN
      RETURN NULL;
    END IF;
    IF NEW."fundRegistrationId" IS NULL THEN
      expected_corr_kind := CASE NEW."factType"
        WHEN 'owner_payment_to_company' THEN 'owner_direct_correction'
        ELSE 'upward_remittance_correction'
      END;
      IF NOT EXISTS (
        SELECT 1
        FROM public."ProjectUpstreamFundFact" corr_fact
        JOIN public."FundAccountBalanceRegistration" corr_reg
          ON corr_reg.id = corr_fact."fundRegistrationId"
        WHERE corr_fact."adjustsFactId" = NEW."adjustsFactId"
          AND corr_fact."factType" = NEW."factType"
          AND corr_fact."entryKind" = 'correction'
          AND corr_fact."status" = 'confirmed'
          AND corr_fact."fundAccountId" = NEW."fundAccountId"
          AND corr_reg."kind" = expected_corr_kind
      ) THEN
        RAISE EXCEPTION 'post_opening_add reversal requires matching reversal or same-company correction' USING ERRCODE = '23514';
      END IF;
      RETURN NULL;
    END IF;
    registration_id := NEW."fundRegistrationId";
  END IF;

  SELECT * INTO STRICT registered FROM public."FundAccountBalanceRegistration" WHERE id = registration_id;
  expected_fact_type := CASE registered."kind"
    WHEN 'upward_remittance_reversal' THEN 'affiliate_remittance_to_company'
    WHEN 'owner_direct_reversal' THEN 'owner_payment_to_company'
    ELSE NULL
  END;
  IF expected_fact_type IS NULL THEN
    RAISE EXCEPTION 'upstream reversal requires matching reversal registration kind' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO STRICT prior FROM public."FundAccountBalanceRegistration" WHERE id = registered."previousRegistrationId";
  SELECT * INTO rev_fact FROM public."ProjectUpstreamFundFact" WHERE "fundRegistrationId" = registration_id;
  IF rev_fact.id IS NULL THEN
    RAISE EXCEPTION 'reversal registration requires matching ProjectUpstreamFundFact' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO STRICT base_fact FROM public."ProjectUpstreamFundFact" WHERE id = rev_fact."adjustsFactId";
  expected_yuan := (base_fact."amountCents"::numeric / 100)::numeric(24,4);

  IF rev_fact."factType" IS DISTINCT FROM expected_fact_type
    OR rev_fact."entryKind" <> 'reversal'
    OR rev_fact."effectDirection" <> 'decrease'
    OR rev_fact."status" <> 'confirmed'
    OR rev_fact."fundOpeningTreatment" <> 'post_opening_add'
    OR rev_fact."fundBalanceSkippedReason" IS NOT NULL
    OR rev_fact."fundAccountId" IS DISTINCT FROM registered."accountId"
    OR rev_fact."fundSourceBatchId" IS NOT NULL
    OR rev_fact."confirmedByUserId" IS DISTINCT FROM registered."createdByUserId"
    OR registered."asOfDate" IS DISTINCT FROM prior."asOfDate"
    OR base_fact."factType" IS DISTINCT FROM expected_fact_type
    OR base_fact."status" <> 'confirmed'
    OR base_fact."fundOpeningTreatment" <> 'post_opening_add'
    OR base_fact."fundAccountId" IS DISTINCT FROM registered."accountId"
    OR base_fact."fundRegistrationId" IS NULL
    OR base_fact."fundSourceBatchId" IS NULL
    OR rev_fact."amountCents" <> base_fact."amountCents"
    OR registered."balanceYuan" < 0
    OR registered."balanceYuan" <> prior."balanceYuan" - expected_yuan THEN
    RAISE EXCEPTION 'upstream reversal does not match balance conservation' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO STRICT origin_reg FROM public."FundAccountBalanceRegistration" WHERE id = base_fact."fundRegistrationId";
  IF EXISTS (
    SELECT 1 FROM public."FundAccountBalanceRegistration" corr
    WHERE corr."accountId" = registered."accountId"
      AND corr."status" = 'confirmed'
      AND corr."kind" = 'correction'
      AND corr."version" > origin_reg."version"
  ) THEN
    RAISE EXCEPTION 'post_opening_add receipt cannot be reversed after a confirmed balance correction' USING ERRCODE = '23514';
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
    RAISE EXCEPTION 'upstream batch has insufficient remaining balance for reversal' USING ERRCODE = '23514';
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
    RAISE EXCEPTION 'upstream batch is partially consumed by payments or held transfers' USING ERRCODE = '23514';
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
    RAISE EXCEPTION 'upstream reversal must debit only its own descendant batch and preserve all other rows' USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END $$;

REVOKE ALL ON FUNCTION public."jg_upward_remittance_reversal_check"() FROM PUBLIC;

-- =============================================================================
-- 6. Owner settlement DB extensions (4 targets, preserving all cumulative
--    branches through 20261129017000 and 20261129019000):
--    - OperatingFact_numeric_protocol_check
--    - OperatingImpactEntry_numeric_protocol_check
--    - requireOperatingImpactMoneyProtocol()
--    - requireProjectOwnerSettlementSource()
-- =============================================================================
ALTER TABLE public."OperatingFact"
  DROP CONSTRAINT IF EXISTS "OperatingFact_numeric_protocol_check",
  ADD CONSTRAINT "OperatingFact_numeric_protocol_check" CHECK (COALESCE(
    ("numericProtocolVersion" = 1 AND "amountCents" IS NOT NULL AND "amountYuan" IS NULL)
    OR ("numericProtocolVersion" = 2 AND "amountCents" IS NULL
      AND "sourceType" IN ('contract_version', 'contract_economic_review') AND "factKind" = 'downstream_contract' AND "direction" = 'neutral' AND "entryKind" = 'original' AND "adjustsFactId" IS NULL
      AND ("sourceType" <> 'contract_economic_review' OR ("amountYuan" IS NOT NULL AND "amountYuan" > 0))
      AND "paymentExecutionId" IS NULL AND "fundExecutionId" IS NULL AND "fundExecutionCaseId" IS NULL
      AND ("sourceSnapshot" IS NOT NULL)
      AND ("sourceSnapshot" #>> '{numericFacts,protocolVersion}') = '2'
      AND (("amountYuan" IS NULL
          AND ("sourceSnapshot" #>> '{numericFacts,amountState}') = 'unknown'
          AND ("sourceSnapshot" #> '{numericFacts,amountYuan}') = 'null'::jsonb)
        OR ("amountYuan" IS NOT NULL AND "amountYuan" >= 0 AND "amountYuan" <> 'NaN'::numeric
          AND ("sourceSnapshot" #>> '{numericFacts,amountState}') = 'known'
          AND CASE WHEN ("sourceSnapshot" #>> '{numericFacts,amountYuan}') ~ '^(0|[1-9][0-9]{0,19})(\.[0-9]{1,4})?$'
            THEN ("sourceSnapshot" #>> '{numericFacts,amountYuan}')::numeric = "amountYuan"
            ELSE FALSE END)))
    OR ("numericProtocolVersion" = 2 AND "amountCents" IS NULL
      AND "sourceType" = 'project_owner_settlement_entry' AND "factKind" = 'owner_settlement'
      AND "entryKind" = 'original' AND "adjustsFactId" IS NULL AND "operatingLevel" = 'project'
      AND "evidenceLevel" = 'A' AND status = 'confirmed' AND "currencyCode" = 'CNY'
      AND "debtorSubjectKind" = 'owner'
      AND "creditorSubjectKind" IN ('construction_enterprise', 'participating_company')
      AND "amountYuan" > 0 AND "amountYuan" <> 'NaN'::numeric
      AND "paymentExecutionId" IS NULL AND "fundExecutionId" IS NULL AND "fundExecutionCaseId" IS NULL
      AND "direction" IN ('inflow', 'outflow')
      AND ("sourceSnapshot" #>> '{numericFacts,protocolVersion}') = '2'
      AND ("sourceSnapshot" #>> '{numericFacts,amountState}') = 'known'
      AND ("sourceSnapshot" #>> '{numericFacts,amountYuan}') = "amountYuan"::text)
    OR ("numericProtocolVersion" = 2 AND "amountCents" IS NULL AND "sourceType" = 'contract_work_completion'
      AND "factKind" = 'expense' AND "direction" = 'neutral' AND "entryKind" = 'original' AND "adjustsFactId" IS NULL
      AND "operatingLevel" = 'project' AND "evidenceLevel" = 'A' AND status = 'confirmed' AND "currencyCode" = 'CNY'
      AND "amountYuan" > 0 AND "amountYuan" <> 'NaN'::numeric
      AND "paymentExecutionId" IS NULL AND "fundExecutionId" IS NULL AND "fundExecutionCaseId" IS NULL
      AND ("sourceSnapshot" #>> '{numericFacts,protocolVersion}') = '2'
      AND ("sourceSnapshot" #>> '{numericFacts,amountState}') = 'known'
      AND ("sourceSnapshot" #>> '{numericFacts,amountYuan}') = "amountYuan"::text)
    OR ("numericProtocolVersion" = 2 AND "amountCents" IS NULL AND "sourceType" = 'expense_claim_approval'
      AND "sourceVersion" = 1 AND "factKind" = 'expense' AND direction = 'outflow'
      AND "entryKind" = 'original' AND "adjustsFactId" IS NULL AND "historicalTakeoverBatchId" IS NULL
      AND "operatingLevel" = 'project' AND "evidenceLevel" = 'A' AND status = 'confirmed'
      AND "currencyCode" = 'CNY' AND "amountYuan" > 0 AND "amountYuan" <> 'NaN'::numeric
      AND "paymentExecutionId" IS NULL AND "fundExecutionId" IS NULL AND "fundExecutionCaseId" IS NULL
      AND "sourceSnapshot"->>'requestedAmountYuan' = "amountYuan"::text
      AND "sourceSnapshot"#>>'{numericFacts,protocolVersion}' = '2'
      AND "sourceSnapshot"#>>'{numericFacts,amountState}' = 'known'
      AND "sourceSnapshot"#>>'{numericFacts,amountYuan}' = "amountYuan"::text)
    OR ("sourceType" = 'signed_contract_settlement' AND "numericProtocolVersion" = 2 AND "amountCents" IS NULL
      AND "factKind" = 'downstream_settlement' AND direction = 'neutral'
      AND "entryKind" = 'original' AND "adjustsFactId" IS NULL AND "historicalTakeoverBatchId" IS NULL
      AND "operatingLevel" IN ('project', 'participating_company')
      AND "evidenceLevel" = 'A' AND status = 'confirmed' AND "currencyCode" = 'CNY'
      AND "paymentExecutionId" IS NULL AND "fundExecutionId" IS NULL AND "fundExecutionCaseId" IS NULL
      AND "amountYuan" > 0 AND "amountYuan" <> 'NaN'::numeric
      AND "sourceSnapshot"#>'{numericFacts,protocolVersion}' = '2'::jsonb
      AND "sourceSnapshot"#>>'{numericFacts,amountState}' = 'known'
      AND "sourceSnapshot"#>'{numericFacts,amountYuan}' = to_jsonb("amountYuan"::text))
    , FALSE));

ALTER TABLE public."OperatingImpactEntry"
  DROP CONSTRAINT IF EXISTS "OperatingImpactEntry_numeric_protocol_check",
  ADD CONSTRAINT "OperatingImpactEntry_numeric_protocol_check" CHECK (COALESCE(
    ("numericProtocolVersion" = 1 AND "amountCents" IS NOT NULL AND "amountYuan" IS NULL)
    OR ("numericProtocolVersion" = 2 AND "amountCents" IS NULL
      AND "sourceType" IN ('contract_version', 'contract_economic_review') AND "impactKind" = 'contract_commitment_reference' AND "sourceImpactKey" = 'contract_commitment_reference' AND "subjectRole" = 'debtor' AND (("amountYuan" IS NULL AND "direction" = 'notice') OR ("amountYuan" IS NOT NULL AND "direction" IN ('increase', 'decrease')))
      AND ("sourceType" <> 'contract_economic_review' OR ("amountYuan" IS NOT NULL AND "amountYuan" > 0))
      AND "paymentExecutionId" IS NULL AND "fundExecutionId" IS NULL AND "fundExecutionCaseId" IS NULL
      AND "executionAllocationLineId" IS NULL AND ("impactSnapshot" IS NOT NULL)
      AND ("impactSnapshot" #>> '{numericFacts,protocolVersion}') = '2'
      AND (("amountYuan" IS NULL
          AND ("impactSnapshot" #>> '{numericFacts,amountState}') = 'unknown'
          AND ("impactSnapshot" #> '{numericFacts,amountYuan}') = 'null'::jsonb)
        OR ("amountYuan" IS NOT NULL AND "amountYuan" >= 0 AND "amountYuan" <> 'NaN'::numeric
          AND ("impactSnapshot" #>> '{numericFacts,amountState}') = 'known'
          AND CASE WHEN ("impactSnapshot" #>> '{numericFacts,amountYuan}') ~ '^(0|[1-9][0-9]{0,19})(\.[0-9]{1,4})?$'
            THEN ("impactSnapshot" #>> '{numericFacts,amountYuan}')::numeric = "amountYuan"
            ELSE FALSE END)))
    OR ("numericProtocolVersion" = 2 AND "amountCents" IS NULL
      AND "sourceType" = 'project_owner_settlement_entry'
      AND ("impactKind" = 'confirmed_income'
        OR ("impactKind" = 'receivable_increase' AND direction = 'increase')
        OR ("impactKind" = 'receivable_decrease' AND direction = 'decrease'))
      AND "sourceImpactKey" = "impactKind" AND direction IN ('increase', 'decrease')
      AND "subjectRole" = 'creditor'
      AND "subjectKind" IN ('construction_enterprise', 'participating_company')
      AND "amountYuan" > 0 AND "amountYuan" <> 'NaN'::numeric
      AND "paymentExecutionId" IS NULL AND "fundExecutionId" IS NULL AND "fundExecutionCaseId" IS NULL
      AND "executionAllocationLineId" IS NULL
      AND ("impactSnapshot" #>> '{numericFacts,protocolVersion}') = '2'
      AND ("impactSnapshot" #>> '{numericFacts,amountState}') = 'known'
      AND ("impactSnapshot" #>> '{numericFacts,amountYuan}') = "amountYuan"::text)
    OR ("numericProtocolVersion" = 2 AND "amountCents" IS NULL AND "sourceType" = 'contract_work_completion'
      AND "impactKind" = 'confirmed_cost' AND "sourceImpactKey" = 'confirmed_cost' AND direction = 'increase'
      AND "subjectRole" = 'debtor' AND "costCategoryCode" = 'other_project_cost'
      AND "amountYuan" > 0 AND "amountYuan" <> 'NaN'::numeric
      AND "paymentExecutionId" IS NULL AND "fundExecutionId" IS NULL AND "fundExecutionCaseId" IS NULL AND "executionAllocationLineId" IS NULL
      AND ("impactSnapshot" #>> '{numericFacts,protocolVersion}') = '2'
      AND ("impactSnapshot" #>> '{numericFacts,amountState}') = 'known'
      AND ("impactSnapshot" #>> '{numericFacts,amountYuan}') = "amountYuan"::text)
    OR ("numericProtocolVersion" = 2 AND "amountCents" IS NULL AND "sourceType" = 'expense_claim_approval'
      AND direction = 'increase' AND "amountYuan" > 0 AND "amountYuan" <> 'NaN'::numeric
      AND (("impactKind" = 'confirmed_cost' AND "sourceImpactKey" ~ '^confirmed_cost:[1-9][0-9]*$'
        AND "costCategoryCode" = 'project_daily_expense'
        AND ("subjectRole" IS NULL OR "subjectRole" = 'cost_bearing_company'))
        OR ("impactKind" = 'payable_increase' AND "sourceImpactKey" = 'payable_increase'
          AND "costCategoryCode" IS NULL AND "subjectRole" = 'payee'
          AND "amountYuan" = trunc("amountYuan",2)))
      AND "paymentExecutionId" IS NULL AND "fundExecutionId" IS NULL AND "fundExecutionCaseId" IS NULL AND "executionAllocationLineId" IS NULL
      AND "impactSnapshot"#>>'{numericFacts,protocolVersion}' = '2'
      AND "impactSnapshot"#>>'{numericFacts,amountState}' = 'known'
      AND "impactSnapshot"#>>'{numericFacts,amountYuan}' = "amountYuan"::text)
    OR ("sourceType" = 'signed_contract_settlement' AND "numericProtocolVersion" = 2 AND "amountCents" IS NULL
      AND direction IN ('increase', 'decrease') AND "sourceImpactKey" = "impactKind"
      AND (("impactKind" = 'confirmed_cost' AND "subjectRole" = 'debtor' AND "costCategoryCode" IS NOT NULL)
        OR ("impactKind" IN ('receivable_increase', 'payable_increase', 'payable_decrease')
          AND "subjectRole" = 'creditor' AND "costCategoryCode" IS NULL))
      AND "fundPurpose" IS NULL AND "paymentExecutionId" IS NULL AND "fundExecutionId" IS NULL
      AND "fundExecutionCaseId" IS NULL AND "executionAllocationLineId" IS NULL
      AND "amountYuan" > 0 AND "amountYuan" <> 'NaN'::numeric
      AND "impactSnapshot"#>'{numericFacts,protocolVersion}' = '2'::jsonb
      AND "impactSnapshot"#>>'{numericFacts,amountState}' = 'known'
      AND "impactSnapshot"#>'{numericFacts,amountYuan}' = to_jsonb("amountYuan"::text))
    , FALSE));

CREATE OR REPLACE FUNCTION public."requireOperatingImpactMoneyProtocol"()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  PERFORM 1 FROM public."OperatingFact" f
    WHERE f."id" = NEW."factId" AND f."projectId" = NEW."projectId"
      AND f."sourceType" = NEW."sourceType" AND f."sourceBusinessId" = NEW."sourceBusinessId"
      AND f."numericProtocolVersion" = NEW."numericProtocolVersion"
      AND (NEW."numericProtocolVersion" = 1 OR CASE WHEN f."sourceType" = 'signed_contract_settlement' THEN (
        ((
          (f."operatingLevel" = 'project' AND NEW."impactKind" = 'confirmed_cost'
            AND NEW."subjectRole" = 'debtor' AND NEW."subjectKind" = f."debtorSubjectKind" AND NEW."subjectId" = f."debtorSubjectId"
            AND NEW."idempotencyKey" = f."idempotencyKey" || ':confirmed_cost'
            AND NEW."costCategoryCode" = CASE f."sourceSnapshot"->>'contractTypeKey'
              WHEN 'material_purchase' THEN 'material'
              WHEN 'equipment_rental' THEN 'machinery_and_rental'
              WHEN 'labor_subcontract' THEN 'crew_and_labor'
              WHEN 'professional_subcontract' THEN 'professional_subcontract'
              ELSE 'other_project_cost' END)
          OR
          (f."operatingLevel" = 'participating_company' AND NEW."impactKind" = 'receivable_increase'
            AND NEW."subjectRole" = 'creditor' AND NEW."subjectKind" = f."creditorSubjectKind" AND NEW."subjectId" = f."creditorSubjectId"
            AND NEW."idempotencyKey" = f."idempotencyKey" || ':internal-receivable'
            AND NEW."impactSnapshot"->>'relationship' = 'upward'
            AND NEW."impactSnapshot"->>'projectConsolidation' = 'exclude_internal'))
          AND NEW."amountYuan" IS NOT DISTINCT FROM f."amountYuan"
          AND NEW.direction = CASE WHEN f."sourceSnapshot"->>'signedAmountYuan' LIKE '-%' THEN 'decrease' ELSE 'increase' END)
        OR (f."operatingLevel" = 'project' AND NEW."subjectRole" = 'creditor'
          AND NEW."subjectKind" = f."creditorSubjectKind" AND NEW."subjectId" = f."creditorSubjectId"
          AND NEW."idempotencyKey" = f."idempotencyKey" || ':payable'
          AND NEW."amountYuan" * 100 = abs((f."sourceSnapshot"#>>'{operatingNumericFacts,payableDeltaCents}')::numeric)
          AND CASE
            WHEN f."sourceSnapshot"#>>'{operatingNumericFacts,payableDeltaCents}' = '0' THEN false
            WHEN f."sourceSnapshot"#>>'{operatingNumericFacts,payableDeltaCents}' LIKE '-%' THEN
              NEW."impactKind" = 'payable_decrease' AND NEW.direction = 'decrease'
            ELSE NEW."impactKind" = 'payable_increase' AND NEW.direction = 'increase' END)
      ) ELSE FALSE END OR (
        f."sourceType" = 'project_owner_settlement_entry'
        AND NEW."amountYuan" IS NOT DISTINCT FROM f."amountYuan"
        AND NEW."subjectKind" IS NOT DISTINCT FROM f."creditorSubjectKind"
        AND NEW."subjectId" IS NOT DISTINCT FROM f."creditorSubjectId"
        AND NEW.direction = CASE f.direction WHEN 'outflow' THEN 'decrease' ELSE 'increase' END
      ) OR (
        f."sourceType" = 'contract_work_completion' AND NEW."direction" = 'increase'
        AND NEW."sourceImpactKey" = 'confirmed_cost' AND NEW."impactKind" = 'confirmed_cost'
        AND NEW."subjectRole" = 'debtor' AND NEW."subjectKind" = f."debtorSubjectKind" AND NEW."subjectId" = f."debtorSubjectId"
        AND NEW."amountYuan" IS NOT DISTINCT FROM f."amountYuan"
      ) OR (
        f."sourceType" = 'expense_claim_approval' AND NEW.direction = 'increase'
        AND (
          (NEW."impactKind" = 'confirmed_cost'
            AND NEW."subjectKind" IS NOT DISTINCT FROM f."costBearingCompanySubjectKind"
            AND NEW."subjectId" IS NOT DISTINCT FROM f."costBearingCompanySubjectId"
            AND EXISTS (
              SELECT 1 FROM public."ExpenseClaimLine" line
              WHERE line."expenseClaimId" = f."sourceBusinessId"
                AND line."id" = NEW."impactSnapshot"->>'lineId'
                AND NEW."sourceImpactKey" = 'confirmed_cost:' || line."sortOrder"::text
                AND NEW."amountYuan" = line."amountYuan"
            ))
          OR (NEW."impactKind" = 'payable_increase' AND EXISTS (
            SELECT 1 FROM public."ExpenseClaim" claim
            WHERE claim.id = f."sourceBusinessId"
              AND NEW."amountYuan" * 100 = claim."companyPayableAmountCents"
              AND ((claim."applicantUserId" IS NOT NULL AND NEW."subjectKind" = 'employee' AND NEW."subjectId" = claim."applicantUserId")
              OR (claim."applicantUserId" IS NULL AND NEW."subjectKind" = 'employee'))
          ))
        )
      ) OR (
        NEW."sourceImpactKey" = 'contract_commitment_reference'
        AND NEW."impactKind" = 'contract_commitment_reference'
        AND ((NEW."amountYuan" IS NULL AND NEW."direction" = 'notice') OR (NEW."amountYuan" IS NOT NULL AND NEW."direction" IN ('increase', 'decrease'))) AND NEW."subjectRole" = 'debtor'
        AND NEW."subjectKind" = f."debtorSubjectKind" AND NEW."subjectId" = f."debtorSubjectId"
        AND NEW."amountYuan" IS NOT DISTINCT FROM f."amountYuan"
        AND (f."sourceType" <> 'contract_economic_review' OR CASE
          WHEN (f."sourceSnapshot" ->> 'excludedDeltaYuan') ~ '^-?(0|[1-9][0-9]{0,19})(\.[0-9]{1,4})?$'
          THEN (((f."sourceSnapshot" ->> 'excludedDeltaYuan')::numeric > 0 AND NEW."direction" = 'decrease')
            OR ((f."sourceSnapshot" ->> 'excludedDeltaYuan')::numeric < 0 AND NEW."direction" = 'increase'))
          ELSE FALSE END))) FOR KEY SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '经营影响必须与原事实使用同一来源及金额协议' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public."requireOperatingImpactMoneyProtocol"() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public."requireProjectOwnerSettlementSource"()
RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  project_row public."Project"%ROWTYPE;
  source public."ProjectOwnerSettlementEntry"%ROWTYPE;
  enterprise_id text;
  cumulative numeric;
BEGIN
  IF NEW."sourceType" <> 'project_owner_settlement_entry' THEN
    RETURN NEW;
  END IF;
  -- The API takes the same project lock before reading history and appending
  -- the signed entry. Retain that serialization at the ledger boundary.
  -- Historical dates before operatingLedgerEffectiveDate remain allowed once
  -- the project operating ledger is enabled (preserved from #404).
  SELECT p.* INTO project_row FROM public."Project" p WHERE p.id = NEW."projectId"
    AND p."isActive" AND p."operatingLedgerEffectiveDate" IS NOT NULL
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '项目经营账尚未启用，不能登记业主结算' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO source FROM public."ProjectOwnerSettlementEntry"
  WHERE id = NEW."sourceBusinessId" AND "projectId" = NEW."projectId";
  IF NOT FOUND OR NEW."numericProtocolVersion" IS DISTINCT FROM 2
    OR NEW."sourceVersion" IS DISTINCT FROM 1
    OR NEW."occurredAt" IS DISTINCT FROM source."settledAt"
    OR NEW."confirmedAt" IS DISTINCT FROM source."recordedAt"
    OR NEW."confirmedByUserId" IS DISTINCT FROM source."recordedByUserId"
    OR NEW."affiliateAssignmentId" IS DISTINCT FROM source."affiliateAssignmentId"
    OR NEW."affiliateBusinessPartyVersionId" IS DISTINCT FROM source."affiliateBusinessPartyVersionId"
    OR NEW."debtorSubjectId" IS DISTINCT FROM source."ownerSubjectId"
    OR source."ownerSubjectId" IS DISTINCT FROM ('owner:' || btrim(source."ownerName"))
    OR NEW."amountYuan" IS DISTINCT FROM abs(source."amountYuan")
    OR NEW.direction IS DISTINCT FROM (CASE WHEN source."amountYuan" < 0 THEN 'outflow' ELSE 'inflow' END)
    OR NEW."basisSnapshot" ->> 'voucherFileId' IS DISTINCT FROM source."voucherFileId"
    OR NEW."basisSnapshot" ->> 'voucherSha256' IS DISTINCT FROM source."voucherSha256" THEN
    RAISE EXCEPTION '业主结算金额、主体或凭证与登记来源不一致' USING ERRCODE = '23514';
  END IF;

  IF project_row."contractingMode" = 'self_operated' THEN
    IF NEW."creditorSubjectKind" IS DISTINCT FROM 'participating_company'
      OR NEW."creditorSubjectId" IS DISTINCT FROM project_row."generalContractorCompanyEntityId" THEN
      RAISE EXCEPTION '业主结算金额、主体或凭证与登记来源不一致' USING ERRCODE = '23514';
    END IF;
  ELSE
    IF NEW."creditorSubjectKind" IS DISTINCT FROM 'construction_enterprise'
      OR NEW."creditorSubjectId" IS DISTINCT FROM source."affiliateBusinessPartyVersionId" THEN
      RAISE EXCEPTION '业主结算金额、主体或凭证与登记来源不一致' USING ERRCODE = '23514';
    END IF;
  END IF;

  IF source."amountYuan" < 0 THEN
    IF project_row."contractingMode" = 'self_operated' THEN
      SELECT COALESCE(SUM(
        CASE i.direction WHEN 'decrease' THEN -1 ELSE 1 END *
        CASE i."numericProtocolVersion" WHEN 1 THEN i."amountCents"::numeric / 100
          WHEN 2 THEN i."amountYuan" END
      ), 0) INTO cumulative
      FROM public."OperatingFact" f
      JOIN public."OperatingImpactEntry" i ON i."factId" = f.id AND i."projectId" = f."projectId"
      WHERE f."projectId" = source."projectId" AND f.status = 'confirmed' AND f."evidenceLevel" IN ('A', 'B')
        AND f."factKind" = 'owner_settlement' AND f."debtorSubjectKind" = 'owner' AND f."debtorSubjectId" = source."ownerSubjectId"
        AND f."creditorSubjectKind" = 'participating_company'
        AND f."creditorSubjectId" = project_row."generalContractorCompanyEntityId"
        AND i."impactKind" = 'confirmed_income'
        AND i.direction IN ('increase', 'decrease');
    ELSE
      SELECT a."businessPartyId" INTO STRICT enterprise_id FROM public."ProjectAffiliateAssignment" a
      WHERE a.id = source."affiliateAssignmentId" AND a."projectId" = source."projectId";
      SELECT COALESCE(SUM(
        CASE i.direction WHEN 'decrease' THEN -1 ELSE 1 END *
        CASE i."numericProtocolVersion" WHEN 1 THEN i."amountCents"::numeric / 100
          WHEN 2 THEN i."amountYuan" END
      ), 0) INTO cumulative
      FROM public."OperatingFact" f
      JOIN public."OperatingImpactEntry" i ON i."factId" = f.id AND i."projectId" = f."projectId"
      JOIN public."ProjectAffiliateAssignment" a ON a.id = f."affiliateAssignmentId" AND a."projectId" = f."projectId"
      WHERE f."projectId" = source."projectId" AND f.status = 'confirmed' AND f."evidenceLevel" IN ('A', 'B')
        AND f."factKind" = 'owner_settlement' AND f."debtorSubjectKind" = 'owner' AND f."debtorSubjectId" = source."ownerSubjectId"
        AND a."businessPartyId" = enterprise_id AND i."impactKind" = 'confirmed_income'
        AND i.direction IN ('increase', 'decrease');
    END IF;
    IF cumulative + source."amountYuan" < 0 THEN
      RAISE EXCEPTION '业主累计结算不能低于零' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public."requireProjectOwnerSettlementSource"() FROM PUBLIC;

-- =============================================================================
-- 7. Least-privilege & PUBLIC-leak verification for all new/modified functions
--    and additive columns under jiangkong_runtime / jiangkong_backup_reader.
-- =============================================================================
DO $privilege_verify$
DECLARE
  fn_sig TEXT;
  fn_oid OID;
BEGIN
  FOREACH fn_sig IN ARRAY ARRAY[
    'public."jg_guard_project_affiliate_contracting_mode_v1"()',
    'public."jg_guard_owner_contract_contracting_mode_v1"()',
    'public."jg_guard_operating_fact_self_operated_v1"()',
    'public."jg_guard_operating_impact_self_operated_v1"()',
    'public."jg_guard_self_operated_gc_participant_v1"()',
    'public."jg_forbid_external_only_on_self_operated_project_v1"()',
    'public."jg_guard_upstream_fund_fact_contracting_mode_v1"()',
    'public."jg_guard_upward_remittance_3state_date"()',
    'public."jg_upward_remittance_fund_predecessor"()',
    'public."jg_upward_remittance_receipt_check"()',
    'public."jg_upward_remittance_correction_check"()',
    'public."jg_upward_remittance_reversal_check"()',
    'public."requireOperatingImpactMoneyProtocol"()',
    'public."requireProjectOwnerSettlementSource"()'
  ]
  LOOP
    fn_oid := pg_catalog.to_regprocedure(fn_sig);
    IF fn_oid IS NULL THEN
      RAISE EXCEPTION 'MIGRATION_405_MISSING_FUNCTION: %', fn_sig USING ERRCODE = '55000';
    END IF;
    IF EXISTS (
      SELECT 1
      FROM pg_catalog.pg_proc p
      CROSS JOIN LATERAL pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
      WHERE p.oid = fn_oid AND a.grantee = 0 AND a.privilege_type = 'EXECUTE'
    ) THEN
      RAISE EXCEPTION 'MIGRATION_405_PUBLIC_EXECUTE_LEAK: %', fn_sig USING ERRCODE = '55000';
    END IF;
  END LOOP;
END $privilege_verify$;

COMMIT;
