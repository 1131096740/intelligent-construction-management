import { BadRequestException, ConflictException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
  planAccountSourceAllocations,
  planAccountSourceAllocationsBatch,
  type AvailableRegisteredBalanceShape
} from "./fund-source-auto-allocation.helper";

function makeAvailable(
  overrides: Partial<AvailableRegisteredBalanceShape> = {}
): AvailableRegisteredBalanceShape {
  return {
    balanceYuan: new Prisma.Decimal("500.0000"),
    pendingAllocations: [],
    heldTransferAllocations: [],
    sources: [
      {
        id: "b-proj-1",
        lineNo: 1,
        amountYuan: new Prisma.Decimal("100.0000"),
        sourceStatus: "known",
        sourceName: "项目1专款",
        projectStatus: "project",
        projectId: "proj-1"
      },
      {
        id: "b-pending",
        lineNo: 2,
        amountYuan: new Prisma.Decimal("100.0000"),
        sourceStatus: "pending",
        sourceName: null,
        projectStatus: "pending",
        projectId: null
      },
      {
        id: "b-daily",
        lineNo: 3,
        amountYuan: new Prisma.Decimal("100.0000"),
        sourceStatus: "known",
        sourceName: "公司日常",
        projectStatus: "company_daily",
        projectId: null
      },
      {
        id: "b-proj-2",
        lineNo: 4,
        amountYuan: new Prisma.Decimal("200.0000"),
        sourceStatus: "known",
        sourceName: "项目2专款",
        projectStatus: "project",
        projectId: "proj-2"
      }
    ],
    ...overrides
  };
}

describe("fund-source-auto-allocation.helper", () => {
  it("auto-allocates across 4 priority tiers for same-company corporate payments", () => {
    const res = planAccountSourceAllocations({
      available: makeAvailable(),
      amountCents: 35000n,
      context: {
        accountKind: "company",
        payerCompanyId: "co-a",
        originalDebtorCompanyId: "co-a",
        projectId: "proj-1",
        crossCompanyPolicy: "contract"
      }
    });
    expect(res.usedCrossProjectPool).toBe(true);
    expect(res.allocations.map((line) => [line.sourceBatchId, line.amountCents])).toEqual([
      ["b-proj-1", "10000"],
      ["b-pending", "10000"],
      ["b-daily", "10000"],
      ["b-proj-2", "5000"]
    ]);
  });

  it("maps unknown balance and ambiguous transfer holds to ConflictException", () => {
    expect(() =>
      planAccountSourceAllocations({
        available: makeAvailable({ balanceYuan: null }),
        amountCents: 1000n,
        context: { accountKind: "public_cash", projectId: null }
      })
    ).toThrow(ConflictException);

    expect(() =>
      planAccountSourceAllocations({
        available: makeAvailable({
          heldTransferAllocations: [{ candidateSourceIds: [] }]
        }),
        amountCents: 1000n,
        context: { accountKind: "public_cash", projectId: null }
      })
    ).toThrow(ConflictException);
  });

  it("maps invalid manual override sum to BadRequestException", () => {
    expect(() =>
      planAccountSourceAllocations({
        available: makeAvailable(),
        amountCents: 10000n,
        context: { accountKind: "public_cash", projectId: "proj-1" },
        manualAllocations: [{ sourceBatchId: "b-proj-1", amountCents: "5000" }]
      })
    ).toThrow(BadRequestException);
  });

  it("enforces cross-company proxy redline in contract and operational modes", () => {
    // Contract cross-company proxy allows proj-1 (100) + pending (100) = 200, never daily or proj-2
    const okContract = planAccountSourceAllocations({
      available: makeAvailable(),
      amountCents: 20000n,
      context: {
        accountKind: "company",
        payerCompanyId: "co-b",
        originalDebtorCompanyId: "co-a",
        projectId: "proj-1",
        crossCompanyPolicy: "contract"
      }
    });
    expect(okContract.isCrossCompanyProxy).toBe(true);
    expect(okContract.allocations.map((a) => a.sourceBatchId)).toEqual(["b-proj-1", "b-pending"]);

    expect(() =>
      planAccountSourceAllocations({
        available: makeAvailable(),
        amountCents: 25000n,
        context: {
          accountKind: "company",
          payerCompanyId: "co-b",
          originalDebtorCompanyId: "co-a",
          projectId: "proj-1",
          crossCompanyPolicy: "contract"
        }
      })
    ).toThrow(ConflictException);
  });

  it("plans batch auto-allocations sequentially without double-spending batches", () => {
    const batch = planAccountSourceAllocationsBatch({
      available: makeAvailable(),
      accountKind: "public_cash",
      items: [
        { itemKey: "e1", amountCents: 18000n, projectId: "proj-1", originalDebtorCompanyId: null },
        { itemKey: "e2", amountCents: 17000n, projectId: null, originalDebtorCompanyId: null }
      ]
    });
    expect(batch.items[0]?.allocations.map((a) => [a.sourceBatchId, a.amountCents])).toEqual([
      ["b-proj-1", "10000"],
      ["b-pending", "8000"]
    ]);
    expect(batch.items[1]?.allocations.map((a) => [a.sourceBatchId, a.amountCents])).toEqual([
      ["b-pending", "2000"],
      ["b-daily", "10000"],
      ["b-proj-2", "5000"]
    ]);
  });
});
