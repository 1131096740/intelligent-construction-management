import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { effectScope, nextTick, reactive } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import SpotProcurementDetailPage from "./SpotProcurementDetailPage.vue";

const reviewRuntime = vi.hoisted(() => ({
  beforeUnmountCallbacks: [] as Array<() => void>,
  executeReview: vi.fn(),
  prepareReview: vi.fn(),
  fetchDetail: vi.fn(),
  reviewDirect: vi.fn(),
  notifyActionCompleted: vi.fn().mockResolvedValue(undefined),
  handleActionErrorAndCheckStolen: vi.fn(async (error: unknown) => ({
    handledAsStolen: false,
    errorMessage: error instanceof Error ? error.message : "采购审批操作失败"
  })),
  route: { params: { procurementId: "procurement-a" }, fullPath: "/零星采购/procurement-a" }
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

vi.mock("../../api/spot-procurement.api", async (importOriginal) => {
  const original = await importOriginal<
    typeof import("../../api/spot-procurement.api")
  >();
  return {
    ...original,
    executeSpotProcurementReviewAction: reviewRuntime.executeReview,
    prepareSpotProcurementReviewAction: reviewRuntime.prepareReview,
    fetchSpotProcurementDetail: reviewRuntime.fetchDetail,
    reviewSpotProcurement: reviewRuntime.reviewDirect
  };
});

vi.mock("../../stores/continuous-approval.store", () => ({
  useContinuousApprovalStore: () => ({
    notifyActionCompleted: reviewRuntime.notifyActionCompleted,
    handleActionErrorAndCheckStolen: reviewRuntime.handleActionErrorAndCheckStolen
  })
}));

reviewRuntime.route = reactive(reviewRuntime.route);

type MutableValue<T> = { value: T };
type ReviewDecision = "approve" | "reject" | "return_to_applicant";
type ReviewOperationContext = {
  ownerScope: string;
  routeGeneration: number;
  detailEpoch: number;
  dialogGeneration: number;
  operationId: number;
  procurementId: string;
  expectedVersionId: string;
  expectedApprovalInstanceId: string;
  expectedNodeIndex: number;
  decision: ReviewDecision;
  comment?: string;
};
type ReviewOperationInput = ReviewOperationContext & {
  isCurrent: (context: ReviewOperationContext) => boolean;
};
type PreparedReview =
  | {
      status: "ready";
      context: ReviewOperationContext;
      preflight: ReturnType<typeof reviewDetail>;
    }
  | {
      status: "stale";
      context: ReviewOperationContext;
    };
type ExecuteReviewInput = {
  decision: ReviewDecision;
  capture: (decision: ReviewDecision) => ReviewOperationContext | null;
  preflight: (context: ReviewOperationContext) => Promise<PreparedReview>;
  current: (
    context: ReviewOperationContext,
    prepared: PreparedReview
  ) => boolean;
  complete: (
    context: ReviewOperationContext,
    response: unknown
  ) => void | Promise<void>;
  fail: (
    context: ReviewOperationContext,
    error: unknown
  ) => void | Promise<void>;
  finish: (context: ReviewOperationContext) => void;
};
type InlineApprovalPayload = {
  comment: string;
  selfReviewReason: string;
  confirmationPassword: string;
};
type ProcurementDetailPageBindings = {
  actionBusy: MutableValue<boolean>;
  actionMessage: MutableValue<string>;
  continuousApprovalSignal: MutableValue<number>;
  reviewError: MutableValue<string>;
  reviewComment: MutableValue<string>;
  confirmReviewApprove: (payload: InlineApprovalPayload) => Promise<unknown>;
  confirmReviewReject: (payload: InlineApprovalPayload) => Promise<unknown>;
  confirmReviewReturn: (payload: InlineApprovalPayload) => Promise<unknown>;
  confirmAction: (values: {
    reason: string;
    password: string;
  }) => Promise<unknown>;
  detail: MutableValue<unknown>;
  loadDetail: () => Promise<void>;
  spotProcurementCapability: MutableValue<unknown>;
};

describe("spot procurement approve/reject page ownership", () => {
  beforeEach(() => {
    reviewRuntime.route.params.procurementId = "procurement-a";
    reviewRuntime.beforeUnmountCallbacks.splice(0);
    reviewRuntime.executeReview.mockReset();
    reviewRuntime.prepareReview.mockReset();
    reviewRuntime.fetchDetail.mockReset();
    reviewRuntime.reviewDirect.mockReset();
    reviewRuntime.notifyActionCompleted.mockReset();
    reviewRuntime.notifyActionCompleted.mockResolvedValue(undefined);
    reviewRuntime.handleActionErrorAndCheckStolen.mockReset();
    reviewRuntime.handleActionErrorAndCheckStolen.mockImplementation(async (error: unknown) => ({
      handledAsStolen: false,
      errorMessage: error instanceof Error ? error.message : "采购审批操作失败"
    }));
    reviewRuntime.fetchDetail.mockResolvedValue(reviewDetail());
    reviewRuntime.reviewDirect.mockResolvedValue({});
    reviewRuntime.prepareReview.mockImplementation(
      (input: ReviewOperationInput) =>
        Promise.resolve({
          status: input.isCurrent(reviewContext(input))
            ? "ready"
            : "stale",
          context: reviewContext(input),
          preflight: reviewDetail()
        })
    );
    reviewRuntime.executeReview.mockImplementation(
      async (input: ExecuteReviewInput) => {
        const context = input.capture(input.decision);
        if (!context) return { status: "not_started" };
        try {
          const prepared = await input.preflight(context);
          if (!input.current(context, prepared)) {
            return { status: "stale", context };
          }
          const response = await reviewRuntime.reviewDirect(
            context.procurementId,
            {
              decision: input.decision,
              ...(input.decision !== "approve"
                ? { comment: context.comment }
                : {}),
              expectedVersionId: context.expectedVersionId,
              expectedApprovalInstanceId:
                context.expectedApprovalInstanceId,
              expectedNodeIndex: context.expectedNodeIndex
            }
          );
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

  it("starts inline review only from the raw authoritative capability and complete coordinates", async () => {
    const { bindings, scope } = setupPage();
    const authoritative = reviewDetail();
    const view = structuredClone(authoritative);
    view.availableActions[0]!.enabled = false;
    bindings.detail.value = view;
    bindings.spotProcurementCapability.value = authoritative;

    try {
      await bindings.confirmReviewApprove({
        comment: "",
        selfReviewReason: "",
        confirmationPassword: ""
      });
      expect(reviewRuntime.prepareReview).toHaveBeenCalledTimes(1);
      expect(reviewRuntime.fetchDetail).toHaveBeenCalledTimes(1);
      expect(reviewRuntime.notifyActionCompleted).toHaveBeenCalledTimes(1);
      expect(reviewRuntime.notifyActionCompleted).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "approve",
          businessType: "spot_procurement_version",
          businessId: "procurement-a"
        }),
        expect.any(Object)
      );
      expect(reviewRuntime.fetchDetail.mock.invocationCallOrder[0]!).toBeLessThan(
        reviewRuntime.notifyActionCompleted.mock.invocationCallOrder[0]!
      );

      reviewRuntime.prepareReview.mockClear();
      bindings.spotProcurementCapability.value = reviewDetail({
        actionEnabled: false
      });
      (bindings.detail.value as ReturnType<typeof reviewDetail>)
        .availableActions[0]!.enabled = true;
      await bindings.confirmReviewApprove({
        comment: "",
        selfReviewReason: "",
        confirmationPassword: ""
      });
      expect(reviewRuntime.prepareReview).not.toHaveBeenCalled();
      expect(bindings.reviewError.value).toContain("失效");

      bindings.spotProcurementCapability.value = reviewDetail({
        reviewApprovalContext: null
      });
      await bindings.confirmReviewReject({
        comment: "报价不足",
        selfReviewReason: "",
        confirmationPassword: ""
      });
      expect(reviewRuntime.prepareReview).not.toHaveBeenCalled();
      expect(bindings.reviewError.value).toContain("失效");
    } finally {
      scope.stop();
    }
  });

  it("freezes reject coordinates and posts a fixed literal DTO after ready preflight", async () => {
    const pending = deferred<unknown>();
    reviewRuntime.prepareReview.mockReturnValueOnce(pending.promise);
    const { bindings, scope } = setupReviewPage();
    const values = {
      comment: "  报价依据不足  ",
      selfReviewReason: "",
      confirmationPassword: ""
    };

    try {
      const request = bindings.confirmReviewReject(values);
      values.comment = "随后篡改";
      const input = reviewRuntime.prepareReview.mock
        .calls[0]?.[0] as ReviewOperationInput;

      expect(input).toEqual(
        expect.objectContaining({
          procurementId: "procurement-a",
          expectedVersionId: "version-a",
          expectedApprovalInstanceId: "approval-a",
          expectedNodeIndex: 1,
          decision: "reject",
          comment: "报价依据不足"
        })
      );
      expect(bindings.actionBusy.value).toBe(true);

      pending.resolve({
        status: "ready",
        context: reviewContext(input),
        preflight: reviewDetail()
      });
      await request;
      expect(reviewRuntime.reviewDirect).toHaveBeenCalledWith(
        "procurement-a",
        {
          decision: "reject",
          comment: "报价依据不足",
          expectedVersionId: "version-a",
          expectedApprovalInstanceId: "approval-a",
          expectedNodeIndex: 1
        }
      );
      expect(bindings.actionBusy.value).toBe(false);
    } finally {
      scope.stop();
    }
  });

  it("posts a fixed approve literal without carrying comment text", async () => {
    const pending = deferred<unknown>();
    reviewRuntime.prepareReview.mockReturnValueOnce(pending.promise);
    const { bindings, scope } = setupReviewPage();

    try {
      const request = bindings.confirmReviewApprove({
        comment: "不得携带",
        selfReviewReason: "",
        confirmationPassword: ""
      });
      const input = reviewRuntime.prepareReview.mock
        .calls[0]?.[0] as ReviewOperationInput;
      expect(input.decision).toBe("approve");
      expect(input.comment).toBeUndefined();
      pending.resolve({
        status: "ready",
        context: reviewContext(input),
        preflight: reviewDetail()
      });
      await request;
      expect(reviewRuntime.reviewDirect).toHaveBeenCalledWith(
        "procurement-a",
        {
          decision: "approve",
          expectedVersionId: "version-a",
          expectedApprovalInstanceId: "approval-a",
          expectedNodeIndex: 1
        }
      );
    } finally {
      scope.stop();
    }
  });

  it("freezes return-to-applicant coordinates and uses the owned fresh-preflight executor", async () => {
    const pending = deferred<unknown>();
    reviewRuntime.prepareReview.mockReturnValueOnce(pending.promise);
    const { bindings, scope } = setupReviewPage();
    const values = {
      comment: "  请补充报价依据  ",
      selfReviewReason: "",
      confirmationPassword: ""
    };

    try {
      const request = bindings.confirmReviewReturn(values);
      values.comment = "随后篡改";
      const input = reviewRuntime.prepareReview.mock
        .calls[0]?.[0] as ReviewOperationInput;

      expect(input).toEqual(
        expect.objectContaining({
          procurementId: "procurement-a",
          expectedVersionId: "version-a",
          expectedApprovalInstanceId: "approval-a",
          expectedNodeIndex: 1,
          decision: "return_to_applicant",
          comment: "请补充报价依据"
        })
      );
      expect(bindings.actionBusy.value).toBe(true);

      pending.resolve({
        status: "ready",
        context: reviewContext(input),
        preflight: reviewDetail()
      });
      await request;

      expect(reviewRuntime.reviewDirect).toHaveBeenCalledWith(
        "procurement-a",
        {
          decision: "return_to_applicant",
          comment: "请补充报价依据",
          expectedVersionId: "version-a",
          expectedApprovalInstanceId: "approval-a",
          expectedNodeIndex: 1
        }
      );
      expect(reviewRuntime.fetchDetail).toHaveBeenCalledTimes(1);
      expect(bindings.actionBusy.value).toBe(false);
    } finally {
      scope.stop();
    }
  });

  it("validates inline self-review reason and password when requiresSelfReviewConfirmation is true", async () => {
    const { bindings, scope } = setupPage();
    const detail = reviewDetail({ requiresSelfReviewConfirmation: true });
    bindings.detail.value = structuredClone(detail);
    bindings.spotProcurementCapability.value = detail;

    try {
      await bindings.confirmReviewApprove({
        comment: "",
        selfReviewReason: "",
        confirmationPassword: ""
      });
      expect(reviewRuntime.prepareReview).not.toHaveBeenCalled();
      expect(bindings.reviewError.value).not.toBe("");

      await bindings.confirmReviewApprove({
        comment: "",
        selfReviewReason: "项目紧急，本人代审",
        confirmationPassword: "secret-password"
      });
      expect(reviewRuntime.prepareReview).toHaveBeenCalledTimes(1);
      expect(reviewRuntime.prepareReview.mock.calls[0]?.[0]).toEqual(
        expect.objectContaining({
          requiresSelfReviewConfirmation: true,
          selfReviewReason: "项目紧急，本人代审",
          confirmationPassword: "secret-password"
        })
      );
    } finally {
      scope.stop();
    }
  });

  it("invalidates an in-flight owner on route A to B without old refresh or message", async () => {
    const pending = deferred<unknown>();
    reviewRuntime.prepareReview.mockReturnValueOnce(pending.promise);
    reviewRuntime.fetchDetail.mockReturnValue(new Promise(() => undefined));
    const { bindings, scope } = setupReviewPage();

    try {
      const request = bindings.confirmReviewApprove({
        comment: "",
        selfReviewReason: "",
        confirmationPassword: ""
      });
      const input = reviewRuntime.prepareReview.mock
        .calls[0]?.[0] as ReviewOperationInput;

      reviewRuntime.route.params.procurementId = "procurement-b";
      await nextTick();
      expect(input.isCurrent(reviewContext(input))).toBe(false);
      expect(bindings.actionBusy.value).toBe(false);

      pending.resolve({
        status: "ready",
        context: reviewContext(input),
        preflight: reviewDetail()
      });
      await request;

      expect(reviewRuntime.fetchDetail).toHaveBeenCalledTimes(1);
      expect(bindings.actionMessage.value).toBe("");
      expect(bindings.reviewError.value).toBe("");
    } finally {
      scope.stop();
    }
  });

  it("does not let an old route operation release the new route busy owner", async () => {
    const oldPending = deferred<unknown>();
    const newPending = deferred<unknown>();
    reviewRuntime.prepareReview
      .mockReturnValueOnce(oldPending.promise)
      .mockReturnValueOnce(newPending.promise);
    const { bindings, scope } = setupReviewPage();

    try {
      const oldRequest = bindings.confirmReviewApprove({
        comment: "",
        selfReviewReason: "",
        confirmationPassword: ""
      });
      const oldInput = reviewRuntime.prepareReview.mock
        .calls[0]?.[0] as ReviewOperationInput;

      reviewRuntime.fetchDetail.mockResolvedValueOnce(
        reviewDetail({
          procurementId: "procurement-b",
          expectedVersionId: "version-b",
          expectedApprovalInstanceId: "approval-b",
          expectedNodeIndex: 0
        })
      );
      reviewRuntime.route.params.procurementId = "procurement-b";
      await nextTick();
      await flushPromises();

      const newRequest = bindings.confirmReviewReject({
        comment: "B 路由驳回",
        selfReviewReason: "",
        confirmationPassword: ""
      });
      const newInput = reviewRuntime.prepareReview.mock
        .calls[1]?.[0] as ReviewOperationInput;
      expect(bindings.actionBusy.value).toBe(true);

      oldPending.resolve({
        status: "ready",
        context: reviewContext(oldInput),
        preflight: reviewDetail()
      });
      await oldRequest;

      expect(bindings.actionBusy.value).toBe(true);
      expect(reviewRuntime.fetchDetail).toHaveBeenCalledTimes(1);

      newPending.resolve({
        status: "stale",
        context: reviewContext(newInput)
      });
      await newRequest;
      expect(bindings.actionBusy.value).toBe(false);
    } finally {
      scope.stop();
    }
  });

  it("does not let an old same-route result write messages or refresh after reload", async () => {
    const pending = deferred<unknown>();
    reviewRuntime.prepareReview.mockReturnValueOnce(pending.promise);
    const { bindings, scope } = setupReviewPage();

    try {
      const request = bindings.confirmReviewApprove({
        comment: "",
        selfReviewReason: "",
        confirmationPassword: ""
      });
      const input = reviewRuntime.prepareReview.mock
        .calls[0]?.[0] as ReviewOperationInput;

      reviewRuntime.fetchDetail.mockResolvedValueOnce(
        reviewDetail({
          expectedVersionId: "version-b",
          expectedApprovalInstanceId: "approval-b",
          expectedNodeIndex: 2
        })
      );
      await bindings.loadDetail();
      expect(bindings.actionBusy.value).toBe(true);

      pending.resolve({
        status: "ready",
        context: reviewContext(input),
        preflight: reviewDetail()
      });
      await request;

      expect(reviewRuntime.fetchDetail).toHaveBeenCalledTimes(1);
      expect(bindings.actionMessage.value).toBe("");
      expect(bindings.actionBusy.value).toBe(false);
    } finally {
      scope.stop();
    }
  });

  it("keeps one busy owner for overlapping clicks instead of latest-wins", async () => {
    const pending = deferred<unknown>();
    reviewRuntime.prepareReview.mockReturnValueOnce(pending.promise);
    const { bindings, scope } = setupReviewPage();

    try {
      const first = bindings.confirmReviewApprove({
        comment: "",
        selfReviewReason: "",
        confirmationPassword: ""
      });
      await bindings.confirmReviewApprove({
        comment: "",
        selfReviewReason: "",
        confirmationPassword: ""
      });

      expect(reviewRuntime.prepareReview).toHaveBeenCalledTimes(1);
      expect(bindings.actionBusy.value).toBe(true);
      expect(bindings.reviewError.value).toContain("正在");

      const input = reviewRuntime.prepareReview.mock
        .calls[0]?.[0] as ReviewOperationInput;
      pending.resolve({
        status: "stale",
        context: reviewContext(input)
      });
      await first;
      expect(bindings.actionBusy.value).toBe(false);
    } finally {
      scope.stop();
    }
  });

  it.each(["resolve", "reject"] as const)(
    "blocks overlapping opposite decision while an in-flight POST %s settles",
    async (settlement) => {
      const pending = deferred<unknown>();
      reviewRuntime.reviewDirect.mockReturnValueOnce(pending.promise);
      const { bindings, scope } = setupReviewPage();

      try {
        const first = bindings.confirmReviewApprove({
          comment: "",
          selfReviewReason: "",
          confirmationPassword: ""
        });
        await flushPromises();
        const input = reviewRuntime.prepareReview.mock
          .calls[0]?.[0] as ReviewOperationInput;
        expect(input.decision).toBe("approve");
        expect(reviewRuntime.reviewDirect).toHaveBeenCalledTimes(1);

        await bindings.confirmReviewReject({
          comment: "新的驳回原因",
          selfReviewReason: "",
          confirmationPassword: ""
        });
        expect(bindings.reviewError.value).toContain("正在");
        expect(reviewRuntime.prepareReview).toHaveBeenCalledTimes(1);
        expect(bindings.actionBusy.value).toBe(true);

        if (settlement === "resolve") {
          pending.resolve({});
        } else {
          pending.reject(new Error("旧审批网络失败"));
        }
        await first;

        expect(bindings.actionBusy.value).toBe(false);
        if (settlement === "resolve") {
          expect(bindings.actionMessage.value).toBe("采购审批已通过。");
        } else {
          expect(bindings.reviewError.value).toBe("旧审批网络失败");
        }
      } finally {
        scope.stop();
      }
    }
  );

  it("contains a synchronous wrapper throw in the inline review panel error", async () => {
    reviewRuntime.prepareReview.mockImplementationOnce(() => {
      throw new Error("同步创建请求失败");
    });
    const { bindings, scope } = setupReviewPage();

    try {
      await bindings.confirmReviewApprove({
        comment: "",
        selfReviewReason: "",
        confirmationPassword: ""
      });

      expect(bindings.reviewError.value).toBe("同步创建请求失败");
      expect(bindings.actionBusy.value).toBe(false);
    } finally {
      scope.stop();
    }
  });

  it("prevents an old same-coordinate instance from POSTing after unmount and remount", async () => {
    const freshDetail = deferred<void>();
    reviewRuntime.prepareReview.mockImplementationOnce(
      async (input: ReviewOperationInput) => {
        const context = reviewContext(input);
        await freshDetail.promise;
        if (!input.isCurrent(context)) return { status: "stale", context };
        return { status: "ready", context, preflight: reviewDetail() };
      }
    );
    const oldPage = setupReviewPage();
    const oldRequest = oldPage.bindings.confirmReviewApprove({
      comment: "",
      selfReviewReason: "",
      confirmationPassword: ""
    });
    const oldContext = reviewContext(
      reviewRuntime.prepareReview.mock.calls[0]?.[0] as ReviewOperationInput
    );

    reviewRuntime.beforeUnmountCallbacks[0]?.();
    oldPage.scope.stop();

    const newPage = setupReviewPage();
    try {
      expect(
        (
          reviewRuntime.prepareReview.mock.calls[0]?.[0] as ReviewOperationInput
        ).isCurrent(oldContext)
      ).toBe(false);

      freshDetail.resolve();
      await oldRequest;

      expect(reviewRuntime.reviewDirect).not.toHaveBeenCalled();
      expect(newPage.bindings.actionBusy.value).toBe(false);
    } finally {
      reviewRuntime.beforeUnmountCallbacks.at(-1)?.();
      newPage.scope.stop();
    }
  });
});

function setupReviewPage() {
  const page = setupPage();
  const detail = reviewDetail();
  page.bindings.detail.value = structuredClone(detail);
  page.bindings.spotProcurementCapability.value = detail;
  return page;
}

function setupPage() {
  setActiveStoreRegistry(createStoreRegistry());
  const scope = effectScope();
  const bindings = scope.run(() =>
    (
      SpotProcurementDetailPage as unknown as {
        setup: (
          props: Record<string, never>,
          context: { expose: () => void }
        ) => ProcurementDetailPageBindings;
      }
    ).setup({}, { expose: () => undefined })
  );
  if (!bindings) throw new Error("spot procurement detail setup failed");
  return { bindings, scope };
}

function reviewContext(input: ReviewOperationInput): ReviewOperationContext {
  return Object.freeze({
    ownerScope: input.ownerScope,
    routeGeneration: input.routeGeneration,
    detailEpoch: input.detailEpoch,
    dialogGeneration: input.dialogGeneration,
    operationId: input.operationId,
    procurementId: input.procurementId,
    expectedVersionId: input.expectedVersionId,
    expectedApprovalInstanceId: input.expectedApprovalInstanceId,
    expectedNodeIndex: input.expectedNodeIndex,
    decision: input.decision,
    ...(input.decision !== "approve" ? { comment: input.comment } : {})
  });
}

function reviewDetail(
  overrides: {
    actionEnabled?: boolean;
    requiresSelfReviewConfirmation?: boolean;
    procurementId?: string;
    expectedVersionId?: string;
    expectedApprovalInstanceId?: string;
    expectedNodeIndex?: number;
    reviewApprovalContext?: null;
  } = {}
) {
  const expectedVersionId = overrides.expectedVersionId ?? "version-a";
  const expectedApprovalInstanceId =
    overrides.expectedApprovalInstanceId ?? "approval-a";
  const expectedNodeIndex = overrides.expectedNodeIndex ?? 1;
  return {
    procurement: {
      id: overrides.procurementId ?? "procurement-a",
      code: "LXCG-001",
      updatedAt: "2026-07-31T00:00:00.000Z"
    },
    currentVersion: {
      id: expectedVersionId,
      reason: "现场补料"
    },
    reviewApprovalContext:
      overrides.reviewApprovalContext === null
        ? null
        : {
            expectedVersionId,
            expectedApprovalInstanceId,
            expectedNodeIndex
          },
    availableActions: [
      {
        key: "review_approval",
        label: "审批",
        kind: "primary",
        enabled: overrides.actionEnabled ?? true,
        requiresSelfReviewConfirmation: overrides.requiresSelfReviewConfirmation ?? false,
        disabledReason: null,
        requiredRoles: []
      }
    ]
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

async function flushPromises() {
  for (let index = 0; index < 8; index += 1) {
    await Promise.resolve();
  }
}
