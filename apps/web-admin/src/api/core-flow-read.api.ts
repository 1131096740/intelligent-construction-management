import type {
  ContractBusinessOptionReadModel,
  ContractWorkbenchLedgerPage,
  ContractWorkbenchView,
  ContractSigningMaterialChangeStatus,
  ContractPaymentApplicationPreviewReadModel,
  DraftLedgerView,
  SettlementWorkbenchLedgerPage,
  SettlementWorkbenchView,
  LifecycleLedgerPage,
  LifecycleLedgerPageMeta,
  LifecycleLedgerViewCount,
  PaymentDetailReadModel,
  SettlementDetailReadModel
} from "@jiangkong/shared-domain";
import type { SettlementSignedDocumentRecordReadModel } from "./settlement-drafts.api";
import {
  ContractApprovalReviewResultUnknownError,
  ContractApprovalWithdrawalResultUnknownError
} from "../lib/contract-approval-result";
import { ContractSigningMaterialChangeResultUnknownError } from "../lib/contract-signing-material-change-result";
import { apiFetch } from "./api-fetch";
import type { ApiFetchInit } from "./http";
import { formatApiErrorMessage } from "./error-message";
import type { ContractDetailResponse as ContractDetailReadModel } from "./contract-detail.api";
import type { WorkCompletionEntry } from "./contract-workbench.api";
import { CoreFlowApiError } from "./core-flow-http.helpers";
import type {
  AssignSettlementApprovalPayload,
  ConfirmContractArchivePayload,
  ConfirmSettlementArchivePayload,
  ContractApprovalOwnerRiskSnapshot,
  ContractApprovalReviewActionContext,
  ContractApprovalReviewActionDecision,
  ContractApprovalReviewPreflightReadModel,
  ContractApprovalWithdrawalActionContext,
  ContractApprovalWithdrawalCoordinates,
  ContractApprovalWithdrawalPreflightReadModel,
  ContractLedgerListReadModel,
  ContractNumberRuleReadModel,
  CreatePaymentRequestPayload,
  CreatePaymentRequestReadModel,
  CreatePrivateFileDownloadTicketPayload,
  ExecuteContractApprovalReviewActionInput,
  ExecuteContractApprovalReviewActionResult,
  ExecuteContractApprovalWithdrawalActionInput,
  ExecuteContractApprovalWithdrawalActionResult,
  ExecutePaymentApprovalReviewActionInput,
  ExecutePaymentApprovalReviewActionResult,
  GeneratePaymentPdfArchivePayload,
  PaymentApprovalReviewActionContext,
  PaymentApprovalReviewActionDecision,
  PaymentExecutionRecordAttemptState,
  PaymentExecutionRecordSubmission,
  PaymentLedgerListReadModel,
  PrepareContractApprovalReviewActionInput,
  PrepareContractApprovalReviewActionResult,
  PrepareContractApprovalWithdrawalActionInput,
  PrepareContractApprovalWithdrawalActionResult,
  PreparePaymentApprovalReviewActionInput,
  PreparePaymentApprovalReviewActionResult,
  PrivateFileDownloadTicketReadModel,
  PrivateFileReadModel,
  RecordPaymentExecutionPayload,
  RecordPaymentExecutionWithUploadInput,
  RecordPaymentFinancePayload,
  RecordPaymentPdfArchivePayload,
  ReviewContractApprovalPayload,
  ReviewPaymentApprovalPayload,
  SettlementLedgerListReadModel,
  UploadContractArchiveFilePayload,
  UploadSettlementArchiveFilePayload
} from "./core-flow-read.types";

export { CoreFlowApiError } from "./core-flow-http.helpers";
export * from "./core-flow-read.types";
export type { WorkCompletionEntry } from "./contract-workbench.api";
export * from "./approval-delegation.api";
export * from "./contract-takeover.api";
export * from "./project-expense.api";
export * from "./project-operating.api";
export * from "./workbench-audit.api";

