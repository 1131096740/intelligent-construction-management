import {
  assertActiveApprovalRecipient,
  isFrozenDelegateAssignmentLive,
  loadFrozenDelegateAssignmentVerification,
  resolveApprovalReviewIdentity
} from "./approval-review-identity";

describe("resolveApprovalReviewIdentity", () => {
  it("uses candidateUserIdsByRole as the authoritative frozen role mapping", () => {
    expect(resolveApprovalReviewIdentity({
      node: {
        roleKeys: ["finance_director", "chairman"],
        candidateUserIdsByRole: {
          finance_director: ["finance-1"],
          chairman: ["chair-1"]
        },
        candidateUserIds: ["finance-1", "chair-1"]
      },
      actorUserId: "finance-1",
      actorRoleKeys: ["finance_director"]
    })).toEqual({ approvedRoleKey: "finance_director", representedUserId: "finance-1", viaAssignment: false });
  });

  it("attributes a multi-position actor to the actual frozen approval role", () => {
    expect(resolveApprovalReviewIdentity({
      node: {
        roleKeys: ["contract_director"],
        candidateUserIdsByRole: { contract_director: ["multi-role-1"] }
      },
      actorUserId: "multi-role-1",
      actorRoleKeys: ["contract_director", "project_manager"]
    })).toEqual({
      approvedRoleKey: "contract_director",
      representedUserId: "multi-role-1",
      viaAssignment: false
    });
  });

  it("requires the frozen global contract-director node to retain a current global role", () => {
    expect(resolveApprovalReviewIdentity({
      node: {
        roleKeys: ["contract_director"],
        candidateUserIdsByRole: { contract_director: ["director-1"] },
        roleScopesByRole: { contract_director: "global" }
      } as never,
      actorUserId: "director-1",
      actorRoleKeys: ["contract_director"],
      actorRoleScopes: {
        globalRoleKeys: [],
        projectRoleKeys: ["contract_director"]
      },
      legacyContractRoute: true
    } as never)).toBeNull();
  });

  it("infers the original contract route scope for legacy governed nodes", () => {
    const legacyContractDirectorNode = {
      name: "合同部主管",
      roleKeys: ["contract_director"],
      candidateUserIdsByRole: { contract_director: ["director-1"] }
    } as const;

    expect(resolveApprovalReviewIdentity({
      node: legacyContractDirectorNode,
      actorUserId: "director-1",
      actorRoleKeys: ["contract_director"],
      actorRoleScopes: {
        globalRoleKeys: [],
        projectRoleKeys: ["contract_director"]
      },
      legacyContractRoute: true
    })).toBeNull();
    expect(resolveApprovalReviewIdentity({
      node: legacyContractDirectorNode,
      actorUserId: "director-1",
      actorRoleKeys: ["contract_director"],
      actorRoleScopes: {
        globalRoleKeys: ["contract_director"],
        projectRoleKeys: []
      },
      legacyContractRoute: true
    })).toEqual({
      approvedRoleKey: "contract_director",
      representedUserId: "director-1",
      viaAssignment: false
    });

    expect(resolveApprovalReviewIdentity({
      node: {
        name: "项目经理",
        roleKeys: ["project_manager"],
        candidateUserIdsByRole: { project_manager: ["manager-1"] }
      },
      actorUserId: "manager-1",
      actorRoleKeys: ["project_manager"],
      actorRoleScopes: {
        globalRoleKeys: [],
        projectRoleKeys: ["project_manager"]
      },
      legacyContractRoute: true
    })).toEqual({
      approvedRoleKey: "project_manager",
      representedUserId: "manager-1",
      viaAssignment: false
    });

    expect(resolveApprovalReviewIdentity({
      node: {
        name: "历史合同审批节点",
        roleKeys: ["contract_director"],
        candidateUserIdsByRole: { contract_director: ["director-1"] }
      },
      actorUserId: "director-1",
      actorRoleKeys: ["contract_director"],
      actorRoleScopes: {
        globalRoleKeys: ["contract_director"],
        projectRoleKeys: []
      },
      legacyContractRoute: true
    })).toBeNull();
  });

  it.each([
    "所属项目总工",
    "所属技术总工",
    "项目技术总工",
    "所属项目技术总工"
  ])("accepts legacy and current project chief engineer frozen node name %s with project scope", (nodeName) => {
    const node = {
      name: nodeName,
      roleKeys: ["engineering_director"],
      candidateUserIdsByRole: { engineering_director: ["eng-1"] }
    };
    expect(resolveApprovalReviewIdentity({
      node,
      actorUserId: "eng-1",
      actorRoleKeys: ["engineering_director"],
      actorRoleScopes: { globalRoleKeys: [], projectRoleKeys: ["engineering_director"] },
      legacyContractRoute: true
    })).toEqual({
      approvedRoleKey: "engineering_director",
      representedUserId: "eng-1",
      viaAssignment: false
    });
    expect(resolveApprovalReviewIdentity({
      node: { ...node, skipped: true },
      actorUserId: "eng-1",
      actorRoleKeys: ["engineering_director"],
      actorRoleScopes: { globalRoleKeys: [], projectRoleKeys: ["engineering_director"] },
      legacyContractRoute: true
    })).toBeNull();
  });

  it.each([
    [
      "global contract director",
      "contract_director",
      "global",
      { globalRoleKeys: ["contract_director"], projectRoleKeys: [] }
    ],
    [
      "project manager",
      "project_manager",
      "project",
      { globalRoleKeys: [], projectRoleKeys: ["project_manager"] }
    ]
  ] as const)("keeps a current %s at the matching frozen role scope", (
    _label,
    roleKey,
    scope,
    actorRoleScopes
  ) => {
    expect(resolveApprovalReviewIdentity({
      node: {
        roleKeys: [roleKey],
        candidateUserIdsByRole: { [roleKey]: ["reviewer-1"] },
        roleScopesByRole: { [roleKey]: scope }
      } as never,
      actorUserId: "reviewer-1",
      actorRoleKeys: [roleKey],
      actorRoleScopes
    } as never)).toEqual({
      approvedRoleKey: roleKey,
      representedUserId: "reviewer-1",
      viaAssignment: false
    });
  });

  it("fails closed when a governed candidate field exists but is empty", () => {
    expect(resolveApprovalReviewIdentity({
      node: { roleKeys: ["finance_director"], candidateUserIds: [] },
      actorUserId: "finance-1",
      actorRoleKeys: ["finance_director"]
    })).toBeNull();
  });

  it("does not guess a role from a multi-role candidate union", () => {
    expect(resolveApprovalReviewIdentity({
      node: {
        roleKeys: ["chairman", "general_manager"],
        candidateUserIds: ["leader-1"]
      },
      actorUserId: "leader-1",
      actorRoleKeys: ["chairman"]
    })).toBeNull();
  });

  it("rejects a selected frozen candidate after the current role is removed", () => {
    expect(resolveApprovalReviewIdentity({
      node: { roleKeys: ["project_manager"], selectedUserId: "manager-1" },
      actorUserId: "manager-1",
      actorRoleKeys: []
    })).toBeNull();
  });

  it("allows assignment only when it represents a frozen candidate", () => {
    const node = {
      roleKeys: ["finance_director"],
      candidateUserIdsByRole: { finance_director: ["finance-1"] },
      assignments: [{
        kind: "transfer",
        fromUserId: "finance-1",
        fromRoleKey: "finance_director",
        toUserId: "delegate-1"
      }]
    } as const;
    expect(resolveApprovalReviewIdentity({
      node,
      actorUserId: "delegate-1",
      actorRoleKeys: []
    })).toEqual({ approvedRoleKey: "finance_director", representedUserId: "finance-1", viaAssignment: true });
    expect(resolveApprovalReviewIdentity({
      node: { ...node, candidateUserIdsByRole: { finance_director: ["finance-2"] } },
      actorUserId: "delegate-1",
      actorRoleKeys: []
    })).toBeNull();
  });

  it("allows standing delegation only from a frozen candidate", () => {
    const node = {
      roleKeys: ["finance_director"],
      candidateUserIdsByRole: { finance_director: ["finance-1"] }
    } as const;
    expect(resolveApprovalReviewIdentity({
      node,
      actorUserId: "delegate-1",
      actorRoleKeys: [],
      activeDelegators: [{ userId: "finance-1", roleKeys: ["finance_director"] }]
    })).toEqual({ approvedRoleKey: "finance_director", representedUserId: "finance-1", viaAssignment: false });
    expect(resolveApprovalReviewIdentity({
      node,
      actorUserId: "delegate-1",
      actorRoleKeys: [],
      activeDelegators: [{ userId: "finance-2", roleKeys: [] }]
    })).toBeNull();
  });

  it("keeps legacy role-only nodes compatible", () => {
    expect(resolveApprovalReviewIdentity({
      node: { roleKeys: ["finance_director"] },
      actorUserId: "finance-1",
      actorRoleKeys: ["finance_director"]
    })).toEqual({ approvedRoleKey: "finance_director", representedUserId: "finance-1", viaAssignment: false });
  });

  it("uses assignment fromRoleKey to disambiguate a multi-role frozen candidate", () => {
    expect(resolveApprovalReviewIdentity({
      node: {
        roleKeys: ["chairman", "general_manager"],
        candidateUserIdsByRole: {
          chairman: ["leader-1"],
          general_manager: ["leader-1"]
        },
        assignments: [{
          kind: "delegate",
          fromUserId: "leader-1",
          fromRoleKey: "chairman",
          toUserId: "delegate-1"
        }]
      },
      actorUserId: "delegate-1",
      actorRoleKeys: ["finance_director"]
    })).toEqual({
      approvedRoleKey: "chairman",
      representedUserId: "leader-1",
      viaAssignment: true
    });
  });

  it("keeps a direct frozen candidate identity when another assignment targets the same actor", () => {
    expect(resolveApprovalReviewIdentity({
      node: {
        roleKeys: ["finance_director", "chairman"],
        candidateUserIdsByRole: {
          finance_director: ["finance-1"],
          chairman: ["chair-1"]
        },
        assignments: [{
          fromUserId: "chair-1",
          fromRoleKey: "chairman",
          toUserId: "finance-1"
        }]
      },
      actorUserId: "finance-1",
      actorRoleKeys: ["finance_director"]
    })).toEqual({
      approvedRoleKey: "finance_director",
      representedUserId: "finance-1",
      viaAssignment: false
    });
  });

  it("rejects an inactive transfer or delegation recipient", async () => {
    const tx = { user: { findUnique: jest.fn().mockResolvedValue({ isActive: false }) } };
    await expect(assertActiveApprovalRecipient(tx, "inactive-1"))
      .rejects.toMatchObject({ status: 400, message: "审批接收人不存在或已停用，请重新选择" });
  });
});

