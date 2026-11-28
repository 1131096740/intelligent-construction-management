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
