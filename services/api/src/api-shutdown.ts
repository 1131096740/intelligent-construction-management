import {
  Injectable,
  Logger,
  type BeforeApplicationShutdown,
  type INestApplicationContext,
  type OnApplicationShutdown
} from "@nestjs/common";
import { shutdownPasswordCryptoWorkers } from "./auth/password-crypto";
import { sharedChromiumPool } from "./pdf/shared-chromium.service";

const PROCESS_MONITOR_INSTALLED = Symbol.for("jiangkong.api.processErrorMonitorsInstalled");

function parseDrainDelayMs(raw: string | undefined): number {
  if (!raw || !raw.trim()) return 0;
  const parsed = Number(raw.trim());
  if (!Number.isFinite(parsed) || parsed <= 0) return 0;
  return Math.min(30_000, Math.floor(parsed));
}

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

/**
 * Tracks graceful shutdown draining state for `/health/readiness`.
 *
 * When SIGTERM/SIGINT arrives, NestJS runs `beforeApplicationShutdown` BEFORE closing the HTTP
 * server and waiting for in-flight requests to finish. Flipping `draining = true` immediately
 * causes `/health/readiness` to return HTTP 503 so upstream Nginx stops sending new traffic
 * while in-flight requests complete cleanly.
 */
@Injectable()
export class ApiShutdownStateService
  implements BeforeApplicationShutdown, OnApplicationShutdown
{
  private readonly logger = new Logger(ApiShutdownStateService.name);
  private draining = false;
  private drainSignal: string | null = null;

  isDraining(): boolean {
    return this.draining;
  }

  getDrainSignal(): string | null {
    return this.drainSignal;
  }

  markDraining(signal?: string): void {
    if (!this.draining) {
      this.draining = true;
      this.drainSignal = signal ?? "shutdown";
      this.logger.log(
        `API entering graceful drain state (signal=${this.drainSignal}); /health/readiness now returns 503`
      );
    }
  }

  resetForTests(): void {
    this.draining = false;
    this.drainSignal = null;
  }

  async beforeApplicationShutdown(signal?: string): Promise<void> {
    this.markDraining(signal);
    const drainDelayMs = parseDrainDelayMs(process.env.API_SHUTDOWN_DRAIN_DELAY_MS);
    if (drainDelayMs > 0) {
      await waitMs(drainDelayMs);
    }
  }

  async onApplicationShutdown(signal?: string): Promise<void> {
    this.markDraining(signal);
    await Promise.allSettled([
      sharedChromiumPool.close({ permanent: Boolean(signal) }),
      shutdownPasswordCryptoWorkers()
    ]);
  }
}

export interface ApiShutdownAppLike
  extends Pick<INestApplicationContext, "enableShutdownHooks"> {
  get?: <TInput = unknown, TResult = TInput>(
    typeOrToken: new (...args: never[]) => TInput,
    options?: { strict?: boolean }
  ) => TResult;
}

export function installProcessErrorMonitors(logger = new Logger("ApiProcess")): boolean {
  const proc = process as NodeJS.Process & Record<symbol, boolean | undefined>;
  if (proc[PROCESS_MONITOR_INSTALLED]) {
    return false;
  }
  proc[PROCESS_MONITOR_INSTALLED] = true;

  process.on("unhandledRejection", (reason) => {
    const detail = reason instanceof Error ? reason.stack ?? reason.message : String(reason);
    logger.error(`Unhandled promise rejection: ${detail}`);
  });
  process.on("uncaughtExceptionMonitor", (error, origin) => {
    logger.error(`Uncaught exception (${origin}): ${error.stack ?? error.message}`);
  });
  return true;
}

export function configureApiShutdown(app: ApiShutdownAppLike): void {
  app.enableShutdownHooks(["SIGINT", "SIGTERM"]);
  if (!process.env.JEST_WORKER_ID) {
    installProcessErrorMonitors();
  }
}
