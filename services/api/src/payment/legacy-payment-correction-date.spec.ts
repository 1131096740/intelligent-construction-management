import { createHash } from "node:crypto";
import { normalizeLegacyCorrectionDate, PaymentCorrectionService } from "./payment-correction.service";

const execution = { id: "execution", paymentRequestId: "payment", amountCents: 10000n,
  paidAt: new Date("2026-11-01T16:30:00.000Z"), executedByUserId: "cashier", companyEntityIdSnapshot: "company" };
const original = { entryKind: "original", executionId: "execution", paymentRequestId: "payment", projectId: "project",
  amountCents: "10000", paidAt: "2026-11-02", executedByUserId: "cashier", companyEntityIdSnapshot: "company", fundingAccountId: null, correctionOf: null };
const reversal = { entryKind: "reversal", executionId: "execution", paymentRequestId: "payment", amountCents: "10000",
  paidAt: "2026-11-02", reason: "核对", adjusts: "original" };
const corrected = { entryKind: "correction", executionId: "execution", paymentRequestId: "payment", amountCents: "6000",
  paidAt: "2026-11-03", reason: "核对", adjusts: "original" };
const payloadFingerprint = createHash("sha256").update(JSON.stringify({ kind: "correction-request", paymentId: "payment", executionId: "execution",
  actorUserId: "staff", correctedAmountCents: "6000", correctedPaidAt: "2026-11-03", correctionReason: "核对" })).digest("hex");
const legacy = { id: "correction", paymentExecutionId: "execution", paymentRequestId: "payment", projectId: "project",
  originalAmountCents: 10000n, correctedAmountCents: 6000n, amountDeltaCents: -4000n,
  originalPaidAt: new Date("2026-11-01T00:00:00Z"), correctedPaidAt: new Date("2026-11-02T00:00:00Z"),
  correctionReason: "核对", requestedByUserId: "staff", payloadFingerprint, originalSnapshot: original,
  reversalSnapshot: reversal, correctionSnapshot: corrected, status: "pending_confirm", fundRegistrationId: null };

it("derives old pending business dates only from the matching immutable evidence", () => {
  const result = normalizeLegacyCorrectionDate(legacy, execution, null);
  expect(result.originalPaidAt.toISOString()).toBe("2026-11-02T00:00:00.000Z");
  expect(result.correctedPaidAt.toISOString()).toBe("2026-11-03T00:00:00.000Z");
  expect(legacy.originalPaidAt.toISOString()).toBe("2026-11-01T00:00:00.000Z");
});

it("blocks changed fingerprints, identity, amount and impossible day differences", () => {
  for (const bad of [
    { ...legacy, payloadFingerprint: "0".repeat(64) },
    { ...legacy, correctionSnapshot: { ...corrected, executionId: "other" } },
    { ...legacy, reversalSnapshot: { ...reversal, amountCents: "9999" } },
    { ...legacy, reversalSnapshot: { ...reversal, paidAt: "2026-11-01" } },
    { ...legacy, correctedPaidAt: new Date("2026-10-31T00:00:00Z") }
  ]) expect(() => normalizeLegacyCorrectionDate(bad, execution, null)).toThrow();
  expect(() => normalizeLegacyCorrectionDate(legacy, { ...execution, paidAt: new Date("2026-11-02T16:30:00Z") }, null)).toThrow();
});

it("recovers the old confirmed date without funding, including an unchanged corrected DATE day", () => {
  const result = normalizeLegacyCorrectionDate({ ...legacy, status: "confirmed", correctedPaidAt: new Date("2026-11-03T00:00:00Z") }, execution, null);
  expect(result.correctedPaidAt.toISOString()).toBe("2026-11-03T00:00:00.000Z");
});

it("blocks an old confirmed correction with a financial registration", () => {
  expect(() => normalizeLegacyCorrectionDate({ ...legacy, status: "confirmed", fundRegistrationId: "fund" }, execution, null))
    .toThrow("资金登记");
});

