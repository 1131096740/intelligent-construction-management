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
        { mode: "create" },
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
        { mode: "create" },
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

  it("员工关联采购批次报销时禁止自动填入供应商银行卡，仅展示核对提示且保留员工已有收款信息", async () => {
    runtime.query = { batchId: "batch-supplier-1", projectId: "proj-1" };
    runtime.fetchSelectableProcurements.mockResolvedValueOnce({ items: [] });
    runtime.fetchSelectableBatches.mockResolvedValueOnce({
      batches: [
        {
          batchId: "batch-supplier-1",
          kind: "general",
          supplierName: "昆明建材供应商有限公司",
          status: "active",
          totalAmountCents: "50000",
          effectiveTotalAmountCents: "50000",
          availableAmountCents: "50000",
          costConfirmed: true,
          procurementId: "gp-1",
          procurementCode: "ZHCG-2026-001",
          categoryLabel: "工器具采购",
          // 模拟批次上携带供应商对公银行字段
          payeeAccountName: "昆明建材供应商有限公司",
          payeeBankName: "中国建设银行昆明分行",
          payeeBankAccount: "5300111122223333"
        }
      ]
    });

    const scope = effectScope();
    const setupResult = scope.run(() =>
      ExpenseClaimCreatePage.setup!(
        { mode: "create" },
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      form: {
        claimType: string;
        applicantMode: string;
        actualPurchaseBatchId: string;
        payeeAccountName: string;
        payeeBankName: string;
        payeeBankAccount: string;
        lines: Array<{ expenseCategory: string }>;
      };
      batchBankAutoFillHint: { value: string };
      loadOptions: () => Promise<void>;
    };

    await setupResult.loadOptions();
    await flushAll();

    expect(setupResult.form.actualPurchaseBatchId).toBe("batch-supplier-1");
    expect(setupResult.form.claimType).toBe("reimbursement");
    expect(setupResult.form.applicantMode).toBe("self");
    expect(setupResult.form.lines[0]?.expenseCategory).toBe("工器具采购");
    expect(setupResult.form.payeeAccountName).toBe("");
    expect(setupResult.form.payeeBankName).toBe("");
    expect(setupResult.form.payeeBankAccount).toBe("");
    expect(setupResult.batchBankAutoFillHint.value).toContain("不会自动带入供应商收款账户");

    // 取消关联后清空提示，并保留员工手动填写的个人银行卡
    setupResult.form.payeeAccountName = "测试员工本人";
    setupResult.form.payeeBankName = "中国工商银行";
    setupResult.form.payeeBankAccount = "622202000011112222";
    setupResult.form.actualPurchaseBatchId = "";
    await flushAll();
    expect(setupResult.batchBankAutoFillHint.value).toBe("");
    expect(setupResult.form.payeeAccountName).toBe("测试员工本人");
    expect(setupResult.form.payeeBankAccount).toBe("622202000011112222");
    scope.stop();
  });

  it("Wave D: 在职员工实时预览备用金余额，并按勾选透传 allowGeneralLoanOffset 与 closeProcurementOnApprove", async () => {
    runtime.query = { spotProcurementId: "sp-wd-1", projectId: "proj-1" };
    runtime.fetchCreateOptions.mockResolvedValueOnce({
      entryDefinition: { sceneKey: "expense_claim.create", fields: [] },
      companyEntities: [{ id: "comp-1", name: "测试公司" }],
      projects: [{ id: "proj-1", code: "XM-001", name: "测试项目" }],
      selfProjectIds: ["proj-1"],
      selfApplicantUserId: "user-1",
      canProxy: false,
      applicantUsers: [{ id: "user-1", name: "测试员工" }],
      factWitnessUsers: [],
      expenseCategories: [{ name: "零星材料", isDefault: true, usageCount: 1 }],
      availableActions: ["create"],
      incidentalExpenseCategories: [],
      selfLoanBalances: {
        totalAvailableOffsetAmountCents: "35000",
        general: {
          scopeKey: "general",
          projectId: null,
          companyEntityId: null,
          balanceAmountCents: "20000",
          reservedOffsetAmountCents: "0",
          availableOffsetAmountCents: "20000"
        },
        projects: [
          {
            scopeKey: "project:proj-1",
            projectId: "proj-1",
            companyEntityId: null,
            balanceAmountCents: "15000",
            reservedOffsetAmountCents: "0",
            availableOffsetAmountCents: "15000"
          }
        ]
      }
    });
    runtime.fetchSelectableProcurements.mockResolvedValueOnce({
      items: [
        {
          id: "sp-wd-1",
          kind: "spot_material",
          code: "LXCG-WD-001",
          scope: "project",
          projectId: "proj-1",
          companyEntityId: null,
          companyName: null,
          category: "material",
          categoryLabel: "零星材料",
          reason: "水泥砂浆",
          estimatedAmount: "300.00",
          applicantUserId: "user-1",
          applicantName: "测试员工",
          handlerUserId: "user-1",
          handlerName: "测试员工",
          status: "approved_in_progress",
          requestProtocolVersion: 2
        }
      ]
    });

    const scope = effectScope();
    const setupResult = scope.run(() =>
      ExpenseClaimCreatePage.setup!(
        { mode: "create" },
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      form: {
        projectId: string;
        allowGeneralLoanOffset: boolean;
        closeProcurementOnApprove: boolean;
        lines: Array<{
          expenseCategory: string;
          occurredOn: string;
          purpose: string;
          quantity: string;
          receiptCount: number;
          amountYuan: string;
          evidenceType: string;
          noEvidenceReason: string;
          remark: string;
        }>;
      };
      selfLoanBalancePreview: {
        value: {
          projectAvailableCents: bigint;
          generalAvailableCents: bigint;
          estimatedOffsetCents: bigint;
          estimatedPayableCents: bigint | null;
        } | null;
      };
      payload: () => Record<string, unknown>;
      loadOptions: () => Promise<void>;
    };

    await setupResult.loadOptions();
    await flushAll();

    setupResult.form.lines[0]!.occurredOn = "2026-12-21";
    setupResult.form.lines[0]!.purpose = "水泥砂浆";
    setupResult.form.lines[0]!.amountYuan = "300.00";
    await flushAll();

    // 未勾选通用备用金顺延冲抵：仅冲本项目 150.00 元，公司补付 150.00 元
    expect(setupResult.selfLoanBalancePreview.value?.projectAvailableCents).toBe(15000n);
    expect(setupResult.selfLoanBalancePreview.value?.generalAvailableCents).toBe(20000n);
    expect(setupResult.selfLoanBalancePreview.value?.estimatedOffsetCents).toBe(15000n);
    expect(setupResult.selfLoanBalancePreview.value?.estimatedPayableCents).toBe(15000n);
    const uncheckedPayload = setupResult.payload();
    expect(uncheckedPayload.allowGeneralLoanOffset).toBeUndefined();
    expect(uncheckedPayload.closeProcurementOnApprove).toBeUndefined();

    // 勾选两项后：冲抵 300.00 元（项目 150 + 通用 150），公司补付 0.00 元，载荷透传 true
    setupResult.form.allowGeneralLoanOffset = true;
    setupResult.form.closeProcurementOnApprove = true;
    await flushAll();
    expect(setupResult.selfLoanBalancePreview.value?.estimatedOffsetCents).toBe(30000n);
    expect(setupResult.selfLoanBalancePreview.value?.estimatedPayableCents).toBe(0n);
    const checkedPayload = setupResult.payload();
    expect(checkedPayload.allowGeneralLoanOffset).toBe(true);
    expect(checkedPayload.closeProcurementOnApprove).toBe(true);
    scope.stop();
  });
});
