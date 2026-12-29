import { afterEach, describe, expect, it, vi } from "vitest";
import {
  normalizeAffiliateBusinessSubTab,
  scrollDeepLinkTargetIntoView
} from "./deep-link-focus";

describe("deep-link-focus helpers", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("normalizes valid affiliate business subTabs and rejects invalid values", () => {
    expect(normalizeAffiliateBusinessSubTab("contract")).toBe("contract");
    expect(normalizeAffiliateBusinessSubTab(" settlement ")).toBe("settlement");
    expect(normalizeAffiliateBusinessSubTab("payment")).toBe("payment");
    expect(normalizeAffiliateBusinessSubTab("unknown")).toBe("");
    expect(normalizeAffiliateBusinessSubTab("")).toBe("");
    expect(normalizeAffiliateBusinessSubTab(null)).toBe("");
    expect(normalizeAffiliateBusinessSubTab(["payment"])).toBe("");
  });

  it("scrolls matching data-deep-link-id element into view via raw container or Vue $el wrapper", () => {
    const scrollA = vi.fn();
    const scrollB = vi.fn();
    const elements = [
      { dataset: { deepLinkId: "rec-1" }, scrollIntoView: scrollA },
      { dataset: { deepLinkId: "rec-2" }, scrollIntoView: scrollB }
    ];
    const container = {
      querySelectorAll: vi.fn().mockReturnValue(elements)
    } as unknown as ParentNode;

    vi.stubGlobal("document", container);

    expect(scrollDeepLinkTargetIntoView("rec-2", container)).toBe(true);
    expect(scrollA).not.toHaveBeenCalled();
    expect(scrollB).toHaveBeenCalledWith({ behavior: "smooth", block: "center" });

    scrollB.mockClear();
    expect(scrollDeepLinkTargetIntoView(" rec-1 ", { $el: container })).toBe(true);
    expect(scrollA).toHaveBeenCalledWith({ behavior: "smooth", block: "center" });

    expect(scrollDeepLinkTargetIntoView("missing-id", container)).toBe(false);
    expect(scrollDeepLinkTargetIntoView("   ", container)).toBe(false);
  });

  it("returns false safely when document is unavailable (SSR / Node)", () => {
    vi.stubGlobal("document", undefined);
    expect(scrollDeepLinkTargetIntoView("rec-1")).toBe(false);
  });
});
