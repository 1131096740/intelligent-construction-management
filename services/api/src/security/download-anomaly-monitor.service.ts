import { Injectable, Logger, Optional } from "@nestjs/common";
import * as tls from "node:tls";
import * as net from "node:net";
import { ApprovalSmsService } from "../approval/approval-sms.service";
import { AuditService } from "../audit/audit.service";
import { formatBytesReadable } from "../audit/audit-format";
import { formatUserAgentLabel, getCurrentRequestContext } from "../common/request-id";
import { PrismaService } from "../database/prisma.service";

export type DownloadAnomalySource =
  | "file_download"
  | "file_package"
  | "archive_bundle"
  | "ledger_export";

export interface DownloadAnomalyEventInput {
  actorUserId: string;
  actorName?: string | null;
  fileCount: number;
  totalBytes: number;
  source: DownloadAnomalySource;
  targetLabel?: string;
  ipAddress?: string | null;
  userAgent?: string | null;
}

export interface DownloadAnomalyInspectionResult {
  alerted: boolean;
  suppressedByCooldown: boolean;
  windowFileCount: number;
  windowTotalBytes: number;
  reason?: string;
  channelsNotified: string[];
}

export interface DownloadAnomalyConfig {
  enabled: boolean;
  windowMs: number;
  maxFiles: number;
  maxBytes: number;
  cooldownMs: number;
  maxTrackedUsers: number;
  maxEventsPerUser: number;
}

interface SlidingWindowEntry {
  at: number;
  fileCount: number;
  totalBytes: number;
}

interface UserDownloadBucket {
  events: SlidingWindowEntry[];
  lastActivityAt: number;
  lastAlertAt: number | null;
}

export interface SecurityAlertPayload {
  event: "security.mass_download_alert";
  occurredAt: string;
  actorUserId: string;
  actorName: string;
  ipAddress: string;
  deviceLabel: string;
  source: DownloadAnomalySource;
  targetLabel: string;
  windowMinutes: number;
  windowFileCount: number;
  windowTotalBytes: number;
  reason: string;
  summary: string;
}

const DEFAULT_WINDOW_MS = 10 * 60 * 1000;
const DEFAULT_MAX_FILES = 20;
const DEFAULT_MAX_BYTES = 100 * 1024 * 1024;
const DEFAULT_COOLDOWN_MS = 30 * 60 * 1000;
const DEFAULT_MAX_TRACKED_USERS = 500;
const DEFAULT_MAX_EVENTS_PER_USER = 200;

function parsePositiveIntEnv(raw: string | undefined, fallback: number, min = 1): number {
  if (!raw?.trim()) return fallback;
  const parsed = Number(raw.trim());
  if (!Number.isFinite(parsed) || parsed < min) return fallback;
  return Math.trunc(parsed);
}

export function resolveDownloadAnomalyConfig(env: NodeJS.ProcessEnv = process.env): DownloadAnomalyConfig {
  return {
    enabled: env.DLP_DOWNLOAD_MONITOR_ENABLED !== "false",
    windowMs: parsePositiveIntEnv(env.DLP_DOWNLOAD_WINDOW_MS, DEFAULT_WINDOW_MS, 1000),
    maxFiles: parsePositiveIntEnv(env.DLP_DOWNLOAD_MAX_FILES, DEFAULT_MAX_FILES, 1),
    maxBytes: parsePositiveIntEnv(env.DLP_DOWNLOAD_MAX_BYTES, DEFAULT_MAX_BYTES, 1024),
    cooldownMs: parsePositiveIntEnv(env.DLP_DOWNLOAD_ALERT_COOLDOWN_MS, DEFAULT_COOLDOWN_MS, 1000),
    maxTrackedUsers: parsePositiveIntEnv(env.DLP_DOWNLOAD_TRACKER_MAX_USERS, DEFAULT_MAX_TRACKED_USERS, 10),
    maxEventsPerUser: DEFAULT_MAX_EVENTS_PER_USER
  };
}

function sanitizeHeaderLine(value: string): string {
  return value.replace(/[\r\n]+/gu, " ").trim();
}

