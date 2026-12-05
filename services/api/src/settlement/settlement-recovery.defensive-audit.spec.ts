import { BadRequestException, ConflictException } from "@nestjs/common";
import { SettlementRecoveryService } from "./settlement-recovery.service";

const recovery = {
  entryType: "offset" as const,
  amountCents: "400",
  occurredOn: "2026-07-27",
  relatedPaymentId: "payment-one",
  evidenceFileId: "file-one",
  reason: "抵扣确认",
  idempotencyKey: "recovery-key",
  confirmationPassword: ""
};

const persistedRecovery = {
  balanceId: "balance-one",
  entryType: recovery.entryType,
  amountCents: 400n,
  occurredAt: new Date("2026-07-27T00:00:00.000Z"),
  relatedPaymentId: recovery.relatedPaymentId,
  evidenceFileId: recovery.evidenceFileId,
  reason: recovery.reason,
  recordedByUserId: "finance-one"
};

function context(existing: object | null = persistedRecovery) {
  const tx = {
    $queryRaw: jest.fn(),
    settlementRecoveryBalance: {
      findUnique: jest.fn().mockResolvedValue({
        id: "balance-one", projectId: "project-two", outstandingAmountCents: 1000n
      }),
      update: jest.fn()
    },
    settlementRecoveryEntry: { findUnique: jest.fn().mockResolvedValue(existing), create: jest.fn() },
    projectMember: { findFirst: jest.fn().mockResolvedValue({ id: "finance-membership" }) }
  };
  const prisma = { $transaction: (run: (client: typeof tx) => unknown) => run(tx) };
  const audit = { record: jest.fn() };
  const service = new SettlementRecoveryService(
    prisma as never, audit as never, { confirmPassword: jest.fn() } as never, {} as never
  );
  return { tx, audit, service };
}

describe("Settlement recovery defensive boundaries", () => {
  it.each([
    { occurredOn: "2026-07-28" },
    { relatedPaymentId: "payment-two" },
    { reason: "其他抵扣原因" }
  ])("rejects a changed record payload for an existing key (%j)", async (changed) => {
    const { tx, audit, service } = context();
    await expect(service.record("settlement-two", "finance-one", { ...recovery, ...changed }))
      .rejects.toBeInstanceOf(ConflictException);
    expect(tx.settlementRecoveryEntry.create).not.toHaveBeenCalled();
    expect(tx.settlementRecoveryBalance.update).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("only returns a replay to its original recorder", async () => {
    const { service } = context();
    await expect(service.record("settlement-two", "finance-two", recovery))
      .rejects.toBeInstanceOf(ConflictException);
    await expect(service.record("settlement-two", "finance-one", {
      ...recovery, reason: " 抵扣确认 ", relatedPaymentId: " payment-one "
    })).resolves.toEqual({ entry: persistedRecovery, idempotent: true });
  });

  it("rejects normalized calendar overflow", async () => {
    const { tx, service } = context();
    await expect(service.record("settlement-two", "finance-one", { ...recovery, occurredOn: "2026-02-30" }))
      .rejects.toThrow("发生日期格式不正确");
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });

  it.each([{ evidenceFileId: "another-file" }, { reason: "其他更正原因" }])(
    "rejects a changed reversal payload for an existing key (%j)", async (changed) => {
      const { tx, audit, service } = context({
        ...persistedRecovery, entryType: "reversal", reversalOfEntryId: "entry-one"
      });
      await expect(service.reverse("settlement-two", "entry-one", "finance-one", {
        idempotencyKey: recovery.idempotencyKey, evidenceFileId: recovery.evidenceFileId,
        reason: recovery.reason, confirmationPassword: "", ...changed
      })).rejects.toBeInstanceOf(ConflictException);
      expect(tx.settlementRecoveryBalance.update).not.toHaveBeenCalled();
      expect(audit.record).not.toHaveBeenCalled();
    }
  );

  it("rejects finance staff outside the locked balance's project before receipt lookup", async () => {
    const { tx, service } = context();
    tx.projectMember.findFirst.mockResolvedValue(null);
    await expect(service.record("settlement-two", "finance-one", recovery))
      .rejects.toBeInstanceOf(BadRequestException);
    expect(tx.projectMember.findFirst).toHaveBeenCalledWith({
      where: { projectId: "project-two", userId: "finance-one", positionKey: { in: ["finance_staff"] } }
    });
    expect(tx.settlementRecoveryEntry.findUnique).not.toHaveBeenCalled();
  });
});
