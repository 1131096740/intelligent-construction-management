import { ArrayMaxSize, IsArray, IsOptional, IsString, IsUUID, MaxLength } from "class-validator";

export class CloseSpotProcurementDto {
  @IsOptional()
  @IsString({ message: "完成说明必须是文字" })
  @MaxLength(500, { message: "完成说明不能超过 500 个字符" })
  reason?: string;

  @IsOptional()
  @IsArray({ message: "完成附件格式不正确" })
  @ArrayMaxSize(10, { message: "单次完成最多上传十份附件" })
  @IsUUID("4", { each: true, message: "完成附件标识无效，请重新上传" })
  closeAttachmentFileIds?: string[];
}
