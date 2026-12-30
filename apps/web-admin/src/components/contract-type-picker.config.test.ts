import { describe, expect, it } from "vitest";
import {
  CONTRACT_PRIMARY_CATEGORY_OPTIONS,
  OTHER_CONTRACT_SETTLEMENT_CHOICES,
  contractTypeSelectionIncompleteMessage,
  getContractPrimaryCategoryOptions,
  resolveContractTypeDisplayBadges,
  resolvePickerEmissionOnCategoryChange,
  resolvePickerStateFromModel
} from "./contract-type-picker.config";

describe("contract-type-picker.config (Handfeel B)", () => {
  it("exposes 5 primary categories without listing direct-payment as a separate top-level category", () => {
    expect(CONTRACT_PRIMARY_CATEGORY_OPTIONS.map((item) => item.value)).toEqual([
      "material_purchase",
      "equipment_rental",
      "labor_subcontract",
      "professional_subcontract",
      "other"
    ]);
    expect(OTHER_CONTRACT_SETTLEMENT_CHOICES.map((item) => item.value)).toEqual([
      "other",
      "general_direct_payment"
    ]);
    expect(
      getContractPrimaryCategoryOptions({ allowChangeSupplement: true }).map((item) => item.value)
    ).toContain("change_supplement");
  });

  it("forces an explicit choice when selecting 'other' on inside/outside contracts, and locks to 'other' on upward", () => {
    expect(resolvePickerEmissionOnCategoryChange("other", "inside")).toEqual({
      primaryCategory: "other",
      otherMode: "",
      emittedValue: ""
    });
    expect(resolvePickerEmissionOnCategoryChange("other", "outside")).toEqual({
      primaryCategory: "other",
      otherMode: "",
      emittedValue: ""
    });
    expect(resolvePickerEmissionOnCategoryChange("other", "upward")).toEqual({
      primaryCategory: "other",
      otherMode: "other",
      emittedValue: "other"
    });
    expect(resolvePickerEmissionOnCategoryChange("material_purchase", "inside")).toEqual({
      primaryCategory: "material_purchase",
      otherMode: "",
      emittedValue: "material_purchase"
    });
  });

  it("hydrates existing canonical and legacy contract type keys cleanly across relationships", () => {
    expect(resolvePickerStateFromModel("", "inside")).toEqual({
      primaryCategory: "",
      otherMode: ""
    });
    expect(resolvePickerStateFromModel("other", "inside")).toEqual({
      primaryCategory: "other",
      otherMode: "other"
    });
    expect(resolvePickerStateFromModel("general_direct_payment", "inside")).toEqual({
      primaryCategory: "other",
      otherMode: "general_direct_payment"
    });
    expect(resolvePickerStateFromModel("general_direct_payment", "upward")).toEqual({
      primaryCategory: "other",
      otherMode: "other"
    });
    expect(resolvePickerStateFromModel("general_settlement", "outside")).toEqual({
      primaryCategory: "other",
      otherMode: "other"
    });
  });

  it("resolves Handfeel B dual badges consistently for other, direct-payment, legacy direct, and upward contracts", () => {
    expect(resolveContractTypeDisplayBadges("other")).toEqual({
      categoryLabel: "其他合同",
      settlementBadge: {
        label: "需先结算后付款",
        shortLabel: "需结算",
        tone: "primary"
      },
      combinedLabel: "其他合同（需结算）"
    });
    expect(resolveContractTypeDisplayBadges("general_direct_payment")).toEqual({
      categoryLabel: "其他合同",
      settlementBadge: {
        label: "免结算·按合同直付",
        shortLabel: "免结算直付",
        tone: "warning"
      },
      combinedLabel: "其他合同（免结算直付）"
    });
    expect(
      resolveContractTypeDisplayBadges("other", { settlementMode: "direct_payment" })
    ).toEqual({
      categoryLabel: "其他合同",
      settlementBadge: {
        label: "免结算·按合同直付",
        shortLabel: "免结算直付",
        tone: "warning"
      },
      combinedLabel: "其他合同（免结算直付）"
    });
    expect(
      resolveContractTypeDisplayBadges("other", { canApplyContractDirectPayment: true })
    ).toEqual({
      categoryLabel: "其他合同",
      settlementBadge: {
        label: "免结算·按合同直付",
        shortLabel: "免结算直付",
        tone: "warning"
      },
      combinedLabel: "其他合同（免结算直付）"
    });
    expect(
      resolveContractTypeDisplayBadges("other", { relationship: "upward" })
    ).toEqual({
      categoryLabel: "其他合同",
      settlementBadge: {
        label: "对上结算",
        shortLabel: "对上结算",
        tone: "default"
      },
      combinedLabel: "其他合同（对上结算）"
    });
    expect(resolveContractTypeDisplayBadges("change_supplement")).toEqual({
      categoryLabel: "变更与补充协议",
      settlementBadge: null,
      combinedLabel: "变更与补充协议"
    });
  });

  it("reports clear incomplete messages when primary category or other settlement choice is missing", () => {
    expect(contractTypeSelectionIncompleteMessage("", "", "inside")).toBe("请先选择合同类型");
    expect(contractTypeSelectionIncompleteMessage("other", "", "inside")).toContain(
      "请明确下方付款与结算方式"
    );
    expect(contractTypeSelectionIncompleteMessage("other", "other", "inside")).toBe("");
  });
});
