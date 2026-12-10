import { ForbiddenException } from "@nestjs/common";
import { ApprovalRiskSummaryService } from "./approval-risk-summary.service";

describe("ApprovalRiskSummaryService", () => {
  it("computes payment 1-screen risk summary with over-budget danger, missing invoice, bank mismatch, and duplicate radar", async () => {
    const prisma = {
      paymentRequest: {
        findUnique: jest.fn().mockResolvedValue({
          id: "pr-1",
          projectId: "proj-1",
          contractId: "c-1",
          contractVersionId: "v-1",
          settlementId: "s-1",
          signedSettlementId: null,
          code: "FK-2026-018",
          status: "approval_pending",
          sourceType: "settlement",
          requestedAmountCents: 6000000n, // 60,000
          approvedAmountCents: null,
          paidAmountCents: 0n,
          paymentMatter: "钢筋进度款"
        }),
        findMany: jest.fn().mockResolvedValue([
          {
            id: "pr-old",
            status: "paid",
            requestedAmountCents: 5000000n,
            approvedAmountCents: 5000000n,
            paidAmountCents: 5000000n // 50,000 paid
          }
        ])
      },
      project: { findUnique: jest.fn().mockResolvedValue({ name: "昆明示范项目" }) },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "c-1",
          code: "HT-2026-001",
          name: "钢筋合同",
          counterparty: "昆明钢铁公司"
        })
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "v-1",
          amountCents: 10000000n, // 100,000
          amountLimitType: "capped",
          status: "effective",
          draftData: {}
        })
      },
      settlement: {
        findMany: jest.fn().mockResolvedValue([
          { amountCents: 10000000n, payableAmountCents: 10000000n } // 100,000 settled
        ])
      },
      invoiceRecord: { findMany: jest.fn().mockResolvedValue([]) },
      contractPartySnapshot: {
        findMany: jest.fn().mockResolvedValue([
          {
            roleKey: "party_b",
            snapshot: {
              name: "昆明钢铁公司",
              bankAccountName: "张某个人代收",
              bankName: "工商银行昆明分行",
              bankAccount: "6222021234567890"
            }
          }
        ])
      }
    };
    const visibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"]),
      effectiveRoleScopes: jest.fn().mockResolvedValue({ globalRoleKeys: ["chairman"], projectRoleKeys: [] })
    };
    const duplicateRadar = {
      check: jest.fn().mockResolvedValue({
        hasDuplicates: true,
        fileHashMatches: [],
        nearDuplicateMatches: [
          {
            matchKind: "near_duplicate_30d",
            businessType: "payment_request",
            businessId: "pr-dup",
            businessCode: "FK-2026-015",
            counterpartyName: "昆明钢铁公司",
            amountCents: "6000000",
            statusLabel: "审批中",
            occurredAt: "2026-12-08T00:00:00.000Z",
            daysApart: 2,
            reason: "近 30 天内存在同金额付款单"
          }
        ]
      })
    };

    const service = new ApprovalRiskSummaryService(prisma as never, visibility as never, duplicateRadar as never);
    const result = await service.getRiskSummary("user-chair", "payment_request", "pr-1");

    expect(result.overallRiskLevel).toBe("danger");
    expect(result.amountCents).toBe("6000000");
    expect(result.counterparty?.bankNameMismatch).toBe(true);
    expect(result.completeness.invoiceStatus).toBe("missing");
    expect(result.riskFlags.map((f) => f.code)).toEqual(
      expect.arrayContaining(["over_budget", "missing_invoice", "bank_account_mismatch", "duplicate_warning"])
    );
    expect(result.progress?.percent).toBe(110);
  });

  it("blocks unauthorized project viewers with 403 Forbidden without leaking balances", async () => {
    const prisma = {
      paymentRequest: {
        findUnique: jest.fn().mockResolvedValue({
          id: "pr-secret",
          projectId: "proj-secret",
          contractId: null,
          contractVersionId: null,
          settlementId: null,
          signedSettlementId: null,
          code: "FK-SECRET",
          status: "approval_pending",
          sourceType: "settlement",
          requestedAmountCents: 10000n,
          approvedAmountCents: null,
          paidAmountCents: 0n,
          paymentMatter: "保密"
        })
      }
    };
    const visibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"]),
      effectiveRoleScopes: jest.fn().mockResolvedValue({ globalRoleKeys: [], projectRoleKeys: [] })
    };
    const duplicateRadar = { check: jest.fn() };
    const service = new ApprovalRiskSummaryService(prisma as never, visibility as never, duplicateRadar as never);

    await expect(service.getRiskSummary("user-1", "payment_request", "pr-secret")).rejects.toThrow(ForbiddenException);
  });

  it("computes expense claim summary with missing-receipt risk and net payable calculation", async () => {
    const prisma = {
      expenseClaim: {
        findUnique: jest.fn().mockResolvedValue({
          id: "bx-1",
          code: "BX-2026-005",
          claimType: "reimbursement",
          status: "approval_pending",
          projectId: "proj-1",
          applicantUserId: "u-emp",
          handledByUserId: "u-emp",
          applicantNameSnapshot: "小王",
          companyEntityNameSnapshot: "昆明建工",
          reason: "差旅费报销",
          requestedAmountCents: 350000n,
          loanOffsetAmountCents: 100000n,
          companyPayableAmountCents: 250000n,
          fundedAmountCents: 0n,
          payeeNameSnapshot: "小王",
          payeeAccountNameSnapshot: "小王",
          payeeBankNameSnapshot: "建设银行",
          payeeBankAccountSnapshot: "62170001"
        })
      },
      project: { findUnique: jest.fn().mockResolvedValue({ name: "昆明示范项目" }) },
      expenseClaimLine: {
        findMany: jest.fn().mockResolvedValue([
          { evidenceType: "none", receiptCount: 0, noEvidenceReason: "小额打车无票" }
        ])
      },
      expenseClaimAttachment: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const visibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"]),
      effectiveRoleScopes: jest.fn().mockResolvedValue({ globalRoleKeys: ["finance_director"], projectRoleKeys: [] })
    };
    const duplicateRadar = {
      check: jest.fn().mockResolvedValue({ hasDuplicates: false, fileHashMatches: [], nearDuplicateMatches: [] })
    };

    const service = new ApprovalRiskSummaryService(prisma as never, visibility as never, duplicateRadar as never);
    const result = await service.getRiskSummary("u-fin", "expense_claim", "bx-1");

    expect(result.overallRiskLevel).toBe("warning");
    expect(result.completeness.invoiceStatus).toBe("missing");
    expect(result.counterparty?.bankNameMismatch).toBe(false);
    expect(result.metrics.find((m) => m.key === "company_payable")?.valueCents).toBe("250000");
  });
});
