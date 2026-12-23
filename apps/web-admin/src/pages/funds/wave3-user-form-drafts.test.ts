import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { effectScope, nextTick, type Ref } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UserFormDraftDetail, UserFormDraftFormKey } from "../../api/user-form-draft.api";
import CompanyPoolReceiptFormPage from "./CompanyPoolReceiptFormPage.vue";
import PrincipalRepaymentBackfillFormPage from "./PrincipalRepaymentBackfillFormPage.vue";
import BankFeeFormPage from "./BankFeeFormPage.vue";
import ContractLegacyDebtOffsetFormPage from "../contracts/ContractLegacyDebtOffsetFormPage.vue";
import OutboundLoanFormPage from "../loan-ledger/OutboundLoanFormPage.vue";
import OutboundLoanRepaymentFormPage from "../loan-ledger/OutboundLoanRepaymentFormPage.vue";
import OutboundLoanBackfillFormPage from "../loan-ledger/OutboundLoanBackfillFormPage.vue";
import LoanBilateralOffsetFormPage from "../loan-ledger/LoanBilateralOffsetFormPage.vue";

const runtime = vi.hoisted(() => ({
  params: {} as Record<string, string>,
  query: {} as Record<string, string>,
  push: vi.fn(),
  replace: vi.fn(),
  drafts: new Map<string, UserFormDraftDetail>(),
  draftSeq: 0,
  listUserFormDrafts: vi.fn(),
  fetchUserFormDraft: vi.fn(),
  createUserFormDraft: vi.fn(),
  updateUserFormDraft: vi.fn(),
  deleteUserFormDraft: vi.fn(),
  fetchFundAccount: vi.fn(),
  fetchCompanyPoolReceiptOptions: vi.fn(),
  registerCompanyPoolReceipt: vi.fn(),
  fetchCompanyPoolReceiptDetail: vi.fn(),
  fetchPrincipalRepaymentBackfillOptions: vi.fn(),
  fetchPrincipalRepaymentContributorPreview: vi.fn(),
  createPrincipalRepaymentBackfill: vi.fn(),
  fetchPrincipalRepaymentBackfillDetail: vi.fn(),
  fetchBankFeeOptions: vi.fn(),
  registerBankFee: vi.fn(),
  fetchBankFeeDetail: vi.fn(),
  fetchContractLegacyDebtOffsetOptions: vi.fn(),
  createContractLegacyDebtOffset: vi.fn(),
  fetchContractLegacyDebtOffsetDetail: vi.fn(),
  fetchOutboundLoanOptions: vi.fn(),
  fetchOutboundLoanDetail: vi.fn(),
  createOutboundLoan: vi.fn(),
  createOutboundLoanBackfill: vi.fn(),
  fetchOutboundLoanRepaymentOptions: vi.fn(),
  fetchOutboundLoanBorrowerRepaymentPreview: vi.fn(),
  createOutboundLoanRepayment: vi.fn(),
  fetchOutboundLoanRepaymentDetail: vi.fn(),
  fetchLoanBilateralOffsetOptions: vi.fn(),
  createLoanBilateralOffset: vi.fn(),
  fetchLoanBilateralOffsetDetail: vi.fn()
}));

vi.mock("vue", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue")>();
  return {
    ...original,
    onMounted: (fn: () => void) => {
      fn();
    },
    onBeforeUnmount: () => undefined,
    useSSRContext: () => ({ modules: new Set<string>() })
  };
});

vi.mock("vue-router", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue-router")>();
  return {
    ...original,
    useRoute: () => ({
      path: "/wave3-draft-test",
      query: runtime.query,
      params: runtime.params,
      hash: ""
    }),
    useRouter: () => ({
      push: runtime.push,
      replace: runtime.replace
    }),
    onBeforeRouteLeave: () => undefined
  };
});

vi.mock("../../auth/auth.store", () => ({
  useAuthStore: () => ({
    user: {
      id: "user-finance-director",
      name: "财务主管测试",
      globalRoleKeys: ["finance_director"],
      roleKeys: ["finance_director"]
    }
  })
}));

vi.mock("../../lib/feedback-toast", () => ({
  toastSuccess: vi.fn(),
  toastWarning: vi.fn(),
  toastError: vi.fn()
}));

vi.mock("tdesign-vue-next", async (importOriginal) => {
  const original = await importOriginal<typeof import("tdesign-vue-next")>();
  return {
    ...original,
    MessagePlugin: {
      success: vi.fn(),
      warning: vi.fn(),
      error: vi.fn()
    }
  };
});

vi.mock("../../api/user-form-draft.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/user-form-draft.api")>();
  return {
    ...original,
    listUserFormDrafts: runtime.listUserFormDrafts,
    fetchUserFormDraft: runtime.fetchUserFormDraft,
    createUserFormDraft: runtime.createUserFormDraft,
    updateUserFormDraft: runtime.updateUserFormDraft,
    deleteUserFormDraft: runtime.deleteUserFormDraft
  };
});

vi.mock("../../api/fund-account.api", () => ({
  fetchFundAccount: runtime.fetchFundAccount
}));

vi.mock("../../api/company-pool-receipt.api", () => ({
  COMPANY_POOL_RECEIPT_CATEGORY_OPTIONS: [
    { value: "legacy_project_collection", label: "系统外老项目回款" },
    { value: "owner_self_fund_injection", label: "公司自有资金统筹注入" }
  ],
  fetchCompanyPoolReceiptOptions: runtime.fetchCompanyPoolReceiptOptions,
  registerCompanyPoolReceipt: runtime.registerCompanyPoolReceipt,
  resubmitCompanyPoolReceipt: vi.fn(),
  fetchCompanyPoolReceiptDetail: runtime.fetchCompanyPoolReceiptDetail,
  uploadCompanyPoolReceiptEvidence: vi.fn()
}));

