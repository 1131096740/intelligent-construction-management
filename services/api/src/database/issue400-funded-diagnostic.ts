/** Diagnostic failures must never replace the original business assertion. */
export async function safeFundedDiagnostic<T>(collect: () => Promise<T>): Promise<T | { diagnosticQueryFailed: true }> {
  try {
    return await collect();
  } catch {
    return { diagnosticQueryFailed: true };
  }
}

export function fundedDiagnosticStage(amount: string): { expectedLedger: string; comparePrevious: boolean } {
  if (amount === "6000") return { expectedLedger: "140.0000", comparePrevious: false };
  if (amount === "8000") return { expectedLedger: "120.0000", comparePrevious: true };
  throw new Error("未知的合成诊断阶段");
}

export function fundedCorrectionState(row: { status: string } | null): "missing" | "pending" | "confirmed" | "other" {
  if (!row) return "missing";
  if (row.status === "pending_confirm") return "pending";
  if (row.status === "confirmed") return "confirmed";
  return "other";
}

export function fundedTransactionCommand(query: string): "BEGIN" | "COMMIT" | "ROLLBACK" | undefined {
  const text = query.trim().toUpperCase();
  if (/^BEGIN(?:\s+ISOLATION\s+LEVEL\s+(?:SERIALIZABLE|REPEATABLE\s+READ|READ\s+COMMITTED))?;?$/u.test(text)) return "BEGIN";
  if (/^COMMIT;?$/u.test(text)) return "COMMIT";
  if (/^ROLLBACK;?$/u.test(text)) return "ROLLBACK";
  return undefined;
}

export function fundedExceptionCategory(error: unknown): "PRISMA_KNOWN" | "PRISMA_UNKNOWN" | "OTHER" {
  if (error instanceof Error && error.name === "PrismaClientKnownRequestError") return "PRISMA_KNOWN";
  if (error instanceof Error && error.name === "PrismaClientUnknownRequestError") return "PRISMA_UNKNOWN";
  return "OTHER";
}

export function fundedTransactionStatus(value: unknown): "committed" | "aborted" | "in_progress" | "unknown" {
  if (value === "committed" || value === "aborted") return value;
  if (value === "in progress") return "in_progress";
  return "unknown";
}

export function withFundedConfirmationBarrier<T extends object>(tx: T, onLock: () => Promise<void>): T {
  return new Proxy(tx, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (property !== "$queryRaw") return value;
      return async (...args: unknown[]) => {
        const statement = args[0] as { sql?: unknown } | undefined;
        if (statement?.sql === 'SELECT "id" FROM "PaymentExecutionCorrection" WHERE "id" = ? FOR UPDATE') await onLock();
        return (value as (...values: unknown[]) => unknown).apply(target, args);
      };
    }
  });
}
