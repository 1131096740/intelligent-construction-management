import { Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { formatUserAgentLabel, getCurrentRequestContext, normalizeUserAgent } from "../common/request-id";
import { PrismaService } from "../database/prisma.service";
import {
  AUDIT_FILE_ACTION_TOKENS,
  AUDIT_SECURITY_ACTION_TOKENS,
  DRAFT_DELETION_ACTION_LABELS,
  exportRowCountFromMetadata,
  FILE_DOWNLOAD_AUDIT_ACTION_LABELS,
  formatAuditPlainChineseSummary,
  formatBytesReadable,
  jsonObject,
  matchesAuditActionCategory,
  normalizeAuditActionCategory,
  numberFromMetadata,
  resolveAuditActionKeysByLabelOrKeyword,
  resolveAuditActionLabel,
  resolveAuditBusinessTypeKeysByLabelOrKeyword,
  resolveAuditBusinessTypeLabel,
  resolveDeniedFileReasonLabel,
  stringFromMetadata,
  type AuditActionCategory
} from "./audit-format";

type AuditLogClient = Pick<Prisma.TransactionClient, "auditLog">;

export interface RecordAuditLogInput {
  actorUserId?: string | null;
  action: string;
  businessType?: string | null;
  businessId?: string | null;
  ipAddress?: string | null;
  userAgent?: string | null;
  metadata?: Prisma.InputJsonValue;
}

export interface AuditLogListQuery {
  limit?: string | number;
  page?: string | number;
  pageSize?: string | number;
  projectId?: string;
  keyword?: string;
  actionCategory?: string;
  actor?: string;
  action?: string;
  businessType?: string;
  dateFrom?: string;
  dateTo?: string;
  sortBy?: string;
  sortOrder?: string;
}

export interface FileDownloadAuditListQuery {
  limit?: string | number;
  page?: string | number;
  pageSize?: string | number;
  projectId?: string;
  keyword?: string;
  actor?: string;
  fileName?: string;
  downloadReason?: string;
  dateFrom?: string;
  dateTo?: string;
  sortBy?: string;
  sortOrder?: string;
  summaryOnly?: boolean | string;
}

type AuditRecentSortKey = "occurredAt" | "action" | "businessType" | "actor";
type AuditDownloadSortKey = "occurredAt" | "actor" | "action" | "fileName";
type AuditSortOrder = "asc" | "desc";

const SERVER_DERIVED_SORT_MAX_ROWS = 5000;

export interface ResolvedAuditProject {
  id: string;
  code: string;
  name: string;
}

const RELATED_PROJECT_ENTITY_LIMIT = 500;
const MATCHED_ACTOR_LIMIT = 50;
const KEYWORD_METADATA_PATHS = [
  "businessCode",
  "code",
  "contractCode",
  "settlementCode",
  "paymentCode",
  "originalName",
  "fileName",
  "downloadReason",
  "projectName",
  "projectCode",
  "reason",
  "targetUserName",
  "departmentName"
] as const;

const FILE_DOWNLOAD_TICKET_ACTIONS = ["file.download.ticket", "file.preview.ticket"] as const;
const FILE_DOWNLOAD_DENIED_ACTIONS = ["file.access.denied", "file.download.denied"] as const;
const FILE_DOWNLOAD_READ_ACTIONS = [
  "file.download",
  "file.preview",
  "approval.form.preview",
  "archive.bundle.download",
  "file.download.package",
  "file.package.download",
  "approval.form.batch_download",
  "contract.rich_body.pdf.read",
  "contract.rich_body.counterparty_scan.read",
  "contract.counterparty_statement.pdf",
  "contract_takeover.simple.file.read",
  "contract.simple.file.read",
  "settlement.attachment_template.download",
  "settlement.import.template.download",
  "settlement.import.errors.download",
  "settlement.import.result.download"
] as const;

function mergeWhere(
  ...conditions: Array<Prisma.AuditLogWhereInput | undefined>
): Prisma.AuditLogWhereInput | undefined {
  const active = conditions.filter(
    (condition): condition is Prisma.AuditLogWhereInput =>
      Boolean(condition && Object.keys(condition).length > 0)
  );
  if (active.length === 0) return undefined;
  if (active.length === 1) return active[0];
  return { AND: active };
}

function parseBeijingDateBoundary(raw: string | undefined, endOfDay: boolean): Date | undefined {
  if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw.trim())) return undefined;
  const suffix = endOfDay ? "T23:59:59.999+08:00" : "T00:00:00.000+08:00";
  const ms = Date.parse(`${raw.trim()}${suffix}`);
  return Number.isFinite(ms) ? new Date(ms) : undefined;
}

@Injectable()
export class AuditService {
  constructor(private readonly prisma?: PrismaService) {}

  record(client: AuditLogClient, input: RecordAuditLogInput) {
    const context = getCurrentRequestContext();
    const resolvedIp = input.ipAddress ?? context?.ipAddress;
    const resolvedUserAgent = normalizeUserAgent(input.userAgent ?? context?.userAgent);
    return client.auditLog.create({
      data: {
        actorUserId: input.actorUserId ?? null,
        action: input.action,
        businessType: input.businessType ?? null,
        businessId: input.businessId ?? null,
        ...(resolvedIp ? { ipAddress: resolvedIp } : {}),
        ...(resolvedUserAgent ? { userAgent: resolvedUserAgent } : {}),
        metadata: input.metadata
      }
    });
  }

