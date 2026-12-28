import { apiFetch } from "./api-fetch";
import {
  extractApiErrorMessage,
  extractResponseRequestId,
  formatApiErrorMessage
} from "./error-message";
import type {
  BusinessEntrySceneDefinition,
  ContractClauseDefinition,
  ContractInvoiceType,
  ContractSettlementMode,
  ContractTaxMode,
  ContractWorkbenchReadModel as SharedContractWorkbenchReadModel,
  DetailActionReadModel
} from "@jiangkong/shared-domain";

// ---------------------------------------------------------------------------
// Local HTTP helpers (built on apiFetch; keep isolated from core-flow client)
// ---------------------------------------------------------------------------
type GuardedRequestOptions = { retryUnauthorized?: boolean; responseIsCurrent?: () => boolean };

async function ensureOk(
  response: Response,
  fallback: string,
  preserveConflictDetails = false
): Promise<void> {
  if (response.ok) {
    return;
  }

  let message = "";
  let code: string | undefined;
  let conflictReason: string | undefined;
  let projectId: string | undefined;
  let takeoverId: string | undefined;
  let serverRevision: number | undefined;
  let capability: {
    refreshRequired: boolean;
    draftOperationAvailableActions: string[];
  } | undefined;
  let invalidation: {
    status: "document_invalidated" | "unchanged" | "refresh_required";
  } | undefined;
  try {
    const data = (await response.clone().json()) as {
      message?: unknown;
      code?: unknown;
      conflictReason?: unknown;
      projectId?: unknown;
      takeoverId?: unknown;
      serverRevision?: unknown;
      capability?: unknown;
      invalidation?: unknown;
    };
    if (preserveConflictDetails && typeof data.code === "string") code = data.code;
    if (preserveConflictDetails && typeof data.conflictReason === "string") {
      conflictReason = data.conflictReason;
    }
    if (preserveConflictDetails && typeof data.projectId === "string") {
      projectId = data.projectId;
    }
    if (preserveConflictDetails && typeof data.takeoverId === "string") {
      takeoverId = data.takeoverId;
    }
    const conflictCapability = data.capability;
    const conflictInvalidation = data.invalidation;
    if (
      preserveConflictDetails &&
      typeof data.serverRevision === "number" &&
      Number.isInteger(data.serverRevision) &&
      typeof conflictCapability === "object" &&
      conflictCapability !== null &&
      "refreshRequired" in conflictCapability &&
      typeof conflictCapability.refreshRequired === "boolean" &&
      "draftOperationAvailableActions" in conflictCapability &&
      Array.isArray(conflictCapability.draftOperationAvailableActions) &&
      conflictCapability.draftOperationAvailableActions.every(
        (action) => typeof action === "string"
      ) &&
      typeof conflictInvalidation === "object" &&
      conflictInvalidation !== null &&
      "status" in conflictInvalidation &&
      (conflictInvalidation.status === "document_invalidated" ||
        conflictInvalidation.status === "unchanged" ||
        conflictInvalidation.status === "refresh_required")
    ) {
      serverRevision = data.serverRevision;
      capability = {
        refreshRequired: conflictCapability.refreshRequired,
        draftOperationAvailableActions: [
          ...conflictCapability.draftOperationAvailableActions
        ]
      };
      invalidation = { status: conflictInvalidation.status };
    }
    const requestId = extractResponseRequestId(response.headers?.get("x-request-id"), data);
    message = extractApiErrorMessage(data, response.status, fallback, requestId);
  } catch {
    // 响应体非 JSON，沿用兜底文案。
    message = formatApiErrorMessage(
      "",
      response.status,
      fallback,
      extractResponseRequestId(response.headers?.get("x-request-id"))
    );
  }

  const error = new Error(message) as Error & {
    status?: number;
    code?: string;
    conflictReason?: string;
    projectId?: string;
    takeoverId?: string;
    serverRevision?: number;
    capability?: {
      refreshRequired: boolean;
      draftOperationAvailableActions: string[];
    };
    invalidation?: {
      status: "document_invalidated" | "unchanged" | "refresh_required";
    };
  };
  error.status = response.status;
  if (code) error.code = code;
  if (conflictReason) error.conflictReason = conflictReason;
  if (projectId) error.projectId = projectId;
  if (takeoverId) error.takeoverId = takeoverId;
  if (serverRevision !== undefined) error.serverRevision = serverRevision;
  if (capability) error.capability = capability;
  if (invalidation) error.invalidation = invalidation;
  throw error;
}

async function readJson<T>(path: string, preserveErrorCode = false, headers?: Record<string, string>, options?: GuardedRequestOptions): Promise<T> {
  const response = await apiFetch(path, headers || options ? { headers, ...options } : undefined);
  await ensureOk(response, "读取失败", preserveErrorCode);
  return response.json() as Promise<T>;
}

async function postJson<TResponse>(path: string, body?: unknown, options?: GuardedRequestOptions): Promise<TResponse> {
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
  await ensureOk(response, "保存失败");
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

async function deleteJson<TResponse>(path: string, body?: unknown): Promise<TResponse> {
  const response = await apiFetch(path, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {})
  });
  await ensureOk(response, "删除失败");
  return response.json() as Promise<TResponse>;
}

// ---------------------------------------------------------------------------
// Contract workbench (POST /contracts, GET/PATCH/POST /contract-workbench/…)
// ---------------------------------------------------------------------------

