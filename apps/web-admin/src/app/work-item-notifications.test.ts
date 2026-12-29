import { createSSRApp, defineComponent, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it } from "vitest";
import type { MyNotificationItem } from "../api/core-flow-read.types";
import WorkItemNotifications from "./WorkItemNotifications.vue";
import {
  MAX_SEEN_NOTIFICATION_IDS,
  countNotificationsByCategory,
  countUnreadNotifications,
  countUnreadNotificationsByCategory,
  filterNotificationsByCategory,
  markAllNotificationsRead,
  markNotificationRead,
  myNotificationsSeenStorageKey,
  persistSeenNotificationIds,
  readSeenNotificationIds
} from "./work-item-notifications";

function storage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    }
  };
}

function makeNotice(overrides: Partial<MyNotificationItem> & { id: string }): MyNotificationItem {
  return {
    category: "reminder",
    categoryLabel: "催办",
    title: "工程进度款付款申请",
    summary: "项目经理发起人工催办：请尽快审批",
    actorName: "王经理",
    eventAt: "2026-12-30T02:15:00.000Z",
    targetPath: "/付款管理/pay-1",
    actionLabel: "去审批",
    businessType: "payment",
    businessCode: "FK-20261230-001",
    projectName: "昆明高铁站前项目",
    ...overrides
  };
}

describe("真实站内消息已读追踪与分类筛选", () => {
  it("按账号隔离 localStorage 已读集合，支持单条标已读、全部标已读与刷新恢复", () => {
    const store = storage();
    const n1 = makeNotice({ id: "reminder:pay-1", category: "reminder", categoryLabel: "催办" });
    const n2 = makeNotice({
      id: "returned:ht-2",
      category: "returned_or_voided",
      categoryLabel: "退回作废"
    });
    const n3 = makeNotice({ id: "overdue:bx-3", category: "overdue", categoryLabel: "超期" });
    const n4 = makeNotice({ id: "result:ht-4", category: "result", categoryLabel: "审批结果" });
    const items = [n1, n2, n3, n4];

    let userASeen = readSeenNotificationIds(store, "user-a");
    expect(countUnreadNotifications(items, userASeen)).toBe(4);
    expect(countUnreadNotificationsByCategory(items, userASeen)).toEqual({
      all: 4,
      reminder: 1,
      returned_or_voided: 1,
      overdue: 1,
      result: 1
    });

    userASeen = markNotificationRead(store, "user-a", userASeen, n1.id);
    expect(countUnreadNotifications(items, userASeen)).toBe(3);
    expect(readSeenNotificationIds(store, "user-a").has(n1.id)).toBe(true);
    expect(readSeenNotificationIds(store, "user-b").size).toBe(0);

    userASeen = markAllNotificationsRead(store, "user-a", userASeen, items);
    expect(countUnreadNotifications(items, userASeen)).toBe(0);
    expect(readSeenNotificationIds(store, "user-a").size).toBe(4);
    expect(store.getItem(myNotificationsSeenStorageKey("user-a"))).toContain("result:ht-4");
  });

  it("限制已读历史容量上限防止 localStorage 膨胀，并在存储损坏或不可用时安全降级", () => {
    const store = storage();
    const many = Array.from({ length: MAX_SEEN_NOTIFICATION_IDS + 40 }, (_, i) => `notice-${i}`);
    const saved = persistSeenNotificationIds(store, "user-cap", many);
    expect(saved).toHaveLength(MAX_SEEN_NOTIFICATION_IDS);
    expect(saved[0]).toBe("notice-40");
    expect(saved.at(-1)).toBe(`notice-${MAX_SEEN_NOTIFICATION_IDS + 39}`);

    store.setItem(myNotificationsSeenStorageKey("broken"), "{bad-json");
    expect(readSeenNotificationIds(store, "broken").size).toBe(0);

    const inMemoryOnly = markNotificationRead(null, "user-mem", new Set(), "notice-x");
    expect(inMemoryOnly.has("notice-x")).toBe(true);
  });

  it("支持按 5 态分类筛选与统计计数", () => {
    const items = [
      makeNotice({ id: "r1", category: "reminder", categoryLabel: "催办" }),
      makeNotice({ id: "r2", category: "reminder", categoryLabel: "催办" }),
      makeNotice({ id: "v1", category: "returned_or_voided", categoryLabel: "退回作废" }),
      makeNotice({ id: "o1", category: "overdue", categoryLabel: "超期" }),
      makeNotice({ id: "s1", category: "result", categoryLabel: "审批结果" })
    ];
    expect(countNotificationsByCategory(items)).toEqual({
      all: 5,
      reminder: 2,
      returned_or_voided: 1,
      overdue: 1,
      result: 1
    });
    expect(filterNotificationsByCategory(items, "all")).toHaveLength(5);
    expect(filterNotificationsByCategory(items, "reminder").map((i) => i.id)).toEqual(["r1", "r2"]);
    expect(filterNotificationsByCategory(items, "result").map((i) => i.id)).toEqual(["s1"]);
  });
});

