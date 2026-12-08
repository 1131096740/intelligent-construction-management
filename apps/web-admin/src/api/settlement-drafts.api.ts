import { apiFetch } from "./api-fetch";
import { formatApiErrorMessage } from "./error-message";
import type { BusinessEntrySceneDefinition, DetailActionReadModel } from "@jiangkong/shared-domain";
export const SETTLEMENT_FIELD_REVIEWER_ROLE_KEYS = [
  "material_staff",
  "engineering_foreman",
  "engineering_tech"
] as const;

export type SettlementFieldReviewerRoleKey =
  (typeof SETTLEMENT_FIELD_REVIEWER_ROLE_KEYS)[number];

export interface SettlementLineDraftPayload {
  sourceType: "contract_bill_row" | "visa_change" | "manual_adjustment";
  adjustmentKind?: "ordinary" | "retrospective_price_difference" | "over_settlement_offset";
  lineKey?: string;
  contractBillRowId?: string;
  sourceItemType?: string;
  occurredOn?: string;
  name?: string;
  description?: string;
  unit?: string;
  quantity?: string;
  unitPriceCents?: string;
  amountCents?: string;
  pricingBasis?: string;
  overageReason?: string;
  relatedSettlementLineId?: string;
  reason?: string;
  remark?: string;
  sortOrder?: number;
}

export interface SaveSettlementDraftPayload {
  contractVersionId: string;
  settlementTemplateVersionId: string;
  code: string;
  periodLabel: string;
  isFinal?: boolean;
  finalDeclarationAccepted?: boolean;
  fieldReviewerUserId?: string;
  fieldReviewerRoleKey?: SettlementFieldReviewerRoleKey;
  settlementLines: SettlementLineDraftPayload[];
  expectedRevision?: number;
}

export interface SettlementDraftReadModel {
  id: string;
  projectId: string;
  contractId: string;
  contractVersionId: string;
  paymentTermsVersionId: string;
  settlementTemplateVersionId: string | null;
  code: string;
  periodLabel: string;
  isFinal: boolean;
  finalCumulativeAmountCents: string | null;
  finalDeclarationVersion: number | null;
  finalDeclarationSnapshot: { accepted?: boolean; statement?: string } | null;
  governanceVersion: number | null;
  fieldReviewerUserId: string | null;
  fieldReviewerRoleKey: SettlementFieldReviewerRoleKey | null;
  finalScopeCompleted: boolean | null;
  finalPriorSettlementsIncluded: boolean | null;
  finalNoOutstandingSettlements: boolean | null;
  finalWithinContractCap: boolean | null;
  finalNoFurtherOrdinarySettlements: boolean | null;
  lines: SettlementLineDraftPayload[];
  revision: number;
  status: "draft" | "submitted" | "abandoned";
  ownerUserId: string;
  submittedSettlementId: string | null;
  submittedAt: string | null;
  abandonedAt?: string | null;
  abandonedByUserId?: string | null;
  abandonReason?: string | null;
  lifecycleKind?: "pristine_draft" | "approval_draft" | "formal_record";
  lifecycleBlockers?: string[];
  availableActions?: DetailActionReadModel[];
  blockedReasons?: string[];
  createdAt: string;
  updatedAt: string;
  submissionBlockingReason: string | null;
  /** Present on the draft detail endpoint; create/update/list responses remain scalar-only. */
  documents?: SettlementDraftDocumentsReadModel;
  /** Same fixed draft facts that are frozen by the original approval submission. */
  businessEntry?: {
    definition: BusinessEntrySceneDefinition;
    values: Record<string, unknown>;
  };
}

export interface SettlementFinalPreparationReadModel {
  isFinal: boolean;
  checks: Array<{
    key: string;
    label: string;
    status: "ready" | "action_required" | "blocking";
    message: string;
    amountCents?: string;
  }>;
}

export interface SettlementLineAttachmentReadModel {
  id: string;
  lineKey: string;
  fileId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  purpose: string;
  status: "active" | "invalidated";
  createdAt: string;
}

export interface SettlementLineAttachmentMutationReadModel {
  revision: number;
  idempotent?: boolean;
}

export type SettlementProjectAction =
  | "save_draft"
  | "copy_abandoned_draft"
  | "submit_draft"
  | "preview_lines"
  | "preview_import"
  | "apply_import"
  | "generate_frozen_document"
  | "link_counterparty_signed_document"
  | "attach_line_file"
  | "invalidate_line_attachment"
  | "upload_settlement_file";

export interface SettlementProjectCapabilityReadModel {
  projectId: string;
  availableActions: SettlementProjectAction[];
}

export interface SettlementUploadedPrivateFileReadModel {
  id: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
}

export interface AbandonSettlementDraftPayload {
  expectedRevision: number;
  action: "delete_pristine_draft" | "abandon_application";
  reason?: string;
}

