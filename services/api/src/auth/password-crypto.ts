import * as bcrypt from "bcryptjs";
import { Worker } from "node:worker_threads";

interface CryptoJob {
  id: number;
  op: "compare" | "hash";
  password: string;
  hashOrRounds: string | number;
  resolve: (value: boolean | string) => void;
  reject: (reason: unknown) => void;
}

interface WorkerResponse {
  id: number;
  ok: boolean;
  result?: boolean | string;
  error?: string;
}

interface ManagedWorker {
  worker: Worker;
  busy: boolean;
  currentJob: CryptoJob | null;
  idleTimer: NodeJS.Timeout | null;
}

const WORKER_SCRIPT = `
const { parentPort, workerData } = require("node:worker_threads");
const bcrypt = require(workerData.bcryptjsPath);

parentPort.on("message", (msg) => {
  try {
    if (msg.op === "compare") {
      const matched = bcrypt.compareSync(msg.password, msg.hashOrRounds);
      parentPort.postMessage({ id: msg.id, ok: true, result: matched });
      return;
    }
    if (msg.op === "hash") {
      const hashed = bcrypt.hashSync(msg.password, msg.hashOrRounds);
      parentPort.postMessage({ id: msg.id, ok: true, result: hashed });
      return;
    }
    parentPort.postMessage({ id: msg.id, ok: false, error: "unknown_op" });
  } catch (err) {
    parentPort.postMessage({
      id: msg.id,
      ok: false,
      error: err instanceof Error ? err.message : String(err)
    });
  }
});
`;

const MAX_WORKERS = Math.max(1, Math.min(4, Number(process.env.PASSWORD_CRYPTO_WORKERS ?? 2) || 2));
const DEFAULT_IDLE_REAP_MS = process.env.JEST_WORKER_ID ? 150 : 60_000;
const IDLE_REAP_MS = Math.max(50, Number(process.env.PASSWORD_CRYPTO_IDLE_MS ?? DEFAULT_IDLE_REAP_MS) || DEFAULT_IDLE_REAP_MS);

let resolvedBcryptPath: string | null | undefined;
function getBcryptModulePath(): string | null {
  if (resolvedBcryptPath !== undefined) return resolvedBcryptPath;
  try {
    resolvedBcryptPath = require.resolve("bcryptjs");
  } catch {
    resolvedBcryptPath = null;
  }
  return resolvedBcryptPath;
}

class PasswordWorkerPool {
  private readonly workers: ManagedWorker[] = [];
  private readonly queue: CryptoJob[] = [];
  private nextJobId = 1;
  private workerBroken = false;

  private shouldUseWorkers(): boolean {
    if (this.workerBroken) return false;
    if (process.env.PASSWORD_WORKER_DISABLED === "true") return false;
    return getBcryptModulePath() !== null;
  }

  async compare(password: string, hash: string): Promise<boolean> {
    if (!this.shouldUseWorkers()) {
      return bcrypt.compare(password, hash);
    }
    try {
      const result = await this.enqueue("compare", password, hash);
      return Boolean(result);
    } catch {
      return bcrypt.compare(password, hash);
    }
  }

  async hash(password: string, rounds = 10): Promise<string> {
    if (!this.shouldUseWorkers()) {
      return bcrypt.hash(password, rounds);
    }
    try {
      const result = await this.enqueue("hash", password, rounds);
      return String(result);
    } catch {
      return bcrypt.hash(password, rounds);
    }
  }

  private enqueue(op: "compare" | "hash", password: string, hashOrRounds: string | number): Promise<boolean | string> {
    return new Promise<boolean | string>((resolve, reject) => {
      const job: CryptoJob = {
        id: this.nextJobId++,
        op,
        password,
        hashOrRounds,
        resolve,
        reject
      };
      this.queue.push(job);
      this.dispatch();
    });
  }

  private spawnWorker(): ManagedWorker | null {
    const bcryptjsPath = getBcryptModulePath();
    if (!bcryptjsPath) return null;
    try {
      const worker = new Worker(WORKER_SCRIPT, {
        eval: true,
        workerData: { bcryptjsPath }
      });
      worker.unref();
      const entry: ManagedWorker = {
        worker,
        busy: false,
        currentJob: null,
        idleTimer: null
      };

      worker.on("message", (msg: WorkerResponse) => {
        const job = entry.currentJob;
        entry.currentJob = null;
        entry.busy = false;
        if (job && job.id === msg.id) {
          if (msg.ok) {
            job.resolve(msg.result as boolean | string);
          } else {
            job.reject(new Error(msg.error ?? "password_worker_error"));
          }
        }
        if (this.queue.length > 0) {
          this.dispatch();
        } else {
          this.scheduleIdleReap(entry);
        }
      });

      const handleFailure = (error: unknown) => {
        if (entry.idleTimer) {
          clearTimeout(entry.idleTimer);
          entry.idleTimer = null;
        }
        const idx = this.workers.indexOf(entry);
        if (idx >= 0) this.workers.splice(idx, 1);
        const job = entry.currentJob;
        entry.currentJob = null;
        entry.busy = false;
        if (job) {
          job.reject(error instanceof Error ? error : new Error(String(error)));
        }
        this.dispatch();
      };

      worker.on("error", handleFailure);
      worker.on("exit", (code) => {
        if (code !== 0) {
          handleFailure(new Error(`password_worker_exited:${code}`));
        } else {
          const idx = this.workers.indexOf(entry);
          if (idx >= 0) this.workers.splice(idx, 1);
        }
      });

      this.workers.push(entry);
      return entry;
    } catch {
      this.workerBroken = true;
      return null;
    }
  }

