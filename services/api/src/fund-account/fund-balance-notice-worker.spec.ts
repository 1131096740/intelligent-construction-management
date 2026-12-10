import { readFileSync } from "node:fs";
import { join } from "node:path";
import { FundBalanceNoticeWorker } from "./fund-balance-notice-worker";
import type { PrismaService } from "../database/prisma.service";

describe("FundBalanceNoticeWorker (#658 single-pool invariant)", () => {
  const originalUrl = process.env.FUND_BALANCE_NOTICE_WORKER_DATABASE_URL;

  afterEach(() => {
    if (originalUrl === undefined) {
      delete process.env.FUND_BALANCE_NOTICE_WORKER_DATABASE_URL;
    } else {
      process.env.FUND_BALANCE_NOTICE_WORKER_DATABASE_URL = originalUrl;
    }
  });

  it("never constructs a standalone PrismaClient in source", () => {
    const source = readFileSync(
      join(__dirname, "fund-balance-notice-worker.ts"),
      "utf8"
    );
    expect(source).not.toMatch(/\bnew\s+PrismaClient\b/u);
  });

  it("stays disabled when FUND_BALANCE_NOTICE_WORKER_DATABASE_URL is unset or blank", () => {
    delete process.env.FUND_BALANCE_NOTICE_WORKER_DATABASE_URL;
    const sharedPrisma = { $disconnect: jest.fn() } as unknown as PrismaService;
    expect(new FundBalanceNoticeWorker(sharedPrisma).client).toBeUndefined();

    process.env.FUND_BALANCE_NOTICE_WORKER_DATABASE_URL = "   ";
    expect(new FundBalanceNoticeWorker(sharedPrisma).client).toBeUndefined();
  });

  it("reuses the injected shared PrismaService instead of creating a second pool", () => {
    process.env.FUND_BALANCE_NOTICE_WORKER_DATABASE_URL =
      "postgresql://worker:fixture@127.0.0.1:5432/jiangkong";
    const sharedPrisma = {
      $disconnect: jest.fn(),
      $transaction: jest.fn()
    } as unknown as PrismaService;

    const worker = new FundBalanceNoticeWorker(sharedPrisma);
    expect(worker.client).toBe(sharedPrisma);
    expect(sharedPrisma.$disconnect).not.toHaveBeenCalled();
  });
});
