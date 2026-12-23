import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  StreamableFile,
  UploadedFile,
  UseInterceptors
} from "@nestjs/common";
import type { AuthenticatedUser } from "../auth/auth.types";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequireGlobalPositions } from "../auth/decorators/require-positions.decorator";
import { BUSINESS_ENTRY_XLSX_MIME } from "../file/bounded-xlsx";
import {
  type DiskOrMemoryUploadedFile,
  FileInterceptor,
  readUploadedFileBuffer
} from "../file/uploaded-file";
import { CompanyHistoryExpenseService } from "./company-history-expense.service";
import {
  AbandonHistoryExpenseBatchDto,
  ActivateHistoryExpenseDto,
  ConfirmHistoryExpenseDto,
  CorrectHistoryExpenseRowDto,
  CreateHistoryExpenseBatchDto,
  PrecheckHistoryExpenseDto,
  ResubmitHistoryExpenseBatchDto,
  UpdateCompanyHistoryExpenseDraftRowDto,
  VerifyHistoryExpenseRowDto,
  WithdrawHistoryExpenseBatchDto
} from "./dto/history-expense.dto";

@Controller("company-entities/:companyEntityId/history-expenses")
export class CompanyHistoryExpenseController {
  constructor(private readonly historyExpenses: CompanyHistoryExpenseService) {}

  @Get("capability")
  @RequireGlobalPositions("comprehensive_director", "finance_staff", "finance_accountant", "finance_director", "chairman")
  capability(@Param("companyEntityId") companyEntityId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.historyExpenses.capability(companyEntityId, user.id);
  }

  @Get("ledger")
  @RequireGlobalPositions("comprehensive_director", "finance_staff", "finance_accountant", "finance_director", "chairman")
  ledger(@Param("companyEntityId") companyEntityId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.historyExpenses.ledger(companyEntityId, user.id);
  }

  @Get("excel-template")
  @RequireGlobalPositions("comprehensive_director", "finance_staff")
  async excelTemplate(@Param("companyEntityId") companyEntityId: string, @CurrentUser() user: AuthenticatedUser) {
    const { buffer, fileName } = await this.historyExpenses.excelTemplate(companyEntityId, user.id);
    return new StreamableFile(buffer, {
      type: BUSINESS_ENTRY_XLSX_MIME,
      disposition: `attachment; filename="history-expense.xlsx"; filename*=UTF-8''${encodeURIComponent(fileName)}`
    });
  }

  @Post("excel-precheck")
  @RequireGlobalPositions("comprehensive_director", "finance_staff")
  @UseInterceptors(FileInterceptor("file", { limits: { fileSize: 10 * 1024 * 1024 } }))
  precheckExcel(
    @Param("companyEntityId") companyEntityId: string,
    @CurrentUser() user: AuthenticatedUser,
    @UploadedFile() file: DiskOrMemoryUploadedFile | undefined
  ) {
    if (!file) throw new BadRequestException("请选择历史费用 Excel 文件");
    if (file.buffer) {
      return this.historyExpenses.precheckExcel(companyEntityId, user.id, {
        originalname: file.originalname,
        mimetype: file.mimetype,
        size: file.size,
        buffer: file.buffer
      });
    }
    return readUploadedFileBuffer(file).then((buffer) =>
      this.historyExpenses.precheckExcel(companyEntityId, user.id, {
        originalname: file.originalname,
        mimetype: file.mimetype,
        size: file.size,
        buffer
      })
    );
  }

  @Post("precheck")
  @RequireGlobalPositions("comprehensive_director", "finance_staff")
  precheck(
    @Param("companyEntityId") companyEntityId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: PrecheckHistoryExpenseDto
  ) {
    return this.historyExpenses.precheck(companyEntityId, user.id, body);
  }

