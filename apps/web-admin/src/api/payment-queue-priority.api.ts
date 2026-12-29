import { apiFetch } from "./api-fetch";
import { extractApiErrorMessage, extractResponseRequestId } from "./error-message";

export type PaymentQueuePriorityBusinessType =
  | "payment_request"
  | "expense_claim"
  | "spot_procurement_payment"
  | "temporary_contract_advance"
  | "company_transfer"
  | "registered_principal_return"
  | "outbound_loan";

export type PaymentQueuePriorityLevel = "urgent" | "normal" | "deferred";

export interface SetPaymentQueuePriorityPayload {
  businessType: PaymentQueuePriorityBusinessType;
  businessId: string;
  priority: PaymentQueuePriorityLevel;
  note?: string | null;
}

export interface PaymentQueuePriorityResponse {
  businessType: PaymentQueuePriorityBusinessType;
  businessId: string;
  priority: PaymentQueuePriorityLevel;
  note: string | null;
  updatedAt: string;
  updatedByName: string | null;
}

export interface PaymentQueuePriorityCapability {
  canEdit: boolean;
}

async function ensurePriorityResponseOk(response: Response, fallback: string): Promise<void> {
  if (response.ok) return;
  const body = await response.json().catch(() => null);
  throw new Error(
    extractApiErrorMessage(
      body,
      response.status,
      fallback,
      extractResponseRequestId(response.headers, body)
    )
  );
}

export async function fetchPaymentQueuePriorityCapability(
  businessType: PaymentQueuePriorityBusinessType,
  businessId: string
): Promise<PaymentQueuePriorityCapability> {
  const params = new URLSearchParams({
    businessType,
    businessId
  });
  const response = await apiFetch(
    `/payment-queue-priorities/capability?${params.toString()}`
  );
  await ensurePriorityResponseOk(response, "获取待付款优先级权限失败，请稍后重试");
  return response.json() as Promise<PaymentQueuePriorityCapability>;
}

export async function setPaymentQueuePriority(
  payload: SetPaymentQueuePriorityPayload
): Promise<PaymentQueuePriorityResponse> {
  const response = await apiFetch("/payment-queue-priorities", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload)
  });
  await ensurePriorityResponseOk(response, "保存待付款优先级失败，请稍后重试");
  return response.json() as Promise<PaymentQueuePriorityResponse>;
}
