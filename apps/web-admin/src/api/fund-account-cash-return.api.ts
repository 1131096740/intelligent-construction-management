import { apiFetch } from "./api-fetch";
import { extractApiErrorMessage, extractResponseRequestId } from "./error-message";
import type {
  FundReceiptEvidenceFile,
  FundReceiptOpeningTreatment,
  FundReceiptStatus
} from "./fund-account-advance.api";

export type ProjectCashReturnSourceKind = "inside_contract" | "outside_contract" | "other";
export type ProjectCashReturnAttributionScope = "project" | "company_pool";

export interface ProjectCashReturnInsideContractOption {
  id: string;
  code: string;
  name: string;
  counterparty: string;
  companyEntityId: string | null;
  companyEntityName: string | null;
  hasConfirmedSettlement?: boolean;
  unsettledHistoricalAdvanceWarning?: boolean;
}

export interface ProjectCashReturnOutsideContractOption {
  id: string;
  linkType?: "affiliate_fact" | "affiliate_contract";
  affiliateContractFactId?: string | null;
  contractId?: string | null;
  code: string;
  name?: string;
  counterpartyName: string;
  affiliateName: string;
  hasConfirmedSettlement?: boolean;
  unsettledHistoricalAdvanceWarning?: boolean;
}

export interface ProjectCashReturnOptions {
  canRegister: boolean;
  project: { id: string; code: string; name: string } | null;
  publicCash: {
    accountId: string | null;
    currentRegistrationId: string | null;
    asOfDate: string | null;
    balanceYuan: string | null;
    pendingReview: boolean;
    isCustodian: boolean;
    needsCustodianSetup?: boolean;
    canRegister: boolean;
    allowedOpeningTreatments?: FundReceiptOpeningTreatment[];
    canRegisterPostOpening?: boolean;
    canRegisterHistorical?: boolean;
    directConfirmForHistorical?: boolean;
    requiresPasswordForHistorical?: boolean;
  };
  insideContracts: ProjectCashReturnInsideContractOption[];
  outsideContracts: ProjectCashReturnOutsideContractOption[];
  companies: Array<{ id: string; name: string }>;
}

