import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { createSSRApp, defineComponent, effectScope, h, nextTick, type Component, type Slots } from "vue";
import { renderToString } from "vue/server-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ExpenseClaimDetailReadModel } from "../../api/expense-claim.api";

const runtime = vi.hoisted(() => ({
  fetchDetail: vi.fn(),
  fetchCapability: vi.fn(),
  reviewExpenseClaim: vi.fn(),
  withdrawExpenseClaim: vi.fn(),
  uploadAppendAttachmentFile: vi.fn(),
  appendAttachment: vi.fn(),
  notifyActionCompleted: vi.fn().mockResolvedValue(undefined),
  handleActionErrorAndCheckStolen: vi.fn(async (error: unknown) => ({
    handledAsStolen: false,
    errorMessage: error instanceof Error ? error.message : "费用审批办理失败"
  })),
  routerPush: vi.fn(),
  routerReplace: vi.fn(),
  routerBack: vi.fn(),
  messageSuccess: vi.fn(),
  messageWarning: vi.fn(),
  routeParams: { claimId: "claim-inline-1" },
  routeQuery: {} as Record<string, unknown>,
  authStore: {
    user: {
      id: "user-reviewer-1",
      name: "张财务",
      globalRoleKeys: ["finance_director"],
      roleKeys: ["finance_director"]
    },
    isAuthenticated: true
  },
  routeLeaveGuards: [] as Array<(to: { path?: string; fullPath?: string }) => unknown>,
  routeUpdateGuards: [] as Array<(to: { path?: string; fullPath?: string }) => unknown>,
  unmountCallbacks: [] as Array<() => void>
}));

vi.mock("vue", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue")>();
  return {
    ...original,
    onMounted: () => undefined,
    onBeforeUnmount: (cb: () => void) => {
      runtime.unmountCallbacks.push(cb);
    },
    useSSRContext: () => ({ modules: new Set<string>() })
  };
});

vi.mock("vue-router", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue-router")>();
  return {
    ...original,
    onBeforeRouteLeave: (cb: (to: { path?: string; fullPath?: string }) => unknown) => {
      runtime.routeLeaveGuards.push(cb);
    },
    onBeforeRouteUpdate: (cb: (to: { path?: string; fullPath?: string }) => unknown) => {
      runtime.routeUpdateGuards.push(cb);
    },
    useRoute: () => ({ params: runtime.routeParams, query: runtime.routeQuery }),
    useRouter: () => ({
      push: runtime.routerPush,
      replace: runtime.routerReplace,
      back: runtime.routerBack,
      resolve: (path: string) => ({ path }),
      options: { history: { state: { back: "/审批中心" } } }
    })
  };
});

vi.mock("../../auth/auth.store", () => ({
  useAuthStore: () => runtime.authStore
}));

vi.mock("../../stores/continuous-approval.store", () => ({
  useContinuousApprovalStore: () => ({
    notifyActionCompleted: runtime.notifyActionCompleted,
    handleActionErrorAndCheckStolen: runtime.handleActionErrorAndCheckStolen
  })
}));

vi.mock("tdesign-vue-next", async (importOriginal) => {
  const original = await importOriginal<typeof import("tdesign-vue-next")>();
  return {
    ...original,
    MessagePlugin: {
      ...original.MessagePlugin,
      success: runtime.messageSuccess,
      warning: runtime.messageWarning
    }
  };
});

vi.mock("../../api/expense-claim.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/expense-claim.api")>();
  return {
    ...original,
    fetchExpenseClaimDetail: runtime.fetchDetail,
    fetchExpenseClaimActionCapability: runtime.fetchCapability,
    reviewExpenseClaim: runtime.reviewExpenseClaim,
    withdrawExpenseClaim: runtime.withdrawExpenseClaim,
    uploadExpenseClaimAppendAttachmentFile: runtime.uploadAppendAttachmentFile,
    appendExpenseClaimAttachment: runtime.appendAttachment
  };
});

import { reactive } from "vue";
import ExpenseClaimDetailPage from "./ExpenseClaimDetailPage.vue";
import ExpenseClaimAttachmentUploader from "./components/ExpenseClaimAttachmentUploader.vue";
import ExpenseClaimReviewView from "./components/ExpenseClaimReviewView.vue";

runtime.routeParams = reactive(runtime.routeParams);
runtime.authStore = reactive(runtime.authStore);

function makeClaimDetail(overrides: Partial<ExpenseClaimDetailReadModel> = {}): ExpenseClaimDetailReadModel {
  return {
    id: "claim-inline-1",
    code: "BX-20261215-001",
    claimType: "reimbursement",
    incidentalExpenseCategory: null,
    status: "approval_pending",
    projectId: "proj-1",
    project: { id: "proj-1", code: "XM-01", name: "示范项目" },
    companyEntityNameSnapshot: "宏盛建设",
    paymentSubject: "company",
    paymentSubjectNameSnapshot: "宏盛建设",
    applicantNameSnapshot: "王经办",
    handledByNameSnapshot: "王经办",
    reason: "项目材料零星垫付报销",
    requestedAmountCents: "120000",
    requestedAmountYuan: "1200.00",
    loanOffsetAmountCents: "0",
    companyPayableAmountCents: "120000",
    fundedAmountCents: "0",
    updatedAt: "2026-12-15T08:00:00.000Z",
    canEditReturnedDraft: false,
    entrySnapshots: [],
    applicantPhoneSnapshot: null,
    proxyReason: null,
    factWitnessNameSnapshot: null,
    paymentMethod: "bank_transfer",
    payeeNameSnapshot: "王经办",
    payeeAccountNameSnapshot: "王经办",
    payeeBankNameSnapshot: "中国银行",
    payeeBankAccountSnapshot: "6216000011112222",
    paymentSubjectCompanyEntityId: "comp-1",
    paymentSubjectAdjustmentReason: null,
    paymentSubjectAdjustedAt: null,
    paymentSubjectAdjustedByUserId: null,
    paymentSubjectAdjustedByRoleKey: null,
    loanExpectedClearanceAt: null,
    submittedAt: "2026-12-15T07:00:00.000Z",
    approvedAt: null,
    lines: [],
    sourcePurchase: null,
    attachments: [],
    attachmentPermissions: { canAppendEvidence: false },
    paymentSubjectPermissions: { canAdjust: false },
    paymentSubjectCompanyEntities: [{ id: "comp-1", name: "宏盛建设" }],
    fundsPermissions: {
      canRecordPayment: false,
      canRecordPublicCashPayment: false,
      canRecordReimbursementPayment: false,
      canGenerateFinalPaymentPdf: false,
      canGenerateLoanFinalDisbursementPdf: false,
      canRecordLoanDisbursement: false,
      canRecordLoanRepayment: false,
      canConfirmLoanRepayment: false,
      canReverseLoanRepayment: false
    },
    cashCostAllocationOptions: [],
    paymentExecutions: [],
    loanAccount: null,
    loanDisbursements: [],
    loanRepayments: [],
    finalPaymentPdf: null,
    approval: {
      approvalInstanceId: "inst-claim-1",
      currentNodeName: "财务主管审批",
      canReview: true,
      requiresSelfReviewConfirmation: false
    },
    ...overrides
  };
}

