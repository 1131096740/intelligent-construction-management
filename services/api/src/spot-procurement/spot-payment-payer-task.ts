export function isSpotPaymentPayerTaskComplete(
  payment: {
    payerAccountKind?: string | null;
    payerCompanyEntityId: string | null;
    payerCompanyNameSnapshot: string | null;
  },
  paymentMethodCount: number
) {
  const hasPayer =
    payment.payerAccountKind === "public_cash" ||
    payment.payerAccountKind === "pending" ||
    Boolean(payment.payerCompanyEntityId && payment.payerCompanyNameSnapshot?.trim());
  return Boolean(hasPayer && paymentMethodCount > 0);
}
