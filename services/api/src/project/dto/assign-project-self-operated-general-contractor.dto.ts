import { IsDateString } from "class-validator";
import { IsRequiredText } from "../../validation/static-field-validation";

export class AssignProjectSelfOperatedGeneralContractorDto {
  @IsRequiredText({
    requiredMessage: "请选择我方自营总包公司",
    typeMessage: "我方自营总包公司编号必须是文字",
    blankMessage: "我方自营总包公司不能为空白"
  })
  companyEntityId!: string;

  @IsDateString({ strict: true }, { message: "自营总包生效日期格式不正确" })
  effectiveFrom!: string;

  @IsRequiredText({
    requiredMessage: "自营总包绑定依据及原因不能为空",
    typeMessage: "自营总包绑定依据及原因必须是文字",
    blankMessage: "自营总包绑定依据及原因不能为空白"
  })
  changeReason!: string;
}
