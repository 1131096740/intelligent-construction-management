#!/usr/bin/env node

import { randomBytes } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * 每周只读账实一致性看门狗 & 老板安全周报（Issue #676 / M4）
 *
 * 安全设计：
 * - 全部查询均为只读 SELECT（并在数据库连接时包裹在 BEGIN TRANSACTION READ ONLY）；
 * - 默认 --dry-run，零数据库写入、零外发邮件/短信；
 * - 仅在显式提供 --execute 且配置发送通道时才发往外置通知端点。
 */
export const CONSISTENCY_SQL_CHECKS = Object.freeze([
  {
    key: "overpaid_settlements",
    title: "结算已付金额超过应付上限",
    severity: "critical",
    sql: `SELECT "code" AS "ref", "paidAmountCents"::text AS "paid", "payableAmountCents"::text AS "cap"
          FROM "Settlement"
          WHERE "paidAmountCents" > "payableAmountCents"
          ORDER BY "updatedAt" DESC
          LIMIT 20;`
  },
  {
    key: "overpaid_payment_requests",
    title: "付款申请实付金额超过批准上限",
    severity: "critical",
    sql: `SELECT "code" AS "ref", "paidAmountCents"::text AS "paid", COALESCE("approvedAmountCents", "requestedAmountCents")::text AS "cap"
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
    sql: `SELECT s."code" AS "ref", cv."status" AS "contractVersionStatus"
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
    sql: `SELECT "id" AS "ref", "originalName" AS "name"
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
    sql: `SELECT "id" AS "ref", "noticeKind" AS "kind", "status" AS "status"
          FROM "DutyNotificationOutbox"
          WHERE "status" = 'dead'
             OR ("status" = 'pending' AND "nextAttemptAt" < NOW() - INTERVAL '1 hour')
          ORDER BY CASE WHEN "status" = 'dead' THEN 0 ELSE 1 END ASC, "nextAttemptAt" ASC, "id" ASC
          LIMIT 20;`
  }
]);

export const SECURITY_SUMMARY_SQL = `SELECT
  COUNT(*) FILTER (WHERE "action" IN ('auth.login', 'auth.login.2fa_verified'))::int AS "loginCount",
  COUNT(*) FILTER (WHERE "action" = 'auth.login.failed')::int AS "failedLoginCount",
  COUNT(*) FILTER (WHERE "action" = 'auth.login.2fa_verified')::int AS "twoFactorVerifiedCount",
  COUNT(*) FILTER (WHERE "action" IN ('auth.session.revoke', 'auth.session.revoke_others'))::int AS "sessionRevokeCount",
  COUNT(*) FILTER (WHERE "action" = 'security.mass_download_alert')::int AS "massDownloadAlertCount",
  COUNT(*) FILTER (WHERE "action" LIKE '%.export' OR "action" IN ('file.download', 'archive.bundle.download', 'contract.counterparty_statement.pdf'))::int AS "exportAndDownloadCount",
  COUNT(*) FILTER (WHERE "action" IN ('permission.change', 'auth.password.change', 'auth.password.admin_reset'))::int AS "privilegeAndPasswordChanges"
FROM "AuditLog"
WHERE "createdAt" >= NOW() - INTERVAL '7 days';`;

export function assertReadOnlySqlOnly(sql) {
  const normalized = String(sql ?? "").trim().replace(/\s+/gu, " ");
  if (!/^SELECT\b/iu.test(normalized)) {
    throw new Error("一致性巡检语句必须以只读 SELECT 开头");
  }
  const withoutLiterals = normalized.replace(/'(?:''|[^'])*'/gu, "''");
  if (/\b(?:INSERT|UPDATE|DELETE|DROP|ALTER|TRUNCATE|GRANT|REVOKE|CREATE|COPY)\b/iu.test(withoutLiterals)) {
    throw new Error("一致性巡检语句禁止包含任何写入或结构变更关键字");
  }
}

export function evaluateConsistencySnapshot(snapshot) {
  const consistencyInput = snapshot?.consistency ?? {};
  const securityInput = snapshot?.security ?? {};

  const checks = CONSISTENCY_SQL_CHECKS.map((definition) => {
    const rawRows = Array.isArray(consistencyInput[definition.key])
      ? consistencyInput[definition.key]
      : [];
    const count = rawRows.length;
    const refs = rawRows
      .map((row) => (typeof row === "string" ? row : row?.ref))
      .filter((value) => typeof value === "string" && value.trim())
      .slice(0, 5);
    return {
      key: definition.key,
      title: definition.title,
      severity: definition.severity,
      count,
      status: count === 0 ? "ok" : definition.severity,
      sampleRefs: refs
    };
  });

  const criticalIssues = checks.filter((c) => c.count > 0 && c.severity === "critical");
  const warningIssues = checks.filter((c) => c.count > 0 && c.severity === "warning");

  const security = {
    windowDays: Number(securityInput.windowDays ?? 7),
    loginCount: Number(securityInput.loginCount ?? 0),
    failedLoginCount: Number(securityInput.failedLoginCount ?? 0),
    twoFactorVerifiedCount: Number(securityInput.twoFactorVerifiedCount ?? 0),
    sessionRevokeCount: Number(securityInput.sessionRevokeCount ?? 0),
    massDownloadAlertCount: Number(securityInput.massDownloadAlertCount ?? 0),
    exportAndDownloadCount: Number(securityInput.exportAndDownloadCount ?? 0),
    privilegeAndPasswordChanges: Number(securityInput.privilegeAndPasswordChanges ?? 0)
  };

  let overallStatus = "healthy";
  if (criticalIssues.length > 0) {
    overallStatus = "critical";
  } else if (warningIssues.length > 0 || security.massDownloadAlertCount > 0) {
    overallStatus = "warning";
  }

  return {
    generatedAt: snapshot?.generatedAt ?? new Date().toISOString(),
    overallStatus,
    totalViolationCount: checks.reduce((sum, c) => sum + c.count, 0),
    checks,
    security
  };
}

export function formatBossWeeklyDigest(report) {
  const dateTag = String(report.generatedAt ?? new Date().toISOString()).slice(0, 10);
  const statusBadge =
    report.overallStatus === "critical"
      ? "【需立即核查】"
      : report.overallStatus === "warning"
        ? "【存在关注项】"
        : "【全项平安】";

  const subject = `建工智管每周对账与安全简报（${dateTag}）${statusBadge}`;
  const lines = [
    `建工智管 · 每周账实一致性与安全体检简报`,
    `生成日期：${dateTag}`,
    `总体结论：${
      report.overallStatus === "healthy"
        ? "绿灯通过，全部资金账实校验与近 7 天防泄密巡检未发现异常。"
        : report.overallStatus === "warning"
          ? "黄灯提醒，发现需要关注的安全或队列事项，请按下方条目确认。"
          : "红灯告警，发现关键账实一致性异常，请财务与技术负责人立即核对对应单号。"
    }`,
    "",
    "一、账实与流程一致性只读巡检（5 项）"
  ];

  for (const check of report.checks) {
    if (check.count === 0) {
      lines.push(`- [正常] ${check.title}：0 条异常`);
    } else {
      const sampleText = check.sampleRefs.length ? `（涉及：${check.sampleRefs.join("、")}）` : "";
      lines.push(`- [${check.severity === "critical" ? "红灯异常" : "黄灯提醒"}] ${check.title}：发现 ${check.count} 条${sampleText}`);
    }
  }

  const sec = report.security;
  lines.push(
    "",
    `二、近 ${sec.windowDays} 天账号与资料防泄密摘要`,
    `- 正常登录：${sec.loginCount} 次（其中高权限短信二次验证通过 ${sec.twoFactorVerifiedCount} 次）`,
    `- 登录失败：${sec.failedLoginCount} 次；远程下线设备：${sec.sessionRevokeCount} 次`,
    `- 敏感文件下载与对账单/台账导出：${sec.exportAndDownloadCount} 次`,
    `- 高频批量下载告警：${sec.massDownloadAlertCount} 次`,
    `- 权限与密码变更记录：${sec.privilegeAndPasswordChanges} 次`,
    "",
    "说明：本简报由只读巡检任务自动生成，未对业务数据库执行任何写入操作。"
  );

  return {
    subject,
    overallStatus: report.overallStatus,
    textBody: lines.join("\n")
  };
}

/**
 * 从 services/api 解析仓库标准 @prisma/client 驱动，避免调用外部 psql 并在进程参数中暴露数据库连接串。
 */
export function resolvePrismaClientModule() {
  const apiPkgUrl = new URL("../../services/api/package.json", import.meta.url);
  const apiRequire = createRequire(apiPkgUrl);
  const mod = apiRequire("@prisma/client");
  if (!mod || typeof mod.PrismaClient !== "function") {
    throw new Error("无法从 services/api 解析 @prisma/client 的 PrismaClient");
  }
  return mod;
}

export async function queryReadOnlySnapshotViaPrisma(databaseUrl, { PrismaClientClass } = {}) {
  for (const check of CONSISTENCY_SQL_CHECKS) {
    assertReadOnlySqlOnly(check.sql);
  }
  assertReadOnlySqlOnly(SECURITY_SUMMARY_SQL);

  const ClientCtor = PrismaClientClass ?? resolvePrismaClientModule().PrismaClient;
  const prisma = new ClientCtor({
    datasources: { db: { url: databaseUrl } }
  });
  await prisma.$connect();
  try {
    return await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
      const consistency = {};
      for (const check of CONSISTENCY_SQL_CHECKS) {
        const rows = await tx.$queryRawUnsafe(check.sql);
        consistency[check.key] = Array.isArray(rows) ? rows : [];
      }
      const secRows = await tx.$queryRawUnsafe(SECURITY_SUMMARY_SQL);
      return {
        generatedAt: new Date().toISOString(),
        consistency,
        security: Array.isArray(secRows) && secRows[0] ? secRows[0] : {}
      };
    });
  } finally {
    await prisma.$disconnect().catch(() => undefined);
  }
}

function writeReceiptAtomic(receiptFile, payload) {
  const target = resolve(receiptFile);
  mkdirSync(dirname(target), { recursive: true });
  const tempPath = `${target}.tmp.${process.pid}.${randomBytes(6).toString("hex")}`;
  try {
    writeFileSync(tempPath, `${JSON.stringify(payload, null, 2)}\n`, {
      mode: 0o644,
      flag: "wx"
    });
    chmodSync(tempPath, 0o644);
    renameSync(tempPath, target);
  } catch (err) {
    rmSync(tempPath, { force: true });
    throw err;
  }
}

export function validateHttpsWebhookUrl(rawUrl) {
  const trimmed = String(rawUrl ?? "").trim();
  if (!trimmed) return "";
  if (/[\r\n\0]/u.test(trimmed)) {
    throw new Error("Webhook URL 不得包含换行或控制字符");
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Webhook URL 格式无效");
  }
  if (parsed.protocol !== "https:" || !parsed.hostname) {
    throw new Error("Webhook URL 必须使用 https: 协议");
  }
  return parsed.toString();
}

function readWebhookUrlFromFile(filePath) {
  const resolved = resolve(filePath);
  const stat = lstatSync(resolved);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(`--webhook-url-file 必须指向非软链常规文件: ${filePath}`);
  }
  const content = readFileSync(resolved, "utf8").trim();
  if (!content) {
    throw new Error(`--webhook-url-file 文件内容为空: ${filePath}`);
  }
  return validateHttpsWebhookUrl(content);
}

export function parseCliArgs(argv) {
  const options = {
    dryRun: true,
    json: false,
    fixtureFile: "",
    receiptFile: "",
    webhookUrlFile: ""
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--dry-run") {
      options.dryRun = true;
    } else if (arg === "--execute") {
      options.dryRun = false;
    } else if (arg === "--json") {
      options.json = true;
    } else if (arg === "--fixture-file") {
      options.fixtureFile = argv[++i] ?? "";
    } else if (arg === "--receipt-file") {
      options.receiptFile = argv[++i] ?? "";
    } else if (arg === "--webhook-url" || arg.startsWith("--webhook-url=")) {
      throw new Error(
        "已禁用 --webhook-url 命令行参数以防进程命令行泄密，请改用环境变量 WEEKLY_DIGEST_WEBHOOK_URL / ALERT_WEBHOOK_URL 或 --webhook-url-file"
      );
    } else if (arg === "--webhook-url-file" || arg.startsWith("--webhook-url-file=")) {
      const val = arg.includes("=") ? arg.slice("--webhook-url-file=".length) : argv[++i];
      if (!val || val.startsWith("--")) {
        throw new Error("参数 --webhook-url-file 缺少文件路径");
      }
      options.webhookUrlFile = val;
    } else if (arg === "--help" || arg === "-h") {
      options.help = true;
    } else {
      throw new Error(`不支持的参数: ${arg}`);
    }
  }
  return options;
}

export async function runWatchdogCli(argv = process.argv.slice(2), env = process.env, deps = {}) {
  const options = parseCliArgs(argv);
  if (options.help) {
    return {
      exitCode: 0,
      stdout:
        "用法: node scripts/ops/weekly-consistency-and-boss-digest.mjs [--dry-run|--execute] [--fixture-file <json>] [--receipt-file <json>] [--webhook-url-file <path>] [--json]（Webhook 请通过环境变量 WEEKLY_DIGEST_WEBHOOK_URL / ALERT_WEBHOOK_URL 或 --webhook-url-file 配置 https:// 地址）"
    };
  }

  const webhookUrl = options.webhookUrlFile
    ? readWebhookUrlFromFile(options.webhookUrlFile)
    : validateHttpsWebhookUrl(
        env.WEEKLY_DIGEST_WEBHOOK_URL?.trim() || env.ALERT_WEBHOOK_URL?.trim() || ""
      );

  for (const check of CONSISTENCY_SQL_CHECKS) {
    assertReadOnlySqlOnly(check.sql);
  }
  assertReadOnlySqlOnly(SECURITY_SUMMARY_SQL);

  let snapshot;
  if (options.fixtureFile) {
    snapshot = JSON.parse(readFileSync(resolve(options.fixtureFile), "utf8"));
  } else if (options.dryRun) {
    snapshot = {
      generatedAt: new Date().toISOString(),
      consistency: {},
      security: {
        windowDays: 7,
        loginCount: 0,
        failedLoginCount: 0,
        twoFactorVerifiedCount: 0,
        sessionRevokeCount: 0,
        massDownloadAlertCount: 0,
        exportAndDownloadCount: 0,
        privilegeAndPasswordChanges: 0
      }
    };
  } else {
    const databaseUrl = env.WATCHDOG_READONLY_DATABASE_URL?.trim() || env.DATABASE_URL?.trim();
    if (!databaseUrl) {
      throw new Error("正式巡检模式需要配置只读数据库连接 WATCHDOG_READONLY_DATABASE_URL");
    }
    snapshot = await queryReadOnlySnapshotViaPrisma(databaseUrl, {
      PrismaClientClass: deps.PrismaClientClass
    });
  }

  const report = evaluateConsistencySnapshot(snapshot);
  const digest = formatBossWeeklyDigest(report);
  const receipt = {
    mode: options.dryRun ? "dry_run" : "execute",
    executedAt: report.generatedAt,
    overallStatus: report.overallStatus,
    totalViolationCount: report.totalViolationCount,
    subject: digest.subject,
    checks: report.checks,
    security: report.security
  };

  if (options.receiptFile) {
    writeReceiptAtomic(options.receiptFile, receipt);
  }

  if (!options.dryRun && webhookUrl) {
    const fetchFn = deps.fetch ?? fetch;
    const response = await fetchFn(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ subject: digest.subject, text: digest.textBody, report: receipt })
    });
    if (!response.ok) {
      throw new Error(`安全周报推送失败（HTTP ${response.status}）`);
    }
  }

  return {
    exitCode: report.overallStatus === "critical" ? 1 : 0,
    report,
    digest,
    receipt,
    stdout: options.json ? JSON.stringify({ ...receipt, textBody: digest.textBody }, null, 2) : `${digest.subject}\n\n${digest.textBody}`
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  runWatchdogCli()
    .then((result) => {
      console.log(result.stdout);
      process.exit(result.exitCode);
    })
    .catch((error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(2);
    });
}
