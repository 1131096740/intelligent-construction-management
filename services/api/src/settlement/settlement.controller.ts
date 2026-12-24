import { SettlementArchiveNotificationService } from "./settlement-archive-notification.service";
import {
  SignedSettlementExportQueryDto,
  SignedSettlementLedgerQueryDto
} from "../core-flow/dto/ledger-query.dto";
import { toQueryRecord } from "../validation/dto-input-helpers";
import { RetryDutyNotificationDto } from "../approval/retry-duty-notification.dto";
import { UploadPrivateFileDto } from "../file/dto/upload-private-file.dto";
import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Optional,
  Param,
  Post,
  Query,
  Res,
  ServiceUnavailableException,
  StreamableFile,
  UploadedFile,
  UseInterceptors
} from "@nestjs/common";
import {
  CONTRACT_SETTLEMENT_LEDGER_EXPORT_ROLE_KEYS,
  DRAFT_LEDGER_VIEWS,
  SETTLEMENT_WORKBENCH_VIEWS,
  type DraftLedgerView,
  type SettlementWorkbenchView
} from "@jiangkong/shared-domain";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { RequireScopedPositions } from "../auth/decorators/require-positions.decorator";
import { RequireProjectRole } from "../auth/decorators/require-project-role.decorator";
import { ServiceScopedAuth } from "../auth/decorators/service-scoped-auth.decorator";
import type { AuthenticatedUser } from "../auth/auth.types";
import { LEDGER_READ_POSITION_KEYS } from "../auth/ledger-read-positions";
import { XLSX_MIME } from "../core-flow/ledger-excel";
import { ConfirmSettlementArchiveDto } from "./dto/confirm-settlement-archive.dto";
import { DownloadSettlementApprovalPdfDto } from "./dto/download-settlement-approval-pdf.dto";
import { GenerateSettlementPdfArchiveDto } from "./dto/generate-settlement-pdf-archive.dto";
import { UploadSettlementArchiveFileDto } from "./dto/upload-settlement-archive-file.dto";
import { SettlementReadService } from "./settlement-read.service";
import { SignedSettlementLedgerService } from "./signed-settlement-ledger.service";
import {
  SETTLEMENT_ATTACHMENT_TEMPLATE_MIME,
  SettlementAttachmentTemplateService
} from "./settlement-attachment-template.service";
import { SettlementService } from "./settlement.service";
import { SettlementSignedDocumentService } from "./settlement-signed-document.service";
import { RegenerateSettlementSignedDocumentDto } from "./dto/settlement-signed-document-action.dto";
import { RecordSettlementRecoveryDto, ReverseSettlementRecoveryDto } from "./dto/record-settlement-recovery.dto";
import { SettlementRecoveryService } from "./settlement-recovery.service";
import { FileService } from "../file/file.service";
import {
  type DiskOrMemoryUploadedFile,
  FileInterceptor,
  uploadMultipartPrivateFile
} from "../file/uploaded-file";

@Controller("settlements")
export class SettlementController {
  constructor(
    private readonly settlementRead: SettlementReadService,
    private readonly attachmentTemplates: SettlementAttachmentTemplateService,
    private readonly settlements: SettlementService,
    private readonly projectVisibility: ProjectVisibilityService,
    @Optional() private readonly signedDocuments?: SettlementSignedDocumentService,
    @Optional() private readonly recoveries?: SettlementRecoveryService,
    @Optional() private readonly files?: FileService,
    @Optional() private readonly dutyNotifications?: SettlementArchiveNotificationService,
    @Optional() private readonly signedSettlementLedger?: SignedSettlementLedgerService
  ) {}

  @Get()
  @RequireScopedPositions(...LEDGER_READ_POSITION_KEYS)
  @ServiceScopedAuth("服务层按登录人可见项目与分项目角色严格过滤近期结算列表")
  async list(@CurrentUser() user: AuthenticatedUser, @Query("limit") limit?: string) {
    return this.settlementRead.listRecent(limit, await this.projectVisibility.visibleProjectIds(user.id), {actorUserId: user.id});
  }

