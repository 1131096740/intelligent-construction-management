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

export async function setPaymentQueuePriority(
  payload: SetPaymentQueuePriorityPayload
): Promise<PaymentQueuePriorityResponse> {
  const response = await apiFetch("/payment-queue-priorities", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload)
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(
      extractApiErrorMessage(
        body,
        response.status,
        "保存待付款优先级失败，请稍后重试",
        extractResponseRequestId(response.headers, body)
      )
    );
  }
  return body as PaymentQueuePriorityResponse;
}
