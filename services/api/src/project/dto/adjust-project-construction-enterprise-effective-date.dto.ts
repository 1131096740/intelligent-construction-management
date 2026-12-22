import { IsDateString } from "class-validator";
import { IsRequiredText } from "../../validation/static-field-validation";

export class AdjustProjectConstructionEnterpriseEffectiveDateDto {
  @IsDateString({ strict: true }, { message: "施工企业生效日期格式不正确" })
  effectiveFrom!: string;

  @IsRequiredText({
    requiredMessage: "请填写施工企业生效日调整原因",
    typeMessage: "施工企业生效日调整原因必须是文字",
    blankMessage: "施工企业生效日调整原因不能为空白"
  })
  changeReason!: string;
}
