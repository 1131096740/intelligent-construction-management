import { nextTick, ref } from "vue";
import { describe, expect, it, vi } from "vitest";
import {
  isEditableOrDialogTarget,
  shouldIgnoreListKeyboardEvent,
  useListKeyboardNav
} from "./use-list-keyboard-nav";

function createKeyEvent(
  key: string,
  overrides: Partial<KeyboardEvent> & { target?: EventTarget | null } = {}
): KeyboardEvent {
  return {
    key,
    keyCode: 0,
    isComposing: false,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    target: null,
    preventDefault: vi.fn(),
    ...overrides
  } as unknown as KeyboardEvent;
}

describe("useListKeyboardNav", () => {
  it("moves activeIndex with j/k, activates on Enter, and focuses search on /", async () => {
    const count = ref(3);
    const onActivate = vi.fn();
    const onFocusSearch = vi.fn();
    const nav = useListKeyboardNav({
      itemsCount: count,
      autoListen: false,
      onActivate,
      onFocusSearch
    });

    expect(nav.activeIndex.value).toBe(-1);

    const j1 = createKeyEvent("j");
    expect(nav.handleKeydown(j1)).toBe(true);
    expect(nav.activeIndex.value).toBe(0);
    expect(j1.preventDefault).toHaveBeenCalledTimes(1);

    expect(nav.handleKeydown(createKeyEvent("j"))).toBe(true);
    expect(nav.activeIndex.value).toBe(1);
    expect(nav.handleKeydown(createKeyEvent("j"))).toBe(true);
    expect(nav.activeIndex.value).toBe(2);
    // Clamps when loop=false
    expect(nav.handleKeydown(createKeyEvent("j"))).toBe(true);
    expect(nav.activeIndex.value).toBe(2);

    expect(nav.handleKeydown(createKeyEvent("k"))).toBe(true);
    expect(nav.activeIndex.value).toBe(1);

    const enter = createKeyEvent("Enter");
    expect(nav.handleKeydown(enter)).toBe(true);
    expect(onActivate).toHaveBeenCalledWith(1);
    expect(enter.preventDefault).toHaveBeenCalledTimes(1);

    const slash = createKeyEvent("/");
    expect(nav.handleKeydown(slash)).toBe(true);
    expect(onFocusSearch).toHaveBeenCalledTimes(1);
    expect(slash.preventDefault).toHaveBeenCalledTimes(1);

    // Clamps when list shrinks
    count.value = 1;
    await nextTick();
    expect(nav.activeIndex.value).toBe(0);

    // Resets when list becomes empty
    count.value = 0;
    await nextTick();
    expect(nav.activeIndex.value).toBe(-1);
  });

  it("ignores IME composing, modifier combos, inputs, contenteditable, and dialog targets", () => {
    const inputTarget = { tagName: "INPUT", closest: () => null } as unknown as EventTarget;
    const textareaTarget = { tagName: "TEXTAREA", closest: () => null } as unknown as EventTarget;
    const selectTarget = { tagName: "SELECT", closest: () => null } as unknown as EventTarget;
    const editableTarget = {
      tagName: "DIV",
      isContentEditable: true,
      closest: () => null
    } as unknown as EventTarget;
    const dialogTarget = {
      tagName: "DIV",
      closest: (selector: string) => (selector.includes("[role='dialog']") ? {} : null)
    } as unknown as EventTarget;

    for (const target of [inputTarget, textareaTarget, selectTarget, editableTarget, dialogTarget]) {
      expect(isEditableOrDialogTarget(target)).toBe(true);
      expect(shouldIgnoreListKeyboardEvent(createKeyEvent("j", { target }))).toBe(true);
    }

    expect(shouldIgnoreListKeyboardEvent(createKeyEvent("j", { isComposing: true }))).toBe(true);
    expect(shouldIgnoreListKeyboardEvent(createKeyEvent("j", { keyCode: 229 }))).toBe(true);
    expect(shouldIgnoreListKeyboardEvent(createKeyEvent("k", { metaKey: true }))).toBe(true);
    expect(shouldIgnoreListKeyboardEvent(createKeyEvent("k", { ctrlKey: true }))).toBe(true);
    expect(shouldIgnoreListKeyboardEvent(createKeyEvent("/", { altKey: true }))).toBe(true);

    const onActivate = vi.fn();
    const nav = useListKeyboardNav({
      itemsCount: ref(2),
      autoListen: false,
      onActivate
    });
    nav.setActiveIndex(0);
    const buttonTarget = {
      tagName: "BUTTON",
      closest: (selector: string) => (selector.includes("button") ? {} : null)
    } as unknown as EventTarget;
    expect(nav.handleKeydown(createKeyEvent("Enter", { target: buttonTarget }))).toBe(false);
    expect(onActivate).not.toHaveBeenCalled();
  });

  it("supports loop wrap-around when loop=true", () => {
    const nav = useListKeyboardNav({
      itemsCount: ref(2),
      loop: true,
      autoListen: false
    });
    nav.handleKeydown(createKeyEvent("k"));
    expect(nav.activeIndex.value).toBe(1);
    nav.handleKeydown(createKeyEvent("j"));
    expect(nav.activeIndex.value).toBe(0);
  });
});
