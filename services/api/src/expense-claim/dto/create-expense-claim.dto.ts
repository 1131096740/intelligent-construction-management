import { GENERAL_PROCUREMENT_PAYMENT_CATEGORIES, type GeneralProcurementPaymentCategory } from "@jiangkong/shared-domain";
import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  IsUUID,
  ValidateIf,
  ValidateNested
} from "class-validator";
import {
  IsCanonicalMoneyText,
  IsIntegerInRange,
  IsOptionalNonBlankText,
  IsRequiredText,
  IsStrictDateOnly
} from "../../validation/static-field-validation";
import { EXPENSE_CLAIM_ATTACHMENT_CATEGORIES } from "./manage-expense-claim-attachment.dto";

export class CreateExpenseClaimAttachmentDto {
  @IsRequiredText({
    requiredMessage: "请选择费用附件",
    typeMessage: "费用附件编号必须是文字",
    blankMessage: "请选择费用附件"
  })
  fileId!: string;

  @IsOptional()
  @IsIn(EXPENSE_CLAIM_ATTACHMENT_CATEGORIES, { message: "费用附件类别不正确" })
  category?: (typeof EXPENSE_CLAIM_ATTACHMENT_CATEGORIES)[number];

  @IsOptionalNonBlankText({
    typeMessage: "关联费用类别必须是文字",
    blankMessage: "关联费用类别不能为空白"
  })
  expenseCategory?: string;

  @IsOptional()
  @IsOptionalNonBlankText({
    typeMessage: "附件说明必须是文字",
    blankMessage: "附件说明不能为空白"
  })
  @MaxLength(200, { message: "附件说明不能超过 200 个字符" })
  note?: string;
}

export class ExpenseClaimLineDto {
  @IsRequiredText({ requiredMessage: "费用类别不能为空", typeMessage: "费用类别必须是文字", blankMessage: "费用类别不能为空白" })
  expenseCategory!: string;

  @IsRequiredText({ requiredMessage: "发生日期不能为空", typeMessage: "发生日期必须是文字", blankMessage: "发生日期不能为空白" })
  @IsStrictDateOnly({ message: "发生日期必须为 YYYY-MM-DD 格式的有效日期" })
  occurredOn!: string;

  @IsRequiredText({ requiredMessage: "用途说明不能为空", typeMessage: "用途说明必须是文字", blankMessage: "用途说明不能为空白" })
  purpose!: string;

  @IsOptionalNonBlankText({ typeMessage: "数量必须是文字", blankMessage: "数量不能为空白" })
  quantity?: string;

  @IsIntegerInRange({ min: 0, max: 10000, typeMessage: "单据张数必须是整数", rangeMessage: "单据张数必须在 0 到 10000 之间" })
  receiptCount!: number;

  @ValidateIf((row: ExpenseClaimLineDto, value) => row.amountYuan === undefined || value !== undefined)
  @IsCanonicalMoneyText({ typeMessage: "费用金额必须是文字", formatMessage: "费用金额必须按分填写为大于 0 的整数" })
  amountCents?: string;

  @ValidateIf((_input, value) => value !== undefined)
  @IsString({ message: "费用金额必须是十进制文字" })
  amountYuan?: string;

  @IsIn(["invoice", "receipt_or_other", "none"], { message: "证据类型不正确" })
  evidenceType!: "invoice" | "receipt_or_other" | "none";

  @ValidateIf((row: ExpenseClaimLineDto) => row.evidenceType === "none")
  @IsRequiredText({ requiredMessage: "无凭证原因必填", typeMessage: "无凭证原因必须是文字", blankMessage: "无凭证原因不能为空白" })
  noEvidenceReason?: string;

  @IsOptionalNonBlankText({ typeMessage: "备注必须是文字", blankMessage: "备注不能为空白" })
  remark?: string;
}

export class CreateExpenseClaimDto {
  @IsOptional() @IsUUID("4", { message: "采购申请编号不正确" })
  generalProcurementId?: string;
  @IsOptional() @IsUUID("4", { message: "零星材料采购申请编号不正确" })
  spotProcurementId?: string;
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
  @IsOptional() @IsUUID("4", { message: "请款提交标识不正确" })
  generalProcurementRequestKey?: string;
  @IsOptional() @IsUUID("4", { message: "实际采购批次编号不正确" })
  actualPurchaseBatchId?: string;

  @IsIn(["reimbursement", "loan", "incidental_expense"], {
    message: "费用业务类型不正确"
  })
  claimType!: "reimbursement" | "loan" | "incidental_expense";

