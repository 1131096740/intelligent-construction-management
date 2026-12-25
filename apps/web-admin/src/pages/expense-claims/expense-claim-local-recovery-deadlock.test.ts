import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { effectScope, nextTick } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SelectableAdvanceProcurement } from "../../api/expense-claim.api";

const runtime = vi.hoisted(() => ({
  query: {} as Record<string, string>,
  params: {} as Record<string, string>,
  push: vi.fn(),
  replace: vi.fn(),
  back: vi.fn(),
  fetchCreateOptions: vi.fn(),
  fetchSelectableProcurements: vi.fn(),
  fetchExpenseCategories: vi.fn(),
  fetchSelectableBatches: vi.fn(),
  createExpenseClaim: vi.fn(),
  submitExpenseClaim: vi.fn(),
  fetchCapability: vi.fn()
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
    useRoute: () => ({ query: runtime.query, params: runtime.params }),
    useRouter: () => ({
      push: runtime.push,
      replace: runtime.replace,
      back: runtime.back,
      options: { history: { state: {} } }
    }),
    onBeforeRouteLeave: vi.fn()
  };
});

vi.mock("../../auth/auth.store", () => ({
  useAuthStore: () => ({
    user: {
      id: "user-lxj",
      name: "路雪娟",
      globalRoleKeys: ["comprehensive_staff"],
      roles: ["comprehensive_staff"]
    }
  })
}));

vi.mock("tdesign-vue-next", () => ({
  MessagePlugin: { success: vi.fn(), error: vi.fn(), warning: vi.fn() }
}));

vi.mock("../../api/expense-claim.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/expense-claim.api")>();
  return {
    ...original,
    createExpenseClaim: (...args: unknown[]) => runtime.createExpenseClaim(...args),
    submitExpenseClaim: (...args: unknown[]) => runtime.submitExpenseClaim(...args),
    fetchExpenseClaimActionCapability: (...args: unknown[]) => runtime.fetchCapability(...args),
    fetchExpenseClaimCreateOptions: (...args: unknown[]) => runtime.fetchCreateOptions(...args),
    fetchExpenseClaimExpenseCategories: (...args: unknown[]) => runtime.fetchExpenseCategories(...args),
    fetchExpenseClaimSelectableProcurements: (...args: unknown[]) => runtime.fetchSelectableProcurements(...args),
    fetchExpenseClaimSelectablePurchaseBatches: (...args: unknown[]) => runtime.fetchSelectableBatches(...args)
  };
});

import ExpenseClaimCreatePage from "./ExpenseClaimCreatePage.vue";