type CreateWorkbenchDraftBasePayload = {
  projectId: string;
  contractTypeKey: string;
  businessTemplateVersionId: string;
  amountLimitType: "capped" | "unlimited";
  signingSubjectType?: "affiliate" | "our_company";
};

export type CreateWorkbenchDraftPayload = (CreateWorkbenchDraftBasePayload & (
  | { businessScenarioId: string; scenarioTemplateMappingId: string }
  | { businessScenarioId?: never; scenarioTemplateMappingId?: never }
)) | {
  numericProtocolVersion: 2;
  projectId: string;
  contractTypeKey: string;
  amountLimitType: "capped" | "unlimited";
} & (
  | { relationship?: "inside" | "outside" | "upward"; handlingMode?: never }
  | { relationship: "outside" | "upward"; handlingMode: "direct_signed" }
);

export interface CreateWorkbenchDraftReadModel {
  contract: { id: string; projectId?: string };
  version: { id: string; contractId?: string; draftData?: Record<string, unknown> };
  [key: string]: unknown;
}

export interface ContractCreateCapabilityReadModel {
  projectId: string;
  availableActions: string[];
}

export function fetchContractCreateCapabilities(projectId: string) {
  return readJson<ContractCreateCapabilityReadModel>(`/contracts/create-capability?projectId=${encodeURIComponent(projectId)}`);
}

export interface ContractWorkbenchReadModel extends SharedContractWorkbenchReadModel {
  availableActions?: DetailActionReadModel[];
}

export type ContractDraftWorkbenchReadModel =
  Omit<ContractWorkbenchReadModel, "checkpoints" | "paymentTerms" | "version"> & {
    paymentTerms: ContractWorkbenchReadModel["paymentTerms"] | null;
    directPendingInput?: unknown;
    directPendingCapabilities?: unknown;
    upwardDraftSubjects?: unknown;
    draft: Record<string, unknown>;
    attachments: ContractDraftAttachmentModel[];
    draftOperationAvailableActions: string[];
    lease: ContractDraftLeaseState;
    version: Omit<ContractWorkbenchReadModel["version"], "documentContentRevision" | "signingSubjectType"> & {
      contractId?: string;
      changeType?: "original" | "change" | "supplement" | "historical_takeover";
      signingSubjectType?: ContractWorkbenchReadModel["version"]["signingSubjectType"] | "upward";
      documentContentRevision: number | null;
      originalSignedNumber?: string | null;
      originalSignedNumberState?: "available" | "unavailable";
      draftLifecycleKind?: "pristine_draft" | "approval_draft";
    };
  };

export interface ContractDraftAttachmentModel {
  id?: string;
  slotKey: string;
  fileId: string;
  displayOrder: number;
  originalName?: string;
  sizeBytes?: number;
  [key: string]: unknown;
}

export interface ContractDraftLeaseState {
  state: "available" | "held_by_me" | "held_by_other" | "expired";
  holderDisplayName: string | null;
  expiresAt: string | null;
  canTakeOver: boolean;
}

export interface ContractDraftLeaseGrant {
  token: string;
  leaseRevision: number;
  expiresAt: string;
  heartbeatIntervalMs: number;
}

export interface ContractDraftLeaseHeartbeat {
  leaseRevision: number | null;
  expiresAt: string;
}

export interface ContractDraftFieldsPayload {
  numericProtocolVersion?: 2;
  manualAmountYuan?: string | null;
  originalSignedNumber?: string | null;
  companyEntityId?: string;
  draftData: Record<string, unknown>;
  clauses: ContractClauseDefinition[];
  pricingNature: "fixed_total" | "provisional_total" | "unit_price" | "framework";
  amountSource: "bill_sum" | "manual";
  manualAmountCents?: string;
  estimatedAmountCents?: string;
  amountAdjustmentReason?: string;
  layoutTemplateVersionId?: string | null;
  taxFacts: {
    invoiceType: ContractInvoiceType | null;
    taxMode: ContractTaxMode;
    defaultTaxRatePercent: string | null;
    source: "contract_document";
  };
}

export interface ContractDraftPartyModel {
  roleKey: string;
  /** Verified editor-only identity from the controlled party detail. */
  businessPartyId?: string;
  businessPartyVersionId?: string;
  displayOrder: number;
  snapshot: Record<string, unknown>;
}

export interface ContractDraftBillModel {
  numericProtocolVersion?: number;
  billKey: string;
  expectedRevision: number;
  rows: Array<Record<string, unknown>>;
}

export interface ContractDraftPaymentTermsModel {
  originalText: string;
  stages: Array<{
    name: string;
    basis: "current_settlement" | "contract_amount";
    ratioBps: number;
    triggerEvent: string;
    dueDays: number;
    requiresInvoice: boolean;
    allowsEarlyPayment: boolean;
    allowsInstallments: boolean;
    originalText: string;
  }>;
}

export interface ContractDraftNegotiationDocumentsModel {
  selectedNegotiationRoundId?: string;
  selectedOfflineRevisionId?: string;
  referencedGeneratedDocumentIds: string[];
}

export type ContractDraftChangedSection =
  | "draft"
  | "parties"
  | "bills"
  | "payment_terms"
  | "attachments"
  | "negotiation_documents";

export interface SaveContractDraftAggregatePayload {
  idempotencyKey: string;
  saveKind: "auto" | "manual";
  expectedRevision: number;
  changedSections: ContractDraftChangedSection[];
  draft: ContractDraftFieldsPayload;
  parties: ContractDraftPartyModel[];
  bills: ContractDraftBillModel[];
  paymentTerms: ContractDraftPaymentTermsModel | null;
  attachments: ContractDraftAttachmentModel[];
  negotiationDocuments: ContractDraftNegotiationDocumentsModel;
}