describe("executive OR dual-role identity", () => {
  const node = { mode: "any", roleKeys: ["chairman", "general_manager"],
    candidateUserIdsByRole: { chairman: ["leader"], general_manager: ["leader"] },
    roleScopesByRole: { chairman: "global", general_manager: "global" } };
  it("uses the first frozen role that the direct signer still holds, once within an OR node", () => {
    expect(resolveApprovalReviewIdentity({ node, actorUserId: "leader", actorRoleKeys: ["chairman", "general_manager"],
      actorRoleScopes: { globalRoleKeys: ["chairman", "general_manager"], projectRoleKeys: [] } }))
      .toMatchObject({ approvedRoleKey: "chairman", representedUserId: "leader" });
    expect(resolveApprovalReviewIdentity({ node, actorUserId: "leader", actorRoleKeys: ["general_manager"],
      actorRoleScopes: { globalRoleKeys: ["general_manager"], projectRoleKeys: [] } }))
      .toMatchObject({ approvedRoleKey: "general_manager", representedUserId: "leader" });
  });
  it("does not resolve an ambiguous all-sign node or removed positions", () => {
    expect(resolveApprovalReviewIdentity({ node: { ...node, mode: "all" }, actorUserId: "leader", actorRoleKeys: ["chairman", "general_manager"] })).toBeNull();
    expect(resolveApprovalReviewIdentity({ node, actorUserId: "leader", actorRoleKeys: [] })).toBeNull();
  });
});


