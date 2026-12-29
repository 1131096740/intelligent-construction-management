import { Type } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, Matches, MaxLength, Min, ValidateNested } from "class-validator";
import { BankFeeSourceAllocationInputDto } from "../../fund-account/bank-fee.dto";

export class CompanyTransferListQueryDto {
  @IsOptional()
  @IsString({ message: "项目标识必须是文字" })
  @MaxLength(128, { message: "项目标识超出长度限制" })
  projectId?: string;

  @IsOptional()
  @IsString({ message: "公司标识必须是文字" })
  @MaxLength(128, { message: "公司标识超出长度限制" })
  companyId?: string;

  @IsOptional()
  @IsString({ message: "统计基准日必须是文字" })
  @MaxLength(32, { message: "统计基准日格式不正确" })
  asOf?: string;

  @IsOptional()
  @IsString({ message: "筛选标记必须是文字" })
  @MaxLength(16, { message: "筛选标记格式不正确" })
  projectsOnly?: string;

  @IsOptional()
  @IsString({ message: "页码必须是文字" })
  @MaxLength(16, { message: "页码格式不正确" })
  page?: string;

  @IsOptional()
  @IsString({ message: "互转记录标识必须是文字" })
  @MaxLength(128, { message: "互转记录标识超出长度限制" })
  transferId?: string;

  @IsOptional()
  @IsString({ message: "原往来标识必须是文字" })
  @MaxLength(200, { message: "原往来标识超出长度限制" })
  originalSource?: string;
}

export class CompanyTransferExportQueryDto {
  @IsOptional()
  @IsString({ message: "项目标识必须是文字" })
  @MaxLength(128, { message: "项目标识超出长度限制" })
  projectId?: string;

  @IsOptional()
  @IsString({ message: "公司标识必须是文字" })
  @MaxLength(128, { message: "公司标识超出长度限制" })
  companyId?: string;

  @IsOptional()
  @IsString({ message: "统计基准日必须是文字" })
  @MaxLength(32, { message: "统计基准日格式不正确" })
  asOf?: string;

  @IsOptional()
  @IsString({ message: "筛选标记必须是文字" })
  @MaxLength(16, { message: "筛选标记格式不正确" })
  projectsOnly?: string;
}

export class CreateCompanyTransferDto {
  @IsIn(["storage", "loan", "repayment"], { message: "请选择有效的公司互转类别" })
  kind!: "storage" | "loan" | "repayment";

  @IsString({ message: "转出公司标识必须是文字" })
  @MaxLength(128, { message: "转出公司标识超出长度限制" })
  sourceCompanyId!: string;

  @IsString({ message: "转入公司标识必须是文字" })
  @MaxLength(128, { message: "转入公司标识超出长度限制" })
  destinationCompanyId!: string;

  @IsOptional()
  @IsString({ message: "代还债务人公司标识必须是文字" })
  @MaxLength(128, { message: "代还债务人公司标识超出长度限制" })
  repaymentDebtorCompanyId?: string | null;

  @IsOptional()
  @IsString({ message: "转出项目标识必须是文字" })
  @MaxLength(128, { message: "转出项目标识超出长度限制" })
  sourceProjectId?: string | null;

  @IsOptional()
  @IsString({ message: "转入项目标识必须是文字" })
  @MaxLength(128, { message: "转入项目标识超出长度限制" })
  destinationProjectId?: string | null;

  @IsOptional()
  @IsString({ message: "转出银行账号必须是文字" })
  @MaxLength(128, { message: "转出银行账号超出长度限制" })
  sourceAccount?: string | null;

  @IsOptional()
  @IsString({ message: "转入银行账号必须是文字" })
  @MaxLength(128, { message: "转入银行账号超出长度限制" })
  destinationAccount?: string | null;

  @IsOptional()
  @IsString({ message: "银行账号备注必须是文字" })
  @MaxLength(500, { message: "银行账号备注最多五百字" })
  accountRemark?: string | null;

  @IsString({ message: "互转金额必须是分单位文字" })
  @MaxLength(32, { message: "互转金额超出范围" })
  amountCents!: string;

