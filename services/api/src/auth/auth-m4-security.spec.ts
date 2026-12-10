import * as bcrypt from "bcryptjs";
import { createHmac, randomUUID } from "node:crypto";
import { BadRequestException, HttpException, NotFoundException, UnauthorizedException } from "@nestjs/common";
import { configureApiSecurity } from "../api-security";
import { runWithRequestContext } from "../common/request-id";
import { AuthController } from "./auth.controller";
import {
  formatHttpOnlyCookie,
  parseCookieHeader,
  REFRESH_TOKEN_COOKIE_NAME,
  signTrustedDeviceToken,
  signTwoFactorChallengeToken,
  TRUSTED_DEVICE_COOKIE_NAME,
  verifyTrustedDeviceToken,
  verifyTwoFactorChallengeToken
} from "./auth-cookies";
import { AuthRateLimitService } from "./auth-rate-limit.service";
import { AuthService } from "./auth.service";
import { AccountRateLimitGuard } from "./guards/account-rate-limit.guard";
import { JwtTokenService } from "./jwt-token.service";
import { SmsVerificationService } from "./sms-verification.service";

function createMockResponse() {
  const headers = new Map<string, string[]>();
  return {
    headers,
    append(name: string, value: string | string[]) {
      const existing = headers.get(name) ?? [];
      headers.set(name, existing.concat(value));
    },
    setHeader(name: string, value: string | string[]) {
      headers.set(name, Array.isArray(value) ? value : [value]);
    },
    getHeader(name: string) {
      return headers.get(name);
    }
  };
}