  private scheduleIdleReap(entry: ManagedWorker): void {
    if (entry.idleTimer) clearTimeout(entry.idleTimer);
    entry.idleTimer = setTimeout(() => {
      entry.idleTimer = null;
      if (!entry.busy && !entry.currentJob) {
        const idx = this.workers.indexOf(entry);
        if (idx >= 0) this.workers.splice(idx, 1);
        void entry.worker.terminate().catch(() => undefined);
      }
    }, IDLE_REAP_MS);
    entry.idleTimer.unref?.();
  }

  private dispatch(): void {
    while (this.queue.length > 0) {
      let target = this.workers.find((w) => !w.busy);
      if (!target && this.workers.length < MAX_WORKERS) {
        target = this.spawnWorker() ?? undefined;
      }
      if (!target) {
        if (this.workerBroken) {
          const pending = this.queue.splice(0, this.queue.length);
          for (const job of pending) {
            job.reject(new Error("password_worker_unavailable"));
          }
        }
        return;
      }
      const job = this.queue.shift()!;
      if (target.idleTimer) {
        clearTimeout(target.idleTimer);
        target.idleTimer = null;
      }
      target.busy = true;
      target.currentJob = job;
      target.worker.postMessage({
        id: job.id,
        op: job.op,
        password: job.password,
        hashOrRounds: job.hashOrRounds
      });
    }
  }

  async shutdown(): Promise<void> {
    const activeWorkers = this.workers.splice(0, this.workers.length);
    for (const entry of activeWorkers) {
      if (entry.idleTimer) {
        clearTimeout(entry.idleTimer);
        entry.idleTimer = null;
      }
      await entry.worker.terminate().catch(() => undefined);
    }
  }
}

const passwordWorkerPool = new PasswordWorkerPool();

export function bcryptCompareAsync(password: string, hash: string): Promise<boolean> {
  return passwordWorkerPool.compare(password, hash);
}

export function bcryptHashAsync(password: string, rounds = 10): Promise<string> {
  return passwordWorkerPool.hash(password, rounds);
}

export function shutdownPasswordCryptoWorkers(): Promise<void> {
  return passwordWorkerPool.shutdown();
}

export interface PasswordConfirmationPersistenceLike {
  user: {
    findUnique(args: { where: { id: string } }): Promise<{ isActive: boolean; passwordHash: string | null } | null>;
  };
}

export interface PasswordConfirmationServiceLike {
  preparePasswordConfirmation?(userId: string, password: string): Promise<{ passwordHash: string }>;
  assertConfirmedPasswordInTransaction?(
    persistence: PasswordConfirmationPersistenceLike,
    userId: string,
    verifiedPasswordHash: string
  ): Promise<{ ok: true }>;
  confirmPassword(userId: string, password: string, persistence?: unknown): Promise<unknown>;
}

/**
 * Runs bcrypt password verification OUTSIDE any DB transaction (off-thread worker) while
 * deferring failure until the exact authorization point inside the transaction so existing
 * business/permission/replay error precedence stays 100% intact.
 *
 * Inside the transaction, re-checks `user.isActive && user.passwordHash === verifiedHash`
 * using `tx` (zero bcrypt CPU inside DB locks, zero pool self-deadlock).
 */
export async function prepareDeferredOutOfTxPasswordCheck(
  auth: PasswordConfirmationServiceLike,
  userId: string,
  password: string,
  options: { passTxToLegacyMock?: boolean } = {}
): Promise<(tx: PasswordConfirmationPersistenceLike) => Promise<void>> {
  if (
    typeof auth.preparePasswordConfirmation === "function" &&
    typeof auth.assertConfirmedPasswordInTransaction === "function"
  ) {
    let verifiedHash: string | null = null;
    let deferredError: unknown = null;
    try {
      const prepared = await auth.preparePasswordConfirmation(userId, password);
      verifiedHash = prepared.passwordHash;
    } catch (error) {
      deferredError = error;
    }
    return async (tx) => {
      if (deferredError !== null) {
        throw deferredError;
      }
      await auth.assertConfirmedPasswordInTransaction!(tx, userId, verifiedHash!);
    };
  }

  return async (tx) => {
    if (options.passTxToLegacyMock) {
      await auth.confirmPassword(userId, password, tx);
    } else {
      await auth.confirmPassword(userId, password);
    }
  };
}
