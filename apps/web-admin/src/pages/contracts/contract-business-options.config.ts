import {
  isDirectPaymentContract,
  type ContractBusinessOptionReadModel
} from "@jiangkong/shared-domain";
import type {
  CreatePaymentRequestPayload
} from "../../api/core-flow-read.api";
import type { PaymentCreateSourceType } from "../payments/payment-list.config";
import { formatCentsDisplay, yuanTextToCentsText } from "../../lib/money";

function centsToYuanText(value: string | bigint): string {
  const formatted = formatCentsDisplay(value, { emptyText: "" });
  if (!formatted) {
    throw new Error("金额数据格式不正确，请刷新后重试");
  }
  return formatted;
}

function yuanToCents(
  value: string,
  label: string,
  options: { allowZero?: boolean } = {}
): string {
  const trimmed = value.trim();
  if (!trimmed && options.allowZero) {
    return "0";
  }
  let amountCents: string;
  try {
    amountCents = yuanTextToCentsText(trimmed);
  } catch {
    throw new Error(`${label}必须是非负数字，最多保留两位小数`);
  }
  if (!options.allowZero && amountCents === "0") {
    throw new Error(`${label}必须大于 0`);
  }
  return amountCents;
}

export interface BusinessSelectOption<T> {
  label: string;
  value: string;
  disabled: boolean;
  hint: string;
  record: T;
}

export interface PaymentCreateBusinessForm {
  sourceType: PaymentCreateSourceType;
  paymentTermsStageId?: string;
  textAgreement?: { paymentTermsVersionId: string; fingerprint: string };
  paymentMatter?: string;
  amountCalculationExplanation?: string;
  signedSettlementId?: string;
  affiliateContractFactId?: string;
  affiliateSettlementFactId?: string;
  code: string;
  requestedAmountYuan: string;
}

export type SettlementBusinessOption =
  ContractBusinessOptionReadModel["settlements"][number];

export function contractOptionValue(contract: ContractBusinessOptionReadModel): string {
  return contract.contractVersionId ?? contract.affiliateContractFactId ?? contract.contractId;
}

export function toContractSelectOptions(
  contracts: ContractBusinessOptionReadModel[],
  mode: "settlement" | "payment"
): Array<BusinessSelectOption<ContractBusinessOptionReadModel>> {
  const enabled: Array<BusinessSelectOption<ContractBusinessOptionReadModel>> = [];
  const disabled: Array<BusinessSelectOption<ContractBusinessOptionReadModel>> = [];

  for (const contract of contracts) {
    const option: BusinessSelectOption<ContractBusinessOptionReadModel> = {
      label: contractOptionLabel(contract),
      value: contractOptionValue(contract),
      disabled: mode === "settlement" ? !contract.canCreateSettlement : !contract.canCreatePayment,
      hint:
        mode === "settlement"
          ? contract.settlementUnavailableReason ?? contractOptionHint(contract)
          : contract.paymentUnavailableReason ?? contractOptionHint(contract),
      record: contract
    };
    if (option.disabled) {
      disabled.push(option);
    } else {
      enabled.push(option);
    }
  }

  return [...enabled, ...disabled];
}

export function toSettlementSelectOptions(
  contract: ContractBusinessOptionReadModel | null
): Array<BusinessSelectOption<SettlementBusinessOption>> {
  return (contract?.settlements ?? []).map((settlement) => ({
    label: `${settlement.settlementNo} · ${settlement.periodLabel} · ${centsToYuanText(settlement.amountCents)}`,
    value: settlement.settlementId,
    disabled: !settlement.canCreatePayment,
    hint: settlement.unavailableReason ?? `${settlement.statusLabel} · 可发起单结算付款`,
    record: settlement
  }));
}

export function contractOptionLabel(contract: ContractBusinessOptionReadModel): string {
  const modeSuffix =
    contract.canApplyContractDirectPayment === true ||
    isDirectPaymentContract(contract.contractTypeKey, contract.settlementMode)
      ? "[免结算直付]"
      : "[需结算]";
  const base = `${contract.contractNo} · ${contract.contractName} · ${contract.counterparty} ${modeSuffix}`;
  if (contract.contractSourceKind === "affiliate_contract_fact") {
    return `[表外 · 施工企业签约] ${base}`;
  }
  return base;
}

export function contractOptionHint(contract: ContractBusinessOptionReadModel): string {
  const takeover = contract.takeoverStatusLabel
    ? ` · ${contract.takeoverStatusLabel}`
    : "";
  const amountText = contract.amountCents ? centsToYuanText(contract.amountCents) : "无固定总价";
  return `${contract.sourceLabel}${takeover} · ${contract.contractStatusLabel} · ${amountText}`;
}

export function findContractOption(
  contracts: ContractBusinessOptionReadModel[],
  value: string
): ContractBusinessOptionReadModel | null {
  return contracts.find((contract) => contractOptionValue(contract) === value) ?? null;
}

export function findPreselectedPaymentContract(
  contracts: ContractBusinessOptionReadModel[],
  requested: string
): ContractBusinessOptionReadModel | null {
  const normalized = requested.trim();
  if (!normalized) return null;
  return (
    contracts.find((contract) =>
      [
        contract.contractId,
        contract.contractVersionId,
        contract.affiliateContractFactId,
        contract.affiliateContractLedgerId,
        contract.contractNo
      ]
        .filter((candidate): candidate is string => Boolean(candidate))
        .includes(normalized)
    ) ?? null
  );
}

