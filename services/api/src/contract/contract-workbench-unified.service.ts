import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Optional
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
  CONTRACT_FULL_VIEW_GLOBAL_ROLE_KEYS,
  CONTRACT_FULL_VIEW_PROJECT_ROLE_KEYS,
  CONTRACT_RELATIONSHIP_LABELS,
  CONTRACT_WORKBENCH_BUCKETS,
  HISTORICAL_CONTRACT_TAKEOVER_READ_ROLE_KEYS,
  PROJECT_OVERVIEW_READ_ROLE_KEYS,
  canPerform,
  classifyContractSignedChangeForWorkbench,
  classifyContractVersionForWorkbench,
  classifyExternalContractApplicationForWorkbench,
  classifyOwnerContractForWorkbench,
  classifyPendingConfirmRecordForWorkbench,
  contractWorkbenchSourceModeLabel,
  contractWorkbenchStageLabel,
  contractWorkbenchStatusLabel,
  downstreamContractRelationship,
  isContractWorkbenchBucket,
  isContractWorkbenchSourceMode,
  isContractWorkbenchStageFilter,
  matchesContractWorkbenchStageFilter,
  normalizeBusinessAmount,
  type ContractLedgerCategoryCounts,
  type ContractLedgerCrossCountsResponse,
  type ContractLedgerEffectiveCrossCount,
  type ContractRelationship,
  type ContractWorkbenchBucket,
  type ContractWorkbenchSourceMode,
  type ContractWorkbenchStageFilter,
  type ContractWorkbenchUnifiedResponse,
  type ContractWorkbenchUnifiedRow,
  type ContractWorkbenchUnifiedStageCounts,
  type ContractWorkbenchUnifiedViewCounts,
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
  canReadContractDraftAsDirector,
  canReadDraftRecord
} from "../common/draft-visibility";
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
import { SIMPLE_FORM_KEY } from "../contract-html-document/contract-simple-workbench.types";
import { recordValue } from "../contract-html-document/contract-html-document.types";
import { isHistoricalUpwardDraft } from "../contract-takeover/historical-upward-authority";
import { DownloadAnomalyMonitorService } from "../security/download-anomaly-monitor.service";
import { hasDirectSigningInput } from "./contract-direct-pending-source";
import { isBridgedChangeSupplementCarrier } from "./contract-supplement-convergence";
import type {
  ContractWorkbenchUnifiedExportQueryDto,
  ContractWorkbenchUnifiedQueryDto
} from "./dto/contract-workbench-unified.dto";

const CONTRACT_WORKBENCH_FULL_READ_ROLES = new Set<RoleKey>([
  ...CONTRACT_FULL_VIEW_GLOBAL_ROLE_KEYS.filter((role) => role !== "super_admin"),
  ...CONTRACT_FULL_VIEW_PROJECT_ROLE_KEYS
]);

const HISTORICAL_TAKEOVER_READ_ROLES = new Set<RoleKey>(
  HISTORICAL_CONTRACT_TAKEOVER_READ_ROLE_KEYS
);

/** 与 `ProjectController` 表外/对上补录读取守卫一致，避免无权岗位跳入 `/合同工作台/已签补录` 撞 403。 */
const AFFILIATE_SIGNED_RECORD_READ_ROLES = new Set<RoleKey>([
  ...PROJECT_OVERVIEW_READ_ROLE_KEYS.filter((role) => role !== "super_admin"),
  "contract_staff"
]);

const VALID_RELATIONSHIPS = new Set<string>([
  "inside",
  "outside",
  "upward",
  "owner",
  "unclassified"
]);

interface InternalWorkbenchRow extends ContractWorkbenchUnifiedRow {
  sortAmountUnits: bigint | null;
}

interface ParsedUnifiedFilters {
  requestedView: ContractWorkbenchBucket | null;
  effectiveView: ContractWorkbenchBucket;
  relationship?: ContractRelationship;
  stage?: ContractWorkbenchStageFilter;
  sourceMode?: ContractWorkbenchSourceMode;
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

function emptyCategoryCounts(): ContractLedgerCategoryCounts {
  return { inside: 0, outside: 0, upward: 0, owner: 0 };
}

function emptyEffectiveCrossCount(): ContractLedgerEffectiveCrossCount {
  return {
    effectiveTotal: 0,
    effectiveByCategory: emptyCategoryCounts(),
    unclassifiedCount: 0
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

function formatUnitsAsDisplay(units: bigint, options?: { showPlus?: boolean }): string {
  const negative = units < 0n;
  const abs = negative ? -units : units;
  const intPart = abs / 10000n;
  const frac4 = String(abs % 10000n).padStart(4, "0");
  const fracDisplay = frac4.endsWith("00")
    ? frac4.slice(0, 2)
    : frac4.replace(/0+$/u, "");
  const formattedInt = intPart.toString().replace(/\B(?=(\d{3})+(?!\d))/gu, ",");
  const prefix = negative ? "-¥" : options?.showPlus && units > 0n ? "+¥" : "¥";
  return `${prefix}${formattedInt}.${fracDisplay}`;
}

function formatCentsToAmount(
  cents: bigint | null | undefined,
  options?: { showPlus?: boolean; zeroLabel?: string }
): { amountYuan: string | null; amountDisplay: string; sortAmountUnits: bigint | null } {
  if (cents === null || cents === undefined) {
    return {
      amountYuan: null,
      amountDisplay: "无固定总价",
      sortAmountUnits: null
    };
  }
  const units = cents * 100n;
  if (units === 0n && options?.zeroLabel) {
    return {
      amountYuan: "0.0000",
      amountDisplay: options.zeroLabel,
      sortAmountUnits: 0n
    };
  }
  return {
    amountYuan: formatUnitsAsYuan(units),
    amountDisplay: formatUnitsAsDisplay(units, { showPlus: options?.showPlus }),
    sortAmountUnits: units
  };
}

function readHistoricalUpwardAffiliateName(draftData: unknown): string | null {
  const authority = recordValue(recordValue(draftData).historicalUpwardAuthority);
  const affiliate = recordValue(authority.affiliate);
  return typeof affiliate.name === "string" && affiliate.name.trim()
    ? affiliate.name.trim()
    : null;
}

function readSimpleFormPartyAName(draftData: unknown): string | null {
  const simpleForm = recordValue(recordValue(draftData)[SIMPLE_FORM_KEY]);
  const partyA = recordValue(simpleForm.partyA);
  return typeof partyA.name === "string" && partyA.name.trim()
    ? partyA.name.trim()
    : null;
}

function readSimpleFormAmountUnits(draftData: unknown): bigint | null {
  const simpleForm = recordValue(recordValue(draftData)[SIMPLE_FORM_KEY]);
  const raw = simpleForm.amountYuan;
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return scaledYuan4(new Prisma.Decimal(raw));
  }
  if (typeof raw === "string" && raw.trim() && Number.isFinite(Number(raw.trim()))) {
    return scaledYuan4(raw.trim());
  }
  return null;
}

function hasFullContractReadRole(roles: readonly RoleKey[]): boolean {
  return roles.some((role) => CONTRACT_WORKBENCH_FULL_READ_ROLES.has(role));
}

function isContractMaintenanceRole(roles: readonly RoleKey[]): boolean {
  return roles.includes("contract_staff") || roles.includes("contract_director");
}

function isPgPermissionDenied(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.meta?.code === "42501") {
    return true;
  }
  const message = error instanceof Error ? error.message : String(error ?? "");
  return message.includes("42501");
}

function formatHandlerNames(names: readonly string[], suffix: string): string {
  const cleaned = names.map((n) => n.trim()).filter(Boolean);
  if (!cleaned.length) return suffix;
  return `${cleaned.join("、")}（${suffix}）`;
}

const WORKBENCH_EXPORT_COLUMN_ALIASES: Readonly<Record<string, readonly string[]>> = Object.freeze({
  relationship: ["relationshipLabel"],
  sourceMode: ["sourceModeLabel"],
  amountDisplay: ["amountNumeric", "amountDisplay"],
  amountYuan: ["amountNumeric"],
  statusLabel: ["statusLabel", "stageLabel", "currentHandlerLabel"]
});

function expandRequestedWorkbenchExportColumns(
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
 * 合同工作台统一聚合服务（方案 B 第 1 期）。
 *
 * 一次收口全部 6 类合同/变更源表，严格执行 1A（已生效合同全部落台账、绝不进工作台），
 * 并与 `ContractRelationshipLedgerService(section="contracts")` 共享 100% 同源的对账计数。
 */
@Injectable()
export class ContractWorkbenchUnifiedService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly visibility: ProjectVisibilityService,
    private readonly relationshipLedger: ContractRelationshipLedgerService,
    @Optional() private readonly audit?: AuditService,
    @Optional() private readonly downloadAnomalyMonitor?: DownloadAnomalyMonitorService
  ) {}

