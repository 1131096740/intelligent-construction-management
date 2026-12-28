import {
  getCurrentScope,
  onScopeDispose,
  readonly,
  ref,
  toValue,
  watch,
  type MaybeRefOrGetter,
  type Ref
} from "vue";

export const DEFAULT_ELEMENT_IN_VIEWPORT_DEBOUNCE_MS = 80;

export interface UseElementInViewportOptions {
  enabled?: MaybeRefOrGetter<boolean>;
  resetKey?: MaybeRefOrGetter<string | number | undefined>;
  debounceMs?: number;
}

function hasVisibleLayoutBox(target: HTMLElement): boolean {
  return (
    target.isConnected &&
    typeof target.getClientRects === "function" &&
    target.getClientRects().length > 0
  );
}

/**
 * 观测目标元素是否进入视口（用于移动端吸底栏随页内审批区入屏自动退让）。
 * 强制落实 6 条状态机护栏：
 * 1. target / resetKey / enabled 任一变化先 disconnect 并清定时器；
 * 2. 未启用、目标为空或未挂载时零延迟立即置 false；
 * 3. resetKey 每次变化强制重建 observe，迫使浏览器重发初始相交态；
 * 4. 回调校验 isIntersecting && target.getClientRects().length > 0，排除 v-show/display:none；
 * 5. threshold: 0 + 迟滞防抖（默认 80ms）抗边界抖动，卸载/禁用零延迟复位；
 * 6. onScopeDispose 自动断连并清定时器，SSR / 无 IntersectionObserver 环境安全返回 false。
 */
export function useElementInViewport(
  targetRef: Ref<HTMLElement | null>,
  options: UseElementInViewportOptions = {}
): { isInViewport: Readonly<Ref<boolean>> } {
  const isInViewport = ref(false);
  const debounceMs = Math.max(0, options.debounceMs ?? DEFAULT_ELEMENT_IN_VIEWPORT_DEBOUNCE_MS);

  let active = true;
  let activeObserver: IntersectionObserver | null = null;
  let pendingTimer: ReturnType<typeof setTimeout> | null = null;

  const clearPendingTimer = () => {
    if (pendingTimer !== null) {
      clearTimeout(pendingTimer);
      pendingTimer = null;
    }
  };

  const disconnect = () => {
    if (activeObserver) {
      activeObserver.disconnect();
      activeObserver = null;
    }
  };

  const scheduleVisibility = (
    observer: IntersectionObserver,
    target: HTMLElement,
    nextInView: boolean
  ) => {
    if (!active || observer !== activeObserver) return;
    if (nextInView === isInViewport.value) {
      clearPendingTimer();
      return;
    }
    if (debounceMs === 0) {
      clearPendingTimer();
      isInViewport.value = nextInView;
      return;
    }
    clearPendingTimer();
    pendingTimer = setTimeout(() => {
      pendingTimer = null;
      if (!active || observer !== activeObserver) return;
      if (!target.isConnected || (nextInView && !hasVisibleLayoutBox(target))) {
        isInViewport.value = false;
        return;
      }
      isInViewport.value = nextInView;
    }, debounceMs);
  };

  watch(
    [
      targetRef,
      () => toValue(options.resetKey),
      () => (options.enabled === undefined ? true : Boolean(toValue(options.enabled)))
    ],
    ([target, , isEnabled]) => {
      disconnect();
      clearPendingTimer();

      if (!active || !isEnabled || !target || !target.isConnected) {
        isInViewport.value = false;
        return;
      }

      if (typeof IntersectionObserver === "undefined") {
        isInViewport.value = false;
        return;
      }

      // 每次目标/resetKey/启用态重建观测前先复位为 false，避免旧单据的 true 状态串入新单据；
      // 随后重新 observe(target) 迫使浏览器立刻重发当前真实相交状态。
      isInViewport.value = false;

      const observer = new IntersectionObserver(
        (entries) => {
          if (!active || observer !== activeObserver) return;
          const latest = entries[entries.length - 1];
          if (!latest) return;
          const nextInView = Boolean(latest.isIntersecting && hasVisibleLayoutBox(target));
          scheduleVisibility(observer, target, nextInView);
        },
        { threshold: 0 }
      );
      activeObserver = observer;
      observer.observe(target);
    },
    { flush: "post", immediate: true }
  );

  if (getCurrentScope()) {
    onScopeDispose(() => {
      active = false;
      disconnect();
      clearPendingTimer();
    });
  }

  return {
    isInViewport: readonly(isInViewport)
  };
}
