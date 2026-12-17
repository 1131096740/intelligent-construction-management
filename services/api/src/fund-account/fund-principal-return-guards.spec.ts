import { ConflictException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { FundPrincipalReturnService } from "./fund-principal-return.service";

describe("FundPrincipalReturnService - outbound_loan_offset linkage & dynamic asOfDate guard", () => {
  it("lists confirmed outbound_loan_offset origins as proxy_payment and excludes fully reversed offsets", async () => {
    const tx = {
      user: {
        findUnique: jest.fn().mockResolvedValue({ isActive: true })
      },
      userPosition: {
        findMany: jest.fn().mockImplementation(({ where }: { where?: { projectId?: unknown } }) => {
          if (where?.projectId === null) {
            return Promise.resolve([{ positionId: "pos-fd" }]);
          }
          return Promise.resolve([]);
        })
      },
      position: {
        findMany: jest.fn().mockImplementation(({ where }: { where?: { key?: string } }) => {
          if (where?.key === "project_manager") return Promise.resolve([]);
          return Promise.resolve([{ id: "pos-fd", key: "finance_director" }]);
        })
      },
      registeredFundAdvanceReceipt: { findMany: jest.fn().mockResolvedValue([]) },
      registeredPaymentProjectAdvance: { findMany: jest.fn().mockResolvedValue([]) },
      interEntityRelationshipEntry: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "offset-active",
            entryKind: "outbound_loan_offset",
            sourceType: "outbound_loan_offset",
            amountCents: 80000n,
            projectId: "proj-1",
            creditorSnapshot: { name: "甲出借公司" },
            adjustments: []
          },
          {
            id: "offset-reversed",
            entryKind: "outbound_loan_offset",
            sourceType: "outbound_loan_offset",
            amountCents: 50000n,
            projectId: "proj-1",
            creditorSnapshot: { name: "乙出借公司" },
            adjustments: [{ amountCents: 50000n }]
          }
        ])
      },
      registeredPrincipalReturnApplication: { findMany: jest.fn().mockResolvedValue([]) },
      registeredFundAccount: { findMany: jest.fn().mockResolvedValue([]) },
      principalRepaymentBackfillRecord: { findMany: jest.fn().mockResolvedValue([]) },
      loanBilateralOffsetRecord: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "proj-1", name: "一号项目" }]) },
      approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
      fundAccountSourceBatch: { findMany: jest.fn().mockResolvedValue([]) }
    };

    const prisma = {
      $transaction: jest.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx))
    };
    const service = new FundPrincipalReturnService(prisma as never, {} as never, {} as never);

    const res = await service.list("u-fd");
    expect(tx.interEntityRelationshipEntry.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          direction: "increase",
          status: "confirmed",
          adjustsEntryId: null,
          OR: [
            { entryKind: "proxy_payment", sourceType: "registered_payment_execution" },
            { entryKind: "outbound_loan_offset", sourceType: "outbound_loan_offset" }
          ]
        }),
        include: {
          adjustments: {
            where: { status: "confirmed", direction: "decrease" },
            select: { amountCents: true }
          }
        }
      })
    );

    expect(res.items).toHaveLength(1);
    expect(res.items[0]).toMatchObject({
      sourceKind: "proxy_payment",
      sourceId: "offset-active",
      principalYuan: "800.0000",
      contributorName: "甲出借公司",
      canApply: false
    });
  });

  it("rejects principal return pay() when paidOn is earlier than account current.asOfDate", async () => {
    const application = {
      id: "app-1",
      sourceKind: "advance_receipt",
      sourceId: "adv-1",
      status: "approved",
      approvedYuan: new Prisma.Decimal("500.0000"),
      paidYuan: new Prisma.Decimal("0.0000"),
      revision: 2
    };
    const tx = {
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-cashier" }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-cashier", key: "finance_staff" }]) },
      registeredPrincipalReturnCommand: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn()
      },
      registeredPrincipalReturnApplication: {
        findUnique: jest.fn().mockResolvedValue(application),
        update: jest.fn()
      },
      registeredFundAccount: {
        findUnique: jest.fn().mockResolvedValue({
          id: "acc-1",
          scopeKey: "company:co-a",
          kind: "company",
          company: { isActive: true }
        }),
        update: jest.fn()
      },
      fundAccountBalanceRegistration: {
        findFirst: jest.fn().mockResolvedValue({
          id: "reg-1",
          accountId: "acc-1",
          version: 3,
          status: "confirmed",
          asOfDate: "2026-12-10",
          balanceYuan: new Prisma.Decimal("1000.0000"),
          coveredExecutionIds: [],
          sources: [
            {
              id: "src-1",
              lineNo: 1,
              sourceStatus: "known",
              sourceName: "自有资金",
              projectStatus: "company_daily",
              projectId: null,
              amountYuan: new Prisma.Decimal("1000.0000")
            }
          ]
        }),
        create: jest.fn()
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

    await expect(
      service.pay("u-cashier", "app-1", {
        expectedRevision: 2,
        scopeKey: "company:co-a",
        expectedRegistrationId: "reg-1",
        paidOn: "2026-12-09",
        amountYuan: "200.0000",
        evidenceReference: "回单-001",
        confirmationPassword: "ok",
        idempotencyKey: "11111111-1111-4111-8111-111111111111",
        sourceAllocations: [{ sourceBatchId: "src-1", amountYuan: "200.0000" }]
      })
    ).rejects.toThrow(ConflictException);

    expect(tx.fundAccountBalanceRegistration.create).not.toHaveBeenCalled();
    expect(tx.registeredPrincipalReturnApplication.update).not.toHaveBeenCalled();
  });
});
