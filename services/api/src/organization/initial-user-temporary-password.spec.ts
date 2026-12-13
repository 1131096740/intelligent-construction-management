import {
  createOneTimeTemporaryPassword,
  generateOneTimeTemporaryPassword,
  TEMPORARY_PASSWORD_TTL_MS
} from "./initial-user-temporary-password";

describe("one-time random initial temporary password", () => {
  it("generates high-entropy URL-safe passwords compliant with 8..72 byte policy without whitespace", () => {
    const generated = new Set<string>();
    for (let i = 0; i < 100; i++) {
      const password = generateOneTimeTemporaryPassword();
      expect(password).toMatch(/^[A-Za-z0-9_-]{16,20}$/u);
      expect(Buffer.byteLength(password, "utf8")).toBeGreaterThanOrEqual(16);
      expect(Buffer.byteLength(password, "utf8")).toBeLessThanOrEqual(72);
      expect(/\s/u.test(password)).toBe(false);
      generated.add(password);
    }
    expect(generated.size).toBe(100);
  });

  it("ignores any legacy static INITIAL_USER_TEMPORARY_PASSWORD env var and sets a 24h expiry", () => {
    const previous = process.env.INITIAL_USER_TEMPORARY_PASSWORD;
    process.env.INITIAL_USER_TEMPORARY_PASSWORD = "legacy-static-password";
    try {
      const now = 1_700_000_000_000;
      const result = createOneTimeTemporaryPassword(now);
      expect(result.temporaryPassword).not.toBe("legacy-static-password");
      expect(result.temporaryPassword).toMatch(/^[A-Za-z0-9_-]{16,20}$/u);
      expect(result.temporaryPasswordExpiresAt.getTime()).toBe(now + TEMPORARY_PASSWORD_TTL_MS);
    } finally {
      if (previous === undefined) delete process.env.INITIAL_USER_TEMPORARY_PASSWORD;
      else process.env.INITIAL_USER_TEMPORARY_PASSWORD = previous;
    }
  });
});
