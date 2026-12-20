import type {
  PaymentExecutionOutboundLoanOffsetReadModel,
  PaymentOutboundLoanOffsetCandidate
} from "../../api/registered-payment-execution.api";
import { centsTextToYuanText, yuanTextToCentsText } from "../../lib/money";
import { formatLedgerStatusToken } from "../../lib/ledger-plain-text";

export const CROSS_PARTY_DIRECTOR_ONLY_NOTICE =
  "跨名抵扣借款需由财务主管本人登录密码确认办理";

export const CROSS_COMPANY_INTER_ENTITY_NOTICE =
  "跨公司抵扣将自动生成对应公司间往来";

export const ZERO_CASH_OFFSET_FINANCE_ONLY_NOTICE =
  "全额抵扣对外出借仅限财务人员（出纳/财务主管）办理";

export function parseNonNegativeYuanToCents(raw: string): bigint | null {
  const trimmed = raw.trim();
  if (!trimmed) return 0n;
  if (trimmed.startsWith("-")) return null;
  try {
    const cents = BigInt(yuanTextToCentsText(trimmed));
    return cents >= 0n ? cents : null;
  } catch {
    return null;
  }
}

export function parsePositiveYuanToCents(raw: string): bigint | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith("-")) return null;
  try {
    const cents = BigInt(yuanTextToCentsText(trimmed));
    return cents > 0n ? cents : null;
  } catch {
    return null;
  }
}

export function centsBigIntToPlainYuan(cents: bigint): string {
  const negative = cents < 0n;
  const abs = negative ? -cents : cents;
  const yuan = abs / 100n;
  const rem = (abs % 100n).toString().padStart(2, "0");
  return `${negative ? "-" : ""}${yuan}.${rem}`;
}

export interface ContractOffsetBreakdown {
  cashPaidCents: bigint | null;
  offsetAmountCents: bigint | null;
  totalSettlementCents: bigint | null;
  isZeroCashFullOffset: boolean;
  exceedsBorrowerRemaining: boolean;
  exceedsContractRemaining: boolean;
}

export function computeContractOffsetBreakdown(params: {
  enabled: boolean;
  cashAmountYuan: string;
  offsetAmountYuan: string;
  selectedCandidate: PaymentOutboundLoanOffsetCandidate | null;
  remainingPayableCents: string;
}): ContractOffsetBreakdown {
  if (!params.enabled) {
    const cash = parseNonNegativeYuanToCents(params.cashAmountYuan);
    const remaining = BigInt(params.remainingPayableCents || "0");
    return {
      cashPaidCents: cash,
      offsetAmountCents: 0n,
      totalSettlementCents: cash,
      isZeroCashFullOffset: false,
      exceedsBorrowerRemaining: false,
      exceedsContractRemaining: cash !== null && cash > remaining
    };
  }

  const cashPaidCents = parseNonNegativeYuanToCents(params.cashAmountYuan);
  const offsetAmountCents = parseNonNegativeYuanToCents(params.offsetAmountYuan);
  const totalSettlementCents =
    cashPaidCents !== null && offsetAmountCents !== null
      ? cashPaidCents + offsetAmountCents
      : null;
  const borrowerMaxCents = params.selectedCandidate
    ? BigInt(params.selectedCandidate.maxOffsetCents)
    : null;
  const remainingCents = BigInt(params.remainingPayableCents || "0");

  return {
    cashPaidCents,
    offsetAmountCents,
    totalSettlementCents,
    isZeroCashFullOffset:
      cashPaidCents === 0n && offsetAmountCents !== null && offsetAmountCents > 0n,
    exceedsBorrowerRemaining:
      borrowerMaxCents !== null &&
      offsetAmountCents !== null &&
      offsetAmountCents > borrowerMaxCents,
    exceedsContractRemaining:
      totalSettlementCents !== null && totalSettlementCents > remainingCents
  };
}

export function resolveCrossCompanyOriginSummary(
  candidate: PaymentOutboundLoanOffsetCandidate | null
): {
  hasCrossCompany: boolean;
  creditorNames: string[];
  hasPublicCash: boolean;
} {
  if (!candidate) {
    return { hasCrossCompany: false, creditorNames: [], hasPublicCash: false };
  }
  const creditorSet = new Set<string>();
  let hasPublicCash = false;
  for (const origin of candidate.origins) {
    if (origin.willCreateInterEntityDebt) {
      creditorSet.add(origin.sourceCompanyEntityName?.trim() || "其他我方公司");
    }
    if (origin.fundingChannel === "public_cash") {
      hasPublicCash = true;
    }
  }
  return {
    hasCrossCompany: creditorSet.size > 0,
    creditorNames: Array.from(creditorSet),
    hasPublicCash
  };
}

