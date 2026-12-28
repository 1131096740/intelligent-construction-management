import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { createSSRApp, defineComponent, effectScope, h, nextTick, reactive, type Component, type Slots } from "vue";
import { renderToString } from "vue/server-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProcurementDetail } from "../../api/general-procurement.api";

const runtime = vi.hoisted(() => ({
  fetchProcurementDetail: vi.fn(),
  reviewProcurement: vi.fn(),
  withdrawProcurement: vi.fn(),
  notifyActionCompleted: vi.fn().mockResolvedValue(undefined),
  handleActionErrorAndCheckStolen: vi.fn().mockResolvedValue({
    handledAsStolen: false,
    errorMessage: "操作未完成，请核对后重试"
  }),
  routerPush: vi.fn(),
  routerReplace: vi.fn(),
  routeParams: { procurementId: "gp-inline-1" }
}));

vi.mock("vue", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue")>();
  return {
    ...original,
    onMounted: () => undefined,
    useSSRContext: () => ({ modules: new Set<string>() })
  };
});

vi.mock("vue-router", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue-router")>();
  return {
    ...original,
    useRoute: () => ({ params: runtime.routeParams, fullPath: `/综合采购申请/${runtime.routeParams.procurementId}` }),
    useRouter: () => ({ push: runtime.routerPush, replace: runtime.routerReplace })
  };
});

vi.mock("../../stores/continuous-approval.store", () => ({
  useContinuousApprovalStore: () => ({
    notifyActionCompleted: runtime.notifyActionCompleted,
    handleActionErrorAndCheckStolen: runtime.handleActionErrorAndCheckStolen
  })
}));

vi.mock("../../api/general-procurement.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/general-procurement.api")>();
  return {
    ...original,
    fetchProcurementDetail: runtime.fetchProcurementDetail,
    reviewProcurement: runtime.reviewProcurement,
    withdrawProcurement: runtime.withdrawProcurement
  };
});

vi.mock("../../lib/feedback-toast", () => ({
  toastSuccess: vi.fn(),
  toastInfo: vi.fn(),
  toastWarning: vi.fn(),
  toastError: vi.fn()
}));

import GeneralProcurementDetailPage from "./GeneralProcurementDetailPage.vue";

runtime.routeParams = reactive(runtime.routeParams);

function makeV2ReviewableDetail(overrides: Partial<ProcurementDetail> = {}): ProcurementDetail {
  return {
    id: "gp-inline-1",
    code: "ZCG-2026-0099",
    requestProtocolVersion: 2,
    scope: "project",
    projectId: "proj-1",
    projectName: "昆明示范项目",
    companyEntityId: "company-1",
    companyName: "宏盛建设",
    applicantName: "李综合",
    category: "office_supplies",
    categoryLabel: "办公用品",
    reason: "项目部办公耗材采购",
    requestedAmountCents: null,
    estimatedAmount: "1500.00",
    status: "approval_pending",
    statusLabel: "审批中",
    updatedAt: "2026-12-15T08:00:00.000Z",
    revision: 4,
    currentNodeName: "综合部主管、项目经理",
    requiresSelfReviewConfirmation: false,
    reviewDuties: [
      { nodeIndex: 0, name: "综合部主管" },
      { nodeIndex: 1, name: "项目经理" }
    ],
    closedAt: null,
    closedByName: null,
    canDeleteDraft: false,
    canAbandon: false,
    canAdvanceReimburse: false,
    canClose: false,
    canCancelPayment: false,
    canEdit: false,
    canSubmit: false,
    canReview: true,
    canWithdraw: false,
    canArchive: false,
    canRequestPayment: false,
    archive: null,
    approvals: [
      {
        id: "inst-gp-1",
        status: "in_progress",
        nodes: [
          { name: "综合部主管", approved: false },
          { name: "项目经理", approved: false }
        ],
        actions: []
      }
    ],
    submissions: [],
    payments: [],
    paymentSummary: {
      paymentCount: 0,
      totalRequestedAmountCents: "0",
      totalPaidAmountCents: "0",
      reservedAmountCents: "0",
      availableAmountCents: null
    },
    ...overrides
  };
}

