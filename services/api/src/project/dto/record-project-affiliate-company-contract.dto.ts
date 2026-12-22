import { IsBoolean, IsDateString, IsOptional, IsString, IsUUID, IsIn, ValidateIf } from "class-validator";
import { UPWARD_CONTRACT_TYPE_KEYS, type UpwardContractTypeKey } from "@jiangkong/shared-domain";
import {
  IsCanonicalMoneyText,
  IsMaxUnicodeTextLength,
  IsRequiredText
} from "../../validation/static-field-validation";

export class RecordProjectAffiliateCompanyContractDto {
  @IsOptional()
  @IsIn(UPWARD_CONTRACT_TYPE_KEYS, {
    message: "对上合同类型不正确，请选择材料采购、设备租赁、劳务分包、专业分包或其他合同"
  })
  contractType?: UpwardContractTypeKey;

  @IsIn(["fixed", "uncapped"], { message: "请选择对上合同金额性质" })
  amountNature!: "fixed" | "uncapped";

  @ValidateIf((object, value) => object.amountNature === "fixed" || value !== undefined)
  @IsCanonicalMoneyText({ typeMessage: "合同金额格式不正确", formatMessage: "合同金额必须为非负整数分" })
  amountCents?: string;

  @IsRequiredText({
    requiredMessage: "线下合同编号不能为空",
    typeMessage: "线下合同编号必须是文字",
    blankMessage: "线下合同编号不能为空白"
  })
  @IsMaxUnicodeTextLength({ max: 100, message: "线下合同编号不能超过 100 个字符" })
  contractReference!: string;

  @IsRequiredText({
    requiredMessage: "线下合同名称不能为空",
    typeMessage: "线下合同名称必须是文字",
    blankMessage: "线下合同名称不能为空白"
  })
  @IsMaxUnicodeTextLength({ max: 200, message: "线下合同名称不能超过 200 个字符" })
  contractName!: string;

  @IsDateString({ strict: true }, { message: "线下合同签订日期格式不正确" })
  signedAt!: string;

  @IsRequiredText({
    requiredMessage: "双方权利义务摘要不能为空",
    typeMessage: "双方权利义务摘要必须是文字",
    blankMessage: "双方权利义务摘要不能为空白"
  })
  @IsMaxUnicodeTextLength({
    max: 2000,
    message: "双方权利义务摘要不能超过 2000 个字符"
  })
  rightsObligationsSummary!: string;

  @IsString({ message: "我方签约主体编号必须是文字" })
  companyEntityId!: string;

  @IsString({ message: "已签线下合同文件编号必须是文字" })
  fileId!: string;

  @IsUUID("4", { message: "线下合同登记幂等键必须是 UUID" })
  idempotencyKey!: string;

  @IsOptional()
  @IsBoolean({ message: "是否保存并立即自确认必须是布尔值" })
  confirmImmediately?: boolean;

  @ValidateIf((object, value) => object.confirmImmediately === true || value !== undefined)
  @IsString({ message: "当前登录密码必须是文字" })
  confirmationPassword?: string;

  @ValidateIf((object, value) => object.confirmImmediately === true || value !== undefined)
  @IsString({ message: "主管自确认说明必须是文字" })
  selfConfirmReason?: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsUUID("4", { message: "确认幂等键必须是 UUID" })
  confirmationActionId?: string;
}
