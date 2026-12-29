import type { NotionBillDocument } from "@jiangkong/shared-domain";
import { apiFetch } from "./api-fetch";
import { extractApiErrorMessage, extractResponseRequestId } from "./error-message";
import type { SimpleContractFile, SimpleContractForm } from "./simple-contract-workbench.api";

export type SimpleTakeoverStatus =
  | "draft"
  | "pending_cashier"
  | "pending_finance_review"
  | "pending_finance"
  | "pending_review"
  | "needs_supplement"
  | "returned"
  | "confirmed"
  | "voided"
  | "abandoned";

export type SimpleTakeoverWithdrawStage = "applicant" | "cashier" | "finance_director";

export interface SimpleTakeoverListItem {
  takeoverId: string;
  contractId: string;
  contractVersionId: string;
  projectId: string;
  projectName: string;
  contractNo: string;
  contractName: string;
  contractTypeKey: string;
  contractRelationship?: "in_ledger" | "affiliate" | "upward";
  partyAName?: string;
  counterparty: string;
  amountNature?: "fixed" | "uncapped";
  amountYuan: number | null;
  historicalSettledYuan: number;
  historicalPaidYuan: number;
  signedScanCount: number;
  takeoverStatus: SimpleTakeoverStatus;
  reviewComment: string | null;
  abandonReason?: string | null;
  abandonedAt?: string | null;
  createdByName: string;
  cashierFilledByName?: string | null;
  cashierFilledAt?: string | null;
  financeReviewedByName?: string | null;
  financeReviewedAt?: string | null;
  canEdit: boolean;
  canDeleteDraft?: boolean;
  canAbandon?: boolean;
  canCashierFill?: boolean;
  canFinanceReview: boolean;
  canContractReview?: boolean;
  canReview: boolean;
  canWithdraw?: boolean;
  withdrawStage?: SimpleTakeoverWithdrawStage | null;
  pendingOpeningPaidCorrectionCount?: number;
  canReviewOpeningPaidCorrection?: boolean;
  currentHandlerNames?: string[];
  currentHandlerMode?: "single" | "any" | "all";
  currentHandlerSubtitle?: string | null;
  myApprovalTurnState?: "current" | "upcoming" | "none" | null;
  nodesAheadCount?: number | null;
  myUpcomingNodeName?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SimpleTakeoverSnapshot {
  takeover: {
    id: string;
    projectId: string;
    projectName: string;
    contractId: string;
    contractVersionId: string;
    takeoverStatus: SimpleTakeoverStatus;
    reviewComment: string | null;
    abandonReason?: string | null;
    abandonedAt?: string | null;
    historicalSettledYuan: number;
    historicalPaidYuan: number;
    cashierFilledByName?: string | null;
    cashierFilledAt?: string | null;
    cashierNote?: string | null;
    financeReviewedByName?: string | null;
    financeReviewedAt?: string | null;
    financeReviewNote?: string | null;
    financeConfirmedByName: string | null;
    financeConfirmedAt: string | null;
    historicalInitialSettlementId: string | null;
    submittedAt: string | null;
    confirmedAt: string | null;
    createdAt: string;
    updatedAt: string;
  };
  contract: {
    id: string;
    code: string | null;
    temporaryCode: string | null;
    name: string;
    contractTypeKey: string | null;
    counterparty: string;
    companyEntityName: string | null;
    source: string;
  };
  version: {
    id: string;
    versionNo: number;
    status: string;
    draftRevision: number;
    amountCents: string;
    amountYuan: string | null;
    effectiveAt: string | null;
    taxFactsFrozenAt: string | null;
  };
  form: SimpleContractForm;
  notionBill: NotionBillDocument;
  signedScans: SimpleContractFile[];
  canEdit: boolean;
  canDeleteDraft?: boolean;
  canAbandon?: boolean;
  canCashierFill?: boolean;
  canFinanceReview: boolean;
  canContractReview?: boolean;
  canReview: boolean;
  canWithdraw?: boolean;
  withdrawStage?: SimpleTakeoverWithdrawStage | null;
  pendingOpeningPaidCorrectionCount?: number;
  canSubmitOpeningPaidCorrection?: boolean;
  canReviewOpeningPaidCorrection?: boolean;
  requiresFinanceSelfReview?: boolean;
  requiresReviewSelfReview?: boolean;
  readiness: {
    canSaveDraft: boolean;
    canExportBill: boolean;
    hasCoreFields: boolean;
    hasSignedScans: boolean;
    canSubmitReview: boolean;
    missingForReview: string[];
  };
}

class SimpleTakeoverApiError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SimpleTakeoverApiError";
  }
}

