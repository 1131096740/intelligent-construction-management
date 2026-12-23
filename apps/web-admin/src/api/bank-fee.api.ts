import type {
  BankFeeCategory,
  BankFeeEntryMode,
  BankFeeOpeningTreatment,
  BankFeeSourceBusinessType,
  BankFeeStatus as SharedBankFeeStatus
} from "@jiangkong/shared-domain";
import { apiFetch } from "./api-fetch";
import { extractApiErrorMessage, extractResponseRequestId } from "./error-message";

export type BankFeeStatus = SharedBankFeeStatus | "draft";

export type {
  BankFeeCategory,
  BankFeeEntryMode,
  BankFeeOpeningTreatment,
  BankFeeSourceBusinessType
};

export interface BankFeeEvidenceFile {
  id: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
}

export interface BankFeeActorRef {
  id: string;
  name: string;
  phone: string;
}

export interface BankFeeAccountGovernance {
  allowedOpeningTreatments: BankFeeOpeningTreatment[];
  canRegisterPostOpening: boolean;
  canRegisterHistorical: boolean;
  directConfirmForPostOpening: boolean;
  directConfirmForHistorical: boolean;
  requiresPasswordForHistorical: boolean;
}

export interface BankFeeAccountSourceOption {
  id: string;
  lineNo: number;
  sourceStatus: string;
  sourceName: string | null;
  projectStatus: string;
  projectId: string | null;
  projectName: string | null;
  availableYuan: string;
  pendingAllocation: boolean;
}

export interface BankFeeAccountOption {
  accountId: string;
  scopeKey: string;
  companyEntityId: string;
  companyName: string;
  unifiedSocialCreditCode: string | null;
  currentRegistrationId: string | null;
  currentVersion: number | null;
  anchorAsOfDate: string;
  currentBalanceKnown: boolean;
  currentBalanceYuan: string | null;
  availableBalanceYuan: string | null;
  hasPendingCorrection: boolean;
  hasAmbiguousTransferHold: boolean;
  governance: BankFeeAccountGovernance;
  sources: BankFeeAccountSourceOption[];
}

export interface BankFeeOptionsResponse {
  costAttributionLabel: string;
  feeCategories: Array<{ value: BankFeeCategory; label: string }>;
  openingTreatments: Array<{ value: BankFeeOpeningTreatment; label: string }>;
  accounts: BankFeeAccountOption[];
}

export interface BankFeeSourceAllocationView {
  id: string;
  sourceBatchId: string;
  amountYuan: string;
  lineNo: number;
  sourceStatus: string;
  sourceName: string | null;
  projectStatus: string;
  projectId: string | null;
  projectName: string | null;
}

export interface BankFeeAvailableActions {
  canConfirm: boolean;
  canReturn: boolean;
  canWithdraw: boolean;
  canEditDraft: boolean;
  canResubmit: boolean;
  canCancel: boolean;
  canReverse: boolean;
  reverseBlockedReason: string | null;
}

export interface BankFeeRecord {
  id: string;
  code: string;
  status: BankFeeStatus;
  statusLabel: string;
  revision: number;
  entryMode: BankFeeEntryMode;
  entryModeLabel: string;
  feeCategory: BankFeeCategory;
  feeCategoryLabel: string;
  costAttributionLabel: string;
  accountId: string;
  scopeKey: string;
  companyEntityId: string;
  companyName: string;
  accountNameSnapshot: string;
  openingTreatment: BankFeeOpeningTreatment;
  openingTreatmentLabel: string;
  anchorAsOfDate: string;
  amountCents: string;
  amountYuan: string;
  amountYuan4: string;
  occurredOn: string;
  sourceBusinessType: BankFeeSourceBusinessType | null;
  sourceBusinessTypeLabel: string | null;
  sourceBusinessId: string | null;
  sourceBusinessCodeSnapshot: string | null;
  evidenceReference: string;
  evidenceFileId: string | null;
  evidenceFile: BankFeeEvidenceFile | null;
  note: string | null;
  registrationId: string | null;
  registrationVersion: number | null;
  reversalRegistrationId: string | null;
  reversalRegistrationVersion: number | null;
  createdBy: BankFeeActorRef;
  confirmedAt: string | null;
  confirmedBy: BankFeeActorRef | null;
  reviewNote: string | null;
  returnedAt: string | null;
  returnedBy: BankFeeActorRef | null;
  returnReason: string | null;
  cancelledAt: string | null;
  cancelledBy: BankFeeActorRef | null;
  cancelReason: string | null;
  reversedAt: string | null;
  reversedBy: BankFeeActorRef | null;
  reversalReason: string | null;
  createdAt: string;
  updatedAt: string;
  sourceAllocations: BankFeeSourceAllocationView[];
  availableActions: BankFeeAvailableActions;
}

