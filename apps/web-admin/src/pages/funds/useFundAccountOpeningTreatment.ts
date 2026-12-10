import { computed, watch, type Ref } from "vue";
import type { FundReceiptOpeningTreatment } from "../../api/fund-account-advance.api";

export interface FundAccountOpeningContext {
  asOfDate: string | null;
  balanceYuan: string | null;
  pendingReview?: boolean;
  allowedOpeningTreatments?: FundReceiptOpeningTreatment[];
  canRegisterPostOpening?: boolean;
  canRegisterHistorical?: boolean;
  directConfirmForHistorical?: boolean;
  requiresPasswordForHistorical?: boolean;
}

export type OpeningDateZone = "unknown" | "before" | "same_day" | "after";

export interface UseFundAccountOpeningTreatmentOptions {
  account: Ref<FundAccountOpeningContext | null>;
  receivedOn: Ref<string>;
  openingTreatment: Ref<FundReceiptOpeningTreatment>;
  isResubmit?: Ref<boolean>;
  receiptLabel?: string;
}

/**
 * 统一接管基准日三态防错 Composable：
 * - receivedOn < asOfDate：自动锁死 included_in_opening，禁用 post_opening_add；
 * - receivedOn === asOfDate：允许在具备权限且余额已知时二选一，并提示防错；
 * - receivedOn > asOfDate：自动锁死 post_opening_add，禁用 included_in_opening；
 * - 余额未知（balanceYuan === null）或当前角色无动余额权限：自动禁用 post_opening_add；
 * - 退回重提模式（isResubmit === true）：仅允许 included_in_opening 且到账日期不晚于 asOfDate。
 */
