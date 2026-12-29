import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Optional,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  ServiceUnavailableException,
  StreamableFile,
  UploadedFile,
  UseInterceptors
} from "@nestjs/common";
import { IsIn, IsOptional, IsString, MaxLength } from "class-validator";
import { HISTORICAL_CONTRACT_TAKEOVER_READ_ROLE_KEYS } from "@jiangkong/shared-domain";
import type { AuthenticatedUser } from "../auth/auth.types";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequireScopedPositions } from "../auth/decorators/require-positions.decorator";
import { RequireProjectRole } from "../auth/decorators/require-project-role.decorator";
import { ServiceScopedAuth } from "../auth/decorators/service-scoped-auth.decorator";
import { recordValue } from "../contract-html-document/contract-html-document.types";
import {
  exportSimpleBill,
  importSimpleBill,
  SIMPLE_BILL_UPLOAD_LIMIT,
  SIMPLE_BILL_XLSX_MIME
} from "../contract-html-document/contract-simple-workbench-excel";
import { fileContentDisposition } from "../file/download-content-disposition";
import { type DiskOrMemoryUploadedFile, FileInterceptor } from "../file/uploaded-file";
import { ContractSimpleTakeoverCorrectionService } from "./contract-simple-takeover-correction.service";
import { ContractSimpleTakeoverService } from "./contract-simple-takeover.service";
import { normalizeNotionBill, simpleText } from "./contract-simple-takeover.types";
import {
  CashierRejectSimpleTakeoverDto,
  CashierSubmitSimpleTakeoverDto,
  ContractReviewRejectSimpleTakeoverDto,
  CreateSimpleTakeoverDto,
  ExportSimpleTakeoverBillDto,
  FinanceConfirmSimpleTakeoverDto,
  FinanceRejectSimpleTakeoverDto,
  SaveSimpleTakeoverDto,
  UpdateSimpleTakeoverHistoricalInvoicedDto,
  WithdrawSimpleTakeoverDto
} from "./dto/contract-simple-takeover.dto";
import {
  ReviewSimpleTakeoverOpeningPaidCorrectionDto,
  SubmitSimpleTakeoverOpeningPaidCorrectionDto
} from "./dto/simple-takeover-opening-paid-correction.dto";
import { stripUndefinedDtoFields } from "../validation/dto-input-helpers";

class AbandonSimpleTakeoverDto {
  @IsOptional()
  @IsIn(["delete_pristine_draft", "abandon_application"], { message: "不支持的历史合同接管清理方式" })
  action?: "delete_pristine_draft" | "abandon_application";

  @IsOptional()
  @IsString({ message: "放弃原因必须为文本" })
  @MaxLength(500, { message: "放弃原因不能超过 500 字" })
  reason?: string;
}

class ApproveSimpleTakeoverDto {
  @IsOptional()
  @IsString({ message: "当前登录密码必须为文本" })
  password?: string;

  @IsOptional()
  @IsString({ message: "当前登录密码必须为文本" })
  confirmationPassword?: string;

  @IsOptional()
  @IsString({ message: "自审原因必须为文本" })
  @MaxLength(500, { message: "自审原因不能超过 500 字" })
  selfReviewReason?: string;
}

@Controller("contract-takeovers/simple")
export class ContractSimpleTakeoverController {
  constructor(
    private readonly simpleTakeovers: ContractSimpleTakeoverService,
    @Optional()
    private readonly openingPaidCorrections?: ContractSimpleTakeoverCorrectionService
  ) {}

  private requireOpeningPaidCorrections() {
    if (!this.openingPaidCorrections) {
      throw new ServiceUnavailableException("历史合同期初已付更正服务尚未就绪，请稍后重试");
    }
    return this.openingPaidCorrections;
  }

