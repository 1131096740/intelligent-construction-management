import { readFileSync } from "node:fs";
import { effectScope, nextTick, reactive, type Component } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PaymentPlanDetailResponse } from "@jiangkong/shared-domain";
import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";

const runtime = vi.hoisted(() => ({
  fetchPaymentPlanDetail: vi.fn(),
  approvePaymentPlan: vi.fn(),
  rejectPaymentPlan: vi.fn(),
  withdrawPaymentPlan: vi.fn(),
  notifyActionCompleted: vi.fn().mockResolvedValue(undefined),
  handleActionErrorAndCheckStolen: vi.fn(async (error: unknown) => ({
    handledAsStolen: false,
    errorMessage: error instanceof Error ? error.message : "审批失败"
  })),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  routerPush: vi.fn(),
  routeParams: { planId: "plan-1" },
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
    useRoute: () => ({
      params: runtime.routeParams,
      fullPath: `/项目资金计划/${runtime.routeParams.planId}`
    }),
    useRouter: () => ({ push: runtime.routerPush })
  };
});

vi.mock("../../auth/auth.store", () => ({
  useAuthStore: () => ({ user: { id: "user-1", name: "张经理" }, isAuthenticated: true })
}));

vi.mock("../../stores/continuous-approval.store", () => ({
  useContinuousApprovalStore: () => ({
    notifyActionCompleted: runtime.notifyActionCompleted,
    handleActionErrorAndCheckStolen: runtime.handleActionErrorAndCheckStolen
  })
}));

vi.mock("../../api/payment-plan.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/payment-plan.api")>();
  return {
    ...original,
    fetchPaymentPlanDetail: runtime.fetchPaymentPlanDetail,
    approvePaymentPlan: runtime.approvePaymentPlan,
    rejectPaymentPlan: runtime.rejectPaymentPlan,
    withdrawPaymentPlan: runtime.withdrawPaymentPlan
  };
});

vi.mock("../../lib/feedback-toast", () => ({
  toastSuccess: runtime.toastSuccess,
  toastError: runtime.toastError,
  toastWarning: vi.fn(),
  toastInfo: vi.fn()
}));

import PaymentPlanDetailPage from "./PaymentPlanDetailPage.vue";

runtime.routeParams = reactive(runtime.routeParams);

function makePlanDetail(overrides: {
  id?: string;
  code?: string;
  canApprove?: boolean;
  canReject?: boolean;
  canDeleteOrVoid?: boolean;
  canWithdraw?: boolean;
  status?: string;
} = {}): PaymentPlanDetailResponse {
  const id = overrides.id ?? "plan-1";
  return {
    plan: {
      id,
      code: overrides.code ?? "ZJJH-2026-001",
      title: "2026年12月资金计划",
      projectId: "proj-1",
      projectName: "示范项目",
      periodType: "monthly",
      periodStartDate: "2026-12-01",
      periodEndDate: "2026-12-31",
      status: (overrides.status ?? "in_approval") as PaymentPlanDetailResponse["plan"]["status"],
      submissionCount: 1,
      ourCompanyTotalCents: "100000",
      affiliateTotalCents: "0",
      hideAffiliateSection: true,
      currentApprovalInstanceId: "inst-plan-1",
      createdByUserName: "李预算",
      remark: "",
      voidReason: null,
      voidedAt: null,
      updatedAt: "2026-12-28T00:00:00.000Z"
    },
    availableActions: {
      canEdit: false,
      canSubmit: false,
      canWithdraw: overrides.canWithdraw ?? false,
      canDeleteOrVoid: overrides.canDeleteOrVoid ?? true,
      canApprove: overrides.canApprove ?? true,
      canReject: overrides.canReject ?? true,
      canPreviewPdf: false,
      canDownloadPdf: false
    },
    requiresSelfPassword: false,
    ourCompanyItems: [],
    affiliateItems: [],
    balancePreview: null,
    accountSubtotals: [],
    rejectionBanner: null,
    approvalProgress: null
  } as unknown as PaymentPlanDetailResponse;
}

