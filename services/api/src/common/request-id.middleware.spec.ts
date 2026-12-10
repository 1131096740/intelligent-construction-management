import {
  BadRequestException,
  Controller,
  Get,
  INestApplication,
  Logger,
  MiddlewareConsumer,
  Module,
  NestModule,
  ServiceUnavailableException
} from "@nestjs/common";
import { APP_FILTER } from "@nestjs/core";
import { Test } from "@nestjs/testing";
import { AddressInfo } from "node:net";
import { ProjectOperatingConstraintFilter } from "../project/project-operating-constraint.filter";
import {
  generateRequestId,
  getCurrentRequestId,
  REQUEST_ID_RESPONSE_HEADER,
  sanitizeIncomingRequestId
} from "./request-id";
import { RequestIdMiddleware } from "./request-id.middleware";

@Controller("request-id-probe")
class RequestIdProbeController {
  @Get("ok")
  ok() {
    return { ok: true, traceId: getCurrentRequestId() };
  }

  @Get("bad-request")
  badRequest() {
    throw new BadRequestException("合同 HT-2026-001 尚未完成归档");
  }

  @Get("server-error")
  serverError() {
    throw new Error("simulated unhandled boom");
  }

  @Get("unavailable")
  unavailable() {
    throw new ServiceUnavailableException("对象存储暂不可用");
  }
}

@Module({
  controllers: [RequestIdProbeController],
  providers: [{ provide: APP_FILTER, useClass: ProjectOperatingConstraintFilter }]
})
class RequestIdProbeModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(RequestIdMiddleware).forRoutes("*");
  }
}

describe("RequestIdMiddleware and end-to-end X-Request-Id tracing", () => {
  let app: INestApplication;
  let baseUrl: string;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [RequestIdProbeModule]
    }).compile();
    app = module.createNestApplication({ logger: false });
    await app.listen(0, "127.0.0.1");
    const address = app.getHttpServer().address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    await app.close();
  });

  it("generates compact REQ-XXXXXX identifiers and rejects unsafe incoming headers", () => {
    expect(generateRequestId()).toMatch(/^REQ-[0-9A-F]{6}$/);
    expect(sanitizeIncomingRequestId("REQ-9F3A2C")).toBe("REQ-9F3A2C");
    expect(sanitizeIncomingRequestId("nginx_req_01.abc-99")).toBe("nginx_req_01.abc-99");
    expect(sanitizeIncomingRequestId("bad\r\nheader")).toBeUndefined();
    expect(sanitizeIncomingRequestId("a")).toBeUndefined();
    expect(sanitizeIncomingRequestId("x".repeat(65))).toBeUndefined();
  });

  it("generates and propagates X-Request-Id through AsyncLocalStorage and response headers", async () => {
    const response = await fetch(`${baseUrl}/request-id-probe/ok`);
    const headerId = response.headers.get(REQUEST_ID_RESPONSE_HEADER);
    const body = (await response.json()) as { ok: boolean; traceId: string };

    expect(response.status).toBe(200);
    expect(headerId).toMatch(/^REQ-[0-9A-F]{6}$/);
    expect(body).toEqual({ ok: true, traceId: headerId });
  });

  it("echoes a safe upstream X-Request-Id and ignores unsafe upstream values", async () => {
    const trusted = await fetch(`${baseUrl}/request-id-probe/ok`, {
      headers: { "X-Request-Id": "REQ-ABCDEF" }
    });
    expect(trusted.headers.get(REQUEST_ID_RESPONSE_HEADER)).toBe("REQ-ABCDEF");
    await expect(trusted.json()).resolves.toEqual({ ok: true, traceId: "REQ-ABCDEF" });

    const unsafe = await fetch(`${baseUrl}/request-id-probe/ok`, {
      headers: { "X-Request-Id": "bad value with spaces!!" }
    });
    const regenerated = unsafe.headers.get(REQUEST_ID_RESPONSE_HEADER);
    expect(regenerated).toMatch(/^REQ-[0-9A-F]{6}$/);
    expect(regenerated).not.toContain("bad");
  });

  it("preserves exact 4xx JSON schema while still returning the X-Request-Id header", async () => {
    const response = await fetch(`${baseUrl}/request-id-probe/bad-request`, {
      headers: { "X-Request-Id": "REQ-400001" }
    });

    expect(response.status).toBe(400);
    expect(response.headers.get(REQUEST_ID_RESPONSE_HEADER)).toBe("REQ-400001");
    await expect(response.json()).resolves.toEqual({
      statusCode: 400,
      message: "合同 HT-2026-001 尚未完成归档",
      error: "Bad Request"
    });
  });

  it("includes requestId in 5xx error bodies and structured server error logs", async () => {
    const logSpy = jest.spyOn(Logger.prototype, "error").mockImplementation();
    try {
      const unhandled = await fetch(`${baseUrl}/request-id-probe/server-error`, {
        headers: { "X-Request-Id": "REQ-500001" }
      });
      expect(unhandled.status).toBe(500);
      expect(unhandled.headers.get(REQUEST_ID_RESPONSE_HEADER)).toBe("REQ-500001");
      await expect(unhandled.json()).resolves.toEqual({
        statusCode: 500,
        message: "Internal server error",
        requestId: "REQ-500001"
      });
      expect(logSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          event: "http_server_error",
          requestId: "REQ-500001",
          method: "GET",
          path: "/request-id-probe/server-error",
          statusCode: 500
        })
      );

      const unavailable = await fetch(`${baseUrl}/request-id-probe/unavailable`);
      const unavailableId = unavailable.headers.get(REQUEST_ID_RESPONSE_HEADER);
      expect(unavailable.status).toBe(503);
      expect(unavailableId).toMatch(/^REQ-[0-9A-F]{6}$/);
      await expect(unavailable.json()).resolves.toMatchObject({
        statusCode: 503,
        message: "对象存储暂不可用",
        requestId: unavailableId
      });
    } finally {
      logSpy.mockRestore();
    }
  });

  it("ends the response without setting headers or replying when headers are already sent", () => {
    const logSpy = jest.spyOn(Logger.prototype, "error").mockImplementation();
    try {
      const httpAdapter = {
        isHeadersSent: jest.fn().mockReturnValue(true),
        reply: jest.fn(),
        end: jest.fn()
      };
      const filter = new ProjectOperatingConstraintFilter({
        httpAdapter
      } as unknown as ConstructorParameters<typeof ProjectOperatingConstraintFilter>[0]);
      const response = {
        headersSent: true,
        setHeader: jest.fn()
      };
      const host = {
        getType: () => "http",
        switchToHttp: () => ({
          getRequest: () => ({
            requestId: "REQ-STREAM1",
            method: "GET",
            originalUrl: "/files/download"
          }),
          getResponse: () => response
        })
      } as unknown as Parameters<ProjectOperatingConstraintFilter["catch"]>[1];

      expect(() => filter.catch(new Error("mid-stream failure"), host)).not.toThrow();
      expect(response.setHeader).not.toHaveBeenCalled();
      expect(httpAdapter.reply).not.toHaveBeenCalled();
      expect(httpAdapter.end).toHaveBeenCalledWith(response);
      expect(logSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          event: "http_server_error",
          requestId: "REQ-STREAM1",
          headersSent: true
        })
      );
    } finally {
      logSpy.mockRestore();
    }
  });
});
