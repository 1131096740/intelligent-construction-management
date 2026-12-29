import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min
} from "class-validator";
import { TEMPORARY_ADVANCE_EXPENSE_CATEGORY_OPTIONS } from "@jiangkong/shared-domain";
import {
  IsCanonicalMoneyText,
  IsMaxUnicodeTextLength,
  IsOptionalNonBlankText,
  IsRequiredText
} from "../../validation/static-field-validation";

const EXPENSE_CATEGORY_VALUES = TEMPORARY_ADVANCE_EXPENSE_CATEGORY_OPTIONS.map(
  (item) => item.value
);

export class CreateTemporaryContractAdvanceDto {
  @IsRequiredText({
    requiredMessage: "请选择所属项目",
    typeMessage: "所属项目编号必须是文字",
    blankMessage: "所属项目不能为空白"
  })
  projectId!: string;

  @IsRequiredText({
    requiredMessage: "请选择我方付款主体公司",
    typeMessage: "我方付款主体公司编号必须是文字",
    blankMessage: "我方付款主体公司不能为空白"
  })
  payerCompanyEntityId!: string;

  @IsOptionalNonBlankText({
    typeMessage: "收款方合作单位编号必须是文字",
    blankMessage: "收款方合作单位编号不能为空白"
  })
  payeeBusinessPartyId?: string;

  @IsRequiredText({
    requiredMessage: "请填写收款方名称",
    typeMessage: "收款方名称必须是文字",
    blankMessage: "收款方名称不能为空白"
  })
  @IsMaxUnicodeTextLength({ max: 120, message: "收款方名称不能超过 120 个字" })
  payeeName!: string;

  @IsOptionalNonBlankText({
    typeMessage: "收款方信用代码必须是文字",
    blankMessage: "收款方信用代码不能为空白"
  })
  @IsMaxUnicodeTextLength({ max: 64, message: "收款方信用代码不能超过 64 个字符" })
  payeeCreditCode?: string;

  @IsOptionalNonBlankText({
    typeMessage: "收款开户行必须是文字",
    blankMessage: "收款开户行不能为空白"
  })
  @IsMaxUnicodeTextLength({ max: 120, message: "收款开户行不能超过 120 个字" })
  payeeBankName?: string;

  @IsOptionalNonBlankText({
    typeMessage: "收款银行账号必须是文字",
    blankMessage: "收款银行账号不能为空白"
  })
  @IsMaxUnicodeTextLength({ max: 64, message: "收款银行账号不能超过 64 个字符" })
  payeeBankAccount?: string;

  @IsRequiredText({
    requiredMessage: "请填写拟签合同事项",
    typeMessage: "拟签合同事项必须是文字",
    blankMessage: "拟签合同事项不能为空白"
  })
  @IsMaxUnicodeTextLength({ max: 500, message: "拟签合同事项不能超过 500 个字" })
  expectedContractSummary!: string;

  @IsRequiredText({
    requiredMessage: "请填写未签合同急付原因",
    typeMessage: "急付原因必须是文字",
    blankMessage: "急付原因不能为空白"
  })
  @IsMaxUnicodeTextLength({ max: 1000, message: "急付原因不能超过 1000 个字" })
  urgencyReason!: string;

  @IsRequiredText({
    requiredMessage: "请选择预计补签合同日期",
    typeMessage: "预计补签合同日期必须是文字",
    blankMessage: "预计补签合同日期不能为空白"
  })
  expectedSignDate!: string;

  @IsCanonicalMoneyText({
    typeMessage: "申请金额格式不正确",
    formatMessage: "申请金额必须按分填写为正整数"
  })
  requestedAmountCents!: string;

  @IsArray({ message: "请至少上传 1 份急付依据附件" })
  @ArrayMinSize(1, { message: "请至少上传 1 份急付依据附件（报价单、请示或沟通确认等）" })
  @ArrayMaxSize(10, { message: "急付依据附件最多上传 10 份" })
  @IsString({ each: true, message: "附件编号必须是文字" })
  attachmentFileIds!: string[];
}

export class ReviseTemporaryContractAdvanceDto {
  @IsISO8601({}, { message: "单据更新时间格式不正确，请刷新后重试" })
  expectedUpdatedAt!: string;

