import type { BankFeeOpeningTreatment } from "@jiangkong/shared-domain";
import { nextTick, ref } from "vue";
import { describe, expect, it } from "vitest";
import type { FundReceiptOpeningTreatment } from "../../api/fund-account-advance.api";
import type {
  PrincipalRepaymentOpeningTreatment,
  PrincipalRepaymentPaymentChannel
} from "../../api/principal-repayment-backfill.api";
import {
  useFundAccountOpeningTreatment,
  usePrincipalRepaymentOpeningTreatment,
  type FundAccountOpeningContext,
  type PrincipalRepaymentOpeningAccountContext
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

  it("Wave 4A Item 3: allowPostOpeningOnResubmit=true 允许公司账户核对日后统筹入账退回/撤回后重提，不再自锁死循环", async () => {
    const account = ref<FundAccountOpeningContext | null>(
      baseAccount({
        asOfDate: "2026-12-07",
        balanceYuan: "50000.0000",
        allowedOpeningTreatments: ["post_opening_add", "included_in_opening"]
      })
    );
    const receivedOn = ref("2026-12-12");
    const openingTreatment = ref<FundReceiptOpeningTreatment>("post_opening_add");
    const isResubmit = ref(true);
    const allowPostOpeningOnResubmit = ref(true);

    const state = useFundAccountOpeningTreatment({
      account,
      receivedOn,
      openingTreatment,
      isResubmit,
      allowPostOpeningOnResubmit,
      receiptLabel: "统筹资金入账"
    });

    // 核对日之后重提：保持 post_opening_add、不锁成 included_in_opening、零自相矛盾报错
    expect(state.dateZone.value).toBe("after");
    expect(openingTreatment.value).toBe("post_opening_add");
    expect(state.postOpeningDisabled.value).toBe(false);
    expect(state.includedInOpeningDisabled.value).toBe(true);
    expect(state.datePolicyError.value).toBeNull();
    expect(state.willDirectConfirm.value).toBe(false);
    expect(state.requiresPasswordForCreate.value).toBe(false);

    // 切到同日重提：允许二选一并提示核对日防错，不强锁口径
    receivedOn.value = "2026-12-07";
    await nextTick();
    expect(state.dateZone.value).toBe("same_day");
    expect(state.postOpeningDisabled.value).toBe(false);
    expect(state.includedInOpeningDisabled.value).toBe(false);
    expect(state.datePolicyError.value).toBeNull();

    // 切到核对日之前：自动回切 included_in_opening
    receivedOn.value = "2026-12-05";
    await nextTick();
    expect(openingTreatment.value).toBe("included_in_opening");
    expect(state.postOpeningDisabled.value).toBe(true);
    expect(state.datePolicyError.value).toBeNull();

    // 切回公共现金（allowPostOpeningOnResubmit=false）且晚于核对日：按后端策略拦截
    allowPostOpeningOnResubmit.value = false;
    receivedOn.value = "2026-12-12";
    await nextTick();
    expect(openingTreatment.value).toBe("included_in_opening");
    expect(state.postOpeningDisabled.value).toBe(true);
    expect(state.datePolicyError.value).toContain("作废放弃");
  });

  it("支持 direction=deduct 的银行扣费三态防错与文案", async () => {
    const account = ref<FundAccountOpeningContext | null>(
      baseAccount({
        allowedOpeningTreatments: ["post_opening_deduct", "included_in_opening"]
      })
    );
    const occurredOn = ref("2026-12-05");
    const openingTreatment = ref<BankFeeOpeningTreatment>("post_opening_deduct");

    const state = useFundAccountOpeningTreatment({
      account,
      receivedOn: occurredOn,
      openingTreatment,
      receiptLabel: "银行扣费",
      direction: "deduct"
    });

    expect(state.dateZone.value).toBe("before");
    expect(openingTreatment.value).toBe("included_in_opening");
    expect(state.postOpeningDisabled.value).toBe(true);
    expect(state.postOpeningDisabledReason.value).toContain("不可重复扣减余额");

    occurredOn.value = "2026-12-07";
    await nextTick();
    expect(state.dateZone.value).toBe("same_day");
    expect(state.sameDayReminder.value).toContain("盘点之后实扣");

    occurredOn.value = "2026-12-10";
    await nextTick();
    expect(state.dateZone.value).toBe("after");
    expect(openingTreatment.value).toBe("post_opening_deduct");
    expect(state.includedInOpeningDisabled.value).toBe(true);
    expect(state.requiresPasswordForCreate.value).toBe(false);
  });
});

