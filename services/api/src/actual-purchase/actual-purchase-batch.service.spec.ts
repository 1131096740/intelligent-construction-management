import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Prisma } from "@prisma/client";

import * as paymentFunding from "../payment/payment-financial-funding";
import { ActualPurchaseBatchService } from "./actual-purchase-batch.service";

it.each(["company_direct", "handler_reimbursement"] as const)(
  "stores only the requested instalment in a %s payment and leaves batch cost to approval",
  async (paymentType) => {
    const createPayment = jest.fn(async ({ data }: { data: Prisma.SpotProcurementPaymentUncheckedCreateInput }) => {
      // Same invariant as the ordered PostgreSQL payment composition check.
      if (data.settlementAmountCents !== BigInt(data.companyPaymentAmountCents ?? 0n) + BigInt(data.supplierBalanceAmountCents ?? 0n)) {
        throw new Error("SpotProcurementPayment_composition_check");
      }
      return { ...data, id: "payment" };
    });
    const ledger = { appendConfirmedSourceInTransaction: jest.fn() };
    const audit = { record: jest.fn() };
    const tx = {
      $queryRaw: jest.fn(),
      actualPurchaseBatch: {
        findUnique: jest.fn().mockResolvedValue({
          id: "batch", kind: "spot_material", procurementId: "procurement",
          supplierName: "合成供应商", effectiveTotalAmountCents: 1_000_000n
        })
      },
      spotProcurement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "procurement", projectId: "project", currentVersionId: "version", status: "approved_in_progress", code: "LXCG-X"
        })
      },
      spotProcurementVersion: {
        findUnique: jest.fn().mockResolvedValue({ id: "version", status: "approved", versionNo: 1, handlerUserId: "handler" })
      },
      user: { findUnique: jest.fn().mockResolvedValue({ id: "handler", isActive: true, name: "合成经办" }) },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([{ positionKey: "material_staff" }]) },
      expenseClaim: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPayment: {
        findMany: jest.fn().mockResolvedValue([]), create: createPayment, update: jest.fn()
      },
      spotProcurementPaymentChannel: { create: jest.fn().mockResolvedValue({ id: "channel", isPrimary: true }) },
      spotProcurementPaymentMethodOption: { createMany: jest.fn() }
    };
    const prisma = { $transaction: <T>(run: (client: typeof tx) => Promise<T>) => run(tx) };
    const service = new ActualPurchaseBatchService(prisma as never, audit as never, ledger as never, {} as never);

    await expect(service.createSpotPayment("handler", "batch", {
      requestedAmountCents: "300000",
      paymentType,
      payeeName: "合成供应商",
      paymentMethods: ["bank_transfer"],
      channels: [{ channelType: "bank_transfer", isPrimary: true }],
      idempotencyKey: "synthetic-payment"
    })).resolves.toMatchObject({
      batchId: "batch", requestedAmountCents: "300000", settlementAmountCents: "300000", status: "draft"
    });

    expect(createPayment).toHaveBeenCalledWith({ data: expect.objectContaining({
      actualPurchaseBatchId: "batch", settlementAmountCents: 300_000n, approvalAmountCents: 300_000n,
      companyPaymentAmountCents: 300_000n, supplierBalanceAmountCents: 0n
    }) });
    expect(ledger.appendConfirmedSourceInTransaction).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledTimes(1);
  }
);

