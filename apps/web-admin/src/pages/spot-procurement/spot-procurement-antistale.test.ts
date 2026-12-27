import { effectScope, nextTick, reactive, type Ref } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import type {
  SpotProcurementDetailReadModel,
  SpotProcurementLineReadModel,
  SpotProcurementPaymentDetailReadModel
} from "../../api/spot-procurement.api";
import SpotProcurementDetailPage from "./SpotProcurementDetailPage.vue";
import DirectSpotPaymentDialog from "./components/DirectSpotPaymentDialog.vue";

const runtime = vi.hoisted(() => ({
  route: { params: { procurementId: "proc-1" }, query: {} as Record<string, string>, fullPath: "/零星采购/proc-1" },
  fetchDetail: vi.fn(),
  fetchDefinitions: vi.fn(),
  fetchCreateProjects: vi.fn(),
  updateDraft: vi.fn(),
  uploadDraftFile: vi.fn(),
  fetchActiveCompanyEntities: vi.fn()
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
    useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
    onBeforeRouteLeave: () => undefined,
    onBeforeRouteUpdate: () => undefined
  };
});

vi.mock("../../api/spot-procurement.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/spot-procurement.api")>();
  return {
    ...original,
    fetchSpotProcurementDetail: runtime.fetchDetail,
    fetchSpotProcurementApplicationDefinitions: runtime.fetchDefinitions,
    fetchSpotProcurementCreateProjectOptions: runtime.fetchCreateProjects,
    updateSpotProcurementDraft: runtime.updateDraft,
    uploadSpotProcurementDraftFile: runtime.uploadDraftFile
  };
});

vi.mock("../../api/company-entity.api", () => ({
  fetchActiveCompanyEntities: runtime.fetchActiveCompanyEntities
}));

runtime.route = reactive(runtime.route);

function makeEditableDetail(
  revision: number,
  attachments: Array<{ fileId: string; fileName: string; purpose: string; status: string; statusLabel: string }>
) {
  return {
    procurement: {
      id: "proc-1",
      code: "LXCG-001",
      status: "draft",
      project: { id: "proj-1", code: "P1", name: "测试项目" }
    },
    versions: [{ id: "ver-1", status: "draft" }],
    currentVersion: {
      id: "ver-1",
      draftRevision: revision,
      requestProtocolVersion: 2,
      applicationDepartment: "工程部",
      applicationName: "张三",
      requestedArrivalAt: "2026-12-30T00:00:00.000Z",
      estimatedTotalAmount: "500.00",
      reason: "施工急用",
      note: "初始备注"
    },
    lines: [
      {
        id: "line-1",
        materialName: "止水钢板",
        specification: "400x3",
        unit: "米",
        quantity: "10",
        estimatedUnitPrice: "50.00",
        estimatedAmount: "500.00",
        note: ""
      }
    ],
    attachments,
    availableActions: [
      { key: "edit_draft", label: "编辑草稿", enabled: true, disabledReason: null }
    ]
  } as unknown as SpotProcurementDetailReadModel;
}

