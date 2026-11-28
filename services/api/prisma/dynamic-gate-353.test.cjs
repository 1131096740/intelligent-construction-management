'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const gate=require('./dynamic-gate-353.cjs');
const old=require('./dynamic-gate-352.cjs');
const {profileFor}=require('../../../.github/task12-install-295/contract-finance/issue-ordered/profiles.cjs');
const manifest=require('./database-dynamic-gate-manifest.json');
const expected=['project_financing_quota','fund_execution_v7','invoice_ledger_pol260','clearing_reconciliation_pol275','necessary_expense_reserve_pol279','project_fund_dispute_pol280','operating_projection_pol108','operating_projection_pol108_facts','operating_projection_pol108_impacts','project_close_profit_pol109','task407_public_cash_handover','task409_principal_return','task410_company_proxy_repayment','issue400_financial_correction_refund'];
test('353 changes only the admitted mode and exact issue400 lane',()=>{
 for(const group of expected){
  const before=old.commandFor352(group,'candidate');
  const after=gate.commandFor353(group,'candidate');
  assert.deepEqual(after,before.map(x=>x==='--company-history-352'?'--payment-refund-353':x==='issue400_352'?'issue400_353':x),group);
 }
 const a=profileFor('issue400_352'),b=profileFor('issue400_353');
 assert.equal(a.file,b.file); assert.deepEqual(a.titles,b.titles);
});
test('unimplemented and unknown shards are blocked, exact terminal enforced',()=>{
 assert.deepEqual(gate.commandFor353('remaining_dynamic_postgresql16','candidate'),old.commandFor352('remaining_dynamic_postgresql16','candidate').map(value=>value==='--company-history-352'?'--payment-refund-353':value));
 assert.deepEqual(gate.commandFor353('contract_finance_acceptance','candidate'),['.github/task12-install-295/contract-finance/run.sh','candidate','--payment-refund-353','a187dc73a133114e1cfbbc891a4aec923abe2545']);
 assert.equal(gate.commandFor353('project_financing_quota','candidate','unknown'),undefined);
 const blocked=gate.unadmittedGroups353(manifest.coveredGroups);
 assert.equal(blocked.includes('remaining_dynamic_postgresql16'),false);
 assert.equal(blocked.includes('contract_finance_acceptance'),false);
 const baseline=manifest.migrationBaseline;
 assert.equal(gate.matchesBaseline353(baseline),true);
 assert.equal(gate.matchesBaseline353({...baseline,terminalMigrationChecksum:'0'.repeat(64)}),false);
});
test('local dynamic runner admits exact 353 refund scope and rejects an unported lane',()=>{
  const {resolveGroupCommand}=require('./run-database-dynamic-gate-local.cjs');
  const group=manifest.coveredGroups.find(row=>row.id==='issue400_financial_correction_refund');
  const sha='b'.repeat(40);
  const result=resolveGroupCommand(group,{candidateSha:sha,migrationCount:353});
  assert.equal(result.command,'bash');
  assert.deepEqual(result.args.slice(1),[sha,'issue400_353','--payment-refund-353']);
  assert.throws(()=>resolveGroupCommand({...group,id:'unknown_unported_group'},{candidateSha:sha,migrationCount:353}),/353 PostgreSQL 动态组未接入/);
  assert.throws(()=>resolveGroupCommand(group,{migrationCount:353}),/完整候选 SHA/);
});

test('manual sealed case is excluded from automatic and cannot be mixed',()=>{
  const {assertExecutionArguments}=require('./run-database-dynamic-gate-local.cjs');
  const options={candidateSha:'a'.repeat(40),confirmation:manifest.executionPolicy.confirmation,groups:[],automaticOnly:true};
  assert.doesNotThrow(()=>assertExecutionArguments(options,manifest));
  assert.throws(()=>assertExecutionArguments({...options,automaticOnly:false,groups:['task426_sealed_project_chain']},manifest),/原生入口/);
  assert.throws(()=>assertExecutionArguments({...options,automaticOnly:false,groups:['task426_sealed_project_chain','issue400_funded_correction']},manifest),/不能与其他组混跑/);
  assert.throws(()=>assertExecutionArguments({...options,automaticOnly:false},manifest),/任务01必须显式单独选择/);
  assert.doesNotThrow(()=>assertExecutionArguments({...options,automaticOnly:false,groups:['issue400_financial_correction_refund']},manifest));
});

test('new issue mappings preserve source, fixture, role keys, stages and original titles',()=>{
 const {issueOrderedScopes352,issueOrderedScopes353}=require('../../../.github/task12-install-295/contract-finance/issue-ordered/profiles.cjs');
 const ignored=new Set(['requiredMigrationCount','requiredTerminalMigration','requiredTerminalMigrationSha256']);
 for(const oldScope of issueOrderedScopes352.filter(name=>name!=='issue400_352')) {
  const nextScope=oldScope.replace(/_352$/u,'_353');
  assert.ok(issueOrderedScopes353.includes(nextScope),nextScope);
  const oldProfile=profileFor(oldScope),newProfile=profileFor(nextScope);
  for(const key of Object.keys(oldProfile).filter(key=>!ignored.has(key) && !(oldScope==='issue416_his_352' && ['fixturePatch','fixtureDigest'].includes(key)))) assert.deepEqual(newProfile[key],oldProfile[key],`${oldScope}:${key}`);
 }
 assert.deepEqual(gate.issue418Tests353(),old.issue418Tests352());
 assert.equal(gate.commandFor353('issue404_reimbursement','candidate')[2],'issue404_matrix_353');
 assert.equal(gate.commandFor353('issue418_operating_dedup','candidate')[2],'issue418-operating');
 assert.deepEqual(gate.commandFor353('issue417_history_expense','candidate'),[
  '.github/task12-install-295/contract-finance/run-contract-adjacent-ci.sh','candidate','issue417','--payment-refund-353']);
});

