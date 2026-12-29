import type {
  ContractBusinessOptionReadModel,
  ContractPaymentApplicationPreviewReadModel,
  DraftLedgerView,
  LifecycleLedgerPageMeta,
  LifecycleLedgerViewCount,
  PaymentDetailReadModel
} from "@jiangkong/shared-domain";
import { apiFetch } from "./api-fetch";
import type { ApiFetchInit } from "./http";
import {
  extractApiErrorMessage,
  extractResponseRequestId,
  formatApiErrorMessage
} from "./error-message";
import { CoreFlowApiError } from "./core-flow-http.helpers";
import type {
  AssignSettlementApprovalPayload,
  CreatePaymentRequestPayload,
  CreatePaymentRequestReadModel,
  ExecutePaymentApprovalReviewActionInput,
  ExecutePaymentApprovalReviewActionResult,
  GeneratePaymentPdfArchivePayload,
  PaymentApprovalReviewActionContext,
  PaymentApprovalReviewActionDecision,
  PaymentLedgerListReadModel,
  PreparePaymentApprovalReviewActionInput,
  PreparePaymentApprovalReviewActionResult,
  PrivateFileReadModel,
  RecordPaymentPdfArchivePayload,
  ReviewPaymentApprovalPayload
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

async function patchJson<TResponse>(path: string, body?: unknown, options?: Pick<ApiFetchInit, "retryUnauthorized" | "responseIsCurrent">): Promise<TResponse> {
  const response = await apiFetch(path, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {}),
    ...options
  });
  await ensureOk(response, "提交失败");
  return response.json() as Promise<TResponse>;
}

async function postForm<TResponse>(path: string, body: FormData, options?: Pick<ApiFetchInit, "retryUnauthorized" | "responseIsCurrent">): Promise<TResponse> {
  const response = await apiFetch(path, { method: "POST", body, ...options });
  await ensureOk(response, "上传失败");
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

export function fetchPaymentDetail(paymentId: string) {
  return readJson<PaymentLifecycleDetailReadModel>(`/payments/${encodeURIComponent(paymentId)}`);
}

export interface PaymentOutboundLoanOffsetOriginOption {
  originKind: string;
  originId: string;
  loanId: string | null;
  code: string | null;
  projectId: string | null;
  projectName: string | null;
  occurredOn: string;
  fundingChannel: "company" | "public_cash" | "external_channel";
  sourceCompanyEntityId: string | null;
  sourceCompanyEntityName: string | null;
  remainingPrincipalYuan: string;
  willCreateInterEntityDebt: boolean;
}

export interface PaymentOutboundLoanOffsetCandidate {
  counterpartyKey: string;
  borrowerKind: "person" | "construction_enterprise" | "other";
  borrowerName: string;
  borrowerBusinessPartyId: string | null;
  borrowerUserId: string | null;
  isSamePartyMatch: boolean;
  matchBasis: "business_party_id" | "normalized_name" | null;
  netRemainingPrincipalYuan: string;
  maxOffsetCents: string;
  totalPrincipalYuan: string;
  totalConfirmedRepaymentYuan: string;
  totalConfirmedContractOffsetYuan: string;
  totalConfirmedBilateralOffsetYuan: string;
  totalConfirmedWriteOffYuan: string;
  excessReceivedYuan: string;
  overdueOriginCount: number;
  maxOverdueDays: number;
  overdueAmountYuan: string;
  origins: PaymentOutboundLoanOffsetOriginOption[];
}

export interface PaymentOutboundLoanOffsetOptionsReadModel {
  paymentRequestId: string;
  code: string;
  projectId: string;
  debtorCompanyEntityId: string;
  debtorCompanyName: string | null;
  remainingPayableCents: string;
  contractCounterparty: {
    name: string;
    normalizedName: string;
    businessPartyId: string | null;
  };
  canReadCrossPartyBorrowers: boolean;
  canConfirmCrossPartyOffset: boolean;
  samePartyMatches: PaymentOutboundLoanOffsetCandidate[];
  crossPartyCandidates: PaymentOutboundLoanOffsetCandidate[];
  candidates: PaymentOutboundLoanOffsetCandidate[];
}

export interface PaymentExecutionOutboundLoanOffsetInput {
  counterpartyKey: string;
  offsetAmountYuan?: string;
  offsetAmountCents?: string;
  offsetNote: string;
  crossPartyBasis?: string;
  crossPartyEvidenceFileId?: string;
  confirmationPassword?: string;
}

export interface PaymentExecutionOutboundLoanOffsetReadModel {
  id: string;
  code: string;
  counterpartyKey: string;
  borrowerKind?: string;
  borrowerNameSnapshot?: string | null;
  status: string;
  isCrossParty: boolean;
  cashPaidCents: string;
  offsetAmountCents: string;
  offsetAmountYuan: string;
  offsetNote?: string | null;
  crossPartyBasis?: string | null;
  crossPartyEvidenceFileId?: string | null;
  sliceCount?: number;
  interEntityEntryIds?: string[];
  hasCrossCompanyInterEntity?: boolean;
}

export function fetchPaymentOutboundLoanOffsetOptions(paymentRequestId: string) {
  return readJson<PaymentOutboundLoanOffsetOptionsReadModel>(
    `/payments/${encodeURIComponent(paymentRequestId)}/outbound-loan-offset-options`
  );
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
    projectId?: string;
    sourceType?: string;
    paymentSubjectType?: string;
    contractId?: string | null;
    contractVersionId?: string | null;
    paymentTermsVersionId?: string | null;
    paymentTermsStageId?: string | null;
    settlementId?: string | null;
    signedSettlementId?: string | null;
    affiliateContractFactId?: string | null;
    affiliateSettlementFactId?: string | null;
    contractDueBasis?: string | null;
    requestedAmountCents: string;
    paymentMatter: string | null;
    amountCalculationExplanation: string | null;
  };
  blockedReasons: string[];
  paymentId?: string;
  projectName?: string | null;
  contractId?: string | null;
  contractCode?: string | null;
  contractName?: string | null;
  payerCompanyName?: string | null;
  payeeName?: string | null;
  payeeAccountName?: string | null;
  payeeBankName?: string | null;
  payeeBankAccount?: string | null;
  applicantName?: string | null;
  submittedAt?: string | null;
  paymentMatter?: string | null;
  amountCalculationExplanation?: string | null;
  paymentPlanId?: string | null;
  paymentPlanCode?: string | null;
  paymentPlanTitle?: string | null;
  plannedFundAccountLabel?: string | null;
  plannedPayerAccountNameSnapshot?: string | null;
  myApprovalTurnState?: "current" | "upcoming" | "none" | null;
  nodesAheadCount?: number | null;
  myUpcomingNodeName?: string | null;
};