  @IsOptionalNonBlankText({
    typeMessage: "所属项目编号必须是文字",
    blankMessage: "所属项目不能为空白"
  })
  projectId?: string;

  @IsOptionalNonBlankText({
    typeMessage: "我方付款主体公司编号必须是文字",
    blankMessage: "我方付款主体公司不能为空白"
  })
  payerCompanyEntityId?: string;

  @IsOptional()
  @IsString({ message: "收款方合作单位编号必须是文字" })
  payeeBusinessPartyId?: string | null;

  @IsOptionalNonBlankText({
    typeMessage: "收款方名称必须是文字",
    blankMessage: "收款方名称不能为空白"
  })
  @IsMaxUnicodeTextLength({ max: 120, message: "收款方名称不能超过 120 个字" })
  payeeName?: string;

  @IsOptional()
  @IsString({ message: "收款方信用代码必须是文字" })
  @IsMaxUnicodeTextLength({ max: 64, message: "收款方信用代码不能超过 64 个字符" })
  payeeCreditCode?: string | null;

  @IsOptional()
  @IsString({ message: "收款开户行必须是文字" })
  @IsMaxUnicodeTextLength({ max: 120, message: "收款开户行不能超过 120 个字" })
  payeeBankName?: string | null;

  @IsOptional()
  @IsString({ message: "收款银行账号必须是文字" })
  @IsMaxUnicodeTextLength({ max: 64, message: "收款银行账号不能超过 64 个字符" })
  payeeBankAccount?: string | null;

  @IsRequiredText({
    requiredMessage: "请填写拟签合同事项",
    typeMessage: "拟签合同事项必须是文字",
    blankMessage: "拟签合同事项不能为空白"
  })
  @IsMaxUnicodeTextLength({ max: 500, message: "拟签合同事项不能超过 500 个字" })
  expectedContractSummary!: string;

  @IsRequiredText({
    requiredMessage: "请填写未签合同急付原因",
    typeMessage: "急付原因必须是文字",
    blankMessage: "急付原因不能为空白"
  })
  @IsMaxUnicodeTextLength({ max: 1000, message: "急付原因不能超过 1000 个字" })
  urgencyReason!: string;

  @IsRequiredText({
    requiredMessage: "请选择预计补签合同日期",
    typeMessage: "预计补签合同日期必须是文字",
    blankMessage: "预计补签合同日期不能为空白"
  })
  expectedSignDate!: string;

  @IsCanonicalMoneyText({
    typeMessage: "申请金额格式不正确",
    formatMessage: "申请金额必须按分填写为正整数"
  })
  requestedAmountCents!: string;

  @IsOptional()
  @IsArray({ message: "附件列表格式不正确" })
  @ArrayMinSize(1, { message: "请至少保留 1 份急付依据附件" })
  @ArrayMaxSize(10, { message: "急付依据附件最多上传 10 份" })
  @IsString({ each: true, message: "附件编号必须是文字" })
  attachmentFileIds?: string[];
}

export class SaveTemporaryContractAdvanceDraftDto extends ReviseTemporaryContractAdvanceDto {}

export class AbandonTemporaryContractAdvanceDto {
  @IsISO8601({}, { message: "单据更新时间格式不正确，请刷新后重试" })
  expectedUpdatedAt!: string;

  @IsRequiredText({
    requiredMessage: "请填写放弃或作废原因",
    typeMessage: "放弃或作废原因必须是文字",
    blankMessage: "放弃或作废原因不能为空白"
  })
  @IsMaxUnicodeTextLength({ max: 500, message: "放弃或作废原因不能超过 500 个字" })
  reason!: string;

  @IsOptional()
  @IsString({ message: "当前登录密码必须是文字" })
  @IsMaxUnicodeTextLength({ max: 256, message: "当前登录密码格式不正确" })
  confirmationPassword?: string;
}

export class WithdrawTemporaryContractAdvanceApprovalDto {
  @IsOptionalNonBlankText({
    typeMessage: "审批实例编号必须是文字",
    blankMessage: "审批实例编号不能为空白"
  })
  expectedApprovalInstanceId?: string;

