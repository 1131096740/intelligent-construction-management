import { Prisma } from "@prisma/client";
import type { PrismaService } from "../database/prisma.service";
import { formatMoneyCentsAsYuan } from "../money/decimal-money";
import {
  CURRENT_CONFIRMATION_STATUSES,
  dateOnlyText,
  INVOICE_RECORD_SOURCE_BUSINESS_TYPE,
  isoText,
  sumBigInt
} from "./invoice-ledger-common";

function sumRowsByKey<T extends { amountCents: bigint }>(
  rows: readonly T[],
  keyOf: (row: T) => string
) {
  const result = new Map<string, bigint>();
  for (const row of rows) {
    const key = keyOf(row);
    result.set(key, (result.get(key) ?? 0n) + row.amountCents);
  }
  return result;
}

function ticketLedgerDetailUnavailable() {
  return {
    available: false as const,
    currentCoordinates: null,
    invoices: [],
    allocations: [],
    noInvoiceConfirmations: [],
    invoiceExceptions: []
  };
}

function coverageReadModel(input: {
  available: boolean;
  actualCostCents: bigint;
  normalInvoiceCents: bigint;
  confirmedNoInvoiceCents: bigint;
  confirmedExceptionCents: bigint;
  pendingCount: number;
  inconsistent?: boolean;
}) {
  const effectiveCoveredCents =
    input.normalInvoiceCents +
    input.confirmedNoInvoiceCents +
    input.confirmedExceptionCents;
  const remainingCents =
    input.actualCostCents > effectiveCoveredCents
      ? input.actualCostCents - effectiveCoveredCents
      : 0n;
  const status = input.inconsistent
    ? "inconsistent"
    : !input.available
    ? "not_ready"
    : input.pendingCount > 0
      ? "pending_review"
      : remainingCents === 0n
        ? "fully_covered"
        : "partially_covered";
  const label =
    status === "inconsistent"
      ? "关联单据与金额异常，需核对"
      : status === "not_ready"
      ? "收货复核后核对票据"
      : status === "pending_review"
        ? `${input.pendingCount} 项票据待复核`
        : status === "fully_covered"
          ? "票据已全额覆盖"
          : `尚差 ${formatMoneyCentsAsYuan(remainingCents)} 元`;
  return {
    available: input.available,
    status,
    label,
    actualCostCents: input.actualCostCents.toString(),
    normalInvoiceCents: input.normalInvoiceCents.toString(),
    confirmedNoInvoiceCents:
      input.confirmedNoInvoiceCents.toString(),
    confirmedExceptionCents:
      input.confirmedExceptionCents.toString(),
    effectiveCoveredCents: effectiveCoveredCents.toString(),
    remainingCents: remainingCents.toString(),
    pendingCount: input.pendingCount
  };
}

function paymentCoverageReadModel(
  procurementCoverage: ReturnType<typeof coverageReadModel>,
  input: {
    normalInvoiceCents: bigint;
    confirmedNoInvoiceCents: bigint;
    confirmedExceptionCents: bigint;
    pendingCount: number;
    inconsistent?: boolean;
  }
) {
  const attributedCents =
    input.normalInvoiceCents +
    input.confirmedNoInvoiceCents +
    input.confirmedExceptionCents;
  return {
    ...procurementCoverage,
    ...(input.inconsistent
      ? {
          status: "inconsistent",
          label: "付款关联票据异常，需核对"
        }
      : {}),
    paymentAttribution: {
      normalInvoiceCents: input.normalInvoiceCents.toString(),
      confirmedNoInvoiceCents:
        input.confirmedNoInvoiceCents.toString(),
      confirmedExceptionCents:
        input.confirmedExceptionCents.toString(),
      attributedCents: attributedCents.toString(),
      pendingCount: input.pendingCount,
      inconsistent: Boolean(input.inconsistent),
      countsTowardProcurementCoverageAgain: false
    }
  };
}

