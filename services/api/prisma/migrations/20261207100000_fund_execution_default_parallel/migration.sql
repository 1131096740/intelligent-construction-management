BEGIN;

-- For new fund execution rounds, the order in the route is the duty index (1=财务主管, 2=副总经理, 3=董事长/总经理),
-- not a signing deadline. Deputy general manager is an independent parallel duty, separate from chairman/general_manager.
CREATE FUNCTION public.fund_execution_parallel_approval_valid(
  nodes jsonb, approval_status text, cursor_index integer, action_logs jsonb DEFAULT NULL
) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE
SET search_path = pg_catalog
AS $$
DECLARE
  finance_roles jsonb;
  deputy_roles jsonb;
  executive_roles jsonb;
  event jsonb;
  event_role text;
  event_duty text;
  finance_signer jsonb := '[]'::jsonb;
  deputy_signer jsonb := '[]'::jsonb;
  executive_signer jsonb := '[]'::jsonb;
  returned_duty text;
BEGIN
  IF jsonb_typeof(nodes) IS DISTINCT FROM 'array' THEN RETURN FALSE; END IF;
  IF jsonb_array_length(nodes) <> 3
     OR ((nodes->0) - 'approvedRoleKeys') IS DISTINCT FROM
       '{"name":"财务主管","mode":"any","roleKeys":["finance_director"],"protocolVersion":1,"executionMode":"parallel"}'::jsonb
     OR ((nodes->1) - 'approvedRoleKeys') IS DISTINCT FROM
       '{"name":"副总经理","mode":"any","roleKeys":["deputy_general_manager"],"protocolVersion":1,"executionMode":"parallel"}'::jsonb
     OR ((nodes->2) - 'approvedRoleKeys') IS DISTINCT FROM
       '{"name":"董事长/总经理","mode":"any","roleKeys":["chairman","general_manager"],"protocolVersion":1,"executionMode":"parallel"}'::jsonb THEN
    RETURN FALSE;
  END IF;
  finance_roles := nodes->0->'approvedRoleKeys';
  deputy_roles := nodes->1->'approvedRoleKeys';
  executive_roles := nodes->2->'approvedRoleKeys';
  IF finance_roles IS NULL OR deputy_roles IS NULL OR executive_roles IS NULL
     OR finance_roles NOT IN ('[]'::jsonb, '["finance_director"]'::jsonb)
     OR deputy_roles NOT IN ('[]'::jsonb, '["deputy_general_manager"]'::jsonb)
     OR executive_roles NOT IN ('[]'::jsonb, '["chairman"]'::jsonb, '["general_manager"]'::jsonb) THEN
    RETURN FALSE;
  END IF;

  CASE approval_status
    WHEN 'approved' THEN
      IF cursor_index IS DISTINCT FROM 3
         OR finance_roles = '[]'::jsonb
         OR deputy_roles = '[]'::jsonb
         OR executive_roles = '[]'::jsonb THEN
        RETURN FALSE;
      END IF;
    WHEN 'in_progress', 'returned_to_applicant' THEN
      IF cursor_index IS DISTINCT FROM (
           CASE
             WHEN finance_roles = '[]'::jsonb THEN 0
             WHEN deputy_roles = '[]'::jsonb THEN 1
             ELSE 2
           END
         )
         OR (finance_roles <> '[]'::jsonb AND deputy_roles <> '[]'::jsonb AND executive_roles <> '[]'::jsonb) THEN
        RETURN FALSE;
      END IF;
    ELSE RETURN FALSE;
  END CASE;
  -- The original contract reads and hashes the logs after checking the shape.
  IF action_logs IS NULL THEN RETURN TRUE; END IF;

  FOR event IN SELECT value FROM jsonb_array_elements(action_logs) LOOP
    IF event->>'action' = 'remind'
       AND event->'metadata'->>'kind' IN ('sms_request', 'sms_result', 'sms_recipient_result') THEN
      CONTINUE;
    END IF;
    event_role := event->>'approvedRoleKey';
    event_duty := CASE
      WHEN event_role = 'finance_director' THEN '1'
      WHEN event_role = 'deputy_general_manager' THEN '2'
      WHEN event_role IN ('chairman', 'general_manager') THEN '3'
    END;
    IF event_duty IS NULL
       OR event->'metadata'->'fundExecutionApprovalStep' IS DISTINCT FROM to_jsonb(event_duty::integer)
       OR nullif(event->>'actorUserId', '') IS NULL THEN
      RETURN FALSE;
    END IF;
    CASE event->>'action'
      WHEN 'approve' THEN
        IF nullif(event->>'signatureFileIdSnapshot', '') IS NULL
           OR coalesce(event->>'signatureSha256Snapshot', '') !~ '^[0-9a-f]{64}$' THEN RETURN FALSE; END IF;
        IF event_duty = '1' AND finance_signer = '[]'::jsonb THEN
          finance_signer := jsonb_build_array(event_role);
        ELSIF event_duty = '2' AND deputy_signer = '[]'::jsonb THEN
          deputy_signer := jsonb_build_array(event_role);
        ELSIF event_duty = '3' AND executive_signer = '[]'::jsonb THEN
          executive_signer := jsonb_build_array(event_role);
        ELSE RETURN FALSE;
        END IF;
      WHEN 'return_to_applicant' THEN
        IF returned_duty IS NOT NULL OR nullif(btrim(event->>'comment'), '') IS NULL THEN RETURN FALSE; END IF;
        returned_duty := event_duty;
      ELSE RETURN FALSE;
    END CASE;
  END LOOP;

  RETURN finance_signer = finance_roles
     AND deputy_signer = deputy_roles
     AND executive_signer = executive_roles
     AND (
       (approval_status IN ('approved', 'in_progress') AND returned_duty IS NULL)
       OR (approval_status = 'returned_to_applicant' AND returned_duty IS NOT NULL AND (
         (returned_duty = '1' AND finance_roles = '[]'::jsonb)
         OR (returned_duty = '2' AND deputy_roles = '[]'::jsonb)
         OR (returned_duty = '3' AND executive_roles = '[]'::jsonb)
       ))
     );
