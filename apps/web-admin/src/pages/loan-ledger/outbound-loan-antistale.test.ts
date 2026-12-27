import { effectScope, nextTick, reactive, type Ref } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RoleKey } from "@jiangkong/shared-domain";
import type {
  OutboundLoanOptionsResponse,
  OutboundLoanRecord,
  OutboundLoanWriteOffRecord
} from "../../api/outbound-loan.api";
import OutboundLoanDetailPage from "./OutboundLoanDetailPage.vue";
import OutboundLoanBackfillDetailPage from "./OutboundLoanBackfillDetailPage.vue";
import OutboundLoanBackfillFormPage from "./OutboundLoanBackfillFormPage.vue";
import OutboundLoanWriteOffDetailPage from "./OutboundLoanWriteOffDetailPage.vue";

const runtime = vi.hoisted(() => ({
  route: { params: { id: "ol-1" } as Record<string, string>, query: {} as Record<string, string>, path: "/借款总台账", fullPath: "/借款总台账" },
  mounted: [] as Array<() => unknown>,
  beforeUnmount: [] as Array<() => unknown>,
  push: vi.fn(),
  replace: vi.fn(),
  roles: ["finance_director"] as RoleKey[],
  fetchOptions: vi.fn(),
  fetchDetail: vi.fn(),
  fetchWriteOffs: vi.fn(),
  fetchWriteOffDetail: vi.fn(),
  fetchWriteOffOptions: vi.fn()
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
    useRouter: () => ({ push: runtime.push, replace: runtime.replace }),
    onBeforeRouteLeave: () => undefined,
    onBeforeRouteUpdate: () => undefined
  };
});

vi.mock("../../auth/auth.store", () => ({
  useAuthStore: () => ({
    user: {
      id: "u-director",
      name: "财务主管",
      globalRoleKeys: runtime.roles,
      roleKeys: runtime.roles
    }
  })
}));

vi.mock("../../api/outbound-loan.api", () => ({
  fetchOutboundLoanOptions: runtime.fetchOptions,
  fetchOutboundLoanDetail: runtime.fetchDetail,
  fetchOutboundLoanWriteOffs: runtime.fetchWriteOffs,
  fetchOutboundLoanWriteOffDetail: runtime.fetchWriteOffDetail,
  fetchOutboundLoanWriteOffOptions: runtime.fetchWriteOffOptions,
  abandonOutboundLoanDraft: vi.fn(),
  actOutboundLoanApproval: vi.fn(),
  attachOutboundLoanDisbursementVoucher: vi.fn(),
  attachOutboundLoanEvidenceFile: vi.fn(),
  reverseOutboundLoanDisbursement: vi.fn(),
  uploadOutboundLoanDisbursementVoucherFile: vi.fn(),
  uploadOutboundLoanEvidenceFile: vi.fn(),
  cancelOutboundLoanBackfill: vi.fn(),
  confirmOutboundLoanBackfill: vi.fn(),
  createOutboundLoanBackfill: vi.fn(),
  resubmitOutboundLoanBackfill: vi.fn(),
  returnOutboundLoanBackfill: vi.fn(),
  reverseOutboundLoanBackfill: vi.fn(),
  saveOutboundLoanBackfillDraft: vi.fn(),
  withdrawOutboundLoanBackfill: vi.fn(),
  abandonOutboundLoanWriteOff: vi.fn(),
  actOutboundLoanWriteOffApproval: vi.fn(),
  resubmitOutboundLoanWriteOff: vi.fn(),
  updateOutboundLoanWriteOffDraft: vi.fn(),
  uploadOutboundLoanWriteOffEvidenceFile: vi.fn()
}));

