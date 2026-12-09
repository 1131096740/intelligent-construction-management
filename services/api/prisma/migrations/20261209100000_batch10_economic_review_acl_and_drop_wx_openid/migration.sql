-- Batch 10 (#610 / #510 / #523 Stage 2):
-- 1. Grant least-privilege table-level SELECT and INSERT on
--    public."ContractEconomicReviewFileReference" to jiangkong_runtime
--    (explicitly excluding UPDATE/DELETE to satisfy noElevatedRights) and
--    SELECT to jiangkong_backup_reader.
-- 2. Physically drop the retired empty column User.wxOpenid and its unique
--    index User_wxOpenid_key after failing closed if any non-null value exists.

BEGIN;

-- 1. Least-privilege runtime and backup grants for ContractEconomicReviewFileReference
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'jiangkong_runtime') THEN
    GRANT SELECT, INSERT ON TABLE public."ContractEconomicReviewFileReference" TO jiangkong_runtime;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'jiangkong_backup_reader') THEN
    GRANT SELECT ON TABLE public."ContractEconomicReviewFileReference" TO jiangkong_backup_reader;
  END IF;
END $$;

-- 2. Fail-closed guard before physically dropping retired User.wxOpenid (#523 Stage 2)
DO $$
DECLARE
  non_null_count BIGINT;
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'User'
      AND column_name = 'wxOpenid'
  ) THEN
    SELECT count(*) INTO non_null_count
    FROM public."User"
    WHERE "wxOpenid" IS NOT NULL;
    IF non_null_count > 0 THEN
      RAISE EXCEPTION 'Cannot drop User.wxOpenid while % non-null bindings exist', non_null_count;
    END IF;
  END IF;
END $$;

DROP INDEX IF EXISTS public."User_wxOpenid_key";
ALTER TABLE public."User" DROP COLUMN IF EXISTS "wxOpenid";

COMMIT;
