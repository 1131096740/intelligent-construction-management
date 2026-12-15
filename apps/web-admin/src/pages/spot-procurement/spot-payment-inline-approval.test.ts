import { createPinia, setActivePinia } from "pinia";
import { effectScope, nextTick, reactive } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import SpotProcurementPaymentDetailPage from "./SpotProcurementPaymentDetailPage.vue";

const paymentReviewRuntime = vi.hoisted(() => ({
  beforeUnmountCallbacks: [] as Array<() => void>,
  executeReview: vi.fn(),
  prepareReview: vi.fn(),
  fetchDetail: vi.fn(),
  routerPush: vi.fn(),
  routerReplace: vi.fn(),
  route: { params: { paymentId: "payment-a" }, query: {} as Record<string, string> }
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

paymentReviewRuntime.route = reactive(paymentReviewRuntime.route);

type MutableValue<T> = { value: T };
type InlinePayload = {
  comment: string;
  selfReviewReason: string;
  confirmationPassword: string;
};
type ReviewContext = {
  ownerScope: string;
  routeGeneration: number;
  detailEpoch: number;
  dialogGeneration: number;
  operationId: number;
  paymentId: string;
  paymentForm: "real_payment" | "legacy";
  decision: "approve" | "return_to_applicant";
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
  decision: "approve" | "return_to_applicant";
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
  fail: (context: ReviewContext, error: unknown) => void | Promise<void>;
  finish: (context: ReviewContext) => void;
};

type PaymentDetailBindings = {
  actionBusy: MutableValue<boolean>;
  actionMessage: MutableValue<string>;
  approvalError: MutableValue<string>;
  continuousApprovalSignal: MutableValue<number>;
  inlineApprovalComment: MutableValue<string>;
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
  setActivePinia(createPinia());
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
      expect(bindings.continuousApprovalSignal.value).toBe(1);
      expect(bindings.actionMessage.value).toBe("付款审批已通过。");
      expect(bindings.approvalError.value).toBe("");
    } finally {
      scope.stop();
    }
  });

  it("requires comment on A5 real_payment return and redirects to new draft business tab", async () => {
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
      expect(bindings.continuousApprovalSignal.value).toBe(1);
      expect(paymentReviewRuntime.routerReplace).toHaveBeenCalledWith(
        "/零星材料付款/payment-draft-new?tab=business"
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
      expect(bindings.continuousApprovalSignal.value).toBe(0);
    } finally {
      scope.stop();
    }
  });
});
