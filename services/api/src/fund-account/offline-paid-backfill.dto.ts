import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Matches,
  MaxLength,
  Min,
  ValidateNested
} from "class-validator";
import { BankFeeSourceAllocationInputDto } from "./bank-fee.dto";

export const OFFLINE_BACKFILL_BUSINESS_TYPES = [
  "expense_reimbursement",
  "incidental_expense",
  "spot_procurement_payment",
  "employee_loan"
] as const;
export type OfflineBackfillBusinessType = (typeof OFFLINE_BACKFILL_BUSINESS_TYPES)[number];

export const OFFLINE_BACKFILL_OPENING_TREATMENTS = [
  "post_opening_deduct",
  "included_in_opening"
] as const;
export type OfflineBackfillOpeningTreatment = (typeof OFFLINE_BACKFILL_OPENING_TREATMENTS)[number];

export const OFFLINE_BACKFILL_LOAN_OFFSET_STATUSES = [
  "none",
  "partial",
  "full"
] as const;
export type OfflineBackfillLoanOffsetStatus = (typeof OFFLINE_BACKFILL_LOAN_OFFSET_STATUSES)[number];

export const OFFLINE_BACKFILL_STATUSES = [
  "draft",
  "pending_review",
  "returned",
  "confirmed",
  "reversed",
  "cancelled"
] as const;
export type OfflineBackfillStatus = (typeof OFFLINE_BACKFILL_STATUSES)[number];

export class OfflineBackfillSourceAllocationDto {
  @IsString({ message: "请选择资金来源批次" })
  @Length(1, 200, { message: "资金来源批次标识无效" })
  sourceBatchId!: string;

  @IsString({ message: "请填写来源分摊金额" })
  @Matches(/^\d+$/u, { message: "来源分摊金额格式不正确" })
  amountCents!: string;
}

export class CreateOfflinePaidBackfillDto {
  @IsIn(OFFLINE_BACKFILL_BUSINESS_TYPES, { message: "请选择有效的无合同业务类型" })
  businessType!: OfflineBackfillBusinessType;

  @IsString({ message: "请选择付款账户" })
  @Length(1, 200, { message: "付款账户标识无效" })
  scopeKey!: string;

  @IsIn(OFFLINE_BACKFILL_OPENING_TREATMENTS, { message: "请选择有效的余额归属口径" })
  openingTreatment!: OfflineBackfillOpeningTreatment;

  @IsString({ message: "请填写实际付款日期" })
  @Matches(/^\d{4}-\d{2}-\d{2}$/u, { message: "实际付款日期格式须为 YYYY-MM-DD" })
  paidOn!: string;

  @IsString({ message: "请填写实际付款金额" })
  @Matches(/^\d+$/u, { message: "实际付款金额格式不正确" })
  paidAmountCents!: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  projectId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  expenseCategory?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  costCategoryCode?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  payeeName?: string | null;

  @IsOptional()
  @IsString({ message: "借款员工标识格式不正确" })
  @MaxLength(200, { message: "借款员工标识长度不能超过 200 字" })
  @Matches(/\S/u, { message: "借款员工标识不能为空白" })
  loanBorrowerUserId?: string | null;

  @IsOptional()
  @IsString({ message: "非系统内借款人姓名格式不正确" })
  @MaxLength(200, { message: "非系统内借款人姓名不能超过 200 字" })
  @Matches(/\S/u, { message: "非系统内借款人姓名不能为空白" })
  loanBorrowerName?: string | null;

  @IsOptional()
  @IsString({ message: "非系统内借款人联系电话格式不正确" })
  @MaxLength(50, { message: "非系统内借款人联系电话不能超过 50 字" })
  @Matches(/\S/u, { message: "非系统内借款人联系电话不能为空白" })
  loanBorrowerPhone?: string | null;