async function sendSmtpAlertEmail(
  subject: string,
  body: string,
  env: NodeJS.ProcessEnv = process.env
): Promise<boolean> {
  const recipient = env.ALERT_EMAIL_TO?.trim();
  const smtpUser = env.SMTP_USER?.trim();
  const smtpPassword = env.SMTP_PASSWORD?.trim();
  if (!recipient || !smtpUser || !smtpPassword) {
    return false;
  }

  const smtpUrlRaw = env.SMTP_URL?.trim() || "smtps://smtp.qq.com:465";
  let parsed: URL;
  try {
    parsed = new URL(smtpUrlRaw);
  } catch {
    return false;
  }
  const useTls = parsed.protocol === "smtps:";
  const host = parsed.hostname;
  const port = parsed.port ? Number(parsed.port) : useTls ? 465 : 25;
  const from = sanitizeHeaderLine(env.ALERT_EMAIL_FROM?.trim() || smtpUser);
  const to = sanitizeHeaderLine(recipient);
  if (!host || !Number.isFinite(port) || !from || !to) return false;

  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (ok: boolean, socket?: net.Socket) => {
      if (settled) return;
      settled = true;
      try {
        socket?.destroy();
      } catch {
        // ignore cleanup error
      }
      resolve(ok);
    };

    const socket = useTls
      ? tls.connect({ host, port, servername: host, timeout: 6000 })
      : net.connect({ host, port, timeout: 6000 });

    const timer = setTimeout(() => finish(false, socket), 8000);
    const done = (ok: boolean) => {
      clearTimeout(timer);
      finish(ok, socket);
    };

    const lines: string[] = [];
    let buffer = "";
    let step = 0;

    const encodedSubject = `=?UTF-8?B?${Buffer.from(sanitizeHeaderLine(subject), "utf8").toString("base64")}?=`;
    const mailData = [
      `From: <${from}>`,
      `To: <${to}>`,
      `Subject: ${encodedSubject}`,
      "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=UTF-8",
      "Content-Transfer-Encoding: base64",
      "",
      Buffer.from(body, "utf8").toString("base64"),
      "."
    ].join("\r\n");

    const commands = [
      `EHLO jiangkong.local`,
      `AUTH LOGIN`,
      Buffer.from(smtpUser, "utf8").toString("base64"),
      Buffer.from(smtpPassword, "utf8").toString("base64"),
      `MAIL FROM:<${from}>`,
      `RCPT TO:<${to}>`,
      `DATA`,
      mailData,
      `QUIT`
    ];

    const sendNext = () => {
      if (step >= commands.length) {
        done(true);
        return;
      }
      const cmd = commands[step++];
      socket.write(`${cmd}\r\n`);
    };

    socket.setEncoding("utf8");
    socket.on("timeout", () => done(false));
    socket.on("error", () => done(false));
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      const parts = buffer.split("\r\n");
      buffer = parts.pop() ?? "";
      for (const line of parts) {
        if (!line) continue;
        lines.push(line);
        // Wait for final line of multi-line SMTP reply (e.g. "250 ..." instead of "250-...")
        if (!/^\d{3} /u.test(line)) continue;
        const code = Number(line.slice(0, 3));
        if (code >= 400) {
          done(false);
          return;
        }
        if (step === commands.length) {
          done(true);
          return;
        }
        sendNext();
      }
    });
  });
}

@Injectable()
export class DownloadAnomalyMonitorService {
  private readonly logger = new Logger(DownloadAnomalyMonitorService.name);
  private readonly buckets = new Map<string, UserDownloadBucket>();

  constructor(
    @Optional() private readonly prisma?: PrismaService,
    @Optional() private readonly audit?: AuditService,
    @Optional() private readonly sms?: ApprovalSmsService,
    @Optional() private readonly clock: () => number = () => Date.now(),
    @Optional() private readonly envProvider: () => NodeJS.ProcessEnv = () => process.env,
    @Optional()
    private readonly smtpSender: (subject: string, body: string, env: NodeJS.ProcessEnv) => Promise<boolean> = sendSmtpAlertEmail
  ) {}

  getTrackedUserCount(): number {
    return this.buckets.size;
  }

  resetForTests(): void {
    this.buckets.clear();
  }

