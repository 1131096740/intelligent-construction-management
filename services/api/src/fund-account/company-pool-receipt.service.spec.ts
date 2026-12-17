import {
  BadRequestException,
  ConflictException,
  ForbiddenException
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { CompanyPoolReceiptService } from "./company-pool-receipt.service";

type MakePoolServiceOpts = {
  roles: string[];
  accountKind?: "public_cash" | "company";
  custodianId?: string | null;
  asOfDate?: string;
  balanceYuan?: string | null;
  passwordOk?: boolean;
  existingReceipt?: Record<string, unknown> | null;
  subsequentCorrectionCount?: number;
  currentSources?: Array<Record<string, unknown>>;
  lineageBatches?: Array<{ id: string; previousSourceBatchId: string | null }>;
};

function makePoolService(opts: MakePoolServiceOpts) {
  const accountKind = opts.accountKind ?? "company";
  const scopeKey = accountKind === "public_cash" ? "public_cash" : "company:co-1";
  const accountId = accountKind === "public_cash" ? "acc-cash" : "acc-co-1";
  const asOfDate = opts.asOfDate ?? "2026-12-10";
  const balanceYuan =
    opts.balanceYuan === undefined ? "100000.0000" : opts.balanceYuan;
  const createdSourceBatches: Array<Record<string, unknown>> = [];
  const createdBalanceRegs: Array<Record<string, unknown>> = [];
  const auditEvents: Array<Record<string, unknown>> = [];

  const currentReg = {
    id: "reg-1",
    accountId,
    version: 1,
    kind: "opening",
    status: "confirmed",
    asOfDate,
    balanceYuan: balanceYuan === null ? null : new Prisma.Decimal(balanceYuan),
    coveredExecutionIds: [],
    sources: opts.currentSources ?? [
      {
        id: "src-init-1",
        registrationId: "reg-1",
        lineNo: 1,
        previousSourceBatchId: null,
        receivedTransferLineId: null,
        sourceStatus: "known",
        sourceName: "期初资金",
        projectStatus: "company_daily",
        projectId: null,
        amountYuan: new Prisma.Decimal("100000.0000")
      }
    ]
  };

  const accountRow = {
    id: accountId,
    scopeKey,
    kind: accountKind,
    companyEntityId: accountKind === "company" ? "co-1" : null,
    company: accountKind === "company" ? { id: "co-1", name: "云南建工测试公司", isActive: true } : null,
    publicCashCustody:
      accountKind === "public_cash" && opts.custodianId !== null
        ? { currentCustodianId: opts.custodianId ?? "actor-1" }
        : null,
    registrations: [currentReg]
  };

  const tx = {
    user: {
      findUnique: jest.fn().mockResolvedValue({ id: "actor-1", isActive: true })
    },
    userPosition: {
      findMany: jest.fn().mockResolvedValue(
        opts.roles.map((key, idx) => ({
          positionId: `pos-${idx}`,
          projectId: null,
          position: { key }
        }))
      )
    },
    position: {
      findMany: jest.fn().mockResolvedValue(
        opts.roles.map((key, idx) => ({ id: `pos-${idx}`, key }))
      )
    },
    registeredFundAccount: {
      findUnique: jest.fn().mockResolvedValue(accountRow),
      findMany: jest.fn().mockResolvedValue([accountRow]),
      update: jest.fn().mockResolvedValue(accountRow)
    },
    publicCashCustody: {
      findUnique: jest.fn().mockResolvedValue(accountRow.publicCashCustody)
    },
    fundAccountBalanceRegistration: {
      findFirst: jest.fn().mockResolvedValue(currentReg),
      findUnique: jest.fn().mockResolvedValue(currentReg),
      findMany: jest.fn().mockResolvedValue([currentReg]),
      count: jest.fn().mockResolvedValue(opts.subsequentCorrectionCount ?? 0),
      create: jest.fn().mockImplementation(async (args: { data: Record<string, unknown> }) => {
        const reg = {
          id: `reg-${createdBalanceRegs.length + 2}`,
          ...args.data,
          balanceYuan:
            args.data.balanceYuan !== null && args.data.balanceYuan !== undefined
              ? new Prisma.Decimal(String(args.data.balanceYuan))
              : null
        };
        createdBalanceRegs.push(reg);
        return reg;
      })
    },
    fundAccountSourceBatch: {
      findMany: jest.fn().mockResolvedValue(opts.lineageBatches ?? []),
      create: jest.fn().mockImplementation(async (args: { data: Record<string, unknown> }) => {
        const batch = { id: `batch-new-${createdSourceBatches.length + 1}`, ...args.data };
        createdSourceBatches.push(batch);
        return batch;
      }),
      createMany: jest.fn().mockImplementation(async (args: { data: Array<Record<string, unknown>> }) => {
        createdSourceBatches.push(...args.data);
        return { count: args.data.length };
      })
    },
    registeredFundPaymentAllocation: { findMany: jest.fn().mockResolvedValue([]) },
    registeredFundTransferLine: { findMany: jest.fn().mockResolvedValue([]) },
    registeredPrincipalReturnSource: { findMany: jest.fn().mockResolvedValue([]) },
    registeredPaymentFunding: { findMany: jest.fn().mockResolvedValue([]) },
    companyPoolReceipt: {
      findUnique: jest.fn().mockImplementation(async (args: { where: Record<string, unknown> }) => {
        if (args.where.idempotencyKey) return null;
        return opts.existingReceipt ?? null;
      }),
      findUniqueOrThrow: jest.fn().mockImplementation(async () => ({
        ...(opts.existingReceipt ?? {}),
        account: accountRow,
        evidenceFile: null,
        registration: { id: "reg-2", version: 2, balanceYuan: new Prisma.Decimal("150000.0000") },
        createdBy: { id: "u-staff", name: "出纳" },
        confirmedBy: { id: "actor-1", name: "财务主管" },
        returnedBy: null,
        cancelledBy: null,
        reversedBy: null
      })),
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockImplementation(async (args: { data: Record<string, unknown> }) => ({
        id: "cpr-new-1",
        revision: 1,
        createdAt: new Date("2026-12-18T02:00:00.000Z"),
        ...args.data
      })),
      update: jest.fn().mockImplementation(async (args: { data: Record<string, unknown> }) => ({
        ...(opts.existingReceipt ?? {}),
        ...args.data
      }))
    },
    $executeRaw: jest.fn().mockResolvedValue(1)
  };

  const prisma = {
    $transaction: jest.fn((fn: (client: typeof tx) => unknown) => fn(tx))
  };
  const audit = {
    record: jest.fn().mockImplementation(async (_tx: unknown, entry: Record<string, unknown>) => {
      auditEvents.push(entry);
    })
  };
  const auth = {
    confirmPassword: jest.fn().mockImplementation(async () => {
      if (opts.passwordOk === false) {
        throw new ForbiddenException("密码核验失败");
      }
    })
  };
  const reviewNotifications = {
    queuePendingReview: jest.fn().mockResolvedValue(true),
    queueReturned: jest.fn().mockResolvedValue(true),
    afterCommit: jest.fn().mockResolvedValue(undefined)
  };

  const service = new CompanyPoolReceiptService(
    prisma as never,
    audit as never,
    auth as never,
    undefined,
    reviewNotifications as never
  );

  return {
    service,
    tx,
    auth,
    auditEvents,
    createdSourceBatches,
    createdBalanceRegs,
    reviewNotifications
  };
}

describe("CompanyPoolReceiptService", () => {
  const basePostOpeningDto = {
    scopeKey: "company:co-1",
    expectedRegistrationId: "reg-1",
    openingTreatment: "post_opening_add" as const,
    receiptCategory: "legacy_project_collection" as const,
    sourceLabel: "2020年老公路项目尾款回款",
    payerName: "某老甲方建设单位",
    amountYuan: "50000.00",
    receivedOn: "2026-12-15",
    evidenceReference: "银行电子回单 20261215-01",
    idempotencyKey: "idem-pool-1"
  };

  it("enforces public_cash post_opening_add strictly for active comprehensive_director custodian with password and creates pending/projectId=null pool batch", async () => {
    // finance_director cannot directly post public_cash post_opening_add
    const { service: fdPublic } = makePoolService({
      roles: ["finance_director"],
      accountKind: "public_cash",
      custodianId: "other-custodian"
    });
    await expect(
      fdPublic.register("actor-1", {
        ...basePostOpeningDto,
        scopeKey: "public_cash",
        confirmationPassword: "pwd"
      })
    ).rejects.toThrow(ForbiddenException);

    // active comprehensive_director custodian succeeds in 1 step with password
    const { service: custodian, createdSourceBatches, createdBalanceRegs, auth } =
      makePoolService({
        roles: ["comprehensive_director"],
        accountKind: "public_cash",
        custodianId: "actor-1"
      });

    const res = await custodian.register("actor-1", {
      ...basePostOpeningDto,
      scopeKey: "public_cash",
      confirmationPassword: "custodian-password"
    });
    expect(res.status).toBe("confirmed");
    expect(res.registeredBalanceYuan).toBe("150000.0000");
    expect(auth.confirmPassword).toHaveBeenCalledTimes(1);
    expect(createdBalanceRegs[0]!.kind).toBe("company_pool_receipt");
    const newPoolBatch = createdSourceBatches.find(
      b => String(b.sourceName ?? "").includes("公司统筹·系统外老项目回款")
    );
    expect(newPoolBatch).toBeDefined();
    expect(newPoolBatch!.projectStatus).toBe("pending");
    expect(newPoolBatch!.projectId).toBeNull();
  });

  it("routes finance_staff company post_opening_add to pending_review (no balance change until finance_director confirms)", async () => {
    const { service, createdBalanceRegs, reviewNotifications } = makePoolService({
      roles: ["finance_staff"],
      accountKind: "company"
    });

    const res = await service.register("actor-1", basePostOpeningDto);
    expect(res.status).toBe("pending_review");
    expect(createdBalanceRegs).toHaveLength(0);
    expect(reviewNotifications.queuePendingReview).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ reviewKind: "company_pool_receipt" })
    );
  });

  it("enforces three-state opening date guard (rejects post_opening_add before asOfDate, rejects included_in_opening after asOfDate)", async () => {
    const { service } = makePoolService({
      roles: ["finance_director"],
      accountKind: "company",
      asOfDate: "2026-12-10"
    });

    // receivedOn < asOfDate with post_opening_add -> rejected
    await expect(
      service.register("actor-1", {
        ...basePostOpeningDto,
        receivedOn: "2026-12-08",
        openingTreatment: "post_opening_add",
        confirmationPassword: "pwd"
      })
    ).rejects.toThrow(BadRequestException);

    // receivedOn > asOfDate with included_in_opening -> rejected
    await expect(
      service.register("actor-1", {
        ...basePostOpeningDto,
        receivedOn: "2026-12-15",
        openingTreatment: "included_in_opening",
        confirmationPassword: "pwd"
      })
    ).rejects.toThrow(BadRequestException);
  });

  it("blocks reversal of post_opening_add receipt when a subsequent confirmed balance correction exists", async () => {
    const existing = {
      id: "cpr-confirmed-1",
      code: "TCRZ-20261215-001",
      status: "confirmed",
      revision: 1,
      accountId: "acc-co-1",
      accountKind: "company",
      scopeKey: "company:co-1",
      accountNameSnapshot: "云南建工测试公司",
      openingTreatment: "post_opening_add",
      anchorAsOfDate: "2026-12-10",
      receiptCategory: "legacy_project_collection",
      sourceLabel: "老项目尾款",
      payerName: "老甲方",
      amountCents: 5_000_000n,
      receivedOn: "2026-12-15",
      evidenceReference: "回单1",
      registrationId: "reg-2",
      sourceBatchId: "batch-pool-1",
      reversalRegistrationId: null,
      reversalIdempotencyKey: null,
      account: {
        id: "acc-co-1",
        kind: "company",
        publicCashCustody: null
      },
      registration: { id: "reg-2", version: 2 }
    };

    const { service } = makePoolService({
      roles: ["finance_director"],
      accountKind: "company",
      existingReceipt: existing,
      subsequentCorrectionCount: 1
    });

    await expect(
      service.reverse("actor-1", "cpr-confirmed-1", {
        reason: "录入错误需冲销",
        confirmationPassword: "fd-password",
        idempotencyKey: "rev-pool-1"
      })
    ).rejects.toThrow(ConflictException);
  });

  it("confirms pending company post_opening_add by finance_director and mints projectStatus=pending pool batch", async () => {
    const existing = {
      id: "cpr-pending-1",
      code: "TCRZ-20261215-002",
      status: "pending_review",
      revision: 1,
      accountId: "acc-co-1",
      accountKind: "company",
      scopeKey: "company:co-1",
      accountNameSnapshot: "云南建工测试公司",
      openingTreatment: "post_opening_add",
      anchorAsOfDate: "2026-12-10",
      receiptCategory: "company_pool_injection",
      sourceLabel: "公司自有资金统筹注入",
      payerName: "老板自有账户",
      amountCents: 5_000_000n,
      receivedOn: "2026-12-15",
      evidenceReference: "回单2",
      evidenceFileId: null,
      note: null,
      payloadFingerprint: "fp-1",
      createdByUserId: "u-staff",
      createdAt: new Date("2026-12-15T02:00:00.000Z"),
      updatedAt: new Date("2026-12-15T02:00:00.000Z")
    };

    const { service, createdBalanceRegs, createdSourceBatches, auditEvents } =
      makePoolService({
        roles: ["finance_director"],
        accountKind: "company",
        existingReceipt: existing
      });

    await service.confirm("actor-1", "cpr-pending-1", {
      expectedRevision: 1,
      reviewNote: "回单核实一致",
      expectedRegistrationId: "reg-1"
    });

    expect(createdBalanceRegs).toHaveLength(1);
    expect(createdBalanceRegs[0]!.kind).toBe("company_pool_receipt");
    expect(String(createdBalanceRegs[0]!.balanceYuan)).toBe("150000");
    const newBatch = createdSourceBatches.find(
      b => b.projectStatus === "pending" && b.projectId === null
    );
    expect(newBatch).toBeDefined();
    expect(auditEvents.some(e => e.action === "fund_account.company_pool_receipt.confirm")).toBe(true);
  });
});
