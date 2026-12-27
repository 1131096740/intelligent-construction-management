import { apiFetch } from "./api-fetch";
import { extractApiErrorMessage, extractResponseRequestId } from "./error-message";

export type FundReceiptOpeningTreatment = "post_opening_add" | "included_in_opening";
export type FundReceiptStatus =
  | "draft"
  | "pending_review"
  | "returned"
  | "confirmed"
  | "reversed"
  | "cancelled";
export type FundAdvanceContributorKind =
  | "company"
  | "construction_enterprise"
  | "person"
  | "other"
  | "unknown";
export type FundAdvanceHistoricalRepaymentStatus = "unrepaid" | "partial" | "full";

export interface FundReceiptEvidenceFile {
  id: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
}

export interface FundReceiptAccountOption {
  accountId: string;
  scopeKey: string;
  kind: "public_cash" | "company";
  name: string;
  companyEntityId: string | null;
  currentRegistrationId: string;
  asOfDate: string;
  balanceYuan: string | null;
  pendingReview: boolean;
  isCustodian: boolean;
  allowedOpeningTreatments: FundReceiptOpeningTreatment[];
  canRegisterPostOpening: boolean;
  canRegisterHistorical: boolean;
  directConfirmForHistorical: boolean;
  requiresPasswordForHistorical: boolean;
}

export interface RegisterFundAdvanceInput {
  scopeKey: string;
  expectedRegistrationId?: string | null;
  openingTreatment?: FundReceiptOpeningTreatment;
  idempotencyKey: string;
  contributorKind: FundAdvanceContributorKind;
  contributorId?: string | null;
  contributorName?: string | null;
  projectId?: string | null;
  amountYuan: string;
  receivedOn: string;
  evidenceReference: string;
  evidenceFileId?: string | null;
  note?: string | null;
  confirmationPassword?: string;
}

export interface ResubmitFundAdvanceInput {
  expectedRevision: number;
  scopeKey: string;
  openingTreatment?: FundReceiptOpeningTreatment;
  contributorKind: FundAdvanceContributorKind;
  contributorId?: string | null;
  contributorName?: string | null;
  projectId?: string | null;
  amountYuan: string;
  receivedOn: string;
  evidenceReference: string;
  evidenceFileId?: string | null;
  note?: string | null;
}

export interface ConfirmFundAdvanceInput {
  expectedRevision: number;
  reviewNote: string;
  idempotencyKey?: string;
}

export interface ReturnFundAdvanceInput {
  expectedRevision: number;
  returnReason: string;
}

export interface WithdrawFundAdvanceInput {
  expectedRevision?: number;
  reason?: string;
  note?: string;
}

export interface UpdateFundAdvanceDraftInput {
  expectedRevision?: number;
  scopeKey: string;
  openingTreatment?: FundReceiptOpeningTreatment;
  contributorKind: FundAdvanceContributorKind;
  contributorId?: string | null;
  contributorName?: string | null;
  projectId?: string | null;
  amountYuan: string;
  receivedOn: string;
  evidenceReference: string;
  evidenceFileId?: string | null;
  note?: string | null;
}

export interface CancelFundAdvanceInput {
  expectedRevision?: number;
  cancelReason?: string;
  reason?: string;
}

export interface ReverseFundAdvanceInput {
  expectedRegistrationId?: string | null;
  idempotencyKey: string;
  reason: string;
  confirmationPassword: string;
}

export interface FundAdvanceContributorSuggestion {
  contributorKind: "person" | "other";
  contributorKey: string;
  contributorName: string;
}

export interface FundAdvanceContributorOptions {
  companies: Array<{ id: string; name: string }>;
  constructionEnterprises: Array<{ id: string; name: string }>;
  existingContributors?: FundAdvanceContributorSuggestion[];
  projects?: Array<{ id: string; code: string; name: string }>;
  accounts?: FundReceiptAccountOption[];
  canRegisterCompanyOwned: boolean;
}