export async function coverageForProcurementIds(
  procurementIds: readonly string[],
  client: PrismaService | Prisma.TransactionClient
) {
  const ids = [...new Set(procurementIds)].filter(Boolean);
  if (!ids.length) return new Map<string, ReturnType<typeof coverageReadModel>>();
  const procurements = await client.spotProcurement.findMany({
    where: { id: { in: ids } },
    select: {
      id: true,
      currentVersionId: true,
      actualCostCents: true
    }
  });
  const coordinates = procurements.filter(
    (
      row
    ): row is typeof row & {
      currentVersionId: string;
    } => Boolean(row.currentVersionId)
  );
  const [receipts, allocations, noInvoices, exceptions] =
    await Promise.all([
      client.spotProcurementReceipt.findMany({
        where: {
          procurementId: { in: coordinates.map((row) => row.id) }
        },
        select: {
          procurementId: true,
          procurementVersionId: true,
          currentRevisionNo: true,
          actualCostCents: true,
          status: true
        }
      }),
      client.invoiceAllocation.findMany({
        where: {
          procurementId: { in: coordinates.map((row) => row.id) },
          invalidatedAt: null
        },
        select: {
          procurementId: true,
          procurementVersionId: true,
          receiptRevisionNo: true,
          amountCents: true,
          paymentId: true
        }
      }),
      client.noInvoiceConfirmation.findMany({
        where: {
          procurementId: { in: coordinates.map((row) => row.id) },
          status: { in: [...CURRENT_CONFIRMATION_STATUSES] }
        },
        select: {
          procurementId: true,
          procurementVersionId: true,
          receiptRevisionNo: true,
          status: true,
          amountCents: true,
          paymentId: true
        }
      }),
      client.invoiceExceptionConfirmation.findMany({
        where: {
          procurementId: { in: coordinates.map((row) => row.id) },
          status: { in: [...CURRENT_CONFIRMATION_STATUSES] }
        },
        select: {
          procurementId: true,
          procurementVersionId: true,
          receiptRevisionNo: true,
          status: true,
          amountCents: true,
          paymentId: true
        }
      })
    ]);
  const receiptByProcurementId = new Map(
    receipts.map((receipt) => [receipt.procurementId, receipt])
  );
  const result = new Map<
    string,
    ReturnType<typeof coverageReadModel>
  >();
  for (const procurement of procurements) {
    const receipt = receiptByProcurementId.get(procurement.id);
    if (
      !receipt ||
      !procurement.currentVersionId ||
      receipt.procurementVersionId !==
        procurement.currentVersionId ||
      !["reviewed", "locked"].includes(receipt.status)
    ) {
      result.set(
        procurement.id,
        coverageReadModel({
          available: false,
          actualCostCents:
            procurement.actualCostCents ?? 0n,
          normalInvoiceCents: 0n,
          confirmedNoInvoiceCents: 0n,
          confirmedExceptionCents: 0n,
          pendingCount: 0,
          inconsistent: false
        })
      );
      continue;
    }
    const sameCoordinates = (row: {
      procurementId: string;
      procurementVersionId: string;
      receiptRevisionNo: number;
    }) =>
      row.procurementId === procurement.id &&
      row.procurementVersionId ===
        procurement.currentVersionId &&
      row.receiptRevisionNo === receipt.currentRevisionNo;
    const currentAllocations = allocations.filter(sameCoordinates);
    const currentNoInvoices = noInvoices.filter(sameCoordinates);
    const currentExceptions = exceptions.filter(sameCoordinates);
    const inconsistent =
      procurement.actualCostCents !== receipt.actualCostCents ||
      allocations.some(
        (row) =>
          row.procurementId === procurement.id &&
          !sameCoordinates(row)
      ) ||
      noInvoices.some(
        (row) =>
          row.procurementId === procurement.id &&
          !sameCoordinates(row)
      ) ||
      exceptions.some(
        (row) =>
          row.procurementId === procurement.id &&
          !sameCoordinates(row)
      );
    result.set(
      procurement.id,
      coverageReadModel({
        available: true,
        actualCostCents: receipt.actualCostCents,
        normalInvoiceCents: sumBigInt(
          currentAllocations.map((row) => row.amountCents)
        ),
        confirmedNoInvoiceCents: sumBigInt(
          currentNoInvoices
            .filter((row) => row.status === "confirmed")
            .map((row) => row.amountCents)
        ),
        confirmedExceptionCents: sumBigInt(
          currentExceptions
            .filter((row) => row.status === "confirmed")
            .map((row) => row.amountCents)
        ),
        pendingCount:
          currentNoInvoices.filter(
            (row) => row.status === "pending_review"
          ).length +
          currentExceptions.filter(
            (row) => row.status === "pending_review"
          ).length,
        inconsistent
      })
    );
  }
  return result;
}

