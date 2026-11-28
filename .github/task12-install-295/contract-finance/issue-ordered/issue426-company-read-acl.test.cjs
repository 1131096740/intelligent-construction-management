'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const manifest = require('./issue426-company-read-acl.json');
const baseline = require('../../../../services/api/prisma/task16-baseline-access.json');

test('candidate permits only named column reads and bounded audit insert', () => {
  assert.equal(manifest.status, 'candidate-unverified');
  assert.equal(manifest.scope, 'synthetic-353-company-refund-owner-write-runtime-projection');
  assert.deepEqual(Object.keys(manifest).sort(), ['insert', 'scope', 'select', 'status']);
  assert.deepEqual(Object.keys(manifest.insert), ['AuditLog']);
  assert.deepEqual(manifest.insert.AuditLog, ['id', 'actorUserId', 'action', 'businessType', 'businessId', 'metadata', 'createdAt']);
  assert.equal(Object.hasOwn(manifest.select, 'PaymentExecutionCorrection'), false);
  assert.deepEqual(manifest.select.ProjectNecessaryExpenseReserveReplacement, ['id', 'reserveEntryId', 'operatingImpactEntryId']);
  assert.deepEqual(manifest.select.ProjectFundDisputeReplacement, ['id', 'disputeEntryId', 'operatingImpactEntryId']);
  assert.deepEqual(manifest.select.CompanyTransfer, ['id', 'kind', 'sourceCompanyId', 'destinationCompanyId', 'sourceProjectId', 'destinationProjectId', 'originalTransferId', 'repaymentDebtorCompanyId', 'frozenParties', 'amountCents', 'status', 'originalInterEntityRelationshipId', 'originalOperationalPaymentId']);
  assert.deepEqual(manifest.select.CompanyTransferEvent, ['id', 'transferId', 'kind', 'amountCents', 'returnedIncomingEventId', 'occurredAt', 'outgoingEventId']);
  assert.deepEqual(manifest.select.CompanyTransferOriginalDebtCorrection, ['outgoingEventId', 'status', 'originalSource', 'targetOriginalSource']);
  assert.deepEqual(manifest.select.CompanyEntity, ['id', 'name']);
  assert.deepEqual(manifest.select.InterEntityRelationshipEntry, ['id', 'entryKind', 'direction', 'status', 'adjustsEntryId', 'originalDebtorCompanyId', 'creditorCompanyId', 'amountCents', 'projectId', 'confirmedAt']);
  assert.ok(manifest.select.RegisteredOperationalPayment.includes('originalDebtorCompanyId'));
  assert.ok(manifest.select.RegisteredOperationalPayment.includes('amountCents'));
  assert.deepEqual(manifest.select.OperatingCostAttributionConfirmation, ['id', 'projectId', 'status', 'expenseCashCostLinkId', 'operatingFactId', 'companyEntityVersionId', 'companyNameSnapshot']);
  assert.deepEqual(manifest.select.PaymentExecutionRefund, ['id', 'executionType', 'paymentExecutionId', 'projectId', 'accountId', 'amountCents', 'receivedAt', 'createdAt']);
  for (const [table, columns] of Object.entries(manifest.select)) {
    assert.match(table, /^[A-Za-z][A-Za-z0-9]*$/u);
    assert.ok(columns.length > 0 && new Set(columns).size === columns.length);
    for (const column of columns) assert.match(column, /^[A-Za-z][A-Za-z0-9]*$/u);
  }
  for (const table of ['User', 'UserPosition', 'Position', 'ProjectMember', 'AuditLog']) {
    const known = baseline.runtime.tables.find(row => row.table === table);
    assert.ok(known);
    for (const column of known.select.filter(col => col !== 'xmin')) assert.ok(manifest.select[table].includes(column), `${table}.${column}`);
  }
});

test('ACL delta revokes only originally absent columns and rejects broad access', () => {
  const acl = require('./issue426-company-read-acl.cjs');
  const before = acl.entries.map((row, index) => ({ ...row, allowed: index === 0, grantable: false, tableAllowed: false, publicAllowed: false }));
  const grant = acl.commands(before, 'GRANT'), revoke = acl.commands(before, 'REVOKE');
  assert.doesNotMatch(grant, /PaymentExecutionCorrection|UPDATE|DELETE|TRUNCATE|PUBLIC|GRANT OPTION/u);
  assert.doesNotMatch(revoke, /PaymentExecutionCorrection|UPDATE|DELETE|TRUNCATE|PUBLIC/u);
  const firstTableStatement = grant.split("\n").find(line => line.includes(`public."${before[0].table}"`));
  assert.ok(firstTableStatement && !firstTableStatement.includes(`"${before[0].column}"`));
  assert.match(grant, /GRANT INSERT \("id","actorUserId","action","businessType","businessId","metadata","createdAt"\) ON public\."AuditLog"/u);
  assert.match(revoke, /REVOKE INSERT/u);
  for (const field of ['grantable', 'tableAllowed', 'publicAllowed']) {
    const unsafe = before.map((row, index) => index === 0 ? { ...row, [field]: true } : row);
    assert.throws(() => acl.commands(unsafe, 'GRANT'));
  }
});
