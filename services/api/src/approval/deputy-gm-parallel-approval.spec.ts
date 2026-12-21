import { BadRequestException } from "@nestjs/common";
import { ACTION_REQUIRED_ROLES, canPerform, type RoleKey } from "@jiangkong/shared-domain";
import { activeApprovalNodeIndexes, isParallelApprovalRound } from "./parallel-approval-protocol";
import { finalApprovalEvidence, type ApprovalEvidenceAction } from "./approval-evidence";
import { resolveApprovalReviewIdentity } from "./approval-review-identity";
import { confirmApprovalSelfReview } from "./approval-self-review";
import { assertProjectApprovalNodesConfigured } from "./project-approval-configuration";
import { ordinaryPaymentParallelNodes, paymentParallelRoundEvidence } from "../payment/ordinary-payment-parallel";
import { paymentApprovalNodesForContract } from "../payment/payment-request-submission";
import { batchPaymentApprovalNodes } from "../spot-procurement/spot-procurement-approval-nodes";
import { SpotProcurementAccessService } from "../spot-procurement/spot-procurement-access.service";

const SHA = "a".repeat(64);

function signedLog(
  id: string,
  roleKey: RoleKey,
  actorUserId: string,
  approverName: string,
  metadata: Record<string, unknown> = {}
): ApprovalEvidenceAction {
  return {
    id,
    action: "approve",
    actorUserId,
    approvedRoleKey: roleKey,
    representedUserId: actorUserId,
    signatureFileIdSnapshot: `sig-file-${id}`,
    signatureVersionIdSnapshot: `sig-ver-${id}`,
    signatureSha256Snapshot: SHA,
    metadata: { approverName, ...metadata }
  };
}

function makeParallelNodes(includeDeputyGm: boolean) {
  return [
    {
      name: "财务主管",
      mode: "any" as const,
      roleKeys: ["finance_director"] as RoleKey[],
      protocolVersion: 1 as const,
      executionMode: "parallel" as const,
      approvedRoleKeys: [] as RoleKey[],
      roleScopesByRole: { finance_director: "global" as const },
      candidateUserIds: ["finance-1"],
      candidateUserIdsByRole: { finance_director: ["finance-1"] }
    },
    ...(includeDeputyGm
      ? [
          {
            name: "副总经理",
            mode: "any" as const,
            roleKeys: ["deputy_general_manager"] as RoleKey[],
            protocolVersion: 1 as const,
            executionMode: "parallel" as const,
            approvedRoleKeys: [] as RoleKey[],
            roleScopesByRole: { deputy_general_manager: "global" as const },
            candidateUserIds: ["deputy-1"],
            candidateUserIdsByRole: { deputy_general_manager: ["deputy-1"] }
          }
        ]
      : []),
    {
      name: "董事长/总经理",
      mode: "any" as const,
      roleKeys: ["chairman", "general_manager"] as RoleKey[],
      protocolVersion: 1 as const,
      executionMode: "parallel" as const,
      approvedRoleKeys: [] as RoleKey[],
      roleScopesByRole: { chairman: "global" as const, general_manager: "global" as const },
      candidateUserIds: ["chairman-1", "gm-1"],
      candidateUserIdsByRole: { chairman: ["chairman-1"], general_manager: ["gm-1"] }
    }
  ];
}

