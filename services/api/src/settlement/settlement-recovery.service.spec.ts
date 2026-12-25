import { SettlementRecoveryService } from "./settlement-recovery.service";

const audit = { record: jest.fn() };
const auth = { confirmPassword: jest.fn() };
const files = { assertCanAttachUnlinkedFile: jest.fn() };

function balance(overrides: Record<string, unknown> = {}) {
  return {
    id: "balance-1", settlementId: "settlement-1", projectId: "project-1", contractId: "contract-1",
    originalAmountCents: 1_000n, resolvedAmountCents: 0n, outstandingAmountCents: 1_000n,
    status: "open", revision: 1, ...overrides
  };
}

function context(currentBalance = balance()) {
  const tx = {
    $queryRaw: jest.fn(),
    settlementRecoveryBalance: { findUnique: jest.fn().mockResolvedValue(currentBalance), create: jest.fn(), update: jest.fn() },
    settlementRecoveryEntry: { findUnique: jest.fn().mockResolvedValue(null), findFirst: jest.fn(), create: jest.fn() },
    projectMember: { findFirst: jest.fn().mockResolvedValue({ id: "member-1" }) },
    paymentRequest: { findUnique: jest.fn() }
  };
  const prisma = { $transaction: jest.fn((callback: (client: typeof tx) => unknown) => callback(tx)) };
  return { tx, service: new SettlementRecoveryService(prisma as never, audit as never, auth as never, files as never) };
}

