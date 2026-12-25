import { beforeEach, describe, expect, it, vi } from "vitest";
import type { UserFormDraftDetail } from "../api/user-form-draft.api";

const { mockSuccess, mockWarning, mockError } = vi.hoisted(() => ({
  mockSuccess: vi.fn(),
  mockWarning: vi.fn(),
  mockError: vi.fn()
}));

vi.mock("./feedback-toast", () => ({
  toastSuccess: mockSuccess,
  toastWarning: mockWarning,
  toastError: mockError
}));

import { notifySaveDraftAndStartNextResult } from "./form-draft-next";
import {
  formatBackfillOpeningTreatmentLabel,
  formatReceiptOpeningTreatmentLabel
} from "./form-draft-helpers";

describe("notifySaveDraftAndStartNextResult", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("notifies success and scrolls to top when saved_and_reset", () => {
    const scrollSpy = vi.fn();
    vi.stubGlobal("window", { scrollTo: scrollSpy });
    const saved = { id: "d-1" } as UserFormDraftDetail;

    expect(
      notifySaveDraftAndStartNextResult({ outcome: "saved_and_reset", savedDraft: saved })
    ).toBe(true);
    expect(mockSuccess).toHaveBeenCalledWith("草稿已保存，已切至新一笔空白单");
    expect(scrollSpy).toHaveBeenCalledWith({ top: 0, behavior: "smooth" });
    vi.unstubAllGlobals();
  });

  it("skips scrolling when scrollToTop is false for kept_and_reset", () => {
    const scrollSpy = vi.fn();
    vi.stubGlobal("window", { scrollTo: scrollSpy });

    expect(
      notifySaveDraftAndStartNextResult(
        { outcome: "kept_and_reset", savedDraft: null },
        { scrollToTop: false }
      )
    ).toBe(true);
    expect(mockSuccess).toHaveBeenCalledWith("当前草稿已保留，已切至新一笔空白单");
    expect(scrollSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("notifies warning on empty and error with fallback on failed", () => {
    expect(notifySaveDraftAndStartNextResult({ outcome: "empty", savedDraft: null })).toBe(false);
    expect(mockWarning).toHaveBeenCalledWith("当前表单尚未填写内容，可直接录入");

    expect(
      notifySaveDraftAndStartNextResult(
        { outcome: "failed", savedDraft: null },
        { errorMessage: "个人草稿箱已达上限" }
      )
    ).toBe(false);
    expect(mockError).toHaveBeenCalledWith("个人草稿箱已达上限");

    expect(notifySaveDraftAndStartNextResult({ outcome: "failed", savedDraft: null })).toBe(false);
    expect(mockError).toHaveBeenCalledWith("草稿保存失败，已保留当前输入内容，请稍后重试");
  });
});

describe("form-draft-helpers opening treatment labels", () => {
  it("falls back to plain Chinese for unknown opening treatment enum values", () => {
    expect(formatReceiptOpeningTreatmentLabel("included_in_opening")).toBe("已含当前核对余额（不动余额）");
    expect(formatReceiptOpeningTreatmentLabel("post_opening_add")).toBe("核对后实收（实时增加余额）");
    expect(formatReceiptOpeningTreatmentLabel("unknown_enum")).toBe("待核对口径");
    expect(formatReceiptOpeningTreatmentLabel("")).toBe("待核对口径");

    expect(formatBackfillOpeningTreatmentLabel("included_in_opening")).toBe("已含在当前核对余额内（不动余额）");
    expect(formatBackfillOpeningTreatmentLabel("post_opening_deduct")).toBe("最近余额核对之后实付（扣减当前余额）");
    expect(formatBackfillOpeningTreatmentLabel("unknown_enum")).toBe("待核对口径");
    expect(formatBackfillOpeningTreatmentLabel("")).toBe("待核对口径");
  });
});
