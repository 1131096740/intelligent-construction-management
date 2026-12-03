'use strict';
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {createRequire} = require('node:module');
// SHA-256 of each exact candidate ledger prefix, 292 through 354.
const prefixes = Object.freeze({
  "292": "be7c5c2aac64871642b3f374057cca28f0328ec9d6fb4b7d8d1b18e93313a926",
  "293": "6f21c19176ef88e617957c91735c56ce2509e6ffb7da9f9d224a8f05b48fba0a",
  "294": "4dc42d8cf1e83c5269969cc05377829df7b1ea4f3f53104d375f470d91797e4b",
  "295": "69ad4e0eca59c8d7a7344f6a2f4d65fff13f47732eeaab8ad532108534aad872",
  "296": "e3021add6633a996da40455e6b8200472c29c4c3eeea0493843ff03693f53978",
  "297": "f54252bc611bdd0a3f0e89a173f91fba11dc7ba3becc60274aa3708c158e0fd6",
  "298": "d45753b29591476246be03d9a9f081e71c78eca901b1805a72e01762f7c6057e",
  "299": "7757df8a00435d949172ea0b2e2535c9bdac90950306a52dbe167ea41b6ec830",
  "300": "997747223c39e955ebdb031aaab234b892afaf64b380180e93d6877ca5f1af78",
  "301": "81e7a6283c8bb28db59910dd3b6b3e9c16d370055cb2f755afe31b5bc831008b",
  "302": "5901cb1d7dc240bb9267655a7ce3e82879b5a73df979edcf4ad1fc0c8dfbae7e",
  "303": "88d565a835fcbb4aef6c2e32daedd6fe01cec9c0da65268d9b79cbac4b455d0d",
  "304": "02a4a2c832ed234b3f884da5c6d0010f69e9b87a63538c2993734f03f6321aed",
  "305": "f31d6d723e30ae50fc71a6becc262318f54899b5741b3e975448db9a93115fcd",
  "306": "acab3cd1cc02bd5a5b9aee76b969e1376974dca9292c52f48173888e7442557f",
  "307": "1de92cd99c4b77eb2c94b6e3ff5f24f767e24cfe1d9be8dd155fc34220f2dbfa",
  "308": "fa1d3f7ecaf8aa5ea13fa2efa9b6eb1e4f622604e01604f8e074dfe32d1ce2c2",
  "309": "645586fa1b62c9ee229f63417e28ab3cc0c5750ebae08d8bf6ecfc3acd819bb3",
  "310": "f35f2553a04f0725d19c7e7887b2237c51845d3e42e0e8e4ce3d8c162dc0a9f3",
  "311": "eb95e600f790bb9e8512a0dd62dff2bef994949f3a5e7d0c5bd1716b15fcbb4d",
  "312": "96964063bdc32ddb128c4b97513d52bf42ff06da0dc92cd9c94670c56230d809",
  "313": "bd1ed54fd4c63b3af53c56b71fe384a0257c1bbad35988a57f833d32d6012dff",
  "314": "35dedb5c321955027df75fc6504048ab4c14369f9875b8bff05eebcc67439e16",
  "315": "1bf0c871f0a8d7bd92dd6bcdf6d04f5879b1b0fb77b927aa406b2c6220410524",
  "316": "795dda96dde1211ca1e2a10867a9c44e5e86664f816e2d56afae0bd0b24f9591",
  "317": "fd6e1cf070ae0aa3cc4748ac626d3915cdf7a7c8741777b7935a741a5191b6a7",
  "318": "7201c8deafdb7d1921a24e0967ddad0d838cbf5b1162309b3b5998362f756aae",
  "319": "a5ec53fc1eae0c3a031a8e767073bfdbed1f01f92156b2dd311d3a4cb6115fc5",
  "320": "ab2def3fe7c099bf2b334a4f0e6094f37eff83ad6eeeb528dcbe74f17f82467f",
  "321": "97b5adef30ee50fffa685e8907c0733c925472e62770bc56ccbae51b06a52069",
  "322": "2596ba56915d323946e00bbaec3aa879ec0462494e83fde900bd061bb000c3c1",
  "323": "ff3fd6189ca82f5a8db1e532046997a5c30935017b6d052c81da160437bc2e9a",
  "324": "11cda463507f23ba27e8e3700df9c87ca9c5c6b7dba46b129dbdc876af8eccf4",
  "325": "6399828b343007e24b8ba12976d4c0a1ba3993ec45b647fa10ff7f2d4a885f12",
  "326": "404ccf0ad32fb5edcf65784001212e642b812c008fbab5e735a103e26db8408d",
  "327": "099dda325389d4700d6e8b5e14d06fef1bd231d15a454082ee867db61cf49415",
  "328": "3ab45178236d33bfb4c50507aa89c4fe17257f2967cbde64924926be0a0c7a71",
  "329": "877ddd2a879920423ea6e6208316d8a64e8d5ccef8d6512bbf7f1dcf64c300b3",
  "330": "4d145dcec37df3eec13b953dc4056249ad3077f11f550b5fd14b5c476db2b7d3",
  "331": "1390c14bb5f819324ea4555ad0aea7e2afd41b850a7800c2f305ea29325e9f7c",
  "332": "e58b8d0c3950f7a044505568356988161b7e35460782fe077f12ca38ed6dc03c",
  "333": "067f5cdf1eaf25d1d7dc8cab821c47be5fe322674d1d4a7fa4c4448e6f78f062",
  "334": "12402c75d945db9814fbbd057d3c32a50737c3ec4b0515874a6753847782a3f3",
  "335": "f4051290a3445d7dda6c94c393a18b478fb908f588bbd2c3467f1e7da7852257",
  "336": "6d7672c80f24d0aebc8a5562efe05bde8047496667727d1fadd557ee2890e571",
  "337": "fd3ff2c649be5efe1ad46de769636a4867098145edef639e873f28dad93b63fc",
  "338": "ee5a0f5093308c53d66a9268cde433276b372ec0eeb6ef32796fae94650365e8",
  "339": "b1ad088f90eda165d981812124d3fa671b43ffc37867aaaa269d9a6705917f52",
  "340": "e4589205504b1c35d93e9a3121c957ddd7fa57f627475c7b98ed4e8264b31065",
  "341": "d4e91958755171b0353f92bfbca170966cde315a3b78f4446828594023a726f1",
  "342": "4b71407bfbf4b07527f7bdfa65b42323aab6f6e1d9b6983e9c1d0f416de366ac",
  "343": "e50b737a89b63502a660fded4e7fc0051d5c2fadbfa85b0cf6f54a92bfd76195",
  "344": "50d25b4760b98ff6d9a03e30a74d92bb293104a4726df63a65798d0cb426e36f",
  "345": "ceea140e74647b2da6956a4f81ca279f1e26f29a1f86dd2d1a806d80fa4036de",
  "346": "3dd5acb04b5bb8ad82065f1945e50c5e504864bdac01f5f6ede31df4139f9590",
  "347": "aae29c4a83574963c38541450980be883c034c0b52c5195d37ecc1aa27eb9e2f",
  "348": "1f2830b8eb0a7fc8602cae08f566d721820e417f942c2b2188e46872df8af488",
  "349": "1d7f4269a8e33bb3b0e11d3b43067d52f5e145d3eb31667fca59eb81f6431910",
  "350": "87ead1aaa9c239624a918af1ef59f76a431219324925c36894ae683c94623ae3",
  "351": "4fd903d53df4674a0097c050b45b479b462f91a5d56b06658bef75b56956cdfb",
  "352": "6f9118bbab40a4688aa034981b49b1c3e2d8e2cae1a3b04be97bc6ac2435d785",
  "353": "53b53a59bc6945f0df68d0f133c1a234e0f28d8b32be84ce9c6bd1eacd2127a1",
  "354": "7f191c0f77efffbb3da84b0ecc8d9bc92a55141b17a7ff947ff590a9050354d0"
});
function assertPrefix(count, rows) {
  assert.ok(Object.hasOwn(prefixes,count), 'VOUCHER_354_PREFIX_COUNT');
  assert.equal(rows.length,count,'VOUCHER_354_PREFIX_LENGTH');
  assert.equal(createHash('sha256').update(JSON.stringify(rows)).digest('hex'),prefixes[count],'VOUCHER_354_PREFIX_DIGEST');
}
function assertDigest(count, digest) {
  assert.ok(Object.hasOwn(prefixes,count),'VOUCHER_354_PREFIX_COUNT');
  assert.equal(digest,prefixes[count],'VOUCHER_354_PREFIX_DIGEST');
}
const mode='voucher-354',count=354;
const installerSha256='5055a132d601b2dbfcf7c90a62676e77d5aa1678b029349d9d19d6bd0ab274f1';
const task398VoucherInstallerSha256='9e0701d851ea99ce2c5782bbb8b74348fa9cfbda25bffd56638a2e2b66ab6b8a';
const grantsSha256='76755070eb7cfdcca7eccb8f4595a3185bb703eb8d0cdea2dce79a9261b83a6f';
const terminal=Object.freeze({name:'20261130010000_registered_payment_voucher_runtime_v2',
  sha256:'24615e2c2acffd6366455770bea7aef89d9ecbb505b7ef3d2fd00b78b95183e3',finished:true,rolledBack:false});
