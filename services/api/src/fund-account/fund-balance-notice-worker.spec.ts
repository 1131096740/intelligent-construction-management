import * as prismaClientModule from "@prisma/client";
import {
  FundBalanceNoticeWorker,
  resolveFundBalanceNoticeWorkerUrl
} from "./fund-balance-notice-worker";

jest.mock("@prisma/client", () => ({
  PrismaClient: jest.fn()
}));

describe("FundBalanceNoticeWorker (#658 bounded single-connection distinct-role guard)", () => {
  const originalWorkerUrl = process.env.FUND_BALANCE_NOTICE_WORKER_DATABASE_URL;
  const originalDatabaseUrl = process.env.DATABASE_URL;
  let mockDisconnect: jest.Mock;
  let mockPrismaClientCtor: jest.Mock;

  beforeEach(() => {
    mockDisconnect = jest.fn().mockResolvedValue(undefined);
    mockPrismaClientCtor = prismaClientModule.PrismaClient as unknown as jest.Mock;
    mockPrismaClientCtor.mockReset().mockImplementation(() => ({
      $disconnect: mockDisconnect
    }));
    process.env.DATABASE_URL =
      "postgresql://jiangkong_runtime:interactive-pass@127.0.0.1:5432/jiangkong?connection_limit=12";
  });

  afterEach(() => {
    if (originalWorkerUrl === undefined) {
      delete process.env.FUND_BALANCE_NOTICE_WORKER_DATABASE_URL;
    } else {
      process.env.FUND_BALANCE_NOTICE_WORKER_DATABASE_URL = originalWorkerUrl;
    }
    if (originalDatabaseUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = originalDatabaseUrl;
    }
  });

  it("stays disabled (0 PrismaClient, 0 connections) when URL is unset or blank", async () => {
    delete process.env.FUND_BALANCE_NOTICE_WORKER_DATABASE_URL;
    const workerUnset = new FundBalanceNoticeWorker();
    expect(workerUnset.client).toBeUndefined();
    await expect(workerUnset.onApplicationShutdown()).resolves.toBeUndefined();

    process.env.FUND_BALANCE_NOTICE_WORKER_DATABASE_URL = "   ";
    const workerBlank = new FundBalanceNoticeWorker();
    expect(workerBlank.client).toBeUndefined();
    expect(mockPrismaClientCtor).not.toHaveBeenCalled();
  });

  it.each([
    ["malformed URL", "not-a-valid-url"],
    ["non-postgres protocol", "mysql://worker:pass@127.0.0.1:3306/jiangkong"],
    ["missing username", "postgresql://127.0.0.1:5432/jiangkong"],
    ["missing database", "postgresql://worker:pass@127.0.0.1:5432/"],
    [
      "pgbouncer=true",
      "postgresql://jiangkong_notice_worker:pass@127.0.0.1:5432/jiangkong?pgbouncer=true"
    ],
    [
      "query param user override",
      "postgresql://jiangkong_notice_worker:pass@127.0.0.1:5432/jiangkong?user=jiangkong_runtime"
    ],
    [
      "same DB role as DATABASE_URL (violates workerRoleOid <> interactiveRoleOid)",
      "postgresql://jiangkong_runtime:other-pass@127.0.0.1:5432/jiangkong"
    ]
  ])("fails closed with client === undefined for %s", (_label, candidateUrl) => {
    process.env.FUND_BALANCE_NOTICE_WORKER_DATABASE_URL = candidateUrl;
    const worker = new FundBalanceNoticeWorker();
    expect(worker.client).toBeUndefined();
    expect(mockPrismaClientCtor).not.toHaveBeenCalled();
  });

  it("fails closed when DATABASE_URL is missing so role separation cannot be verified", () => {
    delete process.env.DATABASE_URL;
    process.env.FUND_BALANCE_NOTICE_WORKER_DATABASE_URL =
      "postgresql://jiangkong_notice_worker:secret@127.0.0.1:5432/jiangkong";
    const worker = new FundBalanceNoticeWorker();
    expect(worker.client).toBeUndefined();
    expect(mockPrismaClientCtor).not.toHaveBeenCalled();
  });

  it("clamps omitted or oversized connection_limit to 1 and sets safe timeouts for a distinct worker role", async () => {
    process.env.FUND_BALANCE_NOTICE_WORKER_DATABASE_URL =
      "postgresql://jiangkong_notice_worker:worker-secret@127.0.0.1:5432/jiangkong?connection_limit=5&sslmode=require";

    const worker = new FundBalanceNoticeWorker();
    expect(worker.client).toBeDefined();
    expect(mockPrismaClientCtor).toHaveBeenCalledTimes(1);

    const passedConfig = mockPrismaClientCtor.mock.calls[0]?.[0] as {
      datasources: { db: { url: string } };
    };
    const parsed = new URL(passedConfig.datasources.db.url);
    expect(parsed.username).toBe("jiangkong_notice_worker");
    expect(parsed.password).toBe("worker-secret");
    expect(parsed.searchParams.get("sslmode")).toBe("require");
    expect(parsed.searchParams.get("connection_limit")).toBe("1");
    expect(parsed.searchParams.get("pool_timeout")).toBe("15");
    expect(parsed.searchParams.get("connect_timeout")).toBe("5");

    await worker.onApplicationShutdown();
    expect(mockDisconnect).toHaveBeenCalledTimes(1);
  });

  it("enforces connection_limit=1 when omitted while preserving explicit pool_timeout/connect_timeout", () => {
    const resolved = resolveFundBalanceNoticeWorkerUrl(
      "postgresql://jiangkong_notice_worker:secret@127.0.0.1:5432/jiangkong?pool_timeout=10&connect_timeout=3",
      "postgresql://jiangkong_runtime:secret@127.0.0.1:5432/jiangkong"
    );
    expect(resolved.reason).toBeUndefined();
    expect(resolved.url).toBeDefined();

    const parsed = new URL(resolved.url!);
    expect(parsed.searchParams.get("connection_limit")).toBe("1");
    expect(parsed.searchParams.get("pool_timeout")).toBe("10");
    expect(parsed.searchParams.get("connect_timeout")).toBe("3");
  });
});
