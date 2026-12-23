import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsBooleanString,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateNested
} from "class-validator";
import {
  PAYMENT_PLAN_PERIOD_TYPES,
  PAYMENT_PLAN_SOURCE_TYPES,
  PAYMENT_PLAN_STATUSES,
  PAYMENT_PLAN_SUBJECT_TYPES,
  type PaymentPlanPeriodType,
  type PaymentPlanSourceType,
  type PaymentPlanStatus,
  type PaymentPlanSubjectType
} from "@jiangkong/shared-domain";

const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;
const POSITIVE_CENTS_PATTERN = /^[1-9]\d*$/u;

export class PaymentPlanCreateCapabilityQueryDto {
  @IsOptional()
  @IsString({ message: "项目参数必须为字符串" })
  projectId?: string;
}

export class PaymentPlanProjectCandidatesQueryDto {
  @IsString({ message: "项目参数必须为字符串" })
  @IsNotEmpty({ message: "请选择所属项目" })
  projectId!: string;

  @IsOptional()
  @IsString({ message: "排除计划标识必须为字符串" })
  excludePlanId?: string;
}

export class PaymentPlanBalancePreviewQueryDto {
  @IsString({ message: "项目参数必须为字符串" })
  @IsNotEmpty({ message: "请选择所属项目" })
  projectId!: string;

  @IsOptional()
  @IsString({ message: "排除计划标识必须为字符串" })
  excludePlanId?: string;
}

export class PaymentPlanListQueryDto {
  @IsOptional()
  @IsString({ message: "项目参数必须为字符串" })
  projectId?: string;

  @IsOptional()
  @IsIn(PAYMENT_PLAN_STATUSES, { message: "计划状态筛选值无效" })
  status?: PaymentPlanStatus;

  @IsOptional()
  @IsIn(PAYMENT_PLAN_PERIOD_TYPES, { message: "计划周期类型筛选值无效" })
  periodType?: PaymentPlanPeriodType;

  @IsOptional()
  @IsString({ message: "关键词必须为字符串" })
  @MaxLength(100, { message: "关键词长度不能超过 100 字" })
  keyword?: string;

  @IsOptional()
  @IsBooleanString({ message: "mineOnly 参数必须为布尔字符串" })
  mineOnly?: string;

  @IsOptional()
  @IsString({ message: "分页游标必须为字符串" })
  cursor?: string;

  @IsOptional()
  @IsString({ message: "每页条数必须为数字字符串" })
  limit?: string;
}

export class PaymentPlanItemInputDto {
  @IsIn(PAYMENT_PLAN_SUBJECT_TYPES, { message: "付款板块类型无效" })
  paymentSubjectType!: PaymentPlanSubjectType;

  @IsIn(PAYMENT_PLAN_SOURCE_TYPES, { message: "付款来源类型无效" })
  sourceType!: PaymentPlanSourceType;

  @IsOptional()
  @IsString({ message: "合同标识必须为字符串" })
  contractId?: string | null;

  @IsOptional()
  @IsString({ message: "合同版本标识必须为字符串" })
  contractVersionId?: string | null;

  @IsOptional()
  @IsString({ message: "表外合同台账标识必须为字符串" })
  affiliateContractLedgerId?: string | null;

  @IsOptional()
  @IsString({ message: "表外合同事实标识必须为字符串" })
  affiliateContractFactId?: string | null;

  @IsOptional()
  @IsString({ message: "结算标识必须为字符串" })
  settlementId?: string | null;

  @IsOptional()
  @IsString({ message: "已签结算标识必须为字符串" })
  signedSettlementId?: string | null;

  @IsOptional()
  @IsString({ message: "表外结算事实标识必须为字符串" })
  affiliateSettlementFactId?: string | null;

  @IsOptional()
  @IsString({ message: "拟出款账户标识必须为字符串" })
  plannedPayerAccountScopeKey?: string | null;

  @IsString({ message: "本期拟付金额必须为整数分字符串" })
  @Matches(POSITIVE_CENTS_PATTERN, { message: "本期拟付金额必须为大于 0 的整数分" })
  requestedAmountCents!: string;

  @IsOptional()
  @IsString({ message: "付款事由必须为字符串" })
  @MaxLength(500, { message: "付款事由不能超过 500 字" })
  paymentMatter?: string | null;

  @IsOptional()
  @IsString({ message: "金额计算说明必须为字符串" })
  @MaxLength(1000, { message: "金额计算说明不能超过 1000 字" })
  amountCalculationExplanation?: string | null;

  @IsOptional()
  @IsString({ message: "明细备注必须为字符串" })
  @MaxLength(500, { message: "明细备注不能超过 500 字" })
  remark?: string | null;
}

export class CreatePaymentPlanDto {
  @IsString({ message: "项目标识必须为字符串" })
  @IsNotEmpty({ message: "请选择所属项目" })
  projectId!: string;

  @IsOptional()
  @IsString({ message: "计划标题必须为字符串" })
  @MaxLength(120, { message: "计划标题不能超过 120 字" })
  title?: string;

