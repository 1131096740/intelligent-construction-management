import { ArrayMaxSize, IsArray, IsIn, IsOptional, IsString } from "class-validator";
import type { ContractDocumentPurpose } from "../contract-document.service";

export const MAX_CONTRACT_DOCUMENT_ATTACHMENT_FILES = 30;

export class QueueContractDocumentDto {
  @IsOptional()
  @IsString({ message: "合同版式版本编号必须是文字" })
  layoutTemplateVersionId?: string;

  @IsIn(["draft", "negotiation", "internal_review", "external"], {
    message: "合同文档用途不正确，请刷新后重试"
  })
  purpose!: ContractDocumentPurpose;

  @IsOptional()
  @IsArray({ message: "附件列表必须是数组" })
  @ArrayMaxSize(MAX_CONTRACT_DOCUMENT_ATTACHMENT_FILES, {
    message: `单次合同文档生成最多附带 ${MAX_CONTRACT_DOCUMENT_ATTACHMENT_FILES} 个附件，请精简后重试`
  })
  @IsString({ each: true, message: "附件列表中存在无效文件，请重新选择附件" })
  attachmentFileIds?: string[];
}
