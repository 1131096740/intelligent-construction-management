import { loadExpenseApprovalRoleScopes, resolveExpenseParallelDutyIdentity } from "./expense-claim-parallel-approval";

describe("expense-claim parallel approval super_admin exclusion", () => {
  const chairmanNode = {
    name: "董事长/总经理",
    mode: "any" as const,
    roleKeys: ["chairman", "general_manager"],
    roleScopesByRole: { chairman: "global", general_manager: "global" },
    candidatePolicy: "current_role_scope",
    approvedRoleKeys: [] as string[]
  };

  it("marks global super_admin + chairman dual-role accounts and denies parallel approval duty", async () => {
    const tx = {
      userPosition: {
        findMany: jest.fn().mockResolvedValue([
          { userId: "u-dual", positionId: "pos-admin", projectId: null },
          { userId: "u-dual", positionId: "pos-chairman", projectId: null }
        ])
      },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      position: {
        findMany: jest.fn().mockResolvedValue([
          { id: "pos-admin", key: "super_admin" },
          { id: "pos-chairman", key: "chairman" }
        ])
      }
    };

    const scopes = await loadExpenseApprovalRoleScopes(tx as never, "u-dual", null);
    expect(scopes.isGlobalSuperAdmin).toBe(true);
    expect(scopes.globalRoleKeys).toContain("chairman");
    expect(
      resolveExpenseParallelDutyIdentity({
        node: chairmanNode,
        actorUserId: "u-dual",
        actorRoleScopes: scopes
      })
    ).toBeNull();
  });

  it("allows pure chairman accounts without super_admin to resolve parallel approval duty", async () => {
    const tx = {
      userPosition: {
        findMany: jest.fn().mockResolvedValue([
          { userId: "u-chairman", positionId: "pos-chairman", projectId: null }
        ])
      },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      position: {
        findMany: jest.fn().mockResolvedValue([
          { id: "pos-chairman", key: "chairman" }
        ])
      }
    };

    const scopes = await loadExpenseApprovalRoleScopes(tx as never, "u-chairman", null);
    expect(scopes.isGlobalSuperAdmin).toBeUndefined();
    expect(
      resolveExpenseParallelDutyIdentity({
        node: chairmanNode,
        actorUserId: "u-chairman",
        actorRoleScopes: scopes
      })
    ).toEqual({
      approvedRoleKey: "chairman",
      representedUserId: "u-chairman",
      viaAssignment: false
    });
  });
});