  @IsIn(PAYMENT_PLAN_PERIOD_TYPES, { message: "计划周期类型无效" })
  periodType!: PaymentPlanPeriodType;

  @IsString({ message: "周期开始日期不能为空" })
  @Matches(DATE_ONLY_PATTERN, { message: "周期开始日期格式必须为 YYYY-MM-DD" })
  periodStartDate!: string;

  @IsString({ message: "周期结束日期不能为空" })
  @Matches(DATE_ONLY_PATTERN, { message: "周期结束日期格式必须为 YYYY-MM-DD" })
  periodEndDate!: string;

  @IsOptional()
  @IsString({ message: "计划备注必须为字符串" })
  @MaxLength(1000, { message: "计划备注不能超过 1000 字" })
  remark?: string | null;

  @IsArray({ message: "计划明细必须为数组" })
  @ArrayMaxSize(200, { message: "单张资金计划表最多包含 200 条明细" })
  @ValidateNested({ each: true })
  @Type(() => PaymentPlanItemInputDto)
  items!: PaymentPlanItemInputDto[];
}

export class UpdatePaymentPlanDto {
  @IsOptional()
  @IsString({ message: "项目标识必须为字符串" })
  @IsNotEmpty({ message: "请选择所属项目" })
  projectId?: string;

  @IsOptional()
  @IsString({ message: "计划标题必须为字符串" })
  @MaxLength(120, { message: "计划标题不能超过 120 字" })
  title?: string;

  @IsOptional()
  @IsIn(PAYMENT_PLAN_PERIOD_TYPES, { message: "计划周期类型无效" })
  periodType?: PaymentPlanPeriodType;

  @IsOptional()
  @IsString({ message: "周期开始日期必须为字符串" })
  @Matches(DATE_ONLY_PATTERN, { message: "周期开始日期格式必须为 YYYY-MM-DD" })
  periodStartDate?: string;

  @IsOptional()
  @IsString({ message: "周期结束日期必须为字符串" })
  @Matches(DATE_ONLY_PATTERN, { message: "周期结束日期格式必须为 YYYY-MM-DD" })
  periodEndDate?: string;

  @IsOptional()
  @IsString({ message: "计划备注必须为字符串" })
  @MaxLength(1000, { message: "计划备注不能超过 1000 字" })
  remark?: string | null;

  @IsArray({ message: "计划明细必须为数组" })
  @ArrayMaxSize(200, { message: "单张资金计划表最多包含 200 条明细" })
  @ValidateNested({ each: true })
  @Type(() => PaymentPlanItemInputDto)
  items!: PaymentPlanItemInputDto[];
}

export class DeletePaymentPlanDto {
  @IsOptional()
  @IsString({ message: "作废原因必须为字符串" })
  @MaxLength(500, { message: "作废原因不能超过 500 字" })
  reason?: string;
}

export class SubmitPaymentPlanDto {
  @IsString({ message: "计划更新时间令牌不能为空" })
  @IsNotEmpty({ message: "请提供最新计划更新时间令牌" })
  expectedUpdatedAt!: string;
}

export class WithdrawPaymentPlanDto {
  @IsOptional()
  @IsString({ message: "撤回原因必须为字符串" })
  @MaxLength(500, { message: "撤回原因不能超过 500 字" })
  reason?: string;
}

export class ApprovePaymentPlanDto {
  @IsOptional()
  @IsString({ message: "审批意见必须为字符串" })
  @MaxLength(500, { message: "审批意见不能超过 500 字" })
  comment?: string;

  @IsOptional()
  @IsString({ message: "自审原因必须为字符串" })
  @MaxLength(500, { message: "自审原因不能超过 500 字" })
  selfReviewReason?: string;

  @IsOptional()
  @IsString({ message: "确认密码必须为字符串" })
  @MaxLength(200, { message: "确认密码长度无效" })
  confirmationPassword?: string;

  @IsOptional()
  @IsString({ message: "审批轮次标识必须为字符串" })
  expectedApprovalInstanceId?: string;
}

export class RejectPaymentPlanDto {
  @IsString({ message: "驳回原因不能为空" })
  @IsNotEmpty({ message: "请填写驳回原因" })
  @MaxLength(500, { message: "驳回原因不能超过 500 字" })
  reason!: string;

  @IsOptional()
  @IsIn(["reject", "return_to_applicant", "return_to_previous", "reject_previous"], {
    message: "驳回处理方式无效"
  })
  decision?: "reject" | "return_to_applicant" | "return_to_previous" | "reject_previous";

  @IsOptional()
  @IsIn(["reject", "return_to_applicant", "return_to_previous", "reject_previous"], {
    message: "驳回处理方式无效"
  })
  mode?: "reject" | "return_to_applicant" | "return_to_previous" | "reject_previous";

  @IsOptional()
  @IsString({ message: "审批轮次标识必须为字符串" })
  expectedApprovalInstanceId?: string;
}
