import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import type { AuditService } from "../audit/audit.service";
import type { PrismaService } from "../database/prisma.service";
import { PublicCashHandoverService } from "./public-cash-handover.service";

const input = { idempotencyKey: "759d4ecd-04c9-4c35-972d-7e19714d1592", receivedYuan: "19.9001" };

function fixture(
  accountRevision = 5,
  actorRole = "comprehensive_director",
  priorReceipt?: unknown,
  handoverOverrides: Partial<{
    status: string;
    deliveredYuan: Prisma.Decimal;
    expectedBalanceYuan: Prisma.Decimal | null;
  }> = {}
) {
  const started = {
    id: "handover",
    accountId: "cash",
    fromCustodianId: "previous",
    toCustodianId: "next",
    startedByUserId: "previous",
    startedRevision: 5,
    status: handoverOverrides.status ?? "pending",
    deliveredYuan: handoverOverrides.deliveredYuan ?? new Prisma.Decimal("20.0001"),
    expectedBalanceYuan:
      handoverOverrides.expectedBalanceYuan !== undefined
        ? handoverOverrides.expectedBalanceYuan
        : new Prisma.Decimal("21.0001"),
    withdrawnAt: null,
    withdrawnByUserId: null,
    withdrawReason: null
  };
  const receipt = jest.fn();
  const switchCustodian = jest.fn(async () => ({ count: 1 }));
  const custody = jest.fn(async () => ({ count: 1 }));
  const audit = { record: jest.fn() };
  // Intentionally omit `update` / `updateMany` on `publicCashHandover` in confirm()
  // to enforce the Task407 `jg_task01_runtime` ZERO-UPDATE invariant!
  const tx = {
    $queryRaw: async () => [{ id: "cash" }],
    user: { findUnique: async () => ({ isActive: true }) },
    userPosition: { findMany: async () => [{ positionId: actorRole }] },
    position: { findMany: async () => [{ id: actorRole, key: actorRole }] },
    registeredFundAccount: {
      findUnique: async () => ({ id: "cash", publicCashCustody: { currentCustodianId: "previous" }, writeRevision: accountRevision }),
      updateMany: switchCustodian
    },
    publicCashCustody: { updateMany: custody },
    publicCashHandover: { findUnique: async () => started },
    publicCashHandoverReceipt: { findUnique: jest.fn(async () => priorReceipt ?? null), create: receipt }
  };
  const prisma = { $transaction: async <T>(operation: (client: typeof tx) => Promise<T>) => operation(tx) };
  return {
    service: new PublicCashHandoverService(prisma as unknown as PrismaService, audit as unknown as AuditService),
    receipt,
    switchCustodian,
    custody,
    audit
  };
}

it("keeps the exact cash-count difference and only switches the custodian without directly updating PublicCashHandover", async () => {
  const f = fixture();
  await expect(f.service.confirm("next", "handover", input)).resolves.toMatchObject({
    id: "handover", amountReceivedYuan: "19.9001", discrepancyYuan: "-1.1000", status: "awaiting_reconciliation"
  });
  expect(f.switchCustodian).toHaveBeenCalledWith({
    where: { id: "cash", writeRevision: 5 },
    data: { writeRevision: { increment: 1 } }
  });
  expect(f.custody).toHaveBeenCalledWith({
    where: { accountId: "cash", currentCustodianId: "previous" },
    data: { currentCustodianId: "next" }
  });
  expect(f.receipt).toHaveBeenCalledTimes(1);
  expect(f.audit.record).toHaveBeenCalledTimes(1);
});

it("resolves to confirmed (not awaiting_reconciliation) when expectedBalanceYuan is null and received equals delivered", async () => {
  const f = fixture(5, "comprehensive_director", undefined, {
    deliveredYuan: new Prisma.Decimal("50.0000"),
    expectedBalanceYuan: null
  });
  await expect(
    f.service.confirm("next", "handover", { ...input, receivedYuan: "50.0000" })
  ).resolves.toEqual({
    id: "handover",
    amountReceivedYuan: "50.0000",
    discrepancyYuan: null,
    handoverDifferenceYuan: "0.0000",
    status: "confirmed"
  });
  expect(f.receipt).toHaveBeenCalledWith({
    data: expect.objectContaining({
      handoverId: "handover",
      amountReceivedYuan: "50.0000",
      discrepancyYuan: null
    })
  });
});

it("resolves to awaiting_reconciliation when expectedBalanceYuan is null and received differs from delivered", async () => {
  const f = fixture(5, "comprehensive_director", undefined, {
    deliveredYuan: new Prisma.Decimal("50.0000"),
    expectedBalanceYuan: null
  });
  await expect(
    f.service.confirm("next", "handover", { ...input, receivedYuan: "49.5000" })
  ).resolves.toEqual({
    id: "handover",
    amountReceivedYuan: "49.5000",
    discrepancyYuan: null,
    handoverDifferenceYuan: "-0.5000",
    status: "awaiting_reconciliation"
  });
});

