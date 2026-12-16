import { Prisma } from "@prisma/client";
import { MeService } from "./me.service";

const RAW_ENGLISH_ROLE_REGEX =
  /\b(chairman|general_manager|deputy_general_manager|project_manager|contract_director|contract_staff|budget_director|budget_staff|finance_director|finance_accountant|finance_staff|material_director|material_staff|engineering_department_director|engineering_department_member|engineering_director|engineering_foreman|engineering_tech|comprehensive_director|comprehensive_staff|employee|super_admin)\b/u;

describe("MeService pending handler read-model & zero English role leak", () => {
  function createWorkItemPrismaMock(options: {
    userId: string;
    userRoles: Array<{ userId: string; roleKey: string; name: string; projectId?: string | null }>;
    approvalInstances: Array<Record<string, unknown>>;
    outboundLoans?: Array<Record<string, unknown>>;
  }) {
    const uniqueRoleKeys = [...new Set(options.userRoles.map((r) => r.roleKey))];
    const positions = uniqueRoleKeys.map((key) => ({ id: `pos-${key}`, key }));
    const userPositions = options.userRoles.map((r) => ({
      userId: r.userId,
      positionId: `pos-${r.roleKey}`,
      projectId: r.projectId ?? null
    }));
    const users = [
      ...new Map(
        options.userRoles.map((r) => [r.userId, { id: r.userId, name: r.name, isActive: true }])
      ).values()
    ];

    const emptyDelegate = {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue(null),
      findUnique: jest.fn().mockResolvedValue(null),
      count: jest.fn().mockResolvedValue(0),
      groupBy: jest.fn().mockResolvedValue([])
    };

    const base: Record<string, unknown> = {
      position: {
        findMany: jest.fn(async ({ where }: { where?: { id?: { in?: string[] }; key?: { in?: string[] } } } = {}) => {
          if (where?.id?.in) return positions.filter((p) => where.id!.in!.includes(p.id));
          if (where?.key?.in) return positions.filter((p) => where.key!.in!.includes(p.key));
          return positions;
        }),
        findUnique: jest.fn().mockResolvedValue(null)
      },
      userPosition: {
        findMany: jest.fn(async ({ where }: { where?: { userId?: string; positionId?: { in?: string[] }; projectId?: string | null } } = {}) => {
          let rows = userPositions;
          if (where?.userId) rows = rows.filter((r) => r.userId === where.userId);
          if (where?.positionId?.in) rows = rows.filter((r) => where.positionId!.in!.includes(r.positionId));
          if (where && "projectId" in where && where.projectId === null) {
            rows = rows.filter((r) => r.projectId === null);
          }
          return rows;
        })
      },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findMany: jest.fn().mockResolvedValue([]) },
      user: {
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) =>
          users.find((u) => u.id === where.id) ?? null
        ),
        findMany: jest.fn(async ({ where }: { where?: { id?: { in?: string[] } } } = {}) =>
          where?.id?.in ? users.filter((u) => where.id!.in!.includes(u.id)) : users
        )
      },
      approvalInstance: {
        findMany: jest.fn(async ({ where }: { where?: { applicantUserId?: string; status?: unknown } } = {}) => {
          if (where?.applicantUserId) {
            return options.approvalInstances.filter((i) => i.applicantUserId === where.applicantUserId);
          }
          return options.approvalInstances;
        })
      },
      outboundLoan: {
        findMany: jest.fn().mockResolvedValue(options.outboundLoans ?? [])
      }
    };

    const prisma: Record<string, unknown> = new Proxy(base, {
      get(target, prop: string) {
        if (prop in target) return target[prop];
        if (prop === "$transaction") return async (cb: (tx: unknown) => Promise<unknown>) => cb(prisma);
        if (prop === "$queryRaw") return async () => [];
        if (prop.startsWith("$") || prop === "then") return undefined;
        return emptyDelegate;
      }
    });
    return prisma;
  }

  it("maps historical outbound_loan frozenNodes without name to Chinese + real approver names with current user first", async () => {
    const now = new Date("2026-12-16T06:00:00Z");
    const prisma = createWorkItemPrismaMock({
      userId: "u-gm",
      userRoles: [
        { userId: "u-comp", roleKey: "comprehensive_director", name: "周综合" },
        { userId: "u-fin", roleKey: "finance_director", name: "李财务" },
        { userId: "u-chair", roleKey: "chairman", name: "赵董" },
        { userId: "u-gm", roleKey: "general_manager", name: "王总" },
        { userId: "u-applicant", roleKey: "comprehensive_staff", name: "孙经办" }
      ],
      approvalInstances: [
        {
          id: "inst-outbound-legacy",
          businessType: "outbound_loan",
          businessId: "loan-legacy-1",
          flowType: "outbound_loan.approve",
          status: "in_progress",
          currentNodeIndex: 0,
          applicantUserId: "u-applicant",
          createdAt: now,
          updatedAt: now,
          frozenNodes: [
            {
              protocolVersion: 1,
              executionMode: "parallel",
              mode: "any",
              roleKeys: ["comprehensive_director"],
              approvedRoleKeys: ["comprehensive_director"],
              roleScopesByRole: { comprehensive_director: "global" }
            },
            {
              protocolVersion: 1,
              executionMode: "parallel",
              mode: "any",
              roleKeys: ["finance_director"],
              approvedRoleKeys: [],
              roleScopesByRole: { finance_director: "global" }
            },
            {
              protocolVersion: 1,
              executionMode: "parallel",
              mode: "any",
              roleKeys: ["general_manager", "chairman"],
              approvedRoleKeys: [],
              roleScopesByRole: { general_manager: "global", chairman: "global" }
            }
          ]
        }
      ],
      outboundLoans: [
        {
          id: "loan-legacy-1",
          code: "CJ20261216-001",
          projectId: null,
          projectNameSnapshot: null,
          borrowerNameSnapshot: "合作单位甲",
          reason: "临时资金周转",
          amountYuan: new Prisma.Decimal("50000.0000"),
          createdByUserId: "u-applicant",
          createdAt: now
        }
      ]
    });

    const service = new MeService(prisma as never, {} as never, {} as never);
    const model = await service.getWorkItems("u-gm");
    const item = model.queues.pending.find((entry) => entry.id === "approval:inst-outbound-legacy");

    expect(item).toBeDefined();
    expect(item!.currentNode).toBe("董事长或总经理任一人审批");
    expect(item!.currentNode).not.toMatch(RAW_ENGLISH_ROLE_REGEX);
    // Parallel pending item includes ALL unfinished approvers across ALL active nodes, with current user sorted first!
    expect(item!.currentHandlerNames?.[0]).toBe("王总");
    expect(item!.currentHandlerNames).toEqual(["王总", "李财务", "赵董"]);
    expect(item!.currentHandlerMode).toBe("all");
    expect(item!.currentHandlerSubtitle).toBe("多人审批（已批 1/3）");
    expect(item!.businessCode).toBe("CJ20261216-001");
  });

  it("resolves single remaining OR-sign node without name to currentHandlerMode 'any' and zero English leaks", async () => {
    const now = new Date("2026-12-16T06:00:00Z");
    const prisma = createWorkItemPrismaMock({
      userId: "u-chair",
      userRoles: [
        { userId: "u-chair", roleKey: "chairman", name: "赵董" },
        { userId: "u-gm", roleKey: "general_manager", name: "王总" },
        { userId: "u-applicant", roleKey: "comprehensive_staff", name: "孙经办" }
      ],
      approvalInstances: [
        {
          id: "inst-outbound-or",
          businessType: "outbound_loan",
          businessId: "loan-or-1",
          flowType: "outbound_loan.approve",
          status: "in_progress",
          currentNodeIndex: 0,
          applicantUserId: "u-applicant",
          createdAt: now,
          updatedAt: now,
          frozenNodes: [
            {
              protocolVersion: 1,
              executionMode: "parallel",
              mode: "any",
              roleKeys: ["comprehensive_director"],
              approvedRoleKeys: ["comprehensive_director"],
              roleScopesByRole: { comprehensive_director: "global" }
            },
            {
              protocolVersion: 1,
              executionMode: "parallel",
              mode: "any",
              roleKeys: ["finance_director"],
              approvedRoleKeys: ["finance_director"],
              roleScopesByRole: { finance_director: "global" }
            },
            {
              protocolVersion: 1,
              executionMode: "parallel",
              mode: "any",
              roleKeys: ["general_manager", "chairman"],
              approvedRoleKeys: [],
              roleScopesByRole: { general_manager: "global", chairman: "global" }
            }
          ]
        }
      ],
      outboundLoans: [
        {
          id: "loan-or-1",
          code: "CJ20261216-002",
          projectId: null,
          projectNameSnapshot: null,
          borrowerNameSnapshot: "合作单位乙",
          reason: "短期拆借",
          amountYuan: new Prisma.Decimal("10000.0000"),
          createdByUserId: "u-applicant",
          createdAt: now
        }
      ]
    });

    const service = new MeService(prisma as never, {} as never, {} as never);
    const model = await service.getWorkItems("u-chair");
    const item = model.queues.pending.find((entry) => entry.id === "approval:inst-outbound-or");

    expect(item).toBeDefined();
    expect(item!.currentNode).toBe("董事长或总经理任一人审批");
    expect(item!.currentHandlerNames).toEqual(["赵董", "王总"]);
    expect(item!.currentHandlerMode).toBe("any");
    expect(item!.currentHandlerSubtitle).toBe("董事长或总经理任一人审批");
    expect(JSON.stringify(item)).not.toMatch(RAW_ENGLISH_ROLE_REGEX);
  });
});
