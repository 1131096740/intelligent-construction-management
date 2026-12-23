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
  CancelPrincipalRepaymentBackfillDto,
  ConfirmPrincipalRepaymentBackfillDto,
  ContributorPrincipalPreviewQueryDto,
  CreatePrincipalRepaymentBackfillDto,
  ListPrincipalRepaymentBackfillsQueryDto,
  ResubmitPrincipalRepaymentBackfillDto,
  ReturnPrincipalRepaymentBackfillDto,
  ReversePrincipalRepaymentBackfillDto,
  UpdatePrincipalRepaymentBackfillDraftDto,
  WithdrawPrincipalRepaymentBackfillDto
} from "./principal-repayment-backfill.dto";
import { PrincipalRepaymentBackfillService } from "./principal-repayment-backfill.service";

@Controller("principal-repayment-backfills")
export class PrincipalRepaymentBackfillController {
  constructor(private readonly backfills: PrincipalRepaymentBackfillService) {}

  @Get()
  @RequireGlobalPositions(
    "comprehensive_director",
    "finance_staff",
    "finance_accountant",
    "finance_director",
    "chairman",
    "general_manager",
    "deputy_general_manager"
  )
  list(
    @CurrentUser() actor: AuthenticatedUser,
    @Query() query: ListPrincipalRepaymentBackfillsQueryDto
  ) {
    return this.backfills.list(actor.id, query);
  }

  @Get("options")
  @RequireGlobalPositions("comprehensive_director", "finance_staff", "finance_director")
  options(@CurrentUser() actor: AuthenticatedUser) {
    return this.backfills.options(actor.id);
  }

  @Get("contributor-preview")
  @RequireGlobalPositions(
    "comprehensive_director",
    "finance_staff",
    "finance_accountant",
    "finance_director",
    "chairman",
    "general_manager",
    "deputy_general_manager"
  )
  contributorPreview(
    @CurrentUser() actor: AuthenticatedUser,
    @Query() query: ContributorPrincipalPreviewQueryDto
  ) {
    return this.backfills.contributorPreview(actor.id, query);
  }

  @Get(":id")
  @RequireGlobalPositions(
    "comprehensive_director",
    "finance_staff",
    "finance_accountant",
    "finance_director",
    "chairman",
    "general_manager",
    "deputy_general_manager"
  )
  detail(@CurrentUser() actor: AuthenticatedUser, @Param("id") id: string) {
    return this.backfills.detail(actor.id, id);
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
    return this.backfills.uploadEvidenceFile(actor.id, file, body?.idempotencyKey);
  }

  @Post()
  @RequireGlobalPositions("comprehensive_director", "finance_staff", "finance_director")
  create(
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: CreatePrincipalRepaymentBackfillDto
  ) {
    return this.backfills.create(actor.id, body);
  }

  @Post(":id/confirm")
  @RequireGlobalPositions("finance_director")
  confirm(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: ConfirmPrincipalRepaymentBackfillDto
  ) {
    return this.backfills.confirm(actor.id, id, body);
  }

  @Post(":id/return")
  @RequireGlobalPositions("finance_director")
  returnRecord(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: ReturnPrincipalRepaymentBackfillDto
  ) {
    return this.backfills.returnRecord(actor.id, id, body);
  }

  @Post(":id/withdraw")
  @RequireGlobalPositions("comprehensive_director", "finance_staff", "finance_director")
  withdraw(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: WithdrawPrincipalRepaymentBackfillDto = new WithdrawPrincipalRepaymentBackfillDto()
  ) {
    return this.backfills.withdraw(actor.id, id, body);
  }

  @Patch(":id/draft")
  @RequireGlobalPositions("comprehensive_director", "finance_staff", "finance_director")
  updateDraft(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: UpdatePrincipalRepaymentBackfillDraftDto
  ) {
    return this.backfills.updateDraft(actor.id, id, body);
  }

  @Post(":id/resubmit")
  @RequireGlobalPositions("comprehensive_director", "finance_staff", "finance_director")
  resubmit(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: ResubmitPrincipalRepaymentBackfillDto
  ) {
    return this.backfills.resubmit(actor.id, id, body);
  }

  @Post(":id/cancel")
  @RequireGlobalPositions("comprehensive_director", "finance_staff", "finance_director")
  cancel(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: CancelPrincipalRepaymentBackfillDto = new CancelPrincipalRepaymentBackfillDto()
  ) {
    return this.backfills.cancel(actor.id, id, body);
  }

  @Post(":id/reverse")
  @RequireGlobalPositions("comprehensive_director", "finance_director")
  reverse(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: ReversePrincipalRepaymentBackfillDto
  ) {
    return this.backfills.reverse(actor.id, id, body);
  }
}
