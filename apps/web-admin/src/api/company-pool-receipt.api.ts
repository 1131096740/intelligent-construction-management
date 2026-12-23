import { apiFetch } from "./api-fetch";
import { extractApiErrorMessage, extractResponseRequestId } from "./error-message";
import type {
  FundReceiptEvidenceFile,
  FundReceiptOpeningTreatment,
  FundReceiptStatus
} from "./fund-account-advance.api";

export type CompanyPoolReceiptStatus = FundReceiptStatus | "draft";

export type CompanyPoolReceiptCategory =
  | "legacy_project_collection"
  | "company_pool_injection"
  | "other_pool_receipt";

export const COMPANY_POOL_RECEIPT_CATEGORY_OPTIONS: Array<{
  value: CompanyPoolReceiptCategory;
  label: string;
}> = [
  { value: "legacy_project_collection", label: "系统外老项目回款" },
  { value: "company_pool_injection", label: "公司自有统筹注入" },
  { value: "other_pool_receipt", label: "其他统筹资金" }
];

export interface CompanyPoolReceiptAccountOption {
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
  directConfirmForPostOpening: boolean;
  requiresPasswordForPostOpening: boolean;
  directConfirmForHistorical: boolean;
  requiresPasswordForHistorical: boolean;
}

export interface CompanyPoolReceiptOptions {
  accounts: CompanyPoolReceiptAccountOption[];
  canCreate: boolean;
  receiptCategories: Array<{
    value: CompanyPoolReceiptCategory;
    label: string;
  }>;
}

export interface CompanyPoolReceiptRecord {
  id: string;
  code: string;
  status: CompanyPoolReceiptStatus;
  statusLabel: string;
  revision: number;
  openingTreatment: FundReceiptOpeningTreatment;
  openingTreatmentLabel: string;
  anchorAsOfDate: string;
  accountId: string;
  scopeKey: string;
  accountKind: "public_cash" | "company";
  accountName: string;
  companyEntityId: string | null;
  receiptCategory: CompanyPoolReceiptCategory;
  receiptCategoryLabel: string;
  sourceLabel: string;
  payerName: string;
  amountCents: string;
  amountYuan: string;
  receivedOn: string;
  evidenceReference: string;
  evidenceFile: FundReceiptEvidenceFile | null;
  note: string | null;
  registrationId: string | null;
  sourceBatchId: string | null;
  currentAccountRegistrationId: string | null;
  createdByUserId: string;
  createdByName: string;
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
  canWithdraw: boolean;
  canEditDraft: boolean;
  canResubmit: boolean;
  canCancel: boolean;
  canReverse: boolean;
  reversible: boolean;
  reverseBlockedReason: string | null;
}

export interface CompanyPoolReceiptListResponse {
  items: CompanyPoolReceiptRecord[];
}

export interface RegisterCompanyPoolReceiptInput {
  scopeKey: string;
  expectedRegistrationId?: string | null;
  openingTreatment: FundReceiptOpeningTreatment;
  receiptCategory: CompanyPoolReceiptCategory;
  sourceLabel: string;
  payerName: string;
  amountYuan: string;
  receivedOn: string;
  evidenceReference: string;
  evidenceFileId?: string | null;
  note?: string | null;
  confirmationPassword?: string;
  idempotencyKey: string;
}

export interface WithdrawCompanyPoolReceiptInput {
  expectedRevision?: number;
  reason?: string | null;
  note?: string | null;
}

export interface UpdateCompanyPoolReceiptDraftInput {
  expectedRevision?: number;
  scopeKey: string;
  openingTreatment?: FundReceiptOpeningTreatment;
  receiptCategory: CompanyPoolReceiptCategory;
  sourceLabel: string;
  payerName: string;
  amountYuan: string;
  receivedOn: string;
  evidenceReference: string;
  evidenceFileId?: string | null;
  note?: string | null;
}

export interface ResubmitCompanyPoolReceiptInput {
  expectedRevision?: number;
  scopeKey: string;
  openingTreatment?: FundReceiptOpeningTreatment;
  receiptCategory: CompanyPoolReceiptCategory;
  sourceLabel: string;
  payerName: string;
  amountYuan: string;
  receivedOn: string;
  evidenceReference: string;
  evidenceFileId?: string | null;
  note?: string | null;
}

export interface CompanyPoolReceiptMutationResponse {
  id: string;
  code: string;
  status: CompanyPoolReceiptStatus;
  openingTreatment: FundReceiptOpeningTreatment;
  anchorAsOfDate: string;
  revision: number;
  idempotencyKey: string;
  registrationId: string | null;
  sourceBatchId: string | null;
  amountYuan: string;
  registeredBalanceYuan: string | null;
}

export class CompanyPoolReceiptApiError extends Error {
  constructor(
    message: string,
    readonly definiteNoWrite: boolean
  ) {
    super(message);
  }
}

async function parseJsonOrThrow<T>(
  response: Response,
  fallback: string
): Promise<T> {
  if (response.ok) return response.json() as Promise<T>;
  const body = (await response.json().catch(() => null)) as {
    statusCode?: unknown;
    code?: unknown;
    message?: unknown;
  } | null;
  const definiteNoWrite =
    [400, 403, 404].includes(response.status) ||
    (response.status === 409 &&
      body?.statusCode === 409 &&
      body.code === "COMPANY_POOL_RECEIPT_REJECTED_NO_WRITE");
  const requestId = extractResponseRequestId(response.headers, body);
  throw new CompanyPoolReceiptApiError(
    extractApiErrorMessage(body, response.status, fallback, requestId),
    definiteNoWrite
  );
}

