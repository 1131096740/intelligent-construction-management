import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { createSSRApp, defineComponent, effectScope, h, nextTick, reactive, type Component } from "vue";
import { renderToString } from "vue/server-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  SpotProcurementApiError,
  type SpotProcurementDetailReadModel,
  type SpotProcurementLineReadModel,
  type SpotProcurementSettlementSummary
} from "../../api/spot-procurement.api";
import type { ProcurementDetail } from "../../api/general-procurement.api";
import DirectSpotPaymentDialog from "./components/DirectSpotPaymentDialog.vue";
import SpotProcurementDetailPage from "./SpotProcurementDetailPage.vue";
import GeneralProcurementDetailPage from "../general-procurement/GeneralProcurementDetailPage.vue";

const runtime = vi.hoisted(() => ({
  route: { params: { procurementId: "proc-yangshuai" }, query: {} as Record<string, string> },
  routerPush: vi.fn(),
  routerReplace: vi.fn(),
  fetchSpotDetail: vi.fn(),
  createDirectSpotPayment: vi.fn(),
  uploadDirectFile: vi.fn(),
  fetchActiveCompanyEntities: vi.fn(),
  fetchGeneralDetail: vi.fn(),
  messageSuccess: vi.fn()
}));

vi.mock("vue", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue")>();
  return {
    ...original,
    onMounted: () => undefined,
    onBeforeUnmount: () => undefined,
    useSSRContext: () => ({ modules: new Set<string>() })
  };
});

vi.mock("vue-router", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue-router")>();
  return {
    ...original,
    useRoute: () => runtime.route,
    useRouter: () => ({
      push: runtime.routerPush,
      replace: runtime.routerReplace
    }),
    onBeforeRouteLeave: () => undefined,
    onBeforeRouteUpdate: () => undefined
  };
});

vi.mock("tdesign-vue-next", async (importOriginal) => {
  const original = await importOriginal<typeof import("tdesign-vue-next")>();
  return {
    ...original,
    MessagePlugin: {
      ...original.MessagePlugin,
      success: runtime.messageSuccess
    }
  };
});

vi.mock("../../api/spot-procurement.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/spot-procurement.api")>();
  return {
    ...original,
    fetchSpotProcurementDetail: runtime.fetchSpotDetail,
    createDirectSpotPayment: runtime.createDirectSpotPayment,
    uploadSpotProcurementDirectPaymentFile: runtime.uploadDirectFile
  };
});

vi.mock("../../api/general-procurement.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/general-procurement.api")>();
  return {
    ...original,
    fetchProcurementDetail: runtime.fetchGeneralDetail
  };
});

vi.mock("../../api/company-entity.api", () => ({
  fetchActiveCompanyEntities: runtime.fetchActiveCompanyEntities
}));

runtime.route = reactive(runtime.route);

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeYangShuaiLines(): SpotProcurementLineReadModel[] {
  return [
    {
      id: "line-steel",
      sortOrder: 1,
      materialName: "止水钢板",
      specification: "400x3",
      unit: "米",
      quantity: "229",
      estimatedUnitPrice: "39.00",
      estimatedAmount: "8931.00",
      invoiceMode: "invoice",
      invoiceType: null,
      vatRateOptionId: null,
      vatRateValue: null,
      vatRateLabel: null,
      unitPrice: "0",
      amountCents: "0",
      usageLocation: null,
      note: null
    },
    {
      id: "line-rubber",
      sortOrder: 2,
      materialName: "橡胶止水带",
      specification: "300x8",
      unit: "米",
      quantity: "120",
      estimatedUnitPrice: "16.95",
      estimatedAmount: "2034.00",
      invoiceMode: "invoice",
      invoiceType: null,
      vatRateOptionId: null,
      vatRateValue: null,
      vatRateLabel: null,
      unitPrice: "0",
      amountCents: "0",
      usageLocation: null,
      note: null
    }
  ];
}