export interface SaveContractDraftAggregateResult {
  requestFingerprint?: string;
  billRowKeys?: Record<string, Array<{ clientRowKey: string; rowKey: string }>>;
  deletedRowRestoreRefs?: Record<string, Array<{ saveIntentKey: string; oldRowKey: string; originalValues: Record<string, unknown> }>>;
  contractVersionId: string;
  draftRevision: number;
  serverRevision: number;
  savedAt: string;
  effectiveChangedSections: ContractDraftChangedSection[];
  versionAmount?: { numericProtocolVersion: 2; amountYuan: string | null; amountCents: string | null };
  billAmounts?: Array<{ billKey: string; numericProtocolVersion: 2; taxInclusiveAmountYuan: string | null; taxExclusiveAmountYuan: string | null; taxAmountYuan: string | null; taxInclusiveAmountCents: string | null; taxExclusiveAmountCents: string | null; taxAmountCents: string | null }>;
  amounts: {
    numericProtocolVersion?: 2;
    taxInclusiveAmountYuan?: string | null;
    taxExclusiveAmountYuan?: string | null;
    taxAmountYuan?: string | null;
    taxInclusiveAmountCents: string | null;
    taxExclusiveAmountCents: string | null;
    taxAmountCents: string | null;
  };
  billRevisions: Record<string, number>;
  issueCounts: Record<string, number>;
  readiness: unknown;
  documentsOutdated: boolean;
  availableActions: DetailActionReadModel[];
  capability: {
    refreshRequired: boolean;
    draftOperationAvailableActions: string[];
  };
  invalidation: {
    status: "document_invalidated" | "unchanged" | "refresh_required";
  };
}

export interface SaveDirectPendingDraftResult {
  contractVersionId: string;
  draftRevision: number;
  serverRevision: number;
  originalSignedNumber: string | null;
  requestFingerprint: string;
  directSigningInput: unknown;
  documentContentRevision: null;
  documentContentFingerprint: null;
  documentsOutdated: false;
  savedAt: string;
  availableActions: [];
}

export function fetchContractDraftWorkbench(contractVersionId: string, options?: GuardedRequestOptions) {
  return readJson<ContractDraftWorkbenchReadModel>(
    `/contract-drafts/${encodeURIComponent(contractVersionId)}/workbench`,
    true,
    { "x-contract-numeric-protocol": "2" }, options
  );
}

export interface ContractBodyEditPlan {
  protocolVersion: 1;
  layoutTemplateVersionId: string;
  sourceSha256: string;
  edits: Array<{ positionId: string; text: string }>;
  additions?: Array<{ id: string; afterPositionId: string; text: string }>;
  deletedPositionIds?: string[];
  paragraphOrder?: string[];
  signatureSupplementReviewDigest?: string;
}

export interface ContractBodyDeleteSavedAdditionAction {
  kind: "delete_saved_addition";
  additionId: string;
}

export type ContractBodyAction = ContractBodyDeleteSavedAdditionAction | { kind: "regenerate"; confirmOverwrite: true };

export interface ContractBodyUpdateContext {
  contractVersionId: string;
  draftRevision: number;
  layoutTemplateVersionId: string;
  sourceSha256: string;
  action: ContractBodyAction;
}

export interface ContractBodyDeleteSavedAdditionContext extends ContractBodyUpdateContext {
  action: ContractBodyDeleteSavedAdditionAction;
}

export interface ContractBodyParagraph {
  id: string;
  kind: "paragraph";
  text: string;
  editable: boolean;
  format: { fontFamily?: string; fontSizePt?: number; align: string; bold?: boolean };
  blankFields: string[];
}

export type ContractBodyFlowNode = { kind: "paragraph"; paragraphId: string } | {
  kind: "table";
  columns: number[];
  rows: Array<{ repeatHeader: boolean; cells: Array<{
    paragraphIds: string[]; columnSpan: number; verticalMerge: string | null; flow: ContractBodyFlowNode[];
  }> }>;
};

export interface ContractDraftBodyReadModel {
  contractVersionId: string;
  draftRevision: number;
  documentContentRevision: number;
  layoutTemplateVersionId: string;
  sourceSha256: string;
  mechanicalContactLayoutVersion: "mechanical-contact-layout-v2" | null;
  warnings?: readonly string[];
  partyDetailsRecovery?: {roleIds:string[];groups:string[][]};
  laborSignatureRecovery?: {entries:Array<{id:string;text:string;kind:"edit"|"deletion"}>;groups:string[][]};
  signatureSupplementReview?: {digest:string;confirmed:boolean;scope?:"company-and-bank"|"labor-company-and-bank";entries:Array<{role:"party_a"|"party_b";id:string;text:string}>};
  blocks: ContractBodyParagraph[];
  flow: ContractBodyFlowNode[];
  paragraphGroups: string[][];
  savePoints: Array<{ id: string; createdAt: string; documentContentRevision: number; layoutTemplateVersionId: string; documentBody: ContractBodyEditPlan | null }>;
}

export interface ContractDraftSubmissionResult {
  contractVersionId: string;
  approvalInstanceId: string;
  status: "in_approval";
  formalCode: string;
  draftRevision?: number;
  firstSubmittedAt?: string;
}

