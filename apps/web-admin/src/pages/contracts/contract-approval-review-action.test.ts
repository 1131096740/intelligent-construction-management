import { readFileSync } from "node:fs";
import { effectScope, nextTick, reactive } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import MultiDutySmsStatusPanel from "../../components/MultiDutySmsStatusPanel.vue";
import { fetchMultiDutySms, retryMultiDutySms, type MultiDutySmsNotice } from "../../api/multi-duty-sms.api";
import ContractDetailPage from "./ContractDetailPage.vue";

const reviewRuntime = vi.hoisted(() => ({
  beforeUnmountCallbacks: [] as Array<() => void>,
  executeReview: vi.fn(),
  prepareReview: vi.fn(),
  fetchDetail: vi.fn(),
  postReview: vi.fn(),
  transferContractApproval: vi.fn(),
  delegateContractApproval: vi.fn(),
  handleActionErrorAndCheckStolen: vi.fn(),
  notifyActionCompleted: vi.fn(),
  route: { params: { contractId: "contract-a" }, query: {} }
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

vi.mock("../../auth/auth.store", () => ({
  useAuthStore: () => ({ user: { roleKeys: [] } })
}));

vi.mock("../../stores/continuous-approval.store", () => ({
  useContinuousApprovalStore: () => ({
    handleActionErrorAndCheckStolen: reviewRuntime.handleActionErrorAndCheckStolen,
    notifyActionCompleted: reviewRuntime.notifyActionCompleted
  })
}));

vi.mock("../../api/core-flow-read.api", async (importOriginal) => {
  const original = await importOriginal<
    typeof import("../../api/core-flow-read.api")
  >();
  return {
    ...original,
    executeContractApprovalReviewAction: reviewRuntime.executeReview,
    prepareContractApprovalReviewAction: reviewRuntime.prepareReview,
    fetchContractDetail: reviewRuntime.fetchDetail,
    transferContractApproval: reviewRuntime.transferContractApproval,
    delegateContractApproval: reviewRuntime.delegateContractApproval
  };
});

vi.mock("../../api/multi-duty-sms.api", () => ({ fetchMultiDutySms: vi.fn(), retryMultiDutySms: vi.fn() }));

reviewRuntime.route = reactive(reviewRuntime.route);

type MutableValue<T> = { value: T };
type ReviewDecision = "approve" | "reject";
type ReviewContext = {
  ownerScope: string;
  routeGeneration: number;
  detailEpoch: number;
  dialogGeneration: number;
  operationId: number;
  routeContractId: string;
  contractId: string;
  contractVersionId: string;
  expectedContractUpdatedAt: string;
  expectedApprovalInstanceId: string;
  expectedNodeIndex: number;
  expectedApprovalUpdatedAt: string;
  decision: ReviewDecision;
  requiresSelfReviewConfirmation: boolean;
  ownerContractRisk: ReturnType<typeof contractOwnerRisk> | null;
  ownerContractRiskConfirmed: boolean;
  comment?: string;
};
type PreparedReview =
  | { status: "ready"; context: ReviewContext; preflight: ReturnType<typeof contractDetail> }
  | { status: "stale"; context: ReviewContext };
type PrepareInput = ReviewContext & {
  isCurrent: (context: ReviewContext) => boolean;
};
type ExecuteInput = {
  decision: ReviewDecision;
  capture: (decision: ReviewDecision) => ReviewContext | null;
  preflight: (context: ReviewContext) => Promise<PreparedReview>;
  current: (context: ReviewContext, prepared: PreparedReview) => boolean;
  stale: (context: ReviewContext) => void | Promise<void>;
  complete: (context: ReviewContext, response: unknown) => void | Promise<void>;
  fail: (context: ReviewContext, error: unknown) => void | Promise<void>;
  finish: (context: ReviewContext) => void;
};
type InlineApprovalPayload = {
  comment: string;
  selfReviewReason: string;
  confirmationPassword: string;
};
type ContractPageBindings = {
  activeTab: MutableValue<string>;
  archiveActionBusy: MutableValue<string>;
  contractDetailVersionStatus: MutableValue<string | undefined>;
  isEffectiveContract: MutableValue<boolean>;
  requestContractApprovalFormDownload: () => void;
  archiveActionMessage: MutableValue<string>;
  clearContractActionTransientState: () => void;
  clearContractReviewInlineError: () => void;
  confirmContractReviewApprove: (payload: InlineApprovalPayload) => Promise<boolean>;
  confirmContractReviewReject: (payload: InlineApprovalPayload) => Promise<boolean>;
  confirmContractTransfer: () => Promise<boolean>;
  confirmContractDelegate: () => Promise<boolean>;
  contractApprovalPanelResetKey: MutableValue<string>;
  contractArchiveForm: {
    assignmentUserId: string;
    approvalComment: string;
    selfReviewReason: string;
    selfReviewPassword: string;
    ownerContractRiskConfirmed: boolean;
  };
  contractDetail: MutableValue<unknown>;
  contractLifecycleAvailableActionKeys: MutableValue<string[] | null>;
  contractReviewCapability: MutableValue<unknown>;
  contractReviewExtraValidationError: MutableValue<string>;
  contractReviewInlineError: MutableValue<string>;
  contractReviewInlineErrorCode: MutableValue<string | null>;
  handleContractApprovalFlowLoaded: (flow: {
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
    completeDecision: (outcome?: "succeeded" | "stolen") => void;
  } | null>;
  inlineApprovalSectionRef: MutableValue<HTMLElement | null>;
  reloadContractDetail: () => Promise<boolean>;
  scrollToContractApprovalPanel: () => Promise<void>;
  sensitiveAction: { visible: boolean; kind: string | null; error: string };
};

describe("contract approval review page ownership", () => {
  beforeEach(() => {
    reviewRuntime.route.params.contractId = "contract-a";
    reviewRuntime.beforeUnmountCallbacks.splice(0);
    reviewRuntime.executeReview.mockReset();
    reviewRuntime.prepareReview.mockReset();
    reviewRuntime.fetchDetail.mockReset();
    reviewRuntime.postReview.mockReset();
    reviewRuntime.transferContractApproval.mockReset();
    reviewRuntime.delegateContractApproval.mockReset();
    reviewRuntime.handleActionErrorAndCheckStolen.mockReset();
    reviewRuntime.notifyActionCompleted.mockReset();
    reviewRuntime.notifyActionCompleted.mockResolvedValue(undefined);
    reviewRuntime.handleActionErrorAndCheckStolen.mockImplementation(async (err: unknown) => ({
      handledAsStolen: false,
      errorMessage: err instanceof Error ? err.message : "审批操作失败"
    }));
    reviewRuntime.fetchDetail.mockResolvedValue(contractDetail({ actionEnabled: false }));
    reviewRuntime.prepareReview.mockImplementation((input: PrepareInput) => {
      const context = reviewContext(input);
      return Promise.resolve(
        input.isCurrent(context)
          ? { status: "ready", context, preflight: contractDetail() }
          : { status: "stale", context }
      );
    });
    reviewRuntime.executeReview.mockImplementation(async (input: ExecuteInput) => {
      const context = input.capture(input.decision);
      if (!context) return { status: "not_started" };
      try {
        const prepared = await input.preflight(context);
        if (!input.current(context, prepared)) {
          await input.stale(context);
          return { status: "stale", context };
        }
        const response = await reviewRuntime.postReview(context);
        if (!input.current(context, prepared)) {
          await input.stale(context);
          return { status: "stale", context };
        }
        await input.complete(context, response);
        return { status: "completed", context, response };
      } catch (error) {
        await input.fail(context, error);
        return { status: "failed", context, error };
      } finally {
        input.finish(context);
      }
    });
  });

  it("submits inline only from the raw capability and exact four-coordinate context", async () => {
    reviewRuntime.postReview.mockResolvedValue({ id: "approved" });
    const { bindings, scope } = setupPage();
    const authoritative = contractDetail();
    const view = structuredClone(authoritative);
    view.availableActions[0]!.enabled = false;
    bindings.contractDetail.value = view;
    bindings.contractLifecycleAvailableActionKeys.value = authoritative.availableActionKeys;
    bindings.contractReviewCapability.value = authoritative;

    try {
      await expect(
        bindings.confirmContractReviewApprove({
          comment: "",
          selfReviewReason: "",
          confirmationPassword: ""
        })
      ).resolves.toBe(true);
      expect(bindings.sensitiveAction.visible).toBe(false);
      expect(reviewRuntime.postReview).toHaveBeenCalledTimes(1);

      reviewRuntime.postReview.mockClear();
      bindings.contractReviewCapability.value = contractDetail({ actionEnabled: false });
      view.availableActions[0]!.enabled = true;
      await expect(
        bindings.confirmContractReviewReject({
          comment: "依据不足",
          selfReviewReason: "",
          confirmationPassword: ""
        })
      ).resolves.toBe(false);
      expect(reviewRuntime.postReview).not.toHaveBeenCalled();
      expect(bindings.contractReviewInlineError.value).toContain("合同审批资格或审批坐标已变化");

      bindings.contractReviewCapability.value = contractDetail({ reviewApprovalContext: null });
      await expect(
        bindings.confirmContractReviewApprove({
          comment: "",
          selfReviewReason: "",
          confirmationPassword: ""
        })
      ).resolves.toBe(false);
      expect(reviewRuntime.postReview).not.toHaveBeenCalled();
    } finally {
      scope.stop();
    }
  });

  it("shares one promise across double confirm and performs one POST", async () => {
    const pending = deferred<PreparedReview>();
    reviewRuntime.prepareReview.mockReturnValueOnce(pending.promise);
    reviewRuntime.postReview.mockResolvedValue({ id: "approved" });
    const { bindings, scope } = setupReviewPage();

    try {
      const first = bindings.confirmContractReviewApprove({
        comment: "",
        selfReviewReason: "",
        confirmationPassword: ""
      });
      const second = bindings.confirmContractReviewApprove({
        comment: "",
        selfReviewReason: "",
        confirmationPassword: ""
      });
      expect(first).toBe(second);
      expect(reviewRuntime.executeReview).toHaveBeenCalledTimes(1);
      expect(bindings.archiveActionBusy.value).toBe("reviewApproval");

      const prepareInput = reviewRuntime.prepareReview.mock.calls[0]?.[0] as PrepareInput;
      pending.resolve({
        status: "ready",
        context: reviewContext(prepareInput),
        preflight: contractDetail()
      });
      await Promise.all([first, second]);

      expect(reviewRuntime.postReview).toHaveBeenCalledTimes(1);
      expect(reviewRuntime.fetchDetail).toHaveBeenCalledTimes(1);
      expect(bindings.archiveActionBusy.value).toBe("");
      expect(bindings.archiveActionMessage.value).toContain("权威合同详情已刷新");
    } finally {
      scope.stop();
    }
  });

  it("invalidates an in-flight owner before POST after route cleanup", async () => {
    const pending = deferred<PreparedReview>();
    reviewRuntime.prepareReview.mockReturnValueOnce(pending.promise);
    const { bindings, scope } = setupReviewPage();

    try {
      bindings.contractArchiveForm.approvalComment = "合同依据不足";
      bindings.contractArchiveForm.ownerContractRiskConfirmed = true;
      const submission = bindings.confirmContractReviewReject({
        comment: "合同依据不足",
        selfReviewReason: "",
        confirmationPassword: ""
      });
      const prepareInput = reviewRuntime.prepareReview.mock.calls[0]?.[0] as PrepareInput;

      reviewRuntime.route.params.contractId = "contract-b";
      bindings.clearContractActionTransientState();
      expect(bindings.contractArchiveForm.ownerContractRiskConfirmed).toBe(false);
      pending.resolve({
        status: "ready",
        context: reviewContext(prepareInput),
        preflight: contractDetail()
      });
      await submission;

      expect(reviewRuntime.postReview).not.toHaveBeenCalled();
      expect(bindings.archiveActionBusy.value).toBe("");
    } finally {
      scope.stop();
    }
  });

  it("allows risk rejection without the approval-only confirmation", async () => {
    reviewRuntime.postReview.mockResolvedValue({ id: "rejected" });
    const { bindings, scope } = setupPage();
    const detail = contractDetail({ ownerContractRisk: contractOwnerRisk() });
    bindings.contractDetail.value = structuredClone(detail);
    bindings.contractLifecycleAvailableActionKeys.value = detail.availableActionKeys;
    bindings.contractReviewCapability.value = detail;

    try {
      bindings.contractArchiveForm.approvalComment = "业主主合同风险尚未解除";
      expect(bindings.contractArchiveForm.ownerContractRiskConfirmed).toBe(false);

      const completed = await bindings.confirmContractReviewReject({
        comment: "业主主合同风险尚未解除",
        selfReviewReason: "",
        confirmationPassword: ""
      });

      expect(completed).toBe(true);
      expect(reviewRuntime.postReview).toHaveBeenCalledTimes(1);
      expect(reviewRuntime.postReview).toHaveBeenCalledWith(expect.objectContaining({
        decision: "reject",
        ownerContractRiskConfirmed: false
      }));
    } finally {
      scope.stop();
    }
  });

  it("invalidates an approval confirmation when a same-route refresh changes risk", async () => {
    const pending = deferred<PreparedReview>();
    reviewRuntime.prepareReview.mockReturnValueOnce(pending.promise);
    const initial = contractDetail({ ownerContractRisk: contractOwnerRisk() });
    const changed = contractDetail({
      ownerContractRisk: contractOwnerRisk({
        downstreamContractAmountCents: "19000000",
        excessAmountCents: "19000000",
        message: "项目风险已变化"
      })
    });
    reviewRuntime.fetchDetail.mockResolvedValue(changed);
    const { bindings, scope } = setupPage();
    bindings.contractDetail.value = structuredClone(initial);
    bindings.contractLifecycleAvailableActionKeys.value = initial.availableActionKeys;
    bindings.contractReviewCapability.value = initial;

    try {
      bindings.contractArchiveForm.ownerContractRiskConfirmed = true;
      const submission = bindings.confirmContractReviewApprove({
        comment: "",
        selfReviewReason: "",
        confirmationPassword: ""
      });
      const prepareInput = reviewRuntime.prepareReview.mock.calls[0]?.[0] as PrepareInput;

      await expect(bindings.reloadContractDetail()).resolves.toBe(true);
      expect(bindings.contractArchiveForm.ownerContractRiskConfirmed).toBe(false);

      pending.resolve({
        status: "ready",
        context: reviewContext(prepareInput),
        preflight: initial
      });
      await expect(submission).resolves.toBe(false);

      // Without re-confirming the refreshed risk B, approval stays blocked.
      await expect(bindings.confirmContractReviewApprove({
        comment: "",
        selfReviewReason: "",
        confirmationPassword: ""
      })).resolves.toBe(false);

      expect(reviewRuntime.postReview).not.toHaveBeenCalled();
    } finally {
      scope.stop();
    }
  });

  it("pre-validates ownerContractRiskConfirmed via extraValidationError and exposes node-level resetKey + errorCode clearing", async () => {
    const { bindings, scope } = setupPage();
    const initial = contractDetail({ ownerContractRisk: contractOwnerRisk() });
    bindings.contractDetail.value = structuredClone(initial);
    bindings.contractLifecycleAvailableActionKeys.value = initial.availableActionKeys;
    bindings.contractReviewCapability.value = initial;

    try {
      expect(bindings.contractReviewExtraValidationError.value).toContain("业主主合同");
      bindings.contractArchiveForm.ownerContractRiskConfirmed = true;
      expect(bindings.contractReviewExtraValidationError.value).toBe("");

      const keyNode1 = bindings.contractApprovalPanelResetKey.value;
      expect(keyNode1).toContain("version-a");
      expect(keyNode1).toContain("approval-a");
      expect(keyNode1).toContain(":1:");

      const nextNodeDetail = contractDetail({ ownerContractRisk: contractOwnerRisk() });
      nextNodeDetail.reviewApprovalContext!.expectedNodeIndex = 2;
      bindings.contractReviewCapability.value = nextNodeDetail;
      expect(bindings.contractApprovalPanelResetKey.value).not.toBe(keyNode1);

      const passwordError = Object.assign(new Error("当前登录密码不正确"), {
        code: "INVALID_CONFIRMATION_PASSWORD"
      });
      reviewRuntime.postReview.mockRejectedValueOnce(passwordError);
      bindings.contractDetail.value = structuredClone(nextNodeDetail);
      bindings.contractArchiveForm.ownerContractRiskConfirmed = true;
      await bindings.confirmContractReviewApprove({
        comment: "",
        selfReviewReason: "",
        confirmationPassword: ""
      });
      expect(bindings.contractReviewInlineErrorCode.value).toBe("INVALID_CONFIRMATION_PASSWORD");
      bindings.clearContractReviewInlineError();
      expect(bindings.contractReviewInlineError.value).toBe("");
      expect(bindings.contractReviewInlineErrorCode.value).toBeNull();
    } finally {
      scope.stop();
    }
  });

  it("clears plaintext password, invokes completeDecision, and reloads detail on stolen approval, transfer, and delegate", async () => {
    const { bindings, scope } = setupReviewPage();
    const panelApi = { reset: vi.fn(), completeDecision: vi.fn() };
    bindings.inlineApprovalPanelRef.value = panelApi;

    try {
      // 1. Stolen approval error clears password, calls completeDecision('stolen'), and reloads detail
      bindings.contractArchiveForm.approvalComment = "待提交意见";
      bindings.contractArchiveForm.selfReviewReason = "本人复核";
      bindings.contractArchiveForm.selfReviewPassword = "secret-password";
      reviewRuntime.postReview.mockRejectedValueOnce(new Error("409 conflict"));
      reviewRuntime.handleActionErrorAndCheckStolen.mockResolvedValueOnce({
        handledAsStolen: true,
        errorMessage: "该节点已被其他人处理"
      });

      await bindings.confirmContractReviewApprove({
        comment: "待提交意见",
        selfReviewReason: "本人复核",
        confirmationPassword: "secret-password"
      });
      expect(panelApi.completeDecision).toHaveBeenCalledWith("stolen");
      expect(bindings.contractArchiveForm.selfReviewPassword).toBe("");
      expect(bindings.contractArchiveForm.selfReviewReason).toBe("");
      expect(bindings.contractArchiveForm.approvalComment).toBe("");
      expect(reviewRuntime.fetchDetail).toHaveBeenCalledTimes(1);

      // 2. Delegate success clears residual plaintext password & closes panel via completeDecision('succeeded')
      panelApi.completeDecision.mockClear();
      reviewRuntime.fetchDetail.mockClear();
      const delegatable = {
        ...contractDetail(),
        availableActionKeys: ["review_approval", "delegate_approval", "transfer_approval"]
      };
      bindings.contractDetail.value = structuredClone(delegatable);
      bindings.contractLifecycleAvailableActionKeys.value = delegatable.availableActionKeys;
      bindings.contractReviewCapability.value = delegatable;
      bindings.contractArchiveForm.assignmentUserId = "user-2";
      bindings.contractArchiveForm.selfReviewPassword = "residual-delegate-pwd";
      bindings.contractArchiveForm.selfReviewReason = "委托前草稿";
      reviewRuntime.fetchDetail.mockResolvedValue(delegatable);
      reviewRuntime.delegateContractApproval.mockResolvedValueOnce({ ok: true });

      await expect(bindings.confirmContractDelegate()).resolves.toBe(true);
      expect(panelApi.completeDecision).toHaveBeenCalledWith("succeeded");
      expect(bindings.contractArchiveForm.selfReviewPassword).toBe("");
      expect(bindings.contractArchiveForm.selfReviewReason).toBe("");

      // 3. Transfer 409 stolen clears password, calls completeDecision('stolen'), and reloads detail
      panelApi.completeDecision.mockClear();
      reviewRuntime.fetchDetail.mockClear();
      reviewRuntime.fetchDetail.mockResolvedValue(delegatable);
      bindings.contractArchiveForm.assignmentUserId = "user-3";
      bindings.contractArchiveForm.selfReviewPassword = "residual-transfer-pwd";
      reviewRuntime.transferContractApproval.mockRejectedValueOnce(new Error("409 stolen"));
      reviewRuntime.handleActionErrorAndCheckStolen.mockResolvedValueOnce({
        handledAsStolen: true,
        errorMessage: "审批已流转"
      });

      await expect(bindings.confirmContractTransfer()).resolves.toBe(true);
      expect(panelApi.completeDecision).toHaveBeenCalledWith("stolen");
      expect(bindings.contractArchiveForm.selfReviewPassword).toBe("");
      // 1 call in transferContractApprovalWithCapability + 1 reloadContractDetail() after stolen
      expect(reviewRuntime.fetchDetail).toHaveBeenCalledTimes(2);
    } finally {
      scope.stop();
    }
  });

  it("scrolls sticky bar to start without focusing textarea, wires hiddenByTarget, and deduplicates @loaded anti-zombie reloads", async () => {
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
      getElementById: vi.fn((id: string) => (id === "contract-inline-approval-panel" ? fakePanel : null))
    });

    try {
      bindings.activeTab.value = "overview";
      bindings.inlineApprovalSectionRef.value = fakePanel;
      await bindings.scrollToContractApprovalPanel();
      await nextTick();
      expect(bindings.activeTab.value).toBe("process");
      expect(scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "start" });
      expect(containerFocus).toHaveBeenCalledWith({ preventScroll: true });
      expect(textareaFocus).not.toHaveBeenCalled();

      // @loaded dedup anti-zombie reload
      reviewRuntime.fetchDetail.mockClear();
      const withdrawnFlow = {
        id: "approval-a",
        businessId: "version-a",
        status: "withdrawn",
        currentNodeIndex: 1,
        updatedAt: "2026-08-02T01:00:00.000Z",
        canHandle: false,
        history: []
      };
      bindings.handleContractApprovalFlowLoaded(withdrawnFlow);
      bindings.handleContractApprovalFlowLoaded(withdrawnFlow);
      await nextTick();
      expect(reviewRuntime.fetchDetail).toHaveBeenCalledTimes(1);

      // Verify template bindings for hiddenByTarget, extraValidationError, resetKey, clear-error, scroll-margin-top
      const source = readFileSync(new URL("./ContractDetailPage.vue", import.meta.url), "utf8");
      expect(source).toContain(':hidden-by-target="inlineApprovalInView"');
      expect(source).toContain(':extra-validation-error="contractReviewExtraValidationError"');
      expect(source).toContain(':reset-key="contractApprovalPanelResetKey"');
      expect(source).toContain('@clear-error="clearContractReviewInlineError"');
      expect(source).toContain("scroll-margin-top: calc(var(--jg-layout-header-height)");
    } finally {
      vi.stubGlobal("document", prevDoc);
      scope.stop();
    }
  });
});

it("审批及盖章阶段可读取当前状态，归档生效后开放电子归档入口", () => {
  const { bindings, scope } = setupReviewPage();
  try {
    const detail = contractDetail();
    for (const status of ["in_approval", "approved_pending_seal", "seal_approved_pending_archive", "effective"]) {
      bindings.contractDetail.value = { ...detail, richBodyLifecycle: { status, counterpartySignedFiles: [] } };
      expect(bindings.contractDetailVersionStatus.value).toBe(status);
      expect(bindings.isEffectiveContract.value).toBe(status === "effective");
      if (status === "in_approval") {
        void bindings.requestContractApprovalFormDownload();
        expect(bindings.sensitiveAction.visible).toBe(false);
      }
    }
  } finally { scope.stop(); }
});

it("合同短信面板显示未配置状态，并只重发本账号明确失败的尝试", async () => {
  const scope = effectScope();
  const panel = scope.run(() => (MultiDutySmsStatusPanel as unknown as {
    setup(props: object, context: object): {
      refresh(): Promise<void>;
      retry(attemptId: string): Promise<void>;
      configured: MutableValue<boolean>;
      notices: MutableValue<MultiDutySmsNotice[]>;
    };
  }).setup({ domain: "contracts", businessId: "version-a", showEmpty: true }, { expose: vi.fn() }))!;
  try {
    vi.mocked(fetchMultiDutySms).mockResolvedValueOnce({ configured: false, notices: [] });
    await panel.refresh();
    expect(panel.configured.value).toBe(false);
    const failed = { attemptId: "failed-1", dutyName: "合同部主管", status: "failed" as const, canRetry: true };
    const accepted = { ...failed, attemptId: "accepted-1", status: "accepted" as const, canRetry: false };
    vi.mocked(fetchMultiDutySms).mockResolvedValueOnce({ configured: true, notices: [failed, accepted] });
    await panel.refresh();
    await panel.retry(accepted.attemptId);
    expect(retryMultiDutySms).not.toHaveBeenCalled();
    const queued = { ...failed, attemptId: "queued-1", status: "queued" as const, canRetry: false };
    vi.mocked(retryMultiDutySms).mockResolvedValueOnce(queued);
    await panel.retry(failed.attemptId);
    expect(retryMultiDutySms).toHaveBeenCalledWith("contracts", "version-a", failed.attemptId);
    expect(panel.notices.value).toEqual([queued, accepted]);
  } finally { scope.stop(); }
});

function setupReviewPage() {
  const page = setupPage();
  const detail = contractDetail();
  page.bindings.contractDetail.value = structuredClone(detail);
  page.bindings.contractLifecycleAvailableActionKeys.value = detail.availableActionKeys;
  page.bindings.contractReviewCapability.value = detail;
  return page;
}

function setupPage() {
  const scope = effectScope();
  const bindings = scope.run(() =>
    (
      ContractDetailPage as unknown as {
        setup: (
          props: Record<string, never>,
          context: { expose: () => void }
        ) => ContractPageBindings;
      }
    ).setup({}, { expose: () => undefined })
  );
  if (!bindings) throw new Error("contract detail setup failed");
  return { bindings, scope };
}

function contractDetail(
  overrides: {
    actionEnabled?: boolean;
    reviewApprovalContext?: null;
    ownerContractRisk?: ReturnType<typeof contractOwnerRisk>;
  } = {}
) {
  const expectedContractUpdatedAt = "2026-08-02T00:00:00.000Z";
  return {
    id: "contract-a",
    contractVersionId: "version-a",
    title: "合同 A",
    lifecycleUpdatedAt: expectedContractUpdatedAt,
    reviewApprovalContext: overrides.reviewApprovalContext === null
      ? null
      : {
          expectedContractUpdatedAt,
          expectedApprovalInstanceId: "approval-a",
          expectedNodeIndex: 1,
          expectedApprovalUpdatedAt: "2026-08-02T00:05:00.000Z"
        },
    availableActions: [{
      key: "review_approval",
      label: "处理合同审批",
      kind: "primary",
      enabled: overrides.actionEnabled ?? true,
      disabledReason: null,
      requiredRoles: [],
      requiresSelfReviewConfirmation: false
    }],
    availableActionKeys: overrides.actionEnabled === false
      ? []
      : ["review_approval"],
    ownerContractRisk: overrides.ownerContractRisk,
    meta: [],
    baseInfo: [],
    effectivenessSteps: [],
    paymentTermStages: [],
    settlementBlockMessage: "",
    settlementPayment: { summary: [], settlementRows: [], paymentRows: [], calculationNote: "" },
    archiveFiles: [],
    formalFiles: [],
    sealTask: null,
    signingMaterialChangeContext: null,
    approvalTimeline: [],
    lifecycleKind: "formal_record",
    lifecycleBlockers: [],
    draftRevision: 1,
    primaryAction: "review_approval",
    disabledReasons: [],
    chainLinks: [],
    changeVersions: []
  };
}

function contractOwnerRisk(
  overrides: Partial<{
    status: "clear" | "missing_owner_contract" | "exceeds_owner_contract";
    ownerContractAmountCents: string;
    downstreamContractAmountCents: string;
    excessAmountCents: string;
    message: string;
    requiresExplicitConfirmation: boolean;
  }> = {}
) {
  return {
    status: "missing_owner_contract" as const,
    ownerContractAmountCents: "0",
    downstreamContractAmountCents: "18000000",
    excessAmountCents: "18000000",
    message: "项目尚未登记生效业主主合同",
    requiresExplicitConfirmation: true,
    ...overrides
  };
}

function reviewContext(input: PrepareInput): ReviewContext {
  const { isCurrent, ...context } = input;
  void isCurrent;
  return Object.freeze(context);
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
