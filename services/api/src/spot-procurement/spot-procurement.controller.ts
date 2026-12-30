import {
  BadRequestException,
  Body,
  Controller,
  Get,
  GoneException,
  Optional,
  Param,
  Patch,
  Post,
  Query,
  Res,
  ServiceUnavailableException,
  StreamableFile,
  UploadedFile,
  UseInterceptors
} from "@nestjs/common";
import { RetryDutyNotificationDto } from "../approval/retry-duty-notification.dto";
import { SpotProcurementApprovalNotificationService } from "./spot-procurement-approval-notification.service";
import { AllowSuperAdminCleanup } from "../auth/decorators/allow-super-admin-cleanup.decorator";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequireProjectRole } from "../auth/decorators/require-project-role.decorator";
import { ServiceScopedAuth } from "../auth/decorators/service-scoped-auth.decorator";
import type { AuthenticatedUser } from "../auth/auth.types";
import { ledgerExportHeaders } from "../core-flow/business-ledger-export";
import {
  SpotProcurementLedgerExportQueryDto,
  SpotProcurementListQueryDto,
  UploadAttachmentIdempotencyDto
} from "../core-flow/dto/ledger-query.dto";
import { toQueryRecord } from "../validation/dto-input-helpers";
import { FileService } from "../file/file.service";
import { type DiskOrMemoryUploadedFile, FileInterceptor, uploadMultipartPrivateFile } from "../file/uploaded-file";
import { AbandonSpotProcurementDraftDto } from "./dto/abandon-spot-procurement-draft.dto";
import { CloseSpotProcurementDto } from "./dto/close-spot-procurement.dto";
import { CreateDirectSpotPaymentDto } from "./dto/create-direct-spot-payment.dto";
import { CreateProcurementDiscrepancyDto } from "./dto/create-procurement-discrepancy.dto";
import { ConfirmAbnormalTerminationDto } from "./dto/confirm-abnormal-termination.dto";
import { RejectAbnormalTerminationDto } from "./dto/reject-abnormal-termination.dto";
import { WithdrawAbnormalTerminationDto } from "./dto/withdraw-abnormal-termination.dto";
import { CreateSpotProcurementDto } from "./dto/create-spot-procurement.dto";
import { CreateSpotProcurementVersionDto } from "./dto/create-spot-procurement-version.dto";
import { RecordProcurementRefundDto } from "./dto/record-procurement-refund.dto";
import { RequestAbnormalTerminationDto } from "./dto/request-abnormal-termination.dto";
import { ReviewSpotProcurementDto } from "./dto/review-spot-procurement.dto";
import { SpotProcurementSubmissionDto, UpdateSpotProcurementDraftDto } from "./dto/update-spot-procurement-draft.dto";
import { VoidSpotProcurementDto } from "./dto/void-spot-procurement.dto";
import { WithdrawSpotProcurementApprovalDto } from "./dto/withdraw-spot-procurement-approval.dto";
import { SpotProcurementApplicationService } from "./spot-procurement-application.service";
import { SpotProcurementPaymentService } from "./spot-procurement-payment.service";
import { SpotProcurementReadService } from "./spot-procurement-read.service";
import { SpotProcurementSettlementService } from "./spot-procurement-settlement.service";

@Controller("spot-procurements")
export class SpotProcurementController {
  constructor(
    private readonly applications: SpotProcurementApplicationService,
    private readonly reads: SpotProcurementReadService,
    private readonly settlements: SpotProcurementSettlementService,
    private readonly payments: SpotProcurementPaymentService,
    @Optional() private readonly files?: FileService,
    @Optional() private readonly approvalNotifications?: SpotProcurementApprovalNotificationService
  ) {}

  @Get("capabilities")
  @ServiceScopedAuth("服务层按登录人目标项目角色计算零星采购可用操作能力")
  capabilities(
    @CurrentUser() user: AuthenticatedUser,
    @Query("projectId") projectId: string
  ) {
    return this.reads.capabilities(user.id, projectId);
  }

  @Get("create-project-options")
  @ServiceScopedAuth("服务层按登录人在各项目可发起零采权限过滤项目选项")
  createProjectOptions(@CurrentUser() user: AuthenticatedUser) {
    return this.reads.createProjectOptions(user.id);
  }

