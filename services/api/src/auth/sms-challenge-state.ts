export const SMS_DELIVERY_STATUSES = ["sending", "delivered", "failed"] as const;

export type SmsDeliveryStatus = (typeof SMS_DELIVERY_STATUSES)[number];

export const SMS_DELIVERY_TRANSITIONS: Readonly<
  Record<SmsDeliveryStatus, readonly SmsDeliveryStatus[]>
> = Object.freeze({
  sending: Object.freeze(["delivered", "failed"] as const),
  delivered: Object.freeze([] as const),
  failed: Object.freeze([] as const)
});

export interface SmsChallengeDeliveryFields {
  delivered?: boolean | null;
  deliveryStatus?: string | null;
}

export function isSmsDeliveryStatus(value: unknown): value is SmsDeliveryStatus {
  return value === "sending" || value === "delivered" || value === "failed";
}

export function canTransitionSmsDeliveryStatus(
  from: SmsDeliveryStatus,
  to: SmsDeliveryStatus
): boolean {
  return SMS_DELIVERY_TRANSITIONS[from].includes(to);
}

export function assertSmsDeliveryTransition(
  from: SmsDeliveryStatus,
  to: SmsDeliveryStatus
): void {
  if (!canTransitionSmsDeliveryStatus(from, to)) {
    throw new Error(`Illegal SmsChallenge delivery transition: ${from} -> ${to}`);
  }
}

/**
 * Resolves the effective delivery state of an SmsChallenge row.
 * - Valid explicit `deliveryStatus` is authoritative.
 * - Unknown/corrupted non-null `deliveryStatus` fails closed to `"failed"`.
 * - Legacy/mocked rows omitting `deliveryStatus` fall back to `delivered ? "delivered" : "failed"`.
 */
export function resolveSmsDeliveryStatus(
  row: SmsChallengeDeliveryFields | null | undefined
): SmsDeliveryStatus {
  if (!row) return "failed";
  if (row.deliveryStatus !== undefined && row.deliveryStatus !== null) {
    return isSmsDeliveryStatus(row.deliveryStatus) ? row.deliveryStatus : "failed";
  }
  return row.delivered ? "delivered" : "failed";
}

/**
 * Whether an SmsChallenge in this delivery state is eligible for code verification.
 * - `"delivered"`: normal completed gateway dispatch.
 * - `"sending"`: gateway dispatch may have succeeded while the post-send DB mark failed or crashed;
 *   a user presenting the genuine HMAC-verified code within TTL and attempt limits recovers cleanly.
 * - `"failed"`: gateway dispatch explicitly failed; never verifiable even with the real code.
 */
export function isSmsDeliveryVerifiable(status: SmsDeliveryStatus): boolean {
  return status === "delivered" || status === "sending";
}

export function buildSmsDeliveryStateData(status: SmsDeliveryStatus): {
  delivered: boolean;
  deliveryStatus: SmsDeliveryStatus;
} {
  return {
    delivered: status === "delivered",
    deliveryStatus: status
  };
}
