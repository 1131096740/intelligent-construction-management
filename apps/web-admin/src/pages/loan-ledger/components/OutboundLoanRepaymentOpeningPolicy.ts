import {
  chinaDateOnly,
  normalizeBusinessAmount,
  previewOutboundLoanReductionImpact,
  type OutboundLoanFundingChannel,
  type OutboundLoanOriginInput,
  type OutboundLoanReductionImpactPreview,
  type OutboundLoanReductionInput,
  type OutboundLoanRollingLedger,
  type OutboundLoanRollingSummary,
  type OutboundLoanWriteOffInput
} from "@jiangkong/shared-domain";
import { computed, watch, type Ref } from "vue";
import type {
  OutboundLoanAddOpeningTreatment,
  OutboundLoanExternalChannelOption,
  OutboundLoanRepaymentAccountOption
} from "../../../api/outbound-loan.api";
import {
  useFundAccountOpeningTreatment,
  type FundAccountOpeningContext,
  type OpeningDateZone
} from "../../../lib/use-fund-account-opening-treatment";
import { isPositiveYuan } from "../loan-ledger.helpers";

export interface UseOutboundLoanRepaymentOpeningPolicyOptions {
  receiptChannel: Ref<OutboundLoanFundingChannel>;
  account: Ref<OutboundLoanRepaymentAccountOption | null>;
  externalChannelPolicy: Ref<OutboundLoanExternalChannelOption>;
  receivedOn: Ref<string>;
  openingTreatment: Ref<OutboundLoanAddOpeningTreatment>;
  isResubmit?: Ref<boolean>;
  lockedResubmitTreatment?: Ref<OutboundLoanAddOpeningTreatment | null>;
}

/**
 * 复用全站 `useFundAccountOpeningTreatment` 的对外出借收回本金三态防错策略：
 * - `external_channel`（非系统外部历史渠道）：强制锁死 `included_in_opening`，永不动系统余额；
 * - 启用中公司对公户 / 公共现金：严格按账户最近核对日三态防错（早于锁死 `included_in_opening`、同日二选一、晚于锁死 `post_opening_add`）；
 * - 退回重提模式：锁定原单据口径（`included_in_opening` 或 `post_opening_add`），不允许跨口径切换；
 * - 实时计算一步生效与登录密码二次确认要求（绝不依赖本地存储）。
 */
