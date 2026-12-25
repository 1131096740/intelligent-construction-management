import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { createSSRApp, defineComponent, effectScope, h, type Component, type Slots } from "vue";
import { renderToString } from "vue/server-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SpotProcurementDetailReadModel, SpotProcurementListItemReadModel } from "../../api/spot-procurement.api";

const runtime = vi.hoisted(() => ({
  routeQuery: {} as Record<string, string>,
  routerPush: vi.fn(),
  routerReplace: vi.fn()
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
    useRoute: () => ({ query: runtime.routeQuery, params: { procurementId: "sp-1" }, path: "/零星采购工作台" }),
    useRouter: () => ({ push: runtime.routerPush, replace: runtime.routerReplace }),
    onBeforeRouteLeave: vi.fn(),
    onBeforeRouteUpdate: vi.fn()
  };
});

vi.mock("../../auth/auth.store", () => ({
  useAuthStore: () => ({
    user: { id: "user-1", name: "综合员", globalRoleKeys: ["comprehensive_staff"] }
  })
}));

import SpotProcurementWorkbenchPage from "./SpotProcurementWorkbenchPage.vue";
import SpotProcurementDetailPage from "./SpotProcurementDetailPage.vue";

function makeSpotListItem(overrides: Partial<SpotProcurementListItemReadModel> = {}): SpotProcurementListItemReadModel {
  return {
    id: "sp-1",
    code: "LXCG-20261211-001",
    project: { id: "proj-1", code: "XM-01", name: "测试项目A" },
    supplierPartyId: null,
    supplierName: "某建材店",
    reason: "现场零星五金材料",
    applicant: { id: "user-2", name: "张三" },
    handler: { id: "user-3", name: "李物资" },
    approvedAmountCents: "0",
    currentTotalAmountCents: "0",
    actualCostCents: null,
    actualCost: { available: false, status: "not_available", label: "待确定" },
    invoiceComposition: "unknown",
    payment: {
      paymentId: null,
      status: "pending_determination",
      statusLabel: "待确定",
      approvalAmountCents: null,
      actualPaidAmountCents: null,
      refundAmountCents: null,
      netPaidAmountCents: null,
      remainingAmountCents: null,
      visibilityRestricted: false
    },
    receipt: { available: false, status: "not_available", label: "待收货" },
    invoiceCoverage: { available: false, status: "not_available", label: "待核对" },
    status: "approved_in_progress",
    statusLabel: "办理中",
    approval: { status: "approved", statusLabel: "已通过", currentNodeName: "已批准", currentRoleKeys: [] },
    receiptWorkbench: {
      materialSummary: "膨胀螺栓等",
      approvedQuantitySummary: "10 盒",
      actualPaidAmountCents: null,
      receiptResponsible: { id: "user-3", name: "李物资" },
      receiptDelegate: null,
      updatedAt: "2026-12-11T00:00:00.000Z"
    },
    canAdvanceReimburse: true,
    advanceReimburseBlockedReason: null,
    mergedReimbursement: null,
    createdAt: "2026-12-11T00:00:00.000Z",
    updatedAt: "2026-12-11T00:00:00.000Z",
    requestProtocolVersion: 2,
    ...overrides
  };
}

