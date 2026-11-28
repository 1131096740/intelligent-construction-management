import { Prisma } from "@prisma/client";
import { appendPaymentFinancialFunding } from "./payment-financial-funding";

it("debits only available source funds after a previously allocated payment", async () => {
  const source = (id: string, lineNo: number, amount: string, previousSourceBatchId: string | null) => ({
    id, registrationId: "current", lineNo, previousSourceBatchId, amountYuan: new Prisma.Decimal(amount),
    sourceStatus: "known", sourceName: id, projectStatus: "project", projectId: "project"
  });
  const original = source("original-current", 1, "100", "original-opening");
  const returned = source("correction-return", 2, "40", null);
  const current = { id: "current", accountId: "account", version: 2, balanceYuan: new Prisma.Decimal("140"),
    coveredExecutionIds: [], sources: [original, returned] };
  let written: Array<{ previousSourceBatchId: string | null; amountYuan: Prisma.Decimal }> = [];
  const tx = {
    registeredFundAccount: { findUnique: async () => ({ id: "account", kind: "public_cash", company: null, writeRevision: 1 }),
      updateMany: async () => ({ count: 1 }) },
    $queryRaw: async () => [],
    fundAccountBalanceRegistration: {
      findFirst: async () => current, findFirstOrThrow: async () => current,
      findMany: async () => [{ id: "current" }, { id: "opening" }], create: async () => ({ id: "new" })
    },
    registeredFundPaymentAllocation: { findMany: async () => [{ executionId: "execution", sourceBatchId: "original-opening", amountCents: 10000n }] },
    registeredFundTransferLine: { findMany: async () => [] },
    fundAccountSourceBatch: {
      findMany: async () => [original, returned, source("original-opening", 1, "100", null)],
      createMany: async ({ data }: { data: typeof written }) => { written = data; return { count: data.length }; }
    }
  };
  await appendPaymentFinancialFunding(tx as never, {
    kind: "payment_correction", direction: "debit", accountId: "account", projectId: "project", executionId: "execution",
    referenceId: "correction", reason: "核对", occurredOn: "2026-11-02", amountCents: 2000n,
    actorUserId: "director", actorRoles: ["finance_director"]
  });
  expect(written.map(line => ({ previousSourceBatchId: line.previousSourceBatchId, amount: line.amountYuan.toFixed(4) }))).toEqual([
    { previousSourceBatchId: "original-current", amount: "100.0000" },
    { previousSourceBatchId: "correction-return", amount: "20.0000" }
  ]);
});
