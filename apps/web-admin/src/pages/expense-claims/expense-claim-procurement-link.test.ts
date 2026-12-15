import { effectScope, nextTick } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";

const runtime = vi.hoisted(() => ({
  query: {} as Record<string, string>,
  push: vi.fn(),
  fetchCreateOptions: vi.fn(),
  fetchSelectableProcurements: vi.fn(),
  fetchExpenseCategories: vi.fn(),
  fetchSelectableBatches: vi.fn()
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

vi.mock("vue-router", () => ({
  useRoute: () => ({ query: runtime.query }),
  useRouter: () => ({ push: runtime.push }),
  onBeforeRouteLeave: vi.fn()
}));

vi.mock("../../auth/auth.store", () => ({
  useAuthStore: () => ({
    user: { id: "user-1", name: "测试员工", roles: ["employee"] }
  })
}));

vi.mock("tdesign-vue-next", () => ({
  MessagePlugin: { success: vi.fn(), error: vi.fn() }
}));

vi.mock("../../api/expense-claim.api", () => ({
  createExpenseClaim: vi.fn(),
  fetchExpenseClaimActionCapability: vi.fn(),
  fetchExpenseClaimCreateOptions: (...args: unknown[]) => runtime.fetchCreateOptions(...args),
  fetchExpenseClaimExpenseCategories: (...args: unknown[]) => runtime.fetchExpenseCategories(...args),
  fetchExpenseClaimSelectableProcurements: (...args: unknown[]) => runtime.fetchSelectableProcurements(...args),
  fetchExpenseClaimSelectablePurchaseBatches: (...args: unknown[]) => runtime.fetchSelectableBatches(...args),
  submitExpenseClaim: vi.fn(),
  uploadExpenseClaimPreCreateDraftAttachmentFile: vi.fn()
}));

import ExpenseClaimCreatePage from "./ExpenseClaimCreatePage.vue";

async function flushAll() {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

describe("ExpenseClaimCreatePage 关联旧版 V1 采购单跳转预选", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const storage = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
      clear: () => storage.clear()
    });
    runtime.fetchExpenseCategories.mockResolvedValue({ categories: ["工器具采购", "零星材料"] });
    runtime.fetchSelectableBatches.mockResolvedValue({ batches: [] });
    runtime.fetchCreateOptions.mockResolvedValue({
      canCreate: true,
      availableActions: ["create_expense_claim"],
      selfApplicantUserId: "user-1",
      selfProjectIds: ["proj-1"],
      companyEntities: [{ id: "comp-1", name: "宏盛建设" }],
      projects: [{ id: "proj-1", code: "XM-01", name: "测试项目" }],
      applicantUsers: [{ id: "user-1", name: "测试员工" }],
      expenseCategories: ["工器具采购", "零星材料"],
      entryDefinition: { fields: [] }
    });
  });

  it("从 V1 已归档综合采购详情跳转时正确预选项目、单据并带出事由与分类，不产生竞态丢选", async () => {
    runtime.query = { generalProcurementId: "gp-v1-1", projectId: "proj-1" };
    let resolveFirst!: (value: unknown) => void;
    const firstPromise = new Promise((resolve) => {
      resolveFirst = resolve;
    });
    runtime.fetchSelectableProcurements.mockReturnValueOnce(firstPromise);

    const scope = effectScope();
    const setupResult = scope.run(() =>
      ExpenseClaimCreatePage.setup!(
        {},
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      form: {
        projectId: string;
        paymentSubjectChoice: string;
        linkedProcurementKeys: string[];
        reason: string;
        lines: Array<{ expenseCategory: string; purpose: string }>;
      };
      loadOptions: () => Promise<void>;
    };

    const loadingPromise = setupResult.loadOptions();
    await flushAll();

    // Only ONE fetch should have been issued (no competing projectId watcher fetch).
    expect(runtime.fetchSelectableProcurements).toHaveBeenCalledTimes(1);
    expect(runtime.fetchSelectableProcurements).toHaveBeenCalledWith({ projectId: "proj-1" });

    resolveFirst({
      items: [
        {
          kind: "general",
          id: "gp-v1-1",
          code: "ZHCG-20261124-001",
          scope: "project",
          projectId: "proj-1",
          projectName: "测试项目",
          category: "construction_tools",
          categoryLabel: "工器具采购",
          reason: "旧版零星工具采购",
          estimatedAmount: "0.10",
          applicantName: "张三",
          updatedAt: "2026-12-10T00:00:00.000Z"
        }
      ]
    });
    await loadingPromise;
    await flushAll();

    expect(setupResult.form.projectId).toBe("proj-1");
    expect(setupResult.form.paymentSubjectChoice).toBe("pending");
    expect(setupResult.form.linkedProcurementKeys).toEqual(["general:gp-v1-1"]);
    expect(setupResult.form.reason).toBe("ZHCG-20261124-001 员工垫付报销：旧版零星工具采购");
    expect(setupResult.form.lines[0]?.expenseCategory).toBe("工器具采购");
    scope.stop();
  });

  it("从 V1 办理中零星材料采购详情跳转时正确预选 spot_material 选项", async () => {
    runtime.query = { spotProcurementId: "sp-v1-1", projectId: "proj-1" };
    runtime.fetchSelectableProcurements.mockResolvedValueOnce({
      items: [
        {
          kind: "spot_material",
          id: "sp-v1-1",
          code: "LXCG-20261120-001",
          scope: "project",
          projectId: "proj-1",
          projectName: "测试项目",
          category: "spot_material",
          categoryLabel: "零星材料",
          reason: "旧版零星五金材料",
          estimatedAmount: "50.00",
          applicantName: "李四",
          updatedAt: "2026-12-10T00:00:00.000Z"
        }
      ]
    });

    const scope = effectScope();
    const setupResult = scope.run(() =>
      ExpenseClaimCreatePage.setup!(
        {},
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      form: {
        projectId: string;
        paymentSubjectChoice: string;
        linkedProcurementKeys: string[];
        reason: string;
        lines: Array<{ expenseCategory: string; purpose: string }>;
      };
      loadOptions: () => Promise<void>;
    };

    await setupResult.loadOptions();
    await flushAll();

    expect(runtime.fetchSelectableProcurements).toHaveBeenCalledTimes(1);
    expect(runtime.fetchSelectableProcurements).toHaveBeenCalledWith({ projectId: "proj-1" });
    expect(setupResult.form.projectId).toBe("proj-1");
    expect(setupResult.form.paymentSubjectChoice).toBe("pending");
    expect(setupResult.form.linkedProcurementKeys).toEqual(["spot_material:sp-v1-1"]);
    expect(setupResult.form.reason).toBe("LXCG-20261120-001 员工垫付报销：旧版零星五金材料");
    expect(setupResult.form.lines[0]?.expenseCategory).toBe("零星材料");
    scope.stop();
  });
});