describe("usePrincipalRepaymentOpeningTreatment", () => {
  const baseExpenseAccount = (
    overrides: Partial<PrincipalRepaymentOpeningAccountContext> = {}
  ): PrincipalRepaymentOpeningAccountContext => ({
    asOfDate: "2026-12-10",
    balanceYuan: "80000.0000",
    hasPendingCorrection: false,
    hasAmbiguousHold: false,
    allowedOpeningTreatments: ["post_opening_deduct", "included_in_opening"],
    canDeductPostOpening: true,
    canRecordHistorical: true,
    directConfirmForPostOpening: true,
    directConfirmForHistorical: true,
    requiresPasswordForPostOpening: true,
    requiresPasswordForHistorical: true,
    ...overrides
  });

  it("系统账户按核对日三态防错并随渠道切换至外部渠道锁死 included_in_opening", async () => {
    const paymentChannel = ref<PrincipalRepaymentPaymentChannel>("company");
    const account = ref<PrincipalRepaymentOpeningAccountContext | null>(baseExpenseAccount());
    const externalChannelPolicy = ref({
      allowed: true,
      directConfirm: true,
      requiresPassword: true
    });
    const paidOn = ref("2026-12-08");
    const openingTreatment = ref<PrincipalRepaymentOpeningTreatment>("post_opening_deduct");

    const state = usePrincipalRepaymentOpeningTreatment({
      paymentChannel,
      account,
      externalChannelPolicy,
      paidOn,
      openingTreatment
    });

    // 早于核对日：锁死 included_in_opening
    expect(state.dateZone.value).toBe("before");
    expect(openingTreatment.value).toBe("included_in_opening");
    expect(state.postOpeningDisabled.value).toBe(true);
    expect(state.requiresPasswordForCreate.value).toBe(true);

    // 同日：允许二选一并提示
    paidOn.value = "2026-12-10";
    await nextTick();
    expect(state.dateZone.value).toBe("same_day");
    expect(state.postOpeningDisabled.value).toBe(false);
    expect(state.includedInOpeningDisabled.value).toBe(false);
    expect(state.sameDayReminder.value).toContain("2026-12-10");

    // 晚于核对日：锁死 post_opening_deduct
    paidOn.value = "2026-12-12";
    await nextTick();
    expect(state.dateZone.value).toBe("after");
    expect(openingTreatment.value).toBe("post_opening_deduct");
    expect(state.includedInOpeningDisabled.value).toBe(true);
    expect(state.requiresPasswordForCreate.value).toBe(true);

    // 切换至外部渠道：锁死 included_in_opening 且不受系统核对日限制
    paymentChannel.value = "external_channel";
    await nextTick();
    expect(state.isExternalChannel.value).toBe(true);
    expect(openingTreatment.value).toBe("included_in_opening");
    expect(state.postOpeningDisabled.value).toBe(true);
    expect(state.includedInOpeningDisabled.value).toBe(false);
    expect(state.datePolicyError.value).toBeNull();
  });

  it("重提模式锁定原口径，不允许跨口径切换且校验日期边界", async () => {
    const paymentChannel = ref<PrincipalRepaymentPaymentChannel>("company");
    const account = ref<PrincipalRepaymentOpeningAccountContext | null>(baseExpenseAccount());
    const externalChannelPolicy = ref({
      allowed: true,
      directConfirm: false,
      requiresPassword: false
    });
    const paidOn = ref("2026-12-12");
    const openingTreatment = ref<PrincipalRepaymentOpeningTreatment>("post_opening_deduct");
    const isResubmit = ref(true);
    const lockedResubmitTreatment = ref<PrincipalRepaymentOpeningTreatment | null>(
      "post_opening_deduct"
    );

    const state = usePrincipalRepaymentOpeningTreatment({
      paymentChannel,
      account,
      externalChannelPolicy,
      paidOn,
      openingTreatment,
      isResubmit,
      lockedResubmitTreatment
    });

    expect(state.includedInOpeningDisabled.value).toBe(true);
    expect(state.willDirectConfirm.value).toBe(false);
    expect(state.requiresPasswordForCreate.value).toBe(false);
    expect(state.datePolicyError.value).toBeNull();

    paidOn.value = "2026-12-05";
    await nextTick();
    expect(state.datePolicyError.value).toContain("作废放弃");
  });
});
