-- Migration #417: Align DB triggers with serial approval overhaul
-- 1. jg_contract_work_completion_approval_v1:
--    - Support new serial duty order (project_manager -> contract_director -> finance_director)
--      while preserving full backward compatibility with in-flight legacy rounds
--      (contract_director -> project_manager -> finance_director/finance_staff).
--    - Support decision = 'return_to_previous' on serial rounds (dutyIndex >= 1), clearing
--      approvedRoleKeys on dutyIndex - 1 and moving currentNodeIndex back to dutyIndex - 1.
--    - Determine final confirmation from all 3 frozenNodes having non-empty approvedRoleKeys
--      instead of counting historical approve logs (which could miscount after return_to_previous).
-- 2. fund_execution_case serial approval contract:
--    - Add public.fund_execution_serial_approval_chain_valid(action_logs jsonb, expected_terminal text)
--      and update public.assert_fund_execution_case_contract(text) so canonical 2-step serial
--      fund_execution_case rounds allow 'return_to_previous' at step 2 (returning to step 1)
--      in addition to 'approve' and 'return_to_applicant', while keeping all legacy 1-log and
--      2-log chains and in-flight 3-way parallel rounds 100% compatible.
--
-- Safety invariants:
--   - Single-transaction, idempotent forward migration; ZERO mutations to existing rows.
--   - Leaves all 8 SHA-256 closure-pinned tables and jg_file_business_binding_columns() untouched.
--   - Preserves OID, SECURITY DEFINER, search_path, and revokes PUBLIC EXECUTE on all routines.

BEGIN;
SET LOCAL search_path TO pg_catalog, pg_temp;

