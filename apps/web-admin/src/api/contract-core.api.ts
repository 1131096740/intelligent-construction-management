import type {
  ContractSigningMaterialChangeStatus,
  DraftLedgerView,
  LifecycleLedgerPage
} from "@jiangkong/shared-domain";
import {
  ContractApprovalReviewResultUnknownError,
  ContractApprovalWithdrawalResultUnknownError
} from "../lib/contract-approval-result";
import { ContractSigningMaterialChangeResultUnknownError } from "../lib/contract-signing-material-change-result";
import { apiFetch } from "./api-fetch";
import type { ApiFetchInit } from "./http";
import {
  extractApiErrorMessage,
  extractResponseRequestId,
  formatApiErrorMessage
} from "./error-message";
import type { ContractDetailResponse as ContractDetailReadModel } from "./contract-detail.api";
import type { WorkCompletionEntry } from "./contract-workbench.api";
import { CoreFlowApiError } from "./core-flow-http.helpers";
import type {
  AssignSettlementApprovalPayload,
  ConfirmContractArchivePayload,
  ContractApprovalOwnerRiskSnapshot,
  ContractApprovalReviewActionContext,
  ContractApprovalReviewActionDecision,
  ContractApprovalReviewPreflightReadModel,
  ContractApprovalWithdrawalActionContext,
  ContractApprovalWithdrawalCoordinates,
  ContractApprovalWithdrawalPreflightReadModel,
  ContractLedgerListReadModel,
  ExecuteContractApprovalReviewActionInput,
  ExecuteContractApprovalReviewActionResult,
  ExecuteContractApprovalWithdrawalActionInput,
  ExecuteContractApprovalWithdrawalActionResult,
  GeneratePaymentPdfArchivePayload,
  LedgerExportQueryParams,
  PrepareContractApprovalReviewActionInput,
  PrepareContractApprovalReviewActionResult,
  PrepareContractApprovalWithdrawalActionInput,
  PrepareContractApprovalWithdrawalActionResult,
  ReviewContractApprovalPayload,
  UploadContractArchiveFilePayload
} from "./core-flow-read.types";

