import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { effectScope, nextTick, type Component } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ExpenseClaimDetailReadModel,
  ExpenseClaimPaymentBatchPreviewResult
} from "../../api/expense-claim.api";
import type { FundAccount } from "../../api/fund-account.api";
import type { FundsWorkbenchItem } from "../../api/funds-workbench.api";

const runtime = vi.hoisted(() => ({
  path: "/费用与报销/合并登记实付",
  query: {} as Record<string, string>,
  push: vi.fn(),
  replace: vi.fn(),
  user: {
    id: "cashier-1",
    name: "出纳甲",
    globalRoleKeys: ["finance_staff"],
    roleKeys: ["finance_staff"],
    roles: ["finance_staff"]
  },
  fetchCapability: vi.fn(),
  previewBatch: vi.fn(),
  uploadBatchVoucher: vi.fn(),
  recordBatch: vi.fn(),
  fetchDetail: vi.fn(),
  fetchFundAccounts: vi.fn(),
  fetchFundsWorkbench: vi.fn()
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
    useRoute: () => ({ path: runtime.path, query: runtime.query, params: {} }),
    useRouter: () => ({
      push: runtime.push,
      replace: runtime.replace,
      back: vi.fn(),
      options: { history: { state: {} } }
    }),
    onBeforeRouteLeave: vi.fn()
  };
});

vi.mock("../../auth/auth.store", () => ({
  useAuthStore: () => ({
    user: runtime.user
  })
}));

vi.mock("tdesign-vue-next", () => ({
  MessagePlugin: { success: vi.fn(), error: vi.fn(), warning: vi.fn() }
}));

vi.mock("../../api/expense-claim.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/expense-claim.api")>();
  return {
    ...original,
    fetchExpenseClaimActionCapability: (...args: unknown[]) => runtime.fetchCapability(...args),
    previewExpenseClaimPaymentBatch: (...args: unknown[]) => runtime.previewBatch(...args),
    uploadExpenseClaimPaymentBatchVoucherFile: (...args: unknown[]) =>
      runtime.uploadBatchVoucher(...args),
    recordExpenseClaimPaymentBatch: (...args: unknown[]) => runtime.recordBatch(...args),
    fetchExpenseClaimDetail: (...args: unknown[]) => runtime.fetchDetail(...args)
  };
});

vi.mock("../../api/fund-account.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/fund-account.api")>();
  return {
    ...original,
    fetchFundAccounts: (...args: unknown[]) => runtime.fetchFundAccounts(...args)
  };
});

vi.mock("../../api/funds-workbench.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/funds-workbench.api")>();
  return {
    ...original,
    fetchFundsWorkbench: (...args: unknown[]) => runtime.fetchFundsWorkbench(...args)
  };
});

import ExpenseClaimBatchPaymentPage from "./ExpenseClaimBatchPaymentPage.vue";
import FundsWorkbenchPage from "./FundsWorkbenchPage.vue";

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return [...store.keys()][index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    }
  };
}

function makeAccount(overrides: Partial<FundAccount> = {}): FundAccount {
  return {
    scopeKey: "company_1",
    kind: "company",
    companyEntityId: "company-1",
    name: "建工主体基本户",
    isPublicCashCustodian: false,
    active: true,
    currentRegistrationId: "reg-1",
    asOfDate: "2026-12-01",
    balanceYuan: "500.00",
    custodianLabel: "出纳甲",
    projectBalances: [],
    history: [],
    canRegisterBalance: true,
    canRegisterOpening: true,
    canRequestCorrection: true,
    canReview: false,
    sources: [
      {
        id: "src-proj-1",
        sourceStatus: "known",
        sourceName: "项目A资金",
        projectStatus: "project",
        projectId: "proj-1",
        amountYuan: "150.00"
      },
      {
        id: "src-daily-1",
        sourceStatus: "known",
        sourceName: "公司日常资金",
        projectStatus: "company_daily",
        projectId: null,
        amountYuan: "350.00"
      }
    ],
    ...overrides
  };
}

