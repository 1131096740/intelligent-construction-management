-- Read-only preflight & retired-domain usage audit (#457 Stage 2, #458 Stage 0,
-- and 356 -> 360 rollout preflight). Must execute inside SET TRANSACTION READ ONLY;
-- this query never mutates any schema or business row and works both before and
-- after migration #360.
WITH global_invoices AS (
  SELECT
    count(*) AS total,
    count(*) FILTER (WHERE status = 'active') AS active,
    count(*) FILTER (WHERE status <> 'active') AS non_active,
    min("createdAt") AS first_created_at,
    max("createdAt") AS last_created_at
  FROM public."InvoiceRecord"
  WHERE "projectId" IS NULL
    AND "sourceBusinessType" IN (
      'global_clearing_invoice',
      'global_clearing_invoice_red',
      'global_clearing_invoice_reissue'
    )
),
global_clearing_allocations AS (
  SELECT count(*) AS total, max("createdAt") AS last_created_at
  FROM public."InvoiceClearingAllocation"
),
global_lifecycle_events AS (
  SELECT count(*) AS total, max("createdAt") AS last_created_at
  FROM public."InvoiceLifecycleEvent"
),
global_repair_impacts AS (
  SELECT
    count(*) AS total,
    count(*) FILTER (
      WHERE NOT EXISTS (
        SELECT 1
        FROM public."InvoiceEvidenceRepairResolution" r
        WHERE r."impactId" = i.id
      )
    ) AS unresolved
  FROM public."InvoiceEvidenceRepairImpact" i
),
global_repair_resolutions AS (
  SELECT count(*) AS total
  FROM public."InvoiceEvidenceRepairResolution"
),
global_red_refs AS (
  SELECT count(*) AS total
  FROM public."InvoiceRedAllocationReference"
),
global_audit_logs AS (
  SELECT
    count(*) AS total,
    coalesce(
      jsonb_object_agg(action, cnt) FILTER (WHERE action IS NOT NULL),
      '{}'::jsonb
    ) AS by_action
  FROM (
    SELECT action, count(*) AS cnt
    FROM public."AuditLog"
    WHERE action IN (
      'invoice.global.create',
      'invoice.global.void',
      'invoice.global.red.create',
      'invoice.global.reissue.create',
      'invoice.clearing.allocate',
      'invoice.clearing.allocation.reverse',
      'invoice.evidence.repair.resolve'
    )
    GROUP BY action
  ) grouped
),
stage_counts_by_terms AS (
  SELECT
    ptv.id AS terms_id,
    ptv."contractVersionId" AS contract_version_id,
    cv.status AS contract_version_status,
    count(pts.id) AS stage_count,
    bool_or(
      pts.id IS NOT NULL AND (
        pts.basis <> 'current_settlement'
        OR coalesce(pts."ratioBps", 0) <> 10000
        OR pts."dueDays" <> 0
        OR pts."fixedAmountCents" IS NOT NULL
        OR pts."retentionBps" IS NOT NULL
      )
    ) AS has_nontrivial_stage
  FROM public."PaymentTermsVersion" ptv
  JOIN public."ContractVersion" cv ON cv.id = ptv."contractVersionId"
  LEFT JOIN public."PaymentTermsStage" pts ON pts."paymentTermsVersionId" = ptv.id
  GROUP BY ptv.id, ptv."contractVersionId", cv.status
),
payment_terms_stage_summary AS (
  SELECT
    count(*) FILTER (
      WHERE contract_version_status NOT IN ('voided', 'abandoned', 'superseded')
        AND (stage_count > 1 OR has_nontrivial_stage)
    ) AS active_nontrivial_versions,
    count(*) FILTER (WHERE stage_count > 0) AS total_versions_with_stages
  FROM stage_counts_by_terms
),
multi_terms_per_contract_version AS (
  SELECT count(*) AS total
  FROM (
    SELECT "contractVersionId"
    FROM public."PaymentTermsVersion"
    GROUP BY "contractVersionId"
    HAVING count(*) > 1
  ) dup
),
payment_request_legacy_usage AS (
  SELECT
    count(*) FILTER (
      WHERE "paymentTermsStageId" IS NOT NULL
        AND "createdAt" >= now() - interval '90 days'
    ) AS stage_bound_last_90d,
    count(*) FILTER (
      WHERE "paymentTermsStageId" IS NOT NULL
        AND status NOT IN ('paid', 'voided', 'rejected', 'withdrawn', 'abandoned', 'cancelled')
    ) AS stage_bound_in_flight,
    count(*) FILTER (
      WHERE "sourceType" = 'contract_advance'
        AND "createdAt" >= now() - interval '90 days'
    ) AS contract_advance_last_90d,
    count(*) FILTER (
      WHERE "sourceType" = 'contract_advance'
        AND status NOT IN ('paid', 'voided', 'rejected', 'withdrawn', 'abandoned', 'cancelled')
    ) AS contract_advance_in_flight,
    count(*) FILTER (
      WHERE "sourceType" = 'contract_due'
        AND status NOT IN ('paid', 'voided', 'rejected', 'withdrawn', 'abandoned', 'cancelled')
    ) AS contract_due_in_flight
  FROM public."PaymentRequest"
),
legacy_settlement_recent AS (
  SELECT
    count(*) FILTER (WHERE "createdAt" >= now() - interval '90 days') AS created_last_90d,
    count(*) FILTER (
      WHERE status NOT IN ('effective', 'partially_paid', 'paid', 'voided', 'abandoned', 'rejected', 'cancelled')
    ) AS in_flight
  FROM public."Settlement"
),
migrations_state AS (
  SELECT
    count(*) FILTER (WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL) AS applied_count,
    count(*) FILTER (WHERE finished_at IS NULL OR rolled_back_at IS NOT NULL) AS incomplete_or_rolled_back
  FROM public."_prisma_migrations"
),
role_ownership AS (
  SELECT
    current_user::text AS current_role,
    pg_catalog.pg_get_userbyid(db.datdba)::text AS database_owner,
    pg_catalog.pg_get_userbyid(nsp.nspowner)::text AS public_schema_owner,
    (
      current_user::text = pg_catalog.pg_get_userbyid(db.datdba)::text
      OR current_user::text = pg_catalog.pg_get_userbyid(nsp.nspowner)::text
      OR pg_catalog.pg_has_role(current_user, nsp.nspowner, 'MEMBER')
    ) AS current_role_owns_public
  FROM pg_catalog.pg_namespace nsp
  JOIN pg_catalog.pg_database db ON db.datname = current_database()
  WHERE nsp.nspname = 'public'
),
in_flight_fund_executions AS (
  SELECT count(*) AS total
  FROM public."FundExecutionCase"
  WHERE status NOT IN ('confirmed', 'voided', 'abandoned', 'cancelled', 'rejected')
),
in_flight_v1_change_drafts AS (
  SELECT count(*) AS total
  FROM public."ContractVersion"
  WHERE "versionNo" >= 2
    AND status NOT IN ('effective', 'superseded', 'voided', 'abandoned', 'rejected', 'cancelled')
),
backfill_candidates_360 AS (
  SELECT count(DISTINCT ptv."contractVersionId") AS total
  FROM public."PaymentTermsVersion" ptv
  WHERE btrim(coalesce(ptv."originalText", '')) <> ''
)
SELECT jsonb_build_object(
  'schema', 'jg_retired_domain_and_rollout_audit/V1',
  'checkedAt', clock_timestamp(),
  'issue457GlobalInvoice', jsonb_build_object(
    'globalInvoiceRecords', jsonb_build_object(
      'total', global_invoices.total,
      'active', global_invoices.active,
      'nonActive', global_invoices.non_active,
      'firstCreatedAt', global_invoices.first_created_at,
      'lastCreatedAt', global_invoices.last_created_at
    ),
    'subtables', jsonb_build_object(
      'InvoiceClearingAllocation', global_clearing_allocations.total,
      'InvoiceLifecycleEvent', global_lifecycle_events.total,
      'InvoiceEvidenceRepairImpact', global_repair_impacts.total,
      'InvoiceEvidenceRepairImpactUnresolved', global_repair_impacts.unresolved,
      'InvoiceEvidenceRepairResolution', global_repair_resolutions.total,
      'InvoiceRedAllocationReference', global_red_refs.total
    ),
    'auditLogs', jsonb_build_object(
      'total', global_audit_logs.total,
      'byAction', global_audit_logs.by_action
    )
  ),
  'issue458PaymentTerms', jsonb_build_object(
    'activeNontrivialStageVersions', payment_terms_stage_summary.active_nontrivial_versions,
    'totalVersionsWithStages', payment_terms_stage_summary.total_versions_with_stages,
    'contractVersionsWithMultipleTermsVersions', multi_terms_per_contract_version.total,
    'paymentRequests', jsonb_build_object(
      'stageBoundLast90d', payment_request_legacy_usage.stage_bound_last_90d,
      'stageBoundInFlight', payment_request_legacy_usage.stage_bound_in_flight,
      'contractAdvanceLast90d', payment_request_legacy_usage.contract_advance_last_90d,
      'contractAdvanceInFlight', payment_request_legacy_usage.contract_advance_in_flight,
      'contractDueInFlight', payment_request_legacy_usage.contract_due_in_flight
    ),
    'legacySettlements', jsonb_build_object(
      'createdLast90d', legacy_settlement_recent.created_last_90d,
      'inFlight', legacy_settlement_recent.in_flight
    )
  ),
  'rollout356To360Preflight', jsonb_build_object(
    'appliedMigrations', migrations_state.applied_count,
    'incompleteOrRolledBackMigrations', migrations_state.incomplete_or_rolled_back,
    'currentRole', role_ownership.current_role,
    'databaseOwner', role_ownership.database_owner,
    'publicSchemaOwner', role_ownership.public_schema_owner,
    'currentRoleOwnsPublic', role_ownership.current_role_owns_public,
    'inFlightFundExecutionCases', in_flight_fund_executions.total,
    'inFlightV1ContractChangeDrafts', in_flight_v1_change_drafts.total,
    'contractVersionsWithNonBlankTermsText', backfill_candidates_360.total
  )
) AS audit
FROM
  global_invoices,
  global_clearing_allocations,
  global_lifecycle_events,
  global_repair_impacts,
  global_repair_resolutions,
  global_red_refs,
  global_audit_logs,
  payment_terms_stage_summary,
  multi_terms_per_contract_version,
  payment_request_legacy_usage,
  legacy_settlement_recent,
  migrations_state,
  role_ownership,
  in_flight_fund_executions,
  in_flight_v1_change_drafts,
  backfill_candidates_360;
