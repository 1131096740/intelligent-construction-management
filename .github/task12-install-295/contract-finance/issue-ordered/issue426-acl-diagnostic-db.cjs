'use strict';
const assert = require('node:assert/strict');
const groups = require('./issue426-diagnostic-read-groups.json');
const role = 'jg_task01_runtime';
const entries = Object.entries(groups).flatMap(([table, columns]) => columns.map(column => ({table,column})));
for (const {table,column} of entries) {
  assert.match(table, /^[A-Za-z][A-Za-z0-9]*$/u);
  assert.match(column, /^[A-Za-z][A-Za-z0-9]*$/u);
  assert.notEqual(table, 'PaymentExecutionCorrection');
}
const values = entries.map(({table,column},i)=>`('${table}','${column}',${i})`).join(',');
const snapshotSql = `SELECT x.t AS "table", x.c AS "column",
  has_column_privilege('${role}',format('public.%I',x.t),x.c,'SELECT') AS allowed,
  has_column_privilege('${role}',format('public.%I',x.t),x.c,'SELECT WITH GRANT OPTION') AS grantable,
  has_table_privilege('${role}',format('public.%I',x.t),'SELECT') AS "tableAllowed",
  EXISTS (SELECT 1 FROM pg_class cls JOIN pg_namespace n ON n.oid=cls.relnamespace
    CROSS JOIN LATERAL aclexplode(coalesce(cls.relacl,acldefault('r',cls.relowner))) acl
    WHERE n.nspname='public' AND cls.relname=x.t AND acl.grantee=0 AND acl.privilege_type='SELECT') OR
  EXISTS (SELECT 1 FROM pg_class cls JOIN pg_namespace n ON n.oid=cls.relnamespace
    JOIN pg_attribute a ON a.attrelid=cls.oid AND a.attname=x.c
    CROSS JOIN LATERAL aclexplode(a.attacl) acl
    WHERE n.nspname='public' AND cls.relname=x.t AND acl.grantee=0 AND acl.privilege_type='SELECT') AS "publicAllowed"
  FROM (VALUES ${values}) AS x(t,c,i) ORDER BY x.i`;
function validate(rows) {
  assert.equal(rows.length,entries.length);
  rows.forEach((row,i)=>{
    assert.equal(row.table,entries[i].table); assert.equal(row.column,entries[i].column);
    assert.equal(typeof row.allowed,'boolean'); assert.equal(row.grantable,false);
    assert.equal(row.tableAllowed,false); assert.equal(row.publicAllowed,false);
  });
}
function command(before, object, action) {
  validate(before); assert.ok(Object.hasOwn(groups,object)); assert.ok(action==='GRANT'||action==='REVOKE');
  const columns=before.filter(row=>row.table===object&&!row.allowed).map(row=>row.column);
  return {columns,sql:columns.length ? `${action} SELECT (${columns.map(x=>`"${x}"`).join(',')}) ON public."${object}" ${action==='GRANT'?'TO':'FROM'} ${role}` : null};
}
module.exports={groups,entries,snapshotSql,validate,command};
