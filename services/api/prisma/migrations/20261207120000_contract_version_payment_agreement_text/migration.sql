-- Issue #458 Stage 3: add nullable ContractVersion.paymentAgreementText and backfill
-- existing rows from PaymentTermsVersion.originalText without altering any trigger
-- definitions, cryptographic closure functions, or PaymentTermsVersion foreign keys.
BEGIN;

ALTER TABLE public."ContractVersion"
  ADD COLUMN IF NOT EXISTS "paymentAgreementText" TEXT;

DO $$
DECLARE
  trig RECORD;
  disabled_triggers TEXT[] := ARRAY[]::TEXT[];
  disabled_modes TEXT[] := ARRAY[]::TEXT[];
  idx INTEGER;
BEGIN
  -- Snapshot and temporarily disable non-internal user triggers on ContractVersion
  -- during this one-time nullable column backfill, then restore their exact tgenabled
  -- mode ('O' / 'A' / 'R') inside the same transaction.
  FOR trig IN
    SELECT tgname, tgenabled
    FROM pg_catalog.pg_trigger
    WHERE tgrelid = 'public."ContractVersion"'::regclass
      AND NOT tgisinternal
      AND tgenabled <> 'D'
    ORDER BY tgname
  LOOP
    EXECUTE format('ALTER TABLE public."ContractVersion" DISABLE TRIGGER %I', trig.tgname);
    disabled_triggers := array_append(disabled_triggers, trig.tgname);
    disabled_modes := array_append(disabled_modes, trig.tgenabled::TEXT);
  END LOOP;

  UPDATE public."ContractVersion" cv
  SET "paymentAgreementText" = latest_terms."originalText"
  FROM (
    SELECT DISTINCT ON (ptv."contractVersionId")
      ptv."contractVersionId",
      ptv."originalText"
    FROM public."PaymentTermsVersion" ptv
    WHERE NULLIF(btrim(ptv."originalText"), '') IS NOT NULL
    ORDER BY
      ptv."contractVersionId",
      (ptv."status" = 'effective') DESC,
      ptv."versionNo" DESC,
      ptv."createdAt" DESC,
      ptv."id" DESC
  ) latest_terms
  WHERE cv."id" = latest_terms."contractVersionId"
    AND cv."paymentAgreementText" IS NULL;

  FOR idx IN 1 .. coalesce(array_length(disabled_triggers, 1), 0) LOOP
    IF disabled_modes[idx] = 'A' THEN
      EXECUTE format('ALTER TABLE public."ContractVersion" ENABLE ALWAYS TRIGGER %I', disabled_triggers[idx]);
    ELSIF disabled_modes[idx] = 'R' THEN
      EXECUTE format('ALTER TABLE public."ContractVersion" ENABLE REPLICA TRIGGER %I', disabled_triggers[idx]);
    ELSE
      EXECUTE format('ALTER TABLE public."ContractVersion" ENABLE TRIGGER %I', disabled_triggers[idx]);
    END IF;
  END LOOP;
END;
$$;

COMMIT;