function makeSpotDetailWithMixedPayments(): SpotProcurementDetailReadModel {
  return {
    procurement: {
      id: "proc-yangshuai",
      code: "LXCG-20261221-001",
      project: { id: "proj-1", code: "XM-001", name: "草海排水改造工程" },
      supplierPartyId: null,
      supplierName: "",
      applicant: { id: "u-ys", name: "杨帅" },
      handler: { id: "u-ys", name: "杨帅" },
      status: "approved_in_progress",
      statusLabel: "已审批办理中",
      approvedAmountCents: "0",
      actualCostCents: null,
      actualCost: { available: false, status: "not_available", label: "—" },
      closedAt: null,
      voidedAt: null,
      voidReason: null,
      createdAt: "2026-12-21T01:34:31.000Z",
      updatedAt: "2026-12-22T09:36:58.000Z",
      form: "real_application"
    },
    currentVersion: {
      id: "ver-v2",
      versionNo: 2,
      status: "approved",
      statusLabel: "审批通过",
      reason: "车家壁箱涵使用止水钢板，橡胶止水带",
      note: null,
      handlerUserId: "u-ys",
      changeReason: null,
      changeSummary: null,
      submittedAt: "2026-12-21T06:45:23.000Z",
      approvedAt: "2026-12-21T07:24:00.000Z",
      createdByUserId: "u-ys",
      createdAt: "2026-12-21T06:09:00.000Z",
      updatedAt: "2026-12-21T07:24:00.000Z",
      requestProtocolVersion: 2,
      estimatedTotalAmount: null
    } as SpotProcurementDetailReadModel["currentVersion"],
    versions: [],
    entrySnapshots: [],
    lines: makeYangShuaiLines(),
    invoiceComposition: "unknown" as SpotProcurementDetailReadModel["invoiceComposition"],
    attachments: [],
    approval: {
      status: "approved",
      statusLabel: "审批通过",
      currentNodeName: "已完成",
      currentRoleKeys: []
    },
    approvalTimeline: [],
    payments: [
      {
        id: "pay-p001",
        code: "LXCG-20261221-001-V2-P001",
        procurement: { id: "proc-yangshuai", code: "LXCG-20261221-001" },
        project: { id: "proj-1", code: "XM-001", name: "草海排水改造工程" },
        status: "approved_pending_payment",
        statusLabel: "已批待付",
        draftOrigin: "direct_v2",
        sourcePaymentId: null,
        companyPaymentStatusLabel: "已批待付",
        approvalAmountCents: "1096500",
        actualPaidAmountCents: "0",
        approval: { status: "approved", statusLabel: "审批通过", currentNodeName: "已完成", currentRoleKeys: [] },
        currentTask: { key: "none", label: "—", scope: "none", enabled: false, actorLabel: "—", action: null },
        handler: { id: "u-ys", name: "杨帅" },
        voucherStatus: "none",
        voucherStatusLabel: "—",
        paymentFactConsistent: true,
        createdAt: "2026-12-22T01:36:58.000Z",
        updatedAt: "2026-12-23T02:00:27.000Z",
        form: "real_payment",
        merchantName: "云南鸿立鑫有限公司",
        payeeName: "云南鸿立鑫有限公司"
      },
      {
        id: "pay-p002",
        code: "LXCG-20261221-001-V2-P002",
        procurement: { id: "proc-yangshuai", code: "LXCG-20261221-001" },
        project: { id: "proj-1", code: "XM-001", name: "草海排水改造工程" },
        status: "withdrawn",
        statusLabel: "已撤回",
        draftOrigin: "direct_v2",
        sourcePaymentId: null,
        companyPaymentStatusLabel: "已撤回",
        approvalAmountCents: "1096500",
        actualPaidAmountCents: "0",
        approval: { status: "withdrawn", statusLabel: "已撤回", currentNodeName: "已撤回", currentRoleKeys: [] },
        currentTask: { key: "none", label: "—", scope: "none", enabled: false, actorLabel: "—", action: null },
        handler: { id: "u-ys", name: "杨帅" },
        voucherStatus: "none",
        voucherStatusLabel: "—",
        paymentFactConsistent: true,
        createdAt: "2026-12-22T07:34:02.000Z",
        updatedAt: "2026-12-22T07:34:36.000Z",
        form: "real_payment",
        merchantName: "云南鸿立鑫建材有限公司",
        payeeName: "云南鸿立鑫建材有限公司"
      },
      {
        id: "pay-p003",
        code: "LXCG-20261221-001-V2-P003",
        procurement: { id: "proc-yangshuai", code: "LXCG-20261221-001" },
        project: { id: "proj-1", code: "XM-001", name: "草海排水改造工程" },
        status: "draft",
        statusLabel: "付款草稿",
        draftOrigin: "direct_v2",
        sourcePaymentId: "pay-p002",
        companyPaymentStatusLabel: "草稿",
        approvalAmountCents: "1096500",
        actualPaidAmountCents: "0",
        approval: { status: "none", statusLabel: "未提交", currentNodeName: "待提交", currentRoleKeys: [] },
        currentTask: { key: "edit_draft", label: "继续填写", scope: "mine", enabled: true, actorLabel: "杨帅", action: { key: "edit_draft", label: "填写" } },
        handler: { id: "u-ys", name: "杨帅" },
        voucherStatus: "none",
        voucherStatusLabel: "—",
        paymentFactConsistent: true,
        createdAt: "2026-12-22T07:34:36.000Z",
        updatedAt: "2026-12-22T07:34:36.000Z",
        form: "real_payment",
        merchantName: "云南鸿立鑫建材有限公司",
        payeeName: "云南鸿立鑫建材有限公司"
      }
    ] as unknown as SpotProcurementDetailReadModel["payments"],
    advanceReimbursements: [
      {
        id: "claim-draft-1",
        code: "BX-2026-DRAFT",
        status: "draft",
        requestedAmountCents: "200000",
        applicantName: "杨帅",
        createdAt: "2026-12-22T08:00:00.000Z",
        isMergedReimbursement: false,
        linkedProcurementCount: 1
      }
    ] as unknown as SpotProcurementDetailReadModel["advanceReimbursements"],
    paymentSummary: {
      paymentId: "pay-p001",
      status: "approved_pending_payment",
      statusLabel: "已批待付",
      approvalAmountCents: "1096500",
      actualPaidAmountCents: "0",
      refundAmountCents: "0",
      netPaidAmountCents: "0",
      remainingAmountCents: "1096500",
      visibilityRestricted: false
    },
    receipt: { available: false, status: "not_available", label: "—" },
    invoiceCoverage: {
      available: false,
      status: "unavailable",
      label: "—",
      actualCostCents: "0",
      normalInvoiceCents: "0",
      confirmedNoInvoiceCents: "0",
      confirmedExceptionCents: "0",
      effectiveCoveredCents: "0",
      remainingCents: "0",
      pendingCount: 0,
      inconsistent: false
    },
    invoiceLedger: {
      available: false,
      currentCoordinates: null,
      invoices: [],
      allocations: [],
      noInvoiceConfirmations: [],
      invoiceExceptions: []
    },
    discrepancy: { available: false, status: "not_available", label: "—" },
    applicationPdf: {
      available: false,
      businessType: "spot_procurement_version",
      businessId: "ver-v2",
      disabledReason: null
    },
    availableActions: [
      { key: "create_direct_payment", label: "发起付款审批", kind: "primary", enabled: true, disabledReason: null }
    ],
    reviewApprovalContext: null,
    withdrawApprovalContext: null,
    primaryAction: "create_direct_payment",
    disabledReasons: []
  };
}

