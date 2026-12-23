import { Type } from "class-transformer";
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
  FUND_RECEIPT_STATUSES,
  type FundReceiptOpeningTreatment
} from "./fund-receipt-opening-policy";

export const NON_OPERATING_INCOME_STATUSES = [
  "draft",
  ...FUND_RECEIPT_STATUSES
] as const;

export type NonOperatingIncomeStatus =
  (typeof NON_OPERATING_INCOME_STATUSES)[number];

export const NON_OPERATING_INCOME_CATEGORIES = [
  "scrap_sale",
  "penalty_income",
  "insurance_claim",
  "government_subsidy",
  "interest_and_other"
] as const;

export type NonOperatingIncomeCategory =
  (typeof NON_OPERATING_INCOME_CATEGORIES)[number];

export const NON_OPERATING_INCOME_CATEGORY_LABELS: Readonly<
  Record<NonOperatingIncomeCategory, string>
> = {
  scrap_sale: "废料/废钢变卖",
  penalty_income: "违约金/罚款收入",
  insurance_claim: "保险理赔",
  government_subsidy: "政府补贴/退税",
  interest_and_other: "利息及其他杂项收入"
};

export function nonOperatingIncomeCategoryLabel(category: string): string {
  return (
    NON_OPERATING_INCOME_CATEGORY_LABELS[
      category as NonOperatingIncomeCategory
    ] ?? category
  );
}

export class RegisterNonOperatingIncomeDto {
  @IsString({ message: "请选择收款资金账户（公共现金或公司资金账户）" })
  @MaxLength(200, { message: "资金账户选择异常，请刷新后重选" })
  scopeKey!: string;

  @IsOptional()
  @IsString({ message: "请选择原确认余额登记" })
  @MaxLength(200, { message: "原余额登记选择异常，请刷新后重选" })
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

  @IsOptional()
  @IsString({ message: "请从列表选择所属项目" })
  @MaxLength(200, { message: "项目选择异常，请刷新后重选" })
  projectId?: string | null;

  @IsIn(NON_OPERATING_INCOME_CATEGORIES, { message: "请选择营业外收入分类" })
  incomeCategory!: NonOperatingIncomeCategory;

  @IsString({ message: "请填写付款方或收入来源名称" })
  @IsNotEmpty({ message: "请填写付款方或收入来源名称" })
  @MaxLength(200, { message: "付款方或收入来源名称请控制在二百字以内" })
  payerName!: string;

  @IsString({ message: "请填写实收金额（元），最多保留两位小数" })
  amountYuan!: string;

  @Matches(/^\d{4}-\d{2}-\d{2}$/u, { message: "请填写实际到账日期" })
  receivedOn!: string;

  @IsString({ message: "请填写实际到账核对依据" })
  @IsNotEmpty({ message: "请填写实际到账核对依据" })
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

export class WithdrawNonOperatingIncomeDto {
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

export class UpdateNonOperatingIncomeDraftDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: "单据版本号异常，请刷新后重试" })
  @Min(1, { message: "单据版本号异常，请刷新后重试" })
  expectedRevision?: number;

  @IsString({ message: "请选择收款资金账户（公共现金或公司资金账户）" })
  @MaxLength(200, { message: "资金账户选择异常，请刷新后重选" })
  scopeKey!: string;

  @IsOptional()
  @IsIn(FUND_RECEIPT_OPENING_TREATMENTS, {
    message: "请选择是否已含在当前核对余额内"
  })
  openingTreatment?: FundReceiptOpeningTreatment;

  @IsOptional()
  @IsString({ message: "请从列表选择所属项目" })
  @MaxLength(200, { message: "项目选择异常，请刷新后重选" })
  projectId?: string | null;

  @IsIn(NON_OPERATING_INCOME_CATEGORIES, { message: "请选择营业外收入分类" })
  incomeCategory!: NonOperatingIncomeCategory;

  @IsString({ message: "请填写付款方或收入来源名称" })
  @IsNotEmpty({ message: "请填写付款方或收入来源名称" })
  @MaxLength(200, { message: "付款方或收入来源名称请控制在二百字以内" })
  payerName!: string;

  @IsString({ message: "请填写实收金额（元），最多保留两位小数" })
  amountYuan!: string;

  @Matches(/^\d{4}-\d{2}-\d{2}$/u, { message: "请填写实际到账日期" })
  receivedOn!: string;

  @IsString({ message: "请填写实际到账核对依据" })
  @IsNotEmpty({ message: "请填写实际到账核对依据" })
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

export class ResubmitNonOperatingIncomeDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: "单据版本号异常，请刷新后重试" })
  @Min(1, { message: "单据版本号异常，请刷新后重试" })
  expectedRevision?: number;

  @IsString({ message: "请选择收款资金账户（公共现金或公司资金账户）" })
  @MaxLength(200, { message: "资金账户选择异常，请刷新后重选" })
  scopeKey!: string;

  @IsOptional()
  @IsIn(FUND_RECEIPT_OPENING_TREATMENTS, {
    message: "请选择是否已含在当前核对余额内"
  })
  openingTreatment?: FundReceiptOpeningTreatment;

  @IsOptional()
  @IsString({ message: "请从列表选择所属项目" })
  @MaxLength(200, { message: "项目选择异常，请刷新后重选" })
  projectId?: string | null;

  @IsIn(NON_OPERATING_INCOME_CATEGORIES, { message: "请选择营业外收入分类" })
  incomeCategory!: NonOperatingIncomeCategory;

  @IsString({ message: "请填写付款方或收入来源名称" })
  @IsNotEmpty({ message: "请填写付款方或收入来源名称" })
  @MaxLength(200, { message: "付款方或收入来源名称请控制在二百字以内" })
  payerName!: string;

  @IsString({ message: "请填写实收金额（元），最多保留两位小数" })
  amountYuan!: string;

  @Matches(/^\d{4}-\d{2}-\d{2}$/u, { message: "请填写实际到账日期" })
  receivedOn!: string;

  @IsString({ message: "请填写实际到账核对依据" })
  @IsNotEmpty({ message: "请填写实际到账核对依据" })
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

export class ConfirmNonOperatingIncomeDto {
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

export class ReturnNonOperatingIncomeDto {
  @IsInt({ message: "单据版本号异常，请刷新后重试" })
  @Min(1, { message: "单据版本号异常，请刷新后重试" })
  expectedRevision!: number;

  @IsString({ message: "请填写退回原因" })
  @IsNotEmpty({ message: "请填写退回原因" })
  @MaxLength(500, { message: "退回原因请控制在五百字以内" })
  returnReason!: string;
}

export class CancelNonOperatingIncomeDto {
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

export class ReverseNonOperatingIncomeDto {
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

export class ListNonOperatingIncomesQueryDto {
  @IsOptional()
  @IsString({ message: "资金账户筛选参数不正确" })
  @MaxLength(200, { message: "资金账户筛选参数不正确" })
  scopeKey?: string;

  @IsOptional()
  @IsString({ message: "项目筛选参数不正确" })
  @MaxLength(200, { message: "项目筛选参数不正确" })
  projectId?: string;

  @IsOptional()
  @IsIn(NON_OPERATING_INCOME_STATUSES, { message: "单据状态筛选参数不正确" })
  status?: NonOperatingIncomeStatus;

  @IsOptional()
  @IsIn(FUND_RECEIPT_OPENING_TREATMENTS, { message: "口径筛选参数不正确" })
  openingTreatment?: FundReceiptOpeningTreatment;

  @IsOptional()
  @IsIn(NON_OPERATING_INCOME_CATEGORIES, { message: "收入分类筛选参数不正确" })
  incomeCategory?: NonOperatingIncomeCategory;

  @IsOptional()
  @IsIn(["true", "false"], { message: "是否包含已冲销参数不正确" })
  includeReversed?: "true" | "false";
}
