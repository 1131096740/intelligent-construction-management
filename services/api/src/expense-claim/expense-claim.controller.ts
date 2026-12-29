import { ExpenseClaimFundingNotificationService } from "./expense-claim-funding-notification.service";
import { RetryDutyNotificationDto } from "../approval/retry-duty-notification.dto";
import { DeleteExpenseClaimDraftDto } from "./dto/delete-expense-claim-draft.dto";
import { AbandonExpenseClaimDto } from "./dto/abandon-expense-claim.dto";
import { BadRequestException, Body, Controller, Get, Optional, Param, ParseIntPipe, Patch, Post, Query, Res, ServiceUnavailableException, StreamableFile, UploadedFile, UseInterceptors } from "@nestjs/common";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequireProjectRole } from "../auth/decorators/require-project-role.decorator";
import { RequireScopedPositions } from "../auth/decorators/require-positions.decorator";
import { ServiceScopedAuth } from "../auth/decorators/service-scoped-auth.decorator";
import type { AuthenticatedUser } from "../auth/auth.types";
import { FileService } from "../file/file.service";
import { type DiskOrMemoryUploadedFile, FileInterceptor, uploadMultipartPrivateFile } from "../file/uploaded-file";
import { CreateExpenseClaimDto } from "./dto/create-expense-claim.dto";
import { ReviewExpenseClaimDto } from "./dto/review-expense-claim.dto";
import { EditReturnedExpenseClaimDto, WithdrawExpenseClaimDto } from "./dto/returned-expense-claim.dto";
import { AttachExpenseClaimAttachmentDto, RemoveExpenseClaimAttachmentDto } from "./dto/manage-expense-claim-attachment.dto";
import { AdjustExpenseClaimPaymentSubjectDto } from "./dto/adjust-expense-claim-payment-subject.dto";
import { AdjustLoanFundingChannelDto } from "./dto/adjust-loan-funding-channel.dto";
import {
  RecordExpenseClaimPaymentDto,
  ReverseEmployeeLoanRepaymentDto,
  ReverseExpenseClaimPaymentExecutionDto
} from "./dto/record-expense-claim-payment.dto";
import {
  PreviewExpenseClaimPaymentBatchDto,
  RecordExpenseClaimPaymentBatchDto
} from "./dto/record-expense-claim-payment-batch.dto";
import { RecordLoanDisbursementDto } from "./dto/record-loan-disbursement.dto";
import { RecordEmployeeLoanRepaymentDto } from "./dto/record-employee-loan-repayment.dto";
import { ledgerExportHeaders } from "../core-flow/business-ledger-export";
import {
  ExpenseClaimLedgerExportQueryDto,
  ExpenseClaimLedgerQueryDto,
  UploadAttachmentIdempotencyDto
} from "../core-flow/dto/ledger-query.dto";
import { toQueryRecord } from "../validation/dto-input-helpers";
import { UploadExpenseClaimBatchVoucherDto } from "./dto/upload-expense-claim-batch-voucher.dto";
import { ExpenseClaimPaymentBatchService } from "./expense-claim-payment-batch.service";
import { ExpenseClaimService } from "./expense-claim.service";
import { VoidRemainingPaymentDto } from "../payment/payment-remaining-void.dto";

const approvalDutyIndexPipe = new ParseIntPipe({
  optional: true,
  exceptionFactory: () => new BadRequestException("审批职责编号无效，请刷新")
});

@Controller("expense-claims")
export class ExpenseClaimController {
  constructor(
    private readonly claims: ExpenseClaimService,
    @Optional() private readonly files?: FileService,
    @Optional() private readonly dutyNotifications?: ExpenseClaimFundingNotificationService,
    @Optional() private readonly paymentBatches?: ExpenseClaimPaymentBatchService
  ) {}

  // All active accounts may apply for themselves. JwtAuthGuard checks account state;
  // the expense domain checks project membership, proxy authority and draft ownership.
  @Post()
  @ServiceScopedAuth("服务层校验登录人有效状态、代办授权与项目归属权限后允许创建费用申请")
  create(@CurrentUser() user: AuthenticatedUser, @Body() body: CreateExpenseClaimDto) {
    return this.claims.create(user.id, body);
  }

