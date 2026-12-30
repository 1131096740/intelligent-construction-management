import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { effectScope, reactive, type Ref } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseJgMoneyInput } from "../../components/jg-money-input.config";

vi.mock("vue", async (original) => ({
  ...(await original<typeof import("vue")>()),
  onMounted: () => undefined,
  useSSRContext: () => ({ modules: new Set<string>() })
}));

vi.mock("vue-router", () => ({
  useRoute: () => reactive({ path: "/历史合同接管", fullPath: "/历史合同接管", query: {} }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  onBeforeRouteLeave: () => undefined,
  onBeforeRouteUpdate: () => undefined
}));

vi.mock("tdesign-vue-next", () => ({
  MessagePlugin: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }
}));

vi.mock("../../auth/auth.store", () => ({
  useAuthStore: () => ({
    user: { id: "u-1", roleKeys: ["contract_staff", "finance_staff", "finance_director"] }
  })
}));

import ContractTakeoverPage from "./ContractTakeoverPage.vue";

const pagesRoot = resolve(__dirname, "..");

function readPage(relPath: string): string {
  return readFileSync(resolve(pagesRoot, relPath), "utf8");
}

interface TakeoverSetupBindings {
  projectId: Ref<string>;
  form: Ref<{
    contractName: string;
    contractTypeKey: string;
    contractRelationship: string;
    partyA: { name: string };
    partyB: { name: string };
    amountYuan: number | null;
    amountNature?: string;
  }>;
  contractTypeResetKey: Ref<number>;
  hasContractType: Ref<boolean>;
  canSave: Ref<boolean>;
  hasCore: Ref<boolean>;
  signedScans: Ref<Array<{ id: string }>>;
  historicalSettledYuan: Ref<number>;
  historicalSettledYuanText: Ref<string>;
  historicalPaidYuan: Ref<number>;
  historicalPaidYuanText: Ref<string>;
  historicalInvoicedYuanText: Ref<string>;
  error: Ref<string>;
  submitConfirmVisible: Ref<boolean>;
  cashierSubmitVisible: Ref<boolean>;
  financeConfirmVisible: Ref<boolean>;
  canSubmitReview: Ref<boolean>;
  checks: Ref<Array<{ label: string; ready: boolean }>>;
  startCreate: (initialRelationship?: "in_ledger" | "affiliate" | "upward") => void;
  ensureSavedDraft: () => Promise<string | null>;
  handleHistoricalSettledInput: (value: string) => void;
  handleHistoricalPaidInput: (value: string) => void;
  openSubmitConfirmDialog: () => void;
  openCashierSubmitDialog: () => void;
  openFinanceConfirmDialog: () => void;
}

function setupTakeoverPage() {
  const scope = effectScope();
  const setupFn = (
    ContractTakeoverPage as unknown as {
      setup: (p: Record<string, unknown>, ctx: { emit: () => void; expose: () => void }) => TakeoverSetupBindings;
    }
  ).setup;
  const bindings = scope.run(() =>
    setupFn({}, { emit: () => undefined, expose: () => undefined })
  )!;
  return { scope, bindings };
}

