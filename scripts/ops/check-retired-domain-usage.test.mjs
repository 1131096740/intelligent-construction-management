import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { evaluateRetiredDomainAudit } from "./check-retired-domain-usage.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../..");
const sql = readFileSync(join(here, "check-retired-domain-usage.sql"), "utf8");
const schema = readFileSync(join(repoRoot, "services/api/prisma/schema.prisma"), "utf8");

test("check-retired-domain-usage.sql is strictly read-only", () => {
  const withoutCommentsOrStrings = sql
    .replace(/--.*$/gm, "")
    .replace(/'(?:''|[^'])*'/g, "''");
  for (const forbidden of [
    /\bINSERT\b/i,
    /\bUPDATE\b/i,
    /\bDELETE\b/i,
    /\bDROP\b/i,
    /\bALTER\b/i,
    /\bTRUNCATE\b/i,
    /\bGRANT\b/i,
    /\bREVOKE\b/i,
    /\bCREATE\b/i
  ]) {
    assert.doesNotMatch(withoutCommentsOrStrings, forbidden);
  }
});

test("every public business table referenced in check-retired-domain-usage.sql exists in schema.prisma", () => {
  const tableMatches = [...sql.matchAll(/public\."([A-Za-z0-9_]+)"/g)].map((m) => m[1]);
  const tables = [...new Set(tableMatches)].filter((name) => name !== "_prisma_migrations");
  assert.ok(tables.length >= 10);
  for (const table of tables) {
    assert.match(schema, new RegExp(`^model ${table} \\{`, "m"), `Missing Prisma model: ${table}`);
  }
});

test("evaluateRetiredDomainAudit classifies clean and data-present verdicts accurately", () => {
  const clean = evaluateRetiredDomainAudit({
    issue457GlobalInvoice: {
      globalInvoiceRecords: { total: 0 },
      subtables: {
        InvoiceClearingAllocation: 0,
        InvoiceLifecycleEvent: 0,
        InvoiceEvidenceRepairImpact: 0,
        InvoiceEvidenceRepairResolution: 0,
        InvoiceRedAllocationReference: 0
      },
      auditLogs: { total: 0 }
    },
    issue458PaymentTerms: {
      activeNontrivialStageVersions: 0,
      paymentRequests: {
        stageBoundInFlight: 0,
        contractAdvanceInFlight: 0,
        contractDueInFlight: 0
      },
      legacySettlements: { inFlight: 0 }
    },
    rollout356To360Preflight: {
      currentRoleOwnsPublic: true,
      inFlightFundExecutionCases: 0,
      inFlightV1ContractChangeDrafts: 0
    }
  });
  assert.equal(clean.issue457Verdict, "GLOBAL_INVOICE_UNUSED");
  assert.equal(clean.issue458Stage2Verdict, "PAYMENT_TERMS_STAGE_READY_FOR_STAGE2");
  assert.equal(clean.rollout358NeedsExecuteGrants, false);
  assert.equal(clean.rollout359HasInFlightFundExecutions, false);
  assert.equal(clean.rollout459HasInFlightV1ChangeDrafts, false);

  const blocked = evaluateRetiredDomainAudit({
    issue457GlobalInvoice: {
      globalInvoiceRecords: { total: 2 },
      subtables: { InvoiceClearingAllocation: 1 },
      auditLogs: { total: 3 }
    },
    issue458PaymentTerms: {
      activeNontrivialStageVersions: 1,
      paymentRequests: { stageBoundInFlight: 0, contractAdvanceInFlight: 1, contractDueInFlight: 0 },
      legacySettlements: { inFlight: 0 }
    },
    rollout356To360Preflight: {
      currentRoleOwnsPublic: false,
      inFlightFundExecutionCases: 4,
      inFlightV1ContractChangeDrafts: 1
    }
  });
  assert.equal(blocked.issue457Verdict, "GLOBAL_INVOICE_DATA_FOUND");
  assert.equal(blocked.issue458Stage2Verdict, "PAYMENT_TERMS_STAGE_IN_FLIGHT_OR_MULTI_STAGE_FOUND");
  assert.equal(blocked.rollout358NeedsExecuteGrants, true);
  assert.equal(blocked.rollout359HasInFlightFundExecutions, true);
  assert.equal(blocked.rollout459HasInFlightV1ChangeDrafts, true);
});
