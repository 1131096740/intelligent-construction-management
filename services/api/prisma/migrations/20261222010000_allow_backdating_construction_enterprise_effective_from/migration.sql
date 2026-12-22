-- Migration #414:
-- Allow moving the active external construction enterprise's effectiveFrom strictly
-- earlier on locked projects (for historical backfill of owner settlements/payments
-- and off-book business) while keeping all identity, enterprise binding, endedAt,
-- and forward date changes strictly locked.

CREATE OR REPLACE FUNCTION "protectLockedProjectConstructionEnterprise"()
RETURNS TRIGGER AS $$
DECLARE
  locked_at TIMESTAMP(3);
  protected_change BOOLEAN;
BEGIN
  protected_change := TG_OP = 'DELETE';
  IF TG_OP = 'UPDATE' THEN
    protected_change :=
      OLD."projectId" IS DISTINCT FROM NEW."projectId"
      OR OLD."assignmentKind" IS DISTINCT FROM NEW."assignmentKind"
      OR OLD."projectContractingMode" IS DISTINCT FROM NEW."projectContractingMode"
      OR OLD."sourceCompanyEntityId" IS DISTINCT FROM NEW."sourceCompanyEntityId"
      OR OLD."sourceCompanyEntityVersionId" IS DISTINCT FROM NEW."sourceCompanyEntityVersionId"
      OR OLD."businessPartyId" IS DISTINCT FROM NEW."businessPartyId"
      OR OLD."businessPartyVersionId" IS DISTINCT FROM NEW."businessPartyVersionId"
      OR OLD."affiliateNameSnapshot" IS DISTINCT FROM NEW."affiliateNameSnapshot"
      OR OLD."affiliateCreditCodeSnapshot" IS DISTINCT FROM NEW."affiliateCreditCodeSnapshot"
      OR OLD."endedAt" IS DISTINCT FROM NEW."endedAt"
      OR (
        OLD."effectiveFrom" IS DISTINCT FROM NEW."effectiveFrom"
        AND NOT (
          OLD."assignmentKind" = 'external_affiliate'
          AND OLD."endedAt" IS NULL
          AND NEW."effectiveFrom" < OLD."effectiveFrom"
        )
      );
  END IF;
  IF protected_change THEN
    SELECT "constructionEnterpriseLockedAt"
      INTO locked_at
      FROM "Project"
      WHERE "id" = OLD."projectId"
      FOR UPDATE;
    IF locked_at IS NOT NULL THEN
      RAISE EXCEPTION '项目已有正式经营事实，施工企业已经锁定，不能普通更换'
        USING ERRCODE = '23514';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION "validateProjectConstructionEnterprisePeriod"()
RETURNS TRIGGER AS $$
DECLARE
  operating_ledger_effective_date DATE;
BEGIN
  IF NEW."endedAt" IS NULL THEN
    SELECT "operatingLedgerEffectiveDate" INTO operating_ledger_effective_date
      FROM "Project" WHERE "id" = NEW."projectId" FOR UPDATE;
    IF operating_ledger_effective_date IS NOT NULL
       AND NEW."effectiveFrom"::DATE > operating_ledger_effective_date THEN
      RAISE EXCEPTION '施工企业生效日不得晚于经营账生效日'
        USING ERRCODE = '23514';
    END IF;
    IF NEW."assignmentKind" = 'external_affiliate' THEN
      IF EXISTS (
        SELECT 1
        FROM "ProjectAffiliateAssignment" other
        WHERE other."projectId" = NEW."projectId"
          AND other."id" <> NEW."id"
          AND other."endedAt" IS NOT NULL
          AND other."endedAt" > NEW."effectiveFrom"
      ) THEN
        RAISE EXCEPTION '施工企业生效日不能早于历史施工企业记录的结束时间'
          USING ERRCODE = '23514';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
