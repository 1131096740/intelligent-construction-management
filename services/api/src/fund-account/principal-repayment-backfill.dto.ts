import {
  PRINCIPAL_BACKFILL_RECORD_STATUSES,
  PRINCIPAL_CONTRIBUTOR_KINDS,
  type PrincipalBackfillRecordStatus,
  type PrincipalContributorKind
} from "@jiangkong/shared-domain";
import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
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

export const PRINCIPAL_REPAYMENT_PAYMENT_CHANNELS = [
  "public_cash",
  "company",
  "external_channel"
] as const;
export type PrincipalRepaymentPaymentChannel =
  (typeof PRINCIPAL_REPAYMENT_PAYMENT_CHANNELS)[number];

export const PRINCIPAL_REPAYMENT_OPENING_TREATMENTS = [
  "post_opening_deduct",
  "included_in_opening"
] as const;
export type PrincipalRepaymentOpeningTreatment =
  (typeof PRINCIPAL_REPAYMENT_OPENING_TREATMENTS)[number];

export const PRINCIPAL_REPAYMENT_BACKFILL_STATUSES = PRINCIPAL_BACKFILL_RECORD_STATUSES;
export type PrincipalRepaymentBackfillStatus = PrincipalBackfillRecordStatus;

export const PRINCIPAL_REPAYMENT_BACKFILL_FILTER_STATUSES = [
  "draft",
  ...PRINCIPAL_BACKFILL_RECORD_STATUSES
] as const;
export type PrincipalRepaymentBackfillFilterStatus =
  (typeof PRINCIPAL_REPAYMENT_BACKFILL_FILTER_STATUSES)[number];

export const PRINCIPAL_REPAYMENT_CONTRIBUTOR_KINDS = PRINCIPAL_CONTRIBUTOR_KINDS;
export type PrincipalRepaymentContributorKind = PrincipalContributorKind;

export class PrincipalRepaymentBackfillSourceAllocationDto {
  @IsString({ message: "请选择资金来源批次" })
  @IsNotEmpty({ message: "请选择资金来源批次" })
  @MaxLength(200, { message: "资金来源批次编号异常" })
  sourceBatchId!: string;

  @IsString({ message: "请填写来源分摊金额（最多四位小数）" })
  @IsNotEmpty({ message: "请填写来源分摊金额（最多四位小数）" })
  @MaxLength(40, { message: "来源分摊金额格式不正确" })
  amountYuan!: string;
}

export class CreatePrincipalRepaymentBackfillDto {
  @IsString({ message: "提交凭据缺失，请保留原输入" })
  @Matches(/^\S+$/u, { message: "提交凭据异常，请保留输入后重试" })
  @MaxLength(100, { message: "提交凭据异常，请保留输入后重试" })
  idempotencyKey!: string;

  @IsIn(PRINCIPAL_REPAYMENT_CONTRIBUTOR_KINDS, { message: "请选择有效的原出资方类型" })
  contributorKind!: PrincipalRepaymentContributorKind;

  @IsOptional()
  @IsString({ message: "请从列表选择原出资方" })
  @MaxLength(200, { message: "出资方选择异常，请刷新后重选" })
  contributorId?: string | null;

  @IsOptional()
  @IsString({ message: "请填写原出资方姓名或名称" })
  @MaxLength(200, { message: "出资方名称请控制在二百字以内" })
  contributorName?: string | null;

  @IsString({ message: "归还金额请填写数字文本，最多保留四位小数" })
  @IsNotEmpty({ message: "请填写归还金额" })
  @MaxLength(40, { message: "归还金额格式不正确" })
  amountYuan!: string;

  @Matches(/^\d{4}-\d{2}-\d{2}$/u, { message: "请填写实际付款日期" })
  paidOn!: string;

  @IsIn(PRINCIPAL_REPAYMENT_PAYMENT_CHANNELS, { message: "请选择有效的付款渠道" })
  paymentChannel!: PrincipalRepaymentPaymentChannel;

  @IsIn(PRINCIPAL_REPAYMENT_OPENING_TREATMENTS, {
    message: "请选择是否已含在当前核对余额内"
  })
  openingTreatment!: PrincipalRepaymentOpeningTreatment;

  @IsOptional()
  @IsString({ message: "请选择有效的付款资金账户" })
  @MaxLength(200, { message: "付款资金账户选择异常，请刷新后重选" })
  scopeKey?: string | null;

  @IsOptional()
  @IsString({ message: "请选择原确认余额登记" })
  @MaxLength(200, { message: "原余额登记选择异常，请刷新后重选" })
  expectedRegistrationId?: string | null;

  @IsOptional()
  @IsString({ message: "请填写非系统登记渠道说明" })
  @MaxLength(200, { message: "外部付款渠道说明请控制在二百字以内" })
  externalChannelLabel?: string | null;