  @Get()
  @ServiceScopedAuth("服务层按本人申请、经办及审批参与范围过滤我的费用申请列表")
  list(@CurrentUser() user: AuthenticatedUser, @Query("view") view?: string) {
    return this.claims.listMine(user.id, view);
  }

  /**
   * 费用与报销台账：财务/综合/公司领导/项目经理按项目可见范围跨项目查账，
   * 普通员工仍只见本人、经办及参与审批的记录。列表与导出同读模型。
   */
  @Get("ledger")
  @ServiceScopedAuth("服务层按登录人项目可见范围、全局/项目岗位及申请人身份严格过滤费用台账")
  ledger(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ExpenseClaimLedgerQueryDto = new ExpenseClaimLedgerQueryDto()
  ) {
    return this.claims.listLedger(user.id, toQueryRecord(query));
  }

  @Get("ledger-export")
  @ServiceScopedAuth("服务层与台账同口径按登录人可见范围与岗位权限过滤并导出费用台账")
  async exportLedger(
    @CurrentUser() user: AuthenticatedUser,
    @Res({ passthrough: true })
    response: { set: (headers: Record<string, string>) => void },
    @Query() query: ExpenseClaimLedgerExportQueryDto = new ExpenseClaimLedgerExportQueryDto()
  ) {
    const result = await this.claims.exportLedger(user.id, toQueryRecord(query));
    response.set(ledgerExportHeaders(result));
    return new StreamableFile(result.buffer);
  }

  @Get("create-options")
  @ServiceScopedAuth("服务层按登录人在各项目及公司级费用发起权限返回可选项")
  createOptions(@CurrentUser() user: AuthenticatedUser) {
    return this.claims.createOptions(user.id);
  }

  @Get("expense-categories")
  @ServiceScopedAuth("已登录用户读取启用中的费用类别字典选项")
  expenseCategories(@CurrentUser() user: AuthenticatedUser, @Query("companyEntityId") companyEntityId?: string) {
    return this.claims.expenseCategories(user.id, companyEntityId);
  }

  @Get("selectable-procurements")
  @ServiceScopedAuth("服务层按登录人经办与项目授权过滤可选采购单据")
  selectableProcurements(
    @CurrentUser() user: AuthenticatedUser,
    @Query("projectId") projectId?: string,
    @Query("excludeClaimId") excludeClaimId?: string,
    @Query("kind") kind?: string,
    @Query("scope") scope?: string
  ) {
    return this.claims.selectableAdvanceProcurements(user.id, {
      projectId,
      excludeClaimId,
      kind,
      scope
    });
  }

  @Post("payment-batches/preview")
  @RequireProjectRole("expense_claim.payment.execute")
  previewPaymentBatch(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: PreviewExpenseClaimPaymentBatchDto
  ) {
    if (!this.paymentBatches) {
      throw new ServiceUnavailableException("合并实付服务暂不可用，请稍后重试");
    }
    return this.paymentBatches.preview(user.id, body);
  }

  @Post("payment-batches/voucher-file-uploads")
  @RequireProjectRole("expense_claim.payment.execute")
  @UseInterceptors(
    FileInterceptor("file", {
      limits: { fileSize: Number(process.env.FILE_UPLOAD_MAX_BYTES ?? 104_857_600) }
    })
  )
  async uploadPaymentBatchVoucherFile(
    @UploadedFile() file: DiskOrMemoryUploadedFile | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: UploadExpenseClaimBatchVoucherDto = new UploadExpenseClaimBatchVoucherDto(),
    @Query("scopeKey") queryScopeKey?: string
  ) {
    if (!this.paymentBatches) {
      throw new ServiceUnavailableException("合并实付服务暂不可用，请稍后重试");
    }
    const scopeKey = body.scopeKey?.trim() || queryScopeKey?.trim() || undefined;
    await this.paymentBatches.assertCanUploadBatchVoucher(user.id, scopeKey);
    if (!file) throw new BadRequestException("请选择要上传的合并实付共同付款凭证");
    if (!this.files) {
      throw new BadRequestException("费用申请文件服务暂不可用，请稍后重试");
    }
    return uploadMultipartPrivateFile(this.files, file, {
      uploadedByUserId: user.id,
      ...(body.idempotencyKey === undefined ? {} : { idempotencyKey: body.idempotencyKey })
    });
  }

