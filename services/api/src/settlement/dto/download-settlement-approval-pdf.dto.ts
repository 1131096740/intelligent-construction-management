import { IsIn, IsOptional, IsString } from "class-validator";
import { IsMaxUnicodeTextLength } from "../../validation/static-field-validation";

export class DownloadSettlementApprovalPdfDto {
  // 兼容旧客户端仍提交密码字段；结算审批单下载按当前登录身份与单据可见权限鉴权并记审计。
  @IsOptional()
  @IsString({ message: "当前登录密码必须是文字" })
  confirmationPassword?: string;

  @IsOptional()
  @IsString({ message: "结算单下载原因必须是文字" })
  @IsMaxUnicodeTextLength({ max: 200, message: "结算单下载原因不能超过 200 个字" })
  downloadReason?: string;

  @IsOptional()
  @IsIn(["inline", "attachment"], {
    message: "下载展示方式只能为在线预览或附件下载"
  })
  disposition?: "inline" | "attachment";
}