async function ensureOk(response: Response, fallback: string): Promise<void> {
  if (response.ok) {
    return;
  }

  let message = `${fallback}：${response.status}`;
  let code: string | null = null;
  try {
    const data = (await response.clone().json()) as {
      code?: unknown;
      message?: unknown;
    };
    if (typeof data.code === "string") {
      code = data.code;
    }
    if (typeof data.message === "string") {
      message = formatApiErrorMessage(data.message, response.status, fallback);
    } else if (Array.isArray(data.message)) {
      message = formatApiErrorMessage(data.message.join("；"), response.status, fallback);
    }
  } catch {
    // 响应体非 JSON，沿用兜底文案。
    message = formatApiErrorMessage(message, response.status, fallback);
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

async function postForm<TResponse>(path: string, body: FormData, options?: Pick<ApiFetchInit, "retryUnauthorized" | "responseIsCurrent">): Promise<TResponse> {
  const response = await apiFetch(path, { method: "POST", body, ...options });
  await ensureOk(response, "上传失败");
  return response.json() as Promise<TResponse>;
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

export function fetchContractChangeEligibility(contractVersionId: string) {
  return readJson<ContractChangeEligibilityReadModel>(
    `/contracts/${encodeURIComponent(contractVersionId)}/change-eligibility`
  );
}

export interface SignedContractChange {
  id: string;
  baseVersionId: string;
  sequenceNo: number;
  status: "pending_review" | "approved" | "rejected";
  summary: string;
  paymentAgreementText: string | null;
  amountDeltaYuan: string;
  precedingAmountYuan: string | null;
  effectiveAmountYuan: string | null;
  appendixFileId: string;
  requiresSelfReview: boolean;
  reviewReason: string | null;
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

export function fetchSettlementDetail(settlementId: string) {
  return readJson<SettlementDetailReadModel>(
    `/settlements/${encodeURIComponent(settlementId)}`
  );
}

export interface SettlementActionCapabilityReadModel {
  settlementId: string;
  availableActions: string[];
}

export function fetchSettlementActionCapability(settlementId: string) {
  return readJson<SettlementActionCapabilityReadModel>(
    `/settlements/${encodeURIComponent(settlementId)}/capability`
  );
}

export function fetchPaymentDetail(paymentId: string) {
  return readJson<PaymentLifecycleDetailReadModel>(`/payments/${encodeURIComponent(paymentId)}`);
}

export interface PaymentCreateCapabilityReadModel {
  projectId: string;
  availableActions: string[];
  businessEntry?: { definition: import("@jiangkong/shared-domain").BusinessEntrySceneDefinition };
}

export function fetchPaymentCreateCapability(projectId: string) {
  return readJson<PaymentCreateCapabilityReadModel>(
    `/payments/create-capability?projectId=${encodeURIComponent(projectId)}`
  );
}

export interface PaymentActionCapabilityReadModel {
  paymentId: string;
  availableActions: string[];
  delegationApprovalContext?: PaymentDelegationApprovalContext;
}

export function fetchPaymentActionCapability(paymentId: string) {
  return readJson<PaymentActionCapabilityReadModel>(
    `/payments/${encodeURIComponent(paymentId)}/capability`
  );
}

export interface PaymentReviewApprovalContext {
  expectedPaymentUpdatedAt: string;
  expectedApprovalInstanceId: string;
  expectedNodeIndex: number;
  expectedApprovalUpdatedAt: string;
  canReturnForRevision?: true;
  executionMode?: "parallel";
}

export interface PaymentExecutionContext {
  expectedPaymentUpdatedAt: string;
}

export interface PaymentDelegationApprovalContext {
  expectedApprovalInstanceId: string;
  expectedApprovalUpdatedAt: string;
  duties: Array<{ index: number; name: string }>;
}

export type PaymentLifecycleDetailReadModel = PaymentDetailReadModel & {
  lifecycleKind: "approval_draft" | "formal_record";
  ledgerView: DraftLedgerView;
  lifecycleUpdatedAt: string | null;
  reviewApprovalContext: PaymentReviewApprovalContext | null;
  executionContext: PaymentExecutionContext | null;
  withdrawApprovalContext?: { expectedApprovalInstanceId: string };
  remainderWithdrawalContext?: { expectedUpdatedAt: string; remainingAmountCents: string };
  delegationApprovalContext?: PaymentDelegationApprovalContext;
  revisionSubmissionContext?: {
    expectedUpdatedAt: string;
    requestedAmountCents: string;
    paymentMatter: string | null;
    amountCalculationExplanation: string | null;
  };
  blockedReasons: string[];
};

export function fetchContractPaymentApplication(
  contractVersionId: string,
  sourceType?: "contract_due" | "contract_advance"
) {
  const encodedContractVersionId = encodeURIComponent(contractVersionId);
  const query =
    sourceType === "contract_advance"
      ? `contractVersionId=${encodedContractVersionId}&sourceType=contract_advance`
      : `contractVersionId=${encodedContractVersionId}`;
  return readJson<ContractPaymentApplicationPreviewReadModel>(
    `/payments/contract-application?${query}`
  );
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
};

export function fetchContractLifecycleLedger(
  view: DraftLedgerView,
  page: number,
  pageSize: number,
  formalFilters?: Pick<LedgerExportQueryParams, "projectId" | "dateFrom" | "dateTo" | "status" | "keyword" | "sort">
) {
  const query = new URLSearchParams({
    view,
    page: String(page),
    pageSize: String(pageSize)
  });
  if (formalFilters) {
    query.set("scope", "formal_ledger");
    for (const [key, value] of Object.entries(formalFilters)) {
      if (value) query.set(key, value);
    }
  }
  return readJson<LifecycleLedgerPage<ContractLifecycleLedgerRow>>(
    `/contracts/lifecycle-ledger?${query.toString()}`,
    { "x-contract-numeric-protocol": "2" }
  );
}

/**
 * @deprecated 合同生命周期台账已迁移至 `/contracts/lifecycle-ledger`（4 视图），
 * 本函数仅保留向后兼容，新代码一律使用 `fetchContractLifecycleLedger`。
 */
export function fetchContractWorkbenchLedger(
  view: ContractWorkbenchView,
  page: number,
  pageSize: number
) {
  const query = new URLSearchParams({
    view,
    page: String(page),
    pageSize: String(pageSize)
  });
  return readJson<ContractWorkbenchLedgerPage<ContractLifecycleLedgerRow>>(
    `/contracts/workbench?${query.toString()}`,
    { "x-contract-numeric-protocol": "2" }
  );
}

export interface LedgerExportQueryParams {
  projectId?: string;
  dateFrom?: string;
  dateTo?: string;
  status?: string;
  keyword?: string;
  columns?: readonly string[];
  sort?: string;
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

export function fetchSettlementContractOptions(projectId: string) {
  return readJson<ContractBusinessOptionReadModel[]>(
    `/contracts/settlement-create-options?projectId=${encodeURIComponent(projectId)}`
  );
}

export function fetchPaymentContractOptions(projectId: string) {
  return readJson<ContractBusinessOptionReadModel[]>(
    `/contracts/payment-create-options?projectId=${encodeURIComponent(projectId)}`
  );
}

export function fetchSettlementLedger() {
  return readJson<SettlementLedgerListReadModel>("/settlements");
}

export type SettlementLifecycleLedgerRow = SettlementLedgerListReadModel["rows"][number] & {
  projectId: string;
  settlementId?: string;
  lifecycleKind?: "pristine_draft" | "approval_draft" | "formal_record";
  revision?: number;
  lifecycleUpdatedAt?: string;
  abandonedAt?: string | null;
  abandonReason?: string | null;
  copyAvailable?: boolean;
};

export type SettlementWorkbenchLedgerRow = SettlementLifecycleLedgerRow & {
  status?: string;
};

export function fetchSettlementLifecycleLedger(
  view: DraftLedgerView,
  page: number,
  pageSize: number
) {
  const query = new URLSearchParams({
    view,
    page: String(page),
    pageSize: String(pageSize)
  });
  return readJson<LifecycleLedgerPage<SettlementLifecycleLedgerRow>>(
    `/settlements/lifecycle-ledger?${query.toString()}`
  );
}

export function fetchSettlementWorkbenchLedger(
  view: SettlementWorkbenchView,
  page: number,
  pageSize: number
) {
  const query = new URLSearchParams({
    view,
    page: String(page),
    pageSize: String(pageSize)
  });
  return readJson<SettlementWorkbenchLedgerPage<SettlementWorkbenchLedgerRow>>(
    `/settlements/workbench?${query.toString()}`
  );
}

/**
 * @deprecated 旧 `Settlement` 台账导出，仅用于历史数据兼容。
 * 正式结算台账请使用 {@link downloadSignedSettlementLedgerExport}。
 */
export function downloadSettlementLedgerExport() {
  return downloadWorkbook(
    "/settlements/ledger-export",
    "结算台账.xlsx",
    "导出结算台账失败"
  );
}

export type SignedSettlementLedgerRow = {
  id: string;
  settlementId: string;
  settlementNo: string;
  confirmationNo: string | null;
  contractKind: string;
  contractKindLabel: string;
  relationship: string;
  relationshipLabel: string;
  contractName: string;
  projectId: string;
  project: string;
  signingParty: string;
  counterparty: string;
  amountYuan: string | null;
  amount: string;
  amountKnown: boolean;
  confirmedAt: string | null;
  confirmedDate: string | null;
  confirmedAtText: string;
  ownerName?: string;
  reviewerName: string;
  status: string;
  statusLabel: string;
  updatedAt: string;
};

export interface SignedSettlementLedgerPage {
  rows: SignedSettlementLedgerRow[];
  meta: { page: number; pageSize: number; total: number; totalPages: number };
  summary: {
    total: number;
    knownAmountRows: number;
    unknownAmountRows: number;
    totalAmountYuan: string | null;
    projectCount: number;
    latestConfirmedAt: string | null;
  };
  filters: {
    projectId: string | null;
    dateFrom: string | null;
    dateTo: string | null;
    status: string | null;
    keyword: string | null;
  };
  columns: Array<{ key: string; header: string; required: boolean }>;
}

/** 正式结算台账：只读已复核 `SignedContractSettlement`（跨项目入账）。 */
export function fetchSignedSettlementLedger(
  query: LedgerExportQueryParams & { page?: number; pageSize?: number } = {}
) {
  const params = new URLSearchParams();
  if (query.projectId) params.set("projectId", query.projectId);
  if (query.dateFrom) params.set("dateFrom", query.dateFrom);
  if (query.dateTo) params.set("dateTo", query.dateTo);
  if (query.status) params.set("status", query.status);
  if (query.keyword) params.set("keyword", query.keyword);
  if (query.sort) params.set("sort", query.sort);
  if (query.columns?.length) params.set("columns", query.columns.join(","));
  if (query.page !== undefined) params.set("page", String(query.page));
  if (query.pageSize !== undefined) params.set("pageSize", String(query.pageSize));
  const suffix = params.toString();
  return readJson<SignedSettlementLedgerPage>(
    suffix ? `/settlements/signed-ledger?${suffix}` : "/settlements/signed-ledger"
  );
}

export function downloadSignedSettlementLedgerExport(query?: LedgerExportQueryParams) {
  const params = new URLSearchParams();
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
        `/settlements/signed-ledger-export?${suffix}`,
        "已签结算台账.xlsx",
        "导出已签结算台账失败"
      )
    : downloadWorkbook(
        "/settlements/signed-ledger-export",
        "已签结算台账.xlsx",
        "导出已签结算台账失败"
      );
}

export function fetchPaymentLedger() {
  return readJson<PaymentLedgerListReadModel>("/payments");
}

export type PaymentLifecycleLedgerRow = PaymentLedgerListReadModel["rows"][number] & {
  lifecycleKind: "approval_draft" | "formal_record";
  ledgerView: DraftLedgerView;
  lifecycleUpdatedAt: string | null;
  projectId: string;
  contractId: string;
  signingParty: string;
  counterparty: string;
  requestedAmountCents: string;
  paidAmountCents: string;
  availableActions: string[];
  blockedReasons: string[];
};

export interface PaymentLifecycleLedgerPage {
  rows: PaymentLifecycleLedgerRow[];
  view: DraftLedgerView;
  hasPersistentDraft: false;
  pagination: LifecycleLedgerPageMeta;
  viewCounts: LifecycleLedgerViewCount;
  statistics: {
    formalRequestedAmountCents: string;
    formalPaidAmountCents: string;
    pendingApproval: number;
    pendingPayment: number;
    paid: number;
  };
  filters?: {
    projectId: string | null;
    dateFrom: string | null;
    dateTo: string | null;
    status: string | null;
    keyword: string | null;
    sort: string | null;
  };
  columns?: Array<{ key: string; header: string; required: boolean }>;
}

export interface PaymentLedgerQueryParams {
  projectId?: string;
  dateFrom?: string;
  dateTo?: string;
  status?: string;
  keyword?: string;
  sort?: string;
  columns?: string;
}

export function fetchPaymentLifecycleLedger(
  view: DraftLedgerView,
  page: number,
  pageSize: number,
  extra: PaymentLedgerQueryParams = {}
) {
  const query = new URLSearchParams({
    view,
    page: String(page),
    pageSize: String(pageSize)
  });
  for (const [key, value] of Object.entries(extra)) {
    if (value === undefined || value.trim() === "") continue;
    query.set(key, value);
  }
  return readJson<PaymentLifecycleLedgerPage>(`/payments?${query.toString()}`);
}

export function downloadPaymentLedgerExport(
  view: DraftLedgerView,
  extra: PaymentLedgerQueryParams = {}
) {
  const query = new URLSearchParams({ view });
  for (const [key, value] of Object.entries(extra)) {
    if (value === undefined || value.trim() === "") continue;
    query.set(key, value);
  }
  return downloadWorkbook(
    `/payments/ledger-export?${query.toString()}`,
    "付款台账.xlsx",
    "导出付款台账失败"
  );
}

export function uploadPrivateFile(
  file: Blob,
  fileName: string,
  idempotencyKey?: string,
  responseIsCurrent?: () => boolean
) {
  const form = new FormData();
  form.append("file", file, fileName);
  if (idempotencyKey !== undefined) {
    form.append("idempotencyKey", idempotencyKey);
  }
  const options = responseIsCurrent ? { retryUnauthorized: false, responseIsCurrent } : undefined;
  return postForm<PrivateFileReadModel>("/files", form, options);
}

function uploadSettlementPrivateFile(
  path: string,
  file: Blob,
  fileName: string,
  idempotencyKey?: string
) {
  const form = new FormData();
  form.append("file", file, fileName);
  if (idempotencyKey !== undefined) {
    form.append("idempotencyKey", idempotencyKey);
  }
  return postForm<PrivateFileReadModel>(path, form);
}

export function uploadSettlementArchivePrivateFile(
  settlementId: string,
  file: Blob,
  fileName: string,
  idempotencyKey?: string
) {
  return uploadSettlementPrivateFile(
    `/settlements/${encodeURIComponent(settlementId)}/archive-file-uploads`,
    file,
    fileName,
    idempotencyKey
  );
}

export function uploadSettlementRecoveryPrivateFile(
  settlementId: string,
  file: Blob,
  fileName: string,
  idempotencyKey?: string
) {
  return uploadSettlementPrivateFile(
    `/settlements/${encodeURIComponent(settlementId)}/recovery-file-uploads`,
    file,
    fileName,
    idempotencyKey
  );
}

export function uploadPaymentPdfArchivePrivateFile(
  paymentId: string,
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
    `/payments/${encodeURIComponent(paymentId)}/pdf-archive-file-uploads`,
    form
  );
}

export function uploadPaymentExecutionPrivateFile(
  paymentId: string,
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
    `/payments/${encodeURIComponent(paymentId)}/execution-voucher-file-uploads`,
    form
  );
}

export function createPaymentExecutionRecordAttemptState(): PaymentExecutionRecordAttemptState {
  return {
    submission: null,
    confirmationPasswordRejected: false,
    preflightVerified: false,
    preflightPromise: null,
    uploadedFileId: null,
    uploadPromise: null,
    requestPromise: null
  };
}

export function recordPaymentExecutionWithUpload<TContext>(
  paymentId: string,
  input: RecordPaymentExecutionWithUploadInput<TContext>,
  state: PaymentExecutionRecordAttemptState
) {
  if (state.requestPromise) return state.requestPromise;
  let submission: PaymentExecutionRecordSubmission;
  try {
    const existingSubmission = state.submission;
    submission =
      existingSubmission && state.confirmationPasswordRejected
        ? Object.freeze({
            ...existingSubmission,
            confirmationPassword:
              requiredPaymentExecutionText(
                input.confirmationPassword,
                "当前密码",
                false
              )
          })
        : existingSubmission ??
          normalizePaymentExecutionRecord(paymentId, input);
    if (submission.paymentId !== paymentId.trim()) {
      throw new Error(
        "实际付款重试单据已变化，请重新打开确认窗口"
      );
    }
    state.submission = submission;
    state.confirmationPasswordRejected = false;
  } catch (error) {
    return Promise.reject(error);
  }

  const request = executePaymentExecutionRecord(
    submission,
    state
  );
  state.requestPromise = request;
  void request.catch(() => {
    if (state.requestPromise === request) {
      state.requestPromise = null;
    }
  });
  return request;
}

function normalizePaymentExecutionRecord<TContext>(
  paymentId: string,
  input: RecordPaymentExecutionWithUploadInput<TContext>
): PaymentExecutionRecordSubmission {
  if (!input.isCurrent(input.context)) {
    throw new Error(
      "实际付款上下文已失效，请重新读取当前单据"
    );
  }
  if (!(input.file instanceof Blob)) {
    throw new Error("付款凭证文件不能为空");
  }
  const normalizedIdempotencyKey =
    requiredPaymentExecutionText(
      input.idempotencyKey,
      "实际付款幂等键"
    ).toLowerCase();
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(
      normalizedIdempotencyKey
    )
  ) {
    throw new Error("实际付款幂等键必须为 UUIDv4");
  }
  const amountCents = requiredPaymentExecutionText(
    input.amountCents,
    "实付金额"
  );
  if (!/^[1-9]\d*$/u.test(amountCents)) {
    throw new Error("实付金额必须为正整数分");
  }
  const paidAt = requiredPaymentExecutionText(
    input.paidAt,
    "付款时间"
  );
  if (Number.isNaN(new Date(paidAt).getTime())) {
    throw new Error("付款时间格式不正确");
  }
  return Object.freeze({
    ...(input.bankReceiptReference?{bankReceiptReference:input.bankReceiptReference}:{}),
    paymentId: requiredPaymentExecutionText(
      paymentId,
      "付款编号"
    ),
    amountCents,
    paidAt,
    confirmationPassword: requiredPaymentExecutionText(
      input.confirmationPassword,
      "当前密码",
      false
    ),
    expectedPaymentUpdatedAt:
      requiredPaymentExecutionText(
        input.expectedPaymentUpdatedAt,
        "付款版本"
      ),
    idempotencyKey: normalizedIdempotencyKey,
    file: input.file,
    fileName: requiredPaymentExecutionText(
      input.fileName,
      "付款凭证文件名"
    ),
    isCurrent: () => input.isCurrent(input.context)
  });
}

async function executePaymentExecutionRecord(
  submission: PaymentExecutionRecordSubmission,
  state: PaymentExecutionRecordAttemptState
) {
  assertPaymentExecutionCurrent(submission);
  await verifyPaymentExecutionPreflight(submission, state);
  assertPaymentExecutionCurrent(submission);

  let fileId = state.uploadedFileId;
  if (fileId === null) {
    const upload =
      state.uploadPromise ??
      uploadPaymentExecutionPrivateFile(
        submission.paymentId,
        submission.file,
        submission.fileName,
        submission.idempotencyKey
      );
    state.uploadPromise = upload;
    try {
      const uploaded = await upload;
      assertPaymentExecutionCurrent(submission);
      if (uploaded.id !== submission.idempotencyKey) {
        throw new Error(
          "付款凭证上传幂等响应不一致，请刷新后重试"
        );
      }
      fileId = uploaded.id;
      state.uploadedFileId = uploaded.id;
    } catch (error) {
      if (state.uploadPromise === upload) {
        state.uploadPromise = null;
      }
      throw error;
    }
  }
  assertPaymentExecutionCurrent(submission);

  let response: unknown;
  try {
    response = await recordPaymentExecution(
      submission.paymentId,
      {
        ...(submission.bankReceiptReference?{bankReceiptReference:submission.bankReceiptReference}:{}),
        amountCents: submission.amountCents,
        paidAt: submission.paidAt,
        voucherFileId: fileId,
        confirmationPassword:
          submission.confirmationPassword,
        expectedPaymentUpdatedAt:
          submission.expectedPaymentUpdatedAt,
        idempotencyKey: submission.idempotencyKey
      }
    );
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.includes("当前密码不正确")
    ) {
      state.confirmationPasswordRejected = true;
    }
    throw error;
  }
  assertPaymentExecutionCurrent(submission);
  return response;
}