export function findSettlementOption(
  contract: ContractBusinessOptionReadModel | null,
  settlementId: string
): SettlementBusinessOption | null {
  return contract?.settlements.find((settlement) => settlement.settlementId === settlementId) ?? null;
}

export function buildPaymentCreatePayload(
  contract: ContractBusinessOptionReadModel | null,
  settlement: SettlementBusinessOption | null,
  form: PaymentCreateBusinessForm
): CreatePaymentRequestPayload {
  const commonPayload = {
    sourceType: form.sourceType,
    code: requiredText(form.code, "付款编号"),
    requestedAmountCents: yuanToCents(form.requestedAmountYuan, "申请金额"),
    ...(contract?.paymentSubjectType === "affiliate"
      ? { paymentSubjectType: "affiliate" as const }
      : {})
  };
  const optionalMatterField = form.paymentMatter?.trim()
    ? { paymentMatter: form.paymentMatter.trim() }
    : {};
  const optionalExplanationField = form.amountCalculationExplanation?.trim()
    ? { amountCalculationExplanation: form.amountCalculationExplanation.trim() }
    : {};

  if (form.sourceType === "affiliate_settlement_fact") {
    if (!contract?.canCreatePayment) {
      throw new Error(contract?.paymentUnavailableReason ?? "请选择可付款表外合同");
    }
    const affiliateContractFactId = requiredText(
      form.affiliateContractFactId ?? contract.affiliateContractFactId ?? "",
      "表外合同"
    );
    const affiliateSettlementFactId = requiredText(
      form.affiliateSettlementFactId ?? "",
      "表外合同已确认结算"
    );
    return {
      ...commonPayload,
      paymentSubjectType: "affiliate",
      affiliateContractFactId,
      affiliateSettlementFactId,
      ...optionalMatterField,
      ...optionalExplanationField
    };
  }

  if (form.sourceType === "affiliate_direct_payment") {
    if (!contract?.canCreatePayment) {
      throw new Error(contract?.paymentUnavailableReason ?? "请选择可付款表外合同");
    }
    const affiliateContractFactId = requiredText(
      form.affiliateContractFactId ?? contract.affiliateContractFactId ?? "",
      "表外合同"
    );
    return {
      ...commonPayload,
      paymentSubjectType: "affiliate",
      affiliateContractFactId,
      paymentMatter: requiredText(form.paymentMatter ?? "", "付款事项"),
      amountCalculationExplanation: requiredText(
        form.amountCalculationExplanation ?? "",
        "金额计算说明"
      )
    };
  }

  if (form.sourceType === "settlement") {
    if (!contract?.canCreatePayment) {
      throw new Error(contract?.paymentUnavailableReason ?? "请选择可付款合同");
    }
    if (!settlement?.canCreatePayment) {
      throw new Error(settlement?.unavailableReason ?? "请选择可付款结算");
    }
    return {
      ...commonPayload,
      settlementId: settlement.settlementId,
      ...optionalMatterField,
      ...optionalExplanationField
    };
  }

  if (form.sourceType === "signed_settlement") {
    if (!contract?.canCreatePayment) {
      throw new Error(contract?.paymentUnavailableReason ?? "请选择可付款合同");
    }
    const signedSettlementId = requiredText(
      form.signedSettlementId ?? "",
      "最近确认的已签结算"
    );
    return {
      ...commonPayload,
      signedSettlementId,
      ...optionalMatterField,
      ...optionalExplanationField
    };
  }

  if (!contract?.contractVersionId || !contract.canCreatePayment) {
    throw new Error(contract?.paymentUnavailableReason ?? "请选择可付款合同");
  }

  if (form.sourceType === "contract_due" && form.textAgreement) {
    return {
      ...commonPayload,
      contractVersionId: contract.contractVersionId,
      paymentTermsVersionId: form.textAgreement.paymentTermsVersionId,
      expectedAgreementFingerprint: form.textAgreement.fingerprint,
      paymentMatter: requiredText(form.paymentMatter ?? "", "付款事项"),
      amountCalculationExplanation: requiredText(form.amountCalculationExplanation ?? "", "金额计算说明")
    };
  }
  if (form.sourceType === "contract_advance") {
    return {
      ...commonPayload,
      contractVersionId: contract.contractVersionId,
      paymentMatter: requiredText(form.paymentMatter ?? "", "付款事项"),
      amountCalculationExplanation: requiredText(form.amountCalculationExplanation ?? "", "金额计算说明")
    };
  }
  if (form.sourceType === "contract_due" && !form.paymentTermsStageId?.trim()) {
    throw new Error("请选择合同已冻结的付款阶段");
  }

  return {
    ...commonPayload,
    contractVersionId: contract.contractVersionId,
    ...(form.sourceType === "contract_due"
      ? { paymentTermsStageId: form.paymentTermsStageId!.trim() }
      : {}),
    ...optionalMatterField,
    ...optionalExplanationField
  };
}

function requiredText(raw: string, label: string) {
  const value = raw.trim();
  if (!value) {
    throw new Error(`${label}不能为空`);
  }

  return value;
}
