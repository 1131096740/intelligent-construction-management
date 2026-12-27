import { apiFetch } from "./api-fetch";
import { extractApiErrorMessage, extractResponseRequestId } from "./error-message";
import type {
  FundReceiptAccountOption,
  FundReceiptEvidenceFile,
  FundReceiptOpeningTreatment,
  FundReceiptStatus
} from "./fund-account-advance.api";

export type NonOperatingIncomeStatus = FundReceiptStatus | "draft";

export type NonOperatingIncomeCategory =
  | "scrap_sale"
  | "penalty_income"
  | "insurance_claim"
  | "government_subsidy"
  | "interest_and_other";

export const NON_OPERATING_INCOME_CATEGORY_OPTIONS: Array<{
  value: NonOperatingIncomeCategory;
  label: string;
}> = [
  { value: "scrap_sale", label: "废料/废钢变卖" },
  { value: "penalty_income", label: "违约金/罚款收入" },
  { value: "insurance_claim", label: "保险理赔" },
  { value: "government_subsidy", label: "政府补贴/退税" },
  { value: "interest_and_other", label: "利息及其他杂项收入" }
];

export interface NonOperatingIncomeOptions {
  accounts: FundReceiptAccountOption[];
  projects: Array<{ id: string; code: string; name: string }>;
  incomeCategories: Array<{ value: NonOperatingIncomeCategory; label: string }>;
}

export interface NonOperatingIncomeRecord {
  id: string;
  code: string;
  status: NonOperatingIncomeStatus;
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
  projectId: string | null;
  projectName: string | null;
  project: { id: string; code: string; name: string } | null;
  incomeCategory: NonOperatingIncomeCategory;
  incomeCategoryLabel: string;
  payerName: string;
  amountCents: string;
  amountYuan: string;
  receivedOn: string;
  evidenceReference: string;
  evidenceFile: FundReceiptEvidenceFile | null;
  note: string | null;
  summary?: string | null;
  registrationId: string | null;
  currentAccountRegistrationId?: string | null;
  sourceBatchId: string | null;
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
  canWithdraw: boolean;
  canEditDraft: boolean;
  canResubmit: boolean;
  canCancel: boolean;
  canReverse: boolean;
  reversible: boolean;
  reverseBlockedReason: string | null;
}

export interface NonOperatingIncomeListResponse {
  items: NonOperatingIncomeRecord[];
}

export interface RegisterNonOperatingIncomeInput {
  scopeKey: string;
  expectedRegistrationId?: string | null;
  openingTreatment?: FundReceiptOpeningTreatment;
  idempotencyKey: string;
  projectId?: string | null;
  incomeCategory: NonOperatingIncomeCategory;
  payerName: string;
  amountYuan: string;
  receivedOn: string;
  evidenceReference: string;
  evidenceFileId?: string | null;
  note?: string | null;
  confirmationPassword?: string;
}

export interface WithdrawNonOperatingIncomeInput {
  expectedRevision?: number;
  reason?: string | null;
  note?: string | null;
}

export interface UpdateNonOperatingIncomeDraftInput {
  expectedRevision?: number;
  scopeKey: string;
  openingTreatment?: FundReceiptOpeningTreatment;
  projectId?: string | null;
  incomeCategory: NonOperatingIncomeCategory;
  payerName: string;
  amountYuan: string;
  receivedOn: string;
  evidenceReference: string;
  evidenceFileId?: string | null;
  note?: string | null;
}

export interface ResubmitNonOperatingIncomeInput {
  expectedRevision?: number;
  scopeKey: string;
  openingTreatment?: FundReceiptOpeningTreatment;
  projectId?: string | null;
  incomeCategory: NonOperatingIncomeCategory;
  payerName: string;
  amountYuan: string;
  receivedOn: string;
  evidenceReference: string;
  evidenceFileId?: string | null;
  note?: string | null;
}