async function verifyPaymentExecutionPreflight(
  submission: PaymentExecutionRecordSubmission,
  state: PaymentExecutionRecordAttemptState
) {
  if (state.preflightVerified) return;
  const preflight =
    state.preflightPromise ??
    fetchPaymentDetail(submission.paymentId);
  state.preflightPromise = preflight;
  let detail: PaymentLifecycleDetailReadModel;
  try {
    detail = await preflight;
  } catch (error) {
    if (state.preflightPromise === preflight) {
      state.preflightPromise = null;
    }
    throw error;
  }
  assertPaymentExecutionCurrent(submission);
  const enabledActions = detail.availableActions.filter(
    (action) =>
      action.key === "record_execution" && action.enabled
  );
  if (
    detail.id !== submission.paymentId ||
    enabledActions.length !== 1 ||
    detail.lifecycleUpdatedAt !==
      submission.expectedPaymentUpdatedAt ||
    detail.executionContext
      ?.expectedPaymentUpdatedAt !==
      submission.expectedPaymentUpdatedAt
  ) {
    state.preflightPromise = null;
    throw new Error(
      "付款执行资格或版本已变化，请刷新详情后重试"
    );
  }
  state.preflightVerified = true;
}

function assertPaymentExecutionCurrent(
  submission: PaymentExecutionRecordSubmission
) {
  if (!submission.isCurrent()) {
    throw new Error(
      "实际付款上下文已失效，请重新读取当前单据"
    );
  }
}

