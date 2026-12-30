/* eslint-disable vue/one-component-per-file */
import { createSSRApp, defineComponent, h, type Component, type Ref } from "vue";
import { renderToString } from "vue/server-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ContractDetailResponse } from "../../api/contract-detail.api";
import ContractDetailPage from "./ContractDetailPage.vue";

const runtime = vi.hoisted(() => ({
  route: { params: { contractId: "HT-2026-031" }, query: {} },
  push: vi.fn(),
  detail: vi.fn(),
  ledger: vi.fn(),
  approvalPdf: vi.fn(),
  bodyPdf: vi.fn(),
  bundleCapability: vi.fn(),
  bundle: vi.fn(),
  save: vi.fn(),
  fileCapability: vi.fn(),
  downloadFileByTicket: vi.fn(),
  apiFetch: vi.fn()
}));

vi.mock("vue-router", async (importOriginal) => ({
  ...await importOriginal<typeof import("vue-router")>(),
  useRoute: () => runtime.route,
  useRouter: () => ({ push: runtime.push })
}));
vi.mock("../../auth/auth.store", () => ({
  useAuthStore: () => ({ user: { id: "operator-1", roleKeys: ["contract_staff"] } })
}));
vi.mock("../../api/core-flow-read.api", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../api/core-flow-read.api")>(),
  fetchContractDetail: runtime.detail,
  fetchContractLifecycleLedger: runtime.ledger,
  downloadApprovalForm: runtime.approvalPdf,
  downloadPrivateFileByTicket: runtime.downloadFileByTicket,
  getPrivateFileDownloadTicketCapability: runtime.fileCapability,
  saveBlob: runtime.save
}));
vi.mock("../../api/api-fetch", () => ({ apiFetch: runtime.apiFetch }));
vi.mock("../../api/contract-workbench.api", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../api/contract-workbench.api")>(),
  fetchContractRichBodyPdfBlob: runtime.bodyPdf
}));
vi.mock("../../api/archive-bundle.api", () => ({
  getArchiveBundleCapability: runtime.bundleCapability,
  downloadContractArchiveBundle: runtime.bundle
}));
vi.mock("./SignedContractChanges.vue", () => ({ default: { render: () => null } }));
vi.mock("./EffectiveContractTaxFacts.vue", () => ({ default: { render: () => null } }));
vi.mock("./ContractWorkCompletionSection.vue", () => ({ default: { render: () => null } }));
vi.mock("../../components/ApprovalProgressPanel.vue", () => ({
  default: defineComponent({
    name: "ApprovalProgressPanel",
    props: {
      businessType: { type: String, default: "" },
      businessId: { type: String, default: "" }
    },
    setup(props) {
      return () => h("div", {
        "data-approval-progress": "1",
        "data-business-type": props.businessType,
        "data-business-id": props.businessId
      });
    }
  })
}));
vi.mock("../../components/ApprovalRejectionBanner.vue", () => ({
  default: defineComponent({
    name: "ApprovalRejectionBanner",
    props: {
      businessType: { type: String, default: "" },
      businessId: { type: String, default: "" },
      active: { type: Boolean, default: false },
      refreshKey: { type: String, default: "" }
    },
    setup(props) {
      return () => h("div", {
        "data-rejection-banner": "1",
        "data-business-type": props.businessType,
        "data-business-id": props.businessId,
        "data-active": String(props.active)
      });
    }
  })
}));

const contractId = "2a888482-565d-4326-a668-d8072cf480ca";
const versionId = "version-31";
const pdf = new Blob(["%PDF-test"], { type: "application/pdf" });

