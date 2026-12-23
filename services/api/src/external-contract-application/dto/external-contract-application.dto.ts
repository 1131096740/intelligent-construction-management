import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  Min,
  ValidateIf
} from "class-validator";
import {
  IsCanonicalMoneyText,
  IsMaxUnicodeTextLength,
  IsRequiredText
} from "../../validation/static-field-validation";

export const EXTERNAL_CONTRACT_APPLICATION_TYPES = ["outside", "upward"] as const;
export type ExternalContractApplicationType =
  (typeof EXTERNAL_CONTRACT_APPLICATION_TYPES)[number];

export const EXTERNAL_CONTRACT_TYPE_KEYS = [
  "material_purchase",
  "equipment_rental",
  "labor_subcontract",
  "professional_subcontract",
  "other",
  "generic_contract",
  "general_settlement",
  "general_direct_payment"
] as const;
export type ExternalContractTypeKey = (typeof EXTERNAL_CONTRACT_TYPE_KEYS)[number];

export class CreateExternalContractApplicationDto {
  @IsIn(EXTERNAL_CONTRACT_APPLICATION_TYPES, {
    message: "合同签约类别必须为表外合同或对上合同"
  })
  applicationType!: ExternalContractApplicationType;

  @IsRequiredText({
    requiredMessage: "请选择所属项目",
    typeMessage: "项目编号必须是文字",
    blankMessage: "请选择所属项目"
  })
  projectId!: string;

  @IsIn(EXTERNAL_CONTRACT_TYPE_KEYS, { message: "合同类型不正确" })
  contractTypeKey!: ExternalContractTypeKey;

  @IsRequiredText({
    requiredMessage: "请填写合同名称",
    typeMessage: "合同名称必须是文字",
    blankMessage: "请填写合同名称"
  })
  @IsMaxUnicodeTextLength({ max: 200, message: "合同名称不能超过 200 个字符" })
  contractName!: string;

  @IsOptional()
  @IsString({ message: "纸面合同编号必须是文字" })
  @IsMaxUnicodeTextLength({ max: 100, message: "纸面合同编号不能超过 100 个字符" })
  paperContractNumber?: string;

  @ValidateIf((object) => object.applicationType === "outside")
  @IsRequiredText({
    requiredMessage: "请填写下游合作单位名称",
    typeMessage: "下游合作单位名称必须是文字",
    blankMessage: "请填写下游合作单位名称"
  })
  @IsMaxUnicodeTextLength({ max: 100, message: "下游合作单位名称不能超过 100 个字符" })
  counterpartyName?: string;

  @IsOptional()
  @IsString({ message: "合作单位档案版本编号必须是文字" })
  counterpartyVersionId?: string;

  @IsOptional()
  @IsString({ message: "相对方联系人必须是文字" })
  counterpartyContactName?: string;

  @IsOptional()
  @IsString({ message: "相对方联系电话必须是文字" })
  counterpartyContactPhone?: string;

  @IsOptional()
  @IsString({ message: "开户银行必须是文字" })
  counterpartyBankName?: string;

  @IsOptional()
  @IsString({ message: "银行户名必须是文字" })
  counterpartyBankAccountName?: string;

  @IsOptional()
  @IsString({ message: "收款账号必须是文字" })
  counterpartyBankAccountNo?: string;

  @ValidateIf((object) => object.applicationType === "upward")
  @IsRequiredText({
    requiredMessage: "请选择我方参与公司（乙方）",
    typeMessage: "我方参与公司编号必须是文字",
    blankMessage: "请选择我方参与公司（乙方）"
  })
  companyEntityId?: string;

  @IsIn(["fixed", "uncapped"], { message: "请选择金额性质" })
  amountNature!: "fixed" | "uncapped";

  @ValidateIf((object, value) => object.amountNature === "fixed" || value !== undefined)
  @IsCanonicalMoneyText({
    typeMessage: "合同金额格式不正确",
    formatMessage: "合同金额必须按分填写为非负整数"
  })
  amountCents?: string;

  @IsOptional()
  @IsInt({ message: "税率必须是整数" })
  @Min(0, { message: "税率不能小于 0" })
  @Max(10_000, { message: "税率不能大于 10000" })
  taxRateBps?: number;

