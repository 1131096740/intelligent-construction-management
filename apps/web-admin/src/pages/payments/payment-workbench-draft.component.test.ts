import type { RoleKey } from "@jiangkong/shared-domain";
import { createSSRApp, defineComponent, effectScope, h, nextTick, reactive } from "vue";
import { renderToString } from "vue/server-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { UserFormDraftDetail } from "../../api/user-form-draft.api";
import { useAuthStore } from "../../auth/auth.store";
import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";

const runtime = vi.hoisted(() => ({
  route: {
    path: "/付款工作台",
    query: {} as Record<string, string>,
    hash: ""
  },
  routerPush: vi.fn(),
  routerReplace: vi.fn(),
  mounted: [] as Array<() => unknown>,
  fetchProjects: vi.fn(),
  fetchPaymentContractOptions: vi.fn(),
  fetchPaymentCreateCapability: vi.fn(),
  fetchContractPaymentApplication: vi.fn(),
  fetchAffiliateContractPaymentApplication: vi.fn(),
  fetchSignedSettlementPaymentBasis: vi.fn(),
  createPaymentRequest: vi.fn(),
  fetchUserFormDraft: vi.fn(),
  createUserFormDraft: vi.fn(),
  updateUserFormDraft: vi.fn(),
  deleteUserFormDraft: vi.fn(),
  listUserFormDrafts: vi.fn(),
  messageSuccess: vi.fn()
}));

vi.mock("vue", async (original) => ({
  ...(await original<typeof import("vue")>()),
  onMounted: (fn: () => unknown) => runtime.mounted.push(fn),
  onBeforeUnmount: () => undefined,
  useSSRContext: () => ({ modules: new Set<string>() })
}));

vi.mock("vue-router", async (original) => ({
  ...(await original<typeof import("vue-router")>()),
  useRoute: () => runtime.route,
  useRouter: () => ({
    push: runtime.routerPush,
    replace: runtime.routerReplace
  }),
  onBeforeRouteLeave: () => undefined,
  onBeforeRouteUpdate: () => undefined
}));

vi.mock("tdesign-vue-next", () => ({
  MessagePlugin: {
    success: runtime.messageSuccess
  }
}));

vi.mock("../../api/core-flow-read.api", () => ({
  fetchProjects: runtime.fetchProjects,
  fetchPaymentContractOptions: runtime.fetchPaymentContractOptions,
  fetchPaymentCreateCapability: runtime.fetchPaymentCreateCapability,
  fetchContractPaymentApplication: runtime.fetchContractPaymentApplication,
  fetchAffiliateContractPaymentApplication: runtime.fetchAffiliateContractPaymentApplication,
  createPaymentRequest: runtime.createPaymentRequest
}));

vi.mock("../../api/signed-contract-settlement.api", () => ({
  fetchSignedSettlementPaymentBasis: runtime.fetchSignedSettlementPaymentBasis
}));

vi.mock("../../api/user-form-draft.api", async (original) => ({
  ...(await original<typeof import("../../api/user-form-draft.api")>()),
  fetchUserFormDraft: runtime.fetchUserFormDraft,
  createUserFormDraft: runtime.createUserFormDraft,
  updateUserFormDraft: runtime.updateUserFormDraft,
  deleteUserFormDraft: runtime.deleteUserFormDraft,
  listUserFormDrafts: runtime.listUserFormDrafts
}));

import PaymentWorkbenchPage from "./PaymentWorkbenchPage.vue";

interface WorkbenchBindings {
  createForm: {
    projectId: string;
    contractOptionValue: string;
    settlementOptionValue: string;
    signedSettlementId: string;
    sourceType: string;
    code: string;
    requestedAmountYuan: string;
    paymentMatter: string;
    amountCalculationExplanation: string;
  };
  draftRecheckWarnings: { value: string[] };
  contractSelectOptions: { value: Array<{ label: string; value: string; disabled: boolean }> };
  contractPaymentRoute: { value: string };
  selectedContractTypeBadges: {
    value: {
      categoryLabel: string;
      settlementBadge: { label: string; shortLabel: string; tone: string } | null;
      combinedLabel: string;
    } | null;
  };
  selectedContractAmountText: { value: string };
  selectedContractAllowedMethodsSummary: { value: string };
  showSettlementBlockedGuidance: { value: boolean };
  showSettlementBlockedActions: { value: boolean };
  settlementBlockedTitle: { value: string };
  settlementBlockedMessage: { value: string };
  canOpenSignedSettlementRegistration: { value: boolean };
  canOpenProjectWorkbench: { value: boolean };
  canOpenAffiliateSettlementRegistration: { value: boolean };
  canViewSelectedContractDetail: { value: boolean };
  payableContractCount: { value: number };
  showNoPayableContractsNotice: { value: boolean };
  selectedContractHint: { value: string };
  noPayableContractsMessage: { value: string };
  goToTemporaryContractAdvances: () => void;
  goToSignedSettlementRegistration: () => void;
  goToSelectedContractDetail: () => void;
  clearContractSelectionState: (bypass?: unknown) => void;
  formDraft: {
    draftId: { value: string | null };
    saveDraft: () => Promise<UserFormDraftDetail | null>;
    restoreFromDraftId: (id: string) => Promise<UserFormDraftDetail | null>;
    consumeDraft: () => Promise<boolean>;
  };
  submitDisabledReason: { value: string };
  messageErrorSource: { value: string };
  invoiceSlotDraft: {
    value: {
      invoiceType: string;
      invoiceNumber: string;
      taxRatePercent: string;
      taxInclusiveAmountYuan: string;
      attachmentNote: string;
    };
  };
  confirmationItems: { value: Array<{ label: string; value: string }> };
  clearSourceState: () => void;
  submitCreatePayment: () => Promise<void>;
}

