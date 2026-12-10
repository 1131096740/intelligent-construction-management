import { Injectable, Logger, OnApplicationShutdown } from "@nestjs/common";
import { PrismaClient } from "@prisma/client";

const VALID_PROTOCOLS = new Set(["postgresql:", "postgres:"]);
const CONTROL_CHAR_RE = /\p{Cc}/u;

function parsePostgresConnection(rawUrl: string | undefined): { url: URL; role: string } | undefined {
  const trimmed = rawUrl?.trim();
  if (!trimmed || /\s/u.test(trimmed)) return undefined;
  try {
    const url = new URL(trimmed);
    const role = decodeURIComponent(url.username);
    const database = decodeURIComponent(url.pathname.slice(1));
    if (
      !VALID_PROTOCOLS.has(url.protocol) ||
      !url.hostname ||
      !role ||
      !database ||
      database.includes("/") ||
      url.hash ||
      CONTROL_CHAR_RE.test(role + database)
    ) {
      return undefined;
    }
    return { url, role };
  } catch {
    return undefined;
  }
}

function hasParamCaseInsensitive(params: URLSearchParams, target: string): boolean {
  const lowered = target.toLowerCase();
  for (const key of params.keys()) {
    if (key.toLowerCase() === lowered) return true;
  }
  return false;
}

function deleteParamCaseInsensitive(params: URLSearchParams, target: string): void {
  const lowered = target.toLowerCase();
  for (const key of [...params.keys()]) {
    if (key.toLowerCase() === lowered) params.delete(key);
  }
}

function usesPgBouncer(params: URLSearchParams): boolean {
  for (const [key, value] of params.entries()) {
    if (key.toLowerCase() === "pgbouncer" && value.trim().toLowerCase() !== "false") {
      return true;
    }
  }
  return false;
}

export interface ResolvedWorkerUrl {
  url?: string;
  reason?: string;
}

/**
 * Validates and clamps `FUND_BALANCE_NOTICE_WORKER_DATABASE_URL` before
 * creating a dedicated single-connection worker client.
 *
 * Migration `20261119003600_fund_balance_notice_lock` enforces
 * `CHECK ("interactiveRoleOid" <> "workerRoleOid")` and requires `session_user =
 * workerRoleOid` on dispatch locks and `AuditLog` trigger inserts. Sharing
 * `PrismaService` (`interactiveRoleOid`) would always fail with SQLSTATE 42501,
 * whereas an uncapped `new PrismaClient()` would leak Prisma's default pool
 * (5+ PG backends) on a 60-connection single host.
 *
 * Therefore this helper:
 *   - stays disabled (0 clients / 0 connections) when unset or blank;
 *   - fails closed if malformed, using `pgbouncer=true`, or reusing the same DB
 *     role (`username`) as `DATABASE_URL`;
 *   - clamps `connection_limit=1` and ensures `pool_timeout`/`connect_timeout`
 *     defaults when a valid distinct worker role URL is provided.
 */
export function resolveFundBalanceNoticeWorkerUrl(
  rawWorkerUrl: string | undefined,
  rawInteractiveUrl: string | undefined
): ResolvedWorkerUrl {
  const trimmed = rawWorkerUrl?.trim();
  if (!trimmed) {
    return {};
  }

  const worker = parsePostgresConnection(trimmed);
  if (!worker) {
    return {
      reason:
        "FUND_BALANCE_NOTICE_WORKER_DATABASE_URL is malformed; fund balance notice worker remains disabled (fail-closed)."
    };
  }

  if (usesPgBouncer(worker.url.searchParams)) {
    return {
      reason:
        "FUND_BALANCE_NOTICE_WORKER_DATABASE_URL must connect directly without pgbouncer=true; fund balance notice worker remains disabled (fail-closed)."
    };
  }

  if (hasParamCaseInsensitive(worker.url.searchParams, "user")) {
    return {
      reason:
        "FUND_BALANCE_NOTICE_WORKER_DATABASE_URL must not override DB role via query parameter 'user'; fund balance notice worker remains disabled (fail-closed)."
    };
  }

  const interactive = parsePostgresConnection(rawInteractiveUrl);
  if (!interactive) {
    return {
      reason:
        "DATABASE_URL is missing or malformed so distinct worker role cannot be verified; fund balance notice worker remains disabled (fail-closed)."
    };
  }
  if (worker.role === interactive.role) {
    return {
      reason:
        "FUND_BALANCE_NOTICE_WORKER_DATABASE_URL must use a distinct DB role from DATABASE_URL (workerRoleOid <> interactiveRoleOid); fund balance notice worker remains disabled (fail-closed)."
    };
  }

  // Enforce a strict single-connection cap so the worker can never spawn an
  // uncounted multi-connection Prisma pool on the single-host PG16 budget (#658).
  deleteParamCaseInsensitive(worker.url.searchParams, "connection_limit");
  worker.url.searchParams.set("connection_limit", "1");

  if (!hasParamCaseInsensitive(worker.url.searchParams, "pool_timeout")) {
    worker.url.searchParams.set("pool_timeout", "15");
  }
  if (!hasParamCaseInsensitive(worker.url.searchParams, "connect_timeout")) {
    worker.url.searchParams.set("connect_timeout", "5");
  }

  return { url: worker.url.toString() };
}

@Injectable()
export class FundBalanceNoticeWorker implements OnApplicationShutdown {
  private readonly logger = new Logger(FundBalanceNoticeWorker.name);
  readonly client?: PrismaClient;

  constructor() {
    const resolved = resolveFundBalanceNoticeWorkerUrl(
      process.env.FUND_BALANCE_NOTICE_WORKER_DATABASE_URL,
      process.env.DATABASE_URL
    );
    if (!resolved.url) {
      if (resolved.reason) {
        this.logger.warn(resolved.reason);
      }
      return;
    }
    this.client = new PrismaClient({ datasources: { db: { url: resolved.url } } });
  }

  async onApplicationShutdown() {
    await this.client?.$disconnect();
  }
}
