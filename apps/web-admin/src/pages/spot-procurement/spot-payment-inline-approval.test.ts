import { readFileSync } from "node:fs";
import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { effectScope, nextTick, reactive } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import SpotProcurementPaymentDetailPage from "./SpotProcurementPaymentDetailPage.vue";

const paymentReviewRuntime = vi.hoisted(() => ({
  beforeUnmountCallbacks: [] as Array<() => void>,
  executeReview: vi.fn(),
  prepareReview: vi.fn(),
  fetchDetail: vi.fn(),
  notifyActionCompleted: vi.fn().mockResolvedValue(undefined),
  handleActionErrorAndCheckStolen: vi.fn().mockResolvedValue({
    handledAsStolen: false,
    errorMessage: "付款审批提交失败"
  }),
  routerPush: vi.fn(),
  routerReplace: vi.fn(),
  route: {
    params: { paymentId: "payment-a" },
    query: {} as Record<string, string>,
    fullPath: "/零星材料付款/payment-a"
  }
}));

vi.mock("vue", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue")>();
  return {
    ...original,
    onBeforeUnmount: (callback: () => void) => {
      paymentReviewRuntime.beforeUnmountCallbacks.push(callback);
    },
    useSSRContext: () => ({ modules: new Set<string>() })
  };
});

vi.mock("vue-router", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue-router")>();
  return {
    ...original,
    useRoute: () => paymentReviewRuntime.route,
    useRouter: () => ({
      push: paymentReviewRuntime.routerPush,
      replace: paymentReviewRuntime.routerReplace
    })
  };
});

vi.mock("../../api/spot-procurement.api", async (importOriginal) => {
  const original = await importOriginal<
    typeof import("../../api/spot-procurement.api")
  >();
  return {
    ...original,
    executeSpotProcurementPaymentReviewAction: paymentReviewRuntime.executeReview,
    prepareSpotProcurementPaymentReviewAction: paymentReviewRuntime.prepareReview,
    fetchSpotProcurementPaymentDetail: paymentReviewRuntime.fetchDetail
  };
});

vi.mock("../../stores/continuous-approval.store", () => ({
  useContinuousApprovalStore: () => ({
    notifyActionCompleted: paymentReviewRuntime.notifyActionCompleted,
    handleActionErrorAndCheckStolen: paymentReviewRuntime.handleActionErrorAndCheckStolen
  })
}));

paymentReviewRuntime.route = reactive(paymentReviewRuntime.route);

type MutableValue<T> = { value: T };
type InlinePayload = {
  comment: string;
  selfReviewReason: string;
  confirmationPassword: string;
  returnTarget?: "applicant" | "previous";
};
type ReviewContext = {
  ownerScope: string;
  routeGeneration: number;
  detailEpoch: number;
  dialogGeneration: number;
  operationId: number;
  paymentId: string;
  paymentForm: "real_payment" | "legacy";
  decision: "approve" | "return_to_applicant" | "return_to_previous";
  comment?: string;
  requiresSelfReviewConfirmation: boolean;
  requiresLegacySupplierBalanceAdjustment: boolean;
  adjustedSupplierBalanceAmountCents?: string;
  selfReviewReason?: string;
  confirmationPassword?: string;
};
type PrepareInput = ReviewContext & {
  isCurrent: (context: ReviewContext) => boolean;
};
type ExecuteInput = {
  decision: "approve" | "return_to_applicant" | "return_to_previous";
  capture: () => ReviewContext | null;
  preflight: (context: ReviewContext) => Promise<{
    status: "ready" | "stale";
    context: ReviewContext;
  }>;
  current: (
    context: ReviewContext,
    prepared: { status: "ready" | "stale"; context: ReviewContext }
  ) => boolean;
  complete: (
    context: ReviewContext,
    response: { newDraftPaymentId?: string }
  ) => void | Promise<void>;
  stale?: (
    context: ReviewContext,
    prepared: { status: "ready" | "stale"; context: ReviewContext }
  ) => void | Promise<void>;
  fail: (context: ReviewContext, error: unknown) => void | Promise<void>;
  finish: (context: ReviewContext) => void;
};

