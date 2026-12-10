import { autoActivateProjectOperatingLedgerIfReadyInTransaction } from "./project-operating-activation";

describe("autoActivateProjectOperatingLedgerIfReadyInTransaction (#666)", () => {
  it("activates operatingLedgerEffectiveDate using the earliest date covered by both affiliate and participant", async () => {
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const tx = {
      project: {
        findUnique: jest.fn().mockResolvedValue({
          id: "project-1",
          isActive: true,
          operatingLedgerEffectiveDate: null
        }),
        update: jest.fn().mockImplementation(async ({ data }) => ({
          operatingLedgerEffectiveDate: data.operatingLedgerEffectiveDate
        }))
      },
      projectAffiliateAssignment: {
        findFirst: jest.fn().mockResolvedValue({
          effectiveFrom: new Date("2026-10-16T08:00:00.000Z")
        })
      },
      projectParticipatingCompany: {
        findMany: jest.fn().mockResolvedValue([
          {
            effectiveFrom: new Date("2026-10-01T00:00:00.000Z"),
            endedAt: new Date("2026-10-10T00:00:00.000Z")
          },
          {
            effectiveFrom: new Date("2026-10-20T00:00:00.000Z"),
            endedAt: null
          }
        ])
      }
    };

    const result = await autoActivateProjectOperatingLedgerIfReadyInTransaction(tx as never, {
      projectId: "project-1",
      actorUserId: "user-1",
      audit,
      triggerSource: "participating_company"
    });

    expect(result?.toISOString().slice(0, 10)).toBe("2026-10-20");
    expect(tx.project.update).toHaveBeenCalledWith({
      where: { id: "project-1" },
      data: { operatingLedgerEffectiveDate: new Date("2026-10-20T00:00:00.000Z") },
      select: { operatingLedgerEffectiveDate: true }
    });
    expect(audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: "project.operating_profile.auto_activate",
        businessType: "project",
        businessId: "project-1",
        metadata: {
          operatingLedgerEffectiveDate: "2026-10-20",
          triggerSource: "participating_company"
        }
      })
    );
  });

  it("is a no-op when operatingLedgerEffectiveDate is already set", async () => {
    const existing = new Date("2026-10-16T00:00:00.000Z");
    const tx = {
      project: {
        findUnique: jest.fn().mockResolvedValue({
          id: "project-1",
          isActive: true,
          operatingLedgerEffectiveDate: existing
        }),
        update: jest.fn()
      },
      projectAffiliateAssignment: { findFirst: jest.fn() },
      projectParticipatingCompany: { findMany: jest.fn() }
    };

    const result = await autoActivateProjectOperatingLedgerIfReadyInTransaction(tx as never, {
      projectId: "project-1",
      actorUserId: "user-1",
      triggerSource: "affiliate_assignment"
    });

    expect(result).toBe(existing);
    expect(tx.project.update).not.toHaveBeenCalled();
  });

  it("does not activate when either construction enterprise or participating company is missing", async () => {
    const tx = {
      project: {
        findUnique: jest.fn().mockResolvedValue({
          id: "project-1",
          isActive: true,
          operatingLedgerEffectiveDate: null
        }),
        update: jest.fn()
      },
      projectAffiliateAssignment: {
        findFirst: jest.fn().mockResolvedValue({
          effectiveFrom: new Date("2026-10-16T00:00:00.000Z")
        })
      },
      projectParticipatingCompany: {
        findMany: jest.fn().mockResolvedValue([])
      }
    };

    const result = await autoActivateProjectOperatingLedgerIfReadyInTransaction(tx as never, {
      projectId: "project-1",
      actorUserId: "user-1",
      triggerSource: "affiliate_assignment"
    });

    expect(result).toBeNull();
    expect(tx.project.update).not.toHaveBeenCalled();
  });
});
