import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { createSSRApp, defineComponent, h, nextTick, type Component, type Slots } from "vue";
import { renderToString } from "vue/server-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProcurementDetail } from "../../api/general-procurement.api";

const runtime = vi.hoisted(() => ({
  fetchProcurementDetail: vi.fn(),
  fetchActiveCompanyEntities: vi.fn(),
  cancelProcurementPayment: vi.fn(),
  withdrawProcurement: vi.fn(),
  closeProcurement: vi.fn(),
  uploadProcurementCloseFile: vi.fn(),
  routerPush: vi.fn(),
  routerReplace: vi.fn(),
  routeParams: { procurementId: "gp-v1-1" }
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
    cancelProcurementPayment: runtime.cancelProcurementPayment,
    withdrawProcurement: runtime.withdrawProcurement,
    closeProcurement: runtime.closeProcurement,
    uploadProcurementCloseFile: runtime.uploadProcurementCloseFile
  };
});

vi.mock("../../api/company-entity.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/company-entity.api")>();
  return {
    ...original,
    fetchActiveCompanyEntities: runtime.fetchActiveCompanyEntities
  };
});

vi.mock("../../lib/feedback-toast", () => ({
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  toastWarning: vi.fn(),
  toastInfo: vi.fn()
}));

import GeneralProcurementDetailPage from "./GeneralProcurementDetailPage.vue";

function buildLegacyV1Detail(overrides: Partial<ProcurementDetail> = {}): ProcurementDetail {
  return {
    id: "gp-v1-1",
    code: "ZCG-2026-0001",
    requestProtocolVersion: 1,
    scope: "project",
    projectId: "proj-1",
    projectName: "昆明示范项目",
    companyEntityId: "company-old",
    companyName: "旧主体建筑公司",
    applicantName: "李综合",
    category: "office_supplies",
    categoryLabel: "办公用品",
    reason: "项目部打印耗材采购",
    requestedAmountCents: "10",
    estimatedAmount: null,
    status: "archived",
    statusLabel: "已归档",
    updatedAt: "2026-12-09T02:00:00.000Z",
    revision: 3,
    currentNodeName: null,
    requiresSelfReviewConfirmation: false,
    closedAt: null,
    closedByName: null,
    canDeleteDraft: false,
    canAbandon: false,
    canAdvanceReimburse: true,
    canClose: true,
    canCancelPayment: true,
    canEdit: false,
    canSubmit: false,
    canReview: false,
    canWithdraw: false,
    canArchive: false,
    canRequestPayment: true,
    archive: {
      fileId: "file-arch-1",
      fileName: "归档凭证.pdf",
      note: "已核对归档",
      archivedAt: "2026-12-08T08:00:00.000Z"
    },
    approvals: [],
    submissions: [],
    payments: [
      {
        id: "claim-1",
        code: "BX-2026-0101",
        claimType: "incidental_expense",
        payeeName: "云采办公商行",
        applicantName: "李综合",
        status: "approved_pending_payment",
        requestedAmountCents: "8050",
        fundedAmountCents: "0",
        canOpen: true,
        canCancel: false
      }
    ],
    paymentSummary: {
      paymentCount: 1,
      totalRequestedAmountCents: "8050",
      totalPaidAmountCents: "0",
      reservedAmountCents: "8050",
      availableAmountCents: null
    },
    ...overrides
  };
}

