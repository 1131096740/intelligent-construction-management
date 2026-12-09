import {
  IsBoolean,
  IsDateString,
  IsIn,
  IsOptional,
  IsString,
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
  reason?: string;
}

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
