import { readFileSync } from "node:fs";
import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { useContinuousApprovalStore } from "../../stores/continuous-approval.store";
import { effectScope, nextTick, reactive } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import PaymentDetailPage from "./PaymentDetailPage.vue";

const reviewRuntime = vi.hoisted(() => ({
  beforeUnmountCallbacks: [] as Array<() => void>,
  executeReview: vi.fn(),
  prepareReview: vi.fn(),
  fetchDetail: vi.fn(),
  fetchCapability: vi.fn(),
  postReview: vi.fn(),
  directReview: vi.fn(),
  reviseRequest: vi.fn(),
  transferApproval: vi.fn(),
  delegateApproval: vi.fn(),
  withdrawApproval: vi.fn(),
  route: { params: { paymentId: "payment-a" } }
}));

vi.mock("vue", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue")>();
  return {
    ...original,
    onBeforeUnmount: (callback: () => void) => {
      reviewRuntime.beforeUnmountCallbacks.push(callback);
    },
    onMounted: () => undefined,
    useSSRContext: () => ({ modules: new Set<string>() })
  };
});

vi.mock("vue-router", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue-router")>();
  return {
    ...original,
    useRoute: () => reviewRuntime.route,
    useRouter: () => ({ push: vi.fn() })
  };
});

vi.mock("../../api/core-flow-read.api", async (importOriginal) => {
  const original = await importOriginal<
    typeof import("../../api/core-flow-read.api")
  >();
  return {
    ...original,
    executePaymentApprovalReviewAction: reviewRuntime.executeReview,
    preparePaymentApprovalReviewAction: reviewRuntime.prepareReview,
    fetchPaymentDetail: reviewRuntime.fetchDetail,
    fetchPaymentActionCapability: reviewRuntime.fetchCapability,
    reviseAndSubmitPaymentRequest: reviewRuntime.reviseRequest,
    reviewPaymentApproval: reviewRuntime.directReview,
    transferPaymentApproval: reviewRuntime.transferApproval,
    delegatePaymentApproval: reviewRuntime.delegateApproval,
    withdrawPaymentApproval: reviewRuntime.withdrawApproval
  };
});

reviewRuntime.route = reactive(reviewRuntime.route);

type MutableValue<T> = { value: T };
type ReviewDecision = "approve" | "reject" | "return_to_applicant";
type ReviewContext = {
  ownerScope: string;
  routeGeneration: number;
  detailEpoch: number;
  dialogGeneration: number;
  operationId: number;
  paymentId: string;
  expectedPaymentUpdatedAt: string;
  expectedApprovalInstanceId: string;
  expectedNodeIndex: number;
  expectedApprovalUpdatedAt: string;
  decision: ReviewDecision;
  requiresSelfReviewConfirmation: boolean;
  approvedAmountCents?: string;
  comment?: string;
  selfReviewReason?: string;
  confirmationPassword?: string;
};
type PreparedReview =
  | { status: "ready"; context: ReviewContext; preflight: ReturnType<typeof paymentDetail> }
  | { status: "stale"; context: ReviewContext };
type PrepareInput = ReviewContext & {
  isCurrent: (context: ReviewContext) => boolean;
};
type ExecuteInput = {
  decision: ReviewDecision;
  capture: (decision: ReviewDecision) => ReviewContext | null;
  preflight: (context: ReviewContext) => Promise<PreparedReview>;
  current: (context: ReviewContext, prepared: PreparedReview) => boolean;
  stale?: (context: ReviewContext, prepared: PreparedReview) => void | Promise<void>;
  complete: (context: ReviewContext, response: unknown) => void | Promise<void>;
  fail: (context: ReviewContext, error: unknown) => void | Promise<void>;
  finish: (context: ReviewContext) => void;
};
type InlineApprovalPayload = {
  comment: string;
  selfReviewReason: string;
  confirmationPassword: string;
};
type PaymentPageBindings = {
  activeTab: MutableValue<string>;
  actionBusy: MutableValue<string>;
  actionMessage: MutableValue<string>;
  clearPaymentReviewInlineError: () => void;
  confirmPaymentApprovalApprove: (payload: InlineApprovalPayload) => Promise<unknown>;
  confirmPaymentApprovalReject: (payload: InlineApprovalPayload) => Promise<unknown>;
  confirmPaymentApprovalReturn: (payload: InlineApprovalPayload) => Promise<unknown>;
  clearPaymentDetailTransientState: () => void;
  handlePaymentApprovalFlowLoaded: (flow: {
    id: string;
    businessId: string;
    status: string;
    currentNodeIndex: number;
    updatedAt?: string;
    canHandle: boolean;
    history: unknown[];
  } | null) => void;
  inlineApprovalPanelRef: MutableValue<{
    reset: () => void;
    openDecisionSheet: (intent?: "approve" | "return" | "reject") => void;
    completeDecision: (outcome?: "succeeded" | "stolen") => void;
  } | null>;
  inlineApprovalSectionRef: MutableValue<HTMLElement | null>;
  paymentActionForm: {
    assignmentUserId: string;
    approvedAmountYuan: string;
    approvalComment: string;
    selfReviewReason: string;
    selfReviewPassword: string;
    downloadFileId: string;
  };
  canAdjustApprovedAmount: MutableValue<boolean>;
  isAffiliatePayment: MutableValue<boolean>;
  affiliatePaymentExecutionNotice: MutableValue<string>;
  paymentApproveConfirmText: MutableValue<string>;
  paymentHeaderPartyFacts: MutableValue<Array<{ label: string; value: string }>>;
  paymentExecutionActionEnabled: () => boolean;
  paymentApprovalCapability: MutableValue<unknown>;
  paymentApprovalPanelResetKey: MutableValue<string>;
  paymentDetail: MutableValue<unknown>;
  paymentOverviewMetaView: MutableValue<Array<{ label: string; value: string }>>;
  paymentBaseInfoUniqueView: MutableValue<Array<{ label: string; value: string }>>;
  paymentReviewInlineError: MutableValue<string>;
  paymentReviewInlineErrorCode: MutableValue<string | null>;
  performPaymentAssignmentWithStolenCheck: (
    kind: "transfer" | "delegate"
  ) => Promise<{ succeeded: boolean; handledAsStolen: boolean }>;
  performPaymentWithdrawal: () => Promise<boolean>;
  reloadPaymentDetail: () => Promise<boolean>;
  scrollToPaymentApprovalPanel: () => Promise<void>;
  submitPaymentRevision: () => Promise<void>;
  paymentRevisionForm: { amountYuan: string; paymentMatter: string; amountCalculationExplanation: string };
  sensitiveAction: {
    visible: boolean;
    kind: string | null;
    error: string;
    withdrawal?: { paymentId: string; expectedApprovalInstanceId?: string };
    delegation?: { paymentId: string; body: { toUserId: string } };
  };
};

