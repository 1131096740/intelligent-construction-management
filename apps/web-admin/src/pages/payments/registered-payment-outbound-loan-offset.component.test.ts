import { effectScope, reactive } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import Panel from "./RegisteredPaymentExecutionPanel.vue";
import type {
  PaymentOutboundLoanOffsetCandidate,
  PaymentOutboundLoanOffsetOptionsReadModel,
  RecordedPaymentItem
} from "../../api/registered-payment-execution.api";
import {
  CROSS_COMPANY_INTER_ENTITY_NOTICE,
  CROSS_PARTY_DIRECTOR_ONLY_NOTICE,
  buildLoanLedgerLink,
  computeContractOffsetBreakdown,
  formatCounterpartyDisplayName,
  formatOffsetStatusBadge,
  resolveCrossCompanyOriginSummary,
  validateOutboundLoanOffsetForm
} from "./payment-outbound-loan-offset.helpers";

const runtime = vi.hoisted(() => ({
  record: vi.fn(),
  fetch: vi.fn(),
  query: vi.fn(),
  proof: vi.fn(),
  options: vi.fn(),
  offsetOptions: vi.fn(),
  recordedItems: vi.fn(),
  workItems: vi.fn(),
  funds: vi.fn(),
  uploadPrivateFile: vi.fn(),
  getDownloadCap: vi.fn(),
  downloadPrivateFile: vi.fn(),
  openRouteInNewTab: vi.fn(),
  user: { id: "user-1", globalRoleKeys: ["finance_staff"] as string[] },
  mounted: [] as Array<() => unknown>
}));

vi.mock("vue", async (original) => ({
  ...(await original<typeof import("vue")>()),
  onMounted: (fn: () => unknown) => runtime.mounted.push(fn),
  onBeforeUnmount: () => undefined,
  useSSRContext: () => ({ modules: new Set<string>() })
}));
vi.mock("vue-router", async (original) => ({
  ...(await original<typeof import("vue-router")>()),
  useRoute: () => ({ fullPath: "/payments/pay-1" }),
  useRouter: () => ({ resolve: (to: string) => ({ href: to }) })
}));
vi.mock("../../auth/auth.store", () => ({ useAuthStore: () => ({ user: runtime.user }) }));
vi.mock("../../api/api-fetch", () => ({ apiFetch: runtime.fetch }));
vi.mock("../../api/registered-payment-execution.api", async (original) => ({
  ...(await original<typeof import("../../api/registered-payment-execution.api")>()),
  recordRegisteredPayment: runtime.record,
  fetchRegisteredPaymentResult: runtime.query,
  verifyRegisteredPaymentRecovery: runtime.proof,
  fetchRegisteredPaymentOptions: runtime.options,
  fetchPaymentOutboundLoanOffsetOptions: runtime.offsetOptions,
  fetchRecordedPaymentItems: runtime.recordedItems,
  fetchRegisteredPaymentWorkItems: runtime.workItems
}));
vi.mock("../../api/fund-account.api", async (original) => ({
  ...(await original<typeof import("../../api/fund-account.api")>()),
  fetchFundAccounts: runtime.funds
}));
vi.mock("../../api/private-file.api", async (original) => ({
  ...(await original<typeof import("../../api/private-file.api")>()),
  getPrivateFileDownloadTicketCapability: runtime.getDownloadCap,
  downloadPrivateFileByTicket: runtime.downloadPrivateFile
}));
vi.mock("../../api/outbound-loan.api", async (original) => ({
  ...(await original<typeof import("../../api/outbound-loan.api")>()),
  uploadOutboundLoanRepaymentEvidenceFile: runtime.uploadPrivateFile
}));
vi.mock("../../lib/new-tab-navigation", () => ({
  openRouteInNewTab: runtime.openRouteInNewTab
}));
vi.mock("../../lib/image-compression", () => ({
  smartCompressImage: async (file: File) => ({ file, summaryText: "" })
}));