interface DirectDialogBindings {
  form: {
    merchantName: string;
    payeeName: string;
    requestedAmountYuan: string;
    paymentMethod: string;
    accountName: string;
    bankName: string;
    accountNumber: string;
    actualLines: Array<{
      materialName: string;
      specification: string;
      unit: string;
      quantity: string;
      unitPrice: string;
      amountYuan: string;
      note: string;
    }>;
  };
  busy: { value: boolean };
  errorMessage: { value: string };
  clientRequestKey: { value: string };
  confirmDuplicateSubmit: { value: boolean };
  duplicateConfirmNotice: { value: string };
  requestedAmountPlaceholder: { value: string };
  existingPaymentWarningMessage: { value: string };
  existingDraftNoticeMessage: { value: string };
  submit: (submitImmediately: boolean) => Promise<void>;
}

function setupDirectDialog(props: {
  visible?: boolean;
  lines?: SpotProcurementLineReadModel[];
  settlementSummary?: SpotProcurementSettlementSummary | null;
}) {
  setActiveStoreRegistry(createStoreRegistry());
  const emitted: Array<{ event: string; args: unknown[] }> = [];
  const reactiveProps = reactive({
    visible: props.visible ?? true,
    procurementId: "proc-yangshuai",
    procurementCode: "LXCG-20261221-001",
    projectName: "XM-001 · 草海排水改造工程",
    lines: props.lines ?? makeYangShuaiLines(),
    settlementSummary: props.settlementSummary ?? null
  });
  const scope = effectScope();
  const bindings = scope.run(() =>
    (
      DirectSpotPaymentDialog as unknown as {
        setup: (
          p: typeof reactiveProps,
          ctx: { emit: (event: string, ...args: unknown[]) => void; expose: () => void }
        ) => DirectDialogBindings;
      }
    ).setup(reactiveProps, {
      emit: (event, ...args) => emitted.push({ event, args }),
      expose: () => undefined
    })
  );
  if (!bindings) throw new Error("DirectSpotPaymentDialog setup failed");
  return { bindings, reactiveProps, emitted, scope };
}

