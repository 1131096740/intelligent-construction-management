import { BadRequestException, ConflictException, ForbiddenException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { FundPrincipalReturnService } from "./fund-principal-return.service";

function makeReduceFixture(options: {
  actorRoles: string[];
  originKind: "advance_receipt" | "payment_advance";
  originAccountKind: "company" | "public_cash";
  approvedYuan?: string;
  paidYuan?: string;
  status?: "approved" | "partially_paid";
}) {
  const application = {
    id: "app-1",
    sourceKind: options.originKind,
    sourceId: options.originKind === "advance_receipt" ? "rec-1" : "exec-1",
    projectId: "proj-1",
    contributorName: "出资人甲",
    requestedYuan: new Prisma.Decimal(options.approvedYuan ?? "1000.0000"),
    approvedYuan: new Prisma.Decimal(options.approvedYuan ?? "1000.0000"),
    paidYuan: new Prisma.Decimal(options.paidYuan ?? "400.0000"),
    reason: "归还垫资",
    status: options.status ?? "partially_paid",
    revision: 2,
    approvalInstanceId: "apr-1",
    createdByUserId: "u-comp",
    closedShortAt: null as Date | null,
    closedShortByUserId: null as string | null,
    closedShortReason: null as string | null
  };

  let createdCommand: Record<string, unknown> | null = null;
  let updatedApp: Record<string, unknown> | null = null;

  const tx = {
    user: {
      findUnique: jest.fn().mockResolvedValue({ isActive: true }),
      findMany: jest.fn().mockResolvedValue([])
    },
    userPosition: {
      findMany: jest.fn().mockResolvedValue(options.actorRoles.map((_r, i) => ({ positionId: `p-${i}` })))
    },
    position: {
      findMany: jest.fn().mockResolvedValue(options.actorRoles.map((key, i) => ({ id: `p-${i}`, key })))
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
    approvalInstance: {
      findUniqueOrThrow: jest.fn().mockResolvedValue({ id: "apr-1", status: "approved", frozenNodes: [] })
    },
    registeredFundAdvanceReceipt: {
      findUnique: jest.fn().mockResolvedValue({ account: { kind: options.originAccountKind } })
    },
    registeredPaymentProjectAdvance: {
      findUnique: jest.fn().mockResolvedValue({ account: { kind: options.originAccountKind } })
    },
    paymentQueuePriority: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
    dutyNotificationOutbox: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    $executeRaw: jest.fn().mockResolvedValue(1),
    $queryRaw: jest.fn().mockResolvedValue([{ id: "app-1" }])
  };

  const prisma = {
    $transaction: jest.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx))
  };
  const auth = { confirmPassword: jest.fn().mockResolvedValue(undefined) };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const service = new FundPrincipalReturnService(prisma as never, auth as never, audit as never);
  return { service, tx, auth, audit, getUpdatedApp: () => updatedApp };
}