  @IsRequiredText({
    requiredMessage: "请填写合同主要内容与权利义务摘要",
    typeMessage: "合同摘要必须是文字",
    blankMessage: "请填写合同主要内容与权利义务摘要"
  })
  @IsMaxUnicodeTextLength({ max: 2000, message: "合同摘要不能超过 2000 个字符" })
  summary!: string;

  @IsOptional()
  @IsString({ message: "付款条款摘要必须是文字" })
  @IsMaxUnicodeTextLength({ max: 1000, message: "付款条款摘要不能超过 1000 个字符" })
  paymentTermsSummary?: string;

  @IsOptional()
  @IsBoolean({ message: "是否约定预付款必须是布尔值" })
  advanceAllowed?: boolean;

  @ValidateIf((object, value) => object.advanceAllowed === true || value !== undefined)
  @IsCanonicalMoneyText({
    typeMessage: "预付款上限格式不正确",
    formatMessage: "预付款上限必须按分填写为正整数"
  })
  advanceLimitCents?: string;

  @ValidateIf((object, value) => object.advanceAllowed === true || value !== undefined)
  @IsString({ message: "预付款约定摘要必须是文字" })
  advanceTermsSummary?: string;

  @IsOptional()
  @IsArray({ message: "待审合同文档列表必须是数组" })
  @ArrayMaxSize(20, { message: "最多上传 20 份待审合同文档" })
  @IsString({ each: true, message: "文件编号必须是文字" })
  draftFileIds?: string[];

  @IsOptional()
  @IsBoolean({ message: "是否立即送审必须是布尔值" })
  submitImmediately?: boolean;
}

export class UpdateExternalContractApplicationDto {
  @IsOptional()
  @IsIn(EXTERNAL_CONTRACT_APPLICATION_TYPES, {
    message: "合同签约类别必须为表外合同或对上合同"
  })
  applicationType?: ExternalContractApplicationType;

  @IsOptional()
  @IsRequiredText({
    requiredMessage: "请选择所属项目",
    typeMessage: "项目编号必须是文字",
    blankMessage: "请选择所属项目"
  })
  projectId?: string;

  @IsOptional()
  @IsIn(EXTERNAL_CONTRACT_TYPE_KEYS, { message: "合同类型不正确" })
  contractTypeKey?: ExternalContractTypeKey;

  @IsOptional()
  @IsString({ message: "合同名称必须是文字" })
  @IsMaxUnicodeTextLength({ max: 200, message: "合同名称不能超过 200 个字符" })
  contractName?: string;

  @IsOptional()
  @IsString({ message: "纸面合同编号必须是文字" })
  @IsMaxUnicodeTextLength({ max: 100, message: "纸面合同编号不能超过 100 个字符" })
  paperContractNumber?: string;

  @IsOptional()
  @IsString({ message: "下游合作单位名称必须是文字" })
  counterpartyName?: string;

  @IsOptional()
  @IsString({ message: "合作单位档案版本编号必须是文字" })
  counterpartyVersionId?: string;

  @IsOptional()
  @IsString({ message: "相对方联系人必须是文字" })
  counterpartyContactName?: string;

  @IsOptional()
  @IsString({ message: "相对方联系电话必须是文字" })
  counterpartyContactPhone?: string;

  @IsOptional()
  @IsString({ message: "开户银行必须是文字" })
  counterpartyBankName?: string;

  @IsOptional()
  @IsString({ message: "银行户名必须是文字" })
  counterpartyBankAccountName?: string;

  @IsOptional()
  @IsString({ message: "收款账号必须是文字" })
  counterpartyBankAccountNo?: string;

  @IsOptional()
  @IsString({ message: "我方参与公司编号必须是文字" })
  companyEntityId?: string;

  @IsOptional()
  @IsIn(["fixed", "uncapped"], { message: "请选择金额性质" })
  amountNature?: "fixed" | "uncapped";

  @IsOptional()
  @IsCanonicalMoneyText({
    typeMessage: "合同金额格式不正确",
    formatMessage: "合同金额必须按分填写为非负整数"
  })
  amountCents?: string;

  @IsOptional()
  @IsInt({ message: "税率必须是整数" })
  @Min(0, { message: "税率不能小于 0" })
  @Max(10_000, { message: "税率不能大于 10000" })
  taxRateBps?: number;

  @IsOptional()
  @IsString({ message: "合同摘要必须是文字" })
  summary?: string;

