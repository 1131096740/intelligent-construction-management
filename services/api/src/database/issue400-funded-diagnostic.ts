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
