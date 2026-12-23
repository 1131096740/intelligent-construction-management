import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  ValidateNested
} from "class-validator";
import {
  BANK_FEE_CATEGORIES,
  BANK_FEE_ENTRY_MODES,
  BANK_FEE_OPENING_TREATMENTS,
  BANK_FEE_STATUSES,
  type BankFeeCategory,
  type BankFeeEntryMode,
  type BankFeeOpeningTreatment
} from "@jiangkong/shared-domain";

export const BANK_FEE_RECORD_STATUSES = ["draft", ...BANK_FEE_STATUSES] as const;

export type BankFeeRecordStatus = (typeof BANK_FEE_RECORD_STATUSES)[number];

export class BankFeeSourceAllocationInputDto {
  @IsString({ message: "资金来源批次标识格式不正确" })
  @IsNotEmpty({ message: "请选择资金来源批次" })
  @MaxLength(200, { message: "资金来源批次标识长度异常" })
  sourceBatchId!: string;

  @IsOptional()
  @IsString({ message: "来源扣减金额（元）请填写数字文本" })
  @MaxLength(40, { message: "来源扣减金额（元）长度异常" })
  amountYuan?: string;

  @IsOptional()
  @IsString({ message: "来源扣减金额（分）格式不正确" })
  @MaxLength(40, { message: "来源扣减金额（分）长度异常" })
  amountCents?: string;
}

export class RegisterBankFeeDto {
  @IsString({ message: "请选择我方公司对公资金账户" })
  @IsNotEmpty({ message: "请选择我方公司对公资金账户" })
  @MaxLength(200, { message: "资金账户选择异常，请刷新后重选" })
  scopeKey!: string;

  @IsOptional()
  @IsString({ message: "请选择原确认余额登记" })
  @MaxLength(200, { message: "原余额登记选择异常，请刷新后重选" })
  expectedRegistrationId?: string | null;

  @IsOptional()
  @IsIn(BANK_FEE_OPENING_TREATMENTS, {
    message: "请选择是否已含在当前核对余额内"
  })
  openingTreatment?: BankFeeOpeningTreatment;

  @IsString({ message: "提交凭据缺失，请保留原输入" })
  @Matches(/^\S+$/u, { message: "提交凭据异常，请保留输入后重试" })
  @MaxLength(100, { message: "提交凭据异常，请保留输入后重试" })
  idempotencyKey!: string;

  @IsIn(BANK_FEE_CATEGORIES, { message: "请选择银行扣费费用类别" })
  feeCategory!: BankFeeCategory;

  @IsString({ message: "请填写银行扣费金额（元），最多保留两位小数" })
  @IsNotEmpty({ message: "请填写银行扣费金额（元）" })
  @MaxLength(40, { message: "银行扣费金额长度异常" })
  amountYuan!: string;

  @IsString({ message: "请填写实际扣费日期" })
  @Matches(/^\d{4}-\d{2}-\d{2}$/u, {
    message: "实际扣费日期格式须为 YYYY-MM-DD"
  })
  occurredOn!: string;

  @IsString({ message: "请填写银行扣费摘要或核对说明" })
  @IsNotEmpty({ message: "请填写银行扣费摘要或核对说明" })
  @MaxLength(1000, { message: "扣费说明请控制在一千字以内" })
  evidenceReference!: string;

  @IsOptional()
  @IsString({ message: "凭证附件编号格式不正确" })
  @MaxLength(200, { message: "凭证附件编号格式不正确" })
  evidenceFileId?: string | null;

  @IsOptional()
  @IsString({ message: "备注说明请控制在五百字以内" })
  @MaxLength(500, { message: "备注说明请控制在五百字以内" })
  note?: string | null;

  @IsOptional()
  @IsArray({ message: "资金来源分摊须为明细数组" })
  @ArrayMaxSize(200, { message: "资金来源分摊最多支持两百条明细" })
  @ValidateNested({ each: true, message: "资金来源分摊明细格式不正确" })
  @Type(() => BankFeeSourceAllocationInputDto)
  feeSourceAllocations?: BankFeeSourceAllocationInputDto[];

