import { ConflictException, ForbiddenException } from "@nestjs/common";
import { ContractEconomicReviewService } from "./contract-economic-review.service";

describe("Wave 3 F5 ContractEconomicReview Withdraw & Draft Lifecycle", () => {
  describe("F5-1 ContractEconomicReviewService", () => {
    function fixture(status: "pending_review" | "pending_finance" | "confirmed" | "draft" = "pending_review") {
      let row = {
        id: "er-1",
        projectId: "proj-1",
        leftSourceRef: "contract:c1",
        rightSourceRef: "contract:c2",
        leftFingerprint: "fp-l",
        rightFingerprint: "fp-r",
        targetSourceRef: null as string | null,
        targetVersionId: null as string | null,
        supersedesReviewId: null as string | null,
        relation: "independent",
        coverage: [],
        reason: "原履约说明",
        status,
        revision: 1,
        preparedByUserId: "staff-1",
        contractReviewedById: status === "pending_finance" ? "dir-1" : null,
        financeReviewedById: null,
        financeRequired: false,
        idempotencyKey: "idem-1",
        requestFingerprint: "req-fp-1",
        frozenSources: null,
        returnReason: null as string | null,
        returnedAt: null as Date | null,
        confirmedAt: null as Date | null,
        createdAt: new Date("2026-12-20T00:00:00.000Z")
      };
      const audits: Array<Record<string, unknown>> = [];
      const tx = {
        $queryRaw: jest.fn().mockResolvedValue([{ id: "locked" }]),
        project: { findUnique: jest.fn().mockResolvedValue({ id: "proj-1", isActive: true }) },
        contractEconomicReview: {
          findUnique: jest.fn().mockImplementation(async () => row),
          findUniqueOrThrow: jest.fn().mockImplementation(async () => row),
          findFirst: jest.fn().mockResolvedValue(null),
          findMany: jest.fn().mockImplementation(async () => [row]),
          update: jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
            const nextRev = typeof data.revision === "object" ? row.revision + 1 : row.revision;
            row = { ...row, ...data, revision: nextRev } as typeof row;
            return row;
          })
        }
      };
      const prisma = { $transaction: jest.fn().mockImplementation(cb => cb(tx)) };
      const audit = { record: jest.fn().mockImplementation(async (_t: unknown, a: Record<string, unknown>) => audits.push(a)) };
      const service = new ContractEconomicReviewService(prisma as never, {} as never, {} as never, audit as never, {} as never);
      return { service, tx, audits };
    }

    it("withdraws pending_review to draft, blocks pending_finance/confirmed (409) & non-submitter (403), and abandons draft", async () => {
      const f = fixture("pending_review");
      const withdrawn = await f.service.withdraw("staff-1", "er-1", { reason: "需修改履约说明" });
      expect(withdrawn.status).toBe("draft");
      expect(withdrawn.returnReason).toBe("需修改履约说明");
      expect(f.audits.some(a => a.action === "contract.economic_review.withdraw")).toBe(true);

      const abandoned = await f.service.abandonDraft("staff-1", "er-1", { reason: "作废" });
      expect(abandoned.status).toBe("abandoned");
      expect(f.audits.some(a => a.action === "contract.economic_review.abandon_draft")).toBe(true);

      await expect(fixture("pending_review").service.withdraw("other-user", "er-1", {})).rejects.toBeInstanceOf(ForbiddenException);
      await expect(fixture("pending_finance").service.withdraw("staff-1", "er-1", {})).rejects.toBeInstanceOf(ConflictException);
      await expect(fixture("confirmed").service.withdraw("staff-1", "er-1", {})).rejects.toBeInstanceOf(ConflictException);
    });
  });
});
