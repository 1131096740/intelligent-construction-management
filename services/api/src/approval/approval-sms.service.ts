import { PrismaService } from "../database/prisma.service";
import type { ApprovalDutySmsIntent } from "./approval-duty-sms-intent";
import {
  inferSmsRouteFromDutyIntent,
  inferSmsRouteFromLegacyLabel,
  resolveGenericApprovalSmsTemplateId,
  resolveTencentSmsTemplateId,
  type ApprovalSmsDomain,
  type ApprovalSmsRoute
} from "./approval-sms-template-routing";
import { shanghaiClockToUtc, shanghaiDateTime } from "./duty-digest-schedule";
import { Injectable, Optional } from "@nestjs/common";
import { createHash, createHmac } from "node:crypto";

// Kept for internal reminders already building a structured intent. The provider never sends its fields.
export const approvalDutyRichTemplateEnabled = () => process.env.APPROVAL_SMS_RICH_TEMPLATE_ENABLED === "true";

export const DEFAULT_APPROVAL_SMS_DAILY_GLOBAL_LIMIT = 500;
export const DEFAULT_APPROVAL_SMS_DAILY_PHONE_LIMIT = 30;
export const APPROVAL_SMS_DAILY_LIMIT_EXCEEDED_MESSAGE = "审批通知短信已达今日发送上限，请稍后再试或联系管理员";
const APPROVAL_SMS_RATE_LIMIT_PRUNE_INTERVAL_MS = 5 * 60 * 1000;

export type SmsOutcome = { status: "accepted" | "failed" | "unknown"; message: string; receipt?: string };

class ApprovalSmsQuotaExceededRollbackError extends Error {
  constructor() {
    super("APPROVAL_SMS_QUOTA_EXCEEDED_ROLLBACK");
  }
}

function parseDailySmsLimit(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const parsed = Number(raw.trim());
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  return Math.floor(parsed);
}

/** Tencent Cloud SendSms 2021-01-11. Never log credentials, phone numbers or provider errors. */
@Injectable()
export class ApprovalSmsService {
  private lastPrunedAt = 0;

  constructor(@Optional() private readonly prisma?: PrismaService) {}

  private genericTemplateId() {
    return resolveGenericApprovalSmsTemplateId(process.env);
  }

  available() {
    return process.env.APPROVAL_SMS_ENABLED === "true" && this.genericTemplateId() !== null && [
      "APPROVAL_SMS_SECRET_ID", "APPROVAL_SMS_SECRET_KEY", "APPROVAL_SMS_APP_ID",
      "APPROVAL_SMS_SIGN_NAME", "APPROVAL_SMS_REGION"
    ].every(key => Boolean(process.env[key]?.trim()));
  }

  async sendForRoute(phone: string, route: ApprovalSmsRoute): Promise<SmsOutcome> {
    if (!this.available()) return { status: "failed", message: "短信服务尚未启用或通用待办模板尚未配置" };
    const templateId = resolveTencentSmsTemplateId(route, process.env);
    if (!templateId) return { status: "failed", message: "短信服务尚未启用或通用待办模板尚未配置" };
    return this.sendTemplate(phone, templateId);
  }

  async sendOverdue(phone: string): Promise<SmsOutcome> {
    return this.sendForRoute(phone, { domain: "generic", kind: "overdue" });
  }

  async sendRemind(phone: string, domain: ApprovalSmsDomain = "generic"): Promise<SmsOutcome> {
    return this.sendForRoute(phone, { domain, kind: "remind" });
  }

  async sendDigest(
    phone: string,
    kind: "morning_digest" | "afternoon_digest" | "overdue_with_new"
  ): Promise<SmsOutcome> {
    return this.sendForRoute(phone, { domain: "generic", kind });
  }

  async sendDutyIntent(phone: string, intent: ApprovalDutySmsIntent): Promise<SmsOutcome> {
    return this.sendForRoute(phone, inferSmsRouteFromDutyIntent(intent));
  }

  async send(phone: string, ...legacy: [businessLabel?: string, nodeName?: string, businessCode?: string]): Promise<SmsOutcome> {
    const [businessLabel, nodeName] = legacy;
    return this.sendForRoute(phone, inferSmsRouteFromLegacyLabel(businessLabel, nodeName));
  }

