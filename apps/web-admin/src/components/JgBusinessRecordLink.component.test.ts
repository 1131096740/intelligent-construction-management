import { readFileSync } from "node:fs";
import { createSSRApp, defineComponent, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { createMemoryHistory, createRouter } from "vue-router";
import { describe, expect, it, vi } from "vitest";
import { Link } from "tdesign-vue-next";
import { webAdminRoutes } from "../routes/route-records";
import JgBusinessRecordLink from "./JgBusinessRecordLink.vue";

function renderLink(props: Record<string, unknown>, slotText?: string) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: webAdminRoutes
  });
  const app = createSSRApp({
    render: () =>
      h(
        JgBusinessRecordLink,
        props,
        slotText !== undefined ? { default: () => slotText } : undefined
      )
  });
  app.component("TLink", Link);
  app.use(router);
  return renderToString(app);
}

describe("JgBusinessRecordLink V2", () => {
  it("defaults to same-tab (newTab=false) and automatically populates title in mono mode", async () => {
    const html = await renderLink({
      businessType: "contract",
      recordId: "HT-2026-001",
      label: "HT-2026-001",
      mono: true
    });

    expect(html).toContain("<a ");
    expect(html).not.toContain('target="_blank"');
    expect(html).not.toContain('rel="noopener noreferrer"');
    expect(html).toContain("HT-2026-001");
    expect(html).toContain('title="HT-2026-001"');
    expect(html).toContain("jg-mono-code");
    expect(html).toContain("jg-business-link--mono");
    expect(html).toContain("t-link");
  });

  it("renders target=_blank and rel=noopener noreferrer when newTab is explicitly true", async () => {
    const html = await renderLink({
      businessType: "company_transfer",
      recordId: "case-42",
      routeContext: { projectId: "proj-9" },
      label: "查看互转详情",
      newTab: true
    });

    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain("recordId=case-42");
    expect(html).toContain("projectId=proj-9");
    expect(html).toContain("查看互转详情");
  });

  it("supports button-primary, small/medium sizing, and mobile-primary appearances as semantic <a> elements", async () => {
    const createHtml = await renderLink({
      to: "/合同工作台/新建",
      appearance: "button-primary",
      size: "small",
      label: "新建合同"
    });
    expect(createHtml).toContain("<a ");
    expect(createHtml).not.toContain('target="_blank"');
    expect(createHtml).toContain("jg-business-link--button-primary");
    expect(createHtml).toContain("jg-business-link--small");
    expect(createHtml).toContain("新建合同");

    const mobileHtml = await renderLink({
      to: "/付款管理/FK-001",
      appearance: "mobile-primary",
      newTab: true,
      label: "去办理"
    });
    expect(mobileHtml).toContain("<a ");
    expect(mobileHtml).toContain('target="_blank"');
    expect(mobileHtml).toContain("jg-business-link--mobile-primary");

    const source = readFileSync(new URL("./JgBusinessRecordLink.vue", import.meta.url), "utf8");
    expect(source).toContain("height: var(--jg-layout-control-height)");
    expect(source).toContain("height: var(--jg-layout-control-height-sm)");
    expect(source).not.toContain("min-height: 28px");
    expect(source).toContain("text-overflow: ellipsis");
  });

  it("gracefully degrades to plain text when no route exists, target is unsafe, or disabled", async () => {
    const noRouteHtml = await renderLink({
      businessType: "unknown_entity",
      recordId: "id-1",
      label: "纯文本单号",
      mono: true
    });
    expect(noRouteHtml).not.toContain("<a ");
    expect(noRouteHtml).toContain("<span");
    expect(noRouteHtml).toContain('title="纯文本单号"');
    expect(noRouteHtml).toContain("纯文本单号");

    const disabledHtml = await renderLink({
      to: "/合同管理/HT-001",
      disabled: true,
      label: "不可点击"
    });
    expect(disabledHtml).not.toContain("<a ");
    expect(disabledHtml).toContain("不可点击");

    const unsafeHtml = await renderLink({
      to: "javascript:alert(1)",
      label: "拦截恶意协议"
    });
    expect(unsafeHtml).not.toContain("<a ");
    expect(unsafeHtml).toContain("拦截恶意协议");
  });

  it("performs SPA router.push on unmodified primary click by default (newTab=false)", async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: webAdminRoutes
    });
    const pushSpy = vi.spyOn(router, "push").mockResolvedValue(undefined);
    let capturedClick: ((event: MouseEvent) => void) | undefined;

    const app = createSSRApp({
      render: () =>
        h(JgBusinessRecordLink, {
          to: "/合同管理/HT-001",
          label: "同页跳转"
        })
    });
    app.component(
      "TLink",
      defineComponent({
        props: { href: String, target: String, rel: String },
        emits: ["click"],
        setup(props, { slots, emit }) {
          capturedClick = (event: MouseEvent) => emit("click", event);
          return () =>
            h("a", { href: props.href, target: props.target, rel: props.rel }, slots.default?.());
        }
      })
    );
    app.use(router);

    const html = await renderToString(app);
    expect(html).not.toContain('target="_blank"');
    expect(capturedClick).toBeDefined();

    const preventDefault = vi.fn();
    capturedClick!({
      button: 0,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      defaultPrevented: false,
      preventDefault,
      stopPropagation: vi.fn()
    } as unknown as MouseEvent);
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(pushSpy).toHaveBeenCalledWith("/合同管理/HT-001");

    pushSpy.mockClear();
    preventDefault.mockClear();
    capturedClick!({
      button: 0,
      metaKey: true,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      defaultPrevented: false,
      preventDefault,
      stopPropagation: vi.fn()
    } as unknown as MouseEvent);
    expect(preventDefault).not.toHaveBeenCalled();
    expect(pushSpy).not.toHaveBeenCalled();
  });
});
