import { BadRequestException, ConflictException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { VAT_INVOICE_TYPES, type VatInvoiceType } from "@jiangkong/shared-domain";
import { createHash } from "node:crypto";
import { parseMoneyCentsInput } from "../money/decimal-money";
import { collapseUnicodeWhitespace, isUnicodeBlank } from "../validation/unicode-whitespace";
import type {
  CreateProcurementInvoiceDto,
  ProcurementInvoiceAllocationDto,
  ProcurementInvoiceLineDto
} from "./dto/create-procurement-invoice.dto";
import type { CreateGlobalInvoiceDto } from "./dto/create-global-invoice.dto";
import {
  INVOICE_RECORD_SOURCE_BUSINESS_TYPE,
  dateOnlyText,
  optionalId,
  requiredId,
  sumBigInt
} from "./invoice-ledger-common";
import { type LockedContext, type ProcurementLineLockRow } from "./invoice-ledger-context";

export const MAX_TEXT_LENGTH = 500;

type PreparedInvoiceLine = {
  lineNo: number;
  description: string | null;
  vatRateOptionId: string;
  vatRateValueSnapshot: Prisma.Decimal;
  vatRateLabelSnapshot: string;
  taxInclusiveAmountCents: bigint;
  allocations: PreparedInvoiceAllocation[];
};

type PreparedInvoiceAllocation = {
  procurementLineId: string;
  paymentId: string | null;
  amountCents: bigint;
};

type InvoiceHeaderFacts = {
  identityKey: string;
  identityKind: InvoiceIdentityKind;
  owningCompanyEntityId: string;
  direction: "inbound" | "outbound";
  invoiceType: VatInvoiceType | "other";
  voucherType: string | null;
  invoiceCode: string | null;
  invoiceNumber: string | null;
  externalIdentifier: string | null;
  issueDate: Date;
  sellerName: string;
  sellerTaxId: string;
  buyerName: string;
  buyerTaxId: string;
  taxExclusiveAmountCents: bigint;
  taxAmountCents: bigint;
  taxRateSnapshot: Prisma.Decimal | null;
  totalAmountCents: bigint;
  fileId: string;
};

type InvoiceIdentityKind = "digital" | "traditional" | "other";

export function positiveMoney(value: string, fieldName: string) {
  const amount = parseMoneyCentsInput(
    value,
    fieldName,
    `${fieldName}必须按分填写为大于 0 的整数`
  );
  if (amount <= 0n) {
    throw new BadRequestException(
      `${fieldName}必须按分填写为大于 0 的整数`
    );
  }
  return amount;
}

function nonNegativeMoney(value: string, fieldName: string) {
  return parseMoneyCentsInput(
    value,
    fieldName,
    `${fieldName}必须按分填写为 0 或更大的整数`
  );
}

function fixedTaxRateSnapshot(value: unknown) {
  if (typeof value !== "string" || !/^(?:\d{1,2}\.\d{6}|100\.000000)$/u.test(value)) {
    throw new BadRequestException("请填写票面税率快照，格式为 0.000000 至 100.000000 的固定六位小数");
  }
  return new Prisma.Decimal(value);
}

export function requiredText(
  value: unknown,
  fieldName: string,
  maxLength: number
) {
  if (
    typeof value !== "string" ||
    isUnicodeBlank(value)
  ) {
    throw new BadRequestException(`${fieldName}不能为空白`);
  }
  const normalized = collapseUnicodeWhitespace(value);
  if (Array.from(normalized).length > maxLength) {
    throw new BadRequestException(
      `${fieldName}不能超过 ${maxLength} 个字符`
    );
  }
  return normalized;
}

export function optionalText(value: unknown, maxLength: number) {
  if (value === undefined || value === null || value === "") {
    return null;
  }
  return requiredText(value, "备注", maxLength);
}

function optionalIdentityText(
  value: unknown,
  fieldName: string,
  maxLength: number
) {
  if (value === undefined || value === null || value === "") {
    return null;
  }
  if (typeof value !== "string" || isUnicodeBlank(value)) {
    throw new BadRequestException(`${fieldName}不能为空白`);
  }
  const compatibilityNormalized = value.normalize("NFKC");
  if (/[\p{Cc}\p{Cf}]/u.test(compatibilityNormalized)) {
    throw new BadRequestException(
      `${fieldName}不能包含控制字符或不可见格式字符`
    );
  }
  const normalized = collapseUnicodeWhitespace(
    compatibilityNormalized
  ).toUpperCase();
  if (Array.from(normalized).length > maxLength) {
    throw new BadRequestException(
      `${fieldName}不能超过 ${maxLength} 个字符`
    );
  }
  return normalized;
}

function strictDateOnly(value: unknown, fieldName: string) {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/u.test(value)
  ) {
    throw new BadRequestException(
      `${fieldName}必须按 YYYY-MM-DD 填写且日期有效`
    );
  }
  const date = new Date(`${value}T00:00:00.000Z`);
  if (
    Number.isNaN(date.getTime()) ||
    date.toISOString().slice(0, 10) !== value
  ) {
    throw new BadRequestException(
      `${fieldName}必须按 YYYY-MM-DD 填写且日期有效`
    );
  }
  return date;
}