  @IsOptional()
  @IsString({ message: "确认密码格式不正确" })
  @MaxLength(200, { message: "确认密码长度异常" })
  confirmationPassword?: string;
}

export class WithdrawBankFeeDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: "单据版本号异常，请刷新后重试" })
  @Min(1, { message: "单据版本号异常，请刷新后重试" })
  expectedRevision?: number;

  @IsOptional()
  @IsString({ message: "撤回原因请控制在五百字以内" })
  @MaxLength(500, { message: "撤回原因请控制在五百字以内" })
  reason?: string | null;

  @IsOptional()
  @IsString({ message: "撤回备注请控制在五百字以内" })
  @MaxLength(500, { message: "撤回备注请控制在五百字以内" })
  note?: string | null;
}

export class UpdateBankFeeDraftDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: "单据版本号异常，请刷新后重试" })
  @Min(1, { message: "单据版本号异常，请刷新后重试" })
  expectedRevision?: number;

  @IsString({ message: "请选择我方公司对公资金账户" })
  @IsNotEmpty({ message: "请选择我方公司对公资金账户" })
  @MaxLength(200, { message: "资金账户选择异常，请刷新后重选" })
  scopeKey!: string;

  @IsOptional()
  @IsIn(BANK_FEE_OPENING_TREATMENTS, {
    message: "请选择是否已含在当前核对余额内"
  })
  openingTreatment?: BankFeeOpeningTreatment;

  @IsIn(BANK_FEE_CATEGORIES, { message: "请选择银行扣费费用类别" })
  feeCategory!: BankFeeCategory;

  @IsString({ message: "请填写银行扣费金额（元），最多保留两位小数" })
  @IsNotEmpty({ message: "请填写银行扣费金额（元）" })
  @MaxLength(40, { message: "银行扣费金额长度异常" })
  amountYuan!: string;

  @IsString({ message: "请填写实际扣费日期" })
  @Matches(/^\d{4}-\d{2}-\d{2}$/u, {
    message: "实际扣费日期格式须为 YYYY-MM-DD"
  })
  occurredOn!: string;

  @IsString({ message: "请填写银行扣费摘要或核对说明" })
  @IsNotEmpty({ message: "请填写银行扣费摘要或核对说明" })
  @MaxLength(1000, { message: "扣费说明请控制在一千字以内" })
  evidenceReference!: string;

  @IsOptional()
  @IsString({ message: "凭证附件编号格式不正确" })
  @MaxLength(200, { message: "凭证附件编号格式不正确" })
  evidenceFileId?: string | null;

  @IsOptional()
  @IsString({ message: "备注说明请控制在五百字以内" })
  @MaxLength(500, { message: "备注说明请控制在五百字以内" })
  note?: string | null;

  @IsOptional()
  @IsArray({ message: "资金来源分摊须为明细数组" })
  @ArrayMaxSize(200, { message: "资金来源分摊最多支持两百条明细" })
  @ValidateNested({ each: true, message: "资金来源分摊明细格式不正确" })
  @Type(() => BankFeeSourceAllocationInputDto)
  feeSourceAllocations?: BankFeeSourceAllocationInputDto[];
}