export interface ConfirmNonOperatingIncomeInput {
  expectedRevision: number;
  reviewNote: string;
  idempotencyKey?: string;
}

export interface ReturnNonOperatingIncomeInput {
  expectedRevision: number;
  returnReason: string;
}

export interface CancelNonOperatingIncomeInput {
  expectedRevision?: number;
  cancelReason?: string | null;
}

export interface ReverseNonOperatingIncomeInput {
  expectedRegistrationId?: string | null;
  idempotencyKey: string;
  reason: string;
  confirmationPassword: string;
}

export interface NonOperatingIncomeReceiptResponse {
  id: string;
  code: string;
  status: NonOperatingIncomeStatus;
  openingTreatment: FundReceiptOpeningTreatment;
  anchorAsOfDate: string;
  revision: number;
  idempotencyKey: string;
  registrationId: string | null;
  sourceBatchId: string | null;
  amountCents: string;
  amountYuan: string;
  registeredBalanceYuan: string | null;
}

export class NonOperatingIncomeApiError extends Error {
  constructor(message: string, readonly definiteNoWrite: boolean) {
    super(message);
  }
}

async function parseJsonOrThrow<T>(response: Response, fallback: string): Promise<T> {
  if (response.ok) return response.json() as Promise<T>;
  const body = (await response.json().catch(() => null)) as
    | { statusCode?: unknown; code?: unknown; message?: unknown }
    | null;
  const definiteNoWrite =
    [400, 403, 404].includes(response.status) ||
    (response.status === 409 &&
      body?.statusCode === 409 &&
      body.code === "NON_OPERATING_INCOME_REJECTED_NO_WRITE");
  const requestId = extractResponseRequestId(response.headers, body);
  throw new NonOperatingIncomeApiError(
    extractApiErrorMessage(body, response.status, fallback, requestId),
    definiteNoWrite
  );
}

export async function fetchNonOperatingIncomeOptions(): Promise<NonOperatingIncomeOptions> {
  return parseJsonOrThrow<NonOperatingIncomeOptions>(
    await apiFetch("/non-operating-incomes/options"),
    "营业外收入选项读取失败，请刷新后重试"
  );
}

export async function fetchNonOperatingIncomes(query?: {
  scopeKey?: string;
  projectId?: string;
  status?: NonOperatingIncomeStatus;
  openingTreatment?: FundReceiptOpeningTreatment;
  incomeCategory?: NonOperatingIncomeCategory;
  includeReversed?: boolean;
}): Promise<NonOperatingIncomeListResponse> {
  const params = new URLSearchParams();
  if (query?.scopeKey) params.set("scopeKey", query.scopeKey);
  if (query?.projectId) params.set("projectId", query.projectId);
  if (query?.status) params.set("status", query.status);
  if (query?.openingTreatment) params.set("openingTreatment", query.openingTreatment);
  if (query?.incomeCategory) params.set("incomeCategory", query.incomeCategory);
  if (query?.includeReversed === false) params.set("includeReversed", "false");
  const suffix = params.toString() ? `?${params.toString()}` : "";
  return parseJsonOrThrow<NonOperatingIncomeListResponse>(
    await apiFetch(`/non-operating-incomes${suffix}`),
    "营业外收入列表读取失败，请刷新后重试"
  );
}

export async function fetchNonOperatingIncomeDetail(id: string): Promise<NonOperatingIncomeRecord> {
  return parseJsonOrThrow<NonOperatingIncomeRecord>(
    await apiFetch(`/non-operating-incomes/${encodeURIComponent(id)}`),
    "营业外收入详情读取失败，请刷新后重试"
  );
}

export async function uploadNonOperatingIncomeEvidence(
  file: File,
  idempotencyKey: string
): Promise<FundReceiptEvidenceFile> {
  const form = new FormData();
  form.append("idempotencyKey", idempotencyKey);
  form.append("file", file, file.name);
  return parseJsonOrThrow<FundReceiptEvidenceFile>(
    await apiFetch("/non-operating-incomes/evidence-file-uploads", {
      method: "POST",
      body: form
    }),
    "营业外收入凭证上传失败，请重新选择文件"
  );
}

