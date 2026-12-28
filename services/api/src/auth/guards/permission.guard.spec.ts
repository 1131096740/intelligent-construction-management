import { BadRequestException, ForbiddenException } from "@nestjs/common";
import type { ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { Public } from "../decorators/public.decorator";
import {
  RequireGlobalPositions,
  RequireScopedPositions
} from "../decorators/require-positions.decorator";
import { REQUIRED_PROJECT_ACTION_KEY } from "../decorators/require-project-role.decorator";
import { ServiceScopedAuth } from "../decorators/service-scoped-auth.decorator";
import { SpotProcurementAccessService } from "../../spot-procurement/spot-procurement-access.service";
import { PermissionGuard } from "./permission.guard";

function contextWithRequest(request: unknown, handler: () => void = () => undefined): ExecutionContext {
  return {
    getHandler: () => handler,
    getClass: () => ({}),
    switchToHttp: () => ({
      getRequest: () => request
    })
  } as unknown as ExecutionContext;
}

describe("PermissionGuard", () => {
  beforeEach(() => {
    jest
      .spyOn(SpotProcurementAccessService.prototype, "findPaymentProjectId")
      .mockResolvedValue(null);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  function buildPrisma(roleKey: string) {
    return {
      userPosition: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([{ positionId: "position-1" }])
          .mockResolvedValueOnce([])
      },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([{ id: "position-1", key: roleKey }])
      }
    };
  }

  function buildProjectPrisma(roleKey: string) {
    return {
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([{ positionKey: roleKey }])
      },
      position: { findMany: jest.fn().mockResolvedValue([]) }
    };
  }

  function buildProjectExpenseApprovalPrisma(options: {
    actorRoleKey?: string;
    candidateUserId?: string;
    assignmentRecipientUserId?: string;
    approvalBusinessId?: string;
  }) {
    const candidateUserId = options.candidateUserId ?? "frozen-reviewer-1";
    const approvalBusinessId = options.approvalBusinessId ?? "expense-1";
    return {
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: {
        findMany: jest.fn().mockResolvedValue(
          options.actorRoleKey
            ? [{ positionKey: options.actorRoleKey }]
            : []
        )
      },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: {
        findFirst: jest.fn().mockImplementation(
          ({ where }: { where: { businessType: string; businessId: string } }) =>
            Promise.resolve(
              where.businessType === "project_expense_request" &&
                where.businessId === approvalBusinessId
                ? {
                    currentNodeIndex: 0,
                    frozenNodes: [
                      {
                        roleKeys: ["finance_director"],
                        candidateUserIdsByRole: {
                          finance_director: [candidateUserId]
                        },
                        candidateUserIds: [candidateUserId],
                        ...(options.assignmentRecipientUserId
                          ? {
                              assignments: [
                                {
                                  kind: "transfer",
                                  fromUserId: candidateUserId,
                                  fromRoleKey: "finance_director",
                                  toUserId: options.assignmentRecipientUserId
                                }
                              ]
                            }
                          : {})
                      }
                    ]
                  }
                : null
            )
        )
      }
    };
  }

  function projectExpenseApproveGuard(prisma: unknown) {
    return new PermissionGuard(
      {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce("project_expense.approve")
      } as never,
      prisma as never
    );
  }

  function projectExpenseApprovalContext(userId: string) {
    return contextWithRequest({
      user: { id: userId },
      params: {
        projectId: "project-1",
        expenseRequestId: "expense-1"
      }
    });
  }

  it.each(["business_party.create", "project.master_data.manage"])(
    "checks active global master-data roles for %s",
    async (action) => {
      for (const roleKey of ["comprehensive_director", "chairman"]) {
        const prisma = {
          user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
          userPosition: {
            findMany: jest.fn().mockResolvedValue([{ positionId: "position-master" }])
          },
          position: { findMany: jest.fn().mockResolvedValue([{ id: "position-master", key: roleKey }]) }
        };
        const guard = new PermissionGuard({
          getAllAndOverride: jest.fn().mockReturnValueOnce(undefined).mockReturnValueOnce(action)
        } as never, prisma as never);
        await expect(guard.canActivate(contextWithRequest({ user: { id: "user-1" } })))
          .resolves.toBe(true);
        expect(prisma.userPosition.findMany).toHaveBeenCalledWith({
          where: { userId: "user-1", projectId: null },
          select: { positionId: true }
        });
      }
    }
  );

  it.each(["business_party.create", "project.master_data.manage"])(
    "rejects other roles, project-only appointments and inactive accounts for %s",
    async (action) => {
      for (const candidate of [
        { roleKey: "contract_staff", projectOnly: false, active: true },
        { roleKey: "contract_director", projectOnly: false, active: true },
        { roleKey: "finance_staff", projectOnly: false, active: true },
        { roleKey: "general_manager", projectOnly: false, active: true },
        { roleKey: "super_admin", projectOnly: false, active: true },
        { roleKey: "comprehensive_director", projectOnly: true, active: true },
        { roleKey: "chairman", projectOnly: false, active: false }
      ]) {
        const prisma = {
          user: { findUnique: jest.fn().mockResolvedValue({ isActive: candidate.active }) },
          userPosition: { findMany: jest.fn().mockResolvedValue(
            candidate.projectOnly ? [] : [{ positionId: "position-1" }]
          ) },
          position: { findMany: jest.fn().mockResolvedValue([{ id: "position-1", key: candidate.roleKey }]) }
        };
        const guard = new PermissionGuard({
          getAllAndOverride: jest.fn().mockReturnValueOnce(undefined).mockReturnValueOnce(action)
        } as never, prisma as never);
        await expect(guard.canActivate(contextWithRequest({
          user: { id: "user-1" }, params: { projectId: "project-1" }
        }))).rejects.toThrow();
      }
    }
  );

  it("blocks a project-scoped director from the governed final-file routes before the service, without tightening ordinary archive-file confirmation", async () => {
    const prisma = {
      contractVersion: { findUnique: jest.fn().mockResolvedValue({ contractId: "contract-1", contractGovernanceVersion: 1 }) },
      contract: { findUnique: jest.fn().mockResolvedValue({ projectId: "project-1" }) },
      contractSealTask: { findFirst: jest.fn().mockResolvedValue({ handlerUserId: "project-director-1" }) },
      userPosition: {
        findMany: jest.fn().mockImplementation(({ where }: { where: { projectId?: string | null } }) =>
          Promise.resolve(where.projectId === null ? [] : [{ positionId: "project-director-position" }])
        ),
        findFirst: jest.fn().mockResolvedValue(null)
      },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null)
      },
      position: {
        findMany: jest.fn().mockResolvedValue([{ id: "project-director-position", key: "contract_director" }]),
        findUnique: jest.fn().mockResolvedValue({ id: "project-director-position" })
      },
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) }
    };
    const guard = (action: "contract.archive.final.upload" | "contract.archive.confirm") => new PermissionGuard(
      {
        getAllAndOverride: jest.fn().mockReturnValueOnce(undefined).mockReturnValueOnce(action)
      } as never,
      prisma as never
    );
    const request = {
      user: { id: "project-director-1" },
      params: { contractVersionId: "version-1" }
    };

    await expect(guard("contract.archive.final.upload").canActivate(
      contextWithRequest(request, function uploadMutuallySignedFinal() {})
    )).rejects.toThrow("当前账号无权处理双方最终版合同归档");

    await expect(guard("contract.archive.confirm").canActivate(
      contextWithRequest(request, function confirmArchiveFile() {})
    )).resolves.toBe(true);
  });

  it.each([
    ["contract.tax_fact.supplement", "contract_staff"],
    ["contract.tax_fact.finance_review", "finance_director"],
    ["contract.tax_fact.confirm", "contract_director"]
  ] as const)("allows %s only for its assigned business position", async (action, roleKey) => {
    const allowedGuard = new PermissionGuard(
      {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce(action)
      } as never,
      buildProjectPrisma(roleKey) as never
    );
    await expect(
      allowedGuard.canActivate(
        contextWithRequest({
          user: { id: "user-1" },
          params: { projectId: "project-1" }
        })
      )
    ).resolves.toBe(true);

    const deniedGuard = new PermissionGuard(
      {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce(action)
      } as never,
      buildProjectPrisma("super_admin") as never
    );
    await expect(
      deniedGuard.canActivate(
        contextWithRequest({
          user: { id: "super-admin-1" },
          params: { projectId: "project-1" }
        })
      )
    ).rejects.toThrow("当前账号缺少执行该项目操作所需的岗位权限");
  });

  it("does not grant a global super admin the contract draft deletion business action", async () => {
    const guard = new PermissionGuard(
      {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce("contract.draft.delete")
      } as never,
      {
        ...buildPrisma("super_admin"),
        contractVersion: {
          findUnique: jest.fn().mockResolvedValue({ contractId: "contract-1" })
        },
        contract: {
          findUnique: jest.fn().mockResolvedValue({ projectId: "project-1" })
        }
      } as never
    );

    await expect(
      guard.canActivate(
        contextWithRequest({
          user: { id: "super-admin-1" },
          params: { contractVersionId: "contract-version-1" }
        })
      )
    ).rejects.toThrow("当前账号缺少执行该项目操作所需的岗位权限");
  });

  it("allows a project-scoped position to open a filtered aggregate ledger", async () => {
    const prisma = {
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([{ positionKey: "contract_staff" }])
      },
      position: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const guard = new PermissionGuard(
      {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(["contract_staff", "finance_director"])
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce("scoped")
          .mockReturnValueOnce("服务层按可见项目过滤聚合台账")
      } as never,
      prisma as never
    );

    await expect(
      guard.canActivate(contextWithRequest({ user: { id: "contract-staff-1" } }))
    ).resolves.toBe(true);
    expect(prisma.projectMember.findMany).toHaveBeenCalledWith({
      where: { userId: "contract-staff-1" }
    });
  });

  it("does not use an unrelated project role when a business action has no project context", async () => {
    const prisma = {
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([{ positionKey: "contract_staff" }])
      },
      position: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const guard = new PermissionGuard(
      {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce("contract.create")
      } as never,
      prisma as never
    );

    await expect(
      guard.canActivate(contextWithRequest({ user: { id: "contract-staff-1" } }))
    ).rejects.toThrow("当前账号缺少执行该项目操作所需的岗位权限");
    expect(prisma.projectMember.findMany).not.toHaveBeenCalled();
  });

  it("allows users whose effective roles can perform the required action", async () => {
    const guard = new PermissionGuard(
      {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce("payment.execution")
      } as never,
      buildPrisma("finance_staff") as never
    );

    await expect(
      guard.canActivate(
        contextWithRequest({
          user: { id: "user-1" },
          body: { projectId: "project-1" }
        })
      )
    ).resolves.toBe(true);
  });

  it("rejects users without the required project role", async () => {
    const guard = new PermissionGuard(
      {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce("payment.execution")
      } as never,
      buildPrisma("contract_staff") as never
    );

    await expect(
      guard.canActivate(
        contextWithRequest({
          user: { id: "user-1" },
          body: { projectId: "project-1" }
        })
      )
    ).rejects.toThrow("当前账号缺少执行该项目操作所需的岗位权限");
  });

  it("admits a marked legacy executive duty ahead of the cursor only for a frozen current actor", async () => {
    const marker = { protocolVersion: 1, executionMode: "parallel", legacyContractCutover: true, approvedRoleKeys: [] as string[] };
    const frozenNodes = [
      { ...marker, name: "合同部主管", mode: "any", roleKeys: ["contract_director"],
        candidateUserIds: ["director-1"], candidateUserIdsByRole: { contract_director: ["director-1"] },
        roleScopesByRole: { contract_director: "global" } },
      { ...marker, name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"],
        candidateUserIds: ["frozen-chairman"], candidateUserIdsByRole: { chairman: ["frozen-chairman"], general_manager: [] },
        roleScopesByRole: { chairman: "global", general_manager: "global" } }
    ];
    const instance = { id: "round-1", flowType: "contract.approve", currentNodeIndex: 0, status: "in_progress", frozenNodes };
    const prisma = {
      ...buildPrisma("chairman"),
      userPosition: { findMany: jest.fn().mockImplementation(({ where }: { where: { projectId: string | null } }) =>
        Promise.resolve(where.projectId === null ? [{ positionId: "position-1" }] : [])) },
      contractVersion: { findUnique: jest.fn().mockResolvedValue({ contractId: "contract-1", status: "in_approval", numericProtocolVersion: 1 }) },
      contract: { findUnique: jest.fn().mockResolvedValue({ projectId: "project-1" }) },
      approvalInstance: { findFirst: jest.fn().mockResolvedValue(instance) }
    };
    const guard = () => new PermissionGuard({
      getAllAndOverride: jest.fn().mockReturnValueOnce(undefined).mockReturnValueOnce("contract.approve")
    } as never, prisma as never);
    const request = (actor: string) => contextWithRequest({
      user: { id: actor }, params: { contractVersionId: "version-1" },
      body: { expectedApprovalInstanceId: "round-1", expectedNodeIndex: 1 }
    });

    await expect(guard().canActivate(request("frozen-chairman"))).resolves.toBe(true);
    await expect(guard().canActivate(request("other-chairman"))).rejects.toMatchObject({ status: 403 });
    frozenNodes[1].approvedRoleKeys = ["chairman"];
    await expect(guard().canActivate(request("frozen-chairman"))).rejects.toMatchObject({ status: 403 });
  });

  it("rejects a governed frozen candidate after the candidate changes roles", async () => {
    const prisma = {
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      clearingEvent: {
        findUnique: jest.fn().mockResolvedValue({ kind: "coverage_added" })
      },
      paymentRequest: {
        findFirst: jest.fn().mockImplementation(({ select }: { select: Record<string, boolean> }) =>
          Promise.resolve(select.projectId ? { projectId: "project-1" } : { id: "payment-1" }))
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          currentNodeIndex: 0,
          frozenNodes: [{
            roleKeys: ["finance_director"],
            candidateUserIdsByRole: { finance_director: ["former-finance-1"] }
          }]
        })
      },
      approvalDelegation: { groupBy: jest.fn().mockResolvedValue([]) },
      user: { findMany: jest.fn().mockResolvedValue([{ id: "former-finance-1", isActive: true }]) }
    };
    const guard = new PermissionGuard({
      getAllAndOverride: jest.fn().mockReturnValueOnce(undefined).mockReturnValueOnce("payment.approve")
    } as never, prisma as never);

    await expect(guard.canActivate(contextWithRequest({
      user: { id: "former-finance-1" },
      params: { paymentId: "payment-1" }
    }))).rejects.toThrow("当前账号不是该审批节点冻结的处理人");
  });

  it("rejects a governed project expense candidate after the frozen candidate loses the approval role", async () => {
    const prisma = buildProjectExpenseApprovalPrisma({
      candidateUserId: "former-finance-1"
    });

    await expect(
      projectExpenseApproveGuard(prisma).canActivate(
        projectExpenseApprovalContext("former-finance-1")
      )
    ).rejects.toThrow("当前账号不是该审批节点冻结的处理人");
  });

  it("rejects a governed project expense assignment recipient without the current approval role", async () => {
    const prisma = buildProjectExpenseApprovalPrisma({
      candidateUserId: "finance-1",
      assignmentRecipientUserId: "assigned-1"
    });

    await expect(
      projectExpenseApproveGuard(prisma).canActivate(
        projectExpenseApprovalContext("assigned-1")
      )
    ).rejects.toThrow("当前账号不是该审批节点冻结的处理人");
  });

  it("rejects an active delegation recipient for a governed project expense candidate", async () => {
    const prisma = {
      ...buildProjectExpenseApprovalPrisma({
        candidateUserId: "former-finance-1"
      }),
      approvalDelegation: {
        findMany: jest.fn().mockResolvedValue([
          { fromUserId: "former-finance-1" }
        ])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "former-finance-1", isActive: true },
          { id: "delegate-1", isActive: true }
        ])
      }
    };

    await expect(
      projectExpenseApproveGuard(prisma).canActivate(
        projectExpenseApprovalContext("delegate-1")
      )
    ).rejects.toThrow("当前账号不是该审批节点冻结的处理人");
    expect(prisma.approvalDelegation.findMany).not.toHaveBeenCalled();
  });

  it("rejects a standing delegation recipient for a legacy project expense role-only node", async () => {
    const prisma = {
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: {
        findMany: jest.fn().mockImplementation(
          ({ where }: { where: { userId: string } }) =>
            Promise.resolve(
              where.userId === "former-finance-1"
                ? [{ positionKey: "finance_director" }]
                : []
            )
        )
      },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          currentNodeIndex: 0,
          frozenNodes: [{ roleKeys: ["finance_director"] }]
        })
      },
      approvalDelegation: {
        findMany: jest.fn().mockResolvedValue([
          { fromUserId: "former-finance-1" }
        ])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "delegate-1", isActive: true },
          { id: "former-finance-1", isActive: true }
        ])
      }
    };

    await expect(
      projectExpenseApproveGuard(prisma).canActivate(
        projectExpenseApprovalContext("delegate-1")
      )
    ).rejects.toThrow("当前账号缺少执行该项目操作所需的岗位权限");
    expect(prisma.approvalDelegation.findMany).not.toHaveBeenCalled();
  });

  it("rejects a current project expense approval role that is not the governed frozen candidate", async () => {
    const prisma = buildProjectExpenseApprovalPrisma({
      actorRoleKey: "finance_director",
      candidateUserId: "finance-1"
    });

    await expect(
      projectExpenseApproveGuard(prisma).canActivate(
        projectExpenseApprovalContext("finance-2")
      )
    ).rejects.toThrow("当前账号不是该审批节点冻结的处理人");
  });

  it("does not grant project expense approval access from a different business instance", async () => {
    const prisma = buildProjectExpenseApprovalPrisma({
      candidateUserId: "frozen-reviewer-1",
      approvalBusinessId: "other-expense"
    });

    await expect(
      projectExpenseApproveGuard(prisma).canActivate(
        projectExpenseApprovalContext("frozen-reviewer-1")
      )
    ).rejects.toThrow("当前账号缺少执行该项目操作所需的岗位权限");
    expect(prisma.approvalInstance.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          businessType: "project_expense_request",
          businessId: "expense-1",
          flowType: "project_expense.approve"
        })
      })
    );
  });

  it("rejects a current same-role user who is not the governed frozen candidate", async () => {
    const prisma = {
      ...buildProjectPrisma("finance_director"),
      paymentRequest: {
        findFirst: jest.fn().mockImplementation(({ select }: { select: Record<string, boolean> }) =>
          Promise.resolve(select.projectId ? { projectId: "project-1" } : { id: "payment-1" }))
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          currentNodeIndex: 0,
          frozenNodes: [{ roleKeys: ["finance_director"], candidateUserIds: ["finance-1"] }]
        })
      },
      approvalDelegation: { groupBy: jest.fn().mockResolvedValue([]) },
      user: { findMany: jest.fn().mockResolvedValue([{ id: "finance-2", isActive: true }]) }
    };
    const guard = new PermissionGuard({
      getAllAndOverride: jest.fn().mockReturnValueOnce(undefined).mockReturnValueOnce("payment.approve")
    } as never, prisma as never);

    await expect(guard.canActivate(contextWithRequest({
      user: { id: "finance-2" },
      params: { paymentId: "payment-1" }
    }))).rejects.toThrow("当前账号不是该审批节点冻结的处理人");
  });

  it.each([
    { role: "finance_director", approvalDutyIndex: 1, allowed: true },
    { role: "finance_director", approvalDutyIndex: 0, allowed: false },
    { role: "finance_staff", approvalDutyIndex: 1, allowed: false }
  ])("requires the parallel expense assignee's current role for the requested duty ($role, $approvalDutyIndex)", async ({ role, approvalDutyIndex, allowed }) => {
    const nodes = [
      { roleKeys: ["comprehensive_director"], roleScopesByRole: { comprehensive_director: "global" } },
      { roleKeys: ["finance_director"], roleScopesByRole: { finance_director: "global" } }
    ].map(node => ({ ...node, protocolVersion: 1, executionMode: "parallel", mode: "any", candidatePolicy: "current_role_scope" }));
    const prisma = {
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "p-1", projectId: null }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "p-1", key: role }]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
      expenseClaim: { findUnique: jest.fn().mockResolvedValue({ projectId: null, claimType: "reimbursement", status: "approval_pending", approvalInstanceId: "round" }) },
      approvalInstance: { findFirst: jest.fn().mockResolvedValue({ id: "round", flowType: "expense_claim.approve", currentNodeIndex: 0, frozenNodes: nodes }) }
    };
    const guard = new PermissionGuard({
      getAllAndOverride: jest.fn().mockReturnValueOnce(undefined).mockReturnValueOnce("expense_claim.approve")
    } as never, prisma as never);
    const pending = guard.canActivate(contextWithRequest({
      user: { id: "reviewer" }, params: { claimId: "claim-1" },
      body: { approvalInstanceId: "round", approvalDutyIndex }
    }));
    if (allowed) await expect(pending).resolves.toBe(true);
    else await expect(pending).rejects.toThrow(ForbiddenException);
  });

  it("rejects a frozen non-project fact witness without a current approval role", async () => {
    const prisma = {
      ...buildPrisma("employee"),
      expenseClaim: { findUnique: jest.fn().mockResolvedValue({ projectId: null }) },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          currentNodeIndex: 0,
          frozenNodes: [{
            roleKeys: ["employee"],
            candidateUserIdsByRole: { employee: ["witness-1"] },
            selectedUserId: "witness-1"
          }]
        })
      },
      approvalDelegation: { groupBy: jest.fn().mockResolvedValue([]) },
      user: { findMany: jest.fn().mockResolvedValue([{ id: "witness-1", isActive: true }]) }
    };
    const context = (userId: string) => contextWithRequest({
      user: { id: userId },
      params: { claimId: "claim-1" }
    });
    const guard = () => new PermissionGuard({
      getAllAndOverride: jest.fn().mockReturnValueOnce(undefined).mockReturnValueOnce("expense_claim.approve")
    } as never, {
      ...prisma,
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "position-1" }]) }
    } as never);

    await expect(guard().canActivate(context("witness-1")))
      .rejects.toThrow("当前账号不是该审批节点冻结的处理人");
    await expect(guard().canActivate(context("other-employee"))).rejects.toThrow("当前账号不是该审批节点冻结的处理人");
  });

  it("allows a governed assignment recipient without requiring the current role", async () => {
    const prisma = {
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: {
        findFirst: jest.fn().mockImplementation(({ select }: { select: Record<string, boolean> }) =>
          Promise.resolve(select.projectId ? { projectId: "project-1" } : { id: "payment-1" }))
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          currentNodeIndex: 0,
          frozenNodes: [{
            roleKeys: ["finance_director"],
            candidateUserIdsByRole: { finance_director: ["finance-1"] },
            assignments: [{
              kind: "transfer",
              fromUserId: "finance-1",
              fromRoleKey: "finance_director",
              toUserId: "assigned-1"
            }]
          }]
        })
      },
      approvalDelegation: { groupBy: jest.fn().mockResolvedValue([]) },
      user: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const guard = new PermissionGuard({
      getAllAndOverride: jest.fn().mockReturnValueOnce(undefined).mockReturnValueOnce("payment.approve")
    } as never, prisma as never);

    await expect(guard.canActivate(contextWithRequest({
      user: { id: "assigned-1" },
      params: { paymentId: "payment-1" }
    }))).resolves.toBe(true);
  });

  it("allows standing delegation only when the delegator is the governed frozen candidate", async () => {
    const prisma = {
      userPosition: {
        findMany: jest.fn().mockImplementation(({ where }: { where: { userId: string } }) =>
          Promise.resolve(where.userId === "finance-1" ? [{ positionId: "finance-director-position" }] : [])
        )
      },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      position: {
        findMany: jest.fn().mockResolvedValue([
          { id: "finance-director-position", key: "finance_director" }
        ])
      },
      paymentRequest: {
        findFirst: jest.fn().mockImplementation(({ select }: { select: Record<string, boolean> }) =>
          Promise.resolve(select.projectId ? { projectId: "project-1" } : { id: "payment-1" }))
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          currentNodeIndex: 0,
          frozenNodes: [{
            roleKeys: ["finance_director"],
            candidateUserIdsByRole: { finance_director: ["finance-1"] }
          }]
        })
      },
      approvalDelegation: {
        groupBy: jest.fn().mockResolvedValue([{ fromUserId: "finance-1" }])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "finance-1", isActive: true },
          { id: "delegatee-1", isActive: true }
        ])
      }
    };
    const guard = new PermissionGuard({
      getAllAndOverride: jest.fn().mockReturnValueOnce(undefined).mockReturnValueOnce("payment.approve")
    } as never, prisma as never);

    await expect(guard.canActivate(contextWithRequest({
      user: { id: "delegatee-1" },
      params: { paymentId: "payment-1" }
    }))).resolves.toBe(true);
  });

  it("does not grant frozen approval access from an unrelated business instance", async () => {
    const approvalFindFirst = jest.fn().mockImplementation(
      ({ where }: { where: { businessId: string } }) =>
        Promise.resolve(where.businessId === "other-payment" ? {
          currentNodeIndex: 0,
          frozenNodes: [{
            roleKeys: ["finance_director"],
            candidateUserIdsByRole: { finance_director: ["finance-1"] }
          }]
        } : null)
    );
    const prisma = {
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: {
        findFirst: jest.fn().mockImplementation(({ select }: { select: Record<string, boolean> }) =>
          Promise.resolve(select.projectId ? { projectId: "project-1" } : { id: "payment-1" }))
      },
      approvalInstance: { findFirst: approvalFindFirst },
      approvalDelegation: { groupBy: jest.fn().mockResolvedValue([]) },
      user: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const guard = new PermissionGuard({
      getAllAndOverride: jest.fn().mockReturnValueOnce(undefined).mockReturnValueOnce("payment.approve")
    } as never, prisma as never);

    await expect(guard.canActivate(contextWithRequest({
      user: { id: "finance-1" },
      params: { paymentId: "payment-1" }
    }))).rejects.toThrow("当前账号缺少执行该项目操作所需的岗位权限");
    expect(approvalFindFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ businessId: "payment-1" })
    }));
  });

  it("allows delegated approval actions through the project-role guard", async () => {
    const prisma = {
      userPosition: {
        findMany: jest.fn().mockResolvedValue([])
      },
      projectMember: {
        findMany: jest.fn(({ where }: { where: { userId: string; projectId: string } }) =>
          Promise.resolve(
            where.userId === "finance-director-1" && where.projectId === "project-1"
              ? [{ positionKey: "finance_director" }]
              : []
          )
        )
      },
      position: {
        findMany: jest.fn().mockResolvedValue([])
      },
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({ projectId: "project-1" })
      },
      approvalDelegation: {
        groupBy: jest.fn().mockResolvedValue([{ fromUserId: "finance-director-1" }])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "delegatee-1", isActive: true },
          { id: "finance-director-1", isActive: true }
        ])
      }
    };
    const guard = new PermissionGuard(
      {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce("payment.approve")
      } as never,
      prisma as never
    );

    await expect(
      guard.canActivate(
        contextWithRequest({
          user: { id: "delegatee-1" },
          params: { paymentId: "payment-1" }
        })
      )
    ).resolves.toBe(true);
    expect(prisma.approvalDelegation.groupBy).toHaveBeenCalledWith({
      by: ["fromUserId"],
      where: {
        toUserId: "delegatee-1",
        actionKey: null,
        resourceType: null,
        resourceId: null,
        enabled: true,
        startsAt: { lte: expect.any(Date) },
        endsAt: { gt: expect.any(Date) }
      }
    });
  });

  it("derives the technical-reversal confirmation action from the persisted event kind", async () => {
    const prisma = {
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      clearingEvent: {
        findUnique: jest.fn().mockResolvedValue({ kind: "technical_reversal" })
      },
      approvalDelegation: {
        findMany: jest.fn().mockImplementation(({ where }: { where: { actionKey: string } }) =>
          Promise.resolve(where.actionKey === "clearing.reconciliation.reverse"
            ? [{ fromUserId: "finance-director-1" }]
            : []))
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "delegatee-1", isActive: true },
          { id: "finance-director-1", isActive: true }
        ]),
        findUnique: jest.fn().mockResolvedValue({ isActive: true })
      }
    };
    const guard = new PermissionGuard(
      {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce("clearing.confirm")
      } as never,
      prisma as never,
      undefined,
      { resolveActiveRoleScopes: jest.fn().mockResolvedValue(["finance_director"]) } as never
    );

    await expect(guard.canActivate(contextWithRequest({
      user: { id: "delegatee-1" },
      params: { eventId: "event-1" },
      body: { delegatorUserId: "finance-director-1" }
    }))).resolves.toBe(true);
    expect(prisma.approvalDelegation.findMany).toHaveBeenCalledWith({
      where: expect.objectContaining({
        actionKey: "clearing.reconciliation.reverse",
        resourceType: "clearing_event",
        resourceId: "event-1"
      }),
      select: { fromUserId: true }
    });
  });

  it("does not accept a clearing.confirm delegation for a technical reversal", async () => {
    const prisma = {
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      clearingEvent: {
        findUnique: jest.fn().mockResolvedValue({ kind: "technical_reversal" })
      },
      approvalDelegation: {
        findMany: jest.fn().mockImplementation(({ where }: { where: { actionKey: string } }) =>
          Promise.resolve(where.actionKey === "clearing.confirm"
            ? [{ fromUserId: "finance-director-1" }]
            : []))
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "delegatee-1", isActive: true },
          { id: "finance-director-1", isActive: true }
        ]),
        findUnique: jest.fn().mockResolvedValue({ isActive: true })
      }
    };
    const guard = new PermissionGuard(
      {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce("clearing.confirm")
      } as never,
      prisma as never,
      undefined,
      { resolveActiveRoleScopes: jest.fn().mockResolvedValue(["finance_director"]) } as never
    );

    await expect(guard.canActivate(contextWithRequest({
      user: { id: "delegatee-1" },
      params: { eventId: "event-1" },
      body: { delegatorUserId: "finance-director-1" }
    }))).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.approvalDelegation.findMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ actionKey: "clearing.reconciliation.reverse" }),
      select: { fromUserId: true }
    });
  });

  it("allows a clearing action only through an exact scoped delegation", async () => {
    const prisma = {
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      clearingEvent: {
        findUnique: jest.fn().mockResolvedValue({ kind: "coverage_added" })
      },
      approvalDelegation: {
        findMany: jest.fn().mockResolvedValue([{ fromUserId: "finance-director-1" }])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "delegatee-1", isActive: true },
          { id: "finance-director-1", isActive: true }
        ]),
        findUnique: jest.fn().mockImplementation(({ where }: { where: { id: string } }) =>
          Promise.resolve({ isActive: where.id === "finance-director-1" })
        )
      }
    };
    const companyRoles = {
      resolveActiveRoleScopes: jest.fn().mockResolvedValue(["finance_director"])
    };
    const guard = new PermissionGuard(
      {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce("clearing.confirm")
      } as never,
      prisma as never,
      undefined,
      companyRoles as never
    );

    await expect(
      guard.canActivate(contextWithRequest({
        user: { id: "delegatee-1" },
        params: { eventId: "event-1" },
        body: { delegatorUserId: "finance-director-1" }
      }))
    ).resolves.toBe(true);
    expect(prisma.approvalDelegation.findMany).toHaveBeenCalledWith({
      where: {
        toUserId: "delegatee-1",
        actionKey: "clearing.confirm",
        resourceType: "clearing_event",
        resourceId: "event-1",
        enabled: true,
        startsAt: { lte: expect.any(Date) },
        endsAt: { gt: expect.any(Date) }
      },
      select: { fromUserId: true }
    });
  });

  it("derives evidence-repair clearing scope from the persisted impact for an exact delegation", async () => {
    const prisma = {
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      invoiceEvidenceRepairImpact: {
        findUnique: jest.fn().mockResolvedValue({
          projectId: "project-1",
          clearingCaseId: "case-1"
        })
      },
      approvalDelegation: {
        findMany: jest.fn().mockResolvedValue([
          { fromUserId: "finance-director-1" }
        ])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "delegatee-1", isActive: true },
          { id: "finance-director-1", isActive: true }
        ]),
        findUnique: jest.fn().mockResolvedValue({ isActive: true })
      }
    };
    const companyRoles = {
      resolveActiveRoleScopes: jest.fn().mockResolvedValue(["finance_director"])
    };
    const guard = new PermissionGuard(
      {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce("clearing.confirm")
      } as never,
      prisma as never,
      undefined,
      companyRoles as never
    );

    await expect(
      guard.canActivate(
        contextWithRequest({
          user: { id: "delegatee-1" },
          params: { impactId: "impact-1" },
          body: { delegatorUserId: "finance-director-1" }
        })
      )
    ).resolves.toBe(true);
    expect(prisma.invoiceEvidenceRepairImpact.findUnique).toHaveBeenCalledWith({
      where: { id: "impact-1" },
      select: { projectId: true, clearingCaseId: true }
    });
    expect(prisma.approvalDelegation.findMany).toHaveBeenCalledWith({
      where: expect.objectContaining({
        toUserId: "delegatee-1",
        actionKey: "clearing.confirm",
        resourceType: "clearing_case",
        resourceId: "case-1",
        enabled: true
      }),
      select: { fromUserId: true }
    });
    expect(companyRoles.resolveActiveRoleScopes).toHaveBeenCalledWith(
      "finance-director-1",
      "project-1"
    );
  });

  it.each([
    "wrong_project",
    "global_only",
    "nonfinance",
    "inactive_delegator",
    "expired",
    "actual_actor_mismatch"
  ])(
    "rejects evidence-repair delegation with %s authority",
    async (failure) => {
      const requestActorUserId = failure === "actual_actor_mismatch"
        ? "unexpected-delegatee"
        : "delegatee-1";
      const prisma = {
        userPosition: { findMany: jest.fn().mockResolvedValue([]) },
        projectMember: { findMany: jest.fn().mockResolvedValue([]) },
        position: { findMany: jest.fn().mockResolvedValue([]) },
        invoiceEvidenceRepairImpact: {
          findUnique: jest.fn().mockResolvedValue({
            projectId: "project-1",
            clearingCaseId: "case-1"
          })
        },
        approvalDelegation: {
          findMany: jest.fn().mockImplementation(
            async ({ where }: { where: { toUserId: string } }) =>
              failure !== "expired" && where.toUserId === "delegatee-1"
                ? [{ fromUserId: "finance-director-1" }]
                : []
          )
        },
        user: {
          findMany: jest.fn().mockResolvedValue([
            { id: requestActorUserId, isActive: true },
            {
              id: "finance-director-1",
              isActive: failure !== "inactive_delegator"
            }
          ])
        }
      };
      const companyRoles = {
        resolveActiveRoleScopes: jest.fn().mockImplementation(
          async (_userId: string, projectId?: string) => {
            if (failure === "global_only") {
              return projectId === undefined ? ["finance_director"] : [];
            }
            if (failure === "wrong_project") return [];
            if (failure === "nonfinance") return ["finance_staff"];
            return ["finance_director"];
          }
        )
      };
      const guard = new PermissionGuard(
        {
          getAllAndOverride: jest
            .fn()
            .mockReturnValueOnce(undefined)
            .mockReturnValueOnce("clearing.confirm")
        } as never,
        prisma as never,
        undefined,
        companyRoles as never
      );

      await expect(
        guard.canActivate(
          contextWithRequest({
            user: { id: requestActorUserId },
            params: { impactId: "impact-1" },
            body: { delegatorUserId: "finance-director-1" }
          })
        )
      ).rejects.toThrow("当前账号缺少执行该项目操作所需的岗位权限");
      if (["wrong_project", "global_only", "nonfinance"].includes(failure)) {
        expect(companyRoles.resolveActiveRoleScopes).toHaveBeenCalledWith(
          "finance-director-1",
          "project-1"
        );
      } else {
        expect(companyRoles.resolveActiveRoleScopes).not.toHaveBeenCalled();
      }
    }
  );

  it("rejects delegated approval when the delegator is inactive despite residual project roles", async () => {
    const prisma = {
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: {
        findMany: jest.fn(({ where }: { where: { userId: string; projectId: string } }) =>
          Promise.resolve(
            where.userId === "finance-director-1" && where.projectId === "project-1"
              ? [{ positionKey: "finance_director" }]
              : []
          )
        )
      },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: { findFirst: jest.fn().mockResolvedValue({ projectId: "project-1" }) },
      approvalDelegation: {
        groupBy: jest.fn().mockResolvedValue([{ fromUserId: "finance-director-1" }])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "delegatee-1", isActive: true },
          { id: "finance-director-1", isActive: false }
        ])
      }
    };
    const guard = new PermissionGuard(
      {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce("payment.approve")
      } as never,
      prisma as never
    );

    await expect(
      guard.canActivate(
        contextWithRequest({
          user: { id: "delegatee-1" },
          params: { paymentId: "payment-1" }
        })
      )
    ).rejects.toThrow("当前账号缺少执行该项目操作所需的岗位权限");
    expect(prisma.projectMember.findMany).not.toHaveBeenCalledWith({
      where: { userId: "finance-director-1", projectId: "project-1" }
    });
  });

  it("rejects global-only employees from creating project expense requests", async () => {
    const prisma = {
      userPosition: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([{ positionId: "position-employee" }])
          .mockResolvedValueOnce([])
      },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([{ id: "position-employee", key: "employee" }])
      }
    };
    const guard = new PermissionGuard(
      {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce("project_expense.create")
      } as never,
      prisma as never
    );

    await expect(
      guard.canActivate(
        contextWithRequest({
          user: { id: "user-1" },
          params: { projectId: "project-1" }
        })
      )
    ).rejects.toThrow("当前账号缺少执行该项目操作所需的岗位权限");
  });

  it("allows project-scoped employees to create project expense requests", async () => {
    const prisma = {
      userPosition: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([{ positionId: "position-employee" }])
          .mockResolvedValueOnce([])
      },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([{ positionKey: "employee" }])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([{ id: "position-employee", key: "employee" }])
      }
    };
    const guard = new PermissionGuard(
      {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce("project_expense.create")
      } as never,
      prisma as never
    );

    await expect(
      guard.canActivate(
        contextWithRequest({
          user: { id: "user-1" },
          params: { projectId: "project-1" }
        })
      )
    ).resolves.toBe(true);
  });

  it("allows direct required positions", async () => {
    const guard = new PermissionGuard(
      {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(["contract_director"])
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce("global")
      } as never,
      buildPrisma("contract_director") as never
    );

    await expect(
      guard.canActivate(
        contextWithRequest({
          user: { id: "user-1" }
        })
      )
    ).resolves.toBe(true);
  });

  it("does not treat a project-scoped super_admin as a global technical administrator", async () => {
    const prisma = {
      userPosition: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce([{ positionId: "position-super-admin" }])
      },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      position: {
        findMany: jest
          .fn()
          .mockResolvedValue([{ id: "position-super-admin", key: "super_admin" }])
      }
    };
    const guard = new PermissionGuard(
      {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(["super_admin"])
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce("scoped")
      } as never,
      prisma as never
    );

    await expect(
      guard.canActivate(
        contextWithRequest({
          user: { id: "user-1" },
          query: { projectId: "project-1" }
        })
      )
    ).rejects.toThrow("当前账号缺少执行该操作所需的岗位权限");
  });

  it("allows a global super_admin even when the request contains projectId", async () => {
    const prisma = {
      userPosition: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([{ positionId: "position-super-admin" }])
          .mockResolvedValueOnce([])
      },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      position: {
        findMany: jest
          .fn()
          .mockResolvedValue([{ id: "position-super-admin", key: "super_admin" }])
      }
    };
    const guard = new PermissionGuard(
      {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(["super_admin"])
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce("global")
      } as never,
      prisma as never
    );

    await expect(
      guard.canActivate(
        contextWithRequest({
          user: { id: "user-1" },
          query: { projectId: "project-1" }
        })
      )
    ).resolves.toBe(true);
  });

  it("resolves project roles from payment route ids", async () => {
    const prisma = {
      userPosition: {
        findMany: jest.fn().mockResolvedValue([])
      },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([{ positionKey: "project_manager" }])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([])
      },
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({ projectId: "project-1" })
      }
    };
    const guard = new PermissionGuard(
      {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce("payment.approve")
      } as never,
      prisma as never
    );

    await expect(
      guard.canActivate(
        contextWithRequest({
          user: { id: "user-1" },
          params: { paymentId: "payment-1" }
        })
      )
    ).resolves.toBe(true);
    expect(prisma.paymentRequest.findFirst).toHaveBeenCalledWith({
      where: { OR: [{ id: "payment-1" }, { code: "payment-1" }] },
      select: { projectId: true }
    });
    expect(prisma.projectMember.findMany).toHaveBeenCalledWith({
      where: { userId: "user-1", projectId: "project-1" }
    });
  });

  it("resolves zero-procurement payment project scope from the exact payment id before legacy payments", async () => {
    const prisma = {
      userPosition: {
        findMany: jest.fn().mockResolvedValue([])
      },
      projectMember: {
        findMany: jest
          .fn()
          .mockResolvedValue([{ positionKey: "material_staff" }])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([])
      },
      spotProcurementPayment: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ projectId: "project-spot" })
      },
      paymentRequest: {
        findFirst: jest.fn()
      }
    };
    const access = {
      findPaymentProjectId: jest.fn().mockResolvedValue("project-spot")
    };
    const guard = new PermissionGuard(
      {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce("spot_procurement.payment.submit")
      } as never,
      prisma as never,
      access as never
    );

    await expect(
      guard.canActivate(
        contextWithRequest({
          user: { id: "material-1" },
          params: { paymentId: "spot-payment-1" },
          body: { projectId: "project-spot" }
        })
      )
    ).resolves.toBe(true);
    expect(access.findPaymentProjectId).toHaveBeenCalledWith("spot-payment-1");
    expect(prisma.paymentRequest.findFirst).not.toHaveBeenCalled();
    expect(prisma.projectMember.findMany).toHaveBeenCalledWith({
      where: { userId: "material-1", projectId: "project-spot" }
    });
  });

  it("resolves the official subsequent-payment route from procurementId without trusting a client project", async () => {
    const prisma = {
      userPosition: {
        findMany: jest.fn().mockResolvedValue([])
      },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([{ positionKey: "material_staff" }])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([])
      },
      spotProcurement: {
        findUnique: jest.fn().mockResolvedValue({ projectId: "project-1" })
      }
    };
    const guard = new PermissionGuard(
      {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce("spot_procurement.payment.submit")
      } as never,
      prisma as never
    );

    await expect(
      guard.canActivate(
        contextWithRequest({
          user: { id: "material-1" },
          params: { procurementId: "procurement-1" },
          body: { projectId: "project-1" }
        })
      )
    ).resolves.toBe(true);
    expect(prisma.spotProcurement.findUnique).toHaveBeenCalledWith({
      where: { id: "procurement-1" },
      select: { projectId: true }
    });
    expect(prisma.projectMember.findMany).toHaveBeenCalledWith({
      where: { userId: "material-1", projectId: "project-1" }
    });
  });

  it("rejects forged project ids on payment resource routes", async () => {
    const prisma = {
      userPosition: {
        findMany: jest.fn().mockResolvedValue([])
      },
      projectMember: {
        findMany: jest.fn(({ where }: { where: { projectId: string } }) =>
          Promise.resolve(where.projectId === "project-b" ? [{ positionKey: "project_manager" }] : [])
        )
      },
      position: {
        findMany: jest.fn().mockResolvedValue([])
      },
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({ projectId: "project-a" })
      }
    };
    const guard = new PermissionGuard(
      {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce("payment.approve")
      } as never,
      prisma as never
    );

    await expect(
      guard.canActivate(
        contextWithRequest({
          user: { id: "user-1" },
          params: { paymentId: "payment-1" },
          body: { projectId: "project-b" }
        })
      )
    ).rejects.toThrow(ForbiddenException);
    expect(prisma.projectMember.findMany).not.toHaveBeenCalled();
  });

  it("resolves project roles from contract route ids before reading contract detail", async () => {
    const prisma = {
      userPosition: {
        findMany: jest.fn().mockResolvedValue([])
      },
      projectMember: {
        findMany: jest.fn(({ where }: { where: { projectId: string } }) =>
          Promise.resolve(where.projectId === "project-a" ? [{ positionKey: "contract_staff" }] : [])
        )
      },
      position: {
        findMany: jest.fn().mockResolvedValue([])
      },
      contract: {
        findFirst: jest.fn().mockResolvedValue({ projectId: "project-a" })
      }
    };
    const guard = new PermissionGuard(
      {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(["contract_staff"])
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce("scoped")
      } as never,
      prisma as never
    );

    await expect(
      guard.canActivate(
        contextWithRequest({
          user: { id: "user-1" },
          params: { contractId: "HT-2026-009" }
        })
      )
    ).resolves.toBe(true);
    expect(prisma.contract.findFirst).toHaveBeenCalledWith({
      where: { OR: [{ id: "HT-2026-009" }, { code: "HT-2026-009" }] },
      select: { projectId: true }
    });
    expect(prisma.projectMember.findMany).toHaveBeenCalledWith({
      where: { userId: "user-1", projectId: "project-a" }
    });
  });

  it("rejects forged project ids on contract resource routes", async () => {
    const prisma = {
      userPosition: {
        findMany: jest.fn().mockResolvedValue([])
      },
      projectMember: {
        findMany: jest.fn(({ where }: { where: { projectId: string } }) =>
          Promise.resolve(where.projectId === "project-b" ? [{ positionKey: "contract_staff" }] : [])
        )
      },
      position: {
        findMany: jest.fn().mockResolvedValue([])
      },
      contract: {
        findFirst: jest.fn().mockResolvedValue({ projectId: "project-a" })
      }
    };
    const guard = new PermissionGuard(
      {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(["contract_staff"])
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce("scoped")
      } as never,
      prisma as never
    );

    await expect(
      guard.canActivate(
        contextWithRequest({
          user: { id: "user-1" },
          params: { contractId: "HT-2026-009" },
          body: { projectId: "project-b" }
        })
      )
    ).rejects.toThrow(ForbiddenException);
    expect(prisma.projectMember.findMany).not.toHaveBeenCalled();
  });

  it("rejects forged project ids on contract version resource routes", async () => {
    const prisma = {
      userPosition: {
        findMany: jest.fn().mockResolvedValue([])
      },
      projectMember: {
        findMany: jest.fn(({ where }: { where: { projectId: string } }) =>
          Promise.resolve(where.projectId === "project-b" ? [{ positionKey: "contract_staff" }] : [])
        )
      },
      position: {
        findMany: jest.fn().mockResolvedValue([])
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({ contractId: "contract-1" })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({ projectId: "project-a" })
      }
    };
    const guard = new PermissionGuard(
      {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(["contract_staff"])
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce("scoped")
      } as never,
      prisma as never
    );

    await expect(
      guard.canActivate(
        contextWithRequest({
          user: { id: "user-1" },
          params: { contractVersionId: "contract-version-1" },
          body: { projectId: "project-b" }
        })
      )
    ).rejects.toThrow(ForbiddenException);
    expect(prisma.contractVersion.findUnique).toHaveBeenCalledWith({
      where: { id: "contract-version-1" },
      select: { contractId: true }
    });
    expect(prisma.contract.findUnique).toHaveBeenCalledWith({
      where: { id: "contract-1" },
      select: { projectId: true }
    });
    expect(prisma.projectMember.findMany).not.toHaveBeenCalled();
  });

  it.each([
    ["toContractVersionId", "contract-version-1"],
    ["roundId", "round-1"],
    ["differenceId", "difference-1"],
    ["revisionId", "revision-1"],
    ["documentId", "document-1"]
  ] as const)(
    "resolves contract workbench project roles from persisted %s resources",
    async (parameter, resourceId) => {
      const prisma = {
        userPosition: { findMany: jest.fn().mockResolvedValue([]) },
        projectMember: {
          findMany: jest.fn(({ where }: { where: { projectId: string } }) =>
            Promise.resolve(
              where.projectId === "project-a"
                ? [{ positionKey: "contract_staff" }]
                : []
            )
          )
        },
        position: { findMany: jest.fn().mockResolvedValue([]) },
        contractVersion: {
          findUnique: jest.fn().mockResolvedValue({ contractId: "contract-1" })
        },
        contract: {
          findUnique: jest.fn().mockResolvedValue({ projectId: "project-a" })
        },
        contractNegotiationRound: {
          findUnique: jest.fn().mockResolvedValue({
            contractVersionId: "contract-version-1"
          })
        },
        contractOfflineRevision: {
          findUnique: jest.fn().mockResolvedValue({
            contractVersionId: "contract-version-1"
          })
        },
        contractGeneratedDocument: {
          findUnique: jest.fn().mockResolvedValue({
            contractVersionId: "contract-version-1"
          })
        },
        contractDocumentDifference: {
          findUnique: jest.fn().mockResolvedValue({ comparisonId: "comparison-1" })
        },
        contractDocumentComparison: {
          findUnique: jest.fn().mockResolvedValue({
            negotiationRoundId: "round-1",
            offlineRevisionId: "revision-1"
          })
        }
      };
      const guard = new PermissionGuard(
        {
          getAllAndOverride: jest
            .fn()
            .mockReturnValueOnce(undefined)
            .mockReturnValueOnce("contract.create")
        } as never,
        prisma as never
      );

      await expect(
        guard.canActivate(
          contextWithRequest({
            user: { id: "contract-staff-1" },
            params: { [parameter]: resourceId }
          })
        )
      ).resolves.toBe(true);
      expect(prisma.projectMember.findMany).toHaveBeenCalledWith({
        where: { userId: "contract-staff-1", projectId: "project-a" }
      });
    }
  );

  it("keeps takeover tax-fact revision routes scoped by their explicit project", async () => {
    const prisma = {
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([
          { positionKey: "contract_staff" }
        ])
      },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      contractOfflineRevision: { findUnique: jest.fn() }
    };
    const guard = new PermissionGuard(
      {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce("contract.tax_fact.supplement")
      } as never,
      prisma as never
    );

    await expect(
      guard.canActivate(
        contextWithRequest({
          user: { id: "contract-staff-1" },
          params: {
            projectId: "project-a",
            takeoverId: "takeover-1",
            revisionId: "tax-fact-revision-1"
          }
        })
      )
    ).resolves.toBe(true);
    expect(prisma.contractOfflineRevision.findUnique).not.toHaveBeenCalled();
    expect(prisma.projectMember.findMany).toHaveBeenCalledWith({
      where: { userId: "contract-staff-1", projectId: "project-a" }
    });
  });

  it("resolves a contract bill route from its persisted project before request project ids", async () => {
    const prisma = {
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: {
        findMany: jest.fn(({ where }: { where: { projectId: string } }) =>
          Promise.resolve(
            where.projectId === "project-a"
              ? [{ positionKey: "contract_staff" }]
              : []
          )
        )
      },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      contractBill: {
        findUnique: jest.fn().mockResolvedValue({
          contractVersionId: "contract-version-1"
        })
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({ contractId: "contract-1" })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({ projectId: "project-a" })
      }
    };
    const guard = new PermissionGuard(
      {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce("contract.create")
      } as never,
      prisma as never
    );

    await expect(
      guard.canActivate(
        contextWithRequest({
          user: { id: "contract-staff-1" },
          params: { billId: "bill-1" },
          query: { projectId: "project-a" },
          body: { projectId: "project-a" }
        })
      )
    ).resolves.toBe(true);
    expect(prisma.contractBill.findUnique).toHaveBeenCalledWith({
      where: { id: "bill-1" },
      select: { contractVersionId: true }
    });
    expect(prisma.projectMember.findMany).toHaveBeenCalledWith({
      where: { userId: "contract-staff-1", projectId: "project-a" }
    });
  });

  it("does not let a forged request project authorize another project's contract bill", async () => {
    const prisma = {
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: {
        findMany: jest.fn(({ where }: { where: { projectId: string } }) =>
          Promise.resolve(
            where.projectId === "project-b"
              ? [{ positionKey: "contract_staff" }]
              : []
          )
        )
      },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      contractBill: {
        findUnique: jest.fn().mockResolvedValue({
          contractVersionId: "contract-version-1"
        })
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({ contractId: "contract-1" })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({ projectId: "project-a" })
      }
    };
    const guard = new PermissionGuard(
      {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce("contract.create")
      } as never,
      prisma as never
    );

    await expect(
      guard.canActivate(
        contextWithRequest({
          user: { id: "project-b-contract-staff" },
          params: { billId: "bill-1" },
          query: { projectId: "project-b" },
          body: { projectId: "project-b" }
        })
      )
    ).rejects.toThrow(ForbiddenException);
    expect(prisma.projectMember.findMany).not.toHaveBeenCalled();
  });

  it("fails closed when a contract bill route does not resolve to a persisted bill", async () => {
    const prisma = {
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      contractBill: { findUnique: jest.fn().mockResolvedValue(null) }
    };
    const guard = new PermissionGuard(
      {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce("contract.create")
      } as never,
      prisma as never
    );

    await expect(
      guard.canActivate(
        contextWithRequest({
          user: { id: "user-1" },
          params: { billId: "missing-bill" },
          query: { projectId: "project-b" }
        })
      )
    ).rejects.toThrow("合同清单资源不存在或当前账号无权访问");
    expect(prisma.contractBill.findUnique).toHaveBeenCalledWith({
      where: { id: "missing-bill" },
      select: { contractVersionId: true }
    });
    expect(prisma.projectMember.findMany).not.toHaveBeenCalled();
  });

  it("resolves project roles from body contractVersionId for settlement creation", async () => {
    const prisma = {
      userPosition: {
        findMany: jest.fn().mockResolvedValue([])
      },
      projectMember: {
        findMany: jest.fn(({ where }: { where: { projectId: string } }) =>
          Promise.resolve(where.projectId === "project-a" ? [{ positionKey: "contract_staff" }] : [])
        )
      },
      position: {
        findMany: jest.fn().mockResolvedValue([])
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({ contractId: "contract-1" })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({ projectId: "project-a" })
      }
    };
    const guard = new PermissionGuard(
      {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce("settlement.create")
      } as never,
      prisma as never
    );

    await expect(
      guard.canActivate(
        contextWithRequest({
          user: { id: "user-1" },
          body: { contractVersionId: "contract-version-1", projectId: "project-a" }
        })
      )
    ).resolves.toBe(true);
    expect(prisma.contractVersion.findUnique).toHaveBeenCalledWith({
      where: { id: "contract-version-1" },
      select: { contractId: true }
    });
    expect(prisma.contract.findUnique).toHaveBeenCalledWith({
      where: { id: "contract-1" },
      select: { projectId: true }
    });
    expect(prisma.projectMember.findMany).toHaveBeenCalledWith({
      where: { userId: "user-1", projectId: "project-a" }
    });
  });

  it("binds a contract payment remainder action directly to the payment request project", async () => {
    const spot = { findPaymentProjectId: jest.fn() };
    const prisma = {
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([{ positionKey: "comprehensive_director" }]) },
      paymentRequest: { findFirst: jest.fn().mockResolvedValue({ projectId: "project-a" }) }
    };
    const guard = new PermissionGuard(
      { getAllAndOverride: jest.fn().mockReturnValueOnce(undefined).mockReturnValueOnce("payment.create") } as never,
      prisma as never,
      spot as never
    );

    await expect(guard.canActivate(contextWithRequest({
      user: { id: "user-1" }, params: { paymentRequestId: "pay-1" }, body: { projectId: "project-a" }
    }))).resolves.toBe(true);
    expect(spot.findPaymentProjectId).not.toHaveBeenCalled();
    expect(prisma.projectMember.findMany).toHaveBeenCalledWith({ where: { userId: "user-1", projectId: "project-a" } });
  });

  it("resolves project roles from body contractVersionId for contract advance payment creation", async () => {
    const prisma = {
      userPosition: {
        findMany: jest.fn().mockResolvedValue([])
      },
      projectMember: {
        findMany: jest.fn(({ where }: { where: { projectId: string } }) =>
          Promise.resolve(where.projectId === "project-a" ? [{ positionKey: "contract_staff" }] : [])
        )
      },
      position: {
        findMany: jest.fn().mockResolvedValue([])
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({ contractId: "contract-1" })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({ projectId: "project-a" })
      }
    };
    const guard = new PermissionGuard(
      {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce("payment.create")
      } as never,
      prisma as never
    );

    await expect(
      guard.canActivate(
        contextWithRequest({
          user: { id: "user-1" },
          body: {
            sourceType: "contract_advance",
            contractVersionId: "contract-version-1",
            projectId: "project-a"
          }
        })
      )
    ).resolves.toBe(true);
    expect(prisma.contractVersion.findUnique).toHaveBeenCalledWith({
      where: { id: "contract-version-1" },
      select: { contractId: true }
    });
    expect(prisma.contract.findUnique).toHaveBeenCalledWith({
      where: { id: "contract-1" },
      select: { projectId: true }
    });
    expect(prisma.projectMember.findMany).toHaveBeenCalledWith({
      where: { userId: "user-1", projectId: "project-a" }
    });
  });

  it("does not let forged settlementId override contractVersionId for contract due payment creation", async () => {
    const prisma = {
      userPosition: {
        findMany: jest.fn().mockResolvedValue([])
      },
      projectMember: {
        findMany: jest.fn(({ where }: { where: { projectId: string } }) =>
          Promise.resolve(where.projectId === "project-b" ? [{ positionKey: "contract_staff" }] : [])
        )
      },
      position: {
        findMany: jest.fn().mockResolvedValue([])
      },
      settlement: {
        findFirst: jest.fn().mockResolvedValue({ projectId: "project-b" })
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({ contractId: "contract-1" })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({ projectId: "project-a" })
      }
    };
    const guard = new PermissionGuard(
      {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce("payment.create")
      } as never,
      prisma as never
    );

    await expect(
      guard.canActivate(
        contextWithRequest({
          user: { id: "user-1" },
          body: {
            sourceType: "contract_due",
            settlementId: "settlement-in-project-b",
            contractVersionId: "contract-version-in-project-a",
            projectId: "project-b"
          }
        })
      )
    ).rejects.toThrow(ForbiddenException);
    expect(prisma.projectMember.findMany).not.toHaveBeenCalled();
  });

  it("resolves project roles from query contractVersionId for payment application preview and rejects conflicting query projectId", async () => {
    const prisma = {
      userPosition: {
        findMany: jest.fn().mockResolvedValue([])
      },
      projectMember: {
        findMany: jest.fn(({ where }: { where: { projectId: string } }) =>
          Promise.resolve(where.projectId === "project-a" ? [{ positionKey: "contract_staff" }] : [])
        )
      },
      position: {
        findMany: jest.fn().mockResolvedValue([])
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({ contractId: "contract-1" })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({ projectId: "project-a" })
      }
    };
    const guard = new PermissionGuard(
      {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce("payment.create")
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce("payment.create")
      } as never,
      prisma as never
    );

    await expect(
      guard.canActivate(
        contextWithRequest({
          user: { id: "user-1" },
          query: { contractVersionId: "contract-version-1", projectId: "project-a" }
        })
      )
    ).resolves.toBe(true);
    expect(prisma.contractVersion.findUnique).toHaveBeenCalledWith({
      where: { id: "contract-version-1" },
      select: { contractId: true }
    });
    expect(prisma.contract.findUnique).toHaveBeenCalledWith({
      where: { id: "contract-1" },
      select: { projectId: true }
    });
    expect(prisma.projectMember.findMany).toHaveBeenCalledWith({
      where: { userId: "user-1", projectId: "project-a" }
    });

    await expect(
      guard.canActivate(
        contextWithRequest({
          user: { id: "user-1" },
          query: { contractVersionId: "contract-version-1", projectId: "project-b" }
        })
      )
    ).rejects.toThrow(ForbiddenException);
  });

  it("rejects conflicting query contractVersionId alongside an explicit project route id", async () => {
    const prisma = {
      userPosition: {
        findMany: jest.fn().mockResolvedValue([])
      },
      projectMember: {
        findMany: jest.fn(({ where }: { where: { projectId: string } }) =>
          Promise.resolve(where.projectId === "project-b" ? [{ positionKey: "finance_staff" }] : [])
        )
      },
      position: {
        findMany: jest.fn().mockResolvedValue([])
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({ contractId: "contract-1" })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({ projectId: "project-a" })
      }
    };
    const guard = new PermissionGuard(
      {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce("payment.execution")
      } as never,
      prisma as never
    );

    await expect(
      guard.canActivate(
        contextWithRequest({
          user: { id: "user-1" },
          params: { projectId: "project-b" },
          query: { contractVersionId: "contract-version-in-project-a" }
        })
      )
    ).rejects.toThrow(ForbiddenException);
    expect(prisma.projectMember.findMany).not.toHaveBeenCalled();
  });

  it("rejects conflicting query contractVersionId alongside body contractVersionId for creation payloads", async () => {
    const prisma = {
      userPosition: {
        findMany: jest.fn().mockResolvedValue([])
      },
      projectMember: {
        findMany: jest.fn(({ where }: { where: { projectId: string } }) =>
          Promise.resolve(where.projectId === "project-b" ? [{ positionKey: "contract_staff" }] : [])
        )
      },
      position: {
        findMany: jest.fn().mockResolvedValue([])
      },
      contractVersion: {
        findUnique: jest.fn(({ where }: { where: { id: string } }) =>
          Promise.resolve({
            contractId:
              where.id === "body-contract-version-in-project-b" ? "contract-b" : "contract-a"
          })
        )
      },
      contract: {
        findUnique: jest.fn(({ where }: { where: { id: string } }) =>
          Promise.resolve({
            projectId: where.id === "contract-b" ? "project-b" : "project-a"
          })
        )
      }
    };
    const guard = new PermissionGuard(
      {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce("settlement.create")
      } as never,
      prisma as never
    );

    await expect(
      guard.canActivate(
        contextWithRequest({
          user: { id: "user-1" },
          body: { contractVersionId: "body-contract-version-in-project-b" },
          query: { contractVersionId: "query-contract-version-in-project-a" }
        })
      )
    ).rejects.toThrow(ForbiddenException);
    expect(prisma.projectMember.findMany).not.toHaveBeenCalled();
  });

  it("rejects conflicting query projectId alongside body projectId for creation payloads", async () => {
    const prisma = {
      userPosition: {
        findMany: jest.fn().mockResolvedValue([])
      },
      projectMember: {
        findMany: jest.fn(({ where }: { where: { projectId: string } }) =>
          Promise.resolve(where.projectId === "project-b" ? [{ positionKey: "finance_staff" }] : [])
        )
      },
      position: {
        findMany: jest.fn().mockResolvedValue([])
      }
    };
    const guard = new PermissionGuard(
      {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce("payment.execution")
      } as never,
      prisma as never
    );

    await expect(
      guard.canActivate(
        contextWithRequest({
          user: { id: "user-1" },
          body: { projectId: "project-b" },
          query: { projectId: "project-a" }
        })
      )
    ).rejects.toThrow(ForbiddenException);
    expect(prisma.projectMember.findMany).not.toHaveBeenCalled();
  });

  it("does not let forged settlementId override contractVersionId for contract advance payment creation", async () => {
    const prisma = {
      userPosition: {
        findMany: jest.fn().mockResolvedValue([])
      },
      projectMember: {
        findMany: jest.fn(({ where }: { where: { projectId: string } }) =>
          Promise.resolve(where.projectId === "project-b" ? [{ positionKey: "contract_staff" }] : [])
        )
      },
      position: {
        findMany: jest.fn().mockResolvedValue([])
      },
      settlement: {
        findFirst: jest.fn().mockResolvedValue({ projectId: "project-b" })
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({ contractId: "contract-1" })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({ projectId: "project-a" })
      }
    };
    const guard = new PermissionGuard(
      {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce("payment.create")
      } as never,
      prisma as never
    );

    await expect(
      guard.canActivate(
        contextWithRequest({
          user: { id: "user-1" },
          body: {
            sourceType: "contract_advance",
            settlementId: "settlement-in-project-b",
            contractVersionId: "contract-version-in-project-a",
            projectId: "project-b"
          }
        })
      )
    ).rejects.toThrow(ForbiddenException);
    expect(prisma.projectMember.findMany).not.toHaveBeenCalled();
  });

  it("rejects forged project ids on settlement creation payloads", async () => {
    const prisma = {
      userPosition: {
        findMany: jest.fn().mockResolvedValue([])
      },
      projectMember: {
        findMany: jest.fn(({ where }: { where: { projectId: string } }) =>
          Promise.resolve(where.projectId === "project-b" ? [{ positionKey: "contract_staff" }] : [])
        )
      },
      position: {
        findMany: jest.fn().mockResolvedValue([])
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({ contractId: "contract-1" })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({ projectId: "project-a" })
      }
    };
    const guard = new PermissionGuard(
      {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce("settlement.create")
      } as never,
      prisma as never
    );

    await expect(
      guard.canActivate(
        contextWithRequest({
          user: { id: "user-1" },
          body: { contractVersionId: "contract-version-1", projectId: "project-b" }
        })
      )
    ).rejects.toThrow(ForbiddenException);
    expect(prisma.projectMember.findMany).not.toHaveBeenCalled();
  });

  it("resolves project roles from settlement route ids", async () => {
    const prisma = {
      userPosition: {
        findMany: jest.fn().mockResolvedValue([])
      },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([{ positionKey: "budget_staff" }])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([])
      },
      settlement: {
        findFirst: jest.fn().mockResolvedValue({ projectId: "project-a" })
      }
    };
    const guard = new PermissionGuard(
      {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(["budget_staff"])
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce("scoped")
      } as never,
      prisma as never
    );

    await expect(
      guard.canActivate(
        contextWithRequest({
          user: { id: "user-1" },
          params: { settlementId: "JS-2026-001" }
        })
      )
    ).resolves.toBe(true);
    expect(prisma.settlement.findFirst).toHaveBeenCalledWith({
      where: { OR: [{ id: "JS-2026-001" }, { code: "JS-2026-001" }] },
      select: { projectId: true }
    });
    expect(prisma.projectMember.findMany).toHaveBeenCalledWith({
      where: { userId: "user-1", projectId: "project-a" }
    });
  });

  it("resolves project roles from body settlementId for payment creation", async () => {
    const prisma = {
      userPosition: {
        findMany: jest.fn().mockResolvedValue([])
      },
      projectMember: {
        findMany: jest.fn(({ where }: { where: { projectId: string } }) =>
          Promise.resolve(where.projectId === "project-a" ? [{ positionKey: "contract_staff" }] : [])
        )
      },
      position: {
        findMany: jest.fn().mockResolvedValue([])
      },
      settlement: {
        findFirst: jest.fn().mockResolvedValue({ projectId: "project-a" })
      }
    };
    const guard = new PermissionGuard(
      {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce("payment.create")
      } as never,
      prisma as never
    );

    await expect(
      guard.canActivate(
        contextWithRequest({
          user: { id: "user-1" },
          body: { settlementId: "JS-2026-001", projectId: "project-a" }
        })
      )
    ).resolves.toBe(true);
    expect(prisma.settlement.findFirst).toHaveBeenCalledWith({
      where: { OR: [{ id: "JS-2026-001" }, { code: "JS-2026-001" }] },
      select: { projectId: true }
    });
    expect(prisma.projectMember.findMany).toHaveBeenCalledWith({
      where: { userId: "user-1", projectId: "project-a" }
    });
  });

  it("resolves project roles from body signedSettlementId for payment creation", async () => {
    const prisma = {
      userPosition: {
        findMany: jest.fn().mockResolvedValue([])
      },
      projectMember: {
        findMany: jest.fn(({ where }: { where: { projectId: string } }) =>
          Promise.resolve(where.projectId === "project-a" ? [{ positionKey: "contract_staff" }] : [])
        )
      },
      position: {
        findMany: jest.fn().mockResolvedValue([])
      },
      signedContractSettlement: {
        findUnique: jest.fn().mockResolvedValue({ projectId: "project-a" })
      }
    };
    const guard = new PermissionGuard(
      {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce("payment.create")
      } as never,
      prisma as never
    );

    await expect(
      guard.canActivate(
        contextWithRequest({
          user: { id: "user-1" },
          body: {
            sourceType: "signed_settlement",
            signedSettlementId: "signed-settlement-1",
            projectId: "project-a"
          }
        })
      )
    ).resolves.toBe(true);
    expect(prisma.signedContractSettlement.findUnique).toHaveBeenCalledWith({
      where: { id: "signed-settlement-1" },
      select: { projectId: true }
    });
    expect(prisma.projectMember.findMany).toHaveBeenCalledWith({
      where: { userId: "user-1", projectId: "project-a" }
    });
  });

  it("rejects a forged project id when only a signed settlement basis is supplied", async () => {
    const prisma = {
      userPosition: {
        findMany: jest.fn().mockResolvedValue([])
      },
      projectMember: {
        findMany: jest.fn(({ where }: { where: { projectId: string } }) =>
          Promise.resolve(where.projectId === "project-b" ? [{ positionKey: "contract_staff" }] : [])
        )
      },
      position: {
        findMany: jest.fn().mockResolvedValue([])
      },
      signedContractSettlement: {
        findUnique: jest.fn().mockResolvedValue({ projectId: "project-a" })
      }
    };
    const guard = new PermissionGuard(
      {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce("payment.create")
      } as never,
      prisma as never
    );

    await expect(
      guard.canActivate(
        contextWithRequest({
          user: { id: "user-1" },
          body: {
            sourceType: "signed_settlement",
            signedSettlementId: "signed-settlement-1",
            projectId: "project-b"
          }
        })
      )
    ).rejects.toThrow(ForbiddenException);
    expect(prisma.projectMember.findMany).not.toHaveBeenCalled();
  });

  it("rejects forged project ids on payment creation payloads", async () => {
    const prisma = {
      userPosition: {
        findMany: jest.fn().mockResolvedValue([])
      },
      projectMember: {
        findMany: jest.fn(({ where }: { where: { projectId: string } }) =>
          Promise.resolve(where.projectId === "project-b" ? [{ positionKey: "contract_staff" }] : [])
        )
      },
      position: {
        findMany: jest.fn().mockResolvedValue([])
      },
      settlement: {
        findFirst: jest.fn().mockResolvedValue({ projectId: "project-a" })
      }
    };
    const guard = new PermissionGuard(
      {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce("payment.create")
      } as never,
      prisma as never
    );

    await expect(
      guard.canActivate(
        contextWithRequest({
          user: { id: "user-1" },
          body: { settlementId: "JS-2026-001", projectId: "project-b" }
        })
      )
    ).rejects.toThrow(ForbiddenException);
    expect(prisma.projectMember.findMany).not.toHaveBeenCalled();
  });

  it("resolves procurementPaymentId aliases from the real spot payment", async () => {
    const access = {
      requirePaymentProjectId: jest.fn().mockResolvedValue("project-real")
    };
    const prisma = buildPrisma("material_director");
    const guard = new PermissionGuard(
      {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce("spot_procurement.payment.submit")
      } as never,
      prisma as never,
      access as never
    );

    await expect(
      guard.canActivate(
        contextWithRequest({
          user: { id: "material-1" },
          params: { procurementPaymentId: "spot-payment-1" },
          body: { projectId: "project-real" }
        })
      )
    ).resolves.toBe(true);
    expect(access.requirePaymentProjectId).toHaveBeenCalledWith("spot-payment-1");
  });

  it("resolves receiptId project scope from the persisted receipt", async () => {
    const access = {
      requireReceiptProjectId: jest.fn().mockResolvedValue("project-real")
    };
    const prisma = buildPrisma("material_director");
    const guard = new PermissionGuard(
      {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce("spot_procurement.receipt.confirm")
      } as never,
      prisma as never,
      access as never
    );

    await expect(
      guard.canActivate(
        contextWithRequest({
          user: { id: "material-director-1" },
          params: { receiptId: "receipt-1" },
          body: { projectId: "project-real" }
        })
      )
    ).resolves.toBe(true);
    expect(access.requireReceiptProjectId).toHaveBeenCalledWith("receipt-1");
  });

  it("resolves allocationId project scope from the persisted invoice allocation", async () => {
    const access = {
      requireInvoiceAllocationProjectId: jest
        .fn()
        .mockResolvedValue("project-real")
    };
    const prisma = buildPrisma("finance_director");
    const guard = new PermissionGuard(
      {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce("spot_procurement.invoice.manage")
      } as never,
      prisma as never,
      access as never
    );

    await expect(
      guard.canActivate(
        contextWithRequest({
          user: { id: "finance-1" },
          params: { allocationId: "allocation-1" },
          body: { projectId: "project-real" }
        })
      )
    ).resolves.toBe(true);
    expect(access.requireInvoiceAllocationProjectId).toHaveBeenCalledWith(
      "allocation-1"
    );
  });

  it.each([
    ["procurementId", "missing-procurement"],
    ["procurementPaymentId", "missing-payment"],
    ["receiptId", "future-receipt"],
    ["allocationId", "missing-allocation"]
  ])("fails closed for a missing %s without using a forged projectId", async (parameter, id) => {
    const access = {
      requireProcurementProjectId: jest.fn().mockRejectedValue(new ForbiddenException()),
      requirePaymentProjectId: jest.fn().mockRejectedValue(new ForbiddenException()),
      requireReceiptProjectId: jest.fn().mockRejectedValue(new ForbiddenException()),
      requireInvoiceAllocationProjectId: jest
        .fn()
        .mockRejectedValue(new ForbiddenException())
    };
    const prisma = buildPrisma("project_manager");
    const guard = new PermissionGuard(
      {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce("spot_procurement.approve")
      } as never,
      prisma as never,
      access as never
    );

    await expect(
      guard.canActivate(
        contextWithRequest({
          user: { id: "user-1" },
          params: { [parameter]: id },
          body: { projectId: "forged-project" }
        })
      )
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.userPosition.findMany).not.toHaveBeenCalled();
  });

  it("fails closed for an unknown paymentId instead of falling back to body projectId", async () => {
    const access = { findPaymentProjectId: jest.fn().mockResolvedValue(null) };
    const prisma = {
      ...buildPrisma("project_manager"),
      paymentRequest: { findFirst: jest.fn().mockResolvedValue(null) }
    };
    const guard = new PermissionGuard(
      {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce("payment.approve")
      } as never,
      prisma as never,
      access as never
    );

    await expect(
      guard.canActivate(
        contextWithRequest({
          user: { id: "user-1" },
          params: { paymentId: "missing-payment" },
          body: { projectId: "forged-project" }
        })
      )
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.userPosition.findMany).not.toHaveBeenCalled();
  });

  it("derives invoice clearing allocation scope from the persisted clearing case, not a forged body project", async () => {
    const prisma = {
      ...buildProjectPrisma("finance_director"),
      clearingCase: { findUnique: jest.fn().mockResolvedValue({ projectId: "project-clearing-1" }) }
    };
    const guard = new PermissionGuard(
      {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce("clearing.confirm")
      } as never,
      prisma as never
    );

    await expect(guard.canActivate(contextWithRequest({
      user: { id: "finance-1" },
      body: { clearingCaseId: "case-1", projectId: "project-clearing-1" }
    }))).resolves.toBe(true);
    expect(prisma.clearingCase.findUnique).toHaveBeenCalledWith({
      where: { id: "case-1" },
      select: { projectId: true }
    });
    expect(prisma.projectMember.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ projectId: "project-clearing-1" })
    }));
  });

  it("allows global comprehensive_staff to create payments across any project while denying approval, execution, and seal", async () => {
    const allowedGuard = new PermissionGuard(
      {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce("payment.create")
      } as never,
      {
        ...buildPrisma("comprehensive_staff"),
        signedContractSettlement: {
          findUnique: jest.fn().mockResolvedValue({ projectId: "project-any" })
        }
      } as never
    );

    await expect(
      allowedGuard.canActivate(
        contextWithRequest({
          user: { id: "comp-staff-1" },
          body: { sourceType: "signed_settlement", signedSettlementId: "ss-1" }
        })
      )
    ).resolves.toBe(true);

    for (const forbiddenAction of [
      "payment.approve",
      "payment.execution",
      "payment.finance_record",
      "contract.approve",
      "contract.seal",
      "settlement.approve"
    ] as const) {
      const deniedGuard = new PermissionGuard(
        {
          getAllAndOverride: jest
            .fn()
            .mockReturnValueOnce(undefined)
            .mockReturnValueOnce(forbiddenAction)
        } as never,
        buildPrisma("comprehensive_staff") as never
      );
      await expect(
        deniedGuard.canActivate(
          contextWithRequest({
            user: { id: "comp-staff-1" },
            query: { projectId: "project-any" }
          })
        )
      ).rejects.toThrow(ForbiddenException);
    }
  });

  it("limits project_manager payment.create strictly to their own project", async () => {
    const prisma = {
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: {
        findMany: jest.fn(({ where }: { where: { projectId?: string } }) =>
          Promise.resolve(where.projectId === "project-own" ? [{ positionKey: "project_manager" }] : [])
        )
      },
      position: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const makeGuard = () =>
      new PermissionGuard(
        {
          getAllAndOverride: jest
            .fn()
            .mockReturnValueOnce(undefined)
            .mockReturnValueOnce("payment.create")
        } as never,
        prisma as never
      );

    await expect(
      makeGuard().canActivate(
        contextWithRequest({
          user: { id: "pm-1" },
          query: { projectId: "project-own" }
        })
      )
    ).resolves.toBe(true);

    await expect(
      makeGuard().canActivate(
        contextWithRequest({
          user: { id: "pm-1" },
          query: { projectId: "project-other" }
        })
      )
    ).rejects.toThrow(ForbiddenException);
  });

  it.each(["material_staff", "engineering_director"] as const)(
    "limits %s payment.create strictly to their assigned project and ignores erroneous global assignment",
    async (projectScopedRole) => {
      const prisma = {
        userPosition: {
          findMany: jest.fn(({ where }: { where: { projectId: string | null } }) =>
            Promise.resolve(
              where.projectId === null
                ? [{ positionId: `pos-${projectScopedRole}`, projectId: null }]
                : []
            )
          )
        },
        projectMember: {
          findMany: jest.fn(({ where }: { where: { projectId?: string } }) =>
            Promise.resolve(
              where.projectId === "project-own" ? [{ positionKey: projectScopedRole }] : []
            )
          )
        },
        position: {
          findMany: jest.fn().mockResolvedValue([
            { id: `pos-${projectScopedRole}`, key: projectScopedRole }
          ])
        }
      };
      const makeGuard = () =>
        new PermissionGuard(
          {
            getAllAndOverride: jest
              .fn()
              .mockReturnValueOnce(undefined)
              .mockReturnValueOnce("payment.create")
          } as never,
          prisma as never
        );

      await expect(
        makeGuard().canActivate(
          contextWithRequest({
            user: { id: `${projectScopedRole}-1` },
            query: { projectId: "project-own" }
          })
        )
      ).resolves.toBe(true);

      await expect(
        makeGuard().canActivate(
          contextWithRequest({
            user: { id: `${projectScopedRole}-1` },
            query: { projectId: "project-other" }
          })
        )
      ).rejects.toThrow(ForbiddenException);
    }
  );

  it("allows global material_director payment.create across projects while rejecting unauthorized roles", async () => {
    const allowedGuard = new PermissionGuard(
      {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce("payment.create")
      } as never,
      buildPrisma("material_director") as never
    );

    await expect(
      allowedGuard.canActivate(
        contextWithRequest({
          user: { id: "mat-dir-1" },
          query: { projectId: "project-any" }
        })
      )
    ).resolves.toBe(true);

    for (const deniedRole of [
      "employee",
      "finance_staff",
      "finance_accountant",
      "finance_director",
      "budget_staff",
      "super_admin"
    ] as const) {
      const deniedGuard = new PermissionGuard(
        {
          getAllAndOverride: jest
            .fn()
            .mockReturnValueOnce(undefined)
            .mockReturnValueOnce("payment.create")
        } as never,
        buildPrisma(deniedRole) as never
      );
      await expect(
        deniedGuard.canActivate(
          contextWithRequest({
            user: { id: `user-${deniedRole}` },
            query: { projectId: "project-any" }
          })
        )
      ).rejects.toThrow(ForbiddenException);
    }
  });

  it("explains clearly why a dual-role super_admin + chairman account cannot handle business approval", async () => {
    const prisma = {
      userPosition: {
        findMany: jest.fn().mockResolvedValue([
          { positionId: "pos-super-admin", projectId: null },
          { positionId: "pos-chairman", projectId: null }
        ])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([
          { id: "pos-super-admin", key: "super_admin" },
          { id: "pos-chairman", key: "chairman" }
        ])
      },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      expenseClaim: {
        findUnique: jest.fn().mockResolvedValue({
          projectId: "proj-1",
          claimType: "reimbursement",
          status: "approval_pending",
          approvalInstanceId: "round-1"
        })
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "round-1",
          flowType: "expense_claim.approve",
          currentNodeIndex: 0,
          frozenNodes: [
            {
              name: "董事长/总经理",
              protocolVersion: 1,
              executionMode: "parallel",
              mode: "any",
              candidatePolicy: "current_role_scope",
              roleKeys: ["chairman", "general_manager"],
              roleScopesByRole: { chairman: "global", general_manager: "global" },
              approvedRoleKeys: []
            }
          ]
        })
      }
    };
    const guard = new PermissionGuard(
      {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce("expense_claim.approve")
      } as never,
      prisma as never
    );

    await expect(
      guard.canActivate(
        contextWithRequest({
          user: { id: "dual-role-admin-chairman" },
          params: { claimId: "claim-1" },
          body: { approvalInstanceId: "round-1", approvalDutyIndex: 0 }
        })
      )
    ).rejects.toThrow("系统管理员账号不可办理业务审批，请使用纯业务岗位账号办理");
  });

  it("does not allow query scopeKey=public_cash to bypass finance_staff requirement on company-account recordPaymentBatch", async () => {
    const prisma = {
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-cd", projectId: null }]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-cd", key: "comprehensive_director" }]) },
      approvalDelegation: { findMany: jest.fn().mockResolvedValue([]) },
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) }
    };
    const guard = new PermissionGuard(
      {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce("expense_claim.payment.execute")
      } as never,
      prisma as never
    );

    const ctx = {
      getHandler: () => ({ name: "recordPaymentBatch" }),
      getClass: () => class ExpenseClaimController {},
      switchToHttp: () => ({
        getRequest: () => ({
          user: { id: "comp-dir-1" },
          params: {},
          query: { scopeKey: "public_cash" },
          body: {
            registeredFunding: { scopeKey: "company:comp-1" }
          }
        })
      })
    };

    await expect(guard.canActivate(ctx as never)).rejects.toThrow(ForbiddenException);
  });

  it("rejects non-string query and body resource IDs (P1-13 Prisma StringFilter / HPP guard)", async () => {
    const prisma = {
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const makeGuard = () =>
      new PermissionGuard(
        {
          getAllAndOverride: jest
            .fn()
            .mockReturnValueOnce(undefined)
            .mockReturnValueOnce("settlement.create")
        } as never,
        prisma as never
      );

    await expect(
      makeGuard().canActivate(
        contextWithRequest({
          user: { id: "user-1" },
          query: { projectId: { not: "project-a" } }
        })
      )
    ).rejects.toThrow(BadRequestException);

    await expect(
      makeGuard().canActivate(
        contextWithRequest({
          user: { id: "user-1" },
          query: { projectId: ["project-a", "project-b"] }
        })
      )
    ).rejects.toThrow(BadRequestException);

    await expect(
      makeGuard().canActivate(
        contextWithRequest({
          user: { id: "user-1" },
          body: { contractVersionId: { in: ["cv-1"] } }
        })
      )
    ).rejects.toThrow(BadRequestException);

    await expect(
      makeGuard().canActivate(
        contextWithRequest({
          user: { id: "user-1" },
          query: { affiliateContractFactId: { not: "fact-1" } }
        })
      )
    ).rejects.toThrow(BadRequestException);

    expect(prisma.projectMember.findMany).not.toHaveBeenCalled();
  });

  it("rejects cross-project shadowing between query affiliateContractFactId and query contractVersionId (P1-1)", async () => {
    const prisma = {
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: {
        findMany: jest.fn(({ where }: { where: { projectId: string } }) =>
          Promise.resolve(where.projectId === "project-a" ? [{ positionKey: "contract_staff" }] : [])
        )
      },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      projectAffiliateContractFact: {
        findUnique: jest.fn().mockResolvedValue({ projectId: "project-a" })
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({ contractId: "contract-b" })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({ projectId: "project-b" })
      }
    };
    const guard = new PermissionGuard(
      {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce("payment.create")
      } as never,
      prisma as never
    );

    await expect(
      guard.canActivate(
        contextWithRequest({
          user: { id: "user-1" },
          query: {
            affiliateContractFactId: "fact-in-project-a",
            contractVersionId: "cv-in-project-b"
          }
        })
      )
    ).rejects.toThrow(ForbiddenException);
    expect(prisma.projectMember.findMany).not.toHaveBeenCalled();
  });

  describe("Issue #763 fail-closed and position scope matrix", () => {
    class MatrixController {
      undeclared() {
        return true;
      }

      @Public()
      publicRoute() {
        return true;
      }

      @ServiceScopedAuth("本人或服务层鉴权")
      serviceScoped() {
        return true;
      }

      @RequireGlobalPositions("finance_director")
      globalFinance() {
        return true;
      }

      @RequireGlobalPositions("super_admin")
      globalAdmin() {
        return true;
      }

      @RequireScopedPositions("contract_staff")
      scopedContract() {
        return true;
      }

      @RequireScopedPositions("contract_staff")
      @ServiceScopedAuth("服务层按登录人可见项目过滤聚合同账")
      scopedAggregateLedger() {
        return true;
      }
    }

    function realContext(
      methodName: keyof MatrixController,
      request: Record<string, unknown>
    ): ExecutionContext {
      return {
        getHandler: () => MatrixController.prototype[methodName],
        getClass: () => MatrixController,
        switchToHttp: () => ({ getRequest: () => request })
      } as unknown as ExecutionContext;
    }

    function scopedUserPrisma(options: {
      globalRoles?: string[];
      projectRoles?: Record<string, string[]>;
    }) {
      const allKeys = Array.from(
        new Set([
          ...(options.globalRoles ?? []),
          ...Object.values(options.projectRoles ?? {}).flat()
        ])
      );
      const posIdByKey = new Map(allKeys.map((key, idx) => [key, `pos-${idx}`]));
      const positionRows = allKeys.map((key) => ({ id: posIdByKey.get(key)!, key }));

      return {
        userPosition: {
          findMany: jest.fn(async ({ where }: { where: { projectId?: string | { not: null } | null } }) => {
            if (where.projectId === null) {
              return (options.globalRoles ?? []).map((key) => ({
                positionId: posIdByKey.get(key)!,
                projectId: null
              }));
            }
            if (typeof where.projectId === "string") {
              return (options.projectRoles?.[where.projectId] ?? []).map((key) => ({
                positionId: posIdByKey.get(key)!,
                projectId: where.projectId
              }));
            }
            return Object.entries(options.projectRoles ?? {}).flatMap(([pid, keys]) =>
              keys.map((key) => ({ positionId: posIdByKey.get(key)!, projectId: pid }))
            );
          })
        },
        projectMember: {
          findMany: jest.fn(async () => [])
        },
        position: {
          findMany: jest.fn(async () => positionRows)
        }
      };
    }

    it("fails closed when a route declares no auth decorator at all", async () => {
      const prisma = scopedUserPrisma({ globalRoles: ["chairman", "super_admin"] });
      const guard = new PermissionGuard(new Reflector(), prisma as never);

      await expect(
        guard.canActivate(realContext("undeclared", { user: { id: "user-1" } }))
      ).rejects.toThrow("接口未声明权限策略，已按默认拒绝拦截");
      expect(prisma.userPosition.findMany).not.toHaveBeenCalled();
    });

    it("fails closed when REQUIRED_POSITIONS_KEY exists without POSITION_SCOPE_KEY", async () => {
      const prisma = scopedUserPrisma({ globalRoles: ["finance_director"] });
      const guard = new PermissionGuard(
        {
          getAllAndOverride: jest
            .fn()
            .mockReturnValueOnce(["finance_director"])
            .mockReturnValueOnce(undefined)
            .mockReturnValueOnce(undefined)
        } as never,
        prisma as never
      );

      await expect(
        guard.canActivate(contextWithRequest({ user: { id: "user-1" } }))
      ).rejects.toThrow("接口岗位作用域未声明，已按默认拒绝拦截");
    });

    it("allows @Public() routes without request.user", async () => {
      const prisma = scopedUserPrisma({});
      const guard = new PermissionGuard(new Reflector(), prisma as never);

      await expect(guard.canActivate(realContext("publicRoute", {}))).resolves.toBe(true);
      expect(prisma.userPosition.findMany).not.toHaveBeenCalled();
    });

    it("requires request.user on @ServiceScopedAuth() routes and allows authenticated callers without loading positions", async () => {
      const prisma = scopedUserPrisma({});
      const guard = new PermissionGuard(new Reflector(), prisma as never);

      await expect(guard.canActivate(realContext("serviceScoped", {}))).rejects.toThrow(
        "未获取到登录用户，请重新登录"
      );
      await expect(
        guard.canActivate(realContext("serviceScoped", { user: { id: "emp-1" } }))
      ).resolves.toBe(true);
      expect(prisma.userPosition.findMany).not.toHaveBeenCalled();
    });

    it("allows global role on @RequireGlobalPositions and rejects project-only role even when projectId is supplied", async () => {
      const globalPrisma = scopedUserPrisma({ globalRoles: ["finance_director"] });
      const globalGuard = new PermissionGuard(new Reflector(), globalPrisma as never);
      await expect(
        globalGuard.canActivate(realContext("globalFinance", { user: { id: "global-fin" } }))
      ).resolves.toBe(true);

      const projectOnlyPrisma = scopedUserPrisma({
        globalRoles: ["employee"],
        projectRoles: { "project-a": ["finance_director"] }
      });
      const projectGuard = new PermissionGuard(new Reflector(), projectOnlyPrisma as never);

      await expect(
        projectGuard.canActivate(realContext("globalFinance", { user: { id: "proj-fin" } }))
      ).rejects.toThrow("当前账号缺少执行该操作所需的岗位权限");

      await expect(
        projectGuard.canActivate(
          realContext("globalFinance", {
            user: { id: "proj-fin" },
            params: { projectId: "project-a" }
          })
        )
      ).rejects.toThrow("当前账号缺少执行该操作所需的岗位权限");
      expect(projectOnlyPrisma.projectMember.findMany).not.toHaveBeenCalled();
    });

    it("enforces project-scoped isolation (A allowed on A, A denied on B, A denied without projectId unless aggregate-marked)", async () => {
      const prisma = scopedUserPrisma({
        globalRoles: ["employee"],
        projectRoles: { "project-a": ["contract_staff"] }
      });
      const guard = new PermissionGuard(new Reflector(), prisma as never);

      await expect(
        guard.canActivate(
          realContext("scopedContract", {
            user: { id: "proj-a-staff" },
            params: { projectId: "project-a" }
          })
        )
      ).resolves.toBe(true);

      await expect(
        guard.canActivate(
          realContext("scopedContract", {
            user: { id: "proj-a-staff" },
            params: { projectId: "project-b" }
          })
        )
      ).rejects.toThrow("当前账号缺少执行该操作所需的岗位权限");

      await expect(
        guard.canActivate(realContext("scopedContract", { user: { id: "proj-a-staff" } }))
      ).rejects.toThrow("当前账号缺少执行该操作所需的岗位权限");

      await expect(
        guard.canActivate(
          realContext("scopedAggregateLedger", { user: { id: "proj-a-staff" } })
        )
      ).resolves.toBe(true);
    });

    it("allows global role on @RequireScopedPositions without projectId and enforces super_admin boundary", async () => {
      const globalStaffPrisma = scopedUserPrisma({ globalRoles: ["contract_staff"] });
      const globalStaffGuard = new PermissionGuard(new Reflector(), globalStaffPrisma as never);
      await expect(
        globalStaffGuard.canActivate(realContext("scopedContract", { user: { id: "g-staff" } }))
      ).resolves.toBe(true);

      const globalAdminPrisma = scopedUserPrisma({ globalRoles: ["super_admin"] });
      const adminGuard = new PermissionGuard(new Reflector(), globalAdminPrisma as never);
      await expect(
        adminGuard.canActivate(realContext("globalAdmin", { user: { id: "sa-1" } }))
      ).resolves.toBe(true);
      await expect(
        adminGuard.canActivate(realContext("globalFinance", { user: { id: "sa-1" } }))
      ).rejects.toThrow("当前账号缺少执行该操作所需的岗位权限");

      const projAdminPrisma = scopedUserPrisma({
        projectRoles: { "project-a": ["super_admin"] }
      });
      const projAdminGuard = new PermissionGuard(new Reflector(), projAdminPrisma as never);
      await expect(
        projAdminGuard.canActivate(
          realContext("globalAdmin", {
            user: { id: "proj-sa" },
            params: { projectId: "project-a" }
          })
        )
      ).rejects.toThrow("当前账号缺少执行该操作所需的岗位权限");
    });

    it("resolves non-loan public_cash dutySmsStatus/retryDutySms to expense_claim.public_cash_payment.execute for comprehensive_director", async () => {
      class ExpenseClaimController {
        dutySmsStatus() {}
        retryDutySms() {}
      }
      const reflector = {
        getAllAndOverride: jest.fn((key: string) =>
          key === REQUIRED_PROJECT_ACTION_KEY ? "expense_claim.payment.execute" : undefined
        )
      };
      const prisma = {
        ...scopedUserPrisma({ globalRoles: ["comprehensive_director"] }),
        expenseClaim: {
          findUnique: jest.fn().mockResolvedValue({
            claimType: "reimbursement",
            loanFundingChannel: null,
            paymentSubject: "public_cash"
          })
        },
        project: { findUnique: jest.fn().mockResolvedValue({ id: "proj-1" }) }
      };
      const guard = new PermissionGuard(reflector as never, prisma as never);
      const makeCtx = (handler: () => void) =>
        ({
          getHandler: () => handler,
          getClass: () => ExpenseClaimController,
          switchToHttp: () => ({
            getRequest: () => ({
              user: { id: "comp-dir-1" },
              params: { claimId: "claim-pub-cash-1" },
              query: {},
              body: {}
            })
          })
        }) as unknown as ExecutionContext;

      await expect(guard.canActivate(makeCtx(ExpenseClaimController.prototype.dutySmsStatus))).resolves.toBe(true);
      await expect(guard.canActivate(makeCtx(ExpenseClaimController.prototype.retryDutySms))).resolves.toBe(true);
    });

    it("allows global finance_director on project.operating_profile.manage while rejecting finance_accountant", async () => {
      class ProjectController {
        updateOperatingProfile() {}
      }
      const reflector = {
        getAllAndOverride: jest.fn((key: string) =>
          key === REQUIRED_PROJECT_ACTION_KEY ? "project.operating_profile.manage" : undefined
        )
      };
      const makeCtx = (userId: string) =>
        ({
          getHandler: () => ProjectController.prototype.updateOperatingProfile,
          getClass: () => ProjectController,
          switchToHttp: () => ({
            getRequest: () => ({
              user: { id: userId },
              params: { projectId: "project-a" },
              query: {},
              body: {}
            })
          })
        }) as unknown as ExecutionContext;

      const globalDirectorGuard = new PermissionGuard(
        reflector as never,
        scopedUserPrisma({ globalRoles: ["finance_director"] }) as never
      );
      await expect(globalDirectorGuard.canActivate(makeCtx("global-fd"))).resolves.toBe(true);

      const accountantGuard = new PermissionGuard(
        reflector as never,
        scopedUserPrisma({
          globalRoles: ["finance_accountant"],
          projectRoles: { "project-a": ["finance_accountant"] }
        }) as never
      );
      await expect(accountantGuard.canActivate(makeCtx("acc-1"))).rejects.toThrow(
        "当前账号缺少执行该项目操作所需的岗位权限"
      );
    });

    it("allows newly appointed dynamic-scope (EXPENSE_CURRENT_ROLE_SCOPE) serial v1 expense_claim approver while blocking downstream and super_admin", async () => {
      const serialNodes = [
        {
          name: "项目经理审批",
          protocolVersion: 1,
          executionMode: "serial",
          mode: "any",
          candidatePolicy: "current_role_scope",
          roleKeys: ["project_manager"],
          roleScopesByRole: { project_manager: "project" },
          candidateUserIds: ["old-pm-user"],
          approvedRoleKeys: []
        },
        {
          name: "财务主管审批",
          protocolVersion: 1,
          executionMode: "serial",
          mode: "any",
          candidatePolicy: "current_role_scope",
          roleKeys: ["finance_director"],
          roleScopesByRole: { finance_director: "global" },
          candidateUserIds: ["old-fd-user"],
          approvedRoleKeys: []
        }
      ];

      const makeGuard = (roleConfig: { globalRoles?: string[]; projectRoles?: string[] }) => {
        const globalRoles = roleConfig.globalRoles ?? [];
        const projectRoles = roleConfig.projectRoles ?? [];
        const prisma = {
          userPosition: {
            findMany: jest.fn().mockResolvedValue(
              globalRoles.map((_role, idx) => ({ positionId: `gp-${idx}`, projectId: null }))
            )
          },
          position: {
            findMany: jest.fn().mockResolvedValue(
              globalRoles.map((role, idx) => ({ id: `gp-${idx}`, key: role }))
            )
          },
          projectMember: {
            findMany: jest.fn().mockResolvedValue(
              projectRoles.map((role) => ({ positionKey: role, projectId: "proj-1" }))
            )
          },
          user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
          expenseClaim: {
            findUnique: jest.fn().mockResolvedValue({
              projectId: "proj-1",
              claimType: "reimbursement",
              status: "approval_pending",
              approvalInstanceId: "round-serial-v1"
            })
          },
          approvalInstance: {
            findFirst: jest.fn().mockResolvedValue({
              id: "round-serial-v1",
              flowType: "expense_claim.approve",
              currentNodeIndex: 0,
              frozenNodes: serialNodes
            })
          }
        };
        return new PermissionGuard(
          {
            getAllAndOverride: jest
              .fn()
              .mockReturnValueOnce(undefined)
              .mockReturnValueOnce("expense_claim.approve")
          } as never,
          prisma as never
        );
      };

      // Newly appointed project_manager (NOT in submission-time candidateUserIds) MUST be allowed
      await expect(
        makeGuard({ projectRoles: ["project_manager"] }).canActivate(
          contextWithRequest({
            user: { id: "new-pm-user" },
            params: { claimId: "claim-serial-1" },
            body: { decision: "approve" }
          })
        )
      ).resolves.toBe(true);

      // Downstream finance_director at node 1 MUST be blocked while currentNodeIndex === 0
      await expect(
        makeGuard({ globalRoles: ["finance_director"] }).canActivate(
          contextWithRequest({
            user: { id: "new-fd-user" },
            params: { claimId: "claim-serial-1" },
            body: { decision: "approve" }
          })
        )
      ).rejects.toThrow(ForbiddenException);

      // Global super_admin even with project_manager MUST be blocked
      await expect(
        makeGuard({ globalRoles: ["super_admin"], projectRoles: ["project_manager"] }).canActivate(
          contextWithRequest({
            user: { id: "dual-sa-pm" },
            params: { claimId: "claim-serial-1" },
            body: { decision: "approve" }
          })
        )
      ).rejects.toThrow(ForbiddenException);
    });
  });
});
