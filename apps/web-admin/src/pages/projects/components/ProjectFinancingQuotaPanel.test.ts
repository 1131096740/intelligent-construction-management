import { effectScope, nextTick, reactive } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import ProjectFinancingQuotaPanel from "./ProjectFinancingQuotaPanel.vue";
import type {
  ExecuteProjectFinancingQuotaTerminationActionInput,
  ExecuteProjectFinancingQuotaReviewActionInput,
  ProjectFinancingQuotaReviewDecision,
  ProjectFinancingQuotaReviewExecutionState,
  ProjectFinancingQuotaReviewResult,
  ProjectFinancingQuotaTerminationExecutionState,
  ProjectFinancingQuotaTerminationResult,
  ProjectFinancingQuotaWorkbenchReadModel
} from "../../../api/project-financing-quota.api";

const quotaRuntime = vi.hoisted(() => ({
  beforeUnmount: vi.fn(),
  executeTermination: vi.fn(),
  executeReview: vi.fn(),
  fetchTermination: vi.fn(),
  fetchReview: vi.fn(),
  review: vi.fn(),
  terminate: vi.fn()
}));

vi.mock("vue", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue")>();
  return {
    ...original,
    onBeforeUnmount: quotaRuntime.beforeUnmount,
    useSSRContext: () => ({ modules: new Set<string>() })
  };
});

vi.mock("../../../api/project-financing-quota.api", async (importOriginal) => {
  const original = await importOriginal<
    typeof import("../../../api/project-financing-quota.api")
  >();
  return {
    ...original,
    executeProjectFinancingQuotaTerminationAction:
      quotaRuntime.executeTermination,
    executeProjectFinancingQuotaReviewAction: quotaRuntime.executeReview,
    fetchProjectFinancingQuotaTerminationCapability:
      quotaRuntime.fetchTermination,
    fetchProjectFinancingQuotaReviewCapability: quotaRuntime.fetchReview,
    reviewProjectFinancingQuotaWithPreflight: quotaRuntime.review
  };
});

type MutableValue<T> = { value: T };
type ReviewContext = {
  projectId: string;
  quotaId: string;
  projectGeneration: number;
  actionId: string;
  lifecycleToken: string;
  decision: ProjectFinancingQuotaReviewDecision;
  requiresSelfReviewConfirmation: boolean;
  isParallel: boolean;
  pendingDuties: Array<{
    nodeIndex: number;
    name: string;
    roleKeys: string[];
    requiresSelfReviewConfirmation: boolean;
  }>;
  expectedNodeIndex?: number;
};
type ReviewOperationContext = ReviewContext & { operationId: number };
type TerminationContext = {
  projectId: string;
  quotaId: string;
  projectGeneration: number;
  actionId: string;
  lifecycleToken: string;
  netUsedAmountCents: string;
  availableAmountCents: string;
};
type TerminationOperationContext = TerminationContext & { operationId: number };
type PanelBindings = {
  handleReviewDutyChange: (value: string | number | boolean) => void;
  openReview: (
    row: ProjectFinancingQuotaWorkbenchReadModel["rows"][number],
    decision: ProjectFinancingQuotaReviewDecision
  ) => Promise<void>;
  reviewContext: MutableValue<ReviewContext>;
  reviewError: MutableValue<string>;
  reviewForm: MutableValue<{
    comment: string;
    confirmationPassword: string;
    selfReviewReason: string;
  }>;
  reviewLaunchError: MutableValue<string>;
  reviewVisible: MutableValue<boolean>;
  submitApproveReview: () => Promise<unknown>;
  submitRejectReview: () => Promise<unknown>;
  openTermination: (
    row: ProjectFinancingQuotaWorkbenchReadModel["rows"][number]
  ) => Promise<void>;
  terminationContext: MutableValue<TerminationContext>;
  terminationError: MutableValue<string>;
  terminationForm: MutableValue<{
    reason: string;
    confirmationPassword: string;
  }>;
  terminationLaunchError: MutableValue<string>;
  terminationVisible: MutableValue<boolean>;
  cancelTermination: () => void;
  submitTermination: () => Promise<unknown>;
  activePendingQuota: MutableValue<ProjectFinancingQuotaWorkbenchReadModel["rows"][number] | null>;
  approvalProgressQuota: MutableValue<ProjectFinancingQuotaWorkbenchReadModel["rows"][number] | null>;
  approvalProgressVisible: MutableValue<boolean>;
  openApprovalProgress: (row: ProjectFinancingQuotaWorkbenchReadModel["rows"][number]) => void;
  closeApprovalProgress: () => void;
};