beforeEach(() => {
  runtime.route.params.procurementId = "proc-yangshuai";
  runtime.route.query = {};
  runtime.routerPush.mockReset();
  runtime.routerReplace.mockReset();
  runtime.fetchSpotDetail.mockReset();
  runtime.createDirectSpotPayment.mockReset();
  runtime.uploadDirectFile.mockReset();
  runtime.fetchGeneralDetail.mockReset();
  runtime.fetchActiveCompanyEntities.mockReset().mockResolvedValue([]);
  runtime.messageSuccess.mockReset();
});

describe("采购付款防重与金额口径去重回归测试", () => {
  it("首次发起零星采购直付（无已申请记录）保持按明细全额预填 10965.00 且无重复警告", async () => {
    const firstSummary: SpotProcurementSettlementSummary = {
      estimatedAmountCents: "1096500",
      directPaymentCount: 0,
      directPaymentRequestedAmountCents: "0",
      directPaymentPaidAmountCents: "0",
      reimbursementCount: 0,
      reimbursementAmountCents: "0",
      totalOccupiedAmountCents: "0",
      remainingAmountCents: "1096500",
      draftPaymentCount: 0,
      draftReimbursementCount: 0,
      draftTotalCount: 0,
      draftAmountCents: "0",
      overEstimated: false,
      inProgressCount: 0,
      hasActiveDirectPayment: false,
      hasActiveReimbursement: false
    };
    const { bindings, scope } = setupDirectDialog({ settlementSummary: firstSummary });
    try {
      await nextTick();
      expect(bindings.form.requestedAmountYuan).toBe("10965.00");
      expect(bindings.form.actualLines[0]?.amountYuan).toBe("8931.00");
      expect(bindings.form.actualLines[1]?.amountYuan).toBe("2034.00");
      expect(bindings.existingPaymentWarningMessage.value).toBe("");
      expect(bindings.existingDraftNoticeMessage.value).toBe("");
    } finally {
      scope.stop();
    }
  });

  it("已有在途或满额付款申请时，禁止再次默认预填整单金额，清空明细数值并展示醒目警告与草稿提醒", async () => {
    const fullSummary: SpotProcurementSettlementSummary = {
      estimatedAmountCents: "1096500",
      directPaymentCount: 1,
      directPaymentRequestedAmountCents: "1096500",
      directPaymentPaidAmountCents: "0",
      reimbursementCount: 0,
      reimbursementAmountCents: "0",
      totalOccupiedAmountCents: "1096500",
      remainingAmountCents: "0",
      draftPaymentCount: 1,
      draftReimbursementCount: 0,
      draftTotalCount: 1,
      draftAmountCents: "1096500",
      overEstimated: false,
      inProgressCount: 1,
      hasActiveDirectPayment: true,
      hasActiveReimbursement: false
    };
    const { bindings, scope } = setupDirectDialog({ settlementSummary: fullSummary });
    try {
      await nextTick();
      expect(bindings.form.requestedAmountYuan).toBe("");
      expect(bindings.form.actualLines).toEqual([
        {
          materialName: "止水钢板",
          specification: "400x3",
          unit: "米",
          quantity: "",
          unitPrice: "",
          amountYuan: "",
          note: ""
        },
        {
          materialName: "橡胶止水带",
          specification: "300x8",
          unit: "米",
          quantity: "",
          unitPrice: "",
          amountYuan: "",
          note: ""
        }
      ]);
      expect(bindings.existingPaymentWarningMessage.value).toContain("¥10,965.00");
      expect(bindings.existingPaymentWarningMessage.value).toContain("防止重复全额申请");
      expect(bindings.existingDraftNoticeMessage.value).toContain("1 笔未提交付款/报销草稿");
      expect(bindings.requestedAmountPlaceholder.value).toContain("已达采购参考总额");

      // SSR 验证顶部参考金额条与警告文案渲染
      setActiveStoreRegistry(createStoreRegistry());
      const app = createSSRApp(DirectSpotPaymentDialog, {
        visible: true,
        procurementId: "proc-yangshuai",
        procurementCode: "LXCG-20261221-001",
        projectName: "XM-001 · 草海排水改造工程",
        lines: makeYangShuaiLines(),
        settlementSummary: fullSummary
      });
      app.config.warnHandler = () => undefined;
      for (const name of ["t-dialog", "t-button", "t-input", "t-textarea", "t-select", "t-upload", "t-checkbox"]) {
        app.component(
          name,
          defineComponent({
            setup(_props, { slots }) {
              return () => h("div", slots.default?.());
            }
          })
        );
      }
      app.component(
        "t-alert",
        defineComponent({
          props: {
            title: { type: String, default: "" },
            message: { type: String, default: "" }
          },
          setup(props) {
            return () => h("div", `${props.title} ${props.message}`);
          }
        })
      );
      const html = await renderToString(app);
      expect(html).toContain("采购参考总额");
      expect(html).toContain("已申请金额");
      expect(html).toContain("剩余可申请金额");
      expect(html).toContain("¥0.00（已满额）");
      expect(html).toContain("本采购单已满额申请，谨防重复付款");
      expect(html).toContain("存在未提交的付款草稿");
    } finally {
      scope.stop();
    }

    // 部分已申请场景：不预填 100%，并在占位符提示剩余参考金额
    const partialSummary: SpotProcurementSettlementSummary = {
      ...fullSummary,
      directPaymentRequestedAmountCents: "500000",
      totalOccupiedAmountCents: "500000",
      remainingAmountCents: "596500",
      draftPaymentCount: 0,
      draftTotalCount: 0,
      draftAmountCents: "0"
    };
    const partial = setupDirectDialog({ settlementSummary: partialSummary });
    try {
      await nextTick();
      expect(partial.bindings.form.requestedAmountYuan).toBe("");
      expect(partial.bindings.requestedAmountPlaceholder.value).toContain("5965.00");
      expect(partial.bindings.existingPaymentWarningMessage.value).toContain("¥5,965.00");
    } finally {
      partial.scope.stop();
    }
  });

  it("DirectSpotPaymentDialog 具备 busy 首行防连点、clientRequestKey 幂等键透传及重复提交二次确认", async () => {
    const { bindings, scope } = setupDirectDialog({ settlementSummary: null });
    try {
      await nextTick();
      const firstKey = bindings.clientRequestKey.value;
      expect(firstKey.length).toBeGreaterThan(8);

      bindings.form.merchantName = "云南鸿立鑫有限公司";
      bindings.form.payeeName = "云南鸿立鑫有限公司";
      bindings.form.paymentMethod = "wechat";
      bindings.form.requestedAmountYuan = "10965.00";

      const pendingDetail = deferred<SpotProcurementDetailReadModel>();
      runtime.fetchSpotDetail.mockReturnValueOnce(pendingDetail.promise);
      runtime.createDirectSpotPayment.mockResolvedValueOnce({
        id: "pay-new-1",
        code: "LXCG-20261221-001-V2-P001",
        status: "approval_pending"
      });

      const firstCall = bindings.submit(true);
      // 第一次尚未完成时立刻再次触发 submit，必须被 busy 守卫拦截
      const secondCall = bindings.submit(true);
      pendingDetail.resolve(makeSpotDetailWithMixedPayments());
      await Promise.all([firstCall, secondCall]);

      expect(runtime.fetchSpotDetail).toHaveBeenCalledTimes(1);
      expect(runtime.createDirectSpotPayment).toHaveBeenCalledTimes(1);
      expect(runtime.createDirectSpotPayment).toHaveBeenCalledWith(
        "proc-yangshuai",
        expect.objectContaining({
          clientRequestKey: firstKey,
          requestedAmountCents: "1096500"
        })
      );

      // 模拟后端返回 SPOT_PAYMENT_DUPLICATE_CONFIRM_REQUIRED -> 展示确认框，勾选后带 confirmDuplicateSubmit: true 提交
      runtime.fetchSpotDetail.mockResolvedValue(makeSpotDetailWithMixedPayments());
      runtime.createDirectSpotPayment.mockRejectedValueOnce(
        new SpotProcurementApiError(
          "已存在同金额有效付款单 LXCG-20261221-001-V2-P001，确认后方可继续提交",
          409,
          "SPOT_PAYMENT_DUPLICATE_CONFIRM_REQUIRED"
        )
      );
      await bindings.submit(true);
      expect(bindings.duplicateConfirmNotice.value).toContain("LXCG-20261221-001-V2-P001");
      const refreshedKey = bindings.clientRequestKey.value;
      expect(refreshedKey).not.toBe(firstKey);

      bindings.confirmDuplicateSubmit.value = true;
      runtime.createDirectSpotPayment.mockResolvedValueOnce({
        id: "pay-new-2",
        code: "LXCG-20261221-001-V2-P004",
        status: "approval_pending"
      });
      await bindings.submit(true);
      expect(runtime.createDirectSpotPayment).toHaveBeenLastCalledWith(
        "proc-yangshuai",
        expect.objectContaining({
          clientRequestKey: refreshedKey,
          confirmDuplicateSubmit: true,
          requestedAmountCents: "1096500"
        })
      );
    } finally {
      scope.stop();
    }
  });

  it("零星采购详情页兜底汇总严格排除 draft / withdrawn / returned，且关联付款与报销表展示单笔金额列", async () => {
    const detail = makeSpotDetailWithMixedPayments();
    setActiveStoreRegistry(createStoreRegistry());

    const originalSetup = (
      SpotProcurementDetailPage as unknown as {
        setup: (props: Record<string, never>, ctx: unknown) => Record<string, unknown>;
      }
    ).setup;

    let capturedSummary: SpotProcurementSettlementSummary | null = null;
    const capturedTables: Array<{ columns: Array<{ colKey: string; title: string }>; data: Array<Record<string, unknown>> }> = [];

    const Wrapper = {
      ...SpotProcurementDetailPage,
      setup(props: Record<string, never>, ctx: unknown) {
        const state = originalSetup(props, ctx) as {
          detail: { value: SpotProcurementDetailReadModel | null };
          spotProcurementCapability: { value: SpotProcurementDetailReadModel | null };
          activeTab: { value: string };
          loading: { value: boolean };
          spotSettlementSummary: { value: SpotProcurementSettlementSummary | null };
        };
        state.loading.value = false;
        state.detail.value = detail;
        state.spotProcurementCapability.value = detail;
        state.activeTab.value = "payments";
        capturedSummary = state.spotSettlementSummary.value;
        return state;
      }
    } as unknown as Component;

    const app = createSSRApp({ render: () => h(Wrapper) });
    app.config.warnHandler = () => undefined;
    app.component(
      "router-link",
      defineComponent({
        setup(_props, { slots }) {
          return () => h("a", slots.default?.());
        }
      })
    );
    app.component(
      "t-table",
      defineComponent({
        props: {
          columns: { type: Array, default: () => [] },
          data: { type: Array, default: () => [] }
        },
        setup(props) {
          capturedTables.push({
            columns: props.columns as Array<{ colKey: string; title: string }>,
            data: props.data as Array<Record<string, unknown>>
          });
          return () =>
            h(
              "div",
              (props.data as Array<Record<string, unknown>>).map((row) =>
                h("div", `${String(row.code ?? "")} ${String(row.amountDisplay ?? "")}`)
              )
            );
        }
      })
    );
    for (const name of ["t-button", "t-alert", "t-dialog", "t-empty", "t-input", "t-textarea", "t-select", "t-upload", "t-radio-group", "t-radio", "t-link", "t-tag", "t-tabs", "t-tab-panel", "t-checkbox", "t-checkbox-group", "t-date-picker"]) {
      app.component(
        name,
        defineComponent({
          setup(_props, { slots }) {
            return () => h("div", slots.default?.());
          }
        })
      );
    }

    const html = await renderToString(app);

    // 核心口径断言：P001(approved_pending_payment) 计入；P002(withdrawn)、P003(draft)、报销草稿 全部排除
    expect(capturedSummary).not.toBeNull();
    expect(capturedSummary!.estimatedAmountCents).toBe("1096500");
    expect(capturedSummary!.directPaymentCount).toBe(1);
    expect(capturedSummary!.directPaymentRequestedAmountCents).toBe("1096500");
    expect(capturedSummary!.reimbursementCount).toBe(0);
    expect(capturedSummary!.reimbursementAmountCents).toBe("0");
    expect(capturedSummary!.totalOccupiedAmountCents).toBe("1096500");
    expect(capturedSummary!.remainingAmountCents).toBe("0");
    expect(capturedSummary!.inProgressCount).toBe(1);
    expect(capturedSummary!.draftPaymentCount).toBe(1);
    expect(capturedSummary!.draftReimbursementCount).toBe(1);
    expect(capturedSummary!.draftTotalCount).toBe(2);
    expect(capturedSummary!.draftAmountCents).toBe("1296500");

    // 关联付款表 & 关联报销表均展示单笔金额列
    expect(capturedTables).toHaveLength(2);
    expect(capturedTables[0]!.columns.some((col) => col.colKey === "amount" && col.title === "申请金额")).toBe(true);
    expect(capturedTables[1]!.columns.some((col) => col.colKey === "amount" && col.title === "报销金额")).toBe(true);
    expect(html).toContain("LXCG-20261221-001-V2-P001 ¥10,965.00");
    expect(html).toContain("LXCG-20261221-001-V2-P003 ¥10,965.00");
    expect(html).toContain("BX-2026-DRAFT ¥2,000.00");
  });

  it("综合采购详情页兜底汇总严格排除 draft / withdrawn / returned 草稿与无效单", () => {
    setActiveStoreRegistry(createStoreRegistry());
    const gpDetail: ProcurementDetail = {
      id: "gp-dedup-1",
      code: "ZCG-2026-0099",
      requestProtocolVersion: 2,
      scope: "project",
      projectId: "proj-1",
      projectName: "示范项目",
      companyEntityId: null,
      companyName: null,
      applicantName: "李综合",
      category: "office_supplies",
      categoryLabel: "办公用品",
      reason: "综合采购防重验证",
      requestedAmountCents: null,
      estimatedAmount: "1000.00",
      status: "approved_pending_procurement",
      statusLabel: "待综合部采购",
      updatedAt: "2026-12-22T02:00:00.000Z",
      revision: 2,
      currentNodeName: null,
      requiresSelfReviewConfirmation: false,
      canRequestPayment: true,
      canAdvanceReimburse: true,
      canClose: true,
      canCancelPayment: false,
      canEdit: false,
      canSubmit: false,
      canReview: false,
      canWithdraw: false,
      canArchive: false,
      archive: null,
      approvals: [],
      submissions: [],
      payments: [
        {
          id: "claim-active-1",
          code: "BX-2026-1001",
          claimType: "incidental_expense",
          status: "approval_pending",
          requestedAmountCents: "60000",
          fundedAmountCents: "0",
          canOpen: true,
          canCancel: false
        },
        {
          id: "claim-draft-returned",
          code: "BX-2026-1000",
          claimType: "incidental_expense",
          status: "draft",
          requestedAmountCents: "60000",
          fundedAmountCents: "0",
          canOpen: true,
          canCancel: false
        },
        {
          id: "claim-withdrawn",
          code: "BX-2026-0999",
          claimType: "reimbursement",
          status: "withdrawn",
          requestedAmountCents: "40000",
          fundedAmountCents: "0",
          canOpen: true,
          canCancel: false
        }
      ],
      paymentSummary: {
        paymentCount: 1,
        totalRequestedAmountCents: "60000",
        totalPaidAmountCents: "0",
        reservedAmountCents: "60000",
        availableAmountCents: null
      }
    };

    const scope = effectScope();
    try {
      const bindings = scope.run(() =>
        (
          GeneralProcurementDetailPage as unknown as {
            setup: (props: Record<string, never>, ctx: { expose: () => void }) => {
              detail: { value: ProcurementDetail | undefined };
              generalSettlementSummary: {
                value: {
                  estimatedAmountCents: string | null;
                  directPaymentCount: number;
                  directPaymentRequestedAmountCents: string;
                  totalOccupiedAmountCents: string;
                  remainingAmountCents?: string | null;
                  draftPaymentCount?: number;
                  draftTotalCount?: number;
                  draftAmountCents?: string;
                  inProgressCount: number;
                } | null;
              };
            };
          }
        ).setup({}, { expose: () => undefined })
      );
      if (!bindings) throw new Error("GeneralProcurementDetailPage setup failed");
      bindings.detail.value = gpDetail;
      const summary = bindings.generalSettlementSummary.value;
      expect(summary).not.toBeNull();
      expect(summary!.estimatedAmountCents).toBe("100000");
      expect(summary!.directPaymentCount).toBe(1);
      expect(summary!.directPaymentRequestedAmountCents).toBe("60000");
      expect(summary!.totalOccupiedAmountCents).toBe("60000");
      expect(summary!.remainingAmountCents).toBe("40000");
      expect(summary!.inProgressCount).toBe(1);
      expect(summary!.draftPaymentCount).toBe(1);
      expect(summary!.draftTotalCount).toBe(1);
      expect(summary!.draftAmountCents).toBe("60000");
    } finally {
      scope.stop();
    }
  });
});
