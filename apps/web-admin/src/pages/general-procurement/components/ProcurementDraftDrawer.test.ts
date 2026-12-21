import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const drawerSource = readFileSync(
  new URL("./ProcurementDraftDrawer.vue", import.meta.url),
  "utf8"
);

function extractValidator() {
  const match = drawerSource.match(/function validatePositiveEstimate\(raw: string\): string \{[\s\S]*?\n\}/u);
  if (!match) {
    throw new Error("Could not locate validatePositiveEstimate in ProcurementDraftDrawer.vue");
  }
  const jsSource = match[0]
    .replace("(raw: string): string", "(raw)");
  return new Function(`${jsSource}; return validatePositiveEstimate;`)() as (raw: string) => string;
}

describe("ProcurementDraftDrawer estimate validation", () => {
  it("allows blank, zero, and up to 4 decimals matching backend nonnegative rule", () => {
    const validate = extractValidator();

    expect(validate("")).toBe("");
    expect(validate("   ")).toBe("");
    expect(validate("0")).toBe("");
    expect(validate("0.00")).toBe("");
    expect(validate("0.0000")).toBe("");
    expect(validate("12.3456")).toBe("");

    expect(validate("-1")).not.toBe("");
    expect(validate("1.23456")).not.toBe("");
    expect(validate("01")).not.toBe("");
    expect(validate("abc")).not.toBe("");
  });
});
