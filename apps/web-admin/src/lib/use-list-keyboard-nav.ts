import { onBeforeUnmount, onMounted, ref, toValue, watch, type MaybeRefOrGetter, type Ref } from "vue";

const EDITABLE_INPUT_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT"]);
const BLOCKED_CONTAINER_SELECTOR = [
  "[contenteditable='true']",
  "[contenteditable='']",
  "[contenteditable='plaintext-only']",
  ".ProseMirror",
  ".tiptap",
  "[role='dialog']",
  ".t-dialog__wrap",
  ".t-drawer__content-wrapper"
].join(", ");

const INTERACTIVE_ENTER_SELECTOR =
  "a[href], button, [role='button'], [role='menuitem'], [role='option'], input, select, textarea";

interface EventTargetLike {
  tagName?: string;
  isContentEditable?: boolean;
  closest?: (selector: string) => unknown;
  parentElement?: EventTargetLike | null;
}

export interface ListKeyboardNavOptions {
  /** 当前列表总行数 */
  itemsCount: MaybeRefOrGetter<number>;
  /** 是否启用键盘监听（默认 true） */
  enabled?: MaybeRefOrGetter<boolean>;
  /** 到达首尾后是否循环（默认 false） */
  loop?: boolean;
  /** 是否在挂载时自动绑定 window keydown（默认 true） */
  autoListen?: boolean;
  /** 可选：列表容器 ref（用于在容器存在弹窗状态时配合判断） */
  containerRef?: Ref<HTMLElement | null>;
  /** 用户在当前高亮行按下 Enter 时的回调 */
  onActivate?: (index: number) => void;
  /** 用户按下 "/" 时的回调；不传则自动聚焦页内第一个可见搜索框 */
  onFocusSearch?: () => void;
  /** 用户按下 "?" 时的回调 */
  onShowHelp?: () => void;
  /** 高亮行变更时的回调 */
  onActiveChange?: (index: number) => void;
}

function asElementLike(target: EventTarget | null | undefined): EventTargetLike | null {
  if (!target || typeof target !== "object") return null;
  const candidate = target as EventTargetLike;
  if (
    typeof candidate.tagName === "string" ||
    typeof candidate.closest === "function" ||
    typeof candidate.isContentEditable === "boolean"
  ) {
    return candidate;
  }
  return candidate.parentElement ?? null;
}

/**
 * 判断当前是否处于输入框、富文本编辑器或打开的模态弹窗中。
 * 为 true 时列表键盘导航必须静默放行，不抢占输入法与表单操作。
 */
export function isEditableOrDialogTarget(target: EventTarget | null | undefined): boolean {
  const el = asElementLike(target);
  if (el) {
    const tag = el.tagName?.toUpperCase();
    if (tag && EDITABLE_INPUT_TAGS.has(tag)) return true;
    if (el.isContentEditable === true) return true;
    if (typeof el.closest === "function" && el.closest(BLOCKED_CONTAINER_SELECTOR)) {
      return true;
    }
  }
  return false;
}

export function hasOpenModalDialog(): boolean {
  if (typeof document === "undefined" || typeof document.querySelectorAll !== "function") {
    return false;
  }
  const dialogs = document.querySelectorAll<HTMLElement>("[role='dialog'][aria-modal='true']");
  for (const dialog of dialogs) {
    const style = typeof window !== "undefined" && typeof window.getComputedStyle === "function"
      ? window.getComputedStyle(dialog)
      : null;
    if (style && (style.display === "none" || style.visibility === "hidden")) {
      continue;
    }
    const rect = typeof dialog.getBoundingClientRect === "function"
      ? dialog.getBoundingClientRect()
      : null;
    if (rect && rect.width === 0 && rect.height === 0) {
      continue;
    }
    return true;
  }
  return false;
}

/**
 * 判断键盘事件是否应被列表键盘导航忽略（含输入法合成态、修饰键、编辑态、弹窗态）。
 */
export function shouldIgnoreListKeyboardEvent(
  event: Pick<KeyboardEvent, "key" | "keyCode" | "isComposing" | "metaKey" | "ctrlKey" | "altKey" | "target">
): boolean {
  if (event.isComposing || event.keyCode === 229) return true;
  if (event.metaKey || event.ctrlKey || event.altKey) return true;
  if (isEditableOrDialogTarget(event.target)) return true;
  if (hasOpenModalDialog()) return true;
  return false;
}

const DEFAULT_SEARCH_SELECTORS = [
  "input[type='search']",
  ".jg-filter-bar input",
  "[aria-label*='搜索'] input",
  "[aria-label*='关键词'] input",
  "input[aria-label*='搜索']",
  "input[aria-label*='关键词']",
  "input[placeholder*='搜索']",
  "input[placeholder*='关键词']",
  "input[placeholder*='编号']"
].join(", ");

/**
 * 聚焦页面内首个可见搜索框。
 */
