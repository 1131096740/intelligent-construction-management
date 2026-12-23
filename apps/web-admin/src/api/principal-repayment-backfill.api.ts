import type {
  BackfillImpactPreview,
  ContributorRollingPrincipalLedger,
  ContributorRollingPrincipalSummary,
  PrincipalBackfillRecordStatus,
  PrincipalContributorKind
} from "@jiangkong/shared-domain";
import { apiFetch } from "./api-fetch";
import { extractApiErrorMessage, extractResponseRequestId } from "./error-message";

export type PrincipalRepaymentPaymentChannel =
  | "public_cash"
  | "company"
  | "external_channel";

export type PrincipalRepaymentOpeningTreatment =
  | "post_opening_deduct"
  | "included_in_opening";

export type PrincipalRepaymentBackfillStatus = PrincipalBackfillRecordStatus | "draft";
export type PrincipalRepaymentContributorKind = PrincipalContributorKind;

export interface PrincipalRepaymentEvidenceFile {
  id: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
}

export interface PrincipalContributorSuggestion {
  contributorKind: "person" | "other";
  contributorKey: string;
  contributorName: string;
}

export interface PrincipalRepaymentBackfillSourceBatchOption {
  id: string;
  lineNo: number;
  sourceStatus: "pending" | "known";
  sourceName: string | null;
  projectStatus: "pending" | "project" | "company_daily";
  projectId: string | null;
  amountYuan: string;
  isPendingAllocated: boolean;
}

export interface PrincipalRepaymentBackfillAccountOption {
  accountId: string;
  scopeKey: string;
  kind: "public_cash" | "company";
  name: string;
  companyEntityId: string | null;
  currentRegistrationId: string;
  asOfDate: string;
  balanceYuan: string | null;
  hasPendingCorrection: boolean;
  hasAmbiguousHold: boolean;
  isCustodian: boolean;
  allowedOpeningTreatments: PrincipalRepaymentOpeningTreatment[];
  canDeductPostOpening: boolean;
  canRecordHistorical: boolean;
  directConfirmForPostOpening: boolean;
  directConfirmForHistorical: boolean;
  requiresPasswordForPostOpening: boolean;
  requiresPasswordForHistorical: boolean;
  sources: PrincipalRepaymentBackfillSourceBatchOption[];
}

export interface PrincipalRepaymentContributorSummaryOption
  extends ContributorRollingPrincipalSummary {
  contributorKind: PrincipalRepaymentContributorKind;
  contributorName: string;
  contributorId: string | null;
}

export interface PrincipalRepaymentBackfillOptions {
  companies: Array<{ id: string; name: string }>;
  constructionEnterprises: Array<{ id: string; name: string }>;
  existingContributors: PrincipalContributorSuggestion[];
  accounts: PrincipalRepaymentBackfillAccountOption[];
  externalChannel: {
    allowed: boolean;
    directConfirm: boolean;
    requiresPassword: boolean;
  };
  contributorSummaries: PrincipalRepaymentContributorSummaryOption[];
}

export interface PrincipalRepaymentBackfillSourceAllocationItem {
  id: string;
  sourceBatchId: string;
  amountYuan: string;
  sourceBatch: {
    id: string;
    lineNo: number;
    sourceStatus: string;
    sourceName: string | null;
    projectStatus: string;
    projectId: string | null;
    amountYuan: string;
  } | null;
}