test('funded case is registered, selected by CI, and dispatches its exact 353 runner',()=>{
  const fs=require('node:fs'),path=require('node:path');
  const sha='c'.repeat(40),group=manifest.coveredGroups.find(row=>row.id==='issue400_funded_correction');
  assert.equal(group.testFiles[0].path,'services/api/src/database/issue400-funded-correction.http.pg.spec.ts');
  assert.deepEqual(gate.commandFor353(group.id,sha),['.github/task12-install-295/contract-finance/run-funded-353-ci.sh',sha]);
  assert.equal(gate.commandFor353(group.id,sha,'unexpected'),undefined);
  const {resolveGroupCommand}=require('./run-database-dynamic-gate-local.cjs');
  const command=resolveGroupCommand(group,{candidateSha:sha,migrationCount:353});
  assert.equal(command.command,'bash'); assert.equal(command.args.at(-1),sha);
  const workflow=fs.readFileSync(path.resolve(__dirname,'../../../.github/workflows/ci.yml'),'utf8');
  assert.match(workflow,/^          - issue400_funded_correction$/m);
  assert.match(workflow,/m.inventory.remainingTests!==0 \|\| m.inventory.remainingFiles!==0/);
  assert.equal(manifest.coveredGroups.find(g=>g.id==='task426_sealed_project_chain').ciExecution,'manual-only');
});

test('A28 maps to its original continuation lane and A29 is not invented as an inventory group',()=>{
 assert.deepEqual(gate.commandFor353('historical_takeover_a28','candidate'),[
  '.github/task12-install-295/contract-finance/run-contract-adjacent-ci.sh','candidate','historical-takeover-a28','--payment-refund-353']);
 assert.equal(gate.commandFor353('historical_takeover_a29','candidate'),undefined);
});


test('payment retains its original top-level lane',()=>{
 for(const id of ['payment_execution','employee_onboarding','general_procurement']) {
  const before=old.commandFor352(id,'candidate');
  assert.deepEqual(gate.commandFor353(id,'candidate'),before.map(x=>x==='--company-history-352'?'--payment-refund-353':x));
 }
});

test('line A and Task398 entries preserve the 352 group lanes',()=>{
 for(const id of ['line_a_real_db','task398_shared_standard','task398_browser','task398_browser_completion']) {
  const before=old.commandFor352(id,'candidate');
  assert.deepEqual(gate.commandFor353(id,'candidate'),before.map(x=>x==='--company-history-352'?'--payment-refund-353':x));
 }
});

test('POL113/POL114 and POL115/workbench remain a complete matrix',()=>{
 for(const shard of [undefined,'pol113_pol114','pol115_workbench']) {
  const before=old.commandFor352('pol113_pol115_business_entries','candidate',shard);
  assert.deepEqual(gate.commandFor353('pol113_pol115_business_entries','candidate',shard),before.map(x=>x==='--company-history-352'?'--payment-refund-353':x));
 }
 assert.equal(gate.commandFor353('pol113_pol115_business_entries','candidate','unknown'),undefined);
});

test('contract lanes keep their original 352 scope at the 353 terminal',()=>{
 for(const id of ['contract_template_scenario','contract_settlement_v2','settlement_draft_lifecycle']) {
  const original=old.commandFor352(id,'candidate');
  assert.deepEqual(gate.commandFor353(id,'candidate'),original.map(x=>x==='--company-history-352'?'--payment-refund-353':x));
 }
});

test('expense lanes preserve each original 352 group',()=>{
 for(const id of ['project_expense_execution','project_expense_finance','project_expense_receipt']) {
  const before=old.commandFor352(id,'candidate');
  assert.deepEqual(gate.commandFor353(id,'candidate'),before.map(x=>x==='--company-history-352'?'--payment-refund-353':x));
 }
});


test('remaining 353 retains the complete original 352 inventory and dispatch',()=>{
 const group=manifest.coveredGroups.find(row=>row.id==='remaining_dynamic_postgresql16');
 assert.equal(group.pendingTests,180); assert.equal(group.testFiles.length,39);
 assert.deepEqual(gate.commandFor353(group.id,'a'.repeat(40)),[
   '.github/task12-install-295/contract-finance/run-remaining.sh','a'.repeat(40),'--payment-refund-353']);
 assert.deepEqual(gate.commandFor353('contract_finance_acceptance','a'.repeat(40)),['.github/task12-install-295/contract-finance/run.sh','a'.repeat(40),'--payment-refund-353','a187dc73a133114e1cfbbc891a4aec923abe2545']);
 assert.equal(manifest.coveredGroups.find(g=>g.id==='task426_sealed_project_chain').ciExecution,'manual-only');
});
