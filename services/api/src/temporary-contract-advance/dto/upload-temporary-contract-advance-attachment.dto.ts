import { IsOptional, IsString, MaxLength } from "class-validator";
import { UploadPrivateFileDto } from "../../file/dto/upload-private-file.dto";

export class UploadTemporaryContractAdvanceAttachmentDto extends UploadPrivateFileDto {
  @IsOptional()
  @IsString({ message: "所属项目标识必须是文本" })
  @MaxLength(128, { message: "所属项目标识超出长度限制" })
  projectId?: string;
}