export function formatCounterpartyDisplayName(
  borrowerNameSnapshot: string | null | undefined,
  counterpartyKey: string
): string {
  const named = borrowerNameSnapshot?.trim();
  if (named) return named;
  const colonIdx = counterpartyKey.indexOf(":");
  if (colonIdx > 0 && colonIdx < counterpartyKey.length - 1) {
    return counterpartyKey.slice(colonIdx + 1);
  }
  return counterpartyKey || "未登记借款人";
}

export function formatOffsetStatusBadge(status: string): {
  label: string;
  theme: "success" | "danger" | "warning" | "default";
} {
  if (status === "reversed") {
    return { label: "已冲销", theme: "danger" };
  }
  if (status === "confirmed") {
    return { label: "已生效", theme: "success" };
  }
  return { label: formatLedgerStatusToken(status, "处理中"), theme: "default" };
}

export function isZeroCashOffsetRecord(
  offset: PaymentExecutionOutboundLoanOffsetReadModel | null | undefined
): boolean {
  return Boolean(offset && offset.cashPaidCents === "0");
}

export function buildLoanLedgerLink(counterpartyKey?: string | null): string {
  const key = counterpartyKey?.trim();
  return key
    ? `/借款总台账?counterpartyKey=${encodeURIComponent(key)}`
    : "/借款总台账";
}

export interface ValidateOutboundLoanOffsetParams {
  enabled: boolean;
  cashAmountYuan: string;
  offsetAmountYuan: string;
  offsetNote: string;
  crossPartyBasis: string;
  crossPartyConfirmationPassword: string;
  selectedCandidate: PaymentOutboundLoanOffsetCandidate | null;
  remainingPayableCents: string;
  canConfirmCrossParty: boolean;
  canExecuteZeroCashOffset: boolean;
}

export function validateOutboundLoanOffsetForm(
  params: ValidateOutboundLoanOffsetParams
): string | null {
  if (!params.enabled) return null;
  if (!params.selectedCandidate) {
    return "请选择要抵扣的对外出借借款人";
  }

  const isCrossParty = !params.selectedCandidate.isSamePartyMatch;
  if (isCrossParty && !params.canConfirmCrossParty) {
    return CROSS_PARTY_DIRECTOR_ONLY_NOTICE;
  }

  const cashCents = parseNonNegativeYuanToCents(params.cashAmountYuan);
  if (cashCents === null) {
    return "实际打款金额格式不正确，须为大于等于 0 的金额且最多两位小数";
  }

  const offsetCents = parsePositiveYuanToCents(params.offsetAmountYuan);
  if (offsetCents === null) {
    return "请填写大于 0 的抵扣借款金额，最多保留两位小数";
  }

  const maxOffsetCents = BigInt(params.selectedCandidate.maxOffsetCents);
  if (offsetCents > maxOffsetCents) {
    return `抵扣借款金额超过所选借款人当前净待还本金（¥${centsTextToYuanText(params.selectedCandidate.maxOffsetCents)}），请核对`;
  }

  const totalCents = cashCents + offsetCents;
  const remainingCents = BigInt(params.remainingPayableCents || "0");
  if (totalCents > remainingCents) {
    return `实际打款与抵扣借款合计 ¥${centsTextToYuanText(totalCents.toString())} 超过合同当前剩余可付净余额 ¥${centsTextToYuanText(params.remainingPayableCents)}，请核对`;
  }

  if (cashCents === 0n && !params.canExecuteZeroCashOffset) {
    return ZERO_CASH_OFFSET_FINANCE_ONLY_NOTICE;
  }

  const note = params.offsetNote.trim();
  if (!note) {
    return "请填写合同实付抵扣说明";
  }
  if ([...note].length > 500) {
    return "合同实付抵扣说明不能超过 500 个字";
  }

  if (isCrossParty) {
    const basis = params.crossPartyBasis.trim();
    if (!basis) {
      return "跨名抵扣对外出借必须填写跨名扣款依据";
    }
    if ([...basis].length > 1000) {
      return "跨名扣款依据不能超过 1000 个字";
    }
    if (!params.crossPartyConfirmationPassword.trim()) {
      return "请输入财务主管本人登录密码以确认跨名抵扣";
    }
  }

  return null;
}
