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
  CancelOfflinePaidBackfillDto,
  ConfirmOfflinePaidBackfillDto,
  CreateOfflinePaidBackfillDto,
  ListOfflinePaidBackfillsQueryDto,
  ResubmitOfflinePaidBackfillDto,
  ReturnOfflinePaidBackfillDto,
  ReverseOfflinePaidBackfillDto,
  UpdateOfflinePaidBackfillDraftDto,
  WithdrawOfflinePaidBackfillDto
} from "./offline-paid-backfill.dto";
import {
  OFFLINE_BACKFILL_CREATE_ROLES,
  OFFLINE_BACKFILL_READ_ROLES,
  OfflinePaidBackfillService
} from "./offline-paid-backfill.service";

@Controller("offline-paid-backfills")
export class OfflinePaidBackfillController {
  constructor(private readonly backfills: OfflinePaidBackfillService) {}

  @Get("options")
  @RequireGlobalPositions(...OFFLINE_BACKFILL_CREATE_ROLES)
  options(@CurrentUser() actor: AuthenticatedUser) {
    return this.backfills.options(actor.id);
  }

  @Post("proof-file-uploads")
  @RequireGlobalPositions(...OFFLINE_BACKFILL_CREATE_ROLES)
  @UseInterceptors(
    FileInterceptor("file", {
      limits: { fileSize: Number(process.env.FILE_UPLOAD_MAX_BYTES ?? 104_857_600) }
    })
  )
  uploadProofFile(
    @UploadedFile() file: DiskOrMemoryUploadedFile | undefined,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: UploadPrivateFileDto = new UploadPrivateFileDto()
  ) {
    return this.backfills.uploadProofFile(actor.id, file, body?.idempotencyKey);
  }

  @Get()
  @RequireGlobalPositions(...OFFLINE_BACKFILL_READ_ROLES)
  list(
    @CurrentUser() actor: AuthenticatedUser,
    @Query() query: ListOfflinePaidBackfillsQueryDto
  ) {
    return this.backfills.list(actor.id, query);
  }

  @Get(":id")
  @RequireGlobalPositions(...OFFLINE_BACKFILL_READ_ROLES)
  getById(@CurrentUser() actor: AuthenticatedUser, @Param("id") id: string) {
    return this.backfills.getById(actor.id, id);
  }

  @Post()
  @RequireGlobalPositions(...OFFLINE_BACKFILL_CREATE_ROLES)
  create(
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: CreateOfflinePaidBackfillDto
  ) {
    return this.backfills.create(actor.id, body);
  }

  @Post(":id/withdraw")
  @RequireGlobalPositions(...OFFLINE_BACKFILL_CREATE_ROLES)
  withdraw(
    @CurrentUser() actor: AuthenticatedUser,
    @Param("id") id: string,
    @Body() body: WithdrawOfflinePaidBackfillDto = new WithdrawOfflinePaidBackfillDto()
  ) {
    return this.backfills.withdraw(actor.id, id, body);
  }

  @Patch(":id/draft")
  @RequireGlobalPositions(...OFFLINE_BACKFILL_CREATE_ROLES)
  updateDraft(
    @CurrentUser() actor: AuthenticatedUser,
    @Param("id") id: string,
    @Body() body: UpdateOfflinePaidBackfillDraftDto
  ) {
    return this.backfills.updateDraft(actor.id, id, body);
  }

  @Post(":id/cancel")
  @RequireGlobalPositions(...OFFLINE_BACKFILL_CREATE_ROLES)
  cancel(
    @CurrentUser() actor: AuthenticatedUser,
    @Param("id") id: string,
    @Body() body: CancelOfflinePaidBackfillDto = new CancelOfflinePaidBackfillDto()
  ) {
    return this.backfills.cancel(actor.id, id, body);
  }

  @Post(":id/resubmissions")
  @RequireGlobalPositions(...OFFLINE_BACKFILL_CREATE_ROLES)
  resubmit(
    @CurrentUser() actor: AuthenticatedUser,
    @Param("id") id: string,
    @Body() body: ResubmitOfflinePaidBackfillDto
  ) {
    return this.backfills.resubmit(actor.id, id, body);
  }

  @Post(":id/confirmations")
  @RequireGlobalPositions("finance_director")
  confirm(
    @CurrentUser() actor: AuthenticatedUser,
    @Param("id") id: string,
    @Body() body: ConfirmOfflinePaidBackfillDto
  ) {
    return this.backfills.confirm(actor.id, id, body);
  }

  @Post(":id/returns")
  @RequireGlobalPositions("finance_director")
  returnRecord(
    @CurrentUser() actor: AuthenticatedUser,
    @Param("id") id: string,
    @Body() body: ReturnOfflinePaidBackfillDto
  ) {
    return this.backfills.returnRecord(actor.id, id, body);
  }

  @Post(":id/reversals")
  @RequireGlobalPositions("comprehensive_director", "finance_director")
  reverse(
    @CurrentUser() actor: AuthenticatedUser,
    @Param("id") id: string,
    @Body() body: ReverseOfflinePaidBackfillDto
  ) {
    return this.backfills.reverse(actor.id, id, body);
  }
}
