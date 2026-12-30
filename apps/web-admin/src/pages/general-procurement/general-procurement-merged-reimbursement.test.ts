import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { createSSRApp, defineComponent, effectScope, h, type Component, type Slots } from "vue";
import { renderToString } from "vue/server-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProcurementDetail, ProcurementListItem } from "../../api/general-procurement.api";

const runtime = vi.hoisted(() => ({
  routerPush: vi.fn(),
  routerReplace: vi.fn(),
  fetchProcurementList: vi.fn(),
  fetchProcurementOptions: vi.fn(),
  fetchProcurementDetail: vi.fn()
}));

vi.mock("vue", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue")>();
  return {
    ...original,
    onMounted: () => undefined,
    useSSRContext: () => ({ modules: new Set<string>() })
  };
});

vi.mock("vue-router", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue-router")>();
  return {
    ...original,
    useRoute: () => ({ query: {}, params: { procurementId: "gp-1" } }),
    useRouter: () => ({ push: runtime.routerPush, replace: runtime.routerReplace })
  };
});

vi.mock("../../auth/auth.store", () => ({
  useAuthStore: () => ({
    user: { id: "user-1", name: "综合员", globalRoleKeys: ["comprehensive_staff"] }
  })
}));

vi.mock("../../api/general-procurement.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/general-procurement.api")>();
  return {
    ...original,
    fetchProcurementList: (...args: unknown[]) => runtime.fetchProcurementList(...args),
    fetchProcurementOptions: (...args: unknown[]) => runtime.fetchProcurementOptions(...args),
    fetchProcurementDetail: (...args: unknown[]) => runtime.fetchProcurementDetail(...args)
  };
});

import GeneralProcurementWorkbenchPage from "./GeneralProcurementWorkbenchPage.vue";
import GeneralProcurementDetailPage from "./GeneralProcurementDetailPage.vue";

function makeListItem(overrides: Partial<ProcurementListItem> = {}): ProcurementListItem {
  return {
    id: "gp-1",
    code: "ZHCG-20261211-001",
    scope: "project",
    projectId: "proj-1",
    projectName: "测试项目A",
    companyName: "宏盛建设",
    applicantName: "李综合",
    categoryLabel: "办公用品",
    reason: "办公耗材",
    requestedAmountCents: null,
    estimatedAmount: "100.00",
    requestProtocolVersion: 2,
    status: "approved_pending_procurement",
    statusLabel: "待综合部采购",
    updatedAt: "2026-12-11T00:00:00.000Z",
    actualAmountCents: null,
    canAdvanceReimburse: true,
    advanceReimburseBlockedReason: null,
    mergedReimbursement: null,
    ...overrides
  };
}

