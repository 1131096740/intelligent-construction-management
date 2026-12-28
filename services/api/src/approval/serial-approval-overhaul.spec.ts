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

  describe("PR1 P0 状态机止血与串联退回通知回归", () => {
    it("invalidateIndependentApproval 可作废处于 in_progress 的两步复核证据实例，避免阻塞离职", async () => {
      const { invalidateIndependentApproval } = await import("./independent-approval-evidence");
      const update = jest.fn().mockResolvedValue({});
      const createLog = jest.fn().mockResolvedValue({});
      const tx = {
        approvalInstance: {
          findFirst: jest.fn().mockResolvedValue({
            id: "ev-in-progress-1",
            status: "in_progress"
          }),
          update
        },
        approvalActionLog: { create: createLog }
      };

      await invalidateIndependentApproval(tx as never, {
        businessType: "contract_tax_fact_revision",
        businessId: "rev-1",
        actorUserId: "u-cd",
        reason: "合同主管二审退回",
        invalidatedAt: new Date("2026-12-28T10:00:00.000Z")
      });

      expect(update).toHaveBeenCalledWith({
        where: { id: "ev-in-progress-1" },
        data: { status: "terminated" }
      });
      expect(createLog).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            approvalInstanceId: "ev-in-progress-1",
            action: "void"
          })
        })
      );
    });

    it("approvalRoundReturnEpoch 与 dutyNodeDedupKey 在初审保持原 ID、退回上一节点后生成新确定性 ID", async () => {
      const { approvalRoundReturnEpoch, auditDutyNoticeId, dutyNodeDedupKey } = await import(
        "./audit-duty-notification-delivery"
      );
      const count = jest.fn().mockResolvedValueOnce(0).mockResolvedValueOnce(1);
      const tx = { approvalActionLog: { count } };

      const epoch0 = await approvalRoundReturnEpoch(tx as never, "round-1");
      const epoch1 = await approvalRoundReturnEpoch(tx as never, "round-1");
      expect(epoch0).toBe(0);
      expect(epoch1).toBe(1);

      expect(dutyNodeDedupKey(0, epoch0)).toBe("0");
      expect(dutyNodeDedupKey(0, epoch1)).toBe("0:r1");
      expect(auditDutyNoticeId("k", "round-1", dutyNodeDedupKey(0, epoch0), "u-pm")).toBe(
        auditDutyNoticeId("k", "round-1", "0", "u-pm")
      );
      expect(auditDutyNoticeId("k", "round-1", dutyNodeDedupKey(0, epoch1), "u-pm")).not.toBe(
        auditDutyNoticeId("k", "round-1", "0", "u-pm")
      );
    });

    it("V1 综合采购 review 绝不将 return_to_previous / return_to_applicant 静默当成通过", async () => {
      const { GeneralProcurementService } = await import(
        "../general-procurement/general-procurement.service"
      );
      const { BadRequestException } = await import("@nestjs/common");
      const updateProc = jest.fn().mockResolvedValue({ id: "gp-1", status: "returned", revision: 2 });
      const updateInst = jest.fn().mockResolvedValue({});
      const createLog = jest.fn().mockResolvedValue({});
      const gpRow = {
        id: "gp-1",
        status: "approval_pending",
        revision: 1,
        approvalInstanceId: "inst-gp-1",
        applicantUserId: "u-app",
        projectId: "proj-1",
        companyEntityId: "co-1",
        companyNameSnapshot: "云南署舜建筑有限公司",
        requestedAmountCents: 10_000n,
        requestProtocolVersion: 1
      };
      const tx = {
        $queryRaw: jest.fn().mockResolvedValue([gpRow]),
        approvalInstance: {
          findUnique: jest.fn().mockResolvedValue({
            id: "inst-gp-1",
            status: "in_progress",
            currentNodeIndex: 0,
            frozenNodes: [
              {
                name: "综合部主管",
                mode: "any",
                roleKeys: ["comprehensive_director"],
                candidateUserIds: ["u-comp"]
              }
            ]
          }),
          update: updateInst
        },
        approvalActionLog: { create: createLog },
        generalProcurement: {
          findUnique: jest.fn().mockResolvedValue(gpRow),
          update: updateProc
        },
        user: {
          findUnique: jest.fn().mockResolvedValue({
            id: "u-comp",
            name: "综合主管",
            isActive: true
          })
        },
        userPosition: {
          findMany: jest.fn().mockResolvedValue([
            { projectId: null, position: { key: "comprehensive_director" } }
          ])
        },
        projectMember: { findMany: jest.fn().mockResolvedValue([]) }
      };
      const prisma = {
        generalProcurement: {
          findUnique: jest.fn().mockResolvedValue({ id: "gp-1", requestProtocolVersion: 1 })
        },
        $transaction: jest.fn((fn: (client: typeof tx) => Promise<unknown>) => fn(tx))
      };
      const visibility = {
        effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(new Map()),
        effectiveRoleScopesInTransaction: jest.fn().mockResolvedValue({
          globalRoleKeys: ["comprehensive_director"],
          projectRoleKeys: []
        })
      };
      const service = new GeneralProcurementService(
        prisma as never,
        visibility as never,
        {} as never,
        { record: jest.fn().mockResolvedValue(undefined) } as never,
        { confirmPassword: jest.fn().mockResolvedValue(undefined) } as never,
        {} as never,
        {} as never
      );

      await expect(
        service.review("gp-1", "u-comp", {
          revision: 1,
          decision: "return_to_previous",
          comment: "请重核"
        })
      ).rejects.toThrow(BadRequestException);
      expect(updateInst).not.toHaveBeenCalled();

      const returned = await service.review("gp-1", "u-comp", {
        revision: 1,
        decision: "return_to_applicant",
        comment: "金额说明不清晰"
      });
      expect(returned).toMatchObject({ status: "returned" });
      expect(updateInst).toHaveBeenCalledWith({
        where: { id: "inst-gp-1" },
        data: { status: "returned" }
      });
      expect(createLog).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ action: "return_to_applicant" })
        })
      );
    });

    it("5 个独立通知服务对 returnEpoch=1 的退回上一节点待办均通过原始性校验，不会被误判 cancelled", async () => {
      const { createHash } = await import("node:crypto");
      const { auditDutyNoticeId, dutyNodeDedupKey } = await import("./audit-duty-notification-delivery");
      const { GeneralProcurementRequestNotificationService } = await import(
        "../general-procurement/general-procurement-request-notification.service"
      );
      const { SpotProcurementApprovalNotificationService } = await import(
        "../spot-procurement/spot-procurement-approval-notification.service"
      );
      const { ContractDutyNotificationService } = await import(
        "../contract/contract-duty-notification.service"
      );
      const { CompanyTransferNotificationService } = await import(
        "../company-transfer/company-transfer-notification.service"
      );

      const gpKind = "general_request_duty_notification_v2";
      const gpId = createHash("sha256")
        .update(JSON.stringify([gpKind, "round-gp", "approval", 0, "u-pm", "r1"]))
        .digest("hex");
      const gpService = new GeneralProcurementRequestNotificationService({} as never, { available: () => true } as never, {} as never);
      expect(
        (gpService as unknown as { isOriginal: (intent: unknown) => boolean }).isOriginal({
          id: gpId,
          approvalInstanceId: "round-gp",
          action: "system_notification",
          metadata: {
            kind: gpKind,
            event: "queued",
            stage: "approval",
            nodeIndex: 0,
            recipientId: "u-pm",
            returnEpoch: 1
          }
        })
      ).toBe(true);

      const spotKind = "spot_parallel_duty_notification_v1";
      const spotId = createHash("sha256")
        .update(JSON.stringify([spotKind, "round-sp", "0:r1", "u-pm"]))
        .digest("hex");
      const spotService = new SpotProcurementApprovalNotificationService({} as never, { available: () => true } as never);
      expect(
        (spotService as unknown as { isOriginal: (intent: unknown) => boolean }).isOriginal({
          id: spotId,
          approvalInstanceId: "round-sp",
          action: "system_notification",
          metadata: {
            kind: spotKind,
            event: "queued",
            nodeIndex: 0,
            recipientId: "u-pm",
            returnEpoch: 1
          }
        })
      ).toBe(true);

      const contractKind = "contract_v2_inside_duty_notification";
      const contractOriginId = createHash("sha256")
        .update(JSON.stringify([contractKind, "round-ct", "approval", 0, "u-pm", "r1"]))
        .digest("hex");
      const contractRetryId = createHash("sha256")
        .update(JSON.stringify([contractKind, contractOriginId, "retry"]))
        .digest("hex");
      const contractService = new ContractDutyNotificationService({} as never, { available: () => true } as never);
      const baseMeta = {
        kind: contractKind,
        event: "queued",
        stage: "approval",
        nodeIndex: 0,
        recipientId: "u-pm",
        contractVersionId: "ver-1",
        sealTaskId: null,
        dutyName: "项目经理",
        businessCode: "HT-1",
        returnEpoch: 1
      };
      expect(
        (contractService as unknown as { matchesRetry: (c: unknown, o: unknown, p: string) => boolean }).matchesRetry(
          {
            id: contractRetryId,
            businessType: contractKind,
            businessId: "round-ct",
            actorUserId: "u-app",
            action: "queued",
            metadata: { ...baseMeta, originalId: contractOriginId, retryOf: contractOriginId }
          },
          {
            id: contractOriginId,
            businessType: contractKind,
            businessId: "round-ct",
            actorUserId: "u-app",
            action: "queued",
            metadata: baseMeta
          },
          contractOriginId
        )
      ).toBe(true);

      const ctKind = "company_transfer_final_review_duty_notification";
      const ctOriginId = auditDutyNoticeId(ctKind, "round-tr", dutyNodeDedupKey(0, 1), "u-fin");
      const ctService = new CompanyTransferNotificationService(
        {} as never,
        { available: () => true } as never,
        {} as never
      );
      const currentTargetSpy = jest
        .spyOn(ctService as unknown as { currentTarget: (...args: unknown[]) => Promise<unknown> }, "currentTarget")
        .mockResolvedValue({ phone: "13800000001" });
      await expect(
        (ctService as unknown as { dispatchTarget: (tx: unknown, row: unknown) => Promise<unknown> }).dispatchTarget(
          {},
          {
            id: ctOriginId,
            action: "queued",
            businessType: ctKind,
            businessId: "tr-1",
            metadata: { roundId: "round-tr", nodeIndex: 0, recipientId: "u-fin", returnEpoch: 1 }
          }
        )
      ).resolves.toEqual({ phone: "13800000001" });
      currentTargetSpy.mockRestore();

      const { FundPrincipalReturnNotificationService } = await import(
        "../fund-account/fund-principal-return-notification.service"
      );
      const prKind = "principal_return_duty_notification";
      const prOriginId = auditDutyNoticeId(prKind, "round-pr", "review", dutyNodeDedupKey(0, 1), "u-pm");
      const prService = new FundPrincipalReturnNotificationService(
        {} as never,
        { available: () => true } as never
      );
      const prCurrentDutySpy = jest
        .spyOn(prService as unknown as { currentDuty: (...args: unknown[]) => Promise<string | null> }, "currentDuty")
        .mockResolvedValue("项目经理");
      const prTx = {
        registeredPrincipalReturnApplication: {
          findUnique: jest.fn().mockResolvedValue({
            id: "pr-1",
            approvalInstanceId: "round-pr"
          })
        },
        approvalInstance: {
          findUnique: jest.fn().mockResolvedValue({
            id: "round-pr",
            businessId: "pr-1",
            businessType: "registered_principal_return"
          })
        }
      };
      await expect(
        (prService as unknown as { readCurrentDuty: (tx: unknown, intent: unknown) => Promise<unknown> }).readCurrentDuty(
          prTx,
          {
            id: prOriginId,
            action: "queued",
            businessType: prKind,
            businessId: "pr-1",
            metadata: {
              roundId: "round-pr",
              recipientId: "u-pm",
              kind: "review",
              nodeIndex: 0,
              returnEpoch: 1
            }
          }
        )
      ).resolves.toMatchObject({ recipientId: "u-pm", dutyName: "项目经理" });
      prCurrentDutySpy.mockRestore();
    });
  });
});
