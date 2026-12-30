import { IsIn, IsString, MaxLength } from "class-validator";
import type { CorrectableEffectiveContractTypeKey } from "@jiangkong/shared-domain";
import { IsRequiredText } from "../../validation/static-field-validation";

export const CORRECTABLE_TARGET_CONTRACT_TYPE_KEYS: readonly CorrectableEffectiveContractTypeKey[] =
  ["other", "general_direct_payment"] as const;

export class CorrectContractTypeDto {
  @IsIn(CORRECTABLE_TARGET_CONTRACT_TYPE_KEYS, {
    message: "目标合同类型仅支持其他合同或直接付款合同"
  })
  targetContractTypeKey!: CorrectableEffectiveContractTypeKey;

  @IsRequiredText({
    requiredMessage: "请填写纠偏原因",
    typeMessage: "纠偏原因必须是文字",
    blankMessage: "纠偏原因不能为空白"
  })
  @MaxLength(500, { message: "纠偏原因不能超过 500 个字符" })
  reason!: string;

  @IsString({ message: "确认密码必须是文字" })
  @IsRequiredText({
    requiredMessage: "请输入当前登录密码完成二次确认",
    typeMessage: "确认密码必须是文字",
    blankMessage: "请输入当前登录密码完成二次确认"
  })
  confirmationPassword!: string;
}
