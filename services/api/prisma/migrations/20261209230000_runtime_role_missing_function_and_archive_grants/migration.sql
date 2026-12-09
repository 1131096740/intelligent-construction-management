-- Issue #621: Idempotent least-privilege grants for `jiangkong_runtime` on
-- business SQL functions directly invoked via `PrismaService` and on
-- `public."ContractArchiveEvidenceFile"`.
--
-- Security red lines strictly preserved:
--   1. Never grant to PUBLIC and never grant WITH GRANT OPTION.
--   2. Never grant isolated dedicated-role routines:
--      - upward/outside direct-archive channels (`jg_issue_contract_direct_upward_intent_v2`,
--        `jg_execute_contract_direct_upward_v2`, `jg_execute_contract_direct_archive_outside_v1`,
--        `jg_issue_direct_outside_operating_v2`, `jg_execute_direct_outside_operating_v2`, etc.)
--      - `jg_c259_doc_worker` (`jg_publish_contract_preview_pointer_v1`)
--      - `project_business_scope_runtime` (`jg_create_project_scope_initial_contract_version_v1`,
--        `jg_touch_project_scope_legacy_review_v1`)
--      - `finance_runtime_*` (`jg_company_transfer_ordinary_payout_checkpoints`)
--      - `jg_project_owner_settlement_voucher_bound` (explicitly excluded by voucher guards)
--   3. Never grant witness/key tables (`OperatingLedgerWriteSecret`, `jg_*_witness*`, etc.).
--   4. `ContractArchiveEvidenceFile` receives only append-only `SELECT, INSERT`
--      (no `UPDATE`, `DELETE`, or `TRUNCATE`).

BEGIN;
SET LOCAL search_path = pg_catalog, pg_temp;

DO $runtime_grants$
DECLARE
  runtime_oid oid;
  owner_oid oid := current_user::regrole::oid;
  has_prisma_migrations boolean := pg_catalog.to_regclass('public._prisma_migrations') IS NOT NULL;
  migration_applied boolean;
  evidence_rel oid;
  item record;
  fn_oid oid;