describe("payment approve/reject page ownership", () => {
  beforeEach(() => {
    reviewRuntime.route.params.paymentId = "payment-a";
    reviewRuntime.beforeUnmountCallbacks.splice(0);
    reviewRuntime.executeReview.mockReset();
    reviewRuntime.prepareReview.mockReset();
    reviewRuntime.fetchCapability.mockReset();
    reviewRuntime.fetchDetail.mockReset();
    reviewRuntime.postReview.mockReset();
    reviewRuntime.directReview.mockReset();
    reviewRuntime.reviseRequest.mockReset();
    reviewRuntime.transferApproval.mockReset();
    reviewRuntime.delegateApproval.mockReset();
    reviewRuntime.withdrawApproval.mockReset();
    reviewRuntime.fetchDetail.mockResolvedValue(paymentDetail());
    reviewRuntime.postReview.mockResolvedValue({ id: "ok" });
    reviewRuntime.prepareReview.mockImplementation((input: PrepareInput) => {
      const context = reviewContext(input);
      return Promise.resolve(
        input.isCurrent(context)
          ? { status: "ready", context, preflight: paymentDetail() }
          : { status: "stale", context }
      );
    });
    reviewRuntime.executeReview.mockImplementation(async (input: ExecuteInput) => {
      const context = input.capture(input.decision);
      if (!context) return { status: "not_started" };
      try {
        const prepared = await input.preflight(context);
        if (!input.current(context, prepared)) {
          await input.stale?.(context, prepared);
          return { status: "stale", context };
        }
        const response = await reviewRuntime.postReview(
          context.paymentId,
          reviewPayload(context)
        );
        await input.complete(context, response);
        return { status: "completed", context, response };
      } catch (error) {
        await input.fail(context, error);
        return { status: "failed", context };
      } finally {
        input.finish(context);
      }
    });
  });

  it("shows both payment agreements without restricting the current approver", async () => {
    const { bindings, scope } = setupPage();
    const agreementStatus = { label: "付款约定", value: "约定已更新，请核对提交时和最新约定" };
    const agreements = [
      { label: "提交时付款约定", value: "按合同结算支付 85%" },
      { label: "最新付款约定", value: "按合同结算支付 90%" }
    ];
    const detail = { ...paymentDetail(), meta: [agreementStatus], baseInfo: agreements };
    bindings.paymentDetail.value = detail;
    bindings.paymentApprovalCapability.value = detail;
    try {
      expect(bindings.paymentOverviewMetaView.value).toContainEqual(agreementStatus);
      expect(bindings.paymentBaseInfoUniqueView.value).toEqual(agreements);
      await bindings.confirmPaymentApprovalApprove({
        comment: "",
        selfReviewReason: "",
        confirmationPassword: ""
      });
      expect(bindings.sensitiveAction.visible).toBe(false);
      expect(reviewRuntime.postReview).toHaveBeenCalledTimes(1);
    } finally {
      scope.stop();
    }
  });

  it("submits inline only from the raw authoritative capability and complete four-coordinate context", async () => {
    const { bindings, scope } = setupPage();
    const authoritative = paymentDetail();
    const view = structuredClone(authoritative);
    view.availableActions[0]!.enabled = false;
    bindings.paymentDetail.value = view;
    bindings.paymentApprovalCapability.value = authoritative;

    try {
      await bindings.confirmPaymentApprovalApprove({
        comment: "",
        selfReviewReason: "",
        confirmationPassword: ""
      });
      expect(bindings.sensitiveAction.visible).toBe(false);
      expect(reviewRuntime.postReview).toHaveBeenCalledTimes(1);

      reviewRuntime.postReview.mockClear();
      reviewRuntime.prepareReview.mockClear();
      bindings.paymentApprovalCapability.value = paymentDetail({
        actionEnabled: false
      });
      (bindings.paymentDetail.value as ReturnType<typeof paymentDetail>)
        .availableActions[0]!.enabled = true;
      await bindings.confirmPaymentApprovalApprove({
        comment: "",
        selfReviewReason: "",
        confirmationPassword: ""
      });
      expect(reviewRuntime.prepareReview).not.toHaveBeenCalled();
      expect(bindings.paymentReviewInlineError.value).toContain("付款审批资格或审批坐标未读取");

      bindings.paymentApprovalCapability.value = paymentDetail({
        reviewApprovalContext: null
      });
      await bindings.confirmPaymentApprovalReject({
        comment: "依据不足",
        selfReviewReason: "",
        confirmationPassword: ""
      });
      expect(reviewRuntime.prepareReview).not.toHaveBeenCalled();
    } finally {
      scope.stop();
    }
  });

  it("freezes approve amount, comment and self-review credentials behind the fixed handler", async () => {
    const { bindings, scope } = setupReviewPage({
      requiresSelfReviewConfirmation: true,
      canAdjustApprovedAmount: true
    });
    bindings.paymentActionForm.approvedAmountYuan = "50000";
    bindings.paymentActionForm.approvalComment = "  同意按核定金额付款  ";
    bindings.paymentActionForm.selfReviewReason = "  本人发起，已独立复核  ";

    try {
      const request = bindings.confirmPaymentApprovalApprove({
        comment: "  同意按核定金额付款  ",
        selfReviewReason: "  本人发起，已独立复核  ",
        confirmationPassword: " current-password "
      });
      bindings.paymentActionForm.approvedAmountYuan = "0.01";
      bindings.paymentActionForm.approvalComment = "随后篡改";
      bindings.paymentActionForm.selfReviewReason = "随后篡改";
      await request;

      const input = reviewRuntime.prepareReview.mock.calls[0]?.[0] as PrepareInput;
      expect(input).toEqual(
        expect.objectContaining({
          paymentId: "payment-a",
          expectedPaymentUpdatedAt: "2026-07-31T00:00:00.000Z",
          expectedApprovalInstanceId: "approval-a",
          expectedNodeIndex: 1,
          expectedApprovalUpdatedAt: "2026-07-31T00:05:00.000Z",
          decision: "approve",
          approvedAmountCents: "5000000",
          comment: "同意按核定金额付款",
          requiresSelfReviewConfirmation: true,
          selfReviewReason: "本人发起，已独立复核",
          confirmationPassword: " current-password "
        })
      );
      expect(reviewRuntime.postReview).toHaveBeenCalledWith(
        "payment-a",
        expect.objectContaining({
          decision: "approve",
          approvedAmountCents: "5000000",
          comment: "同意按核定金额付款"
        })
      );
      expect(reviewRuntime.directReview).not.toHaveBeenCalled();
    } finally {
      scope.stop();
    }
  });

  it("uses the fixed reject handler and never carries an approved amount", async () => {
    const { bindings, scope } = setupReviewPage();
    bindings.paymentActionForm.approvedAmountYuan = "50000";
    bindings.paymentActionForm.approvalComment = "  付款依据不足  ";

    try {
      await bindings.confirmPaymentApprovalReject({
        comment: "  付款依据不足  ",
        selfReviewReason: "",
        confirmationPassword: ""
      });

      expect(reviewRuntime.postReview).toHaveBeenCalledWith(
        "payment-a",
        expect.not.objectContaining({ approvedAmountCents: expect.anything() })
      );
      expect(reviewRuntime.postReview.mock.calls[0]?.[1]).toEqual(
        expect.objectContaining({
          decision: "reject",
          comment: "付款依据不足"
        })
      );
      expect(reviewRuntime.directReview).not.toHaveBeenCalled();
    } finally {
      scope.stop();
    }
  });

  it("only offers return from the current server capability and keeps the requested revision reason", async () => {
    const { bindings, scope } = setupReviewPage();
    try {
      bindings.paymentActionForm.approvalComment = " 请核对金额 ";
      await bindings.confirmPaymentApprovalReturn({
        comment: " 请核对金额 ",
        selfReviewReason: "",
        confirmationPassword: ""
      });
      expect(reviewRuntime.postReview).not.toHaveBeenCalled();

      bindings.paymentApprovalCapability.value = paymentDetail({ canReturnForRevision: true });
      await bindings.confirmPaymentApprovalReturn({
        comment: " 请核对金额 ",
        selfReviewReason: "",
        confirmationPassword: ""
      });
      expect(reviewRuntime.postReview).toHaveBeenCalledWith("payment-a", expect.objectContaining({
        decision: "return_to_applicant", comment: "请核对金额"
      }));
    } finally {
      scope.stop();
    }
  });

  it("submits a corrected amount with the version of the original draft", async () => {
    const { bindings, scope } = setupPage();
    try {
      const revision = {
        ...paymentDetail(),
        revisionSubmissionContext: {
          expectedUpdatedAt: "2026-07-31T00:00:00.000Z", requestedAmountCents: "1000",
          paymentMatter: "进度款", amountCalculationExplanation: null
        },
        availableActions: [{ key: "revise_and_submit", enabled: true }]
      };
      reviewRuntime.fetchDetail.mockResolvedValueOnce(revision);
      await bindings.reloadPaymentDetail();
      expect(bindings.paymentRevisionForm.amountYuan).toBe("10.00");
      bindings.paymentRevisionForm.amountYuan = "8.00";
      reviewRuntime.fetchCapability.mockResolvedValueOnce({ paymentId: "payment-a", availableActions: [] });
      await bindings.submitPaymentRevision();
      expect(reviewRuntime.reviseRequest).not.toHaveBeenCalled();
      expect(bindings.paymentRevisionForm.amountYuan).toBe("8.00");
      reviewRuntime.fetchCapability.mockResolvedValueOnce({ paymentId: "payment-a", availableActions: ["revise_and_submit"] });
      await bindings.submitPaymentRevision();
      expect(reviewRuntime.reviseRequest).toHaveBeenCalledWith("payment-a", expect.objectContaining({
        expectedUpdatedAt: revision.revisionSubmissionContext.expectedUpdatedAt,
        requestedAmountCents: "800",
        paymentMatter: "进度款"
      }));
    } finally {
      scope.stop();
    }
  });

  it("invalidates route A work before POST without refreshing or disrupting route B", async () => {
    const pending = deferred<PreparedReview>();
    reviewRuntime.prepareReview.mockReturnValueOnce(pending.promise);
    const { bindings, scope } = setupReviewPage();
    bindings.paymentActionForm.approvalComment = "同意";

    try {
      const request = bindings.confirmPaymentApprovalApprove({
        comment: "同意",
        selfReviewReason: "",
        confirmationPassword: ""
      });
      const oldInput = reviewRuntime.prepareReview.mock.calls[0]?.[0] as PrepareInput;

      reviewRuntime.route.params.paymentId = "payment-b";
      reviewRuntime.fetchDetail.mockResolvedValueOnce(
        paymentDetail({ paymentId: "payment-b" })
      );
      bindings.clearPaymentDetailTransientState();
      await bindings.reloadPaymentDetail();
      expect(
        (bindings.paymentApprovalCapability.value as ReturnType<
          typeof paymentDetail
        >).id
      ).toBe("payment-b");
      expect(bindings.actionBusy.value).toBe("");
      bindings.paymentActionForm.approvalComment = "付款依据不足";

      pending.resolve({
        status: "ready",
        context: reviewContext(oldInput),
        preflight: paymentDetail()
      });
      await request;

      expect(reviewRuntime.postReview).not.toHaveBeenCalled();
      expect(bindings.paymentActionForm.approvalComment).toBe("付款依据不足");
      expect(bindings.actionBusy.value).toBe("");
      expect(bindings.actionMessage.value).toBe("");
    } finally {
      scope.stop();
    }
  });

  it("keeps one busy owner across rapid re-entry and ignores an unmounted owner", async () => {
    const pending = deferred<PreparedReview>();
    reviewRuntime.prepareReview.mockReturnValueOnce(pending.promise);
    const { bindings, scope } = setupReviewPage();

    const first = bindings.confirmPaymentApprovalApprove({
      comment: "",
      selfReviewReason: "",
      confirmationPassword: ""
    });
    const second = bindings.confirmPaymentApprovalApprove({
      comment: "",
      selfReviewReason: "",
      confirmationPassword: ""
    });
    expect(reviewRuntime.prepareReview).toHaveBeenCalledTimes(1);
    expect(bindings.actionBusy.value).toBe("approval");

    const oldInput = reviewRuntime.prepareReview.mock.calls[0]?.[0] as PrepareInput;
    reviewRuntime.beforeUnmountCallbacks[0]?.();
    pending.resolve({
      status: "ready",
      context: reviewContext(oldInput),
      preflight: paymentDetail()
    });
    await Promise.all([first, second]);

    expect(reviewRuntime.postReview).not.toHaveBeenCalled();
    expect(bindings.actionBusy.value).toBe("");
    scope.stop();
  });

  it("derives mobile first-screen risk/attachment/invoice signals from real payment fields and deduplicates sticky amount while header is visible", () => {
    const { bindings, scope } = setupPage();
    const extended = bindings as PaymentPageBindings & {
      paymentHeaderInView: MutableValue<boolean>;
      paymentMobileStickySummaryLabel: MutableValue<string>;
      paymentMobileSummarySignals: MutableValue<Array<{ key: string; label: string; tone: string }>>;
    };

    // 1. Default normal risk, 0 attachments, requires invoice -> 未录发票; sticky label suppressed while header in view
    bindings.paymentDetail.value = {
      ...paymentDetail(),
      baseInfo: [
        { label: "申请金额", value: "¥80,000.00" },
        { label: "发票要求", value: "需提供发票" }
      ],
      evidenceFiles: []
    };
    expect(extended.paymentMobileSummarySignals.value).toEqual([
      { key: "risk", label: "风控正常", tone: "success" },
      { key: "attachments", label: "附件 0 份", tone: "warning" },
      { key: "invoice", label: "未录发票", tone: "warning" }
    ]);
    expect(extended.paymentHeaderInView.value).toBe(true);
    expect(extended.paymentMobileStickySummaryLabel.value).toBe("");

    // Scrolling header out of view reveals sticky summary amount
    extended.paymentHeaderInView.value = false;
    expect(extended.paymentMobileStickySummaryLabel.value).toBe("付款审批 · ¥80,000.00");

    // 2. Advance warning + invoice evidence file -> 预付提醒 + 附件 1 份 + 含发票
    bindings.paymentDetail.value = {
      ...paymentDetail(),
      advanceWarning: {
        exceedsThreshold: true,
        unlimitedContractTotal: false,
        label: "预付超 30% 重点关注",
        message: "累计预付比例偏高"
      },
      baseInfo: [
        { label: "申请金额", value: "¥120,000.00" },
        { label: "发票要求", value: "需提供发票" }
      ],
      evidenceFiles: [
        {
          recordId: "ev-1",
          fileId: "file-1",
          fileName: "增值税专用发票.pdf",
          purpose: "付款发票附件",
          canDownload: true
        }
      ]
    };
    expect(extended.paymentMobileSummarySignals.value).toEqual([
      { key: "risk", label: "预付超 30% 重点关注", tone: "danger" },
      { key: "attachments", label: "附件 1 份", tone: "default" },
      { key: "invoice", label: "含发票", tone: "success" }
    ]);

    // 3. Unlimited contract total + 不要求发票
    bindings.paymentDetail.value = {
      ...paymentDetail(),
      advanceWarning: {
        exceedsThreshold: false,
        unlimitedContractTotal: true,
        label: "无固定总价合同",
        message: "按实结算"
      },
      baseInfo: [
        { label: "申请金额", value: "¥30,000.00" },
        { label: "发票要求", value: "不要求发票" }
      ],
      evidenceFiles: []
    };
    expect(extended.paymentMobileSummarySignals.value).toEqual([
      { key: "risk", label: "无固定总价合同", tone: "warning" },
      { key: "attachments", label: "附件 0 份", tone: "warning" },
      { key: "invoice", label: "不要求发票", tone: "default" }
    ]);

    scope.stop();
  });

  it("writes explicit inline error BEFORE clearing busy when preflight returns stale so modal/sheet never silently closes", async () => {
    const actualPaymentCoreApi = await vi.importActual<typeof import("../../api/payment-core.api")>(
      "../../api/payment-core.api"
    );
    const callOrder: string[] = [];
    const staleResult = await actualPaymentCoreApi.executePaymentApprovalReviewAction({
      decision: "approve",
      capture: () => ({
        ownerScope: "scope-1",
        routeGeneration: 1,
        detailEpoch: 1,
        dialogGeneration: 1,
        operationId: 1,
        paymentId: "payment-a",
        expectedPaymentUpdatedAt: "2026-07-31T00:00:00.000Z",
        expectedApprovalInstanceId: "approval-a",
        expectedNodeIndex: 1,
        expectedApprovalUpdatedAt: "2026-07-31T00:05:00.000Z",
        decision: "approve",
        requiresSelfReviewConfirmation: false
      }),
      preflight: async (ctx) => ({ status: "stale", context: ctx }),
      current: () => false,
      stale: () => {
        callOrder.push("stale");
      },
      complete: vi.fn(),
      fail: vi.fn(),
      finish: () => {
        callOrder.push("finish");
      }
    });
    expect(staleResult.status).toBe("stale");
    expect(callOrder).toEqual(["stale", "finish"]);

    const { bindings, scope } = setupReviewPage();
    try {
      reviewRuntime.prepareReview.mockImplementationOnce(async (input: PrepareInput) => ({
        status: "stale" as const,
        context: reviewContext(input)
      }));
      let errorObservedWhenFinishing = "";
      reviewRuntime.executeReview.mockImplementationOnce(async (input: ExecuteInput) => {
        const context = input.capture(input.decision);
        if (!context) return { status: "not_started" };
        try {
          const prepared = await input.preflight(context);
          if (!input.current(context, prepared)) {
            await input.stale?.(context, prepared);
            return { status: "stale", context };
          }
          return { status: "completed", context, response: null };
        } finally {
          errorObservedWhenFinishing = bindings.paymentReviewInlineError.value;
          input.finish(context);
        }
      });

      await bindings.confirmPaymentApprovalApprove({
        comment: "",
        selfReviewReason: "",
        confirmationPassword: ""
      });
      expect(errorObservedWhenFinishing).toContain("付款审批状态已变化，请刷新页面核对后重试");
      expect(bindings.paymentReviewInlineError.value).toContain("付款审批状态已变化，请刷新页面核对后重试");
      expect(bindings.actionBusy.value).toBe("");
    } finally {
      scope.stop();
    }
  });

  it("keeps approval succeeded when post-POST detail refresh fails, clears password on transfer/delegate/withdraw/stolen, and deduplicates @loaded", async () => {
    const { bindings, scope } = setupReviewPage();
    const panelApi = {
      reset: vi.fn(),
      openDecisionSheet: vi.fn(),
      completeDecision: vi.fn()
    };
    bindings.inlineApprovalPanelRef.value = panelApi;

    try {
      // 1. Post-POST reloadPaymentDetail failure does NOT turn succeeded approval into error
      reviewRuntime.fetchDetail.mockRejectedValueOnce(new Error("refresh network error"));
      bindings.paymentActionForm.selfReviewPassword = "pass-post-ok";
      await bindings.confirmPaymentApprovalApprove({
        comment: "",
        selfReviewReason: "",
        confirmationPassword: "pass-post-ok"
      });
      expect(panelApi.completeDecision).toHaveBeenCalledWith("succeeded");
      expect(bindings.paymentActionForm.selfReviewPassword).toBe("");
      expect(bindings.paymentReviewInlineError.value).toBe("");
      expect(bindings.actionMessage.value).toContain("详情刷新未完成");

      // 2. Stolen approval clears password, calls completeDecision('stolen'), and reloads detail
      const detail = paymentDetail();
      bindings.paymentDetail.value = structuredClone(detail);
      bindings.paymentApprovalCapability.value = detail;
      bindings.paymentActionForm.approvalComment = "待提意见";
      bindings.paymentActionForm.selfReviewReason = "本人复核";
      bindings.paymentActionForm.selfReviewPassword = "secret-stolen";
      panelApi.completeDecision.mockClear();
      reviewRuntime.fetchDetail.mockClear();
      reviewRuntime.fetchDetail.mockResolvedValue(detail);
      reviewRuntime.postReview.mockRejectedValueOnce(new Error("409 conflict"));
      const stolenSpy = vi
        .spyOn(useContinuousApprovalStore(), "handleActionErrorAndCheckStolen")
        .mockResolvedValueOnce({
          handledAsStolen: true,
          errorMessage: "已被他人审批"
        });

      await bindings.confirmPaymentApprovalApprove({
        comment: "待提意见",
        selfReviewReason: "本人复核",
        confirmationPassword: "secret-stolen"
      });
      expect(panelApi.completeDecision).toHaveBeenCalledWith("stolen");
      expect(bindings.paymentActionForm.selfReviewPassword).toBe("");
      expect(bindings.paymentActionForm.selfReviewReason).toBe("");
      expect(bindings.paymentActionForm.approvalComment).toBe("");
      expect(reviewRuntime.fetchDetail).toHaveBeenCalledTimes(1);

      // 3. Delegate success & Transfer stolen clear residual password + call completeDecision + reload
      panelApi.completeDecision.mockClear();
      reviewRuntime.fetchDetail.mockClear();
      reviewRuntime.fetchCapability.mockResolvedValue({
        paymentId: "payment-a",
        availableActions: ["delegate_approval", "transfer_approval", "withdraw_approval"]
      });
      reviewRuntime.delegateApproval.mockResolvedValueOnce({ ok: true });
      bindings.sensitiveAction.delegation = {
        paymentId: "payment-a",
        body: { toUserId: "u-2" }
      };
      bindings.paymentActionForm.selfReviewPassword = "delegate-residual";
      const delegateRes = await bindings.performPaymentAssignmentWithStolenCheck("delegate");
      expect(delegateRes).toEqual({ succeeded: true, handledAsStolen: false });
      expect(panelApi.completeDecision).toHaveBeenCalledWith("succeeded");
      expect(bindings.paymentActionForm.selfReviewPassword).toBe("");
      expect(reviewRuntime.fetchDetail).toHaveBeenCalledTimes(1);

      panelApi.completeDecision.mockClear();
      reviewRuntime.fetchDetail.mockClear();
      bindings.paymentActionForm.assignmentUserId = "u-3";
      bindings.paymentActionForm.selfReviewPassword = "transfer-residual";
      reviewRuntime.transferApproval.mockRejectedValueOnce(new Error("409 stolen"));
      stolenSpy.mockResolvedValueOnce({
        handledAsStolen: true,
        errorMessage: "转审冲突"
      });
      const transferRes = await bindings.performPaymentAssignmentWithStolenCheck("transfer");
      expect(transferRes).toEqual({ succeeded: false, handledAsStolen: true });
      expect(panelApi.completeDecision).toHaveBeenCalledWith("stolen");
      expect(bindings.paymentActionForm.selfReviewPassword).toBe("");
      expect(reviewRuntime.fetchDetail).toHaveBeenCalledTimes(1);

      // 4. Withdraw success clears residual password + calls completeDecision('succeeded')
      panelApi.completeDecision.mockClear();
      reviewRuntime.withdrawApproval.mockResolvedValueOnce({ ok: true });
      bindings.sensitiveAction.withdrawal = {
        paymentId: "payment-a",
        expectedApprovalInstanceId: "approval-a"
      };
      bindings.paymentActionForm.selfReviewPassword = "withdraw-residual";
      await expect(bindings.performPaymentWithdrawal()).resolves.toBe(true);
      expect(panelApi.completeDecision).toHaveBeenCalledWith("succeeded");
      expect(bindings.paymentActionForm.selfReviewPassword).toBe("");

      // 5. ApprovalProgressPanel @loaded ignores mismatched round flow.id and triggers deduplicated reloadPaymentDetail for active round
      reviewRuntime.fetchDetail.mockClear();
      bindings.handlePaymentApprovalFlowLoaded({
        id: "approval-other-round",
        businessId: "payment-a",
        status: "approved",
        currentNodeIndex: 0,
        updatedAt: "2026-07-31T00:30:00.000Z",
        canHandle: false,
        history: []
      });
      await nextTick();
      expect(reviewRuntime.fetchDetail).not.toHaveBeenCalled();

      const flow = {
        id: "approval-a",
        businessId: "payment-a",
        status: "withdrawn",
        currentNodeIndex: 1,
        updatedAt: "2026-07-31T01:00:00.000Z",
        canHandle: false,
        history: []
      };
      bindings.handlePaymentApprovalFlowLoaded(flow);
      bindings.handlePaymentApprovalFlowLoaded(flow);
      await nextTick();
      expect(reviewRuntime.fetchDetail).toHaveBeenCalledTimes(1);
    } finally {
      scope.stop();
    }
  });

  it("scrolls cross-tab fallback to start without focusing textarea, exposes node-level resetKey, and wires hiddenByTarget", async () => {
    const { bindings, scope } = setupReviewPage();
    const scrollIntoView = vi.fn();
    const containerFocus = vi.fn();
    const textareaFocus = vi.fn();
    const fakePanel = {
      scrollIntoView,
      focus: containerFocus,
      querySelector: vi.fn(() => ({ focus: textareaFocus }))
    } as unknown as HTMLElement;
    const prevDoc = globalThis.document;
    vi.stubGlobal("document", {
      getElementById: vi.fn((id: string) => (id === "payment-inline-approval-panel" ? fakePanel : null))
    });

    try {
      expect(bindings.paymentApprovalPanelResetKey.value).toContain("payment-a");
      expect(bindings.paymentApprovalPanelResetKey.value).toContain("approval-a");
      expect(bindings.paymentApprovalPanelResetKey.value).toContain(":1:");

      bindings.activeTab.value = "execution";
      bindings.inlineApprovalSectionRef.value = fakePanel;
      await bindings.scrollToPaymentApprovalPanel();
      await nextTick();
      expect(bindings.activeTab.value).toBe("overview");
      expect(scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "start" });
      expect(containerFocus).toHaveBeenCalledWith({ preventScroll: true });
      expect(textareaFocus).not.toHaveBeenCalled();

      const source = readFileSync(new URL("./PaymentDetailPage.vue", import.meta.url), "utf8");
      expect(source).toContain(':hidden-by-target="inlineApprovalInView"');
      expect(source).toContain(':reset-key="paymentApprovalPanelResetKey"');
      expect(source).toContain(':error-code="paymentReviewInlineErrorCode"');
      expect(source).toContain('@clear-error="clearPaymentReviewInlineError"');
      expect(source).toContain("scroll-margin-top: calc(");
    } finally {
      vi.stubGlobal("document", prevDoc);
      scope.stop();
    }
  });

  it("uses explicit isAffiliateDirectPayment so outside and upward contracts containing 施工企业 never trigger affiliate-only warnings or hide cashier execution", () => {
    const { bindings, scope } = setupPage();
    try {
      const outsideDetail = {
        ...paymentDetail({
          isAffiliateDirectPayment: false,
          actionEnabled: true
        }),
        payerCompanyName: "我方公司",
        meta: [{ label: "合同分类", value: "表外（施工企业签约）" }],
        availableActions: [
          {
            key: "record_execution",
            label: "登记实付",
            kind: "primary",
            enabled: true,
            disabledReason: null,
            requiredRoles: ["finance_staff"]
          }
        ]
      };
      bindings.paymentDetail.value = structuredClone(outsideDetail);
      bindings.paymentApprovalCapability.value = outsideDetail;

      expect(bindings.isAffiliatePayment.value).toBe(false);
      expect(bindings.affiliatePaymentExecutionNotice.value).toBe("");
      expect(bindings.paymentHeaderPartyFacts.value).toContainEqual({
        label: "甲方（付款单位）",
        value: "我方公司"
      });
      expect(bindings.paymentExecutionActionEnabled()).toBe(true);

      const upwardDetail = {
        ...outsideDetail,
        meta: [{ label: "合同分类", value: "对上（施工企业—我方）" }]
      };
      bindings.paymentDetail.value = structuredClone(upwardDetail);
      bindings.paymentApprovalCapability.value = upwardDetail;
      expect(bindings.isAffiliatePayment.value).toBe(false);
      expect(bindings.affiliatePaymentExecutionNotice.value).toBe("");
      expect(bindings.paymentExecutionActionEnabled()).toBe(true);

      const staleCacheOutsideDetail = {
        ...outsideDetail,
        isAffiliateDirectPayment: undefined
      };
      bindings.paymentDetail.value = structuredClone(staleCacheOutsideDetail);
      bindings.paymentApprovalCapability.value = staleCacheOutsideDetail;
      expect(bindings.isAffiliatePayment.value).toBe(false);
      expect(bindings.paymentExecutionActionEnabled()).toBe(true);

      const affiliateDetail = {
        ...outsideDetail,
        isAffiliateDirectPayment: true
      };
      bindings.paymentDetail.value = structuredClone(affiliateDetail);
      bindings.paymentApprovalCapability.value = affiliateDetail;
      expect(bindings.isAffiliatePayment.value).toBe(true);
      expect(bindings.affiliatePaymentExecutionNotice.value).toContain("施工企业");
      expect(bindings.paymentHeaderPartyFacts.value).toContainEqual({
        label: "付款主体（施工企业）",
        value: "我方公司"
      });
      expect(bindings.paymentExecutionActionEnabled()).toBe(false);

      const legacyFallbackAffiliateDetail = {
        ...outsideDetail,
        isAffiliateDirectPayment: undefined,
        baseInfo: [
          {
            label: "付款执行方式",
            value: "施工企业直接付款需求（由施工企业对外支付，非我方出纳出款）"
          }
        ]
      };
      bindings.paymentDetail.value = structuredClone(legacyFallbackAffiliateDetail);
      bindings.paymentApprovalCapability.value = legacyFallbackAffiliateDetail;
      expect(bindings.isAffiliatePayment.value).toBe(true);

      const explicitFalseOverridesBaseInfo = {
        ...legacyFallbackAffiliateDetail,
        isAffiliateDirectPayment: false
      };
      bindings.paymentDetail.value = structuredClone(explicitFalseOverridesBaseInfo);
      bindings.paymentApprovalCapability.value = explicitFalseOverridesBaseInfo;
      expect(bindings.isAffiliatePayment.value).toBe(false);
    } finally {
      scope.stop();
    }
  });

  it("gates approved-amount adjustment strictly to explicit canAdjustApprovedAmount on serial final nodes", async () => {
    const { bindings, scope } = setupReviewPage({
      canAdjustApprovedAmount: false,
      executionMode: "serial"
    });
    const baseInfo = [{ label: "申请金额", value: "¥80,000.00" }];
    (bindings.paymentDetail.value as { baseInfo: typeof baseInfo }).baseInfo = baseInfo;
    bindings.paymentActionForm.approvedAmountYuan = "50000";

    try {
      expect(bindings.canAdjustApprovedAmount.value).toBe(false);
      expect(bindings.paymentApproveConfirmText.value).toContain("¥80,000.00");
      expect(bindings.paymentApproveConfirmText.value).not.toContain("¥50,000.00");

      await bindings.confirmPaymentApprovalApprove({
        comment: "同意",
        selfReviewReason: "",
        confirmationPassword: ""
      });
      expect(reviewRuntime.postReview).toHaveBeenCalledWith(
        "payment-a",
        expect.not.objectContaining({ approvedAmountCents: expect.anything() })
      );

      // Tampering view detail cannot override authoritative false capability
      (bindings.paymentDetail.value as { canAdjustApprovedAmount?: boolean }).canAdjustApprovedAmount =
        true;
      expect(bindings.canAdjustApprovedAmount.value).toBe(false);

      // Missing capability flag fails closed
      const omittedFlagDetail = paymentDetail({ executionMode: "serial" });
      bindings.paymentDetail.value = structuredClone(omittedFlagDetail);
      bindings.paymentApprovalCapability.value = omittedFlagDetail;
      expect(bindings.canAdjustApprovedAmount.value).toBe(false);

      // Parallel review never allows amount adjustment even if flag were true
      const parallelDetail = paymentDetail({
        canAdjustApprovedAmount: true,
        executionMode: "parallel"
      });
      bindings.paymentDetail.value = structuredClone(parallelDetail);
      bindings.paymentApprovalCapability.value = parallelDetail;
      expect(bindings.canAdjustApprovedAmount.value).toBe(false);

      // Final serial approver with explicit canAdjustApprovedAmount: true can adjust and submit
      reviewRuntime.postReview.mockClear();
      const finalNodeDetail = {
        ...paymentDetail({
          canAdjustApprovedAmount: true,
          executionMode: "serial"
        }),
        baseInfo
      };
      bindings.paymentDetail.value = structuredClone(finalNodeDetail);
      bindings.paymentApprovalCapability.value = finalNodeDetail;
      bindings.paymentActionForm.approvedAmountYuan = "50000";
      expect(bindings.canAdjustApprovedAmount.value).toBe(true);
      expect(bindings.paymentApproveConfirmText.value).toContain("¥50,000.00");

      await bindings.confirmPaymentApprovalApprove({
        comment: "终审调整金额",
        selfReviewReason: "",
        confirmationPassword: ""
      });
      expect(reviewRuntime.postReview).toHaveBeenCalledWith(
        "payment-a",
        expect.objectContaining({
          decision: "approve",
          approvedAmountCents: "5000000"
        })
      );
    } finally {
      scope.stop();
    }
  });

  it("defaults downloadFileId to the first downloadable evidence file and skips blocked or empty entries", async () => {
    const { bindings, scope } = setupPage();
    try {
      reviewRuntime.fetchDetail.mockResolvedValueOnce({
        ...paymentDetail(),
        evidenceFiles: [
          {
            recordId: "ev-blocked",
            fileId: "file-blocked",
            fileName: "受限文件.pdf",
            purpose: "付款凭证",
            canDownload: false
          },
          {
            recordId: "ev-empty-id",
            fileId: "",
            fileName: "无ID文件.pdf",
            purpose: "付款凭证",
            canDownload: true
          },
          {
            recordId: "ev-ok-1",
            fileId: "file-downloadable-1",
            fileName: "银行回单1.pdf",
            purpose: "付款凭证",
            canDownload: true
          },
          {
            recordId: "ev-ok-2",
            fileId: "file-downloadable-2",
            fileName: "银行回单2.pdf",
            purpose: "付款凭证",
            canDownload: true
          }
        ]
      });

      await bindings.reloadPaymentDetail();
      expect(bindings.paymentActionForm.downloadFileId).toBe("file-downloadable-1");

      // Reload when previously selected file becomes non-downloadable -> advances to next downloadable file
      reviewRuntime.fetchDetail.mockResolvedValueOnce({
        ...paymentDetail(),
        evidenceFiles: [
          {
            recordId: "ev-ok-1",
            fileId: "file-downloadable-1",
            fileName: "银行回单1.pdf",
            purpose: "付款凭证",
            canDownload: false
          },
          {
            recordId: "ev-ok-2",
            fileId: "file-downloadable-2",
            fileName: "银行回单2.pdf",
            purpose: "付款凭证",
            canDownload: true
          }
        ]
      });
      await bindings.reloadPaymentDetail();
      expect(bindings.paymentActionForm.downloadFileId).toBe("file-downloadable-2");

      // Reload when no evidence files are downloadable -> clears selection
      reviewRuntime.fetchDetail.mockResolvedValueOnce({
        ...paymentDetail(),
        evidenceFiles: [
          {
            recordId: "ev-blocked",
            fileId: "file-blocked",
            fileName: "受限文件.pdf",
            purpose: "付款凭证",
            canDownload: false
          }
        ]
      });
      await bindings.reloadPaymentDetail();
      expect(bindings.paymentActionForm.downloadFileId).toBe("");
    } finally {
      scope.stop();
    }
  });
});

