import { ConflictException, ForbiddenException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { FundAccountService } from "./fund-account.service";
import { FundAccountTransferService } from "./fund-account-transfer.service";
import { fundReviewNodes, FUND_REVIEW_BUSINESS_TYPE } from "./fund-account-duty";

const REG_OPEN_ID = "10000000-0000-4000-8000-000000000001";
const REG_CORR_ID = "10000000-0000-4000-8000-000000000002";
const SRC_OPEN_ID = "20000000-0000-4000-8000-000000000001";
const ROUND_ID = "30000000-0000-4000-8000-000000000001";
const TRANSFER_ID = "40000000-0000-4000-8000-000000000001";
const SRC_BATCH_1 = "50000000-0000-4000-8000-000000000001";
const SRC_BATCH_2 = "50000000-0000-4000-8000-000000000002";

function createClassAHarness(options?: { status?: string; createdByUserId?: string }) {
  const status = options?.status ?? "pending_review";
  const createdByUserId = options?.createdByUserId ?? "finance-1";
  const account = {
    id: "acc-1",
    scopeKey: "company:co-1",
    kind: "company",
    companyEntityId: "co-1",
    writeRevision: 1
  };
  const opening = {
    id: REG_OPEN_ID,
    accountId: "acc-1",
    version: 1,
    kind: "opening",
    status: "confirmed",
    previousRegistrationId: null,
    approvalInstanceId: null,
    balanceYuan: new Prisma.Decimal("10000.0000"),
    asOfDate: "2026-10-01",
    evidenceReference: "期初对账单",
    reconciliationNote: "期初",
    reason: "期初",
    reviewNote: null,
    coveredExecutionIds: [] as string[],
    idempotencyKey: "open-1",
    payloadFingerprint: "fp-open",
    createdByUserId: "finance-1",
    confirmedByUserId: "finance-1",
    confirmedAt: new Date("2026-10-01T00:00:00Z"),
    closedByUserId: null,
    closedAt: null,
    closeReason: null,
    createdAt: new Date("2026-10-01T00:00:00Z"),
    sources: [
      {
        id: SRC_OPEN_ID,
        registrationId: REG_OPEN_ID,
        lineNo: 1,
        amountYuan: new Prisma.Decimal("10000.0000"),
        sourceStatus: "known",
        sourceName: "甲方单位",
        projectStatus: "company_daily",
        projectId: null,
        previousSourceBatchId: null
      }
    ]
  };
  let corr: Record<string, unknown> = {
    id: REG_CORR_ID,
    accountId: "acc-1",
    version: 2,
    kind: "correction",
    status,
    previousRegistrationId: REG_OPEN_ID,
    approvalInstanceId: status === "draft" ? null : ROUND_ID,
    balanceYuan: new Prisma.Decimal("9000.0000"),
    asOfDate: "2026-10-10",
    evidenceReference: "更正回单1",
    reconciliationNote: "说明1",
    reason: "核对差额",
    reviewNote: null,
    coveredExecutionIds: [] as string[],
    idempotencyKey: "corr-1",
    payloadFingerprint: "fp-corr",
    createdByUserId,
    confirmedByUserId: status === "confirmed" ? "director-1" : null,
    confirmedAt: status === "confirmed" ? new Date("2026-10-11T00:00:00Z") : null,
    closedByUserId: null,
    closedAt: null,
    closeReason: null,
    createdAt: new Date("2026-10-10T00:00:00Z")
  };
  let corrSources: Array<Record<string, unknown>> = [
    {
      id: "src-corr-1",
      registrationId: REG_CORR_ID,
      lineNo: 1,
      amountYuan: new Prisma.Decimal("9000.0000"),
      sourceStatus: "known",
      sourceName: "甲方单位",
      projectStatus: "company_daily",
      projectId: null,
      previousSourceBatchId: SRC_OPEN_ID
    }
  ];
  const rounds = new Map<string, Record<string, unknown>>([
    [
      ROUND_ID,
      {
        id: ROUND_ID,
        flowType: "fund_account_balance_correction",
        businessType: FUND_REVIEW_BUSINESS_TYPE,
        businessId: REG_CORR_ID,
        status: status === "pending_review" ? "in_progress" : status === "confirmed" ? "approved" : "withdrawn",
        currentNodeIndex: status === "confirmed" ? 1 : 0,
        frozenNodes: fundReviewNodes(),
        applicantUserId: createdByUserId
      }
    ]
  ]);
  const actionLogs: Array<Record<string, unknown>> = [];
  const auditLogs: Array<Record<string, unknown>> = [];
  const rawQueries: string[] = [];

  const tx = {
    $queryRaw: jest.fn(async (sql: Prisma.Sql) => {
      const text = Array.isArray(sql) ? sql.join("?") : sql.sql;
      rawQueries.push(text);
      if (text.includes('SELECT p."key" FROM "UserPosition"')) {
        const actor = (sql as Prisma.Sql).values?.[0];
        if (actor === "outsider-1") return [{ key: "employee" }];
        if (actor === "director-1") return [{ key: "finance_director" }];
        return [{ key: "finance_staff" }];
      }
      if (text.includes('FROM "ApprovalInstance"')) {
        const id = String((sql as Prisma.Sql).values?.[0]);
        const r = rounds.get(id);
        return r ? [r] : [];
      }
      if (text.includes("jg_fund_balance_correction_witness_key")) {
        return [{ mode: "legacy" }];
      }
      if (text.includes('FROM "FundAccountBalanceRegistration"')) {
        return [{ id: REG_CORR_ID }];
      }
      return [];
    }),
    user: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) => ({
        id: where.id,
        isActive: true
      }))
    },
    userPosition: {
      findMany: jest.fn(async ({ where }: { where: { userId: string } }) => {
        if (where.userId === "outsider-1") return [{ positionId: "pos-emp" }];
        if (where.userId === "director-1") return [{ positionId: "pos-dir" }];
        return [{ positionId: "pos-fin" }];
      })
    },
    position: {
      findMany: jest.fn(async ({ where }: { where?: { id?: { in?: string[] } } }) => {
        const all = [
          { id: "pos-fin", key: "finance_staff" },
          { id: "pos-dir", key: "finance_director" },
          { id: "pos-emp", key: "employee" }
        ];
        const ids = where?.id?.in ?? [];
        return ids.length ? all.filter(p => ids.includes(p.id)) : all;
      })
    },
    companyEntity: {
      findUnique: jest.fn(async () => ({ id: "co-1", name: "甲公司", isActive: true }))
    },
    registeredFundAccount: {
      findUnique: jest.fn(async () => account)
    },
    registeredPaymentFunding: {
      findMany: jest.fn(async () => [])
    },
    project: {
      findUnique: jest.fn(async () => ({ id: "proj-1", isActive: true }))
    },
    fundAccountBalanceRegistration: {
      findUnique: jest.fn(async ({ where }: { where: { id?: string } }) => {
        if (where.id === REG_OPEN_ID) return opening;
        if (where.id === REG_CORR_ID) return { ...corr, sources: [...corrSources] };
        return null;
      }),
      findMany: jest.fn(async ({ where }: { where?: { status?: string } } = {}) => {
        const all: Array<Record<string, unknown>> = [{ ...corr, sources: [...corrSources] }, opening];
        return where?.status ? all.filter(item => item.status === where.status) : all;
      }),
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        corr = { ...corr, ...data };
        return { ...corr };
      }),
      updateMany: jest.fn(async ({ where, data }: { where: { status?: string }; data: Record<string, unknown> }) => {
        if (where.status && corr.status !== where.status) return { count: 0 };
        corr = { ...corr, ...data };
        return { count: 1 };
      })
    },
    fundAccountSourceBatch: {
      deleteMany: jest.fn(async () => {
        const count = corrSources.length;
        corrSources = [];
        return { count };
      }),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: `src-new-${corrSources.length + 1}`, ...data };
        corrSources.push(row);
        return row;
      })
    },
    approvalInstance: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) => rounds.get(where.id) ?? null),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const id = `round-new-${rounds.size + 1}`;
        const row = { id, ...data };
        rounds.set(id, row);
        return row;
      }),
      updateMany: jest.fn(async ({ where, data }: { where: { id: string; status?: { in: string[] } }; data: Record<string, unknown> }) => {
        const r = rounds.get(where.id);
        if (!r) return { count: 0 };
        if (where.status?.in && !where.status.in.includes(String(r.status))) return { count: 0 };
        rounds.set(where.id, { ...r, ...data });
        return { count: 1 };
      })
    },
    approvalActionLog: {
      findMany: jest.fn(async ({ where }: { where?: Record<string, unknown> }) => {
        if (where?.AND) return [];
        if (where?.action === "approve") return [];
        return actionLogs;
      }),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        actionLogs.push(data);
        return data;
      })
    }
  };

  const prisma = {
    $transaction: jest.fn(async (fn: (t: unknown) => Promise<unknown>) => fn(tx))
  };
  const auditLog = {
    record: jest.fn(async (_tx: unknown, entry: Record<string, unknown>) => {
      auditLogs.push(entry);
    })
  };
  const service = new FundAccountService(
    prisma as never,
    { confirmPassword: jest.fn() } as never,
    auditLog as never
  );

  return { service, tx, getCorr: () => corr, getSources: () => corrSources, auditLogs, rawQueries };
}