it("allows comprehensive_staff to record an actual purchase batch for an approved general procurement", async () => {
  const audit = { record: jest.fn() };
  const createdRow = {
    id: "batch-gp-1",
    kind: "general",
    procurementId: "gp-1",
    procurementVersionId: null,
    projectId: "project-1",
    companyEntityId: "company-1",
    supplierName: "办公用品供应商",
    totalAmountCents: 12000n,
    effectiveTotalAmountCents: 12000n,
    costVersion: 0,
    status: "recorded",
    note: null,
    createdByUserId: "comp-staff-1",
    createdAt: new Date("2026-12-07T08:00:00Z"),
    updatedAt: new Date("2026-12-07T08:00:00Z")
  };
  const tx = {
    $queryRaw: jest.fn(),
    actualPurchaseBatch: {
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue(createdRow)
    },
    actualPurchaseBatchLine: { findMany: jest.fn().mockResolvedValue([]) },
    actualPurchaseBatchCorrection: { findMany: jest.fn().mockResolvedValue([]) },
    generalProcurement: {
      findUnique: jest.fn().mockResolvedValue({
        id: "gp-1",
        requestProtocolVersion: 2,
        status: "approved_pending_procurement",
        projectId: "project-1",
        companyEntityId: "company-1"
      })
    },
    companyEntity: { findFirst: jest.fn().mockResolvedValue({ id: "company-1" }) },
    user: { findUnique: jest.fn().mockResolvedValue({ id: "comp-staff-1", isActive: true }) },
    userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-comp-staff" }]) },
    position: { findMany: jest.fn().mockResolvedValue([{ key: "comprehensive_staff" }]) },
    spotProcurementPayment: { findMany: jest.fn().mockResolvedValue([]) },
    expenseClaim: { findMany: jest.fn().mockResolvedValue([]) }
  };
  const prisma = { $transaction: <T>(run: (client: typeof tx) => Promise<T>) => run(tx) };
  const service = new ActualPurchaseBatchService(prisma as never, audit as never, {} as never, {} as never);

  const res = await service.create("comp-staff-1", {
    kind: "general",
    procurementId: "gp-1",
    supplierName: "办公用品供应商",
    totalAmountCents: "12000",
    idempotencyKey: "gp-batch-1",
    lines: [{ materialName: "A4打印纸", amountCents: "12000" }]
  });

  expect(res).toMatchObject({ id: "batch-gp-1", kind: "general", status: "recorded" });
  expect(audit.record).toHaveBeenCalledTimes(1);
});

it("allows creating a project-borne general procurement batch without a companyEntityId", async () => {
  const audit = { record: jest.fn() };
  const createdRow = {
    id: "batch-gp-proj-only",
    kind: "general",
    procurementId: "gp-2",
    procurementVersionId: null,
    projectId: "project-1",
    companyEntityId: null,
    supplierName: "项目五金供应商",
    totalAmountCents: 25000n,
    effectiveTotalAmountCents: 25000n,
    costVersion: 0,
    status: "recorded",
    note: null,
    createdByUserId: "comp-staff-1",
    createdAt: new Date("2026-12-08T08:00:00Z"),
    updatedAt: new Date("2026-12-08T08:00:00Z")
  };
  const tx = {
    $queryRaw: jest.fn(),
    actualPurchaseBatch: {
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue(createdRow)
    },
    actualPurchaseBatchLine: { findMany: jest.fn().mockResolvedValue([]) },
    actualPurchaseBatchCorrection: { findMany: jest.fn().mockResolvedValue([]) },
    generalProcurement: {
      findUnique: jest.fn().mockResolvedValue({
        id: "gp-2",
        requestProtocolVersion: 2,
        status: "approved_pending_procurement",
        projectId: "project-1",
        companyEntityId: null
      })
    },
    companyEntity: { findFirst: jest.fn() },
    user: { findUnique: jest.fn().mockResolvedValue({ id: "comp-staff-1", isActive: true }) },
    userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-comp-staff" }]) },
    position: { findMany: jest.fn().mockResolvedValue([{ key: "comprehensive_staff" }]) },
    spotProcurementPayment: { findMany: jest.fn().mockResolvedValue([]) },
    expenseClaim: { findMany: jest.fn().mockResolvedValue([]) }
  };
  const prisma = { $transaction: <T>(run: (client: typeof tx) => Promise<T>) => run(tx) };
  const service = new ActualPurchaseBatchService(prisma as never, audit as never, {} as never, {} as never);

  const res = await service.create("comp-staff-1", {
    kind: "general",
    procurementId: "gp-2",
    companyEntityId: null,
    supplierName: "项目五金供应商",
    totalAmountCents: "25000",
    idempotencyKey: "gp-batch-proj-only",
    lines: [{ materialName: "防汛沙袋", amountCents: "25000" }]
  });

  expect(res).toMatchObject({ id: "batch-gp-proj-only", companyEntityId: null, status: "recorded" });
  expect(tx.companyEntity.findFirst).not.toHaveBeenCalled();
});

