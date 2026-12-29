import type {
  TemporaryAdvanceExpenseCategoryCode,
  TemporaryContractAdvanceCreateOptionsReadModel,
  TemporaryContractAdvanceDetailReadModel,
  TemporaryContractAdvanceListItemReadModel,
  TemporaryContractAdvanceListResponseReadModel,
  TemporaryContractAdvancePendingDutyReadModel
} from "@jiangkong/shared-domain";
import { apiFetch } from "./api-fetch";
import {
  extractApiErrorCode,
  extractApiErrorMessage,
  extractResponseRequestId,
  formatApiErrorMessage
} from "./error-message";

export type { TemporaryContractAdvancePendingDutyReadModel };

export interface TemporaryContractAdvanceListItemWithHandlers
  extends TemporaryContractAdvanceListItemReadModel {
  currentHandlerNames?: string[];
  currentHandlerMode?: "single" | "any" | "all";
  currentHandlerSubtitle?: string | null;
  myApprovalTurnState?: "current" | "upcoming" | "none" | null;
  nodesAheadCount?: number | null;
  myUpcomingNodeName?: string | null;
}

export interface TemporaryContractAdvanceListResponseWithHandlers
  extends Omit<TemporaryContractAdvanceListResponseReadModel, "items"> {
  items: TemporaryContractAdvanceListItemWithHandlers[];
}

export type TemporaryContractAdvanceWorkbenchView =
  | "all"
  | "pending_approval"
  | "pending_payment"
  | "open_unsettled"
  | "overdue"
  | "closed";

async function ensureOk(response: Response, fallback = "操作失败"): Promise<void> {
  if (response.ok) return;
  let message = "";
  let requestId = extractResponseRequestId(response.headers);
  let code: string | null = null;
  try {
    const data = await response.clone().json();
    requestId = extractResponseRequestId(response.headers, data);
    code = extractApiErrorCode(data);
    message = extractApiErrorMessage(data, response.status, fallback, requestId);
  } catch {
    message = formatApiErrorMessage("", response.status, fallback, requestId);
  }
  throw Object.assign(new Error(message), {
    status: response.status,
    ...(requestId ? { requestId } : {}),
    ...(code ? { code } : {})
  });
}

