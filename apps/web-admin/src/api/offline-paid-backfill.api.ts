import { apiFetch } from "./api-fetch";
import { extractApiErrorMessage, extractResponseRequestId } from "./error-message";
import type {
  ExternalLoanBorrowerOption,
  ExternalLoanBorrowerScopeBalance
} from "./expense-claim.api";

export type { ExternalLoanBorrowerOption, ExternalLoanBorrowerScopeBalance };

export type OfflineBackfillBusinessType =
  | "expense_reimbursement"
  | "incidental_expense"
  | "spot_procurement_payment"
  | "employee_loan";

export type OfflineBackfillOpeningTreatment =
  | "post_opening_deduct"
  | "included_in_opening";

export type OfflineBackfillLoanOffsetStatus = "none" | "partial" | "full";

export type OfflineBackfillStatus =
  | "draft"
  | "pending_review"
  | "returned"
  | "confirmed"
  | "reversed"
  | "cancelled";

export interface OfflineBackfillFileMeta {
  id: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
}

export interface OfflineBackfillAccountOption {
  scopeKey: string;
  name: string;
  kind: "public_cash" | "company";
  asOfDate: string;
  currentRegistrationId: string;
  balanceYuan: string | null;
  hasPendingCorrection: boolean;
  allowedOpeningTreatments: OfflineBackfillOpeningTreatment[];
  directConfirm: boolean;
  requiresPasswordOnSubmit: boolean;
  sources: Array<{
    id: string;
    sourceStatus: "pending" | "known";
    sourceName: string | null;
    projectStatus: "pending" | "project" | "company_daily";
    projectId: string | null;
    amountYuan: string;
  }>;
}

export interface OfflineBackfillOptionsReadModel {
  accounts: OfflineBackfillAccountOption[];
  projects: Array<{ id: string; code: string; name: string }>;
  employees: Array<{ id: string; name: string }>;
  externalLoanBorrowers?: ExternalLoanBorrowerOption[];
  expenseCategories: Array<{ label: string; costCategoryCode: string }>;
  canCreate: boolean;
}

export interface OfflineBackfillListItem {
  id: string;
  code: string;
  status: OfflineBackfillStatus;
  statusLabel: string;
  businessType: OfflineBackfillBusinessType;
  businessTypeLabel: string;
  scopeKey: string;
  accountKind: "public_cash" | "company";
  accountName: string;
  openingTreatment: OfflineBackfillOpeningTreatment;
  paidOn: string;
  paidAmountCents: string;
  paidAmountYuan: string;
  projectId: string | null;
  projectName: string;
  expenseCategory: string | null;
  payeeName: string;
  loanBorrowerUserId?: string | null;
  loanBorrowerName?: string | null;
  loanBorrowerPhone?: string | null;
  loanOffsetStatus: OfflineBackfillLoanOffsetStatus | null;
  loanOffsetAmountCents: string;
  loanRepaidAmountCents: string;
  remainingLoanAmountCents: string;
  summary: string;
  reason: string;
  offlineDocumentNo: string | null;
  createdByUserId: string;
  createdByName: string;
  confirmedByName: string | null;
  confirmedAt: string | null;
  reversedAt: string | null;
  updatedAt: string;
  revision: number;
  currentHandlerNames?: string[];
  currentHandlerMode?: "single" | "any" | "all";
  currentHandlerSubtitle?: string | null;
  myApprovalTurnState?: "current" | "upcoming" | "none" | null;
  nodesAheadCount?: number | null;
  myUpcomingNodeName?: string | null;
  canConfirm: boolean;
  canReturn: boolean;
  canWithdraw?: boolean;
  canEditDraft?: boolean;
  canResubmit: boolean;
  canCancel?: boolean;
  canReverse: boolean;
}

