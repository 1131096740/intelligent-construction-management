import { ConflictException, ForbiddenException } from "@nestjs/common";
import { RegisteredBalanceDecimal } from "../payment/registered-payment-funding";
import { PublicCashHandoverService } from "./public-cash-handover.service";

function makeFixture(overrides: {
  writeRevision?: number;
  startedRevision?: number;
  startedByUserId?: string;
  fromCustodianId?: string;
  currentCustodianId?: string;
  receipt?: Record<string, unknown> | null;
} = {}) {
  const account = {
    id: "account-1",
    writeRevision: overrides.writeRevision ?? 3,
    publicCashCustody: {
      currentCustodianId: overrides.currentCustodianId ?? "custodian-a"
    }
  };
  const handover = {
    id: "handover-1",
    accountId: "account-1",
    fromCustodianId: overrides.fromCustodianId ?? "custodian-a",
    toCustodianId: "custodian-b",
    startedByUserId: overrides.startedByUserId ?? "custodian-a",
    startedRevision: overrides.startedRevision ?? 3,
    deliveredYuan: new RegisteredBalanceDecimal("1200.5000"),
    expectedBalanceYuan: new RegisteredBalanceDecimal("1200.5000"),
    evidenceReference: "盘点表 2026-12",
    receipt: overrides.receipt ?? null,
    createdAt: new Date("2026-12-20T08:00:00.000Z")
  };

  const queryRaw = jest.fn().mockResolvedValue([{ id: "account-1" }]);
  const accountUpdateMany = jest.fn().mockResolvedValue({ count: 1 });
  const auditRecord = jest.fn().mockResolvedValue(undefined);

  const tx = {
    $queryRaw: queryRaw,
    user: {
      findUnique: jest.fn().mockResolvedValue({ id: "custodian-a", isActive: true }),
      findMany: jest.fn().mockResolvedValue([])
    },
    userPosition: {
      findMany: jest.fn().mockResolvedValue([
        { projectId: null, position: { key: "comprehensive_director" } }
      ])
    },
    registeredFundAccount: {
      findUnique: jest.fn().mockResolvedValue(account),
      updateMany: accountUpdateMany
    },
    publicCashHandover: {
      findUnique: jest.fn().mockResolvedValue(handover),
      findMany: jest.fn().mockResolvedValue([
        {
          ...handover,
          fromCustodian: { name: "张甲" },
          toCustodian: { name: "李乙" },
          startedBy: { name: "张甲" }
        }
      ])
    },
    auditLog: {
      findMany: jest.fn().mockResolvedValue([])
    }
  };

  const prisma = {
    $transaction: jest.fn(async (cb: (client: typeof tx) => Promise<unknown>) => cb(tx))
  };

  const service = new PublicCashHandoverService(prisma as never, { record: auditRecord } as never);
  jest
    .spyOn((service as unknown as { roles: { resolveActiveRoleScopesInTransaction: jest.Mock } }).roles, "resolveActiveRoleScopesInTransaction")
    .mockResolvedValue(["comprehensive_director"]);
  return { service, tx, queryRaw, accountUpdateMany, auditRecord };
}

describe("PublicCashHandoverService.withdraw", () => {
  it("withdraws pending handover by advancing account writeRevision without mutating immutable handover row", async () => {
    const { service, queryRaw, accountUpdateMany, auditRecord } = makeFixture();

    const result = await service.withdraw("custodian-a", "handover-1", { reason: "盘点金额需复核" });

    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(accountUpdateMany).toHaveBeenCalledWith({
      where: { id: "account-1", writeRevision: 3 },
      data: { writeRevision: { increment: 1 } }
    });
    expect(auditRecord).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        actorUserId: "custodian-a",
        action: "fund_account.cash_handover.withdraw",
        businessType: "public_cash_handover",
        businessId: "handover-1",
        metadata: expect.objectContaining({
          startedRevision: 3,
          nextRevision: 4,
          reason: "盘点金额需复核"
        })
      })
    );
    expect(result).toEqual({
      id: "handover-1",
      status: "draft",
      revision: 4,
      draft: {
        toCustodianId: "custodian-b",
        deliveredYuan: "1200.5000",
        evidenceReference: "盘点表 2026-12"
      },
      reason: "盘点金额需复核"
    });
  });

  it("rejects non-initiator with 403 Forbidden", async () => {
    const { service } = makeFixture({ startedByUserId: "custodian-a" });
    await expect(service.withdraw("custodian-b", "handover-1")).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("rejects with 409 Conflict when recipient has already confirmed", async () => {
    const { service } = makeFixture({
      receipt: {
        handoverId: "handover-1",
        amountReceivedYuan: new RegisteredBalanceDecimal("1200.5000"),
        discrepancyYuan: new RegisteredBalanceDecimal("0.0000")
      }
    });
    await expect(service.withdraw("custodian-a", "handover-1")).rejects.toBeInstanceOf(ConflictException);
  });

  it("rejects with 409 Conflict when handover was already withdrawn or superseded", async () => {
    const { service } = makeFixture({ writeRevision: 4, startedRevision: 3 });
    await expect(service.withdraw("custodian-a", "handover-1")).rejects.toBeInstanceOf(ConflictException);
  });
});
