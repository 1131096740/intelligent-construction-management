'use strict';
const {test}=require('node:test'), assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFileSync}=require('node:child_process'),{createHash}=require('node:crypto');
const plan=__dirname,root=path.resolve(plan,'../../..');
test('353 draft retains the original 352 fixture apart from its exact migration gate',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jg-contract353-')),name='settlement-draft-lifecycle-concurrency.spec.ts',file=path.join(dir,name);
 fs.copyFileSync(path.join(root,'.github/task12-install-289/fixtures',name),file);
 for(const v of [346,349,350,352])execFileSync('git',['apply','--unidiff-zero',path.join(plan,`contract-adjacent-draft-${v}.fixture.patch`)],{cwd:dir});
 const old=fs.readFileSync(file,'utf8');execFileSync('git',['apply','--unidiff-zero',path.join(plan,'contract-adjacent-draft-353.fixture.patch')],{cwd:dir});
 const current=fs.readFileSync(file,'utf8');
 assert.equal(current,old.replace('Draft 352 runner','Draft 353 runner').replace('EXPECTED_MIGRATION_COUNT !== 352','EXPECTED_MIGRATION_COUNT !== 353').replace('完整 352 个迁移','完整 353 个迁移'));
 assert.equal(createHash('sha256').update(current).digest('hex'),require('./contract-adjacent-profiles.json').draft353FixtureSha256);
});

test('consumer failure stops before settlement results and preserves the recorded first error',()=>{
 const {assertConsumerFinished}=require('./contract-adjacent-consumer-check.cjs');
 const receipt={consumerFailure:{kind:'CONSUMER_SETUP_OR_PROCESS_FAILURE',code:'FIRST_BUSINESS_FAILURE'},postBusinessChecks:[{label:'guards',status:'failed'}],cleanup:'POSTMASTER_STOPPED_TMPFS_REMOVED_BY_CONTAINER_EXIT'};
 assert.throws(()=>assertConsumerFinished(receipt),/CONTRACT_ADJACENT_353_CONSUMER_FAILED/);
 assert.equal(receipt.consumerFailure.code,'FIRST_BUSINESS_FAILURE');
 assert.equal(receipt.postBusinessChecks[0].status,'failed');
 assert.equal(receipt.cleanup,'POSTMASTER_STOPPED_TMPFS_REMOVED_BY_CONTAINER_EXIT');
 assert.doesNotThrow(()=>assertConsumerFinished({}));
});

test('354 draft retains the fixed 353 fixture except its migration-count gate',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jg-contract354-')),name='settlement-draft-lifecycle-concurrency.spec.ts',file=path.join(dir,name);
 fs.copyFileSync(path.join(root,'.github/task12-install-289/fixtures',name),file);
 for(const v of [346,349,350,352,353])execFileSync('git',['apply','--unidiff-zero',path.join(plan,`contract-adjacent-draft-${v}.fixture.patch`)],{cwd:dir});
 const original=fs.readFileSync(file,'utf8');
 assert.equal(createHash('sha256').update(original).digest('hex'),require('./contract-adjacent-profiles.json').draft353FixtureSha256);
 const candidate=original.replace('Draft 353 runner','Draft 354 runner').replace('EXPECTED_MIGRATION_COUNT !== 353','EXPECTED_MIGRATION_COUNT !== 354').replace('完整 353 个迁移','完整 354 个迁移');
 assert.equal(createHash('sha256').update(candidate).digest('hex'),'d6365909b89e7f8c759a232b3eb8e1c15c5cf1a001cec1eeaf5d3f4567d00079');
});
