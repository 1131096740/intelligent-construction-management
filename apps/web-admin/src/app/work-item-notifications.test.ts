import { createSSRApp, defineComponent, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it } from "vitest";
import type { WorkItemReadModel } from "../api/core-flow-read.types";
import WorkItemNotifications from "./WorkItemNotifications.vue";
import { addedWorkItemNoticeKeys, collectWorkItemNotices, persistWorkItemNoticeIndex, readWorkItemNoticeIndex } from "./work-item-notifications";

function storage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); }
  };
}

describe("新待办提示", () => {
  it("未处理的同一职责只提示一次，刷新后仍然不重复", () => {
    const seen = storage();
    const item = { id: "payment-1", currentNode: "登记付款" };
    expect(collectWorkItemNotices(seen, "finance", new Set(), [item])).toEqual([item]);
    expect(collectWorkItemNotices(seen, "finance", new Set(), [item])).toEqual([]);
    expect(collectWorkItemNotices(seen, "reviewer", new Set(), [item])).toEqual([item]);
    const nextDuty = { ...item, currentNode: "核对付款" };
    expect(collectWorkItemNotices(seen, "finance", new Set(), [nextDuty])).toEqual([nextDuty]);
    const reminded = { ...nextDuty, reminderId: "manual-1" };
    expect(collectWorkItemNotices(seen, "finance", new Set(), [reminded])).toEqual([reminded]);
    expect(collectWorkItemNotices(seen, "finance", new Set(), [reminded])).toEqual([]);
  });

  it("首次看到已催办的待办，在催办提示期结束后不重复弹出", () => {
    const seen = storage();
    const item = { id: "approval-2", currentNode: "会签" };
    const reminded = { ...item, reminderId: "manual-1" };
    expect(collectWorkItemNotices(seen, "finance", new Set(), [reminded])).toEqual([reminded]);
    expect(collectWorkItemNotices(seen, "finance", new Set(), [item])).toEqual([]);
  });

  it("存储不可用时，在当前页面仍然不会重复提示", () => {
    const seen = new Set<string>();
    const item = { id: "approval-1", currentNode: "会签" };
    expect(collectWorkItemNotices(null, "finance", seen, [item])).toEqual([item]);
    expect(collectWorkItemNotices(null, "finance", seen, [item])).toEqual([]);
  });
});


describe("授权待办指纹增量", () => {
  const first = { version: "a".repeat(64), keys: ["1".repeat(64), "2".repeat(64)] };

  it("不按业务时间取差，超过10条及重新授权的旧事项均进入差集", () => {
    const additions = Array.from({ length: 14 }, (_, index) => (index + 10).toString(16).padStart(64, "0"));
    const next = { version: "b".repeat(64), keys: [first.keys[1], ...additions] };
    expect(addedWorkItemNoticeKeys(first, next)).toEqual(additions);
    expect(addedWorkItemNoticeKeys(next, { ...first, keys: [first.keys[0], ...next.keys] })).toEqual([first.keys[0]]);
  });

  it("同一职责的催办出现才提醒，催办到期恢复普通待办不重复提醒", () => {
    const reminded = first.keys[0] + "3".repeat(64);
    const withReminder = { ...first, keys: [reminded, first.keys[1]] };
    expect(addedWorkItemNoticeKeys(first, withReminder)).toEqual([reminded]);
    expect(addedWorkItemNoticeKeys(withReminder, first)).toEqual([]);
  });

  it("指纹基线随当前账号存储，页面刷新后继续计算", () => {
    const store = storage();
    persistWorkItemNoticeIndex(store, "finance", first);
    expect(readWorkItemNoticeIndex(store, "finance")).toEqual(first);
    expect(readWorkItemNoticeIndex(store, "other")).toBeNull();
  });
});

describe("WorkItemNotifications popup and media query cleanup", () => {
  it("uses TDesign t-popup for trigger/overlay and removes conflicting legacy 480px/620px media queries", async () => {
    const fs = await import("node:fs");
    const source = fs.readFileSync(new URL("./WorkItemNotifications.vue", import.meta.url), "utf8");
    expect(source).toContain("<t-popup");
    expect(source).toContain('trigger="click"');
    expect(source).toContain('placement="bottom-right"');
    expect(source).toContain(":overlay-inner-style=\"{ padding: 0 }\"");
    expect(source).not.toContain('v-if="open"');
    expect(source).not.toContain("max-width: 480px");
    expect(source).not.toContain("max-width: 620px");
    expect(source).toContain("useFocusTrap");
    expect(source).toContain('role="dialog"');
    expect(source).toContain('aria-modal="true"');
    expect(source).toContain("work-notices__popup--header");
    expect(source).toContain('attach="body"');
    expect(source).toContain(":global(.work-notices__popup--header .work-notices__list)");
    expect(source).toContain("var(--jg-visible-height, 100dvh)");
    expect(source).toContain("width: calc(100vw - 24px);");
    expect(source).toContain("padding: 12");
  });

  it("removes duplicate numeric red badge from header bell while preserving popup notification list", async () => {
    const fs = await import("node:fs");
    const source = fs.readFileSync(new URL("./WorkItemNotifications.vue", import.meta.url), "utf8");
    expect(source).not.toContain("<t-badge");
    expect(source).not.toContain("work-notices__dot");
    expect(source).toContain("work-notices__list");
    expect(source).toContain("待我处理");
  });

  it("renders structured 5-element summary (project, parties, summary, amount, currentNode) in notification bell items", async () => {
    const sampleItem: WorkItemReadModel = {
      id: "wi-notice-1",
      type: "approval",
      title: "工程进度款付款申请",
      projectName: "昆明高铁站前项目",
      businessCode: "FK-20261220-008",
      amountText: "¥128,500.00",
      currentNode: "董事长/总经理审批",
      stayedText: "2 小时",
      nextAction: "去审批",
      targetPath: "/付款管理/pay-8",
      tone: "warning",
      summary: "3#楼主体结构进度款支付",
      payerName: "贵州建工总公司",
      payeeName: "宏盛混凝土有限公司"
    };

    const app = createSSRApp(WorkItemNotifications, {
      header: true,
      pending: [sampleItem],
      count: 1,
      newest: [],
      newestCount: 0,
      offset: 0,
      pageSize: 10
    });
    app.component("TPopup", defineComponent({ setup(_, { slots }) { return () => h("div", [slots.default?.(), slots.content?.()]); } }));
    app.component("TButton", defineComponent({ setup(_, { slots }) { return () => h("span", slots.default?.()); } }));
    app.component("TTag", defineComponent({ setup(_, { slots }) { return () => h("span", slots.default?.()); } }));
    app.component("RouterLink", defineComponent({ props: ["to"], setup(p, { slots }) { return () => h("a", { href: String(p.to ?? "") }, slots.default?.()); } }));

    const html = await renderToString(app);
    expect(html).toContain("昆明高铁站前项目");
    expect(html).toContain("贵州建工总公司");
    expect(html).toContain("宏盛混凝土有限公司");
    expect(html).toContain("3#楼主体结构进度款支付");
    expect(html).toContain("128,500");
    expect(html).toContain("董事长/总经理审批");
  });
});
