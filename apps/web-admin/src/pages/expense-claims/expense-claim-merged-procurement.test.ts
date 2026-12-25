import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { createSSRApp, defineComponent, effectScope, h, nextTick, type Component, type Slots } from "vue";
import { renderToString } from "vue/server-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ExpenseClaimDetailReadModel, SelectableAdvanceProcurement } from "../../api/expense-claim.api";
import { visibleAdminNavigationItems } from "../../routes/route-records";

const runtime = vi.hoisted(() => ({
  query: {} as Record<string, string>,
  params: { claimId: "claim-1" } as Record<string, string>,
  push: vi.fn(),
  replace: vi.fn(),
  back: vi.fn(),
  fetchCreateOptions: vi.fn(),
  fetchSelectableProcurements: vi.fn(),
  fetchExpenseCategories: vi.fn(),
  fetchSelectableBatches: vi.fn(),
  createExpenseClaim: vi.fn(),
  submitExpenseClaim: vi.fn(),
  fetchDetail: vi.fn(),
  fetchCapability: vi.fn(),
  editReturnedDraft: vi.fn()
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
    user: { id: "user-1", name: "综合员甲", globalRoleKeys: ["comprehensive_staff"], roles: ["comprehensive_staff"] }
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
    fetchExpenseClaimSelectablePurchaseBatches: (...args: unknown[]) => runtime.fetchSelectableBatches(...args),
    fetchExpenseClaimDetail: (...args: unknown[]) => runtime.fetchDetail(...args),
    editReturnedExpenseClaimDraft: (...args: unknown[]) => runtime.editReturnedDraft(...args)
  };
});

import LinkedProcurementMultiSelect from "./components/LinkedProcurementMultiSelect.vue";
import ExpenseClaimCreatePage from "./ExpenseClaimCreatePage.vue";
import ExpenseClaimDetailPage from "./ExpenseClaimDetailPage.vue";

