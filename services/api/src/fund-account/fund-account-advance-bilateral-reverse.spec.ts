import { ConflictException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { FundAccountAdvanceService } from "./fund-account-advance.service";

const D = (v: string) => new Prisma.Decimal(v);

describe("FundAccountAdvanceService.reverse - LoanBilateralOffsetRecord floor guard (P0-6b)", () => {
  function createFixture(options: {
    targetAdvance: {
      id: string;
      amountYuan: string;
      historicalRepaymentStatus?: string;
      historicalRepaidYuan?: string;
    };
    otherAdvances?: Array<{
      id: string;
      amountYuan: string;
      historicalRepaymentStatus?: string;
      historicalRepaidYuan?: string;
    }>;
    formalAppsOnOther?: Array<{
      id: string;
      sourceId: string;
      status: string;
      requestedYuan: string;
      approvedYuan: string | null;
      paidYuan: string;
    }>;
    bilateralOffsets: Array<{
      id: string;
      status: "confirmed" | "pending_review";
      amountYuan: string;
    }>;
  }) {
    const allAdvances = [
      {
        id: options.targetAdvance.id,
        code: "DZ-2026-0001",
        status: "confirmed",
        reversedAt: null,
        openingTreatment: "included_in_opening",
        accountId: "acc-1",
        projectId: "proj-1",
        contributorKind: "person",
        contributorId: "contrib-1",
        contributorKey: "person:张三",
        contributorNameSnapshot: "张三",
        amountYuan: D(options.targetAdvance.amountYuan),
        historicalRepaymentStatus: options.targetAdvance.historicalRepaymentStatus ?? "unrepaid",
        historicalRepaidYuan: D(options.targetAdvance.historicalRepaidYuan ?? "0.0000"),
        receivedOn: "2026-10-01",
        createdAt: new Date("2026-10-01T00:00:00Z"),
        companyOwned: null,
        registration: null,
        sourceBatchId: null,
        account: {
          id: "acc-1",
          kind: "company",
          scopeKey: "company:co-a",
          company: { name: "甲公司" },
          publicCashCustody: null
        },
        project: { id: "proj-1", name: "一号项目" }
      },
      ...(options.otherAdvances ?? []).map((adv, idx) => ({
        id: adv.id,
        code: `DZ-2026-000${idx + 2}`,
        status: "confirmed",
        reversedAt: null,
        openingTreatment: "included_in_opening",
        accountId: "acc-1",
        projectId: "proj-1",
        contributorKind: "person",
        contributorId: "contrib-1",
        contributorKey: "person:张三",
        contributorNameSnapshot: "张三",
        amountYuan: D(adv.amountYuan),
        historicalRepaymentStatus: adv.historicalRepaymentStatus ?? "unrepaid",
        historicalRepaidYuan: D(adv.historicalRepaidYuan ?? "0.0000"),
        receivedOn: "2026-10-02",
        createdAt: new Date("2026-10-02T00:00:00Z"),
        companyOwned: null,
        registration: null,
        sourceBatchId: null,
        account: {
          id: "acc-1",
          kind: "company",
          scopeKey: "company:co-a",
          company: { name: "甲公司" },
          publicCashCustody: null
        },
        project: { id: "proj-1", name: "一号项目" }
      }))
    ];

    const tx = {
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-fd" }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-fd", key: "finance_director" }]) },
      registeredFundAdvanceReceipt: {
        findUnique: jest.fn().mockImplementation(({ where }: { where: { id?: string; reversalIdempotencyKey?: string } }) => {
          if (where.reversalIdempotencyKey) return Promise.resolve(null);
          return Promise.resolve(allAdvances.find((a) => a.id === where.id) ?? null);
        }),
        findMany: jest.fn().mockResolvedValue(
          allAdvances.filter((a) => a.historicalRepaymentStatus !== "full")
        ),
        update: jest.fn().mockImplementation(({ where, data }) =>
          Promise.resolve({
            ...allAdvances.find((a) => a.id === where.id)!,
            ...data
          })
        )
      },
      registeredPaymentProjectAdvance: { findMany: jest.fn().mockResolvedValue([]) },
      registeredPrincipalReturnApplication: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue(
          (options.formalAppsOnOther ?? []).map((app) => ({
            id: app.id,
            sourceKind: "advance_receipt",
            sourceId: app.sourceId,
            status: app.status,
            requestedYuan: D(app.requestedYuan),
            approvedYuan: app.approvedYuan ? D(app.approvedYuan) : null,
            paidYuan: D(app.paidYuan)
          }))
        )
      },
      principalRepaymentBackfillRecord: { findMany: jest.fn().mockResolvedValue([]) },
      loanBilateralOffsetRecord: {
        findMany: jest.fn().mockResolvedValue(
          options.bilateralOffsets.map((row) => ({
            id: row.id,
            code: `BO-${row.id}`,
            status: row.status,
            revision: 1,
            counterpartyKey: "person:张三",
            counterpartyKind: "person",
            counterpartyId: null,
            counterpartyNameSnapshot: "张三",
            amountYuan: D(row.amountYuan),
            offsetOn: "2026-11-01",
            reversedAt: null,
            createdAt: new Date("2026-11-01T00:00:00Z"),
            confirmedAt: row.status === "confirmed" ? new Date("2026-11-01T01:00:00Z") : null
          }))
        )
      },
      $executeRaw: jest.fn().mockResolvedValue(1),
      $queryRaw: jest.fn().mockResolvedValue([{ id: options.targetAdvance.id }])
    };

    const prisma = {
      $transaction: jest.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx))
    };
    const auth = { confirmPassword: jest.fn().mockResolvedValue(undefined) };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const service = new FundAccountAdvanceService(prisma as never, audit as never, auth as never);
    return { service, tx };
  }

  it("blocks reversing an advance when remaining effective principal would fall below confirmed LoanBilateralOffsetRecord", async () => {
    const { service, tx } = createFixture({
      targetAdvance: { id: "adv-1", amountYuan: "1000.0000" },
      bilateralOffsets: [{ id: "bo-1", status: "confirmed", amountYuan: "300.0000" }]
    });

    await expect(
      service.reverse("u-fd", "adv-1", {
        reason: "录入错误冲销",
        confirmationPassword: "ok",
        idempotencyKey: "11111111-1111-4111-8111-111111111101"
      })
    ).rejects.toThrow(ConflictException);
    expect(tx.registeredFundAdvanceReceipt.update).not.toHaveBeenCalled();
  });

  it("blocks reversing an advance when remaining effective principal would fall below pending_review LoanBilateralOffsetRecord", async () => {
    const { service, tx } = createFixture({
      targetAdvance: { id: "adv-1", amountYuan: "600.0000" },
      otherAdvances: [{ id: "adv-2", amountYuan: "400.0000" }],
      bilateralOffsets: [{ id: "bo-pending", status: "pending_review", amountYuan: "500.0000" }]
    });

    await expect(
      service.reverse("u-fd", "adv-1", {
        reason: "录入错误冲销",
        confirmationPassword: "ok",
        idempotencyKey: "11111111-1111-4111-8111-111111111102"
      })
    ).rejects.toThrow(ConflictException);
    expect(tx.registeredFundAdvanceReceipt.update).not.toHaveBeenCalled();
  });

  it("blocks reversing when remaining effective principal cannot cover formal return occupied + active bilateral offset", async () => {
    const { service, tx } = createFixture({
      targetAdvance: { id: "adv-1", amountYuan: "500.0000" },
      otherAdvances: [{ id: "adv-2", amountYuan: "1000.0000" }],
      formalAppsOnOther: [
        {
          id: "app-1",
          sourceId: "adv-2",
          status: "approved",
          requestedYuan: "600.0000",
          approvedYuan: "600.0000",
          paidYuan: "0.0000"
        }
      ],
      bilateralOffsets: [{ id: "bo-1", status: "confirmed", amountYuan: "500.0000" }]
    });

    // Remaining principal after reversing adv-1 = 1000, but formal(600) + bilateral(500) = 1100 > 1000 -> must block!
    await expect(
      service.reverse("u-fd", "adv-1", {
        reason: "录入错误冲销",
        confirmationPassword: "ok",
        idempotencyKey: "11111111-1111-4111-8111-111111111103"
      })
    ).rejects.toThrow(ConflictException);
    expect(tx.registeredFundAdvanceReceipt.update).not.toHaveBeenCalled();
  });

  it("allows reversing an advance when remaining effective principal still covers formal occupied + active bilateral offsets", async () => {
    const { service, tx } = createFixture({
      targetAdvance: { id: "adv-1", amountYuan: "400.0000" },
      otherAdvances: [{ id: "adv-2", amountYuan: "1000.0000" }],
      bilateralOffsets: [
        { id: "bo-1", status: "confirmed", amountYuan: "500.0000" },
        { id: "bo-2", status: "pending_review", amountYuan: "200.0000" }
      ]
    });

    // Remaining principal after reversing adv-1 = 1000 >= 700 -> allowed!
    const result = await service.reverse("u-fd", "adv-1", {
      reason: "重复录入冲销",
      confirmationPassword: "ok",
      idempotencyKey: "11111111-1111-4111-8111-111111111104"
    });
    expect(result.status).toBe("reversed");
    expect(tx.registeredFundAdvanceReceipt.update).toHaveBeenCalledTimes(1);
  });

  it("allows reversing a historically fully-repaid advance (effective principal = 0) even with active bilateral offsets", async () => {
    const { service, tx } = createFixture({
      targetAdvance: {
        id: "adv-full",
        amountYuan: "800.0000",
        historicalRepaymentStatus: "full",
        historicalRepaidYuan: "800.0000"
      },
      otherAdvances: [{ id: "adv-2", amountYuan: "500.0000" }],
      bilateralOffsets: [{ id: "bo-1", status: "confirmed", amountYuan: "500.0000" }]
    });

    const result = await service.reverse("u-fd", "adv-full", {
      reason: "历史留档冲销",
      confirmationPassword: "ok",
      idempotencyKey: "11111111-1111-4111-8111-111111111105"
    });
    expect(result.status).toBe("reversed");
    expect(tx.registeredFundAdvanceReceipt.update).toHaveBeenCalledTimes(1);
  });
});
