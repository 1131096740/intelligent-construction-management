import { Controller, Get, Optional, ServiceUnavailableException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { ApiShutdownStateService } from "./api-shutdown";
import { Public } from "./auth/decorators/public.decorator";
import { PrismaService } from "./database/prisma.service";

export const DEFAULT_HEALTH_READINESS_DB_TIMEOUT_MS = 2_000;

function resolveReadinessDbTimeoutMs(): number {
  const raw = process.env.HEALTH_READINESS_DB_TIMEOUT_MS;
  if (!raw || !raw.trim()) return DEFAULT_HEALTH_READINESS_DB_TIMEOUT_MS;
  const parsed = Number(raw.trim());
  if (!Number.isFinite(parsed) || parsed < 50) return DEFAULT_HEALTH_READINESS_DB_TIMEOUT_MS;
  return Math.floor(parsed);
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
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly shutdownState?: ApiShutdownStateService
  ) {}

  @Get()
  check() {
    return {
      status: "ok",
      service: "jiangkong-api"
    };
  }

  @Get("readiness")
  async readiness() {
    if (this.shutdownState?.isDraining()) {
      throw new ServiceUnavailableException({
        status: "draining",
        service: "jiangkong-api",
        checks: {
          database: "draining"
        }
      });
    }

    try {
      await runWithTimeout(
        this.prisma.$queryRaw(Prisma.sql`SELECT 1 AS "ready"`),
        resolveReadinessDbTimeoutMs()
      );
    } catch {
      throw new ServiceUnavailableException({
        status: "not_ready",
        service: "jiangkong-api",
        checks: {
          database: "unavailable"
        }
      });
    }

    if (this.shutdownState?.isDraining()) {
      throw new ServiceUnavailableException({
        status: "draining",
        service: "jiangkong-api",
        checks: {
          database: "draining"
        }
      });
    }

    return {
      status: "ready",
      service: "jiangkong-api",
      checks: {
        database: "ok"
      }
    };
  }
}
