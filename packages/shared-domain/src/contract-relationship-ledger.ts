import type { ContractRelationship } from "./contract-relationship";
export type ContractLedgerSection = "contracts" | "settlements" | "payments" | "receipts";
export type ContractRelationshipLedgerSourceMode =
  | "approved_new_contract"
  | "post_sign_record"
  | "legacy_takeover"
  | "signed_settlement"
  | "legacy_system_settlement"
  | "company_execution"
  | "affiliate_payment"
  | "proxy_execution"
  | "temp_advance_conversion";
export type PaymentLedgerVoucherStatus = "uploaded" | "pending" | "exempt" | "not_applicable";
export interface ContractRelationshipLedgerRow {
  id: string;
  /** 仅 Contract 体系行携带真实 Contract.id（区别于行主键 id 可能为 ContractVersion.id）。 */
  contractId?: string | null;
  /** 仅付款申请实付行携带关联 PaymentRequest.id。 */
  paymentRequestId?: string | null;
  projectId: string; projectName: string; section: ContractLedgerSection;
  relationship: ContractRelationship; relationshipLabel: string;
  reference: string; name: string; signingParty: string; counterparty: string;
  companyEntityId: string | null; involvedCompanyIds?: string[]; actualPayer: string | null;
  documentAmountCents?: string;
  /** Exact four-place original document amount when a 4-decimal contract row is adjusted or reviewed. */
  documentAmountYuan?: string;
  /** Exact four-place amount when this fact uses the new settlement protocol. */
  amountYuan?: string;
  amountCents: string | null; amountLabel: string; occurredAt: string;
  statusLabel: string; accountingEffect: string; detailPath: string;
  sourceMode?: ContractRelationshipLedgerSourceMode;
  voucherStatus?: PaymentLedgerVoucherStatus;
  voucherStatusLabel?: string;
  approvalApplicationId?: string | null;
  initiatorName?: string | null;
  createdAt?: string | null;
}
export interface ContractRelationshipLedger {
  readAt: string;
  asOf?: string;
  companies?: Array<{ id: string; name: string }>;
  rows: ContractRelationshipLedgerRow[];
  totals: Array<{ relationship: ContractRelationship; label: string; knownAmountCents: string; knownAmountYuan?: string; unknownAmountCount: number; count: number }>;
  notice: string;
}