function detail(status = "rejected"): ContractDetailResponse {
  const canDownload = status === "in_approval" || status === "approved" || status === "effective";
  return {
    id: "HT-2026-031", contractVersionId: versionId, title: "HT-2026-031 · 钢材采购",
    meta: [
      { label: "当前状态", value: status === "effective" ? "已生效" : canDownload ? "审批中" : "合同状态未读取" },
      { label: "当前版本", value: "合同 v1" }
    ],
    changeVersions: [{
      versionNo: 1, changeType: "original", status, amountCents: "1005006", changeReason: null,
      changeDirection: null, changeAmountCents: null, approvalRoute: ["chairman_or_general_manager"], archiveEffect: null
    }],
    baseInfo: [{ label: "合同编号", value: "HT-2026-031" }, { label: "项目", value: "滨江工程" }],
    effectivenessSteps: [], paymentTermStages: [], settlementBlockMessage: "",
    settlementPayment: { summary: [], settlementRows: [], paymentRows: [], calculationNote: "" },
    archiveFiles: [], approvalTimeline: [], disabledReasons: [], chainLinks: [],
    availableActions: canDownload ? [{
      key: "download_approval_form", label: "下载审批单", enabled: true, kind: "normal"
    } as ContractDetailResponse["availableActions"][number]] : [],
    availableActionKeys: canDownload ? ["download_approval_form"] : [],
    reviewApprovalContext: null, withdrawApprovalContext: null, primaryAction: null,
    documentContentRevision: null, documentContentFingerprint: null,
    simpleForm: {
      contractName: "钢材采购", contractNo: "HT-2026-031", contractTypeKey: "material_purchase", contractRelationship: "in_ledger",
      partyA: { name: "甲方建设", contactName: "李工", contactPhone: "02300001234" },
      partyB: { name: "乙方供应", bankName: "供应银行", bankAccountName: "供应商账户", bankAccountNo: "789123" },
      amountYuan: 10050.06, taxRatePercent: "13", invoiceType: "增值税专用发票", pricingMode: "tax_inclusive",
      signDate: "2026-12-01", startDate: "2026-12-02", endDate: "2026-12-30",
      deliveryLocation: "项目北门", qualityRequirement: "按封样验收", settlementMethod: "按月结算",
      paymentTermsText: "验收后 30 日付款", extraClausesText: "第一段\n\n第二段"
    },
    notionBill: {
      columns: [
        { id: "name", name: "名称", type: "text" },
        { id: "site.phase", name: "适用区域", type: "multi_select", options: ["北区", "南区"] },
        { id: "stage", name: "阶段", type: "select" },
        { id: "amountInclTax", name: "含税合价(元)", type: "number", systemKey: "amountInclTax" }
      ],
      rows: [{ id: "item-1", cells: {
        name: "螺纹钢", "site.phase": ["北区", "南区"], stage: "主体", amountInclTax: 10050.06
      } }],
      totalAmountYuan: 10050.06, totalAmountInclTaxYuan: 10050.06, totalAmountExclTaxYuan: 8893.86, totalTaxAmountYuan: 1156.20
    },
    richBody: { pdfFileName: "《钢材采购》-合同正文.pdf", pdfDownloadUrl: `/contract-drafts/${versionId}/rich-body/pdf` },
    richBodyLifecycle: { status, counterpartySignedFiles: [] },
    qualificationFiles: [{ id: "qual-1", originalName: "供应商资质.png", mimeType: "image/png" }],
    counterpartyScans: [{ id: "scan-1", originalName: "乙方签章.pdf", mimeType: "application/pdf" }],
    canEditInSimpleWorkbench: status === "rejected" || status === "withdrawn"
  };
}

type PageBindings = {
  reloadContractDetail: () => Promise<boolean>;
  sensitiveAction: { kind: string | null; visible: boolean };
  archiveBundleDialog: Ref<boolean>;
  documentPreview: Ref<{ name: string; type: string } | null>;
  closeDocumentPreview: () => void;
  contractInlineGalleryItems: Ref<Array<{ fileId?: string; fileName: string; canDownload?: boolean; onDownload?: () => Promise<void> | void }>>;
  openContractDocument: (
    file: { id: string; name: string; source: "body" | "simple" | "scan" | "formal"; canDownload: boolean; previewType?: "pdf" | "image" },
    download: boolean
  ) => Promise<void>;
};