export function prepareInvoiceHeader(
  input: CreateProcurementInvoiceDto | CreateGlobalInvoiceDto,
  requireControlledVoucher = false
): InvoiceHeaderFacts {
  const owningCompanyEntityId = requiredId(
    input.owningCompanyEntityId,
    "请选择发票归属的我方公司主体"
  );
  if (input.direction !== "inbound" && input.direction !== "outbound") {
    throw new BadRequestException("发票方向只能为进项或销项");
  }
  const sellerTaxId = requiredText(input.sellerTaxId, "销售方税号", 64);
  const buyerTaxId = requiredText(input.buyerTaxId, "购买方税号", 64);
  if (!VAT_INVOICE_TYPES.includes(input.invoiceType as VatInvoiceType) && input.invoiceType !== "other") {
    throw new BadRequestException(
      "发票类型只能为增值税普通发票或专用发票"
    );
  }
  const invoiceCode = optionalIdentityText(
    input.invoiceCode,
    "发票代码",
    100
  );
  const invoiceNumber = optionalIdentityText(
    input.invoiceNumber,
    "发票号码",
    100
  );
  const externalIdentifier = optionalIdentityText(
    input.externalIdentifier,
    "可识别票据编号",
    200
  );
  const identityKind = resolveInvoiceIdentityKind(
    input.invoiceIdentityKind,
    invoiceCode,
    invoiceNumber,
    externalIdentifier
  );
  const voucherType = identityKind === "other" && requireControlledVoucher
    ? requiredText("voucherType" in input ? input.voucherType : undefined, "受控凭证类型", 100)
    : null;
  if (requireControlledVoucher && identityKind === "other" && input.invoiceType !== "other") {
    throw new BadRequestException("其他受控凭证必须使用 other 凭证类型");
  }
  if (requireControlledVoucher && identityKind !== "other" && input.invoiceType === "other") {
    throw new BadRequestException("other 凭证类型只能用于其他受控凭证");
  }
  const identityPreimage = JSON.stringify(
    identityKind === "digital"
      ? ["invoice", 1, "digital", invoiceNumber]
      : identityKind === "traditional"
        ? ["invoice", 1, "code-number", invoiceCode, invoiceNumber]
        : ["invoice", 1, "external", voucherType, sellerTaxId, externalIdentifier]
  );
  const totalAmountCents = positiveMoney(
    input.totalAmountCents,
    "发票价税合计金额"
  );
  const taxExclusiveAmountCents = nonNegativeMoney(
    input.taxExclusiveAmountCents,
    "发票不含税金额"
  );
  const taxAmountCents = nonNegativeMoney(input.taxAmountCents, "发票税额");
  if (taxExclusiveAmountCents + taxAmountCents !== totalAmountCents) {
    throw new BadRequestException("发票不含税金额与税额之和必须等于价税合计金额");
  }
  const taxRateSnapshot = requireControlledVoucher
    ? fixedTaxRateSnapshot((input as CreateGlobalInvoiceDto).taxRateSnapshot)
    : null;
  return {
    identityKey: createHash("sha256")
      .update(identityPreimage, "utf8")
      .digest("hex"),
    identityKind,
    owningCompanyEntityId,
    direction: input.direction,
    invoiceType: input.invoiceType as VatInvoiceType | "other",
    voucherType,
    invoiceCode,
    invoiceNumber,
    externalIdentifier,
    issueDate: strictDateOnly(input.issueDate, "开票日期"),
    sellerName: requiredText(
      input.sellerName,
      "销售方名称",
      200
    ),
    sellerTaxId,
    buyerName: requiredText(
      input.buyerName,
      "购买方名称",
      200
    ),
    buyerTaxId,
    taxExclusiveAmountCents,
    taxAmountCents,
    taxRateSnapshot,
    totalAmountCents,
    fileId: requiredId(input.fileId, "请选择发票文件")
  };
}