async function renderDetailPageWith(detailData: ProcurementDetail) {
  const storeRegistry = createStoreRegistry();
  setActiveStoreRegistry(storeRegistry);

  const pageComponent = GeneralProcurementDetailPage as Component & {
    setup?: NonNullable<typeof GeneralProcurementDetailPage.setup>;
    ssrRender?: unknown;
  };

  const PageWithPreloadedDetail = defineComponent({
    setup() {
      const setupResult = pageComponent.setup!(
        {},
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      ) as Record<string, { value: unknown }>;
      setupResult.loading.value = false;
      setupResult.detail.value = detailData;
      return setupResult;
    }
  });
  Object.assign(PageWithPreloadedDetail, { ssrRender: pageComponent.ssrRender });

  const ssrApp = createSSRApp(PageWithPreloadedDetail);
  ssrApp.use(storeRegistry);
  ssrApp.component("RouterLink", {
    props: ["to"],
    setup(props: Record<string, unknown>, { slots }: { slots: Slots }) {
      return () => h("a", { href: String(props.to ?? "") }, slots.default?.());
    }
  });
  for (const name of ["TButton", "TSpace", "TCard", "TAlert", "TDialog", "TTextarea", "TInput", "TSelect", "TUpload", "TPopconfirm", "TTag", "TRadio", "TRadioGroup", "TLoading", "TCheckboxGroup"]) {
    ssrApp.component(name, {
      props: ["message", "header", "visible"],
      setup(props: Record<string, unknown>, { slots }: { slots: Slots }) {
        return () =>
          h("div", [
            props.message ? String(props.message) : null,
            props.header ? String(props.header) : null,
            slots.title?.(),
            slots.default?.(),
            slots.footer?.()
          ]);
      }
    });
  }

  const html = await renderToString(ssrApp);
  return { html };
}

