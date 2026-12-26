import { readFileSync } from "node:fs";
import * as Vue from "vue";
import { createRenderer, createSSRApp, defineComponent, h, type Component } from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import { renderToString } from "vue/server-renderer";
import { createMemoryHistory, createRouter } from "vue-router";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import type { BusinessEntryFieldDefinition } from "@jiangkong/shared-domain";
import { adminNavigationGroups, webAdminRoutes } from "../routes/route-records";
import * as jgResultStateConfig from "./jg-result-state.config";
import BusinessNavigation from "./BusinessNavigation.vue";
import JgLedgerCard from "./JgLedgerCard.vue";
import JgResultState from "./JgResultState.vue";
import JgMoneyInput from "./JgMoneyInput.vue";
import JgActionButton from "./JgActionButton.vue";
import JgBrandMark from "./JgBrandMark.vue";
import JgFilterBar from "./JgFilterBar.vue";
import JgPageHeader from "./JgPageHeader.vue";
import JgDetailHeader from "./JgDetailHeader.vue";
import JgWorkbenchShell from "./JgWorkbenchShell.vue";
import { normalizeMobileCardAmount } from "./JgMobileRecordCard.vue";
import BusinessEntryFieldControl from "./BusinessEntryFieldControl.vue";
import {
  groupYuanWithCommas,
  modelValueToDisplayYuanText,
  parseJgMoneyInput
} from "./jg-money-input.config";

function createStub(name: string, tag = "div") {
  return defineComponent({
    name,
    inheritAttrs: false,
    setup(_props, { attrs, slots }) {
      return () =>
        h(tag, { "data-stub": name, ...attrs }, [
          slots["prefix-icon"]?.(),
          slots.icon?.(),
          slots.default?.(),
          slots.content?.(),
          slots.suffix?.()
        ]);
    }
  });
}

function registerCommonTDesignStubs(app: ReturnType<typeof createSSRApp>) {
  app.component("TButton", createStub("TButton", "button"));
  app.component("TInput", createStub("TInput", "div"));
  app.component("TTextarea", createStub("TTextarea", "div"));
  app.component("TSelect", createStub("TSelect", "div"));
  app.component("TDatePicker", createStub("TDatePicker", "div"));
  app.component("TCard", createStub("TCard", "section"));
  app.component("TTabs", createStub("TTabs", "div"));
  app.component("TTabPanel", createStub("TTabPanel", "div"));
  app.component("TTag", createStub("TTag", "span"));
  app.component("TTooltip", createStub("TTooltip", "div"));
  app.component("TPopup", createStub("TPopup", "div"));
  app.component("TSkeleton", createStub("TSkeleton", "div"));
  app.component("TEmpty", defineComponent({
    name: "TEmpty",
    inheritAttrs: false,
    setup(_props, { attrs, slots }) {
      return () => h("div", { "data-stub": "TEmpty", ...attrs }, [slots.default?.(), slots.action?.()]);
    }
  }));
  app.component("TSpace", createStub("TSpace", "div"));
  app.component("TBadge", createStub("TBadge", "span"));
  app.component("TLoading", createStub("TLoading", "span"));
  app.component("TLink", createStub("TLink", "a"));
}

async function renderComponent(
  component: Component,
  props: Record<string, unknown>,
  slots?: Record<string, () => unknown>
) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: webAdminRoutes
  });
  const app = createSSRApp({
    render: () => h(component, props, slots)
  });
  registerCommonTDesignStubs(app);
  app.use(router);
  return { html: await renderToString(app), router };
}

