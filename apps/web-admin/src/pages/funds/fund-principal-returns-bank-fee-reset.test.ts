import { effectScope, nextTick, ref } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FundAccount } from "../../api/fund-account.api";
import type { PrincipalReturnApplication } from "../../api/fund-principal-return.api";
import FundPrincipalReturns from "./FundPrincipalReturns.vue";

const runtime = vi.hoisted(() => ({
  fetchPrincipalReturns: vi.fn(),
  fetchFundAccounts: vi.fn(),
  readCommand: vi.fn(),
  runCommand: vi.fn()
}));

vi.mock("vue", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue")>();
  return {
    ...original,
    onBeforeUnmount: () => undefined,
    useSSRContext: () => ({ modules: new Set<string>() })
  };
});

vi.mock("vue-router", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue-router")>();
  return {
    ...original,
    useRouter: () => ({ push: vi.fn() })
  };
});

vi.mock("../../auth/auth.store", () => ({
  useAuthStore: () => ({
    user: {
      id: "u-cashier",
      name: "出纳",
      roleKeys: ["finance_staff"],
      globalRoleKeys: ["finance_staff"]
    }
  })
}));

vi.mock("../../api/fund-principal-return.api", () => ({
  fetchPrincipalReturns: runtime.fetchPrincipalReturns,
  reversePrincipalReturnPayment: vi.fn()
}));

vi.mock("../../api/fund-account.api", () => ({
  fetchFundAccounts: runtime.fetchFundAccounts
}));

vi.mock("./principal-return-command", () => ({
  readPrincipalReturnCommand: runtime.readCommand,
  runPrincipalReturnCommand: runtime.runCommand
}));

function makeAccount(scopeKey: string, kind: "company" | "public_cash"): FundAccount {
  return {
    scopeKey,
    kind,
    name: kind === "company" ? "甲公司对公户" : "公共现金",
    active: true,
    currentRegistrationId: `reg-${scopeKey}`,
    balanceYuan: "500000.0000",
    isPublicCashCustodian: kind === "public_cash",
    sources: [
      {
        id: `src-${scopeKey}`,
        sourceName: "自有资金",
        amountYuan: "500000.0000"
      }
    ]
  } as unknown as FundAccount;
}

function makeApplication(id: string): PrincipalReturnApplication {
  return {
    id,
    revision: 1,
    status: "approved",
    requestedYuan: "10000.0000",
    approvedYuan: "10000.0000",
    paidYuan: "0.0000",
    reason: "归还垫资本金",
    canPay: true
  } as unknown as PrincipalReturnApplication;
}

describe("FundPrincipalReturns consecutive entry bankFeeYuan reset", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("navigator", { locks: {} });
    runtime.readCommand.mockReturnValue(null);
    runtime.fetchPrincipalReturns.mockResolvedValue({
      items: [],
      contributorSummaries: [],
      payableScopeKeys: ["company:co-1", "public_cash"],
      directorProxyPayableScopeKeys: [],
      canReversePayment: false
    });
    runtime.fetchFundAccounts.mockResolvedValue({ accounts: [] });
  });

  it("resets form.bankFeeYuan when opening a second repayment, closing dialog, or switching away from company account", async () => {
    const accounts = [makeAccount("company:co-1", "company"), makeAccount("public_cash", "public_cash")];
    const appIdRef = ref<string | undefined>(undefined);
    const scope = effectScope();

    const vm = scope.run(() =>
      (
        FundPrincipalReturns as unknown as {
          setup: (
            props: { accounts: FundAccount[]; applicationId?: string },
            ctx: { emit: () => void; expose: () => void }
          ) => {
            form: {
              amount: string;
              scopeKey: string;
              bankFeeYuan: string;
              directorProxyReason: string;
              password: string;
            };
            storageReady: { value: boolean };
            open: (selection: { kind: "pay"; application: PrincipalReturnApplication }) => void;
            close: () => void;
          };
        }
      ).setup(
        {
          accounts,
          get applicationId() {
            return appIdRef.value;
          }
        },
        { emit: () => undefined, expose: () => undefined }
      )
    );

    if (!vm) throw new Error("FundPrincipalReturns setup failed");
    await Promise.resolve();
    await nextTick();
    expect(vm.storageReady.value).toBe(true);

    // First repayment entry with company bank fee
    vm.open({ kind: "pay", application: makeApplication("app-1") });
    vm.form.scopeKey = "company:co-1";
    await nextTick();
    vm.form.bankFeeYuan = "15.50";
    expect(vm.form.bankFeeYuan).toBe("15.50");

    // Switching scopeKey to public_cash clears bankFeeYuan immediately
    vm.form.scopeKey = "public_cash";
    await nextTick();
    expect(vm.form.bankFeeYuan).toBe("");

    // Enter bankFeeYuan again, then open a second repayment without manually clearing
    vm.form.scopeKey = "company:co-1";
    await nextTick();
    vm.form.bankFeeYuan = "20.00";
    vm.open({ kind: "pay", application: makeApplication("app-2") });
    expect(vm.form.bankFeeYuan).toBe("");

    // Closing dialog also clears bankFeeYuan
    vm.form.bankFeeYuan = "8.88";
    vm.close();
    expect(vm.form.bankFeeYuan).toBe("");

    scope.stop();
    vi.unstubAllGlobals();
  });
});
