const CONTRACT_PARTY_BUSINESS_TYPES = new Set([
  "contract_version",
  "contract",
  "contract_seal",
  "contract_archive",
  "contract_takeover",
  "takeover_review",
  "settlement",
  "settlement_archive",
  "contract_work_completion",
  "external_contract_application",
  "external_contract_seal",
  "external_contract_archive",
  "archive"
]);

const OUTBOUND_LOAN_PARTY_BUSINESS_TYPES = new Set([
  "outbound_loan",
  "outbound_loan_write_off",
  "outbound_loan_backfill",
  "outbound_loan_repayment",
  "loan_bilateral_offset"
]);

const SINGLE_SIDE_APPROVAL_BUSINESS_TYPES = new Set([
  "operating_cost_attribution",
  "operating_cost_attribution_confirmation",
  "spot_procurement_version",
  "general_procurement"
]);

export function isSingleSideApprovalBusinessType(businessType: string | null | undefined): boolean {
  const key = typeof businessType === "string" ? businessType.trim() : "";
  return SINGLE_SIDE_APPROVAL_BUSINESS_TYPES.has(key);
}

export function resolveApprovalPartyLabels(businessType: string): {
  payerLabel: string;
  payeeLabel: string;
} {
  const key = typeof businessType === "string" ? businessType.trim() : "";
  if (
    CONTRACT_PARTY_BUSINESS_TYPES.has(key) ||
    key.startsWith("contract_") ||
    key.startsWith("settlement_") ||
    key.startsWith("external_contract_")
  ) {
    return { payerLabel: "甲方", payeeLabel: "乙方" };
  }
  if (key === "company_transfer") {
    return { payerLabel: "调出方", payeeLabel: "调入方" };
  }
  if (OUTBOUND_LOAN_PARTY_BUSINESS_TYPES.has(key) || key.startsWith("outbound_loan")) {
    return { payerLabel: "出借方", payeeLabel: "借款方" };
  }
  if (key === "expense_claim") {
    return { payerLabel: "付款/承担方", payeeLabel: "收款/报销人" };
  }
  return { payerLabel: "付款方", payeeLabel: "收款方" };
}
