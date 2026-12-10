import {
  getCurrentInstance,
  onBeforeUnmount,
  onScopeDispose,
  toValue,
  watchEffect,
  type MaybeRefOrGetter
} from "vue";
import {
  buildRecordPageTitle,
  buildRouteDocumentTitle,
  formatDocumentTitle,
  setDocumentTitle
} from "./document-title";

export { buildRecordPageTitle, buildRouteDocumentTitle, formatDocumentTitle, setDocumentTitle };

export interface UsePageTitleOptions {
  fallback?: MaybeRefOrGetter<string | null | undefined>;
  documentRef?: Pick<Document, "title">;
}

/**
 * 详情页/工作台动态更新浏览器标签页标题，卸载时若路由尚未写入新标题则干净复位。
 */
export function usePageTitle(
  titleSource: MaybeRefOrGetter<string | null | undefined>,
  options: UsePageTitleOptions = {}
) {
  const targetDocument =
    options.documentRef ?? (typeof document === "undefined" ? undefined : document);
  let lastAppliedTitle: string | null = null;

  const stop = watchEffect(() => {
    const title = toValue(titleSource);
    const fallback = toValue(options.fallback) ?? "首页";
    lastAppliedTitle = setDocumentTitle(title, fallback, targetDocument);
  });

  const cleanup = () => {
    stop();
    const fallback = toValue(options.fallback);
    if (fallback && targetDocument && targetDocument.title === lastAppliedTitle) {
      setDocumentTitle(fallback, fallback, targetDocument);
    }
  };

  if (getCurrentInstance()) {
    onBeforeUnmount(cleanup);
  } else {
    onScopeDispose(cleanup);
  }

  return cleanup;
}