it("rejects confirming a withdrawn or superseded handover with 409 PUBLIC_CASH_HANDOVER_SUPERSEDED", async () => {
  for (const terminalStatus of ["withdrawn", "superseded", "confirmed", "awaiting_reconciliation"]) {
    const f = fixture(5, "comprehensive_director", undefined, { status: terminalStatus });
    await expect(f.service.confirm("next", "handover", input)).rejects.toMatchObject({
      status: 409,
      response: expect.objectContaining({ code: "PUBLIC_CASH_HANDOVER_SUPERSEDED" })
    });
    expect(f.receipt).not.toHaveBeenCalled();
    expect(f.switchCustodian).not.toHaveBeenCalled();
  }
});

it("prevents a concurrent cash write from being covered by a stale handover", async () => {
  const f = fixture(6);
  await expect(f.service.confirm("next", "handover", input)).rejects.toHaveProperty("status", 409);
  expect(f.switchCustodian).not.toHaveBeenCalled();
  expect(f.receipt).not.toHaveBeenCalled();
});

it("does not let another active supervisor confirm for the named successor", async () => {
  const f = fixture();
  await expect(f.service.confirm("other", "handover", input)).rejects.toHaveProperty("status", 403);
  expect(f.switchCustodian).not.toHaveBeenCalled();
  expect(f.receipt).not.toHaveBeenCalled();
});

it("returns the same committed handover on replay even after later money movements", async () => {
  const prior = { handoverId: "handover", confirmedByUserId: "next",
    payloadFingerprint: createHash("sha256").update(JSON.stringify({ actorId: "next", handoverId: "handover", amountReceivedYuan: "19.9001" })).digest("hex"),
    amountReceivedYuan: new Prisma.Decimal("19.9001"), discrepancyYuan: new Prisma.Decimal("-1.1000") };
  const f = fixture(9, "comprehensive_director", prior, { status: "awaiting_reconciliation" });
  await expect(f.service.confirm("next", "handover", input)).resolves.toMatchObject({ id: "handover", discrepancyYuan: "-1.1000" });
  await expect(f.service.confirm("next", "handover", { ...input, receivedYuan: "20" })).rejects.toHaveProperty("status", 409);
  expect(f.custody).not.toHaveBeenCalled();
  expect(f.receipt).not.toHaveBeenCalled();
});

it("lists all 5 explicit statuses directly from PublicCashHandover columns without reading AuditLog", async () => {
  const withdrawnAt = new Date("2026-12-20T09:00:00.000Z");
  const createdAt = new Date("2026-12-20T08:00:00.000Z");
  const base = {
    accountId: "cash",
    fromCustodianId: "u-from",
    toCustodianId: "u-to",
    startedByUserId: "u-from",
    evidenceReference: "盘点单",
    createdAt,
    fromCustodian: { name: "甲" },
    toCustodian: { name: "乙" },
    startedBy: { name: "甲" },
    withdrawnAt: null,
    withdrawnByUserId: null,
    withdrawReason: null,
    receipt: null
  };
  const rows = [
    {
      ...base,
      id: "h-pending",
      startedRevision: 10,
      status: "pending",
      deliveredYuan: new Prisma.Decimal("100.0000"),
      expectedBalanceYuan: null
    },
    {
      ...base,
      id: "h-confirmed-null-expected",
      startedRevision: 9,
      status: "confirmed",
      deliveredYuan: new Prisma.Decimal("100.0000"),
      expectedBalanceYuan: null,
      receipt: {
        amountReceivedYuan: new Prisma.Decimal("100.0000"),
        discrepancyYuan: null
      }
    },
    {
      ...base,
      id: "h-awaiting",
      startedRevision: 8,
      status: "awaiting_reconciliation",
      deliveredYuan: new Prisma.Decimal("100.0000"),
      expectedBalanceYuan: new Prisma.Decimal("100.0000"),
      receipt: {
        amountReceivedYuan: new Prisma.Decimal("98.0000"),
        discrepancyYuan: new Prisma.Decimal("-2.0000")
      }
    },
    {
      ...base,
      id: "h-withdrawn",
      startedRevision: 7,
      status: "withdrawn",
      deliveredYuan: new Prisma.Decimal("100.0000"),
      expectedBalanceYuan: new Prisma.Decimal("100.0000"),
      withdrawnAt,
      withdrawnByUserId: "u-from",
      withdrawReason: "重新复核盘点"
    },
    {
      ...base,
      id: "h-superseded",
      startedRevision: 6,
      status: "superseded",
      deliveredYuan: new Prisma.Decimal("100.0000"),
      expectedBalanceYuan: new Prisma.Decimal("100.0000")
    }
  ];

  const auditLogFindMany = jest.fn().mockResolvedValue([]);
  const tx = {
    user: { findUnique: async () => ({ isActive: true }), findMany: async () => [] },
    userPosition: { findMany: async () => [{ positionId: "comprehensive_director" }] },
    position: {
      findUnique: async () => ({ id: "comprehensive_director" }),
      findMany: async () => [{ id: "comprehensive_director", key: "comprehensive_director" }]
    },
    registeredFundAccount: {
      findUnique: async () => ({
        id: "cash",
        writeRevision: 10,
        publicCashCustody: {
          currentCustodian: { id: "u-from", name: "甲", isActive: true }
        }
      })
    },
    publicCashHandover: { findMany: async () => rows },
    auditLog: { findMany: auditLogFindMany }
  };
  const prisma = { $transaction: async <T>(operation: (client: typeof tx) => Promise<T>) => operation(tx) };
  const service = new PublicCashHandoverService(prisma as unknown as PrismaService, { record: jest.fn() } as unknown as AuditService);

  const result = await service.list("u-from");
  expect(auditLogFindMany).not.toHaveBeenCalled();
  expect(result.handovers.map(h => ({
    id: h.id,
    status: h.status,
    withdrawReason: h.withdrawReason,
    withdrawnAt: h.withdrawnAt,
    canWithdraw: h.canWithdraw,
    canConfirm: h.canConfirm,
    confirmationStatus: h.confirmation?.status ?? null
  }))).toEqual([
    {
      id: "h-pending",
      status: "pending",
      withdrawReason: null,
      withdrawnAt: null,
      canWithdraw: true,
      canConfirm: false,
      confirmationStatus: null
    },
    {
      id: "h-confirmed-null-expected",
      status: "confirmed",
      withdrawReason: null,
      withdrawnAt: null,
      canWithdraw: false,
      canConfirm: false,
      confirmationStatus: "confirmed"
    },
    {
      id: "h-awaiting",
      status: "awaiting_reconciliation",
      withdrawReason: null,
      withdrawnAt: null,
      canWithdraw: false,
      canConfirm: false,
      confirmationStatus: "awaiting_reconciliation"
    },
    {
      id: "h-withdrawn",
      status: "withdrawn",
      withdrawReason: "重新复核盘点",
      withdrawnAt: withdrawnAt.toISOString(),
      canWithdraw: false,
      canConfirm: false,
      confirmationStatus: null
    },
    {
      id: "h-superseded",
      status: "superseded",
      withdrawReason: null,
      withdrawnAt: null,
      canWithdraw: false,
      canConfirm: false,
      confirmationStatus: null
    }
  ]);
});

