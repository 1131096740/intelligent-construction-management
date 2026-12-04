'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const gate=require('./dynamic-gate-353.cjs');
const old=require('./dynamic-gate-352.cjs');
const {profileFor}=require('../../../.github/task12-install-295/contract-finance/issue-ordered/profiles.cjs');
const manifest=require('./database-dynamic-gate-manifest.json');
test('354 requires the exact baseline and dispatches only the adapted original runner',()=>{
 const baseline=manifest.migrationBaseline;
 assert.equal(gate.matchesBaseline354(baseline),true);
 for(const key of ['expectedDirectoryCount','terminalMigration','terminalMigrationChecksum'])
  assert.equal(gate.matchesBaseline354({...baseline,[key]:'invalid'}),false);
 const automatic=manifest.coveredGroups.filter(group=>group.ciExecution!=='manual-only');
 const adapted=new Set(['remaining_dynamic_postgresql16','task398_shared_standard','task398_browser','task398_browser_completion','issue400_funded_correction','contract_finance_acceptance','clearing_reconciliation_pol275','employee_onboarding','general_procurement','line_a_real_db','historical_takeover_a28','issue417_history_expense','task410_company_proxy_repayment','task407_public_cash_handover','task409_principal_return','project_expense_execution','project_expense_finance','project_expense_receipt','contract_template_scenario','contract_settlement_v2','settlement_draft_lifecycle','project_financing_quota','payment_execution','fund_execution_v7','invoice_ledger_pol260','necessary_expense_reserve_pol279','project_fund_dispute_pol280','operating_projection_pol108','operating_projection_pol108_facts','operating_projection_pol108_impacts','project_close_profit_pol109',
  'issue400_financial_correction_refund','issue403_actual_purchase_batch','issue404_reimbursement','issue405_other_project_payment','issue411_third_company_repayment','issue413_construction_paid',
  'issue414_construction_deduction','issue416_takeover_handover','issue416_his_gap','issue418_operating_dedup','issue420_approval_center',
  'issue421_signed_settlement_ledger','issue421b_four_ledger','issue422_archives','pol113_pol115_business_entries']);
 assert.deepEqual(gate.unadmittedGroups354(manifest.coveredGroups),automatic.filter(group=>!adapted.has(group.id)).map(group=>group.id));
 assert.deepEqual(gate.commandFor354('payment_execution','a'.repeat(40)),['.github/task12-install-295/contract-finance/run-contract-adjacent-ci.sh','a'.repeat(40),'payment-execution','--voucher-354']);
 assert.equal(gate.commandFor354('payment_execution','a'.repeat(40),'unexpected'),undefined);
 assert.deepEqual(gate.commandFor354('pol113_pol115_business_entries','candidate','pol113_pol114'),['.github/task12-install-295/named-pol113-pol114/run-matrix346.sh','candidate','pol113_pol114','--voucher-354']);
 assert.deepEqual(gate.commandFor354('pol113_pol115_business_entries','candidate','pol115_workbench'),['.github/task12-install-295/named-pol113-pol114/run-matrix346.sh','candidate','pol115_workbench','--voucher-354']);
 assert.deepEqual(gate.commandFor354('pol113_pol115_business_entries','candidate'),['.github/task12-install-295/named-pol113-pol114/run-matrix346.sh','candidate','all','--voucher-354']);
 assert.equal(gate.commandFor354('pol113_pol115_business_entries','candidate','unknown'),undefined);
 const remaining='remaining_dynamic_postgresql16';
 const full=['.github/task12-install-295/contract-finance/run-remaining.sh','candidate','--voucher-354'];
 assert.deepEqual(gate.commandFor354(remaining,'candidate'),full);
 for(const shard of ['core','ledger'])
  assert.deepEqual(gate.commandFor354(remaining,'candidate',shard),[...full,`--shard=${shard}`]);
 assert.equal(gate.commandFor354(remaining,'candidate','unknown'),undefined);
 for(const group of automatic.filter(group=>!adapted.has(group.id))) assert.equal(gate.commandFor354(group.id,'a'.repeat(40),group.pol113Pol115Shard),undefined);
 const {resolveGroupCommand}=require('./run-database-dynamic-gate-local.cjs');
 assert.throws(()=>resolveGroupCommand({...automatic[0],id:'unknown_unported_group'},{candidateSha:'a'.repeat(40),migrationCount:354}),/354 PostgreSQL 动态组未接入/);
});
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
 const {count,terminal}=require('../../../.github/task12-install-295/contract-finance/payment-refund-353-profile.cjs');
 const baseline={expectedDirectoryCount:count,terminalMigration:terminal.name,terminalMigrationChecksum:terminal.sha256};
 assert.equal(gate.matchesBaseline353(baseline),true);
 assert.equal(gate.matchesBaseline353({...baseline,terminalMigrationChecksum:'0'.repeat(64)}),false);
 assert.equal(gate.matchesBaseline353(manifest.migrationBaseline),false);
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
  for(const key of Object.keys(oldProfile).filter(key=>!ignored.has(key) && !(oldScope==='issue416_his_352' && ['fixturePatch','fixtureDigest'].includes(key)) && !(oldScope==='issue413_352' && key==='sourceDigest'))) assert.deepEqual(newProfile[key],oldProfile[key],`${oldScope}:${key}`);
  if(oldScope==='issue413_352') {
   const {readFileSync}=require('node:fs'),{createHash}=require('node:crypto'),path=require('node:path');
   assert.equal(createHash('sha256').update(readFileSync(path.join(__dirname,'..',newProfile.file))).digest('hex'),newProfile.sourceDigest);
  }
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

