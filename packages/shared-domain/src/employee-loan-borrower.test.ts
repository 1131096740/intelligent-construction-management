import { describe, expect, it } from "vitest";
import {
  EMPLOYEE_LOAN_BORROWER_KINDS,
  buildEmployeeLoanBorrowerKey,
  normalizeExternalLoanBorrowerName,
  parseEmployeeLoanBorrowerKey,
  tryBuildEmployeeLoanBorrowerKey
} from "./employee-loan-borrower";

describe("employee-loan-borrower", () => {
  it("exposes supported borrower kinds", () => {
    expect(EMPLOYEE_LOAN_BORROWER_KINDS).toEqual([
      "system_user",
      "external_person"
    ]);
  });

  it("normalizes external loan borrower names consistently with contributor names", () => {
    expect(normalizeExternalLoanBorrowerName("  张\u3000\u3000三  ")).toBe("张 三");
    expect(normalizeExternalLoanBorrowerName("\u3000王\t\n 五\u3000")).toBe("王 五");
    expect(normalizeExternalLoanBorrowerName("李四")).toBe("李四");
    expect(normalizeExternalLoanBorrowerName("   \u3000 \t ")).toBe("");
    expect(normalizeExternalLoanBorrowerName(null)).toBe("");
    expect(normalizeExternalLoanBorrowerName(undefined)).toBe("");
  });

  it("is idempotent on normalized names", () => {
    const samples = [
      "  张\u3000三 ",
      "  A   B\tC  ",
      "施工队长（老王）",
      "   "
    ];
    for (const sample of samples) {
      const once = normalizeExternalLoanBorrowerName(sample);
      expect(normalizeExternalLoanBorrowerName(once)).toBe(once);
    }
  });

  it("builds system_user borrower key when userId is provided", () => {
    expect(buildEmployeeLoanBorrowerKey({ userId: " user-123 " })).toEqual({
      borrowerKind: "system_user",
      borrowerKey: "user:user-123"
    });
    expect(
      buildEmployeeLoanBorrowerKey({
        userId: "user-123",
        externalName: "张三"
      })
    ).toEqual({
      borrowerKind: "system_user",
      borrowerKey: "user:user-123"
    });
  });

  it("builds external_person borrower key when userId is absent or blank", () => {
    expect(
      buildEmployeeLoanBorrowerKey({ externalName: "  张\u3000三  " })
    ).toEqual({
      borrowerKind: "external_person",
      borrowerKey: "external:张 三",
      normalizedName: "张 三"
    });
    expect(
      buildEmployeeLoanBorrowerKey({
        userId: "   ",
        externalName: "\u3000王师傅\t "
      })
    ).toEqual({
      borrowerKind: "external_person",
      borrowerKey: "external:王师傅",
      normalizedName: "王师傅"
    });
  });

  it("throws in buildEmployeeLoanBorrowerKey and returns null in tryBuild when identity is missing", () => {
    expect(tryBuildEmployeeLoanBorrowerKey({})).toBeNull();
    expect(
      tryBuildEmployeeLoanBorrowerKey({ userId: "  ", externalName: " \u3000 " })
    ).toBeNull();
    expect(() => buildEmployeeLoanBorrowerKey({})).toThrow("借款人标识不完整");
    expect(() =>
      buildEmployeeLoanBorrowerKey({ userId: null, externalName: "   " })
    ).toThrow("借款人标识不完整");
  });

  it("parses valid canonical borrower keys and rejects malformed ones", () => {
    expect(parseEmployeeLoanBorrowerKey("user:u-42")).toEqual({
      borrowerKind: "system_user",
      userId: "u-42",
      normalizedName: null
    });
    expect(parseEmployeeLoanBorrowerKey("external:张 三")).toEqual({
      borrowerKind: "external_person",
      userId: null,
      normalizedName: "张 三"
    });
    expect(() => parseEmployeeLoanBorrowerKey("user:")).toThrow();
    expect(() => parseEmployeeLoanBorrowerKey("user: u-42")).toThrow();
    expect(() => parseEmployeeLoanBorrowerKey("external:")).toThrow();
    expect(() => parseEmployeeLoanBorrowerKey("external:张\u3000三")).toThrow();
    expect(() => parseEmployeeLoanBorrowerKey("other:foo")).toThrow();
  });
});