vi.mock("../../api/principal-repayment-backfill.api", () => ({
  fetchPrincipalRepaymentBackfillOptions: runtime.fetchPrincipalRepaymentBackfillOptions,
  fetchPrincipalRepaymentContributorPreview: runtime.fetchPrincipalRepaymentContributorPreview,
  createPrincipalRepaymentBackfill: runtime.createPrincipalRepaymentBackfill,
  resubmitPrincipalRepaymentBackfill: vi.fn(),
  fetchPrincipalRepaymentBackfillDetail: runtime.fetchPrincipalRepaymentBackfillDetail,
  uploadPrincipalRepaymentBackfillEvidence: vi.fn()
}));

vi.mock("../../api/bank-fee.api", () => ({
  fetchBankFeeOptions: runtime.fetchBankFeeOptions,
  registerBankFee: runtime.registerBankFee,
  resubmitBankFee: vi.fn(),
  fetchBankFeeDetail: runtime.fetchBankFeeDetail,
  uploadBankFeeEvidenceFile: vi.fn()
}));

vi.mock("../../api/contract-legacy-debt-offset.api", () => ({
  fetchContractLegacyDebtOffsetOptions: runtime.fetchContractLegacyDebtOffsetOptions,
  createContractLegacyDebtOffset: runtime.createContractLegacyDebtOffset,
  resubmitContractLegacyDebtOffset: vi.fn(),
  fetchContractLegacyDebtOffsetDetail: runtime.fetchContractLegacyDebtOffsetDetail,
  uploadContractLegacyDebtOffsetEvidence: vi.fn()
}));

vi.mock("../../api/outbound-loan.api", () => ({
  fetchOutboundLoanOptions: runtime.fetchOutboundLoanOptions,
  fetchOutboundLoanDetail: runtime.fetchOutboundLoanDetail,
  createOutboundLoan: runtime.createOutboundLoan,
  resubmitOutboundLoan: vi.fn(),
  saveOutboundLoanDraft: vi.fn(),
  abandonOutboundLoanDraft: vi.fn(),
  createOutboundLoanBackfill: runtime.createOutboundLoanBackfill,
  resubmitOutboundLoanBackfill: vi.fn(),
  uploadOutboundLoanEvidenceFile: vi.fn(),
  fetchOutboundLoanRepaymentOptions: runtime.fetchOutboundLoanRepaymentOptions,
  fetchOutboundLoanBorrowerRepaymentPreview: runtime.fetchOutboundLoanBorrowerRepaymentPreview,
  createOutboundLoanRepayment: runtime.createOutboundLoanRepayment,
  resubmitOutboundLoanRepayment: vi.fn(),
  fetchOutboundLoanRepaymentDetail: runtime.fetchOutboundLoanRepaymentDetail,
  uploadOutboundLoanRepaymentEvidenceFile: vi.fn(),
  fetchLoanBilateralOffsetOptions: runtime.fetchLoanBilateralOffsetOptions,
  createLoanBilateralOffset: runtime.createLoanBilateralOffset,
  resubmitLoanBilateralOffset: vi.fn(),
  fetchLoanBilateralOffsetDetail: runtime.fetchLoanBilateralOffsetDetail,
  uploadLoanBilateralOffsetEvidenceFile: vi.fn()
}));

