import { createPinia, setActivePinia } from "pinia";
import { createSSRApp, defineComponent, effectScope, h, nextTick, type Component, type Slots } from "vue";
import { renderToString } from "vue/server-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProcurementDetail } from "../../api/general-procurement.api";

const runtime = vi.hoisted(() => ({
  fetchProcurementDetail: vi.fn(),
  reviewProcurement: vi.fn(),
  routerPush: vi.fn(),
  routerReplace: vi.fn(),
  routeParams: { procurementId: "gp-inline-1" }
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
    useRoute: () => ({ params: runtime.routeParams }),
    useRouter: () => ({ push: runtime.routerPush, replace: runtime.routerReplace })
  };
});

vi.mock("../../api/general-procurement.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/general-procurement.api")>();
  return {
    ...original,
    fetchProcurementDetail: runtime.fetchProcurementDetail,
    reviewProcurement: runtime.reviewProcurement
  };
});

vi.mock("../../lib/feedback-toast", () => ({
  toastSuccess: vi.fn(),
  toastInfo: vi.fn(),
  toastWarning: vi.fn(),
  toastError: vi.fn()
}));

import GeneralProcurementDetailPage from "./GeneralProcurementDetailPage.vue";

function makeV2ReviewableDetail(overrides: Partial<ProcurementDetail> = {}): ProcurementDetail {
  return {
    id: "gp-inline-1",
    code: "ZCG-2026-0099",
    requestProtocolVersion: 2,
    scope: "project",
    projectId: "proj-1",
    projectName: "昆明示范项目",
    companyEntityId: "company-1",
    companyName: "宏盛建设",
    applicantName: "李综合",
    category: "office_supplies",
    categoryLabel: "办公用品",
    reason: "项目部办公耗材采购",
    requestedAmountCents: null,
    estimatedAmount: "1500.00",
    status: "approval_pending",
    statusLabel: "审批中",
    updatedAt: "2026-12-15T08:00:00.000Z",
    revision: 4,
    currentNodeName: "综合部主管、项目经理",
    requiresSelfReviewConfirmation: false,
    reviewDuties: [
      { nodeIndex: 0, name: "综合部主管" },
      { nodeIndex: 1, name: "项目经理" }
    ],
    closedAt: null,
    closedByName: null,
    canDeleteDraft: false,
    canAbandon: false,
    canAdvanceReimburse: false,
    canClose: false,
    canCancelPayment: false,
    canEdit: false,
    canSubmit: false,
    canReview: true,
    canWithdraw: false,
    canArchive: false,
    canRequestPayment: false,
    archive: null,
    approvals: [
      {
        id: "inst-gp-1",
        status: "in_progress",
        nodes: [
          { name: "综合部主管", approved: false },
          { name: "项目经理", approved: false }
        ],
        actions: []
      }
    ],
    submissions: [],
    payments: [],
    paymentSummary: {
      paymentCount: 0,
      totalRequestedAmountCents: "0",
      totalPaidAmountCents: "0",
      reservedAmountCents: "0",
      availableAmountCents: null
    },
    ...overrides
  };
}

