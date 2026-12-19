import fs from "node:fs";
import { createSSRApp, defineComponent, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it, vi } from "vitest";
import NotFoundPage from "./NotFoundPage.vue";

const pushMock = vi.fn();
const backMock = vi.fn();

vi.mock("vue-router", () => ({
  useRoute: () => ({ path: "/%E4%B8%8D%E5%AD%98%E5%9C%A8%E7%9A%84%E9%A1%B5%E9%9D%A2" }),
  useRouter: () => ({
    push: pushMock,
    back: backMock
  })
}));

const TButtonStub = defineComponent({
  name: "TButton",
  setup(_, { slots }) {
    return () => h("span", { class: "t-button-stub" }, [slots.icon?.(), slots.default?.()]);
  }
});

describe("NotFoundPage", () => {
  it("renders friendly 404 guidance with decoded path and all three recovery actions", async () => {
    const app = createSSRApp(NotFoundPage);
    app.component("t-button", TButtonStub);
    const html = await renderToString(app);

    expect(html).toContain("404");
    expect(html).toContain("页面不存在或链接已更新");
    expect(html).toContain("/不存在的页面");
    expect(html).toContain("返回首页");
    expect(html).toContain("返回上一页");
    expect(html).toContain("打开快捷搜索");
  });

  it("wires return-home, back, and quick-search Ctrl+K fallback actions cleanly", () => {
    const source = fs.readFileSync(new URL("./NotFoundPage.vue", import.meta.url), "utf8");
    expect(source).toContain('router.push("/首页")');
    expect(source).toContain("router.back()");
    expect(source).toContain('key: "k"');
    expect(source).toContain('router.push("/全局搜索")');
    expect(source).toContain("jg-responsive-flow");
  });
});
