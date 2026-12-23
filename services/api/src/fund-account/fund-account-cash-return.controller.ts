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
  CancelProjectCashReturnDto,
  CashReturnOptionsQueryDto,
  ConfirmProjectCashReturnDto,
  ListProjectCashReturnsQueryDto,
  RegisterProjectCashReturnDto,
  ResubmitProjectCashReturnDto,
  ReturnProjectCashReturnDto,
  ReverseProjectCashReturnDto,
  UpdateProjectCashReturnDraftDto,
  WithdrawProjectCashReturnDto
} from "./fund-account-cash-return.dto";
import { FundAccountCashReturnService } from "./fund-account-cash-return.service";

@Controller("project-cash-returns")
export class FundAccountCashReturnController {
  constructor(private readonly cashReturns: FundAccountCashReturnService) {}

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
    @Query() query: ListProjectCashReturnsQueryDto
  ) {
    return this.cashReturns.list(actor.id, query);
  }

  @Get("options")
  @RequireGlobalPositions("comprehensive_director", "finance_staff", "finance_director")
  options(
    @CurrentUser() actor: AuthenticatedUser,
    @Query() query: CashReturnOptionsQueryDto
  ) {
    return this.cashReturns.options(actor.id, query.projectId);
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
  detail(
    @CurrentUser() actor: AuthenticatedUser,
    @Param("id") id: string
  ) {
    return this.cashReturns.detail(actor.id, id);
  }

  @Post("evidence-file-uploads")
  @RequireGlobalPositions("comprehensive_director", "finance_staff", "finance_director")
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
    return this.cashReturns.uploadEvidenceFile(actor.id, file, body?.idempotencyKey);
  }

  @Post()
  @RequireGlobalPositions("comprehensive_director", "finance_staff", "finance_director")
  register(
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: RegisterProjectCashReturnDto
  ) {
    return this.cashReturns.register(actor.id, body);
  }

  @Post(":id/confirm")
  @RequireGlobalPositions("finance_director")
  confirm(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: ConfirmProjectCashReturnDto
  ) {
    return this.cashReturns.confirm(actor.id, id, body);
  }

  @Post(":id/return")
  @RequireGlobalPositions("finance_director")
  returnRecord(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: ReturnProjectCashReturnDto
  ) {
    return this.cashReturns.returnRecord(actor.id, id, body);
  }

  @Post(":id/withdraw")
  @RequireGlobalPositions("comprehensive_director", "finance_staff", "finance_director")
  withdraw(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: WithdrawProjectCashReturnDto = new WithdrawProjectCashReturnDto()
  ) {
    return this.cashReturns.withdraw(actor.id, id, body);
  }

  @Patch(":id/draft")
  @RequireGlobalPositions("comprehensive_director", "finance_staff", "finance_director")
  updateDraft(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: UpdateProjectCashReturnDraftDto
  ) {
    return this.cashReturns.updateDraft(actor.id, id, body);
  }

  @Post(":id/resubmit")
  @RequireGlobalPositions("comprehensive_director", "finance_staff", "finance_director")
  resubmit(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: ResubmitProjectCashReturnDto
  ) {
    return this.cashReturns.resubmit(actor.id, id, body);
  }

  @Post(":id/cancel")
  @RequireGlobalPositions("comprehensive_director", "finance_staff", "finance_director")
  cancel(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: CancelProjectCashReturnDto
  ) {
    return this.cashReturns.cancel(actor.id, id, body);
  }

  @Post(":id/reversals")
  @RequireGlobalPositions("comprehensive_director", "finance_director")
  reverse(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: ReverseProjectCashReturnDto
  ) {
    return this.cashReturns.reverse(actor.id, id, body);
  }
}
