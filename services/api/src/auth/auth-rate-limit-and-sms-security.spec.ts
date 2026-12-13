import { BadRequestException, HttpException, UnauthorizedException } from "@nestjs/common";
import { createHash, randomUUID } from "node:crypto";
import { AuditService } from "../audit/audit.service";
import { AuthRateLimitService } from "./auth-rate-limit.service";
import { signTwoFactorChallengeToken } from "./auth-cookies";
import { AuthService } from "./auth.service";
import { AccountRateLimitGuard } from "./guards/account-rate-limit.guard";
import { JwtTokenService } from "./jwt-token.service";
import { SmsVerificationService } from "./sms-verification.service";

interface RateLimitRow {
  key: string;
  hits: number;
  expiresAt: Date;
}

interface SmsChallengeRow {
  id: string;
  phone: string;
  purpose: string;
  binding: string;
  codeHash: string;
  attempts: number;
  delivered: boolean;
  consumedAt: Date | null;
  createdAt: Date;
  expiresAt: Date;
}

/**
 * 具备真实事务原子回滚语义的内存持久化桩：
 * 事务回调若抛出异常，所有在事务内对 authRateLimit / smsChallenge 的写入将完整回滚。
 */
function createTransactionalStore() {
  let rateLimits = new Map<string, RateLimitRow>();
  let challenges = new Map<string, SmsChallengeRow>();
  let txCount = 0;
  let rollbackCount = 0;

  const buildOps = (
    rlMap: Map<string, RateLimitRow>,
    chMap: Map<string, SmsChallengeRow>
  ) => ({
    $executeRaw: jest.fn(async () => 0),
    $queryRaw: jest.fn(async () => []),
    authRateLimit: {
      deleteMany: jest.fn(async ({ where }: { where: { expiresAt: { lt: Date } } }) => {
        let count = 0;
        for (const [k, row] of rlMap.entries()) {
          if (row.expiresAt < where.expiresAt.lt) {
            rlMap.delete(k);
            count++;
          }
        }
        return { count };
      }),
      findUnique: jest.fn(async ({ where }: { where: { key: string } }) => {
        const row = rlMap.get(where.key);
        return row ? { ...row } : null;
      }),
      upsert: jest.fn(
        async ({
          where,
          create,
          update
        }: {
          where: { key: string };
          create: RateLimitRow;
          update: { hits: { increment: number } };
        }) => {
          const existing = rlMap.get(where.key);
          if (existing) {
            const next = { ...existing, hits: existing.hits + update.hits.increment };
            rlMap.set(where.key, next);
            return { ...next };
          }
          const created = { ...create };
          rlMap.set(where.key, created);
          return { ...created };
        }
      )
    },
    smsChallenge: {
      findFirst: jest.fn(
        async ({ where }: { where: { phone?: string; purpose?: string } }) => {
          const matched = [...chMap.values()]
            .filter(
              (row) =>
                (where.phone === undefined || row.phone === where.phone) &&
                (where.purpose === undefined || row.purpose === where.purpose)
            )
            .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
          return matched[0] ? { ...matched[0] } : null;
        }
      ),
      findUnique: jest.fn(
        async ({ where }: { where: { phone_purpose: { phone: string; purpose: string } } }) => {
          const row = chMap.get(`${where.phone_purpose.phone}:${where.phone_purpose.purpose}`);
          return row ? { ...row } : null;
        }
      ),
      upsert: jest.fn(
        async ({
          where,
          create,
          update
        }: {
          where: { phone_purpose: { phone: string; purpose: string } };
          create: SmsChallengeRow;
          update: Partial<SmsChallengeRow>;
        }) => {
          const composite = `${where.phone_purpose.phone}:${where.phone_purpose.purpose}`;
          const existing = chMap.get(composite);
          const next = existing ? { ...existing, ...update } : { ...create };
          chMap.set(composite, next);
          return { ...next };
        }
      ),
      update: jest.fn(
        async ({
          where,
          data
        }: {
          where: { id: string };
          data: { attempts?: { increment: number }; consumedAt?: Date };
        }) => {
          for (const [k, row] of chMap.entries()) {
            if (row.id === where.id) {
              const next = {
                ...row,
                attempts: row.attempts + (data.attempts?.increment ?? 0),
                ...(data.consumedAt !== undefined ? { consumedAt: data.consumedAt } : {})
              };
              chMap.set(k, next);
              return { ...next };
            }
          }
          return null;
        }
      ),
      updateMany: jest.fn(
        async ({
          where,
          data
        }: {
          where: { id?: string; consumedAt?: null };
          data: { delivered?: boolean };
        }) => {
          let count = 0;
          for (const [k, row] of chMap.entries()) {
            if (
              (where.id === undefined || row.id === where.id) &&
              (where.consumedAt === undefined || row.consumedAt === where.consumedAt)
            ) {
              chMap.set(k, { ...row, ...data });
              count++;
            }
          }
          return { count };
        }
      )
    }
  });

  const prisma = {
    get $executeRaw() {
      return buildOps(rateLimits, challenges).$executeRaw;
    },
    get $queryRaw() {
      return buildOps(rateLimits, challenges).$queryRaw;
    },
    get authRateLimit() {
      return buildOps(rateLimits, challenges).authRateLimit;
    },
    get smsChallenge() {
      return buildOps(rateLimits, challenges).smsChallenge;
    },
    $transaction: jest.fn(async <T>(callback: (tx: ReturnType<typeof buildOps>) => Promise<T>) => {
      txCount++;
      const rlSnap = new Map<string, RateLimitRow>(
        [...rateLimits.entries()].map(([k, v]) => [k, { ...v }])
      );
      const chSnap = new Map<string, SmsChallengeRow>(
        [...challenges.entries()].map(([k, v]) => [k, { ...v }])
      );
      try {
        const result = await callback(buildOps(rlSnap, chSnap));
        rateLimits = rlSnap;
        challenges = chSnap;
        return result;
      } catch (error) {
        rollbackCount++;
        throw error;
      }
    })
  };

  const bucketHits = (scope: string, value: string, seconds: number, now = Date.now()) => {
    const window = Math.floor(now / (seconds * 1000));
    const hash = createHash("sha256").update(value).digest("hex");
    return rateLimits.get(`${scope}:${hash}:${window}`)?.hits ?? 0;
  };

  return {
    prisma,
    bucketHits,
    allRateLimitKeys: () => [...rateLimits.keys()],
    stats: () => ({ txCount, rollbackCount })
  };
}

