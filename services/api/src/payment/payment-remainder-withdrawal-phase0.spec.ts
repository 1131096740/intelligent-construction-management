import { BadRequestException, ConflictException, ForbiddenException } from "@nestjs/common";
import { PaymentAmountService } from "./payment-amount.service";
import { PaymentRequestService } from "./payment-request.service";
import {
  assertDirectPaymentApplicationCapacity,
  paymentRequestOutstandingCents
} from "./payment-request-capacity";
import { calculateSettlementPaymentCapacityBigInt } from "./settlement-payment-capacity";
import { PaymentReadService } from "./payment-read.service";
import {
  ProjectAffiliateBusinessService,
  syncAffiliatePaymentRequest
} from "../project/project-affiliate-business.service";

function createWithdrawDeps(origin: Record<string, unknown>, overrides?: {
  roleKey?: string;
  pendingAffiliateFact?: { id: string } | null;
}) {
  const released = {
    ...origin,
    remainingWithdrawnCents:
      (origin.approvedAmountCents as bigint) - (origin.paidAmountCents as bigint)
  };
  const roleKey = overrides?.roleKey ?? "comprehensive_director";
  const tx = {
    $queryRaw: jest.fn(async () => [origin]),
    paymentRequest: {
      update: jest.fn(async () => released),
      findMany: jest.fn(async () => [released])
    },
    user: {
      findUnique: jest.fn(async () => ({ isActive: true }))
    },
    userPosition: {
      findMany: jest.fn(async () => [{ positionId: "pos-1", projectId: null }])
    },
    projectMember: {
      findMany: jest.fn(async () => [])
    },
    position: {
      findMany: jest.fn(async () => [{ id: "pos-1", key: roleKey }])
    },
    approvalInstance: {
      findMany: jest.fn(async () => [
        {
          id: "approved-round-1",
          businessType: "payment_request",
          businessId: origin.id,
          flowType: "payment.approve",
          status: "approved",
          createdAt: new Date("2026-12-17T00:00:00.000Z")
        }
      ])
    },
    projectAffiliatePaymentFact: {
      findFirst: jest.fn(async () => overrides?.pendingAffiliateFact ?? null)
    },
    auditLog: {
      create: jest.fn(async () => ({}))
    }
  };
  const prisma = {
    $transaction: jest.fn(async (callback: (client: typeof tx) => Promise<unknown>) =>
      callback(tx)
    )
  };
  const service = new PaymentRequestService(new PaymentAmountService(), prisma as never);
  return { service, tx };
}

