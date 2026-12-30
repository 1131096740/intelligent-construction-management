import { effectScope, reactive } from "vue";
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import Panel from "./RegisteredPaymentExecutionPanel.vue";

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
  user: { id: "user-cashier", globalRoleKeys: ["finance_staff"] as string[] },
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
  useRoute: () => ({ fullPath: "/payments/pay-bal-1" }),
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

runtime.user = reactive(runtime.user);

type Ref<T> = { value: T };
type BalanceGuardBindings = {
  open: (item: unknown) => Promise<void>;
  prepare: () => void;
  error: Ref<string>;
  selectedAccountBalanceCheck: Ref<{ blocked: boolean; reason: string }>;
  uninitializedCompanyAccounts: Ref<Array<{ scopeKey: string; name: string }>>;
  submitBlockedHint: Ref<string>;
  form: {
    amountYuan: string;
    bankFeeYuan: string;
    paidAt: string;
    scopeKey: string;
    treatment: string;
    reason: string;
    evidence: string;
    password: string;
    idempotencyKey: string;
    offsetEnabled: boolean;
    offsetCounterpartyKey: string;
    offsetAmountYuan: string;
  };
};

function setupPanel() {
  const scope = effectScope();
  const result = scope.run(() =>
    (
      Panel as unknown as {
        setup: (
          p: { paymentReference?: string },
          c: { expose: () => void; emit: () => void }
        ) => BalanceGuardBindings;
      }
    ).setup({ paymentReference: "pay-bal-1" }, { expose() {}, emit() {} })
  );
  if (!result) throw new Error("setup failed");
  return { result, scope };
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("RegisteredPaymentExecutionPanel balance guard & uninitialized accounts", () => {
  beforeEach(() => {
    runtime.record.mockReset();
    runtime.options.mockReset();
    runtime.offsetOptions.mockReset();
    runtime.funds.mockReset();
    runtime.workItems.mockResolvedValue({ items: [], total: 0 });
    runtime.recordedItems.mockResolvedValue({ items: [], total: 0 });
    runtime.offsetOptions.mockResolvedValue({
      paymentRequestId: "pay-bal-1",
      code: "FK-BAL-1",
      projectId: "proj-1",
      remainingPayableCents: "1000000",
      samePartyMatches: [],
      crossPartyCandidates: [],
      candidates: [],
      canReadCrossPartyBorrowers: false,
      canConfirmCrossPartyOffset: false
    });
    runtime.options.mockResolvedValue({
      paymentId: "pay-bal-1",
      code: "FK-BAL-1",
      projectId: "proj-1",
      paidAmountCents: "0",
      remainingAmountCents: "1000000",
      expectedPaymentUpdatedAt: "2026-12-19T00:00:00.000Z",
      canRegisterPayment: true,
      contractHistoryBasis: { required: false, fingerprint: "", records: [] },
      accounts: [
        {
          scopeKey: "company:zero",
          name: "华南建设有限公司",
          eligible: true,
          reason: null,
          currentRegistrationId: "reg-zero"
        },
        {
          scopeKey: "company:low",
          name: "华东贸易有限公司",
          eligible: true,
          reason: null,
          currentRegistrationId: "reg-low"
        },
        {
          scopeKey: "company:mid",
          name: "华中建材有限公司",
          eligible: true,
          reason: null,
          currentRegistrationId: "reg-mid"
        },
        {
          scopeKey: "company:two",
          name: "华西建设有限公司",
          eligible: true,
          reason: null,
          currentRegistrationId: "reg-two"
        }
      ]
    });
    runtime.funds.mockResolvedValue({
      accounts: [
        {
          scopeKey: "company:zero",
          kind: "company",
          active: true,
          name: "华南建设有限公司",
          currentRegistrationId: "reg-zero",
          balanceYuan: "0.0000",
          asOfDate: "2026-12-10",
          sources: []
        },
        {
          scopeKey: "company:low",
          kind: "company",
          active: true,
          name: "华东贸易有限公司",
          currentRegistrationId: "reg-low",
          balanceYuan: "3000.00",
          asOfDate: "2026-12-10",
          sources: []
        },
        {
          scopeKey: "company:mid",
          kind: "company",
          active: true,
          name: "华中建材有限公司",
          currentRegistrationId: "reg-mid",
          balanceYuan: "5000.00",
          asOfDate: "2026-12-10",
          sources: []
        },
        {
          scopeKey: "company:two",
          kind: "company",
          active: true,
          name: "华西建设有限公司",
          currentRegistrationId: "reg-two",
          balanceYuan: "2000.00",
          asOfDate: "2026-12-10",
          sources: []
        },
        {
          scopeKey: "company:uninit",
          kind: "company",
          active: true,
          name: "建工智管建设有限公司",
          currentRegistrationId: null,
          balanceYuan: null,
          asOfDate: null,
          sources: []
        }
      ],
      projects: [{ id: "proj-1", name: "示范项目" }],
      notice: ""
    });
  });

  it("blocks zero-balance and insufficient-balance accounts with exact deficit formula and lists uninitialized accounts", async () => {
    const { result: panel, scope } = setupPanel();
    await panel.open({ paymentId: "pay-bal-1" });
    await flush();

    // Uninitialized signing company account surfaced clearly instead of silently hidden
    expect(panel.uninitializedCompanyAccounts.value.map((a) => a.name)).toEqual([
      "建工智管建设有限公司"
    ]);

    // Zero balance account with amount entered
    panel.form.scopeKey = "company:zero";
    panel.form.paidAt = "2026-12-15";
    panel.form.amountYuan = "10000.00";
    panel.form.password = "pw";
    await flush();

    expect(panel.selectedAccountBalanceCheck.value.blocked).toBe(true);
    expect(panel.selectedAccountBalanceCheck.value.reason).toBe(
      "可用余额 ¥0.00，本次拟付 ¥10,000.00，差额 ¥10,000.00，余额不足无法登记实付"
    );
    expect(panel.submitBlockedHint.value).toContain("差额 ¥10,000.00");

    panel.prepare();
    expect(panel.error.value).toContain("可用余额 ¥0.00，本次拟付 ¥10,000.00，差额 ¥10,000.00");
    expect(runtime.record).not.toHaveBeenCalled();

    // Partial balance account where balance < intended amount
    panel.form.scopeKey = "company:low";
    panel.form.amountYuan = "4500.50";
    await flush();
    expect(panel.selectedAccountBalanceCheck.value.blocked).toBe(true);
    expect(panel.selectedAccountBalanceCheck.value.reason).toBe(
      "可用余额 ¥3,000.00，本次拟付 ¥4,500.50，差额 ¥1,500.50，余额不足无法登记实付"
    );

    // Sufficient balance clears the block
    panel.form.amountYuan = "2500.00";
    panel.form.bankFeeYuan = "";
    await flush();
    expect(panel.selectedAccountBalanceCheck.value.blocked).toBe(false);

    // P1-E: Company account balance covers principal (3,000 >= 2,990) but NOT principal + bankFeeYuan (2,990 + 25 = 3,015 > 3,000) => MUST block pre-submit!
    panel.form.amountYuan = "2990.00";
    panel.form.bankFeeYuan = "25.00";
    await flush();
    expect(panel.selectedAccountBalanceCheck.value.blocked).toBe(true);
    expect(panel.selectedAccountBalanceCheck.value.reason).toContain("随单银行手续费 ¥25.00");
    expect(panel.selectedAccountBalanceCheck.value.reason).toContain("合计 ¥3,015.00");
    expect(panel.selectedAccountBalanceCheck.value.reason).toContain("差额 ¥15.00");

    // Reducing bankFeeYuan so total fits (2,990 + 10 = 3,000 <= 3,000) clears the block
    panel.form.bankFeeYuan = "10.00";
    await flush();
    expect(panel.selectedAccountBalanceCheck.value.blocked).toBe(false);
    panel.form.bankFeeYuan = "";

    // Opening-included historical payments do not deduct current funds, so they are not blocked
    panel.form.scopeKey = "company:zero";
    panel.form.paidAt = "2026-12-09";
    await flush();
    expect(panel.form.treatment).toBe("included");
    expect(panel.selectedAccountBalanceCheck.value.blocked).toBe(false);

    // Partial outbound-loan offset: remaining 10,000, offset 7,000, actual cash paid 3,000
    panel.form.paidAt = "2026-12-15";
    panel.form.offsetEnabled = true;
    panel.form.offsetAmountYuan = "7000.00";
    panel.form.amountYuan = "3000.00";
    panel.form.scopeKey = "company:mid";
    await flush();
    expect(panel.selectedAccountBalanceCheck.value.blocked).toBe(false);

    // Insufficient balance against cash portion (2,000 < 3,000 -> deficit ¥1,000.00)
    panel.form.scopeKey = "company:two";
    await flush();
    expect(panel.selectedAccountBalanceCheck.value.blocked).toBe(true);
    expect(panel.selectedAccountBalanceCheck.value.reason).toBe(
      "可用余额 ¥2,000.00，本次实际打款 ¥3,000.00，差额 ¥1,000.00，余额不足无法登记实付"
    );

    // Full zero-cash offset never blocks even on ¥0.00 account
    panel.form.scopeKey = "company:zero";
    panel.form.offsetAmountYuan = "10000.00";
    panel.form.amountYuan = "0";
    await flush();
    expect(panel.selectedAccountBalanceCheck.value.blocked).toBe(false);

    scope.stop();
  });

  it("suppresses premature alerts on PaymentExecutionCorrectionRefundPanel dialog open and switches auto-pool tag to danger", () => {
    const executionPanel = readFileSync(
      new URL("./RegisteredPaymentExecutionPanel.vue", import.meta.url),
      "utf8"
    );
    expect(executionPanel).toContain("selectedAccountBalanceCheck.blocked ? 'danger'");
    expect(executionPanel).toContain("余额不足 · 无法扣减");
    expect(executionPanel).toContain("前往资金账户登记期初");

    const correctionPanel = readFileSync(
      new URL("./components/PaymentExecutionCorrectionRefundPanel.vue", import.meta.url),
      "utf8"
    );
    expect(correctionPanel).toContain("if (!requestTarget.value || !requestChanged.value) return null;");
    expect(correctionPanel).toContain("!requestValidation.ok && requestDirty");
  });
});