function makeSpotDetail(overrides: Partial<SpotProcurementDetailReadModel> = {}): SpotProcurementDetailReadModel {
  return {
    procurement: {
      id: "sp-1",
      code: "LXCG-20261211-001",
      project: { id: "proj-1", code: "XM-01", name: "测试项目A" },
      supplierPartyId: null,
      supplierName: "某建材店",
      applicant: { id: "user-2", name: "张三" },
      handler: { id: "user-3", name: "李物资" },
      status: "approved_in_progress",
      statusLabel: "办理中",
      approvedAmountCents: "0",
      actualCostCents: null,
      actualCost: { available: false, status: "not_available", label: "待确定" },
      closedAt: null,
      voidedAt: null,
      voidReason: null,
      createdAt: "2026-12-11T00:00:00.000Z",
      updatedAt: "2026-12-11T00:00:00.000Z",
      form: "real_application"
    },
    currentVersion: {
      id: "ver-1",
      versionNo: 1,
      status: "approved",
      statusLabel: "已通过",
      reason: "现场零星五金材料",
      note: null,
      supplierPartyId: null,
      supplierName: "某建材店",
      handlerUserId: "user-3",
      totalAmountCents: "0",
      changeReason: null,
      changeSummary: null,
      submittedAt: "2026-12-11T00:00:00.000Z",
      approvedAt: "2026-12-11T00:10:00.000Z",
      createdByUserId: "user-2",
      createdAt: "2026-12-11T00:00:00.000Z",
      updatedAt: "2026-12-11T00:10:00.000Z",
      requestProtocolVersion: 2,
      estimatedTotalAmount: "200.00"
    },
    versions: [],
    entrySnapshots: [],
    lines: [],
    invoiceComposition: "unknown",
    attachments: [],
    approval: { status: "approved", statusLabel: "已通过", currentNodeName: "已批准", currentRoleKeys: [] },
    approvalTimeline: [],
    payments: [],
    canAdvanceReimburse: false,
    advanceReimburseBlockedReason: "已关联合并报销单 BX-SP-MERGED-1，不可重复发起",
    isMergedReimbursement: true,
    mergedProcurementCount: 2,
    mergedProcurementCodes: ["LXCG-20261211-001", "LXCG-20261211-002"],
    mergedReimbursement: {
      claimId: "claim-sp-1",
      claimCode: "BX-SP-MERGED-1",
      claimStatus: "approval_pending",
      applicantName: "张三",
      payeeName: "张三",
      totalAmountCents: "45000",
      linkedProcurementCount: 2,
      linkedProcurementCodes: ["LXCG-20261211-001", "LXCG-20261211-002"],
      isMergedReimbursement: true
    },
    invoiceAttachments: [
      {
        attachmentId: "att-sp-1",
        fileId: "file-sp-inv-1",
        originalName: "零采合并报销发票.jpg",
        mimeType: "image/jpeg",
        sizeBytes: "8192",
        expenseClaimId: "claim-sp-1",
        expenseClaimCode: "BX-SP-MERGED-1"
      }
    ],
    advanceReimbursements: [
      {
        id: "claim-sp-1",
        code: "BX-SP-MERGED-1",
        status: "approval_pending",
        applicantName: "张三",
        payeeName: "张三",
        requestedAmountCents: "45000",
        fundedAmountCents: "0",
        linkedProcurementCount: 2,
        linkedProcurementCodes: ["LXCG-20261211-001", "LXCG-20261211-002"],
        isMergedReimbursement: true,
        createdAt: "2026-12-11T01:00:00.000Z"
      }
    ],
    paymentSummary: {
      paymentId: null,
      status: "pending_determination",
      statusLabel: "待确定",
      approvalAmountCents: null,
      actualPaidAmountCents: null,
      refundAmountCents: null,
      netPaidAmountCents: null,
      remainingAmountCents: null,
      visibilityRestricted: false
    },
    receipt: { available: false, status: "not_available", label: "待收货" },
    invoiceCoverage: {
      available: false,
      status: "not_available",
      label: "待核对",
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
    discrepancy: { available: false, status: "not_available", label: "无差异" },
    applicationPdf: {
      available: false,
      businessType: "spot_procurement_version",
      businessId: "ver-1",
      disabledReason: null
    },
    availableActions: [],
    reviewApprovalContext: null,
    withdrawApprovalContext: null,
    primaryAction: null,
    disabledReasons: [],
    ...overrides
  };
}

describe("SpotProcurement 合并报销台账与详情页", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setActiveStoreRegistry(createStoreRegistry());
    runtime.routeQuery = {};
  });

  it("零采台账勾选仅在申请页签生效，锁定同项目且跳转携带复数 spotProcurementIds", () => {
    const scope = effectScope();
    const setupResult = scope.run(() =>
      SpotProcurementWorkbenchPage.setup!(
        {},
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      rows: { value: SpotProcurementListItemReadModel[] };
      selectedCount: { value: number };
      rowSelectionDisabledReason: (row: SpotProcurementListItemReadModel) => string | null;
      toggleRowSelection: (row: SpotProcurementListItemReadModel, checked: boolean) => void;
      startMergedReimbursement: () => void;
      resetFilters: () => void;
    };

    const sp1 = makeSpotListItem({ id: "sp-1", code: "LXCG-1", project: { id: "proj-1", code: "XM-01", name: "项目A" } });
    const sp2 = makeSpotListItem({ id: "sp-2", code: "LXCG-2", project: { id: "proj-1", code: "XM-01", name: "项目A" } });
    const spOther = makeSpotListItem({ id: "sp-3", code: "LXCG-3", project: { id: "proj-2", code: "XM-02", name: "项目B" } });
    const spBlocked = makeSpotListItem({
      id: "sp-4",
      code: "LXCG-4",
      canAdvanceReimburse: false,
      advanceReimburseBlockedReason: "已存在有效付款单 LXFK-1，不能同时发起垫付报销"
    });
    setupResult.rows.value = [sp1, sp2, spOther, spBlocked];

    expect(setupResult.rowSelectionDisabledReason(spBlocked)).toBe("已存在有效付款单 LXFK-1，不能同时发起垫付报销");
    setupResult.toggleRowSelection(sp1, true);
    expect(setupResult.rowSelectionDisabledReason(sp2)).toBeNull();
    expect(setupResult.rowSelectionDisabledReason(spOther)).toBe("不同项目不可合并");

    setupResult.toggleRowSelection(sp2, true);
    setupResult.startMergedReimbursement();
    expect(runtime.routerPush).toHaveBeenCalledWith({
      path: "/费用与报销工作台/新建",
      query: {
        spotProcurementIds: "sp-1,sp-2",
        projectId: "proj-1"
      }
    });

    setupResult.resetFilters();
    expect(setupResult.selectedCount.value).toBe(0);
    scope.stop();
  });

  it("SpotProcurementDetailPage 展示 MergedReimbursementNoticeCard 并在 canAdvanceReimburse 为 false 时隐藏员工垫付报销按钮", async () => {
    const pageComponent = SpotProcurementDetailPage as Component & {
      setup?: NonNullable<typeof SpotProcurementDetailPage.setup>;
      ssrRender?: unknown;
    };
    const detailData = makeSpotDetail();

    const Page = defineComponent({
      setup() {
        const res = pageComponent.setup!(
          {},
          { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
        ) as Record<string, { value: unknown }>;
        res.loading.value = false;
        res.detail.value = detailData;
        return res;
      }
    });
    Object.assign(Page, { ssrRender: pageComponent.ssrRender });
    const app = createSSRApp(Page);
    app.use(createStoreRegistry());
    for (const name of [
      "RouterLink", "TButton", "TCard", "TAlert", "TDialog", "TTextarea", "TInput", "TSelect",
      "TUpload", "TPopconfirm", "TTag", "TRadio", "TRadioGroup", "TLoading", "TTable", "TEmpty", "TLink", "TDatePicker", "TCheckboxGroup", "TCheckbox"
    ]) {
      app.component(name, {
        props: ["message", "header", "title", "visible"],
        setup(props: Record<string, unknown>, { slots }: { slots: Slots }) {
          return () => h("div", [
            props.message ? String(props.message) : null,
            props.title ? String(props.title) : null,
            props.header ? String(props.header) : null,
            slots.title?.(),
            slots.default?.(),
            slots.footer?.()
          ]);
        }
      });
    }
    const html = await renderToString(app);
    expect(html).toContain("合并报销（共关联 2 张采购单，整单总额 ¥450.00）");
    expect(html).toContain("整单总额为多单合并金额，非本采购单单独花费");
    expect(html).toContain("BX-SP-MERGED-1");
    expect(html).toContain("零采合并报销发票.jpg");
    expect(html).not.toContain(">员工垫付报销<");
  });
});