type PaymentDetailBindings = {
  actionBusy: MutableValue<boolean>;
  actionMessage: MutableValue<string>;
  approvalError: MutableValue<string>;
  continuousApprovalSignal: MutableValue<number>;
  latestApprovalFlow: MutableValue<{ canReturnToPrevious?: boolean } | null>;
  progressReloadNonce: MutableValue<number>;
  inlineApprovalComment: MutableValue<string>;
  inlineSelfReviewReason: MutableValue<string>;
  inlineConfirmationPassword: MutableValue<string>;
  inlineApprovalSectionRef: MutableValue<HTMLElement | null>;
  inlineApprovalPanelRef: MutableValue<{
    completeDecision?: (outcome?: "succeeded" | "stolen") => void;
    reset?: () => void;
  } | null>;
  scrollToInlineApproval: () => Promise<void>;
  handleApprovalProgressLoaded: (flow: {
    id: string;
    status: string;
    currentNodeIndex: number;
    canHandle: boolean;
    updatedAt?: string;
  } | null) => void;
  legacyAdjustedSupplierBalanceAmountYuan: MutableValue<string>;
  detail: MutableValue<unknown>;
  spotProcurementPaymentCapability: MutableValue<unknown>;
  confirmA5PaymentApprove: (payload: InlinePayload) => Promise<unknown>;
  confirmA5PaymentReturn: (payload: InlinePayload) => Promise<unknown>;
  confirmLegacyPaymentApprove: (payload: InlinePayload) => Promise<unknown>;
  confirmLegacyPaymentReturn: (payload: InlinePayload) => Promise<unknown>;
  loadDetail: () => Promise<void>;
};

function makePaymentDetail(overrides: {
  paymentId?: string;
  form?: "real_payment" | "legacy";
  actionEnabled?: boolean;
  requiresSelfReviewConfirmation?: boolean;
  currentRoleKeys?: string[];
  supplierBalanceAmountCents?: string;
} = {}) {
  const id = overrides.paymentId ?? "payment-a";
  return {
    payment: {
      id,
      code: "LXFK-001",
      form: overrides.form ?? "real_payment",
      status: "approval_pending",
      statusLabel: "审批中",
      approvalAmountCents: "250000",
      actualPaidAmountCents: "0",
      refundAmountCents: "0",
      netPaidAmountCents: "0",
      remainingAmountCents: "250000",
      paymentFactConsistent: true,
      supplierBalanceAmountCents: overrides.supplierBalanceAmountCents ?? "12000",
      handler: { id: "u1", name: "经办人甲" },
      project: { id: "p1", code: "XM-01", name: "示范项目" },
      procurement: { id: "proc-1", code: "LXCG-001" },
      payee: { name: "昆明建材商行", primaryChannel: null },
      updatedAt: "2026-12-01T00:00:00.000Z"
    },
    approval: {
      status: "approval_pending",
      statusLabel: "审批中",
      currentNodeName: "财务主管审批",
      currentRoleKeys: overrides.currentRoleKeys ?? ["finance_director"]
    },
    availableActions: [
      {
        key: "review_approval",
        label: "办理审批",
        kind: "primary",
        enabled: overrides.actionEnabled ?? true,
        requiresSelfReviewConfirmation: overrides.requiresSelfReviewConfirmation ?? false,
        disabledReason: null
      }
    ],
    evidenceFiles: [],
    executions: [],
    approvalTimeline: [],
    currentTask: {
      key: "review_payment",
      label: "处理付款审批",
      hint: "请审核",
      scope: "personal",
      priority: 300,
      enabled: true,
      disabledReason: null
    }
  };
}

function stripIsCurrent(input: PrepareInput): ReviewContext {
  const rest = { ...input } as Partial<PrepareInput>;
  delete rest.isCurrent;
  return Object.freeze(rest as ReviewContext);
}

