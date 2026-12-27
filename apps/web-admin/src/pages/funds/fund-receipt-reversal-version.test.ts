import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { effectScope, reactive } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";

const runtime = vi.hoisted(() => ({
  params: { id: "rec-1" } as Record<string, string>,
  push: vi.fn(),
  replace: vi.fn(),
  fetchAdvanceDetail: vi.fn(),
  reverseAdvance: vi.fn(),
  fetchCashReturnDetail: vi.fn(),
  reverseCashReturn: vi.fn(),
  fetchNoiDetail: vi.fn(),
  reverseNoi: vi.fn()
}));

const reactiveRoute = reactive<{ params: Record<string, string>; fullPath: string }>({
  params: { id: "rec-1" },
  fullPath: "/资金账户/垫资借款/rec-1"
});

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
    useRoute: () => reactiveRoute,
    useRouter: () => ({ push: runtime.push, replace: runtime.replace })
  };
});

vi.mock("../../auth/auth.store", () => ({
  useAuthStore: () => ({
    user: { id: "u-fd", name: "财务主管", globalRoleKeys: ["finance_director"], roleKeys: ["finance_director"] }
  })
}));

vi.mock("../../api/fund-account-advance.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/fund-account-advance.api")>();
  return {
    ...original,
    fetchFundAdvanceDetail: (...args: unknown[]) => runtime.fetchAdvanceDetail(...args),
    reverseFundAdvance: (...args: unknown[]) => runtime.reverseAdvance(...args)
  };
});

vi.mock("../../api/fund-account-cash-return.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/fund-account-cash-return.api")>();
  return {
    ...original,
    fetchProjectCashReturnDetail: (...args: unknown[]) => runtime.fetchCashReturnDetail(...args),
    reverseProjectCashReturn: (...args: unknown[]) => runtime.reverseCashReturn(...args)
  };
});

vi.mock("../../api/non-operating-income.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/non-operating-income.api")>();
  return {
    ...original,
    fetchNonOperatingIncomeDetail: (...args: unknown[]) => runtime.fetchNoiDetail(...args),
    reverseNonOperatingIncome: (...args: unknown[]) => runtime.reverseNoi(...args)
  };
});

import FundAdvanceDetailPage from "./FundAdvanceDetailPage.vue";
import FundCashReturnDetailPage from "./FundCashReturnDetailPage.vue";
import NonOperatingIncomeDetailPage from "./NonOperatingIncomeDetailPage.vue";