export interface FundAdvanceRecord {
  id: string;
  code: string;
  status: FundReceiptStatus;
  statusLabel: string;
  openingTreatment: FundReceiptOpeningTreatment;
  openingTreatmentLabel: string;
  anchorAsOfDate: string;
  revision: number;
  accountId: string;
  scopeKey: string;
  accountKind: "public_cash" | "company";
  accountName: string;
  companyEntityId: string | null;
  registrationId: string | null;
  currentAccountRegistrationId?: string | null;
  sourceBatchId: string | null;
  isCompanyOwned: boolean;
  contributorKind: FundAdvanceContributorKind;
  contributorId: string | null;
  contributorNameSnapshot: string | null;
  project: { id: string; code: string; name: string } | null;
  projectId: string | null;
  amountYuan: string;
  historicalRepaymentStatus: FundAdvanceHistoricalRepaymentStatus;
  historicalRepaymentStatusLabel: string;
  historicalRepaidYuan: string;
  remainingPrincipalYuan: string;
  receivedOn: string;
  evidenceReference: string;
  evidenceFile: FundReceiptEvidenceFile | null;
  note: string | null;
  summary?: string | null;
  createdByUserId: string;
  createdByName: string;
  handlerName?: string | null;
  createdAt: string;
  confirmedAt: string | null;
  confirmedByName: string | null;
  reviewNote: string | null;
  returnedAt: string | null;
  returnedByName: string | null;
  returnReason: string | null;
  cancelledAt: string | null;
  cancelledByName: string | null;
  cancelReason: string | null;
  reversedAt: string | null;
  reversedByName: string | null;
  reversalReason: string | null;
  canConfirm: boolean;
  canReturn: boolean;
  canWithdraw?: boolean;
  canEditDraft?: boolean;
  canResubmit: boolean;
  canCancel: boolean;
  canReverse: boolean;
  reversible: boolean;
  reverseBlockedReason: string | null;
}

export interface FundAdvanceListResponse {
  items: FundAdvanceRecord[];
}

export interface FundAdvanceReceiptResponse {
  id: string;
  code?: string;
  status?: FundReceiptStatus;
  openingTreatment?: FundReceiptOpeningTreatment;
  anchorAsOfDate?: string;
  revision?: number;
  idempotencyKey: string;
  registrationId: string | null;
  sourceBatchId: string | null;
  amountYuan?: string;
  historicalRepaymentStatus?: FundAdvanceHistoricalRepaymentStatus;
  historicalRepaidYuan?: string;
  registeredBalanceYuan?: string | null;
}

export class FundAdvanceApiError extends Error {
  constructor(message: string, readonly definiteNoWrite: boolean) {
    super(message);
  }
}

async function result<T>(response: Response, fallback = "垫资/借款办理失败，请核对原登记"): Promise<T> {
  if (response.ok) return response.json() as Promise<T>;
  const body = (await response.json().catch(() => null)) as
    | { statusCode?: unknown; code?: unknown; message?: unknown }
    | null;
  const definiteNoWrite =
    [400, 403, 404].includes(response.status) ||
    (response.status === 409 &&
      body?.statusCode === 409 &&
      body.code === "FUND_ACCOUNT_ADVANCE_REJECTED_NO_WRITE");
  const requestId = extractResponseRequestId(response.headers, body);
  throw new FundAdvanceApiError(
    extractApiErrorMessage(body, response.status, fallback, requestId),
    definiteNoWrite
  );
}

export async function fetchFundAdvanceContributorOptions(): Promise<FundAdvanceContributorOptions> {
  return result<FundAdvanceContributorOptions>(
    await apiFetch("/fund-account-advance-receipts/contributor-options"),
    "垫资/借款选项读取失败，请刷新后重试"
  );
}

export async function fetchFundAdvances(query?: {
  scopeKey?: string;
  projectId?: string;
  status?: FundReceiptStatus;
  openingTreatment?: FundReceiptOpeningTreatment;
  includeReversed?: boolean;
  includeCompanyOwned?: boolean;
}): Promise<FundAdvanceListResponse> {
  const params = new URLSearchParams();
  if (query?.scopeKey) params.set("scopeKey", query.scopeKey);
  if (query?.projectId) params.set("projectId", query.projectId);
  if (query?.status) params.set("status", query.status);
  if (query?.openingTreatment) params.set("openingTreatment", query.openingTreatment);
  if (query?.includeReversed === false) params.set("includeReversed", "false");
  if (query?.includeCompanyOwned === false) params.set("includeCompanyOwned", "false");
  const suffix = params.toString() ? `?${params.toString()}` : "";
  return result<FundAdvanceListResponse>(
    await apiFetch(`/fund-account-advance-receipts${suffix}`),
    "垫资与借款列表读取失败，请刷新后重试"
  );
}

export async function fetchFundAdvanceDetail(id: string): Promise<FundAdvanceRecord> {
  return result<FundAdvanceRecord>(
    await apiFetch(`/fund-account-advance-receipts/${encodeURIComponent(id)}`),
    "垫资与借款详情读取失败，请刷新后重试"
  );
}

export async function uploadFundAdvanceEvidence(
  file: File,
  idempotencyKey: string
): Promise<FundReceiptEvidenceFile> {
  const form = new FormData();
  form.append("idempotencyKey", idempotencyKey);
  form.append("file", file, file.name);
  return result<FundReceiptEvidenceFile>(
    await apiFetch("/fund-account-advance-receipts/evidence-file-uploads", {
      method: "POST",
      body: form
    }),
    "垫资/借款凭证上传失败，请重新选择文件"
  );
}

