BEGIN;

ALTER TABLE "GeneralProcurement"
  DROP CONSTRAINT "GeneralProcurement_request_protocol_check";

ALTER TABLE "GeneralProcurement"
  ADD CONSTRAINT "GeneralProcurement_request_protocol_check" CHECK (
    ("requestProtocolVersion" = 1 AND "scope" = 'project' AND "projectId" IS NOT NULL
      AND "companyEntityId" IS NOT NULL AND "companyNameSnapshot" IS NOT NULL AND "requestedAmountCents" > 0
      AND "requestedAmountCents" IS NOT NULL AND "estimatedAmount" IS NULL
      AND "category" IN ('office_supplies','construction_tools','gifts','logistics','meals','utilities','other')
      AND "status" IN ('draft','approval_pending','returned','approved_pending_archive','archived','abandoned'))
    OR ("requestProtocolVersion" = 2 AND (("scope" = 'project' AND "projectId" IS NOT NULL) OR ("scope" = 'company_daily' AND "projectId" IS NULL))
      AND (("companyEntityId" IS NULL AND "companyNameSnapshot" IS NULL) OR ("companyEntityId" IS NOT NULL AND "companyNameSnapshot" IS NOT NULL))
      AND "requestedAmountCents" IS NULL AND ("estimatedAmount" IS NULL OR "estimatedAmount" >= 0)
      AND "status" IN ('draft','approval_pending','returned','approved_pending_procurement','abandoned')
      AND jg_general_request_lines_valid("lines"))
  );

COMMIT;