-- =============================================================================
-- 1. ContractWorkCompletion approval routine: project_manager first + return_to_previous
-- =============================================================================
CREATE OR REPLACE FUNCTION public.jg_contract_work_completion_approval_v1(
  operation text, version_id text, completion_id text, actor_id text, payload text, expiry text, proof text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  binding public.jg_contract_work_completion_witness%ROWTYPE;
  saved public."ContractWorkCompletion"%ROWTYPE;
  round public."ApprovalInstance"%ROWTYPE;
  parent_id text;
  project_id text;
  action_id text;
  data jsonb;
  next_status text;
  phase_witness text;
  duty_idx int;
  decision text;
  valid_duty_order boolean;
  target_node jsonb;
  expected_nodes jsonb;
  now_seconds bigint := floor(extract(epoch FROM clock_timestamp()))::bigint;
BEGIN
  SELECT * INTO binding FROM public.jg_contract_work_completion_witness WHERE singleton;
  IF binding."databaseOid" IS DISTINCT FROM (SELECT oid FROM pg_database WHERE datname=current_database())
    OR binding."runtimeRoleOid" IS DISTINCT FROM session_user::regrole::oid
    OR session_user = current_user OR has_schema_privilege(session_user,'public','CREATE')
    OR NOT coalesce(expiry ~ '^[0-9]{10}$',false) OR NOT coalesce(proof ~ '^[a-f0-9]{64}$',false)
  THEN RAISE EXCEPTION '履约确认资格缺失' USING ERRCODE='42501'; END IF;
  IF expiry::bigint NOT BETWEEN now_seconds AND now_seconds+30
    OR encode(public.hmac(convert_to(public.jg_fund_balance_correction_fields(ARRAY[
      'contract_work_completion_approval_v1',current_database()::text,session_user::text,
      pg_current_xact_id()::text,pg_backend_pid()::text,expiry,operation,version_id,completion_id,actor_id,payload
    ]),'UTF8'),binding."key",'sha256'),'hex') IS DISTINCT FROM proof
  THEN RAISE EXCEPTION '履约确认凭证不匹配' USING ERRCODE='42501'; END IF;

  SELECT d.* INTO saved FROM public."ContractWorkCompletion" d
  WHERE d.id=completion_id AND d."contractVersionId"=version_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '未找到履约登记' USING ERRCODE='P0002'; END IF;
  SELECT c.id, c."projectId" INTO parent_id, project_id
  FROM public."ContractVersion" v JOIN public."Contract" c ON c.id=v."contractId"
  JOIN public."Project" p ON p.id=c."projectId"
  WHERE v.id=version_id AND v.status='effective' AND c."voidedAt" IS NULL
    AND c."contractTypeKey" IN ('generic_contract','other','general_direct_payment')
    AND v."settlementMode" = 'direct_payment' AND p."isActive"
  FOR SHARE OF v,c,p;
  IF NOT FOUND OR version_id IS DISTINCT FROM (
    SELECT id FROM public."ContractVersion" WHERE "contractId"=parent_id AND status='effective'
    ORDER BY "versionNo" DESC LIMIT 1
  ) THEN RAISE EXCEPTION '项目或生效合同版本已变化' USING ERRCODE='23514'; END IF;

  IF saved."approvalInstanceId" IS NOT NULL THEN
    SELECT a.* INTO round FROM public."ApprovalInstance" a
    WHERE a.id=saved."approvalInstanceId" AND a."businessId"=saved.id
      AND a."businessType"='contract_work_completion' AND a."flowType"='contract.work_completion.approve' FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION '履约审批轮次不匹配' USING ERRCODE='23514'; END IF;
  END IF;

  phase_witness := encode(public.hmac(convert_to(public.jg_fund_balance_correction_fields(ARRAY[
    'contract_work_completion_approval_lock_v1',current_database()::text,session_user::text,
    pg_current_xact_id()::text,pg_backend_pid()::text,version_id,completion_id,actor_id,round.id
  ]),'UTF8'),binding."key",'sha256'),'hex');
  IF operation='lock' THEN
    PERFORM FROM public."User" WHERE id=actor_id AND "isActive" FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION '履约账号已停用' USING ERRCODE='42501'; END IF;
    PERFORM FROM public."ApprovalDelegation"
    WHERE "toUserId"=actor_id AND enabled AND "actionKey" IS NULL AND "resourceType" IS NULL AND "resourceId" IS NULL
    FOR SHARE;
    PERFORM FROM public."ProjectMember" m JOIN public."User" u ON u.id=m."userId"
    WHERE m."projectId"=project_id AND m."positionKey" IN
      ('contract_staff','contract_director','project_manager','finance_staff','finance_director') FOR SHARE OF m,u;
    PERFORM FROM public."UserPosition" up JOIN public."Position" p ON p.id=up."positionId"
    JOIN public."User" u ON u.id=up."userId"
    WHERE (up."projectId"=project_id OR up."projectId" IS NULL) AND p.key IN
      ('contract_director','project_manager','finance_staff','finance_director') FOR SHARE OF up,p,u;
    PERFORM set_config('jg.contract_work_completion_approval_lock',phase_witness,true);
    RETURN jsonb_build_object('completion',jsonb_build_object(
      'id',saved.id,'status',saved.status,'createdByUserId',saved."createdByUserId",
      'approvalInstanceId',saved."approvalInstanceId"),'projectId',project_id,'round',
      CASE WHEN round.id IS NULL THEN NULL ELSE jsonb_build_object(
        'id',round.id,'status',round.status,'businessType',round."businessType",'businessId',round."businessId",
        'flowType',round."flowType",'applicantUserId',round."applicantUserId",'frozenNodes',round."frozenNodes") END);
  END IF;

  IF current_setting('jg.contract_work_completion_approval_lock',true) IS DISTINCT FROM phase_witness THEN
    RAISE EXCEPTION '履约确认缺少本事务锁' USING ERRCODE='42501';
  END IF;
  PERFORM set_config('jg.contract_work_completion_approval_lock','',true);
  data := payload::jsonb;
  IF operation='submit' THEN
    IF saved."createdByUserId" IS DISTINCT FROM actor_id THEN
      RAISE EXCEPTION '只有当前经办人可以提交' USING ERRCODE='42501';
    END IF;
    IF saved.status='in_approval' AND round."applicantUserId"=actor_id THEN
      RETURN jsonb_build_object('id',saved.id,'approvalInstanceId',round.id,'status',saved.status);
    END IF;
    IF saved.status<>'draft' THEN RAISE EXCEPTION '该履约登记已确认' USING ERRCODE='23514'; END IF;
    INSERT INTO public."ApprovalInstance" (id,"businessType","flowType","businessId",status,
      "currentNodeIndex","applicantUserId","frozenNodes","updatedAt")
    VALUES (gen_random_uuid()::text,'contract_work_completion','contract.work_completion.approve',
      saved.id,'in_progress',0,actor_id,data->'nodes',CURRENT_TIMESTAMP) RETURNING * INTO round;
    UPDATE public."ContractWorkCompletion" SET status='in_approval',"approvalInstanceId"=round.id WHERE id=saved.id;
    INSERT INTO public."AuditLog" (id,"actorUserId",action,"businessType","businessId",metadata)
    VALUES (gen_random_uuid()::text,actor_id,'contract.work_completion.submit','contract_work_completion',saved.id,
      jsonb_build_object('approvalInstanceId',round.id,'contractVersionId',version_id,'work',saved.work,'amountYuan',saved."amountYuan"::text));
    RETURN jsonb_build_object('id',saved.id,'approvalInstanceId',round.id,'status','in_approval');
  END IF;

  decision := data->>'decision';
  IF operation<>'review' OR round.id IS DISTINCT FROM data->>'roundId' OR saved.status<>'in_approval'
    OR round.status<>'in_progress'
    OR NOT coalesce(decision IN ('approve','reject','return_to_previous'),false)
    OR NOT coalesce(data->>'dutyIndex' IN ('0','1','2'),false)
    OR jsonb_typeof(round."frozenNodes") IS DISTINCT FROM 'array'
    OR jsonb_array_length(round."frozenNodes") <> 3
  THEN RAISE EXCEPTION '原履约确认轮次已变化' USING ERRCODE='23514'; END IF;

  duty_idx := (data->>'dutyIndex')::int;
  valid_duty_order := (
    (round."frozenNodes"->0->'roleKeys' = '["project_manager"]'::jsonb
      AND round."frozenNodes"->1->'roleKeys' = '["contract_director"]'::jsonb
      AND round."frozenNodes"->2->'roleKeys' IN ('["finance_director"]'::jsonb,'["finance_staff","finance_director"]'::jsonb))
    OR
    (round."frozenNodes"->0->'roleKeys' = '["contract_director"]'::jsonb
      AND round."frozenNodes"->1->'roleKeys' = '["project_manager"]'::jsonb
      AND round."frozenNodes"->2->'roleKeys' IN ('["finance_director"]'::jsonb,'["finance_staff","finance_director"]'::jsonb))
  );
  target_node := round."frozenNodes"->duty_idx;
  IF NOT coalesce(valid_duty_order,false)
    OR NOT coalesce((target_node->'roleKeys') ? (data->>'approvedRoleKey'),false)
    OR coalesce(jsonb_array_length(target_node->'approvedRoleKeys'),0) <> 0
  THEN RAISE EXCEPTION '原履约确认轮次已变化' USING ERRCODE='23514'; END IF;

  IF decision = 'return_to_previous' THEN
    IF round."frozenNodes"->0->>'executionMode' IS DISTINCT FROM 'serial'
      OR duty_idx < 1
      OR (data->>'nextIndex') IS DISTINCT FROM (duty_idx - 1)::text
      OR nullif(btrim(data->>'comment'),'') IS NULL
    THEN RAISE EXCEPTION '原履约确认轮次已变化' USING ERRCODE='23514'; END IF;
    expected_nodes := jsonb_set(round."frozenNodes", ARRAY[(duty_idx - 1)::text, 'approvedRoleKeys'], '[]'::jsonb);
    IF data->'nodes' IS DISTINCT FROM expected_nodes THEN
      RAISE EXCEPTION '原履约确认轮次已变化' USING ERRCODE='23514';
    END IF;
    next_status := 'in_approval';
  ELSIF decision = 'reject' THEN
    IF data->'nodes' IS DISTINCT FROM round."frozenNodes" THEN
      RAISE EXCEPTION '原履约确认轮次已变化' USING ERRCODE='23514';
    END IF;
    next_status := 'draft';
  ELSE
    expected_nodes := jsonb_set(round."frozenNodes", ARRAY[duty_idx::text, 'approvedRoleKeys'], jsonb_build_array(data->>'approvedRoleKey'));
    IF data->'nodes' IS DISTINCT FROM expected_nodes THEN
      RAISE EXCEPTION '原履约确认轮次已变化' USING ERRCODE='23514';
    END IF;
    next_status := CASE
      WHEN coalesce(jsonb_array_length(data->'nodes'->0->'approvedRoleKeys'),0) > 0
       AND coalesce(jsonb_array_length(data->'nodes'->1->'approvedRoleKeys'),0) > 0
       AND coalesce(jsonb_array_length(data->'nodes'->2->'approvedRoleKeys'),0) > 0
      THEN 'confirmed' ELSE 'in_approval' END;
  END IF;

  action_id := gen_random_uuid()::text;
  INSERT INTO public."ApprovalActionLog" (id,"approvalInstanceId","actorUserId","approvedRoleKey","representedUserId",action,comment,metadata)
  VALUES (action_id,round.id,actor_id,data->>'approvedRoleKey',data->>'representedUserId',
    decision,data->>'comment',data->'metadata' || jsonb_build_object('nodeIndex',duty_idx));
  UPDATE public."ApprovalInstance" SET "frozenNodes"=data->'nodes',"currentNodeIndex"=(data->>'nextIndex')::int,
    status=CASE next_status WHEN 'confirmed' THEN 'approved' WHEN 'draft' THEN 'rejected' ELSE 'in_progress' END,
    "updatedAt"=CURRENT_TIMESTAMP WHERE id=round.id;
  UPDATE public."ContractWorkCompletion" SET status=next_status WHERE id=saved.id;
  IF next_status='confirmed' THEN
    INSERT INTO public."ContractWorkCompletionFact" (id,"completionId","contractVersionId","projectId",
      "approvalInstanceId","finalActionId",work,"amountYuan")
    VALUES (gen_random_uuid()::text,saved.id,version_id,project_id,round.id,action_id,saved.work,saved."amountYuan");
  END IF;
  INSERT INTO public."AuditLog" (id,"actorUserId",action,"businessType","businessId",metadata)
  VALUES (gen_random_uuid()::text,actor_id,'contract.work_completion.' || decision,
    'contract_work_completion',saved.id,data->'metadata' || jsonb_build_object('approvalInstanceId',round.id,
      'nodeIndex',duty_idx,'representedUserId',data->>'representedUserId','approvalActionId',action_id));
  RETURN jsonb_build_object('id',saved.id,'approvalInstanceId',round.id,'status',next_status);
END;
$$;
REVOKE ALL ON FUNCTION public.jg_contract_work_completion_approval_v1(text,text,text,text,text,text,text) FROM PUBLIC;

-- =============================================================================
-- 2. fund_execution_case serial approval chain validator: allow return_to_previous
-- =============================================================================
CREATE OR REPLACE FUNCTION public.fund_execution_serial_approval_chain_valid(
  action_logs jsonb, expected_terminal text
) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE
SET search_path = pg_catalog
AS $$
DECLARE
  event jsonb;
  event_action text;
  event_role text;
  event_step integer;
  current_step integer := 1;
  terminal_state text := NULL;
BEGIN
  IF expected_terminal NOT IN ('approved', 'returned_to_applicant') THEN
    RETURN FALSE;
  END IF;
  IF jsonb_typeof(action_logs) IS DISTINCT FROM 'array' THEN
    RETURN FALSE;
  END IF;

  FOR event IN SELECT value FROM jsonb_array_elements(action_logs) LOOP
    event_action := event->>'action';
    IF event_action = 'remind'
       AND event->'metadata'->>'kind' IN ('sms_request', 'sms_result', 'sms_recipient_result') THEN
      CONTINUE;
    END IF;
    IF terminal_state IS NOT NULL THEN
      RETURN FALSE;
    END IF;

    event_role := event->>'approvedRoleKey';
    IF (event->'metadata'->>'fundExecutionApprovalStep') IS NULL
       OR (event->'metadata'->>'fundExecutionApprovalStep') !~ '^[12]$' THEN
      RETURN FALSE;
    END IF;
    event_step := (event->'metadata'->>'fundExecutionApprovalStep')::integer;
    IF ((event->'metadata') - 'approverName' - 'representedName' - 'selfReview' - 'selfReviewReason')
       IS DISTINCT FROM jsonb_build_object('fundExecutionApprovalStep', event_step) THEN
      RETURN FALSE;
    END IF;

    IF current_step = 1 THEN
      IF event_step <> 1 OR event_role IS DISTINCT FROM 'finance_director' THEN
        RETURN FALSE;
      END IF;
      IF event_action = 'approve' THEN
        current_step := 2;
      ELSIF event_action = 'return_to_applicant' THEN
        terminal_state := 'returned_to_applicant';
      ELSE
        RETURN FALSE;
      END IF;
    ELSIF current_step = 2 THEN
      IF event_step <> 2 OR event_role NOT IN ('chairman', 'general_manager') THEN
        RETURN FALSE;
      END IF;
      IF event_action = 'approve' THEN
        terminal_state := 'approved';
      ELSIF event_action = 'return_to_applicant' THEN
        terminal_state := 'returned_to_applicant';
      ELSIF event_action = 'return_to_previous' THEN
        IF nullif(btrim(event->>'comment'), '') IS NULL THEN
          RETURN FALSE;
        END IF;
        current_step := 1;
      ELSE
        RETURN FALSE;
      END IF;
    ELSE
      RETURN FALSE;
    END IF;
  END LOOP;

  RETURN terminal_state = expected_terminal;
END;
$$;
REVOKE ALL ON FUNCTION public.fund_execution_serial_approval_chain_valid(jsonb, text) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'jiangkong_runtime') THEN
    GRANT EXECUTE ON FUNCTION public.fund_execution_serial_approval_chain_valid(jsonb, text) TO jiangkong_runtime;
  END IF;