  @Post("payment-batches")
  @RequireProjectRole("expense_claim.payment.execute")
  recordPaymentBatch(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: RecordExpenseClaimPaymentBatchDto
  ) {
    if (!this.paymentBatches) {
      throw new ServiceUnavailableException("合并实付服务暂不可用，请稍后重试");
    }
    return this.paymentBatches.recordBatchPayment(user.id, body);
  }

  @Post("draft-attachment-file-uploads")
  @ServiceScopedAuth("服务层校验登录人有效状态后允许上传新建费用草稿附件")
  @UseInterceptors(
    FileInterceptor("file", {
      limits: { fileSize: Number(process.env.FILE_UPLOAD_MAX_BYTES ?? 104_857_600) }
    })
  )
  async uploadPreCreateDraftAttachmentFile(
    @UploadedFile() file: DiskOrMemoryUploadedFile | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: UploadAttachmentIdempotencyDto = new UploadAttachmentIdempotencyDto()
  ) {
    await this.claims.assertCanUploadPreCreateDraftAttachment(user.id);
    if (!file) throw new BadRequestException("请选择要上传的费用草稿附件");
    if (!this.files) {
      throw new BadRequestException("费用申请文件服务暂不可用，请稍后重试");
    }
    return uploadMultipartPrivateFile(this.files, file, {
      uploadedByUserId: user.id,
      ...(body.idempotencyKey === undefined ? {} : { idempotencyKey: body.idempotencyKey })
    });
  }

  @Get(":claimId")
  @ServiceScopedAuth("服务层按申请人、经办人、审批人及全局/项目财务查看岗位校验详情权限")
  detail(@Param("claimId") claimId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.claims.getMine(claimId, user.id);
  }

  @Post(":claimId/draft-deletion")
  @ServiceScopedAuth("服务层校验未提交草稿的申请人/经办人身份后允许删除")
  deleteDraft(@Param("claimId") claimId: string, @CurrentUser() user: AuthenticatedUser, @Body() body: DeleteExpenseClaimDraftDto) {
    return this.claims.deleteUnsubmittedDraft(claimId, user.id, body.expectedUpdatedAt);
  }

  @Post(":claimId/abandonment")
  @ServiceScopedAuth("服务层校验退回草稿的申请人/经办人/管理员清理权限后允许放弃")
  abandonReturnedClaim(
    @Param("claimId") claimId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: AbandonExpenseClaimDto
  ) {
    return this.claims.abandonReturnedClaim(claimId, user.id, body);
  }

  @Get(":claimId/capability")
  @ServiceScopedAuth("服务层按当前登录人在该费用单上的岗位与状态计算可用操作能力")
  actionCapability(
    @Param("claimId") claimId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Query("scopeKey") scopeKey?: string
  ) {
    return scopeKey === "public_cash"
      ? this.claims.getActionCapability(claimId, user.id, "public_cash")
      : this.claims.getActionCapability(claimId, user.id);
  }

  @Get(":claimId/repayments/:repaymentId/capability")
  @ServiceScopedAuth("服务层按当前登录人还款冲正岗位与单据状态计算操作能力")
  repaymentActionCapability(
    @Param("claimId") claimId: string,
    @Param("repaymentId") repaymentId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.claims.getRepaymentActionCapability(
      claimId,
      repaymentId,
      user.id
    );
  }

  @Post(":claimId/draft-attachment-file-uploads")
  @ServiceScopedAuth("服务层校验申请人/经办人对草稿上传附件的资格")
  @UseInterceptors(
    FileInterceptor("file", {
      limits: { fileSize: Number(process.env.FILE_UPLOAD_MAX_BYTES ?? 104_857_600) }
    })
  )
  uploadDraftAttachmentFile(
    @Param("claimId") claimId: string,
    @UploadedFile() file: DiskOrMemoryUploadedFile | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: UploadAttachmentIdempotencyDto = new UploadAttachmentIdempotencyDto()
  ) {
    return this.uploadPrivateFile(
      claimId,
      user.id,
      "attach_expense_claim_attachment",
      file,
      body.idempotencyKey,
      "费用草稿附件"
    );
  }