async function flushAll() {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

function makeSelectableItem(overrides: Partial<SelectableAdvanceProcurement> = {}): SelectableAdvanceProcurement {
  return {
    kind: "general",
    id: "gp-1",
    code: "ZHCG-20261211-001",
    scope: "project",
    projectId: "proj-1",
    projectName: "测试项目A",
    category: "office_supplies",
    categoryLabel: "办公用品",
    reason: "办公耗材采购",
    estimatedAmount: "120.00",
    applicantName: "张三",
    updatedAt: "2026-12-11T00:00:00.000Z",
    ...overrides
  };
}

function makeDetailReadModel(overrides: Partial<ExpenseClaimDetailReadModel> = {}): ExpenseClaimDetailReadModel {
  return {
    id: "claim-1",
    code: "BX-20261211-001",
    claimType: "reimbursement",
    incidentalExpenseCategory: null,
    status: "draft",
    projectId: "proj-1",
    project: { id: "proj-1", code: "XM-01", name: "测试项目A" },
    companyEntityNameSnapshot: null,
    paymentSubject: "pending",
    paymentSubjectNameSnapshot: "待付款时确定",
    applicantNameSnapshot: "张三",
    handledByNameSnapshot: "综合员甲",
    reason: "ZHCG-20261211-001 等 2 张综合采购合并垫付报销：办公耗材；打印纸",
    requestedAmountCents: "24000",
    requestedAmountYuan: "240.00",
    loanOffsetAmountCents: "0",
    companyPayableAmountCents: "24000",
    fundedAmountCents: "0",
    updatedAt: "2026-12-11T01:00:00.000Z",
    linkedProcurementKind: "general",
    linkedProcurementCount: 2,
    linkedProcurements: [
      {
        linkId: "link-1",
        procurementId: "gp-1",
        procurementKind: "general",
        sortOrder: 1,
        code: "ZHCG-20261211-001",
        scope: "project",
        projectId: "proj-1",
        companyEntityId: null,
        companyName: null,
        category: "office_supplies",
        categoryLabel: "办公用品",
        reason: "办公耗材",
        estimatedAmount: "120.00",
        applicantUserId: "user-2",
        applicantName: "张三",
        handlerUserId: null,
        handlerName: null,
        status: "approved_pending_procurement",
        requestProtocolVersion: 2,
        attachments: [
          {
            fileId: "file-gp-1",
            originalName: "采购清单.pdf",
            mimeType: "application/pdf",
            sizeBytes: "2048",
            category: "archive"
          }
        ]
      },
      {
        linkId: "link-2",
        procurementId: "gp-2",
        procurementKind: "general",
        sortOrder: 2,
        code: "ZHCG-20261211-002",
        scope: "project",
        projectId: "proj-1",
        companyEntityId: null,
        companyName: null,
        category: "office_supplies",
        categoryLabel: "办公用品",
        reason: "打印纸",
        estimatedAmount: "130.00",
        applicantUserId: "user-2",
        applicantName: "张三",
        handlerUserId: null,
        handlerName: null,
        status: "approved_pending_procurement",
        requestProtocolVersion: 2,
        attachments: []
      }
    ],
    canEditReturnedDraft: true,
    returnedDraftEntryDefinition: {
      key: "expense_claim.reimbursement",
      entityType: "expense_claim",
      name: "费用报销",
      version: 1,
      fields: []
    } as never,
    entrySnapshots: [],
    applicantPhoneSnapshot: null,
    proxyReason: "由综合部代办",
    factWitnessNameSnapshot: null,
    paymentMethod: "bank_transfer",
    payeeNameSnapshot: "张三",
    payeeAccountNameSnapshot: "张三",
    payeeBankNameSnapshot: "工商银行",
    payeeBankAccountSnapshot: "622200001111",
    paymentSubjectCompanyEntityId: null,
    paymentSubjectAdjustmentReason: null,
    paymentSubjectAdjustedAt: null,
    paymentSubjectAdjustedByUserId: null,
    paymentSubjectAdjustedByRoleKey: null,
    loanExpectedClearanceAt: null,
    submittedAt: "2026-12-11T00:30:00.000Z",
    approvedAt: null,
    lines: [
      {
        id: "line-1",
        sortOrder: 1,
        expenseCategory: "办公用品",
        occurredOn: "2026-12-11",
        purpose: "办公耗材与打印纸",
        quantity: null,
        receiptCount: 1,
        amountCents: "24000",
        amountYuan: "240.00",
        evidenceType: "invoice",
        noEvidenceReason: null,
        remark: null
      }
    ],
    sourcePurchase: null,
    attachments: [],
    attachmentPermissions: { canAppendEvidence: false },
    paymentSubjectPermissions: { canAdjust: false },
    paymentSubjectCompanyEntities: [],
    fundsPermissions: {
      canRecordPayment: false,
      canRecordReimbursementPayment: false,
      canGenerateFinalPaymentPdf: false,
      canGenerateLoanFinalDisbursementPdf: false,
      canRecordLoanDisbursement: false,
      canRecordLoanRepayment: false,
      canConfirmLoanRepayment: false,
      canReverseLoanRepayment: false
    },
    paymentExecutions: [],
    loanAccount: null,
    loanDisbursements: [],
    loanRepayments: [],
    finalPaymentPdf: null,
    approval: {
      currentNodeName: "综合主管",
      canReview: true,
      requiresSelfReviewConfirmation: false,
      approvalInstanceId: "ap-1",
      actionableDuties: [{ index: 0, name: "综合主管审核" }]
    },
    ...overrides
  };
}

describe("M2 多采购单合并报销前端完整链路", () => {
  let localStorageMap: Map<string, string>;

  beforeEach(() => {
    vi.clearAllMocks();
    setActiveStoreRegistry(createStoreRegistry());
    runtime.query = {};
    runtime.params = { claimId: "claim-1" };
    localStorageMap = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => localStorageMap.get(key) ?? null,
      setItem: (key: string, value: string) => localStorageMap.set(key, value),
      removeItem: (key: string) => localStorageMap.delete(key),
      clear: () => localStorageMap.clear()
    });
    vi.stubGlobal("navigator", {
      locks: {
        request: async (_name: string, callback: () => Promise<unknown>) => callback()
      }
    });
    vi.stubGlobal("window", {
      scrollTo: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    });
    runtime.fetchExpenseCategories.mockResolvedValue({ categories: [] });
    runtime.fetchSelectableBatches.mockResolvedValue({ batches: [] });
    runtime.fetchCreateOptions.mockResolvedValue({
      canCreate: true,
      canProxy: true,
      canProxyProcurementReimbursement: true,
      availableActions: ["create_expense_claim"],
      selfApplicantUserId: "user-1",
      selfProjectIds: ["proj-1", "proj-2"],
      companyEntities: [{ id: "comp-1", name: "宏盛建设" }],
      projects: [
        { id: "proj-1", code: "XM-01", name: "测试项目A" },
        { id: "proj-2", code: "XM-02", name: "测试项目B" }
      ],
      applicantUsers: [
        { id: "user-1", name: "综合员甲" },
        { id: "user-2", name: "张三" }
      ],
      expenseCategories: [],
      entryDefinition: { fields: [] }
    });
  });

  it("LinkedProcurementMultiSelect 选中首单后锁定同类型与同项目/范围并拒绝混选", async () => {
    const capturedSelectProps: Record<string, unknown>[] = [];
    const emitted: string[][] = [];
    const app = createSSRApp(
      defineComponent({
        render() {
          return h(LinkedProcurementMultiSelect, {
            modelValue: ["general:gp-1"],
            options: [
              makeSelectableItem({ id: "gp-1", code: "ZHCG-1", kind: "general", projectId: "proj-1" }),
              makeSelectableItem({ id: "gp-2", code: "ZHCG-2", kind: "general", projectId: "proj-1" }),
              makeSelectableItem({ id: "gp-other", code: "ZHCG-3", kind: "general", projectId: "proj-2", projectName: "项目B" }),
              makeSelectableItem({ id: "gp-daily", code: "ZHCG-4", kind: "general", scope: "company_daily", projectId: null, projectName: "公司日常" }),
              makeSelectableItem({ id: "sp-1", code: "LXCG-1", kind: "spot_material", projectId: "proj-1" })
            ],
            "onUpdate:modelValue": (val: string[]) => emitted.push(val)
          });
        }
      })
    );
    app.component("TSelect", {
      props: ["value", "options", "multiple", "filterable", "clearable"],
      setup(props: Record<string, unknown>) {
        capturedSelectProps.push(props);
        return () => h("div");
      }
    });

    await renderToString(app);
    const selectOptions = capturedSelectProps[0]?.options as Array<{ label: string; value: string; disabled: boolean }>;
    expect(selectOptions.find((o) => o.value === "general:gp-1")?.disabled).toBe(false);
    expect(selectOptions.find((o) => o.value === "general:gp-2")?.disabled).toBe(false);
    expect(selectOptions.find((o) => o.value === "general:gp-other")?.disabled).toBe(true);
    expect(selectOptions.find((o) => o.value === "general:gp-other")?.label).toContain("不同项目不可合并");
    expect(selectOptions.find((o) => o.value === "general:gp-daily")?.disabled).toBe(true);
    expect(selectOptions.find((o) => o.value === "general:gp-daily")?.label).toContain("项目与公司日常不可混报");
    expect(selectOptions.find((o) => o.value === "spot_material:sp-1")?.disabled).toBe(true);
    expect(selectOptions.find((o) => o.value === "spot_material:sp-1")?.label).toContain("不同类型不可混报");
  });

  it("ExpenseClaimCreatePage 支持复数 Query、剔除不可用单号提示、公司日常 scope 与综合部代填在职员工", async () => {
    runtime.query = {
      generalProcurementIds: "gp-1,gp-2,gp-occupied",
      projectId: "proj-1"
    };
    runtime.fetchSelectableProcurements.mockResolvedValueOnce({
      items: [
        makeSelectableItem({ id: "gp-1", code: "ZHCG-001", reason: "办公耗材" }),
        makeSelectableItem({ id: "gp-2", code: "ZHCG-002", reason: "设备配件" })
      ]
    });
    runtime.createExpenseClaim.mockResolvedValueOnce({
      id: "claim-new",
      code: "BX-NEW",
      status: "draft",
      requestedAmountCents: "10000"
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
        linkedProcurementKeys: string[];
        applicantMode: string;
        applicantUserId: string;
        reason: string;
        lines: Array<{ amountYuan: string; expenseCategory: string; purpose: string }>;
      };
      excludedQueryProcurementIds: { value: string[] };
      lockedToSelfApplicant: { value: boolean };
      loadOptions: () => Promise<void>;
      save: (submitImmediately?: boolean) => Promise<void>;
    };

    await setupResult.loadOptions();
    await flushAll();

    expect(setupResult.form.linkedProcurementKeys).toEqual(["general:gp-1", "general:gp-2"]);
    expect(setupResult.excludedQueryProcurementIds.value).toEqual(["gp-occupied"]);
    expect(setupResult.form.reason).toBe("ZHCG-001 等 2 张综合采购合并垫付报销：办公耗材；设备配件");
    expect(setupResult.lockedToSelfApplicant.value).toBe(false);

    setupResult.form.applicantMode = "system_user";
    setupResult.form.applicantUserId = "user-2";
    setupResult.form.lines[0]!.amountYuan = "100.00";
    await setupResult.save(false);

    expect(runtime.createExpenseClaim).toHaveBeenCalledWith(
      expect.objectContaining({
        claimType: "reimbursement",
        projectId: "proj-1",
        applicantUserId: "user-2",
        generalProcurementIds: ["gp-1", "gp-2"]
      })
    );
    scope.stop();
  });

  it("ExpenseClaimCreatePage 支持公司日常 scope=company_daily、兼容迁移旧 localBusinessForm.linkedProcurementKey 及切换项目二次确认", async () => {
    localStorageMap.set(
      "jg:business-form:v1:user-1:expense-create",
      JSON.stringify({
        owner: "user-1",
        revision: "rev-1",
        savedAt: Date.now(),
        value: {
          form: {
            claimType: "reimbursement",
            projectId: "",
            linkedProcurementKey: "general:gp-daily-1",
            reason: "公司日常采购",
            lines: []
          },
          submissionUncertain: false
        }
      })
    );
    runtime.fetchSelectableProcurements.mockResolvedValue({
      items: [
        makeSelectableItem({
          id: "gp-daily-1",
          code: "ZHCG-DAILY-1",
          scope: "company_daily",
          projectId: null,
          projectName: "公司日常",
          reason: "日常办公用品"
        })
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
        projectId: string;
        linkedProcurementKeys: string[];
        linkedProcurementKey?: string;
      };
      clearProcurementConfirmVisible: { value: boolean };
      handleProjectSelect: (val: string) => void;
      confirmClearProcurementSelection: () => void;
      cancelClearProcurementSelection: () => void;
      loadOptions: () => Promise<void>;
    };

    await setupResult.loadOptions();
    await flushAll();

    expect(setupResult.form.linkedProcurementKeys).toEqual(["general:gp-daily-1"]);
    expect("linkedProcurementKey" in setupResult.form).toBe(false);

    // 尝试切换项目：先弹二次确认，取消保持不变，确认后清空
    setupResult.handleProjectSelect("proj-1");
    expect(setupResult.clearProcurementConfirmVisible.value).toBe(true);
    expect(setupResult.form.projectId).toBe("");
    expect(setupResult.form.linkedProcurementKeys).toEqual(["general:gp-daily-1"]);

    setupResult.cancelClearProcurementSelection();
    expect(setupResult.clearProcurementConfirmVisible.value).toBe(false);
    expect(setupResult.form.linkedProcurementKeys).toEqual(["general:gp-daily-1"]);

    setupResult.handleProjectSelect("proj-1");
    setupResult.confirmClearProcurementSelection();
    expect(setupResult.form.projectId).toBe("proj-1");
    expect(setupResult.form.linkedProcurementKeys).toEqual([]);
    scope.stop();
  });

  it("ExpenseClaimCreatePage 普通员工关联采购单时锁定本人发起，且当传入 scope=company_daily 时正确透传 scope", async () => {
    runtime.query = {
      generalProcurementIds: "gp-daily-1",
      scope: "company_daily"
    };
    runtime.fetchCreateOptions.mockResolvedValueOnce({
      canCreate: true,
      canProxy: true,
      canProxyProcurementReimbursement: false,
      availableActions: ["create_expense_claim"],
      selfApplicantUserId: "user-1",
      selfProjectIds: [],
      companyEntities: [{ id: "comp-1", name: "宏盛建设" }],
      projects: [],
      applicantUsers: [{ id: "user-1", name: "员工甲" }],
      expenseCategories: [],
      entryDefinition: { fields: [] }
    });
    runtime.fetchSelectableProcurements.mockResolvedValueOnce({
      items: [
        makeSelectableItem({
          id: "gp-daily-1",
          code: "ZHCG-DAILY-1",
          scope: "company_daily",
          projectId: null,
          projectName: "公司日常"
        })
      ]
    });

    const scope = effectScope();
    const setupResult = scope.run(() =>
      ExpenseClaimCreatePage.setup!(
        { mode: "create" },
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      lockedToSelfApplicant: { value: boolean };
      loadOptions: () => Promise<void>;
    };

    await setupResult.loadOptions();
    await flushAll();

    expect(runtime.fetchSelectableProcurements).toHaveBeenCalledWith({ scope: "company_daily" });
    expect(setupResult.lockedToSelfApplicant.value).toBe(true);
    scope.stop();
  });

  it("ExpenseClaimDetailPage edit-draft 传 excludeClaimId 并支持同项目同类型增删提交，审批页渲染 LinkedProcurementsSummaryCard", async () => {
    const detailData = makeDetailReadModel();
    runtime.fetchDetail.mockResolvedValue(detailData);
    runtime.fetchCapability.mockResolvedValue({
      claimId: "claim-1",
      availableActions: ["edit_returned_expense_claim"],
      removableAttachmentIds: []
    });
    runtime.fetchSelectableProcurements.mockResolvedValue({
      items: [
        makeSelectableItem({ id: "gp-1", code: "ZHCG-20261211-001", reason: "办公耗材" }),
        makeSelectableItem({ id: "gp-2", code: "ZHCG-20261211-002", reason: "打印纸" }),
        makeSelectableItem({ id: "gp-3", code: "ZHCG-20261211-003", reason: "文件夹" })
      ]
    });
    runtime.editReturnedDraft.mockResolvedValue({
      id: "claim-1",
      status: "draft",
      updatedAt: "2026-12-11T02:00:00.000Z",
      requestedAmountCents: "24000"
    });

    const pageComponent = ExpenseClaimDetailPage as Component & {
      setup?: NonNullable<typeof ExpenseClaimDetailPage.setup>;
      ssrRender?: unknown;
    };

    // 1. edit-draft 增删保存
    const scope = effectScope();
    const editSetup = scope.run(() =>
      pageComponent.setup!(
        { actionPage: "edit-draft" } as never,
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      detail: { value: ExpenseClaimDetailReadModel | null };
      draftForm: { value: { linkedProcurementKeys: string[] } };
      initReturnedDraftEditor: () => boolean;
      saveReturnedDraft: () => Promise<void>;
    };
    editSetup.detail.value = detailData;
    expect(editSetup.initReturnedDraftEditor()).toBe(true);
    await flushAll();

    expect(runtime.fetchSelectableProcurements).toHaveBeenCalledWith({
      excludeClaimId: "claim-1",
      kind: "general",
      projectId: "proj-1"
    });
    expect(editSetup.draftForm.value.linkedProcurementKeys).toEqual(["general:gp-1", "general:gp-2"]);

    // 移除 gp-2 并增加 gp-3
    editSetup.draftForm.value.linkedProcurementKeys = ["general:gp-1", "general:gp-3"];
    await editSetup.saveReturnedDraft();

    expect(runtime.editReturnedDraft).toHaveBeenCalledWith(
      "claim-1",
      expect.objectContaining({
        generalProcurementIds: ["gp-1", "gp-3"]
      })
    );
    scope.stop();

    // 2. review 审批页渲染 LinkedProcurementsSummaryCard
    const ReviewPage = defineComponent({
      setup() {
        const res = pageComponent.setup!(
          { actionPage: "review" } as never,
          { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
        ) as Record<string, { value: unknown }>;
        res.loading.value = false;
        res.detail.value = detailData;
        return res;
      }
    });
    Object.assign(ReviewPage, { ssrRender: pageComponent.ssrRender });
    const app = createSSRApp(ReviewPage);
    app.use(createStoreRegistry());
    for (const name of [
      "RouterLink", "TButton", "TCard", "TAlert", "TDialog", "TTextarea", "TInput", "TSelect",
      "TUpload", "TPopconfirm", "TTag", "TRadio", "TRadioGroup", "TLoading", "TForm", "TFormItem", "TCheckbox", "TLink"
    ]) {
      app.component(name, {
        props: ["message", "header", "title", "label", "visible"],
        setup(props: Record<string, unknown>, { slots }: { slots: Slots }) {
          return () => h("div", [
            props.message ? String(props.message) : null,
            props.title ? String(props.title) : null,
            props.label ? String(props.label) : null,
            slots.title?.(),
            slots.default?.(),
            slots.footer?.(),
            slots.actions?.()
          ]);
        }
      });
    }
    const html = await renderToString(app);
    expect(html).toContain("关联原采购申请明细（共 2 张）");
    expect(html).toContain("ZHCG-20261211-001");
    expect(html).toContain("ZHCG-20261211-002");
    expect(html).toContain("采购清单.pdf");
  });

  it("ExpenseClaimDetailPage edit-draft 根据实时关联采购动态显隐成本归属并在关联采购时清空 costBearingCompanyEntityId", async () => {
    runtime.fetchCapability.mockResolvedValue({
      claimId: "claim-1",
      availableActions: ["edit_returned_expense_claim"],
      removableAttachmentIds: []
    });
    runtime.fetchSelectableProcurements.mockResolvedValue({
      items: [makeSelectableItem({ id: "gp-1", code: "ZHCG-20261211-001", reason: "办公耗材" })]
    });
    runtime.editReturnedDraft.mockResolvedValue({
      id: "claim-1",
      status: "draft",
      updatedAt: "2026-12-11T03:00:00.000Z",
      requestedAmountCents: "24000"
    });

    const pageComponent = ExpenseClaimDetailPage as Component & {
      setup?: NonNullable<typeof ExpenseClaimDetailPage.setup>;
    };

    // 场景 A：原本无关联采购且选了成本归属 comp-1 -> 改为关联采购后隐藏成本归属并显式清空 costBearingCompanyEntityId=null
    const unlinkedDetail = makeDetailReadModel({
      linkedProcurementKind: null,
      linkedProcurementCount: 0,
      linkedProcurements: [],
      generalProcurement: null,
      costBearingCompanyEntityId: "comp-1"
    } as Partial<ExpenseClaimDetailReadModel>);
    runtime.fetchDetail.mockResolvedValueOnce(unlinkedDetail);

    const scopeA = effectScope();
    const vmA = scopeA.run(() =>
      pageComponent.setup!(
        { actionPage: "edit-draft" } as never,
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      detail: { value: ExpenseClaimDetailReadModel | null };
      draftForm: { value: { linkedProcurementKeys: string[]; costBearingCompany: string } };
      showDraftCostBearingField: { value: boolean };
      initReturnedDraftEditor: () => boolean;
      saveReturnedDraft: () => Promise<void>;
    };
    vmA.detail.value = unlinkedDetail;
    expect(vmA.initReturnedDraftEditor()).toBe(true);
    await flushAll();
    expect(vmA.showDraftCostBearingField.value).toBe(true);

    vmA.draftForm.value.linkedProcurementKeys = ["general:gp-1"];
    await flushAll();
    expect(vmA.showDraftCostBearingField.value).toBe(false);

    await vmA.saveReturnedDraft();
    expect(runtime.editReturnedDraft).toHaveBeenCalledWith(
      "claim-1",
      expect.objectContaining({
        costBearingCompanyEntityId: null,
        generalProcurementIds: ["gp-1"]
      })
    );
    scopeA.stop();

    // 场景 B：原本关联采购 -> 清空关联采购后展示成本归属并提交所选成本归属主体
    runtime.editReturnedDraft.mockClear();
    const linkedDetail = makeDetailReadModel();
    runtime.fetchDetail.mockResolvedValueOnce(linkedDetail);

    const scopeB = effectScope();
    const vmB = scopeB.run(() =>
      pageComponent.setup!(
        { actionPage: "edit-draft" } as never,
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      detail: { value: ExpenseClaimDetailReadModel | null };
      draftForm: { value: { linkedProcurementKeys: string[]; costBearingCompany: string } };
      showDraftCostBearingField: { value: boolean };
      initReturnedDraftEditor: () => boolean;
      saveReturnedDraft: () => Promise<void>;
    };
    vmB.detail.value = linkedDetail;
    expect(vmB.initReturnedDraftEditor()).toBe(true);
    await flushAll();
    expect(vmB.showDraftCostBearingField.value).toBe(false);

    vmB.draftForm.value.linkedProcurementKeys = [];
    vmB.draftForm.value.costBearingCompany = "comp-2";
    await flushAll();
    expect(vmB.showDraftCostBearingField.value).toBe(true);

    await vmB.saveReturnedDraft();
    expect(runtime.editReturnedDraft).toHaveBeenCalledWith(
      "claim-1",
      expect.objectContaining({
        costBearingCompanyEntityId: "comp-2",
        generalProcurementIds: []
      })
    );
    scopeB.stop();
  });

  it("comprehensive_staff 具备零星材料采购工作台与台账导航只读可见性", () => {
    const paths = visibleAdminNavigationItems(["comprehensive_staff"], ["comprehensive_staff"]).map((item) => item.path);
    expect(paths).toContain("/零星采购工作台");
  });
});
