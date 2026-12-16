import { IsDateString, IsIn, IsNotEmpty, IsOptional, IsString, Matches, MaxLength, ValidateIf } from "class-validator";
import {
  FUND_RECEIPT_OPENING_TREATMENTS,
  type FundReceiptOpeningTreatment
} from "../../fund-account/fund-receipt-opening-policy";

export class RecordProjectOwnerPaymentDto {
  @IsString({ message: "业主名称必须是文字" })
  @IsNotEmpty({ message: "请填写业主名称" })
  @MaxLength(200, { message: "业主名称最多 200 字" })
  ownerName!: string;

  @IsDateString({ strict: true }, { message: "业主付款日期格式不正确" })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: "请选择业主付款日期" })
  paidAt!: string;

  @Matches(/^(?:0|[1-9][0-9]{0,17})(?:\.[0-9]{1,2})?$/, {
    message: "业主付款金额须为大于零的有效金额，最多两位小数"
  })
  amountYuan!: string;

  @IsOptional()
  @IsString({ message: "期次说明必须是文字" })
  @MaxLength(100, { message: "期次说明最多 100 字" })
  periodLabel?: string;

  @IsOptional()
  @IsString({ message: "备注必须是文字" })
  @MaxLength(500, { message: "备注最多 500 字" })
  remark?: string;

  @IsString({ message: "到账凭证格式不正确" })
  @IsNotEmpty({ message: "请上传业主付款到账凭证" })
  voucherFileId!: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsString({ message: "核对文字依据必须是文字" })
  @MaxLength(500, { message: "核对文字依据最多 500 字" })
  evidenceReference?: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsIn(FUND_RECEIPT_OPENING_TREATMENTS, { message: "资金账户联动方式不正确" })
  fundOpeningTreatment?: FundReceiptOpeningTreatment;

  @IsString({ message: "登录密码格式不正确" })
  @IsNotEmpty({ message: "请输入当前登录密码" })
  confirmationPassword!: string;

  @IsString({ message: "登记请求格式不正确，请刷新后重试" })
  @IsNotEmpty({ message: "登记请求缺少编号，请刷新后重试" })
  @MaxLength(128, { message: "登记请求编号过长，请刷新后重试" })
  idempotencyKey!: string;
}