  async listRecent(rawLimit?: string | number, query?: AuditLogListQuery) {
    if (!this.prisma) {
      throw new Error("Prisma service is required to list audit logs");
    }
    const hasPagination =
      query !== undefined &&
      (this.hasPositiveParam(query.page) || this.hasPositiveParam(query.pageSize));
    const page = hasPagination ? this.parsePage(query?.page) : 1;
    const pageSize = hasPagination
      ? this.limit(query?.pageSize ?? rawLimit ?? 20)
      : this.limit(rawLimit ?? query?.limit);
    const skip = hasPagination ? (page - 1) * pageSize : 0;

    const category = normalizeAuditActionCategory(query?.actionCategory);
    const projectFilter = query?.projectId?.trim() || "";
    const resolvedProject = projectFilter ? await this.resolveProject(projectFilter) : null;

    const scopeWhere = await this.buildCommonFilterWhere({
      projectFilter,
      resolvedProject,
      actor: query?.actor,
      action: query?.action,
      businessType: query?.businessType,
      dateFrom: query?.dateFrom,
      dateTo: query?.dateTo,
      keyword: query?.keyword
    });
    const listWhere = mergeWhere(scopeWhere, this.categoryWhere(category));
    const sort = this.parseRecentSort(query?.sortBy, query?.sortOrder);
    const canCount = typeof this.prisma.auditLog.count === "function";

    let precomputedTotal: number | undefined;
    let useDerivedSort = false;
    if (sort?.key === "actor") {
      if (canCount) {
        precomputedTotal = await this.prisma.auditLog.count(listWhere ? { where: listWhere } : undefined);
        useDerivedSort = precomputedTotal <= SERVER_DERIVED_SORT_MAX_ROWS;
      } else {
        useDerivedSort = true;
      }
    }

    const findArgs: Prisma.AuditLogFindManyArgs = useDerivedSort
      ? {
          take: SERVER_DERIVED_SORT_MAX_ROWS,
          orderBy: { createdAt: "desc" },
          ...(listWhere ? { where: listWhere } : {})
        }
      : {
          take: pageSize,
          orderBy: this.buildPrismaOrderBy(sort),
          ...(skip > 0 ? { skip } : {}),
          ...(listWhere ? { where: listWhere } : {})
        };
    const logs = await this.prisma.auditLog.findMany(findArgs);

    const actorIds = [...new Set(logs.map((log) => log.actorUserId).filter(Boolean))] as string[];
    const users = actorIds.length
      ? await this.prisma.user.findMany({ where: { id: { in: actorIds } } })
      : [];
    const userById = new Map(users.map((user) => [user.id, user]));
    const mappedRows = logs.map((log) => {
      const actor = log.actorUserId ? userById.get(log.actorUserId) : null;
      const actorName = actor?.name ?? "系统";
      const actionLabel = resolveAuditActionLabel(log.action);
      const businessTypeLabel = resolveAuditBusinessTypeLabel(log.businessType);
      const businessTarget = this.businessTarget(log);
      const ipAddress = log.ipAddress ?? "-";
      const deviceLabel = formatUserAgentLabel(log.userAgent);
      const metadata = jsonObject(log.metadata);
      const summary = formatAuditPlainChineseSummary({
        actor: actorName,
        action: log.action,
        actionLabel,
        businessTypeLabel,
        businessTarget,
        ipAddress,
        deviceLabel,
        metadata
      });
      const targetPath = this.resolveAuditTargetPath(log, metadata, businessTarget);
      return {
        id: log.id,
        occurredAt: log.createdAt.toISOString(),
        actor: actorName,
        action: actionLabel,
        actionTone: this.actionTone(log.action),
        businessType: businessTypeLabel,
        businessTypeKey: log.businessType ?? undefined,
        businessId: log.businessId ?? undefined,
        businessTarget,
        targetPath,
        ipAddress,
        deviceLabel,
        resultRisk: this.resultRisk(log.action),
        riskTone: this.riskTone(log.action),
        summary,
        trace: this.trace(log)
      };
    });
    const rows = useDerivedSort && sort
      ? this.sortDerivedAuditRows(mappedRows, sort.key, sort.direction).slice(skip, skip + pageSize)
      : mappedRows;

    if (canCount) {
      const totalPromise =
        precomputedTotal !== undefined
          ? Promise.resolve(precomputedTotal)
          : this.prisma.auditLog.count(listWhere ? { where: listWhere } : undefined);
      const scopeTotalPromise =
        listWhere === scopeWhere
          ? totalPromise
          : this.prisma.auditLog.count(scopeWhere ? { where: scopeWhere } : undefined);
      const [total, scopeTotal, login, approval, file, security] = await Promise.all([
        totalPromise,
        scopeTotalPromise,
        this.prisma.auditLog.count({ where: mergeWhere(scopeWhere, this.categoryWhere("login")) }),
        this.prisma.auditLog.count({ where: mergeWhere(scopeWhere, this.categoryWhere("approval")) }),
        this.prisma.auditLog.count({ where: mergeWhere(scopeWhere, this.categoryWhere("file")) }),
        this.prisma.auditLog.count({ where: mergeWhere(scopeWhere, this.categoryWhere("security")) })
      ]);
      return {
        rows,
        total,
        page,
        pageSize,
        summary: {
          total: scopeTotal,
          login,
          approval,
          file,
          security
        },
        ...(resolvedProject ? { project: resolvedProject } : {})
      };
    }

    return {
      rows,
      total: mappedRows.length,
      page,
      pageSize,
      summary: {
        total: mappedRows.length,
        login: logs.filter((log) => matchesAuditActionCategory(log.action, "login")).length,
        approval: logs.filter((log) => matchesAuditActionCategory(log.action, "approval")).length,
        file: logs.filter((log) => matchesAuditActionCategory(log.action, "file")).length,
        security: logs.filter((log) => matchesAuditActionCategory(log.action, "security")).length
      },
      ...(resolvedProject ? { project: resolvedProject } : {})
    };
  }

