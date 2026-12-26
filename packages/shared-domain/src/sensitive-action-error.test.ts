import { describe, expect, it } from "vitest";
import {
  PASSWORD_FIELD_ERROR_CODES,
  SENSITIVE_ACTION_ERROR_CODES,
  isPasswordFieldErrorCode
} from "./sensitive-action-error";

describe("sensitive action error codes", () => {
  it("freezes password confirmation error codes and matches only known password field codes", () => {
    expect(SENSITIVE_ACTION_ERROR_CODES).toEqual({
      INVALID_CONFIRMATION_PASSWORD: "INVALID_CONFIRMATION_PASSWORD",
      PASSWORD_CONFIRMATION_TOO_LONG: "PASSWORD_CONFIRMATION_TOO_LONG",
      PASSWORD_CONFIRMATION_RATE_LIMITED: "PASSWORD_CONFIRMATION_RATE_LIMITED"
    });
    expect(PASSWORD_FIELD_ERROR_CODES).toEqual([
      "INVALID_CONFIRMATION_PASSWORD",
      "PASSWORD_CONFIRMATION_TOO_LONG",
      "PASSWORD_CONFIRMATION_RATE_LIMITED"
    ]);
    for (const code of PASSWORD_FIELD_ERROR_CODES) {
      expect(isPasswordFieldErrorCode(code)).toBe(true);
    }
    expect(isPasswordFieldErrorCode("CONFLICT")).toBe(false);
    expect(isPasswordFieldErrorCode("")).toBe(false);
    expect(isPasswordFieldErrorCode(null)).toBe(false);
    expect(isPasswordFieldErrorCode(undefined)).toBe(false);
  });
});
