import { Controller, Get, Optional, ServiceUnavailableException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { ApiShutdownStateService } from "./api-shutdown";
import { Public } from "./auth/decorators/public.decorator";
import { PrismaService } from "./database/prisma.service";

export const DEFAULT_HEALTH_READINESS_DB_TIMEOUT_MS = 2_000;
export const DEFAULT_HEALTH_READINESS_CACHE_TTL_MS = 4_000;

export interface HealthReadinessResponse {
  status: "ready";
  service: "jiangkong-api";
  checks: {
    database: "ok";
  };
}

function resolveReadinessDbTimeoutMs(): number {
  const raw = process.env.HEALTH_READINESS_DB_TIMEOUT_MS;
  if (!raw || !raw.trim()) return DEFAULT_HEALTH_READINESS_DB_TIMEOUT_MS;
  const parsed = Number(raw.trim());
  if (!Number.isFinite(parsed) || parsed < 50) return DEFAULT_HEALTH_READINESS_DB_TIMEOUT_MS;
  return Math.floor(parsed);
}

function resolveReadinessCacheTtlMs(): number {
  const raw = process.env.HEALTH_READINESS_CACHE_TTL_MS;
  if (!raw || !raw.trim()) return DEFAULT_HEALTH_READINESS_CACHE_TTL_MS;
  const parsed = Number(raw.trim());
  if (!Number.isFinite(parsed) || parsed < 0) return DEFAULT_HEALTH_READINESS_CACHE_TTL_MS;
  return Math.floor(parsed);
}

function cloneReadinessResult(result: HealthReadinessResponse): HealthReadinessResponse {
  return {
    status: result.status,
    service: result.service,
    checks: { ...result.checks }
  };
}

function createDrainingException(): ServiceUnavailableException {
  return new ServiceUnavailableException({
    status: "draining",
    service: "jiangkong-api",
    checks: {
      database: "draining"
    }
  });
}

function createNotReadyException(): ServiceUnavailableException {
  return new ServiceUnavailableException({
    status: "not_ready",
    service: "jiangkong-api",
    checks: {
      database: "unavailable"
    }
  });
}

async function runWithTimeout<T>(operation: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | null = null;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`health_readiness_timeout_${timeoutMs}ms`));
        }, timeoutMs);
        timer.unref?.();
      })
    ]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

@Controller("health")
@Public()
export class HealthController {
  private cachedReadyResult: HealthReadinessResponse | null = null;
  private cachedReadyExpiresAt = 0;
  private inFlightProbe: Promise<HealthReadinessResponse> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly shutdownState?: ApiShutdownStateService
  ) {}

  private clearReadinessCache(): void {
    this.cachedReadyResult = null;
    this.cachedReadyExpiresAt = 0;
  }

  private async probeReadiness(): Promise<HealthReadinessResponse> {
    try {
      await runWithTimeout(
        this.prisma.$queryRaw(Prisma.sql`SELECT 1 AS "ready"`),
        resolveReadinessDbTimeoutMs()
      );
    } catch {
      this.clearReadinessCache();
      throw createNotReadyException();
    }

    if (this.shutdownState?.isDraining()) {
      this.clearReadinessCache();
      throw createDrainingException();
    }

    const readyResult: HealthReadinessResponse = {
      status: "ready",
      service: "jiangkong-api",
      checks: {
        database: "ok"
      }
    };
    const ttlMs = resolveReadinessCacheTtlMs();
    if (ttlMs > 0) {
      this.cachedReadyResult = readyResult;
      this.cachedReadyExpiresAt = Date.now() + ttlMs;
    } else {
      this.clearReadinessCache();
    }
    return readyResult;
  }

  @Get()
  check() {
    return {
      status: "ok",
      service: "jiangkong-api"
    };
  }

  @Get("readiness")
  async readiness(): Promise<HealthReadinessResponse> {
    if (this.shutdownState?.isDraining()) {
      this.clearReadinessCache();
      throw createDrainingException();
    }

    const ttlMs = resolveReadinessCacheTtlMs();
    if (ttlMs > 0 && this.cachedReadyResult && Date.now() < this.cachedReadyExpiresAt) {
      return cloneReadinessResult(this.cachedReadyResult);
    }

    if (!this.inFlightProbe) {
      const probe = this.probeReadiness().finally(() => {
        if (this.inFlightProbe === probe) {
          this.inFlightProbe = null;
        }
      });
      this.inFlightProbe = probe;
    }

    const result = await this.inFlightProbe;

    if (this.shutdownState?.isDraining()) {
      this.clearReadinessCache();
      throw createDrainingException();
    }

    return cloneReadinessResult(result);
  }
}