  @IsOptional()
  @IsString({ message: "撤回原因必须是文字" })
  @MaxLength(500, { message: "撤回原因不能超过 500 字" })
  reason?: string;
}

export class ReviewTemporaryContractAdvanceApprovalDto {
  @IsIn(["approve", "return_to_applicant", "reject", "return_to_previous", "reject_previous"], {
    message: "审批决定不正确"
  })
  decision!: "approve" | "return_to_applicant" | "reject" | "return_to_previous" | "reject_previous";

  @IsISO8601({}, { message: "预期单据版本格式不正确" })
  expectedUpdatedAt!: string;

  @IsRequiredText({
    requiredMessage: "缺少预期审批实例",
    typeMessage: "预期审批实例必须是文字",
    blankMessage: "预期审批实例不能为空白"
  })
  expectedApprovalInstanceId!: string;

  @IsOptional()
  @IsInt({ message: "预期审批节点必须是整数" })
  @Min(0, { message: "预期审批节点不能小于 0" })
  expectedNodeIndex?: number;

  @IsISO8601({}, { message: "预期审批版本格式不正确" })
  expectedApprovalUpdatedAt!: string;

  @IsOptional()
  @IsCanonicalMoneyText({
    typeMessage: "批准金额格式不正确",
    formatMessage: "批准金额必须按分填写为正整数"
  })
  approvedAmountCents?: string;

  @IsOptional()
  @IsString({ message: "审批意见必须是文字" })
  @IsMaxUnicodeTextLength({ max: 500, message: "审批意见不能超过 500 个字" })
  comment?: string;

  @IsOptional()
  @IsString({ message: "自审原因必须是文字" })
  @IsMaxUnicodeTextLength({ max: 500, message: "自审原因不能超过 500 个字" })
  selfReviewReason?: string;

  @IsOptional()
  @IsString({ message: "当前登录密码必须是文字" })
  @IsMaxUnicodeTextLength({ max: 256, message: "当前登录密码格式不正确" })
  confirmationPassword?: string;
}

export class RecordTemporaryContractAdvanceExecutionDto {
  @IsISO8601({}, { message: "预期单据版本格式不正确" })
  expectedUpdatedAt!: string;

  @IsUUID("4", { message: "实付登记幂等键必须是 UUID" })
  idempotencyKey!: string;

  @IsCanonicalMoneyText({
    typeMessage: "实付金额格式不正确",
    formatMessage: "实付金额必须按分填写为正整数"
  })
  amountCents!: string;

  @IsRequiredText({
    requiredMessage: "请选择实际付款日期",
    typeMessage: "实际付款日期必须是文字",
    blankMessage: "实际付款日期不能为空白"
  })
  paidAt!: string;

  @IsRequiredText({
    requiredMessage: "请上传银行打款凭证",
    typeMessage: "打款凭证编号必须是文字",
    blankMessage: "打款凭证编号不能为空白"
  })
  voucherFileId!: string;

  @IsRequiredText({
    requiredMessage: "请输入当前登录密码确认实付",
    typeMessage: "登录密码必须是文字",
    blankMessage: "登录密码不能为空白"
  })
  confirmationPassword!: string;

  @IsOptionalNonBlankText({
    typeMessage: "实付备注必须是文字",
    blankMessage: "实付备注不能为空白"
  })
  @IsMaxUnicodeTextLength({ max: 300, message: "实付备注不能超过 300 个字" })
  note?: string;

  @IsOptional()
  @IsString({ message: "财务主管代办原因必须是文字" })
  @IsMaxUnicodeTextLength({ max: 500, message: "财务主管代办原因不能超过 500 个字" })
  directorProxyReason?: string;

  @IsOptional()
  @IsString({ message: "实际付款资金账户必须是文字" })
  @IsMaxUnicodeTextLength({ max: 200, message: "实际付款资金账户格式不正确" })
  scopeKey?: string;

  @IsOptional()
  @IsIn(["not_included", "included_in_opening"], {
    message: "期初归属处理方式只能是未含期初或已含期初"
  })
  openingTreatment?: "not_included" | "included_in_opening";

  @IsOptional()
  @IsBoolean({ message: "作废剩余未付选项格式不正确" })
  voidRemainingAfterPayment?: boolean;

