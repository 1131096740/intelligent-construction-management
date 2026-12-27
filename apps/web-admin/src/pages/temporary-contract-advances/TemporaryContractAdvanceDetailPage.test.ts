import { effectScope, nextTick, reactive } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TemporaryContractAdvanceDetailReadModel } from "@jiangkong/shared-domain";

const runtime = vi.hoisted(() => ({
  route: {
    params: { advanceId: "adv-1" } as Record<string, string>,
    path: "/待补合同暂付款/adv-1",
    query: {} as Record<string, string>,
    hash: ""
  },
  routerPush: vi.fn(),
  mounted: [] as Array<() => unknown>,
  beforeUnmount: [] as Array<() => unknown>,
  fetchTemporaryContractAdvanceDetail: vi.fn(),
  fetchTemporaryContractAdvanceCreateOptions: vi.fn(),
  listBusinessParties: vi.fn(),
  uploadTemporaryContractAdvanceVoucher: vi.fn()
}));

vi.mock("vue", async (original) => ({
  ...(await original<typeof import("vue")>()),
  onMounted: (fn: () => unknown) => runtime.mounted.push(fn),
  onBeforeUnmount: (fn: () => unknown) => runtime.beforeUnmount.push(fn),
  useSSRContext: () => ({ modules: new Set<string>() })
}));

vi.mock("vue-router", async (original) => ({
  ...(await original<typeof import("vue-router")>()),
  useRoute: () => runtime.route,
  useRouter: () => ({ push: runtime.routerPush }),
  onBeforeRouteLeave: () => undefined,
  onBeforeRouteUpdate: () => undefined
}));

vi.mock("../../auth/auth.store", () => ({
  useAuthStore: () => ({
    user: { roleKeys: ["contract_staff"] },
    verifyUnlockPassword: vi.fn()
  })
}));

vi.mock("../../api/temporary-contract-advance.api", () => ({
  abandonTemporaryContractAdvance: vi.fn(),
  abandonTemporaryContractAdvanceExpenseConversion: vi.fn(),
  bindTemporaryContractAdvanceToContract: vi.fn(),
  fetchTemporaryContractAdvanceCreateOptions: runtime.fetchTemporaryContractAdvanceCreateOptions,
  fetchTemporaryContractAdvanceDetail: runtime.fetchTemporaryContractAdvanceDetail,
  recordTemporaryContractAdvanceExecution: vi.fn(),
  recordTemporaryContractAdvanceRefund: vi.fn(),
  requestTemporaryContractAdvanceExpenseConversion: vi.fn(),
  resubmitTemporaryContractAdvanceExpenseConversion: vi.fn(),
  reviewTemporaryContractAdvanceApproval: vi.fn(),
  reviewTemporaryContractAdvanceExpenseConversion: vi.fn(),
  reviseTemporaryContractAdvance: vi.fn(),
  saveTemporaryContractAdvanceDraft: vi.fn(),
  updateTemporaryContractAdvanceExpenseConversionDraft: vi.fn(),
  uploadTemporaryContractAdvanceAttachment: vi.fn(),
  uploadTemporaryContractAdvanceVoucher: runtime.uploadTemporaryContractAdvanceVoucher,
  withdrawTemporaryContractAdvanceApproval: vi.fn(),
  withdrawTemporaryContractAdvanceExpenseConversion: vi.fn()
}));

vi.mock("../../api/contract-workbench.api", () => ({
  listBusinessParties: runtime.listBusinessParties
}));

vi.mock("../../api/private-file.api", () => ({
  downloadPrivateFileByTicket: vi.fn(),
  getPrivateFileDownloadTicketCapability: vi.fn()
}));

import TemporaryContractAdvanceDetailPage from "./TemporaryContractAdvanceDetailPage.vue";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeDetail(
  id: string,
  summary: string,
  requestedAmountCents: string
): TemporaryContractAdvanceDetailReadModel {
  return {
    item: {
      id,
      code: `ZFK-${id}`,
      projectId: `proj-${id}`,
      projectCode: "P001",
      projectName: "贵阳示范项目",
      status: "returned_for_revision",
      statusLabel: "已退回修订",
      payerCompanyEntityId: "comp-1",
      payerCompanyNameSnapshot: "贵州建工一公司",
      payeeBusinessPartyId: null,
      payeeNameSnapshot: `收款方-${id}`,
      payeeCreditCodeSnapshot: null,
      expectedContractSummary: summary,
      urgencyReason: `加急原因-${id}`,
      expectedSignDate: "2026-12-30",
      requestedAmountCents,
      approvedAmountCents: null,
      paidAmountCents: "0",
      convertedAmountCents: "0",
      refundedAmountCents: "0",
      expenseConvertedAmountCents: "0",
      pendingExpenseConversionAmountCents: "0",
      openBalanceCents: "0",
      availableForClosureCents: "0",
      isOverdue: false,
      overdueDays: 0,
      applicantUserId: "u-applicant",
      applicantName: "经办人",
      createdAt: "2026-12-14T01:00:00.000Z",
      updatedAt: "2026-12-14T01:00:00.000Z",
      closedAt: null
    },
    payeeBankName: null,
    payeeBankAccount: null,
    attachments: [],
    executions: [],
    contractConversions: [],
    refunds: [],
    expenseConversions: [],
    approval: null,
    capabilities: {
      canRevise: false,
      canAbandon: false,
      canExecute: false,
      canBindContract: false,
      canRefund: false,
      canRequestExpenseConversion: false
    },
    bindableContracts: []
  };
}

