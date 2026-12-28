import { effectScope, nextTick, reactive, type Ref } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OutboundLoanRecord, OutboundLoanWriteOffRecord } from "../../api/outbound-loan.api";
import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { useContinuousApprovalStore } from "../../stores/continuous-approval.store";

const runtime = vi.hoisted(() => ({
  route: {
    params: { id: "ol-1" } as Record<string, string>,
    query: {} as Record<string, string>,
    fullPath: "/借款总台账/对外出借/ol-1"
  },
  mounted: [] as Array<() => unknown>,
  beforeUnmount: [] as Array<() => unknown>,
  fetchLoanDetail: vi.fn(),
  fetchLoanWriteOffs: vi.fn(),
  fetchLoanOptions: vi.fn(),
  actLoanApproval: vi.fn(),
  fetchWriteOffDetail: vi.fn(),
  fetchWriteOffOptions: vi.fn(),
  actWriteOffApproval: vi.fn(),
  downloadFile: vi.fn(),
  toastSuccess: vi.fn()
}));

vi.mock("vue", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue")>();
  return {
    ...original,
    onMounted: (fn: () => unknown) => {
      runtime.mounted.push(fn);
    },
    onBeforeUnmount: (fn: () => unknown) => {
      runtime.beforeUnmount.push(fn);
    },
    useSSRContext: () => ({ modules: new Set<string>() })
  };
});

vi.mock("vue-router", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue-router")>();
  return {
    ...original,
    useRoute: () => runtime.route,
    useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
    onBeforeRouteLeave: () => undefined,
    onBeforeRouteUpdate: () => undefined
  };
});

vi.mock("../../auth/auth.store", () => ({
  useAuthStore: () => ({
    user: {
      id: "u-director-1",
      name: "财务主管",
      globalRoleKeys: ["finance_director"],
      roleKeys: ["finance_director"]
    }
  })
}));

vi.mock("../../lib/feedback-toast", () => ({
  toastSuccess: runtime.toastSuccess,
  toastError: vi.fn(),
  toastWarning: vi.fn()
}));

vi.mock("./outbound-loan-file-download", () => ({
  downloadOutboundLoanFileWithCapability: runtime.downloadFile
}));

vi.mock("../../api/outbound-loan.api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/outbound-loan.api")>()),
  fetchOutboundLoanDetail: runtime.fetchLoanDetail,
  fetchOutboundLoanWriteOffs: runtime.fetchLoanWriteOffs,
  fetchOutboundLoanOptions: runtime.fetchLoanOptions,
  actOutboundLoanApproval: runtime.actLoanApproval,
  fetchOutboundLoanWriteOffDetail: runtime.fetchWriteOffDetail,
  fetchOutboundLoanWriteOffOptions: runtime.fetchWriteOffOptions,
  actOutboundLoanWriteOffApproval: runtime.actWriteOffApproval
}));

import OutboundLoanApprovalPanel, {
  type OutboundLoanApprovalSubmitPayload
} from "./components/OutboundLoanApprovalPanel.vue";
import OutboundLoanDetailPage from "./OutboundLoanDetailPage.vue";
import OutboundLoanWriteOffDetailPage from "./OutboundLoanWriteOffDetailPage.vue";