describe("PaymentPlanDetailPage 审批状态机、并发守卫与文案收口", () => {
  beforeEach(() => {
    setActiveStoreRegistry(createStoreRegistry());
    runtime.routeParams.planId = "plan-1";
    runtime.unmountCallbacks.splice(0);
    runtime.fetchPaymentPlanDetail.mockReset();
    runtime.approvePaymentPlan.mockReset();
    runtime.rejectPaymentPlan.mockReset();
    runtime.withdrawPaymentPlan.mockReset();
    runtime.notifyActionCompleted.mockReset();
    runtime.notifyActionCompleted.mockResolvedValue(undefined);
    runtime.handleActionErrorAndCheckStolen.mockReset();
    runtime.handleActionErrorAndCheckStolen.mockImplementation(async (error: unknown) => ({
      handledAsStolen: false,
      errorMessage: error instanceof Error ? error.message : "审批失败"
    }));
    runtime.toastSuccess.mockReset();
    runtime.toastError.mockReset();
    runtime.routerPush.mockReset();
  });

  it("P1 文案收口：将「同意将冻结您的手写签名」改为「同意将留存您当前的手写签名」并接入 useElementInViewport + hidden-by-target", () => {
    const src = readFileSync(new URL("./PaymentPlanDetailPage.vue", import.meta.url), "utf8");
    expect(src).toContain("同意将留存您当前的手写签名");
    expect(src).not.toContain("同意将冻结您的手写签名");
    expect(src).toContain("useElementInViewport");
    expect(src).toContain(':hidden-by-target="inlineApprovalInView"');
    expect(src).toContain('@clear-error="clearApprovalError"');
  });

  it("Bug 3：loadDetail 具备 loadRequestSeq + planId 双重并发守卫，切单与卸载时旧响应/旧报错/finally 不覆盖新单", async () => {
    let rejectA!: (error: unknown) => void;
    let resolveB!: (detail: PaymentPlanDetailResponse) => void;
    runtime.fetchPaymentPlanDetail
      .mockImplementationOnce(() => new Promise<PaymentPlanDetailResponse>((_res, rej) => {
        rejectA = rej;
      }))
      .mockImplementationOnce(() => new Promise<PaymentPlanDetailResponse>((resolve) => {
        resolveB = resolve;
      }));

    const pageComponent = PaymentPlanDetailPage as Component & {
      setup?: NonNullable<typeof PaymentPlanDetailPage.setup>;
    };
    const scope = effectScope();
    const bindings = scope.run(() =>
      pageComponent.setup!(
        {},
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      detail: { value: PaymentPlanDetailResponse | null };
      loading: { value: boolean };
      loadError: { value: string };
      loadDetail: () => Promise<void>;
    };

    const reqA = bindings.loadDetail();
    runtime.routeParams.planId = "plan-2";
    await nextTick();

    rejectA(new Error("A 单失败"));
    await reqA;
    expect(bindings.loading.value).toBe(true);
    expect(bindings.loadError.value).toBe("");

    resolveB(makePlanDetail({ id: "plan-2", code: "ZJJH-2026-002" }));
    await Promise.resolve();
    await nextTick();
    expect(bindings.detail.value?.plan.id).toBe("plan-2");
    expect(bindings.loading.value).toBe(false);
    scope.stop();
  });

  it("Bug 4/10 & Wave A：打开删除窗清 deleteDialogError、审批成功/抢审调 completeDecision、队列通知异常不报假错、进度终结去重刷新", async () => {
    const completeDecision = vi.fn();
    const reset = vi.fn();
    const initial = makePlanDetail({ id: "plan-1" });
    const approved = makePlanDetail({ id: "plan-1", status: "approved", canApprove: false, canReject: false });

    const pageComponent = PaymentPlanDetailPage as Component & {
      setup?: NonNullable<typeof PaymentPlanDetailPage.setup>;
    };
    const scope = effectScope();
    const bindings = scope.run(() =>
      pageComponent.setup!(
        {},
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      detail: { value: PaymentPlanDetailResponse | null };
      deleteDialogVisible: { value: boolean };
      deleteDialogError: { value: string };
      approvalError: { value: string };
      approvalErrorCode: { value: string | null };
      inlineApprovalPanelRef: { value: { completeDecision: typeof completeDecision; reset: typeof reset } | null };
      openDeleteDialog: () => void;
      clearApprovalError: () => void;
      handleApprove: (payload: { comment: string; selfReviewReason: string; confirmationPassword: string }) => Promise<void>;
      handleReject: (payload: { comment: string; selfReviewReason: string; confirmationPassword: string }) => Promise<void>;
      handleApprovalProgressLoaded: (flow: {
        id: string;
        status: string;
        currentNodeIndex: number;
        canHandle: boolean;
        updatedAt?: string;
      } | null) => void;
    };

    bindings.detail.value = initial;
    bindings.inlineApprovalPanelRef.value = { completeDecision, reset };

    // 1. 打开删除确认窗时先清 deleteDialogError
    bindings.deleteDialogError.value = "上次作废失败残留报错";
    bindings.openDeleteDialog();
    expect(bindings.deleteDialogVisible.value).toBe(true);
    expect(bindings.deleteDialogError.value).toBe("");

    // 2. 审批通过但连审通知抛错：已调 completeDecision("succeeded") 且 approvalError 不报假错
    runtime.fetchPaymentPlanDetail.mockResolvedValueOnce(initial);
    runtime.approvePaymentPlan.mockResolvedValueOnce(approved);
    runtime.notifyActionCompleted.mockRejectedValueOnce(new Error("队列接口抖动"));
    await bindings.handleApprove({ comment: "同意", selfReviewReason: "", confirmationPassword: "" });
    expect(completeDecision).toHaveBeenCalledWith("succeeded");
    expect(bindings.approvalError.value).toBe("");

    // 3. 抢审 handledAsStolen：调 completeDecision("stolen")
    bindings.detail.value = initial;
    runtime.fetchPaymentPlanDetail.mockResolvedValueOnce(initial);
    runtime.rejectPaymentPlan.mockRejectedValueOnce(new Error("409 conflict"));
    runtime.handleActionErrorAndCheckStolen.mockResolvedValueOnce({
      handledAsStolen: true,
      errorMessage: ""
    });
    await bindings.handleReject({ comment: "退回", selfReviewReason: "", confirmationPassword: "" });
    expect(completeDecision).toHaveBeenCalledWith("stolen");
    expect(bindings.approvalError.value).toBe("");

    // 4. 错误码回传 & clearApprovalError 清除
    const pwdErr = Object.assign(new Error("密码错误"), { code: "INVALID_CONFIRMATION_PASSWORD" });
    runtime.fetchPaymentPlanDetail.mockResolvedValueOnce(initial);
    runtime.approvePaymentPlan.mockRejectedValueOnce(pwdErr);
    await bindings.handleApprove({ comment: "", selfReviewReason: "自审", confirmationPassword: "wrong" });
    expect(bindings.approvalErrorCode.value).toBe("INVALID_CONFIRMATION_PASSWORD");
    bindings.clearApprovalError();
    expect(bindings.approvalError.value).toBe("");
    expect(bindings.approvalErrorCode.value).toBeNull();

    // 5. ApprovalProgressPanel @loaded 发现流程终结/不可办理时去重刷新一次
    runtime.fetchPaymentPlanDetail.mockClear();
    runtime.fetchPaymentPlanDetail.mockResolvedValue(approved);
    const endedFlow = { id: "inst-plan-1", status: "withdrawn", currentNodeIndex: 0, canHandle: false };
    bindings.handleApprovalProgressLoaded(endedFlow);
    bindings.handleApprovalProgressLoaded(endedFlow);
    await nextTick();
    expect(runtime.fetchPaymentPlanDetail).toHaveBeenCalledTimes(1);
    scope.stop();
  });
});
