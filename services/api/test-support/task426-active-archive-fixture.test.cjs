'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {render,readColumns} = require('./task426-active-archive-fixture.cjs');
const input = {role:'jg_fixture_app_0123456789abcdef01234567',projectId:'b5bdc6f2-387a-4514-a87f-39038c26f605',versionId:'692e72b8-9aa9-4922-b377-57b5c07e9a11'};
test('isolated scoped grant has explicit revocation and direct-write guard',()=>{
  const grant=render(input,'install'), revoke=render(input,'remove');
  assert.match(grant,/pg_trigger_depth\(\)<2/u);
  assert.match(grant,/pg_current_xact_id\(\)/u);
  assert.match(grant,/ProjectAffiliateAssignment.*regclass/u);
  assert.match(grant,/GRANT UPDATE \(id\)/u);
  assert.match(grant,/GRANT EXECUTE ON FUNCTION public\.jg_project_owner_settlement_voucher_bound/u);
  assert.match(revoke,/REVOKE UPDATE \(id\)/u);
  assert.match(revoke,/REVOKE EXECUTE ON FUNCTION public\.jg_project_owner_settlement_voucher_bound/u);
  assert.doesNotMatch(grant,/ALTER TRIGGER|DISABLE TRIGGER|GRANT .*PUBLIC/u);
  assert.match(grant,/GRANT SELECT \(%I\)/u);
  assert.match(revoke,/REVOKE SELECT \(%I\)/u);
  assert.match(revoke,/TASK426_ACTIVE_ARCHIVE_READ_ACL_RESTORE/u);
  assert.ok(readColumns.OperatingFact.includes('sourceSnapshot'));
  assert.ok(readColumns.OperatingImpactEntry.includes('impactSnapshot'));
  assert.doesNotMatch(grant,/GRANT SELECT ON public\."Operating/u);
});
test('rejects untrusted role, project and action',()=>{
  assert.throws(()=>render({...input,role:'postgres'},'install'));
  assert.throws(()=>render({...input,projectId:"bad'"},'install'));
  assert.throws(()=>render(input,'other'));
});