  @IsOptional()
  @IsArray({ message: "资金来源分摊格式不正确" })
  @ArrayMaxSize(100, { message: "资金来源分摊最多支持一百项" })
  @ValidateNested({ each: true })
  @Type(() => PrincipalRepaymentBackfillSourceAllocationDto)
  sourceAllocations?: PrincipalRepaymentBackfillSourceAllocationDto[];

  @IsBoolean({ message: "请明确是否由原出资方指定第三方代收" })
  thirdPartyPayeeEnabled!: boolean;

  @IsOptional()
  @IsString({ message: "请填写实际收款方名称" })
  @MaxLength(200, { message: "实际收款方名称请控制在二百字以内" })
  actualPayeeName?: string | null;

  @IsOptional()
  @IsString({ message: "请填写第三方代收依据" })
  @MaxLength(500, { message: "第三方代收依据请控制在五百字以内" })
  thirdPartyPayeeBasis?: string | null;

  @IsString({ message: "请填写实际付款核对依据" })
  @IsNotEmpty({ message: "请填写实际付款核对依据" })
  @MaxLength(1000, { message: "核对依据请控制在一千字以内" })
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
  @IsString({ message: "确认密码格式不正确" })
  @MaxLength(200, { message: "确认密码长度异常" })
  confirmationPassword?: string;
}

export class ResubmitPrincipalRepaymentBackfillDto {
  @IsInt({ message: "单据版本号异常，请刷新后重试" })
  @Min(1, { message: "单据版本号异常，请刷新后重试" })
  expectedRevision!: number;

  @IsIn(PRINCIPAL_REPAYMENT_CONTRIBUTOR_KINDS, { message: "请选择有效的原出资方类型" })
  contributorKind!: PrincipalRepaymentContributorKind;

  @IsOptional()
  @IsString({ message: "请从列表选择原出资方" })
  @MaxLength(200, { message: "出资方选择异常，请刷新后重选" })
  contributorId?: string | null;

  @IsOptional()
  @IsString({ message: "请填写原出资方姓名或名称" })
  @MaxLength(200, { message: "出资方名称请控制在二百字以内" })
  contributorName?: string | null;

  @IsString({ message: "归还金额请填写数字文本，最多保留四位小数" })
  @IsNotEmpty({ message: "请填写归还金额" })
  @MaxLength(40, { message: "归还金额格式不正确" })
  amountYuan!: string;

  @Matches(/^\d{4}-\d{2}-\d{2}$/u, { message: "请填写实际付款日期" })
  paidOn!: string;

  @IsIn(PRINCIPAL_REPAYMENT_PAYMENT_CHANNELS, { message: "请选择有效的付款渠道" })
  paymentChannel!: PrincipalRepaymentPaymentChannel;

  @IsIn(PRINCIPAL_REPAYMENT_OPENING_TREATMENTS, {
    message: "请选择是否已含在当前核对余额内"
  })
  openingTreatment!: PrincipalRepaymentOpeningTreatment;

  @IsOptional()
  @IsString({ message: "请选择有效的付款资金账户" })
  @MaxLength(200, { message: "付款资金账户选择异常，请刷新后重选" })
  scopeKey?: string | null;

  @IsOptional()
  @IsString({ message: "请选择原确认余额登记" })
  @MaxLength(200, { message: "原余额登记选择异常，请刷新后重选" })
  expectedRegistrationId?: string | null;

  @IsOptional()
  @IsString({ message: "请填写非系统登记渠道说明" })
  @MaxLength(200, { message: "外部付款渠道说明请控制在二百字以内" })
  externalChannelLabel?: string | null;

  @IsOptional()
  @IsArray({ message: "资金来源分摊格式不正确" })
  @ArrayMaxSize(100, { message: "资金来源分摊最多支持一百项" })
  @ValidateNested({ each: true })
  @Type(() => PrincipalRepaymentBackfillSourceAllocationDto)
  sourceAllocations?: PrincipalRepaymentBackfillSourceAllocationDto[];

  @IsBoolean({ message: "请明确是否由原出资方指定第三方代收" })
  thirdPartyPayeeEnabled!: boolean;

  @IsOptional()
  @IsString({ message: "请填写实际收款方名称" })
  @MaxLength(200, { message: "实际收款方名称请控制在二百字以内" })
  actualPayeeName?: string | null;

  @IsOptional()
  @IsString({ message: "请填写第三方代收依据" })
  @MaxLength(500, { message: "第三方代收依据请控制在五百字以内" })
  thirdPartyPayeeBasis?: string | null;

  @IsString({ message: "请填写实际付款核对依据" })
  @IsNotEmpty({ message: "请填写实际付款核对依据" })
  @MaxLength(1000, { message: "核对依据请控制在一千字以内" })
  evidenceReference!: string;

