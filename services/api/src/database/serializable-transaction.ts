import { ConflictException, HttpException } from "@nestjs/common";
import { Prisma } from "@prisma/client";

export const DEFAULT_SERIALIZATION_CONFLICT_MESSAGE =
  "当前数据正在被其他操作并发修改，请刷新后重试";

export interface SerializableTransactionClientLike {
  $transaction<T>(
    fn: (tx: Prisma.TransactionClient) => Promise<T>,
    options?: {
      maxWait?: number;
      timeout?: number;
      isolationLevel?: Prisma.TransactionIsolationLevel;
    }
  ): Promise<T>;
  $connect?: unknown;
}

export interface SerializableRetryOptions {
  /** Optional operation label for diagnostics/observability. */
  label?: string;
  /** Maximum total attempts including the initial run. Defaults to 3 (bounded 1..5). */
  maxAttempts?: number;
  /** Base backoff delay in ms (exponential with jitter). Defaults to 25ms. */
  baseDelayMs?: number;
  /** Explicit Prisma transaction timeout in ms (e.g. 20_000 for bulk writes). */
  timeout?: number;
  /** Explicit Prisma pool maxWait in ms. */
  maxWait?: number;
  /** User-facing Chinese ConflictException message when retries are exhausted. */
  conflictMessage?: string;
  /** If true, rethrows the raw serialization error on exhaustion so caller's custom mapper runs. */
  rethrowRawOnExhausted?: boolean;
  /** Injectable sleep for deterministic unit tests. */
  sleep?: (ms: number) => Promise<void>;
  /** Injectable RNG [0,1) for deterministic jitter tests. */
  random?: () => number;
}

export interface ReadOnlyTransactionOptions {
  timeout?: number;
  maxWait?: number;
}

function readStringProperty(value: unknown, key: string): string | undefined {
  if (!value || typeof value !== "object" || !(key in value)) return undefined;
  const prop = (value as Record<string, unknown>)[key];
  return typeof prop === "string" ? prop : undefined;
}

function readObjectProperty(value: unknown, key: string): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || !(key in value)) return undefined;
  const prop = (value as Record<string, unknown>)[key];
  return prop && typeof prop === "object" ? (prop as Record<string, unknown>) : undefined;
}

/**
 * Detects PostgreSQL serialization/deadlock failures surfaced through Prisma:
 * - Prisma `P2034` (write conflict or deadlock)
 * - Prisma `P2010` raw query with SQLSTATE `40001` (serialization_failure) or `40P01` (deadlock_detected)
 * - Direct SQLSTATE `40001` / `40P01` on the error or nested `cause` chain.
 */
export function isSerializationConflictError(error: unknown, depth = 0): boolean {
  if (!error || typeof error !== "object" || depth > 4) {
    return false;
  }
  if (error instanceof HttpException) {
    return false;
  }

  const code = readStringProperty(error, "code");
  if (code === "P2034" || code === "40001" || code === "40P01") {
    return true;
  }

  const meta = readObjectProperty(error, "meta");
  if (meta) {
    const metaCode = readStringProperty(meta, "code");
    const dbCode = readStringProperty(meta, "databaseCode");
    if (
      metaCode === "40001" ||
      metaCode === "40P01" ||
      dbCode === "40001" ||
      dbCode === "40P01"
    ) {
      return true;
    }
  }

  const cause = (error as { cause?: unknown }).cause;
  if (cause && cause !== error) {
    return isSerializationConflictError(cause, depth + 1);
  }
  return false;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

/**
 * Runs a Prisma `Serializable` write transaction with bounded exponential-backoff + jitter retries
 * on `P2034` / PostgreSQL `40001` / `40P01` conflicts.
 *
 * IMPORTANT: `work` MUST contain only DB operations (no external COS uploads, SMS, or emails)
 * so retries are strictly side-effect-safe.
 */
export async function withSerializableRetry<T>(
  prisma: SerializableTransactionClientLike,
  work: (tx: Prisma.TransactionClient) => Promise<T>,
  options: SerializableRetryOptions = {}
): Promise<T> {
  const maxAttempts = Math.min(5, Math.max(1, Math.floor(options.maxAttempts ?? 3)));
  const baseDelayMs = Math.max(0, Math.floor(options.baseDelayMs ?? 25));
  const sleep = options.sleep ?? defaultSleep;
  const random = options.random ?? Math.random;

  const txOptions: {
    isolationLevel: Prisma.TransactionIsolationLevel;
    timeout?: number;
    maxWait?: number;
  } = {
    isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
    ...(options.timeout !== undefined ? { timeout: options.timeout } : {}),
    ...(options.maxWait !== undefined ? { maxWait: options.maxWait } : {})
  };

  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await prisma.$transaction(work, txOptions);
    } catch (error) {
      if (!isSerializationConflictError(error)) {
        throw error;
      }
      lastError = error;
      if (attempt >= maxAttempts) {
        break;
      }
      if (baseDelayMs > 0) {
        const exp = baseDelayMs * 2 ** (attempt - 1);
        const jitter = Math.floor(random() * baseDelayMs);
        await sleep(exp + jitter);
      }
    }
  }

  if (options.rethrowRawOnExhausted) {
    throw lastError;
  }
  throw new ConflictException(options.conflictMessage ?? DEFAULT_SERIALIZATION_CONFLICT_MESSAGE);
}

/**
 * Runs a genuinely read-only multi-query snapshot under `RepeatableRead` + `SET TRANSACTION READ ONLY`
 * (eliminating Serializable SIREAD predicate-lock overhead while keeping consistent snapshot reads).
 */
export function runReadOnlyTransaction<T>(
  prisma: SerializableTransactionClientLike,
  work: (tx: Prisma.TransactionClient) => Promise<T>,
  options: ReadOnlyTransactionOptions = {}
): Promise<T> {
  const isRealPrismaClient = typeof prisma.$connect === "function";
  return prisma.$transaction(
    async (tx) => {
      if (isRealPrismaClient && typeof tx.$executeRaw === "function") {
        await tx.$executeRaw(Prisma.sql`SET TRANSACTION READ ONLY`);
      }
      return work(tx);
    },
    {
      isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
      ...(options.timeout !== undefined ? { timeout: options.timeout } : {}),
      ...(options.maxWait !== undefined ? { maxWait: options.maxWait } : {})
    }
  );
}