type ContractDraftV2SubmissionContext = {
  expectedRevision: number;
  submissionProtocolVersion: 2;
  documentContentRevision: number;
  documentContentFingerprint: string;
};

export type ContractDraftV2SubmissionIntent = ContractDraftV2SubmissionContext & (
  | { bodySource?: "legacy_docx"; generatedDocumentId: string; sourceSha256: string; blanksReviewed: true }
  | { bodySource: "rich_html_pdf"; counterpartySignedFileIds: string[] }
);

export type ContractDraftSubmissionLookup = { status: "unknown" } | {
  status: "submitted";
  result: ContractDraftSubmissionResult;
  requestSha256: string;
  intent: ContractDraftV2SubmissionIntent;
};

export function deletePristineContractDraft(
  contractVersionId: string,
  expectedRevision: number,
  confirmation: { reason?: string; currentPassword?: string } = {}
) {
  return deleteJson<DeletePristineContractDraftReadModel>(
    `/contract-drafts/${encodeURIComponent(contractVersionId)}`,
    { expectedRevision, ...confirmation }
  );
}

export interface AbandonContractDraftPayload {
  expectedRevision: number;
  action: "abandon_application";
  reason?: string;
  currentPassword?: string;
}

export interface AbandonContractDraftReadModel {
  contractVersionId: string;
  status: "abandoned";
  lifecycleKind: "approval_draft";
  action: "abandon_application";
  abandonedAt: string | null;
  abandonedByUserId: string | null;
  reason: string | null;
  idempotent: boolean;
}

export interface DeletePristineContractDraftReadModel {
  contractVersionId: string;
  status: "deleting" | "deleted";
  lifecycleKind: "pristine_draft";
  retryable?: boolean;
  idempotent?: boolean;
}

type ContractDraftLifecycleResponse =
  | AbandonContractDraftReadModel
  | DeletePristineContractDraftReadModel;

export function abandonContractDraft(
  contractVersionId: string,
  body: AbandonContractDraftPayload
) {
  return postJson<AbandonContractDraftReadModel>(
    `/contracts/${encodeURIComponent(contractVersionId)}/abandonment`,
    body
  );
}

export type ContractDraftLifecycleAction =
  | "delete_pristine_draft"
  | "abandon_application";

export interface ContractDraftLifecycleOperationContext {
  generation: number;
  contractId: string;
  versionId: string;
  expectedRevision: number;
  action: ContractDraftLifecycleAction;
  reason: string;
  expectedRequiresComment: boolean;
  expectedRequiresPassword: boolean;
}

export interface ExecuteContractDraftLifecycleActionInput {
  generation: number;
  contractId: string;
  versionId: string;
  expectedRevision: number;
  action: string;
  reason: string;
  currentPassword: string;
  expectedRequiresComment: boolean;
  expectedRequiresPassword: boolean;
  retryPending?: boolean;
  isCurrent: (context: ContractDraftLifecycleOperationContext) => boolean;
  beforeWrite: () => boolean;
  onWriteFailure: () => void;
  onResult: (
    result: ExecuteContractDraftLifecycleActionResult
  ) => void | Promise<void>;
  onCapabilityFailure: (error: unknown) => void;
  onOperationFailure?: (error: unknown) => void;
  onOperationSettled?: () => void;
  swallowOperationFailure?: boolean;
}

export type ExecuteSpecificContractDraftLifecycleActionInput = Omit<
  ExecuteContractDraftLifecycleActionInput,
  "action"
>;

export type ExecuteContractDraftLifecycleActionResult =
  | {
      status: "completed";
      context: ContractDraftLifecycleOperationContext;
      preflight: ContractDraftWorkbenchReadModel | null;
      response: ContractDraftLifecycleResponse;
    }
  | {
      status: "retryable";
      context: ContractDraftLifecycleOperationContext;
      preflight: ContractDraftWorkbenchReadModel | null;
      response: DeletePristineContractDraftReadModel;
    }
  | {
      status: "stale";
      context: ContractDraftLifecycleOperationContext;
    };

export type ContractAuthorizationSide = "first_party" | "counterparty";

export interface SetContractAuthorizationPayload {
  side: ContractAuthorizationSide;
  expectedRevision: number;
  required: boolean;
  upload?: {
    fileId: string;
    grantorName: string;
    agentName: string;
    scopeSummary: string;
  };
  reuse?: {
    authorizationId: string;
    sourceContractVersionId: string;
    agentName: string;
  };
}

export interface UploadContractFormalApprovalFilePayload {
  fileId: string;
  sourceRevision: number;
  counterpartySigned: boolean;
  counterpartyStamped: boolean;
  crossPageSealCompleted: boolean;
  documentOrderConfirmed: boolean;
  authorizationsBeforeSignaturePageConfirmed: boolean;
}

export interface UploadCounterpartySignedFilesPayload {
  fileIds: string[];
  sourceRevision: number;
}

export interface ConfirmCounterpartySignedFilePayload {
  formalFileId: string;
  expectedDraftRevision: number;
}

export interface CounterpartySignedOriginalFile {
  formalFileId: string;
  fileId: string;
  fileName: string;
  mimeType: string;
  sourceRevision: number;
  status: string;
  uploadedAt: string;
  displayOrder: number | null;
}

