import { ConflictException, ForbiddenException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { buildFundAccountHistoryDetails } from "./fund-account-history-details";
import { FundPrincipalReturnService } from "./fund-principal-return.service";

function buildReversePaymentFixture(options?: {
  actorRoles?: string[];
  accountKind?: "company" | "public_cash";
  custodianId?: string | null;
  paymentStatus?: "confirmed" | "reversed";
  hasSubsequentCorrection?: boolean;
  hasPendingReview?: boolean;
  applicationStatus?: "paid" | "partially_paid";
  approvedYuan?: string;
  paidYuan?: string;
  paymentAmountYuan?: string;
}) {
  const actorRoles = options?.actorRoles ?? ["finance_director"];
  const accountKind = options?.accountKind ?? "company";
  const scopeKey = accountKind === "public_cash" ? "public_cash" : "company:co-a";
  const paymentAmount = new Prisma.Decimal(options?.paymentAmountYuan ?? "200.0000");
  const application = {
    id: "app-1",
    sourceKind: "advance_receipt",
    sourceId: "adv-1",
    projectId: "proj-1",
    contributorName: "张三",
    status: options?.applicationStatus ?? "paid",
    approvedYuan: new Prisma.Decimal(options?.approvedYuan ?? "200.0000"),
    paidYuan: new Prisma.Decimal(options?.paidYuan ?? "200.0000"),
    revision: 3
  };
  const payment = {
    id: "pay-1",
    applicationId: "app-1",
    accountId: "acc-1",
    scopeKey,
    previousRegistrationId: "reg-1",
    registrationId: "reg-2",
    amountYuan: paymentAmount,
    paidOn: "2026-12-15",
    evidenceReference: "回单-001",
    paidByUserId: "u-cashier",
    status: options?.paymentStatus ?? "confirmed",
    allocations: [
      { paymentId: "pay-1", sourceBatchId: "sb-v1-a", amountYuan: new Prisma.Decimal("120.0000") },
      { paymentId: "pay-1", sourceBatchId: "sb-v1-b", amountYuan: new Prisma.Decimal("80.0000") }
    ],
    registration: { id: "reg-2", version: 2 }
  };

  let createdCommand: Record<string, unknown> | null = null;
  const createdRegs: Array<Record<string, unknown>> = [];
  let createdBatches: Array<Record<string, unknown>> = [];
  let updatedPayment: Record<string, unknown> | null = null;
  let updatedApp: Record<string, unknown> | null = null;

  const currentConfirmedReg = {
    id: "reg-3",
    accountId: "acc-1",
    version: 3,
    status: "confirmed",
    asOfDate: "2026-12-10",
    balanceYuan: new Prisma.Decimal("800.0000"),
    coveredExecutionIds: [],
    sources: [
      {
        id: "sb-v3-a",
        lineNo: 1,
        sourceStatus: "known",
        sourceName: "自有资金A",
        projectStatus: "company_daily",
        projectId: null,
        amountYuan: new Prisma.Decimal("500.0000")
      },
      {
        id: "sb-v3-b",
        lineNo: 2,
        sourceStatus: "known",
        sourceName: "自有资金B",
        projectStatus: "project",
        projectId: "proj-1",
        amountYuan: new Prisma.Decimal("300.0000")
      }
    ]
  };

  const tx = {
    user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
    userPosition: {
      findMany: jest.fn().mockResolvedValue(actorRoles.map((_role, idx) => ({ positionId: `pos-${idx}` })))
    },
    position: {
      findMany: jest.fn().mockResolvedValue(actorRoles.map((role, idx) => ({ id: `pos-${idx}`, key: role })))
    },
    registeredPrincipalReturnCommand: {
      findUnique: jest.fn().mockImplementation(async () => createdCommand),
      create: jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
        createdCommand = data;
        return data;
      })
    },
    registeredPrincipalReturnApplication: {
      findUnique: jest.fn().mockResolvedValue(application),
      update: jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
        updatedApp = { ...application, ...data, revision: application.revision + 1 };
        return updatedApp;
      })
    },
    registeredPrincipalReturnPayment: {
      findFirst: jest.fn().mockResolvedValue(payment),
      update: jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
        updatedPayment = { ...payment, ...data };
        return updatedPayment;
      })
    },
    registeredFundAccount: {
      findUnique: jest.fn().mockResolvedValue({
        id: "acc-1",
        scopeKey,
        kind: accountKind,
        company: accountKind === "company" ? { isActive: true } : null,
        publicCashCustody:
          accountKind === "public_cash"
            ? { currentCustodianId: options?.custodianId ?? "u-comp" }
            : null
      }),
      update: jest.fn().mockResolvedValue({ id: "acc-1" })
    },
    fundAccountBalanceRegistration: {
      findFirst: jest.fn().mockImplementation(async ({ where }: { where?: { status?: string; kind?: string } }) => {
        if (where?.status === "pending_review") {
          return options?.hasPendingReview ? { id: "reg-pending" } : null;
        }
        if (where?.kind === "correction") {
          return options?.hasSubsequentCorrection ? { id: "reg-corr" } : null;
        }
        return currentConfirmedReg;
      }),
      findFirstOrThrow: jest.fn().mockResolvedValue({ id: "reg-3", version: 3 }),
      create: jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
        const rec = { id: "reg-rev-1", ...data };
        createdRegs.push(rec);
        return rec;
      })
    },
    fundAccountSourceBatch: {
      findMany: jest.fn().mockImplementation(async ({ where }: { where?: { registrationId?: string } }) => {
        if (where?.registrationId === "reg-2") {
          return [
            { id: "sb-v2-a", previousSourceBatchId: "sb-v1-a" },
            { id: "sb-v2-b", previousSourceBatchId: "sb-v1-b" }
          ];
        }
        return [
          { id: "sb-v2-a", previousSourceBatchId: "sb-v1-a" },
          { id: "sb-v2-b", previousSourceBatchId: "sb-v1-b" },
          { id: "sb-v3-a", previousSourceBatchId: "sb-v2-a" },
          { id: "sb-v3-b", previousSourceBatchId: "sb-v2-b" }
        ];
      }),
      createMany: jest.fn().mockImplementation(async ({ data }: { data: Array<Record<string, unknown>> }) => {
        createdBatches = data;
        return { count: data.length };
      })
    },
    $executeRaw: jest.fn().mockResolvedValue(1),
    $queryRaw: jest.fn().mockResolvedValue([{ id: "app-1" }])
  };

  const prisma = {
    $transaction: jest.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx))
  };
  const auth = { confirmPassword: jest.fn().mockResolvedValue(undefined) };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const service = new FundPrincipalReturnService(prisma as never, auth as never, audit as never);

  return {
    service,
    tx,
    auth,
    audit,
    getCreatedRegs: () => createdRegs,
    getCreatedBatches: () => createdBatches,
    getUpdatedPayment: () => updatedPayment,
    getUpdatedApp: () => updatedApp,
    getCreatedCommand: () => createdCommand
  };
}

