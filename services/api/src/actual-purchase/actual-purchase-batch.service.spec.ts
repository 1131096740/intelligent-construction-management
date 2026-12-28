import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Prisma } from "@prisma/client";

import * as paymentFunding from "../payment/payment-financial-funding";
import { finalApprovalEvidence } from "../approval/approval-evidence";
import { ActualPurchaseBatchService } from "./actual-purchase-batch.service";

function mockSignatureQueryRaw(
  userId: string,
  userName: string,
  options: { hasSignature?: boolean } = {}
) {
  const sha256 = "a".repeat(64);
  return jest.fn(async (sql: { strings?: readonly string[] }) => {
    const text = sql?.strings?.join(" ") ?? "";
    if (text.includes('FROM "User"')) {
      return [{ id: userId, isActive: true, name: userName }];
    }
    if (text.includes('FROM "HandwrittenSignatureVersion"')) {
      return options.hasSignature === false
        ? []
        : [{ id: "sig-ver-1", fileId: "sig-file-1", contentSha256: sha256 }];
    }
    if (text.includes('FROM "FileObject"')) {
      return [{ id: "sig-file-1", contentSha256: sha256, storageStatus: "active" }];
    }
    return [{ id: "batch-1" }];
  });
}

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
              if (sql.includes('FROM "SpotProcurementPayment"') && sql.includes("FOR UPDATE")) {
                await acquireLock("SpotProcurementPayment:pay-1", releases);
              } else if (sql.includes('FROM "ExpenseClaim"') && sql.includes("FOR UPDATE")) {
                await acquireLock("ExpenseClaim:claim-1", releases);
              } else if (sql.includes('FROM "ActualPurchaseBatch"') && sql.includes("FOR UPDATE")) {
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

      const auth = { confirmPassword: jest.fn().mockResolvedValue(undefined) };
      const service = new ActualPurchaseBatchService(
        prisma as never,
        { record: jest.fn() } as never,
        {} as never,
        auth as never
      );

      const [first, second] = await Promise.allSettled([
        service.recordRefund("finance-1", "batch-1", {
          executionType: "spot_procurement_payment_execution",
          executionId: "exec-1",
          amountCents: "70000",
          receivedAt: "2026-11-22",
          reason: "并发退款A",
          accountId: "acct-1",
          idempotencyKey: "refund-race-1",
          confirmationPassword: "valid-password"
        }),
        service.recordRefund("finance-1", "batch-1", {
          executionType: "spot_procurement_payment_execution",
          executionId: "exec-1",
          amountCents: "70000",
          receivedAt: "2026-11-22",
          reason: "并发退款B",
          accountId: "acct-1",
          idempotencyKey: "refund-race-2",
          confirmationPassword: "valid-password"
        })
      ]);

      const fulfilled = [first, second].filter((item) => item.status === "fulfilled");
      const rejected = [first, second].filter((item): item is PromiseRejectedResult => item.status === "rejected");
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(String(rejected[0]!.reason)).toContain("累计退款不得超过原实付");
      expect(auth.confirmPassword).toHaveBeenCalledTimes(1);
      expect(refunds).toHaveLength(1);
      expect(acquiredOrder.slice(0, 3)).toEqual([
        "SpotProcurementPayment:pay-1",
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

describe("Issue #758 actual-purchase batch security & reconciliation guards", () => {
  it("blocks active super_admin even when holding business roles across write and detail entrypoints", async () => {
    const auth = { confirmPassword: jest.fn() };
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: "batch-1" }]),
      actualPurchaseBatch: {
        findUnique: jest.fn().mockResolvedValue({
          id: "batch-1",
          kind: "spot_material",
          procurementId: "proc-1",
          procurementVersionId: "ver-1",
          projectId: "project-1",
          companyEntityId: null,
          supplierName: "钢材供应商",
          totalAmountCents: 100_000n,
          effectiveTotalAmountCents: 100_000n,
          costVersion: 1,
          status: "cost_confirmed",
          note: null,
          createdByUserId: "dual-user",
          costConfirmedAt: null,
          costConfirmedByUserId: null,
          costFactId: "fact-1",
          createdAt: new Date("2026-12-01T00:00:00Z"),
          updatedAt: new Date("2026-12-01T00:00:00Z")
        })
      },
      actualPurchaseBatchCorrection: {
        findUnique: jest.fn(),
        findFirst: jest.fn()
      },
      user: { findUnique: jest.fn().mockResolvedValue({ id: "dual-user", isActive: true }) },
      userPosition: {
        findMany: jest.fn().mockImplementation(async ({ where }: { where: { projectId: string | null } }) =>
          where.projectId === null
            ? [{ positionId: "pos-sa" }, { positionId: "pos-fd" }]
            : []
        )
      },
      position: {
        findMany: jest.fn().mockResolvedValue([
          { id: "pos-sa", key: "super_admin" },
          { id: "pos-fd", key: "finance_director" }
        ])
      },
      projectMember: { findMany: jest.fn().mockResolvedValue([{ positionKey: "comprehensive_staff" }]) }
    };
    const prisma = { $transaction: <T>(run: (client: typeof tx) => Promise<T>) => run(tx) };
    const service = new ActualPurchaseBatchService(prisma as never, { record: jest.fn() } as never, {} as never, auth as never);

    await expect(service.detail("dual-user", "batch-1")).rejects.toThrow("无权查看");
    await expect(
      service.requestCorrection("dual-user", "batch-1", {
        correctedTotalAmountCents: "90000",
        reason: "越权调减",
        idempotencyKey: "sa-corr-req"
      })
    ).rejects.toThrow("技术管理员账号不得参与实际采购业务操作与审批");
    await expect(
      service.confirmCorrection("dual-user", "batch-1", "corr-1", {
        confirmationKey: "sa-conf-key",
        confirmationPassword: "pw"
      })
    ).rejects.toThrow("技术管理员账号不得参与实际采购业务操作与审批");
    await expect(
      service.recordRefund("dual-user", "batch-1", {
        executionType: "spot_procurement_payment_execution",
        executionId: "exec-1",
        amountCents: "1000",
        receivedAt: "2026-11-22",
        reason: "越权退款",
        accountId: "acct-1",
        idempotencyKey: "sa-refund",
        confirmationPassword: "pw"
      })
    ).rejects.toThrow("技术管理员账号不得参与实际采购业务操作与审批");
    expect(auth.confirmPassword).not.toHaveBeenCalled();
  });

  it("caps upward cost corrections at batch / procurement approved ceiling in both requestCorrection and confirmCorrection", async () => {
    const auth = { confirmPassword: jest.fn() };
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: "batch-1" }]),
      actualPurchaseBatch: {
        findUnique: jest.fn().mockResolvedValue({
          id: "batch-1",
          kind: "spot_material",
          procurementId: "proc-1",
          procurementVersionId: "ver-1",
          projectId: "project-1",
          companyEntityId: null,
          supplierName: "钢材供应商",
          totalAmountCents: 100_000n,
          effectiveTotalAmountCents: 80_000n,
          costVersion: 2,
          status: "cost_confirmed",
          costFactId: "fact-1"
        })
      },
      spotProcurementVersion: {
        findUnique: jest.fn().mockResolvedValue({ totalAmountCents: 95_000n })
      },
      actualPurchaseBatchCorrection: {
        findUnique: jest.fn().mockImplementation(async ({ where }: { where: { id?: string; idempotencyKey?: string } }) =>
          where.id === "corr-1"
            ? {
                id: "corr-1",
                batchId: "batch-1",
                status: "pending_confirm",
                originalTotalAmountCents: 80_000n,
                correctedTotalAmountCents: 96_000n,
                correctionDeltaCents: 16_000n,
                requestedByUserId: "fin-accountant"
              }
            : null
        )
      },
      user: { findUnique: jest.fn().mockResolvedValue({ id: "fd-1", isActive: true }) },
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-fd" }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-fd", key: "finance_director" }]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const prisma = { $transaction: <T>(run: (client: typeof tx) => Promise<T>) => run(tx) };
    const service = new ActualPurchaseBatchService(prisma as never, { record: jest.fn() } as never, {} as never, auth as never);

    await expect(
      service.requestCorrection("fd-1", "batch-1", {
        correctedTotalAmountCents: "95001",
        reason: "尝试超额调增",
        idempotencyKey: "corr-cap-1"
      })
    ).rejects.toThrow("不得超过批次批复确认上限 950.00 元");

    await expect(
      service.confirmCorrection("fd-1", "batch-1", "corr-1", {
        confirmationKey: "corr-cap-confirm-1",
        confirmationPassword: "pw"
      })
    ).rejects.toThrow("不得超过批次批复确认上限 950.00 元");
    expect(auth.confirmPassword).not.toHaveBeenCalled();
  });

  it("enforces password confirmation and self-review flow on confirmCorrection after business checks", async () => {
    const auth = { confirmPassword: jest.fn().mockResolvedValue(undefined) };
    const updateBatch = jest.fn().mockResolvedValue({});
    const updateCorrection = jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
      id: "corr-1",
      status: data.status,
      originalTotalAmountCents: 100_000n,
      correctedTotalAmountCents: 85_000n,
      correctionDeltaCents: -15_000n,
      reason: "结算扣减",
      requestedByUserId: "fd-1",
      confirmedByUserId: data.confirmedByUserId,
      confirmedAt: data.confirmedAt,
      createdAt: new Date("2026-12-01T00:00:00Z")
    }));
    const createApprovalLog = jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
      id: "log-confirm-1",
      ...data
    }));
    const updateApprovalInstances = jest.fn().mockResolvedValue({ count: 1 });
    const tx = {
      $queryRaw: mockSignatureQueryRaw("fd-1", "桂主管"),
      actualPurchaseBatch: {
        findUnique: jest.fn().mockResolvedValue({
          id: "batch-1",
          kind: "spot_material",
          procurementId: "proc-1",
          procurementVersionId: "ver-1",
          projectId: null,
          companyEntityId: "company-1",
          supplierName: "钢材供应商",
          totalAmountCents: 100_000n,
          effectiveTotalAmountCents: 100_000n,
          costVersion: 1,
          status: "cost_confirmed",
          costFactId: null
        }),
        update: updateBatch
      },
      spotProcurementVersion: {
        findUnique: jest.fn().mockResolvedValue({ totalAmountCents: 100_000n })
      },
      actualPurchaseBatchCorrection: {
        findUnique: jest.fn().mockImplementation(async ({ where }: { where: { id?: string; confirmationKey?: string } }) =>
          where.id === "corr-1"
            ? {
                id: "corr-1",
                batchId: "batch-1",
                status: "pending_confirm",
                originalTotalAmountCents: 100_000n,
                correctedTotalAmountCents: 85_000n,
                correctionDeltaCents: -15_000n,
                reason: "结算扣减",
                requestedByUserId: "fd-1",
                createdAt: new Date("2026-12-01T00:00:00Z")
              }
            : null
        ),
        update: updateCorrection
      },
      approvalInstance: {
        findMany: jest.fn().mockResolvedValue([{ id: "round-corr-1" }]),
        updateMany: updateApprovalInstances
      },
      approvalActionLog: {
        create: createApprovalLog
      },
      user: { findUnique: jest.fn().mockResolvedValue({ id: "fd-1", isActive: true, name: "桂主管" }) },
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-fd" }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-fd", key: "finance_director" }]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const prisma = { $transaction: <T>(run: (client: typeof tx) => Promise<T>) => run(tx) };
    const service = new ActualPurchaseBatchService(prisma as never, { record: jest.fn() } as never, {} as never, auth as never);

    // Self-review requires selfReviewReason
    await expect(
      service.confirmCorrection("fd-1", "batch-1", "corr-1", {
        confirmationKey: "ck-self-1",
        confirmationPassword: "pw"
      })
    ).rejects.toThrow("必须填写自审原因");
    expect(auth.confirmPassword).not.toHaveBeenCalled();

    // Non-self-review requires confirmationPassword
    tx.actualPurchaseBatchCorrection.findUnique.mockImplementationOnce(async () => ({
      id: "corr-1",
      batchId: "batch-1",
      status: "pending_confirm",
      originalTotalAmountCents: 100_000n,
      correctedTotalAmountCents: 85_000n,
      correctionDeltaCents: -15_000n,
      reason: "结算扣减",
      requestedByUserId: "other-fin",
      createdAt: new Date("2026-12-01T00:00:00Z")
    }));
    await expect(
      service.confirmCorrection("fd-1", "batch-1", "corr-1", {
        confirmationKey: "ck-other-1"
      })
    ).rejects.toThrow("请填写当前登录密码");

    // Valid self-review with reason + password succeeds
    const confirmed = await service.confirmCorrection("fd-1", "batch-1", "corr-1", {
      confirmationKey: "ck-self-2",
      selfReviewReason: "单人值守确认调减",
      confirmationPassword: "valid-password"
    });
    expect(confirmed.status).toBe("confirmed");
    expect(auth.confirmPassword).toHaveBeenCalledWith("fd-1", "valid-password", tx);
    expect(updateBatch).toHaveBeenCalledWith({
      where: { id: "batch-1" },
      data: expect.objectContaining({ effectiveTotalAmountCents: 85_000n, costVersion: 2 })
    });
    expect(createApprovalLog).toHaveBeenCalledTimes(1);
    const createdLogData = createApprovalLog.mock.calls[0]?.[0]?.data as Record<string, unknown>;
    expect(createdLogData).toMatchObject({
      approvalInstanceId: "round-corr-1",
      action: "approve",
      actorUserId: "fd-1",
      representedUserId: "fd-1",
      approvedRoleKey: "finance_director",
      signatureFileIdSnapshot: "sig-file-1",
      signatureVersionIdSnapshot: "sig-ver-1",
      signatureSha256Snapshot: "a".repeat(64),
      metadata: expect.objectContaining({
        nodeIndex: 0,
        approverName: "桂主管",
        selfReview: true
      })
    });
    const approvedNodes = updateApprovalInstances.mock.calls[0]?.[0]?.data?.frozenNodes;
    expect(
      finalApprovalEvidence("approved", approvedNodes, [
        { id: "log-confirm-1", ...(createdLogData as Record<string, unknown>) } as never
      ])
    ).toHaveLength(1);
    expect(createApprovalLog.mock.invocationCallOrder[0]).toBeLessThan(
      updateApprovalInstances.mock.invocationCallOrder[0]!
    );
  });

  it("blocks confirmCorrection when approver has no handwritten signature configured", async () => {
    const auth = { confirmPassword: jest.fn().mockResolvedValue(undefined) };
    const tx = {
      $queryRaw: mockSignatureQueryRaw("fd-nosig", "无签主管", { hasSignature: false }),
      actualPurchaseBatch: {
        findUnique: jest.fn().mockResolvedValue({
          id: "batch-1",
          kind: "spot_material",
          procurementId: "proc-1",
          procurementVersionId: "ver-1",
          projectId: null,
          companyEntityId: "company-1",
          supplierName: "钢材供应商",
          totalAmountCents: 100_000n,
          effectiveTotalAmountCents: 100_000n,
          costVersion: 1,
          status: "cost_confirmed",
          costFactId: null
        })
      },
      spotProcurementVersion: {
        findUnique: jest.fn().mockResolvedValue({ totalAmountCents: 100_000n })
      },
      actualPurchaseBatchCorrection: {
        findUnique: jest.fn().mockImplementation(async ({ where }: { where: { id?: string; confirmationKey?: string } }) =>
          where.id === "corr-1"
            ? {
                id: "corr-1",
                batchId: "batch-1",
                status: "pending_confirm",
                originalTotalAmountCents: 100_000n,
                correctedTotalAmountCents: 85_000n,
                correctionDeltaCents: -15_000n,
                reason: "结算扣减",
                requestedByUserId: "other-fin",
                createdAt: new Date("2026-12-01T00:00:00Z")
              }
            : null
        )
      },
      user: { findUnique: jest.fn().mockResolvedValue({ id: "fd-nosig", isActive: true, name: "无签主管" }) },
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-fd" }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-fd", key: "finance_director" }]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const prisma = { $transaction: <T>(run: (client: typeof tx) => Promise<T>) => run(tx) };
    const service = new ActualPurchaseBatchService(prisma as never, { record: jest.fn() } as never, {} as never, auth as never);

    await expect(
      service.confirmCorrection("fd-nosig", "batch-1", "corr-1", {
        confirmationKey: "ck-nosig-1",
        confirmationPassword: "valid-password"
      })
    ).rejects.toThrow("审批手写签名未配置");
  });

  it("writes back parent SpotProcurementPayment and ExpenseClaim statuses in recordRefund and validates password after checks", async () => {
    const fundingSpy = jest
      .spyOn(paymentFunding, "appendPaymentFinancialFunding")
      .mockResolvedValue({ accountId: "acct-1", registrationId: "reg-1" });
    try {
      const auth = { confirmPassword: jest.fn().mockResolvedValue(undefined) };
      const updateSpotPayment = jest.fn().mockResolvedValue({});
      const updateExpenseClaim = jest.fn().mockResolvedValue({});

      // Case 1: SpotProcurementPayment partial refund -> partially_paid
      const spotTx = {
        $queryRaw: jest.fn().mockResolvedValue([{ id: "locked" }]),
        actualPurchaseBatch: { findUnique: jest.fn().mockResolvedValue({ id: "batch-1", projectId: "project-1", status: "cost_confirmed" }) },
        user: { findUnique: jest.fn().mockResolvedValue({ id: "finance-1", isActive: true }) },
        userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-fin" }]) },
        position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-fin", key: "finance_staff" }]) },
        projectMember: { findMany: jest.fn().mockResolvedValue([]) },
        spotProcurementPaymentExecution: {
          findFirst: jest.fn().mockResolvedValue({ id: "exec-spot", paymentId: "pay-1", amountCents: 100_000n, paidAt: new Date("2026-11-20T00:00:00Z") })
        },
        spotProcurementPayment: {
          findUnique: jest.fn().mockResolvedValue({
            id: "pay-1",
            actualPurchaseBatchId: "batch-1",
            status: "paid",
            companyPaymentAmountCents: 100_000n,
            canceledCompanyPaymentAmountCents: 0n,
            paidAmountCents: 100_000n,
            supplierBalanceAmountCents: 0n,
            canceledSupplierBalanceAmountCents: 0n,
            executedSupplierBalanceAmountCents: 0n
          }),
          update: updateSpotPayment
        },
        paymentExecutionRefund: {
          findUnique: jest.fn().mockResolvedValue(null),
          aggregate: jest.fn().mockResolvedValue({ _sum: { amountCents: 0n } }),
          create: jest.fn().mockResolvedValue({ id: "refund-1" })
        }
      };
      const spotService = new ActualPurchaseBatchService(
        { $transaction: <T>(run: (client: typeof spotTx) => Promise<T>) => run(spotTx) } as never,
        { record: jest.fn() } as never,
        {} as never,
        auth as never
      );

      // Missing password AFTER business checks
      await expect(
        spotService.recordRefund("finance-1", "batch-1", {
          executionType: "spot_procurement_payment_execution",
          executionId: "exec-spot",
          amountCents: "40000",
          receivedAt: "2026-11-22",
          reason: "退回多付款",
          accountId: "acct-1",
          idempotencyKey: "refund-spot-no-pw"
        })
      ).rejects.toThrow("请填写当前登录密码");

      // Re-prime aggregate mocks for valid call
      spotTx.paymentExecutionRefund.aggregate
        .mockResolvedValueOnce({ _sum: { amountCents: 0n } })
        .mockResolvedValueOnce({ _sum: { amountCents: 40_000n } });
      await spotService.recordRefund("finance-1", "batch-1", {
        executionType: "spot_procurement_payment_execution",
        executionId: "exec-spot",
        amountCents: "40000",
        receivedAt: "2026-11-22",
        reason: "退回多付款",
        accountId: "acct-1",
        idempotencyKey: "refund-spot-ok",
        confirmationPassword: "valid-password"
      });
      expect(auth.confirmPassword).toHaveBeenCalledWith("finance-1", "valid-password", spotTx);
      expect(updateSpotPayment).toHaveBeenCalledWith({
        where: { id: "pay-1" },
        data: { status: "partially_paid" }
      });

      // Case 2: ExpenseClaim full refund -> approved_pending_payment
      const claimTx = {
        $queryRaw: jest.fn().mockResolvedValue([{ id: "locked" }]),
        actualPurchaseBatch: { findUnique: jest.fn().mockResolvedValue({ id: "batch-1", projectId: "project-1", status: "cost_confirmed" }) },
        user: { findUnique: jest.fn().mockResolvedValue({ id: "finance-1", isActive: true }) },
        userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-fin" }]) },
        position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-fin", key: "finance_staff" }]) },
        projectMember: { findMany: jest.fn().mockResolvedValue([]) },
        expenseClaimPaymentExecution: {
          findFirst: jest.fn().mockResolvedValue({ id: "exec-claim", expenseClaimId: "claim-1", amountCents: 50_000n, paidAt: new Date("2026-11-20T00:00:00Z") })
        },
        expenseClaim: {
          findUnique: jest.fn().mockResolvedValue({
            id: "claim-1",
            actualPurchaseBatchId: "batch-1",
            status: "paid",
            companyPayableAmountCents: 50_000n,
            requestedAmountCents: 50_000n,
            fundedAmountCents: 50_000n
          }),
          update: updateExpenseClaim
        },
        paymentExecutionRefund: {
          findUnique: jest.fn().mockResolvedValue(null),
          aggregate: jest.fn()
            .mockResolvedValueOnce({ _sum: { amountCents: 0n } })
            .mockResolvedValueOnce({ _sum: { amountCents: 50_000n } }),
          create: jest.fn().mockResolvedValue({ id: "refund-2" })
        }
      };
      const claimService = new ActualPurchaseBatchService(
        { $transaction: <T>(run: (client: typeof claimTx) => Promise<T>) => run(claimTx) } as never,
        { record: jest.fn() } as never,
        {} as never,
        auth as never
      );
      await claimService.recordRefund("finance-1", "batch-1", {
        executionType: "expense_claim_payment_execution",
        executionId: "exec-claim",
        amountCents: "50000",
        receivedAt: "2026-11-22",
        reason: "全额退回垫付款",
        accountId: "acct-1",
        idempotencyKey: "refund-claim-ok",
        confirmationPassword: "valid-password"
      });
      expect(updateExpenseClaim).toHaveBeenCalledWith({
        where: { id: "claim-1" },
        data: { status: "approved_pending_payment" }
      });
    } finally {
      fundingSpy.mockRestore();
    }
  });

  it("enforces Parent -> ActualPurchaseBatch -> Execution lock order for both spot and claim channels and excludes voided execution refunds from parent status recomputation", async () => {
    const fundingSpy = jest
      .spyOn(paymentFunding, "appendPaymentFinancialFunding")
      .mockResolvedValue({ accountId: "acct-1", registrationId: "reg-1" });
    const sqlText = (query: unknown): string => {
      if (query && typeof query === "object" && "strings" in query) {
        return ((query as { strings: readonly string[] }).strings ?? []).join(" ");
      }
      return String(query ?? "");
    };
    try {
      const auth = { confirmPassword: jest.fn().mockResolvedValue(undefined) };

      // 1) Spot execution: SpotProcurementPayment FOR UPDATE -> ActualPurchaseBatch FOR UPDATE -> SpotProcurementPaymentExecution FOR UPDATE
      //    PLUS: voided sibling execution has a 60,000 refund that MUST be ignored when voidedAt: null is filtered!
      const spotLockQueries: string[] = [];
      const spotExecutionRows = [
        { id: "exec-voided", paymentId: "pay-1", voidedAt: new Date("2026-11-21T00:00:00Z") },
        { id: "exec-active", paymentId: "pay-1", voidedAt: null as Date | null }
      ];
      const refundRows: Array<{ executionId: string; amountCents: bigint }> = [
        { executionId: "exec-voided", amountCents: 60_000n }
      ];
      const updateSpotPayment = jest.fn().mockResolvedValue({});
      const spotTx = {
        $queryRaw: jest.fn(async (query: unknown) => {
          spotLockQueries.push(sqlText(query).trim());
          return [{ id: "locked" }];
        }),
        actualPurchaseBatch: { findUnique: jest.fn().mockResolvedValue({ id: "batch-1", projectId: "project-1", status: "cost_confirmed" }) },
        user: { findUnique: jest.fn().mockResolvedValue({ id: "finance-1", isActive: true }) },
        userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-fin" }]) },
        position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-fin", key: "finance_staff" }]) },
        projectMember: { findMany: jest.fn().mockResolvedValue([]) },
        spotProcurementPaymentExecution: {
          findFirst: jest.fn().mockResolvedValue({ id: "exec-active", paymentId: "pay-1", amountCents: 100_000n, paidAt: new Date("2026-11-20T00:00:00Z") })
        },
        spotProcurementPayment: {
          findUnique: jest.fn().mockResolvedValue({
            id: "pay-1",
            actualPurchaseBatchId: "batch-1",
            status: "paid",
            companyPaymentAmountCents: 100_000n,
            canceledCompanyPaymentAmountCents: 0n,
            paidAmountCents: 100_000n,
            supplierBalanceAmountCents: 0n,
            canceledSupplierBalanceAmountCents: 0n,
            executedSupplierBalanceAmountCents: 0n
          }),
          update: updateSpotPayment
        },
        paymentExecutionRefund: {
          findUnique: jest.fn().mockResolvedValue(null),
          aggregate: jest.fn(async ({ where }: {
            where: {
              spotProcurementPaymentExecutionId?: string;
              spotExecution?: { paymentId?: string; voidedAt?: Date | null };
            };
          }) => {
            if (where.spotProcurementPaymentExecutionId) {
              const sum = refundRows
                .filter((row) => row.executionId === where.spotProcurementPaymentExecutionId)
                .reduce((acc, row) => acc + row.amountCents, 0n);
              return { _sum: { amountCents: sum } };
            }
            const matchingExecutionIds = new Set(
              spotExecutionRows
                .filter((exec) =>
                  exec.paymentId === where.spotExecution?.paymentId &&
                  (!("voidedAt" in (where.spotExecution ?? {})) || exec.voidedAt === where.spotExecution?.voidedAt)
                )
                .map((exec) => exec.id)
            );
            const sum = refundRows
              .filter((row) => matchingExecutionIds.has(row.executionId))
              .reduce((acc, row) => acc + row.amountCents, 0n);
            return { _sum: { amountCents: sum } };
          }),
          create: jest.fn(async ({ data }: { data: { id: string; spotProcurementPaymentExecutionId?: string; amountCents: bigint } }) => {
            if (data.spotProcurementPaymentExecutionId) {
              refundRows.push({ executionId: data.spotProcurementPaymentExecutionId, amountCents: data.amountCents });
            }
            return { id: data.id };
          })
        }
      };
      const spotService = new ActualPurchaseBatchService(
        { $transaction: <T>(run: (client: typeof spotTx) => Promise<T>) => run(spotTx) } as never,
        { record: jest.fn() } as never,
        {} as never,
        auth as never
      );
      await spotService.recordRefund("finance-1", "batch-1", {
        executionType: "spot_procurement_payment_execution",
        executionId: "exec-active",
        amountCents: "40000",
        receivedAt: "2026-11-22",
        reason: "校验锁序与过滤作废实付退款",
        accountId: "acct-1",
        idempotencyKey: "refund-lock-order-spot",
        confirmationPassword: "valid-password"
      });
      expect(spotLockQueries.slice(0, 3)).toEqual([
        expect.stringContaining('FROM "SpotProcurementPayment"'),
        expect.stringContaining('FROM "ActualPurchaseBatch"'),
        expect.stringContaining('FROM "SpotProcurementPaymentExecution"')
      ]);
      expect(spotLockQueries[0]).toContain("FOR UPDATE");
      expect(spotLockQueries[1]).toContain("FOR UPDATE");
      expect(spotLockQueries[2]).toContain("FOR UPDATE");
      // Voided sibling refund (60,000) is excluded, so netPaid = 100,000 - 40,000 = 60,000 -> partially_paid (NOT approved_pending_payment)
      expect(spotTx.paymentExecutionRefund.aggregate).toHaveBeenCalledWith({
        where: {
          executionType: "spot_procurement_payment_execution",
          spotExecution: { paymentId: "pay-1", voidedAt: null }
        },
        _sum: { amountCents: true }
      });
      expect(updateSpotPayment).toHaveBeenCalledWith({
        where: { id: "pay-1" },
        data: { status: "partially_paid" }
      });

      // 2) Claim execution: ExpenseClaim FOR UPDATE -> ActualPurchaseBatch FOR UPDATE -> ExpenseClaimPaymentExecution FOR UPDATE
      const claimLockQueries: string[] = [];
      const claimTx = {
        $queryRaw: jest.fn(async (query: unknown) => {
          claimLockQueries.push(sqlText(query).trim());
          return [{ id: "locked" }];
        }),
        actualPurchaseBatch: { findUnique: jest.fn().mockResolvedValue({ id: "batch-1", projectId: "project-1", status: "cost_confirmed" }) },
        user: { findUnique: jest.fn().mockResolvedValue({ id: "finance-1", isActive: true }) },
        userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-fin" }]) },
        position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-fin", key: "finance_staff" }]) },
        projectMember: { findMany: jest.fn().mockResolvedValue([]) },
        expenseClaimPaymentExecution: {
          findFirst: jest.fn().mockResolvedValue({ id: "exec-claim", expenseClaimId: "claim-1", amountCents: 50_000n, paidAt: new Date("2026-11-20T00:00:00Z") })
        },
        expenseClaim: {
          findUnique: jest.fn().mockResolvedValue({
            id: "claim-1",
            actualPurchaseBatchId: "batch-1",
            status: "paid",
            companyPayableAmountCents: 50_000n,
            requestedAmountCents: 50_000n,
            fundedAmountCents: 50_000n
          }),
          update: jest.fn().mockResolvedValue({})
        },
        paymentExecutionRefund: {
          findUnique: jest.fn().mockResolvedValue(null),
          aggregate: jest.fn().mockResolvedValue({ _sum: { amountCents: 20_000n } }),
          create: jest.fn().mockResolvedValue({ id: "refund-claim-lock" })
        }
      };
      // Pre-check aggregate should return 0n, post-create aggregate returns 20_000n
      claimTx.paymentExecutionRefund.aggregate
        .mockResolvedValueOnce({ _sum: { amountCents: 0n } })
        .mockResolvedValueOnce({ _sum: { amountCents: 20_000n } });
      const claimService = new ActualPurchaseBatchService(
        { $transaction: <T>(run: (client: typeof claimTx) => Promise<T>) => run(claimTx) } as never,
        { record: jest.fn() } as never,
        {} as never,
        auth as never
      );
      await claimService.recordRefund("finance-1", "batch-1", {
        executionType: "expense_claim_payment_execution",
        executionId: "exec-claim",
        amountCents: "20000",
        receivedAt: "2026-11-22",
        reason: "校验报销退款锁序",
        accountId: "acct-1",
        idempotencyKey: "refund-lock-order-claim",
        confirmationPassword: "valid-password"
      });
      expect(claimLockQueries.slice(0, 3)).toEqual([
        expect.stringContaining('FROM "ExpenseClaim"'),
        expect.stringContaining('FROM "ActualPurchaseBatch"'),
        expect.stringContaining('FROM "ExpenseClaimPaymentExecution"')
      ]);
      expect(claimLockQueries[0]).toContain("FOR UPDATE");
      expect(claimLockQueries[1]).toContain("FOR UPDATE");
      expect(claimLockQueries[2]).toContain("FOR UPDATE");
    } finally {
      fundingSpy.mockRestore();
    }
  });

  it("uses generalContractorCompanyEntityId as participating_company for spot_material batch cost confirm and correction on self_operated projects", async () => {
    const ledger = {
      appendConfirmedSourceInTransaction: jest.fn().mockResolvedValue({ id: "fact-batch-1" })
    };
    const audit = { record: jest.fn() };
    const auth = { confirmPassword: jest.fn().mockResolvedValue(undefined) };
    const batchRow = {
      id: "batch-self-1",
      kind: "spot_material",
      procurementId: "proc-1",
      procurementVersionId: "proc-v1",
      projectId: "project-self-1",
      companyEntityId: null,
      supplierName: "钢材供应商",
      totalAmountCents: 100_000n,
      effectiveTotalAmountCents: 100_000n,
      costVersion: 0,
      costFactId: null as string | null,
      status: "recorded"
    };
    const tx = {
      $queryRaw: mockSignatureQueryRaw("director-1", "王财务主管"),
      spotProcurementPayment: {
        findUnique: jest.fn().mockResolvedValue({ actualPurchaseBatchId: "batch-self-1" })
      },
      actualPurchaseBatch: {
        findUnique: jest.fn().mockImplementation(async () => ({ ...batchRow })),
        update: jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
          Object.assign(batchRow, data);
          return batchRow;
        })
      },
      project: {
        findUnique: jest.fn().mockResolvedValue({
          id: "project-self-1",
          isActive: true,
          operatingLedgerEffectiveDate: new Date("2026-08-01T00:00:00.000Z"),
          contractingMode: "self_operated",
          generalContractorCompanyEntityId: "company-gc-1"
        })
      },
      projectAffiliateAssignment: {
        findFirst: jest.fn().mockResolvedValue({
          id: "anchor-self-1",
          businessPartyVersionId: "company-gc-v1",
          affiliateNameSnapshot: "我方总包公司",
          affiliateCreditCodeSnapshot: "91310000GC"
        })
      },
      spotProcurementVersion: {
        findUnique: jest.fn().mockResolvedValue({ totalAmountCents: 200_000n })
      },
      user: { findUnique: jest.fn().mockResolvedValue({ id: "director-1", isActive: true }) },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([{ positionKey: "finance_director" }]) },
      actualPurchaseBatchCorrection: {
        findUnique: jest.fn().mockImplementation(async ({ where }: { where: Record<string, unknown> }) =>
          where.id === "corr-1"
            ? {
                id: "corr-1",
                batchId: "batch-self-1",
                status: "pending_confirm",
                originalTotalAmountCents: 100_000n,
                correctedTotalAmountCents: 80_000n,
                correctionDeltaCents: -20_000n,
                requestedByUserId: "finance-staff-1",
                confirmationKey: null
              }
            : null
        ),
        update: jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
          id: "corr-1",
          batchId: "batch-self-1",
          status: "confirmed",
          originalTotalAmountCents: 100_000n,
          correctedTotalAmountCents: 80_000n,
          correctionDeltaCents: -20_000n,
          reason: "补差",
          requestedByUserId: "finance-staff-1",
          confirmedByUserId: "director-1",
          confirmedAt: new Date("2026-09-02T00:00:00.000Z"),
          createdAt: new Date("2026-09-01T00:00:00.000Z"),
          updatedAt: new Date("2026-09-02T00:00:00.000Z"),
          ...data
        }))
      },
      approvalInstance: {
        findMany: jest.fn().mockResolvedValue([{ id: "round-self-corr-1" }]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      approvalActionLog: {
        create: jest.fn().mockResolvedValue({ id: "log-self-corr-1" })
      }
    };
    const prisma = { $transaction: <T>(run: (client: typeof tx) => Promise<T>) => run(tx) };
    const service = new ActualPurchaseBatchService(prisma as never, audit as never, ledger as never, auth as never);

    await service.confirmCostForSpotPaymentInTransaction(
      tx as never,
      "pay-1",
      "director-1",
      new Date("2026-09-01T00:00:00.000Z")
    );
    expect(ledger.appendConfirmedSourceInTransaction).toHaveBeenNthCalledWith(
      1,
      tx,
      expect.objectContaining({
        subjects: { costBearingCompany: { kind: "participating_company", id: "company-gc-1" } },
        impacts: [
          expect.objectContaining({
            impactKind: "confirmed_cost",
            subject: { kind: "participating_company", id: "company-gc-1" }
          })
        ]
      }),
      "director-1",
      "original"
    );

    await service.confirmCorrection("director-1", "batch-self-1", "corr-1", {
      confirmationKey: "confirm-corr-self-1",
      confirmationPassword: "valid-password"
    });
    expect(ledger.appendConfirmedSourceInTransaction).toHaveBeenNthCalledWith(
      2,
      tx,
      expect.objectContaining({
        subjects: { costBearingCompany: { kind: "participating_company", id: "company-gc-1" } },
        impacts: [
          expect.objectContaining({
            impactKind: "confirmed_cost",
            subject: { kind: "participating_company", id: "company-gc-1" }
          })
        ]
      }),
      "director-1",
      "correction"
    );
  });

  it("rejects recordRefund on offset_completed ExpenseClaim and derives status against companyPayableAmountCents for partial loan-offset / zero-payable claims", async () => {
    const fundingSpy = jest
      .spyOn(paymentFunding, "appendPaymentFinancialFunding")
      .mockResolvedValue({ accountId: "acct-1", registrationId: "reg-1" });
    try {
      const auth = { confirmPassword: jest.fn().mockResolvedValue(undefined) };

      const makeClaimRefundTx = (claimOverrides: {
        status: string;
        requestedAmountCents: bigint;
        companyPayableAmountCents: bigint;
        fundedAmountCents: bigint;
      }, executionAmountCents: bigint, refundAfterCents: bigint) => {
        const updateExpenseClaim = jest.fn().mockResolvedValue({});
        const createRefund = jest.fn().mockResolvedValue({ id: "refund-claim-1" });
        const tx = {
          $queryRaw: jest.fn().mockResolvedValue([{ id: "locked" }]),
          actualPurchaseBatch: {
            findUnique: jest.fn().mockResolvedValue({ id: "batch-1", projectId: "project-1", status: "cost_confirmed" })
          },
          user: { findUnique: jest.fn().mockResolvedValue({ id: "finance-1", isActive: true }) },
          userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-fin" }]) },
          position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-fin", key: "finance_staff" }]) },
          projectMember: { findMany: jest.fn().mockResolvedValue([]) },
          expenseClaimPaymentExecution: {
            findFirst: jest.fn().mockResolvedValue({
              id: "exec-claim",
              expenseClaimId: "claim-1",
              amountCents: executionAmountCents,
              paidAt: new Date("2026-11-20T00:00:00Z"),
              status: "confirmed"
            })
          },
          expenseClaim: {
            findUnique: jest.fn().mockResolvedValue({
              id: "claim-1",
              actualPurchaseBatchId: "batch-1",
              ...claimOverrides
            }),
            update: updateExpenseClaim
          },
          paymentExecutionRefund: {
            findUnique: jest.fn().mockResolvedValue(null),
            aggregate: jest.fn()
              .mockResolvedValueOnce({ _sum: { amountCents: 0n } })
              .mockResolvedValueOnce({ _sum: { amountCents: refundAfterCents } }),
            create: createRefund
          }
        };
        const service = new ActualPurchaseBatchService(
          { $transaction: <T>(run: (client: typeof tx) => Promise<T>) => run(tx) } as never,
          { record: jest.fn() } as never,
          {} as never,
          auth as never
        );
        return { service, updateExpenseClaim, createRefund };
      };

      // 1) offset_completed claim MUST be rejected and never corrupted into approved_pending_payment
      const offsetFixture = makeClaimRefundTx(
        { status: "offset_completed", requestedAmountCents: 100_000n, companyPayableAmountCents: 0n, fundedAmountCents: 0n },
        50_000n,
        50_000n
      );
      await expect(
        offsetFixture.service.recordRefund("finance-1", "batch-1", {
          executionType: "expense_claim_payment_execution",
          executionId: "exec-claim",
          amountCents: "50000",
          receivedAt: "2026-11-22",
          reason: "误尝试对已冲销完成报销登记退款",
          accountId: "acct-1",
          idempotencyKey: "refund-offset-blocked",
          confirmationPassword: "valid-password"
        })
      ).rejects.toThrow("当前费用报销单状态不允许登记实际退款");
      expect(offsetFixture.createRefund).not.toHaveBeenCalled();
      expect(offsetFixture.updateExpenseClaim).not.toHaveBeenCalled();

      // 2) Partial loan-offset claim (requested=100k, loanOffset=40k, companyPayable=60k, funded=60k):
      //    refund 20k -> netPaid=40k < companyPayable=60k -> partially_paid (loan offset stays settled)
      const partialOffsetPartialRefund = makeClaimRefundTx(
        { status: "paid", requestedAmountCents: 100_000n, companyPayableAmountCents: 60_000n, fundedAmountCents: 60_000n },
        60_000n,
        20_000n
      );
      await partialOffsetPartialRefund.service.recordRefund("finance-1", "batch-1", {
        executionType: "expense_claim_payment_execution",
        executionId: "exec-claim",
        amountCents: "20000",
        receivedAt: "2026-11-22",
        reason: "部分退回公司补付",
        accountId: "acct-1",
        idempotencyKey: "refund-partial-offset-20k",
        confirmationPassword: "valid-password"
      });
      expect(partialOffsetPartialRefund.updateExpenseClaim).toHaveBeenCalledWith({
        where: { id: "claim-1" },
        data: { status: "partially_paid" }
      });

      // 3) Partial loan-offset claim full refund of company cash portion (60k) -> approved_pending_payment
      const partialOffsetFullRefund = makeClaimRefundTx(
        { status: "paid", requestedAmountCents: 100_000n, companyPayableAmountCents: 60_000n, fundedAmountCents: 60_000n },
        60_000n,
        60_000n
      );
      await partialOffsetFullRefund.service.recordRefund("finance-1", "batch-1", {
        executionType: "expense_claim_payment_execution",
        executionId: "exec-claim",
        amountCents: "60000",
        receivedAt: "2026-11-22",
        reason: "全额退回公司补付部分",
        accountId: "acct-1",
        idempotencyKey: "refund-partial-offset-60k",
        confirmationPassword: "valid-password"
      });
      expect(partialOffsetFullRefund.updateExpenseClaim).toHaveBeenCalledWith({
        where: { id: "claim-1" },
        data: { status: "approved_pending_payment" }
      });

      // 4) Defense-in-depth: even if a paid claim had companyPayableAmountCents === 0n (anomalous zero-payable execution),
      //    refunding it transitions status to offset_completed (never approved_pending_payment)
      const zeroPayableDefense = makeClaimRefundTx(
        { status: "paid", requestedAmountCents: 50_000n, companyPayableAmountCents: 0n, fundedAmountCents: 50_000n },
        50_000n,
        50_000n
      );
      await zeroPayableDefense.service.recordRefund("finance-1", "batch-1", {
        executionType: "expense_claim_payment_execution",
        executionId: "exec-claim",
        amountCents: "50000",
        receivedAt: "2026-11-22",
        reason: "退回零应付误付",
        accountId: "acct-1",
        idempotencyKey: "refund-zero-payable-defense",
        confirmationPassword: "valid-password"
      });
      expect(zeroPayableDefense.updateExpenseClaim).toHaveBeenCalledWith({
        where: { id: "claim-1" },
        data: { status: "offset_completed" }
      });
    } finally {
      fundingSpy.mockRestore();
    }
  });
});