type PanelBindings = {
  form: {
    reason: string;
    selfReviewReason: string;
    confirmationPassword: string;
    withdrawReason: string;
  };
  selectedNodeIndex: Ref<number | undefined>;
  localError: Ref<string>;
  dialogError: Ref<string>;
  dialogAlertMessage: Ref<string>;
  selfReviewReasonError: Ref<string>;
  selfReviewPasswordError: Ref<string>;
  selfReviewDialogVisible: Ref<boolean>;
  selfReviewPasswordInputKey: Ref<number>;
  rejectDialogVisible: Ref<boolean>;
  returnToPreviousDialogVisible: Ref<boolean>;
  withdrawDialogVisible: Ref<boolean>;
  dialogReasonDraft: Ref<string>;
  resolvedApproveButtonLabel: Ref<string>;
  openSelfReviewApproveDialog: () => void;
  confirmSelfReviewApprove: () => void;
  handleSelfReviewDialogVisibleChange: (v: boolean) => void;
  submitApprove: () => void;
  openRejectDialog: () => void;
  submitReject: () => void;
  handleRejectDialogVisibleChange: (v: boolean) => void;
  openReturnToPreviousDialog: () => void;
  submitReturnToPrevious: () => void;
  handleReturnToPreviousDialogVisibleChange: (v: boolean) => void;
  completeDecision: (outcome?: "succeeded" | "stolen") => void;
};

function makeLoan(overrides: Partial<OutboundLoanRecord> = {}): OutboundLoanRecord {
  return {
    id: "ol-1",
    code: "OL-20261228-001",
    entryMode: "approval",
    status: "approval_pending",
    statusLabel: "审批中",
    revision: 1,
    counterpartyKey: "person:ol-1",
    borrowerKind: "person",
    borrowerNameSnapshot: "张工",
    borrowerBusinessPartyId: null,
    borrowerUserId: null,
    projectId: null,
    projectNameSnapshot: null,
    amountYuan: "50000.0000",
    disbursedYuan: "0.0000",
    remainingToDisburseYuan: "50000.0000",
    expectedRepayOn: null,
    preferredFundingChannel: "company",
    reason: "周转借款",
    interestNote: null,
    note: null,
    evidenceFile: {
      id: "file-1",
      originalName: "借款协议.pdf",
      mimeType: "application/pdf",
      sizeBytes: 1024
    },
    approvalInstanceId: "inst-1",
    approvedAt: null,
    rejectedAt: null,
    withdrawnAt: null,
    disbursedOn: null,
    fundingChannel: null,
    fundingChannelLabel: null,
    openingTreatment: null,
    openingTreatmentLabel: null,
    anchorAsOfDate: null,
    accountId: null,
    scopeKey: null,
    accountNameSnapshot: null,
    companyEntityId: null,
    externalChannelLabel: null,
    evidenceReference: null,
    registrationId: null,
    reversalRegistrationId: null,
    createdBy: { id: "u-director-1", name: "财务主管" },
    confirmedAt: null,
    confirmedBy: null,
    reviewNote: null,
    returnedAt: null,
    returnedBy: null,
    returnReason: null,
    cancelledAt: null,
    cancelledBy: null,
    cancelReason: null,
    reversedAt: null,
    reversedBy: null,
    reversalReason: null,
    createdAt: "2026-12-28T01:00:00.000Z",
    updatedAt: "2026-12-28T01:00:00.000Z",
    backfillAllocations: [],
    attachedBankFee: null,
    disbursements: [],
    origins: [],
    overdue: { expectedRepayOn: null, asOfDate: "2026-12-28", isOverdue: false, overdueDays: 0 },
    borrowerRollingSummary: null,
    approvalDuties: [{ nodeIndex: 1, roleKeys: ["finance_director"], requiresSelfPassword: true }],
    canApprove: true,
    canWithdraw: true,
    canResubmitApproval: false,
    canDisburse: false,
    canConfirmBackfill: false,
    canReturnBackfill: false,
    canResubmitBackfill: false,
    canCancelBackfill: false,
    canReverseBackfill: false,
    backfillReversalBlockedReason: null,
    currentAccountRegistrationId: null,
    ...overrides
  };
}

