import {
  activeApprovalNodeIndexes,
  canReturnToPreviousApprovalNode,
  executionModeOfApprovalRound,
  hasRawVersionedApprovalNodes,
  hasVersionedApprovalNodes,
  isParallelApprovalRound,
  isSerialApprovalRound
} from "./parallel-approval-protocol";
import { ContractApprovalRouteService } from "../contract/contract-approval-route.service";
import { paymentApprovalNodesForContract } from "../payment/payment-request-submission";
import { ordinaryPaymentSerialNodes } from "../payment/ordinary-payment-parallel";
import { buildPaymentPlanApprovalNodeTemplates } from "../payment-plan/payment-plan-approval-nodes";
import {
  batchPaymentApprovalNodes,
  paymentApprovalNodes,
  procurementApprovalNodes
} from "../spot-procurement/spot-procurement-approval-nodes";
import {
  buildSerialTemporaryAdvanceNodes,
  TEMPORARY_ADVANCE_APPROVAL_NODES,
  TEMPORARY_ADVANCE_EXPENSE_CONVERSION_NODES
} from "../temporary-contract-advance/temporary-contract-advance.domain";
import { companyTransferV2Duties } from "../company-transfer/company-transfer.domain";
import { principalReturnDuties } from "../fund-account/fund-principal-return-state";
import { fundReviewNodes } from "../fund-account/fund-account-duty";
import { outboundLoanApprovalDuties } from "../outbound-loan/outbound-loan-policy";
import {
  assertProjectFinancingQuotaApprovalSnapshot,
  PROJECT_FINANCING_QUOTA_PARALLEL_APPROVAL_NODES,
  PROJECT_FINANCING_QUOTA_SERIAL_APPROVAL_NODES
} from "../project/project-financing-quota-approval";
import {
  hasSensitiveLedgerReadRole,
  SENSITIVE_LEDGER_READ_ROLE_KEYS,
  sensitiveBusinessReadAllowedBatch
} from "../auth/sensitive-business-read";
import { computeNavBadgeCounts } from "../me/navigation-badge-counts";
import { IndependentApprovalProgressService } from "./independent-approval-progress.service";

