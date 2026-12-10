import { ServiceUnavailableException } from "@nestjs/common";

export interface ConcurrencyGateOptions {
  name: string;
  maxConcurrency: number;
  maxQueueSize?: number;
  queueTimeoutMs?: number;
  busyMessage?: string;
}

export interface AcquireOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface ConcurrencyGateStats {
  active: number;
  queued: number;
  maxConcurrency: number;
  maxQueueSize: number;
}

interface QueuedWaiter {
  resolve: (release: () => void) => void;
  reject: (error: Error) => void;
  timer?: NodeJS.Timeout;
  cleanupAbort?: () => void;
  settled: boolean;
}

export function parsePositiveIntEnv(
  raw: string | undefined,
  fallback: number,
  bounds?: { min?: number; max?: number }
): number {
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    return fallback;
  }
  const min = bounds?.min ?? 1;
  const max = bounds?.max ?? Number.MAX_SAFE_INTEGER;
  return Math.min(max, Math.max(min, parsed));
}

export class ConcurrencyGate {
  private readonly name: string;
  private maxConcurrency: number;
  private maxQueueSize: number;
  private queueTimeoutMs: number;
  private busyMessage: string;
  private active = 0;
  private readonly queue: QueuedWaiter[] = [];

  constructor(options: ConcurrencyGateOptions) {
    this.name = options.name;
    this.maxConcurrency = Math.max(1, Math.floor(options.maxConcurrency));
    this.maxQueueSize = Math.max(0, Math.floor(options.maxQueueSize ?? 16));
    this.queueTimeoutMs = Math.max(0, Math.floor(options.queueTimeoutMs ?? 30_000));
    this.busyMessage = options.busyMessage ?? "当前系统处理任务较多，请稍后重试";
  }

  stats(): ConcurrencyGateStats {
    return {
      active: this.active,
      queued: this.queue.length,
      maxConcurrency: this.maxConcurrency,
      maxQueueSize: this.maxQueueSize
    };
  }

  /** Reconfigure gate limits dynamically (mainly for tests or env reloads). */
  configure(partial: Partial<Pick<ConcurrencyGateOptions, "maxConcurrency" | "maxQueueSize" | "queueTimeoutMs" | "busyMessage">>): void {
    if (partial.maxConcurrency !== undefined) {
      this.maxConcurrency = Math.max(1, Math.floor(partial.maxConcurrency));
    }
    if (partial.maxQueueSize !== undefined) {
      this.maxQueueSize = Math.max(0, Math.floor(partial.maxQueueSize));
    }
    if (partial.queueTimeoutMs !== undefined) {
      this.queueTimeoutMs = Math.max(0, Math.floor(partial.queueTimeoutMs));
    }
    if (partial.busyMessage !== undefined) {
      this.busyMessage = partial.busyMessage;
    }
    this.drainQueue();
  }

  async acquire(options: AcquireOptions = {}): Promise<() => void> {
    if (options.signal?.aborted) {
      throw new Error(`并发队列 ${this.name} 等待已取消`);
    }

    if (this.active < this.maxConcurrency) {
      this.active += 1;
      return this.createRelease();
    }

    if (this.queue.length >= this.maxQueueSize) {
      throw new ServiceUnavailableException(this.busyMessage);
    }

    const effectiveTimeoutMs = options.timeoutMs ?? this.queueTimeoutMs;

    return new Promise<() => void>((resolve, reject) => {
      const waiter: QueuedWaiter = {
        resolve,
        reject,
        settled: false
      };

      const removeFromQueue = () => {
        const index = this.queue.indexOf(waiter);
        if (index >= 0) {
          this.queue.splice(index, 1);
        }
      };

      const finishReject = (error: Error) => {
        if (waiter.settled) return;
        waiter.settled = true;
        if (waiter.timer) clearTimeout(waiter.timer);
        waiter.cleanupAbort?.();
        removeFromQueue();
        reject(error);
      };

      if (effectiveTimeoutMs > 0) {
        waiter.timer = setTimeout(() => {
          finishReject(new ServiceUnavailableException(this.busyMessage));
        }, effectiveTimeoutMs);
        waiter.timer.unref?.();
      }

      if (options.signal) {
        const onAbort = () => {
          finishReject(new Error(`并发队列 ${this.name} 等待已取消`));
        };
        options.signal.addEventListener("abort", onAbort, { once: true });
        waiter.cleanupAbort = () => options.signal?.removeEventListener("abort", onAbort);
      }

      this.queue.push(waiter);
    });
  }

  async run<T>(task: () => Promise<T>, options: AcquireOptions = {}): Promise<T> {
    const release = await this.acquire(options);
    try {
      return await task();
    } finally {
      release();
    }
  }

  private createRelease(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active = Math.max(0, this.active - 1);
      this.drainQueue();
    };
  }

  private drainQueue(): void {
    while (this.active < this.maxConcurrency && this.queue.length > 0) {
      const next = this.queue.shift();
      if (!next || next.settled) continue;
      next.settled = true;
      if (next.timer) clearTimeout(next.timer);
      next.cleanupAbort?.();
      this.active += 1;
      next.resolve(this.createRelease());
    }
  }
}

export const zipExportConcurrencyGate = new ConcurrencyGate({
  name: "zip-export",
  maxConcurrency: parsePositiveIntEnv(process.env.ZIP_EXPORT_MAX_CONCURRENCY, 2, { min: 1, max: 8 }),
  maxQueueSize: parsePositiveIntEnv(process.env.ZIP_EXPORT_MAX_QUEUE, 6, { min: 0, max: 32 }),
  queueTimeoutMs: parsePositiveIntEnv(process.env.ZIP_EXPORT_QUEUE_TIMEOUT_MS, 30_000, { min: 100, max: 120_000 }),
  busyMessage: "当前打包下载请求较多，请稍后重试"
});

export const excelExportConcurrencyGate = new ConcurrencyGate({
  name: "excel-export",
  maxConcurrency: parsePositiveIntEnv(process.env.EXCEL_EXPORT_MAX_CONCURRENCY, 2, { min: 1, max: 8 }),
  maxQueueSize: parsePositiveIntEnv(process.env.EXCEL_EXPORT_MAX_QUEUE, 6, { min: 0, max: 32 }),
  queueTimeoutMs: parsePositiveIntEnv(process.env.EXCEL_EXPORT_QUEUE_TIMEOUT_MS, 30_000, { min: 100, max: 120_000 }),
  busyMessage: "当前表格导出请求较多，请稍后重试"
});