  @Post(":claimId/append-attachment-file-uploads")
  @RequireProjectRole("expense_claim.attachment.append")
  @UseInterceptors(
    FileInterceptor("file", {
      limits: { fileSize: Number(process.env.FILE_UPLOAD_MAX_BYTES ?? 104_857_600) }
    })
  )
  uploadAppendAttachmentFile(
    @Param("claimId") claimId: string,
    @UploadedFile() file: DiskOrMemoryUploadedFile | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: UploadAttachmentIdempotencyDto = new UploadAttachmentIdempotencyDto()
  ) {
    return this.uploadPrivateFile(
      claimId,
      user.id,
      "append_expense_claim_attachment",
      file,
      body.idempotencyKey,
      "费用追加资料"
    );
  }

  @Post(":claimId/payment-voucher-file-uploads")
  @RequireProjectRole("expense_claim.payment.execute")
  @UseInterceptors(
    FileInterceptor("file", {
      limits: { fileSize: Number(process.env.FILE_UPLOAD_MAX_BYTES ?? 104_857_600) }
    })
  )
  uploadPaymentVoucherFile(
    @Param("claimId") claimId: string,
    @UploadedFile() file: DiskOrMemoryUploadedFile | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: UploadAttachmentIdempotencyDto = new UploadAttachmentIdempotencyDto(),
    @Query("scopeKey") scopeKey?: string
  ) {
    return this.uploadPrivateFile(
      claimId,
      user.id,
      scopeKey === "public_cash" ? "record_expense_claim_public_cash_payment" : "record_expense_claim_payment",
      file,
      body.idempotencyKey,
      "费用付款凭证",
      scopeKey === "public_cash" ? "public_cash" : undefined
    );
  }

  @Post(":claimId/disbursement-voucher-file-uploads")
  @RequireProjectRole("expense_claim.disburse")
  @UseInterceptors(
    FileInterceptor("file", {
      limits: { fileSize: Number(process.env.FILE_UPLOAD_MAX_BYTES ?? 104_857_600) }
    })
  )
  uploadDisbursementVoucherFile(
    @Param("claimId") claimId: string,
    @UploadedFile() file: DiskOrMemoryUploadedFile | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: UploadAttachmentIdempotencyDto = new UploadAttachmentIdempotencyDto(),
    @Query("scopeKey") scopeKey?: string
  ) {
    return this.uploadPrivateFile(
      claimId,
      user.id,
      scopeKey === "public_cash" ? "record_expense_claim_loan_public_cash_disbursement" : "record_expense_claim_loan_disbursement",
      file,
      body.idempotencyKey,
      "暂支放款凭证",
      scopeKey === "public_cash" ? "public_cash" : undefined
    );
  }

  @Post(":claimId/repayment-voucher-file-uploads")
  @RequireProjectRole("expense_claim.repayment.record")
  @UseInterceptors(
    FileInterceptor("file", {
      limits: { fileSize: Number(process.env.FILE_UPLOAD_MAX_BYTES ?? 104_857_600) }
    })
  )
  uploadRepaymentVoucherFile(
    @Param("claimId") claimId: string,
    @UploadedFile() file: DiskOrMemoryUploadedFile | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: UploadAttachmentIdempotencyDto = new UploadAttachmentIdempotencyDto(),
    @Query("scopeKey") scopeKey?: string
  ) {
    return this.uploadPrivateFile(
      claimId,
      user.id,
      scopeKey === "public_cash" ? "record_expense_claim_loan_public_cash_repayment" : "record_expense_claim_loan_repayment",
      file,
      body.idempotencyKey,
      "余款退回收款凭据",
      scopeKey === "public_cash" ? "public_cash" : undefined
    );
  }

  @Post(":claimId/loan-funding-channel")
  @RequireScopedPositions("finance_director", "comprehensive_director")
  adjustLoanFundingChannel(
    @Param("claimId") claimId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: AdjustLoanFundingChannelDto
  ) {
    return this.claims.adjustLoanFundingChannel(claimId, user.id, body);
  }

  @Post(":claimId/payment-subject")
  @RequireScopedPositions("finance_staff", "finance_director", "comprehensive_director")
  adjustPaymentSubject(
    @Param("claimId") claimId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: AdjustExpenseClaimPaymentSubjectDto
  ) {
    return this.claims.adjustPaymentSubject(claimId, user.id, body);
  }