export interface PrincipalRepaymentBackfillRecord {
  id: string;
  code: string;
  status: PrincipalRepaymentBackfillStatus;
  statusLabel: string;
  revision: number;
  contributorKey: string;
  contributorKind: PrincipalRepaymentContributorKind;
  contributorId: string | null;
  contributorNameSnapshot: string;
  amountYuan: string;
  paidOn: string;
  paymentChannel: PrincipalRepaymentPaymentChannel;
  paymentChannelLabel: string;
  openingTreatment: PrincipalRepaymentOpeningTreatment;
  openingTreatmentLabel: string;
  anchorAsOfDate: string | null;
  accountId: string | null;
  scopeKey: string | null;
  accountName: string | null;
  companyEntityId: string | null;
  externalChannelLabel: string | null;
  thirdPartyPayeeEnabled: boolean;
  actualPayeeName: string | null;
  thirdPartyPayeeBasis: string | null;
  evidenceReference: string;
  evidenceFileId: string | null;
  evidenceFile: PrincipalRepaymentEvidenceFile | null;
  note: string | null;
  registrationId: string | null;
  registrationVersion: number | null;
  reversalRegistrationId: string | null;
  reversalRegistrationVersion: number | null;
  sourceAllocations: PrincipalRepaymentBackfillSourceAllocationItem[];
  createdByUserId: string;
  createdByName: string;
  createdAt: string;
  confirmedAt: string | null;
  confirmedByUserId: string | null;
  confirmedByName: string | null;
  reviewNote: string | null;
  returnedAt: string | null;
  returnedByUserId: string | null;
  returnedByName: string | null;
  returnReason: string | null;
  cancelledAt: string | null;
  cancelledByUserId: string | null;
  cancelledByName: string | null;
  cancelReason: string | null;
  reversedAt: string | null;
  reversedByUserId: string | null;
  reversedByName: string | null;
  reversalReason: string | null;
  currentHandlerNames?: string[];
  currentHandlerMode?: "single" | "any" | "all";
  currentHandlerSubtitle?: string | null;
  canConfirm: boolean;
  canReturn: boolean;
  canWithdraw?: boolean;
  canEditDraft?: boolean;
  canResubmit: boolean;
  canCancel: boolean;
  canReverse: boolean;
  reversalBlockedReason: string | null;
  currentAccountRegistrationId: string | null;
  contributorSummary: ContributorRollingPrincipalSummary | null;
}

export interface PrincipalRepaymentBackfillListResponse {
  items: PrincipalRepaymentBackfillRecord[];
  readOnly: boolean;
}

export interface PrincipalRepaymentContributorPreviewResponse {
  contributorKey: string;
  ledger: ContributorRollingPrincipalLedger;
  preview: BackfillImpactPreview | null;
}

export interface PrincipalRepaymentSourceAllocationInput {
  sourceBatchId: string;
  amountYuan: string;
}

export interface CreatePrincipalRepaymentBackfillInput {
  idempotencyKey: string;
  contributorKind: PrincipalRepaymentContributorKind;
  contributorId?: string | null;
  contributorName?: string | null;
  amountYuan: string;
  paidOn: string;
  paymentChannel: PrincipalRepaymentPaymentChannel;
  openingTreatment: PrincipalRepaymentOpeningTreatment;
  scopeKey?: string | null;
  expectedRegistrationId?: string | null;
  externalChannelLabel?: string | null;
  sourceAllocations?: PrincipalRepaymentSourceAllocationInput[];
  thirdPartyPayeeEnabled: boolean;
  actualPayeeName?: string | null;
  thirdPartyPayeeBasis?: string | null;
  evidenceReference: string;
  evidenceFileId?: string | null;
  note?: string | null;
  confirmationPassword?: string;
}

export interface ResubmitPrincipalRepaymentBackfillInput {
  expectedRevision: number;
  contributorKind: PrincipalRepaymentContributorKind;
  contributorId?: string | null;
  contributorName?: string | null;
  amountYuan: string;
  paidOn: string;
  paymentChannel: PrincipalRepaymentPaymentChannel;
  openingTreatment: PrincipalRepaymentOpeningTreatment;
  scopeKey?: string | null;
  expectedRegistrationId?: string | null;
  externalChannelLabel?: string | null;
  sourceAllocations?: PrincipalRepaymentSourceAllocationInput[];
  thirdPartyPayeeEnabled: boolean;
  actualPayeeName?: string | null;
  thirdPartyPayeeBasis?: string | null;
  evidenceReference: string;
  evidenceFileId?: string | null;
  note?: string | null;
}

export interface ConfirmPrincipalRepaymentBackfillInput {
  expectedRevision: number;
  reviewNote: string;
  expectedRegistrationId?: string | null;
  sourceAllocations?: PrincipalRepaymentSourceAllocationInput[];
  confirmationPassword?: string;
  idempotencyKey?: string;
}

