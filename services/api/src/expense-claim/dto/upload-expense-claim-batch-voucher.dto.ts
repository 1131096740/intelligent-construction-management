import { IsOptional, IsString, MaxLength } from "class-validator";
import { UploadAttachmentIdempotencyDto } from "../../core-flow/dto/ledger-query.dto";

export class UploadExpenseClaimBatchVoucherDto extends UploadAttachmentIdempotencyDto {
  @IsOptional()
  @IsString({ message: "合并实付范围标识必须是文本" })
  @MaxLength(128, { message: "合并实付范围标识超出长度限制" })
  scopeKey?: string;
}
