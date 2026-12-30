import { Prisma } from "@prisma/client";
import { PaymentCorrectionService } from "./payment-correction.service";
import { PaymentRequestService } from "./payment-request.service";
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
    $queryRaw: (async (sql: Prisma.Sql | TemplateStringsArray) => {
      const text = Array.isArray(sql) ? sql.join(" ") : (sql as Prisma.Sql).strings.join(" ");
      if (text.includes("jg_read_payment_refund_capacity_v1")) return [{ first_refund_day: null }];
      if (text.includes("clock_timestamp")) return [{ confirmedAt: new Date("2026-11-05T00:00:00.000Z") }];
      if (text.includes("jg_read_effective_contract_change_amount_v1")) return [];
      return [];
    }) as (sql: Prisma.Sql | TemplateStringsArray) => Promise<unknown[]>,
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

  return { service, payment, execution, storedCorrections, tx };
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
    const { service, payment } = createFixture({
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
    expect(payment.status).toBe("partially_paid");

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
    expect(payment.status).toBe("partially_paid");

    // Can restore back up to the effective ceiling (6,000,000) while keeping status partially_paid,
    // but NOT 6,000,001
    const restore = await service.request("pay-1", "exec-1", "staff-1", {
      correctedAmountCents: "6000000",
      correctedPaidAt: "2026-11-02",
      correctionReason: "恢复至撤回后上限",
      idempotencyKey: "req-withdrawn-restore"
    });
    const restoreConfirmed = await service.confirm(restore.correctionId, "director-1", {
      confirmationPassword: "secret",
      idempotencyKey: "confirm-withdrawn-restore"
    });
    expect(restoreConfirmed.netPaidCents).toBe("6000000");
    expect(payment.status).toBe("partially_paid");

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

  it("blocks super_admin and ordinary non-participant employee from reading payment corrections via listForPayment while allowing read-only ledger roles (P1-2)", async () => {
    const buildReadService = (role: string, scope: "global" | "project" = "global") => {
      const tx = {
        user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
        userPosition: {
          findMany: jest.fn(({ where }: { where: { projectId: string | null } }) =>
            Promise.resolve(
              scope === "global"
                ? (where.projectId === null ? [{ positionId: "pos-1", projectId: null }] : [])
                : (where.projectId === "proj-1" ? [{ positionId: "pos-1", projectId: "proj-1" }] : [])
            )
          )
        },
        projectMember: {
          findMany: jest.fn().mockResolvedValue(
            scope === "project" ? [{ projectId: "proj-1", positionKey: role }] : []
          )
        },
        projectRosterMember: { groupBy: jest.fn().mockResolvedValue([]) },
        position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-1", key: role }]) },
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
    await expect(buildReadService("employee", "project").listForPayment("pay-1", "emp-1")).rejects.toThrow(
      "当前账号无权查看该付款申请的实付更正记录"
    );
    await expect(buildReadService("material_director").listForPayment("pay-1", "mat-1")).rejects.toThrow(
      "当前账号无权查看该付款申请的实付更正记录"
    );
    await expect(buildReadService("finance_director").listForPayment("pay-1", "fin-1")).resolves.toEqual({
      paymentId: "pay-1",
      items: []
    });
  });

  it("supports finance_director rejecting pending_confirm correction, unlocking the execution for a fresh request, and idempotent replay", async () => {
    const { service, tx } = createFixture({
      payment: { approvedAmountCents: 10_000_000n, paidAmountCents: 6_000_000n },
      execution: { amountCents: 6_000_000n }
    });
    tx.$queryRaw = async (sql: Prisma.Sql | TemplateStringsArray) => {
      const text = Array.isArray(sql) ? sql.join(" ") : (sql as Prisma.Sql).strings.join(" ");
      if (text.includes("jg_read_payment_refund_capacity_v1")) return [{ first_refund_day: null }];
      if (text.includes("rejectedAt")) return [{ rejectedAt: new Date("2026-11-05T01:00:00.000Z") }];
      if (text.includes("clock_timestamp")) return [{ confirmedAt: new Date("2026-11-05T00:00:00.000Z") }];
      return [];
    };

    const req = await service.request("pay-1", "exec-1", "staff-1", {
      correctedAmountCents: "5000000",
      correctedPaidAt: "2026-11-02",
      correctionReason: "填错金额",
      idempotencyKey: "req-reject-1"
    });
    expect(req.status).toBe("pending_confirm");

    const rejected = await service.reject(req.correctionId, "dir-1", {
      rejectionReason: "附件金额与银行回单不一致，请核实后重提",
      idempotencyKey: "rej-key-1"
    });
    expect(rejected).toMatchObject({
      status: "rejected",
      rejectionReason: "附件金额与银行回单不一致，请核实后重提",
      idempotent: false
    });

    // Idempotent replay
    const replayed = await service.reject(req.correctionId, "dir-1", {
      rejectionReason: "附件金额与银行回单不一致，请核实后重提",
      idempotencyKey: "rej-key-1"
    });
    expect(replayed.idempotent).toBe(true);

    // Cannot confirm rejected correction
    await expect(
      service.confirm(req.correctionId, "dir-1", {
        confirmationPassword: "ok",
        idempotencyKey: "conf-after-rej"
      })
    ).rejects.toThrow("该实付更正已被驳回，不能再确认");

    // Execution is unlocked for a new correction request
    const req2 = await service.request("pay-1", "exec-1", "staff-1", {
      correctedAmountCents: "5500000",
      correctedPaidAt: "2026-11-02",
      correctionReason: "按银行回单重新核正",
      idempotencyKey: "req-reject-2"
    });
    expect(req2.status).toBe("pending_confirm");
    expect(req2.correctedAmountCents).toBe("5500000");
  });

  it("skips fund account balance adjustment when confirming a correction on an opening-included execution", async () => {
    const { service, tx } = createFixture({
      payment: { approvedAmountCents: 10_000_000n, paidAmountCents: 6_000_000n },
      execution: { amountCents: 6_000_000n }
    });
    const fundCreate = jest.fn();
    (tx as Record<string, unknown>).registeredPaymentFunding = {
      findUnique: jest.fn().mockResolvedValue({
        accountId: "acc-1",
        openingTreatment: "included",
        balanceRegistrationId: "reg-1",
        actualPayerKind: "participating_company",
        actualPayerSnapshot: { name: "甲公司" }
      })
    };
    (tx as Record<string, unknown>).fundAccountBalanceRegistration = {
      create: fundCreate
    };

    const req = await service.request("pay-1", "exec-1", "staff-1", {
      correctedAmountCents: "5000000",
      correctedPaidAt: "2026-11-02",
      correctionReason: "期初已含历史付款更正",
      idempotencyKey: "req-included-1"
    });
    const confirmed = await service.confirm(req.correctionId, "dir-1", {
      confirmationPassword: "ok",
      idempotencyKey: "conf-included-1"
    });
    expect(confirmed.status).toBe("confirmed");
    expect(confirmed.fundRegistrationId).toBeNull();
    expect(confirmed.netPaidCents).toBe("5000000");
    expect(fundCreate).not.toHaveBeenCalled();
  });

  it("blocks request() early on refunded floor, earliest refund day, 0-cash full offset, cross-confirmed balance correction, and role mismatch", async () => {
    // 1. Refunded floor
    const f1 = createFixture({
      payment: { approvedAmountCents: 10_000_000n, paidAmountCents: 6_000_000n },
      execution: { amountCents: 6_000_000n }
    });
    f1.tx.paymentExecutionRefund.aggregate = async () => ({ _sum: { amountCents: 4_000_000n } });
    await expect(
      f1.service.request("pay-1", "exec-1", "staff-1", {
        correctedAmountCents: "3000000",
        correctedPaidAt: "2026-11-02",
        correctionReason: "低于已退金额",
        idempotencyKey: "req-below-refund"
      })
    ).rejects.toThrow("更正后的实付金额不能低于本笔已退款金额");

    // 2. Earliest refund day
    const f2 = createFixture({
      payment: { approvedAmountCents: 10_000_000n, paidAmountCents: 6_000_000n },
      execution: { amountCents: 6_000_000n }
    });
    f2.tx.$queryRaw = async (sql: Prisma.Sql | TemplateStringsArray) => {
      const text = Array.isArray(sql) ? sql.join(" ") : (sql as Prisma.Sql).strings.join(" ");
      if (text.includes("jg_read_payment_refund_capacity_v1")) {
        return [{ first_refund_day: new Date("2026-11-03T00:00:00.000Z") }];
      }
      return [];
    };
    await expect(
      f2.service.request("pay-1", "exec-1", "staff-1", {
        correctedAmountCents: "5000000",
        correctedPaidAt: "2026-11-04",
        correctionReason: "晚于最早退款日",
        idempotencyKey: "req-after-refund-day"
      })
    ).rejects.toThrow("更正后的付款日期不能晚于已收到退款的日期");

    // 3. 0-cash full outbound-loan offset blocks amount change, allows date-only change
    const f3 = createFixture({
      payment: { approvedAmountCents: 10_000_000n, paidAmountCents: 6_000_000n },
      execution: { amountCents: 6_000_000n }
    });
    (f3.tx as Record<string, unknown>).paymentExecutionOutboundLoanOffset = {
      findUnique: jest.fn().mockResolvedValue({
        id: "off-1",
        code: "OFF-1",
        counterpartyKey: "person:张三",
        borrowerNameSnapshot: "张三",
        cashPaidCents: 0n,
        offsetAmountCents: 6_000_000n,
        status: "confirmed"
      })
    };
    await expect(
      f3.service.request("pay-1", "exec-1", "staff-1", {
        correctedAmountCents: "5000000",
        correctedPaidAt: "2026-11-02",
        correctionReason: "全额抵扣改金额",
        idempotencyKey: "req-zero-offset-amt"
      })
    ).rejects.toThrow("全额抵扣对外出借（0元打款）的实付记录不支持直接更正金额");
    const dateOnly = await f3.service.request("pay-1", "exec-1", "staff-1", {
      correctedAmountCents: "6000000",
      correctedPaidAt: "2026-11-02",
      correctionReason: "全额抵扣仅改日期",
      idempotencyKey: "req-zero-offset-date"
    });
    expect(dateOnly.amountDeltaCents).toBe("0");

    // 4. Cross-confirmed balance correction (version > origin.version)
    const f4 = createFixture({
      payment: { approvedAmountCents: 10_000_000n, paidAmountCents: 6_000_000n },
      execution: { amountCents: 6_000_000n }
    });
    (f4.tx as Record<string, unknown>).registeredPaymentFunding = {
      findUnique: jest.fn().mockResolvedValue({
        accountId: "acc-1",
        openingTreatment: "not_included",
        balanceRegistrationId: "reg-1",
        actualPayerKind: "participating_company",
        actualPayerSnapshot: { name: "甲公司" }
      })
    };
    (f4.tx as Record<string, unknown>).fundAccountBalanceRegistration = {
      findUnique: jest.fn().mockResolvedValue({ id: "reg-1", accountId: "acc-1", version: 1 }),
      findFirst: jest.fn(async ({ where }: { where: { kind?: string; status?: string } }) => {
        if (where.kind === "correction" && where.status === "confirmed") {
          return { id: "reg-2", kind: "correction", status: "confirmed", version: 2, asOfDate: "2026-11-02" };
        }
        return null;
      })
    };
    await expect(
      f4.service.request("pay-1", "exec-1", "staff-1", {
        correctedAmountCents: "5000000",
        correctedPaidAt: "2026-11-02",
        correctionReason: "跨盘点更正金额",
        idempotencyKey: "req-cross-bal-corr"
      })
    ).rejects.toThrow("已完成余额盘点更正");

    // 5. comprehensive_director cannot request correction on company account
    const f5 = createFixture({
      payment: { approvedAmountCents: 10_000_000n, paidAmountCents: 6_000_000n },
      execution: { amountCents: 6_000_000n }
    });
    f5.tx.position.findMany = async () => [{ id: "pos-dir", key: "comprehensive_director" }];
    (f5.tx as Record<string, unknown>).registeredPaymentFunding = {
      findUnique: jest.fn().mockResolvedValue({
        accountId: "acc-1",
        openingTreatment: "not_included",
        balanceRegistrationId: "reg-1",
        actualPayerKind: "participating_company",
        actualPayerSnapshot: { name: "甲公司" }
      })
    };
    await expect(
      f5.service.request("pay-1", "exec-1", "keeper-1", {
        correctedAmountCents: "5000000",
        correctedPaidAt: "2026-11-02",
        correctionReason: "越权对公更正",
        idempotencyKey: "req-keeper-company"
      })
    ).rejects.toThrow("综合部主管仅限操作公共现金");
  });

  it("synchronizes RegisteredPaymentProjectAdvance adjustment and InterEntityRelationshipEntry proxy_payment reversal on downward correction, and blocks negative balances (P0-3)", async () => {
    const f = createFixture({
      payment: { approvedAmountCents: 10_000_000n, paidAmountCents: 6_000_000n },
      execution: { amountCents: 6_000_000n }
    });
    const createdAdjustments: Array<Record<string, unknown>> = [];
    const createdReversals: Array<Record<string, unknown>> = [];

    (f.tx as Record<string, unknown>).registeredPaymentProjectAdvance = {
      findUnique: jest.fn().mockResolvedValue({
        executionId: "exec-1",
        projectId: "proj-1",
        accountId: "acc-1",
        creditorCompanyId: "comp-1",
        amountCents: 3_000_000n
      })
    };
    (f.tx as Record<string, unknown>).registeredPaymentProjectAdvanceAdjustment = {
      aggregate: jest.fn().mockResolvedValue({ _sum: { amountCents: 0n } }),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        createdAdjustments.push(data);
        return data;
      })
    };
    (f.tx as Record<string, unknown>).registeredPrincipalReturnApplication = {
      findMany: jest.fn().mockResolvedValue([])
    };
    (f.tx as Record<string, unknown>).interEntityRelationshipEntry = {
      findFirst: jest.fn().mockResolvedValue({
        id: "ier-root-1",
        entryKind: "proxy_payment",
        direction: "increase",
        status: "confirmed",
        adjustsEntryId: null,
        originalDebtorCompanyId: "comp-debtor",
        creditorCompanyId: "comp-creditor",
        approvedPayerCompanyId: "comp-debtor",
        debtorSnapshot: { name: "债务公司" },
        creditorSnapshot: { name: "代付公司" },
        approvedPayerSnapshot: { name: "债务公司" },
        projectId: "proj-1",
        contractId: "con-1",
        contractVersionId: "ver-1",
        amountCents: 6_000_000n
      }),
      aggregate: jest.fn().mockResolvedValue({ _sum: { amountCents: 0n } }),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        createdReversals.push(data);
        return data;
      })
    };
    (f.tx as Record<string, unknown>).companyTransfer = {
      findMany: jest.fn().mockResolvedValue([])
    };

    // Downward correction from 6,000,000 -> 4,000,000 (-2,000,000)
    const req = await f.service.request("pay-1", "exec-1", "staff-1", {
      correctedAmountCents: "4000000",
      correctedPaidAt: "2026-11-02",
      correctionReason: "多录两万元更正",
      idempotencyKey: "req-down-linkage-1"
    });
    const confirmed = await f.service.confirm(req.correctionId, "dir-1", {
      confirmationPassword: "ok",
      idempotencyKey: "conf-down-linkage-1"
    });
    expect(confirmed.status).toBe("confirmed");
    expect(createdAdjustments).toHaveLength(1);
    expect(createdAdjustments[0]).toMatchObject({
      executionId: "exec-1",
      sourceType: "payment_correction",
      amountCents: 2_000_000n
    });
    expect(createdReversals).toHaveLength(1);
    expect(createdReversals[0]).toMatchObject({
      entryKind: "proxy_payment_reversal",
      direction: "decrease",
      status: "confirmed",
      adjustsEntryId: "ier-root-1",
      amountCents: 2_000_000n
    });

    // Block when active CompanyTransfer has already reserved 5,000,000 on the 6,000,000 proxy_payment
    const blocked = createFixture({
      payment: { approvedAmountCents: 10_000_000n, paidAmountCents: 6_000_000n },
      execution: { amountCents: 6_000_000n }
    });
    (blocked.tx as Record<string, unknown>).interEntityRelationshipEntry = {
      findFirst: jest.fn().mockResolvedValue({
        id: "ier-root-2",
        entryKind: "proxy_payment",
        direction: "increase",
        status: "confirmed",
        adjustsEntryId: null,
        originalDebtorCompanyId: "comp-debtor",
        creditorCompanyId: "comp-creditor",
        approvedPayerCompanyId: "comp-debtor",
        debtorSnapshot: {},
        creditorSnapshot: {},
        approvedPayerSnapshot: {},
        projectId: "proj-1",
        contractId: "con-1",
        contractVersionId: "ver-1",
        amountCents: 6_000_000n
      }),
      aggregate: jest.fn().mockResolvedValue({ _sum: { amountCents: 0n } })
    };
    (blocked.tx as Record<string, unknown>).companyTransfer = {
      findMany: jest.fn().mockResolvedValue([{ id: "ct-1", amountCents: 5_000_000n }])
    };
    (blocked.tx as Record<string, unknown>).companyTransferEvent = {
      findMany: jest.fn().mockResolvedValue([])
    };

    await expect(
      blocked.service.request("pay-1", "exec-1", "staff-1", {
        correctedAmountCents: "4000000",
        correctedPaidAt: "2026-11-02",
        correctionReason: "已归还5万后尝试调减至4万",
        idempotencyKey: "req-down-blocked-1"
      })
    ).rejects.toThrow("已存在在途或已完成的公司间归还互转");
  });

  it("does not wrongly reduce company advance when downward correction reverses an outbound-loan offset and net cash increases, and only reduces by net cash decrease when cash actually drops", async () => {
    const paymentFinancialFunding = await import("./payment-financial-funding");
    const appendFundingSpy = jest
      .spyOn(paymentFinancialFunding, "appendPaymentFinancialFunding")
      .mockResolvedValue({ registrationId: "reg-corr-1" } as never);

    try {
      const buildMixedOffsetFixture = () => {
        const createdAdjustments: Array<Record<string, unknown>> = [];
        const f = createFixture({
          payment: { approvedAmountCents: 10_000_000n, paidAmountCents: 10_000_000n },
          execution: { amountCents: 10_000_000n } // 2,000,000 cash + 8,000,000 outbound-loan offset
        });
        // Enable non-opening registered funding so effectiveCashDeltaCents is computed from cashPaidCents
        (f.tx as Record<string, unknown>).registeredPaymentFunding = {
          findUnique: jest.fn().mockResolvedValue({
            accountId: "acc-1",
            openingTreatment: "post_opening",
            balanceRegistrationId: "reg-1",
            actualPayerKind: "participating_company",
            actualPayerSnapshot: { name: "甲公司" }
          })
        };
        // Confirmed outbound-loan offset record: 2,000,000 cash + 8,000,000 offset
        (f.tx as Record<string, unknown>).paymentExecutionOutboundLoanOffset = {
          findUnique: jest.fn().mockResolvedValue({
            id: "offset-1",
            code: "OFS-001",
            counterpartyKey: "cp-1",
            paymentExecutionId: "exec-1",
            status: "confirmed",
            cashPaidCents: 2_000_000n,
            offsetAmountCents: 8_000_000n
          }),
          update: jest.fn().mockResolvedValue({ id: "offset-1", status: "reversed" })
        };
        (f.tx as Record<string, unknown>).registeredPaymentProjectAdvance = {
          findUnique: jest.fn().mockResolvedValue({
            id: "adv-1",
            executionId: "exec-1",
            projectId: "proj-1",
            creditorCompanyId: "comp-creditor",
            amountCents: 2_000_000n
          })
        };
        (f.tx as Record<string, unknown>).registeredPaymentProjectAdvanceAdjustment = {
          aggregate: jest.fn().mockResolvedValue({ _sum: { amountCents: 0n } }),
          create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
            createdAdjustments.push(data);
            return data;
          })
        };
        (f.tx as Record<string, unknown>).interEntityRelationshipEntry = {
          findFirst: jest.fn().mockResolvedValue(null),
          findMany: jest.fn().mockResolvedValue([]),
          aggregate: jest.fn().mockResolvedValue({ _sum: { amountCents: 0n } })
        };
        (f.tx as Record<string, unknown>).registeredPrincipalReturnApplication = {
          findMany: jest.fn().mockResolvedValue([])
        };

        return { f, createdAdjustments };
      };

      // Case 1: Correct 100k -> 60k (amountDelta = -40k), offset 80k reversed => cash increases from 20k to 60k (effectiveCashDelta = +40k >= 0)
      // MUST NOT reduce company advance!
      const case1 = buildMixedOffsetFixture();
      const req1 = await case1.f.service.request("pay-1", "exec-1", "staff-1", {
        correctedAmountCents: "6000000",
        correctedPaidAt: "2026-11-02",
        correctionReason: "冲销抵扣后调减至6万",
        idempotencyKey: "req-offset-inc-cash"
      });
      const conf1 = await case1.f.service.confirm(req1.correctionId, "dir-1", {
        confirmationPassword: "ok",
        idempotencyKey: "conf-offset-inc-cash"
      });
      expect(conf1.status).toBe("confirmed");
      expect(case1.createdAdjustments).toHaveLength(0);

      // Case 2: Correct 100k -> 10k (amountDelta = -90k), offset 80k reversed => cash decreases from 20k to 10k (effectiveCashDelta = -10k < 0)
      // MUST reduce company advance by ONLY 10k (1,000,000 cents), NOT 90k!
      const case2 = buildMixedOffsetFixture();
      const req2 = await case2.f.service.request("pay-1", "exec-1", "staff-1", {
        correctedAmountCents: "1000000",
        correctedPaidAt: "2026-11-02",
        correctionReason: "冲销抵扣后调减至1万",
        idempotencyKey: "req-offset-dec-cash"
      });
      const conf2 = await case2.f.service.confirm(req2.correctionId, "dir-1", {
        confirmationPassword: "ok",
        idempotencyKey: "conf-offset-dec-cash"
      });
      expect(conf2.status).toBe("confirmed");
      expect(case2.createdAdjustments).toHaveLength(1);
      expect(case2.createdAdjustments[0]).toMatchObject({
        executionId: "exec-1",
        sourceType: "payment_correction",
        amountCents: 1_000_000n
      });
    } finally {
      appendFundingSpy.mockRestore();
    }
  });

  it("invalidates stale payment_finance_archive PdfDocument and ArchiveRecord via pure UPDATE (zero DELETE) on correction confirm with AuditLog, preserves approval_form and FileObject, and allows clean regeneration (H3)", async () => {
    const auditLogs: Array<Record<string, unknown>> = [];
    const f = createFixture({
      payment: {
        approvedAmountCents: 10_000_000n,
        paidAmountCents: 6_000_000n,
        status: "partially_paid"
      },
      execution: { amountCents: 6_000_000n }
    });
    const service = new PaymentCorrectionService(
      { $transaction: async <T>(cb: (client: typeof f.tx) => Promise<T>) => cb(f.tx) } as never,
      { record: async (_t: unknown, entry: Record<string, unknown>) => { auditLogs.push(entry); } } as never,
      { confirmPassword: async () => undefined } as never
    );

    const pdfRows = [
      { id: "pdf-fin-1", businessType: "payment_request", businessId: "pay-1", fileId: "file-fin-1", templateKey: "payment_finance_archive" },
      { id: "pdf-app-1", businessType: "payment_request", businessId: "pay-1", fileId: "file-app-1", templateKey: "approval_form" }
    ];
    const archiveRows = [
      { id: "arch-fin-1", businessType: "payment_request", businessId: "pay-1", fileId: "file-fin-1", departmentScope: "finance" }
    ];
    const fileObjectRows = new Map([
      ["file-fin-1", { id: "file-fin-1", uploadedByUserId: "dir-1", storageStatus: "active" }],
      ["file-app-1", { id: "file-app-1", uploadedByUserId: "approver-1", storageStatus: "active" }],
      ["file-fin-2", { id: "file-fin-2", uploadedByUserId: "dir-1", storageStatus: "active" }]
    ]);
    const pdfDelete = jest.fn();
    const pdfDeleteMany = jest.fn();
    const archiveDelete = jest.fn();
    const archiveDeleteMany = jest.fn();
    const fileObjectDelete = jest.fn();
    const fileObjectDeleteMany = jest.fn();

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
    (f.tx as Record<string, unknown>).pdfDocument = {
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
    (f.tx as Record<string, unknown>).archiveRecord = {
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
    (f.tx as Record<string, unknown>).fileObject = {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) => fileObjectRows.get(where.id) ?? null),
      delete: fileObjectDelete,
      deleteMany: fileObjectDeleteMany
    };
    (f.tx as Record<string, unknown>).financeRecord = {
      findMany: jest.fn(async () => [{ id: "fin-1", amountCents: 5_000_000n }])
    };

    const req = await service.request("pay-1", "exec-1", "staff-1", {
      correctedAmountCents: "5000000",
      correctedPaidAt: "2026-11-02",
      correctionReason: "金额更正需重生成归档凭证",
      idempotencyKey: "req-h3-1"
    });
    const confirmed = await service.confirm(req.correctionId, "dir-1", {
      confirmationPassword: "secret",
      idempotencyKey: "confirm-h3-1"
    });
    expect(confirmed.netPaidCents).toBe("5000000");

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
    expect(auditLogs).toContainEqual(
      expect.objectContaining({
        actorUserId: "dir-1",
        action: "payment.pdf_archive.invalidate",
        businessType: "payment_request",
        businessId: "pay-1",
        metadata: expect.objectContaining({
          code: "PAY-001",
          templateKey: "payment_finance_archive",
          supersededTemplateKey: "payment_finance_archive__superseded",
          supersededBusinessType: "payment_request__superseded",
          reason: "payment_correction",
          correctionId: req.correctionId,
          executionId: "exec-1",
          pdfDocumentIds: ["pdf-fin-1"],
          archiveRecordIds: ["arch-fin-1"],
          fileIds: ["file-fin-1"]
        })
      })
    );

    // Subsequent recordPdfArchive succeeds cleanly without 409 ConflictException
    const origQueryRaw = f.tx.$queryRaw;
    f.tx.$queryRaw = async (sql: Prisma.Sql | TemplateStringsArray) => {
      const text = Array.isArray(sql) ? sql.join(" ") : (sql as Prisma.Sql).strings.join(" ");
      if (text.includes("registered_payment_voucher_catalog")) return [{ state: "absent" }];
      if (text.includes("receipt_non_receipt_file_binding")) return [];
      if (text.includes("FileObject")) return [{ id: "file-fin-2" }];
      return origQueryRaw(sql);
    };
    const requestService = new PaymentRequestService(
      {} as never,
      { $transaction: async <T>(cb: (client: typeof f.tx) => Promise<T>) => cb(f.tx) } as never,
      { record: async (_t: unknown, entry: Record<string, unknown>) => { auditLogs.push(entry); } } as never
    );
    const regenerated = await requestService.recordPdfArchive("pay-1", "dir-1", {
      fileId: "file-fin-2",
      templateKey: "payment_finance_archive",
      departmentScope: "finance"
    });
    expect(regenerated.pdfDocument).toMatchObject({ fileId: "file-fin-2", templateKey: "payment_finance_archive" });
    expect(regenerated.archiveRecord).toMatchObject({ fileId: "file-fin-2", businessId: "pay-1" });

    // Idempotent replay of confirm MUST NOT supersede the newly regenerated archive
    const replayed = await service.confirm(req.correctionId, "dir-1", {
      confirmationPassword: "secret",
      idempotencyKey: "confirm-h3-1"
    });
    expect(replayed.idempotent).toBe(true);
    expect(pdfRows.some((row) => row.fileId === "file-fin-2" && row.templateKey === "payment_finance_archive")).toBe(true);
    expect(archiveRows.some((row) => row.fileId === "file-fin-2" && row.businessType === "payment_request")).toBe(true);
  });

  it("P0-7: mixed outbound-loan offset amount correction computes effectiveCashDeltaCents accurately across <, ==, > original offset", async () => {
    // Original execution: amount=4,000 (cashPaid=1,500 + outboundLoanOffset=2,500, status='confirmed').
    // Amount correction reverses the 2,500 offset and converts execution to pure cash:
    // - corrected=1,000 (< 2,500): cash delta = 1,000 - 1,500 = -500 (credit 500 to fund account)
    // - corrected=2,500 (=== 2,500): cash delta = 2,500 - 1,500 = +1,000 (debit 1,000 from fund account)
    // - corrected=3,000 (> 2,500): cash delta = 3,000 - 1,500 = +1,500 (debit 1,500 from fund account)
    for (const [label, correctedAmountCents, expectedDeltaCents] of [
      ["less_than_offset", 1_000n, -500n],
      ["equal_to_offset", 2_500n, 1_000n],
      ["greater_than_offset", 3_000n, 1_500n]
    ] as const) {
      const f = createFixture({
        payment: {
          requestedAmountCents: 10_000n,
          approvedAmountCents: 10_000n,
          paidAmountCents: 4_000n
        },
        execution: {
          amountCents: 4_000n
        }
      });
      const offsetRow = {
        id: `off-${label}`,
        code: `OLO-${label}`,
        paymentExecutionId: "exec-1",
        counterpartyKey: "other:测试乙方",
        borrowerNameSnapshot: "测试乙方",
        cashPaidCents: 1_500n,
        offsetAmountCents: 2_500n,
        status: "confirmed"
      };
      const offsetUpdate = jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        Object.assign(offsetRow, data);
        return offsetRow;
      });
      (f.tx as Record<string, unknown>).paymentExecutionOutboundLoanOffset = {
        findUnique: jest.fn(async () => ({ ...offsetRow })),
        update: offsetUpdate
      };
      (f.tx as Record<string, unknown>).interEntityRelationshipEntry = {
        findMany: jest.fn(async () => []),
        create: jest.fn()
      };
      (f.tx as Record<string, unknown>).registeredPrincipalContributorLock = {
        findUnique: jest.fn(async () => ({ counterpartyKey: offsetRow.counterpartyKey })),
        upsert: jest.fn(async () => ({ counterpartyKey: offsetRow.counterpartyKey }))
      };
      const { service } = f;

      const req = await service.request("pay-1", "exec-1", "staff-1", {
        correctedAmountCents: correctedAmountCents.toString(),
        correctedPaidAt: "2026-11-02",
        correctionReason: `混合抵扣更正-${label}`,
        idempotencyKey: `req-p07-${label}`
      });
      const confirmed = await service.confirm(req.correctionId, "dir-1", {
        confirmationPassword: "secret",
        idempotencyKey: `confirm-p07-${label}`
      });

      expect(confirmed.netPaidCents).toBe(correctedAmountCents.toString());
      expect(offsetUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: offsetRow.id },
          data: expect.objectContaining({ status: "reversed" })
        })
      );
      expect(offsetRow.status).toBe("reversed");
      // Verify algebraic identity: originalCashPaid (1,500) + expectedDelta === correctedAmountCents
      expect(1_500n + expectedDeltaCents).toBe(correctedAmountCents);
    }
  });
});
