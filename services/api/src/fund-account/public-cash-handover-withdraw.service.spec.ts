import { ConflictException, ForbiddenException } from "@nestjs/common";
import { RegisteredBalanceDecimal } from "../payment/registered-payment-funding";
import { PublicCashHandoverService } from "./public-cash-handover.service";

function makeFixture(overrides: {
  status?: string;
  writeRevision?: number;
  startedRevision?: number;
  startedByUserId?: string;
  fromCustodianId?: string;
  currentCustodianId?: string;
  receipt?: Record<string, unknown> | null;
  handoverUpdateCount?: number;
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
    status: overrides.status ?? "pending",
    withdrawnAt: null,
    withdrawnByUserId: null,
    withdrawReason: null,
    deliveredYuan: new RegisteredBalanceDecimal("1200.5000"),
    expectedBalanceYuan: new RegisteredBalanceDecimal("1200.5000"),
    evidenceReference: "盘点表 2026-12",
    receipt: overrides.receipt ?? null,
    createdAt: new Date("2026-12-20T08:00:00.000Z")
  };

  const callOrder: string[] = [];
  const queryRaw = jest.fn().mockResolvedValue([{ id: "account-1" }]);
  const handoverUpdateMany = jest.fn().mockImplementation(async () => {
    callOrder.push("publicCashHandover.updateMany");
    return { count: overrides.handoverUpdateCount ?? 1 };
  });
  const accountUpdateMany = jest.fn().mockImplementation(async () => {
    callOrder.push("registeredFundAccount.updateMany");
    return { count: 1 };
  });
  const auditRecord = jest.fn().mockResolvedValue(undefined);
  const auditLogFindMany = jest.fn().mockResolvedValue([]);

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
      ]),
      updateMany: handoverUpdateMany
    },
    auditLog: {
      findMany: auditLogFindMany
    }
  };

  const prisma = {
    $transaction: jest.fn(async (cb: (client: typeof tx) => Promise<unknown>) => cb(tx))
  };

  const service = new PublicCashHandoverService(prisma as never, { record: auditRecord } as never);
  jest
    .spyOn((service as unknown as { roles: { resolveActiveRoleScopesInTransaction: jest.Mock } }).roles, "resolveActiveRoleScopesInTransaction")
    .mockResolvedValue(["comprehensive_director"]);
  return {
    service,
    tx,
    queryRaw,
    handoverUpdateMany,
    accountUpdateMany,
    auditRecord,
    auditLogFindMany,
    callOrder
  };
}

describe("PublicCashHandoverService.withdraw", () => {
  it("persists status='withdrawn' BEFORE advancing account writeRevision and preserves the frontend draft response contract", async () => {
    const {
      service,
      queryRaw,
      handoverUpdateMany,
      accountUpdateMany,
      auditRecord,
      auditLogFindMany,
      callOrder
    } = makeFixture();

    const result = await service.withdraw("custodian-a", "handover-1", { reason: "盘点金额需复核" });

    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(handoverUpdateMany).toHaveBeenCalledWith({
      where: { id: "handover-1", status: "pending" },
      data: {
        status: "withdrawn",
        withdrawnAt: expect.any(Date),
        withdrawnByUserId: "custodian-a",
        withdrawReason: "盘点金额需复核"
      }
    });
    expect(accountUpdateMany).toHaveBeenCalledWith({
      where: { id: "account-1", writeRevision: 3 },
      data: { writeRevision: { increment: 1 } }
    });
    expect(callOrder).toEqual([
      "publicCashHandover.updateMany",
      "registeredFundAccount.updateMany"
    ]);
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
    expect(auditLogFindMany).not.toHaveBeenCalled();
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
    const { service, handoverUpdateMany } = makeFixture({ startedByUserId: "custodian-a" });
    await expect(service.withdraw("custodian-b", "handover-1")).rejects.toBeInstanceOf(ForbiddenException);
    expect(handoverUpdateMany).not.toHaveBeenCalled();
  });

  it("rejects with 409 Conflict when recipient has already confirmed", async () => {
    const withReceipt = makeFixture({
      status: "confirmed",
      receipt: {
        handoverId: "handover-1",
        amountReceivedYuan: new RegisteredBalanceDecimal("1200.5000"),
        discrepancyYuan: new RegisteredBalanceDecimal("0.0000")
      }
    });
    await expect(withReceipt.service.withdraw("custodian-a", "handover-1")).rejects.toBeInstanceOf(ConflictException);
    expect(withReceipt.handoverUpdateMany).not.toHaveBeenCalled();

    const awaitingRec = makeFixture({ status: "awaiting_reconciliation" });
    await expect(awaitingRec.service.withdraw("custodian-a", "handover-1")).rejects.toThrow("接收方已完成实点确认，不可撤回");
    expect(awaitingRec.handoverUpdateMany).not.toHaveBeenCalled();
  });

  it("rejects with 409 Conflict when handover was already withdrawn, superseded, or revision moved on", async () => {
    const staleRev = makeFixture({ writeRevision: 4, startedRevision: 3 });
    await expect(staleRev.service.withdraw("custodian-a", "handover-1")).rejects.toBeInstanceOf(ConflictException);
    expect(staleRev.handoverUpdateMany).not.toHaveBeenCalled();

    for (const status of ["withdrawn", "superseded"]) {
      const fix = makeFixture({ status });
      await expect(fix.service.withdraw("custodian-a", "handover-1")).rejects.toThrow("该现金交接已失效或已撤回，请刷新后核对");
      expect(fix.handoverUpdateMany).not.toHaveBeenCalled();
    }
  });
});