  @IsOptional()
  @IsString({ message: "作废剩余未付原因必须是文字" })
  @MaxLength(500, { message: "作废剩余未付原因不能超过 500 个字" })
  voidRemainingReason?: string;
}

export class BindTemporaryContractAdvanceContractDto {
  @IsISO8601({}, { message: "预期单据版本格式不正确" })
  expectedUpdatedAt!: string;

  @IsUUID("4", { message: "转挂合同幂等键必须是 UUID" })
  idempotencyKey!: string;

  @IsRequiredText({
    requiredMessage: "请选择已生效的正式合同",
    typeMessage: "合同编号必须是文字",
    blankMessage: "合同编号不能为空白"
  })
  contractId!: string;

  @IsRequiredText({
    requiredMessage: "请选择已生效的合同版本",
    typeMessage: "合同版本编号必须是文字",
    blankMessage: "合同版本编号不能为空白"
  })
  contractVersionId!: string;

  @IsCanonicalMoneyText({
    typeMessage: "转挂金额格式不正确",
    formatMessage: "转挂金额必须按分填写为正整数"
  })
  amountCents!: string;

  @IsRequiredText({
    requiredMessage: "请填写转挂核销说明",
    typeMessage: "转挂核销说明必须是文字",
    blankMessage: "转挂核销说明不能为空白"
  })
  @IsMaxUnicodeTextLength({ max: 500, message: "转挂核销说明不能超过 500 个字" })
  note!: string;
}

export class RecordTemporaryContractAdvanceRefundDto {
  @IsISO8601({}, { message: "预期单据版本格式不正确" })
  expectedUpdatedAt!: string;

  @IsUUID("4", { message: "退款登记幂等键必须是 UUID" })
  idempotencyKey!: string;

  @IsRequiredText({
    requiredMessage: "请选择对应的原实付记录",
    typeMessage: "原实付记录编号必须是文字",
    blankMessage: "原实付记录编号不能为空白"
  })
  executionId!: string;

  @IsCanonicalMoneyText({
    typeMessage: "退款金额格式不正确",
    formatMessage: "退款金额必须按分填写为正整数"
  })
  amountCents!: string;

  @IsRequiredText({
    requiredMessage: "请选择退款到账日期",
    typeMessage: "退款到账日期必须是文字",
    blankMessage: "退款到账日期不能为空白"
  })
  receivedAt!: string;

  @IsRequiredText({
    requiredMessage: "请上传银行退款回单凭证",
    typeMessage: "退款凭证编号必须是文字",
    blankMessage: "退款凭证编号不能为空白"
  })
  voucherFileId!: string;

  @IsRequiredText({
    requiredMessage: "请填写退款核销原因",
    typeMessage: "退款核销原因必须是文字",
    blankMessage: "退款核销原因不能为空白"
  })
  @IsMaxUnicodeTextLength({ max: 500, message: "退款核销原因不能超过 500 个字" })
  reason!: string;

  @IsRequiredText({
    requiredMessage: "请输入当前登录密码确认退款核销",
    typeMessage: "登录密码必须是文字",
    blankMessage: "登录密码不能为空白"
  })
  confirmationPassword!: string;

  @IsOptional()
  @IsString({ message: "实际收款资金账户必须是文字" })
  @IsMaxUnicodeTextLength({ max: 200, message: "实际收款资金账户格式不正确" })
  scopeKey?: string;
}

export class RequestTemporaryContractAdvanceExpenseConversionDto {
  @IsISO8601({}, { message: "预期单据版本格式不正确" })
  expectedUpdatedAt!: string;

  @IsUUID("4", { message: "转无合同费用幂等键必须是 UUID" })
  idempotencyKey!: string;

  @IsCanonicalMoneyText({
    typeMessage: "转费用金额格式不正确",
    formatMessage: "转费用金额必须按分填写为正整数"
  })
  amountCents!: string;

  @IsIn(EXPENSE_CATEGORY_VALUES, {
    message: "无合同项目费用类别不正确"
  })
  costCategoryCode!: string;

  @IsRequiredText({
    requiredMessage: "请填写不再补签合同、转为无合同费用的原因",
    typeMessage: "转费用原因必须是文字",
    blankMessage: "转费用原因不能为空白"
  })
  @IsMaxUnicodeTextLength({ max: 500, message: "转费用原因不能超过 500 个字" })
  reason!: string;
}

