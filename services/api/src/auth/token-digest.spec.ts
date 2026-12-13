import { createHash } from "node:crypto";
import { timingSafeDigestEqual } from "./token-digest";

describe("timingSafeDigestEqual", () => {
  it("returns true for identical non-empty digests", () => {
    const left = createHash("sha256").update("lease-token-1").digest("hex");
    const right = createHash("sha256").update("lease-token-1").digest("hex");
    expect(timingSafeDigestEqual(left, right)).toBe(true);
  });

  it("returns false for different digests, length mismatches, or nullish/empty inputs", () => {
    const digest = createHash("sha256").update("lease-token-1").digest("hex");
    const other = createHash("sha256").update("lease-token-2").digest("hex");

    expect(timingSafeDigestEqual(digest, other)).toBe(false);
    expect(timingSafeDigestEqual(digest, digest.slice(0, -2))).toBe(false);
    expect(timingSafeDigestEqual("", "")).toBe(false);
    expect(timingSafeDigestEqual(null, null)).toBe(false);
    expect(timingSafeDigestEqual(undefined, digest)).toBe(false);
    expect(timingSafeDigestEqual(digest, null)).toBe(false);
  });
});
