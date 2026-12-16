-- #400 真库 db push 后补齐 schema.prisma 无法表达的数据库兜底约束。
-- 与迁移 20261123010000_payment_execution_refund_and_correction 中的同名定义一致。
CREATE FUNCTION public."jg_payment_execution_refund_guard"()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  execution_amount BIGINT;
  execution_paid_at DATE;
  already_refunded BIGINT;
BEGIN
  IF TG_OP IN ('DELETE', 'UPDATE') THEN
    RAISE EXCEPTION 'payment_execution_refund_is_append_only' USING ERRCODE = '23514';
  END IF;
  SELECT "amountCents", "paidAt"::date INTO execution_amount, execution_paid_at
  FROM public."PaymentExecution" WHERE "id" = NEW."paymentExecutionId";
  IF execution_amount IS NULL THEN
    RAISE EXCEPTION 'payment_execution_refund_original_missing' USING ERRCODE = '23503';
  END IF;
  IF NEW."receivedAt" < execution_paid_at THEN
    RAISE EXCEPTION 'payment_execution_refund_before_payment' USING ERRCODE = '23514';
  END IF;
  IF NEW."receivedAt" > CURRENT_DATE THEN
    RAISE EXCEPTION 'payment_execution_refund_future_date' USING ERRCODE = '23514';
  END IF;
  SELECT COALESCE(SUM("amountCents"), 0) INTO already_refunded
  FROM public."PaymentExecutionRefund" WHERE "paymentExecutionId" = NEW."paymentExecutionId";
  IF already_refunded + NEW."amountCents" > execution_amount THEN
    RAISE EXCEPTION 'payment_execution_refund_cap_exceeded' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "PaymentExecutionRefund_guard"
BEFORE INSERT OR UPDATE OR DELETE ON "PaymentExecutionRefund"
FOR EACH ROW EXECUTE FUNCTION public."jg_payment_execution_refund_guard"();

CREATE FUNCTION public."jg_payment_execution_correction_guard"()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'payment_execution_correction_is_append_only' USING ERRCODE = '23514';
  END IF;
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
  RETURN NEW;
END;
$$;
CREATE TRIGGER "PaymentExecutionCorrection_guard"
BEFORE UPDATE OR DELETE ON "PaymentExecutionCorrection"
FOR EACH ROW EXECUTE FUNCTION public."jg_payment_execution_correction_guard"();
CREATE UNIQUE INDEX "PaymentExecutionCorrection_one_open_idx"
  ON "PaymentExecutionCorrection"("paymentExecutionId")
  WHERE "status" = 'pending_confirm';
ALTER TABLE public."PaymentExecutionCorrection"
  ADD CONSTRAINT "PaymentExecutionCorrection_status_check" CHECK (
    "status" IN ('pending_confirm', 'confirmed', 'rejected')
  ),
  ADD CONSTRAINT "PaymentExecutionCorrection_confirm_state_check" CHECK (
    (
      "status" = 'pending_confirm'
      AND "confirmedByUserId" IS NULL AND "confirmedAt" IS NULL AND "confirmationKey" IS NULL
      AND "rejectedByUserId" IS NULL AND "rejectedAt" IS NULL AND "rejectionReason" IS NULL AND "rejectionKey" IS NULL
    )
    OR (
      "status" = 'confirmed'
      AND "confirmedByUserId" IS NOT NULL AND "confirmedAt" IS NOT NULL AND "confirmationKey" IS NOT NULL
      AND "rejectedByUserId" IS NULL AND "rejectedAt" IS NULL AND "rejectionReason" IS NULL AND "rejectionKey" IS NULL
    )
    OR (
      "status" = 'rejected'
      AND "confirmedByUserId" IS NULL AND "confirmedAt" IS NULL AND "confirmationKey" IS NULL
      AND "fundRegistrationId" IS NULL AND "selfReviewReason" IS NULL
      AND "rejectedByUserId" IS NOT NULL AND length(btrim("rejectedByUserId")) > 0
      AND "rejectedAt" IS NOT NULL
      AND "rejectionReason" IS NOT NULL AND length(btrim("rejectionReason")) > 0
      AND "rejectionKey" IS NOT NULL AND length(btrim("rejectionKey")) > 0
    )
  );