  @Get()
  @RequireScopedPositions(...HISTORICAL_CONTRACT_TAKEOVER_READ_ROLE_KEYS, "super_admin")
  @ServiceScopedAuth("服务层按登录人可见项目与分项目接管读权限过滤历史合同简易接管列表")
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Query("projectId") projectId?: string,
    @Query("status") status?: string
  ) {
    return this.simpleTakeovers.list(user.id, { projectId, status });
  }

  @Post()
  @RequireProjectRole("contract.create")
  create(@CurrentUser() user: AuthenticatedUser, @Body() body: CreateSimpleTakeoverDto) {
    return this.simpleTakeovers.create(user.id, stripUndefinedDtoFields(body));
  }

  @Get("project-parties")
  @Header("Cache-Control", "no-store")
  @RequireScopedPositions(...HISTORICAL_CONTRACT_TAKEOVER_READ_ROLE_KEYS, "super_admin")
  getProjectParties(
    @CurrentUser() user: AuthenticatedUser,
    @Query("projectId") projectId = ""
  ) {
    return this.simpleTakeovers.getProjectParties(user.id, projectId);
  }

  @Get(":takeoverId")
  @Header("Cache-Control", "no-store")
  @RequireScopedPositions(...HISTORICAL_CONTRACT_TAKEOVER_READ_ROLE_KEYS, "super_admin")
  get(@Param("takeoverId", ParseUUIDPipe) takeoverId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.simpleTakeovers.get(takeoverId, user.id);
  }

  @Get(":takeoverId/tax-fact-revisions")
  @Header("Cache-Control", "no-store")
  @RequireScopedPositions(...HISTORICAL_CONTRACT_TAKEOVER_READ_ROLE_KEYS, "super_admin")
  listTaxFactRevisions(
    @Param("takeoverId", ParseUUIDPipe) takeoverId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.simpleTakeovers.listTaxFactRevisions(takeoverId, user.id);
  }

  @Put(":takeoverId")
  @RequireProjectRole("contract.create")
  save(
    @Param("takeoverId", ParseUUIDPipe) takeoverId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: SaveSimpleTakeoverDto
  ) {
    return this.simpleTakeovers.save(takeoverId, user.id, stripUndefinedDtoFields(body));
  }

  @Post(":takeoverId/files")
  @RequireProjectRole("contract.create")
  @UseInterceptors(FileInterceptor("file", { limits: { fileSize: Number(process.env.FILE_UPLOAD_MAX_BYTES ?? 104_857_600) } }))
  uploadFile(
    @Param("takeoverId", ParseUUIDPipe) takeoverId: string,
    @CurrentUser() user: AuthenticatedUser,
    @UploadedFile() file: DiskOrMemoryUploadedFile | undefined
  ) {
    return this.simpleTakeovers.uploadSignedScan(takeoverId, user.id, file);
  }

  @Delete(":takeoverId/files/:fileId")
  @RequireProjectRole("contract.create")
  removeFile(
    @Param("takeoverId", ParseUUIDPipe) takeoverId: string,
    @Param("fileId", ParseUUIDPipe) fileId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.simpleTakeovers.removeSignedScan(takeoverId, user.id, fileId);
  }

  @Get(":takeoverId/files/:fileId")
  @Header("Cache-Control", "no-store")
  @Header("X-Content-Type-Options", "nosniff")
  @RequireScopedPositions(...HISTORICAL_CONTRACT_TAKEOVER_READ_ROLE_KEYS, "super_admin")
  async readFile(
    @Param("takeoverId", ParseUUIDPipe) takeoverId: string,
    @Param("fileId", ParseUUIDPipe) fileId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Query("download") download?: string
  ) {
    const result = await this.simpleTakeovers.readSignedScan(takeoverId, user.id, fileId);
    return new StreamableFile(result.buffer, {
      type: result.mimeType,
      disposition: fileContentDisposition(result.fileName, download === "1" ? "attachment" : "inline")
    });
  }

  @Post(":takeoverId/bill/import-xlsx")
  @RequireProjectRole("contract.create")
  @UseInterceptors(FileInterceptor("file", { limits: { fileSize: SIMPLE_BILL_UPLOAD_LIMIT } }))
  async importBill(
    @Param("takeoverId", ParseUUIDPipe) takeoverId: string,
    @CurrentUser() user: AuthenticatedUser,
    @UploadedFile() file: DiskOrMemoryUploadedFile | undefined
  ) {
    await this.simpleTakeovers.assertCanImportBill(takeoverId, user.id);
    return { notionBill: await importSimpleBill(file) };
  }

  @Post(":takeoverId/bill/export-xlsx")
  @Header("Cache-Control", "no-store")
  @Header("X-Content-Type-Options", "nosniff")
  @RequireScopedPositions(...HISTORICAL_CONTRACT_TAKEOVER_READ_ROLE_KEYS, "super_admin")
  async exportBill(
    @Param("takeoverId", ParseUUIDPipe) takeoverId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() raw: ExportSimpleTakeoverBillDto
  ) {
    const snapshot = await this.simpleTakeovers.get(takeoverId, user.id);
    const body = recordValue(stripUndefinedDtoFields(raw));
    const bill = body.notionBill === undefined
      ? snapshot.notionBill
      : normalizeNotionBill(body.notionBill, snapshot.form.taxRatePercent);
    const name = Array.from(
      (simpleText(body.contractName) || snapshot.form.contractName)
        .replace(/[<>:"/\\|?*\p{Control}\p{Format}\p{Surrogate}]/gu, " ")
    ).slice(0, 100).join("");
    return new StreamableFile(await exportSimpleBill(bill), {
      type: SIMPLE_BILL_XLSX_MIME,
      disposition: fileContentDisposition(`${name || "历史合同"}-合同清单.xlsx`)
    });
  }

  @Post(":takeoverId/submit-review")
  @RequireProjectRole("contract.create")
  submitReview(@Param("takeoverId", ParseUUIDPipe) takeoverId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.simpleTakeovers.submitReview(takeoverId, user.id);
  }

  @Post(":takeoverId/withdraw")
  @RequireScopedPositions("contract_staff", "contract_director", "finance_staff", "finance_director")
  withdraw(
    @Param("takeoverId", ParseUUIDPipe) takeoverId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body?: WithdrawSimpleTakeoverDto
  ) {
    return this.simpleTakeovers.withdraw(
      takeoverId,
      user.id,
      stripUndefinedDtoFields(body) as WithdrawSimpleTakeoverDto | undefined
    );
  }

  @Post(":takeoverId/cashier-submit")
  @RequireProjectRole("contract.takeover.cashier.submit")
  cashierSubmit(
    @Param("takeoverId", ParseUUIDPipe) takeoverId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: CashierSubmitSimpleTakeoverDto
  ) {
    return this.simpleTakeovers.cashierSubmit(takeoverId, user.id, stripUndefinedDtoFields(body));
  }

  @Post(":takeoverId/cashier-reject")
  @RequireProjectRole("contract.takeover.cashier.submit")
  cashierReject(
    @Param("takeoverId", ParseUUIDPipe) takeoverId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: CashierRejectSimpleTakeoverDto
  ) {
    return this.simpleTakeovers.cashierReject(takeoverId, user.id, body.reason);
  }

  @Post(":takeoverId/finance-confirm")
  @RequireProjectRole("contract.takeover.finance_facts.confirm")
  financeConfirm(
    @Param("takeoverId", ParseUUIDPipe) takeoverId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body?: FinanceConfirmSimpleTakeoverDto
  ) {
    return this.simpleTakeovers.financeConfirm(takeoverId, user.id, stripUndefinedDtoFields(body));
  }

  @Patch(":takeoverId/historical-invoiced")
  @RequireScopedPositions("finance_accountant", "finance_director")
  updateHistoricalInvoiced(
    @Param("takeoverId", ParseUUIDPipe) takeoverId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: UpdateSimpleTakeoverHistoricalInvoicedDto
  ) {
    return this.simpleTakeovers.updateHistoricalInvoiced(
      takeoverId,
      user.id,
      stripUndefinedDtoFields(body) as UpdateSimpleTakeoverHistoricalInvoicedDto
    );
  }

  @Post(":takeoverId/finance-reject")
  @RequireProjectRole("contract.takeover.finance_facts.confirm")
  financeReject(
    @Param("takeoverId", ParseUUIDPipe) takeoverId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: FinanceRejectSimpleTakeoverDto
  ) {
    return this.simpleTakeovers.financeReject(takeoverId, user.id, stripUndefinedDtoFields(body) as FinanceRejectSimpleTakeoverDto);
  }

  @Post(":takeoverId/reject-review")
  @RequireProjectRole("contract.archive.confirm")
  rejectReview(
    @Param("takeoverId", ParseUUIDPipe) takeoverId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: ContractReviewRejectSimpleTakeoverDto
  ) {
    return this.simpleTakeovers.rejectReview(takeoverId, user.id, stripUndefinedDtoFields(body) as ContractReviewRejectSimpleTakeoverDto);
  }

  @Post(":takeoverId/approve-review")
  @RequireProjectRole("contract.archive.confirm")
  approveReview(
    @Param("takeoverId", ParseUUIDPipe) takeoverId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body?: ApproveSimpleTakeoverDto
  ) {
    return this.simpleTakeovers.approveReview(takeoverId, user.id, stripUndefinedDtoFields(body) as ApproveSimpleTakeoverDto);
  }

  @Post(":takeoverId/abandonment")
  @RequireScopedPositions("contract_staff", "contract_director", "super_admin")
  abandon(
    @Param("takeoverId", ParseUUIDPipe) takeoverId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: AbandonSimpleTakeoverDto
  ) {
    return this.simpleTakeovers.abandon(takeoverId, user.id, body);
  }

  @Get(":takeoverId/opening-paid-corrections")
  @Header("Cache-Control", "no-store")
  @RequireScopedPositions(...HISTORICAL_CONTRACT_TAKEOVER_READ_ROLE_KEYS, "super_admin")
  listOpeningPaidCorrections(
    @Param("takeoverId", ParseUUIDPipe) takeoverId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.requireOpeningPaidCorrections().list(takeoverId, user.id);
  }

  @Post(":takeoverId/opening-paid-corrections/files")
  @RequireScopedPositions("finance_staff", "finance_director")
  @UseInterceptors(
    FileInterceptor("file", {
      limits: { fileSize: Number(process.env.FILE_UPLOAD_MAX_BYTES ?? 104_857_600) }
    })
  )
  uploadOpeningPaidCorrectionFile(
    @Param("takeoverId", ParseUUIDPipe) takeoverId: string,
    @CurrentUser() user: AuthenticatedUser,
    @UploadedFile() file: DiskOrMemoryUploadedFile | undefined
  ) {
    return this.requireOpeningPaidCorrections().uploadAttachment(takeoverId, user.id, file);
  }

  @Get(":takeoverId/opening-paid-corrections/:correctionId/attachment")
  @Header("Cache-Control", "no-store")
  @Header("X-Content-Type-Options", "nosniff")
  @RequireScopedPositions(...HISTORICAL_CONTRACT_TAKEOVER_READ_ROLE_KEYS, "super_admin")
  async readOpeningPaidCorrectionAttachment(
    @Param("takeoverId", ParseUUIDPipe) takeoverId: string,
    @Param("correctionId", ParseUUIDPipe) correctionId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Query("download") download?: string
  ) {
    const result = await this.requireOpeningPaidCorrections().readAttachment(
      takeoverId,
      correctionId,
      user.id
    );
    return new StreamableFile(result.buffer, {
      type: result.mimeType,
      disposition: fileContentDisposition(
        result.fileName,
        download === "1" ? "attachment" : "inline"
      )
    });
  }

  @Post(":takeoverId/opening-paid-corrections")
  @RequireScopedPositions("finance_staff", "finance_director")
  submitOpeningPaidCorrection(
    @Param("takeoverId", ParseUUIDPipe) takeoverId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: SubmitSimpleTakeoverOpeningPaidCorrectionDto
  ) {
    return this.requireOpeningPaidCorrections().submit(
      takeoverId,
      user.id,
      stripUndefinedDtoFields(body) as SubmitSimpleTakeoverOpeningPaidCorrectionDto
    );
  }

  @Post(":takeoverId/opening-paid-corrections/:correctionId/review")
  @RequireScopedPositions("finance_director")
  reviewOpeningPaidCorrection(
    @Param("takeoverId", ParseUUIDPipe) takeoverId: string,
    @Param("correctionId", ParseUUIDPipe) correctionId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: ReviewSimpleTakeoverOpeningPaidCorrectionDto
  ) {
    return this.requireOpeningPaidCorrections().review(
      takeoverId,
      correctionId,
      user.id,
      stripUndefinedDtoFields(body) as ReviewSimpleTakeoverOpeningPaidCorrectionDto
    );
  }
}