  private async consumeDailyQuota(normalizedPhone: string): Promise<SmsOutcome | null> {
    const phoneLimit = parseDailySmsLimit(
      process.env.APPROVAL_SMS_DAILY_PHONE_LIMIT,
      DEFAULT_APPROVAL_SMS_DAILY_PHONE_LIMIT
    );
    const globalLimit = parseDailySmsLimit(
      process.env.APPROVAL_SMS_DAILY_GLOBAL_LIMIT,
      DEFAULT_APPROVAL_SMS_DAILY_GLOBAL_LIMIT
    );
    if (phoneLimit <= 0 || globalLimit <= 0) {
      return { status: "failed", message: APPROVAL_SMS_DAILY_LIMIT_EXCEEDED_MESSAGE };
    }
    const prisma = this.prisma;
    if (!prisma || typeof prisma.$transaction !== "function" || typeof prisma.authRateLimit?.upsert !== "function") {
      return null;
    }

    const nowMs = Date.now();
    const now = new Date(nowMs);
    const shouldPrune = nowMs - this.lastPrunedAt >= APPROVAL_SMS_RATE_LIMIT_PRUNE_INTERVAL_MS;
    const { date, year, month, day } = shanghaiDateTime(now);
    const expiresAt = shanghaiClockToUtc(year, month, day + 1, { hour: 0, minute: 0 });
    const phoneHash = createHash("sha256").update(normalizedPhone).digest("hex");
    const buckets = [
      { key: `approval-sms-phone-day:${phoneHash}:${date}`, max: phoneLimit },
      { key: `approval-sms-global-day:${date}`, max: globalLimit }
    ];
    let pruned = false;

    try {
      await prisma.$transaction(async tx => {
        if (shouldPrune && typeof tx.authRateLimit?.deleteMany === "function") {
          await tx.authRateLimit.deleteMany({ where: { expiresAt: { lt: new Date(nowMs - 86400_000) } } });
          pruned = true;
        }
        for (const bucket of buckets) {
          const updated = await tx.authRateLimit.upsert({
            where: { key: bucket.key },
            create: { key: bucket.key, hits: 1, expiresAt },
            update: { hits: { increment: 1 } }
          });
          if (updated.hits > bucket.max) {
            // Throw an internal sentinel so Prisma rolls back earlier bucket increments atomically.
            throw new ApprovalSmsQuotaExceededRollbackError();
          }
        }
      });
      if (pruned) this.lastPrunedAt = nowMs;
      return null;
    } catch (error) {
      if (error instanceof ApprovalSmsQuotaExceededRollbackError) {
        return { status: "failed", message: APPROVAL_SMS_DAILY_LIMIT_EXCEEDED_MESSAGE };
      }
      return { status: "failed", message: "审批通知短信配额校验失败，请稍后再试或联系管理员" };
    }
  }

  private async sendTemplate(phone: string, templateId: string): Promise<SmsOutcome> {
    const normalized = /^1\d{10}$/.test(phone) ? `+86${phone}` : phone;
    if (!/^\+[1-9]\d{7,14}$/.test(normalized)) return { status: "failed", message: "接收人手机号无效" };
    const quotaRejected = await this.consumeDailyQuota(normalized);
    if (quotaRejected) return quotaRejected;
    const host = "sms.tencentcloudapi.com";
    const body = JSON.stringify({
      PhoneNumberSet: [normalized], SmsSdkAppId: process.env.APPROVAL_SMS_APP_ID,
      SignName: process.env.APPROVAL_SMS_SIGN_NAME, TemplateId: templateId,
      TemplateParamSet: []
    });
    const timestamp = Math.floor(Date.now() / 1000);
    const date = new Date(timestamp * 1000).toISOString().slice(0, 10);
    const hash = (value: string) => createHash("sha256").update(value).digest("hex");
    const hmac = (key: string | Buffer, value: string) => createHmac("sha256", key).update(value).digest();
    const scope = `${date}/sms/tc3_request`;
    const canonical = `POST\n/\n\ncontent-type:application/json; charset=utf-8\nhost:${host}\n\ncontent-type;host\n${hash(body)}`;
    const signingKey = hmac(hmac(hmac(`TC3${process.env.APPROVAL_SMS_SECRET_KEY}`, date), "sms"), "tc3_request");
    const signature = createHmac("sha256", signingKey).update(`TC3-HMAC-SHA256\n${timestamp}\n${scope}\n${hash(canonical)}`).digest("hex");
    try {
      const response = await fetch(`https://${host}`, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(5000), body,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          Authorization: `TC3-HMAC-SHA256 Credential=${process.env.APPROVAL_SMS_SECRET_ID}/${scope}, SignedHeaders=content-type;host, Signature=${signature}`,
          "X-TC-Action": "SendSms", "X-TC-Version": "2021-01-11",
          "X-TC-Timestamp": String(timestamp), "X-TC-Region": process.env.APPROVAL_SMS_REGION!,
          ...(process.env.APPROVAL_SMS_SESSION_TOKEN ? { "X-TC-Token": process.env.APPROVAL_SMS_SESSION_TOKEN } : {})
        }
      });
      if (!response.ok) return { status: "unknown", message: "短信发送结果待确认，请勿重复发送" };
      const data = await response.json() as { Response?: { Error?: unknown; SendStatusSet?: Array<{ Code?: string; PhoneNumber?: string; SerialNo?: string }> } };
      if (data.Response?.Error) return { status: "failed", message: "短信服务拒绝发送，请稍后联系管理员核查" };
      const receipt = data.Response?.SendStatusSet?.find(item => item.PhoneNumber === normalized);
      if (receipt?.Code === "Ok" && receipt.SerialNo) return { status: "accepted", message: "短信已提交发送，送达以运营商结果为准", receipt: receipt.SerialNo };
      if (receipt?.Code && receipt.Code !== "Ok") return { status: "failed", message: "短信发送失败" };
      return { status: "unknown", message: "短信发送结果待确认，请勿重复发送" };
    } catch {
      return { status: "unknown", message: "短信发送结果待确认，请勿重复发送" };
    }
  }
}