export interface OfflineBackfillDetail extends OfflineBackfillListItem {
  companyEntityId: string | null;
  costCategoryCode: string | null;
  loanBorrowerUserId: string | null;
  loanBorrowerName?: string | null;
  loanBorrowerPhone?: string | null;
  loanOffsetAmountYuan: string;
  loanRepaidAmountYuan: string;
  remainingLoanAmountYuan: string;
  note: string | null;
  combinedApprovalAndPaymentProof: boolean;
  approvalProofFile: OfflineBackfillFileMeta;
  paymentVoucherFile: OfflineBackfillFileMeta | null;
  invoiceFile: OfflineBackfillFileMeta | null;
  repaymentVoucherFile: OfflineBackfillFileMeta | null;
  plannedSourceAllocations: Array<{ sourceBatchId: string; amountCents: string }>;
  plannedBankFeeCents?: string | null;
  attachedBankFee?: {
    id: string;
    code: string;
    status: string;
    amountCents: string;
    amountYuan: string;
    openingTreatment: string;
    registrationId: string | null;
    reversalRegistrationId: string | null;
  } | null;
  allocations: Array<{
    sourceBatchId: string;
    amountCents: string;
    amountYuan: string;
    sourceName: string;
    projectName: string;
  }>;
  currentAccountRegistrationId: string | null;
  currentAccountBalanceYuan: string | null;
  currentAccountSources: Array<{
    id: string;
    sourceStatus: "pending" | "known";
    sourceName: string | null;
    projectStatus: "pending" | "project" | "company_daily";
    projectId: string | null;
    amountYuan: string;
  }>;
  paymentRegistrationId: string | null;
  reversalRegistrationId: string | null;
  loanEntryId: string | null;
  reversalLoanEntryId: string | null;
  createdByRoleKey: string;
  submittedAt: string;
  reviewNote: string | null;
  selfReviewReason: string | null;
  returnedAt: string | null;
  returnedByName: string | null;
  returnReason: string | null;
  reversedByName: string | null;
  reversalReason: string | null;
  requiresSelfReview: boolean;
}

export interface CreateOfflinePaidBackfillInput {
  businessType: OfflineBackfillBusinessType;
  scopeKey: string;
  openingTreatment: OfflineBackfillOpeningTreatment;
  paidOn: string;
  paidAmountCents: string;
  projectId?: string | null;
  expenseCategory?: string | null;
  costCategoryCode?: string | null;
  payeeName?: string | null;
  loanBorrowerUserId?: string | null;
  loanBorrowerName?: string | null;
  loanBorrowerPhone?: string | null;
  loanOffsetStatus?: OfflineBackfillLoanOffsetStatus | null;
  loanOffsetAmountCents?: string | null;
  loanRepaidAmountCents?: string | null;
  summary: string;
  reason?: string | null;
  offlineDocumentNo?: string | null;
  note?: string | null;
  combinedApprovalAndPaymentProof: boolean;
  approvalProofFileId: string;
  paymentVoucherFileId?: string | null;
  invoiceFileId?: string | null;
  repaymentVoucherFileId?: string | null;
  expectedRegistrationId?: string | null;
  sourceAllocations?: Array<{ sourceBatchId: string; amountCents: string }>;
  autoAllocateSources?: boolean;
  bankFeeCents?: string;
  confirmationPassword?: string;
  idempotencyKey: string;
}

async function parseJson<T>(response: Response, fallback: string): Promise<T> {
  if (response.ok) return response.json() as Promise<T>;
  const body = await response.json().catch(() => null);
  const requestId = extractResponseRequestId(response.headers, body);
  throw new Error(extractApiErrorMessage(body, response.status, fallback, requestId));
}

export async function fetchOfflinePaidBackfillOptions() {
  return parseJson<OfflineBackfillOptionsReadModel>(
    await apiFetch("/offline-paid-backfills/options"),
    "补录选项加载失败，请刷新后重试"
  );
}

export async function uploadOfflinePaidBackfillProofFile(file: File, idempotencyKey: string) {
  const form = new FormData();
  form.append("idempotencyKey", idempotencyKey);
  form.append("file", file, file.name);
  return parseJson<OfflineBackfillFileMeta>(
    await apiFetch("/offline-paid-backfills/proof-file-uploads", {
      method: "POST",
      body: form
    }),
    "凭据文件上传失败，请重新选择文件"
  );
}

