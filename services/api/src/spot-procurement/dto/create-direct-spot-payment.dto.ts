import { Type } from "class-transformer";
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsOptional,
  MaxLength,
  ValidateIf,
  ValidateNested
} from "class-validator";
import {
  SPOT_PROCUREMENT_PAYMENT_METHODS,
  type SpotProcurementPaymentMethod
} from "@jiangkong/shared-domain";
import {
  IsCanonicalMoneyText,
  IsOptionalNonBlankText
} from "../../validation/static-field-validation";
import {
  SpotProcurementPaymentAttachmentDto,
  SpotProcurementPaymentChannelDto
} from "./update-spot-procurement-payment-draft.dto";

export class DirectSpotPaymentLineDto {
  @IsOptionalNonBlankText({
    typeMessage: "采购材料名称必须是文字",
    blankMessage: "请填写采购材料名称"
  })
  materialName!: string;

  @IsOptional()
  specification?: string | null;

  @IsOptional()
  unit?: string | null;

  @IsOptional()
  quantity?: string | null;

  @IsOptional()
  unitPrice?: string | null;

  @IsOptional()
  amountCents?: string | null;

  @IsOptional()
  note?: string | null;
}

export class CreateDirectSpotPaymentDto {
  @IsCanonicalMoneyText({
    typeMessage: "本次付款申请金额必须是字符串分值",
    formatMessage: "本次付款申请金额必须按分填写为正整数"
  })
  requestedAmountCents!: string;

  @IsIn(["company_direct"], { message: "零采直接付款仅支持直接付款给商家；经办人垫付或使用备用金请走员工垫付报销" })
  paymentType!: "company_direct";

  @IsOptionalNonBlankText({
    typeMessage: "实际商家名称必须是文字",
    blankMessage: "请填写实际商家名称"
  })
  merchantName!: string;

  @IsOptional()
  payeeName?: string | null;

  @IsOptional()
  merchantPayeeMismatchNote?: string | null;

  @ValidateIf((_object, value) => value !== undefined && value !== null)
  @IsIn(["company", "public_cash", "pending"], { message: "付款主体类型不正确" })
  payerAccountKind?: "company" | "public_cash" | "pending";

  @IsOptional()
  payerCompanyEntityId?: string | null;

  @IsOptional()
  paymentNote?: string | null;

  @IsArray({ message: "拟付款方式必须是数组" })
  @ArrayMinSize(1, { message: "请至少选择一种拟付款方式" })
  @IsIn(SPOT_PROCUREMENT_PAYMENT_METHODS, {
    each: true,
    message: "拟付款方式不正确"
  })
  paymentMethods!: SpotProcurementPaymentMethod[];

  @IsArray({ message: "收款渠道必须是数组" })
  @ArrayMinSize(1, { message: "请至少填写一个收款渠道" })
  @ValidateNested({ each: true, message: "每个收款渠道必须是对象" })
  @Type(() => SpotProcurementPaymentChannelDto)
  channels!: SpotProcurementPaymentChannelDto[];

  @IsOptional()
  @IsArray({ message: "实际采购明细必须是数组" })
  @ValidateNested({ each: true, message: "每条实际采购明细必须是对象" })
  @Type(() => DirectSpotPaymentLineDto)
  actualLines?: DirectSpotPaymentLineDto[];

  @IsOptional()
  @IsArray({ message: "付款依据附件必须是数组" })
  @ValidateNested({ each: true, message: "每个付款依据附件必须是对象" })
  @Type(() => SpotProcurementPaymentAttachmentDto)
  attachments?: SpotProcurementPaymentAttachmentDto[];

  @IsOptional()
  @IsBoolean({ message: "是否立即提交审批必须是布尔值" })
  submitImmediately?: boolean;

  @IsOptional()
  @IsOptionalNonBlankText({
    typeMessage: "防重请求键必须是文字",
    blankMessage: "防重请求键不能为空白"
  })
  @MaxLength(128, { message: "防重请求键不能超过 128 个字符" })
  clientRequestKey?: string;

  @IsOptional()
  @IsBoolean({ message: "重复金额确认标志必须是布尔值" })
  confirmDuplicateSubmit?: boolean;
}
