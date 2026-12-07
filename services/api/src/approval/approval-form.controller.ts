import { Body, Controller, Get, Header, Query, Param, Post, Res, StreamableFile } from "@nestjs/common";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import type { AuthenticatedUser } from "../auth/auth.types";
import { fileContentDisposition } from "../file/download-content-disposition";
import { ApprovalFormService } from "./approval-form.service";

interface DownloadApprovalFormDto {
  confirmationPassword?: string;
  downloadReason?: string;
  expectedApprovalInstanceId?: string;
}

// 审批单下载：登录用户直取带水印 PDF（按下载人动态生成），权限在服务层二次校验。
@Controller("approval-forms")
export class ApprovalFormController {
  constructor(private readonly approvalForms: ApprovalFormService) {}

  @Get()
  list(@CurrentUser() user: AuthenticatedUser, @Query("cursor") cursor?: string) {
    return this.approvalForms.listForDownload(user.id, cursor);
  }

  @Get(":businessType/:businessId/capability")
  @Header("Cache-Control", "no-store")
  capability(
    @Param("businessType") businessType: string,
    @Param("businessId") businessId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Query("expectedApprovalInstanceId") expectedApprovalInstanceId?: string
  ) {
    return this.approvalForms.downloadAvailability(businessType, businessId, user.id, expectedApprovalInstanceId);
  }

  @Post(":businessType/:businessId/download")
  @Header("Cache-Control", "no-store")
  async download(
    @Param("businessType") businessType: string,
    @Param("businessId") businessId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: DownloadApprovalFormDto | undefined,
    @Res({ passthrough: true }) response: { set: (headers: Record<string, string>) => void }
  ) {
    const result = await this.approvalForms.renderForDownload(
      businessType,
      businessId,
      user.id,
      body?.confirmationPassword,
      body?.downloadReason,
      body?.expectedApprovalInstanceId
    );

    response.set({
      "Content-Type": "application/pdf",
      "Content-Length": String(result.buffer.length),
      "Content-Disposition": fileContentDisposition(result.fileName),
      "X-Content-Type-Options": "nosniff"
    });

    return new StreamableFile(result.buffer);
  }

  @Get(":businessType/:businessId/preview")
  @Header("Cache-Control", "no-store")
  async retainedPreview(
    @Param("businessType") businessType: string,
    @Param("businessId") businessId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Res({ passthrough: true }) response: { set: (headers: Record<string, string>) => void },
    @Query("expectedApprovalInstanceId") expectedApprovalInstanceId?: string
  ) {
    const result = await this.approvalForms.readRetainedForm(businessType, businessId, user.id, "inline", expectedApprovalInstanceId);
    return this.streamRetainedPdf(response, result, "inline");
  }

  @Post(":businessType/:businessId/retained-download")
  @Header("Cache-Control", "no-store")
  async retainedDownload(
    @Param("businessType") businessType: string,
    @Param("businessId") businessId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Res({ passthrough: true }) response: { set: (headers: Record<string, string>) => void },
    @Query("expectedApprovalInstanceId") expectedApprovalInstanceId?: string
  ) {
    const result = await this.approvalForms.readRetainedForm(businessType, businessId, user.id, "attachment", expectedApprovalInstanceId);
    return this.streamRetainedPdf(response, result, "attachment");
  }

  private streamRetainedPdf(
    response: { set: (headers: Record<string, string>) => void },
    result: { buffer: Buffer; fileName: string },
    disposition: "inline" | "attachment"
  ) {
    response.set({
      "Content-Type": "application/pdf",
      "Content-Length": String(result.buffer.length),
      "Content-Disposition": `${disposition}; filename*=UTF-8''${encodeURIComponent(result.fileName)}`,
      "X-Content-Type-Options": "nosniff"
    });
    return new StreamableFile(result.buffer);
  }
}
