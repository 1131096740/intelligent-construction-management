import { Prisma } from "@prisma/client";
import {
  appendPaymentFinancialFunding,
  planExecutionLinkedLiabilityReduction
} from "./payment-financial-funding";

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

it("preserves current.asOfDate, blocks occurredOn < current.asOfDate, blocks opening-included correction, and never debits other-project or company_daily funds (P0-3)", async () => {
  const mkSource = (
    id: string,
    lineNo: number,
    amount: string,
    projectStatus: "project" | "pending" | "company_daily",
    projectId: string | null
  ) => ({
    id,
    registrationId: "reg-1",
    lineNo,
    previousSourceBatchId: null,
    amountYuan: new Prisma.Decimal(amount),
    sourceStatus: "known",
    sourceName: id,
    projectStatus,
    projectId
  });

  const otherProjectSource = mkSource("other-proj", 1, "500", "project", "proj-other");
  const companyDailySource = mkSource("daily", 2, "300", "company_daily", null);
  const sameProjectSource = mkSource("same-proj", 3, "30", "project", "proj-1");
  const pendingPoolSource = mkSource("pending-pool", 4, "40", "pending", null);

  const current = {
    id: "reg-1",
    accountId: "acc-1",
    version: 1,
    asOfDate: "2026-12-10",
    balanceYuan: new Prisma.Decimal("870.0000"),
    coveredExecutionIds: [] as string[],
    sources: [otherProjectSource, companyDailySource, sameProjectSource, pendingPoolSource]
  };

  const createdRegs: Array<Record<string, unknown>> = [];
  let writtenSources: Array<{ previousSourceBatchId: string | null; amountYuan: Prisma.Decimal }> = [];

  const makeTx = (openingTreatment: string | null = "not_included") => ({
    registeredPaymentFunding: {
      findUnique: async () =>
        openingTreatment
          ? {
              accountId: "acc-1",
              openingTreatment,
              balanceRegistrationId: "reg-1",
              actualPayerKind: "participating_company",
              actualPayerSnapshot: { name: "甲公司" }
            }
          : null
    },
    registeredFundAccount: {
      findUnique: async () => ({
        id: "acc-1",
        kind: "company",
        company: { id: "co-1", name: "甲公司", isActive: true },
        writeRevision: 1
      }),
      updateMany: async () => ({ count: 1 })
    },
    $queryRaw: async () => [],
    fundAccountBalanceRegistration: {
      findFirst: async ({ where }: { where?: { kind?: string; status?: string } } = {}) => {
        if (where?.kind === "correction") return null;
        return current;
      },
      findUnique: async () => ({ id: "reg-1", accountId: "acc-1", version: 1 }),
      findFirstOrThrow: async () => current,
      findMany: async () => [{ id: "reg-1" }],
      create: async ({ data }: { data: Record<string, unknown> }) => {
        createdRegs.push(data);
        return { id: "reg-2", ...data };
      }
    },
    registeredFundPaymentAllocation: { findMany: async () => [] },
    registeredFundTransferLine: { findMany: async () => [] },
    fundAccountSourceBatch: {
      findMany: async () => current.sources,
      createMany: async ({ data }: { data: typeof writtenSources }) => {
        writtenSources = data;
        return { count: data.length };
      }
    }
  });

  // 1. Opening-included execution is strictly blocked from mutating live fund balance
  await expect(
    appendPaymentFinancialFunding(makeTx("included") as never, {
      kind: "payment_correction",
      direction: "debit",
      accountId: "acc-1",
      projectId: "proj-1",
      executionId: "exec-1",
      referenceId: "corr-inc",
      reason: "期初已含尝试调账",
      occurredOn: "2026-12-12",
      amountCents: 1000n,
      actorUserId: "dir-1",
      actorRoles: ["finance_director"]
    })
  ).rejects.toThrow("原实付已含在期初余额内");

  // 2. Refund before current.asOfDate is strictly rejected
  await expect(
    appendPaymentFinancialFunding(makeTx("not_included") as never, {
      kind: "payment_refund",
      direction: "credit",
      accountId: "acc-1",
      projectId: "proj-1",
      executionId: "exec-1",
      referenceId: "ref-old",
      reason: "核对日前退款",
      occurredOn: "2026-12-09",
      amountCents: 1000n,
      actorUserId: "cashier-1",
      actorRoles: ["finance_staff"]
    })
  ).rejects.toThrow("早于该资金账户最近余额核对日期（2026-12-10）");

  // 3. Upward correction cannot touch other-project (500) or company_daily (300) when same-project (30) + pending (40) = 70 < 80
  await expect(
    appendPaymentFinancialFunding(makeTx("not_included") as never, {
      kind: "payment_correction",
      direction: "debit",
      accountId: "acc-1",
      projectId: "proj-1",
      executionId: "exec-1",
      referenceId: "corr-over",
      reason: "尝试挪用他项目专款",
      occurredOn: "2026-12-12",
      amountCents: 8000n, // ¥80 > ¥70 eligible
      actorUserId: "dir-1",
      actorRoles: ["finance_director"]
    })
  ).rejects.toThrow("严禁挪用其他项目专款");

  // 4. Valid ¥50 upward correction debits same-project (30) first, then pending (20), leaves other-project (500) and daily (300) intact, and preserves asOfDate = "2026-12-10"
  await appendPaymentFinancialFunding(makeTx("not_included") as never, {
    kind: "payment_correction",
    direction: "debit",
    accountId: "acc-1",
    projectId: "proj-1",
    executionId: "exec-1",
    referenceId: "corr-ok",
    reason: "正常调增",
    occurredOn: "2026-12-15",
    amountCents: 5000n, // ¥50 = ¥30 same-proj + ¥20 pending
    actorUserId: "dir-1",
    actorRoles: ["finance_director"]
  });

  expect(createdRegs[createdRegs.length - 1]?.asOfDate).toBe("2026-12-10");
  expect(
    writtenSources.map(line => ({
      id: line.previousSourceBatchId,
      amount: line.amountYuan.toFixed(4)
    }))
  ).toEqual([
    { id: "other-proj", amount: "500.0000" },
    { id: "daily", amount: "300.0000" },
    { id: "same-proj", amount: "0.0000" },
    { id: "pending-pool", amount: "20.0000" }
  ]);
});

