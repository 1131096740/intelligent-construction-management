import type { RoleKey } from "@jiangkong/shared-domain";
import { computed, watch, type Ref } from "vue";
import type {
  OutboundLoanDeductOpeningTreatment,
  OutboundLoanFundingChannel
} from "../../../api/outbound-loan.api";
import {
  useFundAccountOpeningTreatment,
  type FundAccountOpeningContext,
  type OpeningDateZone
} from "../../../lib/use-fund-account-opening-treatment";
import { formatLoanLedgerYuan, parseYuanTenThousandths } from "../loan-ledger.helpers";
import { formatLedgerRoleLabel } from "../../../lib/ledger-plain-text";

export const OUTBOUND_LOAN_ROLE_LABELS: Readonly<Partial<Record<RoleKey, string>>> = {
  chairman: "董事长",
  general_manager: "总经理",
  deputy_general_manager: "副总经理",
  project_manager: "项目经理",
  contract_director: "合同主管",
  contract_staff: "合同专员",
  budget_director: "预算主管",
  budget_staff: "预算专员",
  finance_director: "财务主管",
  finance_accountant: "会计",
  finance_staff: "出纳",
  material_director: "材料主管",
  material_staff: "材料专员",
  engineering_department_director: "工程部主管",
  engineering_department_member: "工程部成员",
  engineering_director: "工程主管",
  engineering_foreman: "施工员",
  engineering_tech: "技术负责人",
  comprehensive_director: "综合部主管",
  comprehensive_staff: "综合部职员",
  employee: "普通员工",
  super_admin: "系统管理员"
};

export function formatOutboundLoanRoleLabel(roleKey: string | null | undefined): string {
  if (!roleKey) return "—";
  return OUTBOUND_LOAN_ROLE_LABELS[roleKey as RoleKey] ?? formatLedgerRoleLabel(roleKey, "审批岗位");
}

export function formatAccountBalanceYuan(value: string | null | undefined): string {
  if (value === null || value === undefined || value === "") return "待核对";
  return formatLoanLedgerYuan(value);
}

export function parseYuanToTenThousandths(value: string | null | undefined): bigint | null {
  return parseYuanTenThousandths(value);
}

export function formatTenThousandthsToDecimal(units: bigint): string {
  const negative = units < 0n;
  const abs = negative ? -units : units;
  const intPart = (abs / 10000n).toString();
  const fracPart = (abs % 10000n).toString().padStart(4, "0");
  return `${negative ? "-" : ""}${intPart}.${fracPart}`;
}

export interface OutboundLoanDeductAccountContext {
  asOfDate: string | null;
  balanceYuan: string | null;
  hasPendingCorrection?: boolean;
  hasAmbiguousHold?: boolean;
  allowedOpeningTreatments?: OutboundLoanDeductOpeningTreatment[];
  canDeductPostOpening?: boolean;
  canRecordHistorical?: boolean;
  directConfirmForPostOpening?: boolean;
  directConfirmForHistorical?: boolean;
  requiresPasswordForPostOpening?: boolean;
  requiresPasswordForHistorical?: boolean;
}

export interface UseOutboundLoanDeductOpeningTreatmentOptions {
  fundingChannel: Ref<OutboundLoanFundingChannel>;
  account: Ref<OutboundLoanDeductAccountContext | null>;
  externalChannelPolicy: Ref<{
    allowed: boolean;
    directConfirm: boolean;
    requiresPassword: boolean;
  }>;
  occurredOn: Ref<string>;
  openingTreatment: Ref<OutboundLoanDeductOpeningTreatment>;
  isResubmit?: Ref<boolean>;
  lockedResubmitTreatment?: Ref<OutboundLoanDeductOpeningTreatment | null>;
}

