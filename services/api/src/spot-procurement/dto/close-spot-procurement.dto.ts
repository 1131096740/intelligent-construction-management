import { ArrayMaxSize, IsArray, IsOptional, IsString, IsUUID, MaxLength } from "class-validator";

export class CloseSpotProcurementDto {
  @IsOptional()
  @IsString({ message: "办结说明必须是文字" })
  @MaxLength(500, { message: "办结说明不能超过 500 个字符" })
  reason?: string;

  @IsOptional()
  @IsArray({ message: "办结附件格式不正确" })
  @ArrayMaxSize(10, { message: "单次办结最多上传十份附件" })
  @IsUUID("4", { each: true, message: "办结附件标识无效，请重新上传" })
  closeAttachmentFileIds?: string[];
}
