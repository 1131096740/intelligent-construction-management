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
import { UploadPrivateFileDto } from "../file/dto/upload-private-file.dto";
import { FileInterceptor, type DiskOrMemoryUploadedFile } from "../file/uploaded-file";
import {
  BorrowerRepaymentPreviewQueryDto,
  CancelOutboundLoanRepaymentDto,
  ConfirmOutboundLoanRepaymentDto,
  CreateOutboundLoanRepaymentDto,
  ListOutboundLoanRepaymentsQueryDto,
  ResubmitOutboundLoanRepaymentDto,
  ReturnOutboundLoanRepaymentDto,
  ReverseOutboundLoanRepaymentDto,
  SaveOutboundLoanRepaymentDraftDto,
  WithdrawOutboundLoanRepaymentDto
} from "./outbound-loan.dto";
import { OutboundLoanRepaymentService } from "./outbound-loan-repayment.service";

@Controller("outbound-loan-repayments")
export class OutboundLoanRepaymentController {
  constructor(private readonly repayments: OutboundLoanRepaymentService) {}

  @Get("options")
  @RequireGlobalPositions("comprehensive_director", "finance_staff", "finance_director")
  options(@CurrentUser() actor: AuthenticatedUser) {
    return this.repayments.options(actor.id);
  }

  @Get("borrower-preview")
  @RequireGlobalPositions(
    "chairman",
    "general_manager",
    "deputy_general_manager",
    "finance_director",
    "finance_staff",
    "finance_accountant",
    "comprehensive_director"
  )
  borrowerPreview(
    @CurrentUser() actor: AuthenticatedUser,
    @Query() query: BorrowerRepaymentPreviewQueryDto
  ) {
    return this.repayments.borrowerPreview(actor.id, query);
  }

  @Get()
  @RequireGlobalPositions(
    "chairman",
    "general_manager",
    "deputy_general_manager",
    "finance_director",
    "finance_staff",
    "finance_accountant",
    "comprehensive_director"
  )
  list(
    @CurrentUser() actor: AuthenticatedUser,
    @Query() query: ListOutboundLoanRepaymentsQueryDto
  ) {
    return this.repayments.list(actor.id, query);
  }

  @Get(":id")
  @RequireGlobalPositions(
    "chairman",
    "general_manager",
    "deputy_general_manager",
    "finance_director",
    "finance_staff",
    "finance_accountant",
    "comprehensive_director"
  )
  detail(@CurrentUser() actor: AuthenticatedUser, @Param("id") id: string) {
    return this.repayments.detail(actor.id, id);
  }

  @Post("evidence-file-uploads")
  @RequireGlobalPositions("comprehensive_director", "finance_staff", "finance_director")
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
    return this.repayments.uploadEvidenceFile(actor.id, file, body?.idempotencyKey);
  }

  @Post()
  @RequireGlobalPositions("comprehensive_director", "finance_staff", "finance_director")
  create(
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: CreateOutboundLoanRepaymentDto
  ) {
    return this.repayments.create(actor.id, body);
  }

  @Post(":id/confirm")
  @RequireGlobalPositions("finance_director")
  confirm(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: ConfirmOutboundLoanRepaymentDto
  ) {
    return this.repayments.confirm(actor.id, id, body);
  }

  @Post(":id/return")
  @RequireGlobalPositions("finance_director")
  returnRecord(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: ReturnOutboundLoanRepaymentDto
  ) {
    return this.repayments.returnRecord(actor.id, id, body);
  }

  @Post(":id/withdraw")
  @RequireGlobalPositions("comprehensive_director", "finance_staff", "finance_director")
  withdraw(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: WithdrawOutboundLoanRepaymentDto
  ) {
    return this.repayments.withdraw(actor.id, id, body);
  }

  @Patch(":id/draft")
  @RequireGlobalPositions("comprehensive_director", "finance_staff", "finance_director")
  saveDraft(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: SaveOutboundLoanRepaymentDraftDto
  ) {
    return this.repayments.saveDraft(actor.id, id, body);
  }

  @Post(":id/resubmit")
  @RequireGlobalPositions("comprehensive_director", "finance_staff", "finance_director")
  resubmit(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: ResubmitOutboundLoanRepaymentDto
  ) {
    return this.repayments.resubmit(actor.id, id, body);
  }

  @Post(":id/cancel")
  @RequireGlobalPositions("comprehensive_director", "finance_staff", "finance_director")
  cancel(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: CancelOutboundLoanRepaymentDto
  ) {
    return this.repayments.cancel(actor.id, id, body);
  }

  @Post(":id/reverse")
  @RequireGlobalPositions("comprehensive_director", "finance_director")
  reverse(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: ReverseOutboundLoanRepaymentDto
  ) {
    return this.repayments.reverse(actor.id, id, body);
  }
}
