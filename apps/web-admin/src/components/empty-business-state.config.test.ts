import { describe, expect, it, vi } from "vitest";
import { normalizeJgResultStateActions } from "./jg-result-state.config";

describe("normalizeJgResultStateActions", () => {
  it("removes blank and malformed actions and supports both to and onClick actions", () => {
    const handleCreate = vi.fn();
    const handleReset = vi.fn();
    expect(
      normalizeJgResultStateActions([
        { label: "", to: "/contracts/workbench" },
        { label: "", onClick: handleCreate },
        { label: "新建合同" },
        { label: "新建合同", to: 123 as never },
        { label: "新建合同", to: " " },
        { label: "  新建合同  ", to: "  /contracts/workbench  " },
        { label: "  新建申请  ", onClick: handleCreate, primary: true },
        { label: "重置筛选", onClick: handleReset }
      ])
    ).toEqual([
      { label: "新建合同", to: "/contracts/workbench" },
      { label: "新建申请", onClick: handleCreate, primary: true },
      { label: "重置筛选", onClick: handleReset }
    ]);
  });
});