async function patchJson<T>(path: string, payload: unknown, fallback: string): Promise<T> {
  const response = await apiFetch(path, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  await ensureOk(response, fallback);
  return response.json() as Promise<T>;
}

async function postJson<T>(path: string, payload: unknown, fallback: string): Promise<T> {
  const response = await apiFetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  await ensureOk(response, fallback);
  return response.json() as Promise<T>;
}

export async function fetchTemporaryContractAdvanceCreateOptions(): Promise<TemporaryContractAdvanceCreateOptionsReadModel> {
  const response = await apiFetch("/temporary-contract-advances/create-options");
  await ensureOk(response, "加载发起未签合同急付选项失败");
  return response.json() as Promise<TemporaryContractAdvanceCreateOptionsReadModel>;
}

export type TemporaryContractAdvanceSortParam =
  | "createdAt:desc"
  | "createdAt:asc"
  | "updatedAt:desc"
  | "updatedAt:asc"
  | "requestedAmount:desc"
  | "requestedAmount:asc";

export async function fetchTemporaryContractAdvances(query?: {
  view?: TemporaryContractAdvanceWorkbenchView;
  projectId?: string;
  keyword?: string;
  sort?: string;
}): Promise<TemporaryContractAdvanceListResponseWithHandlers> {
  const params = new URLSearchParams();
  if (query?.view && query.view !== "all") params.set("view", query.view);
  if (query?.projectId) params.set("projectId", query.projectId);
  if (query?.keyword?.trim()) params.set("keyword", query.keyword.trim());
  if (query?.sort?.trim()) params.set("sort", query.sort.trim());
  const suffix = params.toString() ? `?${params.toString()}` : "";
  const response = await apiFetch(`/temporary-contract-advances${suffix}`);
  await ensureOk(response, "加载待补合同暂付款台账失败");
  return response.json() as Promise<TemporaryContractAdvanceListResponseWithHandlers>;
}

export async function fetchTemporaryContractAdvanceDetail(
  advanceId: string
): Promise<TemporaryContractAdvanceDetailReadModel> {
  const response = await apiFetch(
    `/temporary-contract-advances/${encodeURIComponent(advanceId)}`
  );
  await ensureOk(response, "加载待补合同暂付款详情失败");
  return response.json() as Promise<TemporaryContractAdvanceDetailReadModel>;
}

export async function uploadTemporaryContractAdvanceAttachment(
  projectId: string,
  file: Blob,
  fileName: string,
  idempotencyKey?: string
) {
  const form = new FormData();
  form.append("projectId", projectId);
  form.append("file", file, fileName);
  if (idempotencyKey) form.append("idempotencyKey", idempotencyKey);
  const response = await apiFetch("/temporary-contract-advances/attachment-uploads", {
    method: "POST",
    body: form
  });
  await ensureOk(response, "上传急付依据附件失败");
  return response.json() as Promise<{ id: string; originalName: string; sizeBytes: number }>;
}

export interface CreateTemporaryContractAdvancePayload {
  projectId: string;
  payerCompanyEntityId: string;
  payeeBusinessPartyId?: string;
  payeeName: string;
  payeeCreditCode?: string;
  payeeBankName?: string;
  payeeBankAccount?: string;
  expectedContractSummary: string;
  urgencyReason: string;
  expectedSignDate: string;
  requestedAmountCents: string;
  attachmentFileIds: string[];
}

export function createTemporaryContractAdvance(payload: CreateTemporaryContractAdvancePayload) {
  return postJson<{ id: string; code: string; status: string; approvalInstanceId: string }>(
    "/temporary-contract-advances",
    payload,
    "发起未签合同急付申请失败"
  );
}

export interface ReviseTemporaryContractAdvancePayload {
  expectedUpdatedAt: string;
  projectId?: string;
  payerCompanyEntityId?: string;
  payeeBusinessPartyId?: string | null;
  payeeName?: string;
  payeeCreditCode?: string | null;
  payeeBankName?: string | null;
  payeeBankAccount?: string | null;
  expectedContractSummary: string;
  urgencyReason: string;
  expectedSignDate: string;
  requestedAmountCents: string;
  attachmentFileIds?: string[];
}

export function saveTemporaryContractAdvanceDraft(
  advanceId: string,
  payload: ReviseTemporaryContractAdvancePayload
) {
  return patchJson<{ id: string; code: string; status: string; updatedAt: string }>(
    `/temporary-contract-advances/${encodeURIComponent(advanceId)}/draft`,
    payload,
    "保存待补合同暂付款草稿失败"
  );
}

export function reviseTemporaryContractAdvance(
  advanceId: string,
  payload: ReviseTemporaryContractAdvancePayload
) {
  return postJson<{ id: string; code: string; status: string; approvalInstanceId: string }>(
    `/temporary-contract-advances/${encodeURIComponent(advanceId)}/revision-submission`,
    payload,
    "重新提交待补合同暂付款失败"
  );
}

export interface AbandonTemporaryContractAdvancePayload {
  expectedUpdatedAt: string;
  reason: string;
  confirmationPassword?: string;
}

export function abandonTemporaryContractAdvance(
  advanceId: string,
  payload: AbandonTemporaryContractAdvancePayload
) {
  return postJson<{ id: string; code: string; status: string }>(
    `/temporary-contract-advances/${encodeURIComponent(advanceId)}/abandonment`,
    payload,
    payload.confirmationPassword ? "作废待补合同暂付款失败" : "放弃待补合同暂付款申请失败"
  );
}

export function withdrawTemporaryContractAdvanceApproval(
  advanceId: string,
  expectedApprovalInstanceId?: string,
  reason?: string
) {
  const body: { expectedApprovalInstanceId?: string; reason?: string } = {};
  if (expectedApprovalInstanceId) body.expectedApprovalInstanceId = expectedApprovalInstanceId;
  if (reason?.trim()) body.reason = reason.trim();
  return postJson<{ id: string; code: string; status: string }>(
    `/temporary-contract-advances/${encodeURIComponent(advanceId)}/approval-withdrawal`,
    body,
    "撤回待补合同暂付款审批失败"
  );
}

export interface ReviewTemporaryContractAdvancePayload {
  decision: "approve" | "return_to_applicant" | "return_to_previous" | "reject";
  expectedUpdatedAt: string;
  expectedApprovalInstanceId: string;
  expectedNodeIndex?: number;
  expectedApprovalUpdatedAt: string;
  approvedAmountCents?: string;
  comment?: string;
  selfReviewReason?: string;
  confirmationPassword?: string;
}

export function reviewTemporaryContractAdvanceApproval(
  advanceId: string,
  payload: ReviewTemporaryContractAdvancePayload
) {
  return postJson<{ id: string; code: string; status: string; approvedAmountCents: string | null }>(
    `/temporary-contract-advances/${encodeURIComponent(advanceId)}/approval`,
    payload,
    "办理待补合同暂付款审批失败"
  );
}

export async function uploadTemporaryContractAdvanceVoucher(
  advanceId: string,
  file: Blob,
  fileName: string,
  idempotencyKey?: string
) {
  const form = new FormData();
  form.append("file", file, fileName);
  if (idempotencyKey) form.append("idempotencyKey", idempotencyKey);
  const response = await apiFetch(
    `/temporary-contract-advances/${encodeURIComponent(advanceId)}/voucher-uploads`,
    {
      method: "POST",
      body: form
    }
  );
  await ensureOk(response, "上传银行打款或退款凭证失败");
  return response.json() as Promise<{ id: string; originalName: string; sizeBytes: number }>;
}

export interface RecordTemporaryContractAdvanceExecutionPayload {
  expectedUpdatedAt: string;
  idempotencyKey: string;
  amountCents: string;
  paidAt: string;
  voucherFileId: string;
  confirmationPassword: string;
  directorProxyReason?: string;
  note?: string;
  voidRemainingAfterPayment?: boolean;
  voidRemainingReason?: string;
}

export function recordTemporaryContractAdvanceExecution(
  advanceId: string,
  payload: RecordTemporaryContractAdvanceExecutionPayload
) {
  return postJson<{
    id: string;
    temporaryAdvanceId: string;
    amountCents: string;
    paidAt: string;
    status?: string;
    idempotent: boolean;
  }>(
    `/temporary-contract-advances/${encodeURIComponent(advanceId)}/executions`,
    payload,
    "登记待补合同暂付款实付失败"
  );
}

export function voidTemporaryContractAdvanceRemaining(
  advanceId: string,
  payload: { reason: string; confirmationPassword: string }
) {
  return postJson<{
    id: string;
    code: string;
    status: string;
    paidAmountCents: string;
    voidedRemainingAmountCents: string;
    closedShortAt: string;
    closedShortReason: string;
  }>(
    `/temporary-contract-advances/${encodeURIComponent(advanceId)}/void-remaining`,
    payload,
    "作废待补合同暂付款未付余额失败"
  );
}

export interface BindTemporaryContractAdvanceContractPayload {
  expectedUpdatedAt: string;
  idempotencyKey: string;
  contractId: string;
  contractVersionId: string;
  amountCents: string;
  note: string;
}

export function bindTemporaryContractAdvanceToContract(
  advanceId: string,
  payload: BindTemporaryContractAdvanceContractPayload
) {
  return postJson<{
    id: string;
    temporaryAdvanceId: string;
    contractId: string;
    contractCode?: string;
    amountCents: string;
    status?: string;
    advanceWarningExceeded: boolean;
    advanceCumulativeRatioBps: number | null;
    idempotent: boolean;
  }>(
    `/temporary-contract-advances/${encodeURIComponent(advanceId)}/contract-bindings`,
    payload,
    "补签合同转挂失败"
  );
}

export interface RecordTemporaryContractAdvanceRefundPayload {
  expectedUpdatedAt: string;
  idempotencyKey: string;
  executionId: string;
  amountCents: string;
  receivedAt: string;
  voucherFileId: string;
  reason: string;
  confirmationPassword: string;
}

export function recordTemporaryContractAdvanceRefund(
  advanceId: string,
  payload: RecordTemporaryContractAdvanceRefundPayload
) {
  return postJson<{
    id: string;
    temporaryAdvanceId: string;
    amountCents: string;
    receivedAt: string;
    status?: string;
    idempotent: boolean;
  }>(
    `/temporary-contract-advances/${encodeURIComponent(advanceId)}/refunds`,
    payload,
    "登记对方退款核销失败"
  );
}

export interface RequestTemporaryContractAdvanceExpenseConversionPayload {
  expectedUpdatedAt: string;
  idempotencyKey: string;
  amountCents: string;
  costCategoryCode: TemporaryAdvanceExpenseCategoryCode;
  reason: string;
}

export function requestTemporaryContractAdvanceExpenseConversion(
  advanceId: string,
  payload: RequestTemporaryContractAdvanceExpenseConversionPayload
) {
  return postJson<{
    id: string;
    code: string;
    status: string;
    amountCents: string;
    approvalInstanceId?: string;
    idempotent: boolean;
  }>(
    `/temporary-contract-advances/${encodeURIComponent(advanceId)}/expense-conversions`,
    payload,
    "申请转为无合同项目费用失败"
  );
}

export interface ReviewTemporaryContractAdvanceExpenseConversionPayload {
  decision: "approve" | "reject" | "return_to_previous";
  expectedConversionUpdatedAt: string;
  expectedApprovalInstanceId: string;
  expectedNodeIndex?: number;
  expectedApprovalUpdatedAt: string;
  comment?: string;
  selfReviewReason?: string;
  confirmationPassword?: string;
}

export function reviewTemporaryContractAdvanceExpenseConversion(
  advanceId: string,
  conversionId: string,
  payload: ReviewTemporaryContractAdvanceExpenseConversionPayload
) {
  return postJson<{ id: string; code: string; status: string; advanceStatus: string }>(
    `/temporary-contract-advances/${encodeURIComponent(advanceId)}/expense-conversions/${encodeURIComponent(conversionId)}/approval`,
    payload,
    "办理转无合同费用审批失败"
  );
}

export function withdrawTemporaryContractAdvanceExpenseConversion(
  advanceId: string,
  conversionId: string,
  payload: { reason?: string } = {}
) {
  return postJson<{ id: string; code: string; status: string; approvalInstanceId: string }>(
    `/temporary-contract-advances/${encodeURIComponent(advanceId)}/expense-conversions/${encodeURIComponent(conversionId)}/withdrawal`,
    payload,
    "撤回转无合同费用审批失败"
  );
}

export function updateTemporaryContractAdvanceExpenseConversionDraft(
  advanceId: string,
  conversionId: string,
  payload: {
    expectedConversionUpdatedAt?: string;
    amountCents: string;
    costCategoryCode: TemporaryAdvanceExpenseCategoryCode;
    reason: string;
  }
) {
  return patchJson<{
    id: string;
    code: string;
    status: string;
    amountCents: string;
    costCategoryCode: string;
    reason: string;
    updatedAt: string;
  }>(
    `/temporary-contract-advances/${encodeURIComponent(advanceId)}/expense-conversions/${encodeURIComponent(conversionId)}/draft`,
    payload,
    "保存转无合同费用草稿失败"
  );
}

export function resubmitTemporaryContractAdvanceExpenseConversion(
  advanceId: string,
  conversionId: string,
  payload: {
    expectedConversionUpdatedAt?: string;
    amountCents?: string;
    costCategoryCode?: TemporaryAdvanceExpenseCategoryCode;
    reason?: string;
  } = {}
) {
  return postJson<{
    id: string;
    code: string;
    status: string;
    amountCents: string;
    approvalInstanceId: string;
  }>(
    `/temporary-contract-advances/${encodeURIComponent(advanceId)}/expense-conversions/${encodeURIComponent(conversionId)}/resubmission`,
    payload,
    "重新提交转无合同费用失败"
  );
}

export function abandonTemporaryContractAdvanceExpenseConversion(
  advanceId: string,
  conversionId: string,
  payload: { expectedConversionUpdatedAt?: string; reason?: string } = {}
) {
  return postJson<{ id: string; code: string; status: string }>(
    `/temporary-contract-advances/${encodeURIComponent(advanceId)}/expense-conversions/${encodeURIComponent(conversionId)}/abandonment`,
    payload,
    "放弃转无合同费用草稿失败"
  );
}
