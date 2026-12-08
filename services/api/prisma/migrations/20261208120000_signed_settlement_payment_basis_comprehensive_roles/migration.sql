BEGIN;
SET LOCAL search_path TO pg_catalog, pg_temp;

-- Allow active comprehensive_director and comprehensive_staff roles to read
-- confirmed signed-settlement payment basis ONLY under p_view='payment'.
-- Overview/picker views and signed-settlement attachment read remain strictly
-- restricted to contract_staff and contract_director; project_manager remains
-- strictly project-scoped.
CREATE FUNCTION pg_temp.jg_patch_signed_settlement_payment_roles_v1(
  routine regprocedure, old_hash text, new_hash text, replacements text[][]
) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $patch$
DECLARE
  original text;
  definition text;
  updated text;
  replacement text[];
BEGIN
  SELECT p.prosrc,pg_get_functiondef(p.oid) INTO STRICT original,definition
  FROM pg_proc p WHERE p.oid=routine::oid AND p.prosecdef;
  IF encode(sha256(convert_to(original,'UTF8')),'hex')<>old_hash THEN
    RAISE EXCEPTION 'signed settlement payment roles predecessor drift';
  END IF;
  updated := original;
  FOREACH replacement SLICE 1 IN ARRAY replacements LOOP
    IF length(updated)-length(replace(updated,replacement[1],''))<>length(replacement[1]) THEN
      RAISE EXCEPTION 'signed settlement payment roles anchor drift';
    END IF;
    updated := replace(updated,replacement[1],replacement[2]);
  END LOOP;
  IF length(definition)-length(replace(definition,original,''))<>length(original)
    OR encode(sha256(convert_to(updated,'UTF8')),'hex')<>new_hash THEN
    RAISE EXCEPTION 'signed settlement payment roles successor drift';
  END IF;
  EXECUTE replace(definition,original,updated);
END;
$patch$;

SELECT pg_temp.jg_patch_signed_settlement_payment_roles_v1(
  'public.jg_signed_settlement_confirmed_projection_v1(text,text,text,text,text,text,text)'::regprocedure,
  'a3a5d5d7404b184118ca0c033bca23a5f941897c548f985443720b57a03402c6',
  '1fcb4963b276587c3066d4b953051f765fb47e6f594c40aee200c16ae54fca14',
  ARRAY[
    ARRAY[$old$        AND (pos.key IN ('contract_staff','contract_director')
          OR (p_view='payment' AND up."projectId"=p_project AND pos.key='project_manager')) FOR SHARE OF up,pos$old$,$new$        AND (pos.key IN ('contract_staff','contract_director')
          OR (p_view='payment' AND (
            (up."projectId"=p_project AND pos.key='project_manager')
            OR pos.key IN ('comprehensive_director','comprehensive_staff')
          ))) FOR SHARE OF up,pos$new$],
    ARRAY[$old$      WHERE m."projectId"=p_project AND m."userId"=p_actor AND (m."positionKey" IN ('contract_staff','contract_director')
          OR (p_view='payment' AND m."positionKey"='project_manager')) FOR SHARE OF m$old$,$new$      WHERE m."projectId"=p_project AND m."userId"=p_actor AND (m."positionKey" IN ('contract_staff','contract_director')
          OR (p_view='payment' AND m."positionKey" IN ('project_manager','comprehensive_director','comprehensive_staff'))) FOR SHARE OF m$new$]
  ]);

SELECT pg_temp.jg_patch_signed_settlement_payment_roles_v1(
  'public.jg_signed_settlement_contract_read_v1(text,text,text,text,text,text,text)'::regprocedure,
  '4cbf43821003080cfc35b9674753483951c3db3b6dc40057fc5edcbfe5c9619e',
  '4a7c406130c883f8b35376b006158b18649d6012924cf9f2c1b1396c560680a4',
  ARRAY[
    ARRAY[$old$        AND (pos.key IN ('contract_staff','contract_director')
          OR (p_view='payment' AND up."projectId"=p_project AND pos.key='project_manager')) FOR SHARE OF up,pos$old$,$new$        AND (pos.key IN ('contract_staff','contract_director')
          OR (p_view='payment' AND (
            (up."projectId"=p_project AND pos.key='project_manager')
            OR pos.key IN ('comprehensive_director','comprehensive_staff')
          ))) FOR SHARE OF up,pos$new$],
    ARRAY[$old$      WHERE m."projectId"=p_project AND m."userId"=p_actor AND (m."positionKey" IN ('contract_staff','contract_director')
          OR (p_view='payment' AND m."positionKey"='project_manager')) FOR SHARE OF m$old$,$new$      WHERE m."projectId"=p_project AND m."userId"=p_actor AND (m."positionKey" IN ('contract_staff','contract_director')
          OR (p_view='payment' AND m."positionKey" IN ('project_manager','comprehensive_director','comprehensive_staff'))) FOR SHARE OF m$new$]
  ]);

COMMIT;