function requiredPaymentExecutionText(
  value: string,
  label: string,
  trim = true
) {
  const normalized = trim ? value.trim() : value;
  if (!normalized.trim()) throw new Error(`请填写${label}`);
  return normalized;
}

export function getPrivateFileDownloadTicketCapability(fileId: string) {
  return readJson<{
    availableActions: Array<"create_private_file_download_ticket">;
    action: {
      key: "create_private_file_download_ticket";
      enabled: boolean;
    };
  }>(
    `/files/${encodeURIComponent(fileId)}/download-ticket-capability`
  );
}

export function createPrivateFileDownloadTicket(
  fileId: string,
  body: CreatePrivateFileDownloadTicketPayload
) {
  return postJson<PrivateFileDownloadTicketReadModel>(`/files/${fileId}/download-ticket`, body);
}

/**
 * 为私有文件创建短时下载票据并受控下载（blob）。
 * 内部完成能力检查、票据创建与下载，页面无需直接导航原始下载端点。
 */
export async function downloadPrivateFileByTicket(
  fileId: string,
  body: CreatePrivateFileDownloadTicketPayload,
  delivery?: "pdf-blob" | "preview-blob"
) {
  const capability = await getPrivateFileDownloadTicketCapability(fileId);
  const operationAllowed = capability.availableActions.includes(
    "create_private_file_download_ticket"
  );
  if (!operationAllowed) throw new Error("当前用户不能访问该文件");
  const ticket = await createPrivateFileDownloadTicket(fileId, body);
  if ((delivery === "pdf-blob" || delivery === "preview-blob") &&
    (!/^\/files\/[^/?#]+\/download\?/.test(ticket.downloadUrl) || ticket.downloadUrl.includes("\\"))) {
    throw new Error(
      delivery === "pdf-blob"
        ? "版式样张访问地址不正确，请重新申请"
        : "附件访问地址无效，请刷新后重试"
    );
  }
  const response = await apiFetch(ticket.downloadUrl);
  await ensureOk(response, delivery === "preview-blob" ? "查看文件失败" : "下载文件失败");
  if (delivery === "pdf-blob" && !/^application\/pdf(?:;|$)/i.test(response.headers.get("content-type") ?? "")) {
    throw new Error("版式样张格式不正确，请联系合同部核对");
  }
  const blob = await response.blob();
  if (delivery === "pdf-blob") return { blob, fileName: ticket.fileName };
  if (delivery === "preview-blob") {
    return {
      blob,
      fileName: ticket.fileName,
      mimeType: response.headers.get("content-type") || ticket.mimeType || "application/octet-stream"
    };
  }
  saveBlob(blob, ticket.fileName);
}

export interface ArchiveDownloadPackageCapability {
  availableActions: Array<"download_archive_package">;
  action: {
    key: "download_archive_package";
    enabled: boolean;
  };
  fileCount: number;
  totalBytes: number;
}

export function getArchiveDownloadPackageCapability(fileIds: string[]) {
  const query = fileIds.map((fileId) => encodeURIComponent(fileId)).join(",");
  return readJson<ArchiveDownloadPackageCapability>(
    `/files/download-package-capability?fileIds=${query}`
  );
}

/** 后端逐份鉴权后流式返回 ZIP，前端只负责保存。 */
export async function createArchiveDownloadPackage(fileIds: string[]) {
  const response = await apiFetch("/files/download-package", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fileIds })
  });
  await ensureOk(response, "打包下载失败");
  const disposition = response.headers.get("Content-Disposition") ?? "";
  const encodedName = /filename\*=UTF-8''([^;]+)/iu.exec(disposition)?.[1];
  return {
    blob: await response.blob(),
    fileName: encodedName ? decodeURIComponent(encodedName) : "资料库打包.zip"
  };
}

