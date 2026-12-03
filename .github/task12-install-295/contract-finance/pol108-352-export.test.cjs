'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdtempSync, rmSync, mkdirSync, copyFileSync, writeFileSync, readFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

test('352 POL108 installer exposes the 352 entry without calling an older entry', () => {
  const work = mkdtempSync(path.join(tmpdir(), 'jg-pol108-export-'));
  const out = path.join(work, 'material');
  try {
    execFileSync('python3', [path.join(__dirname, 'stage-pol108.py'),
      path.resolve(__dirname, '../../task12-install-289'),
      path.resolve(__dirname, '../../task12-install-290'),
      path.join(__dirname, 'common'), out, 'core', '352']);
    assert.equal(typeof require(path.join(out, 'installer.cjs')).withPol108At352, 'function');
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('354 POL109 material keeps the original fixed cases and candidate terminal', () => {
  const work = mkdtempSync(path.join(tmpdir(), 'jg-pol109-candidate-'));
  try {
    const workspace=path.join(work,'workspace'), directory=path.join(workspace,'services/api/src/project-close-profit');
    mkdirSync(directory, {recursive:true});
    copyFileSync(path.resolve(__dirname,'../../../services/api/src/project-close-profit/project-close-profit.http.pg.spec.ts'),
      path.join(directory,'project-close-profit.http.pg.spec.ts'));
    const source=path.join(work,'source.json'), terminal=require('./voucher-354-profile.cjs').terminal;
    writeFileSync(source,JSON.stringify({migrationCount:354,mode:'voucher-354',tails:[terminal],sourceTree:'a'.repeat(40),sourceSha:'b'.repeat(40)}));
    const out=path.join(work,'material');
    execFileSync('python3',[path.join(__dirname,'stage-pol109.py'),path.resolve(__dirname,'../../task12-install-289'),
      path.resolve(__dirname,'../../task12-install-290'),path.join(__dirname,'common'),workspace,source,out]);
    const fixture=readFileSync(path.join(out,'project-close-profit.owned282.http.pg.spec.ts'),'utf8');
    assert.match(fixture,/count\(\*\) = 354/u);
    assert.ok(fixture.includes(terminal.name));
    assert.ok(fixture.includes(terminal.sha256));
  } finally {
    rmSync(work,{recursive:true,force:true});
  }
});

test('354 POL108 keeps the original shard material and exposes the candidate entry', () => {
  const work = mkdtempSync(path.join(tmpdir(), 'jg-pol108-candidate-'));
  try {
    for (const shard of ['core', 'facts', 'impacts']) {
      const out = path.join(work, shard);
      execFileSync('python3', [path.join(__dirname, 'stage-pol108.py'),
        path.resolve(__dirname, '../../task12-install-289'),
        path.resolve(__dirname, '../../task12-install-290'),
        path.join(__dirname, 'common'), out, shard, '354']);
      assert.equal(typeof require(path.join(out, 'installer.cjs')).withPol108At354, 'function');
      execFileSync(process.execPath, ['--check', path.join(out, 'pol108-354-entry.cjs')]);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
