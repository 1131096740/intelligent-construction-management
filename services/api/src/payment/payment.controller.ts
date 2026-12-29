import { RetryDutyNotificationDto } from "../approval/retry-duty-notification.dto";
import { PaymentApprovalNotificationService } from "./payment-approval-notification.service";
import { UploadPrivateFileDto } from "../file/dto/upload-private-file.dto";
import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  InternalServerErrorException,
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
import { IsNotEmpty, IsOptional, IsString } from "class-validator";
import {
  PAYMENT_WORKBENCH_READ_ROLE_KEYS,
  SENSITIVE_LEDGER_READ_ROLE_KEYS
} from "@jiangkong/shared-domain";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { RequireScopedPositions } from "../auth/decorators/require-positions.decorator";
import { RequireProjectRole } from "../auth/decorators/require-project-role.decorator";
import { ServiceScopedAuth } from "../auth/decorators/service-scoped-auth.decorator";
import type { AuthenticatedUser } from "../auth/auth.types";
import { LEDGER_READ_POSITION_KEYS } from "../auth/ledger-read-positions";
import { ledgerExportHeaders } from "../core-flow/business-ledger-export";
import { XLSX_MIME } from "../core-flow/ledger-excel";
import {
  PaymentLedgerExportQueryDto,
  PaymentListQueryDto
} from "../core-flow/dto/ledger-query.dto";
import { toQueryRecord } from "../validation/dto-input-helpers";
import { FileService } from "../file/file.service";
import {
  type DiskOrMemoryUploadedFile,
  FileInterceptor,
  uploadMultipartPrivateFile
} from "../file/uploaded-file";
import { AssignPaymentApprovalDto, DelegatePaymentApprovalDto } from "./dto/assign-payment-approval.dto";
import { AbandonPaymentRequestDto } from "./dto/abandon-payment-request.dto";
import { CreatePaymentRequestDto } from "./dto/create-payment-request.dto";
import { GeneratePaymentPdfArchiveDto } from "./dto/generate-payment-pdf-archive.dto";
import { RecordPaymentPdfArchiveDto } from "./dto/record-payment-pdf-archive.dto";
import { ReviewPaymentApprovalDto } from "./dto/review-payment-approval.dto";
import {
  RevisePaymentRequestDto,
  SavePaymentRequestDraftDto
} from "./dto/revise-payment-request.dto";
import { WithdrawPaymentRemainderDto } from "./dto/withdraw-payment-remainder.dto";
import { WithdrawPaymentApprovalDto } from "./dto/withdraw-payment-approval.dto";
import { VoidRemainingPaymentDto } from "./payment-remaining-void.dto";
import { PaymentReadService } from "./payment-read.service";
import { PaymentRequestService } from "./payment-request.service";
import { PAYMENT_REQUEST_ENTRY_DEFINITION } from "./payment-request-business-entry-definition";
import { PaymentWorkbenchUnifiedService } from "./payment-workbench-unified.service";
import {
  PaymentLedgerCrossCountsQueryDto,
  PaymentWorkbenchUnifiedExportQueryDto,
  PaymentWorkbenchUnifiedQueryDto
} from "./dto/payment-workbench-unified.dto";

export class PaymentCreateCapabilityQueryDto {
  @IsString({ message: "项目参数必须为字符串" })
  @IsNotEmpty({ message: "项目不能为空" })
  projectId!: string;
}

export class ContractPaymentApplicationQueryDto {
  @IsString({ message: "合同版本参数必须为字符串" })
  @IsNotEmpty({ message: "请选择要申请付款的合同版本" })
  contractVersionId!: string;

  @IsOptional()
  @IsString({ message: "付款来源类型必须为字符串" })
  sourceType?: string;
}

export class AffiliateContractApplicationQueryDto {
  @IsString({ message: "项目参数必须为字符串" })
  @IsNotEmpty({ message: "项目不能为空" })
  projectId!: string;

  @IsString({ message: "表外合同参数必须为字符串" })
  @IsNotEmpty({ message: "请选择已确认的表外合同" })
  affiliateContractFactId!: string;
}

