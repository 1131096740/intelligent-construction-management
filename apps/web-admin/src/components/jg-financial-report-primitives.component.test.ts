import { readFileSync } from "node:fs";
import { createSSRApp, defineComponent, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { createMemoryHistory, createRouter } from "vue-router";
import { describe, expect, it } from "vitest";
import JgAccountingTable from "./JgAccountingTable.vue";
import JgMetricStrip from "./JgMetricStrip.vue";
import JgPeriodContextBar from "./JgPeriodContextBar.vue";
import JgStatusBar, { parseStatusBarMetaItems } from "./JgStatusBar.vue";

function createPassthroughStub(name: string, tag = "div") {
  return defineComponent({
    name,
    inheritAttrs: false,
    setup(_props, { attrs, slots }) {
      return () => h(tag, { "data-stub": name, ...attrs }, slots.default?.());
    }
  });
}

async function renderComponent(
  component: Parameters<typeof h>[0],
  props: Record<string, unknown>,
  slots: Record<string, () => unknown> = {}
) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: "/:pathMatch(.*)*", component: { render: () => h("div") } }]
  });
  await router.push("/");
  await router.isReady();

  const app = createSSRApp({
    render() {
      return h(component, props, slots);
    }
  });
  app.use(router);
  app.component("TPopup", createPassthroughStub("TPopup", "span"));
  app.component("TButton", createPassthroughStub("TButton", "button"));
  app.component("TTag", createPassthroughStub("TTag", "span"));
  return renderToString(app);
}

const primitiveSources = [
  {
    name: "JgPeriodContextBar.vue",
    content: readFileSync(new URL("./JgPeriodContextBar.vue", import.meta.url), "utf8")
  },
  {
    name: "JgMetricStrip.vue",
    content: readFileSync(new URL("./JgMetricStrip.vue", import.meta.url), "utf8")
  },
  {
    name: "JgStatusBar.vue",
    content: readFileSync(new URL("./JgStatusBar.vue", import.meta.url), "utf8")
  },
  {
    name: "JgAccountingTable.vue",
    content: readFileSync(new URL("./JgAccountingTable.vue", import.meta.url), "utf8")
  }
];