async function renderDetail(data: ContractDetailResponse) {
  runtime.detail.mockResolvedValue(data);
  const page = ContractDetailPage as unknown as Component & { setup: (props: object, context: object) => PageBindings };
  let bindings!: PageBindings;
  const app = createSSRApp({
    ...page,
    async setup(props: object, context: object) {
      bindings = page.setup(props, context);
      await bindings.reloadContractDetail();
      return bindings;
    }
  } as Component);
  const buttons = new Map<string, () => void>();
  const dialogs = new Map<string, () => void>();
  app.component("TButton", defineComponent({
    emits: ["click"],
    setup(_, { attrs, slots, emit }) {
      return () => {
        const content = slots.default?.() ?? [];
        const label = String(attrs["aria-label"] ?? content.map(node => String(node.children)).join("").trim());
        buttons.set(label, () => emit("click"));
        return h("button", content);
      };
    }
  }));
  app.component("TDialog", defineComponent({
    props: { header: String },
    emits: ["confirm"],
    setup(props, { slots, emit }) {
      if (props.header) dialogs.set(props.header, () => emit("confirm"));
      return () => h("div", slots.default?.());
    }
  }));
  app.component("TTable", defineComponent({
    props: { columns: Array<{ colKey: string; title: string }>, data: Array<Record<string, unknown>> },
    setup(props, { slots }) {
      return () => h("table", [
        h("thead", h("tr", props.columns?.map(column => h("th", column.title)))),
        h("tbody", props.data?.map(row => h("tr", props.columns?.map(column => h("td", slots[column.colKey]?.({ row })))))),
        h("tfoot", h("tr", h("td", slots.footerSummary?.())))
      ]);
    }
  }));
  app.component("TTag", defineComponent({
    props: { theme: String },
    setup(props, { slots }) { return () => h("span", { "data-tone": props.theme }, slots.default?.()); }
  }));
  for (const name of ["TAlert", "TSpace", "TTooltip", "TCheckbox", "TCheckboxGroup", "TTextarea", "TSelect", "TLink", "TUpload", "TTabs", "TTabPanel"]) {
    app.component(name, defineComponent({ setup(_, { slots }) { return () => h("div", slots.default?.()); } }));
  }
  const html = await renderToString(app);
  return { html, buttons, dialogs, bindings };
}

