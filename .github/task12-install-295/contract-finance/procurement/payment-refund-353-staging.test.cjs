'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');
const staged=process.env.JG_PROCUREMENT_353_STAGED_INSTALLER;
const installer=staged?readFileSync(staged,'utf8'):'';
const line=installer.split('\n').find(s=>s.includes('release.procurementScope || procurementLane'));
test('procurement HBA admits only the selected original role',{skip:!staged},()=>{
 assert.ok(line);
 const template='`'+line+'`';
 const run=lane=>vm.runInNewContext(template,{release:{},procurementLane:lane,database:'synthetic',ordinaryApprovalRelease:{},purpose:null,exactMultiWitness295:{},restore:false});
 assert.match(run('general16'),/hostssl synthetic general_procurement_runtime /u);
 assert.doesNotMatch(run('general16'),/hostssl synthetic project_business_scope_runtime /u);
 assert.match(run('project11'),/hostssl synthetic project_business_scope_runtime /u);
 assert.doesNotMatch(run('project11'),/hostssl synthetic general_procurement_runtime /u);
 assert.doesNotMatch(run(undefined),/hostssl synthetic (?:general_procurement_runtime|project_business_scope_runtime) /u);
});
test('353 wrapper preserves original lane and wraps the original business callback',{skip:!staged},()=>{
 assert.match(installer,/readForward320\([\s\S]*source\.migrationCount\)/u);
 assert.match(installer,/payment353-qualification\.cjs'\)\.qualify\(\{context,receipt,consume:\(\)=>consume\(context\)/u);
 assert.match(installer,/exactMultiWitness295,false,material,undefined,lane\)/u);
});
