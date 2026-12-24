import { apiFetch } from "./api-fetch";
import { extractApiErrorMessage, extractResponseRequestId } from "./error-message";

async function readError(response: Response, fallback: string): Promise<string> {
  let payload: unknown = null;
  try {
    const raw = await response.clone().text();
    const trimmed = raw.trim();
    if (trimmed) {
      try {
        payload = JSON.parse(trimmed);
      } catch {
        payload = trimmed;
      }
    }
  } catch {
    payload = null;
  }
  const requestId = extractResponseRequestId(response.headers, payload);
  return extractApiErrorMessage(payload, response.status, fallback, requestId);
}

export interface CounterpartyStatementSupplementalItem {
  sequenceNo: number;
  summary: string;
  amountDeltaCents: string;
  amountDeltaYuan: string;
  amountDeltaDisplay: string;
  confirmedAt: string | null;
}

export interface CounterpartyStatementSettlementItem {
  id: string;
  code: string;
  periodLabel: string;
  source: "system" | "signed_settlement" | "historical_takeover";
  effectiveDate: string | null;
  amountCents: string;
  amountYuan: string;
  amountDisplay: string;
  payableAmountCents?: string;
  payableAmountYuan?: string;
  payableAmountDisplay?: string;
  retentionWithheldCents?: string;
  retentionWithheldYuan?: string;
  retentionWithheldDisplay?: string;
  deductionAmountCents?: string;
  deductionAmountYuan?: string;
  deductionAmountDisplay?: string;
}

export interface CounterpartyStatementPaymentItem {
  id: string;
  paidDate: string;
  payerCompanyName: string;
  paymentMethodSummary: string;
  amountCents: string;
  amountYuan: string;
  amountDisplay: string;
  source:
    | "payment_execution"
    | "project_proxy_payment"
    | "temporary_advance_conversion"
    | "historical_takeover"
    | "payment_refund";
  isRefund?: boolean;
  cashPaidCents?: string;
  cashPaidDisplay?: string;
  offsetAmountCents?: string;
  offsetAmountDisplay?: string;
}

export interface CounterpartyStatementInvoiceItem {
  id: string;
  issueDate: string;
  invoiceNumber: string;
  invoiceTypeLabel: string;
  taxRateDisplay: string;
  amountCents: string;
  amountYuan: string;
  amountDisplay: string;
}

export interface CounterpartyStatementReadModel {
  statementNo: string;
  asOfDate: string;
  generatedAt: string;
  projectId: string;
  projectName: string;
  projectCode: string | null;
  contractId: string;
  contractCode: string;
  contractName: string;
  contractRelationship: "downstream";
  partyA: string;
  partyB: string;
  hasRetentionWithheld?: boolean;
  summary: {
    baseContractAmountCents: string;
    baseContractAmountYuan: string;
    baseContractAmountDisplay: string;
    supplementalTotalDeltaCents: string;
    supplementalTotalDeltaYuan: string;
    supplementalTotalDeltaDisplay: string;
    effectiveContractAmountCents: string;
    effectiveContractAmountYuan: string;
    effectiveContractAmountDisplay: string;
    cumulativeEffectiveSettlementCents: string;
    cumulativeEffectiveSettlementYuan: string;
    cumulativeEffectiveSettlementDisplay: string;
    cumulativePayableCents?: string;
    cumulativePayableYuan?: string;
    cumulativePayableDisplay?: string;
    retentionWithheldCents?: string;
    retentionWithheldYuan?: string;
    retentionWithheldDisplay?: string;
    cumulativePaidCents: string;
    cumulativePaidYuan: string;
    cumulativePaidDisplay: string;
    refundedCents: string;
    refundedYuan?: string;
    refundedDisplay?: string;
    receivedInvoiceCents: string;
    receivedInvoiceYuan: string;
    receivedInvoiceDisplay: string;
    missingInvoiceCents: string;
    missingInvoiceYuan: string;
    missingInvoiceDisplay: string;
    unbilledSettledCents: string;
    unbilledSettledYuan?: string;
    unbilledSettledDisplay: string;
    payableUnpaidCents: string;
    payableUnpaidYuan: string;
    payableUnpaidDisplay: string;
    payableUnpaidUppercase: string;
    isOverpaid?: boolean;
    remainingContractAmountCents: string;
    remainingContractAmountYuan: string;
    remainingContractAmountDisplay: string;
  };
  supplementalAgreements: CounterpartyStatementSupplementalItem[];
  settlements: CounterpartyStatementSettlementItem[];
  payments: CounterpartyStatementPaymentItem[];
  invoices?: CounterpartyStatementInvoiceItem[];
  basisNote: string;
  legalDeclarations?: string[];
}

function buildStatementQuery(asOfDate?: string, includeInvoices?: boolean): string {
  const params = new URLSearchParams();
  const trimmed = asOfDate?.trim();
  if (trimmed) params.set("asOfDate", trimmed);
  if (includeInvoices === false) params.set("includeInvoices", "false");
  const encoded = params.toString();
  return encoded ? `?${encoded}` : "";
}

export async function fetchContractCounterpartyStatement(
  contractKey: string,
  asOfDate?: string
): Promise<CounterpartyStatementReadModel> {
  const query = buildStatementQuery(asOfDate);
  const response = await apiFetch(
    `/contracts/${encodeURIComponent(contractKey)}/counterparty-statement${query}`,
    { method: "GET" }
  );
  if (!response.ok) {
    throw new Error(await readError(response, "读取《工程款对账单》失败"));
  }
  return response.json() as Promise<CounterpartyStatementReadModel>;
}

export async function downloadContractCounterpartyStatementPdf(
  contractKey: string,
  asOfDate?: string,
  options: { includeInvoices?: boolean } = {}
): Promise<{ blob: Blob; filename: string }> {
  const query = buildStatementQuery(asOfDate, options.includeInvoices);
  const response = await apiFetch(
    `/contracts/${encodeURIComponent(contractKey)}/counterparty-statement/pdf${query}`,
    { method: "GET", timeoutMs: 60_000 }
  );
  if (!response.ok) {
    throw new Error(await readError(response, "导出《工程款对账单》PDF 失败"));
  }
  const disposition = response.headers.get("content-disposition") ?? "";
  const encodedMatch = /filename\*=UTF-8''([^;]+)/iu.exec(disposition);
  const filename = encodedMatch?.[1]
    ? decodeURIComponent(encodedMatch[1])
    : `工程款对账单_${contractKey}.pdf`;
  return {
    blob: await response.blob(),
    filename
  };
}
