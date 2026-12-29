import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as Vue from "vue";
import {
  createRenderer,
  defineComponent,
  effectScope,
  h,
  nextTick,
  reactive,
  ssrContextKey
} from "vue";
import { compileScript, compileTemplate, parse } from "vue/compiler-sfc";
import ts from "typescript";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TemporaryContractAdvanceDetailReadModel } from "@jiangkong/shared-domain";
import type { SensitiveActionFact } from "../../components/sensitive-action-dialog.config";

const runtime = vi.hoisted(() => ({
  route: {
    params: { advanceId: "adv-1" } as Record<string, string>,
    path: "/待补合同暂付款/adv-1",
    query: {} as Record<string, string>,
    hash: ""
  },
  user: {
    id: "u-applicant",
    roleKeys: ["contract_staff"] as string[],
    globalRoleKeys: ["contract_staff"] as string[]
  },
  routerPush: vi.fn(),
  mounted: [] as Array<() => unknown>,
  beforeUnmount: [] as Array<() => unknown>,
  useRealLifecycle: false,
  abandonTemporaryContractAdvance: vi.fn(),
  fetchTemporaryContractAdvanceDetail: vi.fn(),
  fetchTemporaryContractAdvanceCreateOptions: vi.fn(),
  listBusinessParties: vi.fn(),
  uploadTemporaryContractAdvanceVoucher: vi.fn()
}));

vi.mock("vue", async (original) => {
  const actual = await original<typeof import("vue")>();
  return {
    ...actual,
    onMounted: (fn: () => unknown) => {
      if (runtime.useRealLifecycle) {
        return actual.onMounted(fn);
      }
      runtime.mounted.push(fn);
    },
    onBeforeUnmount: (fn: () => unknown) => {
      if (runtime.useRealLifecycle) {
        return actual.onBeforeUnmount(fn);
      }
      runtime.beforeUnmount.push(fn);
    },
    useSSRContext: () => ({ modules: new Set<string>() })
  };
});

vi.mock("vue-router", async (original) => ({
  ...(await original<typeof import("vue-router")>()),
  useRoute: () => runtime.route,
  useRouter: () => ({ push: runtime.routerPush }),
  onBeforeRouteLeave: () => undefined,
  onBeforeRouteUpdate: () => undefined
}));

vi.mock("../../auth/auth.store", () => ({
  useAuthStore: () => ({
    user: runtime.user,
    verifyUnlockPassword: vi.fn()
  })
}));

vi.mock("../../api/temporary-contract-advance.api", () => ({
  abandonTemporaryContractAdvance: runtime.abandonTemporaryContractAdvance,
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
  deleteUnlinkedPrivateFile: vi.fn().mockResolvedValue({ deleted: true }),
  downloadPrivateFileByTicket: vi.fn(),
  getPrivateFileDownloadTicketCapability: vi.fn().mockResolvedValue({ availableActions: [] })
}));

vi.mock("../../components/JgFileUploader.vue", () => ({
  default: defineComponent({
    name: "JgFileUploader",
    inheritAttrs: false,
    props: {
      selectButtonText: { type: String, default: "选择文件" },
      hint: { type: String, default: "" },
      disabledReason: { type: String, default: "" }
    },
    setup(props, { attrs }) {
      return () =>
        h("jg-file-uploader-stub", attrs, [
          props.selectButtonText,
          props.hint ? ` ${props.hint}` : "",
          props.disabledReason ? ` ${props.disabledReason}` : ""
        ]);
    }
  })
}));

vi.mock("../../components/JgDetailHeader.vue", () => ({
  default: defineComponent({
    name: "JgDetailHeader",
    inheritAttrs: false,
    setup(_, { attrs, slots }) {
      return () =>
        h("jg-detail-header-stub", attrs, [
          ...(slots.actions?.() ?? []),
          ...(slots.default?.() ?? [])
        ]);
    }
  })
}));

vi.mock("../../components/ApprovalProgressPanel.vue", () => ({
  default: defineComponent({
    name: "ApprovalProgressPanel",
    props: {
      businessType: { type: String, default: "" },
      businessId: { type: String, default: "" },
      hideDocumentDownload: { type: Boolean, default: false }
    },
    setup(props) {
      return () =>
        h("approval-progress-panel-stub", {
          "data-testid": "bottom-approval-progress-panel",
          businessType: props.businessType,
          businessId: props.businessId,
          hideDocumentDownload: props.hideDocumentDownload
        });
    }
  })
}));