function setAuthenticatedRoles(roleKeys: RoleKey[], globalRoleKeys: RoleKey[] = []) {
  const storeRegistry = createStoreRegistry();
  setActiveStoreRegistry(storeRegistry);
  const authStore = useAuthStore();
  authStore.user = {
    id: "user-1",
    name: "测试人员",
    phone: "13800138000",
    mustChangePassword: false,
    roleKeys,
    globalRoleKeys
  };
  return storeRegistry;
}

function setupWorkbench(roleKeys?: RoleKey[], globalRoleKeys: RoleKey[] = []) {
  if (roleKeys) {
    setAuthenticatedRoles(roleKeys, globalRoleKeys);
  }
  const scope = effectScope();
  const bindings = scope.run(() =>
    (
      PaymentWorkbenchPage as unknown as {
        setup: (props: object, ctx: { expose: () => void; emit: () => void }) => WorkbenchBindings;
      }
    ).setup({}, { expose() {}, emit() {} })
  );
  if (!bindings) throw new Error("Failed to setup PaymentWorkbenchPage");
  return { bindings, scope };
}

function passthroughStub(name: string, tag = "div") {
  return defineComponent({
    name,
    inheritAttrs: false,
    setup(_props, { attrs, slots }) {
      return () =>
        h(tag, { "data-stub": name, ...attrs }, [
          slots.default?.(),
          slots.header?.(),
          slots.actions?.(),
          slots.operation?.()
        ]);
    }
  });
}

async function renderBlockedAlertHtml(options: {
  roleKeys: RoleKey[];
  globalRoleKeys?: RoleKey[];
  contractOptionValue: string;
}) {
  const storeRegistry = setAuthenticatedRoles(options.roleKeys, options.globalRoleKeys ?? []);
  let captured: WorkbenchBindings | undefined;
  const sfc = PaymentWorkbenchPage as unknown as {
    setup: (props: object, ctx: { expose: () => void; emit: () => void }) => WorkbenchBindings;
    render?: (...args: unknown[]) => unknown;
    ssrRender?: (...args: unknown[]) => unknown;
  };
  const Wrapped = defineComponent({
    ...sfc,
    setup(props, ctx) {
      const result = sfc.setup(props, ctx as unknown as { expose: () => void; emit: () => void });
      captured = result;
      return result;
    }
  });
  const app = createSSRApp({
    render: () => h(Wrapped)
  });
  app.use(storeRegistry);
  for (const name of [
    "TAlert",
    "TButton",
    "TDialog",
    "TInput",
    "TInputNumber",
    "TRadio",
    "TRadioGroup",
    "TSelect",
    "TSpace",
    "TTag",
    "TTextarea"
  ]) {
    app.component(name, passthroughStub(name, name === "TButton" ? "button" : "div"));
  }
  // Prime setup once, trigger onMounted + select contract, then render snapshot
  const preScope = effectScope();
  await renderToString(app);
  if (!captured) {
    preScope.stop();
    throw new Error("PaymentWorkbenchPage setup did not run");
  }
  for (const hook of runtime.mounted) {
    await hook();
  }
  captured.createForm.contractOptionValue = options.contractOptionValue;
  captured.clearContractSelectionState(true);
  await nextTick();
  await new Promise((resolve) => setTimeout(resolve, 0));
  const secondApp = createSSRApp({
    render: () =>
      h(
        defineComponent({
          setup: () => captured!,
          render: sfc.render,
          ssrRender: sfc.ssrRender
        })
      )
  });
  secondApp.use(storeRegistry);
  for (const name of [
    "TAlert",
    "TButton",
    "TDialog",
    "TInput",
    "TInputNumber",
    "TRadio",
    "TRadioGroup",
    "TSelect",
    "TSpace",
    "TTag",
    "TTextarea"
  ]) {
    secondApp.component(name, passthroughStub(name, name === "TButton" ? "button" : "div"));
  }
  const html = await renderToString(secondApp);
  preScope.stop();
  return { html, bindings: captured };
}

