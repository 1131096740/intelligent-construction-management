import { Prisma } from "@prisma/client";
import { OperatingTakeoverSourceAdapter } from "./operating-takeover-source.adapter";
import type { OperatingSourceSnapshot } from "../operating-ledger/operating-source-adapter";

describe("OperatingTakeoverSourceAdapter", () => {
  it("reconstructs an immutable original fact from its stored source snapshot", () => {
    const adapter = new OperatingTakeoverSourceAdapter();
    const sourceSnapshot = {
      batchId: "batch-1",
      rowId: "row-1",
      fact: {
        occurredAt: "2026-08-01T00:00:00.000Z",
        confirmedAt: "2026-08-16T00:00:00.000Z",
        confirmedByUserId: "finance-1",
        factKind: "expense",
        operatingLevel: "project",
        evidenceLevel: "A",
        amountCents: "10005",
        currencyCode: "CNY",
        direction: "outflow",
        isBeforeOperatingLedgerEffectiveDate: true,
        affiliateAssignmentId: "assignment-1",
        affiliateBusinessPartyVersionId: "party-version-1",
        affiliateNameSnapshot: "施工企业",
        historicalTakeoverBatchId: "batch-1",
        subjects: { costBearingCompany: { kind: "construction_enterprise", id: "party-1" } },
        impacts: [{
          idempotencyKey: "cost:10005",
          sourceImpactKey: "cost",
          impactKind: "confirmed_cost",
          amountCents: "10005",
          direction: "increase",
          subjectRole: "cost_bearing_company",
          subject: { kind: "construction_enterprise", id: "party-1" },
          costCategoryCode: "material",
          impactSnapshot: {}
        }]
      }
    } as unknown as Prisma.InputJsonObject;
    const mapped = adapter.toOperatingFactInput({
      projectId: "project-1",
      sourceType: adapter.sourceType,
      sourceBusinessId: "row-1",
      sourceBusinessCode: "OT-1-1",
      sourceVersion: 1,
      status: "confirmed",
      sourceSnapshot
    });

    expect(mapped.entryKind).toBe("original");
    expect(mapped.input.amountCents).toBe(10005n);
    expect(mapped.input.impacts[0].amountCents).toBe(10005n);
    expect(mapped.input.sourceSnapshot).toBe(sourceSnapshot);
  });

  it("preserves correction metadata when replaying a frozen source snapshot", () => {
    const adapter = new OperatingTakeoverSourceAdapter();
    const sourceSnapshot = {
      fact: {
        entryKind: "correction",
        adjustsFactId: "fact-original",
        occurredAt: "2026-08-01T00:00:00.000Z",
        confirmedAt: "2026-08-16T00:00:00.000Z",
        confirmedByUserId: "finance-1",
        factKind: "expense",
        operatingLevel: "project",
        evidenceLevel: "A",
        amountCents: "10005",
        currencyCode: "CNY",
        direction: "outflow",
        isBeforeOperatingLedgerEffectiveDate: true,
        affiliateAssignmentId: "assignment-1",
        affiliateBusinessPartyVersionId: "party-version-1",
        affiliateNameSnapshot: "施工企业",
        subjects: {},
        impacts: []
      }
    }
    const mapped = adapter.toOperatingFactInput({
      projectId: "project-1",
      sourceType: adapter.sourceType,
      sourceBusinessId: "row-2",
      sourceBusinessCode: "OT-1-2",
      sourceVersion: 2,
      status: "confirmed",
      sourceSnapshot
    } as unknown as OperatingSourceSnapshot);

    expect(mapped.entryKind).toBe("correction");
    expect(mapped.input.adjustsFactId).toBe("fact-original");
  });

  it("preserves row-scoped impact idempotencyKey when replaying a frozen snapshot", () => {
    const adapter = new OperatingTakeoverSourceAdapter();
    const sourceSnapshot = {
      batchId: "batch-1",
      rowId: "row-dup-1",
      fact: {
        occurredAt: "2026-08-10T00:00:00.000Z",
        confirmedAt: "2026-08-16T00:00:00.000Z",
        confirmedByUserId: "finance-1",
        factKind: "expense",
        operatingLevel: "project",
        evidenceLevel: "A",
        amountCents: "200000",
        currencyCode: "CNY",
        direction: "outflow",
        isBeforeOperatingLedgerEffectiveDate: true,
        affiliateAssignmentId: "assignment-1",
        affiliateBusinessPartyVersionId: "party-version-1",
        affiliateNameSnapshot: "施工企业",
        subjects: { costBearingCompany: { kind: "participating_company", id: "company-1" } },
        impacts: [{
          idempotencyKey: "row-dup-1:cost:200000",
          sourceImpactKey: "cost",
          impactKind: "confirmed_cost",
          amountCents: "200000",
          direction: "increase",
          subjectRole: "cost_bearing_company",
          subject: { kind: "participating_company", id: "company-1" },
          costCategoryCode: "other_project_cost",
          impactSnapshot: { sceneKey: "historical_expense" }
        }]
      }
    } as unknown as Prisma.InputJsonObject;

    const mapped = adapter.toOperatingFactInput({
      projectId: "project-1",
      sourceType: adapter.sourceType,
      sourceBusinessId: "row-dup-1",
      sourceBusinessCode: "OT-1-1",
      sourceVersion: 1,
      status: "confirmed",
      sourceSnapshot
    });

    expect(mapped.input.impacts[0]?.idempotencyKey).toBe("row-dup-1:cost:200000");
  });
});