async function renderPage(detailData: ProcurementDetail) {
  const storeRegistry = createStoreRegistry();
  setActiveStoreRegistry(storeRegistry);
  const pageComponent = GeneralProcurementDetailPage as Component & {
    setup?: NonNullable<typeof GeneralProcurementDetailPage.setup>;
    ssrRender?: unknown;
  };
  const Wrapper = defineComponent({
    setup() {
      const res = pageComponent.setup!(
        {},
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      ) as Record<string, { value: unknown }>;
      res.loading.value = false;
      res.detail.value = detailData;
      return res;
    }
  });
  Object.assign(Wrapper, { ssrRender: pageComponent.ssrRender });
  const app = createSSRApp(Wrapper);
  app.use(storeRegistry);
  app.component("RouterLink", {
    props: ["to"],
    setup(props: Record<string, unknown>, { slots }: { slots: Slots }) {
      return () => h("a", { href: String(props.to ?? "") }, slots.default?.());
    }
  });
  for (const name of [
    "TButton", "TSpace", "TCard", "TAlert", "TDialog", "TTextarea", "TInput", "TSelect",
    "TUpload", "TPopconfirm", "TTag", "TRadio", "TRadioGroup", "TLoading", "TCheckboxGroup",
    "TTooltip", "TCheckbox", "TLink"
  ]) {
    app.component(name, {
      props: ["message", "header", "visible", "label"],
      setup(props: Record<string, unknown>, { slots }: { slots: Slots }) {
        return () =>
          h("div", { "data-stub": name }, [
            props.message ? String(props.message) : null,
            props.header ? String(props.header) : null,
            slots.title?.(),
            slots.default?.(),
            slots.footer?.()
          ]);
      }
    });
  }
  return renderToString(app);
}