export interface CounterpartySignedPreviewFile {
  formalFileId: string;
  fileId: string;
  fileName: string;
  pageCount: number;
  sourceRevision: number;
  status: string;
  mode: "inline_pdf" | "converted_pdf" | "merged_images_pdf" | string;
  confirmedByUserId: string | null;
  confirmedAt: string | null;
  confirmedAtRevision: number | null;
  confirmedDocumentContentRevision: number | null;
  confirmedDocumentContentFingerprint: string | null;
  confirmationValid: boolean;
}

export interface CounterpartySignedReadModel {
  documentContentRevision: number;
  documentContentFingerprint: string | null;
  status: string;
  confirmationValid: boolean;
  originalFiles: CounterpartySignedOriginalFile[];
  preview: CounterpartySignedPreviewFile | null;
}

export interface CounterpartySignedConfirmationReceipt {
  formalFileId: string;
  confirmedByUserId: string | null;
  confirmedAt: string | null;
  confirmedAtRevision: number;
  confirmedDocumentContentRevision: number;
  confirmedDocumentContentFingerprint: string;
  confirmationValid: true;
}

export interface SaveContractDraftPayload {
  expectedRevision: number;
  companyEntityId?: string;
  draftData?: Record<string, unknown>;
  clauses?: unknown[];
  pricingNature?: string;
  amountSource?: string;
  manualAmountCents?: string;
  estimatedAmountCents?: string;
  taxFacts: {
    invoiceType: ContractInvoiceType | null;
    taxMode: ContractTaxMode;
    defaultTaxRatePercent: string | null;
    source: "contract_document";
  };
  paymentTermsOriginalText?: string;
  paymentStages?: Array<{
    name: string;
    basis: "current_settlement" | "contract_amount";
    ratioBps: number;
    triggerEvent: string;
    dueDays: number;
    requiresInvoice: boolean;
    allowsEarlyPayment: boolean;
    allowsInstallments: boolean;
    originalText: string;
  }>;
  [key: string]: unknown;
}

export interface SaveContractDraftResult {
  id: string;
  draftRevision: number;
}

export interface ConfirmContractSettlementModePayload {
  expectedRevision: number;
  settlementMode: ContractSettlementMode;
}

export interface ContractBillTransitionOptions {
  fromContractVersionId: string | null;
  canConfirm: boolean;
  sources: Array<{ id: string; itemName: string; specification: string | null; unit: string; historicalQuantity: string | null; historicalAmountCents: string }>;
  targets: Array<{ id: string; itemName: string; specification: string | null; unit: string }>;
}

export interface CreateDraftCheckpointPayload {
  name: string;
}

export interface PreviewContractTypeChangePayload {
  targetBusinessTemplateVersionId: string;
  expectedRevision: number;
}

export interface ApplyContractTypeChangePayload {
  targetBusinessTemplateVersionId: string;
  expectedRevision: number;
}

export interface TransferContractDraftPayload {
  toUserId: string;
  expectedContractVersionId?: string;
}

export interface ContractDraftTransferCapabilityReadModel {
  contractId: string;
  contractVersionId: string | null;
  availableActions: string[];
}

export interface VoidContractDraftPayload {
  reason: string;
}

// ---------------------------------------------------------------------------
// Business parties (GET/POST /business-parties)
// ---------------------------------------------------------------------------

export function listBusinessParties(
  query?: string,
  categoryOrOptions?: string | GuardedRequestOptions,
  maybeOptions?: GuardedRequestOptions
) {
  const category = typeof categoryOrOptions === "string" ? categoryOrOptions : undefined;
  const options = typeof categoryOrOptions === "string" ? maybeOptions : categoryOrOptions;
  const params = new URLSearchParams();
  if (query) params.set("query", query);
  if (category) params.set("category", category);
  const qs = params.toString() ? `?${params.toString()}` : "";
  return readJson<unknown[]>(`/business-parties${qs}`, false, undefined, options);
}

export async function getBusinessPartyCreateCapability() {
  const response = await apiFetch("/business-parties/create-capability", {
    retryUnauthorized: false
  });
  await ensureOk(response, "读取失败");
  return response.json() as Promise<{ availableActions: string[] }>;
}

export interface CreateBusinessPartyPayload {
  name: string;
  unifiedSocialCreditCode?: string;
  attachments?: unknown[];
  [key: string]: unknown;
}

export function getBusinessParty(partyId: string, options?: GuardedRequestOptions) {
  return readJson<unknown>(`/business-parties/${encodeURIComponent(partyId)}`, false, undefined, options);
}

export function createBusinessPartyVersion(partyId: string, body: CreateBusinessPartyPayload & { expectedVersionNo: number }) {
  return postJson<unknown>(`/business-parties/${partyId}/versions`, body);
}

export function getBusinessPartyMaintenanceCapability(partyId: string) {
  return readJson<{ availableActions: string[]; definition: BusinessEntrySceneDefinition }>(
    `/business-parties/${encodeURIComponent(partyId)}/maintenance-capability`
  );
}

export function updateBusinessPartyStatus(partyId: string, isActive: boolean) {
  return postJson<{ id: string; status: string }>(
    `/business-parties/${encodeURIComponent(partyId)}/status`, { isActive }
  );
}

// ---------------------------------------------------------------------------
// Contract number rules (GET/POST /contract-number-rules)
// ---------------------------------------------------------------------------

export function listContractNumberRules() {
  return readJson<unknown[]>("/contract-number-rules");
}

export interface CreateContractNumberRulePayload {
  name: string;
  pattern: string;
  contractTypeKey?: string;
  sequenceWidth?: number;
  [key: string]: unknown;
}

