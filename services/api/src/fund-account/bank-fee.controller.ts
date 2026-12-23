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
import {
  FileInterceptor,
  type DiskOrMemoryUploadedFile
} from "../file/uploaded-file";
import {
  BankFeeSummaryQueryDto,
  CancelBankFeeDto,
  ConfirmBankFeeDto,
  ListBankFeesQueryDto,
  RegisterBankFeeDto,
  ResubmitBankFeeDto,
  ReturnBankFeeDto,
  ReverseBankFeeDto,
  UpdateBankFeeDraftDto,
  WithdrawBankFeeDto
} from "./bank-fee.dto";
import { BankFeeService } from "./bank-fee.service";

@Controller("bank-fees")
export class BankFeeController {
  constructor(private readonly bankFees: BankFeeService) {}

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
    @Query() query: ListBankFeesQueryDto
  ) {
    return this.bankFees.list(actor.id, query);
  }

  @Get("options")
  @RequireGlobalPositions("finance_staff", "finance_director")
  options(@CurrentUser() actor: AuthenticatedUser) {
    return this.bankFees.options(actor.id);
  }

  @Get("summary")
  @RequireGlobalPositions(
    "comprehensive_director",
    "finance_staff",
    "finance_accountant",
    "finance_director",
    "chairman",
    "general_manager",
    "deputy_general_manager"
  )
  summary(
    @CurrentUser() actor: AuthenticatedUser,
    @Query() query: BankFeeSummaryQueryDto
  ) {
    return this.bankFees.summary(actor.id, query);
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
    return this.bankFees.detail(actor.id, id);
  }

  @Post("evidence-file-uploads")
  @RequireGlobalPositions("finance_staff", "finance_director")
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
    return this.bankFees.uploadEvidenceFile(
      actor.id,
      file,
      body?.idempotencyKey
    );
  }

  @Post()
  @RequireGlobalPositions("finance_staff", "finance_director")
  register(
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: RegisterBankFeeDto
  ) {
    return this.bankFees.registerStandalone(actor.id, body);
  }

  @Post(":id/confirm")
  @RequireGlobalPositions("finance_director")
  confirm(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: ConfirmBankFeeDto
  ) {
    return this.bankFees.confirm(actor.id, id, body);
  }

  @Post(":id/return")
  @RequireGlobalPositions("finance_director")
  returnRecord(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: ReturnBankFeeDto
  ) {
    return this.bankFees.returnRecord(actor.id, id, body);
  }

  @Post(":id/withdraw")
  @RequireGlobalPositions("finance_staff", "finance_director")
  withdraw(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: WithdrawBankFeeDto = new WithdrawBankFeeDto()
  ) {
    return this.bankFees.withdraw(actor.id, id, body);
  }

  @Patch(":id/draft")
  @RequireGlobalPositions("finance_staff", "finance_director")
  updateDraft(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: UpdateBankFeeDraftDto
  ) {
    return this.bankFees.updateDraft(actor.id, id, body);
  }

  @Post(":id/resubmit")
  @RequireGlobalPositions("finance_staff", "finance_director")
  resubmit(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: ResubmitBankFeeDto
  ) {
    return this.bankFees.resubmit(actor.id, id, body);
  }

  @Post(":id/cancel")
  @RequireGlobalPositions("finance_staff", "finance_director")
  cancel(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: CancelBankFeeDto
  ) {
    return this.bankFees.cancel(actor.id, id, body);
  }

  @Post(":id/reversals")
  @RequireGlobalPositions("finance_director")
  reverse(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: ReverseBankFeeDto
  ) {
    return this.bankFees.reverse(actor.id, id, body);
  }
}