async function readError(response: Response, fallback: string) {
  const payload = await response.json().catch(() => null);
  const requestId = extractResponseRequestId(response.headers, payload);
  return extractApiErrorMessage(payload, response.status, fallback, requestId);
}

async function json<T>(response: Response, fallback: string): Promise<T> {
  if (!response.ok) throw new SimpleTakeoverApiError(await readError(response, fallback));
  return (await response.json()) as T;
}

async function blob(response: Response, fallback: string): Promise<Blob> {
  if (!response.ok) throw new SimpleTakeoverApiError(await readError(response, fallback));
  return response.blob();
}

const enc = encodeURIComponent;

export interface SimpleTakeoverProjectParties {
  projectId: string;
  constructionEnterprise: {
    businessPartyId: string;
    name: string;
    creditCode: string | null;
  } | null;
  participatingCompanies: Array<{
    companyEntityId: string;
    companyName: string;
    companyCreditCode: string | null;
    effectiveFrom: string;
    status: "active" | "scheduled_inactive";
  }>;
}

export async function fetchSimpleTakeoverProjectParties(projectId: string) {
  return json<SimpleTakeoverProjectParties>(
    await apiFetch(`/contract-takeovers/simple/project-parties?projectId=${enc(projectId)}`),
    "读取项目签约主体失败"
  );
}

export async function listSimpleTakeovers(filters: { projectId?: string; status?: string } = {}) {
  const query = new URLSearchParams();
  if (filters.projectId) query.set("projectId", filters.projectId);
  if (filters.status) query.set("status", filters.status);
  const suffix = query.toString() ? `?${query.toString()}` : "";
  return json<SimpleTakeoverListItem[]>(
    await apiFetch(`/contract-takeovers/simple${suffix}`),
    "读取历史合同接管列表失败"
  );
}

export async function createSimpleTakeover(payload: {
  projectId: string;
  form: Partial<SimpleContractForm>;
  notionBill?: NotionBillDocument;
  historicalSettledYuan?: number;
  historicalPaidYuan?: number;
}) {
  return json<SimpleTakeoverSnapshot>(
    await apiFetch("/contract-takeovers/simple", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    }),
    "创建历史合同接管草稿失败"
  );
}

export async function fetchSimpleTakeover(takeoverId: string) {
  return json<SimpleTakeoverSnapshot>(
    await apiFetch(`/contract-takeovers/simple/${enc(takeoverId)}`),
    "读取历史合同接管详情失败"
  );
}

