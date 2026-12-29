import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UploadedFile,
  UseInterceptors
} from "@nestjs/common";
import type { AuthenticatedUser } from "../auth/auth.types";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequireGlobalPositions } from "../auth/decorators/require-positions.decorator";
import { ServiceScopedAuth } from "../auth/decorators/service-scoped-auth.decorator";
import { UploadPrivateFileDto } from "../file/dto/upload-private-file.dto";
import { FileInterceptor, type DiskOrMemoryUploadedFile } from "../file/uploaded-file";
import {
  AbandonOutboundLoanDraftDto,
  ActOutboundLoanDto,
  AttachOutboundLoanEvidenceDto,
  BorrowerSummariesQueryDto,
  CancelOutboundLoanBackfillDto,
  ConfirmOutboundLoanBackfillDto,
  CreateOutboundLoanBackfillDto,
  CreateOutboundLoanDto,
  DisburseOutboundLoanDto,
  ListOutboundLoansQueryDto,
  ResubmitOutboundLoanBackfillDto,
  ResubmitOutboundLoanDto,
  ReturnOutboundLoanBackfillDto,
  ReverseOutboundLoanBackfillDto,
  ReverseOutboundLoanDisbursementDto,
  SaveOutboundLoanBackfillDraftDto,
  SaveOutboundLoanDraftDto,
  UploadDisbursementVoucherDto,
  WithdrawOutboundLoanBackfillDto
} from "./outbound-loan.dto";
import { OutboundLoanService } from "./outbound-loan.service";
import { VoidRemainingPaymentDto } from "../payment/payment-remaining-void.dto";

@Controller("outbound-loans")
export class OutboundLoanController {
  constructor(private readonly outboundLoans: OutboundLoanService) {}

  @Get("options")
  @ServiceScopedAuth("服务层按 D11 全局岗位或项目经理授权项目范围校验对外出借表单选项权限")
  options(@CurrentUser() actor: AuthenticatedUser) {
    return this.outboundLoans.options(actor.id);
  }

  @Get("borrowers")
  @RequireGlobalPositions(
    "chairman",
    "general_manager",
    "deputy_general_manager",
    "finance_director",
    "finance_staff",
    "finance_accountant",
    "comprehensive_director"
  )
  borrowerSummaries(
    @CurrentUser() actor: AuthenticatedUser,
    @Query() query: BorrowerSummariesQueryDto
  ) {
    return this.outboundLoans.borrowerSummaries(actor.id, query);
  }

  @Get()
  @ServiceScopedAuth("服务层按 D11 借款总台账全局岗位或本人发起/审批参与范围校验对外出借列表权限")
  list(
    @CurrentUser() actor: AuthenticatedUser,
    @Query() query: ListOutboundLoansQueryDto
  ) {
    return this.outboundLoans.list(actor.id, query);
  }

  @Get(":id")
  @ServiceScopedAuth("服务层按 D11 借款总台账全局岗位或单据申请人/项目经理/审批节点校验对外出借详情权限")
  detail(@CurrentUser() actor: AuthenticatedUser, @Param("id") id: string) {
    return this.outboundLoans.detail(actor.id, id);
  }

  @Post("evidence-file-uploads")
  @ServiceScopedAuth("服务层按 D11 发起权与财务补录权校验对外出借协议附件上传权限")
  @UseInterceptors(
    FileInterceptor("file", {
      limits: {
        fileSize: Number(process.env.FILE_UPLOAD_MAX_BYTES ?? 104_857_600)
      }
    })
  )
  uploadEvidenceFile(
    @UploadedFile() file: DiskOrMemoryUploadedFile | undefined,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: UploadPrivateFileDto = new UploadPrivateFileDto()
  ) {
    return this.outboundLoans.uploadEvidenceFile(actor.id, file, body?.idempotencyKey);
  }

  @Post("disbursement-voucher-uploads")
  @RequireGlobalPositions("comprehensive_director", "finance_staff", "finance_director")
  @UseInterceptors(
    FileInterceptor("file", {
      limits: {
        fileSize: Number(process.env.FILE_UPLOAD_MAX_BYTES ?? 104_857_600)
      }
    })
  )
  uploadDisbursementVoucherFile(
    @UploadedFile() file: DiskOrMemoryUploadedFile | undefined,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: UploadPrivateFileDto = new UploadPrivateFileDto()
  ) {
    return this.outboundLoans.uploadDisbursementVoucherFile(actor.id, file, body?.idempotencyKey);
  }

  @Post()
  @ServiceScopedAuth("服务层按 D11 校验对外出借事前审批发起权限（项目经理仅限本人有权项目）")
  createApprovalLoan(
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: CreateOutboundLoanDto
  ) {
    return this.outboundLoans.createApprovalLoan(actor.id, body);
  }

  @Post(":id/actions")
  @ServiceScopedAuth("服务层按当前登录人审批节点/委托/原申请人身份校验对外出借审批动作权限")
  actApproval(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: ActOutboundLoanDto
  ) {
    return this.outboundLoans.actApproval(actor.id, id, body);
  }