  @Get()
  @ServiceScopedAuth("服务层按登录人可见项目、申请人及分项目阅读角色过滤零采列表")
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: SpotProcurementListQueryDto = new SpotProcurementListQueryDto()
  ) {
    return this.reads.listProcurements(user.id, toQueryRecord(query));
  }

  /**
   * 零星采购台账导出：与列表共用逐行访问判定与筛选，
   * 导出全部筛选后的可见记录，不是当前页。
   */
  @Get("ledger-export")
  @ServiceScopedAuth("服务层按登录人可见项目与分项目阅读角色过滤并导出零采台账")
  async exportLedger(
    @CurrentUser() user: AuthenticatedUser,
    @Res({ passthrough: true })
    response: { set: (headers: Record<string, string>) => void },
    @Query() query: SpotProcurementLedgerExportQueryDto = new SpotProcurementLedgerExportQueryDto()
  ) {
    const result = await this.reads.exportLedger(user.id, toQueryRecord(query));
    response.set(ledgerExportHeaders(result));
    return new StreamableFile(result.buffer);
  }

  @Get("application-text-suggestions")
  @ServiceScopedAuth("服务层按登录人目标项目零采申请权限返回文本建议")
  applicationTextSuggestions(
    @CurrentUser() user: AuthenticatedUser,
    @Query("projectId") projectId: string,
    @Query("keyword") keyword?: string
  ) {
    return this.applications.applicationTextSuggestions(
      user.id,
      projectId,
      keyword
    );
  }

  @Get("projects/:projectId/application-definitions")
  @RequireProjectRole("spot_procurement.create")
  createEntryDefinitions(
    @Param("projectId") projectId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.applications.getCreateEntryDefinitions(user.id, projectId);
  }

  @Get(":procurementId/duty-sms")
  @ServiceScopedAuth("服务层按当前待办审批人或申请人身份校验零采短信状态")
  dutySms(@Param("procurementId") id: string, @CurrentUser() user: AuthenticatedUser) {
    if (!this.approvalNotifications) throw new ServiceUnavailableException("零采短信状态暂不可用");
    return this.approvalNotifications.status(id, user.id);
  }

  @Post(":procurementId/duty-sms/retry")
  @ServiceScopedAuth("服务层按当前待办审批人或申请人身份校验零采短信重发权限")
  retryDutySms(@Param("procurementId") id: string, @CurrentUser() user: AuthenticatedUser, @Body() body: RetryDutyNotificationDto) {
    if (!this.approvalNotifications) throw new ServiceUnavailableException("零采短信状态暂不可用");
    return this.approvalNotifications.retry(id, user.id, body.attemptId);
  }

  @Get(":procurementId")
  @ServiceScopedAuth("服务层按登录人可见项目、经办人及审批阅读岗位校验零采详情")
  detail(
    @Param("procurementId") procurementId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.reads.getProcurement(procurementId, user.id);
  }

  @Post()
  @RequireProjectRole("spot_procurement.create")
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: CreateSpotProcurementDto
  ) {
    return this.applications.createDraft(user.id, body);
  }

  @Post("projects/:projectId/draft-file-uploads")
  @RequireProjectRole("spot_procurement.create")
  @UseInterceptors(
    FileInterceptor("file", {
      limits: { fileSize: Number(process.env.FILE_UPLOAD_MAX_BYTES ?? 104_857_600) }
    })
  )
  uploadCreateDraftFile(
    @Param("projectId") projectId: string,
    @UploadedFile() file: DiskOrMemoryUploadedFile | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: UploadAttachmentIdempotencyDto = new UploadAttachmentIdempotencyDto()
  ) {
    return this.uploadPrivateFile(
      () => this.reads.assertCreateActionAvailable(user.id, projectId),
      user.id,
      file,
      body.idempotencyKey,
      "采购草稿附件"
    );
  }

  @Post(":procurementId/draft-file-uploads")
  @RequireProjectRole("spot_procurement.create")
  @UseInterceptors(
    FileInterceptor("file", {
      limits: { fileSize: Number(process.env.FILE_UPLOAD_MAX_BYTES ?? 104_857_600) }
    })
  )
  uploadDraftFile(
    @Param("procurementId") procurementId: string,
    @UploadedFile() file: DiskOrMemoryUploadedFile | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: UploadAttachmentIdempotencyDto = new UploadAttachmentIdempotencyDto()
  ) {
    return this.uploadPrivateFile(
      () =>
        this.reads.assertProcurementActionAvailable(
          procurementId,
          user.id,
          "edit_draft"
        ),
      user.id,
      file,
      body.idempotencyKey,
      "采购草稿附件"
    );
  }

  @Patch(":procurementId/draft")
  @RequireProjectRole("spot_procurement.create")
  updateDraft(
    @Param("procurementId") procurementId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: UpdateSpotProcurementDraftDto
  ) {
    return this.applications.updateDraft(procurementId, user.id, body);
  }

  @Post(":procurementId/versions")
  @RequireProjectRole("spot_procurement.create")
  createVersion(
    @Param("procurementId") procurementId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: CreateSpotProcurementVersionDto
  ) {
    return this.applications.createVersion(procurementId, user.id, body);
  }

  @Post(":procurementId/submission")
  @RequireProjectRole("spot_procurement.create")
  submit(
    @Param("procurementId") procurementId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: SpotProcurementSubmissionDto = {}
  ) {
    return this.applications.submit(procurementId, user.id, body);
  }

  @Post(":procurementId/payment-drafts")
  @RequireProjectRole("spot_procurement.payment.submit")
  recreatePaymentDraft(
    @Param("procurementId") procurementId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.payments.recreateDraft(procurementId, user.id);
  }

  @Post(":procurementId/payment-file-uploads")
  @ServiceScopedAuth("服务层按原采购发起人、经办人或项目物资岗校验零采直接付款附件上传权限")
  @UseInterceptors(
    FileInterceptor("file", {
      limits: { fileSize: Number(process.env.FILE_UPLOAD_MAX_BYTES ?? 104_857_600) }
    })
  )
  uploadDirectPaymentFile(
    @Param("procurementId") procurementId: string,
    @UploadedFile() file: DiskOrMemoryUploadedFile | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: UploadAttachmentIdempotencyDto = new UploadAttachmentIdempotencyDto()
  ) {
    return this.uploadPrivateFile(
      () =>
        this.reads.assertProcurementActionAvailable(
          procurementId,
          user.id,
          "create_direct_payment"
        ),
      user.id,
      file,
      body.idempotencyKey,
      "付款依据附件"
    );
  }

  @Post(":procurementId/payments")
  @ServiceScopedAuth("服务层按原采购发起人、经办人或项目物资岗校验零采直接付款发起权限")
  createDirectPayment(
    @Param("procurementId") procurementId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: CreateDirectSpotPaymentDto
  ) {
    return this.payments.createDirectPayment(procurementId, user.id, body);
  }

  @Post(":procurementId/close-file-uploads")
  @ServiceScopedAuth("服务层按目标项目办结权限及单据状态校验零采办结附件上传权限")
  @UseInterceptors(
    FileInterceptor("file", {
      limits: { fileSize: Number(process.env.FILE_UPLOAD_MAX_BYTES ?? 104_857_600) }
    })
  )
  uploadCloseFile(
    @Param("procurementId") procurementId: string,
    @UploadedFile() file: DiskOrMemoryUploadedFile | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: UploadAttachmentIdempotencyDto = new UploadAttachmentIdempotencyDto()
  ) {
    return this.uploadPrivateFile(
      () =>
        this.reads.assertProcurementActionAvailable(
          procurementId,
          user.id,
          "close_procurement"
        ),
      user.id,
      file,
      body.idempotencyKey,
      "完成附件"
    );
  }

  @Post(":procurementId/close")
  @ServiceScopedAuth("服务层按目标项目关闭权限及单据状态校验关闭零采")
  closeProcurement(
    @Param("procurementId") procurementId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: CloseSpotProcurementDto = {}
  ) {
    return this.applications.closeProcurement(
      procurementId,
      user.id,
      body.reason,
      body.closeAttachmentFileIds
    );
  }

  @Post(":procurementId/approval")
  @RequireProjectRole("spot_procurement.approve")
  review(
    @Param("procurementId") procurementId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: ReviewSpotProcurementDto
  ) {
    return this.applications.review(procurementId, user.id, body);
  }

  @Post(":procurementId/approval-withdrawal")
  @ServiceScopedAuth("服务层校验零采审批申请人身份后允许撤回")
  withdrawApproval(
    @Param("procurementId") procurementId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: WithdrawSpotProcurementApprovalDto
  ) {
    return this.applications.withdrawApproval(
      procurementId,
      user.id,
      body
    );
  }

  @Post(":procurementId/voiding")
  @RequireProjectRole("spot_procurement.void")
  voidProcurement(
    @Param("procurementId") procurementId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: VoidSpotProcurementDto
  ) {
    return this.applications.voidProcurement(
      procurementId,
      user.id,
      body.reason
    );
  }

  @Post(":procurementId/abandonment")
  @RequireProjectRole("spot_procurement.create")
  @AllowSuperAdminCleanup()
  abandonDraft(
    @Param("procurementId") procurementId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: AbandonSpotProcurementDraftDto
  ) {
    return this.applications.abandonDraft(procurementId, user.id, body);
  }

  @Post(":procurementId/abnormal-termination")
  @RequireProjectRole("spot_procurement.abnormal_termination.request")
  requestAbnormalTermination(
    @Param("procurementId") procurementId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: RequestAbnormalTerminationDto
  ) {
    return this.applications.requestAbnormalTermination(
      procurementId,
      user.id,
      body
    );
  }

  @Post(":procurementId/abnormal-termination/confirmation")
  @RequireProjectRole("spot_procurement.abnormal_termination.confirm")
  confirmAbnormalTermination(
    @Param("procurementId") procurementId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: ConfirmAbnormalTerminationDto
  ) {
    return this.applications.confirmAbnormalTermination(
      procurementId,
      user.id,
      body
    );
  }

  @Post(":procurementId/abnormal-termination/rejection")
  @RequireProjectRole("spot_procurement.abnormal_termination.confirm")
  rejectAbnormalTermination(
    @Param("procurementId") procurementId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: RejectAbnormalTerminationDto
  ) {
    return this.applications.rejectAbnormalTermination(
      procurementId,
      user.id,
      body
    );
  }

  @Post(":procurementId/abnormal-termination/withdrawal")
  @RequireProjectRole("spot_procurement.abnormal_termination.request")
  withdrawAbnormalTermination(
    @Param("procurementId") procurementId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: WithdrawAbnormalTerminationDto
  ) {
    return this.applications.withdrawAbnormalTermination(
      procurementId,
      user.id,
      body
    );
  }

  @Post(":procurementId/discrepancy")
  @RequireProjectRole("spot_procurement.discrepancy.create")
  createOrConfirmDiscrepancy(
    @Param("procurementId") procurementId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: CreateProcurementDiscrepancyDto
  ) {
    if (body.operation === "initiate") {
      throw new GoneException({
        statusCode: 410,
        code: "OLD_WRITE_ENTRY_RETIRED",
        message: "该旧办理入口已停止使用，请返回当前业务页面办理"
      });
    }
    return this.settlements.createOrConfirmDiscrepancy(
      procurementId,
      user.id,
      body
    );
  }

  @Post(":procurementId/refund-voucher-file-uploads")
  @RequireProjectRole("spot_procurement.refund.record")
  @UseInterceptors(
    FileInterceptor("file", {
      limits: { fileSize: Number(process.env.FILE_UPLOAD_MAX_BYTES ?? 104_857_600) }
    })
  )
  uploadRefundVoucherFile(
    @Param("procurementId") procurementId: string,
    @UploadedFile() file: DiskOrMemoryUploadedFile | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: UploadAttachmentIdempotencyDto = new UploadAttachmentIdempotencyDto()
  ) {
    return this.uploadPrivateFile(
      () => this.settlements.assertRefundActionAvailable(procurementId, user.id),
      user.id,
      file,
      body.idempotencyKey,
      "退款凭证"
    );
  }

  @Post(":procurementId/refunds")
  @RequireProjectRole("spot_procurement.refund.record")
  recordRefund(
    @Param("procurementId") procurementId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: RecordProcurementRefundDto
  ) {
    return this.settlements.recordRefund(
      procurementId,
      user.id,
      body
    );
  }

  private async uploadPrivateFile(
    preflight: () => Promise<unknown>,
    actorUserId: string,
    file: DiskOrMemoryUploadedFile | undefined,
    idempotencyKey: string | undefined,
    label: string
  ) {
    await preflight();
    if (!file) throw new BadRequestException(`请选择要上传的${label}`);
    if (!this.files) {
      throw new BadRequestException("零星采购文件服务暂不可用，请稍后重试");
    }
    return uploadMultipartPrivateFile(this.files, file, {
      uploadedByUserId: actorUserId,
      ...(idempotencyKey === undefined ? {} : { idempotencyKey })
    });
  }
}
