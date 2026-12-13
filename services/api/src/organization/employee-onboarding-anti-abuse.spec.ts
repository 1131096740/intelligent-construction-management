import { ServiceUnavailableException } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import type { IndependentRejectionNotificationService } from "../approval/independent-rejection-notification.service";
import { AuthRateLimitService } from "../auth/auth-rate-limit.service";
import { SmsVerificationService } from "../auth/sms-verification.service";
import { EmployeeOnboardingController } from "./employee-onboarding.controller";
import { EmployeeOnboardingService } from "./employee-onboarding.service";

interface RateLimitRow {
  key: string;
  hits: number;
  expiresAt: Date;
}

interface ApplicationRow {
  id: string;
  name: string;
  phone: string;
  passwordHash: string;
  status: string;
  revision: number;
  reason: string;
  createdAt: Date;
  phoneVerifiedAt: Date | null;
  mustChangePassword: boolean;
  credentialVersion: number;
}

function createOnboardingHarness(options: { initialPendingCount?: number; smsEnabled?: boolean } = {}) {
  let rateLimits = new Map<string, RateLimitRow>();
  let applications: ApplicationRow[] = [];
  for (let i = 0; i < (options.initialPendingCount ?? 0); i++) {
    applications.push({
      id: `seed-${i}`,
      name: `已存申请-${i}`,
      phone: `1350000${String(i).padStart(4, "0")}`,
      passwordHash: "hash",
      status: "pending",
      revision: 1,
      reason: "",
      createdAt: new Date(),
      phoneVerifiedAt: null,
      mustChangePassword: false,
      credentialVersion: 0
    });
  }

  const buildOps = (rlMap: Map<string, RateLimitRow>, apps: ApplicationRow[]) => ({
    $executeRaw: jest.fn(async () => 0),
    $queryRaw: jest.fn(async () => []),
    user: {
      findUnique: jest.fn(async () => null),
      findMany: jest.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
        where.id.in.map((id) => ({ id }))
      )
    },
    position: {
      findUnique: jest.fn(async ({ where }: { where: { key: string } }) => ({
        id: `pos-${where.key}`,
        key: where.key
      }))
    },
    userPosition: {
      findMany: jest.fn(async () => [{ userId: "comp-dir-1" }])
    },
    authRateLimit: {
      deleteMany: jest.fn(async () => ({ count: 0 })),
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
    employeeRegistration: {
      findFirst: jest.fn(
        async ({ where }: { where: { phone?: string; status?: { not?: string } } }) =>
          apps.find(
            (row) =>
              (where.phone === undefined || row.phone === where.phone) &&
              (where.status?.not === undefined || row.status !== where.status.not)
          ) ?? null
      ),
      findUniqueOrThrow: jest.fn(async ({ where }: { where: { id: string } }) => {
        const row = apps.find((item) => item.id === where.id);
        if (!row) throw new Error("Not found");
        return { ...row };
      }),
      count: jest.fn(async ({ where }: { where: { status: { in: string[] } } }) =>
        apps.filter((row) => where.status.in.includes(row.status)).length
      ),
      create: jest.fn(
        async ({
          data
        }: {
          data: { name: string; phone: string; passwordHash: string; phoneVerifiedAt?: Date };
        }) => {
          const created: ApplicationRow = {
            id: randomUUID(),
            name: data.name,
            phone: data.phone,
            passwordHash: data.passwordHash,
            status: "pending",
            revision: 1,
            reason: "",
            createdAt: new Date(),
            phoneVerifiedAt: data.phoneVerifiedAt ?? null,
            mustChangePassword: false,
            credentialVersion: 0
          };
          apps.push(created);
          return { ...created };
        }
      ),
      updateMany: jest.fn(
        async ({
          where,
          data
        }: {
          where: { id: string; status: string };
          data: { name: string; status: string; revision: { increment: number } };
        }) => {
          const row = apps.find((item) => item.id === where.id && item.status === where.status);
          if (!row) return { count: 0 };
          row.name = data.name;
          row.status = data.status;
          row.revision += data.revision.increment;
          return { count: 1 };
        }
      )
    }
  });

  const prisma = {
    $transaction: jest.fn(async <T>(callback: (tx: ReturnType<typeof buildOps>) => Promise<T>) => {
      const rlSnap = new Map<string, RateLimitRow>(
        [...rateLimits.entries()].map(([k, v]) => [k, { ...v }])
      );
      const appsSnap = applications.map((item) => ({ ...item }));
      const result = await callback(buildOps(rlSnap, appsSnap));
      rateLimits = rlSnap;
      applications = appsSnap;
      return result;
    })
  };

  const rateLimit = new AuthRateLimitService(prisma as never);
  const sms = new SmsVerificationService(
    prisma as never,
    rateLimit,
    { send: jest.fn(async () => undefined) } as never
  );
  jest.spyOn(sms, "enabled").mockReturnValue(Boolean(options.smsEnabled));
  jest.spyOn(sms, "verify").mockResolvedValue(undefined);

  const queueDuty = jest.fn(async () => true);
  const afterCommit = jest.fn(async () => undefined);
  const independentNotices = {
    queueDuty,
    afterCommit
  } as unknown as IndependentRejectionNotificationService;

  const service = new EmployeeOnboardingService(
    prisma as never,
    { hashPassword: jest.fn(async () => "bcrypt-hash") } as never,
    {
      signApplicationToken: jest.fn(() => "app-tok"),
      verifyApplicationToken: jest.fn(() => ({ sub: applications[0]?.id ?? "missing", ver: 0 }))
    } as never,
    { record: jest.fn(async () => undefined) } as never,
    sms,
    independentNotices
  );

  return { service, queueDuty, afterCommit, applications: () => applications };
}