describe("GeneralProcurementDetailPage 页内直批 (JgInlineApprovalPanel)", () => {
  beforeEach(() => {
    setActiveStoreRegistry(createStoreRegistry());
    runtime.fetchProcurementDetail.mockReset();
    runtime.reviewProcurement.mockReset();
    runtime.withdrawProcurement.mockReset();
    runtime.routerPush.mockReset();
    runtime.routerReplace.mockReset();
    runtime.notifyActionCompleted.mockReset();
    runtime.notifyActionCompleted.mockResolvedValue(undefined);
    runtime.handleActionErrorAndCheckStolen.mockReset();
    runtime.handleActionErrorAndCheckStolen.mockResolvedValue({
      handledAsStolen: false,
      errorMessage: "操作未完成，请核对后重试"
    });
    runtime.routeParams.procurementId = "gp-inline-1";
  });

  it("canReview 为 true 时在详情页内直接渲染 JgInlineApprovalPanel（无审批弹窗），且采购需求清单位于审批办理区上方、审批进度位于审批办理区下方", async () => {
    const html = await renderPage(makeV2ReviewableDetail());
    const itemsIndex = html.indexOf("采购需求清单");
    const panelIndex = html.indexOf('data-testid="jg-inline-approval-panel"');
    const progressIndex = html.indexOf('aria-label="完整审批进度"');
    expect(itemsIndex).toBeGreaterThan(-1);
    expect(panelIndex).toBeGreaterThan(itemsIndex);
    expect(progressIndex).toBeGreaterThan(panelIndex);
    expect(html).toContain("本次办理职责");
    expect(html).toContain("同意通过");
    expect(html).toContain("驳回（退回修改）");
    expect(html).not.toContain("审批综合采购申请");
  });

  it("V2 页内批准默认选中首个职责、透传 expectedNodeIndex 并推进连续审批计数", async () => {
    const initial = makeV2ReviewableDetail();
    const afterApprove = makeV2ReviewableDetail({ revision: 5, canReview: false, status: "approved_pending_procurement" });
    runtime.fetchProcurementDetail
      .mockResolvedValueOnce(initial)
      .mockResolvedValueOnce(afterApprove);
    runtime.reviewProcurement.mockResolvedValue({});

    const pageComponent = GeneralProcurementDetailPage as Component & {
      setup?: NonNullable<typeof GeneralProcurementDetailPage.setup>;
    };
    const scope = effectScope();
    const setupResult = scope.run(() =>
      pageComponent.setup!(
        {},
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      detail: { value: ProcurementDetail | undefined };
      reviewDutyIndex: { value: number | undefined };
      continuousApprovalSignal: { value: number };
      reviewError: { value: string };
      error: { value: string };
      dialogError: { value: string };
      decide: (
        decision: "approve" | "return",
        payload?: { comment: string; selfReviewReason: string; confirmationPassword: string }
      ) => Promise<void>;
    };

    setupResult.detail.value = initial;
    await nextTick();
    expect(setupResult.reviewDutyIndex.value).toBe(0);

    await setupResult.decide("approve", {
      comment: "同意采购",
      selfReviewReason: "",
      confirmationPassword: ""
    });

    expect(runtime.reviewProcurement).toHaveBeenCalledWith("gp-inline-1", {
      revision: 4,
      expectedNodeIndex: 0,
      decision: "approve",
      comment: "同意采购"
    });
    expect(runtime.fetchProcurementDetail).toHaveBeenCalledWith("gp-inline-1");
    expect(runtime.notifyActionCompleted).toHaveBeenCalledTimes(1);
    expect(runtime.notifyActionCompleted).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "approve",
        businessType: "general_procurement",
        businessId: "gp-inline-1"
      }),
      expect.any(Object)
    );
    expect(runtime.fetchProcurementDetail.mock.invocationCallOrder[0]).toBeLessThan(
      runtime.notifyActionCompleted.mock.invocationCallOrder[0]!
    );
    expect(setupResult.reviewError.value).toBe("");
    expect(setupResult.error.value).toBe("");
    expect(setupResult.dialogError.value).toBe("");
    scope.stop();
  });

  it("页内退回校验必填原因、使用 decision='return' 且支持自审确认与报错隔离", async () => {
    const selfReviewDetail = makeV2ReviewableDetail({
      requiresSelfReviewConfirmation: true
    });
    runtime.fetchProcurementDetail.mockResolvedValue(selfReviewDetail);
    runtime.reviewProcurement.mockResolvedValue({});

    const pageComponent = GeneralProcurementDetailPage as Component & {
      setup?: NonNullable<typeof GeneralProcurementDetailPage.setup>;
    };
    const scope = effectScope();
    const setupResult = scope.run(() =>
      pageComponent.setup!(
        {},
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      detail: { value: ProcurementDetail | undefined };
      reviewDutyIndex: { value: number | undefined };
      reviewError: { value: string };
      error: { value: string };
      dialogError: { value: string };
      continuousApprovalSignal: { value: number };
      decide: (
        decision: "approve" | "return",
        payload?: { comment: string; selfReviewReason: string; confirmationPassword: string }
      ) => Promise<void>;
    };

    setupResult.detail.value = selfReviewDetail;
    await nextTick();
    setupResult.reviewDutyIndex.value = 1;

    // 空退回原因拦截到 reviewError，不污染 error / dialogError
    await setupResult.decide("return", {
      comment: "   ",
      selfReviewReason: "兼任审批",
      confirmationPassword: "Password123!"
    });
    expect(setupResult.reviewError.value).toBe("请填写退回原因");
    expect(setupResult.error.value).toBe("");
    expect(setupResult.dialogError.value).toBe("");
    expect(runtime.reviewProcurement).not.toHaveBeenCalled();

    // 填写完整原因与自审信息后成功提交 decision: "return"
    await setupResult.decide("return", {
      comment: "请补充规格型号",
      selfReviewReason: "本人兼任项目经理复核",
      confirmationPassword: "Password123!"
    });
    expect(runtime.reviewProcurement).toHaveBeenCalledWith("gp-inline-1", {
      revision: 4,
      expectedNodeIndex: 1,
      decision: "return",
      comment: "请补充规格型号",
      selfReviewReason: "本人兼任项目经理复核",
      confirmationPassword: "Password123!"
    });
    expect(runtime.notifyActionCompleted).toHaveBeenCalledTimes(1);
    expect(runtime.notifyActionCompleted).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "return",
        businessType: "general_procurement",
        businessId: "gp-inline-1"
      }),
      expect.any(Object)
    );
    scope.stop();
  });

  it("P0 回归：路由 procurementId 切换时自动重载新单并清空审批表单、报错与弹窗态", async () => {
    const first = makeV2ReviewableDetail({ id: "gp-inline-1", code: "ZCG-2026-0001" });
    const second = makeV2ReviewableDetail({ id: "gp-inline-2", code: "ZCG-2026-0002" });
    runtime.fetchProcurementDetail.mockResolvedValueOnce(second);

    const pageComponent = GeneralProcurementDetailPage as Component & {
      setup?: NonNullable<typeof GeneralProcurementDetailPage.setup>;
    };
    const scope = effectScope();
    const setupResult = scope.run(() =>
      pageComponent.setup!(
        {},
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      detail: { value: ProcurementDetail | undefined };
      review: { value: { comment: string; selfReviewReason: string; confirmationPassword: string } };
      reviewError: { value: string };
      error: { value: string };
      dialogError: { value: string };
      archiveVisible: { value: boolean };
      withdrawVisible: { value: boolean };
    };

    setupResult.detail.value = first;
    setupResult.review.value = {
      comment: "上一单残留意见",
      selfReviewReason: "上一单自审原因",
      confirmationPassword: "OldPassword!"
    };
    setupResult.reviewError.value = "上一单报错";
    setupResult.error.value = "旧错误";
    setupResult.dialogError.value = "旧弹窗错误";
    setupResult.archiveVisible.value = true;
    setupResult.withdrawVisible.value = true;

    runtime.routeParams.procurementId = "gp-inline-2";
    await nextTick();
    await Promise.resolve();
    await nextTick();

    expect(runtime.fetchProcurementDetail).toHaveBeenCalledWith("gp-inline-2");
    expect(setupResult.detail.value?.id).toBe("gp-inline-2");
    expect(setupResult.review.value).toEqual({
      comment: "",
      selfReviewReason: "",
      confirmationPassword: ""
    });
    expect(setupResult.reviewError.value).toBe("");
    expect(setupResult.error.value).toBe("");
    expect(setupResult.dialogError.value).toBe("");
    expect(setupResult.archiveVisible.value).toBe(false);
    expect(setupResult.withdrawVisible.value).toBe(false);
    scope.stop();
  });

  it("P0 回归：scrollToInlineApproval 仅平滑滚至容器(block:'start')并聚焦容器，绝不 focus textarea 强弹键盘", async () => {
    const pageComponent = GeneralProcurementDetailPage as Component & {
      setup?: NonNullable<typeof GeneralProcurementDetailPage.setup>;
    };
    const scope = effectScope();
    const setupResult = scope.run(() =>
      pageComponent.setup!(
        {},
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      detail: { value: ProcurementDetail | undefined };
      inlineApprovalSectionRef: { value: HTMLElement | null };
      scrollToInlineApproval: () => Promise<void>;
    };

    const scrollIntoView = vi.fn();
    const containerFocus = vi.fn();
    const textareaFocus = vi.fn();
    const querySelector = vi.fn(() => ({ focus: textareaFocus }));
    setupResult.detail.value = makeV2ReviewableDetail();
    setupResult.inlineApprovalSectionRef.value = {
      scrollIntoView,
      focus: containerFocus,
      querySelector
    } as unknown as HTMLElement;

    await setupResult.scrollToInlineApproval();
    expect(scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "start" });
    expect(containerFocus).toHaveBeenCalledWith({ preventScroll: true });
    expect(querySelector).not.toHaveBeenCalled();
    expect(textareaFocus).not.toHaveBeenCalled();
    scope.stop();
  });

  it("Bug 3 & Bug 4 & Wave A：静默刷新共享 loadRequestId、审批成功/抢审调 completeDecision、刷新失败不报假错、进度终结去重刷新、撤回清表单", async () => {
    let resolveSilent!: (val: ProcurementDetail) => void;
    let resolveLoad!: (val: ProcurementDetail) => void;
    runtime.fetchProcurementDetail
      .mockImplementationOnce(() => new Promise<ProcurementDetail>((resolve) => { resolveSilent = resolve; }))
      .mockImplementationOnce(() => new Promise<ProcurementDetail>((resolve) => { resolveLoad = resolve; }));

    const completeDecision = vi.fn();
    const reset = vi.fn();
    const pageComponent = GeneralProcurementDetailPage as Component & {
      setup?: NonNullable<typeof GeneralProcurementDetailPage.setup>;
    };
    const scope = effectScope();
    const setupResult = scope.run(() =>
      pageComponent.setup!(
        {},
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      detail: { value: ProcurementDetail | undefined };
      review: { value: { comment: string; selfReviewReason: string; confirmationPassword: string } };
      reviewError: { value: string };
      inlineApprovalPanelRef: { value: { completeDecision: typeof completeDecision; reset: typeof reset } | null };
      refreshDetailSilently: () => Promise<void>;
      load: () => Promise<void>;
      decide: (
        decision: "approve" | "return",
        payload?: { comment: string; selfReviewReason: string; confirmationPassword: string }
      ) => Promise<void>;
      withdraw: () => Promise<void>;
      handleApprovalProgressLoaded: (flow: {
        id: string;
        status: string;
        currentNodeIndex: number;
        canHandle: boolean;
        updatedAt?: string;
      } | null) => void;
    };

    setupResult.inlineApprovalPanelRef.value = { completeDecision, reset };

    // 1. refreshDetailSilently 共享 loadRequestId，滞后返回不得覆盖后续 load()
    const silentReq = setupResult.refreshDetailSilently();
    const loadReq = setupResult.load();
    resolveLoad(makeV2ReviewableDetail({ revision: 9 }));
    await loadReq;
    resolveSilent(makeV2ReviewableDetail({ revision: 3 }));
    await silentReq;
    expect(setupResult.detail.value?.revision).toBe(9);

    // 2. 审批 POST 成功但后续 load() 失败：已调 completeDecision("succeeded") 且 reviewError 不报假错
    runtime.fetchProcurementDetail
      .mockResolvedValueOnce(makeV2ReviewableDetail({ revision: 9 }))
      .mockRejectedValueOnce(new Error("刷新超时"));
    runtime.reviewProcurement.mockResolvedValueOnce({});
    await setupResult.decide("approve", {
      comment: "同意",
      selfReviewReason: "",
      confirmationPassword: ""
    });
    expect(completeDecision).toHaveBeenCalledWith("succeeded");
    expect(setupResult.reviewError.value).toBe("");

    // 3. 抢审 handledAsStolen：调 completeDecision("stolen") 并清空表单与密码
    setupResult.review.value = { comment: "残留", selfReviewReason: "残留原因", confirmationPassword: "pwd" };
    runtime.fetchProcurementDetail.mockResolvedValueOnce(makeV2ReviewableDetail({ revision: 9 }));
    runtime.reviewProcurement.mockRejectedValueOnce(new Error("409"));
    runtime.handleActionErrorAndCheckStolen.mockResolvedValueOnce({
      handledAsStolen: true,
      errorMessage: ""
    });
    await setupResult.decide("approve", {
      comment: "残留",
      selfReviewReason: "残留原因",
      confirmationPassword: "pwd"
    });
    expect(completeDecision).toHaveBeenCalledWith("stolen");
    expect(setupResult.review.value).toEqual({ comment: "", selfReviewReason: "", confirmationPassword: "" });

    // 4. ApprovalProgressPanel @loaded 终结/不可办理时去重刷新一次
    runtime.fetchProcurementDetail.mockClear();
    runtime.fetchProcurementDetail.mockResolvedValue(makeV2ReviewableDetail({ revision: 10, canReview: false }));
    const endedFlow = { id: "inst-gp-1", status: "approved", currentNodeIndex: 1, canHandle: false };
    setupResult.handleApprovalProgressLoaded(endedFlow);
    setupResult.handleApprovalProgressLoaded(endedFlow);
    await nextTick();
    expect(runtime.fetchProcurementDetail).toHaveBeenCalledTimes(1);

    // 5. 撤回成功后清空 review 表单并 reset 面板
    setupResult.detail.value = makeV2ReviewableDetail({ canWithdraw: true });
    setupResult.review.value = { comment: "草稿意见", selfReviewReason: "原因", confirmationPassword: "pwd" };
    runtime.fetchProcurementDetail
      .mockResolvedValueOnce(makeV2ReviewableDetail({ canWithdraw: true }))
      .mockResolvedValueOnce(makeV2ReviewableDetail({ status: "draft", canReview: false }));
    runtime.withdrawProcurement.mockResolvedValueOnce({});
    await setupResult.withdraw();
    expect(setupResult.review.value).toEqual({ comment: "", selfReviewReason: "", confirmationPassword: "" });
    expect(reset).toHaveBeenCalled();
    scope.stop();
  });
});