runtime.user = reactive(runtime.user);

const samePartyCandidate: PaymentOutboundLoanOffsetCandidate = {
  counterpartyKey: "other:恒泰劳务",
  borrowerKind: "other",
  borrowerName: "恒泰劳务",
  borrowerBusinessPartyId: "bp-1",
  borrowerUserId: null,
  isSamePartyMatch: true,
  matchBasis: "normalized_name",
  netRemainingPrincipalYuan: "5000.0000",
  maxOffsetCents: "500000",
  totalPrincipalYuan: "5000.0000",
  totalConfirmedRepaymentYuan: "0.0000",
  totalConfirmedContractOffsetYuan: "0.0000",
  totalConfirmedBilateralOffsetYuan: "0.0000",
  totalConfirmedWriteOffYuan: "0.0000",
  excessReceivedYuan: "0.0000",
  overdueOriginCount: 1,
  maxOverdueDays: 12,
  overdueAmountYuan: "3000.0000",
  origins: [
    {
      originKind: "backfill_loan",
      originId: "loan-1",
      loanId: "loan-1",
      code: "OL-001",
      projectId: "proj-1",
      projectName: "示范项目",
      occurredOn: "2026-10-01",
      fundingChannel: "company",
      sourceCompanyEntityId: "comp-a",
      sourceCompanyEntityName: "甲公司",
      remainingPrincipalYuan: "3000.0000",
      willCreateInterEntityDebt: true
    },
    {
      originKind: "backfill_loan",
      originId: "loan-2",
      loanId: "loan-2",
      code: "OL-002",
      projectId: null,
      projectName: null,
      occurredOn: "2026-10-05",
      fundingChannel: "public_cash",
      sourceCompanyEntityId: null,
      sourceCompanyEntityName: null,
      remainingPrincipalYuan: "2000.0000",
      willCreateInterEntityDebt: false
    }
  ]
};

const crossPartyCandidate: PaymentOutboundLoanOffsetCandidate = {
  counterpartyKey: "person:王包工",
  borrowerKind: "person",
  borrowerName: "王包工",
  borrowerBusinessPartyId: null,
  borrowerUserId: null,
  isSamePartyMatch: false,
  matchBasis: null,
  netRemainingPrincipalYuan: "1500.0000",
  maxOffsetCents: "150000",
  totalPrincipalYuan: "1500.0000",
  totalConfirmedRepaymentYuan: "0.0000",
  totalConfirmedContractOffsetYuan: "0.0000",
  totalConfirmedBilateralOffsetYuan: "0.0000",
  totalConfirmedWriteOffYuan: "0.0000",
  excessReceivedYuan: "0.0000",
  overdueOriginCount: 0,
  maxOverdueDays: 0,
  overdueAmountYuan: "0.0000",
  origins: [
    {
      originKind: "backfill_loan",
      originId: "loan-3",
      loanId: "loan-3",
      code: "OL-003",
      projectId: "proj-1",
      projectName: "示范项目",
      occurredOn: "2026-10-10",
      fundingChannel: "company",
      sourceCompanyEntityId: "comp-b",
      sourceCompanyEntityName: "乙公司",
      remainingPrincipalYuan: "1500.0000",
      willCreateInterEntityDebt: false
    }
  ]
};

function makeOffsetOptions(canConfirmCrossPartyOffset: boolean): PaymentOutboundLoanOffsetOptionsReadModel {
  return {
    paymentRequestId: "pay-1",
    code: "FK-2026-001",
    projectId: "proj-1",
    debtorCompanyEntityId: "comp-b",
    debtorCompanyName: "乙公司",
    remainingPayableCents: "600000",
    contractCounterparty: {
      name: "恒泰劳务",
      normalizedName: "恒泰劳务",
      businessPartyId: "bp-1"
    },
    canReadCrossPartyBorrowers: true,
    canConfirmCrossPartyOffset,
    samePartyMatches: [samePartyCandidate],
    crossPartyCandidates: [crossPartyCandidate],
    candidates: [samePartyCandidate, crossPartyCandidate]
  };
}