export class ReviewTemporaryContractAdvanceExpenseConversionDto {
  @IsIn(["approve", "reject", "return_to_previous", "reject_previous"], {
    message: "转费用审批决定不正确"
  })
  decision!: "approve" | "reject" | "return_to_previous" | "reject_previous";

  @IsISO8601({}, { message: "预期转费用申请版本格式不正确" })
  expectedConversionUpdatedAt!: string;

  @IsRequiredText({
    requiredMessage: "缺少预期审批实例",
    typeMessage: "预期审批实例必须是文字",
    blankMessage: "预期审批实例不能为空白"
  })
  expectedApprovalInstanceId!: string;

  @IsOptional()
  @IsInt({ message: "预期审批节点必须是整数" })
  @Min(0, { message: "预期审批节点不能小于 0" })
  expectedNodeIndex?: number;

  @IsISO8601({}, { message: "预期审批版本格式不正确" })
  expectedApprovalUpdatedAt!: string;

  @IsOptional()
  @IsString({ message: "审批意见必须是文字" })
  @IsMaxUnicodeTextLength({ max: 500, message: "审批意见不能超过 500 个字" })
  comment?: string;

  @IsOptional()
  @IsString({ message: "自审原因必须是文字" })
  @IsMaxUnicodeTextLength({ max: 500, message: "自审原因不能超过 500 个字" })
  selfReviewReason?: string;

  @IsOptional()
  @IsString({ message: "当前登录密码必须是文字" })
  @IsMaxUnicodeTextLength({ max: 256, message: "当前登录密码格式不正确" })
  confirmationPassword?: string;
}

export class WithdrawTemporaryContractAdvanceExpenseConversionDto {
  @IsOptional()
  @IsString({ message: "撤回原因必须是文字" })
  @MaxLength(500, { message: "撤回原因不能超过 500 字" })
  reason?: string;
}

export class UpdateTemporaryContractAdvanceExpenseConversionDraftDto {
  @IsOptional()
  @IsISO8601({}, { message: "预期转费用申请版本格式不正确" })
  expectedConversionUpdatedAt?: string;

  @IsCanonicalMoneyText({
    typeMessage: "转费用金额格式不正确",
    formatMessage: "转费用金额必须按分填写为正整数"
  })
  amountCents!: string;

  @IsIn(EXPENSE_CATEGORY_VALUES, {
    message: "无合同项目费用类别不正确"
  })
  costCategoryCode!: string;

  @IsRequiredText({
    requiredMessage: "请填写不再补签合同、转为无合同费用的原因",
    typeMessage: "转费用原因必须是文字",
    blankMessage: "转费用原因不能为空白"
  })
  @IsMaxUnicodeTextLength({ max: 500, message: "转费用原因不能超过 500 个字" })
  reason!: string;
}

export class ResubmitTemporaryContractAdvanceExpenseConversionDto {
  @IsOptional()
  @IsISO8601({}, { message: "预期转费用申请版本格式不正确" })
  expectedConversionUpdatedAt?: string;

  @IsOptional()
  @IsCanonicalMoneyText({
    typeMessage: "转费用金额格式不正确",
    formatMessage: "转费用金额必须按分填写为正整数"
  })
  amountCents?: string;

  @IsOptional()
  @IsIn(EXPENSE_CATEGORY_VALUES, {
    message: "无合同项目费用类别不正确"
  })
  costCategoryCode?: string;

  @IsOptionalNonBlankText({
    typeMessage: "转费用原因必须是文字",
    blankMessage: "转费用原因不能为空白"
  })
  @IsMaxUnicodeTextLength({ max: 500, message: "转费用原因不能超过 500 个字" })
  reason?: string;
}

export class AbandonTemporaryContractAdvanceExpenseConversionDto {
  @IsOptional()
  @IsISO8601({}, { message: "预期转费用申请版本格式不正确" })
  expectedConversionUpdatedAt?: string;

  @IsOptional()
  @IsString({ message: "放弃原因必须是文字" })
  @MaxLength(500, { message: "放弃原因不能超过 500 字" })
  reason?: string;
}
