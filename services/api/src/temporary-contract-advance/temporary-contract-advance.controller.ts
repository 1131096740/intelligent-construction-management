import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Optional,
  Param,
  Patch,
  Post,
  Query,
  UploadedFile,
  UseInterceptors
} from "@nestjs/common";
import { canPerform } from "@jiangkong/shared-domain";
import type { AuthenticatedUser } from "../auth/auth.types";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { ServiceScopedAuth } from "../auth/decorators/service-scoped-auth.decorator";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { UploadPrivateFileDto } from "../file/dto/upload-private-file.dto";
import { UploadTemporaryContractAdvanceAttachmentDto } from "./dto/upload-temporary-contract-advance-attachment.dto";
import { FileService } from "../file/file.service";
import {
  type DiskOrMemoryUploadedFile,
  FileInterceptor,
  uploadMultipartPrivateFile
} from "../file/uploaded-file";
import {
  AbandonTemporaryContractAdvanceDto,
  AbandonTemporaryContractAdvanceExpenseConversionDto,
  BindTemporaryContractAdvanceContractDto,
  CreateTemporaryContractAdvanceDto,
  RecordTemporaryContractAdvanceExecutionDto,
  RecordTemporaryContractAdvanceRefundDto,
  RequestTemporaryContractAdvanceExpenseConversionDto,
  ResubmitTemporaryContractAdvanceExpenseConversionDto,
  ReviewTemporaryContractAdvanceApprovalDto,
  ReviewTemporaryContractAdvanceExpenseConversionDto,
  ReviseTemporaryContractAdvanceDto,
  SaveTemporaryContractAdvanceDraftDto,
  UpdateTemporaryContractAdvanceExpenseConversionDraftDto,
  WithdrawTemporaryContractAdvanceApprovalDto,
  WithdrawTemporaryContractAdvanceExpenseConversionDto
} from "./dto/temporary-contract-advance.dto";
import { TemporaryContractAdvanceService } from "./temporary-contract-advance.service";
import { VoidRemainingPaymentDto } from "../payment/payment-remaining-void.dto";

@Controller("temporary-contract-advances")
@ServiceScopedAuth("服务层按登录人项目可见范围、有效角色与经办审批身份校验待补合同暂付款全流程")
export class TemporaryContractAdvanceController {
  constructor(
    private readonly advances: TemporaryContractAdvanceService,
    private readonly projectVisibility: ProjectVisibilityService,
    @Optional() private readonly files?: FileService
  ) {}

  @Get("create-options")
  createOptions(@CurrentUser() user: AuthenticatedUser) {
    return this.advances.createOptions(user.id);
  }

