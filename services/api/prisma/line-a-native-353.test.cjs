'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const root=path.resolve(__dirname,'../../..');
const entry=path.join(__dirname,'run-line-a-353-local.cjs');
const sha='a'.repeat(40);
function run(args=[],extra={}){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jg432-seam-'));
 for(const [name,body] of Object.entries({git:`#!/bin/sh\nif [ "$1" = status ]; then [ -z "$JG432_DIRTY" ] || printf '%s\\n' ' M synthetic'; else printf '%s\\n' '${sha}'; fi\n`,docker:`#!/bin/sh\nprintf '%s\\n' '"unix:///fixture"'\n`,bash:'#!/bin/sh\nprintf "%s\\n" "$@" > "$JG432_TEST_CAPTURE"\nexit "${JG432_TEST_STATUS:-0}"\n'})){
  const file=path.join(dir,name);fs.writeFileSync(file,body,{mode:0o700});
 }
 const capture=path.join(dir,'capture');
 const result=spawnSync(process.execPath,[entry,...args],{cwd:root,encoding:'utf8',env:{PATH:dir,NODE_ENV:'test',JG432_TEST_CAPTURE:capture,...extra}});
 return {status:result.status,stderr:result.stderr,stdout:result.stdout,args:fs.existsSync(capture)?fs.readFileSync(capture,'utf8').trim().split('\n'):[]};
}
test('default dispatches exact candidate to full 353 original line A',()=>{
 const x=run();assert.equal(x.status,0,x.stderr);assert.deepEqual(x.args,[path.join(root,'.github/task12-install-295/contract-finance/run-contract-adjacent-ci.sh'),sha,'line-a','--payment-refund-353']);
});
test('rejects production, remote Docker, host-only and propagates failure',()=>{
 for(const x of [run([],{NODE_ENV:'production'}),run([],{DOCKER_HOST:'tcp://example.invalid:2375'}),run([],{JG432_DIRTY:'1'}),run(['--host-only'])]){assert.notEqual(x.status,0);assert.deepEqual(x.args,[]);}
 assert.equal(run([],{JG432_TEST_STATUS:'7'}).status,7);
 assert.equal(run([],{LINE_A_REQUIRE_FULL_LEDGER:'1'}).status,0);
});
test('candidate and diagnose commands retain their legacy entry',()=>{
 const s=require('../../../package.json').scripts;
 assert.match(s['verify:line-a-real-db:candidate:local'],/run-line-a-real-db-local\.cjs/);
 assert.match(s['verify:line-a-real-db:diagnose-gate:local'],/run-line-a-real-db-local\.cjs --diagnose-archive-gate/);
});

test('full-ledger request cannot silently enter any legacy mode',()=>{
 for(const [args,extra] of [
  [['--migrate-only'],{}], [['--diagnose-archive-gate'],{}],
  [[],{LINE_A_SKIP_CANDIDATE:'20261119004200'}], [[],{LINE_A_KEEP:'1'}],
 ]){
  const result=run(args,{LINE_A_REQUIRE_FULL_LEDGER:'1',...extra});
  assert.notEqual(result.status,0);assert.match(result.stderr,/LINE_A_FULL_LEDGER_INCOMPATIBLE_WITH_LEGACY/);assert.deepEqual(result.args,[]);
 }
});
