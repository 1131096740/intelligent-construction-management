import { ServiceUnavailableException } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { listenApi } from "./api-listen";
import { ApiShutdownStateService, configureApiShutdown } from "./api-shutdown";
import { HealthController } from "./health.controller";
import { PrismaService } from "./database/prisma.service";
import { sharedChromiumPool } from "./pdf/shared-chromium.service";

describe("ApiShutdownStateService and configureApiShutdown", () => {
  it("enables NestJS SIGINT and SIGTERM shutdown hooks", () => {
    const app = {
      enableShutdownHooks: jest.fn()
    };

    configureApiShutdown(app);

    expect(app.enableShutdownHooks).toHaveBeenCalledWith(["SIGINT", "SIGTERM"]);
  });

  it("flips /health/readiness to 503 draining immediately on beforeApplicationShutdown", async () => {
    const queryRaw = jest.fn().mockResolvedValue([{ ready: 1 }]);
    const prisma = { $queryRaw: queryRaw } as unknown as PrismaService;
    const shutdownState = new ApiShutdownStateService();
    const health = new HealthController(prisma, shutdownState);

    await expect(health.readiness()).resolves.toEqual({
      status: "ready",
      service: "jiangkong-api",
      checks: { database: "ok" }
    });
    expect(queryRaw).toHaveBeenCalledTimes(1);

    await shutdownState.beforeApplicationShutdown("SIGTERM");
    expect(shutdownState.isDraining()).toBe(true);
    expect(shutdownState.getDrainSignal()).toBe("SIGTERM");

    const error = await health.readiness().catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect((error as ServiceUnavailableException).getStatus()).toBe(503);
    expect((error as ServiceUnavailableException).getResponse()).toEqual({
      status: "draining",
      service: "jiangkong-api",
      checks: { database: "draining" }
    });
    // Must short-circuit before hitting the database
    expect(queryRaw).toHaveBeenCalledTimes(1);
  });

  it("shuts down shared Chromium pool cleanly on onApplicationShutdown (permanent only with OS signal)", async () => {
    const closeSpy = jest.spyOn(sharedChromiumPool, "close").mockResolvedValue(undefined);
    const shutdownState = new ApiShutdownStateService();
    try {
      await shutdownState.onApplicationShutdown(undefined);
      expect(closeSpy).toHaveBeenLastCalledWith({ permanent: false });

      await shutdownState.onApplicationShutdown("SIGTERM");
      expect(shutdownState.isDraining()).toBe(true);
      expect(closeSpy).toHaveBeenLastCalledWith({ permanent: true });
    } finally {
      closeSpy.mockRestore();
    }
  });

  it("wires keepAliveTimeout/headersTimeout and serves HTTP 200 -> 503 draining on a real NestJS server", async () => {
    const prismaMock = {
      $queryRaw: jest.fn().mockResolvedValue([{ ready: 1 }])
    };
    const moduleRef = await Test.createTestingModule({
      controllers: [HealthController],
      providers: [
        ApiShutdownStateService,
        { provide: PrismaService, useValue: prismaMock }
      ]
    }).compile();

    const app = moduleRef.createNestApplication();
    configureApiShutdown(app);
    await listenApi(app, 0, "127.0.0.1", {});

    try {
      const server = app.getHttpServer() as {
        keepAliveTimeout: number;
        headersTimeout: number;
        address(): { port: number };
      };
      expect(server.keepAliveTimeout).toBe(65_000);
      expect(server.headersTimeout).toBe(66_000);

      const port = server.address().port;
      const readyRes = await fetch(`http://127.0.0.1:${port}/health/readiness`);
      expect(readyRes.status).toBe(200);
      expect(await readyRes.json()).toEqual({
        status: "ready",
        service: "jiangkong-api",
        checks: { database: "ok" }
      });

      const shutdownState = app.get(ApiShutdownStateService);
      shutdownState.markDraining("SIGTERM");

      const drainingRes = await fetch(`http://127.0.0.1:${port}/health/readiness`);
      expect(drainingRes.status).toBe(503);
      expect(await drainingRes.json()).toEqual({
        status: "draining",
        service: "jiangkong-api",
        checks: { database: "draining" }
      });
    } finally {
      await app.close();
    }
  });
});
