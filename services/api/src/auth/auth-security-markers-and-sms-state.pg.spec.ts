import * as bcrypt from "bcryptjs";
import { randomUUID } from "node:crypto";
import { BadRequestException, type ExecutionContext, UnauthorizedException } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { PrismaClient } from "@prisma/client";
import { AuditService } from "../audit/audit.service";
import type { PrismaService } from "../database/prisma.service";
import { signRecoveryEscapeToken } from "./auth-cookies";
import { AuthRateLimitService } from "./auth-rate-limit.service";
import { recoveryEscapeActiveMarker } from "./auth-session-markers";
import { AuthService } from "./auth.service";
import { JwtAuthGuard } from "./guards/jwt-auth.guard";
import { JwtTokenService } from "./jwt-token.service";
import { SmsVerificationService } from "./sms-verification.service";
import type { TencentSmsGateway } from "./tencent-sms.gateway";

const runtimeUrl = process.env.ISSUE918_PG16_DATABASE_URL?.trim();
const ownerUrl = process.env.ISSUE918_PG16_OWNER_DATABASE_URL?.trim();
const pg = runtimeUrl && ownerUrl ? test : test.skip;

function assertLocalDisposableUrl(raw: string) {
  const url = new URL(raw);
  expect(url.hostname).toBe("127.0.0.1");
  expect(url.pathname).toMatch(/^\/(jiangkong_[a-z0-9_]+|onboarding)$/u);
  expect(process.env.NODE_ENV).toBe("test");
}

function createAuthExecutionContext(accessToken: string): ExecutionContext {
  const request: Record<string, unknown> = {
    headers: {
      authorization: `Bearer ${accessToken}`
    }
  };
  return {
    getHandler: () => (() => undefined),
    getClass: () => class DummyController {},
    switchToHttp: () => ({
      getRequest: () => request
    })
  } as unknown as ExecutionContext;
}

