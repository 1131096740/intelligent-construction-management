export function normalizePaymentAgreementText(
  value: string | null | undefined
): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function resolveContractPaymentAgreementText(
  version?: { paymentAgreementText?: string | null } | null,
  terms?: { originalText?: string | null } | null
): string | null {
  if (
    typeof version?.paymentAgreementText === "string" &&
    version.paymentAgreementText.trim().length > 0
  ) {
    return version.paymentAgreementText;
  }
  if (
    typeof terms?.originalText === "string" &&
    terms.originalText.trim().length > 0
  ) {
    return terms.originalText;
  }
  return null;
}
