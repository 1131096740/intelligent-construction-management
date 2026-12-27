import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { effectScope, reactive } from "vue";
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
    reviewPaymentApproval: reviewRuntime.directReview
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
  actionBusy: MutableValue<string>;
  actionMessage: MutableValue<string>;
  confirmPaymentApprovalApprove: (payload: InlineApprovalPayload) => Promise<unknown>;
  confirmPaymentApprovalReject: (payload: InlineApprovalPayload) => Promise<unknown>;
  confirmPaymentApprovalReturn: (payload: InlineApprovalPayload) => Promise<unknown>;
  clearPaymentDetailTransientState: () => void;
  paymentActionForm: {
    approvedAmountYuan: string;
    approvalComment: string;
    selfReviewReason: string;
    selfReviewPassword: string;
  };
  paymentApprovalCapability: MutableValue<unknown>;
  paymentDetail: MutableValue<unknown>;
  paymentOverviewMetaView: MutableValue<Array<{ label: string; value: string }>>;
  paymentBaseInfoUniqueView: MutableValue<Array<{ label: string; value: string }>>;
  paymentReviewInlineError: MutableValue<string>;
  reloadPaymentDetail: () => Promise<boolean>;
  submitPaymentRevision: () => Promise<void>;
  paymentRevisionForm: { amountYuan: string; paymentMatter: string; amountCalculationExplanation: string };
  sensitiveAction: {
    visible: boolean;
    kind: string | null;
    error: string;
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
      requiresSelfReviewConfirmation: true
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
  } = {}
) {
  const paymentId = overrides.paymentId ?? "payment-a";
  const expectedPaymentUpdatedAt =
    overrides.expectedPaymentUpdatedAt ?? "2026-07-31T00:00:00.000Z";
  return {
    id: paymentId,
    title: "付款审批",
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
