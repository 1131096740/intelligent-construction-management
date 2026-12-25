import "reflect-metadata";
import { Test } from "@nestjs/testing";
import { Reflector } from "@nestjs/core";
import type { INestApplication } from "@nestjs/common";
import * as bcrypt from "bcryptjs";
import { Prisma } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import { AuthController } from "./auth.controller";
import { EmployeeOnboardingController } from "../organization/employee-onboarding.controller";
import { EmployeeOnboardingService } from "../organization/employee-onboarding.service";
import { AccountSecurityController } from "./account-security.controller";
import { AuthService } from "./auth.service";
import { AccountSecurityService } from "./account-security.service";
import { SmsVerificationService } from "./sms-verification.service";
import { AuthRateLimitService } from "./auth-rate-limit.service";
import { JwtTokenService } from "./jwt-token.service";
import { JwtAuthGuard } from "./guards/jwt-auth.guard";
import { PermissionGuard } from "./guards/permission.guard";
import { AuditService } from "../audit/audit.service";
import type { PrismaService } from "../database/prisma.service";
import { createApiValidationPipe } from "../validation/api-validation";

// Only persistence and the SMS network boundary are synthetic. Controllers,
// validation, account policies, crypto, tokens and guards are the real modules.
type Row = Record<string, unknown>;
type Filter = { where: Row };
type Mutation = Filter & { data: Row };
type Upsert = Filter & { create: Row; update: Row };
function memoryPersistence() {
  const users: Row[] = [], challenges: Row[] = [], refresh: Row[] = [], applications: Row[] = [], audits: Row[] = [];
  const rateLimits = new Map<string, { key: string; hits: number; expiresAt: Date }>();
  const securityMarkers = new Map<
    string,
    {
      key: string;
      markerType: string;
      userId: string | null;
      subjectId: string;
      expiresAt: Date;
      invalidatedAt: Date | null;
    }
  >();
  const pendingPhones = new Set<string>();
  let lockConflict = false;
  const roles = new Map<string, string[]>();
  const matches = (row: Row, where: Row = {}): boolean => Object.entries(where).every(([key, value]) => {
    if (key === "OR" && Array.isArray(value)) return value.some(condition => matches(row, condition));
    if (value && typeof value === "object" && !(value instanceof Date)) {
      const condition = value as Row;
      if (Array.isArray(condition.in)) return condition.in.includes(row[key]);
      if (Object.hasOwn(condition, "not")) return row[key] !== condition.not;
      if (condition.gt instanceof Date) return row[key] instanceof Date && row[key] > condition.gt;
      if (condition.gte instanceof Date) return row[key] instanceof Date && row[key] >= condition.gte;
      if (condition.lt instanceof Date) return row[key] instanceof Date && row[key] < condition.lt;
    }
    return row[key] === value;
  });
  const update = (row: Row, data: Row) => {
    for (const [key, value] of Object.entries(data)) {
      row[key] = value && typeof value === "object" && "increment" in value
        ? Number(row[key] ?? 0) + Number(value.increment) : value;
    }
    return { ...row };
  };
  const operations = {
    user: {
      findUnique: async ({ where }: Filter) => { const row = users.find(row => matches(row, where)); return row ? { ...row } : null; },
      findUniqueOrThrow: async ({ where }: Filter) => { const row = users.find(row => matches(row, where)); if (!row) throw { code: "P2025" }; return { ...row }; },
      update: async ({ where, data }: Mutation) => {
        const row = users.find(row => matches(row, where)); if (!row) throw { code: "P2025" };
        if (data.phone && users.some(other => other.id !== row.id && other.phone === data.phone)) throw { code: "P2002" };
        return update(row, data);
      },
      updateMany: async ({ where, data }: Mutation) => { const rows = users.filter(row => matches(row, where)); rows.forEach(row => update(row, data)); return { count: rows.length }; }
    },
    refreshToken: {
      create: async ({ data }: { data: Row }) => { const row = { id: randomUUID(), revokedAt: null, createdAt: new Date(), ...data }; refresh.push(row); return row; },
      updateMany: async ({ where, data }: Mutation) => { const rows = refresh.filter(row => matches(row, where)); rows.forEach(row => update(row, data)); return { count: rows.length }; },
      findUnique: async ({ where }: Filter) => { const row = refresh.find(row => matches(row, where)); return row ? { ...row, user: users.find(user => user.id === row.userId) } : null; },
      findFirst: async ({ where }: Filter) => { const row = refresh.find(row => matches(row, where)); return row ? { ...row } : null; },
      findMany: async ({ where }: Filter) => refresh.filter(row => matches(row, where)).map(row => ({ ...row })),
      update: async ({ where, data }: Mutation) => { const row = refresh.find(row => matches(row, where)); if (!row) throw { code: "P2025" }; return update(row, data); }
    },
    smsChallenge: {
      findFirst: async ({ where }: Filter) => challenges.filter(row => matches(row, where)).sort((a, b) => (b.createdAt as Date).getTime() - (a.createdAt as Date).getTime())[0] ?? null,
      findUnique: async ({ where }: Filter) => challenges.find(row => matches(row, where.phone_purpose as Row)) ?? null,
      upsert: async ({ where, create, update: data }: Upsert) => { const row = challenges.find(row => matches(row, where.phone_purpose as Row)); if (row) return update(row, data); challenges.push({ ...create }); return create; },
      update: async ({ where, data }: Mutation) => update(challenges.find(row => matches(row, where))!, data),
      updateMany: async ({ where, data }: Mutation) => { const rows = challenges.filter(row => matches(row, where)); rows.forEach(row => update(row, data)); return { count: rows.length }; }
    },
    authRateLimit: {
      findUnique: async ({ where }: { where: { key: string } }) => {
        const row = rateLimits.get(where.key);
        return row ? { ...row } : null;
      },
      findMany: async ({ where }: { where: { key?: { in?: string[] } } }) => {
        const allowed = new Set(where.key?.in ?? []);
        return [...rateLimits.values()].filter(row => allowed.has(row.key)).map(row => ({ ...row }));
      },
      deleteMany: async ({ where }: { where?: { key?: string; expiresAt?: { lt?: Date; gt?: Date } } } = {}) => {
        let count = 0;
        for (const [k, row] of rateLimits.entries()) {
          const keyOk = !where?.key || row.key === where.key;
          const ltOk = !where?.expiresAt?.lt || row.expiresAt < where.expiresAt.lt;
          const gtOk = !where?.expiresAt?.gt || row.expiresAt > where.expiresAt.gt;
          if (keyOk && ltOk && gtOk) {
            rateLimits.delete(k);
            count++;
          }
        }
        return { count };
      },
      upsert: async ({ where, create, update: updateData }: {
        where: { key: string };
        create: { key: string; hits: number; expiresAt: Date };
        update: { hits?: number | { increment: number }; expiresAt?: Date };
      }) => {
        const existing = rateLimits.get(where.key);
        if (existing) {
          const nextHits = typeof updateData.hits === "number"
            ? updateData.hits
            : typeof updateData.hits?.increment === "number"
              ? existing.hits + updateData.hits.increment
              : existing.hits;
          const next = { ...existing, hits: nextHits, ...(updateData.expiresAt ? { expiresAt: updateData.expiresAt } : {}) };
          rateLimits.set(where.key, next);
          return { ...next };
        }
        const created = { key: create.key, hits: create.hits, expiresAt: create.expiresAt };
        rateLimits.set(where.key, created);
        return { ...created };
      }
    },
    authSecurityMarker: {
      findUnique: async ({ where }: { where: { key: string } }) => {
        const row = securityMarkers.get(where.key);
        return row ? { ...row } : null;
      },
      findMany: async ({
        where
      }: {
        where?: { key?: { in?: string[] }; invalidatedAt?: null; expiresAt?: { gt?: Date } };
      }) => {
        const allowed = where?.key?.in ? new Set(where.key.in) : null;
        return [...securityMarkers.values()]
          .filter((row) => {
            const keyOk = !allowed || allowed.has(row.key);
            const activeOk = where?.invalidatedAt === null ? row.invalidatedAt === null : true;
            const gtOk = !where?.expiresAt?.gt || row.expiresAt > where.expiresAt.gt;
            return keyOk && activeOk && gtOk;
          })
          .map((row) => ({ ...row }));
      },
      upsert: async ({
        where,
        create,
        update: updateData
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
        const existing = securityMarkers.get(where.key);
        const next = existing
          ? {
              ...existing,
              ...(updateData.markerType !== undefined ? { markerType: updateData.markerType } : {}),
              ...(updateData.userId !== undefined ? { userId: updateData.userId } : {}),
              ...(updateData.subjectId !== undefined ? { subjectId: updateData.subjectId } : {}),
              ...(updateData.expiresAt !== undefined ? { expiresAt: updateData.expiresAt } : {}),
              ...(updateData.invalidatedAt !== undefined ? { invalidatedAt: updateData.invalidatedAt } : {})
            }
          : {
              key: create.key,
              markerType: create.markerType,
              userId: create.userId ?? null,
              subjectId: create.subjectId,
              expiresAt: create.expiresAt,
              invalidatedAt: create.invalidatedAt ?? null
            };
        securityMarkers.set(where.key, next);
        return { ...next };
      },
      updateMany: async ({
        where,
        data
      }: {
        where: { key?: string; invalidatedAt?: null; expiresAt?: { gt?: Date } };
        data: { invalidatedAt: Date | null };
      }) => {
        let count = 0;
        for (const [k, row] of securityMarkers.entries()) {
          const keyOk = !where.key || row.key === where.key;
          const activeOk = where.invalidatedAt === null ? row.invalidatedAt === null : true;
          const gtOk = !where.expiresAt?.gt || row.expiresAt > where.expiresAt.gt;
          if (keyOk && activeOk && gtOk) {
            securityMarkers.set(k, { ...row, invalidatedAt: data.invalidatedAt });
            count++;
          }
        }
        return { count };
      }
    },
    employeeRegistration: {
      findFirst: async ({ where }: Filter) => applications.find(row => matches(row, where)) ?? (pendingPhones.has(String(where.phone)) ? { id: "pending", userId: null } : null),
      findUnique: async ({ where }: Filter) => { const row = applications.find(row => matches(row, where)); return row ? { ...row } : null; },
      findUniqueOrThrow: async ({ where }: Filter) => { const row = applications.find(row => matches(row, where)); if (!row) throw { code: "P2025" }; return { ...row }; },
      update: async ({ where, data }: Mutation) => update(applications.find(row => matches(row, where))!, data),
      updateMany: async ({ where, data }: Mutation) => { const rows = applications.filter(row => matches(row, where)); rows.forEach(row => update(row, data)); return { count: rows.length }; }
    },
    personnelChange: { findFirst: async () => null, create: async ({ data }: { data: Row }) => data },
    userPosition: { findMany: async ({ where }: Filter) => (roles.get(String(where.userId)) ?? []).map(key => ({ positionId: key, projectId: null })).filter(() => (where.projectId as Row | undefined)?.not !== null) },
    position: { findMany: async ({ where }: { where: { id: { in: string[] } } }) => where.id.in.map(key => ({ id: key, key })) },
    projectMember: { findMany: async () => [] },
    auditLog: {
      create: async ({ data }: { data: Row }) => {
        const row = { id: randomUUID(), createdAt: new Date(), ...data };
        audits.push(row);
        return row;
      },
      findMany: async ({ where }: Filter = { where: {} }) => audits.filter(row => matches(row, where)).map(row => ({ ...row }))
    },
    $executeRaw: async () => {
      if (lockConflict) { lockConflict = false; throw new Prisma.PrismaClientKnownRequestError("synthetic serialization failure", { code: "P2010", clientVersion: "5.22.0", meta: { code: "40001" } }); }
      return 0;
    },
    $queryRaw: async () => []
  };
  const db = { ...operations, $transaction: async <T>(callback: (tx: typeof operations) => Promise<T>) => callback(operations) };
  return { db: db as unknown as PrismaService, audits, rateLimits, securityMarkers, clearRateLimits() { rateLimits.clear(); }, failNextPhoneLock() { lockConflict = true; }, reservePhone(phone: string) { pendingPhones.add(phone); },
    async addApplication(id: string, phone: string) {
      applications.push({ id, phone, name: "合成申请人", passwordHash: await bcrypt.hash("synthetic-current-password", 4),
        status: "pending", mustChangePassword: true, credentialVersion: 0, revision: 0, temporaryPasswordExpiresAt: null, createdAt: new Date() });
    },
    async add(id: string, phone: string, role: string, mustChangePassword = false, isActive = true, recoveryCode?: string) {
      users.push({ id, phone, name: "合成人员", isActive, passwordHash: await bcrypt.hash("synthetic-current-password", 4),
        sessionVersion: 0, mustChangePassword, temporaryPasswordExpiresAt: null,
        recoveryCodeHash: recoveryCode ? createHash("sha256").update(recoveryCode).digest("hex") : null }); roles.set(id, [role]);
    }
  };
}

describe("任务04公开账号安全接口（内存持久层、模拟短信，无PG）", () => {
  let app: INestApplication;
  let base: string;
  let state: ReturnType<typeof memoryPersistence>;
  let environment: NodeJS.ProcessEnv;
  let sms: SmsVerificationService;
  let sentCode: string;
  function enableSms() {
    process.env.SMS_ENABLED = "true";
    for (const key of ["SMS_SECRET_ID", "SMS_SECRET_KEY", "SMS_SDK_APP_ID", "SMS_SIGN_NAME", "SMS_TEMPLATE_ID", "SMS_CODE_SECRET"]) process.env[key] = randomUUID();
  }
  async function request(path: string, body?: object, token?: string, method = "POST", cookie?: string) {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(cookie ? { cookie } : {})
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(5_000)
    });
    return {
      status: response.status,
      body: await response.json(),
      setCookies: response.headers.getSetCookie ? response.headers.getSetCookie() : []
    };
  }
  async function login(phone = "13800000001", password = "synthetic-current-password") {
    return request("/auth/login", { phone, password });
  }
  beforeEach(async () => {
    environment = { ...process.env };
    process.env.JWT_ACCESS_SECRET = randomUUID(); process.env.JWT_REFRESH_SECRET = randomUUID();
    process.env.SMS_ENABLED = "false";
    state = memoryPersistence(); await state.add("employee", "13800000001", "employee"); await state.add("manager", "13800000002", "chairman");
    const tokens = new JwtTokenService();
    sms = new SmsVerificationService(state.db, new AuthRateLimitService(state.db), { send: async (_phone: string, code: string) => { sentCode = code; } } as never);
    const auth = new AuthService(state.db, tokens, new AuditService(), sms);
    const security = new AccountSecurityService(state.db, auth, new AuditService(), sms);
    const module = await Test.createTestingModule({ controllers: [AuthController, AccountSecurityController, EmployeeOnboardingController],
      providers: [{ provide: EmployeeOnboardingService, useValue: new EmployeeOnboardingService(state.db, auth, tokens, new AuditService(), sms) }, { provide: AuthService, useValue: auth }, { provide: AccountSecurityService, useValue: security }] }).compile();
    app = module.createNestApplication({ logger: false }); app.useGlobalPipes(createApiValidationPipe());
    const reflector = new Reflector(); app.useGlobalGuards(new JwtAuthGuard(reflector, tokens, state.db), new PermissionGuard(reflector, state.db));
    await app.listen(0, "127.0.0.1"); base = await app.getUrl();
  });
  afterEach(async () => { await app?.close(); process.env = environment; jest.useRealTimers(); });

  it("短信不可用时拒绝更换本人手机号，旧号仍可登录", async () => {
    const session = await login();
    const changed = await request("/auth/profile", { name: "合成人员", phone: "13900000001", currentPassword: "synthetic-current-password" }, session.body.tokens.accessToken, "PATCH");
    expect(changed.status).toBe(503);
    expect((await login()).status).toBe(201);
    expect((await login("13900000001")).status).toBe(401);
  });
  it("管理员重置生成24小时一次性高熵随机临时密码，不写入审计，旧会话失效且首次改密前不能业务", async () => {
    const previous = await login();
    const manager = await login("13800000002");
    const reset = await request("/account-security/users/employee/reset-password", {
      identityVerified: true, confirmationPassword: "synthetic-current-password"
    }, manager.body.tokens.accessToken);
    expect(reset.status).toBe(201);
    expect(reset.body).toEqual({
      ok: true,
      mustChangePassword: true,
      temporaryPassword: expect.stringMatching(/^[A-Za-z0-9_-]{16,20}$/u),
      temporaryPasswordExpiresAt: expect.any(String)
    });
    expect(JSON.stringify(state.audits)).not.toContain(reset.body.temporaryPassword);
    expect((await login()).status).toBe(401);
    expect((await request("/auth/refresh", { refreshToken: previous.body.tokens.refreshToken })).status).toBe(401);
    const initial = await login("13800000001", reset.body.temporaryPassword);
    expect(initial.status).toBe(201);
    expect(initial.body.user.mustChangePassword).toBe(true);
    const profile = { name: "合成人员", phone: "13800000001", currentPassword: reset.body.temporaryPassword };
    expect((await request("/auth/profile", profile, previous.body.tokens.accessToken, "PATCH")).status).toBe(401);
    expect((await request("/auth/profile", profile, initial.body.tokens.accessToken, "PATCH")).status).toBe(403);
  });

  it("管理员代办必须验证新号码，保持人员身份，旧号和原会话停用", async () => {
    enableSms();
    const employee = await login(); const manager = await login("13800000002"); const token = manager.body.tokens.accessToken;
    const sent = await request("/account-security/users/employee/phone-change-sms", { phone: "13900000001" }, token);
    expect(sent.status).toBe(201);
    const result = await request("/account-security/users/employee/change-phone", {
      phone: "13900000001", code: sentCode, confirmationPassword: "synthetic-current-password"
    }, token);
    expect(result.status).toBe(201);
    expect(result.body).toEqual({ ok: true });
    expect((await login()).status).toBe(401);
    const newSession = await login("13900000001");
    expect(newSession.status).toBe(201);
    expect(newSession.body.user.id).toBe(employee.body.user.id);
    expect((await request("/auth/profile", { name: "旧会话", phone: "13900000001", currentPassword: "synthetic-current-password" }, employee.body.tokens.accessToken, "PATCH")).status).toBe(401);
  });

  it("首次改密不能沿用初始密码；设置本人密码后才能办理业务", async () => {
    await state.add("first-login", "13800000003", "employee", true);
    const session = await login("13800000003");
    const first = { name: "合成人员", oldPassword: "synthetic-current-password", newPassword: "synthetic-current-password" };
    const token = session.body.tokens.accessToken;
    expect((await request("/auth/change-password", first, token)).status).toBe(400);
    const changed = await request("/auth/change-password", { ...first, newPassword: "synthetic-personal-password" }, token);
    expect(changed.status).toBe(201);
    expect(changed.body.user.mustChangePassword).toBe(false);
    expect(changed.body.user.id).toBe(session.body.user.id);
    expect((await request("/auth/profile", { name: "本人确认", phone: "13800000003", currentPassword: "synthetic-personal-password" }, changed.body.tokens.accessToken, "PATCH")).status).toBe(200);
  });

  it("本人验证新号后身份不变，旧号码不可再登录，新号码可用于忘密", async () => {
    enableSms();
    jest.useFakeTimers({ doNotFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "setImmediate", "clearImmediate", "nextTick", "queueMicrotask", "performance", "hrtime"] }); const session = await login(); const token = session.body.tokens.accessToken;
    expect((await request("/account-security/phone-change-sms", { phone: "13900000001" }, token)).status).toBe(201);
    const changed = await request("/auth/profile", { name: "本人确认", phone: "13900000001", currentPassword: "synthetic-current-password", code: sentCode }, token, "PATCH");
    expect(changed.status).toBe(200);
    expect(changed.body.user.id).toBe(session.body.user.id);
    expect((await login()).status).toBe(401);
    expect((await login("13900000001")).status).toBe(201);
    jest.setSystemTime(Date.now() + 60_001);
    const reset = await request("/account-security/sms", { phone: "13900000001", purpose: "reset" });
    expect(reset.status).toBe(201);
  });

  it("忘密验证码只使用一次；新密码生效且旧密码和会话失效", async () => {
    enableSms(); const session = await login();
    expect((await request("/account-security/sms", { phone: "13800000001", purpose: "reset" })).status).toBe(201);
    const input = { phone: "13800000001", code: sentCode, newPassword: "synthetic-reset-password" };
    expect((await request("/account-security/reset-with-sms", input)).status).toBe(201);
    expect((await request("/account-security/reset-with-sms", { ...input, newPassword: "synthetic-replay-password" })).status).toBe(400);
    expect((await login()).status).toBe(401);
    expect((await request("/auth/refresh", { refreshToken: session.body.tokens.refreshToken })).status).toBe(401);
    expect((await login("13800000001", "synthetic-reset-password")).status).toBe(201);
    expect((await request("/auth/profile", { name: "失效会话", phone: "13800000001", currentPassword: "synthetic-reset-password" }, session.body.tokens.accessToken, "PATCH")).status).toBe(401);
  });

  it("超过五分钟的验证码不能找回密码", async () => {
    enableSms();
    jest.useFakeTimers({ doNotFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "setImmediate", "clearImmediate", "nextTick", "queueMicrotask", "performance", "hrtime"] });
    await request("/account-security/sms", { phone: "13800000001", purpose: "reset" });
    const code = sentCode; jest.setSystemTime(Date.now() + 300_001);
    expect((await request("/account-security/reset-with-sms", { phone: "13800000001", code, newPassword: "synthetic-reset-password" })).status).toBe(400);
    expect((await login()).status).toBe(201);
  });

  it("连续五次输错后即使输入正确验证码也被拒绝", async () => {
    enableSms(); await request("/account-security/sms", { phone: "13800000001", purpose: "reset" });
    const correct = sentCode; const wrong = correct === "000000" ? "111111" : "000000";
    for (let attempt = 0; attempt < 5; attempt++) expect((await request("/account-security/reset-with-sms", { phone: "13800000001", code: wrong, newPassword: "synthetic-reset-password" })).status).toBe(400);
    expect((await request("/account-security/reset-with-sms", { phone: "13800000001", code: correct, newPassword: "synthetic-reset-password" })).status).toBe(400);
    expect((await login()).status).toBe(201);
  });

  it("已有号码和普通员工的管理员代办请求不能变更他人账号", async () => {
    enableSms(); const session = await login(); const token = session.body.tokens.accessToken;
    expect((await request("/account-security/users/manager/phone-change-sms", { phone: "13900000001" }, token)).status).toBe(403);
    expect((await request("/account-security/users/manager/change-phone", { phone: "13900000001", code: "000000", confirmationPassword: "synthetic-current-password" }, token)).status).toBe(403);
    expect((await request("/auth/profile", { name: "合成人员", phone: "13800000002", currentPassword: "synthetic-current-password", code: "000000" }, token, "PATCH")).status).toBe(400);
    expect((await login()).body.user.id).toBe(session.body.user.id);
  });

  it("停用账号不能登录、忘密或由管理员修改号码及重置", async () => {
    enableSms(); await state.add("disabled", "13800000004", "employee", false, false);
    expect((await login("13800000004")).status).toBe(401);
    await request("/account-security/sms", { phone: "13800000004", purpose: "reset" });
    expect((await request("/account-security/reset-with-sms", { phone: "13800000004", code: "000000", newPassword: "synthetic-reset-password" })).status).toBe(400);
    const manager = await login("13800000002"); const token = manager.body.tokens.accessToken;
    expect((await request("/account-security/users/disabled/phone-change-sms", { phone: "13900000004" }, token)).status).toBe(400);
    expect((await request("/account-security/users/disabled/reset-password", { identityVerified: true, confirmationPassword: "synthetic-current-password" }, token)).status).toBe(400);
  });

  it("新号码被并发占用时拒绝改号，原账号仍能登录", async () => {
    enableSms(); const session = await login(); const token = session.body.tokens.accessToken;
    await request("/account-security/phone-change-sms", { phone: "13900000001" }, token);
    const code = sentCode; await state.add("concurrent", "13900000001", "employee");
    expect((await request("/auth/profile", { name: "合成人员", phone: "13900000001", currentPassword: "synthetic-current-password", code }, token, "PATCH")).status).toBe(409);
    expect((await login()).body.user.id).toBe(session.body.user.id);
  });

  it("管理员代办验证码不能由另一管理员使用，综合主管不能代办财务账号", async () => {
    enableSms(); await state.add("other-manager", "13800000005", "chairman"); await state.add("director", "13800000006", "comprehensive_director");
    await state.add("finance", "13800000007", "finance_staff");
    const manager = await login("13800000002"); const other = await login("13800000005");
    await request("/account-security/users/employee/phone-change-sms", { phone: "13900000001" }, manager.body.tokens.accessToken);
    expect((await request("/account-security/users/employee/change-phone", { phone: "13900000001", code: sentCode, confirmationPassword: "synthetic-current-password" }, other.body.tokens.accessToken)).status).toBe(400);
    expect((await login()).status).toBe(201);
    const director = await login("13800000006");
    expect((await request("/account-security/users/finance/phone-change-sms", { phone: "13900000007" }, director.body.tokens.accessToken)).status).toBe(403);
  });

  it("未批准入职申请的号码保持占用，短信关闭也不能绕过既有号码冲突", async () => {
    state.reservePhone("13900000001"); const session = await login();
    const result = await request("/auth/profile", { name: "合成人员", phone: "13900000001", currentPassword: "synthetic-current-password" }, session.body.tokens.accessToken, "PATCH");
    expect(result.status).toBe(409);
    expect((await login()).status).toBe(201);
  });

  it("待审核申请重置后的首次改密也不能沿用原密码，改密不自动开通业务", async () => {
    await state.addApplication("application", "13800000008");
    const manager = await login("13800000002");
    const reset = await request("/account-security/applications/application/reset-password", { identityVerified: true, confirmationPassword: "synthetic-current-password" }, manager.body.tokens.accessToken);
    expect(reset.status).toBe(201);
    expect(reset.body).toEqual({
      ok: true,
      mustChangePassword: true,
      temporaryPassword: expect.stringMatching(/^[A-Za-z0-9_-]{16,20}$/u),
      temporaryPasswordExpiresAt: expect.any(String)
    });
    expect(JSON.stringify(state.audits)).not.toContain(reset.body.temporaryPassword);
    const session = await request("/employee-onboarding/login", { phone: "13800000008", password: reset.body.temporaryPassword });
    expect(session.status).toBe(201);
    expect((await request("/employee-onboarding/mine/password", { newPassword: reset.body.temporaryPassword }, session.body.applicationToken)).status).toBe(400);
    const changed = await request("/employee-onboarding/mine/password", { newPassword: "synthetic-applicant-password" }, session.body.applicationToken);
    expect(changed.status).toBe(201);
    expect(changed.body.application).toMatchObject({ id: "application", status: "pending", mustChangePassword: false });
    expect((await request("/auth/profile", { name: "未开通申请", phone: "13800000008", currentPassword: "synthetic-applicant-password" }, changed.body.applicationToken, "PATCH")).status).toBe(401);
  });

  it("无需静态 INITIAL_USER_TEMPORARY_PASSWORD 即可重置，每次生成不重复的随机临时密码", async () => {
    delete process.env.INITIAL_USER_TEMPORARY_PASSWORD;
    const manager = await login("13800000002");
    const first = await request("/account-security/users/employee/reset-password", { identityVerified: true, confirmationPassword: "synthetic-current-password" }, manager.body.tokens.accessToken);
    const second = await request("/account-security/users/employee/reset-password", { identityVerified: true, confirmationPassword: "synthetic-current-password" }, manager.body.tokens.accessToken);
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(first.body.temporaryPassword).not.toBe(second.body.temporaryPassword);
    expect((await login("13800000001", first.body.temporaryPassword)).status).toBe(401);
    expect((await login("13800000001", second.body.temporaryPassword)).status).toBe(201);
  });

  it("管理员改号遇到号码锁序列化冲突时返回中文可重试冲突且原号保留", async () => {
    enableSms(); const manager = await login("13800000002");
    await request("/account-security/users/employee/phone-change-sms", { phone: "13900000001" }, manager.body.tokens.accessToken);
    const code = sentCode; state.failNextPhoneLock();
    const result = await request("/account-security/users/employee/change-phone", { phone: "13900000001", code, confirmationPassword: "synthetic-current-password" }, manager.body.tokens.accessToken);
    expect(result.status).toBe(409);
    expect(result.body.message).toBe("账号或申请状态已变化，请刷新后重新操作");
    expect((await login()).status).toBe(201);
  });

  it("管理员重置的初始凭据保留24小时有效期，到期不能再登录", async () => {
    const manager = await login("13800000002");
    const reset = await request("/account-security/users/employee/reset-password", { identityVerified: true, confirmationPassword: "synthetic-current-password" }, manager.body.tokens.accessToken);
    expect(reset.status).toBe(201);
    expect((await login("13800000001", reset.body.temporaryPassword)).status).toBe(201);
    jest.useFakeTimers({ doNotFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "setImmediate", "clearImmediate", "nextTick", "queueMicrotask", "performance", "hrtime"] });
    jest.setSystemTime(Date.now() + 86_400_001);
    expect((await login("13800000001", reset.body.temporaryPassword)).status).toBe(401);
  });

  it("被强制改密的正式账号不能经短信忘密沿用原初始密码解除限制", async () => {
    const manager = await login("13800000002");
    const reset = await request("/account-security/users/employee/reset-password", { identityVerified: true, confirmationPassword: "synthetic-current-password" }, manager.body.tokens.accessToken);
    const tempPassword = reset.body.temporaryPassword;
    enableSms(); await request("/account-security/sms", { phone: "13800000001", purpose: "reset" });
    const code = sentCode;
    const result = await request("/account-security/reset-with-sms", { phone: "13800000001", code, newPassword: tempPassword });
    expect(result.status).toBe(400);
    const initial = await login("13800000001", tempPassword);
    expect(initial.body.user.mustChangePassword).toBe(true);
    expect((await request("/auth/profile", { name: "仍受限", phone: "13800000001", currentPassword: tempPassword }, initial.body.tokens.accessToken, "PATCH")).status).toBe(403);
    expect((await request("/account-security/reset-with-sms", { phone: "13800000001", code, newPassword: "synthetic-personal-password" })).status).toBe(400);
    jest.useFakeTimers({ doNotFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "setImmediate", "clearImmediate", "nextTick", "queueMicrotask", "performance", "hrtime"] });
    jest.setSystemTime(Date.now() + 60_001);
    await request("/account-security/sms", { phone: "13800000001", purpose: "reset" });
    expect((await request("/account-security/reset-with-sms", { phone: "13800000001", code: sentCode, newPassword: "synthetic-personal-password" })).status).toBe(201);
    expect((await login("13800000001", "synthetic-personal-password")).body.user.mustChangePassword).toBe(false);
  });

  it("被强制改密的待审核申请不能经短信忘密沿用原初始密码解除限制", async () => {
    await state.addApplication("application", "13800000008");
    const manager = await login("13800000002");
    const reset = await request("/account-security/applications/application/reset-password", { identityVerified: true, confirmationPassword: "synthetic-current-password" }, manager.body.tokens.accessToken);
    const tempPassword = reset.body.temporaryPassword;
    enableSms(); await request("/account-security/sms", { phone: "13800000008", purpose: "reset" });
    const code = sentCode;
    const result = await request("/account-security/reset-with-sms", { phone: "13800000008", code, newPassword: tempPassword });
    expect(result.status).toBe(400);
    const initial = await request("/employee-onboarding/login", { phone: "13800000008", password: tempPassword });
    expect(initial.body.application).toMatchObject({ mustChangePassword: true, status: "pending" });
    expect((await request("/account-security/reset-with-sms", { phone: "13800000008", code, newPassword: "synthetic-applicant-password" })).status).toBe(400);
    jest.useFakeTimers({ doNotFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "setImmediate", "clearImmediate", "nextTick", "queueMicrotask", "performance", "hrtime"] });
    jest.setSystemTime(Date.now() + 60_001);
    await request("/account-security/sms", { phone: "13800000008", purpose: "reset" });
    expect((await request("/account-security/reset-with-sms", { phone: "13800000008", code: sentCode, newPassword: "synthetic-applicant-password" })).status).toBe(201);
    expect((await request("/employee-onboarding/login", { phone: "13800000008", password: "synthetic-applicant-password" })).body.application).toMatchObject({ mustChangePassword: false, status: "pending" });
  });

  it("董事长恢复码不能把强改账号重设为原密码；设置不同密码后才解除限制", async () => {
    const recoveryCode = "synthetic-recovery-code-".repeat(3);
    await state.add("forced-chairman", "13800000009", "chairman", true, true, recoveryCode);
    const input = { phone: "13800000009", recoveryCode, newPassword: "synthetic-current-password" };
    expect((await request("/account-security/recover", input)).status).toBe(400);
    const unchanged = await login("13800000009");
    expect(unchanged.body.user.mustChangePassword).toBe(true);
    const recovered = await request("/account-security/recover", { ...input, newPassword: "synthetic-personal-password" });
    expect(recovered.status).toBe(201);
    expect(recovered.body).toEqual({ ok: true, emergencyEscapeToken: expect.any(String) });
    expect((await login("13800000009", "synthetic-personal-password")).body.user.mustChangePassword).toBe(false);
    expect((await request("/account-security/recover", { ...input, newPassword: "synthetic-replay-password" })).status).toBe(401);
  });

  it("AUTH_TOP_ROLE_2FA_ENABLED=true 且 SMS_ENABLED=false 时，董事长凭恢复码重置后可通过逃生口单次免短信登录且不可重放", async () => {
    process.env.AUTH_TOP_ROLE_2FA_ENABLED = "true";
    process.env.SMS_ENABLED = "false";
    const recoveryCode = "chairman-escape-recovery-".repeat(2);
    await state.add("escape-chairman", "13800000019", "chairman", false, true, recoveryCode);

    // Without escape token, chairman login fails 503 because SMS_ENABLED=false
    expect((await login("13800000019")).status).toBe(503);

    const recovered = await request("/account-security/recover", {
      phone: "13800000019",
      recoveryCode,
      newPassword: "Recovered-Chairman-2026"
    });
    expect(recovered.status).toBe(201);
    expect(recovered.body.ok).toBe(true);
    expect(recovered.body.emergencyEscapeToken).toEqual(expect.any(String));
    const escapeCookie = recovered.setCookies.find((c) => c.startsWith("jg_2fa_escape="));
    expect(escapeCookie).toContain("HttpOnly");
    expect(escapeCookie).toContain("SameSite=Lax");
    expect(escapeCookie).toContain("Path=/api/auth");
    expect(escapeCookie).toContain("Max-Age=300");

    // Login using jg_2fa_escape cookie succeeds even with SMS_ENABLED=false
    const cookieValue = escapeCookie!.split(";")[0];
    const escapedLogin = await request(
      "/auth/login",
      { phone: "13800000019", password: "Recovered-Chairman-2026" },
      undefined,
      "POST",
      cookieValue
    );
    expect(escapedLogin.status).toBe(201);
    expect(escapedLogin.body.tokens.accessToken).toEqual(expect.any(String));
    expect(
      escapedLogin.setCookies.some((c) => c.startsWith("jg_2fa_escape=") && c.includes("Max-Age=0"))
    ).toBe(true);
    expect(
      escapedLogin.setCookies.some((c) => c.startsWith("jg_trusted_device="))
    ).toBe(false);

    // Replay of the same emergencyEscapeToken (body or cookie) MUST fail with 401
    expect(
      (
        await request("/auth/login", {
          phone: "13800000019",
          password: "Recovered-Chairman-2026",
          emergencyEscapeToken: recovered.body.emergencyEscapeToken
        })
      ).status
    ).toBe(401);
    expect(
      (
        await request(
          "/auth/login",
          { phone: "13800000019", password: "Recovered-Chairman-2026" },
          undefined,
          "POST",
          cookieValue
        )
      ).status
    ).toBe(401);
  });

  it("phone-change-sms 与 users/:id/phone-change-sms 按用户严格频控（1/分钟）", async () => {
    enableSms();
    const session = await login();
    const manager = await login("13800000002");

    expect(
      (await request("/account-security/phone-change-sms", { phone: "13900000011" }, session.body.tokens.accessToken)).status
    ).toBe(201);
    expect(
      (await request("/account-security/phone-change-sms", { phone: "13900000012" }, session.body.tokens.accessToken)).status
    ).toBe(429);

    expect(
      (await request("/account-security/users/employee/phone-change-sms", { phone: "13900000013" }, manager.body.tokens.accessToken)).status
    ).toBe(201);
    expect(
      (await request("/account-security/users/employee/phone-change-sms", { phone: "13900000014" }, manager.body.tokens.accessToken)).status
    ).toBe(429);
  });

  it("JwtAuthGuard 实时核验会话：登出/踢下线 0 秒失效，refresh 轮转享 20 秒宽限且超时拒绝", async () => {
    const s1 = await login();
    const s2 = await login();
    expect((await request("/auth/sessions", undefined, s1.body.tokens.accessToken, "GET")).status).toBe(200);

    // Logout immediately invalidates access token at 0s
    expect((await request("/auth/logout", { refreshToken: s1.body.tokens.refreshToken })).status).toBe(201);
    expect((await request("/auth/sessions", undefined, s1.body.tokens.accessToken, "GET")).status).toBe(401);

    // Wiping AuthRateLimit completely MUST leave revoked session 100% rejected
    state.clearRateLimits();
    expect((await request("/auth/sessions", undefined, s1.body.tokens.accessToken, "GET")).status).toBe(401);

    // Refresh allows old access token within 20s grace window, then rejects after 20s
    jest.useFakeTimers({ doNotFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "setImmediate", "clearImmediate", "nextTick", "queueMicrotask", "performance", "hrtime"] });
    const refreshed = await request("/auth/refresh", { refreshToken: s2.body.tokens.refreshToken });
    expect(refreshed.status).toBe(201);
    state.clearRateLimits();
    expect((await request("/auth/sessions", undefined, s2.body.tokens.accessToken, "GET")).status).toBe(200);
    expect((await request("/auth/sessions", undefined, refreshed.body.tokens.accessToken, "GET")).status).toBe(200);

    jest.setSystemTime(Date.now() + 21_000);
    expect((await request("/auth/sessions", undefined, s2.body.tokens.accessToken, "GET")).status).toBe(401);
    expect((await request("/auth/sessions", undefined, refreshed.body.tokens.accessToken, "GET")).status).toBe(200);
  });

  it("清空 AuthRateLimit 表后，已吊销会话与已消费董事长应急逃生凭证依然 100% 拒绝", async () => {
    process.env.AUTH_TOP_ROLE_2FA_ENABLED = "true";
    process.env.SMS_ENABLED = "false";
    const recoveryCode = "chairman-clear-rl-recovery-".repeat(2);
    await state.add("clear-rl-chairman", "13800000029", "chairman", false, true, recoveryCode);

    const recovered = await request("/account-security/recover", {
      phone: "13800000029",
      recoveryCode,
      newPassword: "Recovered-Chairman-RL-2026"
    });
    expect(recovered.status).toBe(201);

    // Clear AuthRateLimit BEFORE consuming recovery escape: token must still work because it lives in AuthSecurityMarker
    state.clearRateLimits();
    const escapedLogin = await request("/auth/login", {
      phone: "13800000029",
      password: "Recovered-Chairman-RL-2026",
      emergencyEscapeToken: recovered.body.emergencyEscapeToken
    });
    expect(escapedLogin.status).toBe(201);

    // Clear AuthRateLimit AFTER consuming recovery escape: replay must remain 401
    state.clearRateLimits();
    expect(
      (
        await request("/auth/login", {
          phone: "13800000029",
          password: "Recovered-Chairman-RL-2026",
          emergencyEscapeToken: recovered.body.emergencyEscapeToken
        })
      ).status
    ).toBe(401);

    // Logout and clear AuthRateLimit: revoked session stays 401
    expect(
      (await request("/auth/logout", { refreshToken: escapedLogin.body.tokens.refreshToken })).status
    ).toBe(201);
    state.clearRateLimits();
    expect(
      (await request("/auth/sessions", undefined, escapedLogin.body.tokens.accessToken, "GET")).status
    ).toBe(401);
  });

  it("changeUserPhone 与 createRecoveryCode 权限前置拦截在密码校验之前生效，越权请求零 bcrypt", async () => {
    await state.add("comp-dir", "13800000010", "comprehensive_director");
    const directorLogin = await login("13800000010");
    const authService = app.get(AuthService);
    const securityService = app.get(AccountSecurityService);
    const prepareSpy = jest.spyOn(authService, "preparePasswordConfirmation");
    const confirmSpy = jest.spyOn(authService, "confirmPassword");

    // 综合部主管越权修改董事长手机号：命中 managedPhoneTarget 前置拦截 403，不触发 bcrypt
    const deniedPhoneChange = await request(
      "/account-security/users/manager/change-phone",
      { phone: "13900000099", code: "123456", confirmationPassword: "wrong-password" },
      directorLogin.body.tokens.accessToken
    );
    expect(deniedPhoneChange.status).toBe(403);

    // 直接调用服务方法：普通员工改他人手机、非董事长生成恢复码均先被 403 拦截，不触发 bcrypt
    await expect(
      securityService.changeUserPhone("manager", "employee", {
        phone: "13900000099",
        code: "123456",
        confirmationPassword: "wrong-password"
      })
    ).rejects.toMatchObject({ status: 403 });
    await expect(securityService.createRecoveryCode("comp-dir", "wrong-password")).rejects.toMatchObject({
      status: 403
    });

    expect(prepareSpy).not.toHaveBeenCalled();
    expect(confirmSpy).not.toHaveBeenCalled();
  });

});
