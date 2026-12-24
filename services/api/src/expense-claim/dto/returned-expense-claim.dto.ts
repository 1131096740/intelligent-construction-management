import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateIf,
  ValidateNested
} from "class-validator";
import {
  IsCanonicalMoneyText,
  IsOptionalNonBlankText,
  IsRequiredText,
  IsStrictDateOnly
} from "../../validation/static-field-validation";
import { ExpenseClaimLineDto } from "./create-expense-claim.dto";

export class WithdrawExpenseClaimDto {
  @IsRequiredText({ requiredMessage: "请提供当前审批轮次", typeMessage: "审批轮次格式不正确", blankMessage: "审批轮次不能为空白" })
  @MaxLength(64, { message: "审批轮次格式不正确" })
  approvalInstanceId!: string;

  @IsOptional()
  @IsString({ message: "撤回原因必须是文字" })
  @MaxLength(500, { message: "撤回原因不能超过 500 个字符" })
  reason?: string;
}

export class EditReturnedExpenseClaimDto {
  @IsISO8601({ strict: true }, { message: "草稿版本已失效，请刷新后重试" })
  expectedUpdatedAt!: string;

  @IsRequiredText({ requiredMessage: "事由不能为空", typeMessage: "事由必须是文字", blankMessage: "事由不能为空白" })
  reason!: string;

  @IsOptional()
  @IsIn(["reimbursement", "loan", "incidental_expense"], { message: "费用业务类型不正确" })
  claimType?: "reimbursement" | "loan" | "incidental_expense";

  @ValidateIf((_input, value) => value !== undefined && value !== null)
  @IsOptionalNonBlankText({ typeMessage: "项目编号必须是文字", blankMessage: "项目编号不能为空白" })
  projectId?: string | null;

  @ValidateIf((_input, value) => value !== undefined && value !== null)
  @IsOptionalNonBlankText({ typeMessage: "报销人或借款人编号必须是文字", blankMessage: "报销人或借款人编号不能为空白" })
  applicantUserId?: string | null;

  @ValidateIf((_input, value) => value !== undefined && value !== null)
  @IsOptionalNonBlankText({ typeMessage: "报销人或借款人姓名必须是文字", blankMessage: "报销人或借款人姓名不能为空白" })
  applicantName?: string | null;

  @ValidateIf((_input, value) => value !== undefined && value !== null)
  @IsOptionalNonBlankText({ typeMessage: "无账号人员电话必须是文字", blankMessage: "无账号人员电话不能为空白" })
  applicantPhone?: string | null;

  @ValidateIf((_input, value) => value !== undefined && value !== null)
  @IsOptionalNonBlankText({ typeMessage: "事实证明人编号必须是文字", blankMessage: "事实证明人编号不能为空白" })
  factWitnessUserId?: string | null;

  @IsOptional()
  @IsIn(["company", "public_cash", "pending"], { message: "拟付款主体类型不正确" })
  paymentSubjectKind?: "company" | "public_cash" | "pending";

  @ValidateIf((_input, value) => value !== undefined && value !== null)
  @IsString({ message: "请选择拟付款公司" })
  @MaxLength(100)
  companyEntityId?: string | null;

  @ValidateIf((_input, value) => value !== undefined && value !== null)
  @IsString({ message: "请选择项目成本承担公司或待归属" })
  @MaxLength(100)
  costBearingCompanyEntityId?: string | null;

  @ValidateIf((_input, value) => value !== undefined && value !== null)
  @IsCanonicalMoneyText({ typeMessage: "申请金额必须是文字", formatMessage: "申请金额必须按分填写为大于 0 的整数" })
  requestedAmountCents?: string | null;

  @ValidateIf((_input, value) => value !== undefined && value !== null)
  @IsString({ message: "申请金额必须是十进制文字" })
  requestedAmountYuan?: string | null;

  @ValidateIf((_input, value) => value !== undefined && value !== null)
  @IsIn(["public_cash", "company"], { message: "放款渠道只能选择「现金」或「公司」" })
  loanFundingChannel?: "public_cash" | "company" | null;

  @ValidateIf((_input, value) => value !== undefined && value !== null)
  @IsStrictDateOnly({ message: "预计清账日期必须为 YYYY-MM-DD 格式的有效日期" })
  loanExpectedClearanceOn?: string | null;

  @ValidateIf((_input, value) => value !== undefined && value !== null)
  @IsOptionalNonBlankText({ typeMessage: "收款方式必须是文字", blankMessage: "收款方式不能为空白" })
  paymentMethod?: string | null;

  @ValidateIf((_input, value) => value !== undefined && value !== null)
  @IsOptionalNonBlankText({ typeMessage: "收款对象必须是文字", blankMessage: "收款对象不能为空白" })
  payeeName?: string | null;

  @ValidateIf((_input, value) => value !== undefined && value !== null)
  @IsOptionalNonBlankText({ typeMessage: "收款账户名称必须是文字", blankMessage: "收款账户名称不能为空白" })
  payeeAccountName?: string | null;

  @ValidateIf((_input, value) => value !== undefined && value !== null)
  @IsOptionalNonBlankText({ typeMessage: "开户银行必须是文字", blankMessage: "开户银行不能为空白" })
  payeeBankName?: string | null;

  @ValidateIf((_input, value) => value !== undefined && value !== null)
  @IsOptionalNonBlankText({ typeMessage: "收款账号必须是文字", blankMessage: "收款账号不能为空白" })
  payeeBankAccount?: string | null;

  @ValidateIf((_input, value) => value !== undefined && value !== null)
  @IsOptionalNonBlankText({ typeMessage: "费用分类必须是文字", blankMessage: "费用分类不能为空白" })
  incidentalExpenseCategory?: string | null;

  @ValidateIf((_input, value) => value !== undefined && value !== null)
  @IsUUID("4", { message: "采购申请编号不正确" })
  generalProcurementId?: string | null;

  @ValidateIf((_input, value) => value !== undefined && value !== null)
  @IsUUID("4", { message: "零星材料采购申请编号不正确" })
  spotProcurementId?: string | null;

  @IsOptional()
  @IsArray({ message: "综合采购单列表格式不正确" })
  @ArrayMaxSize(20, { message: "单张报销单最多只能合并关联 20 笔综合采购单" })
  @IsUUID("4", { each: true, message: "综合采购申请编号不正确" })
  generalProcurementIds?: string[];

  @IsOptional()
  @IsArray({ message: "零星材料采购单列表格式不正确" })
  @ArrayMaxSize(20, { message: "单张报销单最多只能合并关联 20 笔零星材料采购单" })
  @IsUUID("4", { each: true, message: "零星材料采购申请编号不正确" })
  spotProcurementIds?: string[];

  @ValidateIf((_input, value) => value !== undefined)
  @IsArray({ message: "费用明细必须是数组" })
  @ArrayMaxSize(200, { message: "单张报销最多 200 条费用明细" })
  @ValidateNested({ each: true, message: "每条费用明细必须是对象" })
  @Type(() => ExpenseClaimLineDto)
  lines?: ExpenseClaimLineDto[];

  @IsOptional()
  @IsBoolean({ message: "是否顺延冲抵个人通用备用金必须是布尔值" })
  allowGeneralLoanOffset?: boolean;

  @IsOptional()
  @IsBoolean({ message: "是否审批通过后自动完成采购单必须是布尔值" })
  closeProcurementOnApprove?: boolean;
}
