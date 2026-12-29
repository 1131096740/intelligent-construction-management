import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { createSSRApp, defineComponent, h, type Component, type Slots } from "vue";
import { renderToString } from "vue/server-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SpotProcurementDetailReadModel } from "../../api/spot-procurement.api";

const runtime = vi.hoisted(() => ({
  fetchSpotProcurementDetail: vi.fn(),
  closeSpotProcurement: vi.fn(),
  uploadSpotProcurementCloseFile: vi.fn(),
  routerPush: vi.fn(),
  routerReplace: vi.fn(),
  routeParams: { procurementId: "sp-close-1" }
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
    onBeforeRouteLeave: vi.fn(),
    onBeforeRouteUpdate: vi.fn(),
    useRoute: () => ({ params: runtime.routeParams, query: {} }),
    useRouter: () => ({
      push: runtime.routerPush,
      replace: runtime.routerReplace,
      resolve: (loc: { path: string; query?: Record<string, string> }) => ({
        href: `${loc.path}?${new URLSearchParams(loc.query ?? {}).toString()}`
      })
    })
  };
});

vi.mock("../../auth/auth.store", () => ({
  useAuthStore: () => ({
    user: { id: "user-1", name: "物资员甲", globalRoleKeys: ["material_staff"], roleKeys: ["material_staff"] }
  })
}));

vi.mock("../../api/spot-procurement.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/spot-procurement.api")>();
  return {
    ...original,
    fetchSpotProcurementDetail: (...args: unknown[]) => runtime.fetchSpotProcurementDetail(...args),
    closeSpotProcurement: (...args: unknown[]) => runtime.closeSpotProcurement(...args),
    uploadSpotProcurementCloseFile: (...args: unknown[]) => runtime.uploadSpotProcurementCloseFile(...args)
  };
});

import SpotProcurementDetailPage from "./SpotProcurementDetailPage.vue";

function buildSpotDetail(overrides: Partial<SpotProcurementDetailReadModel> = {}): SpotProcurementDetailReadModel {
  return {
    procurement: {
      id: "sp-close-1",
      code: "LXCG-20261224-001",
      project: { id: "proj-1", code: "XM-01", name: "示范项目" },
      supplierPartyId: null,
      supplierName: "待定",
      applicant: { id: "user-1", name: "物资员甲" },
      handler: { id: "user-1", name: "物资员甲" },
      status: "approved_in_progress",
      statusLabel: "待采购",
      approvedAmountCents: "0",
      actualCostCents: null,
      actualCost: { available: false, status: "not_available", label: "待核定" },
      closedAt: null,
      closedByName: null,
      closeNote: null,
      voidedAt: null,
      voidReason: null,
      createdAt: "2026-12-24T00:00:00.000Z",
      updatedAt: "2026-12-24T00:00:00.000Z"
    },
    closeAttachments: [],
    currentVersion: {
      id: "ver-1",
      versionNo: 1,
      status: "approved",
      requestProtocolVersion: 2,
      applicationDepartment: "工程部",
      applicationName: "物资员甲",
      purchaserDepartment: "物资部",
      purchaserName: "物资员甲",
      requestedArrivalAt: null,
      estimatedTotalAmount: "200.00",
      reason: "现场零星水泥采购",
      note: null,
      changeReason: null,
      draftRevision: 1
    } as never,
    versions: [],
    entrySnapshots: [],
    lines: [],
    invoiceComposition: {
      available: false,
      status: "not_available",
      label: "暂未统计"
    } as never,
    attachments: [],
    approval: {
      status: "approved",
      statusLabel: "已通过",
      currentNodeName: "已通过",
      currentRoleKeys: []
    },
    approvalTimeline: [],
    payments: [],
    canAdvanceReimburse: true,
    availableActions: [
      { key: "close_procurement", label: "标记采购办结", enabled: true, disabledReason: null }
    ],
    applicationPdf: {
      available: true,
      businessType: "spot_procurement_version",
      businessId: "ver-1",
      disabledReason: null
    },
    ...overrides
  } as SpotProcurementDetailReadModel;
}

