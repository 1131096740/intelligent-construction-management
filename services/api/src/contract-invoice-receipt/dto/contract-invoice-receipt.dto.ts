import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min
} from "class-validator";

export const CONTRACT_INVOICE_RECEIPT_ENTRY_KINDS = ["receipt", "red_offset"] as const;
export type ContractInvoiceReceiptEntryKind = (typeof CONTRACT_INVOICE_RECEIPT_ENTRY_KINDS)[number];

export const CONTRACT_INVOICE_RECEIPT_TYPES = [
  "vat_special",
  "vat_general",
  "other_receipt"
] as const;
export type ContractInvoiceReceiptType = (typeof CONTRACT_INVOICE_RECEIPT_TYPES)[number];

export class CreateContractInvoiceReceiptDto {
  @IsOptional()
  @IsIn(CONTRACT_INVOICE_RECEIPT_ENTRY_KINDS, {
    message: "单据类型仅支持收票登记（receipt）或红冲收票（red_offset）"
  })
  entryKind?: ContractInvoiceReceiptEntryKind;

  @IsOptional()
  @IsIn(CONTRACT_INVOICE_RECEIPT_TYPES, {
    message: "发票类型仅支持专票（vat_special）、普票（vat_general）或其他票据（other_receipt）"
  })
  invoiceType?: ContractInvoiceReceiptType;

  @IsOptional()
  @IsString({ message: "发票号码必须为文本" })
  @MaxLength(100, { message: "发票号码不能超过 100 个字符" })
  invoiceNumber?: string | null;

  @IsString({ message: "开票日期必须为文本" })
  @Matches(/^\d{4}-\d{2}-\d{2}$/u, { message: "开票日期格式必须为 YYYY-MM-DD" })
  invoiceDate!: string;

  @IsString({ message: "含税金额（分）必须为整数字符串" })
  @IsNotEmpty({ message: "请填写含税金额" })
  amountCents!: string;

  @IsOptional()
  @IsInt({ message: "税率（基点）必须为整数" })
  @Min(0, { message: "税率不能小于 0" })
  @Max(10000, { message: "税率不能超过 100%" })
  taxRateBps?: number | null;

  @IsOptional()
  @IsString({ message: "税额（分）必须为整数字符串" })
  taxAmountCents?: string | null;

  @IsOptional()
  @IsString({ message: "销方名称必须为文本" })
  @MaxLength(200, { message: "销方名称不能超过 200 字" })
  sellerName?: string | null;

  @IsOptional()
  @IsString({ message: "备注说明必须为文本" })
  @MaxLength(500, { message: "备注说明不能超过 500 字" })
  note?: string | null;

  @IsOptional()
  @IsUUID("4", { message: "附件编号格式不正确" })
  attachmentFileId?: string | null;

  @IsOptional()
  @IsUUID("4", { message: "被红冲原收票单编号格式不正确" })
  reversesReceiptId?: string | null;
}

export class VoidContractInvoiceReceiptDto {
  @IsString({ message: "作废原因必须为文本" })
  @IsNotEmpty({ message: "请填写作废原因" })
  @MaxLength(500, { message: "作废原因不能超过 500 字" })
  voidReason!: string;
}
