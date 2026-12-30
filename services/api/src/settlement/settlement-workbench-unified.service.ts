import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Optional
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
  CONTRACT_RELATIONSHIP_LABELS,
  OWNER_SETTLEMENT_PAYMENT_READ_ROLE_KEYS,
  PROJECT_OVERVIEW_READ_ROLE_KEYS,
  SETTLEMENT_LEDGER_READ_ROLE_KEYS,
  classifyAffiliateSettlementFactForWorkbench,
  classifyLegacySettlementForWorkbench,
  classifySignedContractSettlementForWorkbench,
  classifyUpstreamOwnerSettlementForWorkbench,
  downstreamContractRelationship,
  isSettlementInApprovalStatus,
  isSettlementWorkbenchBucket,
  isSettlementWorkbenchDirectionFilter,
  isSettlementWorkbenchStageFilter,
  matchesSettlementWorkbenchStageFilter,
  normalizeBusinessAmount,
  resolveSettlementDirectionFromUnits,
  settlementWorkbenchDirectionLabel,
  settlementWorkbenchSourceModeLabel,
  settlementWorkbenchStageLabel,
  type ContractRelationship,
  type RoleKey,
  type SettlementLedgerCategoryCounts,
  type SettlementLedgerCrossCountsResponse,
  type SettlementLedgerEffectiveCrossCount,
  type SettlementLedgerInProgressStageCounts,
  type SettlementWorkbenchBucket,
  type SettlementWorkbenchDirectionFilter,
  type SettlementWorkbenchStageFilter,
  type SettlementWorkbenchUnifiedResponse,
  type SettlementWorkbenchUnifiedRow,
  type SettlementWorkbenchUnifiedStageCounts,
  type SettlementWorkbenchUnifiedViewCounts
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
import { watermarkExportedExcelBuffer } from "../common/export-watermark";
import { ContractRelationshipLedgerService } from "../contract-ledger/contract-relationship-ledger.service";
import { isHistoricalUpwardDraft } from "../contract-takeover/historical-upward-authority";
import {
  buildLedgerWorkbook,
  LEDGER_DATE_FORMAT,
  LEDGER_MONEY_FORMAT,
  shanghaiDateStamp,
  type LedgerExcelColumn
} from "../core-flow/ledger-excel";
import { resolveLedgerExportColumns } from "../core-flow/ledger-export-query";
import { PrismaService } from "../database/prisma.service";
import { dbMoneyToBigInt } from "../money/decimal-money";
import { DownloadAnomalyMonitorService } from "../security/download-anomaly-monitor.service";
import type {
  SettlementWorkbenchUnifiedExportQueryDto,
  SettlementWorkbenchUnifiedQueryDto
} from "./dto/settlement-workbench-unified.dto";
import { readSignedSettlementContractSource } from "./signed-settlement-contract-source";

const SETTLEMENT_LEDGER_ROLES = new Set<RoleKey>(SETTLEMENT_LEDGER_READ_ROLE_KEYS);
const PROJECT_OVERVIEW_ROLES = new Set<RoleKey>(
  PROJECT_OVERVIEW_READ_ROLE_KEYS.filter((role) => role !== "super_admin")
);
const OWNER_SETTLEMENT_READ_ROLES = new Set<RoleKey>(OWNER_SETTLEMENT_PAYMENT_READ_ROLE_KEYS);
const VALID_RELATIONSHIPS = new Set<string>([
  "inside",
  "outside",
  "upward",
  "owner",
  "unclassified"
]);

const SETTLEMENT_CATEGORY_LABELS: Readonly<Record<string, string>> = Object.freeze({
  progress: "进度结算",
  final: "最终结算"
});

interface InternalSettlementWorkbenchRow extends SettlementWorkbenchUnifiedRow {
  sortAmountUnits: bigint | null;
}

