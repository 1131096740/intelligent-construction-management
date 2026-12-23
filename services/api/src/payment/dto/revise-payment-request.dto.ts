import { IsIn, IsISO8601, IsOptional, IsString, Matches, ValidateIf } from "class-validator";
import { IsCanonicalMoneyText, IsMaxUnicodeTextLength, IsOptionalNonBlankText } from "../../validation/static-field-validation";

export class RevisePaymentRequestDto {
  @IsISO8601({}, { message: "付款申请更新时间不正确，请刷新后重试" })
  expectedUpdatedAt!: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsIn(
    [
      "settlement",
      "signed_settlement",
      "contract_advance",
      "contract_due",
      "affiliate_settlement_fact",
      "affiliate_direct_payment"
    ],
    {
      message: "付款来源类型不正确"
    }
  )
  sourceType?:
    | "settlement"
    | "signed_settlement"
    | "contract_advance"
    | "contract_due"
    | "affiliate_settlement_fact"
    | "affiliate_direct_payment";

  @ValidateIf((_object, value) => value !== undefined)
  @IsIn(["our_company", "affiliate"], { message: "付款主体类型不正确" })
  paymentSubjectType?: "our_company" | "affiliate";

  @IsOptionalNonBlankText({ typeMessage: "所属项目编号必须是文字", blankMessage: "所属项目不能为空白" })
  projectId?: string;

  @IsOptional()
  @IsString({ message: "合同编号必须是文字" })
  contractId?: string | null;

  @IsOptional()
  @IsString({ message: "合同版本编号必须是文字" })
  contractVersionId?: string | null;

  @IsOptional()
  @IsString({ message: "付款条款版本编号必须是文字" })
  paymentTermsVersionId?: string | null;

  @IsOptional()
  @IsString({ message: "付款阶段编号必须是文字" })
  paymentTermsStageId?: string | null;

  @IsOptional()
  @IsString({ message: "结算单编号必须是文字" })
  settlementId?: string | null;

  @IsOptional()
  @IsString({ message: "已签结算编号必须是文字" })
  signedSettlementId?: string | null;

  @IsOptional()
  @IsString({ message: "表外合同编号必须是文字" })
  affiliateContractFactId?: string | null;

  @IsOptional()
  @IsString({ message: "表外结算编号必须是文字" })
  affiliateSettlementFactId?: string | null;

  @IsOptional()
  @IsString({ message: "合同应付款依据格式不正确" })
  contractDueBasis?: string | null;

  @ValidateIf((_object, value) => value !== undefined && value !== null && value !== "")
  @Matches(/^[a-f0-9]{64}$/u, { message: "付款约定核对凭据不正确，请重新读取合同" })
  expectedAgreementFingerprint?: string;

  @IsCanonicalMoneyText({
    typeMessage: "付款申请金额格式不正确",
    formatMessage: "付款申请金额必须按分填写为 0 或更大的整数"
  })
  requestedAmountCents!: string;

  @IsOptionalNonBlankText({ typeMessage: "本次付款事项必须是文字", blankMessage: "本次付款事项不能为空白" })
  @IsMaxUnicodeTextLength({ max: 500, message: "本次付款事项不能超过 500 个字" })
  paymentMatter?: string;

  @IsOptionalNonBlankText({ typeMessage: "金额计算说明必须是文字", blankMessage: "金额计算说明不能为空白" })
  @IsMaxUnicodeTextLength({ max: 2000, message: "金额计算说明不能超过 2000 个字" })
  amountCalculationExplanation?: string;
}

export class SavePaymentRequestDraftDto extends RevisePaymentRequestDto {}