function makePreview(
  overrides: Partial<ExpenseClaimPaymentBatchPreviewResult> = {}
): ExpenseClaimPaymentBatchPreviewResult {
  return {
    claimCount: 2,
    claims: [
      {
        id: "claim-1",
        code: "BX-20261211-001",
        projectId: "proj-1",
        project: { id: "proj-1", code: "XM-001", name: "测试项目A" },
        reason: "材料垫付报销",
        companyEntityId: "company-1",
        companyEntityNameSnapshot: "建工主体",
        originalDebtorCompanyId: "company-1",
        applicantUserId: "user-1",
        applicantNameSnapshot: "张三",
        applicantPhoneSnapshot: "13800001111",
        payeeNameSnapshot: "张三",
        payeeAccountNameSnapshot: "张三",
        payeeBankNameSnapshot: "中国银行",
        payeeBankAccountSnapshot: "622200001111",
        requestedAmountCents: "10000",
        loanOffsetAmountCents: "0",
        companyPayableAmountCents: "10000",
        fundedAmountCents: "0",
        refundedCents: "0",
        remainingPayableCents: "10000",
        status: "approved_pending_payment",
        cashCostAllocationOptions: []
      },
      {
        id: "claim-2",
        code: "BX-20261211-002",
        projectId: null,
        project: null,
        reason: "日常差旅报销",
        companyEntityId: "company-1",
        companyEntityNameSnapshot: "建工主体",
        originalDebtorCompanyId: "company-1",
        applicantUserId: "user-1",
        applicantNameSnapshot: "张三",
        applicantPhoneSnapshot: "13800001111",
        payeeNameSnapshot: "张三",
        payeeAccountNameSnapshot: "张三",
        payeeBankNameSnapshot: "中国银行",
        payeeBankAccountSnapshot: "622200001111",
        requestedAmountCents: "20000",
        loanOffsetAmountCents: "0",
        companyPayableAmountCents: "20000",
        fundedAmountCents: "0",
        refundedCents: "0",
        remainingPayableCents: "20000",
        status: "approved_pending_payment",
        cashCostAllocationOptions: []
      }
    ],
    totalAmountCents: "30000",
    payeeCompatibility: {
      payeeIdentityKey: "employee:emp-1",
      effectivePayeeName: "张三",
      matchedBankName: "中国银行",
      matchedBankAccount: "622200001111",
      matchedAccountName: "张三",
      missingBankAccountCount: 0
    },
    ...overrides
  };
}

function makeWorkbenchRow(overrides: Partial<FundsWorkbenchItem> = {}): FundsWorkbenchItem {
  return {
    id: "claim-1",
    code: "BX-1",
    source: "expense_reimbursement",
    project: { id: "proj-1", code: "XM-001", name: "测试项目A" },
    sourceDocument: "BX-1",
    reason: "差旅费",
    payeeName: "外部收款人",
    effectivePayeeName: "外部收款人",
    payeeIdentityKey: "external:外部收款人",
    applicantPhoneSnapshot: "13800001111",
    payeeAccountNameSnapshot: null,
    payeeBankNameSnapshot: null,
    payeeBankAccountSnapshot: null,
    payerName: "建工主体",
    requestedAmountCents: "10000",
    paidAmountCents: "0",
    remainingAmountCents: "10000",
    status: "approved_pending_payment",
    statusLabel: "已批待付",
    pendingRefund: false,
    pendingEvidence: false,
    pendingMyAction: true,
    updatedAt: "2026-12-11T00:00:00.000Z",
    canRecordPayment: true,
    ...overrides
  };
}

