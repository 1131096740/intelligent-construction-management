import { RetryDutyNotificationDto } from "../approval/retry-duty-notification.dto";
import { UploadPrivateFileDto } from "../file/dto/upload-private-file.dto";
import { type DiskOrMemoryUploadedFile, FileInterceptor, normalizeUploadedOriginalName } from "../file/uploaded-file";
import { AttachRegisteredPaymentVoucherDto } from "./dto/attach-registered-payment-voucher.dto";
import { PaymentRequestService } from "./payment-request.service";
import { RecordRegisteredPaymentExecutionDto, RegisteredPaymentRecoveryProofDto } from "./dto/record-registered-payment-execution.dto";
import { BadRequestException, Body, Controller, Get, Headers, Param, ParseUUIDPipe, Post, Query, UploadedFile, UseInterceptors } from "@nestjs/common";
import type { AuthenticatedUser } from "../auth/auth.types";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { ServiceScopedAuth } from "../auth/decorators/service-scoped-auth.decorator";
import { RegisteredPaymentExecutionService } from "./registered-payment-execution.service";
import { RegisteredPaymentNotificationService } from "./registered-payment-notification.service";

@Controller("payment-executions")
@ServiceScopedAuth("服务层按当前登录人全局资金执行岗位及待办执行身份校验统一实付登记与凭证")
export class RegisteredPaymentExecutionController {
  constructor(private readonly executions: RegisteredPaymentExecutionService, private readonly payments: PaymentRequestService, private readonly notifications: RegisteredPaymentNotificationService) {}

  @Get("notifications")
  currentNotifications(@CurrentUser() actor: AuthenticatedUser) {
    return this.notifications.forCurrentActor(actor.id);
  }

  @Get(":paymentId/duty-sms")
  async dutySmsStatus(@CurrentUser() actor: AuthenticatedUser,@Param("paymentId") paymentId:string) {
    return {notice:await this.notifications.notificationStatus(paymentId,actor.id)};
  }

  @Post(":paymentId/duty-sms/retry")
  retryDutySms(@CurrentUser() actor: AuthenticatedUser,@Param("paymentId") paymentId:string,@Body() input:RetryDutyNotificationDto) {
    return this.notifications.retry(paymentId,actor.id,input.attemptId);
  }

  @Post(":executionId/voucher-file-uploads")
  @UseInterceptors(FileInterceptor("file",{limits:{fileSize:Number(process.env.FILE_UPLOAD_MAX_BYTES ?? 104_857_600)}}))
  uploadVoucher(@CurrentUser() actor: AuthenticatedUser, @Param("executionId") executionId: string, @UploadedFile() file: DiskOrMemoryUploadedFile | undefined, @Body() body: UploadPrivateFileDto = new UploadPrivateFileDto()) {
    if (!file) throw new BadRequestException("请选择需要后补的付款凭证文件");
    return this.payments.uploadRegisteredVoucherFile(executionId,actor.id,{
      originalName:normalizeUploadedOriginalName(file.originalname),mimeType:file.mimetype,sizeBytes:file.size,
      ...(file.path ? {tempFilePath:file.path} : {buffer:file.buffer ?? Buffer.alloc(0)}),
      ...(body.idempotencyKey === undefined ? {} : {idempotencyKey:body.idempotencyKey})
    });
  }

  @Get(":executionId/voucher-ticket")
  voucherTicket(
    @CurrentUser() actor: AuthenticatedUser,
    @Param("executionId") executionId: string,
    @Query("accessMode") accessMode?: string
  ) {
    if (accessMode !== undefined && accessMode !== "download" && accessMode !== "preview") {
      throw new BadRequestException("文件访问方式不正确");
    }
    return this.payments.registeredVoucherTicket(executionId, actor.id, accessMode);
  }

  @Post(":executionId/voucher")
  attachVoucher(@CurrentUser() actor: AuthenticatedUser, @Param("executionId") executionId: string, @Body() input: AttachRegisteredPaymentVoucherDto) {
    return this.payments.attachRegisteredVoucher(executionId, actor.id, input.fileId);
  }

  @Get(":paymentId/registration-options")
  registrationOptions(@CurrentUser() actor: AuthenticatedUser, @Param("paymentId") paymentId: string,
    @Headers("x-registered-project-advance") includeProjectAdvance?: string) {
    return this.payments.registeredExecutionOptions(paymentId,actor.id,includeProjectAdvance === "1");
  }

  @Get(":paymentId/existing-source/:type/:id")
  existingSource(@CurrentUser() actor: AuthenticatedUser, @Param("paymentId") paymentId: string, @Param("type") type: string, @Param("id", new ParseUUIDPipe({version:"4"})) id: string) {
    return this.executions.existingSource(actor.id,paymentId,type,id);
  }

  @Post(":paymentId/registrations")
  record(@CurrentUser() actor: AuthenticatedUser, @Param("paymentId") paymentId: string, @Body() input: RecordRegisteredPaymentExecutionDto) {
    return this.payments.recordRegisteredExecution(paymentId, actor.id, input);
  }

  @Post(":paymentId/recovery-proof")
  recoveryProof(@CurrentUser() actor: AuthenticatedUser, @Param("paymentId") paymentId: string, @Body() input: RegisteredPaymentRecoveryProofDto) {
    return this.executions.recoveryProof(actor.id,paymentId,input);
  }

  @Get("recorded-items")
  recordedItems(@CurrentUser() actor: AuthenticatedUser, @Query("paymentId") paymentId?: string) {
    return this.executions.recordedItems(actor.id,paymentId);
  }

  @Get("results/:idempotencyKey")
  result(@CurrentUser() actor: AuthenticatedUser, @Param("idempotencyKey", new ParseUUIDPipe({ version: "4" })) key: string) {
    return this.executions.result(actor.id, key);
  }

  @Get("work-items")
  workItems(@CurrentUser() actor: AuthenticatedUser) {
    return this.executions.workItems(actor.id);
  }
}
