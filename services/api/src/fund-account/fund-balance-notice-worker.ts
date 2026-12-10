import { Injectable, Logger, Optional } from "@nestjs/common";
import type { PrismaClient } from "@prisma/client";
import { PrismaService } from "../database/prisma.service";

/**
 * Fund balance review duty notification client adapter.
 *
 * Historically instantiated a standalone PrismaClient when
 * `FUND_BALANCE_NOTICE_WORKER_DATABASE_URL` was present, leaking an extra
 * uncounted Prisma connection pool (and 57-81 MiB/backend RSS) inside the API
 * process. Per Issue #658, the API runtime must maintain a single shared
 * `PrismaService` pool. If a dedicated worker DB role (`workerRoleOid <>
 * interactiveRoleOid` per migration `20261119003600_fund_balance_notice_lock`)
 * is ever provisioned, it must run in an isolated out-of-process worker rather
 * than opening a second pool inside the web API process.
 */
@Injectable()
export class FundBalanceNoticeWorker {
  private readonly logger = new Logger(FundBalanceNoticeWorker.name);
  readonly client?: PrismaClient;

  constructor(@Optional() prisma?: PrismaService) {
    const url = process.env.FUND_BALANCE_NOTICE_WORKER_DATABASE_URL?.trim();
    if (!url || !prisma) {
      return;
    }
    this.logger.warn(
      "FUND_BALANCE_NOTICE_WORKER_DATABASE_URL is configured; reusing shared PrismaService pool inside API runtime instead of opening a second PrismaClient."
    );
    this.client = prisma;
  }
}