export interface AffiliateContractPaymentApplicationReadModel {
  projectId: string;
  affiliateContractFactId: string;
  affiliateContractLedgerId: string;
  contractType: string;
  externalContractReference: string;
  counterpartyName: string;
  affiliateNameSnapshot: string;
  sourceMode: string;
  approvalApplicationId: string | null;
  amountNature: "fixed" | "uncapped";
  effectiveContractAmountCents: string | null;
  isDirectPaymentContract: boolean;
  paymentSubjectType: "affiliate";
  executionNotice: string;
  totalConfirmedSettledCents: string;
  actualPaidCents: string;
  proxyPaidCents: string;
  outstandingPaymentRequestCents: string;
  remainingSettlementPayableCents: string;
  remainingDirectPaymentCents: string | null;
  settlementFacts: Array<{
    settlementFactId: string;
    settlementLedgerId: string;
    periodLabel: string;
    settledAt: string;
    netConfirmedCents: string;
  }>;
  latestConfirmedSignedSettlement: {
    id: string;
    number: string | null;
    amountYuan: string;
    confirmationNo: string | null;
    reviewedAt: string | null;
  } | null;
}

export function fetchAffiliateContractPaymentApplication(
  projectId: string,
  affiliateContractFactId: string
) {
  const query = new URLSearchParams({
    projectId,
    affiliateContractFactId
  });
  return readJson<AffiliateContractPaymentApplicationReadModel>(
    `/payments/affiliate-contract-application?${query.toString()}`
  );
}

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