const reviewLifecycleToken = "a".repeat(64);
const nextReviewLifecycleToken = "b".repeat(64);
const terminationLifecycleToken = "c".repeat(64);
const nextTerminationLifecycleToken = "d".repeat(64);

function action(enabled = true) {
  return {
    key: "request_financing_quota",
    label: "申请垫资额度",
    kind: "primary",
    enabled,
    disabledReason: enabled ? null : "当前不可申请",
    requiredAction: "project.financing_quota.request",
    requiresFile: true
  };
}

function workbench(
  projectId: string,
  rows: ProjectFinancingQuotaWorkbenchReadModel["rows"] = []
): ProjectFinancingQuotaWorkbenchReadModel {
  return {
    project: { id: projectId, code: "JGXM-001", name: "项目一" },
    policy: {
      allocationOrder: ["project_cash", "financing_quota"],
      userSelectable: false
    },
    summary: {
      quotaAmountCents: "0",
      netUsedAmountCents: "0",
      currentlyAvailableAmountCents: "0"
    },
    requestAction: action(),
    rows
  };
}

function reviewAction(
  enabled = true,
  requiresSelfReviewConfirmation = false
) {
  return {
    key: "review_financing_quota",
    label: "审批垫资额度",
    kind: "primary",
    enabled,
    disabledReason: enabled ? null : "当前不可审批",
    requiredAction: "project.financing_quota.approve",
    requiresPassword: true,
    requiresSelfReviewConfirmation
  };
}

function quotaRow(
  options: {
    enabled?: boolean;
    terminationEnabled?: boolean;
    lifecycleToken?: string;
    requiresSelfReviewConfirmation?: boolean;
    status?: "approval_pending" | "approved" | "rejected" | "terminated";
  } = {}
): ProjectFinancingQuotaWorkbenchReadModel["rows"][number] {
  const status = options.status ?? "approval_pending";
  return {
    id: "quota-1",
    amountCents: "5000000",
    reason: "阶段性垫资保障项目付款",
    validUntil: null,
    status,
    statusLabel: status === "approval_pending" ? "审批中" : status === "approved" ? "已批准" : "已终止",
    requestedByName: "财务主管甲",
    approvedByName: status === "approved" || status === "terminated" ? "董事长甲" : null,
    approvedAt: status === "approved" || status === "terminated" ? "2026-08-02T01:30:00.000Z" : null,
    terminatedAt: null,
    terminatedByName: null,
    terminationReason: null,
    createdAt: "2026-08-02T01:00:00.000Z",
    updatedAt: "2026-08-02T01:00:00.000Z",
    isExpired: false,
    netUsedAmountCents: "1200000",
    availableAmountCents: "3800000",
    currentApproval: {
      status: status === "approval_pending" ? "in_progress" : "approved",
      currentNodeIndex: status === "approval_pending" ? 0 : 2,
      currentNodeName: status === "approval_pending" ? "财务主管" : null
    },
    lifecycleToken: options.lifecycleToken ?? reviewLifecycleToken,
    reviewAction: reviewAction(
      options.enabled ?? true,
      options.requiresSelfReviewConfirmation ?? false
    ),
    terminateAction: {
      key: "terminate_financing_quota",
      label: "终止垫资额度",
      kind: "danger",
      enabled: options.terminationEnabled ?? false,
      disabledReason: options.terminationEnabled ? null : "当前不可终止",
      requiredAction: "project.financing_quota.terminate",
      requiresPassword: true
    },
    usageGroups: []
  };
}

function reviewCapability(
  projectId: string,
  row = quotaRow()
) {
  return {
    projectId,
    quotaId: row.id,
    status: row.status,
    lifecycleToken: row.lifecycleToken,
    reviewAction: row.reviewAction
  };
}

function terminationCapability(
  projectId: string,
  row = quotaRow({
    enabled: false,
    terminationEnabled: true,
    lifecycleToken: terminationLifecycleToken,
    status: "approved"
  })
) {
  return {
    projectId,
    quotaId: row.id,
    status: row.status,
    lifecycleToken: row.lifecycleToken,
    terminateAction: row.terminateAction
  };
}

function reviewResult(projectId: string): ProjectFinancingQuotaReviewResult {
  return {
    receipt: {
      kind: "applied",
      actionId: "22222222-2222-4222-8222-222222222222",
      projectId,
      quotaId: "quota-1"
    },
    workbench: workbench(projectId, [quotaRow({
      enabled: false,
      lifecycleToken: nextReviewLifecycleToken
    })])
  };
}