describe("Wave 3 Class A: FundAccountBalanceRegistration correction withdraw -> draft -> edit/resubmit/abandon", () => {
  it("withdraws pending_review correction to draft with row lock and audit, edits with source batch rebuild, resubmits, then re-withdraws and abandons", async () => {
    const h = createClassAHarness();

    const withdrawn = await h.service.withdrawCorrection("finance-1", REG_CORR_ID, {
      idempotencyKey: "idem-withdraw-1",
      expectedApprovalInstanceId: ROUND_ID
    });
    expect(withdrawn?.status).toBe("draft");
    expect(h.getCorr().status).toBe("draft");
    expect(h.getCorr().approvalInstanceId).toBeNull();
    expect(h.rawQueries.some(q => q.includes('FROM "FundAccountBalanceRegistration"') && q.includes("FOR UPDATE"))).toBe(true);
    expect(h.auditLogs.some(log => log.action === "fund_account.correction.withdraw")).toBe(true);

    // Edit draft + rebuild FundAccountSourceBatch
    const edited = await h.service.updateCorrectionDraft("finance-1", REG_CORR_ID, {
      balanceYuan: "8500.0000",
      asOfDate: "2026-10-12",
      evidenceReference: "更正回单2",
      reconciliationNote: "补正说明",
      reason: "复核银行流水更新余额",
      sources: [
        {
          amountYuan: "8500.0000",
          sourceStatus: "known",
          sourceName: "甲方单位",
          projectStatus: "company_daily",
          projectId: null,
          previousSourceBatchId: SRC_OPEN_ID
        }
      ]
    });
    expect(edited.status).toBe("draft");
    expect(edited.balanceYuan).toBe("8500.0000");
    expect(h.tx.fundAccountSourceBatch.deleteMany).toHaveBeenCalledTimes(1);
    expect(h.getSources()).toHaveLength(1);
    expect(h.auditLogs.some(log => log.action === "fund_account.correction.draft.update")).toBe(true);

    // Resubmit draft -> pending_review with fresh ApprovalInstance
    const resubmitted = await h.service.resubmitCorrectionDraft("finance-1", REG_CORR_ID, {});
    expect(resubmitted.status).toBe("pending_review");
    expect(resubmitted.approvalInstanceId).toBeTruthy();
    expect(h.auditLogs.some(log => log.action === "fund_account.correction.resubmit")).toBe(true);

    // Re-withdraw and abandon
    await h.service.withdrawCorrection("finance-1", REG_CORR_ID, {
      idempotencyKey: "idem-withdraw-2",
      expectedApprovalInstanceId: resubmitted.approvalInstanceId!
    });
    const abandoned = await h.service.abandonCorrectionDraft("finance-1", REG_CORR_ID, {
      reason: "无需更正"
    });
    expect(abandoned.status).toBe("abandoned");
    expect(abandoned.closeReason).toBe("无需更正");
    expect(h.auditLogs.some(log => log.action === "fund_account.correction.abandon")).toBe(true);
  });

  it("blocks non-initiator with 403 and already-confirmed correction with 409", async () => {
    const other = createClassAHarness({ createdByUserId: "finance-1" });
    await expect(
      other.service.withdrawCorrection("director-1", REG_CORR_ID, {
        idempotencyKey: "idem-other",
        expectedApprovalInstanceId: ROUND_ID
      })
    ).rejects.toThrow(ForbiddenException);

    const confirmed = createClassAHarness({ status: "confirmed" });
    await expect(
      confirmed.service.withdrawCorrection("finance-1", REG_CORR_ID, {
        idempotencyKey: "idem-confirmed",
        expectedApprovalInstanceId: ROUND_ID
      })
    ).rejects.toThrow(ConflictException);
  });
});

