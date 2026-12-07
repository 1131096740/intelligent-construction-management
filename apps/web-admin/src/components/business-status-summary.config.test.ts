import { describe, expect, it } from "vitest";
import { normalizeBusinessStatusSummaryItems } from "./business-status-summary.config";

describe("normalizeBusinessStatusSummaryItems", () => {
  it("normalizes blank values and default tone", () => {
    expect(normalizeBusinessStatusSummaryItems([{ label: " 当前状态 ", value: " " }])).toEqual([
      { label: "当前状态", value: "-", tone: "default" }
    ]);
  });

  it("downgrades zero-value warning, danger and primary counters to neutral tone", () => {
    expect(
      normalizeBusinessStatusSummaryItems([
        { label: "逾期", value: "0", tone: "danger" },
        { label: "待办", value: "0 项", tone: "warning" },
        { label: "金额", value: "¥0.00", tone: "primary" },
        { label: "有效", value: "3 项", tone: "warning" }
      ])
    ).toEqual([
      { label: "逾期", value: "0", tone: "default" },
      { label: "待办", value: "0 项", tone: "default" },
      { label: "金额", value: "¥0.00", tone: "default" },
      { label: "有效", value: "3 项", tone: "warning" }
    ]);
  });
});
