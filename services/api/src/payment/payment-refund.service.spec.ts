import { Prisma } from "@prisma/client";
import { PaymentRefundService } from "./payment-refund.service";
import { PaymentRequestService } from "./payment-request.service";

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
  paymentApprovedCents?: bigint;
  paymentStatus?: string;
  remainingWithdrawnCents?: bigint | null;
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
  const paymentApprovedCents = overrides.paymentApprovedCents ?? executionAmountCents;
  const paymentStatus = overrides.paymentStatus ?? "paid";
  const remainingWithdrawnCents = overrides.remainingWithdrawnCents ?? null;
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
        status: paymentStatus,
        requestedAmountCents: paymentApprovedCents,
        approvedAmountCents: paymentApprovedCents,
        paidAmountCents: paymentPaidCents,
        remainingWithdrawnCents
      }),
      findUniqueOrThrow: jest.fn().mockResolvedValue({
        id: "pay-1",
        code: "FK-001",
        projectId: "proj-1",
        settlementId: null,
        status: paymentStatus,
        requestedAmountCents: paymentApprovedCents,
        approvedAmountCents: paymentApprovedCents,
        paidAmountCents: paymentPaidCents,
        remainingWithdrawnCents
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
    expect(allowed.createdRegs[0].asOfDate).toBe("2026-11-10");
    expect(allowed.createdRefunds).toHaveLength(1);
  });

  it("reduces linked RegisteredPaymentProjectAdvance and reverses InterEntityRelationshipEntry proxy_payment on refund, and blocks negative advance balance (P0-3)", async () => {
    const fixture = buildRefundFixture({
      roles: ["finance_staff"],
      executionAmountCents: 100_000n,
      paymentPaidCents: 100_000n
    });
    const createdAdvanceAdj: Array<Record<string, unknown>> = [];
    const createdProxyRev: Array<Record<string, unknown>> = [];

    (fixture.tx as Record<string, unknown>).registeredPaymentProjectAdvance = {
      findUnique: jest.fn().mockResolvedValue({
        executionId: fixture.executionId,
        projectId: "proj-1",
        accountId: fixture.accountId,
        creditorCompanyId: "comp-1",
        amountCents: 40_000n
      })
    };
    (fixture.tx as Record<string, unknown>).registeredPaymentProjectAdvanceAdjustment = {
      aggregate: jest.fn().mockResolvedValue({ _sum: { amountCents: 0n } }),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        createdAdvanceAdj.push(data);
        return data;
      })
    };
    (fixture.tx as Record<string, unknown>).registeredPrincipalReturnApplication = {
      findMany: jest.fn().mockResolvedValue([])
    };
    (fixture.tx as Record<string, unknown>).interEntityRelationshipEntry = {
      findFirst: jest.fn().mockResolvedValue({
        id: "ier-refund-1",
        entryKind: "proxy_payment",
        direction: "increase",
        status: "confirmed",
        adjustsEntryId: null,
        originalDebtorCompanyId: "comp-debtor",
        creditorCompanyId: "comp-1",
        approvedPayerCompanyId: "comp-debtor",
        debtorSnapshot: { name: "债务公司" },
        creditorSnapshot: { name: "代付公司" },
        approvedPayerSnapshot: { name: "债务公司" },
        projectId: "proj-1",
        contractId: "con-1",
        contractVersionId: "ver-1",
        amountCents: 100_000n
      }),
      aggregate: jest.fn().mockResolvedValue({ _sum: { amountCents: 0n } }),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        createdProxyRev.push(data);
        return data;
      })
    };
    (fixture.tx as Record<string, unknown>).companyTransfer = {
      findMany: jest.fn().mockResolvedValue([])
    };

    const res = await fixture.service.recordRefund("pay-1", fixture.executionId, "actor-1", {
      amountCents: "30000",
      receivedAt: "2026-11-15",
      reason: "供应商部分退款",
      idempotencyKey: "refund-linked-ok-1"
    });
    expect(res.amountCents).toBe("30000");
    expect(createdAdvanceAdj).toHaveLength(1);
    expect(createdAdvanceAdj[0]).toMatchObject({
      executionId: fixture.executionId,
      sourceType: "payment_refund",
      amountCents: 30_000n
    });
    expect(createdProxyRev).toHaveLength(1);
    expect(createdProxyRev[0]).toMatchObject({
      entryKind: "proxy_payment_reversal",
      direction: "decrease",
      adjustsEntryId: "ier-refund-1",
      amountCents: 30_000n
    });

    // Block refund if already-occupied principal return exceeds remaining net effective payment
    const blocked = buildRefundFixture({
      roles: ["finance_staff"],
      executionAmountCents: 100_000n,
      paymentPaidCents: 100_000n
    });
    (blocked.tx as Record<string, unknown>).registeredPaymentProjectAdvance = {
      findUnique: jest.fn().mockResolvedValue({
        executionId: blocked.executionId,
        projectId: "proj-1",
        accountId: blocked.accountId,
        creditorCompanyId: "comp-1",
        amountCents: 80_000n
      })
    };
    (blocked.tx as Record<string, unknown>).registeredPaymentProjectAdvanceAdjustment = {
      aggregate: jest.fn().mockResolvedValue({ _sum: { amountCents: 0n } })
    };
    (blocked.tx as Record<string, unknown>).registeredPrincipalReturnApplication = {
      findMany: jest.fn().mockResolvedValue([
        { status: "paid", requestedYuan: new Prisma.Decimal("800.0000"), approvedYuan: new Prisma.Decimal("800.0000") }
      ])
    };
    await expect(
      blocked.service.recordRefund("pay-1", blocked.executionId, "actor-1", {
        amountCents: "30000", // leaves 700.00 < 800.00 already repaid
        receivedAt: "2026-11-15",
        reason: "退款导致剩余实付低于已还垫资",
        idempotencyKey: "refund-linked-blocked-1"
      })
    ).rejects.toThrow("低于已占用本金归还额度");
  });

  it("sets partially_paid on partial refund and approved_pending_payment on full refund when remainingWithdrawnCents > 0", async () => {
    const partialFixture = buildRefundFixture({
      roles: ["finance_staff"],
      paymentApprovedCents: 100_000n,
      paymentPaidCents: 40_000n,
      paymentStatus: "partially_paid",
      remainingWithdrawnCents: 60_000n,
      executionAmountCents: 40_000n
    });
    await partialFixture.service.recordRefund("pay-1", partialFixture.executionId, "actor-1", {
      amountCents: "10000",
      receivedAt: "2026-11-15",
      reason: "余款撤回后部分退款",
      idempotencyKey: "refund-p1"
    });
    expect(partialFixture.tx.paymentRequest.update).toHaveBeenCalledWith({
      where: { id: "pay-1" },
      data: { paidAmountCents: 30_000n, status: "partially_paid" }
    });

    const fullFixture = buildRefundFixture({
      roles: ["finance_staff"],
      paymentApprovedCents: 100_000n,
      paymentPaidCents: 40_000n,
      paymentStatus: "partially_paid",
      remainingWithdrawnCents: 60_000n,
      executionAmountCents: 40_000n
    });
    await fullFixture.service.recordRefund("pay-1", fullFixture.executionId, "actor-1", {
      amountCents: "40000",
      receivedAt: "2026-11-15",
      reason: "余款撤回后全额退款",
      idempotencyKey: "refund-p2"
    });
    expect(fullFixture.tx.paymentRequest.update).toHaveBeenCalledWith({
      where: { id: "pay-1" },
      data: { paidAmountCents: 0n, status: "approved_pending_payment" }
    });
  });

  it("invalidates stale payment_finance_archive PdfDocument and ArchiveRecord via pure UPDATE (zero DELETE) on refund with AuditLog, preserves approval_form and FileObject, and allows clean regeneration (H3)", async () => {
    const fixture = buildRefundFixture({
      roles: ["finance_staff"],
      paymentApprovedCents: 100_000n,
      paymentPaidCents: 100_000n,
      paymentStatus: "paid",
      executionAmountCents: 100_000n
    });

    const pdfRows = [
      { id: "pdf-fin-1", businessType: "payment_request", businessId: "pay-1", fileId: "file-fin-1", templateKey: "payment_finance_archive" },
      { id: "pdf-app-1", businessType: "payment_request", businessId: "pay-1", fileId: "file-app-1", templateKey: "approval_form" }
    ];
    const archiveRows = [
      { id: "arch-fin-1", businessType: "payment_request", businessId: "pay-1", fileId: "file-fin-1", departmentScope: "finance" }
    ];
    const fileObjectRows = new Map([
      ["file-fin-1", { id: "file-fin-1", uploadedByUserId: "actor-1", storageStatus: "active" }],
      ["file-app-1", { id: "file-app-1", uploadedByUserId: "approver-1", storageStatus: "active" }],
      ["file-fin-2", { id: "file-fin-2", uploadedByUserId: "actor-1", storageStatus: "active" }]
    ]);
    const pdfDelete = jest.fn();
    const pdfDeleteMany = jest.fn();
    const archiveDelete = jest.fn();
    const archiveDeleteMany = jest.fn();
    const fileObjectDelete = jest.fn();
    const fileObjectDeleteMany = jest.fn();

    let paymentState = {
      id: "pay-1",
      code: "FK-001",
      projectId: "proj-1",
      contractId: "con-1",
      contractVersionId: "ver-1",
      settlementId: null,
      status: "paid",
      requestedAmountCents: 100_000n,
      approvedAmountCents: 100_000n,
      paidAmountCents: 100_000n,
      remainingWithdrawnCents: null as bigint | null
    };
    fixture.tx.paymentRequest.findFirst = jest.fn(async () => paymentState);
    fixture.tx.paymentRequest.findUniqueOrThrow = jest.fn(async () => paymentState);
    fixture.tx.paymentRequest.update = jest.fn(async ({ data }: { data: { paidAmountCents: bigint; status: string } }) => {
      paymentState = { ...paymentState, ...data };
      return paymentState;
    });
    const storedRefundsByKey = new Map<string, Record<string, unknown>>();
    fixture.tx.paymentExecutionRefund.findUnique = jest.fn(
      async ({ where }: { where: { idempotencyKey: string } }) => storedRefundsByKey.get(where.idempotencyKey) ?? null
    );
    fixture.tx.paymentExecutionRefund.create = jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
      fixture.createdRefunds.push(data);
      storedRefundsByKey.set(String(data.idempotencyKey), data);
      return data;
    });

    const pdfUpdateMany = jest.fn(
      async ({
        where,
        data
      }: {
        where: { id: { in: string[] }; businessType: string; businessId: string; templateKey: string };
        data: { templateKey: string };
      }) => {
        const toUpdate = new Set(where.id.in);
        let count = 0;
        for (const row of pdfRows) {
          if (
            toUpdate.has(row.id) &&
            row.businessType === where.businessType &&
            row.businessId === where.businessId &&
            row.templateKey === where.templateKey
          ) {
            row.templateKey = data.templateKey;
            count += 1;
          }
        }
        return { count };
      }
    );
    (fixture.tx as Record<string, unknown>).pdfDocument = {
      findMany: jest.fn(async ({ where }: { where: { businessType: string; businessId: string; templateKey: string } }) =>
        pdfRows.filter(
          (row) =>
            row.businessType === where.businessType &&
            row.businessId === where.businessId &&
            row.templateKey === where.templateKey
        )
      ),
      findFirst: jest.fn(async ({ where }: { where: { businessType: string; businessId: string; templateKey: string } }) =>
        pdfRows.find(
          (row) =>
            row.businessType === where.businessType &&
            row.businessId === where.businessId &&
            row.templateKey === where.templateKey
        ) ?? null
      ),
      updateMany: pdfUpdateMany,
      delete: pdfDelete,
      deleteMany: pdfDeleteMany,
      create: jest.fn(async ({ data }: { data: { businessType: string; businessId: string; fileId: string; templateKey: string } }) => {
        const created = { id: `pdf-new-${pdfRows.length + 1}`, ...data };
        pdfRows.push(created);
        return created;
      })
    };
    const archiveUpdateMany = jest.fn(
      async ({
        where,
        data
      }: {
        where: { id: { in: string[] }; businessType: string; businessId: string };
        data: { businessType: string };
      }) => {
        const toUpdate = new Set(where.id.in);
        let count = 0;
        for (const row of archiveRows) {
          if (
            toUpdate.has(row.id) &&
            row.businessType === where.businessType &&
            row.businessId === where.businessId
          ) {
            row.businessType = data.businessType;
            count += 1;
          }
        }
        return { count };
      }
    );
    (fixture.tx as Record<string, unknown>).archiveRecord = {
      findMany: jest.fn(async ({ where }: { where: { businessType: string; businessId: string; fileId: { in: string[] } } }) =>
        archiveRows.filter(
          (row) =>
            row.businessType === where.businessType &&
            row.businessId === where.businessId &&
            where.fileId.in.includes(row.fileId)
        )
      ),
      updateMany: archiveUpdateMany,
      delete: archiveDelete,
      deleteMany: archiveDeleteMany,
      create: jest.fn(async ({ data }: { data: { businessType: string; businessId: string; fileId: string; departmentScope: string } }) => {
        const created = { id: `arch-new-${archiveRows.length + 1}`, ...data };
        archiveRows.push(created);
        return created;
      })
    };
    (fixture.tx as Record<string, unknown>).fileObject = {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) => fileObjectRows.get(where.id) ?? null),
      delete: fileObjectDelete,
      deleteMany: fileObjectDeleteMany
    };
    (fixture.tx as Record<string, unknown>).financeRecord = {
      findMany: jest.fn(async () => [{ id: "fin-1", amountCents: 70_000n }])
    };

    const res = await fixture.service.recordRefund("pay-1", fixture.executionId, "actor-1", {
      amountCents: "30000",
      receivedAt: "2026-11-15",
      reason: "部分退款需重新归档",
      idempotencyKey: "refund-h3-1"
    });
    expect(res.netPaidCents).toBe("70000");

    // Pure UPDATE only: ZERO DELETE calls; stale rows marked __superseded; approval_form & FileObjects untouched
    expect(pdfDelete).not.toHaveBeenCalled();
    expect(pdfDeleteMany).not.toHaveBeenCalled();
    expect(archiveDelete).not.toHaveBeenCalled();
    expect(archiveDeleteMany).not.toHaveBeenCalled();
    expect(fileObjectDelete).not.toHaveBeenCalled();
    expect(fileObjectDeleteMany).not.toHaveBeenCalled();
    expect(pdfUpdateMany).toHaveBeenCalledWith({
      where: {
        id: { in: ["pdf-fin-1"] },
        businessType: "payment_request",
        businessId: "pay-1",
        templateKey: "payment_finance_archive"
      },
      data: { templateKey: "payment_finance_archive__superseded" }
    });
    expect(archiveUpdateMany).toHaveBeenCalledWith({
      where: {
        id: { in: ["arch-fin-1"] },
        businessType: "payment_request",
        businessId: "pay-1"
      },
      data: { businessType: "payment_request__superseded" }
    });
    expect(pdfRows).toEqual([
      expect.objectContaining({ id: "pdf-fin-1", templateKey: "payment_finance_archive__superseded", fileId: "file-fin-1" }),
      expect.objectContaining({ id: "pdf-app-1", templateKey: "approval_form", fileId: "file-app-1" })
    ]);
    expect(archiveRows).toEqual([
      expect.objectContaining({ id: "arch-fin-1", businessType: "payment_request__superseded", fileId: "file-fin-1" })
    ]);
    expect(fileObjectRows.has("file-fin-1")).toBe(true);

    // Structured AuditLog recorded in the same transaction
    expect(fixture.auditLogs).toContainEqual(
      expect.objectContaining({
        actorUserId: "actor-1",
        action: "payment.pdf_archive.invalidate",
        businessType: "payment_request",
        businessId: "pay-1",
        metadata: expect.objectContaining({
          code: "FK-001",
          templateKey: "payment_finance_archive",
          supersededTemplateKey: "payment_finance_archive__superseded",
          supersededBusinessType: "payment_request__superseded",
          reason: "payment_refund",
          executionId: fixture.executionId,
          pdfDocumentIds: ["pdf-fin-1"],
          archiveRecordIds: ["arch-fin-1"],
          fileIds: ["file-fin-1"]
        })
      })
    );

    // Subsequent recordPdfArchive succeeds cleanly without 409 ConflictException
    const origQueryRaw = fixture.tx.$queryRaw;
    (fixture.tx as Record<string, unknown>).$queryRaw = jest.fn(async (sql: Prisma.Sql | TemplateStringsArray) => {
      const text = Array.isArray(sql) ? sql.join(" ") : (sql as Prisma.Sql).strings.join(" ");
      if (text.includes("registered_payment_voucher_catalog")) return [{ state: "absent" }];
      if (text.includes("receipt_non_receipt_file_binding")) return [];
      if (text.includes("FileObject")) return [{ id: "file-fin-2" }];
      return origQueryRaw(sql);
    });
    const requestService = new PaymentRequestService(
      {} as never,
      { $transaction: (fn: (client: typeof fixture.tx) => unknown) => fn(fixture.tx) } as never,
      { record: jest.fn(async (_t: unknown, entry: Record<string, unknown>) => { fixture.auditLogs.push(entry); }) } as never
    );
    const regenerated = await requestService.recordPdfArchive("pay-1", "actor-1", {
      fileId: "file-fin-2",
      templateKey: "payment_finance_archive",
      departmentScope: "finance"
    });
    expect(regenerated.pdfDocument).toMatchObject({ fileId: "file-fin-2", templateKey: "payment_finance_archive" });
    expect(regenerated.archiveRecord).toMatchObject({ fileId: "file-fin-2", businessId: "pay-1" });

    // Idempotent replay of the original refund MUST NOT supersede the newly regenerated archive
    const replayed = await fixture.service.recordRefund("pay-1", fixture.executionId, "actor-1", {
      amountCents: "30000",
      receivedAt: "2026-11-15",
      reason: "部分退款需重新归档",
      idempotencyKey: "refund-h3-1"
    });
    expect(replayed.idempotent).toBe(true);
    expect(pdfRows.some((row) => row.fileId === "file-fin-2" && row.templateKey === "payment_finance_archive")).toBe(true);
    expect(archiveRows.some((row) => row.fileId === "file-fin-2" && row.businessType === "payment_request")).toBe(true);
  });
});
