import { Prisma } from "@prisma/client";
import { LoanLedgerService } from "./loan-ledger.service";

const D = (v: string) => new Prisma.Decimal(v);

function makePrisma(overrides: Record<string, unknown> = {}) {
  const tx: Record<string, unknown> = {
    user: {
      findUnique: jest.fn().mockResolvedValue({ id: "u-actor", isActive: true }),
      findMany: jest.fn().mockResolvedValue([])
    },
    userPosition: {
      findMany: jest.fn().mockResolvedValue([{ positionId: "pos-fd" }])
    },
    position: {
      findMany: jest.fn().mockResolvedValue([{ id: "pos-fd", key: "finance_director" }])
    },
    outboundLoan: { findMany: jest.fn().mockResolvedValue([]) },
    outboundLoanDisbursement: { findMany: jest.fn().mockResolvedValue([]) },
    outboundLoanRepayment: { findMany: jest.fn().mockResolvedValue([]) },
    paymentExecutionOutboundLoanOffset: { findMany: jest.fn().mockResolvedValue([]) },
    outboundLoanWriteOff: { findMany: jest.fn().mockResolvedValue([]) },
    loanBilateralOffsetRecord: { findMany: jest.fn().mockResolvedValue([]) },
    employeeProjectLoanAccount: { findMany: jest.fn().mockResolvedValue([]) },
    expenseClaim: { findMany: jest.fn().mockResolvedValue([]) },
    registeredFundAdvanceReceipt: { findMany: jest.fn().mockResolvedValue([]) },
    registeredPaymentProjectAdvance: { findMany: jest.fn().mockResolvedValue([]) },
    registeredPaymentProjectAdvanceAdjustment: { findMany: jest.fn().mockResolvedValue([]) },
    registeredPrincipalReturnApplication: { findMany: jest.fn().mockResolvedValue([]) },
    principalRepaymentBackfillRecord: { findMany: jest.fn().mockResolvedValue([]) },
    companyEntity: { findMany: jest.fn().mockResolvedValue([]) },
    companyTransfer: { findMany: jest.fn().mockResolvedValue([]) },
    companyTransferEvent: { findMany: jest.fn().mockResolvedValue([]) },
    registeredCompanyTransferExecution: { findMany: jest.fn().mockResolvedValue([]) },
    project: { findMany: jest.fn().mockResolvedValue([]) },
    approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
    ...overrides
  };
  return {
    tx,
    prisma: {
      $transaction: jest.fn(async (fn: (client: typeof tx) => unknown) => fn(tx))
    }
  };
}

