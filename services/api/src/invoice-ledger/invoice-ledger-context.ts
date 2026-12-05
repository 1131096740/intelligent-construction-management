import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { requiredId, sumBigInt } from "./invoice-ledger-common";

type ProcurementLockRow = {
  id: string;
  projectId: string;
  code: string;
  handlerUserId: string;
  currentVersionId: string | null;
  status: string;
  actualCostCents: bigint | null;
};

type VersionLockRow = {
  id: string;
  procurementId: string;
  status: string;
  handlerUserId: string;
};

type ReceiptLockRow = {
  id: string;
  projectId: string;
  procurementId: string;
  procurementVersionId: string;
  status: string;
  currentRevisionNo: number;
  actualCostCents: bigint;
};

type ReceiptRevisionLockRow = {
  id: string;
  receiptId: string;
  revisionNo: number;
  procurementId: string;
  procurementVersionId: string;
  actualCostCents: bigint;
};

type ReceiptReviewLockRow = {
  id: string;
  receiptId: string;
  receiptRevisionNo: number;
  procurementId: string;
  procurementVersionId: string;
  sequenceNo: number;
  decision: string;
};

export type ProcurementLineLockRow = {
  id: string;
  versionId: string;
  invoiceMode: string;
  invoiceType: string | null;
  vatRateOptionId: string | null;
  vatRateValueSnapshot: Prisma.Decimal | null;
  vatRateLabelSnapshot: string | null;
  unitPrice: Prisma.Decimal;
};

type ReceiptLineLockRow = {
  id: string;
  receiptId: string;
  receiptRevisionNo: number;
  procurementId: string;
  procurementVersionId: string;
  procurementLineId: string;
  actualCostCents: bigint;
};

type PaymentLockRow = {
  id: string;
  projectId: string;
  procurementId: string;
  procurementVersionId: string;
  paymentType: string | null;
  invalidatedAt: Date | null;
};

type PaymentExecutionRow = {
  paymentId: string;
  amountCents: bigint;
};

type ExecutedBalanceRow = {
  paymentId: string;
  amountCents: bigint;
  releasedAmountCents: bigint;
};

export type LockedContext = {
  procurement: ProcurementLockRow;
  version: VersionLockRow;
  receipt: ReceiptLockRow;
  revision: ReceiptRevisionLockRow;
  review: ReceiptReviewLockRow;
  procurementLines: ProcurementLineLockRow[];
  receiptLines: ReceiptLineLockRow[];
  payments: PaymentLockRow[];
  settledByPaymentId: Map<string, bigint>;
  settledAmountCents: bigint;
};

