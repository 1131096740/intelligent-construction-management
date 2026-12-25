import { Injectable, Optional } from "@nestjs/common";
import { lstatSync, readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { Prisma } from "@prisma/client";
import { chinaDateOnly } from "@jiangkong/shared-domain";
import { approvalDateTime } from "../approval/approval-date";
import { isBackgroundWorkersEnabled } from "../common/background-worker-runtime";
import { PrismaService } from "../database/prisma.service";
import { OPERATIONAL_WRITE_MODULES } from "../operational-write-freeze/operational-write-freeze.registry";
import { OperationalWriteFreezeService } from "../operational-write-freeze/operational-write-freeze.service";

export type HealthIndicatorStatus = "ok" | "warning" | "error" | "neutral";

export interface SystemHealthIndicator {
  key: string;
  label: string;
  status: HealthIndicatorStatus;
  statusLabel: string;
  value: string;
  detail: string;
}

export interface BackupAndDrillReceiptStatus {
  status: "ok" | "warning" | "error" | "unconfigured";
  lastBackupAt: string | null;
  lastBackupStatus: string | null;
  lastBackupSizeBytes: number | null;
  lastRestoreDrillAt: string | null;
  lastRestoreDrillStatus: string | null;
  lastRestoreDrillSummary: string | null;
  certDaysRemaining: number | null;
  diskUsedPercent: number | null;
  summary: string;
}

export interface SystemHealthOverview {
  checkedAt: string;
  overallStatus: "healthy" | "warning" | "critical";
  api: {
    status: "ok";
    uptimeSeconds: number;
    startedAt: string;
    nodeVersion: string;
    memory: {
      rssMb: number;
      heapUsedMb: number;
      heapTotalMb: number;
    };
    backgroundWorkersEnabled: boolean;
  };
  database: {
    status: "ok" | "degraded" | "error";
    latencyMs: number | null;
    appliedMigrationCount: number | null;
    latestMigrationName: string | null;
  };
  outbox: {
    status: "ok" | "warning";
    pendingCount: number;
    failedCount: number;
    overdueCount: number;
  };
  backupAndDrill: BackupAndDrillReceiptStatus;
  security: {
    status: "ok" | "warning";
    windowDays: number;
    massDownloadAlertCount: number;
    failedLoginCount: number;
  };
  writeFreeze: {
    active: boolean;
    modules: readonly string[];
  };
  indicators: SystemHealthIndicator[];
}

const MAX_RECEIPT_FILE_BYTES = 64 * 1024;
const OUTBOX_OVERDUE_THRESHOLD_MS = 60 * 60 * 1000;

function toMb(bytes: number): number {
  return Math.round((bytes / (1024 * 1024)) * 10) / 10;
}

function readSafeJsonObjectFile(filePath: string | undefined): Record<string, unknown> | null {
  const trimmed = filePath?.trim();
  if (!trimmed || !isAbsolute(trimmed)) return null;
  try {
    const stat = lstatSync(trimmed);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_RECEIPT_FILE_BYTES) {
      return null;
    }
    const parsed: unknown = JSON.parse(readFileSync(trimmed, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function optionalSafeString(record: Record<string, unknown> | null, keys: readonly string[]): string | null {
  if (!record) return null;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) {
      return value.trim().slice(0, 240);
    }
  }
  return null;
}

function optionalFiniteNumber(record: Record<string, unknown> | null, keys: readonly string[]): number | null {
  if (!record) return null;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "number" && Number.isFinite(value)) {
      return value;
    }
  }
  return null;
}