  async listFileDownloads(rawLimit?: string | number, query?: FileDownloadAuditListQuery) {
    if (!this.prisma) {
      throw new Error("Prisma service is required to list file download audit logs");
    }
    const hasPagination =
      query !== undefined &&
      (this.hasPositiveParam(query.page) || this.hasPositiveParam(query.pageSize));
    const page = hasPagination ? this.parsePage(query?.page) : 1;
    const pageSize = hasPagination
      ? this.limit(query?.pageSize ?? rawLimit ?? 20)
      : this.limit(rawLimit ?? query?.limit);
    const skip = hasPagination ? (page - 1) * pageSize : 0;

    const baseFileDownloadWhere: Prisma.AuditLogWhereInput = {
      OR: [
        { action: { in: Object.keys(FILE_DOWNLOAD_AUDIT_ACTION_LABELS) } },
        { action: { endsWith: ".export" } }
      ]
    };

    const projectFilter = query?.projectId?.trim() || "";
    const resolvedProject = projectFilter ? await this.resolveProject(projectFilter) : null;
    const commonWhere = await this.buildCommonFilterWhere({
      projectFilter,
      resolvedProject,
      actor: query?.actor,
      dateFrom: query?.dateFrom,
      dateTo: query?.dateTo,
      keyword: query?.keyword
    });
    const extraFileWhere = this.buildFileDownloadExtraWhere(query?.fileName, query?.downloadReason);
    const where = mergeWhere(baseFileDownloadWhere, commonWhere, extraFileWhere) ?? baseFileDownloadWhere;

    const summaryOnly =
      query?.summaryOnly === true || query?.summaryOnly === "true" || query?.summaryOnly === "1";
    const canCount = typeof this.prisma.auditLog.count === "function";
    if (summaryOnly && canCount) {
      const [total, ticket, downloaded] = await Promise.all([
        this.prisma.auditLog.count({ where }),
        this.prisma.auditLog.count({
          where: mergeWhere(where, { action: { in: [...FILE_DOWNLOAD_TICKET_ACTIONS] } })
        }),
        this.prisma.auditLog.count({
          where: mergeWhere(where, {
            OR: [
              { action: { in: [...FILE_DOWNLOAD_READ_ACTIONS] } },
              { action: { endsWith: ".export" } }
            ]
          })
        })
      ]);
      return {
        rows: [],
        total,
        page: 1,
        pageSize: 0,
        summary: {
          total,
          ticket,
          downloaded,
          missingReason: 0
        },
        ...(resolvedProject ? { project: resolvedProject } : {})
      };
    }

    const sort = this.parseDownloadSort(query?.sortBy, query?.sortOrder);
    let precomputedTotal: number | undefined;
    let useDerivedSort = false;
    if (sort?.key === "actor" || sort?.key === "fileName") {
      if (canCount) {
        precomputedTotal = await this.prisma.auditLog.count({ where });
        useDerivedSort = precomputedTotal <= SERVER_DERIVED_SORT_MAX_ROWS;
      } else {
        useDerivedSort = true;
      }
    }

    const findArgs: Prisma.AuditLogFindManyArgs = useDerivedSort
      ? {
          take: SERVER_DERIVED_SORT_MAX_ROWS,
          orderBy: { createdAt: "desc" },
          where
        }
      : {
          take: pageSize,
          orderBy: this.buildPrismaOrderBy(sort),
          where,
          ...(skip > 0 ? { skip } : {})
        };
    const logs = await this.prisma.auditLog.findMany(findArgs);

    const actorIds = [...new Set(logs.map((log) => log.actorUserId).filter(Boolean))] as string[];
    const fileIds = [
      ...new Set(
        logs.flatMap((log) => {
          const ids: string[] = [];
          if ((log.businessType === "file" || log.businessType === "file_object") && log.businessId) {
            ids.push(log.businessId);
          }
          const metadataFileId = stringFromMetadata(jsonObject(log.metadata), "fileId");
          if (metadataFileId) {
            ids.push(metadataFileId);
          }
          return ids;
        })
      )
    ];
    const [users, files] = await Promise.all([
      actorIds.length ? this.prisma.user.findMany({ where: { id: { in: actorIds } } }) : [],
      fileIds.length
        ? this.prisma.fileObject.findMany({
            where: { id: { in: fileIds } },
            select: { id: true, originalName: true }
          })
        : []
    ]);
    const userById = new Map(users.map((user) => [user.id, user]));
    const fileById = new Map(files.map((file) => [file.id, file]));
    const mappedRows = logs.map((log) => {
      const actor = log.actorUserId ? userById.get(log.actorUserId) : null;
      const actorName = actor?.name ?? "系统";
      const metadata = jsonObject(log.metadata);
      const metadataFileId = stringFromMetadata(metadata, "fileId");
      const file =
        ((log.businessType === "file" || log.businessType === "file_object") && log.businessId
          ? fileById.get(log.businessId)
          : undefined) ??
        (metadataFileId ? fileById.get(metadataFileId) : undefined) ??
        null;
      const isDenied = this.isDeniedFileAction(log.action);
      const isExportOrBundle =
        log.action === "archive.bundle.download" ||
        log.action === "file.download.package" ||
        log.action === "file.package.download" ||
        log.action === "approval.form.batch_download" ||
        log.action.endsWith(".export");
      const isPdfOrAttachmentRead = this.isPdfOrAttachmentReadAction(log.action);
      const downloadReason = isDenied
        ? resolveDeniedFileReasonLabel(stringFromMetadata(metadata, "reasonCode"))
        : stringFromMetadata(metadata, "downloadReason") ||
          (log.action === "file.preview" ||
          log.action === "file.preview.ticket" ||
          log.action === "approval.form.preview"
            ? "在线预览"
            : isExportOrBundle
              ? this.exportOrBundleReason(log.action, metadata)
              : isPdfOrAttachmentRead
                ? this.pdfOrAttachmentReadReason(log.action)
                : "未记录原因");
      const metadataFileName =
        stringFromMetadata(metadata, "originalName") ??
        (!isExportOrBundle ? stringFromMetadata(metadata, "fileName") : undefined);
      const actionLabel = this.fileDownloadActionLabel(log.action);
      const businessTypeLabel = resolveAuditBusinessTypeLabel(log.businessType);
      const ipAddress = log.ipAddress ?? "-";
      const deviceLabel = formatUserAgentLabel(log.userAgent);
      const fileName = isDenied
        ? (file?.originalName ?? "受控文件")
        : file?.originalName ??
          metadataFileName ??
          (isExportOrBundle
            ? this.exportOrBundleDisplayName(log.action, metadata)
            : isPdfOrAttachmentRead
              ? this.pdfOrAttachmentDisplayName(log.action)
              : "受控文件");
      const businessTarget = this.businessTarget(log);
      const summary = formatAuditPlainChineseSummary({
        actor: actorName,
        action: log.action,
        actionLabel,
        businessTypeLabel,
        businessTarget,
        ipAddress,
        deviceLabel,
        metadata
      });
      const targetPath = this.resolveAuditTargetPath(log, metadata, businessTarget);
      return {
        id: log.id,
        occurredAt: log.createdAt.toISOString(),
        actor: actorName,
        action: actionLabel,
        actionKind: this.fileDownloadActionKind(log.action),
        fileName,
        businessType: businessTypeLabel,
        businessTypeKey: log.businessType ?? undefined,
        businessId: log.businessId ?? undefined,
        businessTarget,
        targetPath,
        downloadReason,
        ipAddress,
        deviceLabel,
        summary,
        auditNote: isDenied
          ? "已拦截越权访问，未返回文件链接或对象路径"
          : "已按权限记录，未返回文件链接或访问凭证"
      };
    });
    const rows = useDerivedSort && sort
      ? this.sortDerivedDownloadRows(mappedRows, sort.key, sort.direction).slice(skip, skip + pageSize)
      : mappedRows;

    const missingReason = rows.filter((row) => row.downloadReason === "未记录原因").length;
    if (canCount) {
      const [total, ticket, downloaded] = await Promise.all([
        precomputedTotal !== undefined ? Promise.resolve(precomputedTotal) : this.prisma.auditLog.count({ where }),
        this.prisma.auditLog.count({
          where: mergeWhere(where, { action: { in: [...FILE_DOWNLOAD_TICKET_ACTIONS] } })
        }),
        this.prisma.auditLog.count({
          where: mergeWhere(where, {
            OR: [
              { action: { in: [...FILE_DOWNLOAD_READ_ACTIONS] } },
              { action: { endsWith: ".export" } }
            ]
          })
        })
      ]);
      return {
        rows,
        total,
        page,
        pageSize,
        summary: {
          total,
          ticket,
          downloaded,
          missingReason
        },
        ...(resolvedProject ? { project: resolvedProject } : {})
      };
    }

    return {
      rows,
      total: mappedRows.length,
      page,
      pageSize,
      summary: {
        total: mappedRows.length,
        ticket: logs.filter(
          (log) => log.action === "file.download.ticket" || log.action === "file.preview.ticket"
        ).length,
        downloaded: logs.filter((log) => this.isFileDownloadReadAction(log.action)).length,
        missingReason
      },
      ...(resolvedProject ? { project: resolvedProject } : {})
    };
  }

