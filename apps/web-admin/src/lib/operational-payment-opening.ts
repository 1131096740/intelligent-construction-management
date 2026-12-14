import { formatBeijingDate } from "./date-display";

export type OperationalPaymentOpeningTreatment = "not_included" | "included_in_opening";
export type OperationalPaymentDateZone = "unknown" | "before" | "same_day" | "after";

export interface OperationalPaymentOpeningPolicyInput {
  asOfDate: string | null | undefined;
  balanceYuan: string | null | undefined;
  paidAt: string | null | undefined;
  hasEligibleSources: boolean;
  actionLabel?: string;
}

export interface OperationalPaymentOpeningPolicy {
  dateZone: OperationalPaymentDateZone;
  anchorAsOfDate: string | null;
  paidDay: string | null;
  currentBalanceKnown: boolean;
  includedInOpeningDisabled: boolean;
  includedInOpeningDisabledReason: string | null;
  notIncludedDisabled: boolean;
  notIncludedDisabledReason: string | null;
  forcedTreatment: OperationalPaymentOpeningTreatment | null;
  sameDayReminder: string | null;
}

function extractDateOnly(value: string | null | undefined): string | null {
  if (!value) return null;
  const formatted = formatBeijingDate(value, "");
  return /^\d{4}-\d{2}-\d{2}$/u.test(formatted) ? formatted : null;
}

/**
 * 运营实付（费用报销 BX / 零星费用 LXFY / 零星材料 LXFK）与员工暂支放款（JK）的
 * 核对基准日三态防错规则（以所选账户最新已确认 asOfDate 为界）：
 * - paidAt < asOfDate：自动锁定「已含在当前核对余额内（不动余额）」，禁用扣余额；
 * - paidAt === asOfDate：余额已知且有可用来源时允许二选一，否则仅允许已含期初；
 * - paidAt > asOfDate：自动锁定「核对后实付（扣减余额）」，禁用已含期初；
 * - 账户余额未知（balanceYuan === null）时禁用扣余额，允许已含期初历史核销。
 */
export function resolveOperationalPaymentOpeningPolicy(
  input: OperationalPaymentOpeningPolicyInput
): OperationalPaymentOpeningPolicy {
  const label = input.actionLabel ?? "付款";
  const anchorAsOfDate = extractDateOnly(input.asOfDate);
  const paidDay = extractDateOnly(input.paidAt);
  const currentBalanceKnown =
    input.balanceYuan !== null &&
    input.balanceYuan !== undefined &&
    String(input.balanceYuan).trim().length > 0;

  let dateZone: OperationalPaymentDateZone = "unknown";
  if (anchorAsOfDate && paidDay) {
    if (paidDay < anchorAsOfDate) dateZone = "before";
    else if (paidDay === anchorAsOfDate) dateZone = "same_day";
    else dateZone = "after";
  }

  let includedInOpeningDisabledReason: string | null = null;
  if (!anchorAsOfDate) {
    includedInOpeningDisabledReason = "所选账户尚未完成余额核对登记";
  } else if (dateZone === "after") {
    includedInOpeningDisabledReason = `实际${label}日期（${paidDay}）晚于该账户核对日（${anchorAsOfDate}），尚未含在当前核对余额内，必须按核对后实付扣减余额`;
  }

  let notIncludedDisabledReason: string | null = null;
  if (!anchorAsOfDate) {
    notIncludedDisabledReason = "所选账户尚未完成余额核对登记";
  } else if (dateZone === "before") {
    notIncludedDisabledReason = `实际${label}日期（${paidDay}）早于该账户核对日（${anchorAsOfDate}），该笔支出已含在当前核对余额内，不可重复扣减当前余额`;
  } else if (!currentBalanceKnown) {
    notIncludedDisabledReason = `该账户当前余额待核对（未知），暂不可扣减余额；核对日前的历史${label}请选择「已含在当前核对余额内」`;
  } else if (!input.hasEligibleSources) {
    notIncludedDisabledReason = `该账户暂无适用于本单的可用资金来源，无法扣减余额；如已在核对前完成线下${label}，请选择「已含在当前核对余额内」`;
  }

  const includedInOpeningDisabled = includedInOpeningDisabledReason !== null;
  const notIncludedDisabled = notIncludedDisabledReason !== null;

  let forcedTreatment: OperationalPaymentOpeningTreatment | null = null;
  if (dateZone === "before") {
    forcedTreatment = "included_in_opening";
  } else if (dateZone === "after") {
    forcedTreatment = "not_included";
  } else if (dateZone === "same_day" && notIncludedDisabled && !includedInOpeningDisabled) {
    forcedTreatment = "included_in_opening";
  }

  const sameDayReminder =
    dateZone === "same_day" && anchorAsOfDate
      ? `实际${label}日期等于该账户最近核对日（${anchorAsOfDate}）：请核实该笔${label}是在当日余额盘点核对前已线下付讫（选「已含在当前核对余额内」，不动余额），还是核对之后实时支付（选「核对后实付」，扣减余额）。`
      : null;

  return {
    dateZone,
    anchorAsOfDate,
    paidDay,
    currentBalanceKnown,
    includedInOpeningDisabled,
    includedInOpeningDisabledReason,
    notIncludedDisabled,
    notIncludedDisabledReason,
    forcedTreatment,
    sameDayReminder
  };
}

export function validateOperationalPaymentOpeningSelection(
  policy: OperationalPaymentOpeningPolicy,
  openingTreatment: OperationalPaymentOpeningTreatment,
  openingReason: string
): string | null {
  if (openingTreatment === "included_in_opening") {
    if (policy.includedInOpeningDisabled) {
      return policy.includedInOpeningDisabledReason ?? "当前日期不可选择已含在当前核对余额内";
    }
    if (!openingReason.trim()) {
      return "请填写已含在当前核对余额内的核对说明（例如：2026-12-07 核对前已线下付讫）";
    }
    return null;
  }
  if (policy.notIncludedDisabled) {
    return policy.notIncludedDisabledReason ?? "当前不可选择扣减账户余额";
  }
  return null;
}
