import { Prisma } from "@prisma/client";
import { PaymentCorrectionService } from "./payment-correction.service";
import { PAYMENT_TEXT_AGREEMENT_BASIS } from "./payment-text-agreement";

interface FixtureOptions {
  payment?: Partial<{
    id: string;
    code: string;
    projectId: string;
    contractId: string;
    contractVersionId: string;
    settlementId: string | null;
    signedSettlementId: string | null;
    sourceType: string;
    contractDueBasis: string | null;
    status: string;
    requestedAmountCents: bigint;
    approvedAmountCents: bigint | null;
    paidAmountCents: bigint;
    remainingWithdrawnCents: bigint | null;
  }>;
  execution?: Partial<{
    id: string;
    paymentRequestId: string;
    amountCents: bigint;
    paidAt: Date;
    executedByUserId: string;
    companyEntityIdSnapshot: string | null;
  }>;
  signedSettlements?: Array<{
    id: string;
    number: string;
    amountYuan: Prisma.Decimal;
    confirmationNo: bigint;
    reviewedAt: Date;
  }>;
  contractPaymentRequests?: Array<{
    id?: string;
    sourceType: string;
    status: string;
    requestedAmountCents: bigint;
    approvedAmountCents: bigint | null;
    paidAmountCents: bigint;
    remainingWithdrawnCents: bigint | null;
    paymentTermsStageId?: string | null;
  }>;
  contractVersion?: {
    id: string;
    contractId: string;
    effectiveAt: Date | null;
    amountCents: bigint;
    amountYuan: Prisma.Decimal | null;
    amountLimitType: string;
  } | null;
  settlement?: {
    id: string;
    payableAmountCents: bigint;
    paidAmountCents: bigint;
  } | null;
  proxyPayments?: Array<{ amountCents: bigint }>;
  contractDueAllocations?: Array<{ amountCents: bigint }>;
}