// ---------------------------------------------------------------------------
// Templates and template versions
// ---------------------------------------------------------------------------

export interface ContractTemplateUsagePreview {
  fields: Array<{
    label: string;
    type: "text" | "long_text" | "number" | "money" | "date" | "single_select" | "multi_select" | "boolean";
    required: boolean;
    group?: string;
    conditional: boolean;
  }>;
  bills: Array<{
    name: string;
    amountRole: "included" | "reference" | "non_priced" | "provisional";
    pricingMode: "tax_inclusive" | "tax_exclusive";
    columns: Array<{
      label: string;
      type: "text" | "number" | "boolean";
      required: boolean;
    }>;
  }>;
  clauses: Array<{ title: string; required: boolean }>;
  attachments: Array<{ name: string; required: boolean; mustBeValid: boolean }>;
  validations: Array<{ level: "block" | "warning"; message: string }>;
}

export interface PublishedContractTemplateReadModel {
  id: string;
  code?: string;
  businessCode?: string | null;
  name: string;
  status: "published";
  contractTypeKey: string;
  versionId: string;
  versionNo: number;
  usagePreview: ContractTemplateUsagePreview;
}

export function listPublishedContractTemplates(contractTypeKey?: string) {
  const qs = contractTypeKey ? `?contractTypeKey=${encodeURIComponent(contractTypeKey)}` : "";
  return readJson<PublishedContractTemplateReadModel[]>(`/contract-templates${qs}`);
}

export interface ContractTemplateSchemaPayload {
  fields: unknown[];
  bills: unknown[];
  clauses: unknown[];
  attachments: unknown[];
  validations: unknown[];
}

export type ContractTemplateVersionStatus =
  | "draft"
  | "submitted"
  | "published"
  | "stopped"
  | "revoked"
  | "discarded";

export interface ContractTemplateVersionReadModel {
  id: string;
  templateId: string;
  versionNo: number;
  status: ContractTemplateVersionStatus;
  schema: ContractTemplateSchemaPayload;
  submittedByUserId?: string | null;
  publishedByUserId?: string | null;
  publishedAt?: string | null;
  stoppedAt?: string | null;
  revokedAt?: string | null;
  changeSummary?: string | null;
  createdAt?: string;
  updatedAt?: string;
  discardedAt?: string | null;
  discardedByUserId?: string | null;
  discardReason?: string | null;
  availableActions?: DetailActionReadModel[];
  blockedReasons?: string[];
}

export interface ContractTemplateDetailReadModel {
  template: {
    id: string;
    code: string;
    businessCode?: string | null;
    name: string;
    contractTypeKey: string;
    status: string;
    createdByUserId?: string;
    createdAt?: string;
    updatedAt?: string;
  };
  versions: ContractTemplateVersionReadModel[];
}

export function getContractTemplate(templateId: string, includeHistory = false) {
  const query = includeHistory ? "?includeHistory=true" : "";
  return readJson<ContractTemplateDetailReadModel>(`/contract-templates/${templateId}${query}`);
}

export interface CreateContractTemplatePayload {
  code: string;
  businessCode: string;
  name: string;
  contractTypeKey: string;
  schema: ContractTemplateSchemaPayload;
}

export interface UpdateContractTemplateVersionPayload {
  schema: ContractTemplateSchemaPayload;
  changeSummary?: string;
}

export interface CreateLayoutTemplatePayload {
  name: string;
  contractTypeKey: string;
  docxFileId: string;
  placeholderSchema: unknown;
}

export interface LayoutTemplatePreviewReadModel {
  id: string;
  status: "queued" | "processing" | "succeeded" | "failed" | "stale";
  sourceRevision: number;
  previewPdfFileId?: string | null;
  errorMessage?: string | null;
}

export interface LayoutTemplateVersionReadModel {
  id: string;
  layoutTemplateId: string;
  versionNo: number;
  status: ContractTemplateVersionStatus;
  docxFileId: string;
  placeholderSchema: Record<string, unknown>;
  draftRevision: number;
  inspectionReport?: Record<string, unknown> | null;
  inspectionRevision?: number | null;
  previewPdfFileId?: string | null;
  latestPreview?: LayoutTemplatePreviewReadModel | null;
  createdAt?: string;
  updatedAt?: string;
  discardedAt?: string | null;
  discardedByUserId?: string | null;
  discardReason?: string | null;
  availableActions?: DetailActionReadModel[];
  blockedReasons?: string[];
}

export interface LayoutTemplateDetailReadModel {
  template: {
    id: string;
    name: string;
    contractTypeKey: string;
  };
  versions: LayoutTemplateVersionReadModel[];
}

export interface CreateLayoutTemplateReadModel {
  template: LayoutTemplateDetailReadModel["template"];
  version: LayoutTemplateVersionReadModel;
}

export function createLayoutTemplate(body: CreateLayoutTemplatePayload) {
  return postJson<CreateLayoutTemplateReadModel>("/contract-layout-templates", body);
}

export function getLayoutTemplate(templateId: string, includeHistory = false) {
  const query = includeHistory ? "?includeHistory=true" : "";
  return readJson<LayoutTemplateDetailReadModel>(`/contract-layout-templates/${templateId}${query}`);
}

export function updateLayoutTemplateVersion(
  versionId: string,
  body: {
    expectedRevision: number;
    docxFileId?: string;
    placeholderSchema?: Record<string, unknown>;
  }
) {
  return patchJson<LayoutTemplateVersionReadModel>(
    `/contract-layout-template-versions/${versionId}`,
    body
  );
}

