import { ContractClassificationPreflightService } from "./contract-classification-preflight.service";
import {
  createRequestAbortSignal,
  streamLedgerWorkbook,
  XLSX_MIME,
  type AbortableHttpRequest,
  type AbortableHttpResponse
} from "../core-flow/ledger-excel";
import { resolveStreamLedgerWatermark } from "../core-flow/business-ledger-export";
import { AuditService } from "../audit/audit.service";
import {
  CONTRACT_SETTLEMENT_LEDGER_EXPORT_ROLE_KEYS,
  chinaDateOnly
} from "@jiangkong/shared-domain";
import { approvalDateTime } from "../approval/approval-date";
import { PrismaService } from "../database/prisma.service";
import { formatMoneyCentsAsYuan } from "../money/decimal-money";
import { Controller, Get, Optional, Query, Req, Res } from "@nestjs/common";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequireScopedPositions } from "../auth/decorators/require-positions.decorator";
import { ServiceScopedAuth } from "../auth/decorators/service-scoped-auth.decorator";
import { LEDGER_READ_POSITION_KEYS } from "../auth/ledger-read-positions";
import type { AuthenticatedUser } from "../auth/auth.types";
import { DownloadAnomalyMonitorService } from "../security/download-anomaly-monitor.service";
import { ContractRelationshipLedgerService } from "./contract-relationship-ledger.service";
import { ContractRelationshipLedgerQueryDto } from "./dto/contract-relationship-ledger.dto";
@Controller("contract-relationship-ledger")
@RequireScopedPositions(...LEDGER_READ_POSITION_KEYS)
export class ContractRelationshipLedgerController {
  constructor(
    private readonly ledger: ContractRelationshipLedgerService,
    private readonly audit: AuditService,
    private readonly prisma: PrismaService,
    private readonly preflight: ContractClassificationPreflightService,
    @Optional() private readonly downloadAnomalyMonitor?: DownloadAnomalyMonitorService
  ) {}
  @Get("preflight") inspect(@CurrentUser() user:AuthenticatedUser,@Query("projectId") projectId:string){return this.preflight.inspect(user.id,projectId);}
  @Get()
  @ServiceScopedAuth("服务层按登录人可见项目与分项目角色严格过滤全口径合同关系台账")
  list(@CurrentUser() user: AuthenticatedUser, @Query() query: ContractRelationshipLedgerQueryDto) {
    return this.ledger.list(user.id, query);
  }
  @Get("export")
  @RequireScopedPositions(...CONTRACT_SETTLEMENT_LEDGER_EXPORT_ROLE_KEYS)
  @ServiceScopedAuth("服务层按登录人可见项目与分项目角色严格过滤并导出全口径合同关系台账")
  async export(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ContractRelationshipLedgerQueryDto,
    @Res({ passthrough: true }) response: AbortableHttpResponse & {
      set: (headers: Record<string, string>) => void;
    },
    @Req() request?: AbortableHttpRequest
  ) {
    const result = await this.ledger.list(user.id, query, { requireExportRole: true });
    const isContracts = (query.section ?? "contracts") === "contracts";
    const isSettlements = (query.section ?? "contracts") === "settlements";
    const isPayments = (query.section ?? "contracts") === "payments";
    const sourceModeLabel = (mode: string | undefined, relationship?: string) => {
      if (isPayments) {
        if (mode === "company_execution") return "我方实付";
        if (mode === "legacy_takeover") return "历史接管期初/明细";
        if (mode === "affiliate_payment") return "表外施工企业实付";
        if (mode === "proxy_execution") return "跨主体代付";
        if (mode === "temp_advance_conversion") return "暂付款转挂";
        return "—";
      }
      if (isSettlements) {
        if (mode === "legacy_takeover") return "历史接管期初";
        if (mode === "signed_settlement") return "已签结算";
        if (mode === "post_sign_record") return relationship === "owner" ? "业主结算" : "表外/对上补录";
        if (mode === "legacy_system_settlement") return "旧系统结算";
        return "—";
      }
      if (mode === "approved_new_contract") return "新签送审";
      if (mode === "post_sign_record") return "已签补录";
      if (mode === "legacy_takeover") return "历史接管";
      return "—";
    };
    const fileLabel = isContracts
      ? "全口径合同总台账"
      : isSettlements
        ? "全口径结算台账"
        : isPayments
          ? "合同付款台账"
          : "签约关系分类台账";
    const watermark = await resolveStreamLedgerWatermark(this.prisma, user.id, {
      name: user.name,
      phone: user.phone
    });
    await this.audit.record(this.prisma, {
      actorUserId: user.id,
      action: "contract.relationship_ledger.export",
      businessType: "contract_ledger",
      metadata: {
        section: query.section ?? "contracts",
        projectId: query.projectId ?? null,
        relationship: query.relationship ?? null,
        sourceMode: query.sourceMode ?? null,
        keyword: query.keyword ?? null,
        dateFrom: query.dateFrom ?? null,
        dateTo: query.dateTo ?? null,
        sort: query.sort ?? null,
        companyEntityId: query.companyEntityId ?? null,
        rows: result.rows.length,
        exportedRows: result.rows.length,
        readAt: result.readAt
      }
    });
    await this.downloadAnomalyMonitor
      ?.recordDownloadAndInspect({
        actorUserId: user.id,
        actorName: user.name,
        fileCount: 1,
        totalBytes: Math.max(4096, result.rows.length * 256),
        source: "ledger_export",
        targetLabel: `${fileLabel}（${result.rows.length} 行）`
      })
      .catch(() => undefined);
    const { signal, abort, dispose } = createRequestAbortSignal(request, response);
    try {
      const streamed = await streamLedgerWorkbook({
        signal,
        watermark,
        sheets: [
          {
            sheetName: fileLabel,
            totals: false,
            columns: [
              { header: "合同分类", key: "relationshipLabel" },
              { header: "入账来源", key: "sourceModeLabel" },
              { header: "业务编号/期间", key: "reference" },
              { header: "合同/业务名称", key: "name" },
              { header: "所属项目", key: "projectName" },
              { header: "甲方（签约/原债务主体）", key: "signingParty" },
              { header: "乙方（相对方）", key: "counterparty" },
              { header: "金额口径", key: "amountLabel" },
              { header: "有效金额（元）", key: "amount", kind: "number", numFmt: "#,##0.00" },
              { header: "原文书金额（元）", key: "documentAmount", kind: "number", numFmt: "#,##0.00" },
              { header: "状态", key: "statusLabel" },
              { header: "事实日期", key: "occurredDate" },
              { header: "实际付款方", key: "payer" },
              { header: "经营影响", key: "accountingEffect" },
              { header: "统计基准日", key: "asOf" },
              { header: "读取时间", key: "readAt" },
              { header: "分口径说明", key: "notice" }
            ],
            rows: result.rows.map((row) => ({
              ...row,
              sourceModeLabel: sourceModeLabel(row.sourceMode, row.relationship),
              amount:
                row.amountYuan ??
                (row.amountCents === null
                  ? "无固定总价"
                  : formatMoneyCentsAsYuan(BigInt(row.amountCents))),
              documentAmount:
                row.documentAmountYuan ??
                (row.documentAmountCents
                  ? formatMoneyCentsAsYuan(BigInt(row.documentAmountCents))
                  : ""),
              occurredDate: row.occurredAt ? chinaDateOnly(row.occurredAt) : "",
              asOf: result.asOf,
              payer: row.actualPayer ?? "不适用",
              readAt: approvalDateTime(new Date(result.readAt)),
              notice: result.notice
            }))
          }
        ]
      });
      void streamed.done.finally(dispose).catch(() => undefined);
      response.set({
        "Content-Type": XLSX_MIME,
        "Content-Disposition": `attachment; filename="contract-relationship-ledger.xlsx"; filename*=UTF-8''${encodeURIComponent(`${fileLabel}.xlsx`)}`
      });
      return streamed.file;
    } catch (error) {
      abort();
      dispose();
      throw error;
    }
  }

}
