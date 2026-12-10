-- Migration #386: OperatingProjection transactional watermark, persisted project snapshot,
-- and high-churn wide-table storage tuning.
-- Issue: #663 (Wave 3A)
-- Safety guarantees:
--   1. Runs inside a single Prisma transaction (NO CREATE INDEX CONCURRENTLY).
--   2. Fully idempotent / double-apply safe (IF NOT EXISTS / CREATE OR REPLACE / DROP TRIGGER IF EXISTS / ON CONFLICT).
--   3. Purely additive tables, statement-level AFTER triggers on jiangkong-owned unsealed OperatingProjection
--      source tables, and non-blocking storage parameters; ZERO triggers added to sealed tables ("Project",
--      "Contract", "ContractVersion", "PaymentTermsVersion", "ContractArchiveFile", "ContractArchiveEvidenceFile",
--      "ContractDraftAttachment", "FileObject", or jg_contract_direct_upward_*_v2), ZERO triggers added to the
--      7 jg_pol275_owner-owned ClearingReconciliation* tables (preserving POL-275 isolated ownership and
--      non-superuser jiangkong deployment; their projection freshness is preserved via same-transaction
--      ClearingConfirmation/ClearingEvent/ClearingCase triggers, ClearingService watermark bump, and the
--      ClearingReconciliationDecisionSeal hybrid probe), and ZERO mutations to
--      jg_enforce_exclusive_file_business_binding() or 20261119003600 locks.
--   4. All boundary comparisons against Prisma TIMESTAMP(3) (UTC) columns strictly use
--      (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::TIMESTAMP(3) so session TimeZone (e.g. Asia/Shanghai)
--      never shifts intraday cutoffs, and expired nextBoundaryAt values are automatically refreshed.
--   5. Explicit least-privilege grants for jiangkong_runtime and jiangkong_backup_reader;
--      never grants to PUBLIC and never grants WITH GRANT OPTION.

BEGIN;

-- ============================================================================
-- 1. Transactional per-project watermark table (replaces 17 correlated subqueries)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public."ProjectLedgerWatermark" (
  "projectId" TEXT NOT NULL,
  "version" BIGINT NOT NULL DEFAULT 1,
  "nextBoundaryAt" TIMESTAMP(3),
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ProjectLedgerWatermark_pkey" PRIMARY KEY ("projectId"),
  CONSTRAINT "ProjectLedgerWatermark_version_check" CHECK ("version" >= 1)
) WITH (fillfactor = 70);

-- ============================================================================
-- 2. Persisted single-project live OperatingProjection snapshot table (O(1) reads)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public."ProjectOperatingProjectionSnapshot" (
  "projectId" TEXT NOT NULL,
  "numericProtocolVersion" SMALLINT NOT NULL,
  "businessDate" TEXT NOT NULL,
  "projectWatermarkVersion" BIGINT NOT NULL,
  "globalWatermarkVersion" BIGINT NOT NULL,
  "projectMetadataDigest" TEXT NOT NULL,
  "contextFingerprint" TEXT NOT NULL,
  "projectionPayload" JSONB NOT NULL,
  "computedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ProjectOperatingProjectionSnapshot_pkey" PRIMARY KEY ("projectId", "numericProtocolVersion"),
  CONSTRAINT "ProjectOperatingProjectionSnapshot_protocol_check" CHECK ("numericProtocolVersion" IN (1, 2)),
  CONSTRAINT "ProjectOperatingProjectionSnapshot_project_wm_check" CHECK ("projectWatermarkVersion" >= 0),
  CONSTRAINT "ProjectOperatingProjectionSnapshot_global_wm_check" CHECK ("globalWatermarkVersion" >= 0)
) WITH (fillfactor = 80);

CREATE INDEX IF NOT EXISTS "ProjectOperatingProjectionSnapshot_businessDate_updatedAt_idx"
  ON public."ProjectOperatingProjectionSnapshot" ("businessDate", "updatedAt");

-- ============================================================================
-- 3. UTC boundary helper + statement-level transactional watermark trigger functions
--    Using FOR EACH STATEMENT + transition tables + ORDER BY "projectId" ensures:
--      - Bulk writes (e.g. 50,000 OperatingImpactEntry rows) execute ONE upsert per project.
--      - Deterministic PK lock order prevents cross-project deadlocks.
--      - Restricted DB roles can write facts without direct watermark table privileges.
--      - All Prisma TIMESTAMP(3) columns are compared against UTC (CURRENT_TIMESTAMP AT TIME ZONE 'UTC').
-- ============================================================================

CREATE OR REPLACE FUNCTION public."jg_plwm_recompute_next_boundary_utc_v1"(p_project_id TEXT)
RETURNS TIMESTAMP(3)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_now_utc CONSTANT TIMESTAMP(3) := (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::TIMESTAMP(3);
  v_next TIMESTAMP(3);
BEGIN
  IF NULLIF(p_project_id, '') IS NULL OR p_project_id = '__GLOBAL__' THEN
    RETURN NULL;
  END IF;

  SELECT NULLIF(
    LEAST(
      COALESCE(
        (
          SELECT MIN(f."occurredAt")
          FROM public."OperatingFact" f
          WHERE f."projectId" = p_project_id
            AND f."occurredAt" > v_now_utc
        ),
        'infinity'::TIMESTAMP(3)
      ),
      COALESCE(
        (
          SELECT MIN(a."effectiveFrom")
          FROM public."ProjectAffiliateAssignment" a
          WHERE a."projectId" = p_project_id
            AND a."effectiveFrom" > v_now_utc
        ),
        'infinity'::TIMESTAMP(3)
      ),
      COALESCE(
        (
          SELECT MIN(a."endedAt")
          FROM public."ProjectAffiliateAssignment" a
          WHERE a."projectId" = p_project_id
            AND a."endedAt" IS NOT NULL
            AND a."endedAt" > v_now_utc
        ),
        'infinity'::TIMESTAMP(3)
      ),
      COALESCE(
        (
          SELECT MIN(op."paidAt")
          FROM public."RegisteredOperationalPayment" op
          WHERE op."projectId" = p_project_id
            AND op."paidAt" > v_now_utc
        ),
        'infinity'::TIMESTAMP(3)
      )
    ),
    'infinity'::TIMESTAMP(3)
  )
  INTO v_next;

  RETURN v_next;
END $$;

REVOKE ALL ON FUNCTION public."jg_plwm_recompute_next_boundary_utc_v1"(TEXT) FROM PUBLIC;

-- Direct projectId tables (no intraday future timestamp column)
CREATE OR REPLACE FUNCTION public."jg_plwm_touch_direct_ins_v1"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_now_utc CONSTANT TIMESTAMP(3) := (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::TIMESTAMP(3);
BEGIN
  INSERT INTO public."ProjectLedgerWatermark" ("projectId", "version", "updatedAt")
  SELECT DISTINCT r."projectId", 1, CURRENT_TIMESTAMP
  FROM new_rows r
  WHERE NULLIF(r."projectId", '') IS NOT NULL
  ORDER BY r."projectId"
  ON CONFLICT ("projectId") DO UPDATE
  SET "version" = public."ProjectLedgerWatermark"."version" + 1,
      "nextBoundaryAt" = CASE
        WHEN public."ProjectLedgerWatermark"."nextBoundaryAt" IS NOT NULL
             AND public."ProjectLedgerWatermark"."nextBoundaryAt" <= v_now_utc
          THEN public."jg_plwm_recompute_next_boundary_utc_v1"(public."ProjectLedgerWatermark"."projectId")
        ELSE public."ProjectLedgerWatermark"."nextBoundaryAt"
      END,
      "updatedAt" = CURRENT_TIMESTAMP;
  RETURN NULL;
END $$;

REVOKE ALL ON FUNCTION public."jg_plwm_touch_direct_ins_v1"() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public."jg_plwm_touch_direct_upd_v1"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_now_utc CONSTANT TIMESTAMP(3) := (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::TIMESTAMP(3);
BEGIN
  INSERT INTO public."ProjectLedgerWatermark" ("projectId", "version", "updatedAt")
  SELECT DISTINCT p."projectId", 1, CURRENT_TIMESTAMP
  FROM (
    SELECT "projectId" FROM new_rows
    UNION
    SELECT "projectId" FROM old_rows
  ) p
  WHERE NULLIF(p."projectId", '') IS NOT NULL
  ORDER BY p."projectId"
  ON CONFLICT ("projectId") DO UPDATE
  SET "version" = public."ProjectLedgerWatermark"."version" + 1,
      "nextBoundaryAt" = CASE
        WHEN public."ProjectLedgerWatermark"."nextBoundaryAt" IS NOT NULL
             AND public."ProjectLedgerWatermark"."nextBoundaryAt" <= v_now_utc
          THEN public."jg_plwm_recompute_next_boundary_utc_v1"(public."ProjectLedgerWatermark"."projectId")
        ELSE public."ProjectLedgerWatermark"."nextBoundaryAt"
      END,
      "updatedAt" = CURRENT_TIMESTAMP;
  RETURN NULL;
END $$;

REVOKE ALL ON FUNCTION public."jg_plwm_touch_direct_upd_v1"() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public."jg_plwm_touch_direct_del_v1"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_now_utc CONSTANT TIMESTAMP(3) := (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::TIMESTAMP(3);
BEGIN
  INSERT INTO public."ProjectLedgerWatermark" ("projectId", "version", "updatedAt")
  SELECT DISTINCT r."projectId", 1, CURRENT_TIMESTAMP
  FROM old_rows r
  WHERE NULLIF(r."projectId", '') IS NOT NULL
  ORDER BY r."projectId"
  ON CONFLICT ("projectId") DO UPDATE
  SET "version" = public."ProjectLedgerWatermark"."version" + 1,
      "nextBoundaryAt" = CASE
        WHEN public."ProjectLedgerWatermark"."nextBoundaryAt" IS NOT NULL
             AND public."ProjectLedgerWatermark"."nextBoundaryAt" <= v_now_utc
          THEN public."jg_plwm_recompute_next_boundary_utc_v1"(public."ProjectLedgerWatermark"."projectId")
        ELSE public."ProjectLedgerWatermark"."nextBoundaryAt"
      END,
      "updatedAt" = CURRENT_TIMESTAMP;
  RETURN NULL;
END $$;

REVOKE ALL ON FUNCTION public."jg_plwm_touch_direct_del_v1"() FROM PUBLIC;

-- OperatingFact: tracks earliest future occurredAt (UTC) boundary
CREATE OR REPLACE FUNCTION public."jg_plwm_touch_fact_ins_v1"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_now_utc CONSTANT TIMESTAMP(3) := (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::TIMESTAMP(3);
BEGIN
  INSERT INTO public."ProjectLedgerWatermark" ("projectId", "version", "nextBoundaryAt", "updatedAt")
  SELECT
    r."projectId",
    1,
    MIN(r."occurredAt") FILTER (WHERE r."occurredAt" > v_now_utc),
    CURRENT_TIMESTAMP
  FROM new_rows r
  WHERE NULLIF(r."projectId", '') IS NOT NULL
  GROUP BY r."projectId"
  ORDER BY r."projectId"
  ON CONFLICT ("projectId") DO UPDATE
  SET "version" = public."ProjectLedgerWatermark"."version" + 1,
      "nextBoundaryAt" = CASE
        WHEN public."ProjectLedgerWatermark"."nextBoundaryAt" IS NOT NULL
             AND public."ProjectLedgerWatermark"."nextBoundaryAt" <= v_now_utc
          THEN public."jg_plwm_recompute_next_boundary_utc_v1"(public."ProjectLedgerWatermark"."projectId")
        WHEN EXCLUDED."nextBoundaryAt" IS NULL THEN public."ProjectLedgerWatermark"."nextBoundaryAt"
        WHEN public."ProjectLedgerWatermark"."nextBoundaryAt" IS NULL THEN EXCLUDED."nextBoundaryAt"
        ELSE LEAST(public."ProjectLedgerWatermark"."nextBoundaryAt", EXCLUDED."nextBoundaryAt")
      END,
      "updatedAt" = CURRENT_TIMESTAMP;
  RETURN NULL;
END $$;

REVOKE ALL ON FUNCTION public."jg_plwm_touch_fact_ins_v1"() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public."jg_plwm_touch_fact_upd_v1"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  INSERT INTO public."ProjectLedgerWatermark" ("projectId", "version", "nextBoundaryAt", "updatedAt")
  SELECT
    p."projectId",
    1,
    public."jg_plwm_recompute_next_boundary_utc_v1"(p."projectId"),
    CURRENT_TIMESTAMP
  FROM (
    SELECT "projectId" FROM new_rows
    UNION
    SELECT "projectId" FROM old_rows
  ) p
  WHERE NULLIF(p."projectId", '') IS NOT NULL
  ORDER BY p."projectId"
  ON CONFLICT ("projectId") DO UPDATE
  SET "version" = public."ProjectLedgerWatermark"."version" + 1,
      "nextBoundaryAt" = EXCLUDED."nextBoundaryAt",
      "updatedAt" = CURRENT_TIMESTAMP;
  RETURN NULL;
END $$;

REVOKE ALL ON FUNCTION public."jg_plwm_touch_fact_upd_v1"() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public."jg_plwm_touch_boundary_del_v1"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  INSERT INTO public."ProjectLedgerWatermark" ("projectId", "version", "nextBoundaryAt", "updatedAt")
  SELECT
    p."projectId",
    1,
    public."jg_plwm_recompute_next_boundary_utc_v1"(p."projectId"),
    CURRENT_TIMESTAMP
  FROM (
    SELECT DISTINCT "projectId" FROM old_rows
  ) p
  WHERE NULLIF(p."projectId", '') IS NOT NULL
  ORDER BY p."projectId"
  ON CONFLICT ("projectId") DO UPDATE
  SET "version" = public."ProjectLedgerWatermark"."version" + 1,
      "nextBoundaryAt" = EXCLUDED."nextBoundaryAt",
      "updatedAt" = CURRENT_TIMESTAMP;
  RETURN NULL;
END $$;

REVOKE ALL ON FUNCTION public."jg_plwm_touch_boundary_del_v1"() FROM PUBLIC;

-- ProjectAffiliateAssignment: tracks earliest future effectiveFrom/endedAt (UTC) boundary
CREATE OR REPLACE FUNCTION public."jg_plwm_touch_affiliate_ins_v1"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_now_utc CONSTANT TIMESTAMP(3) := (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::TIMESTAMP(3);
BEGIN
  INSERT INTO public."ProjectLedgerWatermark" ("projectId", "version", "nextBoundaryAt", "updatedAt")
  SELECT
    p."projectId",
    1,
    MIN(p."futureAt"),
    CURRENT_TIMESTAMP
  FROM (
    SELECT r."projectId",
           CASE WHEN r."effectiveFrom" > v_now_utc THEN r."effectiveFrom" ELSE NULL END AS "futureAt"
    FROM new_rows r
    UNION ALL
    SELECT r."projectId",
           CASE WHEN r."endedAt" IS NOT NULL AND r."endedAt" > v_now_utc THEN r."endedAt" ELSE NULL END AS "futureAt"
    FROM new_rows r
  ) p
  WHERE NULLIF(p."projectId", '') IS NOT NULL
  GROUP BY p."projectId"
  ORDER BY p."projectId"
  ON CONFLICT ("projectId") DO UPDATE
  SET "version" = public."ProjectLedgerWatermark"."version" + 1,
      "nextBoundaryAt" = CASE
        WHEN public."ProjectLedgerWatermark"."nextBoundaryAt" IS NOT NULL
             AND public."ProjectLedgerWatermark"."nextBoundaryAt" <= v_now_utc
          THEN public."jg_plwm_recompute_next_boundary_utc_v1"(public."ProjectLedgerWatermark"."projectId")
        WHEN EXCLUDED."nextBoundaryAt" IS NULL THEN public."ProjectLedgerWatermark"."nextBoundaryAt"
        WHEN public."ProjectLedgerWatermark"."nextBoundaryAt" IS NULL THEN EXCLUDED."nextBoundaryAt"
        ELSE LEAST(public."ProjectLedgerWatermark"."nextBoundaryAt", EXCLUDED."nextBoundaryAt")
      END,
      "updatedAt" = CURRENT_TIMESTAMP;
  RETURN NULL;
END $$;

REVOKE ALL ON FUNCTION public."jg_plwm_touch_affiliate_ins_v1"() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public."jg_plwm_touch_affiliate_upd_v1"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  INSERT INTO public."ProjectLedgerWatermark" ("projectId", "version", "nextBoundaryAt", "updatedAt")
  SELECT
    p."projectId",
    1,
    public."jg_plwm_recompute_next_boundary_utc_v1"(p."projectId"),
    CURRENT_TIMESTAMP
  FROM (
    SELECT "projectId" FROM new_rows
    UNION
    SELECT "projectId" FROM old_rows
  ) p
  WHERE NULLIF(p."projectId", '') IS NOT NULL
  ORDER BY p."projectId"
  ON CONFLICT ("projectId") DO UPDATE
  SET "version" = public."ProjectLedgerWatermark"."version" + 1,
      "nextBoundaryAt" = EXCLUDED."nextBoundaryAt",
      "updatedAt" = CURRENT_TIMESTAMP;
  RETURN NULL;
END $$;

REVOKE ALL ON FUNCTION public."jg_plwm_touch_affiliate_upd_v1"() FROM PUBLIC;

-- RegisteredOperationalPayment: tracks earliest future paidAt (UTC) boundary
CREATE OR REPLACE FUNCTION public."jg_plwm_touch_op_pay_ins_v1"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_now_utc CONSTANT TIMESTAMP(3) := (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::TIMESTAMP(3);
BEGIN
  INSERT INTO public."ProjectLedgerWatermark" ("projectId", "version", "nextBoundaryAt", "updatedAt")
  SELECT
    r."projectId",
    1,
    MIN(r."paidAt") FILTER (WHERE r."paidAt" > v_now_utc),
    CURRENT_TIMESTAMP
  FROM new_rows r
  WHERE NULLIF(r."projectId", '') IS NOT NULL
  GROUP BY r."projectId"
  ORDER BY r."projectId"
  ON CONFLICT ("projectId") DO UPDATE
  SET "version" = public."ProjectLedgerWatermark"."version" + 1,
      "nextBoundaryAt" = CASE
        WHEN public."ProjectLedgerWatermark"."nextBoundaryAt" IS NOT NULL
             AND public."ProjectLedgerWatermark"."nextBoundaryAt" <= v_now_utc
          THEN public."jg_plwm_recompute_next_boundary_utc_v1"(public."ProjectLedgerWatermark"."projectId")
        WHEN EXCLUDED."nextBoundaryAt" IS NULL THEN public."ProjectLedgerWatermark"."nextBoundaryAt"
        WHEN public."ProjectLedgerWatermark"."nextBoundaryAt" IS NULL THEN EXCLUDED."nextBoundaryAt"
        ELSE LEAST(public."ProjectLedgerWatermark"."nextBoundaryAt", EXCLUDED."nextBoundaryAt")
      END,
      "updatedAt" = CURRENT_TIMESTAMP;
  RETURN NULL;
END $$;

REVOKE ALL ON FUNCTION public."jg_plwm_touch_op_pay_ins_v1"() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public."jg_plwm_touch_op_pay_upd_v1"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  INSERT INTO public."ProjectLedgerWatermark" ("projectId", "version", "nextBoundaryAt", "updatedAt")
  SELECT
    p."projectId",
    1,
    public."jg_plwm_recompute_next_boundary_utc_v1"(p."projectId"),
    CURRENT_TIMESTAMP
  FROM (
    SELECT "projectId" FROM new_rows
    UNION
    SELECT "projectId" FROM old_rows
  ) p
  WHERE NULLIF(p."projectId", '') IS NOT NULL
  ORDER BY p."projectId"
  ON CONFLICT ("projectId") DO UPDATE
  SET "version" = public."ProjectLedgerWatermark"."version" + 1,
      "nextBoundaryAt" = EXCLUDED."nextBoundaryAt",
      "updatedAt" = CURRENT_TIMESTAMP;
  RETURN NULL;
END $$;

REVOKE ALL ON FUNCTION public."jg_plwm_touch_op_pay_upd_v1"() FROM PUBLIC;

-- PaymentExecutionRefund: resolves nullable projectId via direct projectId, paymentRequestId, or PaymentExecution -> PaymentRequest
CREATE OR REPLACE FUNCTION public."jg_plwm_touch_payment_refund_ins_v1"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_now_utc CONSTANT TIMESTAMP(3) := (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::TIMESTAMP(3);
BEGIN
  INSERT INTO public."ProjectLedgerWatermark" ("projectId", "version", "updatedAt")
  SELECT DISTINCT p."projectId", 1, CURRENT_TIMESTAMP
  FROM (
    SELECT COALESCE(NULLIF(r."projectId", ''), req_direct."projectId", req_exec."projectId") AS "projectId"
    FROM new_rows r
    LEFT JOIN public."PaymentRequest" req_direct ON req_direct."id" = r."paymentRequestId"
    LEFT JOIN public."PaymentExecution" pe ON pe."id" = r."paymentExecutionId"
    LEFT JOIN public."PaymentRequest" req_exec ON req_exec."id" = pe."paymentRequestId"
  ) p
  WHERE NULLIF(p."projectId", '') IS NOT NULL
  ORDER BY p."projectId"
  ON CONFLICT ("projectId") DO UPDATE
  SET "version" = public."ProjectLedgerWatermark"."version" + 1,
      "nextBoundaryAt" = CASE
        WHEN public."ProjectLedgerWatermark"."nextBoundaryAt" IS NOT NULL
             AND public."ProjectLedgerWatermark"."nextBoundaryAt" <= v_now_utc
          THEN public."jg_plwm_recompute_next_boundary_utc_v1"(public."ProjectLedgerWatermark"."projectId")
        ELSE public."ProjectLedgerWatermark"."nextBoundaryAt"
      END,
      "updatedAt" = CURRENT_TIMESTAMP;
  RETURN NULL;
END $$;

REVOKE ALL ON FUNCTION public."jg_plwm_touch_payment_refund_ins_v1"() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public."jg_plwm_touch_payment_refund_upd_v1"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_now_utc CONSTANT TIMESTAMP(3) := (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::TIMESTAMP(3);
BEGIN
  INSERT INTO public."ProjectLedgerWatermark" ("projectId", "version", "updatedAt")
  SELECT DISTINCT p."projectId", 1, CURRENT_TIMESTAMP
  FROM (
    SELECT COALESCE(NULLIF(r."projectId", ''), req_direct."projectId", req_exec."projectId") AS "projectId"
    FROM (
      SELECT "projectId", "paymentRequestId", "paymentExecutionId" FROM new_rows
      UNION
      SELECT "projectId", "paymentRequestId", "paymentExecutionId" FROM old_rows
    ) r
    LEFT JOIN public."PaymentRequest" req_direct ON req_direct."id" = r."paymentRequestId"
    LEFT JOIN public."PaymentExecution" pe ON pe."id" = r."paymentExecutionId"
    LEFT JOIN public."PaymentRequest" req_exec ON req_exec."id" = pe."paymentRequestId"
  ) p
  WHERE NULLIF(p."projectId", '') IS NOT NULL
  ORDER BY p."projectId"
  ON CONFLICT ("projectId") DO UPDATE
  SET "version" = public."ProjectLedgerWatermark"."version" + 1,
      "nextBoundaryAt" = CASE
        WHEN public."ProjectLedgerWatermark"."nextBoundaryAt" IS NOT NULL
             AND public."ProjectLedgerWatermark"."nextBoundaryAt" <= v_now_utc
          THEN public."jg_plwm_recompute_next_boundary_utc_v1"(public."ProjectLedgerWatermark"."projectId")
        ELSE public."ProjectLedgerWatermark"."nextBoundaryAt"
      END,
      "updatedAt" = CURRENT_TIMESTAMP;
  RETURN NULL;
END $$;

REVOKE ALL ON FUNCTION public."jg_plwm_touch_payment_refund_upd_v1"() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public."jg_plwm_touch_payment_refund_del_v1"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_now_utc CONSTANT TIMESTAMP(3) := (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::TIMESTAMP(3);
BEGIN
  INSERT INTO public."ProjectLedgerWatermark" ("projectId", "version", "updatedAt")
  SELECT DISTINCT p."projectId", 1, CURRENT_TIMESTAMP
  FROM (
    SELECT COALESCE(NULLIF(r."projectId", ''), req_direct."projectId", req_exec."projectId") AS "projectId"
    FROM old_rows r
    LEFT JOIN public."PaymentRequest" req_direct ON req_direct."id" = r."paymentRequestId"
    LEFT JOIN public."PaymentExecution" pe ON pe."id" = r."paymentExecutionId"
    LEFT JOIN public."PaymentRequest" req_exec ON req_exec."id" = pe."paymentRequestId"
  ) p
  WHERE NULLIF(p."projectId", '') IS NOT NULL
  ORDER BY p."projectId"
  ON CONFLICT ("projectId") DO UPDATE
  SET "version" = public."ProjectLedgerWatermark"."version" + 1,
      "nextBoundaryAt" = CASE
        WHEN public."ProjectLedgerWatermark"."nextBoundaryAt" IS NOT NULL
             AND public."ProjectLedgerWatermark"."nextBoundaryAt" <= v_now_utc
          THEN public."jg_plwm_recompute_next_boundary_utc_v1"(public."ProjectLedgerWatermark"."projectId")
        ELSE public."ProjectLedgerWatermark"."nextBoundaryAt"
      END,
      "updatedAt" = CURRENT_TIMESTAMP;
  RETURN NULL;
END $$;

REVOKE ALL ON FUNCTION public."jg_plwm_touch_payment_refund_del_v1"() FROM PUBLIC;

-- Child table triggers (1-2 FK hops to projectId)

-- ExpensePublicCashCostLink -> RegisteredOperationalPayment.projectId
CREATE OR REPLACE FUNCTION public."jg_plwm_touch_cash_link_ins_v1"()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_now_utc CONSTANT TIMESTAMP(3) := (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::TIMESTAMP(3);
BEGIN
  INSERT INTO public."ProjectLedgerWatermark" ("projectId", "version", "updatedAt")
  SELECT DISTINCT p."projectId", 1, CURRENT_TIMESTAMP
  FROM new_rows r
  JOIN public."RegisteredOperationalPayment" p ON p."id" = r."operationalPaymentId"
  WHERE NULLIF(p."projectId", '') IS NOT NULL
  ORDER BY p."projectId"
  ON CONFLICT ("projectId") DO UPDATE
  SET "version" = public."ProjectLedgerWatermark"."version" + 1,
      "nextBoundaryAt" = CASE
        WHEN public."ProjectLedgerWatermark"."nextBoundaryAt" IS NOT NULL
             AND public."ProjectLedgerWatermark"."nextBoundaryAt" <= v_now_utc
          THEN public."jg_plwm_recompute_next_boundary_utc_v1"(public."ProjectLedgerWatermark"."projectId")
        ELSE public."ProjectLedgerWatermark"."nextBoundaryAt"
      END,
      "updatedAt" = CURRENT_TIMESTAMP;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public."jg_plwm_touch_cash_link_ins_v1"() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public."jg_plwm_touch_cash_link_upd_v1"()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_now_utc CONSTANT TIMESTAMP(3) := (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::TIMESTAMP(3);
BEGIN
  INSERT INTO public."ProjectLedgerWatermark" ("projectId", "version", "updatedAt")
  SELECT DISTINCT p."projectId", 1, CURRENT_TIMESTAMP
  FROM (
    SELECT "operationalPaymentId" FROM new_rows
    UNION
    SELECT "operationalPaymentId" FROM old_rows
  ) r
  JOIN public."RegisteredOperationalPayment" p ON p."id" = r."operationalPaymentId"
  WHERE NULLIF(p."projectId", '') IS NOT NULL
  ORDER BY p."projectId"
  ON CONFLICT ("projectId") DO UPDATE
  SET "version" = public."ProjectLedgerWatermark"."version" + 1,
      "nextBoundaryAt" = CASE
        WHEN public."ProjectLedgerWatermark"."nextBoundaryAt" IS NOT NULL
             AND public."ProjectLedgerWatermark"."nextBoundaryAt" <= v_now_utc
          THEN public."jg_plwm_recompute_next_boundary_utc_v1"(public."ProjectLedgerWatermark"."projectId")
        ELSE public."ProjectLedgerWatermark"."nextBoundaryAt"
      END,
      "updatedAt" = CURRENT_TIMESTAMP;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public."jg_plwm_touch_cash_link_upd_v1"() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public."jg_plwm_touch_cash_link_del_v1"()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_now_utc CONSTANT TIMESTAMP(3) := (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::TIMESTAMP(3);
BEGIN
  INSERT INTO public."ProjectLedgerWatermark" ("projectId", "version", "updatedAt")
  SELECT DISTINCT p."projectId", 1, CURRENT_TIMESTAMP
  FROM old_rows r
  JOIN public."RegisteredOperationalPayment" p ON p."id" = r."operationalPaymentId"
  WHERE NULLIF(p."projectId", '') IS NOT NULL
  ORDER BY p."projectId"
  ON CONFLICT ("projectId") DO UPDATE
  SET "version" = public."ProjectLedgerWatermark"."version" + 1,
      "nextBoundaryAt" = CASE
        WHEN public."ProjectLedgerWatermark"."nextBoundaryAt" IS NOT NULL
             AND public."ProjectLedgerWatermark"."nextBoundaryAt" <= v_now_utc
          THEN public."jg_plwm_recompute_next_boundary_utc_v1"(public."ProjectLedgerWatermark"."projectId")
        ELSE public."ProjectLedgerWatermark"."nextBoundaryAt"
      END,
      "updatedAt" = CURRENT_TIMESTAMP;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public."jg_plwm_touch_cash_link_del_v1"() FROM PUBLIC;

-- ClearingCase child tables (clearingCaseId -> ClearingCase.projectId)
CREATE OR REPLACE FUNCTION public."jg_plwm_touch_clearing_case_ins_v1"()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_now_utc CONSTANT TIMESTAMP(3) := (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::TIMESTAMP(3);
BEGIN
  INSERT INTO public."ProjectLedgerWatermark" ("projectId", "version", "updatedAt")
  SELECT DISTINCT c."projectId", 1, CURRENT_TIMESTAMP
  FROM new_rows r
  JOIN public."ClearingCase" c ON c."id" = r."clearingCaseId"
  WHERE NULLIF(c."projectId", '') IS NOT NULL
  ORDER BY c."projectId"
  ON CONFLICT ("projectId") DO UPDATE
  SET "version" = public."ProjectLedgerWatermark"."version" + 1,
      "nextBoundaryAt" = CASE
        WHEN public."ProjectLedgerWatermark"."nextBoundaryAt" IS NOT NULL
             AND public."ProjectLedgerWatermark"."nextBoundaryAt" <= v_now_utc
          THEN public."jg_plwm_recompute_next_boundary_utc_v1"(public."ProjectLedgerWatermark"."projectId")
        ELSE public."ProjectLedgerWatermark"."nextBoundaryAt"
      END,
      "updatedAt" = CURRENT_TIMESTAMP;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public."jg_plwm_touch_clearing_case_ins_v1"() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public."jg_plwm_touch_clearing_case_upd_v1"()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_now_utc CONSTANT TIMESTAMP(3) := (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::TIMESTAMP(3);
BEGIN
  INSERT INTO public."ProjectLedgerWatermark" ("projectId", "version", "updatedAt")
  SELECT DISTINCT c."projectId", 1, CURRENT_TIMESTAMP
  FROM (
    SELECT "clearingCaseId" FROM new_rows
    UNION
    SELECT "clearingCaseId" FROM old_rows
  ) r
  JOIN public."ClearingCase" c ON c."id" = r."clearingCaseId"
  WHERE NULLIF(c."projectId", '') IS NOT NULL
  ORDER BY c."projectId"
  ON CONFLICT ("projectId") DO UPDATE
  SET "version" = public."ProjectLedgerWatermark"."version" + 1,
      "nextBoundaryAt" = CASE
        WHEN public."ProjectLedgerWatermark"."nextBoundaryAt" IS NOT NULL
             AND public."ProjectLedgerWatermark"."nextBoundaryAt" <= v_now_utc
          THEN public."jg_plwm_recompute_next_boundary_utc_v1"(public."ProjectLedgerWatermark"."projectId")
        ELSE public."ProjectLedgerWatermark"."nextBoundaryAt"
      END,
      "updatedAt" = CURRENT_TIMESTAMP;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public."jg_plwm_touch_clearing_case_upd_v1"() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public."jg_plwm_touch_clearing_case_del_v1"()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_now_utc CONSTANT TIMESTAMP(3) := (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::TIMESTAMP(3);
BEGIN
  INSERT INTO public."ProjectLedgerWatermark" ("projectId", "version", "updatedAt")
  SELECT DISTINCT c."projectId", 1, CURRENT_TIMESTAMP
  FROM old_rows r
  JOIN public."ClearingCase" c ON c."id" = r."clearingCaseId"
  WHERE NULLIF(c."projectId", '') IS NOT NULL
  ORDER BY c."projectId"
  ON CONFLICT ("projectId") DO UPDATE
  SET "version" = public."ProjectLedgerWatermark"."version" + 1,
      "nextBoundaryAt" = CASE
        WHEN public."ProjectLedgerWatermark"."nextBoundaryAt" IS NOT NULL
             AND public."ProjectLedgerWatermark"."nextBoundaryAt" <= v_now_utc
          THEN public."jg_plwm_recompute_next_boundary_utc_v1"(public."ProjectLedgerWatermark"."projectId")
        ELSE public."ProjectLedgerWatermark"."nextBoundaryAt"
      END,
      "updatedAt" = CURRENT_TIMESTAMP;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public."jg_plwm_touch_clearing_case_del_v1"() FROM PUBLIC;

-- ClearingEventVersion child tables (eventVersionId -> ClearingEventVersion -> ClearingCase.projectId)
CREATE OR REPLACE FUNCTION public."jg_plwm_touch_clearing_ev_ins_v1"()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_now_utc CONSTANT TIMESTAMP(3) := (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::TIMESTAMP(3);
BEGIN
  INSERT INTO public."ProjectLedgerWatermark" ("projectId", "version", "updatedAt")
  SELECT DISTINCT c."projectId", 1, CURRENT_TIMESTAMP
  FROM new_rows r
  JOIN public."ClearingEventVersion" ev ON ev."id" = r."eventVersionId"
  JOIN public."ClearingCase" c ON c."id" = ev."clearingCaseId"
  WHERE NULLIF(c."projectId", '') IS NOT NULL
  ORDER BY c."projectId"
  ON CONFLICT ("projectId") DO UPDATE
  SET "version" = public."ProjectLedgerWatermark"."version" + 1,
      "nextBoundaryAt" = CASE
        WHEN public."ProjectLedgerWatermark"."nextBoundaryAt" IS NOT NULL
             AND public."ProjectLedgerWatermark"."nextBoundaryAt" <= v_now_utc
          THEN public."jg_plwm_recompute_next_boundary_utc_v1"(public."ProjectLedgerWatermark"."projectId")
        ELSE public."ProjectLedgerWatermark"."nextBoundaryAt"
      END,
      "updatedAt" = CURRENT_TIMESTAMP;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public."jg_plwm_touch_clearing_ev_ins_v1"() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public."jg_plwm_touch_clearing_ev_upd_v1"()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_now_utc CONSTANT TIMESTAMP(3) := (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::TIMESTAMP(3);
BEGIN
  INSERT INTO public."ProjectLedgerWatermark" ("projectId", "version", "updatedAt")
  SELECT DISTINCT c."projectId", 1, CURRENT_TIMESTAMP
  FROM (
    SELECT "eventVersionId" FROM new_rows
    UNION
    SELECT "eventVersionId" FROM old_rows
  ) r
  JOIN public."ClearingEventVersion" ev ON ev."id" = r."eventVersionId"
  JOIN public."ClearingCase" c ON c."id" = ev."clearingCaseId"
  WHERE NULLIF(c."projectId", '') IS NOT NULL
  ORDER BY c."projectId"
  ON CONFLICT ("projectId") DO UPDATE
  SET "version" = public."ProjectLedgerWatermark"."version" + 1,
      "nextBoundaryAt" = CASE
        WHEN public."ProjectLedgerWatermark"."nextBoundaryAt" IS NOT NULL
             AND public."ProjectLedgerWatermark"."nextBoundaryAt" <= v_now_utc
          THEN public."jg_plwm_recompute_next_boundary_utc_v1"(public."ProjectLedgerWatermark"."projectId")
        ELSE public."ProjectLedgerWatermark"."nextBoundaryAt"
      END,
      "updatedAt" = CURRENT_TIMESTAMP;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public."jg_plwm_touch_clearing_ev_upd_v1"() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public."jg_plwm_touch_clearing_ev_del_v1"()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_now_utc CONSTANT TIMESTAMP(3) := (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::TIMESTAMP(3);
BEGIN
  INSERT INTO public."ProjectLedgerWatermark" ("projectId", "version", "updatedAt")
  SELECT DISTINCT c."projectId", 1, CURRENT_TIMESTAMP
  FROM old_rows r
  JOIN public."ClearingEventVersion" ev ON ev."id" = r."eventVersionId"
  JOIN public."ClearingCase" c ON c."id" = ev."clearingCaseId"
  WHERE NULLIF(c."projectId", '') IS NOT NULL
  ORDER BY c."projectId"
  ON CONFLICT ("projectId") DO UPDATE
  SET "version" = public."ProjectLedgerWatermark"."version" + 1,
      "nextBoundaryAt" = CASE
        WHEN public."ProjectLedgerWatermark"."nextBoundaryAt" IS NOT NULL
             AND public."ProjectLedgerWatermark"."nextBoundaryAt" <= v_now_utc
          THEN public."jg_plwm_recompute_next_boundary_utc_v1"(public."ProjectLedgerWatermark"."projectId")
        ELSE public."ProjectLedgerWatermark"."nextBoundaryAt"
      END,
      "updatedAt" = CURRENT_TIMESTAMP;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public."jg_plwm_touch_clearing_ev_del_v1"() FROM PUBLIC;

-- ProjectNecessaryExpenseReserveEntry / Replacement
CREATE OR REPLACE FUNCTION public."jg_plwm_touch_reserve_entry_ins_v1"()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_now_utc CONSTANT TIMESTAMP(3) := (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::TIMESTAMP(3);
BEGIN
  INSERT INTO public."ProjectLedgerWatermark" ("projectId", "version", "updatedAt")
  SELECT DISTINCT p."projectId", 1, CURRENT_TIMESTAMP
  FROM new_rows r
  JOIN public."ProjectNecessaryExpenseReserve" p ON p."id" = r."reserveId"
  WHERE NULLIF(p."projectId", '') IS NOT NULL
  ORDER BY p."projectId"
  ON CONFLICT ("projectId") DO UPDATE
  SET "version" = public."ProjectLedgerWatermark"."version" + 1,
      "nextBoundaryAt" = CASE
        WHEN public."ProjectLedgerWatermark"."nextBoundaryAt" IS NOT NULL
             AND public."ProjectLedgerWatermark"."nextBoundaryAt" <= v_now_utc
          THEN public."jg_plwm_recompute_next_boundary_utc_v1"(public."ProjectLedgerWatermark"."projectId")
        ELSE public."ProjectLedgerWatermark"."nextBoundaryAt"
      END,
      "updatedAt" = CURRENT_TIMESTAMP;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public."jg_plwm_touch_reserve_entry_ins_v1"() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public."jg_plwm_touch_reserve_entry_upd_v1"()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_now_utc CONSTANT TIMESTAMP(3) := (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::TIMESTAMP(3);
BEGIN
  INSERT INTO public."ProjectLedgerWatermark" ("projectId", "version", "updatedAt")
  SELECT DISTINCT p."projectId", 1, CURRENT_TIMESTAMP
  FROM (
    SELECT "reserveId" FROM new_rows
    UNION
    SELECT "reserveId" FROM old_rows
  ) r
  JOIN public."ProjectNecessaryExpenseReserve" p ON p."id" = r."reserveId"
  WHERE NULLIF(p."projectId", '') IS NOT NULL
  ORDER BY p."projectId"
  ON CONFLICT ("projectId") DO UPDATE
  SET "version" = public."ProjectLedgerWatermark"."version" + 1,
      "nextBoundaryAt" = CASE
        WHEN public."ProjectLedgerWatermark"."nextBoundaryAt" IS NOT NULL
             AND public."ProjectLedgerWatermark"."nextBoundaryAt" <= v_now_utc
          THEN public."jg_plwm_recompute_next_boundary_utc_v1"(public."ProjectLedgerWatermark"."projectId")
        ELSE public."ProjectLedgerWatermark"."nextBoundaryAt"
      END,
      "updatedAt" = CURRENT_TIMESTAMP;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public."jg_plwm_touch_reserve_entry_upd_v1"() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public."jg_plwm_touch_reserve_entry_del_v1"()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_now_utc CONSTANT TIMESTAMP(3) := (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::TIMESTAMP(3);
BEGIN
  INSERT INTO public."ProjectLedgerWatermark" ("projectId", "version", "updatedAt")
  SELECT DISTINCT p."projectId", 1, CURRENT_TIMESTAMP
  FROM old_rows r
  JOIN public."ProjectNecessaryExpenseReserve" p ON p."id" = r."reserveId"
  WHERE NULLIF(p."projectId", '') IS NOT NULL
  ORDER BY p."projectId"
  ON CONFLICT ("projectId") DO UPDATE
  SET "version" = public."ProjectLedgerWatermark"."version" + 1,
      "nextBoundaryAt" = CASE
        WHEN public."ProjectLedgerWatermark"."nextBoundaryAt" IS NOT NULL
             AND public."ProjectLedgerWatermark"."nextBoundaryAt" <= v_now_utc
          THEN public."jg_plwm_recompute_next_boundary_utc_v1"(public."ProjectLedgerWatermark"."projectId")
        ELSE public."ProjectLedgerWatermark"."nextBoundaryAt"
      END,
      "updatedAt" = CURRENT_TIMESTAMP;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public."jg_plwm_touch_reserve_entry_del_v1"() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public."jg_plwm_touch_reserve_rep_ins_v1"()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_now_utc CONSTANT TIMESTAMP(3) := (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::TIMESTAMP(3);
BEGIN
  INSERT INTO public."ProjectLedgerWatermark" ("projectId", "version", "updatedAt")
  SELECT DISTINCT p."projectId", 1, CURRENT_TIMESTAMP
  FROM new_rows r
  JOIN public."ProjectNecessaryExpenseReserveEntry" e ON e."id" = r."reserveEntryId"
  JOIN public."ProjectNecessaryExpenseReserve" p ON p."id" = e."reserveId"
  WHERE NULLIF(p."projectId", '') IS NOT NULL
  ORDER BY p."projectId"
  ON CONFLICT ("projectId") DO UPDATE
  SET "version" = public."ProjectLedgerWatermark"."version" + 1,
      "nextBoundaryAt" = CASE
        WHEN public."ProjectLedgerWatermark"."nextBoundaryAt" IS NOT NULL
             AND public."ProjectLedgerWatermark"."nextBoundaryAt" <= v_now_utc
          THEN public."jg_plwm_recompute_next_boundary_utc_v1"(public."ProjectLedgerWatermark"."projectId")
        ELSE public."ProjectLedgerWatermark"."nextBoundaryAt"
      END,
      "updatedAt" = CURRENT_TIMESTAMP;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public."jg_plwm_touch_reserve_rep_ins_v1"() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public."jg_plwm_touch_reserve_rep_upd_v1"()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_now_utc CONSTANT TIMESTAMP(3) := (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::TIMESTAMP(3);
BEGIN
  INSERT INTO public."ProjectLedgerWatermark" ("projectId", "version", "updatedAt")
  SELECT DISTINCT p."projectId", 1, CURRENT_TIMESTAMP
  FROM (
    SELECT "reserveEntryId" FROM new_rows
    UNION
    SELECT "reserveEntryId" FROM old_rows
  ) r
  JOIN public."ProjectNecessaryExpenseReserveEntry" e ON e."id" = r."reserveEntryId"
  JOIN public."ProjectNecessaryExpenseReserve" p ON p."id" = e."reserveId"
  WHERE NULLIF(p."projectId", '') IS NOT NULL
  ORDER BY p."projectId"
  ON CONFLICT ("projectId") DO UPDATE
  SET "version" = public."ProjectLedgerWatermark"."version" + 1,
      "nextBoundaryAt" = CASE
        WHEN public."ProjectLedgerWatermark"."nextBoundaryAt" IS NOT NULL
             AND public."ProjectLedgerWatermark"."nextBoundaryAt" <= v_now_utc
          THEN public."jg_plwm_recompute_next_boundary_utc_v1"(public."ProjectLedgerWatermark"."projectId")
        ELSE public."ProjectLedgerWatermark"."nextBoundaryAt"
      END,
      "updatedAt" = CURRENT_TIMESTAMP;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public."jg_plwm_touch_reserve_rep_upd_v1"() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public."jg_plwm_touch_reserve_rep_del_v1"()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_now_utc CONSTANT TIMESTAMP(3) := (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::TIMESTAMP(3);
BEGIN
  INSERT INTO public."ProjectLedgerWatermark" ("projectId", "version", "updatedAt")
  SELECT DISTINCT p."projectId", 1, CURRENT_TIMESTAMP
  FROM old_rows r
  JOIN public."ProjectNecessaryExpenseReserveEntry" e ON e."id" = r."reserveEntryId"
  JOIN public."ProjectNecessaryExpenseReserve" p ON p."id" = e."reserveId"
  WHERE NULLIF(p."projectId", '') IS NOT NULL
  ORDER BY p."projectId"
  ON CONFLICT ("projectId") DO UPDATE
  SET "version" = public."ProjectLedgerWatermark"."version" + 1,
      "nextBoundaryAt" = CASE
        WHEN public."ProjectLedgerWatermark"."nextBoundaryAt" IS NOT NULL
             AND public."ProjectLedgerWatermark"."nextBoundaryAt" <= v_now_utc
          THEN public."jg_plwm_recompute_next_boundary_utc_v1"(public."ProjectLedgerWatermark"."projectId")
        ELSE public."ProjectLedgerWatermark"."nextBoundaryAt"
      END,
      "updatedAt" = CURRENT_TIMESTAMP;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public."jg_plwm_touch_reserve_rep_del_v1"() FROM PUBLIC;

-- ProjectFundDisputeEntry / Replacement
CREATE OR REPLACE FUNCTION public."jg_plwm_touch_dispute_entry_ins_v1"()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_now_utc CONSTANT TIMESTAMP(3) := (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::TIMESTAMP(3);
BEGIN
  INSERT INTO public."ProjectLedgerWatermark" ("projectId", "version", "updatedAt")
  SELECT DISTINCT p."projectId", 1, CURRENT_TIMESTAMP
  FROM new_rows r
  JOIN public."ProjectFundDispute" p ON p."id" = r."disputeId"
  WHERE NULLIF(p."projectId", '') IS NOT NULL
  ORDER BY p."projectId"
  ON CONFLICT ("projectId") DO UPDATE
  SET "version" = public."ProjectLedgerWatermark"."version" + 1,
      "nextBoundaryAt" = CASE
        WHEN public."ProjectLedgerWatermark"."nextBoundaryAt" IS NOT NULL
             AND public."ProjectLedgerWatermark"."nextBoundaryAt" <= v_now_utc
          THEN public."jg_plwm_recompute_next_boundary_utc_v1"(public."ProjectLedgerWatermark"."projectId")
        ELSE public."ProjectLedgerWatermark"."nextBoundaryAt"
      END,
      "updatedAt" = CURRENT_TIMESTAMP;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public."jg_plwm_touch_dispute_entry_ins_v1"() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public."jg_plwm_touch_dispute_entry_upd_v1"()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_now_utc CONSTANT TIMESTAMP(3) := (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::TIMESTAMP(3);
BEGIN
  INSERT INTO public."ProjectLedgerWatermark" ("projectId", "version", "updatedAt")
  SELECT DISTINCT p."projectId", 1, CURRENT_TIMESTAMP
  FROM (
    SELECT "disputeId" FROM new_rows
    UNION
    SELECT "disputeId" FROM old_rows
  ) r
  JOIN public."ProjectFundDispute" p ON p."id" = r."disputeId"
  WHERE NULLIF(p."projectId", '') IS NOT NULL
  ORDER BY p."projectId"
  ON CONFLICT ("projectId") DO UPDATE
  SET "version" = public."ProjectLedgerWatermark"."version" + 1,
      "nextBoundaryAt" = CASE
        WHEN public."ProjectLedgerWatermark"."nextBoundaryAt" IS NOT NULL
             AND public."ProjectLedgerWatermark"."nextBoundaryAt" <= v_now_utc
          THEN public."jg_plwm_recompute_next_boundary_utc_v1"(public."ProjectLedgerWatermark"."projectId")
        ELSE public."ProjectLedgerWatermark"."nextBoundaryAt"
      END,
      "updatedAt" = CURRENT_TIMESTAMP;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public."jg_plwm_touch_dispute_entry_upd_v1"() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public."jg_plwm_touch_dispute_entry_del_v1"()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_now_utc CONSTANT TIMESTAMP(3) := (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::TIMESTAMP(3);
BEGIN
  INSERT INTO public."ProjectLedgerWatermark" ("projectId", "version", "updatedAt")
  SELECT DISTINCT p."projectId", 1, CURRENT_TIMESTAMP
  FROM old_rows r
  JOIN public."ProjectFundDispute" p ON p."id" = r."disputeId"
  WHERE NULLIF(p."projectId", '') IS NOT NULL
  ORDER BY p."projectId"
  ON CONFLICT ("projectId") DO UPDATE
  SET "version" = public."ProjectLedgerWatermark"."version" + 1,
      "nextBoundaryAt" = CASE
        WHEN public."ProjectLedgerWatermark"."nextBoundaryAt" IS NOT NULL
             AND public."ProjectLedgerWatermark"."nextBoundaryAt" <= v_now_utc
          THEN public."jg_plwm_recompute_next_boundary_utc_v1"(public."ProjectLedgerWatermark"."projectId")
        ELSE public."ProjectLedgerWatermark"."nextBoundaryAt"
      END,
      "updatedAt" = CURRENT_TIMESTAMP;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public."jg_plwm_touch_dispute_entry_del_v1"() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public."jg_plwm_touch_dispute_rep_ins_v1"()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_now_utc CONSTANT TIMESTAMP(3) := (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::TIMESTAMP(3);
BEGIN
  INSERT INTO public."ProjectLedgerWatermark" ("projectId", "version", "updatedAt")
  SELECT DISTINCT p."projectId", 1, CURRENT_TIMESTAMP
  FROM new_rows r
  JOIN public."ProjectFundDisputeEntry" e ON e."id" = r."disputeEntryId"
  JOIN public."ProjectFundDispute" p ON p."id" = e."disputeId"
  WHERE NULLIF(p."projectId", '') IS NOT NULL
  ORDER BY p."projectId"
  ON CONFLICT ("projectId") DO UPDATE
  SET "version" = public."ProjectLedgerWatermark"."version" + 1,
      "nextBoundaryAt" = CASE
        WHEN public."ProjectLedgerWatermark"."nextBoundaryAt" IS NOT NULL
             AND public."ProjectLedgerWatermark"."nextBoundaryAt" <= v_now_utc
          THEN public."jg_plwm_recompute_next_boundary_utc_v1"(public."ProjectLedgerWatermark"."projectId")
        ELSE public."ProjectLedgerWatermark"."nextBoundaryAt"
      END,
      "updatedAt" = CURRENT_TIMESTAMP;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public."jg_plwm_touch_dispute_rep_ins_v1"() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public."jg_plwm_touch_dispute_rep_upd_v1"()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_now_utc CONSTANT TIMESTAMP(3) := (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::TIMESTAMP(3);
BEGIN
  INSERT INTO public."ProjectLedgerWatermark" ("projectId", "version", "updatedAt")
  SELECT DISTINCT p."projectId", 1, CURRENT_TIMESTAMP
  FROM (
    SELECT "disputeEntryId" FROM new_rows
    UNION
    SELECT "disputeEntryId" FROM old_rows
  ) r
  JOIN public."ProjectFundDisputeEntry" e ON e."id" = r."disputeEntryId"
  JOIN public."ProjectFundDispute" p ON p."id" = e."disputeId"
  WHERE NULLIF(p."projectId", '') IS NOT NULL
  ORDER BY p."projectId"
  ON CONFLICT ("projectId") DO UPDATE
  SET "version" = public."ProjectLedgerWatermark"."version" + 1,
      "nextBoundaryAt" = CASE
        WHEN public."ProjectLedgerWatermark"."nextBoundaryAt" IS NOT NULL
             AND public."ProjectLedgerWatermark"."nextBoundaryAt" <= v_now_utc
          THEN public."jg_plwm_recompute_next_boundary_utc_v1"(public."ProjectLedgerWatermark"."projectId")
        ELSE public."ProjectLedgerWatermark"."nextBoundaryAt"
      END,
      "updatedAt" = CURRENT_TIMESTAMP;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public."jg_plwm_touch_dispute_rep_upd_v1"() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public."jg_plwm_touch_dispute_rep_del_v1"()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_now_utc CONSTANT TIMESTAMP(3) := (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::TIMESTAMP(3);
BEGIN
  INSERT INTO public."ProjectLedgerWatermark" ("projectId", "version", "updatedAt")
  SELECT DISTINCT p."projectId", 1, CURRENT_TIMESTAMP
  FROM old_rows r
  JOIN public."ProjectFundDisputeEntry" e ON e."id" = r."disputeEntryId"
  JOIN public."ProjectFundDispute" p ON p."id" = e."disputeId"
  WHERE NULLIF(p."projectId", '') IS NOT NULL
  ORDER BY p."projectId"
  ON CONFLICT ("projectId") DO UPDATE
  SET "version" = public."ProjectLedgerWatermark"."version" + 1,
      "nextBoundaryAt" = CASE
        WHEN public."ProjectLedgerWatermark"."nextBoundaryAt" IS NOT NULL
             AND public."ProjectLedgerWatermark"."nextBoundaryAt" <= v_now_utc
          THEN public."jg_plwm_recompute_next_boundary_utc_v1"(public."ProjectLedgerWatermark"."projectId")
        ELSE public."ProjectLedgerWatermark"."nextBoundaryAt"
      END,
      "updatedAt" = CURRENT_TIMESTAMP;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public."jg_plwm_touch_dispute_rep_del_v1"() FROM PUBLIC;

-- HistoricalFinancialTakeoverActivation / Compensation -> HistoricalFinancialTakeoverBatch.projectId
CREATE OR REPLACE FUNCTION public."jg_plwm_touch_takeover_batch_ins_v1"()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_now_utc CONSTANT TIMESTAMP(3) := (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::TIMESTAMP(3);
BEGIN
  INSERT INTO public."ProjectLedgerWatermark" ("projectId", "version", "updatedAt")
  SELECT DISTINCT b."projectId", 1, CURRENT_TIMESTAMP
  FROM new_rows r
  JOIN public."HistoricalFinancialTakeoverBatch" b ON b."id" = r."batchId"
  WHERE NULLIF(b."projectId", '') IS NOT NULL
  ORDER BY b."projectId"
  ON CONFLICT ("projectId") DO UPDATE
  SET "version" = public."ProjectLedgerWatermark"."version" + 1,
      "nextBoundaryAt" = CASE
        WHEN public."ProjectLedgerWatermark"."nextBoundaryAt" IS NOT NULL
             AND public."ProjectLedgerWatermark"."nextBoundaryAt" <= v_now_utc
          THEN public."jg_plwm_recompute_next_boundary_utc_v1"(public."ProjectLedgerWatermark"."projectId")
        ELSE public."ProjectLedgerWatermark"."nextBoundaryAt"
      END,
      "updatedAt" = CURRENT_TIMESTAMP;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public."jg_plwm_touch_takeover_batch_ins_v1"() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public."jg_plwm_touch_takeover_batch_upd_v1"()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_now_utc CONSTANT TIMESTAMP(3) := (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::TIMESTAMP(3);
BEGIN
  INSERT INTO public."ProjectLedgerWatermark" ("projectId", "version", "updatedAt")
  SELECT DISTINCT b."projectId", 1, CURRENT_TIMESTAMP
  FROM (
    SELECT "batchId" FROM new_rows
    UNION
    SELECT "batchId" FROM old_rows
  ) r
  JOIN public."HistoricalFinancialTakeoverBatch" b ON b."id" = r."batchId"
  WHERE NULLIF(b."projectId", '') IS NOT NULL
  ORDER BY b."projectId"
  ON CONFLICT ("projectId") DO UPDATE
  SET "version" = public."ProjectLedgerWatermark"."version" + 1,
      "nextBoundaryAt" = CASE
        WHEN public."ProjectLedgerWatermark"."nextBoundaryAt" IS NOT NULL
             AND public."ProjectLedgerWatermark"."nextBoundaryAt" <= v_now_utc
          THEN public."jg_plwm_recompute_next_boundary_utc_v1"(public."ProjectLedgerWatermark"."projectId")
        ELSE public."ProjectLedgerWatermark"."nextBoundaryAt"
      END,
      "updatedAt" = CURRENT_TIMESTAMP;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public."jg_plwm_touch_takeover_batch_upd_v1"() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public."jg_plwm_touch_takeover_batch_del_v1"()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_now_utc CONSTANT TIMESTAMP(3) := (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::TIMESTAMP(3);
BEGIN
  INSERT INTO public."ProjectLedgerWatermark" ("projectId", "version", "updatedAt")
  SELECT DISTINCT b."projectId", 1, CURRENT_TIMESTAMP
  FROM old_rows r
  JOIN public."HistoricalFinancialTakeoverBatch" b ON b."id" = r."batchId"
  WHERE NULLIF(b."projectId", '') IS NOT NULL
  ORDER BY b."projectId"
  ON CONFLICT ("projectId") DO UPDATE
  SET "version" = public."ProjectLedgerWatermark"."version" + 1,
      "nextBoundaryAt" = CASE
        WHEN public."ProjectLedgerWatermark"."nextBoundaryAt" IS NOT NULL
             AND public."ProjectLedgerWatermark"."nextBoundaryAt" <= v_now_utc
          THEN public."jg_plwm_recompute_next_boundary_utc_v1"(public."ProjectLedgerWatermark"."projectId")
        ELSE public."ProjectLedgerWatermark"."nextBoundaryAt"
      END,
      "updatedAt" = CURRENT_TIMESTAMP;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public."jg_plwm_touch_takeover_batch_del_v1"() FROM PUBLIC;

-- PaymentExecution -> PaymentRequest.projectId
CREATE OR REPLACE FUNCTION public."jg_plwm_touch_payment_exec_ins_v1"()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_now_utc CONSTANT TIMESTAMP(3) := (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::TIMESTAMP(3);
BEGIN
  INSERT INTO public."ProjectLedgerWatermark" ("projectId", "version", "updatedAt")
  SELECT DISTINCT req."projectId", 1, CURRENT_TIMESTAMP
  FROM new_rows r
  JOIN public."PaymentRequest" req ON req."id" = r."paymentRequestId"
  WHERE NULLIF(req."projectId", '') IS NOT NULL
  ORDER BY req."projectId"
  ON CONFLICT ("projectId") DO UPDATE
  SET "version" = public."ProjectLedgerWatermark"."version" + 1,
      "nextBoundaryAt" = CASE
        WHEN public."ProjectLedgerWatermark"."nextBoundaryAt" IS NOT NULL
             AND public."ProjectLedgerWatermark"."nextBoundaryAt" <= v_now_utc
          THEN public."jg_plwm_recompute_next_boundary_utc_v1"(public."ProjectLedgerWatermark"."projectId")
        ELSE public."ProjectLedgerWatermark"."nextBoundaryAt"
      END,
      "updatedAt" = CURRENT_TIMESTAMP;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public."jg_plwm_touch_payment_exec_ins_v1"() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public."jg_plwm_touch_payment_exec_upd_v1"()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_now_utc CONSTANT TIMESTAMP(3) := (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::TIMESTAMP(3);
BEGIN
  INSERT INTO public."ProjectLedgerWatermark" ("projectId", "version", "updatedAt")
  SELECT DISTINCT req."projectId", 1, CURRENT_TIMESTAMP
  FROM (
    SELECT "paymentRequestId" FROM new_rows
    UNION
    SELECT "paymentRequestId" FROM old_rows
  ) r
  JOIN public."PaymentRequest" req ON req."id" = r."paymentRequestId"
  WHERE NULLIF(req."projectId", '') IS NOT NULL
  ORDER BY req."projectId"
  ON CONFLICT ("projectId") DO UPDATE
  SET "version" = public."ProjectLedgerWatermark"."version" + 1,
      "nextBoundaryAt" = CASE
        WHEN public."ProjectLedgerWatermark"."nextBoundaryAt" IS NOT NULL
             AND public."ProjectLedgerWatermark"."nextBoundaryAt" <= v_now_utc
          THEN public."jg_plwm_recompute_next_boundary_utc_v1"(public."ProjectLedgerWatermark"."projectId")
        ELSE public."ProjectLedgerWatermark"."nextBoundaryAt"
      END,
      "updatedAt" = CURRENT_TIMESTAMP;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public."jg_plwm_touch_payment_exec_upd_v1"() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public."jg_plwm_touch_payment_exec_del_v1"()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_now_utc CONSTANT TIMESTAMP(3) := (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::TIMESTAMP(3);
BEGIN
  INSERT INTO public."ProjectLedgerWatermark" ("projectId", "version", "updatedAt")
  SELECT DISTINCT req."projectId", 1, CURRENT_TIMESTAMP
  FROM old_rows r
  JOIN public."PaymentRequest" req ON req."id" = r."paymentRequestId"
  WHERE NULLIF(req."projectId", '') IS NOT NULL
  ORDER BY req."projectId"
  ON CONFLICT ("projectId") DO UPDATE
  SET "version" = public."ProjectLedgerWatermark"."version" + 1,
      "nextBoundaryAt" = CASE
        WHEN public."ProjectLedgerWatermark"."nextBoundaryAt" IS NOT NULL
             AND public."ProjectLedgerWatermark"."nextBoundaryAt" <= v_now_utc
          THEN public."jg_plwm_recompute_next_boundary_utc_v1"(public."ProjectLedgerWatermark"."projectId")
        ELSE public."ProjectLedgerWatermark"."nextBoundaryAt"
      END,
      "updatedAt" = CURRENT_TIMESTAMP;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public."jg_plwm_touch_payment_exec_del_v1"() FROM PUBLIC;

-- RegisteredPaymentVoucher / RegisteredPaymentFunding -> PaymentExecution -> PaymentRequest.projectId
CREATE OR REPLACE FUNCTION public."jg_plwm_touch_payment_exec_child_ins_v1"()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_now_utc CONSTANT TIMESTAMP(3) := (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::TIMESTAMP(3);
BEGIN
  INSERT INTO public."ProjectLedgerWatermark" ("projectId", "version", "updatedAt")
  SELECT DISTINCT req."projectId", 1, CURRENT_TIMESTAMP
  FROM new_rows r
  JOIN public."PaymentExecution" pe ON pe."id" = r."executionId"
  JOIN public."PaymentRequest" req ON req."id" = pe."paymentRequestId"
  WHERE NULLIF(req."projectId", '') IS NOT NULL
  ORDER BY req."projectId"
  ON CONFLICT ("projectId") DO UPDATE
  SET "version" = public."ProjectLedgerWatermark"."version" + 1,
      "nextBoundaryAt" = CASE
        WHEN public."ProjectLedgerWatermark"."nextBoundaryAt" IS NOT NULL
             AND public."ProjectLedgerWatermark"."nextBoundaryAt" <= v_now_utc
          THEN public."jg_plwm_recompute_next_boundary_utc_v1"(public."ProjectLedgerWatermark"."projectId")
        ELSE public."ProjectLedgerWatermark"."nextBoundaryAt"
      END,
      "updatedAt" = CURRENT_TIMESTAMP;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public."jg_plwm_touch_payment_exec_child_ins_v1"() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public."jg_plwm_touch_payment_exec_child_upd_v1"()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_now_utc CONSTANT TIMESTAMP(3) := (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::TIMESTAMP(3);
BEGIN
  INSERT INTO public."ProjectLedgerWatermark" ("projectId", "version", "updatedAt")
  SELECT DISTINCT req."projectId", 1, CURRENT_TIMESTAMP
  FROM (
    SELECT "executionId" FROM new_rows
    UNION
    SELECT "executionId" FROM old_rows
  ) r
  JOIN public."PaymentExecution" pe ON pe."id" = r."executionId"
  JOIN public."PaymentRequest" req ON req."id" = pe."paymentRequestId"
  WHERE NULLIF(req."projectId", '') IS NOT NULL
  ORDER BY req."projectId"
  ON CONFLICT ("projectId") DO UPDATE
  SET "version" = public."ProjectLedgerWatermark"."version" + 1,
      "nextBoundaryAt" = CASE
        WHEN public."ProjectLedgerWatermark"."nextBoundaryAt" IS NOT NULL
             AND public."ProjectLedgerWatermark"."nextBoundaryAt" <= v_now_utc
          THEN public."jg_plwm_recompute_next_boundary_utc_v1"(public."ProjectLedgerWatermark"."projectId")
        ELSE public."ProjectLedgerWatermark"."nextBoundaryAt"
      END,
      "updatedAt" = CURRENT_TIMESTAMP;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public."jg_plwm_touch_payment_exec_child_upd_v1"() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public."jg_plwm_touch_payment_exec_child_del_v1"()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_now_utc CONSTANT TIMESTAMP(3) := (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::TIMESTAMP(3);
BEGIN
  INSERT INTO public."ProjectLedgerWatermark" ("projectId", "version", "updatedAt")
  SELECT DISTINCT req."projectId", 1, CURRENT_TIMESTAMP
  FROM old_rows r
  JOIN public."PaymentExecution" pe ON pe."id" = r."executionId"
  JOIN public."PaymentRequest" req ON req."id" = pe."paymentRequestId"
  WHERE NULLIF(req."projectId", '') IS NOT NULL
  ORDER BY req."projectId"
  ON CONFLICT ("projectId") DO UPDATE
  SET "version" = public."ProjectLedgerWatermark"."version" + 1,
      "nextBoundaryAt" = CASE
        WHEN public."ProjectLedgerWatermark"."nextBoundaryAt" IS NOT NULL
             AND public."ProjectLedgerWatermark"."nextBoundaryAt" <= v_now_utc
          THEN public."jg_plwm_recompute_next_boundary_utc_v1"(public."ProjectLedgerWatermark"."projectId")
        ELSE public."ProjectLedgerWatermark"."nextBoundaryAt"
      END,
      "updatedAt" = CURRENT_TIMESTAMP;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public."jg_plwm_touch_payment_exec_child_del_v1"() FROM PUBLIC;

-- Global reference tables (CompanyEntityVersion, RegisteredFundAccount) -> '__GLOBAL__'
CREATE OR REPLACE FUNCTION public."jg_plwm_touch_global_v1"()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  INSERT INTO public."ProjectLedgerWatermark" ("projectId", "version", "updatedAt")
  VALUES ('__GLOBAL__', 1, CURRENT_TIMESTAMP)
  ON CONFLICT ("projectId") DO UPDATE
  SET "version" = public."ProjectLedgerWatermark"."version" + 1, "updatedAt" = CURRENT_TIMESTAMP;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public."jg_plwm_touch_global_v1"() FROM PUBLIC;

-- ============================================================================
-- 4. Attach idempotent AFTER STATEMENT triggers to unsealed source tables
-- ============================================================================

-- 4a. OperatingFact (with future occurredAt UTC boundary tracking)
DROP TRIGGER IF EXISTS "jg_plwm_operating_fact_ins" ON public."OperatingFact";
CREATE TRIGGER "jg_plwm_operating_fact_ins"
  AFTER INSERT ON public."OperatingFact"
  REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT
  EXECUTE FUNCTION public."jg_plwm_touch_fact_ins_v1"();

DROP TRIGGER IF EXISTS "jg_plwm_operating_fact_upd" ON public."OperatingFact";
CREATE TRIGGER "jg_plwm_operating_fact_upd"
  AFTER UPDATE ON public."OperatingFact"
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
  FOR EACH STATEMENT
  EXECUTE FUNCTION public."jg_plwm_touch_fact_upd_v1"();

DROP TRIGGER IF EXISTS "jg_plwm_operating_fact_del" ON public."OperatingFact";
CREATE TRIGGER "jg_plwm_operating_fact_del"
  AFTER DELETE ON public."OperatingFact"
  REFERENCING OLD TABLE AS old_rows
  FOR EACH STATEMENT
  EXECUTE FUNCTION public."jg_plwm_touch_boundary_del_v1"();

-- 4b. ProjectAffiliateAssignment (with future effectiveFrom/endedAt UTC boundary tracking)
DROP TRIGGER IF EXISTS "jg_plwm_affiliate_assignment_ins" ON public."ProjectAffiliateAssignment";
CREATE TRIGGER "jg_plwm_affiliate_assignment_ins"
  AFTER INSERT ON public."ProjectAffiliateAssignment"
  REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT
  EXECUTE FUNCTION public."jg_plwm_touch_affiliate_ins_v1"();

DROP TRIGGER IF EXISTS "jg_plwm_affiliate_assignment_upd" ON public."ProjectAffiliateAssignment";
CREATE TRIGGER "jg_plwm_affiliate_assignment_upd"
  AFTER UPDATE ON public."ProjectAffiliateAssignment"
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
  FOR EACH STATEMENT
  EXECUTE FUNCTION public."jg_plwm_touch_affiliate_upd_v1"();

DROP TRIGGER IF EXISTS "jg_plwm_affiliate_assignment_del" ON public."ProjectAffiliateAssignment";
CREATE TRIGGER "jg_plwm_affiliate_assignment_del"
  AFTER DELETE ON public."ProjectAffiliateAssignment"
  REFERENCING OLD TABLE AS old_rows
  FOR EACH STATEMENT
  EXECUTE FUNCTION public."jg_plwm_touch_boundary_del_v1"();

-- 4b2. RegisteredOperationalPayment (with future paidAt UTC boundary tracking)
DROP TRIGGER IF EXISTS "jg_plwm_operational_payment_ins" ON public."RegisteredOperationalPayment";
CREATE TRIGGER "jg_plwm_operational_payment_ins"
  AFTER INSERT ON public."RegisteredOperationalPayment"
  REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT
  EXECUTE FUNCTION public."jg_plwm_touch_op_pay_ins_v1"();

DROP TRIGGER IF EXISTS "jg_plwm_operational_payment_upd" ON public."RegisteredOperationalPayment";
CREATE TRIGGER "jg_plwm_operational_payment_upd"
  AFTER UPDATE ON public."RegisteredOperationalPayment"
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
  FOR EACH STATEMENT
  EXECUTE FUNCTION public."jg_plwm_touch_op_pay_upd_v1"();

DROP TRIGGER IF EXISTS "jg_plwm_operational_payment_del" ON public."RegisteredOperationalPayment";
CREATE TRIGGER "jg_plwm_operational_payment_del"
  AFTER DELETE ON public."RegisteredOperationalPayment"
  REFERENCING OLD TABLE AS old_rows
  FOR EACH STATEMENT
  EXECUTE FUNCTION public."jg_plwm_touch_boundary_del_v1"();

-- 4b3. PaymentExecutionRefund (nullable projectId resolved via PaymentRequest / PaymentExecution)
DROP TRIGGER IF EXISTS "jg_plwm_payment_refund_ins" ON public."PaymentExecutionRefund";
CREATE TRIGGER "jg_plwm_payment_refund_ins"
  AFTER INSERT ON public."PaymentExecutionRefund"
  REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT
  EXECUTE FUNCTION public."jg_plwm_touch_payment_refund_ins_v1"();

DROP TRIGGER IF EXISTS "jg_plwm_payment_refund_upd" ON public."PaymentExecutionRefund";
CREATE TRIGGER "jg_plwm_payment_refund_upd"
  AFTER UPDATE ON public."PaymentExecutionRefund"
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
  FOR EACH STATEMENT
  EXECUTE FUNCTION public."jg_plwm_touch_payment_refund_upd_v1"();

DROP TRIGGER IF EXISTS "jg_plwm_payment_refund_del" ON public."PaymentExecutionRefund";
CREATE TRIGGER "jg_plwm_payment_refund_del"
  AFTER DELETE ON public."PaymentExecutionRefund"
  REFERENCING OLD TABLE AS old_rows
  FOR EACH STATEMENT
  EXECUTE FUNCTION public."jg_plwm_touch_payment_refund_del_v1"();

-- 4c. Remaining direct projectId tables
DO $$
DECLARE
  v_table TEXT;
  v_slug TEXT;
BEGIN
  FOR v_table, v_slug IN
    VALUES
      ('OperatingImpactEntry', 'operating_impact'),
      ('PaymentExecutionCorrection', 'payment_correction'),
      ('OperatingCostAttributionConfirmation', 'cost_attribution'),
      ('ProjectParticipatingCompany', 'participating_company'),
      ('ClearingCase', 'clearing_case'),
      ('ProjectNecessaryExpenseReserve', 'reserve'),
      ('ProjectFundDispute', 'dispute'),
      ('HistoricalFinancialTakeoverBatch', 'takeover_batch'),
      ('HistoricalFinancialTakeoverRowMapping', 'takeover_mapping'),
      ('ExpenseClaim', 'expense_claim'),
      ('ProjectCashReturnRegistration', 'cash_return'),
      ('OfflinePaidBackfillRecord', 'offline_backfill')
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', 'jg_plwm_' || v_slug || '_ins', v_table);
    EXECUTE format(
      'CREATE TRIGGER %I AFTER INSERT ON public.%I REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public."jg_plwm_touch_direct_ins_v1"()',
      'jg_plwm_' || v_slug || '_ins',
      v_table
    );
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', 'jg_plwm_' || v_slug || '_upd', v_table);
    EXECUTE format(
      'CREATE TRIGGER %I AFTER UPDATE ON public.%I REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public."jg_plwm_touch_direct_upd_v1"()',
      'jg_plwm_' || v_slug || '_upd',
      v_table
    );
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', 'jg_plwm_' || v_slug || '_del', v_table);
    EXECUTE format(
      'CREATE TRIGGER %I AFTER DELETE ON public.%I REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public."jg_plwm_touch_direct_del_v1"()',
      'jg_plwm_' || v_slug || '_del',
      v_table
    );
  END LOOP;
END $$;

-- 4d. ExpensePublicCashCostLink
DROP TRIGGER IF EXISTS "jg_plwm_cash_link_ins" ON public."ExpensePublicCashCostLink";
CREATE TRIGGER "jg_plwm_cash_link_ins"
  AFTER INSERT ON public."ExpensePublicCashCostLink"
  REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT
  EXECUTE FUNCTION public."jg_plwm_touch_cash_link_ins_v1"();

DROP TRIGGER IF EXISTS "jg_plwm_cash_link_upd" ON public."ExpensePublicCashCostLink";
CREATE TRIGGER "jg_plwm_cash_link_upd"
  AFTER UPDATE ON public."ExpensePublicCashCostLink"
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
  FOR EACH STATEMENT
  EXECUTE FUNCTION public."jg_plwm_touch_cash_link_upd_v1"();

DROP TRIGGER IF EXISTS "jg_plwm_cash_link_del" ON public."ExpensePublicCashCostLink";
CREATE TRIGGER "jg_plwm_cash_link_del"
  AFTER DELETE ON public."ExpensePublicCashCostLink"
  REFERENCING OLD TABLE AS old_rows
  FOR EACH STATEMENT
  EXECUTE FUNCTION public."jg_plwm_touch_cash_link_del_v1"();

-- 4e. ClearingCase child tables owned by jiangkong (excludes the 7 jg_pol275_owner-owned
--     ClearingReconciliation* tables to preserve POL-275 owner isolation for non-superuser migrations)
DO $$
DECLARE
  v_table TEXT;
  v_slug TEXT;
BEGIN
  FOR v_table, v_slug IN
    VALUES
      ('ClearingEvent', 'clearing_ev'),
      ('ClearingEventVersion', 'clearing_ev_ver')
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', 'jg_plwm_' || v_slug || '_ins', v_table);
    EXECUTE format(
      'CREATE TRIGGER %I AFTER INSERT ON public.%I REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public."jg_plwm_touch_clearing_case_ins_v1"()',
      'jg_plwm_' || v_slug || '_ins',
      v_table
    );
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', 'jg_plwm_' || v_slug || '_upd', v_table);
    EXECUTE format(
      'CREATE TRIGGER %I AFTER UPDATE ON public.%I REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public."jg_plwm_touch_clearing_case_upd_v1"()',
      'jg_plwm_' || v_slug || '_upd',
      v_table
    );
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', 'jg_plwm_' || v_slug || '_del', v_table);
    EXECUTE format(
      'CREATE TRIGGER %I AFTER DELETE ON public.%I REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public."jg_plwm_touch_clearing_case_del_v1"()',
      'jg_plwm_' || v_slug || '_del',
      v_table
    );
  END LOOP;
END $$;

-- 4f. ClearingEventVersion child tables
DO $$
DECLARE
  v_table TEXT;
  v_slug TEXT;
BEGIN
  FOR v_table, v_slug IN
    VALUES
      ('ClearingConfirmation', 'clearing_conf'),
      ('ClearingAllocation', 'clearing_alloc'),
      ('ClearingImpactLink', 'clearing_impact_link')
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', 'jg_plwm_' || v_slug || '_ins', v_table);
    EXECUTE format(
      'CREATE TRIGGER %I AFTER INSERT ON public.%I REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public."jg_plwm_touch_clearing_ev_ins_v1"()',
      'jg_plwm_' || v_slug || '_ins',
      v_table
    );
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', 'jg_plwm_' || v_slug || '_upd', v_table);
    EXECUTE format(
      'CREATE TRIGGER %I AFTER UPDATE ON public.%I REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public."jg_plwm_touch_clearing_ev_upd_v1"()',
      'jg_plwm_' || v_slug || '_upd',
      v_table
    );
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', 'jg_plwm_' || v_slug || '_del', v_table);
    EXECUTE format(
      'CREATE TRIGGER %I AFTER DELETE ON public.%I REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public."jg_plwm_touch_clearing_ev_del_v1"()',
      'jg_plwm_' || v_slug || '_del',
      v_table
    );
  END LOOP;
END $$;

-- 4g. Reserve / Dispute child tables
DROP TRIGGER IF EXISTS "jg_plwm_reserve_entry_ins" ON public."ProjectNecessaryExpenseReserveEntry";
CREATE TRIGGER "jg_plwm_reserve_entry_ins"
  AFTER INSERT ON public."ProjectNecessaryExpenseReserveEntry"
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT
  EXECUTE FUNCTION public."jg_plwm_touch_reserve_entry_ins_v1"();
DROP TRIGGER IF EXISTS "jg_plwm_reserve_entry_upd" ON public."ProjectNecessaryExpenseReserveEntry";
CREATE TRIGGER "jg_plwm_reserve_entry_upd"
  AFTER UPDATE ON public."ProjectNecessaryExpenseReserveEntry"
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT
  EXECUTE FUNCTION public."jg_plwm_touch_reserve_entry_upd_v1"();
DROP TRIGGER IF EXISTS "jg_plwm_reserve_entry_del" ON public."ProjectNecessaryExpenseReserveEntry";
CREATE TRIGGER "jg_plwm_reserve_entry_del"
  AFTER DELETE ON public."ProjectNecessaryExpenseReserveEntry"
  REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT
  EXECUTE FUNCTION public."jg_plwm_touch_reserve_entry_del_v1"();

DROP TRIGGER IF EXISTS "jg_plwm_reserve_rep_ins" ON public."ProjectNecessaryExpenseReserveReplacement";
CREATE TRIGGER "jg_plwm_reserve_rep_ins"
  AFTER INSERT ON public."ProjectNecessaryExpenseReserveReplacement"
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT
  EXECUTE FUNCTION public."jg_plwm_touch_reserve_rep_ins_v1"();
DROP TRIGGER IF EXISTS "jg_plwm_reserve_rep_upd" ON public."ProjectNecessaryExpenseReserveReplacement";
CREATE TRIGGER "jg_plwm_reserve_rep_upd"
  AFTER UPDATE ON public."ProjectNecessaryExpenseReserveReplacement"
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT
  EXECUTE FUNCTION public."jg_plwm_touch_reserve_rep_upd_v1"();
DROP TRIGGER IF EXISTS "jg_plwm_reserve_rep_del" ON public."ProjectNecessaryExpenseReserveReplacement";
CREATE TRIGGER "jg_plwm_reserve_rep_del"
  AFTER DELETE ON public."ProjectNecessaryExpenseReserveReplacement"
  REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT
  EXECUTE FUNCTION public."jg_plwm_touch_reserve_rep_del_v1"();

DROP TRIGGER IF EXISTS "jg_plwm_dispute_entry_ins" ON public."ProjectFundDisputeEntry";
CREATE TRIGGER "jg_plwm_dispute_entry_ins"
  AFTER INSERT ON public."ProjectFundDisputeEntry"
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT
  EXECUTE FUNCTION public."jg_plwm_touch_dispute_entry_ins_v1"();
DROP TRIGGER IF EXISTS "jg_plwm_dispute_entry_upd" ON public."ProjectFundDisputeEntry";
CREATE TRIGGER "jg_plwm_dispute_entry_upd"
  AFTER UPDATE ON public."ProjectFundDisputeEntry"
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT
  EXECUTE FUNCTION public."jg_plwm_touch_dispute_entry_upd_v1"();
DROP TRIGGER IF EXISTS "jg_plwm_dispute_entry_del" ON public."ProjectFundDisputeEntry";
CREATE TRIGGER "jg_plwm_dispute_entry_del"
  AFTER DELETE ON public."ProjectFundDisputeEntry"
  REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT
  EXECUTE FUNCTION public."jg_plwm_touch_dispute_entry_del_v1"();

DROP TRIGGER IF EXISTS "jg_plwm_dispute_rep_ins" ON public."ProjectFundDisputeReplacement";
CREATE TRIGGER "jg_plwm_dispute_rep_ins"
  AFTER INSERT ON public."ProjectFundDisputeReplacement"
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT
  EXECUTE FUNCTION public."jg_plwm_touch_dispute_rep_ins_v1"();
DROP TRIGGER IF EXISTS "jg_plwm_dispute_rep_upd" ON public."ProjectFundDisputeReplacement";
CREATE TRIGGER "jg_plwm_dispute_rep_upd"
  AFTER UPDATE ON public."ProjectFundDisputeReplacement"
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT
  EXECUTE FUNCTION public."jg_plwm_touch_dispute_rep_upd_v1"();
DROP TRIGGER IF EXISTS "jg_plwm_dispute_rep_del" ON public."ProjectFundDisputeReplacement";
CREATE TRIGGER "jg_plwm_dispute_rep_del"
  AFTER DELETE ON public."ProjectFundDisputeReplacement"
  REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT
  EXECUTE FUNCTION public."jg_plwm_touch_dispute_rep_del_v1"();

-- 4h. HistoricalFinancialTakeoverActivation / Compensation
DO $$
DECLARE
  v_table TEXT;
  v_slug TEXT;
BEGIN
  FOR v_table, v_slug IN
    VALUES
      ('HistoricalFinancialTakeoverActivation', 'takeover_act'),
      ('HistoricalFinancialTakeoverCompensation', 'takeover_comp')
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', 'jg_plwm_' || v_slug || '_ins', v_table);
    EXECUTE format(
      'CREATE TRIGGER %I AFTER INSERT ON public.%I REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public."jg_plwm_touch_takeover_batch_ins_v1"()',
      'jg_plwm_' || v_slug || '_ins',
      v_table
    );
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', 'jg_plwm_' || v_slug || '_upd', v_table);
    EXECUTE format(
      'CREATE TRIGGER %I AFTER UPDATE ON public.%I REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public."jg_plwm_touch_takeover_batch_upd_v1"()',
      'jg_plwm_' || v_slug || '_upd',
      v_table
    );
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', 'jg_plwm_' || v_slug || '_del', v_table);
    EXECUTE format(
      'CREATE TRIGGER %I AFTER DELETE ON public.%I REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public."jg_plwm_touch_takeover_batch_del_v1"()',
      'jg_plwm_' || v_slug || '_del',
      v_table
    );
  END LOOP;
END $$;

-- 4i. PaymentExecution, RegisteredPaymentVoucher & RegisteredPaymentFunding
DROP TRIGGER IF EXISTS "jg_plwm_payment_exec_ins" ON public."PaymentExecution";
CREATE TRIGGER "jg_plwm_payment_exec_ins"
  AFTER INSERT ON public."PaymentExecution"
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT
  EXECUTE FUNCTION public."jg_plwm_touch_payment_exec_ins_v1"();
DROP TRIGGER IF EXISTS "jg_plwm_payment_exec_upd" ON public."PaymentExecution";
CREATE TRIGGER "jg_plwm_payment_exec_upd"
  AFTER UPDATE ON public."PaymentExecution"
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT
  EXECUTE FUNCTION public."jg_plwm_touch_payment_exec_upd_v1"();
DROP TRIGGER IF EXISTS "jg_plwm_payment_exec_del" ON public."PaymentExecution";
CREATE TRIGGER "jg_plwm_payment_exec_del"
  AFTER DELETE ON public."PaymentExecution"
  REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT
  EXECUTE FUNCTION public."jg_plwm_touch_payment_exec_del_v1"();

DO $$
DECLARE
  v_table TEXT;
  v_slug TEXT;
BEGIN
  FOR v_table, v_slug IN
    VALUES
      ('RegisteredPaymentVoucher', 'payment_voucher'),
      ('RegisteredPaymentFunding', 'payment_funding')
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', 'jg_plwm_' || v_slug || '_ins', v_table);
    EXECUTE format(
      'CREATE TRIGGER %I AFTER INSERT ON public.%I REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public."jg_plwm_touch_payment_exec_child_ins_v1"()',
      'jg_plwm_' || v_slug || '_ins',
      v_table
    );
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', 'jg_plwm_' || v_slug || '_upd', v_table);
    EXECUTE format(
      'CREATE TRIGGER %I AFTER UPDATE ON public.%I REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public."jg_plwm_touch_payment_exec_child_upd_v1"()',
      'jg_plwm_' || v_slug || '_upd',
      v_table
    );
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', 'jg_plwm_' || v_slug || '_del', v_table);
    EXECUTE format(
      'CREATE TRIGGER %I AFTER DELETE ON public.%I REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public."jg_plwm_touch_payment_exec_child_del_v1"()',
      'jg_plwm_' || v_slug || '_del',
      v_table
    );
  END LOOP;
END $$;

-- 4j. Global reference tables -> '__GLOBAL__'
DROP TRIGGER IF EXISTS "jg_plwm_company_entity_version" ON public."CompanyEntityVersion";
CREATE TRIGGER "jg_plwm_company_entity_version"
  AFTER INSERT OR UPDATE OR DELETE ON public."CompanyEntityVersion"
  FOR EACH STATEMENT
  EXECUTE FUNCTION public."jg_plwm_touch_global_v1"();

DROP TRIGGER IF EXISTS "jg_plwm_registered_fund_account" ON public."RegisteredFundAccount";
CREATE TRIGGER "jg_plwm_registered_fund_account"
  AFTER INSERT OR UPDATE OR DELETE ON public."RegisteredFundAccount"
  FOR EACH STATEMENT
  EXECUTE FUNCTION public."jg_plwm_touch_global_v1"();

-- ============================================================================
-- 5. Idempotent initial seed for '__GLOBAL__' and existing projects (UTC boundary)
-- ============================================================================

INSERT INTO public."ProjectLedgerWatermark" ("projectId", "version", "updatedAt")
VALUES ('__GLOBAL__', 1, CURRENT_TIMESTAMP)
ON CONFLICT DO NOTHING;

INSERT INTO public."ProjectLedgerWatermark" ("projectId", "version", "nextBoundaryAt", "updatedAt")
SELECT
  p."id",
  1,
  public."jg_plwm_recompute_next_boundary_utc_v1"(p."id"),
  CURRENT_TIMESTAMP
FROM public."Project" p
ON CONFLICT DO NOTHING;

-- ============================================================================
-- 6. High-churn wide-table HOT/autovacuum tuning (#663 Section 4)
-- ============================================================================

ALTER TABLE public."ContractVersion" SET (
  fillfactor = 80,
  autovacuum_vacuum_scale_factor = 0.05,
  autovacuum_vacuum_threshold = 20,
  autovacuum_analyze_scale_factor = 0.05
);

ALTER TABLE public."ApprovalInstance" SET (
  fillfactor = 80,
  autovacuum_vacuum_scale_factor = 0.05,
  autovacuum_vacuum_threshold = 20,
  autovacuum_analyze_scale_factor = 0.05
);

ALTER TABLE public."PaymentRequest" SET (
  fillfactor = 80,
  autovacuum_vacuum_scale_factor = 0.05,
  autovacuum_vacuum_threshold = 20,
  autovacuum_analyze_scale_factor = 0.05
);

-- ============================================================================
-- 7. Least-privilege grants for runtime & backup roles (never PUBLIC / WITH GRANT OPTION)
-- ============================================================================

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'jiangkong_runtime') THEN
    GRANT SELECT, INSERT, UPDATE ON TABLE public."ProjectLedgerWatermark" TO jiangkong_runtime;
    GRANT SELECT, INSERT, UPDATE ON TABLE public."ProjectOperatingProjectionSnapshot" TO jiangkong_runtime;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'jiangkong_backup_reader') THEN
    GRANT SELECT ON TABLE public."ProjectLedgerWatermark" TO jiangkong_backup_reader;
    GRANT SELECT ON TABLE public."ProjectOperatingProjectionSnapshot" TO jiangkong_backup_reader;
  END IF;
END $$;

COMMIT;
