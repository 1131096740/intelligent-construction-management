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
      pendingApproverNames: "财务李主管"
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
      pendingApproverNames: "综合部主管、董事长、总经理"
    });
  });

  it("returns empty map safely when prisma approvalInstance delegate is absent", async () => {
    const result = await loadActiveApprovalSummaries({} as never, "expense_claim", ["claim-1"]);
    expect(result.size).toBe(0);
  });
});