function setupReviewPage(
  overrides: Parameters<typeof paymentDetail>[0] = {}
) {
  const page = setupPage();
  const detail = paymentDetail(overrides);
  page.bindings.paymentDetail.value = structuredClone(detail);
  page.bindings.paymentApprovalCapability.value = detail;
  return page;
}

function setupPage() {
  setActiveStoreRegistry(createStoreRegistry());
  const scope = effectScope();
  const bindings = scope.run(() =>
    (
      PaymentDetailPage as unknown as {
        setup: (
          props: Record<string, never>,
          context: { expose: () => void }
        ) => PaymentPageBindings;
      }
    ).setup({}, { expose: () => undefined })
  );
  if (!bindings) throw new Error("payment detail setup failed");
  return { bindings, scope };
}

function paymentDetail(
  overrides: {
    paymentId?: string;
    expectedPaymentUpdatedAt?: string;
    expectedApprovalInstanceId?: string;
    expectedNodeIndex?: number;
    expectedApprovalUpdatedAt?: string;
    reviewApprovalContext?: null;
    actionEnabled?: boolean;
    requiresSelfReviewConfirmation?: boolean;
    canReturnForRevision?: true;
    executionMode?: "serial" | "parallel";
    isAffiliateDirectPayment?: boolean;
    canAdjustApprovedAmount?: boolean;
  } = {}
) {
  const paymentId = overrides.paymentId ?? "payment-a";
  const expectedPaymentUpdatedAt =
    overrides.expectedPaymentUpdatedAt ?? "2026-07-31T00:00:00.000Z";
  return {
    id: paymentId,
    title: "付款审批",
    ...(overrides.isAffiliateDirectPayment !== undefined
      ? { isAffiliateDirectPayment: overrides.isAffiliateDirectPayment }
      : {}),
    ...(overrides.canAdjustApprovedAmount !== undefined
      ? { canAdjustApprovedAmount: overrides.canAdjustApprovedAmount }
      : {}),
    lifecycleUpdatedAt: expectedPaymentUpdatedAt,
    reviewApprovalContext:
      overrides.reviewApprovalContext === null
        ? null
        : {
            expectedPaymentUpdatedAt,
            expectedApprovalInstanceId:
              overrides.expectedApprovalInstanceId ?? "approval-a",
            expectedNodeIndex: overrides.expectedNodeIndex ?? 1,
            expectedApprovalUpdatedAt:
              overrides.expectedApprovalUpdatedAt ??
              "2026-07-31T00:05:00.000Z",
            ...(overrides.executionMode ? { executionMode: overrides.executionMode } : {}),
            ...(overrides.canReturnForRevision ? { canReturnForRevision: true } : {})
          },
    availableActions: [
      {
        key: "review_approval",
        label: "办理付款审批",
        kind: "primary",
        enabled: overrides.actionEnabled ?? true,
        disabledReason: null,
        requiredRoles: [],
        requiresSelfReviewConfirmation:
          overrides.requiresSelfReviewConfirmation ?? false
      }
    ],
    evidenceFiles: [],
    meta: [],
    baseInfo: [],
    approvalSteps: [],
    executionSteps: [],
    executionAllocations: [],
    executionCoverages: [],
    approvalTimeline: [],
    disabledReasons: [],
    traceRules: [],
    executionBlockMessage: "",
    chainLinks: [],
    blockedReasons: [],
    primaryAction: "review_approval",
    lifecycleKind: "formal_record",
    ledgerView: "formal_ledger"
  };
}

