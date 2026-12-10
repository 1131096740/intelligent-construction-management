import { describe, expect, it } from "vitest";
import {
  CONTRACT_PRICING_MODE_OPTIONS,
  FIXED_CONTRACT_PRICING_MODE_OPTIONS,
  UNCAPPED_PRICING_MODE,
  pricingModeToAmountNature,
  resolvePricingModeValue
} from "./contract-pricing-mode";

describe("contract-pricing-mode", () => {
  it("exposes the unified 4-option pricing mode list", () => {
    expect(CONTRACT_PRICING_MODE_OPTIONS.map((item) => item.value)).toEqual([
      "固定总价",
      "固定单价",
      "暂定总价",
      "无固定总价（按实结算）"
    ]);
    expect(FIXED_CONTRACT_PRICING_MODE_OPTIONS.map((item) => item.value)).toEqual([
      "固定总价",
      "固定单价",
      "暂定总价"
    ]);
  });

  it("maps the 4th option to uncapped and all other options to fixed", () => {
    expect(pricingModeToAmountNature(UNCAPPED_PRICING_MODE)).toBe("uncapped");
    expect(pricingModeToAmountNature("固定总价")).toBe("fixed");
    expect(pricingModeToAmountNature("固定单价")).toBe("fixed");
    expect(pricingModeToAmountNature("暂定总价")).toBe("fixed");
    expect(pricingModeToAmountNature("")).toBe("fixed");
    expect(pricingModeToAmountNature(undefined)).toBe("fixed");
  });

  it("resolves display pricingMode from existing amountNature and legacy pricingMode values", () => {
    expect(resolvePricingModeValue("固定单价", "uncapped")).toBe(UNCAPPED_PRICING_MODE);
    expect(resolvePricingModeValue("", "uncapped", "固定总价")).toBe(UNCAPPED_PRICING_MODE);
    expect(resolvePricingModeValue("暂定总价", "fixed", "固定总价")).toBe("暂定总价");
    expect(resolvePricingModeValue(UNCAPPED_PRICING_MODE, "fixed", "固定总价")).toBe("固定总价");
    expect(resolvePricingModeValue("", "fixed")).toBe("");
    expect(resolvePricingModeValue("", "fixed", "固定总价")).toBe("固定总价");
  });
});
