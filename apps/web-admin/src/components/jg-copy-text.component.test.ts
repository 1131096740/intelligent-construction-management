import { createSSRApp, defineComponent, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it, vi } from "vitest";
import { copyTextToClipboard, isCopyableBusinessText } from "../lib/clipboard";
import JgCopyText from "./JgCopyText.vue";

const TTooltipStub = defineComponent({
  name: "TTooltip",
  props: { content: { type: String, default: "" } },
  setup(props, { slots }) {
    return () => h("span", { "data-tooltip": props.content }, slots.default?.());
  }
});

const TButtonStub = defineComponent({
  name: "TButton",
  props: {
    ariaLabel: { type: String, default: "" },
    title: { type: String, default: "" }
  },
  setup(props, { slots }) {
    return () =>
      h(
        "span",
        { class: "t-button-stub", "data-aria-label": props.ariaLabel, "data-title": props.title },
        slots.default?.()
      );
  }
});

describe("clipboard and JgCopyText", () => {
  it("recognizes real business codes/accounts while ignoring empty placeholders", () => {
    expect(isCopyableBusinessText("HT-2026-018")).toBe(true);
    expect(isCopyableBusinessText("91510100MA61234567")).toBe(true);
    expect(isCopyableBusinessText("6222021001123456789")).toBe(true);

    expect(isCopyableBusinessText("")).toBe(false);
    expect(isCopyableBusinessText("-")).toBe(false);
    expect(isCopyableBusinessText("—")).toBe(false);
    expect(isCopyableBusinessText("未填写")).toBe(false);
    expect(isCopyableBusinessText("待补充")).toBe(false);
    expect(isCopyableBusinessText(null)).toBe(false);
  });

  it("writes via Clipboard API when available and falls back to execCommand when rejected", async () => {
    const writeText = vi.fn(async () => undefined);
    await expect(copyTextToClipboard("HT-2026-018", { clipboard: { writeText } })).resolves.toBe(
      true
    );
    expect(writeText).toHaveBeenCalledWith("HT-2026-018");

    const appended: unknown[] = [];
    const removed = vi.fn();
    const fakeTextarea = {
      value: "",
      style: {} as Record<string, string>,
      setAttribute: vi.fn(),
      focus: vi.fn(),
      select: vi.fn(),
      setSelectionRange: vi.fn(),
      remove: removed
    };
    const fakeDoc = {
      body: { appendChild: (el: unknown) => appended.push(el) },
      createElement: () => fakeTextarea,
      execCommand: vi.fn(() => true)
    } as unknown as Document;

    await expect(
      copyTextToClipboard("6222021001123456789", {
        clipboard: {
          writeText: vi.fn(async () => {
            throw new Error("clipboard blocked");
          })
        },
        documentRef: fakeDoc
      })
    ).resolves.toBe(true);
    expect(appended).toHaveLength(1);
    expect(fakeTextarea.value).toBe("6222021001123456789");
    expect(removed).toHaveBeenCalledTimes(1);
  });

  it("renders mono code and accessible copy trigger for real text, and omits trigger for placeholders", async () => {
    const app = createSSRApp(JgCopyText, {
      text: "HT-2026-018",
      label: "合同编号"
    });
    app.component("t-tooltip", TTooltipStub);
    app.component("t-button", TButtonStub);
    const html = await renderToString(app);
    expect(html).toContain("HT-2026-018");
    expect(html).toContain("jg-mono-code");
    expect(html).toContain('data-aria-label="复制合同编号：HT-2026-018"');
    expect(html).toContain('data-title="复制合同编号"');

    const emptyApp = createSSRApp(JgCopyText, {
      text: "未填写",
      label: "税号"
    });
    emptyApp.component("t-tooltip", TTooltipStub);
    emptyApp.component("t-button", TButtonStub);
    const emptyHtml = await renderToString(emptyApp);
    expect(emptyHtml).toContain("未填写");
    expect(emptyHtml).not.toContain("t-button-stub");
  });

  it("defaults showToast to false and uses check icon + tooltip without width-expanding copied text", async () => {
    const fs = await import("node:fs");
    const source = fs.readFileSync(new URL("./JgCopyText.vue", import.meta.url), "utf8");
    expect(source).toContain("showToast: false");
    expect(source).not.toContain("jg-copy-text__copied-label");
    expect(source).toContain("copied ? 'check' : 'copy'");
    expect(source).toContain('copied.value ? "已复制"');
    expect(source).toContain("toastWarning");
    expect(source).toContain("toastSuccess");
    expect(source).toContain("min-height: 24px;");
    expect(source).toContain("min-width: 24px;");
    expect(source).not.toContain("min-width: 36px;");
    expect(source).not.toContain("min-height: 36px;");
    expect(source).toContain(".jg-copy-text__trigger::before");
    expect(source).toContain("width: 44px;");
    expect(source).toContain("height: 44px;");
    expect(source).toContain("overflow: visible;");
    expect(source).toContain(':title="tooltipContent"');
  });

  it("supports custom default slot content while preserving clipboard copy trigger", async () => {
    const app = createSSRApp({
      render() {
        return h(
          JgCopyText,
          { text: "1320000.50", label: "金额", mono: false },
          {
            default: () =>
              h("span", { class: "custom-amount-slot" }, [
                h("span", { class: "jg-amount__symbol" }, "¥"),
                "1,320,000.50"
              ])
          }
        );
      }
    });
    app.component("t-tooltip", TTooltipStub);
    app.component("t-button", TButtonStub);

    const html = await renderToString(app);
    expect(html).toContain("custom-amount-slot");
    expect(html).toContain('<span class="jg-amount__symbol">¥</span>1,320,000.50');
    expect(html).toContain('data-aria-label="复制金额：1320000.50"');
    expect(html).toContain("t-button-stub");
  });
});
