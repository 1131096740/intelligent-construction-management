#!/usr/bin/env node
'use strict';

const {spawnSync}=require('node:child_process');
const path=require('node:path');
const root=path.resolve(__dirname,'../../..');
const legacy=path.join(__dirname,'run-line-a-real-db-local.cjs');
const native=path.join(root,'.github/task12-install-295/contract-finance/run-contract-adjacent-ci.sh');
const args=process.argv.slice(2);
function fail(code){process.stderr.write(code+'\n');process.exitCode=1;}
function run(bin,argv,options={}){return spawnSync(bin,argv,{cwd:root,env:process.env,encoding:'utf8',...options});}
function main(){
 if(args.some(arg=>!['--migrate-only','--diagnose-archive-gate'].includes(arg))) return fail('LINE_A_UNSUPPORTED_ARGUMENT');
 const legacyMode=Boolean(args.length || process.env.LINE_A_SKIP_CANDIDATE || process.env.LINE_A_KEEP === '1');
 if(legacyMode && process.env.LINE_A_REQUIRE_FULL_LEDGER === '1')return fail('LINE_A_FULL_LEDGER_INCOMPATIBLE_WITH_LEGACY');
 if(legacyMode){
  process.stdout.write('LINE_A_EXPLICIT_LEGACY_CANDIDATE_MODE\n');
  const env={...process.env,LINE_A_SKIP_CANDIDATE:process.env.LINE_A_SKIP_CANDIDATE||'20261119004200'};
  const result=run(process.execPath,[legacy,...args],{env,stdio:'inherit'});
  process.exitCode=result.status??1;return;
 }
 if(String(process.env.NODE_ENV??'').toLowerCase()==='production')return fail('LINE_A_PRODUCTION_FORBIDDEN');
 const host=process.env.DOCKER_HOST;
 if(host && !host.startsWith('unix://'))return fail('LINE_A_LOCAL_DOCKER_REQUIRED');
 if(!host){
  const context=run('docker',['context','inspect','--format','{{json .Endpoints.docker.Host}}']);
  if(context.status!==0||context.error)return fail('LINE_A_DOCKER_CONTEXT_UNAVAILABLE');
  let endpoint;try{endpoint=JSON.parse(context.stdout.trim());}catch{return fail('LINE_A_DOCKER_CONTEXT_INVALID');}
  if(typeof endpoint!=='string'||!endpoint.startsWith('unix://'))return fail('LINE_A_LOCAL_DOCKER_REQUIRED');
 }
 const head=run('git',['rev-parse','HEAD']);const sha=head.stdout?.trim();
 if(head.status!==0||!/^[a-f0-9]{40}$/u.test(sha??''))return fail('LINE_A_CANDIDATE_SHA_INVALID');
 const status=run('git',['status','--porcelain=v1','--untracked-files=all']);
 if(status.status!==0||status.error)return fail('LINE_A_WORKTREE_STATUS_UNAVAILABLE');
 if(status.stdout.trim())return fail('LINE_A_NATIVE_REQUIRES_CLEAN_WORKTREE');
 process.stdout.write('LINE_A_NATIVE_353_FULL_LEDGER\n');
 const result=run('bash',[native,sha,'line-a','--payment-refund-353'],{stdio:'inherit'});
 process.exitCode=result.status??1;
}
main();