describe("streamlined contract detail", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    runtime.route.params.contractId = "HT-2026-031";
  });

  it("renders key information, all bill columns, colored selections, clauses, and flat documents", async () => {
    const rejected = detail();
    delete rejected.richBodyLifecycle;
    const { html, buttons, bindings } = await renderDetail(rejected);
    for (const value of [
      "HT-2026-031", "滨江工程", "钢材采购", "材料采购合同", "表内（我方签约）", "已驳回",
      "02300001234", "供应银行", "789123", "10,050.06", "人民币壹万零伍拾元零陆分",
      "13%", "增值税专用发票", "含税", "2026-12-01", "2026-12-30", "项目北门",
      "按封样验收", "按月结算", "验收后 30 日付款", "第一段\n\n第二段",
      "适用区域", "螺纹钢", "主体", "不含税合价合计", "税金合计", "含税合价合计", "8,893.86", "1,156.20", "乙方签章.pdf", "供应商资质.png"
    ]) expect(html).toContain(value);
    for (const label of ["不含税合价合计", "税金合计", "含税合价合计"]) {
      expect(html.match(new RegExp(`>${label}(?=[<\\s])`, "gu"))).toHaveLength(2);
    }
    expect(html).toMatch(/data-tone="primary"[^>]*>\s*北区/);
    expect(html).toMatch(/data-tone="success"[^>]*>\s*南区/);
    expect(html).not.toMatch(/<input|营业执照|开户许可证|法人身份证/);
    buttons.get("前往工作台修改并重提")!();
    expect(runtime.push).toHaveBeenCalledWith(`/合同工作台/${versionId}`);

    const image = new Blob(["fixture"], { type: "image/png" });
    // Inline gallery automatically loads counterparty scans & qualification images on overview render.
    expect(runtime.apiFetch.mock.calls).toEqual([
      [`/contract-drafts/${versionId}/simple/files/scan-1`],
      [`/contract-drafts/${versionId}/simple/files/qual-1`]
    ]);
    runtime.apiFetch.mockClear();
    runtime.apiFetch.mockResolvedValueOnce(new Response(image)).mockResolvedValueOnce(new Response(image));
    expect(buttons.has("预览 供应商资质.png")).toBe(false);
    expect(buttons.has("下载 供应商资质.png")).toBe(false);
    const qualGalleryItem = bindings.contractInlineGalleryItems.value.find(
      (item: { fileName: string }) => item.fileName === "供应商资质.png"
    );
    expect(qualGalleryItem?.onDownload).toBeTruthy();
    await bindings.openContractDocument({ id: "qual-1", name: "供应商资质.png", source: "simple", canDownload: true, previewType: "image" }, false);
    await vi.waitFor(() => expect(bindings.documentPreview.value).toMatchObject({ name: "供应商资质.png", type: "image" }));
    bindings.closeDocumentPreview();
    await qualGalleryItem!.onDownload!();
    await vi.waitFor(() => expect(runtime.save).toHaveBeenCalledWith(expect.any(Blob), "供应商资质.png"));
    expect(runtime.apiFetch.mock.calls).toEqual([
      [`/contract-drafts/${versionId}/simple/files/qual-1`],
      [`/contract-drafts/${versionId}/simple/files/qual-1?download=1`]
    ]);
  });

  it("uses the same exact workbench link for a withdrawn draft", async () => {
    const { html, buttons } = await renderDetail(detail("withdrawn"));
    expect(html).toContain("已撤回");
    buttons.get("前往工作台修改并重提")!();
    expect(runtime.push).toHaveBeenCalledWith(`/合同工作台/${versionId}`);
  });

  it("uses the contract PDF's cent rounding for both displayed amounts", async () => {
    const data = detail();
    data.simpleForm!.amountYuan = 1.005;
    const { html } = await renderDetail(data);
    expect(html).toMatch(/[¥￥]1\.00/u);
    expect(html).toContain("人民币壹元整");
  });

  it.each(["in_approval", "approved", "effective"])("deduplicates header approval PDF button and mounts bottom ApprovalProgressPanel for %s", async status => {
    const { html, buttons, bindings } = await renderDetail(detail(status));
    expect(buttons.has("下载合同审批单 PDF")).toBe(false);
    expect(html).toContain('data-approval-progress="1"');
    expect(html).toContain('data-business-type="contract_version"');
    expect(html).toContain(`data-business-id="${versionId}"`);
    expect(bindings.sensitiveAction.visible).toBe(false);
  });

  it("downloads the contract body and packages the effective contract using its exact ledger ID", async () => {
    runtime.bodyPdf.mockResolvedValue({ blob: pdf, fileName: "《钢材采购》-合同正文.pdf" });
    runtime.ledger.mockResolvedValue({ rows: [
      { id: "HT-2026-0310", contractId: "other-contract" }, { id: "HT-2026-031", contractId }
    ] });
    runtime.bundleCapability.mockResolvedValue({ canDownload: true });
    const zip = new Blob(["zip"], { type: "application/zip" });
    runtime.bundle.mockResolvedValue({ blob: zip, fileName: "钢材采购.zip" });
    const { buttons, dialogs, bindings } = await renderDetail(detail("effective"));
    const bodyGalleryItem = bindings.contractInlineGalleryItems.value.find(
      (item: { fileName: string }) => item.fileName === "《钢材采购》-合同正文.pdf"
    );
    expect(bodyGalleryItem?.onDownload).toBeTruthy();
    await bodyGalleryItem!.onDownload!();
    await vi.waitFor(() => expect(runtime.save).toHaveBeenCalledWith(pdf, "《钢材采购》-合同正文.pdf"));
    expect(runtime.bodyPdf).toHaveBeenCalledWith(versionId, true);
    buttons.get("一键打包电子归档 (ZIP)")!();
    expect(bindings.archiveBundleDialog.value).toBe(true);
    expect(runtime.bundle).not.toHaveBeenCalled();
    dialogs.get("打包电子归档")!();
    await vi.waitFor(() => expect(runtime.save).toHaveBeenCalledWith(zip, "钢材采购.zip"));
    expect(runtime.bundleCapability).toHaveBeenCalledWith("contract", contractId);
    expect(runtime.bundle).toHaveBeenCalledWith(contractId);
    buttons.get("起草变更或补充协议（在线送审）")!();
    await vi.waitFor(() => expect(runtime.push).toHaveBeenCalledWith({
      path: "/合同工作台/新建", query: { originalContractId: contractId }
    }));
  });

  it("preserves the original formal PDF and archive actions for an effective legacy contract", async () => {
    const data = detail("effective");
    delete data.simpleForm;
    delete data.notionBill;
    delete data.richBody;
    delete data.richBodyLifecycle;
    delete data.qualificationFiles;
    delete data.counterpartyScans;
    data.formalFiles = [{
      formalFileId: "final-1", purpose: "mutually_signed_final", fileId: "legacy-file",
      fileName: "旧合同归档.pdf", pageCount: 2, sourceRevision: 1, documentContentRevision: null,
      documentContentFingerprint: null, status: "active", uploadedByUserId: "u-1",
      confirmedByUserId: "u-2", confirmedAt: "2026-12-01"
    }];
    runtime.fileCapability.mockResolvedValue({
      action: { key: "create_private_file_download_ticket", enabled: true },
      availableActions: ["create_private_file_download_ticket"]
    });
    runtime.downloadFileByTicket.mockResolvedValue({
      blob: pdf,
      fileName: "旧合同归档.pdf",
      mimeType: "application/pdf"
    });
    const { html, buttons, bindings } = await renderDetail(data);
    expect(html).toContain("滨江工程");
    expect(html).toContain("双方盖章最终归档件");
    expect(html).not.toContain("含税合价合计");
    expect(buttons.has("下载 旧合同归档.pdf")).toBe(false);
    const legacyGalleryItem = bindings.contractInlineGalleryItems.value.find(
      (item: { fileName: string }) => item.fileName === "旧合同归档.pdf"
    );
    expect(legacyGalleryItem).toMatchObject({ fileId: "legacy-file", canDownload: true });
    await bindings.openContractDocument({ id: "legacy-file", name: "旧合同归档.pdf", source: "formal", canDownload: true, previewType: "pdf" }, false);
    await vi.waitFor(() =>
      expect(bindings.documentPreview.value).toMatchObject({
        name: "旧合同归档.pdf",
        type: "pdf",
        objectUrl: true
      })
    );
    expect(runtime.fileCapability).toHaveBeenCalledWith("legacy-file");
    expect(runtime.downloadFileByTicket).toHaveBeenCalledWith(
      "legacy-file",
      {
        downloadReason: "合同详情在线预览",
        accessMode: "preview"
      },
      "preview-blob"
    );
    expect(bindings.sensitiveAction.visible).toBe(false);
  });

  it("supports inline PDF preview and original Excel download for Excel qualificationFiles", async () => {
    const data = detail("in_approval");
    data.qualificationFiles = [
      {
        id: "qual-xlsx-1",
        originalName: "水稳料合同单价表.xlsx",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      }
    ];
    const excelBlob = new Blob(["PK\x03\x04"], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    });
    runtime.apiFetch.mockImplementation(async (url: string) => ({
      ok: true,
      blob: async () => (url.includes("download=1") ? excelBlob : pdf)
    }));

    const { buttons, bindings } = await renderDetail(data);
    expect(buttons.has("预览 水稳料合同单价表.xlsx")).toBe(false);
    expect(buttons.has("下载 水稳料合同单价表.xlsx")).toBe(false);
    const xlsxGalleryItem = bindings.contractInlineGalleryItems.value.find(
      (item: { fileName: string }) => item.fileName === "水稳料合同单价表.xlsx"
    );
    expect(xlsxGalleryItem?.onDownload).toBeTruthy();

    await bindings.openContractDocument({ id: "qual-xlsx-1", name: "水稳料合同单价表.xlsx", source: "simple", canDownload: true, previewType: "pdf" }, false);
    await vi.waitFor(() =>
      expect(bindings.documentPreview.value).toMatchObject({
        name: "水稳料合同单价表.xlsx",
        type: "pdf",
        objectUrl: true
      })
    );
    expect(runtime.apiFetch).toHaveBeenCalledWith(
      `/contract-drafts/${encodeURIComponent(versionId)}/simple/files/qual-xlsx-1`
    );

    await xlsxGalleryItem!.onDownload!();
    await vi.waitFor(() =>
      expect(runtime.save).toHaveBeenCalledWith(excelBlob, "水稳料合同单价表.xlsx")
    );
    expect(runtime.apiFetch).toHaveBeenCalledWith(
      `/contract-drafts/${encodeURIComponent(versionId)}/simple/files/qual-xlsx-1?download=1`
    );
  });

  it("displays post-supplement 4-decimal effective contract amount and original amount for simpleForm contracts", async () => {
    const data = detail("effective");
    data.baseInfo = [
      { label: "合同编号", value: "HT-2026-031" },
      { label: "项目", value: "滨江工程" },
      { label: "合同金额", value: "¥12500.0050" },
      { label: "原版本合同金额", value: "¥10050.0600" }
    ];
    const { html } = await renderDetail(data);
    expect(html).toContain("¥12,500.0050");
    expect(html).toContain("原合同金额");
    expect(html).toContain("¥10,050.0600");
    expect(html).toContain("人民币壹万贰仟伍佰元零伍厘");
  });

  it("activates ApprovalRejectionBanner when contract version status is approval_rejected", async () => {
    const { html: rejectedHtml } = await renderDetail(detail("approval_rejected"));
    expect(rejectedHtml).toContain('data-rejection-banner="1"');
    expect(rejectedHtml).toContain('data-active="true"');

    const { html: pendingHtml } = await renderDetail(detail("in_approval"));
    expect(pendingHtml).toContain('data-rejection-banner="1"');
    expect(pendingHtml).toContain('data-active="false"');
  });

  it("P0-11: renders effective v1 contract detail cleanly when an abandoned v2 change version exists without showing change/archive actions", async () => {
    const data = detail("effective");
    data.meta = [
      { label: "当前状态", value: "已生效", tone: "success" },
      { label: "当前版本", value: "合同 v1" }
    ];
    data.availableActions = [];
    data.availableActionKeys = [];
    (data as unknown as { changeVersions: unknown }).changeVersions = [
      {
        versionNo: 2,
        status: "abandoned",
        changeType: "change",
        changeReason: "临时变更已放弃",
        changeDirection: "increase",
        changeAmountCents: "50000",
        amountCents: "150000",
        approvalRoute: [],
        approvalRouteLabel: "历史路线未冻结",
        archiveEffect: null
      },
      {
        versionNo: 1,
        status: "effective",
        changeType: "original",
        changeReason: null,
        changeDirection: null,
        changeAmountCents: null,
        amountCents: "100000",
        approvalRoute: ["chairman_or_general_manager"],
        approvalRouteLabel: "原合同",
        archiveEffect: null
      }
    ];

    const { html } = await renderDetail(data);
    expect(html).not.toContain("合同版本历史数据异常");
    expect(html).not.toContain("未能读取合同详情");
    expect(html).toContain("HT-2026-031");
    expect(html).toContain("已生效");
    expect(html).not.toContain("合同变更归档生效确认");
  });
});