async function renderPage(detailData: ProcurementDetail) {
  const pinia = createPinia();
  setActivePinia(pinia);
  const pageComponent = GeneralProcurementDetailPage as Component & {
    setup?: NonNullable<typeof GeneralProcurementDetailPage.setup>;
    ssrRender?: unknown;
  };
  const Wrapper = defineComponent({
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
  Object.assign(Wrapper, { ssrRender: pageComponent.ssrRender });
  const app = createSSRApp(Wrapper);
  app.use(pinia);
  app.component("RouterLink", {
    props: ["to"],
    setup(props: Record<string, unknown>, { slots }: { slots: Slots }) {
      return () => h("a", { href: String(props.to ?? "") }, slots.default?.());
    }
  });
  for (const name of [
    "TButton", "TSpace", "TCard", "TAlert", "TDialog", "TTextarea", "TInput", "TSelect",
    "TUpload", "TPopconfirm", "TTag", "TRadio", "TRadioGroup", "TLoading", "TCheckboxGroup",
    "TTooltip", "TCheckbox", "TLink"
  ]) {
    app.component(name, {
      props: ["message", "header", "visible", "label"],
      setup(props: Record<string, unknown>, { slots }: { slots: Slots }) {
        return () =>
          h("div", { "data-stub": name }, [
            props.message ? String(props.message) : null,
            props.header ? String(props.header) : null,
            slots.title?.(),
            slots.default?.(),
            slots.footer?.()
          ]);
      }
    });
  }
  return renderToString(app);
}

describe("GeneralProcurementDetailPage 页内直批 (JgInlineApprovalPanel)", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    runtime.fetchProcurementDetail.mockReset();
    runtime.reviewProcurement.mockReset();
    runtime.routerPush.mockReset();
    runtime.routerReplace.mockReset();
    runtime.routeParams.procurementId = "gp-inline-1";
  });

  it("canReview 为 true 时在详情页内直接渲染 JgInlineApprovalPanel（无审批弹窗）并位于审批进度之前", async () => {
    const html = await renderPage(makeV2ReviewableDetail());
    const panelIndex = html.indexOf('data-testid="jg-inline-approval-panel"');
    const progressIndex = html.indexOf('aria-label="完整审批进度"');
    expect(panelIndex).toBeGreaterThan(-1);
    expect(progressIndex).toBeGreaterThan(panelIndex);
    expect(html).toContain("本次办理职责");
    expect(html).toContain("同意通过");
    expect(html).toContain("驳回（退回修改）");
    expect(html).not.toContain("审批综合采购申请");
  });

  it("V2 页内批准默认选中首个职责、透传 expectedNodeIndex 并推进连续审批计数", async () => {
    const initial = makeV2ReviewableDetail();
    const afterApprove = makeV2ReviewableDetail({ revision: 5, canReview: false, status: "approved_pending_procurement" });
    runtime.fetchProcurementDetail
      .mockResolvedValueOnce(initial)
      .mockResolvedValueOnce(afterApprove);
    runtime.reviewProcurement.mockResolvedValue({});

    const pageComponent = GeneralProcurementDetailPage as Component & {
      setup?: NonNullable<typeof GeneralProcurementDetailPage.setup>;
    };
    const scope = effectScope();
    const setupResult = scope.run(() =>
      pageComponent.setup!(
        {},
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      detail: { value: ProcurementDetail | undefined };
      reviewDutyIndex: { value: number | undefined };
      continuousApprovalSignal: { value: number };
      reviewError: { value: string };
      error: { value: string };
      dialogError: { value: string };
      decide: (
        decision: "approve" | "return",
        payload?: { comment: string; selfReviewReason: string; confirmationPassword: string }
      ) => Promise<void>;
    };

    setupResult.detail.value = initial;
    await nextTick();
    expect(setupResult.reviewDutyIndex.value).toBe(0);

    await setupResult.decide("approve", {
      comment: "同意采购",
      selfReviewReason: "",
      confirmationPassword: ""
    });

    expect(runtime.reviewProcurement).toHaveBeenCalledWith("gp-inline-1", {
      revision: 4,
      expectedNodeIndex: 0,
      decision: "approve",
      comment: "同意采购"
    });
    expect(setupResult.continuousApprovalSignal.value).toBe(1);
    expect(setupResult.reviewError.value).toBe("");
    expect(setupResult.error.value).toBe("");
    expect(setupResult.dialogError.value).toBe("");
    scope.stop();
  });

  it("页内退回校验必填原因、使用 decision='return' 且支持自审确认与报错隔离", async () => {
    const selfReviewDetail = makeV2ReviewableDetail({
      requiresSelfReviewConfirmation: true
    });
    runtime.fetchProcurementDetail.mockResolvedValue(selfReviewDetail);
    runtime.reviewProcurement.mockResolvedValue({});

    const pageComponent = GeneralProcurementDetailPage as Component & {
      setup?: NonNullable<typeof GeneralProcurementDetailPage.setup>;
    };
    const scope = effectScope();
    const setupResult = scope.run(() =>
      pageComponent.setup!(
        {},
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      detail: { value: ProcurementDetail | undefined };
      reviewDutyIndex: { value: number | undefined };
      reviewError: { value: string };
      error: { value: string };
      dialogError: { value: string };
      continuousApprovalSignal: { value: number };
      decide: (
        decision: "approve" | "return",
        payload?: { comment: string; selfReviewReason: string; confirmationPassword: string }
      ) => Promise<void>;
    };

    setupResult.detail.value = selfReviewDetail;
    await nextTick();
    setupResult.reviewDutyIndex.value = 1;

    // 空退回原因拦截到 reviewError，不污染 error / dialogError
    await setupResult.decide("return", {
      comment: "   ",
      selfReviewReason: "兼任审批",
      confirmationPassword: "Password123!"
    });
    expect(setupResult.reviewError.value).toBe("请填写退回原因");
    expect(setupResult.error.value).toBe("");
    expect(setupResult.dialogError.value).toBe("");
    expect(runtime.reviewProcurement).not.toHaveBeenCalled();

    // 填写完整原因与自审信息后成功提交 decision: "return"
    await setupResult.decide("return", {
      comment: "请补充规格型号",
      selfReviewReason: "本人兼任项目经理复核",
      confirmationPassword: "Password123!"
    });
    expect(runtime.reviewProcurement).toHaveBeenCalledWith("gp-inline-1", {
      revision: 4,
      expectedNodeIndex: 1,
      decision: "return",
      comment: "请补充规格型号",
      selfReviewReason: "本人兼任项目经理复核",
      confirmationPassword: "Password123!"
    });
    expect(setupResult.continuousApprovalSignal.value).toBe(1);
    scope.stop();
  });
});