  @Post(":claimId/submission")
  @ServiceScopedAuth("服务层校验申请人/经办人身份后允许提交费用审批")
  submit(@Param("claimId") claimId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.claims.submit(claimId, user.id);
  }

  @Post(":claimId/withdrawal")
  @ServiceScopedAuth("服务层校验原经办提交人或实际报销人/借款人身份后允许撤回费用审批")
  withdraw(
    @Param("claimId") claimId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: WithdrawExpenseClaimDto
  ) {
    return this.claims.withdrawApproval(claimId, user.id, body.approvalInstanceId, body.reason);
  }

  @Patch(":claimId/draft")
  @ServiceScopedAuth("服务层校验退回草稿的申请人/经办人身份后允许修改")
  editReturnedDraft(
    @Param("claimId") claimId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: EditReturnedExpenseClaimDto
  ) {
    return this.claims.editReturnedDraft(claimId, user.id, body);
  }

  @Post(":claimId/approval")
  @RequireProjectRole("expense_claim.approve")
  review(
    @Param("claimId") claimId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: ReviewExpenseClaimDto
  ) {
    return this.claims.review(claimId, user.id, body);
  }

  @Post(":claimId/attachments")
  @ServiceScopedAuth("服务层校验申请人/经办人身份后允许绑定草稿附件")
  attach(
    @Param("claimId") claimId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: AttachExpenseClaimAttachmentDto
  ) {
    return this.claims.attachAttachment(claimId, user.id, body);
  }

  @Post(":claimId/attachments/append")
  @RequireProjectRole("expense_claim.attachment.append")
  appendAttachment(
    @Param("claimId") claimId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: AttachExpenseClaimAttachmentDto
  ) {
    return this.claims.appendAttachment(claimId, user.id, body);
  }

  @Post(":claimId/attachments/:attachmentId/removal")
  @ServiceScopedAuth("服务层校验草稿经办人或审后追加人/财务主管身份后允许软删对应阶段费用附件")
  removeAttachment(
    @Param("claimId") claimId: string,
    @Param("attachmentId") attachmentId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: RemoveExpenseClaimAttachmentDto
  ) {
    return this.claims.removeAttachment(claimId, attachmentId, user.id, body);
  }

  @Get(":claimId/duty-sms")
  @RequireProjectRole("expense_claim.payment.execute")
  async dutySmsStatus(@Param("claimId") id: string, @CurrentUser() user: AuthenticatedUser) {
    return { notice: await this.dutyNotifications?.notificationStatus(id, user.id) ?? null };
  }

  @Post(":claimId/duty-sms/retry")
  @RequireProjectRole("expense_claim.payment.execute")
  retryDutySms(@Param("claimId") id: string, @CurrentUser() user: AuthenticatedUser, @Body() body: RetryDutyNotificationDto) {
    if (!this.dutyNotifications) throw new BadRequestException("短信通知暂不可用");
    return this.dutyNotifications.retry(id, user.id, body.attemptId);
  }

  @Get(":claimId/approval-duty-sms")
  @ServiceScopedAuth("服务层按当前待办审批人或申请人身份校验审批短信状态查询权限")
  async approvalDutySmsStatus(
    @Param("claimId") id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Query("approvalDutyIndex", approvalDutyIndexPipe) approvalDutyIndex?: number,
    @Query("approvalInstanceId") approvalInstanceId?: string
  ) {
    this.assertApprovalSmsCoordinates(approvalDutyIndex, approvalInstanceId);
    return { notice: await this.dutyNotifications?.approvalStatus(id, user.id, approvalDutyIndex, approvalInstanceId) ?? null };
  }

  @Post(":claimId/approval-duty-sms/retry")
  @ServiceScopedAuth("服务层按当前待办审批人或申请人身份校验审批短信重发权限")
  retryApprovalDutySms(
    @Param("claimId") id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: RetryDutyNotificationDto,
    @Query("approvalDutyIndex", approvalDutyIndexPipe) approvalDutyIndex?: number,
    @Query("approvalInstanceId") approvalInstanceId?: string
  ) {
    if (!this.dutyNotifications) throw new BadRequestException("短信通知暂不可用");
    this.assertApprovalSmsCoordinates(approvalDutyIndex, approvalInstanceId);
    return this.dutyNotifications.retryApproval(id, user.id, body.attemptId, approvalDutyIndex, approvalInstanceId);
  }

