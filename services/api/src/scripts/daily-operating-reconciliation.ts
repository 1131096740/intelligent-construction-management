import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { Prisma } from "@prisma/client";

import { DatabaseModule } from "../database/database.module";
import { PrismaService } from "../database/prisma.service";
import { createOperatingSourceRegistry } from "../operating-ledger/operating-ledger.module";
import { OperatingLedgerService } from "../operating-ledger/operating-ledger.service";
import { OperatingSourceAdapterRegistry } from "../operating-ledger/operating-source-adapter";
import {
  type OperatingConsistencyDifference,
  type OperatingConsistencyReport,
  OperatingSourceReplayService
} from "../operating-ledger/operating-source-replay.service";

const FINANCE_POSITION_PRIORITY = [
  "finance_director",
  "finance_accountant",
  "finance_staff"
] as const;

const MAX_DIFFERENCES_PER_PROJECT = 20;
const MAX_SQL_SAMPLES = 5;

export interface GlobalSqlInvariantDefinition {
  readonly key: string;
  readonly title: string;
  readonly severity: "critical" | "warning";
  readonly sql: string;
}

export const GLOBAL_READONLY_SQL_INVARIANTS: readonly GlobalSqlInvariantDefinition[] =
  Object.freeze([
    {
      key: "overpaid_settlements",
      title: "结算已付金额超过应付上限",
      severity: "critical",
      sql: `SELECT "code" AS "ref"
            FROM "Settlement"
            WHERE "paidAmountCents" > "payableAmountCents"
            ORDER BY "updatedAt" DESC
            LIMIT 20;`
    },
    {
      key: "overpaid_payment_requests",
      title: "付款申请实付金额超过批准上限",
      severity: "critical",
      sql: `SELECT "code" AS "ref"
            FROM "PaymentRequest"
            WHERE "status" IN ('approved_pending_payment', 'partially_paid', 'paid')
              AND "paidAmountCents" > COALESCE("approvedAmountCents", "requestedAmountCents")
            ORDER BY "updatedAt" DESC
            LIMIT 20;`
    },
    {
      key: "settlement_on_non_effective_contract",
      title: "已生效结算关联非生效合同版本",
      severity: "critical",
      sql: `SELECT s."code" AS "ref"
            FROM "Settlement" s
            JOIN "ContractVersion" cv ON cv."id" = s."contractVersionId"
            WHERE s."status" IN ('effective', 'partially_paid', 'paid')
              AND cv."status" NOT IN ('effective', 'superseded')
            ORDER BY s."updatedAt" DESC
            LIMIT 20;`
    },
    {
      key: "orphaned_active_files",
      title: "有效文件对象缺少存储键或大小为零",
      severity: "warning",
      sql: `SELECT "id" AS "ref"
            FROM "FileObject"
            WHERE "storageStatus" = 'active'
              AND ("objectKey" IS NULL OR btrim("objectKey") = '' OR "sizeBytes" <= 0)
            ORDER BY "createdAt" DESC
            LIMIT 20;`
    },
    {
      key: "outbox_dead_letters",
      title: "待办通知队列存在发送失败或超预定时间 1 小时积压",
      severity: "warning",
      sql: `SELECT "id" AS "ref"
            FROM "DutyNotificationOutbox"
            WHERE "status" = 'dead'
               OR ("status" = 'pending' AND "nextAttemptAt" < NOW() - INTERVAL '1 hour')
            ORDER BY CASE WHEN "status" = 'dead' THEN 0 ELSE 1 END ASC, "nextAttemptAt" ASC, "id" ASC
            LIMIT 20;`
    }
  ]);

export type DailyProjectReconciliationStatus =
  | "consistent"
  | "diff_detected"
  | "missing_finance_actor"
  | "error";