export interface BankFeeSummary {
  confirmedPostOpeningCount: number;
  confirmedPostOpeningAmountCents: string;
  confirmedPostOpeningAmountYuan: string;
  confirmedIncludedInOpeningCount: number;
  confirmedIncludedInOpeningAmountCents: string;
  confirmedIncludedInOpeningAmountYuan: string;
  totalConfirmedCount: number;
  totalConfirmedAmountCents: string;
  totalConfirmedAmountYuan: string;
  byCompany: Array<{
    companyEntityId: string;
    companyName: string;
    count: number;
    amountCents: string;
    amountYuan: string;
    postOpeningAmountCents: string;
    postOpeningAmountYuan: string;
    includedInOpeningAmountCents: string;
    includedInOpeningAmountYuan: string;
  }>;
  byCategory: Array<{
    feeCategory: string;
    feeCategoryLabel: string;
    count: number;
    amountCents: string;
    amountYuan: string;
  }>;
  byMonth: Array<{
    month: string;
    count: number;
    amountCents: string;
    amountYuan: string;
  }>;
}

export interface BankFeeListResponse {
  items: BankFeeRecord[];
  summary: BankFeeSummary;
}

export interface BankFeeSummaryResponse extends BankFeeSummary {
  year: string | null;
  dateFrom: string | null;
  dateTo: string | null;
  includeIncludedInOpening: boolean;
}

export interface ListBankFeesQuery {
  scopeKey?: string;
  companyEntityId?: string;
  status?: BankFeeStatus;
  entryMode?: BankFeeEntryMode;
  openingTreatment?: BankFeeOpeningTreatment;
  feeCategory?: BankFeeCategory;
  dateFrom?: string;
  dateTo?: string;
  year?: string;
  includeReversed?: boolean;
}

export interface BankFeeSummaryQuery {
  year?: string;
  dateFrom?: string;
  dateTo?: string;
  companyEntityId?: string;
  scopeKey?: string;
  feeCategory?: BankFeeCategory;
  includeIncludedInOpening?: boolean;
}

export interface BankFeeSourceAllocationInput {
  sourceBatchId: string;
  amountYuan?: string;
  amountCents?: string;
}

export interface RegisterBankFeeInput {
  scopeKey: string;
  expectedRegistrationId?: string | null;
  openingTreatment?: BankFeeOpeningTreatment;
  idempotencyKey: string;
  feeCategory: BankFeeCategory;
  amountYuan: string;
  occurredOn: string;
  evidenceReference: string;
  evidenceFileId?: string | null;
  note?: string | null;
  feeSourceAllocations?: BankFeeSourceAllocationInput[];
  confirmationPassword?: string;
}

export interface WithdrawBankFeeInput {
  expectedRevision?: number;
  reason?: string | null;
  note?: string | null;
}

export interface UpdateBankFeeDraftInput {
  expectedRevision?: number;
  scopeKey: string;
  openingTreatment?: BankFeeOpeningTreatment;
  feeCategory: BankFeeCategory;
  amountYuan: string;
  occurredOn: string;
  evidenceReference: string;
  evidenceFileId?: string | null;
  note?: string | null;
  feeSourceAllocations?: BankFeeSourceAllocationInput[];
}