  private parseSortOrder(raw: string | undefined): AuditSortOrder | undefined {
    const normalized = raw?.trim().toLowerCase();
    if (normalized === "asc" || normalized === "desc") return normalized;
    return undefined;
  }

  private parseRecentSort(
    sortBy?: string,
    sortOrder?: string
  ): { key: AuditRecentSortKey; direction: AuditSortOrder } | null {
    const rawKey = sortBy?.trim();
    const rawOrder = this.parseSortOrder(sortOrder);
    if (!rawKey && !rawOrder) return null;
    const key: AuditRecentSortKey =
      rawKey === "action" || rawKey === "businessType" || rawKey === "actor" || rawKey === "occurredAt"
        ? rawKey
        : "occurredAt";
    return { key, direction: rawOrder ?? "desc" };
  }

  private parseDownloadSort(
    sortBy?: string,
    sortOrder?: string
  ): { key: AuditDownloadSortKey; direction: AuditSortOrder } | null {
    const rawKey = sortBy?.trim();
    const rawOrder = this.parseSortOrder(sortOrder);
    if (!rawKey && !rawOrder) return null;
    const key: AuditDownloadSortKey =
      rawKey === "actor" || rawKey === "action" || rawKey === "fileName" || rawKey === "occurredAt"
        ? rawKey
        : "occurredAt";
    return { key, direction: rawOrder ?? "desc" };
  }

  private buildPrismaOrderBy(
    sort: { key: AuditRecentSortKey | AuditDownloadSortKey; direction: AuditSortOrder } | null
  ): Prisma.AuditLogOrderByWithRelationInput | Prisma.AuditLogOrderByWithRelationInput[] {
    if (!sort) {
      return { createdAt: "desc" };
    }
    switch (sort.key) {
      case "action":
        return [{ action: sort.direction }, { createdAt: "desc" }, { id: "desc" }];
      case "businessType":
        return [{ businessType: sort.direction }, { createdAt: "desc" }, { id: "desc" }];
      case "actor":
        return [{ actorUserId: sort.direction }, { createdAt: "desc" }, { id: "desc" }];
      case "occurredAt":
      default:
        return [{ createdAt: sort.direction }, { id: sort.direction }];
    }
  }

