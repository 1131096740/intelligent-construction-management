'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const manifest = require('./database-dynamic-gate-manifest.json');
const gate = require('./dynamic-gate-353.cjs');
const prior = require('./dynamic-gate-352.cjs');

test('353 admits only its implemented refund lane and reports all other automatic groups', () => {
  const sha='a'.repeat(40);
  assert.deepEqual(gate.commandFor353('issue400_financial_correction_refund',sha), [
    '.github/task12-install-295/contract-finance/run-contract-adjacent-ci.sh',sha,'issue400_353','--payment-refund-353'
  ]);
  assert.equal(gate.commandFor353('payment_execution',sha),undefined);
  assert.equal(gate.commandFor353('unknown',sha),undefined);
  const expected=manifest.coveredGroups.filter(g=>g.ciExecution!=='manual-only' && g.id!=='issue400_financial_correction_refund').map(g=>g.id);
  assert.deepEqual(gate.unadmittedGroups353(manifest.coveredGroups),expected);
  assert.deepEqual(gate.issue418Tests353(),prior.issue418Tests352());
});

test('353 baseline requires the exact count, name, and terminal checksum',()=>{
  const baseline={ expectedDirectoryCount:353,terminalMigration:'20261129022000_payment_refund_effective_execution',terminalMigrationChecksum:'e56d7eca798345e8eae4b05a888b370e4b050389177d52b27aec64d5ce7d564a' };
  assert.equal(gate.matchesBaseline353(baseline),true);
  assert.equal(gate.matchesBaseline353({...baseline,expectedDirectoryCount:352}),false);
  assert.equal(gate.matchesBaseline353({...baseline,terminalMigration:'other'}),false);
  assert.equal(gate.matchesBaseline353({...baseline,terminalMigrationChecksum:'0'.repeat(64)}),false);
});

test('local dynamic runner admits exact 353 refund scope and rejects an unported lane',()=>{
  const {resolveGroupCommand}=require('./run-database-dynamic-gate-local.cjs');
  const group=manifest.coveredGroups.find(row=>row.id==='issue400_financial_correction_refund');
  const sha='b'.repeat(40);
  const result=resolveGroupCommand(group,{candidateSha:sha,migrationCount:353});
  assert.equal(result.command,'bash');
  assert.deepEqual(result.args.slice(1),[sha,'issue400_353','--payment-refund-353']);
  assert.throws(()=>resolveGroupCommand({...group,id:'payment_execution'},{candidateSha:sha,migrationCount:353}),/353 PostgreSQL 动态组未接入/);
  assert.throws(()=>resolveGroupCommand(group,{migrationCount:353}),/完整候选 SHA/);
});

test('full gate refuses registered tests that lack a 353 orchestration',()=>{
  const {assertExecutionArguments}=require('./run-database-dynamic-gate-local.cjs');
  const options={candidateSha:'a'.repeat(40),confirmation:manifest.executionPolicy.confirmation,groups:[],automaticOnly:true};
  assert.throws(()=>assertExecutionArguments(options,manifest),/完整动态门存在未编排测试/);
  assert.doesNotThrow(()=>assertExecutionArguments({...options,automaticOnly:false,groups:['issue400_financial_correction_refund']},manifest));
});