describe("Phase 0: withdrawRemainder for contract_due and affiliate payments", () => {
  it("allows one-time unpaid remainder withdrawal on our_company contract_due without mutating paidAmountCents", async () => {
    const updatedAt = new Date("2026-12-18T01:00:00.000Z");
    const origin = {
      id: "pr-due-1",
      code: "FK-DUE-001",
      projectId: "proj-1",
      contractId: "contract-1",
      contractVersionId: "cv-1",
      paymentTermsVersionId: "ptv-1",
      paymentTermsStageId: null,
      contractDueBasis: "text_agreement_v1",
      sourceType: "contract_due",
      paymentSubjectType: "our_company",
      status: "partially_paid",
      requestedAmountCents: 100_000n,
      approvedAmountCents: 100_000n,
      paidAmountCents: 35_000n,
      remainingWithdrawnCents: null,
      updatedAt
    };

    const { service, tx } = createWithdrawDeps(origin);
    const result = await service.withdrawRemainder(origin.id, "director-1", {
      expectedUpdatedAt: updatedAt.toISOString(),
      requestedAmountCents: "0",
      reason: "阶段余款不再支付"
    });

    expect(tx.paymentRequest.update).toHaveBeenCalledWith({
      where: { id: origin.id },
      data: { remainingWithdrawnCents: 65_000n }
    });
    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: "payment.request.withdraw_remainder",
        businessId: origin.id,
        metadata: expect.objectContaining({
          sourceType: "contract_due",
          paymentSubjectType: "our_company",
          approvedCents: "100000",
          paidCents: "35000",
          withdrawnCents: "65000",
          revisedPaymentId: null
        })
      })
    });
    expect(result).toMatchObject({
      origin: {
        id: origin.id,
        paidAmountCents: "35000",
        remainingWithdrawnCents: "65000"
      },
      revised: null
    });
  });

  it.each([
    ["affiliate_settlement_fact", "FK-AFF-SET-001"],
    ["affiliate_direct_payment", "FK-AFF-DIR-001"],
    ["signed_settlement", "FK-AFF-SS-001"]
  ] as const)(
    "allows affiliate %s remainder withdrawal when no pending_confirm ProjectAffiliatePaymentFact exists",
    async (sourceType, code) => {
      const updatedAt = new Date("2026-12-18T02:00:00.000Z");
      const origin = {
        id: `pr-${sourceType}`,
        code,
        projectId: "proj-1",
        contractId: null,
        contractVersionId: null,
        paymentTermsVersionId: null,
        affiliateContractFactId: "aff-contract-1",
        affiliateContractLedgerId: "aff-ledger-1",
        affiliateSettlementFactId:
          sourceType === "affiliate_settlement_fact" ? "aff-set-1" : null,
        signedSettlementId: sourceType === "signed_settlement" ? "ss-out-1" : null,
        sourceType,
        paymentSubjectType: "affiliate",
        status: "approved_pending_payment",
        requestedAmountCents: 80_000n,
        approvedAmountCents: 80_000n,
        paidAmountCents: 0n,
        remainingWithdrawnCents: null,
        updatedAt
      };

      const { service, tx } = createWithdrawDeps(origin, {
        pendingAffiliateFact: null
      });
      const result = await service.withdrawRemainder(origin.id, "director-1", {
        expectedUpdatedAt: updatedAt.toISOString(),
        requestedAmountCents: "0",
        reason: "施工企业取消本期支付计划"
      });

      expect(tx.projectAffiliatePaymentFact.findFirst).toHaveBeenCalledWith({
        where: {
          projectId: "proj-1",
          paymentRequestId: origin.id,
          status: "pending_confirm"
        },
        select: { id: true }
      });
      expect(tx.paymentRequest.update).toHaveBeenCalledWith({
        where: { id: origin.id },
        data: { remainingWithdrawnCents: 80_000n }
      });
      expect(result.origin).toMatchObject({
        remainingWithdrawnCents: "80000",
        paidAmountCents: "0"
      });
      expect(result.revised).toBeNull();
    }
  );

  it("blocks affiliate remainder withdrawal when a pending_confirm ProjectAffiliatePaymentFact exists", async () => {
    const updatedAt = new Date("2026-12-18T02:30:00.000Z");
    const origin = {
      id: "pr-aff-pending",
      code: "FK-AFF-PEND-001",
      projectId: "proj-1",
      contractId: null,
      affiliateContractFactId: "aff-contract-1",
      affiliateContractLedgerId: "aff-ledger-1",
      affiliateSettlementFactId: "aff-set-1",
      sourceType: "affiliate_settlement_fact",
      paymentSubjectType: "affiliate",
      status: "partially_paid",
      requestedAmountCents: 80_000n,
      approvedAmountCents: 80_000n,
      paidAmountCents: 20_000n,
      remainingWithdrawnCents: null,
      updatedAt
    };

    const { service, tx } = createWithdrawDeps(origin, {
      pendingAffiliateFact: { id: "pending-fact-1" }
    });

    await expect(
      service.withdrawRemainder(origin.id, "director-1", {
        expectedUpdatedAt: updatedAt.toISOString(),
        requestedAmountCents: "0",
        reason: "尝试带在途实付撤回"
      })
    ).rejects.toThrow(ConflictException);
    expect(tx.paymentRequest.update).not.toHaveBeenCalled();
  });

  it("rejects unauthorized role and duplicate withdrawal attempts", async () => {
    const updatedAt = new Date("2026-12-18T03:00:00.000Z");
    const origin = {
      id: "pr-due-auth",
      code: "FK-DUE-AUTH",
      projectId: "proj-1",
      contractId: "contract-1",
      sourceType: "contract_due",
      paymentSubjectType: "our_company",
      status: "approved_pending_payment",
      requestedAmountCents: 50_000n,
      approvedAmountCents: 50_000n,
      paidAmountCents: 0n,
      remainingWithdrawnCents: null,
      updatedAt
    };

    const { service: nonDirectorService } = createWithdrawDeps(origin, {
      roleKey: "finance_staff"
    });
    await expect(
      nonDirectorService.withdrawRemainder(origin.id, "cashier-1", {
        expectedUpdatedAt: updatedAt.toISOString(),
        requestedAmountCents: "0",
        reason: "无权限测试"
      })
    ).rejects.toThrow(ForbiddenException);

    const { service: duplicateService } = createWithdrawDeps({
      ...origin,
      remainingWithdrawnCents: 50_000n
    });
    await expect(
      duplicateService.withdrawRemainder(origin.id, "director-1", {
        expectedUpdatedAt: updatedAt.toISOString(),
        requestedAmountCents: "0",
        reason: "重复撤回测试"
      })
    ).rejects.toThrow(ConflictException);
  });

  it("releases contract_due and settlement occupancy immediately when remainingWithdrawnCents is set", async () => {
    expect(
      paymentRequestOutstandingCents({
        status: "partially_paid",
        requestedAmountCents: 100_000n,
        approvedAmountCents: 100_000n,
        paidAmountCents: 30_000n,
        remainingWithdrawnCents: 70_000n
      })
    ).toBe(0n);

    const settlementCap = calculateSettlementPaymentCapacityBigInt({
      payableAmountCents: 100_000n,
      actualPaidAmountCents: 30_000n,
      proxyPaidAmountCents: 0n,
      paymentRequests: [
        {
          status: "partially_paid",
          requestedAmountCents: 100_000n,
          approvedAmountCents: 100_000n,
          paidAmountCents: 30_000n,
          remainingWithdrawnCents: 70_000n
        }
      ]
    });
    expect(settlementCap.outstandingPaymentCents).toBe(0n);
    expect(settlementCap.remainingCents).toBe(70_000n);

    const tx = {
      paymentRequest: {
        findMany: jest.fn(async () => [
          {
            paymentTermsStageId: null,
            status: "partially_paid",
            requestedAmountCents: 100_000n,
            approvedAmountCents: 100_000n,
            paidAmountCents: 30_000n,
            remainingWithdrawnCents: 70_000n
          }
        ])
      },
      settlement: { findMany: jest.fn(async () => []) },
      projectProxyPayment: { findMany: jest.fn(async () => []) },
      contractProxyExecution: { findMany: jest.fn(async () => []) },
      temporaryContractAdvanceContractConversion: { findMany: jest.fn(async () => []) },
      contractTakeover: { findFirst: jest.fn(async () => null) }
    };
    const version = {
      id: "cv-1",
      contractId: "contract-1",
      amountCents: 100_000n,
      amountLimitType: "fixed_total",
      effectiveAt: new Date("2026-12-01T00:00:00.000Z")
    };

    // With 30,000 paid and 70,000 withdrawn, 70,000 is available again; 70,001 must fail.
    await expect(
      assertDirectPaymentApplicationCapacity(tx as never, version, null, 70_000n, 100_000n)
    ).resolves.toBeUndefined();
    await expect(
      assertDirectPaymentApplicationCapacity(tx as never, version, null, 70_001n, 100_000n)
    ).rejects.toThrow(BadRequestException);
    expect(tx.paymentRequest.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({ remainingWithdrawnCents: true })
      })
    );
  });

  it("blocks new original ProjectAffiliatePaymentFact and enforces effective approved cap after withdrawal", async () => {
    const tx = {
      $queryRaw: jest.fn(async () => [{ id: "pr-aff-1" }]),
      project: { findFirst: jest.fn(async () => ({ id: "proj-1" })) },
      projectAffiliatePaymentFact: {
        findUnique: jest.fn(async () => null),
        findMany: jest.fn(async () => [
          { amountCents: 40_000n, effectDirection: "increase" }
        ])
      },
      paymentRequest: {
        findFirst: jest.fn(async () => ({
          id: "pr-aff-1",
          status: "partially_paid",
          sourceType: "affiliate_settlement_fact",
          paymentSubjectType: "affiliate",
          contractId: null,
          contractVersionId: null,
          settlementId: null,
          affiliateContractFactId: "aff-c-1",
          affiliateContractLedgerId: "aff-ledger-1",
          affiliateSettlementFactId: "aff-s-1",
          approvedAmountCents: 100_000n,
          requestedAmountCents: 100_000n,
          remainingWithdrawnCents: 60_000n
        })),
        update: jest.fn(async () => ({}))
      },
      projectOperatingProfile: {
        findUnique: jest.fn(async () => null)
      }
    };
    const prisma = {
      $transaction: jest.fn(async (cb: (client: typeof tx) => Promise<unknown>) => cb(tx))
    };
    const service = new ProjectAffiliateBusinessService(prisma as never);

    await expect(
      service.recordPaymentFact("proj-1", "finance-1", {
        contractLedgerId: "aff-ledger-1",
        settlementLedgerId: "aff-set-ledger-1",
        counterpartyName: "华东钢材有限公司",
        paidAt: "2026-12-18",
        amountCents: "10000",
        paymentKind: "normal",
        externalPaymentReference: "BANK-WITHDRAWN-001",
        paymentRequestId: "pr-aff-1",
        basisType: "oral",
        idempotencyKey: "00000000-0000-4000-8000-000000000379"
      })
    ).rejects.toThrow("原付款申请的未付金额已撤回");

    // syncAffiliatePaymentRequest allows confirmed facts <= approved - withdrawn (40,000 <= 40,000)
    await expect(
      syncAffiliatePaymentRequest(tx as never, "proj-1", "pr-aff-1")
    ).resolves.toBeUndefined();

    // If confirmed facts exceed approved - withdrawn (45,000 > 40,000), sync rejects
    tx.projectAffiliatePaymentFact.findMany.mockResolvedValueOnce([
      { amountCents: 45_000n, effectDirection: "increase" }
    ]);
    await expect(
      syncAffiliatePaymentRequest(tx as never, "proj-1", "pr-aff-1")
    ).rejects.toThrow("施工企业实际付款结果超过付款申请可核销金额");
  });

  it("exposes withdraw_remainder in PaymentReadService for contract_due and affiliate, and blocks when pending affiliate fact exists", async () => {
    const updatedAt = new Date("2026-12-18T04:00:00.000Z");
    const buildReadService = (payment: Record<string, unknown>, pendingFact: { id: string } | null) => {
      const prisma = {
        $queryRaw: jest.fn(async (query: unknown) => {
          const text = Array.isArray(query)
            ? query.join("")
            : String((query as { sql?: string; strings?: string[] } | null)?.sql ?? (query as { strings?: string[] } | null)?.strings?.join("") ?? "");
          if (text.includes("jg_read_payment_contract_agreement_detail")) {
            return [{ submittedText: "按期支付", currentText: "按期支付" }];
          }
          return [];
        }),
        paymentRequest: {
          findFirst: jest.fn(async () => payment),
          findMany: jest.fn(async () => [])
        },
        project: {
          findUnique: jest.fn(async () => ({ id: "proj-1", name: "示范项目" }))
        },
        contract: {
          findUnique: jest.fn(async () =>
            payment.contractId
              ? {
                  id: payment.contractId,
                  code: "HT-001",
                  name: "检测服务合同",
                  counterparty: "检测中心",
                  contractTypeKey: "other",
                  companyEntityName: "我方公司"
                }
              : null
          )
        },
        contractVersion: {
          findUnique: jest.fn(async () =>
            payment.contractVersionId
              ? {
                  id: payment.contractVersionId,
                  versionNo: 1,
                  status: "effective",
                  amountCents: 100_000n,
                  amountYuan: null,
                  amountLimitType: "fixed_total",
                  effectiveAt: new Date("2026-12-01T00:00:00.000Z"),
                  settlementMode: "direct_payment",
                  signingSubjectType: "our_company",
                  companyEntityNameSnapshot: "我方公司",
                  draftData: null
                }
              : null
          )
        },
        projectAffiliateContractFact: {
          findUnique: jest.fn(async () =>
            payment.affiliateContractFactId
              ? {
                  id: payment.affiliateContractFactId,
                  ledgerId: "aff-ledger-1",
                  externalContractReference: "BW-001",
                  counterpartyName: "华东钢材有限公司",
                  affiliateNameSnapshot: "中建施工有限公司",
                  contractType: "general_direct_payment",
                  approvalApplicationId: null
                }
              : null
          )
        },
        projectAffiliateSettlementFact: {
          findUnique: jest.fn(async () => null)
        },
        projectAffiliatePaymentFact: {
          findFirst: jest.fn(async () => pendingFact)
        },
        settlement: { findUnique: jest.fn(async () => null) },
        signedContractSettlement: { findUnique: jest.fn(async () => null) },
        paymentTermsVersion: {
          findUnique: jest.fn(async () =>
            payment.paymentTermsVersionId
              ? {
                  id: payment.paymentTermsVersionId,
                  versionNo: 1,
                  status: "effective",
                  originalText: "按期支付"
                }
              : null
          )
        },
        paymentTermsStage: {
          findUnique: jest.fn(async () => null),
          findFirst: jest.fn(async () => null),
          findMany: jest.fn(async () => [])
        },
        paymentRequestAgreementSnapshot: { findUnique: jest.fn(async () => null) },
        paymentExecution: { findMany: jest.fn(async () => []) },
        paymentExecutionCorrection: { findMany: jest.fn(async () => []) },
        paymentRefundRecord: { findMany: jest.fn(async () => []) },
        approvalInstance: {
          findFirst: jest.fn(async () => ({
            id: "inst-1",
            businessType: "payment_request",
            businessId: payment.id,
            flowType: "payment.approve",
            status: "approved",
            currentNodeIndex: 5,
            frozenNodes: [],
            applicantUserId: "applicant-1",
            createdAt: new Date("2026-12-17T00:00:00.000Z"),
            updatedAt: new Date("2026-12-17T01:00:00.000Z")
          })),
          findMany: jest.fn(async () => [
            {
              id: "inst-1",
              businessType: "payment_request",
              businessId: payment.id,
              flowType: "payment.approve",
              status: "approved",
              currentNodeIndex: 5,
              frozenNodes: [],
              applicantUserId: "applicant-1",
              createdAt: new Date("2026-12-17T00:00:00.000Z"),
              updatedAt: new Date("2026-12-17T01:00:00.000Z"),
              logs: []
            }
          ])
        },
        fileObject: { findMany: jest.fn(async () => []) },
        user: {
          findUnique: jest.fn(async () => ({ id: "director-1", isActive: true })),
          findMany: jest.fn(async () => [{ id: "applicant-1", name: "经办人" }])
        },
        userPosition: {
          findMany: jest.fn(async () => [{ positionId: "pos-1", projectId: null }])
        },
        projectMember: { findMany: jest.fn(async () => []) },
        position: {
          findMany: jest.fn(async () => [{ id: "pos-1", key: "comprehensive_director" }])
        },
        auditLog: { findMany: jest.fn(async () => []) }
      };
      const visibility = {
        visibleProjectIds: jest.fn(async () => ["proj-1"]),
        effectiveRoleKeys: jest.fn(async () => ["comprehensive_director"])
      };
      return new PaymentReadService(prisma as never, visibility as never);
    };

    const dueDetail = await buildReadService(
      {
        id: "pr-due-read",
        code: "FK-DUE-READ",
        projectId: "proj-1",
        contractId: "contract-1",
        contractVersionId: "cv-1",
        paymentTermsVersionId: "ptv-1",
        paymentTermsStageId: null,
        settlementId: null,
        signedSettlementId: null,
        affiliateContractFactId: null,
        affiliateContractLedgerId: null,
        affiliateSettlementFactId: null,
        sourceType: "contract_due",
        paymentSubjectType: "our_company",
        contractDueBasis: "text_agreement_v1",
        status: "approved_pending_payment",
        requestedAmountCents: 60_000n,
        approvedAmountCents: 60_000n,
        paidAmountCents: 0n,
        remainingWithdrawnCents: null,
        paymentMatter: "检测费",
        amountCalculationExplanation: "按合同约定支付",
        createdAt: updatedAt,
        updatedAt
      },
      null
    ).getDetail("pr-due-read", ["proj-1"], "director-1");

    expect(dueDetail.remainderWithdrawalContext).toEqual({
      expectedUpdatedAt: updatedAt.toISOString(),
      remainingAmountCents: "60000"
    });
    expect(
      dueDetail.availableActions.find((a) => a.key === "withdraw_remainder")
    ).toMatchObject({ enabled: true });

    const affiliateWithPending = await buildReadService(
      {
        id: "pr-aff-read",
        code: "FK-AFF-READ",
        projectId: "proj-1",
        contractId: null,
        contractVersionId: null,
        paymentTermsVersionId: null,
        paymentTermsStageId: null,
        settlementId: null,
        signedSettlementId: null,
        affiliateContractFactId: "aff-c-1",
        affiliateContractLedgerId: "aff-ledger-1",
        affiliateSettlementFactId: null,
        sourceType: "affiliate_direct_payment",
        paymentSubjectType: "affiliate",
        contractDueBasis: null,
        status: "approved_pending_payment",
        requestedAmountCents: 60_000n,
        approvedAmountCents: 60_000n,
        paidAmountCents: 0n,
        remainingWithdrawnCents: null,
        paymentMatter: "表外直付",
        amountCalculationExplanation: "按表外合同直付",
        createdAt: updatedAt,
        updatedAt
      },
      { id: "pending-fact-1" }
    ).getDetail("pr-aff-read", ["proj-1"], "director-1");

    expect(affiliateWithPending.remainderWithdrawalContext).toBeUndefined();
    expect(
      affiliateWithPending.availableActions.find((a) => a.key === "withdraw_remainder")
    ).toMatchObject({
      enabled: false,
      disabledReason: expect.stringContaining("待确认的实付记录")
    });

    const affiliateWithdrawn = await buildReadService(
      {
        id: "pr-aff-withdrawn",
        code: "FK-AFF-WD",
        projectId: "proj-1",
        contractId: null,
        contractVersionId: null,
        paymentTermsVersionId: null,
        paymentTermsStageId: null,
        settlementId: null,
        signedSettlementId: null,
        affiliateContractFactId: "aff-c-1",
        affiliateContractLedgerId: "aff-ledger-1",
        affiliateSettlementFactId: null,
        sourceType: "affiliate_direct_payment",
        paymentSubjectType: "affiliate",
        contractDueBasis: null,
        status: "approved_pending_payment",
        requestedAmountCents: 60_000n,
        approvedAmountCents: 60_000n,
        paidAmountCents: 0n,
        remainingWithdrawnCents: 60_000n,
        paymentMatter: "表外直付",
        amountCalculationExplanation: "按表外合同直付",
        createdAt: updatedAt,
        updatedAt
      },
      null
    ).getDetail("pr-aff-withdrawn", ["proj-1"], "director-1");

    expect(affiliateWithdrawn.remainderWithdrawalContext).toBeUndefined();
    expect(
      affiliateWithdrawn.chainLinks.some((link) =>
        link.label.includes("登记施工企业实付")
      )
    ).toBe(false);
  });
});
