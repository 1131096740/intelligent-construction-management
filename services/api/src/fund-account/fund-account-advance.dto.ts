import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min
} from "class-validator";
import {
  FUND_RECEIPT_OPENING_TREATMENTS,
  type FundReceiptOpeningTreatment
} from "./fund-receipt-opening-policy";

export const FUND_ADVANCE_STATUSES = [
  "draft",
  "pending_review",
  "returned",
  "confirmed",
  "reversed",
  "cancelled"
] as const;
export type FundAdvanceStatus = (typeof FUND_ADVANCE_STATUSES)[number];

export const FUND_ADVANCE_CONTRIBUTOR_KINDS = [
  "company",
  "construction_enterprise",
  "person",
  "other",
  "unknown"
] as const;
export type FundAdvanceContributorKind =
  (typeof FUND_ADVANCE_CONTRIBUTOR_KINDS)[number];

export const FUND_ADVANCE_HISTORICAL_REPAYMENT_STATUSES = [
  "unrepaid",
  "partial",
  "full"
] as const;
export type FundAdvanceHistoricalRepaymentStatus =
  (typeof FUND_ADVANCE_HISTORICAL_REPAYMENT_STATUSES)[number];

export class RegisterFundAccountAdvanceDto {
  @IsString({ message: "请选择公司资金或公共现金" })
  @MaxLength(200, { message: "账户选择异常，请刷新后重选" })
  scopeKey!: string;

  @IsOptional()
  @IsString({ message: "请选择原确认登记" })
  @MaxLength(200, { message: "原登记选择异常，请刷新后重选" })
  expectedRegistrationId?: string | null;

  @IsOptional()
  @IsIn(FUND_RECEIPT_OPENING_TREATMENTS, {
    message: "请选择是否已含在当前核对余额内"
  })
  openingTreatment?: FundReceiptOpeningTreatment;

  @IsString({ message: "提交凭据缺失，请保留原输入" })
  @Matches(/^\S+$/u, { message: "提交凭据异常，请保留输入后重试" })
  @MaxLength(100, { message: "提交凭据异常，请保留输入后重试" })
  idempotencyKey!: string;

  @IsIn(FUND_ADVANCE_CONTRIBUTOR_KINDS, { message: "请选择实际出资方类型" })
  contributorKind!: FundAdvanceContributorKind;

  @IsOptional()
  @IsString({ message: "请从列表选择实际出资方" })
  @MaxLength(200, { message: "出资方选择异常，请刷新后重选" })
  contributorId?: string | null;

  @IsOptional()
  @IsString({ message: "请填写实际出资方姓名或名称" })
  @MaxLength(200, { message: "出资方姓名请控制在二百字以内" })
  contributorName?: string | null;

  @IsOptional()
  @IsString({ message: "请从列表选择实际项目" })
  @MaxLength(200, { message: "项目选择异常，请刷新后重选" })
  projectId?: string | null;

  @IsString({ message: "到账金额请填写数字文本，最多保留四位小数" })
  amountYuan!: string;

  @Matches(/^\d{4}-\d{2}-\d{2}$/u, { message: "请填写实际到账日期" })
  receivedOn!: string;

  @IsString({ message: "请填写实际到账核对依据" })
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

export class ResubmitFundAccountAdvanceDto {
  @IsInt({ message: "单据版本号异常，请刷新后重试" })
  @Min(1, { message: "单据版本号异常，请刷新后重试" })
  expectedRevision!: number;

  @IsString({ message: "请选择公司资金或公共现金" })
  @MaxLength(200, { message: "账户选择异常，请刷新后重选" })
  scopeKey!: string;

  @IsOptional()
  @IsIn(FUND_RECEIPT_OPENING_TREATMENTS, {
    message: "请选择是否已含在当前核对余额内"
  })
  openingTreatment?: FundReceiptOpeningTreatment;

  @IsIn(FUND_ADVANCE_CONTRIBUTOR_KINDS, { message: "请选择实际出资方类型" })
  contributorKind!: FundAdvanceContributorKind;

  @IsOptional()
  @IsString({ message: "请从列表选择实际出资方" })
  @MaxLength(200, { message: "出资方选择异常，请刷新后重选" })
  contributorId?: string | null;

  @IsOptional()
  @IsString({ message: "请填写实际出资方姓名或名称" })
  @MaxLength(200, { message: "出资方姓名请控制在二百字以内" })
  contributorName?: string | null;

  @IsOptional()
  @IsString({ message: "请从列表选择实际项目" })
  @MaxLength(200, { message: "项目选择异常，请刷新后重选" })
  projectId?: string | null;

  @IsString({ message: "到账金额请填写数字文本，最多保留四位小数" })
  amountYuan!: string;

  @Matches(/^\d{4}-\d{2}-\d{2}$/u, { message: "请填写实际到账日期" })
  receivedOn!: string;

  @IsString({ message: "请填写实际到账核对依据" })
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

export class ConfirmFundAccountAdvanceDto {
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

export class ReturnFundAccountAdvanceDto {
  @IsInt({ message: "单据版本号异常，请刷新后重试" })
  @Min(1, { message: "单据版本号异常，请刷新后重试" })
  expectedRevision!: number;

  @IsString({ message: "请填写退回原因" })
  @IsNotEmpty({ message: "请填写退回原因" })
  @MaxLength(500, { message: "退回原因请控制在五百字以内" })
  returnReason!: string;
}

export class WithdrawFundAccountAdvanceDto {
  @IsOptional()
  @IsInt({ message: "单据版本号异常，请刷新后重试" })
  @Min(1, { message: "单据版本号异常，请刷新后重试" })
  expectedRevision?: number;

