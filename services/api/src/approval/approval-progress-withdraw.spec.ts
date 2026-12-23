import { ConflictException, ForbiddenException } from "@nestjs/common";
import type { ApprovalInstance } from "@prisma/client";
import { CompanyTransferService } from "../company-transfer/company-transfer.service";
import { ContractService } from "../contract/contract.service";
import { ExpenseClaimService } from "../expense-claim/expense-claim.service";
import { ExternalContractApplicationService } from "../external-contract-application/external-contract-application.service";
import { FundAccountService } from "../fund-account/fund-account.service";
import { FundPrincipalReturnService } from "../fund-account/fund-principal-return.service";
import { FundExecutionService } from "../fund-execution/fund-execution.service";
import { GeneralProcurementService } from "../general-procurement/general-procurement.service";
import { OutboundLoanWriteOffService } from "../outbound-loan/outbound-loan-write-off.service";
import { OutboundLoanService } from "../outbound-loan/outbound-loan.service";
import { PaymentRequestService } from "../payment/payment-request.service";
import { PaymentPlanService } from "../payment-plan/payment-plan.service";
import { ProjectExpenseService } from "../project-expense/project-expense.service";
import { SpotProcurementApplicationService } from "../spot-procurement/spot-procurement-application.service";
import { SpotProcurementPaymentService } from "../spot-procurement/spot-procurement-payment.service";
import { TemporaryContractAdvanceService } from "../temporary-contract-advance/temporary-contract-advance.service";
import { ApprovalProgressController } from "./approval-progress.controller";
import { ApprovalProgressService } from "./approval-progress.service";
import { ApprovalWithdrawalDispatcherService } from "./approval-withdrawal-dispatcher.service";

const UPDATED_AT = new Date("2026-12-23T09:00:00.000Z");

function makeInstance(overrides: Partial<ApprovalInstance> = {}): ApprovalInstance {
  return {
    id: "inst-1",
    flowType: "expense_claim.approve",
    businessType: "expense_claim",
    businessId: "biz-1",
    status: "in_progress",
    currentNodeIndex: 0,
    frozenNodes: [
      {
        name: "项目经理",
        mode: "any",
        roleKeys: ["project_manager"],
        candidateUserIds: ["approver-1"],
        approvedRoleKeys: [],
        protocolVersion: 1,
        executionMode: "serial"
      },
      {
        name: "财务主管",
        mode: "any",
        roleKeys: ["finance_director"],
        candidateUserIds: ["approver-2"],
        approvedRoleKeys: [],
        protocolVersion: 1,
        executionMode: "serial"
      }
    ],
    applicantUserId: "handler-1",
    createdAt: UPDATED_AT,
    updatedAt: UPDATED_AT,
    ...overrides
  } as ApprovalInstance;
}

