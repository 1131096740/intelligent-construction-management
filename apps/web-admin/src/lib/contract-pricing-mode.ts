export const UNCAPPED_PRICING_MODE = "无固定总价（按实结算）" as const;

export type FixedContractPricingMode = "固定总价" | "固定单价" | "暂定总价";
export type StandardContractPricingMode =
  | FixedContractPricingMode
  | typeof UNCAPPED_PRICING_MODE;

export interface ContractPricingModeOption {
  label: StandardContractPricingMode;
  value: StandardContractPricingMode;
}

export const FIXED_CONTRACT_PRICING_MODE_OPTIONS: Array<{
  label: FixedContractPricingMode;
  value: FixedContractPricingMode;
}> = [
  { label: "固定总价", value: "固定总价" },
  { label: "固定单价", value: "固定单价" },
  { label: "暂定总价", value: "暂定总价" }
];

export const CONTRACT_PRICING_MODE_OPTIONS: ContractPricingModeOption[] = [
  ...FIXED_CONTRACT_PRICING_MODE_OPTIONS,
  { label: UNCAPPED_PRICING_MODE, value: UNCAPPED_PRICING_MODE }
];

export function pricingModeToAmountNature(
  pricingMode: string | null | undefined
): "fixed" | "uncapped" {
  return pricingMode?.trim() === UNCAPPED_PRICING_MODE ? "uncapped" : "fixed";
}

export function resolvePricingModeValue(
  pricingMode: string | null | undefined,
  amountNature: "fixed" | "uncapped" | null | undefined,
  fallbackFixed: FixedContractPricingMode | "" = ""
): string {
  if (amountNature === "uncapped") {
    return UNCAPPED_PRICING_MODE;
  }
  const trimmed = pricingMode?.trim() ?? "";
  if (trimmed && trimmed !== UNCAPPED_PRICING_MODE) {
    return trimmed;
  }
  return fallbackFixed;
}