@Controller("payments")
export class PaymentController {
  constructor(
    private readonly paymentRead: PaymentReadService,
    private readonly payments: PaymentRequestService,
    private readonly projectVisibility: ProjectVisibilityService,
    @Optional() private readonly files?: FileService,
    @Optional() private readonly approvalNotifications?: PaymentApprovalNotificationService,
    @Optional() private readonly unifiedWorkbench?: PaymentWorkbenchUnifiedService
  ) {}

  @Post()
  @RequireProjectRole("payment.create")
  create(@Body() body: CreatePaymentRequestDto, @CurrentUser() user: AuthenticatedUser) {
    return this.payments.create(body, user.id);
  }

  @Get("create-capability")
  @RequireProjectRole("payment.create")
  createCapability(@Query() query: PaymentCreateCapabilityQueryDto) {
    return {
      projectId: query.projectId,
      availableActions: ["create_payment"],
      businessEntry: { definition: PAYMENT_REQUEST_ENTRY_DEFINITION }
    };
  }

  @Get("contract-application")
  @RequireProjectRole("payment.create")
  contractApplication(
    @Query() query: ContractPaymentApplicationQueryDto,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return query.sourceType === undefined
      ? this.paymentRead.getContractApplication(query.contractVersionId, undefined, undefined, user.id)
      : this.paymentRead.getContractApplication(query.contractVersionId, undefined, query.sourceType, user.id);
  }

  @Get("affiliate-contract-application")
  @RequireProjectRole("payment.create")
  affiliateContractApplication(
    @Query() query: AffiliateContractApplicationQueryDto,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.paymentRead.getAffiliateContractApplication(
      query.projectId,
      query.affiliateContractFactId,
      user.id
    );
  }

  @Get()
  @RequireScopedPositions(...LEDGER_READ_POSITION_KEYS)
  @ServiceScopedAuth("服务层按登录人可见项目与分项目角色严格过滤付款台账与最近付款列表")
  async list(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: PaymentListQueryDto = new PaymentListQueryDto()
  ) {
    const queryRecord = toQueryRecord(query);
    const visibleProjectIds = await this.projectVisibility.visibleProjectIds(user.id);
    const hasLedgerQuery = [
      "view",
      "page",
      "pageSize",
      "projectId",
      "dateFrom",
      "dateTo",
      "status",
      "keyword",
      "sort",
      "columns"
    ].some((key) => queryRecord[key] !== undefined);
    if (hasLedgerQuery) {
      return this.paymentRead.listLedger(queryRecord, visibleProjectIds, user.id);
    }
    const limit = typeof queryRecord.limit === "string" ? queryRecord.limit : undefined;
    return this.paymentRead.listRecent(limit, visibleProjectIds, { actorUserId: user.id });
  }

  /**
   * 付款台账导出：与列表共用读模型和逐行可见性过滤；
   * 导出的行是「全部筛选后的可见记录」，不是当前页。
   */
  @Get("ledger-export")
  @RequireScopedPositions(...LEDGER_READ_POSITION_KEYS)
  @ServiceScopedAuth("服务层按登录人可见项目与分项目角色严格过滤并导出付款台账")
  async exportLedger(
    @CurrentUser() user: AuthenticatedUser,
    @Res({ passthrough: true })
    response: { set: (headers: Record<string, string>) => void },
    @Query() query: PaymentLedgerExportQueryDto = new PaymentLedgerExportQueryDto()
  ) {
    const result = await this.paymentRead.exportLedger(
      await this.projectVisibility.visibleProjectIds(user.id),
      user.id,
      toQueryRecord(query)
    );
    response.set(ledgerExportHeaders(result));
    return new StreamableFile(result.buffer);
  }

  @Get("workbench-unified")
  @RequireScopedPositions(...PAYMENT_WORKBENCH_READ_ROLE_KEYS)
  @ServiceScopedAuth("服务层按敏感台账隔离红线、可见项目、分项目岗位与草稿隐私严格过滤统一付款工作台")
  async workbenchUnified(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query?: PaymentWorkbenchUnifiedQueryDto
  ) {
    if (!this.unifiedWorkbench) {
      throw new InternalServerErrorException("统一付款工作台服务尚未就绪");
    }
    return this.unifiedWorkbench.listUnified(user.id, query ?? {});
  }

