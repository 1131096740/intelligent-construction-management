'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { diagnose } = require('./issue426-acl-diagnostic.cjs');
test('continues only allowlisted groups and restores once', async () => {
  const attempts = [{kind:'DENIED', code:'42501', object:'CompanyTransfer'}, {kind:'PASS'}];
  let calls = 0;
  const result = await diagnose({groups:{CompanyTransfer:['id']}, attempt:async()=>attempts.shift(),
    grant:async()=>['id'], restore:async()=>{ calls++; return true; }});
  assert.deepEqual(result, {outcome:'PATH_COMPLETED', cleanup:'OK', events:[{object:'CompanyTransfer',difference:['id']}], firstFailure:{code:'42501',object:'CompanyTransfer'}});
  assert.equal(calls, 1);
});
test('unknown object and repeated denial stop without further grants', async () => {
  for (const object of ['unknown-secret', 'CompanyTransfer']) {
    let grants=0, attempts=0, restores=0;
    const result=await diagnose({groups:{CompanyTransfer:['id']}, attempt:async()=>{ attempts++; return {kind:'DENIED',code:'42501',object}; },
      grant:async()=>{grants++;return ['id'];}, restore:async()=>{restores++;return true;}});
    assert.equal(result.outcome, object === 'CompanyTransfer' ? 'REPEATED_DENIAL' : 'UNKNOWN_OBJECT');
    assert.equal(grants, object === 'CompanyTransfer' ? 1 : 0);
    assert.equal(attempts, object === 'CompanyTransfer' ? 2 : 1);
    assert.equal(restores, 1);
    assert.doesNotMatch(JSON.stringify(result), /unknown-secret/);
  }
});
test('failed grant and cleanup do not expose exception or skip restore', async () => {
  let restored=false;
  const result=await diagnose({groups:{CompanyTransfer:['id']},attempt:async()=>({kind:'DENIED',code:'42501',object:'CompanyTransfer'}),
    grant:async()=>{throw new Error('secret SQL and data');}, restore:async()=>{restored=true;throw new Error('secret credential');}});
  assert.equal(result.outcome,'GRANT_ERROR'); assert.equal(result.cleanup,'ERROR'); assert.equal(restored,true);
  assert.doesNotMatch(JSON.stringify(result),/secret|SQL|credential/);
});
test('untrusted difference never appears in diagnostic output', async () => {
  const result=await diagnose({groups:{CompanyTransfer:['id']},attempt:async()=>({kind:'DENIED',code:'42501',object:'CompanyTransfer'}),
    grant:async()=>['secret-value'], restore:async()=>true});
  assert.equal(result.outcome,'INVALID_DIFFERENCE');
  assert.doesNotMatch(JSON.stringify(result), /secret-value/);
});
test('fixed column groups reject broad ACL and revoke only baseline differences', () => {
  const db=require('./issue426-acl-diagnostic-db.cjs');
  const before=db.entries.map((row,i)=>({...row,allowed:i===0,grantable:false,tableAllowed:false,publicAllowed:false}));
  const granted=db.command(before,'CompanyTransfer','GRANT');
  const revoked=db.command(before,'CompanyTransfer','REVOKE');
  assert.ok(!granted.columns.includes(before[0].column));
  assert.deepEqual(revoked.columns,granted.columns);
  assert.doesNotMatch(granted.sql,/PUBLIC|GRANT OPTION|PaymentExecutionCorrection/u);
  for (const flag of ['grantable','tableAllowed','publicAllowed']) {
    const unsafe=before.map((row,i)=>i===0?{...row,[flag]:true}:row);
    assert.throws(()=>db.command(unsafe,'CompanyTransfer','GRANT'));
  }
  assert.throws(()=>db.command(before,'UnknownSecret','GRANT'));
});
