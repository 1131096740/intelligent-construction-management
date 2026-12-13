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

    expect(auth.preparePasswordConfirmation).not.toHaveBeenCalled();
    expect(auth.confirmPassword).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