export interface DailyProjectReconciliationItem {
  projectId: string;
  projectCode: string;
  projectName: string;
  operatingLedgerEffectiveDate: string;
  status: DailyProjectReconciliationStatus;
  actorUserId: string | null;
  expectedFacts: number | null;
  actualFacts: number | null;
  expectedImpacts: number | null;
  actualImpacts: number | null;
  differenceCount: number;
  differences: OperatingConsistencyDifference[];
  differencesTruncated: boolean;
  errorMessage: string | null;
  durationMs: number;
}

export interface GlobalSqlInvariantResult {
  key: string;
  title: string;
  severity: "critical" | "warning";
  count: number;
  status: "ok" | "warning" | "critical";
  sampleRefs: string[];
}

export interface DailyOperatingReconciliationReport {
  schemaVersion: 1;
  mode: "readonly";
  executedAt: string;
  durationMs: number;
  projectCodeFilter: string | null;
  overallStatus: "healthy" | "warning" | "critical";
  summary: string;
  totals: {
    projectsScanned: number;
    projectsConsistent: number;
    projectsWithDifferences: number;
    projectsWithErrors: number;
    totalFacts: number;
    totalImpacts: number;
    totalDifferenceCount: number;
    criticalSqlViolations: number;
    warningSqlViolations: number;
  };
  projects: DailyProjectReconciliationItem[];
  globalSqlChecks: GlobalSqlInvariantResult[];
}

export interface DailyReconciliationCliArgs {
  projectCode?: string;
  actorUserId?: string;
  receiptFile?: string;
  skipSqlChecks: boolean;
  jsonOnly: boolean;
  help: boolean;
}

export interface DailyReconciliationServices {
  replayService: Pick<OperatingSourceReplayService, "compareProject">;
}

export interface DailyReconciliationOptions {
  projectCode?: string;
  actorUserId?: string;
  skipSqlChecks?: boolean;
  now?: () => Date;
}

export function assertReadOnlySqlOnly(sql: string): void {
  const normalized = String(sql ?? "").trim().replace(/\s+/gu, " ");
  if (!/^SELECT\b/iu.test(normalized)) {
    throw new Error("每日对账只读 SQL 必须以 SELECT 开头");
  }
  const withoutLiterals = normalized.replace(/'(?:''|[^'])*'/gu, "''");
  if (
    /\b(?:INSERT|UPDATE|DELETE|DROP|ALTER|TRUNCATE|GRANT|REVOKE|CREATE|COPY)\b/iu.test(
      withoutLiterals
    )
  ) {
    throw new Error("每日对账只读 SQL 禁止包含任何写入或结构变更关键字");
  }
}

