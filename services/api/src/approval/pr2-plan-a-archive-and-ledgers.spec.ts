import { Prisma } from "@prisma/client";
import { ApprovalFormService, normalizeApprovalFormListFilters } from "./approval-form.service";
import { FileService } from "../file/file.service";
import { PaymentPlanService } from "../payment-plan/payment-plan.service";
import { ExternalContractApplicationService } from "../external-contract-application/external-contract-application.service";
import { ContractSimpleTakeoverService } from "../contract-takeover/contract-simple-takeover.service";

describe("PR2 Plan A: FileService downstream access, contract_work_completion archive, and ledger upcoming-turn wiring", () => {
  it("FileService.canViewApprovalFlow allows downstream approver on node 2 while blocking unrelated employee & super_admin", async () => {
    const globalRoleByUser: Record<string, string[]> = {
      "u-fin": ["finance_director"],
      "u-sa": ["super_admin"]
    };
    const tx = {
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "inst-pay-1",
          businessType: "payment_request",
          businessId: "pay-1",
          status: "in_progress",
          currentNodeIndex: 0,
          applicantUserId: "u-applicant",
          frozenNodes: [
            { name: "项目经理", mode: "any", roleKeys: ["project_manager"], candidateUserIdsByRole: { project_manager: ["u-pm"] } },
            { name: "合同部主管", mode: "any", roleKeys: ["contract_director"], candidateUserIdsByRole: { contract_director: ["u-cd"] } },
            { name: "财务主管", mode: "any", roleKeys: ["finance_director"], candidateUserIdsByRole: { finance_director: ["u-fin", "u-revoked-fin"] } }
          ]
        })
      },
      approvalActionLog: { findFirst: jest.fn().mockResolvedValue(null) },
      approvalDelegation: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: { findUnique: jest.fn().mockResolvedValue({ id: "pay-1", projectId: "proj-1" }) },
      user: {
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) => ({ id: where.id, isActive: true }))
      },
      userPosition: {
        findMany: jest.fn(async ({ where }: { where: { userId: string; projectId: string | null } }) =>
          where.projectId === null
            ? (globalRoleByUser[where.userId] ?? []).map((role) => ({ positionId: `pos-${role}` }))
            : []
        )
      },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      position: {
        findMany: jest.fn(async ({ where }: { where?: { id?: { in?: string[] } } }) =>
          (where?.id?.in ?? []).map((id) => ({ id, key: id.replace(/^pos-/, "") }))
        )
      }
    };
    const prisma = {
      $transaction: jest.fn(async (cb: (client: unknown) => Promise<unknown>) => cb(tx))
    };
    const fileService = new FileService(prisma as never, {} as never, {} as never);

    // 节点 2（现役财务主管 u-fin）在当前节点为 0 时直接通过下游待办校验放行（无需落入台账兜底）
    expect(await fileService.canViewApprovalFlow("payment_request", "pay-1", "u-fin")).toBe(true);
    expect(tx.paymentRequest.findUnique).toHaveBeenCalledTimes(1);
    // 已卸任财务主管（仍在 frozenNodes 候选人中但已无岗位）被 PR 3b 治理节点边界拦截
    expect(await fileService.canViewApprovalFlow("payment_request", "pay-1", "u-revoked-fin")).toBe(false);
    // 无关员工与 super_admin 仍被拒绝
    expect(await fileService.canViewApprovalFlow("payment_request", "pay-1", "u-employee")).toBe(false);
    expect(await fileService.canViewApprovalFlow("payment_request", "pay-1", "u-sa")).toBe(false);
  });

  it("registers contract_work_completion in ApprovalFormService and FileService for 审批归档", async () => {
    // 1. docType filter accepts both businessType key and Chinese title
    expect(normalizeApprovalFormListFilters({ docType: "contract_work_completion" })).toMatchObject({
      businessTypes: ["contract_work_completion"]
    });
    expect(normalizeApprovalFormListFilters({ docType: "履约确认审批单" })).toMatchObject({
      businessTypes: ["contract_work_completion"]
    });

    // 2. loadExtraApprovalFacts resolves contract_work_completion cleanly
    const prisma = {
      contractWorkCompletion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "cwc-1",
          contractVersionId: "cv-1",
          work: "完成主体三层施工",
          amountYuan: new Prisma.Decimal("88000.00"),
          status: "effective",
          createdByUserId: "u-creator"
        })
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "cv-1",
          contractId: "c-1",
          signingSubjectType: "our_company",
          companyEntityNameSnapshot: "甲建筑公司"
        })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "c-1",
          projectId: "proj-1",
          code: "HT-CWC-001",
          name: "劳务直付合同",
          counterparty: "班组乙",
          companyEntityName: "甲建筑公司",
          ownerUserId: "u-creator"
        })
      },
      project: { findUnique: jest.fn().mockResolvedValue({ name: "一号工程" }) },
      user: { findUnique: jest.fn().mockResolvedValue({ name: "经办人甲" }) }
    };
    const formService = new ApprovalFormService(prisma as never);
    const loadExtra = (
      formService as unknown as {
        loadExtraApprovalFacts(client: unknown, type: string, id: string): Promise<{
          title: string;
          code: string;
          projectId: string | null;
          summary: Array<{ label: string; value: string }>;
        } | null>;
      }
    ).loadExtraApprovalFacts.bind(formService);

    const facts = await loadExtra(prisma, "contract_work_completion", "cwc-1");
    expect(facts).toMatchObject({
      title: "履约确认审批单",
      code: "HT-CWC-001",
      projectId: "proj-1"
    });
    expect(facts?.summary).toEqual(
      expect.arrayContaining([
        { label: "所属项目", value: "一号工程" },
        { label: "确认事由", value: "完成主体三层施工" },
        { label: "申请金额", value: "88000 元" }
      ])
    );

    // 3. FileService recognizes contract_work_completion for approval form download access
    const tx = {
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "inst-cwc-1",
          businessType: "contract_work_completion",
          businessId: "cwc-1",
          status: "approved",
          applicantUserId: "u-creator",
          frozenNodes: []
        })
      },
      approvalActionLog: { findFirst: jest.fn().mockResolvedValue(null) },
      contractWorkCompletion: prisma.contractWorkCompletion,
      contractVersion: prisma.contractVersion,
      contract: prisma.contract
    };
    const fileService = new FileService(
      { $transaction: jest.fn(async (cb: (client: unknown) => Promise<unknown>) => cb(tx)) } as never,
      {} as never,
      {} as never
    );
    await expect(
      fileService.assertCanDownloadApprovalFormByBusiness("contract_work_completion", "cwc-1", "u-creator")
    ).resolves.toBeUndefined();
  });

  it("wires myApprovalTurnState / nodesAheadCount / myUpcomingNodeName into PaymentPlanService.list, ExternalContractApplicationService.list, and ContractSimpleTakeoverService.list", async () => {
    const now = new Date("2026-12-27T00:00:00Z");

    // 1. PaymentPlanService.list
    const planPrisma = {
      paymentPlan: {
        count: jest.fn().mockResolvedValue(1),
        findMany: jest.fn().mockResolvedValue([
          {
            id: "plan-1",
            code: "ZJ-001",
            projectId: "proj-1",
            title: "周付款计划",
            periodType: "weekly",
            periodStartDate: "2026-12-21",
            periodEndDate: "2026-12-27",
            status: "in_approval",
            ourCompanyTotalCents: 100000n,
            affiliateTotalCents: 0n,
            itemCount: 2,
            submissionCount: 1,
            createdByUserId: "u-applicant",
            submittedByUserId: "u-applicant",
            submittedAt: now,
            approvedAt: null,
            createdAt: now,
            updatedAt: now,
            project: { name: "示范项目" }
          }
        ])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "u-applicant", name: "申请人", isActive: true },
          { id: "u-pm", name: "项目经理", isActive: true },
          { id: "u-fin", name: "财务主管", isActive: true }
        ])
      },
      approvalInstance: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "inst-plan-1",
            businessId: "plan-1",
            status: "in_progress",
            currentNodeIndex: 0,
            frozenNodes: [
              { protocolVersion: 1, executionMode: "serial", name: "项目经理审批", mode: "any", roleKeys: ["project_manager"], candidateUserIdsByRole: { project_manager: ["u-pm"] }, approvedRoleKeys: [] },
              { protocolVersion: 1, executionMode: "serial", name: "财务主管审批", mode: "any", roleKeys: ["finance_director"], candidateUserIdsByRole: { finance_director: ["u-fin"] }, approvedRoleKeys: [] }
            ]
          }
        ])
      }
    };
    const planService = new PaymentPlanService(planPrisma as never, {} as never, {} as never, {} as never, {} as never, {} as never);
    const planList = await planService.list({}, ["proj-1"], "u-fin");
    expect(planList.items[0]).toMatchObject({
      currentHandlerNames: ["项目经理"],
      myApprovalTurnState: "upcoming",
      nodesAheadCount: 1,
      myUpcomingNodeName: "财务主管审批"
    });

    // 2. ExternalContractApplicationService.list
    const extPrisma = {
      externalContractApplication: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "ext-1",
            applicationCode: "BW-001",
            paperContractNumber: null,
            applicationType: "outside",
            projectId: "proj-1",
            contractTypeKey: "material_purchase",
            contractName: "表外砂石合同",
            affiliateNameSnapshot: "施工企业甲",
            counterpartyName: "砂石厂乙",
            amountNature: "fixed",
            amountCents: 500000n,
            taxRateBps: 1300,
            status: "in_approval",
            applicantUserId: "u-applicant",
            approvalInstanceId: "inst-ext-1",
            submittedAt: now,
            approvedAt: null,
            sealConfirmedAt: null,
            signedAt: null,
            archiveConfirmedAt: null,
            materializedAffiliateFactId: null,
            materializedAffiliateCompanyContractId: null,
            files: [],
            createdAt: now,
            updatedAt: now
          }
        ])
      },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "proj-1", name: "示范项目", code: "XM-1" }]) },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "u-applicant", name: "申请人", isActive: true },
          { id: "u-pm", name: "项目经理", isActive: true },
          { id: "u-fin", name: "财务主管", isActive: true }
        ])
      },
      approvalInstance: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "inst-ext-1",
            businessId: "ext-1",
            status: "in_progress",
            currentNodeIndex: 0,
            frozenNodes: [
              { protocolVersion: 1, executionMode: "serial", name: "项目经理审批", mode: "any", roleKeys: ["project_manager"], candidateUserIdsByRole: { project_manager: ["u-pm"] }, approvedRoleKeys: [] },
              { protocolVersion: 1, executionMode: "serial", name: "合同部主管审批", mode: "any", roleKeys: ["contract_director"], candidateUserIdsByRole: { contract_director: ["u-cd"] }, approvedRoleKeys: [] },
              { protocolVersion: 1, executionMode: "serial", name: "财务主管审批", mode: "any", roleKeys: ["finance_director"], candidateUserIdsByRole: { finance_director: ["u-fin"] }, approvedRoleKeys: [] }
            ]
          }
        ])
      }
    };
    const extVisibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"]),
      effectiveRoleKeysByProject: jest.fn().mockResolvedValue(new Map([["proj-1", ["finance_director"]]]))
    };
    const extService = new ExternalContractApplicationService(
      extPrisma as never,
      {} as never,
      {} as never,
      {} as never,
      extVisibility as never
    );
    const extList = await extService.list("u-fin");
    expect(extList.items[0]).toMatchObject({
      currentHandlerNames: ["项目经理"],
      myApprovalTurnState: "upcoming",
      nodesAheadCount: 2,
      myUpcomingNodeName: "财务主管审批"
    });

    // 3. ContractSimpleTakeoverService.list (3-step takeover_review upcoming turn)
    const tkPrisma = {
      contractTakeover: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "tk-1",
            contractId: "c-1",
            contractVersionId: "cv-1",
            projectId: "proj-1",
            takeoverStatus: "pending_cashier",
            historicalSettledCents: 0n,
            historicalPaidCents: 0n,
            historicalInvoicedCents: 0n,
            createdByUserId: "u-applicant",
            cashierFilledByUserId: null,
            cashierFilledAt: null,
            cashierNote: null,
            historicalBalanceConfirmedByUserId: null,
            historicalBalanceConfirmedAt: null,
            financeReviewNote: null,
            reviewComment: null,
            abandonReason: null,
            abandonedAt: null,
            activatedAt: null,
            confirmedAt: null,
            createdAt: now,
            updatedAt: now
          }
        ])
      },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "proj-1", name: "示范项目" }]) },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "c-1",
            code: "HT-OLD-1",
            temporaryCode: null,
            name: "历史老合同",
            contractTypeKey: "material_purchase",
            counterparty: "供应商甲",
            companyEntityName: "我方公司"
          }
        ])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "cv-1",
            amountLimitType: "fixed",
            amountYuan: new Prisma.Decimal("100000"),
            amountCents: 10000000n,
            companyEntityNameSnapshot: "我方公司",
            affiliateNameSnapshot: null,
            draftData: { simpleTakeover: { entry: "simple_takeover", signedScanIds: [] } }
          }
        ])
      },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-cashier", key: "finance_staff" }]) },
      userPosition: { findMany: jest.fn().mockResolvedValue([{ userId: "u-cashier", positionId: "pos-cashier", projectId: null }]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      user: {
        findUnique: jest.fn().mockResolvedValue({ id: "u-cd", isActive: true }),
        findMany: jest.fn().mockResolvedValue([
          { id: "u-applicant", name: "合同员", isActive: true },
          { id: "u-cashier", name: "陈出纳", isActive: true }
        ])
      },
      contractTakeoverCorrection: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const tkVisibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"]),
      effectiveRoleKeys: jest.fn().mockResolvedValue(["contract_director"])
    };
    const tkService = new ContractSimpleTakeoverService(
      tkPrisma as never,
      tkVisibility as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never
    );
    const tkList = await tkService.list("u-cd");
    expect(tkList[0]).toMatchObject({
      currentHandlerNames: ["陈出纳"],
      currentHandlerSubtitle: "待出纳填期初已付",
      myApprovalTurnState: "upcoming",
      nodesAheadCount: 2,
      myUpcomingNodeName: "合同部主管复核并归档"
    });
  });
});
