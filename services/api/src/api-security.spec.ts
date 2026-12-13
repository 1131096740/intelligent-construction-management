import { Controller, Get } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { configureApiSecurity } from "./api-security";

@Controller("security-routing-probe")
class SecurityRoutingProbeController {
  @Get("ping")
  ping() {
    return { ok: true };
  }
}

describe("configureApiSecurity", () => {
  it("enables strict and case-sensitive routing before registering middleware and disables x-powered-by", () => {
    const events: string[] = [];
    const set = jest.fn((setting: string, value: unknown) => {
      events.push(`set:${setting}=${String(value)}`);
    });
    const disable = jest.fn((setting: string) => {
      events.push(`disable:${setting}`);
    });
    const use = jest.fn(() => {
      events.push("use");
    });
    const app = {
      getHttpAdapter: () => ({
        getInstance: () => ({ set, disable, use })
      })
    };

    configureApiSecurity(app);

    expect(set).toHaveBeenCalledWith("case sensitive routing", true);
    expect(set).toHaveBeenCalledWith("strict routing", true);
    expect(disable).toHaveBeenCalledWith("x-powered-by");
    expect(events).toEqual([
      "set:case sensitive routing=true",
      "set:strict routing=true",
      "disable:x-powered-by",
      "use"
    ]);
  });

  it("keeps optional compatibility with minimal test mocks lacking set/use", () => {
    const disable = jest.fn();
    const app = {
      getHttpAdapter: () => ({
        getInstance: () => ({ disable })
      })
    };

    configureApiSecurity(app);

    expect(disable).toHaveBeenCalledWith("x-powered-by");
  });

  it("enforces case-sensitive and strict trailing-slash routing on a real NestJS Express server", async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [SecurityRoutingProbeController]
    }).compile();

    const app = moduleRef.createNestApplication();
    configureApiSecurity(app);
    await app.listen(0, "127.0.0.1");

    try {
      const server = app.getHttpServer() as { address(): { port: number } };
      const baseUrl = `http://127.0.0.1:${server.address().port}`;

      const exactRes = await fetch(`${baseUrl}/security-routing-probe/ping`);
      expect(exactRes.status).toBe(200);
      expect(await exactRes.json()).toEqual({ ok: true });
      expect(exactRes.headers.get("x-powered-by")).toBeNull();
      expect(exactRes.headers.get("cache-control")).toBe("private, no-store");
      expect(exactRes.headers.get("x-content-type-options")).toBe("nosniff");
      expect(exactRes.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");

      const wrongCaseRes = await fetch(`${baseUrl}/security-routing-probe/PING`);
      expect(wrongCaseRes.status).toBe(404);

      const trailingSlashRes = await fetch(`${baseUrl}/security-routing-probe/ping/`);
      expect(trailingSlashRes.status).toBe(404);
    } finally {
      await app.close();
    }
  });
});