function createFixture(options: FixtureOptions = {}) {
  const payment = {
    id: "pay-1",
    code: "PAY-001",
    projectId: "proj-1",
    contractId: "con-1",
    contractVersionId: "ver-1",
    settlementId: null as string | null,
    signedSettlementId: "ss-1" as string | null,
    sourceType: "signed_settlement",
    contractDueBasis: null as string | null,
    status: "partially_paid",
    requestedAmountCents: 10_000_000n,
    approvedAmountCents: 10_000_000n,
    paidAmountCents: 6_000_000n,
    remainingWithdrawnCents: null as bigint | null,
    ...options.payment
  };
  const execution = {
    id: "exec-1",
    paymentRequestId: payment.id,
    amountCents: 6_000_000n,
    paidAt: new Date("2026-11-01T00:00:00.000Z"),
    executedByUserId: "cashier-1",
    companyEntityIdSnapshot: "comp-1",
    ...options.execution
  };
  const storedCorrections = new Map<string, Record<string, unknown>>();
  let sequence = 0;

  const tx = {
    user: { findUnique: async () => ({ isActive: true }) },
    userPosition: { findMany: async () => [{ positionId: "pos-dir" }] },
    position: { findMany: async () => [{ id: "pos-dir", key: "finance_director" }] },
    $executeRaw: async () => 1,
    $queryRaw: async (sql: Prisma.Sql | TemplateStringsArray) => {
      const text = Array.isArray(sql) ? sql.join(" ") : (sql as Prisma.Sql).strings.join(" ");
      if (text.includes("jg_read_payment_refund_capacity_v1")) return [{ first_refund_day: null }];
      if (text.includes("clock_timestamp")) return [{ confirmedAt: new Date("2026-11-05T00:00:00.000Z") }];
      if (text.includes("jg_read_effective_contract_change_amount_v1")) return [];
      return [];
    },
    paymentRequest: {
      findFirst: async () => payment,
      findUniqueOrThrow: async () => payment,
      findMany: async () =>
        options.contractPaymentRequests ?? [
          {
            id: payment.id,
            sourceType: payment.sourceType,
            status: payment.status,
            requestedAmountCents: payment.requestedAmountCents,
            approvedAmountCents: payment.approvedAmountCents,
            paidAmountCents: payment.paidAmountCents,
            remainingWithdrawnCents: payment.remainingWithdrawnCents,
            paymentTermsStageId: null
          }
        ],
      update: async ({ data }: { data: { paidAmountCents: bigint; status: string } }) => {
        payment.paidAmountCents = data.paidAmountCents;
        payment.status = data.status;
        return payment;
      }
    },
    paymentExecution: {
      findFirst: async () => execution,
      findUniqueOrThrow: async () => execution
    },
    paymentExecutionRefund: {
      aggregate: async () => ({ _sum: { amountCents: 0n } })
    },
    registeredPaymentFunding: {
      findUnique: async () => null
    },
    signedContractSettlement: {
      findMany: async () =>
        options.signedSettlements ?? [
          {
            id: "ss-1",
            number: "SS-001",
            amountYuan: new Prisma.Decimal("100000.0000"),
            confirmationNo: 1n,
            reviewedAt: new Date("2026-11-01T00:00:00.000Z")
          }
        ]
    },
    contractTakeover: {
      findFirst: async () => null
    },
    contractVersion: {
      findUnique: async () => options.contractVersion ?? null
    },
    settlement: {
      findMany: async () => [],
      findUnique: async () => options.settlement ?? null,
      update: async ({ data }: { data: { paidAmountCents: bigint; status: string } }) => {
        if (options.settlement) {
          options.settlement.paidAmountCents = data.paidAmountCents;
        }
        return options.settlement;
      }
    },
    projectProxyPayment: {
      findMany: async () => options.proxyPayments ?? []
    },
    contractProxyExecution: {
      findMany: async () => []
    },
    paymentExecutionAllocation: {
      findMany: async () => options.contractDueAllocations ?? []
    },
    paymentExecutionCorrection: {
      findUnique: async ({ where }: { where: { id?: string; idempotencyKey?: string } }) => {
        for (const item of storedCorrections.values()) {
          if (where.id && item.id === where.id) return item;
          if (where.idempotencyKey && item.idempotencyKey === where.idempotencyKey) return item;
        }
        return null;
      },
      findFirst: async ({ where }: { where: { paymentExecutionId: string; status: string } }) => {
        for (const item of storedCorrections.values()) {
          if (item.paymentExecutionId === where.paymentExecutionId && item.status === where.status) {
            return item;
          }
        }
        return null;
      },
      findMany: async ({ where }: { where: { paymentExecutionId: string; status: string } }) =>
        [...storedCorrections.values()].filter(
          (item) => item.paymentExecutionId === where.paymentExecutionId && item.status === where.status
        ),
      create: async ({ data }: { data: Record<string, unknown> }) => {
        sequence += 1;
        const row = {
          id: `corr-${sequence}`,
          confirmedByUserId: null,
          confirmedAt: null,
          confirmationKey: null,
          selfReviewReason: null,
          reviewNote: null,
          fundRegistrationId: null,
          createdAt: new Date("2026-11-04T00:00:00.000Z"),
          ...data
        };
        storedCorrections.set(row.id as string, row);
        return row;
      },
      update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const current = storedCorrections.get(where.id)!;
        const next = { ...current, ...data };
        storedCorrections.set(where.id, next);
        return next;
      }
    }
  };

  const prisma = {
    $transaction: async <T>(callback: (client: typeof tx) => Promise<T>) => callback(tx)
  };
  const service = new PaymentCorrectionService(
    prisma as never,
    { record: async () => undefined } as never,
    { confirmPassword: async () => undefined } as never
  );

  return { service, payment, execution, storedCorrections };
}