function optionalText(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function formatDateIsoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

async function resolveProjectFinanceActor(
  prisma: PrismaService,
  projectId: string,
  explicitActorUserId?: string
): Promise<string | null> {
  const explicit = optionalText(explicitActorUserId);
  if (explicit) {
    return explicit;
  }

  const [members, projectPositions] = await Promise.all([
    typeof prisma.projectMember?.findMany === "function"
      ? prisma.projectMember.findMany({
          where: {
            projectId,
            positionKey: { in: [...FINANCE_POSITION_PRIORITY] }
          },
          select: { userId: true, positionKey: true }
        })
      : Promise.resolve([]),
    typeof prisma.userPosition?.findMany === "function" &&
    typeof prisma.position?.findMany === "function"
      ? (async () => {
          const positions = await prisma.position.findMany({
            where: { key: { in: [...FINANCE_POSITION_PRIORITY] } },
            select: { id: true, key: true }
          });
          if (!positions.length) return [];
          const keyById = new Map(positions.map((pos) => [pos.id, pos.key]));
          const rows = await prisma.userPosition.findMany({
            where: {
              projectId,
              positionId: { in: positions.map((pos) => pos.id) }
            },
            select: { userId: true, positionId: true }
          });
          return rows
            .map((row) => ({
              userId: row.userId,
              positionKey: keyById.get(row.positionId) ?? ""
            }))
            .filter((row) => row.positionKey.length > 0);
        })()
      : Promise.resolve([])
  ]);

  const candidates = [...members, ...projectPositions];
  if (candidates.length === 0) {
    return null;
  }

  const uniqueUserIds = [...new Set(candidates.map((candidate) => candidate.userId))];
  const activeUsers =
    typeof prisma.user?.findMany === "function"
      ? await prisma.user.findMany({
          where: { id: { in: uniqueUserIds }, isActive: true },
          select: { id: true }
        })
      : uniqueUserIds.map((id) => ({ id }));
  const activeSet = new Set(activeUsers.map((user) => user.id));

  for (const preferredRole of FINANCE_POSITION_PRIORITY) {
    const matched = candidates
      .filter(
        (candidate) =>
          candidate.positionKey === preferredRole && activeSet.has(candidate.userId)
      )
      .sort((left, right) => left.userId.localeCompare(right.userId))[0];
    if (matched) {
      return matched.userId;
    }
  }
  return null;
}

async function runGlobalReadOnlySqlChecks(
  prisma: PrismaService
): Promise<GlobalSqlInvariantResult[]> {
  for (const def of GLOBAL_READONLY_SQL_INVARIANTS) {
    assertReadOnlySqlOnly(def.sql);
  }

  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw(Prisma.sql`SET TRANSACTION READ ONLY`);
      const results: GlobalSqlInvariantResult[] = [];
      for (const def of GLOBAL_READONLY_SQL_INVARIANTS) {
        const rows = await tx.$queryRawUnsafe<Array<{ ref?: unknown }>>(def.sql);
        const safeRows = Array.isArray(rows) ? rows : [];
        const sampleRefs = safeRows
          .map((row) => (typeof row?.ref === "string" ? row.ref.trim() : ""))
          .filter((value) => value.length > 0)
          .slice(0, MAX_SQL_SAMPLES);
        results.push({
          key: def.key,
          title: def.title,
          severity: def.severity,
          count: safeRows.length,
          status: safeRows.length === 0 ? "ok" : def.severity,
          sampleRefs
        });
      }
      return results;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead }
  );
}

function summarizeReport(
  overallStatus: DailyOperatingReconciliationReport["overallStatus"],
  totals: DailyOperatingReconciliationReport["totals"],
  projects: readonly DailyProjectReconciliationItem[],
  globalSqlChecks: readonly GlobalSqlInvariantResult[]
): string {
  if (overallStatus === "healthy") {
    return `每日只读对账通过：${totals.projectsConsistent}/${totals.projectsScanned} 个启用经营账项目全部 0 差异（共核验 ${totals.totalFacts} 条经营事实），5 项全局资金红线 0 异常`;
  }

  const parts: string[] = [];
  if (totals.projectsWithDifferences > 0) {
    const diffCodes = projects
      .filter((item) => item.status === "diff_detected")
      .map((item) => `${item.projectCode}(${item.differenceCount}处)`)
      .join("、");
    parts.push(
      `发现 ${totals.projectsWithDifferences} 个项目存在经营账差异（共 ${totals.totalDifferenceCount} 处：${diffCodes}）`
    );
  }
  if (totals.projectsWithErrors > 0) {
    const errCodes = projects
      .filter((item) => item.status === "error" || item.status === "missing_finance_actor")
      .map((item) => item.projectCode)
      .join("、");
    parts.push(`${totals.projectsWithErrors} 个项目核账未能完成（${errCodes}）`);
  }
  const triggeredSql = globalSqlChecks.filter((check) => check.count > 0);
  if (triggeredSql.length > 0) {
    parts.push(
      `全局只读红线触发：${triggeredSql.map((check) => `${check.title}(${check.count}条)`).join("、")}`
    );
  }
  return parts.join("；");
}