export interface ProjectCashReturnRecord {
  id: string;
  code: string;
  status: FundReceiptStatus;
  statusLabel: string;
  openingTreatment: FundReceiptOpeningTreatment;
  openingTreatmentLabel: string;
  anchorAsOfDate: string;
  revision: number;
  registrationId: string | null;
  currentAccountRegistrationId?: string | null;
  sourceBatchId: string | null;
  attributionScope?: ProjectCashReturnAttributionScope;
  attributionScopeLabel?: string;
  handlingFeeScopeLabel?: string;
  project: { id: string; code: string; name: string } | null;
  sourceKind: ProjectCashReturnSourceKind;
  sourceKindLabel: string;
  contractId: string | null;
  affiliateContractFactId: string | null;
  contractCodeSnapshot: string | null;
  contractNameSnapshot: string | null;
  linkedCompanyEntityId: string | null;
  linkedCompanyNameSnapshot: string | null;
  counterpartyName: string | null;
  grossReturnedAmountCents: string;
  grossReturnedAmountYuan: string;
  handlingFeeAmountCents: string;
  handlingFeeAmountYuan: string;
  netCashReceivedCents: string;
  netCashReceivedYuan: string;
  receivedOn: string;
  reduceOriginalCost: boolean;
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

export interface ProjectCashReturnListResponse {
  publicCash: {
    accountId?: string | null;
    currentRegistrationId: string | null;
    asOfDate?: string | null;
    balanceYuan: string | null;
    pendingReview: boolean;
    isCustodian?: boolean;
    needsCustodianSetup?: boolean;
    canRegister: boolean;
    allowedOpeningTreatments?: FundReceiptOpeningTreatment[];
    canRegisterPostOpening?: boolean;
    canRegisterHistorical?: boolean;
    directConfirmForHistorical?: boolean;
    requiresPasswordForHistorical?: boolean;
  };
  items: ProjectCashReturnRecord[];
}

export interface RegisterProjectCashReturnInput {
  expectedRegistrationId?: string | null;
  openingTreatment?: FundReceiptOpeningTreatment;
  idempotencyKey: string;
  attributionScope?: ProjectCashReturnAttributionScope;
  projectId?: string | null;
  sourceKind: ProjectCashReturnSourceKind;
  contractId?: string | null;
  affiliateContractFactId?: string | null;
  linkedCompanyEntityId?: string | null;
  counterpartyName?: string | null;
  grossReturnedAmountYuan: string;
  netCashReceivedYuan: string;
  handlingFeeYuan: string;
  receivedOn: string;
  reduceOriginalCost: boolean;
  evidenceReference: string;
  evidenceFileId?: string | null;
  note?: string | null;
  confirmationPassword?: string;
}

export interface ResubmitProjectCashReturnInput {
  expectedRevision: number;
  openingTreatment?: FundReceiptOpeningTreatment;
  attributionScope?: ProjectCashReturnAttributionScope;
  projectId?: string | null;
  sourceKind: ProjectCashReturnSourceKind;
  contractId?: string | null;
  affiliateContractFactId?: string | null;
  linkedCompanyEntityId?: string | null;
  counterpartyName?: string | null;
  grossReturnedAmountYuan: string;
  netCashReceivedYuan: string;
  handlingFeeYuan: string;
  receivedOn: string;
  reduceOriginalCost: boolean;
  evidenceReference: string;
  evidenceFileId?: string | null;
  note?: string | null;
}

export interface ConfirmProjectCashReturnInput {
  expectedRevision: number;
  reviewNote: string;
  idempotencyKey?: string;
}

export interface ReturnProjectCashReturnInput {
  expectedRevision: number;
  returnReason: string;
}

export interface WithdrawProjectCashReturnInput {
  expectedRevision?: number;
  reason?: string;
  note?: string;
}

export interface UpdateProjectCashReturnDraftInput {
  expectedRevision?: number;
  openingTreatment?: FundReceiptOpeningTreatment;
  attributionScope?: ProjectCashReturnAttributionScope;
  projectId?: string | null;
  sourceKind: ProjectCashReturnSourceKind;
  contractId?: string | null;
  affiliateContractFactId?: string | null;
  linkedCompanyEntityId?: string | null;
  counterpartyName?: string | null;
  grossReturnedAmountYuan: string;
  netCashReceivedYuan: string;
  handlingFeeYuan: string;
  receivedOn: string;
  reduceOriginalCost: boolean;
  evidenceReference: string;
  evidenceFileId?: string | null;
  note?: string | null;
}

export interface CancelProjectCashReturnInput {
  expectedRevision?: number;
  cancelReason?: string;
  reason?: string;
}

export interface ReverseProjectCashReturnInput {
  expectedRegistrationId?: string | null;
  idempotencyKey: string;
  reason: string;
  confirmationPassword: string;
}

export interface ProjectCashReturnReceiptResponse {
  id: string;
  code: string;
  status: FundReceiptStatus;
  openingTreatment: FundReceiptOpeningTreatment;
  anchorAsOfDate?: string;
  revision?: number;
  idempotencyKey: string;
  registrationId: string | null;
  sourceBatchId: string | null;
  registeredBalanceYuan: string | null;
}

export class ProjectCashReturnApiError extends Error {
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
      body.code === "PROJECT_CASH_RETURN_REJECTED_NO_WRITE");
  const requestId = extractResponseRequestId(response.headers, body);
  throw new ProjectCashReturnApiError(
    extractApiErrorMessage(body, response.status, fallback, requestId),
    definiteNoWrite
  );
}

export async function fetchProjectCashReturnOptions(projectId?: string | null) {
  const qs = projectId ? `?${new URLSearchParams({ projectId })}` : "";
  return parseJsonOrThrow<ProjectCashReturnOptions>(
    await apiFetch(`/project-cash-returns/options${qs}`),
    "项目现金回流选项读取失败，请刷新后重试"
  );
}

export async function fetchProjectCashReturns(query?: {
  attributionScope?: ProjectCashReturnAttributionScope;
  projectId?: string;
  status?: FundReceiptStatus;
  openingTreatment?: FundReceiptOpeningTreatment;
  includeReversed?: boolean;
}) {
  const params = new URLSearchParams();
  if (query?.attributionScope) params.set("attributionScope", query.attributionScope);
  if (query?.projectId) params.set("projectId", query.projectId);
  if (query?.status) params.set("status", query.status);
  if (query?.openingTreatment) params.set("openingTreatment", query.openingTreatment);
  if (query?.includeReversed === false) params.set("includeReversed", "false");
  const suffix = params.toString() ? `?${params.toString()}` : "";
  return parseJsonOrThrow<ProjectCashReturnListResponse>(
    await apiFetch(`/project-cash-returns${suffix}`),
    "项目现金回流列表读取失败，请刷新后重试"
  );
}