import TemporaryContractAdvanceDetailPage from "./TemporaryContractAdvanceDetailPage.vue";
import SensitiveActionDialog from "../../components/SensitiveActionDialog.vue";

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
  feedbackSuccess: { value: string };
  feedbackError: { value: string };
  reviseSummary: { value: string };
  reviseAmountYuan: { value: string };
  canExecuteAdvance: { value: boolean };
  execSubmitting: { value: boolean };
  execVoucher: { value: { id: string; originalName: string } | null };
  refundVoucher: { value: { id: string; originalName: string } | null };
  execPaidAt: { value: string };
  refundReceivedAt: { value: string };
  mainCanReturnToPrevious: { value: boolean };
  expenseCanReturnToPreviousById: { value: Record<string, boolean> };
  voidApprovedDialogVisible: { value: boolean };
  voidApprovedLoading: { value: boolean };
  voidApprovedError: { value: string };
  voidApprovedErrorCode: { value: string | null };
  voidApprovedDialogFacts: { value: SensitiveActionFact[] };
  openVoidApprovedDialog: () => void;
  clearVoidApprovedError: () => void;
  confirmVoidApproved: (values: { reason: string; password: string }) => Promise<void>;
  confirmAbandon: (values: { reason: string }) => Promise<void>;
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
    runtime.user = {
      id: "u-applicant",
      roleKeys: ["contract_staff"],
      globalRoleKeys: ["contract_staff"]
    };
    runtime.useRealLifecycle = false;
    runtime.mounted.length = 0;
    runtime.beforeUnmount.length = 0;
    runtime.abandonTemporaryContractAdvance.mockReset();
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

  it("resets mainCanReturnToPrevious and expenseCanReturnToPreviousById immediately on route switch (P2-1)", async () => {
    const adv1 = makeDetail("adv-1", "一号暂付款", "1000000");
    const slowAdv2 = deferred<TemporaryContractAdvanceDetailReadModel>();
    runtime.fetchTemporaryContractAdvanceDetail
      .mockResolvedValueOnce(adv1)
      .mockReturnValueOnce(slowAdv2.promise);

    const { bindings, scope } = setupDetailPage();
    for (const hook of runtime.mounted) {
      await hook();
    }
    await nextTick();

    // Simulate ApprovalProgressPanel @loaded on adv-1 (node >= 1) setting return-to-previous flags
    bindings.mainCanReturnToPrevious.value = true;
    bindings.expenseCanReturnToPreviousById.value = { "conv-1": true };

    // Switch route to adv-2 before adv-2 resolves -> both flags must clear immediately (zero stale flash)
    runtime.route.params.advanceId = "adv-2";
    await nextTick();

    expect(bindings.mainCanReturnToPrevious.value).toBe(false);
    expect(bindings.expenseCanReturnToPreviousById.value).toEqual({});

    slowAdv2.resolve(makeDetail("adv-2", "二号暂付款", "2000000"));
    await slowAdv2.promise;
    await nextTick();
    expect(bindings.mainCanReturnToPrevious.value).toBe(false);
    expect(bindings.expenseCanReturnToPreviousById.value).toEqual({});

    scope.stop();
  });
});

function makeApprovedUnpaidDetail(
  id: string,
  capabilitiesOverrides: Partial<TemporaryContractAdvanceDetailReadModel["capabilities"]> = {}
): TemporaryContractAdvanceDetailReadModel {
  const base = makeDetail(id, "已批准急付钢材采购", "15000000");
  base.item.status = "approved_pending_payment";
  base.item.statusLabel = "已批准待实付";
  base.item.approvedAmountCents = "12000000";
  base.item.paidAmountCents = "0";
  base.item.updatedAt = "2026-12-28T10:00:00.000Z";
  base.capabilities = {
    canRevise: false,
    canAbandon: false,
    canVoidApproved: true,
    canExecute: false,
    canBindContract: false,
    canRefund: false,
    canRequestExpenseConversion: false,
    ...capabilitiesOverrides
  };
  return base;
}