describe("GeneralProcurementDetailPage V1/V2 展示对齐与弹窗报错隔离", () => {
  beforeEach(() => {
    setActiveStoreRegistry(createStoreRegistry());
    runtime.fetchProcurementDetail.mockReset();
    runtime.fetchActiveCompanyEntities.mockReset();
    runtime.cancelProcurementPayment.mockReset();
    runtime.withdrawProcurement.mockReset();
    runtime.closeProcurement.mockReset();
    runtime.uploadProcurementCloseFile.mockReset();
    runtime.routerPush.mockReset();
    runtime.routerReplace.mockReset();
  });

  it("V1 0.10 元已归档单据展示「原申请金额（参考）」，无「还可申请」，并按能力位开放发起付款、员工垫付报销与标记办结", async () => {
    const { html } = await renderDetailPageWith(buildLegacyV1Detail());

    expect(html).toContain("原申请金额（参考）");
    expect(html).toContain("0.10 元");
    expect(html).not.toContain("还可申请");
    expect(html).toContain("发起付款审批");
    expect(html).toContain("员工垫付报销");
    expect(html).toContain("标记采购完成");
    expect(html).toContain("已发起申请合计");
    expect(html).toContain("80.50 元");
    expect(html).toContain("累计已实付");
    expect(html).toContain("0.00 元");
    expect(html).toContain("BX-2026-0101 · 综合采购付款 · 云采办公商行 · 待财务付款");
    expect(html).toContain('aria-label="完整审批进度"');
  });

  it("V1 即使 availableAmountCents 为 null 或 0，只要 canRequestPayment 为 true 仍显示「发起付款审批」", async () => {
    const { html } = await renderDetailPageWith(
      buildLegacyV1Detail({
        canRequestPayment: true,
        paymentSummary: {
          paymentCount: 1,
          totalRequestedAmountCents: "10",
          totalPaidAmountCents: "10",
          reservedAmountCents: "10",
          availableAmountCents: "0"
        }
      })
    );

    expect(html).toContain("发起付款审批");
    expect(html).not.toContain("还可申请");
  });

  it("V1 已办结单据仍展示办结提示与「关联付款与报销」卡片，并按能力位隐藏操作按钮", async () => {
    const { html } = await renderDetailPageWith(
      buildLegacyV1Detail({
        status: "closed",
        statusLabel: "已办结",
        closedAt: "2026-12-10T03:00:00.000Z",
        closedByName: "张综合",
        canRequestPayment: false,
        canAdvanceReimburse: false,
        canClose: false
      })
    );

    expect(html).toContain("本采购申请已由 张综合 确认完成");
    expect(html).toContain("关联付款与报销（1 笔）");
    expect(html).toContain("累计已实付");
    expect(html).not.toContain("发起付款审批");
    expect(html).not.toContain("员工垫付报销");
    expect(html).not.toContain("标记采购完成");
  });

  it("V2 单据继续展示「整单独立预计金额」并保留采购需求清单", async () => {
    const { html } = await renderDetailPageWith(
      buildLegacyV1Detail({
        id: "gp-v2-1",
        requestProtocolVersion: 2,
        status: "approved_pending_procurement",
        statusLabel: "待综合部采购",
        requestedAmountCents: null,
        estimatedAmount: "500.00",
        lines: []
      })
    );

    expect(html).toContain("预计采购金额");
    expect(html).toContain("¥500.00");
    expect(html).toContain("采购需求清单");
    expect(html).toContain("已发起申请合计");
    expect(html).toContain("累计已实付");
    expect(html).toContain('aria-label="完整审批进度"');
  });

  it("未提交草稿不触发审批进度面板，进入审批或存在历史审批轮次后挂载 ApprovalProgressPanel", async () => {
    const draftRender = await renderDetailPageWith(
      buildLegacyV1Detail({
        id: "gp-draft-1",
        status: "draft",
        statusLabel: "草稿",
        approvals: [],
        archive: null,
        payments: []
      })
    );
    expect(draftRender.html).not.toContain('aria-label="完整审批进度"');

    const pendingRender = await renderDetailPageWith(
      buildLegacyV1Detail({
        id: "gp-pending-1",
        status: "approval_pending",
        statusLabel: "审批中",
        approvals: [
          {
            id: "inst-1",
            status: "in_progress",
            nodes: [{ name: "综合部主管", approved: false }],
            actions: []
          }
        ]
      })
    );
    expect(pendingRender.html).toContain('aria-label="完整审批进度"');
  });

  it("详情页内操作弹窗使用独立 dialogError，绝不穿透污染页面级 error，且重开/关闭自动清错", async () => {
    runtime.fetchActiveCompanyEntities.mockResolvedValue([]);
    const setupResult = GeneralProcurementDetailPage.setup!(
      {},
      { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
    ) as unknown as {
      detail: { value: ProcurementDetail | undefined };
      error: { value: string };
      dialogError: { value: string };
      paymentVisible: { value: boolean };
      cancelVisible: { value: boolean };
      withdrawVisible: { value: boolean };
      openPayment: () => void;
      openCancelPayment: (id: string) => void;
      cancelPayment: () => Promise<void>;
      openWithdraw: () => void;
      withdraw: () => Promise<void>;
      clearDialogError: () => void;
    };

    setupResult.detail.value = buildLegacyV1Detail({ canWithdraw: true });

    // 1. 撤销付款草稿弹窗校验报错写入 dialogError，不污染页面级 error
    setupResult.openCancelPayment("claim-1");
    await setupResult.cancelPayment();
    expect(setupResult.dialogError.value).toBe("请填写撤销原因");
    expect(setupResult.error.value).toBe("");

    // 关闭弹窗清空 dialogError
    setupResult.clearDialogError();
    expect(setupResult.dialogError.value).toBe("");

    // 2. 打开付款弹窗清空旧页面错误
    setupResult.error.value = "上次下载失败";
    setupResult.openPayment();
    await nextTick();
    expect(setupResult.paymentVisible.value).toBe(true);
    expect(setupResult.error.value).toBe("");
    expect(setupResult.dialogError.value).toBe("");

    // 3. 撤回弹窗免填原因即可提交；接口失败时错误写入 dialogError 不污染页面级 error
    const withdrawable = buildLegacyV1Detail({ canWithdraw: true });
    runtime.fetchProcurementDetail.mockResolvedValueOnce(withdrawable);
    runtime.withdrawProcurement.mockRejectedValueOnce(new Error("已有审批人同意，当前不可自行撤回"));
    setupResult.openWithdraw();
    await setupResult.withdraw();
    expect(runtime.withdrawProcurement).toHaveBeenCalledWith(withdrawable.id, withdrawable.revision, undefined);
    expect(setupResult.dialogError.value).toBe("已有审批人同意，当前不可自行撤回");
    expect(setupResult.error.value).toBe("");

    // 无原因撤回成功时自动关闭弹窗并刷新详情
    runtime.fetchProcurementDetail.mockResolvedValueOnce(withdrawable).mockResolvedValueOnce(buildLegacyV1Detail({ status: "draft", canWithdraw: false, canEdit: true }));
    runtime.withdrawProcurement.mockResolvedValueOnce({ id: withdrawable.id });
    setupResult.openWithdraw();
    await setupResult.withdraw();
    expect(setupResult.withdrawVisible.value).toBe(false);
    expect(setupResult.dialogError.value).toBe("");
  });

  it("approvalProgressRefreshKey 在并签/多节点中间审批后自动变化，避免流程图停留在旧状态", () => {
    const setupResult = GeneralProcurementDetailPage.setup!(
      {},
      { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
    ) as unknown as {
      detail: { value: ProcurementDetail | undefined };
      approvalProgressRefreshKey: { value: string };
    };

    setupResult.detail.value = buildLegacyV1Detail({
      id: "gp-parallel-1",
      revision: 2,
      status: "approval_pending",
      currentNodeName: "综合部主管、项目经理",
      approvals: [
        {
          id: "inst-p1",
          status: "in_progress",
          nodes: [
            { name: "综合部主管", approved: false },
            { name: "项目经理", approved: false }
          ],
          actions: []
        }
      ]
    });
    const beforeKey = setupResult.approvalProgressRefreshKey.value;

    setupResult.detail.value = buildLegacyV1Detail({
      id: "gp-parallel-1",
      revision: 2,
      status: "approval_pending",
      currentNodeName: "项目经理",
      approvals: [
        {
          id: "inst-p1",
          status: "in_progress",
          nodes: [
            { name: "综合部主管", approved: true },
            { name: "项目经理", approved: false }
          ],
          actions: [
            {
              action: "approve",
              actorName: "综合部主管",
              comment: "同意",
              createdAt: "2026-12-14T02:04:01.000Z"
            }
          ]
        }
      ]
    });
    const afterKey = setupResult.approvalProgressRefreshKey.value;

    expect(afterKey).not.toBe(beforeKey);
  });

  it("Wave D: 综采详情支持展示动态下一步文案与结算占用超预估高亮预警", async () => {
    const { html } = await renderDetailPageWith(
      buildLegacyV1Detail({
        id: "gp-wd-1",
        requestProtocolVersion: 2,
        status: "approved_pending_procurement",
        statusLabel: "待综合部采购",
        requestedAmountCents: null,
        estimatedAmount: "500.00",
        nextStepLabel: "采购结算中（进行中 2 笔）",
        nextStepNote: "已有 1 笔直付和 1 笔报销正在处理中",
        settlementSummary: {
          estimatedAmountCents: "50000",
          directPaymentCount: 1,
          directPaymentRequestedAmountCents: "40000",
          directPaymentPaidAmountCents: "10000",
          reimbursementCount: 1,
          reimbursementAmountCents: "25000",
          totalOccupiedAmountCents: "65000",
          overEstimated: true,
          inProgressCount: 2,
          hasActiveDirectPayment: true,
          hasActiveReimbursement: true
        }
      } as unknown as Partial<ProcurementDetail>)
    );

    expect(html).toContain("采购结算中（进行中 2 笔）");
    expect(html).toContain("总占用已超预估");
    expect(html).toContain("¥650.00");
    expect(html).toContain("先借备用金");
  });

  it("已办结单据明确展示「已办结即完成留档」与办结附件，历史 v1 归档只读展示为「历史补充资料」", async () => {
    const { html } = await renderDetailPageWith(
      buildLegacyV1Detail({
        id: "gp-closed-1",
        status: "closed",
        statusLabel: "已办结",
        closedAt: "2026-12-24T02:30:58.000Z",
        closedByName: "杨颖",
        closeNote: "已和其他办公用品一同采购",
        closeAttachments: [
          {
            id: "ca-1",
            fileId: "file-close-1",
            originalName: "采购小票.jpg",
            mimeType: "image/jpeg",
            sizeBytes: "12345",
            uploadedByUserId: "u-yy",
            uploadedByName: "杨颖",
            createdAt: "2026-12-24T02:30:58.000Z"
          }
        ],
        canClose: false,
        canAdvanceReimburse: false,
        canRequestPayment: false
      })
    );

    expect(html).toContain("采购已完成");
    expect(html).toContain("记录本次采购完成经办信息与留存附件");
    expect(html).toContain("完成信息");
    expect(html).toContain("已和其他办公用品一同采购");
    expect(html).toContain("采购小票.jpg");
    expect(html).toContain("历史补充资料");
    expect(html).not.toContain("<h2>归档资料</h2>");
  });

  it("标记采购办结支持不传附件直接办结，也支持上传可选附件并传入 closeAttachmentFileIds", async () => {
    const closable = buildLegacyV1Detail({
      id: "gp-v2-close",
      requestProtocolVersion: 2,
      status: "approved_pending_procurement",
      statusLabel: "待综合部采购",
      canClose: true,
      revision: 4
    });
    runtime.routeParams.procurementId = closable.id;

    const setupResult = GeneralProcurementDetailPage.setup!(
      {},
      { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
    ) as unknown as {
      detail: { value: ProcurementDetail | undefined };
      closeVisible: { value: boolean };
      closeReason: { value: string };
      closeUploaderItems: {
        value: Array<{
          id: string;
          fileId?: string;
          fileName: string;
          localFile?: File | null;
          uploadState?: string;
          uploadedInSession?: boolean;
        }>;
      };
      openClose: () => void;
      uploadCloseAttachmentFile: (
        file: File,
        options: { idempotencyKey: string }
      ) => Promise<{ fileId: string; fileName: string; mimeType: string; sizeBytes: number }>;
      confirmClose: () => Promise<void>;
    };
    setupResult.detail.value = closable;

    // 1. 不上传附件也能直接办结
    runtime.fetchProcurementDetail
      .mockResolvedValueOnce(closable)
      .mockResolvedValueOnce(buildLegacyV1Detail({ id: closable.id, status: "closed", canClose: false }));
    runtime.closeProcurement.mockResolvedValueOnce({ id: closable.id });
    setupResult.openClose();
    setupResult.closeReason.value = "线下已采买完毕";
    await setupResult.confirmClose();
    expect(runtime.uploadProcurementCloseFile).not.toHaveBeenCalled();
    expect(runtime.closeProcurement).toHaveBeenCalledWith(closable.id, 4, "线下已采买完毕", undefined);
    expect(setupResult.closeVisible.value).toBe(false);

    // 2. 选择可选附件后先上传再连同 closeAttachmentFileIds 一起办结
    setupResult.detail.value = closable;
    runtime.fetchProcurementDetail
      .mockResolvedValueOnce(closable)
      .mockResolvedValueOnce(closable)
      .mockResolvedValueOnce(buildLegacyV1Detail({ id: closable.id, status: "closed", canClose: false }));
    runtime.uploadProcurementCloseFile.mockResolvedValueOnce({
      id: "file-close-uploaded-1",
      originalName: "验收单.pdf",
      mimeType: "application/pdf",
      sizeBytes: "1024"
    });
    runtime.closeProcurement.mockResolvedValueOnce({ id: closable.id });
    setupResult.openClose();
    const pdfFile = new File(["%PDF-1.4"], "验收单.pdf", { type: "application/pdf" });
    const uploaded = await setupResult.uploadCloseAttachmentFile(pdfFile, {
      idempotencyKey: "idem-gp-close-1"
    });
    setupResult.closeUploaderItems.value = [
      {
        id: "gp-close-item-1",
        fileId: uploaded.fileId,
        fileName: uploaded.fileName,
        localFile: pdfFile,
        uploadState: "uploaded",
        uploadedInSession: true
      }
    ];
    expect(setupResult.closeUploaderItems.value).toHaveLength(1);
    setupResult.closeReason.value = "附验收单";
    await setupResult.confirmClose();
    expect(runtime.uploadProcurementCloseFile).toHaveBeenCalledTimes(1);
    expect(runtime.closeProcurement).toHaveBeenLastCalledWith(
      closable.id,
      4,
      "附验收单",
      ["file-close-uploaded-1"]
    );
  });

  it("先借备用金跳转使用 type=loan 参数名，保证新建报销页自动选中暂支备用金", () => {
    runtime.routerPush.mockReset();
    const setupResult = GeneralProcurementDetailPage.setup!(
      {},
      { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
    ) as unknown as {
      detail: { value: ProcurementDetail | undefined };
      openBorrowPettyCash: () => void;
    };
    setupResult.detail.value = buildLegacyV1Detail({ id: "gp-loan-1", projectId: "proj-loan-1" });
    setupResult.openBorrowPettyCash();
    expect(runtime.routerPush).toHaveBeenCalledWith({
      path: "/费用与报销工作台/新建",
      query: { type: "loan", projectId: "proj-loan-1" }
    });
  });
});
