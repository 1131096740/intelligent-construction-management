import { Prisma } from "@prisma/client";
import { PaymentRefundService } from "./payment-refund.service";

function buildRefundFixture(overrides: {
  roles?: string[];
  accountKind?: "company" | "public_cash";
  accountActive?: boolean;
  custodianUserId?: string | null;
  pendingBalanceCorrection?: boolean;
  laterConfirmedBalanceCorrection?: boolean;
  outboundLoanOffset?: {
    id: string;
    code: string;
    counterpartyKey: string;
    borrowerNameSnapshot: string;
    cashPaidCents: bigint;
    offsetAmountCents: bigint;
    isCrossParty: boolean;
    status: string;
  } | null;
  attachedBankFee?: {
    id: string;
    code: string;
    sourceBusinessId: string;
    amountCents: bigint;
    status: string;
  } | null;
  paymentPaidCents?: bigint;
  executionAmountCents?: bigint;
  effectiveAmountCents?: bigint;
  refundedCents?: bigint;
} = {}) {
  const roles = overrides.roles ?? ["finance_staff"];
  const accountKind = overrides.accountKind ?? "company";
  const accountId = "11111111-1111-4111-8111-111111111111";
  const executionId = "22222222-2222-4222-8222-222222222222";
  const paymentPaidCents = overrides.paymentPaidCents ?? 100_000n;
  const executionAmountCents = overrides.executionAmountCents ?? 100_000n;
  const effectiveAmountCents = overrides.effectiveAmountCents ?? executionAmountCents;
  const refundedCents = overrides.refundedCents ?? 0n;

  const currentReg = {
    id: "reg-current",
    accountId,
    version: overrides.laterConfirmedBalanceCorrection ? 3 : 1,
    kind: overrides.laterConfirmedBalanceCorrection ? "correction" : "opening",
    status: "confirmed",
    balanceYuan: new Prisma.Decimal("5000.0000"),
    asOfDate: "2026-11-10",
    coveredExecutionIds: [] as string[],
    sources: [
      {
        id: "src-1",
        registrationId: "reg-current",
        lineNo: 1,
        previousSourceBatchId: null,
        sourceStatus: "known",
        sourceName: "期初",
        projectStatus: "project",
        projectId: "proj-1",
        amountYuan: new Prisma.Decimal("5000.0000")
      }
    ]
  };

  const pendingReg = {
    id: "reg-pending",
    accountId,
    version: 4,
    kind: "correction",
    status: "pending_review",
    balanceYuan: new Prisma.Decimal("4800.0000"),
    asOfDate: "2026-11-12"
  };

  const createdRefunds: Array<Record<string, unknown>> = [];
  const createdRegs: Array<Record<string, unknown>> = [];
  const auditLogs: Array<Record<string, unknown>> = [];

  const tx = {
    user: {
      findUnique: jest.fn().mockResolvedValue({ isActive: true }),
      findMany: jest.fn().mockResolvedValue([
        { id: "actor-1", name: "出纳甲" },
        { id: "exec-user", name: "原经办" }
      ])
    },
    userPosition: {
      findMany: jest.fn().mockResolvedValue(roles.map((_r, i) => ({ positionId: `pos-${i}`, projectId: null })))
    },
    position: {
      findMany: jest.fn().mockResolvedValue(roles.map((r, i) => ({ id: `pos-${i}`, key: r })))
    },
    projectMember: { findMany: jest.fn().mockResolvedValue([]) },
    projectRosterMember: { groupBy: jest.fn().mockResolvedValue([]) },
    project: { findMany: jest.fn().mockResolvedValue([{ id: "proj-1" }]) },
    paymentRequest: {
      findFirst: jest.fn().mockResolvedValue({
        id: "pay-1",
        code: "FK-001",
        projectId: "proj-1",
        contractId: "con-1",
        contractVersionId: "ver-1",
        settlementId: null,
        status: "paid",
        requestedAmountCents: executionAmountCents,
        approvedAmountCents: executionAmountCents,
        paidAmountCents: paymentPaidCents
      }),
      findUniqueOrThrow: jest.fn().mockResolvedValue({
        id: "pay-1",
        code: "FK-001",
        projectId: "proj-1",
        settlementId: null,
        status: "paid",
        requestedAmountCents: executionAmountCents,
        approvedAmountCents: executionAmountCents,
        paidAmountCents: paymentPaidCents
      }),
      update: jest.fn().mockResolvedValue({})
    },
    paymentExecution: {
      findMany: jest.fn().mockResolvedValue([
        {
          id: executionId,
          amountCents: executionAmountCents,
          paidAt: new Date("2026-11-01T00:00:00.000Z"),
          executedByUserId: "exec-user",
          createdAt: new Date("2026-11-01T00:00:00.000Z")
        }
      ]),
      findFirst: jest.fn().mockResolvedValue({
        id: executionId,
        paymentRequestId: "pay-1",
        amountCents: executionAmountCents,
        paidAt: new Date("2026-11-01T00:00:00.000Z"),
        executedByUserId: "exec-user"
      }),
      findUniqueOrThrow: jest.fn().mockResolvedValue({
        id: executionId,
        amountCents: executionAmountCents
      })
    },
    paymentExecutionRefund: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue(null),
      aggregate: jest.fn().mockResolvedValue({ _sum: { amountCents: refundedCents } }),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        createdRefunds.push(data);
        return data;
      })
    },
    paymentExecutionCorrection: {
      findMany: jest.fn().mockResolvedValue([])
    },
    paymentExecutionOutboundLoanOffset: {
      findUnique: jest.fn().mockResolvedValue(overrides.outboundLoanOffset ?? null),
      findMany: jest.fn().mockResolvedValue(
        overrides.outboundLoanOffset
          ? [{ ...overrides.outboundLoanOffset, paymentExecutionId: executionId }]
          : []
      )
    },
    bankFeeRegistration: {
      findMany: jest.fn().mockResolvedValue(overrides.attachedBankFee ? [overrides.attachedBankFee] : [])
    },
    registeredPaymentFunding: {
      findUnique: jest.fn().mockResolvedValue({
        accountId,
        openingTreatment: "not_included",
        balanceRegistrationId: "reg-origin",
        actualPayerKind: accountKind === "public_cash" ? "public_cash" : "participating_company",
        actualPayerSnapshot: accountKind === "public_cash" ? { kind: "public_cash" } : { name: "甲公司" }
      })
    },
    registeredFundAccount: {
      findUnique: jest.fn().mockResolvedValue({
        id: accountId,
        scopeKey: accountKind === "public_cash" ? "public_cash" : "company:comp-1",
        kind: accountKind,
        writeRevision: 1,
        company: accountKind === "company" ? { id: "comp-1", name: "甲公司", isActive: overrides.accountActive ?? true } : null
      }),
      findMany: jest.fn().mockResolvedValue([
        {
          id: accountId,
          scopeKey: accountKind === "public_cash" ? "public_cash" : "company:comp-1",
          kind: accountKind,
          company: accountKind === "company" ? { id: "comp-1", name: "甲公司", isActive: overrides.accountActive ?? true } : null,
          registrations: [
            ...(overrides.pendingBalanceCorrection ? [pendingReg] : []),
            currentReg
          ]
        }
      ]),
      updateMany: jest.fn().mockResolvedValue({ count: 1 })
    },
    publicCashCustody: {
      findUnique: jest.fn().mockResolvedValue(
        overrides.custodianUserId ? { currentCustodianId: overrides.custodianUserId } : null
      )
    },
    fundAccountBalanceRegistration: {
      findUnique: jest.fn().mockResolvedValue({ id: "reg-origin", accountId, version: 1 }),
      findFirst: jest.fn(async ({ where }: { where: { status?: string; kind?: string } }) => {
        if (where.kind === "correction" && where.status === "pending_review") {
          return overrides.pendingBalanceCorrection ? pendingReg : null;
        }
        if (where.kind === "correction" && where.status === "confirmed") {
          return overrides.laterConfirmedBalanceCorrection ? currentReg : null;
        }
        return currentReg;
      }),
      findFirstOrThrow: jest.fn().mockResolvedValue(currentReg),
      findMany: jest.fn().mockResolvedValue([{ id: currentReg.id }]),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        createdRegs.push(data);
        return data;
      })
    },
    fundAccountSourceBatch: {
      findMany: jest.fn().mockResolvedValue(currentReg.sources),
      createMany: jest.fn().mockResolvedValue({ count: 2 })
    },
    registeredFundPaymentAllocation: { findMany: jest.fn().mockResolvedValue([]) },
    registeredFundTransferLine: { findMany: jest.fn().mockResolvedValue([]) },
    $queryRaw: jest.fn(async (sql: Prisma.Sql | TemplateStringsArray) => {
      const text = Array.isArray(sql) ? sql.join(" ") : (sql as Prisma.Sql).strings.join(" ");
      if (text.includes("jg_read_payment_refund_capacity_v1")) {
        return [
          {
            effective_amount: effectiveAmountCents,
            effective_day: new Date("2026-11-01T00:00:00.000Z"),
            refunded_amount: new Prisma.Decimal(refundedCents.toString())
          }
        ];
      }
      return [];
    })
  };

  const prisma = {
    $transaction: jest.fn((fn: (client: typeof tx) => unknown) => fn(tx))
  };
  const audit = {
    record: jest.fn(async (_t: unknown, entry: Record<string, unknown>) => {
      auditLogs.push(entry);
    })
  };

  return {
    tx,
    accountId,
    executionId,
    createdRefunds,
    createdRegs,
    auditLogs,
    service: new PaymentRefundService(prisma as never, audit as never)
  };
}

