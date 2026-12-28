import { loadActiveApprovalSummaries } from "./active-approval-summary";

describe("loadActiveApprovalSummaries", () => {
  it("resolves sequential active node name and candidate user names in one batch", async () => {
    const prisma = {
      approvalInstance: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "inst-1",
            businessId: "claim-1",
            status: "in_progress",
            currentNodeIndex: 1,
            frozenNodes: [
              { name: "项目经理审批", mode: "any", roleKeys: ["project_manager"], candidateUserIds: ["u-pm"] },
              { name: "财务主管审批", mode: "any", roleKeys: ["finance_director"], candidateUserIds: ["u-fin"] }
            ]
          },
          {
            id: "inst-2",
            businessId: "claim-2",
            status: "approved",
            currentNodeIndex: 1,
            frozenNodes: [{ name: "董事长", mode: "any", roleKeys: ["chairman"], candidateUserIds: ["u-chair"] }]
          }
        ])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([{ id: "u-fin", name: "财务李主管" }])
      }
    };

    const result = await loadActiveApprovalSummaries(prisma as never, "expense_claim", ["claim-1", "claim-2"]);
    expect(result.size).toBe(1);
    expect(result.get("claim-1")).toEqual({
      approvalInstanceId: "inst-1",
      currentNodeName: "财务主管审批",
      pendingApproverNames: "财务李主管",
      currentHandlerNames: ["财务李主管"],
      currentHandlerMode: "single",
      currentHandlerSubtitle: "待财务主管审批"
    });
    expect(prisma.user.findMany).toHaveBeenCalledTimes(1);
  });

  it("collects only incomplete parallel duties and falls back to Chinese role labels when no user ids are frozen", async () => {
    const prisma = {
      approvalInstance: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "inst-p1",
            businessId: "gp-1",
            status: "approval_pending",
            currentNodeIndex: 0,
            frozenNodes: [
              {
                protocolVersion: 1,
                executionMode: "parallel",
                name: "项目经理审核",
                mode: "any",
                roleKeys: ["project_manager"],
                approvedRoleKeys: ["project_manager"]
              },
              {
                protocolVersion: 1,
                executionMode: "parallel",
                name: "综合部审核",
                mode: "any",
                roleKeys: ["comprehensive_director"],
                approvedRoleKeys: []
              },
              {
                protocolVersion: 1,
                executionMode: "parallel",
                name: "总经理终审",
                mode: "any",
                roleKeys: ["chairman", "general_manager"],
                approvedRoleKeys: []
              }
            ]
          }
        ])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([])
      }
    };

    const result = await loadActiveApprovalSummaries(prisma as never, "general_procurement", ["gp-1"]);
    expect(result.get("gp-1")).toEqual({
      approvalInstanceId: "inst-p1",
      currentNodeName: "综合部审核、总经理终审",
      pendingApproverNames: "综合部主管、董事长、总经理",
      currentHandlerNames: [],
      currentHandlerMode: "all",
      currentHandlerSubtitle: "多人审批（已批 1/3）"
    });
  });

  it("maps historical frozenNodes without name to Chinese and never leaks English role keys", async () => {
    const prisma = {
      approvalInstance: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "inst-loan-legacy",
            businessId: "loan-1",
            status: "in_progress",
            currentNodeIndex: 0,
            frozenNodes: [
              {
                protocolVersion: 1,
                executionMode: "parallel",
                mode: "any",
                roleKeys: ["general_manager", "chairman"],
                approvedRoleKeys: []
              }
            ]
          }
        ])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([
          { id: "pos-gm", key: "general_manager" },
          { id: "pos-chair", key: "chairman" }
        ])
      },
      userPosition: {
        findMany: jest.fn().mockResolvedValue([
          { userId: "u-gm", positionId: "pos-gm", projectId: null },
          { userId: "u-chair", positionId: "pos-chair", projectId: null }
        ])
      },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "u-gm", name: "王总", isActive: true },
          { id: "u-chair", name: "赵董", isActive: true }
        ])
      }
    };

    const result = await loadActiveApprovalSummaries(prisma as never, "outbound_loan", ["loan-1"]);
    const summary = result.get("loan-1")!;
    expect(summary).toEqual({
      approvalInstanceId: "inst-loan-legacy",
      currentNodeName: "董事长或总经理任一人审批",
      pendingApproverNames: "王总、赵董",
      currentHandlerNames: ["王总", "赵董"],
      currentHandlerMode: "any",
      currentHandlerSubtitle: "董事长或总经理任一人审批"
    });
    expect(JSON.stringify(summary)).not.toMatch(/general_manager|chairman/);
  });

  it("returns empty map safely when prisma approvalInstance delegate is absent", async () => {
    const result = await loadActiveApprovalSummaries({} as never, "expense_claim", ["claim-1"]);
    expect(result.size).toBe(0);
  });

  it("computes myApprovalTurnState / nodesAheadCount / myUpcomingNodeName for current, upcoming, stale contract V2, and non-chain users", async () => {
    const serialNodes = [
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
        candidateUserIdsByRole: { contract_director: ["u-stale-cd"] },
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
    ];
    const prisma = {
      approvalInstance: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "inst-cv-1",
            businessId: "cv-1",
            status: "in_progress",
            currentNodeIndex: 0,
            frozenNodes: serialNodes
          }
        ])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([
          { id: "pos-cd", key: "contract_director" },
          { id: "pos-fin", key: "finance_director" },
          { id: "pos-sa", key: "super_admin" }
        ])
      },
      userPosition: {
        findMany: jest.fn().mockResolvedValue([
          { userId: "u-new-cd", positionId: "pos-cd", projectId: null },
          { userId: "u-fin", positionId: "pos-fin", projectId: null },
          { userId: "u-sa", positionId: "pos-sa", projectId: null }
        ])
      },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "u-pm", name: "张项目经理", isActive: true },
          { id: "u-new-cd", name: "新合同主管", isActive: true },
          { id: "u-fin", name: "李财务主管", isActive: true },
          { id: "u-sa", name: "超管", isActive: true }
        ])
      }
    };

    const pmSummary = (
      await loadActiveApprovalSummaries(prisma as never, "contract_version", ["cv-1"], {
        projectIdByBusinessId: new Map([["cv-1", "proj-1"]]),
        prioritizeUserId: "u-pm"
      })
    ).get("cv-1");
    expect(pmSummary).toMatchObject({
      myApprovalTurnState: "current",
      nodesAheadCount: null,
      myUpcomingNodeName: null
    });

    const newCdSummary = (
      await loadActiveApprovalSummaries(prisma as never, "contract_version", ["cv-1"], {
        projectIdByBusinessId: new Map([["cv-1", "proj-1"]]),
        prioritizeUserId: "u-new-cd"
      })
    ).get("cv-1");
    expect(newCdSummary).toMatchObject({
      myApprovalTurnState: "upcoming",
      nodesAheadCount: 1,
      myUpcomingNodeName: "合同部主管审批"
    });

    const finSummary = (
      await loadActiveApprovalSummaries(prisma as never, "contract_version", ["cv-1"], {
        projectIdByBusinessId: new Map([["cv-1", "proj-1"]]),
        prioritizeUserId: "u-fin"
      })
    ).get("cv-1");
    expect(finSummary).toMatchObject({
      myApprovalTurnState: "upcoming",
      nodesAheadCount: 2,
      myUpcomingNodeName: "财务主管审批"
    });

    const saSummary = (
      await loadActiveApprovalSummaries(prisma as never, "contract_version", ["cv-1"], {
        projectIdByBusinessId: new Map([["cv-1", "proj-1"]]),
        prioritizeUserId: "u-sa"
      })
    ).get("cv-1");
    expect(saSummary).toMatchObject({
      myApprovalTurnState: "none",
      nodesAheadCount: null,
      myUpcomingNodeName: null
    });
  });

  it("enforces super_admin exclusion even on fully-frozen serial payment_request where no live role lookup was needed", async () => {
    const frozenPaymentNodes = [
      {
        protocolVersion: 1,
        executionMode: "serial",
        name: "项目经理审批",
        mode: "any",
        roleKeys: ["project_manager"],
        roleScopesByRole: { project_manager: "project" },
        candidateUserIdsByRole: { project_manager: ["u-sa-current", "u-pm"] },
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
        assignments: [{ toUserId: "u-sa-upcoming" }],
        approvedRoleKeys: []
      }
    ];
    const prisma = {
      approvalInstance: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "inst-pay-frozen-1",
            businessId: "pay-1",
            status: "in_progress",
            currentNodeIndex: 0,
            frozenNodes: frozenPaymentNodes
          }
        ])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([{ id: "pos-sa", key: "super_admin" }])
      },
      userPosition: {
        findMany: jest.fn().mockImplementation(async (args?: { where?: { userId?: string } }) => {
          const uid = args?.where?.userId;
          if (uid === "u-sa-current" || uid === "u-sa-upcoming") {
            return [{ userId: uid, positionId: "pos-sa", projectId: null }];
          }
          return [];
        })
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "u-sa-current", name: "超管当前", isActive: true },
          { id: "u-pm", name: "张项目经理", isActive: true },
          { id: "u-fin", name: "李财务主管", isActive: true },
          { id: "u-sa-upcoming", name: "超管后续", isActive: true }
        ])
      }
    };

    const saCurrent = (
      await loadActiveApprovalSummaries(prisma as never, "payment_request", ["pay-1"], {
        projectIdByBusinessId: new Map([["pay-1", "proj-1"]]),
        prioritizeUserId: "u-sa-current"
      })
    ).get("pay-1");
    expect(saCurrent).toMatchObject({
      myApprovalTurnState: "none",
      nodesAheadCount: null,
      myUpcomingNodeName: null
    });

    const saUpcoming = (
      await loadActiveApprovalSummaries(prisma as never, "payment_request", ["pay-1"], {
        projectIdByBusinessId: new Map([["pay-1", "proj-1"]]),
        prioritizeUserId: "u-sa-upcoming"
      })
    ).get("pay-1");
    expect(saUpcoming).toMatchObject({
      myApprovalTurnState: "none",
      nodesAheadCount: null,
      myUpcomingNodeName: null
    });

    const normalPm = (
      await loadActiveApprovalSummaries(prisma as never, "payment_request", ["pay-1"], {
        projectIdByBusinessId: new Map([["pay-1", "proj-1"]]),
        prioritizeUserId: "u-pm"
      })
    ).get("pay-1");
    expect(normalPm).toMatchObject({
      myApprovalTurnState: "current",
      nodesAheadCount: null,
      myUpcomingNodeName: null
    });

    const normalFin = (
      await loadActiveApprovalSummaries(prisma as never, "payment_request", ["pay-1"], {
        projectIdByBusinessId: new Map([["pay-1", "proj-1"]]),
        prioritizeUserId: "u-fin"
      })
    ).get("pay-1");
    expect(normalFin).toMatchObject({
      myApprovalTurnState: "upcoming",
      nodesAheadCount: 1,
      myUpcomingNodeName: "财务主管审批"
    });
  });

  it("selects and forwards applicantUserId so self-review-blocked company_transfer applicants are excluded from currentHandlerNames and turn state", async () => {
    const prisma = {
      approvalInstance: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "inst-ct-1",
            businessId: "ct-1",
            applicantUserId: "u-fin-applicant",
            status: "in_progress",
            currentNodeIndex: 0,
            frozenNodes: [
              {
                protocolVersion: 1,
                executionMode: "serial",
                name: "财务主管审批",
                mode: "any",
                roleKeys: ["finance_director"],
                roleScopesByRole: { finance_director: "global" },
                candidateUserIdsByRole: { finance_director: ["u-fin-applicant", "u-fin-other"] },
                approvedRoleKeys: []
              },
              {
                protocolVersion: 1,
                executionMode: "serial",
                name: "总经理审批",
                mode: "any",
                roleKeys: ["general_manager"],
                roleScopesByRole: { general_manager: "global" },
                candidateUserIdsByRole: { general_manager: ["u-fin-applicant"] },
                approvedRoleKeys: []
              }
            ]
          }
        ])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([
          { id: "pos-fd", key: "finance_director" },
          { id: "pos-gm", key: "general_manager" }
        ])
      },
      userPosition: {
        findMany: jest.fn().mockResolvedValue([
          { userId: "u-fin-applicant", positionId: "pos-fd", projectId: null },
          { userId: "u-fin-applicant", positionId: "pos-gm", projectId: null },
          { userId: "u-fin-other", positionId: "pos-fd", projectId: null }
        ])
      },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "u-fin-applicant", name: "财务申请人", isActive: true },
          { id: "u-fin-other", name: "财务复核人", isActive: true }
        ])
      }
    };

    const applicantSummary = (
      await loadActiveApprovalSummaries(prisma as never, "company_transfer", ["ct-1"], {
        prioritizeUserId: "u-fin-applicant"
      })
    ).get("ct-1");

    expect(prisma.approvalInstance.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({ applicantUserId: true })
      })
    );
    expect(applicantSummary).toMatchObject({
      currentHandlerNames: ["财务复核人"],
      myApprovalTurnState: "none",
      nodesAheadCount: null,
      myUpcomingNodeName: null
    });

    const otherSummary = (
      await loadActiveApprovalSummaries(prisma as never, "company_transfer", ["ct-1"], {
        prioritizeUserId: "u-fin-other"
      })
    ).get("ct-1");
    expect(otherSummary).toMatchObject({
      currentHandlerNames: ["财务复核人"],
      myApprovalTurnState: "current",
      nodesAheadCount: null,
      myUpcomingNodeName: null
    });
  });
});