function makeWriteOff(overrides: Partial<OutboundLoanWriteOffRecord> = {}): OutboundLoanWriteOffRecord {
  return {
    id: "wo-1",
    code: "WO-20261228-001",
    status: "approval_pending",
    statusLabel: "审批中",
    outboundLoanId: "ol-1",
    outboundLoanCode: "OL-20261228-001",
    originKind: "approved_disbursement",
    outboundLoanDisbursementId: "disb-1",
    outboundLoanDisbursementCode: "FK-1",
    counterpartyKey: "person:ol-1",
    borrowerKind: "person",
    borrowerName: "张工",
    projectId: null,
    projectName: null,
    lossAttributionScope: "company_daily_bad_debt_loss",
    fundingChannel: "company",
    fundingChannelLabel: "公司对公户",
    sourceCompanyEntityId: null,
    sourceCompanyEntityName: null,
    amountYuan: "10000.0000",
    reason: "失联",
    note: null,
    evidenceFileId: null,
    evidenceFile: null,
    approvalInstanceId: "inst-wo-1",
    operatingFactId: null,
    operatingImpactEntryId: null,
    requestedByUserId: "u-director-1",
    requestedBy: { id: "u-director-1", name: "财务主管" },
    approvedByUserId: null,
    approvedBy: null,
    approvedAt: null,
    rejectedAt: null,
    withdrawnAt: null,
    createdAt: "2026-12-28T01:00:00.000Z",
    updatedAt: "2026-12-28T01:00:00.000Z",
    approvalDuties: [{ nodeIndex: 1, roleKeys: ["finance_director"], requiresSelfPassword: true }],
    approvalLogs: [],
    canApprove: true,
    canWithdraw: true,
    canViewBorrowerLedger: true,
    ...overrides
  };
}

