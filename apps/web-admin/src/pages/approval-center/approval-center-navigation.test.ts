import { describe, expect, it, vi } from "vitest";
import { navigateToApprovalWorkItem } from "./approval-center-navigation";

describe("approval center navigation", () => {
  it("opens the complete server-provided work item target in a new tab with noopener,noreferrer", () => {
    const push = vi.fn();
    const resolve = vi.fn((to: unknown) => ({ href: String(to) }));
    const open = vi.fn(() => null);

    navigateToApprovalWorkItem(
      { push, resolve },
      { targetPath: "/目标?tab=current#evidence" },
      { windowRef: { open } }
    );

    expect(open).toHaveBeenCalledWith(
      "/目标?tab=current#evidence",
      "_blank",
      "noopener,noreferrer"
    );
    expect(push).not.toHaveBeenCalled();
  });

  it("falls back to same-tab router.push when window.open is unavailable", () => {
    const push = vi.fn();

    navigateToApprovalWorkItem(
      { push },
      { targetPath: "/目标?tab=current#evidence" },
      { windowRef: null }
    );

    expect(push).toHaveBeenCalledOnce();
    expect(push).toHaveBeenCalledWith("/目标?tab=current#evidence");
  });

  it("falls back to outbound loan detail routes when targetPath is empty", () => {
    const push = vi.fn();

    navigateToApprovalWorkItem(
      { push },
      { targetPath: "", businessType: "outbound_loan_write_off", businessId: "wo-9" },
      { windowRef: null }
    );

    expect(push).toHaveBeenCalledWith("/借款总台账/坏账核销/wo-9");
  });
});