export async function registerNonOperatingIncome(
  input: RegisterNonOperatingIncomeInput
): Promise<NonOperatingIncomeReceiptResponse> {
  const data = await parseJsonOrThrow<NonOperatingIncomeReceiptResponse>(
    await apiFetch("/non-operating-incomes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "营业外收入登记失败，请核对后重试"
  );
  if (!data?.id || data.idempotencyKey !== input.idempotencyKey) {
    throw new Error("营业外收入回执尚未确认，请按原内容核对");
  }
  if (
    data.status === "confirmed" &&
    data.openingTreatment === "post_opening_add" &&
    (!data.registrationId || !data.sourceBatchId)
  ) {
    throw new Error("营业外收入回执尚未确认，请按原内容核对");
  }
  return data;
}

export async function confirmNonOperatingIncome(
  id: string,
  input: ConfirmNonOperatingIncomeInput
): Promise<NonOperatingIncomeRecord> {
  return parseJsonOrThrow<NonOperatingIncomeRecord>(
    await apiFetch(`/non-operating-incomes/${encodeURIComponent(id)}/confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "营业外收入复核确认失败，请刷新后重试"
  );
}

export async function returnNonOperatingIncome(
  id: string,
  input: ReturnNonOperatingIncomeInput
): Promise<NonOperatingIncomeRecord> {
  return parseJsonOrThrow<NonOperatingIncomeRecord>(
    await apiFetch(`/non-operating-incomes/${encodeURIComponent(id)}/return`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "营业外收入退回失败，请刷新后重试"
  );
}

export async function withdrawNonOperatingIncome(
  id: string,
  input: WithdrawNonOperatingIncomeInput = {}
): Promise<NonOperatingIncomeRecord> {
  return parseJsonOrThrow<NonOperatingIncomeRecord>(
    await apiFetch(`/non-operating-incomes/${encodeURIComponent(id)}/withdraw`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "营业外收入撤回失败，请刷新后重试"
  );
}

export async function updateNonOperatingIncomeDraft(
  id: string,
  input: UpdateNonOperatingIncomeDraftInput
): Promise<NonOperatingIncomeRecord> {
  return parseJsonOrThrow<NonOperatingIncomeRecord>(
    await apiFetch(`/non-operating-incomes/${encodeURIComponent(id)}/draft`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "营业外收入草稿保存失败，请核对后重试"
  );
}

export async function resubmitNonOperatingIncome(
  id: string,
  input: ResubmitNonOperatingIncomeInput
): Promise<NonOperatingIncomeRecord> {
  return parseJsonOrThrow<NonOperatingIncomeRecord>(
    await apiFetch(`/non-operating-incomes/${encodeURIComponent(id)}/resubmit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "营业外收入重新提交失败，请核对后重试"
  );
}

export async function cancelNonOperatingIncome(
  id: string,
  input: CancelNonOperatingIncomeInput
): Promise<NonOperatingIncomeRecord> {
  return parseJsonOrThrow<NonOperatingIncomeRecord>(
    await apiFetch(`/non-operating-incomes/${encodeURIComponent(id)}/cancel`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "营业外收入作废放弃失败，请刷新后重试"
  );
}

export async function reverseNonOperatingIncome(
  id: string,
  input: ReverseNonOperatingIncomeInput
): Promise<{
  id: string;
  code: string;
  status: "reversed";
  reversedAt: string;
  reversalRegistrationId: string | null;
  registeredBalanceYuan: string | null;
}> {
  return parseJsonOrThrow(
    await apiFetch(`/non-operating-incomes/${encodeURIComponent(id)}/reversals`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "营业外收入冲销失败，请核对账户状态与本人密码后重试"
  );
}