function resolveInvoiceIdentityKind(
  requestedKind: CreateProcurementInvoiceDto["invoiceIdentityKind"],
  invoiceCode: string | null,
  invoiceNumber: string | null,
  externalIdentifier: string | null
): InvoiceIdentityKind {
  const inferredKind: InvoiceIdentityKind | null =
    invoiceCode && invoiceNumber
      ? "traditional"
      : externalIdentifier
        ? "other"
        : null;
  const kind = requestedKind ?? inferredKind;
  if (!kind) {
    if (invoiceCode || invoiceNumber) {
      throw new BadRequestException(
        "发票代码和号码必须同时填写；否则请填写可识别票据编号"
      );
    }
    throw new BadRequestException(
      "请填写发票代码和号码、20 位数电票号码或可识别票据编号"
    );
  }
  if (kind === "digital") {
    if (
      invoiceCode ||
      externalIdentifier ||
      !invoiceNumber ||
      !/^\d{20}$/u.test(invoiceNumber)
    ) {
      throw new BadRequestException(
        "数电票必须填写 20 位发票号码，且不能同时填写代码或其他凭证编号"
      );
    }
    return kind;
  }
  if (kind === "traditional") {
    if (!invoiceCode || !invoiceNumber || externalIdentifier) {
      throw new BadRequestException(
        "传统发票必须同时填写发票代码和号码，且不能填写其他凭证编号"
      );
    }
    return kind;
  }
  if (invoiceCode || invoiceNumber || !externalIdentifier) {
    throw new BadRequestException(
      "其他受控凭证只能填写可识别票据编号"
    );
  }
  return kind;
}