export async function coverageForPaymentIds(
  lookupProcurementCoverage: typeof coverageForProcurementIds,
  paymentIds: readonly string[],
  client: PrismaService | Prisma.TransactionClient
) {
  const ids = [...new Set(paymentIds)].filter(Boolean);
  if (!ids.length) return new Map<string, ReturnType<typeof paymentCoverageReadModel>>();
  const payments = await client.spotProcurementPayment.findMany({
    where: { id: { in: ids } },
    select: {
      id: true,
      procurementId: true,
      procurementVersionId: true
    }
  });
  const procurementCoverage = await lookupProcurementCoverage(
    payments.map((payment) => payment.procurementId),
    client
  );
  const [receipts, allocations, noInvoices, exceptions] =
    await Promise.all([
      client.spotProcurementReceipt.findMany({
        where: {
          procurementId: {
            in: payments.map((payment) => payment.procurementId)
          }
        },
        select: {
          id: true,
          procurementId: true,
          procurementVersionId: true,
          currentRevisionNo: true,
          status: true
        }
      }),
      client.invoiceAllocation.findMany({
        where: { paymentId: { in: ids }, invalidatedAt: null },
        select: {
          paymentId: true,
          procurementId: true,
          procurementVersionId: true,
          receiptId: true,
          receiptRevisionNo: true,
          amountCents: true
        }
      }),
      client.noInvoiceConfirmation.findMany({
        where: {
          paymentId: { in: ids },
          status: { in: [...CURRENT_CONFIRMATION_STATUSES] }
        },
        select: {
          paymentId: true,
          procurementId: true,
          procurementVersionId: true,
          receiptId: true,
          receiptRevisionNo: true,
          status: true,
          amountCents: true
        }
      }),
      client.invoiceExceptionConfirmation.findMany({
        where: {
          paymentId: { in: ids },
          status: { in: [...CURRENT_CONFIRMATION_STATUSES] }
        },
        select: {
          paymentId: true,
          procurementId: true,
          procurementVersionId: true,
          receiptId: true,
          receiptRevisionNo: true,
          status: true,
          amountCents: true
        }
      })
    ]);
  const receiptByProcurementId = new Map(
    receipts.map((receipt) => [receipt.procurementId, receipt])
  );
  return new Map(
    payments.map((payment) => {
      const base =
        procurementCoverage.get(payment.procurementId) ??
        coverageReadModel({
          available: false,
          actualCostCents: 0n,
          normalInvoiceCents: 0n,
          confirmedNoInvoiceCents: 0n,
          confirmedExceptionCents: 0n,
          pendingCount: 0,
          inconsistent: false
        });
      const receipt = receiptByProcurementId.get(
        payment.procurementId
      );
      const sameCoordinates = (row: {
        procurementId: string;
        procurementVersionId: string;
        receiptId: string;
        receiptRevisionNo: number;
      }) =>
        Boolean(receipt) &&
        ["reviewed", "locked"].includes(receipt?.status ?? "") &&
        row.procurementId === payment.procurementId &&
        row.procurementVersionId ===
          payment.procurementVersionId &&
        row.receiptId === receipt?.id &&
        row.receiptRevisionNo ===
          receipt?.currentRevisionNo &&
        receipt?.procurementVersionId ===
          payment.procurementVersionId;
      const paymentAllocations = allocations.filter(
        (row) => row.paymentId === payment.id
      );
      const paymentNoInvoices = noInvoices.filter(
        (row) => row.paymentId === payment.id
      );
      const paymentExceptions = exceptions.filter(
        (row) => row.paymentId === payment.id
      );
      const currentAllocations =
        paymentAllocations.filter(sameCoordinates);
      const currentNoInvoices =
        paymentNoInvoices.filter(sameCoordinates);
      const currentExceptions =
        paymentExceptions.filter(sameCoordinates);
      const inconsistent = [
        ...paymentAllocations,
        ...paymentNoInvoices,
        ...paymentExceptions
      ].some((row) => !sameCoordinates(row));
      return [
        payment.id,
        paymentCoverageReadModel(base, {
          normalInvoiceCents: sumBigInt(
            currentAllocations.map((row) => row.amountCents)
          ),
          confirmedNoInvoiceCents: sumBigInt(
            currentNoInvoices
              .filter(
                (row) => row.status === "confirmed"
              )
              .map((row) => row.amountCents)
          ),
          confirmedExceptionCents: sumBigInt(
            currentExceptions
              .filter(
                (row) => row.status === "confirmed"
              )
              .map((row) => row.amountCents)
          ),
          pendingCount:
            currentNoInvoices.filter(
              (row) => row.status === "pending_review"
            ).length +
            currentExceptions.filter(
              (row) => row.status === "pending_review"
            ).length,
          inconsistent
        })
      ] as const;
    })
  );
}