describe("PR-2B LoanLedgerService regressions", () => {
  it("keeps inactive own company (isActive=false) advances in internal isolation bucket without polluting external payableTotalYuan", async () => {
    const { prisma } = makePrisma({
      companyEntity: {
        findMany: jest.fn().mockResolvedValue([
          { id: "co-inactive", isActive: false },
          { id: "co-active", isActive: true }
        ])
      },
      registeredFundAdvanceReceipt: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "adv-inactive-own",
            code: "DZ-INACTIVE",
            status: "confirmed",
            reversedAt: null,
            openingTreatment: "included_in_opening",
            contributorKind: "company",
            contributorId: "co-inactive",
            contributorKey: "company:co-inactive",
            contributorNameSnapshot: "已停用关联公司",
            amountYuan: D("50000.0000"),
            historicalRepaymentStatus: "unrepaid",
            historicalRepaidYuan: D("0.0000"),
            receivedOn: "2026-09-01",
            createdAt: new Date("2026-09-01T00:00:00Z"),
            projectId: null,
            project: null,
            account: { scopeKey: "company:co-active", kind: "company", company: { name: "甲公司" } }
          },
          {
            id: "adv-external",
            code: "DZ-EXT",
            status: "confirmed",
            reversedAt: null,
            openingTreatment: "included_in_opening",
            contributorKind: "person",
            contributorId: null,
            contributorKey: "person:外部出资人",
            contributorNameSnapshot: "外部出资人",
            amountYuan: D("20000.0000"),
            historicalRepaymentStatus: "unrepaid",
            historicalRepaidYuan: D("0.0000"),
            receivedOn: "2026-09-02",
            createdAt: new Date("2026-09-02T00:00:00Z"),
            projectId: null,
            project: null,
            account: { scopeKey: "company:co-active", kind: "company", company: { name: "甲公司" } }
          }
        ])
      }
    });

    const service = new LoanLedgerService(prisma as never);
    const summary = await service.summary("u-actor", { asOf: "2026-12-15" });
    expect(summary.payableTotalYuan).toBe("20000.0000");
    expect(summary.inboundAdvanceNetRemainingYuan).toBe("20000.0000");
    expect(summary.internalCompanyAdvanceSummary.netRemainingPrincipalYuan).toBe("50000.0000");
  });

  it("isolates other users' transfer drafts and abandoned transfers, and labels short-closed V2 transfers accurately", async () => {
    const { prisma } = makePrisma({
      companyTransfer: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "tr-other-draft",
            code: "HZ-DRAFT-OTHER",
            kind: "loan",
            protocolVersion: 2,
            status: "draft",
            applicantUserId: "u-someone-else",
            sourceCompanyId: "co-a",
            destinationCompanyId: "co-b",
            repaymentDebtorCompanyId: null,
            sourceProjectId: null,
            destinationProjectId: null,
            originalTransferId: null,
            amountCents: 100000n,
            voidedRemainingAmountCents: 0n,
            requiresParallelRepaymentApproval: false,
            reason: "他人未提交草稿",
            frozenParties: { source: { name: "甲公司" }, destination: { name: "乙公司" } },
            createdAt: new Date("2026-12-10T00:00:00Z")
          },
          {
            id: "tr-own-draft",
            code: "HZ-DRAFT-OWN",
            kind: "loan",
            protocolVersion: 2,
            status: "draft",
            applicantUserId: "u-actor",
            sourceCompanyId: "co-a",
            destinationCompanyId: "co-b",
            repaymentDebtorCompanyId: null,
            sourceProjectId: null,
            destinationProjectId: null,
            originalTransferId: null,
            amountCents: 100000n,
            voidedRemainingAmountCents: 0n,
            requiresParallelRepaymentApproval: false,
            reason: "本人草稿",
            frozenParties: { source: { name: "甲公司" }, destination: { name: "乙公司" } },
            createdAt: new Date("2026-12-11T00:00:00Z")
          },
          {
            id: "tr-abandoned",
            code: "HZ-ABANDONED",
            kind: "loan",
            protocolVersion: 2,
            status: "abandoned",
            applicantUserId: "u-actor",
            sourceCompanyId: "co-a",
            destinationCompanyId: "co-b",
            repaymentDebtorCompanyId: null,
            sourceProjectId: null,
            destinationProjectId: null,
            originalTransferId: null,
            amountCents: 100000n,
            voidedRemainingAmountCents: 100000n,
            requiresParallelRepaymentApproval: false,
            reason: "已放弃单",
            frozenParties: { source: { name: "甲公司" }, destination: { name: "乙公司" } },
            createdAt: new Date("2026-12-11T00:00:00Z")
          },
          {
            id: "tr-v2-short-closed",
            code: "HZ-SHORT-CLOSED",
            kind: "loan",
            protocolVersion: 2,
            status: "approved",
            applicantUserId: "u-someone-else",
            sourceCompanyId: "co-a",
            destinationCompanyId: "co-b",
            repaymentDebtorCompanyId: null,
            sourceProjectId: null,
            destinationProjectId: null,
            originalTransferId: null,
            amountCents: 100000n,
            voidedRemainingAmountCents: 40000n,
            requiresParallelRepaymentApproval: false,
            reason: "短结清互转",
            frozenParties: { source: { name: "甲公司" }, destination: { name: "乙公司" } },
            createdAt: new Date("2026-12-12T00:00:00Z")
          }
        ])
      },
      registeredCompanyTransferExecution: {
        findMany: jest.fn().mockResolvedValue([
          { transferId: "tr-v2-short-closed", status: "confirmed", amountCents: 60000n }
        ])
      }
    });

    const service = new LoanLedgerService(prisma as never);
    const res = await service.companyTransfers("u-actor", {});
    const ids = res.items.map((item) => item.id);
    expect(ids).not.toContain("tr-other-draft");
    expect(ids).not.toContain("tr-abandoned");
    expect(ids).toContain("tr-own-draft");
    expect(ids).toContain("tr-v2-short-closed");

    expect(res.items.find((i) => i.id === "tr-own-draft")?.statusLabel).toBe("草稿");
    expect(res.items.find((i) => i.id === "tr-v2-short-closed")?.statusLabel).toBe(
      "已按实结清（余款已作废）"
    );
    expect(res.summary.totalRecordCount).toBe(2);
  });

  it("employee loan overdue uses FIFO clearance and ignores historically cleared, abandoned, and undisbursed claims", async () => {
    const { prisma } = makePrisma({
      employeeProjectLoanAccount: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "ela-1",
            userId: "u-emp",
            projectId: "proj-1",
            companyEntityId: null,
            scopeKey: "project:proj-1",
            fundedAmountCents: 300000n, // 1000 old (cleared) + 2000 new (open)
            offsetAmountCents: 100000n,
            repaidAmountCents: 0n,
            reservedOffsetAmountCents: 0n,
            balanceAmountCents: 200000n,
            updatedAt: new Date("2026-12-10T00:00:00Z")
          }
        ])
      },
      expenseClaim: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "claim-old-cleared",
            code: "JK-OLD",
            status: "disbursed",
            projectId: "proj-1",
            companyEntityId: null,
            applicantUserId: "u-emp",
            applicantNameSnapshot: "张员工",
            reason: "历史已清借款",
            requestedAmountCents: 100000n,
            fundedAmountCents: 100000n,
            loanExpectedClearanceAt: new Date("2026-02-01T00:00:00+08:00"),
            createdAt: new Date("2026-01-01T00:00:00Z"),
            updatedAt: new Date("2026-01-15T00:00:00Z")
          },
          {
            id: "claim-abandoned",
            code: "JK-ABANDONED",
            status: "abandoned",
            projectId: "proj-1",
            companyEntityId: null,
            applicantUserId: "u-emp",
            applicantNameSnapshot: "张员工",
            reason: "已放弃借款",
            requestedAmountCents: 50000n,
            fundedAmountCents: 0n,
            loanExpectedClearanceAt: new Date("2026-03-01T00:00:00+08:00"),
            createdAt: new Date("2026-02-10T00:00:00Z"),
            updatedAt: new Date("2026-02-10T00:00:00Z")
          },
          {
            id: "claim-unfunded",
            code: "JK-PENDING",
            status: "approved_pending_payment",
            projectId: "proj-1",
            companyEntityId: null,
            applicantUserId: "u-emp",
            applicantNameSnapshot: "张员工",
            reason: "未放款借款",
            requestedAmountCents: 50000n,
            fundedAmountCents: 0n,
            loanExpectedClearanceAt: new Date("2026-04-01T00:00:00+08:00"),
            createdAt: new Date("2026-03-10T00:00:00Z"),
            updatedAt: new Date("2026-03-10T00:00:00Z")
          },
          {
            id: "claim-new-open",
            code: "JK-NEW",
            status: "disbursed",
            projectId: "proj-1",
            companyEntityId: null,
            applicantUserId: "u-emp",
            applicantNameSnapshot: "张员工",
            reason: "新借款",
            requestedAmountCents: 200000n,
            fundedAmountCents: 200000n,
            loanExpectedClearanceAt: new Date("2026-12-30T00:00:00+08:00"),
            createdAt: new Date("2026-12-10T00:00:00Z"),
            updatedAt: new Date("2026-12-10T00:00:00Z")
          }
        ])
      },
      user: {
        findUnique: jest.fn().mockResolvedValue({ id: "u-actor", isActive: true }),
        findMany: jest.fn().mockResolvedValue([{ id: "u-emp", name: "张员工" }])
      },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "proj-1", name: "一号项目" }]) }
    });

    const service = new LoanLedgerService(prisma as never);
    const res = await service.employeeLoans("u-actor", {}, { asOf: "2026-12-15" });
    expect(res.items[0]).toMatchObject({
      loanAccountId: "ela-1",
      expectedClearanceOn: "2026-12-30",
      isOverdue: false,
      overdueDays: 0
    });
  });
});