describe("SpotProcurementDetailPage autosave attachment preservation & DirectSpotPaymentDialog live total", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setActiveStoreRegistry(createStoreRegistry());
    runtime.route.params.procurementId = "proc-1";
    runtime.fetchDefinitions.mockResolvedValue({ application: { version: 2 }, line: { version: 2 } });
    runtime.fetchCreateProjects.mockResolvedValue([]);
    runtime.fetchActiveCompanyEntities.mockResolvedValue([]);
  });

  it("uploads new draft attachments once, promotes them into retainedAttachmentFileIds, and preserves them across subsequent autosaves without re-uploading", async () => {
    const existingAttachment = {
      fileId: "file-existing",
      fileName: "原报价单.pdf",
      purpose: "merchant_quote",
      status: "active",
      statusLabel: "有效"
    };
    const uploadedQuoteAttachment = {
      fileId: "file-new-quote",
      fileName: "补充报价单.pdf",
      purpose: "merchant_quote",
      status: "active",
      statusLabel: "有效"
    };
    const uploadedPhotoAttachment = {
      fileId: "file-new-photo",
      fileName: "现场照片.jpg",
      purpose: "reference_photo",
      status: "active",
      statusLabel: "有效"
    };

    const initialDetail = makeEditableDetail(1, [existingAttachment]);
    const detailAfterSave1 = makeEditableDetail(2, [
      existingAttachment,
      uploadedQuoteAttachment,
      uploadedPhotoAttachment
    ]);
    const detailAfterSave2 = makeEditableDetail(3, [
      existingAttachment,
      uploadedQuoteAttachment,
      uploadedPhotoAttachment
    ]);

    runtime.uploadDraftFile
      .mockResolvedValueOnce({ id: "file-new-quote" })
      .mockResolvedValueOnce({ id: "file-new-photo" });
    runtime.updateDraft
      .mockResolvedValueOnce({ procurementId: "proc-1", versionId: "ver-1", draftRevision: 2 })
      .mockResolvedValueOnce({ procurementId: "proc-1", versionId: "ver-1", draftRevision: 3 });
    runtime.fetchDetail
      .mockResolvedValueOnce(structuredClone(initialDetail)) // openEdit fresh read
      .mockResolvedValueOnce(structuredClone(initialDetail)) // upload quote capability
      .mockResolvedValueOnce(structuredClone(initialDetail)) // upload photo capability
      .mockResolvedValueOnce(structuredClone(initialDetail)) // updateDraft #1 capability
      .mockResolvedValueOnce(structuredClone(detailAfterSave1)) // confirmed read #1
      .mockResolvedValueOnce(structuredClone(detailAfterSave1)) // updateDraft #2 capability
      .mockResolvedValueOnce(structuredClone(detailAfterSave2)); // confirmed read #2

    const scope = effectScope();
    const vm = scope.run(() =>
      (
        SpotProcurementDetailPage as unknown as {
          setup: (
            props: Record<string, never>,
            ctx: { expose: () => void }
          ) => {
            detail: Ref<SpotProcurementDetailReadModel | null>;
            spotProcurementCapability: Ref<SpotProcurementDetailReadModel | null>;
            editForm: { note: string };
            editQuotationFiles: Ref<Array<{ name?: string; raw?: File }>>;
            editReferencePhotoFiles: Ref<Array<{ name?: string; raw?: File }>>;
            retainedAttachmentFileIds: Ref<string[]>;
            openEdit: (mode?: "draft" | "version") => Promise<void>;
            saveDraft: (automatic?: boolean) => Promise<void>;
          };
        }
      ).setup({}, { expose: () => undefined })
    )!;

    try {
      vm.detail.value = structuredClone(initialDetail);
      vm.spotProcurementCapability.value = structuredClone(initialDetail);
      await vm.openEdit("draft");

      const quoteFile = new File(["quote"], "补充报价单.pdf", { type: "application/pdf" });
      const photoFile = new File(["photo"], "现场照片.jpg", { type: "image/jpeg" });
      vm.editQuotationFiles.value = [{ name: quoteFile.name, raw: quoteFile }];
      vm.editReferencePhotoFiles.value = [{ name: photoFile.name, raw: photoFile }];
      vm.editForm.note = "第一次自动保存";

      // Autosave #1: uploads quote + photo once, promotes them to retainedAttachmentFileIds, clears pickers
      await vm.saveDraft(true);
      expect(runtime.uploadDraftFile).toHaveBeenCalledTimes(2);
      expect(vm.editQuotationFiles.value).toEqual([]);
      expect(vm.editReferencePhotoFiles.value).toEqual([]);
      expect(vm.retainedAttachmentFileIds.value).toEqual([
        "file-existing",
        "file-new-quote",
        "file-new-photo"
      ]);

      // Autosave #2 after further typing: MUST NOT re-upload and MUST preserve all 3 attachments
      vm.editForm.note = "第二次自动保存";
      await vm.saveDraft(true);
      expect(runtime.uploadDraftFile).toHaveBeenCalledTimes(2);
      expect(runtime.updateDraft).toHaveBeenCalledTimes(2);
      const secondPayload = runtime.updateDraft.mock.calls[1]![1] as {
        attachments: Array<{ fileId: string; category: string }>;
      };
      expect(secondPayload.attachments.map((item) => item.fileId)).toEqual([
        "file-existing",
        "file-new-quote",
        "file-new-photo"
      ]);
    } finally {
      scope.stop();
    }
  });

  it("DirectSpotPaymentDialog recalculates requestedAmountYuan in real time on line quantity/price/subtotal edits and removals in both create and edit modes", async () => {
    const lines: SpotProcurementLineReadModel[] = [
      {
        id: "l-1",
        sortOrder: 1,
        materialName: "止水钢板",
        specification: "400x3",
        unit: "米",
        quantity: "10",
        estimatedUnitPrice: "50.00",
        estimatedAmount: "500.00",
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
        id: "l-2",
        sortOrder: 2,
        materialName: "橡胶止水带",
        specification: "300x8",
        unit: "米",
        quantity: "5",
        estimatedUnitPrice: "20.00",
        estimatedAmount: "100.00",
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

    const editPayment = {
      payment: {
        id: "pay-draft-1",
        code: "LXCG-001-P001",
        paymentType: "company_direct",
        merchantName: "华东建材",
        payeeName: "华东建材",
        approvalAmountCents: "60000",
        payerAccountKind: "pending",
        paymentMethod: "wechat"
      },
      actualLines: [
        { materialName: "止水钢板", specification: "400x3", unit: "米", quantity: "10", unitPrice: "50.00", amountCents: "50000", note: null },
        { materialName: "橡胶止水带", specification: "300x8", unit: "米", quantity: "5", unitPrice: "20.00", amountCents: "10000", note: null }
      ],
      evidenceFiles: []
    } as unknown as SpotProcurementPaymentDetailReadModel;

    const props = reactive({
      visible: true,
      procurementId: "proc-1",
      procurementCode: "LXCG-001",
      projectName: "P1 · 测试项目",
      lines,
      settlementSummary: null,
      editPayment
    });

    const scope = effectScope();
    const vm = scope.run(() =>
      (
        DirectSpotPaymentDialog as unknown as {
          setup: (
            p: typeof props,
            ctx: { emit: () => void; expose: () => void }
          ) => {
            form: {
              requestedAmountYuan: string;
              actualLines: Array<{
                materialName: string;
                quantity: string;
                unitPrice: string;
                amountYuan: string;
              }>;
            };
            onLineMetricChange: (line: { quantity: string; unitPrice: string; amountYuan: string }) => void;
            onLineAmountChange: (line: { amountYuan: string }, val: string) => void;
            removeLine: (index: number) => void;
            addLine: () => void;
            onRequestedAmountChange: (val: string) => void;
          };
        }
      ).setup(props, { emit: () => undefined, expose: () => undefined })
    )!;

    try {
      await nextTick();
      expect(vm.form.requestedAmountYuan).toBe("600.00");

      // In edit mode, modifying quantity MUST recalculate line subtotal and total immediately
      vm.form.actualLines[0]!.quantity = "12";
      vm.onLineMetricChange(vm.form.actualLines[0]!);
      expect(vm.form.actualLines[0]!.amountYuan).toBe("600.00");
      expect(vm.form.requestedAmountYuan).toBe("700.00");

      // Clearing quantity clears stale line subtotal and reduces total immediately
      vm.form.actualLines[0]!.quantity = "";
      vm.onLineMetricChange(vm.form.actualLines[0]!);
      expect(vm.form.actualLines[0]!.amountYuan).toBe("");
      expect(vm.form.requestedAmountYuan).toBe("100.00");

      // Direct line subtotal edit updates total even after a manual top-level override
      vm.form.requestedAmountYuan = "888.00";
      vm.onRequestedAmountChange("888.00");
      vm.onLineAmountChange(vm.form.actualLines[0]!, "250.50");
      expect(vm.form.requestedAmountYuan).toBe("350.50");

      // Deleting an unpriced blank line preserves manual override, whereas deleting a priced line recalculates
      vm.addLine();
      vm.form.requestedAmountYuan = "333.00";
      vm.onRequestedAmountChange("333.00");
      vm.removeLine(2); // blank line
      expect(vm.form.requestedAmountYuan).toBe("333.00");

      vm.removeLine(1); // priced line (100.00)
      expect(vm.form.requestedAmountYuan).toBe("250.50");
    } finally {
      scope.stop();
    }
  });
});
