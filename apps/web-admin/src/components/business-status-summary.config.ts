export type BusinessSummaryTone = "default" | "primary" | "warning" | "danger" | "success";

export interface BusinessStatusSummaryItem {
  label: string;
  value: string;
  tone?: BusinessSummaryTone;
  helpTerm?: string;
}

const ZERO_SUMMARY_VALUE_PATTERN = /^(?:¥\s*)?0+(?:\.0+)?(?:\s*(?:元|条|项|个|笔|份|次))?$/u;

export function isZeroSummaryValue(value: string): boolean {
  return ZERO_SUMMARY_VALUE_PATTERN.test(String(value ?? "").trim());
}

export function normalizeBusinessStatusSummaryItems(
  items: readonly BusinessStatusSummaryItem[]
): BusinessStatusSummaryItem[] {
  return items.map((item) => {
    const value = String(item.value ?? "").trim() || "-";
    const rawTone = item.tone ?? "default";
    const tone: BusinessSummaryTone =
      isZeroSummaryValue(value) && (rawTone === "warning" || rawTone === "danger" || rawTone === "primary")
        ? "default"
        : rawTone;
    return {
      label: String(item.label ?? "").trim(),
      value,
      tone,
      ...(item.helpTerm ? { helpTerm: item.helpTerm } : {})
    };
  });
}
