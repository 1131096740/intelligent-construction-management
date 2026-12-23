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
  type DiskOrMemoryUploadedFile,
  FileInterceptor
} from "../file/uploaded-file";
import {
  CancelCompanyPoolReceiptDto,
  ConfirmCompanyPoolReceiptDto,
  ListCompanyPoolReceiptsQueryDto,
  RegisterCompanyPoolReceiptDto,
  ResubmitCompanyPoolReceiptDto,
  ReturnCompanyPoolReceiptDto,
  ReverseCompanyPoolReceiptDto,
  UpdateCompanyPoolReceiptDraftDto,
  WithdrawCompanyPoolReceiptDto
} from "./company-pool-receipt.dto";
import { CompanyPoolReceiptService } from "./company-pool-receipt.service";

@Controller("company-pool-receipts")
export class CompanyPoolReceiptController {
  constructor(private readonly receipts: CompanyPoolReceiptService) {}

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
    @Query() query: ListCompanyPoolReceiptsQueryDto
  ) {
    return this.receipts.list(actor.id, query);
  }

  @Get("options")
  @RequireGlobalPositions(
    "comprehensive_director",
    "finance_staff",
    "finance_director"
  )
  options(@CurrentUser() actor: AuthenticatedUser) {
    return this.receipts.options(actor.id);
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
    return this.receipts.detail(actor.id, id);
  }

  @Post("evidence-file-uploads")
  @RequireGlobalPositions(
    "comprehensive_director",
    "finance_staff",
    "finance_director"
  )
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
    return this.receipts.uploadEvidenceFile(
      actor.id,
      file,
      body?.idempotencyKey
    );
  }

  @Post()
  @RequireGlobalPositions(
    "comprehensive_director",
    "finance_staff",
    "finance_director"
  )
  register(
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: RegisterCompanyPoolReceiptDto
  ) {
    return this.receipts.register(actor.id, body);
  }

  @Post(":id/confirm")
  @RequireGlobalPositions("finance_director")
  confirm(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: ConfirmCompanyPoolReceiptDto
  ) {
    return this.receipts.confirm(actor.id, id, body);
  }

  @Post(":id/return")
  @RequireGlobalPositions("finance_director")
  returnRecord(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: ReturnCompanyPoolReceiptDto
  ) {
    return this.receipts.returnRecord(actor.id, id, body);
  }

  @Post(":id/withdraw")
  @RequireGlobalPositions(
    "comprehensive_director",
    "finance_staff",
    "finance_director"
  )
  withdraw(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: WithdrawCompanyPoolReceiptDto = new WithdrawCompanyPoolReceiptDto()
  ) {
    return this.receipts.withdraw(actor.id, id, body);
  }

  @Patch(":id/draft")
  @RequireGlobalPositions(
    "comprehensive_director",
    "finance_staff",
    "finance_director"
  )
  updateDraft(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: UpdateCompanyPoolReceiptDraftDto
  ) {
    return this.receipts.updateDraft(actor.id, id, body);
  }

  @Post(":id/resubmit")
  @RequireGlobalPositions(
    "comprehensive_director",
    "finance_staff",
    "finance_director"
  )
  resubmit(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: ResubmitCompanyPoolReceiptDto
  ) {
    return this.receipts.resubmit(actor.id, id, body);
  }

  @Post(":id/cancel")
  @RequireGlobalPositions(
    "comprehensive_director",
    "finance_staff",
    "finance_director"
  )
  cancel(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: CancelCompanyPoolReceiptDto
  ) {
    return this.receipts.cancel(actor.id, id, body);
  }

  @Post(":id/reversals")
  @RequireGlobalPositions("comprehensive_director", "finance_director")
  reverse(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: ReverseCompanyPoolReceiptDto
  ) {
    return this.receipts.reverse(actor.id, id, body);
  }
}