  @Get("lifecycle-ledger")
  @RequireScopedPositions(...LEDGER_READ_POSITION_KEYS)
  @ServiceScopedAuth("服务层按登录人可见项目与分项目角色严格过滤结算生命周期台账")
  async lifecycleLedger(
    @CurrentUser() user: AuthenticatedUser,
    @Query("view") rawView?: string,
    @Query("page") page?: string,
    @Query("pageSize") pageSize?: string
  ) {
    const view = DRAFT_LEDGER_VIEWS.includes(rawView as DraftLedgerView)
      ? rawView as DraftLedgerView
      : "formal_ledger";
    return this.settlementRead.lifecycleLedger(
      view,
      page,
      pageSize,
      await this.projectVisibility.visibleProjectIds(user.id),
      user.id
    );
  }

  @Get("workbench")
  @RequireScopedPositions(...LEDGER_READ_POSITION_KEYS)
  @ServiceScopedAuth("服务层按登录人可见项目与分项目角色严格过滤结算工作台")
  async workbenchLedger(
    @CurrentUser() user: AuthenticatedUser,
    @Query("view") rawView?: string,
    @Query("page") page?: string,
    @Query("pageSize") pageSize?: string,
    @Query("keyword") keyword?: string,
    @Query("projectId") projectId?: string,
    @Query("status") status?: string,
    @Query("archiveStatus") archiveStatus?: string,
    @Query("sort") sort?: string
  ) {
    const view = SETTLEMENT_WORKBENCH_VIEWS.includes(rawView as SettlementWorkbenchView)
      ? rawView as SettlementWorkbenchView
      : "all";
    const filters = { keyword, projectId, status, archiveStatus, sort };
    const hasRawFilters = Object.values(filters).some((value) => value !== undefined);
    const visibleProjectIds = await this.projectVisibility.visibleProjectIds(user.id);
    return hasRawFilters
      ? this.settlementRead.workbenchLedger(view, page, pageSize, visibleProjectIds, user.id, filters)
      : this.settlementRead.workbenchLedger(view, page, pageSize, visibleProjectIds, user.id);
  }