test('354 synthetic checks do not replace the complete shared dispatch',()=>{
 const fs=require('node:fs'),path=require('node:path');
 const workflow=fs.readFileSync(path.resolve(__dirname,'../../../.github/workflows/ci.yml'),'utf8');
 const runner=fs.readFileSync(path.join(__dirname,'run-task16-synthetic197-ci.cjs'),'utf8');
 assert.match(runner,/issue400_financial_correction_refund:\[\['issue400_353',1\]\],issue400_funded_correction:\[\['issue400_funded_354',1\]\]/u);
 assert.doesNotMatch(workflow,/name: Check admitted synthetic business path for 354/u);
 assert.deepEqual(gate.commandFor354('issue400_funded_correction','candidate'),['.github/task12-install-295/contract-finance/run-funded-353-ci.sh','candidate','--voucher-354']);
 assert.match(runner,/scope==='issue400_funded_354'\?result\.funded\?\.business==='FUNDED_354_PASSED'&&result\.funded\.ledgerCount===354&&!result\.issue413/u);
 assert.doesNotMatch(workflow,/matrix\.group == 'issue411_third_company_repayment'/u);
 assert.doesNotMatch(workflow,/matrix\.group == 'issue416_his_gap'/u);
 assert.doesNotMatch(workflow,/matrix\.group == 'issue404_reimbursement'/u);
 assert.match(workflow,/-z "\$DYNAMIC_SHARD"/u);
 assert.match(workflow,/gate\.matchesBaseline354\(migrationBaseline\)/u);
 assert.match(workflow,/gate\.commandFor354\(process\.env\.DYNAMIC_GROUP, process\.env\.CI_SOURCE_SHA, process\.env\.DYNAMIC_SHARD\)/u);
 assert.match(workflow,/354 PostgreSQL gate has no admitted complete runner/u);
 assert.match(runner,/issue403_actual_purchase_batch:\[\['issue403_353',3\]\]/u);
 assert.match(runner,/issue404_reimbursement:\[\['issue404_353',3\],\['issue426_a01_353',2\]\]/u);
 assert.match(runner,/issue405_other_project_payment:\[\['issue405_353',1\]\]/u);assert.match(runner,/issue411_third_company_repayment:\[\['issue411_353',2\]\]/u);
 assert.match(runner,/issue416_his_gap:\[\['issue416_his_353',3\]\]/u);
 assert.match(runner,/issue413_construction_paid:\[\['issue413_353',2\]\]/u);
 assert.match(runner,/issue414_construction_deduction:\[\['issue414_353',1\]\]/u);
 for(const [group,scope,count] of [['issue416_takeover_handover','issue416_handover_353',1],['issue420_approval_center','issue420_353',3],['issue421_signed_settlement_ledger','issue421_353',6],['issue421b_four_ledger','issue421b_353',5],['issue422_archives','issue422_353',4]]){
  assert.ok(gate.commandFor354(group,'a'.repeat(40)));assert.ok(runner.includes(`${group}:[['${scope}',${count}]]`));
 }
 const all418=require('../../../.github/task12-install-295/contract-finance/issue-ordered/profiles.cjs').issueOrderedScopes353.filter(s=>s.startsWith('issue418_'));
 assert.equal(all418.length,7);assert.ok(gate.commandFor354('issue418_operating_dedup','a'.repeat(40)));
 for(const scope of all418)assert.ok(runner.includes(`['${scope}',${profileFor(scope).titles.length}]`));
 assert.match(runner,/result\.issue413\?\.scope===scope/u);
 assert.match(runner,/result\.issue413\.tests===count/u);
 assert.match(runner,/PASSED_SYNTHETIC_354_ONLY/u);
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

test('354 expense dispatch requires app, valid, recovery where applicable and original historical negatives',()=>{
 const fs=require('node:fs'),path=require('node:path');
 const workflow=fs.readFileSync(path.resolve(__dirname,'../../../.github/workflows/ci.yml'),'utf8');
 const runner=fs.readFileSync(path.join(__dirname,'run-task16-synthetic197-ci.cjs'),'utf8');
 const adjacent=fs.readFileSync(path.resolve(__dirname,'../../../.github/task12-install-295/contract-finance/run-contract-adjacent-ci.sh'),'utf8');
 assert.match(runner,/project_expense_receipt:\[\['expense_receipt_app',1\],\['expense_receipt',0\]\]/u);
 assert.doesNotMatch(workflow,/matrix\.group == 'project_expense_receipt'/u);
 for(const lane of ['execution','finance']) {
  assert.ok(runner.includes(`project_expense_${lane}:[['expense_${lane}_app',1],['expense_${lane}',0],['expense_${lane}_recovery',1]]`));
  assert.ok(!workflow.includes(`matrix.group == 'project_expense_${lane}'`));
  assert.ok(adjacent.includes(`$2 == expense-${lane}`));
 }
 const expense=fs.readFileSync(path.resolve(__dirname,'../../../.github/task12-install-295/contract-finance/run-expense.sh'),'utf8');
 assert.match(expense,/modes=\(app valid negative\)/u);
 assert.match(expense,/modes\+=\(recovery\)/u);
 assert.match(expense,/installer="\$material\/installer-historical[.]cjs"/u);
 assert.match(adjacent,/\$3 == --historical-negative-prefix-354/u);
 assert.match(runner,/scope\.replace\(\/_recovery\$\/u,'_app'\)/u);
 assert.match(runner,/count===0\?!result\.issue413/u);
});

test('354 issue417 retains the original race with only the exact migration count extended',()=>{
 const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{execFileSync}=require('node:child_process'),{createHash}=require('node:crypto');
 const plan=path.resolve(__dirname,'../../../.github/task12-install-295/contract-finance');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jg-issue417-354-'));
 const file=path.join(dir,'historical-expense-335-race.cjs');
 fs.copyFileSync(path.join(plan,'historical-expense-335-race.cjs'),file);
 for(const n of [349,350,352,353])execFileSync('git',['apply','--unidiff-zero',path.join(plan,`expense-witness/issue417-race-${n}.patch`)],{cwd:dir});
 const original=fs.readFileSync(file,'utf8');
 assert.equal(createHash('sha256').update(original).digest('hex'),'134dda7757179187cc25c9c0a6cf51ecdcef38affbdb1b2377c4b6db7cee1d0d');
 const anchor='[335, 346, 349, 350, 352, 353]';assert.equal(original.split(anchor).length,2);
 const candidate=original.replace(anchor,'[335, 346, 349, 350, 352, 353, 354]');
 assert.equal(createHash('sha256').update(candidate).digest('hex'),'735304b49843fcd0b41e1ce5a8e15b037a7f5e20d1f07118b36946645bbcb2ae');
});

test('354 fund execution dispatch requires its full isolated v7 scope',()=>{
 const fs=require('node:fs'),path=require('node:path');
 const workflow=fs.readFileSync(path.resolve(__dirname,'../../../.github/workflows/ci.yml'),'utf8');
 const runner=fs.readFileSync(path.join(__dirname,'run-task16-synthetic197-ci.cjs'),'utf8');
 const isolated=fs.readFileSync(path.join(__dirname,'task16-isolated-cutover.cjs'),'utf8');
 const baseline=fs.readFileSync(path.join(__dirname,'task16-backup-acl-baseline.cjs'),'utf8');
 assert.match(runner,/fund_execution_v7:\[\['fund_execution_v7_354',26\]\]/u);
 assert.match(runner,/result\.issue413\?\.scope===scope\.replace\(\/_recovery\$\/u,'_app'\)&&result\.issue413\.tests===count&&result\.issue413\.status==='PASSED_SYNTHETIC_354_ONLY'/u);
 assert.match(isolated,/syntheticScope==='fund_execution_v7_354'\?resource\.runSyntheticFundV7\(baseline,identity\)/u);
 assert.match(baseline,/checks\.assertOrderedFundV7Result\(beforeLog,afterLog,report,child\)/u);
 assert.doesNotMatch(workflow,/name: Check admitted synthetic business path for 354/u);
 assert.match(workflow,/gate\.commandFor354\(process\.env\.DYNAMIC_GROUP, process\.env\.CI_SOURCE_SHA, process\.env\.DYNAMIC_SHARD\)/u);
 assert.deepEqual(gate.commandFor354('fund_execution_v7','candidate'),['.github/task12-install-295/contract-finance/run-contract-adjacent-ci.sh','candidate','v7','--voucher-354']);
 assert.deepEqual(gate.commandFor353('fund_execution_v7','candidate'),old.commandFor352('fund_execution_v7','candidate').map(x=>x==='--company-history-352'?'--payment-refund-353':x));
});
