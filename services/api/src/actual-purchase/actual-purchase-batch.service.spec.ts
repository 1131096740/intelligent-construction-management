import type { Prisma } from "@prisma/client";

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