describe("#918 真实 PostgreSQL 16 受限角色 AuthSecurityMarker 隔离与 SmsChallenge 状态机集成验证", () => {
  const originalEnv = { ...process.env };
  let ownerDb: PrismaClient | undefined;
  let runtimeDb: PrismaClient | undefined;

  beforeAll(async () => {
    if (!runtimeUrl || !ownerUrl) return;
    assertLocalDisposableUrl(runtimeUrl);
    assertLocalDisposableUrl(ownerUrl);
    ownerDb = new PrismaClient({ datasources: { db: { url: ownerUrl } } });
    runtimeDb = new PrismaClient({ datasources: { db: { url: runtimeUrl } } });
    await ownerDb.$connect();
    await runtimeDb.$connect();
  });

  beforeEach(() => {
    process.env.NODE_ENV = "test";
    process.env.JWT_ACCESS_SECRET = "a".repeat(48);
    process.env.JWT_REFRESH_SECRET = "b".repeat(48);
    process.env.AUTH_TRUSTED_DEVICE_SECRET = "c".repeat(48);
    process.env.AUTH_2FA_CHALLENGE_SECRET = "d".repeat(48);
    process.env.AUTH_TOP_ROLE_2FA_ENABLED = "true";
    process.env.SMS_ENABLED = "true";
    process.env.SMS_SECRET_ID = "pg-test-sms-id";
    process.env.SMS_SECRET_KEY = "pg-test-sms-key";
    process.env.SMS_SDK_APP_ID = "1400000000";
    process.env.SMS_SIGN_NAME = "本地测试签名";
    process.env.SMS_TEMPLATE_ID = "1000001";
    process.env.SMS_CODE_SECRET = "s".repeat(48);
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await runtimeDb?.$disconnect();
    await ownerDb?.$disconnect();
  });

  pg("受限角色 jiangkong_runtime 最小权限（拒绝 DELETE/TRUNCATE）与 CHECK 约束在 PG16 生效", async () => {
    const [identity] = await runtimeDb!.$queryRaw<
      Array<{ current_user: string; rolsuper: boolean; is_db_owner: boolean }>
    >`
      SELECT
        current_user,
        r.rolsuper,
        (d.datdba = r.oid) AS is_db_owner
      FROM pg_roles r
      JOIN pg_database d ON d.datname = current_database()
      WHERE r.rolname = current_user
    `;
    expect(identity.current_user).toBe("jiangkong_runtime");
    expect(identity.rolsuper).toBe(false);
    expect(identity.is_db_owner).toBe(false);

    // jiangkong_runtime 绝不允许对 AuthSecurityMarker 执行 DELETE 或 TRUNCATE
    await expect(
      runtimeDb!.$executeRawUnsafe(`DELETE FROM public."AuthSecurityMarker"`)
    ).rejects.toThrow(/42501|permission denied/i);

    await expect(
      runtimeDb!.$executeRawUnsafe(`TRUNCATE TABLE public."AuthSecurityMarker"`)
    ).rejects.toThrow(/42501|permission denied|must be owner/i);

    // CHECK 约束阻断非法 markerType、空白 key/subjectId 与非法 SmsChallenge.deliveryStatus
    await expect(
      runtimeDb!.$executeRaw`
        INSERT INTO public."AuthSecurityMarker"
          ("key", "markerType", "userId", "subjectId", "expiresAt", "createdAt", "updatedAt")
        VALUES
          ('bad-type:1', 'invalid_marker_type', 'u1', '1', NOW() + interval '1 hour', NOW(), NOW())
      `
    ).rejects.toThrow(/AuthSecurityMarker_markerType_check|23514/i);

    await expect(
      runtimeDb!.$executeRaw`
        INSERT INTO public."AuthSecurityMarker"
          ("key", "markerType", "userId", "subjectId", "expiresAt", "createdAt", "updatedAt")
        VALUES
          ('   ', 'session_revoked', 'u1', '1', NOW() + interval '1 hour', NOW(), NOW())
      `
    ).rejects.toThrow(/AuthSecurityMarker_key_nonempty_check|23514/i);

    await expect(
      runtimeDb!.$executeRaw`
        INSERT INTO public."SmsChallenge"
          ("id", "phone", "purpose", "binding", "codeHash", "attempts", "delivered", "deliveryStatus", "expiresAt", "createdAt")
        VALUES
          (${randomUUID()}, '13800138999', 'login_2fa', 'b1', 'h1', 0, false, 'unknown_status', NOW() + interval '5 minutes', NOW())
      `
    ).rejects.toThrow(/SmsChallenge_deliveryStatus_check|23514/i);
  });

  pg("受限角色下 TRUNCATE AuthRateLimit 后：已吊销会话、已吊销可信设备、已消耗逃生凭证仍 100% 拦截，活跃可信设备不受影响", async () => {
    const userId = randomUUID();
    const phone = "13900918001";
    const password = "StrongPassword#918";
    const passwordHash = await bcrypt.hash(password, 4);

    // 通过 ownerDb 预置董事长账号与岗位
    const position = await ownerDb!.position.upsert({
      where: { key: "chairman" },
      create: { id: randomUUID(), key: "chairman", name: "董事长" },
      update: {}
    });
    await ownerDb!.user.create({
      data: {
        id: userId,
        name: "测试董事长",
        phone,
        passwordHash,
        isActive: true,
        mustChangePassword: false,
        sessionVersion: 0
      }
    });
    await ownerDb!.userPosition.create({
      data: {
        id: randomUUID(),
        userId,
        positionId: position.id,
        projectId: null
      }
    });

    // 全程使用受限角色 runtimeDb 实例化真实认证服务
    const db = runtimeDb as unknown as PrismaService;
    const sentCodes: Array<{ phone: string; code: string }> = [];
    const gateway: TencentSmsGateway = {
      send: jest.fn(async (targetPhone: string, code: string) => {
        sentCodes.push({ phone: targetPhone, code });
      })
    } as unknown as TencentSmsGateway;

    const rateLimits = new AuthRateLimitService(db);
    const smsService = new SmsVerificationService(db, rateLimits, gateway);
    const tokens = new JwtTokenService();
    const audit = new AuditService(db);
    const authService = new AuthService(db, tokens, audit, smsService, rateLimits);
    const reflector = new Reflector();
    const jwtGuard = new JwtAuthGuard(reflector, tokens, db);

    // 1. 登录并完成 2FA，签发设备 A（trustedDeviceTokenA）与会话 1
    const loginA = await authService.loginWithSecurity(
      { phone, password },
      { clientIp: "127.0.0.1" }
    );
    expect(loginA.requiresTwoFactor).toBe(true);
    if (!loginA.requiresTwoFactor) throw new Error("expected 2FA");
    const codeA = sentCodes[sentCodes.length - 1]!.code;
    const verifiedA = await authService.verifyTwoFactorLogin({
      challengeToken: loginA.challengeToken,
      code: codeA
    });
    expect(verifiedA.trustedDeviceToken).toBeDefined();
    const trustedDeviceTokenA = verifiedA.trustedDeviceToken!;
    const accessToken1 = verifiedA.tokens.accessToken;
    const refreshToken1 = verifiedA.tokens.refreshToken;

    // 2. 清理 SMS 冷却窗口，完成第二次 2FA 签发独立活跃设备 B（trustedDeviceTokenB，保持未吊销）
    await ownerDb!.smsChallenge.updateMany({
      where: { phone, purpose: "login_2fa" },
      data: { createdAt: new Date(Date.now() - 120_000) }
    });
    await ownerDb!.$executeRawUnsafe(`TRUNCATE TABLE public."AuthRateLimit"`);

    const loginB = await authService.loginWithSecurity(
      { phone, password },
      { clientIp: "127.0.0.2" }
    );
    expect(loginB.requiresTwoFactor).toBe(true);
    if (!loginB.requiresTwoFactor) throw new Error("expected 2FA for device B");
    const codeB = sentCodes[sentCodes.length - 1]!.code;
    const verifiedB = await authService.verifyTwoFactorLogin({
      challengeToken: loginB.challengeToken,
      code: codeB
    });
    const trustedDeviceTokenB = verifiedB.trustedDeviceToken!;

    // 3. 验证设备 A 在吊销前可以免 2FA 登录
    const bypassBeforeRevoke = await authService.loginWithSecurity(
      { phone, password },
      { trustedDeviceToken: trustedDeviceTokenA, clientIp: "127.0.0.1" }
    );
    expect(bypassBeforeRevoke.requiresTwoFactor).toBeFalsy();

    // 4. 轮换 refreshToken1 -> 生成 session2，session1 进入宽限期（写入 AuthSecurityMarker session_rotated）
    const refreshed = await authService.refresh({ refreshToken: refreshToken1 });
    const accessToken2 = refreshed.tokens.accessToken;
    const refreshToken2 = refreshed.tokens.refreshToken;
    await expect(
      jwtGuard.canActivate(createAuthExecutionContext(accessToken1))
    ).resolves.toBe(true);

    // 5. 登出会话 2 并吊销设备 A（经 jiangkong_runtime 写入 AuthSecurityMarker session_revoked & trusted_device_revoked，零 DELETE）
    await authService.logout(
      { refreshToken: refreshToken2 },
      undefined,
      trustedDeviceTokenA
    );

    // 6. 签发一次性应急逃生凭证并消费一次（写入 invalidatedAt）
    const escapeNonce = randomUUID();
    const escapeMarker = recoveryEscapeActiveMarker(userId, escapeNonce);
    await runtimeDb!.authSecurityMarker.upsert({
      where: { key: escapeMarker.key },
      create: {
        key: escapeMarker.key,
        markerType: escapeMarker.markerType,
        userId: escapeMarker.userId,
        subjectId: escapeMarker.subjectId,
        expiresAt: new Date(Date.now() + 300_000),
        invalidatedAt: null
      },
      update: {
        expiresAt: new Date(Date.now() + 300_000),
        invalidatedAt: null
      }
    });
    const { token: escapeToken } = signRecoveryEscapeToken({
      userId,
      sessionVersion: 0,
      nonce: escapeNonce
    });
    const escapeLogin = await authService.loginWithSecurity(
      { phone, password },
      { emergencyEscapeToken: escapeToken, clientIp: "127.0.0.1" }
    );
    expect(escapeLogin.requiresTwoFactor).toBeFalsy();

    // 7. 关键断电/清表验证：彻底清空 AuthRateLimit 表！
    await ownerDb!.$executeRawUnsafe(`TRUNCATE TABLE public."AuthRateLimit"`);
    const remainingRateLimits = await ownerDb!.authRateLimit.count();
    expect(remainingRateLimits).toBe(0);

    // 8. 断言清空 AuthRateLimit 后全部安全防线 100% 有效：
    // (a) 已吊销会话 1（即使在 30s 轮换宽限期内）与会话 2 均被 JwtAuthGuard 拒绝
    await expect(
      jwtGuard.canActivate(createAuthExecutionContext(accessToken1))
    ).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(
      jwtGuard.canActivate(createAuthExecutionContext(accessToken2))
    ).rejects.toBeInstanceOf(UnauthorizedException);

    // (b) 已吊销可信设备 A 无法绕过 2FA（先将上次 2FA 发信冷却时间前移，以便观测到 requiresTwoFactor: true）
    await ownerDb!.smsChallenge.updateMany({
      where: { phone, purpose: "login_2fa" },
      data: { createdAt: new Date(Date.now() - 120_000) }
    });
    const revokedDeviceLogin = await authService.loginWithSecurity(
      { phone, password },
      { trustedDeviceToken: trustedDeviceTokenA, clientIp: "127.0.0.1" }
    );
    expect(revokedDeviceLogin.requiresTwoFactor).toBe(true);

    // (c) 未吊销活跃可信设备 B 依然免 2FA 正常放行
    const activeDeviceLogin = await authService.loginWithSecurity(
      { phone, password },
      { trustedDeviceToken: trustedDeviceTokenB, clientIp: "127.0.0.2" }
    );
    expect(activeDeviceLogin.requiresTwoFactor).toBeFalsy();

    // (d) 已消费的应急逃生凭证重放仍被 100% 拦截
    await expect(
      authService.loginWithSecurity(
        { phone, password },
        { emergencyEscapeToken: escapeToken, clientIp: "127.0.0.1" }
      )
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  pg("受限角色下 SmsChallenge 投递状态机：发信后落库失败可安全恢复，网关失败/超次/过期/并发重放全部阻断", async () => {
    const db = runtimeDb as unknown as PrismaService;
    const rateLimits = new AuthRateLimitService(db);
    let failGateway = false;
    let lastCode = "";
    const gateway: TencentSmsGateway = {
      send: jest.fn(async (_phone: string, code: string) => {
        lastCode = code;
        if (failGateway) {
          throw new Error("simulated-gateway-timeout");
        }
      })
    } as unknown as TencentSmsGateway;
    const smsService = new SmsVerificationService(db, rateLimits, gateway);

    // 1. 网关发信失败 -> 标记 deliveryStatus='failed'，即便传入真实验证码也绝不可核验通过
    const failPhone = "13900918101";
    failGateway = true;
    await expect(
      smsService.send(failPhone, "login_2fa", "127.0.0.1", "bind-fail", true)
    ).rejects.toThrow("simulated-gateway-timeout");
    const failedRow = await runtimeDb!.smsChallenge.findUnique({
      where: { phone_purpose: { phone: failPhone, purpose: "login_2fa" } }
    });
    expect(failedRow).not.toBeNull();
    expect(failedRow!.deliveryStatus).toBe("failed");
    expect(failedRow!.delivered).toBe(false);
    await expect(
      smsService.verify(failPhone, "login_2fa", lastCode, "bind-fail")
    ).rejects.toBeInstanceOf(BadRequestException);

    // 2. 网关发信成功但发信后 DB 标 delivered 失败（行停留在 sending / delivered=false）-> 真码可恢复并原子晋升
    failGateway = false;
    const recoverPhone = "13900918102";
    const updateManySpy = jest
      .spyOn(runtimeDb!.smsChallenge, "updateMany")
      .mockRejectedValue(new Error("simulated-db-post-send-outage"));

    const sendRes = await smsService.send(recoverPhone, "login_2fa", "127.0.0.1", "bind-recover", true);
    expect(sendRes).toEqual({ ok: true, retryAfterSeconds: 60 });
    updateManySpy.mockRestore();

    const stuckRow = await runtimeDb!.smsChallenge.findUnique({
      where: { phone_purpose: { phone: recoverPhone, purpose: "login_2fa" } }
    });
    expect(stuckRow).not.toBeNull();
    expect(stuckRow!.deliveryStatus).toBe("sending");
    expect(stuckRow!.delivered).toBe(false);
    expect(stuckRow!.consumedAt).toBeNull();

    // 2a. 错码不晋升状态，只递增 attempts
    const wrongCode = lastCode === "000000" ? "111111" : "000000";
    await expect(
      smsService.verify(recoverPhone, "login_2fa", wrongCode, "bind-recover")
    ).rejects.toBeInstanceOf(BadRequestException);
    const afterWrong = await runtimeDb!.smsChallenge.findUnique({
      where: { phone_purpose: { phone: recoverPhone, purpose: "login_2fa" } }
    });
    expect(afterWrong!.deliveryStatus).toBe("sending");
    expect(afterWrong!.delivered).toBe(false);
    expect(afterWrong!.attempts).toBe(1);
    expect(afterWrong!.consumedAt).toBeNull();

    // 2b. 真码恢复校验成功，原子晋升为 delivered + consumedAt
    await expect(
      smsService.verify(recoverPhone, "login_2fa", lastCode, "bind-recover")
    ).resolves.toBeUndefined();
    const afterRecover = await runtimeDb!.smsChallenge.findUnique({
      where: { phone_purpose: { phone: recoverPhone, purpose: "login_2fa" } }
    });
    expect(afterRecover!.deliveryStatus).toBe("delivered");
    expect(afterRecover!.delivered).toBe(true);
    expect(afterRecover!.consumedAt).not.toBeNull();
    expect(afterRecover!.attempts).toBe(2);

    // 2c. 恢复后重放必须拒绝
    await expect(
      smsService.verify(recoverPhone, "login_2fa", lastCode, "bind-recover")
    ).rejects.toBeInstanceOf(BadRequestException);

    // 3. sending 状态下达到 5 次最大错码上限 -> 第 6 次真码也必须拒绝
    const maxAttemptsPhone = "13900918103";
    const spyMax = jest
      .spyOn(runtimeDb!.smsChallenge, "updateMany")
      .mockRejectedValue(new Error("simulated-db-outage"));
    await smsService.send(maxAttemptsPhone, "login_2fa", "127.0.0.1", "bind-max", true);
    spyMax.mockRestore();
    const realCodeMax = lastCode;
    const wrongCodeMax = realCodeMax === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i++) {
      await expect(
        smsService.verify(maxAttemptsPhone, "login_2fa", wrongCodeMax, "bind-max")
      ).rejects.toBeInstanceOf(BadRequestException);
    }
    await expect(
      smsService.verify(maxAttemptsPhone, "login_2fa", realCodeMax, "bind-max")
    ).rejects.toBeInstanceOf(BadRequestException);
    const exhaustedRow = await runtimeDb!.smsChallenge.findUnique({
      where: { phone_purpose: { phone: maxAttemptsPhone, purpose: "login_2fa" } }
    });
    expect(exhaustedRow!.attempts).toBe(5);
    expect(exhaustedRow!.consumedAt).toBeNull();
    expect(exhaustedRow!.deliveryStatus).toBe("sending");

    // 4. sending 状态下过期 -> 真码必须拒绝
    const expiredPhone = "13900918104";
    const spyExp = jest
      .spyOn(runtimeDb!.smsChallenge, "updateMany")
      .mockRejectedValue(new Error("simulated-db-outage"));
    await smsService.send(expiredPhone, "login_2fa", "127.0.0.1", "bind-exp", true);
    spyExp.mockRestore();
    const realCodeExp = lastCode;
    await ownerDb!.smsChallenge.update({
      where: { phone_purpose: { phone: expiredPhone, purpose: "login_2fa" } },
      data: { expiresAt: new Date(Date.now() - 10_000) }
    });
    await expect(
      smsService.verify(expiredPhone, "login_2fa", realCodeExp, "bind-exp")
    ).rejects.toBeInstanceOf(BadRequestException);

    // 5. 真实 PostgreSQL FOR UPDATE 并发验证（5 路并发真码核验 sending 行 -> 严格 1 成功 4 拒绝）
    const concPhone = "13900918105";
    const spyConc = jest
      .spyOn(runtimeDb!.smsChallenge, "updateMany")
      .mockRejectedValue(new Error("simulated-db-outage"));
    await smsService.send(concPhone, "login_2fa", "127.0.0.1", "bind-conc", true);
    spyConc.mockRestore();
    const realCodeConc = lastCode;
    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () =>
        smsService.verify(concPhone, "login_2fa", realCodeConc, "bind-conc")
      )
    );
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(4);
    const concRow = await runtimeDb!.smsChallenge.findUnique({
      where: { phone_purpose: { phone: concPhone, purpose: "login_2fa" } }
    });
    expect(concRow!.deliveryStatus).toBe("delivered");
    expect(concRow!.delivered).toBe(true);
    expect(concRow!.consumedAt).not.toBeNull();
  });
});
