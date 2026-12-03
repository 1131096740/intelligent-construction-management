'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');
const {randomBytes}=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {withCombinedVoucher354}=require('./installer.cjs');
const profile=require('./voucher-354-profile.cjs');
const {assertPrivateAcl}=require('./named295-tail.cjs');
const {qualify}=require('./named353-qualification.cjs');
const {consume}=require('./named-business.cjs');
const source=require('./contract-finance-source.json');
const admission=require('./candidate-admission.json');
const workspace='/qualification/workspace';
const mode=process.argv[2];
const receipt={schemaVersion:1,purpose:'NAMED_POL113_POL114_EXACT_354',mode,
  candidateSha:admission.candidateSha,sourceSha:source.sourceSha,business:'NOT_ENTERED',stages:[]};

async function business(context) {
  const jsonSql=async text=>JSON.parse((await context.sql(text)).stdout);
  await assertPrivateAcl(jsonSql);
  const grantBytes=fs.readFileSync(workspace+'/services/api/prisma/payment-financial-runtime-grants.sql');
  await qualify({context,receipt,grantBytes,expectedHash:profile.grantsSha256,voucher:true,consume:async()=>{
    if(mode==='pol113')return consume(context,receipt,mode,{});
    const settlement=randomBytes(32).toString('hex'),change=randomBytes(32).toString('hex');
    await context.fixtureRoles.create('signed-settlement',settlement);
    try {
      await context.fixtureRoles.create('named-signed-change',change);
      try {
        return await consume(context,receipt,mode,{JG_SIGNED_SETTLEMENT_FIXTURE_PASSWORD:settlement,
          JG_NAMED_SIGNED_CHANGE_FIXTURE_PASSWORD:change});
      } finally {await context.fixtureRoles.drop('named-signed-change');}
    } finally {await context.fixtureRoles.drop('signed-settlement');}
  }});
  await assertPrivateAcl(jsonSql);
  receipt.named354PrivateAcl=true;
  assert.equal(receipt.refund353GrantsRestored,true);
  assert.equal(receipt.refund353GuardsPreserved,true);
  receipt.paymentRefundRestrictedGrants=profile.grantsSha256;
  receipt.paymentRefundRoleRemoved=true;
  receipt.paymentRefundGuardsAfterBusiness=true;
}

async function main() {
  assert.ok(process.argv.length===3&&['pol113','pol114'].includes(mode));
  assert.equal(admission.candidateSha,process.env.JG_NAMED_CANDIDATE_SHA);
  profile.assertSource(source,admission.candidateSha);
  const proof=spawnSync('sha256sum',['-c','--quiet','/qualification/workspace.sha256'],{
    cwd:workspace,encoding:'utf8',timeout:60_000,maxBuffer:1024*1024});
  assert.equal(proof.status,0,'POL113_POL114_EXACT_WORKSPACE');
  receipt.workspaceBytesVerified=true;
  await withCombinedVoucher354(receipt,business,{...source,migrations:workspace+'/services/api/prisma/migrations'});
  profile.assertInstallation(receipt,source);
  receipt.status='POL113_POL114_NAMED_EXACT_354_PASSED';
}
main().catch(error=>{
  const code=error.code??error.message;
  receipt.status='STOPPED';
  receipt.failure={stage:receipt.stages.at(-1)??'INPUTS',
    code:typeof code==='string'&&/^[A-Z0-9_]+$/u.test(code)?code:'POL113_POL114_NAMED_FAILURE',
    sqlstate:error.sqlstate,prismaCode:error.prismaCode,exit:error.exit};
  process.exitCode=1;
}).finally(()=>process.stdout.write(JSON.stringify(receipt)+'\n'));