describe("FundPrincipalReturnService - reversePayment & ledger mapping", () => {
  it("reverses a company principal return payment, restores balance/descendant batches, reverts application status and records audit", async () => {
    const fixture = buildReversePaymentFixture({
      actorRoles: ["finance_director"],
      accountKind: "company",
      applicationStatus: "paid",
      approvedYuan: "200.0000",
      paidYuan: "200.0000",
      paymentAmountYuan: "200.0000"
    });

    const receipt = await fixture.service.reversePayment("u-fd", "app-1", "pay-1", {
      expectedRevision: 3,
      expectedRegistrationId: "reg-3",
      reason: "银行退票需重付",
      confirmationPassword: "secret",
      idempotencyKey: "11111111-1111-4111-8111-111111111111"
    });

    expect(receipt).toEqual({
      status: "recorded",
      idempotencyKey: "11111111-1111-4111-8111-111111111111",
      applicationId: "app-1",
      paymentId: "pay-1"
    });
    expect(fixture.auth.confirmPassword).toHaveBeenCalledWith("u-fd", "secret", fixture.tx);
    expect(fixture.getCreatedRegs()).toHaveLength(1);
    expect(fixture.getCreatedRegs()[0]).toMatchObject({
      kind: "principal_return_reversal",
      status: "confirmed",
      accountId: "acc-1",
      previousRegistrationId: "reg-3",
      version: 4
    });
    expect((fixture.getCreatedRegs()[0]!.balanceYuan as Prisma.Decimal).toFixed(4)).toBe("1000.0000");

    const batches = fixture.getCreatedBatches();
    expect(batches).toHaveLength(2);
    expect((batches[0]!.amountYuan as Prisma.Decimal).toFixed(4)).toBe("620.0000");
    expect((batches[1]!.amountYuan as Prisma.Decimal).toFixed(4)).toBe("380.0000");

    expect(fixture.getUpdatedPayment()).toMatchObject({
      status: "reversed",
      reversedByUserId: "u-fd",
      reversalReason: "银行退票需重付",
      reversalRegistrationId: "reg-rev-1"
    });
    expect(fixture.getUpdatedApp()).toMatchObject({
      status: "approved"
    });
    expect((fixture.getUpdatedApp()!.paidYuan as Prisma.Decimal).toFixed(4)).toBe("0.0000");
    expect(fixture.getCreatedCommand()).toMatchObject({
      action: "reverse_payment",
      paymentId: "pay-1",
      applicationId: "app-1",
      applicationRevision: 4
    });
    expect(fixture.audit.record).toHaveBeenCalledWith(
      fixture.tx,
      expect.objectContaining({
        action: "fund_account.principal_return.reverse_payment",
        businessId: "app-1"
      })
    );
  });

  it("reverts partially_paid application status correctly when partial payment remains", async () => {
    const fixture = buildReversePaymentFixture({
      actorRoles: ["finance_director"],
      applicationStatus: "paid",
      approvedYuan: "500.0000",
      paidYuan: "500.0000",
      paymentAmountYuan: "200.0000"
    });

    await fixture.service.reversePayment("u-fd", "app-1", "pay-1", {
      expectedRevision: 3,
      reason: "第二笔录错冲销",
      confirmationPassword: "secret",
      idempotencyKey: "22222222-2222-4222-8222-222222222222"
    });

    expect(fixture.getUpdatedApp()).toMatchObject({ status: "partially_paid" });
    expect((fixture.getUpdatedApp()!.paidYuan as Prisma.Decimal).toFixed(4)).toBe("300.0000");
  });

  it("allows active comprehensive_director custodian to reverse public_cash principal return payment", async () => {
    const fixture = buildReversePaymentFixture({
      actorRoles: ["comprehensive_director"],
      accountKind: "public_cash",
      custodianId: "u-comp"
    });

    const receipt = await fixture.service.reversePayment("u-comp", "app-1", "pay-1", {
      expectedRevision: 3,
      reason: "公共现金归还录重",
      confirmationPassword: "secret",
      idempotencyKey: "33333333-3333-4333-8333-333333333333"
    });

    expect(receipt.status).toBe("recorded");
    expect(fixture.getCreatedRegs()[0]).toMatchObject({ kind: "principal_return_reversal" });
  });

  it("blocks comprehensive_director from reversing company bank principal return payment", async () => {
    const fixture = buildReversePaymentFixture({
      actorRoles: ["comprehensive_director"],
      accountKind: "company"
    });

    await expect(
      fixture.service.reversePayment("u-comp", "app-1", "pay-1", {
        expectedRevision: 3,
        reason: "越权测试",
        confirmationPassword: "secret",
        idempotencyKey: "44444444-4444-4444-8444-444444444444"
      })
    ).rejects.toThrow(ForbiddenException);
  });

  it("blocks non-custodian comprehensive_director from reversing public_cash payment", async () => {
    const fixture = buildReversePaymentFixture({
      actorRoles: ["comprehensive_director"],
      accountKind: "public_cash",
      custodianId: "u-other-comp"
    });

    await expect(
      fixture.service.reversePayment("u-comp", "app-1", "pay-1", {
        expectedRevision: 3,
        reason: "非在任保管人测试",
        confirmationPassword: "secret",
        idempotencyKey: "55555555-5555-4555-8555-555555555555"
      })
    ).rejects.toThrow(ForbiddenException);
  });

  it("blocks reversal when a subsequent confirmed correction registration exists", async () => {
    const fixture = buildReversePaymentFixture({
      actorRoles: ["finance_director"],
      hasSubsequentCorrection: true
    });

    await expect(
      fixture.service.reversePayment("u-fd", "app-1", "pay-1", {
        expectedRevision: 3,
        reason: "跨更正测试",
        confirmationPassword: "secret",
        idempotencyKey: "66666666-6666-4666-8666-666666666666"
      })
    ).rejects.toThrow(ConflictException);
    expect(fixture.tx.fundAccountBalanceRegistration.create).not.toHaveBeenCalled();
  });

  it("maps principal_return_reversal and expense_payment_reversal in fund-account-history-details", async () => {
    const mockTx = {
      registeredPrincipalReturnPayment: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "prp-1",
            applicationId: "pr-app-1",
            registrationId: "reg-pr-1",
            reversalRegistrationId: "reg-pr-rev-1",
            reversalReason: "退票冲销",
            reversedAt: new Date("2026-12-17T08:00:00Z"),
            amountYuan: new Prisma.Decimal("200.0000"),
            paidOn: "2026-12-16",
            evidenceReference: "回单-1",
            paidByUserId: "u-1"
          }
        ])
      },
      registeredPrincipalReturnApplication: {
        findMany: jest.fn().mockResolvedValue([
          { id: "pr-app-1", projectId: "proj-1", contributorName: "张三", reason: "归还垫资" }
        ])
      },
      expenseClaimPaymentExecution: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "exp-exec-1",
            expenseClaimId: "exp-claim-1",
            paymentBatchId: null,
            amountCents: 15000n,
            paidAt: new Date("2026-12-16T00:00:00Z"),
            note: null,
            recordedByUserId: "u-1",
            reversalRegistrationId: "reg-exp-rev-1",
            reversalReason: "录错金额重付",
            reversedAt: new Date("2026-12-17T09:00:00Z")
          }
        ])
      },
      expenseClaim: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "exp-claim-1",
            code: "BX-2026-001",
            claimType: "reimbursement",
            projectId: "proj-1",
            reason: "差旅费报销",
            payeeNameSnapshot: "李四",
            applicantNameSnapshot: "李四"
          }
        ])
      },
      project: {
        findMany: jest.fn().mockResolvedValue([{ id: "proj-1", name: "一号项目" }])
      }
    };

    const result = await buildFundAccountHistoryDetails({
      tx: mockTx as never,
      persisted: [
        {
          id: "acc-1",
          scopeKey: "company:co-a",
          kind: "company",
          companyEntityId: "co-a",
          registrations: [
            {
              id: "reg-open",
              accountId: "acc-1",
              version: 1,
              kind: "opening",
              status: "confirmed",
              previousRegistrationId: null,
              approvalInstanceId: null,
              balanceYuan: new Prisma.Decimal("1000.0000"),
              coveredExecutionIds: [],
              transferId: null,
              asOfDate: "2026-12-10",
              evidenceReference: "期初",
              reconciliationNote: "期初",
              reason: "期初",
              idempotencyKey: "k-open",
              payloadFingerprint: "0".repeat(64),
              createdByUserId: "u-1",
              confirmedByUserId: "u-1",
              confirmedAt: new Date("2026-12-10T01:00:00Z"),
              reviewNote: null,
              closedByUserId: null,
              closedAt: null,
              closeReason: null,
              createdAt: new Date("2026-12-10T01:00:00Z"),
              sources: []
            },
            {
              id: "reg-pr-rev-1",
              accountId: "acc-1",
              version: 2,
              kind: "principal_return_reversal",
              status: "confirmed",
              previousRegistrationId: "reg-open",
              approvalInstanceId: null,
              balanceYuan: new Prisma.Decimal("1200.0000"),
              coveredExecutionIds: [],
              transferId: null,
              asOfDate: "2026-12-10",
              evidenceReference: "回单-1",
              reconciliationNote: "本金归还实付冲销回补",
              reason: "本金归还实付冲销回补：退票冲销",
              idempotencyKey: "k-pr-rev",
              payloadFingerprint: "1".repeat(64),
              createdByUserId: "u-fd",
              confirmedByUserId: "u-fd",
              confirmedAt: new Date("2026-12-17T08:00:00Z"),
              reviewNote: null,
              closedByUserId: null,
              closedAt: null,
              closeReason: null,
              createdAt: new Date("2026-12-17T08:00:00Z"),
              sources: []
            },
            {
              id: "reg-exp-rev-1",
              accountId: "acc-1",
              version: 3,
              kind: "expense_payment_reversal",
              status: "confirmed",
              previousRegistrationId: "reg-pr-rev-1",
              approvalInstanceId: null,
              balanceYuan: new Prisma.Decimal("1350.0000"),
              coveredExecutionIds: [],
              transferId: null,
              asOfDate: "2026-12-10",
              evidenceReference: "BX-2026-001",
              reconciliationNote: "常规报销实付冲销回补",
              reason: "报销实付冲销回补：录错金额重付",
              idempotencyKey: "k-exp-rev",
              payloadFingerprint: "2".repeat(64),
              createdByUserId: "u-fd",
              confirmedByUserId: "u-fd",
              confirmedAt: new Date("2026-12-17T09:00:00Z"),
              reviewNote: null,
              closedByUserId: null,
              closedAt: null,
              closeReason: null,
              createdAt: new Date("2026-12-17T09:00:00Z"),
              sources: []
            }
          ]
        }
      ],
      scopes: [{ scopeKey: "company:co-a", name: "甲公司对公户", companyEntityId: "co-a", kind: "company", active: true }],
      companies: [{ id: "co-a", name: "甲公司" }],
      availableByAccount: new Map(),
      approvalLogs: [],
      actorName: () => "财务主管",
      validPending: new Set(),
      reviewable: new Set(),
      reviewerAvailable: true,
      roles: ["finance_director"],
      actorUserId: "u-fd"
    });

    const entries = result.ledgerEntriesByScope.get("company:co-a") ?? [];
    const prRev = entries.find((e) => e.registrationId === "reg-pr-rev-1");
    const expRev = entries.find((e) => e.registrationId === "reg-exp-rev-1");

    expect(prRev).toMatchObject({
      businessKind: "principal_return_reversal",
      businessKindLabel: "本金归还冲销回补",
      direction: "inflow",
      changeYuan: "+200.0000",
      payerName: "张三",
      payeeName: "甲公司对公户",
      reason: "退票冲销"
    });
    expect(expRev).toMatchObject({
      businessKind: "expense_payment_reversal",
      businessKindLabel: "报销实付冲销回补",
      direction: "inflow",
      changeYuan: "+150.0000",
      payerName: "李四",
      payeeName: "甲公司对公户",
      reason: "录错金额重付",
      businessCode: "BX-2026-001"
    });
  });
});