function createDetailPrisma(options: {
  instance: ApprovalInstance;
  logs?: Array<Record<string, unknown>>;
  expenseClaim?: Record<string, unknown>;
  completion?: Record<string, unknown>;
}) {
  return {
    approvalInstance: {
      findUnique: jest.fn().mockResolvedValue(options.instance),
      findMany: jest.fn().mockResolvedValue([options.instance])
    },
    approvalActionLog: {
      findMany: jest.fn().mockResolvedValue(options.logs ?? []),
      findFirst: jest.fn().mockResolvedValue(
        (options.logs ?? []).find((log) => log.action === "approve") ?? null
      )
    },
    approvalDelegation: {
      findMany: jest.fn().mockResolvedValue([])
    },
    user: {
      findMany: jest.fn().mockResolvedValue([
        { id: "handler-1", name: "经办人", phone: null, isActive: true },
        { id: "applicant-1", name: "实际报销人", phone: null, isActive: true },
        { id: "approver-1", name: "项目经理", phone: null, isActive: true },
        { id: "approver-2", name: "财务主管", phone: null, isActive: true },
        { id: "outsider-1", name: "无关人员", phone: null, isActive: true }
      ])
    },
    position: {
      findMany: jest.fn().mockResolvedValue([
        { id: "pos-pm", key: "project_manager" },
        { id: "pos-fd", key: "finance_director" }
      ])
    },
    userPosition: {
      findMany: jest.fn().mockResolvedValue([
        { userId: "approver-1", positionId: "pos-pm", projectId: "proj-1" },
        { userId: "approver-2", positionId: "pos-fd", projectId: null }
      ])
    },
    projectMember: {
      findMany: jest.fn().mockResolvedValue([])
    },
    project: {
      findUnique: jest.fn().mockResolvedValue({ name: "测试项目", isActive: true })
    },
    expenseClaim: {
      findUnique: jest.fn().mockResolvedValue(
        options.expenseClaim ?? {
          projectId: "proj-1",
          code: "BX-2026-001",
          reason: "差旅费报销",
          requestedAmountCents: 120000n,
          applicantUserId: "applicant-1",
          applicantNameSnapshot: "实际报销人",
          handledByUserId: "handler-1",
          handledByNameSnapshot: "经办人",
          payeeNameSnapshot: "实际报销人",
          submittedAt: UPDATED_AT,
          createdAt: UPDATED_AT,
          status: "approval_pending",
          approvalInstanceId: "inst-1",
          claimType: "reimbursement",
          generalProcurementId: null,
          linkedProcurementKind: null,
          actualPurchaseBatchId: null
        }
      )
    },
    contractWorkCompletion: {
      findUnique: jest.fn().mockResolvedValue(options.completion ?? null)
    },
    contractVersion: {
      findUnique: jest.fn().mockResolvedValue({ contractId: "contract-1" })
    },
    contract: {
      findUnique: jest.fn().mockResolvedValue({
        projectId: "proj-1",
        code: "HT-001",
        name: "施工合同",
        counterparty: "甲公司",
        ownerUserId: "handler-1"
      })
    },
    auditLog: {
      findMany: jest.fn().mockResolvedValue([])
    }
  };
}