  @IsOptional()
  @IsString({ message: "互转金额元文本必须是文字" })
  @MaxLength(64, { message: "互转金额元文本超出范围" })
  amountYuan?: string | null;

  @IsOptional()
  @IsString({ message: "原往来选择项必须是文字" })
  @MaxLength(256, { message: "原往来选择项超出长度限制" })
  original?: string | null;

  @IsOptional()
  @IsString({ message: "原借款记录标识必须是文字" })
  @MaxLength(128, { message: "原借款记录标识超出长度限制" })
  originalTransferId?: string;

  @IsOptional()
  @IsString({ message: "原代付记录标识必须是文字" })
  @MaxLength(128, { message: "原代付记录标识超出长度限制" })
  originalProxyId?: string;

  @IsOptional()
  @IsString({ message: "原资金往来标识必须是文字" })
  @MaxLength(128, { message: "原资金往来标识超出长度限制" })
  originalFundMovementRelationshipId?: string;

  @IsOptional()
  @IsString({ message: "原往来关系标识必须是文字" })
  @MaxLength(128, { message: "原往来关系标识超出长度限制" })
  originalInterEntityRelationshipId?: string;

  @IsOptional()
  @IsString({ message: "原经营付款标识必须是文字" })
  @MaxLength(128, { message: "原经营付款标识超出长度限制" })
  originalOperationalPaymentId?: string;

  @IsString({ message: "互转用途必须是文字" })
  @MaxLength(2000, { message: "互转用途最多两千字" })
  reason!: string;

  @IsOptional()
  @IsString({ message: "互转申请依据标识必须是文字" })
  @MaxLength(128, { message: "互转申请依据标识超出长度限制" })
  evidenceFileId?: string | null;

  @IsString({ message: "请输入当前登录密码" })
  @MaxLength(256, { message: "密码格式不正确" })
  confirmationPassword!: string;

  @IsString({ message: "幂等操作凭据必须是文字" })
  @MaxLength(128, { message: "幂等操作凭据超出长度限制" })
  idempotencyKey!: string;
}

export class DecideCompanyTransferDto {
  @IsIn(["approve", "reject", "withdraw", "return_to_previous", "reject_previous"], { message: "请选择有效的审批决定" })
  action!: "approve" | "reject" | "withdraw" | "return_to_previous" | "reject_previous";

  @IsOptional()
  @IsString({ message: "审批说明必须是文字" })
  @MaxLength(2000, { message: "审批说明最多两千字" })
  comment?: string;

  @IsOptional()
  @IsString({ message: "请输入当前登录密码" })
  @MaxLength(256, { message: "密码格式不正确" })
  confirmationPassword?: string;

  @IsOptional()
  @IsInt({ message: "审批职责序号必须是整数" })
  @Min(0, { message: "审批职责序号不能为负数" })
  nodeIndex?: number;

  @IsOptional()
  @IsString({ message: "自审说明必须是文字" })
  @MaxLength(2000, { message: "自审说明最多两千字" })
  selfReviewReason?: string;
}

export class UpdateCompanyTransferDraftDto {
  @IsIn(["storage", "loan", "repayment"], { message: "请选择有效的公司互转类别" })
  kind!: "storage" | "loan" | "repayment";

  @IsString({ message: "转出公司标识必须是文字" })
  @MaxLength(128, { message: "转出公司标识超出长度限制" })
  sourceCompanyId!: string;

  @IsString({ message: "转入公司标识必须是文字" })
  @MaxLength(128, { message: "转入公司标识超出长度限制" })
  destinationCompanyId!: string;

  @IsOptional()
  @IsString({ message: "代还债务人公司标识必须是文字" })
  @MaxLength(128, { message: "代还债务人公司标识超出长度限制" })
  repaymentDebtorCompanyId?: string | null;

  @IsOptional()
  @IsString({ message: "转出项目标识必须是文字" })
  @MaxLength(128, { message: "转出项目标识超出长度限制" })
  sourceProjectId?: string | null;

  @IsOptional()
  @IsString({ message: "转入项目标识必须是文字" })
  @MaxLength(128, { message: "转入项目标识超出长度限制" })
  destinationProjectId?: string | null;

