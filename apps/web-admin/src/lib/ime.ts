export const DEFAULT_IME_COMPOSITION_GRACE_MS = 50;

/**
 * 判断键盘 Enter 事件是否仍处于输入法（IME）组词阶段，防止中文/手写输入法按回车选词时误触发提交。
 * 覆盖标准 `event.isComposing` 以及 Safari / WKWebView / 华为等浏览器发送的 `keyCode/which === 229`。
 */
export function isImeEnterEvent(event?: KeyboardEvent | null): boolean {
  if (!event) return false;
  const legacyWhich = (event as KeyboardEvent & { which?: number }).which;
  return Boolean(event.isComposing || event.keyCode === 229 || legacyWhich === 229);
}

export interface ImeCompositionGuard {
  onCompositionStart: () => void;
  onCompositionEnd: () => void;
  isComposingOrRecent: () => boolean;
  shouldIgnoreEnter: (event?: KeyboardEvent | null) => boolean;
  reset: () => void;
}

/**
 * 处理 Safari / iOS WKWebView / 华为输入法先触发 `compositionend` 再在同帧或极短窗口（默认 50ms）内
 * 穿透触发确认 `keydown(Enter)` / `enter` 的时序竞态。
 */
export function createImeCompositionGuard(
  graceMs = DEFAULT_IME_COMPOSITION_GRACE_MS,
  now: () => number = () => Date.now()
): ImeCompositionGuard {
  let composing = false;
  let lastCompositionEndAt = -Infinity;

  const onCompositionStart = () => {
    composing = true;
  };

  const onCompositionEnd = () => {
    composing = false;
    lastCompositionEndAt = now();
  };

  const isComposingOrRecent = () => {
    if (composing) return true;
    return now() - lastCompositionEndAt <= graceMs;
  };

  const shouldIgnoreEnter = (event?: KeyboardEvent | null) => {
    if (isImeEnterEvent(event)) return true;
    return isComposingOrRecent();
  };

  const reset = () => {
    composing = false;
    lastCompositionEndAt = -Infinity;
  };

  return {
    onCompositionStart,
    onCompositionEnd,
    isComposingOrRecent,
    shouldIgnoreEnter,
    reset
  };
}
