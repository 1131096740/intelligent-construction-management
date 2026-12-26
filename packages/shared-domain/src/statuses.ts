export const CONTRACT_VERSION_STATUSES = [
  "draft",
  "in_approval",
  "approval_rejected",
  "approved_pending_seal",
  "in_seal",
  "seal_approved_pending_archive",
  "pending_archive_confirm",
  "effective",
  "superseded",
  "voided",
  "abandoned",
  "deleting"
] as const;

export type ContractVersionStatus = (typeof CONTRACT_VERSION_STATUSES)[number];

/**
 * Contract statuses where the latest completed approval form is downloadable.
 * Note: `"approved"` and `"sealed_pending_archive"` are retained strictly as
 * legacy read-compatibility aliases for historical persisted records.
 */
export const CONTRACT_APPROVAL_FORM_AVAILABLE_STATUSES = [
  "approved",
  "approved_pending_seal",
  "in_seal",
  "seal_approved_pending_archive",
  "sealed_pending_archive",
  "pending_archive_confirm",
  "effective",
  "superseded",
  "voided"
] as const;

export const SETTLEMENT_ELIGIBLE_CONTRACT_STATUSES = ["effective"] as const satisfies readonly ContractVersionStatus[];

export const SETTLEMENT_STATUSES = [
  "draft",
  "in_approval",
  "approval_pending",
  "approval_rejected",
  "withdrawn",
  "pending_generation",
  "approved_pending_archive",
  "archive_pending",
  "pending_archive_confirm",
  "effective",
  "partially_paid",
  "paid",
  "voided"
] as const;

export type SettlementStatus = (typeof SETTLEMENT_STATUSES)[number];

/** Legacy persisted settlement status values mapped to their canonical status. */
export const SETTLEMENT_STATUS_ALIASES = Object.freeze({
  archive_pending: "pending_archive_confirm",
  in_approval: "approval_pending"
} as const satisfies Readonly<Partial<Record<SettlementStatus, SettlementStatus>>>);

/** DB read-compatibility list for historical + canonical pending-archive settlement rows. */
export const SETTLEMENT_PENDING_ARCHIVE_DB_VALUES = Object.freeze([
  "pending_archive_confirm",
  "archive_pending"
] as const satisfies readonly SettlementStatus[]);

/** DB read-compatibility list for historical + canonical in-approval settlement rows. */
export const SETTLEMENT_IN_APPROVAL_DB_VALUES = Object.freeze([
  "approval_pending",
  "in_approval"
] as const satisfies readonly SettlementStatus[]);

export function normalizeSettlementStatus(status: SettlementStatus): SettlementStatus;
export function normalizeSettlementStatus(status: string): string;
export function normalizeSettlementStatus(status: string): string {
  return (
    SETTLEMENT_STATUS_ALIASES[
      status as keyof typeof SETTLEMENT_STATUS_ALIASES
    ] ?? status
  );
}

export function isSettlementPendingArchiveStatus(
  status: string | null | undefined
): boolean {
  return status === "pending_archive_confirm" || status === "archive_pending";
}

export function isSettlementInApprovalStatus(
  status: string | null | undefined
): boolean {
  return status === "approval_pending" || status === "in_approval";
}

export const SETTLEMENT_IN_PROGRESS_STATUSES = [
  "draft",
  "in_approval",
  "approval_pending",
  "approval_rejected",
  "withdrawn",
  "pending_generation",
  "approved_pending_archive",
  "archive_pending",
  "pending_archive_confirm"
] as const satisfies readonly SettlementStatus[];

export const SETTLEMENT_OCCUPANCY_STATUSES = [
  "in_approval",
  "approval_pending",
  "pending_generation",
  "approved_pending_archive",
  "archive_pending",
  "pending_archive_confirm",
  "effective",
  "partially_paid",
  "paid"
] as const satisfies readonly SettlementStatus[];

export const PAYMENT_ELIGIBLE_SETTLEMENT_STATUSES = [
  "effective",
  "partially_paid"
] as const satisfies readonly SettlementStatus[];

export const PAYMENT_REQUEST_STATUSES = [
  "draft",
  "approval_pending",
  "in_approval",
  "approval_rejected",
  "withdrawn",
  "approved_pending_payment",
  "partially_paid",
  "paid",
  "voided",
  "abandoned"
] as const;

export type PaymentRequestStatus = (typeof PAYMENT_REQUEST_STATUSES)[number];

export const ASYNC_DOCUMENT_JOB_STATUSES = Object.freeze([
  "queued",
  "processing",
  "succeeded",
  "failed",
  "stale"
] as const);

export type AsyncDocumentJobStatus = (typeof ASYNC_DOCUMENT_JOB_STATUSES)[number];

/** Legacy persisted async document job statuses mapped to their canonical status. */
export const ASYNC_DOCUMENT_JOB_STATUS_ALIASES = Object.freeze({
  success: "succeeded"
} as const satisfies Readonly<Record<string, AsyncDocumentJobStatus>>);

/**
 * DB read-compatibility list for historical (`"success"`) and canonical (`"succeeded"`)
 * `ContractGeneratedDocument` rows.
 */
export const ASYNC_DOCUMENT_JOB_SUCCESS_DB_VALUES = Object.freeze([
  "succeeded",
  "success"
] as const);

export function isAsyncDocumentJobStatus(
  status: unknown
): status is AsyncDocumentJobStatus {
  return ASYNC_DOCUMENT_JOB_STATUSES.includes(status as AsyncDocumentJobStatus);
}

export function normalizeAsyncDocumentJobStatus(
  status: AsyncDocumentJobStatus
): AsyncDocumentJobStatus;
export function normalizeAsyncDocumentJobStatus(status: string): string;
export function normalizeAsyncDocumentJobStatus(status: string): string {
  return (
    ASYNC_DOCUMENT_JOB_STATUS_ALIASES[
      status as keyof typeof ASYNC_DOCUMENT_JOB_STATUS_ALIASES
    ] ?? status
  );
}

export function isAsyncDocumentJobSucceeded(
  status: string | null | undefined
): boolean {
  return status === "succeeded" || status === "success";
}

export function canCreateSettlementFromContractStatus(status: ContractVersionStatus): boolean {
  return SETTLEMENT_ELIGIBLE_CONTRACT_STATUSES.some((eligibleStatus) => eligibleStatus === status);
}

export function canUseCurrentContractApprovalForm(
  status: string | null | undefined
): boolean {
  return CONTRACT_APPROVAL_FORM_AVAILABLE_STATUSES.some(
    (availableStatus) => availableStatus === status
  );
}

export function canCreatePaymentFromSettlementStatus(status: SettlementStatus): boolean {
  return PAYMENT_ELIGIBLE_SETTLEMENT_STATUSES.some((eligibleStatus) => eligibleStatus === status);
}
