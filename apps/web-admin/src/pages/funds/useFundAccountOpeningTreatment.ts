import { computed, watch, type Ref } from "vue";
import type {
  PrincipalRepaymentOpeningTreatment,
  PrincipalRepaymentPaymentChannel
} from "../../api/principal-repayment-backfill.api";
import type { OpeningDateZone } from "../../lib/use-fund-account-opening-treatment";

export {
  useFundAccountOpeningTreatment,
  type FundAccountOpeningContext,
  type OpeningDateZone,
  type UseFundAccountOpeningTreatmentOptions
} from "../../lib/use-fund-account-opening-treatment";

export function resolveOpeningDateZone(
  asOfDate: string | null | undefined,
  occurredOn: string | null | undefined
): OpeningDateZone {
  const anchor = asOfDate?.trim() ?? "";
  const date = occurredOn?.trim() ?? "";
  if (!anchor || !/^\d{4}-\d{2}-\d{2}$/u.test(date)) return "unknown";
  if (date < anchor) return "before";
  if (date === anchor) return "same_day";
  return "after";
}

export interface PrincipalRepaymentOpeningAccountContext {
  asOfDate: string | null;
  balanceYuan: string | null;
  hasPendingCorrection?: boolean;
  hasAmbiguousHold?: boolean;
  allowedOpeningTreatments?: PrincipalRepaymentOpeningTreatment[];
  canDeductPostOpening?: boolean;
  canRecordHistorical?: boolean;
  directConfirmForPostOpening?: boolean;
  directConfirmForHistorical?: boolean;
  requiresPasswordForPostOpening?: boolean;
  requiresPasswordForHistorical?: boolean;
}

export interface UsePrincipalRepaymentOpeningTreatmentOptions {
  paymentChannel: Ref<PrincipalRepaymentPaymentChannel>;
  account: Ref<PrincipalRepaymentOpeningAccountContext | null>;
  externalChannelPolicy: Ref<{
    allowed: boolean;
    directConfirm: boolean;
    requiresPassword: boolean;
  }>;
  paidOn: Ref<string>;
  openingTreatment: Ref<PrincipalRepaymentOpeningTreatment>;
  isResubmit?: Ref<boolean>;
  lockedResubmitTreatment?: Ref<PrincipalRepaymentOpeningTreatment | null>;
}

/**
 * 已归还本金补录三态防错 + 非系统外部渠道 Composable：
 * - external_channel：锁死 included_in_opening，永不动系统账户余额；
 * - public_cash / company：按账户最近核对日三态锁定（早于不动余额 / 同日二选一 / 晚于扣余额并分摊来源批次）；
 * - 退回重提模式：锁定原单据的 openingTreatment 口径，不允许跨口径切换。
 */
