'use strict';

const assert = require('node:assert/strict');
const manifest = require('./issue426-company-read-acl.json');
const role = 'jg_task01_runtime';
const entries = Object.entries({ SELECT: manifest.select, INSERT: manifest.insert }).flatMap(([privilege, tables]) =>
  Object.entries(tables).flatMap(([table, columns]) => columns.map(column => ({ table, column, privilege }))));
for (const { table, column, privilege } of entries) {
  assert.match(table, /^[A-Za-z][A-Za-z0-9]*$/u);
  assert.match(column, /^[A-Za-z][A-Za-z0-9]*$/u);
  assert.ok(privilege === 'SELECT' || (privilege === 'INSERT' && table === 'AuditLog'));
  assert.notEqual(table, 'PaymentExecutionCorrection');
}
assert.equal(new Set(entries.map(row => `${row.table}:${row.column}:${row.privilege}`)).size, entries.length);
const values = entries.map(({ table, column, privilege }, index) => `('${table}','${column}','${privilege}',${index})`).join(',');
const snapshotSql = `SELECT coalesce(json_agg(json_build_object('table',x.t,'column',x.c,'privilege',x.p,
  'allowed',has_column_privilege('${role}', format('public.%I',x.t),x.c,x.p),
  'grantable',has_column_privilege('${role}', format('public.%I',x.t),x.c,x.p || ' WITH GRANT OPTION'),
  'tableAllowed',has_table_privilege('${role}', format('public.%I',x.t),x.p),
  'publicAllowed', EXISTS (SELECT 1 FROM pg_class cls JOIN pg_namespace n ON n.oid=cls.relnamespace
    CROSS JOIN LATERAL aclexplode(coalesce(cls.relacl,acldefault('r',cls.relowner))) acl
    WHERE n.nspname='public' AND cls.relname=x.t AND acl.grantee=0 AND acl.privilege_type=x.p)
    OR EXISTS (SELECT 1 FROM pg_class cls JOIN pg_namespace n ON n.oid=cls.relnamespace
      JOIN pg_attribute a ON a.attrelid=cls.oid AND a.attname=x.c
      CROSS JOIN LATERAL aclexplode(a.attacl) acl
      WHERE n.nspname='public' AND cls.relname=x.t AND acl.grantee=0 AND acl.privilege_type=x.p)
) ORDER BY x.i),'[]'::json) FROM (VALUES ${values}) AS x(t,c,p,i);`;
function validateSnapshot(rows) {
  assert.equal(rows.length, entries.length, 'ISSUE426_READ_ACL_COUNT');
  rows.forEach((row, index) => {
    assert.equal(row.table, entries[index].table); assert.equal(row.column, entries[index].column);
    assert.equal(row.privilege, entries[index].privilege);
    assert.equal(typeof row.allowed, 'boolean'); assert.equal(row.grantable, false, 'ISSUE426_READ_ACL_GRANT_OPTION');
    assert.equal(row.tableAllowed, false, 'ISSUE426_READ_ACL_TABLE_WIDE');
    assert.equal(row.publicAllowed, false, 'ISSUE426_READ_ACL_PUBLIC');
  });
}
function commands(before, action) {
  validateSnapshot(before);
  assert.ok(action === 'GRANT' || action === 'REVOKE');
  const groups = new Map();
  for (const row of before.filter(item => !item.allowed)) {
    const key = `${row.privilege}:${row.table}`;
    const group = groups.get(key) ?? []; group.push(row.column); groups.set(key, group);
  }
  return [...groups].map(([key, columns]) => {
    const [privilege, table] = key.split(':');
    return `${action} ${privilege} (${columns.map(name => `"${name}"`).join(',')}) ON public."${table}" ${action === 'GRANT' ? 'TO' : 'FROM'} ${role};`;
  }).join('\n');
}
module.exports = { entries, snapshotSql, validateSnapshot, commands };