export interface ReturnPrincipalRepaymentBackfillInput {
  expectedRevision: number;
  returnReason: string;
}

export type UpdatePrincipalRepaymentBackfillDraftInput = Omit<
  ResubmitPrincipalRepaymentBackfillInput,
  "expectedRevision"
> & {
  expectedRevision?: number;
};

export interface WithdrawPrincipalRepaymentBackfillInput {
  reason?: string;
  note?: string;
}

export interface CancelPrincipalRepaymentBackfillInput {
  expectedRevision?: number;
  cancelReason?: string;
  reason?: string;
  note?: string;
}

export interface ReversePrincipalRepaymentBackfillInput {
  expectedRegistrationId?: string | null;
  idempotencyKey: string;
  reason: string;
  confirmationPassword: string;
}

export interface ListPrincipalRepaymentBackfillsQuery {
  status?: PrincipalRepaymentBackfillStatus;
  paymentChannel?: PrincipalRepaymentPaymentChannel;
  openingTreatment?: PrincipalRepaymentOpeningTreatment;
  scopeKey?: string;
  contributorKey?: string;
  includeReversed?: boolean;
  keyword?: string;
}

export interface ContributorPrincipalPreviewQuery {
  contributorKey: string;
  amountYuan?: string;
  paidOn?: string;
  excludeBackfillId?: string;
}

async function parseJson<T>(response: Response, fallback: string): Promise<T> {
  if (response.ok) return response.json() as Promise<T>;
  const body = await response.json().catch(() => null);
  const requestId = extractResponseRequestId(response.headers, body);
  throw new Error(extractApiErrorMessage(body, response.status, fallback, requestId));
}

export async function fetchPrincipalRepaymentBackfillOptions(): Promise<PrincipalRepaymentBackfillOptions> {
  return parseJson<PrincipalRepaymentBackfillOptions>(
    await apiFetch("/principal-repayment-backfills/options"),
    "已归还本金补录选项读取失败，请刷新后重试"
  );
}

export async function fetchPrincipalRepaymentContributorPreview(
  query: ContributorPrincipalPreviewQuery
): Promise<PrincipalRepaymentContributorPreviewResponse> {
  const params = new URLSearchParams();
  params.set("contributorKey", query.contributorKey);
  if (query.amountYuan?.trim()) params.set("amountYuan", query.amountYuan.trim());
  if (query.paidOn?.trim()) params.set("paidOn", query.paidOn.trim());
  if (query.excludeBackfillId?.trim()) {
    params.set("excludeBackfillId", query.excludeBackfillId.trim());
  }
  return parseJson<PrincipalRepaymentContributorPreviewResponse>(
    await apiFetch(`/principal-repayment-backfills/contributor-preview?${params.toString()}`),
    "出资方本金滚动抵扣预览读取失败，请稍后重试"
  );
}

export async function fetchPrincipalRepaymentBackfills(
  query?: ListPrincipalRepaymentBackfillsQuery
): Promise<PrincipalRepaymentBackfillListResponse> {
  const params = new URLSearchParams();
  if (query?.status) params.set("status", query.status);
  if (query?.paymentChannel) params.set("paymentChannel", query.paymentChannel);
  if (query?.openingTreatment) params.set("openingTreatment", query.openingTreatment);
  if (query?.scopeKey?.trim()) params.set("scopeKey", query.scopeKey.trim());
  if (query?.contributorKey?.trim()) params.set("contributorKey", query.contributorKey.trim());
  if (query?.includeReversed === false) params.set("includeReversed", "false");
  if (query?.keyword?.trim()) params.set("keyword", query.keyword.trim());
  const suffix = params.toString() ? `?${params.toString()}` : "";
  return parseJson<PrincipalRepaymentBackfillListResponse>(
    await apiFetch(`/principal-repayment-backfills${suffix}`),
    "已归还本金补录列表读取失败，请刷新后重试"
  );
}

export async function fetchPrincipalRepaymentBackfillDetail(
  id: string
): Promise<PrincipalRepaymentBackfillRecord> {
  return parseJson<PrincipalRepaymentBackfillRecord>(
    await apiFetch(`/principal-repayment-backfills/${encodeURIComponent(id)}`),
    "已归还本金补录详情读取失败，请刷新后重试"
  );
}