  @IsOptional()
  @IsString({ message: "转出银行账号必须是文字" })
  @MaxLength(128, { message: "转出银行账号超出长度限制" })
  sourceAccount?: string | null;

  @IsOptional()
  @IsString({ message: "转入银行账号必须是文字" })
  @MaxLength(128, { message: "转入银行账号超出长度限制" })
  destinationAccount?: string | null;

  @IsOptional()
  @IsString({ message: "银行账号备注必须是文字" })
  @MaxLength(500, { message: "银行账号备注最多五百字" })
  accountRemark?: string | null;

  @IsString({ message: "互转金额必须是分单位文字" })
  @MaxLength(32, { message: "互转金额超出范围" })
  amountCents!: string;

  @IsOptional()
  @IsString({ message: "原借款记录标识必须是文字" })
  @MaxLength(128, { message: "原借款记录标识超出长度限制" })
  originalTransferId?: string | null;

  @IsOptional()
  @IsString({ message: "原代付记录标识必须是文字" })
  @MaxLength(128, { message: "原代付记录标识超出长度限制" })
  originalProxyId?: string | null;

  @IsOptional()
  @IsString({ message: "原资金往来标识必须是文字" })
  @MaxLength(128, { message: "原资金往来标识超出长度限制" })
  originalFundMovementRelationshipId?: string | null;

  @IsOptional()
  @IsString({ message: "原往来关系标识必须是文字" })
  @MaxLength(128, { message: "原往来关系标识超出长度限制" })
  originalInterEntityRelationshipId?: string | null;

  @IsOptional()
  @IsString({ message: "原经营付款标识必须是文字" })
  @MaxLength(128, { message: "原经营付款标识超出长度限制" })
  originalOperationalPaymentId?: string | null;

  @IsString({ message: "互转用途必须是文字" })
  @MaxLength(2000, { message: "互转用途最多两千字" })
  reason!: string;

  @IsOptional()
  @IsString({ message: "互转申请依据标识必须是文字" })
  @MaxLength(128, { message: "互转申请依据标识超出长度限制" })
  evidenceFileId?: string | null;
}

export class ResubmitCompanyTransferDto {
  @IsOptional()
  @IsIn(["storage", "loan", "repayment"], { message: "请选择有效的公司互转类别" })
  kind?: "storage" | "loan" | "repayment";

  @IsOptional()
  @IsString({ message: "转出公司标识必须是文字" })
  @MaxLength(128, { message: "转出公司标识超出长度限制" })
  sourceCompanyId?: string;

  @IsOptional()
  @IsString({ message: "转入公司标识必须是文字" })
  @MaxLength(128, { message: "转入公司标识超出长度限制" })
  destinationCompanyId?: string;

  @IsOptional()
  @IsString({ message: "代还债务人公司标识必须是文字" })
  @MaxLength(128, { message: "代还债务人公司标识超出长度限制" })
  repaymentDebtorCompanyId?: string | null;

  @IsOptional()
  @IsString({ message: "转出项目标识必须是文字" })
  @MaxLength(128, { message: "转出项目标识超出长度限制" })
  sourceProjectId?: string | null;

  @IsOptional()
  @IsString({ message: "转入项目标识必须是文字" })
  @MaxLength(128, { message: "转入项目标识超出长度限制" })
  destinationProjectId?: string | null;

  @IsOptional()
  @IsString({ message: "转出银行账号必须是文字" })
  @MaxLength(128, { message: "转出银行账号超出长度限制" })
  sourceAccount?: string | null;

  @IsOptional()
  @IsString({ message: "转入银行账号必须是文字" })
  @MaxLength(128, { message: "转入银行账号超出长度限制" })
  destinationAccount?: string | null;

  @IsOptional()
  @IsString({ message: "银行账号备注必须是文字" })
  @MaxLength(500, { message: "银行账号备注最多五百字" })
  accountRemark?: string | null;

  @IsOptional()
  @IsString({ message: "互转金额必须是分单位文字" })
  @MaxLength(32, { message: "互转金额超出范围" })
  amountCents?: string;

  @IsOptional()
  @IsString({ message: "原借款记录标识必须是文字" })
  @MaxLength(128, { message: "原借款记录标识超出长度限制" })
  originalTransferId?: string | null;