describe("Wave 2E core domain money inputs converged to <JgMoneyInput>", () => {
  const migratedFiles = [
    { path: "contracts/ContractLegacyDebtOffsetFormPage.vue", count: 1, maxDecimals: 2, signed: false },
    { path: "contracts/ContractTakeoverPage.vue", count: 3, maxDecimals: 2, signed: false },
    { path: "contracts/ExternalContractCreatePage.vue", count: 2, maxDecimals: 2, signed: false },
    { path: "contracts/SignedContractChanges.vue", count: 2, maxDecimals: 4, signed: true },
    { path: "contracts/components/SimpleTakeoverOpeningPaidCorrectionPanel.vue", count: 1, maxDecimals: 2, signed: false },
    { path: "settlements/SignedContractSettlementPage.vue", count: 4, maxDecimals: 4, signed: true },
    { path: "payments/RegisteredPaymentExecutionPanel.vue", count: 2, maxDecimals: 2, signed: false },
    { path: "payments/components/PaymentOutboundLoanOffsetSection.vue", count: 1, maxDecimals: 2, signed: false },
    { path: "loan-ledger/LoanBilateralOffsetFormPage.vue", count: 1, maxDecimals: 4, signed: false },
    { path: "loan-ledger/OutboundLoanBackfillFormPage.vue", count: 1, maxDecimals: 4, signed: false },
    { path: "loan-ledger/OutboundLoanRepaymentFormPage.vue", count: 1, maxDecimals: 4, signed: false },
    { path: "loan-ledger/OutboundLoanWriteOffDetailPage.vue", count: 1, maxDecimals: 4, signed: false },
    { path: "loan-ledger/components/OutboundLoanDisbursementPanel.vue", count: 1, maxDecimals: 4, signed: false },
    { path: "loan-ledger/components/OutboundLoanWriteOffModal.vue", count: 1, maxDecimals: 4, signed: false }
  ] as const;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("uses <JgMoneyInput> with explicit unit, decimal precision, and signedness across all 14 migrated pages (22 fields)", () => {
    let totalCount = 0;
    for (const item of migratedFiles) {
      const source = readPage(item.path);
      const matches = source.match(/<JgMoneyInput\b/g) ?? [];
      expect(matches.length, `${item.path} JgMoneyInput count`).toBe(item.count);
      totalCount += matches.length;
      expect(source, `${item.path} explicit unit="yuan"`).toContain('unit="yuan"');
      if (item.maxDecimals === 4) {
        expect(source, `${item.path} preserves 4-decimal precision`).toContain(':max-decimals="4"');
      }
      if (item.signed) {
        expect(source, `${item.path} allows negative reversals/deltas`).toMatch(/<JgMoneyInput[\s\S]*?\bsigned\b/);
      }
    }
    expect(totalCount).toBe(22);
  });

  it("keeps non-money fields (tax rates, codes, passwords) as plain <t-input> and removes stale CSS & unsafe currency concat", () => {
    const extCreate = readPage("contracts/ExternalContractCreatePage.vue");
    expect(extCreate).toContain('<t-input v-model="taxRatePercent"');

    const taxFacts = readPage("contracts/EffectiveContractTaxFacts.vue");
    expect(taxFacts).not.toContain("<JgMoneyInput");
    expect(taxFacts).toContain('v-model="taxRate"');

    const takeover = readPage("contracts/ContractTakeoverPage.vue");
    expect(takeover).not.toContain(".t-input-number");

    for (const cleanedFile of [
      "contracts/ContractLegacyDebtOffsetFormPage.vue",
      "payments/RegisteredPaymentExecutionPanel.vue",
      "payments/components/PaymentOutboundLoanOffsetSection.vue"
    ]) {
      const source = readPage(cleanedFile);
      expect(source, `${cleanedFile} should have zero unsafe ¥\${ concat`).not.toMatch(/[¥￥]\s*\$\{/);
    }
  });

  it("accepts 4-decimal signed/unsigned inputs and 2-decimal unformatted pastes cleanly via parseJgMoneyInput", () => {
    const signed4 = parseJgMoneyInput("-12,345.6789", {
      unit: "yuan",
      maxDecimals: 4,
      signed: true,
      required: true
    });
    expect(signed4.valid).toBe(true);
    expect(signed4.emittedValue).toBe("-12345.6789");

    const trailing4 = parseJgMoneyInput("5000.0000", {
      unit: "yuan",
      maxDecimals: 4,
      signed: false,
      required: true
    });
    expect(trailing4.valid).toBe(true);
    expect(trailing4.emittedValue).toBe("5000.0000");

    const unsigned2RejectsNegative = parseJgMoneyInput("-100.00", {
      unit: "yuan",
      maxDecimals: 2,
      signed: false,
      required: true
    });
    expect(unsigned2RejectsNegative.valid).toBe(false);
  });

  it("blocks ContractTakeoverPage dialogs and checklist readiness on invalid or oversized opening amounts instead of displaying stale values", () => {
    const { scope, bindings } = setupTakeoverPage();

    // Prepare core fields and scans so only settled amount validity decides readiness
    expect(bindings.form.value.contractTypeKey).toBe("");
    bindings.projectId.value = "proj-1";
    bindings.form.value.contractTypeKey = "material_purchase";
    bindings.form.value.contractName = "测试历史合同";
    bindings.form.value.partyA.name = "甲方";
    bindings.form.value.partyB.name = "乙方";
    bindings.form.value.amountYuan = 50000;
    bindings.signedScans.value = [{ id: "scan-1" }];

    // 1. Cashier enters 1000 then changes to invalid 1000.123 / -50 / oversized
    bindings.handleHistoricalPaidInput("1000");
    expect(bindings.historicalPaidYuan.value).toBe(1000);
    bindings.handleHistoricalPaidInput("1000.123");
    bindings.openCashierSubmitDialog();
    expect(bindings.cashierSubmitVisible.value).toBe(false);
    expect(bindings.error.value).toContain("最多保留两位小数");

    bindings.handleHistoricalPaidInput("-50");
    bindings.openCashierSubmitDialog();
    expect(bindings.cashierSubmitVisible.value).toBe(false);
    expect(bindings.error.value).toContain("非负数字");

    bindings.handleHistoricalPaidInput("99999999999999.99");
    bindings.openCashierSubmitDialog();
    expect(bindings.cashierSubmitVisible.value).toBe(false);
    expect(bindings.error.value).toContain("超出系统可保存范围");

    bindings.handleHistoricalPaidInput("2500.50");
    bindings.openCashierSubmitDialog();
    expect(bindings.cashierSubmitVisible.value).toBe(true);
    expect(bindings.historicalPaidYuan.value).toBe(2500.5);
    expect(bindings.error.value).toBe("");

    // 2. Finance director enters invalid or oversized historicalInvoicedYuanText
    bindings.historicalInvoicedYuanText.value = "-50";
    bindings.openFinanceConfirmDialog();
    expect(bindings.financeConfirmVisible.value).toBe(false);
    expect(bindings.error.value).toContain("期初已收票金额");

    bindings.historicalInvoicedYuanText.value = "99999999999999.99";
    bindings.openFinanceConfirmDialog();
    expect(bindings.financeConfirmVisible.value).toBe(false);
    expect(bindings.error.value).toContain("超出系统可保存范围");

    bindings.historicalInvoicedYuanText.value = "12800.50";
    bindings.openFinanceConfirmDialog();
    expect(bindings.financeConfirmVisible.value).toBe(true);
    expect(bindings.error.value).toBe("");

    // 3. Contract staff enters invalid historicalSettledYuanText -> checklist ready=false & submit blocked
    bindings.handleHistoricalSettledInput("1000");
    expect(bindings.canSubmitReview.value).toBe(true);
    expect(bindings.checks.value[2]?.ready).toBe(true);

    bindings.handleHistoricalSettledInput("1000.123");
    expect(bindings.canSubmitReview.value).toBe(false);
    expect(bindings.checks.value[2]?.ready).toBe(false);
    expect(bindings.checks.value[2]?.label).toContain("请返回第 1 步修正");
    bindings.openSubmitConfirmDialog();
    expect(bindings.submitConfirmVisible.value).toBe(false);
    expect(bindings.error.value).toContain("接管前历史已结算金额");

    bindings.handleHistoricalSettledInput("12000.25");
    expect(bindings.canSubmitReview.value).toBe(true);
    expect(bindings.checks.value[2]?.ready).toBe(true);
    bindings.openSubmitConfirmDialog();
    expect(bindings.submitConfirmVisible.value).toBe(true);
    expect(bindings.historicalSettledYuan.value).toBe(12000.25);

    scope.stop();
  });

  it("Handfeel B: keeps takeover empty form contractTypeKey blank, blocks draft save/submit until selected, and bumps resetKey on startCreate", async () => {
    const { scope, bindings } = setupTakeoverPage();
    try {
      expect(bindings.form.value.contractTypeKey).toBe("");
      expect(bindings.hasContractType.value).toBe(false);

      const initialResetKey = bindings.contractTypeResetKey.value;
      bindings.startCreate();
      expect(bindings.form.value.contractTypeKey).toBe("");
      expect(bindings.contractTypeResetKey.value).toBe(initialResetKey + 1);

      bindings.projectId.value = "proj-1";
      bindings.form.value.contractName = "未选类型历史合同";
      bindings.form.value.partyA.name = "甲方";
      bindings.form.value.partyB.name = "乙方";
      bindings.form.value.amountYuan = 80000;
      bindings.signedScans.value = [{ id: "scan-1" }];

      expect(bindings.hasContractType.value).toBe(false);
      expect(bindings.canSave.value).toBe(false);
      expect(bindings.hasCore.value).toBe(false);
      expect(bindings.canSubmitReview.value).toBe(false);

      const savedId = await bindings.ensureSavedDraft();
      expect(savedId).toBeNull();
      expect(bindings.error.value).toContain("请先选择合同类型");

      bindings.form.value.contractTypeKey = "other";
      expect(bindings.hasContractType.value).toBe(true);
      expect(bindings.canSave.value).toBe(true);
      expect(bindings.hasCore.value).toBe(true);
      expect(bindings.canSubmitReview.value).toBe(true);
    } finally {
      scope.stop();
    }
  });
});
