import { readFileSync } from "node:fs";
import { createSSRApp, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { createMemoryHistory, createRouter } from "vue-router";
import { describe, expect, it } from "vitest";
import JgMetricStrip, {
  parseMetricCurrencyValue,
  resolveMetricMetaSegments,
  type JgMetricStripItem
} from "./JgMetricStrip.vue";

async function renderMetricStrip(props: {
  items: readonly JgMetricStripItem[];
  ariaLabel?: string;
}) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: "/:pathMatch(.*)*", component: { render: () => h("div") } }]
  });
  await router.push("/");
  await router.isReady();

  const app = createSSRApp({
    render() {
      return h(JgMetricStrip, props);
    }
  });
  app.use(router);
  return renderToString(app);
}

function stripTags(html: string): string {
  return html.replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]+>/g, "");
}

describe("JgMetricStrip C-tier hero elevation, financial amount grammar, and meta wrapping", () => {
  it("parses currency amounts with optional sign and fractional digits while leaving non-currency values intact", () => {
    expect(parseMetricCurrencyValue("¥23,243,051.00")).toEqual({
      sign: "",
      currency: "¥",
      integer: "23,243,051",
      fraction: ".00"
    });
    expect(parseMetricCurrencyValue("-¥30,039,363.08")).toEqual({
      sign: "-",
      currency: "¥",
      integer: "30,039,363",
      fraction: ".08"
    });
    expect(parseMetricCurrencyValue("−¥1,234.50")).toEqual({
      sign: "−",
      currency: "¥",
      integer: "1,234",
      fraction: ".50"
    });
    expect(parseMetricCurrencyValue("+¥500.00")).toEqual({
      sign: "+",
      currency: "¥",
      integer: "500",
      fraction: ".00"
    });
    expect(parseMetricCurrencyValue("暂无数据")).toBeNull();
    expect(parseMetricCurrencyValue("¥100")).toBeNull();
    expect(parseMetricCurrencyValue("¥100.00 ~ ¥200.00")).toBeNull();
  });

  it("splits middot-delimited meta text into phrase segments with safe nowrap threshold", () => {
    expect(resolveMetricMetaSegments("经营收入 ¥42,040,000.00 · 经营成本 ¥30,039,363.08")).toEqual([
      { text: "经营收入 ¥42,040,000.00", nowrap: true },
      { text: "经营成本 ¥30,039,363.08", nowrap: true }
    ]);
    expect(
      resolveMetricMetaSegments("下游应付及预留锁定 ¥300.00（含应付 ¥200.00 · 预留与争议 ¥100.00）")
    ).toEqual([
      { text: "下游应付及预留锁定 ¥300.00（含应付 ¥200.00", nowrap: false },
      { text: "预留与争议 ¥100.00）", nowrap: true }
    ]);
    expect(resolveMetricMetaSegments("预留与争议锁定 ¥9,200,000.00")).toEqual([]);
  });

  it("renders jg-elevation-hero, splits currency/fraction spans with identical textContent, and wraps middot meta phrases", async () => {
    const html = await renderMetricStrip({
      ariaLabel: "项目核心经营指标",
      items: [
        {
          label: "按现金算最多可分",
          value: "¥23,243,051.00",
          meta: "实际到账 ¥44,240,000.00 · 已实付 ¥104,000.00",
          hint: "查看资金池明细",
          to: "/资金账户/内部银行总表",
          isHero: true
        },
        {
          label: "当前经营毛利",
          value: "-¥30,039,363.08",
          meta: "经营收入 ¥42,040,000.00 · 经营成本 ¥30,039,363.08",
          tone: "danger"
        },
        {
          label: "按利润算最多可分",
          value: "暂无数据",
          meta: "预留与争议锁定 ¥9,200,000.00"
        }
      ]
    });

    expect(html).toContain('class="jg-metric-strip jg-elevation-hero"');
    expect(html).toMatch(
      /<span class="jg-metric-strip__currency"[^>]*>¥<\/span>23,243,051<span class="jg-metric-strip__fraction"[^>]*>\.00<\/span>/
    );
    expect(html).toMatch(
      /-<!--\]--><span class="jg-metric-strip__currency"[^>]*>¥<\/span>30,039,363<span class="jg-metric-strip__fraction"[^>]*>\.08<\/span>/
    );
    expect(html).toMatch(
      /<span class="(?:jg-metric-strip__meta-segment jg-metric-strip__meta-segment--nowrap|jg-metric-strip__meta-segment--nowrap jg-metric-strip__meta-segment)"[^>]*>经营成本 ¥30,039,363\.08<\/span>/
    );

    const plain = stripTags(html);
    expect(plain).toContain("¥23,243,051.00");
    expect(plain).toContain("-¥30,039,363.08");
    expect(plain).toContain("暂无数据");
    expect(plain).toContain("经营收入 ¥42,040,000.00 · 经营成本 ¥30,039,363.08");
    expect(plain).toContain("预留与争议锁定 ¥9,200,000.00");
  });

  it("mounts surface/hero utility classes on JgMetricStrip & JgPeriodContextBar with zero scoped box-shadow or transform", () => {
    const stripSource = readFileSync(new URL("./JgMetricStrip.vue", import.meta.url), "utf8");
    const stripStyle = stripSource.match(/<style[^>]*>([\s\S]*?)<\/style>/i)?.[1] ?? "";
    const barSource = readFileSync(new URL("./JgPeriodContextBar.vue", import.meta.url), "utf8");
    const barStyle = barSource.match(/<style[^>]*>([\s\S]*?)<\/style>/i)?.[1] ?? "";

    expect(stripSource).toContain('class="jg-metric-strip jg-elevation-hero"');
    expect(stripStyle).not.toMatch(/\bbox-shadow\s*:/i);
    expect(stripStyle).not.toMatch(/\btransform\s*:/i);
    expect(stripStyle).toContain("@media (hover: hover)");
    expect(stripStyle).toContain(".jg-metric-strip__value--hero .jg-metric-strip__currency");
    expect(stripStyle).toContain("font-size: 0.62em;");
    expect(stripStyle).toContain(".jg-metric-strip__value--hero .jg-metric-strip__fraction");

    expect(barSource).toContain('class="jg-period-context-bar jg-surface-panel"');
    expect(barStyle).not.toMatch(/\bbox-shadow\s*:/i);
  });

  it("sets data-count and data-mobile-layout for 2x2 even grid vs odd full-width lead-span with mobile CSS rules", async () => {
    const html4 = await renderMetricStrip({
      items: [
        { label: "指标一", value: "¥23,243,051.00", isHero: true, to: "/资金账户/内部银行总表" },
        { label: "指标二", value: "¥12,000,000.00" },
        { label: "指标三", value: "¥2,800,000.00" },
        { label: "指标四", value: "¥9,160,000.00", to: "/付款管理" }
      ]
    });
    expect(html4).toContain('data-count="4"');
    expect(html4).toContain('data-mobile-layout="grid-2"');

    const html3 = await renderMetricStrip({
      items: [
        { label: "最多可分（现金/利润同额）", value: "¥23,243,051.00", isHero: true, to: "/资金账户/内部银行总表" },
        { label: "当前经营毛利", value: "¥29,795,511.44" },
        { label: "下游应付余额", value: "¥9,240,699.07", to: "/付款管理" }
      ]
    });
    expect(html3).toContain('data-count="3"');
    expect(html3).toContain('data-mobile-layout="lead-span"');

    const html1 = await renderMetricStrip({
      items: [{ label: "单指标", value: "¥100.00", isHero: true }]
    });
    expect(html1).toContain('data-count="1"');
    expect(html1).toContain('data-mobile-layout="single"');

    const stripSource = readFileSync(new URL("./JgMetricStrip.vue", import.meta.url), "utf8");
    const stripStyle = stripSource.match(/<style[^>]*>([\s\S]*?)<\/style>/i)?.[1] ?? "";
    expect(stripStyle).toContain("grid-template-columns: repeat(2, minmax(0, 1fr));");
    expect(stripStyle).toContain('[data-mobile-layout="lead-span"] .jg-metric-strip__cell:first-child');
    expect(stripStyle).toContain("grid-column: 1 / -1;");
    expect(stripStyle).toContain(".jg-metric-strip__meta,\n  .jg-metric-strip__hint:not(.is-warning)");
    expect(stripStyle).toContain('content: "\\203A";');
    expect(stripStyle).toContain("clamp(var(--jg-font-size-section-title)");
  });
});