export async function prepareInvoiceLines(
  tx: Prisma.TransactionClient,
  inputLines: ProcurementInvoiceLineDto[],
  totalAmountCents: bigint
): Promise<PreparedInvoiceLine[]> {
  if (!Array.isArray(inputLines) || inputLines.length === 0) {
    throw new BadRequestException("发票至少需要一条明细");
  }
  const vatOptionIds = [
    ...new Set(
      inputLines.map((line) =>
        requiredId(line.vatRateOptionId, "请选择实际税率")
      )
    )
  ];
  const options = await tx.vatRateOption.findMany({
    where: { id: { in: vatOptionIds } }
  });
  const optionById = new Map(
    options.map((option) => [option.id, option])
  );
  if (optionById.size !== vatOptionIds.length) {
    throw new BadRequestException("发票明细包含不存在的税率选项");
  }

  const prepared = inputLines.map((line, index) => {
    const vatRateOptionId = requiredId(
      line.vatRateOptionId,
      "请选择实际税率"
    );
    const option = optionById.get(vatRateOptionId)!;
    const allocations = Array.isArray(line.allocations)
      ? line.allocations.map((allocation) =>
          prepareInvoiceAllocation(allocation)
        )
      : [];
    const duplicateTargets = new Set<string>();
    for (const allocation of allocations) {
      const key = `${allocation.procurementLineId}\u001f${
        allocation.paymentId ?? ""
      }`;
      if (duplicateTargets.has(key)) {
        throw new BadRequestException(
          "同一发票明细不能重复填写相同采购行和付款归属"
        );
      }
      duplicateTargets.add(key);
    }
    return {
      lineNo: index + 1,
      description: optionalText(line.description, 500),
      vatRateOptionId,
      vatRateValueSnapshot: option.rateValue,
      vatRateLabelSnapshot: option.label,
      taxInclusiveAmountCents: positiveMoney(
        line.taxInclusiveAmountCents,
        `第 ${index + 1} 条发票明细价税合计`
      ),
      allocations
    };
  });
  if (
    sumBigInt(
      prepared.map((line) => line.taxInclusiveAmountCents)
    ) !== totalAmountCents
  ) {
    throw new BadRequestException(
      "发票各明细价税合计必须等于发票总金额"
    );
  }
  if (
    prepared.every((line) => line.allocations.length === 0)
  ) {
    throw new BadRequestException(
      "本次至少填写一条发票分摊"
    );
  }
  for (const line of prepared) {
    if (
      sumBigInt(line.allocations.map((row) => row.amountCents)) >
      line.taxInclusiveAmountCents
    ) {
      throw new BadRequestException(
        `第 ${line.lineNo} 条发票明细分摊金额超过价税合计`
      );
    }
  }
  return prepared;
}

function prepareInvoiceAllocation(
  allocation: ProcurementInvoiceAllocationDto
): PreparedInvoiceAllocation {
  return {
    procurementLineId: requiredId(
      allocation.procurementLineId,
      "请选择采购明细"
    ),
    paymentId: optionalId(allocation.paymentId),
    amountCents: positiveMoney(
      allocation.amountCents,
      "发票分摊金额"
    )
  };
}

export function prepareConfirmationInput(input: {
  procurementLineId: string;
  paymentId?: string;
  amountCents: string;
  reason: string;
  proofFileId: string;
}) {
  return {
    procurementLineId: requiredId(
      input.procurementLineId,
      "请选择采购明细"
    ),
    paymentId: optionalId(input.paymentId),
    amountCents: positiveMoney(
      input.amountCents,
      "票据确认金额"
    ),
    reason: requiredText(
      input.reason,
      "票据确认原因",
      MAX_TEXT_LENGTH
    ),
    proofFileId: requiredId(
      input.proofFileId,
      "请上传替代证明"
    )
  };
}

export function assertSameInvoiceFacts(
  invoice: InvoiceRecordWithLines,
  header: InvoiceHeaderFacts,
  lines: PreparedInvoiceLine[],
  context: LockedContext
) {
  if (
    invoice.projectId !== context.procurement.projectId ||
    invoice.sourceBusinessType !==
      INVOICE_RECORD_SOURCE_BUSINESS_TYPE ||
    invoice.sourceBusinessId !== context.procurement.id ||
    invoice.sourceProcurementId !== context.procurement.id ||
    invoice.status !== "active" ||
    invoice.invoiceType !== header.invoiceType ||
    invoice.identityKind !== header.identityKind ||
    invoice.owningCompanyEntityId !== header.owningCompanyEntityId ||
    invoice.direction !== header.direction ||
    invoice.invoiceCode !== header.invoiceCode ||
    invoice.invoiceNumber !== header.invoiceNumber ||
    invoice.externalIdentifier !== header.externalIdentifier ||
    invoice.issueDate.getTime() !== header.issueDate.getTime() ||
    invoice.sellerName !== header.sellerName ||
    invoice.sellerTaxId !== header.sellerTaxId ||
    invoice.buyerName !== header.buyerName ||
    invoice.buyerTaxId !== header.buyerTaxId ||
    invoice.taxExclusiveAmountCents !== header.taxExclusiveAmountCents ||
    invoice.taxAmountCents !== header.taxAmountCents ||
    invoice.totalAmountCents !== header.totalAmountCents ||
    invoice.allocatableAmountCents !== header.totalAmountCents ||
    invoice.fileId !== header.fileId ||
    invoice.lines.length !== lines.length
  ) {
    throw new ConflictException(
      "该发票身份已用于不同的发票事实"
    );
  }
  for (const line of lines) {
    const existing = invoice.lines.find(
      (candidate) => candidate.lineNo === line.lineNo
    );
    if (
      !existing ||
      existing.description !== line.description ||
      existing.vatRateOptionId !== line.vatRateOptionId ||
      !existing.vatRateValueSnapshot.equals(
        line.vatRateValueSnapshot
      ) ||
      existing.vatRateLabelSnapshot !==
        line.vatRateLabelSnapshot ||
      existing.taxInclusiveAmountCents !==
        line.taxInclusiveAmountCents
    ) {
      throw new ConflictException(
        "该发票身份已用于不同的发票明细"
      );
    }
  }
}