END;
$$;

-- Keep the original route immutable. A new parallel round may advance exactly
-- one slot only when this transaction appended its matching signed action.
CREATE FUNCTION public.fund_execution_parallel_approval_transition_valid(
  approval_id text, old_nodes jsonb, old_status text,
  new_nodes jsonb, new_status text, new_index integer
) RETURNS boolean
LANGUAGE plpgsql VOLATILE
SET search_path = pg_catalog
AS $$
DECLARE
  action_logs jsonb;
  appended jsonb;
  added_slot integer;
BEGIN
  IF old_status IS DISTINCT FROM 'in_progress' THEN RETURN FALSE; END IF;
  SELECT COALESCE(jsonb_agg(to_jsonb(log)), '[]'::jsonb),
         COALESCE(jsonb_agg(to_jsonb(log)) FILTER (
           WHERE log.xmin::text = mod(pg_current_xact_id()::text::numeric, 4294967296)::text
             AND log.action IN ('approve', 'return_to_applicant')
         ), '[]'::jsonb)
    INTO action_logs, appended
    FROM public."ApprovalActionLog" log
   WHERE log."approvalInstanceId" = approval_id;
  IF jsonb_array_length(appended) <> 1 OR
     public.fund_execution_parallel_approval_valid(new_nodes, new_status, new_index, action_logs) IS NOT TRUE THEN
    RETURN FALSE;
  END IF;
  IF new_status = 'returned_to_applicant' THEN
    RETURN new_nodes = old_nodes AND appended->0->>'action' = 'return_to_applicant';
  END IF;
  added_slot := (appended->0->'metadata'->>'fundExecutionApprovalStep')::integer - 1;
  RETURN appended->0->>'action' = 'approve'
    AND old_nodes->added_slot->'approvedRoleKeys' = '[]'::jsonb
    AND new_nodes = jsonb_set(old_nodes, ARRAY[added_slot::text, 'approvedRoleKeys'],
                              jsonb_build_array(appended->0->>'approvedRoleKey'));
END;
$$;

DO $$
DECLARE
  definition text;
  route_check text := 'OR NEW."frozenNodes" IS DISTINCT FROM OLD."frozenNodes"';
