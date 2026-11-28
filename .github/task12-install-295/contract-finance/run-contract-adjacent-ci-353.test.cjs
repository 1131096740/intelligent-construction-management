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
 for(const lane of ['template','settlement','draft','issue404_matrix_352','issue400_352','issue999_353','toString']) assert.equal(dispatch(lane).status,64,lane);
 assert.equal(dispatch('issue400_353','--unexpected').status,64);
 assert.equal(dispatch('issue400_353','--host-only','extra').status,64);
});