export function invoiceMismatchReason(
  actualInvoiceType: string,
  actualRate: Prisma.Decimal,
  procurementLine: ProcurementLineLockRow
) {
  if (
    procurementLine.invoiceMode !== "invoice" ||
    !procurementLine.invoiceType ||
    !procurementLine.vatRateValueSnapshot
  ) {
    return "采购审批未冻结为有票明细";
  }
  if (actualInvoiceType !== procurementLine.invoiceType) {
    return "实际发票类型与采购审批冻结条件不一致";
  }
  if (
    !actualRate.equals(
      procurementLine.vatRateValueSnapshot
    )
  ) {
    return "实际税率与采购审批冻结条件不一致";
  }
  return null;
}

export type InvoiceRecordWithLines = {
  id: string;
  projectId: string | null;
  identityKey: string;
  identityKind: string;
  owningCompanyEntityId: string | null;
  direction: string | null;
  invoiceType: string;
  invoiceCode: string | null;
  invoiceNumber: string | null;
  externalIdentifier: string | null;
  issueDate: Date;
  sellerName: string;
  sellerTaxId: string | null;
  buyerName: string;
  buyerTaxId: string | null;
  taxExclusiveAmountCents: bigint | null;
  taxAmountCents: bigint | null;
  totalAmountCents: bigint;
  allocatableAmountCents: bigint;
  allocatedAmountCents: bigint;
  status: string;
  fileId: string;
  sourceBusinessType: string;
  sourceBusinessId: string;
  sourceProcurementId: string | null;
  lines: Array<{
    id: string;
    invoiceRecordId: string;
    lineNo: number;
    description: string | null;
    vatRateOptionId: string;
    vatRateValueSnapshot: Prisma.Decimal;
    vatRateLabelSnapshot: string;
    taxInclusiveAmountCents: bigint;
    allocatedAmountCents: bigint;
  }>;
};

export async function lockInvoiceByIdentity(
  tx: Prisma.TransactionClient,
  identityKey: string
): Promise<InvoiceRecordWithLines | null> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>(
    Prisma.sql`
        SELECT "id"
        FROM "InvoiceRecord"
        WHERE "identityKey" = ${identityKey}
        FOR UPDATE
      `
  );
  if (!rows[0]) return null;
  const record = await tx.invoiceRecord.findUnique({
    where: { id: rows[0].id }
  });
  if (!record) return null;
  return {
    ...record,
    lines: await tx.invoiceLine.findMany({
      where: { invoiceRecordId: record.id },
      orderBy: [{ lineNo: "asc" }, { id: "asc" }]
    })
  };
}

