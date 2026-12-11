import { EmployeeOnboardingService } from "./employee-onboarding.service";
import { PersonnelLifecycleService } from "./personnel-lifecycle.service";

describe("入职申请待办列表与员工详情入职审批单关联", () => {
  it("EmployeeOnboardingService.list 仅返回待处理和退回中的入职申请，不混入已开通记录", async () => {
    const findMany = jest.fn(async ({ where }: { where: { status: string | { in: string[] } } }) => {
      if (typeof where.status === "object" && where.status.in.includes("pending")) {
        return [
          {
            id: "reg-pending",
            name: "待审员工",
            phone: "13900001001",
            status: "pending",
            revision: 1,
            reason: "",
            createdAt: new Date("2026-12-10T01:00:00.000Z"),
            phoneVerifiedAt: new Date("2026-12-10T01:00:00.000Z"),
            mustChangePassword: false,
            departmentId: null,
            proposedRoles: []
          }
        ];
      }
      if (where.status === "returned") {
        return [
          {
            id: "reg-returned",
            name: "退回员工",
            phone: "13900001002",
            status: "returned",
            revision: 2,
            reason: "请核对姓名",
            createdAt: new Date("2026-12-09T01:00:00.000Z"),
            phoneVerifiedAt: null,
            mustChangePassword: false,
            departmentId: null,
            proposedRoles: []
          }
        ];
      }
      throw new Error(`Unexpected status query: ${JSON.stringify(where.status)}`);
    });
    const count = jest.fn().mockResolvedValue(1);
    const prisma = {
      user: { findUnique: jest.fn().mockResolvedValue({ id: "actor", isActive: true }) },
      userPosition: { findMany: jest.fn().mockResolvedValue([{ userId: "actor", positionId: "pos-chairman", projectId: null }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-chairman", key: "chairman" }]) },
      employeeRegistration: { findMany, count }
    };
    const service = new EmployeeOnboardingService(prisma as never, {} as never, {} as never, {} as never, {} as never);

    const result = await service.list("actor");

    expect(result.pendingCount).toBe(1);
    expect(result.applications.map((row) => ({ id: row.id, status: row.status }))).toEqual([
      { id: "reg-pending", status: "pending" },
      { id: "reg-returned", status: "returned" }
    ]);
    for (const [args] of findMany.mock.calls) {
      expect(JSON.stringify(args)).not.toContain("approved");
    }
  });

  it("PersonnelLifecycleService.history 对已通过自助入职开通的员工返回入职审批单信息，直接建号员工返回 null", async () => {
    const registrationByUserId: Record<string, { id: string; status: string; createdAt: Date; reviewedAt: Date | null } | null> = {
      "user-onboarded": {
        id: "reg-approved-1",
        status: "approved",
        createdAt: new Date("2026-12-08T02:00:00.000Z"),
        reviewedAt: new Date("2026-12-08T03:30:00.000Z")
      },
      "user-direct": null
    };
    const tx = {
      user: { findUnique: jest.fn().mockResolvedValue({ id: "actor", isActive: true }) },
      userPosition: { findMany: jest.fn().mockResolvedValue([{ userId: "actor", positionId: "pos-chairman", projectId: null }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-chairman", key: "chairman" }]) },
      employmentPeriod: { findMany: jest.fn().mockResolvedValue([]) },
      personnelChange: { findMany: jest.fn().mockResolvedValue([]) },
      employeeRegistration: {
        findUnique: jest.fn(async ({ where }: { where: { userId: string } }) => registrationByUserId[where.userId] ?? null)
      }
    };
    const prisma = {
      $transaction: jest.fn(async (run: (client: typeof tx) => Promise<unknown>) => run(tx))
    };
    const service = new PersonnelLifecycleService(prisma as never, {} as never, {} as never, {} as never, {} as never);

    const onboarded = await service.history("actor", "user-onboarded");
    expect(onboarded.onboardingRegistration).toEqual({
      id: "reg-approved-1",
      status: "approved",
      createdAt: new Date("2026-12-08T02:00:00.000Z"),
      reviewedAt: new Date("2026-12-08T03:30:00.000Z")
    });

    const direct = await service.history("actor", "user-direct");
    expect(direct.onboardingRegistration).toBeNull();
  });
});