  @IsOptional()
  @IsString({ message: "原代付记录标识必须是文字" })
  @MaxLength(128, { message: "原代付记录标识超出长度限制" })
  originalProxyId?: string | null;

  @IsOptional()
  @IsString({ message: "原资金往来标识必须是文字" })
  @MaxLength(128, { message: "原资金往来标识超出长度限制" })
  originalFundMovementRelationshipId?: string | null;

  @IsOptional()
  @IsString({ message: "原往来关系标识必须是文字" })
  @MaxLength(128, { message: "原往来关系标识超出长度限制" })
  originalInterEntityRelationshipId?: string | null;

  @IsOptional()
  @IsString({ message: "原经营付款标识必须是文字" })
  @MaxLength(128, { message: "原经营付款标识超出长度限制" })
  originalOperationalPaymentId?: string | null;

  @IsOptional()
  @IsString({ message: "互转用途必须是文字" })
  @MaxLength(2000, { message: "互转用途最多两千字" })
  reason?: string;

  @IsOptional()
  @IsString({ message: "互转申请依据标识必须是文字" })
  @MaxLength(128, { message: "互转申请依据标识超出长度限制" })
  evidenceFileId?: string | null;
}

export class AbandonCompanyTransferDto {
  @IsOptional()
  @IsString({ message: "放弃原因必须是文字" })
  @MaxLength(1000, { message: "放弃原因最多一千字" })
  reason?: string;
}

export class ExecuteCompanyTransferDto {
  @IsIn(["outgoing", "incoming", "returned", "settled_return"], { message: "请选择有效的收付动作类别" })
  kind!: "outgoing" | "incoming" | "returned" | "settled_return";

  @IsOptional()
  @IsString({ message: "原出款记录标识必须是文字" })
  @MaxLength(128, { message: "原出款记录标识超出长度限制" })
  outgoingEventId?: string;

  @IsOptional()
  @IsString({ message: "原到账记录标识必须是文字" })
  @MaxLength(128, { message: "原到账记录标识超出长度限制" })
  incomingEventId?: string;

  @IsOptional()
  @IsString({ message: "退回说明必须是文字" })
  @MaxLength(2000, { message: "退回说明最多两千字" })
  reason?: string;

  @IsString({ message: "银行流水标识必须是文字" })
  @MaxLength(128, { message: "银行流水标识超出长度限制" })
  observationId!: string;

  @IsString({ message: "幂等操作凭据必须是文字" })
  @MaxLength(128, { message: "幂等操作凭据超出长度限制" })
  idempotencyKey!: string;

  @IsString({ message: "请输入当前登录密码" })
  @MaxLength(256, { message: "密码格式不正确" })
  confirmationPassword!: string;
}

export class RequestOriginalDebtCorrectionDto {
  @IsString({ message: "正确原债标识必须是文字" })
  @MaxLength(200, { message: "正确原债标识超出长度限制" })
  targetOriginalSource!: string;

  @IsString({ message: "更正原因必须是文字" })
  @MaxLength(2000, { message: "更正原因最多两千字" })
  reason!: string;

  @IsString({ message: "更正操作凭据必须是文字" })
  @MaxLength(128, { message: "更正操作凭据超出长度限制" })
  idempotencyKey!: string;
}

export class ConfirmOriginalDebtCorrectionDto {
  @IsString({ message: "复核操作凭据必须是文字" })
  @MaxLength(128, { message: "复核操作凭据超出长度限制" })
  idempotencyKey!: string;

  @IsString({ message: "请输入当前登录密码" })
  @MaxLength(256, { message: "密码格式不正确" })
  confirmationPassword!: string;

  @IsOptional()
  @IsString({ message: "自审原因必须是文字" })
  @MaxLength(2000, { message: "自审原因最多两千字" })
  selfReviewReason?: string;
}

export class RegisteredCompanyTransferSourceAllocationDto {
  @IsString({ message: "资金来源批次标识必须是文字" })
  @MaxLength(128, { message: "资金来源批次标识超出长度限制" })
  sourceBatchId!: string;

  @IsString({ message: "来源分摊金额必须是分单位文字" })
  @MaxLength(32, { message: "来源分摊金额超出范围" })
  amountCents!: string;
}

