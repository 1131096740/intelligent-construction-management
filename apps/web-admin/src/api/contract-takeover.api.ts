import { apiFetch } from "./api-fetch";
import type { ApiFetchInit } from "./http";
import {
  extractApiErrorMessage,
  extractResponseRequestId,
  formatApiErrorMessage
} from "./error-message";
import { CoreFlowApiError } from "./core-flow-http.helpers";
import type {
  AbandonContractTakeoverPayload,
  AbandonContractTakeoverReadModel,
  ApplyContractTakeoverBatchAbandonmentPayload,
  ApplyContractTakeoverBatchAbandonmentReadModel,
  ApplyContractTakeoverExcelPayload,
  AttachContractTakeoverEvidencePayload,
  AttachHistoricalPaymentVoucherPayload,
  ContractTakeoverBatchAbandonmentPreviewReadModel,
  ContractTakeoverContractSideReadModel,
  ContractTakeoverCorrectionOperation,
  ContractTakeoverCorrectionScope,
  ContractTakeoverExcelPreviewReadModel,
  ContractTakeoverHandoverReadModel,
  ContractTakeoverImportBatchReadModel,
  ContractTakeoverImportDraftReadModel,
  ContractTakeoverImportPrecheckReadModel,
  ContractTakeoverPerformanceStatus,
  ContractTakeoverReadModel,
  CreateContractTakeoverPayload,
  HistoricalCompanyEntityCandidateReadModel,
  PrecheckContractTakeoverImportPayload,
  PrivateFileReadModel,
  ReturnContractTakeoverForSupplementPayload,
  ReviewContractTakeoverCompanyEntityCorrectionPayload,
  ReviewContractTakeoverImportBatchPayload,
  SaveContractTakeoverHandoverPayload,
  SubmitContractTakeoverCompanyEntityCorrectionPayload
} from "./core-flow-read.types";

async function ensureOk(response: Response, fallback: string): Promise<void> {
  if (response.ok) {
    return;
  }

  let message = `${fallback}：${response.status}`;
  let code: string | null = null;
  let requestId = extractResponseRequestId(response.headers);
  try {
    const data = (await response.clone().json()) as {
      code?: unknown;
      message?: unknown;
      errors?: unknown;
      requestId?: unknown;
    };
    requestId = extractResponseRequestId(response.headers, data);
    if (typeof data.code === "string") {
      code = data.code;
    }
    message = extractApiErrorMessage(data, response.status, fallback, requestId);
  } catch {
    // 响应体非 JSON，沿用兜底文案。
    message = formatApiErrorMessage(message, response.status, fallback, requestId);
  }

  throw new CoreFlowApiError(
    message,
    response.status,
    code
  );
}

async function readJson<T>(path: string, headers?: Record<string, string>, options?: Pick<ApiFetchInit, "retryUnauthorized" | "responseIsCurrent">): Promise<T> {
  const response = await apiFetch(path, headers || options ? { headers, ...options } : undefined);
  await ensureOk(response, "读取失败");
  return response.json() as Promise<T>;
}

async function postJson<TResponse>(path: string, body?: unknown, options?: Pick<ApiFetchInit, "retryUnauthorized" | "responseIsCurrent">): Promise<TResponse> {
  const response = await apiFetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {}),
    ...options
  });
  await ensureOk(response, "提交失败");
  return response.json() as Promise<TResponse>;
}

async function patchJson<TResponse>(path: string, body?: unknown): Promise<TResponse> {
  const response = await apiFetch(path, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {})
  });
  await ensureOk(response, "提交失败");
  return response.json() as Promise<TResponse>;
}

async function putJson<TResponse>(path: string, body?: unknown): Promise<TResponse> {
  const response = await apiFetch(path, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {})
  });
  await ensureOk(response, "保存失败");
  return response.json() as Promise<TResponse>;
}

async function postForm<TResponse>(path: string, body: FormData, options?: Pick<ApiFetchInit, "retryUnauthorized" | "responseIsCurrent">): Promise<TResponse> {
  const response = await apiFetch(path, { method: "POST", body, ...options });
  await ensureOk(response, "上传失败");
  return response.json() as Promise<TResponse>;
}

function saveBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

async function downloadWorkbook(
  path: string,
  fallbackFileName: string,
  fallbackError: string,
  headers?: Record<string, string>
): Promise<void> {
  const response = await apiFetch(path, headers ? { headers } : undefined);
  await ensureOk(response, fallbackError);
  const blob = await response.blob();
  const disposition = response.headers.get("Content-Disposition") ?? "";
  const match = /filename\*=UTF-8''([^;]+)/.exec(disposition);
  const fileName = match ? decodeURIComponent(match[1]) : fallbackFileName;
  saveBlob(blob, fileName);
}

