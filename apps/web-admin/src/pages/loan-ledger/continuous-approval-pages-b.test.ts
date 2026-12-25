import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { effectScope, nextTick, reactive, type Ref } from "vue";
import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const runtime = vi.hoisted(() => ({
  route: {
    params: { id: "rep-1" } as Record<string, string>,
    query: {} as Record<string, string>,
    fullPath: "/借款总台账/收回本金/rep-1?approvalQueue=1"
  },
  mounted: [] as Array<() => unknown>,
  routerPush: vi.fn(),
  routerReplace: vi.fn(),
  fetchRepaymentDetail: vi.fn(),
  confirmRepayment: vi.fn(),
  returnRepayment: vi.fn(),
  fetchProjects: vi.fn(),
  fetchSignedContracts: vi.fn(),
  fetchSignedSettlements: vi.fn(),
  fetchSignedOverview: vi.fn(),
  reviewSignedSettlement: vi.fn(),
  verifyUnlockPassword: vi.fn(),
  toastSuccess: vi.fn()
}));

vi.mock("vue", async (original) => ({
  ...(await original<typeof import("vue")>()),
  onMounted: (fn: () => unknown) => runtime.mounted.push(fn),
  useSSRContext: () => ({ modules: new Set<string>() })
}));

vi.mock("vue-router", async (original) => ({
  ...(await original<typeof import("vue-router")>()),
  useRoute: () => runtime.route,
  useRouter: () => ({
    push: runtime.routerPush,
    replace: runtime.routerReplace
  }),
  onBeforeRouteLeave: () => undefined,
  onBeforeRouteUpdate: () => undefined
}));

vi.mock("../../auth/auth.store", () => ({
  useAuthStore: () => ({
    user: reactive({
      id: "user-director-1",
      roleKeys: ["finance_director"],
      globalRoleKeys: ["finance_director"]
    }),
    verifyUnlockPassword: runtime.verifyUnlockPassword
  })
}));

vi.mock("../../lib/feedback-toast", () => ({
  toastSuccess: runtime.toastSuccess,
  toastError: vi.fn(),
  toastWarning: vi.fn()
}));

vi.mock("../../api/outbound-loan.api", async (original) => ({
  ...(await original<typeof import("../../api/outbound-loan.api")>()),
  fetchOutboundLoanRepaymentDetail: runtime.fetchRepaymentDetail,
  confirmOutboundLoanRepayment: runtime.confirmRepayment,
  returnOutboundLoanRepayment: runtime.returnRepayment
}));

vi.mock("../../api/core-flow-read.api", async (original) => ({
  ...(await original<typeof import("../../api/core-flow-read.api")>()),
  fetchProjects: runtime.fetchProjects,
  saveBlob: vi.fn()
}));

vi.mock("../../api/signed-contract-settlement.api", async (original) => ({
  ...(await original<typeof import("../../api/signed-contract-settlement.api")>()),
  fetchSignedSettlementContracts: runtime.fetchSignedContracts,
  fetchSignedSettlements: runtime.fetchSignedSettlements,
  fetchSignedSettlementOverview: runtime.fetchSignedOverview,
  reviewSignedSettlement: runtime.reviewSignedSettlement
}));

import { useContinuousApprovalStore } from "../../stores/continuous-approval.store";
import OutboundLoanApprovalPanel from "./components/OutboundLoanApprovalPanel.vue";
import OutboundLoanRepaymentDetailPage from "./OutboundLoanRepaymentDetailPage.vue";
import SignedContractSettlementPage from "../settlements/SignedContractSettlementPage.vue";

const readFromPages = (relativePath: string) =>
  readFileSync(resolve(__dirname, "..", relativePath), "utf8");

function makeRepaymentRecord(id: string) {
  return {
    id,
    code: `SHBJ-${id}`,
    revision: 1,
    status: "pending_review",
    statusLabel: "待财务主管复核",
    openingTreatment: "included_in_opening",
    openingTreatmentLabel: "已含期初",
    receiptChannel: "company",
    receiptChannelLabel: "对公户",
    scopeKey: "company:a",
    accountNameSnapshot: "甲公司基本户",
    externalChannelLabel: null,
    borrowerNameSnapshot: "张老板",
    borrowerKind: "person",
    amountYuan: "1000.00",
    currentAccountRegistrationId: "reg-1",
    evidenceFile: null,
    canConfirm: true,
    canReturn: true,
    canWithdraw: false,
    canResubmit: false,
    canCancel: false,
    canReverse: false,
    reversalBlockedReason: null
  };
}

