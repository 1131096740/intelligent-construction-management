import type { ObjectDirective } from "vue";

export type SupportedInputMode = "decimal" | "numeric" | "tel" | "text" | "search" | "email" | "url";

export interface InputModeElementLike {
  tagName?: string;
  getAttribute?(name: string): string | null;
  setAttribute?(name: string, value: string): void;
  removeAttribute?(name: string): void;
  querySelector?(selector: string): InputModeElementLike | null;
}

/**
 * TDesign `<t-input>` / `<t-input-number>` do not forward `inputmode` into their
 * inner `<input class="t-input__inner">`; attributes fall through onto the wrapper `<div>`.
 * This helper applies `inputmode` directly to the real inner `<input>` element so mobile
 * browsers open the decimal/numeric keypad reliably, and strips any stray `inputmode` on
 * non-input wrapper nodes.
 */
export function syncInnerInputMode(
  root: InputModeElementLike | null | undefined,
  mode: SupportedInputMode = "decimal"
): InputModeElementLike | null {
  if (!root) return null;
  const tag = root.tagName?.toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA") {
    if (root.getAttribute?.("inputmode") !== mode) {
      root.setAttribute?.("inputmode", mode);
    }
    return root;
  }

  const input =
    root.querySelector?.("input.t-input__inner") ??
    root.querySelector?.("input") ??
    null;

  if (root.getAttribute?.("inputmode") !== null && root.getAttribute?.("inputmode") !== undefined) {
    root.removeAttribute?.("inputmode");
  }

  const strayWrapper = root.querySelector?.("div[inputmode]");
  if (strayWrapper) {
    strayWrapper.removeAttribute?.("inputmode");
  }

  if (input && input.getAttribute?.("inputmode") !== mode) {
    input.setAttribute?.("inputmode", mode);
  }
  return input;
}

export const vInputMode: ObjectDirective<HTMLElement, SupportedInputMode | undefined> = {
  mounted(el, binding) {
    syncInnerInputMode(el, binding.value ?? "decimal");
  },
  updated(el, binding) {
    syncInnerInputMode(el, binding.value ?? "decimal");
  }
};