  @Post("batches")
  @RequireGlobalPositions("comprehensive_director", "finance_staff")
  create(
    @Param("companyEntityId") companyEntityId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: CreateHistoryExpenseBatchDto
  ) {
    return this.historyExpenses.createBatch(companyEntityId, user.id, body);
  }

  @Get("batches")
  @RequireGlobalPositions("comprehensive_director", "finance_staff", "finance_accountant", "finance_director", "chairman")
  list(@Param("companyEntityId") companyEntityId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.historyExpenses.list(companyEntityId, user.id);
  }

  @Get("batches/:batchId")
  @RequireGlobalPositions("comprehensive_director", "finance_staff", "finance_accountant", "finance_director", "chairman")
  detail(
    @Param("companyEntityId") companyEntityId: string,
    @Param("batchId") batchId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.historyExpenses.detail(companyEntityId, batchId, user.id);
  }

  @Patch("batches/:batchId/rows/:rowId")
  @RequireGlobalPositions("finance_director")
  verifyRow(
    @Param("companyEntityId") companyEntityId: string,
    @Param("batchId") batchId: string,
    @Param("rowId") rowId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: VerifyHistoryExpenseRowDto
  ) {
    return this.historyExpenses.verifyRow(companyEntityId, batchId, rowId, user.id, body);
  }

  @Post("batches/:batchId/rows/:rowId/corrections")
  @RequireGlobalPositions("finance_director")
  correctRow(
    @Param("companyEntityId") companyEntityId: string,
    @Param("batchId") batchId: string,
    @Param("rowId") rowId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: CorrectHistoryExpenseRowDto
  ) {
    return this.historyExpenses.correctRow(companyEntityId, batchId, rowId, user.id, body);
  }

  @Post("batches/:batchId/confirmations")
  @RequireGlobalPositions("finance_director")
  confirm(
    @Param("companyEntityId") companyEntityId: string,
    @Param("batchId") batchId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: ConfirmHistoryExpenseDto
  ) {
    return this.historyExpenses.confirm(companyEntityId, batchId, user.id, body);
  }

  @Post("batches/:batchId/activation")
  @RequireGlobalPositions("finance_director")
  activate(
    @Param("companyEntityId") companyEntityId: string,
    @Param("batchId") batchId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: ActivateHistoryExpenseDto
  ) {
    return this.historyExpenses.activate(companyEntityId, batchId, user.id, body);
  }

  @Post("batches/:batchId/withdraw")
  @RequireGlobalPositions("comprehensive_director", "finance_staff")
  withdraw(
    @Param("companyEntityId") companyEntityId: string,
    @Param("batchId") batchId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body?: WithdrawHistoryExpenseBatchDto
  ) {
    return this.historyExpenses.withdraw(companyEntityId, batchId, user.id, body);
  }

  @Patch("batches/:batchId/draft-rows/:rowId")
  @RequireGlobalPositions("comprehensive_director", "finance_staff")
  updateDraftRow(
    @Param("companyEntityId") companyEntityId: string,
    @Param("batchId") batchId: string,
    @Param("rowId") rowId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: UpdateCompanyHistoryExpenseDraftRowDto
  ) {
    return this.historyExpenses.updateDraftRow(companyEntityId, batchId, rowId, user.id, body);
  }

  @Post("batches/:batchId/resubmit")
  @RequireGlobalPositions("comprehensive_director", "finance_staff")
  resubmit(
    @Param("companyEntityId") companyEntityId: string,
    @Param("batchId") batchId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body?: ResubmitHistoryExpenseBatchDto
  ) {
    return this.historyExpenses.resubmit(companyEntityId, batchId, user.id, body);
  }

  @Post("batches/:batchId/abandon")
  @RequireGlobalPositions("comprehensive_director", "finance_staff")
  abandon(
    @Param("companyEntityId") companyEntityId: string,
    @Param("batchId") batchId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body?: AbandonHistoryExpenseBatchDto
  ) {
    return this.historyExpenses.abandon(companyEntityId, batchId, user.id, body);
  }
}