  private sortDerivedAuditRows<T extends { id: string; occurredAt: string; actor: string }>(
    rows: T[],
    key: AuditRecentSortKey,
    direction: AuditSortOrder
  ): T[] {
    const factor = direction === "asc" ? 1 : -1;
    return [...rows].sort((left, right) => {
      const diff =
        key === "actor"
          ? left.actor.localeCompare(right.actor, "zh-Hans-CN", { numeric: true }) * factor
          : 0;
      if (diff !== 0) return diff;
      const timeDiff = Date.parse(right.occurredAt) - Date.parse(left.occurredAt);
      if (Number.isFinite(timeDiff) && timeDiff !== 0) return timeDiff;
      return right.id.localeCompare(left.id);
    });
  }

  private sortDerivedDownloadRows<T extends { id: string; occurredAt: string; actor: string; fileName: string }>(
    rows: T[],
    key: AuditDownloadSortKey,
    direction: AuditSortOrder
  ): T[] {
    const factor = direction === "asc" ? 1 : -1;
    return [...rows].sort((left, right) => {
      const leftVal = key === "fileName" ? left.fileName : left.actor;
      const rightVal = key === "fileName" ? right.fileName : right.actor;
      const diff = leftVal.localeCompare(rightVal, "zh-Hans-CN", { numeric: true }) * factor;
      if (diff !== 0) return diff;
      const timeDiff = Date.parse(right.occurredAt) - Date.parse(left.occurredAt);
      if (Number.isFinite(timeDiff) && timeDiff !== 0) return timeDiff;
      return right.id.localeCompare(left.id);
    });
  }

  private hasPositiveParam(raw: string | number | undefined): boolean {
    if (raw === undefined || raw === null) return false;
    if (typeof raw === "number") return Number.isFinite(raw) && raw > 0;
    return raw.trim().length > 0 && Number.isFinite(Number(raw)) && Number(raw) > 0;
  }

  private parsePage(raw: string | number | undefined): number {
    const parsed = typeof raw === "number" ? raw : Number(raw ?? 1);
    if (!Number.isFinite(parsed)) return 1;
    return Math.max(Math.trunc(parsed), 1);
  }

  private limit(rawLimit?: string | number) {
    const parsed = typeof rawLimit === "number" ? rawLimit : Number(rawLimit ?? 100);
    if (!Number.isFinite(parsed)) return 100;
    return Math.min(Math.max(Math.trunc(parsed), 1), 200);
  }

  private categoryWhere(category: AuditActionCategory): Prisma.AuditLogWhereInput | undefined {
    if (category === "all") return undefined;
    if (category === "login") {
      return { action: { startsWith: "auth." } };
    }
    if (category === "approval") {
      return {
        OR: [
          { action: { contains: ".approval." } },
          { action: { startsWith: "approval." } },
          { action: { startsWith: "delegation." } },
          { action: { endsWith: ".approve" } },
          { action: { endsWith: ".reject" } },
          { action: { endsWith: ".return" } },
          { action: { endsWith: ".withdraw" } },
          { action: { endsWith: ".submit" } },
          { action: { endsWith: ".resubmit" } },
          { action: { endsWith: ".attest" } },
          { action: { endsWith: ".confirm" } }
        ]
      };
    }
    if (category === "file") {
      return {
        OR: AUDIT_FILE_ACTION_TOKENS.map((token) => ({ action: { contains: token } }))
      };
    }
    return {
      OR: AUDIT_SECURITY_ACTION_TOKENS.map((token) => ({ action: { contains: token } }))
    };
  }

  private async resolveProject(projectFilter: string): Promise<ResolvedAuditProject | null> {
    const delegate = (
      this.prisma as unknown as {
        project?: {
          findFirst?: (args: {
            where: Prisma.ProjectWhereInput;
            select: { id: true; code: true; name: true };
          }) => Promise<ResolvedAuditProject | null>;
        };
      }
    )?.project;
    if (typeof delegate?.findFirst !== "function") {
      return null;
    }
    try {
      return await delegate.findFirst({
        where: {
          OR: [
            { id: projectFilter },
            { code: projectFilter },
            { name: projectFilter }
          ]
        },
        select: { id: true, code: true, name: true }
      });
    } catch {
      return null;
    }
  }

  private async buildProjectWhere(
    rawFilter: string,
    resolved: ResolvedAuditProject | null
  ): Promise<Prisma.AuditLogWhereInput | undefined> {
    const value = rawFilter.trim();
    if (!value) return undefined;
    const targetId = resolved?.id ?? value;
    const or: Prisma.AuditLogWhereInput[] = [
      { businessType: "project", businessId: targetId },
      { metadata: { path: ["projectId"], equals: targetId } }
    ];
    if (resolved?.code) {
      or.push({ metadata: { path: ["projectCode"], equals: resolved.code } });
    } else {
      or.push({ metadata: { path: ["projectCode"], equals: value } });
    }
    if (resolved?.name) {
      or.push({ metadata: { path: ["projectName"], equals: resolved.name } });
    } else {
      or.push({ metadata: { path: ["projectName"], equals: value } });
    }

    if (resolved) {
      const db = this.prisma as unknown as {
        contract?: { findMany?: (args: unknown) => Promise<Array<{ id: string }>> };
        settlement?: { findMany?: (args: unknown) => Promise<Array<{ id: string }>> };
        paymentRequest?: { findMany?: (args: unknown) => Promise<Array<{ id: string }>> };
      };
      const [contracts, settlements, payments] = await Promise.all([
        typeof db.contract?.findMany === "function"
          ? db.contract.findMany({ where: { projectId: resolved.id }, select: { id: true }, take: RELATED_PROJECT_ENTITY_LIMIT }).catch(() => [])
          : Promise.resolve([]),
        typeof db.settlement?.findMany === "function"
          ? db.settlement.findMany({ where: { projectId: resolved.id }, select: { id: true }, take: RELATED_PROJECT_ENTITY_LIMIT }).catch(() => [])
          : Promise.resolve([]),
        typeof db.paymentRequest?.findMany === "function"
          ? db.paymentRequest.findMany({ where: { projectId: resolved.id }, select: { id: true }, take: RELATED_PROJECT_ENTITY_LIMIT }).catch(() => [])
          : Promise.resolve([])
      ]);
      const contractIds = contracts.map((row) => row.id);
      const settlementIds = settlements.map((row) => row.id);
      const paymentIds = payments.map((row) => row.id);
      if (contractIds.length) {
        or.push({ businessType: "contract", businessId: { in: contractIds } });
      }
      if (settlementIds.length) {
        or.push({ businessType: "settlement", businessId: { in: settlementIds } });
      }
      if (paymentIds.length) {
        or.push({
          businessType: { in: ["payment", "payment_request"] },
          businessId: { in: paymentIds }
        });
      }
    }

    return { OR: or };
  }