  async recordDownloadAndInspect(
    input: DownloadAnomalyEventInput
  ): Promise<DownloadAnomalyInspectionResult> {
    const config = resolveDownloadAnomalyConfig(this.envProvider());
    const fileCount = Math.max(0, Math.trunc(input.fileCount || 0));
    const totalBytes = Math.max(0, Math.trunc(input.totalBytes || 0));

    if (!config.enabled || !input.actorUserId?.trim() || (fileCount === 0 && totalBytes === 0)) {
      return {
        alerted: false,
        suppressedByCooldown: false,
        windowFileCount: 0,
        windowTotalBytes: 0,
        channelsNotified: []
      };
    }

    const now = this.clock();
    const userId = input.actorUserId.trim();
    const cutoff = now - config.windowMs;

    this.evictIfNeeded(now, config);

    let bucket = this.buckets.get(userId);
    if (!bucket) {
      bucket = { events: [], lastActivityAt: now, lastAlertAt: null };
      this.buckets.set(userId, bucket);
    }

    // Prune expired events for this user
    bucket.events = bucket.events.filter((entry) => entry.at >= cutoff);
    bucket.events.push({ at: now, fileCount, totalBytes });
    if (bucket.events.length > config.maxEventsPerUser) {
      // Collapse oldest overflow into the first retained entry so counts stay accurate while RAM stays bounded.
      const overflow = bucket.events.splice(0, bucket.events.length - config.maxEventsPerUser);
      let extraFiles = 0;
      let extraBytes = 0;
      for (const item of overflow) {
        extraFiles += item.fileCount;
        extraBytes += item.totalBytes;
      }
      if (bucket.events.length > 0) {
        bucket.events[0].fileCount += extraFiles;
        bucket.events[0].totalBytes += extraBytes;
      }
    }
    bucket.lastActivityAt = now;
    // Touch LRU order
    this.buckets.delete(userId);
    this.buckets.set(userId, bucket);

    let windowFileCount = 0;
    let windowTotalBytes = 0;
    for (const entry of bucket.events) {
      windowFileCount += entry.fileCount;
      windowTotalBytes += entry.totalBytes;
    }

    const fileBreached = windowFileCount >= config.maxFiles;
    const bytesBreached = windowTotalBytes >= config.maxBytes;

    if (!fileBreached && !bytesBreached) {
      return {
        alerted: false,
        suppressedByCooldown: false,
        windowFileCount,
        windowTotalBytes,
        channelsNotified: []
      };
    }

    if (bucket.lastAlertAt !== null && now - bucket.lastAlertAt < config.cooldownMs) {
      return {
        alerted: false,
        suppressedByCooldown: true,
        windowFileCount,
        windowTotalBytes,
        channelsNotified: []
      };
    }

    // Mark cooldown immediately so concurrent requests cannot trigger an alert storm.
    bucket.lastAlertAt = now;

    const reasons: string[] = [];
    if (fileBreached) {
      reasons.push(`累计下载 ${windowFileCount} 份文件（阈值 ${config.maxFiles} 份）`);
    }
    if (bytesBreached) {
      reasons.push(`累计下载 ${formatBytesReadable(windowTotalBytes)}（阈值 ${formatBytesReadable(config.maxBytes)}）`);
    }
    const reason = reasons.join("，且");
    const windowMinutes = Math.max(1, Math.round(config.windowMs / 60_000));

    const ctx = getCurrentRequestContext();
    const ipAddress = input.ipAddress ?? ctx?.ipAddress ?? "-";
    const userAgent = input.userAgent ?? ctx?.userAgent ?? null;
    const deviceLabel = formatUserAgentLabel(userAgent);
    const actorName = await this.resolveActorName(userId, input.actorName);
    const targetLabel = input.targetLabel?.trim() || this.sourceLabel(input.source);
    const summary = `安全预警：${actorName}（IP: ${ipAddress}，${deviceLabel}）在 ${windowMinutes} 分钟内触发异常批量下载（${reason}），最近动作：${targetLabel}`;

    const payload: SecurityAlertPayload = {
      event: "security.mass_download_alert",
      occurredAt: new Date(now).toISOString(),
      actorUserId: userId,
      actorName,
      ipAddress,
      deviceLabel,
      source: input.source,
      targetLabel,
      windowMinutes,
      windowFileCount,
      windowTotalBytes,
      reason,
      summary
    };

    await this.recordSecurityAuditSafely(payload, config, userAgent);
    const channelsNotified = await this.dispatchAlertsSafely(payload);

    return {
      alerted: true,
      suppressedByCooldown: false,
      windowFileCount,
      windowTotalBytes,
      reason,
      channelsNotified
    };
  }

  private evictIfNeeded(now: number, config: DownloadAnomalyConfig): void {
    if (this.buckets.size < config.maxTrackedUsers) return;
    const expiryCutoff = now - Math.max(config.windowMs, config.cooldownMs);
    for (const [key, value] of this.buckets.entries()) {
      if (value.lastActivityAt < expiryCutoff) {
        this.buckets.delete(key);
      }
    }
    // Enforce hard cap by evicting least-recently-active entries
    while (this.buckets.size >= config.maxTrackedUsers) {
      const oldestKey = this.buckets.keys().next().value;
      if (!oldestKey) break;
      this.buckets.delete(oldestKey);
    }
  }

  private sourceLabel(source: DownloadAnomalySource): string {
    switch (source) {
      case "archive_bundle":
        return "档案打包下载";
      case "file_package":
        return "多文件打包下载";
      case "ledger_export":
        return "台账批量导出";
      default:
        return "敏感文件下载";
    }
  }

  private async resolveActorName(actorUserId: string, provided?: string | null): Promise<string> {
    if (provided?.trim()) return provided.trim();
    if (!this.prisma?.user?.findUnique) return actorUserId;
    try {
      const user = await this.prisma.user.findUnique({
        where: { id: actorUserId },
        select: { name: true }
      });
      return user?.name?.trim() || actorUserId;
    } catch {
      return actorUserId;
    }
  }

