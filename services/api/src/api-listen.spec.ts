import {
  API_HEADERS_TIMEOUT_MS,
  API_KEEP_ALIVE_TIMEOUT_MS,
  listenApi,
  resolveApiHttpTimeouts
} from "./api-listen";

describe("listenApi", () => {
  it.each([undefined, "", "  "])(
    "defaults a missing or blank HOST (%p) to loopback",
    async (rawHost) => {
      const app = { listen: jest.fn().mockResolvedValue(undefined) };

      await listenApi(app, 3000, rawHost);

      expect(app.listen).toHaveBeenCalledWith(3000, "127.0.0.1");
    }
  );

  it.each(["0.0.0.0", "::", "127.0.0.1"])(
    "passes an explicit HOST (%s) to Nest listen",
    async (rawHost) => {
      const app = { listen: jest.fn().mockResolvedValue(undefined) };

      await listenApi(app, 3000, rawHost);

      expect(app.listen).toHaveBeenCalledWith(3000, rawHost);
    }
  );

  it("trims an explicit HOST before passing it to Nest listen", async () => {
    const app = { listen: jest.fn().mockResolvedValue(undefined) };

    await listenApi(app, 3000, " 127.0.0.1 ");

    expect(app.listen).toHaveBeenCalledWith(3000, "127.0.0.1");
  });

  it("configures Node HTTP keepAliveTimeout=65000ms and headersTimeout=66000ms on the server", async () => {
    const httpServer = { keepAliveTimeout: 5_000, headersTimeout: 60_000 };
    const app = {
      listen: jest.fn().mockResolvedValue(httpServer),
      getHttpServer: jest.fn().mockReturnValue(httpServer)
    };

    await listenApi(app, 3000, "127.0.0.1", {});

    expect(httpServer.keepAliveTimeout).toBe(API_KEEP_ALIVE_TIMEOUT_MS);
    expect(httpServer.headersTimeout).toBe(API_HEADERS_TIMEOUT_MS);
    expect(httpServer.keepAliveTimeout).toBe(65_000);
    expect(httpServer.headersTimeout).toBe(66_000);
  });

  it("applies keepAliveTimeout/headersTimeout to the server returned by listen() when getHttpServer is absent", async () => {
    const server = { keepAliveTimeout: 5_000, headersTimeout: 60_000 };
    const app = { listen: jest.fn().mockResolvedValue(server) };

    await listenApi(app, 3000, "127.0.0.1", {});

    expect(server.keepAliveTimeout).toBe(65_000);
    expect(server.headersTimeout).toBe(66_000);
  });

  it("enforces headersTimeout >= keepAliveTimeout + 1000ms when custom env timeouts are configured", () => {
    expect(
      resolveApiHttpTimeouts({
        API_KEEP_ALIVE_TIMEOUT_MS: "75000",
        API_HEADERS_TIMEOUT_MS: "70000"
      })
    ).toEqual({
      keepAliveTimeoutMs: 75_000,
      headersTimeoutMs: 76_000
    });
  });
});
