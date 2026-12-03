'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

// Reuse the exact 353 Line A role, witness installation, ACL/TLS gates and
// finally teardown; replace only its standalone Jest invocation with the chain.
function loadLineASharedContext(root) {
  const file = path.join(root, '.github/task12-install-295/contract-finance/line-a-entry.cjs');
  const source = fs.readFileSync(file, 'utf8');
  assert.equal(createHash('sha256').update(source).digest('hex'), 'd8c52f3e0613b4b90d38fe33fdeab977dda8abba5507c91c7b94debd79e79f45');
  const start = source.indexOf('const readTables = [');
  const stop = source.indexOf('\nasync function main()', start);
  assert.ok(start >= 0 && stop > start);
  let body = source.slice(start, stop);
  const before = "    receipt.stages.push(signedSubcentOnly ? 'LINE_A_A01_SIGNED_SUBCENT_HTTP' : 'LINE_A_ORIGINAL_HTTP_SUITE');";
  const after = '\n  } finally {';
  const begin = body.indexOf(before), end = body.indexOf(after, begin);
  assert.ok(begin >= 0 && end > begin && body.indexOf(before, begin + 1) < 0);
  body = body.slice(0, begin) + `    await callback({ runtimeUrl: runtime.href, witnesses: Object.fromEntries(witnesses.map(({env,key}) => [env,key])) });
    assert.equal((await readAcl()).stdout.trim(), 'true', 'TASK426_LINE_A_ACL_AFTER_BUSINESS');
    receipt.lineAclAfterBusiness = true;` + body.slice(end);
  const aclStart = '    const acl = await context.sql(`SELECT (';
  assert.equal(body.split(aclStart).length, 2);
  body = body.replace(aclStart, '    const readAcl = () => context.sql(`SELECT (');
  const aclAssertion = "    assert.equal(acl.stdout.trim(), 'true', 'LINE_A_RESTRICTED_ROLE_ACL');";
  assert.equal(body.split(aclAssertion).length, 2);
  body = body.replace(aclAssertion, "    const acl = await readAcl();\n" + aclAssertion);
  assert.equal(body.split("spawnSync('psql'").length, 2);
  body = body.replace("spawnSync('psql'", 'spawnSync(context.psql');
  const signedProfile = require(path.join(root, '.github/task12-install-295/contract-finance/payment-refund-353-profile.cjs'));
  const factory = new Function('require', 'api', 'receipt', 'callback', 'signedProfile', `
    const assert=require('node:assert/strict');
    const path=require('node:path');
    const fs=require('node:fs');
    const {randomBytes,createHash}=require('node:crypto');
    const {spawnSync}=require('node:child_process');
    const textDirect=true, paymentRemainder=true, signedSubcent=true, paymentRefund=true;
    ${body}
    return consume;
  `);
  return (context, callback) => {
    const receipt = { stages: [] };
    return factory(require, path.join(root, 'services/api'), receipt, callback, signedProfile)(context).then(() => receipt);
  };
}
module.exports = { loadLineASharedContext };