describe("ApprovalProgressService canWithdraw & unified withdraw", () => {
  it("computes canWithdraw accurately for proxy expense_claim, non-applicant, and after return_to_previous", async () => {
    const sms = { available: () => false };
    const instance = makeInstance();
    const prisma = createDetailPrisma({ instance });
    const service = new ApprovalProgressService(prisma as never, sms as never);

    // Proxy handler can withdraw
    const handlerDetail = await service.detail("inst-1", "handler-1");
    expect(handlerDetail.canWithdraw).toBe(true);
    expect(handlerDetail.withdrawHint).toContain("原关联的采购单和暂支冲账预留将立即释放");

    // Actual applicant on proxy expense_claim can also withdraw
    const applicantDetail = await service.detail("inst-1", "applicant-1");
    expect(applicantDetail.canWithdraw).toBe(true);

    // Approver (non-initiator) cannot withdraw
    const approverDetail = await service.detail("inst-1", "approver-1");
    expect(approverDetail.canWithdraw).toBe(false);
    expect(approverDetail.withdrawHint).toBeNull();

    // After node 0 approved and node 1 returned to previous (currentNodeIndex back to 0), still blocked!
    const prismaAfterReturnPrev = createDetailPrisma({
      instance: makeInstance({ currentNodeIndex: 0 }),
      logs: [
        {
          id: "log-1",
          approvalInstanceId: "inst-1",
          action: "approve",
          actorUserId: "approver-1",
          approvedRoleKey: "project_manager",
          comment: "同意",
          metadata: { nodeIndex: 0 },
          createdAt: UPDATED_AT
        },
        {
          id: "log-2",
          approvalInstanceId: "inst-1",
          action: "return_to_previous",
          actorUserId: "approver-2",
          approvedRoleKey: "finance_director",
          comment: "请重核",
          metadata: { nodeIndex: 1, returnToNodeIndex: 0 },
          createdAt: new Date("2026-12-23T09:05:00.000Z")
        }
      ]
    });
    const serviceAfterReturn = new ApprovalProgressService(
      prismaAfterReturnPrev as never,
      sms as never
    );
    const detailAfterReturn = await serviceAfterReturn.detail("inst-1", "handler-1");
    expect(detailAfterReturn.canWithdraw).toBe(false);
    expect(detailAfterReturn.withdrawHint).toBeNull();
  });

  it("returns canWithdraw=false for reserved business types not yet enabled", async () => {
    const sms = { available: () => false };
    const instance = makeInstance({
      businessType: "contract_work_completion",
      flowType: "contract_work_completion.approve",
      applicantUserId: "handler-1"
    });
    const prisma = createDetailPrisma({
      instance,
      completion: {
        contractVersionId: "cv-1",
        createdByUserId: "handler-1",
        work: "一期完工",
        amountYuan: "1000.00",
        createdAt: UPDATED_AT
      }
    });
    const service = new ApprovalProgressService(prisma as never, sms as never);
    const detail = await service.detail("inst-1", "handler-1");
    expect(detail.canWithdraw).toBe(false);
  });

  it("blocks non-initiator with 403 and post-first-approval with 409 without calling domain service", async () => {
    const dispatchSpy = jest.fn();
    const dispatcher = { dispatch: dispatchSpy } as unknown as ApprovalWithdrawalDispatcherService;
    const sms = { available: () => false };

    const prismaActive = createDetailPrisma({ instance: makeInstance() });
    const service = new ApprovalProgressService(
      prismaActive as never,
      sms as never,
      undefined,
      undefined,
      undefined,
      undefined,
      dispatcher
    );

    await expect(service.withdraw("inst-1", "approver-1", "误点")).rejects.toThrow(
      ForbiddenException
    );
    expect(dispatchSpy).not.toHaveBeenCalled();

    const prismaApproved = createDetailPrisma({
      instance: makeInstance({ currentNodeIndex: 0 }),
      logs: [{ id: "log-1", approvalInstanceId: "inst-1", action: "approve" }]
    });
    const serviceApproved = new ApprovalProgressService(
      prismaApproved as never,
      sms as never,
      undefined,
      undefined,
      undefined,
      undefined,
      dispatcher
    );
    await expect(serviceApproved.withdraw("inst-1", "handler-1")).rejects.toThrow(
      ConflictException
    );
    expect(dispatchSpy).not.toHaveBeenCalled();
  });

  it("dispatches all 16 supported businessTypes to their real domain withdraw services", async () => {
    const mocks = new Map<unknown, Record<string, jest.Mock>>([
      [ExpenseClaimService, { withdrawApproval: jest.fn().mockResolvedValue({ ok: "expense_claim" }) }],
      [ContractService, { withdrawApproval: jest.fn().mockResolvedValue({ ok: "contract_version" }) }],
      [ExternalContractApplicationService, { withdraw: jest.fn().mockResolvedValue({ ok: "external_contract_application" }) }],
      [PaymentRequestService, { withdrawApproval: jest.fn().mockResolvedValue({ ok: "payment_request" }) }],
      [PaymentPlanService, { withdraw: jest.fn().mockResolvedValue({ ok: "project_fund_plan" }) }],
      [SpotProcurementApplicationService, { withdrawApproval: jest.fn().mockResolvedValue({ ok: "spot_procurement_version" }) }],
      [SpotProcurementPaymentService, { withdrawApproval: jest.fn().mockResolvedValue({ ok: "spot_procurement_payment" }) }],
      [GeneralProcurementService, { withdraw: jest.fn().mockResolvedValue({ ok: "general_procurement" }) }],
      [TemporaryContractAdvanceService, { withdrawApproval: jest.fn().mockResolvedValue({ ok: "temporary_contract_advance" }) }],
      [ProjectExpenseService, { withdrawApproval: jest.fn().mockResolvedValue({ ok: "project_expense_request" }) }],
      [CompanyTransferService, { decide: jest.fn().mockResolvedValue({ ok: "company_transfer" }) }],
      [FundPrincipalReturnService, { act: jest.fn().mockResolvedValue({ ok: "registered_principal_return" }) }],
      [OutboundLoanService, { actApproval: jest.fn().mockResolvedValue({ ok: "outbound_loan" }) }],
      [OutboundLoanWriteOffService, { actApproval: jest.fn().mockResolvedValue({ ok: "outbound_loan_write_off" }) }],
      [FundAccountService, { withdrawCorrection: jest.fn().mockResolvedValue({ ok: "fund_account_balance_registration" }) }],
      [FundExecutionService, { withdrawCase: jest.fn().mockResolvedValue({ ok: "fund_execution_case" }) }]
    ]);

    const prisma = {
      contractVersion: { findUnique: jest.fn().mockResolvedValue({ id: "biz-1", updatedAt: UPDATED_AT }) },
      spotProcurementVersion: { findUnique: jest.fn().mockResolvedValue({ id: "biz-1", procurementId: "spot-1" }) },
      generalProcurement: { findUnique: jest.fn().mockResolvedValue({ id: "biz-1", revision: 3 }) },
      projectExpenseRequest: { findUnique: jest.fn().mockResolvedValue({ id: "biz-1", projectId: "proj-1", updatedAt: UPDATED_AT }) },
      registeredPrincipalReturnApplication: { findUnique: jest.fn().mockResolvedValue({ id: "biz-1", revision: 2 }) },
      outboundLoan: { findUnique: jest.fn().mockResolvedValue({ id: "biz-1", revision: 4 }) },
      fundAccountBalanceRegistration: { findUnique: jest.fn().mockResolvedValue({ id: "biz-1", version: 5 }) },
      fundExecutionCase: { findFirst: jest.fn().mockResolvedValue({ caseKey: "biz-1", revision: 2 }) }
    };
    const moduleRef = {
      get: jest.fn((token: unknown) => mocks.get(token))
    };
    const dispatcher = new ApprovalWithdrawalDispatcherService(
      prisma as never,
      moduleRef as never
    );

    const cases: Array<[string, unknown, string]> = [
      ["expense_claim", ExpenseClaimService, "withdrawApproval"],
      ["contract_version", ContractService, "withdrawApproval"],
      ["external_contract_application", ExternalContractApplicationService, "withdraw"],
      ["payment_request", PaymentRequestService, "withdrawApproval"],
      ["project_fund_plan", PaymentPlanService, "withdraw"],
      ["spot_procurement_version", SpotProcurementApplicationService, "withdrawApproval"],
      ["spot_procurement_payment", SpotProcurementPaymentService, "withdrawApproval"],
      ["general_procurement", GeneralProcurementService, "withdraw"],
      ["temporary_contract_advance", TemporaryContractAdvanceService, "withdrawApproval"],
      ["project_expense_request", ProjectExpenseService, "withdrawApproval"],
      ["company_transfer", CompanyTransferService, "decide"],
      ["registered_principal_return", FundPrincipalReturnService, "act"],
      ["outbound_loan", OutboundLoanService, "actApproval"],
      ["outbound_loan_write_off", OutboundLoanWriteOffService, "actApproval"],
      ["fund_account_balance_registration", FundAccountService, "withdrawCorrection"],
      ["fund_execution_case", FundExecutionService, "withdrawCase"]
    ];

    for (const [businessType, token, method] of cases) {
      const res = await dispatcher.dispatch(
        makeInstance({ businessType }),
        "handler-1",
        "修改后重提"
      );
      expect(res).toEqual({ ok: businessType });
      expect(mocks.get(token)![method]).toHaveBeenCalledTimes(1);
    }

    // Reserved business type fails cleanly with 409
    await expect(
      dispatcher.dispatch(makeInstance({ businessType: "contract_work_completion" }), "handler-1")
    ).rejects.toThrow(ConflictException);
  });

  it("routes ApprovalProgressController.withdraw to ApprovalProgressService.withdraw", async () => {
    const progress = { withdraw: jest.fn().mockResolvedValue({ status: "withdrawn" }) };
    const controller = new ApprovalProgressController(progress as never);
    const result = await controller.withdraw(
      "inst-1",
      { id: "handler-1" } as never,
      { reason: "改金额" }
    );
    expect(progress.withdraw).toHaveBeenCalledWith("inst-1", "handler-1", "改金额");
    expect(result).toEqual({ status: "withdrawn" });
  });
});