export interface ResubmitBankFeeInput {
  expectedRevision?: number;
  scopeKey: string;
  openingTreatment?: BankFeeOpeningTreatment;
  feeCategory: BankFeeCategory;
  amountYuan: string;
  occurredOn: string;
  evidenceReference: string;
  evidenceFileId?: string | null;
  note?: string | null;
  feeSourceAllocations?: BankFeeSourceAllocationInput[];
}

export interface ConfirmBankFeeInput {
  expectedRevision: number;
  reviewNote: string;
  idempotencyKey?: string;
}

export interface ReturnBankFeeInput {
  expectedRevision: number;
  returnReason: string;
}

export interface CancelBankFeeInput {
  expectedRevision?: number;
  cancelReason?: string | null;
}

export interface ReverseBankFeeInput {
  expectedRegistrationId?: string | null;
  idempotencyKey: string;
  reason: string;
  confirmationPassword: string;
}

export class BankFeeApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly definiteNoWrite: boolean
  ) {
    super(message);
    this.name = "BankFeeApiError";
  }
}

async function parseJsonOrThrow<T>(response: Response, fallback: string): Promise<T> {
  if (response.ok) return response.json() as Promise<T>;
  const body = await response.json().catch(() => null);
  const requestId = extractResponseRequestId(response.headers, body);
  const definiteNoWrite = [400, 403, 404].includes(response.status);
  throw new BankFeeApiError(
    extractApiErrorMessage(body, response.status, fallback, requestId),
    response.status,
    definiteNoWrite
  );
}

export async function fetchBankFeeOptions(): Promise<BankFeeOptionsResponse> {
  return parseJsonOrThrow<BankFeeOptionsResponse>(
    await apiFetch("/bank-fees/options", { cache: "no-store" }),
    "银行扣费登记选项读取失败，请刷新后重试"
  );
}

export async function fetchBankFees(query?: ListBankFeesQuery): Promise<BankFeeListResponse> {
  const params = new URLSearchParams();
  if (query?.scopeKey) params.set("scopeKey", query.scopeKey);
  if (query?.companyEntityId) params.set("companyEntityId", query.companyEntityId);
  if (query?.status) params.set("status", query.status);
  if (query?.entryMode) params.set("entryMode", query.entryMode);
  if (query?.openingTreatment) params.set("openingTreatment", query.openingTreatment);
  if (query?.feeCategory) params.set("feeCategory", query.feeCategory);
  if (query?.dateFrom) params.set("dateFrom", query.dateFrom);
  if (query?.dateTo) params.set("dateTo", query.dateTo);
  if (query?.year) params.set("year", query.year);
  if (query?.includeReversed !== undefined) {
    params.set("includeReversed", query.includeReversed ? "true" : "false");
  }
  const suffix = params.toString() ? `?${params.toString()}` : "";
  return parseJsonOrThrow<BankFeeListResponse>(
    await apiFetch(`/bank-fees${suffix}`),
    "银行扣费台账读取失败，请刷新后重试"
  );
}

export async function fetchBankFeeSummary(
  query?: BankFeeSummaryQuery
): Promise<BankFeeSummaryResponse> {
  const params = new URLSearchParams();
  if (query?.year) params.set("year", query.year);
  if (query?.dateFrom) params.set("dateFrom", query.dateFrom);
  if (query?.dateTo) params.set("dateTo", query.dateTo);
  if (query?.companyEntityId) params.set("companyEntityId", query.companyEntityId);
  if (query?.scopeKey) params.set("scopeKey", query.scopeKey);
  if (query?.feeCategory) params.set("feeCategory", query.feeCategory);
  if (query?.includeIncludedInOpening !== undefined) {
    params.set(
      "includeIncludedInOpening",
      query.includeIncludedInOpening ? "true" : "false"
    );
  }
  const suffix = params.toString() ? `?${params.toString()}` : "";
  return parseJsonOrThrow<BankFeeSummaryResponse>(
    await apiFetch(`/bank-fees/summary${suffix}`),
    "银行手续费汇总统计读取失败，请刷新后重试"
  );
}

