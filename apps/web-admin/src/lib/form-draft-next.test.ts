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