function setupPaymentPage(overrides: Parameters<typeof makePaymentDetail>[0] = {}) {
  setActiveStoreRegistry(createStoreRegistry());
  const detail = makePaymentDetail(overrides);
  paymentReviewRuntime.fetchDetail.mockResolvedValue(detail);
  const scope = effectScope();
  const bindings = scope.run(() =>
    (
      SpotProcurementPaymentDetailPage as unknown as {
        setup: (
          props: Record<string, never>,
          context: { expose: () => void }
        ) => PaymentDetailBindings;
      }
    ).setup({}, { expose: () => undefined })
  );
  if (!bindings) throw new Error("SpotProcurementPaymentDetailPage setup failed");
  return { bindings, scope, detail };
}

describe("SpotProcurementPaymentDetailPage inline approval", () => {
  beforeEach(() => {
    paymentReviewRuntime.route.params.paymentId = "payment-a";
    paymentReviewRuntime.route.query = {};
    paymentReviewRuntime.beforeUnmountCallbacks.splice(0);
    paymentReviewRuntime.executeReview.mockReset();
    paymentReviewRuntime.prepareReview.mockReset();
    paymentReviewRuntime.fetchDetail.mockReset();
    paymentReviewRuntime.routerPush.mockReset();
    paymentReviewRuntime.routerReplace.mockReset();
    paymentReviewRuntime.notifyActionCompleted.mockReset();
    paymentReviewRuntime.notifyActionCompleted.mockResolvedValue(undefined);
    paymentReviewRuntime.handleActionErrorAndCheckStolen.mockReset();
    paymentReviewRuntime.handleActionErrorAndCheckStolen.mockResolvedValue({
      handledAsStolen: false,
      errorMessage: "付款审批提交失败"
    });

    paymentReviewRuntime.prepareReview.mockImplementation(
      (input: PrepareInput) => {
        const ctx = stripIsCurrent(input);
        return Promise.resolve({
          status: input.isCurrent(ctx) ? "ready" : "stale",
          context: ctx
        });
      }
    );

    paymentReviewRuntime.executeReview.mockImplementation(
      async (input: ExecuteInput) => {
        const context = input.capture();
        if (!context) return { status: "not_started" };
        try {
          const prepared = await input.preflight(context);
          if (!input.current(context, prepared)) {
            await input.stale?.(context, prepared);
            return { status: "stale", context };
          }
          const response =
            input.decision === "return_to_applicant"
              ? { newDraftPaymentId: "payment-draft-new" }
              : {};
          await input.complete(context, response);
          return { status: "completed", context, response };
        } catch (error) {
          await input.fail(context, error);
          return { status: "failed", context };
        } finally {
          input.finish(context);
        }
      }
    );
  });

  it("approves A5 real_payment inline without modal and increments continuousApprovalSignal", async () => {
    const { bindings, scope } = setupPaymentPage({ form: "real_payment" });
    try {
      await bindings.loadDetail();
      await bindings.confirmA5PaymentApprove({
        comment: "金额与凭证一致",
        selfReviewReason: "",
        confirmationPassword: ""
      });

      expect(paymentReviewRuntime.prepareReview).toHaveBeenCalledTimes(1);
      expect(paymentReviewRuntime.prepareReview.mock.calls[0]?.[0]).toEqual(
        expect.objectContaining({
          paymentId: "payment-a",
          paymentForm: "real_payment",
          decision: "approve",
          comment: "金额与凭证一致",
          requiresSelfReviewConfirmation: false,
          requiresLegacySupplierBalanceAdjustment: false
        })
      );
      expect(paymentReviewRuntime.notifyActionCompleted).toHaveBeenCalledTimes(1);
      expect(paymentReviewRuntime.notifyActionCompleted).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "approve",
          businessType: "spot_procurement_payment",
          businessId: "payment-a"
        }),
        expect.any(Object)
      );
      expect(
        paymentReviewRuntime.fetchDetail.mock.invocationCallOrder.at(-1)!
      ).toBeLessThan(
        paymentReviewRuntime.notifyActionCompleted.mock.invocationCallOrder[0]!
      );
      expect(bindings.actionMessage.value).toBe("付款审批已通过。");
      expect(bindings.approvalError.value).toBe("");
    } finally {
      scope.stop();
    }
  });

  it("requires comment on A5 real_payment return and redirects to new draft business tab while preserving approvalQueue query", async () => {
    paymentReviewRuntime.route.query = { approvalQueue: "1", tab: "archives" };
    const { bindings, scope } = setupPaymentPage({ form: "real_payment" });
    try {
      await bindings.loadDetail();

      await bindings.confirmA5PaymentReturn({
        comment: "   ",
        selfReviewReason: "",
        confirmationPassword: ""
      });
      expect(paymentReviewRuntime.prepareReview).not.toHaveBeenCalled();
      expect(bindings.approvalError.value).toBe("请填写退回原因");

      await bindings.confirmA5PaymentReturn({
        comment: "请补充收款账户开户行",
        selfReviewReason: "",
        confirmationPassword: ""
      });
      expect(paymentReviewRuntime.prepareReview).toHaveBeenCalledTimes(1);
      expect(paymentReviewRuntime.routerReplace).toHaveBeenCalledWith({
        path: "/零星材料付款/payment-draft-new",
        query: { approvalQueue: "1", tab: "business" }
      });
      expect(paymentReviewRuntime.notifyActionCompleted).toHaveBeenCalledTimes(1);
      expect(paymentReviewRuntime.notifyActionCompleted).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "return_to_applicant",
          businessType: "spot_procurement_payment",
          businessId: "payment-a"
        }),
        expect.any(Object)
      );
      expect(
        paymentReviewRuntime.routerReplace.mock.invocationCallOrder[0]!
      ).toBeLessThan(
        paymentReviewRuntime.notifyActionCompleted.mock.invocationCallOrder[0]!
      );
    } finally {
      scope.stop();
    }
  });

  it("supports legacy finance_director return with supplier balance adjustment while omitting it on legacy approve", async () => {
    const { bindings, scope } = setupPaymentPage({
      form: "legacy",
      currentRoleKeys: ["finance_director"],
      supplierBalanceAmountCents: "12000"
    });
    try {
      await bindings.loadDetail();
      expect(bindings.legacyAdjustedSupplierBalanceAmountYuan.value).toBe("120.00");

      // Approve should not require or send supplier balance adjustment even if edited to invalid text
      bindings.legacyAdjustedSupplierBalanceAmountYuan.value = "invalid";
      await bindings.confirmLegacyPaymentApprove({
        comment: "核对通过",
        selfReviewReason: "",
        confirmationPassword: ""
      });
      expect(paymentReviewRuntime.prepareReview).toHaveBeenCalledTimes(1);
      expect(paymentReviewRuntime.prepareReview.mock.calls[0]?.[0]).toEqual(
        expect.objectContaining({
          paymentForm: "legacy",
          decision: "approve",
          requiresLegacySupplierBalanceAdjustment: false
        })
      );
      expect(
        paymentReviewRuntime.prepareReview.mock.calls[0]?.[0]
          .adjustedSupplierBalanceAmountCents
      ).toBeUndefined();

      // Return on legacy finance_director requires valid supplier balance amount
      paymentReviewRuntime.prepareReview.mockClear();
      bindings.legacyAdjustedSupplierBalanceAmountYuan.value = "abc";
      await bindings.confirmLegacyPaymentReturn({
        comment: "抵扣金额有误",
        selfReviewReason: "",
        confirmationPassword: ""
      });
      expect(paymentReviewRuntime.prepareReview).not.toHaveBeenCalled();
      expect(bindings.approvalError.value).not.toBe("");

      bindings.legacyAdjustedSupplierBalanceAmountYuan.value = "88.50";
      await bindings.confirmLegacyPaymentReturn({
        comment: "抵扣金额调整为 88.50",
        selfReviewReason: "",
        confirmationPassword: ""
      });
      expect(paymentReviewRuntime.prepareReview).toHaveBeenCalledTimes(1);
      expect(paymentReviewRuntime.prepareReview.mock.calls[0]?.[0]).toEqual(
        expect.objectContaining({
          paymentForm: "legacy",
          decision: "return_to_applicant",
          requiresLegacySupplierBalanceAdjustment: true,
          adjustedSupplierBalanceAmountCents: "8850"
        })
      );
    } finally {
      scope.stop();
    }
  });

  it("enforces inline self-review reason and password when required", async () => {
    const { bindings, scope } = setupPaymentPage({
      form: "real_payment",
      requiresSelfReviewConfirmation: true
    });
    try {
      await bindings.loadDetail();

      await bindings.confirmA5PaymentApprove({
        comment: "",
        selfReviewReason: "",
        confirmationPassword: ""
      });
      expect(paymentReviewRuntime.prepareReview).not.toHaveBeenCalled();
      expect(bindings.approvalError.value).toContain("自审原因");

      await bindings.confirmA5PaymentApprove({
        comment: "确认通过",
        selfReviewReason: "本人兼任该节点",
        confirmationPassword: "my-password"
      });
      expect(paymentReviewRuntime.prepareReview).toHaveBeenCalledTimes(1);
      expect(paymentReviewRuntime.prepareReview.mock.calls[0]?.[0]).toEqual(
        expect.objectContaining({
          requiresSelfReviewConfirmation: true,
          selfReviewReason: "本人兼任该节点",
          confirmationPassword: "my-password"
        })
      );
    } finally {
      scope.stop();
    }
  });

  it("invalidates in-flight inline payment review when route changes", async () => {
    let resolvePrepare!: (value: { status: "ready" | "stale"; context: ReviewContext }) => void;
    paymentReviewRuntime.prepareReview.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePrepare = resolve;
        })
    );
    const { bindings, scope } = setupPaymentPage({ form: "real_payment" });
    try {
      await bindings.loadDetail();
      const pending = bindings.confirmA5PaymentApprove({
        comment: "",
        selfReviewReason: "",
        confirmationPassword: ""
      });
      const input = paymentReviewRuntime.prepareReview.mock
        .calls[0]?.[0] as PrepareInput;
      const ctx = stripIsCurrent(input);

      paymentReviewRuntime.route.params.paymentId = "payment-b";
      await nextTick();
      expect(input.isCurrent(ctx)).toBe(false);

      resolvePrepare({ status: "ready", context: ctx });
      await pending;
      expect(paymentReviewRuntime.notifyActionCompleted).not.toHaveBeenCalled();
      expect(bindings.approvalError.value).toBe("");
    } finally {
      scope.stop();
    }
  });

  it("Bug 1/4 & Wave A：同单 preflight stale 回显错误、审批成功/抢审调 completeDecision、刷新失败不报假错且进度终结去重刷新", async () => {
    const completeDecision = vi.fn();
    const reset = vi.fn();
    const { bindings, scope } = setupPaymentPage({ form: "real_payment" });
    bindings.inlineApprovalPanelRef.value = { completeDecision, reset };
    try {
      await bindings.loadDetail();

      // 1. 同单 preflight stale 回显明确中文错误（防静默关窗）
      paymentReviewRuntime.prepareReview.mockImplementationOnce((input: PrepareInput) =>
        Promise.resolve({ status: "stale", context: stripIsCurrent(input) })
      );
      await bindings.confirmA5PaymentApprove({
        comment: "",
        selfReviewReason: "",
        confirmationPassword: ""
      });
      expect(bindings.approvalError.value).toBe("审批状态已变化，请刷新页面核对后重试");
      expect(completeDecision).not.toHaveBeenCalled();

      // 2. 审批成功但后续 loadDetail 失败：调 completeDecision("succeeded") 且 approvalError 不报假错
      paymentReviewRuntime.fetchDetail.mockRejectedValueOnce(new Error("刷新超时"));
      await bindings.confirmA5PaymentApprove({
        comment: "核对无误",
        selfReviewReason: "",
        confirmationPassword: ""
      });
      expect(completeDecision).toHaveBeenCalledWith("succeeded");
      expect(bindings.approvalError.value).toBe("");

      // 3. 抢审 handledAsStolen：调 completeDecision("stolen") 并清空表单密码
      paymentReviewRuntime.fetchDetail.mockResolvedValueOnce(makePaymentDetail({ form: "real_payment" }));
      await bindings.loadDetail();
      bindings.inlineApprovalComment.value = "残留";
      bindings.inlineSelfReviewReason.value = "残留原因";
      bindings.inlineConfirmationPassword.value = "secret";
      paymentReviewRuntime.executeReview.mockImplementationOnce(async (input: ExecuteInput) => {
        const ctx = input.capture();
        if (!ctx) return { status: "not_started" };
        try {
          await input.fail(ctx, new Error("409 conflict"));
          return { status: "failed", context: ctx };
        } finally {
          input.finish(ctx);
        }
      });
      paymentReviewRuntime.handleActionErrorAndCheckStolen.mockResolvedValueOnce({
        handledAsStolen: true,
        errorMessage: ""
      });
      await bindings.confirmA5PaymentApprove({
        comment: "残留",
        selfReviewReason: "残留原因",
        confirmationPassword: "secret"
      });
      expect(completeDecision).toHaveBeenCalledWith("stolen");
      expect(bindings.inlineApprovalComment.value).toBe("");
      expect(bindings.inlineSelfReviewReason.value).toBe("");
      expect(bindings.inlineConfirmationPassword.value).toBe("");

      // 4. scrollToInlineApproval 使用 block: 'start'
      const scrollIntoView = vi.fn();
      const focus = vi.fn();
      bindings.inlineApprovalSectionRef.value = { scrollIntoView, focus } as unknown as HTMLElement;
      await bindings.scrollToInlineApproval();
      expect(scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "start" });
      expect(focus).toHaveBeenCalledWith({ preventScroll: true });

      // 5. ApprovalProgressPanel @loaded 发现流程终结/不可办理时去重刷新一次
      paymentReviewRuntime.fetchDetail.mockClear();
      paymentReviewRuntime.fetchDetail.mockResolvedValue(makePaymentDetail({ form: "real_payment" }));
      const endedFlow = { id: "flow-1", status: "withdrawn", currentNodeIndex: 0, canHandle: false };
      bindings.handleApprovalProgressLoaded(endedFlow);
      bindings.handleApprovalProgressLoaded(endedFlow);
      await nextTick();
      expect(paymentReviewRuntime.fetchDetail).toHaveBeenCalledTimes(1);
    } finally {
      scope.stop();
    }
  });

  it("increments progressReloadNonce and resets latestApprovalFlow on mid-chain serial approve and return_to_previous", async () => {
    const { bindings, scope } = setupPaymentPage({ form: "real_payment" });
    try {
      await bindings.loadDetail();
      bindings.latestApprovalFlow.value = { canReturnToPrevious: true };
      const initialNonce = bindings.progressReloadNonce.value;

      await bindings.confirmA5PaymentApprove({
        comment: "核对一致",
        selfReviewReason: "",
        confirmationPassword: ""
      });
      expect(bindings.latestApprovalFlow.value).toBeNull();
      expect(bindings.progressReloadNonce.value).toBe(initialNonce + 1);

      bindings.latestApprovalFlow.value = { canReturnToPrevious: true };
      await bindings.confirmA5PaymentReturn({
        comment: "退回上一审批节点复核",
        selfReviewReason: "",
        confirmationPassword: "",
        returnTarget: "previous"
      });
      expect(bindings.latestApprovalFlow.value).toBeNull();
      expect(bindings.progressReloadNonce.value).toBe(initialNonce + 2);

      const sfc = readFileSync(new URL("./SpotProcurementPaymentDetailPage.vue", import.meta.url), "utf8");
      expect(sfc).toContain(":refresh-key=\"`${payment?.id ?? ''}:${payment?.status ?? ''}:${payment?.updatedAt ?? ''}:${detail?.executions.length ?? 0}:${progressReloadNonce}`\"");
      expect(sfc).toContain(":refresh-key=\"`${payment.id}:${payment.status}:${detail.approval.status}:${payment.updatedAt}:${progressReloadNonce}`\"");
    } finally {
      scope.stop();
    }
  });
});
