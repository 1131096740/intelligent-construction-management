import { ConflictException, ForbiddenException } from "@nestjs/common";
import { EmployeeOnboardingService } from "./employee-onboarding.service";

describe("EmployeeOnboardingService password order", () => {
  it("rejects unauthorized actors and stale revisions before calling password verification", async () => {
    const registration = {
      id: "reg-1",
      name: "新员工",
      phone: "13900001111",
      passwordHash: "hash",
      status: "pending",
      revision: 2,
      mustChangePassword: false
    };
    const prisma = {
      user: {
        findUnique: jest.fn(async ({ where }: { where: { id?: string } }) =>
          where.id === "actor-employee" || where.id === "actor-director"
            ? { id: where.id, isActive: true }
            : null
        )
      },
      userPosition: {
        findMany: jest.fn(async ({ where }: { where: { userId: string } }) => [
          { positionId: where.userId === "actor-director" ? "pos-director" : "pos-employee" }
        ])
      },
      position: {
        findMany: jest.fn(async ({ where }: { where: { id?: { in?: string[] } } }) =>
          (where.id?.in ?? []).map((id) => ({
            id,
            key: id === "pos-director" ? "comprehensive_director" : "employee"
          }))
        ),
        findUnique: jest.fn(async ({ where }: { where: { key: string } }) => ({
          id: `pos-${where.key}`,
          key: where.key
        }))
      },
      department: { findFirst: jest.fn().mockResolvedValue({ id: "dept-1", isActive: true }) },
      employeeRegistration: { findUnique: jest.fn().mockResolvedValue(registration) },
      $transaction: jest.fn()
    };
    const auth = {
      preparePasswordConfirmation: jest.fn(),
      assertConfirmedPasswordInTransaction: jest.fn(),
      confirmPassword: jest.fn()
    };
    const service = new EmployeeOnboardingService(
      prisma as never,
      auth as never,
      {} as never,
      { record: jest.fn() } as never,
      {} as never
    );

    await expect(
      service.review("reg-1", "actor-employee", {
        revision: 2,
        decision: "approve",
        departmentId: "dept-1",
        roles: [{ roleKey: "employee" }],
        identityVerified: true,
        confirmationPassword: "wrong"
      })
    ).rejects.toBeInstanceOf(ForbiddenException);

    await expect(
      service.review("reg-1", "actor-director", {
        revision: 1,
        decision: "approve",
        departmentId: "dept-1",
        roles: [{ roleKey: "employee" }],
        identityVerified: true,
        confirmationPassword: "wrong"
      })
    ).rejects.toBeInstanceOf(ConflictException);

    await expect(
      service.review("reg-1", "actor-director", {
        revision: 2,
        decision: "approve",
        departmentId: "dept-1",
        roles: [{ roleKey: "engineering_tech" as never, scope: "project", projectId: "project-1" }],
        identityVerified: true,
        confirmationPassword: "wrong"
      })
    ).rejects.toThrow("该岗位已停用移除，不能新增配置");

    expect(auth.preparePasswordConfirmation).not.toHaveBeenCalled();
    expect(auth.confirmPassword).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("queues employee_onboarding duty SMS to active global chairmen when referring to chairman_review and to comprehensive_directors on resubmit", async () => {
    const updatedAfterRefer = {
      id: "reg-1",
      name: "新财务",
      phone: "13900002222",
      passwordHash: "hash",
      status: "chairman_review",
      revision: 2,
      reason: "财务岗位转董事长",
      createdAt: new Date("2026-12-10T00:00:00.000Z"),
      phoneVerifiedAt: new Date("2026-12-10T00:00:00.000Z"),
      mustChangePassword: false,
      credentialVersion: 0
    };
    const updatedAfterResubmit = {
      ...updatedAfterRefer,
      id: "reg-2",
      status: "pending",
      revision: 3,
      reason: ""
    };

    const tx = {
      user: {
        findUnique: jest.fn(async ({ where }: { where: { id?: string; phone?: string } }) =>
          where.id === "actor-director" ? { id: "actor-director", isActive: true } : null
        ),
        findMany: jest.fn(async ({ where }: { where: { id: { in: string[] }; isActive?: boolean } }) =>
          where.id.in
            .filter((id) => id !== "chair-inactive" && id !== "dir-inactive")
            .map((id) => ({ id }))
        )
      },
      userPosition: {
        findMany: jest.fn(async ({ where }: { where: { userId?: string; positionId?: string } }) => {
          if (where.userId === "actor-director") return [{ positionId: "pos-comprehensive_director" }];
          if (where.positionId === "pos-chairman") {
            return [{ userId: "chair-1" }, { userId: "chair-inactive" }];
          }
          if (where.positionId === "pos-comprehensive_director") {
            return [{ userId: "actor-director" }, { userId: "dir-inactive" }];
          }
          return [];
        })
      },
      position: {
        findMany: jest.fn(async ({ where }: { where: { id?: { in?: string[] } } }) =>
          (where.id?.in ?? []).map((id) => ({
            id,
            key: id.replace(/^pos-/u, "")
          }))
        ),
        findUnique: jest.fn(async ({ where }: { where: { key: string } }) => ({
          id: `pos-${where.key}`,
          key: where.key
        }))
      },
      department: { findFirst: jest.fn().mockResolvedValue({ id: "dept-1", isActive: true }) },
      employeeRegistration: {
        findUnique: jest.fn().mockResolvedValue({ ...updatedAfterRefer, status: "pending", revision: 1 }),
        findUniqueOrThrow: jest.fn().mockResolvedValue(updatedAfterResubmit),
        update: jest.fn().mockResolvedValue(updatedAfterRefer),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      $queryRaw: jest.fn().mockResolvedValue([{ id: "reg-1" }]),
      $executeRaw: jest.fn().mockResolvedValue(1)
    };

    const prisma = {
      ...tx,
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx))
    };
    const auth = {
      preparePasswordConfirmation: jest.fn().mockResolvedValue({ verified: true }),
      assertConfirmedPasswordInTransaction: jest.fn().mockResolvedValue(undefined),
      confirmPassword: jest.fn().mockResolvedValue(undefined)
    };
    const tokens = {
      verifyApplicationToken: jest.fn().mockReturnValue({ sub: "reg-2", ver: 0 })
    };
    const independentNotices = {
      queueDuty: jest.fn().mockResolvedValue(true),
      afterCommit: jest.fn().mockResolvedValue(undefined)
    };

    const service = new EmployeeOnboardingService(
      prisma as never,
      auth as never,
      tokens as never,
      { record: jest.fn() } as never,
      { enabled: jest.fn().mockReturnValue(true) } as never,
      independentNotices as never
    );

    const referResult = await service.review("reg-1", "actor-director", {
      revision: 1,
      decision: "refer",
      departmentId: "dept-1",
      roles: [{ roleKey: "finance_staff" }],
      identityVerified: true,
      reason: "财务岗位转董事长",
      confirmationPassword: "ok"
    });
    expect(referResult.status).toBe("chairman_review");
    expect(independentNotices.queueDuty).toHaveBeenCalledWith(tx, {
      domain: "employee_onboarding",
      reviewKind: "employee_registration",
      businessId: "reg-1",
      recipientUserIds: ["chair-1"],
      actorUserId: "actor-director",
      eventKey: "refer:rev:2",
      stage: "chairman_review"
    });
    expect(independentNotices.afterCommit).toHaveBeenCalledTimes(1);

    independentNotices.queueDuty.mockClear();
    independentNotices.afterCommit.mockClear();

    const resubmitResult = await service.resubmit(
      { name: "新员工改名", revision: 2 },
      "Bearer app-token"
    );
    expect(resubmitResult.status).toBe("pending");
    expect(independentNotices.queueDuty).toHaveBeenCalledWith(tx, {
      domain: "employee_onboarding",
      reviewKind: "employee_registration",
      businessId: "reg-2",
      recipientUserIds: ["actor-director"],
      actorUserId: null,
      eventKey: "resubmit:rev:3",
      stage: "pending"
    });
    expect(independentNotices.afterCommit).toHaveBeenCalledTimes(1);
  });
});
