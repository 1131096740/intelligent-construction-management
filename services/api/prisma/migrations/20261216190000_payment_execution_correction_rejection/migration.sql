-- Backward-compatible rejection transition for pending_confirm PaymentExecutionCorrection rows.
-- Invariants:
--   1. DELETE remains strictly forbidden on PaymentExecutionCorrection.
--   2. Confirmed and rejected rows are terminal and immutable.
--   3. Only pending_confirm -> confirmed or pending_confirm -> rejected transitions are permitted;
--      business fields and frozen three-part snapshots remain immutable on every transition.
--   4. Existing partial unique index PaymentExecutionCorrection_one_open_idx (WHERE status = 'pending_confirm')
--      automatically releases the execution once rejected so a corrected request may be submitted.

BEGIN;

ALTER TABLE public."PaymentExecutionCorrection"
  ADD COLUMN "rejectedByUserId" TEXT,
  ADD COLUMN "rejectedAt" TIMESTAMP(3),
  ADD COLUMN "rejectionReason" TEXT,
  ADD COLUMN "rejectionKey" TEXT;

ALTER TABLE public."PaymentExecutionCorrection"
  ADD CONSTRAINT "PaymentExecutionCorrection_rejectionKey_key" UNIQUE ("rejectionKey");

ALTER TABLE public."PaymentExecutionCorrection"
  DROP CONSTRAINT IF EXISTS "PaymentExecutionCorrection_status_check",
  ADD CONSTRAINT "PaymentExecutionCorrection_status_check" CHECK (
    "status" IN ('pending_confirm', 'confirmed', 'rejected')
  );

ALTER TABLE public."PaymentExecutionCorrection"
  DROP CONSTRAINT IF EXISTS "PaymentExecutionCorrection_confirm_state_check",
  ADD CONSTRAINT "PaymentExecutionCorrection_confirm_state_check" CHECK (
    (
      "status" = 'pending_confirm'
      AND "confirmedByUserId" IS NULL
      AND "confirmedAt" IS NULL
      AND "confirmationKey" IS NULL
      AND "rejectedByUserId" IS NULL
      AND "rejectedAt" IS NULL
      AND "rejectionReason" IS NULL
      AND "rejectionKey" IS NULL
    )
    OR (
      "status" = 'confirmed'
      AND "confirmedByUserId" IS NOT NULL
      AND "confirmedAt" IS NOT NULL
      AND "confirmationKey" IS NOT NULL
      AND "rejectedByUserId" IS NULL
      AND "rejectedAt" IS NULL
      AND "rejectionReason" IS NULL
      AND "rejectionKey" IS NULL
    )
    OR (
      "status" = 'rejected'
      AND "confirmedByUserId" IS NULL
      AND "confirmedAt" IS NULL
      AND "confirmationKey" IS NULL
      AND "fundRegistrationId" IS NULL
      AND "selfReviewReason" IS NULL
      AND "rejectedByUserId" IS NOT NULL
      AND length(btrim("rejectedByUserId")) > 0
      AND "rejectedAt" IS NOT NULL
      AND "rejectionReason" IS NOT NULL
      AND length(btrim("rejectionReason")) > 0
      AND "rejectionKey" IS NOT NULL
      AND length(btrim("rejectionKey")) > 0
    )
  );

CREATE OR REPLACE FUNCTION public."jg_payment_execution_correction_guard"()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'payment_execution_correction_is_append_only' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF OLD."status" <> 'pending_confirm' OR NEW."status" NOT IN ('confirmed', 'rejected') THEN
      RAISE EXCEPTION 'payment_execution_correction_invalid_transition' USING ERRCODE = '23514';
    END IF;
    IF NEW."status" = 'confirmed' THEN
      IF (to_jsonb(NEW) - ARRAY['status','confirmedByUserId','confirmedAt','confirmationKey','reviewNote','selfReviewReason','fundRegistrationId','updatedAt'])
         IS DISTINCT FROM
         (to_jsonb(OLD) - ARRAY['status','confirmedByUserId','confirmedAt','confirmationKey','reviewNote','selfReviewReason','fundRegistrationId','updatedAt']) THEN
        RAISE EXCEPTION 'payment_execution_correction_snapshot_immutable' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."status" = 'rejected' THEN
      IF (to_jsonb(NEW) - ARRAY['status','rejectedByUserId','rejectedAt','rejectionReason','rejectionKey','reviewNote','updatedAt'])
         IS DISTINCT FROM
         (to_jsonb(OLD) - ARRAY['status','rejectedByUserId','rejectedAt','rejectionReason','rejectionKey','reviewNote','updatedAt']) THEN
        RAISE EXCEPTION 'payment_execution_correction_snapshot_immutable' USING ERRCODE = '23514';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

COMMIT;