describe("SpotProcurementDetailPage 采购办结可选附件与已办结留档展示", () => {
  beforeEach(() => {
    setActiveStoreRegistry(createStoreRegistry());
    vi.clearAllMocks();
    runtime.routeParams.procurementId = "sp-close-1";
  });

  it("已办结零星采购展示「已办结即完成留档」说明、办结备注与办结附件", async () => {
    const closedDetail = buildSpotDetail({
      procurement: {
        ...buildSpotDetail().procurement,
        status: "closed",
        statusLabel: "已办结",
        closedAt: "2026-12-24T03:00:00.000Z",
        closedByName: "物资主管",
        closeNote: "现场零星采购已全部买齐"
      },
      closeAttachments: [
        {
          id: "sca-1",
          fileId: "file-spot-close-1",
          originalName: "零星采购验收照片.jpg",
          mimeType: "image/jpeg",
          sizeBytes: "8192",
          uploadedByUserId: "user-2",
          uploadedByName: "物资主管",
          createdAt: "2026-12-24T03:00:00.000Z"
        }
      ],
      availableActions: []
    });

    const storeRegistry = createStoreRegistry();
    setActiveStoreRegistry(storeRegistry);
    const pageComponent = SpotProcurementDetailPage as Component & {
      setup?: NonNullable<typeof SpotProcurementDetailPage.setup>;
      ssrRender?: unknown;
    };
    const PageWrapper = defineComponent({
      setup() {
        const vm = pageComponent.setup!(
          {},
          { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
        ) as Record<string, { value: unknown }>;
        vm.loading.value = false;
        vm.detail.value = closedDetail;
        return vm;
      }
    });
    Object.assign(PageWrapper, { ssrRender: pageComponent.ssrRender });

    const ssrApp = createSSRApp(PageWrapper);
    ssrApp.use(storeRegistry);
    ssrApp.component("RouterLink", {
      props: ["to"],
      setup(props: Record<string, unknown>, { slots }: { slots: Slots }) {
        return () => h("a", { href: String(props.to ?? "") }, slots.default?.());
      }
    });
    for (const name of [
      "TButton", "TSpace", "TCard", "TAlert", "TDialog", "TTextarea", "TInput",
      "TSelect", "TUpload", "TPopconfirm", "TTag", "TRadio", "TRadioGroup",
      "TLoading", "TTable", "TDatePicker"
    ]) {
      ssrApp.component(name, {
        props: ["message", "header", "title", "visible"],
        setup(props: Record<string, unknown>, { slots }: { slots: Slots }) {
          return () =>
            h("div", [
              props.title ? String(props.title) : null,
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
    expect(html).toContain("采购已完成");
    expect(html).toContain("记录本次采购完成经办信息与留存附件");
    expect(html).toContain("完成信息");
    expect(html).toContain("现场零星采购已全部买齐");
    expect(html).toContain("零星采购验收照片.jpg");
  });

  it("零星采购办结弹窗支持不传附件直接办结，也支持可选附件上传后一并提交", async () => {
    const closable = buildSpotDetail();
    const setupResult = SpotProcurementDetailPage.setup!(
      {},
      { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
    ) as unknown as {
      detail: { value: SpotProcurementDetailReadModel | null };
      closeDialogVisible: { value: boolean };
      closeDialogReason: { value: string };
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
      openConfirmation: (kind: "close") => void;
      uploadCloseAttachmentFile: (
        file: File,
        options: { idempotencyKey: string }
      ) => Promise<{ fileId: string; fileName: string; mimeType: string; sizeBytes: number }>;
      confirmSpotClose: () => Promise<void>;
    };
    setupResult.detail.value = closable;

    // 1. 不上传附件直接办结
    runtime.fetchSpotProcurementDetail
      .mockResolvedValueOnce(closable)
      .mockResolvedValueOnce(buildSpotDetail({ availableActions: [] }));
    runtime.closeSpotProcurement.mockResolvedValueOnce({
      procurementId: closable.procurement.id,
      status: "closed",
      closedAt: "2026-12-24T03:00:00.000Z"
    });
    setupResult.openConfirmation("close");
    expect(setupResult.closeDialogVisible.value).toBe(true);
    setupResult.closeDialogReason.value = "线下采购完成";
    await setupResult.confirmSpotClose();
    expect(runtime.uploadSpotProcurementCloseFile).not.toHaveBeenCalled();
    expect(runtime.closeSpotProcurement).toHaveBeenCalledWith(
      closable.procurement.id,
      "线下采购完成",
      undefined
    );
    expect(setupResult.closeDialogVisible.value).toBe(false);

    // 2. 上传可选附件并带 closeAttachmentFileIds 办结
    setupResult.detail.value = closable;
    runtime.fetchSpotProcurementDetail
      .mockResolvedValueOnce(closable)
      .mockResolvedValueOnce(closable)
      .mockResolvedValueOnce(buildSpotDetail({ availableActions: [] }));
    runtime.uploadSpotProcurementCloseFile.mockResolvedValueOnce({
      id: "file-spot-uploaded-1",
      originalName: "零星收据.pdf",
      mimeType: "application/pdf",
      sizeBytes: "2048"
    });
    runtime.closeSpotProcurement.mockResolvedValueOnce({
      procurementId: closable.procurement.id,
      status: "closed",
      closedAt: "2026-12-24T03:01:00.000Z"
    });
    setupResult.openConfirmation("close");
    const pdfFile = new File(["%PDF-1.4"], "零星收据.pdf", { type: "application/pdf" });
    const uploaded = await setupResult.uploadCloseAttachmentFile(pdfFile, {
      idempotencyKey: "idem-close-1"
    });
    setupResult.closeUploaderItems.value = [
      {
        id: "close-item-1",
        fileId: uploaded.fileId,
        fileName: uploaded.fileName,
        localFile: pdfFile,
        uploadState: "uploaded",
        uploadedInSession: true
      }
    ];
    expect(setupResult.closeUploaderItems.value).toHaveLength(1);
    setupResult.closeDialogReason.value = "附收据留档";
    await setupResult.confirmSpotClose();
    expect(runtime.uploadSpotProcurementCloseFile).toHaveBeenCalledTimes(1);
    expect(runtime.closeSpotProcurement).toHaveBeenLastCalledWith(
      closable.procurement.id,
      "附收据留档",
      ["file-spot-uploaded-1"]
    );
  });

  it("零星采购详情页「先借备用金」跳转携带 type=loan 参数", () => {
    const windowOpen = vi.fn(() => ({} as Window));
    vi.stubGlobal("window", { open: windowOpen });
    try {
      const setupResult = SpotProcurementDetailPage.setup!(
        {},
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      ) as unknown as {
        detail: { value: SpotProcurementDetailReadModel | null };
        openBorrowPettyCash: () => void;
      };
      setupResult.detail.value = buildSpotDetail();
      setupResult.openBorrowPettyCash();
      expect(windowOpen).toHaveBeenCalledWith(
        "/费用与报销工作台/新建?type=loan&projectId=proj-1",
        "_blank",
        "noopener,noreferrer"
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("零星采购办结附件展示不硬编码 canDownload: true，由详情态真实驱动", async () => {
    const fs = await import("node:fs");
    const source = fs.readFileSync(
      new URL("./SpotProcurementDetailPage.vue", import.meta.url),
      "utf8"
    );
    expect(source).not.toMatch(/canDownload:\s*true/);
    expect(source).toContain("canDownload: Boolean(detail.value)");
  });
});