  private async buildCommonFilterWhere(input: {
    projectFilter?: string;
    resolvedProject?: ResolvedAuditProject | null;
    actor?: string;
    action?: string;
    businessType?: string;
    dateFrom?: string;
    dateTo?: string;
    keyword?: string;
  }): Promise<Prisma.AuditLogWhereInput | undefined> {
    const conditions: Array<Prisma.AuditLogWhereInput | undefined> = [];

    if (input.projectFilter?.trim()) {
      conditions.push(await this.buildProjectWhere(input.projectFilter, input.resolvedProject ?? null));
    }

    const actorText = input.actor?.trim();
    if (actorText) {
      if (actorText === "系统") {
        conditions.push({ actorUserId: null });
      } else {
        const userIds = await this.findMatchingUserIds(actorText);
        conditions.push({ actorUserId: { in: userIds } });
      }
    }

    const actionText = input.action?.trim();
    if (actionText) {
      const matchedActionKeys = resolveAuditActionKeysByLabelOrKeyword(actionText, true);
      conditions.push({
        action: { in: matchedActionKeys.length ? matchedActionKeys : [actionText] }
      });
    }

    const businessTypeText = input.businessType?.trim();
    if (businessTypeText) {
      const matchedTypes = resolveAuditBusinessTypeKeysByLabelOrKeyword(businessTypeText, true);
      conditions.push({
        businessType: { in: matchedTypes.length ? matchedTypes : [businessTypeText] }
      });
    }

    const gte = parseBeijingDateBoundary(input.dateFrom, false);
    const lte = parseBeijingDateBoundary(input.dateTo, true);
    if (gte || lte) {
      conditions.push({
        createdAt: {
          ...(gte ? { gte } : {}),
          ...(lte ? { lte } : {})
        }
      });
    }

    const keyword = input.keyword?.trim();
    if (keyword) {
      const matchedActionKeys = resolveAuditActionKeysByLabelOrKeyword(keyword, false);
      const matchedTypeKeys = resolveAuditBusinessTypeKeysByLabelOrKeyword(keyword, false);
      const matchedUserIds = await this.findMatchingUserIds(keyword);
      const or: Prisma.AuditLogWhereInput[] = [
        { action: { contains: keyword, mode: "insensitive" } },
        { businessType: { contains: keyword, mode: "insensitive" } },
        { businessId: { contains: keyword, mode: "insensitive" } },
        { ipAddress: { contains: keyword, mode: "insensitive" } },
        { userAgent: { contains: keyword, mode: "insensitive" } },
        ...KEYWORD_METADATA_PATHS.map((field) => ({
          metadata: { path: [field], string_contains: keyword }
        }))
      ];
      if (matchedActionKeys.length) {
        or.push({ action: { in: matchedActionKeys } });
      }
      if (matchedTypeKeys.length) {
        or.push({ businessType: { in: matchedTypeKeys } });
      }
      if (matchedUserIds.length) {
        or.push({ actorUserId: { in: matchedUserIds } });
      }
      conditions.push({ OR: or });
    }

    return mergeWhere(...conditions);
  }

  private buildFileDownloadExtraWhere(
    fileName?: string,
    downloadReason?: string
  ): Prisma.AuditLogWhereInput | undefined {
    const conditions: Prisma.AuditLogWhereInput[] = [];
    const nameText = fileName?.trim();
    if (nameText) {
      conditions.push({
        OR: [
          { metadata: { path: ["originalName"], string_contains: nameText } },
          { metadata: { path: ["fileName"], string_contains: nameText } }
        ]
      });
    }
    const reasonText = downloadReason?.trim();
    if (reasonText) {
      conditions.push({
        metadata: { path: ["downloadReason"], string_contains: reasonText }
      });
    }
    return mergeWhere(...conditions);
  }

  private async findMatchingUserIds(keyword: string): Promise<string[]> {
    const delegate = this.prisma?.user;
    if (typeof delegate?.findMany !== "function") return [];
    try {
      const users = await delegate.findMany({
        where: { name: { contains: keyword, mode: "insensitive" } },
        select: { id: true },
        take: MATCHED_ACTOR_LIMIT
      });
      return users.map((user) => user.id);
    } catch {
      return [];
    }
  }

  private fileDownloadActionLabel(action: string) {
    const explicit =
      FILE_DOWNLOAD_AUDIT_ACTION_LABELS[action as keyof typeof FILE_DOWNLOAD_AUDIT_ACTION_LABELS];
    if (explicit) return explicit;
    if (action.endsWith(".export")) return "导出业务台账";
    return "敏感文件下载";
  }

  private isDeniedFileAction(action: string): boolean {
    return (FILE_DOWNLOAD_DENIED_ACTIONS as readonly string[]).includes(action);
  }