function assertSource(source,sha) {
  assert.match(sha,/^[a-f0-9]{40}$/u,'VOUCHER_354_SOURCE');
  assert.equal(source.mode,mode,'VOUCHER_354_MODE');
  assert.equal(source.sourceSha,sha,'VOUCHER_354_SOURCE');
  assert.match(source.sourceTree,/^[a-f0-9]{40}$/u,'VOUCHER_354_TREE');
  assert.equal(source.migrationCount,count,'VOUCHER_354_COUNT');
  assert.equal(source.ledgerSha256,prefixes[count],'VOUCHER_354_LEDGER');
  assert.equal(source.verifiedUnchangedPrefixCount,203,'VOUCHER_354_HISTORICAL_PREFIX');
  assert.equal(source.historicalBaseCommit,'37da07d23d38f55ab7395d0ca7667cba4fa7524d','VOUCHER_354_HISTORICAL_SOURCE');
  assert.equal(source.historicalBaseLedgerSha256,'c04b6e42e85d05c541085b39707c69c180098138978723da479d0e7e1c2fd520','VOUCHER_354_HISTORICAL_LEDGER');
  assert.ok(Array.isArray(source.ledger),'VOUCHER_354_LEDGER');
  for(let size=292;size<=count;size++) assertPrefix(size,source.ledger.slice(0,size));
  assert.deepEqual(source.ledger.at(-1),terminal,'VOUCHER_354_TERMINAL');
  assert.deepEqual(source.predecessor,{migrationCount:295,ledgerSha256:prefixes[295],tails:source.ledger.slice(292,295)},'VOUCHER_354_PREDECESSOR');
  for(const n of [330,331,332,333,334,346,349,350,352,353])
    assert.deepEqual(source['predecessor'+n],{migrationCount:n,ledgerSha256:prefixes[n]},'VOUCHER_354_PREDECESSOR_'+n);
  assert.deepEqual(source.tails,source.ledger.slice(295),'VOUCHER_354_TAILS');
}
// Source admission only: this does not issue an installation or business receipt.
function assertInstallerInputs(historical,product,seal,source,sha) {
  assertSource(source,sha);
  assert.match(seal,/^[a-f0-9]{64}$/u,'VOUCHER_354_SEAL');
  const read=root=>fs.readdirSync(path.join(root,'migrations')).sort().filter(name=>name!=='migration_lock.toml').map(name=>{
    assert.match(name,/^\d{14}_[a-z0-9_]+$/u,'VOUCHER_354_MIGRATION_NAME');
    const dir=path.join(root,'migrations',name);
    assert.deepEqual(fs.readdirSync(dir),['migration.sql'],'VOUCHER_354_MIGRATION_DIRECTORY');
    return {name,sha256:createHash('sha256').update(fs.readFileSync(path.join(dir,'migration.sql'))).digest('hex'),finished:true,rolledBack:false};
  });
  const historicalLedger=read(historical),ledger=read(product);
  assert.equal(historicalLedger.length,263,'VOUCHER_354_HISTORICAL_COUNT');
  assert.deepEqual(ledger,source.ledger,'VOUCHER_354_PRODUCT_LEDGER');
  assert.deepEqual(historicalLedger.slice(0,203),ledger.slice(0,203),'VOUCHER_354_HISTORICAL_PREFIX');
  const schemaSha256=createHash('sha256').update(fs.readFileSync(path.join(historical,'schema.prisma'))).digest('hex');
  const moduleHash=root=>createHash('sha256').update(fs.readFileSync(path.join(root,'task16-current259-profile.cjs'))).digest('hex');
  assert.equal(moduleHash(historical),'c10759d10886cfa8d7067d6bdefc98365e8e2e99876966762c34c320a1bdecbe','VOUCHER_354_HISTORICAL_PROFILE_SOURCE');
  assert.equal(moduleHash(product),'183720184c5ca124fdca5d7a4ffd9ba5cb205336079bb04c5e34c73188dbe8ab','VOUCHER_354_CANDIDATE_PROFILE_SOURCE');
  const migrations=items=>items.map(({name,sha256})=>({path:`services/api/prisma/migrations/${name}/migration.sql`,sha256}));
  const historicalProfile=createRequire(path.join(historical,'schema.prisma'))('./task16-current259-profile.cjs')
    .qualifyCurrent259Source({candidateSha:sha,sealSha256:seal,schemaSha256,migrations:migrations(historicalLedger)});
  assert.equal(historicalProfile.profile,'TASK12_ARCHIVE263_SOURCE_V1','VOUCHER_354_HISTORICAL_PROFILE');
  const candidateModule=createRequire(path.join(product,'schema.prisma'))('./task16-current259-profile.cjs');
  const candidateProfile=candidateModule.qualifyCurrent259Source({candidateSha:sha,sealSha256:seal,schemaSha256,migrations:migrations(ledger.slice(0,262))});
  assert.equal(candidateProfile.profile,candidateModule.CANDIDATE_PROFILE,'VOUCHER_354_CANDIDATE_PROFILE');
  return Object.freeze({historicalProfile,candidateProfile,executionAllowed:false});
}
function loadArchiveProtocol(runRoot,historical,product,profile) {
  const api=path.join(runRoot,'archive-protocol','services','api');
  const prisma=path.join(api,'prisma');
  const schema=path.join(product,'schema.prisma'), migrations=path.join(product,'migrations');
  fs.cpSync(path.join(runRoot,'prefixes',String(profile.ledger.length)),prisma,{recursive:true});
  fs.cpSync(product,prisma,{recursive:true,filter:file=>file!==schema && file!==migrations});
  fs.copyFileSync(schema,path.join(prisma,'prepared','task16','candidate354-schema.prisma'));
  const rewrite='20261111082000_contract_direct_outside_operating_reference_clock_v2';
  fs.copyFileSync(path.join(historical,'migrations',rewrite,'migration.sql'),path.join(prisma,'prepared','task16',rewrite+'.preimage.sql'));
  const recipe='src/contract/contract-direct-pending-recipe.ts';
  fs.mkdirSync(path.dirname(path.join(api,recipe)),{recursive:true});
  fs.copyFileSync(path.join(product,'..',recipe),path.join(api,recipe));
  return createRequire(path.join(prisma,'schema.prisma'))('./task16-current259-archive-install.cjs');
}
function assertInstallation(receipt,source) {
  assertSource(source,source.sourceSha);
  assert.equal(receipt.sourceSha,source.sourceSha,'VOUCHER_354_RECEIPT_SOURCE');
  const forward=(n,start)=>({count:n,ledgerSha256:prefixes[n],sameIdentity:true,sourceTree:source.sourceTree,
    tails:source.ledger.slice(start,n).map(({name,sha256})=>({name,sha256}))});
  assert.deepEqual(receipt.companyHistoryForward,forward(352,350),'VOUCHER_354_COMPANY_HISTORY');
  assert.deepEqual(receipt.paymentRefundForward,forward(353,352),'VOUCHER_354_REFUND');
  assert.deepEqual(receipt.voucher354Forward,forward(354,353),'VOUCHER_354_FORWARD');
  assert.equal(receipt.paymentRefundRestrictedGrants,grantsSha256,'VOUCHER_354_REFUND_GRANTS');
  for(const key of ['companyReturnBranchPreserved','paymentRefundGuardsAfterBusiness','paymentRefundRoleRemoved',
    'voucher354CashPreserved','voucher354B7AfterBusiness','signedSettlementCatalogAfterBusiness'])
    assert.equal(receipt[key],true,'VOUCHER_354_'+key);
  assert.ok(receipt.combinedAfterBusiness?.count===354 && receipt.combinedAfterBusiness.ledgerSha256===prefixes[354] &&
    receipt.combinedAfterBusiness.sameIdentity===true && receipt.combinedAfterBusiness.exactB7===true &&
    receipt.business==='CALLBACK_COMPLETED','VOUCHER_354_POST_BUSINESS');
  assert.equal(receipt.cleanup,'POSTMASTER_STOPPED_TMPFS_REMOVED_BY_CONTAINER_EXIT','VOUCHER_354_CLEANUP');
}
function assertRuntimeBaseline({loadManifest,deriveMigrationBaseline,DEFAULT_MANIFEST_PATH}) {
  const tuple=row=>[row.expectedDirectoryCount,row.terminalMigration,row.terminalMigrationChecksum];
  const expected=[count,terminal.name,terminal.sha256];
  assert.deepEqual(tuple(loadManifest(DEFAULT_MANIFEST_PATH).migrationBaseline),expected,'VOUCHER_354_MANIFEST');
  assert.deepEqual(tuple(deriveMigrationBaseline()),expected,'VOUCHER_354_RUNTIME');
}
module.exports = {prefixes,assertPrefix,assertDigest,mode,count,terminal,ledgerSha256:prefixes[count],installerSha256,task398VoucherInstallerSha256,grantsSha256,assertSource,assertInstallerInputs,loadArchiveProtocol,assertInstallation,assertRuntimeBaseline};
