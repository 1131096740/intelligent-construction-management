import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { createSSRApp, defineComponent, effectScope, h, nextTick, type Component, type Slots } from "vue";
import { renderToString } from "vue/server-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ExpenseClaimCreateOptions,
  ExpenseClaimDetailReadModel,
  SelectableAdvanceProcurement
} from "../../api/expense-claim.api";
import { webAdminRoutes } from "../../routes/route-records";

const runtime = vi.hoisted(() => ({
  query: {} as Record<string, string>,
  params: { claimId: "claim-edit-1" } as Record<string, string>,
  push: vi.fn(),
  replace: vi.fn(),
  back: vi.fn(),
  messageSuccess: vi.fn(),
  messageWarning: vi.fn(),
  messageError: vi.fn(),
  fetchCreateOptions: vi.fn(),
  fetchDetail: vi.fn(),
  fetchCapability: vi.fn(),
  fetchSelectableProcurements: vi.fn(),
  fetchExpenseCategories: vi.fn(),
  fetchSelectableBatches: vi.fn(),
  editReturnedDraft: vi.fn(),
  submitExpenseClaim: vi.fn(),
  withdrawExpenseClaim: vi.fn(),
  uploadDraftAttachmentFile: vi.fn(),
  attachAttachment: vi.fn(),
  removeAttachment: vi.fn(),
  authUser: {
    id: "user-1",
    name: "综合员甲",
    globalRoleKeys: ["comprehensive_staff"],
    roleKeys: ["comprehensive_staff"]
  }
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
    useRoute: () => ({ query: runtime.query, params: runtime.params }),
    useRouter: () => ({
      push: runtime.push,
      replace: runtime.replace,
      back: runtime.back,
      resolve: (path: string) => ({ path }),
      options: { history: { state: {} } }
    }),
    onBeforeRouteLeave: vi.fn()
  };
});

vi.mock("../../auth/auth.store", () => ({
  useAuthStore: () => ({
    user: runtime.authUser
  })
}));

vi.mock("tdesign-vue-next", () => ({
  MessagePlugin: {
    success: (...args: unknown[]) => runtime.messageSuccess(...args),
    warning: (...args: unknown[]) => runtime.messageWarning(...args),
    error: (...args: unknown[]) => runtime.messageError(...args)
  }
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
    fetchExpenseClaimCreateOptions: (...args: unknown[]) => runtime.fetchCreateOptions(...args),
    fetchExpenseClaimDetail: (...args: unknown[]) => runtime.fetchDetail(...args),
    fetchExpenseClaimActionCapability: (...args: unknown[]) => runtime.fetchCapability(...args),
    fetchExpenseClaimSelectableProcurements: (...args: unknown[]) =>
      runtime.fetchSelectableProcurements(...args),
    fetchExpenseClaimExpenseCategories: (...args: unknown[]) =>
      runtime.fetchExpenseCategories(...args),
    fetchExpenseClaimSelectablePurchaseBatches: (...args: unknown[]) =>
      runtime.fetchSelectableBatches(...args),
    editReturnedExpenseClaimDraft: (...args: unknown[]) => runtime.editReturnedDraft(...args),
    submitExpenseClaim: (...args: unknown[]) => runtime.submitExpenseClaim(...args),
    withdrawExpenseClaim: (...args: unknown[]) => runtime.withdrawExpenseClaim(...args),
    uploadExpenseClaimDraftAttachmentFile: (...args: unknown[]) =>
      runtime.uploadDraftAttachmentFile(...args),
    attachExpenseClaimAttachment: (...args: unknown[]) => runtime.attachAttachment(...args),
    removeExpenseClaimAttachment: (...args: unknown[]) => runtime.removeAttachment(...args)
  };
});

import ExpenseClaimCreatePage from "./ExpenseClaimCreatePage.vue";
import ExpenseClaimDetailPage from "./ExpenseClaimDetailPage.vue";

