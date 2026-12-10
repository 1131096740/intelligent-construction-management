import { Input as TInput } from "tdesign-vue-next";
import { createSSRApp } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it } from "vitest";
import { syncInnerInputMode, vInputMode, type InputModeElementLike } from "../lib/input-mode";
import MoneyInput from "./MoneyInput.vue";
import YuanMoneyInput from "./YuanMoneyInput.vue";

function createElementNode(tagName: string, attrs: Record<string, string> = {}, children: MockElement[] = []) {
  const attributes = new Map<string, string>(Object.entries(attrs));
  const node: MockElement = {
    tagName,
    children,
    getAttribute(name: string) {
      return attributes.has(name) ? attributes.get(name)! : null;
    },
    setAttribute(name: string, value: string) {
      attributes.set(name, value);
    },
    removeAttribute(name: string) {
      attributes.delete(name);
    },
    querySelector(selector: string): InputModeElementLike | null {
      const queue = [...children];
      while (queue.length > 0) {
        const current = queue.shift()!;
        if (selector === "input.t-input__inner") {
          const classes = (current.getAttribute("class") ?? "").split(/\s+/);
          if (current.tagName.toUpperCase() === "INPUT" && classes.includes("t-input__inner")) {
            return current;
          }
        } else if (selector === "input") {
          if (current.tagName.toUpperCase() === "INPUT") {
            return current;
          }
        } else if (selector === "div[inputmode]") {
          if (current.tagName.toUpperCase() === "DIV" && current.getAttribute("inputmode") !== null) {
            return current;
          }
        }
        queue.push(...current.children);
      }
      return null;
    }
  };
  return node;
}

interface MockElement extends InputModeElementLike {
  tagName: string;
  children: MockElement[];
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  querySelector(selector: string): InputModeElementLike | null;
}

describe("MoneyInput, YuanMoneyInput, and vInputMode (#673)", () => {
  it("renders real TDesign TInput with inner input.t-input__inner and RMB uppercase + wan scale hint", async () => {
    const app = createSSRApp(MoneyInput, {
      modelValue: "125000",
      label: "付款金额"
    });
    app.component("t-input", TInput);

    const html = await renderToString(app);
    expect(html).toContain('class="t-input__inner"');
    expect(html).toContain("人民币大写：壹拾贰万伍仟元整 · 约 12.50 万元");
  });

  it("suppresses RMB hint below 1000 yuan or when showRmbHint is false", async () => {
    const smallApp = createSSRApp(MoneyInput, {
      modelValue: "888.50",
      label: "小额费用"
    });
    smallApp.component("t-input", TInput);
    expect(await renderToString(smallApp)).not.toContain("人民币大写");

    const hiddenApp = createSSRApp(MoneyInput, {
      modelValue: "125000",
      label: "付款金额",
      showRmbHint: false
    });
    hiddenApp.component("t-input", TInput);
    expect(await renderToString(hiddenApp)).not.toContain("人民币大写");
  });

  it("renders real TDesign TInput and RMB uppercase hint for YuanMoneyInput from cents value", async () => {
    const app = createSSRApp(YuanMoneyInput, {
      modelValue: "123456789"
    });
    app.component("t-input", TInput);

    const html = await renderToString(app);
    expect(html).toContain('class="t-input__inner"');
    expect(html).toContain("人民币大写：壹佰贰拾叁万肆仟伍佰陆拾柒元捌角玖分 · 约 123.46 万元");
  });

  it("applies inputmode=decimal directly onto inner <input class=\"t-input__inner\"> and strips wrapper inputmode", () => {
    const innerInput = createElementNode("INPUT", { class: "t-input__inner", type: "text" });
    const innerDiv = createElementNode("DIV", { class: "t-input" }, [innerInput]);
    const wrapDiv = createElementNode("DIV", { class: "t-input__wrap", inputmode: "decimal" }, [innerDiv]);

    const target = syncInnerInputMode(wrapDiv, "decimal");
    expect(target).toBe(innerInput);
    expect(innerInput.getAttribute("inputmode")).toBe("decimal");
    expect(wrapDiv.getAttribute("inputmode")).toBeNull();

    // Also works for TInputNumber nested structure via vInputMode mounted/updated hooks.
    const numInput = createElementNode("INPUT", { class: "t-input__inner", type: "text" });
    const numWrap = createElementNode("DIV", { class: "t-input__wrap", inputmode: "decimal" }, [
      createElementNode("DIV", { class: "t-input" }, [numInput])
    ]);
    const numRoot = createElementNode("DIV", { class: "t-input-number" }, [numWrap]);

    vInputMode.mounted?.(numRoot as unknown as HTMLElement, { value: "decimal" } as never, null as never, null as never);
    expect(numInput.getAttribute("inputmode")).toBe("decimal");
    expect(numWrap.getAttribute("inputmode")).toBeNull();

    vInputMode.updated?.(numRoot as unknown as HTMLElement, { value: "numeric" } as never, null as never, null as never);
    expect(numInput.getAttribute("inputmode")).toBe("numeric");
  });
});