describe("jg-money-input.config pure helpers", () => {
  it("groups thousand separators without floating-point precision loss", () => {
    expect(groupYuanWithCommas("1234567.89")).toBe("1,234,567.89");
    expect(groupYuanWithCommas("9876543210987654.1234")).toBe("9,876,543,210,987,654.1234");
    expect(groupYuanWithCommas("-25000.5001")).toBe("-25,000.5001");
    expect(groupYuanWithCommas("-0.00")).toBe("0.00");
  });

  it("parses yuan mode with 2 or 4 decimals, signed flag, and pasted formatting cleanup", () => {
    expect(
      parseJgMoneyInput("¥12,345.67", {
        unit: "yuan",
        maxDecimals: 2,
        signed: false,
        required: true
      })
    ).toEqual({
      valid: true,
      emittedValue: "12345.67",
      editableYuanText: "12345.67",
      error: ""
    });

    expect(
      parseJgMoneyInput("10.1234", {
        unit: "yuan",
        maxDecimals: 2,
        signed: false,
        required: false
      }).valid
    ).toBe(false);

    expect(
      parseJgMoneyInput("-10.1234", {
        unit: "yuan",
        maxDecimals: 4,
        signed: true,
        required: false
      })
    ).toEqual({
      valid: true,
      emittedValue: "-10.1234",
      editableYuanText: "-10.1234",
      error: ""
    });

    expect(
      parseJgMoneyInput("", {
        unit: "yuan",
        maxDecimals: 2,
        signed: false,
        required: true
      })
    ).toMatchObject({ valid: false, emittedValue: "", error: "请输入金额" });
  });

  it("parses and formats cents mode safely with BigInt bounds", () => {
    expect(modelValueToDisplayYuanText("123456", "cents", true)).toBe("1,234.56");
    expect(modelValueToDisplayYuanText("-500", "cents", true)).toBe("-5.00");

    expect(
      parseJgMoneyInput("1,234.56", {
        unit: "cents",
        maxDecimals: 2,
        signed: false,
        required: true
      })
    ).toEqual({
      valid: true,
      emittedValue: "123456",
      editableYuanText: "1234.56",
      error: ""
    });

    expect(
      parseJgMoneyInput("-50.25", {
        unit: "cents",
        maxDecimals: 2,
        signed: true,
        required: false
      })
    ).toEqual({
      valid: true,
      emittedValue: "-5025",
      editableYuanText: "-50.25",
      error: ""
    });

    expect(
      parseJgMoneyInput("-50.25", {
        unit: "cents",
        maxDecimals: 2,
        signed: false,
        required: false
      }).valid
    ).toBe(false);
  });
});