describe("M4 Auth Security (Active Sessions, Top-Role 2FA, HttpOnly Cookies, Screen Unlock)", () => {
  const originalEnv = { ...process.env };
  const smsSecret = "s".repeat(40);

  let prisma: {
    $transaction: jest.Mock;
    $executeRaw: jest.Mock;
    $queryRaw: jest.Mock;
    user: { findUnique: jest.Mock; update: jest.Mock };
    refreshToken: {
      create: jest.Mock;
      findUnique: jest.Mock;
      findFirst: jest.Mock;
      findMany: jest.Mock;
      update: jest.Mock;
      updateMany: jest.Mock;
    };
    userPosition: { findMany: jest.Mock };
    projectMember: { findMany: jest.Mock };
    position: { findMany: jest.Mock };
    auditLog: { create: jest.Mock; findMany: jest.Mock };
    smsChallenge: {
      findFirst: jest.Mock;
      findUnique: jest.Mock;
      upsert: jest.Mock;
      update: jest.Mock;
      updateMany: jest.Mock;
    };
    authRateLimit: { deleteMany: jest.Mock; upsert: jest.Mock };
  };

  let tokens: JwtTokenService;
  let smsGateway: { send: jest.Mock };
  let smsService: SmsVerificationService;
  let authService: AuthService;
  let controller: AuthController;
  let storedSmsRow: {
    id: string;
    phone: string;
    purpose: string;
    binding: string;
    codeHash: string;
    attempts: number;
    delivered: boolean;
    consumedAt: Date | null;
    expiresAt: Date;
    createdAt: Date;
  } | null;
  let lastSentSmsCode: string | null;

  beforeEach(() => {
    process.env = {
      ...originalEnv,
      NODE_ENV: "test",
      JWT_ACCESS_SECRET: "a".repeat(36),
      JWT_REFRESH_SECRET: "r".repeat(36),
      SMS_ENABLED: "true",
      SMS_SECRET_ID: "i".repeat(20),
      SMS_SECRET_KEY: "k".repeat(20),
      SMS_SDK_APP_ID: "1".repeat(10),
      SMS_SIGN_NAME: "建工智管",
      SMS_TEMPLATE_ID: "2".repeat(8),
      SMS_CODE_SECRET: smsSecret
    };
    delete process.env.AUTH_TOP_ROLE_2FA_ENABLED;
    delete process.env.AUTH_COOKIE_REFRESH_ONLY;
    delete process.env.AUTH_COOKIE_SECURE;

    storedSmsRow = null;
    lastSentSmsCode = null;

    prisma = {
      $transaction: jest.fn(),
      $executeRaw: jest.fn().mockResolvedValue(0),
      $queryRaw: jest.fn().mockResolvedValue([]),
      user: { findUnique: jest.fn(), update: jest.fn().mockResolvedValue({}) },
      refreshToken: {
        create: jest.fn().mockResolvedValue({}),
        findUnique: jest.fn(),
        findFirst: jest.fn(),
        findMany: jest.fn().mockResolvedValue([]),
        update: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({ count: 0 })
      },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      auditLog: {
        create: jest.fn().mockResolvedValue({}),
        findMany: jest.fn().mockResolvedValue([])
      },
      smsChallenge: {
        findFirst: jest.fn(async () => storedSmsRow),
        findUnique: jest.fn(async () => storedSmsRow),
        upsert: jest.fn(async ({ create }: { create: NonNullable<typeof storedSmsRow> }) => {
          storedSmsRow = { ...create };
          return storedSmsRow;
        }),
        update: jest.fn(async ({ data }: { data: { attempts?: { increment: number }; consumedAt?: Date } }) => {
          if (storedSmsRow) {
            if (data.attempts?.increment) storedSmsRow.attempts += data.attempts.increment;
            if (data.consumedAt) storedSmsRow.consumedAt = data.consumedAt;
          }
          return storedSmsRow;
        }),
        updateMany: jest.fn(async ({ data }: { data: { delivered?: boolean } }) => {
          if (storedSmsRow && data.delivered !== undefined) {
            storedSmsRow.delivered = data.delivered;
          }
          return { count: 1 };
        })
      },
      authRateLimit: {
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
        upsert: jest.fn().mockResolvedValue({ hits: 1 })
      }
    };
    prisma.$transaction.mockImplementation(async (callback) => callback(prisma));

    tokens = new JwtTokenService();
    smsGateway = {
      send: jest.fn(async (_phone: string, code: string) => {
        lastSentSmsCode = code;
      })
    };
    smsService = new SmsVerificationService(
      prisma as never,
      new AuthRateLimitService(prisma as never),
      smsGateway as never
    );
    authService = new AuthService(prisma as never, tokens, undefined, smsService);
    controller = new AuthController(authService, tokens);
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  describe("Active sessions & remote logout", () => {
    it("lists active sessions enriched with device, IP, login time, last active, and isCurrent", async () => {
      const currentId = randomUUID();
      const otherId = randomUUID();
      const loginTime = new Date("2026-12-10T01:00:00.000Z");
      const refreshTime = new Date("2026-12-10T03:30:00.000Z");
      const otherTime = new Date("2026-12-09T10:00:00.000Z");

      prisma.refreshToken.findMany.mockResolvedValue([
        {
          id: currentId,
          userId: "user-1",
          tokenHash: "hash-current",
          createdAt: refreshTime,
          expiresAt: new Date(Date.now() + 86_400_000),
          revokedAt: null
        },
        {
          id: otherId,
          userId: "user-1",
          tokenHash: "hash-other",
          createdAt: otherTime,
          expiresAt: new Date(Date.now() + 86_400_000),
          revokedAt: null
        }
      ]);
      prisma.auditLog.findMany.mockResolvedValue([
        {
          id: "log-refresh",
          action: "auth.session.refresh",
          ipAddress: "118.112.10.20",
          userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
          createdAt: refreshTime,
          metadata: { sessionId: currentId, previousSessionId: "origin-session-id" }
        },
        {
          id: "log-origin",
          action: "auth.login",
          ipAddress: "118.112.10.20",
          userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
          createdAt: loginTime,
          metadata: { sessionId: "origin-session-id", loginAt: loginTime.toISOString() }
        },
        {
          id: "log-other",
          action: "auth.login",
          ipAddress: "183.221.45.67",
          userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1",
          createdAt: otherTime,
          metadata: { sessionId: otherId, loginAt: otherTime.toISOString() }
        }
      ]);

      const result = await authService.listActiveSessions({
        id: "user-1",
        name: "董事长",
        phone: "13800000001",
        sessionId: currentId
      });

      expect(result.currentSessionId).toBe(currentId);
      expect(result.sessions).toHaveLength(2);
      expect(result.sessions[0]).toMatchObject({
        id: currentId,
        deviceLabel: "Chrome / macOS",
        ipAddress: "118.112.10.20",
        loginAt: loginTime.toISOString(),
        lastActiveAt: refreshTime.toISOString(),
        isCurrent: true
      });
      expect(result.sessions[1]).toMatchObject({
        id: otherId,
        deviceLabel: "Safari / iOS",
        ipAddress: "183.221.45.67",
        loginAt: otherTime.toISOString(),
        isCurrent: false
      });
    });

    it("revokes a specific session with audit log and rejects unknown/foreign session", async () => {
      const targetId = randomUUID();
      const currentId = randomUUID();
      prisma.refreshToken.findFirst
        .mockResolvedValueOnce({ id: currentId })
        .mockResolvedValueOnce({
          id: targetId,
          userId: "user-1",
          revokedAt: null
        });

      const revoked = await authService.revokeSession(
        { id: "user-1", name: "测试", phone: "13800000001", sessionId: currentId },
        targetId
      );

      expect(revoked).toEqual({
        ok: true,
        revokedSessionId: targetId,
        revokedCurrent: false
      });
      expect(prisma.refreshToken.update).toHaveBeenCalledWith({
        where: { id: targetId },
        data: { revokedAt: expect.any(Date) }
      });
      expect(prisma.auditLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          actorUserId: "user-1",
          action: "auth.session.revoke",
          metadata: expect.objectContaining({ sessionId: targetId, revokedCurrent: false })
        })
      });

      prisma.refreshToken.findFirst
        .mockResolvedValueOnce({ id: currentId })
        .mockResolvedValueOnce(null);
      await expect(
        authService.revokeSession(
          { id: "user-1", name: "测试", phone: "13800000001", sessionId: currentId },
          randomUUID()
        )
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it("revokes all other devices while keeping current session intact and recording audit", async () => {
      const currentId = randomUUID();
      prisma.refreshToken.findFirst.mockResolvedValueOnce({ id: currentId });
      prisma.refreshToken.updateMany.mockResolvedValue({ count: 3 });

      const result = await authService.revokeOtherSessions({
        id: "user-1",
        name: "测试",
        phone: "13800000001",
        sessionId: currentId
      });

      expect(result).toEqual({
        ok: true,
        revokedCount: 3,
        keptSessionId: currentId
      });
      expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
        where: {
          userId: "user-1",
          revokedAt: null,
          id: { not: currentId }
        },
        data: { revokedAt: expect.any(Date) }
      });
      expect(prisma.auditLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          actorUserId: "user-1",
          action: "auth.session.revoke_others",
          metadata: { keptSessionId: currentId, revokedCount: 3 }
        })
      });
    });

    it("rejects session revocation with 401 when caller session was already revoked in DB", async () => {
      const revokedSessionId = randomUUID();
      const victimSessionId = randomUUID();
      prisma.refreshToken.findFirst.mockResolvedValue(null);

      await expect(
        authService.revokeOtherSessions({
          id: "user-1",
          name: "测试",
          phone: "13800000001",
          sessionId: revokedSessionId
        })
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();

      await expect(
        authService.revokeSession(
          {
            id: "user-1",
            name: "测试",
            phone: "13800000001",
            sessionId: revokedSessionId
          },
          victimSessionId
        )
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(prisma.refreshToken.update).not.toHaveBeenCalled();
    });

    it("records auth.login.failed audit log with masked phone and never logs raw passwords", async () => {
      prisma.user.findUnique.mockResolvedValueOnce(null);
      await expect(
        authService.login({ phone: "13800138999", password: "SecretWrongPassword!99" })
      ).rejects.toBeInstanceOf(UnauthorizedException);

      expect(prisma.auditLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          actorUserId: null,
          action: "auth.login.failed",
          metadata: expect.objectContaining({
            maskedPhone: "138****8999",
            reason: "user_not_found"
          })
        })
      });

      prisma.auditLog.create.mockClear();
      prisma.user.findUnique.mockResolvedValueOnce({
        id: "user-wrong-pw",
        name: "测试",
        phone: "13800138999",
        passwordHash: await bcrypt.hash("CorrectPassword!88", 10),
        isActive: true,
        temporaryPasswordExpiresAt: null
      });
      await expect(
        authService.login({ phone: "13800138999", password: "SecretWrongPassword!99" })
      ).rejects.toBeInstanceOf(UnauthorizedException);

      expect(prisma.auditLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          actorUserId: "user-wrong-pw",
          action: "auth.login.failed",
          businessId: "user-wrong-pw",
          metadata: expect.objectContaining({
            maskedPhone: "138****8999",
            reason: "invalid_password"
          })
        })
      });
      expect(JSON.stringify(prisma.auditLog.create.mock.calls)).not.toContain("SecretWrongPassword!99");
      expect(JSON.stringify(prisma.auditLog.create.mock.calls)).not.toContain("13800138999");
    });
  });

  describe("Top-role untrusted-device SMS 2FA", () => {
    async function seedTopRoleUser(roleKey: string) {
      const passwordHash = await bcrypt.hash("Jgzg@2026Strong", 10);
      prisma.user.findUnique.mockResolvedValue({
        id: "exec-1",
        name: "杨总",
        phone: "13800138000",
        passwordHash,
        mustChangePassword: false,
        isActive: true,
        sessionVersion: 2
      });
      prisma.userPosition.findMany.mockResolvedValue([{ positionId: "pos-1", projectId: null }]);
      prisma.position.findMany.mockResolvedValue([{ id: "pos-1", key: roleKey }]);
      prisma.projectMember.findMany.mockResolvedValue([]);
    }

    it("keeps normal login when AUTH_TOP_ROLE_2FA_ENABLED is not enabled", async () => {
      await seedTopRoleUser("chairman");
      const res = createMockResponse();

      const result = await controller.login(
        { phone: "13800138000", password: "Jgzg@2026Strong" },
        { headers: {}, socket: { remoteAddress: "127.0.0.1" } },
        res
      );

      expect("requiresTwoFactor" in result && result.requiresTwoFactor).toBe(false);
      expect(smsGateway.send).not.toHaveBeenCalled();
      expect(res.headers.get("Set-Cookie")?.[0]).toContain(`${REFRESH_TOKEN_COOKIE_NAME}=`);
    });

    it("does not challenge non-top-role users even when AUTH_TOP_ROLE_2FA_ENABLED=true", async () => {
      process.env.AUTH_TOP_ROLE_2FA_ENABLED = "true";
      await seedTopRoleUser("contract_staff");
      const res = createMockResponse();

      const result = await controller.login(
        { phone: "13800138000", password: "Jgzg@2026Strong" },
        { headers: {}, socket: { remoteAddress: "127.0.0.1" } },
        res
      );

      expect("tokens" in result).toBe(true);
      expect(smsGateway.send).not.toHaveBeenCalled();
    });

    it.each(["chairman", "general_manager", "finance_director", "super_admin"])(
      "challenges %s on untrusted device, verifies OTP, sets 30-day trusted cookie, and bypasses 2FA next login",
      async (roleKey) => {
        process.env.AUTH_TOP_ROLE_2FA_ENABLED = "true";
        await seedTopRoleUser(roleKey);
        const loginRes = createMockResponse();

        const step1 = await runWithRequestContext(
          { requestId: "REQ-2FA1", ipAddress: "118.112.1.5", userAgent: "Chrome/131.0 Windows NT 10.0" },
          () =>
            controller.login(
              { phone: "13800138000", password: "Jgzg@2026Strong" },
              { headers: {}, socket: { remoteAddress: "127.0.0.1" } },
              loginRes
            )
        );

        expect(step1).toMatchObject({
          requiresTwoFactor: true,
          challengeToken: expect.any(String),
          maskedPhone: "138****8000",
          retryAfterSeconds: 60
        });
        expect(loginRes.headers.get("Set-Cookie")).toBeUndefined();
        expect(smsGateway.send).toHaveBeenCalledTimes(1);
        expect(lastSentSmsCode).toMatch(/^\d{6}$/u);

        const challengeToken = (step1 as { challengeToken: string }).challengeToken;

        // Wrong OTP fails closed
        await expect(
          controller.verifyTwoFactor(
            { challengeToken, code: lastSentSmsCode === "000000" ? "111111" : "000000" },
            { headers: {} },
            createMockResponse()
          )
        ).rejects.toBeInstanceOf(BadRequestException);

        // Correct OTP succeeds & issues HttpOnly trusted-device + refresh cookies
        const verifyRes = createMockResponse();
        const step2 = await controller.verifyTwoFactor(
          { challengeToken, code: lastSentSmsCode! },
          { headers: { "x-forwarded-proto": "https" }, socket: { remoteAddress: "127.0.0.1" } },
          verifyRes
        );

        expect(step2.user.id).toBe("exec-1");
        expect(step2.tokens.accessToken).toEqual(expect.any(String));
        const setCookies = verifyRes.headers.get("Set-Cookie") ?? [];
        const refreshSetCookie = setCookies.find((c) => c.startsWith(`${REFRESH_TOKEN_COOKIE_NAME}=`));
        const trustedSetCookie = setCookies.find((c) => c.startsWith(`${TRUSTED_DEVICE_COOKIE_NAME}=`));
        expect(refreshSetCookie).toContain("HttpOnly");
        expect(refreshSetCookie).toContain("SameSite=Lax");
        expect(refreshSetCookie).toContain("Path=/api/auth");
        expect(refreshSetCookie).toContain("Secure");
        expect(trustedSetCookie).toContain("HttpOnly");
        expect(trustedSetCookie).toContain("Max-Age=2592000");
        expect(trustedSetCookie).toContain("Secure");

        // Replay of consumed OTP fails closed
        await expect(
          controller.verifyTwoFactor(
            { challengeToken, code: lastSentSmsCode! },
            { headers: {} },
            createMockResponse()
          )
        ).rejects.toBeInstanceOf(BadRequestException);

        // Next login with trusted-device cookie skips 2FA!
        const trustedValue = trustedSetCookie!.split(";")[0];
        const nextLoginRes = createMockResponse();
        const step3 = await controller.login(
          { phone: "13800138000", password: "Jgzg@2026Strong" },
          { headers: { cookie: trustedValue }, socket: { remoteAddress: "127.0.0.1" } },
          nextLoginRes
        );
        expect("tokens" in step3).toBe(true);
        expect(smsGateway.send).toHaveBeenCalledTimes(1);
      }
    );

    it("rejects expired or tampered challenge and trusted-device tokens using timingSafeEqual", () => {
      const now = Math.floor(Date.now() / 1000);
      const { token } = signTwoFactorChallengeToken({
        userId: "exec-1",
        sessionVersion: 1,
        phone: "13800138000",
        nowSeconds: now - 400
      });
      expect(verifyTwoFactorChallengeToken(token, now)).toBeNull();

      const trusted = signTrustedDeviceToken({ userId: "exec-1", sessionVersion: 1, nowSeconds: now });
      const tampered = `${trusted.slice(0, -1)}${trusted.endsWith("A") ? "B" : "A"}`;
      expect(verifyTrustedDeviceToken(tampered, { userId: "exec-1", sessionVersion: 1, nowSeconds: now })).toBeNull();
      // Session version change (e.g., password reset) invalidates trusted device cookie
      expect(verifyTrustedDeviceToken(trusted, { userId: "exec-1", sessionVersion: 2, nowSeconds: now })).toBeNull();
    });
  });

  describe("HttpOnly refresh cookies, cookie-only mode, screen unlock, and API security headers", () => {
    it("refreshes and logs out using HttpOnly cookie without body refreshToken", async () => {
      const refreshToken = tokens.signRefreshToken({
        id: "user-1",
        name: "测试",
        phone: "13800000001",
        sessionVersion: 0
      });
      const tokenHash = tokens.hashToken(refreshToken);
      prisma.refreshToken.findUnique.mockResolvedValue({
        id: randomUUID(),
        userId: "user-1",
        tokenHash,
        expiresAt: new Date(Date.now() + 60_000),
        revokedAt: null
      });
      prisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });
      prisma.user.findUnique.mockResolvedValue({
        id: "user-1",
        name: "测试",
        phone: "13800000001",
        isActive: true,
        sessionVersion: 0
      });

      const refreshRes = createMockResponse();
      const refreshed = await controller.refresh(
        {},
        { headers: { cookie: `${REFRESH_TOKEN_COOKIE_NAME}=${encodeURIComponent(refreshToken)}` } },
        refreshRes
      );
      expect(refreshed.tokens.accessToken).toEqual(expect.any(String));
      expect(refreshRes.headers.get("Set-Cookie")?.[0]).toContain(`${REFRESH_TOKEN_COOKIE_NAME}=`);

      const logoutRes = createMockResponse();
      const loggedOut = await controller.logout(
        {},
        { headers: { cookie: `${REFRESH_TOKEN_COOKIE_NAME}=${encodeURIComponent(refreshToken)}` } },
        logoutRes
      );
      expect(loggedOut).toEqual({ ok: true });
      expect(logoutRes.headers.get("Set-Cookie")?.[0]).toContain("Max-Age=0");
    });

    it("omits refreshToken from JSON body when AUTH_COOKIE_REFRESH_ONLY=true while setting HttpOnly cookie", async () => {
      process.env.AUTH_COOKIE_REFRESH_ONLY = "true";
      prisma.user.findUnique.mockResolvedValue({
        id: "user-1",
        name: "测试",
        phone: "13800000001",
        passwordHash: await bcrypt.hash("Jgzg@2026Strong", 10),
        mustChangePassword: false,
        isActive: true,
        sessionVersion: 0
      });
      const res = createMockResponse();
      const result = await controller.login(
        { phone: "13800000001", password: "Jgzg@2026Strong" },
        { headers: {} },
        res
      );

      expect("tokens" in result).toBe(true);
      if ("tokens" in result) {
        expect(result.tokens.refreshToken).toBe("");
        expect((result as { refreshCookieOnly?: boolean }).refreshCookieOnly).toBe(true);
      }
      expect(res.headers.get("Set-Cookie")?.[0]).toContain(`${REFRESH_TOKEN_COOKIE_NAME}=`);
    });

    it("verifies password for idle screen unlock and rejects wrong password", async () => {
      prisma.user.findUnique.mockResolvedValue({
        isActive: true,
        passwordHash: await bcrypt.hash("Unlock@2026", 10)
      });

      await expect(
        controller.verifyPassword(
          { user: { id: "user-1", name: "测试", phone: "13800000001", sessionId: "sid-1" } },
          { password: "Unlock@2026" }
        )
      ).resolves.toEqual({ ok: true });

      expect(prisma.auditLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          actorUserId: "user-1",
          action: "auth.screen.unlock"
        })
      });

      await expect(
        controller.verifyPassword(
          { user: { id: "user-1", name: "测试", phone: "13800000001" } },
          { password: "wrong-password" }
        )
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it("rate-limits POST /auth/verify-password per-user and per-IP and rejects with 429 on brute-force", async () => {
      const rateLimitService = new AuthRateLimitService(prisma as never);
      const guard = new AccountRateLimitGuard(rateLimitService);
      const makeContext = (userId: string) =>
        ({
          switchToHttp: () => ({
            getRequest: () => ({
              method: "POST",
              route: { path: "/auth/verify-password" },
              socket: { remoteAddress: "118.112.9.8" },
              headers: {},
              body: { password: "guess" },
              user: { id: userId }
            })
          })
        }) as never;

      // Within limit -> allowed
      prisma.authRateLimit.upsert.mockResolvedValue({ hits: 1 });
      await expect(guard.canActivate(makeContext("user-unlock-1"))).resolves.toBe(true);

      // Exceeding per-user unlock limit (>10) -> 429 Too Many Requests
      prisma.authRateLimit.upsert
        .mockResolvedValueOnce({ hits: 11 }) // account-ip (max 300) ok
        .mockResolvedValueOnce({ hits: 11 }); // unlock-password-user (max 10) exceeded
      await expect(guard.canActivate(makeContext("user-unlock-1"))).rejects.toMatchObject({
        status: 429
      });
      await expect(
        (async () => {
          prisma.authRateLimit.upsert
            .mockResolvedValueOnce({ hits: 12 })
            .mockResolvedValueOnce({ hits: 12 });
          return guard.canActivate(makeContext("user-unlock-1"));
        })()
      ).rejects.toBeInstanceOf(HttpException);
    });

    it("parses cookie headers and formats HttpOnly cookie attributes cleanly", () => {
      const parsed = parseCookieHeader("a=1; jg_refresh_token=abc%2Edef; other=2");
      expect(parsed).toEqual({ a: "1", jg_refresh_token: "abc.def", other: "2" });

      const formatted = formatHttpOnlyCookie(REFRESH_TOKEN_COOKIE_NAME, "tok", {
        maxAgeSeconds: 3600,
        secure: true
      });
      expect(formatted).toBe("jg_refresh_token=tok; HttpOnly; SameSite=Lax; Path=/api/auth; Max-Age=3600; Secure");
    });

    it("applies no-store, nosniff, and Referrer-Policy headers in configureApiSecurity", () => {
      const disable = jest.fn();
      let registeredMiddleware: ((req: unknown, res: { setHeader: jest.Mock }, next: jest.Mock) => void) | undefined;
      const use = jest.fn((fn) => {
        registeredMiddleware = fn;
      });
      configureApiSecurity({
        getHttpAdapter: () => ({ getInstance: () => ({ disable, use }) })
      });

      expect(disable).toHaveBeenCalledWith("x-powered-by");
      expect(registeredMiddleware).toBeDefined();
      const setHeader = jest.fn();
      const next = jest.fn();
      registeredMiddleware!({}, { setHeader }, next);
      expect(setHeader).toHaveBeenCalledWith("Cache-Control", "private, no-store");
      expect(setHeader).toHaveBeenCalledWith("X-Content-Type-Options", "nosniff");
      expect(setHeader).toHaveBeenCalledWith("Referrer-Policy", "strict-origin-when-cross-origin");
      expect(next).toHaveBeenCalledTimes(1);
    });

    it("enforces unauthorized on missing refresh token in both body and cookie", async () => {
      await expect(controller.refresh({}, { headers: {} }, createMockResponse())).rejects.toBeInstanceOf(
        UnauthorizedException
      );
      expect(createHmac("sha256", "k").update("v").digest("hex")).toHaveLength(64);
    });
  });
});