export async function fetchOfflinePaidBackfills(query?: {
  status?: OfflineBackfillStatus;
  scopeKey?: string;
  projectId?: string;
  businessType?: OfflineBackfillBusinessType;
  keyword?: string;
}) {
  const params = new URLSearchParams();
  if (query?.status) params.set("status", query.status);
  if (query?.scopeKey) params.set("scopeKey", query.scopeKey);
  if (query?.projectId) params.set("projectId", query.projectId);
  if (query?.businessType) params.set("businessType", query.businessType);
  if (query?.keyword) params.set("keyword", query.keyword);
  const suffix = params.toString() ? `?${params.toString()}` : "";
  return parseJson<{ items: OfflineBackfillListItem[]; canCreate: boolean }>(
    await apiFetch(`/offline-paid-backfills${suffix}`),
    "线下补录列表读取失败，请刷新后重试"
  );
}

export async function fetchOfflinePaidBackfillDetail(id: string) {
  return parseJson<OfflineBackfillDetail>(
    await apiFetch(`/offline-paid-backfills/${encodeURIComponent(id)}`),
    "线下补录单据详情读取失败，请刷新后重试"
  );
}

export async function createOfflinePaidBackfill(input: CreateOfflinePaidBackfillInput) {
  return parseJson<OfflineBackfillDetail>(
    await apiFetch("/offline-paid-backfills", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "补录单据提交失败，请核对内容后重试"
  );
}

export type UpdateOfflinePaidBackfillDraftInput = Omit<
  CreateOfflinePaidBackfillInput,
  "idempotencyKey"
> & {
  expectedRevision?: number;
  idempotencyKey?: string;
};

export async function withdrawOfflinePaidBackfill(
  id: string,
  input?: { reason?: string; note?: string }
) {
  return parseJson<OfflineBackfillDetail>(
    await apiFetch(`/offline-paid-backfills/${encodeURIComponent(id)}/withdraw`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input ?? {})
    }),
    "撤回补录单失败，请刷新后重试"
  );
}

export async function updateOfflinePaidBackfillDraft(
  id: string,
  input: UpdateOfflinePaidBackfillDraftInput
) {
  return parseJson<OfflineBackfillDetail>(
    await apiFetch(`/offline-paid-backfills/${encodeURIComponent(id)}/draft`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "保存补录草稿失败，请核对内容后重试"
  );
}

export async function cancelOfflinePaidBackfill(
  id: string,
  input?: { expectedRevision?: number; cancelReason?: string; reason?: string; note?: string }
) {
  return parseJson<OfflineBackfillDetail>(
    await apiFetch(`/offline-paid-backfills/${encodeURIComponent(id)}/cancel`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input ?? {})
    }),
    "放弃补录单失败，请刷新后重试"
  );
}

export async function resubmitOfflinePaidBackfill(
  id: string,
  input: CreateOfflinePaidBackfillInput & { expectedRevision: number }
) {
  return parseJson<OfflineBackfillDetail>(
    await apiFetch(`/offline-paid-backfills/${encodeURIComponent(id)}/resubmissions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "修改重提失败，请核对内容后重试"
  );
}

export async function confirmOfflinePaidBackfill(
  id: string,
  input: {
    expectedRevision: number;
    reviewNote: string;
    expectedRegistrationId?: string | null;
    sourceAllocations?: Array<{ sourceBatchId: string; amountCents: string }>;
  autoAllocateSources?: boolean;
    bankFeeCents?: string;
    selfReviewReason?: string;
    confirmationPassword?: string;
    idempotencyKey: string;
  }
) {
  return parseJson<OfflineBackfillDetail>(
    await apiFetch(`/offline-paid-backfills/${encodeURIComponent(id)}/confirmations`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "财务主管复核确认失败，请核对后重试"
  );
}

export async function returnOfflinePaidBackfill(
  id: string,
  input: { expectedRevision: number; returnReason: string; idempotencyKey: string }
) {
  return parseJson<OfflineBackfillDetail>(
    await apiFetch(`/offline-paid-backfills/${encodeURIComponent(id)}/returns`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "退回操作失败，请稍后重试"
  );
}

export async function reverseOfflinePaidBackfill(
  id: string,
  input: {
    reason: string;
    confirmationPassword: string;
    expectedRegistrationId?: string | null;
    idempotencyKey: string;
  }
) {
  return parseJson<OfflineBackfillDetail>(
    await apiFetch(`/offline-paid-backfills/${encodeURIComponent(id)}/reversals`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "冲销作废失败，请核对账户状态与密码后重试"
  );
}
