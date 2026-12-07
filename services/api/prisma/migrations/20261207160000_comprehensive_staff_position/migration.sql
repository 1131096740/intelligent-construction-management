INSERT INTO "Position" ("id", "key", "name", "createdAt", "updatedAt")
VALUES ('position-comprehensive-staff', 'comprehensive_staff', '综合部综合员', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT ("key") DO NOTHING;
