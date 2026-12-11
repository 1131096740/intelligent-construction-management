import { Body, Controller, Get, Header, Query, Param, Post, Res, StreamableFile } from "@nestjs/common";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import type { AuthenticatedUser } from "../auth/auth.types";
import { fileContentDisposition } from "../file/download-content-disposition";
import { ApprovalFormService } from "./approval-form.service";

interface DownloadApprovalFormDto {
  confirmationPassword?: string;
  downloadReason?: string;
  expectedApprovalInstanceId?: string;
  disposition?: "inline" | "attachment";
}

interface BatchMergeApprovalFormsDto {
  items?: Array<{
    businessType: string;
    businessId: string;
    expectedApprovalInstanceId: string;
  }>;
}

// 审批单查看与下载：登录用户按权限直取 PDF（下载件动态叠加下载人水印并记审计），不再反复弹窗输密码。
@Controller("approval-forms")
export class ApprovalFormController {
  constructor(private readonly approvalForms: ApprovalFormService) {}

  @Get()
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Query("cursor") cursor?: string,
    @Query("keyword") keyword?: string,
    @Query("docType") docType?: string,
    @Query("projectId") projectId?: string,
    @Query("applicant") applicant?: string,
    @Query("dateFrom") dateFrom?: string,
    @Query("dateTo") dateTo?: string
  ) {
    const filters = { keyword, docType, projectId, applicant, dateFrom, dateTo };
    const hasRawFilters = Object.values(filters).some((value) => value !== undefined);
    return hasRawFilters
      ? this.approvalForms.listForDownload(user.id, cursor, filters)
      : this.approvalForms.listForDownload(user.id, cursor);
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
    const disposition = body?.disposition === "inline" ? "inline" : "attachment";
    const result = await this.approvalForms.renderForDownload(
      businessType,
      businessId,
      user.id,
      body?.confirmationPassword,
      body?.downloadReason,
      body?.expectedApprovalInstanceId,
      disposition
    );

    response.set({
      "Content-Type": "application/pdf",
      "Content-Length": String(result.buffer.length),
      "Content-Disposition":
        disposition === "inline"
          ? `inline; filename*=UTF-8''${encodeURIComponent(result.fileName)}`
          : fileContentDisposition(result.fileName),
      "X-Content-Type-Options": "nosniff"
    });

    return new StreamableFile(result.buffer);
  }

  @Post("batch-merge")
  @Header("Cache-Control", "no-store")
  async batchMerge(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: BatchMergeApprovalFormsDto | undefined,
    @Res({ passthrough: true }) response: { set: (headers: Record<string, string>) => void }
  ) {
    const result = await this.approvalForms.mergeRetainedForms(body?.items ?? [], user.id);
    return this.streamRetainedPdf(response, result, "attachment");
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