function reviewContext(input: PrepareInput): ReviewContext {
  return Object.freeze({
    ownerScope: input.ownerScope,
    routeGeneration: input.routeGeneration,
    detailEpoch: input.detailEpoch,
    dialogGeneration: input.dialogGeneration,
    operationId: input.operationId,
    paymentId: input.paymentId,
    expectedPaymentUpdatedAt: input.expectedPaymentUpdatedAt,
    expectedApprovalInstanceId: input.expectedApprovalInstanceId,
    expectedNodeIndex: input.expectedNodeIndex,
    expectedApprovalUpdatedAt: input.expectedApprovalUpdatedAt,
    decision: input.decision,
    requiresSelfReviewConfirmation: input.requiresSelfReviewConfirmation,
    ...(input.approvedAmountCents
      ? { approvedAmountCents: input.approvedAmountCents }
      : {}),
    ...(input.comment ? { comment: input.comment } : {}),
    ...(input.selfReviewReason
      ? { selfReviewReason: input.selfReviewReason }
      : {}),
    ...(input.confirmationPassword
      ? { confirmationPassword: input.confirmationPassword }
      : {})
  });
}

function reviewPayload(context: ReviewContext) {
  return {
    decision: context.decision,
    ...(context.decision === "approve" && context.approvedAmountCents
      ? { approvedAmountCents: context.approvedAmountCents }
      : {}),
    ...(context.comment ? { comment: context.comment } : {}),
    ...(context.requiresSelfReviewConfirmation
      ? {
          selfReviewReason: context.selfReviewReason,
          confirmationPassword: context.confirmationPassword
        }
      : {}),
    expectedPaymentUpdatedAt: context.expectedPaymentUpdatedAt,
    expectedApprovalInstanceId: context.expectedApprovalInstanceId,
    expectedNodeIndex: context.expectedNodeIndex,
    expectedApprovalUpdatedAt: context.expectedApprovalUpdatedAt
  };
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((accept, decline) => {
    resolve = accept;
    reject = decline;
  });
  return { promise, reject, resolve };
}