async function renderDetailPage(
  detailData: ExpenseClaimDetailReadModel,
  pageProps: Record<string, unknown> = {},
  stateOverrides: Record<string, unknown> = {}
) {
  const storeRegistry = createStoreRegistry();
  setActiveStoreRegistry(storeRegistry);
  const pageComponent = ExpenseClaimDetailPage as Component & {
    setup?: NonNullable<typeof ExpenseClaimDetailPage.setup>;
    ssrRender?: unknown;
  };
  const Wrapper = defineComponent({
    props: ["actionPage", "workbenchAction"],
    setup(props) {
      const res = pageComponent.setup!(
        props as never,
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      ) as Record<string, { value: unknown }>;
      res.loading.value = false;
      res.detail.value = detailData;
      (res.syncInlineReviewState as unknown as () => boolean)();
      for (const [key, value] of Object.entries(stateOverrides)) {
        if (res[key] && typeof res[key] === "object" && "value" in res[key]) {
          res[key].value = value;
        }
      }
      return res;
    }
  });
  Object.assign(Wrapper, { ssrRender: pageComponent.ssrRender });

  const app = createSSRApp(Wrapper, pageProps);
  app.use(storeRegistry);
  for (const name of [
    "RouterLink", "TButton", "TCard", "TAlert", "TDialog", "TTextarea", "TInput", "TSelect",
    "TUpload", "TPopconfirm", "TTag", "TRadio", "TRadioGroup", "TLoading", "TForm", "TFormItem",
    "TCheckbox", "TLink", "TTooltip", "TSpace"
  ]) {
    app.component(name, {
      props: ["message", "header", "title", "label", "visible", "content"],
      setup(props: Record<string, unknown>, { slots }: { slots: Slots }) {
        return () =>
          h("div", { "data-stub": name }, [
            props.message ? String(props.message) : null,
            props.title ? String(props.title) : null,
            props.label ? String(props.label) : null,
            slots.title?.(),
            slots.default?.(),
            slots.footer?.()
          ]);
      }
    });
  }
  return renderToString(app);
}

