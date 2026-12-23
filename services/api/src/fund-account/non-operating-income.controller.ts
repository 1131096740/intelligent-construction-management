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
  CancelNonOperatingIncomeDto,
  ConfirmNonOperatingIncomeDto,
  ListNonOperatingIncomesQueryDto,
  RegisterNonOperatingIncomeDto,
  ResubmitNonOperatingIncomeDto,
  ReturnNonOperatingIncomeDto,
  ReverseNonOperatingIncomeDto,
  UpdateNonOperatingIncomeDraftDto,
  WithdrawNonOperatingIncomeDto
} from "./non-operating-income.dto";
import { NonOperatingIncomeService } from "./non-operating-income.service";

@Controller("non-operating-incomes")
export class NonOperatingIncomeController {
  constructor(private readonly incomes: NonOperatingIncomeService) {}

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
    @Query() query: ListNonOperatingIncomesQueryDto
  ) {
    return this.incomes.list(actor.id, query);
  }

  @Get("options")
  @RequireGlobalPositions("comprehensive_director", "finance_staff", "finance_director")
  options(@CurrentUser() actor: AuthenticatedUser) {
    return this.incomes.options(actor.id);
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
    return this.incomes.detail(actor.id, id);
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
    return this.incomes.uploadEvidenceFile(actor.id, file, body?.idempotencyKey);
  }

  @Post()
  @RequireGlobalPositions("comprehensive_director", "finance_staff", "finance_director")
  register(
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: RegisterNonOperatingIncomeDto
  ) {
    return this.incomes.register(actor.id, body);
  }

  @Post(":id/confirm")
  @RequireGlobalPositions("finance_director")
  confirm(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: ConfirmNonOperatingIncomeDto
  ) {
    return this.incomes.confirm(actor.id, id, body);
  }

  @Post(":id/return")
  @RequireGlobalPositions("finance_director")
  returnRecord(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: ReturnNonOperatingIncomeDto
  ) {
    return this.incomes.returnRecord(actor.id, id, body);
  }

  @Post(":id/withdraw")
  @RequireGlobalPositions("comprehensive_director", "finance_staff", "finance_director")
  withdraw(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: WithdrawNonOperatingIncomeDto = new WithdrawNonOperatingIncomeDto()
  ) {
    return this.incomes.withdraw(actor.id, id, body);
  }

  @Patch(":id/draft")
  @RequireGlobalPositions("comprehensive_director", "finance_staff", "finance_director")
  updateDraft(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: UpdateNonOperatingIncomeDraftDto
  ) {
    return this.incomes.updateDraft(actor.id, id, body);
  }

  @Post(":id/resubmit")
  @RequireGlobalPositions("comprehensive_director", "finance_staff", "finance_director")
  resubmit(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: ResubmitNonOperatingIncomeDto
  ) {
    return this.incomes.resubmit(actor.id, id, body);
  }

  @Post(":id/cancel")
  @RequireGlobalPositions("comprehensive_director", "finance_staff", "finance_director")
  cancel(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: CancelNonOperatingIncomeDto
  ) {
    return this.incomes.cancel(actor.id, id, body);
  }

  @Post(":id/reversals")
  @RequireGlobalPositions("comprehensive_director", "finance_director")
  reverse(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: ReverseNonOperatingIncomeDto
  ) {
    return this.incomes.reverse(actor.id, id, body);
  }
}
