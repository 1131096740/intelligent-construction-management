INSERT INTO "Position" ("id", "key", "name", "createdAt", "updatedAt")
VALUES ('position-deputy-general-manager', 'deputy_general_manager', '副总经理', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT ("key") DO NOTHING;

UPDATE "Position"
SET "name" = '物资部主管', "updatedAt" = CURRENT_TIMESTAMP
WHERE "key" = 'material_director' AND "name" IS DISTINCT FROM '物资部主管';