interface DetailBindings {
  detail: { value: TemporaryContractAdvanceDetailReadModel | null };
  loading: { value: boolean };
  loadError: { value: string };
  reviseSummary: { value: string };
  reviseAmountYuan: { value: string };
  execVoucher: { value: { id: string; originalName: string } | null };
  refundVoucher: { value: { id: string; originalName: string } | null };
  execPaidAt: { value: string };
  refundReceivedAt: { value: string };
  handleExecVoucherUpload: (files: Array<{ raw?: File; name?: string }>) => Promise<void>;
  handleRefundVoucherUpload: (files: Array<{ raw?: File; name?: string }>) => Promise<void>;
  loadDetail: () => Promise<void>;
}

function setupDetailPage() {
  const scope = effectScope();
  const bindings = scope.run(() =>
    (
      TemporaryContractAdvanceDetailPage as unknown as {
        setup: (props: object, ctx: { expose: () => void; emit: () => void }) => DetailBindings;
      }
    ).setup({}, { expose() {}, emit() {} })
  );
  if (!bindings) throw new Error("Failed to setup TemporaryContractAdvanceDetailPage");
  return { bindings, scope };
}

describe("TemporaryContractAdvanceDetailPage loadDetail race regression", () => {
  beforeEach(() => {
    runtime.route = reactive({
      params: { advanceId: "adv-1" },
      path: "/待补合同暂付款/adv-1",
      query: {},
      hash: ""
    });
    runtime.mounted.length = 0;
    runtime.beforeUnmount.length = 0;
    runtime.fetchTemporaryContractAdvanceDetail.mockReset();
    runtime.fetchTemporaryContractAdvanceCreateOptions.mockReset().mockResolvedValue({ projects: [] });
    runtime.listBusinessParties.mockReset().mockResolvedValue([]);
    runtime.uploadTemporaryContractAdvanceVoucher.mockReset();
  });

  it("ignores stale slow responses across route switch and preserves newer detail & user form edits", async () => {
    const slowReq1 = deferred<TemporaryContractAdvanceDetailReadModel>();
    const fastReq2 = deferred<TemporaryContractAdvanceDetailReadModel>();
    runtime.fetchTemporaryContractAdvanceDetail
      .mockReturnValueOnce(slowReq1.promise)
      .mockReturnValueOnce(fastReq2.promise);

    const { bindings, scope } = setupDetailPage();
    for (const hook of runtime.mounted) {
      await hook();
    }
    expect(bindings.loading.value).toBe(true);

    // Route switches to adv-2 before adv-1 resolves
    runtime.route.params.advanceId = "adv-2";
    await nextTick();
    expect(runtime.fetchTemporaryContractAdvanceDetail).toHaveBeenCalledWith("adv-1");
    expect(runtime.fetchTemporaryContractAdvanceDetail).toHaveBeenCalledWith("adv-2");

    // adv-2 resolves first
    fastReq2.resolve(makeDetail("adv-2", "二号暂付款摘要", "2000000"));
    await fastReq2.promise;
    await nextTick();

    expect(bindings.detail.value?.item.id).toBe("adv-2");
    expect(bindings.reviseSummary.value).toBe("二号暂付款摘要");
    expect(bindings.loading.value).toBe(false);

    // User edits form fields for adv-2
    bindings.reviseSummary.value = "用户刚编辑的新摘要";
    bindings.reviseAmountYuan.value = "25000.00";

    // Stale adv-1 resolves late -> MUST NOT overwrite detail or clobber form edits
    slowReq1.resolve(makeDetail("adv-1", "旧一号暂付款摘要", "1000000"));
    await slowReq1.promise;
    await nextTick();

    expect(bindings.detail.value?.item.id).toBe("adv-2");
    expect(bindings.reviseSummary.value).toBe("用户刚编辑的新摘要");
    expect(bindings.reviseAmountYuan.value).toBe("25000.00");
    expect(bindings.loadError.value).toBe("");

    scope.stop();
  });

  it("keeps loading true until the latest request settles and ignores stale errors", async () => {
    const req1 = deferred<TemporaryContractAdvanceDetailReadModel>();
    const req2 = deferred<TemporaryContractAdvanceDetailReadModel>();
    runtime.fetchTemporaryContractAdvanceDetail
      .mockReturnValueOnce(req1.promise)
      .mockReturnValueOnce(req2.promise);

    const { bindings, scope } = setupDetailPage();
    const firstLoad = bindings.loadDetail();
    expect(bindings.loading.value).toBe(true);

    // Start a newer loadDetail while firstLoad is still pending
    const secondLoad = bindings.loadDetail();
    expect(bindings.loading.value).toBe(true);

    // First (superseded) request rejects BEFORE second finishes -> must NOT clear loading or set loadError
    req1.reject(new Error("旧请求超时"));
    await firstLoad;
    await nextTick();

    expect(bindings.loading.value).toBe(true);
    expect(bindings.loadError.value).toBe("");

    // Latest request succeeds -> populates detail and clears loading
    req2.resolve(makeDetail("adv-1", "最新修订摘要", "3000000"));
    await secondLoad;
    await nextTick();

    expect(bindings.loading.value).toBe(false);
    expect(bindings.loadError.value).toBe("");
    expect(bindings.detail.value?.item.expectedContractSummary).toBe("最新修订摘要");

    scope.stop();
  });

  it("ignores in-flight response arriving after unmount", async () => {
    const pending = deferred<TemporaryContractAdvanceDetailReadModel>();
    runtime.fetchTemporaryContractAdvanceDetail.mockReturnValueOnce(pending.promise);

    const { bindings, scope } = setupDetailPage();
    const loadPromise = bindings.loadDetail();

    for (const hook of runtime.beforeUnmount) {
      hook();
    }

    pending.resolve(makeDetail("adv-1", "卸载后到达的数据", "1000000"));
    await loadPromise;
    await nextTick();

    expect(bindings.detail.value).toBeNull();
    scope.stop();
  });

  it("clears cached bank vouchers on record switch and discards late in-flight voucher uploads from previous record", async () => {
    const adv1 = makeDetail("adv-1", "一号暂付款", "1000000");
    adv1.capabilities.canExecute = true;
    adv1.capabilities.canRefund = true;
    const adv2 = makeDetail("adv-2", "二号暂付款", "2000000");
    adv2.capabilities.canExecute = true;
    adv2.capabilities.canRefund = true;

    runtime.fetchTemporaryContractAdvanceDetail
      .mockResolvedValueOnce(adv1)
      .mockResolvedValueOnce(adv2);

    const { bindings, scope } = setupDetailPage();
    for (const hook of runtime.mounted) {
      await hook();
    }
    await nextTick();

    // Populate both bank voucher caches on adv-1
    bindings.execVoucher.value = { id: "v-exec-1", originalName: "adv1-打款回单.pdf" };
    bindings.refundVoucher.value = { id: "v-refund-1", originalName: "adv1-退款回单.pdf" };
    bindings.execPaidAt.value = "2026-12-01";
    bindings.refundReceivedAt.value = "2026-12-02";

    // Start an in-flight bank voucher upload on adv-1
    const slowUpload = deferred<{ id: string; originalName: string }>();
    runtime.uploadTemporaryContractAdvanceVoucher.mockReturnValueOnce(slowUpload.promise);
    const uploadPromise = bindings.handleExecVoucherUpload([
      { raw: new File(["pdf"], "adv1-late.pdf", { type: "application/pdf" }), name: "adv1-late.pdf" }
    ]);

    // Switch to adv-2 before upload finishes
    runtime.route.params.advanceId = "adv-2";
    await nextTick();
    await Promise.resolve();
    await nextTick();

    expect(bindings.execVoucher.value).toBeNull();
    expect(bindings.refundVoucher.value).toBeNull();

    // Late upload for adv-1 resolves -> must NOT contaminate adv-2!
    slowUpload.resolve({ id: "v-stale-1", originalName: "adv1-late.pdf" });
    await uploadPromise;
    await nextTick();

    expect(bindings.detail.value?.item.id).toBe("adv-2");
    expect(bindings.execVoucher.value).toBeNull();
    expect(bindings.refundVoucher.value).toBeNull();
    scope.stop();
  });
});