export async function saveSimpleTakeover(
  takeoverId: string,
  payload: {
    projectId?: string;
    form: SimpleContractForm;
    notionBill: NotionBillDocument;
    historicalSettledYuan: number;
    historicalPaidYuan: number;
  }
) {
  return json<SimpleTakeoverSnapshot>(
    await apiFetch(`/contract-takeovers/simple/${enc(takeoverId)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    }),
    "保存历史合同接管草稿失败"
  );
}

export async function uploadSimpleTakeoverSignedScan(takeoverId: string, file: File) {
  const body = new FormData();
  body.append("file", file);
  return json<{
    file: SimpleContractFile;
    signedScans: SimpleContractFile[];
    readiness: SimpleTakeoverSnapshot["readiness"];
  }>(
    await apiFetch(`/contract-takeovers/simple/${enc(takeoverId)}/files`, {
      method: "POST",
      body
    }),
    "上传已签合同扫描件失败"
  );
}

export async function removeSimpleTakeoverSignedScan(takeoverId: string, fileId: string) {
  return json<{
    signedScans: SimpleContractFile[];
    readiness: SimpleTakeoverSnapshot["readiness"];
  }>(
    await apiFetch(`/contract-takeovers/simple/${enc(takeoverId)}/files/${enc(fileId)}`, {
      method: "DELETE"
    }),
    "删除已签合同扫描件失败"
  );
}

export async function fetchSimpleTakeoverSignedScanBlob(takeoverId: string, fileId: string, download = false) {
  return blob(
    await apiFetch(
      `/contract-takeovers/simple/${enc(takeoverId)}/files/${enc(fileId)}${download ? "?download=1" : ""}`
    ),
    "读取已签合同扫描件失败"
  );
}

export async function importSimpleTakeoverBill(takeoverId: string, file: File) {
  const body = new FormData();
  body.append("file", file);
  return json<{ notionBill: NotionBillDocument }>(
    await apiFetch(`/contract-takeovers/simple/${enc(takeoverId)}/bill/import-xlsx`, {
      method: "POST",
      body
    }),
    "导入历史合同清单失败"
  );
}

export async function exportSimpleTakeoverBill(takeoverId: string, notionBill: NotionBillDocument, contractName: string) {
  return blob(
    await apiFetch(`/contract-takeovers/simple/${enc(takeoverId)}/bill/export-xlsx`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ notionBill, contractName })
    }),
    "导出历史合同清单失败"
  );
}

export async function submitSimpleTakeoverReview(takeoverId: string) {
  return json<SimpleTakeoverSnapshot>(
    await apiFetch(`/contract-takeovers/simple/${enc(takeoverId)}/submit-review`, {
      method: "POST"
    }),
    "推送财务核对失败"
  );
}

export type SimpleTakeoverReturnTarget = "applicant" | "cashier";

export async function submitSimpleTakeoverCashier(
  takeoverId: string,
  payload: {
    historicalPaidYuan: number;
    note?: string;
    password?: string;
    confirmationPassword?: string;
  }
) {
  const pwd = payload.password ?? payload.confirmationPassword;
  return json<SimpleTakeoverSnapshot>(
    await apiFetch(`/contract-takeovers/simple/${enc(takeoverId)}/cashier-submit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        historicalPaidYuan: payload.historicalPaidYuan,
        ...(payload.note?.trim() ? { note: payload.note.trim() } : {}),
        ...(pwd ? { password: pwd, confirmationPassword: pwd } : {})
      })
    }),
    "出纳提交期初已付金额失败"
  );
}

export async function rejectSimpleTakeoverCashier(takeoverId: string, reason: string) {
  return json<SimpleTakeoverSnapshot>(
    await apiFetch(`/contract-takeovers/simple/${enc(takeoverId)}/cashier-reject`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason })
    }),
    "出纳退回合同员失败"
  );
}