export async function createInvoiceRecord(
  tx: Prisma.TransactionClient,
  context: LockedContext,
  actorUserId: string,
  header: InvoiceHeaderFacts,
  lines: PreparedInvoiceLine[]
): Promise<InvoiceRecordWithLines> {
  const record = await tx.invoiceRecord.create({
    data: {
      projectId: context.procurement.projectId,
      identityKey: header.identityKey,
      identityKind: header.identityKind,
      owningCompanyEntityId: header.owningCompanyEntityId,
      direction: header.direction,
      invoiceType: header.invoiceType,
      invoiceCode: header.invoiceCode,
      invoiceNumber: header.invoiceNumber,
      externalIdentifier: header.externalIdentifier,
      issueDate: header.issueDate,
      sellerName: header.sellerName,
      sellerTaxId: header.sellerTaxId,
      buyerName: header.buyerName,
      buyerTaxId: header.buyerTaxId,
      taxExclusiveAmountCents: header.taxExclusiveAmountCents,
      taxAmountCents: header.taxAmountCents,
      totalAmountCents: header.totalAmountCents,
      allocatableAmountCents: header.totalAmountCents,
      fileId: header.fileId,
      uploadedByUserId: actorUserId,
      sourceBusinessType:
        INVOICE_RECORD_SOURCE_BUSINESS_TYPE,
      sourceBusinessId: context.procurement.id,
      sourceProcurementId: context.procurement.id
    }
  });
  const createdLines = [];
  for (const line of lines) {
    createdLines.push(
      await tx.invoiceLine.create({
        data: {
          projectId: context.procurement.projectId,
          invoiceRecordId: record.id,
          lineNo: line.lineNo,
          description: line.description,
          vatRateOptionId: line.vatRateOptionId,
          vatRateValueSnapshot:
            line.vatRateValueSnapshot,
          vatRateLabelSnapshot:
            line.vatRateLabelSnapshot,
          taxInclusiveAmountCents:
            line.taxInclusiveAmountCents
        }
      })
    );
  }
  return { ...record, lines: createdLines };
}

export function invoiceReadModel(invoice: InvoiceRecordWithLines) {
  return {
    id: invoice.id,
    projectId: invoice.projectId,
    invoiceType: invoice.invoiceType,
    identityKind: invoice.identityKind,
    owningCompanyEntityId: invoice.owningCompanyEntityId,
    direction: invoice.direction,
    invoiceCode: invoice.invoiceCode,
    invoiceNumber: invoice.invoiceNumber,
    externalIdentifier: invoice.externalIdentifier,
    issueDate: dateOnlyText(invoice.issueDate),
    sellerName: invoice.sellerName,
    sellerTaxId: invoice.sellerTaxId,
    buyerName: invoice.buyerName,
    buyerTaxId: invoice.buyerTaxId,
    taxExclusiveAmountCents:
      invoice.taxExclusiveAmountCents?.toString() ?? null,
    taxAmountCents: invoice.taxAmountCents?.toString() ?? null,
    totalAmountCents: invoice.totalAmountCents.toString(),
    allocatableAmountCents:
      invoice.allocatableAmountCents.toString(),
    allocatedAmountCents:
      invoice.allocatedAmountCents.toString(),
    status: invoice.status,
    fileId: invoice.fileId,
    lines: invoice.lines.map((line) => ({
      id: line.id,
      lineNo: line.lineNo,
      description: line.description,
      vatRateOptionId: line.vatRateOptionId,
      vatRateValue: line.vatRateValueSnapshot.toString(),
      vatRateLabel: line.vatRateLabelSnapshot,
      taxInclusiveAmountCents:
        line.taxInclusiveAmountCents.toString(),
      allocatedAmountCents:
        line.allocatedAmountCents.toString()
    }))
  };
}

export function confirmationReadModel(confirmation: {
  id: string;
  procurementLineId: string;
  paymentId: string | null;
  amountCents: bigint;
  reason: string;
  proofFileId: string;
  status: string;
  submittedByUserId: string;
  submittedAt: Date;
}) {
  return {
    id: confirmation.id,
    procurementLineId: confirmation.procurementLineId,
    paymentId: confirmation.paymentId,
    amountCents: confirmation.amountCents.toString(),
    reason: confirmation.reason,
    proofFileId: confirmation.proofFileId,
    status: confirmation.status,
    submittedByUserId: confirmation.submittedByUserId,
    submittedAt: confirmation.submittedAt.toISOString()
  };
}