describe("S0-B Security Regressions: RateLimit Rollback, SMS Isolation, 2FA Nonce & Guard Scopes", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env = {
      ...originalEnv,
      NODE_ENV: "test",
      JWT_ACCESS_SECRET: "a".repeat(36),
      JWT_REFRESH_SECRET: "r".repeat(36),
      AUTH_2FA_CHALLENGE_SECRET: "c".repeat(36),
      AUTH_TRUSTED_DEVICE_SECRET: "t".repeat(36),
      SMS_ENABLED: "true",
      SMS_SECRET_ID: "sid-123",
      SMS_SECRET_KEY: "skey-123",
      SMS_SDK_APP_ID: "1400000001",
      SMS_SIGN_NAME: "建工智管",
      SMS_TEMPLATE_ID: "123456",
      SMS_CODE_SECRET: "s".repeat(40)
    };
  });

  afterEach(() => {
    jest.useRealTimers();
    process.env = { ...originalEnv };
  });

  describe("[P0-1] AuthRateLimitService transactional rollback on bucket overflow", () => {
    it("rolls back earlier coarser buckets when a later bucket exceeds its limit", async () => {
      const store = createTransactionalStore();
      const service = new AuthRateLimitService(store.prisma as never);
      const buckets = [
        { scope: "global-day", value: "all", seconds: 86400, max: 200 },
        { scope: "phone-minute", value: "13800000001", seconds: 60, max: 1 }
      ];

      // 1st request succeeds -> both buckets = 1
      await expect(service.take(buckets)).resolves.toBeUndefined();
      expect(store.bucketHits("global-day", "all", 86400)).toBe(1);
      expect(store.bucketHits("phone-minute", "13800000001", 60)).toBe(1);

      // 250 denied retries -> MUST roll back global-day every single time!
      for (let i = 0; i < 250; i++) {
        await expect(service.take(buckets)).rejects.toMatchObject({ status: 429 });
      }
      expect(store.bucketHits("global-day", "all", 86400)).toBe(1);
      expect(store.bucketHits("phone-minute", "13800000001", 60)).toBe(1);
      expect(store.stats().rollbackCount).toBe(250);
    });

    it("tryTake returns false without throwing and rolls back cleanly", async () => {
      const store = createTransactionalStore();
      const service = new AuthRateLimitService(store.prisma as never);
      const buckets = [
        { scope: "outer-day", value: "all", seconds: 86400, max: 10 },
        { scope: "inner-min", value: "target", seconds: 60, max: 1 }
      ];

      await expect(service.tryTake(buckets)).resolves.toBe(true);
      await expect(service.tryTake(buckets)).resolves.toBe(false);
      expect(store.bucketHits("outer-day", "all", 86400)).toBe(1);
      expect(store.bucketHits("inner-min", "target", 60)).toBe(1);
    });
  });

  describe("[P0-1 + Trap 3] SmsVerificationService quota decoupling, purpose isolation & anti-enumeration", () => {
    it("ineligible reset flood across many IPs consumes zero real SMS delivery quota and never impacts login_2fa", async () => {
      const store = createTransactionalStore();
      const rateLimit = new AuthRateLimitService(store.prisma as never);
      const gateway = { send: jest.fn(async () => undefined) };
      const sms = new SmsVerificationService(store.prisma as never, rateLimit, gateway as never);

      // 60 anonymous reset requests for unregistered phones across different IPs
      for (let i = 0; i < 60; i++) {
        const res = await sms.send(
          `1391111${String(i).padStart(4, "0")}`,
          "reset",
          `203.0.113.${i + 1}`,
          "unavailable",
          false
        );
        expect(res).toEqual({ ok: true, retryAfterSeconds: 60 });
      }
      expect(gateway.send).not.toHaveBeenCalled();
      expect(store.bucketHits("sms-global-day:reset", "all", 86400)).toBe(0);
      expect(store.bucketHits("sms-global-day:login_2fa", "all", 86400)).toBe(0);

      // Executive login_2fa works completely unaffected
      await expect(
        sms.send("13800138000", "login_2fa", "118.112.1.5", "login2fa:exec:0:n1", true)
      ).resolves.toEqual({ ok: true, retryAfterSeconds: 60 });
      expect(gateway.send).toHaveBeenCalledTimes(1);
      expect(store.bucketHits("sms-global-day:login_2fa", "all", 86400)).toBe(1);
    });

    it("keeps responses 100% isomorphic between registered and unregistered phones across same IP and multiple IPs", async () => {
      const store = createTransactionalStore();
      const rateLimit = new AuthRateLimitService(store.prisma as never);
      const gateway = { send: jest.fn(async () => undefined) };
      const sms = new SmsVerificationService(store.prisma as never, rateLimit, gateway as never);

      // Same IP: 1st request returns { ok: true, retryAfterSeconds: 60 } for BOTH registered & unregistered
      await expect(
        sms.send("13800000011", "reset", "198.51.100.10", "user:u1:0", true)
      ).resolves.toEqual({ ok: true, retryAfterSeconds: 60 });
      await expect(
        sms.send("13800000012", "reset", "198.51.100.10", "unavailable", false)
      ).resolves.toEqual({ ok: true, retryAfterSeconds: 60 });

      // Same IP immediate 2nd request: BOTH throw 429 identically!
      await expect(
        sms.send("13800000011", "reset", "198.51.100.10", "user:u1:0", true)
      ).rejects.toMatchObject({ status: 429 });
      await expect(
        sms.send("13800000012", "reset", "198.51.100.10", "unavailable", false)
      ).rejects.toMatchObject({ status: 429 });

      // Different IP within 60s: BOTH return { ok: true, retryAfterSeconds: 60 } silently (zero oracle),
      // and gateway is NOT called a second time!
      await expect(
        sms.send("13800000011", "reset", "198.51.100.20", "user:u1:0", true)
      ).resolves.toEqual({ ok: true, retryAfterSeconds: 60 });
      await expect(
        sms.send("13800000012", "reset", "198.51.100.20", "unavailable", false)
      ).resolves.toEqual({ ok: true, retryAfterSeconds: 60 });
      expect(gateway.send).toHaveBeenCalledTimes(1);
    });

    it("caps anonymous register SMS independently (30/day global) without touching login_2fa or reset", async () => {
      const store = createTransactionalStore();
      const rateLimit = new AuthRateLimitService(store.prisma as never);
      const gateway = { send: jest.fn(async () => undefined) };
      const sms = new SmsVerificationService(store.prisma as never, rateLimit, gateway as never);

      // 40 unregistered phones (all eligible=true!) across 40 different IPs
      for (let i = 0; i < 40; i++) {
        const res = await sms.send(
          `1370000${String(i).padStart(4, "0")}`,
          "register",
          `192.0.2.${i + 1}`,
          `register:1370000${String(i).padStart(4, "0")}`,
          true
        );
        expect(res).toEqual({ ok: true, retryAfterSeconds: 60 });
      }
      // Strictly capped at 30 real SMS deliveries
      expect(gateway.send).toHaveBeenCalledTimes(30);
      expect(store.bucketHits("sms-global-day:register", "all", 86400)).toBe(30);
      expect(store.bucketHits("sms-global-day:login_2fa", "all", 86400)).toBe(0);
      expect(store.bucketHits("sms-global-day:reset", "all", 86400)).toBe(0);

      // Executive login_2fa & legitimate reset remain 100% functional
      await sms.send("13800138000", "login_2fa", "118.112.1.5", "login2fa:exec:0:n1", true);
      await sms.send("13800138001", "reset", "118.112.1.6", "user:u2:0", true);
      expect(gateway.send).toHaveBeenCalledTimes(32);
    });

    it("isolates 60s DB lock by (phone, purpose) so anonymous reset can NEVER block executive login_2fa", async () => {
      const store = createTransactionalStore();
      const rateLimit = new AuthRateLimitService(store.prisma as never);
      const gateway = { send: jest.fn(async () => undefined) };
      const sms = new SmsVerificationService(store.prisma as never, rateLimit, gateway as never);

      const execPhone = "13800138000";
      // Attacker triggers anonymous reset on executive's phone
      await sms.send(execPhone, "reset", "203.0.113.99", "user:exec:0", true);
      expect(gateway.send).toHaveBeenCalledTimes(1);

      // 0 seconds later, executive logs in with 2FA -> MUST succeed!
      await expect(
        sms.send(execPhone, "login_2fa", "118.112.1.5", "login2fa:exec:0:nonce-1", true)
      ).resolves.toEqual({ ok: true, retryAfterSeconds: 60 });
      expect(gateway.send).toHaveBeenCalledTimes(2);

      // Executive immediately retrying login_2fa within 60s IS blocked by login_2fa's own 60s cooldown
      // without burning login_2fa daily/global quota
      await expect(
        sms.send(execPhone, "login_2fa", "118.112.1.5", "login2fa:exec:0:nonce-1", true)
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(store.bucketHits("sms-phone-day:login_2fa", execPhone, 86400)).toBe(1);
      expect(store.bucketHits("sms-global-day:login_2fa", "all", 86400)).toBe(1);
    });
  });

  describe("[P1-16 + P1-8] AccountRateLimitGuard & AuthService 2FA nonce limit + scope splitting", () => {
    function makeContext(req: Record<string, unknown>) {
      return {
        switchToHttp: () => ({
          getRequest: () => req
        })
      } as never;
    }

    it("forged challengeTokens sharing executive UUID 64-char prefix NEVER lock out the real 2FA challengeToken", async () => {
      const store = createTransactionalStore();
      const rateLimit = new AuthRateLimitService(store.prisma as never);
      const guard = new AccountRateLimitGuard(rateLimit);
      const gateway = { send: jest.fn(async () => undefined) };
      const sms = new SmsVerificationService(store.prisma as never, rateLimit, gateway as never);
      const execId = randomUUID();
      const realChallenge = signTwoFactorChallengeToken({
        userId: execId,
        sessionVersion: 0,
        phone: "13800138000"
      });
      // Forge token with identical first 64 chars (which encodes {"sub":"<uuid>","v...) but bogus signature
      const forgedPrefix = realChallenge.token.slice(0, 64);

      const authPrisma = {
        ...store.prisma,
        user: {
          findUnique: jest.fn().mockResolvedValue({
            id: execId,
            name: "董事长",
            phone: "13800138000",
            isActive: true,
            sessionVersion: 0,
            mustChangePassword: false,
            temporaryPasswordExpiresAt: null
          }),
          update: jest.fn().mockResolvedValue({})
        },
        userPosition: { findMany: jest.fn().mockResolvedValue([]) },
        position: { findMany: jest.fn().mockResolvedValue([]) },
        projectMember: { findMany: jest.fn().mockResolvedValue([]) },
        refreshToken: { create: jest.fn().mockResolvedValue({}) },
        auditLog: { create: jest.fn().mockResolvedValue({}) }
      };
      const authService = new AuthService(
        authPrisma as never,
        new JwtTokenService(),
        new AuditService(),
        sms,
        rateLimit
      );

      // Attacker sends 25 forged tokens with the exact same 64-char UUID prefix from attacker IP
      for (let i = 0; i < 25; i++) {
        const forgedToken = `${forgedPrefix}forged${i}.invalidsig`;
        await guard.canActivate(
          makeContext({
            method: "POST",
            route: { path: "/auth/login/verify-2fa" },
            socket: { remoteAddress: "203.0.113.55" },
            headers: {},
            body: { challengeToken: forgedToken, code: "000000" }
          })
        );
        await expect(
          authService.verifyTwoFactorLogin({ challengeToken: forgedToken, code: "000000" })
        ).rejects.toBeInstanceOf(UnauthorizedException);
      }

      // Zero hits on the real nonce bucket!
      expect(
        store.bucketHits("login-2fa-verify-nonce", `${execId}:${realChallenge.nonce}`, 900)
      ).toBe(0);

      // Executive from office IP passes Guard and triggers verified 2FA flow cleanly
      await expect(
        guard.canActivate(
          makeContext({
            method: "POST",
            route: { path: "/auth/login/verify-2fa" },
            socket: { remoteAddress: "118.112.1.5" },
            headers: {},
            body: { challengeToken: realChallenge.token, code: "123456" }
          })
        )
      ).resolves.toBe(true);

      // Real token brute force IS strictly rate-limited after 10 verified attempts per (sub, nonce)
      for (let i = 0; i < 10; i++) {
        await expect(
          authService.verifyTwoFactorLogin({ challengeToken: realChallenge.token, code: "000000" })
        ).rejects.toBeInstanceOf(BadRequestException);
      }
      await expect(
        authService.verifyTwoFactorLogin({ challengeToken: realChallenge.token, code: "000000" })
      ).rejects.toMatchObject({ status: 429 });

      // A freshly issued challengeToken (new nonce) for the same executive is NOT locked out!
      const freshChallenge = signTwoFactorChallengeToken({
        userId: execId,
        sessionVersion: 0,
        phone: "13800138000"
      });
      await expect(
        authService.verifyTwoFactorLogin({ challengeToken: freshChallenge.token, code: "000000" })
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it("enforces post-HMAC resend-2fa nonce limit (5/15m) and rejects expired temporary password on resend", async () => {
      const store = createTransactionalStore();
      const rateLimit = new AuthRateLimitService(store.prisma as never);
      const gateway = { send: jest.fn(async () => undefined) };
      const sms = new SmsVerificationService(store.prisma as never, rateLimit, gateway as never);
      const execId = randomUUID();
      const challenge = signTwoFactorChallengeToken({
        userId: execId,
        sessionVersion: 0,
        phone: "13800138000"
      });

      const userFindUnique = jest.fn().mockResolvedValue({
        id: execId,
        phone: "13800138000",
        isActive: true,
        sessionVersion: 0,
        temporaryPasswordExpiresAt: new Date(Date.now() - 1000)
      });
      const authService = new AuthService(
        { ...store.prisma, user: { findUnique: userFindUnique } } as never,
        new JwtTokenService(),
        new AuditService(),
        sms,
        rateLimit
      );

      // Expired temp password rejected on resend
      await expect(
        authService.resendTwoFactorLogin({ challengeToken: challenge.token }, "118.112.1.5")
      ).rejects.toBeInstanceOf(UnauthorizedException);

      // 4 more calls reach 5/15m, 6th call hits 429
      for (let i = 0; i < 4; i++) {
        await expect(
          authService.resendTwoFactorLogin({ challengeToken: challenge.token }, "118.112.1.5")
        ).rejects.toBeInstanceOf(UnauthorizedException);
      }
      await expect(
        authService.resendTwoFactorLogin({ challengeToken: challenge.token }, "118.112.1.5")
      ).rejects.toMatchObject({ status: 429 });
    });

    it("isolates scopes across /auth/login, /employee-onboarding/login, /account-security/reset-with-sms, and /account-security/recover", async () => {
      const store = createTransactionalStore();
      const rateLimit = new AuthRateLimitService(store.prisma as never);
      const guard = new AccountRateLimitGuard(rateLimit);
      const chairmanPhone = "13800138000";

      // Exhaust /account-security/reset-with-sms (15/15m) from attacker IP
      for (let i = 0; i < 15; i++) {
        await expect(
          guard.canActivate(
            makeContext({
              method: "POST",
              route: { path: "/account-security/reset-with-sms" },
              socket: { remoteAddress: "203.0.113.1" },
              headers: {},
              body: { phone: chairmanPhone }
            })
          )
        ).resolves.toBe(true);
      }
      await expect(
        guard.canActivate(
          makeContext({
            method: "POST",
            route: { path: "/account-security/reset-with-sms" },
            socket: { remoteAddress: "203.0.113.2" },
            headers: {},
            body: { phone: chairmanPhone }
          })
        )
      ).rejects.toMatchObject({ status: 429 });

      // Exhaust /employee-onboarding/login (30/15m) from attacker IP
      for (let i = 0; i < 30; i++) {
        await expect(
          guard.canActivate(
            makeContext({
              method: "POST",
              route: { path: "/employee-onboarding/login" },
              socket: { remoteAddress: "203.0.113.3" },
              headers: {},
              body: { phone: chairmanPhone }
            })
          )
        ).resolves.toBe(true);
      }
      await expect(
        guard.canActivate(
          makeContext({
            method: "POST",
            route: { path: "/employee-onboarding/login" },
            socket: { remoteAddress: "203.0.113.4" },
            headers: {},
            body: { phone: chairmanPhone }
          })
        )
      ).rejects.toMatchObject({ status: 429 });

      // Chairman's normal /auth/login AND emergency /account-security/recover are BOTH still untouched!
      await expect(
        guard.canActivate(
          makeContext({
            method: "POST",
            route: { path: "/auth/login" },
            socket: { remoteAddress: "118.112.1.5" },
            headers: {},
            body: { phone: chairmanPhone }
          })
        )
      ).resolves.toBe(true);
      await expect(
        guard.canActivate(
          makeContext({
            method: "POST",
            route: { path: "/account-security/recover" },
            socket: { remoteAddress: "118.112.1.5" },
            headers: {},
            body: { phone: chairmanPhone }
          })
        )
      ).resolves.toBe(true);

      // Even if /auth/login is exhausted (29 more times -> 30 total), /account-security/recover still works!
      for (let i = 0; i < 29; i++) {
        await guard.canActivate(
          makeContext({
            method: "POST",
            route: { path: "/auth/login" },
            socket: { remoteAddress: "203.0.113.5" },
            headers: {},
            body: { phone: chairmanPhone }
          })
        );
      }
      await expect(
        guard.canActivate(
          makeContext({
            method: "POST",
            route: { path: "/auth/login" },
            socket: { remoteAddress: "118.112.1.5" },
            headers: {},
            body: { phone: chairmanPhone }
          })
        )
      ).rejects.toMatchObject({ status: 429 });
      await expect(
        guard.canActivate(
          makeContext({
            method: "POST",
            route: { path: "/account-security/recover" },
            socket: { remoteAddress: "118.112.1.5" },
            headers: {},
            body: { phone: chairmanPhone }
          })
        )
      ).resolves.toBe(true);
    });

    it("covers PATCH /auth/profile, POST /auth/change-password, POST /account-security/recovery-code, and normalizes path case/trailing slash", async () => {
      const store = createTransactionalStore();
      const rateLimit = new AuthRateLimitService(store.prisma as never);
      const guard = new AccountRateLimitGuard(rateLimit);

      // Unrelated PATCH route passes through without touching rate limits
      await expect(
        guard.canActivate(
          makeContext({
            method: "PATCH",
            route: { path: "/projects/:id" },
            socket: { remoteAddress: "118.112.1.5" },
            headers: {},
            user: { id: "u-1" }
          })
        )
      ).resolves.toBe(true);
      expect(store.allRateLimitKeys()).toHaveLength(0);

      // PATCH /auth/profile rate-limited at 15/15m per user
      for (let i = 0; i < 15; i++) {
        await expect(
          guard.canActivate(
            makeContext({
              method: "PATCH",
              path: "/AUTH/PROFILE/",
              socket: { remoteAddress: "118.112.1.5" },
              headers: {},
              user: { id: "u-profile" }
            })
          )
        ).resolves.toBe(true);
      }
      await expect(
        guard.canActivate(
          makeContext({
            method: "PATCH",
            route: { path: "/auth/profile" },
            socket: { remoteAddress: "118.112.1.5" },
            headers: {},
            user: { id: "u-profile" }
          })
        )
      ).rejects.toBeInstanceOf(HttpException);

      // POST /auth/change-password rate-limited at 10/15m per user
      for (let i = 0; i < 10; i++) {
        await guard.canActivate(
          makeContext({
            method: "POST",
            route: { path: "/auth/change-password" },
            socket: { remoteAddress: "118.112.1.5" },
            headers: {},
            user: { id: "u-chg" }
          })
        );
      }
      await expect(
        guard.canActivate(
          makeContext({
            method: "POST",
            route: { path: "/auth/change-password" },
            socket: { remoteAddress: "118.112.1.5" },
            headers: {},
            user: { id: "u-chg" }
          })
        )
      ).rejects.toMatchObject({ status: 429 });

      // POST /account-security/recovery-code rate-limited at 10/15m per user
      for (let i = 0; i < 10; i++) {
        await guard.canActivate(
          makeContext({
            method: "POST",
            route: { path: "/account-security/recovery-code" },
            socket: { remoteAddress: "118.112.1.5" },
            headers: {},
            user: { id: "u-rec" }
          })
        );
      }
      await expect(
        guard.canActivate(
          makeContext({
            method: "POST",
            route: { path: "/account-security/recovery-code" },
            socket: { remoteAddress: "118.112.1.5" },
            headers: {},
            user: { id: "u-rec" }
          })
        )
      ).rejects.toMatchObject({ status: 429 });
    });

    it("enforces strict per-user 1/min, 5/hour, 10/day limits on phone-change-sms and users/:id/phone-change-sms across rotating IPs", async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date("2026-12-13T10:00:00.000Z"));
      const store = createTransactionalStore();
      const rateLimit = new AuthRateLimitService(store.prisma as never);
      const guard = new AccountRateLimitGuard(rateLimit);

      for (const routeConfig of [
        { route: { path: "/account-security/phone-change-sms" }, userId: "u-phone-self" },
        { route: { path: "/account-security/users/:id/phone-change-sms" }, userId: "u-phone-admin" }
      ]) {
        // 1/min allowed, 2nd within same minute blocked even from different IP
        await expect(
          guard.canActivate(
            makeContext({
              method: "POST",
              route: routeConfig.route,
              socket: { remoteAddress: "203.0.113.1" },
              headers: {},
              user: { id: routeConfig.userId }
            })
          )
        ).resolves.toBe(true);
        await expect(
          guard.canActivate(
            makeContext({
              method: "POST",
              route: routeConfig.route,
              socket: { remoteAddress: "203.0.113.2" },
              headers: {},
              user: { id: routeConfig.userId }
            })
          )
        ).rejects.toMatchObject({ status: 429 });

        // 4 more in the next 4 minutes reach 5/hour; 6th in same hour blocked
        for (let m = 1; m <= 4; m++) {
          jest.advanceTimersByTime(61_000);
          await expect(
            guard.canActivate(
              makeContext({
                method: "POST",
                route: routeConfig.route,
                socket: { remoteAddress: `203.0.113.${m + 10}` },
                headers: {},
                user: { id: routeConfig.userId }
              })
            )
          ).resolves.toBe(true);
        }
        jest.advanceTimersByTime(61_000);
        await expect(
          guard.canActivate(
            makeContext({
              method: "POST",
              route: routeConfig.route,
              socket: { remoteAddress: "203.0.113.99" },
              headers: {},
              user: { id: routeConfig.userId }
            })
          )
        ).rejects.toMatchObject({ status: 429 });

        // Next hour allows 5 more (reaching 10/day); 11th in same day blocked even in hour 3
        jest.advanceTimersByTime(3_600_000);
        for (let m = 0; m < 5; m++) {
          jest.advanceTimersByTime(61_000);
          await expect(
            guard.canActivate(
              makeContext({
                method: "POST",
                route: routeConfig.route,
                socket: { remoteAddress: `203.0.113.${m + 30}` },
                headers: {},
                user: { id: routeConfig.userId }
              })
            )
          ).resolves.toBe(true);
        }
        jest.advanceTimersByTime(3_600_000);
        await expect(
          guard.canActivate(
            makeContext({
              method: "POST",
              route: routeConfig.route,
              socket: { remoteAddress: "203.0.113.199" },
              headers: {},
              user: { id: routeConfig.userId }
            })
          )
        ).rejects.toMatchObject({ status: 429 });
      }
    });
  });
});