export async function fetchCompanyPoolReceiptOptions(): Promise<CompanyPoolReceiptOptions> {
  return parseJsonOrThrow<CompanyPoolReceiptOptions>(
    await apiFetch("/company-pool-receipts/options"),
    "统筹资金入账选项读取失败，请刷新后重试"
  );
}

export async function fetchCompanyPoolReceipts(query?: {
  scopeKey?: string;
  status?: CompanyPoolReceiptStatus;
  openingTreatment?: FundReceiptOpeningTreatment;
  receiptCategory?: CompanyPoolReceiptCategory;
  includeReversed?: boolean;
}): Promise<CompanyPoolReceiptListResponse> {
  const params = new URLSearchParams();
  if (query?.scopeKey) params.set("scopeKey", query.scopeKey);
  if (query?.status) params.set("status", query.status);
  if (query?.openingTreatment) {
    params.set("openingTreatment", query.openingTreatment);
  }
  if (query?.receiptCategory) {
    params.set("receiptCategory", query.receiptCategory);
  }
  if (query?.includeReversed === false) params.set("includeReversed", "false");
  const suffix = params.toString() ? `?${params.toString()}` : "";
  return parseJsonOrThrow<CompanyPoolReceiptListResponse>(
    await apiFetch(`/company-pool-receipts${suffix}`),
    "统筹资金入账列表读取失败，请刷新后重试"
  );
}

export async function fetchCompanyPoolReceiptDetail(
  id: string
): Promise<CompanyPoolReceiptRecord> {
  return parseJsonOrThrow<CompanyPoolReceiptRecord>(
    await apiFetch(`/company-pool-receipts/${encodeURIComponent(id)}`),
    "统筹资金入账详情读取失败"
  );
}

export async function uploadCompanyPoolReceiptEvidence(
  file: File,
  idempotencyKey: string
): Promise<FundReceiptEvidenceFile> {
  const form = new FormData();
  form.append("idempotencyKey", idempotencyKey);
  form.append("file", file, file.name);
  return parseJsonOrThrow<FundReceiptEvidenceFile>(
    await apiFetch("/company-pool-receipts/evidence-file-uploads", {
      method: "POST",
      body: form
    }),
    "统筹资金入账凭证上传失败"
  );
}

export async function registerCompanyPoolReceipt(
  input: RegisterCompanyPoolReceiptInput
): Promise<CompanyPoolReceiptMutationResponse> {
  return parseJsonOrThrow<CompanyPoolReceiptMutationResponse>(
    await apiFetch("/company-pool-receipts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "统筹资金入账登记失败"
  );
}

export async function withdrawCompanyPoolReceipt(
  id: string,
  input: WithdrawCompanyPoolReceiptInput = {}
): Promise<CompanyPoolReceiptRecord> {
  return parseJsonOrThrow<CompanyPoolReceiptRecord>(
    await apiFetch(
      `/company-pool-receipts/${encodeURIComponent(id)}/withdraw`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input)
      }
    ),
    "统筹资金入账撤回失败，请刷新后重试"
  );
}

export async function updateCompanyPoolReceiptDraft(
  id: string,
  input: UpdateCompanyPoolReceiptDraftInput
): Promise<CompanyPoolReceiptRecord> {
  return parseJsonOrThrow<CompanyPoolReceiptRecord>(
    await apiFetch(`/company-pool-receipts/${encodeURIComponent(id)}/draft`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "统筹资金入账草稿保存失败"
  );
}

export async function resubmitCompanyPoolReceipt(
  id: string,
  input: ResubmitCompanyPoolReceiptInput
): Promise<CompanyPoolReceiptRecord> {
  return parseJsonOrThrow<CompanyPoolReceiptRecord>(
    await apiFetch(
      `/company-pool-receipts/${encodeURIComponent(id)}/resubmit`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input)
      }
    ),
    "修改重提失败"
  );
}

export async function confirmCompanyPoolReceipt(
  id: string,
  input: {
    expectedRevision: number;
    reviewNote: string;
    expectedRegistrationId?: string;
  }
): Promise<CompanyPoolReceiptRecord> {
  return parseJsonOrThrow<CompanyPoolReceiptRecord>(
    await apiFetch(
      `/company-pool-receipts/${encodeURIComponent(id)}/confirm`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input)
      }
    ),
    "复核确认失败"
  );
}

export async function returnCompanyPoolReceipt(
  id: string,
  input: { expectedRevision: number; returnReason: string }
): Promise<CompanyPoolReceiptRecord> {
  return parseJsonOrThrow<CompanyPoolReceiptRecord>(
    await apiFetch(`/company-pool-receipts/${encodeURIComponent(id)}/return`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "退回失败"
  );
}

export async function cancelCompanyPoolReceipt(
  id: string,
  input: { expectedRevision?: number; cancelReason?: string | null } = {}
): Promise<CompanyPoolReceiptRecord> {
  return parseJsonOrThrow<CompanyPoolReceiptRecord>(
    await apiFetch(`/company-pool-receipts/${encodeURIComponent(id)}/cancel`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "作废放弃失败"
  );
}

export async function reverseCompanyPoolReceipt(
  id: string,
  input: {
    reason: string;
    expectedRegistrationId?: string | null;
    confirmationPassword: string;
    idempotencyKey: string;
  }
): Promise<CompanyPoolReceiptMutationResponse> {
  return parseJsonOrThrow<CompanyPoolReceiptMutationResponse>(
    await apiFetch(
      `/company-pool-receipts/${encodeURIComponent(id)}/reversals`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input)
      }
    ),
    "冲销作废失败"
  );
}