export async function runDailyOperatingReconciliation(
  prisma: PrismaService,
  services: DailyReconciliationServices,
  options: DailyReconciliationOptions = {}
): Promise<DailyOperatingReconciliationReport> {
  const nowFn = options.now ?? (() => new Date());
  const startedAt = nowFn();
  const startedMs = startedAt.getTime();
  const projectCodeFilter = optionalText(options.projectCode);

  const projects = await prisma.project.findMany({
    where: {
      isActive: true,
      operatingLedgerEffectiveDate: { not: null },
      ...(projectCodeFilter ? { code: projectCodeFilter } : {})
    },
    select: {
      id: true,
      code: true,
      name: true,
      operatingLedgerEffectiveDate: true
    },
    orderBy: [{ code: "asc" }]
  });

  if (projectCodeFilter && projects.length === 0) {
    throw new Error(`未找到已启用经营账的活跃项目：${projectCodeFilter}`);
  }

  const projectResults: DailyProjectReconciliationItem[] = [];
  for (const project of projects) {
    const itemStarted = Date.now();
    const effDate = project.operatingLedgerEffectiveDate
      ? formatDateIsoDate(project.operatingLedgerEffectiveDate)
      : "NULL";
    try {
      const actorUserId = await resolveProjectFinanceActor(
        prisma,
        project.id,
        options.actorUserId
      );
      if (!actorUserId) {
        projectResults.push({
          projectId: project.id,
          projectCode: project.code,
          projectName: project.name,
          operatingLedgerEffectiveDate: effDate,
          status: "missing_finance_actor",
          actorUserId: null,
          expectedFacts: null,
          actualFacts: null,
          expectedImpacts: null,
          actualImpacts: null,
          differenceCount: 0,
          differences: [],
          differencesTruncated: false,
          errorMessage: "项目缺少有效活跃财务角色，无法执行 compareProject 只读核账",
          durationMs: Math.max(0, Date.now() - itemStarted)
        });
        continue;
      }

      const consistency: OperatingConsistencyReport =
        await services.replayService.compareProject(project.id, actorUserId);
      const truncated = consistency.differences.length > MAX_DIFFERENCES_PER_PROJECT;
      projectResults.push({
        projectId: project.id,
        projectCode: project.code,
        projectName: project.name,
        operatingLedgerEffectiveDate: effDate,
        status:
          consistency.consistent && consistency.summary.differenceCount === 0
            ? "consistent"
            : "diff_detected",
        actorUserId,
        expectedFacts: consistency.summary.expectedFacts,
        actualFacts: consistency.summary.actualFacts,
        expectedImpacts: consistency.summary.expectedImpacts,
        actualImpacts: consistency.summary.actualImpacts,
        differenceCount: consistency.summary.differenceCount,
        differences: consistency.differences.slice(0, MAX_DIFFERENCES_PER_PROJECT),
        differencesTruncated: truncated,
        errorMessage: null,
        durationMs: Math.max(0, Date.now() - itemStarted)
      });
    } catch (error: unknown) {
      projectResults.push({
        projectId: project.id,
        projectCode: project.code,
        projectName: project.name,
        operatingLedgerEffectiveDate: effDate,
        status: "error",
        actorUserId: optionalText(options.actorUserId),
        expectedFacts: null,
        actualFacts: null,
        expectedImpacts: null,
        actualImpacts: null,
        differenceCount: 0,
        differences: [],
        differencesTruncated: false,
        errorMessage: error instanceof Error ? error.message : String(error),
        durationMs: Math.max(0, Date.now() - itemStarted)
      });
    }
  }

  const globalSqlChecks = options.skipSqlChecks
    ? []
    : await runGlobalReadOnlySqlChecks(prisma);

  const projectsConsistent = projectResults.filter((p) => p.status === "consistent").length;
  const projectsWithDifferences = projectResults.filter(
    (p) => p.status === "diff_detected"
  ).length;
  const projectsWithErrors = projectResults.filter(
    (p) => p.status === "error" || p.status === "missing_finance_actor"
  ).length;
  const totalFacts = projectResults.reduce((sum, p) => sum + (p.actualFacts ?? 0), 0);
  const totalImpacts = projectResults.reduce((sum, p) => sum + (p.actualImpacts ?? 0), 0);
  const totalDifferenceCount = projectResults.reduce((sum, p) => sum + p.differenceCount, 0);
  const criticalSqlViolations = globalSqlChecks
    .filter((check) => check.severity === "critical")
    .reduce((sum, check) => sum + check.count, 0);
  const warningSqlViolations = globalSqlChecks
    .filter((check) => check.severity === "warning")
    .reduce((sum, check) => sum + check.count, 0);

  const totals = {
    projectsScanned: projectResults.length,
    projectsConsistent,
    projectsWithDifferences,
    projectsWithErrors,
    totalFacts,
    totalImpacts,
    totalDifferenceCount,
    criticalSqlViolations,
    warningSqlViolations
  };

  let overallStatus: DailyOperatingReconciliationReport["overallStatus"] = "healthy";
  if (
    projectsWithDifferences > 0 ||
    projectsWithErrors > 0 ||
    criticalSqlViolations > 0
  ) {
    overallStatus = "critical";
  } else if (warningSqlViolations > 0) {
    overallStatus = "warning";
  }

  const finishedMs = nowFn().getTime();
  return {
    schemaVersion: 1,
    mode: "readonly",
    executedAt: startedAt.toISOString(),
    durationMs: Math.max(0, finishedMs - startedMs),
    projectCodeFilter,
    overallStatus,
    summary: summarizeReport(overallStatus, totals, projectResults, globalSqlChecks),
    totals,
    projects: projectResults,
    globalSqlChecks
  };
}