function terminationResult(
  projectId: string
): ProjectFinancingQuotaTerminationResult {
  const terminated = quotaRow({
    enabled: false,
    terminationEnabled: false,
    lifecycleToken: nextTerminationLifecycleToken,
    status: "terminated"
  });
  terminated.usageGroups = [{
    executionType: "payment_reversal",
    executionId: "reversal-1",
    businessType: "payment_request",
    businessId: "payment-1",
    occurredAt: "2026-08-02T02:00:00.000Z",
    projectCashNetAmountCents: "1000",
    financingQuotaNetAmountCents: "-1000",
    currentQuotaDebitAmountCents: "0",
    currentQuotaCreditAmountCents: "1000",
    currentQuotaNetAmountCents: "-1000"
  }];
  return {
    receipt: {
      kind: "applied",
      actionId: "33333333-3333-4333-8333-333333333333",
      projectId,
      quotaId: "quota-1"
    },
    workbench: workbench(projectId, [terminated])
  };
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((accept) => {
    resolve = accept;
  });
  return { promise, resolve };
}

async function flushPromises() {
  for (let index = 0; index < 8; index += 1) {
    await Promise.resolve();
  }
}

function installReviewExecutorMock() {
  quotaRuntime.executeReview.mockImplementation((
    input: ExecuteProjectFinancingQuotaReviewActionInput<ReviewOperationContext>,
    state: ProjectFinancingQuotaReviewExecutionState<ReviewOperationContext>
  ) => {
    if (state.promise) return state.promise;
    const submission = input.capture(input.decision);
    if (!submission) {
      return Promise.resolve({ status: "not_started" as const });
    }
    const context = submission.context;
    const execution = Promise.resolve(quotaRuntime.review(
      submission.projectId,
      submission.quotaId,
      {
        decision: input.decision,
        confirmationPassword: submission.confirmationPassword,
        ...(submission.comment ? { comment: submission.comment } : {}),
        ...(submission.selfReviewReason
          ? { selfReviewReason: submission.selfReviewReason }
          : {}),
        requiresSelfReviewConfirmation:
          submission.requiresSelfReviewConfirmation,
        ...(submission.expectedNodeIndex !== undefined
          ? { expectedNodeIndex: submission.expectedNodeIndex }
          : {}),
        actionId: submission.actionId,
        lifecycleToken: submission.lifecycleToken,
        context,
        isCurrent: input.current
      },
      input.attemptState
    )).then(async (result: ProjectFinancingQuotaReviewResult) => {
      if (!input.current(context)) {
        return { status: "stale" as const, context };
      }
      await input.complete(context, result);
      return { status: "completed" as const, context, result };
    }).catch(async (error: unknown) => {
      await input.fail(context, error);
      return { status: "failed" as const, context };
    }).finally(() => {
      input.finish(context);
      if (state.promise === execution) state.promise = null;
    });
    state.promise = execution;
    return execution;
  });
}

function installTerminationExecutorMock() {
  quotaRuntime.executeTermination.mockImplementation((
    input: ExecuteProjectFinancingQuotaTerminationActionInput<TerminationOperationContext>,
    state: ProjectFinancingQuotaTerminationExecutionState<TerminationOperationContext>
  ) => {
    if (state.promise) return state.promise;
    const submission = input.capture();
    if (!submission) {
      return Promise.resolve({ status: "not_started" as const });
    }
    const context = submission.context;
    const execution = Promise.resolve(quotaRuntime.terminate(
      submission.projectId,
      submission.quotaId,
      {
        reason: submission.reason,
        confirmationPassword: submission.confirmationPassword,
        actionId: submission.actionId,
        lifecycleToken: submission.lifecycleToken,
        context,
        isCurrent: input.current
      },
      input.attemptState
    )).then(async (result: ProjectFinancingQuotaTerminationResult) => {
      if (!input.current(context)) {
        return { status: "stale" as const, context };
      }
      await input.complete(context, result);
      return { status: "completed" as const, context, result };
    }).catch(async (error: unknown) => {
      await input.fail(context, error);
      return { status: "failed" as const, context };
    }).finally(() => {
      input.finish(context);
      if (state.promise === execution) state.promise = null;
    });
    state.promise = execution;
    return execution;
  });
}