END;
$$;

DO $$
DECLARE
  definition text;
  confirm_start integer;
  confirm_end integer;
  return_start integer;
  return_end integer;
  confirm_anchor text := $a$IF approval_record."frozenNodes" IS NOT DISTINCT FROM canonical_approval_nodes
       AND case_record."status" = 'confirmed' AND (
      frozen_log_count <> 2$a$;
  return_anchor text := $a$IF approval_record."frozenNodes" IS NOT DISTINCT FROM canonical_approval_nodes
       AND case_record."auditAction" = 'return_case' AND NOT (
      (frozen_log_count = 1$a$;
  end_marker text := $a$RAISE EXCEPTION 'fund_execution_case_approval_action_chain_invalid';
    END IF;$a$;
  confirm_replacement text := $frag$IF approval_record."frozenNodes" IS NOT DISTINCT FROM canonical_approval_nodes
       AND case_record."status" = 'confirmed'
       AND public.fund_execution_serial_approval_chain_valid(frozen_logs, 'approved') IS NOT TRUE THEN
      RAISE EXCEPTION 'fund_execution_case_approval_action_chain_invalid';
    END IF;$frag$;
  return_replacement text := $frag$IF approval_record."frozenNodes" IS NOT DISTINCT FROM canonical_approval_nodes
       AND case_record."auditAction" = 'return_case'
       AND public.fund_execution_serial_approval_chain_valid(frozen_logs, 'returned_to_applicant') IS NOT TRUE THEN
      RAISE EXCEPTION 'fund_execution_case_approval_action_chain_invalid';
    END IF;$frag$;
BEGIN
  SELECT pg_get_functiondef('public.assert_fund_execution_case_contract(text)'::regprocedure) INTO definition;

  confirm_start := strpos(definition, confirm_anchor);
  IF confirm_start = 0 THEN
    RAISE EXCEPTION 'Unexpected assert_fund_execution_case_contract confirm block';
  END IF;
  confirm_end := strpos(substr(definition, confirm_start), end_marker);
  IF confirm_end = 0 THEN
    RAISE EXCEPTION 'Unexpected assert_fund_execution_case_contract confirm end';
  END IF;
  definition :=
    substr(definition, 1, confirm_start - 1) ||
    confirm_replacement ||
    substr(definition, confirm_start + confirm_end + length(end_marker) - 1);

  return_start := strpos(definition, return_anchor);
  IF return_start = 0 THEN
    RAISE EXCEPTION 'Unexpected assert_fund_execution_case_contract return block';
  END IF;
  return_end := strpos(substr(definition, return_start), end_marker);
  IF return_end = 0 THEN
    RAISE EXCEPTION 'Unexpected assert_fund_execution_case_contract return end';
  END IF;
  definition :=
    substr(definition, 1, return_start - 1) ||
    return_replacement ||
    substr(definition, return_start + return_end + length(end_marker) - 1);

  EXECUTE definition;
END;
$$;

COMMIT;
