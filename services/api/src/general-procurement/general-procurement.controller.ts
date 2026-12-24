import { RetryDutyNotificationDto } from "../approval/retry-duty-notification.dto";
import { GeneralProcurementRequestNotificationService } from "./general-procurement-request-notification.service";
import { FileService } from "../file/file.service";
import { type DiskOrMemoryUploadedFile, FileInterceptor, uploadMultipartPrivateFile } from "../file/uploaded-file";
import { BadRequestException, ForbiddenException, Body, Controller, Get, Query, Param, Post, Res, StreamableFile, UploadedFile, UseInterceptors } from "@nestjs/common";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { ServiceScopedAuth } from "../auth/decorators/service-scoped-auth.decorator";
import type { AuthenticatedUser } from "../auth/auth.types";
import { AbandonGeneralProcurementDto, CloseGeneralProcurementDto, ListGeneralProcurementDto, CancelProcurementPaymentDto, CreateGeneralProcurementDto, GeneralProcurementRevisionDto, ReviewGeneralProcurementDto, UpdateGeneralProcurementDto, WithdrawGeneralProcurementDto, ArchiveGeneralProcurementDto } from "./general-procurement.dto";
import { ledgerExportHeaders } from "../core-flow/business-ledger-export";
import {
  GeneralProcurementLedgerExportQueryDto,
  UploadAttachmentIdempotencyDto
} from "../core-flow/dto/ledger-query.dto";
import { toQueryRecord } from "../validation/dto-input-helpers";
import { GeneralProcurementService } from "./general-procurement.service";

@Controller("general-procurements")
@ServiceScopedAuth("服务层按申请人、审批节点、项目可见范围与综合/财务岗位校验一般采购全流程")
export class GeneralProcurementController {
  constructor(private readonly procurements: GeneralProcurementService, private readonly files: FileService,
    private readonly notifications: GeneralProcurementRequestNotificationService) {}
  @Post() create(@CurrentUser() user: AuthenticatedUser, @Body() body: CreateGeneralProcurementDto) { return this.procurements.create(user.id, body); }
  @Get() list(@CurrentUser() user: AuthenticatedUser, @Query() query: ListGeneralProcurementDto) { return this.procurements.list(user.id, query); }
  @Get("ledger-export")
  async exportLedger(
    @CurrentUser() user: AuthenticatedUser,
    @Res({ passthrough: true })
    response: { set: (headers: Record<string, string>) => void },
    @Query() query: GeneralProcurementLedgerExportQueryDto = new GeneralProcurementLedgerExportQueryDto()
  ) {
    const result = await this.procurements.exportLedger(user.id, toQueryRecord(query));
    response.set(ledgerExportHeaders(result));
    return new StreamableFile(result.buffer);
  }
  @Get("create-options") options(@CurrentUser() user: AuthenticatedUser) { return this.procurements.options(user.id); }
  @Get(":id") detail(@Param("id") id: string, @CurrentUser() user: AuthenticatedUser) { return this.procurements.detail(id, user.id); }
  @Get(":id/duty-sms")
  dutySms(@Param("id") id: string, @CurrentUser() user: AuthenticatedUser) { return this.notifications.status(id, user.id); }

  @Post(":id/duty-sms/retry")
  retryDutySms(@Param("id") id: string, @CurrentUser() user: AuthenticatedUser, @Body() body: RetryDutyNotificationDto) {
    return this.notifications.retry(id, user.id, body.attemptId);
  }

  @Post(":id/draft-deletion") deleteDraft(@Param("id") id: string, @CurrentUser() user: AuthenticatedUser, @Body() body: GeneralProcurementRevisionDto) { return this.procurements.deleteUnsubmittedDraft(id, user.id, body.revision); }
  @Post(":id/abandonment") abandonReturnedRequest(@Param("id") id: string, @CurrentUser() user: AuthenticatedUser, @Body() body: AbandonGeneralProcurementDto) { return this.procurements.abandonReturnedRequest(id, user.id, body); }
  @Post(":id/submission") submit(@Param("id") id: string, @CurrentUser() user: AuthenticatedUser, @Body() body: GeneralProcurementRevisionDto) { return this.procurements.submit(id, user.id, body.revision); }
  @Post(":id/review") review(@Param("id") id: string, @CurrentUser() user: AuthenticatedUser, @Body() body: ReviewGeneralProcurementDto) { return this.procurements.review(id, user.id, body); }

  @Post(":id/draft") updateDraft(@Param("id") id: string, @CurrentUser() user: AuthenticatedUser, @Body() body: UpdateGeneralProcurementDto) { return this.procurements.updateDraft(id, user.id, body); }
  @Post(":id/withdrawal") withdraw(@Param("id") id: string, @CurrentUser() user: AuthenticatedUser, @Body() body: WithdrawGeneralProcurementDto) { return this.procurements.withdraw(id, user.id, body); }

  @Post(":id/payments/:claimId/cancellation")
  cancelPayment(@Param("id") id: string, @Param("claimId") claimId: string, @CurrentUser() user: AuthenticatedUser, @Body() body: CancelProcurementPaymentDto) {
    return this.procurements.cancelPayment(id, claimId, user.id, body.reason);
  }

  @Post(":id/close") close(@Param("id") id: string, @CurrentUser() user: AuthenticatedUser, @Body() body: CloseGeneralProcurementDto) { return this.procurements.close(id, user.id, body); }
  @Post(":id/close-file-uploads")
  @UseInterceptors(FileInterceptor("file", { limits: { fileSize: Number(process.env.FILE_UPLOAD_MAX_BYTES ?? 104_857_600) } }))
  async uploadCloseAttachment(@Param("id") id: string, @CurrentUser() user: AuthenticatedUser, @UploadedFile() file: DiskOrMemoryUploadedFile | undefined, @Body() body: UploadAttachmentIdempotencyDto = new UploadAttachmentIdempotencyDto()) {
    const detail = await this.procurements.detail(id, user.id);
    if (!detail.canClose) throw new ForbiddenException("当前账号不能为此申请上传办结附件");
    if (!file) throw new BadRequestException("请选择要上传的办结附件");
    return uploadMultipartPrivateFile(this.files, file, {
      uploadedByUserId: user.id,
      ...(body.idempotencyKey === undefined ? {} : { idempotencyKey: body.idempotencyKey })
    });
  }
  @Post(":id/archive") archive(@Param("id") id: string, @CurrentUser() user: AuthenticatedUser, @Body() body: ArchiveGeneralProcurementDto) { return this.procurements.archive(id, user.id, body); }
  @Post(":id/archive-file-uploads")
  @UseInterceptors(FileInterceptor("file", { limits: { fileSize: Number(process.env.FILE_UPLOAD_MAX_BYTES ?? 104_857_600) } }))
  async uploadArchive(@Param("id") id: string, @CurrentUser() user: AuthenticatedUser, @UploadedFile() file: DiskOrMemoryUploadedFile | undefined, @Body() body: UploadAttachmentIdempotencyDto = new UploadAttachmentIdempotencyDto()) {
    const detail = await this.procurements.detail(id, user.id);
    if (!detail.canArchive) throw new ForbiddenException("当前账号不能为此申请上传归档依据");
    if (!file) throw new BadRequestException("请上传采购资料或费用凭证");
    return uploadMultipartPrivateFile(this.files, file, {
      uploadedByUserId: user.id,
      ...(body.idempotencyKey === undefined ? {} : { idempotencyKey: body.idempotencyKey })
    });
  }

}