describe("Wave 0B (#657) actual-purchase concurrency locks & cross-channel guards", () => {
  function sqlText(query: unknown): string {
    if (query && typeof query === "object" && "strings" in query) {
      return ((query as { strings: readonly string[] }).strings ?? []).join(" ");
    }
    return String(query ?? "");
  }

  it("locks ActualPurchaseBatch FOR UPDATE before reading capacity in commit and execution assertions and blocks cross-channel overpay", async () => {
    const events: string[] = [];
    const tx = {
      $queryRaw: jest.fn(async (query: unknown) => {
        events.push(`lock:${sqlText(query).trim()}`);
        return [{ id: "batch-1" }];
      }),
      actualPurchaseBatch: {
        findUnique: jest.fn(async () => {
          events.push("read:batch");
          return { id: "batch-1", effectiveTotalAmountCents: 100_000n };
        })
      },
      spotProcurementPayment: {
        findUnique: jest.fn().mockResolvedValue({ actualPurchaseBatchId: "batch-1" }),
        findMany: jest.fn().mockResolvedValue([
          { id: "spot-1", status: "paid", approvalAmountCents: 60_000n, paidAmountCents: 60_000n }
        ])
      },
      expenseClaim: {
        findMany: jest.fn().mockResolvedValue([
          { id: "claim-1", status: "paid", requestedAmountCents: 30_000n, fundedAmountCents: 30_000n }
        ])
      },
      paymentExecutionRefund: {
        findMany: jest.fn().mockResolvedValue([])
      }
    };
    const service = new ActualPurchaseBatchService({} as never, { record: jest.fn() } as never, {} as never, {} as never);

    // Remaining batch capacity across BOTH channels = 100,000 - (60,000 + 30,000) = 10,000
    await expect(
      service.assertSpotPaymentCommitInTransaction(tx as never, "spot-2", 10_001n)
    ).rejects.toThrow("超过批次剩余可付金额");
    expect(events[0]).toContain('FROM "ActualPurchaseBatch"');
    expect(events[0]).toContain("FOR UPDATE");
    expect(events.indexOf("read:batch")).toBeGreaterThan(0);

    events.length = 0;
    await expect(
      service.assertSpotPaymentExecutionInTransaction(tx as never, "spot-2", 10_001n)
    ).rejects.toThrow("超过批次可付余额");
    expect(events[0]).toContain('FROM "ActualPurchaseBatch"');
    expect(events[0]).toContain("FOR UPDATE");

    events.length = 0;
    await expect(
      service.assertClaimCommitInTransaction(tx as never, { batchId: "batch-1", amountCents: 10_001n })
    ).rejects.toThrow("超过批次剩余可付金额");
    expect(events[0]).toContain('FROM "ActualPurchaseBatch"');
    expect(events[0]).toContain("FOR UPDATE");
  });

  it("serializes concurrent recordRefund calls via ActualPurchaseBatch + execution FOR UPDATE locks and blocks double-refund", async () => {
    const fundingSpy = jest
      .spyOn(paymentFunding, "appendPaymentFinancialFunding")
      .mockResolvedValue({ accountId: "acct-1", registrationId: "reg-1" });

    try {
      // Simulate real Postgres row-lock serialization per table+id across concurrent transactions.
      const locks = new Map<string, Promise<void>>();
      const acquiredOrder: string[] = [];
      const refunds: Array<{ id: string; idempotencyKey: string; amountCents: bigint; payloadFingerprint: string }> = [];

      const acquireLock = async (key: string, releaseList: Array<() => void>) => {
        while (locks.has(key)) {
          await locks.get(key);
        }
        let release!: () => void;
        const gate = new Promise<void>((resolveLock) => {
          release = resolveLock;
        });
        locks.set(key, gate);
        acquiredOrder.push(key);
        releaseList.push(() => {
          locks.delete(key);
          release();
        });
      };

      const prisma = {
        $transaction: async <T>(run: (tx: unknown) => Promise<T>): Promise<T> => {
          const releases: Array<() => void> = [];
          const tx = {
            $queryRaw: jest.fn(async (query: unknown) => {
              const sql = sqlText(query);
              if (sql.includes('FROM "ActualPurchaseBatch"') && sql.includes("FOR UPDATE")) {
                await acquireLock("ActualPurchaseBatch:batch-1", releases);
              } else if (sql.includes('FROM "SpotProcurementPaymentExecution"') && sql.includes("FOR UPDATE")) {
                await acquireLock("SpotProcurementPaymentExecution:exec-1", releases);
              } else if (sql.includes('FROM "ExpenseClaimPaymentExecution"') && sql.includes("FOR UPDATE")) {
                await acquireLock("ExpenseClaimPaymentExecution:exec-2", releases);
              }
              return [{ id: "locked" }];
            }),
            actualPurchaseBatch: {
              findUnique: jest.fn().mockResolvedValue({ id: "batch-1", projectId: "project-1" })
            },
            user: { findUnique: jest.fn().mockResolvedValue({ id: "finance-1", isActive: true }) },
            userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-fin" }]) },
            position: { findMany: jest.fn().mockResolvedValue([{ key: "finance_staff" }]) },
            projectMember: { findMany: jest.fn().mockResolvedValue([]) },
            spotProcurementPaymentExecution: {
              findFirst: jest.fn().mockResolvedValue({
                id: "exec-1",
                paymentId: "pay-1",
                amountCents: 100_000n,
                paidAt: new Date("2026-11-20T00:00:00.000Z")
              })
            },
            spotProcurementPayment: {
              findUnique: jest.fn().mockResolvedValue({ actualPurchaseBatchId: "batch-1" })
            },
            paymentExecutionRefund: {
              findUnique: jest.fn(async ({ where }: { where: { idempotencyKey: string } }) =>
                refunds.find((item) => item.idempotencyKey === where.idempotencyKey) ?? null
              ),
              aggregate: jest.fn(async () => ({
                _sum: { amountCents: refunds.reduce((sum, item) => sum + item.amountCents, 0n) }
              })),
              create: jest.fn(async ({ data }: { data: { id: string; idempotencyKey: string; amountCents: bigint; payloadFingerprint: string } }) => {
                // Yield to maximize concurrency overlap if locks were missing.
                await new Promise((r) => setTimeout(r, 15));
                refunds.push({
                  id: data.id,
                  idempotencyKey: data.idempotencyKey,
                  amountCents: data.amountCents,
                  payloadFingerprint: data.payloadFingerprint
                });
                return data;
              })
            }
          };
          try {
            return await run(tx);
          } finally {
            while (releases.length) releases.pop()!();
          }
        }
      };

      const service = new ActualPurchaseBatchService(
        prisma as never,
        { record: jest.fn() } as never,
        {} as never,
        {} as never
      );

      const [first, second] = await Promise.allSettled([
        service.recordRefund("finance-1", "batch-1", {
          executionType: "spot_procurement_payment_execution",
          executionId: "exec-1",
          amountCents: "70000",
          receivedAt: "2026-11-22",
          reason: "并发退款A",
          accountId: "acct-1",
          idempotencyKey: "refund-race-1"
        }),
        service.recordRefund("finance-1", "batch-1", {
          executionType: "spot_procurement_payment_execution",
          executionId: "exec-1",
          amountCents: "70000",
          receivedAt: "2026-11-22",
          reason: "并发退款B",
          accountId: "acct-1",
          idempotencyKey: "refund-race-2"
        })
      ]);

      const fulfilled = [first, second].filter((item) => item.status === "fulfilled");
      const rejected = [first, second].filter((item): item is PromiseRejectedResult => item.status === "rejected");
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(String(rejected[0]!.reason)).toContain("累计退款不得超过原实付");
      expect(refunds).toHaveLength(1);
      expect(acquiredOrder.slice(0, 2)).toEqual([
        "ActualPurchaseBatch:batch-1",
        "SpotProcurementPaymentExecution:exec-1"
      ]);
    } finally {
      fundingSpy.mockRestore();
    }
  });

  it("enforces Migration #381 SQL safety contract: no CONCURRENTLY, FOR UPDATE refund locks, cross-channel triggers, indexes, least-privilege grants", () => {
    const migrationPath = resolve(
      __dirname,
      "../../prisma/migrations/20261210060000_actual_purchase_batch_concurrency_guards/migration.sql"
    );
    const sql = readFileSync(migrationPath, "utf8");
    const codeLines = sql
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("--"))
      .join("\n");

    // 1. NEVER use CONCURRENTLY inside Prisma migration.sql
    expect(codeLines).not.toMatch(/\bCONCURRENTLY\b/iu);
    // 2. Indexes on SpotProcurementPayment & ExpenseClaim actualPurchaseBatchId
    expect(codeLines).toContain('ON public."SpotProcurementPayment"("actualPurchaseBatchId")');
    expect(codeLines).toContain('ON public."ExpenseClaim"("actualPurchaseBatchId")');
    // 3. Both channel triggers sum BOTH SpotProcurementPaymentExecution and ExpenseClaimPaymentExecution
    const spotFn = codeLines.slice(
      codeLines.indexOf('CREATE OR REPLACE FUNCTION public."jg_actual_purchase_batch_spot_capacity_guard"'),
      codeLines.indexOf('CREATE OR REPLACE FUNCTION public."jg_actual_purchase_batch_claim_capacity_guard"')
    );
    const claimFn = codeLines.slice(
      codeLines.indexOf('CREATE OR REPLACE FUNCTION public."jg_actual_purchase_batch_claim_capacity_guard"'),
      codeLines.indexOf('CREATE OR REPLACE FUNCTION public."jg_payment_execution_refund_guard"')
    );
    for (const body of [spotFn, claimFn]) {
      expect(body).toContain('FROM public."ActualPurchaseBatch" WHERE "id" = batch_id FOR UPDATE');
      expect(body).toContain('FROM public."SpotProcurementPaymentExecution"');
      expect(body).toContain('FROM public."ExpenseClaimPaymentExecution"');
      expect(body).toContain('AND re."voidedAt" IS NULL');
      expect(body).toContain("TG_OP <> 'UPDATE' OR e.\"id\" <> OLD.\"id\"");
      expect(body).toContain("actual_purchase_batch_overpay");
    }
    expect(spotFn).toContain('IF NEW."voidedAt" IS NOT NULL THEN RETURN NEW; END IF;');
    expect(spotFn).toContain('BEFORE INSERT OR UPDATE OF "paymentId", "amountCents", "voidedAt"');
    expect(claimFn).toContain('BEFORE INSERT OR UPDATE OF "expenseClaimId", "amountCents"');
    // 4. Refund triggers lock target execution rows FOR UPDATE
    const refundGuardFn = codeLines.slice(
      codeLines.indexOf('CREATE OR REPLACE FUNCTION public."jg_payment_execution_refund_guard"'),
      codeLines.indexOf("CREATE OR REPLACE FUNCTION public.jg_payment_refund_effective_capacity_v1")
    );
    expect(refundGuardFn).toMatch(/SpotProcurementPaymentExecution"[\s\S]*FOR UPDATE/u);
    expect(refundGuardFn).toMatch(/ExpenseClaimPaymentExecution"[\s\S]*FOR UPDATE/u);
    // 5. Security red lines: REVOKE FROM PUBLIC on SECURITY DEFINER, never GRANT to PUBLIC or WITH GRANT OPTION
    expect(codeLines).toContain("REVOKE ALL ON FUNCTION public.jg_payment_refund_effective_capacity_v1() FROM PUBLIC;");
    expect(codeLines).not.toMatch(/\bGRANT\b[^\n;]*\bTO\s+PUBLIC\b/iu);
    expect(codeLines).not.toMatch(/\bGRANT\b[^\n;]*\bWITH\s+GRANT\s+OPTION\b/iu);
  });
});