export async function detailForProcurement(
  procurementId: string,
  client: PrismaService | Prisma.TransactionClient
) {
  const procurement = await client.spotProcurement.findUnique({
    where: { id: procurementId },
    select: { id: true, currentVersionId: true }
  });
  if (!procurement?.currentVersionId) {
    return ticketLedgerDetailUnavailable();
  }
  const receipt = await client.spotProcurementReceipt.findUnique({
    where: { procurementId },
    select: {
      id: true,
      procurementVersionId: true,
      currentRevisionNo: true,
      status: true
    }
  });
  if (
    !receipt ||
    receipt.procurementVersionId !==
      procurement.currentVersionId ||
    !["reviewed", "locked"].includes(receipt.status)
  ) {
    return ticketLedgerDetailUnavailable();
  }
  const coordinates = {
    procurementId,
    procurementVersionId: procurement.currentVersionId,
    receiptId: receipt.id,
    receiptRevisionNo: receipt.currentRevisionNo
  };
  const [
    invoiceRecords,
    allocations,
    noInvoiceConfirmations,
    invoiceExceptions
  ] = await Promise.all([
    client.invoiceRecord.findMany({
      where: {
        sourceBusinessType: INVOICE_RECORD_SOURCE_BUSINESS_TYPE,
        sourceProcurementId: procurementId,
        status: "active"
      },
      select: {
        id: true,
        invoiceType: true,
        invoiceCode: true,
        invoiceNumber: true,
        externalIdentifier: true,
        issueDate: true,
        sellerName: true,
        buyerName: true,
        totalAmountCents: true,
        allocatableAmountCents: true,
        allocatedAmountCents: true,
        status: true,
        fileId: true,
        uploadedByUserId: true,
        createdAt: true
      },
      orderBy: [{ issueDate: "desc" }, { createdAt: "desc" }, { id: "desc" }]
    }),
    client.invoiceAllocation.findMany({
      where: coordinates,
      select: {
        id: true,
        invoiceLineId: true,
        procurementLineId: true,
        paymentId: true,
        amountCents: true,
        createdByUserId: true,
        invalidatedAt: true,
        invalidatedByUserId: true,
        invalidationReason: true,
        createdAt: true
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }]
    }),
    client.noInvoiceConfirmation.findMany({
      where: coordinates,
      select: {
        id: true,
        procurementLineId: true,
        paymentId: true,
        amountCents: true,
        reason: true,
        proofFileId: true,
        status: true,
        submittedByUserId: true,
        submittedAt: true,
        reviewedByUserId: true,
        reviewedAt: true,
        reviewComment: true,
        reversedAt: true,
        reversedByUserId: true,
        reversalReason: true
      },
      orderBy: [{ submittedAt: "asc" }, { id: "asc" }]
    }),
    client.invoiceExceptionConfirmation.findMany({
      where: coordinates,
      select: {
        id: true,
        procurementLineId: true,
        paymentId: true,
        invoiceLineId: true,
        expectedInvoiceType: true,
        expectedVatRateOptionId: true,
        expectedVatRateValueSnapshot: true,
        expectedVatRateLabelSnapshot: true,
        expectedUnitPriceSnapshot: true,
        amountCents: true,
        reason: true,
        proofFileId: true,
        status: true,
        submittedByUserId: true,
        submittedAt: true,
        reviewedByUserId: true,
        reviewedAt: true,
        reviewComment: true,
        reversedAt: true,
        reversedByUserId: true,
        reversalReason: true
      },
      orderBy: [{ submittedAt: "asc" }, { id: "asc" }]
    })
  ]);
  const invoiceLines = invoiceRecords.length
    ? await client.invoiceLine.findMany({
        where: {
          invoiceRecordId: {
            in: invoiceRecords.map((record) => record.id)
          }
        },
        select: {
          id: true,
          invoiceRecordId: true,
          lineNo: true,
          description: true,
          vatRateOptionId: true,
          vatRateValueSnapshot: true,
          vatRateLabelSnapshot: true,
          taxInclusiveAmountCents: true,
          allocatedAmountCents: true
        },
        orderBy: [{ invoiceRecordId: "asc" }, { lineNo: "asc" }]
      })
    : [];
  const activeAllocationByInvoiceLineId = sumRowsByKey(
    allocations.filter(
      (allocation) => allocation.invalidatedAt === null
    ),
    (allocation) => allocation.invoiceLineId
  );
  const activeExceptionByInvoiceLineId = sumRowsByKey(
    invoiceExceptions.filter(
      (
        confirmation
      ): confirmation is typeof confirmation & {
        invoiceLineId: string;
      } =>
        Boolean(confirmation.invoiceLineId) &&
        CURRENT_CONFIRMATION_STATUSES.includes(
          confirmation.status as (typeof CURRENT_CONFIRMATION_STATUSES)[number]
        )
    ),
    (confirmation) => confirmation.invoiceLineId
  );
  const linesByRecordId = new Map<
    string,
    Array<{
      id: string;
      lineNo: number;
      description: string | null;
      vatRateOptionId: string;
      vatRateValue: string;
      vatRateLabel: string;
      taxInclusiveAmountCents: string;
      activeAllocatedAmountCents: string;
      activeExceptionReservedAmountCents: string;
      remainingAmountCents: string;
    }>
  >();
  for (const line of invoiceLines) {
    const activeAllocatedAmountCents =
      activeAllocationByInvoiceLineId.get(line.id) ?? 0n;
    const activeExceptionReservedAmountCents =
      activeExceptionByInvoiceLineId.get(line.id) ?? 0n;
    const reservedAmountCents =
      activeAllocatedAmountCents +
      activeExceptionReservedAmountCents;
    const current = linesByRecordId.get(line.invoiceRecordId) ?? [];
    current.push({
      id: line.id,
      lineNo: line.lineNo,
      description: line.description,
      vatRateOptionId: line.vatRateOptionId,
      vatRateValue: line.vatRateValueSnapshot.toString(),
      vatRateLabel: line.vatRateLabelSnapshot,
      taxInclusiveAmountCents:
        line.taxInclusiveAmountCents.toString(),
      activeAllocatedAmountCents:
        activeAllocatedAmountCents.toString(),
      activeExceptionReservedAmountCents:
        activeExceptionReservedAmountCents.toString(),
      remainingAmountCents: (
        line.taxInclusiveAmountCents > reservedAmountCents
          ? line.taxInclusiveAmountCents - reservedAmountCents
          : 0n
      ).toString()
    });
    linesByRecordId.set(line.invoiceRecordId, current);
  }
  const confirmationHistory = (confirmation: {
    id: string;
    procurementLineId: string;
    paymentId: string | null;
    amountCents: bigint;
    reason: string;
    proofFileId: string;
    status: string;
    submittedByUserId: string;
    submittedAt: Date;
    reviewedByUserId: string | null;
    reviewedAt: Date | null;
    reviewComment: string | null;
    reversedAt: Date | null;
    reversedByUserId: string | null;
    reversalReason: string | null;
  }) => ({
    id: confirmation.id,
    procurementLineId: confirmation.procurementLineId,
    paymentId: confirmation.paymentId,
    amountCents: confirmation.amountCents.toString(),
    reason: confirmation.reason,
    proofFileId: confirmation.proofFileId,
    status: confirmation.status,
    submittedByUserId: confirmation.submittedByUserId,
    submittedAt: confirmation.submittedAt.toISOString(),
    review: {
      reviewedByUserId: confirmation.reviewedByUserId,
      reviewedAt: isoText(confirmation.reviewedAt),
      comment: confirmation.reviewComment
    },
    reversal: {
      reversedByUserId: confirmation.reversedByUserId,
      reversedAt: isoText(confirmation.reversedAt),
      reason: confirmation.reversalReason
    }
  });

  return {
    available: true as const,
    currentCoordinates: coordinates,
    invoices: invoiceRecords.map((record) => ({
      id: record.id,
      invoiceType: record.invoiceType,
      invoiceCode: record.invoiceCode,
      invoiceNumber: record.invoiceNumber,
      externalIdentifier: record.externalIdentifier,
      issueDate: dateOnlyText(record.issueDate),
      sellerName: record.sellerName,
      buyerName: record.buyerName,
      totalAmountCents: record.totalAmountCents.toString(),
      allocatableAmountCents:
        record.allocatableAmountCents.toString(),
      allocatedAmountCents:
        record.allocatedAmountCents.toString(),
      status: record.status,
      fileId: record.fileId,
      uploadedByUserId: record.uploadedByUserId,
      createdAt: record.createdAt.toISOString(),
      lines: linesByRecordId.get(record.id) ?? []
    })),
    allocations: allocations.map((allocation) => ({
      id: allocation.id,
      invoiceLineId: allocation.invoiceLineId,
      procurementLineId: allocation.procurementLineId,
      paymentId: allocation.paymentId,
      amountCents: allocation.amountCents.toString(),
      status:
        allocation.invalidatedAt === null ? "active" : "reversed",
      createdByUserId: allocation.createdByUserId,
      createdAt: allocation.createdAt.toISOString(),
      reversal: {
        reversedByUserId: allocation.invalidatedByUserId,
        reversedAt: isoText(allocation.invalidatedAt),
        reason: allocation.invalidationReason
      }
    })),
    noInvoiceConfirmations: noInvoiceConfirmations.map(
      confirmationHistory
    ),
    invoiceExceptions: invoiceExceptions.map(
      (confirmation) => ({
        ...confirmationHistory(confirmation),
        invoiceLineId: confirmation.invoiceLineId,
        expectedInvoiceType: confirmation.expectedInvoiceType,
        expectedVatRateOptionId:
          confirmation.expectedVatRateOptionId,
        expectedVatRateValue:
          confirmation.expectedVatRateValueSnapshot.toString(),
        expectedVatRateLabel:
          confirmation.expectedVatRateLabelSnapshot,
        expectedUnitPrice:
          confirmation.expectedUnitPriceSnapshot.toString()
      })
    )
  };
}