  @Get("workbench-unified/export")
  @RequireScopedPositions(...SENSITIVE_LEDGER_READ_ROLE_KEYS)
  @ServiceScopedAuth("服务层按敏感台账岗位、可见项目与当前筛选条件全量导出统一付款工作台")
  async exportWorkbenchUnified(
    @CurrentUser() user: AuthenticatedUser,
    @Res({ passthrough: true })
    response: { set: (headers: Record<string, string>) => void },
    @Query() query?: PaymentWorkbenchUnifiedExportQueryDto
  ) {
    if (!this.unifiedWorkbench) {
      throw new InternalServerErrorException("统一付款工作台服务尚未就绪");
    }
    const result = await this.unifiedWorkbench.exportUnified(user.id, query ?? {});
    response.set({
      "Content-Type": XLSX_MIME,
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(result.fileName)}`,
      "Content-Length": String(result.buffer.length)
    });
    return new StreamableFile(result.buffer);
  }

  @Get("ledger-cross-counts")
  @RequireScopedPositions(...SENSITIVE_LEDGER_READ_ROLE_KEYS)
  @ServiceScopedAuth("服务层按登录人可见项目返回付款工作台办理中与合同付款台账同源对账计数")
  async ledgerCrossCounts(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query?: PaymentLedgerCrossCountsQueryDto
  ) {
    if (!this.unifiedWorkbench) {
      throw new InternalServerErrorException("统一付款工作台服务尚未就绪");
    }
    return this.unifiedWorkbench.getLedgerCrossCounts(user.id, query?.projectId);
  }

  @Get(":paymentId/approval/duty-sms")
  @ServiceScopedAuth("服务层按当前待办审批人或申请人身份校验付款审批短信状态查询权限")
  approvalDutySms(@Param("paymentId") id: string, @CurrentUser() user: AuthenticatedUser) {
    if (!this.approvalNotifications) throw new ServiceUnavailableException("付款审批短信状态暂不可用");
    return this.approvalNotifications.status(id, user.id);
  }

  @Post(":paymentId/approval/duty-sms/retry")
  @ServiceScopedAuth("服务层按当前待办审批人或申请人身份校验付款审批短信重发权限")
  retryApprovalDutySms(@Param("paymentId") id: string, @CurrentUser() user: AuthenticatedUser, @Body() body: RetryDutyNotificationDto) {
    if (!this.approvalNotifications) throw new ServiceUnavailableException("付款审批短信状态暂不可用");
    return this.approvalNotifications.retry(id, user.id, body.attemptId);
  }

  @Post(":paymentId/approval")
  @RequireProjectRole("payment.approve")
  reviewApproval(
    @Param("paymentId") paymentId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: ReviewPaymentApprovalDto
  ) {
    return this.payments.reviewApproval(paymentId, user.id, body);
  }

  @Patch(":paymentId/draft")
  @ServiceScopedAuth("服务层校验原申请人身份及源项目与目标项目 payment.create 权限后允许保存付款申请草稿")
  saveDraft(
    @Param("paymentId") paymentId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: SavePaymentRequestDraftDto
  ) {
    return this.payments.saveDraft(paymentId, user.id, body);
  }

  @Post(":paymentId/revision-submission")
  @ServiceScopedAuth("服务层校验原申请人身份及源项目与目标项目 payment.create 权限后允许修改重提付款申请")
  reviseAndSubmit(
    @Param("paymentId") paymentId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: RevisePaymentRequestDto
  ) {
    return this.payments.reviseAndSubmit(paymentId, user.id, body);
  }

  @Post(":paymentRequestId/remainder-withdrawal")
  @RequireProjectRole("payment.create")
  withdrawRemainder(
    @Param("paymentRequestId") paymentRequestId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: WithdrawPaymentRemainderDto
  ) {
    return this.payments.withdrawRemainder(paymentRequestId, user.id, body);
  }

  @Post(":paymentId/void-remaining")
  @ServiceScopedAuth("服务层按出纳或财务主管岗位校验付款申请作废剩余未付权限")
  voidRemaining(
    @Param("paymentId") paymentId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: VoidRemainingPaymentDto
  ) {
    return this.payments.voidRemaining(paymentId, user.id, body);
  }

  @Post(":paymentId/approval-transfer")
  @RequireProjectRole("payment.approve")
  transferApproval(
    @Param("paymentId") paymentId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: AssignPaymentApprovalDto
  ) {
    return this.payments.transferApproval(paymentId, user.id, body);
  }

  @Post(":paymentId/approval-delegation")
  @RequireProjectRole("payment.approve")
  delegateApproval(
    @Param("paymentId") paymentId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: DelegatePaymentApprovalDto
  ) {
    return this.payments.delegateApproval(paymentId, user.id, body);
  }

  @Post(":paymentId/approval-withdrawal")
  @ServiceScopedAuth("服务层校验付款申请经办人身份后允许撤回审批")
  withdrawApproval(
    @Param("paymentId") paymentId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body?: WithdrawPaymentApprovalDto
  ) {
    return this.payments.withdrawApproval(
      paymentId,
      user.id,
      body?.expectedApprovalInstanceId,
      body?.reason
    );
  }

  @Post(":paymentId/abandonment")
  @ServiceScopedAuth("服务层校验退回付款申请经办人/管理员清理身份后允许放弃")
  abandonRequest(
    @Param("paymentId") paymentId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: AbandonPaymentRequestDto
  ) {
    return this.payments.abandonReturnedRequest(paymentId, user.id, body);
  }

  @Post(":paymentId/pdf-archive")
  @RequireProjectRole("payment.pdf_archive")
  recordPdfArchive(
    @Param("paymentId") paymentId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: RecordPaymentPdfArchiveDto
  ) {
    return this.payments.recordPdfArchive(paymentId, user.id, body);
  }

  @Post(":paymentId/pdf-generation")
  @RequireProjectRole("payment.pdf_archive")
  generatePdfArchive(
    @Param("paymentId") paymentId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: GeneratePaymentPdfArchiveDto
  ) {
    return this.payments.generatePdfArchive(paymentId, user.id, body);
  }

  @Post(":paymentId/pdf-archive-file-uploads")
  @RequireProjectRole("payment.pdf_archive")
  @UseInterceptors(
    FileInterceptor("file", {
      limits: {
        fileSize: Number(process.env.FILE_UPLOAD_MAX_BYTES ?? 104_857_600)
      }
    })
  )
  async uploadPdfArchivePrivateFile(
    @Param("paymentId") paymentId: string,
    @UploadedFile() file: DiskOrMemoryUploadedFile | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Body() { idempotencyKey }: UploadPrivateFileDto = new UploadPrivateFileDto()
  ) {
    const detail = await this.paymentRead.getDetail(
      paymentId,
      await this.projectVisibility.visibleProjectIds(user.id),
      user.id
    );
    const operationAllowed = detail.availableActionKeys.includes("archive_pdf");
    if (!operationAllowed) {
      throw new ForbiddenException("当前付款状态或操作权限不允许上传财务入账凭证");
    }
    if (!file) throw new BadRequestException("请选择要上传的付款入账凭证文件");
    if (!this.files) {
      throw new BadRequestException("付款文件服务暂不可用，请稍后重试");
    }
    return uploadMultipartPrivateFile(this.files, file, {
      uploadedByUserId: user.id,
      ...(idempotencyKey === undefined ? {} : { idempotencyKey })
    });
  }

  @Get(":paymentRequestId/outbound-loan-offset-options")
  @RequireScopedPositions("finance_staff", "finance_director", "comprehensive_director")
  outboundLoanOffsetOptions(
    @Param("paymentRequestId") paymentRequestId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.payments.outboundLoanOffsetOptions(paymentRequestId, user.id);
  }

  @Get(":paymentId/capability")
  @ServiceScopedAuth("服务层按登录人可见项目、分项目岗位与审批委派状态计算付款操作能力")
  async capability(
    @Param("paymentId") paymentId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    const detail = await this.paymentRead.getDetail(
      paymentId,
      await this.projectVisibility.visibleProjectIds(user.id),
      user.id
    );
    return {
      paymentId: detail.id,
      availableActions: detail.availableActionKeys,
      ...(detail.delegationApprovalContext ? { delegationApprovalContext: detail.delegationApprovalContext } : {})
    };
  }

  @Get(":paymentId")
  @ServiceScopedAuth("服务层按登录人可见项目与分项目阅读岗位过滤付款详情")
  async detail(@Param("paymentId") paymentId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.paymentRead.getDetail(
      paymentId,
      await this.projectVisibility.visibleProjectIds(user.id),
      user.id
    );
  }
}
