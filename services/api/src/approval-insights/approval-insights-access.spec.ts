import {
  canReadContractVersionDraft,
  canReadExpenseClaimRecord,
  canReadPaymentRequestRecord,
  canReadSettlementRecord,
  canReadSpotProcurementRecord,
  filterReadablePaymentRequestIds,
  filterReadableSpotPaymentIds,
  hasActiveApprovalReviewerAccess,
  type ActorRoleScopes
} from "./approval-insights-access";

const makeScopes = (
  globalRoleKeys: ActorRoleScopes["globalRoleKeys"] = [],
  projectRoleKeys: ActorRoleScopes["projectRoleKeys"] = []
): ActorRoleScopes => ({
  globalRoleKeys,
  projectRoleKeys,
  effectiveRoleKeys: [...new Set([...globalRoleKeys, ...projectRoleKeys])],
  isGlobalSuperAdmin: globalRoleKeys.includes("super_admin")
});

describe("approval-insights-access", () => {
  it("queries both in_progress and approval_pending instances in hasActiveApprovalReviewerAccess", async () => {
    const findMany = jest.fn().mockResolvedValue([
      {
        id: "inst-sp-1",
        applicantUserId: "u-applicant",
        currentNodeIndex: 0,
        frozenNodes: [
          {
            name: "物资部主管审批",
            mode: "any",
            roleKeys: ["material_director"],
            approvedRoleKeys: [],
            protocolVersion: 1,
            executionMode: "serial"
          }
        ]
      }
    ]);
    const prisma = { approvalInstance: { findMany } };

    const allowed = await hasActiveApprovalReviewerAccess(
      prisma as never,
      "spot_procurement_version",
      "spv-1",
      "u-mat-dir",
      makeScopes([], ["material_director"])
    );

    expect(allowed).toBe(true);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          businessType: "spot_procurement_version",
          businessId: "spv-1",
          status: { in: ["in_progress", "approval_pending"] }
        }
      })
    );
  });

  it("checks spot_procurement_version (never spot_procurement_application) in canReadSpotProcurementRecord", async () => {
    const findMany = jest.fn().mockResolvedValue([
      {
        id: "inst-spv-1",
        applicantUserId: "u-applicant",
        currentNodeIndex: 0,
        frozenNodes: [
          {
            name: "预算审核",
            mode: "any",
            roleKeys: ["budget_director"],
            approvedRoleKeys: []
          }
        ]
      }
    ]);
    const queryRaw = jest.fn().mockResolvedValue([{ businessId: "ver-2" }]);
    const prisma = {
      approvalInstance: { findMany },
      $queryRaw: queryRaw
    };
    const visibility = {
      effectiveRoleScopes: jest.fn().mockResolvedValue({
        globalRoleKeys: [],
        projectRoleKeys: ["budget_director"]
      })
    };

    const allowedByActiveReviewer = await canReadSpotProcurementRecord(
      prisma as never,
      visibility as never,
      {
        id: "proc-1",
        projectId: "proj-1",
        status: "approval_pending",
        applicantUserId: "u-applicant",
        handlerUserId: "u-handler",
        currentVersionId: "ver-1"
      },
      "u-budget",
      new Set(["proj-1"])
    );
    expect(allowedByActiveReviewer).toBe(true);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          businessType: "spot_procurement_version",
          businessId: "ver-1",
          status: { in: ["in_progress", "approval_pending"] }
        }
      })
    );

    findMany.mockResolvedValueOnce([]);
    const allowedByHistory = await canReadSpotProcurementRecord(
      prisma as never,
      visibility as never,
      {
        id: "proc-2",
        projectId: "proj-1",
        status: "approved_in_progress",
        applicantUserId: "u-applicant",
        handlerUserId: "u-handler",
        currentVersionId: "ver-2"
      },
      "u-budget",
      new Set(["proj-1"])
    );
    expect(allowedByHistory).toBe(true);
    expect(queryRaw).toHaveBeenCalledTimes(1);
    const sqlArg = queryRaw.mock.calls[0]?.[0] as { values: unknown[] };
    expect(sqlArg.values).toContain("spot_procurement_version");
    expect(sqlArg.values).not.toContain("spot_procurement_application");
  });

  it("allows active approval_pending reviewers in filterReadableSpotPaymentIds", async () => {
    const findMany = jest.fn().mockResolvedValue([
      {
        id: "inst-spp-1",
        applicantUserId: "u-applicant",
        currentNodeIndex: 0,
        frozenNodes: [
          {
            name: "合同部主管审批",
            mode: "any",
            roleKeys: ["contract_director"],
            approvedRoleKeys: []
          }
        ]
      }
    ]);
    const prisma = {
      approvalInstance: { findMany },
      $queryRaw: jest.fn().mockResolvedValue([])
    };
    const visibility = {
      effectiveRoleScopes: jest.fn().mockResolvedValue({
        globalRoleKeys: [],
        projectRoleKeys: ["contract_director"]
      })
    };

    const allowed = await filterReadableSpotPaymentIds(
      prisma as never,
      visibility as never,
      [{ id: "spp-1", projectId: "proj-1", status: "approval_pending", handlerUserId: "u-handler" }],
      "u-cd",
      new Set(["proj-1"])
    );

    expect(allowed.has("spp-1")).toBe(true);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          businessType: "spot_procurement_payment",
          businessId: "spp-1",
          status: { in: ["in_progress", "approval_pending"] }
        }
      })
    );
  });

  it("P0-3: enforces owner-only privacy for draft & never-submitted abandoned payment_request and settlement records", async () => {
    const finVisibility = {
      effectiveRoleScopes: jest.fn().mockResolvedValue({
        globalRoleKeys: ["finance_accountant", "chairman"],
        projectRoleKeys: ["project_manager"]
      })
    };
    const saVisibility = {
      effectiveRoleScopes: jest.fn().mockResolvedValue({
        globalRoleKeys: ["super_admin"],
        projectRoleKeys: []
      })
    };
    const emptyPrisma = {
      approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn().mockResolvedValue([])
    };

    // 1) payment_request draft (returned draft with applicantUserId = u-owner)
    const returnedDraftPrisma = {
      approvalInstance: {
        findMany: jest.fn().mockResolvedValue([{ businessId: "pr-draft", applicantUserId: "u-owner" }])
      },
      $queryRaw: jest.fn().mockResolvedValue([])
    };
    expect(
      await canReadPaymentRequestRecord(
        returnedDraftPrisma as never,
        finVisibility as never,
        { id: "pr-draft", projectId: "proj-1", status: "draft" },
        "u-fin",
        new Set(["proj-1"])
      )
    ).toBe(false);
    expect(
      await canReadPaymentRequestRecord(
        returnedDraftPrisma as never,
        saVisibility as never,
        { id: "pr-draft", projectId: "proj-1", status: "draft" },
        "u-sa",
        new Set(["proj-1"])
      )
    ).toBe(false);
    expect(
      await canReadPaymentRequestRecord(
        returnedDraftPrisma as never,
        finVisibility as never,
        { id: "pr-draft", projectId: "proj-1", status: "draft" },
        "u-owner",
        new Set(["proj-1"])
      )
    ).toBe(true);

    // 2) payment_request never-submitted abandoned (no ApprovalInstance)
    expect(
      await canReadPaymentRequestRecord(
        emptyPrisma as never,
        finVisibility as never,
        { id: "pr-aband", projectId: "proj-1", status: "abandoned", abandonedByUserId: "u-owner" },
        "u-fin",
        new Set(["proj-1"])
      )
    ).toBe(false);
    expect(
      await canReadPaymentRequestRecord(
        emptyPrisma as never,
        finVisibility as never,
        { id: "pr-aband", projectId: "proj-1", status: "abandoned", abandonedByUserId: "u-owner" },
        "u-owner",
        new Set(["proj-1"])
      )
    ).toBe(true);

    // 3) filterReadablePaymentRequestIds filters out others' draft & never-submitted abandoned without batch bypass
    const batchAllowed = await filterReadablePaymentRequestIds(
      emptyPrisma as never,
      finVisibility as never,
      [
        { id: "pr-other-draft", projectId: "proj-1", status: "draft" },
        { id: "pr-other-aband", projectId: "proj-1", status: "abandoned", abandonedByUserId: "u-owner" },
        { id: "pr-own-aband", projectId: "proj-1", status: "abandoned", abandonedByUserId: "u-fin" },
        { id: "pr-active", projectId: "proj-1", status: "approval_pending" }
      ],
      "u-fin",
      new Set(["proj-1"])
    );
    expect(batchAllowed.has("pr-other-draft")).toBe(false);
    expect(batchAllowed.has("pr-other-aband")).toBe(false);
    expect(batchAllowed.has("pr-own-aband")).toBe(true);
    expect(batchAllowed.has("pr-active")).toBe(true);

    // 4) settlement draft & never-submitted abandoned
    expect(
      await canReadSettlementRecord(
        emptyPrisma as never,
        finVisibility as never,
        { id: "st-draft", projectId: "proj-1", status: "draft", preparedByUserId: "u-owner" },
        "u-fin",
        new Set(["proj-1"])
      )
    ).toBe(false);
    expect(
      await canReadSettlementRecord(
        emptyPrisma as never,
        finVisibility as never,
        { id: "st-aband", projectId: "proj-1", status: "abandoned", preparedByUserId: "u-owner" },
        "u-fin",
        new Set(["proj-1"])
      )
    ).toBe(false);
    expect(
      await canReadSettlementRecord(
        emptyPrisma as never,
        finVisibility as never,
        { id: "st-draft", projectId: "proj-1", status: "draft", preparedByUserId: "u-owner" },
        "u-owner",
        new Set(["proj-1"])
      )
    ).toBe(true);
  });

  it("P0-3: blocks never-submitted abandoned expense_claim for non-handler (including finance, super_admin, and proxy applicant) and blocks super_admin on spot drafts/abandoned", async () => {
    const emptyPrisma = {
      approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn().mockResolvedValue([])
    };
    const finVisibility = {
      effectiveRoleScopes: jest.fn().mockResolvedValue({
        globalRoleKeys: ["finance_director"],
        projectRoleKeys: []
      })
    };
    const saVisibility = {
      effectiveRoleScopes: jest.fn().mockResolvedValue({
        globalRoleKeys: ["super_admin"],
        projectRoleKeys: []
      })
    };

    const abandonedClaim = {
      id: "bx-aband-never",
      projectId: "proj-1",
      status: "abandoned",
      submittedAt: null,
      approvalInstanceId: null,
      applicantUserId: "u-beneficiary",
      handledByUserId: "u-handler"
    };
    expect(
      await canReadExpenseClaimRecord(emptyPrisma as never, finVisibility as never, abandonedClaim, "u-fin", new Set(["proj-1"]))
    ).toBe(false);
    expect(
      await canReadExpenseClaimRecord(emptyPrisma as never, saVisibility as never, abandonedClaim, "u-sa", new Set(["proj-1"]))
    ).toBe(false);
    // Proxy-filled never-submitted abandoned draft remains strictly handledByUserId-only
    expect(
      await canReadExpenseClaimRecord(emptyPrisma as never, finVisibility as never, abandonedClaim, "u-beneficiary", new Set(["proj-1"]))
    ).toBe(false);
    expect(
      await canReadExpenseClaimRecord(emptyPrisma as never, finVisibility as never, abandonedClaim, "u-handler", new Set(["proj-1"]))
    ).toBe(true);

    // Fallback super_admin MUST NOT bypass status === "draft" or never-submitted "abandoned" on spot procurement/payment
    for (const privStatus of ["draft", "abandoned"] as const) {
      expect(
        await canReadSpotProcurementRecord(
          emptyPrisma as never,
          saVisibility as never,
          {
            id: `sp-${privStatus}`,
            projectId: "proj-1",
            status: privStatus,
            applicantUserId: "u-owner",
            handlerUserId: "u-owner",
            currentVersionId: `spv-${privStatus}`
          },
          "u-sa",
          new Set(["proj-1"])
        )
      ).toBe(false);

      const allowedSpotPayments = await filterReadableSpotPaymentIds(
        emptyPrisma as never,
        saVisibility as never,
        [
          {
            id: `spp-${privStatus}`,
            projectId: "proj-1",
            status: privStatus,
            handlerUserId: "u-owner",
            submittedAt: null
          }
        ],
        "u-sa",
        new Set(["proj-1"])
      );
      expect(allowedSpotPayments.has(`spp-${privStatus}`)).toBe(false);

      // Owner can still read own draft / never-submitted abandoned spot record
      expect(
        await canReadSpotProcurementRecord(
          emptyPrisma as never,
          saVisibility as never,
          {
            id: `sp-${privStatus}`,
            projectId: "proj-1",
            status: privStatus,
            applicantUserId: "u-owner",
            handlerUserId: "u-owner",
            currentVersionId: `spv-${privStatus}`
          },
          "u-owner",
          new Set(["proj-1"])
        )
      ).toBe(true);
      const ownerAllowedPayments = await filterReadableSpotPaymentIds(
        emptyPrisma as never,
        saVisibility as never,
        [
          {
            id: `spp-${privStatus}`,
            projectId: "proj-1",
            status: privStatus,
            handlerUserId: "u-owner",
            submittedAt: null
          }
        ],
        "u-owner",
        new Set(["proj-1"])
      );
      expect(ownerAllowedPayments.has(`spp-${privStatus}`)).toBe(true);
    }
  });

  it("P2 (#98): keeps returned-editable contract drafts (status='draft' with non-null firstSubmittedAt) restricted to owner + contract_director", () => {
    const returnedDraft = {
      status: "draft",
      firstSubmittedAt: new Date("2026-12-01T00:00:00.000Z")
    };
    const pristineDraft = {
      status: "draft",
      firstSubmittedAt: null
    };
    const effectiveVersion = {
      status: "effective",
      firstSubmittedAt: new Date("2026-12-01T00:00:00.000Z")
    };

    // Finance director, chairman, project_manager, and super_admin MUST NOT read returned-editable contract drafts
    expect(canReadContractVersionDraft(returnedDraft, "u-owner", "u-fin", makeScopes(["finance_director"]))).toBe(false);
    expect(canReadContractVersionDraft(returnedDraft, "u-owner", "u-chair", makeScopes(["chairman"]))).toBe(false);
    expect(canReadContractVersionDraft(returnedDraft, "u-owner", "u-pm", makeScopes([], ["project_manager"]))).toBe(false);
    expect(canReadContractVersionDraft(returnedDraft, "u-owner", "u-sa", makeScopes(["super_admin"]))).toBe(false);

    // Owner and contract_director (both pristine and returned-editable) remain allowed
    expect(canReadContractVersionDraft(returnedDraft, "u-owner", "u-owner", makeScopes([], ["contract_staff"]))).toBe(true);
    expect(canReadContractVersionDraft(returnedDraft, "u-owner", "u-cd", makeScopes(["contract_director"]))).toBe(true);
    expect(canReadContractVersionDraft(pristineDraft, "u-owner", "u-cd", makeScopes(["contract_director"]))).toBe(true);

    // Non-draft versions remain readable
    expect(canReadContractVersionDraft(effectiveVersion, "u-owner", "u-fin", makeScopes(["finance_director"]))).toBe(true);
  });
});
