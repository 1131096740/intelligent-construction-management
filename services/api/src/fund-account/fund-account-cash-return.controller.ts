import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  UploadedFile,
  UseInterceptors
} from "@nestjs/common";
import type { AuthenticatedUser } from "../auth/auth.types";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequirePositions } from "../auth/decorators/require-positions.decorator";
import { UploadPrivateFileDto } from "../file/dto/upload-private-file.dto";
import { FileInterceptor, type MemoryUploadedFile } from "../file/uploaded-file";
import {
  CashReturnOptionsQueryDto,
  ListProjectCashReturnsQueryDto,
  RegisterProjectCashReturnDto,
  ReverseProjectCashReturnDto
} from "./fund-account-cash-return.dto";
import { FundAccountCashReturnService } from "./fund-account-cash-return.service";

@Controller("project-cash-returns")
export class FundAccountCashReturnController {
  constructor(private readonly cashReturns: FundAccountCashReturnService) {}

  @Get()
  @RequirePositions(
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
  @RequirePositions("comprehensive_director")
  options(
    @CurrentUser() actor: AuthenticatedUser,
    @Query() query: CashReturnOptionsQueryDto
  ) {
    return this.cashReturns.options(actor.id, query.projectId);
  }

  @Post("evidence-file-uploads")
  @RequirePositions("comprehensive_director")
  @UseInterceptors(
    FileInterceptor("file", {
      limits: { fileSize: Number(process.env.FILE_UPLOAD_MAX_BYTES ?? 104_857_600) }
    })
  )
  uploadEvidenceFile(
    @UploadedFile() file: MemoryUploadedFile | undefined,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: UploadPrivateFileDto = new UploadPrivateFileDto()
  ) {
    return this.cashReturns.uploadEvidenceFile(actor.id, file, body?.idempotencyKey);
  }

  @Post()
  @RequirePositions("comprehensive_director")
  register(
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: RegisterProjectCashReturnDto
  ) {
    return this.cashReturns.register(actor.id, body);
  }

  @Post(":id/reversals")
  @RequirePositions("comprehensive_director")
  reverse(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: ReverseProjectCashReturnDto
  ) {
    return this.cashReturns.reverse(actor.id, id, body);
  }
}