function formatSizeReadable(bytes: number | null): string {
  if (bytes === null || bytes < 0) return "";
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${Math.trunc(bytes)} B`;
}

function statusRank(status: HealthIndicatorStatus): number {
  if (status === "error") return 3;
  if (status === "warning") return 2;
  if (status === "ok") return 1;
  return 0;
}

@Injectable()
export class SystemHealthService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly writeFreeze?: OperationalWriteFreezeService
  ) {}

  async getOverview(env: NodeJS.ProcessEnv = process.env): Promise<SystemHealthOverview> {
    const checkedAt = new Date();
    const uptimeSeconds = Math.max(0, Math.floor(process.uptime()));
    const startedAt = new Date(checkedAt.getTime() - uptimeSeconds * 1000).toISOString();
    const mem = process.memoryUsage();
    const rssMb = toMb(mem.rss);
    const heapUsedMb = toMb(mem.heapUsed);
    const heapTotalMb = toMb(mem.heapTotal);
    const backgroundWorkersEnabled = isBackgroundWorkersEnabled(env);

    const database = await this.probeDatabase();
    const outbox = await this.probeOutbox(checkedAt);
    const security = await this.probeSecurity(checkedAt);
    const backupAndDrill = this.readBackupAndDrillReceipts(env);

    const frozenModules: string[] = [];
    if (this.writeFreeze) {
      for (const mod of OPERATIONAL_WRITE_MODULES) {
        try {
          if (this.writeFreeze.isFrozen(mod)) {
            frozenModules.push(mod);
          }
        } catch {
          // Invalid freeze configuration surfaces separately via write guard.
        }
      }
    }
    const freezeActive = frozenModules.length > 0;
    const freezeModules = frozenModules;

    const indicators: SystemHealthIndicator[] = [
      {
        key: "api",
        label: "接口服务进程",
        status: rssMb > 900 ? "warning" : "ok",
        statusLabel: rssMb > 900 ? "内存偏高" : "运行正常",
        value: `已连续运行 ${this.formatUptime(uptimeSeconds)}`,
        detail: `进程内存 ${rssMb} MB（堆已用 ${heapUsedMb} MB），后台任务${backgroundWorkersEnabled ? "已开启" : "已暂停"}`
      },
      {
        key: "database",
        label: "数据库连接与基线",
        status: database.status === "ok" ? "ok" : database.status === "degraded" ? "warning" : "error",
        statusLabel: database.status === "ok" ? "连接正常" : database.status === "degraded" ? "响应偏慢" : "连接异常",
        value: database.latencyMs !== null ? `延迟 ${database.latencyMs} ms` : "暂不可达",
        detail:
          database.appliedMigrationCount !== null
            ? `已应用 ${database.appliedMigrationCount} 项数据结构升级`
            : "未能读取结构升级基线"
      },
      {
        key: "outbox",
        label: "待办短信通知队列",
        status: outbox.status,
        statusLabel:
          outbox.failedCount > 0
            ? "存在失败"
            : outbox.overdueCount > 0
              ? "逾期未发"
              : "队列通畅",
        value:
          outbox.overdueCount > 0
            ? `待发 ${outbox.pendingCount} 条（逾期 ${outbox.overdueCount} 条）/ 失败 ${outbox.failedCount} 条`
            : `待发 ${outbox.pendingCount} 条 / 失败 ${outbox.failedCount} 条`,
        detail:
          outbox.failedCount > 0
            ? "有通知多次发送失败已终止重试，请检查短信通道配置或余额"
            : outbox.overdueCount > 0
              ? "有待办通知已超预定发送时间 1 小时仍未发出，请检查通知派发任务状态"
              : "近期业务通知分发状态正常"
      },
      {
        key: "backup",
        label: "数据备份与还原演练",
        status:
          backupAndDrill.status === "ok"
            ? "ok"
            : backupAndDrill.status === "warning"
              ? "warning"
              : backupAndDrill.status === "error"
                ? "error"
                : "neutral",
        statusLabel:
          backupAndDrill.status === "ok"
            ? "校验通过"
            : backupAndDrill.status === "warning"
              ? "需关注"
              : backupAndDrill.status === "error"
                ? "演练异常"
                : "待接入回执",
        value: backupAndDrill.lastRestoreDrillAt
          ? `最近演练 ${formatReceiptBeijingDate(backupAndDrill.lastRestoreDrillAt)}`
          : backupAndDrill.lastBackupAt
            ? `最近备份 ${formatReceiptBeijingDate(backupAndDrill.lastBackupAt)}`
            : "暂未读取到本机回执",
        detail: backupAndDrill.summary
      },
      {
        key: "security",
        label: "近 7 天防泄密与登录安全",
        status: security.massDownloadAlertCount > 0 ? "warning" : "ok",
        statusLabel: security.massDownloadAlertCount > 0 ? "存在告警" : "暂无异常",
        value: `高频下载告警 ${security.massDownloadAlertCount} 次`,
        detail: `近 7 天记录登录失败 ${security.failedLoginCount} 次`
      }
    ];

    if (backupAndDrill.diskUsedPercent !== null) {
      const diskStatus: HealthIndicatorStatus =
        backupAndDrill.diskUsedPercent >= 85
          ? "error"
          : backupAndDrill.diskUsedPercent >= 70
            ? "warning"
            : "ok";
      indicators.push({
        key: "disk",
        label: "服务器磁盘容量",
        status: diskStatus,
        statusLabel: diskStatus === "error" ? "容量告急" : diskStatus === "warning" ? "建议清理" : "空间充足",
        value: `已使用 ${backupAndDrill.diskUsedPercent}%`,
        detail:
          backupAndDrill.certDaysRemaining !== null
            ? `HTTPS 证书剩余 ${backupAndDrill.certDaysRemaining} 天`
            : "定期发布清理脚本会自动保留最近备份快照"
      });
    }

    const dailyReconciliationIndicator = this.readDailyReconciliationIndicator(env, checkedAt);
    if (dailyReconciliationIndicator) {
      indicators.push(dailyReconciliationIndicator);
    }

    const worstRank = indicators.reduce((max, item) => Math.max(max, statusRank(item.status)), 1);
    const overallStatus = worstRank >= 3 ? "critical" : worstRank === 2 ? "warning" : "healthy";

    return {
      checkedAt: checkedAt.toISOString(),
      overallStatus,
      api: {
        status: "ok",
        uptimeSeconds,
        startedAt,
        nodeVersion: process.version,
        memory: { rssMb, heapUsedMb, heapTotalMb },
        backgroundWorkersEnabled
      },
      database,
      outbox,
      backupAndDrill,
      security,
      writeFreeze: {
        active: freezeActive,
        modules: freezeModules
      },
      indicators
    };
  }

  private async probeDatabase(): Promise<SystemHealthOverview["database"]> {
    const start = Date.now();
    try {
      await this.prisma.$queryRaw(Prisma.sql`SELECT 1 AS "ready"`);
      const latencyMs = Math.max(0, Date.now() - start);

      let appliedMigrationCount: number | null = null;
      let latestMigrationName: string | null = null;
      try {
        const rows = await this.prisma.$queryRaw<
          Array<{ appliedCount: number | bigint; latestMigration: string | null }>
        >(Prisma.sql`
          SELECT
            COUNT(*)::int AS "appliedCount",
            MAX("migration_name") AS "latestMigration"
          FROM "_prisma_migrations"
          WHERE "finished_at" IS NOT NULL AND "rolled_back_at" IS NULL
        `);
        if (Array.isArray(rows) && rows[0]) {
          appliedMigrationCount = Number(rows[0].appliedCount ?? 0);
          latestMigrationName = rows[0].latestMigration ?? null;
        }
      } catch {
        // Optional metadata table may be unavailable in restricted test mocks.
      }

      return {
        status: latencyMs > 500 ? "degraded" : "ok",
        latencyMs,
        appliedMigrationCount,
        latestMigrationName
      };
    } catch {
      return {
        status: "error",
        latencyMs: null,
        appliedMigrationCount: null,
        latestMigrationName: null
      };
    }
  }

  private async probeOutbox(now: Date): Promise<SystemHealthOverview["outbox"]> {
    try {
      const outboxClient = this.prisma.dutyNotificationOutbox;
      if (!outboxClient || typeof outboxClient.count !== "function") {
        return { status: "ok", pendingCount: 0, failedCount: 0, overdueCount: 0 };
      }
      const overdueBefore = new Date(now.getTime() - OUTBOX_OVERDUE_THRESHOLD_MS);
      const [pendingRaw, failedRaw, overdueRaw] = await Promise.all([
        outboxClient.count({ where: { status: "pending" } }),
        outboxClient.count({ where: { status: "dead" } }),
        outboxClient.count({
          where: {
            status: "pending",
            nextAttemptAt: { lt: overdueBefore }
          }
        })
      ]);
      const pendingCount = Number(pendingRaw ?? 0);
      const failedCount = Number(failedRaw ?? 0);
      const overdueCount = Number(overdueRaw ?? 0);
      return {
        status: failedCount > 0 || overdueCount > 0 ? "warning" : "ok",
        pendingCount,
        failedCount,
        overdueCount
      };
    } catch {
      return { status: "ok", pendingCount: 0, failedCount: 0, overdueCount: 0 };
    }
  }

  private async probeSecurity(now: Date): Promise<SystemHealthOverview["security"]> {
    const windowDays = 7;
    const since = new Date(now.getTime() - windowDays * 24 * 60 * 60 * 1000);
    try {
      if (!this.prisma.auditLog || typeof this.prisma.auditLog.count !== "function") {
        return { status: "ok", windowDays, massDownloadAlertCount: 0, failedLoginCount: 0 };
      }
      const [massDownloadAlertCount, failedLoginCount] = await Promise.all([
        this.prisma.auditLog.count({
          where: { action: "security.mass_download_alert", createdAt: { gte: since } }
        }),
        this.prisma.auditLog.count({
          where: { action: "auth.login.failed", createdAt: { gte: since } }
        })
      ]);
      return {
        status: massDownloadAlertCount > 0 ? "warning" : "ok",
        windowDays,
        massDownloadAlertCount,
        failedLoginCount
      };
    } catch {
      return { status: "ok", windowDays, massDownloadAlertCount: 0, failedLoginCount: 0 };
    }
  }

  private readBackupAndDrillReceipts(env: NodeJS.ProcessEnv): BackupAndDrillReceiptStatus {
    const backupJson = readSafeJsonObjectFile(env.SYSTEM_HEALTH_BACKUP_STATUS_FILE);
    const drillJson = readSafeJsonObjectFile(env.SYSTEM_HEALTH_RESTORE_DRILL_RECEIPT_FILE);

    if (!backupJson && !drillJson) {
      return {
        status: "unconfigured",
        lastBackupAt: null,
        lastBackupStatus: null,
        lastBackupSizeBytes: null,
        lastRestoreDrillAt: null,
        lastRestoreDrillStatus: null,
        lastRestoreDrillSummary: null,
        certDaysRemaining: null,
        diskUsedPercent: null,
        summary: "尚未配置本机备份与演练回执文件，开启定时备份或月度演练后自动展示"
      };
    }

    const lastBackupAt = optionalSafeString(backupJson, ["lastBackupAt", "backupAt", "executedAt"]);
    const lastBackupStatus = optionalSafeString(backupJson, ["lastBackupStatus", "backupStatus", "status"]);
    const lastBackupSizeBytes = optionalFiniteNumber(backupJson, ["lastBackupSizeBytes", "backupSizeBytes", "sizeBytes"]);
    const lastRestoreDrillAt =
      optionalSafeString(drillJson, ["executedAt", "lastRestoreDrillAt"]) ??
      optionalSafeString(backupJson, ["lastRestoreDrillAt"]);
    const lastRestoreDrillStatus =
      optionalSafeString(drillJson, ["status", "lastRestoreDrillStatus"]) ??
      optionalSafeString(backupJson, ["lastRestoreDrillStatus"]);
    const lastRestoreDrillSummary =
      optionalSafeString(drillJson, ["summary", "lastRestoreDrillSummary"]) ??
      optionalSafeString(backupJson, ["lastRestoreDrillSummary"]);
    const certDaysRemaining = optionalFiniteNumber(backupJson, ["certDaysRemaining"]);
    const diskUsedPercent = optionalFiniteNumber(backupJson, ["diskUsedPercent"]);

    const statuses = [lastBackupStatus, lastRestoreDrillStatus]
      .filter((value): value is string => Boolean(value))
      .map((value) => value.toLowerCase());
    const hasError = statuses.some((value) => ["failed", "error", "critical"].includes(value));
    const hasWarning =
      statuses.some((value) => ["warning", "degraded", "dry_run"].includes(value)) ||
      (certDaysRemaining !== null && certDaysRemaining < 15);
    const status = hasError ? "error" : hasWarning ? "warning" : "ok";

    const parts: string[] = [];
    if (lastBackupStatus) {
      const sizeText = formatSizeReadable(lastBackupSizeBytes);
      parts.push(`备份状态：${formatBackupOrDrillStatusLabel(lastBackupStatus)}${sizeText ? `（${sizeText}）` : ""}`);
    }
    if (lastRestoreDrillSummary) {
      parts.push(lastRestoreDrillSummary);
    } else if (lastRestoreDrillStatus) {
      parts.push(`月度还原演练：${formatBackupOrDrillStatusLabel(lastRestoreDrillStatus)}`);
    }

    return {
      status,
      lastBackupAt,
      lastBackupStatus,
      lastBackupSizeBytes,
      lastRestoreDrillAt,
      lastRestoreDrillStatus,
      lastRestoreDrillSummary,
      certDaysRemaining,
      diskUsedPercent,
      summary: parts.join("；") || "已读取本机备份与演练回执"
    };
  }

  private readDailyReconciliationIndicator(
    env: NodeJS.ProcessEnv,
    now: Date
  ): SystemHealthIndicator | null {
    const receipt = readSafeJsonObjectFile(env.SYSTEM_HEALTH_RECONCILIATION_RECEIPT_FILE);
    if (!receipt) return null;

    const executedAt = optionalSafeString(receipt, ["executedAt", "checkedAt"]);
    const rawOverall = (optionalSafeString(receipt, ["overallStatus", "status"]) ?? "").toLowerCase();
    const rawRuntimeHealth = (optionalSafeString(receipt, ["runtimeHealthStatus"]) ?? "").toLowerCase();
    const rawSummary = optionalSafeString(receipt, ["summary"]);

    const totalsObj =
      receipt.totals && typeof receipt.totals === "object" && !Array.isArray(receipt.totals)
        ? (receipt.totals as Record<string, unknown>)
        : receipt;
    const projectsScanned = optionalFiniteNumber(totalsObj, ["projectsScanned"]) ?? 0;
    const projectsConsistent = optionalFiniteNumber(totalsObj, ["projectsConsistent"]) ?? 0;
    const totalDifferenceCount = optionalFiniteNumber(totalsObj, ["totalDifferenceCount"]) ?? 0;
    const projectsWithErrors = optionalFiniteNumber(totalsObj, ["projectsWithErrors"]) ?? 0;
    const totalFacts = optionalFiniteNumber(totalsObj, ["totalFacts"]) ?? 0;
    const criticalSqlViolations = optionalFiniteNumber(totalsObj, ["criticalSqlViolations"]) ?? 0;
    const warningSqlViolations = optionalFiniteNumber(totalsObj, ["warningSqlViolations"]) ?? 0;

    const executedMs = executedAt ? Date.parse(executedAt) : Number.NaN;
    const stale =
      Number.isFinite(executedMs) && now.getTime() - executedMs > 36 * 60 * 60 * 1000;

    const isError =
      rawOverall === "critical" ||
      rawOverall === "failed" ||
      rawOverall === "error" ||
      rawRuntimeHealth === "failed" ||
      totalDifferenceCount > 0 ||
      projectsWithErrors > 0 ||
      criticalSqlViolations > 0;
    const isWarning = !isError && (rawOverall === "warning" || warningSqlViolations > 0 || stale);

    const status: HealthIndicatorStatus = isError ? "error" : isWarning ? "warning" : "ok";
    const statusLabel = isError
      ? "发现差异"
      : stale
        ? "回执过期"
        : isWarning
          ? "需关注"
          : "0 差异";

    const value = isError
      ? totalDifferenceCount > 0
        ? `发现 ${totalDifferenceCount} 处对账差异`
        : projectsWithErrors > 0
          ? `${projectsWithErrors} 个项目核账异常`
          : "红线或健康巡检异常"
      : `${projectsConsistent}/${projectsScanned} 项目 0 差异`;

    const timeNote = executedAt ? `最近巡检：${formatReceiptBeijingMinute(executedAt)}` : "";
    const detailParts: string[] = [];
    if (stale) detailParts.push("超过 36 小时未更新回执，请检查每日定时任务");
    if (rawSummary) {
      detailParts.push(rawSummary);
    } else if (!isError) {
      detailParts.push(`累计核验 ${totalFacts} 条经营事实，账实完全一致`);
    }
    if (timeNote) detailParts.push(timeNote);

    return {
      key: "daily_reconciliation",
      label: "每日只读对账巡检",
      status,
      statusLabel,
      value,
      detail: detailParts.join("；")
    };
  }

  private formatUptime(seconds: number): string {
    const days = Math.floor(seconds / 86400);
    const hours = Math.floor((seconds % 86400) / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    if (days > 0) return `${days} 天 ${hours} 小时`;
    if (hours > 0) return `${hours} 小时 ${minutes} 分钟`;
    return `${Math.max(1, minutes)} 分钟`;
  }
}

function formatReceiptBeijingDate(value: string): string {
  try {
    return chinaDateOnly(value);
  } catch {
    return value.slice(0, 10);
  }
}

function formatReceiptBeijingMinute(value: string): string {
  const parsed = new Date(value);
  if (Number.isFinite(parsed.getTime())) {
    return `${approvalDateTime(parsed).slice(0, 16)} 北京时间`;
  }
  return value.slice(0, 16).replace("T", " ");
}

function formatBackupOrDrillStatusLabel(raw: string): string {
  const normalized = raw.trim().toLowerCase();
  const labels: Record<string, string> = {
    ok: "正常通过",
    success: "正常通过",
    succeeded: "正常通过",
    passed: "演练通过",
    healthy: "状态正常",
    warning: "需关注",
    degraded: "需关注",
    dry_run: "预演模式",
    failed: "异常失败",
    error: "异常失败",
    critical: "严重异常",
    pending: "待执行",
    running: "执行中",
    skipped: "已跳过"
  };
  if (labels[normalized]) return labels[normalized];
  return /[\u4e00-\u9fff]/u.test(raw) ? raw.trim() : "状态待核对";
}
