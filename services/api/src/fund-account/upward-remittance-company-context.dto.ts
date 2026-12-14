import { IsDateString, IsOptional } from "class-validator";
import { IsRequiredText } from "../validation/static-field-validation";

export class QueryUpwardRemittanceCompanyContextDto {
  @IsRequiredText({
    requiredMessage: "请选择收款我方公司",
    typeMessage: "收款我方公司编号必须是文字",
    blankMessage: "请选择收款我方公司"
  })
  companyEntityId!: string;

  @IsOptional()
  @IsDateString({ strict: true }, { message: "业务发生日期格式不正确" })
  occurredAt?: string;
}