describe("PaymentRefundService authority, offset cash cap & capability", () => {
  it("allows finance_accountant read-only capability with attached bank fee hint and effective execution info", async () => {
    const targetExecutionId = "22222222-2222-4222-8222-222222222222";
    const { service, executionId } = buildRefundFixture({
      roles: ["finance_accountant"],
      executionAmountCents: 100_000n,
      effectiveAmountCents: 80_000n,
      attachedBankFee: {
        id: "fee-1",
        code: "BF-001",
        sourceBusinessId: targetExecutionId,
        amountCents: 500n,
        status: "confirmed"
      }
    });

    const cap = await service.capability("pay-1", "actor-1");
    expect(cap.canRefund).toBe(false);
    expect(cap.canCorrect).toBe(false);
    expect(cap.canConfirmCorrection).toBe(false);
    expect(cap.refundAccounts).toEqual([]);
    expect(cap.executions[0]).toMatchObject({
      executionId,
      amountCents: "100000",
      effectiveAmountCents: "80000",
      isCorrected: true,
      canCorrectExecution: false,
      canRefundExecution: false,
      attachedBankFee: {
        id: "fee-1",
        code: "BF-001",
        amountCents: "500",
        detailPath: "/资金账户/银行扣费/fee-1"
      }
    });
  });

  it("caps cash refund at cashPaidCents for mixed outbound-loan offset and blocks 0-cash full offset", async () => {
    const mixed = buildRefundFixture({
      roles: ["finance_staff"],
      executionAmountCents: 100_000n,
      effectiveAmountCents: 100_000n,
      outboundLoanOffset: {
        id: "off-1",
        code: "OFF-001",
        counterpartyKey: "person:张三",
        borrowerNameSnapshot: "张三",
        cashPaidCents: 60_000n,
        offsetAmountCents: 40_000n,
        isCrossParty: false,
        status: "confirmed"
      }
    });

    const cap = await mixed.service.capability("pay-1", "actor-1");
    expect(cap.executions[0].refundableCents).toBe("60000");

    await expect(
      mixed.service.recordRefund("pay-1", mixed.executionId, "actor-1", {
        amountCents: "70000",
        receivedAt: "2026-11-05",
        reason: "超现金打款部分退款",
        idempotencyKey: "refund-mixed-over-1"
      })
    ).rejects.toThrow("现金退款累计不得超过实际现金打款 600.00 元");

    const zeroCash = buildRefundFixture({
      roles: ["finance_staff"],
      outboundLoanOffset: {
        id: "off-2",
        code: "OFF-002",
        counterpartyKey: "person:张三",
        borrowerNameSnapshot: "张三",
        cashPaidCents: 0n,
        offsetAmountCents: 100_000n,
        isCrossParty: false,
        status: "confirmed"
      }
    });
    const zeroCap = await zeroCash.service.capability("pay-1", "actor-1");
    expect(zeroCap.executions[0].canRefundExecution).toBe(false);
    expect(zeroCap.executions[0].refundBlockedReason).toContain("全额抵扣对外出借");
    await expect(
      zeroCash.service.recordRefund("pay-1", zeroCash.executionId, "actor-1", {
        amountCents: "10000",
        receivedAt: "2026-11-05",
        reason: "尝试对0元现金全额抵扣退款",
        idempotencyKey: "refund-zero-cash-1"
      })
    ).rejects.toThrow("全额抵扣对外出借（0元打款）");
  });

  it("enforces strict company vs public_cash account authority on refunds", async () => {
    const keeperOnCompany = buildRefundFixture({
      roles: ["comprehensive_director"],
      accountKind: "company"
    });
    await expect(
      keeperOnCompany.service.recordRefund("pay-1", keeperOnCompany.executionId, "actor-1", {
        amountCents: "10000",
        receivedAt: "2026-11-05",
        reason: "综合部主管越权对公退款",
        idempotencyKey: "refund-keeper-company-1"
      })
    ).rejects.toThrow("综合部主管仅限操作公共现金");

    const cashierOnPublicCash = buildRefundFixture({
      roles: ["finance_staff"],
      accountKind: "public_cash",
      custodianUserId: "other-keeper"
    });
    await expect(
      cashierOnPublicCash.service.recordRefund("pay-1", cashierOnPublicCash.executionId, "actor-1", {
        amountCents: "10000",
        receivedAt: "2026-11-05",
        reason: "出纳越权公共现金退款",
        idempotencyKey: "rk-1"
      })
    ).rejects.toThrow("公共现金账户的登记实际退款仅限现任公共现金保管人");
  });

  it("blocks refund when receiving account has pending_review correction, but allows refund after historical confirmed correction", async () => {
    const blocked = buildRefundFixture({
      roles: ["finance_staff"],
      pendingBalanceCorrection: true
    });
    await expect(
      blocked.service.recordRefund("pay-1", blocked.executionId, "actor-1", {
        amountCents: "10000",
        receivedAt: "2026-11-05",
        reason: "待复核余额更正期间退款",
        idempotencyKey: "rk-2"
      })
    ).rejects.toThrow("存在待财务主管复核的余额更正");

    const allowed = buildRefundFixture({
      roles: ["finance_staff"],
      laterConfirmedBalanceCorrection: true
    });
    const res = await allowed.service.recordRefund("pay-1", allowed.executionId, "actor-1", {
      amountCents: "10000",
      receivedAt: "2026-11-15",
      reason: "盘点后今日新到账退款",
      idempotencyKey: "refund-after-confirmed-corr-1"
    });
    expect(res.amountCents).toBe("10000");
    expect(allowed.createdRegs).toHaveLength(1);
    expect(allowed.createdRefunds).toHaveLength(1);
  });
});