export function createPaymentRequest(body: CreatePaymentRequestPayload) {
  return postJson<CreatePaymentRequestReadModel>("/payments", body);
}

export function reviseAndSubmitPaymentRequest(paymentId: string, body: {
  expectedUpdatedAt: string;
  requestedAmountCents: string;
  paymentMatter?: string;
  amountCalculationExplanation?: string;
}) {
  return postJson<CreatePaymentRequestReadModel>(`/payments/${encodeURIComponent(paymentId)}/revision-submission`, body);
}

export function withdrawPaymentRemainder(paymentId: string, body: {
  expectedUpdatedAt: string;
  requestedAmountCents: string;
  code?: string;
  reason: string;
}) {
  return postJson<{ revised: CreatePaymentRequestReadModel | null }>(
    `/payments/${encodeURIComponent(paymentId)}/remainder-withdrawal`, body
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

export function fetchActiveContractNumberRules() {
  return readJson<ContractNumberRuleReadModel[]>("/contract-number-rules");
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
    (decision === "reject" && !context.comment) ||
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
    (input.decision !== "approve" && input.decision !== "reject") ||
    typeof input.requiresSelfReviewConfirmation !== "boolean" ||
    typeof input.ownerContractRiskConfirmed !== "boolean" ||
    (input.decision === "reject" && !comment) ||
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
    !["clear", "missing_owner_contract", "exceeds_owner_contract"].includes(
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

export function uploadSettlementArchiveFile(
  settlementId: string,
  body: UploadSettlementArchiveFilePayload
) {
  return postJson<unknown>(`/settlements/${settlementId}/archive-files`, body);
}

export function confirmSettlementArchive(
  settlementId: string,
  body: ConfirmSettlementArchivePayload
) {
  return postJson<unknown>(`/settlements/${settlementId}/archive-confirmation`, body);
}

export interface RegenerateSettlementSignedDocumentPayload {
  confirmPureRenderingIssue: true;
  reason: string;
  confirmationPassword: string;
}

export function retrySettlementSignedDocumentGeneration(settlementId: string) {
  return postJson<SettlementSignedDocumentRecordReadModel | null>(
    `/settlements/${encodeURIComponent(settlementId)}/signed-document-generation-retry`
  );
}

export function regenerateSettlementSignedDocument(
  settlementId: string,
  body: RegenerateSettlementSignedDocumentPayload
) {
  return postJson<SettlementSignedDocumentRecordReadModel>(
    `/settlements/${encodeURIComponent(settlementId)}/signed-document-regeneration`,
    body
  );
}

export async function preparePaymentApprovalReviewAction(
  input: PreparePaymentApprovalReviewActionInput
): Promise<PreparePaymentApprovalReviewActionResult> {
  const context = normalizePaymentApprovalReviewAction(input);
  if (!input.isCurrent(context)) {
    return { status: "stale", context };
  }

  const preflight = await fetchPaymentDetail(context.paymentId);
  if (!input.isCurrent(context)) {
    return { status: "stale", context };
  }
  assertPaymentApprovalReviewPreflight(context, preflight);
  if (!input.isCurrent(context)) {
    return { status: "stale", context };
  }

  return { status: "ready", context, preflight };
}

export async function executePaymentApprovalReviewAction(
  input: ExecutePaymentApprovalReviewActionInput
): Promise<ExecutePaymentApprovalReviewActionResult> {
  const context = input.capture(input.decision);
  if (!context) return { status: "not_started" };

  try {
    const prepared = await input.preflight(context);
    if (!input.current(context, prepared)) {
      return { status: "stale", context };
    }
    const response = await postJson<unknown>(
      `/payments/${encodeURIComponent(context.paymentId)}/approval`,
      paymentApprovalReviewActionPayload(context, input.decision)
    );
    await input.complete(context, response);
    return { status: "completed", context, response };
  } catch (error) {
    await input.fail(context, error);
    return { status: "failed", context };
  } finally {
    input.finish(context);
  }
}

function paymentApprovalReviewActionPayload(
  context: PaymentApprovalReviewActionContext,
  decision: PaymentApprovalReviewActionDecision
): ReviewPaymentApprovalPayload {
  if (
    context.decision !== decision ||
    (decision !== "approve" && !context.comment) ||
    (context.requiresSelfReviewConfirmation &&
      (!context.selfReviewReason || !context.confirmationPassword?.trim()))
  ) {
    throw new Error("付款审批上下文无效，请重新读取当前付款后再操作");
  }

  return {
    decision,
    ...(decision === "approve" && context.approvedAmountCents
      ? { approvedAmountCents: context.approvedAmountCents }
      : {}),
    ...(context.comment ? { comment: context.comment } : {}),
    ...(context.requiresSelfReviewConfirmation
      ? {
          selfReviewReason: context.selfReviewReason,
          confirmationPassword: context.confirmationPassword
        }
      : {}),
    expectedPaymentUpdatedAt: context.expectedPaymentUpdatedAt,
    expectedApprovalInstanceId: context.expectedApprovalInstanceId,
    expectedNodeIndex: context.expectedNodeIndex,
    expectedApprovalUpdatedAt: context.expectedApprovalUpdatedAt
  };
}

function normalizePaymentApprovalReviewAction(
  input: PreparePaymentApprovalReviewActionInput
): PaymentApprovalReviewActionContext {
  const ownerScope = input.ownerScope.trim();
  const paymentId = input.paymentId.trim();
  const expectedPaymentUpdatedAt = input.expectedPaymentUpdatedAt.trim();
  const expectedApprovalInstanceId =
    input.expectedApprovalInstanceId.trim();
  const expectedApprovalUpdatedAt =
    input.expectedApprovalUpdatedAt.trim();
  const approvedAmountCents =
    input.decision === "approve"
      ? input.approvedAmountCents?.trim() || undefined
      : undefined;
  const comment = input.comment?.trim() || undefined;
  const selfReviewReason = input.requiresSelfReviewConfirmation
    ? input.selfReviewReason?.trim() || undefined
    : undefined;
  const confirmationPassword = input.requiresSelfReviewConfirmation
    ? input.confirmationPassword
    : undefined;
  if (
    !ownerScope ||
    !paymentId ||
    !expectedPaymentUpdatedAt ||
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
    input.expectedNodeIndex < 0 ||
    !["approve", "reject", "return_to_applicant"].includes(input.decision) ||
    (approvedAmountCents !== undefined &&
      !/^(?:0|[1-9]\d*)$/.test(approvedAmountCents)) ||
    (input.decision !== "approve" && !comment) ||
    (input.requiresSelfReviewConfirmation &&
      (!selfReviewReason || !confirmationPassword?.trim()))
  ) {
    throw new Error("付款审批上下文无效，请重新读取当前付款后再操作");
  }

  return Object.freeze({
    ownerScope,
    routeGeneration: input.routeGeneration,
    detailEpoch: input.detailEpoch,
    dialogGeneration: input.dialogGeneration,
    operationId: input.operationId,
    paymentId,
    expectedPaymentUpdatedAt,
    expectedApprovalInstanceId,
    expectedNodeIndex: input.expectedNodeIndex,
    expectedApprovalUpdatedAt,
    decision: input.decision,
    requiresSelfReviewConfirmation:
      input.requiresSelfReviewConfirmation,
    ...(approvedAmountCents ? { approvedAmountCents } : {}),
    ...(comment ? { comment } : {}),
    ...(selfReviewReason ? { selfReviewReason } : {}),
    ...(confirmationPassword ? { confirmationPassword } : {})
  });
}

function assertPaymentApprovalReviewPreflight(
  context: PaymentApprovalReviewActionContext,
  preflight: PaymentLifecycleDetailReadModel
) {
  const enabledReviewActions = preflight.availableActions.filter(
    (action) => action.key === "review_approval" && action.enabled
  );
  const reviewAction = enabledReviewActions[0];
  const coordinates = preflight.reviewApprovalContext;
  if (
    preflight.id !== context.paymentId ||
    preflight.lifecycleUpdatedAt !== context.expectedPaymentUpdatedAt ||
    enabledReviewActions.length !== 1 ||
    reviewAction?.requiresSelfReviewConfirmation !==
      context.requiresSelfReviewConfirmation ||
    coordinates?.expectedPaymentUpdatedAt !==
      context.expectedPaymentUpdatedAt ||
    coordinates.expectedApprovalInstanceId !==
      context.expectedApprovalInstanceId ||
    coordinates.expectedNodeIndex !== context.expectedNodeIndex ||
    coordinates.expectedApprovalUpdatedAt !==
      context.expectedApprovalUpdatedAt ||
    (context.decision === "return_to_applicant" && coordinates.canReturnForRevision !== true) ||
    (coordinates.executionMode === "parallel" && context.approvedAmountCents !== undefined)
  ) {
    throw new Error(
      "付款审批资格或审批坐标已变化，请重新读取当前付款"
    );
  }
}

export function withdrawPaymentApproval(paymentId: string, expectedApprovalInstanceId?: string) {
  return postJson<unknown>(
    `/payments/${encodeURIComponent(paymentId)}/approval-withdrawal`,
    expectedApprovalInstanceId ? { expectedApprovalInstanceId } : undefined
  );
}

export function abandonPaymentRequest(
  paymentId: string,
  body: { expectedUpdatedAt: string; reason: string }
) {
  return postJson<unknown>(
    `/payments/${encodeURIComponent(paymentId)}/abandonment`,
    body
  );
}

export function transferPaymentApproval(paymentId: string, body: AssignSettlementApprovalPayload) {
  return postJson<unknown>(`/payments/${paymentId}/approval-transfer`, body);
}

export function delegatePaymentApproval(paymentId: string, body: AssignSettlementApprovalPayload & {
  expectedApprovalInstanceId?: string;
  expectedApprovalUpdatedAt?: string;
  expectedNodeIndex?: number;
  endsAt?: string;
}) {
  return postJson<unknown>(`/payments/${paymentId}/approval-delegation`, body);
}

export function saveBlob(blob: Blob, fileName: string): void {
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
  saveBlob(blob, fileName);
}

// 审批单文件查看与下载：已登录用户在权限范围内直接获取带下载人水印 PDF（不再要求重复输入密码）。
// businessType：合同 contract_version + contractVersionId、结算 settlement + settlementId、付款 payment_request + paymentId。
export async function downloadApprovalForm(
  businessType: string,
  businessId: string,
  body: Partial<CreatePrivateFileDownloadTicketPayload> & {
    expectedApprovalInstanceId?: string;
    disposition?: "inline" | "attachment";
  } = {},
  options?: { save?: boolean; signal?: AbortSignal }
): Promise<{ blob: Blob; fileName: string }> {
  const response = await apiFetch(`/approval-forms/${businessType}/${businessId}/download`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: options?.signal,
    cache: "no-store"
  });
  await ensureOk(response, body.disposition === "inline" ? "审批单预览读取失败" : "下载审批单失败");
  const blob = await response.blob();
  const disposition = response.headers.get("Content-Disposition") ?? "";
  const match = /filename\*=UTF-8''([^;]+)/.exec(disposition);
  const fileName = match ? decodeURIComponent(match[1]) : `审批单-${businessId}.pdf`;
  if (options?.save !== false) {
    saveBlob(blob, fileName);
  }
  return { blob, fileName };
}

export async function downloadSettlementDraftExcel(settlementId: string): Promise<void> {
  const response = await apiFetch(`/settlements/${settlementId}/draft-excel`);
  await ensureOk(response, "下载结算草稿表格失败");
  const blob = await response.blob();
  const disposition = response.headers.get("Content-Disposition") ?? "";
  const match = /filename\*=UTF-8''([^;]+)/.exec(disposition);
  const fileName = match ? decodeURIComponent(match[1]) : `${settlementId}-结算单-草稿.xlsx`;
  saveBlob(blob, fileName);
}

export async function downloadSettlementAttachmentTemplate(
  settlementId: string,
  templateKey: string
): Promise<void> {
  const response = await apiFetch(
    `/settlements/${settlementId}/attachment-templates/${templateKey}/download`
  );
  await ensureOk(response, "下载结算附件模板失败");
  const blob = await response.blob();
  const disposition = response.headers.get("Content-Disposition") ?? "";
  const match = /filename\*=UTF-8''([^;]+)/.exec(disposition);
  const fileName = match ? decodeURIComponent(match[1]) : `${templateKey}-结算附件模板.xlsx`;
  saveBlob(blob, fileName);
}

export async function downloadSettlementLatestApprovalPdf(
  settlementId: string,
  body: CreatePrivateFileDownloadTicketPayload
): Promise<void> {
  const response = await apiFetch(`/settlements/${settlementId}/approval-pdf/latest`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  await ensureOk(response, "下载结算审批PDF失败");
  const blob = await response.blob();
  const disposition = response.headers.get("Content-Disposition") ?? "";
  const match = /filename\*=UTF-8''([^;]+)/.exec(disposition);
  const fileName = match ? decodeURIComponent(match[1]) : `${settlementId}-结算单最新.pdf`;
  saveBlob(blob, fileName);
}

export function uploadCanvasSignature(file: Blob) {
  const form = new FormData();
  form.append("file", file, "手写签名.png");
  return postForm<{ signatureFileId: string; signatureVersionId: string }>("/me/signature/canvas", form);
}

export interface CanvasSignatureCapabilitiesReadModel {
  availableActions: Array<
    "upload_canvas_signature" | "create_canvas_signature_handoff"
  >;
}

export function getCanvasSignatureCapabilities() {
  return readJson<CanvasSignatureCapabilitiesReadModel>(
    "/me/signature/canvas-capabilities"
  );
}

export interface CanvasSignatureHandoffReadModel {
  expiresAt: string;
  completedAt: string | null;
  signatureVersionId: string | null;
  availableActions: Array<"complete_canvas_signature_handoff">;
}

export function createCanvasSignatureHandoff() {
  return postJson<{ token: string; expiresAt: string }>("/me/signature/canvas-handoffs");
}

export function getCanvasSignatureHandoff(token: string) {
  return readJson<CanvasSignatureHandoffReadModel>(`/me/signature/canvas-handoffs/${encodeURIComponent(token)}`);
}

export function completeCanvasSignatureHandoff(token: string, file: Blob) {
  const form = new FormData();
  form.append("file", file, "手写签名.png");
  return postForm<{ signatureFileId: string; signatureVersionId: string }>(
    `/me/signature/canvas-handoffs/${encodeURIComponent(token)}/complete`, form
  );
}

export function getSignatureTicket() {
  return readJson<(PrivateFileDownloadTicketReadModel & { signatureSource: "canvas" | "legacy" }) | null>("/me/signature/ticket");
}

export function recordPaymentExecution(paymentId: string, body: RecordPaymentExecutionPayload) {
  return postJson<unknown>(
    `/payments/${encodeURIComponent(paymentId)}/executions`,
    body
  );
}

export function recordPaymentFinance(paymentId: string, body: RecordPaymentFinancePayload) {
  return postJson<unknown>(`/payments/${paymentId}/finance-records`, body);
}

export function recordPaymentPdfArchive(paymentId: string, body: RecordPaymentPdfArchivePayload) {
  return postJson<unknown>(`/payments/${paymentId}/pdf-archive`, body);
}

export function generatePaymentPdfArchive(
  paymentId: string,
  body: GeneratePaymentPdfArchivePayload = {}
) {
  return postJson<unknown>(`/payments/${paymentId}/pdf-generation`, body);
}

export function generateContractPdfArchive(
  contractVersionId: string,
  body: GeneratePaymentPdfArchivePayload = {}
) {
  return postJson<unknown>(`/contracts/${contractVersionId}/pdf-generation`, body);
}

export function generateSettlementPdfArchive(
  settlementId: string,
  body: GeneratePaymentPdfArchivePayload = {}
) {
  return postJson<unknown>(`/settlements/${settlementId}/pdf-generation`, body);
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
  decision: "approve" | "reject";
  comment?: string;
  selfReviewReason?: string;
  confirmationPassword?: string;
}) {
  return postJson<{ status: string }>(`/contracts/${encodeURIComponent(versionId)}/work-completions/${encodeURIComponent(entryId)}/approval`, body);
}
