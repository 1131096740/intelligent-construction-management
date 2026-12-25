import { BadRequestException, Logger, ServiceUnavailableException } from "@nestjs/common";
import { createHmac } from "node:crypto";
import { AuthRateLimitService } from "./auth-rate-limit.service";
import {
  SMS_DELIVERY_STATUSES,
  SMS_DELIVERY_TRANSITIONS,
  assertSmsDeliveryTransition,
  buildSmsDeliveryStateData,
  canTransitionSmsDeliveryStatus,
  isSmsDeliveryVerifiable,
  resolveSmsDeliveryStatus,
  type SmsDeliveryStatus
} from "./sms-challenge-state";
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
  deliveryStatus?: string;
  consumedAt: Date | null;
  createdAt: Date;
  expiresAt: Date;
}

interface StoreHooks {
  onUpdateMany?: (args: {
    where: { id?: string; consumedAt?: null; deliveryStatus?: string };
    data: Partial<SmsChallengeRow>;
    callIndex: number;
  }) => Promise<void> | void;
  onBeforeVerifyUpdate?: () => Promise<void> | void;
}

/**
 * In-memory transactional store with real per-(phone, purpose) FOR UPDATE row locking
 * so concurrent verify() calls serialize identically to PostgreSQL.
 */
function createSmsTestStore(hooks: StoreHooks = {}) {
  let rateLimits = new Map<string, RateLimitRow>();
  let challenges = new Map<string, SmsChallengeRow>();
  const rowLockTails = new Map<string, Promise<void>>();
  let updateManyCalls = 0;

  const acquireRowLock = async (lockKey: string): Promise<() => void> => {
    const previous = rowLockTails.get(lockKey) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    rowLockTails.set(lockKey, previous.then(() => current));
    await previous;
    return () => {
      release();
    };
  };

  const buildOps = (
    rlMap: Map<string, RateLimitRow>,
    chMap: Map<string, SmsChallengeRow>,
    onUnlock?: (unlock: () => void) => void
  ) => ({
    $executeRaw: jest.fn(async () => 0),
    $queryRaw: jest.fn(async (_strings: TemplateStringsArray, ...values: unknown[]) => {
      if (onUnlock && values.length >= 2) {
        const lockKey = `${String(values[0])}:${String(values[1])}`;
        const unlock = await acquireRowLock(lockKey);
        onUnlock(unlock);
        // Refresh transaction snapshot after acquiring the row lock (READ COMMITTED semantics)
        const latest = challenges.get(lockKey);
        if (latest) {
          chMap.set(lockKey, { ...latest });
        } else {
          chMap.delete(lockKey);
        }
      }
      return [];
    }),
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
          data: {
            attempts?: { increment: number };
            consumedAt?: Date | null;
            delivered?: boolean;
            deliveryStatus?: string;
          };
        }) => {
          if (hooks.onBeforeVerifyUpdate) {
            await hooks.onBeforeVerifyUpdate();
          }
          for (const [k, row] of chMap.entries()) {
            if (row.id === where.id) {
              const next: SmsChallengeRow = {
                ...row,
                attempts: row.attempts + (data.attempts?.increment ?? 0),
                ...(data.consumedAt !== undefined ? { consumedAt: data.consumedAt } : {}),
                ...(data.delivered !== undefined ? { delivered: data.delivered } : {}),
                ...(data.deliveryStatus !== undefined
                  ? { deliveryStatus: data.deliveryStatus }
                  : {})
              };
              chMap.set(k, next);
              return { ...next };
            }
          }
          throw new Error(`SmsChallenge not found: ${where.id}`);
        }
      ),
      updateMany: jest.fn(
        async ({
          where,
          data
        }: {
          where: { id?: string; consumedAt?: null; deliveryStatus?: string };
          data: Partial<SmsChallengeRow>;
        }) => {
          updateManyCalls++;
          if (hooks.onUpdateMany) {
            await hooks.onUpdateMany({ where, data, callIndex: updateManyCalls });
          }
          let count = 0;
          for (const [k, row] of chMap.entries()) {
            if (
              (where.id === undefined || row.id === where.id) &&
              (where.consumedAt === undefined || row.consumedAt === where.consumedAt) &&
              (where.deliveryStatus === undefined || row.deliveryStatus === where.deliveryStatus)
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
    $transaction: jest.fn(
      async <T>(callback: (tx: ReturnType<typeof buildOps>) => Promise<T>) => {
        const rlSnap = new Map<string, RateLimitRow>(
          [...rateLimits.entries()].map(([k, v]) => [k, { ...v }])
        );
        const chSnap = new Map<string, SmsChallengeRow>(
          [...challenges.entries()].map(([k, v]) => [k, { ...v }])
        );
        const unlocks: Array<() => void> = [];
        try {
          const result = await callback(
            buildOps(rlSnap, chSnap, (unlock) => {
              unlocks.push(unlock);
            })
          );
          rateLimits = rlSnap;
          challenges = chSnap;
          return result;
        } finally {
          for (const unlock of unlocks) {
            unlock();
          }
        }
      }
    )
  };

  return {
    prisma,
    getChallenge: (phone: string, purpose: string) => {
      const row = challenges.get(`${phone}:${purpose}`);
      return row ? { ...row } : null;
    },
    setChallenge: (row: SmsChallengeRow) => {
      challenges.set(`${row.phone}:${row.purpose}`, { ...row });
    },
    getUpdateManyCalls: () => updateManyCalls
  };
}

describe("SmsChallenge delivery state machine & SmsVerificationService atomicity (#918)", () => {
  const originalEnv = { ...process.env };
  const testCodeSecret = "s".repeat(40);

  const signCodeHash = (id: string, phone: string, purpose: string, code: string) =>
    createHmac("sha256", testCodeSecret).update(`${id}:${phone}:${purpose}:${code}`).digest("hex");

  beforeEach(() => {
    process.env = {
      ...originalEnv,
      NODE_ENV: "test",
      SMS_ENABLED: "true",
      SMS_SECRET_ID: "test-sms-sid",
      SMS_SECRET_KEY: "test-sms-skey",
      SMS_SDK_APP_ID: "1400000001",
      SMS_SIGN_NAME: "建工智管",
      SMS_TEMPLATE_ID: "123456",
      SMS_CODE_SECRET: testCodeSecret
    };
  });

  afterEach(() => {
    jest.restoreAllMocks();
    process.env = { ...originalEnv };
  });

  describe("sms-challenge-state explicit transition table", () => {
    it("enforces exact allowed and forbidden delivery transitions", () => {
      expect(SMS_DELIVERY_STATUSES).toEqual(["sending", "delivered", "failed"]);
      expect(SMS_DELIVERY_TRANSITIONS.sending).toEqual(["delivered", "failed"]);
      expect(SMS_DELIVERY_TRANSITIONS.delivered).toEqual([]);
      expect(SMS_DELIVERY_TRANSITIONS.failed).toEqual([]);

      const allowed = new Set(["sending->delivered", "sending->failed"]);
      for (const from of SMS_DELIVERY_STATUSES) {
        for (const to of SMS_DELIVERY_STATUSES) {
          const isAllowed = allowed.has(`${from}->${to}`);
          expect(canTransitionSmsDeliveryStatus(from, to)).toBe(isAllowed);
          if (isAllowed) {
            expect(() => assertSmsDeliveryTransition(from, to)).not.toThrow();
          } else {
            expect(() => assertSmsDeliveryTransition(from, to)).toThrow(
              `Illegal SmsChallenge delivery transition: ${from} -> ${to}`
            );
          }
        }
      }
    });

    it("resolves explicit, legacy, corrupted, and missing rows safely (fail-closed)", () => {
      expect(resolveSmsDeliveryStatus({ deliveryStatus: "sending", delivered: false })).toBe("sending");
      expect(resolveSmsDeliveryStatus({ deliveryStatus: "delivered", delivered: true })).toBe("delivered");
      expect(resolveSmsDeliveryStatus({ deliveryStatus: "failed", delivered: false })).toBe("failed");
      expect(resolveSmsDeliveryStatus({ deliveryStatus: "corrupted", delivered: true })).toBe("failed");
      expect(resolveSmsDeliveryStatus({ delivered: true })).toBe("delivered");
      expect(resolveSmsDeliveryStatus({ delivered: false })).toBe("failed");
      expect(resolveSmsDeliveryStatus(null)).toBe("failed");
      expect(resolveSmsDeliveryStatus(undefined)).toBe("failed");

      const verifiability: Record<SmsDeliveryStatus, boolean> = {
        sending: true,
        delivered: true,
        failed: false
      };
      for (const status of SMS_DELIVERY_STATUSES) {
        expect(isSmsDeliveryVerifiable(status)).toBe(verifiability[status]);
      }

      expect(buildSmsDeliveryStateData("sending")).toEqual({
        delivered: false,
        deliveryStatus: "sending"
      });
      expect(buildSmsDeliveryStateData("delivered")).toEqual({
        delivered: true,
        deliveryStatus: "delivered"
      });
      expect(buildSmsDeliveryStateData("failed")).toEqual({
        delivered: false,
        deliveryStatus: "failed"
      });
    });
  });

  describe("normal delivery & single-use replay protection", () => {
    it("transitions sending -> delivered on send, verifies once, and blocks replay", async () => {
      const store = createSmsTestStore();
      const rateLimit = new AuthRateLimitService(store.prisma as never);
      let sentCode = "";
      let stateDuringGatewaySend: SmsChallengeRow | null = null;
      const gateway = {
        send: jest.fn(async (phone: string, code: string) => {
          sentCode = code;
          stateDuringGatewaySend = store.getChallenge(phone, "login_2fa");
        })
      };
      const sms = new SmsVerificationService(store.prisma as never, rateLimit, gateway as never);

      const res = await sms.send("13800138000", "login_2fa", "118.112.1.5", "login2fa:u1:0:n1", true);
      expect(res).toEqual({ ok: true, retryAfterSeconds: 60 });
      expect(stateDuringGatewaySend).toMatchObject({
        delivered: false,
        deliveryStatus: "sending",
        consumedAt: null,
        attempts: 0
      });

      const afterSend = store.getChallenge("13800138000", "login_2fa");
      expect(afterSend).toMatchObject({
        delivered: true,
        deliveryStatus: "delivered",
        consumedAt: null,
        attempts: 0
      });

      await expect(
        sms.verify("13800138000", "login_2fa", sentCode, "login2fa:u1:0:n1")
      ).resolves.toBeUndefined();

      const afterVerify = store.getChallenge("13800138000", "login_2fa");
      expect(afterVerify).toMatchObject({
        delivered: true,
        deliveryStatus: "delivered",
        attempts: 1
      });
      expect(afterVerify?.consumedAt).toBeInstanceOf(Date);

      // Replay with the exact same code MUST fail
      await expect(
        sms.verify("13800138000", "login_2fa", sentCode, "login2fa:u1:0:n1")
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(store.getChallenge("13800138000", "login_2fa")?.attempts).toBe(1);
    });
  });

  describe("gateway send failure (must NEVER be verifiable)", () => {
    it("marks deliveryStatus=failed and rejects even the genuine code", async () => {
      const store = createSmsTestStore();
      const rateLimit = new AuthRateLimitService(store.prisma as never);
      let attemptedCode = "";
      const gateway = {
        send: jest.fn(async (_phone: string, code: string) => {
          attemptedCode = code;
          throw new ServiceUnavailableException("短信暂未发送成功，请稍后重试或联系管理员");
        })
      };
      const sms = new SmsVerificationService(store.prisma as never, rateLimit, gateway as never);

      await expect(
        sms.send("13800138001", "login_2fa", "118.112.1.5", "login2fa:u2:0:n1", true)
      ).rejects.toBeInstanceOf(ServiceUnavailableException);

      const failedRow = store.getChallenge("13800138001", "login_2fa");
      expect(failedRow).toMatchObject({
        delivered: false,
        deliveryStatus: "failed",
        consumedAt: null,
        attempts: 0
      });

      // Even presenting the real 6-digit code + binding MUST be rejected!
      await expect(
        sms.verify("13800138001", "login_2fa", attemptedCode, "login2fa:u2:0:n1")
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(store.getChallenge("13800138001", "login_2fa")).toMatchObject({
        delivered: false,
        deliveryStatus: "failed",
        consumedAt: null,
        attempts: 0
      });
    });

    it("retries transient DB failure when marking failed and still seals the challenge as failed", async () => {
      const store = createSmsTestStore({
        onUpdateMany: ({ callIndex }) => {
          if (callIndex === 1) {
            throw new Error("transient DB timeout");
          }
        }
      });
      const rateLimit = new AuthRateLimitService(store.prisma as never);
      let attemptedCode = "";
      const gateway = {
        send: jest.fn(async (_phone: string, code: string) => {
          attemptedCode = code;
          throw new ServiceUnavailableException("gateway failed");
        })
      };
      const sms = new SmsVerificationService(store.prisma as never, rateLimit, gateway as never);

      await expect(
        sms.send("13800138002", "reset", "118.112.1.5", "user:u3:0", true)
      ).rejects.toBeInstanceOf(ServiceUnavailableException);

      expect(store.getUpdateManyCalls()).toBe(2);
      expect(store.getChallenge("13800138002", "reset")).toMatchObject({
        delivered: false,
        deliveryStatus: "failed"
      });
      await expect(
        sms.verify("13800138002", "reset", attemptedCode, "user:u3:0")
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it("rethrows original gateway error and logs sanitized warning without phone/code when mark-failed exhausts retries", async () => {
      const warnSpy = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
      const store = createSmsTestStore({
        onUpdateMany: () => {
          throw new Error("database unavailable");
        }
      });
      const rateLimit = new AuthRateLimitService(store.prisma as never);
      let attemptedCode = "";
      const gateway = {
        send: jest.fn(async (_phone: string, code: string) => {
          attemptedCode = code;
          throw new ServiceUnavailableException("gateway unavailable");
        })
      };
      const sms = new SmsVerificationService(store.prisma as never, rateLimit, gateway as never);

      await expect(
        sms.send("13800138003", "login_2fa", "118.112.1.5", "login2fa:u4:0:n1", true)
      ).rejects.toThrow("gateway unavailable");

      expect(store.getUpdateManyCalls()).toBe(3);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      const logMessage = String(warnSpy.mock.calls[0][0]);
      expect(logMessage).toContain("mark-failed");
      expect(logMessage).not.toContain("13800138003");
      expect(logMessage).not.toContain(attemptedCode);
      expect(logMessage).not.toContain("login2fa:u4:0:n1");
    });
  });

  describe("post-send DB failure / crash recovery", () => {
    it("retries transient post-send DB failure and marks delivered cleanly", async () => {
      const store = createSmsTestStore({
        onUpdateMany: ({ callIndex }) => {
          if (callIndex === 1) {
            throw new Error("connection reset by peer");
          }
        }
      });
      const rateLimit = new AuthRateLimitService(store.prisma as never);
      let sentCode = "";
      const gateway = {
        send: jest.fn(async (_phone: string, code: string) => {
          sentCode = code;
        })
      };
      const sms = new SmsVerificationService(store.prisma as never, rateLimit, gateway as never);

      await expect(
        sms.send("13800138010", "login_2fa", "118.112.1.5", "login2fa:u10:0:n1", true)
      ).resolves.toEqual({ ok: true, retryAfterSeconds: 60 });

      expect(store.getUpdateManyCalls()).toBe(2);
      expect(store.getChallenge("13800138010", "login_2fa")).toMatchObject({
        delivered: true,
        deliveryStatus: "delivered",
        consumedAt: null
      });

      await expect(
        sms.verify("13800138010", "login_2fa", sentCode, "login2fa:u10:0:n1")
      ).resolves.toBeUndefined();
    });

    it("recovers cleanly on verify when all post-send DB mark retries fail (or process crashes after gateway.send)", async () => {
      const warnSpy = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
      const store = createSmsTestStore({
        onUpdateMany: () => {
          throw new Error("DB failover during post-send mark");
        }
      });
      const rateLimit = new AuthRateLimitService(store.prisma as never);
      let sentCode = "";
      const gateway = {
        send: jest.fn(async (_phone: string, code: string) => {
          sentCode = code;
        })
      };
      const sms = new SmsVerificationService(store.prisma as never, rateLimit, gateway as never);

      // send() does NOT throw when gateway already succeeded and post-send DB mark fails
      await expect(
        sms.send("13800138011", "login_2fa", "118.112.1.5", "login2fa:u11:0:n1", true)
      ).resolves.toEqual({ ok: true, retryAfterSeconds: 60 });

      expect(store.getUpdateManyCalls()).toBe(3);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      const logMessage = String(warnSpy.mock.calls[0][0]);
      expect(logMessage).toContain("mark-delivered");
      expect(logMessage).not.toContain("13800138011");
      expect(logMessage).not.toContain(sentCode);
      expect(logMessage).not.toContain("login2fa:u11:0:n1");

      // Row stays in sending/delivered=false until verify() recovers it
      expect(store.getChallenge("13800138011", "login_2fa")).toMatchObject({
        delivered: false,
        deliveryStatus: "sending",
        consumedAt: null,
        attempts: 0
      });

      // Wrong binding MUST be rejected without promoting deliveryStatus
      await expect(
        sms.verify("13800138011", "login_2fa", sentCode, "login2fa:u11:0:wrong-nonce")
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(store.getChallenge("13800138011", "login_2fa")).toMatchObject({
        delivered: false,
        deliveryStatus: "sending",
        consumedAt: null,
        attempts: 1
      });

      // Genuine code + binding recovers and atomically promotes to delivered + consumedAt
      await expect(
        sms.verify("13800138011", "login_2fa", sentCode, "login2fa:u11:0:n1")
      ).resolves.toBeUndefined();
      const recovered = store.getChallenge("13800138011", "login_2fa");
      expect(recovered).toMatchObject({
        delivered: true,
        deliveryStatus: "delivered",
        attempts: 2
      });
      expect(recovered?.consumedAt).toBeInstanceOf(Date);

      // Replay after crash-recovery verification MUST be rejected
      await expect(
        sms.verify("13800138011", "login_2fa", sentCode, "login2fa:u11:0:n1")
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it("handles user verifying before post-send mark-delivered runs without error or overwriting consumedAt", async () => {
      const store = createSmsTestStore();
      const rateLimit = new AuthRateLimitService(store.prisma as never);
      let consumedAtDuringVerify: Date | null = null;
      const gateway = {
        send: jest.fn(async (phone: string, code: string) => {
          // Simulate ultra-fast user verification arriving before send()'s post-send updateMany runs
          await sms.verify(phone, "login_2fa", code, "login2fa:fast:0:n1");
          consumedAtDuringVerify = store.getChallenge(phone, "login_2fa")?.consumedAt ?? null;
        })
      };
      const sms = new SmsVerificationService(store.prisma as never, rateLimit, gateway as never);

      await expect(
        sms.send("13800138012", "login_2fa", "118.112.1.5", "login2fa:fast:0:n1", true)
      ).resolves.toEqual({ ok: true, retryAfterSeconds: 60 });

      expect(store.getUpdateManyCalls()).toBe(1);
      const finalRow = store.getChallenge("13800138012", "login_2fa");
      expect(finalRow).toMatchObject({
        delivered: true,
        deliveryStatus: "delivered",
        attempts: 1
      });
      expect(finalRow?.consumedAt).toEqual(consumedAtDuringVerify);
    });
  });

  describe("security invariants: brute-force attempts, expiry, concurrency, cooldown, legacy rows", () => {
    it("enforces max 5 verify attempts on both sending (crash-recovery) and delivered rows without promoting on wrong codes", async () => {
      const store = createSmsTestStore();
      const rateLimit = new AuthRateLimitService(store.prisma as never);
      const gateway = { send: jest.fn(async () => undefined) };
      const sms = new SmsVerificationService(store.prisma as never, rateLimit, gateway as never);

      for (const status of ["sending", "delivered"] as const) {
        const phone = status === "sending" ? "13800138020" : "13800138021";
        const id = `ch-${status}-exhaust`;
        const realCode = "246810";
        const wrongCode = "111111";
        store.setChallenge({
          id,
          phone,
          purpose: "reset",
          binding: `user:${status}:0`,
          codeHash: signCodeHash(id, phone, "reset", realCode),
          attempts: 0,
          delivered: status === "delivered",
          deliveryStatus: status,
          consumedAt: null,
          createdAt: new Date(),
          expiresAt: new Date(Date.now() + 300_000)
        });

        for (let i = 1; i <= 5; i++) {
          await expect(
            sms.verify(phone, "reset", wrongCode, `user:${status}:0`)
          ).rejects.toBeInstanceOf(BadRequestException);
          expect(store.getChallenge(phone, "reset")).toMatchObject({
            attempts: i,
            delivered: status === "delivered",
            deliveryStatus: status,
            consumedAt: null
          });
        }

        // 6th attempt even with the exact real code MUST be rejected!
        await expect(
          sms.verify(phone, "reset", realCode, `user:${status}:0`)
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(store.getChallenge(phone, "reset")).toMatchObject({
          attempts: 5,
          delivered: status === "delivered",
          deliveryStatus: status,
          consumedAt: null
        });
      }
    });

    it("rejects expired challenges in both sending and delivered states without promoting or consuming", async () => {
      const store = createSmsTestStore();
      const rateLimit = new AuthRateLimitService(store.prisma as never);
      const gateway = { send: jest.fn(async () => undefined) };
      const sms = new SmsVerificationService(store.prisma as never, rateLimit, gateway as never);

      for (const status of ["sending", "delivered"] as const) {
        const phone = status === "sending" ? "13800138030" : "13800138031";
        const id = `ch-${status}-expired`;
        const realCode = "135790";
        store.setChallenge({
          id,
          phone,
          purpose: "change_phone",
          binding: `user:${status}:0`,
          codeHash: signCodeHash(id, phone, "change_phone", realCode),
          attempts: 0,
          delivered: status === "delivered",
          deliveryStatus: status,
          consumedAt: null,
          createdAt: new Date(Date.now() - 360_000),
          expiresAt: new Date(Date.now() - 1)
        });

        await expect(
          sms.verify(phone, "change_phone", realCode, `user:${status}:0`)
        ).rejects.toBeInstanceOf(BadRequestException);

        expect(store.getChallenge(phone, "change_phone")).toMatchObject({
          attempts: 0,
          delivered: status === "delivered",
          deliveryStatus: status,
          consumedAt: null
        });
      }
    });

    it("serializes concurrent verify() calls under FOR UPDATE so only one succeeds (including on sending recovery)", async () => {
      for (const status of ["sending", "delivered"] as const) {
        const store = createSmsTestStore({
          onBeforeVerifyUpdate: async () => {
            await new Promise((resolve) => setTimeout(resolve, 15));
          }
        });
        const rateLimit = new AuthRateLimitService(store.prisma as never);
        const gateway = { send: jest.fn(async () => undefined) };
        const sms = new SmsVerificationService(store.prisma as never, rateLimit, gateway as never);

        const phone = status === "sending" ? "13800138040" : "13800138041";
        const id = `ch-${status}-concurrent`;
        const realCode = "864209";
        store.setChallenge({
          id,
          phone,
          purpose: "login_2fa",
          binding: `login2fa:${status}:0:n1`,
          codeHash: signCodeHash(id, phone, "login_2fa", realCode),
          attempts: 0,
          delivered: status === "delivered",
          deliveryStatus: status,
          consumedAt: null,
          createdAt: new Date(),
          expiresAt: new Date(Date.now() + 300_000)
        });

        const results = await Promise.allSettled(
          Array.from({ length: 5 }, () =>
            sms.verify(phone, "login_2fa", realCode, `login2fa:${status}:0:n1`)
          )
        );
        const fulfilled = results.filter((r) => r.status === "fulfilled");
        const rejected = results.filter((r) => r.status === "rejected");

        expect(fulfilled).toHaveLength(1);
        expect(rejected).toHaveLength(4);
        for (const r of rejected) {
          expect(r.status === "rejected" && r.reason instanceof BadRequestException).toBe(true);
        }
        const finalRow = store.getChallenge(phone, "login_2fa");
        expect(finalRow).toMatchObject({
          attempts: 1,
          delivered: true,
          deliveryStatus: "delivered"
        });
        expect(finalRow?.consumedAt).toBeInstanceOf(Date);
      }
    });

    it("preserves 60s cooldown even after gateway failure or post-send DB failure", async () => {
      const store = createSmsTestStore();
      const rateLimit = new AuthRateLimitService(store.prisma as never);
      const gateway = {
        send: jest.fn().mockRejectedValueOnce(new ServiceUnavailableException("down"))
      };
      const sms = new SmsVerificationService(store.prisma as never, rateLimit, gateway as never);

      await expect(
        sms.send("13800138050", "login_2fa", "118.112.1.5", "login2fa:u50:0:n1", true)
      ).rejects.toBeInstanceOf(ServiceUnavailableException);

      // Immediate retry within 60s is still blocked by cooldown
      await expect(
        sms.send("13800138050", "login_2fa", "118.112.1.5", "login2fa:u50:0:n2", true)
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(gateway.send).toHaveBeenCalledTimes(1);
    });

    it("supports legacy rows omitting deliveryStatus and fails closed on corrupted deliveryStatus", async () => {
      const store = createSmsTestStore();
      const rateLimit = new AuthRateLimitService(store.prisma as never);
      const gateway = { send: jest.fn(async () => undefined) };
      const sms = new SmsVerificationService(store.prisma as never, rateLimit, gateway as never);

      // Legacy delivered=true row (no deliveryStatus field)
      store.setChallenge({
        id: "ch-legacy-ok",
        phone: "13800138060",
        purpose: "change_phone",
        binding: "user:u60:0",
        codeHash: signCodeHash("ch-legacy-ok", "13800138060", "change_phone", "123456"),
        attempts: 0,
        delivered: true,
        consumedAt: null,
        createdAt: new Date(),
        expiresAt: new Date(Date.now() + 300_000)
      });
      await expect(
        sms.verify("13800138060", "change_phone", "123456", "user:u60:0")
      ).resolves.toBeUndefined();

      // Legacy delivered=false row (no deliveryStatus field) -> rejected
      store.setChallenge({
        id: "ch-legacy-undelivered",
        phone: "13800138061",
        purpose: "change_phone",
        binding: "user:u61:0",
        codeHash: signCodeHash("ch-legacy-undelivered", "13800138061", "change_phone", "123456"),
        attempts: 0,
        delivered: false,
        consumedAt: null,
        createdAt: new Date(),
        expiresAt: new Date(Date.now() + 300_000)
      });
      await expect(
        sms.verify("13800138061", "change_phone", "123456", "user:u61:0")
      ).rejects.toBeInstanceOf(BadRequestException);

      // Corrupted deliveryStatus fails closed even if delivered=true
      store.setChallenge({
        id: "ch-corrupted",
        phone: "13800138062",
        purpose: "change_phone",
        binding: "user:u62:0",
        codeHash: signCodeHash("ch-corrupted", "13800138062", "change_phone", "123456"),
        attempts: 0,
        delivered: true,
        deliveryStatus: "bogus_state",
        consumedAt: null,
        createdAt: new Date(),
        expiresAt: new Date(Date.now() + 300_000)
      });
      await expect(
        sms.verify("13800138062", "change_phone", "123456", "user:u62:0")
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });
});
