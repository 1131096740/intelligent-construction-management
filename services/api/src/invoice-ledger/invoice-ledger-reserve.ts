import { BadRequestException, ConflictException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { CURRENT_CONFIRMATION_STATUSES, sumBigInt } from "./invoice-ledger-common";
import { type LockedContext } from "./invoice-ledger-context";

type CoverageReserve = {
  normalInvoiceCents: bigint;
  pendingNoInvoiceCents: bigint;
  confirmedNoInvoiceCents: bigint;
  pendingExceptionCents: bigint;
  confirmedExceptionCents: bigint;
};

export async function assertReserveCapacity(
  tx: Prisma.TransactionClient,
  context: LockedContext,
  input: {
    procurementLineId: string;
    invoiceLineId?: string;
    paymentId: string | null;
    amountCents: bigint;
    invoiceLineLimitCents?: bigint;
  }
) {
  const receiptLine = context.receiptLines.find(
    (line) =>
      line.procurementLineId === input.procurementLineId
  );
  if (!receiptLine) {
    throw new BadRequestException(
      "票据确认只能选择当前有效收货明细"
    );
  }
  const reserve = await currentLineReserve(
    tx,
    context,
    input.procurementLineId
  );
  if (
    reserve.normalInvoiceCents +
      reserve.pendingNoInvoiceCents +
      reserve.confirmedNoInvoiceCents +
      reserve.pendingExceptionCents +
      reserve.confirmedExceptionCents +
      input.amountCents >
    receiptLine.actualCostCents
  ) {
    throw new ConflictException(
      "票据金额超过该采购明细的当前实际成本"
    );
  }
  if (input.paymentId) {
    const settled =
      context.settledByPaymentId.get(input.paymentId) ?? 0n;
    const paymentReserved =
      await currentPaymentReservedAmount(
        tx,
        context,
        input.paymentId
      );
    if (paymentReserved + input.amountCents > settled) {
      throw new ConflictException(
        "票据金额超过所选付款单的实际结算金额"
      );
    }
  }
  if (input.invoiceLineId) {
    if (input.invoiceLineLimitCents === undefined) {
      throw new ConflictException(
        "发票明细上限不存在，请联系管理员核对"
      );
    }
    const invoiceLineReserved =
      await currentInvoiceLineReservedAmount(
        tx,
        input.invoiceLineId
      );
    if (
      invoiceLineReserved + input.amountCents >
      input.invoiceLineLimitCents
    ) {
      throw new ConflictException(
        "累计分摊或异常金额超过发票明细价税合计"
      );
    }
  }
}

export async function assertConfirmationCoversRemaining(
  tx: Prisma.TransactionClient,
  context: LockedContext,
  procurementLineId: string,
  amountCents: bigint,
  label: string
) {
  const receiptLine = context.receiptLines.find(
    (line) => line.procurementLineId === procurementLineId
  );
  if (!receiptLine) {
    throw new BadRequestException(
      "票据确认只能选择当前有效收货明细"
    );
  }
  const reserve = await currentLineReserve(
    tx,
    context,
    procurementLineId
  );
  const occupied =
    reserve.normalInvoiceCents +
    reserve.pendingNoInvoiceCents +
    reserve.confirmedNoInvoiceCents +
    reserve.pendingExceptionCents +
    reserve.confirmedExceptionCents;
  const remaining =
    receiptLine.actualCostCents > occupied
      ? receiptLine.actualCostCents - occupied
      : 0n;
  if (amountCents !== remaining || remaining <= 0n) {
    throw new ConflictException(
      `${label}金额必须一次覆盖该采购明细当前剩余的 ${remaining.toString()} 分`
    );
  }
}

async function currentLineReserve(
  tx: Prisma.TransactionClient,
  context: LockedContext,
  procurementLineId: string
): Promise<CoverageReserve> {
  const [allocations, noInvoices, exceptions] = await Promise.all([
    tx.invoiceAllocation.findMany({
      where: {
        procurementId: context.procurement.id,
        procurementVersionId: context.version.id,
        receiptId: context.receipt.id,
        receiptRevisionNo: context.receipt.currentRevisionNo,
        procurementLineId,
        invalidatedAt: null
      },
      select: { amountCents: true }
    }),
    tx.noInvoiceConfirmation.findMany({
      where: {
        procurementId: context.procurement.id,
        procurementVersionId: context.version.id,
        receiptId: context.receipt.id,
        receiptRevisionNo: context.receipt.currentRevisionNo,
        procurementLineId,
        status: { in: [...CURRENT_CONFIRMATION_STATUSES] }
      },
      select: { status: true, amountCents: true }
    }),
    tx.invoiceExceptionConfirmation.findMany({
      where: {
        procurementId: context.procurement.id,
        procurementVersionId: context.version.id,
        receiptId: context.receipt.id,
        receiptRevisionNo: context.receipt.currentRevisionNo,
        procurementLineId,
        status: { in: [...CURRENT_CONFIRMATION_STATUSES] }
      },
      select: { status: true, amountCents: true }
    })
  ]);
  return {
    normalInvoiceCents: sumBigInt(
      allocations.map((row) => row.amountCents)
    ),
    pendingNoInvoiceCents: sumBigInt(
      noInvoices
        .filter((row) => row.status === "pending_review")
        .map((row) => row.amountCents)
    ),
    confirmedNoInvoiceCents: sumBigInt(
      noInvoices
        .filter((row) => row.status === "confirmed")
        .map((row) => row.amountCents)
    ),
    pendingExceptionCents: sumBigInt(
      exceptions
        .filter((row) => row.status === "pending_review")
        .map((row) => row.amountCents)
    ),
    confirmedExceptionCents: sumBigInt(
      exceptions
        .filter((row) => row.status === "confirmed")
        .map((row) => row.amountCents)
    )
  };
}

async function currentPaymentReservedAmount(
  tx: Prisma.TransactionClient,
  context: LockedContext,
  paymentId: string
) {
  const where = {
    procurementId: context.procurement.id,
    procurementVersionId: context.version.id,
    receiptId: context.receipt.id,
    receiptRevisionNo: context.receipt.currentRevisionNo,
    paymentId
  };
  const [allocations, noInvoices, exceptions] = await Promise.all([
    tx.invoiceAllocation.findMany({
      where: { ...where, invalidatedAt: null },
      select: { amountCents: true }
    }),
    tx.noInvoiceConfirmation.findMany({
      where: {
        ...where,
        status: { in: [...CURRENT_CONFIRMATION_STATUSES] }
      },
      select: { amountCents: true }
    }),
    tx.invoiceExceptionConfirmation.findMany({
      where: {
        ...where,
        status: { in: [...CURRENT_CONFIRMATION_STATUSES] }
      },
      select: { amountCents: true }
    })
  ]);
  return sumBigInt([
    ...allocations.map((row) => row.amountCents),
    ...noInvoices.map((row) => row.amountCents),
    ...exceptions.map((row) => row.amountCents)
  ]);
}

async function currentInvoiceLineReservedAmount(
  tx: Prisma.TransactionClient,
  invoiceLineId: string
) {
  const [allocations, exceptions] = await Promise.all([
    tx.invoiceAllocation.findMany({
      where: { invoiceLineId, invalidatedAt: null },
      select: { amountCents: true }
    }),
    tx.invoiceExceptionConfirmation.findMany({
      where: {
        invoiceLineId,
        status: { in: [...CURRENT_CONFIRMATION_STATUSES] }
      },
      select: { amountCents: true }
    })
  ]);
  return sumBigInt([
    ...allocations.map((row) => row.amountCents),
    ...exceptions.map((row) => row.amountCents)
  ]);
}

export async function recomputeInvoiceCounters(
  tx: Prisma.TransactionClient,
  invoiceRecordId: string
) {
  const lines = await tx.invoiceLine.findMany({
    where: { invoiceRecordId },
    select: { id: true, taxInclusiveAmountCents: true },
    orderBy: [{ id: "asc" }]
  });
  let recordAllocatedAmountCents = 0n;
  for (const line of lines) {
    const allocations = await tx.invoiceAllocation.findMany({
      where: {
        invoiceLineId: line.id,
        invalidatedAt: null
      },
      select: { amountCents: true }
    });
    const allocatedAmountCents = sumBigInt(
      allocations.map((row) => row.amountCents)
    );
    if (allocatedAmountCents > line.taxInclusiveAmountCents) {
      throw new ConflictException(
        "发票明细有效分摊超过价税合计，请联系管理员核对"
      );
    }
    await tx.invoiceLine.update({
      where: { id: line.id },
      data: { allocatedAmountCents }
    });
    recordAllocatedAmountCents += allocatedAmountCents;
  }
  const record = await tx.invoiceRecord.findUnique({
    where: { id: invoiceRecordId },
    select: { allocatableAmountCents: true }
  });
  if (!record) {
    throw new ConflictException(
      "发票记录不存在，请联系管理员核对"
    );
  }
  if (
    recordAllocatedAmountCents > record.allocatableAmountCents
  ) {
    throw new ConflictException(
      "发票有效分摊超过可分摊金额，请联系管理员核对"
    );
  }
  await tx.invoiceRecord.update({
    where: { id: invoiceRecordId },
    data: { allocatedAmountCents: recordAllocatedAmountCents }
  });
}