  private isPdfOrAttachmentReadAction(action: string): boolean {
    return (
      action === "contract.rich_body.pdf.read" ||
      action === "contract.rich_body.counterparty_scan.read" ||
      action === "contract.counterparty_statement.pdf" ||
      action === "contract_takeover.simple.file.read" ||
      action === "contract.simple.file.read" ||
      action === "settlement.attachment_template.download" ||
      action === "settlement.import.template.download" ||
      action === "settlement.import.errors.download" ||
      action === "settlement.import.result.download"
    );
  }

  private isFileDownloadReadAction(action: string): boolean {
    return (FILE_DOWNLOAD_READ_ACTIONS as readonly string[]).includes(action) || action.endsWith(".export");
  }

  private fileDownloadActionKind(action: string): "ticket" | "download" | "other" {
    if (action === "file.download.ticket" || action === "file.preview.ticket") return "ticket";
    if (this.isFileDownloadReadAction(action)) {
      return "download";
    }
    return "other";
  }

  private pdfOrAttachmentDisplayName(action: string): string {
    if (action === "contract.rich_body.pdf.read") return "合同正文 PDF";
    if (action === "contract.rich_body.counterparty_scan.read") return "乙方盖章回传件";
    if (action === "contract.counterparty_statement.pdf") return "工程款对账单 PDF";
    if (action === "contract_takeover.simple.file.read") return "历史合同扫描件";
    if (action === "settlement.attachment_template.download") return "结算附件模板";
    if (action === "settlement.import.template.download") return "本期结算导入模板.xlsx";
    if (action === "settlement.import.errors.download") return "结算导入错误.xlsx";
    if (action === "settlement.import.result.download") return "结算导入结果.xlsx";
    return "合同附件";
  }

  private pdfOrAttachmentReadReason(action: string): string {
    if (action === "contract.rich_body.pdf.read") return "查阅合同正文 PDF";
    if (action === "contract.rich_body.counterparty_scan.read") return "查看乙方盖章回传件";
    if (action === "contract.counterparty_statement.pdf") return "导出工程款对账单 PDF";
    if (action === "contract_takeover.simple.file.read") return "查看历史合同扫描件";
    if (action === "settlement.attachment_template.download") return "下载结算附件模板";
    if (action === "settlement.import.template.download") return "下载结算导入模板";
    if (action === "settlement.import.errors.download") return "下载结算导入错误明细";
    if (action === "settlement.import.result.download") return "下载结算导入结果";
    return "查看合同附件";
  }

  private exportOrBundleDisplayName(action: string, metadata: Record<string, unknown>): string {
    if (action === "archive.bundle.download") {
      const fileCount = numberFromMetadata(metadata, "fileCount");
      return fileCount !== undefined ? `电子档案打包（${fileCount} 份）` : "电子档案打包 (ZIP)";
    }
    if (action === "file.download.package" || action === "file.package.download") {
      const fileCount = numberFromMetadata(metadata, "fileCount");
      return fileCount !== undefined ? `多文件打包（${fileCount} 份）` : "多文件打包 (ZIP)";
    }
    if (action === "approval.form.batch_download") {
      const count = numberFromMetadata(metadata, "count");
      return count !== undefined ? `审批单合并导出（${count} 份）` : "审批单合并导出 (PDF)";
    }
    const label = this.fileDownloadActionLabel(action);
    const exportedRows = exportRowCountFromMetadata(metadata);
    return exportedRows !== undefined ? `${label}（${exportedRows} 行）` : label;
  }

  private exportOrBundleReason(action: string, metadata: Record<string, unknown>): string {
    if (action === "archive.bundle.download" || action === "file.download.package" || action === "file.package.download") {
      const sizeText = formatBytesReadable(numberFromMetadata(metadata, "totalBytes"));
      return sizeText ? `按权限打包下载（约 ${sizeText}）` : "按权限打包下载";
    }
    if (action === "approval.form.batch_download") {
      return "财务装订或批量核对";
    }
    const exportedRows = exportRowCountFromMetadata(metadata);
    return exportedRows !== undefined ? `台账导出（${exportedRows} 行）` : "台账导出";
  }

