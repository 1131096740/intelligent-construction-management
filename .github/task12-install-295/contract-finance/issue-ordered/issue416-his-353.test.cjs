'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
const plan=__dirname,root=path.resolve(plan,'../../../..'),{profileFor}=require('./profiles.cjs');
test('353 history gap fixture retains 352 proof and requires the exact new terminal',()=>{
 const old=profileFor('issue416_his_352'),next=profileFor('issue416_his_353'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'jg416-353-fixture-'));
 fs.copyFileSync(path.join(root,'services/api',next.file),path.join(tmp,'fixture.ts'));
 execFileSync('git',['apply','--unidiff-zero',path.join(plan,next.fixturePatch)],{cwd:tmp});
 const fixture=fs.readFileSync(path.join(tmp,'fixture.ts'),'utf8');
 assert.equal(crypto.createHash('sha256').update(fixture).digest('hex'),next.fixtureDigest);
 assert.match(fixture,/count\(\*\) = 353/);assert.match(fixture,/count\(\*\) FILTER \(WHERE finished_at IS NULL OR rolled_back_at IS NOT NULL\) = 0/);
 for(const name of ['20261129003000_historical_signed_settlement_continuation','20261129015000_expense_public_cash_operating_source','20261129018000_reimbursement_exact_cash_cost_links','20261129019000_signed_settlement_exact_operating_cost','20261129021000_company_history_expense','20261129022000_payment_refund_effective_execution'])assert.ok(fixture.includes(name),name);
 assert.ok(fixture.includes(next.requiredTerminalMigrationSha256));assert.deepEqual(next.titles,old.titles);assert.equal(next.sourceDigest,old.sourceDigest);
 const tampered=fixture.replace('count(*) = 353','count(*) = 352');assert.notEqual(crypto.createHash('sha256').update(tampered).digest('hex'),next.fixtureDigest);
});