export function listContractTakeovers(projectId: string) {
  return readJson<ContractTakeoverReadModel[]>(
    `/projects/${encodeURIComponent(projectId)}/contract-takeovers`
  );
}

export type ContractTakeoverProjectAction =
  | "create_takeover"
  | "precheck_import"
  | "create_import_drafts"
  | "preview_excel_import"
  | "apply_excel_import"
  | "preview_batch_abandonment"
  | "apply_batch_abandonment"
  | "review_import_batch"
  | "upload_takeover_file"
  | "update_takeover"
  | "abandon_takeover"
  | "submit_review"
  | "register_handover"
  | "return_for_supplement"
  | "return_finance_for_supplement"
  | "confirm_change_baseline"
  | "attach_contract_evidence"
  | "attach_payment_voucher"
  | "save_contract_side"
  | "save_finance_side"
  | "confirm_contract_side"
  | "confirm_finance_side"
  | "withdraw_contract_side_confirmation"
  | "withdraw_finance_side_confirmation"
  | "submit_correction"
  | "review_correction"
  | "submit_company_entity_correction"
  | "review_company_entity_correction"
  | "create_tax_fact_revision"
  | "update_tax_fact_revision"
  | "submit_tax_fact_finance_review"
  | "review_tax_fact_by_finance"
  | "confirm_tax_fact_by_contract"
  | "abandon_tax_fact_revision";

export interface ContractTakeoverProjectCapabilityReadModel {
  projectId: string;
  availableActions: ContractTakeoverProjectAction[];
}

export function fetchContractTakeoverProjectCapability(projectId: string) {
  return readJson<ContractTakeoverProjectCapabilityReadModel>(
    `/projects/${encodeURIComponent(projectId)}/contract-takeovers/capability`
  );
}

export function uploadContractTakeoverPrivateFile(
  projectId: string,
  file: Blob,
  fileName: string,
  idempotencyKey?: string
) {
  const form = new FormData();
  form.append("file", file, fileName);
  if (idempotencyKey !== undefined) {
    form.append("idempotencyKey", idempotencyKey);
  }
  return postForm<PrivateFileReadModel>(
    `/projects/${encodeURIComponent(projectId)}/contract-takeovers/files`,
    form
  );
}

export function listHistoricalCompanyEntityCandidates(projectId: string) {
  return readJson<HistoricalCompanyEntityCandidateReadModel[]>(
    `/projects/${encodeURIComponent(projectId)}/contract-takeovers/company-entity-candidates`
  );
}

export function downloadContractTakeoverLedgerExport(projectId: string) {
  return downloadWorkbook(
    `/projects/${encodeURIComponent(projectId)}/contract-takeovers/ledger-export`,
    "历史合同接管台账.xlsx",
    "导出历史合同接管台账失败"
  );
}

export function downloadContractTakeoverDetailExport(
  projectId: string,
  takeoverId: string
) {
  return downloadWorkbook(
    `/projects/${encodeURIComponent(projectId)}/contract-takeovers/${encodeURIComponent(
      takeoverId
    )}/detail-export`,
    "历史合同接管详情.xlsx",
    "导出历史合同接管详情失败"
  );
}

export async function downloadContractTakeoverImportTemplate(projectId: string): Promise<void> {
  const response = await apiFetch(`/projects/${projectId}/contract-takeovers/import-template`);
  await ensureOk(response, "下载历史合同接管模板失败");
  const blob = await response.blob();
  const disposition = response.headers.get("Content-Disposition") ?? "";
  const match = /filename\*=UTF-8''([^;]+)/.exec(disposition);
  const fileName = match ? decodeURIComponent(match[1]) : "历史合同接管导入模板.xlsx";
  saveBlob(blob, fileName);
}

export function listContractTakeoverImportBatches(projectId: string) {
  return readJson<ContractTakeoverImportBatchReadModel[]>(
    `/projects/${projectId}/contract-takeovers/import-batches`
  );
}

export function previewContractTakeoverBatchAbandonment(
  projectId: string,
  batchId: string
) {
  return postJson<ContractTakeoverBatchAbandonmentPreviewReadModel>(
    `/projects/${encodeURIComponent(projectId)}/contract-takeovers/import-batches/${encodeURIComponent(batchId)}/draft-abandonment-preview`
  );
}

