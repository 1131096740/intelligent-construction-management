-- Migration #392: Allow 'login_2fa' in public."SmsChallenge" purpose check constraint.
--
-- Safety guarantees:
--   1. Single-transaction DDL (`BEGIN; ... COMMIT;`), zero data modification, no table rewrite.
--   2. Double-apply idempotent (`DROP CONSTRAINT IF EXISTS`).
--   3. Preserves all existing allowed purposes ('register', 'reset', 'change_phone')
--      and adds 'login_2fa' so top-role 2FA SMS challenges do not fail with PostgreSQL 23514.

BEGIN;
SET LOCAL search_path = pg_catalog, public;

ALTER TABLE public."SmsChallenge"
  DROP CONSTRAINT IF EXISTS "SmsChallenge_purpose_check";

ALTER TABLE public."SmsChallenge"
  ADD CONSTRAINT "SmsChallenge_purpose_check"
  CHECK ("purpose" IN ('register', 'reset', 'change_phone', 'login_2fa'));

COMMIT;