export interface AbandonSettlementDraftReadModel {
  draftId: string;
  status: "abandoned" | "deleted";
  action: "delete_pristine_draft" | "abandon_application";
  abandonedAt?: string;
  releasedFinalSettlementOccupancy?: boolean;
  idempotent: boolean;
}

export interface SubmittedSettlementReadModel {
  id: string;
  code: string;
}

export type SettlementSignedDocumentPurpose =
  | "frozen_counterparty_copy"
  | "counterparty_signed_original"
  | "final_internal_signed_copy";

export type SettlementSignedDocumentStatus =
  | "active"
  | "superseded"
  | "invalidated";

export type SettlementSignedDocumentGenerationStatus =
  | "not_applicable"
  | "pending"
  | "generating"
  | "completed"
  | "failed";

export interface SettlementSignedDocumentRecordReadModel {
  id: string;
  settlementDraftId: string | null;
  settlementId: string | null;
  purpose: SettlementSignedDocumentPurpose;
  fileId: string;
  contentSha256: string;
  pageCount: number;
  sourceRevision: number;
  businessSnapshotToken: string;
  status: SettlementSignedDocumentStatus;
  generationStatus: SettlementSignedDocumentGenerationStatus;
  createdAt: string;
  updatedAt: string;
}

export interface SettlementCounterpartySignedDeclaration {
  pageOrderMatchesFrozenDocument: boolean;
  counterpartySignedAndDated: boolean;
  everyPageStamped: boolean;
  crossPageSealCompleted: boolean;
  pdfInspection?: {
    version: 1;
    frozenPageCount: number;
    originalPageCount: number;
    hasDifferences: boolean;
    differences: Array<"page_count" | "orientation" | "dimensions" | "rotation">;
  };
}

export interface SettlementDraftDocumentReadModel {
  id: string;
  fileId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  pageCount: number;
  sourceRevision: number;
  status: SettlementSignedDocumentStatus;
  generationStatus: SettlementSignedDocumentGenerationStatus;
  declaration: SettlementCounterpartySignedDeclaration | null;
  createdAt: string;
}

export interface SettlementDraftDocumentsReadModel {
  frozenDocument: SettlementDraftDocumentReadModel | null;
  counterpartySignedOriginal: SettlementDraftDocumentReadModel | null;
}

export interface LinkSettlementCounterpartySignedDocumentPayload {
  expectedRevision: number;
  frozenDocumentId: string;
  uploadedFileId: string;
  declaration: SettlementCounterpartySignedDeclaration;
}

export function listSettlementDraftRecords(projectId: string) {
  return requestDraft<SettlementDraftReadModel[]>(
    draftCollectionPath(projectId),
    { method: "GET" },
    "读取结算草稿失败"
  );
}

export function fetchSettlementDraftRecord(projectId: string, draftId: string) {
  return requestDraft<SettlementDraftReadModel>(
    draftItemPath(projectId, draftId),
    { method: "GET" },
    "读取结算草稿失败"
  );
}

export function fetchSettlementFinalPreparation(projectId: string, draftId: string) {
  return requestDraft<SettlementFinalPreparationReadModel>(
    `${draftItemPath(projectId, draftId)}/final-preparation`,
    { method: "GET" },
    "读取最终结算准备情况失败"
  );
}

export function listSettlementDraftLineAttachments(projectId: string, draftId: string) {
  return requestDraft<SettlementLineAttachmentReadModel[]>(
    `${draftItemPath(projectId, draftId)}/line-attachments`,
    { method: "GET" },
    "读取结算明细附件失败"
  );
}

export function fetchSettlementProjectCapability(projectId: string) {
  return requestDraft<SettlementProjectCapabilityReadModel>(
    `${draftCollectionPath(projectId)}/capability`,
    { method: "GET" },
    "读取结算项目操作权限失败"
  );
}

async function requestDraft<T>(
  path: string,
  init: RequestInit,
  fallback: string
): Promise<T> {
  const response = await apiFetch(path, init);
  if (!response.ok) {
    let message = `${fallback}：${response.status}`;
    try {
      const data = (await response.clone().json()) as { message?: unknown };
      const detail = Array.isArray(data.message)
        ? data.message.filter((item): item is string => typeof item === "string").join("；")
        : typeof data.message === "string"
          ? data.message
          : "";
      message = formatApiErrorMessage(detail, response.status, fallback);
    } catch {
      // 非 JSON 响应保留中文状态码兜底。
    }
    throw new Error(message);
  }
  return response.json() as Promise<T>;
}

function draftCollectionPath(projectId: string) {
  return `/projects/${encodeURIComponent(projectId)}/settlement-drafts`;
}

function draftItemPath(projectId: string, draftId: string) {
  return `${draftCollectionPath(projectId)}/${encodeURIComponent(draftId)}`;
}