it("accepts funded old dates only after the bound financial facts are proven", () => {
  const funded = { ...legacy, originalSnapshot: { ...original, fundingAccountId: "account" } };
  expect(normalizeLegacyCorrectionDate(funded, execution, "account").correctedPaidAt.toISOString()).toBe("2026-11-03T00:00:00.000Z");
  const confirmed = { ...funded, status: "confirmed", fundRegistrationId: "fund", confirmedByUserId: "director", confirmationKey: "key" };
  expect(() => normalizeLegacyCorrectionDate(confirmed, execution, "account")).toThrow("资金登记");
  expect(normalizeLegacyCorrectionDate(confirmed, execution, "account", { verifiedByDatabase: true }).correctedPaidAt.toISOString()).toBe("2026-11-03T00:00:00.000Z");
});

it("retains old pending dates through read, request replay, confirmation and confirmation replay", async () => {
  let row = { ...legacy, idempotencyKey: "old-key", confirmationKey: null as string | null,
    confirmedByUserId: null as string | null, confirmedAt: null as Date | null,
    selfReviewReason: null as string | null, reviewNote: null as string | null, createdAt: new Date("2026-11-03T00:00:00Z") };
  let paidAmountCents = 10000n;
  const tx = {
    user: { findUnique: async () => ({ isActive: true }) },
    userPosition: { findMany: async () => [{ positionId: "position", projectId: null }] },
    projectMember: { findMany: async () => [] },
    projectRosterMember: { groupBy: async () => [] },
    position: { findMany: async () => [{ id: "position", key: "finance_director" }] },
    project: { findMany: async () => [{ id: "project" }] },
    $queryRaw: async () => [{ first_refund_day: null }],
    paymentRequest: {
      findFirst: async () => ({ id: "payment", projectId: "project" }),
      findUnique: async () => ({ id: "payment", projectId: "project" }),
      findUniqueOrThrow: async () => ({ id: "payment", code: "PAY", paidAmountCents, status: "paid",
        requestedAmountCents: 10000n, approvedAmountCents: 10000n, settlementId: null }),
      update: async ({ data }: { data: { paidAmountCents: bigint } }) => { paidAmountCents = data.paidAmountCents; }
    },
    paymentExecution: { findFirst: async () => execution, findUniqueOrThrow: async () => execution },
    paymentExecutionRefund: { aggregate: async () => ({ _sum: { amountCents: null } }) },
    registeredPaymentFunding: { findUnique: async () => null },
    paymentExecutionCorrection: {
      findUnique: async () => row,
      findMany: async () => row.status === "confirmed" ? [row] : [],
      update: async ({ data }: { data: Partial<typeof row> }) => { row = { ...row, ...data }; return row; }
    }
  };
  const prisma = { $transaction: async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx) };
  const service = new PaymentCorrectionService(prisma as never, { record: async () => undefined } as never,
    { confirmPassword: async () => undefined } as never);
  const input = { correctedAmountCents: "6000", correctedPaidAt: "2026-11-03", correctionReason: "核对", idempotencyKey: "old-key" };
  expect(await service.read("correction", "staff")).toMatchObject({ originalPaidAt: "2026-11-02", correctedPaidAt: "2026-11-03" });
  expect(await service.request("payment", "execution", "staff", input)).toMatchObject({ idempotent: true, correctedPaidAt: "2026-11-03" });
  expect(await service.confirm("correction", "director", { confirmationPassword: "password", idempotencyKey: "confirm-key" }))
    .toMatchObject({ status: "confirmed", netPaidCents: "6000", correctedPaidAt: "2026-11-03" });
  expect(await service.confirm("correction", "director", { confirmationPassword: "password", idempotencyKey: "confirm-key" }))
    .toMatchObject({ idempotent: true, correctedPaidAt: "2026-11-03" });
  expect(row.originalPaidAt.toISOString()).toBe("2026-11-01T00:00:00.000Z");
  expect(row.correctedPaidAt.toISOString()).toBe("2026-11-02T00:00:00.000Z");
});