type TestNode = {
  tag: string;
  text: string;
  props: Record<string, unknown>;
  children: TestNode[];
  parent: TestNode | null;
};

const createNode = (tag: string, text = ""): TestNode => ({
  tag,
  text,
  props: {},
  children: [],
  parent: null
});

const testRenderer = createRenderer<TestNode, TestNode>({
  createElement: createNode,
  createText: (text) => createNode("text", text),
  createComment: (text) => createNode("comment", text),
  insert: (child, parent) => {
    child.parent = parent;
    parent.children.push(child);
  },
  remove: (child) => {
    if (child.parent) {
      child.parent.children = child.parent.children.filter((item) => item !== child);
    }
  },
  setText: (target, text) => {
    target.text = text;
  },
  setElementText: (target, text) => {
    target.text = text;
  },
  parentNode: (target) => target.parent,
  nextSibling: () => null,
  patchProp: (target, key, _old, value) => {
    target.props[key] = value;
  }
});

function ensureClientRender(component: Record<string, unknown>, sfcUrl: URL) {
  if (typeof component.render === "function") return;
  const filename = fileURLToPath(sfcUrl);
  const { descriptor } = parse(readFileSync(filename, "utf8"), { filename });
  const script = compileScript(descriptor, { id: filename });
  const template = compileTemplate({
    source: descriptor.template?.content ?? "",
    filename,
    id: filename,
    compilerOptions: { bindingMetadata: script.bindings }
  });
  const js = ts.transpileModule(template.code, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText;
  const exports: { render?: unknown } = {};
  new Function("require", "exports", js)((name: string) => {
    if (name === "vue") return Vue;
    throw new Error(`Unexpected template import: ${name}`);
  }, exports);
  component.render = exports.render;
  delete component.ssrRender;
}

function ensureClientRenderOnDetailPage() {
  ensureClientRender(
    TemporaryContractAdvanceDetailPage as unknown as Record<string, unknown>,
    new URL("./TemporaryContractAdvanceDetailPage.vue", import.meta.url)
  );
  ensureClientRender(
    SensitiveActionDialog as unknown as Record<string, unknown>,
    new URL("../../components/SensitiveActionDialog.vue", import.meta.url)
  );
}

function allNodes(root: TestNode): TestNode[] {
  return [root, ...root.children.flatMap(allNodes)];
}

function nodeText(root: TestNode): string {
  return allNodes(root)
    .map((n) => [n.text, n.props.title, n.props.header, n.props.message, n.props.label].filter(Boolean).join(" "))
    .join(" ");
}

function mountDetailPageView() {
  ensureClientRenderOnDetailPage();
  runtime.useRealLifecycle = true;
  const root = createNode("root");
  const app = testRenderer.createApp({
    render: () => h(TemporaryContractAdvanceDetailPage)
  });
  app.provide(ssrContextKey, { modules: new Set<string>() });

  const stubSpecs: Array<[string, string]> = [
    ["TCard", "t-card-stub"],
    ["TAlert", "t-alert-stub"],
    ["TButton", "t-button-stub"],
    ["TDialog", "t-dialog-stub"],
    ["TInput", "t-input-stub"],
    ["TTextarea", "t-textarea-stub"],
    ["TSelect", "t-select-stub"],
    ["TDatePicker", "t-date-picker-stub"],
    ["TUpload", "t-upload-stub"],
    ["TTabs", "t-tabs-stub"],
    ["TTabPanel", "t-tab-panel-stub"],
    ["TRadioGroup", "t-radio-group-stub"],
    ["TRadioButton", "t-radio-button-stub"]
  ];
  for (const [name, tag] of stubSpecs) {
    app.component(
      name,
      defineComponent({
        inheritAttrs: false,
        setup(_, { attrs, slots }) {
          return () => {
            if (name === "TDialog" && attrs.visible === false) return null;
            return h(tag, attrs, [
              ...(slots.actions?.() ?? []),
              ...(slots.default?.() ?? []),
              ...(slots.footer?.() ?? [])
            ]);
          };
        }
      })
    );
  }
  app.mount(root);
  return { root, unmount: () => app.unmount() };
}

async function flushRender() {
  await nextTick();
  await Promise.resolve();
  await nextTick();
}

describe("TemporaryContractAdvanceDetailPage void approved unpaid advance", () => {
  beforeEach(() => {
    runtime.route = reactive({
      params: { advanceId: "adv-1" },
      path: "/待补合同暂付款/adv-1",
      query: {},
      hash: ""
    });
    runtime.user = {
      id: "u-applicant",
      roleKeys: ["contract_staff"],
      globalRoleKeys: ["contract_staff"]
    };
    runtime.useRealLifecycle = false;
    runtime.mounted.length = 0;
    runtime.beforeUnmount.length = 0;
    runtime.abandonTemporaryContractAdvance.mockReset();
    runtime.fetchTemporaryContractAdvanceDetail.mockReset();
    runtime.fetchTemporaryContractAdvanceCreateOptions.mockReset().mockResolvedValue({ projects: [] });
    runtime.listBusinessParties.mockReset().mockResolvedValue([]);
    runtime.uploadTemporaryContractAdvanceVoucher.mockReset();
  });

  it("submits abandonTemporaryContractAdvance with confirmationPassword & reason, shows success message, and reloads detail", async () => {
    const approvedDetail = makeApprovedUnpaidDetail("adv-1", {
      canVoidApproved: true,
      canExecute: true
    });
    const abandonedDetail = makeApprovedUnpaidDetail("adv-1", {
      canVoidApproved: false,
      canExecute: false
    });
    abandonedDetail.item.status = "abandoned";
    abandonedDetail.item.statusLabel = "已放弃";

    runtime.fetchTemporaryContractAdvanceDetail
      .mockResolvedValueOnce(approvedDetail)
      .mockResolvedValueOnce(abandonedDetail);
    runtime.abandonTemporaryContractAdvance.mockResolvedValueOnce({
      id: "adv-1",
      code: "ZFK-adv-1",
      status: "abandoned"
    });

    const { bindings, scope } = setupDetailPage();
    for (const hook of runtime.mounted) {
      await hook();
    }
    await nextTick();

    bindings.openVoidApprovedDialog();
    expect(bindings.voidApprovedDialogVisible.value).toBe(true);
    expect(bindings.voidApprovedDialogFacts.value).toEqual([
      { label: "急付单号", value: "ZFK-adv-1" },
      { label: "所属项目", value: "P001 贵阳示范项目" },
      { label: "收款方", value: "收款方-adv-1" },
      { label: "批准金额", value: "¥120,000.00", emphasis: true },
      { label: "财务已实付", value: "¥0.00" }
    ]);

    await bindings.confirmVoidApproved({
      reason: "  重复发起急付单，不再打款  ",
      password: "MyLoginPass@2026"
    });
    await nextTick();

    expect(runtime.abandonTemporaryContractAdvance).toHaveBeenCalledTimes(1);
    expect(runtime.abandonTemporaryContractAdvance).toHaveBeenCalledWith("adv-1", {
      expectedUpdatedAt: "2026-12-28T10:00:00.000Z",
      reason: "重复发起急付单，不再打款",
      confirmationPassword: "MyLoginPass@2026"
    });
    expect(bindings.voidApprovedDialogVisible.value).toBe(false);
    expect(bindings.voidApprovedLoading.value).toBe(false);
    expect(bindings.feedbackSuccess.value).toBe(
      "已作废该笔未实付待补合同暂付款，已移出待付款队列。"
    );
    expect(runtime.fetchTemporaryContractAdvanceDetail).toHaveBeenCalledTimes(2);
    expect(bindings.detail.value?.item.status).toBe("abandoned");

    scope.stop();
  });

  it("keeps dialog open with error & structured errorCode on failure, and resets dialog state on route switch", async () => {
    const adv1 = makeApprovedUnpaidDetail("adv-1", { canVoidApproved: true });
    const adv2 = makeApprovedUnpaidDetail("adv-2", { canVoidApproved: false });
    runtime.fetchTemporaryContractAdvanceDetail
      .mockResolvedValueOnce(adv1)
      .mockResolvedValueOnce(adv2);
    runtime.abandonTemporaryContractAdvance.mockRejectedValueOnce(
      Object.assign(new Error("当前登录密码不正确"), {
        status: 400,
        code: "INVALID_CONFIRMATION_PASSWORD"
      })
    );

    const { bindings, scope } = setupDetailPage();
    for (const hook of runtime.mounted) {
      await hook();
    }
    await nextTick();

    bindings.openVoidApprovedDialog();
    await bindings.confirmVoidApproved({ reason: "业务取消", password: "wrong-password" });
    await nextTick();

    expect(bindings.voidApprovedDialogVisible.value).toBe(true);
    expect(bindings.voidApprovedError.value).toBe("当前登录密码不正确");
    expect(bindings.voidApprovedErrorCode.value).toBe("INVALID_CONFIRMATION_PASSWORD");
    expect(runtime.fetchTemporaryContractAdvanceDetail).toHaveBeenCalledTimes(1);

    // Switch route -> transient void dialog state and error must be completely reset
    runtime.route.params.advanceId = "adv-2";
    await nextTick();
    await Promise.resolve();
    await nextTick();

    expect(bindings.voidApprovedDialogVisible.value).toBe(false);
    expect(bindings.voidApprovedLoading.value).toBe(false);
    expect(bindings.voidApprovedError.value).toBe("");
    expect(bindings.voidApprovedErrorCode.value).toBeNull();
    expect(bindings.detail.value?.item.id).toBe("adv-2");

    // When canVoidApproved is false on adv-2, opening or confirming is strictly blocked
    bindings.openVoidApprovedDialog();
    expect(bindings.voidApprovedDialogVisible.value).toBe(false);
    await bindings.confirmVoidApproved({ reason: "不应触发", password: "secret" });
    expect(runtime.abandonTemporaryContractAdvance).toHaveBeenCalledTimes(1);

    scope.stop();
  });

  it("discards stale in-flight void completion after switching routes", async () => {
    const adv1 = makeApprovedUnpaidDetail("adv-1", { canVoidApproved: true });
    const adv2 = makeApprovedUnpaidDetail("adv-2", { canVoidApproved: true });
    runtime.fetchTemporaryContractAdvanceDetail
      .mockResolvedValueOnce(adv1)
      .mockResolvedValueOnce(adv2);

    const slowVoid = deferred<{ id: string; code: string; status: string }>();
    runtime.abandonTemporaryContractAdvance.mockReturnValueOnce(slowVoid.promise);

    const { bindings, scope } = setupDetailPage();
    for (const hook of runtime.mounted) {
      await hook();
    }
    await nextTick();

    bindings.openVoidApprovedDialog();
    const voidPromise = bindings.confirmVoidApproved({ reason: "旧单作废", password: "pw" });
    expect(bindings.voidApprovedLoading.value).toBe(true);

    // Switch route while void request is still in-flight
    runtime.route.params.advanceId = "adv-2";
    await nextTick();
    await Promise.resolve();
    await nextTick();

    expect(bindings.voidApprovedDialogVisible.value).toBe(false);
    expect(bindings.voidApprovedLoading.value).toBe(false);
    expect(bindings.detail.value?.item.id).toBe("adv-2");

    // Stale void for adv-1 finishes late -> must NOT overwrite feedback or trigger reload on adv-2
    slowVoid.resolve({ id: "adv-1", code: "ZFK-adv-1", status: "abandoned" });
    await voidPromise;
    await nextTick();

    expect(bindings.feedbackSuccess.value).toBe("");
    expect(runtime.fetchTemporaryContractAdvanceDetail).toHaveBeenCalledTimes(2);

    scope.stop();
  });

  it("handles void failure and success properly when page is opened via advance code route param", async () => {
    runtime.route.params.advanceId = "ZFK-adv-uuid-1";
    runtime.route.path = "/待补合同暂付款/ZFK-adv-uuid-1";

    const approvedDetail = makeApprovedUnpaidDetail("adv-uuid-1", {
      canVoidApproved: true,
      canExecute: true
    });
    const abandonedDetail = makeApprovedUnpaidDetail("adv-uuid-1", {
      canVoidApproved: false,
      canExecute: false
    });
    abandonedDetail.item.status = "abandoned";
    abandonedDetail.item.statusLabel = "已放弃";

    runtime.fetchTemporaryContractAdvanceDetail
      .mockResolvedValueOnce(approvedDetail)
      .mockResolvedValueOnce(abandonedDetail);
    runtime.abandonTemporaryContractAdvance
      .mockRejectedValueOnce(
        Object.assign(new Error("当前登录密码不正确"), {
          status: 400,
          code: "INVALID_CONFIRMATION_PASSWORD"
        })
      )
      .mockResolvedValueOnce({
        id: "adv-uuid-1",
        code: "ZFK-adv-uuid-1",
        status: "abandoned"
      });

    const { bindings, scope } = setupDetailPage();
    for (const hook of runtime.mounted) {
      await hook();
    }
    await nextTick();

    // 1) Failure path under code route must NOT swallow error or errorCode
    bindings.openVoidApprovedDialog();
    await bindings.confirmVoidApproved({ reason: "按单号进入作废", password: "wrong-password" });
    await nextTick();

    expect(bindings.voidApprovedDialogVisible.value).toBe(true);
    expect(bindings.voidApprovedLoading.value).toBe(false);
    expect(bindings.voidApprovedError.value).toBe("当前登录密码不正确");
    expect(bindings.voidApprovedErrorCode.value).toBe("INVALID_CONFIRMATION_PASSWORD");
    expect(runtime.fetchTemporaryContractAdvanceDetail).toHaveBeenCalledTimes(1);

    // 2) Retry success path under code route must close dialog, set success message, and reload detail
    await bindings.confirmVoidApproved({ reason: "按单号进入作废", password: "RightPass@2026" });
    await nextTick();

    expect(runtime.abandonTemporaryContractAdvance).toHaveBeenLastCalledWith("adv-uuid-1", {
      expectedUpdatedAt: "2026-12-28T10:00:00.000Z",
      reason: "按单号进入作废",
      confirmationPassword: "RightPass@2026"
    });
    expect(bindings.voidApprovedDialogVisible.value).toBe(false);
    expect(bindings.voidApprovedLoading.value).toBe(false);
    expect(bindings.voidApprovedError.value).toBe("");
    expect(bindings.voidApprovedErrorCode.value).toBeNull();
    expect(bindings.feedbackSuccess.value).toBe(
      "已作废该笔未实付待补合同暂付款，已移出待付款队列。"
    );
    expect(runtime.fetchTemporaryContractAdvanceDetail).toHaveBeenCalledTimes(2);
    expect(bindings.detail.value?.item.status).toBe("abandoned");

    scope.stop();
  });

  it("keeps draft abandon passwordless and strictly separate from voidApproved", async () => {
    const draftDetail = makeDetail("adv-draft", "草稿暂付款", "5000000");
    draftDetail.item.status = "draft";
    draftDetail.capabilities.canRevise = true;
    draftDetail.capabilities.canAbandon = true;
    draftDetail.capabilities.canVoidApproved = false;

    runtime.fetchTemporaryContractAdvanceDetail.mockResolvedValue(draftDetail);
    runtime.abandonTemporaryContractAdvance.mockResolvedValueOnce({
      id: "adv-draft",
      code: "ZFK-adv-draft",
      status: "abandoned"
    });

    const { bindings, scope } = setupDetailPage();
    for (const hook of runtime.mounted) {
      await hook();
    }
    await nextTick();

    await bindings.confirmAbandon({ reason: "草稿不再需要" });
    expect(runtime.abandonTemporaryContractAdvance).toHaveBeenCalledWith("adv-draft", {
      expectedUpdatedAt: "2026-12-14T01:00:00.000Z",
      reason: "草稿不再需要"
    });
    const draftCall = runtime.abandonTemporaryContractAdvance.mock.calls[0]?.[1] as Record<
      string,
      unknown
    >;
    expect(draftCall.confirmationPassword).toBeUndefined();

    scope.stop();
  });

  it.each([
    { roleLabel: "出纳", roleKeys: ["finance_staff"], canExecute: true, expectExecForm: true },
    { roleLabel: "财务主管", roleKeys: ["finance_director"], canExecute: true, expectExecForm: true },
    { roleLabel: "原申请人", roleKeys: ["contract_staff"], canExecute: false, expectExecForm: false },
    { roleLabel: "综合部主管", roleKeys: ["comprehensive_director"], canExecute: false, expectExecForm: false }
  ])(
    "renders void entry inside Finance Payment Execution card for $roleLabel without exposing draft/revision editor",
    async ({ roleKeys, canExecute, expectExecForm }) => {
      runtime.user = { id: "u-actor", roleKeys, globalRoleKeys: roleKeys };
      runtime.fetchTemporaryContractAdvanceDetail.mockResolvedValueOnce(
        makeApprovedUnpaidDetail("adv-1", {
          canRevise: false,
          canAbandon: false,
          canExecute,
          canVoidApproved: true
        })
      );

      const { root, unmount } = mountDetailPageView();
      try {
        await flushRender();

        const cards = allNodes(root).filter((n) => n.tag === "t-card-stub");
        const cardTitles = cards.map((c) => String(c.props.title ?? ""));
        expect(cardTitles).toContain("财务实付登记与银行回单");
        expect(cardTitles).not.toContain("草稿编辑与重新提交");
        expect(cardTitles).not.toContain("退回修订与重新提交");

        const financeCard = cards.find((c) => c.props.title === "财务实付登记与银行回单")!;
        const voidBtn = allNodes(financeCard).find(
          (n) => n.tag === "t-button-stub" && nodeText(n).includes("作废本急付单")
        );
        expect(voidBtn).toBeDefined();
        expect(voidBtn?.props.theme).toBe("danger");
        expect(voidBtn?.props.variant).toBe("outline");

        const financeCardText = nodeText(financeCard);
        if (expectExecForm) {
          expect(financeCardText).toContain("上传银行打款回单");
        } else {
          expect(financeCardText).not.toContain("上传银行打款回单");
          expect(financeCardText).toContain("¥0.00");
          expect(financeCardText).toContain("移出财务待付款队列");
        }
      } finally {
        unmount();
      }
    }
  );

  it("opens independent SensitiveActionDialog on click, displays 5 facts, requires reason & password, and submits void", async () => {
    runtime.user = {
      id: "u-comp",
      roleKeys: ["comprehensive_director"],
      globalRoleKeys: ["comprehensive_director"]
    };
    const approved = makeApprovedUnpaidDetail("adv-1", {
      canRevise: false,
      canAbandon: false,
      canExecute: false,
      canVoidApproved: true
    });
    const abandoned = makeApprovedUnpaidDetail("adv-1", {
      canRevise: false,
      canAbandon: false,
      canExecute: false,
      canVoidApproved: false
    });
    abandoned.item.status = "abandoned";
    abandoned.item.statusLabel = "已放弃";
    runtime.fetchTemporaryContractAdvanceDetail
      .mockResolvedValueOnce(approved)
      .mockResolvedValueOnce(abandoned);
    runtime.abandonTemporaryContractAdvance.mockResolvedValueOnce({
      id: "adv-1",
      code: "ZFK-adv-1",
      status: "abandoned"
    });

    const { root, unmount } = mountDetailPageView();
    try {
      await flushRender();

      // Dialog is closed initially
      expect(
        allNodes(root).find(
          (n) => n.tag === "t-dialog-stub" && String(n.props.header ?? "").includes("确认作废已批准未实付急付单")
        )
      ).toBeUndefined();

      // Click「作废本急付单」
      const voidBtn = allNodes(root).find(
        (n) => n.tag === "t-button-stub" && nodeText(n).includes("作废本急付单")
      )!;
      (voidBtn.props.onClick as () => void)();
      await flushRender();

      const dialog = allNodes(root).find(
        (n) => n.tag === "t-dialog-stub" && String(n.props.header ?? "").includes("确认作废已批准未实付急付单")
      )!;
      expect(dialog).toBeDefined();

      const dialogContent = nodeText(dialog);
      expect(dialogContent).toContain("ZFK-adv-1");
      expect(dialogContent).toContain("P001 贵阳示范项目");
      expect(dialogContent).toContain("收款方-adv-1");
      expect(dialogContent).toContain("¥120,000.00");
      expect(dialogContent).toContain("¥0.00");

      const reasonInput = allNodes(dialog).find((n) => n.tag === "t-textarea-stub")!;
      const passwordInput = allNodes(dialog).find(
        (n) => n.tag === "t-input-stub" && n.props.type === "password"
      )!;
      expect(reasonInput).toBeDefined();
      expect(passwordInput).toBeDefined();

      const confirmBtn = allNodes(dialog).find(
        (n) => n.tag === "t-button-stub" && nodeText(n).includes("确认作废本急付单")
      )!;
      expect(confirmBtn.props.theme).toBe("danger");

      // Submitting without reason/password is blocked by SensitiveActionDialog validation
      (confirmBtn.props.onClick as () => void)();
      await flushRender();
      expect(runtime.abandonTemporaryContractAdvance).not.toHaveBeenCalled();

      // Fill reason and password and confirm
      (reasonInput.props["onUpdate:modelValue"] as (v: string) => void)("重复单取消打款");
      (passwordInput.props["onUpdate:modelValue"] as (v: string) => void)("DirectorPass@2026");
      await nextTick();
      (confirmBtn.props.onClick as () => void)();
      await flushRender();

      expect(runtime.abandonTemporaryContractAdvance).toHaveBeenCalledWith("adv-1", {
        expectedUpdatedAt: "2026-12-28T10:00:00.000Z",
        reason: "重复单取消打款",
        confirmationPassword: "DirectorPass@2026"
      });
      expect(runtime.fetchTemporaryContractAdvanceDetail).toHaveBeenCalledTimes(2);
    } finally {
      unmount();
    }
  });

  it("hides Finance Payment Execution card and draft editor when actor cannot execute, cannot void, and has no executions", async () => {
    runtime.user = { id: "u-viewer", roleKeys: ["budget_director"], globalRoleKeys: ["budget_director"] };
    runtime.fetchTemporaryContractAdvanceDetail.mockResolvedValueOnce(
      makeApprovedUnpaidDetail("adv-1", {
        canRevise: false,
        canAbandon: false,
        canExecute: false,
        canVoidApproved: false
      })
    );

    const { root, unmount } = mountDetailPageView();
    try {
      await flushRender();
      const cardTitles = allNodes(root)
        .filter((n) => n.tag === "t-card-stub")
        .map((c) => String(c.props.title ?? ""));
      expect(cardTitles).not.toContain("财务实付登记与银行回单");
      expect(cardTitles).not.toContain("草稿编辑与重新提交");
      expect(cardTitles).not.toContain("退回修订与重新提交");
    } finally {
      unmount();
    }
  });

  it("hides bottom ApprovalProgressPanel document download when detail status is abandoned and enables it when approved_pending_payment (P1-7)", async () => {
    const approved = makeApprovedUnpaidDetail("adv-active", {
      canVoidApproved: true
    });
    const abandoned = makeApprovedUnpaidDetail("adv-voided", {
      canVoidApproved: false
    });
    abandoned.item.status = "abandoned";
    abandoned.item.statusLabel = "已放弃";

    runtime.fetchTemporaryContractAdvanceDetail.mockResolvedValueOnce(approved);
    const activeView = mountDetailPageView();
    try {
      await flushRender();
      const activePanels = allNodes(activeView.root).filter(
        (n) =>
          n.props["data-testid"] === "bottom-approval-progress-panel" &&
          n.props.businessType === "temporary_contract_advance"
      );
      expect(activePanels).toHaveLength(1);
      expect(activePanels[0]?.props.businessId).toBe("adv-active");
      expect(activePanels[0]?.props.hideDocumentDownload).toBe(false);
    } finally {
      activeView.unmount();
    }

    runtime.route.params.advanceId = "adv-voided";
    runtime.fetchTemporaryContractAdvanceDetail.mockResolvedValueOnce(abandoned);
    const voidedView = mountDetailPageView();
    try {
      await flushRender();
      const voidedPanels = allNodes(voidedView.root).filter(
        (n) =>
          n.props["data-testid"] === "bottom-approval-progress-panel" &&
          n.props.businessType === "temporary_contract_advance"
      );
      expect(voidedPanels).toHaveLength(1);
      expect(voidedPanels[0]?.props.businessId).toBe("adv-voided");
      expect(voidedPanels[0]?.props.hideDocumentDownload).toBe(true);
    } finally {
      voidedView.unmount();
    }
  });
});
