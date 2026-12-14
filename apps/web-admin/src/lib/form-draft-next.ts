import type { SaveDraftAndStartNextResult } from "../composables/useServerFormDraft";
import { toastError, toastSuccess, toastWarning } from "./feedback-toast";

export interface NotifySaveDraftAndStartNextOptions {
  /** 保存并重置完成后是否自动滚回页面顶部（默认 true；弹窗内表单可传 false）。 */
  scrollToTop?: boolean;
  savedMessage?: string;
  keptMessage?: string;
  emptyMessage?: string;
  errorMessage?: string;
}

export function notifySaveDraftAndStartNextResult(
  result: SaveDraftAndStartNextResult,
  options: NotifySaveDraftAndStartNextOptions = {}
): boolean {
  if (result.outcome === "saved_and_reset") {
    toastSuccess(options.savedMessage ?? "草稿已保存，已切至新一笔空白单");
    if (
      options.scrollToTop !== false &&
      typeof window !== "undefined" &&
      typeof window.scrollTo === "function"
    ) {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
    return true;
  }
  if (result.outcome === "kept_and_reset") {
    toastSuccess(options.keptMessage ?? "当前草稿已保留，已切至新一笔空白单");
    if (
      options.scrollToTop !== false &&
      typeof window !== "undefined" &&
      typeof window.scrollTo === "function"
    ) {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
    return true;
  }
  if (result.outcome === "empty") {
    toastWarning(options.emptyMessage ?? "当前表单尚未填写内容，可直接录入");
    return false;
  }
  toastError(
    options.errorMessage?.trim() || "草稿保存失败，已保留当前输入内容，请稍后重试"
  );
  return false;
}
