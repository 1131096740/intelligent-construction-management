import { IsInt, Min } from "class-validator";

export class GenerateSettlementFrozenDocumentDto {
  @IsInt({ message: "结算草稿修订号必须是整数" })
  @Min(1, { message: "结算草稿修订号必须大于 0" })
  expectedRevision!: number;
}
