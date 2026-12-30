import { SOURCES } from "./independent-approval-progress.sources";
import { startedAdditionalIndependentWorkItems } from "../me/started-independent-work-items";

describe("PR-2B CompanyTransferOriginalDebtCorrection superseded ghost-todo elimination", () => {
  const source = SOURCES.find((s) => s.kind === "company_transfer_original_debt_correction")!;

  it("derives superseded (cancelled, not in_progress) in Approval Center when a sibling correction on the same outgoingEventId is confirmed", async () => {
    const pendingRow = {
      id: "corr-pending",
      outgoingEventId: "evt-out-1",
      status: "pending",
      requestedByUserId: "u-staff",
      requestedAt: new Date("2026-12-01T08:00:00Z"),
      confirmedByUserId: null,
      confirmedAt: null
    };
    const confirmedSibling = {
      id: "corr-confirmed",
      outgoingEventId: "evt-out-1",
      status: "confirmed",
      requestedByUserId: "u-staff",
      requestedAt: new Date("2026-12-01T09:00:00Z"),
      confirmedByUserId: "u-fd",
      confirmedAt: new Date("2026-12-02T09:00:00Z")
    };
    const db = {
      companyTransferOriginalDebtCorrection: {
        findUnique: jest.fn().mockImplementation(async ({ where }: { where: { id: string } }) =>
          where.id === "corr-pending" ? pendingRow : confirmedSibling
        ),
        findMany: jest.fn().mockResolvedValue([confirmedSibling])
      },
      companyTransferEvent: {
        findUnique: jest.fn().mockResolvedValue({ id: "evt-out-1", transferId: "tr-1" })
      },
      companyTransfer: {
        findUnique: jest.fn().mockResolvedValue({
          id: "tr-1",
          code: "HZ-2026-001",
          sourceProjectId: "proj-1",
          frozenParties: { source: { name: "甲公司" }, destination: { name: "乙公司" } }
        })
      }
    };

    const subject = await source.load(db as never, "corr-pending");
    expect(subject).not.toBeNull();
    expect(subject?.status).toBe("cancelled");
  });

  it("keeps pending correction in_progress when no confirmed sibling exists for that outgoingEventId", async () => {
    const pendingRow = {
      id: "corr-pending-solo",
      outgoingEventId: "evt-out-2",
      status: "pending",
      requestedByUserId: "u-staff",
      requestedAt: new Date("2026-12-01T08:00:00Z"),
      confirmedByUserId: null,
      confirmedAt: null
    };
    const db = {
      companyTransferOriginalDebtCorrection: {
        findUnique: jest.fn().mockResolvedValue(pendingRow),
        findMany: jest.fn().mockResolvedValue([])
      },
      companyTransferEvent: {
        findUnique: jest.fn().mockResolvedValue({ id: "evt-out-2", transferId: "tr-2" })
      },
      companyTransfer: {
        findUnique: jest.fn().mockResolvedValue({
          id: "tr-2",
          code: "HZ-2026-002",
          sourceProjectId: "proj-1",
          frozenParties: { source: { name: "甲公司" }, destination: { name: "乙公司" } }
        })
      }
    };

    const subject = await source.load(db as never, "corr-pending-solo");
    expect(subject?.status).toBe("in_progress");
  });

  it("filters out superseded pending corrections in started-independent-work-items", async () => {
    const prisma = {
      companyTransferOriginalDebtCorrection: {
        findMany: jest.fn().mockImplementation(async ({ where }: { where: { status?: string } }) => {
          if (where.status === "confirmed") {
            return [{ outgoingEventId: "evt-superseded", status: "confirmed" }];
          }
          return [
            {
              id: "corr-ghost",
              outgoingEventId: "evt-superseded",
              reason: "被取代的更正",
              status: "pending",
              requestedByUserId: "u-staff",
              requestedAt: new Date("2026-12-01T08:00:00Z")
            },
            {
              id: "corr-real",
              outgoingEventId: "evt-open",
              reason: "真实在途更正",
              status: "pending",
              requestedByUserId: "u-staff",
              requestedAt: new Date("2026-12-02T08:00:00Z")
            }
          ];
        })
      }
    };

    const items = await startedAdditionalIndependentWorkItems({
      prisma: prisma as never,
      userId: "u-staff",
      projectNameById: new Map(),
      evaluatedAt: new Date("2026-12-10T00:00:00Z")
    });
    const correctionIds = items
      .filter((item) => item.businessType === "company_transfer_original_debt_correction")
      .map((item) => item.businessId);
    expect(correctionIds).toEqual(["corr-real"]);
  });
});