  @ValidateIf(
    (input: CreateExpenseClaimDto) =>
      input.claimType === "incidental_expense" ||
      input.incidentalExpenseCategory !== undefined
  )
  @IsIn(
    [
      "temporary_service",
      "temporary_machinery_shift",
      "sporadic_labor",
      "other_incidental",
      ...GENERAL_PROCUREMENT_PAYMENT_CATEGORIES
    ],
    {
      message:
        "零星费用分类不正确；材料类支出请重新走零星材料申请流程"
    }
  )
  incidentalExpenseCategory?:
    | "temporary_service"
    | "temporary_machinery_shift"
    | "sporadic_labor"
    | "other_incidental"
    | GeneralProcurementPaymentCategory;

  @IsOptional()
  @IsIn(["company", "public_cash", "pending"], {
    message: "拟付款主体类型不正确"
  })
  paymentSubjectKind?: "company" | "public_cash" | "pending";

  @ValidateIf((_input, value) => value !== undefined && value !== null)
  @IsRequiredText({ requiredMessage: "使用单位不能为空", typeMessage: "使用单位必须是文字", blankMessage: "使用单位不能为空白" })
  companyEntityId?: string | null;

  @ValidateIf((input: CreateExpenseClaimDto) => input.claimType === "loan" || input.loanFundingChannel !== undefined)
  @IsIn(["public_cash", "company"], { message: "放款渠道只能选择「现金」或「公司」" })
  loanFundingChannel?: "public_cash" | "company";

  @ValidateIf((_input, value) => value !== undefined && value !== null)
  @IsString({ message: "请选择项目成本承担公司或待归属" })
  @MaxLength(100)
  costBearingCompanyEntityId?: string | null;

  @IsOptionalNonBlankText({ typeMessage: "项目编号必须是文字", blankMessage: "项目编号不能为空白" })
  projectId?: string;

  @ValidateIf((input: CreateExpenseClaimDto) => !input.projectId)
  @IsOptionalNonBlankText({ typeMessage: "事实证明人编号必须是文字", blankMessage: "非项目报销必须选择事实证明人" })
  factWitnessUserId?: string;

  @IsOptionalNonBlankText({ typeMessage: "报销人或借款人编号必须是文字", blankMessage: "报销人或借款人编号不能为空白" })
  applicantUserId?: string;

  @ValidateIf((input: CreateExpenseClaimDto) => !input.applicantUserId)
  @IsOptionalNonBlankText({ typeMessage: "无账号人员姓名必须是文字", blankMessage: "无账号人员姓名不能为空白" })
  applicantName?: string;

  @ValidateIf((input: CreateExpenseClaimDto) => !input.applicantUserId)
  @IsOptionalNonBlankText({ typeMessage: "无账号人员电话必须是文字", blankMessage: "无账号人员电话不能为空白" })
  applicantPhone?: string;

  @IsRequiredText({ requiredMessage: "事由不能为空", typeMessage: "事由必须是文字", blankMessage: "事由不能为空白" })
  reason!: string;

  @ValidateIf((input: CreateExpenseClaimDto, value) => input.requestedAmountYuan === undefined || value !== undefined)
  @IsCanonicalMoneyText({ typeMessage: "申请金额必须是文字", formatMessage: "申请金额必须按分填写为大于 0 的整数" })
  requestedAmountCents?: string;

  @ValidateIf((_input, value) => value !== undefined)
  @IsString({ message: "申请金额必须是十进制文字" })
  requestedAmountYuan?: string;

  @IsOptionalNonBlankText({ typeMessage: "收款方式必须是文字", blankMessage: "收款方式不能为空白" })
  paymentMethod?: string;

  @IsOptionalNonBlankText({ typeMessage: "收款对象必须是文字", blankMessage: "收款对象不能为空白" })
  payeeName?: string;

  @IsOptionalNonBlankText({ typeMessage: "收款账户名称必须是文字", blankMessage: "收款账户名称不能为空白" })
  payeeAccountName?: string;

  @IsOptionalNonBlankText({ typeMessage: "开户银行必须是文字", blankMessage: "开户银行不能为空白" })
  payeeBankName?: string;

  @IsOptionalNonBlankText({ typeMessage: "收款账号必须是文字", blankMessage: "收款账号不能为空白" })
  payeeBankAccount?: string;

  @IsOptionalNonBlankText({ typeMessage: "预计清账日期必须是文字", blankMessage: "预计清账日期不能为空白" })
  @IsStrictDateOnly({ message: "预计清账日期必须为 YYYY-MM-DD 格式的有效日期" })
  loanExpectedClearanceOn?: string;

  @ValidateIf((input: CreateExpenseClaimDto) => input.claimType === "reimbursement")
  @IsArray({ message: "费用明细必须是数组" })
  @ArrayMinSize(1, { message: "报销至少需要一条费用明细" })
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

  @IsOptional()
  @IsArray({ message: "费用附件列表格式不正确" })
  @ArrayMaxSize(50, { message: "单张费用申请创建时最多附带 50 份附件" })
  @ValidateNested({ each: true, message: "每份费用附件必须是对象" })
  @Type(() => CreateExpenseClaimAttachmentDto)
  attachments?: CreateExpenseClaimAttachmentDto[];
}
