import { createSSRApp, defineComponent, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it } from "vitest";
import JgStatusTag from "./JgStatusTag.vue";

const TTagStub = defineComponent({
  name: "TTag",
  props: {
    size: { type: String, default: "" },
    theme: { type: String, default: "" },
    variant: { type: String, default: "" }
  },
  setup(props, { slots, attrs }) {
    return () =>
      h(
        "span",
        {
          class: ["t-tag-stub", attrs.class],
          "data-theme": props.theme,
          "data-variant": props.variant,
          "data-size": props.size
        },
        slots.default?.()
      );
  }
});

describe("JgStatusTag", () => {
  it("always renders light variant with semantic tone class and micro status dot by default", async () => {
    const app = createSSRApp(JgStatusTag, { label: "已生效", tone: "success" });
    app.component("t-tag", TTagStub);
    const html = await renderToString(app);
    expect(html).toContain('data-variant="light"');
    expect(html).toContain('data-theme="success"');
    expect(html).toContain("jg-status-tag--success");
    expect(html).toContain("jg-status-tag__dot");
    expect(html).toContain("已生效");
  });

  it("allows hiding the dot when dot=false and falls back to '—' for blank labels", async () => {
    const app = createSSRApp(JgStatusTag, { label: "   ", tone: "warning", dot: false });
    app.component("t-tag", TTagStub);
    const html = await renderToString(app);
    expect(html).toContain('data-variant="light"');
    expect(html).toContain("jg-status-tag--warning");
    expect(html).not.toContain("jg-status-tag__dot");
    expect(html).toContain(">—</span>");
  });
});
