import { BadRequestException, Injectable, Logger, ServiceUnavailableException } from "@nestjs/common";
import { createHmac, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { PrismaService } from "../database/prisma.service";
import { AuthRateLimitService, type AuthRateLimitBucket } from "./auth-rate-limit.service";
import {
  assertSmsDeliveryTransition,
  buildSmsDeliveryStateData,
  isSmsDeliveryVerifiable,
  resolveSmsDeliveryStatus,
  type SmsDeliveryStatus
} from "./sms-challenge-state";
import { TencentSmsGateway } from "./tencent-sms.gateway";

export type { SmsDeliveryStatus } from "./sms-challenge-state";
export type SmsPurpose = "register" | "reset" | "change_phone" | "login_2fa";

const SMS_COOLDOWN_MS = 60_000;
const SMS_CHALLENGE_TTL_MS = 300_000;
const SMS_MAX_VERIFY_ATTEMPTS = 5;
const DELIVERY_MARK_RETRY_DELAYS_MS = [50, 150] as const;

@Injectable()
export class SmsVerificationService {
  private readonly logger = new Logger(SmsVerificationService.name);

  constructor(private readonly prisma: PrismaService, private readonly limits: AuthRateLimitService, private readonly gateway: TencentSmsGateway) {}

  get rateLimiter(): AuthRateLimitService {
    return this.limits;
  }

  enabled() {
    return process.env.SMS_ENABLED === "true" && ["SMS_SECRET_ID", "SMS_SECRET_KEY", "SMS_SDK_APP_ID", "SMS_SIGN_NAME", "SMS_TEMPLATE_ID"]
      .every((key) => Boolean(process.env[key]?.trim())) && (process.env.SMS_CODE_SECRET?.length ?? 0) >= 32;
  }

  assertEnabled() {
    if (!this.enabled()) throw new ServiceUnavailableException("短信验证暂未开通，请联系综合部或董事长核验身份、重置密码");
  }

  private entryThrottleBuckets(phone: string, purpose: SmsPurpose, address: string): AuthRateLimitBucket[] {
    if (purpose === "login_2fa") {
      return [
        { scope: "sms-entry-ip-hour:login_2fa", value: address, seconds: 3600, max: 100 }
      ];
    }
    if (purpose === "register") {
      return [
        { scope: "sms-entry-ip-phone-minute:register", value: `${address}:${phone}`, seconds: 60, max: 1 },
        { scope: "sms-entry-ip-phone-day:register", value: `${address}:${phone}`, seconds: 86400, max: 3 },
        { scope: "sms-entry-ip-hour:register", value: address, seconds: 3600, max: 10 },
        { scope: "sms-entry-ip-day:register", value: address, seconds: 86400, max: 20 }
      ];
    }
    if (purpose === "reset") {
      return [
        { scope: "sms-entry-ip-phone-minute:reset", value: `${address}:${phone}`, seconds: 60, max: 1 },
        { scope: "sms-entry-ip-phone-day:reset", value: `${address}:${phone}`, seconds: 86400, max: 5 },
        { scope: "sms-entry-ip-hour:reset", value: address, seconds: 3600, max: 20 },
        { scope: "sms-entry-ip-day:reset", value: address, seconds: 86400, max: 50 }
      ];
    }
    return [
      { scope: "sms-entry-ip-phone-minute:change_phone", value: `${address}:${phone}`, seconds: 60, max: 1 },
      { scope: "sms-entry-ip-phone-day:change_phone", value: `${address}:${phone}`, seconds: 86400, max: 5 },
      { scope: "sms-entry-ip-hour:change_phone", value: address, seconds: 3600, max: 40 }
    ];
  }

  private deliveryQuotaBuckets(phone: string, purpose: SmsPurpose): AuthRateLimitBucket[] {
    // 按最细粒度到最粗粒度排列，并按用途物理隔离 scope（杜绝匿名 register/reset 消耗 login_2fa 配额）
    if (purpose === "login_2fa") {
      return [
        { scope: "sms-phone-minute:login_2fa", value: phone, seconds: 60, max: 1 },
        { scope: "sms-phone-day:login_2fa", value: phone, seconds: 86400, max: 10 },
        { scope: "sms-global-day:login_2fa", value: "all", seconds: 86400, max: 200 }
      ];
    }
    if (purpose === "register") {
      return [
        { scope: "sms-phone-minute:register", value: phone, seconds: 60, max: 1 },
        { scope: "sms-phone-day:register", value: phone, seconds: 86400, max: 3 },
        { scope: "sms-global-day:register", value: "all", seconds: 86400, max: 30 }
      ];
    }
    if (purpose === "reset") {
      return [
        { scope: "sms-phone-minute:reset", value: phone, seconds: 60, max: 1 },
        { scope: "sms-phone-day:reset", value: phone, seconds: 86400, max: 5 },
        { scope: "sms-global-day:reset", value: "all", seconds: 86400, max: 100 }
      ];
    }
    return [
      { scope: "sms-phone-minute:change_phone", value: phone, seconds: 60, max: 1 },
      { scope: "sms-phone-day:change_phone", value: phone, seconds: 86400, max: 5 },
      { scope: "sms-global-day:change_phone", value: "all", seconds: 86400, max: 100 }
    ];
  }

  async send(phone: string, purpose: SmsPurpose, address: string, binding: string, eligible = true) {
    this.assertEnabled();
    // 第一阶段：防枚举/匿名入口节流（与真实发信配额彻底解耦，无论 eligible 真假返回完全同构）
    await this.limits.take(this.entryThrottleBuckets(phone, purpose, address));
    if (!eligible) return { ok: true, retryAfterSeconds: 60 };

    const now = new Date();
    const recent = await this.prisma.smsChallenge.findFirst({
      where: { phone, purpose },
      orderBy: { createdAt: "desc" }
    });
    if (recent && recent.createdAt.getTime() + SMS_COOLDOWN_MS > now.getTime()) {
      if (purpose === "login_2fa") {
        throw new BadRequestException("请等待60秒后再获取验证码");
      }
      return { ok: true, retryAfterSeconds: 60 };
    }

    // 第二阶段：仅 eligible === true 准备真实发信时才扣减按用途物理隔离的真实发信配额
    const deliveryBuckets = this.deliveryQuotaBuckets(phone, purpose);
    if (purpose === "login_2fa") {
      await this.limits.take(deliveryBuckets);
    } else {
      const allowed = await this.limits.tryTake(deliveryBuckets);
      // 匿名/敏感用途超真实发信配额时静默同构返回，避免跨 IP 探测泄露手机号是否已注册
      if (!allowed) return { ok: true, retryAfterSeconds: 60 };
    }

    const code = String(randomInt(0, 1000000)).padStart(6, "0");
    const id = randomUUID();
    const data = {
      id,
      binding,
      codeHash: this.hash(`${id}:${phone}:${purpose}:${code}`),
      attempts: 0,
      ...buildSmsDeliveryStateData("sending"),
      consumedAt: null,
      createdAt: now,
      expiresAt: new Date(now.getTime() + SMS_CHALLENGE_TTL_MS)
    };
    const reserved = await this.prisma.$transaction(async (tx) => {
      // 60 秒库锁严格按 (phone, purpose) 隔离，杜绝匿名 reset 卡死高管 login_2fa
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`sms:${phone}:${purpose}`}))`;
      const previous = await tx.smsChallenge.findFirst({ where: { phone, purpose }, orderBy: { createdAt: "desc" } });
      if (previous && previous.createdAt.getTime() + SMS_COOLDOWN_MS > now.getTime()) return false;
      await tx.smsChallenge.upsert({ where: { phone_purpose: { phone, purpose } },
        create: { ...data, phone, purpose }, update: data });
      return true;
    });
    if (!reserved) {
      if (purpose === "login_2fa") {
        throw new BadRequestException("请等待60秒后再获取验证码");
      }
      return { ok: true, retryAfterSeconds: 60 };
    }
    try {
      await this.gateway.send(phone, code);
    } catch (error) {
      await this.persistDeliveryTransitionWithRetry(id, "failed");
      throw error;
    }
    await this.persistDeliveryTransitionWithRetry(id, "delivered");
    return { ok: true, retryAfterSeconds: 60 };
  }

  async verify(phone: string, purpose: SmsPurpose, code: string | undefined, binding: string) {
    this.assertEnabled();
    if (!code || !/^\d{6}$/u.test(code)) throw new BadRequestException("请输入6位短信验证码");
    const valid = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "SmsChallenge" WHERE "phone" = ${phone} AND "purpose" = ${purpose} FOR UPDATE`;
      const now = new Date();
      const row = await tx.smsChallenge.findUnique({ where: { phone_purpose: { phone, purpose } } });
      if (!row) return false;
      const deliveryStatus = resolveSmsDeliveryStatus(row);
      if (
        !isSmsDeliveryVerifiable(deliveryStatus) ||
        row.consumedAt ||
        row.expiresAt <= now ||
        row.attempts >= SMS_MAX_VERIFY_ATTEMPTS
      ) {
        return false;
      }
      const expected = Buffer.from(this.hash(`${row.id}:${phone}:${purpose}:${code}`), "hex");
      const stored = Buffer.from(row.codeHash, "hex");
      const matches = row.binding === binding && expected.length === stored.length && timingSafeEqual(expected, stored);
      const needsDeliveryPromotion = deliveryStatus === "sending";
      if (matches && needsDeliveryPromotion) {
        assertSmsDeliveryTransition(deliveryStatus, "delivered");
      }
      const deliverySyncData =
        matches && (needsDeliveryPromotion || !row.delivered)
          ? buildSmsDeliveryStateData("delivered")
          : {};
      await tx.smsChallenge.update({
        where: { id: row.id },
        data: {
          attempts: { increment: 1 },
          ...(matches ? { consumedAt: now, ...deliverySyncData } : {})
        }
      });
      return matches;
    });
    if (!valid) throw new BadRequestException("验证码不正确、已使用或已过期，请重新获取");
  }

  private async persistDeliveryTransitionWithRetry(
    id: string,
    targetStatus: Extract<SmsDeliveryStatus, "delivered" | "failed">
  ): Promise<boolean> {
    assertSmsDeliveryTransition("sending", targetStatus);
    const totalAttempts = DELIVERY_MARK_RETRY_DELAYS_MS.length + 1;
    for (let attempt = 0; attempt < totalAttempts; attempt++) {
      try {
        await this.prisma.smsChallenge.updateMany({
          where: { id, consumedAt: null, deliveryStatus: "sending" },
          data: buildSmsDeliveryStateData(targetStatus)
        });
        return true;
      } catch {
        if (attempt < DELIVERY_MARK_RETRY_DELAYS_MS.length) {
          await new Promise((resolve) => setTimeout(resolve, DELIVERY_MARK_RETRY_DELAYS_MS[attempt]));
        }
      }
    }
    this.logger.warn(`SmsChallenge mark-${targetStatus} persistence failed (id=${id})`);
    return false;
  }

  private hash(value: string) { return createHmac("sha256", process.env.SMS_CODE_SECRET!).update(value).digest("hex"); }
}