export async function confirmSimpleTakeoverFinance(
  takeoverId: string,
  payload: {
    note?: string;
    password?: string;
    confirmationPassword?: string;
    selfReviewReason?: string;
    historicalSettledYuan?: number;
    historicalPaidYuan?: number;
    historicalInvoicedYuan?: string | number | null;
  }
) {
  const pwd = payload.password ?? payload.confirmationPassword;
  return json<SimpleTakeoverSnapshot>(
    await apiFetch(`/contract-takeovers/simple/${enc(takeoverId)}/finance-confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...(payload.note?.trim() ? { note: payload.note.trim() } : {}),
        ...(pwd ? { password: pwd, confirmationPassword: pwd } : {}),
        ...(payload.selfReviewReason ? { selfReviewReason: payload.selfReviewReason } : {}),
        ...(payload.historicalSettledYuan !== undefined ? { historicalSettledYuan: payload.historicalSettledYuan } : {}),
        ...(payload.historicalPaidYuan !== undefined ? { historicalPaidYuan: payload.historicalPaidYuan } : {}),
        ...(payload.historicalInvoicedYuan !== undefined &&
        payload.historicalInvoicedYuan !== null &&
        String(payload.historicalInvoicedYuan).trim() !== ""
          ? { historicalInvoicedYuan: payload.historicalInvoicedYuan }
          : {})
      })
    }),
    "财务主管复核确认期初金额失败"
  );
}

export async function rejectSimpleTakeoverFinance(
  takeoverId: string,
  reason: string,
  returnTarget: SimpleTakeoverReturnTarget = "cashier"
) {
  return json<SimpleTakeoverSnapshot>(
    await apiFetch(`/contract-takeovers/simple/${enc(takeoverId)}/finance-reject`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason, returnTarget })
    }),
    "财务主管退回修改失败"
  );
}

export async function rejectSimpleTakeoverReview(
  takeoverId: string,
  reason: string,
  returnTarget: SimpleTakeoverReturnTarget = "applicant"
) {
  return json<SimpleTakeoverSnapshot>(
    await apiFetch(`/contract-takeovers/simple/${enc(takeoverId)}/reject-review`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason, returnTarget })
    }),
    "退回历史合同接管失败"
  );
}

export async function approveSimpleTakeoverReview(
  takeoverId: string,
  payload?: { password?: string; confirmationPassword?: string; selfReviewReason?: string }
) {
  const pwd = payload?.password ?? payload?.confirmationPassword;
  return json<SimpleTakeoverSnapshot>(
    await apiFetch(`/contract-takeovers/simple/${enc(takeoverId)}/approve-review`, {
      method: "POST",
      ...(payload
        ? {
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              ...(pwd ? { password: pwd, confirmationPassword: pwd } : {}),
              ...(payload.selfReviewReason ? { selfReviewReason: payload.selfReviewReason } : {})
            })
          }
        : {})
    }),
    "复核通过并归档历史合同失败"
  );
}

export interface SimpleOpeningPaidCorrectionView {
  id: string;
  takeoverId: string;
  projectId: string;
  status: "submitted" | "confirmed" | "rejected";
  targetRevision: number;
  beforeTotalPaidCents: string;
  beforeNormalPaidCents: string;
  beforeAdvancePaidCents: string;
  afterTotalPaidCents: string;
  afterNormalPaidCents: string;
  afterAdvancePaidCents: string;
  deltaTotalCents: string;
  deltaNormalCents: string;
  deltaAdvanceCents: string;
  reason: string;
  attachmentFileId: string;
  attachmentFileName: string | null;
  createdByUserId: string;
  createdByName: string;
  submittedAt: string | null;
  reviewedByUserId: string | null;
  reviewedByName: string | null;
  reviewedAt: string | null;
  reviewComment: string | null;
  appliedAt: string | null;
  requiresSelfReview: boolean;
  canReview: boolean;
  createdAt: string;
  repeated?: boolean;
}

export interface SimpleOpeningPaidCorrectionListResult {
  takeoverId: string;
  contractId: string;
  projectId: string;
  contractRelationship: "in_ledger" | "affiliate" | "upward";
  isSettlementContract: boolean;
  currentHistoricalSettledCents: string;
  currentHistoricalPaidCents: string;
  currentHistoricalAdvancePaidCents: string;
  currentHistoricalAdvanceDeductedCents: string;
  currentHistoricalPaidTotalCents: string;
  currentHistoricalPaidYuan: number;
  contractAmountCents: string | null;
  systemOccupiedCents: string;
  maxAllowedHistoricalPaidCents: string | null;
  minAllowedHistoricalPaidCents: string;
  canSubmit: boolean;
  canReview: boolean;
  hasPendingCorrection: boolean;
  items: SimpleOpeningPaidCorrectionView[];
}

export interface SimpleOpeningPaidUploadedFile {
  fileId: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
}

export async function fetchSimpleTakeoverOpeningPaidCorrections(takeoverId: string) {
  return json<SimpleOpeningPaidCorrectionListResult>(
    await apiFetch(`/contract-takeovers/simple/${enc(takeoverId)}/opening-paid-corrections`),
    "读取历史合同期初已付更正记录失败"
  );
}

export async function uploadSimpleTakeoverOpeningPaidCorrectionFile(
  takeoverId: string,
  file: File
) {
  const body = new FormData();
  body.append("file", file);
  return json<SimpleOpeningPaidUploadedFile>(
    await apiFetch(
      `/contract-takeovers/simple/${enc(takeoverId)}/opening-paid-corrections/files`,
      {
        method: "POST",
        body
      }
    ),
    "上传更正依据附件失败"
  );
}

export async function submitSimpleTakeoverOpeningPaidCorrection(
  takeoverId: string,
  payload: {
    correctedHistoricalPaidCents: string;
    reason: string;
    attachmentFileId: string;
    applicationIdempotencyKey: string;
  }
) {
  return json<SimpleOpeningPaidCorrectionView>(
    await apiFetch(`/contract-takeovers/simple/${enc(takeoverId)}/opening-paid-corrections`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    }),
    "提交历史期初已付更正申请失败"
  );
}

export async function reviewSimpleTakeoverOpeningPaidCorrection(
  takeoverId: string,
  correctionId: string,
  payload: {
    decision: "approve" | "reject";
    reviewComment?: string;
    confirmationPassword?: string;
    selfReviewReason?: string;
  }
) {
  return json<SimpleOpeningPaidCorrectionView>(
    await apiFetch(
      `/contract-takeovers/simple/${enc(takeoverId)}/opening-paid-corrections/${enc(correctionId)}/review`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      }
    ),
    payload.decision === "approve" ? "复核通过历史期初已付更正失败" : "驳回历史期初已付更正失败"
  );
}

export async function fetchSimpleTakeoverOpeningPaidCorrectionAttachmentBlob(
  takeoverId: string,
  correctionId: string,
  download = false
) {
  return blob(
    await apiFetch(
      `/contract-takeovers/simple/${enc(takeoverId)}/opening-paid-corrections/${enc(correctionId)}/attachment${download ? "?download=1" : ""}`
    ),
    "读取更正依据附件失败"
  );
}

export async function abandonSimpleTakeover(
  takeoverId: string,
  payload: { action: "delete_pristine_draft" | "abandon_application"; reason?: string }
) {
  return json<{
    takeoverId: string;
    status: "deleted" | "abandoned";
    action: "delete_pristine_draft" | "abandon_application";
    abandonedAt: string | null;
    alreadyEnded?: boolean;
  }>(
    await apiFetch(`/contract-takeovers/simple/${enc(takeoverId)}/abandonment`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    }),
    payload.action === "delete_pristine_draft" ? "删除历史合同接管草稿失败" : "放弃历史合同接管申请失败"
  );
}

export async function withdrawSimpleTakeover(takeoverId: string, reason?: string) {
  const trimmed = typeof reason === "string" ? reason.trim() : "";
  return json<SimpleTakeoverSnapshot>(
    await apiFetch(`/contract-takeovers/simple/${enc(takeoverId)}/withdraw`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(trimmed ? { reason: trimmed } : {})
    }),
    "撤回历史合同接管失败"
  );
}

export interface SimpleTakeoverTaxFactSummary {
  invoiceType: string | null;
  taxMode: string | null;
  defaultTaxRatePercent: string | null;
  status: string | null;
  source: string | null;
  revision: number | null;
}

export interface SimpleTakeoverTaxFactRevisionRow {
  id: string;
  revisionNo: number;
  kind: string;
  status: string;
  invoiceType: string | null;
  defaultTaxRatePercent: string | null;
  confirmationExplanation: string | null;
  financeReviewComment: string | null;
  contractReviewComment: string | null;
}

export interface SimpleTakeoverTaxFactRevisionsResult {
  contractId?: string;
  current?: SimpleTakeoverTaxFactSummary | null;
  revisions?: SimpleTakeoverTaxFactRevisionRow[];
}

export async function fetchSimpleTakeoverTaxFactRevisions(takeoverId: string) {
  return json<SimpleTakeoverTaxFactRevisionsResult>(
    await apiFetch(`/contract-takeovers/simple/${enc(takeoverId)}/tax-fact-revisions`),
    "暂未能读取税务修订记录，当前展示归档时保存的税务口径。"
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

export async function updateSimpleTakeoverHistoricalInvoiced(
  takeoverId: string,
  body: UpdateSimpleTakeoverHistoricalInvoicedPayload
) {
  return json<UpdateSimpleTakeoverHistoricalInvoicedResult>(
    await apiFetch(`/contract-takeovers/simple/${enc(takeoverId)}/historical-invoiced`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    }),
    "保存期初已收票金额失败"
  );
}
