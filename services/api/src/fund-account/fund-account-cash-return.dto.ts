import {
  IsBoolean,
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

export const PROJECT_CASH_RETURN_STATUSES = [
  "draft",
  "pending_review",
  "returned",
  "confirmed",
  "reversed",
  "cancelled"
] as const;
export type ProjectCashReturnStatus =
  (typeof PROJECT_CASH_RETURN_STATUSES)[number];

export const PROJECT_CASH_RETURN_SOURCE_KINDS = [
  "inside_contract",
  "outside_contract",
  "other"
] as const;
export type ProjectCashReturnSourceKind =
  (typeof PROJECT_CASH_RETURN_SOURCE_KINDS)[number];

export const PROJECT_CASH_RETURN_ATTRIBUTION_SCOPES = [
  "project",
  "company_pool"
] as const;
export type ProjectCashReturnAttributionScope =
  (typeof PROJECT_CASH_RETURN_ATTRIBUTION_SCOPES)[number];

export class RegisterProjectCashReturnDto {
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

  @IsOptional()
  @IsIn(PROJECT_CASH_RETURN_ATTRIBUTION_SCOPES, {
    message: "请选择正确的资金归属方式"
  })
  attributionScope?: ProjectCashReturnAttributionScope;

  @IsOptional()
  @IsString({ message: "所属项目选择异常，请刷新后重选" })
  @MaxLength(200, { message: "所属项目选择异常，请刷新后重选" })
  projectId?: string | null;

  @IsIn(PROJECT_CASH_RETURN_SOURCE_KINDS, { message: "请选择现金回流来源类型" })
  sourceKind!: ProjectCashReturnSourceKind;

  @IsOptional()
  @IsString({ message: "关联合同选择异常，请刷新后重选" })
  @MaxLength(200, { message: "关联合同选择异常，请刷新后重选" })
  contractId?: string | null;

  @IsOptional()
  @IsString({ message: "关联表外合同选择异常，请刷新后重选" })
  @MaxLength(200, { message: "关联表外合同选择异常，请刷新后重选" })
  affiliateContractFactId?: string | null;

  @IsOptional()
  @IsString({ message: "关联主体公司选择异常，请刷新后重选" })
  @MaxLength(200, { message: "关联主体公司选择异常，请刷新后重选" })
  linkedCompanyEntityId?: string | null;

  @IsOptional()
  @IsString({ message: "对方单位名称格式不正确" })
  @MaxLength(200, { message: "对方单位名称请控制在二百字以内" })
  counterpartyName?: string | null;

  @IsString({ message: "回流对应金额请填写正数金额" })
  grossReturnedAmountYuan!: string;

  @IsString({ message: "实收现金金额请填写正数金额" })
  netCashReceivedYuan!: string;

  @IsString({ message: "手续费金额请填写非负金额" })
  handlingFeeYuan!: string;

  @Matches(/^\d{4}-\d{2}-\d{2}$/u, { message: "请填写实际到账日期" })
  receivedOn!: string;

  @IsOptional()
  @IsBoolean({ message: "是否同步冲减原成本参数不正确" })
  reduceOriginalCost?: boolean;

  @IsString({ message: "请填写到账核对文字依据" })
  @IsNotEmpty({ message: "请填写到账核对文字依据" })
  @MaxLength(1000, { message: "到账核对依据请控制在一千字以内" })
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

export class ResubmitProjectCashReturnDto {
  @IsInt({ message: "单据版本号异常，请刷新后重试" })
  @Min(1, { message: "单据版本号异常，请刷新后重试" })
  expectedRevision!: number;

  @IsOptional()
  @IsIn(FUND_RECEIPT_OPENING_TREATMENTS, {
    message: "请选择是否已含在当前核对余额内"
  })
  openingTreatment?: FundReceiptOpeningTreatment;

  @IsOptional()
  @IsIn(PROJECT_CASH_RETURN_ATTRIBUTION_SCOPES, {
    message: "请选择正确的资金归属方式"
  })
  attributionScope?: ProjectCashReturnAttributionScope;

  @IsOptional()
  @IsString({ message: "所属项目选择异常，请刷新后重选" })
  @MaxLength(200, { message: "所属项目选择异常，请刷新后重选" })
  projectId?: string | null;

  @IsIn(PROJECT_CASH_RETURN_SOURCE_KINDS, { message: "请选择现金回流来源类型" })
  sourceKind!: ProjectCashReturnSourceKind;

  @IsOptional()
  @IsString({ message: "关联合同选择异常，请刷新后重选" })
  @MaxLength(200, { message: "关联合同选择异常，请刷新后重选" })
  contractId?: string | null;

  @IsOptional()
  @IsString({ message: "关联表外合同选择异常，请刷新后重选" })
  @MaxLength(200, { message: "关联表外合同选择异常，请刷新后重选" })
  affiliateContractFactId?: string | null;

  @IsOptional()
  @IsString({ message: "关联主体公司选择异常，请刷新后重选" })
  @MaxLength(200, { message: "关联主体公司选择异常，请刷新后重选" })
  linkedCompanyEntityId?: string | null;

  @IsOptional()
  @IsString({ message: "对方单位名称格式不正确" })
  @MaxLength(200, { message: "对方单位名称请控制在二百字以内" })
  counterpartyName?: string | null;

  @IsString({ message: "回流对应金额请填写正数金额" })
  grossReturnedAmountYuan!: string;

  @IsString({ message: "实收现金金额请填写正数金额" })
  netCashReceivedYuan!: string;

  @IsString({ message: "手续费金额请填写非负金额" })
  handlingFeeYuan!: string;

  @Matches(/^\d{4}-\d{2}-\d{2}$/u, { message: "请填写实际到账日期" })
  receivedOn!: string;

  @IsOptional()
  @IsBoolean({ message: "是否同步冲减原成本参数不正确" })
  reduceOriginalCost?: boolean;

  @IsString({ message: "请填写到账核对文字依据" })
  @IsNotEmpty({ message: "请填写到账核对文字依据" })
  @MaxLength(1000, { message: "到账核对依据请控制在一千字以内" })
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

export class ConfirmProjectCashReturnDto {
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

export class ReturnProjectCashReturnDto {
  @IsInt({ message: "单据版本号异常，请刷新后重试" })
  @Min(1, { message: "单据版本号异常，请刷新后重试" })
  expectedRevision!: number;

  @IsString({ message: "请填写退回原因" })
  @IsNotEmpty({ message: "请填写退回原因" })
  @MaxLength(500, { message: "退回原因请控制在五百字以内" })
  returnReason!: string;
}

export class WithdrawProjectCashReturnDto {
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

export class UpdateProjectCashReturnDraftDto {
  @IsOptional()
  @IsInt({ message: "单据版本号异常，请刷新后重试" })
  @Min(1, { message: "单据版本号异常，请刷新后重试" })
  expectedRevision?: number;

  @IsOptional()
  @IsIn(FUND_RECEIPT_OPENING_TREATMENTS, {
    message: "请选择是否已含在当前核对余额内"
  })
  openingTreatment?: FundReceiptOpeningTreatment;

  @IsOptional()
  @IsIn(PROJECT_CASH_RETURN_ATTRIBUTION_SCOPES, {
    message: "请选择正确的资金归属方式"
  })
  attributionScope?: ProjectCashReturnAttributionScope;

  @IsOptional()
  @IsString({ message: "所属项目选择异常，请刷新后重选" })
  @MaxLength(200, { message: "所属项目选择异常，请刷新后重选" })
  projectId?: string | null;

  @IsIn(PROJECT_CASH_RETURN_SOURCE_KINDS, { message: "请选择现金回流来源类型" })
  sourceKind!: ProjectCashReturnSourceKind;

  @IsOptional()
  @IsString({ message: "关联合同选择异常，请刷新后重选" })
  @MaxLength(200, { message: "关联合同选择异常，请刷新后重选" })
  contractId?: string | null;

  @IsOptional()
  @IsString({ message: "关联表外合同选择异常，请刷新后重选" })
  @MaxLength(200, { message: "关联表外合同选择异常，请刷新后重选" })
  affiliateContractFactId?: string | null;

  @IsOptional()
  @IsString({ message: "关联主体公司选择异常，请刷新后重选" })
  @MaxLength(200, { message: "关联主体公司选择异常，请刷新后重选" })
  linkedCompanyEntityId?: string | null;

  @IsOptional()
  @IsString({ message: "对方单位名称格式不正确" })
  @MaxLength(200, { message: "对方单位名称请控制在二百字以内" })
  counterpartyName?: string | null;

  @IsString({ message: "回流对应金额请填写正数金额" })
  grossReturnedAmountYuan!: string;

  @IsString({ message: "实收现金金额请填写正数金额" })
  netCashReceivedYuan!: string;

  @IsString({ message: "手续费金额请填写非负金额" })
  handlingFeeYuan!: string;

  @Matches(/^\d{4}-\d{2}-\d{2}$/u, { message: "请填写实际到账日期" })
  receivedOn!: string;

  @IsOptional()
  @IsBoolean({ message: "是否同步冲减原成本参数不正确" })
  reduceOriginalCost?: boolean;

  @IsString({ message: "请填写到账核对文字依据" })
  @IsNotEmpty({ message: "请填写到账核对文字依据" })
  @MaxLength(1000, { message: "到账核对依据请控制在一千字以内" })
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

export class CancelProjectCashReturnDto {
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

export class ReverseProjectCashReturnDto {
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

export class CashReturnOptionsQueryDto {
  @IsOptional()
  @IsString({ message: "所属项目选择异常，请刷新后重选" })
  @MaxLength(200, { message: "所属项目选择异常，请刷新后重选" })
  projectId?: string;
}

export class ListProjectCashReturnsQueryDto {
  @IsOptional()
  @IsIn(PROJECT_CASH_RETURN_ATTRIBUTION_SCOPES, {
    message: "归属方式筛选参数不正确"
  })
  attributionScope?: ProjectCashReturnAttributionScope;

  @IsOptional()
  @IsString({ message: "项目筛选参数不正确" })
  @MaxLength(200, { message: "项目筛选参数不正确" })
  projectId?: string;

  @IsOptional()
  @IsIn(["true", "false"], { message: "是否包含已冲销参数不正确" })
  includeReversed?: "true" | "false";

  @IsOptional()
  @IsIn(PROJECT_CASH_RETURN_STATUSES, { message: "单据状态筛选参数不正确" })
  status?: ProjectCashReturnStatus;

  @IsOptional()
  @IsIn(FUND_RECEIPT_OPENING_TREATMENTS, { message: "口径筛选参数不正确" })
  openingTreatment?: FundReceiptOpeningTreatment;
}