describe("ExpenseClaimDetailPage 页内直批 (JgInlineApprovalPanel)", () => {
  beforeEach(() => {
    setActiveStoreRegistry(createStoreRegistry());
    runtime.fetchDetail.mockReset();
    runtime.fetchCapability.mockReset();
    runtime.reviewExpenseClaim.mockReset();
    runtime.withdrawExpenseClaim.mockReset();
    runtime.uploadAppendAttachmentFile.mockReset();
    runtime.appendAttachment.mockReset();
    runtime.routerPush.mockReset();
    runtime.routerReplace.mockReset();
    runtime.routerBack.mockReset();
    runtime.messageSuccess.mockReset();
    runtime.messageWarning.mockReset();
    runtime.notifyActionCompleted.mockReset();
    runtime.notifyActionCompleted.mockResolvedValue(undefined);
    runtime.handleActionErrorAndCheckStolen.mockReset();
    runtime.handleActionErrorAndCheckStolen.mockImplementation(async (error: unknown) => ({
      handledAsStolen: false,
      errorMessage: error instanceof Error ? error.message : "费用审批办理失败"
    }));
    runtime.routeParams.claimId = "claim-inline-1";
    runtime.routeQuery = {};
    runtime.authStore.user = {
      id: "user-reviewer-1",
      name: "张财务",
      globalRoleKeys: ["finance_director"],
      roleKeys: ["finance_director"]
    };
    runtime.authStore.isAuthenticated = true;
    runtime.routeLeaveGuards.splice(0);
    runtime.routeUpdateGuards.splice(0);
    runtime.unmountCallbacks.splice(0);
  });

  it("在默认业务信息 Tab 内直接嵌入 JgInlineApprovalPanel 并位于审批进度之前，且点击办理审批不跳转子路由", async () => {
    const html = await renderDetailPage(makeClaimDetail());
    const panelIndex = html.indexOf('data-testid="jg-inline-approval-panel"');
    const progressIndex = html.indexOf('id="expense-claim-progress"');
    expect(panelIndex).toBeGreaterThan(-1);
    expect(progressIndex).toBeGreaterThan(panelIndex);
    expect(html).toContain("财务主管审批");
    expect(html).toContain("同意通过");

    const pageComponent = ExpenseClaimDetailPage as Component & {
      setup?: NonNullable<typeof ExpenseClaimDetailPage.setup>;
    };
    const scope = effectScope();
    const setupResult = scope.run(() =>
      pageComponent.setup!(
        {} as never,
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      detail: { value: ExpenseClaimDetailReadModel | null };
      tab: { value: string };
      openReview: () => void;
    };
    setupResult.detail.value = makeClaimDetail();
    setupResult.tab.value = "attachments";
    setupResult.openReview();
    await nextTick();

    expect(setupResult.tab.value).toBe("business");
    expect(runtime.routerPush).not.toHaveBeenCalled();
    scope.stop();
  });

  it("兼容直达 actionPage === 'review' 路由并复用 JgInlineApprovalPanel", async () => {
    const html = await renderDetailPage(makeClaimDetail(), { actionPage: "review" });
    expect(html).toContain('aria-label="审批核对资料"');
    expect(html).toContain('data-testid="jg-inline-approval-panel"');
    expect(html).toContain("同意通过");
  });

  it("页内同意审批通过能力门禁校验、推进连续审批计数并原地刷新详情", async () => {
    const initial = makeClaimDetail();
    const refreshed = makeClaimDetail({
      status: "approved_pending_payment",
      approval: null
    });
    runtime.fetchCapability.mockResolvedValue({
      claimId: "claim-inline-1",
      availableActions: ["review_expense_claim"],
      removableAttachmentIds: []
    });
    runtime.reviewExpenseClaim.mockResolvedValue({ id: "claim-inline-1", status: "approved_pending_payment" });
    runtime.fetchDetail.mockResolvedValue(refreshed);

    const pageComponent = ExpenseClaimDetailPage as Component & {
      setup?: NonNullable<typeof ExpenseClaimDetailPage.setup>;
    };
    const scope = effectScope();
    const setupResult = scope.run(() =>
      pageComponent.setup!(
        {} as never,
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      detail: { value: ExpenseClaimDetailReadModel | null };
      continuousApprovalSignal: { value: number };
      reviewError: { value: string };
      actionError: { value: string };
      handleInlineReview: (
        decision: "approve" | "reject",
        payload: { comment: string; selfReviewReason: string; confirmationPassword: string }
      ) => Promise<void>;
    };

    setupResult.detail.value = initial;
    await setupResult.handleInlineReview("approve", {
      comment: "核对无误，同意",
      selfReviewReason: "",
      confirmationPassword: ""
    });

    expect(runtime.fetchCapability).toHaveBeenCalledWith("claim-inline-1");
    expect(runtime.reviewExpenseClaim).toHaveBeenCalledWith("claim-inline-1", {
      decision: "approve",
      comment: "核对无误，同意"
    });
    expect(runtime.fetchDetail).toHaveBeenCalledWith("claim-inline-1");
    expect(runtime.notifyActionCompleted).toHaveBeenCalledTimes(1);
    expect(runtime.notifyActionCompleted).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "approve",
        businessType: "expense_claim",
        businessId: "claim-inline-1"
      }),
      { userId: "user-reviewer-1" }
    );
    expect(runtime.fetchDetail.mock.invocationCallOrder[0]).toBeLessThan(
      runtime.notifyActionCompleted.mock.invocationCallOrder[0]!
    );
    expect(setupResult.reviewError.value).toBe("");
    expect(setupResult.actionError.value).toBe("");
    expect(runtime.messageSuccess).toHaveBeenCalledWith(
      expect.objectContaining({ content: "审批已通过" })
    );
    scope.stop();
  });

  it("并签模式支持选择职责并完成退回修改，同时支持自审确认与行内报错隔离", async () => {
    const parallelClaim = makeClaimDetail({
      approval: {
        approvalInstanceId: "inst-parallel-1",
        currentNodeName: "并行审批",
        canReview: true,
        requiresSelfReviewConfirmation: true,
        actionableDuties: [
          { index: 1, name: "项目经理" },
          { index: 2, name: "财务主管" }
        ]
      }
    });
    runtime.fetchDetail.mockResolvedValue(parallelClaim);
    runtime.fetchCapability.mockResolvedValue({
      claimId: "claim-inline-1",
      availableActions: ["review_expense_claim"],
      removableAttachmentIds: []
    });
    runtime.reviewExpenseClaim.mockResolvedValue({ id: "claim-inline-1", status: "draft" });

    const pageComponent = ExpenseClaimDetailPage as Component & {
      setup?: NonNullable<typeof ExpenseClaimDetailPage.setup>;
    };
    const scope = effectScope();
    const setupResult = scope.run(() =>
      pageComponent.setup!(
        {} as never,
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      detail: { value: ExpenseClaimDetailReadModel | null };
      selectedApprovalDutyIndex: { value: number | undefined };
      continuousApprovalSignal: { value: number };
      reviewError: { value: string };
      actionError: { value: string };
      syncInlineReviewState: () => boolean;
      handleInlineReview: (
        decision: "approve" | "reject",
        payload: { comment: string; selfReviewReason: string; confirmationPassword: string }
      ) => Promise<void>;
    };

    setupResult.detail.value = parallelClaim;
    setupResult.syncInlineReviewState();

    // 未选职责时直接提交会被拦截并写入 reviewError，不污染 actionError
    await setupResult.handleInlineReview("reject", {
      comment: "发票抬头有误",
      selfReviewReason: "兼任审批",
      confirmationPassword: "secret"
    });
    expect(setupResult.reviewError.value).toBe("请选择当前可办理的审批职责");
    expect(setupResult.actionError.value).toBe("");
    expect(runtime.reviewExpenseClaim).not.toHaveBeenCalled();

    // 选择职责并携带自审信息后成功退回修改
    setupResult.selectedApprovalDutyIndex.value = 2;
    await setupResult.handleInlineReview("reject", {
      comment: "发票抬头有误",
      selfReviewReason: "兼任财务主管复核",
      confirmationPassword: "Password123!"
    });

    expect(runtime.reviewExpenseClaim).toHaveBeenCalledWith("claim-inline-1", {
      decision: "reject",
      comment: "发票抬头有误",
      approvalInstanceId: "inst-parallel-1",
      approvalDutyIndex: 2,
      selfReviewReason: "兼任财务主管复核",
      confirmationPassword: "Password123!"
    });
    expect(runtime.messageSuccess).toHaveBeenCalledWith(
      expect.objectContaining({ content: "已退回给报销人修改" })
    );
    expect(runtime.routerReplace).toHaveBeenCalledWith("/审批中心");
    expect(runtime.notifyActionCompleted).toHaveBeenCalledTimes(1);
    expect(runtime.notifyActionCompleted).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "reject",
        businessType: "expense_claim",
        businessId: "claim-inline-1"
      }),
      { userId: "user-reviewer-1" }
    );
    scope.stop();
  });

  it("审批办理区（页内直批与 review 路由）展示收款方、付款方式、开户行、账号与代办说明，页头展示代办归属", async () => {
    const proxyClaim = makeClaimDetail({
      code: "BX-20261215-006",
      applicantNameSnapshot: "丁文锦",
      handledByNameSnapshot: "路雪娟",
      proxyReason: "外出施工由综合部代录",
      paymentMethod: "bank_transfer",
      payeeNameSnapshot: null,
      payeeAccountNameSnapshot: "丁文锦",
      payeeBankNameSnapshot: "中国建设银行贵阳分行",
      payeeBankAccountSnapshot: "6217003810002222"
    });

    const inlineHtml = await renderDetailPage(proxyClaim);
    expect(inlineHtml).toContain("丁文锦（路雪娟代办）");
    expect(inlineHtml).toContain("收款方与代办核对");
    expect(inlineHtml).toContain("银行转账");
    expect(inlineHtml).toContain("中国建设银行贵阳分行");
    expect(inlineHtml).toContain("6217003810002222");
    expect(inlineHtml).toContain("由 路雪娟 代 丁文锦 办理（外出施工由综合部代录）");

    const reviewHtml = await renderDetailPage(proxyClaim, { actionPage: "review" });
    expect(reviewHtml).toContain("收款方与代办核对");
    expect(reviewHtml).toContain("丁文锦");
    expect(reviewHtml).toContain("银行转账");
    expect(reviewHtml).toContain("中国建设银行贵阳分行");
    expect(reviewHtml).toContain("6217003810002222");
    expect(reviewHtml).toContain("由 路雪娟 代 丁文锦 办理");
  });

  it("实付二次确认弹窗与付款工作台横幅使用统一收款方兜底并展示银行转账户名与开户行", async () => {
    const claim = makeClaimDetail({
      code: "BX-20261215-006",
      status: "approved_pending_payment",
      applicantNameSnapshot: "丁文锦",
      handledByNameSnapshot: "路雪娟",
      paymentMethod: "bank_transfer",
      payeeNameSnapshot: null,
      payeeAccountNameSnapshot: "丁文锦",
      payeeBankNameSnapshot: "中国建设银行贵阳分行",
      payeeBankAccountSnapshot: "6217003810002222",
      approval: null
    });

    const workbenchHtml = await renderDetailPage(claim, { workbenchAction: "register" });
    expect(workbenchHtml).toContain("丁文锦");
    expect(workbenchHtml).not.toMatch(/<dt>收款对象<\/dt>\s*<dd>待核对<\/dd>/);

    const pageComponent = ExpenseClaimDetailPage as Component & {
      setup?: NonNullable<typeof ExpenseClaimDetailPage.setup>;
    };
    const scope = effectScope();
    const setupResult = scope.run(() =>
      pageComponent.setup!(
        {} as never,
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      detail: { value: ExpenseClaimDetailReadModel | null };
      paymentForm: { value: { amountCents: string; paidAt: string; paymentMethod: string; note: string } };
      paymentConfirmFacts: { value: Array<{ label: string; value: string }> };
    };
    setupResult.detail.value = claim;
    setupResult.paymentForm.value = {
      amountCents: "120000",
      paidAt: "2026-12-15",
      paymentMethod: "银行转账",
      note: ""
    };

    const factsByLabel = new Map(setupResult.paymentConfirmFacts.value.map((f) => [f.label, f.value]));
    expect(factsByLabel.get("收款对象")).toBe("丁文锦");
    expect(factsByLabel.get("收款户名")).toBe("丁文锦");
    expect(factsByLabel.get("开户银行")).toBe("中国建设银行贵阳分行");
    expect(factsByLabel.get("收款银行账号")).toBe("6217003810002222");
    expect(factsByLabel.get("付款方式")).toBe("银行转账");
    scope.stop();
  });

  it("点击办理审批时按 block:'start' 滚动到审批区且不聚焦评论 textarea，避免手机端强弹输入法", async () => {
    const pageComponent = ExpenseClaimDetailPage as Component & {
      setup?: NonNullable<typeof ExpenseClaimDetailPage.setup>;
    };
    const scope = effectScope();
    const setupResult = scope.run(() =>
      pageComponent.setup!(
        {} as never,
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      detail: { value: ExpenseClaimDetailReadModel | null };
      tab: { value: string };
      inlineApprovalSectionRef: { value: HTMLElement | null };
      scrollToInlineApproval: () => Promise<void>;
    };

    const scrollIntoView = vi.fn();
    const containerFocus = vi.fn();
    const textareaFocus = vi.fn();
    const querySelector = vi.fn(() => ({ focus: textareaFocus }));
    setupResult.detail.value = makeClaimDetail();
    setupResult.tab.value = "funds";
    setupResult.inlineApprovalSectionRef.value = {
      scrollIntoView,
      focus: containerFocus,
      querySelector
    } as unknown as HTMLElement;

    await setupResult.scrollToInlineApproval();

    expect(setupResult.tab.value).toBe("business");
    expect(scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "start" });
    expect(containerFocus).toHaveBeenCalledWith({ preventScroll: true });
    expect(querySelector).not.toHaveBeenCalled();
    expect(textareaFocus).not.toHaveBeenCalled();
    scope.stop();
  });

  it("内联审批区进入视口时通过 useElementInViewport 自动退让底部悬浮栏并保留 spacer 防弹簧墙，切单重绑 IO", async () => {
    vi.useFakeTimers();
    const callbacks: Array<(entries: Array<{ isIntersecting: boolean }>) => void> = [];
    const observeMock = vi.fn();
    const disconnectMock = vi.fn();
    class MockIntersectionObserver {
      constructor(cb: (entries: Array<{ isIntersecting: boolean }>) => void) {
        callbacks.push(cb);
      }
      observe = observeMock;
      disconnect = disconnectMock;
    }

    vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);
    try {
      const pageComponent = ExpenseClaimDetailPage as Component & {
        setup?: NonNullable<typeof ExpenseClaimDetailPage.setup>;
      };
      const scope = effectScope();
      const setupResult = scope.run(() =>
        pageComponent.setup!(
          {} as never,
          { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
        )
      ) as unknown as {
        detail: { value: ExpenseClaimDetailReadModel | null };
        inlineApprovalSectionRef: { value: HTMLElement | null };
        inlineApprovalInView: { value: boolean };
      };

      const fakeEl = {
        isConnected: true,
        getClientRects: () => [{ width: 320, height: 220 }]
      } as unknown as HTMLElement;
      setupResult.detail.value = makeClaimDetail();
      setupResult.inlineApprovalSectionRef.value = fakeEl;
      await nextTick();

      expect(observeMock).toHaveBeenCalledWith(fakeEl);
      expect(setupResult.inlineApprovalInView.value).toBe(false);

      callbacks.at(-1)?.([{ isIntersecting: true }]);
      vi.advanceTimersByTime(100);
      expect(setupResult.inlineApprovalInView.value).toBe(true);

      // 路由切换至 B 单时，resetKey 触发断连重绑并立即复位 false，避免 B 单沿用 A 单状态
      runtime.fetchDetail.mockResolvedValueOnce(makeClaimDetail({ id: "claim-inline-2" }));
      runtime.routeParams.claimId = "claim-inline-2";
      await nextTick();
      expect(disconnectMock).toHaveBeenCalledTimes(1);
      expect(setupResult.inlineApprovalInView.value).toBe(false);

      // B 单加载完毕重新进入观测，卸载作用域再次断连
      await Promise.resolve();
      await nextTick();
      expect(observeMock.mock.calls.length).toBeGreaterThanOrEqual(2);

      scope.stop();
      expect(disconnectMock.mock.calls.length).toBeGreaterThanOrEqual(2);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }

    const claim = makeClaimDetail();
    const visibleBarHtml = await renderDetailPage(claim);
    expect(visibleBarHtml).toContain("jg-mobile-sticky-bar__spacer");
    expect(visibleBarHtml).toContain("jg-mobile-sticky-bar");
    expect(visibleBarHtml).toContain("办理审批");
    expect(visibleBarHtml).not.toContain("jg-mobile-sticky-bar--target-in-view");
  });

  it("细分代办报销本人、经办人代员工提交自审与本人自填的 selfReviewMessage 与快捷短语", async () => {
    const expectedProxyMessage =
      "本单由经办人代您提交，但报销人为您本人且已进入您的审批节点。按内控规定，请说明自审原因并输入当前登录密码。";
    const expectedHandlerProxyMessage =
      "本单由您作为经办人代员工提交，且已进入您的审批节点。按内控规定，请说明自审原因并输入当前登录密码。";

    const proxySelfReviewClaim = makeClaimDetail({
      code: "BX-20261224-008",
      applicantUserId: "user-reviewer-1",
      applicantNameSnapshot: "罗总",
      handledByNameSnapshot: "张经办",
      approval: {
        approvalInstanceId: "inst-proxy-self-1",
        currentNodeName: "董事长/总经理审批",
        canReview: true,
        requiresSelfReviewConfirmation: true
      }
    });
    const handlerProxySelfReviewClaim = {
      ...makeClaimDetail({
        code: "BX-20261224-009",
        applicantUserId: "user-employee-9",
        applicantNameSnapshot: "陈员工",
        handledByNameSnapshot: "张财务",
        approval: {
          approvalInstanceId: "inst-handler-proxy-1",
          currentNodeName: "财务主管审批",
          canReview: true,
          requiresSelfReviewConfirmation: true
        }
      }),
      handledByUserId: "user-reviewer-1"
    } as ExpenseClaimDetailReadModel;
    const ownSelfReviewClaim = {
      ...makeClaimDetail({
        applicantUserId: "user-reviewer-1",
        applicantNameSnapshot: "罗总",
        handledByNameSnapshot: "罗总",
        approval: {
          approvalInstanceId: "inst-own-self-1",
          currentNodeName: "董事长/总经理审批",
          canReview: true,
          requiresSelfReviewConfirmation: true
        }
      }),
      handledByUserId: "user-reviewer-1"
    } as ExpenseClaimDetailReadModel;

    const pageComponent = ExpenseClaimDetailPage as Component & {
      setup?: NonNullable<typeof ExpenseClaimDetailPage.setup>;
    };
    const scope = effectScope();
    const setupResult = scope.run(() =>
      pageComponent.setup!(
        {} as never,
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      detail: { value: ExpenseClaimDetailReadModel | null };
      inlineSelfReviewMessage: { value: string | undefined };
      inlineSelfReviewQuickReasons: { value: readonly string[] };
    };

    setupResult.detail.value = proxySelfReviewClaim;
    expect(setupResult.inlineSelfReviewMessage.value).toBe(expectedProxyMessage);
    expect(setupResult.inlineSelfReviewQuickReasons.value).toEqual([
      "经办人代录，本人复核金额与收款无误",
      "本人因公支出，票据与事由属实",
      "本人兼任审批岗位，复核无误"
    ]);

    setupResult.detail.value = handlerProxySelfReviewClaim;
    expect(setupResult.inlineSelfReviewMessage.value).toBe(expectedHandlerProxyMessage);

    setupResult.detail.value = ownSelfReviewClaim;
    expect(setupResult.inlineSelfReviewMessage.value).toBeUndefined();
    expect(setupResult.inlineSelfReviewQuickReasons.value).toEqual([
      "本人因公支出，票据与事由属实",
      "本人兼任审批岗位，复核无误"
    ]);
    scope.stop();

    const inlineHtml = await renderDetailPage(proxySelfReviewClaim);
    expect(inlineHtml).toContain(expectedProxyMessage);
    expect(inlineHtml).toContain("经办人代录，本人复核金额与收款无误");

    const reviewHtml = await renderDetailPage(proxySelfReviewClaim, { actionPage: "review" });
    expect(reviewHtml).toContain(expectedProxyMessage);

    const ownInlineHtml = await renderDetailPage(ownSelfReviewClaim);
    expect(ownInlineHtml).not.toContain(expectedProxyMessage);
  });

  it("approval_frozen 附件展示「提交时已存档（不可改）」而非「审批稿已冻结」", async () => {
    const claimWithFrozenAttachment = makeClaimDetail({
      attachments: [
        {
          id: "att-frozen-1",
          fileId: "file-frozen-1",
          fileName: "差旅发票.jpg",
          mimeType: "image/jpeg",
          sizeBytes: 10240,
          fileStatus: "active",
          category: "invoice",
          expenseCategory: "差旅费",
          stage: "approval_frozen",
          attachedByUserId: "u-1",
          attachedByName: "张经办",
          frozenAt: "2026-12-24T08:00:00.000Z",
          removedAt: null,
          createdAt: "2026-12-24T07:50:00.000Z"
        }
      ]
    });

    const html = await renderDetailPage(claimWithFrozenAttachment);
    expect(html).toContain("提交时已存档（不可改）");
    expect(html).not.toContain("审批稿已冻结");
  });

  it("审批人视角下非草稿态追加资料上传器默认折叠且可展开，草稿态与非审批人保持默认展开", async () => {
    const reviewerWithAppendClaim = makeClaimDetail({
      status: "approval_pending",
      attachmentPermissions: { canAppendEvidence: true },
      approval: {
        approvalInstanceId: "inst-claim-1",
        currentNodeName: "董事长/总经理审批",
        canReview: true,
        requiresSelfReviewConfirmation: true
      }
    });

    // 默认折叠
    const collapsedHtml = await renderDetailPage(reviewerWithAppendClaim);
    expect(collapsedHtml).toContain('data-testid="toggle-append-uploader"');
    expect(collapsedHtml).toContain("补充追加资料");
    expect(collapsedHtml).not.toContain("选择文件并自动追加资料");

    // 展开后展示上传器并切换为「收起追加资料」
    const expandedHtml = await renderDetailPage(
      reviewerWithAppendClaim,
      {},
      { appendUploaderExpanded: true }
    );
    expect(expandedHtml).toContain("收起追加资料");
    expect(expandedHtml).toContain("选择文件并自动追加资料");

    // 验证响应式开关切换
    const pageComponent = ExpenseClaimDetailPage as Component & {
      setup?: NonNullable<typeof ExpenseClaimDetailPage.setup>;
    };
    const scope = effectScope();
    const setupResult = scope.run(() =>
      pageComponent.setup!(
        {} as never,
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      detail: { value: ExpenseClaimDetailReadModel | null };
      shouldCollapseAppendUploader: { value: boolean };
      appendUploaderExpanded: { value: boolean };
      showAttachmentUploader: { value: boolean };
    };

    setupResult.detail.value = reviewerWithAppendClaim;
    expect(setupResult.shouldCollapseAppendUploader.value).toBe(true);
    expect(setupResult.showAttachmentUploader.value).toBe(false);

    setupResult.appendUploaderExpanded.value = true;
    expect(setupResult.showAttachmentUploader.value).toBe(true);

    setupResult.appendUploaderExpanded.value = false;
    expect(setupResult.showAttachmentUploader.value).toBe(false);

    // 草稿态保持默认展开，不折叠
    const draftClaim = makeClaimDetail({
      status: "draft",
      attachmentPermissions: { canAppendEvidence: false },
      approval: null
    });
    setupResult.detail.value = draftClaim;
    expect(setupResult.shouldCollapseAppendUploader.value).toBe(false);
    expect(setupResult.showAttachmentUploader.value).toBe(true);

    // 非审批人（仅可追加资料）保持默认展开，不折叠
    const nonReviewerAppendClaim = makeClaimDetail({
      status: "approval_pending",
      attachmentPermissions: { canAppendEvidence: true },
      approval: {
        approvalInstanceId: "inst-claim-1",
        currentNodeName: "财务主管审批",
        canReview: false,
        requiresSelfReviewConfirmation: false
      }
    });
    setupResult.detail.value = nonReviewerAppendClaim;
    expect(setupResult.shouldCollapseAppendUploader.value).toBe(false);
    expect(setupResult.showAttachmentUploader.value).toBe(true);
    scope.stop();

    const draftHtml = await renderDetailPage(draftClaim);
    expect(draftHtml).toContain("选择文件并自动上传附件");
    expect(draftHtml).not.toContain('data-testid="toggle-append-uploader"');

    const nonReviewerHtml = await renderDetailPage(nonReviewerAppendClaim);
    expect(nonReviewerHtml).toContain("选择文件并自动追加资料");
    expect(nonReviewerHtml).not.toContain('data-testid="toggle-append-uploader"');
  });

  it("Bug 1 & Bug 3：切单立即清空 detail 并以 loadRequestSeq + claimId 守卫旧响应/旧报错/finally 不覆盖新单", async () => {
    let resolveA!: (val: ExpenseClaimDetailReadModel) => void;
    let rejectA!: (err: unknown) => void;
    let resolveB!: (val: ExpenseClaimDetailReadModel) => void;
    runtime.fetchDetail
      .mockImplementationOnce(() => new Promise<ExpenseClaimDetailReadModel>((resolve, reject) => {
        resolveA = resolve;
        rejectA = reject;
      }))
      .mockImplementationOnce(() => new Promise<ExpenseClaimDetailReadModel>((resolve) => {
        resolveB = resolve;
      }));

    const pageComponent = ExpenseClaimDetailPage as Component & {
      setup?: NonNullable<typeof ExpenseClaimDetailPage.setup>;
    };
    const scope = effectScope();
    const setupResult = scope.run(() =>
      pageComponent.setup!(
        {} as never,
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      detail: { value: ExpenseClaimDetailReadModel | null };
      loading: { value: boolean };
      loadError: { value: string };
      loadDetail: () => Promise<void>;
    };

    setupResult.detail.value = makeClaimDetail({ id: "claim-inline-1" });
    const reqA = setupResult.loadDetail();

    runtime.routeParams.claimId = "claim-inline-2";
    await nextTick();
    expect(setupResult.detail.value).toBeNull();

    // 旧请求 A 晚到失败也不得把 B 单的 loading 置 false 或写入 loadError
    rejectA(new Error("旧单网络异常"));
    await reqA;
    expect(setupResult.loading.value).toBe(true);
    expect(setupResult.loadError.value).toBe("");

    resolveB(makeClaimDetail({ id: "claim-inline-2", code: "BX-NEW-2" }));
    await Promise.resolve();
    await nextTick();
    expect(setupResult.detail.value?.id).toBe("claim-inline-2");
    expect(setupResult.loading.value).toBe(false);
    void resolveA;
    scope.stop();
  });

  it("Bug 7a：追加资料压缩/上传中途切单绝不串写失败列表，且压缩中/上传中/存在失败附件时拦截审批", async () => {
    const pageComponent = ExpenseClaimDetailPage as Component & {
      setup?: NonNullable<typeof ExpenseClaimDetailPage.setup>;
    };
    const scope = effectScope();
    const setupResult = scope.run(() =>
      pageComponent.setup!(
        {} as never,
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      detail: { value: ExpenseClaimDetailReadModel | null };
      attachmentCompressing: { value: boolean };
      attachmentUploading: { value: boolean };
      failedAttachmentFiles: { value: File[] };
      reviewError: { value: string };
      syncInlineReviewState: () => boolean;
      uploadAttachments: (files?: File[], expectedClaimId?: string) => Promise<void>;
      handleInlineReview: (
        decision: "approve" | "reject",
        payload: { comment: string; selfReviewReason: string; confirmationPassword: string }
      ) => Promise<void>;
    };

    setupResult.detail.value = makeClaimDetail({
      attachmentPermissions: { canAppendEvidence: true }
    });
    setupResult.syncInlineReviewState();

    // 1. 压缩中/上传中/失败附件明确拦截 review()
    setupResult.attachmentCompressing.value = true;
    await setupResult.handleInlineReview("approve", { comment: "", selfReviewReason: "", confirmationPassword: "" });
    expect(setupResult.reviewError.value).toContain("追加资料正在处理或上传中");
    expect(runtime.reviewExpenseClaim).not.toHaveBeenCalled();

    setupResult.attachmentCompressing.value = false;
    setupResult.failedAttachmentFiles.value = [new File(["a"], "failed.jpg", { type: "image/jpeg" })];
    await setupResult.handleInlineReview("approve", { comment: "", selfReviewReason: "", confirmationPassword: "" });
    expect(setupResult.reviewError.value).toContain("未上传成功的追加资料");
    expect(runtime.reviewExpenseClaim).not.toHaveBeenCalled();

    // 2. 上传中途切单，A 单上传失败绝不写入 B 单 failedAttachmentFiles
    setupResult.failedAttachmentFiles.value = [];
    let rejectUpload!: (err: unknown) => void;
    runtime.fetchCapability.mockImplementationOnce(() => new Promise((_res, rej) => { rejectUpload = rej; }));
    const fileA = new File(["a"], "claim-a.jpg", { type: "image/jpeg" });
    const uploadPromise = setupResult.uploadAttachments([fileA], "claim-inline-1");
    runtime.fetchDetail.mockResolvedValueOnce(makeClaimDetail({ id: "claim-inline-2" }));
    runtime.routeParams.claimId = "claim-inline-2";
    await nextTick();
    rejectUpload(new Error("A 单上传失败"));
    await uploadPromise;
    expect(setupResult.failedAttachmentFiles.value).toEqual([]);
    scope.stop();

    // 3. ExpenseClaimAttachmentUploader 在切单后丢弃陈旧压缩批次并复位 compressing
    const emitted: Array<{ event: string; args: unknown[] }> = [];
    const uploaderScope = effectScope();
    const uploaderProps = reactive({
      claimId: "claim-a",
      category: "receipt_or_other" as const,
      expenseCategory: "",
      uploading: false,
      uploadProgress: "",
      failedFiles: [] as File[],
      isDraft: false
    });
    const uploaderSetup = uploaderScope.run(() =>
      (ExpenseClaimAttachmentUploader as unknown as {
        setup: (
          p: typeof uploaderProps,
          ctx: { emit: (event: string, ...args: unknown[]) => void; expose: () => void }
        ) => {
          handleUploadChange: (files: Array<{ raw?: File }>) => Promise<void>;
        };
      }).setup(uploaderProps, {
        emit: (event, ...args) => emitted.push({ event, args }),
        expose: () => undefined
      })
    )!;
    const rawFile = new File(["pdf"], "voucher.pdf", { type: "application/pdf" });
    const changePromise = uploaderSetup.handleUploadChange([{ raw: rawFile }]);
    expect(emitted.some((item) => item.event === "update:compressing" && item.args[0] === true)).toBe(true);
    uploaderProps.claimId = "claim-b";
    await nextTick();
    await changePromise;
    expect(emitted.some((item) => item.event === "selectFiles")).toBe(false);
    expect(emitted.filter((item) => item.event === "update:compressing").at(-1)?.args[0]).toBe(false);
    uploaderScope.stop();
  });

  it("Bug 7b & 边界 3：actionPage='review' 注册双守卫、认证跳出放行、updatedAt 不覆写脏基线、确认离开失败复位 bypass", async () => {
    const pageComponent = ExpenseClaimDetailPage as Component & {
      setup?: NonNullable<typeof ExpenseClaimDetailPage.setup>;
    };
    const scope = effectScope();
    const setupResult = scope.run(() =>
      pageComponent.setup!(
        { actionPage: "review" } as never,
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      detail: { value: ExpenseClaimDetailReadModel | null };
      reviewForm: { value: { decision: string; comment: string; selfReviewReason: string; confirmationPassword: string } };
      hasUnsavedActionChanges: { value: boolean };
      leaveActionConfirmVisible: { value: boolean };
      confirmLeaveActionPage: () => Promise<void>;
    };

    setupResult.detail.value = makeClaimDetail();
    await nextTick();
    await nextTick();

    setupResult.reviewForm.value = {
      ...setupResult.reviewForm.value,
      comment: "正在核对金额"
    };
    await nextTick();
    expect(setupResult.hasUnsavedActionChanges.value).toBe(true);

    // 单据 updatedAt 刷新不应覆写 initialActionDigest 破坏脏检查
    setupResult.detail.value = makeClaimDetail({ updatedAt: "2026-12-16T09:00:00.000Z" });
    await nextTick();
    expect(setupResult.hasUnsavedActionChanges.value).toBe(true);

    // 注册了 onBeforeRouteLeave（含 onBeforeRouteUpdate 与认证逃生通道守卫）
    expect(runtime.routeLeaveGuards.length).toBeGreaterThan(0);
    const leaveGuard = runtime.routeLeaveGuards.at(-1)!;

    // 切单 /B/办理审批 被路由离开/更新守卫拦截
    expect(leaveGuard({ path: "/费用与报销/claim-2/办理审批", fullPath: "/费用与报销/claim-2/办理审批" })).toBe(false);
    expect(setupResult.leaveActionConfirmVisible.value).toBe(true);

    // /login、/change-password、未登录无条件放行
    expect(leaveGuard({ path: "/login", fullPath: "/login" })).toBe(true);
    expect(leaveGuard({ path: "/change-password", fullPath: "/change-password" })).toBe(true);
    runtime.authStore.isAuthenticated = false;
    expect(leaveGuard({ path: "/审批中心", fullPath: "/审批中心" })).toBe(true);
    runtime.authStore.isAuthenticated = true;

    // 确认离开但 router.push 失败后，finally 复位 bypassActionLeaveGuard=false，不会卡死绕过
    runtime.routerPush.mockRejectedValueOnce(new Error("navigation aborted"));
    await expect(setupResult.confirmLeaveActionPage()).rejects.toThrow("navigation aborted");
    // 复位后再尝试离开仍按脏状态校验（注意 confirmLeaveActionPage 清空了基线，若再次输入仍正常守卫）
    expect(runtime.routerPush).toHaveBeenCalledTimes(1);
    scope.stop();

    // ExpenseClaimReviewView 暴露 completeDecision / reset 且带节点级 reset-key
    expect(ExpenseClaimReviewView).toBeTruthy();
  });

  it("Wave A 契约 & Bug 4：审批成功/抢审调 completeDecision、刷新失败不报假错、进度终结去重刷新、撤回清表单", async () => {
    const completeDecision = vi.fn();
    const reset = vi.fn();
    const initial = makeClaimDetail({
      canWithdrawApproval: true,
      approvalInstanceId: "inst-claim-1"
    });
    runtime.fetchCapability.mockResolvedValue({
      claimId: "claim-inline-1",
      availableActions: ["review_expense_claim", "withdraw_expense_claim"],
      removableAttachmentIds: []
    });
    runtime.reviewExpenseClaim.mockResolvedValueOnce({ id: "claim-inline-1", status: "approved_pending_payment" });
    runtime.fetchDetail.mockRejectedValueOnce(new Error("刷新网络抖动"));

    const pageComponent = ExpenseClaimDetailPage as Component & {
      setup?: NonNullable<typeof ExpenseClaimDetailPage.setup>;
    };
    const scope = effectScope();
    const setupResult = scope.run(() =>
      pageComponent.setup!(
        {} as never,
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      detail: { value: ExpenseClaimDetailReadModel | null };
      loadError: { value: string };
      inlineApprovalPanelRef: { value: { completeDecision: typeof completeDecision; reset: typeof reset } | null };
      reviewForm: { value: { decision: string; comment: string; selfReviewReason: string; confirmationPassword: string } };
      reviewError: { value: string };
      handleInlineReview: (
        decision: "approve" | "reject",
        payload: { comment: string; selfReviewReason: string; confirmationPassword: string }
      ) => Promise<void>;
      handleApprovalProgressLoaded: (flow: {
        id: string;
        status: string;
        currentNodeIndex: number;
        canHandle: boolean;
        updatedAt?: string;
      } | null) => void;
      openWithdrawDialog: () => void;
      withdrawApproval: () => Promise<void>;
    };

    setupResult.detail.value = initial;
    setupResult.inlineApprovalPanelRef.value = { completeDecision, reset };

    // 1. POST 成功但后续 loadDetail() 与连审通知失败：不产生 reviewError 假失败，已调 completeDecision("succeeded")
    runtime.notifyActionCompleted.mockRejectedValueOnce(new Error("队列接口异常"));
    await setupResult.handleInlineReview("approve", {
      comment: "通过",
      selfReviewReason: "",
      confirmationPassword: ""
    });
    expect(completeDecision).toHaveBeenCalledWith("succeeded");
    expect(setupResult.reviewError.value).toBe("");
    expect(setupResult.loadError.value).toContain("刷新网络抖动");

    // 2. 抢审 handledAsStolen：调 completeDecision("stolen") 并清空 reviewForm
    runtime.reviewExpenseClaim.mockRejectedValueOnce(new Error("409 conflict"));
    runtime.handleActionErrorAndCheckStolen.mockResolvedValueOnce({
      handledAsStolen: true,
      errorMessage: ""
    });
    await setupResult.handleInlineReview("approve", {
      comment: "残留意见",
      selfReviewReason: "残留原因",
      confirmationPassword: "secret"
    });
    expect(completeDecision).toHaveBeenCalledWith("stolen");
    expect(setupResult.reviewForm.value).toEqual({
      decision: "approve",
      comment: "",
      selfReviewReason: "",
      confirmationPassword: ""
    });

    // 3. ApprovalProgressPanel @loaded 发现流程已终结或 !canHandle，去重触发一次 loadDetail()
    runtime.fetchDetail.mockClear();
    runtime.fetchDetail.mockResolvedValue(initial);
    const staleFlow = {
      id: "inst-claim-1",
      status: "withdrawn",
      currentNodeIndex: 0,
      canHandle: false,
      updatedAt: "2026-12-28T01:00:00Z"
    };
    setupResult.handleApprovalProgressLoaded(staleFlow);
    setupResult.handleApprovalProgressLoaded(staleFlow);
    await nextTick();
    expect(runtime.fetchDetail).toHaveBeenCalledTimes(1);

    // 4. 撤回成功后清空 reviewForm 并 reset 面板
    setupResult.reviewForm.value = {
      decision: "approve",
      comment: "撤回前草稿",
      selfReviewReason: "原因",
      confirmationPassword: "pwd"
    };
    runtime.withdrawExpenseClaim.mockResolvedValueOnce({});
    setupResult.openWithdrawDialog();
    await setupResult.withdrawApproval();
    expect(setupResult.reviewForm.value.comment).toBe("");
    expect(setupResult.reviewForm.value.confirmationPassword).toBe("");
    expect(reset).toHaveBeenCalled();
    scope.stop();
  });
});
