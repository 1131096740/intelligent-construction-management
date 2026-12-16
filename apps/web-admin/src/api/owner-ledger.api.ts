import { apiFetch } from "./api-fetch";
import { CoreFlowApiError } from "./core-flow-http.helpers";
import type { PrivateFileReadModel } from "./core-flow-read.types";
import { extractResponseRequestId, formatApiErrorMessage } from "./error-message";

export interface OwnerSettlementPaymentSummary {
  ownerSettledTotalYuan: string;
  ownerPaidTotalYuan: string;
  ownerReceivableYuan: string;
  downstreamInBookSettledYuan: string;
  downstreamOffBookSettledYuan: string;
  downstreamTotalSettledYuan: string;
  settlementVarianceYuan: string;
  isOverSettled: boolean;
  downstreamInBookPaidYuan: string;
  downstreamOffBookPaidYuan: string;
  downstreamTotalPaidYuan: string;
  paymentVarianceYuan: string;
  isOverPaid: boolean;
}

export interface OwnerSettlementLedgerItem {
  id: string;
  periodLabel: string | null;
  ownerName: string;
  settledAt: string;
  amountYuan: string;
  remark: string | null;
  voucherFileId: string | null;
  voucherFileName: string | null;
  recordedByUserId: string;
  recordedByName: string;
  recordedAt: string;
  isHistorical: boolean;
  sourceType: string;
}

export interface OwnerPaymentLedgerItem {
  id: string;
  periodLabel: string | null;
  ownerName: string;
  paidAt: string;
  amountYuan: string;
  remark: string | null;
  voucherFileId: string | null;
  voucherFileName: string | null;
  recordedByUserId: string;
  recordedByName: string;
  recordedAt: string;
  isHistorical: boolean;
  sourceType: string;
  status: "confirmed" | "pending_confirm";
}

export interface OwnerSettlementPaymentActions {
  canRecordSettlement: boolean;
  canRecordPayment: boolean;
  canReverseSettlement: boolean;
}

export interface OwnerSettlementPaymentOverview {
  projectId: string;
  projectName: string;
  operatingLedgerEffectiveDate: string | null;
  defaultOwnerName: string | null;
  summary: OwnerSettlementPaymentSummary;
  settlements: OwnerSettlementLedgerItem[];
  payments: OwnerPaymentLedgerItem[];
  actions: OwnerSettlementPaymentActions;
}

export interface RecordOwnerSettlementPayload {
  ownerName: string;
  settledAt: string;
  amountYuan: string;
  periodLabel?: string;
  remark?: string;
  voucherFileId: string;
  confirmationPassword: string;
  idempotencyKey: string;
}

export interface RecordOwnerSettlementResult {
  id: string;
  amountYuan: string;
  periodLabel: string | null;
  remark: string | null;
  settledAt: string;
  ownerName: string;
  isHistorical: boolean;
}

export interface RecordOwnerPaymentPayload {
  ownerName: string;
  paidAt: string;
  amountYuan: string;
  periodLabel?: string;
  remark?: string;
  voucherFileId: string;
  confirmationPassword: string;
  idempotencyKey: string;
}

export interface RecordOwnerPaymentResult {
  id: string;
  ownerName: string;
  paidAt: string;
  amountYuan: string;
  periodLabel: string | null;
  remark: string | null;
  voucherFileId: string;
  status: "confirmed";
  isHistorical: boolean;
  recordedAt: string;
}

async function ensureOk(response: Response, fallback: string): Promise<void> {
  if (response.ok) return;

  let message = `${fallback}：${response.status}`;
  let code: string | null = null;
  let requestId = extractResponseRequestId(response.headers?.get("x-request-id"));
  try {
    const data = (await response.clone().json()) as {
      code?: unknown;
      message?: unknown;
      requestId?: unknown;
    };
    requestId = extractResponseRequestId(response.headers?.get("x-request-id"), data);
    if (typeof data.code === "string") {
      code = data.code;
    }
    if (typeof data.message === "string") {
      message = formatApiErrorMessage(data.message, response.status, fallback, requestId);
    } else if (Array.isArray(data.message)) {
      message = formatApiErrorMessage(
        data.message.filter((item): item is string => typeof item === "string").join("；"),
        response.status,
        fallback,
        requestId
      );
    } else {
      message = formatApiErrorMessage("", response.status, fallback, requestId);
    }
  } catch {
    message = formatApiErrorMessage("", response.status, fallback, requestId);
  }

  throw new CoreFlowApiError(message, response.status, code);
}

function buildVoucherFormData(file: File, idempotencyKey?: string): FormData {
  const form = new FormData();
  form.append("file", file, file.name);
  if (idempotencyKey) {
    form.append("idempotencyKey", idempotencyKey);
  }
  return form;
}

export async function fetchOwnerSettlementPayments(
  projectId: string
): Promise<OwnerSettlementPaymentOverview> {
  const response = await apiFetch(
    `/projects/${encodeURIComponent(projectId)}/owner-settlement-payments`
  );
  await ensureOk(response, "读取业主结算与收款失败");
  return response.json() as Promise<OwnerSettlementPaymentOverview>;
}

export async function uploadOwnerSettlementVoucher(
  projectId: string,
  file: File,
  idempotencyKey?: string
): Promise<PrivateFileReadModel> {
  const response = await apiFetch(
    `/projects/${encodeURIComponent(projectId)}/owner-settlements/file-uploads`,
    {
      method: "POST",
      body: buildVoucherFormData(file, idempotencyKey)
    }
  );
  await ensureOk(response, "上传业主结算凭证失败");
  return response.json() as Promise<PrivateFileReadModel>;
}

export async function recordOwnerSettlementEntry(
  projectId: string,
  body: RecordOwnerSettlementPayload
): Promise<RecordOwnerSettlementResult> {
  const response = await apiFetch(
    `/projects/${encodeURIComponent(projectId)}/owner-settlements`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    }
  );
  await ensureOk(response, "登记业主结算失败");
  return response.json() as Promise<RecordOwnerSettlementResult>;
}

export async function uploadOwnerPaymentVoucher(
  projectId: string,
  file: File,
  idempotencyKey?: string
): Promise<PrivateFileReadModel> {
  const response = await apiFetch(
    `/projects/${encodeURIComponent(projectId)}/owner-payments/file-uploads`,
    {
      method: "POST",
      body: buildVoucherFormData(file, idempotencyKey)
    }
  );
  await ensureOk(response, "上传业主付款凭证失败");
  return response.json() as Promise<PrivateFileReadModel>;
}

export async function recordOwnerPaymentEntry(
  projectId: string,
  body: RecordOwnerPaymentPayload
): Promise<RecordOwnerPaymentResult> {
  const response = await apiFetch(
    `/projects/${encodeURIComponent(projectId)}/owner-payments`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    }
  );
  await ensureOk(response, "登记业主付款失败");
  return response.json() as Promise<RecordOwnerPaymentResult>;
}