export function usePrincipalRepaymentOpeningTreatment(
  options: UsePrincipalRepaymentOpeningTreatmentOptions
) {
  const isExternalChannel = computed(() => options.paymentChannel.value === "external_channel");
  const anchorAsOfDate = computed(() =>
    isExternalChannel.value ? null : (options.account.value?.asOfDate ?? null)
  );
  const currentBalanceKnown = computed(
    () =>
      !isExternalChannel.value &&
      options.account.value?.balanceYuan !== null &&
      options.account.value?.balanceYuan !== undefined
  );
  const resubmitMode = computed(() => Boolean(options.isResubmit?.value));
  const lockedTreatment = computed<PrincipalRepaymentOpeningTreatment | null>(() =>
    resubmitMode.value ? (options.lockedResubmitTreatment?.value ?? null) : null
  );

  const canDeductByActor = computed(() => {
    const acc = options.account.value;
    if (!acc || isExternalChannel.value) return false;
    if (acc.allowedOpeningTreatments) {
      return acc.allowedOpeningTreatments.includes("post_opening_deduct");
    }
    if (acc.canDeductPostOpening !== undefined) return acc.canDeductPostOpening;
    return currentBalanceKnown.value && !acc.hasPendingCorrection;
  });

  const canHistoricalByActor = computed(() => {
    if (isExternalChannel.value) return options.externalChannelPolicy.value.allowed;
    const acc = options.account.value;
    if (!acc) return false;
    if (acc.allowedOpeningTreatments) {
      return acc.allowedOpeningTreatments.includes("included_in_opening");
    }
    if (acc.canRecordHistorical !== undefined) return acc.canRecordHistorical;
    return Boolean(acc.asOfDate);
  });

  const dateZone = computed<OpeningDateZone>(() =>
    isExternalChannel.value
      ? "unknown"
      : resolveOpeningDateZone(anchorAsOfDate.value, options.paidOn.value)
  );

  const postOpeningDisabledReason = computed<string | null>(() => {
    if (isExternalChannel.value) {
      return "非系统登记渠道（历史外部付款）永不扣减系统账户余额";
    }
    const acc = options.account.value;
    if (!acc) return "请先选择实际付款的系统资金账户";
    if (lockedTreatment.value === "included_in_opening") {
      return "被退回的不动余额补录单重提时不可切换为扣余额；若实为核对日后实付，请先「作废放弃」再另起新单";
    }
    if (dateZone.value === "before") {
      return `实际付款日期早于最近余额核对日（${acc.asOfDate}），该笔归还已含在当前核对余额内，不可重复扣减余额`;
    }
    if (!currentBalanceKnown.value) {
      return "该账户当前余额待核对（未知），暂不可办理核对后扣减余额；历史归还请选择「已含当前核对余额」";
    }
    if (acc.hasPendingCorrection) {
      return "该账户存在待复核的余额核对更正，请先完成复核后再扣减余额";
    }
    if (acc.hasAmbiguousHold) {
      return "该账户存在未决划转占用，暂不可办理核对后扣减余额";
    }
    if (!canDeductByActor.value) {
      return "当前岗位不可办理该账户核对日后扣减余额实付，仅支持补录已含当前核对余额的历史归还";
    }
    return null;
  });

  const includedInOpeningDisabledReason = computed<string | null>(() => {
    if (isExternalChannel.value) {
      if (!options.externalChannelPolicy.value.allowed) {
        return "当前岗位无权办理非系统外部渠道已归还本金补录";
      }
      if (lockedTreatment.value === "post_opening_deduct") {
        return "原待复核单据为核对后扣余额实付，不可改为非系统外部付款；请先「作废放弃」再另起新单";
      }
      return null;
    }
    const acc = options.account.value;
    if (!acc) return "请先选择实际付款的系统资金账户";
    if (lockedTreatment.value === "post_opening_deduct") {
      return "被退回的核对后扣余额补录单重提时不可切换为不动余额；若口径有误，请先「作废放弃」再另起新单";
    }
    if (dateZone.value === "after") {
      return `实际付款日期晚于最近余额核对日（${acc.asOfDate}），该笔归还尚未含在当前核对余额内，必须按核对后实付扣减余额`;
    }
    if (!canHistoricalByActor.value) {
      return "当前岗位暂不可办理历史已含期初归还补录";
    }
    return null;
  });

  const postOpeningDisabled = computed(() => postOpeningDisabledReason.value !== null);
  const includedInOpeningDisabled = computed(() => includedInOpeningDisabledReason.value !== null);

  const sameDayReminder = computed<string | null>(() => {
    if (isExternalChannel.value) return null;
    const asOf = anchorAsOfDate.value;
    if (dateZone.value !== "same_day" || !asOf) return null;
    if (lockedTreatment.value === "included_in_opening") {
      return `实际付款日期等于账户最近余额核对日（${asOf}），重提单将按「盘点前已含在当前核对余额内（不动余额）」提交财务主管复核。`;
    }
    if (lockedTreatment.value === "post_opening_deduct") {
      return `实际付款日期等于账户最近余额核对日（${asOf}），重提单将按「核对后实付（扣减当前余额）」重新分摊来源批次并提交财务主管复核。`;
    }
    return `实际付款日期等于该账户最近余额核对日（${asOf}）：请确认该笔本金归还在当日余额盘点之前（已含在核对余额内，不动余额）还是盘点之后实付（扣减当前余额并分摊来源批次）。`;
  });

  const datePolicyError = computed<string | null>(() => {
    if (isExternalChannel.value) {
      return includedInOpeningDisabledReason.value;
    }
    const acc = options.account.value;
    if (!acc || dateZone.value === "unknown") return null;
    if (lockedTreatment.value === "included_in_opening" && dateZone.value === "after") {
      return `实际付款日期晚于最近余额核对日（${acc.asOfDate}），不能按不动余额重提；请先对退回单点「作废放弃」，再另起核对后实付新单。`;
    }
    if (lockedTreatment.value === "post_opening_deduct" && dateZone.value === "before") {
      return `实际付款日期早于最近余额核对日（${acc.asOfDate}），不能按核对后扣余额重提；请先对退回单点「作废放弃」，再另起历史补录新单。`;
    }
    if (dateZone.value === "after" && postOpeningDisabled.value) {
      return postOpeningDisabledReason.value;
    }
    if (dateZone.value === "before" && includedInOpeningDisabled.value) {
      return includedInOpeningDisabledReason.value;
    }
    if (options.openingTreatment.value === "post_opening_deduct" && postOpeningDisabled.value) {
      return postOpeningDisabledReason.value;
    }
    if (
      options.openingTreatment.value === "included_in_opening" &&
      includedInOpeningDisabled.value
    ) {
      return includedInOpeningDisabledReason.value;
    }
    return null;
  });

  const willDirectConfirm = computed(() => {
    if (resubmitMode.value) return false;
    if (isExternalChannel.value) return options.externalChannelPolicy.value.directConfirm;
    if (options.openingTreatment.value === "post_opening_deduct") {
      return Boolean(options.account.value?.directConfirmForPostOpening);
    }
    return Boolean(options.account.value?.directConfirmForHistorical);
  });

  const requiresPasswordForCreate = computed(() => {
    if (resubmitMode.value) return false;
    if (isExternalChannel.value) return options.externalChannelPolicy.value.requiresPassword;
    if (options.openingTreatment.value === "post_opening_deduct") {
      return Boolean(options.account.value?.requiresPasswordForPostOpening);
    }
    return Boolean(options.account.value?.requiresPasswordForHistorical);
  });

  const openingTreatmentOptions = computed(() => [
    {
      value: "included_in_opening" as const,
      label: isExternalChannel.value
        ? "历史外部付款（不动系统账户余额，冲抵原出资方借入本金）"
        : "已含在当前核对余额内（不动系统余额，补台账与凭证）",
      disabled: includedInOpeningDisabled.value,
      disabledReason: includedInOpeningDisabledReason.value
    },
    {
      value: "post_opening_deduct" as const,
      label: "核对后实付（实时扣减当前余额并分摊资金来源批次）",
      disabled: postOpeningDisabled.value,
      disabledReason: postOpeningDisabledReason.value
    }
  ]);

  watch(
    [
      isExternalChannel,
      anchorAsOfDate,
      () => options.paidOn.value,
      postOpeningDisabled,
      includedInOpeningDisabled,
      lockedTreatment
    ],
    () => {
      if (isExternalChannel.value) {
        options.openingTreatment.value = "included_in_opening";
        return;
      }
      if (lockedTreatment.value) {
        options.openingTreatment.value = lockedTreatment.value;
        return;
      }
      if (dateZone.value === "before") {
        options.openingTreatment.value = "included_in_opening";
        return;
      }
      if (dateZone.value === "after") {
        if (!postOpeningDisabled.value) {
          options.openingTreatment.value = "post_opening_deduct";
        }
        return;
      }
      if (dateZone.value === "same_day") {
        if (
          options.openingTreatment.value === "post_opening_deduct" &&
          postOpeningDisabled.value &&
          !includedInOpeningDisabled.value
        ) {
          options.openingTreatment.value = "included_in_opening";
        } else if (
          options.openingTreatment.value === "included_in_opening" &&
          includedInOpeningDisabled.value &&
          !postOpeningDisabled.value
        ) {
          options.openingTreatment.value = "post_opening_deduct";
        }
      }
    },
    { immediate: true }
  );

  return {
    isExternalChannel,
    anchorAsOfDate,
    currentBalanceKnown,
    dateZone,
    postOpeningDisabled,
    includedInOpeningDisabled,
    postOpeningDisabledReason,
    includedInOpeningDisabledReason,
    sameDayReminder,
    datePolicyError,
    willDirectConfirm,
    requiresPasswordForCreate,
    openingTreatmentOptions
  };
}
