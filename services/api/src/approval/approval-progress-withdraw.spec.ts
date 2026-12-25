import { ConflictException, ForbiddenException } from "@nestjs/common";
import type { ApprovalInstance } from "@prisma/client";
import { ActualPurchaseBatchService } from "../actual-purchase/actual-purchase-batch.service";
import { CompanyTransferService } from "../company-transfer/company-transfer.service";
import { ContractService } from "../contract/contract.service";
import { ContractWorkCompletionApprovalService } from "../contract/contract-work-completion-approval.service";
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
import { ProjectService } from "../project/project.service";
import { ProjectExpenseService } from "../project-expense/project-expense.service";
import { SpotProcurementApplicationService } from "../spot-procurement/spot-procurement-application.service";
import { SpotProcurementPaymentService } from "../spot-procurement/spot-procurement-payment.service";
import { TemporaryContractAdvanceService } from "../temporary-contract-advance/temporary-contract-advance.service";
import { ApprovalProgressController } from "./approval-progress.controller";
import { ApprovalProgressService } from "./approval-progress.service";
import {
  ApprovalWithdrawalDispatcherService,
  resolveApprovalWithdrawHint,
  SUPPORTED_WITHDRAW_BUSINESS_TYPES
} from "./approval-withdrawal-dispatcher.service";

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

  it("computes canWithdraw accurately for all 5 newly wired business types", async () => {
    const sms = { available: () => false };

    // 1) contract_work_completion: in_approval -> true, draft -> false
    const completionInstance = makeInstance({
      businessType: "contract_work_completion",
      flowType: "contract_work_completion.approve",
      applicantUserId: "handler-1"
    });
    const completionPrisma = createDetailPrisma({
      instance: completionInstance,
      completion: {
        contractVersionId: "cv-1",
        status: "in_approval",
        createdByUserId: "handler-1",
        work: "一期完工",
        amountYuan: "1000.00",
        createdAt: UPDATED_AT
      }
    });
    const completionDetail = await new ApprovalProgressService(
      completionPrisma as never,
      sms as never
    ).detail("inst-1", "handler-1");
    expect(completionDetail.canWithdraw).toBe(true);

    const draftCompletionPrisma = createDetailPrisma({
      instance: completionInstance,
      completion: {
        contractVersionId: "cv-1",
        status: "draft",
        createdByUserId: "handler-1",
        work: "一期完工",
        amountYuan: "1000.00",
        createdAt: UPDATED_AT
      }
    });
    const draftCompletionDetail = await new ApprovalProgressService(
      draftCompletionPrisma as never,
      sms as never
    ).detail("inst-1", "handler-1");
    expect(draftCompletionDetail.canWithdraw).toBe(false);

    // 2) temporary_contract_advance_expense_conversion
    const convPrisma = {
      ...createDetailPrisma({
        instance: makeInstance({
          businessType: "temporary_contract_advance_expense_conversion",
          flowType: "temporary_contract_advance_expense_conversion.approve",
          applicantUserId: "handler-1"
        })
      }),
      temporaryContractAdvanceExpenseConversion: {
        findUnique: jest.fn().mockResolvedValue({
          code: "ZFZ-001",
          status: "approval_pending",
          amountCents: 50000n,
          reason: "转费用",
          requestedByUserId: "handler-1",
          createdAt: UPDATED_AT,
          advance: { id: "adv-1", projectId: "proj-1", code: "ZFK-001", payeeNameSnapshot: "收款方" }
        })
      }
    };
    const convDetail = await new ApprovalProgressService(convPrisma as never, sms as never).detail(
      "inst-1",
      "handler-1"
    );
    expect(convDetail.canWithdraw).toBe(true);

    // 3) project_financing_quota
    const fqPrisma = {
      ...createDetailPrisma({
        instance: makeInstance({
          businessType: "project_financing_quota",
          flowType: "project_financing_quota.approve",
          applicantUserId: "handler-1"
        })
      }),
      projectFinancingQuota: {
        findUnique: jest.fn().mockResolvedValue({
          projectId: "proj-1",
          requestedByRoleKey: "project_manager",
          requestedByUserId: "handler-1",
          status: "approval_pending",
          amountCents: 200000n,
          reason: "临时垫资",
          createdAt: UPDATED_AT
        })
      }
    };
    const fqDetail = await new ApprovalProgressService(fqPrisma as never, sms as never).detail(
      "inst-1",
      "handler-1"
    );
    expect(fqDetail.canWithdraw).toBe(true);

    // 4) project_settlement_exception_quota
    const seqPrisma = {
      ...createDetailPrisma({
        instance: makeInstance({
          businessType: "project_settlement_exception_quota",
          flowType: "settlement_exception_quota.approve",
          applicantUserId: "handler-1"
        })
      }),
      projectSettlementExceptionQuota: {
        findUnique: jest.fn().mockResolvedValue({
          projectId: "proj-1",
          requestedByUserId: "handler-1",
          status: "approval_pending",
          amountCents: 150000n,
          reason: "超结算例外",
          createdAt: UPDATED_AT
        })
      }
    };
    const seqDetail = await new ApprovalProgressService(seqPrisma as never, sms as never).detail(
      "inst-1",
      "handler-1"
    );
    expect(seqDetail.canWithdraw).toBe(true);

    // 5) actual_purchase_batch_correction
    const apbcPrisma = {
      ...createDetailPrisma({
        instance: makeInstance({
          businessType: "actual_purchase_batch_correction",
          flowType: "actual_purchase_batch_correction.confirm",
          applicantUserId: "handler-1"
        })
      }),
      actualPurchaseBatchCorrection: {
        findUnique: jest.fn().mockResolvedValue({
          batchId: "batch-1",
          status: "pending_confirm",
          requestedByUserId: "handler-1",
          reason: "更正金额",
          correctedTotalAmountCents: 88000n,
          createdAt: UPDATED_AT
        })
      },
      actualPurchaseBatch: {
        findUnique: jest.fn().mockResolvedValue({
          projectId: "proj-1",
          supplierName: "供应商甲",
          status: "active"
        })
      }
    };
    const apbcDetail = await new ApprovalProgressService(apbcPrisma as never, sms as never).detail(
      "inst-1",
      "handler-1"
    );
    expect(apbcDetail.canWithdraw).toBe(true);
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

  it("dispatches all 21 supported businessTypes to their real domain withdraw services", async () => {
    const mocks = new Map<unknown, Record<string, jest.Mock>>([
      [ExpenseClaimService, { withdrawApproval: jest.fn().mockResolvedValue({ ok: "expense_claim" }) }],
      [ContractService, { withdrawApproval: jest.fn().mockResolvedValue({ ok: "contract_version" }) }],
      [ExternalContractApplicationService, { withdraw: jest.fn().mockResolvedValue({ ok: "external_contract_application" }) }],
      [PaymentRequestService, { withdrawApproval: jest.fn().mockResolvedValue({ ok: "payment_request" }) }],
      [PaymentPlanService, { withdraw: jest.fn().mockResolvedValue({ ok: "project_fund_plan" }) }],
      [SpotProcurementApplicationService, { withdrawApproval: jest.fn().mockResolvedValue({ ok: "spot_procurement_version" }) }],
      [SpotProcurementPaymentService, { withdrawApproval: jest.fn().mockResolvedValue({ ok: "spot_procurement_payment" }) }],
      [GeneralProcurementService, { withdraw: jest.fn().mockResolvedValue({ ok: "general_procurement" }) }],
      [
        TemporaryContractAdvanceService,
        {
          withdrawApproval: jest.fn().mockResolvedValue({ ok: "temporary_contract_advance" }),
          withdrawExpenseConversionById: jest
            .fn()
            .mockResolvedValue({ ok: "temporary_contract_advance_expense_conversion" })
        }
      ],
      [ProjectExpenseService, { withdrawApproval: jest.fn().mockResolvedValue({ ok: "project_expense_request" }) }],
      [CompanyTransferService, { decide: jest.fn().mockResolvedValue({ ok: "company_transfer" }) }],
      [FundPrincipalReturnService, { act: jest.fn().mockResolvedValue({ ok: "registered_principal_return" }) }],
      [OutboundLoanService, { actApproval: jest.fn().mockResolvedValue({ ok: "outbound_loan" }) }],
      [OutboundLoanWriteOffService, { actApproval: jest.fn().mockResolvedValue({ ok: "outbound_loan_write_off" }) }],
      [FundAccountService, { withdrawCorrection: jest.fn().mockResolvedValue({ ok: "fund_account_balance_registration" }) }],
      [FundExecutionService, { withdrawCase: jest.fn().mockResolvedValue({ ok: "fund_execution_case" }) }],
      [
        ContractWorkCompletionApprovalService,
        { withdrawByCompletionId: jest.fn().mockResolvedValue({ ok: "contract_work_completion" }) }
      ],
      [
        ProjectService,
        {
          withdrawProjectFinancingQuotaById: jest
            .fn()
            .mockResolvedValue({ ok: "project_financing_quota" }),
          withdrawSettlementExceptionQuotaById: jest
            .fn()
            .mockResolvedValue({ ok: "project_settlement_exception_quota" })
        }
      ],
      [
        ActualPurchaseBatchService,
        {
          withdrawCorrectionById: jest
            .fn()
            .mockResolvedValue({ ok: "actual_purchase_batch_correction" })
        }
      ]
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
    const providers = new Map<unknown, { name: string; metatype: unknown; instance: Record<string, jest.Mock> }>();
    for (const [token, instance] of mocks.entries()) {
      const name = (token as { name: string }).name;
      providers.set(token, { name, metatype: token, instance });
    }
    const modulesContainer = new Map([["AppModule", { providers }]]);
    const dispatcher = new ApprovalWithdrawalDispatcherService(
      prisma as never,
      modulesContainer as never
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
      ["fund_execution_case", FundExecutionService, "withdrawCase"],
      ["contract_work_completion", ContractWorkCompletionApprovalService, "withdrawByCompletionId"],
      [
        "temporary_contract_advance_expense_conversion",
        TemporaryContractAdvanceService,
        "withdrawExpenseConversionById"
      ],
      ["project_financing_quota", ProjectService, "withdrawProjectFinancingQuotaById"],
      [
        "project_settlement_exception_quota",
        ProjectService,
        "withdrawSettlementExceptionQuotaById"
      ],
      ["actual_purchase_batch_correction", ActualPurchaseBatchService, "withdrawCorrectionById"]
    ];

    expect(cases).toHaveLength(21);
    expect(SUPPORTED_WITHDRAW_BUSINESS_TYPES.size).toBe(21);

    for (const [businessType, token, method] of cases) {
      expect(SUPPORTED_WITHDRAW_BUSINESS_TYPES.has(businessType)).toBe(true);
      const res = await dispatcher.dispatch(
        makeInstance({ businessType }),
        "handler-1",
        "修改后重提"
      );
      expect(res).toEqual({ ok: businessType });
      expect(mocks.get(token)![method]).toHaveBeenCalledTimes(1);
    }

    // Verify passwordless calls for company_transfer & fund_account_balance_registration
    expect(mocks.get(CompanyTransferService)!.decide).toHaveBeenCalledWith(
      "handler-1",
      "biz-1",
      { action: "withdraw", comment: "修改后重提" }
    );
    expect(mocks.get(FundAccountService)!.withdrawCorrection).toHaveBeenCalledWith(
      "handler-1",
      "biz-1",
      expect.objectContaining({
        expectedApprovalInstanceId: "inst-1",
        reviewNote: "修改后重提"
      })
    );
    expect(
      mocks.get(FundAccountService)!.withdrawCorrection.mock.calls[0]?.[2]?.confirmationPassword
    ).toBeUndefined();

    // Verify parameter order for actual_purchase_batch_correction (actorId first)
    expect(mocks.get(ActualPurchaseBatchService)!.withdrawCorrectionById).toHaveBeenCalledWith(
      "handler-1",
      "biz-1",
      { reason: "修改后重提" }
    );

    // Unsupported legacy business type fails cleanly with 409
    await expect(
      dispatcher.dispatch(makeInstance({ businessType: "settlement" }), "handler-1")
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

  it("canWithdraw returns false when an earlier approve log exists before payer_changed_reapproval on the same instance", async () => {
    const instance = makeInstance({
      id: "inst-payer-reapproval",
      businessType: "spot_procurement_payment",
      businessId: "spp-1",
      flowType: "spot_procurement_payment.approve",
      status: "in_progress",
      currentNodeIndex: 0,
      applicantUserId: "handler-1"
    });
    const logs = [
      {
        id: "log-1",
        approvalInstanceId: instance.id,
        action: "approve",
        actorUserId: "pm-1",
        representedUserId: null,
        approvedRoleKey: "project_manager",
        comment: "项目经理同意",
        metadata: { nodeIndex: 0 },
        createdAt: new Date("2026-12-23T08:01:00.000Z")
      },
      {
        id: "log-2",
        approvalInstanceId: instance.id,
        action: "payer_changed_reapproval",
        actorUserId: "fin-1",
        representedUserId: null,
        approvedRoleKey: null,
        comment: "财务变更付款主体重置审批",
        metadata: null,
        createdAt: new Date("2026-12-23T08:02:00.000Z")
      }
    ];
    const prisma = {
      approvalInstance: {
        findUnique: jest.fn().mockResolvedValue(instance),
        findMany: jest.fn().mockResolvedValue([instance])
      },
      approvalActionLog: {
        findMany: jest.fn().mockResolvedValue(logs),
        findFirst: jest.fn().mockResolvedValue(logs[0])
      },
      spotProcurementPayment: {
        findUnique: jest.fn().mockResolvedValue({
          id: "spp-1",
          code: "LCFK-001",
          projectId: "proj-1",
          status: "approval_pending",
          handlerUserId: "handler-1",
          applicantUserId: "handler-1",
          requestedAmountCents: 10000n,
          payeeName: "五金店",
          createdAt: new Date("2026-12-23T08:00:00.000Z")
        })
      },
      project: {
        findUnique: jest.fn().mockResolvedValue({ id: "proj-1", name: "测试项目" })
      },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([
          { projectId: "proj-1", userId: "pm-1", positionKey: "project_manager" }
        ])
      },
      userPosition: {
        findMany: jest.fn().mockResolvedValue([])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([{ id: "pos-1", key: "project_manager" }])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "handler-1", name: "申请人", isActive: true },
          { id: "pm-1", name: "项目经理", isActive: true },
          { id: "fin-1", name: "财务", isActive: true }
        ])
      },
      approvalDelegation: { findMany: jest.fn().mockResolvedValue([]) },
      approvalReminder: { findMany: jest.fn().mockResolvedValue([]) },
      auditLog: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const service = new ApprovalProgressService(
      prisma as never,
      { available: jest.fn().mockReturnValue(false) } as never,
      undefined,
      { isEnabled: jest.fn().mockReturnValue(true) } as never
    );

    const detail = await service.detail(instance.id, "handler-1");
    expect(detail.canWithdraw).toBe(false);
  });

  it("shows supplier balance release hint for spot_procurement_payment only when supplierBalanceAmountCents > 0", () => {
    expect(
      resolveApprovalWithdrawHint("spot_procurement_payment", { supplierBalanceAmountCents: 500n })
    ).toContain("供应商余额预留将立即释放");
    expect(
      resolveApprovalWithdrawHint("spot_procurement_payment", { supplierBalanceAmountCents: 0n })
    ).toBe("撤回后本次零采付款申请将回到草稿，可修改后重新提交。");
    expect(resolveApprovalWithdrawHint("spot_procurement_payment", null)).toBe(
      "撤回后本次零采付款申请将回到草稿，可修改后重新提交。"
    );
  });
});