  private resolveAuditTargetPath(
    log: { action: string; businessType: string | null; businessId: string | null },
    metadata: Record<string, unknown>,
    businessTarget: string
  ): string | null {
    if (DRAFT_DELETION_ACTION_LABELS[log.action]) {
      return null;
    }
    if (!businessTarget || businessTarget === "—" || businessTarget === "相关业务" || businessTarget === "已删除草稿") {
      return null;
    }
    const businessType = typeof log.businessType === "string" ? log.businessType.trim() : "";
    const businessId = typeof log.businessId === "string" ? log.businessId.trim() : "";
    if (!businessType || !businessId) {
      return null;
    }
    switch (businessType) {
      case "contract":
        return `/合同管理/${encodeURIComponent(businessId)}`;
      case "contract_version": {
        const contractId = stringFromMetadata(metadata, "contractId");
        return contractId
          ? `/合同管理/${encodeURIComponent(contractId)}?versionId=${encodeURIComponent(businessId)}`
          : `/合同管理/${encodeURIComponent(businessTarget)}`;
      }
      case "contract_takeover":
        return `/历史合同接管?takeoverId=${encodeURIComponent(businessId)}`;
      case "contract_tax_fact_revision": {
        const takeoverId = stringFromMetadata(metadata, "takeoverId");
        if (takeoverId) {
          const projectId = stringFromMetadata(metadata, "projectId");
          return projectId
            ? `/历史合同接管?takeoverId=${encodeURIComponent(takeoverId)}&projectId=${encodeURIComponent(projectId)}`
            : `/历史合同接管?takeoverId=${encodeURIComponent(takeoverId)}`;
        }
        return "/合同工作台";
      }
      case "settlement":
        return `/结算管理/${encodeURIComponent(businessId)}`;
      case "payment":
      case "payment_request":
        return `/付款管理/${encodeURIComponent(businessId)}`;
      case "expense_claim":
        return `/费用与报销/${encodeURIComponent(businessId)}`;
      case "offline_paid_backfill":
        return `/线下已付补录/${encodeURIComponent(businessId)}`;
      case "spot_procurement":
        return `/零星采购/${encodeURIComponent(businessId)}`;
      case "spot_procurement_payment":
        return `/零星材料付款/${encodeURIComponent(businessId)}`;
      case "general_procurement":
        return `/综合采购申请/${encodeURIComponent(businessId)}`;
      case "temporary_contract_advance":
        return `/待补合同暂付款/${encodeURIComponent(businessId)}`;
      case "project_expense":
      case "project_expense_request": {
        const projectId = stringFromMetadata(metadata, "projectId");
        return projectId
          ? `/项目支出/${encodeURIComponent(projectId)}/${encodeURIComponent(businessId)}`
          : null;
      }
      case "fund_account_balance":
      case "fund_balance_review":
      case "fund_account_balance_registration":
        return `/资金余额复核/${encodeURIComponent(businessId)}`;
      case "fund_principal_return":
      case "principal_return":
        return `/垫资本金归还/${encodeURIComponent(businessId)}`;
      case "fund_account_advance":
      case "registered_fund_advance":
        return `/资金账户/垫资借款/${encodeURIComponent(businessId)}`;
      case "non_operating_income":
        return `/资金账户/营业外收入/${encodeURIComponent(businessId)}`;
      case "company_pool_receipt":
        return `/资金账户/统筹资金入账/${encodeURIComponent(businessId)}`;
      case "contract_legacy_debt_offset":
        return `/合同管理/老项目旧欠抵扣/${encodeURIComponent(businessId)}`;
      case "project_cash_return":
        return `/资金账户/项目现金回流/${encodeURIComponent(businessId)}`;
      case "company_transfer":
      case "company_transfer_event":
        return `/公司互转台账?recordId=${encodeURIComponent(businessId)}`;
      case "fund_movement":
        return `/资金移动工作台?recordId=${encodeURIComponent(businessId)}`;
      case "fund_execution":
      case "fund_execution_case": {
        const caseKey = stringFromMetadata(metadata, "caseKey") ?? businessId;
        return `/资金执行案件?recordId=${encodeURIComponent(caseKey)}`;
      }
      case "clearing":
      case "clearing_case":
        return `/清分工作台?recordId=${encodeURIComponent(businessId)}`;
      case "project_fund_dispute":
        return `/一般争议资金?recordId=${encodeURIComponent(businessId)}`;
      case "project_fund_dispute_entry": {
        const disputeId = stringFromMetadata(metadata, "disputeId");
        return disputeId ? `/一般争议资金?recordId=${encodeURIComponent(disputeId)}` : null;
      }
      case "necessary_expense_reserve":
        return `/必要费用准备?recordId=${encodeURIComponent(businessId)}`;
      case "history_expense":
      case "history_expense_batch":
        return `/历史费用核实入账?recordId=${encodeURIComponent(businessId)}`;
      case "business_party":
        return `/合作单位档案/${encodeURIComponent(businessId)}`;
      case "project":
        return `/项目经营?projectId=${encodeURIComponent(businessId)}`;
      case "operating_projection": {
        const projectId = stringFromMetadata(metadata, "projectId");
        return projectId
          ? `/项目经营?projectId=${encodeURIComponent(projectId)}`
          : "/项目经营";
      }
      default:
        return null;
    }
  }

  private businessTarget(log: { action: string; businessId: string | null; metadata: unknown }) {
    const metadata = jsonObject(log.metadata);
    if (DRAFT_DELETION_ACTION_LABELS[log.action]) {
      return stringFromMetadata(metadata, "code") ?? stringFromMetadata(metadata, "batchNo") ?? "已删除草稿";
    }
    const explicitCode =
      stringFromMetadata(metadata, "businessCode") ??
      stringFromMetadata(metadata, "code") ??
      stringFromMetadata(metadata, "contractCode") ??
      stringFromMetadata(metadata, "settlementCode") ??
      stringFromMetadata(metadata, "paymentCode") ??
      stringFromMetadata(metadata, "claimCode") ??
      stringFromMetadata(metadata, "planCode") ??
      stringFromMetadata(metadata, "caseKey") ??
      stringFromMetadata(metadata, "projectCode") ??
      stringFromMetadata(metadata, "projectName") ??
      stringFromMetadata(metadata, "targetUserName") ??
      stringFromMetadata(metadata, "departmentName");
    if (explicitCode) return explicitCode;
    return log.businessId ? "相关业务" : "—";
  }

  private actionTone(action: string) {
    if (action === "security.mass_download_alert" || this.isDeniedFileAction(action)) return "danger";
    if (action.startsWith("auth.")) return "primary";
    if (matchesAuditActionCategory(action, "approval")) return "success";
    if (/file|archive|pdf|voucher|download|export/.test(action)) return "warning";
    if (/permission|password|delegation|freeze|void|reverse|abandon|denied/.test(action)) return "danger";
    return "default";
  }

  private riskTone(action: string) {
    if (action === "security.mass_download_alert" || this.isDeniedFileAction(action)) return "danger";
    return /reject|withdraw|void|download|export|permission|password|freeze|reverse|abandon|denied/.test(action)
      ? "warning"
      : "success";
  }

  private resultRisk(action: string) {
    if (action === "security.mass_download_alert") return "高风险预警";
    if (this.isDeniedFileAction(action)) return "已拦截";
    return this.riskTone(action) === "warning" ? "需复核" : "已记录";
  }

  private trace(log: { businessType: string | null; businessId: string | null; metadata: unknown }) {
    return log.businessType || log.businessId || log.metadata ? "审计详情已留存" : "—";
  }
}
