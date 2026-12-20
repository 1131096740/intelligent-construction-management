import { ForbiddenException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { RoleKey } from "@jiangkong/shared-domain";
import { InvoiceLedgerService } from "./invoice-ledger.service";

const ACTORS = {
  handler: "handler-1",
  globalFinanceStaff: "global-finance-staff-1",
  financeDirector: "finance-director-1"
} as const;

type LineSeed = {
  id: string;
  invoiceMode: "invoice" | "no_invoice";
  actualCostCents: bigint;
};

const DEFAULT_LINES: LineSeed[] = [
  {
    id: "procurement-line-13",
    invoiceMode: "invoice",
    actualCostCents: 6_000n
  }
];

function matchesExpected(actual: unknown, expected: unknown) {
  if (expected && typeof expected === "object" && "in" in expected) {
    const values = (expected as { in?: readonly unknown[] }).in;
    return Array.isArray(values) && values.includes(actual);
  }
  return actual === expected;
}

const FILTER_KEYS = [
  "id",
  "projectId",
  "invoiceRecordId",
  "invoiceLineId",
  "impactId",
  "sourceBusinessType",
  "sourceProcurementId",
  "procurementId",
  "procurementVersionId",
  "receiptId",
  "receiptRevisionNo",
  "procurementLineId",
  "paymentId",
  "invalidatedAt",
  "status"
] as const;

function filterRows<T extends object>(
  rows: readonly T[],
  where: Record<string, unknown> | undefined
) {
  if (!where) return [...rows];
  return rows.filter((row) => {
    const values = row as unknown as Record<string, unknown>;
    return FILTER_KEYS.every((key) =>
      where[key] === undefined ? true : matchesExpected(values[key], where[key])
    );
  });
}

function createReadHarness(options?: {
  lines?: LineSeed[];
  payments?: Array<{ id: string; settledCents: bigint }>;
  globalRoles?: Partial<Record<string, RoleKey[]>>;
  activeUsers?: Partial<Record<string, boolean>>;
}) {
  const lineSeeds = options?.lines ?? DEFAULT_LINES;
  const paymentSeeds = options?.payments ?? [{ id: "payment-1", settledCents: 6_000n }];
  const actualCostCents = lineSeeds.reduce((sum, line) => sum + line.actualCostCents, 0n);

  const procurement = {
    id: "procurement-1",
    projectId: "project-1",
    code: "LXCG-2026-0001",
    currentVersionId: "version-1",
    status: "approved_in_progress",
    actualCostCents
  };
  const receipt = {
    id: "receipt-1",
    projectId: procurement.projectId,
    procurementId: procurement.id,
    procurementVersionId: "version-1",
    status: "reviewed",
    currentRevisionNo: 1,
    actualCostCents
  };
  const payments = paymentSeeds.map((payment) => ({
    id: payment.id,
    projectId: procurement.projectId,
    procurementId: procurement.id,
    procurementVersionId: "version-1",
    settledCents: payment.settledCents,
    invalidatedAt: null
  }));

  const invoices: Array<Record<string, unknown>> = [];
  const invoiceLines: Array<Record<string, unknown>> = [];
  const allocations: Array<Record<string, unknown>> = [];
  const clearingAllocations: Array<Record<string, unknown>> = [];
  const noInvoices: Array<Record<string, unknown>> = [];
  const exceptions: Array<Record<string, unknown>> = [];
  const evidenceImpacts: Array<Record<string, unknown>> = [];
  const evidenceResolutions: Array<Record<string, unknown>> = [];

  const globalRoles: Record<string, RoleKey[]> = {
    [ACTORS.globalFinanceStaff]: ["finance_accountant"],
    [ACTORS.financeDirector]: ["finance_director"],
    [ACTORS.handler]: ["material_staff"],
    ...(options?.globalRoles ?? {})
  };
  const activeUsers: Record<string, boolean> = {
    [ACTORS.globalFinanceStaff]: true,
    [ACTORS.financeDirector]: true,
    [ACTORS.handler]: true,
    ...(options?.activeUsers ?? {})
  };

  const prisma = {
    user: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) =>
        where.id in activeUsers ? { id: where.id, isActive: activeUsers[where.id] } : null
      )
    },
    userPosition: {
      findMany: jest.fn(async ({ where }: { where: { userId: string; projectId: null } }) =>
        (globalRoles[where.userId] ?? []).map((key) => ({ positionId: `pos-${key}` }))
      )
    },
    position: {
      findMany: jest.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
        where.id.in.map((id) => ({ id, key: id.replace(/^pos-/, "") }))
      )
    },
    spotProcurement: {
      findMany: jest.fn(async ({ where }: { where?: Record<string, unknown> }) =>
        filterRows([procurement], where)
      ),
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) =>
        where.id === procurement.id ? procurement : null
      )
    },
    spotProcurementReceipt: {
      findMany: jest.fn(async ({ where }: { where?: Record<string, unknown> }) =>
        filterRows([receipt], where)
      ),
      findUnique: jest.fn(async ({ where }: { where: { procurementId?: string; id?: string } }) =>
        where.procurementId === procurement.id || where.id === receipt.id ? receipt : null
      )
    },
    spotProcurementPayment: {
      findMany: jest.fn(async ({ where }: { where?: Record<string, unknown> }) =>
        filterRows(payments, where)
      ),
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) =>
        payments.find((row) => row.id === where.id) ?? null
      )
    },
    invoiceRecord: {
      findMany: jest.fn(async ({ where }: { where?: Record<string, unknown> }) =>
        filterRows(invoices, where).map((inv) => ({
          ...inv,
          lines: invoiceLines.filter((line) => line.invoiceRecordId === inv.id)
        }))
      )
    },
    invoiceLine: {
      findMany: jest.fn(async ({ where }: { where?: Record<string, unknown> }) =>
        filterRows(invoiceLines, where)
      )
    },
    invoiceAllocation: {
      findMany: jest.fn(async ({ where }: { where?: Record<string, unknown> }) =>
        filterRows(allocations, where)
      )
    },
    invoiceClearingAllocation: {
      findMany: jest.fn(async ({ where }: { where?: Record<string, unknown> }) =>
        filterRows(clearingAllocations, where)
      )
    },
    noInvoiceConfirmation: {
      findMany: jest.fn(async ({ where }: { where?: Record<string, unknown> }) =>
        filterRows(noInvoices, where)
      )
    },
    invoiceExceptionConfirmation: {
      findMany: jest.fn(async ({ where }: { where?: Record<string, unknown> }) =>
        filterRows(exceptions, where)
      )
    },
    invoiceEvidenceRepairImpact: {
      findMany: jest.fn(async () => [...evidenceImpacts])
    },
    invoiceEvidenceRepairResolution: {
      findMany: jest.fn(async ({ where }: { where?: Record<string, unknown> }) =>
        filterRows(evidenceResolutions, where)
      )
    }
  };

  return {
    prisma,
    invoices,
    invoiceLines,
    allocations,
    clearingAllocations,
    noInvoices,
    exceptions,
    evidenceImpacts,
    evidenceResolutions,
    service: new InvoiceLedgerService(prisma as never)
  };
}