export function applyContractTakeoverBatchAbandonment(
  projectId: string,
  batchId: string,
  body: ApplyContractTakeoverBatchAbandonmentPayload
) {
  return postJson<ApplyContractTakeoverBatchAbandonmentReadModel>(
    `/projects/${encodeURIComponent(projectId)}/contract-takeovers/import-batches/${encodeURIComponent(batchId)}/draft-abandonment-apply`,
    body
  );
}

export function reviewContractTakeoverImportBatch(
  projectId: string,
  batchId: string,
  body: ReviewContractTakeoverImportBatchPayload
) {
  return patchJson<ContractTakeoverImportBatchReadModel>(
    `/projects/${projectId}/contract-takeovers/import-batches/${batchId}/review-result`,
    body
  );
}

export function getContractTakeover(projectId: string, takeoverId: string) {
  return readJson<ContractTakeoverReadModel>(
    `/projects/${projectId}/contract-takeovers/${takeoverId}`
  );
}

export function getContractTakeoverHandover(projectId: string, takeoverId: string) {
  return readJson<ContractTakeoverHandoverReadModel>(
    `/projects/${encodeURIComponent(projectId)}/contract-takeovers/${encodeURIComponent(takeoverId)}/handover`
  );
}

export function saveContractTakeoverHandover(
  projectId: string,
  takeoverId: string,
  body: SaveContractTakeoverHandoverPayload
) {
  return putJson<ContractTakeoverHandoverReadModel>(
    `/projects/${encodeURIComponent(projectId)}/contract-takeovers/${encodeURIComponent(takeoverId)}/handover`,
    body
  );
}

export function createContractTakeover(
  projectId: string,
  body: CreateContractTakeoverPayload
) {
  return postJson<ContractTakeoverReadModel>(`/projects/${projectId}/contract-takeovers`, body);
}

export function updateContractTakeover(
  projectId: string,
  takeoverId: string,
  body: CreateContractTakeoverPayload
) {
  return patchJson<ContractTakeoverReadModel>(
    `/projects/${projectId}/contract-takeovers/${takeoverId}`,
    body
  );
}

export function abandonContractTakeover(
  projectId: string,
  takeoverId: string,
  body: AbandonContractTakeoverPayload
) {
  return postJson<AbandonContractTakeoverReadModel>(
    `/projects/${encodeURIComponent(projectId)}/contract-takeovers/${encodeURIComponent(takeoverId)}/abandonment`,
    body
  );
}

export function precheckContractTakeoverImport(
  projectId: string,
  body: PrecheckContractTakeoverImportPayload
) {
  return postJson<ContractTakeoverImportPrecheckReadModel>(
    `/projects/${projectId}/contract-takeovers/import-precheck`,
    body
  );
}

export function previewContractTakeoverExcelImport(projectId: string, fileId: string) {
  return postJson<ContractTakeoverExcelPreviewReadModel>(
    `/projects/${projectId}/contract-takeovers/imports/preview`,
    { fileId }
  );
}

export function applyContractTakeoverExcelImport(
  projectId: string,
  body: ApplyContractTakeoverExcelPayload
) {
  return postJson<ContractTakeoverImportDraftReadModel>(
    `/projects/${projectId}/contract-takeovers/imports/apply`,
    body
  );
}

export function createContractTakeoverDraftsFromImport(
  projectId: string,
  body: PrecheckContractTakeoverImportPayload
) {
  return postJson<ContractTakeoverImportDraftReadModel>(
    `/projects/${projectId}/contract-takeovers/import-drafts`,
    body
  );
}

export function attachContractTakeoverEvidenceFile(
  projectId: string,
  takeoverId: string,
  body: AttachContractTakeoverEvidencePayload
) {
  return postJson<ContractTakeoverReadModel>(
    `/projects/${projectId}/contract-takeovers/${takeoverId}/evidence-files`,
    body
  );
}

export function attachHistoricalPaymentVoucher(
  projectId: string,
  takeoverId: string,
  body: AttachHistoricalPaymentVoucherPayload
) {
  return postJson<ContractTakeoverReadModel>(
    `/projects/${projectId}/contract-takeovers/${takeoverId}/payment-evidence-files`,
    body
  );
}

export interface SaveContractTakeoverContractSidePayload {
  idempotencyKey: string;
  expectedRevision: number;
  signedAt: string;
  performanceStatus: ContractTakeoverPerformanceStatus;
  historicalSettledCents: string;
  settlementEvidenceSummary: string;
  settlementEvidenceFileIds: string[];
  paymentTerms: ContractTakeoverContractSideReadModel["paymentTerms"];
  contractFacts: ContractTakeoverContractSideReadModel["contractFacts"];
}