BEGIN
  SELECT oid INTO runtime_oid
  FROM pg_catalog.pg_roles
  WHERE rolname = 'jiangkong_runtime';

  IF runtime_oid IS NULL THEN
    RETURN;
  END IF;

  IF runtime_oid = owner_oid OR EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles
    WHERE oid = runtime_oid
      AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION 'RUNTIME_ROLE_NOT_RESTRICTED: jiangkong_runtime must be a distinct non-superuser role'
      USING ERRCODE = '55000';
  END IF;

  -- 1. Archive evidence table (`FileService.archiveDownloadGeneration`, `ArchiveService`,
  --    `ContractV2ArchiveService`): grant least-privilege SELECT, INSERT covering all columns
  --    including `createdAt`, without UPDATE/DELETE/TRUNCATE.
  evidence_rel := pg_catalog.to_regclass('public."ContractArchiveEvidenceFile"');
  IF evidence_rel IS NOT NULL THEN
    GRANT SELECT, INSERT ON TABLE public."ContractArchiveEvidenceFile" TO jiangkong_runtime;
    IF NOT pg_catalog.has_table_privilege(runtime_oid, evidence_rel, 'SELECT')
      OR NOT pg_catalog.has_table_privilege(runtime_oid, evidence_rel, 'INSERT')
      OR NOT pg_catalog.has_column_privilege(runtime_oid, evidence_rel, 'createdAt', 'SELECT')
      OR pg_catalog.has_table_privilege(runtime_oid, evidence_rel, 'SELECT WITH GRANT OPTION')
      OR pg_catalog.has_table_privilege(runtime_oid, evidence_rel, 'INSERT WITH GRANT OPTION')
    THEN
      RAISE EXCEPTION 'RUNTIME_ROLE_ARCHIVE_EVIDENCE_GRANT_VERIFY_FAILED' USING ERRCODE = '55000';
    END IF;

    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'jiangkong_backup_reader') THEN
      GRANT SELECT ON TABLE public."ContractArchiveEvidenceFile" TO jiangkong_backup_reader;
    END IF;
  ELSIF has_prisma_migrations AND EXISTS (
    SELECT 1 FROM public._prisma_migrations
    WHERE migration_name = '20261108220000_contract_archive_v2_authority'
      AND finished_at IS NOT NULL
      AND rolled_back_at IS NULL
  ) THEN
    RAISE EXCEPTION 'RUNTIME_ROLE_MISSING_TABLE: public."ContractArchiveEvidenceFile"' USING ERRCODE = '55000';
  END IF;

  -- 2. Business SQL functions invoked via regular PrismaService (`jiangkong_runtime`).
  FOR item IN
    SELECT * FROM (VALUES
      -- (1) Ordinary contract effective tax rate (consolidating emergency grants)
      ('20261119005000_ordinary_contract_tax_entry',
        'public.jg_read_ordinary_contract_tax_fact_v1(text,text,integer)'),
      ('20261119005000_ordinary_contract_tax_entry',
        'public.jg_list_ordinary_contract_tax_facts_v1(text,text,text)'),
      ('20261119005000_ordinary_contract_tax_entry',
        'public.jg_write_ordinary_contract_tax_fact_v1(text,text,text,text,text,text,text,text,text,text,text,text,text)'),

      -- (2) Contract detail sub-card & signed supplemental agreements
      ('20261119004600_contract_signed_change_list',
        'public.jg_list_contract_signed_changes_v1(text,text,text)'),
      ('20261119004800_contract_signed_change_review_entry',
        'public.jg_read_contract_signed_change_review_v1(text,text,text,text)'),
      ('20261119004700_contract_signed_change_submit',
        'public.jg_submit_contract_signed_change_v1(text,text,text,text,text,text,integer,integer,text,text,text,text,text)'),
      ('20261119004800_contract_signed_change_review_entry',
        'public.jg_review_contract_signed_change_v1(text,text,text,text,text,text,text,text,text,text,integer,integer,text,text)'),

      -- (3) Contract work completion confirmation & cost posting
      ('20261119005700_contract_work_completion_view',
        'public.jg_contract_work_completion_view_v1(text,text,text,text)'),
      ('20261119005100_contract_work_completion',
        'public.jg_create_contract_work_completion_draft_v1(text,text,text,text,text,text,text)'),
      ('20261119006500_contract_work_completion_revision',
        'public.jg_revise_contract_work_completion_draft_v1(text,text,text,text,text,text,text)'),
      ('20261119005400_contract_work_completion_approval',
        'public.jg_contract_work_completion_approval_v1(text,text,text,text,text,text,text)'),
      ('20261119005800_contract_work_completion_cost',
        'public.jg_contract_work_completion_cost_sources_v1(text,text,text)'),
      ('20261119006000_contract_work_completion_cost_posting',
        'public.jg_post_contract_work_completion_cost_v1(jsonb,jsonb,text,text)'),

      -- (4) Signed offline settlement & attachment metadata/download/ledger
      ('20261119005500_signed_settlement_workbench_list',
        'public.jg_list_signed_settlements_v1(text,text,text,text)'),
      ('20261119004900_signed_settlement_draft_save',
        'public.jg_save_signed_settlement_draft_v1(text,text,text,integer,text,text,text,text,text,text,text)'),
      ('20261119005200_signed_settlement_draft_submit',
        'public.jg_submit_signed_settlement_draft_v1(text,text,text,integer,text,text)'),
      ('20261119005300_signed_settlement_draft_review',
        'public.jg_review_signed_settlement_draft_v1(text,text,text,integer,text,text,boolean,text,text)'),
      ('20261119005900_signed_settlement_contract_read',
        'public.jg_signed_settlement_contract_read_v1(text,text,text,text,text,text,text)'),
      ('20261119005600_signed_settlement_confirmed_projection',
        'public.jg_signed_settlement_confirmed_projection_v1(text,text,text,text,text,text,text)'),
      ('20261119004400_signed_settlement_attachment_metadata',
        'public.jg_read_signed_settlement_attachment_metadata_v1(text,text,text,text,text,text)'),
      ('20261119004500_signed_settlement_attachment_download',
        'public.jg_read_signed_settlement_attachment_download_v1(text,text,text,text,text,text)'),
      ('20261119006300_signed_settlement_relationship_ledger',
        'public.jg_read_signed_settlement_relationship_ledger_v1(text,text,text,text,text)'),

      -- (5) Company transfer debt correction & checkpoints (including SECURITY INVOKER helpers)
      ('20261118212000_company_transfer_canonical_debt_correction',
        'public.jg_company_transfer_canonical_correction_plan(text)'),
      ('20261118211500_company_transfer_original_debt_corrections',
        'public.jg_company_transfer_correction_delta(text,timestamp without time zone,boolean,text)'),
      ('20261118211500_company_transfer_original_debt_corrections',
        'public.jg_company_transfer_original_checkpoints(text,timestamp without time zone)'),
      ('20261118211500_company_transfer_original_debt_corrections',
        'public.jg_company_transfer_original_source(public."CompanyTransfer")'),
      ('20261118211500_company_transfer_original_debt_corrections',
        'public.jg_company_transfer_original_used(text,timestamp without time zone,text)'),

      -- (6) Fund balance review notification lock
      ('20261119003600_fund_balance_notice_lock',
        'public.jg_lock_fund_balance_notice_v1(text,text,text,text,text,text,text,text,text)'),

      -- (7) POL unsubmitted draft controlled deletion (idempotent consolidation from 356->360 rollout)
      ('20261207010000_pol_unsubmitted_draft_deletion',
        'public.jg_delete_unsubmitted_fund_execution_draft(text,text,integer)'),
      ('20261207010000_pol_unsubmitted_draft_deletion',
        'public.jg_delete_unsubmitted_clearing_event_draft(text,text,integer)'),
      ('20261207010000_pol_unsubmitted_draft_deletion',
        'public.jg_delete_unsubmitted_reserve_entry_draft(text,text,integer)'),
      ('20261207010000_pol_unsubmitted_draft_deletion',
        'public.jg_delete_unsubmitted_dispute_entry_draft(text,text,integer)')
    ) AS targets(defining_migration, signature)
  LOOP
    fn_oid := pg_catalog.to_regprocedure(item.signature);
    IF fn_oid IS NULL THEN
      migration_applied := false;
      IF has_prisma_migrations THEN
        SELECT EXISTS (
          SELECT 1 FROM public._prisma_migrations
          WHERE migration_name = item.defining_migration
            AND finished_at IS NOT NULL
            AND rolled_back_at IS NULL
        ) INTO migration_applied;
      END IF;
      IF migration_applied THEN
        RAISE EXCEPTION 'RUNTIME_ROLE_GRANT_MISSING_FUNCTION: % (expected from applied migration %)',
          item.signature, item.defining_migration
          USING ERRCODE = '55000';
      END IF;
      CONTINUE;
    END IF;

    IF EXISTS (
      SELECT 1
      FROM pg_catalog.pg_proc p
      CROSS JOIN LATERAL pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
      WHERE p.oid = fn_oid AND a.grantee = 0 AND a.privilege_type = 'EXECUTE'
    ) THEN
      RAISE EXCEPTION 'RUNTIME_ROLE_GRANT_PUBLIC_LEAK: % must not allow PUBLIC EXECUTE', item.signature
        USING ERRCODE = '55000';
    END IF;

    EXECUTE pg_catalog.format('GRANT EXECUTE ON FUNCTION %s TO jiangkong_runtime', fn_oid::regprocedure);

    IF NOT pg_catalog.has_function_privilege(runtime_oid, fn_oid, 'EXECUTE')
      OR pg_catalog.has_function_privilege(runtime_oid, fn_oid, 'EXECUTE WITH GRANT OPTION')
    THEN
      RAISE EXCEPTION 'RUNTIME_ROLE_GRANT_VERIFY_FAILED: %', item.signature USING ERRCODE = '55000';
    END IF;
  END LOOP;
END;
$runtime_grants$;

COMMIT;