it("P1-A: planExecutionLinkedLiabilityReduction deducts CompanyTransfer.voidedRemainingAmountCents so short-closed repayments do not block legal proxy refund/reduction", async () => {
  const companyTransferFindMany = jest.fn().mockResolvedValue([
    // Original repayment transfer 100k, short-closed with 40k voided -> only 60k effective reserved/repaid
    { id: "ct-1", amountCents: 100_000n, voidedRemainingAmountCents: 40_000n }
  ]);
  const makeTx = () => ({
    interEntityRelationshipEntry: {
      findFirst: jest.fn().mockResolvedValue({
        id: "ier-root-1",
        amountCents: 100_000n,
        originalDebtorCompanyId: "co-debtor",
        creditorCompanyId: "co-creditor",
        approvedPayerCompanyId: "co-debtor",
        debtorSnapshot: { id: "co-debtor" },
        creditorSnapshot: { id: "co-creditor" },
        approvedPayerSnapshot: { id: "co-debtor" },
        projectId: "proj-1",
        contractId: "c-1",
        contractVersionId: "cv-1"
      }),
      aggregate: jest.fn().mockResolvedValue({ _sum: { amountCents: 0n } })
    },
    companyTransfer: {
      findMany: companyTransferFindMany
    },
    companyTransferEvent: {
      findMany: jest.fn().mockResolvedValue([])
    }
  });

  // Reducing net effective cash from 100k to 60k (reduction = 40k <= unreserved 40k) MUST SUCCEED
  const allowed = await planExecutionLinkedLiabilityReduction(makeTx() as never, {
    executionId: "exec-proxy-1",
    reductionCents: 40_000n,
    newNetEffectiveCashCents: 60_000n
  });
  expect(companyTransferFindMany).toHaveBeenCalledWith(
    expect.objectContaining({
      select: expect.objectContaining({ voidedRemainingAmountCents: true })
    })
  );
  expect(allowed.proxyPaymentReversal).toMatchObject({
    rootEntryId: "ier-root-1",
    amountCents: 40_000n
  });

  // Reducing net effective cash to 50k (reduction = 50k > unreserved 40k) MUST STILL BLOCK
  await expect(
    planExecutionLinkedLiabilityReduction(makeTx() as never, {
      executionId: "exec-proxy-1",
      reductionCents: 50_000n,
      newNetEffectiveCashCents: 50_000n
    })
  ).rejects.toThrow("剩余代付往来低于已归还/占用金额");
});
