"use strict";
// Four finite technical windows for the owned F0 fixture. No session/business authority.
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const {isDeepStrictEqual:equal,types}=require('node:util');
const controls=require('./local-staged-migration-controls.cjs');
const technicalProfiles=require('./local-staged-technical-profile-policy.cjs');
const WINDOWS=[213,215,218,221],FULL='a7bfb8e31e3fecbee311c69c4d00225d749c3966e7d8878cf76348509d4b45b5';
const CANDIDATE259='8a3de82b700e039c38accb9e56d015dde8f285fc63476f22ccf2a955b6faa8b1',CANDIDATE354='7f191c0f77efffbb3da84b0ecc8d9bc92a55141b17a7ff947ff590a9050354d0',CANDIDATE356='4d8932d7a51f2ef8d5b28e00b8a8cca8fc2716c1979522804bd0b5a044c92eab',CANDIDATE358='8aca86639d93a2650f6e241212bfa7b0bcb6aafbd4dde102b324417bba25816d',CANDIDATE359='1aa6b442954c61dde24b8e0eaafdf6fabe4568b636970900f917225cea260442',CANDIDATE360='5b915616e597c05914b4b9de3de7d6aaa27c7611ce93ddd5f593ca362a9d0810',CANDIDATE361='71cd77be6456d4b6474896dd0d00b82361bb979c06a2bec6b7ba5a2db6cd706a',CANDIDATE362='bb69d72f7f965d37899a881ff1d58ce369f9e64e12cf8e93164a5965c1227146',CANDIDATE363='0457fe3c8961ac8cb83591ce19086c6cb1bb2ce4869828bf7e087b6d67b13509',CANDIDATE364='753fe6ea1a6463b7ce02a0e6e463a16a314c64bfb50c7b7435a44b3aaf9b0e4b',CANDIDATE365='3274a00861e5f11c577f257da3b0ba46feca0fa3f23a55e90fc9db08f1faef74',CANDIDATE366='2a8c362a06197c44e9cedc0ca57ff4c6f810b484915460df814e1f8e616ff32f',CANDIDATE367='0dc2ec0f383579822fd1bf993e7b9b699e560f3e989d579f46fe8a861712566a',CANDIDATE368='7239e5ddb5505b2b906b7028e773c9391214cf62ff82ca47d44e9d517dc7e4e2',CANDIDATE369='53c7b0c1f7e90602175e67f6b2ab1434f449e95173a6271a85d5c938030c4fe8',CANDIDATE370='6a207cccb000501e9da9e5608b74f341de9fd23f68dfe7d6d4f3b87c6fad4224',CANDIDATE371='d99433f75844c8eb5292a33d4f212f43ad1837228ca863807f86da00dae7ec99',CANDIDATE372='4794c343ae3621af3fec5c8472dd6d0c6e83991150f5614cfbbaf42256d19b3e',CANDIDATE373='1ac32f28e1eb1b66b80fe320c8824efdf3b2f9b8107bc683218e2d73c179f778',CANDIDATE374='c5d5003e16146f7cfed175d6e6dcbc94d10b9b80b6fd8240d95ef73d326dac50',CANDIDATE375='bfa8de4f9eeeeceebda4bf58b14746ca947476e34002985869deec3ebf19d658',CANDIDATE376='c7c4ce71c5a44714af483c5905f8854655e4265513a4fa33577dafb8a4b01257',CANDIDATE377='c5b780a123c19ab234c3c73d7946e7ef88a57cf2b829e94caec7b736414c9cd6',CANDIDATE378='5d92cffaf1e4e3d5f8a454e3abadbd7cc7052418943cb9443acd239210ced1b3',CANDIDATE379='7feeed064775fe6b7b360206957b2719e0f036acc4dbe575ba9262193172e82e',CANDIDATE380='40b283a6e310808fd897971457540789bdf891affdd8db40cad6ed9a6c495ebf',CANDIDATE381='6bf40d80909837084a95b91803c4c37f74bdf5f11b6d7f6b1b79bc5e9403080b',CANDIDATE382='773326664f7ed8a2e82d84da794d39e33e2779d3d6d8830ace579ad1ad4e4600',CANDIDATE383='9db912ad4a50d6623baf03ab7cde5b8fe2d558eccbb8ad5a05bd3299449e4c04',CANDIDATE384='5f73d1b963e72e01e93e57085f81c5a0bdcd050905733dda8244fbe3f32caae1',CANDIDATE385='df23ee132990531b4543a95db71463294fce488c70a10efecadb8b469df113ce',CANDIDATE386='44bcf3a07a29aeee984927d95e7aa9541a609650d9aa51ff9cc448e71cf5a343',CANDIDATE387='c3b95e3c2017abe99c90ef7947ddb99d24925c690cb4e9ec5d96e5c75c17f247',CANDIDATE388='3e8890ea281799aa299163e9bca2623d627520f4280a78771ce12e7cc752174d',CANDIDATE389='361412f1af084d740ff4a21e00bf0f8173ed601c9f05ea4d1a4ceab1165e4937',CANDIDATE390='01724429bd43ac9d1e3d2225ba71db08a2736eaf32df3f8b27308a9c27703747',CANDIDATE391='17728da72c36e12cc8a2f92ad06c5f5b68da1e921cfaa860cbb4894bf0bfa997';
const CANDIDATE262='deb0e2d8005baf35fbac8109f252c412a9594e3ab7764e67900cef83d6eac947';
const hash=x=>createHash('sha256').update(x).digest('hex'),quote=x=>"'"+x.replaceAll("'","''")+"'";
const validationReasons=new WeakMap();
const need=x=>{if(!x)throw new Error('LOCAL_MIGRATION_TAIL_QUALIFICATION');};
const oid=x=>typeof x==='string'&&/^[1-9][0-9]{0,9}$/u.test(x)&&BigInt(x)<=0xffffffffn;
const txid=x=>typeof x==='string'&&/^[1-9][0-9]{0,19}$/u.test(x)&&BigInt(x)<=0xffffffffffffffffn;
const digest=x=>typeof x==='string'&&/^[a-f0-9]{64}$/u.test(x);
function frozen(value){
 if(value===null||['string','number','boolean'].includes(typeof value))return value;
 need(value&&typeof value==='object'&&!types.isProxy(value));const ds=Object.getOwnPropertyDescriptors(value);
 need(Reflect.ownKeys(ds).every(k=>typeof k==='string'&&Object.hasOwn(ds[k],'value')));
 if(Array.isArray(value))return Object.freeze(Array.from({length:value.length},(_,i)=>{need(ds[i]);return frozen(ds[i].value);}));
 need(Object.getPrototypeOf(value)===Object.prototype);return Object.freeze(Object.fromEntries(Object.keys(ds).map(k=>[k,frozen(ds[k].value)])));
}
const keys=(x,wanted)=>need(equal(Object.keys(x).sort(),wanted.slice().sort()));
const MATRIX_SHA='6d0a300adf93f237fbe87454b74aaca5d701494d7bf978d9c7102ef0684bb3fd',POST213_SHA='0080a3d2f5321b9a89772bad7ecff244b6653c612a406ab4538f27372725937c';
function verifyMaterials(){
 need(hash(fs.readFileSync(path.join(__dirname,'local-staged-tail-qualification.json')))===MATRIX_SHA&&
  hash(fs.readFileSync(path.join(__dirname,'local-staged-tail-post213.sql')))===POST213_SHA);
}
verifyMaterials();
const matrix=JSON.parse(fs.readFileSync(path.join(__dirname,'local-staged-tail-qualification.json'),'utf8'));
const BINDINGS=[
 [205,'jg_contract_direct_pending_binding_v1',1],
 [206,'jg_contract_direct_review_retention_binding_v1',213],
 [207,'jg_contract_direct_archive_binding_v1',213],
 [209,'jg_contract_direct_archive_retention_binding_v1',213],
 [214,'jg_contract_direct_archive_dispatch_binding_v1',214],
 [215,'jg_contract_upward_pending_create_binding_v1',216],
 [217,'jg_contract_direct_archive_completion_binding_v1',217],
 [218,'jg_contract_upward_pending_save_binding_v1',219],
 [220,'jg_contract_direct_archive_intent_binding_v1',null],
 [220,'jg_contract_direct_archive_intent_v1',null],
 [220,'jg_contract_direct_archive_intent_use_v1',null],
 [221,'jg_contract_direct_archive_generation_v1',null]
];
function context(input){
 verifyMaterials();const v=frozen(input);keys(v,['plan','setup','migrations']);controls.checkSetup(v.setup,v.plan);
 need(v.plan.actorOid==='10'&&Array.isArray(v.migrations)&&v.migrations.length>=259);
 // The staged grant controls are sealed to the first 259 migrations. The
 // parent runner still verifies the complete current ledger after deployment.
 const qualifiedMigrations=Object.freeze(v.migrations.slice(0,259));
 const ledger=qualifiedMigrations.map((r,i)=>{keys(r,['name','sha256']);need(/^\d{14}_[a-z0-9_]+$/u.test(r.name)&&digest(r.sha256)&&(!i||v.migrations[i-1].name<r.name));return {...r,finished:true,rolledBack:false};});
 const sourceSha256=hash(JSON.stringify(ledger));
 if(sourceSha256!==FULL){
  const fullLedger=v.migrations.map(r=>({...r,finished:true,rolledBack:false}));
  const fullHash=hash(JSON.stringify(fullLedger));
  const admitted=Object.hasOwn(v.plan,'technicalProfile')
   ? fullLedger.length===262&&fullHash===CANDIDATE262
   : (fullLedger.length===354&&fullHash===CANDIDATE354)||(fullLedger.length===356&&fullHash===CANDIDATE356&&hash(JSON.stringify(fullLedger.slice(0,354)))===CANDIDATE354)||(fullLedger.length===358&&fullHash===CANDIDATE358&&hash(JSON.stringify(fullLedger.slice(0,356)))===CANDIDATE356&&hash(JSON.stringify(fullLedger.slice(0,354)))===CANDIDATE354)||(fullLedger.length===359&&fullHash===CANDIDATE359&&hash(JSON.stringify(fullLedger.slice(0,358)))===CANDIDATE358&&hash(JSON.stringify(fullLedger.slice(0,356)))===CANDIDATE356&&hash(JSON.stringify(fullLedger.slice(0,354)))===CANDIDATE354)||(fullLedger.length===360&&fullHash===CANDIDATE360&&hash(JSON.stringify(fullLedger.slice(0,359)))===CANDIDATE359&&hash(JSON.stringify(fullLedger.slice(0,358)))===CANDIDATE358&&hash(JSON.stringify(fullLedger.slice(0,356)))===CANDIDATE356&&hash(JSON.stringify(fullLedger.slice(0,354)))===CANDIDATE354)||(fullLedger.length===361&&fullHash===CANDIDATE361&&hash(JSON.stringify(fullLedger.slice(0,360)))===CANDIDATE360&&hash(JSON.stringify(fullLedger.slice(0,359)))===CANDIDATE359&&hash(JSON.stringify(fullLedger.slice(0,358)))===CANDIDATE358&&hash(JSON.stringify(fullLedger.slice(0,356)))===CANDIDATE356&&hash(JSON.stringify(fullLedger.slice(0,354)))===CANDIDATE354)||(fullLedger.length===362&&fullHash===CANDIDATE362&&hash(JSON.stringify(fullLedger.slice(0,361)))===CANDIDATE361&&hash(JSON.stringify(fullLedger.slice(0,360)))===CANDIDATE360&&hash(JSON.stringify(fullLedger.slice(0,359)))===CANDIDATE359&&hash(JSON.stringify(fullLedger.slice(0,358)))===CANDIDATE358&&hash(JSON.stringify(fullLedger.slice(0,356)))===CANDIDATE356&&hash(JSON.stringify(fullLedger.slice(0,354)))===CANDIDATE354)||(fullLedger.length===363&&fullHash===CANDIDATE363&&hash(JSON.stringify(fullLedger.slice(0,362)))===CANDIDATE362&&hash(JSON.stringify(fullLedger.slice(0,361)))===CANDIDATE361&&hash(JSON.stringify(fullLedger.slice(0,360)))===CANDIDATE360&&hash(JSON.stringify(fullLedger.slice(0,359)))===CANDIDATE359&&hash(JSON.stringify(fullLedger.slice(0,358)))===CANDIDATE358&&hash(JSON.stringify(fullLedger.slice(0,356)))===CANDIDATE356&&hash(JSON.stringify(fullLedger.slice(0,354)))===CANDIDATE354)||(fullLedger.length===364&&fullHash===CANDIDATE364&&hash(JSON.stringify(fullLedger.slice(0,363)))===CANDIDATE363&&hash(JSON.stringify(fullLedger.slice(0,362)))===CANDIDATE362&&hash(JSON.stringify(fullLedger.slice(0,361)))===CANDIDATE361&&hash(JSON.stringify(fullLedger.slice(0,360)))===CANDIDATE360&&hash(JSON.stringify(fullLedger.slice(0,359)))===CANDIDATE359&&hash(JSON.stringify(fullLedger.slice(0,358)))===CANDIDATE358&&hash(JSON.stringify(fullLedger.slice(0,356)))===CANDIDATE356&&hash(JSON.stringify(fullLedger.slice(0,354)))===CANDIDATE354)||(fullLedger.length===365&&fullHash===CANDIDATE365&&hash(JSON.stringify(fullLedger.slice(0,364)))===CANDIDATE364&&hash(JSON.stringify(fullLedger.slice(0,363)))===CANDIDATE363&&hash(JSON.stringify(fullLedger.slice(0,362)))===CANDIDATE362&&hash(JSON.stringify(fullLedger.slice(0,361)))===CANDIDATE361&&hash(JSON.stringify(fullLedger.slice(0,360)))===CANDIDATE360&&hash(JSON.stringify(fullLedger.slice(0,359)))===CANDIDATE359&&hash(JSON.stringify(fullLedger.slice(0,358)))===CANDIDATE358&&hash(JSON.stringify(fullLedger.slice(0,356)))===CANDIDATE356&&hash(JSON.stringify(fullLedger.slice(0,354)))===CANDIDATE354)||(fullLedger.length===366&&fullHash===CANDIDATE366&&hash(JSON.stringify(fullLedger.slice(0,365)))===CANDIDATE365&&hash(JSON.stringify(fullLedger.slice(0,364)))===CANDIDATE364&&hash(JSON.stringify(fullLedger.slice(0,363)))===CANDIDATE363&&hash(JSON.stringify(fullLedger.slice(0,362)))===CANDIDATE362&&hash(JSON.stringify(fullLedger.slice(0,361)))===CANDIDATE361&&hash(JSON.stringify(fullLedger.slice(0,360)))===CANDIDATE360&&hash(JSON.stringify(fullLedger.slice(0,359)))===CANDIDATE359&&hash(JSON.stringify(fullLedger.slice(0,358)))===CANDIDATE358&&hash(JSON.stringify(fullLedger.slice(0,356)))===CANDIDATE356&&hash(JSON.stringify(fullLedger.slice(0,354)))===CANDIDATE354)||(fullLedger.length===367&&fullHash===CANDIDATE367&&hash(JSON.stringify(fullLedger.slice(0,366)))===CANDIDATE366&&hash(JSON.stringify(fullLedger.slice(0,365)))===CANDIDATE365&&hash(JSON.stringify(fullLedger.slice(0,364)))===CANDIDATE364&&hash(JSON.stringify(fullLedger.slice(0,363)))===CANDIDATE363&&hash(JSON.stringify(fullLedger.slice(0,362)))===CANDIDATE362&&hash(JSON.stringify(fullLedger.slice(0,361)))===CANDIDATE361&&hash(JSON.stringify(fullLedger.slice(0,360)))===CANDIDATE360&&hash(JSON.stringify(fullLedger.slice(0,359)))===CANDIDATE359&&hash(JSON.stringify(fullLedger.slice(0,358)))===CANDIDATE358&&hash(JSON.stringify(fullLedger.slice(0,356)))===CANDIDATE356&&hash(JSON.stringify(fullLedger.slice(0,354)))===CANDIDATE354)||(fullLedger.length===368&&fullHash===CANDIDATE368&&hash(JSON.stringify(fullLedger.slice(0,367)))===CANDIDATE367&&hash(JSON.stringify(fullLedger.slice(0,366)))===CANDIDATE366&&hash(JSON.stringify(fullLedger.slice(0,365)))===CANDIDATE365&&hash(JSON.stringify(fullLedger.slice(0,364)))===CANDIDATE364&&hash(JSON.stringify(fullLedger.slice(0,363)))===CANDIDATE363&&hash(JSON.stringify(fullLedger.slice(0,362)))===CANDIDATE362&&hash(JSON.stringify(fullLedger.slice(0,361)))===CANDIDATE361&&hash(JSON.stringify(fullLedger.slice(0,360)))===CANDIDATE360&&hash(JSON.stringify(fullLedger.slice(0,359)))===CANDIDATE359&&hash(JSON.stringify(fullLedger.slice(0,358)))===CANDIDATE358&&hash(JSON.stringify(fullLedger.slice(0,356)))===CANDIDATE356&&hash(JSON.stringify(fullLedger.slice(0,354)))===CANDIDATE354)||(fullLedger.length===369&&fullHash===CANDIDATE369&&hash(JSON.stringify(fullLedger.slice(0,368)))===CANDIDATE368&&hash(JSON.stringify(fullLedger.slice(0,367)))===CANDIDATE367&&hash(JSON.stringify(fullLedger.slice(0,366)))===CANDIDATE366&&hash(JSON.stringify(fullLedger.slice(0,365)))===CANDIDATE365&&hash(JSON.stringify(fullLedger.slice(0,364)))===CANDIDATE364&&hash(JSON.stringify(fullLedger.slice(0,363)))===CANDIDATE363&&hash(JSON.stringify(fullLedger.slice(0,362)))===CANDIDATE362&&hash(JSON.stringify(fullLedger.slice(0,361)))===CANDIDATE361&&hash(JSON.stringify(fullLedger.slice(0,360)))===CANDIDATE360&&hash(JSON.stringify(fullLedger.slice(0,359)))===CANDIDATE359&&hash(JSON.stringify(fullLedger.slice(0,358)))===CANDIDATE358&&hash(JSON.stringify(fullLedger.slice(0,356)))===CANDIDATE356&&hash(JSON.stringify(fullLedger.slice(0,354)))===CANDIDATE354)||(fullLedger.length===370&&fullHash===CANDIDATE370&&hash(JSON.stringify(fullLedger.slice(0,369)))===CANDIDATE369&&hash(JSON.stringify(fullLedger.slice(0,368)))===CANDIDATE368&&hash(JSON.stringify(fullLedger.slice(0,367)))===CANDIDATE367&&hash(JSON.stringify(fullLedger.slice(0,366)))===CANDIDATE366&&hash(JSON.stringify(fullLedger.slice(0,365)))===CANDIDATE365&&hash(JSON.stringify(fullLedger.slice(0,364)))===CANDIDATE364&&hash(JSON.stringify(fullLedger.slice(0,363)))===CANDIDATE363&&hash(JSON.stringify(fullLedger.slice(0,362)))===CANDIDATE362&&hash(JSON.stringify(fullLedger.slice(0,361)))===CANDIDATE361&&hash(JSON.stringify(fullLedger.slice(0,360)))===CANDIDATE360&&hash(JSON.stringify(fullLedger.slice(0,359)))===CANDIDATE359&&hash(JSON.stringify(fullLedger.slice(0,358)))===CANDIDATE358&&hash(JSON.stringify(fullLedger.slice(0,356)))===CANDIDATE356&&hash(JSON.stringify(fullLedger.slice(0,354)))===CANDIDATE354)||(fullLedger.length===371&&fullHash===CANDIDATE371&&hash(JSON.stringify(fullLedger.slice(0,370)))===CANDIDATE370&&hash(JSON.stringify(fullLedger.slice(0,369)))===CANDIDATE369&&hash(JSON.stringify(fullLedger.slice(0,368)))===CANDIDATE368&&hash(JSON.stringify(fullLedger.slice(0,367)))===CANDIDATE367&&hash(JSON.stringify(fullLedger.slice(0,366)))===CANDIDATE366&&hash(JSON.stringify(fullLedger.slice(0,365)))===CANDIDATE365&&hash(JSON.stringify(fullLedger.slice(0,364)))===CANDIDATE364&&hash(JSON.stringify(fullLedger.slice(0,363)))===CANDIDATE363&&hash(JSON.stringify(fullLedger.slice(0,362)))===CANDIDATE362&&hash(JSON.stringify(fullLedger.slice(0,361)))===CANDIDATE361&&hash(JSON.stringify(fullLedger.slice(0,360)))===CANDIDATE360&&hash(JSON.stringify(fullLedger.slice(0,359)))===CANDIDATE359&&hash(JSON.stringify(fullLedger.slice(0,358)))===CANDIDATE358&&hash(JSON.stringify(fullLedger.slice(0,356)))===CANDIDATE356&&hash(JSON.stringify(fullLedger.slice(0,354)))===CANDIDATE354)||(fullLedger.length===372&&fullHash===CANDIDATE372&&hash(JSON.stringify(fullLedger.slice(0,371)))===CANDIDATE371&&hash(JSON.stringify(fullLedger.slice(0,370)))===CANDIDATE370&&hash(JSON.stringify(fullLedger.slice(0,369)))===CANDIDATE369&&hash(JSON.stringify(fullLedger.slice(0,368)))===CANDIDATE368&&hash(JSON.stringify(fullLedger.slice(0,367)))===CANDIDATE367&&hash(JSON.stringify(fullLedger.slice(0,366)))===CANDIDATE366&&hash(JSON.stringify(fullLedger.slice(0,365)))===CANDIDATE365&&hash(JSON.stringify(fullLedger.slice(0,364)))===CANDIDATE364&&hash(JSON.stringify(fullLedger.slice(0,363)))===CANDIDATE363&&hash(JSON.stringify(fullLedger.slice(0,362)))===CANDIDATE362&&hash(JSON.stringify(fullLedger.slice(0,361)))===CANDIDATE361&&hash(JSON.stringify(fullLedger.slice(0,360)))===CANDIDATE360&&hash(JSON.stringify(fullLedger.slice(0,359)))===CANDIDATE359&&hash(JSON.stringify(fullLedger.slice(0,358)))===CANDIDATE358&&hash(JSON.stringify(fullLedger.slice(0,356)))===CANDIDATE356&&hash(JSON.stringify(fullLedger.slice(0,354)))===CANDIDATE354)||(fullLedger.length===373&&fullHash===CANDIDATE373&&hash(JSON.stringify(fullLedger.slice(0,372)))===CANDIDATE372&&hash(JSON.stringify(fullLedger.slice(0,371)))===CANDIDATE371&&hash(JSON.stringify(fullLedger.slice(0,370)))===CANDIDATE370&&hash(JSON.stringify(fullLedger.slice(0,369)))===CANDIDATE369&&hash(JSON.stringify(fullLedger.slice(0,368)))===CANDIDATE368&&hash(JSON.stringify(fullLedger.slice(0,367)))===CANDIDATE367&&hash(JSON.stringify(fullLedger.slice(0,366)))===CANDIDATE366&&hash(JSON.stringify(fullLedger.slice(0,365)))===CANDIDATE365&&hash(JSON.stringify(fullLedger.slice(0,364)))===CANDIDATE364&&hash(JSON.stringify(fullLedger.slice(0,363)))===CANDIDATE363&&hash(JSON.stringify(fullLedger.slice(0,362)))===CANDIDATE362&&hash(JSON.stringify(fullLedger.slice(0,361)))===CANDIDATE361&&hash(JSON.stringify(fullLedger.slice(0,360)))===CANDIDATE360&&hash(JSON.stringify(fullLedger.slice(0,359)))===CANDIDATE359&&hash(JSON.stringify(fullLedger.slice(0,358)))===CANDIDATE358&&hash(JSON.stringify(fullLedger.slice(0,356)))===CANDIDATE356&&hash(JSON.stringify(fullLedger.slice(0,354)))===CANDIDATE354)||(fullLedger.length===374&&fullHash===CANDIDATE374&&hash(JSON.stringify(fullLedger.slice(0,373)))===CANDIDATE373&&hash(JSON.stringify(fullLedger.slice(0,372)))===CANDIDATE372&&hash(JSON.stringify(fullLedger.slice(0,371)))===CANDIDATE371&&hash(JSON.stringify(fullLedger.slice(0,370)))===CANDIDATE370&&hash(JSON.stringify(fullLedger.slice(0,369)))===CANDIDATE369&&hash(JSON.stringify(fullLedger.slice(0,368)))===CANDIDATE368&&hash(JSON.stringify(fullLedger.slice(0,367)))===CANDIDATE367&&hash(JSON.stringify(fullLedger.slice(0,366)))===CANDIDATE366&&hash(JSON.stringify(fullLedger.slice(0,365)))===CANDIDATE365&&hash(JSON.stringify(fullLedger.slice(0,364)))===CANDIDATE364&&hash(JSON.stringify(fullLedger.slice(0,363)))===CANDIDATE363&&hash(JSON.stringify(fullLedger.slice(0,362)))===CANDIDATE362&&hash(JSON.stringify(fullLedger.slice(0,361)))===CANDIDATE361&&hash(JSON.stringify(fullLedger.slice(0,360)))===CANDIDATE360&&hash(JSON.stringify(fullLedger.slice(0,359)))===CANDIDATE359&&hash(JSON.stringify(fullLedger.slice(0,358)))===CANDIDATE358&&hash(JSON.stringify(fullLedger.slice(0,356)))===CANDIDATE356&&hash(JSON.stringify(fullLedger.slice(0,354)))===CANDIDATE354)||(fullLedger.length===375&&fullHash===CANDIDATE375&&hash(JSON.stringify(fullLedger.slice(0,374)))===CANDIDATE374&&hash(JSON.stringify(fullLedger.slice(0,373)))===CANDIDATE373&&hash(JSON.stringify(fullLedger.slice(0,372)))===CANDIDATE372&&hash(JSON.stringify(fullLedger.slice(0,371)))===CANDIDATE371&&hash(JSON.stringify(fullLedger.slice(0,370)))===CANDIDATE370&&hash(JSON.stringify(fullLedger.slice(0,369)))===CANDIDATE369&&hash(JSON.stringify(fullLedger.slice(0,368)))===CANDIDATE368&&hash(JSON.stringify(fullLedger.slice(0,367)))===CANDIDATE367&&hash(JSON.stringify(fullLedger.slice(0,366)))===CANDIDATE366&&hash(JSON.stringify(fullLedger.slice(0,365)))===CANDIDATE365&&hash(JSON.stringify(fullLedger.slice(0,364)))===CANDIDATE364&&hash(JSON.stringify(fullLedger.slice(0,363)))===CANDIDATE363&&hash(JSON.stringify(fullLedger.slice(0,362)))===CANDIDATE362&&hash(JSON.stringify(fullLedger.slice(0,361)))===CANDIDATE361&&hash(JSON.stringify(fullLedger.slice(0,360)))===CANDIDATE360&&hash(JSON.stringify(fullLedger.slice(0,359)))===CANDIDATE359&&hash(JSON.stringify(fullLedger.slice(0,358)))===CANDIDATE358&&hash(JSON.stringify(fullLedger.slice(0,356)))===CANDIDATE356&&hash(JSON.stringify(fullLedger.slice(0,354)))===CANDIDATE354)||(fullLedger.length===376&&fullHash===CANDIDATE376&&hash(JSON.stringify(fullLedger.slice(0,375)))===CANDIDATE375&&hash(JSON.stringify(fullLedger.slice(0,374)))===CANDIDATE374&&hash(JSON.stringify(fullLedger.slice(0,373)))===CANDIDATE373&&hash(JSON.stringify(fullLedger.slice(0,372)))===CANDIDATE372&&hash(JSON.stringify(fullLedger.slice(0,371)))===CANDIDATE371&&hash(JSON.stringify(fullLedger.slice(0,370)))===CANDIDATE370&&hash(JSON.stringify(fullLedger.slice(0,369)))===CANDIDATE369&&hash(JSON.stringify(fullLedger.slice(0,368)))===CANDIDATE368&&hash(JSON.stringify(fullLedger.slice(0,367)))===CANDIDATE367&&hash(JSON.stringify(fullLedger.slice(0,366)))===CANDIDATE366&&hash(JSON.stringify(fullLedger.slice(0,365)))===CANDIDATE365&&hash(JSON.stringify(fullLedger.slice(0,364)))===CANDIDATE364&&hash(JSON.stringify(fullLedger.slice(0,363)))===CANDIDATE363&&hash(JSON.stringify(fullLedger.slice(0,362)))===CANDIDATE362&&hash(JSON.stringify(fullLedger.slice(0,361)))===CANDIDATE361&&hash(JSON.stringify(fullLedger.slice(0,360)))===CANDIDATE360&&hash(JSON.stringify(fullLedger.slice(0,359)))===CANDIDATE359&&hash(JSON.stringify(fullLedger.slice(0,358)))===CANDIDATE358&&hash(JSON.stringify(fullLedger.slice(0,356)))===CANDIDATE356&&hash(JSON.stringify(fullLedger.slice(0,354)))===CANDIDATE354)||(fullLedger.length===377&&fullHash===CANDIDATE377&&hash(JSON.stringify(fullLedger.slice(0,376)))===CANDIDATE376&&hash(JSON.stringify(fullLedger.slice(0,375)))===CANDIDATE375&&hash(JSON.stringify(fullLedger.slice(0,374)))===CANDIDATE374&&hash(JSON.stringify(fullLedger.slice(0,373)))===CANDIDATE373&&hash(JSON.stringify(fullLedger.slice(0,372)))===CANDIDATE372&&hash(JSON.stringify(fullLedger.slice(0,371)))===CANDIDATE371&&hash(JSON.stringify(fullLedger.slice(0,370)))===CANDIDATE370&&hash(JSON.stringify(fullLedger.slice(0,369)))===CANDIDATE369&&hash(JSON.stringify(fullLedger.slice(0,368)))===CANDIDATE368&&hash(JSON.stringify(fullLedger.slice(0,367)))===CANDIDATE367&&hash(JSON.stringify(fullLedger.slice(0,366)))===CANDIDATE366&&hash(JSON.stringify(fullLedger.slice(0,365)))===CANDIDATE365&&hash(JSON.stringify(fullLedger.slice(0,364)))===CANDIDATE364&&hash(JSON.stringify(fullLedger.slice(0,363)))===CANDIDATE363&&hash(JSON.stringify(fullLedger.slice(0,362)))===CANDIDATE362&&hash(JSON.stringify(fullLedger.slice(0,361)))===CANDIDATE361&&hash(JSON.stringify(fullLedger.slice(0,360)))===CANDIDATE360&&hash(JSON.stringify(fullLedger.slice(0,359)))===CANDIDATE359&&hash(JSON.stringify(fullLedger.slice(0,358)))===CANDIDATE358&&hash(JSON.stringify(fullLedger.slice(0,356)))===CANDIDATE356&&hash(JSON.stringify(fullLedger.slice(0,354)))===CANDIDATE354)||(fullLedger.length===378&&fullHash===CANDIDATE378&&hash(JSON.stringify(fullLedger.slice(0,377)))===CANDIDATE377&&hash(JSON.stringify(fullLedger.slice(0,376)))===CANDIDATE376&&hash(JSON.stringify(fullLedger.slice(0,375)))===CANDIDATE375&&hash(JSON.stringify(fullLedger.slice(0,374)))===CANDIDATE374&&hash(JSON.stringify(fullLedger.slice(0,373)))===CANDIDATE373&&hash(JSON.stringify(fullLedger.slice(0,372)))===CANDIDATE372&&hash(JSON.stringify(fullLedger.slice(0,371)))===CANDIDATE371&&hash(JSON.stringify(fullLedger.slice(0,370)))===CANDIDATE370&&hash(JSON.stringify(fullLedger.slice(0,369)))===CANDIDATE369&&hash(JSON.stringify(fullLedger.slice(0,368)))===CANDIDATE368&&hash(JSON.stringify(fullLedger.slice(0,367)))===CANDIDATE367&&hash(JSON.stringify(fullLedger.slice(0,366)))===CANDIDATE366&&hash(JSON.stringify(fullLedger.slice(0,365)))===CANDIDATE365&&hash(JSON.stringify(fullLedger.slice(0,364)))===CANDIDATE364&&hash(JSON.stringify(fullLedger.slice(0,363)))===CANDIDATE363&&hash(JSON.stringify(fullLedger.slice(0,362)))===CANDIDATE362&&hash(JSON.stringify(fullLedger.slice(0,361)))===CANDIDATE361&&hash(JSON.stringify(fullLedger.slice(0,360)))===CANDIDATE360&&hash(JSON.stringify(fullLedger.slice(0,359)))===CANDIDATE359&&hash(JSON.stringify(fullLedger.slice(0,358)))===CANDIDATE358&&hash(JSON.stringify(fullLedger.slice(0,356)))===CANDIDATE356&&hash(JSON.stringify(fullLedger.slice(0,354)))===CANDIDATE354)||(fullLedger.length===379&&fullHash===CANDIDATE379&&hash(JSON.stringify(fullLedger.slice(0,378)))===CANDIDATE378&&hash(JSON.stringify(fullLedger.slice(0,377)))===CANDIDATE377&&hash(JSON.stringify(fullLedger.slice(0,376)))===CANDIDATE376&&hash(JSON.stringify(fullLedger.slice(0,375)))===CANDIDATE375&&hash(JSON.stringify(fullLedger.slice(0,374)))===CANDIDATE374&&hash(JSON.stringify(fullLedger.slice(0,373)))===CANDIDATE373&&hash(JSON.stringify(fullLedger.slice(0,372)))===CANDIDATE372&&hash(JSON.stringify(fullLedger.slice(0,371)))===CANDIDATE371&&hash(JSON.stringify(fullLedger.slice(0,370)))===CANDIDATE370&&hash(JSON.stringify(fullLedger.slice(0,369)))===CANDIDATE369&&hash(JSON.stringify(fullLedger.slice(0,368)))===CANDIDATE368&&hash(JSON.stringify(fullLedger.slice(0,367)))===CANDIDATE367&&hash(JSON.stringify(fullLedger.slice(0,366)))===CANDIDATE366&&hash(JSON.stringify(fullLedger.slice(0,365)))===CANDIDATE365&&hash(JSON.stringify(fullLedger.slice(0,364)))===CANDIDATE364&&hash(JSON.stringify(fullLedger.slice(0,363)))===CANDIDATE363&&hash(JSON.stringify(fullLedger.slice(0,362)))===CANDIDATE362&&hash(JSON.stringify(fullLedger.slice(0,361)))===CANDIDATE361&&hash(JSON.stringify(fullLedger.slice(0,360)))===CANDIDATE360&&hash(JSON.stringify(fullLedger.slice(0,359)))===CANDIDATE359&&hash(JSON.stringify(fullLedger.slice(0,358)))===CANDIDATE358&&hash(JSON.stringify(fullLedger.slice(0,356)))===CANDIDATE356&&hash(JSON.stringify(fullLedger.slice(0,354)))===CANDIDATE354)||(fullLedger.length===380&&fullHash===CANDIDATE380&&hash(JSON.stringify(fullLedger.slice(0,379)))===CANDIDATE379&&hash(JSON.stringify(fullLedger.slice(0,378)))===CANDIDATE378&&hash(JSON.stringify(fullLedger.slice(0,377)))===CANDIDATE377&&hash(JSON.stringify(fullLedger.slice(0,376)))===CANDIDATE376&&hash(JSON.stringify(fullLedger.slice(0,375)))===CANDIDATE375&&hash(JSON.stringify(fullLedger.slice(0,374)))===CANDIDATE374&&hash(JSON.stringify(fullLedger.slice(0,373)))===CANDIDATE373&&hash(JSON.stringify(fullLedger.slice(0,372)))===CANDIDATE372&&hash(JSON.stringify(fullLedger.slice(0,371)))===CANDIDATE371&&hash(JSON.stringify(fullLedger.slice(0,370)))===CANDIDATE370&&hash(JSON.stringify(fullLedger.slice(0,369)))===CANDIDATE369&&hash(JSON.stringify(fullLedger.slice(0,368)))===CANDIDATE368&&hash(JSON.stringify(fullLedger.slice(0,367)))===CANDIDATE367&&hash(JSON.stringify(fullLedger.slice(0,366)))===CANDIDATE366&&hash(JSON.stringify(fullLedger.slice(0,365)))===CANDIDATE365&&hash(JSON.stringify(fullLedger.slice(0,364)))===CANDIDATE364&&hash(JSON.stringify(fullLedger.slice(0,363)))===CANDIDATE363&&hash(JSON.stringify(fullLedger.slice(0,362)))===CANDIDATE362&&hash(JSON.stringify(fullLedger.slice(0,361)))===CANDIDATE361&&hash(JSON.stringify(fullLedger.slice(0,360)))===CANDIDATE360&&hash(JSON.stringify(fullLedger.slice(0,359)))===CANDIDATE359&&hash(JSON.stringify(fullLedger.slice(0,358)))===CANDIDATE358&&hash(JSON.stringify(fullLedger.slice(0,356)))===CANDIDATE356&&hash(JSON.stringify(fullLedger.slice(0,354)))===CANDIDATE354)||(fullLedger.length===381&&fullHash===CANDIDATE381&&hash(JSON.stringify(fullLedger.slice(0,380)))===CANDIDATE380&&hash(JSON.stringify(fullLedger.slice(0,379)))===CANDIDATE379&&hash(JSON.stringify(fullLedger.slice(0,378)))===CANDIDATE378&&hash(JSON.stringify(fullLedger.slice(0,377)))===CANDIDATE377&&hash(JSON.stringify(fullLedger.slice(0,376)))===CANDIDATE376&&hash(JSON.stringify(fullLedger.slice(0,375)))===CANDIDATE375&&hash(JSON.stringify(fullLedger.slice(0,374)))===CANDIDATE374&&hash(JSON.stringify(fullLedger.slice(0,373)))===CANDIDATE373&&hash(JSON.stringify(fullLedger.slice(0,372)))===CANDIDATE372&&hash(JSON.stringify(fullLedger.slice(0,371)))===CANDIDATE371&&hash(JSON.stringify(fullLedger.slice(0,370)))===CANDIDATE370&&hash(JSON.stringify(fullLedger.slice(0,369)))===CANDIDATE369&&hash(JSON.stringify(fullLedger.slice(0,368)))===CANDIDATE368&&hash(JSON.stringify(fullLedger.slice(0,367)))===CANDIDATE367&&hash(JSON.stringify(fullLedger.slice(0,366)))===CANDIDATE366&&hash(JSON.stringify(fullLedger.slice(0,365)))===CANDIDATE365&&hash(JSON.stringify(fullLedger.slice(0,364)))===CANDIDATE364&&hash(JSON.stringify(fullLedger.slice(0,363)))===CANDIDATE363&&hash(JSON.stringify(fullLedger.slice(0,362)))===CANDIDATE362&&hash(JSON.stringify(fullLedger.slice(0,361)))===CANDIDATE361&&hash(JSON.stringify(fullLedger.slice(0,360)))===CANDIDATE360&&hash(JSON.stringify(fullLedger.slice(0,359)))===CANDIDATE359&&hash(JSON.stringify(fullLedger.slice(0,358)))===CANDIDATE358&&hash(JSON.stringify(fullLedger.slice(0,356)))===CANDIDATE356&&hash(JSON.stringify(fullLedger.slice(0,354)))===CANDIDATE354)||(fullLedger.length===382&&fullHash===CANDIDATE382&&hash(JSON.stringify(fullLedger.slice(0,381)))===CANDIDATE381&&hash(JSON.stringify(fullLedger.slice(0,380)))===CANDIDATE380&&hash(JSON.stringify(fullLedger.slice(0,379)))===CANDIDATE379&&hash(JSON.stringify(fullLedger.slice(0,378)))===CANDIDATE378&&hash(JSON.stringify(fullLedger.slice(0,377)))===CANDIDATE377&&hash(JSON.stringify(fullLedger.slice(0,376)))===CANDIDATE376&&hash(JSON.stringify(fullLedger.slice(0,375)))===CANDIDATE375&&hash(JSON.stringify(fullLedger.slice(0,374)))===CANDIDATE374&&hash(JSON.stringify(fullLedger.slice(0,373)))===CANDIDATE373&&hash(JSON.stringify(fullLedger.slice(0,372)))===CANDIDATE372&&hash(JSON.stringify(fullLedger.slice(0,371)))===CANDIDATE371&&hash(JSON.stringify(fullLedger.slice(0,370)))===CANDIDATE370&&hash(JSON.stringify(fullLedger.slice(0,369)))===CANDIDATE369&&hash(JSON.stringify(fullLedger.slice(0,368)))===CANDIDATE368&&hash(JSON.stringify(fullLedger.slice(0,367)))===CANDIDATE367&&hash(JSON.stringify(fullLedger.slice(0,366)))===CANDIDATE366&&hash(JSON.stringify(fullLedger.slice(0,365)))===CANDIDATE365&&hash(JSON.stringify(fullLedger.slice(0,364)))===CANDIDATE364&&hash(JSON.stringify(fullLedger.slice(0,363)))===CANDIDATE363&&hash(JSON.stringify(fullLedger.slice(0,362)))===CANDIDATE362&&hash(JSON.stringify(fullLedger.slice(0,361)))===CANDIDATE361&&hash(JSON.stringify(fullLedger.slice(0,360)))===CANDIDATE360&&hash(JSON.stringify(fullLedger.slice(0,359)))===CANDIDATE359&&hash(JSON.stringify(fullLedger.slice(0,358)))===CANDIDATE358&&hash(JSON.stringify(fullLedger.slice(0,356)))===CANDIDATE356&&hash(JSON.stringify(fullLedger.slice(0,354)))===CANDIDATE354)||(fullLedger.length===383&&fullHash===CANDIDATE383&&hash(JSON.stringify(fullLedger.slice(0,382)))===CANDIDATE382&&hash(JSON.stringify(fullLedger.slice(0,381)))===CANDIDATE381&&hash(JSON.stringify(fullLedger.slice(0,380)))===CANDIDATE380&&hash(JSON.stringify(fullLedger.slice(0,379)))===CANDIDATE379&&hash(JSON.stringify(fullLedger.slice(0,378)))===CANDIDATE378&&hash(JSON.stringify(fullLedger.slice(0,377)))===CANDIDATE377&&hash(JSON.stringify(fullLedger.slice(0,376)))===CANDIDATE376&&hash(JSON.stringify(fullLedger.slice(0,375)))===CANDIDATE375&&hash(JSON.stringify(fullLedger.slice(0,374)))===CANDIDATE374&&hash(JSON.stringify(fullLedger.slice(0,373)))===CANDIDATE373&&hash(JSON.stringify(fullLedger.slice(0,372)))===CANDIDATE372&&hash(JSON.stringify(fullLedger.slice(0,371)))===CANDIDATE371&&hash(JSON.stringify(fullLedger.slice(0,370)))===CANDIDATE370&&hash(JSON.stringify(fullLedger.slice(0,369)))===CANDIDATE369&&hash(JSON.stringify(fullLedger.slice(0,368)))===CANDIDATE368&&hash(JSON.stringify(fullLedger.slice(0,367)))===CANDIDATE367&&hash(JSON.stringify(fullLedger.slice(0,366)))===CANDIDATE366&&hash(JSON.stringify(fullLedger.slice(0,365)))===CANDIDATE365&&hash(JSON.stringify(fullLedger.slice(0,364)))===CANDIDATE364&&hash(JSON.stringify(fullLedger.slice(0,363)))===CANDIDATE363&&hash(JSON.stringify(fullLedger.slice(0,362)))===CANDIDATE362&&hash(JSON.stringify(fullLedger.slice(0,361)))===CANDIDATE361&&hash(JSON.stringify(fullLedger.slice(0,360)))===CANDIDATE360&&hash(JSON.stringify(fullLedger.slice(0,359)))===CANDIDATE359&&hash(JSON.stringify(fullLedger.slice(0,358)))===CANDIDATE358&&hash(JSON.stringify(fullLedger.slice(0,356)))===CANDIDATE356&&hash(JSON.stringify(fullLedger.slice(0,354)))===CANDIDATE354)||(fullLedger.length===384&&fullHash===CANDIDATE384&&hash(JSON.stringify(fullLedger.slice(0,383)))===CANDIDATE383&&hash(JSON.stringify(fullLedger.slice(0,382)))===CANDIDATE382&&hash(JSON.stringify(fullLedger.slice(0,381)))===CANDIDATE381&&hash(JSON.stringify(fullLedger.slice(0,380)))===CANDIDATE380&&hash(JSON.stringify(fullLedger.slice(0,379)))===CANDIDATE379&&hash(JSON.stringify(fullLedger.slice(0,378)))===CANDIDATE378&&hash(JSON.stringify(fullLedger.slice(0,377)))===CANDIDATE377&&hash(JSON.stringify(fullLedger.slice(0,376)))===CANDIDATE376&&hash(JSON.stringify(fullLedger.slice(0,375)))===CANDIDATE375&&hash(JSON.stringify(fullLedger.slice(0,374)))===CANDIDATE374&&hash(JSON.stringify(fullLedger.slice(0,373)))===CANDIDATE373&&hash(JSON.stringify(fullLedger.slice(0,372)))===CANDIDATE372&&hash(JSON.stringify(fullLedger.slice(0,371)))===CANDIDATE371&&hash(JSON.stringify(fullLedger.slice(0,370)))===CANDIDATE370&&hash(JSON.stringify(fullLedger.slice(0,369)))===CANDIDATE369&&hash(JSON.stringify(fullLedger.slice(0,368)))===CANDIDATE368&&hash(JSON.stringify(fullLedger.slice(0,367)))===CANDIDATE367&&hash(JSON.stringify(fullLedger.slice(0,366)))===CANDIDATE366&&hash(JSON.stringify(fullLedger.slice(0,365)))===CANDIDATE365&&hash(JSON.stringify(fullLedger.slice(0,364)))===CANDIDATE364&&hash(JSON.stringify(fullLedger.slice(0,363)))===CANDIDATE363&&hash(JSON.stringify(fullLedger.slice(0,362)))===CANDIDATE362&&hash(JSON.stringify(fullLedger.slice(0,361)))===CANDIDATE361&&hash(JSON.stringify(fullLedger.slice(0,360)))===CANDIDATE360&&hash(JSON.stringify(fullLedger.slice(0,359)))===CANDIDATE359&&hash(JSON.stringify(fullLedger.slice(0,358)))===CANDIDATE358&&hash(JSON.stringify(fullLedger.slice(0,356)))===CANDIDATE356&&hash(JSON.stringify(fullLedger.slice(0,354)))===CANDIDATE354)||(fullLedger.length===385&&fullHash===CANDIDATE385&&hash(JSON.stringify(fullLedger.slice(0,384)))===CANDIDATE384&&hash(JSON.stringify(fullLedger.slice(0,383)))===CANDIDATE383&&hash(JSON.stringify(fullLedger.slice(0,382)))===CANDIDATE382&&hash(JSON.stringify(fullLedger.slice(0,381)))===CANDIDATE381&&hash(JSON.stringify(fullLedger.slice(0,380)))===CANDIDATE380&&hash(JSON.stringify(fullLedger.slice(0,379)))===CANDIDATE379&&hash(JSON.stringify(fullLedger.slice(0,378)))===CANDIDATE378&&hash(JSON.stringify(fullLedger.slice(0,377)))===CANDIDATE377&&hash(JSON.stringify(fullLedger.slice(0,376)))===CANDIDATE376&&hash(JSON.stringify(fullLedger.slice(0,375)))===CANDIDATE375&&hash(JSON.stringify(fullLedger.slice(0,374)))===CANDIDATE374&&hash(JSON.stringify(fullLedger.slice(0,373)))===CANDIDATE373&&hash(JSON.stringify(fullLedger.slice(0,372)))===CANDIDATE372&&hash(JSON.stringify(fullLedger.slice(0,371)))===CANDIDATE371&&hash(JSON.stringify(fullLedger.slice(0,370)))===CANDIDATE370&&hash(JSON.stringify(fullLedger.slice(0,369)))===CANDIDATE369&&hash(JSON.stringify(fullLedger.slice(0,368)))===CANDIDATE368&&hash(JSON.stringify(fullLedger.slice(0,367)))===CANDIDATE367&&hash(JSON.stringify(fullLedger.slice(0,366)))===CANDIDATE366&&hash(JSON.stringify(fullLedger.slice(0,365)))===CANDIDATE365&&hash(JSON.stringify(fullLedger.slice(0,364)))===CANDIDATE364&&hash(JSON.stringify(fullLedger.slice(0,363)))===CANDIDATE363&&hash(JSON.stringify(fullLedger.slice(0,362)))===CANDIDATE362&&hash(JSON.stringify(fullLedger.slice(0,361)))===CANDIDATE361&&hash(JSON.stringify(fullLedger.slice(0,360)))===CANDIDATE360&&hash(JSON.stringify(fullLedger.slice(0,359)))===CANDIDATE359&&hash(JSON.stringify(fullLedger.slice(0,358)))===CANDIDATE358&&hash(JSON.stringify(fullLedger.slice(0,356)))===CANDIDATE356&&hash(JSON.stringify(fullLedger.slice(0,354)))===CANDIDATE354)||(fullLedger.length===386&&fullHash===CANDIDATE386&&hash(JSON.stringify(fullLedger.slice(0,385)))===CANDIDATE385&&hash(JSON.stringify(fullLedger.slice(0,384)))===CANDIDATE384&&hash(JSON.stringify(fullLedger.slice(0,383)))===CANDIDATE383&&hash(JSON.stringify(fullLedger.slice(0,382)))===CANDIDATE382&&hash(JSON.stringify(fullLedger.slice(0,381)))===CANDIDATE381&&hash(JSON.stringify(fullLedger.slice(0,380)))===CANDIDATE380&&hash(JSON.stringify(fullLedger.slice(0,379)))===CANDIDATE379&&hash(JSON.stringify(fullLedger.slice(0,378)))===CANDIDATE378&&hash(JSON.stringify(fullLedger.slice(0,377)))===CANDIDATE377&&hash(JSON.stringify(fullLedger.slice(0,376)))===CANDIDATE376&&hash(JSON.stringify(fullLedger.slice(0,375)))===CANDIDATE375&&hash(JSON.stringify(fullLedger.slice(0,374)))===CANDIDATE374&&hash(JSON.stringify(fullLedger.slice(0,373)))===CANDIDATE373&&hash(JSON.stringify(fullLedger.slice(0,372)))===CANDIDATE372&&hash(JSON.stringify(fullLedger.slice(0,371)))===CANDIDATE371&&hash(JSON.stringify(fullLedger.slice(0,370)))===CANDIDATE370&&hash(JSON.stringify(fullLedger.slice(0,369)))===CANDIDATE369&&hash(JSON.stringify(fullLedger.slice(0,368)))===CANDIDATE368&&hash(JSON.stringify(fullLedger.slice(0,367)))===CANDIDATE367&&hash(JSON.stringify(fullLedger.slice(0,366)))===CANDIDATE366&&hash(JSON.stringify(fullLedger.slice(0,365)))===CANDIDATE365&&hash(JSON.stringify(fullLedger.slice(0,364)))===CANDIDATE364&&hash(JSON.stringify(fullLedger.slice(0,363)))===CANDIDATE363&&hash(JSON.stringify(fullLedger.slice(0,362)))===CANDIDATE362&&hash(JSON.stringify(fullLedger.slice(0,361)))===CANDIDATE361&&hash(JSON.stringify(fullLedger.slice(0,360)))===CANDIDATE360&&hash(JSON.stringify(fullLedger.slice(0,359)))===CANDIDATE359&&hash(JSON.stringify(fullLedger.slice(0,358)))===CANDIDATE358&&hash(JSON.stringify(fullLedger.slice(0,356)))===CANDIDATE356&&hash(JSON.stringify(fullLedger.slice(0,354)))===CANDIDATE354)||(fullLedger.length===387&&fullHash===CANDIDATE387&&hash(JSON.stringify(fullLedger.slice(0,386)))===CANDIDATE386&&hash(JSON.stringify(fullLedger.slice(0,385)))===CANDIDATE385&&hash(JSON.stringify(fullLedger.slice(0,384)))===CANDIDATE384&&hash(JSON.stringify(fullLedger.slice(0,383)))===CANDIDATE383&&hash(JSON.stringify(fullLedger.slice(0,382)))===CANDIDATE382&&hash(JSON.stringify(fullLedger.slice(0,381)))===CANDIDATE381&&hash(JSON.stringify(fullLedger.slice(0,380)))===CANDIDATE380&&hash(JSON.stringify(fullLedger.slice(0,379)))===CANDIDATE379&&hash(JSON.stringify(fullLedger.slice(0,378)))===CANDIDATE378&&hash(JSON.stringify(fullLedger.slice(0,377)))===CANDIDATE377&&hash(JSON.stringify(fullLedger.slice(0,376)))===CANDIDATE376&&hash(JSON.stringify(fullLedger.slice(0,375)))===CANDIDATE375&&hash(JSON.stringify(fullLedger.slice(0,374)))===CANDIDATE374&&hash(JSON.stringify(fullLedger.slice(0,373)))===CANDIDATE373&&hash(JSON.stringify(fullLedger.slice(0,372)))===CANDIDATE372&&hash(JSON.stringify(fullLedger.slice(0,371)))===CANDIDATE371&&hash(JSON.stringify(fullLedger.slice(0,370)))===CANDIDATE370&&hash(JSON.stringify(fullLedger.slice(0,369)))===CANDIDATE369&&hash(JSON.stringify(fullLedger.slice(0,368)))===CANDIDATE368&&hash(JSON.stringify(fullLedger.slice(0,367)))===CANDIDATE367&&hash(JSON.stringify(fullLedger.slice(0,366)))===CANDIDATE366&&hash(JSON.stringify(fullLedger.slice(0,365)))===CANDIDATE365&&hash(JSON.stringify(fullLedger.slice(0,364)))===CANDIDATE364&&hash(JSON.stringify(fullLedger.slice(0,363)))===CANDIDATE363&&hash(JSON.stringify(fullLedger.slice(0,362)))===CANDIDATE362&&hash(JSON.stringify(fullLedger.slice(0,361)))===CANDIDATE361&&hash(JSON.stringify(fullLedger.slice(0,360)))===CANDIDATE360&&hash(JSON.stringify(fullLedger.slice(0,359)))===CANDIDATE359&&hash(JSON.stringify(fullLedger.slice(0,358)))===CANDIDATE358&&hash(JSON.stringify(fullLedger.slice(0,356)))===CANDIDATE356&&hash(JSON.stringify(fullLedger.slice(0,354)))===CANDIDATE354)||(fullLedger.length===388&&fullHash===CANDIDATE388&&hash(JSON.stringify(fullLedger.slice(0,387)))===CANDIDATE387&&hash(JSON.stringify(fullLedger.slice(0,386)))===CANDIDATE386&&hash(JSON.stringify(fullLedger.slice(0,385)))===CANDIDATE385&&hash(JSON.stringify(fullLedger.slice(0,384)))===CANDIDATE384&&hash(JSON.stringify(fullLedger.slice(0,383)))===CANDIDATE383&&hash(JSON.stringify(fullLedger.slice(0,382)))===CANDIDATE382&&hash(JSON.stringify(fullLedger.slice(0,381)))===CANDIDATE381&&hash(JSON.stringify(fullLedger.slice(0,380)))===CANDIDATE380&&hash(JSON.stringify(fullLedger.slice(0,379)))===CANDIDATE379&&hash(JSON.stringify(fullLedger.slice(0,378)))===CANDIDATE378&&hash(JSON.stringify(fullLedger.slice(0,377)))===CANDIDATE377&&hash(JSON.stringify(fullLedger.slice(0,376)))===CANDIDATE376&&hash(JSON.stringify(fullLedger.slice(0,375)))===CANDIDATE375&&hash(JSON.stringify(fullLedger.slice(0,374)))===CANDIDATE374&&hash(JSON.stringify(fullLedger.slice(0,373)))===CANDIDATE373&&hash(JSON.stringify(fullLedger.slice(0,372)))===CANDIDATE372&&hash(JSON.stringify(fullLedger.slice(0,371)))===CANDIDATE371&&hash(JSON.stringify(fullLedger.slice(0,370)))===CANDIDATE370&&hash(JSON.stringify(fullLedger.slice(0,369)))===CANDIDATE369&&hash(JSON.stringify(fullLedger.slice(0,368)))===CANDIDATE368&&hash(JSON.stringify(fullLedger.slice(0,367)))===CANDIDATE367&&hash(JSON.stringify(fullLedger.slice(0,366)))===CANDIDATE366&&hash(JSON.stringify(fullLedger.slice(0,365)))===CANDIDATE365&&hash(JSON.stringify(fullLedger.slice(0,364)))===CANDIDATE364&&hash(JSON.stringify(fullLedger.slice(0,363)))===CANDIDATE363&&hash(JSON.stringify(fullLedger.slice(0,362)))===CANDIDATE362&&hash(JSON.stringify(fullLedger.slice(0,361)))===CANDIDATE361&&hash(JSON.stringify(fullLedger.slice(0,360)))===CANDIDATE360&&hash(JSON.stringify(fullLedger.slice(0,359)))===CANDIDATE359&&hash(JSON.stringify(fullLedger.slice(0,358)))===CANDIDATE358&&hash(JSON.stringify(fullLedger.slice(0,356)))===CANDIDATE356&&hash(JSON.stringify(fullLedger.slice(0,354)))===CANDIDATE354)||(fullLedger.length===389&&fullHash===CANDIDATE389&&hash(JSON.stringify(fullLedger.slice(0,388)))===CANDIDATE388&&hash(JSON.stringify(fullLedger.slice(0,387)))===CANDIDATE387&&hash(JSON.stringify(fullLedger.slice(0,386)))===CANDIDATE386&&hash(JSON.stringify(fullLedger.slice(0,385)))===CANDIDATE385&&hash(JSON.stringify(fullLedger.slice(0,384)))===CANDIDATE384&&hash(JSON.stringify(fullLedger.slice(0,383)))===CANDIDATE383&&hash(JSON.stringify(fullLedger.slice(0,382)))===CANDIDATE382&&hash(JSON.stringify(fullLedger.slice(0,381)))===CANDIDATE381&&hash(JSON.stringify(fullLedger.slice(0,380)))===CANDIDATE380&&hash(JSON.stringify(fullLedger.slice(0,379)))===CANDIDATE379&&hash(JSON.stringify(fullLedger.slice(0,378)))===CANDIDATE378&&hash(JSON.stringify(fullLedger.slice(0,377)))===CANDIDATE377&&hash(JSON.stringify(fullLedger.slice(0,376)))===CANDIDATE376&&hash(JSON.stringify(fullLedger.slice(0,375)))===CANDIDATE375&&hash(JSON.stringify(fullLedger.slice(0,374)))===CANDIDATE374&&hash(JSON.stringify(fullLedger.slice(0,373)))===CANDIDATE373&&hash(JSON.stringify(fullLedger.slice(0,372)))===CANDIDATE372&&hash(JSON.stringify(fullLedger.slice(0,371)))===CANDIDATE371&&hash(JSON.stringify(fullLedger.slice(0,370)))===CANDIDATE370&&hash(JSON.stringify(fullLedger.slice(0,369)))===CANDIDATE369&&hash(JSON.stringify(fullLedger.slice(0,368)))===CANDIDATE368&&hash(JSON.stringify(fullLedger.slice(0,367)))===CANDIDATE367&&hash(JSON.stringify(fullLedger.slice(0,366)))===CANDIDATE366&&hash(JSON.stringify(fullLedger.slice(0,365)))===CANDIDATE365&&hash(JSON.stringify(fullLedger.slice(0,364)))===CANDIDATE364&&hash(JSON.stringify(fullLedger.slice(0,363)))===CANDIDATE363&&hash(JSON.stringify(fullLedger.slice(0,362)))===CANDIDATE362&&hash(JSON.stringify(fullLedger.slice(0,361)))===CANDIDATE361&&hash(JSON.stringify(fullLedger.slice(0,360)))===CANDIDATE360&&hash(JSON.stringify(fullLedger.slice(0,359)))===CANDIDATE359&&hash(JSON.stringify(fullLedger.slice(0,358)))===CANDIDATE358&&hash(JSON.stringify(fullLedger.slice(0,356)))===CANDIDATE356&&hash(JSON.stringify(fullLedger.slice(0,354)))===CANDIDATE354)||(fullLedger.length===390&&fullHash===CANDIDATE390&&hash(JSON.stringify(fullLedger.slice(0,389)))===CANDIDATE389&&hash(JSON.stringify(fullLedger.slice(0,388)))===CANDIDATE388&&hash(JSON.stringify(fullLedger.slice(0,387)))===CANDIDATE387&&hash(JSON.stringify(fullLedger.slice(0,386)))===CANDIDATE386&&hash(JSON.stringify(fullLedger.slice(0,385)))===CANDIDATE385&&hash(JSON.stringify(fullLedger.slice(0,384)))===CANDIDATE384&&hash(JSON.stringify(fullLedger.slice(0,383)))===CANDIDATE383&&hash(JSON.stringify(fullLedger.slice(0,382)))===CANDIDATE382&&hash(JSON.stringify(fullLedger.slice(0,381)))===CANDIDATE381&&hash(JSON.stringify(fullLedger.slice(0,380)))===CANDIDATE380&&hash(JSON.stringify(fullLedger.slice(0,379)))===CANDIDATE379&&hash(JSON.stringify(fullLedger.slice(0,378)))===CANDIDATE378&&hash(JSON.stringify(fullLedger.slice(0,377)))===CANDIDATE377&&hash(JSON.stringify(fullLedger.slice(0,376)))===CANDIDATE376&&hash(JSON.stringify(fullLedger.slice(0,375)))===CANDIDATE375&&hash(JSON.stringify(fullLedger.slice(0,374)))===CANDIDATE374&&hash(JSON.stringify(fullLedger.slice(0,373)))===CANDIDATE373&&hash(JSON.stringify(fullLedger.slice(0,372)))===CANDIDATE372&&hash(JSON.stringify(fullLedger.slice(0,371)))===CANDIDATE371&&hash(JSON.stringify(fullLedger.slice(0,370)))===CANDIDATE370&&hash(JSON.stringify(fullLedger.slice(0,369)))===CANDIDATE369&&hash(JSON.stringify(fullLedger.slice(0,368)))===CANDIDATE368&&hash(JSON.stringify(fullLedger.slice(0,367)))===CANDIDATE367&&hash(JSON.stringify(fullLedger.slice(0,366)))===CANDIDATE366&&hash(JSON.stringify(fullLedger.slice(0,365)))===CANDIDATE365&&hash(JSON.stringify(fullLedger.slice(0,364)))===CANDIDATE364&&hash(JSON.stringify(fullLedger.slice(0,363)))===CANDIDATE363&&hash(JSON.stringify(fullLedger.slice(0,362)))===CANDIDATE362&&hash(JSON.stringify(fullLedger.slice(0,361)))===CANDIDATE361&&hash(JSON.stringify(fullLedger.slice(0,360)))===CANDIDATE360&&hash(JSON.stringify(fullLedger.slice(0,359)))===CANDIDATE359&&hash(JSON.stringify(fullLedger.slice(0,358)))===CANDIDATE358&&hash(JSON.stringify(fullLedger.slice(0,356)))===CANDIDATE356&&hash(JSON.stringify(fullLedger.slice(0,354)))===CANDIDATE354)||(fullLedger.length===391&&fullHash===CANDIDATE391&&hash(JSON.stringify(fullLedger.slice(0,390)))===CANDIDATE390&&hash(JSON.stringify(fullLedger.slice(0,389)))===CANDIDATE389&&hash(JSON.stringify(fullLedger.slice(0,388)))===CANDIDATE388&&hash(JSON.stringify(fullLedger.slice(0,387)))===CANDIDATE387&&hash(JSON.stringify(fullLedger.slice(0,386)))===CANDIDATE386&&hash(JSON.stringify(fullLedger.slice(0,385)))===CANDIDATE385&&hash(JSON.stringify(fullLedger.slice(0,384)))===CANDIDATE384&&hash(JSON.stringify(fullLedger.slice(0,383)))===CANDIDATE383&&hash(JSON.stringify(fullLedger.slice(0,382)))===CANDIDATE382&&hash(JSON.stringify(fullLedger.slice(0,381)))===CANDIDATE381&&hash(JSON.stringify(fullLedger.slice(0,380)))===CANDIDATE380&&hash(JSON.stringify(fullLedger.slice(0,379)))===CANDIDATE379&&hash(JSON.stringify(fullLedger.slice(0,378)))===CANDIDATE378&&hash(JSON.stringify(fullLedger.slice(0,377)))===CANDIDATE377&&hash(JSON.stringify(fullLedger.slice(0,376)))===CANDIDATE376&&hash(JSON.stringify(fullLedger.slice(0,375)))===CANDIDATE375&&hash(JSON.stringify(fullLedger.slice(0,374)))===CANDIDATE374&&hash(JSON.stringify(fullLedger.slice(0,373)))===CANDIDATE373&&hash(JSON.stringify(fullLedger.slice(0,372)))===CANDIDATE372&&hash(JSON.stringify(fullLedger.slice(0,371)))===CANDIDATE371&&hash(JSON.stringify(fullLedger.slice(0,370)))===CANDIDATE370&&hash(JSON.stringify(fullLedger.slice(0,369)))===CANDIDATE369&&hash(JSON.stringify(fullLedger.slice(0,368)))===CANDIDATE368&&hash(JSON.stringify(fullLedger.slice(0,367)))===CANDIDATE367&&hash(JSON.stringify(fullLedger.slice(0,366)))===CANDIDATE366&&hash(JSON.stringify(fullLedger.slice(0,365)))===CANDIDATE365&&hash(JSON.stringify(fullLedger.slice(0,364)))===CANDIDATE364&&hash(JSON.stringify(fullLedger.slice(0,363)))===CANDIDATE363&&hash(JSON.stringify(fullLedger.slice(0,362)))===CANDIDATE362&&hash(JSON.stringify(fullLedger.slice(0,361)))===CANDIDATE361&&hash(JSON.stringify(fullLedger.slice(0,360)))===CANDIDATE360&&hash(JSON.stringify(fullLedger.slice(0,359)))===CANDIDATE359&&hash(JSON.stringify(fullLedger.slice(0,358)))===CANDIDATE358&&hash(JSON.stringify(fullLedger.slice(0,356)))===CANDIDATE356&&hash(JSON.stringify(fullLedger.slice(0,354)))===CANDIDATE354);
  need(sourceSha256===CANDIDATE259&&admitted);
 }
 need(equal(v.plan.migrations,v.migrations.slice(0,205)));
 for(const r of qualifiedMigrations)need(hash(fs.readFileSync(path.join(__dirname,'migrations',r.name,'migration.sql')))===r.sha256);
 const ci=Object.hasOwn(v.plan,'ciFixture');
 const ciRecovery=ci&&technicalProfiles.ciDynamicRecoveryMigration(v.plan.ciFixture,v.plan.database);
 const rollback=ci?ledger.find(row=>row.name===ciRecovery):ledger[114];
 need(!ciRecovery||rollback);
 return Object.freeze({...v,migrations:qualifiedMigrations,ledger:Object.freeze(ledger),sourceSha256,rollback,requireSingleRollback:Boolean(ciRecovery)});
}
const authEligible=Object.freeze([...new Set([215,218,221].flatMap(stage=>matrix.windows[stage].eligible))]);
const authRequired=Object.freeze([...new Set([215,218,221].flatMap(stage=>matrix.windows[stage].required))]);
const authLocks=Object.freeze([...new Set([215,218,221].flatMap(stage=>matrix.windows[stage].lockUpdateRequired))]);
function window(stage){return stage===0?{eligible:authEligible,required:authRequired,lockUpdateRequired:authLocks}:matrix.windows[stage];}
function targets(stage){
 need(WINDOWS.includes(stage)||stage===0);return stage===213?matrix.post213Targets:
 window(stage).eligible.map(key=>{const [table,member,privilege]=key.split('/');return {kind:'column',table,member,privilege,recipients:'app'};});
}
function config(c,stage,phase,xid=null){
 need(['before','staged','committed'].includes(phase)&&(WINDOWS.includes(stage)||stage===0&&c.authOnlyFutureColumns===true));
 return {stage,phase,nonce:c.plan.nonce,runId:c.plan.runId,sourceSha256:c.production?.ledgerSha256??c.sourceSha256,identity:Object.fromEntries(['database','databaseOid','namespaceOid','actorOid','ownerOid','systemIdentifier'].map(k=>[k,c.plan[k]])),
  appOid:c.setup.appOid,appName:c.plan.appName,fileCallerOids:c.setup.fileCallerOids.map(String),ledger:c.ledger.slice(0,stage===0?213:stage),
  targets:targets(stage),routines:stage===213||stage===0?matrix.routines213:[],triggers:stage===213||stage===0?matrix.triggers213:[],required:stage===213?[]:window(stage).required,
  locks:stage===213?[]:window(stage).lockUpdateRequired,
  bindings:BINDINGS.filter(([created])=>created<=(stage===0?213:stage)).map(([created,name,produced])=>({name,count:produced!==null&&(stage===0?produced<=213:produced<stage||produced===stage&&(stage!==213||phase!=='before'))?1:0})),
  installXid:xid};
}
function projection(c,stage,phase,xid=null){
 const cfg=config(c,stage,phase,xid),bindingSql=cfg.bindings.map(b=>`SELECT ${quote(b.name)}::text AS name,c.oid::text AS oid,c.relowner::text AS owner,
 c.relkind::text AS kind,c.relpersistence::text AS persistence,c.relrowsecurity AS rls,c.relforcerowsecurity AS force_rls,
 (SELECT coalesce(jsonb_agg(jsonb_build_object('sha256',encode(sha256(convert_to(to_jsonb(r)::text,'UTF8')),'hex'),'xmin',r.xmin::text) ORDER BY to_jsonb(r)::text),'[]'::jsonb) FROM public.${b.name} r) AS rows
 FROM pg_class c WHERE c.oid='public.${b.name}'::regclass`).join('\nUNION ALL\n');
 const rendered=`WITH cfg AS (SELECT ${quote(JSON.stringify(cfg))}::jsonb AS p),
 target_specs AS (SELECT DISTINCT x.v->>'kind' AS kind,x.v->>'table' AS object,x.v->>'member' AS member,x.v->>'privilege' AS privilege,roles.value::oid AS role_oid
  FROM cfg CROSS JOIN LATERAL jsonb_array_elements(p->'targets') x(v)
  CROSS JOIN LATERAL jsonb_array_elements_text(CASE WHEN x.v->>'recipients'='file' THEN (p->'fileCallerOids')||jsonb_build_array(p->>'appOid') ELSE jsonb_build_array(p->>'appOid') END) roles(value)
  WHERE roles.value::oid<>(p->'identity'->>'actorOid')::oid),
 target_objects AS (SELECT t.*,CASE WHEN kind='function' THEN to_regprocedure(object)::oid ELSE to_regclass(format('public.%I',object))::oid END AS object_oid FROM target_specs t),
 target_columns AS (SELECT t.*,CASE WHEN kind='column' THEN a.attnum ELSE 0::smallint END AS attnum,CASE WHEN kind='column' THEN a.atttypid::text ELSE '0' END AS type_oid,
  CASE WHEN kind='column' THEN a.xmin::text WHEN kind='function' THEN f.xmin::text ELSE c.xmin::text END AS catalog_xmin
  FROM target_objects t LEFT JOIN pg_attribute a ON kind='column' AND a.attrelid=t.object_oid AND a.attname=member AND a.attnum>0 AND NOT a.attisdropped
  LEFT JOIN pg_proc f ON kind='function' AND f.oid=t.object_oid LEFT JOIN pg_class c ON kind='table' AND c.oid=t.object_oid),
 acl_rows AS (
  SELECT 'table'::text AS kind,c.oid AS object_oid,0::smallint AS attnum,g.* FROM pg_class c CROSS JOIN LATERAL aclexplode(coalesce(c.relacl,acldefault(CASE WHEN c.relkind='S' THEN 's'::"char" ELSE 'r'::"char" END,c.relowner))) g WHERE c.relnamespace=to_regnamespace('public')
  UNION ALL SELECT 'column',a.attrelid,a.attnum,g.* FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid CROSS JOIN LATERAL aclexplode(a.attacl) g WHERE c.relnamespace=to_regnamespace('public') AND a.attnum>0 AND NOT a.attisdropped
  UNION ALL SELECT 'function',f.oid,0::smallint,g.* FROM pg_proc f CROSS JOIN LATERAL aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) g WHERE f.pronamespace=to_regnamespace('public')
  UNION ALL SELECT 'schema',n.oid,0::smallint,g.* FROM pg_namespace n CROSS JOIN LATERAL aclexplode(coalesce(n.nspacl,acldefault('n',n.nspowner))) g
  UNION ALL SELECT 'database',d.oid,0::smallint,g.* FROM pg_database d CROSS JOIN LATERAL aclexplode(coalesce(d.datacl,acldefault('d',d.datdba))) g),
 binding_rows AS (${bindingSql}),
 required AS (SELECT split_part(v,'/',1) AS object,split_part(v,'/',2) AS member,split_part(v,'/',3) AS privilege,v AS key FROM cfg CROSS JOIN LATERAL jsonb_array_elements_text(p->'required') q(v))
 SELECT jsonb_build_object(
 'scope',jsonb_build_object('stage',p->'stage','phase',p->>'phase','nonce',p->>'nonce','runId',p->>'runId','sourceSha256',p->>'sourceSha256'),
 'identity',jsonb_build_object('database',current_database(),'databaseOid',d.oid::text,'namespaceOid',to_regnamespace('public')::oid::text,'actorOid',current_user::regrole::oid::text,'ownerOid',d.datdba::text,'systemIdentifier',(SELECT system_identifier::text FROM pg_control_system()),'actor',current_user,'sessionActor',session_user,'version',current_setting('server_version_num')::integer,'encoding',getdatabaseencoding(),'replication',current_setting('session_replication_role'),'backendPid',pg_backend_pid(),'backendStart',to_char(a.backend_start AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'readOnly',current_setting('transaction_read_only')='on'),
 'ledger',(SELECT jsonb_agg(jsonb_build_object('name',migration_name,'sha256',checksum,'finished',finished_at IS NOT NULL,'rolledBack',rolled_back_at IS NOT NULL) ORDER BY migration_name COLLATE "C",started_at,id) FROM public._prisma_migrations),
 'pending',(SELECT jsonb_build_object('appOid',b."applicationRoleOid"::text,'fileCallerOids',(SELECT jsonb_agg(v::text ORDER BY v) FROM unnest(b."fileCallerOids") q(v)),'databaseOid',b."databaseOid"::text,'namespaceOid',b."anchorNamespaceOid"::text,'ownerOid',b."anchorOwnerOid"::text,'relationOid',b.tableoid::oid::text,'sha256',encode(sha256(convert_to(to_jsonb(b)::text,'UTF8')),'hex')) FROM public.jg_contract_direct_pending_binding_v1 b WHERE b."protocolVersion"=1),
 'appTablePrivileges',(SELECT coalesce(jsonb_agg(jsonb_build_object('kind',x.kind,'object',x.object,'objectOid',x.oid::text,'privilege',x.privilege,'grantable',x.grantable) ORDER BY x.kind COLLATE "C",x.object COLLATE "C",x.privilege COLLATE "C"),'[]'::jsonb) FROM (
 SELECT 'table' AS kind,c.relname::text AS object,c.oid,v.privilege,has_table_privilege((p->>'appOid')::oid,c.oid,v.privilege||' WITH GRANT OPTION') AS grantable FROM pg_class c CROSS JOIN (VALUES('SELECT'),('INSERT'),('UPDATE'),('DELETE'),('TRUNCATE'),('REFERENCES'),('TRIGGER')) v(privilege) WHERE c.relnamespace=to_regnamespace('public') AND c.relkind IN ('r','p','v','m','f') AND has_table_privilege((p->>'appOid')::oid,c.oid,v.privilege)
 UNION ALL SELECT 'sequence',c.relname::text,c.oid,v.privilege,has_sequence_privilege((p->>'appOid')::oid,c.oid,v.privilege||' WITH GRANT OPTION') FROM pg_class c CROSS JOIN (VALUES('SELECT'),('USAGE'),('UPDATE')) v(privilege) WHERE c.relnamespace=to_regnamespace('public') AND c.relkind='S' AND has_sequence_privilege((p->>'appOid')::oid,c.oid,v.privilege)) x),
 'routines',(SELECT coalesce(jsonb_agg(jsonb_build_object('name',f.proname::text,'signature',x.r->>'signature','oid',f.oid::text,'ownerOid',f.proowner::text,'namespaceOid',f.pronamespace::text,
 'bodySha256',encode(sha256(convert_to(f.prosrc,'UTF8')),'hex'),'kind',f.prokind,'language',l.lanname,'returnTypeOid',f.prorettype::text,'securityDefiner',f.prosecdef,'volatility',f.provolatile,'parallel',f.proparallel,'strict',f.proisstrict,'returnsSet',f.proretset,'leakproof',f.proleakproof,
 'inputTypes',ARRAY(SELECT t::text FROM unnest(f.proargtypes::oid[]) WITH ORDINALITY q(t,n) ORDER BY n),'inputNames',f.proargnames,'inputModes',f.proargmodes::text[],'allTypes',CASE WHEN f.proallargtypes IS NULL THEN NULL ELSE ARRAY(SELECT t::text FROM unnest(f.proallargtypes) WITH ORDINALITY q(t,n) ORDER BY n) END,'defaults',f.pronargdefaults,'variadicOid',f.provariadic::text,'supportOid',f.prosupport::oid::text,'config',f.proconfig)
 ORDER BY (x.r->>'signature') COLLATE "C"),'[]'::jsonb) FROM jsonb_array_elements(p->'routines') x(r) LEFT JOIN pg_proc f ON f.oid=to_regprocedure(x.r->>'signature') LEFT JOIN pg_language l ON l.oid=f.prolang),
 'triggers',(SELECT coalesce(jsonb_agg(jsonb_build_object('table',x.r->>'table','name',t.tgname::text,'signature',x.r->>'signature','oid',t.oid::text,'relationOid',t.tgrelid::text,'routineOid',t.tgfoid::text,'type',t.tgtype,'enabled',t.tgenabled,'deferrable',t.tgdeferrable,'initiallyDeferred',t.tginitdeferred,'internal',t.tgisinternal,'condition',t.tgqual IS NOT NULL,'args',encode(t.tgargs,'hex'),'columns',ARRAY(SELECT a.attname::text FROM unnest(t.tgattr) WITH ORDINALITY q(num,n) JOIN pg_attribute a ON a.attrelid=t.tgrelid AND a.attnum=q.num ORDER BY n))
 ORDER BY (x.r->>'table') COLLATE "C",(x.r->>'name') COLLATE "C"),'[]'::jsonb) FROM jsonb_array_elements(p->'triggers') x(r) LEFT JOIN pg_trigger t ON t.tgrelid=to_regclass(format('public.%I',x.r->>'table')) AND t.tgname=x.r->>'name'),
 'app',(SELECT jsonb_build_object('oid',r.oid::text,'name',r.rolname,'login',r.rolcanlogin,'limit',r.rolconnlimit,'passwordAbsent',r.rolpassword IS NULL,'superuser',r.rolsuper,'inherit',r.rolinherit,'createRole',r.rolcreaterole,'createDb',r.rolcreatedb,'replication',r.rolreplication,'bypassRls',r.rolbypassrls,'memberships',(SELECT count(*) FROM pg_auth_members m WHERE m.member=r.oid OR m.roleid=r.oid),'createSchema',has_schema_privilege(r.oid,'public','CREATE')) FROM pg_authid r WHERE r.oid=(p->>'appOid')::oid),
 'roleSha256',(SELECT encode(sha256(convert_to(jsonb_build_object('roles',(SELECT jsonb_agg(to_jsonb(r) ORDER BY r.oid) FROM pg_authid r),'memberships',(SELECT coalesce(jsonb_agg(to_jsonb(m) ORDER BY m.roleid,m.member,m.grantor),'[]'::jsonb) FROM pg_auth_members m))::text,'UTF8')),'hex')),
 'catalogSha256',__CATALOG__,
 'protectedAclSha256',(SELECT encode(sha256(convert_to(coalesce(jsonb_agg(jsonb_build_array(kind,object_oid::text,attnum,grantor::text,grantee::text,privilege_type,is_grantable) ORDER BY kind,object_oid,attnum,grantor,grantee,privilege_type)::text,'[]'),'UTF8')),'hex') FROM acl_rows g WHERE NOT EXISTS(SELECT FROM target_columns t WHERE t.kind=g.kind AND t.object_oid=g.object_oid AND t.attnum=g.attnum AND t.role_oid=g.grantee AND t.privilege=g.privilege_type AND g.grantor=(p->'identity'->>'actorOid')::oid AND NOT g.is_grantable)),
 'bindings',(SELECT jsonb_agg(jsonb_build_object('name',name,'oid',oid,'owner',owner,'kind',kind,'persistence',persistence,'rls',rls,'forceRls',force_rls,'rows',rows) ORDER BY name COLLATE "C") FROM binding_rows),
 'targets',(SELECT jsonb_agg(jsonb_build_object('kind',t.kind,'object',t.object,'member',t.member,'privilege',t.privilege,'roleOid',t.role_oid::text,'objectOid',t.object_oid::text,'attnum',t.attnum,'typeOid',t.type_oid,'catalogXmin',t.catalog_xmin,
 'effective',CASE WHEN t.kind='function' THEN has_function_privilege(t.role_oid,t.object_oid,'EXECUTE') WHEN t.kind='table' THEN has_table_privilege(t.role_oid,t.object_oid,t.privilege) ELSE has_column_privilege(t.role_oid,t.object_oid,t.attnum,t.privilege) END,
 'grantable',CASE WHEN t.kind='function' THEN has_function_privilege(t.role_oid,t.object_oid,'EXECUTE WITH GRANT OPTION') WHEN t.kind='table' THEN has_table_privilege(t.role_oid,t.object_oid,t.privilege||' WITH GRANT OPTION') ELSE has_column_privilege(t.role_oid,t.object_oid,t.attnum,t.privilege||' WITH GRANT OPTION') END,
 'direct',(SELECT coalesce(jsonb_agg(jsonb_build_array(grantor::text,grantee::text,privilege_type,is_grantable) ORDER BY grantor,grantee,privilege_type),'[]'::jsonb) FROM acl_rows g WHERE g.kind=t.kind AND g.object_oid=t.object_oid AND g.attnum=t.attnum AND g.grantee=t.role_oid AND g.privilege_type=t.privilege)) ORDER BY t.kind COLLATE "C",t.object COLLATE "C",t.member COLLATE "C",t.privilege COLLATE "C",t.role_oid) FROM target_columns t),
 'required',(SELECT coalesce(jsonb_agg(jsonb_build_object('key',q.key,'objectOid',c.oid::text,'attnum',v.attnum,'typeOid',v.atttypid::text,'effective',has_column_privilege((p->>'appOid')::oid,c.oid,v.attnum,q.privilege)) ORDER BY q.key COLLATE "C"),'[]'::jsonb) FROM required q LEFT JOIN pg_class c ON c.oid=to_regclass(format('public.%I',q.object)) LEFT JOIN pg_attribute v ON v.attrelid=c.oid AND v.attname=q.member AND v.attnum>0 AND NOT v.attisdropped),
 'locks',(SELECT coalesce(jsonb_agg(jsonb_build_object('table',v,'effective',has_any_column_privilege((p->>'appOid')::oid,to_regclass(format('public.%I',v)),'UPDATE')) ORDER BY v COLLATE "C"),'[]'::jsonb) FROM jsonb_array_elements_text(p->'locks') q(v)),
 'writeXid',pg_current_xact_id_if_assigned()::text,'commitStatus',CASE WHEN p->>'phase'='committed' THEN pg_xact_status((p->>'installXid')::xid8) END) AS result
 FROM cfg CROSS JOIN pg_database d JOIN pg_stat_activity a ON a.datid=d.oid WHERE d.datname=current_database() AND a.pid=pg_backend_pid()`
 .replace('__CATALOG__',catalogSql());
 if(!c.production)return rendered;
 const start=rendered.indexOf(" 'app',(SELECT jsonb_build_object"),middle=rendered.indexOf(" 'roleSha256',(SELECT",start),end=rendered.indexOf(" 'catalogSha256',",middle);
 need(start>=0&&middle>start&&end>middle);
 const backup=` 'backupAcl',(SELECT coalesce(jsonb_agg(jsonb_build_object('objectOid',c.oid::text,'name',c.relname,'kind',c.relkind::text,
  'column',CASE WHEN g.kind='column' THEN a.attname::text ELSE NULL END,'ownerOid',c.relowner::text,'ownerName',owner.rolname,
  'grantorOid',g.grantor::text,'grantorName',grantor.rolname,'privilege',g.privilege_type,'grantable',g.is_grantable)
  ORDER BY c.oid,g.attnum,g.privilege_type COLLATE "C"),'[]'::jsonb)
  FROM acl_rows g JOIN pg_class c ON c.oid=g.object_oid JOIN pg_roles owner ON owner.oid=c.relowner JOIN pg_roles grantor ON grantor.oid=g.grantor
  LEFT JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum=g.attnum
  WHERE g.kind IN ('table','column') AND c.relnamespace=to_regnamespace('public') AND g.grantee=(p->>'appOid')::oid),
 'backupColumns',(SELECT coalesce(jsonb_agg(jsonb_build_object('object',c.relname::text,'column',a.attname::text,'oid',c.oid::text,'privilege',v.privilege,
  'grantable',has_column_privilege((p->>'appOid')::oid,c.oid,a.attnum,v.privilege||' WITH GRANT OPTION')) ORDER BY c.relname COLLATE "C",a.attnum,v.privilege COLLATE "C"),'[]'::jsonb)
  FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
  CROSS JOIN (VALUES('SELECT'),('INSERT'),('UPDATE'),('REFERENCES')) v(privilege)
  WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','f') AND has_column_privilege((p->>'appOid')::oid,c.oid,a.attnum,v.privilege)),\n`;
 const projected=rendered.slice(0,start)+backup+" 'app',pg_temp.jg_tail_app(),\n 'roleSha256',pg_temp.jg_tail_role_digest(),\n"+rendered.slice(end);
 const oldStart=`to_char(a.backend_start AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
 need(projected.split(oldStart).length===2);return projected.replace(oldStart,'pg_temp.jg_tail_backend_start()');
}
function catalogSql(){
 return `(SELECT encode(sha256(convert_to(jsonb_build_object(
 'routines',(SELECT jsonb_agg(jsonb_build_array(f.oid::text,f.proowner::text,f.pronamespace::text,f.prokind,f.prosecdef,f.proleakproof,f.proisstrict,f.proretset,f.provolatile,f.proparallel,f.pronargs,f.pronargdefaults,f.prorettype::text,f.proargtypes::text,f.proallargtypes,f.proargmodes,f.proargnames,f.proconfig,encode(sha256(convert_to(f.prosrc,'UTF8')),'hex')) ORDER BY f.oid) FROM pg_proc f WHERE f.pronamespace=to_regnamespace('public')),
 'relations',(SELECT jsonb_agg(jsonb_build_array(c.oid::text,c.relowner::text,c.relkind,c.relpersistence,c.relrowsecurity,c.relforcerowsecurity,c.relispartition,(SELECT jsonb_agg(jsonb_build_array(a.attnum,a.attname,a.atttypid::text,a.atttypmod,a.attnotnull,a.attidentity,a.attgenerated) ORDER BY a.attnum) FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped)) ORDER BY c.oid) FROM pg_class c WHERE c.relnamespace=to_regnamespace('public')),
 'triggers',(SELECT jsonb_agg(to_jsonb(t) ORDER BY t.oid) FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid WHERE c.relnamespace=to_regnamespace('public')),
 'constraints',(SELECT jsonb_agg(jsonb_build_array(k.oid::text,k.conrelid::text,k.conname,k.contype,k.convalidated,pg_get_constraintdef(k.oid,false)) ORDER BY k.oid) FROM pg_constraint k WHERE k.connamespace=to_regnamespace('public')),
 'defaultAcls',(SELECT coalesce(jsonb_agg(to_jsonb(k) ORDER BY k.oid),'[]'::jsonb) FROM pg_default_acl k)
 )::text,'UTF8')),'hex'))`;
}
const frozenTailReads=new WeakMap();
function claimFrozenTailRead(target,identity,ledger,sql){
 const pending=frozenTailReads.get(target);
 if(!pending||pending.sql!==sql||!equal(identity,pending.identity)||!equal(ledger,pending.ledger))return false;
 frozenTailReads.delete(target);
 return true;
}
function tailWitness(c){
 const w=require('./task16-production-identity-witness.cjs'),p=c.production;
 const check=w.productionTailWitnessMismatchSql(p.witness.adminOid,p.witness.ownerOid,c.setup.appOid);
 const wrongEndpoint=p.peerTarget
  ? `inet_client_addr() IS NOT NULL OR inet_server_addr() IS NOT NULL OR current_setting('port')::int IS DISTINCT FROM ${p.serverPort}
    OR system_user IS DISTINCT FROM ${quote('peer:'+p.peerTarget.identity.adminName)}`
  : `inet_server_port() IS DISTINCT FROM ${p.serverPort}`;
 return {setup:w.renderProductionTailWitness({...p.witness,readback:true},c.setup.appOid),
  guard:`DO $tail_identity$ BEGIN IF (${check}) OR NOT pg_temp.jg_session_tls_ok() OR ${wrongEndpoint} THEN RAISE EXCEPTION 'TASK16_TAIL_WITNESS'; END IF; END $tail_identity$;`,
  cleanup:w.productionTailWitnessCleanupSql(p.witness.adminOid,p.witness.ownerOid,c.setup.appOid)};
}
function readSql(c,stage,phase,xid=null){
 const sql=`-- local-tail ${stage} ${phase}\nBEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;\nSET LOCAL search_path=pg_catalog,pg_temp;\n${projection(c,stage,phase,xid)};\nROLLBACK;\n`;
 if(!c.production)return sql;
 const w=tailWitness(c);
 const rendered=`BEGIN; ${w.setup} COMMIT; SET SESSION AUTHORIZATION "${c.production.witness.ownerName}";\n`+
  sql.replace('SET LOCAL search_path=pg_catalog,pg_temp;',`SET LOCAL search_path=pg_catalog,pg_temp;\n${w.guard}`)+
  `RESET SESSION AUTHORIZATION;\n${w.cleanup}`;
 const peer=c.production.peerTarget;
 if(peer)frozenTailReads.set(peer.baseline,{sql:rendered,identity:peer.identity,ledger:c.ledger.slice(0,stage)});
 return rendered;
}
function validateRow(input,c,stage,phase,prior){
 let reason='SHAPE';
 try{
 const row=frozen(input),cfg=config(c,stage,phase);keys(row,['scope','identity','ledger','pending','app','routines','triggers','appTablePrivileges','roleSha256','catalogSha256','protectedAclSha256','bindings','targets','required','locks','writeXid','commitStatus',...(c.production?['backupAcl','backupColumns']:[])]);
 need(equal(row.scope,{stage,phase,nonce:c.plan.nonce,runId:c.plan.runId,sourceSha256:c.production?.ledgerSha256??c.sourceSha256}));
 reason='IDENTITY';
 const id=row.identity;keys(id,['database','databaseOid','namespaceOid','actorOid','ownerOid','systemIdentifier','actor','sessionActor','version','encoding','replication','backendPid','backendStart','readOnly']);
 for(const key of ['database','databaseOid','namespaceOid','actorOid','ownerOid','systemIdentifier'])need(id[key]===c.plan[key]);
 need(id.actor===(c.production?.witness.ownerName??technicalProfiles.planProfile(c.plan)?.owner??'jiangkong')&&id.sessionActor===id.actor&&id.version>=160000&&id.version<170000&&Number.isInteger(id.version)&&id.encoding==='UTF8'&&id.replication==='origin'&&id.readOnly===(phase!=='staged')&&Number.isInteger(id.backendPid)&&id.backendPid>0&&id.backendPid<=2147483647&&typeof id.backendStart==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/u.test(id.backendStart)&&Number.isFinite(Date.parse(id.backendStart))&&new Date(Date.parse(id.backendStart)).toISOString().slice(0,19)===id.backendStart.slice(0,19));
 reason='LEDGER';
 need(Array.isArray(row.ledger));const completed=[];let rollbackCount=0;
 for(const item of row.ledger){
  keys(item,['name','sha256','finished','rolledBack']);
  if(item.finished===true&&item.rolledBack===false)completed.push(item);
  else{
   need(c.rollback&&item.name===c.rollback.name&&item.sha256===c.rollback.sha256&&item.finished===false&&item.rolledBack===true);
   rollbackCount++;
  }
 }
 need(equal(completed,c.ledger.slice(0,stage===0&&c.authOnlyFutureColumns?213:stage))&&(!c.requireSingleRollback||rollbackCount===1));
 if(c.production?.recovery){
  const {baseline,identity,source}=c.production.recovery;
  const expected=require('./task16-backup-acl-baseline.cjs').syntheticRecoveryExpectedLedger(baseline,identity,source,stage===0?213:stage);
  need(equal(row.ledger,expected));
 }
 reason='PENDING';
 const p=row.pending;keys(p,['appOid','fileCallerOids','databaseOid','namespaceOid','ownerOid','relationOid','sha256']);
 need(p.appOid===c.setup.appOid&&equal(p.fileCallerOids,c.setup.fileCallerOids.map(String))&&p.databaseOid===c.plan.databaseOid&&p.namespaceOid===c.plan.namespaceOid&&p.ownerOid===c.plan.actorOid&&oid(p.relationOid)&&digest(p.sha256));
 reason='APP';
 need(equal(row.app,c.production?c.production.app:{oid:c.setup.appOid,name:c.plan.appName,login:true,limit:0,passwordAbsent:true,superuser:false,inherit:false,createRole:false,createDb:false,replication:false,bypassRls:false,memberships:0,createSchema:false}));
 reason='ROUTINES';
 need(Array.isArray(row.routines)&&row.routines.length===cfg.routines.length&&Array.isArray(row.triggers)&&row.triggers.length===cfg.triggers.length);
 const routineOids=new Map();
 row.routines.forEach((r,i)=>{
  const expected={...cfg.routines[i],oid:r.oid,ownerOid:c.plan.actorOid,namespaceOid:c.plan.namespaceOid};
  const slot=String(i+1).padStart(2,'0');
  for(const [group,fields] of [
   ['OWNER',['ownerOid','namespaceOid']],
   ['ATTRIBUTES',['kind','language','returnTypeOid','securityDefiner','volatility','parallel','strict','returnsSet','leakproof']],
   ['ARGUMENTS',['inputTypes','inputNames','inputModes','allTypes','defaults','variadicOid','supportOid']],
   ['CONFIG',['config']],['BODY',['bodySha256']]
  ]){reason=`ROUTINE_${slot}_${group}`;need(fields.every(key=>equal(r[key],expected[key])));}
  reason=`ROUTINE_${slot}_SHAPE`;
  need(oid(r.oid)&&equal(r,expected));routineOids.set(r.signature,r.oid);
 });
 reason='TRIGGERS';
 row.triggers.forEach((t,i)=>{
  const expected={...cfg.triggers[i],oid:t.oid,relationOid:t.relationOid,routineOid:routineOids.get(cfg.triggers[i].signature)};
  const slot=String(i+1).padStart(2,'0');
  for(const [group,fields] of [
   ['BINDING',['table','name','signature','routineOid']],
   ['ATTRIBUTES',['type','enabled','deferrable','initiallyDeferred','internal']],
   ['CONDITION',['condition','args','columns']]
  ]){reason=`TRIGGER_${slot}_${group}`;need(fields.every(key=>equal(t[key],expected[key])));}
  reason=`TRIGGER_${slot}_SHAPE`;
  need(oid(t.oid)&&oid(t.relationOid)&&oid(t.routineOid)&&equal(t,expected));
 });
 reason='DIGESTS';
 for(const key of ['roleSha256','catalogSha256','protectedAclSha256'])need(digest(row[key]));
 reason='BINDINGS';
 const sortedBindings=cfg.bindings.slice().sort((a,b)=>a.name<b.name?-1:1);need(Array.isArray(row.bindings)&&row.bindings.length===sortedBindings.length);
 row.bindings.forEach((b,i)=>{keys(b,['name','oid','owner','kind','persistence','rls','forceRls','rows']);need(b.name===sortedBindings[i].name&&oid(b.oid)&&b.owner===c.plan.actorOid&&b.kind==='r'&&b.persistence==='p'&&b.rls===false&&b.forceRls===false&&Array.isArray(b.rows)&&b.rows.length===sortedBindings[i].count);for(const r of b.rows){keys(r,['sha256','xmin']);need(digest(r.sha256)&&txid(r.xmin)&&BigInt(r.xmin)<=0xffffffffn);}});
 const pendingBinding=row.bindings.find(b=>b.name==='jg_contract_direct_pending_binding_v1');
 need(p.relationOid===pendingBinding.oid&&p.sha256===pendingBinding.rows[0].sha256);
 reason='APP_TABLE_ACL';
 const tableReads=row.bindings.filter(b=>b.name!=='jg_contract_direct_pending_binding_v1'&&(b.rows.length===1||b.name==='jg_contract_direct_archive_generation_v1')).map(b=>({kind:'table',object:b.name,objectOid:b.oid,privilege:'SELECT',grantable:false}));
 if(c.production){
  require('./task16-backup-acl-baseline.cjs').assertBackupAclBaseline(c.production.baseline,c.production.dumpSha256);
  const asSnapshot=value=>({runtimeName:c.plan.appName,databaseOwnerName:c.production.witness.ownerName,runtimeOid:c.setup.appOid,databaseOwnerOid:c.plan.ownerOid,
   entries:value.backupAcl,effectiveColumnPrivileges:value.backupColumns,effectiveTablePrivileges:value.appTablePrivileges.map(item=>({kind:item.kind,object:item.object,oid:item.objectOid,privilege:item.privilege,grantable:item.grantable}))});
  const now=asSnapshot(row),old=prior?asSnapshot(prior):now,allowedWindow=window(stage).eligible.map(item=>{const [name,column,privilege]=item.split('/');return {name,kind:'r',column,privilege};});
  require('./task16-window-acl-baseline.cjs').compareWindowAcl({baseline:c.production.baseline,before:old,after:now,stage,phase,
   allowedBefore:c.production.allowedBefore[stage],allowedWindow,...(c.production.syntheticWindow?{syntheticWindow:c.production.syntheticWindow}: {})});
  need(tableReads.every(item=>row.appTablePrivileges.some(actual=>equal(actual,item))));
 }else need(equal(row.appTablePrivileges,tableReads));
 reason='TARGETS';
 const expectedTargets=[];for(const t of cfg.targets){const roles=t.recipients==='file'?[...cfg.fileCallerOids,c.setup.appOid]:[c.setup.appOid];for(const roleOid of new Set(roles))if(roleOid!==c.plan.actorOid)expectedTargets.push({kind:t.kind,object:t.table,member:t.member,privilege:t.privilege,roleOid});}
 const key=t=>JSON.stringify([t.kind,t.object,t.member,t.privilege,Number(t.roleOid)]);
 const unique=[...new Map(expectedTargets.map(t=>[key(t),t])).values()].sort((a,b)=>{for(const k of ['kind','object','member','privilege'])if(a[k]!==b[k])return a[k]<b[k]?-1:1;return Number(a.roleOid)-Number(b.roleOid);});
 need(Array.isArray(row.targets)&&row.targets.length===unique.length);
 row.targets.forEach((t,i)=>{keys(t,['kind','object','member','privilege','roleOid','objectOid','attnum','typeOid','catalogXmin','effective','grantable','direct']);need(equal(Object.fromEntries(['kind','object','member','privilege','roleOid'].map(k=>[k,t[k]])),unique[i])&&oid(t.objectOid)&&Number.isInteger(t.attnum)&&(t.kind==='column'?t.attnum>0&&t.attnum<=32767&&oid(t.typeOid):t.attnum===0&&t.typeOid==='0')&&txid(t.catalogXmin)&&BigInt(t.catalogXmin)<=0xffffffffn&&typeof t.effective==='boolean'&&t.grantable===false&&Array.isArray(t.direct)&&t.direct.every(a=>equal(a,[c.plan.actorOid,t.roleOid,t.privilege,false]))&&t.direct.length<=1);if(phase!=='before')need(t.effective===true);});
 reason='REQUIRED_COLUMNS';
 const required=cfg.required.slice().sort();need(Array.isArray(row.required)&&row.required.length===required.length);
 row.required.forEach((r,i)=>{keys(r,['key','objectOid','attnum','typeOid','effective']);need(r.key===required[i]&&oid(r.objectOid)&&Number.isInteger(r.attnum)&&r.attnum>0&&r.attnum<=32767&&oid(r.typeOid)&&typeof r.effective==='boolean'&&(r.effective===true||phase==='before'&&window(stage).eligible.includes(r.key)));});
 reason='LOCKS';
 need(equal(row.locks,cfg.locks.slice().sort().map(table=>({table,effective:true}))));
 reason='TRANSACTION';
 if(phase==='before')need(row.writeXid===null&&row.commitStatus===null&&prior===undefined);
 else{
  reason='CONTINUITY';
  need(prior&&equal(prior.scope,{...row.scope,phase:phase==='staged'?'before':'staged'}));
  need(Array.isArray(row.routines)&&row.routines.length===cfg.routines.length&&Array.isArray(row.triggers)&&row.triggers.length===cfg.triggers.length);
 const routineOids=new Map();
 row.routines.forEach((r,i)=>{
  const expected={...cfg.routines[i],oid:r.oid,ownerOid:c.plan.actorOid,namespaceOid:c.plan.namespaceOid};
  need(oid(r.oid)&&equal(r,expected));routineOids.set(r.signature,r.oid);
 });
 row.triggers.forEach((t,i)=>{
  const expected={...cfg.triggers[i],oid:t.oid,relationOid:t.relationOid,routineOid:routineOids.get(cfg.triggers[i].signature)};
  need(oid(t.oid)&&oid(t.relationOid)&&oid(t.routineOid)&&equal(t,expected));
 });
 for(const key of ['roleSha256','catalogSha256','protectedAclSha256','ledger','pending','app','routines','triggers'])need(equal(prior[key],row[key]));
  need(equal(Object.fromEntries(Object.entries(prior.identity).filter(([k])=>!['backendPid','backendStart','readOnly'].includes(k))),Object.fromEntries(Object.entries(id).filter(([k])=>!['backendPid','backendStart','readOnly'].includes(k)))));
  need(equal(prior.required.map(({effective,...r})=>r),row.required.map(({effective,...r})=>r))&&equal(prior.locks,row.locks));
  if(phase==='staged'){
   need(txid(row.writeXid)&&row.commitStatus===null);
   const catalogKey=t=>JSON.stringify([t.kind,t.objectOid,t.attnum]);
   const touched=new Set(prior.targets.filter(t=>!t.effective).map(catalogKey));
   row.targets.forEach((t,i)=>{const before=prior.targets[i];need(equal({...t,effective:before.effective,direct:before.direct,catalogXmin:before.catalogXmin},before)&&equal(t.direct,before.effective?before.direct:[[c.plan.actorOid,t.roleOid,t.privilege,false]])&&t.catalogXmin===(touched.has(catalogKey(t))?(BigInt(row.writeXid)&0xffffffffn).toString():before.catalogXmin));});
   row.bindings.forEach((b,i)=>{const before=prior.bindings[i];need(equal({...b,rows:before.rows},before));if(stage===213&&[206,207,209].map(n=>BINDINGS.find(r=>r[0]===n)[1]).includes(b.name))need(before.rows.length===0&&b.rows.length===1&&b.rows[0].xmin===(BigInt(row.writeXid)&0xffffffffn).toString());else need(equal(b,before));});
  }else{
   need(txid(prior.writeXid)&&row.writeXid===null&&row.commitStatus==='committed'&&(id.backendPid!==prior.identity.backendPid||id.backendStart!==prior.identity.backendStart)&&equal(row.bindings,prior.bindings)&&equal(row.targets,prior.targets)&&equal(row.required,prior.required));
  }
 }
 return row;
 }catch(error){if(error&&typeof error==='object'&&!types.isProxy(error))validationReasons.set(error,reason);throw error;}
}
function normalizePreimage(value){return {...value,identity:Object.fromEntries(Object.entries(value.identity).filter(([key])=>!['backendPid','backendStart','readOnly'].includes(key))),writeXid:null};}
function stagedWindowGuard(c,stage,before){
 if(stage===213)return '';
 const stable=['roleSha256','catalogSha256','protectedAclSha256','ledger','pending','app','routines','triggers','bindings','appTablePrivileges','locks'];
 const tests=stable.map(key=>`a->${quote(key)} IS DISTINCT FROM b->${quote(key)}`).join(' OR\n');
 const extra=c.production?`
 OR EXISTS(SELECT value FROM jsonb_array_elements(b->'backupAcl') EXCEPT SELECT value FROM jsonb_array_elements(a->'backupAcl'))
 OR EXISTS(SELECT 1 FROM (SELECT value FROM jsonb_array_elements(a->'backupAcl') EXCEPT SELECT value FROM jsonb_array_elements(b->'backupAcl')) changed
  WHERE NOT EXISTS(SELECT 1 FROM jsonb_array_elements(b->'targets') t WHERE t->>'kind'='column' AND t->>'roleOid'=${quote(c.setup.appOid)} AND NOT (t->>'effective')::boolean
   AND changed.value->>'objectOid'=t->>'objectOid' AND changed.value->>'name'=t->>'object' AND changed.value->>'kind'='r' AND changed.value->>'column'=t->>'member'
   AND changed.value->>'privilege'=t->>'privilege' AND changed.value->>'ownerOid'=${quote(c.plan.actorOid)} AND changed.value->>'grantorOid'=${quote(c.plan.actorOid)}
   AND changed.value->>'ownerName'=${quote(c.production.witness.ownerName)} AND changed.value->>'grantorName'=${quote(c.production.witness.ownerName)} AND changed.value->'grantable'='false'::jsonb))
 OR EXISTS(SELECT value FROM jsonb_array_elements(b->'backupColumns') EXCEPT SELECT value FROM jsonb_array_elements(a->'backupColumns'))
 OR EXISTS(SELECT 1 FROM (SELECT value FROM jsonb_array_elements(a->'backupColumns') EXCEPT SELECT value FROM jsonb_array_elements(b->'backupColumns')) changed
  WHERE NOT EXISTS(SELECT 1 FROM jsonb_array_elements(b->'targets') t WHERE t->>'kind'='column' AND NOT (t->>'effective')::boolean
   AND changed.value->>'oid'=t->>'objectOid' AND changed.value->>'object'=t->>'object' AND changed.value->>'column'=t->>'member'
   AND changed.value->>'privilege'=t->>'privilege' AND changed.value->'grantable'='false'::jsonb))`:'';
 return `DO $tail_postimage$ DECLARE b jsonb:=${quote(JSON.stringify(before))}::jsonb; a jsonb; BEGIN
 SELECT result INTO STRICT a FROM pg_temp.jg_tail_staged;
 IF ${tests}
 OR ((a->'identity')-ARRAY['backendPid','backendStart','readOnly']) IS DISTINCT FROM ((b->'identity')-ARRAY['backendPid','backendStart','readOnly'])
 OR a->'scope' IS DISTINCT FROM jsonb_set(b->'scope','{phase}','"staged"'::jsonb)
 OR a->>'writeXid' IS DISTINCT FROM pg_current_xact_id()::text OR a->'commitStatus' IS DISTINCT FROM 'null'::jsonb
 OR jsonb_array_length(a->'targets')<>jsonb_array_length(b->'targets')
 OR EXISTS(SELECT 1 FROM jsonb_array_elements(b->'targets') WITH ORDINALITY x(old,n) JOIN jsonb_array_elements(a->'targets') WITH ORDINALITY y(now,n) USING(n)
  WHERE (x.old-ARRAY['effective','direct','catalogXmin']) IS DISTINCT FROM (y.now-ARRAY['effective','direct','catalogXmin'])
   OR y.now->'effective' IS DISTINCT FROM 'true'::jsonb OR y.now->'grantable' IS DISTINCT FROM 'false'::jsonb
   OR y.now->'direct' IS DISTINCT FROM CASE WHEN (x.old->>'effective')::boolean THEN x.old->'direct' ELSE jsonb_build_array(jsonb_build_array(${quote(c.plan.actorOid)},x.old->>'roleOid',x.old->>'privilege',false)) END
   OR y.now->>'catalogXmin' IS DISTINCT FROM CASE WHEN EXISTS(SELECT 1 FROM jsonb_array_elements(b->'targets') t WHERE NOT (t->>'effective')::boolean AND t->>'kind'=x.old->>'kind' AND t->>'objectOid'=x.old->>'objectOid' AND t->>'attnum'=x.old->>'attnum') THEN (pg_current_xact_id()::text::numeric % 4294967296)::text ELSE x.old->>'catalogXmin' END)
 OR jsonb_array_length(a->'required')<>jsonb_array_length(b->'required')
 OR EXISTS(SELECT 1 FROM jsonb_array_elements(b->'required') WITH ORDINALITY x(old,n) JOIN jsonb_array_elements(a->'required') WITH ORDINALITY y(now,n) USING(n)
  WHERE (x.old-'effective') IS DISTINCT FROM (y.now-'effective') OR y.now->'effective' IS DISTINCT FROM 'true'::jsonb)
 ${extra}
 THEN RAISE EXCEPTION 'TASK16_TAIL_POSTIMAGE'; END IF; END $tail_postimage$;`;
}
function renderSupply(c,stage,before){
 verifyMaterials();validateRow(before,c,stage,'before');const observed=projection(c,stage,'before');
 let body;
 if(stage===213){
  const material=technicalProfiles.projectTechnicalSql(c.plan,fs.readFileSync(path.join(__dirname,'local-staged-tail-post213.sql'),'utf8'),'post213');
  body=material.sql;
  const prefix=c.migrations.slice(0,213).map(r=>`(${quote(r.name)},${quote(r.sha256)})`).join(',\n');
  need(body.split('__PREFIX213__').length===3);body=body.replaceAll('__PREFIX213__',prefix).replaceAll('__APP_LITERAL__',quote(c.plan.appName));
  const settings={database_name:c.plan.database,database_oid:c.plan.databaseOid,owner_role:technicalProfiles.planProfile(c.plan)?.owner??'jiangkong',application_role:c.plan.appName};
  const setup=Object.entries(settings).map(([key,value])=>`PERFORM set_config('jg.post213_${key}',${quote(value)},true);`).join('\n');
  body=`DO $tail_settings$ BEGIN ${setup}\nPERFORM set_config('jg.post213_pending_sha256',${quote(before.pending.sha256)},true); END $tail_settings$;\n`+body;
 }else{
  body=`DO $tail_columns$ DECLARE tail_target record; BEGIN
   FOR tail_target IN SELECT x.* FROM jsonb_to_recordset(${quote(JSON.stringify(before.targets.filter(t=>!t.effective)))}::jsonb)
    AS x(kind text,object text,member text,privilege text,"roleOid" text,"objectOid" text,attnum integer,"typeOid" text,"catalogXmin" text,effective boolean,grantable boolean,direct jsonb)
   LOOP
    IF tail_target.kind<>'column' OR tail_target."roleOid"<>${quote(c.setup.appOid)} OR tail_target.privilege NOT IN ('SELECT','UPDATE')
    THEN RAISE EXCEPTION 'local tail target changed'; END IF;
    EXECUTE format('GRANT %s (%I) ON TABLE public.%I TO %I',tail_target.privilege,tail_target.member,tail_target.object,${quote(c.plan.appName)});
   END LOOP;
  END $tail_columns$;`;
 }
 const exclusive=stage===213?['jg_contract_direct_review_retention_binding_v1','jg_contract_direct_archive_binding_v1','jg_contract_direct_archive_retention_binding_v1']: [...new Set(targets(stage).map(t=>t.table))];
 const shared=stage===213?['jg_contract_direct_pending_binding_v1','Contract','ContractVersion','Project','ContractEconomicReview','ContractEconomicReviewFileReference','FileObject','ContractArchiveFile','ContractArchiveEvidenceFile','ContractDraftAttachment','PaymentTermsVersion','PaymentTermsStage','ProjectAffiliateAssignment','OperatingFact','OperatingImpactEntry']: [...new Set([...window(stage).required.map(x=>x.split('/')[0]),...config(c,stage,'before').bindings.map(x=>x.name)])].filter(x=>!exclusive.includes(x));
 const relation=name=>'public."'+name.replaceAll('"','""')+'"';
 const locks=`LOCK TABLE ${exclusive.slice().sort().map(relation).join(',')} IN ACCESS EXCLUSIVE MODE;\nLOCK TABLE ${shared.slice().sort().map(relation).join(',')} IN SHARE MODE;`;
 let script=`-- local-tail ${stage} supply\nBEGIN ISOLATION LEVEL SERIALIZABLE;\nSET LOCAL search_path=pg_catalog,pg_temp;\nSET LOCAL lock_timeout='5s';\nSET LOCAL statement_timeout='20s';\nLOCK TABLE public._prisma_migrations IN SHARE MODE;\n${locks}
 DO $tail_preimage$ DECLARE tail_observed jsonb; BEGIN
 SELECT q.result INTO STRICT tail_observed FROM (${observed}) q;
 tail_observed:=jsonb_set(tail_observed,'{identity}',(tail_observed->'identity')-'backendPid'-'backendStart'-'readOnly');
 tail_observed:=jsonb_set(tail_observed,'{writeXid}','null'::jsonb);
 IF tail_observed IS DISTINCT FROM ${quote(JSON.stringify(normalizePreimage(before)))}::jsonb THEN RAISE EXCEPTION 'local tail preimage changed'; END IF;
 PERFORM pg_current_xact_id();
 END $tail_preimage$;
 ${body}
 ${stage===213?`${projection(c,stage,'staged')};`:`CREATE TEMP TABLE jg_tail_staged ON COMMIT DROP AS ${projection(c,stage,'staged')};\n${stagedWindowGuard(c,stage,before)}\nSELECT result FROM pg_temp.jg_tail_staged;`}
 COMMIT;\n`;
 if(c.production){
  const w=tailWitness(c);
  script=script.replace('BEGIN ISOLATION LEVEL SERIALIZABLE;',`BEGIN ISOLATION LEVEL SERIALIZABLE;\n${w.setup}\nSET SESSION AUTHORIZATION "${c.production.witness.ownerName}";\n${w.guard}`)+
   `RESET SESSION AUTHORIZATION;\n${w.cleanup}`;
 }
 need(Buffer.byteLength(script)<=(c.production?16:2)*1024*1024&&!script.includes('\0'));return script;
}
const failures=new WeakMap();
function localTailFailureDiagnostic(error){return failures.get(error)??null;}
function createLocalTailQualification(input,ports){
 return createTailQualification(context(input),ports,WINDOWS);
}
function createTailQualification(c,ports,stages){
 need(ports&&!types.isProxy(ports)&&Object.getPrototypeOf(ports)===Object.prototype);
 const ds=Object.getOwnPropertyDescriptors(ports);need(equal(Reflect.ownKeys(ds).sort(),!c.production&&technicalProfiles.planProfile(c.plan)?['read','recordMaterial','write']:['read','write'])&&Object.values(ds).every(d=>Object.hasOwn(d,'value')&&typeof d.value==='function'&&!types.isProxy(d.value)));
 const read=ds.read.value,write=ds.write.value;let next=0,stopped=false,busy=false;
 return Object.freeze({async qualify(stage){
  if(stopped||busy||stages[next]!==stage){stopped=true;throw new Error('LOCAL_MIGRATION_TAIL_QUALIFICATION');}busy=true;
  let phase='BEFORE',kind='NODE_PROOF',reason='READ_PREPARE';
  try{
   const beforeSql=readSql(c,stage,'before');reason='READ_RESULT';kind='RESOURCE_PORT';const beforeData=await read(`tail${stage}-before`,beforeSql);kind='NODE_PROOF';need(!stopped);
   reason='BEFORE_VALIDATE';const before=validateRow(beforeData,c,stage,'before');
   if(stage===213&&ds.recordMaterial)ds.recordMaterial.value({...technicalProfiles.projectTechnicalSql(c.plan,fs.readFileSync(path.join(__dirname,'local-staged-tail-post213.sql'),'utf8'),'post213'),kind:'post213'});
   phase='SUPPLY';reason='SUPPLY_PREPARE';const supplySql=renderSupply(c,stage,before);reason='SUPPLY_RESULT';kind='RESOURCE_PORT';const stagedData=await write(`tail${stage}-supply`,supplySql);kind='NODE_PROOF';need(!stopped);
   reason='SUPPLY_VALIDATE';const staged=validateRow(stagedData,c,stage,'staged',before);
   phase='READBACK';reason='READ_PREPARE';const afterSql=readSql(c,stage,'committed',staged.writeXid);reason='READ_RESULT';kind='RESOURCE_PORT';const afterData=await read(`tail${stage}-readback`,afterSql);kind='NODE_PROOF';need(!stopped);
   reason='READBACK_VALIDATE';const after=validateRow(afterData,c,stage,'committed',staged);
   next++;return Object.freeze({status:'LOCAL_TECHNICAL_TAIL_COMMIT_READBACK',stage,writeXid:staged.writeXid,readerPid:after.identity.backendPid,executionAllowed:false,nativeAdmission:false});
  }catch(error){
   stopped=true;
   // Only source-created fixed diagnostics are projected, never Error.message/SQL.
   if(error&&!types.isProxy(error)){
    const declared=Object.getOwnPropertyDescriptor(error,'localMigrationFailureKind');
    if(declared&&Object.hasOwn(declared,'value')&&['RESOURCE_PORT','NODE_PROOF'].includes(declared.value))kind=declared.value;
   }
   const category=validationReasons.get(error);
   if(category)reason=`${phase}_VALIDATE_${category}`;
   const diagnostic=Object.freeze({stage:`TAIL${stage}_${phase}`,kind,reason});
   const failure=new Error(`LOCAL_MIGRATION_${diagnostic.stage}_${kind}`);failures.set(failure,diagnostic);throw failure;
  }finally{
   if(c.production?.peerTarget)frozenTailReads.delete(c.production.peerTarget.baseline);
   busy=false;
  }
 }});
}
function createCurrent261AuthOnlyTailSupply(token,input,ports){
 need(arguments.length===3);
 const profile=require('./local-staged-current259-profile.cjs').resolveCurrent261AuthOnlyDiagnosticProfile(token);
 need(profile.id==='CURRENT261_AUTH_ONLY_DIAGNOSTIC_V1'&&profile.executionPurpose==='AUTH_ONLY_DIAGNOSTIC'&&profile.sqlMaterialProfileId==='CURRENT259_OWNED_TECHNICAL_V1');
 const base=context(input);need(base.plan.resourceRunId===profile.runId&&base.plan.database===profile.database&&equal(base.migrations,profile.ledger.slice(0,259).map(({name,sha256})=>({name,sha256}))));
 const original=createLocalTailQualification(input,ports),c=Object.freeze({...base,authOnlyFutureColumns:true});
 need(ports&&!types.isProxy(ports));const ds=Object.getOwnPropertyDescriptors(ports);
 need(equal(Reflect.ownKeys(ds).sort(),['read','recordMaterial','write'])&&Object.values(ds).every(d=>Object.hasOwn(d,'value')&&typeof d.value==='function'&&!types.isProxy(d.value)));
 const read=ds.read.value,write=ds.write.value;let used=false;
 return Object.freeze({async supplyRequired(){
  need(arguments.length===0&&!used);used=true;profile.check();
  // Genuine original post213 installers remain mandatory; future column grants
  // are the same pinned finite material, on objects already present at213.
  await original.qualify(213);profile.check();
  const before=validateRow(await read('auth213-columns-before',readSql(c,0,'before')),c,0,'before');profile.check();
  const staged=validateRow(await write('auth213-columns-supply',renderSupply(c,0,before)),c,0,'staged',before);profile.check();
  const after=validateRow(await read('auth213-columns-readback',readSql(c,0,'committed',staged.writeXid)),c,0,'committed',staged);profile.check();
  return Object.freeze({status:'CURRENT261_AUTH_ONLY_RUNTIME_COLUMNS_NOT_ADMISSION',executionPurpose:'AUTH_ONLY_DIAGNOSTIC',ledgerPrefix:213,writeXid:staged.writeXid,readerPid:after.identity.backendPid,executionAllowed:false,nativeAdmission:false,financialAcceptance:false});
 }});
}
function createProductionTailQualification(input,ports){
 need(arguments.length===2&&input&&Object.getPrototypeOf(input)===Object.prototype&&!types.isProxy(input));
 const {source,earlyReceipt,baseline,dumpSha256,app,appOid,fileCallerOids,namespaceOid,allowedBefore,syntheticWindow}=input;
 require('./task16-early-roles.cjs').assertEarlyRoles(earlyReceipt);
 require('./task16-backup-acl-baseline.cjs').assertBackupAclBaseline(baseline,dumpSha256);
 const id=earlyReceipt.identity,{isExactCurrentArchiveProfile}=require('./task16-current259-profile.cjs');
 need(source&&isExactCurrentArchiveProfile(source.profile)&&source.candidateSha===source.profile.candidateSha&&
  source.sourceSealSha256===source.profile.sealSha256&&hash(JSON.stringify(source.profile.ledger))===source.profile.ledgerSha256&&
  source.candidateSha===earlyReceipt.sourceSha&&baseline.runtimeName===app?.name&&baseline.databaseOwnerName===id.ownerName&&
  ['ONLINE_REHEARSAL_ONLY','SYNTHETIC_TEST_ONLY','FROZEN_BACKUP'].includes(baseline.scope)&&(baseline.scope==='FROZEN_BACKUP'||(/^(?:rehearsal|jg_task01_[a-f0-9]{32})$/u).test(id.database)));
 need(oid(id.ownerOid)&&oid(id.adminOid)&&id.ownerOid!==id.adminOid&&oid(id.databaseOid)&&oid(namespaceOid)&&oid(appOid)&&
  typeof id.systemIdentifier==='string'&&/^[1-9][0-9]{0,19}$/u.test(id.systemIdentifier)&&Number.isInteger(id.serverPort)&&id.serverPort>1024&&id.serverPort<=65535&&
  /^[a-z_][a-z0-9_]{0,62}$/u.test(id.ownerName)&&Array.isArray(fileCallerOids)&&fileCallerOids.length>0&&
  fileCallerOids.every((v,i)=>Number.isInteger(v)&&v>0&&v<=0xffffffff&&(!i||fileCallerOids[i-1]<v)));
 const expectedApp=frozen(app);keys(expectedApp,['oid','name','login','limit','passwordAbsent','superuser','inherit','createRole','createDb','replication','bypassRls','memberships','createSchema']);
 need(expectedApp.oid===appOid&&/^[a-z_][a-z0-9_]{0,62}$/u.test(expectedApp.name)&&expectedApp.login===true&&Number.isInteger(expectedApp.limit)&&expectedApp.limit>=-1&&expectedApp.limit<=100&&
  typeof expectedApp.passwordAbsent==='boolean'&&['superuser','inherit','createRole','createDb','replication','bypassRls','createSchema'].every(k=>expectedApp[k]===false)&&expectedApp.memberships===0);
 const all=source.profile.ledger;need(all.length>=259&&Array.isArray(allowedBefore)&&allowedBefore.length===3);
 for(const r of all.slice(0,259))need(hash(fs.readFileSync(path.join(__dirname,'migrations',r.name,'migration.sql')))===r.sha256);
 const beforeByStage=Object.freeze(Object.fromEntries([215,218,221].map((stage,i)=>[stage,frozen(allowedBefore[i])])));
 const {randomUUID,randomBytes}=require('node:crypto');
 const plan=Object.freeze({database:id.database,databaseOid:id.databaseOid,namespaceOid,actorOid:id.ownerOid,ownerOid:id.ownerOid,
  systemIdentifier:id.systemIdentifier,runId:randomUUID(),nonce:randomBytes(32).toString('hex'),appName:expectedApp.name});
 const setup=Object.freeze({appOid,fileCallerOids:Object.freeze([...fileCallerOids])});
 const witness=Object.freeze({ownerName:id.ownerName,ownerOid:id.ownerOid,databaseOid:id.databaseOid,systemIdentifier:id.systemIdentifier,
  adminOid:id.adminOid,roles:[{name:expectedApp.name,oid:appOid,login:true,limit:expectedApp.limit,password:expectedApp.passwordAbsent?'absent':'scram',xmin:null}]});
 if(syntheticWindow!==undefined){need(baseline.scope==='SYNTHETIC_TEST_ONLY'&&syntheticWindow.source===source&&syntheticWindow.earlyReceipt===earlyReceipt&&equal(syntheticWindow.identity,id));
  require('./task16-frozen-prefix203.cjs').assertSyntheticWindowProof(syntheticWindow.proof,{source,baseline,identity:id,earlyReceipt});}
 let recoveryRollback=null;
 if(baseline.syntheticExpenseMode==='recovery'){
  need(baseline.scope==='SYNTHETIC_TEST_ONLY'&&syntheticWindow!==undefined);
  const expected=require('./task16-backup-acl-baseline.cjs').syntheticRecoveryExpectedLedger(baseline,id,source,213);
  const rolled=expected.filter(row=>row.finished===false&&row.rolledBack===true);
  need(rolled.length===1);recoveryRollback=rolled[0];
 }
 // A captured frozen baseline resolves to the actual supervisor-issued peer target. Ordinary
 // rehearsal and synthetic grants keep their existing administrator TLS connection.
 const peerTarget=baseline.scope==='FROZEN_BACKUP'
  ? require('./task16-backup-acl-baseline.cjs').frozenArchiveIsolation(baseline,id) : null;
 const production=Object.freeze({baseline,peerTarget,dumpSha256,app:expectedApp,allowedBefore:beforeByStage,witness,serverPort:id.serverPort,ledgerSha256:hash(JSON.stringify(all.slice(0,259))),...(syntheticWindow?{syntheticWindow}: {}),...(recoveryRollback?{recovery:Object.freeze({baseline,identity:id,source})}:{})});
 const c=Object.freeze({plan,setup,migrations:all.slice(0,259).map(r=>({name:r.name,sha256:r.sha256})),ledger:all.slice(0,259),rollback:recoveryRollback,requireSingleRollback:Boolean(recoveryRollback),production});
 return createTailQualification(c,ports,[215,218,221]);
}
module.exports={claimFrozenTailRead,createLocalTailQualification,createCurrent261AuthOnlyTailSupply,createProductionTailQualification,localTailFailureDiagnostic};