describe("parallel function OR dual-role identity", () => {
  const financeNode = { mode: "any", roleKeys: ["finance_staff", "finance_director"],
    candidateUserIdsByRole: { finance_staff: ["finance"], finance_director: ["finance"] } };
  it("resolves the first frozen role when one person holds both duties of an OR node", () => {
    expect(resolveApprovalReviewIdentity({ node: financeNode, actorUserId: "finance",
      actorRoleKeys: ["finance_staff", "finance_director"] }))
      .toEqual({ approvedRoleKey: "finance_staff", representedUserId: "finance", viaAssignment: false });
    expect(resolveApprovalReviewIdentity({ node: financeNode, actorUserId: "finance",
      actorRoleKeys: ["finance_director"] }))
      .toEqual({ approvedRoleKey: "finance_director", representedUserId: "finance", viaAssignment: false });
  });
  it("still fails closed for an all-sign node or a person absent from the frozen map", () => {
    expect(resolveApprovalReviewIdentity({ node: { ...financeNode, mode: "all" }, actorUserId: "finance",
      actorRoleKeys: ["finance_staff", "finance_director"] })).toBeNull();
    expect(resolveApprovalReviewIdentity({ node: financeNode, actorUserId: "outsider",
      actorRoleKeys: ["finance_staff", "finance_director"] })).toBeNull();
  });
});