export interface RegisterCompanyOwnedFundInput {
  scopeKey: string;
  expectedRegistrationId: string;
  idempotencyKey: string;
  observationReference: string;
  ownershipEvidence: string;
}

export async function fetchCompanyOwnedBankOptions(companyId: string) {
  return result<Array<{ value: string; occurredOn: string; amountYuan: string }>>(
    await apiFetch(
      `/fund-account-advance-receipts/company-owned-bank-options?${new URLSearchParams({ companyId })}`
    ),
    "已核验银行入账读取失败"
  );
}

async function readAdvanceReceipt(
  response: Response,
  idempotencyKey: string,
  requireBalanceMutationFields = false
): Promise<FundAdvanceReceiptResponse> {
  const data = await result<FundAdvanceReceiptResponse | null>(response);
  if (!data?.id || data.idempotencyKey !== idempotencyKey) {
    throw new Error("垫资到账回执尚未确认，请按原内容核对");
  }
  const shouldHaveBalanceFields =
    requireBalanceMutationFields ||
    (data.status === "confirmed" && data.openingTreatment === "post_opening_add");
  if (shouldHaveBalanceFields && (!data.registrationId || !data.sourceBatchId)) {
    throw new Error("垫资到账回执尚未确认，请按原内容核对");
  }
  return data;
}

export async function registerFundAdvance(input: RegisterFundAdvanceInput): Promise<FundAdvanceReceiptResponse> {
  return readAdvanceReceipt(
    await apiFetch("/fund-account-advance-receipts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    input.idempotencyKey,
    false
  );
}

export async function registerCompanyOwnedFund(
  input: RegisterCompanyOwnedFundInput
): Promise<FundAdvanceReceiptResponse> {
  return readAdvanceReceipt(
    await apiFetch("/fund-account-advance-receipts/company-owned", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    input.idempotencyKey,
    true
  );
}

export async function confirmFundAdvance(
  id: string,
  input: ConfirmFundAdvanceInput
): Promise<FundAdvanceRecord> {
  return result<FundAdvanceRecord>(
    await apiFetch(`/fund-account-advance-receipts/${encodeURIComponent(id)}/confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "垫资/借款复核确认失败，请刷新后重试"
  );
}

export async function returnFundAdvance(
  id: string,
  input: ReturnFundAdvanceInput
): Promise<FundAdvanceRecord> {
  return result<FundAdvanceRecord>(
    await apiFetch(`/fund-account-advance-receipts/${encodeURIComponent(id)}/return`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "垫资/借款退回失败，请刷新后重试"
  );
}

export async function withdrawFundAdvance(
  id: string,
  input: WithdrawFundAdvanceInput = {}
): Promise<FundAdvanceRecord> {
  return result<FundAdvanceRecord>(
    await apiFetch(`/fund-account-advance-receipts/${encodeURIComponent(id)}/withdraw`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "垫资/借款撤回失败，请刷新后重试"
  );
}

export async function updateFundAdvanceDraft(
  id: string,
  input: UpdateFundAdvanceDraftInput
): Promise<FundAdvanceRecord> {
  return result<FundAdvanceRecord>(
    await apiFetch(`/fund-account-advance-receipts/${encodeURIComponent(id)}/draft`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "垫资/借款草稿保存失败，请核对后重试"
  );
}

export async function resubmitFundAdvance(
  id: string,
  input: ResubmitFundAdvanceInput
): Promise<FundAdvanceRecord> {
  return result<FundAdvanceRecord>(
    await apiFetch(`/fund-account-advance-receipts/${encodeURIComponent(id)}/resubmit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "垫资/借款重新提交失败，请核对后重试"
  );
}

export async function cancelFundAdvance(
  id: string,
  input: CancelFundAdvanceInput
): Promise<FundAdvanceRecord> {
  return result<FundAdvanceRecord>(
    await apiFetch(`/fund-account-advance-receipts/${encodeURIComponent(id)}/cancel`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "垫资/借款作废放弃失败，请刷新后重试"
  );
}

export async function reverseFundAdvance(
  id: string,
  input: ReverseFundAdvanceInput
): Promise<{
  id: string;
  code: string;
  status: "reversed";
  reversedAt: string;
  reversalRegistrationId: string | null;
  registeredBalanceYuan: string | null;
}> {
  return result(
    await apiFetch(`/fund-account-advance-receipts/${encodeURIComponent(id)}/reversals`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "垫资/借款冲销失败，请核对账户状态与本人密码后重试"
  );
}