function setupPanel(projectId = "project-a") {
  const props = reactive({
    projectId,
    workbench: workbench(projectId)
  });
  const emit = vi.fn();
  const scope = effectScope();
  const bindings = scope.run(() =>
    (
      ProjectFinancingQuotaPanel as unknown as {
        setup: (
          panelProps: typeof props,
          context: { emit: typeof emit; expose: () => void }
        ) => PanelBindings;
      }
    ).setup(props, { emit, expose: () => undefined })
  );
  if (!bindings) throw new Error("financing quota panel setup failed");
  const invokeBeforeUnmount = () => {
    const callback = quotaRuntime.beforeUnmount.mock.calls.at(-1)?.[0];
    if (typeof callback !== "function") {
      throw new Error("financing quota unmount hook missing");
    }
    callback();
  };
  return { bindings, emit, invokeBeforeUnmount, props, scope };
}

describe("project financing quota F2 review panel", () => {
  beforeEach(() => {
    quotaRuntime.beforeUnmount.mockReset();
    quotaRuntime.executeTermination.mockReset();
    quotaRuntime.executeReview.mockReset();
    quotaRuntime.fetchTermination.mockReset();
    quotaRuntime.fetchReview.mockReset();
    quotaRuntime.review.mockReset();
    quotaRuntime.terminate.mockReset();
    installReviewExecutorMock();
    installTerminationExecutorMock();
  });

  it("opens from the exact fresh server action and emits only the authoritative review refresh", async () => {
    const row = quotaRow();
    quotaRuntime.fetchReview.mockResolvedValueOnce(
      reviewCapability("project-a", row)
    );
    quotaRuntime.review.mockResolvedValueOnce(reviewResult("project-a"));
    const { bindings, emit, scope } = setupPanel();

    await bindings.openReview(row, "approve");

    expect(bindings.reviewVisible.value).toBe(true);
    expect(bindings.reviewContext.value).toMatchObject({
      projectId: "project-a",
      quotaId: "quota-1",
      lifecycleToken: reviewLifecycleToken,
      decision: "approve",
      requiresSelfReviewConfirmation: false
    });
    expect(bindings.reviewContext.value.actionId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu
    );
    const actionId = bindings.reviewContext.value.actionId;
    bindings.reviewForm.value = {
      comment: "同意",
      confirmationPassword: "current-password",
      selfReviewReason: ""
    };

    await bindings.submitApproveReview();

    expect(quotaRuntime.review).toHaveBeenCalledWith(
      "project-a",
      "quota-1",
      expect.objectContaining({
        decision: "approve",
        actionId,
        lifecycleToken: reviewLifecycleToken,
        requiresSelfReviewConfirmation: false,
        confirmationPassword: "current-password"
      }),
      expect.any(Object)
    );
    expect(emit).toHaveBeenCalledWith("updated", expect.objectContaining({
      project: expect.objectContaining({ id: "project-a" })
    }));
    expect(bindings.reviewVisible.value).toBe(false);
    scope.stop();
  });

  it("requires the independent self-review explanation before calling the API", async () => {
    const row = quotaRow({ requiresSelfReviewConfirmation: true });
    quotaRuntime.fetchReview.mockResolvedValueOnce(
      reviewCapability("project-a", row)
    );
    const { bindings, scope } = setupPanel();

    await bindings.openReview(row, "approve");
    bindings.reviewForm.value = {
      comment: "同意",
      confirmationPassword: "current-password",
      selfReviewReason: ""
    };
    await bindings.submitApproveReview();

    expect(quotaRuntime.review).not.toHaveBeenCalled();
    expect(bindings.reviewError.value).toContain("本人独立复核说明");
    scope.stop();
  });

  it("does not submit when the literal review handler disagrees with the frozen dialog decision", async () => {
    const row = quotaRow();
    quotaRuntime.fetchReview.mockResolvedValueOnce(
      reviewCapability("project-a", row)
    );
    const { bindings, scope } = setupPanel();

    await bindings.openReview(row, "approve");
    bindings.reviewForm.value.confirmationPassword = "current-password";
    await bindings.submitRejectReview();

    expect(quotaRuntime.review).not.toHaveBeenCalled();
    expect(bindings.reviewError.value).toContain("审批上下文已失效");
    scope.stop();
  });

  it("delegates a double confirmation to one review execution", async () => {
    const row = quotaRow();
    const pending = deferred<ProjectFinancingQuotaReviewResult>();
    quotaRuntime.fetchReview.mockResolvedValueOnce(
      reviewCapability("project-a", row)
    );
    quotaRuntime.review.mockReturnValueOnce(pending.promise);
    const { bindings, scope } = setupPanel();

    await bindings.openReview(row, "approve");
    bindings.reviewForm.value.confirmationPassword = "current-password";
    const first = bindings.submitApproveReview();
    const second = bindings.submitApproveReview();

    expect(quotaRuntime.executeReview).toHaveBeenCalledTimes(2);
    expect(quotaRuntime.executeReview.mock.calls[1]?.[1]).toBe(
      quotaRuntime.executeReview.mock.calls[0]?.[1]
    );
    expect(quotaRuntime.executeReview.mock.results[1]?.value).toBe(
      quotaRuntime.executeReview.mock.results[0]?.value
    );
    expect(quotaRuntime.review).toHaveBeenCalledTimes(1);
    pending.resolve(reviewResult("project-a"));
    await Promise.all([first, second]);
    scope.stop();
  });

  it("reuses the same action id and lifecycle token after an unknown result", async () => {
    const row = quotaRow();
    quotaRuntime.fetchReview.mockResolvedValueOnce(
      reviewCapability("project-a", row)
    );
    quotaRuntime.review
      .mockRejectedValueOnce(new TypeError("network result unknown"))
      .mockResolvedValueOnce(reviewResult("project-a"));
    const { bindings, scope } = setupPanel();

    await bindings.openReview(row, "approve");
    bindings.reviewForm.value.confirmationPassword = "current-password";
    await bindings.submitApproveReview();
    await bindings.submitApproveReview();

    const firstInput = quotaRuntime.review.mock.calls[0]?.[2];
    const secondInput = quotaRuntime.review.mock.calls[1]?.[2];
    expect(secondInput.actionId).toBe(firstInput.actionId);
    expect(secondInput.lifecycleToken).toBe(firstInput.lifecycleToken);
    scope.stop();
  });

  it("does not publish a late review result after the project switches", async () => {
    const row = quotaRow();
    const pending = deferred<ProjectFinancingQuotaReviewResult>();
    quotaRuntime.fetchReview.mockResolvedValueOnce(
      reviewCapability("project-a", row)
    );
    quotaRuntime.review.mockReturnValueOnce(pending.promise);
    const { bindings, emit, props, scope } = setupPanel();

    await bindings.openReview(row, "approve");
    bindings.reviewForm.value.confirmationPassword = "current-password";
    const submission = bindings.submitApproveReview();
    const reviewInput = quotaRuntime.review.mock.calls[0]?.[2];
    props.projectId = "project-b";
    props.workbench = workbench("project-b");
    await nextTick();

    expect(reviewInput.isCurrent(reviewInput.context)).toBe(false);
    pending.resolve(reviewResult("project-a"));
    await submission;
    await flushPromises();

    expect(emit).not.toHaveBeenCalledWith("updated", expect.anything());
    expect(bindings.reviewVisible.value).toBe(false);
    scope.stop();
  });

  it("does not arm a review dialog from a late fresh read after the project switches", async () => {
    const row = quotaRow();
    const pending = deferred<ReturnType<typeof reviewCapability>>();
    quotaRuntime.fetchReview.mockReturnValueOnce(pending.promise);
    const { bindings, props, scope } = setupPanel();

    const opening = bindings.openReview(row, "approve");
    props.projectId = "project-b";
    props.workbench = workbench("project-b");
    await nextTick();
    pending.resolve(reviewCapability("project-a", row));
    await opening;
    await flushPromises();

    expect(bindings.reviewVisible.value).toBe(false);
    expect(bindings.reviewLaunchError.value).toBe("");
    scope.stop();
  });

  it("does not publish a late review result after unmount", async () => {
    const row = quotaRow();
    const pending = deferred<ProjectFinancingQuotaReviewResult>();
    quotaRuntime.fetchReview.mockResolvedValueOnce(
      reviewCapability("project-a", row)
    );
    quotaRuntime.review.mockReturnValueOnce(pending.promise);
    const { bindings, emit, invokeBeforeUnmount, scope } = setupPanel();

    await bindings.openReview(row, "reject");
    bindings.reviewForm.value.confirmationPassword = "current-password";
    const submission = bindings.submitRejectReview();
    const reviewInput = quotaRuntime.review.mock.calls[0]?.[2];
    invokeBeforeUnmount();

    expect(reviewInput.isCurrent(reviewInput.context)).toBe(false);
    pending.resolve(reviewResult("project-a"));
    await submission;
    await flushPromises();

    expect(emit).not.toHaveBeenCalledWith("updated", expect.anything());
    scope.stop();
  });

  it("fails closed when the fresh review action is no longer enabled", async () => {
    const localRow = quotaRow();
    quotaRuntime.fetchReview.mockResolvedValueOnce(
      reviewCapability("project-a", quotaRow({ enabled: false }))
    );
    const { bindings, scope } = setupPanel();

    await bindings.openReview(localRow, "approve");

    expect(bindings.reviewVisible.value).toBe(false);
    expect(bindings.reviewLaunchError.value).toContain("审批资格已变化");
    scope.stop();
  });
});