type Ref<T> = { value: T };
type PanelBindings = {
  open: (item: unknown) => Promise<void>;
  load: () => Promise<void>;
  prepare: () => void;
  submit: () => Promise<void>;
  handleUploadCrossPartyEvidence: (file: File) => Promise<void>;
  handleDownloadCrossPartyEvidence: (fileId: string) => Promise<void>;
  openLoanLedger: (counterpartyKey?: string) => void;
  recordedOffsetFor: (item: RecordedPaymentItem) => unknown;
  recordedIntercompanyFor: (item: RecordedPaymentItem) => unknown[];
  error: Ref<string>;
  resultMessage: Ref<string>;
  confirmation: Ref<boolean>;
  frozenCommand: Ref<Record<string, unknown> | null>;
  offsetOptions: Ref<PaymentOutboundLoanOffsetOptionsReadModel | null>;
  isZeroCashFullOffset: Ref<boolean>;
  crossPartyBlockedForCurrentRole: Ref<boolean>;
  selectedCrossCompanySummary: Ref<{ hasCrossCompany: boolean; creditorNames: string[]; hasPublicCash: boolean }>;
  openingTreatmentDateLock: Ref<"included" | "not_included" | null>;
  showZeroBalanceSources: Ref<boolean>;
  hiddenZeroBalanceSourceCount: Ref<number>;
  visibleAllocationSources: Ref<Array<{ id: string }>>;
  allocations: Record<string, string>;
  form: {
    amountYuan: string;
    bankFeeYuan: string;
    paidAt: string;
    scopeKey: string;
    treatment: string;
    reason: string;
    evidence: string;
    directorProxyReason: string;
    password: string;
    idempotencyKey: string;
    offsetEnabled: boolean;
    offsetCounterpartyKey: string;
    offsetAmountYuan: string;
    offsetNote: string;
    offsetCrossPartyBasis: string;
    offsetCrossPartyEvidenceFileId: string;
    offsetCrossPartyEvidenceFileName: string;
    offsetCrossPartyPassword: string;
  };
};

function setupPanel(paymentReference = "pay-1") {
  const scope = effectScope();
  const result = scope.run(() =>
    (Panel as unknown as {
      setup: (p: { paymentReference?: string }, c: { expose: () => void; emit: () => void }) => PanelBindings;
    }).setup({ paymentReference }, { expose() {}, emit() {} })
  );
  if (!result) throw new Error("panel setup failed");
  return { result, scope };
}

