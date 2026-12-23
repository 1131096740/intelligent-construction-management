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
  CancelLoanBilateralOffsetDto,
  ConfirmLoanBilateralOffsetDto,
  CreateLoanBilateralOffsetDto,
  ListLoanBilateralOffsetsQueryDto,
  ResubmitLoanBilateralOffsetDto,
  ReturnLoanBilateralOffsetDto,
  ReverseLoanBilateralOffsetDto,
  SaveLoanBilateralOffsetDraftDto,
  WithdrawLoanBilateralOffsetDto
} from "./loan-bilateral-offset.dto";
import { LoanBilateralOffsetService } from "./loan-bilateral-offset.service";

@Controller("loan-bilateral-offsets")
export class LoanBilateralOffsetController {
  constructor(private readonly bilateralOffsets: LoanBilateralOffsetService) {}

  @Get("options")
  @RequireGlobalPositions("finance_director", "finance_staff")
  options(@CurrentUser() actor: AuthenticatedUser) {
    return this.bilateralOffsets.options(actor.id);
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
    @Query() query: ListLoanBilateralOffsetsQueryDto
  ) {
    return this.bilateralOffsets.list(actor.id, query);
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
    return this.bilateralOffsets.detail(actor.id, id);
  }

  @Post("evidence-file-uploads")
  @RequireGlobalPositions("finance_director", "finance_staff")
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
    return this.bilateralOffsets.uploadEvidenceFile(actor.id, file, body?.idempotencyKey);
  }

  @Post()
  @RequireGlobalPositions("finance_director", "finance_staff")
  create(
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: CreateLoanBilateralOffsetDto
  ) {
    return this.bilateralOffsets.create(actor.id, body);
  }

  @Post(":id/confirm")
  @RequireGlobalPositions("finance_director")
  confirm(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: ConfirmLoanBilateralOffsetDto
  ) {
    return this.bilateralOffsets.confirm(actor.id, id, body);
  }

  @Post(":id/return")
  @RequireGlobalPositions("finance_director")
  returnRecord(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: ReturnLoanBilateralOffsetDto
  ) {
    return this.bilateralOffsets.returnRecord(actor.id, id, body);
  }

  @Post(":id/withdraw")
  @RequireGlobalPositions("finance_director", "finance_staff")
  withdraw(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: WithdrawLoanBilateralOffsetDto
  ) {
    return this.bilateralOffsets.withdraw(actor.id, id, body);
  }

  @Patch(":id/draft")
  @RequireGlobalPositions("finance_director", "finance_staff")
  saveDraft(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: SaveLoanBilateralOffsetDraftDto
  ) {
    return this.bilateralOffsets.saveDraft(actor.id, id, body);
  }

  @Post(":id/resubmit")
  @RequireGlobalPositions("finance_director", "finance_staff")
  resubmit(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: ResubmitLoanBilateralOffsetDto
  ) {
    return this.bilateralOffsets.resubmit(actor.id, id, body);
  }

  @Post(":id/cancel")
  @RequireGlobalPositions("finance_director", "finance_staff")
  cancel(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: CancelLoanBilateralOffsetDto
  ) {
    return this.bilateralOffsets.cancel(actor.id, id, body);
  }

  @Post(":id/reverse")
  @RequireGlobalPositions("finance_director")
  reverse(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: ReverseLoanBilateralOffsetDto
  ) {
    return this.bilateralOffsets.reverse(actor.id, id, body);
  }
}
