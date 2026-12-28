import { describe, expect, it } from "vitest";
import {
  createImeCompositionGuard,
  DEFAULT_IME_COMPOSITION_GRACE_MS,
  isImeEnterEvent
} from "./ime";

describe("IME enter & composition guard", () => {
  it("detects standard isComposing and legacy keyCode/which 229 enter events", () => {
    expect(isImeEnterEvent(undefined)).toBe(false);
    expect(isImeEnterEvent(null)).toBe(false);
    expect(isImeEnterEvent({ key: "Enter", isComposing: false, keyCode: 13 } as KeyboardEvent)).toBe(
      false
    );
    expect(isImeEnterEvent({ key: "Enter", isComposing: true, keyCode: 13 } as KeyboardEvent)).toBe(
      true
    );
    expect(isImeEnterEvent({ key: "Enter", isComposing: false, keyCode: 229 } as KeyboardEvent)).toBe(
      true
    );
    expect(
      isImeEnterEvent({ key: "Enter", isComposing: false, keyCode: 0, which: 229 } as KeyboardEvent)
    ).toBe(true);
  });

  it("blocks enter during composition and within the post-compositionend grace window", () => {
    let clock = 1000;
    const guard = createImeCompositionGuard(DEFAULT_IME_COMPOSITION_GRACE_MS, () => clock);
    const plainEnter = { key: "Enter", isComposing: false, keyCode: 13 } as KeyboardEvent;

    // Fresh state allows normal Enter
    expect(guard.isComposingOrRecent()).toBe(false);
    expect(guard.shouldIgnoreEnter(plainEnter)).toBe(false);

    // Active composition blocks Enter even without event flags
    guard.onCompositionStart();
    expect(guard.isComposingOrRecent()).toBe(true);
    expect(guard.shouldIgnoreEnter(plainEnter)).toBe(true);
    expect(guard.shouldIgnoreEnter(undefined)).toBe(true);

    // Immediately after compositionend (Safari / WKWebView / Huawei IME), Enter stays blocked within graceMs
    guard.onCompositionEnd();
    expect(guard.isComposingOrRecent()).toBe(true);
    expect(guard.shouldIgnoreEnter(plainEnter)).toBe(true);

    clock += DEFAULT_IME_COMPOSITION_GRACE_MS;
    expect(guard.shouldIgnoreEnter(plainEnter)).toBe(true);

    // After grace window expires, normal Enter is allowed again
    clock += 1;
    expect(guard.isComposingOrRecent()).toBe(false);
    expect(guard.shouldIgnoreEnter(plainEnter)).toBe(false);

    // Direct IME event still blocked even outside grace window
    expect(
      guard.shouldIgnoreEnter({ key: "Enter", isComposing: false, keyCode: 229 } as KeyboardEvent)
    ).toBe(true);

    // reset() clears active composition and grace window immediately
    guard.onCompositionStart();
    guard.reset();
    expect(guard.isComposingOrRecent()).toBe(false);
    expect(guard.shouldIgnoreEnter(plainEnter)).toBe(false);
  });
});
