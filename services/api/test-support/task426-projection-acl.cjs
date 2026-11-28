'use strict';
const assert = require('node:assert/strict');
async function withProjectionAcl({owner, entries, run, restored}) {
  assert.ok(entries.every(({table,column})=>/^[A-Za-z][A-Za-z0-9]*$/u.test(table) && /^[A-Za-z][A-Za-z0-9]*$/u.test(column) && table!=='PaymentExecutionCorrection'));
  const values=entries.map(({table,column},index)=>`('${table}','${column}',${index})`).join(',');
  const snapshot=()=>owner.$queryRawUnsafe(`SELECT v.t AS table_name,v.c AS column_name,has_column_privilege('jg_task01_runtime',format('public.%I',v.t),v.c,'SELECT') AS allowed FROM (VALUES ${values}) AS v(t,c,i) ORDER BY v.i`);
  const before=await snapshot(), groups=new Map(), installed=[];
  for(const row of before.filter(row=>!row.allowed)) groups.set(row.table_name,[...(groups.get(row.table_name)??[]),row.column_name]);
  let failure;
  try {
    for(const [table,columns] of groups){await owner.$executeRawUnsafe(`GRANT SELECT (${columns.map(c=>`"${c}"`).join(',')}) ON public."${table}" TO jg_task01_runtime`);installed.push([table,columns]);}
    return await run();
  } catch(error){failure=error;throw error;}
  finally {
    try {
      for(const [table,columns] of installed.reverse()) await owner.$executeRawUnsafe(`REVOKE SELECT (${columns.map(c=>`"${c}"`).join(',')}) ON public."${table}" FROM jg_task01_runtime`);
      assert.deepStrictEqual(await snapshot(),before); restored();
    } catch(error){if(!failure)throw error;}
  }
}
module.exports={withProjectionAcl};