async function flushPromises(rounds = 8) {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

const activeScopes: Array<ReturnType<typeof effectScope>> = [];

function mountSetup<T>(component: unknown): T {
  const scope = effectScope();
  activeScopes.push(scope);
  const setupFn = (component as { setup: (props: Record<string, unknown>, ctx: Record<string, unknown>) => unknown })
    .setup;
  return scope.run(() =>
    setupFn({}, { expose: () => undefined, emit: () => undefined, slots: {}, attrs: {} })
  ) as T;
}

interface CommonDraftPageBindings {
  form: Record<string, unknown>;
  evidenceFile: Ref<{ id: string; originalName: string; mimeType: string; sizeBytes: number } | null>;
  formDraft: {
    enabled: Ref<boolean>;
    draftId: Ref<string | null>;
    saveDraft: () => Promise<UserFormDraftDetail | null>;
    consumeDraft: () => Promise<boolean>;
  };
  submit: () => Promise<void>;
  submitError: Ref<string>;
}

const sampleEvidence = {
  id: "file-draft-ev-1",
  originalName: "receipt-draft.pdf",
  mimeType: "application/pdf",
  sizeBytes: 4096
};

describe("Wave 3: 8 类资金/出借表单 UserFormDraft 保存、?draftId= 恢复全字段可编辑与提交后自动清理", () => {
  beforeEach(() => {
    runtime.params = {};
    runtime.query = {};
    runtime.push.mockReset();
    runtime.replace.mockReset();
    runtime.drafts.clear();
    runtime.draftSeq = 0;

    runtime.listUserFormDrafts.mockReset().mockResolvedValue({
      items: [],
      availableActions: ["create_draft", "update_draft", "delete_draft"]
    });
    runtime.createUserFormDraft.mockReset().mockImplementation(async (input) => {
      runtime.draftSeq += 1;
      const id = `draft-w3-${runtime.draftSeq}`;
      const now = "2026-12-23T10:00:00.000Z";
      const detail: UserFormDraftDetail = {
        id,
        formKey: input.formKey,
        schemaVersion: input.schemaVersion ?? 1,
        revision: 1,
        title: input.title,
        amountText: input.amountText ?? null,
        projectId: input.projectId ?? null,
        scopeKey: input.scopeKey ?? null,
        attachmentCount: input.attachments?.length ?? 0,
        createdAt: now,
        updatedAt: now,
        payload: structuredClone(input.payload),
        attachments: (input.attachments ?? []).map((att: { slotKey: string; fileId: string }, idx: number) => ({
          id: `att-${runtime.draftSeq}-${idx}`,
          slotKey: att.slotKey,
          fileId: att.fileId,
          originalName: sampleEvidence.originalName,
          sizeBytes: sampleEvidence.sizeBytes,
          mimeType: sampleEvidence.mimeType,
          createdAt: now
        }))
      };
      runtime.drafts.set(id, detail);
      return detail;
    });
    runtime.fetchUserFormDraft.mockReset().mockImplementation(async (id: string) => {
      const hit = runtime.drafts.get(id);
      if (!hit) throw new Error(`Draft ${id} not found`);
      return structuredClone(hit);
    });
    runtime.updateUserFormDraft.mockReset().mockImplementation(async (id: string, body) => {
      const prev = runtime.drafts.get(id);
      if (!prev) throw new Error(`Draft ${id} not found`);
      const next: UserFormDraftDetail = {
        ...prev,
        revision: prev.revision + 1,
        title: body.title ?? prev.title,
        amountText: body.amountText ?? prev.amountText,
        payload: body.payload ? structuredClone(body.payload) : prev.payload,
        updatedAt: "2026-12-23T10:05:00.000Z"
      };
      runtime.drafts.set(id, next);
      return next;
    });
    runtime.deleteUserFormDraft.mockReset().mockImplementation(async (id: string) => {
      runtime.drafts.delete(id);
      return { deleted: true, id };
    });

    runtime.fetchFundAccount.mockReset().mockResolvedValue({
      scopeKey: "company:c1",
      canRegisterAdvance: true,
      canRegisterBankFee: true
    });
  });

  afterEach(() => {
    while (activeScopes.length) {
      activeScopes.pop()?.stop();
    }
  });

  it("1. CompanyPoolReceiptFormPage (company_pool_receipt): saveDraft -> restore ?draftId= -> edit all fields -> submit consumes draft", async () => {
    runtime.fetchCompanyPoolReceiptOptions.mockResolvedValue({
      canCreate: true,
      receiptCategories: [
        { value: "legacy_project_collection", label: "系统外老项目回款" },
        { value: "owner_self_fund_injection", label: "公司自有资金统筹注入" }
      ],
      accounts: [
        {
          scopeKey: "company:c1",
          name: "一建公司基本户",
          asOfDate: "2026-12-01",
          balanceYuan: "500000.00",
          pendingReview: false,
          currentRegistrationId: "reg-c1",
          allowedOpeningTreatments: ["post_opening_add", "included_in_opening"],
          canRegisterPostOpening: true,
          canRegisterHistorical: true,
          directConfirmForPostOpening: true,
          directConfirmForHistorical: true,
          requiresPasswordForPostOpening: true,
          requiresPasswordForHistorical: true
        }
      ]
    });
    runtime.registerCompanyPoolReceipt.mockResolvedValue({ id: "pool-1", status: "confirmed" });

    const page1 = mountSetup<CommonDraftPageBindings>(CompanyPoolReceiptFormPage);
    await flushPromises();
    page1.form.scopeKey = "company:c1";
    page1.form.receiptCategory = "owner_self_fund_injection";
    page1.form.receivedOn = "2026-12-20";
    page1.form.openingTreatment = "post_opening_add";
    page1.form.sourceLabel = "2020年老公路项目尾款";
    page1.form.payerName = "老甲方建设局";
    page1.form.amountYuan = "125000.00";
    page1.form.evidenceReference = "回单号 POOL-001";
    page1.form.note = "草稿备注";
    page1.form.confirmationPassword = "secret-password-never-saved";
    page1.evidenceFile.value = sampleEvidence;

    const saved = await page1.formDraft.saveDraft();
    expect(saved?.formKey).toBe("company_pool_receipt");
    expect(saved?.payload).not.toHaveProperty("confirmationPassword");

    // Restore from ?draftId=
    runtime.query = { draftId: saved!.id };
    const page2 = mountSetup<CommonDraftPageBindings>(CompanyPoolReceiptFormPage);
    await flushPromises();

    expect(page2.form.scopeKey).toBe("company:c1");
    expect(page2.form.receiptCategory).toBe("owner_self_fund_injection");
    expect(page2.form.sourceLabel).toBe("2020年老公路项目尾款");
    expect(page2.form.payerName).toBe("老甲方建设局");
    expect(page2.form.amountYuan).toBe("125000.00");
    expect(page2.form.evidenceReference).toBe("回单号 POOL-001");
    expect(page2.form.note).toBe("草稿备注");
    expect(page2.form.confirmationPassword).toBe("");
    expect(page2.evidenceFile.value?.id).toBe(sampleEvidence.id);

    // Edit restored fields freely and submit
    page2.form.sourceLabel = "2020年老公路项目尾款（修订）";
    page2.form.amountYuan = "130000.00";
    page2.form.confirmationPassword = "real-password";
    await page2.submit();
    await flushPromises();

    expect(page2.submitError.value).toBe("");
    expect(runtime.registerCompanyPoolReceipt).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceLabel: "2020年老公路项目尾款（修订）",
        amountYuan: "130000.00",
        evidenceFileId: sampleEvidence.id
      })
    );
    expect(runtime.deleteUserFormDraft).toHaveBeenCalledWith(saved!.id);
  });

  it("2. PrincipalRepaymentBackfillFormPage (principal_repayment_backfill): saveDraft -> restore ?draftId= -> edit all fields -> submit consumes draft", async () => {
    runtime.fetchPrincipalRepaymentBackfillOptions.mockResolvedValue({
      accounts: [
        {
          scopeKey: "company:c1",
          kind: "company",
          name: "一建公司基本户",
          asOfDate: "2026-12-01",
          balanceYuan: "500000.0000",
          currentRegistrationId: "reg-c1",
          hasPendingCorrection: false,
          hasAmbiguousHold: false,
          allowedOpeningTreatments: ["included_in_opening", "post_opening_deduct"],
          canDeductPostOpening: true,
          canRecordHistorical: true,
          directConfirmForPostOpening: true,
          directConfirmForHistorical: true,
          requiresPasswordForPostOpening: false,
          requiresPasswordForHistorical: false,
          sources: [
            {
              id: "src-1",
              sourceName: "公司日常池",
              projectStatus: "company_daily",
              amountYuan: "200000.0000",
              isPendingAllocated: false
            }
          ]
        }
      ],
      companies: [{ id: "comp-1", name: "一建公司" }],
      constructionEnterprises: [],
      existingContributors: [],
      externalChannel: { allowed: true, directConfirm: true, requiresPassword: false }
    });
    runtime.fetchPrincipalRepaymentContributorPreview.mockResolvedValue(null);
    runtime.createPrincipalRepaymentBackfill.mockResolvedValue({
      id: "prb-1",
      code: "PRB-001",
      status: "confirmed"
    });

    const page1 = mountSetup<
      CommonDraftPageBindings & { allocationInputs: Record<string, string> }
    >(PrincipalRepaymentBackfillFormPage);
    await flushPromises();
    page1.form.contributorKind = "person";
    page1.form.contributorName = "张三";
    page1.form.amountYuan = "30000.00";
    page1.form.paidOn = "2026-11-15";
    page1.form.channelMode = "system";
    page1.form.scopeKey = "company:c1";
    page1.form.openingTreatment = "included_in_opening";
    page1.form.thirdPartyPayeeEnabled = true;
    page1.form.actualPayeeName = "李四代收";
    page1.form.thirdPartyPayeeBasis = "书面委托书";
    page1.form.evidenceReference = "转账回单 PRB-1";
    page1.form.note = "历史归还草稿";
    page1.evidenceFile.value = sampleEvidence;

    const saved = await page1.formDraft.saveDraft();
    expect(saved?.formKey).toBe("principal_repayment_backfill");

    runtime.query = { draftId: saved!.id };
    const page2 = mountSetup<CommonDraftPageBindings>(PrincipalRepaymentBackfillFormPage);
    await flushPromises();

    expect(page2.form.contributorKind).toBe("person");
    expect(page2.form.contributorName).toBe("张三");
    expect(page2.form.amountYuan).toBe("30000.00");
    expect(page2.form.thirdPartyPayeeEnabled).toBe(true);
    expect(page2.form.actualPayeeName).toBe("李四代收");
    expect(page2.form.thirdPartyPayeeBasis).toBe("书面委托书");
    expect(page2.form.evidenceReference).toBe("转账回单 PRB-1");
    expect(page2.evidenceFile.value?.id).toBe(sampleEvidence.id);

    page2.form.amountYuan = "35000.00";
    page2.form.note = "修订后提交";
    await page2.submit();
    await flushPromises();

    expect(page2.submitError.value).toBe("");
    expect(runtime.createPrincipalRepaymentBackfill).toHaveBeenCalledWith(
      expect.objectContaining({
        contributorName: "张三",
        amountYuan: "35000.0000",
        thirdPartyPayeeEnabled: true,
        actualPayeeName: "李四代收",
        note: "修订后提交"
      })
    );
    expect(runtime.deleteUserFormDraft).toHaveBeenCalledWith(saved!.id);
  });

  it("3. BankFeeFormPage (bank_fee): saveDraft -> restore ?draftId= -> edit all fields -> submit consumes draft", async () => {
    runtime.fetchBankFeeOptions.mockResolvedValue({
      costAttributionLabel: "公司财务费用",
      feeCategories: [
        { value: "account_management_fee", label: "账户管理月费" },
        { value: "transfer_fee", label: "转账手续费" }
      ],
      accounts: [
        {
          scopeKey: "company:c1",
          companyName: "一建公司",
          currentRegistrationId: "reg-c1",
          anchorAsOfDate: "2026-12-01",
          currentBalanceKnown: true,
          currentBalanceYuan: "500000.00",
          availableBalanceYuan: "500000.00",
          hasPendingCorrection: false,
          governance: {
            allowedOpeningTreatments: ["post_opening_deduct", "included_in_opening"],
            canRegisterPostOpening: true,
            canRegisterHistorical: true,
            directConfirmForHistorical: true,
            requiresPasswordForHistorical: true
          },
          sources: [
            {
              id: "bf-src-1",
              sourceStatus: "confirmed",
              sourceName: "公司日常",
              projectStatus: "company_daily",
              projectName: null,
              availableYuan: "500000.00",
              isPendingAllocated: false
            }
          ]
        }
      ]
    });
    runtime.registerBankFee.mockResolvedValue({
      id: "bf-1",
      status: "confirmed",
      openingTreatment: "post_opening_deduct"
    });

    const page1 = mountSetup<CommonDraftPageBindings>(BankFeeFormPage);
    await flushPromises();
    page1.form.scopeKey = "company:c1";
    page1.form.occurredOn = "2026-12-10";
    page1.form.openingTreatment = "post_opening_deduct";
    page1.form.feeCategory = "transfer_fee";
    page1.form.amountYuan = "45.50";
    page1.form.evidenceReference = "网银回单 BF-001";
    page1.form.note = "12月手续费草稿";
    page1.evidenceFile.value = sampleEvidence;

    const saved = await page1.formDraft.saveDraft();
    expect(saved?.formKey).toBe("bank_fee");

    runtime.query = { draftId: saved!.id };
    const page2 = mountSetup<CommonDraftPageBindings>(BankFeeFormPage);
    await flushPromises();

    expect(page2.form.scopeKey).toBe("company:c1");
    expect(page2.form.feeCategory).toBe("transfer_fee");
    expect(page2.form.amountYuan).toBe("45.50");
    expect(page2.form.evidenceReference).toBe("网银回单 BF-001");
    expect(page2.form.note).toBe("12月手续费草稿");
    expect(page2.evidenceFile.value?.id).toBe(sampleEvidence.id);

    page2.form.amountYuan = "52.00";
    page2.form.note = "确认扣费金额";
    await page2.submit();
    await flushPromises();

    expect(page2.submitError.value).toBe("");
    expect(runtime.registerBankFee).toHaveBeenCalledWith(
      expect.objectContaining({
        scopeKey: "company:c1",
        feeCategory: "transfer_fee",
        amountYuan: "52.00",
        note: "确认扣费金额"
      })
    );
    expect(runtime.deleteUserFormDraft).toHaveBeenCalledWith(saved!.id);
  });

  it("4. ContractLegacyDebtOffsetFormPage (contract_legacy_debt_offset): saveDraft -> restore ?draftId= -> edit all fields -> submit consumes draft", async () => {
    runtime.fetchContractLegacyDebtOffsetOptions.mockResolvedValue({
      canCreate: true,
      directConfirmRequiresPassword: false,
      projects: [{ id: "proj-1", name: "新公路工程", code: "P-001" }],
      companies: [{ id: "comp-1", name: "一建公司" }],
      insideContracts: [
        {
          id: "ct-1",
          code: "HT-001",
          name: "劳务分包合同",
          counterparty: "顺达班组",
          companyEntityId: "comp-1",
          settledCostYuan: "100000.00",
          occupiedOffsetYuan: "0.00",
          remainingOffsettableYuan: "100000.00"
        }
      ],
      outsideContracts: []
    });
    runtime.createContractLegacyDebtOffset.mockResolvedValue({
      id: "offset-1",
      status: "pending_review"
    });

    const page1 = mountSetup<CommonDraftPageBindings>(ContractLegacyDebtOffsetFormPage);
    await flushPromises();
    page1.form.projectId = "proj-1";
    await flushPromises();
    page1.form.sourceKind = "inside_contract";
    page1.form.contractId = "ct-1";
    page1.form.linkedCompanyEntityId = "comp-1";
    page1.form.supplierName = "顺达班组";
    page1.form.legacyProjectName = "2021年老旧小区项目";
    page1.form.amountYuan = "18000.00";
    page1.form.occurredOn = "2026-12-18";
    page1.form.evidenceReference = "三方对账单";
    page1.form.note = "旧欠抵扣草稿";
    page1.evidenceFile.value = sampleEvidence;

    const saved = await page1.formDraft.saveDraft();
    expect(saved?.formKey).toBe("contract_legacy_debt_offset");

    runtime.query = { draftId: saved!.id };
    const page2 = mountSetup<CommonDraftPageBindings>(ContractLegacyDebtOffsetFormPage);
    await flushPromises();

    expect(page2.form.projectId).toBe("proj-1");
    expect(page2.form.contractId).toBe("ct-1");
    expect(page2.form.legacyProjectName).toBe("2021年老旧小区项目");
    expect(page2.form.supplierName).toBe("顺达班组");
    expect(page2.form.amountYuan).toBe("18000.00");
    expect(page2.evidenceFile.value?.id).toBe(sampleEvidence.id);

    page2.form.amountYuan = "20000.00";
    page2.form.legacyProjectName = "2021年老旧小区项目二期";
    await page2.submit();
    await flushPromises();

    expect(page2.submitError.value).toBe("");
    expect(runtime.createContractLegacyDebtOffset).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "proj-1",
        contractId: "ct-1",
        legacyProjectName: "2021年老旧小区项目二期",
        amountYuan: "20000.00"
      })
    );
    expect(runtime.deleteUserFormDraft).toHaveBeenCalledWith(saved!.id);
  });

  it("5. OutboundLoanFormPage (outbound_loan): saveDraft -> restore ?draftId= -> edit all fields -> submit consumes draft & isolates editId mode", async () => {
    runtime.fetchOutboundLoanOptions.mockResolvedValue({
      canApplyApproval: true,
      canApplyCompanyLevel: true,
      canCreateBackfill: true,
      projects: [{ id: "proj-1", name: "新公路工程", code: "P-001" }],
      constructionEnterprises: [{ id: "bp-1", name: "华建施工有限公司" }],
      employees: [{ id: "emp-1", name: "王五", phone: "13800138000" }],
      existingBorrowers: [],
      accounts: [],
      externalChannel: { allowed: false, directConfirm: false, requiresPassword: false }
    });
    runtime.createOutboundLoan.mockResolvedValue({ id: "ol-1", code: "OL-001" });

    const page1 = mountSetup<CommonDraftPageBindings>(OutboundLoanFormPage);
    await flushPromises();
    page1.form.borrowerKind = "person";
    page1.form.borrowerName = "赵六";
    page1.form.projectId = "proj-1";
    page1.form.amountYuan = "50000.00";
    page1.form.expectedRepayOn = "2027-03-01";
    page1.form.preferredFundingChannel = "public_cash";
    page1.form.reason = "临时周转借款";
    page1.form.interestNote = "无息";
    page1.form.note = "出借草稿备注";
    page1.evidenceFile.value = sampleEvidence;

    const saved = await page1.formDraft.saveDraft();
    expect(saved?.formKey).toBe("outbound_loan");

    runtime.query = { draftId: saved!.id };
    const page2 = mountSetup<CommonDraftPageBindings>(OutboundLoanFormPage);
    await flushPromises();

    expect(page2.form.borrowerKind).toBe("person");
    expect(page2.form.borrowerName).toBe("赵六");
    expect(page2.form.projectId).toBe("proj-1");
    expect(page2.form.amountYuan).toBe("50000.00");
    expect(page2.form.preferredFundingChannel).toBe("public_cash");
    expect(page2.form.reason).toBe("临时周转借款");
    expect(page2.evidenceFile.value?.id).toBe(sampleEvidence.id);

    page2.form.amountYuan = "55000.00";
    page2.form.reason = "临时周转借款（追加）";
    await page2.submit();
    await flushPromises();

    expect(page2.submitError.value).toBe("");
    expect(runtime.createOutboundLoan).toHaveBeenCalledWith(
      expect.objectContaining({
        borrowerName: "赵六",
        amountYuan: "55000.0000",
        reason: "临时周转借款（追加）"
      })
    );
    expect(runtime.deleteUserFormDraft).toHaveBeenCalledWith(saved!.id);

    // Resubmit / entity draft edit mode disables UserFormDraft
    runtime.params = { id: "ol-existing" };
    runtime.query = { draftId: "should-ignore" };
    runtime.fetchOutboundLoanDetail.mockResolvedValue({
      id: "ol-existing",
      code: "OL-002",
      revision: 2,
      status: "draft",
      statusLabel: "草稿",
      canEditDraft: true,
      canAbandonDraft: true,
      borrowerKind: "person",
      borrowerBusinessPartyId: null,
      borrowerUserId: null,
      borrowerNameSnapshot: "赵六",
      projectId: "proj-1",
      amountYuan: "10000.00",
      expectedRepayOn: null,
      preferredFundingChannel: "company",
      reason: "已有实体草稿",
      interestNote: null,
      note: null,
      evidenceFile: null
    });
    const prevFetchCount = runtime.fetchUserFormDraft.mock.calls.length;
    const editPage = mountSetup<CommonDraftPageBindings>(OutboundLoanFormPage);
    await flushPromises();
    expect(editPage.formDraft.enabled.value).toBe(false);
    expect(runtime.fetchUserFormDraft.mock.calls.length).toBe(prevFetchCount);
  });

  it("6. OutboundLoanRepaymentFormPage (outbound_loan_repayment): saveDraft -> restore ?draftId= -> edit all fields -> submit consumes draft", async () => {
    runtime.fetchOutboundLoanOptions.mockResolvedValue({ canCreateBackfill: true });
    runtime.fetchOutboundLoanRepaymentOptions.mockResolvedValue({
      accounts: [
        {
          scopeKey: "company:c1",
          kind: "company",
          name: "一建公司基本户",
          asOfDate: "2026-12-01",
          balanceYuan: "500000.0000",
          currentRegistrationId: "reg-c1",
          hasPendingCorrection: false,
          hasAmbiguousHold: false,
          allowedOpeningTreatments: ["included_in_opening", "post_opening_add"],
          canAddPostOpening: true,
          canRecordHistorical: true,
          directConfirmForPostOpening: true,
          directConfirmForHistorical: true,
          requiresPasswordForPostOpening: false,
          requiresPasswordForHistorical: false
        }
      ],
      projects: [{ id: "proj-1", name: "新公路工程", code: "P-001" }],
      constructionEnterprises: [],
      employees: [],
      borrowerSummaries: [],
      existingBorrowers: [],
      externalChannel: { allowed: true, directConfirm: true, requiresPassword: false }
    });
    runtime.fetchOutboundLoanBorrowerRepaymentPreview.mockResolvedValue(null);
    runtime.createOutboundLoanRepayment.mockResolvedValue({
      id: "olr-1",
      code: "OLR-001",
      status: "confirmed"
    });

    const page1 = mountSetup<CommonDraftPageBindings>(OutboundLoanRepaymentFormPage);
    await flushPromises();
    page1.form.borrowerKind = "person";
    page1.form.borrowerName = "钱七";
    page1.form.projectId = "proj-1";
    page1.form.amountYuan = "12000.00";
    page1.form.receivedOn = "2026-12-10";
    page1.form.channelMode = "system";
    page1.form.scopeKey = "company:c1";
    page1.form.openingTreatment = "post_opening_add";
    page1.form.thirdPartyPayerEnabled = true;
    page1.form.actualPayerName = "代还单位甲";
    page1.form.thirdPartyPayerBasis = "代还协议";
    page1.form.evidenceReference = "回单 OLR-001";
    page1.form.note = "收回本金草稿";
    page1.evidenceFile.value = sampleEvidence;

    const saved = await page1.formDraft.saveDraft();
    expect(saved?.formKey).toBe("outbound_loan_repayment");

    runtime.query = { draftId: saved!.id };
    const page2 = mountSetup<CommonDraftPageBindings>(OutboundLoanRepaymentFormPage);
    await flushPromises();

    expect(page2.form.borrowerKind).toBe("person");
    expect(page2.form.borrowerName).toBe("钱七");
    expect(page2.form.amountYuan).toBe("12000.00");
    expect(page2.form.thirdPartyPayerEnabled).toBe(true);
    expect(page2.form.actualPayerName).toBe("代还单位甲");
    expect(page2.form.evidenceReference).toBe("回单 OLR-001");
    expect(page2.evidenceFile.value?.id).toBe(sampleEvidence.id);

    page2.form.amountYuan = "15000.00";
    await page2.submit();
    await flushPromises();

    expect(page2.submitError.value).toBe("");
    expect(runtime.createOutboundLoanRepayment).toHaveBeenCalledWith(
      expect.objectContaining({
        borrowerName: "钱七",
        amountYuan: "15000.0000",
        thirdPartyPayerEnabled: true,
        actualPayerName: "代还单位甲"
      })
    );
    expect(runtime.deleteUserFormDraft).toHaveBeenCalledWith(saved!.id);
  });

  it("7. OutboundLoanBackfillFormPage (outbound_loan_backfill): saveDraft -> restore ?draftId= -> edit all fields -> submit consumes draft", async () => {
    runtime.fetchOutboundLoanOptions.mockResolvedValue({
      canApplyApproval: true,
      canApplyCompanyLevel: true,
      canCreateBackfill: true,
      projects: [{ id: "proj-1", name: "新公路工程", code: "P-001" }],
      constructionEnterprises: [],
      employees: [],
      existingBorrowers: [],
      accounts: [
        {
          scopeKey: "company:c1",
          kind: "company",
          name: "一建公司基本户",
          asOfDate: "2026-12-01",
          balanceYuan: "500000.0000",
          currentRegistrationId: "reg-c1",
          hasPendingCorrection: false,
          hasAmbiguousHold: false,
          backfillGovernance: {
            allowedOpeningTreatments: ["included_in_opening", "post_opening_deduct"],
            canDeductPostOpening: true,
            canRecordHistorical: true,
            directConfirmForPostOpening: true,
            directConfirmForHistorical: true,
            requiresPasswordForPostOpening: false,
            requiresPasswordForHistorical: false
          },
          sources: [
            {
              id: "src-olb-1",
              sourceName: "公司日常",
              projectStatus: "company_daily",
              amountYuan: "300000.0000",
              isPendingAllocated: false
            }
          ]
        }
      ],
      externalChannel: { allowed: true, directConfirm: true, requiresPassword: false }
    });
    runtime.createOutboundLoanBackfill.mockResolvedValue({
      id: "olb-1",
      code: "OLB-001",
      status: "confirmed"
    });

    const page1 = mountSetup<CommonDraftPageBindings>(OutboundLoanBackfillFormPage);
    await flushPromises();
    page1.form.borrowerKind = "other";
    page1.form.borrowerName = "盛通机械厂";
    page1.form.projectId = "proj-1";
    page1.form.amountYuan = "40000.00";
    page1.form.disbursedOn = "2026-11-10";
    page1.form.channelMode = "system";
    page1.form.scopeKey = "company:c1";
    page1.form.openingTreatment = "included_in_opening";
    page1.form.reason = "历史合作出借补录";
    page1.form.evidenceReference = "老账本第12页";
    page1.form.note = "补录已出借草稿";
    page1.evidenceFile.value = sampleEvidence;

    const saved = await page1.formDraft.saveDraft();
    expect(saved?.formKey).toBe("outbound_loan_backfill");

    runtime.query = { draftId: saved!.id };
    const page2 = mountSetup<CommonDraftPageBindings>(OutboundLoanBackfillFormPage);
    await flushPromises();

    expect(page2.form.borrowerKind).toBe("other");
    expect(page2.form.borrowerName).toBe("盛通机械厂");
    expect(page2.form.amountYuan).toBe("40000.00");
    expect(page2.form.reason).toBe("历史合作出借补录");
    expect(page2.form.evidenceReference).toBe("老账本第12页");
    expect(page2.evidenceFile.value?.id).toBe(sampleEvidence.id);

    page2.form.amountYuan = "42000.00";
    page2.form.reason = "历史合作出借补录（核对完毕）";
    await page2.submit();
    await flushPromises();

    expect(page2.submitError.value).toBe("");
    expect(runtime.createOutboundLoanBackfill).toHaveBeenCalledWith(
      expect.objectContaining({
        borrowerName: "盛通机械厂",
        amountYuan: "42000.0000",
        reason: "历史合作出借补录（核对完毕）"
      })
    );
    expect(runtime.deleteUserFormDraft).toHaveBeenCalledWith(saved!.id);
  });

  it("8. LoanBilateralOffsetFormPage (loan_bilateral_offset): saveDraft -> restore ?draftId= -> edit all fields -> submit consumes draft", async () => {
    runtime.fetchLoanBilateralOffsetOptions.mockResolvedValue({
      defaultOffsetOn: "2026-12-20",
      actorPermissions: {
        canDirectConfirm: false,
        canSubmitForReview: true
      },
      candidates: [
        {
          counterpartyKey: "person:周八",
          counterpartyKind: "person",
          counterpartyId: null,
          counterpartyName: "周八",
          outboundTotalPrincipalYuan: "80000.0000",
          outboundNetRemainingYuan: "60000.0000",
          outboundConfirmedBilateralOffsetYuan: "0.0000",
          inboundTotalPrincipalYuan: "50000.0000",
          inboundFormalOccupiedYuan: "0.0000",
          inboundNetRemainingYuan: "50000.0000",
          inboundAvailableForOffsetYuan: "50000.0000",
          inboundConfirmedBilateralOffsetYuan: "0.0000",
          maxOffsetYuan: "50000.0000",
          referenceNetDiffYuan: "10000.0000",
          referenceNetDirection: "they_owe_us"
        }
      ]
    });
    runtime.createLoanBilateralOffset.mockResolvedValue({
      id: "lbo-1",
      code: "LBO-001",
      status: "pending_review"
    });

    const page1 = mountSetup<CommonDraftPageBindings>(LoanBilateralOffsetFormPage);
    await flushPromises();
    page1.form.counterpartyKey = "person:周八";
    page1.form.offsetOn = "2026-12-19";
    page1.form.amountYuan = "25000.00";
    page1.form.basisText = "双方对账互抵协议 #2026-12";
    page1.form.note = "双向互抵草稿";
    page1.evidenceFile.value = sampleEvidence;

    const saved = await page1.formDraft.saveDraft();
    expect(saved?.formKey).toBe("loan_bilateral_offset");

    runtime.query = { draftId: saved!.id };
    const page2 = mountSetup<CommonDraftPageBindings>(LoanBilateralOffsetFormPage);
    await flushPromises();

    expect(page2.form.counterpartyKey).toBe("person:周八");
    expect(page2.form.offsetOn).toBe("2026-12-19");
    expect(page2.form.amountYuan).toBe("25000.00");
    expect(page2.form.basisText).toBe("双方对账互抵协议 #2026-12");
    expect(page2.form.note).toBe("双向互抵草稿");
    expect(page2.evidenceFile.value?.id).toBe(sampleEvidence.id);

    page2.form.amountYuan = "30000.00";
    page2.form.basisText = "双方签字互抵确认单 #2026-12-20";
    await page2.submit();
    await flushPromises();

    expect(page2.submitError.value).toBe("");
    expect(runtime.createLoanBilateralOffset).toHaveBeenCalledWith(
      expect.objectContaining({
        counterpartyKey: "person:周八",
        amountYuan: "30000.0000",
        basisText: "双方签字互抵确认单 #2026-12-20"
      })
    );
    expect(runtime.deleteUserFormDraft).toHaveBeenCalledWith(saved!.id);
  });
});