  private assertApprovalSmsCoordinates(index?: number, instanceId?: string) {
    if (index !== undefined && (!Number.isSafeInteger(index) || index < 0)) {
      throw new BadRequestException("审批职责编号无效，请刷新");
    }
    if (instanceId !== undefined && (typeof instanceId !== "string" || !instanceId.trim())) {
      throw new BadRequestException("审批轮次无效，请刷新");
    }
  }

  @Post(":claimId/disbursements")
  @RequireProjectRole("expense_claim.disburse")
  recordLoanDisbursement(
    @Param("claimId") claimId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: RecordLoanDisbursementDto
  ) {
    return this.claims.recordLoanDisbursement(claimId, user.id, body);
  }

  @Post(":claimId/final-disbursement-pdf")
  @RequireScopedPositions("finance_staff", "finance_director", "comprehensive_director")
  generateLoanFinalDisbursementPdf(@Param("claimId") claimId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.claims.generateLoanFinalDisbursementPdf(claimId, user.id);
  }

  @Post(":claimId/repayments")
  @RequireProjectRole("expense_claim.repayment.record")
  recordRepayment(
    @Param("claimId") claimId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: RecordEmployeeLoanRepaymentDto
  ) {
    return this.claims.recordEmployeeLoanRepayment(claimId, user.id, body);
  }

  @Post(":claimId/repayments/:repaymentId/reversal")
  @RequireProjectRole("expense_claim.repayment.reverse")
  reverseRepayment(
    @Param("claimId") claimId: string,
    @Param("repaymentId") repaymentId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: ReverseEmployeeLoanRepaymentDto
  ) {
    return this.claims.reverseEmployeeLoanRepayment(claimId, repaymentId, user.id, body);
  }

  @Post(":claimId/payments")
  @RequireProjectRole("expense_claim.payment.execute")
  recordReimbursementPayment(
    @Param("claimId") claimId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: RecordExpenseClaimPaymentDto
  ) {
    return this.claims.recordPayment(claimId, user.id, body);
  }

  @Post(":claimId/void-remaining")
  @ServiceScopedAuth("服务层按出纳、公共现金保管人或财务主管岗位校验费用或备用金作废未付余额权限")
  voidRemaining(
    @Param("claimId") claimId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: VoidRemainingPaymentDto
  ) {
    return this.claims.voidRemaining(claimId, user.id, body);
  }

  @Post(":claimId/payment-executions/:executionId/reverse")
  @RequireScopedPositions("finance_director", "comprehensive_director")
  reversePaymentExecution(
    @Param("claimId") claimId: string,
    @Param("executionId") executionId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: ReverseExpenseClaimPaymentExecutionDto
  ) {
    return this.claims.reversePaymentExecution(claimId, executionId, user.id, body);
  }

  @Post(":claimId/final-payment-pdf")
  @RequireProjectRole("expense_claim.payment.execute")
  generateFinalPaymentPdf(@Param("claimId") claimId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.claims.generateReimbursementFinalPaymentPdf(claimId, user.id);
  }

  private async uploadPrivateFile(
    claimId: string,
    actorUserId: string,
    action: string,
    file: DiskOrMemoryUploadedFile | undefined,
    idempotencyKey: string | undefined,
    label: string,
    paymentScope?: "public_cash"
  ) {
    if (paymentScope) {
      await this.claims.assertActionAvailable(claimId, actorUserId, action, paymentScope);
    } else {
      await this.claims.assertActionAvailable(claimId, actorUserId, action);
    }
    if (!file) throw new BadRequestException(`请选择要上传的${label}`);
    if (!this.files) {
      throw new BadRequestException("费用申请文件服务暂不可用，请稍后重试");
    }
    return uploadMultipartPrivateFile(this.files, file, {
      uploadedByUserId: actorUserId,
      ...(idempotencyKey === undefined ? {} : { idempotencyKey })
    });
  }
}