export interface SaveContractTakeoverFinanceSidePayload {
  idempotencyKey: string;
  expectedRevision: number;
  basedOnContractRevision: number;
  basedOnFinanceBasisRevision: number;
  zeroPaymentDeclared: boolean;
  excessTreatment?: "historical_advance" | "abnormal_overpay";
  excessReason?: string;
  excessEvidenceFileIds?: string[];
  payments: Array<{
    rowKey: string;
    amountCents: string;
    paidAt: string;
    payerName?: string;
    payeeName?: string;
    bankReference?: string;
    paymentMethod?: string;
    note?: string;
    voucherFileIds: string[];
  }>;
}

export interface ContractTakeoverSideSaveReadModel {
  takeoverId: string;
  side: "contract" | "finance";
  revision: number;
  confirmedRevision: null;
  savedAt: string;
}

export interface ConfirmContractTakeoverSidePayload {
  idempotencyKey: string;
  expectedRevision: number;
  currentPassword: string;
  basedOnContractRevision?: number;
  basedOnFinanceBasisRevision?: number;
}

export interface WithdrawContractTakeoverSidePayload {
  idempotencyKey: string;
  expectedRevision: number;
  currentPassword: string;
  reason: string;
}

export interface SubmitContractTakeoverCorrectionPayload {
  correctionScope: ContractTakeoverCorrectionScope;
  correctionOperation: ContractTakeoverCorrectionOperation;
  targetRevision: number;
  targetBalanceRevision?: number;
  deltaCents?: string;
  targetHistoricalPaymentId?: string;
  targetAllocationId?: string;
  targetBalanceEntryId?: string;
  reclassificationTarget?: "historical_advance" | "abnormal_overpay";
  reason: string;
  responsibleUserId: string;
  attachmentFileId: string;
  applicationIdempotencyKey: string;
  currentPassword: string;
}

export function saveContractTakeoverContractSide(
  projectId: string,
  takeoverId: string,
  body: SaveContractTakeoverContractSidePayload
) {
  return putJson<ContractTakeoverSideSaveReadModel>(
    `/projects/${projectId}/contract-takeovers/${takeoverId}/contract-side`,
    body
  );
}

export function saveContractTakeoverFinanceSide(
  projectId: string,
  takeoverId: string,
  body: SaveContractTakeoverFinanceSidePayload
) {
  return putJson<ContractTakeoverSideSaveReadModel>(
    `/projects/${projectId}/contract-takeovers/${takeoverId}/finance-side`,
    body
  );
}

export function confirmContractTakeoverContractSide(
  projectId: string,
  takeoverId: string,
  body: ConfirmContractTakeoverSidePayload
) {
  return postJson<unknown>(
    `/projects/${projectId}/contract-takeovers/${takeoverId}/contract-side/confirmation`,
    body
  );
}

export function confirmContractTakeoverFinanceSide(
  projectId: string,
  takeoverId: string,
  body: ConfirmContractTakeoverSidePayload
) {
  return postJson<unknown>(
    `/projects/${projectId}/contract-takeovers/${takeoverId}/finance-side/confirmation`,
    body
  );
}

export function withdrawContractTakeoverContractSideConfirmation(
  projectId: string,
  takeoverId: string,
  body: WithdrawContractTakeoverSidePayload
) {
  return postJson<unknown>(
    `/projects/${projectId}/contract-takeovers/${takeoverId}/contract-side/confirmation-withdrawal`,
    body
  );
}

export function withdrawContractTakeoverFinanceSideConfirmation(
  projectId: string,
  takeoverId: string,
  body: WithdrawContractTakeoverSidePayload
) {
  return postJson<unknown>(
    `/projects/${projectId}/contract-takeovers/${takeoverId}/finance-side/confirmation-withdrawal`,
    body
  );
}

export function submitContractTakeoverCorrection(
  projectId: string,
  takeoverId: string,
  body: SubmitContractTakeoverCorrectionPayload
) {
  return postJson<unknown>(
    `/projects/${projectId}/contract-takeovers/${takeoverId}/corrections`,
    body
  );
}

export function reviewContractTakeoverCorrection(
  projectId: string,
  takeoverId: string,
  correctionId: string,
  body: {
    decision: "apply" | "reject";
    reviewComment: string;
    currentPassword: string;
  }
) {
  return postJson<unknown>(
    `/projects/${projectId}/contract-takeovers/${takeoverId}/corrections/${correctionId}/review`,
    body
  );
}