describe("Wave 2B continuous approval integration (14 detail pages + 8 workbenches)", () => {
  let scope: ReturnType<typeof effectScope>;

  beforeEach(() => {
    setActiveStoreRegistry(createStoreRegistry());
    runtime.mounted.length = 0;
    runtime.route = reactive({
      params: { id: "rep-1" } as Record<string, string>,
      query: {} as Record<string, string>,
      fullPath: "/借款总台账/收回本金/rep-1?approvalQueue=1"
    });
    runtime.fetchRepaymentDetail.mockReset();
    runtime.confirmRepayment.mockReset();
    runtime.returnRepayment.mockReset();
    runtime.fetchProjects.mockReset();
    runtime.fetchSignedContracts.mockReset();
    runtime.fetchSignedSettlements.mockReset();
    runtime.fetchSignedOverview.mockReset();
    runtime.reviewSignedSettlement.mockReset();
    runtime.verifyUnlockPassword.mockReset();
    runtime.verifyUnlockPassword.mockResolvedValue(undefined);
    runtime.toastSuccess.mockReset();
    scope = effectScope();
  });

  afterEach(() => {
    scope.stop();
    vi.clearAllMocks();
  });

  it("OutboundLoanApprovalPanel resets opinions, plaintext password, dialogs, and flow when businessId or refreshKey changes", async () => {
    const props = reactive({
      businessType: "outbound_loan" as const,
      businessId: "loan-A",
      approvalInstanceId: "inst-A",
      refreshKey: "loan-A:pending:1",
      canApprove: true,
      canWithdraw: true,
      approvalDuties: [{ nodeIndex: 0, roleKeys: ["finance_director"] as const, requiresSelfPassword: true }],
      busy: false,
      error: ""
    });

    type PanelBindings = {
      form: {
        reason: string;
        selfReviewReason: string;
        confirmationPassword: string;
        withdrawReason: string;
      };
      localError: Ref<string>;
      rejectDialogVisible: Ref<boolean>;
      returnToPreviousDialogVisible: Ref<boolean>;
      withdrawDialogVisible: Ref<boolean>;
      latestApprovalFlow: Ref<unknown>;
    };

    const component = OutboundLoanApprovalPanel as unknown as {
      setup: (p: typeof props, ctx: { expose: () => void; emit: () => void }) => PanelBindings;
    };
    const bindings = scope.run(() => component.setup(props, { expose() {}, emit() {} }))!;

    bindings.form.reason = "A单审批意见";
    bindings.form.selfReviewReason = "A单自审说明";
    bindings.form.confirmationPassword = "secret-password-A";
    bindings.form.withdrawReason = "A单撤回原因";
    bindings.localError.value = "A单报错";
    bindings.rejectDialogVisible.value = true;
    bindings.returnToPreviousDialogVisible.value = true;
    bindings.withdrawDialogVisible.value = true;
    bindings.latestApprovalFlow.value = { canReturnToPrevious: true };

    props.businessId = "loan-B";
    await nextTick();

    expect(bindings.form.reason).toBe("");
    expect(bindings.form.selfReviewReason).toBe("");
    expect(bindings.form.confirmationPassword).toBe("");
    expect(bindings.form.withdrawReason).toBe("");
    expect(bindings.localError.value).toBe("");
    expect(bindings.rejectDialogVisible.value).toBe(false);
    expect(bindings.returnToPreviousDialogVisible.value).toBe(false);
    expect(bindings.withdrawDialogVisible.value).toBe(false);
    expect(bindings.latestApprovalFlow.value).toBeNull();

    // Same-record next step (refreshKey change) also clears inputs and closes dialogs
    bindings.form.reason = "同单第一棒意见";
    bindings.form.confirmationPassword = "secret-step-1";
    bindings.rejectDialogVisible.value = true;
    props.refreshKey = "loan-B:pending:2";
    await nextTick();

    expect(bindings.form.reason).toBe("");
    expect(bindings.form.confirmationPassword).toBe("");
    expect(bindings.rejectDialogVisible.value).toBe(false);
  });

  it("OutboundLoanRepaymentDetailPage reloads & clears state on route.params.id change, notifies store on confirm, and delegates 409 error to handleActionErrorAndCheckStolen", async () => {
    const rec1 = makeRepaymentRecord("rep-1");
    const rec2 = makeRepaymentRecord("rep-2");
    runtime.fetchRepaymentDetail.mockImplementation(async (id: string) =>
      id === "rep-2" ? rec2 : rec1
    );
    runtime.confirmRepayment.mockResolvedValue({ ...rec2, status: "confirmed", canConfirm: false });

    const store = useContinuousApprovalStore();
    const notifySpy = vi.spyOn(store, "notifyActionCompleted").mockResolvedValue(undefined);
    const stolenSpy = vi.spyOn(store, "handleActionErrorAndCheckStolen").mockResolvedValue({
      handledAsStolen: true,
      errorMessage: "该待办已被他人办理或撤回，已为您自动跳过"
    });

    type RepaymentBindings = {
      detail: Ref<ReturnType<typeof makeRepaymentRecord> | null>;
      confirmDialogVisible: Ref<boolean>;
      confirmForm: { reviewNote: string; confirmationPassword: string };
      actionError: Ref<string>;
      submitConfirm: () => Promise<void>;
    };

    const component = OutboundLoanRepaymentDetailPage as unknown as {
      setup: (p: object, ctx: { expose: () => void; emit: () => void }) => RepaymentBindings;
    };
    const bindings = scope.run(() => component.setup({}, { expose() {}, emit() {} }))!;
    for (const fn of runtime.mounted) {
      await fn();
    }
    expect(runtime.fetchRepaymentDetail).toHaveBeenCalledWith("rep-1");
    expect(bindings.detail.value?.id).toBe("rep-1");

    // Pollute transient dialog/form state on rep-1
    bindings.confirmDialogVisible.value = true;
    bindings.confirmForm.reviewNote = "rep-1 遗留复核意见";
    bindings.confirmForm.confirmationPassword = "rep-1-password";
    bindings.actionError.value = "rep-1 错误";

    // Switch route.params.id -> rep-2 (same-component reuse)
    runtime.route.params.id = "rep-2";
    runtime.route.fullPath = "/借款总台账/收回本金/rep-2?approvalQueue=1";
    await nextTick();
    await new Promise((r) => setTimeout(r, 0));

    expect(runtime.fetchRepaymentDetail).toHaveBeenCalledWith("rep-2");
    expect(bindings.detail.value?.id).toBe("rep-2");
    expect(bindings.confirmDialogVisible.value).toBe(false);
    expect(bindings.confirmForm.reviewNote).toBe("");
    expect(bindings.confirmForm.confirmationPassword).toBe("");
    expect(bindings.actionError.value).toBe("");

    // Confirm on rep-2 notifies continuous approval store
    bindings.confirmDialogVisible.value = true;
    bindings.confirmForm.reviewNote = "核对无误";
    await bindings.submitConfirm();

    expect(notifySpy).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "confirm",
        businessType: "outbound_loan_repayment",
        businessId: "rep-2"
      }),
      expect.objectContaining({ userId: "user-director-1" })
    );

    // 409 error delegates to handleActionErrorAndCheckStolen and closes dialog when handled
    bindings.detail.value = makeRepaymentRecord("rep-2");
    bindings.confirmDialogVisible.value = true;
    bindings.confirmForm.reviewNote = "再次复核";
    runtime.confirmRepayment.mockRejectedValueOnce(Object.assign(new Error("已被办理"), { status: 409 }));

    await bindings.submitConfirm();

    expect(stolenSpy).toHaveBeenCalledTimes(1);
    expect(bindings.confirmDialogVisible.value).toBe(false);
    expect(bindings.actionError.value).toBe("");
  });

  it("SignedContractSettlementPage switches active row on ?recordId= change and reports review completion", async () => {
    const rowA = {
      id: "scs-A",
      contractKind: "downstream",
      contractId: "c-A",
      number: "JS-001",
      amountYuan: "12000.00",
      state: "pending_review",
      revision: 1,
      attachments: [],
      canUpdate: false,
      canReview: true,
      selfReview: false,
      canReadAttachments: true
    };
    const rowB = {
      ...rowA,
      id: "scs-B",
      contractId: "c-B",
      number: "JS-002"
    };

    runtime.route.query = {
      projectId: "proj-1",
      contractId: "c-A",
      recordId: "scs-A",
      approvalQueue: "1"
    };
    runtime.route.fullPath = "/结算工作台/已签登记?projectId=proj-1&contractId=c-A&recordId=scs-A&approvalQueue=1";
    runtime.fetchProjects.mockResolvedValue([{ id: "proj-1", name: "测试项目" }]);
    runtime.fetchSignedContracts.mockResolvedValue([
      { kind: "downstream", id: "c-A", label: "合同A", relationship: "inside" },
      { kind: "downstream", id: "c-B", label: "合同B", relationship: "inside" }
    ]);
    runtime.fetchSignedSettlements.mockResolvedValue([rowA, rowB]);
    runtime.fetchSignedOverview.mockResolvedValue({
      party: "甲方",
      counterparty: "乙方",
      confirmedYuan: "0.00",
      canRegister: false
    });
    runtime.reviewSignedSettlement.mockResolvedValue({ ...rowB, state: "confirmed", canReview: false });

    const store = useContinuousApprovalStore();
    const notifySpy = vi.spyOn(store, "notifyActionCompleted").mockResolvedValue(undefined);

    type SettlementBindings = {
      selected: Ref<typeof rowA | undefined>;
      openReviewConfirm: (decision: "confirm" | "return") => void;
      confirmReview: (values: { reason: string; password: string }) => Promise<void>;
    };

    const component = SignedContractSettlementPage as unknown as {
      setup: (p: object, ctx: { expose: () => void; emit: () => void }) => SettlementBindings;
    };
    const bindings = scope.run(() => component.setup({}, { expose() {}, emit() {} }))!;
    for (const fn of runtime.mounted) {
      await fn();
    }
    expect(bindings.selected.value?.id).toBe("scs-A");

    // Continuous approval switches ?recordId=scs-A -> ?recordId=scs-B
    runtime.route.query = {
      projectId: "proj-1",
      contractId: "c-B",
      recordId: "scs-B",
      approvalQueue: "1"
    };
    runtime.route.fullPath = "/结算工作台/已签登记?projectId=proj-1&contractId=c-B&recordId=scs-B&approvalQueue=1";
    await nextTick();
    await new Promise((r) => setTimeout(r, 0));

    expect(bindings.selected.value?.id).toBe("scs-B");

    // Complete review -> notifies continuous approval store
    bindings.openReviewConfirm("confirm");
    await bindings.confirmReview({ reason: "", password: "ok-password" });

    expect(notifySpy).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "confirm",
        businessType: "signed_contract_settlement",
        businessId: "scs-B"
      }),
      expect.objectContaining({ userId: "user-director-1" })
    );
  });

  it("all 10 P0 detail pages watch route.params.id, reset transient state, notify continuous approval, and check stolen errors", () => {
    const tenDetailPages = [
      { file: "loan-ledger/OutboundLoanRepaymentDetailPage.vue", businessType: "outbound_loan_repayment" },
      { file: "loan-ledger/LoanBilateralOffsetDetailPage.vue", businessType: "loan_bilateral_offset" },
      { file: "funds/FundCashReturnDetailPage.vue", businessType: "project_cash_return" },
      { file: "funds/FundAdvanceDetailPage.vue", businessType: "fund_advance_receipt" },
      { file: "funds/NonOperatingIncomeDetailPage.vue", businessType: "non_operating_income" },
      { file: "funds/CompanyPoolReceiptDetailPage.vue", businessType: "company_pool_receipt" },
      { file: "funds/PrincipalRepaymentBackfillDetailPage.vue", businessType: "principal_repayment_backfill" },
      { file: "funds/BankFeeDetailPage.vue", businessType: "bank_fee_registration" },
      { file: "funds/OfflinePaidBackfillDetailPage.vue", businessType: "offline_paid_backfill" },
      { file: "contracts/ContractLegacyDebtOffsetDetailPage.vue", businessType: "contract_legacy_debt_offset" }
    ];

    for (const page of tenDetailPages) {
      const source = readFromPages(page.file);
      expect(source, `${page.file} should watch route.params.id`).toContain("() => route.params.id");
      expect(source, `${page.file} should reset transient state`).toContain("resetTransientState");
      expect(source, `${page.file} should notify continuous approval`).toContain("notifyActionCompleted");
      expect(source, `${page.file} should check stolen errors`).toContain("handleActionErrorAndCheckStolen");
      expect(source, `${page.file} should pass businessType`).toContain(`businessType: "${page.businessType}"`);
    }
  });

  it("loan detail, backfill, and principal return pages bind keys, clear transient state, and report completion excluding withdraw", () => {
    const loanDetail = readFromPages("loan-ledger/OutboundLoanDetailPage.vue");
    expect(loanDetail).toContain(':key="detail.id"');
    expect(loanDetail).toContain('payload.action !== "withdraw"');
    expect(loanDetail).toContain("notifyActionCompleted");
    expect(loanDetail).toContain("handleActionErrorAndCheckStolen");

    const writeOffDetail = readFromPages("loan-ledger/OutboundLoanWriteOffDetailPage.vue");
    expect(writeOffDetail).toContain(':key="detail.id"');
    expect(writeOffDetail).toContain('payload.action !== "withdraw"');
    expect(writeOffDetail).toContain("notifyActionCompleted");
    expect(writeOffDetail).toContain("handleActionErrorAndCheckStolen");

    const backfillDetail = readFromPages("loan-ledger/OutboundLoanBackfillDetailPage.vue");
    expect(backfillDetail).toContain("resetTransientState");
    expect(backfillDetail).toContain("notifyActionCompleted");
    expect(backfillDetail).toContain("handleActionErrorAndCheckStolen");

    const principalDetail = readFromPages("funds/FundPrincipalReturnDetailPage.vue");
    expect(principalDetail).toContain("watch(applicationId");
    expect(principalDetail).toContain("canReturnToPrevious.value = false");

    const principalReturns = readFromPages("funds/FundPrincipalReturns.vue");
    expect(principalReturns).toContain('businessType: "registered_principal_return"');
    expect(principalReturns).toContain("notifyActionCompleted");
    expect(principalReturns).toContain("handleActionErrorAndCheckStolen");
  });

  it("all 8 workbench pages (+ transfer & handover panels) watch deep-link route params and report completion", () => {
    const workbenches = [
      { file: "fund-executions/FundExecutionWorkbenchPage.vue", businessType: "fund_execution_case" },
      { file: "projects/HistoryExpensePage.vue", businessType: "company_history_expense_batch" },
      { file: "clearing/ClearingWorkbenchPage.vue", businessType: "clearing_event" },
      { file: "necessary-expense-reserves/NecessaryExpenseReserveWorkbenchPage.vue", businessType: "necessary_expense_reserve" },
      { file: "project-fund-disputes/ProjectFundDisputeWorkbenchPage.vue", businessType: "project_fund_dispute" },
      { file: "fund-movements/CompanyTransferPage.vue", businessType: "company_transfer" },
      { file: "settlements/SignedContractSettlementPage.vue", businessType: "signed_contract_settlement" },
      { file: "funds/FundAccountsPage.vue", businessType: "fund_account_balance_registration" },
      { file: "funds/FundAccountTransfers.vue", businessType: "registered_fund_transfer" },
      { file: "funds/PublicCashHandoverPanel.vue", businessType: "public_cash_handover" }
    ];

    for (const wb of workbenches) {
      const source = readFromPages(wb.file);
      expect(source, `${wb.file} should notify continuous approval`).toContain("notifyActionCompleted");
      expect(source, `${wb.file} should check stolen errors`).toContain("handleActionErrorAndCheckStolen");
      expect(source, `${wb.file} should include businessType`).toContain(`"${wb.businessType}"`);
    }
  });
});
