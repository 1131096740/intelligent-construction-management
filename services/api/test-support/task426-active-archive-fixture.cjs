'use strict';
const assert = require('node:assert/strict');

// Isolated synthetic database only. The legacy boolean voucher reader exposes
// owner-settlement binding existence for arbitrary known file IDs; this is an
// explicit temporary test exception, never a production role recommendation.
function render({ role, projectId, versionId }, action) {
  assert.match(role, /^jg_fixture_app_[a-f0-9]{24}$/u);
  assert.match(projectId, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u);
  assert.match(versionId, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u);
  assert.ok(['install','remove'].includes(action));
  if (action === 'remove') return `BEGIN;
    REVOKE UPDATE ("constructionEnterpriseLockedAt") ON public."Project" FROM "${role}";
    REVOKE UPDATE (id) ON public."ProjectAffiliateAssignment" FROM "${role}";
    REVOKE EXECUTE ON FUNCTION public.jg_project_owner_settlement_voucher_bound(text) FROM "${role}";
    DROP TRIGGER jg_task426_scope_project ON public."Project";
    DROP TRIGGER jg_task426_scope_assignment ON public."ProjectAffiliateAssignment";
    DROP FUNCTION public.jg_task426_scope_lock_guard();
    DO $check$ BEGIN IF has_column_privilege('${role}','public."Project"','constructionEnterpriseLockedAt','UPDATE')
      OR has_any_column_privilege('${role}','public."ProjectAffiliateAssignment"','UPDATE')
      OR has_function_privilege('${role}','public.jg_project_owner_settlement_voucher_bound(text)','EXECUTE') THEN
      RAISE EXCEPTION 'TASK426_ACTIVE_ARCHIVE_ACL_RESTORE'; END IF; END $check$;
    COMMIT;`;
  return `BEGIN;
    DO $check$ BEGIN IF current_user <> session_user OR current_user::regrole::oid<>10
      OR current_database() !~ '^jg_task01_[a-f0-9]{32}$'
      OR NOT EXISTS (SELECT 1 FROM pg_roles r WHERE r.rolname='${role}' AND r.rolcanlogin AND NOT
        (r.rolsuper OR r.rolinherit OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls)
        AND NOT EXISTS (SELECT 1 FROM pg_auth_members m WHERE r.oid IN(m.roleid,m.member)))
      OR has_column_privilege('${role}','public."Project"','constructionEnterpriseLockedAt','UPDATE')
      OR has_any_column_privilege('${role}','public."ProjectAffiliateAssignment"','UPDATE')
      OR has_function_privilege('${role}','public.jg_lock_normal_generated_archive_assignment_v1(text)','EXECUTE')
      OR has_function_privilege('${role}','public.jg_project_owner_settlement_voucher_bound(text)','EXECUTE')
      OR to_regprocedure('public.jg_task426_scope_lock_guard()') IS NOT NULL
      THEN RAISE EXCEPTION 'TASK426_ACTIVE_ARCHIVE_ACL_BASELINE'; END IF; END $check$;
    CREATE FUNCTION public.jg_task426_scope_lock_guard() RETURNS trigger
    LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $guard$
    BEGIN
      IF session_user='${role}' THEN
        IF TG_RELID='public."ProjectAffiliateAssignment"'::regclass THEN
          RAISE EXCEPTION 'TASK426_ACTIVE_ARCHIVE_SCOPE' USING ERRCODE='42501';
        ELSIF TG_RELID<>'public."Project"'::regclass THEN
          RAISE EXCEPTION 'TASK426_ACTIVE_ARCHIVE_SCOPE' USING ERRCODE='42501';
        ELSIF OLD.id<>'${projectId}' OR pg_trigger_depth()<2
          OR NOT EXISTS (SELECT 1 FROM public."ContractVersion" v JOIN public."Contract" c ON c.id=v."contractId"
            WHERE v.id='${versionId}' AND c."projectId"='${projectId}' AND v.status='effective'
              AND v.xmin::text=mod(pg_current_xact_id()::text::numeric,4294967296)::text)
          OR (to_jsonb(NEW)-'constructionEnterpriseLockedAt') IS DISTINCT FROM (to_jsonb(OLD)-'constructionEnterpriseLockedAt')
          OR NEW."constructionEnterpriseLockedAt" IS DISTINCT FROM coalesce(OLD."constructionEnterpriseLockedAt",transaction_timestamp()::timestamp(3)) THEN
          RAISE EXCEPTION 'TASK426_ACTIVE_ARCHIVE_SCOPE' USING ERRCODE='42501';
        END IF;
      END IF;
      RETURN NEW;
    END $guard$;
    REVOKE ALL ON FUNCTION public.jg_task426_scope_lock_guard() FROM PUBLIC;
    CREATE TRIGGER jg_task426_scope_project BEFORE UPDATE ON public."Project" FOR EACH ROW EXECUTE FUNCTION public.jg_task426_scope_lock_guard();
    CREATE TRIGGER jg_task426_scope_assignment BEFORE UPDATE ON public."ProjectAffiliateAssignment" FOR EACH ROW EXECUTE FUNCTION public.jg_task426_scope_lock_guard();
    GRANT UPDATE ("constructionEnterpriseLockedAt") ON public."Project" TO "${role}";
    GRANT UPDATE (id) ON public."ProjectAffiliateAssignment" TO "${role}";
    GRANT EXECUTE ON FUNCTION public.jg_project_owner_settlement_voucher_bound(text) TO "${role}";
    COMMIT;`;
}
module.exports = { render };