describe("standing delegation preserves the selected frozen person", () => {
  const baseNode = {
    roleKeys: ["finance_director"],
    candidateUserIdsByRole: { finance_director: ["finance-a", "finance-b"] },
    roleScopesByRole: { finance_director: "global" },
    selectedUserId: "finance-b"
  } as const;
  const identityFor = (fromUserId: string, node: object = baseNode) => resolveApprovalReviewIdentity({
    node, actorUserId: "delegate", actorRoleKeys: [],
    actorRoleScopes: { globalRoleKeys: [], projectRoleKeys: [] },
    activeDelegators: [{ userId: fromUserId, roleKeys: ["finance_director"], roleScopes: { globalRoleKeys: ["finance_director"], projectRoleKeys: [] } }]
  });
  it("rejects a standing delegate of an unselected candidate", () => {
    expect(identityFor("finance-a")).toBeNull();
  });
  it("accepts a standing delegate of the selected candidate", () => {
    expect(identityFor("finance-b")).toEqual({ approvedRoleKey: "finance_director", representedUserId: "finance-b", viaAssignment: false });
  });
  it.each([null, "", "missing-person"])("fails closed when selectedUserId is %s", selectedUserId => {
    expect(identityFor("finance-a", { ...baseNode, selectedUserId })).toBeNull();
    expect(identityFor("finance-b", { ...baseNode, selectedUserId })).toBeNull();
  });
  it("keeps role-only frozen candidates available when no person was selected", () => {
    const node = { roleKeys: baseNode.roleKeys, candidateUserIdsByRole: baseNode.candidateUserIdsByRole, roleScopesByRole: baseNode.roleScopesByRole };
    expect(identityFor("finance-a", node)).toEqual({ approvedRoleKey: "finance_director", representedUserId: "finance-a", viaAssignment: false });
  });
});