  /**
   * 旧 `Settlement` 台账导出（历史数据兼容）。
   *
   * 正式结算台账已改为 `signed-ledger`（`SignedContractSettlement` 已复核记录）。
   * 该端点仅保留给旧工作台/历史数据，不作为本票正式台账口径。
   */
  @Get("ledger-export")
  @RequireScopedPositions(...CONTRACT_SETTLEMENT_LEDGER_EXPORT_ROLE_KEYS)
  @ServiceScopedAuth("服务层通过exportableProjectIds按分项目导出岗位严格过滤并导出旧结算台账")
  async exportLedger(
    @CurrentUser() user: AuthenticatedUser,
    @Res({ passthrough: true })
    response: { set: (headers: Record<string, string>) => void },
    @Query("view") rawView?: string,
    @Query("keyword") keyword?: string,
    @Query("projectId") projectId?: string,
    @Query("status") status?: string,
    @Query("archiveStatus") archiveStatus?: string,
    @Query("sort") sort?: string
  ) {
    const view =
      rawView && SETTLEMENT_WORKBENCH_VIEWS.includes(rawView as SettlementWorkbenchView)
        ? (rawView as SettlementWorkbenchView)
        : undefined;
    const filters = { view, keyword, projectId, status, archiveStatus, sort };
    const hasFilters = Object.values(filters).some((value) => value !== undefined);
    const exportableIds = await this.exportableProjectIds(user.id);
    const result = hasFilters
      ? await this.settlementRead.exportLedger(exportableIds, user.id, filters)
      : await this.settlementRead.exportLedger(exportableIds, user.id);
    response.set({
      "Content-Type": XLSX_MIME,
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(result.fileName)}`,
      "Content-Length": String(result.buffer.length)
    });
    return new StreamableFile(result.buffer);
  }

  /**
   * 正式结算台账：只读已复核 `SignedContractSettlement`（跨项目入账）。
   * 待复核/草稿在已签结算工作台办理，不进入正式台账（UI-11）。
   */
  @Get("signed-ledger")
  @RequireScopedPositions(...LEDGER_READ_POSITION_KEYS)
  @ServiceScopedAuth("服务层按登录人可见项目与分项目角色严格过滤已签结算正式台账")
  async signedLedger(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: SignedSettlementLedgerQueryDto = new SignedSettlementLedgerQueryDto()
  ) {
    if (!this.signedSettlementLedger) {
      throw new ServiceUnavailableException("已签结算台账暂不可用");
    }
    return this.signedSettlementLedger.list(
      await this.projectVisibility.visibleProjectIds(user.id),
      user.id,
      toQueryRecord(query)
    );
  }

  @Get("signed-ledger-export")
  @RequireScopedPositions(...CONTRACT_SETTLEMENT_LEDGER_EXPORT_ROLE_KEYS)
  @ServiceScopedAuth("服务层通过exportableProjectIds按分项目导出岗位严格过滤并导出已签结算台账")
  async signedLedgerExport(
    @CurrentUser() user: AuthenticatedUser,
    @Res({ passthrough: true })
    response: { set: (headers: Record<string, string>) => void },
    @Query() query: SignedSettlementExportQueryDto = new SignedSettlementExportQueryDto()
  ) {
    if (!this.signedSettlementLedger) {
      throw new ServiceUnavailableException("已签结算台账暂不可用");
    }
    const result = await this.signedSettlementLedger.exportLedger(
      await this.exportableProjectIds(user.id),
      user.id,
      toQueryRecord(query)
    );
    response.set({
      "Content-Type": XLSX_MIME,
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(result.fileName)}`,
      "Content-Length": String(result.buffer.length)
    });
    return new StreamableFile(result.buffer);
  }

  private async exportableProjectIds(userId: string): Promise<string[]> {
    const visibleProjectIds = await this.projectVisibility.visibleProjectIds(userId);
    if (!visibleProjectIds.length || typeof this.projectVisibility.effectiveRoleKeysByProject !== "function") {
      return visibleProjectIds;
    }
    const rolesByProject = await this.projectVisibility.effectiveRoleKeysByProject(userId, visibleProjectIds);
    const exportable = visibleProjectIds.filter((projectId) =>
      (rolesByProject.get(projectId) ?? []).some((role) =>
        (CONTRACT_SETTLEMENT_LEDGER_EXPORT_ROLE_KEYS as readonly string[]).includes(role)
      )
    );
    if (!exportable.length) {
      throw new ForbiddenException("当前账号缺少导出所选项目结算台账的岗位权限");
    }
    return exportable;
  }

  @Get(":settlementId/attachment-templates/:templateKey/download")
  @RequireScopedPositions(...LEDGER_READ_POSITION_KEYS)
  @ServiceScopedAuth("服务层按登录人可见项目与结算查阅权限校验附件模板下载")
  async downloadAttachmentTemplate(
    @Param("settlementId") settlementId: string,
    @Param("templateKey") templateKey: string,
    @CurrentUser() user: AuthenticatedUser,
    @Res({ passthrough: true }) response: { set: (headers: Record<string, string>) => void }
  ) {
    await this.settlementRead.getDetail(
      settlementId,
      await this.projectVisibility.visibleProjectIds(user.id),
      user.id
    );
    const result = await this.attachmentTemplates.exportTemplate(settlementId, templateKey, user.id);
    response.set({
      "Content-Type": SETTLEMENT_ATTACHMENT_TEMPLATE_MIME,
      "Content-Length": String(result.buffer.length),
      "Content-Disposition": [
        "attachment",
        `filename="${this.asciiFallback(result.fileName)}"`,
        `filename*=UTF-8''${encodeURIComponent(result.fileName)}`
      ].join("; ")
    });
    return new StreamableFile(result.buffer);
  }

  @Get(":settlementId/recovery")
  @RequireScopedPositions(...LEDGER_READ_POSITION_KEYS)
  async recovery(@Param("settlementId") settlementId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.requireRecoveries().listForSettlement(
      settlementId,
      await this.projectVisibility.visibleProjectIds(user.id),
      user.id
    );
  }

  @Post(":settlementId/recovery-entries")
  @RequireScopedPositions("finance_staff")
  recordRecovery(
    @Param("settlementId") settlementId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: RecordSettlementRecoveryDto
  ) {
    return this.requireRecoveries().record(settlementId, user.id, body);
  }

  @Post(":settlementId/recovery-file-uploads")
  @RequireScopedPositions("finance_staff")
  @UseInterceptors(
    FileInterceptor("file", {
      limits: {
        fileSize: Number(process.env.FILE_UPLOAD_MAX_BYTES ?? 104_857_600)
      }
    })
  )
  async uploadRecoveryFile(
    @Param("settlementId") settlementId: string,
    @UploadedFile() file: DiskOrMemoryUploadedFile | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Body() { idempotencyKey }: UploadPrivateFileDto = new UploadPrivateFileDto()
  ) {
    await this.requireSettlementUploadAction(
      settlementId,
      user,
      ["record_recovery", "reverse_recovery"],
      "当前结算状态或操作权限不允许上传回收凭证"
    );
    return this.uploadPrivateFile(file, user, idempotencyKey);
  }

  @Post(":settlementId/recovery-entries/:entryId/reversal")
  @RequireScopedPositions("finance_staff")
  reverseRecovery(
    @Param("settlementId") settlementId: string,
    @Param("entryId") entryId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: ReverseSettlementRecoveryDto
  ) {
    return this.requireRecoveries().reverse(settlementId, entryId, user.id, body);
  }

  private requireRecoveries() {
    if (!this.recoveries) throw new BadRequestException("结算回收台账服务暂不可用，请稍后重试");
    return this.recoveries;
  }

  @Get(":settlementId")
  @RequireScopedPositions(...LEDGER_READ_POSITION_KEYS)
  async detail(@Param("settlementId") settlementId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.settlementRead.getDetail(
      settlementId,
      await this.projectVisibility.visibleProjectIds(user.id),
      user.id
    );
  }

  @Get(":settlementId/capability")
  @ServiceScopedAuth("服务层按登录人可见项目与分项目岗位校验结算可用操作")
  async capability(
    @Param("settlementId") settlementId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    const detail = await this.settlementRead.getDetail(
      settlementId,
      await this.projectVisibility.visibleProjectIds(user.id),
      user.id
    );
    return {
      settlementId: detail.settlementId,
      availableActions: detail.availableActionKeys
    };
  }

  @Post(":settlementId/archive-files")
  @RequireProjectRole("settlement.archive.upload")
  uploadArchiveFile(
    @Param("settlementId") settlementId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: UploadSettlementArchiveFileDto
  ) {
    return this.settlements.uploadArchiveFile(settlementId, user.id, body);
  }

  @Post(":settlementId/archive-file-uploads")
  @RequireProjectRole("settlement.archive.upload")
  @UseInterceptors(
    FileInterceptor("file", {
      limits: {
        fileSize: Number(process.env.FILE_UPLOAD_MAX_BYTES ?? 104_857_600)
      }
    })
  )
  async uploadArchivePrivateFile(
    @Param("settlementId") settlementId: string,
    @UploadedFile() file: DiskOrMemoryUploadedFile | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Body() { idempotencyKey }: UploadPrivateFileDto = new UploadPrivateFileDto()
  ) {
    await this.requireSettlementUploadAction(
      settlementId,
      user,
      ["upload_archive"],
      "当前结算状态或操作权限不允许上传归档资料"
    );
    return this.uploadPrivateFile(file, user, idempotencyKey);
  }

  @Get(":settlementId/duty-sms")
  @RequireProjectRole("settlement.archive.confirm")
  async dutySmsStatus(@Param("settlementId") id: string, @CurrentUser() user: AuthenticatedUser) {
    return { notice: await this.dutyNotifications?.notificationStatus(id, user.id) ?? null };
  }

  @Post(":settlementId/duty-sms/retry")
  @RequireProjectRole("settlement.archive.confirm")
  retryDutySms(@Param("settlementId") id: string, @CurrentUser() user: AuthenticatedUser, @Body() body: RetryDutyNotificationDto) {
    if (!this.dutyNotifications) throw new BadRequestException("短信通知暂不可用");
    return this.dutyNotifications.retry(id, user.id, body.attemptId);
  }

  @Post(":settlementId/archive-confirmation")
  @RequireProjectRole("settlement.archive.confirm")
  confirmArchiveFile(
    @Param("settlementId") settlementId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: ConfirmSettlementArchiveDto
  ) {
    return this.settlements.confirmArchiveFile(settlementId, user.id, body);
  }

  @Post(":settlementId/signed-document-regeneration")
  @RequireProjectRole("settlement.archive.confirm")
  regenerateSignedDocument(
    @Param("settlementId") settlementId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: RegenerateSettlementSignedDocumentDto
  ) {
    if (!body.confirmPureRenderingIssue || !body.reason.trim() || !body.confirmationPassword?.trim()) {
      throw new BadRequestException("请确认仅修复渲染问题并填写重新生成原因");
    }
    if (!this.signedDocuments) {
      throw new BadRequestException("结算签名合成服务暂不可用，请稍后重试");
    }
    return this.signedDocuments.generateFinal(
      settlementId, user.id, true, body.reason.trim(), undefined, body.confirmationPassword
    );
  }

  @Post(":settlementId/signed-document-generation-retry")
  @RequireProjectRole("settlement.archive.confirm")
  retrySignedDocumentGeneration(
    @Param("settlementId") settlementId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    if (!this.signedDocuments) {
      throw new BadRequestException("结算签名合成服务暂不可用，请稍后重试");
    }
    return this.signedDocuments.generateFinal(settlementId, user.id, false);
  }

  @Post(":settlementId/pdf-generation")
  @RequireProjectRole("settlement.archive.upload")
  generatePdfArchive(
    @Param("settlementId") settlementId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: GenerateSettlementPdfArchiveDto
  ) {
    return this.settlements.generatePdfArchive(settlementId, user.id, body);
  }

  @Get(":settlementId/draft-excel")
  @RequireScopedPositions(...LEDGER_READ_POSITION_KEYS)
  @ServiceScopedAuth("服务层按登录人可见项目与结算查阅权限校验草稿明细表下载")
  async downloadDraftExcel(
    @Param("settlementId") settlementId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Res({ passthrough: true }) response: { set: (headers: Record<string, string>) => void }
  ) {
    await this.settlementRead.getDetail(
      settlementId,
      await this.projectVisibility.visibleProjectIds(user.id),
      user.id
    );
    const result = await this.settlements.exportDraftExcel(settlementId, user.id);
    response.set({
      "Content-Type": XLSX_MIME,
      "Content-Length": String(result.buffer.length),
      "Content-Disposition": [
        "attachment",
        `filename="${this.asciiFallback(result.fileName)}"`,
        `filename*=UTF-8''${encodeURIComponent(result.fileName)}`
      ].join("; ")
    });

    return new StreamableFile(result.buffer);
  }

  @Post(":settlementId/approval-pdf/latest")
  @ServiceScopedAuth("服务层按登录人可见项目、经办人及结算阅读岗位校验审批PDF下载权限")
  async downloadLatestApprovalPdf(
    @Param("settlementId") settlementId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: DownloadSettlementApprovalPdfDto,
    @Res({ passthrough: true }) response: { set: (headers: Record<string, string>) => void }
  ) {
    const result = await this.settlements.downloadLatestApprovalPdf(
      settlementId,
      user.id,
      body.confirmationPassword,
      body.downloadReason
    );
    response.set({
      "Content-Type": "application/pdf",
      "Content-Length": String(result.buffer.length),
      "Content-Disposition": [
        "attachment",
        `filename="${this.asciiFallback(result.fileName)}"`,
        `filename*=UTF-8''${encodeURIComponent(result.fileName)}`
      ].join("; ")
    });

    return new StreamableFile(result.buffer);
  }

  private asciiFallback(fileName: string): string {
    const ascii = fileName.replace(/[^\x20-\x7E]+/g, "_").replace(/"/g, "'");
    return ascii.trim() || "settlement-draft.xlsx";
  }

  private uploadPrivateFile(
    file: DiskOrMemoryUploadedFile | undefined,
    user: AuthenticatedUser,
    idempotencyKey?: string
  ) {
    if (!file) throw new BadRequestException("请选择要上传的结算资料文件");
    if (!this.files) {
      throw new BadRequestException("结算文件服务暂不可用，请稍后重试");
    }
    return uploadMultipartPrivateFile(this.files, file, {
      uploadedByUserId: user.id,
      ...(idempotencyKey === undefined ? {} : { idempotencyKey })
    });
  }

  private async requireSettlementUploadAction(
    settlementId: string,
    user: AuthenticatedUser,
    allowedActions: string[],
    message: string
  ) {
    const detail = await this.settlementRead.getDetail(
      settlementId,
      await this.projectVisibility.visibleProjectIds(user.id),
      user.id
    );
    const operationAllowed = allowedActions.some((action) =>
      detail.availableActionKeys.includes(action)
    );
    if (!operationAllowed) throw new ForbiddenException(message);
  }
}