async function flushAll() {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

function makeSelectableItem(
  overrides: Partial<SelectableAdvanceProcurement> = {}
): SelectableAdvanceProcurement {
  return {
    kind: "general",
    id: "gp-1",
    code: "ZHCG-20261222-001",
    scope: "project",
    projectId: "proj-1",
    projectName: "测试项目A",
    category: "office_supplies",
    categoryLabel: "办公用品",
    reason: "办公耗材采购",
    estimatedAmount: "120.00",
    applicantName: "路雪娟",
    updatedAt: "2026-12-24T00:00:00.000Z",
    ...overrides
  };
}

describe("ExpenseClaimCreatePage 本机暂存墓碑死锁根治、跨页签冲突恢复与 5xx 防永久锁死", () => {
  let localStorageMap: Map<string, string>;

  beforeEach(() => {
    vi.clearAllMocks();
    setActiveStoreRegistry(createStoreRegistry());
    runtime.query = {};
    runtime.params = {};
    localStorageMap = new Map<string, string>();

    vi.stubGlobal("localStorage", {
      getItem: (key: string) => localStorageMap.get(key) ?? null,
      setItem: (key: string, value: string) => {
        localStorageMap.set(key, value);
      },
      removeItem: (key: string) => {
        localStorageMap.delete(key);
      },
      clear: () => localStorageMap.clear(),
      key: (index: number) => [...localStorageMap.keys()][index] ?? null,
      get length() {
        return localStorageMap.size;
      }
    } satisfies Storage);

    vi.stubGlobal("navigator", {
      locks: {
        request: (_key: string, task: () => Promise<unknown>) => task()
      }
    });

    runtime.fetchCreateOptions.mockResolvedValue({
      canCreate: true,
      canProxy: true,
      canProxyProcurementReimbursement: true,
      availableActions: ["create_expense_claim"],
      selfApplicantUserId: "user-lxj",
      selfProjectIds: ["proj-1"],
      companyEntities: [{ id: "comp-1", name: "宏盛建设" }],
      projects: [{ id: "proj-1", code: "XM-01", name: "测试项目A" }],
      applicantUsers: [{ id: "user-lxj", name: "路雪娟" }],
      expenseCategories: [{ label: "办公用品", costCategoryCode: "office" }],
      entryDefinition: { fields: [] }
    });
    runtime.fetchSelectableProcurements.mockResolvedValue({
      items: [
        makeSelectableItem({ kind: "general", id: "gp-1", code: "ZHCG-1" }),
        makeSelectableItem({ kind: "general", id: "gp-2", code: "ZHCG-2" }),
        makeSelectableItem({ kind: "spot_material", id: "sp-1", code: "LXCG-1", reason: "零星水泥" })
      ]
    });
    runtime.fetchSelectableBatches.mockResolvedValue({
      items: [
        {
          batchId: "batch-1",
          procurementCode: "LXCG-BATCH-1",
          supplierName: "建材商行",
          availableAmountCents: "50000"
        }
      ]
    });
    runtime.fetchExpenseCategories.mockResolvedValue({ items: [] });
    runtime.createExpenseClaim.mockResolvedValue({ id: "claim-created-1" });
    runtime.submitExpenseClaim.mockResolvedValue({ id: "claim-created-1" });
    runtime.fetchCapability.mockResolvedValue({ availableActions: ["submit_expense_claim"] });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function seedCompletedTombstone(scene = "expense-create") {
    localStorageMap.set(
      `jg:business-form:v1:user-lxj:${encodeURIComponent(scene)}`,
      JSON.stringify({
        revision: "tombstone-uuid-1",
        owner: "user-lxj",
        savedAt: Date.now() - 60_000,
        completed: true
      })
    );
  }

  function mountCreatePage() {
    const scope = effectScope();
    const vm = scope.run(() =>
      ExpenseClaimCreatePage.setup!(
        { mode: "create" },
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      form: {
        claimType: string;
        projectId: string;
        reason: string;
        requestedAmountYuan: string;
        payeeName: string;
        paymentMethod: string;
        payeeAccountName: string;
        payeeBankName: string;
        payeeBankAccount: string;
        linkedProcurementKeys: string[];
        attachments: Array<{
          fileId: string;
          originalName: string;
          mimeType: string;
          sizeBytes: number;
          category: string;
        }>;
        lines: Array<{
          expenseCategory: string;
          occurredOn: string;
          purpose: string;
          receiptCount: string;
          amountYuan: string;
          evidenceType: string;
        }>;
      };
      recoveryMessage: { value: string };
      recoveryConflict: { value: boolean };
      submissionUncertain: { value: boolean };
      error: { value: string };
      loadOptions: () => Promise<void>;
      writeRecoveryNow: () => boolean;
      adoptCurrentRecovery: () => void;
      unlockUncertainSubmission: () => void;
      save: (submitImmediately?: boolean) => Promise<void>;
    };
    return { scope, vm };
  }

  function fillValidReimbursement(vm: ReturnType<typeof mountCreatePage>["vm"]) {
    vm.form.reason = vm.form.reason || "关联采购垫付报销";
    vm.form.paymentMethod = "cash";
    vm.form.payeeName = "路雪娟";
    vm.form.lines[0]!.expenseCategory = "办公用品";
    vm.form.lines[0]!.occurredOn = "2026-12-24";
    vm.form.lines[0]!.purpose = "购买办公耗材";
    vm.form.lines[0]!.receiptCount = "1";
    vm.form.lines[0]!.amountYuan = "60.00";
    vm.form.lines[0]!.evidenceType = "invoice";
  }

  it.each<
    {
      label: string;
      query: Record<string, string>;
      tombstoneScenes: string[];
      expectedField: Record<string, unknown>;
    }
  >([
    {
      label: "?generalProcurementId=",
      query: { generalProcurementId: "gp-1", projectId: "proj-1" },
      tombstoneScenes: ["expense-create", "expense-create:gp:gp-1"],
      expectedField: { generalProcurementIds: ["gp-1"] }
    },
    {
      label: "?generalProcurementIds=",
      query: { generalProcurementIds: "gp-2,gp-1", projectId: "proj-1" },
      tombstoneScenes: ["expense-create", "expense-create:gp:gp-1,gp-2"],
      expectedField: { generalProcurementIds: ["gp-2", "gp-1"] }
    },
    {
      label: "?spotProcurementId=",
      query: { spotProcurementId: "sp-1", projectId: "proj-1" },
      tombstoneScenes: ["expense-create", "expense-create:sp:sp-1"],
      expectedField: { spotProcurementIds: ["sp-1"] }
    },
    {
      label: "?type=reimbursement",
      query: { type: "reimbursement" },
      tombstoneScenes: ["expense-create"],
      expectedField: { claimType: "reimbursement" }
    }
  ])(
    "预置 completed: true 墓碑后携带 $label 挂载并编辑不报暂存失败，且可正常调用 createExpenseClaim",
    async ({ query, tombstoneScenes, expectedField }) => {
      for (const scene of tombstoneScenes) {
        seedCompletedTombstone(scene);
      }
      runtime.query = query;

      const { scope, vm } = mountCreatePage();
      await vm.loadOptions();
      await flushAll();

      fillValidReimbursement(vm);
      const saved = vm.writeRecoveryNow();
      expect(saved).toBe(true);
      expect(vm.recoveryConflict.value).toBe(false);
      expect(vm.recoveryMessage.value).not.toContain("本机暂存未成功");
      expect(vm.recoveryMessage.value).not.toContain("检查浏览器存储");

      await vm.save(false);
      expect(vm.error.value).toBe("");
      expect(runtime.createExpenseClaim).toHaveBeenCalledTimes(1);
      expect(runtime.createExpenseClaim).toHaveBeenCalledWith(
        expect.objectContaining(expectedField)
      );
      scope.stop();
    }
  );

  it("兼容读取 route.query.claimType 与 route.query.type 选中暂支备用金", async () => {
    seedCompletedTombstone("expense-create");
    runtime.query = { claimType: "loan", projectId: "proj-1" };

    const { scope, vm } = mountCreatePage();
    await vm.loadOptions();
    await flushAll();

    expect(vm.form.claimType).toBe("loan");
    expect(vm.writeRecoveryNow()).toBe(true);
    scope.stop();
  });

  it("真双标签页冲突时不误报检查浏览器存储，并允许确认接管以保留当前内容和附件完成提交", async () => {
    runtime.query = { generalProcurementId: "gp-1", projectId: "proj-1" };
    const { scope, vm } = mountCreatePage();
    await vm.loadOptions();
    await flushAll();

    fillValidReimbursement(vm);
    vm.form.attachments.push({
      fileId: "file-inv-1",
      originalName: "发票.jpg",
      mimeType: "image/jpeg",
      sizeBytes: 2048,
      category: "invoice"
    });
    expect(vm.writeRecoveryNow()).toBe(true);

    // 模拟另一个标签页更新了同一个 scene key 的 revision
    const sceneKey = "jg:business-form:v1:user-lxj:" + encodeURIComponent("expense-create:gp:gp-1");
    localStorageMap.set(
      sceneKey,
      JSON.stringify({
        revision: "other-tab-rev-999",
        owner: "user-lxj",
        savedAt: Date.now(),
        completed: false,
        value: { form: {}, submissionUncertain: false }
      })
    );

    expect(vm.writeRecoveryNow()).toBe(false);
    expect(vm.recoveryConflict.value).toBe(true);
    expect(vm.recoveryMessage.value).not.toContain("检查浏览器存储");
    expect(vm.recoveryMessage.value).toContain("另一页面");

    // 确认忽略旧暂存，以当前页面继续保存：附件与表单完好无损并可正常创建
    vm.adoptCurrentRecovery();
    expect(vm.recoveryConflict.value).toBe(false);
    expect(vm.form.attachments.map((item) => item.fileId)).toEqual(["file-inv-1"]);

    await vm.save(false);
    expect(runtime.createExpenseClaim).toHaveBeenCalledTimes(1);
    expect(runtime.createExpenseClaim).toHaveBeenCalledWith(
      expect.objectContaining({
        generalProcurementIds: ["gp-1"],
        attachments: [expect.objectContaining({ fileId: "file-inv-1" })]
      })
    );
    scope.stop();
  });

  it("明确 HTTP 500 响应不会让 submissionUncertain 永久置灰按钮；网络无响应时才置灰并支持核对后解锁", async () => {
    runtime.query = {};
    const { scope, vm } = mountCreatePage();
    await vm.loadOptions();
    await flushAll();

    fillValidReimbursement(vm);
    runtime.createExpenseClaim.mockRejectedValueOnce(
      Object.assign(new Error("服务器内部校验失败"), { status: 500 })
    );

    await vm.save(false);
    expect(vm.submissionUncertain.value).toBe(false);
    expect(vm.error.value).toContain("服务器内部校验失败");

    // 真正无 HTTP 状态码的网络超时错误会置灰，但用户核对后可解锁重新提交
    runtime.createExpenseClaim.mockRejectedValueOnce(new Error("Failed to fetch"));
    await vm.save(false);
    expect(vm.submissionUncertain.value).toBe(true);

    vm.unlockUncertainSubmission();
    expect(vm.submissionUncertain.value).toBe(false);

    runtime.createExpenseClaim.mockResolvedValueOnce({ id: "claim-recovered-2" });
    await vm.save(false);
    expect(runtime.createExpenseClaim).toHaveBeenCalledTimes(3);
    scope.stop();
  });
});
