import { readFileSync } from "node:fs";
import { effectScope, nextTick } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { InlineFileGalleryItem } from "../../lib/inline-file-gallery";

const runtime = vi.hoisted(() => ({
  query: {} as Record<string, string>,
  push: vi.fn(),
  replace: vi.fn(),
  fetchCreateOptions: vi.fn(),
  fetchSelectableProcurements: vi.fn(),
  fetchExpenseCategories: vi.fn(),
  fetchSelectableBatches: vi.fn(),
  createExpenseClaim: vi.fn(),
  submitExpenseClaim: vi.fn(),
  fetchCapability: vi.fn(),
  uploadPreCreateAttachment: vi.fn()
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

vi.mock("vue-router", () => ({
  useRoute: () => ({ query: runtime.query }),
  useRouter: () => ({ push: runtime.push, replace: runtime.replace }),
  onBeforeRouteLeave: vi.fn()
}));

vi.mock("../../auth/auth.store", () => ({
  useAuthStore: () => ({
    user: { id: "user-1", name: "测试员工", roles: ["employee"] }
  })
}));

vi.mock("tdesign-vue-next", () => ({
  MessagePlugin: { success: vi.fn(), error: vi.fn(), warning: vi.fn() }
}));

vi.mock("../../lib/image-compression", () => ({
  smartCompressFiles: vi.fn(async (files: File[]) =>
    files.map((file) => ({
      file,
      originalFile: file,
      compressed: false,
      originalBytes: file.size,
      finalBytes: file.size,
      savedBytes: 0,
      outputMimeType: file.type,
      summaryText: ""
    }))
  ),
  formatCompressionFeedback: vi.fn(() => "")
}));

vi.mock("../../api/expense-claim.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/expense-claim.api")>();
  return {
    ...original,
    createExpenseClaim: (...args: unknown[]) => runtime.createExpenseClaim(...args),
    submitExpenseClaim: (...args: unknown[]) => runtime.submitExpenseClaim(...args),
    fetchExpenseClaimActionCapability: (...args: unknown[]) => runtime.fetchCapability(...args),
    fetchExpenseClaimCreateOptions: (...args: unknown[]) => runtime.fetchCreateOptions(...args),
    fetchExpenseClaimExpenseCategories: (...args: unknown[]) => runtime.fetchExpenseCategories(...args),
    fetchExpenseClaimSelectableProcurements: (...args: unknown[]) => runtime.fetchSelectableProcurements(...args),
    uploadExpenseClaimPreCreateDraftAttachmentFile: (...args: unknown[]) =>
      runtime.uploadPreCreateAttachment(...args)
  };
});

import ExpenseClaimCreatePage from "./ExpenseClaimCreatePage.vue";

async function flushAll() {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

describe("ExpenseClaimCreatePage 一屏上传发票与凭证体验", () => {
  let localStorageMap: Map<string, string>;

  beforeEach(() => {
    vi.clearAllMocks();
    runtime.query = {};
    localStorageMap = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => localStorageMap.get(key) ?? null,
      setItem: (key: string, value: string) => localStorageMap.set(key, value),
      removeItem: (key: string) => localStorageMap.delete(key),
      clear: () => localStorageMap.clear()
    });
    vi.stubGlobal("navigator", {
      locks: {
        request: async (_name: string, callback: () => Promise<unknown>) => callback()
      }
    });
    vi.stubGlobal("window", {
      scrollTo: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    });
    runtime.fetchExpenseCategories.mockResolvedValue({ categories: [{ name: "交通费", isDefault: true, usageCount: 2 }] });
    runtime.fetchSelectableBatches.mockResolvedValue({ batches: [] });
    runtime.fetchSelectableProcurements.mockResolvedValue({ items: [] });
    runtime.fetchCreateOptions.mockResolvedValue({
      availableActions: ["create_expense_claim"],
      selfApplicantUserId: "user-1",
      selfProjectIds: ["proj-1"],
      companyEntities: [{ id: "comp-1", name: "宏盛建设" }],
      projects: [{ id: "proj-1", code: "XM-01", name: "测试项目" }],
      applicantUsers: [{ id: "user-1", name: "测试员工" }],
      factWitnessUsers: [{ id: "user-1", name: "测试员工" }],
      expenseCategories: [{ name: "交通费", isDefault: true, usageCount: 2 }],
      entryDefinition: { fields: [] },
      incidentalExpenseCategories: []
    });
    runtime.fetchCapability.mockResolvedValue({
      claimId: "claim-1",
      availableActions: ["submit_expense_claim"],
      removableAttachmentIds: []
    });
    runtime.createExpenseClaim.mockResolvedValue({
      id: "claim-1",
      code: "BX-20261215-001",
      status: "draft",
      requestedAmountCents: "12000"
    });
    runtime.submitExpenseClaim.mockResolvedValue({
      id: "claim-1",
      status: "approval_pending",
      submittedAt: "2026-12-15T09:00:00Z"
    });
  });

  it("选择文件后立即上传并展示于内联画廊，支持移除，并在保存并提交审批时一步绑定附件", async () => {
    const invoiceFile = new File(["img-bytes"], "高铁发票.jpg", { type: "image/jpeg" });
    const receiptFile = new File(["pdf-bytes"], "酒店水单.pdf", { type: "application/pdf" });
    runtime.uploadPreCreateAttachment
      .mockResolvedValueOnce({
        id: "file-inv-1",
        originalName: "高铁发票.jpg",
        mimeType: "image/jpeg",
        sizeBytes: invoiceFile.size
      })
      .mockResolvedValueOnce({
        id: "file-rec-2",
        originalName: "酒店水单.pdf",
        mimeType: "application/pdf",
        sizeBytes: receiptFile.size
      });

    const scope = effectScope();
    const setupResult = scope.run(() =>
      ExpenseClaimCreatePage.setup!(
        { mode: "create" },
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      form: {
        reason: string;
        lines: Array<{ expenseCategory: string; purpose: string; amountYuan: string; receiptCount: string }>;
        attachments: Array<{ fileId: string; originalName: string; category: string }>;
      };
      galleryAttachmentItems: { value: InlineFileGalleryItem[] };
      handleAttachmentCategoryChange: (val: unknown) => void;
      handleSelectedAttachmentFiles: (files: File[]) => Promise<void>;
      removeUploadedAttachment: (fileId: string) => void;
      loadOptions: () => Promise<void>;
      save: (submitImmediately?: boolean) => Promise<void>;
    };

    await setupResult.loadOptions();
    await flushAll();

    // Upload invoice with default category ("invoice")
    await setupResult.handleSelectedAttachmentFiles([invoiceFile]);
    expect(runtime.uploadPreCreateAttachment).toHaveBeenCalledWith(invoiceFile, "高铁发票.jpg");
    expect(setupResult.form.attachments).toHaveLength(1);
    expect(setupResult.form.attachments[0]).toEqual(
      expect.objectContaining({
        fileId: "file-inv-1",
        originalName: "高铁发票.jpg",
        category: "invoice"
      })
    );
    expect(setupResult.galleryAttachmentItems.value[0]).toEqual(
      expect.objectContaining({
        id: "file-inv-1",
        fileId: "file-inv-1",
        localFile: invoiceFile,
        canRemove: true
      })
    );

    // Switch category to receipt_or_other and upload second file, then remove it
    setupResult.handleAttachmentCategoryChange("receipt_or_other");
    await setupResult.handleSelectedAttachmentFiles([receiptFile]);
    expect(setupResult.form.attachments).toHaveLength(2);
    expect(setupResult.form.attachments[1]?.category).toBe("receipt_or_other");

    setupResult.removeUploadedAttachment("file-rec-2");
    expect(setupResult.form.attachments).toHaveLength(1);

    // Fill minimum required reimbursement fields and Save & Submit
    setupResult.form.reason = "出差报销";
    setupResult.form.lines[0]!.expenseCategory = "交通费";
    setupResult.form.lines[0]!.purpose = "往返高铁";
    setupResult.form.lines[0]!.amountYuan = "120.00";
    await flushAll();

    await setupResult.save(true);
    expect(runtime.createExpenseClaim).toHaveBeenCalledWith(
      expect.objectContaining({
        claimType: "reimbursement",
        reason: "出差报销",
        attachments: [{ fileId: "file-inv-1", category: "invoice" }]
      })
    );
    expect(runtime.submitExpenseClaim).toHaveBeenCalledWith("claim-1");
    // Wave 2B: 新建提交审批成功后停留结果页，不再瞬间跳走
    expect(runtime.replace).not.toHaveBeenCalled();
    const extended = setupResult as unknown as {
      submittedResult: {
        value: {
          id: string;
          code: string;
          detailPath: string;
          attachedCount: number;
          approvalRoute: string[];
          smsTimingHint: string;
        } | null;
      };
      missingRequiredSummary: { value: { count: number; summary: string } };
      createAnotherClaim: () => Promise<void>;
    };
    expect(extended.submittedResult.value).toEqual(
      expect.objectContaining({
        id: "claim-1",
        code: "BX-20261215-001",
        detailPath: "/费用与报销/claim-1",
        payerLabel: "承担与付款主体",
        payerName: "宏盛建设",
        payeeLabel: "报销人（收款方）",
        payeeName: "测试员工",
        attachedCount: 1,
        approvalRoute: ["综合部主管", "财务主管", "董事长/总经理任一人"]
      })
    );
    expect(extended.submittedResult.value?.smsTimingHint).toContain("短信");

    // 点击“再填一单”后干净重置表单并重新计数必填缺项
    await extended.createAnotherClaim();
    await flushAll();
    expect(extended.submittedResult.value).toBeNull();
    expect(setupResult.form.reason).toBe("");
    expect(setupResult.form.attachments).toHaveLength(0);
    expect(extended.missingRequiredSummary.value.count).toBeGreaterThan(0);
    scope.stop();
  });

  it("自动提交失败兜底仍跳转详情页，不卡死在新建页", async () => {
    runtime.submitExpenseClaim.mockRejectedValueOnce(new Error("审批节点暂缺有效候选人"));

    const scope = effectScope();
    const setupResult = scope.run(() =>
      ExpenseClaimCreatePage.setup!(
        { mode: "create" },
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      form: {
        reason: string;
        lines: Array<{ expenseCategory: string; purpose: string; amountYuan: string }>;
      };
      submittedResult: { value: unknown };
      loadOptions: () => Promise<void>;
      save: (submitImmediately?: boolean) => Promise<void>;
    };

    await setupResult.loadOptions();
    await flushAll();

    setupResult.form.reason = "自动提交失败兜底验证";
    setupResult.form.lines[0]!.expenseCategory = "交通费";
    setupResult.form.lines[0]!.purpose = "市内交通";
    setupResult.form.lines[0]!.amountYuan = "60.00";
    await flushAll();

    await setupResult.save(true);
    expect(setupResult.submittedResult.value).toBeNull();
    expect(runtime.replace).toHaveBeenCalledWith("/费用与报销/claim-1");
    scope.stop();
  });

  it("从暂存草稿恢复已上传附件并在保存草稿时透传 attachments，且空附件不阻断提交", async () => {
    localStorageMap.set(
      "jg:business-form:v1:user-1:expense-create",
      JSON.stringify({
        owner: "user-1",
        revision: "rev-2",
        savedAt: Date.now(),
        value: {
          form: {
            claimType: "reimbursement",
            companyEntityId: "comp-1",
            paymentSubjectChoice: "company:comp-1",
            projectId: "",
            reason: "恢复的差旅报销",
            lines: [
              {
                expenseCategory: "交通费",
                occurredOn: "2026-12-15",
                purpose: "打车费",
                quantity: "",
                receiptCount: "1",
                amountYuan: "80.00",
                evidenceType: "invoice",
                noEvidenceReason: "",
                remark: ""
              }
            ],
            attachments: [
              {
                fileId: "restored-file-1",
                originalName: "打车电子发票.pdf",
                mimeType: "application/pdf",
                sizeBytes: 20480,
                category: "invoice"
              },
              {
                fileId: "restored-file-1",
                originalName: "重复项应去重.pdf",
                mimeType: "application/pdf",
                sizeBytes: 20480,
                category: "other"
              }
            ]
          },
          submissionUncertain: false
        }
      })
    );

    const scope = effectScope();
    const setupResult = scope.run(() =>
      ExpenseClaimCreatePage.setup!(
        { mode: "create" },
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      form: {
        attachments: Array<{ fileId: string; originalName: string; category: string }>;
      };
      galleryAttachmentItems: { value: InlineFileGalleryItem[] };
      loadOptions: () => Promise<void>;
      save: (submitImmediately?: boolean) => Promise<void>;
    };

    await setupResult.loadOptions();
    await flushAll();

    expect(setupResult.form.attachments).toEqual([
      {
        fileId: "restored-file-1",
        originalName: "打车电子发票.pdf",
        mimeType: "application/pdf",
        sizeBytes: 20480,
        category: "invoice"
      }
    ]);
    // Restored attachment renders in gallery via fileId for immediate remote preview
    expect(setupResult.galleryAttachmentItems.value).toHaveLength(1);
    expect(setupResult.galleryAttachmentItems.value[0]?.fileId).toBe("restored-file-1");

    await setupResult.save(false);
    expect(runtime.createExpenseClaim).toHaveBeenCalledWith(
      expect.objectContaining({
        attachments: [{ fileId: "restored-file-1", category: "invoice" }]
      })
    );
    expect(runtime.submitExpenseClaim).not.toHaveBeenCalled();
    scope.stop();
  });

  it("存在失败附件时拦截保存提交，清除失败记录后允许空附件提交", async () => {
    const badFile = new File(["bad"], "损坏.jpg", { type: "image/jpeg" });
    runtime.uploadPreCreateAttachment.mockRejectedValueOnce(new Error("网络异常"));

    const scope = effectScope();
    const setupResult = scope.run(() =>
      ExpenseClaimCreatePage.setup!(
        { mode: "create" },
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      form: {
        reason: string;
        lines: Array<{ expenseCategory: string; purpose: string; amountYuan: string }>;
      };
      error: { value: string };
      failedAttachmentFiles: { value: File[] };
      handleSelectedAttachmentFiles: (files: File[]) => Promise<void>;
      clearFailedAttachments: () => void;
      loadOptions: () => Promise<void>;
      save: (submitImmediately?: boolean) => Promise<void>;
    };

    await setupResult.loadOptions();
    await flushAll();

    setupResult.form.reason = "办公用品";
    setupResult.form.lines[0]!.expenseCategory = "交通费";
    setupResult.form.lines[0]!.purpose = "市内交通";
    setupResult.form.lines[0]!.amountYuan = "50.00";
    await flushAll();

    await setupResult.handleSelectedAttachmentFiles([badFile]);
    expect(setupResult.failedAttachmentFiles.value).toHaveLength(1);

    await setupResult.save(true);
    expect(runtime.createExpenseClaim).not.toHaveBeenCalled();
    expect(setupResult.error.value).toContain("尚未上传成功");

    setupResult.clearFailedAttachments();
    await setupResult.save(true);
    expect(runtime.createExpenseClaim).toHaveBeenCalledWith(
      expect.objectContaining({
        reason: "办公用品",
        attachments: undefined
      })
    );
    scope.stop();
  });

  it("结构约束：更新副标题、使用 JgInlineFileGallery 与拍照/多选 accept 约束，并经能力门控上传", () => {
    const source = readFileSync(new URL("./ExpenseClaimCreatePage.vue", import.meta.url), "utf8");
    expect(source).not.toContain("再去上传发票/凭证");
    expect(source).toContain("一屏完成填写并上传发票/凭证");
    expect(source).toContain("<JgInlineFileGallery");
    expect(source).toContain('image/*,.pdf,.doc,.docx,.xls,.xlsx');
    expect(source).toContain("async function uploadExpenseClaimPreCreateAttachmentWithCapability(");
    expect(source).toContain("uploadExpenseClaimPreCreateDraftAttachmentFile");
    expect(source).toContain(':payer-label="submittedResult.payerLabel"');
    expect(source).toContain(':payer-name="submittedResult.payerName"');
    expect(source).toContain(':payee-label="submittedResult.payeeLabel"');
    expect(source).toContain(':payee-name="submittedResult.payeeName"');
  });

  it("提交结果页按业务类型准确解析付款方（公共现金/待财务明确付款主体/公司）与收款方", async () => {
    const scope = effectScope();
    const setupResult = scope.run(() =>
      ExpenseClaimCreatePage.setup!(
        { mode: "create" },
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      form: {
        claimType: "reimbursement" | "loan" | "incidental_expense";
        loanFundingChannel: "company" | "public_cash";
        paymentSubjectChoice: string;
        incidentalExpenseCategory: string;
        projectId: string;
        reason: string;
        requestedAmountYuan: string;
        payeeName: string;
      };
      submittedResult: {
        value: {
          payerLabel: string;
          payerName: string;
          payeeLabel: string;
          payeeName: string;
        } | null;
      };
      loadOptions: () => Promise<void>;
      save: (submitImmediately?: boolean) => Promise<void>;
      createAnotherClaim: () => Promise<void>;
    };

    await setupResult.loadOptions();
    await flushAll();

    // 1. 借款（公共现金）
    setupResult.form.claimType = "loan";
    setupResult.form.loanFundingChannel = "public_cash";
    setupResult.form.reason = "现场备用金借款";
    setupResult.form.requestedAmountYuan = "2000.00";
    await flushAll();
    await setupResult.save(true);
    expect(setupResult.submittedResult.value).toEqual(
      expect.objectContaining({
        payerLabel: "放款主体",
        payerName: "公共现金",
        payeeLabel: "借款人（收款方）",
        payeeName: "测试员工"
      })
    );

    // 2. 无合同直接付款（项目待付款时确定）
    await setupResult.createAnotherClaim();
    await flushAll();
    setupResult.form.claimType = "incidental_expense";
    setupResult.form.incidentalExpenseCategory = "temporary_service";
    setupResult.form.projectId = "proj-1";
    setupResult.form.paymentSubjectChoice = "pending";
    setupResult.form.payeeName = "昆明吊装服务队";
    setupResult.form.reason = "临时吊车台班费";
    setupResult.form.requestedAmountYuan = "1500.00";
    await flushAll();
    await setupResult.save(true);
    expect(setupResult.submittedResult.value).toEqual(
      expect.objectContaining({
        payerLabel: "付款单位",
        payerName: "待财务明确付款主体",
        payeeLabel: "收款对象",
        payeeName: "昆明吊装服务队"
      })
    );

    scope.stop();
  });

  it("手机端提供独立拍照上传入口（经统一 JgFileUploader 复用同一上传链路）、3 列缩略图宫格、日期防弹键盘、添加行自动聚焦与已暂存可见提示", async () => {
    const source = readFileSync(new URL("./ExpenseClaimCreatePage.vue", import.meta.url), "utf8");
    const baseUploader = readFileSync(
      new URL("../../components/JgFileUploader.vue", import.meta.url),
      "utf8"
    );
    expect(source).toContain(':allow-input="!isCompact"');
    expect(source).not.toMatch(/\n\s+allow-input\s*\n/);
    expect(source).toContain("<JgFileUploader");
    expect(source).toContain('camera-button-test-id="expense-claim-camera-upload-btn"');
    expect(source).toContain('camera-input-test-id="expense-claim-camera-input"');
    expect(source).toContain(':confirm-remove="false"');
    expect(baseUploader).toContain('accept="image/*"');
    expect(baseUploader).toContain('capture="environment"');
    expect(baseUploader).toContain("拍照上传");
    expect(source).toContain("grid-template-columns: repeat(3, minmax(0, 1fr))");
    expect(source).toContain('data-testid="expense-claim-mobile-draft-hint"');

    const scope = effectScope();
    const setupResult = scope.run(() =>
      ExpenseClaimCreatePage.setup!(
        { mode: "create" },
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      form: {
        lines: Array<{ expenseCategory: string }>;
        attachments: Array<{ fileId: string; originalName: string }>;
      };
      lineEditorRef: { value: { scrollToAndFocusLine?: (idx: number) => void } | null };
      mobileDraftStatusText: { value: string };
      loadOptions: () => Promise<void>;
      handleSelectedAttachmentFiles: (files: File[]) => Promise<void>;
      addLineWithCategory: (name: string) => void;
      writeRecoveryNow: () => boolean;
    };

    await setupResult.loadOptions();
    await flushAll();

    // 1. 拍照上传经统一 JgFileUploader 复用同一上传管线
    const photoFile = new File(["jpg-bytes"], "site-invoice.jpg", { type: "image/jpeg" });
    runtime.uploadPreCreateAttachment.mockResolvedValueOnce({
      id: "cam-file-1",
      originalName: "site-invoice.jpg",
      mimeType: "image/jpeg",
      sizeBytes: photoFile.size
    });
    await setupResult.handleSelectedAttachmentFiles([photoFile]);
    expect(runtime.uploadPreCreateAttachment).toHaveBeenCalledWith(photoFile, "site-invoice.jpg");
    expect(setupResult.form.attachments.some((a) => a.fileId === "cam-file-1")).toBe(true);

    // 2. 点击常用类别添加新行触发 scrollToAndFocusLine
    const scrollToAndFocusLine = vi.fn();
    setupResult.lineEditorRef.value = { scrollToAndFocusLine };
    setupResult.addLineWithCategory("差旅费");
    expect(scrollToAndFocusLine).toHaveBeenCalledWith(0);
    setupResult.addLineWithCategory("餐费");
    expect(scrollToAndFocusLine).toHaveBeenCalledWith(1);

    // 3. 手机端已暂存轻提示展示时间与说明
    expect(setupResult.writeRecoveryNow()).toBe(true);
    expect(setupResult.mobileDraftStatusText.value).toContain("已暂存本机");

    scope.stop();
  });
});