  @IsOptional()
  @IsString({ message: "凭证附件编号格式不正确" })
  @MaxLength(200, { message: "凭证附件编号格式不正确" })
  evidenceFileId?: string | null;

  @IsOptional()
  @IsString({ message: "备注说明请控制在五百字以内" })
  @MaxLength(500, { message: "备注说明请控制在五百字以内" })
  note?: string | null;
}

export class ConfirmPrincipalRepaymentBackfillDto {
  @IsInt({ message: "单据版本号异常，请刷新后重试" })
  @Min(1, { message: "单据版本号异常，请刷新后重试" })
  expectedRevision!: number;

  @IsString({ message: "请填写财务主管复核意见" })
  @IsNotEmpty({ message: "请填写财务主管复核意见" })
  @MaxLength(500, { message: "复核意见请控制在五百字以内" })
  reviewNote!: string;

  @IsOptional()
  @IsString({ message: "请选择原确认余额登记" })
  @MaxLength(200, { message: "原余额登记选择异常，请刷新后重选" })
  expectedRegistrationId?: string | null;

  @IsOptional()
  @IsArray({ message: "资金来源分摊格式不正确" })
  @ArrayMaxSize(100, { message: "资金来源分摊最多支持一百项" })
  @ValidateNested({ each: true })
  @Type(() => PrincipalRepaymentBackfillSourceAllocationDto)
  sourceAllocations?: PrincipalRepaymentBackfillSourceAllocationDto[];

  @IsOptional()
  @IsString({ message: "确认密码格式不正确" })
  @MaxLength(200, { message: "确认密码长度异常" })
  confirmationPassword?: string;

  @IsOptional()
  @IsString({ message: "复核凭据格式不正确" })
  @MaxLength(100, { message: "复核凭据格式不正确" })
  idempotencyKey?: string;
}

export class ReturnPrincipalRepaymentBackfillDto {
  @IsInt({ message: "单据版本号异常，请刷新后重试" })
  @Min(1, { message: "单据版本号异常，请刷新后重试" })
  expectedRevision!: number;

  @IsString({ message: "请填写退回原因" })
  @IsNotEmpty({ message: "请填写退回原因" })
  @MaxLength(500, { message: "退回原因请控制在五百字以内" })
  returnReason!: string;
}

export class WithdrawPrincipalRepaymentBackfillDto {
  @IsOptional()
  @IsString({ message: "撤回原因格式不正确" })
  @MaxLength(500, { message: "撤回原因请控制在五百字以内" })
  reason?: string;

  @IsOptional()
  @IsString({ message: "撤回说明格式不正确" })
  @MaxLength(500, { message: "撤回说明请控制在五百字以内" })
  note?: string;
}

export class UpdatePrincipalRepaymentBackfillDraftDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: "单据版本号异常，请刷新后重试" })
  @Min(1, { message: "单据版本号异常，请刷新后重试" })
  expectedRevision?: number;

  @IsIn(PRINCIPAL_REPAYMENT_CONTRIBUTOR_KINDS, { message: "请选择有效的原出资方类型" })
  contributorKind!: PrincipalRepaymentContributorKind;

  @IsOptional()
  @IsString({ message: "请从列表选择原出资方" })
  @MaxLength(200, { message: "出资方选择异常，请刷新后重选" })
  contributorId?: string | null;

  @IsOptional()
  @IsString({ message: "请填写原出资方姓名或名称" })
  @MaxLength(200, { message: "出资方名称请控制在二百字以内" })
  contributorName?: string | null;

  @IsString({ message: "归还金额请填写数字文本，最多保留四位小数" })
  @IsNotEmpty({ message: "请填写归还金额" })
  @MaxLength(40, { message: "归还金额格式不正确" })
  amountYuan!: string;

  @Matches(/^\d{4}-\d{2}-\d{2}$/u, { message: "请填写实际付款日期" })
  paidOn!: string;

  @IsIn(PRINCIPAL_REPAYMENT_PAYMENT_CHANNELS, { message: "请选择有效的付款渠道" })
  paymentChannel!: PrincipalRepaymentPaymentChannel;

  @IsIn(PRINCIPAL_REPAYMENT_OPENING_TREATMENTS, {
    message: "请选择是否已含在当前核对余额内"
  })
  openingTreatment!: PrincipalRepaymentOpeningTreatment;

  @IsOptional()
  @IsString({ message: "请选择有效的付款资金账户" })
  @MaxLength(200, { message: "付款资金账户选择异常，请刷新后重选" })
  scopeKey?: string | null;

  @IsOptional()
  @IsString({ message: "请选择原确认余额登记" })
  @MaxLength(200, { message: "原余额登记选择异常，请刷新后重选" })
  expectedRegistrationId?: string | null;

  @IsOptional()
  @IsString({ message: "请填写非系统登记渠道说明" })
  @MaxLength(200, { message: "外部付款渠道说明请控制在二百字以内" })
  externalChannelLabel?: string | null;

  @IsOptional()
  @IsArray({ message: "资金来源分摊格式不正确" })
  @ArrayMaxSize(100, { message: "资金来源分摊最多支持一百项" })
  @ValidateNested({ each: true })
  @Type(() => PrincipalRepaymentBackfillSourceAllocationDto)
  sourceAllocations?: PrincipalRepaymentBackfillSourceAllocationDto[];

  @IsBoolean({ message: "请明确是否由原出资方指定第三方代收" })
  thirdPartyPayeeEnabled!: boolean;

  @IsOptional()
  @IsString({ message: "请填写实际收款方名称" })
  @MaxLength(200, { message: "实际收款方名称请控制在二百字以内" })
  actualPayeeName?: string | null;

  @IsOptional()
  @IsString({ message: "请填写第三方代收依据" })
  @MaxLength(500, { message: "第三方代收依据请控制在五百字以内" })
  thirdPartyPayeeBasis?: string | null;

  @IsString({ message: "请填写实际付款核对依据" })
  @IsNotEmpty({ message: "请填写实际付款核对依据" })
  @MaxLength(1000, { message: "核对依据请控制在一千字以内" })
  evidenceReference!: string;

  @IsOptional()
  @IsString({ message: "凭证附件编号格式不正确" })
  @MaxLength(200, { message: "凭证附件编号格式不正确" })
  evidenceFileId?: string | null;

  @IsOptional()
  @IsString({ message: "备注说明请控制在五百字以内" })
  @MaxLength(500, { message: "备注说明请控制在五百字以内" })
  note?: string | null;
}

export class CancelPrincipalRepaymentBackfillDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: "单据版本号异常，请刷新后重试" })
  @Min(1, { message: "单据版本号异常，请刷新后重试" })
  expectedRevision?: number;

  @IsOptional()
  @IsString({ message: "作废放弃原因格式不正确" })
  @MaxLength(500, { message: "作废放弃原因请控制在五百字以内" })
  cancelReason?: string;

  @IsOptional()
  @IsString({ message: "作废放弃原因格式不正确" })
  @MaxLength(500, { message: "作废放弃原因请控制在五百字以内" })
  reason?: string;

  @IsOptional()
  @IsString({ message: "作废放弃说明格式不正确" })
  @MaxLength(500, { message: "作废放弃说明请控制在五百字以内" })
  note?: string;
}

export class ReversePrincipalRepaymentBackfillDto {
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

export class ListPrincipalRepaymentBackfillsQueryDto {
  @IsOptional()
  @IsIn(PRINCIPAL_REPAYMENT_BACKFILL_FILTER_STATUSES, { message: "单据状态筛选参数不正确" })
  status?: PrincipalRepaymentBackfillFilterStatus;

  @IsOptional()
  @IsIn(PRINCIPAL_REPAYMENT_PAYMENT_CHANNELS, { message: "付款渠道筛选参数不正确" })
  paymentChannel?: PrincipalRepaymentPaymentChannel;

  @IsOptional()
  @IsIn(PRINCIPAL_REPAYMENT_OPENING_TREATMENTS, { message: "余额口径筛选参数不正确" })
  openingTreatment?: PrincipalRepaymentOpeningTreatment;

  @IsOptional()
  @IsString({ message: "资金账户筛选参数不正确" })
  @MaxLength(200, { message: "资金账户筛选参数不正确" })
  scopeKey?: string;

  @IsOptional()
  @IsString({ message: "出资方筛选参数不正确" })
  @MaxLength(300, { message: "出资方筛选参数不正确" })
  contributorKey?: string;

  @IsOptional()
  @IsIn(["true", "false"], { message: "是否包含已冲销参数不正确" })
  includeReversed?: "true" | "false";

  @IsOptional()
  @IsString({ message: "关键字筛选参数不正确" })
  @MaxLength(120, { message: "关键字筛选参数不正确" })
  keyword?: string;
}

export class ContributorPrincipalPreviewQueryDto {
  @IsString({ message: "请选择原出资方" })
  @IsNotEmpty({ message: "请选择原出资方" })
  @MaxLength(300, { message: "出资方标识格式不正确" })
  contributorKey!: string;

  @IsOptional()
  @IsString({ message: "补录金额请填写数字文本，最多保留四位小数" })
  @MaxLength(40, { message: "补录金额格式不正确" })
  amountYuan?: string;

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/u, { message: "请填写有效的实际付款日期" })
  paidOn?: string;

  @IsOptional()
  @IsString({ message: "单据编号格式不正确" })
  @MaxLength(200, { message: "单据编号格式不正确" })
  excludeBackfillId?: string;
}