export function useOutboundLoanDeductOpeningTreatment(
  options: UseOutboundLoanDeductOpeningTreatmentOptions
) {
  const isExternalChannel = computed(() => options.fundingChannel.value === "external_channel");
  const resubmitMode = computed(() => Boolean(options.isResubmit?.value));
  const lockedTreatment = computed<OutboundLoanDeductOpeningTreatment | null>(() =>
    resubmitMode.value ? (options.lockedResubmitTreatment?.value ?? null) : null
  );

  const baseAccountRef = computed<FundAccountOpeningContext | null>(() => {
    if (isExternalChannel.value) return null;
    const acc = options.account.value;
    if (!acc) return null;
    return {
      asOfDate: acc.asOfDate,
      balanceYuan: acc.balanceYuan,
      pendingReview: Boolean(acc.hasPendingCorrection || acc.hasAmbiguousHold),
      allowedOpeningTreatments: acc.allowedOpeningTreatments,
      canRegisterPostOpening: acc.canDeductPostOpening,
      canRegisterHistorical: acc.canRecordHistorical,
      directConfirmForHistorical: acc.directConfirmForHistorical,
      requiresPasswordForHistorical: acc.requiresPasswordForHistorical
    };
  });

  const baseIsHistoricalResubmit = computed(
    () => resubmitMode.value && lockedTreatment.value === "included_in_opening"
  );

  const base = useFundAccountOpeningTreatment<OutboundLoanDeductOpeningTreatment>({
    account: baseAccountRef,
    receivedOn: options.occurredOn,
    openingTreatment: options.openingTreatment,
    isResubmit: baseIsHistoricalResubmit,
    receiptLabel: "对外出借",
    direction: "deduct"
  });

  const dateZone = computed<OpeningDateZone>(() =>
    isExternalChannel.value ? "unknown" : base.dateZone.value
  );

  const postOpeningDisabledReason = computed<string | null>(() => {
    if (isExternalChannel.value) {
      return "非系统登记渠道（历史外部出款）永不扣减系统账户余额";
    }
    if (lockedTreatment.value === "included_in_opening") {
      return "被退回的不动余额补录单重提时不可切换为扣余额；若实为核对日后出款，请先「放弃退回单」再另起新单";
    }
    const acc = options.account.value;
    if (acc?.hasAmbiguousHold) {
      return "该账户存在未决划转占用，暂不可办理核对后扣减余额";
    }
    return base.postOpeningDisabledReason.value;
  });

  const includedInOpeningDisabledReason = computed<string | null>(() => {
    if (isExternalChannel.value) {
      if (!options.externalChannelPolicy.value.allowed) {
        return "当前岗位无权办理非系统外部渠道补录已出借";
      }
      if (lockedTreatment.value === "post_opening_deduct") {
        return "原待复核单据为核对后扣余额出款，不可改为非系统外部出款；请先「放弃退回单」再另起新单";
      }
      return null;
    }
    if (lockedTreatment.value === "post_opening_deduct") {
      return "被退回的核对后扣余额补录单重提时不可切换为不动余额；若口径有误，请先「放弃退回单」再另起新单";
    }
    return base.includedInOpeningDisabledReason.value;
  });

  const postOpeningDisabled = computed(() => postOpeningDisabledReason.value !== null);
  const includedInOpeningDisabled = computed(() => includedInOpeningDisabledReason.value !== null);

  const sameDayReminder = computed<string | null>(() => {
    if (isExternalChannel.value) return null;
    const asOf = base.anchorAsOfDate.value;
    if (dateZone.value !== "same_day" || !asOf) return null;
    if (lockedTreatment.value === "post_opening_deduct") {
      return `实际出借日期等于账户最近余额核对日（${asOf}），重提单将按「核对后实付（扣减当前余额）」重新分摊来源批次并提交财务主管复核。`;
    }
    return base.sameDayReminder.value;
  });

  const datePolicyError = computed<string | null>(() => {
    if (isExternalChannel.value) {
      return includedInOpeningDisabledReason.value;
    }
    const acc = options.account.value;
    if (!acc || dateZone.value === "unknown") return null;
    if (lockedTreatment.value === "post_opening_deduct" && dateZone.value === "before") {
      return `实际出借日期早于最近余额核对日（${acc.asOfDate}），不能按核对后扣余额重提；请先对退回单点「放弃退回单」，再另起历史补录新单。`;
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
    return base.datePolicyError.value;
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
        ? "历史外部出款（不动系统账户余额，仅计入对外出借本金台账）"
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
    [isExternalChannel, lockedTreatment],
    () => {
      if (isExternalChannel.value) {
        options.openingTreatment.value = "included_in_opening";
      } else if (lockedTreatment.value) {
        options.openingTreatment.value = lockedTreatment.value;
      }
    },
    { immediate: true }
  );

  return {
    isExternalChannel,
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
