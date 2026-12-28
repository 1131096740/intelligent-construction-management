import {
  canReadSpotProcurementRecord,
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
});