export function inspectLayoutTemplateVersion(versionId: string) {
  return postJson<Record<string, unknown> & { sourceRevision: number }>(
    `/contract-layout-template-versions/${versionId}/inspection`
  );
}

export function queueLayoutTemplatePreview(versionId: string, sampleData: unknown) {
  return postJson<LayoutTemplatePreviewReadModel>(
    `/contract-layout-template-versions/${versionId}/preview-generation`,
    sampleData
  );
}

export function getLatestLayoutTemplatePreview(versionId: string) {
  return readJson<LayoutTemplatePreviewReadModel | null>(
    `/contract-layout-template-versions/${versionId}/preview-generation`
  );
}

export function submitLayoutTemplateVersion(versionId: string) {
  return postJson<unknown>(`/contract-layout-template-versions/${versionId}/submission`);
}

export function publishLayoutTemplateVersion(
  versionId: string,
  body: { changeSummary: string }
) {
  return postJson<unknown>(
    `/contract-layout-template-versions/${versionId}/publication`,
    body
  );
}

export function cloneLayoutTemplateVersion(versionId: string) {
  return postJson<LayoutTemplateVersionReadModel>(
    `/contract-layout-template-versions/${versionId}/clone`
  );
}

export function stopLayoutTemplateVersion(versionId: string) {
  return postJson<unknown>(`/contract-layout-template-versions/${versionId}/stop`);
}

export interface PublishedStandardClause {
  standardClauseVersionId: string;
  versionId: string;
  versionNo: number;
  title: string;
  content: unknown;
  clauseId: string;
  code: string;
  name: string;
  category: string;
}

export interface StandardClauseVersionReadModel {
  id: string;
  clauseId: string;
  versionNo: number;
  status: ContractTemplateVersionStatus;
  title: string;
  content: unknown;
  createdAt: string;
  updatedAt: string;
  discardedAt?: string | null;
  discardedByUserId?: string | null;
  discardReason?: string | null;
  availableActions: DetailActionReadModel[];
  blockedReasons: string[];
}

export interface StandardClauseHistoryReadModel {
  id: string;
  code: string;
  category: string;
  name: string;
  versions: StandardClauseVersionReadModel[];
}

export function listPublishedStandardClauses(category?: string) {
  const qs = category ? `?category=${encodeURIComponent(category)}` : "";
  return readJson<PublishedStandardClause[]>(`/standard-clauses${qs}`);
}

export interface CreateStandardClausePayload {
  code: string;
  category: string;
  name: string;
  title: string;
  content: unknown;
}

// ---------------------------------------------------------------------------
// Contract bill rows
// ---------------------------------------------------------------------------