async function ensureOk(response: Response, fallback: string): Promise<void> {
  if (response.ok) {
    return;
  }

  let message = "";
  let code: string | null = null;
  let requestId = extractResponseRequestId(response.headers?.get("x-request-id"));
  try {
    const data = (await response.clone().json()) as {
      code?: unknown;
      message?: unknown;
      errors?: unknown;
      requestId?: unknown;
    };
    requestId = extractResponseRequestId(response.headers?.get("x-request-id"), data);
    if (typeof data.code === "string") {
      code = data.code;
    }
    message = extractApiErrorMessage(data, response.status, fallback, requestId);
  } catch {
    // 响应体非 JSON，沿用兜底文案。
    message = formatApiErrorMessage("", response.status, fallback, requestId);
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

function triggerBlobDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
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
  triggerBlobDownload(blob, fileName);
}

export function fetchContractDetail(contractId: string, options?: { versionId?: string }) {
  const query = options?.versionId
    ? `?versionId=${encodeURIComponent(options.versionId)}`
    : "";
  return readJson<ContractDetailReadModel>(
    `/contracts/${encodeURIComponent(contractId)}${query}`,
    { "x-contract-numeric-protocol": "2" }
  );
}

export interface ContractSealConfirmationV2Payload {
  expectedApprovalInstanceId: string;
  expectedSealTaskId: string;
  documentContentRevision: number;
  documentContentFingerprint: string;
  confirmed: true;
}

export function confirmContractSealV2(versionId: string, body: ContractSealConfirmationV2Payload, responseIsCurrent: () => boolean) {
  return postJson<{ contractVersionId: string; approvalInstanceId: string; sealTaskId: string; status: "seal_approved_pending_archive" }>(
    `/contracts/${encodeURIComponent(versionId)}/seal-confirmation`, body, { retryUnauthorized: false, responseIsCurrent }
  );
}

export interface ContractSignedArchiveV2Payload extends Omit<ContractSealConfirmationV2Payload, "confirmed"> {
  archiveProtocolVersion: 2;
  archiveSource: "generated_approval";
  idempotencyKey: string;
  fileIds: string[];
  confirmedMatchingSignedDocument: true;
}
export interface ContractSignedArchiveV2Result {
  archiveId: string; contractVersionId: string; status: "effective"; fileIds: string[];
}
export type ContractSignedArchiveV2Lookup = { status: "unknown" } | {
  status: "archived"; requestSha256: string; intent: ContractSignedArchiveV2Payload; result: ContractSignedArchiveV2Result;
};
export function fetchSignedContractArchiveV2Result(versionId: string, key: string) {
  return readJson<ContractSignedArchiveV2Lookup>(`/contracts/${encodeURIComponent(versionId)}/archive-requests/${encodeURIComponent(key)}`);
}

export interface ContractDirectRegistrationPayload {
  archiveProtocolVersion: 2;
  archiveSource: "direct_signed";
  idempotencyKey: string;
  expectedDraftRevision: number;
  expectedInputSha256: string;
  fileIds: string[];
  confirmedMatchingSignedDocument: true;
}
export type ContractDirectRegistrationLookup = { status: "unknown" } | {
  status: "archived"; requestSha256: string; intent: ContractDirectRegistrationPayload; result: ContractSignedArchiveV2Result;
};
export function archiveSignedContractV2(versionId: string, body: ContractSignedArchiveV2Payload, responseIsCurrent: () => boolean): Promise<ContractSignedArchiveV2Result>;
export function archiveSignedContractV2(versionId: string, body: ContractDirectRegistrationPayload, responseIsCurrent: () => boolean): Promise<ContractSignedArchiveV2Result>;
export function archiveSignedContractV2(
  versionId: string,
  body: ContractSignedArchiveV2Payload | ContractDirectRegistrationPayload,
  responseIsCurrent: () => boolean
) {
  const options = { retryUnauthorized: false, responseIsCurrent };
  return postJson<ContractSignedArchiveV2Result>(`/contracts/${encodeURIComponent(versionId)}/signed-archive`, body, options);
}

export interface ContractSignedArchiveV2SubmissionPayload extends Omit<ContractSealConfirmationV2Payload, "confirmed"> {
  fileIds: string[];
  confirmedMatchingSignedDocument: true;
}
export interface ContractSignedArchiveV2SubmissionResult {
  reviewId: string;
  contractVersionId: string;
  status: "pending_confirm";
  fileIds: string[];
}
export interface ContractSignedArchiveV2ConfirmPayload {
  idempotencyKey: string;
  confirmedMatchingSignedDocument: true;
}
export interface ContractSignedArchiveV2ReturnPayload {
  reason: string;
}
export interface ContractSignedArchiveV2ReturnResult {
  reviewId: string;
  contractVersionId: string;
  status: "returned";
  returnReason: string;
}

export interface ContractSignedArchiveV2WithdrawPayload {
  reason?: string;
}

export interface ContractSignedArchiveV2WithdrawResult {
  reviewId: string;
  contractVersionId: string;
  status: "withdrawn";
  reason: string | null;
}

export function submitSignedContractArchiveV2(
  versionId: string,
  body: ContractSignedArchiveV2SubmissionPayload,
  responseIsCurrent: () => boolean
) {
  return postJson<ContractSignedArchiveV2SubmissionResult>(
    `/contracts/${encodeURIComponent(versionId)}/signed-archive-submissions`,
    body,
    { retryUnauthorized: false, responseIsCurrent }
  );
}

export function confirmSignedContractArchiveV2Review(
  versionId: string,
  reviewId: string,
  body: ContractSignedArchiveV2ConfirmPayload,
  responseIsCurrent: () => boolean
) {
  return postJson<ContractSignedArchiveV2Result>(
    `/contracts/${encodeURIComponent(versionId)}/signed-archive-submissions/${encodeURIComponent(reviewId)}/confirm`,
    body,
    { retryUnauthorized: false, responseIsCurrent }
  );
}

export function returnSignedContractArchiveV2Review(
  versionId: string,
  reviewId: string,
  body: ContractSignedArchiveV2ReturnPayload,
  responseIsCurrent: () => boolean
) {
  return postJson<ContractSignedArchiveV2ReturnResult>(
    `/contracts/${encodeURIComponent(versionId)}/signed-archive-submissions/${encodeURIComponent(reviewId)}/return`,
    body,
    { retryUnauthorized: false, responseIsCurrent }
  );
}

export function withdrawSignedContractArchiveV2Review(
  versionId: string,
  reviewId: string,
  body: ContractSignedArchiveV2WithdrawPayload,
  responseIsCurrent: () => boolean
) {
  return postJson<ContractSignedArchiveV2WithdrawResult>(
    `/contracts/${encodeURIComponent(versionId)}/signed-archive-submissions/${encodeURIComponent(reviewId)}/withdraw`,
    body,
    { retryUnauthorized: false, responseIsCurrent }
  );
}
export interface ContractSigningMaterialChangeActionContext {
  routeContractId: string;
  contractId: string;
  contractVersionId: string;
  expectedRevision: number;
  expectedSealTaskId: string;
  expectedStatus: ContractSigningMaterialChangeStatus;
}

export interface ContractSigningMaterialChangePayload {
  expectedRevision: number;
  expectedSealTaskId: string;
  expectedStatus: ContractSigningMaterialChangeStatus;
  reason: string;
}

export interface ContractSigningMaterialChangeResponse {
  status: "draft";
  draftRevision: number;
  requiresReapproval: true;
}

export interface ExecuteContractSigningMaterialChangeInput<
  TContext extends ContractSigningMaterialChangeActionContext
> {
  capture(): TContext | null;
  current(context: TContext, fresh?: ContractDetailReadModel): boolean;
  stale(context: TContext): void | Promise<void>;
  complete?(
    context: TContext,
    response: ContractSigningMaterialChangeResponse
  ): void | Promise<void>;
  fail?(context: TContext, error: unknown): void | Promise<void>;
  finish?(context: TContext): void | Promise<void>;
  reason: string | ((context: TContext) => string);
}

export type ExecuteContractSigningMaterialChangeResult<
  TContext extends ContractSigningMaterialChangeActionContext
> =
  | { status: "not_started" }
  | { status: "stale"; context: TContext }
  | { status: "failed"; context: TContext }
  | {
      status: "completed";
      context: TContext;
      response: ContractSigningMaterialChangeResponse;
    };

const MATERIAL_CHANGE_TASK_STATUS_BY_VERSION_STATUS: Record<
  ContractSigningMaterialChangeStatus,
  string
> = {
  approved_pending_seal: "pending_approval",
  in_seal: "in_seal",
  seal_approved_pending_archive: "completed",
  pending_archive_confirm: "completed"
};

function assertContractSigningMaterialChangePreflight(
  context: ContractSigningMaterialChangeActionContext,
  fresh: ContractDetailReadModel
) {
  const enabledActions = fresh.availableActions.filter(
    (action) =>
      action.key === "report_signing_material_change" && action.enabled
  );
  const coordinates = fresh.signingMaterialChangeContext;
  if (
    fresh.id !== context.contractId ||
    fresh.contractVersionId !== context.contractVersionId ||
    fresh.draftRevision !== context.expectedRevision ||
    fresh.sealTask?.id !== context.expectedSealTaskId ||
    fresh.sealTask.status !==
      MATERIAL_CHANGE_TASK_STATUS_BY_VERSION_STATUS[context.expectedStatus] ||
    enabledActions.length !== 1 ||
    coordinates?.expectedRevision !== context.expectedRevision ||
    coordinates.expectedSealTaskId !== context.expectedSealTaskId ||
    coordinates.expectedStatus !== context.expectedStatus
  ) {
    throw new Error(
      "合同签署状态已变化，未执行实质变化申报，请刷新详情后重试"
    );
  }
}

export async function executeContractSigningMaterialChange<
  TContext extends ContractSigningMaterialChangeActionContext
>(
  input: ExecuteContractSigningMaterialChangeInput<TContext>
): Promise<ExecuteContractSigningMaterialChangeResult<TContext>> {
  const context = input.capture();
  if (!context) return { status: "not_started" };
  try {
    if (!input.current(context)) {
      await input.stale(context);
      return { status: "stale", context };
    }

    const fresh = await fetchContractDetail(context.routeContractId);
    if (!input.current(context, fresh)) {
      await input.stale(context);
      return { status: "stale", context };
    }
    assertContractSigningMaterialChangePreflight(context, fresh);
    const reason = typeof input.reason === "function"
      ? input.reason(context)
      : input.reason;

    const payload: ContractSigningMaterialChangePayload = {
      expectedRevision: context.expectedRevision,
      expectedSealTaskId: context.expectedSealTaskId,
      expectedStatus: context.expectedStatus,
      reason
    };
    let response: ContractSigningMaterialChangeResponse;
    try {
      const rawResponse = await postJson<unknown>(
        governedContractPath(
          context.contractVersionId,
          "signing/material-change"
        ),
        payload
      );
      if (
        !rawResponse ||
        typeof rawResponse !== "object" ||
        (rawResponse as { status?: unknown }).status !== "draft" ||
        (rawResponse as { requiresReapproval?: unknown }).requiresReapproval !== true ||
        !Number.isInteger((rawResponse as { draftRevision?: unknown }).draftRevision) ||
        (rawResponse as { draftRevision: number }).draftRevision !==
          payload.expectedRevision + 1
      ) {
        throw new Error("服务端返回的退回重审结果与请求版本不一致");
      }
      response = rawResponse as ContractSigningMaterialChangeResponse;
    } catch (error) {
      if (error instanceof CoreFlowApiError) throw error;
      throw new ContractSigningMaterialChangeResultUnknownError(error);
    }
    if (!input.current(context, fresh)) {
      await input.stale(context);
      return { status: "stale", context };
    }
    await input.complete?.(context, response);
    return { status: "completed", context, response };
  } catch (error) {
    if (!input.fail) throw error;
    await input.fail(context, error);
    return { status: "failed", context };
  } finally {
    await input.finish?.(context);
  }
}

export interface ContractChangeVersionProjection {
  id: string;
  contractId: string;
  versionNo: number;
  changeType: string;
  status: string;
  amountCents: string;
  baseVersionId: string | null;
  supersedesVersionId: string | null;
  changeReason: string | null;
  changeDirection: string | null;
  changeAmountCents: string | null;
  originalBaseAmountCents: string | null;
  cumulativeIncreaseCents: string;
  cumulativeDecreaseCents: string;
  amountLimitType: "capped" | "unlimited";
  enhancedApproval: boolean;
  enhancedApprovalReasons: string[];
  approvalRoute: Array<{ name: string; mode: string; roleKeys: string[] }>;
}

export interface ContractChangeEligibilityReadModel {
  eligible: boolean;
  availableActions: Array<"create_contract_change_draft">;
  reason: string | null;
  currentEffective: ContractChangeVersionProjection | null;
  activeChange: ContractChangeVersionProjection | null;
}

export interface SignedContractChange {
  id: string;
  baseVersionId: string;
  sequenceNo: number;
  status: "draft" | "pending_review" | "approved" | "rejected" | "abandoned" | "cancelled";
  summary: string;
  paymentAgreementText: string | null;
  amountDeltaYuan: string;
  precedingAmountYuan: string | null;
  effectiveAmountYuan: string | null;
  appendixFileId: string;
  appendixFileName?: string | null;
  appendixMimeType?: string | null;
  requiresSelfReview: boolean;
  reviewReason: string | null;
  canWithdraw?: boolean;
  canEditDraft?: boolean;
  canResubmit?: boolean;
  canAbandon?: boolean;
}

export interface SignedContractChanges {
  baseVersionId: string;
  originalAmountYuan: string | null;
  currentPaymentAgreementText: string | null;
  effectiveAmountYuan: string | null;
  totalEffectiveSettlementYuan: string;
  cumulativePaidYuan: string;
  belowSettled: boolean;
  belowPaid: boolean;
  canSubmit: boolean;
  canReview: boolean;
  canDownloadOriginals: boolean;
  changes: SignedContractChange[];
}

export function fetchSignedContractChanges(versionId: string) {
  return readJson<SignedContractChanges>(`/contracts/${encodeURIComponent(versionId)}/signed-changes`);
}

export function submitSignedContractChange(versionId: string, body: {
  fileId: string; summary: string; amountDeltaYuan: string; paymentAgreementText?: string;
}) {
  return postJson(`/contracts/${encodeURIComponent(versionId)}/signed-changes`, body);
}

export function reviewSignedContractChange(versionId: string, changeId: string, body: {
  decision: "approve" | "reject"; reason?: string; selfReviewReason?: string; confirmationPassword?: string;
}) {
  return postJson(`/contracts/${encodeURIComponent(versionId)}/signed-changes/${encodeURIComponent(changeId)}/review`, body);
}

export function withdrawSignedContractChange(versionId: string, changeId: string, body?: { reason?: string }) {
  return postJson(`/contracts/${encodeURIComponent(versionId)}/signed-changes/${encodeURIComponent(changeId)}/withdraw`, body ?? {});
}

export function updateSignedContractChangeDraft(versionId: string, changeId: string, body: {
  fileId?: string; summary?: string; amountDeltaYuan?: string; paymentAgreementText?: string | null;
}) {
  return patchJson(`/contracts/${encodeURIComponent(versionId)}/signed-changes/${encodeURIComponent(changeId)}/draft`, body);
}

export function resubmitSignedContractChangeDraft(versionId: string, changeId: string, body?: {
  fileId?: string; summary?: string; amountDeltaYuan?: string; paymentAgreementText?: string | null;
}) {
  return postJson(`/contracts/${encodeURIComponent(versionId)}/signed-changes/${encodeURIComponent(changeId)}/resubmit`, body ?? {});
}

export function abandonSignedContractChangeDraft(versionId: string, changeId: string, body?: { reason?: string }) {
  return postJson(`/contracts/${encodeURIComponent(versionId)}/signed-changes/${encodeURIComponent(changeId)}/abandon`, body ?? {});
}

export interface EffectiveTaxFacts {
  invoiceType: string | null;
  taxRate: string | null;
}

export interface ContractTaxRevision {
  id: string;
  kind: "supplement" | "correction";
  status: "pending_contract_confirmation" | "confirmed" | "rejected";
  before: EffectiveTaxFacts;
  proposed: EffectiveTaxFacts;
  explanation: string | null;
  reviewComment: string | null;
  requiresSelfReview: boolean;
}

export function fetchContractTaxRevisions(versionId: string) {
  return readJson<{ versionId: string; current: EffectiveTaxFacts; revisions: ContractTaxRevision[]; canSubmit: boolean; canReview: boolean }>(
    `/contracts/${encodeURIComponent(versionId)}/tax-revisions`
  );
}

export function submitContractTaxRevision(versionId: string, body: { explanation: string; invoiceType?: string; taxRate?: string }) {
  return postJson(`/contracts/${encodeURIComponent(versionId)}/tax-revisions`, body);
}

export function reviewContractTaxRevision(versionId: string, revisionId: string, body: {
  decision: "approve" | "reject"; reason?: string; selfReviewReason?: string; confirmationPassword?: string;
}) {
  return postJson(`/contracts/${encodeURIComponent(versionId)}/tax-revisions/${encodeURIComponent(revisionId)}/review`, body);
}


export function fetchContractLedger(options?: Pick<ApiFetchInit, "retryUnauthorized" | "responseIsCurrent">) {
  return readJson<ContractLedgerListReadModel>("/contracts", { "x-contract-numeric-protocol": "2" }, options);
}

export type ContractLifecycleLedgerRow = ContractLedgerListReadModel["rows"][number] & {
  contractId?: string;
  contractVersionId?: string;
  projectId?: string;
  source?: "system" | "historical_takeover";
  changeType?: string | null;
  historicalTakeoverFlow?: boolean;
  takeoverId?: string | null;
  takeoverStatus?: string | null;
  takeoverReadable?: boolean;
  takeoverRelationMismatch?: boolean;
  typePricing?: string;
  status?: string;
  workbenchEditable?: boolean;
  lifecycleKind?: "pristine_draft" | "approval_draft" | "formal_record";
  draftRevision?: number;
  lifecycleUpdatedAt?: string;
  abandonedAt?: string | null;
  abandonReason?: string | null;
  canCreatePayment?: boolean;
  copyAvailable?: boolean;
  myApprovalTurnState?: "current" | "upcoming" | "none" | null;
  nodesAheadCount?: number | null;
  myUpcomingNodeName?: string | null;
};

export type ContractLifecycleLedgerFilterParams = Pick<
  LedgerExportQueryParams,
  "projectId" | "dateFrom" | "dateTo" | "status" | "keyword" | "sort"
> & {
  scope?: "formal_ledger";
};

export function fetchContractLifecycleLedger(
  view: DraftLedgerView,
  page: number,
  pageSize: number,
  filters?: ContractLifecycleLedgerFilterParams
) {
  const query = new URLSearchParams({
    view,
    page: String(page),
    pageSize: String(pageSize)
  });
  if (filters) {
    if (
      filters.scope === "formal_ledger" ||
      (filters.scope === undefined && view === "formal_ledger")
    ) {
      query.set("scope", "formal_ledger");
    }
    const projectId = filters.projectId?.trim();
    const dateFrom = filters.dateFrom?.trim();
    const dateTo = filters.dateTo?.trim();
    const status = filters.status?.trim();
    const keyword = filters.keyword?.trim();
    const sort = filters.sort?.trim();
    if (projectId) query.set("projectId", projectId);
    if (dateFrom) query.set("dateFrom", dateFrom);
    if (dateTo) query.set("dateTo", dateTo);
    if (status) query.set("status", status);
    if (keyword) query.set("keyword", keyword);
    if (sort) query.set("sort", sort);
  }
  return readJson<LifecycleLedgerPage<ContractLifecycleLedgerRow>>(
    `/contracts/lifecycle-ledger?${query.toString()}`,
    { "x-contract-numeric-protocol": "2" }
  );
}

export function downloadContractLedgerExport(query?: LedgerExportQueryParams & { scope?: "formal_ledger" }) {
  const params = new URLSearchParams();
  if (query?.scope) params.set("scope", query.scope);
  if (query?.projectId) params.set("projectId", query.projectId);
  if (query?.dateFrom) params.set("dateFrom", query.dateFrom);
  if (query?.dateTo) params.set("dateTo", query.dateTo);
  if (query?.status) params.set("status", query.status);
  if (query?.keyword) params.set("keyword", query.keyword);
  if (query?.sort) params.set("sort", query.sort);
  if (query?.columns?.length) params.set("columns", query.columns.join(","));
  const suffix = params.toString();
  return suffix
    ? downloadWorkbook(
        `/contracts/ledger-export?${suffix}`,
        "合同台账.xlsx",
        "导出合同台账失败",
        { "x-contract-numeric-protocol": "2" }
      )
    : downloadWorkbook(
        "/contracts/ledger-export",
        "合同台账.xlsx",
        "导出合同台账失败",
        { "x-contract-numeric-protocol": "2" }
      );
}

export type ContractWorkbenchUnifiedView =
  | "in_progress"
  | "my_drafts"
  | "returned_for_revision"
  | "ended";

export type ContractWorkbenchUnifiedRelationship =
  | "inside"
  | "outside"
  | "upward"
  | "owner"
  | "unclassified";

export type ContractWorkbenchUnifiedStage =
  | "in_approval"
  | "pending_seal"
  | "pending_archive_upload"
  | "pending_archive_confirm_or_confirm"
  | "pending_archive_confirm"
  | "pending_confirm"
  | "returned_for_revision"
  | "draft"
  | "returned"
  | "ended";

export type ContractWorkbenchUnifiedStageFilter =
  | "in_approval"
  | "pending_seal"
  | "pending_archive_upload"
  | "pending_archive_confirm_or_confirm"
  | "returned_for_revision";

export type ContractWorkbenchUnifiedSourceMode =
  | "new_approval"
  | "signed_record"
  | "legacy_takeover"
  | "supplement_change";

export interface ContractWorkbenchUnifiedQuery {
  view?: ContractWorkbenchUnifiedView;
  relationship?: ContractWorkbenchUnifiedRelationship;
  stage?: ContractWorkbenchUnifiedStageFilter;
  sourceMode?: ContractWorkbenchUnifiedSourceMode;
  projectId?: string;
  keyword?: string;
  dateFrom?: string;
  dateTo?: string;
  sort?: string;
  page?: number;
  pageSize?: number;
}

export interface ContractWorkbenchUnifiedExportQuery
  extends Omit<ContractWorkbenchUnifiedQuery, "page" | "pageSize"> {
  columns?: string[];
}

export interface ContractWorkbenchUnifiedRow {
  rowKey: string;
  recordKind: string;
  contractId: string | null;
  entityId: string;
  relationship: ContractWorkbenchUnifiedRelationship;
  relationshipLabel?: string;
  sourceMode: ContractWorkbenchUnifiedSourceMode;
  sourceModeLabel?: string;
  code: string;
  name: string;
  versionNo?: number | null;
  draftRevision?: number | null;
  isSupplementOrChange?: boolean;
  projectId: string;
  projectName: string;
  projectContractingMode?: string | null;
  partyAName: string;
  partyBName: string;
  amountYuan?: string | null;
  amountDisplay: string;
  status: string;
  statusLabel: string;
  bucket: ContractWorkbenchUnifiedView;
  stage: ContractWorkbenchUnifiedStage;
  stageLabel?: string;
  currentHandlerLabel?: string | null;
  currentHandlerNames?: string[];
  currentHandlerMode?: "single" | "any" | "all";
  currentHandlerSubtitle?: string | null;
  myApprovalTurnState?: "current" | "upcoming" | "none" | null;
  nodesAheadCount?: number | null;
  myUpcomingNodeName?: string | null;
  isMyTurn?: boolean;
  returnReason?: string | null;
  ownerUserId?: string | null;
  ownerName?: string | null;
  createdAt: string;
  updatedAt: string;
  targetPath: string;
  primaryActionLabel: string;
  canDeleteDraft?: boolean;
  endedAt?: string | null;
  retentionProtected?: boolean;
  canToggleRetention?: boolean;
  canInitiatePayment?: boolean;
}

export interface ContractWorkbenchViewCounts {
  in_progress: number;
  my_drafts: number;
  returned_for_revision: number;
  ended: number;
}

export interface ContractWorkbenchStageCounts {
  in_approval: number;
  pending_seal: number;
  pending_archive_upload: number;
  pending_archive_confirm_or_confirm: number;
  returned_for_revision: number;
}

export interface ContractCategoryCounts {
  inside: number;
  outside: number;
  upward: number;
  owner: number;
}

export interface ContractEffectiveCrossCount {
  effectiveTotal: number;
  effectiveByCategory: ContractCategoryCounts;
  unclassifiedCount: number;
}

export interface ContractWorkbenchUnifiedResponse {
  items: ContractWorkbenchUnifiedRow[];
  meta: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
  viewCounts: ContractWorkbenchViewCounts;
  stageCounts: ContractWorkbenchStageCounts;
  effectiveCrossCount: ContractEffectiveCrossCount;
}

export interface ContractLedgerCrossCountsResponse extends ContractEffectiveCrossCount {
  inProgressTotal: number;
  inProgressByCategory: ContractCategoryCounts;
}

function buildContractWorkbenchUnifiedParams(
  query?: ContractWorkbenchUnifiedQuery & { columns?: string[] }
): URLSearchParams {
  const params = new URLSearchParams();
  if (!query) return params;
  if (query.view) params.set("view", query.view);
  if (query.relationship) params.set("relationship", query.relationship);
  if (query.stage) params.set("stage", query.stage);
  if (query.sourceMode) params.set("sourceMode", query.sourceMode);
  const projectId = query.projectId?.trim();
  const keyword = query.keyword?.trim();
  const dateFrom = query.dateFrom?.trim();
  const dateTo = query.dateTo?.trim();
  const sort = query.sort?.trim();
  if (projectId) params.set("projectId", projectId);
  if (keyword) params.set("keyword", keyword);
  if (dateFrom) params.set("dateFrom", dateFrom);
  if (dateTo) params.set("dateTo", dateTo);
  if (sort) params.set("sort", sort);
  if (typeof query.page === "number" && Number.isFinite(query.page) && query.page > 0) {
    params.set("page", String(Math.floor(query.page)));
  }
  if (typeof query.pageSize === "number" && Number.isFinite(query.pageSize) && query.pageSize > 0) {
    params.set("pageSize", String(Math.floor(query.pageSize)));
  }
  if (query.columns?.length) {
    params.set("columns", query.columns.join(","));
  }
  return params;
}

export function fetchContractWorkbenchUnified(
  query?: ContractWorkbenchUnifiedQuery
): Promise<ContractWorkbenchUnifiedResponse> {
  const params = buildContractWorkbenchUnifiedParams(query);
  const suffix = params.toString();
  return readJson<ContractWorkbenchUnifiedResponse>(
    suffix ? `/contracts/workbench-unified?${suffix}` : "/contracts/workbench-unified",
    { "x-contract-numeric-protocol": "2" }
  );
}

export function fetchContractLedgerCrossCounts(
  query?: { projectId?: string }
): Promise<ContractLedgerCrossCountsResponse> {
  const params = new URLSearchParams();
  const projectId = query?.projectId?.trim();
  if (projectId) params.set("projectId", projectId);
  const suffix = params.toString();
  return readJson<ContractLedgerCrossCountsResponse>(
    suffix ? `/contracts/ledger-cross-counts?${suffix}` : "/contracts/ledger-cross-counts",
    { "x-contract-numeric-protocol": "2" }
  );
}

export function exportContractWorkbenchUnified(
  query?: ContractWorkbenchUnifiedExportQuery
): Promise<void> {
  const params = buildContractWorkbenchUnifiedParams(query);
  const suffix = params.toString();
  return downloadWorkbook(
    suffix ? `/contracts/workbench-unified/export?${suffix}` : "/contracts/workbench-unified/export",
    "合同工作台办理清单.xlsx",
    "导出合同工作台失败",
    { "x-contract-numeric-protocol": "2" }
  );
}


export function uploadContractArchiveFile(
  contractVersionId: string,
  body: UploadContractArchiveFilePayload
) {
  return postJson<unknown>(`/contracts/${contractVersionId}/archive-files`, body);
}

export function confirmContractArchive(
  contractVersionId: string,
  body: ConfirmContractArchivePayload
) {
  return postJson<unknown>(`/contracts/${contractVersionId}/archive-confirmation`, body);
}

export async function prepareContractApprovalReviewAction(
  input: PrepareContractApprovalReviewActionInput
): Promise<PrepareContractApprovalReviewActionResult> {
  const context = normalizeContractApprovalReviewAction(input);
  if (!input.isCurrent(context)) {
    return { status: "stale", context };
  }

  const preflight = await fetchContractDetail(
    context.routeContractId
  ) as ContractApprovalReviewPreflightReadModel;
  if (!input.isCurrent(context)) {
    return { status: "stale", context };
  }
  assertContractApprovalReviewPreflight(context, preflight);
  if (!input.isCurrent(context)) {
    return { status: "stale", context };
  }

  return { status: "ready", context, preflight };
}

export async function executeContractApprovalReviewAction(
  input: ExecuteContractApprovalReviewActionInput
): Promise<ExecuteContractApprovalReviewActionResult> {
  const capturedContext = input.capture(input.decision);
  if (!capturedContext) return { status: "not_started" };
  let activeContext = capturedContext;

  try {
    const frozenCapturedContext = normalizeContractApprovalReviewAction(
      capturedContext
    );
    activeContext = frozenCapturedContext;
    const prepared = await input.preflight(frozenCapturedContext);
    activeContext = prepared.context;
    if (
      prepared.status !== "ready" ||
      !sameContractApprovalReviewContext(
        frozenCapturedContext,
        prepared.context
      ) ||
      !input.current(frozenCapturedContext, prepared)
    ) {
      await input.stale(frozenCapturedContext);
      return { status: "stale", context: frozenCapturedContext };
    }

    const payload = contractApprovalReviewActionPayload(
      activeContext,
      input.decision
    );
    let response: unknown;
    try {
      response = await postJson<unknown>(
        `/contracts/${encodeURIComponent(activeContext.contractVersionId)}/approval`,
        payload
      );
    } catch (error) {
      if (error instanceof CoreFlowApiError && error.status < 500) {
        throw error;
      }
      throw new ContractApprovalReviewResultUnknownError(error);
    }

    if (!input.current(frozenCapturedContext, prepared)) {
      await input.stale(activeContext);
      return { status: "stale", context: activeContext };
    }
    await input.complete(activeContext, response);
    return { status: "completed", context: activeContext, response };
  } catch (error) {
    await input.fail(activeContext, error);
    return { status: "failed", context: activeContext, error };
  } finally {
    input.finish(activeContext);
  }
}

function contractApprovalReviewActionPayload(
  context: ContractApprovalReviewActionContext,
  decision: ContractApprovalReviewActionDecision
): ReviewContractApprovalPayload {
  if (
    context.decision !== decision ||
    (decision !== "approve" && !context.comment) ||
    (context.requiresSelfReviewConfirmation &&
      (!context.selfReviewReason ||
        !context.confirmationPassword?.trim())) ||
    (decision === "approve" &&
      context.ownerContractRisk?.requiresExplicitConfirmation === true &&
      !context.ownerContractRiskConfirmed)
  ) {
    throw new Error(
      "合同审批上下文无效，请重新读取当前合同后再操作"
    );
  }

  return {
    decision,
    ...(context.comment ? { comment: context.comment } : {}),
    ...(context.requiresSelfReviewConfirmation
      ? {
          selfReviewReason: context.selfReviewReason,
          confirmationPassword: context.confirmationPassword
        }
      : {}),
    ...(decision === "approve" &&
    context.ownerContractRisk?.requiresExplicitConfirmation
      ? {
          ownerContractRiskConfirmed: true,
          expectedOwnerContractRisk: context.ownerContractRisk
        }
      : {}),
    expectedContractUpdatedAt: context.expectedContractUpdatedAt,
    expectedApprovalInstanceId: context.expectedApprovalInstanceId,
    expectedNodeIndex: context.expectedNodeIndex,
    expectedApprovalUpdatedAt: context.expectedApprovalUpdatedAt,
    ...(context.expectedParallelApprovalEpoch !== undefined
      ? { expectedParallelApprovalEpoch: context.expectedParallelApprovalEpoch }
      : {})
  };
}

function normalizeContractApprovalReviewAction(
  input: ContractApprovalReviewActionContext
): ContractApprovalReviewActionContext {
  const ownerScope = input.ownerScope.trim();
  const routeContractId = input.routeContractId.trim();
  const contractId = input.contractId.trim();
  const contractVersionId = input.contractVersionId.trim();
  const expectedContractUpdatedAt =
    input.expectedContractUpdatedAt.trim();
  const expectedApprovalInstanceId =
    input.expectedApprovalInstanceId.trim();
  const expectedApprovalUpdatedAt =
    input.expectedApprovalUpdatedAt.trim();
  const comment = input.comment?.trim() || undefined;
  const selfReviewReason = input.requiresSelfReviewConfirmation
    ? input.selfReviewReason?.trim() || undefined
    : undefined;
  const confirmationPassword = input.requiresSelfReviewConfirmation
    ? input.confirmationPassword
    : undefined;
  const ownerContractRisk = normalizeContractApprovalOwnerRisk(
    input.ownerContractRisk
  );
  if (
    !ownerScope ||
    !routeContractId ||
    !contractId ||
    !contractVersionId ||
    !expectedContractUpdatedAt ||
    !expectedApprovalInstanceId ||
    !expectedApprovalUpdatedAt ||
    (input.expectedParallelApprovalEpoch !== undefined &&
      (typeof input.expectedParallelApprovalEpoch !== "string" ||
        !/^[a-f0-9]{64}$/u.test(input.expectedParallelApprovalEpoch))) ||
    !Number.isInteger(input.routeGeneration) ||
    input.routeGeneration < 0 ||
    !Number.isInteger(input.detailEpoch) ||
    input.detailEpoch < 0 ||
    !Number.isInteger(input.dialogGeneration) ||
    input.dialogGeneration < 0 ||
    !Number.isInteger(input.operationId) ||
    input.operationId < 1 ||
    !Number.isInteger(input.expectedNodeIndex) ||
    input.expectedNodeIndex < 0 ||
    !["approve", "reject", "return_to_applicant", "return_to_previous"].includes(input.decision) ||
    typeof input.requiresSelfReviewConfirmation !== "boolean" ||
    typeof input.ownerContractRiskConfirmed !== "boolean" ||
    (input.decision !== "approve" && !comment) ||
    (input.requiresSelfReviewConfirmation &&
      (!selfReviewReason || !confirmationPassword?.trim())) ||
    (input.decision === "approve" &&
      ownerContractRisk?.requiresExplicitConfirmation === true &&
      !input.ownerContractRiskConfirmed)
  ) {
    throw new Error(
      "合同审批上下文无效，请重新读取当前合同后再操作"
    );
  }

  return Object.freeze({
    ownerScope,
    routeGeneration: input.routeGeneration,
    detailEpoch: input.detailEpoch,
    dialogGeneration: input.dialogGeneration,
    operationId: input.operationId,
    routeContractId,
    contractId,
    contractVersionId,
    expectedContractUpdatedAt,
    expectedApprovalInstanceId,
    expectedNodeIndex: input.expectedNodeIndex,
    expectedApprovalUpdatedAt,
    ...(input.expectedParallelApprovalEpoch !== undefined
      ? { expectedParallelApprovalEpoch: input.expectedParallelApprovalEpoch }
      : {}),
    decision: input.decision,
    requiresSelfReviewConfirmation:
      input.requiresSelfReviewConfirmation,
    ownerContractRisk,
    ownerContractRiskConfirmed: input.ownerContractRiskConfirmed,
    ...(comment ? { comment } : {}),
    ...(selfReviewReason ? { selfReviewReason } : {}),
    ...(confirmationPassword ? { confirmationPassword } : {})
  });
}

function sameContractApprovalReviewContext(
  expected: ContractApprovalReviewActionContext,
  actual: ContractApprovalReviewActionContext
) {
  return (
    expected.ownerScope === actual.ownerScope &&
    expected.routeGeneration === actual.routeGeneration &&
    expected.detailEpoch === actual.detailEpoch &&
    expected.dialogGeneration === actual.dialogGeneration &&
    expected.operationId === actual.operationId &&
    expected.routeContractId === actual.routeContractId &&
    expected.contractId === actual.contractId &&
    expected.contractVersionId === actual.contractVersionId &&
    expected.expectedContractUpdatedAt ===
      actual.expectedContractUpdatedAt &&
    expected.expectedApprovalInstanceId ===
      actual.expectedApprovalInstanceId &&
    expected.expectedNodeIndex === actual.expectedNodeIndex &&
    expected.expectedApprovalUpdatedAt ===
      actual.expectedApprovalUpdatedAt &&
    expected.expectedParallelApprovalEpoch === actual.expectedParallelApprovalEpoch &&
    expected.decision === actual.decision &&
    expected.comment === actual.comment &&
    expected.requiresSelfReviewConfirmation ===
      actual.requiresSelfReviewConfirmation &&
    expected.selfReviewReason === actual.selfReviewReason &&
    expected.confirmationPassword === actual.confirmationPassword &&
    expected.ownerContractRiskConfirmed ===
      actual.ownerContractRiskConfirmed &&
    sameContractApprovalOwnerRisk(
      expected.ownerContractRisk,
      actual.ownerContractRisk
    )
  );
}

function normalizeContractApprovalOwnerRisk(
  input: ContractApprovalOwnerRiskSnapshot | null
): ContractApprovalOwnerRiskSnapshot | null {
  if (input === null) return null;
  if (
    !["clear", "missing_owner_contract", "exceeds_owner_contract", "uncapped_owner_contract"].includes(
      input.status
    ) ||
    typeof input.ownerContractAmountCents !== "string" ||
    typeof input.downstreamContractAmountCents !== "string" ||
    typeof input.excessAmountCents !== "string" ||
    typeof input.message !== "string" ||
    typeof input.requiresExplicitConfirmation !== "boolean"
  ) {
    throw new Error(
      "合同审批上下文无效，请重新读取当前合同后再操作"
    );
  }
  return Object.freeze({
    status: input.status,
    ownerContractAmountCents: input.ownerContractAmountCents,
    downstreamContractAmountCents:
      input.downstreamContractAmountCents,
    excessAmountCents: input.excessAmountCents,
    message: input.message,
    requiresExplicitConfirmation: input.requiresExplicitConfirmation
  });
}

function assertContractApprovalReviewPreflight(
  context: ContractApprovalReviewActionContext,
  preflight: ContractApprovalReviewPreflightReadModel
) {
  const enabledReviewActions = preflight.availableActions.filter(
    (action) => action.key === "review_approval" && action.enabled
  );
  const coordinates = preflight.reviewApprovalContext;
  const matchesReviewCoordinates = coordinates &&
    (context.expectedParallelApprovalEpoch === undefined
      ? coordinates.expectedContractUpdatedAt === context.expectedContractUpdatedAt &&
        coordinates.expectedApprovalUpdatedAt === context.expectedApprovalUpdatedAt
      : coordinates.expectedParallelApprovalEpoch === context.expectedParallelApprovalEpoch);
  if (
    preflight.id !== context.contractId ||
    preflight.contractVersionId !== context.contractVersionId ||
    preflight.lifecycleUpdatedAt !== coordinates?.expectedContractUpdatedAt ||
    enabledReviewActions.length !== 1 ||
    (enabledReviewActions[0]?.requiresSelfReviewConfirmation === true) !==
      context.requiresSelfReviewConfirmation ||
    !coordinates || !matchesReviewCoordinates ||
    coordinates.expectedApprovalInstanceId !==
      context.expectedApprovalInstanceId ||
    coordinates.expectedNodeIndex !== context.expectedNodeIndex ||
    !sameContractApprovalOwnerRisk(
      context.ownerContractRisk,
      preflight.ownerContractRisk ?? null
    )
  ) {
    throw new Error(
      "合同审批资格、风险或审批坐标已变化，请重新读取当前合同"
    );
  }
}

function sameContractApprovalOwnerRisk(
  expected: ContractApprovalOwnerRiskSnapshot | null,
  actual: ContractDetailReadModel["ownerContractRisk"] | null
) {
  if (expected === null || actual == null) {
    return expected === null && actual == null;
  }
  return (
    expected.status === actual.status &&
    expected.ownerContractAmountCents === actual.ownerContractAmountCents &&
    expected.downstreamContractAmountCents ===
      actual.downstreamContractAmountCents &&
    expected.excessAmountCents === actual.excessAmountCents &&
    expected.message === actual.message &&
    expected.requiresExplicitConfirmation ===
      actual.requiresExplicitConfirmation
  );
}

export async function prepareContractApprovalWithdrawalAction(
  input: PrepareContractApprovalWithdrawalActionInput
): Promise<PrepareContractApprovalWithdrawalActionResult> {
  const context = normalizeContractApprovalWithdrawalAction(input);
  if (!input.isCurrent(context)) {
    return { status: "stale", context };
  }

  const preflight = await fetchContractDetail(
    context.routeContractId
  ) as ContractApprovalWithdrawalPreflightReadModel;
  if (!input.isCurrent(context)) {
    return { status: "stale", context };
  }
  assertContractApprovalWithdrawalPreflight(context, preflight);
  if (!input.isCurrent(context)) {
    return { status: "stale", context };
  }

  return { status: "ready", context, preflight };
}

export async function executeContractApprovalWithdrawalAction(
  input: ExecuteContractApprovalWithdrawalActionInput
): Promise<ExecuteContractApprovalWithdrawalActionResult> {
  const capturedContext = input.capture(input.action);
  if (!capturedContext) return { status: "not_started" };
  let activeContext = capturedContext;

  try {
    const frozenCapturedContext = normalizeContractApprovalWithdrawalAction(
      capturedContext
    );
    activeContext = frozenCapturedContext;
    const prepared = await input.preflight(frozenCapturedContext);
    activeContext = prepared.context;
    if (
      prepared.status !== "ready" ||
      !sameContractApprovalWithdrawalContext(
        frozenCapturedContext,
        prepared.context
      ) ||
      !input.current(frozenCapturedContext, prepared)
    ) {
      await input.stale(frozenCapturedContext);
      return { status: "stale", context: frozenCapturedContext };
    }

    let response: unknown;
    try {
      response = await postJson<unknown>(
        `/contracts/${encodeURIComponent(activeContext.contractVersionId)}/approval-withdrawal`,
        contractApprovalWithdrawalPayload(activeContext)
      );
    } catch (error) {
      if (error instanceof CoreFlowApiError && error.status < 500) {
        throw error;
      }
      throw new ContractApprovalWithdrawalResultUnknownError(error);
    }

    if (!input.current(frozenCapturedContext, prepared)) {
      throw new ContractApprovalWithdrawalResultUnknownError(
        new Error("合同审批撤回请求已发出，但提交后的页面归属已变化")
      );
    }
    await input.complete(activeContext, response);
    return { status: "completed", context: activeContext, response };
  } catch (error) {
    await input.fail(activeContext, error);
    return { status: "failed", context: activeContext, error };
  } finally {
    input.finish(activeContext);
  }
}

function normalizeContractApprovalWithdrawalAction(
  input: ContractApprovalWithdrawalActionContext
): ContractApprovalWithdrawalActionContext {
  const ownerScope = input.ownerScope.trim();
  const routeContractId = input.routeContractId.trim();
  const contractId = input.contractId.trim();
  const contractVersionId = input.contractVersionId.trim();
  const expectedContractUpdatedAt =
    input.expectedContractUpdatedAt.trim();
  const expectedApprovalInstanceId =
    input.expectedApprovalInstanceId.trim();
  const expectedApprovalUpdatedAt =
    input.expectedApprovalUpdatedAt.trim();
  if (
    input.action !== "withdraw" ||
    !ownerScope ||
    !routeContractId ||
    !contractId ||
    !contractVersionId ||
    !expectedContractUpdatedAt ||
    !expectedApprovalInstanceId ||
    !expectedApprovalUpdatedAt ||
    !Number.isInteger(input.routeGeneration) ||
    input.routeGeneration < 0 ||
    !Number.isInteger(input.detailEpoch) ||
    input.detailEpoch < 0 ||
    !Number.isInteger(input.dialogGeneration) ||
    input.dialogGeneration < 0 ||
    !Number.isInteger(input.operationId) ||
    input.operationId < 1 ||
    !Number.isInteger(input.expectedNodeIndex) ||
    input.expectedNodeIndex < 0
  ) {
    throw new Error(
      "合同审批撤回上下文无效，请重新读取当前合同后再操作"
    );
  }

  return Object.freeze({
    action: "withdraw",
    ownerScope,
    routeGeneration: input.routeGeneration,
    detailEpoch: input.detailEpoch,
    dialogGeneration: input.dialogGeneration,
    operationId: input.operationId,
    routeContractId,
    contractId,
    contractVersionId,
    expectedContractUpdatedAt,
    expectedApprovalInstanceId,
    expectedNodeIndex: input.expectedNodeIndex,
    expectedApprovalUpdatedAt
  });
}

function sameContractApprovalWithdrawalContext(
  expected: ContractApprovalWithdrawalActionContext,
  actual: ContractApprovalWithdrawalActionContext
) {
  return (
    expected.action === actual.action &&
    expected.ownerScope === actual.ownerScope &&
    expected.routeGeneration === actual.routeGeneration &&
    expected.detailEpoch === actual.detailEpoch &&
    expected.dialogGeneration === actual.dialogGeneration &&
    expected.operationId === actual.operationId &&
    expected.routeContractId === actual.routeContractId &&
    expected.contractId === actual.contractId &&
    expected.contractVersionId === actual.contractVersionId &&
    expected.expectedContractUpdatedAt ===
      actual.expectedContractUpdatedAt &&
    expected.expectedApprovalInstanceId ===
      actual.expectedApprovalInstanceId &&
    expected.expectedNodeIndex === actual.expectedNodeIndex &&
    expected.expectedApprovalUpdatedAt ===
      actual.expectedApprovalUpdatedAt
  );
}

function assertContractApprovalWithdrawalPreflight(
  context: ContractApprovalWithdrawalActionContext,
  preflight: ContractApprovalWithdrawalPreflightReadModel
) {
  const enabledWithdrawalActions = preflight.availableActions.filter(
    (action) => action.key === "withdraw_approval" && action.enabled
  );
  const coordinates = preflight.withdrawApprovalContext;
  if (
    preflight.id !== context.contractId ||
    preflight.contractVersionId !== context.contractVersionId ||
    preflight.lifecycleUpdatedAt !== context.expectedContractUpdatedAt ||
    enabledWithdrawalActions.length !== 1 ||
    coordinates?.expectedContractUpdatedAt !==
      context.expectedContractUpdatedAt ||
    coordinates.expectedApprovalInstanceId !==
      context.expectedApprovalInstanceId ||
    coordinates.expectedNodeIndex !== context.expectedNodeIndex ||
    coordinates.expectedApprovalUpdatedAt !==
      context.expectedApprovalUpdatedAt
  ) {
    throw new Error(
      "合同审批撤回资格或审批坐标已变化，请重新读取当前合同"
    );
  }
}

function contractApprovalWithdrawalPayload(
  context: ContractApprovalWithdrawalActionContext
): ContractApprovalWithdrawalCoordinates {
  if (context.action !== "withdraw") {
    throw new Error(
      "合同审批撤回上下文无效，请重新读取当前合同后再操作"
    );
  }
  return {
    expectedContractUpdatedAt: context.expectedContractUpdatedAt,
    expectedApprovalInstanceId: context.expectedApprovalInstanceId,
    expectedNodeIndex: context.expectedNodeIndex,
    expectedApprovalUpdatedAt: context.expectedApprovalUpdatedAt
  };
}

export function transferContractApproval(
  contractVersionId: string,
  body: AssignSettlementApprovalPayload
) {
  return postJson<unknown>(`/contracts/${contractVersionId}/approval-transfer`, body);
}

export function delegateContractApproval(
  contractVersionId: string,
  body: AssignSettlementApprovalPayload
) {
  return postJson<unknown>(`/contracts/${contractVersionId}/approval-delegation`, body);
}

export interface CompleteContractSealPayload {
  firstPartySignedOrStamped: boolean;
  companySealCompleted: boolean;
  crossPageSealCompleted: boolean;
  signingDateCompleted: boolean;
}

export interface UploadMutuallySignedContractPayload extends CompleteContractSealPayload {
  fileId: string;
  sourceRevision: number;
  onlyPermittedSignatureChanges: boolean;
  documentOrderConfirmed: boolean;
}

export interface ReturnMutuallySignedContractPayload {
  formalFileId: string;
  reason: string;
}

export interface ConfirmMutuallySignedContractPayload extends CompleteContractSealPayload {
  formalFileId: string;
  onlyPermittedSignatureChanges: boolean;
  documentOrderConfirmed: boolean;
}

function governedContractPath(contractVersionId: string, suffix: string) {
  return `/contracts/${encodeURIComponent(contractVersionId)}/${suffix}`;
}

export function uploadMutuallySignedContract(
  contractVersionId: string,
  body: UploadMutuallySignedContractPayload
) {
  return postJson<unknown>(governedContractPath(contractVersionId, "formal-files/final"), body);
}

export function returnMutuallySignedContractForCorrection(
  contractVersionId: string,
  body: ReturnMutuallySignedContractPayload
) {
  return postJson<unknown>(
    governedContractPath(contractVersionId, "formal-files/final/return"),
    body
  );
}

export function confirmMutuallySignedContract(
  contractVersionId: string,
  body: ConfirmMutuallySignedContractPayload
) {
  return postJson<unknown>(
    governedContractPath(contractVersionId, "formal-files/final/confirmation"),
    body
  );
}


export function generateContractPdfArchive(
  contractVersionId: string,
  body: GeneratePaymentPdfArchivePayload = {}
) {
  return postJson<unknown>(`/contracts/${contractVersionId}/pdf-generation`, body);
}


export function fetchWorkCompletions(versionId: string) {
  return readJson<{ canRegister: boolean; entries: WorkCompletionEntry[] }>(
    `/contracts/${encodeURIComponent(versionId)}/work-completions`
  );
}

export function saveWorkCompletionDraft(versionId: string, body: { work: string; amountYuan: string; requestKey: string }) {
  return postJson<{ id: string; exceedsContractAmount: boolean }>(
    `/contracts/${encodeURIComponent(versionId)}/work-completion-drafts`, body
  );
}

export function reviseWorkCompletionDraft(versionId: string, entryId: string, body: { work: string; amountYuan: string }) {
  return patchJson<{ id: string; status: string; work: string; amountYuan: string; exceedsContractAmount: boolean }>(
    `/contracts/${encodeURIComponent(versionId)}/work-completions/${encodeURIComponent(entryId)}`, body
  );
}

export function submitWorkCompletion(versionId: string, entryId: string) {
  return postJson<{ status: string }>(`/contracts/${encodeURIComponent(versionId)}/work-completions/${encodeURIComponent(entryId)}/submission`, {});
}

export function reviewWorkCompletion(versionId: string, entryId: string, body: {
  approvalInstanceId: string;
  dutyIndex: number;
  decision: "approve" | "reject" | "return_to_previous";
  comment?: string;
  selfReviewReason?: string;
  confirmationPassword?: string;
}) {
  return postJson<{ status: string }>(`/contracts/${encodeURIComponent(versionId)}/work-completions/${encodeURIComponent(entryId)}/approval`, body);
}

export function withdrawWorkCompletion(versionId: string, entryId: string, body: { reason?: string } = {}) {
  return postJson<{ id: string; approvalInstanceId: string; status: string }>(
    `/contracts/${encodeURIComponent(versionId)}/work-completions/${encodeURIComponent(entryId)}/withdrawal`,
    body
  );
}
