import {
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf
} from "class-validator";
import {
  IsCanonicalMoneyText,
  IsRequiredText
} from "../../validation/static-field-validation";

export class ReturnProjectOwnerContractDto {
  @IsRequiredText({
    requiredMessage: "请填写退回原因",
    typeMessage: "退回原因必须是文字",
    blankMessage: "退回原因不能为空白"
  })
  reason!: string;
}

export class WithdrawProjectOwnerContractDto {
  @IsOptional()
  @IsString({ message: "撤回原因必须是文字" })
  @MaxLength(500, { message: "撤回原因不能超过 500 个字符" })
  reason?: string;
}

export class AbandonProjectOwnerContractDto {
  @IsOptional()
  @IsString({ message: "放弃原因必须是文字" })
  @MaxLength(500, { message: "放弃原因不能超过 500 个字符" })
  reason?: string;
}

export class UpdateProjectOwnerContractDraftDto {
  @IsOptional()
  @IsString({ message: "业主名称必须是文字" })
  @MaxLength(200, { message: "业主名称不能超过 200 个字符" })
  ownerName?: string;

  @IsOptional()
  @IsString({ message: "业主合同名称必须是文字" })
  @MaxLength(200, { message: "业主合同名称不能超过 200 个字符" })
  contractName?: string;

  @IsOptional()
  @IsString({ message: "业主合同编号必须是文字" })
  @MaxLength(120, { message: "业主合同编号不能超过 120 个字符" })
  contractCode?: string;

  @IsOptional()
  @IsDateString({ strict: true }, { message: "业主合同签订日期格式不正确" })
  signedAt?: string;

  @IsOptional()
  @IsIn(["fixed", "uncapped"], { message: "业主合同金额性质不正确" })
  amountNature?: "fixed" | "uncapped";

  @ValidateIf((_object, value) => value !== undefined && value !== null && value !== "")
  @IsCanonicalMoneyText({
    typeMessage: "业主合同金额格式不正确",
    formatMessage: "业主合同金额必须按分填写为 0 或更大的整数"
  })
  amountCents?: string | null;

  @ValidateIf((_object, value) => value !== undefined && value !== null && value !== "")
  @IsCanonicalMoneyText({
    typeMessage: "预估参考金额格式不正确",
    formatMessage: "预估参考金额必须按分填写为 0 或更大的整数"
  })
  estimatedAmountCents?: string | null;

  @IsOptional()
  @IsInt({ message: "税率必须是整数" })
  @Min(0, { message: "税率不能小于 0" })
  @Max(10_000, { message: "税率不能大于 10000" })
  taxRateBps?: number;

  @IsOptional()
  @IsString({ message: "计价方式必须是文字" })
  @MaxLength(100, { message: "计价方式不能超过 100 个字符" })
  pricingMethod?: string;

  @IsOptional()
  @IsString({ message: "付款条款摘要必须是文字" })
  @MaxLength(2000, { message: "付款条款摘要不能超过 2000 个字符" })
  paymentTermsSummary?: string;

  @IsOptional()
  @IsString({ message: "质保金摘要必须是文字" })
  @MaxLength(2000, { message: "质保金摘要不能超过 2000 个字符" })
  retentionSummary?: string;

  @IsOptional()
  @IsString({ message: "业主合同文件编号必须是文字" })
  @MaxLength(128, { message: "业主合同文件编号过长" })
  fileId?: string;
}

export class ResubmitProjectOwnerContractDto extends UpdateProjectOwnerContractDraftDto {}

export class UpdateProjectOwnerContractSupplementDraftDto {
  @IsOptional()
  @IsString({ message: "补充协议编号必须是文字" })
  @MaxLength(120, { message: "补充协议编号不能超过 120 个字符" })
  supplementCode?: string;

  @IsOptional()
  @IsString({ message: "补充协议名称必须是文字" })
  @MaxLength(200, { message: "补充协议名称不能超过 200 个字符" })
  supplementName?: string;

  @IsOptional()
  @IsDateString({ strict: true }, { message: "补充协议签订日期格式不正确" })
  signedAt?: string;

  @IsOptional()
  @IsIn(["increase", "decrease", "unchanged"], {
    message: "补充协议金额变更方向必须为增项、减项或金额不变"
  })
  changeDirection?: "increase" | "decrease" | "unchanged";

  @ValidateIf((_object, value) => value !== undefined && value !== null && value !== "")
  @IsCanonicalMoneyText({
    typeMessage: "补充协议调整金额格式不正确",
    formatMessage: "补充协议调整金额必须按分填写为 0 或更大的整数"
  })
  amountDeltaCents?: string | null;

  @IsOptional()
  @IsString({ message: "补充协议变更说明必须是文字" })
  @MaxLength(2000, { message: "补充协议变更说明不能超过 2000 个字符" })
  summary?: string;

  @IsOptional()
  @IsString({ message: "补充协议文件编号必须是文字" })
  @MaxLength(128, { message: "补充协议文件编号过长" })
  fileId?: string;
}

export class ResubmitProjectOwnerContractSupplementDto extends UpdateProjectOwnerContractSupplementDraftDto {}

export class VoidProjectOwnerContractDto {
  @IsRequiredText({
    requiredMessage: "请输入当前登录密码",
    typeMessage: "当前登录密码必须是文字",
    blankMessage: "请输入当前登录密码"
  })
  confirmationPassword!: string;

  @IsRequiredText({
    requiredMessage: "请填写作废原因",
    typeMessage: "作废原因必须是文字",
    blankMessage: "作废原因不能为空白"
  })
  reason!: string;
}

export class RecordProjectOwnerContractSupplementDto {
  @IsRequiredText({
    requiredMessage: "请填写补充协议编号",
    typeMessage: "补充协议编号必须是文字",
    blankMessage: "补充协议编号不能为空白"
  })
  supplementCode!: string;

  @IsRequiredText({
    requiredMessage: "请填写补充协议名称",
    typeMessage: "补充协议名称必须是文字",
    blankMessage: "补充协议名称不能为空白"
  })
  supplementName!: string;

  @IsDateString({ strict: true }, { message: "补充协议签订日期格式不正确" })
  signedAt!: string;

  @IsIn(["increase", "decrease", "unchanged"], {
    message: "补充协议金额变更方向必须为增项、减项或金额不变"
  })
  changeDirection!: "increase" | "decrease" | "unchanged";

  @ValidateIf((object, value) => object.changeDirection !== "unchanged" || value !== undefined)
  @IsCanonicalMoneyText({
    typeMessage: "补充协议调整金额格式不正确",
    formatMessage: "补充协议调整金额必须按分填写为 0 或更大的整数"
  })
  amountDeltaCents?: string;

  @IsRequiredText({
    requiredMessage: "请填写补充协议变更说明",
    typeMessage: "补充协议变更说明必须是文字",
    blankMessage: "补充协议变更说明不能为空白"
  })
  summary!: string;

  @IsRequiredText({
    requiredMessage: "请上传已签补充协议扫描件",
    typeMessage: "补充协议文件编号必须是文字",
    blankMessage: "补充协议文件编号不能为空白"
  })
  fileId!: string;

  @IsOptional()
  @IsBoolean({ message: "是否保存并立即自确认必须是布尔值" })
  confirmImmediately?: boolean;

  @ValidateIf((object, value) => object.confirmImmediately === true || value !== undefined)
  @IsString({ message: "当前登录密码必须是文字" })
  confirmationPassword?: string;

  @ValidateIf((object, value) => object.confirmImmediately === true || value !== undefined)
  @IsString({ message: "主管自确认说明必须是文字" })
  selfConfirmReason?: string;
}
