import { ContractEndedApplicationPurgeService } from "./contract-ended-application-purge.service";
import { InMemoryVersionedObjectStorage } from "../file/versioned-object-storage";

describe("ContractEndedApplicationPurgeService batch queue anti-starvation (P1-G)", () => {
  it("advances across multiple pages past permanently-skipped and deleted terminal versions without starving later eligible rows", async () => {
    const skippedPage1 = Array.from({ length: 39 }, (_, index) => `skipped-${String(index).padStart(2, "0")}`);
    const deletedPage1Boundary = "eligible-39";
    const skippedPage2 = Array.from({ length: 15 }, (_, index) => `skipped-${String(index + 40).padStart(2, "0")}`);
    const eligiblePage2 = ["eligible-55", "eligible-56"];
    let liveIds = [...skippedPage1, deletedPage1Boundary, ...skippedPage2, ...eligiblePage2];

    const prisma = {
      contractEndedApplicationPurgeReceipt: {
        findMany: jest.fn().mockResolvedValue([])
      },
      contractVersion: {
        findMany: jest.fn(
          async (args: {
            take?: number;
            where?: { NOT?: { id?: { in?: string[] } } };
          }) => {
            const excluded = new Set(args.where?.NOT?.id?.in ?? []);
            return liveIds
              .filter((id) => !excluded.has(id))
              .slice(0, args.take ?? 20)
              .map((id) => ({ id }));
          }
        )
      }
    };

    const service = new ContractEndedApplicationPurgeService(
      prisma as never,
      {} as never,
      new InMemoryVersionedObjectStorage()
    );
    const purgedOrder: string[] = [];
    jest
      .spyOn(service as unknown as { purgeCandidate(id: string): Promise<"completed" | "retryable" | "skipped"> }, "purgeCandidate")
      .mockImplementation(async (id: string) => {
        purgedOrder.push(id);
        if (id.startsWith("eligible-")) {
          // Simulate purgeBusinessAggregate deleting the completed ContractVersion row mid-scan
          liveIds = liveIds.filter((item) => item !== id);
          return "completed";
        }
        return "skipped";
      });

    const summary = await service.purgeEligibleApplications(new Date("2026-12-30T00:00:00.000Z"), 20);

    expect(prisma.contractVersion.findMany).toHaveBeenCalledTimes(2);
    expect(summary.completedCount).toBe(3);
    expect(summary.skippedCount).toBe(54);
    expect(purgedOrder).toContain("eligible-39");
    expect(purgedOrder).toContain("eligible-55");
    expect(purgedOrder).toContain("eligible-56");
    // Page 1 keeps the original broad terminal filter so protected/direct-pending versions remain scanned and counted as skipped
    expect(prisma.contractVersion.findMany).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: {
          status: { in: ["abandoned", "approval_rejected"] },
          OR: [{ endedAt: { not: null } }, { firstSubmittedAt: { not: null } }]
        }
      })
    );
  });

  it("reserves batch capacity for fresh terminal candidates even when >=20 stuck retryable receipts still exist in ContractVersion", async () => {
    const stuckReceiptIds = Array.from({ length: 20 }, (_, i) => `retryable-${String(i).padStart(2, "0")}`);
    const freshEligibleIds = ["fresh-1", "fresh-2"];
    const allTerminalIds = [...stuckReceiptIds, ...freshEligibleIds];

    const prisma = {
      contractEndedApplicationPurgeReceipt: {
        findMany: jest.fn().mockResolvedValue(
          stuckReceiptIds.map((contractVersionId) => ({ contractVersionId }))
        )
      },
      contractVersion: {
        findMany: jest.fn(
          async (args: {
            take?: number;
            where?: { NOT?: { id?: { in?: string[] } } };
          }) => {
            const excluded = new Set(args.where?.NOT?.id?.in ?? []);
            return allTerminalIds
              .filter((id) => !excluded.has(id))
              .slice(0, args.take ?? 20)
              .map((id) => ({ id }));
          }
        )
      }
    };

    const service = new ContractEndedApplicationPurgeService(
      prisma as never,
      {} as never,
      new InMemoryVersionedObjectStorage()
    );
    const attempted: string[] = [];
    jest
      .spyOn(service as unknown as { purgeCandidate(id: string): Promise<"completed" | "retryable" | "skipped"> }, "purgeCandidate")
      .mockImplementation(async (id: string) => {
        attempted.push(id);
        return id.startsWith("fresh-") ? "completed" : "retryable";
      });

    const summary = await service.purgeEligibleApplications(new Date("2026-12-30T00:00:00.000Z"), 20);

    expect(summary.completedCount).toBe(2);
    expect(summary.retryableCount).toBe(18);
    expect(attempted).toContain("fresh-1");
    expect(attempted).toContain("fresh-2");
  });
});