export function fetchPaymentContractOptions(projectId: string) {
  return readJson<ContractBusinessOptionReadModel[]>(
    `/contracts/payment-create-options?projectId=${encodeURIComponent(projectId)}`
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
  contractTypeLabel?: string;
  paymentSourceLabel?: string;
  requestedAmountCents: string;
  paidAmountCents: string;
  availableActions: string[];
  blockedReasons: string[];
  paymentPlanId?: string | null;
  paymentPlanCode?: string | null;
  paymentPlanTitle?: string | null;
  plannedFundAccountLabel?: string | null;
  plannedPayerAccountNameSnapshot?: string | null;
  myApprovalTurnState?: "current" | "upcoming" | "none" | null;
  nodesAheadCount?: number | null;
  myUpcomingNodeName?: string | null;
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

export type PaymentWorkbenchUnifiedView =
  | "in_progress"
  | "my_drafts"
  | "returned_for_revision"
  | "ended";

export type PaymentWorkbenchUnifiedRelationship =
  | "inside"
  | "outside"
  | "non_contract"
  | "unclassified";

export type PaymentWorkbenchUnifiedStage =
  | "in_approval"
  | "approved_pending_payment"
  | "partially_paid"
  | "pending_confirm"
  | "paused"
  | "draft"
  | "returned"
  | "ended";

export type PaymentWorkbenchUnifiedStageFilter =
  | "in_approval"
  | "approved_pending_payment"
  | "partially_paid"
  | "pending_confirm"
  | "returned_for_revision";

export type PaymentWorkbenchUnifiedRecordKind =
  | "payment_request"
  | "user_form_draft"
  | "affiliate_payment_fact"
  | "contract_proxy_execution"
  | "payment_execution_correction";

export type PaymentWorkbenchUnifiedSourceMode =
  | "payment_request"
  | "fund_plan_payment"
  | "form_draft"
  | "affiliate_payment_record"
  | "proxy_execution"
  | "execution_correction";

export type PaymentWorkbenchUnifiedClosureKind =
  | "paid_full"
  | "short_closed_void"
  | "short_closed_withdrawn"
  | "full_unpaid_void"
  | "full_unpaid_withdrawn"
  | "terminal_status";

export interface PaymentWorkbenchUnifiedQuery {
  view?: PaymentWorkbenchUnifiedView;
  relationship?: "" | PaymentWorkbenchUnifiedRelationship;
  stage?: "" | PaymentWorkbenchUnifiedStageFilter;
  projectId?: string;
  keyword?: string;
  dateFrom?: string;
  dateTo?: string;
  sort?: string;
  page?: number;
  pageSize?: number;
}

export interface PaymentWorkbenchUnifiedExportQuery
  extends Omit<PaymentWorkbenchUnifiedQuery, "page" | "pageSize"> {
  columns?: string[];
}

export interface PaymentWorkbenchUnifiedRow {
  rowKey: string;
  recordKind: PaymentWorkbenchUnifiedRecordKind | string;
  entityId: string;
  paymentRequestId: string | null;
  draftId: string | null;
  code: string;
  title: string;
  relationship: PaymentWorkbenchUnifiedRelationship;
  relationshipLabel?: string;
  sourceMode: PaymentWorkbenchUnifiedSourceMode | string;
  sourceModeLabel?: string;
  projectId: string | null;
  projectName: string;
  projectContractingMode?: string | null;
  contractId?: string | null;
  contractNo?: string | null;
  contractName?: string | null;
  signingParty: string;
  payeeName: string;
  paymentPlanId?: string | null;
  paymentPlanCode?: string | null;
  paymentPlanTitle?: string | null;
  paymentSubjectType?: string | null;
  requestedAmountCents: string | null;
  approvedAmountCents: string | null;
  payableAmountCents: string | null;
  paidAmountCents: string;
  remainingAmountCents: string;
  voidedRemainingAmountCents: string | null;
  isRemainingVoided: boolean;
  amountDisplay: string;
  paymentProgressSummary: string | null;
  status: string;
  statusLabel: string;
  bucket: PaymentWorkbenchUnifiedView;
  stage: PaymentWorkbenchUnifiedStage;
  stageLabel?: string;
  closureKind?: PaymentWorkbenchUnifiedClosureKind | null;
  capacitySuspended?: boolean;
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
  canAbandonReturned?: boolean;
}

export interface PaymentWorkbenchViewCounts {
  in_progress: number;
  my_drafts: number;
  returned_for_revision: number;
  ended: number;
}

export interface PaymentWorkbenchStageCounts {
  in_approval: number;
  approved_pending_payment: number;
  partially_paid: number;
  pending_confirm: number;
  returned_for_revision: number;
}

export interface PaymentCategoryCounts {
  inside: number;
  outside: number;
  non_contract: number;
}

export interface PaymentPaidLedgerCrossCount {
  canReadLedger: boolean;
  paidTotal: number;
  paidByCategory: PaymentCategoryCounts;
  unclassifiedCount: number;
}

export interface PaymentWorkbenchUnifiedResponse {
  items: PaymentWorkbenchUnifiedRow[];
  meta: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
  viewCounts: PaymentWorkbenchViewCounts;
  stageCounts: PaymentWorkbenchStageCounts;
  paidLedgerCrossCount: PaymentPaidLedgerCrossCount;
}

export interface PaymentLedgerCrossCountsResponse {
  paidTotal: number;
  paidByCategory: PaymentCategoryCounts;
  unclassifiedCount: number;
  inProgressTotal: number;
  inProgressByStage: {
    in_approval: number;
    approved_pending_payment: number;
    partially_paid: number;
    pending_confirm: number;
  };
}

function buildPaymentWorkbenchUnifiedParams(
  query?: PaymentWorkbenchUnifiedQuery & { columns?: string[] }
): URLSearchParams {
  const params = new URLSearchParams();
  if (!query) return params;
  if (query.view) params.set("view", query.view);
  if (query.relationship) params.set("relationship", query.relationship);
  if (query.stage) params.set("stage", query.stage);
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

export function fetchPaymentWorkbenchUnified(
  query?: PaymentWorkbenchUnifiedQuery
): Promise<PaymentWorkbenchUnifiedResponse> {
  const params = buildPaymentWorkbenchUnifiedParams(query);
  const suffix = params.toString();
  return readJson<PaymentWorkbenchUnifiedResponse>(
    suffix ? `/payments/workbench-unified?${suffix}` : "/payments/workbench-unified"
  );
}

export function fetchPaymentLedgerCrossCounts(
  query?: { projectId?: string }
): Promise<PaymentLedgerCrossCountsResponse> {
  const params = new URLSearchParams();
  const projectId = query?.projectId?.trim();
  if (projectId) params.set("projectId", projectId);
  const suffix = params.toString();
  return readJson<PaymentLedgerCrossCountsResponse>(
    suffix ? `/payments/ledger-cross-counts?${suffix}` : "/payments/ledger-cross-counts"
  );
}

export function exportPaymentWorkbenchUnified(
  query?: PaymentWorkbenchUnifiedExportQuery
): Promise<void> {
  const params = buildPaymentWorkbenchUnifiedParams(query);
  const suffix = params.toString();
  return downloadWorkbook(
    suffix ? `/payments/workbench-unified/export?${suffix}` : "/payments/workbench-unified/export",
    "付款工作台办理清单.xlsx",
    "导出付款工作台失败"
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

export function createPaymentRequest(body: CreatePaymentRequestPayload) {
  return postJson<CreatePaymentRequestReadModel>("/payments", body);
}

export interface RevisePaymentRequestPayload {
  expectedUpdatedAt: string;
  projectId?: string;
  sourceType?:
    | "settlement"
    | "signed_settlement"
    | "contract_advance"
    | "contract_due"
    | "affiliate_settlement_fact"
    | "affiliate_direct_payment";
  paymentSubjectType?: "our_company" | "affiliate";
  contractId?: string | null;
  contractVersionId?: string | null;
  paymentTermsVersionId?: string | null;
  paymentTermsStageId?: string | null;
  settlementId?: string | null;
  signedSettlementId?: string | null;
  affiliateContractFactId?: string | null;
  affiliateSettlementFactId?: string | null;
  contractDueBasis?: string | null;
  expectedAgreementFingerprint?: string;
  requestedAmountCents: string;
  paymentMatter?: string;
  amountCalculationExplanation?: string;
}

export function savePaymentRequestDraft(paymentId: string, body: RevisePaymentRequestPayload) {
  return patchJson<CreatePaymentRequestReadModel>(`/payments/${encodeURIComponent(paymentId)}/draft`, body);
}

export function reviseAndSubmitPaymentRequest(paymentId: string, body: RevisePaymentRequestPayload) {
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

export function voidPaymentRequestRemaining(
  paymentId: string,
  body: { reason: string; confirmationPassword: string }
) {
  return postJson<unknown>(
    `/payments/${encodeURIComponent(paymentId)}/void-remaining`,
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
  input: ExecutePaymentApprovalReviewActionInput & {
    stale?: (
      context: PaymentApprovalReviewActionContext,
      prepared: PreparePaymentApprovalReviewActionResult
    ) => void | Promise<void>;
  }
): Promise<ExecutePaymentApprovalReviewActionResult> {
  const context = input.capture(input.decision);
  if (!context) return { status: "not_started" };

  try {
    const prepared = await input.preflight(context);
    if (!input.current(context, prepared)) {
      await input.stale?.(context, prepared);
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
    !["approve", "reject", "return_to_applicant", "return_to_previous"].includes(input.decision) ||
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


export function recordPaymentPdfArchive(paymentId: string, body: RecordPaymentPdfArchivePayload) {
  return postJson<unknown>(`/payments/${paymentId}/pdf-archive`, body);
}

export function generatePaymentPdfArchive(
  paymentId: string,
  body: GeneratePaymentPdfArchivePayload = {}
) {
  return postJson<unknown>(`/payments/${paymentId}/pdf-generation`, body);
}