export function submitContractTakeoverCompanyEntityCorrection(
  projectId: string,
  takeoverId: string,
  body: SubmitContractTakeoverCompanyEntityCorrectionPayload
) {
  return postJson<{ id: string; status: string; message: string }>(
    `/projects/${projectId}/contract-takeovers/${takeoverId}/company-entity-corrections`,
    body
  );
}

export function reviewContractTakeoverCompanyEntityCorrection(
  projectId: string,
  takeoverId: string,
  correctionId: string,
  body: ReviewContractTakeoverCompanyEntityCorrectionPayload
) {
  return postJson<{ id: string; status: string; message: string }>(
    `/projects/${projectId}/contract-takeovers/${takeoverId}/company-entity-corrections/${correctionId}/review`,
    body
  );
}

export function submitContractTakeoverReview(projectId: string, takeoverId: string) {
  return postJson<ContractTakeoverReadModel>(
    `/projects/${projectId}/contract-takeovers/${takeoverId}/review-submission`
  );
}

export function returnContractTakeoverForFinanceSupplement(
  projectId: string,
  takeoverId: string,
  body: ReturnContractTakeoverForSupplementPayload
) {
  return postJson<ContractTakeoverReadModel>(
    `/projects/${projectId}/contract-takeovers/${takeoverId}/finance-supplement-return`,
    body
  );
}

export function returnContractTakeoverForSupplement(
  projectId: string,
  takeoverId: string,
  body: ReturnContractTakeoverForSupplementPayload
) {
  return postJson<ContractTakeoverReadModel>(
    `/projects/${projectId}/contract-takeovers/${takeoverId}/supplement-return`,
    body
  );
}

export interface ConfirmContractTakeoverChangeBaselinePayload {
  originalSignedAmountCents: string;
  preTakeoverPositiveIncreaseCents: string;
  currentPassword: string;
}

export interface ConfirmContractTakeoverChangeBaselineReadModel {
  takeoverId: string;
  contractVersionId: string;
  changeBaselineConfirmed: true;
  originalBaseAmountCents: string;
  preTakeoverPositiveIncreaseCents: string;
}

export function confirmContractTakeoverChangeBaseline(
  projectId: string,
  takeoverId: string,
  body: ConfirmContractTakeoverChangeBaselinePayload
) {
  return postJson<ConfirmContractTakeoverChangeBaselineReadModel>(
    `/projects/${encodeURIComponent(projectId)}/contract-takeovers/${encodeURIComponent(takeoverId)}/change-baseline-confirmation`,
    body
  );
}

export interface UpdateSimpleTakeoverHistoricalInvoicedPayload {
  historicalInvoicedCents?: string;
  historicalInvoicedYuan?: string | number | null;
  reason: string;
}

export interface UpdateSimpleTakeoverHistoricalInvoicedResult {
  takeoverId: string;
  contractId: string;
  projectId: string;
  beforeHistoricalInvoicedCents: string;
  historicalInvoicedCents: string;
  historicalInvoicedYuan: number;
  updatedAt: string;
}

export function updateSimpleTakeoverHistoricalInvoiced(
  takeoverId: string,
  body: UpdateSimpleTakeoverHistoricalInvoicedPayload
) {
  return patchJson<UpdateSimpleTakeoverHistoricalInvoicedResult>(
    `/contract-takeovers/simple/${encodeURIComponent(takeoverId)}/historical-invoiced`,
    body
  );
}

export interface ConfirmSimpleTakeoverFinanceWithOpeningInvoicedPayload {
  note?: string;
  password?: string;
  confirmationPassword?: string;
  selfReviewReason?: string;
  historicalInvoicedYuan?: string | number | null;
}

export function confirmSimpleTakeoverFinanceWithOpeningInvoiced<TResponse = unknown>(
  takeoverId: string,
  payload: ConfirmSimpleTakeoverFinanceWithOpeningInvoicedPayload
) {
  const pwd = payload.password ?? payload.confirmationPassword;
  return postJson<TResponse>(
    `/contract-takeovers/simple/${encodeURIComponent(takeoverId)}/finance-confirm`,
    {
      ...(payload.note?.trim() ? { note: payload.note.trim() } : {}),
      ...(pwd ? { password: pwd, confirmationPassword: pwd } : {}),
      ...(payload.selfReviewReason ? { selfReviewReason: payload.selfReviewReason } : {}),
      ...(payload.historicalInvoicedYuan !== undefined &&
      payload.historicalInvoicedYuan !== null &&
      String(payload.historicalInvoicedYuan).trim() !== ""
        ? { historicalInvoicedYuan: payload.historicalInvoicedYuan }
        : {})
    }
  );
}
