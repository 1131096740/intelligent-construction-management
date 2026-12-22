import { describe, expect, it } from "vitest";
import {
  CANONICAL_CONTRACT_TYPE_KEYS,
  CANONICAL_CONTRACT_TYPE_LABELS,
  CANONICAL_CONTRACT_TYPE_SHORT_LABELS,
  DIRECT_PAYMENT_CONTRACT_TYPE_KEYS,
  SETTLEMENT_REQUIRED_CONTRACT_TYPE_KEYS,
  UPWARD_CONTRACT_TYPE_KEYS,
  canonicalContractTypeLabel,
  contractSettlementModeLabel,
  directPaymentAmountNature,
  isCanonicalContractTypeKey,
  isDirectPaymentContract,
  isSettlementRequiredContract,
  isUpwardContractTypeKey,
  normalizeContractTypeKey,
  suggestedContractSettlementMode
} from "./contract-settlement-mode";

describe("contract settlement mode and canonical contract types", () => {
  it("freezes canonical 6-key, settlement-required 5-key, upward 5-key, and direct-payment catalogs", () => {
    expect(CANONICAL_CONTRACT_TYPE_KEYS).toEqual([
      "material_purchase",
      "equipment_rental",
      "labor_subcontract",
      "professional_subcontract",
      "other",
      "general_direct_payment"
    ]);
    expect(SETTLEMENT_REQUIRED_CONTRACT_TYPE_KEYS).toEqual([
      "material_purchase",
      "equipment_rental",
      "labor_subcontract",
      "professional_subcontract",
      "other"
    ]);
    expect(UPWARD_CONTRACT_TYPE_KEYS).toEqual([
      "material_purchase",
      "equipment_rental",
      "labor_subcontract",
      "professional_subcontract",
      "other"
    ]);
    expect(DIRECT_PAYMENT_CONTRACT_TYPE_KEYS).toEqual(["general_direct_payment"]);
    expect(isCanonicalContractTypeKey("other")).toBe(true);
    expect(isCanonicalContractTypeKey("general_direct_payment")).toBe(true);
    expect(isCanonicalContractTypeKey("general_settlement")).toBe(false);
    expect(isUpwardContractTypeKey("other")).toBe(true);
    expect(isUpwardContractTypeKey("general_direct_payment")).toBe(false);
  });

  it("suggests direct payment for general_direct_payment and legacy generic_contract without bill, and settlement_required for other", () => {
    expect(suggestedContractSettlementMode({
      contractTypeKey: "general_direct_payment",
      hasBill: false
    })).toBe("direct_payment");
    expect(suggestedContractSettlementMode({
      contractTypeKey: "general_direct_payment",
      hasBill: true
    })).toBe("direct_payment");
    expect(suggestedContractSettlementMode({
      contractTypeKey: "other",
      hasBill: false
    })).toBe("settlement_required");
    expect(suggestedContractSettlementMode({
      contractTypeKey: "general_settlement",
      hasBill: false
    })).toBe("settlement_required");
    expect(suggestedContractSettlementMode({
      contractTypeKey: "generic_contract",
      hasBill: false
    })).toBe("direct_payment");
    expect(suggestedContractSettlementMode({
      contractTypeKey: "generic_contract",
      hasBill: true
    })).toBe("settlement_required");
    expect(suggestedContractSettlementMode({
      contractTypeKey: "material_purchase",
      hasBill: false
    })).toBe("settlement_required");
  });

  it("evaluates settlementMode first for direct-payment vs settlement-required classification (legacy zero-mutation safety)", () => {
    // Legacy inside/takeover rows stored as other/generic_contract + settlementMode=direct_payment stay direct-payment
    expect(isDirectPaymentContract("other", "direct_payment")).toBe(true);
    expect(isSettlementRequiredContract("other", "direct_payment")).toBe(false);
    expect(isDirectPaymentContract("generic_contract", "direct_payment")).toBe(true);
    expect(isSettlementRequiredContract("generic_contract", "direct_payment")).toBe(false);

    // New other + settlementMode=settlement_required (and legacy generic_contract confirmed settlement_required)
    expect(isDirectPaymentContract("other", "settlement_required")).toBe(false);
    expect(isSettlementRequiredContract("other", "settlement_required")).toBe(true);
    expect(isDirectPaymentContract("generic_contract", "settlement_required")).toBe(false);
    expect(isSettlementRequiredContract("generic_contract", "settlement_required")).toBe(true);

    // Outside / upward contracts without ContractVersion.settlementMode
    expect(isDirectPaymentContract("general_direct_payment")).toBe(true);
    expect(isSettlementRequiredContract("general_direct_payment")).toBe(false);
    expect(isDirectPaymentContract("direct_payment")).toBe(true);
    expect(isSettlementRequiredContract("direct_payment")).toBe(false);
    expect(isDirectPaymentContract("other")).toBe(false);
    expect(isSettlementRequiredContract("other")).toBe(true);
    expect(isDirectPaymentContract("general_settlement")).toBe(false);
    expect(isSettlementRequiredContract("general_settlement")).toBe(true);
    expect(isDirectPaymentContract("material_purchase")).toBe(false);
    expect(isSettlementRequiredContract("material_purchase")).toBe(true);

    // Unknown or empty values are neither direct-payment nor settlement-required
    expect(isDirectPaymentContract(null)).toBe(false);
    expect(isSettlementRequiredContract(null)).toBe(false);
    expect(isSettlementRequiredContract("generic_contract", null)).toBe(false);
    expect(isSettlementRequiredContract("change_supplement", "settlement_required")).toBe(false);
  });

  it("normalizes canonical and legacy keys across inside, outside, and upward relationships", () => {
    expect(normalizeContractTypeKey("material_purchase")).toBe("material_purchase");
    expect(normalizeContractTypeKey("general_settlement")).toBe("other");
    expect(normalizeContractTypeKey("generic_contract")).toBe("other");
    expect(normalizeContractTypeKey("generic")).toBe("other");
    expect(normalizeContractTypeKey("other")).toBe("other");
    expect(normalizeContractTypeKey("general_direct_payment")).toBe("general_direct_payment");
    expect(normalizeContractTypeKey("direct_payment")).toBe("general_direct_payment");

    // Inside/outside legacy with explicit settlementMode="direct_payment" stays direct-payment
    expect(
      normalizeContractTypeKey("other", { settlementMode: "direct_payment", relationship: "inside" })
    ).toBe("general_direct_payment");
    expect(
      normalizeContractTypeKey("generic_contract", { settlementMode: "direct_payment", relationship: "outside" })
    ).toBe("general_direct_payment");

    // Inside/outside with settlementMode="settlement_required" resolves to other
    expect(
      normalizeContractTypeKey("other", { settlementMode: "settlement_required", relationship: "inside" })
    ).toBe("other");
    expect(
      normalizeContractTypeKey("generic_contract", { settlementMode: "settlement_required", relationship: "inside" })
    ).toBe("other");

    // Upward legacy always resolves generic/other to "other" and strictly rejects direct-payment
    expect(
      normalizeContractTypeKey("other", { settlementMode: "direct_payment", relationship: "upward" })
    ).toBe("other");
    expect(
      normalizeContractTypeKey("generic_contract", { relationship: "upward" })
    ).toBe("other");
    expect(
      normalizeContractTypeKey("general_direct_payment", { relationship: "upward" })
    ).toBeNull();
    expect(
      normalizeContractTypeKey("direct_payment", { relationship: "upward" })
    ).toBeNull();

    // Unknown/blank
    expect(normalizeContractTypeKey("")).toBeNull();
    expect(normalizeContractTypeKey("change_supplement")).toBeNull();
  });

  it("produces unified Chinese labels for canonical and legacy contract types", () => {
    expect(CANONICAL_CONTRACT_TYPE_LABELS).toEqual({
      material_purchase: "材料采购合同",
      equipment_rental: "工程机械设备租赁合同",
      labor_subcontract: "劳务分包合同",
      professional_subcontract: "专业分包合同",
      other: "其他合同",
      general_direct_payment: "直接付款合同"
    });
    expect(CANONICAL_CONTRACT_TYPE_SHORT_LABELS.other).toBe("其他合同");
    expect(CANONICAL_CONTRACT_TYPE_SHORT_LABELS.general_direct_payment).toBe("直接付款合同");

    expect(canonicalContractTypeLabel("other", "settlement_required")).toBe("其他合同");
    expect(canonicalContractTypeLabel("other", "direct_payment")).toBe("直接付款合同");
    expect(canonicalContractTypeLabel("other", "direct_payment", { relationship: "upward" })).toBe("其他合同");
    expect(canonicalContractTypeLabel("general_settlement")).toBe("其他合同");
    expect(canonicalContractTypeLabel("general_direct_payment")).toBe("直接付款合同");
    expect(canonicalContractTypeLabel("material_purchase", null, { short: true })).toBe("材料采购");
    expect(canonicalContractTypeLabel(null)).toBe("未明确类型");
    expect(canonicalContractTypeLabel(null, null, { fallback: "其他合同" })).toBe("其他合同");
  });

  it("labels the two business choices", () => {
    expect(contractSettlementModeLabel("settlement_required")).toBe("需要结算");
    expect(contractSettlementModeLabel("direct_payment")).toBe("按合同直接付款");
  });

  it("derives direct-payment amount nature from the explicit limit flag, not from a zero amount", () => {
    expect(
      directPaymentAmountNature({
        amountLimitType: "capped",
        amountCents: 0n
      })
    ).toBe("fixed_limit");
    expect(
      directPaymentAmountNature({
        amountLimitType: "unlimited",
        amountCents: 9_999_999n
      })
    ).toBe("unlimited_total");
  });
});