export class ResubmitBankFeeDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: "单据版本号异常，请刷新后重试" })
  @Min(1, { message: "单据版本号异常，请刷新后重试" })
  expectedRevision?: number;

  @IsString({ message: "请选择我方公司对公资金账户" })
  @IsNotEmpty({ message: "请选择我方公司对公资金账户" })
  @MaxLength(200, { message: "资金账户选择异常，请刷新后重选" })
  scopeKey!: string;

  @IsOptional()
  @IsIn(BANK_FEE_OPENING_TREATMENTS, {
    message: "请选择是否已含在当前核对余额内"
  })
  openingTreatment?: BankFeeOpeningTreatment;

  @IsIn(BANK_FEE_CATEGORIES, { message: "请选择银行扣费费用类别" })
  feeCategory!: BankFeeCategory;

  @IsString({ message: "请填写银行扣费金额（元），最多保留两位小数" })
  @IsNotEmpty({ message: "请填写银行扣费金额（元）" })
  @MaxLength(40, { message: "银行扣费金额长度异常" })
  amountYuan!: string;

  @IsString({ message: "请填写实际扣费日期" })
  @Matches(/^\d{4}-\d{2}-\d{2}$/u, {
    message: "实际扣费日期格式须为 YYYY-MM-DD"
  })
  occurredOn!: string;

  @IsString({ message: "请填写银行扣费摘要或核对说明" })
  @IsNotEmpty({ message: "请填写银行扣费摘要或核对说明" })
  @MaxLength(1000, { message: "扣费说明请控制在一千字以内" })
  evidenceReference!: string;

  @IsOptional()
  @IsString({ message: "凭证附件编号格式不正确" })
  @MaxLength(200, { message: "凭证附件编号格式不正确" })
  evidenceFileId?: string | null;

  @IsOptional()
  @IsString({ message: "备注说明请控制在五百字以内" })
  @MaxLength(500, { message: "备注说明请控制在五百字以内" })
  note?: string | null;

  @IsOptional()
  @IsArray({ message: "资金来源分摊须为明细数组" })
  @ArrayMaxSize(200, { message: "资金来源分摊最多支持两百条明细" })
  @ValidateNested({ each: true, message: "资金来源分摊明细格式不正确" })
  @Type(() => BankFeeSourceAllocationInputDto)
  feeSourceAllocations?: BankFeeSourceAllocationInputDto[];
}

export class ConfirmBankFeeDto {
  @IsInt({ message: "单据版本号异常，请刷新后重试" })
  @Min(1, { message: "单据版本号异常，请刷新后重试" })
  expectedRevision!: number;

  @IsString({ message: "请填写财务主管复核意见" })
  @IsNotEmpty({ message: "请填写财务主管复核意见" })
  @MaxLength(500, { message: "复核意见请控制在五百字以内" })
  reviewNote!: string;

  @IsOptional()
  @IsString({ message: "复核凭据格式不正确" })
  @MaxLength(100, { message: "复核凭据格式不正确" })
  idempotencyKey?: string;
}

export class ReturnBankFeeDto {
  @IsInt({ message: "单据版本号异常，请刷新后重试" })
  @Min(1, { message: "单据版本号异常，请刷新后重试" })
  expectedRevision!: number;

  @IsString({ message: "请填写退回原因" })
  @IsNotEmpty({ message: "请填写退回原因" })
  @MaxLength(500, { message: "退回原因请控制在五百字以内" })
  returnReason!: string;
}

export class CancelBankFeeDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: "单据版本号异常，请刷新后重试" })
  @Min(1, { message: "单据版本号异常，请刷新后重试" })
  expectedRevision?: number;

  @IsOptional()
  @IsString({ message: "作废放弃原因请控制在五百字以内" })
  @MaxLength(500, { message: "作废放弃原因请控制在五百字以内" })
  cancelReason?: string | null;
}

export class ReverseBankFeeDto {
  @IsOptional()
  @IsString({ message: "请选择原确认余额登记" })
  @MaxLength(200, { message: "原余额登记选择异常，请刷新后重选" })
  expectedRegistrationId?: string | null;

  @IsString({ message: "冲销提交凭据缺失，请保留原输入" })
  @Matches(/^\S+$/u, { message: "冲销提交凭据异常，请保留输入后重试" })
  @MaxLength(100, { message: "冲销提交凭据异常，请保留输入后重试" })
  idempotencyKey!: string;

