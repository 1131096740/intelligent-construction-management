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
import { type DiskOrMemoryUploadedFile, FileInterceptor } from "../file/uploaded-file";
import {
  CancelFundAccountAdvanceDto,
  CompanyOwnedFundOptionsDto,
  ConfirmFundAccountAdvanceDto,
  ListFundAccountAdvancesQueryDto,
  RegisterCompanyOwnedFundReceiptDto,
  RegisterFundAccountAdvanceDto,
  ResubmitFundAccountAdvanceDto,
  ReturnFundAccountAdvanceDto,
  ReverseFundAccountAdvanceDto,
  UpdateFundAccountAdvanceDraftDto,
  WithdrawFundAccountAdvanceDto
} from "./fund-account-advance.dto";
import { FundAccountAdvanceService } from "./fund-account-advance.service";

@Controller("fund-account-advance-receipts")
export class FundAccountAdvanceController {
  constructor(private readonly advances: FundAccountAdvanceService) {}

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
    @Query() query: ListFundAccountAdvancesQueryDto
  ) {
    return this.advances.list(actor.id, query);
  }

  @Get("contributor-options")
  @RequireGlobalPositions("finance_staff", "finance_director", "comprehensive_director")
  contributorOptions(@CurrentUser() actor: AuthenticatedUser) {
    return this.advances.contributorOptions(actor.id);
  }

  @Get("company-owned-bank-options")
  @RequireGlobalPositions("finance_director")
  companyOwnedBankOptions(
    @CurrentUser() actor: AuthenticatedUser,
    @Query() input: CompanyOwnedFundOptionsDto
  ) {
    return this.advances.companyOwnedBankOptions(actor.id, input.companyId);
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
    return this.advances.detail(actor.id, id);
  }

  @Post("evidence-file-uploads")
  @RequireGlobalPositions("finance_staff", "finance_director", "comprehensive_director")
  @UseInterceptors(
    FileInterceptor("file", {
      limits: { fileSize: Number(process.env.FILE_UPLOAD_MAX_BYTES ?? 104_857_600) }
    })
  )
  uploadEvidenceFile(
    @UploadedFile() file: DiskOrMemoryUploadedFile | undefined,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: UploadPrivateFileDto = new UploadPrivateFileDto()
  ) {
    return this.advances.uploadEvidenceFile(actor.id, file, body?.idempotencyKey);
  }

  @Post("company-owned")
  @RequireGlobalPositions("finance_director")
  registerCompanyOwned(
    @CurrentUser() actor: AuthenticatedUser,
    @Body() input: RegisterCompanyOwnedFundReceiptDto
  ) {
    return this.advances.registerCompanyOwned(actor.id, input);
  }

  @Post()
  @RequireGlobalPositions("finance_staff", "finance_director", "comprehensive_director")
  register(
    @CurrentUser() actor: AuthenticatedUser,
    @Body() input: RegisterFundAccountAdvanceDto
  ) {
    return this.advances.register(actor.id, input);
  }

  @Post(":id/confirm")
  @RequireGlobalPositions("finance_director")
  confirm(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: ConfirmFundAccountAdvanceDto
  ) {
    return this.advances.confirm(actor.id, id, body);
  }

  @Post(":id/return")
  @RequireGlobalPositions("finance_director")
  returnRecord(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: ReturnFundAccountAdvanceDto
  ) {
    return this.advances.returnRecord(actor.id, id, body);
  }

  @Post(":id/withdraw")
  @RequireGlobalPositions("finance_staff", "finance_director", "comprehensive_director")
  withdraw(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: WithdrawFundAccountAdvanceDto = new WithdrawFundAccountAdvanceDto()
  ) {
    return this.advances.withdraw(actor.id, id, body);
  }

  @Patch(":id/draft")
  @RequireGlobalPositions("finance_staff", "finance_director", "comprehensive_director")
  updateDraft(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: UpdateFundAccountAdvanceDraftDto
  ) {
    return this.advances.updateDraft(actor.id, id, body);
  }

  @Post(":id/resubmit")
  @RequireGlobalPositions("finance_staff", "finance_director", "comprehensive_director")
  resubmit(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: ResubmitFundAccountAdvanceDto
  ) {
    return this.advances.resubmit(actor.id, id, body);
  }

  @Post(":id/cancel")
  @RequireGlobalPositions("finance_staff", "finance_director", "comprehensive_director")
  cancel(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: CancelFundAccountAdvanceDto
  ) {
    return this.advances.cancel(actor.id, id, body);
  }

  @Post(":id/reversals")
  @RequireGlobalPositions("comprehensive_director", "finance_director")
  reverse(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: ReverseFundAccountAdvanceDto
  ) {
    return this.advances.reverse(actor.id, id, body);
  }
}