export class RegisteredCompanyTransferProjectAllocationDto {
  @IsIn(["project", "pending", "company_daily"], { message: "资金归属类别无效" })
  projectStatus!: "project" | "pending" | "company_daily";

  @IsOptional()
  @IsString({ message: "归属项目标识必须是文字" })
  @MaxLength(128, { message: "归属项目标识超出长度限制" })
  projectId?: string | null;

  @IsString({ message: "项目分摊金额必须是分单位文字" })
  @MaxLength(32, { message: "项目分摊金额超出范围" })
  amountCents!: string;
}

export class ExecuteRegisteredCompanyTransferDto {
  @IsString({ message: "实际转账日期必须是文字" })
  @Matches(/^\d{4}-\d{2}-\d{2}$/u, { message: "实际转账日期格式须为 YYYY-MM-DD" })
  paidOn!: string;

  @IsString({ message: "本次实付金额必须是分单位文字" })
  @MaxLength(32, { message: "本次实付金额超出范围" })
  amountCents!: string;

  @IsString({ message: "转出账户当前余额版本标识必须是文字" })
  @MaxLength(128, { message: "转出账户当前余额版本标识超出长度限制" })
  expectedSourceRegistrationId!: string;

  @IsString({ message: "转入账户当前余额版本标识必须是文字" })
  @MaxLength(128, { message: "转入账户当前余额版本标识超出长度限制" })
  expectedDestinationRegistrationId!: string;

  @IsOptional()
  @IsArray({ message: "请提供转出资金来源分摊明细" })
  @ArrayMinSize(1, { message: "请至少选择一条转出资金来源批次" })
  @ValidateNested({ each: true })
  @Type(() => RegisteredCompanyTransferSourceAllocationDto)
  sourceAllocations?: RegisteredCompanyTransferSourceAllocationDto[];

  @IsOptional()
  @IsArray({ message: "请提供按项目归属分摊的转出资金来源" })
  @ArrayMinSize(1, { message: "请至少选择一个转出资金归属项目" })
  @ValidateNested({ each: true })
  @Type(() => RegisteredCompanyTransferProjectAllocationDto)
  projectAllocations?: RegisteredCompanyTransferProjectAllocationDto[];

  @IsString({ message: "请上传银行回单文件" })
  @MaxLength(128, { message: "银行回单文件标识超出长度限制" })
  voucherFileId!: string;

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
  @IsString({ message: "财务主管代办原因必须是文字" })
  @MaxLength(500, { message: "财务主管代办原因最多五百字" })
  directorProxyReason?: string;

  @IsOptional()
  @IsBoolean({ message: "是否作废剩余额度须为布尔值" })
  voidRemainingAfterPayment?: boolean;

  @IsOptional()
  @IsString({ message: "作废剩余额度原因必须是文字" })
  @MaxLength(500, { message: "作废剩余额度原因最多五百字" })
  voidRemainingReason?: string;

  @IsString({ message: "请输入当前登录密码" })
  @MaxLength(256, { message: "密码格式不正确" })
  confirmationPassword!: string;

  @IsString({ message: "幂等操作凭据必须是文字" })
  @MaxLength(128, { message: "幂等操作凭据超出长度限制" })
  idempotencyKey!: string;
}

export class VoidCompanyTransferRemainingDto {
  @IsString({ message: "请填写作废剩余额度原因" })
  @MaxLength(500, { message: "作废原因最多五百字" })
  reason!: string;

  @IsString({ message: "请输入当前登录密码" })
  @MaxLength(256, { message: "密码格式不正确" })
  confirmationPassword!: string;
}

export class ReverseRegisteredCompanyTransferExecutionDto {
  @IsString({ message: "请填写冲销原因" })
  @MaxLength(500, { message: "冲销原因最多五百字" })
  reason!: string;

  @IsString({ message: "请输入当前登录密码" })
  @MaxLength(256, { message: "密码格式不正确" })
  confirmationPassword!: string;

  @IsString({ message: "幂等操作凭据必须是文字" })
  @MaxLength(128, { message: "幂等操作凭据超出长度限制" })
  idempotencyKey!: string;
}