  @IsOptional()
  @IsString({ message: "付款条款摘要必须是文字" })
  paymentTermsSummary?: string;

  @IsOptional()
  @IsBoolean({ message: "是否约定预付款必须是布尔值" })
  advanceAllowed?: boolean;

  @IsOptional()
  @IsCanonicalMoneyText({
    typeMessage: "预付款上限格式不正确",
    formatMessage: "预付款上限必须按分填写为正整数"
  })
  advanceLimitCents?: string;

  @IsOptional()
  @IsString({ message: "预付款约定摘要必须是文字" })
  advanceTermsSummary?: string;

  @IsOptional()
  @IsArray({ message: "待审合同文档列表必须是数组" })
  @ArrayMaxSize(20, { message: "最多上传 20 份待审合同文档" })
  @IsString({ each: true, message: "文件编号必须是文字" })
  draftFileIds?: string[];
}

export class ReviewExternalContractApplicationDto {
  @IsIn(["approve", "return_to_previous", "reject_previous", "return_to_applicant", "reject"], {
    message: "审批意见必须为通过、退回上一节点、退回修改或驳回"
  })
  decision!: "approve" | "return_to_previous" | "reject_previous" | "return_to_applicant" | "reject";

  @IsOptional()
  @IsInt({ message: "审批节点序号必须是整数" })
  @Min(0, { message: "审批节点序号不能小于 0" })
  expectedNodeIndex?: number;

  @IsOptional()
  @IsString({ message: "审批意见备注必须是文字" })
  comment?: string;

  @IsOptional()
  @IsBoolean({ message: "业主主合同风险确认标记必须是布尔值" })
  ownerContractRiskConfirmed?: boolean;

  @IsOptional()
  @IsString({ message: "自审说明必须是文字" })
  selfReviewReason?: string;

  @IsOptional()
  @IsString({ message: "当前登录密码必须是文字" })
  confirmationPassword?: string;
}

export class ConfirmExternalContractSealDto {
  @IsRequiredText({
    requiredMessage: "请输入当前登录密码",
    typeMessage: "当前登录密码必须是文字",
    blankMessage: "请输入当前登录密码"
  })
  confirmationPassword!: string;

  @IsOptional()
  @IsString({ message: "用章备注必须是文字" })
  sealComment?: string;
}

export class UploadExternalContractSignedArchiveDto {
  @IsArray({ message: "请上传双方签章扫描件列表" })
  @ArrayMinSize(1, { message: "请至少上传 1 份双方签章扫描件" })
  @ArrayMaxSize(20, { message: "最多上传 20 份双方签章扫描件" })
  @IsString({ each: true, message: "扫描件文件编号必须是文字" })
  signedFileIds!: string[];

  @IsDateString({ strict: true }, { message: "实际签订日期格式不正确" })
  signedAt!: string;

  @IsOptional()
  @IsString({ message: "纸面合同编号必须是文字" })
  @IsMaxUnicodeTextLength({ max: 100, message: "纸面合同编号不能超过 100 个字符" })
  paperContractNumber?: string;

  @IsOptional()
  @IsBoolean({ message: "是否立即由合同部主管确认归档必须是布尔值" })
  confirmImmediately?: boolean;

  @ValidateIf((object, value) => object.confirmImmediately === true || value !== undefined)
  @IsString({ message: "当前登录密码必须是文字" })
  confirmationPassword?: string;

  @IsOptional()
  @IsString({ message: "主管自确认说明必须是文字" })
  selfConfirmReason?: string;
}

export class ConfirmExternalContractArchiveDto {
  @IsRequiredText({
    requiredMessage: "请输入当前登录密码",
    typeMessage: "当前登录密码必须是文字",
    blankMessage: "请输入当前登录密码"
  })
  confirmationPassword!: string;

  @IsOptional()
  @IsString({ message: "主管自确认说明必须是文字" })
  selfConfirmReason?: string;

  @IsOptional()
  @IsString({ message: "纸面合同编号必须是文字" })
  @IsMaxUnicodeTextLength({ max: 100, message: "纸面合同编号不能超过 100 个字符" })
  paperContractNumber?: string;
}

export class ExternalContractLifecycleReasonDto {
  @IsOptional()
  @IsString({ message: "原因说明必须是文字" })
  @IsMaxUnicodeTextLength({ max: 500, message: "原因说明不能超过 500 个字符" })
  reason?: string;
}
