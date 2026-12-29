import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { effectScope, nextTick, reactive, type Ref } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";

const runtime = vi.hoisted(() => ({
  route: {
    path: "/项目资金计划",
    query: {} as Record<string, string>,
    hash: ""
  },
  routerReplace: vi.fn(),
  routerPush: vi.fn(),
  fetchPaymentPlans: vi.fn(),
  fetchPaymentPlanCreateCapability: vi.fn(),
  fetchProjects: vi.fn(),
  mountedCallbacks: [] as Array<() => unknown>
}));

vi.mock("vue", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue")>();
  return {
    ...original,
    onMounted: (cb: () => unknown) => {
      runtime.mountedCallbacks.push(cb);
    },
    onBeforeUnmount: () => undefined,
    useSSRContext: () => ({ modules: new Set<string>() })
  };
});

vi.mock("vue-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("vue-router")>()),
  useRoute: () => runtime.route,
  useRouter: () => ({
    replace: runtime.routerReplace,
    push: runtime.routerPush
  })
}));

vi.mock("../../auth/auth.store", () => ({
  useAuthStore: () => ({
    user: { id: "u-plan-1", name: "财务主管", globalRoleKeys: ["finance_director"], roleKeys: ["finance_director"] }
  })
}));

vi.mock("../../api/payment-plan.api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/payment-plan.api")>()),
  fetchPaymentPlans: (...args: unknown[]) => runtime.fetchPaymentPlans(...args),
  fetchPaymentPlanCreateCapability: (...args: unknown[]) =>
    runtime.fetchPaymentPlanCreateCapability(...args)
}));

vi.mock("../../api/core-flow-read.api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/core-flow-read.api")>()),
  fetchProjects: (...args: unknown[]) => runtime.fetchProjects(...args)
}));

import PaymentPlanListPage from "./PaymentPlanListPage.vue";

interface PaymentPlanListBindings {
  selectedProjectId: Ref<string>;
  handleResetFilters: () => void;
}

function setupListPage(query: Record<string, string>) {
  setActiveStoreRegistry(createStoreRegistry());
  runtime.mountedCallbacks = [];
  runtime.route = reactive({
    path: "/项目资金计划",
    query: { ...query },
    hash: ""
  });
  const scope = effectScope();
  const bindings = scope.run(() =>
    (
      PaymentPlanListPage as unknown as {
        setup: (props: object, ctx: { expose: () => void; emit: () => void }) => PaymentPlanListBindings;
      }
    ).setup({}, { expose() {}, emit() {} })
  );
  if (!bindings) throw new Error("PaymentPlanListPage setup failed");
  return { bindings, scope };
}

describe("PaymentPlanListPage URL projectId query sync", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    runtime.fetchPaymentPlans.mockResolvedValue({ items: [], total: 0, nextCursor: null });
    runtime.fetchPaymentPlanCreateCapability.mockResolvedValue({ canCreate: true, blockedReason: null });
    runtime.fetchProjects.mockResolvedValue([]);
    vi.stubGlobal("window", {
      matchMedia: () => ({
        matches: false,
        addEventListener: () => undefined,
        removeEventListener: () => undefined
      }),
      addEventListener: () => undefined,
      removeEventListener: () => undefined
    });
  });

  it("hydrates ?projectId= on entry and forwards it to fetchPaymentPlans and capability checks", async () => {
    const { bindings, scope } = setupListPage({ projectId: "proj-9" });
    expect(bindings.selectedProjectId.value).toBe("proj-9");

    for (const cb of runtime.mountedCallbacks) {
      await cb();
    }

    expect(runtime.fetchPaymentPlans).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: "proj-9" })
    );
    expect(runtime.fetchPaymentPlanCreateCapability).toHaveBeenCalledWith("proj-9");

    bindings.selectedProjectId.value = "proj-12";
    await nextTick();
    await Promise.resolve();

    expect(runtime.routerReplace).toHaveBeenCalledWith(
      expect.objectContaining({
        path: "/项目资金计划",
        query: expect.objectContaining({ projectId: "proj-12" })
      })
    );
    scope.stop();
  });

  it("normalizes legacy ?project= to ?projectId= and leaves no stale project key after reset", async () => {
    runtime.routerReplace.mockImplementation((loc: { query?: Record<string, string> }) => {
      runtime.route.query = { ...(loc.query ?? {}) };
    });
    const { bindings, scope } = setupListPage({ project: "proj-legacy" });
    expect(bindings.selectedProjectId.value).toBe("proj-legacy");
    expect(runtime.routerReplace).toHaveBeenCalledWith(
      expect.objectContaining({
        path: "/项目资金计划",
        query: { projectId: "proj-legacy" }
      })
    );
    expect(runtime.route.query).toEqual({ projectId: "proj-legacy" });

    bindings.handleResetFilters();
    await nextTick();
    await Promise.resolve();

    expect(bindings.selectedProjectId.value).toBe("");
    expect(runtime.route.query).toEqual({});
    expect("project" in runtime.route.query).toBe(false);
    scope.stop();
  });
});