interface ParsedUnifiedFilters {
  requestedView: SettlementWorkbenchBucket | null;
  effectiveView: SettlementWorkbenchBucket;
  relationship?: ContractRelationship;
  stage?: SettlementWorkbenchStageFilter;
  direction?: SettlementWorkbenchDirectionFilter;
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

function emptyCategoryCounts(): SettlementLedgerCategoryCounts {
  return { inside: 0, outside: 0, upward: 0, owner: 0 };
}

function emptyEffectiveCrossCount(canReadLedger: boolean): SettlementLedgerEffectiveCrossCount {
  return {
    canReadLedger,
    effectiveTotal: 0,
    effectiveByCategory: emptyCategoryCounts(),
    unclassifiedCount: 0
  };
}

function emptyInProgressStageCounts(): SettlementLedgerInProgressStageCounts {
  return {
    pending_review: 0,
    pending_confirm: 0,
    legacy_in_progress: 0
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

function scaledYuan4(value: Prisma.Decimal | string | number | null | undefined): bigint | null {
  if (value === null || value === undefined) return null;
  const normalized = normalizeBusinessAmount(value.toString(), { allowNegative: true });
  if (normalized === null) return null;
  return BigInt(normalized.replace(".", ""));
}

function formatUnitsAsYuan(units: bigint): string {
  const negative = units < 0n;
  const abs = negative ? -units : units;
  const intPart = abs / 10000n;
  const fracPart = String(abs % 10000n).padStart(4, "0");
  return `${negative ? "-" : ""}${intPart}.${fracPart}`;
}

function formatUnitsAsDisplay(units: bigint): string {
  const negative = units < 0n;
  const abs = negative ? -units : units;
  const intPart = abs / 10000n;
  const frac4 = String(abs % 10000n).padStart(4, "0");
  const fracDisplay = frac4.endsWith("00") ? frac4.slice(0, 2) : frac4.replace(/0+$/u, "");
  const formattedInt = intPart.toString().replace(/\B(?=(\d{3})+(?!\d))/gu, ",");
  return `${negative ? "-¥" : "¥"}${formattedInt}.${fracDisplay}`;
}

function formatOptionalDecimalYuan(
  value: Prisma.Decimal | string | number | null | undefined
): string | null {
  const units = scaledYuan4(value);
  return units === null ? null : formatUnitsAsYuan(units);
}

function formatHandlerNames(names: readonly string[], suffix: string): string {
  const cleaned = names.map((name) => name.trim()).filter(Boolean);
  if (!cleaned.length) return suffix;
  return `${cleaned.join("、")}（${suffix}）`;
}

function readHistoricalUpwardAffiliateName(draftData: unknown): string | null {
  if (!draftData || typeof draftData !== "object" || Array.isArray(draftData)) return null;
  const authority = (draftData as Record<string, unknown>).historicalUpwardAuthority;
  if (!authority || typeof authority !== "object" || Array.isArray(authority)) return null;
  const affiliate = (authority as Record<string, unknown>).affiliate;
  if (!affiliate || typeof affiliate !== "object" || Array.isArray(affiliate)) return null;
  const name = (affiliate as Record<string, unknown>).name;
  return typeof name === "string" && name.trim() ? name.trim() : null;
}

function asNonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function extractReturnReasonFromMetadata(metadata: unknown): string | null {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return null;
  const record = metadata as Record<string, unknown>;
  for (const key of ["reason", "returnReason", "rejectReason", "withdrawReason", "comment"]) {
    const val = asNonEmptyString(record[key]);
    if (val) return val;
  }
  return null;
}

const WORKBENCH_EXPORT_COLUMN_ALIASES: Readonly<Record<string, readonly string[]>> = Object.freeze({
  relationship: ["relationshipLabel"],
  sourceMode: ["sourceModeLabel"],
  direction: ["directionLabel"],
  amount: ["amountNumeric"],
  amountYuan: ["amountNumeric"],
  amountCents: ["amountNumeric"],
  amountDisplay: ["amountNumeric", "amountDisplay"],
  status: ["statusLabel", "stageLabel"],
  currentHandler: ["currentHandlerLabel"],
  project: ["projectName"]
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
 * 结算工作台统一聚合服务（方案 B 第 3 期）。
 *
 * - 严格执行 S1（1A 迁出）：已确认/已生效结算彻底退出工作台，沉淀于「结算台账」；
 * - 一次性收口 4 套真实在办结算源表（`SignedContractSettlement`、`ProjectAffiliateSettlementFact`、
 *   `ProjectUpstreamSettlement`、旧 `Settlement` 非生效态），彻底消除旧 `SettlementDraft` 404 行（B12）；
 * - 严守 14 岗结算台账权限边界（`SETTLEMENT_LEDGER_READ_ROLE_KEYS`）：具备台账权者按可见项目读取全貌并获得
 *   `effectiveCrossCount.canReadLedger = true`；其余岗位仅见本人发起/经办/参与单据且 `canReadLedger = false`；
 * - 与 `ContractRelationshipLedgerService(section="settlements")` 100% 同源输出双页对账计数。
 */
@Injectable()
export class SettlementWorkbenchUnifiedService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly visibility: ProjectVisibilityService,
    private readonly relationshipLedger: ContractRelationshipLedgerService,
    @Optional() private readonly audit?: AuditService,
    @Optional() private readonly downloadAnomalyMonitor?: DownloadAnomalyMonitorService
  ) {}

  async listUnified(
    actorUserId: string,
    query: SettlementWorkbenchUnifiedQueryDto = {}
  ): Promise<SettlementWorkbenchUnifiedResponse> {
    const filters = this.parseFilters(query);
    const visibleProjectIds = await this.visibility.visibleProjectIds(actorUserId);
    if (filters.projectId && !visibleProjectIds.includes(filters.projectId)) {
      throw new ForbiddenException("当前账号无权查看该项目的结算工作台");
    }
    const scopedProjectIds = filters.projectId ? [filters.projectId] : visibleProjectIds;
    const roleKeysByProject = scopedProjectIds.length
      ? await this.visibility.effectiveRoleKeysByProject(actorUserId, scopedProjectIds)
      : new Map<string, RoleKey[]>();
    const canReadLedger = this.hasSettlementLedgerAuthority(scopedProjectIds, roleKeysByProject);

    const [allRows, effectiveCrossCount] = await Promise.all([
      scopedProjectIds.length
        ? this.loadUnifiedRows(actorUserId, scopedProjectIds, roleKeysByProject)
        : Promise.resolve<InternalSettlementWorkbenchRow[]>([]),
      canReadLedger
        ? this.computeEffectiveCrossCount(actorUserId, filters.projectId)
        : Promise.resolve(emptyEffectiveCrossCount(false))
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
      effectiveCrossCount
    };
  }

  async getLedgerCrossCounts(
    actorUserId: string,
    projectId?: string
  ): Promise<SettlementLedgerCrossCountsResponse> {
    const normalizedProjectId = projectId?.trim() || undefined;
    const visibleProjectIds = await this.visibility.visibleProjectIds(actorUserId);
    if (normalizedProjectId && !visibleProjectIds.includes(normalizedProjectId)) {
      throw new ForbiddenException("当前账号无权查看该项目的结算对账计数");
    }
    const scopedProjectIds = normalizedProjectId ? [normalizedProjectId] : visibleProjectIds;
    const roleKeysByProject = scopedProjectIds.length
      ? await this.visibility.effectiveRoleKeysByProject(actorUserId, scopedProjectIds)
      : new Map<string, RoleKey[]>();
    const authorizedProjectIds = scopedProjectIds.filter((id) =>
      (roleKeysByProject.get(id) ?? []).some((role) => SETTLEMENT_LEDGER_ROLES.has(role))
    );
    if ((normalizedProjectId || scopedProjectIds.length > 0) && authorizedProjectIds.length === 0) {
      throw new ForbiddenException("当前岗位无权查看结算台账对账计数");
    }

    const [effectiveCrossCount, allRows] = await Promise.all([
      authorizedProjectIds.length
        ? this.computeEffectiveCrossCount(actorUserId, normalizedProjectId)
        : Promise.resolve(emptyEffectiveCrossCount(true)),
      authorizedProjectIds.length
        ? this.loadUnifiedRows(actorUserId, authorizedProjectIds, roleKeysByProject)
        : Promise.resolve<InternalSettlementWorkbenchRow[]>([])
    ]);

    const inProgressByStage = emptyInProgressStageCounts();
    let inProgressTotal = 0;
    for (const row of allRows) {
      if (row.bucket !== "in_progress") continue;
      inProgressTotal += 1;
      if (row.stage === "pending_review") {
        inProgressByStage.pending_review += 1;
      } else if (row.stage === "pending_confirm") {
        inProgressByStage.pending_confirm += 1;
      } else {
        inProgressByStage.legacy_in_progress += 1;
      }
    }

    return {
      effectiveTotal: effectiveCrossCount.effectiveTotal,
      effectiveByCategory: effectiveCrossCount.effectiveByCategory,
      unclassifiedCount: effectiveCrossCount.unclassifiedCount,
      inProgressTotal,
      inProgressByStage
    };
  }

  async exportUnified(
    actorUserId: string,
    exportableProjectIds: string[],
    query: SettlementWorkbenchUnifiedExportQueryDto = {}
  ): Promise<{ fileName: string; buffer: Buffer; exportedRows: number }> {
    const filters = this.parseFilters(query);
    if (filters.projectId && !exportableProjectIds.includes(filters.projectId)) {
      throw new ForbiddenException("当前账号缺少导出所选项目结算工作台的岗位权限");
    }
    const scopedProjectIds = filters.projectId ? [filters.projectId] : exportableProjectIds;
    const roleKeysByProject = scopedProjectIds.length
      ? await this.visibility.effectiveRoleKeysByProject(actorUserId, scopedProjectIds)
      : new Map<string, RoleKey[]>();

    const allRows = scopedProjectIds.length
      ? await this.loadUnifiedRows(actorUserId, scopedProjectIds, roleKeysByProject)
      : [];
    const scopedRows = this.applyNonViewFilters(allRows, filters);
    const matchedRows = this.applyViewAndStageFilters(scopedRows, filters);
    const sortedRows = this.sortRows(matchedRows, filters.sort);

    const viewLabelMap: Record<SettlementWorkbenchBucket, string> = {
      in_progress: "办理中",
      my_drafts: "我的草稿",
      returned_for_revision: "退回待修改",
      ended: "已结束作废"
    };
    const sheetLabel = `结算工作台-${viewLabelMap[filters.effectiveView]}`;

    const columns: LedgerExcelColumn<Record<string, unknown>>[] = [
      { header: "合同分类", key: "relationshipLabel", width: 22 },
      { header: "业务来源", key: "sourceModeLabel", width: 18 },
      { header: "结算编号", key: "code", width: 22, required: true },
      { header: "合同/业务名称", key: "title", width: 30, required: true },
      { header: "结算期间/摘要", key: "period", width: 18 },
      { header: "所属项目", key: "projectName", width: 24, required: true },
      { header: "关联合同编号", key: "contractNo", width: 22 },
      { header: "关联合同名称", key: "contractName", width: 28 },
      { header: "甲方（签约主体）", key: "signingParty", width: 24 },
      { header: "乙方（相对方）", key: "counterparty", width: 24 },
      { header: "结算方向", key: "directionLabel", width: 12 },
      {
        header: "本期金额（元）",
        key: "amountNumeric",
        width: 18,
        kind: "number",
        numFmt: LEDGER_MONEY_FORMAT
      },
      { header: "金额展示", key: "amountDisplay", width: 18 },
      { header: "当前状态", key: "statusLabel", width: 18 },
      { header: "办理阶段", key: "stageLabel", width: 18 },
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
      period: row.period,
      projectName: row.projectName,
      contractNo: row.contractNo ?? "-",
      contractName: row.contractName ?? "-",
      signingParty: row.signingParty,
      counterparty: row.counterparty,
      directionLabel: settlementWorkbenchDirectionLabel(row.direction),
      amountNumeric: row.amountYuan ?? row.amountDisplay,
      amountDisplay: row.amountDisplay,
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
      action: "settlement.workbench_unified.export",
      businessType: "settlement_ledger",
      metadata: {
        view: filters.effectiveView,
        relationship: filters.relationship ?? null,
        stage: filters.stage ?? null,
        direction: filters.direction ?? null,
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

  private hasSettlementLedgerAuthority(
    scopedProjectIds: readonly string[],
    roleKeysByProject: Map<string, RoleKey[]>
  ): boolean {
    return scopedProjectIds.some((projectId) =>
      (roleKeysByProject.get(projectId) ?? []).some((role) => SETTLEMENT_LEDGER_ROLES.has(role))
    );
  }

  private parseFilters(query: SettlementWorkbenchUnifiedQueryDto): ParsedUnifiedFilters {
    const rawView = query.view?.trim();
    if (rawView && !isSettlementWorkbenchBucket(rawView)) {
      throw new BadRequestException("结算工作台视图参数不正确");
    }
    const requestedView = rawView ? (rawView as SettlementWorkbenchBucket) : null;

    const rawRelationship = query.relationship?.trim();
    if (rawRelationship && !VALID_RELATIONSHIPS.has(rawRelationship)) {
      throw new BadRequestException("合同分类筛选参数不正确");
    }

    const rawStage = query.stage?.trim();
    if (rawStage && !isSettlementWorkbenchStageFilter(rawStage)) {
      throw new BadRequestException("办理阶段筛选参数不正确");
    }
    const stage = rawStage ? (rawStage as SettlementWorkbenchStageFilter) : undefined;

    const rawDirection = query.direction?.trim();
    if (rawDirection && !isSettlementWorkbenchDirectionFilter(rawDirection)) {
      throw new BadRequestException("结算方向筛选参数不正确");
    }
    const direction = rawDirection ? (rawDirection as SettlementWorkbenchDirectionFilter) : undefined;

    const effectiveView: SettlementWorkbenchBucket =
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
      relationship: rawRelationship as ContractRelationship | undefined,
      stage,
      direction,
      projectId: query.projectId?.trim() || undefined,
      keyword: query.keyword?.trim().toLowerCase() ?? "",
      fromBoundary,
      toBoundary,
      sort: query.sort?.trim() || "updatedAt:desc",
      page,
      pageSize
    };
  }

  private async computeEffectiveCrossCount(
    actorUserId: string,
    projectId?: string
  ): Promise<SettlementLedgerEffectiveCrossCount> {
    try {
      const ledger = await this.relationshipLedger.list(actorUserId, {
        section: "settlements",
        ...(projectId ? { projectId } : {})
      });
      const effectiveByCategory = emptyCategoryCounts();
      let unclassifiedCount = 0;
      for (const total of ledger.totals) {
        if (
          total.relationship === "inside" ||
          total.relationship === "outside" ||
          total.relationship === "upward" ||
          total.relationship === "owner"
        ) {
          effectiveByCategory[total.relationship] = total.count;
        } else if (total.relationship === "unclassified") {
          unclassifiedCount += total.count;
        }
      }
      return {
        canReadLedger: true,
        effectiveTotal: ledger.rows.length,
        effectiveByCategory,
        unclassifiedCount
      };
    } catch (error) {
      if (error instanceof ForbiddenException) {
        return emptyEffectiveCrossCount(false);
      }
      throw error;
    }
  }

  private async loadUnifiedRows(
    actorUserId: string,
    scopedProjectIds: string[],
    roleKeysByProject: Map<string, RoleKey[]>
  ): Promise<InternalSettlementWorkbenchRow[]> {
    const scope = { projectId: { in: scopedProjectIds } };

    const [
      projects,
      signedSettlements,
      affiliateSettlementFacts,
      upstreamOwnerSettlements,
      legacySettlements,
      legacyInternalLinks
    ] = await Promise.all([
      this.prisma.project.findMany({
        where: { id: { in: scopedProjectIds } },
        select: { id: true, name: true, contractingMode: true }
      }),
      typeof (this.prisma as unknown as { signedContractSettlement?: { findMany?: unknown } })
        .signedContractSettlement?.findMany === "function"
        ? this.prisma.signedContractSettlement.findMany({
            where: { ...scope, state: { not: "confirmed" } },
            orderBy: { updatedAt: "desc" }
          })
        : Promise.resolve([]),
      typeof (this.prisma as unknown as { projectAffiliateSettlementFact?: { findMany?: unknown } })
        .projectAffiliateSettlementFact?.findMany === "function"
        ? this.prisma.projectAffiliateSettlementFact.findMany({
            where: { ...scope, status: { not: "confirmed" } },
            orderBy: { updatedAt: "desc" }
          })
        : Promise.resolve([]),
      typeof (this.prisma as unknown as { projectUpstreamSettlement?: { findMany?: unknown } })
        .projectUpstreamSettlement?.findMany === "function"
        ? this.prisma.projectUpstreamSettlement.findMany({
            where: {
              ...scope,
              OR: [{ status: { not: "confirmed" } }, { voidedAt: { not: null } }]
            },
            orderBy: { updatedAt: "desc" }
          })
        : Promise.resolve([]),
      typeof (this.prisma as unknown as { settlement?: { findMany?: unknown } }).settlement
        ?.findMany === "function"
        ? this.prisma.settlement.findMany({
            where: {
              ...scope,
              status: { notIn: ["effective", "partially_paid", "paid"] }
            },
            orderBy: { updatedAt: "desc" }
          })
        : Promise.resolve([]),
      typeof (this.prisma as unknown as { projectAffiliateSettlementFact?: { findMany?: unknown } })
        .projectAffiliateSettlementFact?.findMany === "function"
        ? this.prisma.projectAffiliateSettlementFact.findMany({
            where: { ...scope, status: "confirmed", affiliateCompanyContractId: { not: null } },
            select: { contractLedgerId: true }
          })
        : Promise.resolve([])
    ]);

    const projectById = new Map<string, ProjectInfo>(
      projects.map((project) => [
        project.id,
        {
          id: project.id,
          name: project.name,
          contractingMode: project.contractingMode ?? null
        }
      ])
    );
    const legacyInternalLedgerIds = new Set(
      legacyInternalLinks
        .map((item) => item.contractLedgerId)
        .filter((id): id is string => typeof id === "string" && id.length > 0)
    );

    const rolesFor = (projectId: string): RoleKey[] => roleKeysByProject.get(projectId) ?? [];
    const hasLedgerRead = (projectId: string): boolean =>
      rolesFor(projectId).some((role) => SETTLEMENT_LEDGER_ROLES.has(role));
    const canSuperviseDrafts = (projectId: string): boolean =>
      rolesFor(projectId).includes("contract_director");
    const canRegisterSigned = (projectId: string): boolean => {
      const roles = rolesFor(projectId);
      return roles.includes("contract_staff") || roles.includes("contract_director");
    };
    const canReviewSigned = (projectId: string): boolean =>
      rolesFor(projectId).includes("contract_director");
    const canOpenProjectOverview = (projectId: string): boolean =>
      rolesFor(projectId).some((role) => PROJECT_OVERVIEW_ROLES.has(role));
    const canOpenOwnerPage = (projectId: string): boolean =>
      rolesFor(projectId).some((role) => OWNER_SETTLEMENT_READ_ROLES.has(role));

    // 1. Visibility filter for SignedContractSettlement:
    // Both drafts (`my_drafts`) and returned-for-revision (`returned_for_revision`) are strictly private to
    // the owner or project contract_director (matching jg_list_signed_settlements_v1 SQL & contract privacy baseline).
    const visibleSigned = signedSettlements.filter((row) => {
      const cls = classifySignedContractSettlementForWorkbench({ state: row.state });
      if (!cls.includeInWorkbench) return false;
      if (cls.bucket === "my_drafts" || cls.bucket === "returned_for_revision") {
        return row.ownerUserId === actorUserId || canSuperviseDrafts(row.projectId);
      }
      return (
        hasLedgerRead(row.projectId) ||
        row.ownerUserId === actorUserId ||
        row.reviewedByUserId === actorUserId
      );
    });

    // 2. Visibility filter for ProjectAffiliateSettlementFact.
    const visibleAffiliate = affiliateSettlementFacts.filter((row) => {
      const cls = classifyAffiliateSettlementFactForWorkbench({ status: row.status });
      if (!cls.includeInWorkbench) return false;
      return (
        hasLedgerRead(row.projectId) ||
        row.recordedByUserId === actorUserId ||
        row.confirmedByUserId === actorUserId
      );
    });

    // 3. Visibility filter for ProjectUpstreamSettlement.
    const visibleUpstream = upstreamOwnerSettlements.filter((row) => {
      const cls = classifyUpstreamOwnerSettlementForWorkbench({
        status: row.status,
        voidedAt: row.voidedAt
      });
      if (!cls.includeInWorkbench) return false;
      return (
        hasLedgerRead(row.projectId) ||
        row.recordedByUserId === actorUserId ||
        row.confirmedByUserId === actorUserId
      );
    });

    // 4. Visibility filter for legacy Settlement:
    // - All 14 SETTLEMENT_LEDGER_READ_ROLE_KEYS roles can see the row in the unified workbench table;
    // - Only 10 SENSITIVE_LEDGER_READ_ROLE_KEYS roles, the preparer, or approval participants can open
    //   `/结算管理/:id` (GET /settlements/:id enforces sensitiveBusinessReadAllowed); others get targetPath=""
    //   so the frontend opens the in-page readonly summary dialog instead of hitting 404.
    const candidateLegacy = legacySettlements.filter((row) =>
      classifyLegacySettlementForWorkbench({ status: row.status }).includeInWorkbench
    );
    const nonSensitiveLegacyCandidates = candidateLegacy.filter(
      (row) => !hasSensitiveLedgerReadRole("settlement", rolesFor(row.projectId))
    );
    const allowedLegacyDetailIds = nonSensitiveLegacyCandidates.length
      ? await sensitiveBusinessReadAllowedBatch(
          this.prisma,
          "settlement",
          actorUserId,
          nonSensitiveLegacyCandidates.map((row) => ({
            businessId: row.id,
            roleKeys: rolesFor(row.projectId),
            preparedByUserId: row.preparedByUserId
          }))
        )
      : new Set<string>();
    const canOpenLegacyDetail = (row: { id: string; projectId: string }): boolean =>
      hasSensitiveLedgerReadRole("settlement", rolesFor(row.projectId)) ||
      allowedLegacyDetailIds.has(row.id);
    const visibleLegacy = candidateLegacy.filter((row) => {
      const cls = classifyLegacySettlementForWorkbench({ status: row.status });
      if (cls.bucket === "my_drafts" || cls.bucket === "returned_for_revision") {
        return row.preparedByUserId === actorUserId || canSuperviseDrafts(row.projectId);
      }
      return hasLedgerRead(row.projectId) || allowedLegacyDetailIds.has(row.id);
    });

    // Batch-load referenced contracts, contract versions, outside contract facts, upward contracts, users, approvals, and role holders.
    const downstreamContractIds = [
      ...new Set([
        ...visibleSigned
          .filter((row) => row.contractKind === "downstream")
          .map((row) => row.contractId),
        ...visibleLegacy.map((row) => row.contractId)
      ])
    ];
    const legacyContractVersionIds = [
      ...new Set(
        visibleLegacy
          .map((row) => row.contractVersionId)
          .filter((id): id is string => typeof id === "string" && id.length > 0)
      )
    ];
    const outsideLedgerIds = [
      ...new Set([
        ...visibleSigned
          .filter((row) => row.contractKind === "outside_fact")
          .map((row) => row.contractId),
        ...visibleAffiliate
          .filter((row) => !row.affiliateCompanyContractId)
          .map((row) => row.contractLedgerId)
      ])
    ];
    const upwardContractIds = [
      ...new Set([
        ...visibleSigned
          .filter((row) => row.contractKind === "upward")
          .map((row) => row.contractId),
        ...visibleAffiliate
          .map((row) => row.affiliateCompanyContractId)
          .filter((id): id is string => typeof id === "string" && id.length > 0)
      ])
    ];
    const userIds = [
      ...new Set(
        [
          ...visibleSigned.flatMap((row) => [row.ownerUserId, row.reviewedByUserId]),
          ...visibleAffiliate.flatMap((row) => [row.recordedByUserId, row.confirmedByUserId]),
          ...visibleUpstream.flatMap((row) => [row.recordedByUserId, row.confirmedByUserId]),
          ...visibleLegacy.map((row) => row.preparedByUserId)
        ].filter((id): id is string => typeof id === "string" && id.length > 0)
      )
    ];

    const roleRequests: RoleHolderLookupRequest[] = [];
    for (const row of visibleSigned) {
      if (row.state === "pending_review") {
        roleRequests.push({
          key: `signed:${row.id}`,
          roleKeys: ["contract_director"],
          projectId: row.projectId,
          scope: "any"
        });
      }
    }
    for (const row of visibleAffiliate) {
      if (row.status === "pending_confirm") {
        roleRequests.push({
          key: `affiliate:${row.id}`,
          roleKeys: ["contract_director"],
          projectId: row.projectId,
          scope: "any"
        });
      }
    }
    for (const row of visibleUpstream) {
      if (row.status === "pending_confirm" && !row.voidedAt) {
        roleRequests.push({
          key: `upstream:${row.id}`,
          roleKeys: ["contract_director"],
          projectId: row.projectId,
          scope: "any"
        });
      }
    }
    const legacyApprovalIds: string[] = [];
    const legacyReasonBusinessIds: string[] = [];
    const legacyProjectById = new Map<string, string | null>();
    for (const row of visibleLegacy) {
      const cls = classifyLegacySettlementForWorkbench({ status: row.status });
      if (cls.bucket === "returned_for_revision" || cls.bucket === "ended") {
        legacyReasonBusinessIds.push(row.id);
      }
      if (isSettlementInApprovalStatus(row.status)) {
        legacyApprovalIds.push(row.id);
        legacyProjectById.set(row.id, row.projectId);
      } else if (row.status === "approved_pending_archive") {
        roleRequests.push({
          key: `legacy:${row.id}`,
          roleKeys: ["contract_staff", "contract_director"],
          projectId: row.projectId,
          scope: "any"
        });
      } else if (row.status === "pending_archive_confirm" || row.status === "archive_pending") {
        roleRequests.push({
          key: `legacy:${row.id}`,
          roleKeys: ["contract_director"],
          projectId: row.projectId,
          scope: "any"
        });
      }
    }

    const [
      contracts,
      contractVersions,
      outsideContractFacts,
      upwardContracts,
      users,
      activeLegacyApprovals,
      legacyReasonInstances,
      roleHolders
    ] = await Promise.all([
      downstreamContractIds.length && typeof this.prisma.contract?.findMany === "function"
        ? this.prisma.contract.findMany({
            where: { id: { in: downstreamContractIds } },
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
      (downstreamContractIds.length || legacyContractVersionIds.length) &&
      typeof this.prisma.contractVersion?.findMany === "function"
        ? this.prisma.contractVersion.findMany({
            where: {
              OR: [
                ...(downstreamContractIds.length
                  ? [{ contractId: { in: downstreamContractIds } }]
                  : []),
                ...(legacyContractVersionIds.length
                  ? [{ id: { in: legacyContractVersionIds } }]
                  : [])
              ]
            },
            orderBy: [{ versionNo: "desc" }],
            select: {
              id: true,
              contractId: true,
              versionNo: true,
              status: true,
              signingSubjectType: true,
              companyEntityIdSnapshot: true,
              companyEntityVersionId: true,
              companyEntityNameSnapshot: true,
              affiliateNameSnapshot: true,
              draftData: true
            }
          })
        : Promise.resolve([]),
      outsideLedgerIds.length &&
      typeof (this.prisma as unknown as { projectAffiliateContractFact?: { findMany?: unknown } })
        .projectAffiliateContractFact?.findMany === "function"
        ? this.prisma.projectAffiliateContractFact.findMany({
            where: { ledgerId: { in: outsideLedgerIds }, entryKind: "original" },
            select: {
              id: true,
              ledgerId: true,
              externalContractReference: true,
              affiliateNameSnapshot: true,
              counterpartyName: true
            }
          })
        : Promise.resolve([]),
      upwardContractIds.length &&
      typeof (this.prisma as unknown as { projectAffiliateCompanyContract?: { findMany?: unknown } })
        .projectAffiliateCompanyContract?.findMany === "function"
        ? this.prisma.projectAffiliateCompanyContract.findMany({
            where: { id: { in: upwardContractIds } },
            select: {
              id: true,
              contractReference: true,
              contractName: true,
              affiliateNameSnapshot: true,
              companyEntityNameSnapshot: true
            }
          })
        : Promise.resolve([]),
      userIds.length && typeof this.prisma.user?.findMany === "function"
        ? this.prisma.user.findMany({
            where: { id: { in: userIds } },
            select: { id: true, name: true }
          })
        : Promise.resolve([]),
      legacyApprovalIds.length
        ? loadActiveApprovalSummaries(this.prisma, "settlement", legacyApprovalIds, {
            projectIdByBusinessId: legacyProjectById,
            prioritizeUserId: actorUserId
          })
        : Promise.resolve(new Map()),
      legacyReasonBusinessIds.length &&
      typeof this.prisma.approvalInstance?.findMany === "function"
        ? this.prisma.approvalInstance.findMany({
            where: {
              businessType: "settlement",
              businessId: { in: legacyReasonBusinessIds }
            },
            orderBy: { createdAt: "desc" },
            select: { id: true, businessId: true, status: true }
          })
        : Promise.resolve([]),
      roleRequests.length
        ? resolveRoleHolderNamesBatch(this.prisma, roleRequests)
        : Promise.resolve(new Map<string, string[]>())
    ]);

    const latestReasonInstanceBySettlementId = new Map<string, string>();
    for (const inst of legacyReasonInstances) {
      if (!latestReasonInstanceBySettlementId.has(inst.businessId)) {
        latestReasonInstanceBySettlementId.set(inst.businessId, inst.id);
      }
    }
    const reasonInstanceIds = [...new Set(latestReasonInstanceBySettlementId.values())];
    const reasonActionLogs =
      reasonInstanceIds.length &&
      typeof this.prisma.approvalActionLog?.findMany === "function"
        ? await this.prisma.approvalActionLog.findMany({
            where: {
              approvalInstanceId: { in: reasonInstanceIds },
              action: {
                in: [
                  "return_to_applicant",
                  "return_to_previous",
                  "return",
                  "withdraw",
                  "reject",
                  "reject_previous",
                  "abandon_application"
                ]
              }
            },
            orderBy: { createdAt: "desc" },
            select: { approvalInstanceId: true, action: true, comment: true, metadata: true }
          })
        : [];
    const legacyReasonByInstanceId = new Map<string, string>();
    for (const log of reasonActionLogs) {
      if (legacyReasonByInstanceId.has(log.approvalInstanceId)) continue;
      const reason =
        asNonEmptyString((log as { comment?: unknown }).comment) ??
        extractReturnReasonFromMetadata(log.metadata);
      if (reason) legacyReasonByInstanceId.set(log.approvalInstanceId, reason);
    }

    const contractById = new Map(contracts.map((c) => [c.id, c]));
    const versionById = new Map(contractVersions.map((v) => [v.id, v]));
    const latestVersionByContractId = new Map<string, (typeof contractVersions)[number]>();
    for (const v of contractVersions) {
      const existing = latestVersionByContractId.get(v.contractId);
      if (
        !existing ||
        (v.status === "effective" && existing.status !== "effective") ||
        (v.status === existing.status && v.versionNo > existing.versionNo)
      ) {
        latestVersionByContractId.set(v.contractId, v);
      }
    }
    const outsideByLedgerId = new Map(outsideContractFacts.map((f) => [f.ledgerId, f]));
    const upwardById = new Map(upwardContracts.map((u) => [u.id, u]));
    const userNameById = new Map(users.map((u) => [u.id, u.name]));

    const dedup = new Map<string, InternalSettlementWorkbenchRow>();
    const putRow = (row: InternalSettlementWorkbenchRow) => {
      if (!dedup.has(row.rowKey)) {
        dedup.set(row.rowKey, row);
      }
    };

    // Map Source 1: SignedContractSettlement
    for (const row of visibleSigned) {
      const cls = classifySignedContractSettlementForWorkbench({ state: row.state });
      if (!cls.includeInWorkbench || !cls.bucket || !cls.stage) continue;

      const project = projectById.get(row.projectId);
      const ownerName = userNameById.get(row.ownerUserId) ?? "合同经办人";
      const frozen = readSignedSettlementContractSource(row.confirmedContractSource, row.contractKind);

      let relationship: ContractRelationship = "unclassified";
      let contractNo: string | null = null;
      let contractName: string | null = null;
      let signingParty = "签约主体待核对";
      let counterparty = "相对方待核对";

      if (frozen) {
        relationship = frozen.relationship;
        contractName = frozen.name;
        signingParty = frozen.signingParty ?? signingParty;
        counterparty = frozen.counterparty ?? counterparty;
      }

      if (row.contractKind === "downstream") {
        const contract = contractById.get(row.contractId);
        const version = latestVersionByContractId.get(row.contractId);
        contractNo = contract?.code ?? contract?.temporaryCode ?? null;
        contractName = contract?.name ?? contractName;
        if (contract?.counterparty) counterparty = contract.counterparty;
        if (version) {
          relationship = downstreamContractRelationship(version);
          const isUpward =
            relationship === "upward" ||
            version.signingSubjectType === "upward" ||
            isHistoricalUpwardDraft(version.draftData);
          signingParty =
            version.signingSubjectType === "affiliate" || isUpward
              ? (version.affiliateNameSnapshot ??
                  readHistoricalUpwardAffiliateName(version.draftData) ??
                  signingParty)
              : (version.companyEntityNameSnapshot ?? contract?.companyEntityName ?? signingParty);
        } else if (contract?.companyEntityName) {
          signingParty = contract.companyEntityName;
        }
      } else if (row.contractKind === "outside_fact") {
        const fact = outsideByLedgerId.get(row.contractId);
        relationship = legacyInternalLedgerIds.has(row.contractId) ? "unclassified" : "outside";
        contractNo = fact?.externalContractReference ?? null;
        contractName = fact?.externalContractReference ?? contractName;
        if (fact?.affiliateNameSnapshot) signingParty = fact.affiliateNameSnapshot;
        if (fact?.counterpartyName) counterparty = fact.counterpartyName;
      } else if (row.contractKind === "upward") {
        const upward = upwardById.get(row.contractId);
        relationship = "upward";
        contractNo = upward?.contractReference ?? null;
        contractName = upward?.contractName ?? contractName;
        if (upward?.affiliateNameSnapshot) signingParty = upward.affiliateNameSnapshot;
        if (upward?.companyEntityNameSnapshot) counterparty = upward.companyEntityNameSnapshot;
      }

      const units = scaledYuan4(row.amountYuan);
      const amountYuan = units !== null ? formatUnitsAsYuan(units) : null;
      const amountCents =
        units !== null && units % 100n === 0n ? (units / 100n).toString() : null;
      const amountDisplay = units !== null ? formatUnitsAsDisplay(units) : "待填写";
      const direction = resolveSettlementDirectionFromUnits(units);

      let currentHandlerNames: string[] = [];
      let currentHandlerMode: "single" | "any" | "all" = "single";
      let currentHandlerSubtitle: string | null = cls.statusLabel;
      let isMyTurn = false;

      if (cls.stage === "draft") {
        currentHandlerNames = [ownerName];
        currentHandlerSubtitle = "草稿待提交";
        isMyTurn = row.ownerUserId === actorUserId;
      } else if (cls.stage === "pending_review") {
        const holders = roleHolders.get(`signed:${row.id}`) ?? [];
        currentHandlerNames = holders;
        currentHandlerMode = holders.length > 1 ? "any" : "single";
        currentHandlerSubtitle = "待合同主管复核";
        isMyTurn = canReviewSigned(row.projectId);
      } else if (cls.stage === "returned") {
        currentHandlerNames = [ownerName];
        currentHandlerSubtitle = "退回待修改";
        isMyTurn = row.ownerUserId === actorUserId;
      } else {
        currentHandlerNames = [];
        currentHandlerSubtitle = cls.statusLabel;
        isMyTurn = false;
      }

      const currentHandlerLabel = formatHandlerNames(
        currentHandlerNames,
        currentHandlerSubtitle ?? cls.statusLabel
      );

      const hasSignedPageAccess = canRegisterSigned(row.projectId);
      const targetPath = hasSignedPageAccess
        ? `/结算工作台/已签登记?projectId=${encodeURIComponent(row.projectId)}&contractId=${encodeURIComponent(row.contractId)}&settlementId=${encodeURIComponent(row.id)}`
        : "";
      let primaryActionLabel = hasSignedPageAccess ? "查看详情" : "查看摘要";
      if (hasSignedPageAccess) {
        if (cls.stage === "pending_review" && canReviewSigned(row.projectId)) {
          primaryActionLabel = "去复核";
        } else if (cls.stage === "draft" && row.ownerUserId === actorUserId) {
          primaryActionLabel = "继续编辑";
        } else if (cls.stage === "returned" && row.ownerUserId === actorUserId) {
          primaryActionLabel = "修改重提";
        }
      }

      const codeText = row.number?.trim() || "草稿未编号";
      const categoryKey = row.settlementCategory ?? null;

      putRow({
        rowKey: `signed_contract_settlement:${row.id}`,
        recordKind: "signed_contract_settlement",
        entityId: row.id,
        settlementId: row.id,
        sourceMode: "signed_settlement",
        sourceModeLabel: settlementWorkbenchSourceModeLabel("signed_settlement"),
        relationship,
        relationshipLabel: CONTRACT_RELATIONSHIP_LABELS[relationship],
        direction,
        code: codeText,
        title: contractName ?? (codeText !== "草稿未编号" ? codeText : "已签结算登记"),
        period: codeText,
        projectId: row.projectId,
        projectName: project?.name ?? row.projectId,
        projectContractingMode: project?.contractingMode ?? null,
        contractKind: row.contractKind,
        contractId: row.contractId,
        contractNo,
        contractName,
        signingParty,
        counterparty,
        settlementCategory: categoryKey,
        settlementCategoryLabel: categoryKey ? (SETTLEMENT_CATEGORY_LABELS[categoryKey] ?? null) : null,
        amountCents,
        amountYuan,
        amountDisplay,
        payableAmountYuan: formatOptionalDecimalYuan(row.payableAmountYuan),
        retentionWithheldYuan: formatOptionalDecimalYuan(row.retentionWithheldYuan),
        deductionAmountYuan: formatOptionalDecimalYuan(row.deductionAmountYuan),
        status: cls.effectiveStatus,
        statusLabel: cls.statusLabel,
        bucket: cls.bucket,
        stage: cls.stage,
        stageLabel: settlementWorkbenchStageLabel(cls.stage),
        currentHandlerLabel,
        currentHandlerNames,
        currentHandlerMode,
        currentHandlerSubtitle,
        isMyTurn,
        returnReason: row.reviewReason?.trim() || null,
        ownerUserId: row.ownerUserId,
        ownerName,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
        targetPath,
        primaryActionLabel,
        canDeleteDraft:
          row.state === "draft" && row.ownerUserId === actorUserId && hasSignedPageAccess,
        draftRevision: row.state === "draft" ? row.revision : null,
        sortAmountUnits: units
      });
    }

    // Map Source 2: ProjectAffiliateSettlementFact
    for (const row of visibleAffiliate) {
      const cls = classifyAffiliateSettlementFactForWorkbench({ status: row.status });
      if (!cls.includeInWorkbench || !cls.bucket || !cls.stage) continue;

      const project = projectById.get(row.projectId);
      const ownerName = userNameById.get(row.recordedByUserId) ?? "登记人";
      const upper = row.affiliateCompanyContractId
        ? upwardById.get(row.affiliateCompanyContractId)
        : null;
      const outsideContract = !row.affiliateCompanyContractId
        ? outsideByLedgerId.get(row.contractLedgerId)
        : null;
      const relationship: ContractRelationship = row.affiliateCompanyContractId
        ? upper
          ? "upward"
          : "unclassified"
        : legacyInternalLedgerIds.has(row.contractLedgerId)
          ? "unclassified"
          : "outside";

      const rawCents = dbMoneyToBigInt(row.amountCents, "结算金额");
      const signedCents = row.effectDirection === "decrease" ? -rawCents : rawCents;
      const units = signedCents * 100n;
      const direction = resolveSettlementDirectionFromUnits(units);

      let currentHandlerNames: string[] = [];
      let currentHandlerMode: "single" | "any" | "all" = "single";
      let currentHandlerSubtitle: string | null = cls.statusLabel;
      let isMyTurn = false;

      if (cls.stage === "pending_confirm") {
        const holders = roleHolders.get(`affiliate:${row.id}`) ?? [];
        currentHandlerNames = holders;
        currentHandlerMode = holders.length > 1 ? "any" : "single";
        currentHandlerSubtitle = "待合同主管确认";
        isMyTurn = canReviewSigned(row.projectId);
      } else if (cls.stage === "returned") {
        currentHandlerNames = [ownerName];
        currentHandlerSubtitle = "退回待修改";
        isMyTurn = row.recordedByUserId === actorUserId;
      } else {
        currentHandlerNames = [];
        currentHandlerSubtitle = cls.statusLabel;
      }

      const hasOverviewAccess = canOpenProjectOverview(row.projectId);
      const targetPath = hasOverviewAccess
        ? `/项目经营?projectId=${encodeURIComponent(row.projectId)}&tab=affiliate-business&subTab=settlement&recordId=${encodeURIComponent(row.id)}`
        : "";
      const primaryActionLabel = !hasOverviewAccess
        ? "查看摘要"
        : cls.stage === "pending_confirm" && canReviewSigned(row.projectId)
          ? "去确认"
          : "查看详情";

      putRow({
        rowKey: `affiliate_settlement_fact:${row.id}`,
        recordKind: "affiliate_settlement_fact",
        entityId: row.id,
        settlementId: null,
        sourceMode: "affiliate_settlement_record",
        sourceModeLabel: settlementWorkbenchSourceModeLabel("affiliate_settlement_record"),
        relationship,
        relationshipLabel: CONTRACT_RELATIONSHIP_LABELS[relationship],
        direction,
        code: row.periodLabel || "表外结算补录",
        title: upper?.contractName ?? outsideContract?.externalContractReference ?? row.periodLabel,
        period: row.periodLabel,
        projectId: row.projectId,
        projectName: project?.name ?? row.projectId,
        projectContractingMode: project?.contractingMode ?? null,
        contractKind: row.affiliateCompanyContractId ? "upward" : "outside_fact",
        contractId: row.affiliateCompanyContractId ?? row.contractLedgerId,
        contractNo: upper?.contractReference ?? outsideContract?.externalContractReference ?? null,
        contractName: upper?.contractName ?? outsideContract?.externalContractReference ?? null,
        signingParty: row.affiliateNameSnapshot,
        counterparty: row.counterpartyName,
        settlementCategory: null,
        settlementCategoryLabel: null,
        amountCents: signedCents.toString(),
        amountYuan: formatUnitsAsYuan(units),
        amountDisplay: formatUnitsAsDisplay(units),
        payableAmountYuan: null,
        retentionWithheldYuan: null,
        deductionAmountYuan: null,
        status: cls.effectiveStatus,
        statusLabel: cls.statusLabel,
        bucket: cls.bucket,
        stage: cls.stage,
        stageLabel: settlementWorkbenchStageLabel(cls.stage),
        currentHandlerLabel: formatHandlerNames(
          currentHandlerNames,
          currentHandlerSubtitle ?? cls.statusLabel
        ),
        currentHandlerNames,
        currentHandlerMode,
        currentHandlerSubtitle,
        isMyTurn,
        returnReason: null,
        ownerUserId: row.recordedByUserId,
        ownerName,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
        targetPath,
        primaryActionLabel,
        canDeleteDraft: false,
        draftRevision: null,
        sortAmountUnits: units
      });
    }

    // Map Source 3: ProjectUpstreamSettlement (legacy owner settlements)
    for (const row of visibleUpstream) {
      const cls = classifyUpstreamOwnerSettlementForWorkbench({
        status: row.status,
        voidedAt: row.voidedAt
      });
      if (!cls.includeInWorkbench || !cls.bucket || !cls.stage) continue;

      const project = projectById.get(row.projectId);
      const ownerName = userNameById.get(row.recordedByUserId) ?? "登记人";
      const approvedCents = dbMoneyToBigInt(row.approvedAmountCents, "业主结算金额");
      const units = approvedCents * 100n;
      const direction = resolveSettlementDirectionFromUnits(units);

      let currentHandlerNames: string[] = [];
      let currentHandlerMode: "single" | "any" | "all" = "single";
      let currentHandlerSubtitle: string | null = cls.statusLabel;
      let isMyTurn = false;

      if (cls.stage === "pending_confirm") {
        const holders = roleHolders.get(`upstream:${row.id}`) ?? [];
        currentHandlerNames = holders;
        currentHandlerMode = holders.length > 1 ? "any" : "single";
        currentHandlerSubtitle = "待合同主管确认";
        isMyTurn = canReviewSigned(row.projectId);
      } else if (cls.stage === "returned") {
        currentHandlerNames = [ownerName];
        currentHandlerSubtitle = "退回待修改";
        isMyTurn = row.recordedByUserId === actorUserId;
      } else {
        currentHandlerNames = [];
        currentHandlerSubtitle = cls.statusLabel;
      }

      const hasOwnerPageAccess = canOpenOwnerPage(row.projectId);
      const targetPath = hasOwnerPageAccess
        ? `/业主结算与收款?projectId=${encodeURIComponent(row.projectId)}`
        : "";
      const primaryActionLabel = !hasOwnerPageAccess
        ? "查看摘要"
        : cls.stage === "pending_confirm" && canReviewSigned(row.projectId)
          ? "去确认"
          : "查看详情";

      putRow({
        rowKey: `upstream_owner_settlement:${row.id}`,
        recordKind: "upstream_owner_settlement",
        entityId: row.id,
        settlementId: null,
        sourceMode: "owner_settlement_record",
        sourceModeLabel: settlementWorkbenchSourceModeLabel("owner_settlement_record"),
        relationship: "owner",
        relationshipLabel: CONTRACT_RELATIONSHIP_LABELS.owner,
        direction,
        code: row.periodLabel || "业主结算",
        title: row.periodLabel || "业主结算登记",
        period: row.periodLabel || "业主结算",
        projectId: row.projectId,
        projectName: project?.name ?? row.projectId,
        projectContractingMode: project?.contractingMode ?? null,
        contractKind: null,
        contractId: null,
        contractNo: null,
        contractName: null,
        signingParty: row.approvingPartyName,
        counterparty: row.affiliateNameSnapshot ?? "施工企业",
        settlementCategory: row.isFinal ? "final" : "progress",
        settlementCategoryLabel: row.isFinal ? "最终结算" : "进度结算",
        amountCents: approvedCents.toString(),
        amountYuan: formatUnitsAsYuan(units),
        amountDisplay: formatUnitsAsDisplay(units),
        payableAmountYuan: null,
        retentionWithheldYuan: null,
        deductionAmountYuan: null,
        status: cls.effectiveStatus,
        statusLabel: cls.statusLabel,
        bucket: cls.bucket,
        stage: cls.stage,
        stageLabel: settlementWorkbenchStageLabel(cls.stage),
        currentHandlerLabel: formatHandlerNames(
          currentHandlerNames,
          currentHandlerSubtitle ?? cls.statusLabel
        ),
        currentHandlerNames,
        currentHandlerMode,
        currentHandlerSubtitle,
        isMyTurn,
        returnReason: row.voidReason?.trim() || null,
        ownerUserId: row.recordedByUserId,
        ownerName,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
        targetPath,
        primaryActionLabel,
        canDeleteDraft: false,
        draftRevision: null,
        sortAmountUnits: units
      });
    }

    // Map Source 4: Legacy Settlement (non-effective only; NO SettlementDraft rows!)
    for (const row of visibleLegacy) {
      const cls = classifyLegacySettlementForWorkbench({ status: row.status });
      if (!cls.includeInWorkbench || !cls.bucket || !cls.stage) continue;

      const project = projectById.get(row.projectId);
      const contract = contractById.get(row.contractId);
      const version = versionById.get(row.contractVersionId) ?? latestVersionByContractId.get(row.contractId);
      const relationship: ContractRelationship = version
        ? downstreamContractRelationship(version)
        : "unclassified";
      const isUpward =
        relationship === "upward" ||
        version?.signingSubjectType === "upward" ||
        isHistoricalUpwardDraft(version?.draftData ?? null);
      const signingParty = version
        ? version.signingSubjectType === "affiliate" || isUpward
          ? (version.affiliateNameSnapshot ??
              readHistoricalUpwardAffiliateName(version.draftData) ??
              "待核对施工企业")
          : (version.companyEntityNameSnapshot ?? contract?.companyEntityName ?? "待核对我方公司")
        : (contract?.companyEntityName ?? "待核对");
      const counterparty = contract?.counterparty ?? "待核对";
      const ownerName = row.preparedByUserId
        ? (userNameById.get(row.preparedByUserId) ?? "经办人")
        : "经办人";

      const cents = dbMoneyToBigInt(row.amountCents, "结算金额");
      const units = cents * 100n;
      const direction = resolveSettlementDirectionFromUnits(units);

      let currentHandlerNames: string[] = [];
      let currentHandlerMode: "single" | "any" | "all" = "single";
      let currentHandlerSubtitle: string | null = cls.statusLabel;
      let myApprovalTurnState: "current" | "upcoming" | "none" | null = null;
      let nodesAheadCount: number | null = null;
      let myUpcomingNodeName: string | null = null;
      let isMyTurn = false;

      if (isSettlementInApprovalStatus(row.status)) {
        const approval = activeLegacyApprovals.get(row.id);
        if (approval) {
          currentHandlerNames = approval.currentHandlerNames;
          currentHandlerMode = approval.currentHandlerMode;
          currentHandlerSubtitle = approval.currentHandlerSubtitle ?? "审批中";
          myApprovalTurnState = approval.myApprovalTurnState ?? null;
          nodesAheadCount = approval.nodesAheadCount ?? null;
          myUpcomingNodeName = approval.myUpcomingNodeName ?? null;
          isMyTurn = approval.myApprovalTurnState === "current";
        } else {
          currentHandlerSubtitle = "审批中";
        }
      } else if (row.status === "approved_pending_archive") {
        const holders = roleHolders.get(`legacy:${row.id}`) ?? [];
        currentHandlerNames = holders;
        currentHandlerMode = holders.length > 1 ? "any" : "single";
        currentHandlerSubtitle = "待上传签认件";
        isMyTurn = canRegisterSigned(row.projectId);
      } else if (row.status === "pending_archive_confirm" || row.status === "archive_pending") {
        const holders = roleHolders.get(`legacy:${row.id}`) ?? [];
        currentHandlerNames = holders;
        currentHandlerMode = holders.length > 1 ? "any" : "single";
        currentHandlerSubtitle = "待合同主管确认归档";
        isMyTurn = canReviewSigned(row.projectId);
      } else if (row.status === "pending_generation") {
        currentHandlerSubtitle = "系统生成结算文件中";
      } else if (cls.bucket === "returned_for_revision") {
        currentHandlerNames = [ownerName];
        currentHandlerSubtitle = row.status === "withdrawn" ? "已撤回待修改" : "退回待修改";
        isMyTurn = row.preparedByUserId === actorUserId;
      } else {
        // B15: 永久驳回/作废/放弃不挂经办待办人
        currentHandlerNames = [];
        currentHandlerSubtitle = cls.statusLabel;
        isMyTurn = false;
      }

      const hasLegacyDetailAccess = canOpenLegacyDetail(row);
      let primaryActionLabel = hasLegacyDetailAccess ? "查看详情" : "查看摘要";
      if (hasLegacyDetailAccess) {
        if (isMyTurn && isSettlementInApprovalStatus(row.status)) {
          primaryActionLabel = "去审批";
        } else if (isMyTurn && row.status === "approved_pending_archive") {
          primaryActionLabel = "上传签认件";
        } else if (
          isMyTurn &&
          (row.status === "pending_archive_confirm" || row.status === "archive_pending")
        ) {
          primaryActionLabel = "确认归档";
        }
      }

      const payableCents =
        row.payableAmountCents !== null && row.payableAmountCents !== undefined
          ? dbMoneyToBigInt(row.payableAmountCents, "应付金额")
          : null;

      putRow({
        rowKey: `legacy_settlement:${row.id}`,
        recordKind: "legacy_settlement",
        entityId: row.id,
        settlementId: row.id,
        sourceMode: "legacy_system_settlement",
        sourceModeLabel: settlementWorkbenchSourceModeLabel("legacy_system_settlement"),
        relationship,
        relationshipLabel: CONTRACT_RELATIONSHIP_LABELS[relationship],
        direction,
        code: row.code,
        title: contract?.name ?? row.code,
        period: row.periodLabel,
        projectId: row.projectId,
        projectName: project?.name ?? row.projectId,
        projectContractingMode: project?.contractingMode ?? null,
        contractKind: "downstream",
        contractId: row.contractId,
        contractNo: contract?.code ?? contract?.temporaryCode ?? null,
        contractName: contract?.name ?? null,
        signingParty,
        counterparty,
        settlementCategory: row.isFinal ? "final" : "progress",
        settlementCategoryLabel: row.isFinal ? "最终结算" : "进度结算",
        amountCents: cents.toString(),
        amountYuan: formatUnitsAsYuan(units),
        amountDisplay: formatUnitsAsDisplay(units),
        payableAmountYuan: payableCents !== null ? formatUnitsAsYuan(payableCents * 100n) : null,
        retentionWithheldYuan: null,
        deductionAmountYuan: null,
        status: cls.effectiveStatus,
        statusLabel: cls.statusLabel,
        bucket: cls.bucket,
        stage: cls.stage,
        stageLabel: settlementWorkbenchStageLabel(cls.stage),
        currentHandlerLabel: formatHandlerNames(
          currentHandlerNames,
          currentHandlerSubtitle ?? cls.statusLabel
        ),
        currentHandlerNames,
        currentHandlerMode,
        currentHandlerSubtitle,
        ...(myApprovalTurnState !== null
          ? { myApprovalTurnState, nodesAheadCount, myUpcomingNodeName }
          : {}),
        isMyTurn,
        returnReason: (() => {
          const instanceId = latestReasonInstanceBySettlementId.get(row.id);
          return instanceId ? (legacyReasonByInstanceId.get(instanceId) ?? null) : null;
        })(),
        ownerUserId: row.preparedByUserId ?? null,
        ownerName,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
        targetPath: hasLegacyDetailAccess ? `/结算管理/${encodeURIComponent(row.id)}` : "",
        primaryActionLabel,
        canDeleteDraft: false,
        draftRevision: null,
        sortAmountUnits: units
      });
    }

    return [...dedup.values()];
  }

  private applyNonViewFilters(
    rows: readonly InternalSettlementWorkbenchRow[],
    filters: ParsedUnifiedFilters
  ): InternalSettlementWorkbenchRow[] {
    return rows.filter((row) => {
      if (filters.relationship && row.relationship !== filters.relationship) {
        return false;
      }
      if (filters.direction && row.direction !== filters.direction) {
        return false;
      }
      if (filters.fromBoundary || filters.toBoundary) {
        const createdMs = Date.parse(row.createdAt);
        if (Number.isNaN(createdMs)) return false;
        if (filters.fromBoundary && createdMs < filters.fromBoundary.getTime()) return false;
        if (filters.toBoundary && createdMs > filters.toBoundary.getTime()) return false;
      }
      if (filters.keyword) {
        const haystack = [
          row.code,
          row.title,
          row.period,
          row.projectName,
          row.contractNo,
          row.contractName,
          row.signingParty,
          row.counterparty,
          row.ownerName,
          row.statusLabel,
          row.stageLabel,
          row.currentHandlerLabel,
          row.returnReason
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(filters.keyword)) return false;
      }
      return true;
    });
  }

  private computeCounts(rows: readonly InternalSettlementWorkbenchRow[]): {
    viewCounts: SettlementWorkbenchUnifiedViewCounts;
    stageCounts: SettlementWorkbenchUnifiedStageCounts;
  } {
    const viewCounts: SettlementWorkbenchUnifiedViewCounts = {
      in_progress: 0,
      my_drafts: 0,
      returned_for_revision: 0,
      ended: 0
    };
    const stageCounts: SettlementWorkbenchUnifiedStageCounts = {
      pending_review: 0,
      pending_confirm: 0,
      legacy_in_progress: 0,
      returned_for_revision: 0
    };

    for (const row of rows) {
      viewCounts[row.bucket] += 1;
      if (row.bucket === "in_progress") {
        if (row.stage === "pending_review") stageCounts.pending_review += 1;
        else if (row.stage === "pending_confirm") stageCounts.pending_confirm += 1;
        else if (row.stage === "legacy_in_progress") stageCounts.legacy_in_progress += 1;
      } else if (row.bucket === "returned_for_revision") {
        stageCounts.returned_for_revision += 1;
      }
    }

    return { viewCounts, stageCounts };
  }

  private applyViewAndStageFilters(
    rows: readonly InternalSettlementWorkbenchRow[],
    filters: ParsedUnifiedFilters
  ): InternalSettlementWorkbenchRow[] {
    return rows.filter((row) => {
      if (row.bucket !== filters.effectiveView) return false;
      if (
        filters.stage &&
        !matchesSettlementWorkbenchStageFilter(row.stage, row.bucket, filters.stage)
      ) {
        return false;
      }
      return true;
    });
  }

  private sortRows(
    rows: readonly InternalSettlementWorkbenchRow[],
    sort: string
  ): InternalSettlementWorkbenchRow[] {
    const copy = [...rows];
    const mode = sort.trim() || "updatedAt:desc";
    if (mode === "updatedAt:asc") {
      return copy.sort(
        (a, b) => a.updatedAt.localeCompare(b.updatedAt) || a.rowKey.localeCompare(b.rowKey)
      );
    }
    if (mode === "createdAt:desc") {
      return copy.sort(
        (a, b) => b.createdAt.localeCompare(a.createdAt) || a.rowKey.localeCompare(b.rowKey)
      );
    }
    if (mode === "createdAt:asc") {
      return copy.sort(
        (a, b) => a.createdAt.localeCompare(b.createdAt) || a.rowKey.localeCompare(b.rowKey)
      );
    }
    if (mode === "amount:desc") {
      return copy.sort((a, b) => {
        if (a.sortAmountUnits === null && b.sortAmountUnits === null) {
          return b.updatedAt.localeCompare(a.updatedAt);
        }
        if (a.sortAmountUnits === null) return 1;
        if (b.sortAmountUnits === null) return -1;
        if (b.sortAmountUnits !== a.sortAmountUnits) {
          return b.sortAmountUnits > a.sortAmountUnits ? 1 : -1;
        }
        return b.updatedAt.localeCompare(a.updatedAt);
      });
    }
    if (mode === "amount:asc") {
      return copy.sort((a, b) => {
        if (a.sortAmountUnits === null && b.sortAmountUnits === null) {
          return b.updatedAt.localeCompare(a.updatedAt);
        }
        if (a.sortAmountUnits === null) return 1;
        if (b.sortAmountUnits === null) return -1;
        if (a.sortAmountUnits !== b.sortAmountUnits) {
          return a.sortAmountUnits > b.sortAmountUnits ? 1 : -1;
        }
        return b.updatedAt.localeCompare(a.updatedAt);
      });
    }
    if (mode === "projectName:asc" || mode === "project:asc") {
      return copy.sort(
        (a, b) =>
          a.projectName.localeCompare(b.projectName, "zh-CN") ||
          b.updatedAt.localeCompare(a.updatedAt) ||
          a.rowKey.localeCompare(b.rowKey)
      );
    }
    if (mode === "projectName:desc" || mode === "project:desc") {
      return copy.sort(
        (a, b) =>
          b.projectName.localeCompare(a.projectName, "zh-CN") ||
          b.updatedAt.localeCompare(a.updatedAt) ||
          a.rowKey.localeCompare(b.rowKey)
      );
    }
    if (mode === "code:asc") {
      return copy.sort(
        (a, b) =>
          a.code.localeCompare(b.code, "zh-CN") ||
          b.updatedAt.localeCompare(a.updatedAt) ||
          a.rowKey.localeCompare(b.rowKey)
      );
    }
    if (mode === "code:desc") {
      return copy.sort(
        (a, b) =>
          b.code.localeCompare(a.code, "zh-CN") ||
          b.updatedAt.localeCompare(a.updatedAt) ||
          a.rowKey.localeCompare(b.rowKey)
      );
    }
    return copy.sort(
      (a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.rowKey.localeCompare(b.rowKey)
    );
  }

  private stripInternalFields(
    row: InternalSettlementWorkbenchRow
  ): SettlementWorkbenchUnifiedRow {
    const publicRow: Partial<InternalSettlementWorkbenchRow> = { ...row };
    delete publicRow.sortAmountUnits;
    return publicRow as SettlementWorkbenchUnifiedRow;
  }
}
