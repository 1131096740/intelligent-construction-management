import { Prisma } from "@prisma/client";
import {
  autoActivateProjectOperatingLedgerIfReadyInTransaction,
  autoActivateProjectOperatingLedgerWithResultInTransaction,
  computeEarliestOperatingLedgerActivationDate
} from "./project-operating-activation";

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

  describe("participating-company coverage interval merging (matches PG16 hasProjectParticipatingCompanyCoverage)", () => {
    it("returns null and skips project.update when all participating intervals are bounded (none extends to NULL)", async () => {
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
            effectiveFrom: new Date("2026-08-01T00:00:00.000Z")
          })
        },
        projectParticipatingCompany: {
          findMany: jest.fn().mockResolvedValue([
            {
              effectiveFrom: new Date("2026-08-01T00:00:00.000Z"),
              endedAt: new Date("2026-09-01T00:00:00.000Z")
            },
            {
              effectiveFrom: new Date("2026-09-01T00:00:00.000Z"),
              endedAt: new Date("2026-12-31T00:00:00.000Z")
            }
          ])
        }
      };

      const outcome = await autoActivateProjectOperatingLedgerWithResultInTransaction(tx as never, {
        projectId: "project-1",
        actorUserId: "user-1",
        triggerSource: "participating_company"
      });

      expect(outcome).toEqual({ activated: false, reason: "no_unbounded_coverage" });
      expect(tx.project.update).not.toHaveBeenCalled();
    });

    it("merges contiguous half-open intervals [08-01, 09-01) + [09-01, NULL) -> 08-01", async () => {
      const merged = computeEarliestOperatingLedgerActivationDate(
        new Date("2026-07-15T00:00:00.000Z"),
        [
          {
            effectiveFrom: new Date("2026-08-01T00:00:00.000Z"),
            endedAt: new Date("2026-09-01T00:00:00.000Z")
          },
          {
            effectiveFrom: new Date("2026-09-01T00:00:00.000Z"),
            endedAt: null
          }
        ]
      );
      expect(merged?.toISOString().slice(0, 10)).toBe("2026-08-01");

      const clampedByAffiliate = computeEarliestOperatingLedgerActivationDate(
        new Date("2026-08-12T00:00:00.000Z"),
        [
          {
            effectiveFrom: new Date("2026-08-01T00:00:00.000Z"),
            endedAt: new Date("2026-09-01T00:00:00.000Z")
          },
          {
            effectiveFrom: new Date("2026-09-01T00:00:00.000Z"),
            endedAt: null
          }
        ]
      );
      expect(clampedByAffiliate?.toISOString().slice(0, 10)).toBe("2026-08-12");
    });

    it("uses the post-gap unbounded start for gapped intervals [08-01, 09-01) + [09-15, NULL) -> 09-15", async () => {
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
            effectiveFrom: new Date("2026-08-01T00:00:00.000Z")
          })
        },
        projectParticipatingCompany: {
          findMany: jest.fn().mockResolvedValue([
            {
              effectiveFrom: new Date("2026-08-01T00:00:00.000Z"),
              endedAt: new Date("2026-09-01T00:00:00.000Z")
            },
            {
              effectiveFrom: new Date("2026-09-15T00:00:00.000Z"),
              endedAt: null
            }
          ])
        }
      };

      const result = await autoActivateProjectOperatingLedgerIfReadyInTransaction(tx as never, {
        projectId: "project-1",
        actorUserId: "user-1",
        triggerSource: "participating_company"
      });

      expect(result?.toISOString().slice(0, 10)).toBe("2026-09-15");
      expect(tx.project.update).toHaveBeenCalledWith({
        where: { id: "project-1" },
        data: { operatingLedgerEffectiveDate: new Date("2026-09-15T00:00:00.000Z") },
        select: { operatingLedgerEffectiveDate: true }
      });
    });

    it("skips empty/inverted intervals and handles overlapping unsorted intervals", () => {
      expect(
        computeEarliestOperatingLedgerActivationDate(
          new Date("2026-08-01T00:00:00.000Z"),
          [
            {
              effectiveFrom: new Date("2026-08-01T00:00:00.000Z"),
              endedAt: new Date("2026-08-01T00:00:00.000Z")
            },
            {
              effectiveFrom: new Date("2026-08-10T00:00:00.000Z"),
              endedAt: new Date("2026-08-05T00:00:00.000Z")
            }
          ]
        )
      ).toBeNull();

      const merged = computeEarliestOperatingLedgerActivationDate(
        new Date("2026-07-01T00:00:00.000Z"),
        [
          {
            effectiveFrom: new Date("2026-09-05T00:00:00.000Z"),
            endedAt: null
          },
          {
            effectiveFrom: new Date("2026-08-01T00:00:00.000Z"),
            endedAt: new Date("2026-09-01T00:00:00.000Z")
          },
          {
            effectiveFrom: new Date("2026-08-15T00:00:00.000Z"),
            endedAt: new Date("2026-09-10T00:00:00.000Z")
          },
          {
            effectiveFrom: new Date("2026-07-20T00:00:00.000Z"),
            endedAt: new Date("2026-07-20T00:00:00.000Z")
          }
        ]
      );
      expect(merged?.toISOString().slice(0, 10)).toBe("2026-08-01");
    });
  });

  describe("best-effort SAVEPOINT recovery on PostgreSQL 23514 check-constraint failure", () => {
    function buildReadyTx(
      updateMock: jest.Mock,
      options: { withExecuteRawUnsafe?: boolean } = { withExecuteRawUnsafe: true }
    ) {
      return {
        ...(options.withExecuteRawUnsafe
          ? { $executeRawUnsafe: jest.fn().mockResolvedValue(0) }
          : {}),
        project: {
          findUnique: jest.fn().mockResolvedValue({
            id: "project-1",
            isActive: true,
            operatingLedgerEffectiveDate: null
          }),
          update: updateMock
        },
        projectAffiliateAssignment: {
          findFirst: jest.fn().mockResolvedValue({
            effectiveFrom: new Date("2026-08-01T00:00:00.000Z")
          })
        },
        projectParticipatingCompany: {
          findMany: jest.fn().mockResolvedValue([
            {
              effectiveFrom: new Date("2026-08-01T00:00:00.000Z"),
              endedAt: null
            }
          ])
        }
      };
    }

    it.each([
      ["direct PG 23514", Object.assign(new Error("check violation"), { code: "23514" })],
      [
        "Prisma P2010 with meta.code 23514",
        new Prisma.PrismaClientKnownRequestError("Raw query failed", {
          code: "P2010",
          clientVersion: "5.22.0",
          meta: { code: "23514" }
        })
      ],
      [
        "Prisma P2010 with message containing 23514",
        new Prisma.PrismaClientKnownRequestError("SQLSTATE 23514: 公司未覆盖对应参与期间", {
          code: "P2010",
          clientVersion: "5.22.0"
        })
      ],
      [
        "Prisma 5.22 UnknownRequestError PostgresError 23514",
        new Prisma.PrismaClientUnknownRequestError(
          'PostgresError { code: "23514", message: "项目已有正式经营事实引用的公司未覆盖对应参与期间", severity: "ERROR" }',
          { clientVersion: "5.22.0" }
        )
      ]
    ])(
      "rolls back SAVEPOINT and returns trigger_constraint_deferred for best-effort trigger on %s",
      async (_label, pgError) => {
        const audit = { record: jest.fn().mockResolvedValue(undefined) };
        const tx = buildReadyTx(jest.fn().mockRejectedValue(pgError));

        const outcome = await autoActivateProjectOperatingLedgerWithResultInTransaction(
          tx as never,
          {
            projectId: "project-1",
            actorUserId: "user-1",
            audit,
            triggerSource: "participating_company"
          }
        );

        expect(outcome).toEqual({
          activated: false,
          reason: "trigger_constraint_deferred"
        });
        expect(tx.$executeRawUnsafe?.mock.calls).toEqual([
          ["SAVEPOINT sp_project_operating_auto_activate"],
          ["ROLLBACK TO SAVEPOINT sp_project_operating_auto_activate"],
          ["RELEASE SAVEPOINT sp_project_operating_auto_activate"]
        ]);
        expect(audit.record).not.toHaveBeenCalled();

        const txForDateWrapper = buildReadyTx(jest.fn().mockRejectedValue(pgError));
        const dateResult = await autoActivateProjectOperatingLedgerIfReadyInTransaction(
          txForDateWrapper as never,
          {
            projectId: "project-1",
            actorUserId: "user-1",
            audit,
            triggerSource: "affiliate_assignment"
          }
        );
        expect(dateResult).toBeNull();
      }
    );

    it("releases SAVEPOINT on successful best-effort activation", async () => {
      const tx = buildReadyTx(
        jest.fn().mockResolvedValue({
          operatingLedgerEffectiveDate: new Date("2026-08-01T00:00:00.000Z")
        })
      );

      const outcome = await autoActivateProjectOperatingLedgerWithResultInTransaction(
        tx as never,
        {
          projectId: "project-1",
          actorUserId: "user-1",
          triggerSource: "participating_company"
        }
      );

      expect(outcome).toEqual({
        activated: true,
        effectiveDate: new Date("2026-08-01T00:00:00.000Z"),
        alreadyActive: false
      });
      expect(tx.$executeRawUnsafe?.mock.calls).toEqual([
        ["SAVEPOINT sp_project_operating_auto_activate"],
        ["RELEASE SAVEPOINT sp_project_operating_auto_activate"]
      ]);
    });

    it("works cleanly with Prisma unit-test mocks that do not implement $executeRawUnsafe", async () => {
      const pgError = Object.assign(new Error("check violation"), { code: "23514" });
      const tx = buildReadyTx(jest.fn().mockRejectedValue(pgError), {
        withExecuteRawUnsafe: false
      });

      const outcome = await autoActivateProjectOperatingLedgerWithResultInTransaction(
        tx as never,
        {
          projectId: "project-1",
          actorUserId: "user-1",
          triggerSource: "affiliate_assignment"
        }
      );

      expect(outcome).toEqual({
        activated: false,
        reason: "trigger_constraint_deferred"
      });
    });

    it("does NOT swallow non-23514 errors even for best-effort triggers", async () => {
      const serializationError = new Prisma.PrismaClientKnownRequestError(
        "could not serialize access",
        {
          code: "P2010",
          clientVersion: "5.22.0",
          meta: { code: "40001" }
        }
      );
      const tx = buildReadyTx(jest.fn().mockRejectedValue(serializationError));

      await expect(
        autoActivateProjectOperatingLedgerWithResultInTransaction(tx as never, {
          projectId: "project-1",
          actorUserId: "user-1",
          triggerSource: "participating_company"
        })
      ).rejects.toBe(serializationError);
    });

    it("keeps contract_simple_takeover_approve strict and does NOT swallow PG 23514 or use SAVEPOINT", async () => {
      const pgError = new Prisma.PrismaClientKnownRequestError("SQLSTATE 23514", {
        code: "P2010",
        clientVersion: "5.22.0",
        meta: { code: "23514" }
      });
      const tx = buildReadyTx(jest.fn().mockRejectedValue(pgError));

      await expect(
        autoActivateProjectOperatingLedgerIfReadyInTransaction(tx as never, {
          projectId: "project-1",
          actorUserId: "user-1",
          triggerSource: "contract_simple_takeover_approve"
        })
      ).rejects.toBe(pgError);
      expect(tx.$executeRawUnsafe).not.toHaveBeenCalled();
    });
  });
});
