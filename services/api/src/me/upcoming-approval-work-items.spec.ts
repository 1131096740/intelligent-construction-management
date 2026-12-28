import { Prisma } from "@prisma/client";
import { MeService } from "./me.service";

describe("PR2 Plan A: MeService.getWorkItems upcomingApproval & red-dot exclusivity", () => {
  function createMockPrisma(options: {
    users: Array<{ id: string; name: string; isActive?: boolean }>;
    roles: Array<{ userId: string; roleKey: string; projectId?: string | null }>;
    projects?: Array<{ id: string; name: string }>;
    approvalInstances?: Array<Record<string, unknown>>;
    paymentRequests?: Array<Record<string, unknown>>;
    generalProcurements?: Array<Record<string, unknown>>;
    companyTransfers?: Array<Record<string, unknown>>;
    contractTakeovers?: Array<Record<string, unknown>>;
    contracts?: Array<Record<string, unknown>>;
    contractTaxFactRevisions?: Array<Record<string, unknown>>;
    approvalActionLogs?: Array<Record<string, unknown>>;
    auditLogs?: Array<Record<string, unknown>>;
  }) {
    const uniqueRoles = [...new Set(options.roles.map((r) => r.roleKey))];
    const positions = uniqueRoles.map((key) => ({ id: `pos-${key}`, key }));
    const userPositions = options.roles.map((r) => ({
      userId: r.userId,
      positionId: `pos-${r.roleKey}`,
      projectId: r.projectId ?? null
    }));
    const projects = options.projects ?? [{ id: "proj-1", name: "示范项目" }];
    const users = options.users.map((u) => ({ isActive: true, ...u }));
    const instances = options.approvalInstances ?? [];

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
      project: {
        findMany: jest.fn().mockResolvedValue(projects),
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) => projects.find((p) => p.id === where.id) ?? null)
      },
      user: {
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) => users.find((u) => u.id === where.id) ?? null),
        findMany: jest.fn(async ({ where }: { where?: { id?: { in?: string[] } } } = {}) =>
          where?.id?.in ? users.filter((u) => where.id!.in!.includes(u.id)) : users
        )
      },
      approvalInstance: {
        findMany: jest.fn(async ({ where }: { where?: { applicantUserId?: string; businessType?: { in?: string[] }; OR?: Array<{ businessType?: { in?: string[] } }> } } = {}) => {
          if (where?.applicantUserId) {
            return instances.filter((i) => i.applicantUserId === where.applicantUserId);
          }
          if (where?.businessType?.in) {
            return instances.filter((i) => where.businessType!.in!.includes(String(i.businessType)));
          }
          if (Array.isArray(where?.OR)) {
            const allowedTypes = new Set(where.OR.flatMap((c) => c.businessType?.in ?? []));
            if (allowedTypes.size) {
              return instances.filter((i) => allowedTypes.has(String(i.businessType)));
            }
          }
          return instances;
        })
      },
      paymentRequest: { findMany: jest.fn().mockResolvedValue(options.paymentRequests ?? []) },
      generalProcurement: { findMany: jest.fn().mockResolvedValue(options.generalProcurements ?? []) },
      companyTransfer: { findMany: jest.fn().mockResolvedValue(options.companyTransfers ?? []) },
      contractTakeover: {
        findMany: jest.fn(async ({ where }: { where?: { takeoverStatus?: { in?: string[] } } } = {}) => {
          const all = options.contractTakeovers ?? [];
          if (where?.takeoverStatus?.in) {
            return all.filter((r) => where.takeoverStatus!.in!.includes(String(r.takeoverStatus)));
          }
          return all;
        }),
        count: jest.fn().mockResolvedValue(0)
      },
      contract: { findMany: jest.fn().mockResolvedValue(options.contracts ?? []) },
      contractTaxFactRevision: { findMany: jest.fn().mockResolvedValue(options.contractTaxFactRevisions ?? []) },
      approvalActionLog: { findMany: jest.fn().mockResolvedValue(options.approvalActionLogs ?? []) },
      auditLog: { findMany: jest.fn().mockResolvedValue(options.auditLogs ?? []) }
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

  it("populates upcomingApproval for downstream formal serial + independent multi-step flows while keeping red-dot navBadgeCounts 100% exclusive", async () => {
    const now = new Date();
    const prisma = createMockPrisma({
      users: [
        { id: "u-applicant", name: "申请人小王" },
        { id: "u-pm", name: "张项目经理" },
        { id: "u-cd", name: "李合同主管" },
        { id: "u-fin", name: "赵财务主管" },
        { id: "u-cashier", name: "陈出纳" }
      ],
      roles: [
        { userId: "u-pm", roleKey: "project_manager", projectId: "proj-1" },
        { userId: "u-cd", roleKey: "contract_director", projectId: null },
        { userId: "u-fin", roleKey: "finance_director", projectId: null },
        { userId: "u-cashier", roleKey: "finance_staff", projectId: null }
      ],
      approvalInstances: [
        {
          id: "inst-pay-1",
          businessType: "payment_request",
          businessId: "pay-1",
          flowType: "payment.approve",
          status: "in_progress",
          currentNodeIndex: 0,
          applicantUserId: "u-applicant",
          createdAt: now,
          updatedAt: now,
          frozenNodes: [
            {
              protocolVersion: 1,
              executionMode: "serial",
              name: "项目经理审批",
              mode: "any",
              roleKeys: ["project_manager"],
              roleScopesByRole: { project_manager: "project" },
              candidateUserIdsByRole: { project_manager: ["u-pm"] },
              approvedRoleKeys: []
            },
            {
              protocolVersion: 1,
              executionMode: "serial",
              name: "合同部主管审批",
              mode: "any",
              roleKeys: ["contract_director"],
              roleScopesByRole: { contract_director: "global" },
              candidateUserIdsByRole: { contract_director: ["u-cd"] },
              approvedRoleKeys: []
            },
            {
              protocolVersion: 1,
              executionMode: "serial",
              name: "财务主管审批",
              mode: "any",
              roleKeys: ["finance_director"],
              roleScopesByRole: { finance_director: "global" },
              candidateUserIdsByRole: { finance_director: ["u-fin"] },
              approvedRoleKeys: []
            }
          ]
        }
      ],
      paymentRequests: [
        {
          id: "pay-1",
          projectId: "proj-1",
          contractId: "c-1",
          contractVersionId: null,
          settlementId: null,
          affiliateContractFactId: null,
          sourceType: "settlement",
          paymentSubjectType: "our_company",
          code: "FK-2026-001",
          paymentMatter: "一期进度款",
          amountCalculationExplanation: null,
          requestedAmountCents: 200000n
        }
      ],
      contracts: [
        {
          id: "c-1",
          projectId: "proj-1",
          code: "HT-2026-001",
          temporaryCode: null,
          name: "主体施工合同",
          contractTypeKey: "labor_subcontract",
          counterparty: "劳务公司甲",
          companyEntityName: "我方公司",
          voidedAt: null
        }
      ],
      contractTakeovers: [
        {
          id: "tk-1",
          projectId: "proj-1",
          contractId: "c-1",
          takeoverStatus: "pending_cashier",
          submittedByUserId: "u-applicant",
          createdByUserId: "u-applicant",
          submittedAt: now,
          updatedAt: now
        },
        {
          id: "tk-draft",
          projectId: "proj-1",
          contractId: "c-1",
          takeoverStatus: "draft",
          submittedByUserId: null,
          createdByUserId: "u-applicant",
          submittedAt: null,
          updatedAt: now
        }
      ]
    });

    const service = new MeService(prisma as never, {} as never, {} as never);
    const result = await service.getWorkItems("u-fin", { fresh: true });

    // 1. 财务主管在 payment_request（第 2 棒，差 2 棒）与 takeover_review（第 1 棒，差 1 棒）均进入 upcomingApproval
    expect(result.approvalCenterMeta?.upcomingApprovalTotal).toBe(2);
    expect(result.approvalCenter.upcomingApproval).toHaveLength(2);

    // 排序按 nodesAheadCount 升序：takeover (差1棒) 在前，payment (差2棒) 在后
    const [firstUpcoming, secondUpcoming] = result.approvalCenter.upcomingApproval;
    expect(firstUpcoming).toMatchObject({
      approvalInstanceId: "independent:takeover_review:tk-1",
      progressInstanceId: "independent:takeover_review:tk-1",
      canHandle: false,
      currentNodeIndex: 0,
      totalNodeCount: 3,
      myUpcomingNodeIndex: 1,
      myUpcomingNodeName: "财务主管复核",
      nodesAheadCount: 1,
      canRemind: true,
      currentHandlerNames: ["陈出纳"]
    });
    expect(secondUpcoming).toMatchObject({
      approvalInstanceId: "inst-pay-1",
      progressInstanceId: "inst-pay-1",
      canHandle: false,
      currentNodeIndex: 0,
      totalNodeCount: 3,
      myUpcomingNodeIndex: 2,
      myUpcomingNodeName: "财务主管审批",
      nodesAheadCount: 2,
      canRemind: true,
      currentHandlerNames: ["张项目经理"]
    });

    // 2. 草稿 tk-draft 绝不泄露
    expect(result.approvalCenter.upcomingApproval.map((i) => i.businessId)).not.toContain("tk-draft");

    // 3. 硬性红点互斥不变量：upcomingApproval 绝不进入 pending / pendingApproval / navBadgeCounts
    expect(result.queues.pending).toEqual([]);
    expect(result.approvalCenter.pendingApproval).toEqual([]);
    expect(result.approvalCenterMeta?.pendingApprovalTotal).toBe(0);
    expect(result.navBadgeCounts?.["/审批中心"]).toBeUndefined();
    expect(result.navBadgeCounts?.["/首页"]).toBeUndefined();
  });

  it("sets canRemind=false when active node is in cooldown and returns empty upcomingApproval for super_admin", async () => {
    const now = new Date();
    const prisma = createMockPrisma({
      users: [
        { id: "u-applicant", name: "申请人" },
        { id: "u-pm", name: "张项目经理" },
        { id: "u-fin", name: "赵财务主管" },
        { id: "u-admin", name: "系统超管" }
      ],
      roles: [
        { userId: "u-pm", roleKey: "project_manager", projectId: "proj-1" },
        { userId: "u-fin", roleKey: "finance_director", projectId: null },
        { userId: "u-admin", roleKey: "super_admin", projectId: null }
      ],
      approvalInstances: [
        {
          id: "inst-ct-1",
          businessType: "company_transfer",
          businessId: "ct-1",
          flowType: "company_transfer.approve",
          status: "in_progress",
          currentNodeIndex: 0,
          applicantUserId: "u-applicant",
          createdAt: now,
          updatedAt: now,
          frozenNodes: [
            {
              protocolVersion: 1,
              executionMode: "serial",
              name: "项目经理审批",
              mode: "any",
              roleKeys: ["project_manager"],
              candidateUserIdsByRole: { project_manager: ["u-pm"] },
              approvedRoleKeys: []
            },
            {
              protocolVersion: 1,
              executionMode: "serial",
              name: "财务主管审批",
              mode: "any",
              roleKeys: ["finance_director"],
              candidateUserIdsByRole: { finance_director: ["u-fin"] },
              approvedRoleKeys: []
            }
          ]
        }
      ],
      companyTransfers: [
        {
          id: "ct-1",
          code: "HZ-001",
          status: "submitted",
          approvalInstanceId: "inst-ct-1",
          protocolVersion: 2,
          requiresParallelRepaymentApproval: false,
          sourceProjectId: "proj-1",
          destinationProjectId: null,
          amountCents: 100000n,
          reason: "项目资金调拨",
          frozenParties: { sourceCompany: { name: "甲公司" }, destinationCompany: { name: "乙公司" } },
          applicantUserId: "u-applicant",
          createdAt: now
        }
      ],
      approvalActionLogs: [
        {
          approvalInstanceId: "inst-ct-1",
          action: "remind",
          createdAt: new Date(now.getTime() - 60_000),
          metadata: { kind: "sms_request", dutyIndexes: [0], currentNodeIndex: 0 }
        }
      ]
    });

    const service = new MeService(prisma as never, {} as never, {} as never);
    const finResult = await service.getWorkItems("u-fin", { fresh: true });
    expect(finResult.approvalCenter.upcomingApproval).toHaveLength(1);
    expect(finResult.approvalCenter.upcomingApproval[0]).toMatchObject({
      approvalInstanceId: "inst-ct-1",
      canHandle: false,
      canRemind: false,
      nodesAheadCount: 1,
      myUpcomingNodeName: "财务主管审批"
    });

    const adminResult = await service.getWorkItems("u-admin", { fresh: true });
    expect(adminResult.approvalCenter.upcomingApproval).toEqual([]);
    expect(adminResult.approvalCenterMeta?.upcomingApprovalTotal).toBe(0);
    expect(new Prisma.Decimal("1.00").toFixed(2)).toBe("1.00");
  });
});