export async function uploadPrincipalRepaymentBackfillEvidence(
  file: File,
  idempotencyKey: string
): Promise<PrincipalRepaymentEvidenceFile> {
  const form = new FormData();
  form.append("idempotencyKey", idempotencyKey);
  form.append("file", file, file.name);
  return parseJson<PrincipalRepaymentEvidenceFile>(
    await apiFetch("/principal-repayment-backfills/evidence-file-uploads", {
      method: "POST",
      body: form
    }),
    "已归还本金凭证上传失败，请重新选择文件"
  );
}

export async function createPrincipalRepaymentBackfill(
  input: CreatePrincipalRepaymentBackfillInput
): Promise<PrincipalRepaymentBackfillRecord> {
  return parseJson<PrincipalRepaymentBackfillRecord>(
    await apiFetch("/principal-repayment-backfills", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "已归还本金补录提交失败，请核对内容后重试"
  );
}

export async function confirmPrincipalRepaymentBackfill(
  id: string,
  input: ConfirmPrincipalRepaymentBackfillInput
): Promise<PrincipalRepaymentBackfillRecord> {
  return parseJson<PrincipalRepaymentBackfillRecord>(
    await apiFetch(`/principal-repayment-backfills/${encodeURIComponent(id)}/confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "财务主管复核确认失败，请核对后重试"
  );
}

export async function returnPrincipalRepaymentBackfill(
  id: string,
  input: ReturnPrincipalRepaymentBackfillInput
): Promise<PrincipalRepaymentBackfillRecord> {
  return parseJson<PrincipalRepaymentBackfillRecord>(
    await apiFetch(`/principal-repayment-backfills/${encodeURIComponent(id)}/return`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "退回补录单失败，请刷新后重试"
  );
}

export async function withdrawPrincipalRepaymentBackfill(
  id: string,
  input?: WithdrawPrincipalRepaymentBackfillInput
): Promise<PrincipalRepaymentBackfillRecord> {
  return parseJson<PrincipalRepaymentBackfillRecord>(
    await apiFetch(`/principal-repayment-backfills/${encodeURIComponent(id)}/withdraw`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input ?? {})
    }),
    "撤回已归还本金补录单失败，请刷新后重试"
  );
}

export async function updatePrincipalRepaymentBackfillDraft(
  id: string,
  input: UpdatePrincipalRepaymentBackfillDraftInput
): Promise<PrincipalRepaymentBackfillRecord> {
  return parseJson<PrincipalRepaymentBackfillRecord>(
    await apiFetch(`/principal-repayment-backfills/${encodeURIComponent(id)}/draft`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "保存已归还本金补录草稿失败，请核对内容后重试"
  );
}

export async function resubmitPrincipalRepaymentBackfill(
  id: string,
  input: ResubmitPrincipalRepaymentBackfillInput
): Promise<PrincipalRepaymentBackfillRecord> {
  return parseJson<PrincipalRepaymentBackfillRecord>(
    await apiFetch(`/principal-repayment-backfills/${encodeURIComponent(id)}/resubmit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "修改重提已归还本金补录失败，请核对内容后重试"
  );
}

export async function cancelPrincipalRepaymentBackfill(
  id: string,
  input?: CancelPrincipalRepaymentBackfillInput
): Promise<PrincipalRepaymentBackfillRecord> {
  return parseJson<PrincipalRepaymentBackfillRecord>(
    await apiFetch(`/principal-repayment-backfills/${encodeURIComponent(id)}/cancel`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input ?? {})
    }),
    "作废放弃补录单失败，请刷新后重试"
  );
}

export async function reversePrincipalRepaymentBackfill(
  id: string,
  input: ReversePrincipalRepaymentBackfillInput
): Promise<PrincipalRepaymentBackfillRecord> {
  return parseJson<PrincipalRepaymentBackfillRecord>(
    await apiFetch(`/principal-repayment-backfills/${encodeURIComponent(id)}/reverse`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "冲销作废失败，请核对账户状态与本人密码后重试"
  );
}