describe("project financing quota F3 termination panel", () => {
  beforeEach(() => {
    quotaRuntime.beforeUnmount.mockReset();
    quotaRuntime.executeTermination.mockReset();
    quotaRuntime.executeReview.mockReset();
    quotaRuntime.fetchTermination.mockReset();
    quotaRuntime.fetchReview.mockReset();
    quotaRuntime.review.mockReset();
    quotaRuntime.terminate.mockReset();
    installReviewExecutorMock();
    installTerminationExecutorMock();
  });

  it("opens from the exact fresh server action and emits the authoritative terminated workbench", async () => {
    const row = quotaRow({
      enabled: false,
      terminationEnabled: true,
      lifecycleToken: terminationLifecycleToken,
      status: "approved"
    });
    quotaRuntime.fetchTermination.mockResolvedValueOnce(
      terminationCapability("project-a", row)
    );
    quotaRuntime.terminate.mockResolvedValueOnce(
      terminationResult("project-a")
    );
    const { bindings, emit, scope } = setupPanel();

    await bindings.openTermination(row);

    expect(bindings.terminationVisible.value).toBe(true);
    expect(bindings.terminationContext.value).toMatchObject({
      projectId: "project-a",
      quotaId: "quota-1",
      lifecycleToken: terminationLifecycleToken,
      netUsedAmountCents: "1200000",
      availableAmountCents: "3800000"
    });
    expect(bindings.terminationContext.value.actionId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu
    );
    const actionId = bindings.terminationContext.value.actionId;
    bindings.terminationForm.value = {
      reason: "项目已具备自有资金",
      confirmationPassword: " current-password "
    };

    await bindings.submitTermination();

    expect(quotaRuntime.terminate).toHaveBeenCalledWith(
      "project-a",
      "quota-1",
      expect.objectContaining({
        reason: "项目已具备自有资金",
        confirmationPassword: " current-password ",
        actionId,
        lifecycleToken: terminationLifecycleToken
      }),
      expect.any(Object)
    );
    expect(emit).toHaveBeenCalledWith("updated", expect.objectContaining({
      project: expect.objectContaining({ id: "project-a" }),
      rows: [expect.objectContaining({
        status: "terminated",
        usageGroups: [expect.objectContaining({
          executionType: "payment_reversal"
        })]
      })]
    }));
    expect(bindings.terminationVisible.value).toBe(false);
    scope.stop();
  });

  it("fails closed when the fresh termination token drifts from the displayed amounts", async () => {
    const localRow = quotaRow({
      enabled: false,
      terminationEnabled: true,
      lifecycleToken: terminationLifecycleToken,
      status: "approved"
    });
    quotaRuntime.fetchTermination.mockResolvedValueOnce(
      terminationCapability("project-a", quotaRow({
        enabled: false,
        terminationEnabled: true,
        lifecycleToken: nextTerminationLifecycleToken,
        status: "approved"
      }))
    );
    const { bindings, scope } = setupPanel();

    await bindings.openTermination(localRow);

    expect(bindings.terminationVisible.value).toBe(false);
    expect(bindings.terminationLaunchError.value).toContain("终止资格已变化");
    expect(quotaRuntime.terminate).not.toHaveBeenCalled();
    scope.stop();
  });

  it("keeps review and termination dialogs mutually exclusive, including duplicate programmatic opens", async () => {
    const terminationRow = quotaRow({
      enabled: false,
      terminationEnabled: true,
      lifecycleToken: terminationLifecycleToken,
      status: "approved"
    });
    const reviewRow = quotaRow();
    quotaRuntime.fetchTermination.mockResolvedValueOnce(
      terminationCapability("project-a", terminationRow)
    );
    const terminationPanel = setupPanel();

    await terminationPanel.bindings.openTermination(terminationRow);
    await terminationPanel.bindings.openTermination(terminationRow);
    await terminationPanel.bindings.openReview(reviewRow, "approve");

    expect(quotaRuntime.fetchTermination).toHaveBeenCalledTimes(1);
    expect(quotaRuntime.fetchReview).not.toHaveBeenCalled();
    terminationPanel.scope.stop();

    quotaRuntime.fetchTermination.mockClear();
    quotaRuntime.fetchReview.mockResolvedValueOnce(
      reviewCapability("project-a", reviewRow)
    );
    const reviewPanel = setupPanel();

    await reviewPanel.bindings.openReview(reviewRow, "approve");
    await reviewPanel.bindings.openReview(reviewRow, "approve");
    await reviewPanel.bindings.openTermination(terminationRow);

    expect(quotaRuntime.fetchReview).toHaveBeenCalledTimes(1);
    expect(quotaRuntime.fetchTermination).not.toHaveBeenCalled();
    reviewPanel.scope.stop();
  });

  it("validates termination reason by Unicode code point before the executor", async () => {
    const row = quotaRow({
      enabled: false,
      terminationEnabled: true,
      lifecycleToken: terminationLifecycleToken,
      status: "approved"
    });
    quotaRuntime.fetchTermination.mockResolvedValueOnce(
      terminationCapability("project-a", row)
    );
    const { bindings, scope } = setupPanel();

    await bindings.openTermination(row);
    bindings.terminationForm.value = {
      reason: "😀".repeat(501),
      confirmationPassword: "current-password"
    };
    await bindings.submitTermination();

    expect(quotaRuntime.terminate).not.toHaveBeenCalled();
    expect(bindings.terminationError.value).toContain("500 个字符");
    scope.stop();
  });

  it("delegates a double confirmation to one termination execution", async () => {
    const row = quotaRow({
      enabled: false,
      terminationEnabled: true,
      lifecycleToken: terminationLifecycleToken,
      status: "approved"
    });
    const pending = deferred<ProjectFinancingQuotaTerminationResult>();
    quotaRuntime.fetchTermination.mockResolvedValueOnce(
      terminationCapability("project-a", row)
    );
    quotaRuntime.terminate.mockReturnValueOnce(pending.promise);
    const { bindings, scope } = setupPanel();

    await bindings.openTermination(row);
    bindings.terminationForm.value = {
      reason: "资金安排已调整",
      confirmationPassword: "current-password"
    };
    const first = bindings.submitTermination();
    const second = bindings.submitTermination();

    expect(quotaRuntime.executeTermination).toHaveBeenCalledTimes(2);
    expect(quotaRuntime.executeTermination.mock.calls[1]?.[1]).toBe(
      quotaRuntime.executeTermination.mock.calls[0]?.[1]
    );
    expect(quotaRuntime.executeTermination.mock.results[1]?.value).toBe(
      quotaRuntime.executeTermination.mock.results[0]?.value
    );
    expect(quotaRuntime.terminate).toHaveBeenCalledTimes(1);
    pending.resolve(terminationResult("project-a"));
    await Promise.all([first, second]);
    scope.stop();
  });

  it("keeps the frozen termination identity after an unknown result", async () => {
    const row = quotaRow({
      enabled: false,
      terminationEnabled: true,
      lifecycleToken: terminationLifecycleToken,
      status: "approved"
    });
    quotaRuntime.fetchTermination.mockResolvedValueOnce(
      terminationCapability("project-a", row)
    );
    quotaRuntime.terminate
      .mockRejectedValueOnce(new TypeError("network result unknown"))
      .mockResolvedValueOnce(terminationResult("project-a"));
    const { bindings, scope } = setupPanel();

    await bindings.openTermination(row);
    bindings.terminationForm.value = {
      reason: "资金安排已调整",
      confirmationPassword: "current-password"
    };
    await bindings.submitTermination();
    await bindings.submitTermination();

    const firstInput = quotaRuntime.terminate.mock.calls[0]?.[2];
    const secondInput = quotaRuntime.terminate.mock.calls[1]?.[2];
    expect(secondInput.actionId).toBe(firstInput.actionId);
    expect(secondInput.lifecycleToken).toBe(firstInput.lifecycleToken);
    scope.stop();
  });

  it("does not publish a late termination result after project switch, close, or unmount", async () => {
    const row = quotaRow({
      enabled: false,
      terminationEnabled: true,
      lifecycleToken: terminationLifecycleToken,
      status: "approved"
    });
    const pending = deferred<ProjectFinancingQuotaTerminationResult>();
    quotaRuntime.fetchTermination.mockResolvedValueOnce(
      terminationCapability("project-a", row)
    );
    quotaRuntime.terminate.mockReturnValueOnce(pending.promise);
    const { bindings, emit, invokeBeforeUnmount, props, scope } = setupPanel();

    await bindings.openTermination(row);
    bindings.terminationForm.value = {
      reason: "资金安排已调整",
      confirmationPassword: "current-password"
    };
    const submission = bindings.submitTermination();
    const terminationInput = quotaRuntime.terminate.mock.calls[0]?.[2];
    props.projectId = "project-b";
    props.workbench = workbench("project-b");
    await nextTick();
    invokeBeforeUnmount();

    expect(terminationInput.isCurrent(terminationInput.context)).toBe(false);
    pending.resolve(terminationResult("project-a"));
    await submission;
    await flushPromises();

    bindings.cancelTermination();
    expect(emit).not.toHaveBeenCalledWith("updated", expect.anything());
    expect(bindings.terminationVisible.value).toBe(false);
    scope.stop();
  });

  it("auto-selects active pending quota for inline flowchart and toggles per-row flowchart dialog cleanly", async () => {
    const approvedRow = { ...quotaRow({ status: "approved", enabled: false }), id: "quota-approved" };
    const pendingRow = { ...quotaRow({ status: "approval_pending", enabled: true }), id: "quota-pending" };
    const { bindings, props, scope } = setupPanel();

    props.workbench = workbench("project-a", [approvedRow, pendingRow]);
    await nextTick();
    expect(bindings.activePendingQuota.value?.id).toBe("quota-pending");
    expect(bindings.approvalProgressVisible.value).toBe(false);

    bindings.openApprovalProgress(approvedRow);
    expect(bindings.approvalProgressVisible.value).toBe(true);
    expect(bindings.approvalProgressQuota.value?.id).toBe("quota-approved");

    bindings.closeApprovalProgress();
    expect(bindings.approvalProgressVisible.value).toBe(false);
    expect(bindings.approvalProgressQuota.value).toBeNull();

    bindings.openApprovalProgress(pendingRow);
    expect(bindings.approvalProgressVisible.value).toBe(true);
    props.projectId = "project-b";
    props.workbench = workbench("project-b", [approvedRow]);
    await nextTick();
    expect(bindings.approvalProgressVisible.value).toBe(false);
    expect(bindings.activePendingQuota.value).toBeNull();
    scope.stop();
  });

  it("lets dual-role actors pick a parallel duty and forwards expectedNodeIndex", async () => {
    const row: ProjectFinancingQuotaWorkbenchReadModel["rows"][number] = {
      ...quotaRow({ enabled: true, requiresSelfReviewConfirmation: false }),
      currentApproval: {
        status: "in_progress",
        currentNodeIndex: 0,
        currentNodeName: "并联审批",
        isParallel: true,
        pendingDuties: [
          {
            nodeIndex: 0,
            name: "财务主管",
            roleKeys: ["finance_director"],
            requiresSelfReviewConfirmation: false
          },
          {
            nodeIndex: 1,
            name: "董事长/总经理",
            roleKeys: ["chairman", "general_manager"],
            requiresSelfReviewConfirmation: false
          }
        ]
      }
    };
    quotaRuntime.fetchReview.mockResolvedValueOnce(
      reviewCapability("project-a", row)
    );
    quotaRuntime.review.mockResolvedValueOnce(reviewResult("project-a"));
    const { bindings, scope } = setupPanel();

    await bindings.openReview(row, "approve");
    expect(bindings.reviewVisible.value).toBe(true);
    expect(bindings.reviewContext.value.isParallel).toBe(true);
    expect(bindings.reviewContext.value.expectedNodeIndex).toBe(0);

    bindings.handleReviewDutyChange(1);
    expect(bindings.reviewContext.value.expectedNodeIndex).toBe(1);

    bindings.reviewForm.value = {
      comment: "董事长并签同意",
      selfReviewReason: "",
      confirmationPassword: "current-password"
    };
    await bindings.submitApproveReview();

    expect(quotaRuntime.review).toHaveBeenCalledTimes(1);
    expect(quotaRuntime.review.mock.calls[0]?.[2]).toMatchObject({
      decision: "approve",
      expectedNodeIndex: 1,
      comment: "董事长并签同意"
    });
    scope.stop();
  });
});
