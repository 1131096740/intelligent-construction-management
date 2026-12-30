import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Optional
} from "@nestjs/common";
import {
  PROJECT_OVERVIEW_READ_ROLE_KEYS,
  SENSITIVE_LEDGER_READ_ROLE_KEYS,
  canPerform,
  chinaDateOnly,
  classifyPaymentRequestForWorkbench,
  classifyPendingConfirmPaymentForWorkbench,
  downstreamContractRelationship,
  formatPaymentCentsDisplay,
  isPaymentWorkbenchBucket,
  isPaymentWorkbenchRelationship,
  isPaymentWorkbenchStageFilter,
  matchesPaymentWorkbenchStageFilter,
  paymentWorkbenchRelationshipLabel,
  paymentWorkbenchSourceModeLabel,
  paymentWorkbenchStageLabel,
  type PaymentLedgerCategoryCounts,
  type PaymentLedgerCrossCountsResponse,
  type PaymentLedgerInProgressStageCounts,
  type PaymentLedgerPaidCrossCount,
  type PaymentWorkbenchBucket,
  type PaymentWorkbenchRelationship,
  type PaymentWorkbenchStageFilter,
  type PaymentWorkbenchUnifiedResponse,
  type PaymentWorkbenchUnifiedRow,
  type PaymentWorkbenchUnifiedStageCounts,
  type PaymentWorkbenchUnifiedViewCounts,
  type RoleKey
} from "@jiangkong/shared-domain";
import { loadActiveApprovalSummaries } from "../approval/active-approval-summary";
import {
  resolveRoleHolderNamesBatch,
  type RoleHolderLookupRequest
} from "../approval/pending-handler-display";
import { AuditService } from "../audit/audit.service";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import {
  hasSensitiveLedgerReadRole,
  sensitiveBusinessReadAllowedBatch
} from "../auth/sensitive-business-read";
import { canReadDraftRecord } from "../common/draft-visibility";
import { watermarkExportedExcelBuffer } from "../common/export-watermark";
import { ContractRelationshipLedgerService } from "../contract-ledger/contract-relationship-ledger.service";
import {
  buildLedgerWorkbook,
  LEDGER_DATE_FORMAT,
  LEDGER_MONEY_FORMAT,
  shanghaiDateStamp,
  type LedgerExcelColumn
} from "../core-flow/ledger-excel";
import { resolveLedgerExportColumns } from "../core-flow/ledger-export-query";
import { PrismaService } from "../database/prisma.service";
import { formatMoneyCentsAsPlainYuan, moneyCentsToApi } from "../money/decimal-money";
import { DownloadAnomalyMonitorService } from "../security/download-anomaly-monitor.service";
import type {
  PaymentWorkbenchUnifiedExportQueryDto,
  PaymentWorkbenchUnifiedQueryDto
} from "./dto/payment-workbench-unified.dto";
import { loadSignedSettlementPaymentBasis } from "./signed-settlement-payment-capacity";

const SENSITIVE_LEDGER_ROLES = new Set<RoleKey>(SENSITIVE_LEDGER_READ_ROLE_KEYS);
const PROJECT_OVERVIEW_ROLES = new Set<RoleKey>(
  PROJECT_OVERVIEW_READ_ROLE_KEYS.filter((role) => role !== "super_admin")
);

interface InternalPaymentWorkbenchRow extends PaymentWorkbenchUnifiedRow {
  sortAmountCents: bigint | null;
}

interface ParsedUnifiedFilters {
  requestedView: PaymentWorkbenchBucket | null;
  effectiveView: PaymentWorkbenchBucket;
  relationship?: PaymentWorkbenchRelationship;
  stage?: PaymentWorkbenchStageFilter;
  projectId?: string;
  keyword: string;
  fromBoundary: Date | null;
  toBoundary: Date | null;
  sort: string;
  page: number;
  pageSize: number;
}

interface ProjectInfo {
  id: string;
  name: string;
  contractingMode: string | null;
}

function emptyCategoryCounts(): PaymentLedgerCategoryCounts {
  return { inside: 0, outside: 0, non_contract: 0 };
}

function emptyPaidCrossCount(canReadLedger: boolean): PaymentLedgerPaidCrossCount {
  return {
    canReadLedger,
    paidTotal: 0,
    paidByCategory: emptyCategoryCounts(),
    unclassifiedCount: 0
  };
}

function emptyInProgressStageCounts(): PaymentLedgerInProgressStageCounts {
  return {
    in_approval: 0,
    approved_pending_payment: 0,
    partially_paid: 0,
    pending_confirm: 0
  };
}

function parseStrictDateBoundary(
  raw: string | undefined,
  endOfDay: boolean,
  label: string
): Date | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(trimmed)) {
    throw new BadRequestException(`${label}格式不正确`);
  }
  const suffix = endOfDay ? "T23:59:59.999+08:00" : "T00:00:00.000+08:00";
  const parsed = new Date(`${trimmed}${suffix}`);
  if (
    Number.isNaN(parsed.getTime()) ||
    new Date(`${trimmed}T00:00:00Z`).toISOString().slice(0, 10) !== trimmed
  ) {
    throw new BadRequestException(`${label}无效`);
  }
  return parsed;
}

function formatHandlerNames(names: readonly string[], suffix: string): string {
  const cleaned = names.map((n) => n.trim()).filter(Boolean);
  if (!cleaned.length) return suffix;
  return `${cleaned.join("、")}（${suffix}）`;
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  return value as Record<string, unknown>;
}

function asNonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function parseDraftAmountCents(payload: Record<string, unknown>, amountText: string | null): bigint | null {
  const rawCents = payload.requestedAmountCents ?? payload.amountCents;
  if (typeof rawCents === "bigint") return rawCents >= 0n ? rawCents : null;
  if (typeof rawCents === "string" && /^\d+$/u.test(rawCents.trim())) {
    return BigInt(rawCents.trim());
  }
  const rawYuan =
    payload.requestedAmountYuan ??
    payload.requestedAmount ??
    payload.amountYuan ??
    payload.amount ??
    amountText;
  if (typeof rawYuan === "number" && Number.isFinite(rawYuan) && rawYuan >= 0) {
    return BigInt(Math.round(rawYuan * 100));
  }
  if (typeof rawYuan === "string") {
    const cleaned = rawYuan.replace(/[¥,\s元]/gu, "").trim();
    if (/^\d+(?:\.\d{1,2})?$/u.test(cleaned)) {
      const [intPart, fracPart = ""] = cleaned.split(".");
      return BigInt(intPart) * 100n + BigInt(fracPart.padEnd(2, "0"));
    }
  }
  return null;
}

function extractReturnReason(metadata: unknown): string | null {
  const meta = asRecord(metadata);
  for (const key of ["reason", "comment", "note", "returnReason", "rejectReason", "withdrawReason"]) {
    const candidate = asNonEmptyString(meta[key]);
    if (candidate) return candidate;
  }
  return null;
}

const WORKBENCH_EXPORT_COLUMN_ALIASES: Readonly<Record<string, readonly string[]>> = Object.freeze({
  relationship: ["relationshipLabel"],
  sourceMode: ["sourceModeLabel"],
  payableAmountCents: ["payableAmountNumeric"],
  amountDisplay: ["payableAmountNumeric"],
  paidAmountCents: ["paidAmountNumeric"],
  remainingAmountCents: ["remainingAmountNumeric"],
  statusLabel: ["statusLabel", "stageLabel", "currentHandlerLabel"]
});

function expandRequestedExportColumns(
  rawColumns: string | string[] | undefined
): string[] | undefined {
  const joined = Array.isArray(rawColumns)
    ? rawColumns.join(",")
    : typeof rawColumns === "string"
      ? rawColumns.trim()
      : "";
  if (!joined) return undefined;
  const expanded: string[] = [];
  for (const token of joined.split(",")) {
    const key = token.trim();
    if (!key) continue;
    const mapped = WORKBENCH_EXPORT_COLUMN_ALIASES[key];
    if (mapped) {
      expanded.push(...mapped);
    } else {
      expanded.push(key);
    }
  }
  return expanded.length ? [...new Set(expanded)] : undefined;
}

/**
 * 付款工作台统一聚合服务（方案 B 第 2 期）。
 *
 * - 一次收口付款申请（`PaymentRequest`，含资金计划子付款与 `#1009` 短结/整单作废）、
 *   云端表单草稿（`UserFormDraft`）及 3 类原两头漏的待确认实付/更正
 *   （`ProjectAffiliatePaymentFact`、`ContractProxyExecution`、`PaymentExecutionCorrection`）；
 * - 严守敏感台账隔离红线：无 `ledger_payment` 权的 4 个发起岗仅看本人发起/草稿/直接参与单据，
 *   且 `paidLedgerCrossCount.canReadLedger = false`；
 * - 严格执行 P1（1A 迁出）：全额付清且无未决退款的申请单彻底退出工作台，实付事实落台账；
 * - 与 `ContractRelationshipLedgerService(section="payments")` 100% 同源对账计数。
 */
