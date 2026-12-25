import { describe, expect, it } from "vitest";
import {
  BUSINESS_PARTY_CATEGORIES,
  businessPartyCategoryForContractType,
  businessPartyCategoryLabel,
  mergeBusinessPartyCategories
} from "./business-party-category";

describe("business party categories", () => {
  it("maps every downstream contract type to the confirmed Chinese partner category", () => {
    expect(businessPartyCategoryForContractType("material_purchase")).toBe("material_supplier");
    expect(businessPartyCategoryForContractType("equipment_rental")).toBe("equipment_lessor");
    expect(businessPartyCategoryForContractType("labor_subcontract")).toBe("labor_subcontractor");
    expect(businessPartyCategoryForContractType("professional_subcontract")).toBe(
      "professional_subcontractor"
    );
    expect(businessPartyCategoryForContractType("generic")).toBe("general_partner");
    expect(businessPartyCategoryForContractType("other")).toBe("general_partner");
    expect(businessPartyCategoryForContractType("general_settlement")).toBe("general_partner");
    expect(businessPartyCategoryForContractType("general_direct_payment")).toBe("general_partner");
    expect(businessPartyCategoryForContractType(null)).toBe("general_partner");
  });

  it("exposes clear Chinese labels for every category and falls back to plain Chinese for unknown values", () => {
    expect(BUSINESS_PARTY_CATEGORIES.map(businessPartyCategoryLabel)).toEqual([
      "材料供应商",
      "机械设备租赁商",
      "劳务分包单位",
      "专业分包单位",
      "通用合作单位"
    ]);
    expect(businessPartyCategoryLabel("unknown_category")).toBe("其他合作单位");
    expect(businessPartyCategoryLabel("")).toBe("其他合作单位");
  });

  it("merges categories append-only without overwriting existing tags or creating duplicates", () => {
    expect(
      mergeBusinessPartyCategories(
        ["labor_subcontractor", "material_supplier"],
        ["material_supplier", "equipment_lessor", "unknown_tag"]
      )
    ).toEqual(["material_supplier", "equipment_lessor", "labor_subcontractor"]);
  });
});