async function flushAll() {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

describe("ExpenseClaimBatchPaymentPage & FundsWorkbenchPage runtime behavior", () => {
  beforeEach(() => {
    setActiveStoreRegistry(createStoreRegistry());
    vi.clearAllMocks();
    Object.defineProperty(globalThis, "sessionStorage", {
      value: createMemoryStorage(),
      configurable: true,
      writable: true
    });
    runtime.path = "/费用与报销/合并登记实付";
    runtime.query = { claimIds: "claim-1,claim-2" };
    runtime.user = {
      id: "cashier-1",
      name: "出纳甲",
      globalRoleKeys: ["finance_staff"],
      roleKeys: ["finance_staff"],
      roles: ["finance_staff"]
    };
    runtime.fetchCapability.mockImplementation(async (claimId: string) => ({
      claimId,
      availableActions: ["record_expense_claim_payment"],
      removableAttachmentIds: []
    }));
    runtime.fetchFundAccounts.mockResolvedValue({
      accounts: [makeAccount()]
    });
    runtime.previewBatch.mockResolvedValue(makePreview());
  });

  it("discardFrozenDraft() 会清除本地暂存草稿并重新调用 applyAutoAllocations() 配平资金来源", async () => {
    const scopeKeyStorage = "jiangkong-expense-batch-payment:cashier-1:claim-1,claim-2";
    sessionStorage.setItem(
      scopeKeyStorage,
      JSON.stringify({
        idempotencyKey: "idem-frozen-1",
        paidAt: "2026-12-11",
        paymentMethod: "银行转账",
        voucherFileId: "file-1",
        registeredFunding: {
          scopeKey: "company_1",
          expectedRegistrationId: "reg-1",
          openingTreatment: "not_included"
        },
        items: []
      })
    );

    const pageComponent = ExpenseClaimBatchPaymentPage as Component & {
      setup?: NonNullable<typeof ExpenseClaimBatchPaymentPage.setup>;
    };
    const scope = effectScope();
    const vm = scope.run(() =>
      pageComponent.setup!(
        {},
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      frozenBatchDraft: { value: unknown };
      sourceAllocationsByClaim: { value: Record<string, Record<string, string>> };
      loadPage: () => Promise<void>;
      discardFrozenDraft: () => void;
    };

    expect(vm.frozenBatchDraft.value).not.toBeNull();
    await vm.loadPage();
    await flushAll();

    // 存在 frozenBatchDraft 时，loadPage 不会覆盖资金来源分配
    expect(vm.sourceAllocationsByClaim.value).toEqual({});

    vm.discardFrozenDraft();
    await flushAll();

    expect(vm.frozenBatchDraft.value).toBeNull();
    expect(sessionStorage.getItem(scopeKeyStorage)).toBeNull();
    expect(vm.sourceAllocationsByClaim.value["claim-1"]).toEqual({
      "src-proj-1": "10000"
    });
    expect(vm.sourceAllocationsByClaim.value["claim-2"]).toEqual({
      "src-daily-1": "20000"
    });
    scope.stop();
  });

  it("页面刷新重进时若 preview 返回 alreadyRecorded=true，会清除本地草稿并展示已完成批次回执", async () => {
    const scopeKeyStorage = "jiangkong-expense-batch-payment:cashier-1:claim-1,claim-2";
    sessionStorage.setItem(
      scopeKeyStorage,
      JSON.stringify({
        idempotencyKey: "idem-replay-1",
        paidAt: "2026-12-11",
        paymentMethod: "银行转账",
        voucherFileId: "file-voucher-1",
        registeredFunding: {
          scopeKey: "company_1",
          expectedRegistrationId: "reg-1",
          openingTreatment: "not_included"
        },
        items: []
      })
    );

    runtime.previewBatch.mockResolvedValueOnce({
      ...makePreview(),
      alreadyRecorded: true,
      recordedBatch: {
        id: "batch-1",
        code: "PLSF-20261211-001",
        paidAt: "2026-12-11T00:00:00.000Z",
        totalAmountCents: "30000",
        claimCount: 2,
        scopeKey: "company_1",
        accountId: "acc-1",
        executions: [
          { id: "exec-1", expenseClaimId: "claim-1", amountCents: "10000" },
          { id: "exec-2", expenseClaimId: "claim-2", amountCents: "20000" }
        ]
      }
    });

    const pageComponent = ExpenseClaimBatchPaymentPage as Component & {
      setup?: NonNullable<typeof ExpenseClaimBatchPaymentPage.setup>;
    };
    const scope = effectScope();
    const vm = scope.run(() =>
      pageComponent.setup!(
        {},
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      frozenBatchDraft: { value: unknown };
      preview: { value: ExpenseClaimPaymentBatchPreviewResult | null };
      completedResult: { value: { code: string; replayed: boolean; actualPayerName: string } | null };
      recoveredFromReload: { value: boolean };
      loadPage: () => Promise<void>;
    };

    await vm.loadPage();
    await flushAll();

    expect(runtime.previewBatch).toHaveBeenCalledWith({
      claimIds: ["claim-1", "claim-2"],
      idempotencyKey: "idem-replay-1"
    });
    expect(vm.preview.value).toBeNull();
    expect(vm.recoveredFromReload.value).toBe(true);
    expect(vm.completedResult.value).toMatchObject({
      code: "PLSF-20261211-001",
      replayed: true,
      actualPayerName: "建工主体基本户"
    });
    expect(vm.frozenBatchDraft.value).toBeNull();
    expect(sessionStorage.getItem(scopeKeyStorage)).toBeNull();
    scope.stop();
  });

  it("preview 报错且存在本地暂存草稿时，优先按凭证号兜底恢复，否则保留放弃本地暂存草稿入口并在放弃后重拉", async () => {
    const scopeKeyStorage = "jiangkong-expense-batch-payment:cashier-1:claim-1,claim-2";
    sessionStorage.setItem(
      scopeKeyStorage,
      JSON.stringify({
        idempotencyKey: "idem-err-1",
        paidAt: "2026-12-11",
        paymentMethod: "银行转账",
        voucherFileId: "file-voucher-2",
        registeredFunding: {
          scopeKey: "company_1",
          expectedRegistrationId: "reg-1",
          openingTreatment: "not_included"
        },
        items: []
      })
    );

    runtime.previewBatch.mockRejectedValueOnce(new Error("部分报销单状态已变更"));
    runtime.fetchDetail.mockResolvedValueOnce({
      id: "claim-1",
      payeeNameSnapshot: "张三",
      applicantNameSnapshot: "张三",
      paymentExecutions: [
        {
          id: "exec-1",
          effectiveVoucherFileId: "file-voucher-2",
          registeredFunding: {
            actualPayerCompanyId: "company-1",
            actualPayerName: "建工主体基本户"
          },
          paymentBatch: {
            id: "batch-2",
            code: "PLSF-20261211-002",
            claimCount: 2,
            totalAmountCents: "30000",
            paidAt: "2026-12-11T00:00:00.000Z",
            paymentChannel: "company_account",
            voucherFileId: "file-voucher-2",
            siblingClaims: [
              { id: "claim-1", code: "BX-1", amountCents: "10000" },
              { id: "claim-2", code: "BX-2", amountCents: "20000" }
            ]
          }
        }
      ]
    } as unknown as ExpenseClaimDetailReadModel);

    const pageComponent = ExpenseClaimBatchPaymentPage as Component & {
      setup?: NonNullable<typeof ExpenseClaimBatchPaymentPage.setup>;
    };
    const scope1 = effectScope();
    const vm1 = scope1.run(() =>
      pageComponent.setup!(
        {},
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      recoveredFromReload: { value: boolean };
      completedResult: { value: { code: string } | null };
      loadPage: () => Promise<void>;
    };
    await vm1.loadPage();
    await flushAll();
    expect(vm1.recoveredFromReload.value).toBe(true);
    expect(vm1.completedResult.value?.code).toBe("PLSF-20261211-002");
    expect(sessionStorage.getItem(scopeKeyStorage)).toBeNull();
    scope1.stop();

    // 未命中兜底时保留错误提示并允许 discardFrozenDraft() 重拉
    sessionStorage.setItem(
      scopeKeyStorage,
      JSON.stringify({
        idempotencyKey: "idem-err-2",
        paidAt: "2026-12-11",
        paymentMethod: "银行转账",
        voucherFileId: "file-missing",
        registeredFunding: {
          scopeKey: "company_1",
          expectedRegistrationId: "reg-1",
          openingTreatment: "not_included"
        },
        items: []
      })
    );
    runtime.previewBatch.mockRejectedValueOnce(new Error("暂存草稿与当前单据冲突"));
    runtime.fetchDetail.mockRejectedValueOnce(new Error("skip"));

    const scope2 = effectScope();
    const vm2 = scope2.run(() =>
      pageComponent.setup!(
        {},
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      frozenBatchDraft: { value: unknown };
      loadError: { value: string };
      preview: { value: ExpenseClaimPaymentBatchPreviewResult | null };
      loadPage: () => Promise<void>;
      discardFrozenDraft: () => void;
    };
    await vm2.loadPage();
    await flushAll();
    expect(vm2.loadError.value).toContain("暂存草稿与当前单据冲突");
    expect(vm2.frozenBatchDraft.value).not.toBeNull();

    runtime.previewBatch.mockResolvedValueOnce(makePreview());
    vm2.discardFrozenDraft();
    await flushAll();
    expect(vm2.loadError.value).toBe("");
    expect(vm2.frozenBatchDraft.value).toBeNull();
    expect(vm2.preview.value?.claims.length).toBe(2);
    scope2.stop();
  });

  it("payerAccounts 与 #704 asOfDate/currentRegistrationId 门禁对齐，且加载前不会预填 public_cash", async () => {
    runtime.fetchFundAccounts.mockResolvedValueOnce({
      accounts: [
        makeAccount({ scopeKey: "company_no_date", asOfDate: null }),
        makeAccount({ scopeKey: "company_no_reg", currentRegistrationId: null }),
        makeAccount({ scopeKey: "public_cash", kind: "public_cash", isPublicCashCustodian: false }),
        makeAccount({ scopeKey: "company_valid", asOfDate: "2026-12-01", currentRegistrationId: "reg-9" })
      ]
    });

    const pageComponent = ExpenseClaimBatchPaymentPage as Component & {
      setup?: NonNullable<typeof ExpenseClaimBatchPaymentPage.setup>;
    };
    const scope = effectScope();
    const vm = scope.run(() =>
      pageComponent.setup!(
        {},
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      scopeKey: { value: string };
      payerAccounts: { value: FundAccount[] };
      loadPage: () => Promise<void>;
    };

    expect(vm.scopeKey.value).toBe("");
    await vm.loadPage();
    await flushAll();

    expect(vm.payerAccounts.value.map((acc) => acc.scopeKey)).toEqual(["company_valid"]);
    expect(vm.scopeKey.value).toBe("company_valid");
    scope.stop();
  });

  it("removeClaimFromBatch() 至少保留 2 张报销单并同步更新路由与预览", async () => {
    runtime.query = { claimIds: "claim-1,claim-2,claim-3" };
    const threeClaimPreview = makePreview({
      claims: [
        ...makePreview().claims,
        {
          ...makePreview().claims[0]!,
          id: "claim-3",
          code: "BX-20261211-003"
        }
      ],
      totalAmountCents: "40000"
    });
    runtime.previewBatch.mockResolvedValue(threeClaimPreview);

    const pageComponent = ExpenseClaimBatchPaymentPage as Component & {
      setup?: NonNullable<typeof ExpenseClaimBatchPaymentPage.setup>;
    };
    const scope = effectScope();
    const vm = scope.run(() =>
      pageComponent.setup!(
        {},
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      selectedClaimIds: { value: string[] };
      loadPage: () => Promise<void>;
      removeClaimFromBatch: (claimId: string) => void;
    };

    await vm.loadPage();
    await flushAll();
    expect(vm.selectedClaimIds.value).toEqual(["claim-1", "claim-2", "claim-3"]);

    vm.removeClaimFromBatch("claim-2");
    await flushAll();
    expect(vm.selectedClaimIds.value).toEqual(["claim-1", "claim-3"]);
    expect(runtime.replace).toHaveBeenCalledWith({
      path: "/费用与报销/合并登记实付",
      query: { claimIds: "claim-1,claim-3" }
    });

    // 仅剩 2 张时不允许继续移除
    runtime.replace.mockClear();
    vm.removeClaimFromBatch("claim-1");
    await flushAll();
    expect(vm.selectedClaimIds.value).toEqual(["claim-1", "claim-3"]);
    expect(runtime.replace).not.toHaveBeenCalled();
    scope.stop();
  });

  it("FundsWorkbenchPage 对 external:* 无账号收款人按归一化手机号/账号预检拦截与分组", () => {
    runtime.path = "/统一资金办理工作台";
    runtime.query = {};

    const pageComponent = FundsWorkbenchPage as Component & {
      setup?: NonNullable<typeof FundsWorkbenchPage.setup>;
    };
    const scope = effectScope();
    const vm = scope.run(() =>
      pageComponent.setup!(
        {},
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      rows: { value: FundsWorkbenchItem[] };
      rowBatchSelectionDisabledReason: (row: FundsWorkbenchItem) => string | null;
      toggleBatchRowSelection: (row: FundsWorkbenchItem, checked: boolean) => void;
      payeeQuickSelectGroups: {
        value: Array<{ key: string; payeeName: string; items: FundsWorkbenchItem[]; totalYuan: string }>;
      };
    };

    const extMissing = makeWorkbenchRow({
      id: "c-missing",
      applicantPhoneSnapshot: null,
      payeeBankAccountSnapshot: null
    });
    const extPhoneA1 = makeWorkbenchRow({
      id: "c-a1",
      applicantPhoneSnapshot: "138-0000-1111"
    });
    const extPhoneA2 = makeWorkbenchRow({
      id: "c-a2",
      applicantPhoneSnapshot: "138 0000 1111"
    });
    const extPhoneB = makeWorkbenchRow({
      id: "c-b",
      applicantPhoneSnapshot: "13900002222"
    });
    const extNoPhoneWithAcct = makeWorkbenchRow({
      id: "c-acct",
      applicantPhoneSnapshot: null,
      payeeBankAccountSnapshot: "622200001111"
    });

    vm.rows.value = [extMissing, extPhoneA1, extPhoneA2, extPhoneB, extNoPhoneWithAcct];

    expect(vm.rowBatchSelectionDisabledReason(extMissing)).toBe(
      "无账号收款人缺少联系电话和收款账号，不可合并实付"
    );
    expect(vm.payeeQuickSelectGroups.value).toHaveLength(1);
    expect(vm.payeeQuickSelectGroups.value[0]?.items.map((item) => item.id)).toEqual(["c-a1", "c-a2"]);

    vm.toggleBatchRowSelection(extPhoneA1, true);
    expect(vm.rowBatchSelectionDisabledReason(extPhoneA2)).toBeNull();
    expect(vm.rowBatchSelectionDisabledReason(extPhoneB)).toBe(
      "无账号收款人联系电话不一致，不可合并实付"
    );
    expect(vm.rowBatchSelectionDisabledReason(extNoPhoneWithAcct)).toBe(
      "无账号收款人须全部具备一致的联系电话或一致的收款账号，不可合并实付"
    );
    scope.stop();
  });
});