describe("P0-3 frozen delegate assignment expiry and live ApprovalDelegation verification", () => {
  const now = new Date("2026-12-30T10:00:00.000Z");
  const past = new Date("2026-12-29T10:00:00.000Z");
  const future = new Date("2027-01-15T10:00:00.000Z");
  const baseNode = {
    roleKeys: ["general_manager"],
    candidateUserIdsByRole: { general_manager: ["gm-1"] }
  };

  it("allows an active delegate assignment with valid window and enabled DB record", () => {
    const node = {
      ...baseNode,
      assignments: [{
        kind: "delegate" as const,
        fromUserId: "gm-1",
        fromRoleKey: "general_manager",
        toUserId: "delegate-1",
        delegationId: "del-1",
        startsAt: past.toISOString(),
        endsAt: future.toISOString()
      }]
    };
    expect(resolveApprovalReviewIdentity({
      node,
      actorUserId: "delegate-1",
      actorRoleKeys: [],
      now,
      delegateAssignmentVerification: {
        verified: true,
        resourceType: "payment_request",
        resourceId: "pay-1",
        records: [{
          id: "del-1",
          fromUserId: "gm-1",
          toUserId: "delegate-1",
          enabled: true,
          startsAt: past,
          endsAt: future,
          resourceType: "payment_request",
          resourceId: "pay-1"
        }]
      }
    })).toEqual({
      approvedRoleKey: "general_manager",
      representedUserId: "gm-1",
      viaAssignment: true
    });
  });

  it("blocks expired or not-yet-started delegate assignments even without DB lookup", () => {
    const expiredNode = {
      ...baseNode,
      assignments: [{
        kind: "delegate" as const,
        fromUserId: "gm-1",
        fromRoleKey: "general_manager",
        toUserId: "delegate-1",
        delegationId: "del-expired",
        startsAt: new Date("2026-12-01T00:00:00.000Z").toISOString(),
        endsAt: past.toISOString()
      }]
    };
    expect(resolveApprovalReviewIdentity({
      node: expiredNode,
      actorUserId: "delegate-1",
      actorRoleKeys: [],
      now
    })).toBeNull();

    const boundaryExpiredNode = {
      ...baseNode,
      assignments: [{
        kind: "delegate" as const,
        fromUserId: "gm-1",
        fromRoleKey: "general_manager",
        toUserId: "delegate-1",
        endsAt: now.toISOString()
      }]
    };
    expect(resolveApprovalReviewIdentity({
      node: boundaryExpiredNode,
      actorUserId: "delegate-1",
      actorRoleKeys: [],
      now
    })).toBeNull();

    const notYetStartedNode = {
      ...baseNode,
      assignments: [{
        kind: "delegate" as const,
        fromUserId: "gm-1",
        fromRoleKey: "general_manager",
        toUserId: "delegate-1",
        startsAt: future.toISOString(),
        endsAt: new Date("2027-02-01T00:00:00.000Z").toISOString()
      }]
    };
    expect(resolveApprovalReviewIdentity({
      node: notYetStartedNode,
      actorUserId: "delegate-1",
      actorRoleKeys: [],
      now
    })).toBeNull();
  });

  it("blocks revoked or missing DB ApprovalDelegation records when verified", () => {
    const node = {
      ...baseNode,
      assignments: [{
        kind: "delegate" as const,
        fromUserId: "gm-1",
        fromRoleKey: "general_manager",
        toUserId: "delegate-1",
        delegationId: "del-revoked",
        startsAt: past.toISOString(),
        endsAt: future.toISOString()
      }]
    };
    expect(resolveApprovalReviewIdentity({
      node,
      actorUserId: "delegate-1",
      actorRoleKeys: [],
      now,
      delegateAssignmentVerification: {
        verified: true,
        resourceType: "payment_request",
        resourceId: "pay-1",
        records: [{
          id: "del-revoked",
          fromUserId: "gm-1",
          toUserId: "delegate-1",
          enabled: false,
          startsAt: past,
          endsAt: future,
          resourceType: "payment_request",
          resourceId: "pay-1"
        }]
      }
    })).toBeNull();

    expect(resolveApprovalReviewIdentity({
      node,
      actorUserId: "delegate-1",
      actorRoleKeys: [],
      now,
      delegateAssignmentVerification: {
        verified: true,
        resourceType: "payment_request",
        resourceId: "pay-1",
        records: []
      }
    })).toBeNull();
  });

  it("blocks revoked/expired legacy snapshots without delegationId while remaining backward compatible when no DB row exists", () => {
    const legacyNode = {
      ...baseNode,
      assignments: [{
        kind: "delegate" as const,
        fromUserId: "gm-1",
        fromRoleKey: "general_manager",
        toUserId: "delegate-1"
      }]
    };
    // Revoked DB row matching legacy pair -> blocked
    expect(resolveApprovalReviewIdentity({
      node: legacyNode,
      actorUserId: "delegate-1",
      actorRoleKeys: [],
      now,
      delegateAssignmentVerification: {
        verified: true,
        resourceType: "payment_request",
        resourceId: "pay-1",
        records: [{
          id: "del-legacy-1",
          fromUserId: "gm-1",
          toUserId: "delegate-1",
          enabled: false,
          startsAt: past,
          endsAt: future,
          resourceType: "payment_request",
          resourceId: "pay-1"
        }]
      }
    })).toBeNull();

    // Expired DB row matching legacy pair -> blocked
    expect(resolveApprovalReviewIdentity({
      node: legacyNode,
      actorUserId: "delegate-1",
      actorRoleKeys: [],
      now,
      delegateAssignmentVerification: {
        verified: true,
        resourceType: "payment_request",
        resourceId: "pay-1",
        records: [{
          id: "del-legacy-2",
          fromUserId: "gm-1",
          toUserId: "delegate-1",
          enabled: true,
          startsAt: new Date("2026-11-01T00:00:00.000Z"),
          endsAt: past,
          resourceType: "payment_request",
          resourceId: "pay-1"
        }]
      }
    })).toBeNull();

    // Active DB row -> allowed
    expect(resolveApprovalReviewIdentity({
      node: legacyNode,
      actorUserId: "delegate-1",
      actorRoleKeys: [],
      now,
      delegateAssignmentVerification: {
        verified: true,
        resourceType: "payment_request",
        resourceId: "pay-1",
        records: [{
          id: "del-legacy-3",
          fromUserId: "gm-1",
          toUserId: "delegate-1",
          enabled: true,
          startsAt: past,
          endsAt: future,
          resourceType: "payment_request",
          resourceId: "pay-1"
        }]
      }
    })).toMatchObject({ approvedRoleKey: "general_manager", representedUserId: "gm-1", viaAssignment: true });

    // Truly ancient snapshot with zero DB rows -> remains compatible
    expect(resolveApprovalReviewIdentity({
      node: legacyNode,
      actorUserId: "delegate-1",
      actorRoleKeys: [],
      now,
      delegateAssignmentVerification: {
        verified: true,
        resourceType: "payment_request",
        resourceId: "pay-1",
        records: []
      }
    })).toMatchObject({ approvedRoleKey: "general_manager", representedUserId: "gm-1", viaAssignment: true });
  });

  it("never blocks transfer assignments and skips DB lookup when no delegate assignments exist", async () => {
    expect(isFrozenDelegateAssignmentLive({
      kind: "transfer",
      fromUserId: "gm-1",
      fromRoleKey: "general_manager",
      toUserId: "delegate-1"
    }, now, { verified: true, records: [] })).toBe(true);

    const findMany = jest.fn();
    const res = await loadFrozenDelegateAssignmentVerification(
      { approvalDelegation: { findMany } },
      [{ roleKeys: ["general_manager"], assignments: [{ kind: "transfer", fromUserId: "gm-1", fromRoleKey: "general_manager", toUserId: "u-2" }] }],
      { resourceType: "payment_request", resourceId: "pay-1" }
    );
    expect(res).toMatchObject({ verified: true, records: [] });
    expect(findMany).not.toHaveBeenCalled();
  });
});