async function flushAll() {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

function makeCreateOptions(overrides: Partial<ExpenseClaimCreateOptions> = {}): ExpenseClaimCreateOptions {
  return {
    entryDefinition: {
      key: "expense_claim.create",
      entityType: "expense_claim",
      name: "费用申请",
      version: 1,
      fields: [
        {
          key: "incidentalExpenseCategory",
          label: "费用分类",
          scope: "header",
          type: "select",
          options: [
            { label: "非材料临时服务", value: "temporary_service" },
            { label: "临时机械台班", value: "temporary_machinery_shift" }
          ]
        }
      ]
    } as never,
    reimbursementEntryDefinition: {
      key: "expense_claim.reimbursement",
      entityType: "expense_claim",
      name: "费用报销",
      version: 1,
      fields: []
    } as never,
    companyEntities: [
      { id: "comp-1", name: "宏盛建设" },
      { id: "comp-2", name: "贵州建工" }
    ],
    projects: [
      { id: "proj-1", code: "XM-01", name: "贵阳中心项目" },
      { id: "proj-2", code: "XM-02", name: "遵义桥梁项目" }
    ],
    selfProjectIds: ["proj-1", "proj-2"],
    bearingCompanyOptions: [
      { projectId: "proj-1", companyEntityId: "comp-1", companyNameSnapshot: "宏盛建设" },
      { projectId: "proj-2", companyEntityId: "comp-2", companyNameSnapshot: "贵州建工" }
    ],
    selfApplicantUserId: "user-1",
    canProxy: true,
    canProxyProcurementReimbursement: true,
    applicantUsers: [
      { id: "user-1", name: "综合员甲" },
      { id: "user-2", name: "张三" }
    ],
    factWitnessUsers: [
      { id: "user-1", name: "综合员甲" },
      { id: "user-3", name: "王证明" }
    ],
    expenseCategories: [{ name: "交通费", isDefault: true, usageCount: 3 }],
    availableActions: ["create_expense_claim"],
    incidentalExpenseCategories: [
      { key: "temporary_service", label: "非材料临时服务" },
      { key: "temporary_machinery_shift", label: "临时机械台班" }
    ],
    ...overrides
  };
}

function makeSelectableProcurement(
  overrides: Partial<SelectableAdvanceProcurement> = {}
): SelectableAdvanceProcurement {
  return {
    kind: "general",
    id: "gp-1",
    code: "ZHCG-20261223-001",
    scope: "project",
    projectId: "proj-1",
    projectName: "贵阳中心项目",
    category: "office_supplies",
    categoryLabel: "办公用品",
    reason: "办公耗材采购",
    estimatedAmount: "200.00",
    applicantName: "张三",
    updatedAt: "2026-12-23T01:00:00.000Z",
    ...overrides
  };
}

function makeDetail(overrides: Partial<ExpenseClaimDetailReadModel> = {}): ExpenseClaimDetailReadModel {
  return {
    id: "claim-edit-1",
    code: "BX-20261223-001",
    claimType: "reimbursement",
    incidentalExpenseCategory: null,
    status: "draft",
    projectId: "proj-1",
    project: { id: "proj-1", code: "XM-01", name: "贵阳中心项目" },
    companyEntityNameSnapshot: "宏盛建设",
    paymentSubject: "company",
    paymentSubjectCompanyEntityId: "comp-1",
    paymentSubjectNameSnapshot: "宏盛建设",
    costBearingCompanySpecified: false,
    costBearingCompanyEntityId: null,
    costBearingCompanyName: null,
    applicantUserId: "user-2",
    applicantNameSnapshot: "张三",
    applicantPhoneSnapshot: null,
    handledByNameSnapshot: "综合员甲",
    proxyReason: "由综合部代办",
    factWitnessUserId: null,
    factWitnessNameSnapshot: null,
    allowGeneralLoanOffset: true,
    closeProcurementOnApprove: true,
    reason: "项目出差及垫付办公用品",
    requestedAmountCents: "35000",
    requestedAmountYuan: "350.00",
    loanOffsetAmountCents: "0",
    companyPayableAmountCents: "35000",
    fundedAmountCents: "0",
    updatedAt: "2026-12-23T08:00:00.000Z",
    canEditReturnedDraft: true,
    canWithdrawApproval: false,
    linkedProcurementKind: "general",
    linkedProcurementCount: 1,
    linkedProcurements: [
      {
        linkId: "link-1",
        procurementId: "gp-1",
        procurementKind: "general",
        sortOrder: 1,
        code: "ZHCG-20261223-001",
        scope: "project",
        projectId: "proj-1",
        companyEntityId: null,
        companyName: null,
        category: "office_supplies",
        categoryLabel: "办公用品",
        reason: "办公耗材采购",
        estimatedAmount: "200.00",
        applicantUserId: "user-2",
        applicantName: "张三",
        handlerUserId: null,
        handlerName: null,
        status: "approved_pending_procurement",
        requestProtocolVersion: 2,
        attachments: []
      }
    ],
    entrySnapshots: [],
    paymentMethod: "wechat",
    payeeNameSnapshot: "张三",
    payeeAccountNameSnapshot: "张三",
    payeeBankNameSnapshot: "中国工商银行",
    payeeBankAccountSnapshot: "622200001234",
    paymentSubjectAdjustmentReason: null,
    paymentSubjectAdjustedAt: null,
    paymentSubjectAdjustedByUserId: null,
    paymentSubjectAdjustedByRoleKey: null,
    loanFundingChannel: null,
    loanExpectedClearanceAt: null,
    submittedAt: null,
    approvedAt: null,
    lines: [
      {
        id: "line-1",
        sortOrder: 1,
        expenseCategory: "交通费",
        occurredOn: "2026-12-23",
        purpose: "往返动车票",
        quantity: "1",
        receiptCount: 2,
        amountCents: "35000",
        amountYuan: "350.00",
        evidenceType: "invoice",
        noEvidenceReason: null,
        remark: "含税"
      }
    ],
    sourcePurchase: null,
    attachments: [
      {
        id: "att-1",
        fileId: "file-1",
        fileName: "高铁发票.pdf",
        mimeType: "application/pdf",
        sizeBytes: 10240,
        fileStatus: "active",
        category: "invoice",
        expenseCategory: "交通费",
        stage: "draft",
        attachedByUserId: "user-1",
        attachedByName: "综合员甲",
        frozenAt: null,
        removedAt: null,
        createdAt: "2026-12-23T08:00:00.000Z"
      }
    ],
    attachmentPermissions: { canAppendEvidence: false },
    paymentSubjectPermissions: { canAdjust: false },
    paymentSubjectCompanyEntities: [{ id: "comp-1", name: "宏盛建设" }],
    fundsPermissions: {
      canRecordPayment: false,
      canRecordReimbursementPayment: false,
      canGenerateFinalPaymentPdf: false,
      canGenerateLoanFinalDisbursementPdf: false,
      canRecordLoanDisbursement: false,
      canRecordLoanRepayment: false,
      canConfirmLoanRepayment: false,
      canReverseLoanRepayment: false
    },
    paymentExecutions: [],
    loanAccount: null,
    loanDisbursements: [],
    loanRepayments: [],
    finalPaymentPdf: null,
    approval: null,
    ...overrides
  };
}

describe("Wave 1：费用草稿合页全字段编辑、切类型/切项目二次确认与撤回审批弹窗", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setActiveStoreRegistry(createStoreRegistry());
    runtime.query = {};
    runtime.params = { claimId: "claim-edit-1" };
    runtime.authUser = {
      id: "user-1",
      name: "综合员甲",
      globalRoleKeys: ["comprehensive_staff"],
      roleKeys: ["comprehensive_staff"]
    };
    const storage = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
      clear: () => storage.clear()
    });
    vi.stubGlobal("window", {
      scrollTo: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    });
    runtime.fetchCreateOptions.mockResolvedValue(makeCreateOptions());
    runtime.fetchExpenseCategories.mockResolvedValue({
      categories: [{ name: "交通费", isDefault: true, usageCount: 3 }]
    });
    runtime.fetchSelectableBatches.mockResolvedValue({ batches: [] });
    runtime.fetchSelectableProcurements.mockResolvedValue({
      items: [
        makeSelectableProcurement({ id: "gp-1", kind: "general" }),
        makeSelectableProcurement({
          id: "sp-1",
          kind: "spot_material",
          code: "LXCG-20261223-001",
          reason: "零星五金"
        })
      ]
    });
  });

  it("路由 /费用与报销/:claimId/修改草稿 绑定至统一 ExpenseClaimCreatePage(mode=edit-draft)", () => {
    const adminLayout = webAdminRoutes.find((r) => r.path === "/");
    const editRoute = adminLayout?.children?.find((r) => r.path === "费用与报销/:claimId/修改草稿");
    expect(editRoute).toBeDefined();
    expect(editRoute?.props).toEqual({ mode: "edit-draft" });
  });

  it("草稿编辑模式完整回显全部新建字段，支持切换综合采购↔零星材料并提交全字段更新与提交审批", async () => {
    const detailData = makeDetail();
    runtime.fetchDetail.mockResolvedValue(detailData);
    runtime.fetchCapability.mockResolvedValue({
      claimId: "claim-edit-1",
      availableActions: ["edit_returned_expense_claim", "submit_expense_claim"],
      removableAttachmentIds: ["att-1"]
    });
    runtime.editReturnedDraft.mockResolvedValue({
      id: "claim-edit-1",
      code: "BX-20261223-001",
      claimType: "reimbursement",
      status: "draft",
      updatedAt: "2026-12-23T08:05:00.000Z",
      requestedAmountCents: "35000"
    });
    runtime.submitExpenseClaim.mockResolvedValue({
      id: "claim-edit-1",
      status: "approval_pending",
      submittedAt: "2026-12-23T08:05:01.000Z"
    });

    const scope = effectScope();
    const vm = scope.run(() =>
      ExpenseClaimCreatePage.setup!(
        { mode: "edit-draft" },
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      isEditMode: { value: boolean };
      editDetail: { value: ExpenseClaimDetailReadModel | null };
      form: {
        claimType: string;
        projectId: string;
        paymentSubjectChoice: string;
        applicantMode: string;
        applicantUserId: string;
        reason: string;
        paymentMethod: string;
        linkedProcurementKeys: string[];
        allowGeneralLoanOffset: boolean;
        closeProcurementOnApprove: boolean;
        lines: Array<{ expenseCategory: string; amountYuan: string }>;
      };
      loadOptions: () => Promise<void>;
      save: (submitImmediately?: boolean) => Promise<void>;
    };

    await vm.loadOptions();
    await flushAll();

    expect(vm.isEditMode.value).toBe(true);
    expect(vm.editDetail.value?.code).toBe("BX-20261223-001");
    expect(vm.form.claimType).toBe("reimbursement");
    expect(vm.form.projectId).toBe("proj-1");
    expect(vm.form.paymentSubjectChoice).toBe("company:comp-1");
    expect(vm.form.applicantMode).toBe("system_user");
    expect(vm.form.applicantUserId).toBe("user-2");
    expect(vm.form.reason).toBe("项目出差及垫付办公用品");
    expect(vm.form.paymentMethod).toBe("wechat");
    expect(vm.form.linkedProcurementKeys).toEqual(["general:gp-1"]);
    expect(vm.form.allowGeneralLoanOffset).toBe(true);
    expect(vm.form.closeProcurementOnApprove).toBe(true);
    expect(vm.form.lines[0]?.amountYuan).toBe("350.00");

    // 自由切换关联采购单类型：从综合采购 gp-1 切为零星材料 sp-1
    vm.form.linkedProcurementKeys = ["spot_material:sp-1"];
    await flushAll();

    await vm.save(true);
    expect(runtime.editReturnedDraft).toHaveBeenCalledWith(
      "claim-edit-1",
      expect.objectContaining({
        expectedUpdatedAt: "2026-12-23T08:00:00.000Z",
        claimType: "reimbursement",
        projectId: "proj-1",
        applicantUserId: "user-2",
        allowGeneralLoanOffset: true,
        closeProcurementOnApprove: true,
        spotProcurementIds: ["sp-1"],
        paymentMethod: "wechat"
      })
    );
    expect(runtime.submitExpenseClaim).toHaveBeenCalledWith("claim-edit-1");
    expect(runtime.replace).toHaveBeenCalledWith("/费用与报销/claim-edit-1");
    scope.stop();
  });

  it("草稿编辑态支持直接上传和移除附件，并同步刷新 updatedAt 避免版本冲突", async () => {
    const initialDetail = makeDetail();
    const afterUploadDetail = makeDetail({
      updatedAt: "2026-12-23T08:10:00.000Z",
      attachments: [
        ...initialDetail.attachments,
        {
          id: "att-2",
          fileId: "file-2",
          fileName: "住宿发票.jpg",
          mimeType: "image/jpeg",
          sizeBytes: 2048,
          fileStatus: "active",
          category: "invoice",
          expenseCategory: null,
          stage: "draft",
          attachedByUserId: "user-1",
          attachedByName: "综合员甲",
          frozenAt: null,
          removedAt: null,
          createdAt: "2026-12-23T08:10:00.000Z"
        }
      ]
    });
    const afterRemoveDetail = makeDetail({
      updatedAt: "2026-12-23T08:12:00.000Z",
      attachments: [afterUploadDetail.attachments[1]!]
    });
    runtime.fetchDetail
      .mockResolvedValueOnce(initialDetail)
      .mockResolvedValueOnce(afterUploadDetail)
      .mockResolvedValueOnce(afterRemoveDetail);
    runtime.fetchCapability.mockResolvedValue({
      claimId: "claim-edit-1",
      availableActions: [
        "attach_expense_claim_attachment",
        "remove_expense_claim_attachment",
        "edit_returned_expense_claim"
      ],
      removableAttachmentIds: ["att-1", "att-2"]
    });
    runtime.uploadDraftAttachmentFile.mockResolvedValue({ id: "file-2" });
    runtime.attachAttachment.mockResolvedValue({ id: "att-2" });
    runtime.removeAttachment.mockResolvedValue({ id: "att-1" });
    runtime.editReturnedDraft.mockResolvedValue({
      id: "claim-edit-1",
      code: "BX-20261223-001",
      status: "draft",
      updatedAt: "2026-12-23T08:13:00.000Z",
      requestedAmountCents: "35000"
    });

    const scope = effectScope();
    const vm = scope.run(() =>
      ExpenseClaimCreatePage.setup!(
        { mode: "edit-draft" },
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      editDetail: { value: ExpenseClaimDetailReadModel | null };
      displayedAttachmentCount: { value: number };
      handleAttachmentUploadChange: (files: Array<{ raw?: File }>) => Promise<void>;
      removeEditDraftAttachment: (attachmentId: string) => Promise<void>;
      loadOptions: () => Promise<void>;
      save: (submitImmediately?: boolean) => Promise<void>;
    };

    await vm.loadOptions();
    await flushAll();
    expect(vm.displayedAttachmentCount.value).toBe(1);

    const file = new File(["jpg"], "住宿发票.jpg", { type: "image/jpeg" });
    await vm.handleAttachmentUploadChange([{ raw: file }]);
    expect(runtime.uploadDraftAttachmentFile).toHaveBeenCalledWith("claim-edit-1", file, "住宿发票.jpg");
    expect(runtime.attachAttachment).toHaveBeenCalledWith("claim-edit-1", {
      fileId: "file-2",
      category: "invoice"
    });
    expect(vm.displayedAttachmentCount.value).toBe(2);
    expect(vm.editDetail.value?.updatedAt).toBe("2026-12-23T08:10:00.000Z");

    await vm.removeEditDraftAttachment("att-1");
    expect(runtime.removeAttachment).toHaveBeenCalledWith("claim-edit-1", "att-1");
    expect(vm.displayedAttachmentCount.value).toBe(1);
    expect(vm.editDetail.value?.updatedAt).toBe("2026-12-23T08:12:00.000Z");

    await vm.save(false);
    expect(runtime.editReturnedDraft).toHaveBeenCalledWith(
      "claim-edit-1",
      expect.objectContaining({
        expectedUpdatedAt: "2026-12-23T08:12:00.000Z"
      })
    );
    scope.stop();
  });

  it("切换业务类型与切换所属项目在存在冲突数据时弹出二次确认：取消回滚，确认清空冲突并保留通用事由与收款信息，切类型保存刷新新单号", async () => {
    const detailData = makeDetail();
    runtime.fetchDetail.mockResolvedValue(detailData);
    runtime.fetchCapability.mockResolvedValue({
      claimId: "claim-edit-1",
      availableActions: ["edit_returned_expense_claim"],
      removableAttachmentIds: []
    });
    runtime.editReturnedDraft.mockResolvedValue({
      id: "claim-edit-1",
      code: "JK-20261223-009",
      claimType: "loan",
      status: "draft",
      updatedAt: "2026-12-23T08:20:00.000Z",
      requestedAmountCents: "50000"
    });

    const scope = effectScope();
    const vm = scope.run(() =>
      ExpenseClaimCreatePage.setup!(
        { mode: "edit-draft" },
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      editDetail: { value: ExpenseClaimDetailReadModel | null };
      form: {
        claimType: string;
        projectId: string;
        paymentSubjectChoice: string;
        linkedProcurementKeys: string[];
        allowGeneralLoanOffset: boolean;
        closeProcurementOnApprove: boolean;
        reason: string;
        payeeName: string;
        requestedAmountYuan: string;
        applicantMode: string;
        applicantName: string;
        applicantPhone: string;
      };
      clearProcurementConfirmVisible: { value: boolean };
      scopeChangeDialogBody: { value: string };
      handleClaimTypeSelect: (val: unknown) => void;
      handleProjectSelect: (val: unknown) => void;
      confirmClearProcurementSelection: () => void;
      cancelClearProcurementSelection: () => void;
      loadOptions: () => Promise<void>;
      save: (submitImmediately?: boolean) => Promise<void>;
    };

    await vm.loadOptions();
    await flushAll();

    // 1. 切换所属项目为公司日常（""）：因已关联原项目采购单，弹出确认
    vm.handleProjectSelect("");
    expect(vm.clearProcurementConfirmVisible.value).toBe(true);
    expect(vm.scopeChangeDialogBody.value).toBe(
      "切换项目将自动清空原项目下已关联的采购单并重新核对付款主体与权限，确认切换？"
    );
    expect(vm.form.projectId).toBe("proj-1");

    // 取消回滚
    vm.cancelClearProcurementSelection();
    expect(vm.clearProcurementConfirmVisible.value).toBe(false);
    expect(vm.form.projectId).toBe("proj-1");
    expect(vm.form.linkedProcurementKeys).toEqual(["general:gp-1"]);

    // 确认切换项目 -> 清空采购单并保留通用事由
    vm.form.paymentSubjectChoice = "pending";
    vm.handleProjectSelect("");
    vm.confirmClearProcurementSelection();
    await flushAll();
    expect(vm.form.projectId).toBe("");
    expect(vm.form.linkedProcurementKeys).toEqual([]);
    expect(vm.form.allowGeneralLoanOffset).toBe(false);
    expect(vm.form.paymentSubjectChoice).toBe("company:comp-1");
    expect(vm.form.reason).toBe("项目出差及垫付办公用品");

    // 2. 切换业务类型 reimbursement -> loan：因已有明细，弹出确认
    vm.handleClaimTypeSelect("loan");
    expect(vm.clearProcurementConfirmVisible.value).toBe(true);
    expect(vm.scopeChangeDialogBody.value).toBe(
      "切换业务类型将自动重新分配新前缀单号，并清空原类型专属的明细与关联采购单，通用事由和附件将尽量保留，确认切换？"
    );
    expect(vm.form.claimType).toBe("reimbursement");

    // 取消回滚
    vm.cancelClearProcurementSelection();
    expect(vm.form.claimType).toBe("reimbursement");

    // 确认切换为借款，并切换为非系统内外部借款人保存
    vm.handleClaimTypeSelect("loan");
    vm.confirmClearProcurementSelection();
    await flushAll();
    expect(vm.form.claimType).toBe("loan");
    expect(vm.form.reason).toBe("项目出差及垫付办公用品");
    expect(vm.form.payeeName).toBe("张三");

    vm.form.requestedAmountYuan = "500.00";
    vm.form.applicantMode = "no_account";
    vm.form.applicantName = "外部师傅";
    vm.form.applicantPhone = "13800009999";

    await vm.save(false);
    expect(runtime.editReturnedDraft).toHaveBeenCalledWith(
      "claim-edit-1",
      expect.objectContaining({
        claimType: "loan",
        projectId: null,
        applicantUserId: null,
        applicantName: "外部师傅",
        applicantPhone: "13800009999",
        loanFundingChannel: "company",
        requestedAmountCents: "50000"
      })
    );
    expect(vm.editDetail.value?.code).toBe("JK-20261223-009");
    expect(runtime.messageSuccess).toHaveBeenCalledWith(
      expect.objectContaining({ content: expect.stringContaining("JK-20261223-009") })
    );
    scope.stop();
  });

  it("ExpenseClaimDetailPage 为串联审批单和代办实际报销人渲染撤回按钮与统一确认弹窗（原因选填、无密码），撤回后刷新并区分提示", async () => {
    const serialPendingDetail = makeDetail({
      id: "claim-edit-1",
      status: "approval_pending",
      canWithdrawApproval: true,
      canEditReturnedDraft: false,
      approvalInstanceId: "inst-serial-1",
      approval: {
        currentNodeName: "项目经理审批",
        canReview: false,
        requiresSelfReviewConfirmation: false,
        approvalInstanceId: "inst-serial-1"
      }
    });
    const withdrawnAsHandlerDetail = makeDetail({
      id: "claim-edit-1",
      status: "draft",
      canWithdrawApproval: false,
      canEditReturnedDraft: true,
      approvalInstanceId: null,
      approval: null
    });
    const withdrawnAsProxyApplicantDetail = makeDetail({
      id: "claim-edit-1",
      status: "draft",
      canWithdrawApproval: false,
      canEditReturnedDraft: false,
      approvalInstanceId: null,
      approval: null
    });

    runtime.fetchCapability.mockResolvedValue({
      claimId: "claim-edit-1",
      availableActions: ["withdraw_expense_claim"],
      removableAttachmentIds: []
    });
    runtime.withdrawExpenseClaim.mockResolvedValue({ id: "claim-edit-1", status: "draft" });

    const pageComponent = ExpenseClaimDetailPage as Component & {
      setup?: NonNullable<typeof ExpenseClaimDetailPage.setup>;
      ssrRender?: unknown;
    };

    // 1. SSR 检查弹窗文案、撤回按钮渲染及无密码框
    const DetailRender = defineComponent({
      setup() {
        const res = pageComponent.setup!(
          {} as never,
          { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
        ) as Record<string, { value: unknown }>;
        res.loading.value = false;
        res.detail.value = serialPendingDetail;
        res.withdrawDialogVisible.value = true;
        return res;
      }
    });
    Object.assign(DetailRender, { ssrRender: pageComponent.ssrRender });
    const app = createSSRApp(DetailRender);
    app.use(createStoreRegistry());
    for (const name of [
      "RouterLink", "TButton", "TCard", "TAlert", "TDialog", "TTextarea", "TInput", "TSelect",
      "TUpload", "TPopconfirm", "TTag", "TRadio", "TRadioGroup", "TLoading", "TForm", "TFormItem",
      "TCheckbox", "TLink", "TTabs", "TTabPanel"
    ]) {
      app.component(name, {
        props: ["message", "header", "title", "label", "visible", "type"],
        setup(props: Record<string, unknown>, { slots }: { slots: Slots }) {
          return () => {
            if (name === "TDialog" && !props.visible) return null;
            return h("div", { "data-stub": name, "data-type": props.type }, [
              props.header ? String(props.header) : null,
              props.message ? String(props.message) : null,
              props.title ? String(props.title) : null,
              props.label ? String(props.label) : null,
              slots.title?.(),
              slots.default?.(),
              slots.footer?.(),
              slots.actions?.()
            ]);
          };
        }
      });
    }
    const html = await renderToString(app);
    expect(html).toContain("撤回审批");
    expect(html).toContain("确认撤回审批");
    expect(html).toContain(
      "仅在第一位审批人同意前可撤回。撤回后单据将变回草稿状态，原关联的采购单和暂支冲账预留将立即释放（如需关联请在草稿中重新勾选），确认撤回？"
    );
    expect(html).toContain("撤回原因（选填）");
    expect(html).not.toContain('data-type="password"');

    // 2. 经办人带可选原因撤回 -> 刷新详情并提示可修改草稿
    runtime.fetchDetail.mockResolvedValueOnce(withdrawnAsHandlerDetail);
    const scopeA = effectScope();
    const vmA = scopeA.run(() =>
      pageComponent.setup!(
        {} as never,
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      detail: { value: ExpenseClaimDetailReadModel | null };
      withdrawDialogVisible: { value: boolean };
      withdrawReason: { value: string };
      openWithdrawDialog: () => void;
      withdrawApproval: () => Promise<void>;
    };
    vmA.detail.value = serialPendingDetail;
    vmA.openWithdrawDialog();
    expect(vmA.withdrawDialogVisible.value).toBe(true);
    vmA.withdrawReason.value = "少传了一张发票";
    await vmA.withdrawApproval();

    expect(runtime.withdrawExpenseClaim).toHaveBeenCalledWith(
      "claim-edit-1",
      "inst-serial-1",
      "少传了一张发票"
    );
    expect(vmA.withdrawDialogVisible.value).toBe(false);
    expect(vmA.detail.value?.status).toBe("draft");
    expect(vmA.detail.value?.canEditReturnedDraft).toBe(true);
    expect(runtime.messageSuccess).toHaveBeenCalledWith(
      expect.objectContaining({
        content: "审批已撤回，单据已退回草稿状态，可点击「修改草稿」重新编辑"
      })
    );
    scopeA.stop();

    // 3. 代办单的实际报销人（非经办人）不填原因直接撤回 -> 提示通知原经办人修改重提
    runtime.messageSuccess.mockClear();
    runtime.withdrawExpenseClaim.mockClear();
    runtime.fetchDetail.mockResolvedValueOnce(withdrawnAsProxyApplicantDetail);
    const scopeB = effectScope();
    const vmB = scopeB.run(() =>
      pageComponent.setup!(
        {} as never,
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      detail: { value: ExpenseClaimDetailReadModel | null };
      withdrawDialogVisible: { value: boolean };
      withdrawReason: { value: string };
      openWithdrawDialog: () => void;
      withdrawApproval: () => Promise<void>;
    };
    vmB.detail.value = serialPendingDetail;
    vmB.openWithdrawDialog();
    expect(vmB.withdrawReason.value).toBe("");
    await vmB.withdrawApproval();

    expect(runtime.withdrawExpenseClaim).toHaveBeenCalledWith("claim-edit-1", "inst-serial-1", "");
    expect(runtime.messageSuccess).toHaveBeenCalledWith(
      expect.objectContaining({
        content: "已撤回为草稿，请通知原经办人修改重提"
      })
    );
    scopeB.stop();
  });

  it("handles Wave 1 verifier regressions: generalProcurementId direct-pay edit, cost-bearing semantics, actualPurchaseBatchId lock, and 4-decimal loan hydration", async () => {
    runtime.fetchCapability.mockResolvedValue({
      claimId: "claim-edit-1",
      availableActions: ["edit_returned_expense_claim", "submit_expense_claim"],
      removableAttachmentIds: ["att-1"]
    });

    // (1) generalProcurementId incidental_expense: omits incidentalExpenseCategory & passes validation
    const gpDirectDetail = makeDetail({
      claimType: "incidental_expense",
      incidentalExpenseCategory: "procurement_office_supplies",
      generalProcurementId: "gp-direct-1",
      generalProcurement: {
        id: "gp-direct-1",
        code: "ZHCG-DIRECT-001",
        scope: "project",
        reason: "对公采购直付"
      },
      linkedProcurements: [],
      lines: [],
      requestedAmountCents: "50000",
      requestedAmountYuan: "500.0000",
      payeeNameSnapshot: "办公供应商"
    });
    runtime.fetchDetail.mockResolvedValueOnce(gpDirectDetail);
    runtime.editReturnedDraft.mockResolvedValueOnce({
      id: "claim-edit-1",
      code: "LXFY-20261223-001",
      claimType: "incidental_expense",
      status: "draft",
      updatedAt: "2026-12-23T09:15:00.000Z",
      requestedAmountCents: "50000"
    });
    const scopeGp = effectScope();
    const vmGp = scopeGp.run(() =>
      ExpenseClaimCreatePage.setup!(
        { mode: "edit-draft" },
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      loadOptions: () => Promise<void>;
      isSpecialSourceLocked: { value: boolean };
      isLinkedIncidentalCategoryLocked: { value: boolean };
      form: { requestedAmountYuan: string; reason: string };
      save: (submitImmediately?: boolean) => Promise<void>;
    };
    await vmGp.loadOptions();
    expect(vmGp.isSpecialSourceLocked.value).toBe(true);
    expect(vmGp.isLinkedIncidentalCategoryLocked.value).toBe(true);
    // (4b) 4-decimal requestedAmountYuan hydrated as 2-decimal "500.00"
    expect(vmGp.form.requestedAmountYuan).toBe("500.00");
    vmGp.form.reason = "修改对公直付事由";
    await vmGp.save(false);
    expect(runtime.editReturnedDraft).toHaveBeenCalledTimes(1);
    const gpPayload = runtime.editReturnedDraft.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(gpPayload).not.toHaveProperty("incidentalExpenseCategory");
    expect(gpPayload.requestedAmountCents).toBe("50000");
    scopeGp.stop();

    // (2) Cost-bearing company semantics: normal specified-null draft -> "pending" ("归属本项目"),
    //     deactivated costBearingCompanyEntityId preserved, and project switch resets to "pending"
    runtime.editReturnedDraft.mockClear();
    const normalProjectDetail = makeDetail({
      linkedProcurements: [],
      generalProcurement: null,
      spotProcurement: null,
      costBearingCompanySpecified: true,
      costBearingCompanyEntityId: null,
      costBearingCompanyName: null,
      bearingCompanyOptions: [
        { projectId: "proj-1", companyEntityId: "comp-1", companyNameSnapshot: "甲建筑公司" }
      ]
    });
    runtime.fetchDetail.mockResolvedValueOnce(normalProjectDetail);
    const scopeCost = effectScope();
    const vmCost = scopeCost.run(() =>
      ExpenseClaimCreatePage.setup!(
        { mode: "edit-draft" },
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      loadOptions: () => Promise<void>;
      form: { costBearingCompany: string };
      editBearingCompanyOptions: { value: Array<{ label: string; value: string }> };
      handleProjectSelect: (val: unknown) => void;
    };
    await vmCost.loadOptions();
    expect(vmCost.form.costBearingCompany).toBe("pending");
    expect(vmCost.editBearingCompanyOptions.value[0]).toEqual({ label: "归属本项目", value: "pending" });
    expect(vmCost.editBearingCompanyOptions.value.some((o) => o.value === "organization")).toBe(false);
    vmCost.handleProjectSelect("proj-2");
    expect(vmCost.form.costBearingCompany).toBe("pending");
    scopeCost.stop();

    // Deactivated bearing company fallback preserved on same project
    const deactivatedBearingDetail = makeDetail({
      linkedProcurements: [],
      generalProcurement: null,
      spotProcurement: null,
      costBearingCompanySpecified: true,
      costBearingCompanyEntityId: "comp-deactivated",
      costBearingCompanyName: "已停用老公司",
      bearingCompanyOptions: [
        { projectId: "proj-1", companyEntityId: "comp-1", companyNameSnapshot: "甲建筑公司" }
      ]
    });
    runtime.fetchDetail.mockResolvedValueOnce(deactivatedBearingDetail);
    const scopeDeact = effectScope();
    const vmDeact = scopeDeact.run(() =>
      ExpenseClaimCreatePage.setup!(
        { mode: "edit-draft" },
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      loadOptions: () => Promise<void>;
      form: { costBearingCompany: string };
      editBearingCompanyOptions: { value: Array<{ label: string; value: string }> };
    };
    await vmDeact.loadOptions();
    expect(vmDeact.form.costBearingCompany).toBe("comp-deactivated");
    expect(vmDeact.editBearingCompanyOptions.value).toEqual(
      expect.arrayContaining([{ label: "已停用老公司", value: "comp-deactivated" }])
    );
    scopeDeact.stop();

    // (3) actualPurchaseBatchId draft locks source and hides LinkedProcurementMultiSelect
    const batchDetail = makeDetail({
      actualPurchaseBatchId: "batch-locked-1",
      linkedProcurements: []
    });
    runtime.fetchDetail.mockResolvedValueOnce(batchDetail);
    const scopeBatch = effectScope();
    const vmBatch = scopeBatch.run(() =>
      ExpenseClaimCreatePage.setup!(
        { mode: "edit-draft" },
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      loadOptions: () => Promise<void>;
      isSpecialSourceLocked: { value: boolean };
      editDetail: { value: ExpenseClaimDetailReadModel | null };
    };
    await vmBatch.loadOptions();
    expect(vmBatch.isSpecialSourceLocked.value).toBe(true);
    expect(vmBatch.editDetail.value?.actualPurchaseBatchId).toBe("batch-locked-1");
    scopeBatch.stop();
  });
});