  @Patch(":id/draft")
  @ServiceScopedAuth("服务层按原申请人身份与 D11 发起权校验对外出借草稿保存权限")
  saveDraft(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: SaveOutboundLoanDraftDto
  ) {
    return this.outboundLoans.saveDraft(actor.id, id, body);
  }

  @Post(":id/resubmit")
  @ServiceScopedAuth("服务层按原申请人身份与 D11 发起权校验对外出借草稿/驳回/撤回重提权限")
  resubmitApprovalLoan(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: ResubmitOutboundLoanDto
  ) {
    return this.outboundLoans.resubmitApprovalLoan(actor.id, id, body);
  }

  @Post(":id/abandon")
  @ServiceScopedAuth("服务层按原申请人身份校验对外出借草稿放弃权限")
  abandonDraft(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: AbandonOutboundLoanDraftDto
  ) {
    return this.outboundLoans.abandonDraft(actor.id, id, body);
  }

  @Post(":id/evidence-file")
  @ServiceScopedAuth("服务层按原申请人/财务/综合部主管身份校验对外出借协议附件补传权限")
  attachEvidenceFile(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: AttachOutboundLoanEvidenceDto
  ) {
    return this.outboundLoans.attachEvidenceFile(actor.id, id, body);
  }

  @Post(":id/disbursements")
  @RequireGlobalPositions("comprehensive_director", "finance_staff", "finance_director")
  disburse(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: DisburseOutboundLoanDto
  ) {
    return this.outboundLoans.disburse(actor.id, id, body);
  }

  @Post(":id/void-remaining")
  @RequireGlobalPositions("comprehensive_director", "finance_staff", "finance_director")
  voidRemaining(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: VoidRemainingPaymentDto
  ) {
    return this.outboundLoans.voidRemaining(actor.id, id, body);
  }

  @Post(":id/disbursements/:disbursementId/voucher")
  @RequireGlobalPositions("comprehensive_director", "finance_staff", "finance_director")
  attachDisbursementVoucher(
    @Param("id") id: string,
    @Param("disbursementId") disbursementId: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: UploadDisbursementVoucherDto
  ) {
    return this.outboundLoans.attachDisbursementVoucher(actor.id, id, disbursementId, body);
  }

  @Post(":id/disbursements/:disbursementId/reverse")
  @RequireGlobalPositions("comprehensive_director", "finance_director")
  reverseDisbursement(
    @Param("id") id: string,
    @Param("disbursementId") disbursementId: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: ReverseOutboundLoanDisbursementDto
  ) {
    return this.outboundLoans.reverseDisbursement(actor.id, id, disbursementId, body);
  }

  @Post("backfills")
  @RequireGlobalPositions("comprehensive_director", "finance_staff", "finance_director")
  createBackfill(
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: CreateOutboundLoanBackfillDto
  ) {
    return this.outboundLoans.createBackfill(actor.id, body);
  }

  @Post("backfills/:id/confirm")
  @RequireGlobalPositions("finance_director")
  confirmBackfill(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: ConfirmOutboundLoanBackfillDto
  ) {
    return this.outboundLoans.confirmBackfill(actor.id, id, body);
  }

  @Post("backfills/:id/return")
  @RequireGlobalPositions("finance_director")
  returnBackfill(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: ReturnOutboundLoanBackfillDto
  ) {
    return this.outboundLoans.returnBackfill(actor.id, id, body);
  }

  @Post("backfills/:id/withdraw")
  @RequireGlobalPositions("comprehensive_director", "finance_staff", "finance_director")
  withdrawBackfill(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: WithdrawOutboundLoanBackfillDto
  ) {
    return this.outboundLoans.withdrawBackfill(actor.id, id, body);
  }

  @Patch("backfills/:id/draft")
  @RequireGlobalPositions("comprehensive_director", "finance_staff", "finance_director")
  saveBackfillDraft(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: SaveOutboundLoanBackfillDraftDto
  ) {
    return this.outboundLoans.saveBackfillDraft(actor.id, id, body);
  }

  @Post("backfills/:id/resubmit")
  @RequireGlobalPositions("comprehensive_director", "finance_staff", "finance_director")
  resubmitBackfill(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: ResubmitOutboundLoanBackfillDto
  ) {
    return this.outboundLoans.resubmitBackfill(actor.id, id, body);
  }

  @Post("backfills/:id/cancel")
  @RequireGlobalPositions("comprehensive_director", "finance_staff", "finance_director")
  cancelBackfill(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: CancelOutboundLoanBackfillDto
  ) {
    return this.outboundLoans.cancelBackfill(actor.id, id, body);
  }

  @Post("backfills/:id/reverse")
  @RequireGlobalPositions("comprehensive_director", "finance_director")
  reverseBackfill(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: ReverseOutboundLoanBackfillDto
  ) {
    return this.outboundLoans.reverseBackfill(actor.id, id, body);
  }
}
