import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { createSSRApp, defineComponent, effectScope, h, type Component, type Slots } from "vue";
import { renderToString } from "vue/server-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SpotProcurementDetailReadModel, SpotProcurementLineReadModel } from "../../api/spot-procurement.api";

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
    useRoute: () => ({ query: {}, params: { procurementId: "sp-1" }, path: "/零星采购/sp-1" }),
    useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
    onBeforeRouteLeave: vi.fn(),
    onBeforeRouteUpdate: vi.fn()
  };
});

vi.mock("../../auth/auth.store", () => ({
  useAuthStore: () => ({
    user: { id: "user-1", name: "物资员", globalRoleKeys: ["material_staff"] }
  })
}));

vi.mock("../../api/company-entity.api", () => ({
  fetchActiveCompanyEntities: vi.fn().mockResolvedValue([])
}));

import DirectSpotPaymentDialog from "./components/DirectSpotPaymentDialog.vue";
import SpotProcurementDetailPage from "./SpotProcurementDetailPage.vue";

describe("SpotProcurement 前端精度与合并报销展示修复", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setActiveStoreRegistry(createStoreRegistry());
  });

  it("DirectSpotPaymentDialog 使用精确十进制计算行金额与合计（消除 0.1+0.2 及 35.855*100 浮点误差）", () => {
    const scope = effectScope();
    const lines: SpotProcurementLineReadModel[] = [
      {
        id: "l-1",
        lineNo: 1,
        materialName: "螺栓A",
        specification: null,
        unit: "个",
        quantity: "100",
        estimatedUnitPrice: "35.855",
        unitPrice: null,
        estimatedAmount: null,
        amountCents: "0",
        note: null
      } as unknown as SpotProcurementLineReadModel,
      {
        id: "l-2",
        lineNo: 2,
        materialName: "垫片B",
        specification: null,
        unit: "包",
        quantity: "1",
        estimatedUnitPrice: "0.10",
        unitPrice: null,
        estimatedAmount: "0.10",
        amountCents: "10",
        note: null
      } as unknown as SpotProcurementLineReadModel,
      {
        id: "l-3",
        lineNo: 3,
        materialName: "垫片C",
        specification: null,
        unit: "包",
        quantity: "1",
        estimatedUnitPrice: "0.20",
        unitPrice: null,
        estimatedAmount: "0.20",
        amountCents: "20",
        note: null
      } as unknown as SpotProcurementLineReadModel
    ];

    const dialogComponent = DirectSpotPaymentDialog as unknown as {
      setup: (props: Record<string, unknown>, ctx: Record<string, unknown>) => Record<string, unknown>;
    };
    const bindings = scope.run(() =>
      dialogComponent.setup(
        {
          visible: true,
          procurementId: "sp-1",
          procurementCode: "LXCG-001",
          projectName: "测试项目",
          lines,
          settlementSummary: null
        },
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as {
      form: {
        requestedAmountYuan: string;
        actualLines: Array<{ quantity: string; unitPrice: string; amountYuan: string }>;
      };
      onLineMetricChange: (line: { quantity: string; unitPrice: string; amountYuan: string }) => void;
    };

    // Prefill exact: 100 * 35.855 = 3585.50 (not float 3585.49/3585.5000000000005), + 0.10 + 0.20 = 3585.80
    expect(bindings.form.actualLines[0]!.amountYuan).toBe("3585.50");
    expect(bindings.form.requestedAmountYuan).toBe("3585.80");

    // Edit line metric: 1.005 * 100 -> 100.50, total = 100.50 + 0.10 + 0.20 = 100.80
    bindings.form.actualLines[0]!.quantity = "100";
    bindings.form.actualLines[0]!.unitPrice = "1.005";
    bindings.onLineMetricChange(bindings.form.actualLines[0]!);
    expect(bindings.form.actualLines[0]!.amountYuan).toBe("100.50");
    expect(bindings.form.requestedAmountYuan).toBe("100.80");

    scope.stop();
  });

  it("SpotProcurementDetailPage 不把合并报销误导展示为 ¥0.00，且前端兜底汇总不将合并整单总额双算入 totalOccupiedAmountCents", async () => {
    const pageComponent = SpotProcurementDetailPage as Component & {
      setup?: NonNullable<typeof SpotProcurementDetailPage.setup>;
      ssrRender?: unknown;
    };
    const detailData = {
      procurement: {
        id: "sp-1",
        code: "LXCG-2026-001",
        project: { id: "proj-1", code: "XM-01", name: "测试项目" },
        supplierPartyId: null,
        supplierName: "建材店",
        applicant: { id: "u-1", name: "张三" },
        handler: { id: "u-2", name: "李物资" },
        status: "approved_in_progress",
        statusLabel: "办理中",
        approvedAmountCents: "0",
        actualCostCents: null,
        actualCost: { available: false, status: "not_available", label: "待确定" },
        closedAt: null,
        voidedAt: null,
        voidReason: null,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
        form: "real_application"
      },
      currentVersion: {
        id: "ver-1",
        versionNo: 1,
        status: "approved",
        statusLabel: "已通过",
        reason: "五金件",
        note: null,
        supplierPartyId: null,
        supplierName: "建材店",
        handlerUserId: "u-2",
        totalAmountCents: "0",
        changeReason: null,
        changeSummary: null,
        submittedAt: "2026-12-01T00:00:00.000Z",
        approvedAt: "2026-12-01T01:00:00.000Z",
        createdByUserId: "u-1",
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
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
      advanceReimbursements: [
        {
          id: "claim-merged-1",
          code: "BX-SP-MERGED-1",
          status: "paid",
          applicantName: "张三",
          payeeName: "张三",
          requestedAmountCents: "45000",
          fundedAmountCents: "45000",
          linkedProcurementCount: 2,
          linkedProcurementCodes: ["LXCG-2026-001", "LXCG-2026-002"],
          isMergedReimbursement: true,
          createdAt: "2026-12-01T02:00:00.000Z"
        }
      ],
      mergedReimbursement: {
        claimId: "claim-merged-1",
        claimCode: "BX-SP-MERGED-1",
        claimStatus: "paid",
        applicantName: "张三",
        payeeName: "张三",
        totalAmountCents: "45000",
        linkedProcurementCount: 2,
        linkedProcurementCodes: ["LXCG-2026-001", "LXCG-2026-002"],
        isMergedReimbursement: true
      },
      invoiceAttachments: [],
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
      disabledReasons: []
    } as unknown as SpotProcurementDetailReadModel;

    let capturedSummary: Record<string, unknown> | null = null;
    const Page = defineComponent({
      setup() {
        const res = pageComponent.setup!(
          {},
          { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
        ) as Record<string, { value: unknown }>;
        res.loading.value = false;
        res.detail.value = detailData;
        capturedSummary = res.spotSettlementSummary.value as Record<string, unknown>;
        return res;
      }
    });
    Object.assign(Page, { ssrRender: pageComponent.ssrRender });
    const app = createSSRApp(Page);
    app.use(createStoreRegistry());
    for (const name of [
      "RouterLink", "TButton", "TSpace", "TCard", "TAlert", "TDialog", "TTextarea", "TInput",
      "TSelect", "TUpload", "TPopconfirm", "TTag", "TRadio", "TRadioGroup", "TLoading", "TLink", "TTabs", "TTabPanel"
    ]) {
      app.component(name, {
        props: ["message", "header", "visible"],
        setup(props: Record<string, unknown>, { slots }: { slots: Slots }) {
          return () => h("div", [
            props.message ? String(props.message) : null,
            props.header ? String(props.header) : null,
            slots.title?.(),
            slots.default?.(),
            slots.footer?.()
          ]);
        }
      });
    }
    const html = await renderToString(app);

    // Fallback summary must NOT double-count merged 45000 into single reimbursementAmountCents / totalOccupiedAmountCents
    expect(capturedSummary).toMatchObject({
      reimbursementCount: 1,
      reimbursementAmountCents: "0",
      totalOccupiedAmountCents: "0",
      mergedReimbursementCount: 1,
      mergedReimbursementTotalAmountCents: "45000",
      mergedReimbursementPaidAmountCents: "45000"
    });
    // UI renders explicit merged hint instead of misleading ¥0.00
    expect(html).toContain("多单合并报销（整单合计 ¥450.00，未拆单）");
    expect(html).toContain("整单已实付 ¥450.00");
  });
});