  @IsOptional()
  @IsIn(OFFLINE_BACKFILL_LOAN_OFFSET_STATUSES, { message: "请选择有效的暂支冲抵状态" })
  loanOffsetStatus?: OfflineBackfillLoanOffsetStatus | null;

  @IsOptional()
  @IsString()
  @Matches(/^\d+$/u, { message: "已发票冲抵金额格式不正确" })
  loanOffsetAmountCents?: string | null;

  @IsOptional()
  @IsString()
  @Matches(/^\d+$/u, { message: "已退回金额格式不正确" })
  loanRepaidAmountCents?: string | null;

  @IsString({ message: "请填写业务摘要" })
  @Length(1, 300, { message: "业务摘要请控制在 1-300 字" })
  summary!: string;

  @IsOptional()
  @IsString({ message: "付款原因格式不正确" })
  @MaxLength(1000, { message: "付款原因请控制在 1000 字以内" })
  reason?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  offlineDocumentNo?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string | null;

  @IsBoolean({ message: "请明确签批与付款是否在同一张单据上" })
  combinedApprovalAndPaymentProof!: boolean;

  @IsString({ message: "请上传线下已签批依据" })
  @Length(1, 200, { message: "线下签批依据文件标识无效" })
  approvalProofFileId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  paymentVoucherFileId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  invoiceFileId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  repaymentVoucherFileId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  expectedRegistrationId?: string | null;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => OfflineBackfillSourceAllocationDto)
  sourceAllocations?: OfflineBackfillSourceAllocationDto[];

  @IsOptional()
  @IsBoolean({ message: "自动分配资金来源开关格式不正确" })
  autoAllocateSources?: boolean;

  @IsOptional()
  @IsString({ message: "随单银行手续费金额（分）格式不正确" })
  @MaxLength(40, { message: "随单银行手续费金额（分）长度异常" })
  bankFeeCents?: string;

  @IsOptional()
  @IsArray({ message: "手续费资金来源分摊须为明细数组" })
  @ArrayMaxSize(200, { message: "手续费资金来源分摊最多支持两百条明细" })
  @ValidateNested({ each: true, message: "手续费资金来源分摊明细格式不正确" })
  @Type(() => BankFeeSourceAllocationInputDto)
  feeSourceAllocations?: BankFeeSourceAllocationInputDto[];

  @IsOptional()
  @IsString()
  @MaxLength(200)
  confirmationPassword?: string;

  @IsString({ message: "缺少幂等凭据" })
  @Length(1, 200, { message: "幂等凭据格式无效" })
  idempotencyKey!: string;
}

export class ResubmitOfflinePaidBackfillDto extends CreateOfflinePaidBackfillDto {
  @Type(() => Number)
  @IsInt({ message: "单据版本号无效" })
  @Min(1, { message: "单据版本号无效" })
  expectedRevision!: number;
}

export class WithdrawOfflinePaidBackfillDto {
  @IsOptional()
  @IsString({ message: "撤回原因格式不正确" })
  @MaxLength(500, { message: "撤回原因请控制在 500 字以内" })
  reason?: string;

  @IsOptional()
  @IsString({ message: "撤回说明格式不正确" })
  @MaxLength(500, { message: "撤回说明请控制在 500 字以内" })
  note?: string;
}

export class UpdateOfflinePaidBackfillDraftDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: "单据版本号无效" })
  @Min(1, { message: "单据版本号无效" })
  expectedRevision?: number;

  @IsIn(OFFLINE_BACKFILL_BUSINESS_TYPES, { message: "请选择有效的无合同业务类型" })
  businessType!: OfflineBackfillBusinessType;

  @IsString({ message: "请选择付款账户" })
  @Length(1, 200, { message: "付款账户标识无效" })
  scopeKey!: string;

  @IsIn(OFFLINE_BACKFILL_OPENING_TREATMENTS, { message: "请选择有效的余额归属口径" })
  openingTreatment!: OfflineBackfillOpeningTreatment;

  @IsString({ message: "请填写实际付款日期" })
  @Matches(/^\d{4}-\d{2}-\d{2}$/u, { message: "实际付款日期格式须为 YYYY-MM-DD" })
  paidOn!: string;

  @IsString({ message: "请填写实际付款金额" })
  @Matches(/^\d+$/u, { message: "实际付款金额格式不正确" })
  paidAmountCents!: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  projectId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  expenseCategory?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  costCategoryCode?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  payeeName?: string | null;

  @IsOptional()
  @IsString({ message: "借款员工标识格式不正确" })
  @MaxLength(200, { message: "借款员工标识长度不能超过 200 字" })
  @Matches(/\S/u, { message: "借款员工标识不能为空白" })
  loanBorrowerUserId?: string | null;

  @IsOptional()
  @IsString({ message: "非系统内借款人姓名格式不正确" })
  @MaxLength(200, { message: "非系统内借款人姓名不能超过 200 字" })
  @Matches(/\S/u, { message: "非系统内借款人姓名不能为空白" })
  loanBorrowerName?: string | null;

  @IsOptional()
  @IsString({ message: "非系统内借款人联系电话格式不正确" })
  @MaxLength(50, { message: "非系统内借款人联系电话不能超过 50 字" })
  @Matches(/\S/u, { message: "非系统内借款人联系电话不能为空白" })
  loanBorrowerPhone?: string | null;

  @IsOptional()
  @IsIn(OFFLINE_BACKFILL_LOAN_OFFSET_STATUSES, { message: "请选择有效的暂支冲抵状态" })
  loanOffsetStatus?: OfflineBackfillLoanOffsetStatus | null;

  @IsOptional()
  @IsString()
  @Matches(/^\d+$/u, { message: "已发票冲抵金额格式不正确" })
  loanOffsetAmountCents?: string | null;

  @IsOptional()
  @IsString()
  @Matches(/^\d+$/u, { message: "已退回金额格式不正确" })
  loanRepaidAmountCents?: string | null;

  @IsString({ message: "请填写业务摘要" })
  @Length(1, 300, { message: "业务摘要请控制在 1-300 字" })
  summary!: string;

  @IsOptional()
  @IsString({ message: "付款原因格式不正确" })
  @MaxLength(1000, { message: "付款原因请控制在 1000 字以内" })
  reason?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  offlineDocumentNo?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string | null;

  @IsBoolean({ message: "请明确签批与付款是否在同一张单据上" })
  combinedApprovalAndPaymentProof!: boolean;

  @IsString({ message: "请上传线下已签批依据" })
  @Length(1, 200, { message: "线下签批依据文件标识无效" })
  approvalProofFileId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  paymentVoucherFileId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  invoiceFileId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  repaymentVoucherFileId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  expectedRegistrationId?: string | null;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => OfflineBackfillSourceAllocationDto)
  sourceAllocations?: OfflineBackfillSourceAllocationDto[];

  @IsOptional()
  @IsBoolean({ message: "自动分配资金来源开关格式不正确" })
  autoAllocateSources?: boolean;

  @IsOptional()
  @IsString({ message: "随单银行手续费金额（分）格式不正确" })
  @MaxLength(40, { message: "随单银行手续费金额（分）长度异常" })
  bankFeeCents?: string;

  @IsOptional()
  @IsArray({ message: "手续费资金来源分摊须为明细数组" })
  @ArrayMaxSize(200, { message: "手续费资金来源分摊最多支持两百条明细" })
  @ValidateNested({ each: true, message: "手续费资金来源分摊明细格式不正确" })
  @Type(() => BankFeeSourceAllocationInputDto)
  feeSourceAllocations?: BankFeeSourceAllocationInputDto[];

  @IsOptional()
  @IsString()
  @MaxLength(200)
  idempotencyKey?: string;
}

export class CancelOfflinePaidBackfillDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: "单据版本号无效" })
  @Min(1, { message: "单据版本号无效" })
  expectedRevision?: number;

  @IsOptional()
  @IsString({ message: "放弃原因格式不正确" })
  @MaxLength(500, { message: "放弃原因请控制在 500 字以内" })
  cancelReason?: string;

  @IsOptional()
  @IsString({ message: "放弃原因格式不正确" })
  @MaxLength(500, { message: "放弃原因请控制在 500 字以内" })
  reason?: string;

  @IsOptional()
  @IsString({ message: "放弃说明格式不正确" })
  @MaxLength(500, { message: "放弃说明请控制在 500 字以内" })
  note?: string;
}

export class ConfirmOfflinePaidBackfillDto {
  @Type(() => Number)
  @IsInt({ message: "单据版本号无效" })
  @Min(1, { message: "单据版本号无效" })
  expectedRevision!: number;

  @IsString({ message: "请填写财务主管复核意见" })
  @Length(1, 1000, { message: "复核意见请控制在 1-1000 字" })
  reviewNote!: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  expectedRegistrationId?: string | null;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => OfflineBackfillSourceAllocationDto)
  sourceAllocations?: OfflineBackfillSourceAllocationDto[];

  @IsOptional()
  @IsBoolean({ message: "自动分配资金来源开关格式不正确" })
  autoAllocateSources?: boolean;

  @IsOptional()
  @IsString({ message: "随单银行手续费金额（分）格式不正确" })
  @MaxLength(40, { message: "随单银行手续费金额（分）长度异常" })
  bankFeeCents?: string;

  @IsOptional()
  @IsArray({ message: "手续费资金来源分摊须为明细数组" })
  @ArrayMaxSize(200, { message: "手续费资金来源分摊最多支持两百条明细" })
  @ValidateNested({ each: true, message: "手续费资金来源分摊明细格式不正确" })
  @Type(() => BankFeeSourceAllocationInputDto)
  feeSourceAllocations?: BankFeeSourceAllocationInputDto[];

  @IsOptional()
  @IsString()
  @MaxLength(500)
  selfReviewReason?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  confirmationPassword?: string;

  @IsString({ message: "缺少幂等凭据" })
  @Length(1, 200, { message: "幂等凭据格式无效" })
  idempotencyKey!: string;
}

export class ReturnOfflinePaidBackfillDto {
  @Type(() => Number)
  @IsInt({ message: "单据版本号无效" })
  @Min(1, { message: "单据版本号无效" })
  expectedRevision!: number;

  @IsString({ message: "请填写退回修改原因" })
  @Length(1, 1000, { message: "退回原因请控制在 1-1000 字" })
  returnReason!: string;

  @IsString({ message: "缺少幂等凭据" })
  @Length(1, 200, { message: "幂等凭据格式无效" })
  idempotencyKey!: string;
}

export class ReverseOfflinePaidBackfillDto {
  @IsString({ message: "请填写冲销作废原因" })
  @Length(1, 1000, { message: "冲销原因请控制在 1-1000 字" })
  reason!: string;

  @IsString({ message: "请输入本人当前密码以确认冲销作废" })
  @Length(1, 200, { message: "请输入本人当前密码" })
  confirmationPassword!: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  expectedRegistrationId?: string | null;

  @IsString({ message: "缺少幂等凭据" })
  @Length(1, 200, { message: "幂等凭据格式无效" })
  idempotencyKey!: string;
}

export class ListOfflinePaidBackfillsQueryDto {
  @IsOptional()
  @IsIn(OFFLINE_BACKFILL_STATUSES)
  status?: OfflineBackfillStatus;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  scopeKey?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  projectId?: string;

  @IsOptional()
  @IsIn(OFFLINE_BACKFILL_BUSINESS_TYPES)
  businessType?: OfflineBackfillBusinessType;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  keyword?: string;
}