describe("PaymentCorrectionService capacity enforcement (#511)", () => {
  it("blocks upward correction beyond effective ceiling when remainder was withdrawn (Counterexample A)", async () => {
    const { service, storedCorrections } = createFixture({
      payment: {
        approvedAmountCents: 10_000_000n,
        paidAmountCents: 6_000_000n,
        remainingWithdrawnCents: 4_000_000n
      }
    });

    await expect(
      service.request("pay-1", "exec-1", "staff-1", {
        correctedAmountCents: "10000000",
        correctedPaidAt: "2026-11-02",
        correctionReason: "尝试突破已撤回余款上限",
        idempotencyKey: "req-withdrawn-up"
      })
    ).rejects.toThrow("已撤回未付余款");

    // Even if a pending correction already existed prior to withdrawal, confirm MUST still block it.
    storedCorrections.set("corr-stale", {
      id: "corr-stale",
      idempotencyKey: "stale-key",
      paymentExecutionId: "exec-1",
      paymentRequestId: "pay-1",
      projectId: "proj-1",
      status: "pending_confirm",
      correctionReason: "旧待确认增额",
      originalAmountCents: 6_000_000n,
      correctedAmountCents: 10_000_000n,
      amountDeltaCents: 4_000_000n,
      originalPaidAt: new Date("2026-11-01T00:00:00.000Z"),
      correctedPaidAt: new Date("2026-11-02T00:00:00.000Z"),
      originalSnapshot: { paidAt: "2026-11-01" },
      reversalSnapshot: { paidAt: "2026-11-01" },
      correctionSnapshot: { paidAt: "2026-11-02" },
      requestedByUserId: "staff-1",
      payloadFingerprint: "a".repeat(64),
      confirmedByUserId: null,
      confirmedAt: null,
      confirmationKey: null,
      selfReviewReason: null,
      reviewNote: null,
      fundRegistrationId: null,
      createdAt: new Date("2026-11-03T00:00:00.000Z")
    });

    await expect(
      service.confirm("corr-stale", "director-1", {
        confirmationPassword: "secret",
        idempotencyKey: "confirm-stale"
      })
    ).rejects.toThrow("已撤回未付余款");
  });

  it("still allows downward and date-only corrections when remainder was withdrawn", async () => {
    const { service } = createFixture({
      payment: {
        approvedAmountCents: 10_000_000n,
        paidAmountCents: 6_000_000n,
        remainingWithdrawnCents: 4_000_000n
      }
    });

    const dateOnly = await service.request("pay-1", "exec-1", "staff-1", {
      correctedAmountCents: "6000000",
      correctedPaidAt: "2026-11-02",
      correctionReason: "更正日期",
      idempotencyKey: "req-withdrawn-date"
    });
    const dateConfirmed = await service.confirm(dateOnly.correctionId, "director-1", {
      confirmationPassword: "secret",
      idempotencyKey: "confirm-withdrawn-date"
    });
    expect(dateConfirmed.netPaidCents).toBe("6000000");

    const down = await service.request("pay-1", "exec-1", "staff-1", {
      correctedAmountCents: "5000000",
      correctedPaidAt: "2026-11-02",
      correctionReason: "调减实付",
      idempotencyKey: "req-withdrawn-down"
    });
    const downConfirmed = await service.confirm(down.correctionId, "director-1", {
      confirmationPassword: "secret",
      idempotencyKey: "confirm-withdrawn-down"
    });
    expect(downConfirmed.netPaidCents).toBe("5000000");

    // Can restore back up to the effective ceiling (6,000,000), but NOT 6,000,001
    await expect(
      service.request("pay-1", "exec-1", "staff-1", {
        correctedAmountCents: "6000001",
        correctedPaidAt: "2026-11-02",
        correctionReason: "超过撤回后上限1分",
        idempotencyKey: "req-withdrawn-over-1"
      })
    ).rejects.toThrow("已撤回未付余款");
  });

  it("blocks upward correction when negative signed settlement suspends contract capacity (Counterexample B)", async () => {
    const { service } = createFixture({
      payment: {
        approvedAmountCents: 10_000_000n,
        paidAmountCents: 6_000_000n,
        sourceType: "signed_settlement",
        signedSettlementId: "ss-1"
      },
      // Negative settlement reduced cumulative confirmed settled amount from 100k to 60k
      signedSettlements: [
        {
          id: "ss-1",
          number: "SS-001",
          amountYuan: new Prisma.Decimal("100000.0000"),
          confirmationNo: 1n,
          reviewedAt: new Date("2026-11-01T00:00:00.000Z")
        },
        {
          id: "ss-2",
          number: "SS-002",
          amountYuan: new Prisma.Decimal("-40000.0000"),
          confirmationNo: 2n,
          reviewedAt: new Date("2026-11-02T00:00:00.000Z")
        }
      ]
    });

    await expect(
      service.request("pay-1", "exec-1", "staff-1", {
        correctedAmountCents: "10000000",
        correctedPaidAt: "2026-11-02",
        correctionReason: "负结算熔断后尝试调增",
        idempotencyKey: "req-suspended-up"
      })
    ).rejects.toThrow("已暂停");

    // Downward correction must still succeed while suspended
    const down = await service.request("pay-1", "exec-1", "staff-1", {
      correctedAmountCents: "5000000",
      correctedPaidAt: "2026-11-02",
      correctionReason: "负结算后调减实付",
      idempotencyKey: "req-suspended-down"
    });
    expect(down.status).toBe("pending_confirm");
  });

  it("blocks upward correction exceeding text-agreement direct payment contract ceiling", async () => {
    const { service } = createFixture({
      payment: {
        sourceType: "contract_due",
        signedSettlementId: null,
        contractDueBasis: PAYMENT_TEXT_AGREEMENT_BASIS,
        approvedAmountCents: 10_000_000n,
        paidAmountCents: 5_000_000n
      },
      execution: {
        amountCents: 5_000_000n
      },
      contractVersion: {
        id: "ver-1",
        contractId: "con-1",
        effectiveAt: new Date("2026-10-01T00:00:00.000Z"),
        amountCents: 8_000_000n,
        amountYuan: new Prisma.Decimal("80000.0000"),
        amountLimitType: "fixed"
      },
      // Another payment on the same contract already occupies 2,000,000 cents -> remaining for pay-1 is 6,000,000
      contractPaymentRequests: [
        {
          id: "pay-other",
          sourceType: "contract_due",
          status: "paid",
          requestedAmountCents: 2_000_000n,
          approvedAmountCents: 2_000_000n,
          paidAmountCents: 2_000_000n,
          remainingWithdrawnCents: null,
          paymentTermsStageId: null
        }
      ]
    });

    await expect(
      service.request("pay-1", "exec-1", "staff-1", {
        correctedAmountCents: "7000000",
        correctedPaidAt: "2026-11-02",
        correctionReason: "超文字约定合同上限",
        idempotencyKey: "req-text-over"
      })
    ).rejects.toThrow("合同当前可申请金额不足");
  });

  it("blocks upward correction exceeding traditional settlement payable after proxy and contract-due allocations", async () => {
    const { service } = createFixture({
      payment: {
        sourceType: "settlement",
        signedSettlementId: null,
        settlementId: "set-1",
        approvedAmountCents: 10_000_000n,
        paidAmountCents: 5_000_000n
      },
      execution: {
        amountCents: 5_000_000n
      },
      settlement: {
        id: "set-1",
        payableAmountCents: 10_000_000n,
        paidAmountCents: 5_000_000n
      },
      proxyPayments: [{ amountCents: 2_000_000n }],
      contractDueAllocations: [{ amountCents: 1_000_000n }]
    });

    // Remaining settlement capacity = 10M - 5M - 2M - 1M = 2M -> max execution = 7M
    await expect(
      service.request("pay-1", "exec-1", "staff-1", {
        correctedAmountCents: "7000001",
        correctedPaidAt: "2026-11-02",
        correctionReason: "超结算代付分摊余额",
        idempotencyKey: "req-set-over"
      })
    ).rejects.toThrow("结算剩余可付金额");

    const ok = await service.request("pay-1", "exec-1", "staff-1", {
      correctedAmountCents: "7000000",
      correctedPaidAt: "2026-11-02",
      correctionReason: "正好在结算余额内",
      idempotencyKey: "req-set-ok"
    });
    const confirmed = await service.confirm(ok.correctionId, "director-1", {
      confirmationPassword: "secret",
      idempotencyKey: "confirm-set-ok"
    });
    expect(confirmed.netPaidCents).toBe("7000000");
  });

  it("blocks upward correction exceeding effective contract ceiling for contract_advance (#559)", async () => {
    const { service } = createFixture({
      payment: {
        sourceType: "contract_advance",
        signedSettlementId: null,
        settlementId: null,
        approvedAmountCents: 10_000_000n,
        paidAmountCents: 4_000_000n
      },
      execution: {
        amountCents: 4_000_000n
      },
      contractVersion: {
        id: "ver-1",
        contractId: "con-1",
        effectiveAt: new Date("2026-10-01T00:00:00.000Z"),
        amountCents: 8_000_000n,
        amountYuan: new Prisma.Decimal("80000.0000"),
        amountLimitType: "capped"
      },
      // Another active payment occupies 3,000,000 cents -> remaining for pay-1 is 5,000,000
      contractPaymentRequests: [
        {
          id: "pay-other",
          sourceType: "contract_advance",
          status: "paid",
          requestedAmountCents: 3_000_000n,
          approvedAmountCents: 3_000_000n,
          paidAmountCents: 3_000_000n,
          remainingWithdrawnCents: null,
          paymentTermsStageId: null
        }
      ]
    });

    await expect(
      service.request("pay-1", "exec-1", "staff-1", {
        correctedAmountCents: "5000001",
        correctedPaidAt: "2026-11-02",
        correctionReason: "预付款调高超过有效合同总额",
        idempotencyKey: "req-adv-over"
      })
    ).rejects.toThrow("更正后超过有效合同可付总额，当前最多可更正为 50,000.00 元");
  });

  it("blocks super_admin and non-finance company roles from reading payment corrections via listForPayment (P1-2)", async () => {
    const buildReadService = (globalRole: string) => {
      const tx = {
        user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
        userPosition: {
          findMany: jest.fn(({ where }: { where: { projectId: string | null } }) =>
            Promise.resolve(where.projectId === null ? [{ positionId: "pos-1", projectId: null }] : [])
          )
        },
        projectMember: { findMany: jest.fn().mockResolvedValue([]) },
        projectRosterMember: { groupBy: jest.fn().mockResolvedValue([]) },
        position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-1", key: globalRole }]) },
        project: { findMany: jest.fn().mockResolvedValue([{ id: "proj-1" }]) },
        paymentRequest: {
          findFirst: jest.fn().mockResolvedValue({ id: "pay-1", code: "FK-1", projectId: "proj-1" })
        },
        paymentExecutionCorrection: { findMany: jest.fn().mockResolvedValue([]) },
        $queryRaw: jest.fn().mockResolvedValue([])
      };
      const prisma = {
        $transaction: jest.fn((fn: (client: typeof tx) => unknown) => fn(tx))
      };
      return new PaymentCorrectionService(prisma as never, {} as never, {} as never);
    };

    await expect(buildReadService("super_admin").listForPayment("pay-1", "sa-1")).rejects.toThrow(
      "系统管理员账号不可查看业务付款实付更正记录"
    );
    await expect(buildReadService("material_director").listForPayment("pay-1", "mat-1")).rejects.toThrow(
      "当前账号无权查看该付款申请的实付更正记录"
    );
    await expect(buildReadService("finance_director").listForPayment("pay-1", "fin-1")).resolves.toEqual({
      paymentId: "pay-1",
      items: []
    });
  });
});