describe("FundPrincipalReturnService - Option A channel authority, reason guard & short-close reversal block", () => {
  it("blocks comprehensive_director from voiding remaining on a company-origin principal return via act('reduce')", async () => {
    const f = makeReduceFixture({
      actorRoles: ["comprehensive_director"],
      originKind: "advance_receipt",
      originAccountKind: "company"
    });
    await expect(
      f.service.act("u-cd", "app-1", {
        action: "reduce",
        expectedRevision: 2,
        reducedYuan: "400.0000",
        reason: "不再支付余款",
        confirmationPassword: "ok",
        idempotencyKey: "11111111-1111-4111-8111-111111111101"
      })
    ).rejects.toThrow(ForbiddenException);
    expect(f.tx.registeredPrincipalReturnApplication.update).not.toHaveBeenCalled();
  });

  it("blocks finance_staff from voiding remaining on a public_cash-origin principal return via act('reduce')", async () => {
    const f = makeReduceFixture({
      actorRoles: ["finance_staff"],
      originKind: "advance_receipt",
      originAccountKind: "public_cash"
    });
    await expect(
      f.service.act("u-cashier", "app-1", {
        action: "reduce",
        expectedRevision: 2,
        reducedYuan: "400.0000",
        reason: "不再支付余款",
        confirmationPassword: "ok",
        idempotencyKey: "11111111-1111-4111-8111-111111111102"
      })
    ).rejects.toThrow(ForbiddenException);
  });

  it("rejects 1-char reason on act('reduce') when closing remaining balance", async () => {
    const f = makeReduceFixture({
      actorRoles: ["finance_staff"],
      originKind: "advance_receipt",
      originAccountKind: "company"
    });
    await expect(
      f.service.act("u-cashier", "app-1", {
        action: "reduce",
        expectedRevision: 2,
        reducedYuan: "400.0000",
        reason: "短",
        confirmationPassword: "ok",
        idempotencyKey: "11111111-1111-4111-8111-111111111103"
      })
    ).rejects.toThrow(BadRequestException);
    expect(f.tx.registeredPrincipalReturnApplication.update).not.toHaveBeenCalled();
  });

  it("allows finance_staff on company origin & comprehensive_director on public_cash origin and persists closedShort*", async () => {
    const companyFixture = makeReduceFixture({
      actorRoles: ["finance_staff"],
      originKind: "payment_advance",
      originAccountKind: "company",
      approvedYuan: "1000.0000",
      paidYuan: "400.0000",
      status: "partially_paid"
    });
    await companyFixture.service.act("u-cashier", "app-1", {
      action: "reduce",
      expectedRevision: 2,
      reducedYuan: "400.0000",
      reason: "双方协商不再退还剩余本金",
      confirmationPassword: "ok",
      idempotencyKey: "11111111-1111-4111-8111-111111111104"
    });
    expect(companyFixture.getUpdatedApp()).toMatchObject({
      status: "paid",
      closedShortByUserId: "u-cashier",
      closedShortReason: "双方协商不再退还剩余本金"
    });
    expect(companyFixture.getUpdatedApp()?.closedShortAt).toBeInstanceOf(Date);

    const cashFixture = makeReduceFixture({
      actorRoles: ["comprehensive_director"],
      originKind: "advance_receipt",
      originAccountKind: "public_cash",
      approvedYuan: "1000.0000",
      paidYuan: "0.0000",
      status: "approved"
    });
    await cashFixture.service.act("u-cd", "app-1", {
      action: "reduce",
      expectedRevision: 2,
      reducedYuan: "0.0000",
      reason: "公共现金本金改为后续结算抵扣",
      confirmationPassword: "ok",
      idempotencyKey: "11111111-1111-4111-8111-111111111105"
    });
    expect(cashFixture.getUpdatedApp()).toMatchObject({
      status: "withdrawn",
      closedShortByUserId: "u-cd",
      closedShortReason: "公共现金本金改为后续结算抵扣"
    });
    expect(cashFixture.getUpdatedApp()?.closedShortAt).toBeInstanceOf(Date);
  });

  it("blocks comprehensive_director from short-closing a company-origin application via pay(voidRemainingAfterPayment: true)", async () => {
    const application = {
      id: "app-1",
      sourceKind: "advance_receipt",
      sourceId: "rec-company",
      projectId: "proj-1",
      contributorName: "出资人甲",
      approvedYuan: new Prisma.Decimal("1000.0000"),
      paidYuan: new Prisma.Decimal("0.0000"),
      status: "approved",
      revision: 2,
      createdByUserId: "u-cd"
    };
    const tx = {
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "p-cd" }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "p-cd", key: "comprehensive_director" }]) },
      registeredPrincipalReturnCommand: { findUnique: jest.fn().mockResolvedValue(null) },
      registeredPrincipalReturnApplication: { findUnique: jest.fn().mockResolvedValue(application) },
      registeredFundAdvanceReceipt: {
        findUnique: jest.fn().mockResolvedValue({ account: { kind: "company" } })
      },
      $executeRaw: jest.fn().mockResolvedValue(1),
      $queryRaw: jest.fn().mockResolvedValue([{ id: "app-1" }])
    };
    const prisma = {
      $transaction: jest.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx))
    };
    const service = new FundPrincipalReturnService(
      prisma as never,
      { confirmPassword: jest.fn().mockResolvedValue(undefined) } as never,
      { record: jest.fn().mockResolvedValue(undefined) } as never
    );

    await expect(
      service.pay("u-cd", "app-1", {
        expectedRevision: 2,
        scopeKey: "public_cash",
        expectedRegistrationId: "reg-1",
        paidOn: "2026-12-28",
        amountYuan: "100.0000",
        evidenceReference: "现金签收单",
        confirmationPassword: "ok",
        idempotencyKey: "11111111-1111-4111-8111-111111111106",
        sourceAllocations: [{ sourceBatchId: "sb-1", amountYuan: "100.0000" }],
        voidRemainingAfterPayment: true,
        voidRemainingReason: "尝试跨通道作废剩余对公本金"
      })
    ).rejects.toThrow(ForbiddenException);
  });

  it("blocks reversePayment() once closedShortAt is set", async () => {
    const tx = {
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "p-fd" }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "p-fd", key: "finance_director" }]) },
      registeredPrincipalReturnCommand: { findUnique: jest.fn().mockResolvedValue(null) },
      registeredPrincipalReturnApplication: {
        findUnique: jest.fn().mockResolvedValue({
          id: "app-1",
          sourceKind: "advance_receipt",
          sourceId: "rec-1",
          status: "paid",
          approvedYuan: new Prisma.Decimal("400.0000"),
          paidYuan: new Prisma.Decimal("400.0000"),
          revision: 3,
          closedShortAt: new Date("2026-12-28T00:00:00Z"),
          closedShortByUserId: "u-cashier",
          closedShortReason: "按实结清"
        })
      },
      $executeRaw: jest.fn().mockResolvedValue(1),
      $queryRaw: jest.fn().mockResolvedValue([{ id: "app-1" }])
    };
    const prisma = {
      $transaction: jest.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx))
    };
    const service = new FundPrincipalReturnService(
      prisma as never,
      { confirmPassword: jest.fn().mockResolvedValue(undefined) } as never,
      { record: jest.fn().mockResolvedValue(undefined) } as never
    );

    await expect(
      service.reversePayment("u-fd", "app-1", "pay-1", {
        expectedRevision: 3,
        reason: "尝试冲销已按实结清单据",
        confirmationPassword: "ok",
        idempotencyKey: "11111111-1111-4111-8111-111111111107"
      })
    ).rejects.toThrow(ConflictException);
  });

  it("derives canVoidRemaining by origin channel and disables canReverse when closedShortAt is present in list()", async () => {
    const buildListTx = (actorRoles: string[]) => ({
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
      userPosition: {
        findMany: jest.fn().mockImplementation(({ where }: { where?: { projectId?: unknown } }) =>
          where?.projectId === null
            ? Promise.resolve(actorRoles.map((_r, i) => ({ positionId: `p-${i}` })))
            : Promise.resolve([])
        )
      },
      position: {
        findMany: jest.fn().mockImplementation(({ where }: { where?: { key?: string } }) =>
          where?.key === "project_manager"
            ? Promise.resolve([])
            : Promise.resolve(actorRoles.map((key, i) => ({ id: `p-${i}`, key })))
        )
      },
      registeredFundAdvanceReceipt: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "rec-company",
            code: "DZ-1",
            projectId: "proj-1",
            amountYuan: new Prisma.Decimal("1000.0000"),
            historicalRepaidYuan: new Prisma.Decimal("0.0000"),
            openingTreatment: "post_opening_add",
            contributorKind: "person",
            contributorId: "p-1",
            contributorKey: "person:p-1",
            contributorNameSnapshot: "张三",
            account: { kind: "company" }
          },
          {
            id: "rec-cash",
            code: "DZ-2",
            projectId: "proj-1",
            amountYuan: new Prisma.Decimal("1000.0000"),
            historicalRepaidYuan: new Prisma.Decimal("0.0000"),
            openingTreatment: "post_opening_add",
            contributorKind: "person",
            contributorId: "p-2",
            contributorKey: "person:p-2",
            contributorNameSnapshot: "李四",
            account: { kind: "public_cash" }
          }
        ])
      },
      registeredPaymentProjectAdvance: { findMany: jest.fn().mockResolvedValue([]) },
      interEntityRelationshipEntry: { findMany: jest.fn().mockResolvedValue([]) },
      registeredPrincipalReturnApplication: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "app-company-open",
            sourceKind: "advance_receipt",
            sourceId: "rec-company",
            projectId: "proj-1",
            contributorName: "张三",
            requestedYuan: new Prisma.Decimal("500.0000"),
            approvedYuan: new Prisma.Decimal("500.0000"),
            paidYuan: new Prisma.Decimal("0.0000"),
            reason: "归还",
            status: "approved",
            revision: 2,
            approvalInstanceId: "apr-1",
            createdByUserId: "u-cd",
            closedShortAt: null,
            closedShortByUserId: null,
            closedShortReason: null,
            payments: []
          },
          {
            id: "app-company-short",
            sourceKind: "advance_receipt",
            sourceId: "rec-company",
            projectId: "proj-1",
            contributorName: "张三",
            requestedYuan: new Prisma.Decimal("500.0000"),
            approvedYuan: new Prisma.Decimal("200.0000"),
            paidYuan: new Prisma.Decimal("200.0000"),
            reason: "归还已结清",
            status: "paid",
            revision: 4,
            approvalInstanceId: "apr-2",
            createdByUserId: "u-cd",
            closedShortAt: new Date("2026-12-28T00:00:00.000Z"),
            closedShortByUserId: "u-cashier",
            closedShortReason: "按实结清并作废余款",
            payments: [
              {
                id: "pay-short-1",
                accountId: "acc-1",
                scopeKey: "company:co-1",
                amountYuan: new Prisma.Decimal("200.0000"),
                paidOn: "2026-12-28",
                evidenceReference: "回单",
                status: "confirmed",
                reversedAt: null,
                reversalReason: null,
                registration: { version: 2 },
                allocations: []
              }
            ]
          },
          {
            id: "app-cash-open",
            sourceKind: "advance_receipt",
            sourceId: "rec-cash",
            projectId: "proj-1",
            contributorName: "李四",
            requestedYuan: new Prisma.Decimal("500.0000"),
            approvedYuan: new Prisma.Decimal("500.0000"),
            paidYuan: new Prisma.Decimal("0.0000"),
            reason: "公共现金归还",
            status: "approved",
            revision: 2,
            approvalInstanceId: "apr-3",
            createdByUserId: "u-cd",
            closedShortAt: null,
            payments: []
          }
        ])
      },
      registeredFundAccount: { findMany: jest.fn().mockResolvedValue([]) },
      principalRepaymentBackfillRecord: { findMany: jest.fn().mockResolvedValue([]) },
      loanBilateralOffsetRecord: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "proj-1", name: "一号项目" }]) },
      approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
      fundAccountSourceBatch: { findMany: jest.fn().mockResolvedValue([]) },
      fundAccountBalanceRegistration: {
        findMany: jest.fn().mockResolvedValue([
          { id: "reg-2", accountId: "acc-1", version: 2, kind: "principal_return", status: "confirmed" }
        ])
      },
      publicCashCustody: { findFirst: jest.fn().mockResolvedValue(null) }
    });

    // finance_staff: canVoidRemaining=true on company origin, false on public_cash origin
    const staffTx = buildListTx(["finance_staff"]);
    const staffSvc = new FundPrincipalReturnService(
      { $transaction: jest.fn(async (w: (c: typeof staffTx) => Promise<unknown>) => w(staffTx)) } as never,
      {} as never,
      {} as never
    );
    const staffRes = await staffSvc.list("u-cashier");
    const staffCompanyItem = staffRes.items.find((i) => i.sourceId === "rec-company");
    const staffCashItem = staffRes.items.find((i) => i.sourceId === "rec-cash");
    expect(
      (staffCompanyItem?.applications.find((a) => a.id === "app-company-open") as { canVoidRemaining?: boolean } | undefined)
        ?.canVoidRemaining
    ).toBe(true);
    expect(
      (staffCashItem?.applications.find((a) => a.id === "app-cash-open") as { canVoidRemaining?: boolean } | undefined)
        ?.canVoidRemaining
    ).toBe(false);

    // comprehensive_director: canVoidRemaining=false on company origin, true on public_cash origin
    const cdTx = buildListTx(["comprehensive_director"]);
    const cdSvc = new FundPrincipalReturnService(
      { $transaction: jest.fn(async (w: (c: typeof cdTx) => Promise<unknown>) => w(cdTx)) } as never,
      {} as never,
      {} as never
    );
    const cdRes = await cdSvc.list("u-cd");
    const cdCompanyItem = cdRes.items.find((i) => i.sourceId === "rec-company");
    const cdCashItem = cdRes.items.find((i) => i.sourceId === "rec-cash");
    expect(
      (cdCompanyItem?.applications.find((a) => a.id === "app-company-open") as { canVoidRemaining?: boolean } | undefined)
        ?.canVoidRemaining
    ).toBe(false);
    expect(
      (cdCashItem?.applications.find((a) => a.id === "app-cash-open") as { canVoidRemaining?: boolean } | undefined)
        ?.canVoidRemaining
    ).toBe(true);

    // finance_director: canVoidRemaining=true on both, and canReverse=false on short-closed payment
    const fdTx = buildListTx(["finance_director"]);
    const fdSvc = new FundPrincipalReturnService(
      { $transaction: jest.fn(async (w: (c: typeof fdTx) => Promise<unknown>) => w(fdTx)) } as never,
      {} as never,
      {} as never
    );
    const fdRes = await fdSvc.list("u-fd");
    const fdCompanyItem = fdRes.items.find((i) => i.sourceId === "rec-company");
    const openApp = fdCompanyItem?.applications.find((a) => a.id === "app-company-open") as
      | { closedShortAt?: string | null; closedShortByUserId?: string | null; closedShortReason?: string | null }
      | undefined;
    expect(openApp).toMatchObject({
      closedShortAt: null,
      closedShortByUserId: null,
      closedShortReason: null
    });
    const shortApp = fdCompanyItem?.applications.find((a) => a.id === "app-company-short") as
      | {
          closedShortAt?: string | null;
          closedShortByUserId?: string | null;
          closedShortReason?: string | null;
          payments: Array<{ canReverse?: boolean; reverseBlockedReason?: string | null }>;
        }
      | undefined;
    expect(shortApp).toMatchObject({
      closedShortAt: "2026-12-28T00:00:00.000Z",
      closedShortByUserId: "u-cashier",
      closedShortReason: "按实结清并作废余款"
    });
    expect(shortApp?.payments[0]?.canReverse).toBe(false);
    expect(shortApp?.payments[0]?.reverseBlockedReason).toContain("按实结清");
  });
});