describe("Serial approval overhaul & protocol invariants", () => {
  describe("parallel-approval-protocol dual protocol", () => {
    const serialNodes = [
      { name: "项目经理", mode: "any", roleKeys: ["project_manager"], approvedRoleKeys: [], protocolVersion: 1, executionMode: "serial" },
      { name: "合同部主管", mode: "any", roleKeys: ["contract_director"], approvedRoleKeys: [], protocolVersion: 1, executionMode: "serial" },
      { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"], approvedRoleKeys: [], protocolVersion: 1, executionMode: "serial" }
    ];
    const parallelNodes = [
      { name: "综合部主管", mode: "any", roleKeys: ["comprehensive_director"], approvedRoleKeys: [], protocolVersion: 1, executionMode: "parallel" },
      { name: "财务主管", mode: "any", roleKeys: ["finance_director"], approvedRoleKeys: ["finance_director"], protocolVersion: 1, executionMode: "parallel" },
      { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"], approvedRoleKeys: [], protocolVersion: 1, executionMode: "parallel" }
    ];
    const malformedV2Nodes = [
      { name: "财务主管", mode: "any", roleKeys: ["finance_director"], approvedRoleKeys: [], protocolVersion: 2, executionMode: "serial" }
    ];

    it("distinguishes serial v1, legacy parallel v1, legacy unmarked, and malformed v2", () => {
      expect(isSerialApprovalRound(serialNodes)).toBe(true);
      expect(isParallelApprovalRound(serialNodes)).toBe(false);
      expect(hasRawVersionedApprovalNodes(serialNodes)).toBe(true);
      expect(hasVersionedApprovalNodes(serialNodes)).toBe(false);
      expect(executionModeOfApprovalRound(serialNodes)).toBe("serial");

      expect(isParallelApprovalRound(parallelNodes)).toBe(true);
      expect(isSerialApprovalRound(parallelNodes)).toBe(false);
      expect(hasVersionedApprovalNodes(parallelNodes)).toBe(true);
      expect(executionModeOfApprovalRound(parallelNodes)).toBe("parallel");

      expect(isSerialApprovalRound(malformedV2Nodes)).toBe(false);
      expect(isParallelApprovalRound(malformedV2Nodes)).toBe(false);
      expect(hasVersionedApprovalNodes(malformedV2Nodes)).toBe(true);
    });

    it("resolves activeApprovalNodeIndexes and canReturnToPreviousApprovalNode accurately", () => {
      expect(activeApprovalNodeIndexes(serialNodes, 0)).toEqual([0]);
      expect(activeApprovalNodeIndexes(serialNodes, 1)).toEqual([1]);
      expect(activeApprovalNodeIndexes(parallelNodes, 0)).toEqual([0, 2]);

      // P0 healed single node missing executionMode (like actual_purchase_batch_correction historical rows)
      const healedSingleNode = [{ name: "财务主管", mode: "any", roleKeys: ["finance_director"], approvedRoleKeys: [], protocolVersion: 1 }];
      expect(isSerialApprovalRound(healedSingleNode)).toBe(true);
      expect(activeApprovalNodeIndexes(healedSingleNode, 0)).toEqual([0]);

      expect(canReturnToPreviousApprovalNode(serialNodes, 0, "in_progress")).toBe(false);
      expect(canReturnToPreviousApprovalNode(serialNodes, 1, "in_progress")).toBe(true);
      expect(canReturnToPreviousApprovalNode(serialNodes, 1, "approval_pending")).toBe(true);
      expect(canReturnToPreviousApprovalNode(serialNodes, 1, "approved")).toBe(false);
      expect(canReturnToPreviousApprovalNode(parallelNodes, 1, "in_progress")).toBe(false);
    });
  });

  describe("unified serial route ordering (project_manager first for project-scoped flows)", () => {
    it("orders all contract new-sign & major-change routes with project_manager first", async () => {
      const routeService = new ContractApprovalRouteService();
      const makeTx = () => {
        const $queryRaw = jest.fn()
          .mockResolvedValueOnce([{ id: "proj-1", isActive: true }])
          .mockResolvedValueOnce([{ userId: "u-staff", roleKey: "contract_staff" }])
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce([
            { userId: "u-pm", roleKey: "project_manager" },
            { userId: "u-eng", roleKey: "engineering_director" }
          ])
          .mockResolvedValueOnce([
            { userId: "u-mat", roleKey: "material_director" },
            { userId: "u-comp", roleKey: "comprehensive_director" },
            { userId: "u-cd", roleKey: "contract_director" },
            { userId: "u-fd", roleKey: "finance_director" },
            { userId: "u-dgm", roleKey: "deputy_general_manager" },
            { userId: "u-ch", roleKey: "chairman" },
            { userId: "u-gm", roleKey: "general_manager" }
          ]);
        return { $queryRaw } as never;
      };

      const matRoute = await routeService.freezeNewContractRoute(
        makeTx(),
        { id: "c-1", projectId: "proj-1", contractTypeKey: "material_purchase" },
        "u-staff",
        "serial"
      );
      expect(matRoute.map(n => n.roleKeys)).toEqual([
        ["project_manager"],
        ["material_director"],
        ["contract_director"],
        ["finance_director"],
        ["deputy_general_manager"],
        ["chairman", "general_manager"]
      ]);
      expect(isSerialApprovalRound(matRoute)).toBe(true);

      const laborRoute = await routeService.freezeNewContractRoute(
        makeTx(),
        { id: "c-2", projectId: "proj-1", contractTypeKey: "labor_subcontract" },
        "u-staff",
        "serial"
      );
      expect(laborRoute.map(n => n.roleKeys)).toEqual([
        ["project_manager"],
        ["engineering_director"],
        ["contract_director"],
        ["finance_director"],
        ["deputy_general_manager"],
        ["chairman", "general_manager"]
      ]);

      const changeRoute = await routeService.freezeContractChangeRoute(
        makeTx(),
        { id: "c-3", projectId: "proj-1", contractTypeKey: "material_purchase" },
        "u-staff"
      );
      expect(changeRoute.map(n => n.roleKeys)).toEqual([
        ["project_manager"],
        ["contract_director"],
        ["finance_director"],
        ["deputy_general_manager"],
        ["chairman", "general_manager"]
      ]);
    });

    it("fixes contract payment finance/contract inversion and starts with project_manager", () => {
      const matNodes = ordinaryPaymentSerialNodes(
        paymentApprovalNodesForContract("material_purchase").map(n => ({ ...n }))
      );
      expect(matNodes.map(n => n.roleKeys)).toEqual([
        ["project_manager"],
        ["material_director"],
        ["contract_director"],
        ["finance_director"],
        ["deputy_general_manager"],
        ["chairman", "general_manager"]
      ]);
      expect(isSerialApprovalRound(matNodes)).toBe(true);

      const genNodes = ordinaryPaymentSerialNodes(
        paymentApprovalNodesForContract("labor_subcontract").map(n => ({ ...n }))
      );
      expect(genNodes.map(n => n.roleKeys)).toEqual([
        ["project_manager"],
        ["comprehensive_director"],
        ["contract_director"],
        ["finance_director"],
        ["deputy_general_manager"],
        ["chairman", "general_manager"]
      ]);
    });

    it("orders payment plan templates with project_manager first", () => {
      const mixed = buildPaymentPlanApprovalNodeTemplates(["material_purchase", "labor_subcontract"]);
      expect(mixed.map(n => n.roleKeys)).toEqual([
        ["project_manager"],
        ["material_director"],
        ["comprehensive_director"],
        ["contract_director"],
        ["finance_director"],
        ["deputy_general_manager"],
        ["chairman", "general_manager"]
      ]);
    });

    it("unifies spot procurement application & payment routes as serial with project_manager first", () => {
      const appNodes = procurementApprovalNodes(["material_staff"]);
      expect(appNodes.map(n => n.roleKeys)).toEqual([["project_manager"], ["material_director"]]);
      expect(isSerialApprovalRound(appNodes)).toBe(true);

      const payV1 = paymentApprovalNodes();
      const payV2 = batchPaymentApprovalNodes();
      expect(payV1).toEqual(payV2);
      expect(payV1.map(n => n.roleKeys)).toEqual([
        ["project_manager"],
        ["material_director"],
        ["comprehensive_director"],
        ["finance_director"],
        ["chairman", "general_manager"]
      ]);
      expect(isSerialApprovalRound(payV1)).toBe(true);
    });

    it("emits serial nodes for temporary advance, company transfer, principal return, outbound loan, fund review, financing quota", () => {
      const adv = buildSerialTemporaryAdvanceNodes(TEMPORARY_ADVANCE_APPROVAL_NODES);
      expect(adv.map(n => n.roleKeys)).toEqual([
        ["project_manager"],
        ["contract_director"],
        ["finance_director"],
        ["chairman", "general_manager"]
      ]);
      expect(isSerialApprovalRound(adv)).toBe(true);

      const conv = buildSerialTemporaryAdvanceNodes(TEMPORARY_ADVANCE_EXPENSE_CONVERSION_NODES);
      expect(conv.map(n => n.roleKeys)).toEqual([["finance_director"], ["chairman", "general_manager"]]);
      expect(isSerialApprovalRound(conv)).toBe(true);

      const transfer = companyTransferV2Duties();
      expect(transfer.map(n => n.roleKeys)).toEqual([["finance_director"], ["chairman", "general_manager"]]);
      expect(isSerialApprovalRound(transfer)).toBe(true);

      const prWithProject = principalReturnDuties("proj-1");
      expect(prWithProject.map(n => n.roleKeys)).toEqual([
        ["project_manager"],
        ["comprehensive_director"],
        ["finance_director"],
        ["general_manager", "chairman"]
      ]);
      expect(isSerialApprovalRound(prWithProject)).toBe(true);
      expect(principalReturnDuties(null).map(n => n.roleKeys)).toEqual([
        ["comprehensive_director"],
        ["finance_director"],
        ["general_manager", "chairman"]
      ]);

      const loanWithProject = outboundLoanApprovalDuties("proj-1");
      expect(loanWithProject.map(n => n.roleKeys)).toEqual([
        ["project_manager"],
        ["comprehensive_director"],
        ["finance_director"],
        ["general_manager", "chairman"]
      ]);
      expect(isSerialApprovalRound(loanWithProject)).toBe(true);

      expect(isSerialApprovalRound(fundReviewNodes())).toBe(true);

      // Project financing quota accepts both legacy parallel and new serial snapshots
      const baseSnap = {
        id: "inst-1",
        businessId: "q-1",
        applicantUserId: "u-1",
        status: "in_progress",
        currentNodeIndex: 0,
        createdAt: new Date(),
        updatedAt: new Date()
      };
      expect(
        assertProjectFinancingQuotaApprovalSnapshot(
          { ...baseSnap, frozenNodes: PROJECT_FINANCING_QUOTA_PARALLEL_APPROVAL_NODES },
          "u-1",
          "approval_pending"
        )
      ).toHaveLength(2);
      expect(
        assertProjectFinancingQuotaApprovalSnapshot(
          { ...baseSnap, frozenNodes: PROJECT_FINANCING_QUOTA_SERIAL_APPROVAL_NODES },
          "u-1",
          "approval_pending"
        )
      ).toHaveLength(2);
    });
  });

  describe("visibility, badges, and independent progress sources", () => {
    it("keeps material_director out of global sensitive ledger read roles while granting frozen-node full-chain read and supporting project_fund_plan", async () => {
      expect(SENSITIVE_LEDGER_READ_ROLE_KEYS).not.toContain("material_director");
      expect(hasSensitiveLedgerReadRole("payment_request", ["material_director"])).toBe(false);
      expect(hasSensitiveLedgerReadRole("project_fund_plan", ["finance_director"])).toBe(true);

      const tx = {
        $queryRaw: jest.fn().mockResolvedValue([{ businessId: "pay-material-1" }])
      };
      const allowed = await sensitiveBusinessReadAllowedBatch(
        tx as never,
        "payment_request",
        "u-material-dir",
        [
          { businessId: "pay-material-1", roleKeys: ["material_director"], preparedByUserId: "u-other" },
          { businessId: "pay-unrelated-2", roleKeys: ["material_director"], preparedByUserId: "u-other" }
        ]
      );
      expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
      const sqlArg = tx.$queryRaw.mock.calls[0]?.[0];
      expect(sqlArg?.values).toContain("material_director");
      expect(allowed.has("pay-material-1")).toBe(true);
      expect(allowed.has("pay-unrelated-2")).toBe(false);
    });

    it("returns strictly mutually exclusive /审批中心 and /首页 badge counts with zero business menu badges", () => {
      const counts = computeNavBadgeCounts(
        [
          { businessType: "contract_version", actionGroup: "approval" },
          { businessType: "takeover_review", actionGroup: "review" },
          { businessType: "takeover_review", actionGroup: "supplement" },
          { businessType: "payment_request", actionGroup: "payment" }
        ] as never,
        [
          { businessType: "contract_version", actionGroup: "approval" },
          { businessType: "takeover_review", actionGroup: "review" }
        ] as never
      );
      expect(counts).toEqual({
        "/审批中心": 2,
        "/首页": 2
      });
    });

    it("projects 3-step takeover_review progress including pending_cashier and pending_finance_review", async () => {
      const takeoverRow = {
        id: "tk-1",
        contractId: "c-1",
        contractVersionId: "cv-1",
        takeoverStatus: "pending_finance_review",
        projectId: "proj-1",
        createdByUserId: "u-contract",
        createdAt: new Date("2026-12-23T01:00:00Z"),
        updatedAt: new Date("2026-12-23T02:00:00Z"),
        cashierFilledByUserId: "u-cashier",
        cashierFilledAt: new Date("2026-12-23T01:30:00Z"),
        cashierNote: "已核对流水",
        historicalBalanceConfirmedByUserId: null,
        historicalBalanceConfirmedAt: null,
        reviewedByUserId: null,
        reviewedAt: null,
        reviewComment: null
      };
      const fakePrisma = {
        contractTakeover: {
          findMany: jest.fn().mockResolvedValue([takeoverRow]),
          findUnique: jest.fn().mockResolvedValue(takeoverRow)
        },
        contract: {
          findMany: jest.fn().mockResolvedValue([{ id: "c-1", code: "HT-TK-001", name: "老项目钢材合同", counterparty: "某某建材" }]),
          findUnique: jest.fn().mockResolvedValue({ id: "c-1", code: "HT-TK-001", name: "老项目钢材合同", counterparty: "某某建材" })
        },
        contractVersion: {
          findMany: jest.fn().mockResolvedValue([{ id: "cv-1", amountCents: 100_000n }]),
          findUnique: jest.fn().mockResolvedValue({ id: "cv-1", amountCents: 100_000n })
        },
        auditLog: {
          findMany: jest.fn().mockResolvedValue([])
        },
        project: {
          findMany: jest.fn().mockResolvedValue([{ id: "proj-1", name: "一号项目" }]),
          findUnique: jest.fn().mockResolvedValue({ id: "proj-1", name: "一号项目" })
        },
        user: {
          findMany: jest.fn().mockResolvedValue([
            { id: "u-contract", name: "合同员", isActive: true },
            { id: "u-cashier", name: "出纳", isActive: true },
            { id: "u-fin", name: "财务主管", isActive: true },
            { id: "u-cd", name: "合同主管", isActive: true }
          ])
        },
        position: {
          findMany: jest.fn().mockResolvedValue([
            { id: "p-cashier", key: "finance_staff" },
            { id: "p-fin", key: "finance_director" },
            { id: "p-cd", key: "contract_director" }
          ])
        },
        userPosition: {
          findMany: jest.fn().mockResolvedValue([
            { userId: "u-cashier", positionId: "p-cashier", projectId: null },
            { userId: "u-fin", positionId: "p-fin", projectId: null },
            { userId: "u-cd", positionId: "p-cd", projectId: null }
          ])
        },
        projectMember: {
          findMany: jest.fn().mockResolvedValue([])
        }
      };

      const fakeSms = { available: () => false } as never;
      const service = new IndependentApprovalProgressService(fakePrisma as never, fakeSms);
      const result = await service.list("u-cd", undefined, "takeover_review", "tk-1");
      expect(result.items).toHaveLength(1);
      const flow = result.items[0]!;
      expect(flow.executionMode).toBe("serial");
      expect(flow.canReturnToPrevious).toBe(false);
      expect(flow.currentHandlerNames).toEqual(["财务主管"]);
      expect(flow.nodes.map(n => [n.name, n.status])).toEqual([
        ["出纳填期初已付", "已通过"],
        ["财务主管复核", "处理中"],
        ["合同部主管复核并归档", "未开始"]
      ]);
      expect(flow.nodes[0]?.signatures).toHaveLength(1);
      expect(flow.nodes[0]?.signatures?.[0]?.name).toBe("出纳");
    });
  });
});
