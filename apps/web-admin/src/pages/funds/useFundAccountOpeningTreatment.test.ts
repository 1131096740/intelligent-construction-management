import { nextTick, ref } from "vue";
import { describe, expect, it } from "vitest";
import type { FundReceiptOpeningTreatment } from "../../api/fund-account-advance.api";
import {
  useFundAccountOpeningTreatment,
  type FundAccountOpeningContext
} from "./useFundAccountOpeningTreatment";

describe("useFundAccountOpeningTreatment", () => {
  const baseAccount = (overrides: Partial<FundAccountOpeningContext> = {}): FundAccountOpeningContext => ({
    asOfDate: "2026-12-07",
    balanceYuan: "50000.0000",
    pendingReview: false,
    allowedOpeningTreatments: ["post_opening_add", "included_in_opening"],
    canRegisterPostOpening: true,
    canRegisterHistorical: true,
    directConfirmForHistorical: true,
    requiresPasswordForHistorical: true,
    ...overrides
  });

  it("自动按核对基准日三态锁死口径并支持同日二选一提醒", async () => {
    const account = ref<FundAccountOpeningContext | null>(baseAccount());
    const receivedOn = ref("2026-12-05");
    const openingTreatment = ref<FundReceiptOpeningTreatment>("post_opening_add");

    const state = useFundAccountOpeningTreatment({
      account,
      receivedOn,
      openingTreatment,
      receiptLabel: "营业外收入"
    });

    // 早于核对日：自动锁死 included_in_opening
    expect(state.dateZone.value).toBe("before");
    expect(openingTreatment.value).toBe("included_in_opening");
    expect(state.postOpeningDisabled.value).toBe(true);
    expect(state.includedInOpeningDisabled.value).toBe(false);
    expect(state.requiresPasswordForCreate.value).toBe(true);
    expect(state.datePolicyError.value).toBeNull();

    // 等于核对日：允许二选一并给出防错提醒
    receivedOn.value = "2026-12-07";
    await nextTick();
    expect(state.dateZone.value).toBe("same_day");
    expect(state.postOpeningDisabled.value).toBe(false);
    expect(state.includedInOpeningDisabled.value).toBe(false);
    expect(state.sameDayReminder.value).toContain("2026-12-07");

    // 晚于核对日：自动锁死 post_opening_add
    receivedOn.value = "2026-12-08";
    await nextTick();
    expect(state.dateZone.value).toBe("after");
    expect(openingTreatment.value).toBe("post_opening_add");
    expect(state.includedInOpeningDisabled.value).toBe(true);
    expect(state.postOpeningDisabled.value).toBe(false);
    expect(state.requiresPasswordForCreate.value).toBe(false);
  });

  it("账户余额未知或无动余额权限角色禁用 post_opening_add，允许历史补录并拦截核对日后到账", async () => {
    const account = ref<FundAccountOpeningContext | null>(
      baseAccount({
        balanceYuan: null,
        allowedOpeningTreatments: ["included_in_opening"],
        canRegisterPostOpening: false,
        directConfirmForHistorical: false,
        requiresPasswordForHistorical: false
      })
    );
    const receivedOn = ref("2026-12-07");
    const openingTreatment = ref<FundReceiptOpeningTreatment>("post_opening_add");

    const state = useFundAccountOpeningTreatment({
      account,
      receivedOn,
      openingTreatment,
      receiptLabel: "垫资/借款"
    });

    expect(state.postOpeningDisabled.value).toBe(true);
    expect(openingTreatment.value).toBe("included_in_opening");
    expect(state.willDirectConfirm.value).toBe(false);
    expect(state.datePolicyError.value).toBeNull();

    receivedOn.value = "2026-12-09";
    await nextTick();
    expect(state.datePolicyError.value).toContain("余额待核对");
  });

  it("退回重提模式始终锁死 included_in_opening 并阻止晚于核对日的日期", async () => {
    const account = ref<FundAccountOpeningContext | null>(baseAccount());
    const receivedOn = ref("2026-12-06");
    const openingTreatment = ref<FundReceiptOpeningTreatment>("post_opening_add");
    const isResubmit = ref(true);

    const state = useFundAccountOpeningTreatment({
      account,
      receivedOn,
      openingTreatment,
      isResubmit
    });

    expect(openingTreatment.value).toBe("included_in_opening");
    expect(state.postOpeningDisabled.value).toBe(true);
    expect(state.willDirectConfirm.value).toBe(false);
    expect(state.requiresPasswordForCreate.value).toBe(false);
    expect(state.datePolicyError.value).toBeNull();

    receivedOn.value = "2026-12-09";
    await nextTick();
    expect(state.datePolicyError.value).toContain("作废放弃");
  });
});