  @IsOptional()
  @IsString({ message: "撤回原因格式不正确" })
  @MaxLength(500, { message: "撤回原因请控制在五百字以内" })
  reason?: string;

  @IsOptional()
  @IsString({ message: "撤回说明格式不正确" })
  @MaxLength(500, { message: "撤回说明请控制在五百字以内" })
  note?: string;
}

export class UpdateFundAccountAdvanceDraftDto {
  @IsOptional()
  @IsInt({ message: "单据版本号异常，请刷新后重试" })
  @Min(1, { message: "单据版本号异常，请刷新后重试" })
  expectedRevision?: number;

  @IsString({ message: "请选择公司资金或公共现金" })
  @MaxLength(200, { message: "账户选择异常，请刷新后重选" })
  scopeKey!: string;

  @IsOptional()
  @IsIn(FUND_RECEIPT_OPENING_TREATMENTS, {
    message: "请选择是否已含在当前核对余额内"
  })
  openingTreatment?: FundReceiptOpeningTreatment;

  @IsIn(FUND_ADVANCE_CONTRIBUTOR_KINDS, { message: "请选择实际出资方类型" })
  contributorKind!: FundAdvanceContributorKind;

  @IsOptional()
  @IsString({ message: "请从列表选择实际出资方" })
  @MaxLength(200, { message: "出资方选择异常，请刷新后重选" })
  contributorId?: string | null;

  @IsOptional()
  @IsString({ message: "请填写实际出资方姓名或名称" })
  @MaxLength(200, { message: "出资方姓名请控制在二百字以内" })
  contributorName?: string | null;

  @IsOptional()
  @IsString({ message: "请从列表选择实际项目" })
  @MaxLength(200, { message: "项目选择异常，请刷新后重选" })
  projectId?: string | null;

  @IsString({ message: "到账金额请填写数字文本，最多保留四位小数" })
  amountYuan!: string;

  @Matches(/^\d{4}-\d{2}-\d{2}$/u, { message: "请填写实际到账日期" })
  receivedOn!: string;

  @IsString({ message: "请填写实际到账核对依据" })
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

export class CancelFundAccountAdvanceDto {
  @IsOptional()
  @IsInt({ message: "单据版本号异常，请刷新后重试" })
  @Min(1, { message: "单据版本号异常，请刷新后重试" })
  expectedRevision?: number;

  @IsOptional()
  @IsString({ message: "请填写作废放弃原因" })
  @MaxLength(500, { message: "作废放弃原因请控制在五百字以内" })
  cancelReason?: string;

  @IsOptional()
  @IsString({ message: "请填写作废放弃原因" })
  @MaxLength(500, { message: "作废放弃原因请控制在五百字以内" })
  reason?: string;
}

export class ReverseFundAccountAdvanceDto {
  @IsOptional()
  @IsString({ message: "请选择原确认登记" })
  @MaxLength(200, { message: "原登记选择异常，请刷新后重选" })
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

export class RegisterCompanyOwnedFundReceiptDto {
  @IsString({ message: "请选择公司资金账户" })
  @MaxLength(200, { message: "账户选择异常，请刷新后重选" })
  scopeKey!: string;

  @IsString({ message: "请选择原确认登记" })
  @MaxLength(200, { message: "原登记选择异常，请刷新后重选" })
  expectedRegistrationId!: string;

  @IsString({ message: "提交凭据缺失，请保留原输入" })
  @Matches(/^\S+$/u, { message: "提交凭据异常，请保留输入后重试" })
  @MaxLength(100, { message: "提交凭据异常，请保留输入后重试" })
  idempotencyKey!: string;

  @IsString({ message: "请选择已核验银行入账" })
  @MaxLength(200, { message: "银行流水选择异常，请刷新后重选" })
  observationReference!: string;

  @IsString({ message: "请填写公司自有本金的核对依据" })
  @MaxLength(1000, { message: "本金权属核对依据请控制在一千字以内" })
  ownershipEvidence!: string;
}

export class CompanyOwnedFundOptionsDto {
  @IsString({ message: "请选择公司资金账户" })
  @IsNotEmpty({ message: "请选择公司资金账户" })
  @MaxLength(200, { message: "公司选择异常，请刷新后重选" })
  companyId!: string;
}

export class ListFundAccountAdvancesQueryDto {
  @IsOptional()
  @IsString({ message: "资金账户筛选参数不正确" })
  @MaxLength(200, { message: "资金账户筛选参数不正确" })
  scopeKey?: string;

  @IsOptional()
  @IsString({ message: "项目筛选参数不正确" })
  @MaxLength(200, { message: "项目筛选参数不正确" })
  projectId?: string;

  @IsOptional()
  @IsIn(FUND_ADVANCE_STATUSES, { message: "单据状态筛选参数不正确" })
  status?: FundAdvanceStatus;

  @IsOptional()
  @IsIn(FUND_RECEIPT_OPENING_TREATMENTS, { message: "口径筛选参数不正确" })
  openingTreatment?: FundReceiptOpeningTreatment;

  @IsOptional()
  @IsIn(["true", "false"], { message: "是否包含已冲销参数不正确" })
  includeReversed?: "true" | "false";

  @IsOptional()
  @IsIn(["true", "false"], { message: "是否包含公司自有本金参数不正确" })
  includeCompanyOwned?: "true" | "false";
}
