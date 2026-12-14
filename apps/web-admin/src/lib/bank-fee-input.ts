import { parseOptionalBankFeeAmountYuanToCents } from "@jiangkong/shared-domain";

/**
 * Parses an optional bank fee yuan string for disbursement forms.
 * Returns `undefined` when empty or zero so callers omit `bankFeeCents` (zero DB overhead).
 * Throws a user-facing Chinese error message when the input is malformed or negative.
 */
export function parseOptionalBankFeeYuanToCentsString(
  raw: string | null | undefined,
  enabled: boolean
): string | undefined {
  if (!enabled) return undefined;
  const cents = parseOptionalBankFeeAmountYuanToCents(raw, "银行手续费");
  return cents > 0n ? cents.toString() : undefined;
}