export async function lockCurrentContext(
  tx: Prisma.TransactionClient,
  procurementIdInput: string
): Promise<LockedContext> {
  const procurementId = requiredId(
    procurementIdInput,
    "请选择零星采购"
  );
  const procurements = await tx.$queryRaw<ProcurementLockRow[]>(
    Prisma.sql`
        SELECT
          "id",
          "projectId",
          "code",
          "handlerUserId",
          "currentVersionId",
          "status",
          "actualCostCents"
        FROM "SpotProcurement"
        WHERE "id" = ${procurementId}
        FOR UPDATE
      `
  );
  const procurement = procurements[0];
  if (!procurement) {
    throw new NotFoundException("零星采购不存在");
  }
  if (
    procurement.status !== "approved_in_progress" ||
    !procurement.currentVersionId
  ) {
    throw new ConflictException(
      procurement.status === "closed"
        ? "零星采购已办结，不能更正票据"
        : "零星采购当前状态不能登记或更正票据"
    );
  }

  const versions = await tx.$queryRaw<VersionLockRow[]>(
    Prisma.sql`
        SELECT
          "id",
          "procurementId",
          "status",
          "handlerUserId"
        FROM "SpotProcurementVersion"
        WHERE "id" = ${procurement.currentVersionId}
        FOR UPDATE
      `
  );
  const version = versions[0];
  if (
    !version ||
    version.procurementId !== procurement.id ||
    version.status !== "approved"
  ) {
    throw new ConflictException(
      "零星采购当前有效版本不存在或已失效"
    );
  }

  const receipts = await tx.$queryRaw<ReceiptLockRow[]>(
    Prisma.sql`
        SELECT
          "id",
          "projectId",
          "procurementId",
          "procurementVersionId",
          "status",
          "currentRevisionNo",
          "actualCostCents"
        FROM "SpotProcurementReceipt"
        WHERE "procurementId" = ${procurement.id}
        FOR UPDATE
      `
  );
  const receipt = receipts[0];
  if (
    !receipt ||
    receipt.projectId !== procurement.projectId ||
    receipt.procurementVersionId !== version.id ||
    receipt.status !== "reviewed"
  ) {
    throw new ConflictException(
      "最终收货尚未通过当前有效复核，不能登记票据"
    );
  }
  const revisions = await tx.$queryRaw<ReceiptRevisionLockRow[]>(
    Prisma.sql`
        SELECT
          "id",
          "receiptId",
          "revisionNo",
          "procurementId",
          "procurementVersionId",
          "actualCostCents"
        FROM "SpotProcurementReceiptRevision"
        WHERE "receiptId" = ${receipt.id}
          AND "revisionNo" = ${receipt.currentRevisionNo}
        FOR UPDATE
      `
  );
  const revision = revisions[0];
  if (
    !revision ||
    revision.procurementId !== procurement.id ||
    revision.procurementVersionId !== version.id ||
    revision.actualCostCents !== receipt.actualCostCents
  ) {
    throw new ConflictException(
      "当前收货修订坐标或金额不一致，请联系管理员核对"
    );
  }
  const reviews = await tx.$queryRaw<ReceiptReviewLockRow[]>(
    Prisma.sql`
        SELECT
          "id",
          "receiptId",
          "receiptRevisionNo",
          "procurementId",
          "procurementVersionId",
          "sequenceNo",
          "decision"
        FROM "SpotProcurementReceiptReview"
        WHERE "receiptId" = ${receipt.id}
        ORDER BY "sequenceNo" DESC, "id" DESC
        LIMIT 1
        FOR UPDATE
      `
  );
  const review = reviews[0];
  if (
    !review ||
    review.decision !== "approved" ||
    review.receiptRevisionNo !== receipt.currentRevisionNo ||
    review.procurementId !== procurement.id ||
    review.procurementVersionId !== version.id
  ) {
    throw new ConflictException(
      "当前收货缺少有效物资主管复核"
    );
  }

  const procurementLines =
    await tx.$queryRaw<ProcurementLineLockRow[]>(Prisma.sql`
        SELECT
          "id",
          "versionId",
          "invoiceMode",
          "invoiceType",
          "vatRateOptionId",
          "vatRateValueSnapshot",
          "vatRateLabelSnapshot",
          "unitPrice"
        FROM "SpotProcurementLine"
        WHERE "versionId" = ${version.id}
        ORDER BY "id"
        FOR UPDATE
      `);
  const receiptLines =
    await tx.$queryRaw<ReceiptLineLockRow[]>(Prisma.sql`
        SELECT
          "id",
          "receiptId",
          "receiptRevisionNo",
          "procurementId",
          "procurementVersionId",
          "procurementLineId",
          "actualCostCents"
        FROM "SpotProcurementReceiptLine"
        WHERE "receiptId" = ${receipt.id}
          AND "receiptRevisionNo" = ${receipt.currentRevisionNo}
        ORDER BY "procurementLineId", "id"
        FOR UPDATE
      `);
  if (
    procurementLines.length !== receiptLines.length ||
    receiptLines.some(
      (line) =>
        line.procurementId !== procurement.id ||
        line.procurementVersionId !== version.id
    )
  ) {
    throw new ConflictException(
      "当前收货明细与采购版本不一致，请联系管理员核对"
    );
  }
  const actualCostCents = sumBigInt(
    receiptLines.map((line) => line.actualCostCents)
  );
  if (
    actualCostCents !== receipt.actualCostCents ||
    procurement.actualCostCents !== actualCostCents
  ) {
    throw new ConflictException(
      "零星采购实际成本与收货明细不一致，请联系管理员核对"
    );
  }

  const payments = await tx.$queryRaw<PaymentLockRow[]>(
    Prisma.sql`
        SELECT
          "id",
          "projectId",
          "procurementId",
          "procurementVersionId",
          "paymentType",
          "invalidatedAt"
        FROM "SpotProcurementPayment"
        WHERE "procurementId" = ${procurement.id}
        ORDER BY "id"
        FOR UPDATE
      `
  );
  const paymentIds = payments
    .filter(
      (payment) =>
        payment.procurementVersionId === version.id &&
        !payment.invalidatedAt
    )
    .map((payment) => payment.id);
  const executions = paymentIds.length
    ? await tx.$queryRaw<PaymentExecutionRow[]>(Prisma.sql`
          SELECT "paymentId", "amountCents"
          FROM "SpotProcurementPaymentExecution"
          WHERE "paymentId" IN (${Prisma.join(paymentIds)})
            AND "voidedAt" IS NULL
          ORDER BY "paymentId", "id"
          FOR UPDATE
        `)
    : [];
  const balances = paymentIds.length
    ? await tx.$queryRaw<ExecutedBalanceRow[]>(Prisma.sql`
          SELECT
            "paymentId",
            "amountCents",
            "releasedAmountCents"
          FROM "SupplierBalanceReservation"
          WHERE "paymentId" IN (${Prisma.join(paymentIds)})
            AND "status" = 'executed'
          ORDER BY "paymentId", "id"
          FOR UPDATE
        `)
    : [];
  const settledByPaymentId = new Map<string, bigint>();
  for (const execution of executions) {
    settledByPaymentId.set(
      execution.paymentId,
      (settledByPaymentId.get(execution.paymentId) ?? 0n) +
        execution.amountCents
    );
  }
  for (const balance of balances) {
    const effective =
      balance.amountCents - balance.releasedAmountCents;
    if (effective < 0n) {
      throw new ConflictException(
        "供应商余额执行事实不一致，请联系管理员核对"
      );
    }
    settledByPaymentId.set(
      balance.paymentId,
      (settledByPaymentId.get(balance.paymentId) ?? 0n) +
        effective
    );
  }

  return {
    procurement,
    version,
    receipt,
    revision,
    review,
    procurementLines,
    receiptLines,
    payments,
    settledByPaymentId,
    settledAmountCents: sumBigInt([
      ...settledByPaymentId.values()
    ])
  };
}

