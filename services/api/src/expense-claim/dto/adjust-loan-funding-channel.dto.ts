import { IsIn } from "class-validator";
import { IsMaxUnicodeTextLength, IsRequiredText } from "../../validation/static-field-validation";

export class AdjustLoanFundingChannelDto {
  @IsIn(["public_cash", "company"], { message: "放款渠道只能选择「现金」或「公司」" })
  fundingChannel!: "public_cash" | "company";

  @IsRequiredText({
    requiredMessage: "变更放款渠道必须填写原因",
    typeMessage: "变更原因必须是文字",
    blankMessage: "变更放款渠道必须填写原因"
  })
  @IsMaxUnicodeTextLength({ max: 500, message: "变更原因不能超过 500 个字符" })
  reason!: string;
}