export function useOutboundLoanRepaymentOpeningPolicy(
  options: UseOutboundLoanRepaymentOpeningPolicyOptions
) {
  const isExternalChannel = computed(() => options.receiptChannel.value === "external_channel");
  const resubmitMode = computed(() => Boolean(options.isResubmit?.value));
  const lockedTreatment = computed<OutboundLoanAddOpeningTreatment | null>(() =>
    resubmitMode.value ? (options.lockedResubmitTreatment?.value ?? null) : null
  );

  const systemAccountContext = computed<FundAccountOpeningContext | null>(() => {
    if (isExternalChannel.value) return null;
    const acc = options.account.value;
    if (!acc) return null;
    return {
      asOfDate: acc.asOfDate,
      balanceYuan: acc.balanceYuan,
      pendingReview: acc.hasPendingCorrection,
      allowedOpeningTreatments: acc.allowedOpeningTreatments,
      canRegisterPostOpening: acc.canAddPostOpening,
      canRegisterHistorical: acc.canRecordHistorical,
      directConfirmForHistorical: acc.directConfirmForHistorical,
      requiresPasswordForHistorical: acc.requiresPasswordForHistorical
    };
  });

  const baseIsHistoricalResubmit = computed(
    () => resubmitMode.value && lockedTreatment.value === "included_in_opening"
  );

  const base = useFundAccountOpeningTreatment<OutboundLoanAddOpeningTreatment>({
    account: systemAccountContext,
    receivedOn: options.receivedOn,
    openingTreatment: options.openingTreatment,
    isResubmit: baseIsHistoricalResubmit,
    receiptLabel: "收回本金",
    direction: "add"
  });

  const anchorAsOfDate = computed<string | null>(() =>
    isExternalChannel.value ? null : base.anchorAsOfDate.value
  );

  const dateZone = computed<OpeningDateZone>(() =>
    isExternalChannel.value ? "unknown" : base.dateZone.value
  );

  const isFutureDate = computed(() => {
    const raw = options.receivedOn.value?.trim() ?? "";
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(raw)) return false;
    return raw > chinaDateOnly();
  });

  const postOpeningDisabledReason = computed<string | null>(() => {
    if (isExternalChannel.value) {
      return "非系统登记渠道（历史外部已收回）永不增加系统账户余额";
    }
    if (lockedTreatment.value === "included_in_opening") {
      return "被退回的不动余额收款单重提时不可切换为核对后加余额；若实为核对日后实收，请先「放弃退回单」再另起新单";
    }
    return base.postOpeningDisabledReason.value;
  });

  const includedInOpeningDisabledReason = computed<string | null>(() => {
    if (isExternalChannel.value) {
      if (!options.externalChannelPolicy.value.allowed) {
        return "当前岗位无权办理非系统外部渠道收回本金登记";
      }
      if (lockedTreatment.value === "post_opening_add") {
        return "原待复核单据为核对后实收加余额，不可改为非系统外部渠道；请先「放弃退回单」再另起新单";
      }
      return null;
    }
    if (lockedTreatment.value === "post_opening_add") {
      return "被退回的核对后实收加余额单重提时不可切换为不动余额；若口径有误，请先「放弃退回单」再另起新单";
    }
    return base.includedInOpeningDisabledReason.value;
  });

  const postOpeningDisabled = computed(() => postOpeningDisabledReason.value !== null);
  const includedInOpeningDisabled = computed(() => includedInOpeningDisabledReason.value !== null);

  const sameDayReminder = computed<string | null>(() => {
    if (isExternalChannel.value) return null;
    const asOf = anchorAsOfDate.value;
    if (dateZone.value !== "same_day" || !asOf) return null;
    if (lockedTreatment.value === "post_opening_add") {
      return `实际收款日期等于账户最近余额核对日（${asOf}），重提单将按「核对后实收（增加当前余额）」提交财务主管复核。`;
    }
    return base.sameDayReminder.value;
  });

  const datePolicyError = computed<string | null>(() => {
    if (isFutureDate.value) {
      return "实际收款日期不能晚于今日，请核对真实收款日期";
    }
    if (isExternalChannel.value) {
      return includedInOpeningDisabledReason.value;
    }
    const acc = options.account.value;
    if (!acc || dateZone.value === "unknown") return null;
    if (lockedTreatment.value === "post_opening_add" && dateZone.value === "before") {
      return `实际收款日期早于最近余额核对日（${acc.asOfDate}），不能按核对后实收加余额重提；请先对退回单点「放弃退回单」，再另起历史收款新单。`;
    }
    if (lockedTreatment.value === "post_opening_add" && postOpeningDisabled.value) {
      return postOpeningDisabledReason.value;
    }
    return base.datePolicyError.value;
  });

  const willDirectConfirm = computed(() => {
    if (resubmitMode.value) return false;
    if (isExternalChannel.value) return options.externalChannelPolicy.value.directConfirm;
    if (options.openingTreatment.value === "post_opening_add") {
      return Boolean(options.account.value?.directConfirmForPostOpening);
    }
    return Boolean(options.account.value?.directConfirmForHistorical);
  });

  const requiresPasswordForCreate = computed(() => {
    if (resubmitMode.value) return false;
    if (isExternalChannel.value) return options.externalChannelPolicy.value.requiresPassword;
    if (options.openingTreatment.value === "post_opening_add") {
      return Boolean(options.account.value?.requiresPasswordForPostOpening);
    }
    return Boolean(options.account.value?.requiresPasswordForHistorical);
  });

  const openingTreatmentOptions = computed(() => [
    {
      value: "included_in_opening" as const,
      label: isExternalChannel.value
        ? "历史外部已收回（不动系统账户余额，冲抵借款人本金）"
        : "已含在当前核对余额内（不动系统余额，补台账与凭证）",
      disabled: includedInOpeningDisabled.value,
      disabledReason: includedInOpeningDisabledReason.value
    },
    {
      value: "post_opening_add" as const,
      label: "核对后实收（实时增加账户当前余额并新建来源批次）",
      disabled: postOpeningDisabled.value,
      disabledReason: postOpeningDisabledReason.value
    }
  ]);

  watch(
    [
      isExternalChannel,
      anchorAsOfDate,
      () => options.receivedOn.value,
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
          options.openingTreatment.value = "post_opening_add";
        }
        return;
      }
      if (dateZone.value === "same_day") {
        if (
          options.openingTreatment.value === "post_opening_add" &&
          postOpeningDisabled.value &&
          !includedInOpeningDisabled.value
        ) {
          options.openingTreatment.value = "included_in_opening";
        } else if (
          options.openingTreatment.value === "included_in_opening" &&
          includedInOpeningDisabled.value &&
          !postOpeningDisabled.value
        ) {
          options.openingTreatment.value = "post_opening_add";
        }
      }
    },
    { immediate: true }
  );

  return {
    isExternalChannel,
    anchorAsOfDate,
    currentBalanceKnown: base.currentBalanceKnown,
    dateZone,
    isFutureDate,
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

/**
 * 基于已读取的借款人滚动台账或汇总数据，同步调用 `@jiangkong/shared-domain` 的
 * `previewOutboundLoanReductionImpact` 实时计算预计核销本金、新增超收差额及逐笔 FIFO 抵扣明细。
 */
export function computeRealtimeRepaymentImpact(params: {
  counterpartyKey: string;
  amountYuan: string;
  ledger?: OutboundLoanRollingLedger | null;
  summaryFallback?: OutboundLoanRollingSummary | null;
}): OutboundLoanReductionImpactPreview | null {
  const key = params.counterpartyKey.trim();
  if (!key) return null;

  let normalizedAmount: string | null = null;
  try {
    normalizedAmount = normalizeBusinessAmount(params.amountYuan.trim());
  } catch {
    return null;
  }
  if (!normalizedAmount || normalizedAmount === "0.0000") return null;

  const origins: OutboundLoanOriginInput[] = [];
  const writeOffs: OutboundLoanWriteOffInput[] = [];
  const reductions: OutboundLoanReductionInput[] = [];

  if (params.ledger) {
    params.ledger.origins.forEach((origin, index) => {
      origins.push({
        originKind: origin.originKind,
        originId: origin.originId,
        loanId: origin.loanId,
        code: origin.code,
        projectId: origin.projectId,
        projectName: origin.projectName,
        occurredOn: origin.occurredOn,
        createdAt: index + 1,
        principalYuan: origin.principalYuan,
        fundingChannel: origin.fundingChannel,
        sourceCompanyEntityId: origin.sourceCompanyEntityId,
        sourceCompanyEntityName: origin.sourceCompanyEntityName,
        sourceAccountId: origin.sourceAccountId,
        sourceAccountName: origin.sourceAccountName,
        expectedRepayOn: origin.expectedRepayOn,
        borrowerName: origin.borrowerName
      });
      if (isPositiveYuan(origin.confirmedWriteOffYuan)) {
        writeOffs.push({
          id: `wo-confirmed-${index}`,
          originKind: origin.originKind,
          originId: origin.originId,
          amountYuan: origin.confirmedWriteOffYuan,
          status: "approved",
          reversedAt: null
        });
      }
      if (isPositiveYuan(origin.pendingWriteOffYuan)) {
        writeOffs.push({
          id: `wo-pending-${index}`,
          originKind: origin.originKind,
          originId: origin.originId,
          amountYuan: origin.pendingWriteOffYuan,
          status: "approval_pending",
          reversedAt: null
        });
      }
    });
    const summary = params.ledger.summary;
    if (isPositiveYuan(summary.totalConfirmedRepaymentYuan)) {
      reductions.push({
        kind: "repayment",
        id: "existing-repayments",
        amountYuan: summary.totalConfirmedRepaymentYuan,
        status: "confirmed",
        reversedAt: null
      });
    }
    if (isPositiveYuan(summary.totalConfirmedContractOffsetYuan)) {
      reductions.push({
        kind: "contract_offset",
        id: "existing-contract-offsets",
        amountYuan: summary.totalConfirmedContractOffsetYuan,
        status: "confirmed",
        reversedAt: null
      });
    }
    if (isPositiveYuan(summary.totalConfirmedBilateralOffsetYuan)) {
      reductions.push({
        kind: "bilateral_offset",
        id: "existing-bilateral-offsets",
        amountYuan: summary.totalConfirmedBilateralOffsetYuan,
        status: "confirmed",
        reversedAt: null
      });
    }
  } else if (params.summaryFallback) {
    const summary = params.summaryFallback;
    if (isPositiveYuan(summary.totalPrincipalYuan)) {
      origins.push({
        originKind: "backfill_loan",
        originId: "summary-synthetic-origin",
        projectId: null,
        occurredOn: chinaDateOnly(),
        createdAt: 1,
        principalYuan: summary.totalPrincipalYuan,
        fundingChannel: "external_channel"
      });
      if (isPositiveYuan(summary.totalConfirmedWriteOffYuan)) {
        writeOffs.push({
          id: "summary-wo-confirmed",
          originKind: "backfill_loan",
          originId: "summary-synthetic-origin",
          amountYuan: summary.totalConfirmedWriteOffYuan,
          status: "approved",
          reversedAt: null
        });
      }
      if (isPositiveYuan(summary.totalPendingWriteOffYuan)) {
        writeOffs.push({
          id: "summary-wo-pending",
          originKind: "backfill_loan",
          originId: "summary-synthetic-origin",
          amountYuan: summary.totalPendingWriteOffYuan,
          status: "approval_pending",
          reversedAt: null
        });
      }
    }
    if (isPositiveYuan(summary.totalConfirmedRepaymentYuan)) {
      reductions.push({
        kind: "repayment",
        id: "summary-repayments",
        amountYuan: summary.totalConfirmedRepaymentYuan,
        status: "confirmed",
        reversedAt: null
      });
    }
    if (isPositiveYuan(summary.totalConfirmedContractOffsetYuan)) {
      reductions.push({
        kind: "contract_offset",
        id: "summary-contract-offsets",
        amountYuan: summary.totalConfirmedContractOffsetYuan,
        status: "confirmed",
        reversedAt: null
      });
    }
    if (isPositiveYuan(summary.totalConfirmedBilateralOffsetYuan)) {
      reductions.push({
        kind: "bilateral_offset",
        id: "summary-bilateral-offsets",
        amountYuan: summary.totalConfirmedBilateralOffsetYuan,
        status: "confirmed",
        reversedAt: null
      });
    }
  }

  try {
    return previewOutboundLoanReductionImpact({
      counterpartyKey: key,
      origins,
      writeOffs,
      reductions,
      proposedAmountYuan: normalizedAmount,
      proposedKind: "repayment"
    });
  } catch {
    return null;
  }
}
