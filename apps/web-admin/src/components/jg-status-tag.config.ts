import type { BusinessSummaryTone } from "./business-status-summary.config";

export type BusinessStatusSemantic =
  | "neutral"
  | "progress"
  | "required"
  | "success"
  | "danger";

export interface JgStatusTagView {
  label: string;
  tone: BusinessSummaryTone;
}

export function statusSemanticToTone(semantic: unknown): BusinessSummaryTone {
  switch (semantic) {
    case "progress":
      return "warning";
    case "required":
      return "primary";
    case "success":
      return "success";
    case "danger":
      return "danger";
    default:
      return "default";
  }
}

export function toJgStatusTagView(
  label: string,
  tone: BusinessSummaryTone = "default"
): JgStatusTagView {
  return {
    label: label.trim() || "-",
    tone
  };
}