export function useFundAccountOpeningTreatment(options: UseFundAccountOpeningTreatmentOptions) {
  const label = options.receiptLabel ?? "收款";

  const anchorAsOfDate = computed(() => options.account.value?.asOfDate ?? null);
  const currentBalanceKnown = computed(() => options.account.value?.balanceYuan !== null && options.account.value?.balanceYuan !== undefined);
  const resubmitMode = computed(() => Boolean(options.isResubmit?.value));

  const canPostOpeningByActor = computed(() => {
    const acc = options.account.value;
    if (!acc) return false;
    if (acc.allowedOpeningTreatments) {
      return acc.allowedOpeningTreatments.includes("post_opening_add");
    }
    if (acc.canRegisterPostOpening !== undefined) return acc.canRegisterPostOpening;
    return currentBalanceKnown.value && !acc.pendingReview;
  });

  const canHistoricalByActor = computed(() => {
    const acc = options.account.value;
    if (!acc) return false;
    if (acc.allowedOpeningTreatments) {
      return acc.allowedOpeningTreatments.includes("included_in_opening");
    }
    if (acc.canRegisterHistorical !== undefined) return acc.canRegisterHistorical;
    return Boolean(acc.asOfDate);
  });

  const dateZone = computed<OpeningDateZone>(() => {
    const asOf = anchorAsOfDate.value;
    const date = options.receivedOn.value?.trim() ?? "";
    if (!asOf || !/^\d{4}-\d{2}-\d{2}$/u.test(date)) return "unknown";
    if (date < asOf) return "before";
    if (date === asOf) return "same_day";
    return "after";
  });

  const postOpeningDisabledReason = computed<string | null>(() => {
    const acc = options.account.value;
    if (!acc) return "请先选择收款资金账户";
    if (resubmitMode.value) {
      return "被退回的历史补录单重提仅支持「已含当前核对余额」；若实为核对后到账，请先「作废放弃」再新建实时入账单";
    }
    if (dateZone.value === "before") {
      return `到账日期早于最近余额核对日（${acc.asOfDate}），该笔${label}已含在当前核对余额内，不可重复加余额`;
    }
    if (!currentBalanceKnown.value) {
      return "该账户当前余额待核对（未知），暂不可办理核对后实收；历史单据请选择「已含当前核对余额」";
    }
    if (acc.pendingReview) {
      return "该账户有待复核的余额核对更正，暂不可新增实时动余额入账";
    }
    if (!canPostOpeningByActor.value) {
      return "当前岗位不可办理该账户核对日后实收（动余额），仅支持协助补录历史已含期初单据";
    }
    return null;
  });

  const includedInOpeningDisabledReason = computed<string | null>(() => {
    const acc = options.account.value;
    if (!acc) return "请先选择收款资金账户";
    if (dateZone.value === "after") {
      return `到账日期晚于最近余额核对日（${acc.asOfDate}），该笔${label}尚未含在当前核对余额内，必须按核对后实收登记`;
    }
    if (!canHistoricalByActor.value) {
      return "当前岗位暂不可办理历史已含期初补录";
    }
    return null;
  });

  const postOpeningDisabled = computed(() => postOpeningDisabledReason.value !== null);
  const includedInOpeningDisabled = computed(() => includedInOpeningDisabledReason.value !== null);

  const sameDayReminder = computed<string | null>(() => {
    const asOf = anchorAsOfDate.value;
    if (dateZone.value !== "same_day" || !asOf) return null;
    if (resubmitMode.value) {
      return `到账日期等于账户最近余额核对日（${asOf}），重提单将按「盘点前已含在当前核对余额内（不动余额）」提交财务主管复核。`;
    }
    return `到账日期等于该账户最近余额核对日（${asOf}）：请确认该笔${label}在当日余额盘点之前（已含在核对余额内，不动余额）还是盘点之后实收（实时增加余额）。`;
  });

  const datePolicyError = computed<string | null>(() => {
    const acc = options.account.value;
    if (!acc || dateZone.value === "unknown") return null;
    if (resubmitMode.value && dateZone.value === "after") {
      return `到账日期晚于最近余额核对日（${acc.asOfDate}），不能按历史补录重提；请先对退回单点「作废放弃」，再新建核对后实收单据。`;
    }
    if (dateZone.value === "after" && postOpeningDisabled.value) {
      return postOpeningDisabledReason.value;
    }
    if (dateZone.value === "before" && includedInOpeningDisabled.value) {
      return includedInOpeningDisabledReason.value;
    }
    if (options.openingTreatment.value === "post_opening_add" && postOpeningDisabled.value) {
      return postOpeningDisabledReason.value;
    }
    if (options.openingTreatment.value === "included_in_opening" && includedInOpeningDisabled.value) {
      return includedInOpeningDisabledReason.value;
    }
    return null;
  });

  const willDirectConfirm = computed(() => {
    if (resubmitMode.value) return false;
    if (options.openingTreatment.value === "post_opening_add") return true;
    return Boolean(options.account.value?.directConfirmForHistorical);
  });

  const requiresPasswordForCreate = computed(() => {
    if (resubmitMode.value) return false;
    return (
      options.openingTreatment.value === "included_in_opening" &&
      Boolean(options.account.value?.requiresPasswordForHistorical)
    );
  });

  const openingTreatmentOptions = computed(() => [
    {
      value: "included_in_opening" as const,
      label: "已含在当前核对余额内（不动余额，补台账与凭证）",
      disabled: includedInOpeningDisabled.value,
      disabledReason: includedInOpeningDisabledReason.value
    },
    {
      value: "post_opening_add" as const,
      label: "核对后实收（实时增加账户当前余额）",
      disabled: postOpeningDisabled.value,
      disabledReason: postOpeningDisabledReason.value
    }
  ]);

  watch(
    [anchorAsOfDate, () => options.receivedOn.value, postOpeningDisabled, includedInOpeningDisabled, resubmitMode],
    () => {
      if (resubmitMode.value) {
        options.openingTreatment.value = "included_in_opening";
        return;
      }
      if (dateZone.value === "before") {
        options.openingTreatment.value = "included_in_opening";
        return;
      }
      if (dateZone.value === "after") {
        if (!postOpeningDisabled.value) {
          options.openingTreatment.value = "post_opening_add";
        }
        return;
      }
      if (dateZone.value === "same_day") {
        if (options.openingTreatment.value === "post_opening_add" && postOpeningDisabled.value && !includedInOpeningDisabled.value) {
          options.openingTreatment.value = "included_in_opening";
        } else if (options.openingTreatment.value === "included_in_opening" && includedInOpeningDisabled.value && !postOpeningDisabled.value) {
          options.openingTreatment.value = "post_opening_add";
        }
      }
    },
    { immediate: true }
  );

  return {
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
