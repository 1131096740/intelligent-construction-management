import { BadRequestException } from "@nestjs/common";
import { PersonnelLifecycleService } from "./personnel-lifecycle.service";
import { ProjectRosterManagementService } from "./project-roster-management.service";

describe("PersonnelLifecycleService 与 ProjectRosterManagementService 岗位命名规范化及退役岗位治理", () => {
  function createPersonnelHarness(overrides?: {
    positions?: Array<{ id: string; key: string; name: string }>;
    projectMembers?: Array<{ id: string; userId: string; projectId: string; positionKey: string }>;
    globalRoles?: Array<{ id: string; userId: string; positionId: string; projectId: string | null }>;
    additionCanApply?: boolean;
  }) {
    const positions = overrides?.positions ?? [
      { id: "pos-chairman", key: "chairman", name: "董事长" },
      { id: "pos-chief", key: "engineering_director", name: "项目总工" },
      { id: "pos-retired", key: "engineering_tech", name: "技术负责人" }
    ];
    const tx = {
      $executeRaw: jest.fn().mockResolvedValue(0),
      $queryRaw: jest.fn().mockResolvedValue([{ id: "actor" }]),
      user: {
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) =>
          where.id === "actor"
            ? { id: "actor", isActive: true }
            : {
                id: "target-user",
                name: "张工",
                departmentId: "dept-1",
                isActive: true,
                sessionVersion: 1,
                requiresChairmanManagement: false
              }
        ),
        findMany: jest.fn().mockResolvedValue([
          { id: "actor", isActive: true, sessionVersion: 1 },
          { id: "target-user", isActive: true, sessionVersion: 1 }
        ]),
        update: jest.fn().mockResolvedValue({ id: "target-user" })
      },
      position: {
        findMany: jest.fn().mockResolvedValue(positions)
      },
      userPosition: {
        findMany: jest.fn(async ({ where }: { where?: { userId?: string } }) => {
          if (where?.userId === "actor") {
            return [{ id: "up-actor", userId: "actor", positionId: "pos-chairman", projectId: null }];
          }
          if (where?.userId === "target-user") {
            return overrides?.globalRoles ?? [];
          }
          return [{ id: "up-actor", userId: "actor", positionId: "pos-chairman", projectId: null }, ...(overrides?.globalRoles ?? [])];
        }),
        deleteMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      projectMember: {
        findMany: jest.fn().mockResolvedValue(overrides?.projectMembers ?? []),
        deleteMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      projectRosterMember: {
        findMany: jest.fn().mockResolvedValue([]),
        deleteMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      employmentPeriod: {
        findMany: jest.fn().mockResolvedValue([
          { id: "period-1", userId: "target-user", startedOn: new Date("2026-01-01T00:00:00.000Z"), verified: true, endedAt: null, endedOn: null, companyEntityId: null }
        ])
      },
      approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
      approvalDelegation: { findMany: jest.fn().mockResolvedValue([]) },
      project: {
        findMany: jest.fn().mockResolvedValue([{ id: "project-1", isActive: true }]),
        findUnique: jest.fn().mockResolvedValue({ id: "project-1", isActive: true })
      },
      personnelChange: {
        findUnique: jest.fn().mockResolvedValue(null),
        findFirst: jest.fn().mockResolvedValue(null)
      }
    };
    const prisma = {
      ...tx,
      $transaction: jest.fn(async (run: (client: typeof tx) => Promise<unknown>) => run(tx))
    };
    const roles = {
      assertCanManageRoleInTransaction: jest.fn().mockResolvedValue(undefined)
    };
    const impacts = {
      evaluateRoleAddition: jest.fn().mockResolvedValue({
        preview: {
          canApply: overrides?.additionCanApply ?? false,
          blockingIssues: [{ code: "target_assignment_exists", message: "该规范岗位事实已存在" }]
        },
        targetCreate: null
      }),
      evaluateRoleRemovalBatch: jest.fn().mockResolvedValue({
        canApply: true,
        steps: []
      }),
      evaluateProjectRosterDeparture: jest.fn().mockResolvedValue({
        indirectApprovalIds: [],
        snapshotHash: "sha256:0"
      })
    };
    const service = new PersonnelLifecycleService(
      prisma as never,
      { confirmPassword: jest.fn() } as never,
      { record: jest.fn() } as never,
      roles as never,
      impacts as never
    );
    return { service, roles, impacts };
  }

  it("PersonnelLifecycleService 拦截新增已停用岗位 engineering_tech", async () => {
    const { service } = createPersonnelHarness();
    await expect(
      service.preview("actor", {
        commandKey: "11111111-1111-4111-8111-111111111111",
        userId: "target-user",
        action: "adjust",
        reason: "岗位调整",
        additions: [
          {
            operation: "add",
            userId: "target-user",
            scope: "project",
            projectId: "project-1",
            roleKey: "engineering_tech" as never
          }
        ]
      })
    ).rejects.toEqual(new BadRequestException("该岗位已停用移除，不能新增配置"));
  });

  it("PersonnelLifecycleService 阻断提示按 roleLabel 统一输出「项目技术总工」而非数据库旧名「项目总工」", async () => {
    const { service } = createPersonnelHarness({ additionCanApply: false });
    const preview = await service.preview("actor", {
      commandKey: "22222222-2222-4222-8222-222222222222",
      userId: "target-user",
      action: "adjust",
      reason: "岗位调整",
      additions: [
        {
          operation: "add",
          userId: "target-user",
          scope: "project",
          projectId: "project-1",
          roleKey: "engineering_director"
        }
      ]
    });
    expect(preview.canApply).toBe(false);
    expect(preview.blockingReasons).toEqual(["项目技术总工：该规范岗位事实已存在"]);
  });

  it("PersonnelLifecycleService 离职预览允许清理员工历史遗留的 engineering_tech 任职", async () => {
    const { service, impacts } = createPersonnelHarness({
      globalRoles: [
        { id: "up-legacy-tech", userId: "target-user", positionId: "pos-retired", projectId: null }
      ],
      projectMembers: [
        { id: "pm-legacy-tech", userId: "target-user", projectId: "project-1", positionKey: "engineering_tech" }
      ]
    });

    const preview = await service.preview("actor", {
      commandKey: "33333333-3333-4333-8333-333333333333",
      userId: "target-user",
      action: "offboard",
      reason: "员工离职"
    });
    expect(preview.canApply).toBe(true);
    expect(preview.blockingReasons).toEqual([]);
    expect(impacts.evaluateRoleRemovalBatch).toHaveBeenCalledWith(
      expect.anything(),
      {
        targets: expect.arrayContaining([
          expect.objectContaining({ scope: "global", roleKey: "engineering_tech" }),
          expect.objectContaining({ scope: "project", projectId: "project-1", roleKey: "engineering_tech" })
        ])
      },
      expect.any(Date)
    );
  });

  it("ProjectRosterManagementService 预览按 roleLabel 输出「项目技术总工」与「技术负责人（已停用）」", async () => {
    const tx = {
      user: {
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) =>
          where.id === "actor"
            ? { id: "actor", isActive: true }
            : { id: "target-user", name: "李工", isActive: true, sessionVersion: 1, requiresChairmanManagement: false }
        )
      },
      position: {
        findMany: jest.fn().mockResolvedValue([
          { id: "pos-chairman", key: "chairman", name: "董事长" },
          { id: "pos-chief", key: "engineering_director", name: "项目总工" },
          { id: "pos-retired", key: "engineering_tech", name: "技术负责人" }
        ])
      },
      userPosition: {
        findMany: jest.fn(async ({ where }: { where: { userId: string } }) =>
          where.userId === "actor"
            ? [{ id: "up-actor", userId: "actor", positionId: "pos-chairman", projectId: null }]
            : []
        )
      },
      project: {
        findUnique: jest.fn().mockResolvedValue({
          id: "project-1",
          name: "一号项目",
          isActive: true,
          updatedAt: new Date("2026-12-01T00:00:00.000Z")
        })
      },
      projectRosterMember: {
        findMany: jest.fn().mockResolvedValue([{ id: "roster-1", projectId: "project-1", userId: "target-user" }])
      },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([
          { id: "pm-1", projectId: "project-1", userId: "target-user", positionKey: "engineering_director" },
          { id: "pm-2", projectId: "project-1", userId: "target-user", positionKey: "engineering_tech" }
        ])
      }
    };
    const prisma = {
      $transaction: jest.fn(async (run: (client: typeof tx) => Promise<unknown>) => run(tx))
    };
    const impacts = {
      evaluateRoleRemovalBatch: jest.fn().mockResolvedValue({
        canApply: true,
        combinedSnapshotHash: "sha256:batch",
        steps: []
      }),
      evaluateProjectRosterDeparture: jest.fn().mockResolvedValue({
        indirectApprovalIds: [],
        snapshotHash: "sha256:departure"
      })
    };
    const service = new ProjectRosterManagementService(
      prisma as never,
      { confirmPassword: jest.fn() } as never,
      { record: jest.fn() } as never,
      impacts as never
    );

    const preview = await service.preview("actor", {
      operation: "leave",
      projectId: "project-1",
      userId: "target-user",
      reason: "项目调出"
    });
    expect(preview.canApply).toBe(true);
    expect(preview.projectRoleKeys).toEqual(["engineering_director", "engineering_tech"]);
    expect(preview.projectRoleNames).toEqual(["项目技术总工", "技术负责人（已停用）"]);
  });
});
