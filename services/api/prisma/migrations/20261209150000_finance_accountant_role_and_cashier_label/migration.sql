INSERT INTO "Position" ("id", "key", "name", "createdAt", "updatedAt")
VALUES ('position-finance-accountant', 'finance_accountant', '会计', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT ("key") DO UPDATE SET
  "name" = EXCLUDED."name",
  "updatedAt" = CURRENT_TIMESTAMP;

UPDATE "Position"
SET "name" = '出纳', "updatedAt" = CURRENT_TIMESTAMP
WHERE "key" = 'finance_staff' AND "name" IS DISTINCT FROM '出纳';

ALTER TABLE "ProjectFinancingQuota"
  DROP CONSTRAINT IF EXISTS "ProjectFinancingQuota_request_snapshot_check";

ALTER TABLE "ProjectFinancingQuota"
  ADD CONSTRAINT "ProjectFinancingQuota_request_snapshot_check"
  CHECK (
    (
      "attachmentFileSha256Snapshot" IS NULL
      AND "requestedByRoleKey" IS NULL
      AND "requestIdempotencyKey" IS NULL
      AND "requestFingerprint" IS NULL
    )
    OR
    (
      "attachmentFileSha256Snapshot" IS NOT NULL
      AND "requestedByRoleKey" IS NOT NULL
      AND "requestIdempotencyKey" IS NOT NULL
      AND "requestFingerprint" IS NOT NULL
      AND "attachmentFileSha256Snapshot" ~ '^[0-9a-f]{64}$'
      AND "requestedByRoleKey" IN ('finance_staff', 'finance_accountant', 'finance_director')
      AND "requestIdempotencyKey" ~
        '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      AND "requestFingerprint" ~ '^[0-9a-f]{64}$'
    )
  );