export function assertLegacyInvoiceLedgerMutationAllowed(context: LockedContext) {
  if (context.payments.some((payment) => payment.paymentType !== null)) {
    throw new ConflictException(
      "零星采购真实表单不支持结构化票据、无票确认或票据异常，请改为追加付款级发票附件"
    );
  }
}

export function assertPaymentTarget(
  context: LockedContext,
  paymentId: string | null
) {
  if (!paymentId) return;
  const payment = context.payments.find(
    (candidate) => candidate.id === paymentId
  );
  if (
    !payment ||
    payment.projectId !== context.procurement.projectId ||
    payment.procurementVersionId !== context.version.id ||
    payment.invalidatedAt
  ) {
    throw new BadRequestException(
      "票据关联的付款单不存在或不属于当前采购版本"
    );
  }
  if ((context.settledByPaymentId.get(paymentId) ?? 0n) <= 0n) {
    throw new ConflictException(
      "所选付款单尚无有效公司实付或供应商余额抵扣"
    );
  }
}

export function requireAnySettlement(context: LockedContext) {
  if (context.settledAmountCents <= 0n) {
    throw new ConflictException(
      "尚未发生公司实际付款或供应商余额抵扣，不能登记票据；请先变更采购条件"
    );
  }
}

export function requireProcurementLine(
  context: LockedContext,
  procurementLineId: string
) {
  const line = context.procurementLines.find(
    (candidate) => candidate.id === procurementLineId
  );
  const receiptLine = context.receiptLines.find(
    (candidate) =>
      candidate.procurementLineId === procurementLineId
  );
  if (!line || !receiptLine) {
    throw new BadRequestException(
      "采购明细不存在或不属于当前有效收货"
    );
  }
  return line;
}

export function assertCurrentCoordinates(
  context: LockedContext,
  fact: {
    projectId: string;
    receiptId: string;
    receiptRevisionNo: number;
    procurementId: string;
    procurementVersionId: string;
    procurementLineId: string;
    paymentId: string | null;
  }
) {
  if (
    fact.projectId !== context.procurement.projectId ||
    fact.receiptId !== context.receipt.id ||
    fact.receiptRevisionNo !==
      context.receipt.currentRevisionNo ||
    fact.procurementId !== context.procurement.id ||
    fact.procurementVersionId !== context.version.id ||
    !context.receiptLines.some(
      (line) =>
        line.procurementLineId === fact.procurementLineId
    )
  ) {
    throw new ConflictException(
      "票据事实不属于当前有效采购和收货修订"
    );
  }
  assertPaymentTarget(context, fact.paymentId);
}
