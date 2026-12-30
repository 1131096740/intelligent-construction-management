import { ApprovalDelegationService } from "./approval-delegation.service";

describe("ApprovalDelegationService", () => {
  const audit = {
    record: jest.fn()
  };

  beforeEach(() => {
    audit.record.mockReset();
  });

  it("rejects new unscoped standing delegation without modifying historical consumers", async () => {
    const prisma = {
      approvalDelegation: {
        create: jest.fn().mockResolvedValue({
          id: "delegation-1",
          fromUserId: "user-a",
          toUserId: "user-b"
        })
      },
      user: {
        findFirst: jest.fn().mockResolvedValue({ id: "user-b" })
      },
      userPosition: { findMany: jest.fn().mockResolvedValue([{ userId: "user-b" }]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const projectVisibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["project-1"])
    };
    const service = new ApprovalDelegationService(
      prisma as never,
      audit as never,
      projectVisibility as never
    );

    await expect(service.create("user-a", {
      toUserId: "user-b", startsAt: "2026-06-23T00:00:00.000Z", endsAt: "2026-07-23T00:00:00.000Z"
    })).rejects.toThrow("请选择明确的审批职责");
    expect(prisma.approvalDelegation.create).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("rejects a partially scoped delegation", async () => {
    const prisma = { approvalDelegation: { create: jest.fn() } };
    const service = new ApprovalDelegationService(prisma as never, audit as never);

    await expect(
      service.create("user-a", {
        toUserId: "user-b",
        startsAt: "2026-06-23T00:00:00.000Z",
        endsAt: "2026-07-23T00:00:00.000Z",
        actionKey: "clearing.confirm"
      })
    ).rejects.toThrow("作用域必须同时包含动作、资源类型和资源标识");
    expect(prisma.approvalDelegation.create).not.toHaveBeenCalled();
  });

  it("uses updated plain-Chinese guidance when given an unsupported delegation scope", async () => {
    const prisma = { approvalDelegation: { create: jest.fn() } };
    const service = new ApprovalDelegationService(prisma as never, audit as never);

    await expect(
      service.create("user-a", {
        toUserId: "user-b",
        startsAt: "2026-06-23T00:00:00.000Z",
        endsAt: "2026-07-23T00:00:00.000Z",
        actionKey: "contract.approve",
        resourceType: "contract_version",
        resourceId: "cv-1"
      })
    ).rejects.toThrow("当前不支持该委托作用域，请选择需要委托的具体审批职责");
    expect(prisma.approvalDelegation.create).not.toHaveBeenCalled();
  });

  it("rejects a delegation target outside the delegator visible projects", async () => {
    const prisma = {
      approvalDelegation: { create: jest.fn() },
      user: { findFirst: jest.fn().mockResolvedValue(null) },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const projectVisibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["project-1"])
    };
    const service = new ApprovalDelegationService(
      prisma as never,
      audit as never,
      projectVisibility as never
    );

    await expect(
      service.create("user-a", {
        toUserId: "user-b",
        startsAt: "2026-06-23T00:00:00.000Z",
        endsAt: "2026-07-23T00:00:00.000Z"
      })
    ).rejects.toThrow("只能委托给同项目可协作人员，请重新选择接收人");
    expect(prisma.approvalDelegation.create).not.toHaveBeenCalled();
  });

  it("rejects a delegation that targets the delegator", async () => {
    const prisma = {
      approvalDelegation: { create: jest.fn() }
    };
    const service = new ApprovalDelegationService(prisma as never, audit as never);

    await expect(
      service.create("user-a", {
        toUserId: "user-a",
        startsAt: "2026-06-23T00:00:00.000Z",
        endsAt: "2026-07-23T00:00:00.000Z"
      })
    ).rejects.toThrow("请选择需要委托的审批接收人，不能委托给自己");
    expect(prisma.approvalDelegation.create).not.toHaveBeenCalled();
  });

  it("rejects a delegation window that does not end after it starts", async () => {
    const prisma = {
      approvalDelegation: { create: jest.fn() },
      user: { findFirst: jest.fn().mockResolvedValue({ id: "user-b" }) },
      userPosition: { findMany: jest.fn().mockResolvedValue([{ userId: "user-b" }]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const projectVisibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["project-1"])
    };
    const service = new ApprovalDelegationService(
      prisma as never,
      audit as never,
      projectVisibility as never
    );

    await expect(
      service.create("user-a", {
        toUserId: "user-b",
        startsAt: "2026-07-23T00:00:00.000Z",
        endsAt: "2026-06-23T00:00:00.000Z"
      })
    ).rejects.toThrow("委托结束时间必须晚于开始时间");
    expect(prisma.approvalDelegation.create).not.toHaveBeenCalled();
  });

  it("uses a business message when delegation dates are invalid", async () => {
    const prisma = {
      approvalDelegation: { create: jest.fn() },
      user: { findFirst: jest.fn().mockResolvedValue({ id: "user-b" }) },
      userPosition: { findMany: jest.fn().mockResolvedValue([{ userId: "user-b" }]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const projectVisibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["project-1"])
    };
    const service = new ApprovalDelegationService(
      prisma as never,
      audit as never,
      projectVisibility as never
    );

    await expect(
      service.create("user-a", {
        toUserId: "user-b",
        startsAt: "not-a-date",
        endsAt: "2026-07-23T00:00:00.000Z"
      })
    ).rejects.toThrow("委托有效期不正确，请重新选择开始和结束时间");
    expect(prisma.approvalDelegation.create).not.toHaveBeenCalled();
  });

  it("rejects a delegation target that is not an active user", async () => {
    const prisma = {
      approvalDelegation: { create: jest.fn() },
      user: { findFirst: jest.fn().mockResolvedValue(null) },
      userPosition: { findMany: jest.fn().mockResolvedValue([{ userId: "user-b" }]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const projectVisibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["project-1"])
    };
    const service = new ApprovalDelegationService(
      prisma as never,
      audit as never,
      projectVisibility as never
    );

    await expect(
      service.create("user-a", {
        toUserId: "user-b",
        startsAt: "2026-06-23T00:00:00.000Z",
        endsAt: "2026-07-23T00:00:00.000Z"
      })
    ).rejects.toThrow("委托接收人不存在或已停用，请重新选择");
    expect(prisma.approvalDelegation.create).not.toHaveBeenCalled();
  });

  it("lists delegations where the user is delegator or delegate", async () => {
    const prisma = {
      approvalDelegation: {
        findMany: jest.fn().mockResolvedValue([
          { id: "delegation-1", fromUserId: "user-a", toUserId: "user-b" }
        ])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "user-a", name: "委托人" },
          { id: "user-b", name: "受托人" }
        ])
      }
    };
    const service = new ApprovalDelegationService(prisma as never, audit as never);

    const result = await service.listForUser("user-a");

    expect(result).toEqual([
      {
        id: "delegation-1",
        fromUserId: "user-a",
        toUserId: "user-b",
        fromUserName: "委托人",
        toUserName: "受托人",
        projectName: null,
        summary: null,
        businessCode: null,
        targetPath: null
      }
    ]);
    expect(prisma.approvalDelegation.findMany).toHaveBeenCalledWith({
      where: { OR: [{ fromUserId: "user-a" }, { toUserId: "user-a" }] },
      orderBy: { createdAt: "desc" }
    });
    expect(prisma.user.findMany).toHaveBeenCalledWith({
      where: { id: { in: ["user-a", "user-b"] } },
      select: { id: true, name: true }
    });
  });

  it("does not expose internal accounts when delegation user names are unavailable", async () => {
    const prisma = {
      approvalDelegation: {
        findMany: jest.fn().mockResolvedValue([
          { id: "delegation-1", fromUserId: "from-internal-id", toUserId: "to-internal-id" }
        ])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([])
      }
    };
    const service = new ApprovalDelegationService(prisma as never, audit as never);

    const result = await service.listForUser("from-internal-id");

    expect(result).toEqual([
      {
        id: "delegation-1",
        fromUserId: "from-internal-id",
        toUserId: "to-internal-id",
        fromUserName: "未知委托人",
        toUserName: "未知受托人",
        projectName: null,
        summary: null,
        businessCode: null,
        targetPath: null
      }
    ]);
  });

  it("lists same-project active users as delegation targets", async () => {
    const prisma = {
      user: {
        findMany: jest.fn().mockResolvedValue([{ id: "user-b", name: "受托人" }])
      },
      userPosition: { findMany: jest.fn().mockResolvedValue([{ userId: "user-b" }]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([{ userId: "user-c" }]) }
    };
    const projectVisibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["project-1"])
    };
    const service = new ApprovalDelegationService(
      prisma as never,
      audit as never,
      projectVisibility as never
    );

    await expect(service.listActiveUserOptions("user-a")).resolves.toEqual([
      { id: "user-b", name: "受托人" }
    ]);
    expect(prisma.user.findMany).toHaveBeenCalledWith({
      where: {
        id: { in: ["user-b", "user-c"], not: "user-a" },
        isActive: true
      },
      orderBy: { name: "asc" },
      select: { id: true, name: true }
    });
  });

  it("lets only the delegator revoke a delegation", async () => {
    const prisma = {
      approvalDelegation: {
        findUnique: jest.fn().mockResolvedValue({
          id: "delegation-1",
          fromUserId: "user-a",
          toUserId: "user-b",
          enabled: true
        }),
        update: jest.fn()
      }
    };
    const service = new ApprovalDelegationService(prisma as never, audit as never);

    await expect(service.revoke("delegation-1", "user-b")).rejects.toThrow(
      "只有委托发起人可以撤销这条审批委托"
    );
    expect(prisma.approvalDelegation.update).not.toHaveBeenCalled();
  });

  it("uses a business message when the delegation to revoke is missing", async () => {
    const prisma = {
      approvalDelegation: {
        findUnique: jest.fn().mockResolvedValue(null),
        update: jest.fn()
      }
    };
    const service = new ApprovalDelegationService(prisma as never, audit as never);

    await expect(service.revoke("delegation-missing", "user-a")).rejects.toThrow(
      "审批委托记录不存在或已被删除"
    );
    expect(prisma.approvalDelegation.update).not.toHaveBeenCalled();
  });

  it("uses a business message when the delegation is already revoked", async () => {
    const prisma = {
      approvalDelegation: {
        findUnique: jest.fn().mockResolvedValue({
          id: "delegation-1",
          fromUserId: "user-a",
          toUserId: "user-b",
          enabled: false
        }),
        update: jest.fn()
      }
    };
    const service = new ApprovalDelegationService(prisma as never, audit as never);

    await expect(service.revoke("delegation-1", "user-a")).rejects.toThrow(
      "这条审批委托已撤销，无需重复操作"
    );
    expect(prisma.approvalDelegation.update).not.toHaveBeenCalled();
  });

  it("revokes a delegation by disabling it and records an audit entry", async () => {
    const prisma = {
      approvalDelegation: {
        findUnique: jest.fn().mockResolvedValue({
          id: "delegation-1",
          fromUserId: "user-a",
          toUserId: "user-b",
          enabled: true
        }),
        update: jest.fn().mockResolvedValue({ id: "delegation-1", enabled: false })
      }
    };
    const service = new ApprovalDelegationService(prisma as never, audit as never);

    const result = await service.revoke("delegation-1", "user-a");

    expect(result.enabled).toBe(false);
    expect(prisma.approvalDelegation.update).toHaveBeenCalledWith({
      where: { id: "delegation-1" },
      data: { enabled: false }
    });
    expect(audit.record).toHaveBeenCalledWith(prisma, {
      actorUserId: "user-a",
      action: "approval.delegation.revoke",
      businessType: "approval_delegation",
      businessId: "delegation-1",
      metadata: { toUserId: "user-b" }
    });
  });

  it("persists revocation reason into audit metadata for both regular and scoped duty delegations", async () => {
    const regularPrisma = {
      approvalDelegation: {
        findUnique: jest.fn().mockResolvedValue({
          id: "delegation-reason-1",
          fromUserId: "user-a",
          toUserId: "user-b",
          enabled: true
        }),
        update: jest.fn().mockResolvedValue({ id: "delegation-reason-1", enabled: false })
      }
    };
    const regularService = new ApprovalDelegationService(regularPrisma as never, audit as never);
    await regularService.revoke("delegation-reason-1", "user-a", "  已提前返岗，收回委托  ");
    expect(audit.record).toHaveBeenCalledWith(regularPrisma, {
      actorUserId: "user-a",
      action: "approval.delegation.revoke",
      businessType: "approval_delegation",
      businessId: "delegation-reason-1",
      metadata: { toUserId: "user-b", reason: "已提前返岗，收回委托" }
    });

    audit.record.mockReset();
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      approvalDelegation: {
        findUnique: jest.fn().mockResolvedValue({
          id: "delegation-scoped-1",
          fromUserId: "user-a",
          toUserId: "user-b",
          enabled: true,
          actionKey: "spot_procurement.approve",
          resourceType: "spot_procurement_approval_duty",
          resourceId: "inst-1:0"
        }),
        update: jest.fn().mockResolvedValue({ id: "delegation-scoped-1", enabled: false })
      }
    };
    const scopedPrisma = {
      approvalDelegation: {
        findUnique: jest.fn().mockResolvedValue({
          id: "delegation-scoped-1",
          fromUserId: "user-a",
          toUserId: "user-b",
          enabled: true,
          actionKey: "spot_procurement.approve",
          resourceType: "spot_procurement_approval_duty",
          resourceId: "inst-1:0"
        })
      },
      $transaction: jest.fn(async (cb: (client: typeof tx) => unknown) => cb(tx))
    };
    const scopedService = new ApprovalDelegationService(scopedPrisma as never, audit as never);
    await scopedService.revoke("delegation-scoped-1", "user-a", "节点责任调整");
    expect(audit.record).toHaveBeenCalledWith(tx, {
      actorUserId: "user-a",
      action: "approval.delegation.revoke",
      businessType: "approval_delegation",
      businessId: "delegation-scoped-1",
      metadata: {
        toUserId: "user-b",
        actionKey: "spot_procurement.approve",
        resourceType: "spot_procurement_approval_duty",
        resourceId: "inst-1:0",
        reason: "节点责任调整"
      }
    });
  });

  it("returns distinct active delegator ids for a delegate at a point in time", async () => {
    const now = new Date("2026-06-25T00:00:00.000Z");
    const client = {
      approvalDelegation: {
        findMany: jest.fn().mockResolvedValue([
          { fromUserId: "user-a" },
          { fromUserId: "user-a" },
          { fromUserId: "user-c" },
          { fromUserId: "user-inactive" }
        ])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "user-b", isActive: true },
          { id: "user-a", isActive: true },
          { id: "user-c", isActive: true },
          { id: "user-inactive", isActive: false }
        ])
      }
    };
    const service = new ApprovalDelegationService();

    const result = await service.activeDelegatorIds(client as never, "user-b", now);

    expect(result).toEqual(["user-a", "user-c"]);
    expect(client.approvalDelegation.findMany).toHaveBeenCalledWith({
      where: {
        toUserId: "user-b",
        actionKey: null,
        resourceType: null,
        resourceId: null,
        enabled: true,
        startsAt: { lte: now },
        endsAt: { gt: now }
      },
      select: { fromUserId: true }
    });
    expect(client.user.findMany).toHaveBeenCalledWith({
      where: { id: { in: ["user-b", "user-a", "user-c", "user-inactive"] } },
      select: { id: true, isActive: true }
    });
  });

  it("enriches listForUser with projectName, summary, businessCode, and targetPath across delegated business documents", async () => {
    const prisma = {
      approvalDelegation: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "del-spot",
            fromUserId: "u-a",
            toUserId: "u-b",
            resourceType: "spot_procurement_approval_duty",
            resourceId: "round-spot:0",
            createdAt: new Date("2026-12-15T01:00:00.000Z")
          },
          {
            id: "del-gen",
            fromUserId: "u-a",
            toUserId: "u-b",
            resourceType: "general_procurement_approval_duty",
            resourceId: "round-gen:0",
            createdAt: new Date("2026-12-15T02:00:00.000Z")
          }
        ])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "u-a", name: "委托人甲" },
          { id: "u-b", name: "受托人乙" }
        ])
      },
      auditLog: {
        findMany: jest.fn().mockResolvedValue([])
      },
      approvalInstance: {
        findMany: jest.fn().mockResolvedValue([
          { id: "round-spot", businessType: "spot_procurement_version", businessId: "spv-1" },
          { id: "round-gen", businessType: "general_procurement", businessId: "gp-1" }
        ])
      },
      spotProcurementVersion: {
        findMany: jest.fn().mockResolvedValue([
          { id: "spv-1", procurementId: "sp-1", reason: "现场急需钢筋采购" }
        ])
      },
      spotProcurement: {
        findMany: jest.fn().mockResolvedValue([
          { id: "sp-1", code: "LX-2026-009", projectId: "proj-1" }
        ])
      },
      generalProcurement: {
        findMany: jest.fn().mockResolvedValue([
          { id: "gp-1", code: "ZH-2026-003", projectId: null, reason: "办公电脑采购" }
        ])
      },
      project: {
        findMany: jest.fn().mockResolvedValue([{ id: "proj-1", name: "川西路桥项目" }])
      }
    };
    const service = new ApprovalDelegationService(prisma as never, audit as never);
    const list = await service.listForUser("u-a");
    expect(list).toEqual([
      expect.objectContaining({
        id: "del-spot",
        projectName: "川西路桥项目",
        summary: "现场急需钢筋采购",
        businessCode: "LX-2026-009",
        targetPath: "/零星采购/sp-1"
      }),
      expect.objectContaining({
        id: "del-gen",
        projectName: "公司日常",
        summary: "办公电脑采购",
        businessCode: "ZH-2026-003",
        targetPath: "/综合采购申请/gp-1"
      })
    ]);
  });

  it("R1 Audit Item 12: rejects revoke reason longer than 500 chars and accepts trimmed 500-char reason", async () => {
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const prisma = {
      approvalDelegation: {
        findUnique: jest.fn().mockResolvedValue({
          id: "del-len-1",
          fromUserId: "u-a",
          toUserId: "u-b",
          enabled: true,
          resourceType: null,
          resourceId: null,
          actionKey: null
        }),
        update: jest.fn().mockResolvedValue({ id: "del-len-1", enabled: false })
      }
    };
    const service = new ApprovalDelegationService(prisma as never, audit as never);

    await expect(
      service.revoke("del-len-1", "u-a", "字".repeat(501))
    ).rejects.toThrow("撤销原因最多填写 500 个字");
    expect(prisma.approvalDelegation.findUnique).not.toHaveBeenCalled();

    const exact500 = `  ${"字".repeat(500)}  `;
    await expect(service.revoke("del-len-1", "u-a", exact500)).resolves.toMatchObject({
      id: "del-len-1",
      enabled: false
    });
    expect(audit.record).toHaveBeenCalledWith(
      prisma,
      expect.objectContaining({
        metadata: expect.objectContaining({ reason: "字".repeat(500) })
      })
    );
  });

  it("P0-3: revoke atomically cleans matching delegationId and legacy delegate assignments from active ApprovalInstance frozenNodes", async () => {
    const activeInstance = {
      id: "inst-pay-1",
      status: "in_progress",
      frozenNodes: [
        {
          name: "董事长/总经理",
          mode: "any",
          roleKeys: ["chairman", "general_manager"],
          assignments: [
            {
              kind: "delegate",
              fromUserId: "gm-1",
              fromRoleKey: "general_manager",
              toUserId: "agent-1",
              delegationId: "del-pay-1",
              startsAt: "2026-12-01T00:00:00.000Z",
              endsAt: "2027-01-01T00:00:00.000Z"
            },
            {
              kind: "delegate",
              fromUserId: "gm-1",
              fromRoleKey: "chairman",
              toUserId: "agent-1"
            },
            {
              kind: "transfer",
              fromUserId: "chair-1",
              fromRoleKey: "chairman",
              toUserId: "agent-2"
            },
            {
              kind: "delegate",
              fromUserId: "gm-1",
              fromRoleKey: "general_manager",
              toUserId: "agent-other",
              delegationId: "del-other"
            }
          ]
        }
      ]
    };
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      approvalInstance: {
        findMany: jest.fn().mockResolvedValue([activeInstance]),
        findUnique: jest.fn().mockResolvedValue(activeInstance),
        update: jest.fn().mockResolvedValue({ id: "inst-pay-1" })
      },
      approvalDelegation: {
        findUnique: jest.fn().mockResolvedValue({
          id: "del-pay-1",
          fromUserId: "gm-1",
          toUserId: "agent-1",
          enabled: true,
          actionKey: "payment.approve",
          resourceType: "payment_request",
          resourceId: "pay-1"
        }),
        update: jest.fn().mockResolvedValue({ id: "del-pay-1", enabled: false })
      }
    };
    const prisma = {
      approvalDelegation: {
        findUnique: jest.fn().mockResolvedValue({
          id: "del-pay-1",
          fromUserId: "gm-1",
          toUserId: "agent-1",
          enabled: true,
          actionKey: "payment.approve",
          resourceType: "payment_request",
          resourceId: "pay-1"
        })
      },
      $transaction: jest.fn(async (cb: (client: typeof tx) => unknown) => cb(tx))
    };
    const service = new ApprovalDelegationService(prisma as never, audit as never);

    const updated = await service.revoke("del-pay-1", "gm-1", "收回委托");
    expect(updated).toEqual({ id: "del-pay-1", enabled: false });
    expect(tx.approvalInstance.findMany).toHaveBeenCalledWith({
      where: {
        status: { in: ["in_progress", "approval_pending"] },
        businessType: "payment_request",
        businessId: "pay-1"
      },
      orderBy: { id: "asc" },
      select: { id: true, status: true, frozenNodes: true }
    });
    expect(tx.approvalInstance.update).toHaveBeenCalledWith({
      where: { id: "inst-pay-1" },
      data: {
        frozenNodes: [
          expect.objectContaining({
            assignments: [
              {
                kind: "transfer",
                fromUserId: "chair-1",
                fromRoleKey: "chairman",
                toUserId: "agent-2"
              },
              {
                kind: "delegate",
                fromUserId: "gm-1",
                fromRoleKey: "general_manager",
                toUserId: "agent-other",
                delegationId: "del-other"
              }
            ]
          })
        ]
      }
    });
    expect(audit.record).toHaveBeenCalledWith(tx, {
      actorUserId: "gm-1",
      action: "approval.delegation.revoke",
      businessType: "approval_delegation",
      businessId: "del-pay-1",
      metadata: {
        toUserId: "agent-1",
        reason: "收回委托",
        cleanedApprovalInstanceIds: ["inst-pay-1"]
      }
    });
  });
});
