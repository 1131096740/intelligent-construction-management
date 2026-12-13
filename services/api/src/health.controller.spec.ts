import { ServiceUnavailableException } from "@nestjs/common";
import { ApiShutdownStateService } from "./api-shutdown";
import type { PrismaService } from "./database/prisma.service";
import { DEFAULT_HEALTH_READINESS_CACHE_TTL_MS, HealthController } from "./health.controller";

describe("HealthController", () => {
  const queryRaw = jest.fn();
  const prisma = {
    $queryRaw: queryRaw
  } as unknown as PrismaService;

  beforeEach(() => {
    queryRaw.mockReset();
    delete process.env.HEALTH_READINESS_DB_TIMEOUT_MS;
    delete process.env.HEALTH_READINESS_CACHE_TTL_MS;
  });

  afterEach(() => {
    jest.restoreAllMocks();
    delete process.env.HEALTH_READINESS_DB_TIMEOUT_MS;
    delete process.env.HEALTH_READINESS_CACHE_TTL_MS;
  });

  it("returns service health", () => {
    const controller = new HealthController(prisma);

    expect(controller.check()).toEqual({
      status: "ok",
      service: "jiangkong-api"
    });
    expect(queryRaw).not.toHaveBeenCalled();
  });

  it("reports readiness only after the database responds", async () => {
    queryRaw.mockResolvedValue([{ ready: 1 }]);
    const controller = new HealthController(prisma);

    await expect(controller.readiness()).resolves.toEqual({
      status: "ready",
      service: "jiangkong-api",
      checks: {
        database: "ok"
      }
    });
    expect(queryRaw).toHaveBeenCalledTimes(1);
  });

  it("serves cloned ready responses from the in-memory cache within TTL and refreshes after expiry", async () => {
    let nowMs = 10_000;
    jest.spyOn(Date, "now").mockImplementation(() => nowMs);
    queryRaw.mockResolvedValue([{ ready: 1 }]);
    const controller = new HealthController(prisma);

    const first = await controller.readiness();
    first.checks.database = "tampered" as "ok";

    nowMs += DEFAULT_HEALTH_READINESS_CACHE_TTL_MS - 1;
    const second = await controller.readiness();
    expect(second).toEqual({
      status: "ready",
      service: "jiangkong-api",
      checks: {
        database: "ok"
      }
    });
    expect(second).not.toBe(first);
    expect(queryRaw).toHaveBeenCalledTimes(1);

    nowMs += 1;
    const third = await controller.readiness();
    expect(third).toEqual({
      status: "ready",
      service: "jiangkong-api",
      checks: {
        database: "ok"
      }
    });
    expect(queryRaw).toHaveBeenCalledTimes(2);
  });

  it("respects HEALTH_READINESS_CACHE_TTL_MS overrides", async () => {
    let nowMs = 20_000;
    jest.spyOn(Date, "now").mockImplementation(() => nowMs);
    process.env.HEALTH_READINESS_CACHE_TTL_MS = "1500";
    queryRaw.mockResolvedValue([{ ready: 1 }]);
    const controller = new HealthController(prisma);

    await controller.readiness();
    nowMs += 1_499;
    await controller.readiness();
    expect(queryRaw).toHaveBeenCalledTimes(1);

    nowMs += 1;
    await controller.readiness();
    expect(queryRaw).toHaveBeenCalledTimes(2);
  });

  it("coalesces 10 concurrent readiness calls into a single in-flight database probe", async () => {
    let resolveProbe!: (value: unknown) => void;
    queryRaw.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveProbe = resolve;
        })
    );
    const controller = new HealthController(prisma);

    const pending = Array.from({ length: 10 }, () => controller.readiness());
    expect(queryRaw).toHaveBeenCalledTimes(1);

    resolveProbe([{ ready: 1 }]);
    const results = await Promise.all(pending);

    expect(results).toHaveLength(10);
    for (const result of results) {
      expect(result).toEqual({
        status: "ready",
        service: "jiangkong-api",
        checks: {
          database: "ok"
        }
      });
    }
    expect(new Set(results).size).toBe(10);
    expect(new Set(results.map((r) => r.checks)).size).toBe(10);
    expect(queryRaw).toHaveBeenCalledTimes(1);
  });

  it("does not cache database failures and probes again on subsequent requests", async () => {
    queryRaw
      .mockRejectedValueOnce(new Error("transient db error"))
      .mockResolvedValueOnce([{ ready: 1 }]);
    const controller = new HealthController(prisma);

    const error = await controller.readiness().catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect((error as ServiceUnavailableException).getStatus()).toBe(503);
    expect((error as ServiceUnavailableException).getResponse()).toEqual({
      status: "not_ready",
      service: "jiangkong-api",
      checks: {
        database: "unavailable"
      }
    });

    await expect(controller.readiness()).resolves.toEqual({
      status: "ready",
      service: "jiangkong-api",
      checks: {
        database: "ok"
      }
    });
    expect(queryRaw).toHaveBeenCalledTimes(2);
  });

  it("returns a safe service-unavailable result when the database is unavailable", async () => {
    queryRaw.mockRejectedValue(new Error("database secret must not leak"));
    const controller = new HealthController(prisma);

    const error = await controller.readiness().catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect((error as ServiceUnavailableException).getStatus()).toBe(503);
    expect((error as ServiceUnavailableException).getResponse()).toEqual({
      status: "not_ready",
      service: "jiangkong-api",
      checks: {
        database: "unavailable"
      }
    });
    expect(JSON.stringify(error)).not.toContain("database secret must not leak");
  });

  it("returns 503 draining immediately without querying the database during graceful shutdown", async () => {
    const shutdownState = new ApiShutdownStateService();
    shutdownState.markDraining("SIGTERM");
    const controller = new HealthController(prisma, shutdownState);

    const error = await controller.readiness().catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect((error as ServiceUnavailableException).getStatus()).toBe(503);
    expect((error as ServiceUnavailableException).getResponse()).toEqual({
      status: "draining",
      service: "jiangkong-api",
      checks: {
        database: "draining"
      }
    });
    expect(queryRaw).not.toHaveBeenCalled();
  });

  it("bypasses and clears a warm readiness cache immediately when draining starts", async () => {
    let nowMs = 30_000;
    jest.spyOn(Date, "now").mockImplementation(() => nowMs);
    queryRaw.mockResolvedValue([{ ready: 1 }]);
    const shutdownState = new ApiShutdownStateService();
    const controller = new HealthController(prisma, shutdownState);

    await expect(controller.readiness()).resolves.toEqual({
      status: "ready",
      service: "jiangkong-api",
      checks: {
        database: "ok"
      }
    });
    expect(queryRaw).toHaveBeenCalledTimes(1);

    shutdownState.markDraining("SIGTERM");
    nowMs += 500;
    const error = await controller.readiness().catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect((error as ServiceUnavailableException).getStatus()).toBe(503);
    expect((error as ServiceUnavailableException).getResponse()).toEqual({
      status: "draining",
      service: "jiangkong-api",
      checks: {
        database: "draining"
      }
    });
    expect(queryRaw).toHaveBeenCalledTimes(1);

    // Even if draining state were reset in tests, warm cache was cleared and must re-probe
    shutdownState.resetForTests();
    await controller.readiness();
    expect(queryRaw).toHaveBeenCalledTimes(2);
  });

  it("fails readiness with 503 if draining starts while an in-flight probe is awaiting the database", async () => {
    let resolveProbe!: (value: unknown) => void;
    queryRaw.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveProbe = resolve;
        })
    );
    const shutdownState = new ApiShutdownStateService();
    const controller = new HealthController(prisma, shutdownState);

    const pending = controller.readiness();
    shutdownState.markDraining("SIGTERM");
    resolveProbe([{ ready: 1 }]);

    const error = await pending.catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect((error as ServiceUnavailableException).getStatus()).toBe(503);
    expect((error as ServiceUnavailableException).getResponse()).toEqual({
      status: "draining",
      service: "jiangkong-api",
      checks: {
        database: "draining"
      }
    });
  });

  it("fails readiness with 503 if the database probe hangs past the configured timeout", async () => {
    process.env.HEALTH_READINESS_DB_TIMEOUT_MS = "60";
    queryRaw.mockImplementation(() => new Promise(() => undefined));
    const controller = new HealthController(prisma);

    const startedAt = Date.now();
    const error = await controller.readiness().catch((reason: unknown) => reason);
    const elapsedMs = Date.now() - startedAt;

    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect((error as ServiceUnavailableException).getStatus()).toBe(503);
    expect((error as ServiceUnavailableException).getResponse()).toEqual({
      status: "not_ready",
      service: "jiangkong-api",
      checks: {
        database: "unavailable"
      }
    });
    expect(elapsedMs).toBeLessThan(1_000);
  });
});