describe("Wave 3: 8 类表单与 5 处列表/工作台草稿箱入口结构守卫", () => {
  const srcRoot = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
  const readSrc = (rel: string) => readFileSync(path.join(srcRoot, rel), "utf8");

  const formSpecs: Array<{ file: string; formKey: UserFormDraftFormKey }> = [
    { file: "pages/funds/CompanyPoolReceiptFormPage.vue", formKey: "company_pool_receipt" },
    {
      file: "pages/funds/PrincipalRepaymentBackfillFormPage.vue",
      formKey: "principal_repayment_backfill"
    },
    { file: "pages/funds/BankFeeFormPage.vue", formKey: "bank_fee" },
    {
      file: "pages/contracts/ContractLegacyDebtOffsetFormPage.vue",
      formKey: "contract_legacy_debt_offset"
    },
    { file: "pages/loan-ledger/OutboundLoanFormPage.vue", formKey: "outbound_loan" },
    {
      file: "pages/loan-ledger/OutboundLoanRepaymentFormPage.vue",
      formKey: "outbound_loan_repayment"
    },
    {
      file: "pages/loan-ledger/OutboundLoanBackfillFormPage.vue",
      formKey: "outbound_loan_backfill"
    },
    {
      file: "pages/loan-ledger/LoanBilateralOffsetFormPage.vue",
      formKey: "loan_bilateral_offset"
    }
  ];

  it("8 类表单全部接入 useServerFormDraft、JgFormDraftBar、仅新建启用、提交自动清理且绝不序列化密码", () => {
    for (const spec of formSpecs) {
      const source = readSrc(spec.file);
      expect(source, spec.file).toContain("useServerFormDraft");
      expect(source, spec.file).toContain(`formKey: "${spec.formKey}"`);
      expect(source, spec.file).toContain("computed(() => !isResubmit.value)");
      expect(source, spec.file).toContain("JgFormDraftBar");
      expect(source, spec.file).toContain("formDraft.consumeDraft()");
      expect(source, spec.file).toContain("保存草稿");
      expect(source, spec.file).toContain("存稿并录下一笔");
      expect(source, spec.file).toContain('slotKey: "evidence"');
      expect(source, spec.file).toContain('extractDraftAttachmentMeta(draft.attachments, "evidence")');
      expect(source, spec.file).not.toMatch(/<t-drawer\b/i);

      const getSnapshotStart = source.indexOf("getSnapshot:");
      const applyDraftStart = source.indexOf("applyDraft:");
      expect(getSnapshotStart, spec.file).toBeGreaterThan(-1);
      expect(applyDraftStart, spec.file).toBeGreaterThan(getSnapshotStart);
      const getSnapshotBlock = source.slice(getSnapshotStart, applyDraftStart);
      expect(getSnapshotBlock, `${spec.file} must not serialize password`).not.toMatch(/password/i);
    }
  });

  it("5 处列表/工作台面板均挂载 JgFormDraftListPanel 恢复与删除入口", () => {
    const entrySpecs: Array<{ file: string; formKeys: UserFormDraftFormKey[] }> = [
      { file: "pages/funds/CompanyPoolReceiptsPanel.vue", formKeys: ["company_pool_receipt"] },
      { file: "pages/funds/FundPrincipalReturns.vue", formKeys: ["principal_repayment_backfill"] },
      { file: "pages/funds/FundAccountsPage.vue", formKeys: ["offline_paid_backfill", "bank_fee"] },
      {
        file: "pages/contracts/ContractLegacyDebtOffsetListPage.vue",
        formKeys: ["contract_legacy_debt_offset"]
      },
      {
        file: "pages/loan-ledger/LoanLedgerPage.vue",
        formKeys: [
          "outbound_loan",
          "outbound_loan_backfill",
          "outbound_loan_repayment",
          "loan_bilateral_offset"
        ]
      }
    ];

    for (const entry of entrySpecs) {
      const source = readSrc(entry.file);
      expect(source, entry.file).toContain("JgFormDraftListPanel");
      expect(source, entry.file).toContain("buildUserFormDraftRoutePath");
      for (const formKey of entry.formKeys) {
        expect(source, `${entry.file} -> ${formKey}`).toContain(`form-key="${formKey}"`);
      }
    }
  });
});
