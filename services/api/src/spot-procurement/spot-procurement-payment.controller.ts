import { RetryDutyNotificationDto } from "../approval/retry-duty-notification.dto";
import { SpotPaymentExecutionNotificationService } from "./spot-payment-execution-notification.service";
import { UploadPrivateFileDto } from "../file/dto/upload-private-file.dto";
import { UploadAttachmentIdempotencyDto } from "../core-flow/dto/ledger-query.dto";
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Optional,
  Param,
  Patch,
  Post,
  Query,
  UploadedFile,
  UseInterceptors
} from "@nestjs/common";
import { AllowSuperAdminCleanup } from "../auth/decorators/allow-super-admin-cleanup.decorator";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequireProjectRole } from "../auth/decorators/require-project-role.decorator";
import { ServiceScopedAuth } from "../auth/decorators/service-scoped-auth.decorator";
import type { AuthenticatedUser } from "../auth/auth.types";
import { FileService } from "../file/file.service";
import { type DiskOrMemoryUploadedFile, FileInterceptor, uploadMultipartPrivateFile } from "../file/uploaded-file";
import { AbandonSpotProcurementPaymentDraftDto } from "./dto/abandon-spot-procurement-payment-draft.dto";
import { RecordSpotProcurementPaymentDto } from "./dto/record-spot-procurement-payment.dto";
import { ReviewSpotProcurementPaymentDto } from "./dto/review-spot-procurement-payment.dto";
import { UpdateSpotProcurementPaymentDraftDto } from "./dto/update-spot-procurement-payment-draft.dto";
import { UpdateSpotPaymentPayerDto } from "./dto/update-spot-payment-payer.dto";
import { WithdrawSpotProcurementPaymentApprovalDto } from "./dto/withdraw-spot-procurement-approval.dto";
import { VoidSpotProcurementDto } from "./dto/void-spot-procurement.dto";
import { VoidRemainingPaymentDto } from "../payment/payment-remaining-void.dto";
import { SpotProcurementInvoiceService } from "./spot-procurement-invoice.service";
import { SpotProcurementPaymentService } from "./spot-procurement-payment.service";
import { SpotProcurementReadService } from "./spot-procurement-read.service";

@Controller("spot-procurement-payments")
export class SpotProcurementPaymentController {
  constructor(
    private readonly payments: SpotProcurementPaymentService,
    private readonly reads: SpotProcurementReadService,
    @Optional() private readonly files?: FileService,
    @Optional() private readonly paymentNotifications?: SpotPaymentExecutionNotificationService,
    @Optional() private readonly invoices?: SpotProcurementInvoiceService
  ) {}