@Injectable()
export class PaymentWorkbenchUnifiedService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly visibility: ProjectVisibilityService,
    private readonly relationshipLedger: ContractRelationshipLedgerService,
    @Optional() private readonly audit?: AuditService,
    @Optional() private readonly downloadAnomalyMonitor?: DownloadAnomalyMonitorService
  ) {}

  async listUnified(
    actorUserId: string,
    query: PaymentWorkbenchUnifiedQueryDto = {}
  ): Promise<PaymentWorkbenchUnifiedResponse> {
    const filters = this.parseFilters(query);
    const visibleProjectIds = await this.visibility.visibleProjectIds(actorUserId);
    if (filters.projectId && !visibleProjectIds.includes(filters.projectId)) {
      throw new ForbiddenException("当前账号无权查看该项目的付款工作台");
    }
    const scopedProjectIds = filters.projectId ? [filters.projectId] : visibleProjectIds;
    const roleKeysByProject = scopedProjectIds.length
      ? await this.visibility.effectiveRoleKeysByProject(actorUserId, scopedProjectIds)
      : new Map<string, RoleKey[]>();
    const canReadLedger = this.hasSensitiveLedgerAuthority(scopedProjectIds, roleKeysByProject);

    const [allRows, paidLedgerCrossCount] = await Promise.all([
      this.loadUnifiedRows(
        actorUserId,
        scopedProjectIds,
        visibleProjectIds,
        roleKeysByProject,
        filters.projectId
      ),
      canReadLedger
        ? this.computePaidCrossCount(actorUserId, filters.projectId)
        : Promise.resolve(emptyPaidCrossCount(false))
    ]);

    const scopedRows = this.applyNonViewFilters(allRows, filters);
    const { viewCounts, stageCounts } = this.computeCounts(scopedRows);
    const matchedRows = this.applyViewAndStageFilters(scopedRows, filters);
    const sortedRows = this.sortRows(matchedRows, filters.sort);

    const start = (filters.page - 1) * filters.pageSize;
    const pagedRows = sortedRows
      .slice(start, start + filters.pageSize)
      .map((row) => this.stripInternalFields(row));

    return {
      items: pagedRows,
      meta: {
        page: filters.page,
        pageSize: filters.pageSize,
        total: sortedRows.length,
        totalPages: Math.ceil(sortedRows.length / filters.pageSize)
      },
      viewCounts,
      stageCounts,
      paidLedgerCrossCount
    };
  }

  async getLedgerCrossCounts(
    actorUserId: string,
    projectId?: string
  ): Promise<PaymentLedgerCrossCountsResponse> {
    const normalizedProjectId = projectId?.trim() || undefined;
    const visibleProjectIds = await this.visibility.visibleProjectIds(actorUserId);
    if (normalizedProjectId && !visibleProjectIds.includes(normalizedProjectId)) {
      throw new ForbiddenException("当前账号无权查看该项目的付款对账计数");
    }
    const scopedProjectIds = normalizedProjectId ? [normalizedProjectId] : visibleProjectIds;
    const roleKeysByProject = scopedProjectIds.length
      ? await this.visibility.effectiveRoleKeysByProject(actorUserId, scopedProjectIds)
      : new Map<string, RoleKey[]>();

    const authorizedProjectIds = scopedProjectIds.filter((id) =>
      (roleKeysByProject.get(id) ?? []).some((role) => SENSITIVE_LEDGER_ROLES.has(role))
    );
    if ((normalizedProjectId || scopedProjectIds.length > 0) && authorizedProjectIds.length === 0) {
      throw new ForbiddenException("当前岗位无权查看合同付款台账对账计数");
    }

    const [paidCrossCount, allRows] = await Promise.all([
      authorizedProjectIds.length
        ? this.computePaidCrossCount(actorUserId, normalizedProjectId)
        : Promise.resolve(emptyPaidCrossCount(true)),
      authorizedProjectIds.length
        ? this.loadUnifiedRows(
            actorUserId,
            authorizedProjectIds,
            visibleProjectIds,
            roleKeysByProject,
            normalizedProjectId
          )
        : Promise.resolve<InternalPaymentWorkbenchRow[]>([])
    ]);

    const inProgressByStage = emptyInProgressStageCounts();
    let inProgressTotal = 0;
    for (const row of allRows) {
      if (row.bucket !== "in_progress") continue;
      inProgressTotal += 1;
      if (row.stage === "in_approval") {
        inProgressByStage.in_approval += 1;
      } else if (row.stage === "pending_confirm") {
        inProgressByStage.pending_confirm += 1;
      } else if (
        row.stage === "partially_paid" ||
        (row.stage === "paused" && BigInt(row.paidAmountCents) > 0n)
      ) {
        inProgressByStage.partially_paid += 1;
      } else {
        inProgressByStage.approved_pending_payment += 1;
      }
    }

    return {
      paidTotal: paidCrossCount.paidTotal,
      paidByCategory: paidCrossCount.paidByCategory,
      unclassifiedCount: paidCrossCount.unclassifiedCount,
      inProgressTotal,
      inProgressByStage
    };
  }

  async exportUnified(
    actorUserId: string,
    query: PaymentWorkbenchUnifiedExportQueryDto = {}
  ): Promise<{ fileName: string; buffer: Buffer; exportedRows: number }> {
    const filters = this.parseFilters(query);
    const visibleProjectIds = await this.visibility.visibleProjectIds(actorUserId);
    if (filters.projectId && !visibleProjectIds.includes(filters.projectId)) {
      throw new ForbiddenException("当前账号无权导出该项目的付款工作台");
    }
    const candidateProjectIds = filters.projectId ? [filters.projectId] : visibleProjectIds;
    const roleKeysByProject = candidateProjectIds.length
      ? await this.visibility.effectiveRoleKeysByProject(actorUserId, candidateProjectIds)
      : new Map<string, RoleKey[]>();
    const exportableProjectIds = candidateProjectIds.filter((id) =>
      (roleKeysByProject.get(id) ?? []).some((role) => SENSITIVE_LEDGER_ROLES.has(role))
    );
    if (candidateProjectIds.length > 0 && exportableProjectIds.length === 0) {
      throw new ForbiddenException("当前账号缺少导出所选项目付款工作台的岗位权限");
    }

    const allRows = await this.loadUnifiedRows(
      actorUserId,
      exportableProjectIds,
      visibleProjectIds,
      roleKeysByProject,
      filters.projectId
    );
    const scopedRows = this.applyNonViewFilters(allRows, filters);
    const matchedRows = this.applyViewAndStageFilters(scopedRows, filters);
    const sortedRows = this.sortRows(matchedRows, filters.sort);

    const viewLabelMap: Record<PaymentWorkbenchBucket, string> = {
      in_progress: "办理中",
      my_drafts: "我的草稿",
      returned_for_revision: "退回待修改",
      ended: "已结束作废"
    };
    const sheetLabel = `付款工作台-${viewLabelMap[filters.effectiveView]}`;

    const columns: LedgerExcelColumn<Record<string, unknown>>[] = [
      { header: "合同分类", key: "relationshipLabel", width: 22 },
      { header: "业务来源", key: "sourceModeLabel", width: 16 },
      { header: "业务编号", key: "code", width: 22, required: true },
      { header: "付款事由/摘要", key: "title", width: 30, required: true },
      { header: "所属项目", key: "projectName", width: 24, required: true },
      { header: "关联合同", key: "contractNo", width: 26 },
      { header: "付款方（签约主体）", key: "signingParty", width: 24 },
      { header: "收款方（相对方）", key: "payeeName", width: 24 },
      {
        header: "申请/批复金额（元）",
        key: "payableAmountNumeric",
        width: 18,
        kind: "number",
        numFmt: LEDGER_MONEY_FORMAT
      },
      {
        header: "已实付金额（元）",
        key: "paidAmountNumeric",
        width: 18,
        kind: "number",
        numFmt: LEDGER_MONEY_FORMAT
      },
      {
        header: "剩余待付金额（元）",
        key: "remainingAmountNumeric",
        width: 18,
        kind: "number",
        numFmt: LEDGER_MONEY_FORMAT
      },
      { header: "付款进度/短结说明", key: "paymentProgressSummary", width: 30 },
      { header: "当前状态", key: "statusLabel", width: 20 },
      { header: "办理阶段", key: "stageLabel", width: 16 },
      { header: "当前待办人", key: "currentHandlerLabel", width: 24 },
      { header: "退回/作废原因", key: "returnReason", width: 28 },
      { header: "经办人", key: "ownerName", width: 16 },
      { header: "创建时间", key: "createdAt", width: 18, kind: "date", numFmt: LEDGER_DATE_FORMAT },
      { header: "更新时间", key: "updatedAt", width: 18, kind: "date", numFmt: LEDGER_DATE_FORMAT }
    ];

    const exportRows = sortedRows.map((row) => ({
      relationshipLabel: row.relationshipLabel,
      sourceModeLabel: row.sourceModeLabel,
      code: row.code,
      title: row.title,
      projectName: row.projectName,
      contractNo: row.contractNo ?? "-",
      signingParty: row.signingParty,
      payeeName: row.payeeName,
      payableAmountNumeric:
        row.payableAmountCents !== null
          ? formatMoneyCentsAsPlainYuan(BigInt(row.payableAmountCents))
          : row.amountDisplay,
      paidAmountNumeric: formatMoneyCentsAsPlainYuan(BigInt(row.paidAmountCents)),
      remainingAmountNumeric: formatMoneyCentsAsPlainYuan(BigInt(row.remainingAmountCents)),
      paymentProgressSummary: row.paymentProgressSummary ?? "-",
      statusLabel: row.statusLabel,
      stageLabel: row.stageLabel,
      currentHandlerLabel: row.currentHandlerLabel || "-",
      returnReason: row.returnReason || "-",
      ownerName: row.ownerName,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt
    }));

    const selectedColumns = resolveLedgerExportColumns(
      columns,
      expandRequestedExportColumns(query.columns)
    );

    const rawBuffer = await buildLedgerWorkbook({
      sheetName: sheetLabel,
      columns: selectedColumns,
      rows: exportRows,
      totals: false,
      print: { landscape: true }
    });
    const buffer = await watermarkExportedExcelBuffer(this.prisma, actorUserId, rawBuffer);
    const fileName = `${sheetLabel}-${shanghaiDateStamp()}.xlsx`;

    await this.audit?.record(this.prisma, {
      actorUserId,
      action: "payment.workbench_unified.export",
      businessType: "payment_ledger",
      metadata: {
        view: filters.effectiveView,
        relationship: filters.relationship ?? null,
        stage: filters.stage ?? null,
        projectId: filters.projectId ?? null,
        keyword: filters.keyword || null,
        dateFrom: query.dateFrom ?? null,
        dateTo: query.dateTo ?? null,
        exportedColumns: selectedColumns.map((column) => String(column.key)),
        exportedRows: exportRows.length
      }
    });

    await this.downloadAnomalyMonitor
      ?.recordDownloadAndInspect({
        actorUserId,
        fileCount: 1,
        totalBytes: buffer.length,
        source: "ledger_export",
        targetLabel: `${sheetLabel}（${exportRows.length} 行）`
      })
      .catch(() => undefined);

    return {
      fileName,
      buffer,
      exportedRows: exportRows.length
    };
  }

  private hasSensitiveLedgerAuthority(
    scopedProjectIds: readonly string[],
    roleKeysByProject: Map<string, RoleKey[]>
  ): boolean {
    return scopedProjectIds.some((projectId) =>
      (roleKeysByProject.get(projectId) ?? []).some((role) => SENSITIVE_LEDGER_ROLES.has(role))
    );
  }

  private parseFilters(query: PaymentWorkbenchUnifiedQueryDto): ParsedUnifiedFilters {
    const rawView = query.view?.trim();
    if (rawView && !isPaymentWorkbenchBucket(rawView)) {
      throw new BadRequestException("付款工作台视图参数不正确");
    }
    const requestedView = rawView ? (rawView as PaymentWorkbenchBucket) : null;

    const rawRelationship = query.relationship?.trim();
    if (rawRelationship && !isPaymentWorkbenchRelationship(rawRelationship)) {
      throw new BadRequestException("合同分类筛选参数不正确");
    }

    const rawStage = query.stage?.trim();
    if (rawStage && !isPaymentWorkbenchStageFilter(rawStage)) {
      throw new BadRequestException("办理阶段筛选参数不正确");
    }
    const stage = rawStage ? (rawStage as PaymentWorkbenchStageFilter) : undefined;

    const effectiveView: PaymentWorkbenchBucket =
      requestedView ??
      (stage === "returned_for_revision" ? "returned_for_revision" : "in_progress");

    const fromBoundary = parseStrictDateBoundary(query.dateFrom, false, "开始日期");
    const toBoundary = parseStrictDateBoundary(query.dateTo, true, "结束日期");
    if (fromBoundary && toBoundary && fromBoundary.getTime() > toBoundary.getTime()) {
      throw new BadRequestException("开始日期不能晚于结束日期");
    }

    const parsedPage = Number(query.page ?? 1);
    const page = Number.isFinite(parsedPage) ? Math.max(1, Math.trunc(parsedPage)) : 1;
    const parsedPageSize = Number(query.pageSize ?? 20);
    const pageSize = Number.isFinite(parsedPageSize)
      ? Math.min(100, Math.max(1, Math.trunc(parsedPageSize)))
      : 20;

    return {
      requestedView,
      effectiveView,
      relationship: rawRelationship as PaymentWorkbenchRelationship | undefined,
      stage,
      projectId: query.projectId?.trim() || undefined,
      keyword: query.keyword?.trim().toLowerCase() ?? "",
      fromBoundary,
      toBoundary,
      sort: query.sort?.trim() || "updatedAt:desc",
      page,
      pageSize
    };
  }

  private async computePaidCrossCount(
    actorUserId: string,
    projectId?: string
  ): Promise<PaymentLedgerPaidCrossCount> {
    try {
      const ledger = await this.relationshipLedger.list(actorUserId, {
        section: "payments",
        ...(projectId ? { projectId } : {})
      });
      const paidByCategory = emptyCategoryCounts();
      let unclassifiedCount = 0;
      for (const total of ledger.totals) {
        if (total.relationship === "inside") {
          paidByCategory.inside = total.count;
        } else if (total.relationship === "outside") {
          paidByCategory.outside = total.count;
        } else if (total.relationship === "non_contract") {
          paidByCategory.non_contract = total.count;
        } else if (total.relationship === "unclassified") {
          unclassifiedCount += total.count;
        }
      }
      const paidTotal =
        paidByCategory.inside +
        paidByCategory.outside +
        paidByCategory.non_contract +
        unclassifiedCount;
      return {
        canReadLedger: true,
        paidTotal,
        paidByCategory,
        unclassifiedCount
      };
    } catch (error) {
      if (error instanceof ForbiddenException) {
        return emptyPaidCrossCount(false);
      }
      throw error;
    }
  }

  private async loadUnifiedRows(
    actorUserId: string,
    scopedProjectIds: string[],
    _visibleProjectIds: string[],
    roleKeysByProject: Map<string, RoleKey[]>,
    requestedProjectId?: string
  ): Promise<InternalPaymentWorkbenchRow[]> {
    const scopedProjectSet = new Set(scopedProjectIds);
    const [projects, userFormDrafts] = await Promise.all([
      scopedProjectIds.length
        ? this.prisma.project.findMany({
            where: { id: { in: scopedProjectIds } },
            select: { id: true, name: true, contractingMode: true }
          })
        : Promise.resolve([]),
      typeof this.prisma.userFormDraft?.findMany === "function"
        ? this.prisma.userFormDraft.findMany({
            where: {
              ownerUserId: actorUserId,
              formKey: "payment_request",
              ...(requestedProjectId ? { projectId: requestedProjectId } : {})
            },
            orderBy: { updatedAt: "desc" }
          })
        : Promise.resolve([])
    ]);

    const projectById = new Map<string, ProjectInfo>(
      projects.map((p) => [
        p.id,
        { id: p.id, name: p.name, contractingMode: p.contractingMode ?? null }
      ])
    );
    const nonSelfOperatedProjectIds = scopedProjectIds.filter(
      (id) => projectById.get(id)?.contractingMode !== "self_operated"
    );

    const [
      allPayments,
      pendingAffiliateFacts,
      pendingProxyExecutions,
      pendingCorrections
    ] = await Promise.all([
      scopedProjectIds.length
        ? this.prisma.paymentRequest.findMany({
            where: { projectId: { in: scopedProjectIds } },
            orderBy: { updatedAt: "desc" }
          })
        : Promise.resolve([]),
      nonSelfOperatedProjectIds.length &&
      typeof this.prisma.projectAffiliatePaymentFact?.findMany === "function"
        ? this.prisma.projectAffiliatePaymentFact.findMany({
            where: {
              projectId: { in: nonSelfOperatedProjectIds },
              status: "pending_confirm"
            },
            orderBy: { updatedAt: "desc" }
          })
        : Promise.resolve([]),
      scopedProjectIds.length &&
      typeof this.prisma.contractProxyExecution?.findMany === "function"
        ? this.prisma.contractProxyExecution.findMany({
            where: {
              projectId: { in: scopedProjectIds },
              status: { not: "confirmed" }
            },
            orderBy: { createdAt: "desc" }
          })
        : Promise.resolve([]),
      scopedProjectIds.length &&
      typeof this.prisma.paymentExecutionCorrection?.findMany === "function"
        ? this.prisma.paymentExecutionCorrection.findMany({
            where: {
              projectId: { in: scopedProjectIds },
              status: { not: "confirmed" }
            },
            orderBy: { updatedAt: "desc" }
          })
        : Promise.resolve([])
    ]);

    // 1. 严格敏感权限隔离：无 ledger_payment 权的岗位仅能查看本人发起/直接参与的 PaymentRequest
    const allowedPaymentIds = allPayments.length
      ? await sensitiveBusinessReadAllowedBatch(
          this.prisma,
          "payment_request",
          actorUserId,
          allPayments.map((payment) => ({
            businessId: payment.id,
            roleKeys: roleKeysByProject.get(payment.projectId) ?? []
          }))
        )
      : new Set<string>();

    // 若资金计划打包子付款单的申请人是当前用户，也允许本人查看自己的退回/在办子单
    const paymentPlanIds = [
      ...new Set(
        allPayments
          .map((p) => p.paymentPlanId)
          .filter((id): id is string => typeof id === "string" && id.length > 0)
      )
    ];
    const paymentPlans =
      paymentPlanIds.length && typeof this.prisma.paymentPlan?.findMany === "function"
        ? await this.prisma.paymentPlan.findMany({
            where: { id: { in: paymentPlanIds } },
            select: {
              id: true,
              code: true,
              title: true,
              status: true,
              createdByUserId: true,
              submittedByUserId: true
            }
          })
        : [];
    const paymentPlanById = new Map(paymentPlans.map((p) => [p.id, p]));

    const visiblePayments = allPayments.filter((payment) => {
      if (allowedPaymentIds.has(payment.id)) return true;
      if (payment.paymentPlanId) {
        const plan = paymentPlanById.get(payment.paymentPlanId);
        if (
          plan &&
          (plan.createdByUserId === actorUserId || plan.submittedByUserId === actorUserId)
        ) {
          return true;
        }
      }
      return false;
    });

    // 2. 批量加载关联事实（合同/版本/表外合同/审批实例/实付/退款/更正/容量暂停）
    const visiblePaymentIds = visiblePayments.map((p) => p.id);
    const correctionPaymentIds = pendingCorrections.map((c) => c.paymentRequestId);
    const visiblePlanIds = [
      ...new Set(
        visiblePayments
          .map((p) => p.paymentPlanId)
          .filter((id): id is string => typeof id === "string" && id.length > 0)
      )
    ];

    const extraPaymentsForCorrections =
      correctionPaymentIds.filter((id) => !visiblePaymentIds.includes(id)).length > 0
        ? await this.prisma.paymentRequest.findMany({
            where: {
              id: { in: correctionPaymentIds.filter((id) => !visiblePaymentIds.includes(id)) }
            }
          })
        : [];
    const paymentById = new Map(
      [...visiblePayments, ...extraPaymentsForCorrections].map((p) => [p.id, p])
    );

    const allContractIds = [
      ...new Set(
        [...paymentById.values()]
          .map((p) => p.contractId)
          .filter((id): id is string => typeof id === "string" && id.length > 0)
      )
    ];
    const allVersionIds = [
      ...new Set(
        [...paymentById.values()]
          .map((p) => p.contractVersionId)
          .filter((id): id is string => typeof id === "string" && id.length > 0)
      )
    ];
    const allAffiliateContractIds = [
      ...new Set(
        [...paymentById.values()]
          .map((p) => p.affiliateContractFactId)
          .filter((id): id is string => typeof id === "string" && id.length > 0)
      )
    ];
    const affiliateLedgerIds = [
      ...new Set(pendingAffiliateFacts.map((f) => f.contractLedgerId).filter(Boolean))
    ];

    const [
      contracts,
      versions,
      affiliateContracts,
      affiliateContractsByLedger,
      approvalInstances,
      executions,
      confirmedAffiliatePaidFacts
    ] = await Promise.all([
      allContractIds.length
        ? this.prisma.contract.findMany({
            where: { id: { in: allContractIds } },
            select: {
              id: true,
              code: true,
              temporaryCode: true,
              name: true,
              counterparty: true,
              companyEntityName: true
            }
          })
        : Promise.resolve([]),
      allVersionIds.length
        ? this.prisma.contractVersion.findMany({
            where: { id: { in: allVersionIds } },
            select: {
              id: true,
              contractId: true,
              signingSubjectType: true,
              companyEntityNameSnapshot: true,
              affiliateNameSnapshot: true,
              companyEntityIdSnapshot: true,
              companyEntityVersionId: true,
              affiliateAssignmentId: true,
              affiliateBusinessPartyVersionId: true,
              draftData: true
            }
          })
        : Promise.resolve([]),
      allAffiliateContractIds.length &&
      typeof this.prisma.projectAffiliateContractFact?.findMany === "function"
        ? this.prisma.projectAffiliateContractFact.findMany({
            where: { id: { in: allAffiliateContractIds } },
            select: {
              id: true,
              ledgerId: true,
              externalContractReference: true,
              counterpartyName: true,
              affiliateNameSnapshot: true
            }
          })
        : Promise.resolve([]),
      affiliateLedgerIds.length &&
      typeof this.prisma.projectAffiliateContractFact?.findMany === "function"
        ? this.prisma.projectAffiliateContractFact.findMany({
            where: { ledgerId: { in: affiliateLedgerIds }, entryKind: "original" },
            select: {
              id: true,
              ledgerId: true,
              externalContractReference: true,
              counterpartyName: true,
              affiliateNameSnapshot: true
            }
          })
        : Promise.resolve([]),
      visiblePaymentIds.length || visiblePlanIds.length
        ? this.prisma.approvalInstance.findMany({
            where: {
              OR: [
                ...(visiblePaymentIds.length
                  ? [{ businessType: "payment_request", businessId: { in: visiblePaymentIds } }]
                  : []),
                ...(visiblePlanIds.length
                  ? [{ businessType: "project_fund_plan", businessId: { in: visiblePlanIds } }]
                  : [])
              ]
            },
            orderBy: [{ createdAt: "desc" }, { updatedAt: "desc" }]
          })
        : Promise.resolve([]),
      visiblePaymentIds.length
        ? this.prisma.paymentExecution.findMany({
            where: { paymentRequestId: { in: visiblePaymentIds } },
            select: { id: true, paymentRequestId: true, amountCents: true }
          })
        : Promise.resolve([]),
      visiblePaymentIds.length &&
      typeof this.prisma.projectAffiliatePaymentFact?.findMany === "function"
        ? this.prisma.projectAffiliatePaymentFact.findMany({
            where: {
              paymentRequestId: { in: visiblePaymentIds },
              status: "confirmed"
            },
            select: {
              paymentRequestId: true,
              amountCents: true,
              effectDirection: true
            }
          })
        : Promise.resolve([])
    ]);

    const executionIds = executions.map((e) => e.id);
    const [refunds, confirmedCorrections] = await Promise.all([
      executionIds.length && typeof this.prisma.paymentExecutionRefund?.findMany === "function"
        ? this.prisma.paymentExecutionRefund.findMany({
            where: {
              paymentExecutionId: { in: executionIds },
              executionType: "payment_execution"
            },
            select: { paymentExecutionId: true, amountCents: true }
          })
        : Promise.resolve([]),
      executionIds.length &&
      typeof this.prisma.paymentExecutionCorrection?.findMany === "function"
        ? this.prisma.paymentExecutionCorrection.findMany({
            where: {
              paymentExecutionId: { in: executionIds },
              status: "confirmed"
            },
            select: { paymentExecutionId: true, amountDeltaCents: true }
          })
        : Promise.resolve([])
    ]);

    // 聚合实付净额
    const paymentRequestIdByExecutionId = new Map(
      executions.map((e) => [e.id, e.paymentRequestId])
    );
    const netPaidByPaymentId = new Map<string, bigint>();
    const hasExecutionByPaymentId = new Set<string>();
    for (const e of executions) {
      hasExecutionByPaymentId.add(e.paymentRequestId);
      netPaidByPaymentId.set(
        e.paymentRequestId,
        (netPaidByPaymentId.get(e.paymentRequestId) ?? 0n) + e.amountCents
      );
    }
    for (const r of refunds) {
      if (!r.paymentExecutionId) continue;
      const prId = paymentRequestIdByExecutionId.get(r.paymentExecutionId);
      if (!prId) continue;
      netPaidByPaymentId.set(prId, (netPaidByPaymentId.get(prId) ?? 0n) - r.amountCents);
    }
    for (const c of confirmedCorrections) {
      const prId = paymentRequestIdByExecutionId.get(c.paymentExecutionId);
      if (!prId) continue;
      netPaidByPaymentId.set(prId, (netPaidByPaymentId.get(prId) ?? 0n) + c.amountDeltaCents);
    }

    const affiliatePaidByPaymentId = new Map<string, bigint>();
    const hasAffiliateFactByPaymentId = new Set<string>();
    for (const f of confirmedAffiliatePaidFacts) {
      if (!f.paymentRequestId) continue;
      hasAffiliateFactByPaymentId.add(f.paymentRequestId);
      const delta = f.effectDirection === "decrease" ? -f.amountCents : f.amountCents;
      affiliatePaidByPaymentId.set(
        f.paymentRequestId,
        (affiliatePaidByPaymentId.get(f.paymentRequestId) ?? 0n) + delta
      );
    }

    // 审批实例映射（按 createdAt desc 取最新）
    const latestApprovalByPaymentId = new Map<string, (typeof approvalInstances)[number]>();
    const latestApprovalByPlanId = new Map<string, (typeof approvalInstances)[number]>();
    for (const instance of approvalInstances) {
      if (instance.businessType === "payment_request") {
        if (!latestApprovalByPaymentId.has(instance.businessId)) {
          latestApprovalByPaymentId.set(instance.businessId, instance);
        }
      } else if (instance.businessType === "project_fund_plan") {
        if (!latestApprovalByPlanId.has(instance.businessId)) {
          latestApprovalByPlanId.set(instance.businessId, instance);
        }
      }
    }

    // 加载退回/撤回/驳回原因日志
    const reasonInstanceIds = [
      ...new Set(
        [...latestApprovalByPaymentId.values(), ...latestApprovalByPlanId.values()]
          .filter((inst) =>
            ["returned", "returned_to_applicant", "withdrawn", "rejected"].includes(inst.status)
          )
          .map((inst) => inst.id)
      )
    ];
    const reasonActionLogs =
      reasonInstanceIds.length &&
      typeof this.prisma.approvalActionLog?.findMany === "function"
        ? await this.prisma.approvalActionLog.findMany({
            where: {
              approvalInstanceId: { in: reasonInstanceIds },
              action: { in: ["return_to_applicant", "return", "withdraw", "reject", "abandon_application"] }
            },
            orderBy: { createdAt: "desc" },
            select: { approvalInstanceId: true, action: true, comment: true, metadata: true }
          })
        : [];
    const reasonByInstanceId = new Map<string, string>();
    for (const log of reasonActionLogs) {
      if (reasonByInstanceId.has(log.approvalInstanceId)) continue;
      const reason =
        asNonEmptyString((log as { comment?: unknown }).comment) ??
        extractReturnReason(log.metadata);
      if (reason) reasonByInstanceId.set(log.approvalInstanceId, reason);
    }

    // 签署结算容量暂停（仅对未付清/未短结的 signedSettlementId 单加载）
    const signedContractIdsForSuspension = [
      ...new Set(
        visiblePayments
          .filter(
            (p) =>
              p.signedSettlementId &&
              p.contractId &&
              p.remainingWithdrawnCents == null &&
              ["approved_pending_payment", "partially_paid"].includes(p.status)
          )
          .map((p) => p.contractId!)
      )
    ];
    const signedBasisByContract = new Map<
      string,
      Awaited<ReturnType<typeof loadSignedSettlementPaymentBasis>>
    >();
    for (const contractId of signedContractIdsForSuspension) {
      try {
        signedBasisByContract.set(
          contractId,
          await loadSignedSettlementPaymentBasis(
            this.prisma as unknown as Parameters<typeof loadSignedSettlementPaymentBasis>[0],
            contractId
          )
        );
      } catch (error) {
        if (!(error instanceof ConflictException)) throw error;
      }
    }

    // 活动审批摘要（在审单的当前待办人 + 我的审批轮次）
    const activePaymentApprovalIds = visiblePayments
      .filter((p) => p.status === "approval_pending" || p.status === "in_approval")
      .map((p) => p.id);
    const activePlanIds = [
      ...new Set(
        visiblePayments
          .filter(
            (p) =>
              (p.status === "approval_pending" || p.status === "in_approval") &&
              Boolean(p.paymentPlanId)
          )
          .map((p) => p.paymentPlanId!)
      )
    ];

    // 收集角色待办人批量查询（出纳付款 / 财务主管复核表外实付、代付、更正）
    const roleHolderLookups: RoleHolderLookupRequest[] = [];
    for (const payment of visiblePayments) {
      if (
        payment.remainingWithdrawnCents == null &&
        (payment.status === "approved_pending_payment" || payment.status === "partially_paid")
      ) {
        roleHolderLookups.push({
          key: `pay:${payment.id}`,
          roleKeys:
            payment.paymentSubjectType === "affiliate"
              ? (["comprehensive_director", "finance_director"] as const)
              : (["finance_staff"] as const),
          projectId: payment.projectId,
          scope: "any" as const
        });
      }
    }
    for (const fact of pendingAffiliateFacts) {
      roleHolderLookups.push({
        key: `aff:${fact.id}`,
        roleKeys: ["finance_director"] as const,
        projectId: fact.projectId,
        scope: "global" as const
      });
    }
    for (const proxy of pendingProxyExecutions) {
      if (proxy.status !== "pending_confirm") continue;
      roleHolderLookups.push({
        key: `proxy:${proxy.id}`,
        roleKeys: ["finance_director"] as const,
        projectId: proxy.projectId,
        scope: "global" as const
      });
    }
    for (const corr of pendingCorrections) {
      if (corr.status !== "pending_confirm") continue;
      roleHolderLookups.push({
        key: `corr:${corr.id}`,
        roleKeys: ["finance_director"] as const,
        projectId: corr.projectId,
        scope: "global" as const
      });
    }

    const paymentProjectIdById = new Map(visiblePayments.map((p) => [p.id, p.projectId]));
    const planProjectIdById = new Map(
      visiblePayments
        .filter((p) => Boolean(p.paymentPlanId))
        .map((p) => [p.paymentPlanId!, p.projectId])
    );

    const [
      paymentApprovalSummaries,
      planApprovalSummaries,
      roleHolders
    ] = await Promise.all([
      activePaymentApprovalIds.length
        ? loadActiveApprovalSummaries(
            this.prisma,
            "payment_request",
            activePaymentApprovalIds,
            {
              projectIdByBusinessId: paymentProjectIdById,
              prioritizeUserId: actorUserId
            }
          )
        : Promise.resolve(new Map()),
      activePlanIds.length
        ? loadActiveApprovalSummaries(
            this.prisma,
            "project_fund_plan",
            activePlanIds,
            {
              projectIdByBusinessId: planProjectIdById,
              prioritizeUserId: actorUserId
            }
          )
        : Promise.resolve(new Map()),
      roleHolderLookups.length
        ? resolveRoleHolderNamesBatch(this.prisma, roleHolderLookups)
        : Promise.resolve(new Map<string, string[]>())
    ]);

    // 批量加载经办人/发起人姓名
    const userIds = new Set<string>([actorUserId]);
    for (const inst of approvalInstances) {
      if (inst.applicantUserId) userIds.add(inst.applicantUserId);
    }
    for (const plan of paymentPlans) {
      if (plan.createdByUserId) userIds.add(plan.createdByUserId);
      if (plan.submittedByUserId) userIds.add(plan.submittedByUserId);
    }
    for (const fact of pendingAffiliateFacts) userIds.add(fact.recordedByUserId);
    for (const proxy of pendingProxyExecutions) userIds.add(proxy.recordedByUserId);
    for (const corr of pendingCorrections) userIds.add(corr.requestedByUserId);

    const users =
      userIds.size > 0 && typeof this.prisma.user?.findMany === "function"
        ? await this.prisma.user.findMany({
            where: { id: { in: [...userIds] } },
            select: { id: true, name: true }
          })
        : [];
    const userNameById = new Map(users.map((u) => [u.id, u.name]));

    const contractById = new Map(contracts.map((c) => [c.id, c]));
    const versionById = new Map(versions.map((v) => [v.id, v]));
    const affiliateById = new Map(affiliateContracts.map((a) => [a.id, a]));
    const affiliateByLedgerId = new Map(
      [...affiliateContracts, ...affiliateContractsByLedger].map((a) => [a.ledgerId, a])
    );

    const rows: InternalPaymentWorkbenchRow[] = [];

    // ========== 1. PaymentRequest 行 ==========
    for (const payment of visiblePayments) {
      const roles = roleKeysByProject.get(payment.projectId) ?? [];
      const plan = payment.paymentPlanId ? paymentPlanById.get(payment.paymentPlanId) : undefined;
      const latestApproval =
        latestApprovalByPaymentId.get(payment.id) ??
        (payment.paymentPlanId ? latestApprovalByPlanId.get(payment.paymentPlanId) : undefined);

      const ownerUserId =
        latestApproval?.applicantUserId ??
        plan?.submittedByUserId ??
        plan?.createdByUserId ??
        null;
      const ownerName = ownerUserId ? (userNameById.get(ownerUserId) ?? "经办人") : "经办人";
      const isApplicant = ownerUserId === actorUserId;

      const latestApprovalStatus = latestApproval?.status ?? null;
      const hasReturnedApprovalFacts =
        latestApprovalStatus === "returned" ||
        latestApprovalStatus === "returned_to_applicant" ||
        latestApprovalStatus === "withdrawn" ||
        Boolean(payment.paymentPlanId && latestApprovalStatus === "rejected") ||
        Boolean(
          plan &&
            (plan.status === "returned" ||
              plan.status === "withdrawn" ||
              plan.status === "rejected")
        );

      // 未提交草稿与退回/撤回待修改草稿严守隐私（仅申请人或关联资金计划创建/提交人本人可见）
      if (
        payment.status === "draft" &&
        !canReadDraftRecord({
          status: payment.status,
          actorUserId,
          ownerUserIds: [
            latestApproval?.applicantUserId,
            plan?.submittedByUserId,
            plan?.createdByUserId
          ]
        })
      ) {
        continue;
      }

      const version = payment.contractVersionId ? versionById.get(payment.contractVersionId) : undefined;
      const contract = payment.contractId ? contractById.get(payment.contractId) : undefined;
      const affiliateContract = payment.affiliateContractFactId
        ? affiliateById.get(payment.affiliateContractFactId)
        : undefined;
      const isAffiliatePayment =
        Boolean(affiliateContract) ||
        payment.paymentSubjectType === "affiliate" ||
        version?.signingSubjectType === "affiliate";

      const rawPaidCents = isAffiliatePayment
        ? hasAffiliateFactByPaymentId.has(payment.id)
          ? (affiliatePaidByPaymentId.get(payment.id) ?? 0n)
          : payment.paidAmountCents
        : hasExecutionByPaymentId.has(payment.id)
          ? (netPaidByPaymentId.get(payment.id) ?? 0n)
          : payment.paidAmountCents;
      const netPaidCents = rawPaidCents > 0n ? rawPaidCents : 0n;
      const signedBasis =
        payment.signedSettlementId && payment.contractId
          ? signedBasisByContract.get(payment.contractId)
          : undefined;
      const payablePreview = payment.approvedAmountCents ?? payment.requestedAmountCents;
      const isCapacitySuspended =
        Boolean(signedBasis?.suspended) &&
        payment.remainingWithdrawnCents == null &&
        payablePreview > netPaidCents;

      const classified = classifyPaymentRequestForWorkbench({
        status: payment.status,
        requestedAmountCents: payment.requestedAmountCents,
        approvedAmountCents: payment.approvedAmountCents,
        paidAmountCents: netPaidCents,
        remainingWithdrawnCents: payment.remainingWithdrawnCents,
        remainingVoidedAt: (payment as { remainingVoidedAt?: Date | null }).remainingVoidedAt ?? null,
        hasReturnedApprovalFacts,
        latestApprovalStatus:
          latestApprovalStatus === "returned_to_applicant" ? "returned" : latestApprovalStatus,
        isCapacitySuspended
      });

      if (!classified.includeInWorkbench || !classified.bucket || !classified.stage) {
        continue;
      }

      const relationship: PaymentWorkbenchRelationship = isAffiliatePayment
        ? "outside"
        : payment.contractId || payment.contractVersionId
          ? version
            ? downstreamContractRelationship(version) === "outside"
              ? "outside"
              : downstreamContractRelationship(version) === "inside"
                ? "inside"
                : "unclassified"
            : "unclassified"
          : "non_contract";

      const sourceMode = payment.paymentPlanId ? "fund_plan_payment" : "payment_request";
      const projectInfo = projectById.get(payment.projectId);
      const signingParty = isAffiliatePayment
        ? (version?.affiliateNameSnapshot?.trim() ||
            affiliateContract?.affiliateNameSnapshot?.trim() ||
            "待核对施工企业")
        : (version?.companyEntityNameSnapshot?.trim() ||
            contract?.companyEntityName?.trim() ||
            "待核对我方公司");
      const payeeName =
        contract?.counterparty?.trim() ||
        affiliateContract?.counterpartyName?.trim() ||
        "待确定收款方";
      const contractNo = contract
        ? [contract.code ?? contract.temporaryCode, contract.name].filter(Boolean).join(" · ")
        : affiliateContract
          ? `${affiliateContract.externalContractReference}（${affiliateContract.counterpartyName}）`
          : null;

      let currentHandlerLabel = "-";
      let currentHandlerNames: string[] | undefined;
      let currentHandlerMode: "single" | "any" | "all" | undefined;
      let currentHandlerSubtitle: string | null | undefined;
      let myApprovalTurnState: "current" | "upcoming" | "none" | null | undefined;
      let nodesAheadCount: number | null | undefined;
      let myUpcomingNodeName: string | null | undefined;
      let isMyTurn = false;

      if (classified.stage === "in_approval") {
        const summary = payment.paymentPlanId
          ? planApprovalSummaries.get(payment.paymentPlanId)
          : paymentApprovalSummaries.get(payment.id);
        if (summary) {
          currentHandlerNames = summary.currentHandlerNames;
          currentHandlerMode = summary.currentHandlerMode;
          currentHandlerSubtitle = summary.currentHandlerSubtitle ?? "审批中";
          myApprovalTurnState = summary.myApprovalTurnState;
          nodesAheadCount = summary.nodesAheadCount ?? null;
          myUpcomingNodeName = summary.myUpcomingNodeName ?? null;
          isMyTurn = summary.myApprovalTurnState === "current";
          currentHandlerLabel = formatHandlerNames(
            summary.currentHandlerNames,
            summary.currentHandlerSubtitle ?? "审批中"
          );
        } else {
          currentHandlerLabel = "审批节点处理人";
        }
      } else if (
        classified.stage === "approved_pending_payment" ||
        classified.stage === "partially_paid" ||
        classified.stage === "paused"
      ) {
        const holders = roleHolders.get(`pay:${payment.id}`) ?? [];
        const subtitle =
          classified.stage === "paused"
            ? "容量暂停待处理"
            : isAffiliatePayment
              ? "待登记表外实付"
              : classified.stage === "partially_paid"
                ? "待出纳继续付款"
                : "待出纳付款";
        currentHandlerNames = holders;
        currentHandlerMode = holders.length > 1 ? "any" : "single";
        currentHandlerSubtitle = subtitle;
        currentHandlerLabel = formatHandlerNames(holders, subtitle);
        isMyTurn =
          classified.stage !== "paused" &&
          (isAffiliatePayment
            ? canPerform("project.affiliate_payment_fact.record", roles)
            : roles.includes("finance_staff") ||
              roles.includes("finance_director") ||
              roles.includes("comprehensive_director"));
      } else if (classified.bucket === "returned_for_revision") {
        currentHandlerNames = [ownerName];
        currentHandlerMode = "single";
        currentHandlerSubtitle =
          classified.effectiveStatus === "withdrawn_for_revision"
            ? "已撤回待修改"
            : "已退回待修改";
        currentHandlerLabel = formatHandlerNames([ownerName], currentHandlerSubtitle);
        isMyTurn = isApplicant;
      } else if (classified.bucket === "my_drafts") {
        currentHandlerNames = [ownerName];
        currentHandlerMode = "single";
        currentHandlerSubtitle = "草稿待提交";
        currentHandlerLabel = formatHandlerNames([ownerName], "草稿待提交");
        isMyTurn = isApplicant;
      }

      const returnReason =
        classified.bucket === "ended"
          ? ((payment as { remainingVoidReason?: string | null }).remainingVoidReason?.trim() ||
              payment.abandonReason?.trim() ||
              (latestApproval ? reasonByInstanceId.get(latestApproval.id) ?? null : null))
          : classified.bucket === "returned_for_revision"
            ? ((latestApproval ? reasonByInstanceId.get(latestApproval.id) ?? null : null) ||
                (classified.effectiveStatus === "withdrawn_for_revision"
                  ? "申请人已撤回，可修改后重新提交"
                  : "审批退回待修改，请查看审批意见"))
            : null;

      const canCreate = canPerform("payment.create", roles);
      const canExecuteCompany =
        !isAffiliatePayment &&
        (roles.includes("finance_staff") ||
          roles.includes("finance_director") ||
          roles.includes("comprehensive_director"));
      let targetPath = `/付款管理/${encodeURIComponent(payment.id)}`;
      let primaryActionLabel = "查看详情";

      if (classified.bucket === "returned_for_revision") {
        if (payment.paymentPlanId) {
          targetPath = `/项目资金计划/${encodeURIComponent(payment.paymentPlanId)}`;
          primaryActionLabel = isApplicant ? "修改资金计划" : "查看计划";
        } else if (isApplicant && canCreate) {
          targetPath = `/付款工作台/新建?resubmitPaymentId=${encodeURIComponent(payment.id)}`;
          primaryActionLabel = "修改重提";
        } else if (!isApplicant) {
          targetPath = "/付款工作台";
          primaryActionLabel = "查看摘要";
        }
      } else if (classified.bucket === "my_drafts") {
        if (isApplicant && canCreate) {
          targetPath = `/付款工作台/新建?editPaymentId=${encodeURIComponent(payment.id)}`;
          primaryActionLabel = "继续编辑";
        }
      } else if (classified.stage === "in_approval") {
        primaryActionLabel = isMyTurn ? "立即审批" : "查看进度";
      } else if (
        (classified.stage === "approved_pending_payment" ||
          classified.stage === "partially_paid") &&
        canExecuteCompany
      ) {
        targetPath = `/付款管理/${encodeURIComponent(payment.id)}?openPayment=1`;
        primaryActionLabel =
          classified.stage === "partially_paid" ? "继续登记实付" : "去登记实付";
      }

      const createdAtIso = (payment.createdAt ?? payment.updatedAt).toISOString();
      const updatedAtIso = payment.updatedAt.toISOString();

      rows.push({
        rowKey: `payment_request:${payment.id}`,
        recordKind: "payment_request",
        entityId: payment.id,
        paymentRequestId: payment.id,
        draftId: null,
        code: payment.code,
        title: payment.paymentMatter?.trim() || contract?.name?.trim() || "合同付款申请",
        relationship,
        relationshipLabel: paymentWorkbenchRelationshipLabel(relationship),
        sourceMode,
        sourceModeLabel: paymentWorkbenchSourceModeLabel(sourceMode),
        projectId: payment.projectId,
        projectName: projectInfo?.name ?? payment.projectId,
        projectContractingMode: projectInfo?.contractingMode ?? null,
        contractId: payment.contractId ?? null,
        contractNo,
        contractName: contract?.name ?? affiliateContract?.externalContractReference ?? null,
        signingParty,
        payeeName,
        requestedAmountCents: moneyCentsToApi(payment.requestedAmountCents),
        approvedAmountCents:
          payment.approvedAmountCents !== null
            ? moneyCentsToApi(payment.approvedAmountCents)
            : null,
        payableAmountCents: moneyCentsToApi(classified.payableAmountCents),
        paidAmountCents: moneyCentsToApi(classified.netPaidAmountCents),
        remainingAmountCents: moneyCentsToApi(classified.remainingAmountCents),
        voidedRemainingAmountCents:
          classified.voidedRemainingAmountCents !== null
            ? moneyCentsToApi(classified.voidedRemainingAmountCents)
            : null,
        isRemainingVoided: classified.isRemainingVoided,
        amountDisplay: formatPaymentCentsDisplay(classified.payableAmountCents),
        paymentProgressSummary: classified.paymentProgressSummary,
        status: classified.effectiveStatus,
        statusLabel: classified.statusLabel,
        bucket: classified.bucket,
        stage: classified.stage,
        stageLabel: paymentWorkbenchStageLabel(classified.stage),
        closureKind: classified.closureKind,
        capacitySuspended: isCapacitySuspended,
        currentHandlerLabel,
        ...(currentHandlerNames ? { currentHandlerNames } : {}),
        ...(currentHandlerMode ? { currentHandlerMode } : {}),
        ...(currentHandlerSubtitle !== undefined ? { currentHandlerSubtitle } : {}),
        ...(myApprovalTurnState !== undefined ? { myApprovalTurnState } : {}),
        ...(nodesAheadCount !== undefined ? { nodesAheadCount } : {}),
        ...(myUpcomingNodeName !== undefined ? { myUpcomingNodeName } : {}),
        isMyTurn,
        returnReason,
        paymentPlanId: payment.paymentPlanId ?? null,
        paymentPlanCode: plan?.code ?? null,
        paymentPlanTitle: plan?.title ?? null,
        paymentSubjectType: payment.paymentSubjectType ?? null,
        ownerUserId,
        ownerName,
        createdAt: createdAtIso,
        updatedAt: updatedAtIso,
        targetPath,
        primaryActionLabel,
        canDeleteDraft: false,
        canAbandonReturned:
          classified.bucket === "returned_for_revision" &&
          !payment.paymentPlanId &&
          isApplicant,
        sortAmountCents: classified.payableAmountCents
      });
    }

    // ========== 2. UserFormDraft（我的付款暂存草稿，严格仅本人可见且受当前作用域/导出权限隔离） ==========
    const actorName = userNameById.get(actorUserId) ?? "我";
    for (const draft of userFormDrafts) {
      if (draft.projectId && !scopedProjectSet.has(draft.projectId)) continue;
      const payload = asRecord(draft.payload);
      const amountCents = parseDraftAmountCents(payload, draft.amountText ?? null);
      const subjectType = asNonEmptyString(payload.paymentSubjectType);
      const draftContractId = asNonEmptyString(payload.contractId);
      const draftAffiliateContractId = asNonEmptyString(payload.affiliateContractFactId);
      const relationship: PaymentWorkbenchRelationship =
        draftAffiliateContractId || subjectType === "affiliate"
          ? "outside"
          : draftContractId
            ? "inside"
            : "non_contract";
      const projectInfo = draft.projectId ? projectById.get(draft.projectId) : undefined;
      const payeeName =
        asNonEmptyString(payload.counterpartyName) ??
        asNonEmptyString(payload.payeeName) ??
        "待选择收款方";
      const signingParty =
        asNonEmptyString(payload.signingParty) ??
        asNonEmptyString(payload.companyEntityName) ??
        "待选择付款主体";
      const contractName =
        asNonEmptyString(payload.contractName) ??
        asNonEmptyString(payload.contractTitle) ??
        null;

      rows.push({
        rowKey: `user_form_draft:${draft.id}`,
        recordKind: "user_form_draft",
        entityId: draft.id,
        paymentRequestId: null,
        draftId: draft.id,
        code: "暂存草稿",
        title: draft.title?.trim() || "未命名付款草稿",
        relationship,
        relationshipLabel: paymentWorkbenchRelationshipLabel(relationship),
        sourceMode: "form_draft",
        sourceModeLabel: paymentWorkbenchSourceModeLabel("form_draft"),
        projectId: draft.projectId ?? null,
        projectName: projectInfo?.name ?? (draft.projectId ? draft.projectId : "未选项目"),
        projectContractingMode: projectInfo?.contractingMode ?? null,
        contractId: draftContractId,
        contractNo: contractName,
        contractName,
        signingParty,
        payeeName,
        requestedAmountCents: amountCents !== null ? moneyCentsToApi(amountCents) : null,
        approvedAmountCents: null,
        payableAmountCents: amountCents !== null ? moneyCentsToApi(amountCents) : null,
        paidAmountCents: "0",
        remainingAmountCents: amountCents !== null ? moneyCentsToApi(amountCents) : "0",
        voidedRemainingAmountCents: null,
        isRemainingVoided: false,
        amountDisplay:
          amountCents !== null
            ? formatPaymentCentsDisplay(amountCents)
            : draft.amountText?.trim() || "待填写金额",
        paymentProgressSummary: null,
        status: "draft",
        statusLabel: "暂存草稿",
        bucket: "my_drafts",
        stage: "draft",
        stageLabel: paymentWorkbenchStageLabel("draft"),
        closureKind: null,
        capacitySuspended: false,
        currentHandlerLabel: formatHandlerNames([actorName], "草稿待提交"),
        currentHandlerNames: [actorName],
        currentHandlerMode: "single",
        currentHandlerSubtitle: "草稿待提交",
        isMyTurn: true,
        returnReason: null,
        paymentPlanId: null,
        paymentPlanCode: null,
        paymentPlanTitle: null,
        paymentSubjectType: subjectType,
        ownerUserId: actorUserId,
        ownerName: actorName,
        createdAt: draft.createdAt.toISOString(),
        updatedAt: draft.updatedAt.toISOString(),
        targetPath: `/付款工作台/新建?draftId=${encodeURIComponent(draft.id)}`,
        primaryActionLabel: "继续编辑",
        canDeleteDraft: true,
        canAbandonReturned: false,
        sortAmountCents: amountCents
      });
    }

    // ========== 3. ProjectAffiliatePaymentFact (status="pending_confirm") ==========
    for (const fact of pendingAffiliateFacts) {
      const classified = classifyPendingConfirmPaymentForWorkbench({ status: fact.status });
      if (!classified.includeInWorkbench || !classified.bucket || !classified.stage) continue;

      const roles = roleKeysByProject.get(fact.projectId) ?? [];
      const canConfirm = canPerform("project.affiliate_payment_fact.confirm", roles);
      const canSee =
        hasSensitiveLedgerReadRole("payment_request", roles) ||
        fact.recordedByUserId === actorUserId ||
        canConfirm;
      if (!canSee) continue;

      const projectInfo = projectById.get(fact.projectId);
      const extContract = affiliateByLedgerId.get(fact.contractLedgerId);
      const holders = roleHolders.get(`aff:${fact.id}`) ?? [];
      const canOpenProjectOverview = roles.some((role) => PROJECT_OVERVIEW_ROLES.has(role));
      const targetPath = canOpenProjectOverview
        ? `/项目经营?projectId=${encodeURIComponent(fact.projectId)}&tab=affiliate-business&subTab=payment&recordId=${encodeURIComponent(fact.id)}`
        : fact.paymentRequestId
          ? `/付款管理/${encodeURIComponent(fact.paymentRequestId)}`
          : "/付款工作台";

      rows.push({
        rowKey: `affiliate_payment_fact:${fact.id}`,
        recordKind: "affiliate_payment_fact",
        entityId: fact.id,
        paymentRequestId: fact.paymentRequestId ?? null,
        draftId: null,
        code:
          fact.externalPaymentReference?.trim() ||
          extContract?.externalContractReference ||
          "表外实付待确认",
        title: fact.description?.trim() || "表外施工企业实付待确认",
        relationship: "outside",
        relationshipLabel: paymentWorkbenchRelationshipLabel("outside"),
        sourceMode: "affiliate_payment_record",
        sourceModeLabel: paymentWorkbenchSourceModeLabel("affiliate_payment_record"),
        projectId: fact.projectId,
        projectName: projectInfo?.name ?? fact.projectId,
        projectContractingMode: projectInfo?.contractingMode ?? null,
        contractId: null,
        contractNo: extContract?.externalContractReference ?? null,
        contractName: extContract?.externalContractReference ?? null,
        signingParty: fact.affiliateNameSnapshot,
        payeeName: fact.counterpartyName,
        requestedAmountCents: moneyCentsToApi(fact.amountCents),
        approvedAmountCents: moneyCentsToApi(fact.amountCents),
        payableAmountCents: moneyCentsToApi(fact.amountCents),
        paidAmountCents: "0",
        remainingAmountCents: moneyCentsToApi(fact.amountCents),
        voidedRemainingAmountCents: null,
        isRemainingVoided: false,
        amountDisplay: formatPaymentCentsDisplay(fact.amountCents),
        paymentProgressSummary: `表外实付待确认 ${formatPaymentCentsDisplay(fact.amountCents)}`,
        status: classified.effectiveStatus,
        statusLabel: "待财务主管确认表外实付",
        bucket: classified.bucket,
        stage: classified.stage,
        stageLabel: paymentWorkbenchStageLabel(classified.stage),
        closureKind: null,
        capacitySuspended: false,
        currentHandlerLabel: formatHandlerNames(holders, "待财务主管确认"),
        currentHandlerNames: holders,
        currentHandlerMode: holders.length > 1 ? "any" : "single",
        currentHandlerSubtitle: "待财务主管确认",
        isMyTurn: canConfirm,
        returnReason: null,
        paymentPlanId: null,
        paymentPlanCode: null,
        paymentPlanTitle: null,
        paymentSubjectType: "affiliate",
        ownerUserId: fact.recordedByUserId,
        ownerName: userNameById.get(fact.recordedByUserId) ?? "登记人",
        createdAt: fact.createdAt.toISOString(),
        updatedAt: fact.updatedAt.toISOString(),
        targetPath,
        primaryActionLabel: canConfirm ? "去确认表外实付" : "查看详情",
        canDeleteDraft: false,
        canAbandonReturned: false,
        sortAmountCents: fact.amountCents
      });
    }

    // ========== 4. ContractProxyExecution（含 Wave 3 草稿/退回/终态与待确认） ==========
    for (const proxy of pendingProxyExecutions) {
      const classified = classifyPendingConfirmPaymentForWorkbench({ status: proxy.status });
      if (!classified.includeInWorkbench || !classified.bucket || !classified.stage) continue;

      const roles = roleKeysByProject.get(proxy.projectId) ?? [];
      const isOwner = proxy.recordedByUserId === actorUserId;
      // 草稿/退回待修改严格仅登记人本人可见
      if (classified.bucket === "my_drafts" || classified.bucket === "returned_for_revision") {
        if (!isOwner) continue;
      } else {
        const canConfirm = roles.includes("finance_director");
        const canSee =
          hasSensitiveLedgerReadRole("payment_request", roles) ||
          isOwner ||
          canConfirm;
        if (!canSee) continue;
      }

      const canConfirm = classified.bucket === "in_progress" && roles.includes("finance_director");
      const frozen = asRecord(proxy.frozenSource);
      const debtor = asRecord(frozen.debtor);
      const actualPayer = asRecord(frozen.actualPayer);
      const rawRel = asNonEmptyString(frozen.contractRelationship);
      const relationship: PaymentWorkbenchRelationship =
        rawRel === "outside" ? "outside" : rawRel === "inside" ? "inside" : "unclassified";
      const reference = asNonEmptyString(frozen.reference) ?? proxy.bankReference ?? "跨主体代付";
      const counterparty = asNonEmptyString(frozen.counterparty) ?? "收款方待核对";
      const debtorName = asNonEmptyString(debtor.name) ?? "原债务主体";
      const payerName = asNonEmptyString(actualPayer.name) ?? "实际代付方";
      const projectInfo = projectById.get(proxy.projectId);
      const holders = roleHolders.get(`proxy:${proxy.id}`) ?? [];
      const ownerName = userNameById.get(proxy.recordedByUserId) ?? "登记人";
      const canOpenProjectOverview = roles.some((role) => PROJECT_OVERVIEW_ROLES.has(role));
      const targetPath = proxy.paymentRequestId
        ? `/付款管理/${encodeURIComponent(proxy.paymentRequestId)}`
        : canOpenProjectOverview
          ? `/项目经营?projectId=${encodeURIComponent(proxy.projectId)}&tab=affiliate-business`
          : "/付款工作台";

      let currentHandlerLabel = "";
      let currentHandlerNames: string[] | undefined;
      let currentHandlerMode: "single" | "any" | "all" | undefined;
      let currentHandlerSubtitle: string | null | undefined;
      let isMyTurn = false;
      let primaryActionLabel = "查看详情";
      let statusLabel = classified.statusLabel;
      if (classified.bucket === "in_progress") {
        statusLabel = "待财务主管确认代付";
        currentHandlerLabel = formatHandlerNames(holders, "待财务主管确认");
        currentHandlerNames = holders;
        currentHandlerMode = holders.length > 1 ? "any" : "single";
        currentHandlerSubtitle = "待财务主管确认";
        isMyTurn = canConfirm;
        primaryActionLabel = canConfirm ? "去确认代付" : "查看详情";
      } else if (classified.bucket === "my_drafts") {
        currentHandlerLabel = `${ownerName}（草稿待提交）`;
        isMyTurn = isOwner;
        primaryActionLabel = "继续编辑";
      } else if (classified.bucket === "returned_for_revision") {
        currentHandlerLabel = `${ownerName}（待修改重提）`;
        isMyTurn = isOwner;
        primaryActionLabel = "修改并重提";
      }

      rows.push({
        rowKey: `contract_proxy_execution:${proxy.id}`,
        recordKind: "contract_proxy_execution",
        entityId: proxy.id,
        paymentRequestId: proxy.paymentRequestId ?? null,
        draftId: null,
        code: reference,
        title: proxy.reason?.trim() || `${payerName} 代 ${debtorName} 付款`,
        relationship,
        relationshipLabel: paymentWorkbenchRelationshipLabel(relationship),
        sourceMode: "proxy_execution",
        sourceModeLabel: paymentWorkbenchSourceModeLabel("proxy_execution"),
        projectId: proxy.projectId,
        projectName: projectInfo?.name ?? proxy.projectId,
        projectContractingMode: projectInfo?.contractingMode ?? null,
        contractId: null,
        contractNo: reference,
        contractName: reference,
        signingParty: `${debtorName}（代付：${payerName}）`,
        payeeName: counterparty,
        requestedAmountCents: moneyCentsToApi(proxy.amountCents),
        approvedAmountCents: moneyCentsToApi(proxy.amountCents),
        payableAmountCents: moneyCentsToApi(proxy.amountCents),
        paidAmountCents: "0",
        remainingAmountCents: classified.bucket === "ended" ? "0" : moneyCentsToApi(proxy.amountCents),
        voidedRemainingAmountCents: null,
        isRemainingVoided: false,
        amountDisplay: formatPaymentCentsDisplay(proxy.amountCents),
        paymentProgressSummary:
          classified.bucket === "in_progress"
            ? `跨主体代付待确认 ${formatPaymentCentsDisplay(proxy.amountCents)}`
            : `跨主体代付 ${formatPaymentCentsDisplay(proxy.amountCents)}`,
        status: classified.effectiveStatus,
        statusLabel,
        bucket: classified.bucket,
        stage: classified.stage,
        stageLabel: paymentWorkbenchStageLabel(classified.stage),
        closureKind: classified.bucket === "ended" ? "terminal_status" : null,
        capacitySuspended: false,
        currentHandlerLabel,
        ...(currentHandlerNames ? { currentHandlerNames } : {}),
        ...(currentHandlerMode ? { currentHandlerMode } : {}),
        ...(currentHandlerSubtitle !== undefined ? { currentHandlerSubtitle } : {}),
        isMyTurn,
        returnReason: null,
        paymentPlanId: null,
        paymentPlanCode: null,
        paymentPlanTitle: null,
        paymentSubjectType: null,
        ownerUserId: proxy.recordedByUserId,
        ownerName,
        createdAt: proxy.createdAt.toISOString(),
        updatedAt: proxy.createdAt.toISOString(),
        targetPath,
        primaryActionLabel,
        canDeleteDraft: false,
        canAbandonReturned: false,
        sortAmountCents: proxy.amountCents
      });
    }

    // ========== 5. PaymentExecutionCorrection（含 Wave 3 草稿/退回/终态与待复核） ==========
    for (const corr of pendingCorrections) {
      const classified = classifyPendingConfirmPaymentForWorkbench({ status: corr.status });
      if (!classified.includeInWorkbench || !classified.bucket || !classified.stage) continue;

      const roles = roleKeysByProject.get(corr.projectId) ?? [];
      const isOwner = corr.requestedByUserId === actorUserId;
      // 草稿/退回待修改严格仅申请人本人可见
      if (classified.bucket === "my_drafts" || classified.bucket === "returned_for_revision") {
        if (!isOwner) continue;
      } else {
        const canConfirm = roles.includes("finance_director");
        const canSee =
          hasSensitiveLedgerReadRole("payment_request", roles) ||
          isOwner ||
          canConfirm;
        if (!canSee) continue;
      }

      const canConfirm = classified.bucket === "in_progress" && roles.includes("finance_director");
      const parentPayment = paymentById.get(corr.paymentRequestId);
      const contract = parentPayment?.contractId ? contractById.get(parentPayment.contractId) : undefined;
      const version = parentPayment?.contractVersionId
        ? versionById.get(parentPayment.contractVersionId)
        : undefined;
      const relationship: PaymentWorkbenchRelationship = version
        ? downstreamContractRelationship(version) === "outside"
          ? "outside"
          : downstreamContractRelationship(version) === "inside"
            ? "inside"
            : "unclassified"
        : parentPayment?.paymentSubjectType === "affiliate"
          ? "outside"
          : "inside";
      const projectInfo = projectById.get(corr.projectId);
      const holders = roleHolders.get(`corr:${corr.id}`) ?? [];
      const ownerName = userNameById.get(corr.requestedByUserId) ?? "经办人";
      const dateChanged =
        chinaDateOnly(corr.originalPaidAt) !== chinaDateOnly(corr.correctedPaidAt);
      const summaryParts = [
        `原实付 ${formatPaymentCentsDisplay(corr.originalAmountCents)} → 更正后 ${formatPaymentCentsDisplay(corr.correctedAmountCents)}`
      ];
      if (dateChanged) {
        summaryParts.push(
          `日期 ${chinaDateOnly(corr.originalPaidAt)} → ${chinaDateOnly(corr.correctedPaidAt)}`
        );
      }

      let currentHandlerLabel = "";
      let currentHandlerNames: string[] | undefined;
      let currentHandlerMode: "single" | "any" | "all" | undefined;
      let currentHandlerSubtitle: string | null | undefined;
      let isMyTurn = false;
      let primaryActionLabel = "查看更正";
      let statusLabel = classified.statusLabel;
      if (classified.bucket === "in_progress") {
        statusLabel = "待财务主管复核更正";
        currentHandlerLabel = formatHandlerNames(holders, "待财务主管复核");
        currentHandlerNames = holders;
        currentHandlerMode = holders.length > 1 ? "any" : "single";
        currentHandlerSubtitle = "待财务主管复核";
        isMyTurn = canConfirm;
        primaryActionLabel = canConfirm ? "去复核更正" : "查看更正";
      } else if (classified.bucket === "my_drafts") {
        currentHandlerLabel = `${ownerName}（草稿待提交）`;
        isMyTurn = isOwner;
        primaryActionLabel = "继续编辑";
      } else if (classified.bucket === "returned_for_revision") {
        currentHandlerLabel = `${ownerName}（待修改重提）`;
        isMyTurn = isOwner;
        primaryActionLabel = "修改并重提";
      }

      rows.push({
        rowKey: `payment_execution_correction:${corr.id}`,
        recordKind: "payment_execution_correction",
        entityId: corr.id,
        paymentRequestId: corr.paymentRequestId,
        draftId: null,
        code: parentPayment?.code ? `${parentPayment.code} · 实付更正` : "实付更正",
        title: corr.correctionReason?.trim() || "实付金额/日期更正",
        relationship,
        relationshipLabel: paymentWorkbenchRelationshipLabel(relationship),
        sourceMode: "execution_correction",
        sourceModeLabel: paymentWorkbenchSourceModeLabel("execution_correction"),
        projectId: corr.projectId,
        projectName: projectInfo?.name ?? corr.projectId,
        projectContractingMode: projectInfo?.contractingMode ?? null,
        contractId: parentPayment?.contractId ?? null,
        contractNo: contract
          ? [contract.code ?? contract.temporaryCode, contract.name].filter(Boolean).join(" · ")
          : null,
        contractName: contract?.name ?? null,
        signingParty:
          version?.companyEntityNameSnapshot?.trim() ||
          contract?.companyEntityName?.trim() ||
          "我方公司",
        payeeName: contract?.counterparty?.trim() || "原付款收款方",
        requestedAmountCents: moneyCentsToApi(corr.correctedAmountCents),
        approvedAmountCents: moneyCentsToApi(corr.correctedAmountCents),
        payableAmountCents: moneyCentsToApi(corr.correctedAmountCents),
        paidAmountCents: moneyCentsToApi(corr.originalAmountCents),
        remainingAmountCents: "0",
        voidedRemainingAmountCents: null,
        isRemainingVoided: false,
        amountDisplay: formatPaymentCentsDisplay(corr.correctedAmountCents),
        paymentProgressSummary: summaryParts.join(" · "),
        status: classified.effectiveStatus,
        statusLabel,
        bucket: classified.bucket,
        stage: classified.stage,
        stageLabel: paymentWorkbenchStageLabel(classified.stage),
        closureKind: classified.bucket === "ended" ? "terminal_status" : null,
        capacitySuspended: false,
        currentHandlerLabel,
        ...(currentHandlerNames ? { currentHandlerNames } : {}),
        ...(currentHandlerMode ? { currentHandlerMode } : {}),
        ...(currentHandlerSubtitle !== undefined ? { currentHandlerSubtitle } : {}),
        isMyTurn,
        returnReason: corr.rejectionReason?.trim() || corr.reviewNote?.trim() || null,
        paymentPlanId: parentPayment?.paymentPlanId ?? null,
        paymentPlanCode: null,
        paymentPlanTitle: null,
        paymentSubjectType: parentPayment?.paymentSubjectType ?? "our_company",
        ownerUserId: corr.requestedByUserId,
        ownerName,
        createdAt: corr.createdAt.toISOString(),
        updatedAt: corr.updatedAt.toISOString(),
        targetPath: `/付款管理/${encodeURIComponent(corr.paymentRequestId)}?tab=execution&correctionId=${encodeURIComponent(corr.id)}`,
        primaryActionLabel,
        canDeleteDraft: false,
        canAbandonReturned: false,
        sortAmountCents: corr.correctedAmountCents
      });
    }

    return rows;
  }

  private applyNonViewFilters(
    rows: InternalPaymentWorkbenchRow[],
    filters: ParsedUnifiedFilters
  ): InternalPaymentWorkbenchRow[] {
    return rows.filter((row) => {
      if (filters.relationship && row.relationship !== filters.relationship) {
        return false;
      }
      if (filters.fromBoundary || filters.toBoundary) {
        const createdTime = new Date(row.createdAt).getTime();
        if (filters.fromBoundary && createdTime < filters.fromBoundary.getTime()) {
          return false;
        }
        if (filters.toBoundary && createdTime > filters.toBoundary.getTime()) {
          return false;
        }
      }
      if (filters.keyword) {
        const haystack = [
          row.code,
          row.title,
          row.projectName,
          row.contractNo,
          row.contractName,
          row.signingParty,
          row.payeeName,
          row.ownerName,
          row.statusLabel,
          row.stageLabel,
          row.paymentPlanCode,
          row.paymentPlanTitle,
          row.returnReason
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(filters.keyword)) {
          return false;
        }
      }
      return true;
    });
  }

  private computeCounts(rows: InternalPaymentWorkbenchRow[]): {
    viewCounts: PaymentWorkbenchUnifiedViewCounts;
    stageCounts: PaymentWorkbenchUnifiedStageCounts;
  } {
    const viewCounts: PaymentWorkbenchUnifiedViewCounts = {
      in_progress: 0,
      my_drafts: 0,
      returned_for_revision: 0,
      ended: 0
    };
    const stageCounts: PaymentWorkbenchUnifiedStageCounts = {
      in_approval: 0,
      approved_pending_payment: 0,
      partially_paid: 0,
      pending_confirm: 0,
      returned_for_revision: 0
    };
    for (const row of rows) {
      viewCounts[row.bucket] += 1;
      if (row.bucket === "returned_for_revision") {
        stageCounts.returned_for_revision += 1;
      } else if (row.bucket === "in_progress") {
        if (row.stage === "in_approval") {
          stageCounts.in_approval += 1;
        } else if (row.stage === "pending_confirm") {
          stageCounts.pending_confirm += 1;
        } else if (
          row.stage === "partially_paid" ||
          (row.stage === "paused" && BigInt(row.paidAmountCents) > 0n)
        ) {
          stageCounts.partially_paid += 1;
        } else {
          stageCounts.approved_pending_payment += 1;
        }
      }
    }
    return { viewCounts, stageCounts };
  }

  private applyViewAndStageFilters(
    rows: InternalPaymentWorkbenchRow[],
    filters: ParsedUnifiedFilters
  ): InternalPaymentWorkbenchRow[] {
    return rows.filter((row) => {
      if (row.bucket !== filters.effectiveView) {
        return false;
      }
      if (filters.stage) {
        return matchesPaymentWorkbenchStageFilter(
          row.stage,
          row.bucket,
          filters.stage,
          BigInt(row.paidAmountCents)
        );
      }
      return true;
    });
  }

  private sortRows(
    rows: InternalPaymentWorkbenchRow[],
    sort: string
  ): InternalPaymentWorkbenchRow[] {
    const copy = [...rows];
    switch (sort) {
      case "updatedAt:asc":
        copy.sort((a, b) => a.updatedAt.localeCompare(b.updatedAt) || a.rowKey.localeCompare(b.rowKey));
        break;
      case "createdAt:desc":
        copy.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.rowKey.localeCompare(b.rowKey));
        break;
      case "createdAt:asc":
        copy.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.rowKey.localeCompare(b.rowKey));
        break;
      case "amount:desc":
        copy.sort((a, b) => {
          if (a.sortAmountCents === null && b.sortAmountCents === null) {
            return b.updatedAt.localeCompare(a.updatedAt);
          }
          if (a.sortAmountCents === null) return 1;
          if (b.sortAmountCents === null) return -1;
          return b.sortAmountCents > a.sortAmountCents
            ? 1
            : b.sortAmountCents < a.sortAmountCents
              ? -1
              : b.updatedAt.localeCompare(a.updatedAt);
        });
        break;
      case "amount:asc":
        copy.sort((a, b) => {
          if (a.sortAmountCents === null && b.sortAmountCents === null) {
            return b.updatedAt.localeCompare(a.updatedAt);
          }
          if (a.sortAmountCents === null) return 1;
          if (b.sortAmountCents === null) return -1;
          return a.sortAmountCents > b.sortAmountCents
            ? 1
            : a.sortAmountCents < b.sortAmountCents
              ? -1
              : b.updatedAt.localeCompare(a.updatedAt);
        });
        break;
      case "projectName:asc":
      case "project:asc":
        copy.sort(
          (a, b) =>
            a.projectName.localeCompare(b.projectName, "zh-CN") ||
            b.updatedAt.localeCompare(a.updatedAt) ||
            a.rowKey.localeCompare(b.rowKey)
        );
        break;
      case "projectName:desc":
      case "project:desc":
        copy.sort(
          (a, b) =>
            b.projectName.localeCompare(a.projectName, "zh-CN") ||
            b.updatedAt.localeCompare(a.updatedAt) ||
            a.rowKey.localeCompare(b.rowKey)
        );
        break;
      case "updatedAt:desc":
      default:
        copy.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.rowKey.localeCompare(b.rowKey));
        break;
    }
    return copy;
  }

  private stripInternalFields(row: InternalPaymentWorkbenchRow): PaymentWorkbenchUnifiedRow {
    const publicRow: Partial<InternalPaymentWorkbenchRow> = { ...row };
    delete publicRow.sortAmountCents;
    return publicRow as PaymentWorkbenchUnifiedRow;
  }
}