describe("Issue #452 — deputy_general_manager independent parallel approval node", () => {
  it("keeps deputy_general_manager and chairman/general_manager concurrently pending and requires BOTH to approve", () => {
    const nodes = makeParallelNodes(true);
    expect(isParallelApprovalRound(nodes)).toBe(true);
    // All three parallel nodes are immediately active at submission time
    expect(activeApprovalNodeIndexes(nodes, 0)).toEqual([0, 1, 2]);

    // Chairman cannot discharge deputy_general_manager node, and deputy_general_manager cannot discharge chairman/general_manager node
    expect(
      resolveApprovalReviewIdentity({
        node: nodes[1],
        actorUserId: "chairman-1",
        actorRoleKeys: ["chairman"],
        actorRoleScopes: { globalRoleKeys: ["chairman"], projectRoleKeys: [] }
      })
    ).toBeNull();
    expect(
      resolveApprovalReviewIdentity({
        node: nodes[2],
        actorUserId: "deputy-1",
        actorRoleKeys: ["deputy_general_manager"],
        actorRoleScopes: { globalRoleKeys: ["deputy_general_manager"], projectRoleKeys: [] }
      })
    ).toBeNull();

    // Case A: finance + deputy_general_manager approve, chairman/gm still pending -> NOT complete
    const onlyDeputy = nodes.map((node, index) =>
      index === 0
        ? { ...node, approvedRoleKeys: ["finance_director"] as RoleKey[] }
        : index === 1
          ? { ...node, approvedRoleKeys: ["deputy_general_manager"] as RoleKey[] }
          : node
    );
    expect(activeApprovalNodeIndexes(onlyDeputy, 0)).toEqual([2]);
    expect(() =>
      finalApprovalEvidence("approved", onlyDeputy, [
        signedLog("1", "finance_director", "finance-1", "财务主管"),
        signedLog("2", "deputy_general_manager", "deputy-1", "副总经理")
      ])
    ).toThrow("有效审批记录不完整，不能生成正式审批单");

    // Case B: finance + chairman approve, deputy_general_manager still pending -> NOT complete
    const onlyChairman = nodes.map((node, index) =>
      index === 0
        ? { ...node, approvedRoleKeys: ["finance_director"] as RoleKey[] }
        : index === 2
          ? { ...node, approvedRoleKeys: ["chairman"] as RoleKey[] }
          : node
    );
    expect(activeApprovalNodeIndexes(onlyChairman, 0)).toEqual([1]);
    expect(() =>
      finalApprovalEvidence("approved", onlyChairman, [
        signedLog("1", "finance_director", "finance-1", "财务主管"),
        signedLog("2", "chairman", "chairman-1", "董事长")
      ])
    ).toThrow("有效审批记录不完整，不能生成正式审批单");

    // Case C: finance + general_manager + deputy_general_manager ALL approve (GM first, deputy second) -> complete!
    const allApproved = nodes.map((node, index) =>
      index === 0
        ? { ...node, approvedRoleKeys: ["finance_director"] as RoleKey[] }
        : index === 1
          ? { ...node, approvedRoleKeys: ["deputy_general_manager"] as RoleKey[] }
          : { ...node, approvedRoleKeys: ["general_manager"] as RoleKey[] }
    );
    expect(activeApprovalNodeIndexes(allApproved, 0)).toEqual([]);
    const evidence = finalApprovalEvidence("approved", allApproved, [
      signedLog("1", "finance_director", "finance-1", "财务主管"),
      signedLog("2", "general_manager", "gm-1", "总经理"),
      signedLog("3", "deputy_general_manager", "deputy-1", "副总经理")
    ]);
    expect(evidence.map((log) => log.approvedRoleKey)).toEqual([
      "finance_director",
      "deputy_general_manager",
      "general_manager"
    ]);
  });

  it("lets already-frozen parallel snapshots without deputy_general_manager complete normally", () => {
    const legacyFrozen = makeParallelNodes(false);
    expect(activeApprovalNodeIndexes(legacyFrozen, 0)).toEqual([0, 1]);

    // Deputy GM is NOT an approver on an old frozen snapshot that lacks a deputy_general_manager node
    for (const node of legacyFrozen) {
      expect(
        resolveApprovalReviewIdentity({
          node,
          actorUserId: "deputy-1",
          actorRoleKeys: ["deputy_general_manager"],
          actorRoleScopes: { globalRoleKeys: ["deputy_general_manager"], projectRoleKeys: [] }
        })
      ).toBeNull();
    }

    const completedLegacy = legacyFrozen.map((node, index) =>
      index === 0
        ? { ...node, approvedRoleKeys: ["finance_director"] as RoleKey[] }
        : { ...node, approvedRoleKeys: ["chairman"] as RoleKey[] }
    );
    expect(activeApprovalNodeIndexes(completedLegacy, 0)).toEqual([]);
    const evidence = finalApprovalEvidence("approved", completedLegacy, [
      signedLog("1", "finance_director", "finance-1", "财务主管"),
      signedLog("2", "chairman", "chairman-1", "董事长")
    ]);
    expect(evidence.map((log) => log.approvedRoleKey)).toEqual(["finance_director", "chairman"]);

    // Ordinary payment parallel round with old frozen 5-node snapshot also completes cleanly
    const legacyPaymentNodes = ordinaryPaymentParallelNodes([
      { name: "综合部主管", mode: "any", roleKeys: ["comprehensive_director"], approvedRoleKeys: ["comprehensive_director"] },
      { name: "项目经理", mode: "any", roleKeys: ["project_manager"], approvedRoleKeys: ["project_manager"] },
      { name: "财务", mode: "any", roleKeys: ["finance_director"], approvedRoleKeys: ["finance_director"] },
      { name: "合同部主管", mode: "any", roleKeys: ["contract_director"], approvedRoleKeys: ["contract_director"] },
      { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"], approvedRoleKeys: ["general_manager"] }
    ]);
    const paymentEvidence = paymentParallelRoundEvidence("approved", legacyPaymentNodes, [
      signedLog("p0", "comprehensive_director", "comp-1", "综合部主管", { ordinaryPaymentDutyIndex: 0 }),
      signedLog("p1", "project_manager", "pm-1", "项目经理", { ordinaryPaymentDutyIndex: 1 }),
      signedLog("p2", "finance_director", "fin-1", "财务主管", { ordinaryPaymentDutyIndex: 2 }),
      signedLog("p3", "contract_director", "con-1", "合同部主管", { ordinaryPaymentDutyIndex: 3 }),
      signedLog("p4", "general_manager", "gm-1", "总经理", { ordinaryPaymentDutyIndex: 4 })
    ]);
    expect(paymentEvidence).toHaveLength(5);
  });

  it("blocks approval submission when active deputy_general_manager is missing even if chairman and general_manager exist", async () => {
    const tx = {
      $queryRaw: jest.fn((query: { sql: string }) => {
        if (query.sql.includes("WITH members")) {
          return Promise.resolve([
            { projectId: "project-1", userId: "pm-1", roleKey: "project_manager", userIsActive: true }
          ]);
        }
        return Promise.resolve([
          { userId: "comp-1", roleKey: "comprehensive_director" },
          { userId: "fin-1", roleKey: "finance_director" },
          { userId: "con-1", roleKey: "contract_director" },
          { userId: "chair-1", roleKey: "chairman" },
          { userId: "gm-1", roleKey: "general_manager" }
        ]);
      })
    };

    const batchNodes = batchPaymentApprovalNodes();
    expect(batchNodes.map((node) => node.roleKeys)).toEqual([
      ["material_director"],
      ["comprehensive_director"],
      ["project_manager"],
      ["finance_director"],
      ["chairman", "general_manager"]
    ]);

    const contractPaymentNodes = paymentApprovalNodesForContract("labor_subcontract");
    expect(contractPaymentNodes.map((node) => node.roleKeys)).toEqual([
      ["comprehensive_director"],
      ["project_manager"],
      ["finance_director"],
      ["contract_director"],
      ["deputy_general_manager"],
      ["chairman", "general_manager"]
    ]);

    const materialPaymentNodes = paymentApprovalNodesForContract("material_purchase");
    expect(materialPaymentNodes.map((node) => node.roleKeys)).toEqual([
      ["material_director"],
      ["project_manager"],
      ["finance_director"],
      ["contract_director"],
      ["deputy_general_manager"],
      ["chairman", "general_manager"]
    ]);
    expect(paymentApprovalNodesForContract("equipment_rental").map((node) => node.roleKeys)).toEqual(
      materialPaymentNodes.map((node) => node.roleKeys)
    );
    expect(canPerform("payment.approve", ["material_director"])).toBe(true);
    expect(ACTION_REQUIRED_ROLES["fund_account.principal_return.review"]).not.toContain("deputy_general_manager");

    await expect(
      assertProjectApprovalNodesConfigured(tx as never, "project-1", contractPaymentNodes, "applicant-1")
    ).rejects.toEqual(
      new BadRequestException("副总经理缺少当前有效审批人，请先完成该项目的组织配置")
    );
  });

  it("keeps deputy_general_manager out of settlement approvals", () => {
    expect(ACTION_REQUIRED_ROLES["settlement.approve"]).not.toContain("deputy_general_manager");
    expect(canPerform("settlement.approve", ["deputy_general_manager"])).toBe(false);
  });

  it("supports deputy_general_manager self-review confirmation with Chinese role label", async () => {
    await expect(
      confirmApprovalSelfReview({
        applicantUserId: "deputy-1",
        actorUserId: "deputy-1",
        actorRoleKeys: ["deputy_general_manager"],
        approvedRoleKey: "deputy_general_manager",
        representedUserId: "deputy-1",
        viaAssignment: false,
        selfReviewReason: ""
      })
    ).rejects.toThrow("副总经理审批自己发起的业务时，请填写自审原因");

    const confirmPassword = jest.fn().mockResolvedValue(undefined);
    const result = await confirmApprovalSelfReview({
      applicantUserId: "deputy-1",
      actorUserId: "deputy-1",
      actorRoleKeys: ["deputy_general_manager"],
      approvedRoleKey: "deputy_general_manager",
      representedUserId: "deputy-1",
      viaAssignment: false,
      selfReviewReason: "本人发起并复核确认",
      confirmationPassword: "secret",
      confirmPassword
    });
    expect(confirmPassword).toHaveBeenCalledWith("secret");
    expect(result).toEqual({
      isSelfReview: true,
      metadata: { selfReview: true, selfReviewReason: "本人发起并复核确认" }
    });
  });

  it("grants spot procurement batch payment visibility to deputy_general_manager and chairman while their parallel nodes are active", async () => {
    const nodes = batchPaymentApprovalNodes();
    const client = {
      spotProcurementPayment: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "pay-1",
            procurementId: "proc-1",
            projectId: "proj-1",
            handlerUserId: "handler-1",
            invalidatedByUserId: null,
            status: "approval_pending",
            procurementVersionId: "ver-1",
            payerCompanyEntityId: "co-1",
            payerCompanyNameSnapshot: "测试公司",
            createdAt: new Date("2026-12-06T00:00:00Z")
          }
        ])
      },
      spotProcurement: {
        findMany: jest.fn().mockResolvedValue([
          { id: "proc-1", projectId: "proj-1", applicantUserId: "app-1", handlerUserId: "handler-1" }
        ])
      },
      approvalInstance: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "inst-1",
            businessType: "spot_procurement_payment",
            businessId: "pay-1",
            status: "approval_pending",
            currentNodeIndex: 0,
            frozenNodes: nodes,
            applicantUserId: "handler-1"
          }
        ])
      },
      spotProcurementPaymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      supplierBalanceReservation: { findMany: jest.fn().mockResolvedValue([]) },
      supplierBalanceEntry: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPaymentMethodOption: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementDiscrepancy: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementRefund: { findMany: jest.fn().mockResolvedValue([]) },
      approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) },
      userPosition: {
        findMany: jest.fn(({ where }: { where: { userId: string; projectId: string | null } }) =>
          Promise.resolve(
            where.projectId === null
              ? [{ positionId: `pos-${where.userId}` }]
              : []
          )
        )
      },
      position: {
        findMany: jest.fn(({ where }: { where: { id: { in: string[] } } }) =>
          Promise.resolve(
            where.id.in.map((id) => ({
              id,
              key: id === "pos-deputy-1" ? "deputy_general_manager" : "chairman"
            }))
          )
        )
      },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) }
    };

    const access = new SpotProcurementAccessService(client as never);
    const deputyVisible = await access.accessiblePaymentIds(["pay-1"], "deputy-1", client as never);
    const chairmanVisible = await access.accessiblePaymentIds(["pay-1"], "chairman-1", client as never);
    expect(deputyVisible.has("pay-1")).toBe(true);
    expect(chairmanVisible.has("pay-1")).toBe(true);
  });
});