BEGIN
  SELECT pg_get_functiondef('public.guard_fund_execution_approval_instance_freeze_immutable()'::regprocedure) INTO definition;
  IF length(definition) - length(replace(definition, route_check, '')) <> length(route_check) THEN
    RAISE EXCEPTION 'Unexpected fund execution approval route guard';
  END IF;
  definition := replace(definition, route_check, $fragment$OR CASE
         WHEN public.fund_execution_parallel_approval_valid(OLD."frozenNodes", OLD."status", OLD."currentNodeIndex") THEN
           (NEW."frozenNodes" IS DISTINCT FROM OLD."frozenNodes"
            OR NEW."status" IS DISTINCT FROM OLD."status"
            OR NEW."currentNodeIndex" IS DISTINCT FROM OLD."currentNodeIndex")
           AND public.fund_execution_parallel_approval_transition_valid(
             OLD."id", OLD."frozenNodes", OLD."status", NEW."frozenNodes", NEW."status", NEW."currentNodeIndex"
           ) IS NOT TRUE
         ELSE NEW."frozenNodes" IS DISTINCT FROM OLD."frozenNodes"
       END$fragment$);
  EXECUTE definition;
END;
$$;

DO $$
DECLARE
  definition text;
  initial_status_check text := 'OR approval_record."status" IS DISTINCT FROM ''in_progress''';
  nodes_check text := 'OR approval_record."frozenNodes" IS DISTINCT FROM canonical_approval_nodes';
  confirm_check text := $fragment$IF case_record."status" = 'confirmed' AND (
      frozen_log_count <> 2$fragment$;
  return_check text := $fragment$IF case_record."auditAction" = 'return_case' AND NOT (
      (frozen_log_count = 1$fragment$;
BEGIN
  SELECT pg_get_functiondef('public.assert_fund_execution_case_contract(text)'::regprocedure) INTO definition;
  IF length(definition) - length(replace(definition, initial_status_check, '')) <> length(initial_status_check)
     OR length(definition) - length(replace(definition, nodes_check, '')) <> 2 * length(nodes_check)
     OR length(definition) - length(replace(definition, confirm_check, '')) <> length(confirm_check)
     OR length(definition) - length(replace(definition, return_check, '')) <> length(return_check) THEN
    RAISE EXCEPTION 'Unexpected fund execution approval contract';
  END IF;
  definition := replace(definition, initial_status_check, $fragment$OR approval_record."status" IS DISTINCT FROM 'in_progress'
       OR (approval_record."frozenNodes" IS DISTINCT FROM canonical_approval_nodes AND (
         approval_record."frozenNodes"->0->'approvedRoleKeys' IS DISTINCT FROM '[]'::jsonb
         OR approval_record."frozenNodes"->1->'approvedRoleKeys' IS DISTINCT FROM '[]'::jsonb
         OR approval_record."frozenNodes"->2->'approvedRoleKeys' IS DISTINCT FROM '[]'::jsonb
       ))$fragment$);
  definition := replace(definition, nodes_check, $fragment$OR (
         approval_record."frozenNodes" IS DISTINCT FROM canonical_approval_nodes
         AND public.fund_execution_parallel_approval_valid(
           approval_record."frozenNodes", approval_record."status", approval_record."currentNodeIndex"
         ) IS NOT TRUE
       )$fragment$);
  definition := replace(definition, confirm_check, $fragment$IF approval_record."frozenNodes" IS DISTINCT FROM canonical_approval_nodes
       AND public.fund_execution_parallel_approval_valid(
         approval_record."frozenNodes", approval_record."status", approval_record."currentNodeIndex", frozen_logs
       ) IS NOT TRUE THEN
      RAISE EXCEPTION 'fund_execution_case_approval_action_chain_invalid';
    END IF;
    IF approval_record."frozenNodes" IS NOT DISTINCT FROM canonical_approval_nodes
       AND case_record."status" = 'confirmed' AND (
      frozen_log_count <> 2$fragment$);
  definition := replace(definition, return_check, $fragment$IF approval_record."frozenNodes" IS NOT DISTINCT FROM canonical_approval_nodes
       AND case_record."auditAction" = 'return_case' AND NOT (
      (frozen_log_count = 1$fragment$);
  EXECUTE definition;
END;
$$;

COMMIT;
