'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const script=path.join(__dirname,'run-contract-adjacent-ci.sh');
const text=fs.readFileSync(script,'utf8');
const boundary='if [[ $issue_lane == false && ${2:-} == issue* ]]; then';
assert.equal(text.split(boundary).length,2);
const prelude=text.split(boundary)[0]+`\nprintf '%s\\n' "\${signed_issue_scopes[@]}"\n`;
const {issueOrderedScopes353}=require('./issue-ordered/profiles.cjs');
function dispatch(lane,...extra){return spawnSync('bash',['-c',prelude,script,'a'.repeat(40),lane,'--payment-refund-353',...extra],{encoding:'utf8'});}
function scopes(result){assert.equal(result.status,0,result.stderr);return result.stdout.trim().split('\n');}
test('353 routes every ordered issue without changing scope',()=>{
 for(const lane of [...issueOrderedScopes353,'issue434_353','issue435_353','issue426_company_refund_353','issue426_company_refund_diagnostic_353','issue426_legacy_projection_353']) assert.deepEqual(scopes(dispatch(lane)),[lane]);
});
test('353 matrices preserve all original titles through ordered profile scope lists',()=>{
 assert.deepEqual(scopes(dispatch('issue-matrix-353')),issueOrderedScopes353);
 assert.deepEqual(scopes(dispatch('issue404_matrix_353')),['issue404_353','issue426_a01_353']);
 assert.deepEqual(scopes(dispatch('issue418-operating')),issueOrderedScopes353.filter(s=>s.startsWith('issue418_')));
 assert.deepEqual(scopes(dispatch('issue404_matrix_353','--host-only')),['issue404_353','issue426_a01_353']);
});
test('unadapted ordinary, unknown, historical and invalid argument lanes are rejected',()=>{
 for(const lane of ['issue404_matrix_352','issue400_352','issue999_353','toString']) assert.equal(dispatch(lane).status,64,lane);
 assert.equal(dispatch('issue400_353','--unexpected').status,64);
 assert.equal(dispatch('issue400_353','--host-only','extra').status,64);
});

test('real line-a dispatch passes original scope for 353 and 352',()=>{
 const marker='case "$lane" in\n  line-a)';
 const pos=text.indexOf(marker); assert.ok(pos>=0);
 const end=text.indexOf('    ;;',pos); assert.ok(end>pos);
 const lineCase=text.slice(pos+marker.indexOf('line-a)'),end+6);
 const invoke=(mode,p353,c352,body=lineCase)=>spawnSync('bash',['-c',`set -u; lane=line-a; plan=plan; work=work; sha=sha; payment_353=${p353}; company_352=${c352}; signed_350=false; bash(){ printf '%s\\n' "$@"; }; case "$lane" in ${body} esac`,script,'sha','line-a',mode],{encoding:'utf8'});
 for(const [mode,p,c] of [['--payment-refund-353','true','false'],['--company-history-352','false','true'],['--historical-settlement-334','false','false']]){
   const result=invoke(mode,p,c); assert.equal(result.status,0,result.stderr);
   assert.match(result.stdout,/original/);
 }
 const oldCase=lineCase.replace(' || $payment_353 == true','');
 const previous=invoke('--payment-refund-353','true','false',oldCase); assert.equal(previous.status,0); assert.doesNotMatch(previous.stdout,/original/);
 const legacy=invoke('--current-320','false','false'); assert.equal(legacy.status,0,legacy.stderr); assert.doesNotMatch(legacy.stdout,/original/);
});