describe("GeneralProcurement 合并报销台账与详情页", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setActiveStoreRegistry(createStoreRegistry());
  });

  it("台账勾选支持同项目多选锁定、跨页保留与筛选清空，跳转携带复数 generalProcurementIds", () => {
    const scope = effectScope();
    const setupResult = scope.run(() =>
      GeneralProcurementWorkbenchPage.setup!(
        {},
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      rows: { value: ProcurementListItem[] };
      selectedCount: { value: number };
      rowSelectionDisabledReason: (row: ProcurementListItem) => string | null;
      toggleRowSelection: (row: ProcurementListItem, checked: boolean) => void;
      startMergedReimbursement: () => void;
      resetFilters: () => void;
    };

    const row1 = makeListItem({ id: "gp-1", code: "ZHCG-1", projectId: "proj-1" });
    const row2 = makeListItem({ id: "gp-2", code: "ZHCG-2", projectId: "proj-1" });
    const rowOtherProj = makeListItem({ id: "gp-3", code: "ZHCG-3", projectId: "proj-2", projectName: "项目B" });
    const rowBlocked = makeListItem({
      id: "gp-4",
      code: "ZHCG-4",
      projectId: "proj-1",
      canAdvanceReimburse: false,
      advanceReimburseBlockedReason: "已关联费用单 BX-1"
    });
    setupResult.rows.value = [row1, row2, rowOtherProj, rowBlocked];

    expect(setupResult.rowSelectionDisabledReason(rowBlocked)).toBe("已关联费用单 BX-1");
    setupResult.toggleRowSelection(row1, true);
    expect(setupResult.selectedCount.value).toBe(1);
    expect(setupResult.rowSelectionDisabledReason(row2)).toBeNull();
    expect(setupResult.rowSelectionDisabledReason(rowOtherProj)).toBe("不同项目不可合并");

    setupResult.toggleRowSelection(row2, true);
    expect(setupResult.selectedCount.value).toBe(2);

    setupResult.startMergedReimbursement();
    expect(runtime.routerPush).toHaveBeenCalledWith({
      path: "/费用与报销工作台/新建",
      query: {
        generalProcurementIds: "gp-1,gp-2",
        projectId: "proj-1"
      }
    });

    setupResult.resetFilters();
    expect(setupResult.selectedCount.value).toBe(0);
    scope.stop();
  });

  it("gpPageFootData 在合并报销混直付时完整累加各采购单独立直付额、支持4位小数预计合计并在单元格显式展示直付+合并整单", () => {
    const scope = effectScope();
    const setupResult = scope.run(() =>
      GeneralProcurementWorkbenchPage.setup!(
        {},
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      rows: { value: ProcurementListItem[] };
      gpPageFootData: { value: Array<Record<string, unknown>> };
      actualAmountText: (row: ProcurementListItem) => string;
    };

    const mergedSummary = {
      claimId: "claim-merged-1",
      claimCode: "BX-MERGED-1",
      claimStatus: "paid",
      applicantName: "张三",
      payeeName: "张三",
      totalAmountCents: "30000",
      linkedProcurementCount: 2,
      isMergedReimbursement: true
    };
    const r1 = makeListItem({
      id: "gp-1",
      estimatedAmount: "100.1234",
      actualAmountCents: "12000",
      mergedReimbursement: mergedSummary,
      canAdvanceReimburse: false
    });
    const r2 = makeListItem({
      id: "gp-2",
      estimatedAmount: "200.0001",
      actualAmountCents: "8000",
      mergedReimbursement: mergedSummary,
      canAdvanceReimburse: false
    });
    const r3 = makeListItem({
      id: "gp-3",
      estimatedAmount: "50.00",
      actualAmountCents: "5000",
      mergedReimbursement: null,
      canAdvanceReimburse: false
    });
    const r4 = makeListItem({
      id: "gp-4",
      estimatedAmount: "40.00",
      actualAmountCents: null,
      mergedReimbursement: mergedSummary,
      canAdvanceReimburse: false
    });

    setupResult.rows.value = [r1, r2, r3, r4];
    expect(setupResult.actualAmountText(r1)).toBe("直付/单独报销 ¥120.00 + 合并整单 ¥300.00（2张）");
    expect(setupResult.actualAmountText(r3)).toBe("50.00 元");
    expect(setupResult.actualAmountText(r4)).toBe("合并整单 ¥300.00（2张）");
    // 独立直付/单独报销全部累加（120 + 80 + 50 = 250），合并整单不重复计入，4位小数预计金额不丢弃
    expect(setupResult.gpPageFootData.value[0]?.estimatedAmount).toBe("¥390.1235");
    expect(setupResult.gpPageFootData.value[0]?.actualAmount).toBe("¥250.00（不含合并整单）");
    scope.stop();
  });

  it("gpPageFootData 在真实后端返回合并整单 actualAmountCents=null 时正确展示不含合并整单汇总", () => {
    const scope = effectScope();
    const setupResult = scope.run(() =>
      GeneralProcurementWorkbenchPage.setup!(
        {},
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      rows: { value: ProcurementListItem[] };
      gpPageFootData: { value: Array<Record<string, unknown>> };
    };

    const mergedSummary = {
      claimId: "claim-merged-null-1",
      claimCode: "BX-MERGED-NULL-1",
      claimStatus: "paid",
      applicantName: "张三",
      payeeName: "张三",
      totalAmountCents: "30000",
      linkedProcurementCount: 2,
      isMergedReimbursement: true
    };
    const mergedRow1 = makeListItem({
      id: "gp-m1",
      estimatedAmount: "100.00",
      actualAmountCents: null,
      mergedReimbursement: mergedSummary,
      canAdvanceReimburse: false
    });
    const mergedRow2 = makeListItem({
      id: "gp-m2",
      estimatedAmount: "200.00",
      actualAmountCents: null,
      mergedReimbursement: mergedSummary,
      canAdvanceReimburse: false
    });

    setupResult.rows.value = [mergedRow1, mergedRow2];
    expect(setupResult.gpPageFootData.value[0]?.estimatedAmount).toBe("¥300.00");
    expect(setupResult.gpPageFootData.value[0]?.actualAmount).toBe("—（含合并整单）");

    const singleRow = makeListItem({
      id: "gp-single",
      estimatedAmount: "80.00",
      actualAmountCents: "5000",
      mergedReimbursement: null,
      canAdvanceReimburse: false
    });
    setupResult.rows.value = [mergedRow1, mergedRow2, singleRow];
    expect(setupResult.gpPageFootData.value[0]?.estimatedAmount).toBe("¥380.00");
    expect(setupResult.gpPageFootData.value[0]?.actualAmount).toBe("¥50.00（不含合并整单）");
    scope.stop();
  });

  it("GeneralProcurementDetailPage 渲染 MergedReimbursementNoticeCard 醒目提示与免误解说明", async () => {
    const pageComponent = GeneralProcurementDetailPage as Component & {
      setup?: NonNullable<typeof GeneralProcurementDetailPage.setup>;
      ssrRender?: unknown;
    };
    const detailData: ProcurementDetail = {
      ...makeListItem(),
      projectId: "proj-1",
      companyEntityId: null,
      companyName: null,
      category: "office_supplies",
      revision: 2,
      currentNodeName: null,
      requiresSelfReviewConfirmation: false,
      canCancelPayment: false,
      canEdit: false,
      canSubmit: false,
      canReview: false,
      canWithdraw: false,
      canArchive: false,
      canRequestPayment: false,
      canAdvanceReimburse: false,
      advanceReimburseBlockedReason: "已关联费用单 BX-MERGED-1，不可重复发起垫付报销",
      archive: null,
      approvals: [],
      submissions: [],
      payments: [],
      paymentSummary: {
        paymentCount: 1,
        totalRequestedAmountCents: "0",
        totalPaidAmountCents: "0",
        reservedAmountCents: "0",
        availableAmountCents: null
      },
      mergedReimbursement: {
        claimId: "claim-merged-1",
        claimCode: "BX-MERGED-1",
        claimStatus: "approved_pending_payment",
        applicantName: "张三",
        payeeName: "张三",
        totalAmountCents: "30000",
        linkedProcurementCount: 2,
        linkedProcurementCodes: ["ZHCG-20261211-001", "ZHCG-20261211-002"],
        isMergedReimbursement: true,
        canOpen: true
      },
      invoiceAttachments: [
        {
          attachmentId: "att-1",
          fileId: "file-inv-1",
          originalName: "合并报销发票.pdf",
          mimeType: "application/pdf",
          sizeBytes: "4096",
          expenseClaimId: "claim-merged-1",
          expenseClaimCode: "BX-MERGED-1"
        }
      ]
    };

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
      "RouterLink", "TButton", "TSpace", "TCard", "TAlert", "TDialog", "TTextarea", "TInput",
      "TSelect", "TUpload", "TPopconfirm", "TTag", "TRadio", "TRadioGroup", "TLoading", "TLink"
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
    expect(html).toContain("合并报销（共关联 2 张采购单，整单总额 ¥300.00）");
    expect(html).toContain("整单总额为多单合并金额，非本采购单单独花费");
    expect(html).toContain("BX-MERGED-1");
    expect(html).toContain("合并报销发票.pdf");
  });

  it("综合采购台账将 closed（已办结）标为绿色 success，且筛选下拉不再突出旧归档概念", () => {
    const scope = effectScope();
    const setupResult = scope.run(() =>
      GeneralProcurementWorkbenchPage.setup!(
        {},
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      rows: { value: ProcurementListItem[] };
      statusOptions: Array<{ label: string; value: string }>;
      statusTagTheme: (status: string) => string;
      mobileRows: { value: Array<{ id: string; tone: string }> };
    };

    setupResult.rows.value = [
      makeListItem({ id: "gp-closed", status: "closed", statusLabel: "已办结" }),
      makeListItem({ id: "gp-archived", status: "archived", statusLabel: "已归档" }),
      makeListItem({ id: "gp-pending", status: "approved_pending_procurement", statusLabel: "待综合部采购" })
    ];

    expect(setupResult.statusTagTheme("closed")).toBe("success");
    expect(setupResult.statusTagTheme("archived")).toBe("warning");
    expect(setupResult.statusTagTheme("approved_pending_procurement")).toBe("warning");
    expect(setupResult.mobileRows.value.find((item) => item.id === "gp-closed")?.tone).toBe("success");
    expect(setupResult.mobileRows.value.find((item) => item.id === "gp-archived")?.tone).toBe("warning");
    expect(setupResult.mobileRows.value.find((item) => item.id === "gp-pending")?.tone).toBe("warning");

    const statusValues = setupResult.statusOptions.map((item) => item.value);
    expect(statusValues).toContain("closed");
    expect(statusValues).not.toContain("approved_pending_archive");
    expect(statusValues).not.toContain("archived");
    scope.stop();
  });

  it("GeneralProcurementDetailPage 在兜底汇总中不把合并报销总额双算入总占用，且展示清晰合并报销提示而非误导性 ¥0.00", async () => {
    const pageComponent = GeneralProcurementDetailPage as Component & {
      setup?: NonNullable<typeof GeneralProcurementDetailPage.setup>;
      ssrRender?: unknown;
    };
    const detailData: ProcurementDetail = {
      ...makeListItem(),
      projectId: "proj-1",
      companyEntityId: null,
      companyName: null,
      category: "office_supplies",
      revision: 2,
      currentNodeName: null,
      requiresSelfReviewConfirmation: false,
      canCancelPayment: false,
      canEdit: false,
      canSubmit: false,
      canReview: false,
      canWithdraw: false,
      canArchive: false,
      canRequestPayment: false,
      canAdvanceReimburse: false,
      advanceReimburseBlockedReason: null,
      archive: null,
      approvals: [],
      submissions: [],
      payments: [
        {
          id: "claim-merged-1",
          code: "BX-MERGED-1",
          claimType: "reimbursement",
          status: "paid",
          payeeName: "张三",
          applicantName: "张三",
          requestedAmountCents: "30000",
          fundedAmountCents: "30000",
          createdAt: "2026-12-11T01:00:00.000Z",
          canOpen: true,
          canCancel: false,
          linkedProcurementCount: 2,
          linkedProcurementCodes: ["ZHCG-20261211-001", "ZHCG-20261211-002"],
          isMergedReimbursement: true
        }
      ],
      paymentSummary: {
        paymentCount: 1,
        totalRequestedAmountCents: "0",
        totalPaidAmountCents: "0",
        reservedAmountCents: "0",
        availableAmountCents: null
      },
      mergedReimbursement: {
        claimId: "claim-merged-1",
        claimCode: "BX-MERGED-1",
        claimStatus: "paid",
        applicantName: "张三",
        payeeName: "张三",
        totalAmountCents: "30000",
        linkedProcurementCount: 2,
        linkedProcurementCodes: ["ZHCG-20261211-001", "ZHCG-20261211-002"],
        isMergedReimbursement: true,
        canOpen: true
      },
      invoiceAttachments: []
    };

    let capturedSummary: Record<string, unknown> | null = null;
    const Page = defineComponent({
      setup() {
        const res = pageComponent.setup!(
          {},
          { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
        ) as Record<string, { value: unknown }>;
        res.loading.value = false;
        res.detail.value = detailData;
        capturedSummary = res.generalSettlementSummary.value as Record<string, unknown>;
        return res;
      }
    });
    Object.assign(Page, { ssrRender: pageComponent.ssrRender });
    const app = createSSRApp(Page);
    app.use(createStoreRegistry());
    for (const name of [
      "RouterLink", "TButton", "TSpace", "TCard", "TAlert", "TDialog", "TTextarea", "TInput",
      "TSelect", "TUpload", "TPopconfirm", "TTag", "TRadio", "TRadioGroup", "TLoading", "TLink"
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
    expect(capturedSummary).toMatchObject({
      reimbursementCount: 1,
      reimbursementAmountCents: "0",
      totalOccupiedAmountCents: "0",
      mergedReimbursementCount: 1,
      mergedReimbursementTotalAmountCents: "30000",
      mergedReimbursementPaidAmountCents: "30000"
    });
    expect(html).toContain("多单合并报销（整单合计 ¥300.00，未拆单）");
  });
});
