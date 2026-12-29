import { RetryDutyNotificationDto } from "../approval/retry-duty-notification.dto";
import { CompanyTransferNotificationService } from "./company-transfer-notification.service";
import {
  createRequestAbortSignal,
  streamLedgerWorkbook,
  XLSX_MIME,
  type AbortableHttpRequest,
  type AbortableHttpResponse
} from "../core-flow/ledger-excel";
import { resolveStreamLedgerWatermark } from "../core-flow/business-ledger-export";
import { formatMoneyCentsAsYuan } from "../money/decimal-money";
import { AuditService } from "../audit/audit.service";
import { PrismaService } from "../database/prisma.service";
import { BadRequestException, Body, Controller, Get, Optional, Param, Patch, Post, Query, Req, Res, UploadedFile, UseInterceptors } from "@nestjs/common";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequireGlobalPositions } from "../auth/decorators/require-positions.decorator";
import { ServiceScopedAuth } from "../auth/decorators/service-scoped-auth.decorator";
import type { AuthenticatedUser } from "../auth/auth.types";
import { UploadPrivateFileDto } from "../file/dto/upload-private-file.dto";
import { FileInterceptor, resolveDiskUploadThresholdBytes, type DiskOrMemoryUploadedFile } from "../file/uploaded-file";
import { DownloadAnomalyMonitorService } from "../security/download-anomaly-monitor.service";
import { CompanyTransferService } from "./company-transfer.service";
import { CompanyTransferCorrectionService } from "./company-transfer-correction.service";
import { CompanyTransferReadService } from "./company-transfer-read.service";
import { CompanyTransferRegisteredExecutionService } from "./company-transfer-registered-execution.service";
import {
  AbandonCompanyTransferDto,
  CompanyTransferExportQueryDto,
  CompanyTransferListQueryDto,
  ConfirmOriginalDebtCorrectionDto,
  CreateCompanyTransferDto,
  DecideCompanyTransferDto,
  ExecuteCompanyTransferDto,
  ExecuteRegisteredCompanyTransferDto,
  RequestOriginalDebtCorrectionDto,
  ResubmitCompanyTransferDto,
  ReverseRegisteredCompanyTransferExecutionDto,
  UpdateCompanyTransferDraftDto,
  VoidCompanyTransferRemainingDto
} from "./dto/company-transfer.dto";
@Controller("company-transfers")
@ServiceScopedAuth("服务层按资金所属范围、全局/分项目财务与领导审批岗位校验公司互转全流程")
export class CompanyTransferController {
  constructor(
    private readonly service: CompanyTransferService,
    private readonly reader: CompanyTransferReadService,
    private readonly audit: AuditService,
    private readonly prisma: PrismaService,
    private readonly corrections: CompanyTransferCorrectionService,
    @Optional() private readonly notifications?: CompanyTransferNotificationService,
    @Optional() private readonly downloadAnomalyMonitor?: DownloadAnomalyMonitorService,
    @Optional() private readonly registeredExecutions?: CompanyTransferRegisteredExecutionService
  ) { }
  @Get() list(@CurrentUser() u: AuthenticatedUser, @Query() q: CompanyTransferListQueryDto) { return this.reader.list(u.id, q); }
  @Get("export") async export(
    @CurrentUser() u: AuthenticatedUser,
    @Query() q: CompanyTransferExportQueryDto,
    @Res({ passthrough: true }) response: AbortableHttpResponse & { set: (v: Record<string, string>) => void },
    @Req() request?: AbortableHttpRequest
  ) {
    const result = await this.reader.list(u.id, q, true), amount = (s: string) => formatMoneyCentsAsYuan(BigInt(s));
    const moneyColumn = { kind: "number" as const, numFmt: "#,##0.00" };
    const watermark = await resolveStreamLedgerWatermark(this.prisma, u.id, { name: u.name, phone: u.phone });
    await this.audit.record(this.prisma, { actorUserId: u.id, action: "company_transfer.export", businessType: "company_transfer", metadata: { projectId: q.projectId, companyId: q.companyId, asOf: result.asOf, exportedRows: result.rows.length, rows: result.rows.length } });
    await this.downloadAnomalyMonitor
      ?.recordDownloadAndInspect({
        actorUserId: u.id,
        actorName: u.name,
        fileCount: 1,
        totalBytes: Math.max(4096, result.rows.length * 256),
        source: "ledger_export",
        targetLabel: `公司互转台账（${result.rows.length} 行）`
      })
      .catch(() => undefined);
    const { signal, abort, dispose } = createRequestAbortSignal(request, response);
    try {
      const streamed = await streamLedgerWorkbook({
        signal,
        watermark,
        sheets: [
          {
            sheetName: "公司互转台账",
            totals: false,
            columns: [{ header: "申请编号", key: "code" }, { header: "类别", key: "kindLabel" }, { header: "转出公司", key: "sourceCompany" }, { header: "代还债务人", key: "repaymentDebtorCompany" }, { header: "转出归属", key: "sourceScope" }, { header: "转入公司", key: "destinationCompany" }, { header: "转入归属", key: "destinationScope" }, { header: "申请金额（元）", key: "amount", ...moneyColumn }, { header: "已出款（元）", key: "sent", ...moneyColumn }, { header: "已到账（元）", key: "received", ...moneyColumn }, { header: "已退回（元）", key: "returned", ...moneyColumn }, { header: "在途（元）", key: "transit", ...moneyColumn }, { header: "状态", key: "statusLabel" }, { header: "用途", key: "reason" }, { header: "基准日", key: "asOf" }],
            rows: result.rows.map(r => ({ ...r, amount: amount(r.amountCents), sent: amount(r.sentCents), received: amount(r.receivedCents), returned: amount(r.returnedCents), transit: amount(r.inTransitCents), asOf: result.asOf }))
          },
          {
            sheetName: "资金往来余额",
            totals: false,
            columns: [
              { header: "公司", key: "companyName" },
              { header: "资金归属", key: "scope" },
              { header: "互转资金净变化（元）", key: "cashChange", ...moneyColumn },
              { header: "在途（元）", key: "inTransit", ...moneyColumn },
              { header: "借款应收（元）", key: "receivable", ...moneyColumn },
              { header: "借款应还（元）", key: "payable", ...moneyColumn },
              { header: "代付应收（元）", key: "legacyReceivable", ...moneyColumn },
              { header: "代付应还（元）", key: "legacyPayable", ...moneyColumn },
              { header: "第三家代还应收（元）", key: "onBehalfReceivable", ...moneyColumn },
              { header: "第三家代还应还（元）", key: "onBehalfPayable", ...moneyColumn },
              { header: "基准日", key: "asOf" }
            ],
            rows: result.balances.map(b => ({
              companyName: b.companyName,
              scope: b.projectId ? result.projects.find(p => p.id === b.projectId)?.name ?? "项目资金" : "公司自有资金",
              cashChange: amount(b.cashChangeCents),
              inTransit: amount(b.inTransitCents),
              receivable: amount(b.receivableCents),
              payable: amount(b.payableCents),
              legacyReceivable: amount(b.legacyReceivableCents ?? "0"),
              legacyPayable: amount(b.legacyPayableCents ?? "0"),
              onBehalfReceivable: amount(b.onBehalfReceivableCents ?? "0"),
              onBehalfPayable: amount(b.onBehalfPayableCents ?? "0"),
              asOf: result.asOf
            }))
          },
          {
            sheetName: "已有往来归还余额",
            totals: false,
            columns: [
              { header: "原往来", key: "reference" },
              { header: "归还方公司", key: "sourceCompany" },
              { header: "收款方公司", key: "destinationCompany" },
              { header: "基准日未清（元）", key: "remaining", ...moneyColumn },
              { header: "当前可申请（元）", key: "available", ...moneyColumn },
              { header: "基准日", key: "asOf" }
            ],
            rows: result.legacyOptions.map(r => ({
              reference: r.reference,
              sourceCompany: result.companies.find(c => c.id === r.sourceCompanyId)?.name ?? "原公司",
              destinationCompany: result.companies.find(c => c.id === r.destinationCompanyId)?.name ?? "原公司",
              remaining: amount(r.remainingCents),
              available: amount(r.availableCents),
              asOf: result.asOf
            }))
          }
        ]
      });
      void streamed.done.finally(dispose).catch(() => undefined);
      response.set({ "Content-Type": XLSX_MIME, "Content-Disposition": "attachment; filename=company-transfers.xlsx" });
      return streamed.file;
    } catch (error) {
      abort();
      dispose();
      throw error;
    }
  }
  @Get(":id")
  detail(@CurrentUser() actor: AuthenticatedUser, @Param("id") id: string) {
    return this.reader.detail(actor.id, id);
  }
  @Get(":id/banks") banks(@CurrentUser() u: AuthenticatedUser, @Param("id") id: string, @Query("kind") kind: string) { return this.reader.banks(u.id, id, kind); }
  @Get(":id/duty-sms")
  async dutySmsStatus(@CurrentUser() actor: AuthenticatedUser, @Param("id") id: string) {
    return {notices:await this.notifications?.notificationStatus(id,actor.id)??[]};
  }
  @Post(":id/duty-sms/retry")
  retryDutySms(@CurrentUser() actor: AuthenticatedUser, @Param("id") id: string, @Body() input: RetryDutyNotificationDto) {
    if(!this.notifications)throw new BadRequestException("短信通知暂不可用");
    return this.notifications.retry(id,actor.id,input.attemptId);
  }
  @Post("evidence-file-uploads")
  @UseInterceptors(
    FileInterceptor("file", {
      limits: {
        fileSize: Number(process.env.FILE_UPLOAD_MAX_BYTES ?? 104_857_600)
      },
      diskThresholdBytes: resolveDiskUploadThresholdBytes()
    })
  )
  uploadEvidenceFile(
    @CurrentUser() u: AuthenticatedUser,
    @UploadedFile() file: DiskOrMemoryUploadedFile | undefined,
    @Body() body: UploadPrivateFileDto = new UploadPrivateFileDto()
  ) {
    return this.service.uploadEvidenceFile(u.id, file, body?.idempotencyKey);
  }
  @Post() create(@CurrentUser() u: AuthenticatedUser, @Body() b: CreateCompanyTransferDto) { return this.service.create(u.id, b); }
  @Patch(":id/draft") updateDraft(@CurrentUser() u: AuthenticatedUser, @Param("id") id: string, @Body() b: UpdateCompanyTransferDraftDto) { return this.service.updateDraft(u.id, id, b); }
  @Post(":id/resubmit") resubmit(@CurrentUser() u: AuthenticatedUser, @Param("id") id: string, @Body() b: ResubmitCompanyTransferDto = {}) { return this.service.resubmit(u.id, id, b); }
  @Post(":id/abandon") abandon(@CurrentUser() u: AuthenticatedUser, @Param("id") id: string, @Body() b: AbandonCompanyTransferDto = {}) { return this.service.abandon(u.id, id, b); }
  @Post(":id/decision") decide(@CurrentUser() u: AuthenticatedUser, @Param("id") id: string, @Body() b: DecideCompanyTransferDto) { return this.service.decide(u.id, id, b); }
  @Post(":id/events") execute(@CurrentUser() u: AuthenticatedUser, @Param("id") id: string, @Body() b: ExecuteCompanyTransferDto) { return this.service.execute(u.id, id, b); }
  @Get(":id/registered-execution-context")
  @RequireGlobalPositions("finance_staff", "finance_director")
  registeredExecutionContext(@CurrentUser() u: AuthenticatedUser, @Param("id") id: string) {
    if (!this.registeredExecutions) throw new BadRequestException("公司互转实付服务暂不可用");
    return this.registeredExecutions.getContext(u.id, id);
  }
  @Post(":id/registered-executions/voucher-uploads")
  @RequireGlobalPositions("finance_staff", "finance_director")
  @UseInterceptors(
    FileInterceptor("file", {
      limits: {
        fileSize: Number(process.env.FILE_UPLOAD_MAX_BYTES ?? 104_857_600)
      }
    })
  )
  uploadRegisteredExecutionVoucher(
    @CurrentUser() u: AuthenticatedUser,
    @Param("id") id: string,
    @UploadedFile() file: DiskOrMemoryUploadedFile | undefined,
    @Body() body: UploadPrivateFileDto = new UploadPrivateFileDto()
  ) {
    if (!this.registeredExecutions) throw new BadRequestException("公司互转实付服务暂不可用");
    return this.registeredExecutions.uploadVoucherFile(u.id, id, file, body?.idempotencyKey);
  }
  @Post(":id/registered-executions")
  @RequireGlobalPositions("finance_staff", "finance_director")
  executeRegistered(
    @CurrentUser() u: AuthenticatedUser,
    @Param("id") id: string,
    @Body() body: ExecuteRegisteredCompanyTransferDto
  ) {
    if (!this.registeredExecutions) throw new BadRequestException("公司互转实付服务暂不可用");
    return this.registeredExecutions.execute(u.id, id, body);
  }
  @Post(":id/void-remaining")
  @RequireGlobalPositions("finance_staff", "finance_director")
  voidRemaining(
    @CurrentUser() u: AuthenticatedUser,
    @Param("id") id: string,
    @Body() body: VoidCompanyTransferRemainingDto
  ) {
    if (!this.registeredExecutions) throw new BadRequestException("公司互转实付服务暂不可用");
    return this.registeredExecutions.voidRemaining(u.id, id, body);
  }
  @Post(":id/registered-executions/:executionId/reversal")
  @RequireGlobalPositions("finance_director")
  reverseRegisteredExecution(
    @CurrentUser() u: AuthenticatedUser,
    @Param("id") id: string,
    @Param("executionId") executionId: string,
    @Body() body: ReverseRegisteredCompanyTransferExecutionDto
  ) {
    if (!this.registeredExecutions) throw new BadRequestException("公司互转实付服务暂不可用");
    return this.registeredExecutions.reverse(u.id, id, executionId, body);
  }
  @Get(":id/events/:eventId/original-debt-corrections")
  readOriginalDebtCorrections(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Param("eventId") eventId: string,
    @Query("idempotencyKey") key?: string) { return this.corrections.read(user.id, id, eventId, key); }
  @Post(":id/events/:eventId/original-debt-corrections")
  requestOriginalDebtCorrection(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Param("eventId") eventId: string,
    @Body() body: RequestOriginalDebtCorrectionDto) { return this.corrections.request(user.id, id, eventId, body); }
  @Post(":id/events/:eventId/original-debt-corrections/:correctionId/confirm")
  confirmOriginalDebtCorrection(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Param("eventId") eventId: string,
    @Param("correctionId") correctionId: string, @Body() body: ConfirmOriginalDebtCorrectionDto) {
    return this.corrections.confirm(user.id, id, eventId, correctionId, body);
  }
}
