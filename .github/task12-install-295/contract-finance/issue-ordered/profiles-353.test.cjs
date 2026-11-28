'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {profileFor,issueOrderedScopes352,issueOrderedScopes353}=require('./profiles.cjs');
const root=path.resolve(__dirname,'../../../..');
const candidate=execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim();
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const scopes=[...issueOrderedScopes353,'issue434_353','issue435_353'];
test('353 ordered scopes preserve all 352 business titles, fixtures and role contracts',()=>{
 assert.equal(issueOrderedScopes353.length,issueOrderedScopes352.length);
 for(const scope of scopes){
  const next=profileFor(scope),old=profileFor(scope.replace(/_353$/u,'_352'));
  assert.deepEqual(next.titles,old.titles,scope);
  for(const field of ['file','orderedDatabaseKey','databaseUrlKey','enableKey','requiresOperatingLedgerWriteSecret','enableSettledReturn','fixtureGenerator','stage']) assert.deepEqual(next[field],old[field],scope+' '+field);
  if(scope!=='issue400_353') for(const field of ['sourceDigest','fixtureDigest']) assert.equal(next[field],old[field],scope+' '+field);
  if(scope!=='issue400_353' && old.fixtureDigest && !old.fixtureGenerator)
   assert.equal(next.fixturePatch,old.fixturePatch??scope.replace(/_353$/u,'_352')+'.fixture.patch',scope+' fixturePatch');
  assert.equal(next.requiredMigrationCount,353,scope);
  assert.equal(next.requiredTerminalMigration,'20261129022000_payment_refund_effective_execution',scope);
  assert.equal(next.requiredTerminalMigrationSha256,'e56d7eca798345e8eae4b05a888b370e4b050389177d52b27aec64d5ce7d564a',scope);
 }
 assert.throws(()=>profileFor('issue400_354'));
});
test('353 fixtures reproduce all pinned source and generated hashes',()=>{
 for(const scope of scopes){
  const p=profileFor(scope), source=path.join(root,'services/api',p.file);
  assert.equal(hash(fs.readFileSync(source)),p.sourceDigest,scope+' source');
  if(!p.fixtureDigest)continue;
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jg353-ordered-host-')),out=path.join(dir,'fixture.ts');
  try {
   if(p.fixtureGenerator) execFileSync('python3',[path.join(__dirname,'../forward-352/build-435-fixture.py'),candidate,out,p.fixtureGenerator],{cwd:root,stdio:'pipe'});
   else {fs.copyFileSync(source,out);execFileSync('git',['apply','--unidiff-zero',path.join(__dirname,p.fixturePatch??scope+'.fixture.patch')],{cwd:dir,stdio:'pipe'});}
   assert.equal(hash(fs.readFileSync(out)),p.fixtureDigest,scope+' fixture');
  } finally {if(fs.existsSync(out))fs.unlinkSync(out);fs.rmdirSync(dir);}
 }
});
