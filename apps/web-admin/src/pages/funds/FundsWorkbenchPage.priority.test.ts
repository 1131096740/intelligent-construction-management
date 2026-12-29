import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { createSSRApp, defineComponent, effectScope, h, nextTick, ref, type Component, type Ref, type Slots } from "vue";
import { renderToString } from "vue/server-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchFundsWorkbench, type FundsWorkbenchItem, type FundsWorkbenchView } from "../../api/funds-workbench.api";
import type { PaymentQueuePriorityResponse } from "../../api/payment-queue-priority.api";

const runtime = vi.hoisted(() => ({
  isCompact: false,
  routeQuery: {} as Record<string, string>
}));

vi.mock("vue", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue")>();
  return {
    ...original,
    onMounted: () => undefined,
    onBeforeUnmount: () => undefined,
    useSSRContext: () => ({ modules: new Set<string>() })
  };
});

vi.mock("vue-router", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue-router")>();
  return {
    ...original,
    useRoute: () => ({ query: runtime.routeQuery }),
    useRouter: () => ({ push: vi.fn(), replace: vi.fn(), resolve: (to: unknown) => ({ href: String(to) }) })
  };
});

vi.mock("../../composables/useCompactViewport", () => ({
  useCompactViewport: () => ref(runtime.isCompact)
}));

vi.mock("../../auth/auth.store", () => ({
  useAuthStore: () => ({
    user: {
      id: "cashier-1",
      name: "出纳甲",
      globalRoleKeys: ["finance_staff"],
      roleKeys: ["finance_staff"]
    }
  })
}));

vi.mock("../../api/funds-workbench.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/funds-workbench.api")>();
  return {
    ...original,
    fetchFundsWorkbench: vi.fn()
  };
});

vi.mock("../../api/core-flow-read.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/core-flow-read.api")>();
  return {
    ...original,
    fetchProjects: vi.fn().mockResolvedValue([])
  };
});

import FundsWorkbenchPage from "./FundsWorkbenchPage.vue";
import JgPaymentPriorityControl from "../../components/JgPaymentPriorityControl.vue";

function makeRow(overrides: Partial<FundsWorkbenchItem>): FundsWorkbenchItem {
  return {
    id: "claim-1",
    code: "BX-20261229-001",
    source: "expense_reimbursement",
    project: { id: "proj-1", code: "XM-01", name: "示范项目" },
    sourceDocument: "费用报销补付",
    reason: "差旅报销",
    payeeName: "丁文锦",
    effectivePayeeName: "丁文锦",
    payerName: "建工主体",
    requestedAmountCents: "25000",
    paidAmountCents: "0",
    remainingAmountCents: "25000",
    status: "approved_pending_payment",
    statusLabel: "已批待付",
    pendingRefund: false,
    pendingEvidence: false,
    pendingMyAction: true,
    canRecordPayment: true,
    createdAt: "2026-12-28T08:00:00.000Z",
    updatedAt: "2026-12-28T08:00:00.000Z",
    paymentPriorityBusinessType: "expense_claim",
    paymentPriority: "normal",
    canSetPaymentPriority: true,
    ...overrides
  };
}

function emptyWorkbenchResponse() {
  return {
    view: "pending_funds" as const,
    source: "all" as const,
    items: [],
    viewCounts: {
      all: 0,
      pending_action: 0,
      in_progress: 0,
      pending_funds: 0,
      partial_payment: 0,
      pending_refund: 0,
      pending_evidence: 0,
      completed: 0
    },
    sourceCounts: {
      contract_payment: 0,
      spot_procurement_payment: 0,
      expense_reimbursement: 0,
      incidental_expense: 0,
      loan_disbursement: 0
    }
  };
}