export function parseDailyReconciliationCliArgs(
  argv: readonly string[]
): DailyReconciliationCliArgs {
  let projectCode: string | undefined;
  let actorUserId: string | undefined;
  let receiptFile: string | undefined;
  let skipSqlChecks = false;
  let jsonOnly = false;
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--json") {
      jsonOnly = true;
    } else if (arg === "--skip-sql-checks") {
      skipSqlChecks = true;
    } else if (arg === "--help" || arg === "-h") {
      help = true;
    } else if (arg === "--project-code" || arg.startsWith("--project-code=")) {
      const value = arg.includes("=") ? arg.slice("--project-code=".length) : argv[++i];
      if (!value || value.startsWith("--")) {
        throw new Error("参数 --project-code 缺少项目编号");
      }
      projectCode = value.trim();
    } else if (arg === "--actor-user-id" || arg.startsWith("--actor-user-id=")) {
      const value = arg.includes("=") ? arg.slice("--actor-user-id=".length) : argv[++i];
      if (!value || value.startsWith("--")) {
        throw new Error("参数 --actor-user-id 缺少用户标识");
      }
      actorUserId = value.trim();
    } else if (arg === "--receipt-file" || arg.startsWith("--receipt-file=")) {
      const value = arg.includes("=") ? arg.slice("--receipt-file=".length) : argv[++i];
      if (!value || value.startsWith("--")) {
        throw new Error("参数 --receipt-file 缺少文件路径");
      }
      receiptFile = value.trim();
    } else {
      throw new Error(`不支持的参数：${arg}`);
    }
  }

  return {
    ...(projectCode ? { projectCode } : {}),
    ...(actorUserId ? { actorUserId } : {}),
    ...(receiptFile ? { receiptFile } : {}),
    skipSqlChecks,
    jsonOnly,
    help
  };
}

