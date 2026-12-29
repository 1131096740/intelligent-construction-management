import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { effectScope, nextTick, reactive, ref } from "vue";
import type { LocationQuery } from "vue-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildSyncedRouteQuery,
  isSameRouteQuery,
  parseFieldFromQuery,
  useUrlQuerySync
} from "./url-query-sync";

const srcRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

describe("url-query-sync (#675 M3)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("parses managed query keys with safe validation and fallback defaults", () => {
    const qRef = ref("");
    const statusRef = ref("all");
    const pageRef = ref(1);

    expect(
      parseFieldFromQuery({ q: " 钢筋 " }, "q", { type: "string", state: qRef })
    ).toBe("钢筋");
    expect(
      parseFieldFromQuery({ status: "invalid_status" }, "status", {
        type: "enum",
        state: statusRef,
        allowed: ["all", "active", "ended"],
        defaultValue: "all"
      })
    ).toBe("all");
    expect(
      parseFieldFromQuery({ page: "3" }, "page", { type: "page", state: pageRef })
    ).toBe(3);
    expect(
      parseFieldFromQuery({ page: "-2" }, "page", { type: "page", state: pageRef })
    ).toBe(1);
    expect(
      parseFieldFromQuery({ page: "abc" }, "page", { type: "page", state: pageRef })
    ).toBe(1);
  });

  it("preserves unrelated query keys like recordId and projectId while omitting default values", () => {
    const fields = {
      q: { type: "string" as const, state: ref("钢材") },
      status: {
        type: "enum" as const,
        state: ref("all"),
        allowed: ["all", "active"],
        defaultValue: "all"
      },
      page: { type: "page" as const, state: ref(2) }
    };

    const next = buildSyncedRouteQuery(
      { recordId: "rec-99", projectId: "proj-1", status: "active" },
      fields
    );
    expect(next).toEqual({
      recordId: "rec-99",
      projectId: "proj-1",
      q: "钢材",
      page: "2"
    });
    expect(isSameRouteQuery(next, { ...next })).toBe(true);
    expect(isSameRouteQuery(next, { ...next, page: "3" })).toBe(false);
  });

  it("debounces keyword updates, syncs via router.replace without history spam, and reacts to external route updates", async () => {
    vi.useFakeTimers();
    const route = reactive({
      path: "/合同工作台",
      query: { recordId: "keep-me", q: "初始", page: "2" } as LocationQuery,
      hash: ""
    });
    const replace = vi.fn((target: { query?: LocationQuery }) => {
      route.query = { ...(target.query ?? {}) };
      return Promise.resolve();
    });

    const keyword = ref("");
    const status = ref("all");
    const page = ref(1);
    const onExternalSync = vi.fn();

    const scope = effectScope();
    scope.run(() => {
      useUrlQuerySync({
        route,
        router: { replace } as unknown as Parameters<typeof useUrlQuerySync>[0]["router"],
        fields: {
          q: { type: "string", state: keyword, debounceMs: 200 },
          status: {
            type: "enum",
            state: status,
            allowed: ["all", "active"],
            defaultValue: "all",
            debounceMs: 0
          },
          page: { type: "page", state: page, debounceMs: 0 }
        },
        onExternalSync
      });
    });

    // Hydrated synchronously from route
    expect(keyword.value).toBe("初始");
    expect(page.value).toBe(2);
    expect(replace).not.toHaveBeenCalled();

    // Debounced text updates coalesce into one router.replace while preserving recordId
    keyword.value = "钢";
    await nextTick();
    keyword.value = "钢筋";
    await nextTick();
    expect(replace).not.toHaveBeenCalled();

    vi.advanceTimersByTime(210);
    expect(replace).toHaveBeenCalledTimes(1);
    expect(route.query).toEqual({ recordId: "keep-me", q: "钢筋", page: "2" });

    // External route query update syncs back without triggering router.replace loop
    route.query = { recordId: "keep-me", q: "水泥", status: "active", page: "4" };
    await nextTick();
    expect(keyword.value).toBe("水泥");
    expect(status.value).toBe("active");
    expect(page.value).toBe(4);
    expect(onExternalSync).toHaveBeenCalledTimes(1);
    expect(replace).toHaveBeenCalledTimes(1);

    // Navigating back to empty query resets managed fields to defaults
    route.query = { recordId: "keep-me" };
    await nextTick();
    expect(keyword.value).toBe("");
    expect(status.value).toBe("all");
    expect(page.value).toBe(1);
    expect(onExternalSync).toHaveBeenCalledTimes(2);
    expect(replace).toHaveBeenCalledTimes(1);

    scope.stop();
  });

  it("preserves pre-populated state on initial mount when URL query keys are absent", () => {
    const route = reactive({
      path: "/费用与报销工作台",
      query: {} as LocationQuery,
      hash: ""
    });
    const replace = vi.fn(() => Promise.resolve());
    const keyword = ref("差旅");
    const page = ref(3);

    const scope = effectScope();
    scope.run(() => {
      useUrlQuerySync({
        route,
        router: { replace } as unknown as Parameters<typeof useUrlQuerySync>[0]["router"],
        fields: {
          q: { type: "string", state: keyword },
          page: { type: "page", state: page }
        }
      });
    });

    expect(keyword.value).toBe("差旅");
    expect(page.value).toBe(3);
    expect(replace).not.toHaveBeenCalled();

    scope.stop();
  });

  it("suppresses self-echo without clobbering trailing whitespace or concurrent typing, and coalesces simultaneous view+page updates into one router.replace", async () => {
    vi.useFakeTimers();
    const route = reactive({
      path: "/合同工作台",
      query: { view: "formal_ledger", page: "2" } as LocationQuery,
      hash: ""
    });
    const pendingReplaces: Array<() => void> = [];
    const replace = vi.fn((target: { query?: LocationQuery }) => {
      const next = { ...(target.query ?? {}) };
      return new Promise<void>((resolve) => {
        pendingReplaces.push(() => {
          route.query = next;
          resolve();
        });
      });
    });

    const view = ref<"formal_ledger" | "my_drafts">("formal_ledger");
    const keyword = ref("");
    const page = ref(1);
    const onExternalSync = vi.fn();

    const scope = effectScope();
    scope.run(() => {
      useUrlQuerySync({
        route,
        router: { replace } as unknown as Parameters<typeof useUrlQuerySync>[0]["router"],
        fields: {
          view: {
            type: "enum",
            state: view,
            allowed: ["formal_ledger", "my_drafts"],
            defaultValue: "formal_ledger",
            keepDefault: true,
            debounceMs: 0
          },
          q: { type: "string", state: keyword, debounceMs: 200 },
          page: { type: "page", state: page, debounceMs: 0 }
        },
        onExternalSync
      });
    });

    // Simultaneous tab switch + page reset coalesces into ONE router.replace
    view.value = "my_drafts";
    page.value = 1;
    await nextTick();
    expect(replace).toHaveBeenCalledTimes(1);
    pendingReplaces.shift()?.();
    await nextTick();
    expect(route.query).toEqual({ view: "my_drafts" });
    expect(onExternalSync).not.toHaveBeenCalled();

    // Typing with trailing whitespace + continuing to type while async router.replace resolves must not clobber input
    keyword.value = "钢材 ";
    vi.advanceTimersByTime(210);
    expect(replace).toHaveBeenCalledTimes(2);
    // User continues typing before async router.replace lands
    keyword.value = "钢材 螺纹";
    pendingReplaces.shift()?.();
    await nextTick();
    expect(keyword.value).toBe("钢材 螺纹");
    expect(onExternalSync).not.toHaveBeenCalled();

    scope.stop();
  });

  it("is wired across all core ledgers including payment plans and general procurement projectId", () => {
    const ledgers = [
      "pages/contracts/ContractListPage.vue",
      "pages/settlements/SettlementListPage.vue",
      "pages/payments/PaymentWorkbenchListPage.vue",
      "pages/payment-plans/PaymentPlanListPage.vue",
      "pages/expense-claims/ExpenseClaimWorkbenchPage.vue",
      "pages/spot-procurement/SpotProcurementWorkbenchPage.vue",
      "pages/general-procurement/GeneralProcurementWorkbenchPage.vue",
      "pages/approval-center/ApprovalCenterPage.vue"
    ];
    for (const ledgerPath of ledgers) {
      const source = fs.readFileSync(path.join(srcRoot, ledgerPath), "utf8");
      expect(source, `${ledgerPath} should use useUrlQuerySync`).toContain("useUrlQuerySync");
    }
    const paymentPlansSource = fs.readFileSync(
      path.join(srcRoot, "pages/payment-plans/PaymentPlanListPage.vue"),
      "utf8"
    );
    expect(paymentPlansSource).toContain('projectId: { type: "string", state: selectedProjectId, debounceMs: 0 }');
    const gpSource = fs.readFileSync(
      path.join(srcRoot, "pages/general-procurement/GeneralProcurementWorkbenchPage.vue"),
      "utf8"
    );
    expect(gpSource).toContain('projectId: { type: "string", state: projectFilter, debounceMs: 0 }');
  });
});