export async function fetchBankFeeDetail(id: string): Promise<BankFeeRecord> {
  return parseJsonOrThrow<BankFeeRecord>(
    await apiFetch(`/bank-fees/${encodeURIComponent(id)}`, { cache: "no-store" }),
    "银行扣费单据详情读取失败，请刷新后重试"
  );
}

export async function uploadBankFeeEvidenceFile(
  file: File,
  idempotencyKey: string
): Promise<BankFeeEvidenceFile> {
  const form = new FormData();
  form.append("idempotencyKey", idempotencyKey);
  form.append("file", file, file.name);
  return parseJsonOrThrow<BankFeeEvidenceFile>(
    await apiFetch("/bank-fees/evidence-file-uploads", {
      method: "POST",
      body: form
    }),
    "银行扣费凭证上传失败，请重新选择文件"
  );
}

export async function registerBankFee(input: RegisterBankFeeInput): Promise<BankFeeRecord> {
  const data = await parseJsonOrThrow<BankFeeRecord>(
    await apiFetch("/bank-fees", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "银行扣费登记失败，请核对后重试"
  );
  if (!data?.id) {
    throw new Error("银行扣费回执尚未确认，请按原内容核对");
  }
  if (
    data.status === "confirmed" &&
    data.openingTreatment === "post_opening_deduct" &&
    !data.registrationId
  ) {
    throw new Error("银行扣费回执尚未确认，请按原内容核对");
  }
  return data;
}

export async function confirmBankFee(
  id: string,
  input: ConfirmBankFeeInput
): Promise<BankFeeRecord> {
  return parseJsonOrThrow<BankFeeRecord>(
    await apiFetch(`/bank-fees/${encodeURIComponent(id)}/confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "银行扣费复核确认失败，请刷新后重试"
  );
}

export async function returnBankFee(
  id: string,
  input: ReturnBankFeeInput
): Promise<BankFeeRecord> {
  return parseJsonOrThrow<BankFeeRecord>(
    await apiFetch(`/bank-fees/${encodeURIComponent(id)}/return`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "银行扣费退回失败，请刷新后重试"
  );
}

export async function withdrawBankFee(
  id: string,
  input: WithdrawBankFeeInput = {}
): Promise<BankFeeRecord> {
  return parseJsonOrThrow<BankFeeRecord>(
    await apiFetch(`/bank-fees/${encodeURIComponent(id)}/withdraw`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "银行扣费撤回失败，请刷新后重试"
  );
}

export async function updateBankFeeDraft(
  id: string,
  input: UpdateBankFeeDraftInput
): Promise<BankFeeRecord> {
  return parseJsonOrThrow<BankFeeRecord>(
    await apiFetch(`/bank-fees/${encodeURIComponent(id)}/draft`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "银行扣费草稿保存失败，请核对后重试"
  );
}

export async function resubmitBankFee(
  id: string,
  input: ResubmitBankFeeInput
): Promise<BankFeeRecord> {
  return parseJsonOrThrow<BankFeeRecord>(
    await apiFetch(`/bank-fees/${encodeURIComponent(id)}/resubmit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "银行扣费修改重提失败，请核对后重试"
  );
}

export async function cancelBankFee(
  id: string,
  input: CancelBankFeeInput
): Promise<BankFeeRecord> {
  return parseJsonOrThrow<BankFeeRecord>(
    await apiFetch(`/bank-fees/${encodeURIComponent(id)}/cancel`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "银行扣费作废放弃失败，请刷新后重试"
  );
}

export async function reverseBankFee(
  id: string,
  input: ReverseBankFeeInput
): Promise<BankFeeRecord> {
  return parseJsonOrThrow<BankFeeRecord>(
    await apiFetch(`/bank-fees/${encodeURIComponent(id)}/reversals`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "银行扣费冲销作废失败，请核对账户状态与本人密码后重试"
  );
}