export function focusDefaultPageSearchInput(): boolean {
  if (typeof document === "undefined" || typeof document.querySelectorAll !== "function") {
    return false;
  }
  const candidates = document.querySelectorAll<HTMLInputElement>(DEFAULT_SEARCH_SELECTORS);
  for (const input of candidates) {
    if (input.disabled || input.readOnly) continue;
    const style = typeof window !== "undefined" && typeof window.getComputedStyle === "function"
      ? window.getComputedStyle(input)
      : null;
    if (style && (style.display === "none" || style.visibility === "hidden")) continue;
    const rect = typeof input.getBoundingClientRect === "function"
      ? input.getBoundingClientRect()
      : null;
    if (rect && rect.width === 0 && rect.height === 0) continue;
    input.focus();
    input.select?.();
    return true;
  }
  return false;
}

/**
 * 通用列表键盘导航组合式函数：
 * - `j`：移动到下一行
 * - `k`：移动到上一行
 * - `Enter`：打开/触发当前高亮行主操作
 * - `/`：聚焦页内搜索框
 * - `?`：可选触发快捷键速查回调
 *
 * 自动避让输入框、富文本编辑器、IME 中文输入法及打开的弹窗。
 */
export function useListKeyboardNav(options: ListKeyboardNavOptions) {
  const activeIndex = ref(-1);
  const autoListen = options.autoListen !== false;

  function setActiveIndex(nextIndex: number) {
    const count = Math.max(0, Number(toValue(options.itemsCount)) || 0);
    if (count === 0 || nextIndex < 0) {
      if (activeIndex.value !== -1) {
        activeIndex.value = -1;
        options.onActiveChange?.(-1);
      }
      return;
    }
    const clamped = Math.min(nextIndex, count - 1);
    if (activeIndex.value !== clamped) {
      activeIndex.value = clamped;
      options.onActiveChange?.(clamped);
    }
  }

  function moveNext() {
    const count = Math.max(0, Number(toValue(options.itemsCount)) || 0);
    if (count === 0) return;
    if (activeIndex.value < 0) {
      setActiveIndex(0);
      return;
    }
    if (activeIndex.value + 1 < count) {
      setActiveIndex(activeIndex.value + 1);
      return;
    }
    if (options.loop) {
      setActiveIndex(0);
    }
  }

  function movePrev() {
    const count = Math.max(0, Number(toValue(options.itemsCount)) || 0);
    if (count === 0) return;
    if (activeIndex.value < 0) {
      setActiveIndex(count - 1);
      return;
    }
    if (activeIndex.value - 1 >= 0) {
      setActiveIndex(activeIndex.value - 1);
      return;
    }
    if (options.loop) {
      setActiveIndex(count - 1);
    }
  }

  function clearActive() {
    setActiveIndex(-1);
  }

  function handleKeydown(event: KeyboardEvent): boolean {
    if (options.enabled !== undefined && !toValue(options.enabled)) return false;
    if (shouldIgnoreListKeyboardEvent(event)) return false;

    const key = event.key;
    if (key === "j" && !event.shiftKey) {
      const count = Math.max(0, Number(toValue(options.itemsCount)) || 0);
      if (count === 0) return false;
      event.preventDefault();
      moveNext();
      return true;
    }

    if (key === "k" && !event.shiftKey) {
      const count = Math.max(0, Number(toValue(options.itemsCount)) || 0);
      if (count === 0) return false;
      event.preventDefault();
      movePrev();
      return true;
    }

    if (key === "Enter" && !event.shiftKey) {
      if (activeIndex.value < 0) return false;
      const target = asElementLike(event.target);
      if (target && typeof target.closest === "function" && target.closest(INTERACTIVE_ENTER_SELECTOR)) {
        return false;
      }
      if (!options.onActivate) return false;
      event.preventDefault();
      options.onActivate(activeIndex.value);
      return true;
    }

    if (key === "/" && !event.shiftKey) {
      const focused = options.onFocusSearch
        ? (options.onFocusSearch(), true)
        : focusDefaultPageSearchInput();
      if (focused) {
        event.preventDefault();
        return true;
      }
      return false;
    }

    if (key === "?" && options.onShowHelp) {
      event.preventDefault();
      options.onShowHelp();
      return true;
    }

    return false;
  }

  watch(
    () => Math.max(0, Number(toValue(options.itemsCount)) || 0),
    (nextCount) => {
      if (nextCount === 0) {
        clearActive();
      } else if (activeIndex.value >= nextCount) {
        setActiveIndex(nextCount - 1);
      }
    }
  );

  if (autoListen) {
    onMounted(() => {
      if (typeof window !== "undefined") {
        window.addEventListener("keydown", handleKeydown);
      }
    });
    onBeforeUnmount(() => {
      if (typeof window !== "undefined") {
        window.removeEventListener("keydown", handleKeydown);
      }
    });
  }

  return {
    activeIndex,
    setActiveIndex,
    moveNext,
    movePrev,
    clearActive,
    handleKeydown
  };
}
