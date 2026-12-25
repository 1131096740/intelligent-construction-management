export const BUSINESS_PARTY_CATEGORIES = Object.freeze([
  "material_supplier",
  "equipment_lessor",
  "labor_subcontractor",
  "professional_subcontractor",
  "general_partner"
] as const);

export type BusinessPartyCategoryKey =
  (typeof BUSINESS_PARTY_CATEGORIES)[number];

export const BUSINESS_PARTY_CATEGORY_LABELS: Readonly<
  Record<BusinessPartyCategoryKey, string>
> = Object.freeze({
  material_supplier: "材料供应商",
  equipment_lessor: "机械设备租赁商",
  labor_subcontractor: "劳务分包单位",
  professional_subcontractor: "专业分包单位",
  general_partner: "通用合作单位"
});

export const BUSINESS_PARTY_CATEGORY_OPTIONS = Object.freeze(
  BUSINESS_PARTY_CATEGORIES.map((value) => ({
    value,
    label: BUSINESS_PARTY_CATEGORY_LABELS[value]
  }))
);

const CATEGORY_ORDER = new Map<string, number>(
  BUSINESS_PARTY_CATEGORIES.map((key, index) => [key, index])
);

export function isBusinessPartyCategoryKey(
  value: unknown
): value is BusinessPartyCategoryKey {
  return (
    typeof value === "string" &&
    CATEGORY_ORDER.has(value)
  );
}

export function businessPartyCategoryLabel(value: string): string {
  return isBusinessPartyCategoryKey(value)
    ? BUSINESS_PARTY_CATEGORY_LABELS[value]
    : "其他合作单位";
}

export function businessPartyCategoryForContractType(
  contractTypeKey: string | null | undefined
): BusinessPartyCategoryKey {
  switch (contractTypeKey) {
    case "material_purchase":
      return "material_supplier";
    case "equipment_rental":
      return "equipment_lessor";
    case "labor_subcontract":
      return "labor_subcontractor";
    case "professional_subcontract":
      return "professional_subcontractor";
    default:
      return "general_partner";
  }
}

export function mergeBusinessPartyCategories(
  existing: readonly string[] | null | undefined,
  additions: readonly string[] | null | undefined
): BusinessPartyCategoryKey[] {
  const unique = new Set<BusinessPartyCategoryKey>();
  for (const item of [...(existing ?? []), ...(additions ?? [])]) {
    if (isBusinessPartyCategoryKey(item)) {
      unique.add(item);
    }
  }
  return Array.from(unique).sort(
    (left, right) => (CATEGORY_ORDER.get(left) ?? 99) - (CATEGORY_ORDER.get(right) ?? 99)
  );
}
