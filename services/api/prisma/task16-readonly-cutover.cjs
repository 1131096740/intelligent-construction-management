'use strict';
// Narrow, read-only continuity check over existing accounting and file metadata.
// It does not verify object-store bytes, tables created after the baseline, or every ledger.
let cachedResource;
const getResource=()=>cachedResource??=require('./task16-backup-acl-baseline.cjs');
const {isDeepStrictEqual}=require('node:util');
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const tables=Object.freeze(['Project','Contract','ContractVersion','ContractDraftAttachment','Settlement','SettlementLine',
 'SettlementArchiveFile','PaymentRequest','PaymentExecution','OperatingFact','OperatingImpactEntry','FileObject']);
const proofs=new WeakMap(),need=v=>{if(!v)throw Error('TASK16_READONLY_CUTOVER');};
const quote=s=>"'"+s.replaceAll("'","''")+"'",ident=s=>'"'+s.replaceAll('"','""')+'"';
function read(isolation,sql,resource=getResource()){
 const out=resource.runBackupAclTargetSql(isolation.baseline,isolation.identity,'admin',`BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;\n${sql}\nROLLBACK;`);
 try{return JSON.parse(out);}catch{throw Error('TASK16_READONLY_CUTOVER');}
}
function metadata(isolation){
 const names=tables.map(quote).join(',');
 const rows=read(isolation,`SELECT coalesce(json_agg(json_build_object('name',c.relname,'columns',
  (SELECT json_agg(a.attname ORDER BY a.attnum) FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped)) ORDER BY c.relname COLLATE "C"),'[]'::json)
  FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p') AND c.relname IN (${names});`);
 need(Array.isArray(rows)&&rows.length===tables.length&&new Set(rows.map(r=>r.name)).size===tables.length&&rows.every(r=>tables.includes(r.name)&&
  Array.isArray(r.columns)&&r.columns.length>0&&r.columns.every(s=>typeof s==='string'&&s.length>0&&s.length<=63)));
 return rows;
}
function snapshot(isolation,original,current){
 const sql=original.map(row=>{
  const now=current.find(item=>item.name===row.name);need(now&&row.columns.every(column=>now.columns.includes(column)));
  const added=now.columns.filter(column=>!row.columns.includes(column));
  const expr=`(to_jsonb(t)-ARRAY[${added.map(quote).join(',')}]::text[])`;
  return `SELECT ${quote(row.name)} AS name,count(*)::text AS count,encode(sha256(convert_to(coalesce(string_agg(${expr}::text,E'\\n' ORDER BY ${expr}::text),''),'UTF8')),'hex') AS digest FROM public.${ident(row.name)} t`;
 }).join(' UNION ALL ');
 return read(isolation,`SELECT coalesce(json_agg(row_to_json(q) ORDER BY q.name COLLATE "C"),'[]'::json) FROM (${sql}) q;`);
}
function captureReadonlyCutover(isolation){
 const resource=getResource();
 need(isolation&&isolation.baseline&&isolation.identity);resource.assertBackupAclTarget(isolation.baseline,isolation.identity);
 const original=metadata(isolation),values=snapshot(isolation,original,original);
 need(Array.isArray(values)&&values.length===tables.length&&values.every(row=>/^\d+$/u.test(row.count)&&/^[a-f0-9]{64}$/u.test(row.digest)));
 const proof=Object.freeze({status:'READONLY_BASELINE_CAPTURED_NOT_ADMISSION',executionAllowed:false});
 proofs.set(proof,{baseline:isolation.baseline,identity:isolation.identity,original,values});return proof;
}
function verifyReadonlyCutover(proof,isolation){
 const resource=getResource();
 const saved=proof&&proofs.get(proof);need(saved&&isolation&&saved.baseline===isolation.baseline&&saved.identity===isolation.identity);
 proofs.delete(proof);resource.assertBackupAclTarget(isolation.baseline,isolation.identity);
 const current=metadata(isolation),after=snapshot(isolation,saved.original,current);need(isDeepStrictEqual(after,saved.values));
 return Object.freeze({status:'READONLY_SELECTED_TABLES_MATCHED_NOT_ADMISSION',tables:tables.length,executionAllowed:false});
}
function registeredFileBindings(){
 const ts=require('typescript'),file=path.join(__dirname,'../src/file/file-business-binding.ts');
 const source=ts.createSourceFile(file,fs.readFileSync(file,'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 let declaration;
 for(const stmt of source.statements)if(ts.isVariableStatement(stmt))for(const item of stmt.declarationList.declarations)
  if(ts.isIdentifier(item.name)&&item.name.text==='NON_RECEIPT_FILE_BINDINGS'){need(!declaration);declaration=item;}
 need(declaration&&declaration.initializer&&ts.isAsExpression(declaration.initializer)&&ts.isArrayLiteralExpression(declaration.initializer.expression));
 const bindings=declaration.initializer.expression.elements.map(item=>{
  need(ts.isObjectLiteralExpression(item));const props={};
  for(const property of item.properties){need(ts.isPropertyAssignment(property)&&ts.isIdentifier(property.name)&&!Object.hasOwn(props,property.name.text));
   const key=property.name.text;need(['table','columns','rowIdColumn'].includes(key));
   if(key==='columns'){need(ts.isArrayLiteralExpression(property.initializer));props[key]=property.initializer.elements.map(v=>{need(ts.isStringLiteral(v));return v.text;});}
   else{need(ts.isStringLiteral(property.initializer));props[key]=property.initializer.text;}}
  need(typeof props.table==='string'&&Array.isArray(props.columns)&&props.columns.length>0&&[props.table,...props.columns].every(x=>/^[A-Za-z][A-Za-z0-9]*$/u.test(x)));
  return props;
 });
 const keys=bindings.flatMap(b=>b.columns.map(c=>`${b.table}.${c}`));need(new Set(keys).size===keys.length&&keys.length===103);return bindings;
}
function recoveredReferenceQueries(bindings,catalog){
 need(Array.isArray(bindings)&&Array.isArray(catalog));const available=new Map(catalog.map(x=>[x.name,new Set(x.columns)]));
 const has=(table,column)=>available.has(table)&&available.get(table).has(column);
 need(['id','bucket','objectKey','sizeBytes','contentSha256'].every(c=>has('FileObject',c)));
 const queries=[],omitted=[];
 const add=(table,column)=>{
  const label=table+'.'+column;
  if(!has(table,column)){omitted.push(label);return;}
  if(label==='ContractSignedChange.appendixFormalFileId'){
   need(has('ContractFormalFile','id')&&has('ContractFormalFile','fileId'));
   queries.push(`SELECT ${quote(label)} AS source,f."fileId"::text AS id FROM public.${ident(table)} x LEFT JOIN public."ContractFormalFile" f ON f."id"=x.${ident(column)} WHERE x.${ident(column)} IS NOT NULL`);
  }else queries.push(`SELECT ${quote(label)} AS source,x.${ident(column)}::text AS id FROM public.${ident(table)} x WHERE x.${ident(column)} IS NOT NULL`);
 };
 for(const binding of bindings)for(const column of binding.columns)add(binding.table,column);
 for(const [table,column] of [['SpotProcurementReceiptPhoto','originalFileId'],['SpotProcurementReceiptPhoto','watermarkedFileId'],['ContractEconomicReviewFileReference','fileId'],['FileObject','supersedesFileObjectId']])add(table,column);
 if(has('ContractGeneratedDocument','inputSnapshot')){
  queries.push(`SELECT 'ContractGeneratedDocument.inputSnapshot.templateFileId' AS source,CASE WHEN jsonb_typeof(x."inputSnapshot"::jsonb->'templateFileId')='string' THEN x."inputSnapshot"::jsonb->>'templateFileId' END AS id FROM public."ContractGeneratedDocument" x WHERE x."inputSnapshot"::jsonb ? 'templateFileId'`);
  queries.push(`SELECT 'ContractGeneratedDocument.inputSnapshot.attachmentFiles[].id' AS source,CASE WHEN jsonb_typeof(a.value)='object' AND jsonb_typeof(a.value->'id')='string' THEN a.value->>'id' END AS id FROM public."ContractGeneratedDocument" x CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(x."inputSnapshot"::jsonb->'attachmentFiles')='array' THEN x."inputSnapshot"::jsonb->'attachmentFiles' ELSE '[null]'::jsonb END) a(value) WHERE x."inputSnapshot"::jsonb ? 'attachmentFiles'`);
 }else omitted.push('ContractGeneratedDocument.inputSnapshot');
 need(queries.length>0);return {queries,omitted};
}
function privateBytes(file,limit){
 let fd;
 try{fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);const a=fs.fstatSync(fd);need(a.isFile()&&a.nlink===1&&a.uid===process.getuid()&&(a.mode&0o077)===0&&a.size<=limit);
  const data=fs.readFileSync(fd),b=fs.fstatSync(fd);need(a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeMs===b.mtimeMs&&a.ctimeMs===b.ctimeMs&&data.length===a.size);return data;
 }catch{throw Error('TASK16_READONLY_CUTOVER');}finally{if(fd!==undefined)fs.closeSync(fd);}
}
function privateDirectory(dir){
 try{const s=fs.lstatSync(dir);need(s.isDirectory()&&!s.isSymbolicLink()&&s.uid===process.getuid()&&(s.mode&0o077)===0&&fs.realpathSync(dir)===path.resolve(dir));}
 catch{throw Error('TASK16_READONLY_CUTOVER');}
}
function referenceCatalogSql(){
 const bindings=registeredFileBindings(),names=[...new Set(['FileObject','ContractFormalFile','ContractEconomicReviewFileReference','SpotProcurementReceiptPhoto','ContractGeneratedDocument',...bindings.map(x=>x.table)])];
 return `SELECT coalesce(json_agg(json_build_object('name',c.relname,'columns',(SELECT coalesce(json_agg(a.attname ORDER BY a.attnum),'[]'::json) FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped)) ORDER BY c.relname COLLATE "C"),'[]'::json) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p') AND c.relname IN (${names.map(quote).join(',')});`;
}
function verifyRecoveredReferences(isolation,{manifestPath,restoreRoot,manifestSha256,candidateSha,sourceCatalog},resource=getResource()){
 need(isolation&&isolation.baseline&&isolation.identity&&typeof manifestPath==='string'&&path.isAbsolute(manifestPath)&&typeof restoreRoot==='string'&&path.isAbsolute(restoreRoot)&&/^[a-f0-9]{64}$/u.test(manifestSha256)&&/^[a-f0-9]{40}$/u.test(candidateSha));
 resource.assertBackupAclTarget(isolation.baseline,isolation.identity);
 privateDirectory(restoreRoot);privateDirectory(path.join(restoreRoot,'blobs'));
 const digest=b=>createHash('sha256').update(b).digest('hex'),raw=privateBytes(manifestPath,32*1024*1024);
 need(digest(raw)===manifestSha256&&digest(privateBytes(path.join(restoreRoot,'private-object-backup-manifest.json'),32*1024*1024))===manifestSha256);
 let manifest;try{manifest=JSON.parse(raw);}catch{throw Error('TASK16_READONLY_CUTOVER');}need(manifest&&manifest.candidateSha===candidateSha&&manifest.captureScope==='complete-bucket'&&Array.isArray(manifest.objects));
 const objects=new Map(),checked=new Map();let deleteMarkers=0;
 for(const object of manifest.objects){
  need(object&&typeof object.bucket==='string'&&typeof object.objectKey==='string'&&Array.isArray(object.versions)&&Array.isArray(object.databaseFileIds));
  const key=JSON.stringify([object.bucket,object.objectKey]);need(!objects.has(key));objects.set(key,object);
  const ids=new Set();let latest=0;
  for(const version of object.versions){need(version&&typeof version.versionId==='string'&&version.versionId&&typeof version.isDeleteMarker==='boolean'&&typeof version.isLatest==='boolean');
   const k=JSON.stringify([version.isDeleteMarker,version.versionId]);need(!ids.has(k));ids.add(k);if(version.isLatest)latest++;
   if(version.isDeleteMarker){need(!Object.hasOwn(version,'blobName')&&!Object.hasOwn(version,'contentSha256')&&!Object.hasOwn(version,'sizeBytes'));deleteMarkers++;}
   else{
    need(Number.isSafeInteger(version.sizeBytes)&&version.sizeBytes>=0&&/^[a-f0-9]{64}$/u.test(version.contentSha256??'')&&version.blobName===version.contentSha256+'.blob');
    if(!checked.has(version.contentSha256)){const bytes=privateBytes(path.join(restoreRoot,'blobs',version.blobName),134217728);need(bytes.length===version.sizeBytes&&digest(bytes)===version.contentSha256);checked.set(version.contentSha256,version.sizeBytes);}
    else need(checked.get(version.contentSha256)===version.sizeBytes);
   }
  }need(latest===1);
 }
 const bindings=registeredFileBindings(),catalog=read(isolation,referenceCatalogSql(),resource);
 need(Array.isArray(sourceCatalog)&&isDeepStrictEqual(catalog,sourceCatalog));
 const {queries,omitted}=recoveredReferenceQueries(bindings,catalog);
 const review=catalog.find(x=>x.name==='ContractEconomicReviewFileReference');
 if(review){
  need(['fileId','bucket','objectKey','sizeBytes','contentSha256'].every(x=>review.columns.includes(x)));
  const result=read(isolation,`SELECT json_build_object('mismatches',count(*)) FROM public."ContractEconomicReviewFileReference" r LEFT JOIN public."FileObject" f ON f.id=r."fileId" WHERE f.id IS NULL OR r.bucket IS DISTINCT FROM f.bucket OR r."objectKey" IS DISTINCT FROM f."objectKey" OR r."sizeBytes" IS DISTINCT FROM f."sizeBytes" OR r."contentSha256" IS DISTINCT FROM f."contentSha256";`,resource);
  need(result&&result.mismatches===0);
 }
 const rows=read(isolation,`WITH refs AS (${queries.join(' UNION ALL ')}), joined AS (SELECT r.source,r.id,f.id AS matched,f.bucket,f."objectKey",f."sizeBytes",f."contentSha256" FROM refs r LEFT JOIN public."FileObject" f ON f.id=r.id) SELECT coalesce(json_agg(row_to_json(j) ORDER BY j.source COLLATE "C",j.id COLLATE "C"),'[]'::json) FROM joined j;`,resource);
 need(Array.isArray(rows)&&rows.length<=100000);
 for(const row of rows){
  need(row&&typeof row.source==='string'&&typeof row.id==='string'&&row.id&&row.matched===row.id&&typeof row.bucket==='string'&&typeof row.objectKey==='string'&&Number.isSafeInteger(row.sizeBytes)&&row.sizeBytes>=0&&/^[a-f0-9]{64}$/u.test(row.contentSha256??''));
  const object=objects.get(JSON.stringify([row.bucket,row.objectKey]));need(object&&object.databaseFileIds.includes(row.id));
  const current=object.versions.find(v=>v.isLatest);
  need(current&&!current.isDeleteMarker&&current.sizeBytes===row.sizeBytes&&current.contentSha256===row.contentSha256&&current.blobName===row.contentSha256+'.blob');
  need(checked.get(row.contentSha256)===row.sizeBytes);
 }
 resource.assertBackupAclTarget(isolation.baseline,isolation.identity);
 return Object.freeze({status:'RECOVERED_KNOWN_REFERENCES_CHECKED_NOT_ADMISSION',referenceCount:rows.length,verifiedBlobCount:checked.size,deleteMarkerCount:deleteMarkers,historicallyAbsentSourceCount:omitted.length,historicallyAbsentSources:Object.freeze([...omitted]),omittedSourceCount:0,executionAllowed:false});
}
module.exports=Object.freeze({captureReadonlyCutover,verifyReadonlyCutover,verifyRecoveredReferences,referenceCatalogSql});