export async function fetchProjectCashReturnDetail(id: string) {
  return parseJsonOrThrow<ProjectCashReturnRecord>(
    await apiFetch(`/project-cash-returns/${encodeURIComponent(id)}`),
    "项目现金回流详情读取失败，请刷新后重试"
  );
}

export async function uploadProjectCashReturnEvidence(file: File, idempotencyKey: string) {
  const form = new FormData();
  form.append("idempotencyKey", idempotencyKey);
  form.append("file", file, file.name);
  return parseJsonOrThrow<FundReceiptEvidenceFile>(
    await apiFetch("/project-cash-returns/evidence-file-uploads", {
      method: "POST",
      body: form
    }),
    "现金回流凭证上传失败，请重新选择文件"
  );
}

export async function registerProjectCashReturn(
  input: RegisterProjectCashReturnInput
): Promise<ProjectCashReturnReceiptResponse> {
  const data = await parseJsonOrThrow<ProjectCashReturnReceiptResponse>(
    await apiFetch("/project-cash-returns", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "项目现金回流登记失败，请核对后重试"
  );
  if (!data?.id || data.idempotencyKey !== input.idempotencyKey) {
    throw new Error("项目现金回流回执尚未确认，请按原内容核对");
  }
  if (
    data.status === "confirmed" &&
    data.openingTreatment === "post_opening_add" &&
    (!data.registrationId || !data.sourceBatchId)
  ) {
    throw new Error("项目现金回流回执尚未确认，请按原内容核对");
  }
  return data;
}

export async function confirmProjectCashReturn(
  id: string,
  input: ConfirmProjectCashReturnInput
) {
  return parseJsonOrThrow<ProjectCashReturnRecord>(
    await apiFetch(`/project-cash-returns/${encodeURIComponent(id)}/confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "项目现金回流复核确认失败，请刷新后重试"
  );
}

export async function returnProjectCashReturn(
  id: string,
  input: ReturnProjectCashReturnInput
) {
  return parseJsonOrThrow<ProjectCashReturnRecord>(
    await apiFetch(`/project-cash-returns/${encodeURIComponent(id)}/return`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "项目现金回流退回失败，请刷新后重试"
  );
}

export async function withdrawProjectCashReturn(
  id: string,
  input: WithdrawProjectCashReturnInput = {}
) {
  return parseJsonOrThrow<ProjectCashReturnRecord>(
    await apiFetch(`/project-cash-returns/${encodeURIComponent(id)}/withdraw`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "项目现金回流撤回失败，请刷新后重试"
  );
}

export async function updateProjectCashReturnDraft(
  id: string,
  input: UpdateProjectCashReturnDraftInput
) {
  return parseJsonOrThrow<ProjectCashReturnRecord>(
    await apiFetch(`/project-cash-returns/${encodeURIComponent(id)}/draft`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "项目现金回流草稿保存失败，请核对后重试"
  );
}

export async function resubmitProjectCashReturn(
  id: string,
  input: ResubmitProjectCashReturnInput
) {
  return parseJsonOrThrow<ProjectCashReturnRecord>(
    await apiFetch(`/project-cash-returns/${encodeURIComponent(id)}/resubmit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "项目现金回流重新提交失败，请核对后重试"
  );
}

export async function cancelProjectCashReturn(
  id: string,
  input: CancelProjectCashReturnInput
) {
  return parseJsonOrThrow<ProjectCashReturnRecord>(
    await apiFetch(`/project-cash-returns/${encodeURIComponent(id)}/cancel`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "项目现金回流作废放弃失败，请刷新后重试"
  );
}

export async function reverseProjectCashReturn(id: string, input: ReverseProjectCashReturnInput) {
  return parseJsonOrThrow<{
    id: string;
    code: string;
    status: "reversed";
    reversedAt: string;
    reversalRegistrationId: string | null;
    registeredBalanceYuan: string | null;
  }>(
    await apiFetch(`/project-cash-returns/${encodeURIComponent(id)}/reversals`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "项目现金回流冲销失败，请核对公共现金状态与本人密码后重试"
  );
}