describe("[P1-20] EmployeeOnboardingService anti-abuse when SMS_ENABLED=false", () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it("rate-limits unauthenticated registrations per IP (15/hour) and globally (50/day) when SMS_ENABLED=false", async () => {
    const { service } = createOnboardingHarness({ smsEnabled: false });

    // Single IP can submit at most 15 unverified registrations per hour
    for (let i = 0; i < 15; i++) {
      await expect(
        service.register(
          { name: `员工${i}`, phone: `1381000${String(i).padStart(4, "0")}`, password: "Password123!" },
          "203.0.113.10"
        )
      ).resolves.toMatchObject({ applicationToken: "app-tok" });
    }
    await expect(
      service.register(
        { name: "超限员工", phone: "13810009999", password: "Password123!" },
        "203.0.113.10"
      )
    ).rejects.toMatchObject({ status: 429 });

    // Distributed IPs still capped globally at 50/day when SMS_ENABLED=false (15 already used + 35 more = 50)
    for (let i = 15; i < 50; i++) {
      await expect(
        service.register(
          { name: `分布式${i}`, phone: `1382000${String(i).padStart(4, "0")}`, password: "Password123!" },
          `198.51.100.${i}`
        )
      ).resolves.toMatchObject({ applicationToken: "app-tok" });
    }
    await expect(
      service.register(
        { name: "第51个", phone: "13820009999", password: "Password123!" },
        "198.51.100.250"
      )
    ).rejects.toMatchObject({ status: 429 });
  });

  it("suppresses comprehensive_director duty SMS via 5-min cooldown and 10/day cap while still recording valid applications", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-12-13T08:00:00.000Z"));
    const { service, queueDuty, afterCommit, applications } = createOnboardingHarness({ smsEnabled: false });

    // 1st registration in 5-minute window: queues duty SMS
    await service.register(
      { name: "员工A", phone: "13910000001", password: "Password123!" },
      "203.0.113.1"
    );
    expect(queueDuty).toHaveBeenCalledTimes(1);
    expect(afterCommit).toHaveBeenCalledTimes(1);

    // 2nd registration 10 seconds later from different IP: application saved, director SMS suppressed!
    jest.setSystemTime(new Date("2026-12-13T08:00:10.000Z"));
    await service.register(
      { name: "员工B", phone: "13910000002", password: "Password123!" },
      "203.0.113.2"
    );
    expect(applications()).toHaveLength(2);
    expect(queueDuty).toHaveBeenCalledTimes(1);
    expect(afterCommit).toHaveBeenCalledTimes(1);

    // Advance 5 minutes per request for 12 windows -> total director SMS capped at 10/day!
    for (let i = 0; i < 12; i++) {
      jest.setSystemTime(new Date(Date.now() + 301_000));
      await service.register(
        { name: `员工W${i}`, phone: `1393000${String(i).padStart(4, "0")}`, password: "Password123!" },
        `203.0.113.${i + 10}`
      );
    }
    expect(applications()).toHaveLength(14);
    expect(queueDuty).toHaveBeenCalledTimes(10);
    expect(afterCommit).toHaveBeenCalledTimes(10);
  });

  it("blocks new unverified registrations when pending queue reaches 100 to prevent clogging the 200-item review list", async () => {
    const { service, queueDuty } = createOnboardingHarness({
      initialPendingCount: 100,
      smsEnabled: false
    });

    await expect(
      service.register(
        { name: "第101个", phone: "13999990001", password: "Password123!" },
        "203.0.113.50"
      )
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(queueDuty).not.toHaveBeenCalled();
  });

  it("EmployeeOnboardingController.register forwards resolved client address to service", async () => {
    const registerMock = jest.fn().mockResolvedValue({ ok: true });
    const controller = new EmployeeOnboardingController({ register: registerMock } as never);

    await controller.register(
      { name: "测试", phone: "13900000001", password: "Password123!" },
      { socket: { remoteAddress: "127.0.0.1" }, headers: { "x-real-ip": "118.112.5.6" } }
    );
    expect(registerMock).toHaveBeenCalledWith(
      { name: "测试", phone: "13900000001", password: "Password123!" },
      "118.112.5.6"
    );
  });
});