describe("FundsWorkbenchPage priority sorting, mobile priority UI, and JgPaymentPriorityControl draft sync", () => {
  beforeEach(() => {
    runtime.isCompact = false;
    runtime.routeQuery = {};
    setActiveStoreRegistry(createStoreRegistry());
    vi.clearAllMocks();
    vi.mocked(fetchFundsWorkbench).mockResolvedValue(emptyWorkbenchResponse());
  });

  it("floats urgent items first and sinks deferred items last on pending views, re-sorts immediately on save, and respects explicit column sort", async () => {
    runtime.routeQuery = { view: "pending_funds" };
    const pageComponent = FundsWorkbenchPage as Component & {
      setup?: NonNullable<typeof FundsWorkbenchPage.setup>;
    };
    const scope = effectScope();
    const vm = scope.run(() =>
      pageComponent.setup!(
        {} as never,
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      view: Ref<FundsWorkbenchView>;
      rows: Ref<FundsWorkbenchItem[]>;
      filteredRows: Ref<FundsWorkbenchItem[]>;
      priorityFilter: Ref<"" | "urgent" | "hide_deferred">;
      page: Ref<number>;
      tablePrefs: { sort: Ref<{ key: string; direction: string } | null>; onSortChange: (v: unknown) => void };
      handleSortChange: (ctx?: { sortBy?: string; descending?: boolean } | null) => void;
      handleFundsPriorityUpdated: (payload: PaymentQueuePriorityResponse) => void;
    };

    vm.rows.value = [
      makeRow({
        id: "deferred-newest",
        code: "BX-DEF",
        requestedAmountCents: "90000",
        createdAt: "2026-12-29T10:00:00.000Z",
        paymentPriority: "deferred"
      }),
      makeRow({
        id: "normal-mid",
        code: "BX-NORM",
        requestedAmountCents: "50000",
        createdAt: "2026-12-28T10:00:00.000Z",
        paymentPriority: "normal"
      }),
      makeRow({
        id: "urgent-oldest",
        code: "BX-URG",
        requestedAmountCents: "10000",
        createdAt: "2026-12-20T10:00:00.000Z",
        paymentPriority: "urgent"
      })
    ];

    // Default sort on pending_funds floats urgent to top and sinks deferred to bottom
    expect(vm.filteredRows.value.map((row) => row.id)).toEqual([
      "urgent-oldest",
      "normal-mid",
      "deferred-newest"
    ]);

    // Saving priority immediately moves the row visibly
    vm.handleFundsPriorityUpdated({
      businessType: "expense_claim",
      businessId: "deferred-newest",
      priority: "urgent",
      note: "老板加急",
      updatedAt: "2026-12-29T11:00:00.000Z",
      updatedByName: "出纳甲"
    });
    expect(vm.filteredRows.value.map((row) => row.id)).toEqual([
      "deferred-newest",
      "urgent-oldest",
      "normal-mid"
    ]);

    // Explicit non-default column sort (amount ASC) overrides priority tiering cleanly
    vm.handleSortChange({ sortBy: "progress", descending: false });
    expect(vm.filteredRows.value.map((row) => row.id)).toEqual([
      "urgent-oldest",
      "normal-mid",
      "deferred-newest"
    ]);

    // Clearing back to default sort restores priority tiering
    vm.tablePrefs.onSortChange(undefined);
    vm.handleSortChange(undefined);
    expect(vm.filteredRows.value.map((row) => row.id)).toEqual([
      "deferred-newest",
      "urgent-oldest",
      "normal-mid"
    ]);

    // Changing priorityFilter resets pagination back to page 1
    vm.page.value = 3;
    vm.priorityFilter.value = "urgent";
    await nextTick();
    expect(vm.page.value).toBe(1);

    scope.stop();
  });

  it("renders JgPaymentPriorityControl and priority note inside mobile JgMobileRecordCard", async () => {
    runtime.isCompact = true;
    const storeRegistry = createStoreRegistry();
    setActiveStoreRegistry(storeRegistry);
    const pageComponent = FundsWorkbenchPage as Component & {
      setup?: NonNullable<typeof FundsWorkbenchPage.setup>;
      ssrRender?: unknown;
    };
    const Wrapper = defineComponent({
      setup() {
        const res = pageComponent.setup!(
          {} as never,
          { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
        ) as Record<string, { value: unknown }>;
        res.loading.value = false;
        res.rows.value = [
          makeRow({
            id: "mobile-urg-1",
            code: "BX-MOB-001",
            paymentPriority: "urgent",
            paymentPriorityNote: "老板交代今天优先打款",
            canSetPaymentPriority: true
          })
        ];
        return res;
      }
    });
    Object.assign(Wrapper, { ssrRender: pageComponent.ssrRender });

    const app = createSSRApp(Wrapper);
    app.use(storeRegistry);
    for (const name of [
      "TButton", "TSelect", "TCheckbox", "TPagination", "TAlert", "TInput", "TTag", "TTooltip", "TLink",
      "RouterLink", "TRadioGroup", "TRadioButton", "TPopup", "TInputNumber", "TTabs", "TTabPanel"
    ]) {
      app.component(name, {
        props: ["label", "message"],
        setup(_props: Record<string, unknown>, { slots }: { slots: Slots }) {
          return () => h("div", { "data-stub": name }, slots.default?.());
        }
      });
    }

    const html = await renderToString(app);
    expect(html).toContain("jg-pay-priority");
    expect(html).toContain("优先付");
    expect(html).toContain("优先级说明：老板交代今天优先打款");
  });

  it("syncs JgPaymentPriorityControl draft refs on open and on prop updates when not actively saving", async () => {
    const priorityProp = ref<"urgent" | "normal" | "deferred">("normal");
    const noteProp = ref<string | null>(null);
    const controlComponent = JgPaymentPriorityControl as Component & {
      setup?: NonNullable<typeof JgPaymentPriorityControl.setup>;
    };
    const propsProxy = new Proxy(
      {
        businessType: "expense_claim" as const,
        businessId: "ec-sync-1",
        canEdit: true,
        showInlineNote: false
      },
      {
        get(target, key) {
          if (key === "priority") return priorityProp.value;
          if (key === "note") return noteProp.value;
          return target[key as keyof typeof target];
        }
      }
    );

    const scope = effectScope();
    const vm = scope.run(() =>
      controlComponent.setup!(
        propsProxy as never,
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      open: Ref<boolean>;
      saving: Ref<boolean>;
      saveError: Ref<string>;
      draftPriority: Ref<"urgent" | "normal" | "deferred">;
      draftNote: Ref<string>;
    };

    // Stale draft values reset when popup opens without clicking trigger
    vm.draftPriority.value = "deferred";
    vm.draftNote.value = "过期草稿";
    vm.saveError.value = "旧错误";
    vm.open.value = true;
    await nextTick();
    expect(vm.draftPriority.value).toBe("normal");
    expect(vm.draftNote.value).toBe("");
    expect(vm.saveError.value).toBe("");

    // Background prop refresh updates draft while not actively saving
    priorityProp.value = "urgent";
    noteProp.value = "后台同步更新";
    await nextTick();
    expect(vm.draftPriority.value).toBe("urgent");
    expect(vm.draftNote.value).toBe("后台同步更新");

    // While saving, prop updates do NOT overwrite in-flight draft values
    vm.saving.value = true;
    vm.draftPriority.value = "deferred";
    vm.draftNote.value = "正在提交";
    priorityProp.value = "normal";
    noteProp.value = null;
    await nextTick();
    expect(vm.draftPriority.value).toBe("deferred");
    expect(vm.draftNote.value).toBe("正在提交");

    scope.stop();
  });
});