function stubStorage(values = new Map<string, string>()) {
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => values.get(k) ?? null,
    setItem: (k: string, v: string) => {
      values.set(k, v);
    },
    removeItem: (k: string) => {
      values.delete(k);
    }
  });
  vi.stubGlobal("sessionStorage", {
    getItem: () => null,
    setItem: () => undefined,
    removeItem: () => undefined
  });
  vi.stubGlobal("navigator", {
    locks: {
      request: async (_name: string, _opts: unknown, cb: () => unknown) => cb()
    }
  });
  return values;
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("合同实付抵扣对外出借前端纯逻辑与组件交互", () => {
  beforeEach(() => {
    runtime.user.id = "user-1";
    runtime.user.globalRoleKeys = ["finance_staff"];
    runtime.record.mockReset();
    runtime.fetch.mockReset();
    runtime.query.mockReset();
    runtime.proof.mockReset();
    runtime.options.mockReset();
    runtime.offsetOptions.mockReset();
    runtime.recordedItems.mockReset();
    runtime.workItems.mockReset();
    runtime.funds.mockReset();
    runtime.uploadPrivateFile.mockReset();
    runtime.getDownloadCap.mockReset();
    runtime.downloadPrivateFile.mockReset();
    runtime.openRouteInNewTab.mockReset();
    runtime.mounted.length = 0;

    runtime.options.mockResolvedValue({
      paymentId: "pay-1",
      code: "FK-2026-001",
      projectId: "proj-1",
      paidAmountCents: "0",
      remainingAmountCents: "600000",
      expectedPaymentUpdatedAt: "2026-12-15T00:00:00.000Z",
      canRegisterPayment: true,
      contractHistoryBasis: { required: false, fingerprint: "", records: [] },
      accounts: [
        {
          scopeKey: "company:comp-b",
          name: "乙公司",
          eligible: true,
          reason: null,
          currentRegistrationId: "reg-b"
        }
      ]
    });
    runtime.funds.mockResolvedValue({
      accounts: [
        {
          scopeKey: "company:comp-b",
          kind: "company",
          name: "乙公司",
          currentRegistrationId: "reg-b",
          balanceYuan: "50000.00",
          asOfDate: "2026-12-10",
          sources: [
            {
              id: "batch-1",
              sourceName: "工程回款",
              projectStatus: "project",
              projectId: "proj-1",
              amountYuan: "50000.00",
              pendingAllocation: false
            }
          ]
        }
      ],
      projects: [{ id: "proj-1", name: "示范项目" }],
      notice: ""
    });
    runtime.workItems.mockResolvedValue({ items: [], total: 0 });
    runtime.recordedItems.mockResolvedValue({ items: [], total: 0 });
  });

  it("纯函数准确计算公式、跨公司往来识别与状态格式化", () => {
    const breakdown = computeContractOffsetBreakdown({
      enabled: true,
      cashAmountYuan: "1500.00",
      offsetAmountYuan: "2500.00",
      selectedCandidate: samePartyCandidate,
      remainingPayableCents: "600000"
    });
    expect(breakdown.cashPaidCents).toBe(150000n);
    expect(breakdown.offsetAmountCents).toBe(250000n);
    expect(breakdown.totalSettlementCents).toBe(400000n);
    expect(breakdown.isZeroCashFullOffset).toBe(false);
    expect(breakdown.exceedsBorrowerRemaining).toBe(false);
    expect(breakdown.exceedsContractRemaining).toBe(false);

    const zeroCash = computeContractOffsetBreakdown({
      enabled: true,
      cashAmountYuan: "0",
      offsetAmountYuan: "1500.00",
      selectedCandidate: samePartyCandidate,
      remainingPayableCents: "600000"
    });
    expect(zeroCash.isZeroCashFullOffset).toBe(true);
    expect(zeroCash.totalSettlementCents).toBe(150000n);

    const crossCompany = resolveCrossCompanyOriginSummary(samePartyCandidate);
    expect(crossCompany.hasCrossCompany).toBe(true);
    expect(crossCompany.creditorNames).toEqual(["甲公司"]);
    expect(crossCompany.hasPublicCash).toBe(true);

    expect(formatCounterpartyDisplayName(null, "person:王包工")).toBe("王包工");
    expect(formatOffsetStatusBadge("reversed")).toEqual({ label: "已冲销", theme: "danger" });
    expect(buildLoanLedgerLink("person:王包工")).toBe("/借款总台账?counterpartyKey=person%3A%E7%8E%8B%E5%8C%85%E5%B7%A5");
    expect(CROSS_COMPANY_INTER_ENTITY_NOTICE).toContain("跨公司抵扣");

    expect(
      validateOutboundLoanOffsetForm({
        enabled: true,
        cashAmountYuan: "1000",
        offsetAmountYuan: "5000.01",
        offsetNote: "超额",
        crossPartyBasis: "",
        crossPartyConfirmationPassword: "",
        selectedCandidate: samePartyCandidate,
        remainingPayableCents: "900000",
        canConfirmCrossParty: false,
        canExecuteZeroCashOffset: true
      })
    ).toContain("超过所选借款人当前净待还本金");
  });

  it("同名混合抵扣：自动优先选中同名借款人，来源分摊按现金部分校验，提交总额=现金+抵扣且带跨公司提示", async () => {
    const store = stubStorage();
    runtime.offsetOptions.mockResolvedValue(makeOffsetOptions(false));
    runtime.record.mockResolvedValue({
      id: "exec-mixed",
      idempotencyKey: "11111111-1111-4111-8111-111111111111",
      paymentRequestId: "pay-1",
      amountCents: "400000",
      paidAt: "2026-12-15T00:00:00.000Z"
    });

    const { result: panel, scope } = setupPanel();
    await panel.open({ paymentId: "pay-1" });
    await flush();

    expect(panel.offsetOptions.value?.samePartyMatches[0]?.counterpartyKey).toBe("other:恒泰劳务");
    panel.form.offsetEnabled = true;
    await flush();
    expect(panel.form.offsetCounterpartyKey).toBe("other:恒泰劳务");
    expect(panel.selectedCrossCompanySummary.value.hasCrossCompany).toBe(true);

    panel.form.idempotencyKey = "11111111-1111-4111-8111-111111111111";
    panel.form.amountYuan = "1500.00";
    panel.form.offsetAmountYuan = "2500.00";
    panel.form.offsetNote = "抵扣恒泰劳务前期借款 2500 元";
    panel.form.paidAt = "2026-12-15";
    panel.form.scopeKey = "company:comp-b";
    panel.form.treatment = "not_included";
    panel.form.reason = "期初后混合实付";
    panel.form.evidence = "回单 HT-001";
    panel.form.bankFeeYuan = "10.00";
    panel.allocations["batch-1"] = "1500.00";
    panel.form.password = "cashier-secret";

    panel.prepare();
    expect(panel.error.value).toBe("");
    expect(panel.confirmation.value).toBe(true);
    expect(panel.frozenCommand.value).toMatchObject({
      amountCents: "400000",
      scopeKey: "company:comp-b",
      bankFeeCents: "1000",
      sourceAllocations: [{ sourceBatchId: "batch-1", amountCents: "150000" }],
      outboundLoanOffset: {
        counterpartyKey: "other:恒泰劳务",
        offsetAmountCents: "250000",
        offsetAmountYuan: "2500.00",
        offsetNote: "抵扣恒泰劳务前期借款 2500 元"
      }
    });

    await panel.submit();
    expect(runtime.record).toHaveBeenCalledTimes(1);
    expect(JSON.stringify([...store.values()])).not.toContain("cashier-secret");
    scope.stop();
    vi.unstubAllGlobals();
  });

  it("0 元现金全额抵扣：自动跳过账户/来源分摊/银行手续费，按全额抵扣入参提交", async () => {
    const store = stubStorage();
    runtime.offsetOptions.mockResolvedValue(makeOffsetOptions(false));
    runtime.record.mockResolvedValue({
      id: "exec-zero",
      idempotencyKey: "22222222-2222-4222-8222-222222222222",
      paymentRequestId: "pay-1",
      amountCents: "150000",
      paidAt: "2026-12-15T00:00:00.000Z"
    });

    const { result: panel, scope } = setupPanel();
    await panel.open({ paymentId: "pay-1" });
    await flush();

    panel.form.idempotencyKey = "22222222-2222-4222-8222-222222222222";
    panel.form.offsetEnabled = true;
    panel.form.offsetCounterpartyKey = "other:恒泰劳务";
    panel.form.amountYuan = "0";
    panel.form.offsetAmountYuan = "1500.00";
    panel.form.offsetNote = "全额抵扣实打 0 元";
    panel.form.paidAt = "2026-12-15";
    panel.form.password = "cashier-secret";
    await flush();

    expect(panel.isZeroCashFullOffset.value).toBe(true);
    panel.prepare();
    expect(panel.error.value).toBe("");
    expect(panel.confirmation.value).toBe(true);
    expect(panel.frozenCommand.value).toEqual({
      idempotencyKey: "22222222-2222-4222-8222-222222222222",
      expectedPaymentUpdatedAt: "2026-12-15T00:00:00.000Z",
      amountCents: "150000",
      paidAt: "2026-12-15",
      outboundLoanOffset: {
        counterpartyKey: "other:恒泰劳务",
        offsetAmountCents: "150000",
        offsetAmountYuan: "1500.00",
        offsetNote: "全额抵扣实打 0 元"
      },
      confirmationPassword: "cashier-secret"
    });

    await panel.submit();
    expect(runtime.record).toHaveBeenCalledTimes(1);
    expect(panel.resultMessage.value).toContain("全额抵扣实付已登记");
    expect(JSON.stringify([...store.values()])).not.toContain("cashier-secret");
    scope.stop();
    vi.unstubAllGlobals();
  });

  it("跨名抵扣把关：出纳被拦截并提示财务主管办理；财务主管上传确认单并输入密码一步提交且不落盘密码", async () => {
    const store = stubStorage();

    // 1. Cashier blocked on cross-party borrower
    runtime.user.globalRoleKeys = ["finance_staff"];
    runtime.offsetOptions.mockResolvedValue(makeOffsetOptions(false));
    const cashier = setupPanel();
    await cashier.result.open({ paymentId: "pay-1" });
    await flush();

    cashier.result.form.offsetEnabled = true;
    cashier.result.form.offsetCounterpartyKey = "person:王包工";
    cashier.result.form.amountYuan = "0";
    cashier.result.form.offsetAmountYuan = "1000.00";
    cashier.result.form.offsetNote = "出纳尝试跨名抵扣";
    cashier.result.form.paidAt = "2026-12-15";
    cashier.result.form.password = "cashier-pw";
    await flush();

    expect(cashier.result.crossPartyBlockedForCurrentRole.value).toBe(true);
    cashier.result.prepare();
    expect(cashier.result.error.value).toContain(CROSS_PARTY_DIRECTOR_ONLY_NOTICE);
    expect(cashier.result.confirmation.value).toBe(false);
    cashier.scope.stop();

    // 2. Finance director uploads evidence with capability check & confirms cross-party with password
    runtime.user.globalRoleKeys = ["finance_director"];
    runtime.offsetOptions.mockResolvedValue(makeOffsetOptions(true));
    runtime.uploadPrivateFile.mockResolvedValue({
      id: "file-cross-confirm",
      originalName: "三方确认单.pdf"
    });
    runtime.record.mockResolvedValue({
      id: "exec-cross",
      idempotencyKey: "33333333-3333-4333-8333-333333333333",
      paymentRequestId: "pay-1",
      amountCents: "100000",
      paidAt: "2026-12-15T00:00:00.000Z"
    });

    const director = setupPanel();
    await director.result.open({ paymentId: "pay-1" });
    await flush();

    director.result.form.idempotencyKey = "33333333-3333-4333-8333-333333333333";
    director.result.form.offsetEnabled = true;
    director.result.form.offsetCounterpartyKey = "person:王包工";
    director.result.form.amountYuan = "0";
    director.result.form.offsetAmountYuan = "1000.00";
    director.result.form.offsetNote = "财务主管确认跨名抵扣包工头借款";
    director.result.form.offsetCrossPartyBasis = "王包工与恒泰劳务三方签字确认代扣";
    director.result.form.paidAt = "2026-12-15";

    const fakeFile = new File(["pdf"], "三方确认单.pdf", { type: "application/pdf" });
    await director.result.handleUploadCrossPartyEvidence(fakeFile);
    expect(runtime.uploadPrivateFile).toHaveBeenCalledTimes(1);
    expect(director.result.form.offsetCrossPartyEvidenceFileId).toBe("file-cross-confirm");

    // Missing director confirmation password -> rejected locally
    director.result.prepare();
    expect(director.result.error.value).toContain("登录密码");
    expect(director.result.confirmation.value).toBe(false);

    // Provide director password -> atomic one-step submission
    director.result.form.offsetCrossPartyPassword = "director-secret-pw";
    director.result.prepare();
    expect(director.result.error.value).toBe("");
    expect(director.result.confirmation.value).toBe(true);
    expect(director.result.frozenCommand.value).toMatchObject({
      amountCents: "100000",
      confirmationPassword: "director-secret-pw",
      outboundLoanOffset: {
        counterpartyKey: "person:王包工",
        offsetAmountCents: "100000",
        crossPartyBasis: "王包工与恒泰劳务三方签字确认代扣",
        crossPartyEvidenceFileId: "file-cross-confirm",
        confirmationPassword: "director-secret-pw"
      }
    });

    await director.result.submit();
    expect(runtime.record).toHaveBeenCalledTimes(1);
    expect(JSON.stringify([...store.values()])).not.toContain("director-secret-pw");
    director.scope.stop();
    vi.unstubAllGlobals();
  });

  it("已登记实付列表回填抵扣明细并遵循 *WithCapability 下载跨名依据附件与跳转借款总台账", async () => {
    stubStorage();
    const recordedItem: RecordedPaymentItem = {
      executionId: "exec-1",
      paymentId: "pay-1",
      code: "FK-2026-001",
      projectId: "proj-1",
      amountCents: "400000",
      paidAt: "2026-12-15",
      registeredByName: "财务主管",
      actualPayerName: "乙公司",
      voucherPending: false,
      canSupplementVoucher: false,
      resultKey: "44444444-4444-4444-8444-444444444444"
    };
    runtime.recordedItems.mockResolvedValue({ items: [recordedItem], total: 1 });
    runtime.query.mockResolvedValue({
      status: "recorded",
      execution: {
        executionId: "exec-1",
        paymentId: "pay-1",
        amountCents: "400000",
        paidAt: "2026-12-15",
        voucherPending: false
      },
      outboundLoanOffset: {
        id: "off-1",
        code: "OLO-2026-001",
        counterpartyKey: "person:王包工",
        borrowerNameSnapshot: "王包工",
        status: "reversed",
        isCrossParty: true,
        cashPaidCents: "150000",
        offsetAmountCents: "250000",
        offsetAmountYuan: "2500.0000",
        crossPartyBasis: "三方书面确认",
        crossPartyEvidenceFileId: "file-cross-1"
      },
      intercompany: [
        {
          entryId: "ier-1",
          entryKind: "outbound_loan_offset",
          amountCents: "250000",
          voucherPending: false
        }
      ]
    });
    runtime.getDownloadCap.mockResolvedValue({
      availableActions: ["create_private_file_download_ticket"],
      action: { key: "create_private_file_download_ticket", enabled: true }
    });
    runtime.downloadPrivateFile.mockResolvedValue(undefined);

    const { result: panel, scope } = setupPanel("pay-1");
    await panel.load();
    await flush();

    expect(panel.recordedOffsetFor(recordedItem)).toMatchObject({
      code: "OLO-2026-001",
      status: "reversed",
      isCrossParty: true,
      cashPaidCents: "150000",
      offsetAmountCents: "250000"
    });
    expect(panel.recordedIntercompanyFor(recordedItem)).toHaveLength(1);

    await panel.handleDownloadCrossPartyEvidence("file-cross-1");
    expect(runtime.getDownloadCap).toHaveBeenCalledWith("file-cross-1");
    expect(runtime.downloadPrivateFile).toHaveBeenCalledWith("file-cross-1", {});

    panel.openLoanLedger("person:王包工");
    expect(runtime.openRouteInNewTab).toHaveBeenCalledWith(
      expect.anything(),
      "/借款总台账?counterpartyKey=person%3A%E7%8E%8B%E5%8C%85%E5%B7%A5"
    );

    // Structural check for *WithCapability naming & UI governance
    const panelSource = readFileSync(
      new URL("./RegisteredPaymentExecutionPanel.vue", import.meta.url),
      "utf8"
    );
    expect(panelSource).toContain("uploadCrossPartyOffsetEvidenceWithCapability");
    expect(panelSource).toContain("downloadCrossPartyOffsetEvidenceWithCapability");
    expect(panelSource).toContain("PaymentOutboundLoanOffsetSection");
    expect(panelSource).toContain("PaymentExecutionOffsetSummary");

    scope.stop();
    vi.unstubAllGlobals();
  });

  it("P0-4 & P1: 三态日期自动锁定（晚于核对日免填期初原因/依据、早于核对日锁死已含期初）并默认隐藏 0 余额历史批次", async () => {
    const store = stubStorage();
    runtime.funds.mockResolvedValue({
      accounts: [
        {
          scopeKey: "company:comp-b",
          kind: "company",
          name: "乙公司",
          currentRegistrationId: "reg-b",
          balanceYuan: "50000.00",
          asOfDate: "2026-12-10",
          sources: [
            {
              id: "batch-active",
              sourceName: "工程回款",
              projectStatus: "project",
              projectId: "proj-1",
              amountYuan: "50000.00",
              pendingAllocation: false
            },
            {
              id: "batch-zero",
              sourceName: "已用尽历史批次",
              projectStatus: "project",
              projectId: "proj-1",
              amountYuan: "0.0000",
              pendingAllocation: false
            }
          ]
        }
      ],
      projects: [{ id: "proj-1", name: "示范项目" }],
      notice: ""
    });

    const { result: panel, scope } = setupPanel();
    await panel.open({ paymentId: "pay-1" });
    await flush();

    panel.form.scopeKey = "company:comp-b";
    panel.form.idempotencyKey = "99999999-9999-4999-8999-999999999999";
    panel.form.amountYuan = "1000.00";
    panel.allocations["batch-active"] = "1000.00";
    panel.form.password = "cashier-secret";
    await flush();

    // 1. Default hides 0-balance historical batch
    expect(panel.hiddenZeroBalanceSourceCount.value).toBe(1);
    expect(panel.visibleAllocationSources.value.map((s) => s.id)).toEqual(["batch-active"]);
    panel.showZeroBalanceSources.value = true;
    await flush();
    expect(panel.visibleAllocationSources.value.map((s) => s.id)).toEqual(["batch-active", "batch-zero"]);

    // 2. paidAt > asOfDate (2026-12-15 > 2026-12-10) locks not_included and requires NO openingReason/openingEvidence
    panel.form.paidAt = "2026-12-15";
    panel.form.reason = "";
    panel.form.evidence = "";
    await flush();
    expect(panel.openingTreatmentDateLock.value).toBe("not_included");
    expect(panel.form.treatment).toBe("not_included");
    panel.prepare();
    expect(panel.error.value).toBe("");
    expect(panel.confirmation.value).toBe(true);
    expect(panel.frozenCommand.value?.openingReason ?? "").toBe("");
    expect(panel.frozenCommand.value?.openingEvidence ?? "").toBe("");

    // 3. paidAt < asOfDate (2026-12-09 < 2026-12-10) locks included and requires openingReason & openingEvidence
    panel.confirmation.value = false;
    panel.form.paidAt = "2026-12-09";
    await flush();
    expect(panel.openingTreatmentDateLock.value).toBe("included");
    expect(panel.form.treatment).toBe("included");
    panel.prepare();
    expect(panel.error.value).toContain("期初核对原因和依据");

    panel.form.reason = "历史已含在12月10日期初余额";
    panel.form.evidence = "网银流水20261209";
    panel.prepare();
    expect(panel.error.value).toBe("");
    expect(panel.confirmation.value).toBe(true);

    // 4. paidAt === asOfDate (2026-12-10) allows choosing both
    panel.confirmation.value = false;
    panel.form.paidAt = "2026-12-10";
    await flush();
    expect(panel.openingTreatmentDateLock.value).toBeNull();

    expect(JSON.stringify([...store.values()])).not.toContain("cashier-secret");
    scope.stop();
    vi.unstubAllGlobals();
  });
});