describe("InvoiceLedgerService retained read models", () => {
  it("computes global invoice capabilities from global finance roles only", async () => {
    const harness = createReadHarness();

    await expect(harness.service.globalInvoiceCapabilities(ACTORS.globalFinanceStaff)).resolves.toEqual({
      create: true,
      correct: false,
      read: true
    });
    await expect(harness.service.globalInvoiceCapabilities(ACTORS.financeDirector)).resolves.toEqual({
      create: true,
      correct: true,
      read: true
    });
    await expect(harness.service.globalInvoiceCapabilities(ACTORS.handler)).resolves.toEqual({
      create: false,
      correct: false,
      read: false
    });
  });

  it("lists global invoices and evidence repair impacts for global finance roles and blocks non-finance roles", async () => {
    const harness = createReadHarness();
    const issueDate = new Date("2026-07-17T00:00:00.000Z");
    harness.invoices.push(
      {
        id: "global-inv-1",
        projectId: null,
        invoiceType: "vat_special",
        identityKind: "tax_invoice",
        invoiceCode: "CODE-1",
        invoiceNumber: "NO-1",
        externalIdentifier: null,
        issueDate,
        sellerName: "供应商甲",
        totalAmountCents: 6_000n,
        direction: "inbound",
        sourceBusinessType: "global_clearing_invoice",
        fileId: "file-1",
        revision: 1,
        taxRateSnapshot: new Prisma.Decimal("13.000000"),
        status: "voided",
        owningCompanyEntityId: "company-1"
      },
      {
        id: "global-inv-2",
        projectId: null,
        invoiceType: "vat_special",
        identityKind: "tax_invoice",
        invoiceCode: "CODE-2",
        invoiceNumber: "NO-2",
        externalIdentifier: null,
        issueDate,
        sellerName: "供应商甲",
        totalAmountCents: 6_000n,
        direction: "inbound",
        sourceBusinessType: "global_clearing_invoice_reissue",
        fileId: "file-2",
        revision: 0,
        taxRateSnapshot: new Prisma.Decimal("13.000000"),
        status: "active",
        owningCompanyEntityId: "company-1"
      }
    );
    harness.clearingAllocations.push({
      id: "clear-alloc-1",
      invoiceRecordId: "global-inv-1",
      amountCents: 6_000n,
      reversesAllocationId: null,
      createdAt: issueDate
    });
    harness.evidenceImpacts.push({
      id: "impact-1",
      invoiceRecordId: "global-inv-1",
      invalidatedAmountCents: 6_000n,
      status: "resolved"
    });
    harness.evidenceResolutions.push({
      id: "res-1",
      impactId: "impact-1",
      replacementInvoiceRecordId: "global-inv-2"
    });

    await expect(harness.service.listGlobalInvoices(ACTORS.handler)).rejects.toBeInstanceOf(
      ForbiddenException
    );
    await expect(
      harness.service.listGlobalInvoiceEvidenceRepairImpacts(ACTORS.handler)
    ).rejects.toBeInstanceOf(ForbiddenException);

    const listed = await harness.service.listGlobalInvoices(ACTORS.globalFinanceStaff);
    expect(listed).toHaveLength(2);
    expect(listed[0]).toMatchObject({
      id: "global-inv-1",
      totalAmountCents: "6000",
      taxRateSnapshot: "13.000000",
      allocations: [{ id: "clear-alloc-1", amountCents: "6000" }]
    });

    const impacts = await harness.service.listGlobalInvoiceEvidenceRepairImpacts(
      ACTORS.financeDirector
    );
    expect(impacts).toHaveLength(1);
    expect(impacts[0]).toMatchObject({
      id: "impact-1",
      invalidatedAmountCents: "6000",
      invalidatedInvoice: { id: "global-inv-1", totalAmountCents: "6000" },
      resolution: {
        id: "res-1",
        replacementInvoice: { id: "global-inv-2", totalAmountCents: "6000" }
      }
    });
  });

  it("exposes procurement and payment details with allocations and review history", async () => {
    const harness = createReadHarness({
      lines: [
        { id: "procurement-line-13", invoiceMode: "invoice", actualCostCents: 3_000n },
        { id: "procurement-line-no-invoice", invoiceMode: "no_invoice", actualCostCents: 3_000n }
      ],
      payments: [{ id: "payment-1", settledCents: 6_000n }]
    });
    const issueDate = new Date("2026-07-17T00:00:00.000Z");
    harness.invoices.push({
      id: "inv-1",
      projectId: "project-1",
      sourceBusinessType: "spot_procurement",
      sourceProcurementId: "procurement-1",
      invoiceType: "vat_special",
      invoiceCode: "INV-CODE-1",
      invoiceNumber: "INV-NO-1",
      externalIdentifier: null,
      issueDate,
      sellerName: "供应商甲",
      buyerName: "建设单位乙",
      totalAmountCents: 3_000n,
      allocatableAmountCents: 3_000n,
      allocatedAmountCents: 3_000n,
      status: "active",
      fileId: "invoice-file-1",
      uploadedByUserId: ACTORS.handler,
      createdAt: issueDate
    });
    harness.invoiceLines.push({
      id: "inv-line-1",
      invoiceRecordId: "inv-1",
      lineNo: 1,
      description: "水泥",
      vatRateOptionId: "vat-13",
      vatRateValueSnapshot: new Prisma.Decimal("13"),
      vatRateLabelSnapshot: "13%",
      taxInclusiveAmountCents: 3_000n,
      allocatedAmountCents: 3_000n
    });
    harness.allocations.push({
      id: "alloc-1",
      projectId: "project-1",
      invoiceLineId: "inv-line-1",
      receiptId: "receipt-1",
      receiptRevisionNo: 1,
      procurementId: "procurement-1",
      procurementVersionId: "version-1",
      procurementLineId: "procurement-line-13",
      paymentId: "payment-1",
      amountCents: 3_000n,
      createdByUserId: ACTORS.handler,
      invalidatedAt: null,
      invalidatedByUserId: null,
      invalidationReason: null,
      createdAt: issueDate
    });
    harness.noInvoices.push({
      id: "no-inv-1",
      projectId: "project-1",
      receiptId: "receipt-1",
      receiptRevisionNo: 1,
      procurementId: "procurement-1",
      procurementVersionId: "version-1",
      procurementLineId: "procurement-line-no-invoice",
      paymentId: "payment-1",
      amountCents: 3_000n,
      reason: "商家按冻结条件不开具发票",
      proofFileId: "proof-file-1",
      status: "confirmed",
      submittedByUserId: ACTORS.handler,
      submittedAt: issueDate,
      reviewedByUserId: ACTORS.financeDirector,
      reviewedAt: issueDate,
      reviewComment: "另一名财务主管复核通过",
      reversedAt: null,
      reversedByUserId: null,
      reversalReason: null
    });

    const procurementDetail = await harness.service.detailForProcurement("procurement-1");
    const paymentDetail = await harness.service.detailForPayment("payment-1");

    expect(procurementDetail).toMatchObject({
      available: true,
      invoices: [
        {
          id: "inv-1",
          fileId: "invoice-file-1",
          lines: [
            {
              id: "inv-line-1",
              activeAllocatedAmountCents: "3000",
              remainingAmountCents: "0"
            }
          ]
        }
      ],
      allocations: [{ id: "alloc-1", status: "active", paymentId: "payment-1" }],
      noInvoiceConfirmations: [
        {
          id: "no-inv-1",
          status: "confirmed",
          review: {
            reviewedByUserId: ACTORS.financeDirector,
            comment: "另一名财务主管复核通过"
          }
        }
      ]
    });
    expect(paymentDetail).toMatchObject({
      paymentId: "payment-1",
      paymentCurrent: true,
      allocations: [{ id: "alloc-1" }],
      noInvoiceConfirmations: [{ id: "no-inv-1" }]
    });
  });

  it("keeps payment attribution descriptive and fails closed on cross-procurement or stale coordinates", async () => {
    const harness = createReadHarness();
    harness.allocations.push({
      id: "alloc-live",
      projectId: "project-1",
      invoiceLineId: "inv-line-1",
      receiptId: "receipt-1",
      receiptRevisionNo: 1,
      procurementId: "procurement-1",
      procurementVersionId: "version-1",
      procurementLineId: "procurement-line-13",
      paymentId: "payment-1",
      amountCents: 6_000n,
      createdByUserId: ACTORS.handler,
      invalidatedAt: null,
      invalidatedByUserId: null,
      invalidationReason: null
    });

    const procurementCoverage = await harness.service.coverageForProcurementIds(["procurement-1"]);
    const paymentCoverage = await harness.service.coverageForPaymentIds(["payment-1"]);
    expect(procurementCoverage.get("procurement-1")).toEqual({
      available: true,
      status: "fully_covered",
      label: "票据已全额覆盖",
      actualCostCents: "6000",
      normalInvoiceCents: "6000",
      confirmedNoInvoiceCents: "0",
      confirmedExceptionCents: "0",
      effectiveCoveredCents: "6000",
      remainingCents: "0",
      pendingCount: 0
    });
    expect(paymentCoverage.get("payment-1")).toMatchObject({
      effectiveCoveredCents: "6000",
      remainingCents: "0",
      paymentAttribution: {
        normalInvoiceCents: "6000",
        attributedCents: "6000",
        countsTowardProcurementCoverageAgain: false
      }
    });

    const crossHarness = createReadHarness();
    crossHarness.allocations.push({
      id: "allocation-cross-procurement",
      projectId: "project-1",
      invoiceLineId: "invoice-line-cross",
      receiptId: "receipt-other",
      receiptRevisionNo: 1,
      procurementId: "procurement-other",
      procurementVersionId: "version-other",
      procurementLineId: "line-other",
      paymentId: "payment-1",
      amountCents: 1_000n,
      createdByUserId: ACTORS.handler,
      invalidatedAt: null,
      invalidatedByUserId: null,
      invalidationReason: null
    });
    const crossResult = await crossHarness.service.coverageForPaymentIds(["payment-1"]);
    expect(crossResult.get("payment-1")).toMatchObject({
      status: "inconsistent",
      label: "付款票据归属坐标异常，需核对",
      paymentAttribution: {
        normalInvoiceCents: "0",
        attributedCents: "0",
        inconsistent: true,
        countsTowardProcurementCoverageAgain: false
      }
    });
  });

  it("aggregates effective coverage while counting pending confirmations and flagging stale coordinates", async () => {
    const harness = createReadHarness({
      lines: [
        { id: "procurement-line-13", invoiceMode: "invoice", actualCostCents: 2_000n },
        { id: "procurement-line-no-invoice", invoiceMode: "no_invoice", actualCostCents: 2_000n },
        { id: "procurement-line-exception", invoiceMode: "invoice", actualCostCents: 2_000n },
        { id: "procurement-line-pending", invoiceMode: "no_invoice", actualCostCents: 1_000n }
      ],
      payments: [{ id: "payment-1", settledCents: 7_000n }]
    });
    const coordinates = {
      projectId: "project-1",
      receiptId: "receipt-1",
      receiptRevisionNo: 1,
      procurementId: "procurement-1",
      procurementVersionId: "version-1"
    };
    harness.allocations.push({
      id: "allocation-read-1",
      ...coordinates,
      invoiceLineId: "invoice-line-read-1",
      procurementLineId: "procurement-line-13",
      paymentId: null,
      amountCents: 2_000n,
      createdByUserId: ACTORS.handler,
      invalidatedAt: null,
      invalidatedByUserId: null,
      invalidationReason: null
    });
    const base = {
      ...coordinates,
      paymentId: null,
      reason: "证明原因",
      submittedByUserId: ACTORS.handler,
      submittedAt: new Date("2026-07-17T08:00:00.000Z"),
      reviewedByUserId: ACTORS.financeDirector,
      reviewedAt: new Date("2026-07-17T09:00:00.000Z"),
      reviewComment: "确认",
      reversedAt: null,
      reversedByUserId: null,
      reversalReason: null
    };
    harness.noInvoices.push(
      {
        id: "no-invoice-read-confirmed",
        ...base,
        procurementLineId: "procurement-line-no-invoice",
        amountCents: 2_000n,
        proofFileId: "proof-file-confirmed",
        status: "confirmed"
      },
      {
        id: "no-invoice-read-pending",
        ...base,
        procurementLineId: "procurement-line-pending",
        amountCents: 1_000n,
        proofFileId: "proof-file-pending",
        status: "pending_review",
        reviewedByUserId: null,
        reviewedAt: null,
        reviewComment: null
      }
    );
    harness.exceptions.push({
      id: "exception-read-confirmed",
      ...base,
      procurementLineId: "procurement-line-exception",
      amountCents: 2_000n,
      proofFileId: "proof-file-exception",
      status: "confirmed"
    });

    const result = await harness.service.coverageForProcurementIds(["procurement-1"]);
    expect(result.get("procurement-1")).toEqual({
      available: true,
      status: "pending_review",
      label: "1 项票据待复核",
      actualCostCents: "7000",
      normalInvoiceCents: "2000",
      confirmedNoInvoiceCents: "2000",
      confirmedExceptionCents: "2000",
      effectiveCoveredCents: "6000",
      remainingCents: "1000",
      pendingCount: 1
    });

    const staleHarness = createReadHarness();
    staleHarness.allocations.push({
      id: "allocation-stale",
      ...coordinates,
      receiptRevisionNo: 0,
      invoiceLineId: "invoice-line-stale",
      procurementLineId: "procurement-line-13",
      paymentId: null,
      amountCents: 1_000n,
      createdByUserId: ACTORS.handler,
      invalidatedAt: null,
      invalidatedByUserId: null,
      invalidationReason: null
    });
    const staleResult = await staleHarness.service.coverageForProcurementIds(["procurement-1"]);
    expect(staleResult.get("procurement-1")).toMatchObject({
      available: true,
      status: "inconsistent",
      normalInvoiceCents: "0",
      effectiveCoveredCents: "0"
    });
  });
});