describe("PaymentWorkbenchPage unified draft integration", () => {
  beforeEach(() => {
    setActiveStoreRegistry(undefined);
    runtime.route = reactive({
      path: "/付款工作台",
      query: {},
      hash: ""
    });
    runtime.mounted.length = 0;
    runtime.routerPush.mockReset();
    runtime.routerReplace.mockReset();
    runtime.fetchProjects.mockReset();
    runtime.fetchPaymentContractOptions.mockReset();
    runtime.fetchPaymentCreateCapability.mockReset();
    runtime.fetchContractPaymentApplication.mockReset();
    runtime.fetchAffiliateContractPaymentApplication.mockReset();
    runtime.fetchSignedSettlementPaymentBasis.mockReset();
    runtime.createPaymentRequest.mockReset();
    runtime.fetchUserFormDraft.mockReset();
    runtime.createUserFormDraft.mockReset();
    runtime.updateUserFormDraft.mockReset();
    runtime.deleteUserFormDraft.mockReset();
    runtime.listUserFormDrafts.mockReset();
    runtime.listUserFormDrafts.mockResolvedValue({
      items: [],
      availableActions: ["create_draft", "update_draft", "delete_draft"]
    });
    runtime.messageSuccess.mockReset();

    runtime.fetchProjects.mockResolvedValue([
      { id: "proj-1", code: "P001", name: "贵阳示范项目" }
    ]);
    runtime.fetchPaymentCreateCapability.mockResolvedValue({
      projectId: "proj-1",
      availableActions: ["create_payment"],
      businessEntry: undefined
    });
    runtime.fetchPaymentContractOptions.mockResolvedValue([
      {
        contractId: "con-1",
        contractVersionId: "cv-1",
        contractNo: "HT-2026-001",
        title: "钢筋采购合同",
        counterparty: "贵州钢材有限公司",
        contractTypeKey: "material_purchase",
        canCreatePayment: true,
        canApplyContractDirectPayment: false,
        settlements: [
          {
            settlementId: "set-1",
            settlementNo: "JS-2026-001",
            periodLabel: "第1期",
            statusLabel: "已生效",
            canCreatePayment: true,
            payableAmountCents: "300000",
            paidAmountCents: "200000"
          }
        ]
      }
    ]);
    runtime.fetchSignedSettlementPaymentBasis.mockResolvedValue({
      confirmedYuan: "5000.00",
      latestConfirmed: {
        id: "signed-set-1",
        number: "QS-001",
        amountYuan: "5000.00"
      },
      downstreamCapacity: {
        recordedPaidYuan: "2000.00",
        outstandingYuan: "0.00",
        wholeCentLimit: "300000",
        unsettledAdvanceYuan: "0.00",
        overpayYuan: "0.00",
        suspended: false
      }
    });
  });

  it("restores draft from route query and warns when available capacity shrinks below requested amount", async () => {
    runtime.route.query = { draftId: "draft-pay-1" };
    runtime.fetchUserFormDraft.mockResolvedValue({
      id: "draft-pay-1",
      formKey: "payment_request",
      schemaVersion: 1,
      revision: 2,
      title: "贵阳示范项目 · HT-2026-001",
      amountText: "¥4,500.00",
      projectId: "proj-1",
      scopeKey: null,
      attachmentCount: 0,
      createdAt: "2026-12-11T08:00:00.000Z",
      updatedAt: "2026-12-11T08:10:00.000Z",
      payload: {
        projectId: "proj-1",
        contractOptionValue: "cv-1",
        settlementOptionValue: "",
        signedSettlementId: "signed-set-1",
        sourceType: "signed_settlement",
        code: "FK-2026-888",
        requestedAmountYuan: "4500.00",
        savedCapacitySnapshot: {
          projectId: "proj-1",
          contractVersionId: "cv-1",
          signedSettlementId: "signed-set-1",
          maxRequestableCents: "500000"
        }
      },
      attachments: []
    });

    const { bindings, scope } = setupWorkbench();
    for (const hook of runtime.mounted) {
      await hook();
    }

    expect(runtime.fetchUserFormDraft).toHaveBeenCalledWith("draft-pay-1");
    expect(bindings.createForm.code).toBe("FK-2026-888");
    expect(bindings.createForm.requestedAmountYuan).toBe("4500.00");
    expect(bindings.createForm.sourceType).toBe("signed_settlement");
    expect(bindings.draftRecheckWarnings.value.length).toBeGreaterThanOrEqual(2);
    expect(bindings.draftRecheckWarnings.value.join("；")).toContain("当前可申请额度已由");
    expect(bindings.draftRecheckWarnings.value.join("；")).toContain("已超过当前最新可申请额度");

    scope.stop();
  });

  it("warns when restored draft references an unavailable project or contract", async () => {
    runtime.fetchUserFormDraft.mockResolvedValue({
      id: "draft-pay-stale",
      formKey: "payment_request",
      schemaVersion: 1,
      revision: 1,
      title: "已停用项目草稿",
      amountText: "¥1,000.00",
      projectId: "proj-deleted",
      scopeKey: null,
      attachmentCount: 0,
      createdAt: "2026-12-11T08:00:00.000Z",
      updatedAt: "2026-12-11T08:05:00.000Z",
      payload: {
        projectId: "proj-deleted",
        contractOptionValue: "con-missing::cv-missing",
        sourceType: "signed_settlement",
        code: "FK-2026-999",
        requestedAmountYuan: "1000.00"
      },
      attachments: []
    });

    const { bindings, scope } = setupWorkbench();
    for (const hook of runtime.mounted) {
      await hook();
    }
    await bindings.formDraft.restoreFromDraftId("draft-pay-stale");

    expect(bindings.draftRecheckWarnings.value.join("；")).toContain("草稿原选项目已失效");
    scope.stop();
  });

  it("saves draft and auto-consumes it upon successful payment submission", async () => {
    runtime.createUserFormDraft.mockResolvedValue({
      id: "draft-pay-new",
      formKey: "payment_request",
      schemaVersion: 1,
      revision: 1,
      title: "贵阳示范项目 · HT-2026-001",
      amountText: "¥2,000.00",
      projectId: "proj-1",
      scopeKey: null,
      attachmentCount: 0,
      createdAt: "2026-12-11T08:00:00.000Z",
      updatedAt: "2026-12-11T08:00:00.000Z",
      payload: {},
      attachments: []
    });
    runtime.createPaymentRequest.mockResolvedValue({ code: "FK-2026-777" });
    runtime.deleteUserFormDraft.mockResolvedValue({ deleted: true, id: "draft-pay-new" });

    const { bindings, scope } = setupWorkbench();
    for (const hook of runtime.mounted) {
      await hook();
    }

    bindings.createForm.contractOptionValue = "cv-1";
    bindings.createForm.sourceType = "settlement";
    bindings.createForm.settlementOptionValue = "set-1";
    bindings.createForm.code = "FK-2026-777";
    bindings.createForm.requestedAmountYuan = "2000.00";

    const saved = await bindings.formDraft.saveDraft();
    expect(saved?.id).toBe("draft-pay-new");
    expect(runtime.createUserFormDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        formKey: "payment_request",
        projectId: "proj-1",
        attachments: []
      })
    );

    await bindings.submitCreatePayment();
    expect(runtime.createPaymentRequest).toHaveBeenCalledTimes(1);
    expect(runtime.deleteUserFormDraft).toHaveBeenCalledWith("draft-pay-new");
    expect(runtime.routerPush).toHaveBeenCalledWith("/付款管理/FK-2026-777");

    scope.stop();
  });

  it("explains empty project contracts and guides to temporary contract advances", async () => {
    runtime.fetchPaymentContractOptions.mockResolvedValue([]);

    const { bindings, scope } = setupWorkbench();
    for (const hook of runtime.mounted) {
      await hook();
    }

    expect(bindings.payableContractCount.value).toBe(0);
    expect(bindings.showNoPayableContractsNotice.value).toBe(true);
    expect(bindings.selectedContractHint.value).toContain("尚未录入可付款下游合同");
    expect(bindings.selectedContractHint.value).toContain("待补合同暂付款");
    expect(bindings.noPayableContractsMessage.value).toContain("待补合同暂付款");

    bindings.goToTemporaryContractAdvances();
    expect(runtime.routerPush).toHaveBeenCalledWith("/待补合同暂付款");

    scope.stop();
  });

  it("explains when all contracts in a project are unpayable and guides to temporary contract advances", async () => {
    runtime.fetchPaymentContractOptions.mockResolvedValue([
      {
        contractId: "con-draft-1",
        contractVersionId: "cv-draft-1",
        contractNo: "HT-2026-D1",
        contractName: "草稿合同1",
        counterparty: "供应商A",
        contractTypeKey: "material_purchase",
        canCreatePayment: false,
        paymentUnavailableReason: "合同尚未生效，不能发起付款",
        settlements: []
      },
      {
        contractId: "con-draft-2",
        contractVersionId: "cv-draft-2",
        contractNo: "HT-2026-D2",
        contractName: "草稿合同2",
        counterparty: "供应商B",
        contractTypeKey: "material_purchase",
        canCreatePayment: false,
        paymentUnavailableReason: "合同尚未归档确认，不能发起付款",
        settlements: []
      }
    ]);

    const { bindings, scope } = setupWorkbench();
    for (const hook of runtime.mounted) {
      await hook();
    }

    expect(bindings.payableContractCount.value).toBe(0);
    expect(bindings.showNoPayableContractsNotice.value).toBe(true);
    expect(bindings.selectedContractHint.value).toContain("2 份合同");
    expect(bindings.selectedContractHint.value).toContain("未生效或未确认可付款");
    expect(bindings.selectedContractHint.value).toContain("待补合同暂付款");

    scope.stop();
  });

  it("sorts payable contracts ahead of disabled contracts and shows searchable count hint", async () => {
    runtime.fetchPaymentContractOptions.mockResolvedValue([
      {
        contractId: "con-draft",
        contractVersionId: "cv-draft",
        contractNo: "HT-2026-000",
        contractName: "草稿合同",
        counterparty: "供应商A",
        contractTypeKey: "material_purchase",
        canCreatePayment: false,
        paymentUnavailableReason: "合同尚未生效",
        settlements: []
      },
      {
        contractId: "con-ok",
        contractVersionId: "cv-ok",
        contractNo: "HT-2026-002",
        contractName: "有效采购合同",
        counterparty: "供应商B",
        contractTypeKey: "material_purchase",
        canCreatePayment: true,
        settlements: []
      }
    ]);

    const { bindings, scope } = setupWorkbench();
    for (const hook of runtime.mounted) {
      await hook();
    }

    expect(bindings.payableContractCount.value).toBe(1);
    expect(bindings.showNoPayableContractsNotice.value).toBe(false);
    expect(bindings.contractSelectOptions.value.map((option) => option.value)).toEqual([
      "cv-ok",
      "cv-draft"
    ]);
    expect(bindings.selectedContractHint.value).toContain("1 份可付款合同");
    expect(bindings.selectedContractHint.value).toContain("搜索");

    scope.stop();
  });

  it("does not show the empty-contracts notice when loading contracts fails", async () => {
    runtime.fetchPaymentContractOptions.mockRejectedValue(new Error("网络异常"));

    const { bindings, scope } = setupWorkbench();
    for (const hook of runtime.mounted) {
      await hook();
    }

    expect(bindings.showNoPayableContractsNotice.value).toBe(false);
    expect(bindings.selectedContractHint.value).toContain("加载失败");

    scope.stop();
  });

  it("blocks over-limit payment requests in real time and avoids showing 重新读取项目 on submit errors", async () => {
    runtime.createPaymentRequest.mockRejectedValue(new Error("额度不足"));

    const { bindings, scope } = setupWorkbench();
    for (const hook of runtime.mounted) {
      await hook();
    }

    bindings.createForm.contractOptionValue = "cv-1";
    bindings.createForm.sourceType = "settlement";
    bindings.createForm.settlementOptionValue = "set-1";
    bindings.createForm.code = "FK-2026-OVER";
    bindings.createForm.requestedAmountYuan = "3000.01";

    expect(bindings.submitDisabledReason.value).toContain("超过当前可申请额度");
    expect(bindings.submitDisabledReason.value).toContain("¥3,000.01");
    expect(bindings.submitDisabledReason.value).toContain("¥3,000.00");

    await bindings.submitCreatePayment();
    expect(runtime.createPaymentRequest).not.toHaveBeenCalled();

    bindings.createForm.requestedAmountYuan = "2000.00";
    expect(bindings.submitDisabledReason.value).toBe("");
    await bindings.submitCreatePayment();
    expect(bindings.messageErrorSource.value).toBe("submit");

    scope.stop();
  });

  it("distinguishes effective contracts lacking payable balance from non-effective contracts instead of claiming 均未生效", async () => {
    runtime.fetchPaymentContractOptions.mockResolvedValue([
      {
        contractId: "con-effective-1",
        contractVersionId: "cv-effective-1",
        contractNo: "HT-2026-001",
        contractName: "钢材采购合同",
        counterparty: "钢材供应商",
        contractTypeKey: null,
        contractStatus: "effective",
        contractStatusLabel: "已生效",
        canCreatePayment: false,
        paymentUnavailableReason: null,
        settlements: []
      }
    ]);

    const { bindings, scope } = setupWorkbench();
    for (const hook of runtime.mounted) {
      await hook();
    }

    expect(bindings.payableContractCount.value).toBe(0);
    expect(bindings.noPayableContractsMessage.value).toContain("已生效");
    expect(bindings.noPayableContractsMessage.value).toContain("当前无剩余可申请结算额");
    expect(bindings.noPayableContractsMessage.value).not.toContain("均未生效");
    expect(bindings.selectedContractHint.value).toContain("已生效");
    expect(bindings.selectedContractHint.value).not.toContain("均未生效");
    expect(bindings.contractSelectOptions.value[0]?.label).toContain("已生效");

    scope.stop();
  });

  it("omits invoice summary when card is untouched and forwards filled invoice summary for settlement and signed_settlement", async () => {
    runtime.createPaymentRequest.mockResolvedValue({ code: "FK-2026-INV" });

    const { bindings, scope } = setupWorkbench();
    for (const hook of runtime.mounted) {
      await hook();
    }

    bindings.createForm.contractOptionValue = "cv-1";
    bindings.createForm.sourceType = "settlement";
    bindings.createForm.settlementOptionValue = "set-1";
    bindings.createForm.code = "FK-2026-INV-EMPTY";
    bindings.createForm.requestedAmountYuan = "1000.00";

    // Untouched invoice slot must not inject default 13% tax rate
    await bindings.submitCreatePayment();
    expect(runtime.createPaymentRequest).toHaveBeenCalledTimes(1);
    expect(runtime.createPaymentRequest.mock.calls[0]?.[0]).not.toHaveProperty(
      "amountCalculationExplanation"
    );

    // Fill invoice card and submit settlement payment
    bindings.createForm.code = "FK-2026-INV-1";
    bindings.invoiceSlotDraft.value = {
      invoiceType: "vat_special",
      invoiceNumber: "24449999",
      taxRatePercent: "9",
      taxInclusiveAmountYuan: "1090",
      attachmentNote: "已附数电票"
    };
    expect(
      bindings.confirmationItems.value.find((item) => item.label === "发票辅助信息")?.value
    ).toContain("税率 9%");

    await bindings.submitCreatePayment();
    expect(runtime.createPaymentRequest).toHaveBeenCalledTimes(2);
    expect(runtime.createPaymentRequest.mock.calls[1]?.[0]).toMatchObject({
      sourceType: "settlement",
      settlementId: "set-1",
      amountCalculationExplanation: expect.stringContaining("发票号：24449999")
    });
    expect(runtime.createPaymentRequest.mock.calls[1]?.[0]?.amountCalculationExplanation).toContain(
      "税率 9%"
    );

    // Switch to signed_settlement via the same handler as the UI select
    bindings.createForm.sourceType = "signed_settlement";
    bindings.clearSourceState();
    bindings.createForm.code = "FK-2026-INV-2";
    await nextTick();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await bindings.submitCreatePayment();
    expect(runtime.createPaymentRequest).toHaveBeenCalledTimes(3);
    expect(runtime.createPaymentRequest.mock.calls[2]?.[0]).toMatchObject({
      sourceType: "signed_settlement",
      signedSettlementId: "signed-set-1",
      amountCalculationExplanation: expect.stringContaining("票种：增值税专用发票")
    });

    scope.stop();
  });

  it("Handfeel B: shows mode badges and DingTalk-style blocked guidance when an other/standard contract has no confirmed settlements", async () => {
    runtime.fetchPaymentContractOptions.mockResolvedValue([
      {
        contractId: "con-other-1",
        contractVersionId: "cv-other-1",
        contractNo: "HT-2026-QT1",
        contractName: "场地保洁服务合同",
        counterparty: "保洁服务公司",
        contractTypeKey: "other",
        amountCents: "12000000",
        contractStatus: "effective",
        contractStatusLabel: "已生效",
        canCreatePayment: true,
        canApplyContractDirectPayment: false,
        settlements: []
      },
      {
        contractId: "con-mat-1",
        contractVersionId: "cv-mat-1",
        contractNo: "HT-2026-CL1",
        contractName: "混凝土采购合同",
        counterparty: "商砼公司",
        contractTypeKey: "material_purchase",
        amountCents: "50000000",
        contractStatus: "effective",
        contractStatusLabel: "已生效",
        canCreatePayment: true,
        canApplyContractDirectPayment: false,
        settlements: []
      },
      {
        contractId: "con-dir-1",
        contractVersionId: "cv-dir-1",
        contractNo: "HT-2026-ZF1",
        contractName: "常年法律顾问协议",
        counterparty: "律师事务所",
        contractTypeKey: "general_direct_payment",
        amountCents: "6000000",
        contractStatus: "effective",
        contractStatusLabel: "已生效",
        canCreatePayment: true,
        settlements: []
      }
    ]);
    runtime.fetchSignedSettlementPaymentBasis.mockResolvedValue({
      confirmedYuan: "0.00",
      latestConfirmed: null,
      downstreamCapacity: null
    });

    const { bindings, scope } = setupWorkbench(["contract_staff"]);
    for (const hook of runtime.mounted) {
      await hook();
    }

    // Verify option suffixes [需结算] vs [免结算直付]
    expect(bindings.contractSelectOptions.value[0]?.label).toContain("[需结算]");
    expect(bindings.contractSelectOptions.value[2]?.label).toContain("[免结算直付]");

    // 1. Select 'other' contract (auto-picks signed_settlement since settlements=[])
    bindings.createForm.contractOptionValue = "cv-other-1";
    bindings.clearContractSelectionState(true);
    await nextTick();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(bindings.contractPaymentRoute.value).toBe("settlement_required");
    expect(bindings.selectedContractTypeBadges.value).toMatchObject({
      categoryLabel: "其他合同",
      settlementBadge: { label: "需先结算后付款", tone: "primary" }
    });
    expect(bindings.selectedContractAmountText.value).toBe("¥120,000.00");
    expect(bindings.selectedContractAllowedMethodsSummary.value).toContain("合同预付款");
    expect(bindings.showSettlementBlockedGuidance.value).toBe(true);
    expect(bindings.canOpenSignedSettlementRegistration.value).toBe(true);
    expect(bindings.settlementBlockedTitle.value).toBe(
      "当前合同为其他合同（需先结算后付款），暂不可直接付款"
    );
    expect(bindings.settlementBlockedMessage.value).toContain("合同预付款");
    expect(bindings.settlementBlockedMessage.value).toContain("请联系合同部主管核对");
    expect(bindings.canViewSelectedContractDetail.value).toBe(true);

    bindings.goToSignedSettlementRegistration();
    expect(runtime.routerPush).toHaveBeenLastCalledWith({
      path: "/结算工作台/已签登记",
      query: { projectId: "proj-1", contractId: "con-other-1" }
    });

    bindings.goToSelectedContractDetail();
    expect(runtime.routerPush).toHaveBeenLastCalledWith("/合同管理/con-other-1");

    // 2. Select 'material_purchase' contract on 'settlement' source with 0 settlements
    bindings.createForm.contractOptionValue = "cv-mat-1";
    bindings.clearContractSelectionState(true);
    bindings.createForm.sourceType = "settlement";
    await nextTick();

    expect(bindings.showSettlementBlockedGuidance.value).toBe(true);
    expect(bindings.settlementBlockedTitle.value).toBe(
      "当前合同为材料采购合同（需先结算后付款），暂不可直接付款"
    );

    // 3. Select 'general_direct_payment' contract (compatibility via isDirectPaymentContract even without canApplyContractDirectPayment)
    bindings.createForm.contractOptionValue = "cv-dir-1";
    bindings.clearContractSelectionState(true);
    await nextTick();

    expect(bindings.contractPaymentRoute.value).toBe("generic_direct");
    expect(bindings.selectedContractTypeBadges.value).toMatchObject({
      categoryLabel: "其他合同",
      settlementBadge: { label: "免结算·按合同直付", tone: "warning" }
    });
    expect(bindings.showSettlementBlockedGuidance.value).toBe(false);

    scope.stop();
  });

  it("Handfeel B: suppresses dead /合同管理/:id link and routes to /项目经营 for off-book affiliate contract facts", async () => {
    runtime.fetchPaymentContractOptions.mockResolvedValue([
      {
        contractId: "aff-ledger-1",
        contractVersionId: null,
        contractSourceKind: "affiliate_contract_fact",
        affiliateContractFactId: "aff-fact-1",
        affiliateContractLedgerId: "aff-ledger-1",
        paymentSubjectType: "affiliate",
        contractNo: "BW-2026-QT1",
        contractName: "表外绿化协议",
        counterparty: "园林公司",
        contractTypeKey: "other",
        amountCents: "8000000",
        contractStatus: "effective",
        contractStatusLabel: "已生效",
        canCreatePayment: true,
        settlements: []
      }
    ]);
    runtime.fetchAffiliateContractPaymentApplication.mockResolvedValue({
      externalContractReference: "BW-2026-QT1",
      affiliateNameSnapshot: "华筑建工",
      isDirectPaymentContract: false,
      amountNature: "fixed",
      effectiveContractAmountCents: "8000000",
      totalConfirmedSettledCents: "0",
      actualPaidCents: "0",
      proxyPaidCents: "0",
      outstandingPaymentRequestCents: "0",
      remainingSettlementPayableCents: "0",
      remainingDirectPaymentCents: null,
      settlementFacts: [],
      latestConfirmedSignedSettlement: null
    });

    const { bindings, scope } = setupWorkbench(["contract_director"]);
    for (const hook of runtime.mounted) {
      await hook();
    }

    expect(bindings.contractSelectOptions.value[0]?.label).toContain("[表外 · 施工企业签约]");
    expect(bindings.contractSelectOptions.value[0]?.label).toContain("[需结算]");

    bindings.createForm.contractOptionValue = "aff-fact-1";
    bindings.clearContractSelectionState(true);
    await nextTick();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(bindings.showSettlementBlockedGuidance.value).toBe(true);
    expect(bindings.canOpenAffiliateSettlementRegistration.value).toBe(true);
    expect(bindings.canViewSelectedContractDetail.value).toBe(false);

    bindings.goToSelectedContractDetail();
    expect(runtime.routerPush).not.toHaveBeenCalled();

    bindings.goToSignedSettlementRegistration();
    expect(runtime.routerPush).toHaveBeenCalledWith({
      path: "/项目经营",
      query: { projectId: "proj-1" }
    });

    scope.stop();
  });

  it("hides 403-prone signed settlement button for comprehensive_staff and non-contract roles, while allowing contract_staff/contract_director with projectId + contractId", async () => {
    runtime.fetchPaymentContractOptions.mockResolvedValue([
      {
        contractId: "con-other-99",
        contractVersionId: "cv-other-99",
        contractNo: "HT-2026-QT99",
        contractName: "办公物业服务合同",
        counterparty: "物业服务公司",
        contractTypeKey: "other",
        amountCents: "9000000",
        contractStatus: "effective",
        contractStatusLabel: "已生效",
        canCreatePayment: true,
        canApplyContractDirectPayment: false,
        settlements: []
      }
    ]);
    runtime.fetchSignedSettlementPaymentBasis.mockResolvedValue({
      confirmedYuan: "0.00",
      latestConfirmed: null,
      downstreamCapacity: null
    });

    // 1. comprehensive_staff (综合员路雪娟): must NOT see settlement registration button and gets plain guidance.
    const staffRender = await renderBlockedAlertHtml({
      roleKeys: ["comprehensive_staff"],
      contractOptionValue: "cv-other-99"
    });
    expect(staffRender.bindings.showSettlementBlockedGuidance.value).toBe(true);
    expect(staffRender.bindings.canOpenSignedSettlementRegistration.value).toBe(false);
    expect(staffRender.bindings.settlementBlockedMessage.value).toContain(
      "请联系合同员或合同部主管在结算工作台补录已签结算"
    );
    expect(staffRender.html).not.toContain("payment-go-settlement-register-btn");
    expect(staffRender.html).toContain("payment-view-contract-detail-btn");
    staffRender.bindings.goToSignedSettlementRegistration();
    expect(runtime.routerPush).not.toHaveBeenCalled();

    // Other non-contract payment creators also cannot open signed settlement registration.
    for (const deniedRole of [
      "comprehensive_director",
      "material_staff",
      "material_director",
      "engineering_director",
      "project_manager"
    ] as RoleKey[]) {
      runtime.mounted.length = 0;
      const { bindings, scope } = setupWorkbench([deniedRole]);
      expect(bindings.canOpenSignedSettlementRegistration.value, deniedRole).toBe(false);
      bindings.goToSignedSettlementRegistration();
      expect(runtime.routerPush).not.toHaveBeenCalled();
      scope.stop();
    }

    // 2. contract_staff: sees button and passes BOTH projectId and contractId.
    runtime.mounted.length = 0;
    const contractStaffRender = await renderBlockedAlertHtml({
      roleKeys: ["contract_staff"],
      contractOptionValue: "cv-other-99"
    });
    expect(contractStaffRender.bindings.canOpenSignedSettlementRegistration.value).toBe(true);
    expect(contractStaffRender.html).toContain("payment-go-settlement-register-btn");
    contractStaffRender.bindings.goToSignedSettlementRegistration();
    expect(runtime.routerPush).toHaveBeenLastCalledWith({
      path: "/结算工作台/已签登记",
      query: { projectId: "proj-1", contractId: "con-other-99" }
    });

    // 3. contract_director: also allowed and passes BOTH projectId and contractId.
    runtime.mounted.length = 0;
    const { bindings: directorBindings, scope: directorScope } = setupWorkbench(["contract_director"]);
    for (const hook of runtime.mounted) {
      await hook();
    }
    directorBindings.createForm.contractOptionValue = "cv-other-99";
    directorBindings.clearContractSelectionState(true);
    await nextTick();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(directorBindings.canOpenSignedSettlementRegistration.value).toBe(true);
    directorBindings.goToSignedSettlementRegistration();
    expect(runtime.routerPush).toHaveBeenLastCalledWith({
      path: "/结算工作台/已签登记",
      query: { projectId: "proj-1", contractId: "con-other-99" }
    });
    directorScope.stop();
  });

  it("shows off-book affiliate settlement jump button only for roles with both /项目经营 access and project.affiliate_settlement_fact.record", async () => {
    runtime.fetchPaymentContractOptions.mockResolvedValue([
      {
        contractId: "aff-ledger-2",
        contractVersionId: null,
        contractSourceKind: "affiliate_contract_fact",
        affiliateContractFactId: "aff-fact-2",
        affiliateContractLedgerId: "aff-ledger-2",
        paymentSubjectType: "affiliate",
        contractNo: "BW-2026-QT2",
        contractName: "表外围挡协议",
        counterparty: "围挡工程公司",
        contractTypeKey: "other",
        amountCents: "5000000",
        contractStatus: "effective",
        contractStatusLabel: "已生效",
        canCreatePayment: true,
        settlements: []
      }
    ]);
    runtime.fetchAffiliateContractPaymentApplication.mockResolvedValue({
      externalContractReference: "BW-2026-QT2",
      affiliateNameSnapshot: "华筑建工",
      isDirectPaymentContract: false,
      amountNature: "fixed",
      effectiveContractAmountCents: "5000000",
      totalConfirmedSettledCents: "0",
      actualPaidCents: "0",
      proxyPaidCents: "0",
      outstandingPaymentRequestCents: "0",
      remainingSettlementPayableCents: "0",
      remainingDirectPaymentCents: null,
      settlementFacts: [],
      latestConfirmedSignedSettlement: null
    });

    // contract_director has both /项目经营 access and project.affiliate_settlement_fact.record -> button visible.
    const directorRender = await renderBlockedAlertHtml({
      roleKeys: ["contract_director"],
      contractOptionValue: "aff-fact-2"
    });
    expect(directorRender.bindings.canOpenAffiliateSettlementRegistration.value).toBe(true);
    expect(directorRender.bindings.showSettlementBlockedActions.value).toBe(true);
    expect(directorRender.html).toContain("payment-go-project-workbench-btn");

    // Roles with only read-only /项目经营 (project_manager, comprehensive_director, material_director),
    // only record perm without /项目经营 (contract_staff), or neither (comprehensive_staff) -> button hidden.
    for (const deniedRole of [
      "project_manager",
      "comprehensive_director",
      "material_director",
      "contract_staff",
      "comprehensive_staff",
      "material_staff"
    ] as RoleKey[]) {
      runtime.mounted.length = 0;
      runtime.routerPush.mockReset();
      const render = await renderBlockedAlertHtml({
        roleKeys: [deniedRole],
        contractOptionValue: "aff-fact-2"
      });
      expect(render.bindings.canOpenAffiliateSettlementRegistration.value, deniedRole).toBe(false);
      expect(render.bindings.showSettlementBlockedActions.value, deniedRole).toBe(false);
      expect(render.bindings.settlementBlockedMessage.value, deniedRole).toContain("请联系合同部");
      expect(render.html, deniedRole).not.toContain("payment-go-project-workbench-btn");
      render.bindings.goToSignedSettlementRegistration();
      expect(runtime.routerPush, deniedRole).not.toHaveBeenCalled();
    }
  });
});