function createF10aTransferHarness(options?: { status?: string; createdByUserId?: string }) {
  let transfer: Record<string, unknown> = {
    id: TRANSFER_ID,
    sourceAccountId: "acc-co",
    destinationAccountId: "acc-cash",
    sourceAccount: { id: "acc-co", scopeKey: "company:co-1", kind: "company" },
    destinationAccount: { id: "acc-cash", scopeKey: "public_cash", kind: "public_cash" },
    amountYuan: new Prisma.Decimal("500.0000"),
    status: options?.status ?? "pending_receipt",
    revision: 1,
    transferredOn: "2026-10-10",
    evidenceReference: "回单1",
    createdByUserId: options?.createdByUserId ?? "finance-1"
  };
  let lines: Array<Record<string, unknown>> = [
    {
      id: "line-1",
      transferId: TRANSFER_ID,
      sourceBatchId: SRC_BATCH_1,
      amountYuan: new Prisma.Decimal("500.0000"),
      sourceBatch: {
        id: SRC_BATCH_1,
        sourceStatus: "known",
        sourceName: "甲方",
        projectStatus: "company_daily",
        projectId: null
      }
    }
  ];
  const actions: Array<Record<string, unknown>> = [];
  const auditLogs: Array<Record<string, unknown>> = [];
  const callOrder: string[] = [];

  const sourceCurrentReg = {
    id: "reg-co-1",
    accountId: "acc-co",
    version: 1,
    status: "confirmed",
    balanceYuan: new Prisma.Decimal("5000.0000"),
    coveredExecutionIds: [] as string[],
    asOfDate: "2026-10-01",
    sources: [
      {
        id: SRC_BATCH_1,
        registrationId: "reg-co-1",
        lineNo: 1,
        amountYuan: new Prisma.Decimal("3000.0000"),
        sourceStatus: "known",
        sourceName: "甲方",
        projectStatus: "company_daily",
        projectId: null,
        previousSourceBatchId: null
      },
      {
        id: SRC_BATCH_2,
        registrationId: "reg-co-1",
        lineNo: 2,
        amountYuan: new Prisma.Decimal("2000.0000"),
        sourceStatus: "known",
        sourceName: "乙方",
        projectStatus: "company_daily",
        projectId: null,
        previousSourceBatchId: null
      }
    ]
  };
  const cashCurrentReg = {
    id: "reg-cash-1",
    accountId: "acc-cash",
    version: 1,
    status: "confirmed",
    balanceYuan: new Prisma.Decimal("1000.0000"),
    coveredExecutionIds: [] as string[],
    asOfDate: "2026-10-01",
    sources: []
  };

  const tx = {
    $executeRaw: jest.fn(async () => 0),
    $queryRaw: jest.fn(async (sql: Prisma.Sql) => {
      const text = Array.isArray(sql) ? sql.join("?") : sql.sql;
      if (text.includes('SELECT p."key" FROM "UserPosition"')) {
        const actor = (sql as Prisma.Sql).values?.[0];
        if (actor === "outsider-1") return [{ key: "employee" }];
        return [{ key: "finance_staff" }];
      }
      if (text.includes('FROM "RegisteredFundAccount"')) {
        return [{ id: "acc-cash" }, { id: "acc-co" }];
      }
      return [];
    }),
    user: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) => ({
        id: where.id,
        isActive: true
      }))
    },
    userPosition: {
      findMany: jest.fn(async ({ where }: { where: { userId: string } }) => {
        if (where.userId === "outsider-1") return [{ positionId: "pos-emp" }];
        return [{ positionId: "pos-fin" }];
      })
    },
    position: {
      findMany: jest.fn(async ({ where }: { where?: { id?: { in?: string[] } } }) => {
        const all = [
          { id: "pos-fin", key: "finance_staff" },
          { id: "pos-emp", key: "employee" }
        ];
        const ids = where?.id?.in ?? [];
        return ids.length ? all.filter(p => ids.includes(p.id)) : all;
      })
    },
    registeredFundAccount: {
      update: jest.fn(async () => ({}))
    },
    registeredFundTransfer: {
      findUnique: jest.fn(async () => ({ ...transfer, lines: [...lines] })),
      updateMany: jest.fn(async ({ where, data }: { where: { revision: number }; data: Record<string, unknown> }) => {
        callOrder.push(`transfer.updateMany:${String(data.status)}`);
        if (where.revision !== transfer.revision) return { count: 0 };
        transfer = {
          ...transfer,
          ...data,
          ...(typeof data.amountYuan === "string" ? { amountYuan: new Prisma.Decimal(data.amountYuan) } : {})
        };
        return { count: 1 };
      })
    },
    registeredFundTransferLine: {
      findMany: jest.fn(async () => []),
      deleteMany: jest.fn(async () => {
        callOrder.push("line.deleteMany");
        const count = lines.length;
        lines = [];
        return { count };
      }),
      createMany: jest.fn(async ({ data }: { data: Array<Record<string, unknown>> }) => {
        callOrder.push("line.createMany");
        lines = data.map((d, idx) => ({
          id: `line-new-${idx + 1}`,
          ...d,
          amountYuan: new Prisma.Decimal(String(d.amountYuan))
        }));
        return { count: lines.length };
      })
    },
    registeredFundTransferAction: {
      findUnique: jest.fn(async ({ where }: { where: { idempotencyKey: string } }) =>
        actions.find(a => a.idempotencyKey === where.idempotencyKey) ?? null
      ),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        actions.push(data);
        return data;
      })
    },
    fundAccountBalanceRegistration: {
      findFirst: jest.fn(async ({ where }: { where: { accountId: string } }) =>
        where.accountId === "acc-co" ? sourceCurrentReg : cashCurrentReg
      ),
      findMany: jest.fn(async () => [sourceCurrentReg])
    },
    fundAccountSourceBatch: {
      findMany: jest.fn(async () => sourceCurrentReg.sources)
    },
    registeredFundPaymentAllocation: {
      findMany: jest.fn(async () => [])
    }
  };

  const prisma = {
    $transaction: jest.fn(async (fn: (t: unknown) => Promise<unknown>) => fn(tx))
  };
  const audit = {
    record: jest.fn(async (_tx: unknown, entry: Record<string, unknown>) => {
      auditLogs.push(entry);
    })
  };
  const service = new FundAccountTransferService(prisma as never, audit as never);
  return { service, getTransfer: () => transfer, getLines: () => lines, auditLogs, callOrder };
}