describe("SettlementRecoveryService", () => {
  beforeEach(() => jest.clearAllMocks());

  it("creates a positive recovery balance once for an effective negative settlement", async () => {
    const { tx, service } = context();
    tx.settlementRecoveryBalance.findUnique.mockResolvedValueOnce(null);
    tx.settlementRecoveryBalance.create.mockResolvedValue(balance());

    await service.ensureBalanceForEffectiveSettlement(tx as never, {
      id: "settlement-1", projectId: "project-1", contractId: "contract-1", amountCents: -1_000n
    }, "contract-director-1");

    expect(tx.settlementRecoveryBalance.create).toHaveBeenCalledWith({ data: expect.objectContaining({ originalAmountCents: 1_000n, outstandingAmountCents: 1_000n }) });
  });

  it("rejects a recovery amount beyond the locked outstanding balance", async () => {
    const { service } = context();
    await expect(service.record("settlement-1", "finance-1", {
      entryType: "refund", amountCents: "1001", occurredOn: "2026-07-27", evidenceFileId: "file-1",
      reason: "退款到账", idempotencyKey: "recovery-1", confirmationPassword: "confirmed"
    })).rejects.toThrow("回收金额超过待处理余额");
  });

  it("records a partial refund with a new balance revision", async () => {
    const { tx, service } = context();
    tx.settlementRecoveryEntry.create.mockResolvedValue({ id: "entry-1", evidenceFileId: "file-1" });
    tx.settlementRecoveryBalance.update.mockResolvedValue(balance({ resolvedAmountCents: 400n, outstandingAmountCents: 600n, status: "partially_resolved", revision: 2 }));

    await service.record("settlement-1", "finance-1", {
      entryType: "refund", amountCents: "400", occurredOn: "2026-07-27", evidenceFileId: "file-1",
      reason: "退款到账", idempotencyKey: "recovery-2", confirmationPassword: "confirmed"
    });

    expect(tx.settlementRecoveryBalance.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ resolvedAmountCents: 400n, outstandingAmountCents: 600n, status: "partially_resolved" })
    }));
  });

  it("reverses a recorded refund instead of deleting its historical fact", async () => {
    const { tx, service } = context(balance({
      resolvedAmountCents: 400n,
      outstandingAmountCents: 600n,
      status: "partially_resolved",
      revision: 2
    }));
    tx.settlementRecoveryEntry.findFirst
      .mockResolvedValueOnce({ id: "entry-1", balanceId: "balance-1", entryType: "refund", amountCents: 400n })
      .mockResolvedValueOnce(null);
    tx.settlementRecoveryEntry.create.mockResolvedValue({ id: "reversal-1", evidenceFileId: "file-reversal" });
    tx.settlementRecoveryBalance.update.mockResolvedValue(balance({ revision: 3 }));

    await service.reverse("settlement-1", "entry-1", "finance-1", {
      reason: "原退款登记有误",
      evidenceFileId: "file-reversal",
      idempotencyKey: "reversal-1",
      confirmationPassword: "confirmed"
    });

    expect(tx.settlementRecoveryEntry.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        entryType: "reversal",
        amountCents: 400n,
        reversalOfEntryId: "entry-1"
      })
    });
    expect(tx.settlementRecoveryBalance.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        resolvedAmountCents: 0n,
        outstandingAmountCents: 1_000n,
        status: "open"
      })
    }));
  });

  it("blocks ordinary employees and super_admin from reading negative settlement recovery details while allowing finance/contract_director (P1-9)", async () => {
    const buildReadService = (globalRole: string | null, projectRole: string | null) => {
      const prisma = {
        settlementRecoveryBalance: { findUnique: jest.fn().mockResolvedValue(balance()) },
        settlementRecoveryEntry: { findMany: jest.fn().mockResolvedValue([{ id: "entry-1" }]) },
        settlement: { findUnique: jest.fn().mockResolvedValue({ id: "settlement-1", projectId: "project-1", preparedByUserId: "preparer-1" }) },
        userPosition: {
          findMany: jest.fn(({ where }: { where: { projectId: string | null } }) =>
            Promise.resolve(
              where.projectId === null && globalRole
                ? [{ positionId: "pos-global", projectId: null }]
                : []
            )
          )
        },
        projectMember: {
          findMany: jest.fn().mockResolvedValue(
            projectRole ? [{ projectId: "project-1", positionKey: projectRole }] : []
          )
        },
        position: {
          findMany: jest.fn().mockResolvedValue(
            globalRole ? [{ id: "pos-global", key: globalRole }] : []
          )
        },
        $queryRaw: jest.fn().mockResolvedValue([])
      };
      return new SettlementRecoveryService(prisma as never, audit as never, auth as never, files as never);
    };

    await expect(
      buildReadService(null, "employee").listForSettlement("settlement-1", ["project-1"], "emp-1")
    ).rejects.toThrow("当前账号无权查看该结算的负结算追回明细");

    await expect(
      buildReadService("super_admin", null).listForSettlement("settlement-1", ["project-1"], "sa-1")
    ).rejects.toThrow("系统管理员账号不可查看负结算追回明细");

    await expect(
      buildReadService(null, "finance_staff").listForSettlement("settlement-1", ["project-1"], "fin-1")
    ).resolves.toMatchObject({
      balance: { id: "balance-1" },
      entries: [{ id: "entry-1" }]
    });
  });

  it("checks balance existence, finance membership, and replay before bcrypt on record and reverse", async () => {
    const auth = {
      preparePasswordConfirmation: jest.fn(),
      assertConfirmedPasswordInTransaction: jest.fn(),
      confirmPassword: jest.fn()
    };
    const prisma = {
      settlementRecoveryBalance: {
        findUnique: jest.fn().mockResolvedValue({
          id: "bal-1",
          projectId: "project-1",
          outstandingAmountCents: 1000n
        })
      },
      projectMember: { findFirst: jest.fn().mockResolvedValue(null) },
      settlementRecoveryEntry: { findUnique: jest.fn().mockResolvedValue(null), findFirst: jest.fn().mockResolvedValue(null) },
      $transaction: jest.fn()
    };
    const service = new SettlementRecoveryService(
      prisma as never,
      { record: jest.fn() } as never,
      auth as never,
      {} as never
    );

    await expect(
      service.record("settlement-1", "outsider-1", {
        entryType: "refund",
        amountCents: "100",
        occurredOn: "2026-11-01",
        idempotencyKey: "idem-rec-1",
        evidenceFileId: "file-1",
        reason: "退款",
        confirmationPassword: "wrong"
      } as never)
    ).rejects.toThrow("仅所属项目财务人员可以登记退款或抵扣");

    await expect(
      service.reverse("settlement-1", "entry-1", "outsider-1", {
        idempotencyKey: "idem-rev-1",
        evidenceFileId: "file-1",
        reason: "冲销",
        confirmationPassword: "wrong"
      } as never)
    ).rejects.toThrow("仅所属项目财务人员可以登记退款或抵扣");

    expect(auth.preparePasswordConfirmation).not.toHaveBeenCalled();
    expect(auth.confirmPassword).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("resolves relatedPaymentId by payment code on record and returns relatedPaymentCode on list", async () => {
    const { tx, service } = context();
    (tx.paymentRequest as Record<string, unknown>).findFirst = jest
      .fn()
      .mockResolvedValue({ id: "pay-uuid-1", projectId: "project-1", contractId: "contract-1" });
    tx.settlementRecoveryEntry.create.mockResolvedValue({
      id: "entry-offset-1",
      relatedPaymentId: "pay-uuid-1",
      evidenceFileId: "file-1"
    });
    tx.settlementRecoveryBalance.update.mockResolvedValue(
      balance({ resolvedAmountCents: 400n, outstandingAmountCents: 600n, status: "partially_resolved", revision: 2 })
    );

    await service.record("settlement-1", "finance-1", {
      entryType: "offset",
      amountCents: "400",
      occurredOn: "2026-07-27",
      relatedPaymentId: "FK-2026-009",
      evidenceFileId: "file-1",
      reason: "付款抵扣",
      idempotencyKey: "recovery-code-1",
      confirmationPassword: "confirmed"
    });

    expect(tx.settlementRecoveryEntry.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        relatedPaymentId: "pay-uuid-1"
      })
    });

    const readPrisma = {
      settlementRecoveryBalance: { findUnique: jest.fn().mockResolvedValue(balance()) },
      settlementRecoveryEntry: {
        findMany: jest.fn().mockResolvedValue([
          { id: "entry-offset-1", relatedPaymentId: "pay-uuid-1" },
          { id: "entry-refund-1", relatedPaymentId: null }
        ])
      },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([{ id: "pay-uuid-1", code: "FK-2026-009" }])
      }
    };
    const readService = new SettlementRecoveryService(
      readPrisma as never,
      audit as never,
      auth as never,
      files as never
    );
    const listed = await readService.listForSettlement("settlement-1", ["project-1"]);
    expect(listed?.entries).toEqual([
      { id: "entry-offset-1", relatedPaymentId: "pay-uuid-1", relatedPaymentCode: "FK-2026-009" },
      { id: "entry-refund-1", relatedPaymentId: null, relatedPaymentCode: null }
    ]);
  });
});
