import { beforeEach, describe, expect, it, vi } from "vitest";
import { MessagePlugin } from "tdesign-vue-next";
import {
  feedbackToast,
  TOAST_DURATION_ERROR,
  TOAST_DURATION_INFO,
  TOAST_DURATION_SUCCESS,
  TOAST_DURATION_WARNING,
  toastError,
  toastInfo,
  toastSuccess,
  toastWarning
} from "./feedback-toast";

vi.mock("tdesign-vue-next", () => ({
  MessagePlugin: {
    success: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
    error: vi.fn()
  }
}));

describe("feedback-toast", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("applies standardized durations and closeBtn policies by severity", () => {
    toastSuccess("保存成功");
    expect(MessagePlugin.success).toHaveBeenCalledWith({
      content: "保存成功",
      duration: TOAST_DURATION_SUCCESS,
      closeBtn: false
    });

    toastInfo("已同步筛选条件");
    expect(MessagePlugin.info).toHaveBeenCalledWith({
      content: "已同步筛选条件",
      duration: TOAST_DURATION_INFO,
      closeBtn: false
    });

    toastWarning("当前账号岗位暂无权访问该页面");
    expect(MessagePlugin.warning).toHaveBeenCalledWith({
      content: "当前账号岗位暂无权访问该页面",
      duration: TOAST_DURATION_WARNING,
      closeBtn: true
    });

    toastError("提交失败，请重试");
    expect(MessagePlugin.error).toHaveBeenCalledWith({
      content: "提交失败，请重试",
      duration: TOAST_DURATION_ERROR,
      closeBtn: true
    });
  });

  it("forces closeBtn=true on long error messages or messages containing requestId", () => {
    toastError("操作失败（requestId: req-12345）", { closeBtn: false });
    expect(MessagePlugin.error).toHaveBeenCalledWith({
      content: "操作失败（requestId: req-12345）",
      duration: 7000,
      closeBtn: true
    });

    const longMsg = "当前合同版本尚未完成双方签章归档确认，请先在合同详情页上传双方最终版并完成主管确认后再发起结算";
    toastError(longMsg, { closeBtn: false });
    expect(MessagePlugin.error).toHaveBeenCalledWith({
      content: longMsg,
      duration: 7000,
      closeBtn: true
    });
  });

  it("ignores empty or whitespace-only content and exposes feedbackToast namespace", () => {
    expect(toastSuccess("   ")).toBeNull();
    expect(toastError("")).toBeNull();
    expect(MessagePlugin.success).not.toHaveBeenCalled();
    expect(MessagePlugin.error).not.toHaveBeenCalled();

    feedbackToast.warning("注意核对金额", { duration: 6000 });
    expect(MessagePlugin.warning).toHaveBeenCalledWith({
      content: "注意核对金额",
      duration: 6000,
      closeBtn: true
    });
  });
});