describe("WorkItemNotifications 真通知铃铛组件", () => {
  const mountSsrApp = (options: {
    items: MyNotificationItem[];
    seenIds?: ReadonlySet<string>;
    canViewApprovalCenter?: boolean;
  }) => {
    const app = createSSRApp(WorkItemNotifications, {
      header: true,
      items: options.items,
      seenIds: options.seenIds ?? new Set<string>(),
      canViewApprovalCenter: options.canViewApprovalCenter ?? true
    });
    app.component(
      "TPopup",
      defineComponent({
        setup(_, { slots }) {
          return () => h("div", [slots.default?.(), slots.content?.()]);
        }
      })
    );
    app.component(
      "TButton",
      defineComponent({
        setup(_, { attrs, slots }) {
          return () => h("button", attrs, slots.default?.());
        }
      })
    );
    app.component(
      "TBadge",
      defineComponent({
        props: ["count", "maxCount"],
        setup(p) {
          const n = Number(p.count ?? 0);
          const max = Number(p.maxCount ?? 99);
          return () =>
            h(
              "span",
              { "data-badge-text": n > max ? `${max}+` : String(n) },
              n > max ? `${max}+` : String(n)
            );
        }
      })
    );
    app.component(
      "TTabs",
      defineComponent({
        setup(_, { slots }) {
          return () => h("div", { role: "tablist" }, slots.default?.());
        }
      })
    );
    app.component(
      "TTabPanel",
      defineComponent({
        props: ["label", "value"],
        setup(p) {
          return () => h("span", { role: "tab", "data-tab": String(p.value ?? "") }, String(p.label ?? ""));
        }
      })
    );
    app.component(
      "TTag",
      defineComponent({
        setup(_, { slots }) {
          return () => h("span", slots.default?.());
        }
      })
    );
    app.component(
      "TLink",
      defineComponent({
        props: ["href"],
        setup(p, { slots }) {
          return () => h("a", { href: String(p.href ?? "") }, slots.default?.());
        }
      })
    );
    app.component(
      "RouterLink",
      defineComponent({
        props: ["to"],
        setup(p, { slots }) {
          return () => h("a", { href: String(p.to ?? "") }, slots.default?.());
        }
      })
    );
    return app;
  };

  it("保留 TDesign t-popup 定位、焦点陷阱与响应式弹窗契约，且无裸 <t-tag> 或旧媒体查询", async () => {
    const fs = await import("node:fs");
    const source = fs.readFileSync(new URL("./WorkItemNotifications.vue", import.meta.url), "utf8");
    expect(source).toContain("<t-popup");
    expect(source).toContain('trigger="click"');
    expect(source).toContain('placement="bottom-right"');
    expect(source).toContain(':overlay-inner-style="{ padding: 0 }"');
    expect(source).not.toContain('v-if="open"');
    expect(source).not.toContain("max-width: 480px");
    expect(source).not.toContain("max-width: 620px");
    expect(source).not.toContain("<t-tag");
    expect(source).toContain("<JgStatusTag");
    expect(source).toContain("<JgBusinessRecordLink");
    expect(source).toContain("useFocusTrap");
    expect(source).toContain('role="dialog"');
    expect(source).toContain('aria-modal="true"');
    expect(source).toContain('data-testid="header-notices-badge"');
    expect(source).toContain("work-notices__popup--header");
    expect(source).toContain('attach="body"');
    expect(source).toContain(':z-index="2550"');
    expect(source).not.toContain("destroy-on-close");
    expect(source).toContain(":global(.work-notices__popup--header .work-notices__list)");
    expect(source).toContain("var(--jg-visible-height, 100dvh)");
    expect(source).toContain("width: calc(100vw - 24px);");
    expect(source).toContain("padding: 12");
  });

  it("仅统计未读真实提醒数量（99+ 封顶），已全部已读时不展示红点角标，并支持 4 类提醒与全部已读按钮", async () => {
    const fourNotices: MyNotificationItem[] = [
      makeNotice({
        id: "rem-1",
        category: "reminder",
        categoryLabel: "催办",
        title: "工程进度款付款申请",
        businessCode: "FK-001",
        actorName: "李经理",
        targetPath: "/付款管理/pay-1",
        actionLabel: "去审批"
      }),
      makeNotice({
        id: "ret-1",
        category: "returned_or_voided",
        categoryLabel: "退回作废",
        title: "钢材采购合同已退回",
        businessCode: "HT-002",
        actorName: "张总",
        summary: "退回原因：请补充付款比例条款",
        targetPath: "/合同管理/HT-002",
        actionLabel: "去修改"
      }),
      makeNotice({
        id: "ovd-1",
        category: "overdue",
        categoryLabel: "超期",
        title: "零星费用报销超期未办",
        businessCode: "BX-003",
        actorName: null,
        summary: "已在当前节点停留 36 小时",
        targetPath: "/费用与报销/bx-3",
        actionLabel: "立即处理"
      }),
      makeNotice({
        id: "res-1",
        category: "result",
        categoryLabel: "审批结果",
        title: "差旅费报销已审批通过",
        businessCode: "BX-004",
        actorName: "陈董事长",
        summary: "终审已通过，待财务登记实付",
        targetPath: "/费用与报销/bx-4",
        actionLabel: "查看结果"
      })
    ];

    const unreadHtml = await renderToString(mountSsrApp({ items: fourNotices }));
    expect(unreadHtml).toContain("消息通知");
    expect(unreadHtml).toContain("全部标为已读");
    expect(unreadHtml).toContain('data-badge-text="4"');
    expect(unreadHtml).toContain("全部 4");
    expect(unreadHtml).toContain("催办 1");
    expect(unreadHtml).toContain("退回作废 1");
    expect(unreadHtml).toContain("超期 1");
    expect(unreadHtml).toContain("审批结果 1");
    expect(unreadHtml).toContain("FK-001");
    expect(unreadHtml).toContain("退回原因：请补充付款比例条款");
    expect(unreadHtml).toContain("操作人：陈董事长");
    expect(unreadHtml).toContain("/费用与报销/bx-4");

    const allReadHtml = await renderToString(
      mountSsrApp({
        items: fourNotices,
        seenIds: new Set(fourNotices.map((item) => item.id))
      })
    );
    expect(allReadHtml).not.toContain("data-badge-text");
    expect(allReadHtml).not.toContain("全部标为已读");

    const overCapItems = Array.from({ length: 105 }, (_, i) =>
      makeNotice({ id: `n-${i}`, businessCode: `CODE-${i}` })
    );
    const capHtml = await renderToString(mountSsrApp({ items: overCapItems }));
    expect(capHtml).toContain('data-badge-text="99+"');
  });

  it("空态引导用户前往首页与审批中心（按审批中心权限控制按钮展示）", async () => {
    const emptyWithApproval = await renderToString(
      mountSsrApp({ items: [], canViewApprovalCenter: true })
    );
    expect(emptyWithApproval).toContain("暂无新消息通知");
    expect(emptyWithApproval).toContain("前往首页");
    expect(emptyWithApproval).toContain("前往审批中心");
    expect(emptyWithApproval).not.toContain("data-badge-text");

    const emptyNoApproval = await renderToString(
      mountSsrApp({ items: [], canViewApprovalCenter: false })
    );
    expect(emptyNoApproval).toContain("前往首页");
    expect(emptyNoApproval).not.toContain("前往审批中心");
  });

  it("AdminLayout 监听跨标签页 storage 事件同步通知已读态，且存量 t-popup 均收口至水印层级以下 (:z-index=2550)", async () => {
    const fs = await import("node:fs");
    const layoutSource = fs.readFileSync(new URL("./AdminLayout.vue", import.meta.url), "utf8");
    expect(layoutSource).toContain("myNotificationsSeenStorageKey");
    expect(layoutSource).toContain('window.addEventListener("storage", handleNotificationsSeenStorage)');
    expect(layoutSource).toContain('window.removeEventListener("storage", handleNotificationsSeenStorage)');
    expect(layoutSource).toContain("seenNotificationIds.value = readSeenNotificationIds(localStore, userId)");

    const popupTargets: Array<[string, number]> = [
      ["../components/JgBusinessHelp.vue", 1],
      ["../components/JgPaymentPriorityControl.vue", 1],
      ["../components/LedgerColumnSettings.vue", 1],
      ["../pages/organization/OrganizationManagementPage.vue", 2],
      ["../pages/contracts/workbench/NotionBillTable.vue", 3]
    ];
    for (const [relPath, expectedCount] of popupTargets) {
      const content = fs.readFileSync(new URL(relPath, import.meta.url), "utf8");
      const popupTags = content.match(/<t-popup\b[^>]*>/g) ?? [];
      expect(popupTags, `${relPath} 的 <t-popup> 数量`).toHaveLength(expectedCount);
      for (const tag of popupTags) {
        expect(tag, `${relPath} 的 <t-popup> 必须配置 :z-index="2550"`).toContain(':z-index="2550"');
      }
    }
  });
});