export async function detailForPayment(
  lookupProcurementDetail: typeof detailForProcurement,
  paymentId: string,
  client: PrismaService | Prisma.TransactionClient
) {
  const payment = await client.spotProcurementPayment.findUnique({
    where: { id: paymentId },
    select: {
      id: true,
      procurementId: true,
      procurementVersionId: true,
      invalidatedAt: true
    }
  });
  if (!payment) {
    return {
      ...ticketLedgerDetailUnavailable(),
      paymentId,
      paymentCurrent: false
    };
  }
  const detail = await lookupProcurementDetail(
    payment.procurementId,
    client
  );
  if (!detail.available) {
    return {
      ...detail,
      paymentId,
      paymentCurrent: false
    };
  }
  const allocations = detail.allocations.filter(
    (allocation) => allocation.paymentId === paymentId
  );
  const noInvoiceConfirmations =
    detail.noInvoiceConfirmations.filter(
      (confirmation) => confirmation.paymentId === paymentId
    );
  const invoiceExceptions = detail.invoiceExceptions.filter(
    (confirmation) => confirmation.paymentId === paymentId
  );
  const relatedInvoiceLineIds = new Set([
    ...allocations.map((allocation) => allocation.invoiceLineId),
    ...invoiceExceptions.flatMap((confirmation) =>
      confirmation.invoiceLineId
        ? [confirmation.invoiceLineId]
        : []
    )
  ]);

  return {
    ...detail,
    paymentId,
    paymentCurrent:
      payment.invalidatedAt === null &&
      payment.procurementVersionId ===
        detail.currentCoordinates?.procurementVersionId,
    invoices: detail.invoices.filter((invoice) =>
      invoice.lines.some((line) =>
        relatedInvoiceLineIds.has(line.id)
      )
    ),
    allocations,
    noInvoiceConfirmations,
    invoiceExceptions
  };
}
