import { ContractEndedApplicationPurgeService } from "./contract-ended-application-purge.service";
import { InMemoryVersionedObjectStorage } from "../file/versioned-object-storage";

describe("ContractEndedApplicationPurgeService batch queue anti-starvation (P1-G)", () => {
  it("advances cursor past >=20 permanently-skipped terminal versions and purges later eligible versions", async () => {
    const skippedIds = Array.from({ length: 25 }, (_, index) => `skipped-${String(index).padStart(2, "0")}`);
    const eligibleIds = ["eligible-26", "eligible-27"];
    const allIds = [...skippedIds, ...eligibleIds];

    const prisma = {
      contractEndedApplicationPurgeReceipt: {
        findMany: jest.fn().mockResolvedValue([])
      },
      contractVersion: {
        findMany: jest.fn(
          async (args: {
            take?: number;
            cursor?: { id: string };
            skip?: number;
          }) => {
            const start = args.cursor
              ? allIds.indexOf(args.cursor.id) + (args.skip ?? 0)
              : 0;
            const slice = allIds.slice(start, start + (args.take ?? 20));
            return slice.map((id) => ({ id }));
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
        return id.startsWith("eligible-") ? "completed" : "skipped";
      });

    const summary = await service.purgeEligibleApplications(new Date("2026-12-30T00:00:00.000Z"), 20);

    expect(summary.completedCount).toBe(2);
    expect(summary.skippedCount).toBe(25);
    expect(purgedOrder).toContain("eligible-26");
    expect(purgedOrder).toContain("eligible-27");
    expect(prisma.contractVersion.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          changeType: "original",
          versionNo: 1,
          baseVersionId: null,
          supersedesVersionId: null,
          copiedFromContractVersionId: null,
          effectiveAt: null
        })
      })
    );
  });

  it("reserves batch capacity for fresh terminal candidates even when >=20 retryable receipts exist", async () => {
    const stuckReceiptIds = Array.from({ length: 20 }, (_, i) => `retryable-${String(i).padStart(2, "0")}`);
    const freshEligibleIds = ["fresh-1", "fresh-2"];

    const prisma = {
      contractEndedApplicationPurgeReceipt: {
        findMany: jest.fn().mockResolvedValue(
          stuckReceiptIds.map((contractVersionId) => ({ contractVersionId }))
        )
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue(freshEligibleIds.map((id) => ({ id })))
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