  async listUnified(
    actorUserId: string,
    query: ContractWorkbenchUnifiedQueryDto = {}
  ): Promise<ContractWorkbenchUnifiedResponse> {
    const filters = this.parseFilters(query);
    const visibleProjectIds = await this.visibility.visibleProjectIds(actorUserId);
    if (filters.projectId && !visibleProjectIds.includes(filters.projectId)) {
      throw new ForbiddenException("当前账号无权查看该项目的合同工作台");
    }
    const scopedProjectIds = filters.projectId ? [filters.projectId] : visibleProjectIds;

    const [allRows, effectiveCrossCount] = await Promise.all([
      scopedProjectIds.length
        ? this.loadUnifiedRows(actorUserId, scopedProjectIds)
        : Promise.resolve<InternalWorkbenchRow[]>([]),
      this.computeEffectiveCrossCount(actorUserId, filters.projectId)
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
  ): Promise<ContractLedgerCrossCountsResponse> {
    const normalizedProjectId = projectId?.trim() || undefined;
    const visibleProjectIds = await this.visibility.visibleProjectIds(actorUserId);
    if (normalizedProjectId && !visibleProjectIds.includes(normalizedProjectId)) {
      throw new ForbiddenException("当前账号无权查看该项目的合同对账计数");
    }
    const scopedProjectIds = normalizedProjectId ? [normalizedProjectId] : visibleProjectIds;

    const [effectiveCrossCount, allRows] = await Promise.all([
      this.computeEffectiveCrossCount(actorUserId, normalizedProjectId),
      scopedProjectIds.length
        ? this.loadUnifiedRows(actorUserId, scopedProjectIds)
        : Promise.resolve<InternalWorkbenchRow[]>([])
    ]);

    const inProgressByCategory = emptyCategoryCounts();
    let inProgressTotal = 0;
    let inProgressUnclassifiedCount = 0;
    for (const row of allRows) {
      if (row.bucket !== "in_progress") continue;
      inProgressTotal += 1;
      if (
        row.relationship === "inside" ||
        row.relationship === "outside" ||
        row.relationship === "upward" ||
        row.relationship === "owner"
      ) {
        inProgressByCategory[row.relationship] += 1;
      } else {
        inProgressUnclassifiedCount += 1;
      }
    }

    return {
      ...effectiveCrossCount,
      inProgressTotal,
      inProgressByCategory,
      inProgressUnclassifiedCount
    };
  }

  async exportUnified(
    actorUserId: string,
    exportableProjectIds: string[],
    query: ContractWorkbenchUnifiedExportQueryDto = {}
  ): Promise<{ fileName: string; buffer: Buffer; exportedRows: number }> {
    const filters = this.parseFilters(query);
    if (filters.projectId && !exportableProjectIds.includes(filters.projectId)) {
      throw new ForbiddenException("当前账号缺少导出所选项目合同工作台的岗位权限");
    }
    const scopedProjectIds = filters.projectId ? [filters.projectId] : exportableProjectIds;
    const allRows = scopedProjectIds.length
      ? await this.loadUnifiedRows(actorUserId, scopedProjectIds)
      : [];

    const scopedRows = this.applyNonViewFilters(allRows, filters);
    const matchedRows = this.applyViewAndStageFilters(scopedRows, filters);
    const sortedRows = this.sortRows(matchedRows, filters.sort);

    const viewLabelMap: Record<ContractWorkbenchBucket, string> = {
      in_progress: "办理中",
      my_drafts: "我的草稿",
      returned_for_revision: "退回待修改",
      ended: "已结束作废"
    };
    const sheetLabel = `合同工作台-${viewLabelMap[filters.effectiveView]}`;

    const columns: LedgerExcelColumn<Record<string, unknown>>[] = [
      { header: "合同分类", key: "relationshipLabel", width: 22 },
      { header: "入账来源", key: "sourceModeLabel", width: 16 },
      { header: "业务编号", key: "code", width: 22, required: true },
      { header: "合同/业务名称", key: "name", width: 30, required: true },
      { header: "版本/类型", key: "versionDisplay", width: 14 },
      { header: "所属项目", key: "projectName", width: 24, required: true },
      { header: "甲方（签约主体）", key: "partyAName", width: 26 },
      { header: "乙方（相对方）", key: "partyBName", width: 26 },
      {
        header: "金额（元）",
        key: "amountNumeric",
        width: 18,
        kind: "number",
        numFmt: LEDGER_MONEY_FORMAT
      },
      { header: "金额说明", key: "amountDisplay", width: 18 },
      { header: "当前状态", key: "statusLabel", width: 18 },
      { header: "办理阶段", key: "stageLabel", width: 16 },
      { header: "当前待办人", key: "currentHandlerLabel", width: 24 },
      { header: "退回/结束原因", key: "returnReason", width: 28 },
      { header: "经办人", key: "ownerName", width: 16 },
      { header: "创建时间", key: "createdAt", width: 18, kind: "date", numFmt: LEDGER_DATE_FORMAT },
      { header: "更新时间", key: "updatedAt", width: 18, kind: "date", numFmt: LEDGER_DATE_FORMAT }
    ];

    const exportRows = sortedRows.map((row) => ({
      relationshipLabel: row.relationshipLabel,
      sourceModeLabel: row.sourceModeLabel,
      code: row.code,
      name: row.name,
      versionDisplay: row.isSupplementOrChange
        ? row.versionNo
          ? `v${row.versionNo} 变更`
          : "补充/变更"
        : row.versionNo
          ? `v${row.versionNo}`
          : "原合同",
      projectName: row.projectName,
      partyAName: row.partyAName,
      partyBName: row.partyBName,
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
      expandRequestedWorkbenchExportColumns(query.columns)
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
      action: "contract.workbench_unified.export",
      businessType: "contract_ledger",
      metadata: {
        view: filters.effectiveView,
        relationship: filters.relationship ?? null,
        stage: filters.stage ?? null,
        sourceMode: filters.sourceMode ?? null,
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

  private parseFilters(query: ContractWorkbenchUnifiedQueryDto): ParsedUnifiedFilters {
    const rawView = query.view?.trim();
    if (rawView && !isContractWorkbenchBucket(rawView)) {
      throw new BadRequestException("工作台视图参数不正确");
    }
    const requestedView = rawView ? (rawView as ContractWorkbenchBucket) : null;

    const rawRelationship = query.relationship?.trim();
    if (rawRelationship && !VALID_RELATIONSHIPS.has(rawRelationship)) {
      throw new BadRequestException("合同分类筛选参数不正确");
    }

    const rawStage = query.stage?.trim();
    if (rawStage && !isContractWorkbenchStageFilter(rawStage)) {
      throw new BadRequestException("办理阶段筛选参数不正确");
    }
    const stage = rawStage ? (rawStage as ContractWorkbenchStageFilter) : undefined;

    const rawSourceMode = query.sourceMode?.trim();
    if (rawSourceMode && !isContractWorkbenchSourceMode(rawSourceMode)) {
      throw new BadRequestException("入账来源筛选参数不正确");
    }

    const effectiveView: ContractWorkbenchBucket =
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
      sourceMode: rawSourceMode as ContractWorkbenchSourceMode | undefined,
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
  ): Promise<ContractLedgerEffectiveCrossCount> {
    try {
      const ledger = await this.relationshipLedger.list(actorUserId, {
        section: "contracts",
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
        effectiveTotal: ledger.rows.length,
        effectiveByCategory,
        unclassifiedCount
      };
    } catch (error) {
      if (error instanceof ForbiddenException) {
        return emptyEffectiveCrossCount();
      }
      throw error;
    }
  }

  private async loadUnifiedRows(
    actorUserId: string,
    scopedProjectIds: string[]
  ): Promise<InternalWorkbenchRow[]> {
    const [projects, roleKeysByProject, hasGlobalContractDirector] = await Promise.all([
      this.prisma.project.findMany({
        where: { id: { in: scopedProjectIds } },
        select: { id: true, name: true, contractingMode: true }
      }),
      this.visibility.effectiveRoleKeysByProject(actorUserId, scopedProjectIds),
      this.loadHasGlobalContractDirector(actorUserId)
    ]);

    const projectById = new Map<string, ProjectInfo>(
      projects.map((p) => [
        p.id,
        { id: p.id, name: p.name, contractingMode: p.contractingMode ?? null }
      ])
    );

    // 自营总包项目无施工企业，不读取表外/对上关联表。
    const nonSelfOperatedProjectIds = scopedProjectIds.filter(
      (id) => projectById.get(id)?.contractingMode !== "self_operated"
    );

    const [
      contracts,
      externalApps,
      pendingAffiliateFacts,
      pendingUpwardContracts,
      pendingUpwardRevisions,
      ownerContracts,
      ownerSupplements
    ] = await Promise.all([
      this.prisma.contract.findMany({
        where: { projectId: { in: scopedProjectIds } },
        orderBy: { updatedAt: "desc" }
      }),
      nonSelfOperatedProjectIds.length &&
      typeof this.prisma.externalContractApplication?.findMany === "function"
        ? this.prisma.externalContractApplication.findMany({
            where: {
              projectId: { in: nonSelfOperatedProjectIds },
              status: { not: "effective" }
            },
            orderBy: { updatedAt: "desc" }
          })
        : Promise.resolve([]),
      nonSelfOperatedProjectIds.length &&
      typeof this.prisma.projectAffiliateContractFact?.findMany === "function"
        ? this.prisma.projectAffiliateContractFact.findMany({
            where: {
              projectId: { in: nonSelfOperatedProjectIds },
              status: "pending_confirm",
              voidedAt: null
            },
            orderBy: { updatedAt: "desc" }
          })
        : Promise.resolve([]),
      nonSelfOperatedProjectIds.length &&
      typeof this.prisma.projectAffiliateCompanyContract?.findMany === "function"
        ? this.prisma.projectAffiliateCompanyContract.findMany({
            where: {
              projectId: { in: nonSelfOperatedProjectIds },
              status: "pending_confirm"
            },
            orderBy: { updatedAt: "desc" }
          })
        : Promise.resolve([]),
      nonSelfOperatedProjectIds.length &&
      typeof this.prisma.upwardContractAmountRevision?.findMany === "function"
        ? this.prisma.upwardContractAmountRevision.findMany({
            where: {
              projectId: { in: nonSelfOperatedProjectIds },
              status: { not: "confirmed" }
            },
            orderBy: { createdAt: "desc" }
          })
        : Promise.resolve([]),
      typeof this.prisma.projectOwnerContract?.findMany === "function"
        ? this.prisma.projectOwnerContract.findMany({
            where: {
              projectId: { in: scopedProjectIds },
              OR: [
                { status: { notIn: ["effective", "confirmed"] } },
                { voidedAt: { not: null } }
              ]
            },
            orderBy: { updatedAt: "desc" }
          })
        : Promise.resolve([]),
      typeof this.prisma.projectOwnerContractSupplement?.findMany === "function"
        ? this.prisma.projectOwnerContractSupplement.findMany({
            where: {
              projectId: { in: scopedProjectIds },
              OR: [
                { status: { notIn: ["effective", "confirmed"] } },
                { voidedAt: { not: null } }
              ]
            },
            include: {
              ownerContract: {
                select: {
                  contractCode: true,
                  contractName: true,
                  ownerName: true,
                  generalContractorNameSnapshot: true,
                  affiliateNameSnapshot: true
                }
              }
            },
            orderBy: { updatedAt: "desc" }
          })
        : Promise.resolve([])
    ]);

    const contractIds = contracts.map((c) => c.id);
    const upwardRevisionParentIds = [
      ...new Set(pendingUpwardRevisions.map((r) => r.contractId).filter(Boolean))
    ];

    const [
      versions,
      takeovers,
      signedChanges,
      upwardRevisionParents
    ] = await Promise.all([
      contractIds.length
        ? this.prisma.contractVersion.findMany({
            where: { contractId: { in: contractIds } },
            orderBy: [{ contractId: "asc" }, { versionNo: "desc" }]
          })
        : Promise.resolve([]),
      contractIds.length && typeof this.prisma.contractTakeover?.findMany === "function"
        ? this.prisma.contractTakeover.findMany({
            where: { contractId: { in: contractIds } }
          })
        : Promise.resolve([]),
      contractIds.length ? this.loadNonApprovedSignedChanges(contractIds) : Promise.resolve([]),
      upwardRevisionParentIds.length &&
      typeof this.prisma.projectAffiliateCompanyContract?.findMany === "function"
        ? this.prisma.projectAffiliateCompanyContract.findMany({
            where: { id: { in: upwardRevisionParentIds } },
            select: {
              id: true,
              contractReference: true,
              contractName: true,
              affiliateNameSnapshot: true,
              companyEntityNameSnapshot: true
            }
          })
        : Promise.resolve([])
    ]);

    const contractById = new Map(contracts.map((c) => [c.id, c]));
    const versionById = new Map(versions.map((v) => [v.id, v]));
    type LoadedContractVersion = (typeof versions)[number];
    const versionsByContractId = new Map<string, LoadedContractVersion[]>();
    for (const v of versions) {
      const list = versionsByContractId.get(v.contractId);
      if (list) list.push(v);
      else versionsByContractId.set(v.contractId, [v]);
    }
    const takeoverByVersionId = new Map(takeovers.map((t) => [t.contractVersionId, t]));
    const takeoverRootDraftByContractId = new Map<string, unknown>();
    for (const t of takeovers) {
      const v = versionById.get(t.contractVersionId);
      if (v && !takeoverRootDraftByContractId.has(t.contractId)) {
        takeoverRootDraftByContractId.set(t.contractId, v.draftData);
      }
    }
    const upwardParentById = new Map(upwardRevisionParents.map((p) => [p.id, p]));

    // 参与者可见性检查（仅针对非全貌岗）
    const participantContractIds = await this.loadContractParticipantIds(
      contracts,
      versions,
      roleKeysByProject,
      actorUserId
    );

    const visibleContracts = contracts.filter((c) => {
      const roles = roleKeysByProject.get(c.projectId) ?? [];
      if (hasFullContractReadRole(roles)) return true;
      if (c.ownerUserId === actorUserId || participantContractIds.has(c.id)) return true;
      if (
        roles.includes("material_director") &&
        ["material_purchase", "equipment_rental"].includes(c.contractTypeKey ?? "")
      ) {
        return true;
      }
      return false;
    });
    const visibleContractIds = new Set(visibleContracts.map((c) => c.id));

    // 为工作台相关的 ContractVersion 批量加载隐式态与草稿生命周期事实
    const relevantVersions = versions.filter(
      (v) =>
        visibleContractIds.has(v.contractId) &&
        v.status !== "effective" &&
        v.status !== "superseded" &&
        v.status !== "deleting"
    );
    const relevantVersionIds = relevantVersions.map((v) => v.id);
    const candidateV2ArchiveIds = relevantVersions
      .filter((v) => v.numericProtocolVersion === 2 && v.status === "seal_approved_pending_archive")
      .map((v) => v.id);
    const draftVersionIds = relevantVersions
      .filter((v) => v.status === "draft")
      .map((v) => v.id);
    const endedVersionIds = relevantVersions
      .filter((v) => v.status === "approval_rejected" || v.status === "abandoned")
      .map((v) => v.id);

    const externalDraftApprovalIds = [
      ...new Set(
        externalApps
          .filter((a) => a.status === "draft" && a.approvalInstanceId)
          .map((a) => a.approvalInstanceId!)
      )
    ];

    const [
      pendingV2ArchiveReviewIds,
      versionApprovalInstances,
      draftFormalFacts,
      activeRetentionHoldVersionIds,
      externalDraftApprovals
    ] = await Promise.all([
      this.loadPendingV2ArchiveReviewIds(candidateV2ArchiveIds),
      relevantVersionIds.length && typeof this.prisma.approvalInstance?.findMany === "function"
        ? this.prisma.approvalInstance.findMany({
            where: { businessType: "contract_version", businessId: { in: relevantVersionIds } },
            orderBy: { createdAt: "desc" },
            select: { id: true, businessId: true, status: true }
          })
        : Promise.resolve([]),
      this.loadDraftFormalBlockerVersionIds(draftVersionIds),
      this.loadActiveRetentionHoldVersionIds(endedVersionIds),
      externalDraftApprovalIds.length && typeof this.prisma.approvalInstance?.findMany === "function"
        ? this.prisma.approvalInstance.findMany({
            where: { id: { in: externalDraftApprovalIds } },
            select: { id: true, status: true }
          })
        : Promise.resolve([])
    ]);

    const versionApprovalInstanceIdsByVersion = new Map<string, string[]>();
    const latestVersionApprovalStatusByVersion = new Map<string, string>();
    for (const inst of versionApprovalInstances) {
      if (!inst.businessId) continue;
      if (!latestVersionApprovalStatusByVersion.has(inst.businessId)) {
        latestVersionApprovalStatusByVersion.set(inst.businessId, inst.status);
      }
      const list = versionApprovalInstanceIdsByVersion.get(inst.businessId);
      if (list) list.push(inst.id);
      else versionApprovalInstanceIdsByVersion.set(inst.businessId, [inst.id]);
    }
    const externalDraftApprovalStatusById = new Map(
      externalDraftApprovals.map((a) => [a.id, a.status])
    );

    // 批量加载退回/撤回/驳回原因日志（针对 contract_version 和 external_contract_application）
    const returnReasonInstanceIds = [
      ...new Set([
        ...versionApprovalInstances.map((i) => i.id),
        ...externalApps
          .filter((a) => Boolean(a.approvalInstanceId))
          .map((a) => a.approvalInstanceId!)
      ])
    ];
    const reasonByApprovalInstanceId = await this.loadLatestReturnOrRejectReasons(
      returnReasonInstanceIds
    );

    // 收集全部需要解析名称的用户 ID
    const userIds = new Set<string>();
    for (const c of visibleContracts) if (c.ownerUserId) userIds.add(c.ownerUserId);
    for (const t of takeovers) if (t.createdByUserId) userIds.add(t.createdByUserId);
    for (const a of externalApps) if (a.applicantUserId) userIds.add(a.applicantUserId);
    for (const f of pendingAffiliateFacts) if (f.recordedByUserId) userIds.add(f.recordedByUserId);
    for (const u of pendingUpwardContracts) if (u.recordedByUserId) userIds.add(u.recordedByUserId);
    for (const r of pendingUpwardRevisions) if (r.recordedByUserId) userIds.add(r.recordedByUserId);
    for (const o of ownerContracts) if (o.recordedByUserId) userIds.add(o.recordedByUserId);
    for (const s of ownerSupplements) if (s.recordedByUserId) userIds.add(s.recordedByUserId);
    for (const sc of signedChanges) if (sc.submittedByUserId) userIds.add(sc.submittedByUserId);

    const userNameById = await this.loadUserNames([...userIds]);

    // 收集需要查待办人（审批中 / 审后各环节 / 待主管确认）的批量请求
    const inApprovalContractVersionIds: string[] = [];
    const contractVersionProjectMap = new Map<string, string | null>();
    const inApprovalExternalAppIds: string[] = [];
    const externalAppProjectMap = new Map<string, string | null>();
    const roleRequests: RoleHolderLookupRequest[] = [];

    for (const v of relevantVersions) {
      const c = contractById.get(v.contractId);
      if (!c || c.voidedAt) continue;
      if (v.status === "in_approval" || v.status === "approval_pending") {
        inApprovalContractVersionIds.push(v.id);
        contractVersionProjectMap.set(v.id, c.projectId);
      } else if (v.status === "approved" || v.status === "approved_pending_seal" || v.status === "in_seal") {
        roleRequests.push({
          key: `cv:${v.id}`,
          roleKeys: ["comprehensive_director"],
          scope: "global"
        });
      } else if (v.status === "seal_approved_pending_archive") {
        if (pendingV2ArchiveReviewIds.has(v.id)) {
          roleRequests.push({
            key: `cv:${v.id}`,
            roleKeys: ["contract_director"],
            projectId: c.projectId,
            scope: "any"
          });
        } else {
          roleRequests.push({
            key: `cv:${v.id}`,
            roleKeys: ["contract_staff", "contract_director"],
            projectId: c.projectId,
            scope: "any"
          });
        }
      } else if (v.status === "pending_archive_confirm" || v.status === "sealed_pending_archive") {
        roleRequests.push({
          key: `cv:${v.id}`,
          roleKeys: ["contract_director"],
          projectId: c.projectId,
          scope: "any"
        });
      }
      const tk = takeoverByVersionId.get(v.id);
      if (tk && ["pending_cashier", "pending_finance_review", "pending_finance", "pending_review"].includes(tk.takeoverStatus)) {
        const tkRoles: RoleKey[] =
          tk.takeoverStatus === "pending_cashier"
            ? ["finance_staff"]
            : tk.takeoverStatus === "pending_finance_review" || tk.takeoverStatus === "pending_finance"
              ? ["finance_director"]
              : ["contract_director"];
        roleRequests.push({
          key: `tk:${tk.id}`,
          roleKeys: tkRoles,
          projectId: c.projectId,
          scope: "any"
        });
      }
    }

    for (const app of externalApps) {
      if (app.status === "in_approval") {
        inApprovalExternalAppIds.push(app.id);
        externalAppProjectMap.set(app.id, app.projectId);
      } else if (app.status === "approved_pending_seal") {
        roleRequests.push({
          key: `ext:${app.id}`,
          roleKeys: ["comprehensive_director"],
          scope: "global"
        });
      } else if (app.status === "seal_approved_pending_archive" || app.status === "approved_pending_archive") {
        roleRequests.push({
          key: `ext:${app.id}`,
          roleKeys: ["contract_staff", "contract_director"],
          projectId: app.projectId,
          scope: "any"
        });
      } else if (app.status === "pending_archive_confirm") {
        roleRequests.push({
          key: `ext:${app.id}`,
          roleKeys: ["contract_director"],
          projectId: app.projectId,
          scope: "any"
        });
      }
    }

    const projectIdsNeedingContractDirector = new Set<string>();
    for (const f of pendingAffiliateFacts) projectIdsNeedingContractDirector.add(f.projectId);
    for (const u of pendingUpwardContracts) projectIdsNeedingContractDirector.add(u.projectId);
    for (const r of pendingUpwardRevisions) {
      if (r.status === "pending_confirm") projectIdsNeedingContractDirector.add(r.projectId);
    }
    for (const o of ownerContracts) if (o.status === "pending_confirm") projectIdsNeedingContractDirector.add(o.projectId);
    for (const s of ownerSupplements) if (s.status === "pending_confirm") projectIdsNeedingContractDirector.add(s.projectId);
    for (const sc of signedChanges) {
      if (sc.status === "pending_review") {
        const parent = contractById.get(sc.contractId);
        if (parent) projectIdsNeedingContractDirector.add(parent.projectId);
      }
    }
    for (const pid of projectIdsNeedingContractDirector) {
      roleRequests.push({
        key: `cd:${pid}`,
        roleKeys: ["contract_director"],
        projectId: pid,
        scope: "any"
      });
    }

    const [activeContractApprovals, activeExternalApprovals, roleHolders] = await Promise.all([
      inApprovalContractVersionIds.length
        ? loadActiveApprovalSummaries(this.prisma, "contract_version", inApprovalContractVersionIds, {
            projectIdByBusinessId: contractVersionProjectMap,
            prioritizeUserId: actorUserId
          })
        : Promise.resolve(new Map()),
      inApprovalExternalAppIds.length
        ? loadActiveApprovalSummaries(this.prisma, "external_contract_application", inApprovalExternalAppIds, {
            projectIdByBusinessId: externalAppProjectMap,
            prioritizeUserId: actorUserId
          })
        : Promise.resolve(new Map()),
      roleRequests.length
        ? resolveRoleHolderNamesBatch(this.prisma, roleRequests)
        : Promise.resolve(new Map<string, string[]>())
    ]);

    const rows: InternalWorkbenchRow[] = [];
    const seenRowKeys = new Set<string>();
    const pushUnique = (row: InternalWorkbenchRow) => {
      if (seenRowKeys.has(row.rowKey)) return;
      seenRowKeys.add(row.rowKey);
      rows.push(row);
    };

    // ===== 源 ①：Contract + ContractVersion =====
    for (const contract of visibleContracts) {
      const project = projectById.get(contract.projectId);
      const projectRoleKeys = roleKeysByProject.get(contract.projectId) ?? [];
      const contractVersions = versionsByContractId.get(contract.id) ?? [];
      if (!contractVersions.length) continue;

      const rootTakeoverDraft = takeoverRootDraftByContractId.get(contract.id);
      const ownerName = contract.ownerUserId
        ? (userNameById.get(contract.ownerUserId) ?? "未记录")
        : "未记录";

      // 整份合同作废 -> 仅输出一条 ended 记录（取最新非删除版本）
      if (contract.voidedAt) {
        const latest = contractVersions.find((v) => v.status !== "deleting");
        if (!latest) continue;
        const relationship = downstreamContractRelationship(latest, rootTakeoverDraft);
        const isTakeover =
          contract.source === "historical_takeover" ||
          latest.changeType === "historical_takeover" ||
          takeoverByVersionId.has(latest.id);
        const sourceMode: ContractWorkbenchSourceMode = isTakeover
          ? "legacy_takeover"
          : latest.versionNo > 1 || latest.changeType !== "original"
            ? "supplement_change"
            : "new_approval";
        const amount = this.resolveContractVersionAmount(latest);
        const partyAName = this.resolveContractPartyA(contract, latest, relationship);
        const takeover = takeoverByVersionId.get(latest.id);
        const targetPath =
          isTakeover &&
          takeover &&
          projectRoleKeys.some((r) => HISTORICAL_TAKEOVER_READ_ROLES.has(r))
            ? `/历史合同接管?projectId=${encodeURIComponent(contract.projectId)}&takeoverId=${encodeURIComponent(takeover.id)}`
            : `/合同管理/${encodeURIComponent(contract.id)}?versionId=${encodeURIComponent(latest.id)}`;
        pushUnique({
          rowKey: `contract_version:${latest.id}`,
          recordKind: "contract_version",
          contractId: contract.id,
          entityId: latest.id,
          relationship,
          relationshipLabel: CONTRACT_RELATIONSHIP_LABELS[relationship],
          sourceMode,
          sourceModeLabel: contractWorkbenchSourceModeLabel(sourceMode),
          code: contract.code ?? contract.temporaryCode ?? contract.id,
          name: contract.name,
          versionNo: latest.versionNo,
          isSupplementOrChange:
            latest.versionNo > 1 ||
            (latest.changeType !== "original" && latest.changeType !== "historical_takeover") ||
            contract.contractTypeKey === "change_supplement",
          projectId: contract.projectId,
          projectName: project?.name ?? "项目",
          projectContractingMode: project?.contractingMode ?? null,
          partyAName,
          partyBName: contract.counterparty,
          amountYuan: amount.amountYuan,
          amountDisplay: amount.amountDisplay,
          sortAmountUnits: amount.sortAmountUnits,
          status: "voided",
          statusLabel: contractWorkbenchStatusLabel("voided"),
          bucket: "ended",
          stage: "ended",
          stageLabel: contractWorkbenchStageLabel("ended"),
          currentHandlerLabel: "",
          isMyTurn: false,
          returnReason: contract.voidedReason?.trim() || null,
          ownerUserId: contract.ownerUserId,
          ownerName,
          createdAt: (latest.createdAt ?? contract.createdAt).toISOString(),
          updatedAt: (contract.voidedAt ?? latest.updatedAt ?? contract.updatedAt).toISOString(),
          targetPath,
          primaryActionLabel: "查看详情",
          canDeleteDraft: false,
          draftRevision: latest.draftRevision,
          endedAt: contract.voidedAt.toISOString(),
          retentionProtected: false,
          canToggleRetention: false,
          canInitiatePayment: false
        });
        continue;
      }

      for (const version of contractVersions) {
        if (version.status === "effective" || version.status === "superseded" || version.status === "deleting") {
          continue;
        }
        if (isBridgedChangeSupplementCarrier(contract, version)) {
          continue;
        }

        const takeover = takeoverByVersionId.get(version.id);
        const isTakeover =
          Boolean(takeover) ||
          version.changeType === "historical_takeover" ||
          (contract.source === "historical_takeover" && version.versionNo === 1);
        const versionInstanceIds = versionApprovalInstanceIdsByVersion.get(version.id) ?? [];
        const hasApprovalFacts =
          Boolean(version.firstSubmittedAt) || versionInstanceIds.length > 0;
        const legacyDeleteAuthorized =
          version.status === "abandoned" &&
          !hasApprovalFacts &&
          Boolean(version.abandonedAt) &&
          Boolean(version.abandonedByUserId) &&
          version.abandonReason == null;

        const classification = classifyContractVersionForWorkbench({
          versionStatus: version.status,
          contractVoided: false,
          hasPendingV2ArchiveReview: pendingV2ArchiveReviewIds.has(version.id),
          isHistoricalTakeover: isTakeover,
          takeoverStatus: takeover?.takeoverStatus ?? null,
          hasApprovalFacts,
          isDeleting: version.status === "deleting",
          isLegacyDeleteAuthorized: legacyDeleteAuthorized,
          isBridgedSupplementCarrier: isBridgedChangeSupplementCarrier(contract, version)
        });
        if (!classification.includeInWorkbench || !classification.bucket || !classification.stage) {
          continue;
        }

        const bucket = classification.bucket;
        const stage = classification.stage;
        const effectiveStatus = classification.effectiveStatus;

        // 草稿与退回待修改隐私边界：仅经办人本人或合同部主管（不含 super_admin）可见。
        if (bucket === "my_drafts" || bucket === "returned_for_revision") {
          const isOwner =
            contract.ownerUserId === actorUserId ||
            (takeover?.createdByUserId === actorUserId);
          const canDirectorRead =
            (contract.ownerUserId != null || takeover?.createdByUserId != null) &&
            canReadContractDraftAsDirector(projectRoleKeys);
          if (!isOwner && !canDirectorRead) continue;
        }

        const relationship = downstreamContractRelationship(version, rootTakeoverDraft);
        const isSupplementOrChange =
          version.versionNo > 1 ||
          (version.changeType !== "original" && version.changeType !== "historical_takeover") ||
          contract.contractTypeKey === "change_supplement";
        const sourceMode: ContractWorkbenchSourceMode = isTakeover
          ? "legacy_takeover"
          : isSupplementOrChange
            ? "supplement_change"
            : "new_approval";

        const amount = this.resolveContractVersionAmount(version);
        const partyAName = this.resolveContractPartyA(contract, version, relationship);
        const isWithdrawn =
          latestVersionApprovalStatusByVersion.get(version.id) === "withdrawn";
        const statusLabel = contractWorkbenchStatusLabel(effectiveStatus, {
          bucket,
          isWithdrawn
        });

        let currentHandlerLabel = "";
        let currentHandlerNames: string[] | undefined;
        let currentHandlerMode: "single" | "any" | "all" | undefined;
        let currentHandlerSubtitle: string | null | undefined;
        let myApprovalTurnState: "current" | "upcoming" | "none" | null | undefined;
        let nodesAheadCount: number | null | undefined;
        let myUpcomingNodeName: string | null | undefined;
        let isMyTurn = false;
        let primaryActionLabel = "查看详情";
        const isDerived = version.versionNo !== 1 || version.changeType !== "original";
        const canDeleteDraft =
          bucket === "my_drafts" &&
          !isTakeover &&
          !isDerived &&
          !hasApprovalFacts &&
          !draftFormalFacts.has(version.id) &&
          !hasDirectSigningInput(version.draftData) &&
          (contract.ownerUserId === actorUserId || hasGlobalContractDirector);

        const canMaintain = isContractMaintenanceRole(projectRoleKeys);
        const canReadTakeover = projectRoleKeys.some((r) => HISTORICAL_TAKEOVER_READ_ROLES.has(r));
        let targetPath =
          isTakeover && takeover && canReadTakeover
            ? `/历史合同接管?projectId=${encodeURIComponent(contract.projectId)}&takeoverId=${encodeURIComponent(takeover.id)}`
            : `/合同管理/${encodeURIComponent(contract.id)}?versionId=${encodeURIComponent(version.id)}`;

        if (bucket === "in_progress") {
          if (stage === "in_approval") {
            const approval = activeContractApprovals.get(version.id);
            if (approval) {
              currentHandlerLabel = approval.currentHandlerNames.length
                ? `${approval.currentHandlerNames.join("、")}${approval.currentHandlerSubtitle ? `（${approval.currentHandlerSubtitle}）` : ""}`
                : approval.currentHandlerSubtitle || "审批中";
              currentHandlerNames = approval.currentHandlerNames;
              currentHandlerMode = approval.currentHandlerMode;
              currentHandlerSubtitle = approval.currentHandlerSubtitle;
              myApprovalTurnState = approval.myApprovalTurnState ?? null;
              nodesAheadCount = approval.nodesAheadCount ?? null;
              myUpcomingNodeName = approval.myUpcomingNodeName ?? null;
              isMyTurn = approval.myApprovalTurnState === "current";
            } else {
              currentHandlerLabel = "审批中";
            }
            primaryActionLabel = isMyTurn ? "去审批" : "查看详情";
          } else if (stage === "pending_seal") {
            const holders = roleHolders.get(`cv:${version.id}`) ?? [];
            currentHandlerLabel = formatHandlerNames(holders, "待综合部主管确认用章");
            isMyTurn = canPerform("contract.seal", projectRoleKeys);
            primaryActionLabel = isMyTurn ? "去确认盖章" : "查看详情";
          } else if (stage === "pending_archive_upload") {
            const holders = roleHolders.get(`cv:${version.id}`) ?? [];
            currentHandlerLabel = formatHandlerNames(holders, "待上传双签件");
            isMyTurn = canMaintain;
            primaryActionLabel = isMyTurn ? "去上传双签件" : "查看详情";
          } else if (stage === "pending_archive_confirm") {
            const holders = roleHolders.get(`cv:${version.id}`) ?? [];
            currentHandlerLabel = formatHandlerNames(holders, "待合同部主管归档确认");
            isMyTurn = projectRoleKeys.includes("contract_director");
            primaryActionLabel = isMyTurn ? "去归档确认" : "查看详情";
          } else if (stage === "pending_confirm" && takeover) {
            const holders = roleHolders.get(`tk:${takeover.id}`) ?? [];
            const tkSubtitle = statusLabel;
            currentHandlerLabel = formatHandlerNames(holders, tkSubtitle);
            isMyTurn =
              (takeover.takeoverStatus === "pending_cashier" &&
                projectRoleKeys.includes("finance_staff")) ||
              ((takeover.takeoverStatus === "pending_finance_review" ||
                takeover.takeoverStatus === "pending_finance") &&
                projectRoleKeys.includes("finance_director")) ||
              (takeover.takeoverStatus === "pending_review" &&
                projectRoleKeys.includes("contract_director"));
            primaryActionLabel = isMyTurn && canReadTakeover ? "去复核确认" : "查看详情";
          }
        } else if (bucket === "my_drafts") {
          currentHandlerLabel = ownerName !== "未记录" ? `${ownerName}（草稿待提交）` : "草稿待提交";
          const isOwner = contract.ownerUserId === actorUserId || takeover?.createdByUserId === actorUserId;
          isMyTurn = isOwner;
          if (!isTakeover && (isOwner || canDeleteDraft) && canMaintain) {
            targetPath = `/合同工作台/${encodeURIComponent(contract.id)}?versionId=${encodeURIComponent(version.id)}`;
            primaryActionLabel = isOwner ? "继续编辑" : "查看详情";
          } else if (isTakeover && isOwner && canReadTakeover) {
            primaryActionLabel = "继续填写";
          }
        } else if (bucket === "returned_for_revision") {
          currentHandlerLabel = ownerName !== "未记录" ? `${ownerName}（待修改重提）` : "待修改重提";
          const isOwner = contract.ownerUserId === actorUserId || takeover?.createdByUserId === actorUserId;
          isMyTurn = isOwner;
          if (!isTakeover && isOwner && canMaintain) {
            targetPath = `/合同工作台/${encodeURIComponent(contract.id)}?versionId=${encodeURIComponent(version.id)}`;
            primaryActionLabel = "修改并重新提交";
          } else if (isTakeover && isOwner && canReadTakeover) {
            primaryActionLabel = "补充并重提";
          }
        } else if (bucket === "ended") {
          // B15：终态不挂待办人。
          currentHandlerLabel = "";
          isMyTurn = false;
          primaryActionLabel = "查看详情";
        }

        const latestInstanceId = versionInstanceIds[0];
        const returnReason =
          (bucket === "returned_for_revision"
            ? (takeover?.reviewComment?.trim() ||
                (latestInstanceId ? reasonByApprovalInstanceId.get(latestInstanceId) : null) ||
                null)
            : bucket === "ended"
              ? (version.abandonReason?.trim() ||
                  takeover?.abandonReason?.trim() ||
                  (latestInstanceId ? reasonByApprovalInstanceId.get(latestInstanceId) : null) ||
                  null)
              : null);

        const endedAtDate =
          bucket === "ended"
            ? (version.endedAt ?? version.abandonedAt ?? takeover?.abandonedAt ?? version.updatedAt)
            : null;
        const canToggleRetention =
          bucket === "ended" &&
          !isTakeover &&
          (version.status === "approval_rejected" || version.status === "abandoned") &&
          projectRoleKeys.includes("contract_director");

        pushUnique({
          rowKey: `contract_version:${version.id}`,
          recordKind: "contract_version",
          contractId: contract.id,
          entityId: version.id,
          relationship,
          relationshipLabel: CONTRACT_RELATIONSHIP_LABELS[relationship],
          sourceMode,
          sourceModeLabel: contractWorkbenchSourceModeLabel(sourceMode),
          code: contract.code ?? contract.temporaryCode ?? contract.id,
          name: isSupplementOrChange && version.versionNo > 1
            ? `${contract.name}（v${version.versionNo} 变更）`
            : contract.name,
          versionNo: version.versionNo,
          isSupplementOrChange,
          projectId: contract.projectId,
          projectName: project?.name ?? "项目",
          projectContractingMode: project?.contractingMode ?? null,
          partyAName,
          partyBName: contract.counterparty,
          amountYuan: amount.amountYuan,
          amountDisplay: amount.amountDisplay,
          sortAmountUnits: amount.sortAmountUnits,
          status: effectiveStatus,
          statusLabel,
          bucket,
          stage,
          stageLabel: contractWorkbenchStageLabel(stage),
          currentHandlerLabel,
          ...(currentHandlerNames ? { currentHandlerNames } : {}),
          ...(currentHandlerMode ? { currentHandlerMode } : {}),
          ...(currentHandlerSubtitle !== undefined ? { currentHandlerSubtitle } : {}),
          ...(myApprovalTurnState !== undefined ? { myApprovalTurnState } : {}),
          ...(nodesAheadCount !== undefined ? { nodesAheadCount } : {}),
          ...(myUpcomingNodeName !== undefined ? { myUpcomingNodeName } : {}),
          isMyTurn,
          returnReason,
          ownerUserId: contract.ownerUserId ?? takeover?.createdByUserId ?? null,
          ownerName,
          createdAt: (version.createdAt ?? contract.createdAt).toISOString(),
          updatedAt: (takeover?.updatedAt ?? version.updatedAt ?? contract.updatedAt).toISOString(),
          targetPath,
          primaryActionLabel,
          canDeleteDraft,
          draftRevision: version.draftRevision,
          endedAt: endedAtDate ? endedAtDate.toISOString() : null,
          retentionProtected: activeRetentionHoldVersionIds.has(version.id),
          canToggleRetention,
          canInitiatePayment: false
        });
      }
    }

    // ===== 源 ②：ExternalContractApplication（表外/对上新签申请）=====
    for (const app of externalApps) {
      const project = projectById.get(app.projectId);
      const projectRoleKeys = roleKeysByProject.get(app.projectId) ?? [];
      if (!hasFullContractReadRole(projectRoleKeys) && app.applicantUserId !== actorUserId) {
        continue;
      }

      const latestApprovalStatus = app.approvalInstanceId
        ? (externalDraftApprovalStatusById.get(app.approvalInstanceId) ?? null)
        : null;
      const classification = classifyExternalContractApplicationForWorkbench({
        status: app.status,
        latestApprovalStatus
      });
      if (!classification.includeInWorkbench || !classification.bucket || !classification.stage) {
        continue;
      }

      const bucket = classification.bucket;
      const stage = classification.stage;
      // 草稿与退回待修改隐私边界：仅申请人本人或合同部主管（不含 super_admin）可见。
      if (bucket === "my_drafts" || bucket === "returned_for_revision") {
        if (
          !canReadDraftRecord({
            status: bucket,
            draftStatuses: ["my_drafts", "returned_for_revision"],
            actorUserId,
            ownerUserIds: [app.applicantUserId],
            allowOverride: canReadContractDraftAsDirector(projectRoleKeys)
          })
        ) {
          continue;
        }
      }
      const relationship: ContractRelationship =
        app.applicationType === "upward" ? "upward" : "outside";
      const amount =
        app.amountNature === "uncapped" || app.amountNature === "unlimited" || app.amountCents === null
          ? formatCentsToAmount(null)
          : formatCentsToAmount(app.amountCents);
      const ownerName = userNameById.get(app.applicantUserId) ?? "未记录";
      const canMaintain = isContractMaintenanceRole(projectRoleKeys);
      const isWithdrawn = app.status === "draft" && latestApprovalStatus === "withdrawn";
      const statusLabel = contractWorkbenchStatusLabel(classification.effectiveStatus, {
        bucket,
        isWithdrawn
      });

      let currentHandlerLabel = "";
      let currentHandlerNames: string[] | undefined;
      let currentHandlerMode: "single" | "any" | "all" | undefined;
      let currentHandlerSubtitle: string | null | undefined;
      let myApprovalTurnState: "current" | "upcoming" | "none" | null | undefined;
      let nodesAheadCount: number | null | undefined;
      let myUpcomingNodeName: string | null | undefined;
      let isMyTurn = false;
      let primaryActionLabel = "查看详情";

      if (bucket === "in_progress") {
        if (stage === "in_approval") {
          const approval = activeExternalApprovals.get(app.id);
          if (approval) {
            currentHandlerLabel = approval.currentHandlerNames.length
              ? `${approval.currentHandlerNames.join("、")}${approval.currentHandlerSubtitle ? `（${approval.currentHandlerSubtitle}）` : ""}`
              : approval.currentHandlerSubtitle || "审批中";
            currentHandlerNames = approval.currentHandlerNames;
            currentHandlerMode = approval.currentHandlerMode;
            currentHandlerSubtitle = approval.currentHandlerSubtitle;
            myApprovalTurnState = approval.myApprovalTurnState ?? null;
            nodesAheadCount = approval.nodesAheadCount ?? null;
            myUpcomingNodeName = approval.myUpcomingNodeName ?? null;
            isMyTurn = approval.myApprovalTurnState === "current";
          } else {
            currentHandlerLabel = "审批中";
          }
          primaryActionLabel = isMyTurn ? "去审批" : "查看详情";
        } else if (stage === "pending_seal") {
          const holders = roleHolders.get(`ext:${app.id}`) ?? [];
          currentHandlerLabel = formatHandlerNames(holders, "待综合部主管确认用章");
          isMyTurn = app.applicationType === "upward" && canPerform("contract.seal", projectRoleKeys);
          primaryActionLabel = isMyTurn ? "去确认盖章" : "查看详情";
        } else if (stage === "pending_archive_upload") {
          const holders = roleHolders.get(`ext:${app.id}`) ?? [];
          currentHandlerLabel = formatHandlerNames(holders, "待上传双签件");
          isMyTurn = canMaintain;
          primaryActionLabel = isMyTurn ? "去上传双签件" : "查看详情";
        } else if (stage === "pending_archive_confirm") {
          const holders = roleHolders.get(`ext:${app.id}`) ?? [];
          currentHandlerLabel = formatHandlerNames(holders, "待合同部主管归档确认");
          isMyTurn = projectRoleKeys.includes("contract_director");
          primaryActionLabel = isMyTurn ? "去归档确认" : "查看详情";
        }
      } else if (bucket === "my_drafts") {
        currentHandlerLabel = ownerName !== "未记录" ? `${ownerName}（草稿待提交）` : "草稿待提交";
        isMyTurn = app.applicantUserId === actorUserId;
        primaryActionLabel = isMyTurn && canMaintain ? "继续编辑" : "查看详情";
      } else if (bucket === "returned_for_revision") {
        currentHandlerLabel = ownerName !== "未记录" ? `${ownerName}（待修改重提）` : "待修改重提";
        isMyTurn = app.applicantUserId === actorUserId;
        primaryActionLabel = isMyTurn && canMaintain ? "修改并重新提交" : "查看详情";
      } else if (bucket === "ended") {
        currentHandlerLabel = "";
        isMyTurn = false;
        primaryActionLabel = "查看详情";
      }

      const returnReason =
        (bucket === "returned_for_revision" || bucket === "ended") && app.approvalInstanceId
          ? (reasonByApprovalInstanceId.get(app.approvalInstanceId) ?? null)
          : null;

      pushUnique({
        rowKey: `external_application:${app.id}`,
        recordKind: "external_application",
        contractId: null,
        entityId: app.id,
        relationship,
        relationshipLabel: CONTRACT_RELATIONSHIP_LABELS[relationship],
        sourceMode: "new_approval",
        sourceModeLabel: contractWorkbenchSourceModeLabel("new_approval"),
        code: app.paperContractNumber?.trim() || app.applicationCode,
        name: app.contractName,
        versionNo: null,
        isSupplementOrChange: false,
        projectId: app.projectId,
        projectName: project?.name ?? "项目",
        projectContractingMode: project?.contractingMode ?? null,
        partyAName: app.affiliateNameSnapshot,
        partyBName: app.counterpartyName,
        amountYuan: amount.amountYuan,
        amountDisplay: amount.amountDisplay,
        sortAmountUnits: amount.sortAmountUnits,
        status: classification.effectiveStatus,
        statusLabel,
        bucket,
        stage,
        stageLabel: contractWorkbenchStageLabel(stage),
        currentHandlerLabel,
        ...(currentHandlerNames ? { currentHandlerNames } : {}),
        ...(currentHandlerMode ? { currentHandlerMode } : {}),
        ...(currentHandlerSubtitle !== undefined ? { currentHandlerSubtitle } : {}),
        ...(myApprovalTurnState !== undefined ? { myApprovalTurnState } : {}),
        ...(nodesAheadCount !== undefined ? { nodesAheadCount } : {}),
        ...(myUpcomingNodeName !== undefined ? { myUpcomingNodeName } : {}),
        isMyTurn,
        returnReason,
        ownerUserId: app.applicantUserId,
        ownerName,
        createdAt: app.createdAt.toISOString(),
        updatedAt: app.updatedAt.toISOString(),
        targetPath: `/合同工作台/表外对上/${encodeURIComponent(app.id)}`,
        primaryActionLabel,
        canDeleteDraft: false,
        draftRevision: null,
        endedAt: bucket === "ended" ? app.updatedAt.toISOString() : null,
        retentionProtected: false,
        canToggleRetention: false,
        canInitiatePayment: false
      });
    }

    // ===== 源 ③：ProjectAffiliateContractFact（表外已签补录及补充/更正待确认）=====
    for (const fact of pendingAffiliateFacts) {
      const project = projectById.get(fact.projectId);
      const projectRoleKeys = roleKeysByProject.get(fact.projectId) ?? [];
      if (!hasFullContractReadRole(projectRoleKeys) && fact.recordedByUserId !== actorUserId) {
        continue;
      }
      const classification = classifyPendingConfirmRecordForWorkbench({
        status: fact.status,
        voidedAt: fact.voidedAt
      });
      if (!classification.includeInWorkbench || !classification.bucket || !classification.stage) {
        continue;
      }

      const isSupplementOrChange = fact.entryKind !== "original";
      const sourceMode: ContractWorkbenchSourceMode = isSupplementOrChange
        ? "supplement_change"
        : "signed_record";
      const signedAmountCents =
        fact.amountCents === null
          ? null
          : fact.effectDirection === "decrease"
            ? -fact.amountCents
            : fact.amountCents;
      const amount = formatCentsToAmount(signedAmountCents, {
        showPlus: isSupplementOrChange
      });
      const holders = roleHolders.get(`cd:${fact.projectId}`) ?? [];
      const isDirector = projectRoleKeys.includes("contract_director");
      const canReadAffiliateDetail = projectRoleKeys.some((r) => AFFILIATE_SIGNED_RECORD_READ_ROLES.has(r));
      const ownerName = userNameById.get(fact.recordedByUserId) ?? "未记录";

      pushUnique({
        rowKey: `affiliate_contract_fact:${fact.id}`,
        recordKind: "affiliate_contract_fact",
        contractId: null,
        entityId: fact.id,
        relationship: "outside",
        relationshipLabel: CONTRACT_RELATIONSHIP_LABELS.outside,
        sourceMode,
        sourceModeLabel: contractWorkbenchSourceModeLabel(sourceMode),
        code: fact.externalContractReference,
        name: isSupplementOrChange
          ? `${fact.externalContractReference}（表外补充/更正）`
          : fact.externalContractReference,
        versionNo: null,
        isSupplementOrChange,
        projectId: fact.projectId,
        projectName: project?.name ?? "项目",
        projectContractingMode: project?.contractingMode ?? null,
        partyAName: fact.affiliateNameSnapshot,
        partyBName: fact.counterpartyName,
        amountYuan: amount.amountYuan,
        amountDisplay: amount.amountDisplay,
        sortAmountUnits: amount.sortAmountUnits,
        status: classification.effectiveStatus,
        statusLabel: contractWorkbenchStatusLabel(classification.effectiveStatus),
        bucket: classification.bucket,
        stage: classification.stage,
        stageLabel: contractWorkbenchStageLabel(classification.stage),
        currentHandlerLabel: formatHandlerNames(holders, "待合同部主管确认"),
        isMyTurn: isDirector,
        returnReason: null,
        ownerUserId: fact.recordedByUserId,
        ownerName,
        createdAt: fact.createdAt.toISOString(),
        updatedAt: fact.updatedAt.toISOString(),
        targetPath: canReadAffiliateDetail
          ? `/合同工作台/已签补录?type=outside&projectId=${encodeURIComponent(fact.projectId)}`
          : "",
        primaryActionLabel:
          isDirector && canReadAffiliateDetail
            ? "去复核确认"
            : canReadAffiliateDetail
              ? "查看详情"
              : "查看摘要",
        canDeleteDraft: false,
        draftRevision: null,
        endedAt: null,
        retentionProtected: false,
        canToggleRetention: false,
        canInitiatePayment: false
      });
    }

    // ===== 源 ④A：ProjectAffiliateCompanyContract（对上已签补录待确认）=====
    for (const acc of pendingUpwardContracts) {
      const project = projectById.get(acc.projectId);
      const projectRoleKeys = roleKeysByProject.get(acc.projectId) ?? [];
      if (!hasFullContractReadRole(projectRoleKeys) && acc.recordedByUserId !== actorUserId) {
        continue;
      }
      const classification = classifyPendingConfirmRecordForWorkbench({ status: acc.status });
      if (!classification.includeInWorkbench || !classification.bucket || !classification.stage) {
        continue;
      }

      const amount = formatCentsToAmount(acc.amountCents);
      const holders = roleHolders.get(`cd:${acc.projectId}`) ?? [];
      const isDirector = projectRoleKeys.includes("contract_director");
      const canReadAffiliateDetail = projectRoleKeys.some((r) => AFFILIATE_SIGNED_RECORD_READ_ROLES.has(r));
      const ownerName = userNameById.get(acc.recordedByUserId) ?? "未记录";

      pushUnique({
        rowKey: `affiliate_company_contract:${acc.id}`,
        recordKind: "affiliate_company_contract",
        contractId: null,
        entityId: acc.id,
        relationship: "upward",
        relationshipLabel: CONTRACT_RELATIONSHIP_LABELS.upward,
        sourceMode: "signed_record",
        sourceModeLabel: contractWorkbenchSourceModeLabel("signed_record"),
        code: acc.contractReference,
        name: acc.contractName,
        versionNo: null,
        isSupplementOrChange: false,
        projectId: acc.projectId,
        projectName: project?.name ?? "项目",
        projectContractingMode: project?.contractingMode ?? null,
        partyAName: acc.affiliateNameSnapshot,
        partyBName: acc.companyEntityNameSnapshot,
        amountYuan: amount.amountYuan,
        amountDisplay: amount.amountDisplay,
        sortAmountUnits: amount.sortAmountUnits,
        status: classification.effectiveStatus,
        statusLabel: contractWorkbenchStatusLabel(classification.effectiveStatus),
        bucket: classification.bucket,
        stage: classification.stage,
        stageLabel: contractWorkbenchStageLabel(classification.stage),
        currentHandlerLabel: formatHandlerNames(holders, "待合同部主管确认"),
        isMyTurn: isDirector,
        returnReason: null,
        ownerUserId: acc.recordedByUserId,
        ownerName,
        createdAt: acc.createdAt.toISOString(),
        updatedAt: acc.updatedAt.toISOString(),
        targetPath: canReadAffiliateDetail
          ? `/合同工作台/已签补录?type=upward&projectId=${encodeURIComponent(acc.projectId)}`
          : "",
        primaryActionLabel:
          isDirector && canReadAffiliateDetail
            ? "去复核确认"
            : canReadAffiliateDetail
              ? "查看详情"
              : "查看摘要",
        canDeleteDraft: false,
        draftRevision: null,
        endedAt: null,
        retentionProtected: false,
        canToggleRetention: false,
        canInitiatePayment: false
      });
    }

    // ===== 源 ④B：UpwardContractAmountRevision（对上合同金额修订，含 Wave 3 草稿/退回/终态）=====
    for (const rev of pendingUpwardRevisions) {
      const project = projectById.get(rev.projectId);
      const projectRoleKeys = roleKeysByProject.get(rev.projectId) ?? [];
      if (!hasFullContractReadRole(projectRoleKeys) && rev.recordedByUserId !== actorUserId) {
        continue;
      }
      const classification = classifyPendingConfirmRecordForWorkbench({ status: rev.status });
      if (!classification.includeInWorkbench || !classification.bucket || !classification.stage) {
        continue;
      }

      const bucket = classification.bucket;
      const stage = classification.stage;
      // 草稿与退回待修改隐私边界：仅登记人本人或合同部主管（不含 super_admin）可见。
      if (bucket === "my_drafts" || bucket === "returned_for_revision") {
        if (
          !canReadDraftRecord({
            status: bucket,
            draftStatuses: ["my_drafts", "returned_for_revision"],
            actorUserId,
            ownerUserIds: [rev.recordedByUserId],
            allowOverride: canReadContractDraftAsDirector(projectRoleKeys)
          })
        ) {
          continue;
        }
      }

      const parent = upwardParentById.get(rev.contractId);
      const amount = formatCentsToAmount(rev.amountCents);
      const holders = roleHolders.get(`cd:${rev.projectId}`) ?? [];
      const isDirector = projectRoleKeys.includes("contract_director");
      const isOwner = rev.recordedByUserId === actorUserId;
      const canReadAffiliateDetail = projectRoleKeys.some((r) => AFFILIATE_SIGNED_RECORD_READ_ROLES.has(r));
      const ownerName = userNameById.get(rev.recordedByUserId) ?? "未记录";

      let currentHandlerLabel = "";
      let isMyTurn = false;
      let primaryActionLabel = canReadAffiliateDetail ? "查看详情" : "查看摘要";
      if (bucket === "in_progress") {
        currentHandlerLabel = formatHandlerNames(holders, "待合同部主管确认");
        isMyTurn = isDirector;
        primaryActionLabel = isDirector && canReadAffiliateDetail ? "去复核确认" : primaryActionLabel;
      } else if (bucket === "my_drafts") {
        currentHandlerLabel = ownerName !== "未记录" ? `${ownerName}（草稿待提交）` : "草稿待提交";
        isMyTurn = isOwner;
        primaryActionLabel = isOwner && canReadAffiliateDetail ? "继续编辑" : primaryActionLabel;
      } else if (bucket === "returned_for_revision") {
        currentHandlerLabel = ownerName !== "未记录" ? `${ownerName}（待修改重提）` : "待修改重提";
        isMyTurn = isOwner;
        primaryActionLabel = isOwner && canReadAffiliateDetail ? "修改并重新提交" : primaryActionLabel;
      }

      pushUnique({
        rowKey: `upward_amount_revision:${rev.id}`,
        recordKind: "upward_amount_revision",
        contractId: null,
        entityId: rev.id,
        relationship: "upward",
        relationshipLabel: CONTRACT_RELATIONSHIP_LABELS.upward,
        sourceMode: "supplement_change",
        sourceModeLabel: contractWorkbenchSourceModeLabel("supplement_change"),
        code: parent?.contractReference ?? "对上合同金额修订",
        name: parent ? `${parent.contractName}（金额修订）` : (rev.reason || "对上合同金额修订"),
        versionNo: null,
        isSupplementOrChange: true,
        projectId: rev.projectId,
        projectName: project?.name ?? "项目",
        projectContractingMode: project?.contractingMode ?? null,
        partyAName: parent?.affiliateNameSnapshot ?? "待核对施工企业",
        partyBName: parent?.companyEntityNameSnapshot ?? "待核对我方公司",
        amountYuan: amount.amountYuan,
        amountDisplay: amount.amountDisplay,
        sortAmountUnits: amount.sortAmountUnits,
        status: classification.effectiveStatus,
        statusLabel: contractWorkbenchStatusLabel(classification.effectiveStatus, { bucket }),
        bucket,
        stage,
        stageLabel: contractWorkbenchStageLabel(stage),
        currentHandlerLabel,
        isMyTurn,
        returnReason: null,
        ownerUserId: rev.recordedByUserId,
        ownerName,
        createdAt: rev.createdAt.toISOString(),
        updatedAt: rev.createdAt.toISOString(),
        targetPath: canReadAffiliateDetail
          ? `/合同工作台/已签补录?type=upward&projectId=${encodeURIComponent(rev.projectId)}`
          : "",
        primaryActionLabel,
        canDeleteDraft: false,
        draftRevision: null,
        endedAt: bucket === "ended" ? rev.createdAt.toISOString() : null,
        retentionProtected: false,
        canToggleRetention: false,
        canInitiatePayment: false
      });
    }

    // ===== 源 ⑤A：ProjectOwnerContract（业主主合同）=====
    for (const oc of ownerContracts) {
      const project = projectById.get(oc.projectId);
      const projectRoleKeys = roleKeysByProject.get(oc.projectId) ?? [];
      if (!hasFullContractReadRole(projectRoleKeys) && oc.recordedByUserId !== actorUserId) {
        continue;
      }

      const classification = classifyOwnerContractForWorkbench({
        status: oc.status,
        voidedAt: oc.voidedAt,
        withdrawnAt: oc.withdrawnAt
      });
      if (!classification.includeInWorkbench || !classification.bucket || !classification.stage) {
        continue;
      }

      const bucket = classification.bucket;
      const stage = classification.stage;
      // 草稿与退回待修改隐私边界：仅登记人本人或合同部主管（不含 super_admin）可见。
      if (bucket === "my_drafts" || bucket === "returned_for_revision") {
        if (
          !canReadDraftRecord({
            status: bucket,
            draftStatuses: ["my_drafts", "returned_for_revision"],
            actorUserId,
            ownerUserIds: [oc.recordedByUserId],
            allowOverride: canReadContractDraftAsDirector(projectRoleKeys)
          })
        ) {
          continue;
        }
      }
      const amount =
        oc.amountCents !== null
          ? formatCentsToAmount(oc.amountCents)
          : formatCentsToAmount(null);
      const ownerName = userNameById.get(oc.recordedByUserId) ?? "未记录";
      const isOwner = oc.recordedByUserId === actorUserId;
      const canMaintain = isContractMaintenanceRole(projectRoleKeys);
      const isDirector = projectRoleKeys.includes("contract_director");
      const holders = roleHolders.get(`cd:${oc.projectId}`) ?? [];
      const isWithdrawn = oc.status === "withdrawn" || (oc.status === "draft" && oc.withdrawnAt != null);

      let currentHandlerLabel = "";
      let isMyTurn = false;
      let primaryActionLabel = "查看详情";
      if (bucket === "in_progress") {
        currentHandlerLabel = formatHandlerNames(holders, "待合同部主管确认");
        isMyTurn = isDirector;
        primaryActionLabel = isDirector ? "去复核确认" : "查看详情";
      } else if (bucket === "my_drafts") {
        currentHandlerLabel = ownerName !== "未记录" ? `${ownerName}（草稿待提交）` : "草稿待提交";
        isMyTurn = isOwner;
        primaryActionLabel = isOwner && canMaintain ? "继续编辑" : "查看详情";
      } else if (bucket === "returned_for_revision") {
        currentHandlerLabel = ownerName !== "未记录" ? `${ownerName}（待修改重提）` : "待修改重提";
        isMyTurn = isOwner;
        primaryActionLabel = isOwner && canMaintain ? "修改并重新提交" : "查看详情";
      }

      pushUnique({
        rowKey: `owner_contract:${oc.id}`,
        recordKind: "owner_contract",
        contractId: null,
        entityId: oc.id,
        relationship: "owner",
        relationshipLabel: CONTRACT_RELATIONSHIP_LABELS.owner,
        sourceMode: "signed_record",
        sourceModeLabel: contractWorkbenchSourceModeLabel("signed_record"),
        code: oc.contractCode,
        name: oc.contractName,
        versionNo: null,
        isSupplementOrChange: false,
        projectId: oc.projectId,
        projectName: project?.name ?? "项目",
        projectContractingMode: project?.contractingMode ?? null,
        partyAName: oc.ownerName,
        partyBName: oc.generalContractorNameSnapshot ?? oc.affiliateNameSnapshot ?? "施工企业",
        amountYuan: amount.amountYuan,
        amountDisplay: amount.amountDisplay,
        sortAmountUnits: amount.sortAmountUnits,
        status: classification.effectiveStatus,
        statusLabel: contractWorkbenchStatusLabel(classification.effectiveStatus, {
          bucket,
          isWithdrawn
        }),
        bucket,
        stage,
        stageLabel: contractWorkbenchStageLabel(stage),
        currentHandlerLabel,
        isMyTurn,
        returnReason: oc.returnReason?.trim() || oc.withdrawReason?.trim() || oc.voidReason?.trim() || null,
        ownerUserId: oc.recordedByUserId,
        ownerName,
        createdAt: oc.createdAt.toISOString(),
        updatedAt: oc.updatedAt.toISOString(),
        targetPath: `/合同工作台/已签补录?type=owner&projectId=${encodeURIComponent(oc.projectId)}`,
        primaryActionLabel,
        canDeleteDraft: false,
        draftRevision: null,
        endedAt: bucket === "ended" ? (oc.voidedAt ?? oc.updatedAt).toISOString() : null,
        retentionProtected: false,
        canToggleRetention: false,
        canInitiatePayment: false
      });
    }

    // ===== 源 ⑤B：ProjectOwnerContractSupplement（业主合同补充协议）=====
    for (const sup of ownerSupplements) {
      const project = projectById.get(sup.projectId);
      const projectRoleKeys = roleKeysByProject.get(sup.projectId) ?? [];
      if (!hasFullContractReadRole(projectRoleKeys) && sup.recordedByUserId !== actorUserId) {
        continue;
      }

      const classification = classifyOwnerContractForWorkbench({
        status: sup.status,
        voidedAt: sup.voidedAt,
        withdrawnAt: sup.withdrawnAt
      });
      if (!classification.includeInWorkbench || !classification.bucket || !classification.stage) {
        continue;
      }

      const bucket = classification.bucket;
      const stage = classification.stage;
      // 草稿与退回待修改隐私边界：仅登记人本人或合同部主管（不含 super_admin）可见。
      if (bucket === "my_drafts" || bucket === "returned_for_revision") {
        if (
          !canReadDraftRecord({
            status: bucket,
            draftStatuses: ["my_drafts", "returned_for_revision"],
            actorUserId,
            ownerUserIds: [sup.recordedByUserId],
            allowOverride: canReadContractDraftAsDirector(projectRoleKeys)
          })
        ) {
          continue;
        }
      }
      const signedDeltaCents =
        sup.changeDirection === "decrease"
          ? -sup.amountDeltaCents
          : sup.changeDirection === "increase"
            ? sup.amountDeltaCents
            : 0n;
      const amount = formatCentsToAmount(signedDeltaCents, {
        showPlus: true,
        zeroLabel: sup.changeDirection === "no_change" || sup.changeDirection === "unchanged" ? "不调金额" : undefined
      });
      const ownerName = userNameById.get(sup.recordedByUserId) ?? "未记录";
      const isOwner = sup.recordedByUserId === actorUserId;
      const canMaintain = isContractMaintenanceRole(projectRoleKeys);
      const isDirector = projectRoleKeys.includes("contract_director");
      const holders = roleHolders.get(`cd:${sup.projectId}`) ?? [];
      const isWithdrawn = sup.status === "withdrawn" || (sup.status === "draft" && sup.withdrawnAt != null);

      let currentHandlerLabel = "";
      let isMyTurn = false;
      let primaryActionLabel = "查看详情";
      if (bucket === "in_progress") {
        currentHandlerLabel = formatHandlerNames(holders, "待合同部主管确认");
        isMyTurn = isDirector;
        primaryActionLabel = isDirector ? "去复核确认" : "查看详情";
      } else if (bucket === "my_drafts") {
        currentHandlerLabel = ownerName !== "未记录" ? `${ownerName}（草稿待提交）` : "草稿待提交";
        isMyTurn = isOwner;
        primaryActionLabel = isOwner && canMaintain ? "继续编辑" : "查看详情";
      } else if (bucket === "returned_for_revision") {
        currentHandlerLabel = ownerName !== "未记录" ? `${ownerName}（待修改重提）` : "待修改重提";
        isMyTurn = isOwner;
        primaryActionLabel = isOwner && canMaintain ? "修改并重新提交" : "查看详情";
      }

      const parentOwner = sup.ownerContract;
      pushUnique({
        rowKey: `owner_contract_supplement:${sup.id}`,
        recordKind: "owner_contract_supplement",
        contractId: null,
        entityId: sup.id,
        relationship: "owner",
        relationshipLabel: CONTRACT_RELATIONSHIP_LABELS.owner,
        sourceMode: "supplement_change",
        sourceModeLabel: contractWorkbenchSourceModeLabel("supplement_change"),
        code: sup.supplementCode || parentOwner?.contractCode || sup.id,
        name: sup.supplementName || `${parentOwner?.contractName ?? "业主合同"}（补充协议）`,
        versionNo: null,
        isSupplementOrChange: true,
        projectId: sup.projectId,
        projectName: project?.name ?? "项目",
        projectContractingMode: project?.contractingMode ?? null,
        partyAName: parentOwner?.ownerName ?? "业主方",
        partyBName:
          parentOwner?.generalContractorNameSnapshot ?? parentOwner?.affiliateNameSnapshot ?? "施工企业",
        amountYuan: amount.amountYuan,
        amountDisplay: amount.amountDisplay,
        sortAmountUnits: amount.sortAmountUnits,
        status: classification.effectiveStatus,
        statusLabel: contractWorkbenchStatusLabel(classification.effectiveStatus, {
          bucket,
          isWithdrawn
        }),
        bucket,
        stage,
        stageLabel: contractWorkbenchStageLabel(stage),
        currentHandlerLabel,
        isMyTurn,
        returnReason: sup.returnReason?.trim() || sup.withdrawReason?.trim() || sup.voidReason?.trim() || null,
        ownerUserId: sup.recordedByUserId,
        ownerName,
        createdAt: sup.createdAt.toISOString(),
        updatedAt: sup.updatedAt.toISOString(),
        targetPath: `/合同工作台/已签补录?type=owner&projectId=${encodeURIComponent(sup.projectId)}`,
        primaryActionLabel,
        canDeleteDraft: false,
        draftRevision: null,
        endedAt: bucket === "ended" ? (sup.voidedAt ?? sup.updatedAt).toISOString() : null,
        retentionProtected: false,
        canToggleRetention: false,
        canInitiatePayment: false
      });
    }

    // ===== 源 ⑥：ContractSignedChange（已签补充协议）=====
    for (const sc of signedChanges) {
      if (!visibleContractIds.has(sc.contractId)) continue;
      const contract = contractById.get(sc.contractId);
      if (!contract || contract.voidedAt) continue;

      const classification = classifyContractSignedChangeForWorkbench({ status: sc.status });
      if (!classification.includeInWorkbench || !classification.bucket || !classification.stage) {
        continue;
      }

      const project = projectById.get(contract.projectId);
      const projectRoleKeys = roleKeysByProject.get(contract.projectId) ?? [];
      const bucket = classification.bucket;
      const stage = classification.stage;
      // 草稿与退回待修改隐私边界：仅提交人本人或合同部主管（不含 super_admin）可见。
      if (bucket === "my_drafts" || bucket === "returned_for_revision") {
        if (
          !canReadDraftRecord({
            status: bucket,
            draftStatuses: ["my_drafts", "returned_for_revision"],
            actorUserId,
            ownerUserIds: [sc.submittedByUserId],
            allowOverride: canReadContractDraftAsDirector(projectRoleKeys)
          })
        ) {
          continue;
        }
      }
      const baseVersion =
        versionById.get(sc.baseVersionId) ?? (versionsByContractId.get(contract.id) ?? [])[0];
      const rootTakeoverDraft = takeoverRootDraftByContractId.get(contract.id);
      const relationship = baseVersion
        ? downstreamContractRelationship(baseVersion, rootTakeoverDraft)
        : "unclassified";
      const partyAName = baseVersion
        ? this.resolveContractPartyA(contract, baseVersion, relationship)
        : (contract.companyEntityName?.trim() || "待确定");

      const deltaUnits = scaledYuan4(sc.amountDeltaYuan) ?? 0n;
      const amountYuan = formatUnitsAsYuan(deltaUnits);
      const amountDisplay = formatUnitsAsDisplay(deltaUnits, { showPlus: true });
      const ownerName = userNameById.get(sc.submittedByUserId) ?? "未记录";
      const isSubmitter = sc.submittedByUserId === actorUserId;
      const canMaintain = isContractMaintenanceRole(projectRoleKeys);
      const isDirector = projectRoleKeys.includes("contract_director");
      const holders = roleHolders.get(`cd:${contract.projectId}`) ?? [];

      let currentHandlerLabel = "";
      let isMyTurn = false;
      let primaryActionLabel = "查看详情";
      if (bucket === "in_progress") {
        currentHandlerLabel = formatHandlerNames(holders, "待合同部主管复核");
        isMyTurn = isDirector;
        primaryActionLabel = isDirector ? "去复核确认" : "查看详情";
      } else if (bucket === "my_drafts") {
        currentHandlerLabel = ownerName !== "未记录" ? `${ownerName}（草稿待提交）` : "草稿待提交";
        isMyTurn = isSubmitter;
        primaryActionLabel = isSubmitter && canMaintain ? "继续编辑" : "查看详情";
      } else if (bucket === "returned_for_revision") {
        currentHandlerLabel = ownerName !== "未记录" ? `${ownerName}（待修改重提）` : "待修改重提";
        isMyTurn = isSubmitter;
        primaryActionLabel = isSubmitter && canMaintain ? "修改并重新提交" : "查看详情";
      }

      const updatedAt = sc.reviewedAt ?? sc.createdAt;

      pushUnique({
        rowKey: `contract_signed_change:${sc.id}`,
        recordKind: "contract_signed_change",
        contractId: contract.id,
        entityId: sc.id,
        relationship,
        relationshipLabel: CONTRACT_RELATIONSHIP_LABELS[relationship],
        sourceMode: "supplement_change",
        sourceModeLabel: contractWorkbenchSourceModeLabel("supplement_change"),
        code: contract.code ?? contract.temporaryCode ?? contract.id,
        name: `${contract.name}（第${sc.sequenceNo}次补充协议）`,
        versionNo: baseVersion?.versionNo ?? null,
        isSupplementOrChange: true,
        projectId: contract.projectId,
        projectName: project?.name ?? "项目",
        projectContractingMode: project?.contractingMode ?? null,
        partyAName,
        partyBName: contract.counterparty,
        amountYuan,
        amountDisplay,
        sortAmountUnits: deltaUnits,
        status: classification.effectiveStatus,
        statusLabel: contractWorkbenchStatusLabel(classification.effectiveStatus, { bucket }),
        bucket,
        stage,
        stageLabel: contractWorkbenchStageLabel(stage),
        currentHandlerLabel,
        isMyTurn,
        returnReason: sc.reviewReason?.trim() || null,
        ownerUserId: sc.submittedByUserId,
        ownerName,
        createdAt: sc.createdAt.toISOString(),
        updatedAt: updatedAt.toISOString(),
        targetPath: sc.baseVersionId
          ? `/合同管理/${encodeURIComponent(contract.id)}?versionId=${encodeURIComponent(sc.baseVersionId)}`
          : `/合同管理/${encodeURIComponent(contract.id)}`,
        primaryActionLabel,
        canDeleteDraft: false,
        draftRevision: null,
        endedAt: bucket === "ended" ? updatedAt.toISOString() : null,
        retentionProtected: false,
        canToggleRetention: false,
        canInitiatePayment: false
      });
    }

    return rows;
  }

  private resolveContractVersionAmount(version: {
    amountCents: bigint;
    amountLimitType?: string | null;
    numericProtocolVersion?: number | null;
    amountYuan?: Prisma.Decimal | null;
    draftData?: unknown;
  }): { amountYuan: string | null; amountDisplay: string; sortAmountUnits: bigint | null } {
    const isV2Empty =
      version.numericProtocolVersion === 2 &&
      (version.amountYuan === null || version.amountYuan === undefined) &&
      version.amountCents === 0n &&
      readSimpleFormAmountUnits(version.draftData) === null;
    if (
      version.amountLimitType === "unlimited" ||
      version.amountLimitType === "uncapped" ||
      isV2Empty
    ) {
      return { amountYuan: null, amountDisplay: "无固定总价", sortAmountUnits: null };
    }
    if (version.numericProtocolVersion === 2) {
      const units =
        version.amountYuan != null
          ? scaledYuan4(version.amountYuan)
          : readSimpleFormAmountUnits(version.draftData) ??
            (version.amountCents > 0n ? version.amountCents * 100n : null);
      if (units === null) {
        return { amountYuan: null, amountDisplay: "无固定总价", sortAmountUnits: null };
      }
      return {
        amountYuan: formatUnitsAsYuan(units),
        amountDisplay: formatUnitsAsDisplay(units),
        sortAmountUnits: units
      };
    }
    return formatCentsToAmount(version.amountCents);
  }

  private resolveContractPartyA(
    contract: { companyEntityName?: string | null },
    version: {
      signingSubjectType?: string | null;
      affiliateNameSnapshot?: string | null;
      companyEntityNameSnapshot?: string | null;
      draftData?: unknown;
    },
    relationship: ContractRelationship
  ): string {
    const isAffiliateOrUpward =
      relationship === "outside" ||
      relationship === "upward" ||
      version.signingSubjectType === "affiliate" ||
      version.signingSubjectType === "upward" ||
      isHistoricalUpwardDraft((version.draftData ?? null) as Prisma.JsonValue);
    if (isAffiliateOrUpward) {
      return (
        version.affiliateNameSnapshot?.trim() ||
        readHistoricalUpwardAffiliateName(version.draftData) ||
        readSimpleFormPartyAName(version.draftData) ||
        "待核对施工企业"
      );
    }
    return (
      version.companyEntityNameSnapshot?.trim() ||
      contract.companyEntityName?.trim() ||
      readSimpleFormPartyAName(version.draftData) ||
      "待确定"
    );
  }

  private applyNonViewFilters(
    rows: InternalWorkbenchRow[],
    filters: ParsedUnifiedFilters
  ): InternalWorkbenchRow[] {
    return rows.filter((row) => {
      if (filters.relationship && row.relationship !== filters.relationship) {
        return false;
      }
      if (filters.sourceMode && row.sourceMode !== filters.sourceMode) {
        return false;
      }
      if (filters.fromBoundary || filters.toBoundary) {
        const createdTime = new Date(row.createdAt).getTime();
        if (filters.fromBoundary && createdTime < filters.fromBoundary.getTime()) return false;
        if (filters.toBoundary && createdTime > filters.toBoundary.getTime()) return false;
      }
      if (filters.keyword) {
        const haystack = [
          row.code,
          row.name,
          row.projectName,
          row.partyAName,
          row.partyBName,
          row.ownerName,
          row.statusLabel,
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

  private computeCounts(rows: readonly InternalWorkbenchRow[]): {
    viewCounts: ContractWorkbenchUnifiedViewCounts;
    stageCounts: ContractWorkbenchUnifiedStageCounts;
  } {
    const viewCounts: ContractWorkbenchUnifiedViewCounts = {
      in_progress: 0,
      my_drafts: 0,
      returned_for_revision: 0,
      ended: 0
    };
    const stageCounts: ContractWorkbenchUnifiedStageCounts = {
      in_approval: 0,
      pending_seal: 0,
      pending_archive_upload: 0,
      pending_archive_confirm_or_confirm: 0,
      returned_for_revision: 0
    };

    for (const row of rows) {
      if ((CONTRACT_WORKBENCH_BUCKETS as readonly string[]).includes(row.bucket)) {
        viewCounts[row.bucket] += 1;
      }
      if (row.bucket === "in_progress") {
        if (row.stage === "in_approval") {
          stageCounts.in_approval += 1;
        } else if (row.stage === "pending_seal") {
          stageCounts.pending_seal += 1;
        } else if (row.stage === "pending_archive_upload") {
          stageCounts.pending_archive_upload += 1;
        } else if (row.stage === "pending_archive_confirm" || row.stage === "pending_confirm") {
          stageCounts.pending_archive_confirm_or_confirm += 1;
        }
      } else if (row.bucket === "returned_for_revision") {
        stageCounts.returned_for_revision += 1;
      }
    }

    return { viewCounts, stageCounts };
  }

  private applyViewAndStageFilters(
    rows: InternalWorkbenchRow[],
    filters: ParsedUnifiedFilters
  ): InternalWorkbenchRow[] {
    return rows.filter((row) => {
      if (row.bucket !== filters.effectiveView) return false;
      if (
        filters.stage &&
        !matchesContractWorkbenchStageFilter(row.stage, row.bucket, filters.stage)
      ) {
        return false;
      }
      return true;
    });
  }

  private sortRows(rows: InternalWorkbenchRow[], sortMode: string): InternalWorkbenchRow[] {
    const copy = [...rows];
    if (sortMode === "updatedAt:asc") {
      return copy.sort(
        (a, b) =>
          a.updatedAt.localeCompare(b.updatedAt) ||
          a.createdAt.localeCompare(b.createdAt) ||
          a.rowKey.localeCompare(b.rowKey)
      );
    }
    if (sortMode === "createdAt:desc") {
      return copy.sort(
        (a, b) =>
          b.createdAt.localeCompare(a.createdAt) ||
          b.updatedAt.localeCompare(a.updatedAt) ||
          a.rowKey.localeCompare(b.rowKey)
      );
    }
    if (sortMode === "createdAt:asc") {
      return copy.sort(
        (a, b) =>
          a.createdAt.localeCompare(b.createdAt) ||
          a.updatedAt.localeCompare(b.updatedAt) ||
          a.rowKey.localeCompare(b.rowKey)
      );
    }
    if (sortMode === "amount:desc" || sortMode === "amountYuan:desc") {
      return copy.sort((a, b) => {
        if (a.sortAmountUnits === null && b.sortAmountUnits === null) {
          return b.updatedAt.localeCompare(a.updatedAt);
        }
        if (a.sortAmountUnits === null) return 1;
        if (b.sortAmountUnits === null) return -1;
        return b.sortAmountUnits > a.sortAmountUnits
          ? 1
          : b.sortAmountUnits < a.sortAmountUnits
            ? -1
            : b.updatedAt.localeCompare(a.updatedAt);
      });
    }
    if (sortMode === "amount:asc" || sortMode === "amountYuan:asc") {
      return copy.sort((a, b) => {
        if (a.sortAmountUnits === null && b.sortAmountUnits === null) {
          return b.updatedAt.localeCompare(a.updatedAt);
        }
        if (a.sortAmountUnits === null) return 1;
        if (b.sortAmountUnits === null) return -1;
        return a.sortAmountUnits > b.sortAmountUnits
          ? 1
          : a.sortAmountUnits < b.sortAmountUnits
            ? -1
            : b.updatedAt.localeCompare(a.updatedAt);
      });
    }
    if (sortMode === "code:asc") {
      return copy.sort(
        (a, b) => a.code.localeCompare(b.code, "zh-CN") || a.rowKey.localeCompare(b.rowKey)
      );
    }
    if (sortMode === "code:desc") {
      return copy.sort(
        (a, b) => b.code.localeCompare(a.code, "zh-CN") || a.rowKey.localeCompare(b.rowKey)
      );
    }
    if (sortMode === "projectName:asc") {
      return copy.sort(
        (a, b) =>
          a.projectName.localeCompare(b.projectName, "zh-CN") ||
          b.updatedAt.localeCompare(a.updatedAt) ||
          a.rowKey.localeCompare(b.rowKey)
      );
    }
    if (sortMode === "projectName:desc") {
      return copy.sort(
        (a, b) =>
          b.projectName.localeCompare(a.projectName, "zh-CN") ||
          b.updatedAt.localeCompare(a.updatedAt) ||
          a.rowKey.localeCompare(b.rowKey)
      );
    }
    // Default: updatedAt:desc
    return copy.sort(
      (a, b) =>
        b.updatedAt.localeCompare(a.updatedAt) ||
        b.createdAt.localeCompare(a.createdAt) ||
        a.rowKey.localeCompare(b.rowKey)
    );
  }

  private stripInternalFields(row: InternalWorkbenchRow): ContractWorkbenchUnifiedRow {
    const publicRow: Partial<InternalWorkbenchRow> = { ...row };
    delete publicRow.sortAmountUnits;
    return publicRow as ContractWorkbenchUnifiedRow;
  }

  private async loadNonApprovedSignedChanges(contractIds: string[]) {
    if (typeof this.prisma.contractSignedChange?.findMany !== "function") {
      return [];
    }
    try {
      return await this.prisma.contractSignedChange.findMany({
        where: {
          contractId: { in: contractIds },
          status: { not: "approved" }
        },
        orderBy: [{ createdAt: "desc" }]
      });
    } catch (error) {
      if (isPgPermissionDenied(error)) {
        return [];
      }
      throw error;
    }
  }

  private async loadPendingV2ArchiveReviewIds(versionIds: string[]): Promise<Set<string>> {
    if (!versionIds.length || typeof this.prisma.contractV2ArchiveReview?.findMany !== "function") {
      return new Set();
    }
    const rows = await this.prisma.contractV2ArchiveReview.findMany({
      where: { contractVersionId: { in: versionIds }, status: "pending_confirm" },
      select: { contractVersionId: true }
    });
    return new Set(rows.map((r) => r.contractVersionId));
  }

  private async loadDraftFormalBlockerVersionIds(versionIds: string[]): Promise<Set<string>> {
    if (!versionIds.length) return new Set();
    const [formalFiles, sealTasks, archiveFiles, settlements, paymentRequests] = await Promise.all([
      typeof this.prisma.contractFormalFile?.findMany === "function"
        ? this.prisma.contractFormalFile.findMany({
            where: {
              contractVersionId: { in: versionIds },
              purpose: "mutually_signed_final",
              status: "active"
            },
            select: { contractVersionId: true }
          })
        : Promise.resolve([]),
      typeof this.prisma.contractSealTask?.findMany === "function"
        ? this.prisma.contractSealTask.findMany({
            where: { contractVersionId: { in: versionIds }, status: { not: "cancelled" } },
            select: { contractVersionId: true }
          })
        : Promise.resolve([]),
      typeof this.prisma.contractArchiveFile?.findMany === "function"
        ? this.prisma.contractArchiveFile.findMany({
            where: { contractVersionId: { in: versionIds } },
            select: { contractVersionId: true }
          })
        : Promise.resolve([]),
      typeof this.prisma.settlement?.findMany === "function"
        ? this.prisma.settlement.findMany({
            where: { contractVersionId: { in: versionIds } },
            select: { contractVersionId: true }
          })
        : Promise.resolve([]),
      typeof this.prisma.paymentRequest?.findMany === "function"
        ? this.prisma.paymentRequest.findMany({
            where: { contractVersionId: { in: versionIds } },
            select: { contractVersionId: true }
          })
        : Promise.resolve([])
    ]);
    const blocked = new Set<string>();
    for (const r of formalFiles) if (r.contractVersionId) blocked.add(r.contractVersionId);
    for (const r of sealTasks) if (r.contractVersionId) blocked.add(r.contractVersionId);
    for (const r of archiveFiles) if (r.contractVersionId) blocked.add(r.contractVersionId);
    for (const r of settlements) if (r.contractVersionId) blocked.add(r.contractVersionId);
    for (const r of paymentRequests) if (r.contractVersionId) blocked.add(r.contractVersionId);
    return blocked;
  }

  private async loadActiveRetentionHoldVersionIds(versionIds: string[]): Promise<Set<string>> {
    if (
      !versionIds.length ||
      typeof this.prisma.contractEndedApplicationRetentionHold?.findMany !== "function"
    ) {
      return new Set();
    }
    const holds = await this.prisma.contractEndedApplicationRetentionHold.findMany({
      where: { contractVersionId: { in: versionIds }, releasedAt: null },
      select: { contractVersionId: true }
    });
    return new Set(holds.map((h) => h.contractVersionId));
  }

  private async loadLatestReturnOrRejectReasons(
    approvalInstanceIds: string[]
  ): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    if (
      !approvalInstanceIds.length ||
      typeof this.prisma.approvalActionLog?.findMany !== "function"
    ) {
      return map;
    }
    const logs = await this.prisma.approvalActionLog.findMany({
      where: {
        approvalInstanceId: { in: approvalInstanceIds },
        action: { in: ["return_to_applicant", "withdraw", "reject"] }
      },
      orderBy: { createdAt: "desc" },
      select: { approvalInstanceId: true, comment: true }
    });
    for (const log of logs) {
      if (!log.approvalInstanceId || map.has(log.approvalInstanceId)) continue;
      const comment = log.comment?.trim();
      if (comment) map.set(log.approvalInstanceId, comment);
    }
    return map;
  }

  private async loadHasGlobalContractDirector(actorUserId: string): Promise<boolean> {
    if (
      typeof this.prisma.userPosition?.findMany !== "function" ||
      typeof this.prisma.position?.findMany !== "function"
    ) {
      return false;
    }
    const assignments = await this.prisma.userPosition.findMany({
      where: { userId: actorUserId, projectId: null },
      select: { positionId: true }
    });
    if (!assignments.length) return false;
    const positionIds = [...new Set(assignments.map((a) => a.positionId).filter(Boolean))];
    if (!positionIds.length) return false;
    const positions = await this.prisma.position.findMany({
      where: { id: { in: positionIds } },
      select: { key: true }
    });
    return positions.some((p) => p.key === "contract_director");
  }

  private async loadUserNames(userIds: string[]): Promise<Map<string, string>> {
    if (!userIds.length || typeof this.prisma.user?.findMany !== "function") {
      return new Map();
    }
    const users = await this.prisma.user.findMany({
      where: { id: { in: userIds } },
      select: { id: true, name: true }
    });
    return new Map(users.map((u) => [u.id, u.name]));
  }

  private async loadContractParticipantIds(
    contracts: ReadonlyArray<{ id: string; projectId: string; ownerUserId: string | null }>,
    versions: ReadonlyArray<{ id: string; contractId: string }>,
    rolesByProject: ReadonlyMap<string, readonly RoleKey[]>,
    actorUserId: string
  ): Promise<Set<string>> {
    const restricted = contracts.filter(
      (c) => !hasFullContractReadRole(rolesByProject.get(c.projectId) ?? [])
    );
    if (!restricted.length) return new Set();
    const result = new Set<string>();
    const restrictedIds = new Set(restricted.map((c) => c.id));
    for (const c of restricted) {
      if (c.ownerUserId === actorUserId) result.add(c.id);
    }
    const restrictedVersionToContract = new Map<string, string>();
    for (const v of versions) {
      if (restrictedIds.has(v.contractId)) {
        restrictedVersionToContract.set(v.id, v.contractId);
      }
    }
    const restrictedVersionIds = [...restrictedVersionToContract.keys()];
    if (!restrictedVersionIds.length || typeof this.prisma.approvalInstance?.findMany !== "function") {
      return result;
    }
    const instances = await this.prisma.approvalInstance.findMany({
      where: {
        businessType: "contract_version",
        businessId: { in: restrictedVersionIds }
      },
      select: { id: true, businessId: true, applicantUserId: true }
    });
    const instanceToContract = new Map<string, string>();
    for (const inst of instances) {
      const contractId = inst.businessId ? restrictedVersionToContract.get(inst.businessId) : undefined;
      if (!contractId) continue;
      instanceToContract.set(inst.id, contractId);
      if (inst.applicantUserId === actorUserId) result.add(contractId);
    }
    const instanceIds = [...instanceToContract.keys()];
    if (instanceIds.length && typeof this.prisma.approvalActionLog?.findMany === "function") {
      const logs = await this.prisma.approvalActionLog.findMany({
        where: {
          approvalInstanceId: { in: instanceIds },
          OR: [{ actorUserId }, { representedUserId: actorUserId }]
        },
        select: { approvalInstanceId: true }
      });
      for (const log of logs) {
        const contractId = instanceToContract.get(log.approvalInstanceId);
        if (contractId) result.add(contractId);
      }
    }
    return result;
  }
}
