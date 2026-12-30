-- Migration #428: Align ContractWorkCompletionFact approval guard trigger with serial approval overhaul (#417/#418)
--
-- Root cause:
--   Migration #417 (20261223010000_serial_approval_triggers_alignment) updated
--   public.jg_contract_work_completion_approval_v1() to support the new serial duty order
--   (0=project_manager -> 1=contract_director -> 2=finance_director), legacy dual order
--   (0=contract_director -> 1=project_manager -> 2=finance_director/finance_staff), and
--   return_to_previous re-approval loops, but left the BEFORE INSERT trigger function
--   public.jg_check_contract_work_completion_fact_v1() hardcoded to the legacy order and
--   exact approve count = 3.
--
-- Fix:
--   CREATE OR REPLACE FUNCTION public.jg_check_contract_work_completion_fact_v1() preserving
--   all existing integrity guards (ContractWorkCompletion, ContractVersion, Project,
--   ApprovalInstance, ApprovalActionLog finalActionId, immutability on UPDATE/DELETE) while:
--   1. Accepting both new serial order (project_manager -> contract_director -> finance_director/finance_staff)
--      and historical frozen order (contract_director -> project_manager -> finance_director/finance_staff)
--      consistent with jg_contract_work_completion_approval_v1();
--   2. Verifying all 3 frozenNodes have recorded a valid approvedRoleKey in their frozen roleKeys;
--   3. Verifying ApprovalActionLog has no reject/withdraw actions, every approve and
--      return_to_previous log matches its frozen node roleKeys (with return_to_previous
--      restricted to serial rounds on nodeIndex 1 or 2), exact approval conservation
--      across return_to_previous loops (approve(0) = 1 + return(1), approve(1) = 1 + return(2),
--      approve(2) = 1), and each frozen node's final approvedRoleKey is backed by an approve log.
--
-- Safety invariants:
--   - Single-transaction, idempotent forward migration; ZERO mutations to existing rows.
--   - Leaves all 8 SHA-256 closure-pinned tables and jg_file_business_binding_columns() untouched.
--   - Preserves function OID, trigger binding, SECURITY INVOKER, search_path, and revokes PUBLIC EXECUTE.

BEGIN;
SET LOCAL search_path TO pg_catalog, pg_temp;