describe("financial-report primitives (JgPeriodContextBar / JgMetricStrip / JgStatusBar / JgAccountingTable)", () => {
  it("enforces zero raw <t-tag>, zero pseudo-icons, zero shadows, and zero hardcoded colors across all four primitives", () => {
    for (const file of primitiveSources) {
      const template = file.content.match(/<template[^>]*>([\s\S]*)<\/template>/i)?.[1] ?? "";
      const style = file.content.match(/<style[^>]*>([\s\S]*?)<\/style>/i)?.[1] ?? "";

      expect(template, `${file.name} should not use raw <t-tag>`).not.toMatch(/<t-tag\b/i);
      expect(template, `${file.name} should not contain pseudo-icons`).not.toMatch(/[→◐✔✗↗◉]/);
      expect(style, `${file.name} should not declare box-shadow`).not.toMatch(/\bbox-shadow\s*:/i);
      expect(style, `${file.name} should not hardcode hex colors`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(style, `${file.name} should not hardcode rgb/rgba colors`).not.toMatch(/\brgba?\s*\(/i);
    }
  });

  it("JgPeriodContextBar renders title, picker/actions slots, neutral 12px mode label, dot JgStatusTag, and asOfDate without raw <t-tag>", async () => {
    const html = await renderComponent(
      JgPeriodContextBar,
      {
        title: "项目经营",
        asOfDate: "2026-12-26",
        modeLabel: "我方自营总包 · 云南建工总包公司",
        integrityLabel: "历史已付可能未补录完，可分配金额仅供参考",
        integrityTone: "warning"
      },
      {
        picker: () => h("span", { class: "picker-slot" }, "PRJ-01 示范项目"),
        actions: () => h("span", { class: "actions-slot" }, "新建项目")
      }
    );

    expect(html).toContain("项目经营");
    expect(html).toContain("PRJ-01 示范项目");
    expect(html).toContain("新建项目");
    expect(html).toContain("jg-period-context-bar__mode");
    expect(html).toContain("我方自营总包 · 云南建工总包公司");
    expect(html).toContain('data-variant="dot"');
    expect(html).toContain('data-theme="warning"');
    expect(html).toContain("历史已付可能未补录完，可分配金额仅供参考");
    expect(html).toContain("基准日");
    expect(html).toContain("2026-12-26");
    expect(html).not.toContain("<t-tag");
    expect(html).not.toContain('data-stub="TTag"');
  });

  it("JgMetricStrip renders single-hero 1.55fr + 1fr x 3 white strip, honest muted hero guard, danger tone, RouterLink drilldown, and zero arrows", async () => {
    const html = await renderComponent(JgMetricStrip, {
      ariaLabel: "项目核心经营指标",
      items: [
        {
          label: "按现金算最多可分",
          value: "¥44,040,000.00",
          meta: "实际到账 ¥44,240,000.00 · 已实付 ¥104,000.00",
          hint: "查看资金池明细",
          warningHint: "口径核对修复中，请勿据此分配（已录已实付偏低，仅供参考）",
          tone: "muted",
          to: { path: "/资金账户/内部银行总表", query: { projectId: "p1" } },
          isHero: true
        },
        {
          label: "当前经营毛利",
          value: "¥12,000,000.00",
          meta: "经营收入 ¥42,040,000.00 · 经营成本 ¥30,040,000.00",
          hint: "对比多项目盈亏",
          to: { path: "/财务报表中心", query: { tab: "projects" } }
        },
        {
          label: "按利润算最多可分",
          value: "¥2,800,000.00",
          meta: "预留与争议锁定 ¥9,200,000.00"
        },
        {
          label: "下游应付余额",
          value: "¥9,160,000.00",
          meta: "审批中 ¥0.00 · 待付 ¥500,000.00",
          hint: "钻取付款台账",
          tone: "danger",
          to: "/付款管理"
        }
      ]
    });

    expect(html).toContain('aria-label="项目核心经营指标"');
    expect(html).toContain('data-hero="true"');
    expect(html).toContain("jg-metric-strip__value--hero");
    expect(html).toContain("is-muted");
    expect(html).toContain("is-danger");
    expect(html).toContain("is-warning");
    expect(html).toContain("口径核对修复中，请勿据此分配（已录已实付偏低，仅供参考）");
    expect(html).toContain('href="/资金账户/内部银行总表?projectId=p1"');
    expect(html).toContain('href="/付款管理"');
    expect(html).not.toContain("→");

    const stripSource = primitiveSources[1].content;
    expect(stripSource).toContain("grid-template-columns: minmax(0, 1.55fr) repeat(3, minmax(0, 1fr));");
    expect(stripSource).toContain("overflow: hidden;");
    expect(stripSource).toContain("white-space: normal;");
    expect(stripSource).toContain("border-inline-start: var(--jg-border-width-base) solid var(--jg-color-border-subtle);");
    expect(stripSource).toMatch(/\.jg-metric-strip__value\.is-muted\s*\{[^}]*color:\s*var\(--jg-color-text-secondary\);/s);
    expect(stripSource).toContain("var(--jg-font-size-hero-amount)");
    expect(stripSource).toContain("var(--jg-font-size-summary-value)");
    expect(stripSource).toContain("background: var(--jg-color-bg-table-hover);");
    expect(stripSource).not.toContain("var(--jg-color-brand");
  });

  it("JgStatusBar renders visible non-zero segments including tiny 0.2% widths, restrained tones, and role=status warning when unreconciled", async () => {
    const html = await renderComponent(JgStatusBar, {
      title: "项目资金水位拆解",
      meta: "到账参考 ¥44,240,000.00 · 按现金算最多可分 ¥44,040,000.00",
      reconciled: false,
      reconcileWarning: "三项合计与到账参考存在差额（口径核对修复中）",
      segments: [
        {
          key: "paid",
          label: "已实付",
          amountLabel: "¥104,000.00",
          pct: 0,
          pctText: "0.2%",
          tone: "spent"
        },
        {
          key: "locked",
          label: "预留与争议锁定",
          amountLabel: "¥0.00",
          pct: 0,
          pctText: "0%",
          tone: "locked"
        },
        {
          key: "free",
          label: "按现金算最多可分",
          amountLabel: "¥44,040,000.00",
          pct: 99,
          pctText: "99.8%",
          tone: "free"
        },
        {
          key: "risk",
          label: "超付风险",
          amountLabel: "¥1,000.00",
          pct: 1,
          pctText: "0.1%",
          tone: "risk"
        }
      ]
    });

    expect(html).toContain("项目资金水位拆解");
    expect(html).toContain('data-segment-key="paid"');
    expect(html).not.toContain('data-segment-key="locked"');
    expect(html).toContain('data-segment-key="free"');
    expect(html).toContain('data-segment-key="risk"');
    expect(html).toContain("已实付");
    expect(html).toContain("0.2%");
    expect(html).toContain("预留与争议锁定");
    expect(html).toContain('role="status"');
    expect(html).toContain("三项合计与到账参考存在差额（口径核对修复中）");

    const cleanHtml = await renderComponent(JgStatusBar, {
      title: "项目资金水位拆解",
      reconciled: true,
      reconcileWarning: "不应显示",
      segments: [
        {
          key: "paid",
          label: "已实付",
          amountLabel: "¥500.00",
          pct: 50,
          pctText: "50.0%",
          tone: "spent"
        },
        {
          key: "locked",
          label: "下游应付及预留锁定",
          amountLabel: "¥300.00",
          pct: 30,
          pctText: "30.0%",
          tone: "locked",
          detail: "含应付 ¥200.00 · 预留与争议 ¥100.00"
        },
        {
          key: "free",
          label: "按现金算最多可分",
          amountLabel: "¥200.00",
          pct: 20,
          pctText: "20.0%",
          tone: "free"
        }
      ]
    });
    expect(cleanHtml).not.toContain('role="status"');
    expect(cleanHtml).not.toContain("不应显示");
    expect(cleanHtml).toContain("下游应付及预留锁定");
    expect(cleanHtml).toContain("含应付 ¥200.00 · 预留与争议 ¥100.00");
    expect(cleanHtml).toContain(
      'title="下游应付及预留锁定 ¥300.00（30.0%）：含应付 ¥200.00 · 预留与争议 ¥100.00"'
    );

    const barSource = primitiveSources[2].content;
    expect(barSource).toContain("height: var(--jg-space-sm);");
    expect(barSource).toContain("border-radius: var(--jg-radius-pill);");
    expect(barSource).toContain("min-width: 3px;");
    expect(barSource).toContain("background: var(--jg-data-spent);");
    expect(barSource).toContain("background: var(--jg-color-border-strong);");
    expect(barSource).toContain("background: var(--jg-color-success);");
    expect(barSource).toContain("background: var(--jg-color-danger);");
  });

  it("JgStatusBar allows meta to wrap cleanly at · boundaries while keeping individual amounts unbroken at 390px", async () => {
    const meta = "到账参考 ¥44,240,000.00 · 剩余可用 ¥23,243,051.00";
    const parsed = parseStatusBarMetaItems(meta);
    expect(parsed).toHaveLength(2);
    expect(parsed[1]?.tokens).toEqual([
      { text: "剩余可用 ", isAmount: false },
      { text: "¥23,243,051.00", isAmount: true }
    ]);

    const html = await renderComponent(JgStatusBar, {
      title: "资金水位",
      meta,
      segments: [
        {
          key: "free",
          label: "剩余可用",
          amountLabel: "¥23,243,051.00",
          pct: 52.5,
          pctText: "52.5%",
          tone: "free"
        }
      ]
    });

    // Outer meta wrapper must NOT lock the entire string in .jg-money nowrap
    expect(html).toContain('class="jg-status-bar__meta"');
    expect(html).not.toContain('class="jg-status-bar__meta jg-money"');
    expect(html).toContain('class="jg-status-bar__meta-item"');
    expect(html).toMatch(/class="jg-status-bar__meta-amount jg-money"[^>]*>¥23,243,051\.00<\/span>/);

    const barSource = primitiveSources[2].content;
    expect(barSource).toMatch(/\.jg-status-bar__meta\s*\{[^}]*flex-wrap:\s*wrap;[^}]*white-space:\s*normal;/s);
  });

  it("JgAccountingTable renders borderless grouped rows, subtotal/double-rule total lines, L3 empty dash placeholders, zero-note fallback, and footer slot", async () => {
    const html = await renderComponent(
      JgAccountingTable,
      {
        title: "经营口径",
        helpTerm: "含税合同额",
        items: [
          { label: "生效合同额", value: "¥5,000,000.00", helpTerm: "含税合同额", group: "contract" },
          { label: "业主已结算", value: "暂无数据", group: "owner" },
          { label: "业主未付", value: "-", group: "owner" },
          { label: "经营收入", value: "¥4,200,000.00", group: "income", emphasis: "subtotal" },
          { label: "经营成本", value: "¥3,000,000.00", group: "cost", emphasis: "subtotal" },
          { label: "毛利", value: "¥1,200,000.00", group: "cost", emphasis: "total" }
        ]
      },
      {
        footer: () => h("span", { class: "footer-link" }, "查看施工企业已付明细")
      }
    );

    expect(html).toContain("经营口径");
    expect(html).toContain("jg-accounting-table__row--group-start");
    expect(html).toContain("jg-accounting-table__row--subtotal");
    expect(html).toContain("jg-accounting-table__row--total");
    expect(html).toContain('data-emphasis="subtotal"');
    expect(html).toContain('data-emphasis="total"');
    expect(html).toContain('class="jg-accounting-table__value jg-accounting-table__value--empty jg-money" title="暂无数据"');
    expect(html).toContain("—");
    expect(html).not.toContain(">暂无数据<");
    expect(html).toContain("查看施工企业已付明细");

    const zeroHtml = await renderComponent(JgAccountingTable, {
      title: "现金口径",
      items: [],
      hiddenZeroCount: 7
    });
    expect(zeroHtml).toContain("本区块 7 项明细当前均为 ¥0.00");

    const tableSource = primitiveSources[3].content;
    expect(tableSource).toContain(".jg-accounting-table__row--subtotal:not(:first-child)");
    expect(tableSource).toContain(".jg-accounting-table__row--total:not(:first-child)");
    expect(tableSource).toContain("border-top: var(--jg-border-width-base) solid var(--jg-color-border);");
    expect(tableSource).toContain("border-bottom: 3px double var(--jg-color-border-strong);");
    expect(tableSource).toContain("margin-top: var(--jg-space-sm);");
    expect(tableSource).toContain("margin-top: var(--jg-space-md-plus);");
    expect(tableSource).toContain("max-width: 580px;");
  });
});