export function formatDailyReconciliationReport(
  report: DailyOperatingReconciliationReport
): string {
  const lines: string[] = [
    `[daily-operating-reconciliation] status=${report.overallStatus} projects=${report.totals.projectsConsistent}/${report.totals.projectsScanned} diffs=${report.totals.totalDifferenceCount} errors=${report.totals.projectsWithErrors} sql_critical=${report.totals.criticalSqlViolations} sql_warning=${report.totals.warningSqlViolations} duration=${report.durationMs}ms`,
    `结论：${report.summary}`,
    "项目编号 | 状态 | 启账日 | 事实(预期/实际) | 影响分录(预期/实际) | 差异数 | 备注"
  ];
  for (const project of report.projects) {
    const factsCol =
      project.expectedFacts !== null && project.actualFacts !== null
        ? `${project.expectedFacts}/${project.actualFacts}`
        : "-";
    const impactsCol =
      project.expectedImpacts !== null && project.actualImpacts !== null
        ? `${project.expectedImpacts}/${project.actualImpacts}`
        : "-";
    const note =
      project.errorMessage ??
      (project.differences.length > 0
        ? project.differences
            .slice(0, 3)
            .map((diff) => `${diff.kind}:${diff.sourceType}/${diff.sourceBusinessCode}`)
            .join("; ")
        : "一致");
    lines.push(
      [
        project.projectCode,
        project.status,
        project.operatingLedgerEffectiveDate,
        factsCol,
        impactsCol,
        String(project.differenceCount),
        note
      ].join(" | ")
    );
  }
  if (report.globalSqlChecks.length > 0) {
    lines.push("全局只读红线：");
    for (const check of report.globalSqlChecks) {
      const refs = check.sampleRefs.length > 0 ? `（涉及：${check.sampleRefs.join("、")}）` : "";
      lines.push(`  - [${check.status}] ${check.title}：${check.count} 条${refs}`);
    }
  }
  return lines.join("\n");
}

export function writeReceiptAtomic(
  receiptFile: string,
  report: DailyOperatingReconciliationReport
): void {
  const target = resolve(receiptFile);
  mkdirSync(dirname(target), { recursive: true });
  const tempPath = `${target}.tmp.${process.pid}`;
  writeFileSync(tempPath, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o644 });
  renameSync(tempPath, target);
}

function usageText(): string {
  return [
    "用法：node dist/scripts/daily-operating-reconciliation.js [选项]",
    "",
    "严格只读全项目经营账对账巡检（内部使用 SET TRANSACTION READ ONLY + compareProject，零数据库写入）。",
    "",
    "选项：",
    "  --project-code <CODE>      仅核验指定项目编号（省略时核验全部已启用经营账的活跃项目）",
    "  --actor-user-id <USER_ID>  指定用于读取项目事实的财务用户 ID（省略时自动按项目挑选活跃财务岗位）",
    "  --receipt-file <PATH>      原子写入 JSON 巡检回执文件",
    "  --skip-sql-checks          仅运行 compareProject，跳过 5 项全局只读 SQL 红线",
    "  --json                     仅输出结构化 JSON",
    "  -h, --help                 显示此帮助信息"
  ].join("\n");
}

@Module({
  imports: [DatabaseModule],
  providers: [
    OperatingLedgerService,
    {
      provide: OperatingSourceAdapterRegistry,
      useFactory: createOperatingSourceRegistry
    },
    OperatingSourceReplayService
  ]
})
export class DailyOperatingReconciliationModule {}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  const cli = parseDailyReconciliationCliArgs(argv);
  if (cli.help) {
    process.stdout.write(`${usageText()}\n`);
    return 0;
  }

  const app = await NestFactory.createApplicationContext(DailyOperatingReconciliationModule, {
    logger: ["error", "warn"]
  });
  try {
    const prisma = app.get(PrismaService);
    const replayService = app.get(OperatingSourceReplayService);
    const report = await runDailyOperatingReconciliation(
      prisma,
      { replayService },
      {
        projectCode: cli.projectCode,
        actorUserId: cli.actorUserId,
        skipSqlChecks: cli.skipSqlChecks
      }
    );

    if (cli.receiptFile) {
      writeReceiptAtomic(cli.receiptFile, report);
    }

    if (cli.jsonOnly) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      process.stdout.write(`${formatDailyReconciliationReport(report)}\n`);
    }

    return report.overallStatus === "critical" ? 1 : 0;
  } finally {
    await app.close();
  }
}

if (require.main === module) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error: unknown) => {
      process.stderr.write(
        `[daily-operating-reconciliation] 失败：${error instanceof Error ? error.message : String(error)}\n`
      );
      process.exitCode = 2;
    });
}