  @Get()
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Query("view") view?: string,
    @Query("projectId") projectId?: string,
    @Query("keyword") keyword?: string,
    @Query("limit") limit?: string,
    @Query("sort") sort?: string
  ) {
    return this.advances.list(user.id, {
      view,
      projectId,
      keyword,
      limit,
      ...(sort !== undefined ? { sort } : {})
    });
  }

  @Post("attachment-uploads")
  @UseInterceptors(
    FileInterceptor("file", {
      limits: {
        fileSize: Number(process.env.FILE_UPLOAD_MAX_BYTES ?? 104_857_600)
      }
    })
  )
  async uploadAttachment(
    @UploadedFile() file: DiskOrMemoryUploadedFile | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: UploadTemporaryContractAdvanceAttachmentDto
  ) {
    const projectId = body?.projectId?.trim();
    if (!projectId) {
      throw new BadRequestException("请先选择所属项目后再上传急付依据附件");
    }
    const roles = await this.projectVisibility.effectiveRoleKeys(user.id, projectId);
    if (!canPerform("temporary_contract_advance.create", roles)) {
      throw new ForbiddenException("当前账号无权在本项目上传待补合同暂付款附件");
    }
    if (!file) {
      throw new BadRequestException("请选择要上传的急付依据附件");
    }
    if (!this.files) {
      throw new BadRequestException("文件服务暂不可用，请稍后重试");
    }
    return uploadMultipartPrivateFile(this.files, file, {
      uploadedByUserId: user.id,
      ...(body.idempotencyKey === undefined ? {} : { idempotencyKey: body.idempotencyKey })
    });
  }

  @Post()
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: CreateTemporaryContractAdvanceDto
  ) {
    return this.advances.create(user.id, body);
  }

  @Get(":advanceId")
  detail(@Param("advanceId") advanceId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.advances.detail(advanceId, user.id);
  }

  @Patch(":advanceId/draft")
  saveDraft(
    @Param("advanceId") advanceId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: SaveTemporaryContractAdvanceDraftDto
  ) {
    return this.advances.saveDraft(advanceId, user.id, body);
  }

  @Post(":advanceId/revision-submission")
  reviseAndSubmit(
    @Param("advanceId") advanceId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: ReviseTemporaryContractAdvanceDto
  ) {
    return this.advances.reviseAndSubmit(advanceId, user.id, body);
  }

  @Post(":advanceId/abandonment")
  abandon(
    @Param("advanceId") advanceId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: AbandonTemporaryContractAdvanceDto
  ) {
    return this.advances.abandon(advanceId, user.id, body);
  }

  @Post(":advanceId/approval-withdrawal")
  withdrawApproval(
    @Param("advanceId") advanceId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body?: WithdrawTemporaryContractAdvanceApprovalDto
  ) {
    return this.advances.withdrawApproval(
      advanceId,
      user.id,
      body?.expectedApprovalInstanceId,
      body?.reason
    );
  }

  @Post(":advanceId/approval")
  reviewApproval(
    @Param("advanceId") advanceId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: ReviewTemporaryContractAdvanceApprovalDto
  ) {
    return this.advances.reviewApproval(advanceId, user.id, body);
  }

  @Post(":advanceId/voucher-uploads")
  @UseInterceptors(
    FileInterceptor("file", {
      limits: {
        fileSize: Number(process.env.FILE_UPLOAD_MAX_BYTES ?? 104_857_600)
      }
    })
  )
  async uploadVoucher(
    @Param("advanceId") advanceId: string,
    @UploadedFile() file: DiskOrMemoryUploadedFile | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: UploadPrivateFileDto = new UploadPrivateFileDto()
  ) {
    const detail = await this.advances.detail(advanceId, user.id);
    if (!detail.capabilities.canExecute && !detail.capabilities.canRefund) {
      throw new ForbiddenException("当前账号或单据状态不允许上传实付或退款凭证");
    }
    if (!file) {
      throw new BadRequestException("请选择银行打款或退款凭证文件");
    }
    if (!this.files) {
      throw new BadRequestException("文件服务暂不可用，请稍后重试");
    }
    return uploadMultipartPrivateFile(this.files, file, {
      uploadedByUserId: user.id,
      ...(body.idempotencyKey === undefined ? {} : { idempotencyKey: body.idempotencyKey })
    });
  }

  @Post(":advanceId/executions")
  recordExecution(
    @Param("advanceId") advanceId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: RecordTemporaryContractAdvanceExecutionDto
  ) {
    return this.advances.recordExecution(advanceId, user.id, body);
  }

  @Post(":advanceId/void-remaining")
  voidRemaining(
    @Param("advanceId") advanceId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: VoidRemainingPaymentDto
  ) {
    return this.advances.voidRemaining(advanceId, user.id, body);
  }

  @Post(":advanceId/contract-bindings")
  bindToContract(
    @Param("advanceId") advanceId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: BindTemporaryContractAdvanceContractDto
  ) {
    return this.advances.bindToContract(advanceId, user.id, body);
  }

  @Post(":advanceId/refunds")
  recordRefund(
    @Param("advanceId") advanceId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: RecordTemporaryContractAdvanceRefundDto
  ) {
    return this.advances.recordRefund(advanceId, user.id, body);
  }

  @Post(":advanceId/expense-conversions")
  requestExpenseConversion(
    @Param("advanceId") advanceId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: RequestTemporaryContractAdvanceExpenseConversionDto
  ) {
    return this.advances.requestExpenseConversion(advanceId, user.id, body);
  }

  @Post(":advanceId/expense-conversions/:conversionId/approval")
  reviewExpenseConversion(
    @Param("advanceId") advanceId: string,
    @Param("conversionId") conversionId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: ReviewTemporaryContractAdvanceExpenseConversionDto
  ) {
    return this.advances.reviewExpenseConversion(advanceId, conversionId, user.id, body);
  }

  @Post(":advanceId/expense-conversions/:conversionId/withdrawal")
  withdrawExpenseConversion(
    @Param("advanceId") advanceId: string,
    @Param("conversionId") conversionId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body?: WithdrawTemporaryContractAdvanceExpenseConversionDto
  ) {
    return this.advances.withdrawExpenseConversion(advanceId, conversionId, user.id, body);
  }

  @Patch(":advanceId/expense-conversions/:conversionId/draft")
  updateExpenseConversionDraft(
    @Param("advanceId") advanceId: string,
    @Param("conversionId") conversionId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: UpdateTemporaryContractAdvanceExpenseConversionDraftDto
  ) {
    return this.advances.updateExpenseConversionDraft(advanceId, conversionId, user.id, body);
  }

  @Post(":advanceId/expense-conversions/:conversionId/resubmission")
  resubmitExpenseConversion(
    @Param("advanceId") advanceId: string,
    @Param("conversionId") conversionId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body?: ResubmitTemporaryContractAdvanceExpenseConversionDto
  ) {
    return this.advances.resubmitExpenseConversion(advanceId, conversionId, user.id, body);
  }

  @Post(":advanceId/expense-conversions/:conversionId/abandonment")
  abandonExpenseConversion(
    @Param("advanceId") advanceId: string,
    @Param("conversionId") conversionId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body?: AbandonTemporaryContractAdvanceExpenseConversionDto
  ) {
    return this.advances.abandonExpenseConversion(advanceId, conversionId, user.id, body);
  }
}