describe("V3 foundation components", () => {
  it("JgLedgerCard renders single-layer panel with sr-only title when tabs exist and standard table region", async () => {
    const { html } = await renderComponent(
      JgLedgerCard,
      {
        title: "结算记录",
        activeTab: "all",
        tabs: [
          { value: "pending", label: "待我办理", count: 2 },
          { value: "all", label: "全部结算", count: 12 }
        ],
        countText: "已筛选 12 条",
        tableWidthMode: "wide"
      },
      {
        "tabs-extra": () => h("span", "列设置"),
        toolbar: () => h("div", "筛选条"),
        banners: () => h("div", "提示横幅"),
        default: () => h("div", "表格主体"),
        mobile: () => h("div", "移动卡片"),
        footer: () => h("div", "分页汇总")
      }
    );

    expect(html).toContain("jg-ledger-card");
    expect(html).toContain('class="sr-only"');
    expect(html).toContain("待我办理 2");
    expect(html).toContain("全部结算 12");
    expect(html).toContain("已筛选 12 条");
    expect(html).toContain("jg-table-region--wide");
    expect(html).toContain("列设置");
    expect(html).toContain("筛选条");
    expect(html).toContain("提示横幅");
    expect(html).toContain("表格主体");
    expect(html).toContain("移动卡片");
    expect(html).toContain("分页汇总");
  });

  it("JgLedgerCard shows skeleton and hides empty/zero slots and countText when loading without data", async () => {
    const { html: loadingHtml } = await renderComponent(
      JgLedgerCard,
      {
        title: "资金台账",
        countText: "共 0 条 · ¥0.00",
        loading: true,
        hasData: false,
        skeletonVariant: "table",
        skeletonRows: 4
      },
      {
        default: () => h("div", "¥0.00 占位空态"),
        mobile: () => h("div", "移动空态卡片")
      }
    );
    expect(loadingHtml).toContain("jg-ledger-card-v3__skeleton");
    expect(loadingHtml).toContain('aria-busy="true"');
    expect(loadingHtml).not.toContain("共 0 条 · ¥0.00");
    expect(loadingHtml).not.toContain("¥0.00 占位空态");
    expect(loadingHtml).not.toContain("移动空态卡片");

    const { html: refreshingHtml } = await renderComponent(
      JgLedgerCard,
      {
        title: "资金台账",
        countText: "共 12 条",
        loading: true,
        hasData: true
      },
      {
        default: () => h("div", "已有真实数据")
      }
    );
    expect(refreshingHtml).not.toContain("jg-ledger-card-v3__skeleton");
    expect(refreshingHtml).toContain("已有真实数据");
  });

  it("JgResultState renders skeleton placeholders instead of empty state when loading without results", async () => {
    const { html: tableHtml } = await renderComponent(JgResultState, {
      loading: true,
      hasResults: false,
      emptyTitle: "暂无单据",
      skeletonVariant: "table",
      skeletonRows: 4
    });
    expect(tableHtml).toContain("jg-result-state__loading");
    expect(tableHtml).toContain("正在读取结果");
    expect(tableHtml).not.toContain("暂无单据");

    const { html: cardsHtml } = await renderComponent(JgResultState, {
      loading: true,
      hasResults: false,
      emptyTitle: "暂无卡片",
      skeletonVariant: "cards"
    });
    expect(cardsHtml).toContain("jg-result-state__skeleton-cards");
    expect(cardsHtml).not.toContain("暂无卡片");
  });

  it("JgMoneyInput renders currency prefix, thousand separators, RMB uppercase hint, and error state", async () => {
    const { html } = await renderComponent(JgMoneyInput, {
      modelValue: "123456.78",
      unit: "yuan"
    });
    expect(html).toContain("123,456.78");
    expect(html).toContain("¥");
    expect(html).toContain("元");
    expect(html).toContain("人民币大写");
    expect(html).toContain('status="default"');

    const { html: centsHtml } = await renderComponent(JgMoneyInput, {
      modelValue: "250000",
      unit: "cents",
      error: "金额超出剩余额度"
    });
    expect(centsHtml).toContain("2,500.00");
    expect(centsHtml).toContain('status="error"');
    expect(centsHtml).toContain('role="alert"');
    expect(centsHtml).toContain("金额超出剩余额度");
    expect(centsHtml).not.toContain("人民币大写");
  });

  it("JgActionButton wraps disabled buttons with disabledReason in a focusable tooltip wrapper", async () => {
    const { html: disabledWithReason } = await renderComponent(
      JgActionButton,
      {
        theme: "primary",
        disabled: true,
        disabledReason: "请先完成合同归档确认"
      },
      { default: () => "发起结算" }
    );
    expect(disabledWithReason).toContain('data-stub="TTooltip"');
    expect(disabledWithReason).toContain('content="请先完成合同归档确认"');
    expect(disabledWithReason).toContain('class="jg-disabled-btn-wrap"');
    expect(disabledWithReason).toContain('tabindex="0"');
    expect(disabledWithReason).toContain("发起结算");

    const { html: enabled } = await renderComponent(
      JgActionButton,
      {
        theme: "primary",
        disabled: false,
        disabledReason: "不应显示"
      },
      { default: () => "提交审批" }
    );
    expect(enabled).not.toContain('data-stub="TTooltip"');
    expect(enabled).not.toContain("jg-disabled-btn-wrap");
    expect(enabled).toContain("提交审批");
  });

  it("JgBrandMark renders isometric vector emblem and respects collapsed state", async () => {
    const { html: expanded } = await renderComponent(JgBrandMark, {
      size: "md",
      collapsed: false
    });
    expect(expanded).toContain("<svg");
    expect(expanded).toContain("jg-brand-mark__face--dark");
    expect(expanded).toContain("jg-brand-mark__face--light");
    expect(expanded).not.toContain("<rect");
    expect(expanded).toContain("建工智管");

    const { html: collapsed } = await renderComponent(JgBrandMark, {
      size: "sm",
      collapsed: true
    });
    expect(collapsed).toContain("<svg");
    expect(collapsed).toContain("jg-brand-mark__face--dark");
    expect(collapsed).toContain('title="建工智管"');
    expect(collapsed).not.toContain("jg-brand-mark__name");
  });

  it("JgFilterBar V2 removes order:-1, caps keyword width via token, and renders chips/advanced toggle", async () => {
    const source = readFileSync(new URL("./JgFilterBar.vue", import.meta.url), "utf8");
    expect(source).not.toContain("order: -1");
    expect(source).toContain("var(--jg-layout-filter-keyword-width)");

    const { html } = await renderComponent(
      JgFilterBar,
      {
        filterMode: "server",
        keyword: "HT-2026",
        keywordPlaceholder: "搜索编号或乙方",
        expanded: false,
        activeFilterCount: 2,
        activeChips: [
          { key: "project", label: "项目", valueLabel: "草海西片区" },
          { key: "status", label: "状态", valueLabel: "已生效" }
        ],
        showSearchButton: true,
        showReset: true
      },
      {
        primary: () => h("span", "项目下拉"),
        advanced: () => h("span", "高级日期区间")
      }
    );

    expect(html).toContain('data-filter-mode="server"');
    expect(html).toContain("jg-filter-bar__keyword");
    expect(html).toContain("jg-nav-icon");
    expect(html).toContain("更多筛选 (2)");
    expect(html).toContain("重置");
    expect(html).toContain("查询");
    expect(html).toContain("项目：草海西片区");
    expect(html).toContain("状态：已生效");
    expect(html).toContain("清空全部");
    expect(html).not.toContain("高级日期区间");

    const { html: expandedHtml } = await renderComponent(
      JgFilterBar,
      {
        filterMode: "client-all",
        expanded: true
      },
      {
        advanced: () => h("span", "高级日期区间")
      }
    );
    expect(expandedHtml).toContain('data-filter-mode="client-all"');
    expect(expandedHtml).toContain("收起筛选");
    expect(expandedHtml).toContain("高级日期区间");
  });

  it("BusinessEntryFieldControl V2 uses div+aria-labelledby, red required mark, status=error, and JgMoneyInput", async () => {
    const source = readFileSync(new URL("./BusinessEntryFieldControl.vue", import.meta.url), "utf8");
    expect(source).not.toContain("<label");
    expect(source).toContain("JgBusinessHelp");
    expect(source).not.toContain('"./BusinessHelp.vue"');
    expect(source).toContain("JgMoneyInput");

    const makeField = (type: BusinessEntryFieldDefinition["type"]): BusinessEntryFieldDefinition => ({
      key: `field_${type}`,
      label: `字段_${type}`,
      description: `说明_${type}`,
      example: "",
      type,
      scope: "header",
      unit: "",
      precision: 2,
      required: true,
      bulk: { enabled: false, strategy: "replace" },
      excel: { column: `字段_${type}`, paste: "single", errorLocation: "cell" },
      display: {
        formHint: `请输入${type}`,
        gridColumn: `字段_${type}`,
        mobilePriority: 1,
        readonlyText: "-"
      },
      permissions: { view: ["general_manager"], edit: ["general_manager"] }
    });

    for (const type of ["text", "long_text", "single_select", "boolean", "date"] as const) {
      const { html } = await renderComponent(BusinessEntryFieldControl, {
        field: makeField(type),
        modelValue: "",
        error: "此项必填"
      });
      expect(html).toContain('class="business-entry-field"');
      expect(html).toContain('class="business-entry-field__required"');
      expect(html).toContain('status="error"');
      expect(html).toContain("aria-labelledby=");
      expect(html).toContain('role="alert"');
      expect(html).toContain("此项必填");
    }

    const { html: moneyHtml } = await renderComponent(BusinessEntryFieldControl, {
      field: {
        ...makeField("money"),
        unit: "元",
        example: "50000.00",
        display: {
          formHint: "按合同约定含税总额填写，最多两位小数",
          gridColumn: "字段_money",
          mobilePriority: 1,
          readonlyText: "—"
        }
      },
      modelValue: "50000",
      error: "金额超限"
    });
    expect(moneyHtml).toContain("jg-money-input");
    expect(moneyHtml).toContain("50,000");
    expect(moneyHtml).toContain('status="error"');
    expect(moneyHtml).toContain("金额超限");
    expect(moneyHtml).not.toContain("（元）");
    expect(moneyHtml).toContain('placeholder="50000.00"');
    expect(moneyHtml).toContain('class="business-entry-field__hint"');
    expect(moneyHtml).toContain("按合同约定含税总额填写，最多两位小数");

    const { html: daysHtml } = await renderComponent(BusinessEntryFieldControl, {
      field: {
        ...makeField("number"),
        key: "durationDays",
        label: "工期",
        unit: "天",
        example: "180",
        display: {
          formHint: "填写合同约定的日历工期天数",
          gridColumn: "工期",
          mobilePriority: 2,
          readonlyText: "—"
        }
      },
      modelValue: ""
    });
    expect(daysHtml).toContain("（天）");
    expect(daysHtml).toContain('placeholder="例如 180"');
    expect(daysHtml).toContain("填写合同约定的日历工期天数");
    expect(daysHtml).toContain("jg-business-help");

    const { html: dedupHelpHtml } = await renderComponent(BusinessEntryFieldControl, {
      field: {
        ...makeField("text"),
        key: "dedupHintField",
        label: "口径说明字段",
        description: "与下方提示完全一致的口径说明",
        example: "示例",
        display: {
          formHint: "与下方提示完全一致的口径说明",
          gridColumn: "口径说明字段",
          mobilePriority: 3,
          readonlyText: "—"
        }
      },
      modelValue: ""
    });
    expect(dedupHelpHtml).toContain('class="business-entry-field__hint"');
    expect(dedupHelpHtml).toContain("与下方提示完全一致的口径说明");
    expect(dedupHelpHtml).not.toContain("jg-business-help");

    const phoneField: BusinessEntryFieldDefinition = {
      ...makeField("text"),
      key: "phone",
      label: "手机号",
      display: {
        formHint: "请选择或填写手机号",
        gridColumn: "手机号",
        mobilePriority: 1,
        readonlyText: "—"
      }
    };
    const { html: phoneHtml } = await renderComponent(BusinessEntryFieldControl, {
      field: phoneField,
      modelValue: ""
    });
    expect(phoneHtml).toContain('placeholder="请输入手机号"');
    expect(phoneHtml).not.toContain('class="business-entry-field__hint"');

    const deptField: BusinessEntryFieldDefinition = {
      ...makeField("text"),
      key: "departmentId",
      label: "所属部门",
      display: {
        formHint: "请选择或填写所属部门",
        gridColumn: "所属部门",
        mobilePriority: 1,
        readonlyText: "—"
      }
    };
    const { html: deptHtml } = await renderComponent(BusinessEntryFieldControl, {
      field: deptField,
      modelValue: "",
      options: [{ label: "综合部", value: "dept-1" }]
    });
    expect(deptHtml).toContain('placeholder="请选择所属部门"');
    expect(deptHtml).not.toContain('class="business-entry-field__hint"');

    const formSource = readFileSync(new URL("./BusinessEntryForm.vue", import.meta.url), "utf8");
    expect(formSource).toContain("grid-column: 1 / -1;");
    expect(formSource).toContain("max-inline-size: 64ic;");
    expect(source).toContain("line-height: var(--jg-line-height-compact);");
  });

  it("JgPageHeader V2, JgDetailHeader, and JgWorkbenchShell V2 compose cleanly without legacy aliases", async () => {
    const detailSource = readFileSync(new URL("./JgDetailHeader.vue", import.meta.url), "utf8");
    expect(detailSource).not.toMatch(/font-size:\s*\d+px/);
    expect(detailSource).not.toContain("--jg-bg-panel");
    expect(detailSource).not.toContain("--jg-text-strong");
    expect(detailSource).not.toContain("--jg-text-muted");

    const { html: headerHtml } = await renderComponent(
      JgPageHeader,
      {
        title: "结算工作台",
        subtitle: "统一办理与归档",
        backTo: "/首页",
        backLabel: "返回首页"
      },
      { actions: () => h("button", "新建") }
    );
    expect(headerHtml).toContain("jg-page-header");
    expect(headerHtml).toContain("结算工作台");
    expect(headerHtml).toContain("统一办理与归档");
    expect(headerHtml).toContain("返回首页");
    expect(headerHtml).toContain("新建");

    const { html: detailHtml } = await renderComponent(JgDetailHeader, {
      businessCode: "JS-2026-009",
      title: "主体工程二期结算",
      status: "待归档确认",
      statusTone: "warning",
      owner: "合同部",
      currentNode: "待归档确认",
      nextStep: "确认归档",
      requestedAmount: "¥1,200,000.00"
    });
    expect(detailHtml).toContain("jg-detail-header");
    expect(detailHtml).toContain("JS-2026-009");
    expect(detailHtml).toContain("主体工程二期结算");
    expect(detailHtml).toContain("¥1,200,000.00");
    expect(detailHtml).toContain("确认归档");

    const { html: shellHtml } = await renderComponent(
      JgWorkbenchShell,
      {
        title: "资金审批详情",
        skeleton: "detail",
        backLabel: "返回列表"
      },
      {
        default: () => h("div", "正文区"),
        "mobile-sticky": () => h("div", "底部审批操作栏")
      }
    );
    expect(shellHtml).toContain("jg-responsive-detail");
    expect(shellHtml).toContain("jg-page-header");
    expect(shellHtml).toContain("jg-workbench-shell--with-mobile-sticky");
    expect(shellHtml).toContain("底部审批操作栏");
    expect(vi.isMockFunction(vi.fn())).toBe(true);
  });

  it("normalizeMobileCardAmount preserves every leading digit and sign for preformatted yuan strings", () => {
    expect(normalizeMobileCardAmount("¥256,000.00")).toBe("256,000.00");
    expect(normalizeMobileCardAmount("¥1,280,000.00")).toBe("1,280,000.00");
    expect(normalizeMobileCardAmount("¥9.50")).toBe("9.50");
    expect(normalizeMobileCardAmount("-¥128,000.00")).toBe("-128,000.00");
    expect(normalizeMobileCardAmount("¥-128,000.00")).toBe("-128,000.00");
    expect(normalizeMobileCardAmount("−￥320,000.00")).toBe("-320,000.00");
  });

  it("BusinessNavigation renders 更多专项与历史 toggles for every low-frequency group, rolls up badges, and auto-expands when activePath is folded", async () => {
    const { html: homeHtml } = await renderComponent(BusinessNavigation, {
      groups: adminNavigationGroups,
      activePath: "/首页",
      counts: {}
    });
    expect(homeHtml).toContain("更多专项与历史（2）");
    expect(homeHtml).toContain("更多专项与历史（8）");
    expect(homeHtml).toContain("更多专项与历史（1）");
    expect(homeHtml).toContain('aria-label="展开合同与结算的更多专项与历史（2）"');
    expect(homeHtml).toContain('aria-label="展开资金与财务的更多专项与历史（8）"');
    expect(homeHtml).toContain('aria-label="展开项目与采购的更多专项与历史（1）"');

    const groupsWithCollapsedWorkbenchAndFinance = adminNavigationGroups.map((group) =>
      group.label === "工作台与协同" || group.label === "资金与财务"
        ? { ...group, defaultCollapsed: true }
        : group
    );
    const { html: badgeRollupHtml } = await renderComponent(BusinessNavigation, {
      groups: groupsWithCollapsedWorkbenchAndFinance,
      activePath: "/项目",
      counts: {
        "/首页": 2,
        "/审批中心": 3,
        "/合同工作台/已签补录": 2,
        "/历史合同接管": 3,
        "/付款工作台": 4,
        "/更正中心": 1
      }
    });
    expect(badgeRollupHtml).toContain('aria-label="展开工作台与协同（5项待办）"');
    expect(badgeRollupHtml).toContain('aria-label="展开资金与财务"');
    expect(badgeRollupHtml).not.toContain('aria-label="展开资金与财务（5项待办）"');
    expect(badgeRollupHtml).toContain('aria-label="展开合同与结算的更多专项与历史（2）"');
    expect(badgeRollupHtml).not.toContain('含5项待办');

    const { html: foldedContractHtml } = await renderComponent(BusinessNavigation, {
      groups: adminNavigationGroups,
      activePath: "/历史合同接管",
      counts: {}
    });
    expect(foldedContractHtml).toContain('aria-label="收起合同与结算的更多专项与历史"');
    expect(foldedContractHtml).toContain("收起专项与历史");

    const { html: foldedTakeoverHtml } = await renderComponent(BusinessNavigation, {
      groups: adminNavigationGroups,
      activePath: "/历史经营接管",
      counts: {}
    });
    expect(foldedTakeoverHtml).toContain('aria-label="收起项目与采购的更多专项与历史"');
  });

  it("JgPageHeader renders inline JgBusinessHelp next to h1 via props or #help slot with >=36px hit target", async () => {
    const headerSource = readFileSync(new URL("./JgPageHeader.vue", import.meta.url), "utf8");
    expect(headerSource).toContain("min-width: 36px");
    expect(headerSource).toContain("min-height: 36px");

    const { html: textHelpHtml } = await renderComponent(JgPageHeader, {
      title: "收尾与质保预留金",
      helpTitle: "业务说明",
      helpText: "按项目规则优先预留税费与质保资金。"
    });
    expect(textHelpHtml).toContain("jg-page-header__title-row");
    expect(textHelpHtml).toContain("jg-business-help");
    expect(textHelpHtml).toContain("业务说明");
    expect(textHelpHtml).toContain("按项目规则优先预留税费与质保资金。");

    const { html: termHelpHtml } = await renderComponent(JgPageHeader, {
      title: "银行流水认领",
      helpTerm: "银行流水认领"
    });
    expect(termHelpHtml).toContain("jg-business-help");
    expect(termHelpHtml).toContain("银行流水认领业务释义");

    const { html: slotHelpHtml } = await renderComponent(
      JgPageHeader,
      { title: "自定义帮助页" },
      { help: () => h("span", { class: "custom-help-slot" }, "自定义释义") }
    );
    expect(slotHelpHtml).toContain("custom-help-slot");
    expect(slotHelpHtml).toContain("自定义释义");
  });

  it("JgResultState renders TDesign buttons for onClick emptyActions alongside route links and invokes callbacks on click", async () => {
    const onCreate = vi.fn();
    const onReset = vi.fn();
    const { html } = await renderComponent(JgResultState, {
      loading: false,
      hasResults: false,
      emptyTitle: "暂无符合条件的记录",
      emptyActions: [
        { label: "弹窗新建", onClick: onCreate, primary: true },
        { label: "重置筛选", onClick: onReset },
        { label: "前往台账", to: "/合同工作台" }
      ]
    });
    expect(html).toContain('data-stub="TEmpty"');
    expect(html).toContain('theme="primary"');
    expect(html).toContain('variant="base"');
    expect(html).toContain("弹窗新建");
    expect(html).toContain('variant="outline"');
    expect(html).toContain("重置筛选");
    expect(html).toContain('href="/合同工作台"');
    expect(html).toContain("前往台账");

    type Node = { tag: string; props: Record<string, unknown>; children: Node[]; text: string };
    const makeNode = (tag: string, text = ""): Node => ({ tag, props: {}, children: [], text });
    const renderer = createRenderer<Node, Node>({
      createElement: makeNode,
      createText: (text) => makeNode("text", text),
      createComment: (text) => makeNode("comment", text),
      insert: (child, parent) => {
        parent.children.push(child);
      },
      remove: () => undefined,
      setText: (node, text) => {
        node.text = text;
      },
      setElementText: (node, text) => {
        node.text = text;
      },
      parentNode: () => null,
      nextSibling: () => null,
      patchProp: (node, key, _prev, next) => {
        node.props[key] = next;
      }
    });
    const root = makeNode("root");
    const { descriptor } = parse(readFileSync(new URL("./JgResultState.vue", import.meta.url), "utf8"));
    const compiledClient = ts.transpileModule(
      compileScript(descriptor, { id: "JgResultState.vue", inlineTemplate: true }).content,
      { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }
    ).outputText;
    const sfcExports = {} as { default: Component };
    new Function("require", "exports", compiledClient)((name: string) => {
      if (name === "vue") return Vue;
      if (name === "./jg-result-state.config") return jgResultStateConfig;
      if (name === "./BusinessFeedback.vue") return { default: createStub("BusinessFeedback", "div") };
      if (name === "./JgBusinessRecordLink.vue") return { default: createStub("JgBusinessRecordLink", "a") };
      throw new Error(`Unexpected JgResultState dependency: ${name}`);
    }, sfcExports);

    const app = renderer.createApp({
      render: () =>
        h(sfcExports.default, {
          loading: false,
          hasResults: false,
          emptyActions: [
            { label: "弹窗新建", onClick: onCreate, primary: true },
            { label: "重置筛选", onClick: onReset }
          ]
        })
    });
    registerCommonTDesignStubs(app as unknown as ReturnType<typeof createSSRApp>);
    app.mount(root);
    const walkNodes = (node: Node): Node[] => [node, ...node.children.flatMap(walkNodes)];
    const buttons = walkNodes(root).filter((node) => node.tag === "button");
    expect(buttons).toHaveLength(2);
    (buttons[0]?.props.onClick as (() => void) | undefined)?.();
    (buttons[1]?.props.onClick as (() => void) | undefined)?.();
    expect(onCreate).toHaveBeenCalledTimes(1);
    expect(onReset).toHaveBeenCalledTimes(1);
    app.unmount();
  });

  it("JgFilterBar forwards clear aria-label to built-in keyword input and filter controls", async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: webAdminRoutes
    });
    let capturedInputProps: Record<string, unknown> | undefined;
    const app = createSSRApp({
      render: () =>
        h(
          JgFilterBar,
          {
            filterMode: "server",
            keyword: "HT-1",
            keywordPlaceholder: "搜索合同编号或乙方",
            expanded: true,
            activeFilterCount: 1,
            activeChips: [{ key: "status", label: "状态", valueLabel: "已生效" }],
            showSearchButton: true,
            showReset: true
          },
          {
            advanced: () => h("span", "高级条件")
          }
        )
    });
    app.component(
      "TInput",
      defineComponent({
        setup(_props, { attrs }) {
          capturedInputProps = attrs as Record<string, unknown>;
          return () => h("div", attrs);
        }
      })
    );
    app.component("TButton", createStub("TButton", "button"));
    app.component("TCard", createStub("TCard", "section"));
    app.component("TTag", createStub("TTag", "span"));
    app.use(router);
    const html = await renderToString(app);

    expect(capturedInputProps?.["aria-label"]).toBe("搜索合同编号或乙方");
    const filterBarSource = readFileSync(new URL("./JgFilterBar.vue", import.meta.url), "utf8");
    expect(filterBarSource).toContain("syncKeywordInputAria");
    expect(filterBarSource).not.toContain(":input-props");
    expect(html).toContain('role="search"');
    expect(html).toContain('aria-label="筛选与搜索"');
    expect(html).toContain('aria-label="筛选条件"');
    expect(html).toContain('aria-label="筛选操作"');
    expect(html).toContain('aria-label="收起更多筛选条件"');
    expect(html).toContain('aria-label="重置筛选条件"');
    expect(html).toContain('aria-label="执行筛选查询"');
    expect(html).toContain('aria-label="更多筛选条件"');
    expect(html).toContain('aria-label="清空全部已选筛选条件"');
  });
});
