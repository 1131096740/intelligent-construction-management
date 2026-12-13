import { timingSafeEqual } from "node:crypto";

/**
 * Constant-time equality comparison for token, lease, and recovery-code digests.
 * Rejects missing or empty values before comparing UTF-8 byte lengths.
 */
export function timingSafeDigestEqual(
  left: string | null | undefined,
  right: string | null | undefined
): boolean {
  if (typeof left !== "string" || typeof right !== "string" || !left || !right) {
    return false;
  }

  const leftBytes = Buffer.from(left, "utf8");
  const rightBytes = Buffer.from(right, "utf8");
  if (leftBytes.length !== rightBytes.length) {
    return false;
  }

  return timingSafeEqual(leftBytes, rightBytes);
}