describe("Wave 3 F10a: RegisteredFundTransfer withdraw -> draft -> edit_draft -> resubmit -> abandon", () => {
  it("withdraws pending_receipt to draft, edits lines & amount before status change on resubmit, and abandons", async () => {
    const h = createF10aTransferHarness();

    const w = await h.service.act("finance-1", TRANSFER_ID, {
      idempotencyKey: "00000000-0000-4000-8000-000000000011",
      expectedRevision: 1,
      action: "withdraw"
    });
    expect(w).toEqual({ id: TRANSFER_ID, revision: 2, status: "draft" });
    expect(h.auditLogs.some(l => l.action === "fund_account.transfer.withdraw")).toBe(true);

    const e = await h.service.act("finance-1", TRANSFER_ID, {
      idempotencyKey: "00000000-0000-4000-8000-000000000012",
      expectedRevision: 2,
      action: "edit_draft",
      transferredOn: "2026-10-12",
      evidenceReference: "修订回单",
      lines: [
        { sourceBatchId: SRC_BATCH_1, amountYuan: "300" },
        { sourceBatchId: SRC_BATCH_2, amountYuan: "450" }
      ]
    });
    expect(e).toEqual({ id: TRANSFER_ID, revision: 3, status: "draft" });
    expect((h.getTransfer().amountYuan as Prisma.Decimal).toFixed(4)).toBe("750.0000");
    expect(h.getLines()).toHaveLength(2);
    expect(h.auditLogs.some(l => l.action === "fund_account.transfer.edit_draft")).toBe(true);

    const r = await h.service.act("finance-1", TRANSFER_ID, {
      idempotencyKey: "00000000-0000-4000-8000-000000000013",
      expectedRevision: 3,
      action: "resubmit",
      transferredOn: "2026-10-12",
      evidenceReference: "重提回单",
      lines: [{ sourceBatchId: SRC_BATCH_2, amountYuan: "600" }]
    });
    expect(r).toEqual({ id: TRANSFER_ID, revision: 4, status: "pending_receipt" });
    // Verify lines are rewritten BEFORE transfer status changes from draft -> pending_receipt
    const resubmitLineCreateIdx = h.callOrder.lastIndexOf("line.createMany");
    const resubmitTransferUpdateIdx = h.callOrder.lastIndexOf("transfer.updateMany:pending_receipt");
    expect(resubmitLineCreateIdx).toBeGreaterThan(-1);
    expect(resubmitLineCreateIdx).toBeLessThan(resubmitTransferUpdateIdx);

    // Re-withdraw and abandon
    await h.service.act("finance-1", TRANSFER_ID, {
      idempotencyKey: "00000000-0000-4000-8000-000000000014",
      expectedRevision: 4,
      action: "withdraw"
    });
    const a = await h.service.act("finance-1", TRANSFER_ID, {
      idempotencyKey: "00000000-0000-4000-8000-000000000015",
      expectedRevision: 5,
      action: "abandon"
    });
    expect(a).toEqual({ id: TRANSFER_ID, revision: 6, status: "abandoned" });
    expect(h.auditLogs.some(l => l.action === "fund_account.transfer.abandon")).toBe(true);
  });

  it("blocks non-creator with 403 and already-received transfer with 409", async () => {
    const h = createF10aTransferHarness({ createdByUserId: "finance-1" });
    await expect(
      h.service.act("finance-2", TRANSFER_ID, {
        idempotencyKey: "00000000-0000-4000-8000-000000000021",
        expectedRevision: 1,
        action: "withdraw"
      })
    ).rejects.toThrow(ForbiddenException);

    const received = createF10aTransferHarness({ status: "received" });
    await expect(
      received.service.act("finance-1", TRANSFER_ID, {
        idempotencyKey: "00000000-0000-4000-8000-000000000022",
        expectedRevision: 1,
        action: "withdraw"
      })
    ).rejects.toThrow(ConflictException);
  });
});