CREATE OR REPLACE FUNCTION public.jg_check_contract_work_completion_fact_v1() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION '已确认的履约事实不可覆盖' USING ERRCODE='23514';
  END IF;
  IF NOT EXISTS (
    SELECT FROM public."ContractWorkCompletion" d
    JOIN public."ContractVersion" v ON v.id = d."contractVersionId"
    JOIN public."Contract" c ON c.id = v."contractId"
    JOIN public."ApprovalInstance" a ON a.id = d."approvalInstanceId"
    JOIN public."ApprovalActionLog" final ON final.id = NEW."finalActionId"
      AND final."approvalInstanceId" = a.id AND final.action = 'approve'
    WHERE d.id = NEW."completionId" AND d.status = 'confirmed'
      AND d."contractVersionId" = NEW."contractVersionId" AND c."projectId" = NEW."projectId"
      AND d.work = NEW.work AND d."amountYuan" = NEW."amountYuan"
      AND a.id = NEW."approvalInstanceId" AND a."businessId" = d.id AND a.status = 'approved'
      AND a."businessType" = 'contract_work_completion' AND a."flowType" = 'contract.work_completion.approve'
      AND jsonb_typeof(a."frozenNodes") = 'array'
      AND jsonb_array_length(a."frozenNodes") = 3
      AND (
        (a."frozenNodes"->0->'roleKeys' = '["project_manager"]'::jsonb
          AND a."frozenNodes"->1->'roleKeys' = '["contract_director"]'::jsonb
          AND a."frozenNodes"->2->'roleKeys' IN ('["finance_director"]'::jsonb, '["finance_staff","finance_director"]'::jsonb))
        OR
        (a."frozenNodes"->0->'roleKeys' = '["contract_director"]'::jsonb
          AND a."frozenNodes"->1->'roleKeys' = '["project_manager"]'::jsonb
          AND a."frozenNodes"->2->'roleKeys' IN ('["finance_director"]'::jsonb, '["finance_staff","finance_director"]'::jsonb))
      )
      AND jsonb_typeof(a."frozenNodes"->0->'approvedRoleKeys') = 'array'
      AND jsonb_array_length(a."frozenNodes"->0->'approvedRoleKeys') = 1
      AND (a."frozenNodes"->0->'roleKeys') ? (a."frozenNodes"->0->'approvedRoleKeys'->>0)
      AND jsonb_typeof(a."frozenNodes"->1->'approvedRoleKeys') = 'array'
      AND jsonb_array_length(a."frozenNodes"->1->'approvedRoleKeys') = 1
      AND (a."frozenNodes"->1->'roleKeys') ? (a."frozenNodes"->1->'approvedRoleKeys'->>0)
      AND jsonb_typeof(a."frozenNodes"->2->'approvedRoleKeys') = 'array'
      AND jsonb_array_length(a."frozenNodes"->2->'approvedRoleKeys') = 1
      AND (a."frozenNodes"->2->'roleKeys') ? (a."frozenNodes"->2->'approvedRoleKeys'->>0)
      AND (
        SELECT
          count(*) FILTER (WHERE l.action = 'approve') =
            count(*) FILTER (
              WHERE l.action = 'approve'
                AND (
                  (l.metadata->>'nodeIndex' = '0' AND (a."frozenNodes"->0->'roleKeys') ? l."approvedRoleKey")
                  OR (l.metadata->>'nodeIndex' = '1' AND (a."frozenNodes"->1->'roleKeys') ? l."approvedRoleKey")
                  OR (l.metadata->>'nodeIndex' = '2' AND (a."frozenNodes"->2->'roleKeys') ? l."approvedRoleKey")
                )
            )
          AND count(*) FILTER (WHERE l.action = 'return_to_previous') =
            count(*) FILTER (
              WHERE l.action = 'return_to_previous'
                AND a."frozenNodes"->0->>'executionMode' = 'serial'
                AND (
                  (l.metadata->>'nodeIndex' = '1' AND (a."frozenNodes"->1->'roleKeys') ? l."approvedRoleKey")
                  OR (l.metadata->>'nodeIndex' = '2' AND (a."frozenNodes"->2->'roleKeys') ? l."approvedRoleKey")
                )
            )
          AND count(*) FILTER (WHERE l.action = 'approve' AND l.metadata->>'nodeIndex' = '0')
            = 1 + count(*) FILTER (WHERE l.action = 'return_to_previous' AND l.metadata->>'nodeIndex' = '1')
          AND count(*) FILTER (WHERE l.action = 'approve' AND l.metadata->>'nodeIndex' = '1')
            = 1 + count(*) FILTER (WHERE l.action = 'return_to_previous' AND l.metadata->>'nodeIndex' = '2')
          AND count(*) FILTER (WHERE l.action = 'approve' AND l.metadata->>'nodeIndex' = '2') = 1
          AND count(*) FILTER (
            WHERE l.action = 'approve' AND l.metadata->>'nodeIndex' = '0'
              AND l."approvedRoleKey" = a."frozenNodes"->0->'approvedRoleKeys'->>0
          ) >= 1
          AND count(*) FILTER (
            WHERE l.action = 'approve' AND l.metadata->>'nodeIndex' = '1'
              AND l."approvedRoleKey" = a."frozenNodes"->1->'approvedRoleKeys'->>0
          ) >= 1
          AND count(*) FILTER (
            WHERE l.action = 'approve' AND l.metadata->>'nodeIndex' = '2'
              AND l."approvedRoleKey" = a."frozenNodes"->2->'approvedRoleKeys'->>0
          ) >= 1
        FROM public."ApprovalActionLog" l
        WHERE l."approvalInstanceId" = a.id
      )
      AND NOT EXISTS (
        SELECT FROM public."ApprovalActionLog" l
        WHERE l."approvalInstanceId" = a.id AND l.action IN ('reject', 'withdraw')
      )
  ) THEN
    RAISE EXCEPTION '履约事实缺少三个原确认职责' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.jg_check_contract_work_completion_fact_v1() FROM PUBLIC;

COMMIT;