  @Get()
  @ServiceScopedAuth("服务层按登录人可见项目与分项目付款阅读权限过滤零采付款列表")
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Query("projectId") projectId?: string,
    @Query("status") status?: string,
    @Query("keyword") keyword?: string,
    @Query("view") view?: string,
    @Query("sort") sort?: string
  ) {
    return this.reads.listPayments(user.id, {
      projectId,
      status,
      keyword,
      view,
      ...(sort !== undefined ? { sort } : {})
    });
  }

  @Get(":paymentId")
  @ServiceScopedAuth("服务层按登录人可见项目与分项目付款阅读权限校验零采付款详情")
  detail(
    @Param("paymentId") paymentId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.reads.getPayment(paymentId, user.id);
  }

  @Patch(":paymentId/draft")
  @ServiceScopedAuth("服务层按付款经办人、原采购发起人/经办人或项目物资岗校验零采付款草稿编辑权限")
  updateDraft(
    @Param("paymentId") paymentId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: UpdateSpotProcurementPaymentDraftDto
  ) {
    return this.payments.updateDraft(paymentId, user.id, body);
  }

  @Post(":paymentId/draft-file-uploads")
  @ServiceScopedAuth("服务层按付款经办人、原采购发起人/经办人或项目物资岗校验零采付款草稿附件上传权限")
  @UseInterceptors(
    FileInterceptor("file", {
      limits: { fileSize: Number(process.env.FILE_UPLOAD_MAX_BYTES ?? 104_857_600) }
    })
  )
  uploadDraftFile(
    @Param("paymentId") paymentId: string,
    @UploadedFile() file: DiskOrMemoryUploadedFile | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Body() { idempotencyKey }: UploadPrivateFileDto = new UploadPrivateFileDto()
  ) {
    return this.uploadPrivateFile(
      paymentId,
      user.id,
      "edit_draft",
      file,
      idempotencyKey,
      "付款草稿附件"
    );
  }

  @Post(":paymentId/execution-voucher-file-uploads")
  @RequireProjectRole("spot_procurement.payment.execute")
  @UseInterceptors(
    FileInterceptor("file", {
      limits: { fileSize: Number(process.env.FILE_UPLOAD_MAX_BYTES ?? 104_857_600) }
    })
  )
  uploadExecutionVoucherFile(
    @Param("paymentId") paymentId: string,
    @UploadedFile() file: DiskOrMemoryUploadedFile | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body?: UploadAttachmentIdempotencyDto
  ) {
    return this.uploadPrivateFile(
      paymentId,
      user.id,
      "record_execution",
      file,
      body?.idempotencyKey,
      "实际付款凭证"
    );
  }

  @Post(":paymentId/invoice-file-uploads")
  @RequireProjectRole("spot_procurement.invoice.append")
  @UseInterceptors(
    FileInterceptor("file", {
      limits: { fileSize: Number(process.env.FILE_UPLOAD_MAX_BYTES ?? 104_857_600) }
    })
  )
  async uploadInvoiceFile(
    @Param("paymentId") paymentId: string,
    @UploadedFile() file: DiskOrMemoryUploadedFile | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body?: UploadAttachmentIdempotencyDto
  ) {
    if (!this.invoices) {
      throw new BadRequestException("零星采购发票服务暂不可用，请稍后重试");
    }
    await this.invoices.assertCanUploadInvoiceFile(paymentId, user.id);
    if (!file) throw new BadRequestException("请选择要上传的付款发票附件");
    if (!this.files) {
      throw new BadRequestException("零星采购付款文件服务暂不可用，请稍后重试");
    }
    return uploadMultipartPrivateFile(this.files, file, {
      uploadedByUserId: user.id,
      ...(body?.idempotencyKey === undefined ? {} : { idempotencyKey: body.idempotencyKey })
    });
  }

  @Patch(":paymentId/payer")
  @RequireProjectRole("spot_procurement.payment.facts.manage")
  updatePayer(
    @Param("paymentId") paymentId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: UpdateSpotPaymentPayerDto
  ) {
    return this.payments.updatePayer(paymentId, user.id, body);
  }

  @Post(":paymentId/submission")
  @ServiceScopedAuth("服务层按付款经办人、原采购发起人/经办人或项目物资岗校验零采付款提交权限")
  submit(
    @Param("paymentId") paymentId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.payments.submit(paymentId, user.id);
  }

  @Post(":paymentId/abandonment")
  @ServiceScopedAuth("服务层按付款经办人及项目物资岗校验零采付款草稿放弃权限")
  abandonDraft(
    @Param("paymentId") paymentId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: AbandonSpotProcurementPaymentDraftDto
  ) {
    return this.payments.abandonDraft(paymentId, user.id, body);
  }

  @Post(":paymentId/approval")
  @RequireProjectRole("spot_procurement.payment.approve")
  review(
    @Param("paymentId") paymentId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: ReviewSpotProcurementPaymentDto
  ) {
    return this.payments.review(paymentId, user.id, body);
  }

  @Post(":paymentId/approval-withdrawal")
  @ServiceScopedAuth("服务层按付款经办人校验零采付款审批撤回权限")
  withdrawApproval(
    @Param("paymentId") paymentId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body?: WithdrawSpotProcurementPaymentApprovalDto
  ) {
    return this.payments.withdrawApproval(paymentId, user.id, body?.reason);
  }

  @Post(":paymentId/voiding")
  @RequireProjectRole("spot_procurement.void")
  @AllowSuperAdminCleanup()
  voidPayment(
    @Param("paymentId") paymentId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: VoidSpotProcurementDto
  ) {
    return this.payments.voidPayment(
      paymentId,
      user.id,
      body.reason
    );
  }

  @Get(":paymentId/duty-sms")
  @RequireProjectRole("spot_procurement.payment.execute")
  async dutySmsStatus(@Param("paymentId") paymentId:string,@CurrentUser() user:AuthenticatedUser) {
    return {notice:await this.paymentNotifications?.notificationStatus(paymentId,user.id)??null};
  }

  @Post(":paymentId/duty-sms/retry")
  @RequireProjectRole("spot_procurement.payment.execute")
  retryDutySms(@Param("paymentId") paymentId:string,@CurrentUser() user:AuthenticatedUser,@Body() body:RetryDutyNotificationDto) {
    if(!this.paymentNotifications)throw new BadRequestException("短信通知暂不可用");
    return this.paymentNotifications.retry(paymentId,user.id,body.attemptId);
  }

  @Post(":paymentId/executions")
  @RequireProjectRole("spot_procurement.payment.execute")
  recordExecution(
    @Param("paymentId") paymentId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: RecordSpotProcurementPaymentDto
  ) {
    return this.payments.recordExecution(paymentId, user.id, body);
  }

  @Post(":paymentId/void-remaining")
  @ServiceScopedAuth("服务层按出纳、公共现金保管人或财务主管岗位校验零星采购付款作废剩余未付权限")
  voidRemaining(
    @Param("paymentId") paymentId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: VoidRemainingPaymentDto
  ) {
    return this.payments.voidRemaining(paymentId, user.id, body);
  }

  private async uploadPrivateFile(
    paymentId: string,
    actorUserId: string,
    actionKey: string,
    file: DiskOrMemoryUploadedFile | undefined,
    idempotencyKey: string | undefined,
    label: string
  ) {
    await this.reads.assertPaymentActionAvailable(
      paymentId,
      actorUserId,
      actionKey
    );
    if (!file) throw new BadRequestException(`请选择要上传的${label}`);
    if (!this.files) {
      throw new BadRequestException("零星采购付款文件服务暂不可用，请稍后重试");
    }
    return uploadMultipartPrivateFile(this.files, file, {
      uploadedByUserId: actorUserId,
      ...(idempotencyKey === undefined ? {} : { idempotencyKey })
    });
  }
}