describe("Wave 4A Item 1: Fund registration detail pages submit currentAccountRegistrationId (not stale registrationId) on reversal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setActiveStoreRegistry(createStoreRegistry());
  });

  it("FundAdvanceDetailPage passes currentAccountRegistrationId after subsequent account activity", async () => {
    const baseRecord = {
      id: "adv-1",
      code: "DZJK-001",
      status: "confirmed",
      openingTreatment: "post_opening_add",
      registrationId: "reg-origin-stale",
      currentAccountRegistrationId: "reg-latest-v5",
      canReverse: true,
      reversible: true,
      revision: 1
    };
    const refreshedRecord = { ...baseRecord, currentAccountRegistrationId: "reg-latest-v6" };
    runtime.fetchAdvanceDetail
      .mockResolvedValueOnce(refreshedRecord) // openReverseDialog refresh
      .mockResolvedValueOnce(refreshedRecord) // capability check inside reverseAdvanceWithCapability
      .mockResolvedValueOnce({ ...refreshedRecord, status: "reversed" }); // reload after reverse
    runtime.reverseAdvance.mockResolvedValue({ id: "adv-1", status: "reversed" });

    const scope = effectScope();
    const vm = scope.run(() =>
      FundAdvanceDetailPage.setup!(
        {},
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      detail: { value: Record<string, unknown> | null };
      reverseForm: { reason: string; confirmationPassword: string; idempotencyKey: string };
      openReverseDialog: () => Promise<void>;
      submitReverse: () => Promise<void>;
    };

    vm.detail.value = baseRecord;
    await vm.openReverseDialog();
    vm.reverseForm.reason = "冲销测试";
    vm.reverseForm.confirmationPassword = "secret";
    await vm.submitReverse();

    expect(runtime.reverseAdvance).toHaveBeenCalledTimes(1);
    const [, payload] = runtime.reverseAdvance.mock.calls[0] as [string, Record<string, unknown>];
    expect(payload.expectedRegistrationId).toBe("reg-latest-v6");
    expect(payload.expectedRegistrationId).not.toBe("reg-origin-stale");
    scope.stop();
  });

  it("FundCashReturnDetailPage passes currentAccountRegistrationId after subsequent account activity", async () => {
    const baseRecord = {
      id: "cr-1",
      code: "XJHL-001",
      status: "confirmed",
      openingTreatment: "post_opening_add",
      registrationId: "reg-pc-origin-stale",
      currentAccountRegistrationId: "reg-pc-latest-v4",
      canReverse: true,
      reversible: true,
      revision: 1
    };
    const refreshedRecord = { ...baseRecord, currentAccountRegistrationId: "reg-pc-latest-v8" };
    runtime.fetchCashReturnDetail
      .mockResolvedValueOnce(refreshedRecord)
      .mockResolvedValueOnce(refreshedRecord)
      .mockResolvedValueOnce({ ...refreshedRecord, status: "reversed" });
    runtime.reverseCashReturn.mockResolvedValue({ id: "cr-1", status: "reversed" });

    const scope = effectScope();
    const vm = scope.run(() =>
      FundCashReturnDetailPage.setup!(
        {},
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      detail: { value: Record<string, unknown> | null };
      reverseForm: { reason: string; confirmationPassword: string; idempotencyKey: string };
      openReverseDialog: () => Promise<void>;
      submitReverse: () => Promise<void>;
    };

    vm.detail.value = baseRecord;
    await vm.openReverseDialog();
    vm.reverseForm.reason = "冲销现金回流";
    vm.reverseForm.confirmationPassword = "secret";
    await vm.submitReverse();

    expect(runtime.reverseCashReturn).toHaveBeenCalledTimes(1);
    const [, payload] = runtime.reverseCashReturn.mock.calls[0] as [string, Record<string, unknown>];
    expect(payload.expectedRegistrationId).toBe("reg-pc-latest-v8");
    expect(payload.expectedRegistrationId).not.toBe("reg-pc-origin-stale");
    scope.stop();
  });

  it("NonOperatingIncomeDetailPage passes currentAccountRegistrationId after subsequent account activity", async () => {
    const baseRecord = {
      id: "noi-1",
      code: "YYW-001",
      status: "confirmed",
      openingTreatment: "post_opening_add",
      registrationId: "reg-noi-origin-stale",
      currentAccountRegistrationId: "reg-noi-latest-v3",
      canReverse: true,
      reversible: true,
      revision: 1
    };
    const refreshedRecord = { ...baseRecord, currentAccountRegistrationId: "reg-noi-latest-v9" };
    runtime.fetchNoiDetail
      .mockResolvedValueOnce(refreshedRecord)
      .mockResolvedValueOnce(refreshedRecord)
      .mockResolvedValueOnce({ ...refreshedRecord, status: "reversed" });
    runtime.reverseNoi.mockResolvedValue({ id: "noi-1", status: "reversed" });

    const scope = effectScope();
    const vm = scope.run(() =>
      NonOperatingIncomeDetailPage.setup!(
        {},
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      detail: { value: Record<string, unknown> | null };
      reverseForm: { reason: string; confirmationPassword: string; idempotencyKey: string };
      openReverseDialog: () => Promise<void>;
      submitReverse: () => Promise<void>;
    };

    vm.detail.value = baseRecord;
    await vm.openReverseDialog();
    vm.reverseForm.reason = "冲销营业外收入";
    vm.reverseForm.confirmationPassword = "secret";
    await vm.submitReverse();

    expect(runtime.reverseNoi).toHaveBeenCalledTimes(1);
    const [, payload] = runtime.reverseNoi.mock.calls[0] as [string, Record<string, unknown>];
    expect(payload.expectedRegistrationId).toBe("reg-noi-latest-v9");
    expect(payload.expectedRegistrationId).not.toBe("reg-noi-origin-stale");
    scope.stop();
  });
});
