import { SpotProcurementReceiptReviewNotificationService } from "./spot-procurement-receipt-review-notification.service";
import { UploadPrivateFileDto } from "../file/dto/upload-private-file.dto";
import { UploadAttachmentIdempotencyDto } from "../core-flow/dto/ledger-query.dto";
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Optional,
  Param,
  Post,
  UploadedFile,
  UseInterceptors
} from "@nestjs/common";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequireProjectRole } from "../auth/decorators/require-project-role.decorator";
import { ServiceScopedAuth } from "../auth/decorators/service-scoped-auth.decorator";
import type { AuthenticatedUser } from "../auth/auth.types";
import { FileService } from "../file/file.service";
import { type DiskOrMemoryUploadedFile, FileInterceptor, uploadMultipartPrivateFile } from "../file/uploaded-file";
import { SpotProcurementReceiptService } from "./spot-procurement-receipt.service";

@Controller("spot-procurements")
export class SpotProcurementReceiptController {
  constructor(
    private readonly receipts: SpotProcurementReceiptService,
    @Optional() private readonly files?: FileService,
    @Optional() private readonly reviewNotifications?: SpotProcurementReceiptReviewNotificationService
  ) {}

  @Get(":procurementId/receipt")
  @ServiceScopedAuth("服务层按登录人可见项目与收货阅读权限校验零采收货详情")
  detail(
    @Param("procurementId") procurementId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.receipts.getReceipt(procurementId, user.id);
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
    @Body() body?: UploadAttachmentIdempotencyDto
  ) {
    return this.uploadPrivateFile(
      procurementId,
      user.id,
      "record_refund",
      file,
      body?.idempotencyKey,
      "退款凭证"
    );
  }

  @Post(":procurementId/invoice-file-uploads")
  @RequireProjectRole("spot_procurement.invoice.append")
  @UseInterceptors(
    FileInterceptor("file", {
      limits: { fileSize: Number(process.env.FILE_UPLOAD_MAX_BYTES ?? 104_857_600) }
    })
  )
  uploadInvoiceFile(
    @Param("procurementId") procurementId: string,
    @UploadedFile() file: DiskOrMemoryUploadedFile | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Body() { idempotencyKey }: UploadPrivateFileDto = new UploadPrivateFileDto()
  ) {
    return this.uploadPrivateFile(
      procurementId,
      user.id,
      "append_invoice",
      file,
      idempotencyKey,
      "采购发票"
    );
  }

  @Get(":procurementId/receipt/duty-sms")
  @RequireProjectRole("spot_procurement.receipt.review")
  async dutySmsStatus(@Param("procurementId") procurementId: string, @CurrentUser() user: AuthenticatedUser) {
    return { notice: await this.reviewNotifications?.notificationStatus(procurementId, user.id) ?? null };
  }

  @Post(":procurementId/receipt/pdf-refresh")
  @RequireProjectRole("spot_procurement.receipt.review")
  retryFormalPdf(
    @Param("procurementId") procurementId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.receipts.retryFormalPdf(
      procurementId,
      user.id
    );
  }

  private async uploadPrivateFile(
    procurementId: string,
    actorUserId: string,
    actionKey: string,
    file: DiskOrMemoryUploadedFile | undefined,
    idempotencyKey: string | undefined,
    label: string
  ) {
    await this.receipts.assertActionAvailable(
      procurementId,
      actorUserId,
      actionKey
    );
    if (!file) throw new BadRequestException(`请选择要上传的${label}`);
    if (!this.files) {
      throw new BadRequestException("零星采购收货文件服务暂不可用，请稍后重试");
    }
    return uploadMultipartPrivateFile(this.files, file, {
      uploadedByUserId: actorUserId,
      ...(idempotencyKey === undefined ? {} : { idempotencyKey })
    });
  }
}
