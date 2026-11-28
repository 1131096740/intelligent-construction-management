/** Diagnostic failures must never replace the original business assertion. */
export async function safeFundedDiagnostic<T>(collect: () => Promise<T>): Promise<T | { diagnosticQueryFailed: true }> {
  try {
    return await collect();
  } catch {
    return { diagnosticQueryFailed: true };
  }
}