describe("OutboundLoanApprovalPanel & detail pages FSM regressions (#22 Bug 5)", () => {
  let scope: ReturnType<typeof effectScope>;

  beforeEach(() => {
    setActiveStoreRegistry(createStoreRegistry());
    runtime.mounted.length = 0;
    runtime.beforeUnmount.length = 0;
    runtime.route = reactive({
      params: { id: "ol-1" } as Record<string, string>,
      query: {} as Record<string, string>,
      fullPath: "/借款总台账/对外出借/ol-1"
    });
    runtime.fetchLoanDetail.mockReset();
    runtime.fetchLoanWriteOffs.mockReset().mockResolvedValue({ items: [] });
    runtime.fetchLoanOptions.mockReset().mockResolvedValue({ accounts: [] });
    runtime.actLoanApproval.mockReset();
    runtime.fetchWriteOffDetail.mockReset();
    runtime.fetchWriteOffOptions.mockReset().mockResolvedValue({ eligibleOrigins: [] });
    runtime.actWriteOffApproval.mockReset();
    runtime.downloadFile.mockReset();
    runtime.toastSuccess.mockReset();
    scope = effectScope();
  });

  afterEach(() => {
    scope.stop();
    vi.clearAllMocks();
  });

  it("self-review approve opens JgSelfReviewConfirmDialog, preserves inline approval comment alongside selfReviewReason, keeps dialog open on server error, and closes cleanly via completeDecision", async () => {
    const props = reactive({
      businessType: "outbound_loan" as const,
      businessId: "ol-1",
      approvalInstanceId: "inst-1",
      refreshKey: "ol-1:inst-1:approval_pending:1:1:1:1",
      canApprove: true,
      canWithdraw: true,
      approvalDuties: [{ nodeIndex: 1, roleKeys: ["finance_director"] as const, requiresSelfPassword: true }],
      busy: false,
      error: "",
      errorCode: null as string | null
    });
    const emitted: OutboundLoanApprovalSubmitPayload[] = [];
    const clearedErrors: number[] = [];
    const component = OutboundLoanApprovalPanel as unknown as {
      setup: (
        p: typeof props,
        ctx: { expose: () => void; emit: (ev: string, payload?: unknown) => void }
      ) => PanelBindings;
    };
    const bindings = scope.run(() =>
      component.setup(props, {
        expose() {},
        emit(ev, payload) {
          if (ev === "submit") emitted.push(payload as OutboundLoanApprovalSubmitPayload);
          if (ev === "clear-error") clearedErrors.push(1);
        }
      })
    )!;

    expect(bindings.resolvedApproveButtonLabel.value).toBe("自审并同意通过");

    // User types inline comment before opening self-review modal
    bindings.form.reason = "请按两个月期限归还";
    bindings.openSelfReviewApproveDialog();
    expect(bindings.selfReviewDialogVisible.value).toBe(true);

    // Missing selfReviewReason stays in dialog with field error
    bindings.confirmSelfReviewApprove();
    expect(bindings.selfReviewReasonError.value).toContain("自审原因");
    expect(emitted).toHaveLength(0);

    // Missing password stays in dialog with password error
    bindings.form.selfReviewReason = "本人兼任经办与当前审批岗位，复核无误";
    bindings.confirmSelfReviewApprove();
    expect(bindings.selfReviewPasswordError.value).toContain("登录密码");
    expect(emitted).toHaveLength(0);

    // Valid submit preserves BOTH inline comment and selfReviewReason, clears password immediately, and keeps dialog open while busy
    const prevKey = bindings.selfReviewPasswordInputKey.value;
    bindings.form.confirmationPassword = "wrong-password";
    bindings.confirmSelfReviewApprove();

    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toEqual({
      action: "approve",
      nodeIndex: 1,
      reason: "请按两个月期限归还（自审原因：本人兼任经办与当前审批岗位，复核无误）",
      confirmationPassword: "wrong-password"
    });
    expect(bindings.form.confirmationPassword).toBe("");
    expect(bindings.selfReviewPasswordInputKey.value).toBeGreaterThan(prevKey);
    expect(bindings.selfReviewDialogVisible.value).toBe(true);

    // While busy, attempting to close dialog is blocked
    props.busy = true;
    await nextTick();
    bindings.handleSelfReviewDialogVisibleChange(false);
    expect(bindings.selfReviewDialogVisible.value).toBe(true);

    // Backend rejects with password error -> dialog stays OPEN and preserves user inputs
    props.error = "当前密码不正确";
    props.errorCode = "INVALID_CURRENT_PASSWORD";
    props.busy = false;
    await nextTick();
    expect(bindings.selfReviewDialogVisible.value).toBe(true);
    expect(bindings.form.reason).toBe("请按两个月期限归还");
    expect(bindings.form.selfReviewReason).toBe("本人兼任经办与当前审批岗位，复核无误");

    // Cancel clears password & dismisses server error without losing selfReviewReason or inline reason
    bindings.handleSelfReviewDialogVisibleChange(false);
    expect(bindings.selfReviewDialogVisible.value).toBe(false);
    expect(clearedErrors.length).toBeGreaterThan(0);
    expect(bindings.form.reason).toBe("请按两个月期限归还");
    expect(bindings.form.selfReviewReason).toBe("本人兼任经办与当前审批岗位，复核无误");

    // Reopen, resubmit, and completeDecision("succeeded") closes and resets everything
    bindings.openSelfReviewApproveDialog();
    bindings.form.confirmationPassword = "good-password";
    bindings.confirmSelfReviewApprove();
    bindings.completeDecision("succeeded");
    expect(bindings.selfReviewDialogVisible.value).toBe(false);
    expect(bindings.form.reason).toBe("");
    expect(bindings.form.selfReviewReason).toBe("");
    expect(bindings.form.confirmationPassword).toBe("");
  });

  it("reject and return dialogs isolate drafts from inline form.reason, stay open on backend failure, and guard non-self-review approve when busy", async () => {
    const props = reactive({
      businessType: "outbound_loan" as const,
      businessId: "ol-2",
      approvalInstanceId: "inst-2",
      refreshKey: "ol-2:inst-2:approval_pending:1:0:0:0",
      canApprove: true,
      canWithdraw: false,
      approvalDuties: [
        { nodeIndex: 0, roleKeys: ["project_manager"] as const, requiresSelfPassword: false },
        { nodeIndex: 1, roleKeys: ["finance_director"] as const, requiresSelfPassword: true }
      ],
      busy: false,
      error: "",
      errorCode: null as string | null
    });
    const emitted: OutboundLoanApprovalSubmitPayload[] = [];
    const component = OutboundLoanApprovalPanel as unknown as {
      setup: (
        p: typeof props,
        ctx: { expose: () => void; emit: (ev: string, payload?: unknown) => void }
      ) => PanelBindings;
    };
    const bindings = scope.run(() =>
      component.setup(props, {
        expose() {},
        emit(ev, payload) {
          if (ev === "submit") emitted.push(payload as OutboundLoanApprovalSubmitPayload);
        }
      })
    )!;

    // Non-self-review approve blocks double submit when busy
    props.busy = true;
    bindings.submitApprove();
    expect(emitted).toHaveLength(0);
    props.busy = false;

    // User writes inline comment, opens reject dialog, edits dialog draft, cancels -> inline form.reason is NEVER wiped!
    bindings.form.reason = "页内保留意见";
    bindings.openRejectDialog();
    expect(bindings.dialogReasonDraft.value).toBe("页内保留意见");
    bindings.dialogReasonDraft.value = "临时驳回草稿";
    bindings.handleRejectDialogVisibleChange(false);
    expect(bindings.rejectDialogVisible.value).toBe(false);
    expect(bindings.dialogReasonDraft.value).toBe("");
    expect(bindings.form.reason).toBe("页内保留意见");

    // Reopen reject dialog, submit -> stays open while busy and on server failure keeps draft intact + shows error in dialog
    bindings.openRejectDialog();
    bindings.dialogReasonDraft.value = "金额与协议不符";
    bindings.submitReject();
    expect(emitted).toHaveLength(1);
    expect(bindings.rejectDialogVisible.value).toBe(true);

    props.busy = true;
    await nextTick();
    bindings.handleRejectDialogVisibleChange(false);
    expect(bindings.rejectDialogVisible.value).toBe(true);

    props.error = "网络请求超时，请重试";
    props.busy = false;
    await nextTick();
    expect(bindings.rejectDialogVisible.value).toBe(true);
    expect(bindings.dialogReasonDraft.value).toBe("金额与协议不符");
    expect(bindings.dialogAlertMessage.value).toContain("网络请求超时");

    // Switching duty clears localError, dialogError, and plaintext password
    bindings.localError.value = "旧职责提示";
    bindings.form.confirmationPassword = "stale-secret";
    bindings.selectedNodeIndex.value = 1;
    await nextTick();
    expect(bindings.localError.value).toBe("");
    expect(bindings.dialogError.value).toBe("");
    expect(bindings.form.confirmationPassword).toBe("");
    expect(bindings.rejectDialogVisible.value).toBe(false);
  });

  it("OutboundLoanDetailPage decouples approvalError from actionError, keeps refreshKey stable across revision-only updates, and reloads on handledAsStolen", async () => {
    const loan = makeLoan({ revision: 1 });
    runtime.fetchLoanDetail.mockResolvedValue(loan);
    runtime.downloadFile.mockRejectedValueOnce(new Error("下载失败"));
    runtime.actLoanApproval.mockRejectedValueOnce(
      Object.assign(new Error("当前密码不正确"), { code: "INVALID_CURRENT_PASSWORD" })
    );

    const component = OutboundLoanDetailPage as unknown as {
      setup: (p: object, ctx: { expose: () => void }) => {
        detail: Ref<OutboundLoanRecord | null>;
        actionError: Ref<string>;
        approvalError: Ref<string>;
        approvalErrorCode: Ref<string | null>;
        approvalRefreshKey: Ref<string>;
        downloadLoanFile: (file: NonNullable<OutboundLoanRecord["evidenceFile"]>, reason: string) => Promise<void>;
        handleApprovalSubmit: (payload: OutboundLoanApprovalSubmitPayload) => Promise<void>;
      };
    };
    const vm = scope.run(() => component.setup({}, { expose() {} }))!;
    for (const hook of runtime.mounted) {
      await hook();
    }

    const keyBeforeRevisionBump = vm.approvalRefreshKey.value;
    vm.detail.value = { ...loan, revision: 99, updatedAt: "2026-12-28T05:00:00.000Z" };
    await nextTick();
    expect(vm.approvalRefreshKey.value).toBe(keyBeforeRevisionBump);

    // Non-approval download error writes actionError ONLY, never approvalError
    await vm.downloadLoanFile(loan.evidenceFile!, "测试下载");
    expect(vm.actionError.value).toContain("下载失败");
    expect(vm.approvalError.value).toBe("");

    // Approval error writes approvalError + approvalErrorCode ONLY, leaving actionError separate
    await vm.handleApprovalSubmit({ action: "approve", nodeIndex: 1, reason: "自审原因", confirmationPassword: "bad" });
    expect(vm.approvalError.value).toContain("密码");
    expect(vm.approvalErrorCode.value).toBe("INVALID_CURRENT_PASSWORD");

    // Stolen 409 clears approvalError and reloads detail from server
    const store = useContinuousApprovalStore();
    vi.spyOn(store, "handleActionErrorAndCheckStolen").mockResolvedValueOnce({
      handledAsStolen: true,
      errorMessage: "该待办已被他人办理"
    });
    const fetchCallsBeforeStolen = runtime.fetchLoanDetail.mock.calls.length;
    runtime.actLoanApproval.mockRejectedValueOnce(Object.assign(new Error("已被办理"), { status: 409 }));
    await vm.handleApprovalSubmit({ action: "approve", nodeIndex: 1, reason: "同意" });
    expect(vm.approvalError.value).toBe("");
    expect(vm.approvalErrorCode.value).toBeNull();
    expect(runtime.fetchLoanDetail.mock.calls.length).toBeGreaterThan(fetchCallsBeforeStolen);
  });

  it("OutboundLoanWriteOffDetailPage keeps refreshKey stable across updatedAt-only updates and reloads on handledAsStolen", async () => {
    runtime.route.params.id = "wo-1";
    const wo = makeWriteOff();
    runtime.fetchWriteOffDetail.mockResolvedValue(wo);

    const component = OutboundLoanWriteOffDetailPage as unknown as {
      setup: (p: object, ctx: { expose: () => void }) => {
        detail: Ref<OutboundLoanWriteOffRecord | null>;
        approvalError: Ref<string>;
        approvalRefreshKey: Ref<string>;
        handleApprovalSubmit: (payload: OutboundLoanApprovalSubmitPayload) => Promise<void>;
      };
    };
    const vm = scope.run(() => component.setup({}, { expose() {} }))!;
    for (const hook of runtime.mounted) {
      await hook();
    }

    const keyBeforeUpdatedAtChange = vm.approvalRefreshKey.value;
    vm.detail.value = { ...wo, updatedAt: "2026-12-28T06:00:00.000Z" };
    await nextTick();
    expect(vm.approvalRefreshKey.value).toBe(keyBeforeUpdatedAtChange);

    const store = useContinuousApprovalStore();
    vi.spyOn(store, "handleActionErrorAndCheckStolen").mockResolvedValueOnce({
      handledAsStolen: true,
      errorMessage: "该待办已被他人办理"
    });
    const fetchCallsBefore = runtime.fetchWriteOffDetail.mock.calls.length;
    runtime.actWriteOffApproval.mockRejectedValueOnce(Object.assign(new Error("已被办理"), { status: 409 }));
    await vm.handleApprovalSubmit({ action: "approve", nodeIndex: 1, reason: "同意" });
    expect(vm.approvalError.value).toBe("");
    expect(runtime.fetchWriteOffDetail.mock.calls.length).toBeGreaterThan(fetchCallsBefore);
  });
});