export interface SaveBillRowPayload {
  expectedBillRevision: number;
  itemCode?: string;
  itemName?: string;
  specification?: string;
  unit?: string;
  quantity?: string;
  unitPrice?: string;
  taxRatePercent?: string;
  taxRateSource?: "version_default" | "row_override";
  isProvisional?: boolean;
  settlementBasis?: string;
  customData?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface DeleteBillRowPayload {
  expectedBillRevision: number;
}

export interface CancelContractBillRemainderPayload {
  expectedBillRevision: number;
  expectedDraftRevision: number;
  expectedOccupancyToken: string;
  reason: string;
}

export interface ReorderBillRowsPayload {
  expectedBillRevision: number;
  rowKeys: string[];
}

/** Core row field name or the exact key of a template-defined custom column. */
export type ContractBillRowValidationField = string;

export interface ContractBillRowValidationError {
  clientRowKey: string;
  field: ContractBillRowValidationField;
  message: string;
}

export interface ContractBillCandidateRowInput {
  clientRowKey: string;
  rowKey?: string;
  sortOrder: number;
  itemCode?: string;
  itemName: string;
  specification?: string;
  unit: string;
  quantity?: string;
  unitPrice: string;
  taxRatePercent?: string;
  taxRateSource?: "version_default" | "row_override";
  isProvisional?: boolean;
  settlementBasis?: string;
  customData: Record<string, unknown>;
}

export interface ReplaceContractBillRowsInput {
  expectedBillRevision: number;
  idempotencyKey: string;
  rows: ContractBillCandidateRowInput[];
}

/** The post-save bill projection returned by the batch endpoint. */
export interface ContractBillBatchSaveBillReadModel {
  id: string;
  contractVersionId: string;
  billKey: string;
  name: string;
  amountRole: string;
  pricingMode: string;
  quantityScale: number;
  unitPriceScale: number;
  schemaSnapshot: Record<string, unknown>;
  sourceExcelFileId: string | null;
  revision: number;
  taxInclusiveAmountCents: string;
  taxExclusiveAmountCents: string;
  taxAmountCents: string;
  createdAt: string;
  updatedAt: string;
}

/** A fully authoritative bill-row projection used to rebuild local candidates. */
export interface ContractBillBatchSaveRowReadModel {
  id: string;
  contractBillId: string;
  rowKey: string;
  sortOrder: number;
  itemCode: string | null;
  itemName: string;
  specification: string | null;
  unit: string;
  quantity: string | null;
  unitPrice: string | null;
  taxRate: string | null;
  taxRateSource: string;
  pricingFactStatus: string;
  precisionPolicy: string;
  taxInclusiveAmountCents: string | null;
  taxExclusiveAmountCents: string | null;
  taxAmountCents: string | null;
  taxExclusiveUnitPrice: string | null;
  isProvisional: boolean;
  settlementBasis: string | null;
  customData: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface ReplaceContractBillRowsReadModel {
  bill: ContractBillBatchSaveBillReadModel | null;
  rows: ContractBillBatchSaveRowReadModel[];
}

export interface ContractDraftBillExcelImportPreview {
  sourceColumns?: Array<{ key: string; label: string; column: string }>;
  sourceRows?: Array<{ sheet: string; row: number; values: Record<string, string> }>;
  billKey: string;
  targetBillRevision: number;
  rows: ContractBillCandidateRowInput[];
  added: number;
  skipped: number;
  beforeAmountCents: string;
  afterAmountCents: string;
  errors: Array<{
    sheet: string;
    row: number;
    column: string;
    message: string;
  }>;
}

export interface QueueContractDocumentPayload {
  layoutTemplateVersionId: string;
  purpose?: string;
  attachmentFileIds?: string[];
  [key: string]: unknown;
}

export interface ContractGeneratedSubmissionDocument {
  [key: string]: unknown;
  id: string;
  contractVersionId: string;
  status: string;
  sourceRevision: number;
  layoutTemplateVersionId: string;
  documentContentRevision: number | null;
  documentContentFingerprint: string | null;
  docxFileId: string | null;
  pdfFileId: string | null;
  inputSnapshot: { layoutSourceMapping?: { sourceSha256?: string }; mechanicalContactLayoutVersion?: "mechanical-contact-layout-v1" | "mechanical-contact-layout-v2" };
}

export type ContractHtmlTemplateKey = "material_purchase" | "equipment_rental" | "labor_subcontract" | "professional_subcontract" | "generic" | "change_supplement";

export interface ContractRichTemplateContent {
  title: string;
  introduction: string;
  clauses: [string, string][];
  signatureNote: string;
}

export interface ContractRichTemplateDefinition {
  key: ContractHtmlTemplateKey;
  builtInTitle: string;
  revision: number;
  customized: boolean;
  content: ContractRichTemplateContent;
}

const richTemplatesPath = "/contract-rich-templates";

export function listContractRichTemplates() {
  return readJson<ContractRichTemplateDefinition[]>(richTemplatesPath);
}

export function getContractRichTemplateEditCapability() {
  return readJson<{ canEdit: boolean }>(`${richTemplatesPath}?capability=edit`);
}

export function publishContractRichTemplate(key: ContractHtmlTemplateKey, expectedRevision: number, content: ContractRichTemplateContent) {
  return putJson<ContractRichTemplateDefinition>(`${richTemplatesPath}/${key}`, { expectedRevision, content });
}

export function resetContractRichTemplate(key: ContractHtmlTemplateKey, expectedRevision: number) {
  return postJson<ContractRichTemplateDefinition>(`${richTemplatesPath}/${key}/reset`, { expectedRevision });
}

export async function previewContractRichTemplate(key: ContractHtmlTemplateKey, content: ContractRichTemplateContent) {
  const response = await apiFetch(`${richTemplatesPath}/${key}/preview-pdf`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ content })
  });
  await ensureOk(response, "生成合同正文样张失败");
  if (!/^application\/pdf(?:\s*;|$)/iu.test(response.headers.get("Content-Type") ?? "")) {
    throw new Error("合同正文样张文件格式不正确，请重试");
  }
  return response.blob();
}

export interface ContractRichBodyDocument {
  schemaVersion: 1;
  templateKey: ContractHtmlTemplateKey;
  title: string;
  html: string;
  plainTextExcerpt: string;
  sourceFormSha256: string;
  contentSha256: string;
  revision: number;
  pdfFileId: string | null;
  pdfSha256: string | null;
  pdfFileName: string | null;
  pdfSizeBytes: number | null;
  generatedAt: string;
  updatedAt: string;
  updatedByUserId: string;
}

export interface ContractRichBodyRead {
  document: ContractRichBodyDocument | null;
  formChangedSinceGenerate: boolean;
  recommendedTemplateKey: ContractHtmlTemplateKey;
  canEdit: boolean;
  contractStatus: string;
}

export interface ContractRichBodyPdf {
  pdfFileId: string;
  pdfSha256: string;
  fileName: string;
  sizeBytes: number;
  revision: number;
  contentSha256: string;
}

export { readRichBodyPdf as fetchContractRichBodyPdfBlob } from "./simple-contract-workbench.api";

export async function fetchContractCounterpartyScan(contractVersionId: string, fileId: string) {
  const response = await apiFetch(`/contract-drafts/${encodeURIComponent(contractVersionId)}/rich-body/counterparty-scans/${encodeURIComponent(fileId)}`);
  await ensureOk(response, "读取乙方盖章回传件失败");
  if (!/^(application\/pdf|image\/(jpeg|png|webp))(?:;|$)/iu.test(response.headers.get("Content-Type") ?? "")) {
    throw new Error("乙方盖章回传件格式不正确，请核对文件");
  }
  return response.blob();
}

export interface WorkCompletionEntry {
  id: string;
  status: string;
  work: string;
  amountYuan: string;
  exceedsContractAmount: boolean;
  approvalInstanceId: string | null;
  canSubmit: boolean;
  canRevise: boolean;
  canWithdrawApproval?: boolean;
  rejectionReason: string | null;
  duties: { index: number; name: string; selfReview: boolean; canReview: boolean }[];
}