  private async recordSecurityAuditSafely(
    payload: SecurityAlertPayload,
    config: DownloadAnomalyConfig,
    userAgent: string | null
  ): Promise<void> {
    if (!this.prisma || !this.audit) return;
    try {
      await this.audit.record(this.prisma, {
        actorUserId: payload.actorUserId,
        action: "security.mass_download_alert",
        businessType: "user",
        businessId: payload.actorUserId,
        ...(payload.ipAddress !== "-" ? { ipAddress: payload.ipAddress } : {}),
        ...(userAgent ? { userAgent } : {}),
        metadata: {
          windowMinutes: payload.windowMinutes,
          fileCount: payload.windowFileCount,
          totalBytes: payload.windowTotalBytes,
          thresholdFiles: config.maxFiles,
          thresholdBytes: config.maxBytes,
          source: payload.source,
          targetLabel: payload.targetLabel,
          actorName: payload.actorName,
          deviceLabel: payload.deviceLabel,
          reason: payload.reason
        }
      });
    } catch {
      this.logger.warn("Failed to persist security.mass_download_alert audit log");
    }
  }

  private async dispatchAlertsSafely(payload: SecurityAlertPayload): Promise<string[]> {
    const env = this.envProvider();
    const channels: string[] = [];

    // 1. Webhook channel
    const webhookUrl = env.SECURITY_ALERT_WEBHOOK_URL?.trim() || env.ALERT_WEBHOOK_URL?.trim();
    if (webhookUrl && /^https?:\/\//iu.test(webhookUrl)) {
      try {
        const response = await fetch(webhookUrl, {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(5000),
          headers: { "Content-Type": "application/json; charset=utf-8" },
          body: JSON.stringify({
            msg_type: "text",
            text: payload.summary,
            content: { text: payload.summary },
            alert: payload
          })
        });
        if (response.ok) {
          channels.push("webhook");
        }
      } catch {
        this.logger.warn("Security mass-download webhook alert delivery failed");
      }
    }

    // 2. Existing SMS channel to active chairman(s)
    if (this.sms?.available?.() && env.SECURITY_ALERT_SMS_ENABLED !== "false") {
      try {
        const chairmanPhones = await this.findChairmanPhones();
        let sentAny = false;
        for (const phone of chairmanPhones) {
          const outcome = await this.sms.sendOverdue(phone);
          if (outcome.status === "accepted") {
            sentAny = true;
          }
        }
        if (sentAny) {
          channels.push("sms");
        }
      } catch {
        this.logger.warn("Security mass-download SMS alert delivery failed");
      }
    }

    // 3. Existing SMTP channel (QQ SMTP / configured SMTP)
    if (env.ALERT_EMAIL_TO?.trim() && env.SMTP_USER?.trim() && env.SMTP_PASSWORD?.trim()) {
      try {
        const subject = `【建工智管安全预警】异常批量下载告警 - ${payload.actorName}`;
        const body = [
          payload.summary,
          "",
          `操作账号：${payload.actorName}`,
          `来源 IP：${payload.ipAddress}`,
          `访问终端：${payload.deviceLabel}`,
          `统计窗口：最近 ${payload.windowMinutes} 分钟`,
          `累计数量：${payload.windowFileCount} 份 / ${formatBytesReadable(payload.windowTotalBytes)}`,
          `触发时间：${payload.occurredAt}`,
          "",
          "请登录建工智管「审计日志」核查本次批量下载行为。"
        ].join("\n");
        const sent = await this.smtpSender(subject, body, env);
        if (sent) {
          channels.push("smtp");
        }
      } catch {
        this.logger.warn("Security mass-download SMTP alert delivery failed");
      }
    }

    return channels;
  }

  private async findChairmanPhones(): Promise<string[]> {
    if (!this.prisma?.userPosition?.findMany || !this.prisma?.user?.findMany) return [];
    try {
      const chairmanPositions = await this.prisma.position.findMany({
        where: { key: "chairman" },
        select: { id: true }
      });
      if (!chairmanPositions.length) return [];
      const bindings = await this.prisma.userPosition.findMany({
        where: { positionId: { in: chairmanPositions.map((p) => p.id) } },
        select: { userId: true }
      });
      const userIds = [...new Set(bindings.map((b) => b.userId))];
      if (!userIds.length) return [];
      const users = await this.prisma.user.findMany({
        where: { id: { in: userIds }, isActive: true },
        select: { phone: true }
      });
      return users
        .map((u) => u.phone?.trim() ?? "")
        .filter((phone) => /^1\d{10}$/.test(phone));
    } catch {
      return [];
    }
  }
}