describe("finance starts handover for a disabled custodian", () => {
  const start = { idempotencyKey: "759d4ecd-04c9-4c35-972d-7e19714d1593", expectedRevision: 1,
    toCustodianId: "next", deliveredYuan: "5.0001", evidenceReference: "虚构盘点" };
  function startingFixture(departed: boolean, nextRole: string) {
    const update = jest.fn(async () => ({ count: 1 }));
    const create = jest.fn(async ({ data }) => ({ id: "start", ...data, deliveredYuan: new Prisma.Decimal(data.deliveredYuan) }));
    const tx = {
      $queryRaw: async () => [{ id: "cash" }],
      user: { findUnique: async ({ where }: { where: { id: string } }) => ({ isActive: where.id !== "previous" || !departed }) },
      userPosition: { findMany: async ({ where }: { where: { userId: string } }) =>
        [{ positionId: where.userId === "finance" ? "finance_staff" : nextRole }] },
      position: { findMany: async ({ where }: { where: { id: { in: string[] } } }) => where.id.in.map(id => ({ id, key: id })) },
      registeredFundAccount: { findUnique: async () => ({ id: "cash", publicCashCustody: { currentCustodianId: "previous" }, writeRevision: 1 }), updateMany: update },
      fundAccountBalanceRegistration: { findFirst: async () => null },
      publicCashHandover: { findUnique: async () => null, create }
    };
    const prisma = { $transaction: async <T>(operation: (client: typeof tx) => Promise<T>) => operation(tx) };
    const audit = { record: jest.fn() };
    return { service: new PublicCashHandoverService(prisma as unknown as PrismaService, audit as unknown as AuditService),
      create, update, audit };
  }

  it("records the disabled previous custodian, finance initiator, explicit pending status and unknown ledger separately", async () => {
    const f = startingFixture(true, "comprehensive_director");
    await expect(f.service.start("finance", start)).resolves.toMatchObject({
      id: "start", fromCustodianId: "previous", toCustodianId: "next", expectedBalanceYuan: null, deliveredYuan: "5.0001"
    });
    expect(f.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({
      startedByUserId: "finance", fromCustodianId: "previous", startedRevision: 2, status: "pending"
    }) }));
  });

  it("keeps finance from taking over an active custodian and rejects an ineligible successor", async () => {
    const active = startingFixture(false, "comprehensive_director");
    await expect(active.service.start("finance", start)).rejects.toHaveProperty("status", 403);
    expect(active.create).not.toHaveBeenCalled();
    const revoked = startingFixture(true, "finance_director");
    await expect(revoked.service.start("finance", start)).rejects.toHaveProperty("status", 403);
    expect(revoked.create).not.toHaveBeenCalled();
  });
});
