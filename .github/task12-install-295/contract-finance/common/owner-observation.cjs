"use strict";
const phases=new Set(["ROLE_SETUP","APPROVED_SCOPE_READ","EXACT_UPLOAD_BIND","ARCHIVE_READBACK","CONSUMED_BINDING_REMOVE","FAILED_BINDING_REMOVE","ROLE_TEARDOWN","EXPENSE_READBACK","EXPENSE_WITNESS_BIND","EXPENSE_WITNESS_REMOVE","PROJECT_SIGNATURE_ALIAS_GRANT","PROJECT_SIGNATURE_ALIAS_CHECK","PROJECT_SIGNATURE_ALIAS_REMOVE","PROJECT_DRAFT_BIND","PROJECT_DRAFT_READBACK","PROJECT_DRAFT_REMOVE","PROJECT_LEGACY_REVIEW_BIND","PROJECT_LEGACY_REVIEW_READBACK","PROJECT_LEGACY_REVIEW_REMOVE"]);
const fixedMarkers=[
  "PROCUREMENT_OWNED_ROLE_STILL_IN_USE",
  "PROCUREMENT_OWNED_ROLE_MISSING",
  "PROCUREMENT_OWNED_FILE_GUARD_PREIMAGE",
  "PROCUREMENT_OWNED_METADATA_PREIMAGE",
  "PROCUREMENT_OWNED_METADATA_POSTIMAGE",
  "PROCUREMENT_OWNED_PRIVATE_AUTHORITIES",
  "PROCUREMENT_329_READ_SCOPE",
  "GENERAL_PROCUREMENT_ARCHIVE_BINDING",
  "GENERAL_PROCUREMENT_ARCHIVE_SCOPE",
  "GENERAL_PROCUREMENT_ARCHIVE_BUSY",
  "GENERAL_PROCUREMENT_ARCHIVE_TRIGGER_POSTIMAGE",
];
function projectPsql(stderr) {
  const output=typeof stderr==="string"?stderr:"";
  const sqlstate=/\b(?:ERROR|FATAL):\s*([0-9A-Z]{5}):/u.exec(output)?.[1];
  const paymentMarkers = [
    ['payment financial runtime lacks existing payment read permissions', 'PAYMENT_RUNTIME_READ_REQUIRED'],
    ['payment financial runtime must be a distinct restricted role', 'PAYMENT_RUNTIME_ROLE_INVALID'],
    ['payment financial routine missing:', 'PAYMENT_RUNTIME_FUNCTION_MISSING'],
    ['payment financial routine must not be public', 'PAYMENT_RUNTIME_PUBLIC_FUNCTION'],
    ['payment financial execute grant is not restricted', 'PAYMENT_RUNTIME_GRANT_NOT_RESTRICTED'],
  ];
  const marker=fixedMarkers.find(value=>output.includes(value)) ?? paymentMarkers.find(([text])=>output.includes(text))?.[1];
  const denied=/(permission denied for|must be owner of|must be member of) (table|relation|function|schema|sequence|database|role) (?:public\.)?"?([A-Za-z_][A-Za-z0-9_]{0,62})/u.exec(output);
  const permissionLocation=sqlstate==='42501'
    ? /^\s*LOCATION:\s+([a-z][a-z_0-9]{0,63}), ([a-z_0-9]+\.c):([0-9]{1,6})\s*$/mu.exec(
      output.split(/(?:ERROR|FATAL):\s*42501:[^\r\n]*/u)[1]??'')
    : undefined;
  return {
    ...(sqlstate?{sqlstate}:{}),
    ...(marker?{marker}:{}),
    ...(denied?{privilegeFailure:{reason:denied[1],kind:denied[2],object:denied[3]}}:{}),
    ...(permissionLocation?{permissionLocation:permissionLocation.slice(1).join(':')}:{}),
    ...(/permission denied for (?:function|relation|table|schema)/u.test(output)?{permissionDenied:true}:{}),
    ...(/still in use|being accessed by other users|active SQL session|role .* cannot be dropped/iu.test(output)?{resourceInUse:true}:{}),
  };
}
function createOwnerSql(sql,receipt) {
  receipt.ownerOperations=[];
  return async function runOwner(phase,statement) {
    if(!phases.has(phase))throw new Error("PROCUREMENT_OWNER_PHASE_UNRECOGNIZED");
    const operation={phase,state:"STARTED"};
    receipt.ownerOperations.push(operation);
    try {
      const result=await sql(statement);
      operation.state="RETURNED";
      return result;
    } catch(error) {
      Object.assign(operation,{
        state:"STOPPED",
        code:/^[A-Z0-9_]+$/u.test(error.message??"")?error.message:"UNCLASSIFIED",
        exit:Number.isInteger(error.exit)?error.exit:undefined,
        ...error.psqlObservation,
      });
      throw error;
    }
  };
}
async function attemptCleanup(receipt, cleanup) {
  for(const [phase,step] of cleanup){
    try{await step();}
    catch(error){(receipt.cleanupFailures??=[]).push({phase,code:/^[A-Z0-9_]+$/u.test(error.message??"")?error.message:"UNCLASSIFIED"});}
  }
}
module.exports={projectPsql,createOwnerSql,attemptCleanup};
