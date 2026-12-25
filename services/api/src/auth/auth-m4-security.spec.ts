import * as bcrypt from "bcryptjs";
import { createHmac, randomUUID } from "node:crypto";
import { BadRequestException, HttpException, NotFoundException, UnauthorizedException } from "@nestjs/common";
import { configureApiSecurity } from "../api-security";
import { runWithRequestContext } from "../common/request-id";
import { AuthController } from "./auth.controller";
import { AuthModule } from "./auth.module";
import {
  formatHttpOnlyCookie,
  parseCookieHeader,
  RECOVERY_ESCAPE_COOKIE_NAME,
  REFRESH_TOKEN_COOKIE_NAME,
  signRecoveryEscapeToken,
  signTrustedDeviceToken,
  signTwoFactorChallengeToken,
  TRUSTED_DEVICE_COOKIE_NAME,
  validateIndependentSigningSecrets,
  verifyRecoveryEscapeToken,
  verifyTrustedDeviceToken,
  verifyTwoFactorChallengeToken
} from "./auth-cookies";
import { AuthRateLimitService } from "./auth-rate-limit.service";
import {
  recoveryEscapeActiveKey,
  recoveryEscapeActiveMarker,
  sessionRevokedKey,
  sessionRotatedKey,
  trustedDeviceActiveKey,
  trustedDeviceRevokedKey,
  userRevokeOthersKey
} from "./auth-session-markers";
import { AuthService } from "./auth.service";
import { AccountRateLimitGuard } from "./guards/account-rate-limit.guard";
import { JwtAuthGuard } from "./guards/jwt-auth.guard";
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
    authRateLimit: {
      deleteMany: jest.Mock;
      findUnique: jest.Mock;
      findMany: jest.Mock;
      upsert: jest.Mock;
    };
    authSecurityMarker: {
      findUnique: jest.Mock;
      findMany: jest.Mock;
      upsert: jest.Mock;
      updateMany: jest.Mock;
    };
  };
  let rateLimitRows: Map<string, { key: string; hits: number; expiresAt: Date }>;
  let securityMarkerRows: Map<
    string,
    {
      key: string;
      markerType: string;
      userId: string | null;
      subjectId: string;
      expiresAt: Date;
      invalidatedAt: Date | null;
    }
  >;

  const hasActiveSecurityMarker = (key: string) => {
    const row = securityMarkerRows.get(key);
    return Boolean(row && row.invalidatedAt === null);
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
    rateLimitRows = new Map();
    securityMarkerRows = new Map();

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
        deleteMany: jest.fn(async ({ where }: {
          where?: { key?: string; expiresAt?: { lt?: Date; gt?: Date } };
        } = {}) => {
          let count = 0;
          for (const [k, row] of rateLimitRows.entries()) {
            const keyOk = !where?.key || row.key === where.key;
            const ltOk = !where?.expiresAt?.lt || row.expiresAt < where.expiresAt.lt;
            const gtOk = !where?.expiresAt?.gt || row.expiresAt > where.expiresAt.gt;
            if (keyOk && ltOk && gtOk) {
              rateLimitRows.delete(k);
              count++;
            }
          }
          return { count };
        }),
        findUnique: jest.fn(async ({ where }: { where: { key: string } }) => {
          const row = rateLimitRows.get(where.key);
          return row ? { ...row } : null;
        }),
        findMany: jest.fn(async ({ where }: { where: { key?: { in?: string[] } } }) => {
          const allowed = new Set(where.key?.in ?? []);
          return [...rateLimitRows.values()]
            .filter((row) => allowed.has(row.key))
            .map((row) => ({ ...row }));
        }),
        upsert: jest.fn(async ({
          where,
          create,
          update
        }: {
          where: { key: string };
          create: { key: string; hits: number; expiresAt: Date };
          update: { hits?: number | { increment: number }; expiresAt?: Date };
        }) => {
          const existing = rateLimitRows.get(where.key);
          if (existing) {
            const nextHits =
              typeof update.hits === "number"
                ? update.hits
                : typeof update.hits?.increment === "number"
                  ? existing.hits + update.hits.increment
                  : existing.hits;
            const next = {
              ...existing,
              hits: nextHits,
              ...(update.expiresAt ? { expiresAt: update.expiresAt } : {})
            };
            rateLimitRows.set(where.key, next);
            return { ...next };
          }
          const created = { key: create.key, hits: create.hits, expiresAt: create.expiresAt };
          rateLimitRows.set(where.key, created);
          return { ...created };
        })
      },
      authSecurityMarker: {
        findUnique: jest.fn(async ({ where }: { where: { key: string } }) => {
          const row = securityMarkerRows.get(where.key);
          return row ? { ...row } : null;
        }),
        findMany: jest.fn(
          async ({
            where
          }: {
            where?: { key?: { in?: string[] }; invalidatedAt?: null; expiresAt?: { gt?: Date } };
          }) => {
            const allowed = where?.key?.in ? new Set(where.key.in) : null;
            return [...securityMarkerRows.values()]
              .filter((row) => {
                const keyOk = !allowed || allowed.has(row.key);
                const activeOk = where?.invalidatedAt === null ? row.invalidatedAt === null : true;
                const gtOk = !where?.expiresAt?.gt || row.expiresAt > where.expiresAt.gt;
                return keyOk && activeOk && gtOk;
              })
              .map((row) => ({ ...row }));
          }
        ),
        upsert: jest.fn(
          async ({
            where,
            create,
            update
          }: {
            where: { key: string };
            create: {
              key: string;
              markerType: string;
              userId?: string | null;
              subjectId: string;
              expiresAt: Date;
              invalidatedAt?: Date | null;
            };
            update: {
              markerType?: string;
              userId?: string | null;
              subjectId?: string;
              expiresAt?: Date;
              invalidatedAt?: Date | null;
            };
          }) => {
            const existing = securityMarkerRows.get(where.key);
            const next = existing
              ? {
                  ...existing,
                  ...(update.markerType !== undefined ? { markerType: update.markerType } : {}),
                  ...(update.userId !== undefined ? { userId: update.userId } : {}),
                  ...(update.subjectId !== undefined ? { subjectId: update.subjectId } : {}),
                  ...(update.expiresAt !== undefined ? { expiresAt: update.expiresAt } : {}),
                  ...(update.invalidatedAt !== undefined ? { invalidatedAt: update.invalidatedAt } : {})
                }
              : {
                  key: create.key,
                  markerType: create.markerType,
                  userId: create.userId ?? null,
                  subjectId: create.subjectId,
                  expiresAt: create.expiresAt,
                  invalidatedAt: create.invalidatedAt ?? null
                };
            securityMarkerRows.set(where.key, next);
            return { ...next };
          }
        ),
        updateMany: jest.fn(
          async ({
            where,
            data
          }: {
            where?: { key?: string; invalidatedAt?: null; expiresAt?: { gt?: Date } };
            data: { invalidatedAt: Date | null };
          }) => {
            let count = 0;
            for (const [k, row] of securityMarkerRows.entries()) {
              const keyOk = !where?.key || row.key === where.key;
              const activeOk = where?.invalidatedAt === null ? row.invalidatedAt === null : true;
              const gtOk = !where?.expiresAt?.gt || row.expiresAt > where.expiresAt.gt;
              if (keyOk && activeOk && gtOk) {
                securityMarkerRows.set(k, { ...row, invalidatedAt: data.invalidatedAt });
                count++;
              }
            }
            return { count };
          }
        )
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
      const verifiedTrusted = verifyTrustedDeviceToken(trusted, { userId: "exec-1", sessionVersion: 1, nowSeconds: now });
      expect(verifiedTrusted).toMatchObject({ uid: "exec-1", ver: 1, iat: now });
      const tampered = `${trusted.slice(0, -1)}${trusted.endsWith("A") ? "B" : "A"}`;
      expect(verifyTrustedDeviceToken(tampered, { userId: "exec-1", sessionVersion: 1, nowSeconds: now })).toBeNull();
      // Session version change (e.g., password reset) invalidates trusted device cookie
      expect(verifyTrustedDeviceToken(trusted, { userId: "exec-1", sessionVersion: 2, nowSeconds: now })).toBeNull();
    });

    it("persists trusted device iat/active marker, clears & revokes on logout, revokeSession, and revokeOtherSessions", async () => {
      jest.useFakeTimers({ doNotFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "setImmediate", "clearImmediate", "nextTick", "queueMicrotask", "performance", "hrtime"] });
      try {
      process.env.AUTH_TOP_ROLE_2FA_ENABLED = "true";
      await seedTopRoleUser("chairman");

      // Login device 1 -> verify 2FA -> issues trusted device 1
      const step1A = await controller.login(
        { phone: "13800138000", password: "Jgzg@2026Strong" },
        { headers: {}, socket: { remoteAddress: "127.0.0.1" } },
        createMockResponse()
      );
      expect(step1A).toMatchObject({ requiresTwoFactor: true });
      const verifyResA = createMockResponse();
      await controller.verifyTwoFactor(
        { challengeToken: (step1A as { challengeToken: string }).challengeToken, code: lastSentSmsCode! },
        { headers: {}, socket: { remoteAddress: "127.0.0.1" } },
        verifyResA
      );
      const trustedCookieA = (verifyResA.headers.get("Set-Cookie") ?? []).find((c) =>
        c.startsWith(`${TRUSTED_DEVICE_COOKIE_NAME}=`)
      )!;
      const trustedTokenA = decodeURIComponent(trustedCookieA.split(";")[0].split("=")[1]);
      const payloadA = verifyTrustedDeviceToken(trustedTokenA, { userId: "exec-1", sessionVersion: 2 })!;
      expect(payloadA.iat).toEqual(expect.any(Number));
      expect(hasActiveSecurityMarker(trustedDeviceActiveKey("exec-1", payloadA.did))).toBe(true);
      expect(rateLimitRows.has(trustedDeviceActiveKey("exec-1", payloadA.did))).toBe(false);

      // Logout clears jg_trusted_device cookie AND revokes trusted device server-side
      const refreshCookieA = (verifyResA.headers.get("Set-Cookie") ?? []).find((c) =>
        c.startsWith(`${REFRESH_TOKEN_COOKIE_NAME}=`)
      )!;
      const refreshTokenA = decodeURIComponent(refreshCookieA.split(";")[0].split("=")[1]);
      const sessionIdA = prisma.refreshToken.create.mock.calls[0][0].data.id as string;
      prisma.refreshToken.findUnique.mockResolvedValueOnce({
        id: sessionIdA,
        userId: "exec-1",
        tokenHash: tokens.hashToken(refreshTokenA),
        expiresAt: new Date(Date.now() + 60_000),
        revokedAt: null
      });
      const logoutRes = createMockResponse();
      await controller.logout(
        {},
        {
          headers: {
            cookie: `${REFRESH_TOKEN_COOKIE_NAME}=${encodeURIComponent(refreshTokenA)}; ${TRUSTED_DEVICE_COOKIE_NAME}=${encodeURIComponent(trustedTokenA)}`
          }
        },
        logoutRes
      );
      const logoutCookies = logoutRes.headers.get("Set-Cookie") ?? [];
      expect(logoutCookies.some((c) => c.startsWith(`${REFRESH_TOKEN_COOKIE_NAME}=`) && c.includes("Max-Age=0"))).toBe(true);
      expect(logoutCookies.some((c) => c.startsWith(`${TRUSTED_DEVICE_COOKIE_NAME}=`) && c.includes("Max-Age=0"))).toBe(true);
      expect(hasActiveSecurityMarker(trustedDeviceActiveKey("exec-1", payloadA.did))).toBe(false);
      expect(hasActiveSecurityMarker(trustedDeviceRevokedKey("exec-1", payloadA.did))).toBe(true);
      expect(hasActiveSecurityMarker(sessionRevokedKey(sessionIdA))).toBe(true);
      expect(rateLimitRows.has(trustedDeviceRevokedKey("exec-1", payloadA.did))).toBe(false);
      expect(rateLimitRows.has(sessionRevokedKey(sessionIdA))).toBe(false);

      // Replaying old trusted cookie A after logout MUST still challenge 2FA!
      jest.setSystemTime(Date.now() + 61_000);
      storedSmsRow = null;
      const replayAfterLogout = await controller.login(
        { phone: "13800138000", password: "Jgzg@2026Strong" },
        {
          headers: { cookie: `${TRUSTED_DEVICE_COOKIE_NAME}=${encodeURIComponent(trustedTokenA)}` },
          socket: { remoteAddress: "127.0.0.1" }
        },
        createMockResponse()
      );
      expect(replayAfterLogout).toMatchObject({ requiresTwoFactor: true });

      // Device B completes 2FA, then revokeOtherSessions revokes any older devices while keeping Device B
      const verifyResB = createMockResponse();
      await controller.verifyTwoFactor(
        {
          challengeToken: (replayAfterLogout as { challengeToken: string }).challengeToken,
          code: lastSentSmsCode!
        },
        { headers: {}, socket: { remoteAddress: "127.0.0.1" } },
        verifyResB
      );
      const trustedCookieB = (verifyResB.headers.get("Set-Cookie") ?? []).find((c) =>
        c.startsWith(`${TRUSTED_DEVICE_COOKIE_NAME}=`)
      )!;
      const trustedTokenB = decodeURIComponent(trustedCookieB.split(";")[0].split("=")[1]);
      const payloadB = verifyTrustedDeviceToken(trustedTokenB, { userId: "exec-1", sessionVersion: 2 })!;
      const sessionIdB = prisma.refreshToken.create.mock.calls[1][0].data.id as string;

      // Issue a third device C, then revokeOtherSessions from B -> C is revoked, B survives
      jest.setSystemTime(Date.now() + 61_000);
      storedSmsRow = null;
      const step1C = await controller.login(
        { phone: "13800138000", password: "Jgzg@2026Strong" },
        { headers: {}, socket: { remoteAddress: "127.0.0.1" } },
        createMockResponse()
      );
      const verifyResC = createMockResponse();
      await controller.verifyTwoFactor(
        { challengeToken: (step1C as { challengeToken: string }).challengeToken, code: lastSentSmsCode! },
        { headers: {}, socket: { remoteAddress: "127.0.0.1" } },
        verifyResC
      );
      const trustedCookieC = (verifyResC.headers.get("Set-Cookie") ?? []).find((c) =>
        c.startsWith(`${TRUSTED_DEVICE_COOKIE_NAME}=`)
      )!;
      const trustedTokenC = decodeURIComponent(trustedCookieC.split(";")[0].split("=")[1]);
      const payloadC = verifyTrustedDeviceToken(trustedTokenC, { userId: "exec-1", sessionVersion: 2 })!;
      const sessionIdC = prisma.refreshToken.create.mock.calls[2][0].data.id as string;

      prisma.refreshToken.findFirst.mockResolvedValueOnce({ id: sessionIdB });
      prisma.refreshToken.findMany.mockResolvedValueOnce([{ id: sessionIdC }]);
      prisma.refreshToken.updateMany.mockResolvedValueOnce({ count: 1 });
      await controller.revokeOtherSessions(
        {
          user: { id: "exec-1", name: "杨总", phone: "13800138000", sessionId: sessionIdB, sessionVersion: 2 },
          headers: { cookie: `${TRUSTED_DEVICE_COOKIE_NAME}=${encodeURIComponent(trustedTokenB)}` }
        },
        {}
      );
      expect(hasActiveSecurityMarker(sessionRevokedKey(sessionIdC))).toBe(true);
      expect(hasActiveSecurityMarker(userRevokeOthersKey("exec-1"))).toBe(true);
      expect(rateLimitRows.has(sessionRevokedKey(sessionIdC))).toBe(false);
      expect(rateLimitRows.has(userRevokeOthersKey("exec-1"))).toBe(false);

      // Device B still skips 2FA, while Device C is challenged again
      const loginB = await controller.login(
        { phone: "13800138000", password: "Jgzg@2026Strong" },
        {
          headers: { cookie: `${TRUSTED_DEVICE_COOKIE_NAME}=${encodeURIComponent(trustedTokenB)}` },
          socket: { remoteAddress: "127.0.0.1" }
        },
        createMockResponse()
      );
      expect("tokens" in loginB).toBe(true);

      jest.setSystemTime(Date.now() + 61_000);
      storedSmsRow = null;
      const loginC = await controller.login(
        { phone: "13800138000", password: "Jgzg@2026Strong" },
        {
          headers: { cookie: `${TRUSTED_DEVICE_COOKIE_NAME}=${encodeURIComponent(trustedTokenC)}` },
          socket: { remoteAddress: "127.0.0.1" }
        },
        createMockResponse()
      );
      expect(loginC).toMatchObject({ requiresTwoFactor: true });

      // Revoking current session B via revokeSession clears cookie and invalidates payloadB
      prisma.refreshToken.findFirst
        .mockResolvedValueOnce({ id: sessionIdB })
        .mockResolvedValueOnce({ id: sessionIdB, userId: "exec-1", revokedAt: null });
      const revokeBRes = createMockResponse();
      await controller.revokeSession(
        {
          user: { id: "exec-1", name: "杨总", phone: "13800138000", sessionId: sessionIdB, sessionVersion: 2 },
          headers: { cookie: `${TRUSTED_DEVICE_COOKIE_NAME}=${encodeURIComponent(trustedTokenB)}` }
        },
        sessionIdB,
        revokeBRes
      );
      expect(
        (revokeBRes.headers.get("Set-Cookie") ?? []).some(
          (c) => c.startsWith(`${TRUSTED_DEVICE_COOKIE_NAME}=`) && c.includes("Max-Age=0")
        )
      ).toBe(true);
      expect(hasActiveSecurityMarker(trustedDeviceRevokedKey("exec-1", payloadB.did))).toBe(true);
      expect(rateLimitRows.has(trustedDeviceRevokedKey("exec-1", payloadB.did))).toBe(false);
      expect(payloadC.did).not.toBe(payloadB.did);
      } finally {
        jest.useRealTimers();
      }
    });

    it("keeps all revoked sessions, revoked trusted devices, and consumed recovery escapes 100% rejected when AuthRateLimit is completely cleared", async () => {
      jest.useFakeTimers({ doNotFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "setImmediate", "clearImmediate", "nextTick", "queueMicrotask", "performance", "hrtime"] });
      try {
        process.env.AUTH_TOP_ROLE_2FA_ENABLED = "true";
        await seedTopRoleUser("chairman");

        // 1) Device A logs in via 2FA and then logs out -> session A + device A revoked
        const step1A = await controller.login(
          { phone: "13800138000", password: "Jgzg@2026Strong" },
          { headers: {}, socket: { remoteAddress: "127.0.0.1" } },
          createMockResponse()
        );
        const verifyResA = createMockResponse();
        await controller.verifyTwoFactor(
          { challengeToken: (step1A as { challengeToken: string }).challengeToken, code: lastSentSmsCode! },
          { headers: {}, socket: { remoteAddress: "127.0.0.1" } },
          verifyResA
        );
        const trustedTokenA = decodeURIComponent(
          (verifyResA.headers.get("Set-Cookie") ?? [])
            .find((c) => c.startsWith(`${TRUSTED_DEVICE_COOKIE_NAME}=`))!
            .split(";")[0]
            .split("=")[1]
        );
        const refreshTokenA = decodeURIComponent(
          (verifyResA.headers.get("Set-Cookie") ?? [])
            .find((c) => c.startsWith(`${REFRESH_TOKEN_COOKIE_NAME}=`))!
            .split(";")[0]
            .split("=")[1]
        );
        const sessionIdA = prisma.refreshToken.create.mock.calls[0][0].data.id as string;
        const revokedAtA = new Date();
        prisma.refreshToken.findUnique.mockResolvedValueOnce({
          id: sessionIdA,
          userId: "exec-1",
          tokenHash: tokens.hashToken(refreshTokenA),
          expiresAt: new Date(Date.now() + 60_000),
          revokedAt: null
        });
        await controller.logout(
          {},
          {
            headers: {
              cookie: `${REFRESH_TOKEN_COOKIE_NAME}=${encodeURIComponent(refreshTokenA)}; ${TRUSTED_DEVICE_COOKIE_NAME}=${encodeURIComponent(trustedTokenA)}`
            }
          },
          createMockResponse()
        );

        // 2) Device B & C complete 2FA; B revokes other sessions -> C revoked, B kept exempt
        jest.setSystemTime(Date.now() + 61_000);
        storedSmsRow = null;
        const step1B = await controller.login(
          { phone: "13800138000", password: "Jgzg@2026Strong" },
          { headers: {}, socket: { remoteAddress: "127.0.0.1" } },
          createMockResponse()
        );
        const verifyResB = createMockResponse();
        await controller.verifyTwoFactor(
          { challengeToken: (step1B as { challengeToken: string }).challengeToken, code: lastSentSmsCode! },
          { headers: {}, socket: { remoteAddress: "127.0.0.1" } },
          verifyResB
        );
        const trustedTokenB = decodeURIComponent(
          (verifyResB.headers.get("Set-Cookie") ?? [])
            .find((c) => c.startsWith(`${TRUSTED_DEVICE_COOKIE_NAME}=`))!
            .split(";")[0]
            .split("=")[1]
        );
        const sessionIdB = prisma.refreshToken.create.mock.calls[1][0].data.id as string;

        jest.setSystemTime(Date.now() + 61_000);
        storedSmsRow = null;
        const step1C = await controller.login(
          { phone: "13800138000", password: "Jgzg@2026Strong" },
          { headers: {}, socket: { remoteAddress: "127.0.0.1" } },
          createMockResponse()
        );
        const verifyResC = createMockResponse();
        await controller.verifyTwoFactor(
          { challengeToken: (step1C as { challengeToken: string }).challengeToken, code: lastSentSmsCode! },
          { headers: {}, socket: { remoteAddress: "127.0.0.1" } },
          verifyResC
        );
        const trustedTokenC = decodeURIComponent(
          (verifyResC.headers.get("Set-Cookie") ?? [])
            .find((c) => c.startsWith(`${TRUSTED_DEVICE_COOKIE_NAME}=`))!
            .split(";")[0]
            .split("=")[1]
        );
        const sessionIdC = prisma.refreshToken.create.mock.calls[2][0].data.id as string;
        const revokedAtC = new Date();

        prisma.refreshToken.findFirst.mockResolvedValueOnce({ id: sessionIdB });
        prisma.refreshToken.findMany.mockResolvedValueOnce([{ id: sessionIdC }]);
        prisma.refreshToken.updateMany.mockResolvedValueOnce({ count: 1 });
        await controller.revokeOtherSessions(
          {
            user: { id: "exec-1", name: "杨总", phone: "13800138000", sessionId: sessionIdB, sessionVersion: 2 },
            headers: { cookie: `${TRUSTED_DEVICE_COOKIE_NAME}=${encodeURIComponent(trustedTokenB)}` }
          },
          {}
        );

        // 3) Consume a one-time recovery escape token
        const escape = signRecoveryEscapeToken({ userId: "exec-1", sessionVersion: 2 });
        const escapeDesc = recoveryEscapeActiveMarker("exec-1", escape.nonce);
        securityMarkerRows.set(escapeDesc.key, {
          ...escapeDesc,
          expiresAt: new Date(Date.now() + 300_000),
          invalidatedAt: null
        });
        const escapeLogin = await controller.login(
          { phone: "13800138000", password: "Jgzg@2026Strong", emergencyEscapeToken: escape.token },
          { headers: {}, socket: { remoteAddress: "127.0.0.1" } },
          createMockResponse()
        );
        expect("tokens" in escapeLogin).toBe(true);

        // Verify ZERO security markers were ever written to AuthRateLimit
        for (const key of rateLimitRows.keys()) {
          expect(key).not.toMatch(/^(session-rotated|session-revoked|user-revoke-others|trusted-device-|recovery-escape-active):/);
        }

        // 4) WIPE AuthRateLimit completely (simulates TRUNCATE "AuthRateLimit" / operational rate-limit reset)
        rateLimitRows.clear();
        expect(rateLimitRows.size).toBe(0);

        // Revoked trusted device A MUST still be rejected (challenges 2FA)
        jest.setSystemTime(Date.now() + 61_000);
        storedSmsRow = null;
        const replayA = await controller.login(
          { phone: "13800138000", password: "Jgzg@2026Strong" },
          {
            headers: { cookie: `${TRUSTED_DEVICE_COOKIE_NAME}=${encodeURIComponent(trustedTokenA)}` },
            socket: { remoteAddress: "127.0.0.1" }
          },
          createMockResponse()
        );
        expect(replayA).toMatchObject({ requiresTwoFactor: true });

        // Revoked trusted device C MUST still be rejected (challenges 2FA)
        jest.setSystemTime(Date.now() + 61_000);
        storedSmsRow = null;
        const replayC = await controller.login(
          { phone: "13800138000", password: "Jgzg@2026Strong" },
          {
            headers: { cookie: `${TRUSTED_DEVICE_COOKIE_NAME}=${encodeURIComponent(trustedTokenC)}` },
            socket: { remoteAddress: "127.0.0.1" }
          },
          createMockResponse()
        );
        expect(replayC).toMatchObject({ requiresTwoFactor: true });

        // Active & exempt trusted device B MUST still skip 2FA
        const loginB = await controller.login(
          { phone: "13800138000", password: "Jgzg@2026Strong" },
          {
            headers: { cookie: `${TRUSTED_DEVICE_COOKIE_NAME}=${encodeURIComponent(trustedTokenB)}` },
            socket: { remoteAddress: "127.0.0.1" }
          },
          createMockResponse()
        );
        expect("tokens" in loginB).toBe(true);

        // Consumed recovery escape token MUST still fail with 401
        await expect(
          controller.login(
            { phone: "13800138000", password: "Jgzg@2026Strong", emergencyEscapeToken: escape.token },
            { headers: {}, socket: { remoteAddress: "127.0.0.1" } },
            createMockResponse()
          )
        ).rejects.toBeInstanceOf(UnauthorizedException);

        // JwtAuthGuard MUST still reject revoked sessions A and C even if they also had a rotation timestamp within grace
        const guard = new JwtAuthGuard(
          { getAllAndOverride: jest.fn().mockReturnValue(false) } as never,
          tokens,
          prisma as never
        );
        for (const [sid, revokedAt] of [
          [sessionIdA, revokedAtA],
          [sessionIdC, revokedAtC]
        ] as const) {
          const accessToken = tokens.signAccessToken({
            id: "exec-1",
            name: "杨总",
            phone: "13800138000",
            sessionVersion: 2,
            sessionId: sid
          });
          prisma.refreshToken.findUnique.mockResolvedValueOnce({
            id: sid,
            userId: "exec-1",
            expiresAt: new Date(Date.now() + 60_000),
            revokedAt
          });
          await expect(
            guard.canActivate({
              getHandler: () => ({}),
              getClass: () => ({}),
              switchToHttp: () => ({
                getRequest: () => ({ headers: { authorization: `Bearer ${accessToken}` } })
              })
            } as never)
          ).rejects.toThrow("登录会话已失效");
        }
      } finally {
        jest.useRealTimers();
      }
    });

    it("supports chairman one-time 2FA escape when SMS_ENABLED=false or SMS gateway fails, and blocks replay & non-chairman", async () => {
      process.env.AUTH_TOP_ROLE_2FA_ENABLED = "true";
      process.env.SMS_ENABLED = "false";
      await seedTopRoleUser("chairman");

      const escape = signRecoveryEscapeToken({
        userId: "exec-1",
        sessionVersion: 2
      });
      expect(
        verifyRecoveryEscapeToken(escape.token, { userId: "exec-1", sessionVersion: 2 })
      ).toMatchObject({ sub: "exec-1", ver: 2, type: "chairman_recovery_escape" });

      const escape1Desc = recoveryEscapeActiveMarker("exec-1", escape.nonce);
      securityMarkerRows.set(escape1Desc.key, {
        ...escape1Desc,
        expiresAt: new Date(Date.now() + 300_000),
        invalidatedAt: null
      });

      const escapeRes = createMockResponse();
      const loginResult = await controller.login(
        { phone: "13800138000", password: "Jgzg@2026Strong" },
        {
          headers: { cookie: `${RECOVERY_ESCAPE_COOKIE_NAME}=${encodeURIComponent(escape.token)}` },
          socket: { remoteAddress: "127.0.0.1" }
        },
        escapeRes
      );
      expect("tokens" in loginResult).toBe(true);
      const setCookies = escapeRes.headers.get("Set-Cookie") ?? [];
      expect(
        setCookies.some((c) => c.startsWith(`${RECOVERY_ESCAPE_COOKIE_NAME}=`) && c.includes("Max-Age=0"))
      ).toBe(true);
      expect(setCookies.some((c) => c.startsWith(`${TRUSTED_DEVICE_COOKIE_NAME}=`))).toBe(false);
      expect(prisma.auditLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          actorUserId: "exec-1",
          action: "auth.login.recovery_escape"
        })
      });
      expect(hasActiveSecurityMarker(recoveryEscapeActiveKey("exec-1", escape.nonce))).toBe(false);
      expect(securityMarkerRows.get(recoveryEscapeActiveKey("exec-1", escape.nonce))?.invalidatedAt).toBeInstanceOf(Date);

      // Replay MUST fail with 401
      await expect(
        controller.login(
          { phone: "13800138000", password: "Jgzg@2026Strong", emergencyEscapeToken: escape.token },
          { headers: {}, socket: { remoteAddress: "127.0.0.1" } },
          createMockResponse()
        )
      ).rejects.toBeInstanceOf(UnauthorizedException);

      // Also works when SMS_ENABLED=true and SMS gateway throws
      process.env.SMS_ENABLED = "true";
      smsGateway.send.mockRejectedValueOnce(new Error("SMS gateway down"));
      const escape2 = signRecoveryEscapeToken({ userId: "exec-1", sessionVersion: 2 });
      const escape2Desc = recoveryEscapeActiveMarker("exec-1", escape2.nonce);
      securityMarkerRows.set(escape2Desc.key, {
        ...escape2Desc,
        expiresAt: new Date(Date.now() + 300_000),
        invalidatedAt: null
      });
      const loginResult2 = await controller.login(
        { phone: "13800138000", password: "Jgzg@2026Strong", emergencyEscapeToken: escape2.token },
        { headers: {}, socket: { remoteAddress: "127.0.0.1" } },
        createMockResponse()
      );
      expect("tokens" in loginResult2).toBe(true);
      expect(smsGateway.send).not.toHaveBeenCalled();

      // Non-chairman (e.g. general_manager) CANNOT use escape token
      await seedTopRoleUser("general_manager");
      const nonChairEscape = signRecoveryEscapeToken({ userId: "exec-1", sessionVersion: 2 });
      const nonChairDesc = recoveryEscapeActiveMarker("exec-1", nonChairEscape.nonce);
      securityMarkerRows.set(nonChairDesc.key, {
        ...nonChairDesc,
        expiresAt: new Date(Date.now() + 300_000),
        invalidatedAt: null
      });
      await expect(
        controller.login(
          { phone: "13800138000", password: "Jgzg@2026Strong", emergencyEscapeToken: nonChairEscape.token },
          { headers: {}, socket: { remoteAddress: "127.0.0.1" } },
          createMockResponse()
        )
      ).rejects.toBeInstanceOf(UnauthorizedException);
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
      const rotatedId = (await prisma.refreshToken.findUnique.mock.results[0].value).id as string;
      expect(hasActiveSecurityMarker(sessionRotatedKey(rotatedId))).toBe(true);
      expect(rateLimitRows.has(sessionRotatedKey(rotatedId))).toBe(false);

      const logoutRes = createMockResponse();
      const loggedOut = await controller.logout(
        {},
        { headers: { cookie: `${REFRESH_TOKEN_COOKIE_NAME}=${encodeURIComponent(refreshToken)}` } },
        logoutRes
      );
      expect(loggedOut).toEqual({ ok: true });
      expect(logoutRes.headers.get("Set-Cookie")?.[0]).toContain("Max-Age=0");
      expect(hasActiveSecurityMarker(sessionRotatedKey(rotatedId))).toBe(false);
      expect(hasActiveSecurityMarker(sessionRevokedKey(rotatedId))).toBe(true);
      expect(rateLimitRows.has(sessionRevokedKey(rotatedId))).toBe(false);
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

    it("enforces cookie-only refresh, logout, and revokeOtherSessions when AUTH_COOKIE_REFRESH_ONLY=true", async () => {
      process.env.AUTH_COOKIE_REFRESH_ONLY = "true";
      const bodyToken = tokens.signRefreshToken({
        id: "user-1",
        name: "测试",
        phone: "13800000001",
        sessionVersion: 0
      });
      const cookieToken = tokens.signRefreshToken({
        id: "user-1",
        name: "测试",
        phone: "13800000001",
        sessionVersion: 0
      });
      const cookieHash = tokens.hashToken(cookieToken);

      await expect(
        controller.refresh({ refreshToken: bodyToken }, { headers: {} }, createMockResponse())
      ).rejects.toBeInstanceOf(UnauthorizedException);

      prisma.refreshToken.findUnique.mockResolvedValue({
        id: "sid-cookie-only",
        familyId: "fam-cookie-only",
        userId: "user-1",
        tokenHash: cookieHash,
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
        { refreshToken: bodyToken },
        { headers: { cookie: `${REFRESH_TOKEN_COOKIE_NAME}=${encodeURIComponent(cookieToken)}` } },
        refreshRes
      );
      expect(refreshed.tokens.refreshToken).toBe("");
      expect((refreshed as { refreshCookieOnly?: boolean }).refreshCookieOnly).toBe(true);
      expect(prisma.refreshToken.findUnique).toHaveBeenCalledWith({ where: { tokenHash: cookieHash } });

      prisma.refreshToken.findUnique.mockClear();
      await expect(
        controller.logout({ refreshToken: bodyToken }, { headers: {} }, createMockResponse())
      ).resolves.toEqual({ ok: true });
      expect(prisma.refreshToken.findUnique).not.toHaveBeenCalled();

      await expect(
        controller.revokeOtherSessions(
          { user: { id: "user-1", name: "测试", phone: "13800000001" }, headers: {} },
          { refreshToken: bodyToken }
        )
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it("revokes the full RefreshToken family and session markers when an already-rotated cookie token is replayed", async () => {
      const familyId = randomUUID();
      const rt1 = tokens.signRefreshToken({
        id: "user-1",
        name: "测试",
        phone: "13800000001",
        sessionVersion: 0
      });
      const rt2 = tokens.signRefreshToken({
        id: "user-1",
        name: "测试",
        phone: "13800000001",
        sessionVersion: 0
      });
      const storedRows = [
        {
          id: "sid-1",
          familyId,
          userId: "user-1",
          tokenHash: tokens.hashToken(rt1),
          expiresAt: new Date(Date.now() + 60_000),
          revokedAt: null as Date | null
        }
      ];
      prisma.user.findUnique.mockResolvedValue({
        id: "user-1",
        name: "测试",
        phone: "13800000001",
        isActive: true,
        sessionVersion: 0
      });
      prisma.refreshToken.findUnique.mockImplementation(async ({ where }: { where: { tokenHash: string } }) =>
        storedRows.find((r) => r.tokenHash === where.tokenHash) ?? null
      );
      prisma.refreshToken.findMany.mockImplementation(async ({ where }: {
        where: { userId: string; OR: Array<{ familyId?: string; id?: string }> };
      }) =>
        storedRows.filter(
          (r) =>
            r.userId === where.userId &&
            where.OR.some((c) => (c.familyId && r.familyId === c.familyId) || (c.id && r.id === c.id))
        )
      );
      prisma.refreshToken.create.mockImplementation(async ({ data }: { data: typeof storedRows[number] }) => {
        storedRows.push({ ...data, tokenHash: tokens.hashToken(rt2), revokedAt: null });
        return data;
      });
      prisma.refreshToken.updateMany.mockImplementation(async ({ where, data }: {
        where: { id?: string; userId?: string; OR?: Array<{ familyId?: string; id?: string }>; revokedAt: null };
        data: { revokedAt: Date };
      }) => {
        let count = 0;
        for (const row of storedRows) {
          const matchesId = !where.id || row.id === where.id;
          const matchesUser = !where.userId || row.userId === where.userId;
          const matchesOr = !where.OR || where.OR.some((c) => (c.familyId && row.familyId === c.familyId) || (c.id && row.id === c.id));
          if (matchesId && matchesUser && matchesOr && row.revokedAt === null) {
            row.revokedAt = data.revokedAt;
            count += 1;
          }
        }
        return { count };
      });

      const firstRefresh = await controller.refresh(
        {},
        { headers: { cookie: `${REFRESH_TOKEN_COOKIE_NAME}=${encodeURIComponent(rt1)}` } },
        createMockResponse()
      );
      expect(firstRefresh.tokens.accessToken).toEqual(expect.any(String));
      expect(storedRows).toHaveLength(2);
      const childId = storedRows[1].id;
      expect(hasActiveSecurityMarker(sessionRotatedKey("sid-1"))).toBe(true);
      expect(rateLimitRows.has(sessionRotatedKey("sid-1"))).toBe(false);

      await expect(
        controller.refresh(
          {},
          { headers: { cookie: `${REFRESH_TOKEN_COOKIE_NAME}=${encodeURIComponent(rt1)}` } },
          createMockResponse()
        )
      ).rejects.toBeInstanceOf(UnauthorizedException);

      expect(storedRows[1].revokedAt).toBeInstanceOf(Date);
      expect(hasActiveSecurityMarker(sessionRotatedKey("sid-1"))).toBe(false);
      expect(hasActiveSecurityMarker(sessionRevokedKey("sid-1"))).toBe(true);
      expect(hasActiveSecurityMarker(sessionRevokedKey(childId))).toBe(true);
      expect(rateLimitRows.has(sessionRevokedKey("sid-1"))).toBe(false);
      expect(rateLimitRows.has(sessionRevokedKey(childId))).toBe(false);
      expect(prisma.auditLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          actorUserId: "user-1",
          action: "auth.session.replay_detected"
        })
      });
    });
  });

  describe("Production independent secret startup validation (AuthModule.onModuleInit)", () => {
    const baseProdEnv: NodeJS.ProcessEnv = {
      NODE_ENV: "production",
      JWT_ACCESS_SECRET: "a".repeat(40),
      JWT_REFRESH_SECRET: "b".repeat(40),
      FILE_DOWNLOAD_SECRET: "c".repeat(40),
      SMS_CODE_SECRET: "d".repeat(40),
      OPERATING_LEDGER_DB_WRITE_SECRET: "e".repeat(40)
    };

    it("warns without crashing startup when independent secrets are unset unless AUTH_REQUIRE_INDEPENDENT_SECRETS=true", () => {
      const logger = { warn: jest.fn() };
      const result = validateIndependentSigningSecrets({ ...baseProdEnv }, { logger });
      expect(result.warnings).toHaveLength(3);
      expect(logger.warn).toHaveBeenCalledTimes(3);
      const combined = result.warnings.join("\n");
      expect(combined).toContain("AUTH_TRUSTED_DEVICE_SECRET");
      expect(combined).toContain("AUTH_2FA_CHALLENGE_SECRET");
      expect(combined).toContain("BUSINESS_ENTRY_CREATE_TARGET_SECRET");
      expect(combined).not.toContain("a".repeat(20));
      expect(combined).not.toContain("b".repeat(20));

      expect(() =>
        validateIndependentSigningSecrets({
          ...baseProdEnv,
          AUTH_REQUIRE_INDEPENDENT_SECRETS: "true"
        })
      ).toThrow("AUTH_REQUIRE_INDEPENDENT_SECRETS=true");
    });

    it("rejects short, placeholder, or reused independent secrets in production", () => {
      expect(() =>
        validateIndependentSigningSecrets({
          ...baseProdEnv,
          AUTH_TRUSTED_DEVICE_SECRET: "short"
        })
      ).toThrow("AUTH_TRUSTED_DEVICE_SECRET");

      expect(() =>
        validateIndependentSigningSecrets({
          ...baseProdEnv,
          AUTH_2FA_CHALLENGE_SECRET: "replace-with-a-long-placeholder-secret"
        })
      ).toThrow("AUTH_2FA_CHALLENGE_SECRET");

      expect(() =>
        validateIndependentSigningSecrets({
          ...baseProdEnv,
          AUTH_TRUSTED_DEVICE_SECRET: baseProdEnv.JWT_REFRESH_SECRET
        })
      ).toThrow("JWT_REFRESH_SECRET");

      expect(() =>
        validateIndependentSigningSecrets({
          ...baseProdEnv,
          AUTH_2FA_CHALLENGE_SECRET: baseProdEnv.SMS_CODE_SECRET
        })
      ).toThrow("SMS_CODE_SECRET");

      expect(() =>
        validateIndependentSigningSecrets({
          ...baseProdEnv,
          AUTH_TRUSTED_DEVICE_SECRET: "x".repeat(40),
          AUTH_2FA_CHALLENGE_SECRET: "x".repeat(40)
        })
      ).toThrow("AUTH_2FA_CHALLENGE_SECRET");

      const valid = validateIndependentSigningSecrets({
        ...baseProdEnv,
        AUTH_REQUIRE_INDEPENDENT_SECRETS: "true",
        AUTH_TRUSTED_DEVICE_SECRET: "x".repeat(40),
        AUTH_2FA_CHALLENGE_SECRET: "y".repeat(40),
        BUSINESS_ENTRY_CREATE_TARGET_SECRET: "z".repeat(40)
      });
      expect(valid.warnings).toEqual([]);
    });

    it("wires validation into AuthModule.onModuleInit without crashing when secrets are unset", () => {
      process.env = { ...originalEnv, ...baseProdEnv };
      const authModule = new AuthModule();
      expect(() => authModule.onModuleInit()).not.toThrow();

      process.env.AUTH_REQUIRE_INDEPENDENT_SECRETS = "true";
      expect(() => authModule.onModuleInit()).toThrow("AUTH_REQUIRE_INDEPENDENT_SECRETS=true");
    });
  });
});