vi.mock("./outbound-loan-file-download", () => ({
  downloadOutboundLoanFileWithCapability: vi.fn()
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeLoan(id: string, overrides: Partial<OutboundLoanRecord> = {}): OutboundLoanRecord {
  return {
    id,
    code: `OL-${id}`,
    entryMode: "approval",
    status: "approval_pending",
    statusLabel: "审批中",
    revision: 1,
    counterpartyKey: `person:${id}`,
    borrowerKind: "person",
    borrowerNameSnapshot: `借款人-${id}`,
    borrowerBusinessPartyId: null,
    borrowerUserId: null,
    projectId: null,
    projectNameSnapshot: null,
    amountYuan: "50000.0000",
    disbursedYuan: "0.0000",
    remainingToDisburseYuan: "50000.0000",
    expectedRepayOn: null,
    preferredFundingChannel: "company",
    reason: `事由-${id}`,
    interestNote: null,
    note: null,
    evidenceFile: null,
    approvalInstanceId: null,
    approvedAt: null,
    rejectedAt: null,
    withdrawnAt: null,
    disbursedOn: "2026-12-12",
    fundingChannel: "company",
    fundingChannelLabel: "公司对公户",
    openingTreatment: "post_opening_deduct",
    openingTreatmentLabel: "核对后实付",
    anchorAsOfDate: "2026-12-10",
    accountId: "acc-1",
    scopeKey: "company:co-1",
    accountNameSnapshot: "甲公司基本户",
    companyEntityId: "co-1",
    externalChannelLabel: null,
    evidenceReference: "回单 001",
    registrationId: null,
    reversalRegistrationId: null,
    createdBy: { id: "u-1", name: "经办人" },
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
    createdAt: "2026-12-15T08:00:00.000Z",
    updatedAt: "2026-12-15T08:00:00.000Z",
    backfillAllocations: [],
    attachedBankFee: null,
    disbursements: [],
    origins: [],
    overdue: { expectedRepayOn: null, asOfDate: "2026-12-15", isOverdue: false, overdueDays: 0 },
    borrowerRollingSummary: null,
    approvalDuties: [],
    canApprove: false,
    canWithdraw: false,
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

function makeOptions(): OutboundLoanOptionsResponse {
  return {
    canApplyApproval: true,
    canApplyCompanyLevel: true,
    canCreateBackfill: true,
    canDisburse: true,
    projects: [{ id: "proj-1", name: "测试项目", code: "PJ-01" }],
    constructionEnterprises: [],
    employees: [],
    existingBorrowers: [],
    accounts: [
      {
        accountId: "acc-1",
        scopeKey: "company:co-1",
        kind: "company",
        name: "甲公司基本户",
        companyEntityId: "co-1",
        currentRegistrationId: "reg-1",
        asOfDate: "2026-12-10",
        balanceYuan: "500000.0000",
        hasPendingCorrection: false,
        hasAmbiguousHold: false,
        isCustodian: false,
        backfillGovernance: {
          allowedOpeningTreatments: ["included_in_opening", "post_opening_deduct"],
          canDeductPostOpening: true,
          canRecordHistorical: true,
          directConfirmForPostOpening: true,
          directConfirmForHistorical: true,
          requiresPasswordForPostOpening: true,
          requiresPasswordForHistorical: true
        },
        disbursementGovernance: {
          canDisburse: true,
          executionMode: "director_proxy",
          requiresDirectorProxyReason: true,
          supportsAttachedBankFee: true
        },
        sources: [
          {
            id: "src-1",
            lineNo: 1,
            sourceStatus: "known",
            sourceName: "来源甲",
            projectStatus: "company_daily",
            projectId: null,
            amountYuan: "300000.0000",
            isPendingAllocated: false
          },
          {
            id: "src-2",
            lineNo: 2,
            sourceStatus: "known",
            sourceName: "来源乙",
            projectStatus: "company_daily",
            projectId: null,
            amountYuan: "200000.0000",
            isPendingAllocated: false
          }
        ]
      }
    ],
    externalChannel: { allowed: true, directConfirm: true, requiresPassword: true }
  };
}

function setupComponent<T>(component: { setup?: (...args: unknown[]) => unknown }) {
  const scope = effectScope();
  const vm = scope.run(() => component.setup?.({}, { expose: () => undefined })) as T;
  return { vm, stop: () => scope.stop() };
}

async function flushMicrotasks() {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

describe("Outbound loan detail requestSeq anti-race & backfill manual allocation preservation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    runtime.route = reactive({
      params: { id: "ol-1" },
      query: {},
      path: "/借款总台账",
      fullPath: "/借款总台账"
    });
    runtime.mounted.length = 0;
    runtime.beforeUnmount.length = 0;
    runtime.fetchOptions.mockResolvedValue(makeOptions());
    runtime.fetchWriteOffs.mockResolvedValue({ items: [] });
    runtime.fetchWriteOffOptions.mockResolvedValue({ eligibleOrigins: [] });
  });

  it("OutboundLoanDetailPage discards slow stale responses across rapid record switches", async () => {
    const slowLoan1 = deferred<OutboundLoanRecord>();
    const fastLoan2 = deferred<OutboundLoanRecord>();
    runtime.fetchDetail
      .mockReturnValueOnce(slowLoan1.promise)
      .mockReturnValueOnce(fastLoan2.promise);

    const { vm, stop } = setupComponent<{
      detail: Ref<OutboundLoanRecord | null>;
      loading: Ref<boolean>;
      loadError: Ref<string>;
    }>(OutboundLoanDetailPage as unknown as { setup: (...args: unknown[]) => unknown });

    for (const hook of runtime.mounted) void hook();
    expect(vm.loading.value).toBe(true);

    runtime.route.params.id = "ol-2";
    await nextTick();

    fastLoan2.resolve(makeLoan("ol-2"));
    await flushMicrotasks();
    expect(vm.detail.value?.id).toBe("ol-2");
    expect(vm.loading.value).toBe(false);

    // Late stale ol-1 arrives -> MUST be ignored
    slowLoan1.resolve(makeLoan("ol-1"));
    await flushMicrotasks();
    expect(vm.detail.value?.id).toBe("ol-2");
    expect(vm.loadError.value).toBe("");
    stop();
  });

  it("OutboundLoanBackfillDetailPage discards stale responses and preserves manual allocation mode in confirm dialog", async () => {
    const slowBf1 = deferred<OutboundLoanRecord>();
    const fastBf2 = deferred<OutboundLoanRecord>();
    runtime.fetchDetail
      .mockReturnValueOnce(slowBf1.promise)
      .mockReturnValueOnce(fastBf2.promise);

    const { vm, stop } = setupComponent<{
      detail: Ref<OutboundLoanRecord | null>;
      loading: Ref<boolean>;
      confirmManualSourceMode: Ref<boolean>;
      confirmAllocationInputs: Record<string, string>;
      openConfirmDialog: () => Promise<void>;
    }>(OutboundLoanBackfillDetailPage as unknown as { setup: (...args: unknown[]) => unknown });

    for (const hook of runtime.mounted) void hook();
    runtime.route.params.id = "bf-2";
    await nextTick();

    fastBf2.resolve(
      makeLoan("bf-2", {
        entryMode: "backfill",
        status: "pending_review",
        canConfirmBackfill: true,
        backfillAllocations: [
          {
            id: "alloc-1",
            sourceBatchId: "src-1",
            amountYuan: "20000.0000",
            sourceBatch: {
              id: "src-1",
              lineNo: 1,
              sourceStatus: "known",
              sourceName: "来源甲",
              projectStatus: "company_daily",
              projectId: null,
              amountYuan: "300000.0000"
            }
          },
          {
            id: "alloc-2",
            sourceBatchId: "src-2",
            amountYuan: "30000.0000",
            sourceBatch: {
              id: "src-2",
              lineNo: 2,
              sourceStatus: "known",
              sourceName: "来源乙",
              projectStatus: "company_daily",
              projectId: null,
              amountYuan: "200000.0000"
            }
          }
        ]
      })
    );
    await flushMicrotasks();
    expect(vm.detail.value?.id).toBe("bf-2");

    slowBf1.reject(new Error("旧补录请求超时"));
    await flushMicrotasks();
    expect(vm.detail.value?.id).toBe("bf-2");
    expect(vm.loading.value).toBe(false);

    await vm.openConfirmDialog();
    await flushMicrotasks();
    expect(vm.confirmManualSourceMode.value).toBe(true);
    expect(vm.confirmAllocationInputs["src-1"]).toBe("20000.0000");
    expect(vm.confirmAllocationInputs["src-2"]).toBe("30000.0000");
    stop();
  });

  it("OutboundLoanWriteOffDetailPage discards late responses after route switch", async () => {
    const slowWo1 = deferred<OutboundLoanWriteOffRecord>();
    const fastWo2 = deferred<OutboundLoanWriteOffRecord>();
    runtime.fetchWriteOffDetail
      .mockReturnValueOnce(slowWo1.promise)
      .mockReturnValueOnce(fastWo2.promise);

    const { vm, stop } = setupComponent<{
      detail: Ref<OutboundLoanWriteOffRecord | null>;
      loading: Ref<boolean>;
    }>(OutboundLoanWriteOffDetailPage as unknown as { setup: (...args: unknown[]) => unknown });

    for (const hook of runtime.mounted) void hook();
    runtime.route.params.id = "wo-2";
    await nextTick();

    fastWo2.resolve({ id: "wo-2", code: "WO-2", status: "approval_pending" } as OutboundLoanWriteOffRecord);
    await flushMicrotasks();
    expect(vm.detail.value?.id).toBe("wo-2");
    expect(vm.loading.value).toBe(false);

    slowWo1.resolve({ id: "wo-1", code: "WO-1", status: "approval_pending" } as OutboundLoanWriteOffRecord);
    await flushMicrotasks();
    expect(vm.detail.value?.id).toBe("wo-2");
    stop();
  });

  it("OutboundLoanBackfillFormPage preserves manualSourceMode and backfillAllocations when editing an existing backfill", async () => {
    runtime.route.params.id = "bf-edit-1";
    runtime.fetchDetail.mockResolvedValueOnce(
      makeLoan("bf-edit-1", {
        entryMode: "backfill",
        status: "returned",
        scopeKey: "company:co-1",
        openingTreatment: "post_opening_deduct",
        amountYuan: "50000.0000",
        backfillAllocations: [
          {
            id: "alloc-1",
            sourceBatchId: "src-1",
            amountYuan: "20000.0000",
            sourceBatch: {
              id: "src-1",
              lineNo: 1,
              sourceStatus: "known",
              sourceName: "来源甲",
              projectStatus: "company_daily",
              projectId: null,
              amountYuan: "300000.0000"
            }
          },
          {
            id: "alloc-2",
            sourceBatchId: "src-2",
            amountYuan: "30000.0000",
            sourceBatch: {
              id: "src-2",
              lineNo: 2,
              sourceStatus: "known",
              sourceName: "来源乙",
              projectStatus: "company_daily",
              projectId: null,
              amountYuan: "200000.0000"
            }
          }
        ]
      })
    );

    const { vm, stop } = setupComponent<{
      form: { scopeKey: string };
      manualSourceMode: Ref<boolean>;
      allocationInputs: Record<string, string>;
    }>(OutboundLoanBackfillFormPage as unknown as { setup: (...args: unknown[]) => unknown });

    for (const hook of runtime.mounted) {
      await hook();
    }
    await flushMicrotasks();

    // Hydrating form.scopeKey during initPage must NOT silently flip manualSourceMode back to false!
    expect(vm.form.scopeKey).toBe("company:co-1");
    expect(vm.manualSourceMode.value).toBe(true);
    expect(vm.allocationInputs["src-1"]).toBe("20000.0000");
    expect(vm.allocationInputs["src-2"]).toBe("30000.0000");
    stop();
  });
});