  @IsString({ message: "请填写冲销原因" })
  @IsNotEmpty({ message: "请填写冲销原因" })
  @MaxLength(500, { message: "冲销原因请控制在五百字以内" })
  reason!: string;

  @IsString({ message: "冲销作废必须输入本人当前密码二次确认" })
  @IsNotEmpty({ message: "冲销作废必须输入本人当前密码二次确认" })
  @MaxLength(200, { message: "确认密码长度异常" })
  confirmationPassword!: string;
}

export class ListBankFeesQueryDto {
  @IsOptional()
  @IsString({ message: "资金账户筛选参数不正确" })
  @MaxLength(200, { message: "资金账户筛选参数不正确" })
  scopeKey?: string;

  @IsOptional()
  @IsString({ message: "公司筛选参数不正确" })
  @MaxLength(200, { message: "公司筛选参数不正确" })
  companyEntityId?: string;

  @IsOptional()
  @IsIn(BANK_FEE_RECORD_STATUSES, { message: "单据状态筛选参数不正确" })
  status?: BankFeeRecordStatus;

  @IsOptional()
  @IsIn(BANK_FEE_ENTRY_MODES, { message: "登记来源筛选参数不正确" })
  entryMode?: BankFeeEntryMode;

  @IsOptional()
  @IsIn(BANK_FEE_OPENING_TREATMENTS, { message: "口径筛选参数不正确" })
  openingTreatment?: BankFeeOpeningTreatment;

  @IsOptional()
  @IsIn(BANK_FEE_CATEGORIES, { message: "费用类别筛选参数不正确" })
  feeCategory?: BankFeeCategory;

  @IsOptional()
  @IsString({ message: "开始日期筛选参数不正确" })
  @Matches(/^\d{4}-\d{2}-\d{2}$/u, {
    message: "开始日期格式须为 YYYY-MM-DD"
  })
  dateFrom?: string;

  @IsOptional()
  @IsString({ message: "结束日期筛选参数不正确" })
  @Matches(/^\d{4}-\d{2}-\d{2}$/u, {
    message: "结束日期格式须为 YYYY-MM-DD"
  })
  dateTo?: string;

  @IsOptional()
  @IsString({ message: "年度筛选参数不正确" })
  @Matches(/^\d{4}$/u, { message: "年度格式须为四位年份" })
  year?: string;

  @IsOptional()
  @IsIn(["true", "false"], { message: "是否包含已冲销参数不正确" })
  includeReversed?: "true" | "false";
}

export class BankFeeSummaryQueryDto {
  @IsOptional()
  @IsString({ message: "年度筛选参数不正确" })
  @Matches(/^\d{4}$/u, { message: "年度格式须为四位年份" })
  year?: string;

  @IsOptional()
  @IsString({ message: "开始日期筛选参数不正确" })
  @Matches(/^\d{4}-\d{2}-\d{2}$/u, {
    message: "开始日期格式须为 YYYY-MM-DD"
  })
  dateFrom?: string;

  @IsOptional()
  @IsString({ message: "结束日期筛选参数不正确" })
  @Matches(/^\d{4}-\d{2}-\d{2}$/u, {
    message: "结束日期格式须为 YYYY-MM-DD"
  })
  dateTo?: string;

  @IsOptional()
  @IsString({ message: "公司筛选参数不正确" })
  @MaxLength(200, { message: "公司筛选参数不正确" })
  companyEntityId?: string;

  @IsOptional()
  @IsString({ message: "资金账户筛选参数不正确" })
  @MaxLength(200, { message: "资金账户筛选参数不正确" })
  scopeKey?: string;

  @IsOptional()
  @IsIn(BANK_FEE_CATEGORIES, { message: "费用类别筛选参数不正确" })
  feeCategory?: BankFeeCategory;

  @IsOptional()
  @IsIn(["true", "false"], { message: "是否包含核对日前历史参数不正确" })
  includeIncludedInOpening?: "true" | "false";
}
