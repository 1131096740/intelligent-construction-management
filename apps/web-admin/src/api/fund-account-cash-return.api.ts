import { apiFetch } from "./api-fetch";
import { formatApiErrorMessage } from "./error-message";

export type ProjectCashReturnSourceKind = "inside_contract" | "outside_contract" | "other";

export interface ProjectCashReturnOptions {
  canRegister: boolean;
  project: { id: string; code: string; name: string };
  publicCash: {
    accountId: string | null;
    currentRegistrationId: string | null;
    balanceYuan: string | null;
    pendingReview: boolean;
    isCustodian: boolean;
    needsCustodianSetup?: boolean;
    canRegister: boolean;
  };
  insideContracts: Array<{
    id: string;
    code: string;
    name: string;
    counterparty: string;
    companyEntityId: string | null;
    companyEntityName: string | null;
  }>;
  outsideContracts: Array<{
    id: string;
    code: string;
    counterpartyName: string;
    affiliateName: string;
  }>;
  companies: Array<{ id: string; name: string }>;
}

export interface ProjectCashReturnRecord {
  id: string;
  code: string;
  project: { id: string; code: string; name: string };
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
  evidenceFile: {
    id: string;
    originalName: string;
    mimeType: string;
    sizeBytes: number;
  } | null;
  note: string | null;
  createdByName: string;
  createdAt: string;
  status: "active" | "reversed";
  statusLabel: string;
  reversedAt: string | null;
  reversedByName: string | null;
  reversalReason: string | null;
  canReverse: boolean;
  reversible: boolean;
  reverseBlockedReason: string | null;
}

export interface ProjectCashReturnListResponse {
  publicCash: {
    currentRegistrationId: string | null;
    balanceYuan: string | null;
    pendingReview: boolean;
    needsCustodianSetup?: boolean;
    canRegister: boolean;
  };
  items: ProjectCashReturnRecord[];
}

export interface RegisterProjectCashReturnInput {
  expectedRegistrationId: string;
  idempotencyKey: string;
  projectId: string;
  sourceKind: ProjectCashReturnSourceKind;
  contractId?: string;
  affiliateContractFactId?: string;
  linkedCompanyEntityId?: string;
  counterpartyName?: string;
  grossReturnedAmountYuan: string;
  netCashReceivedYuan: string;
  handlingFeeYuan: string;
  receivedOn: string;
  reduceOriginalCost: boolean;
  evidenceReference: string;
  evidenceFileId?: string;
  note?: string;
}

export interface ReverseProjectCashReturnInput {
  expectedRegistrationId: string;
  idempotencyKey: string;
  reason: string;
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
  throw new ProjectCashReturnApiError(
    formatApiErrorMessage(typeof body?.message === "string" ? body.message : "", response.status, fallback),
    definiteNoWrite
  );
}

export async function fetchProjectCashReturnOptions(projectId: string) {
  const qs = new URLSearchParams({ projectId });
  return parseJsonOrThrow<ProjectCashReturnOptions>(
    await apiFetch(`/project-cash-returns/options?${qs}`),
    "项目现金回流选项读取失败，请刷新后重试"
  );
}

export async function fetchProjectCashReturns(query?: { projectId?: string; includeReversed?: boolean }) {
  const params = new URLSearchParams();
  if (query?.projectId) params.set("projectId", query.projectId);
  if (query?.includeReversed === false) params.set("includeReversed", "false");
  const suffix = params.toString() ? `?${params.toString()}` : "";
  return parseJsonOrThrow<ProjectCashReturnListResponse>(
    await apiFetch(`/project-cash-returns${suffix}`),
    "项目现金回流列表读取失败，请刷新后重试"
  );
}

export async function uploadProjectCashReturnEvidence(file: File, idempotencyKey: string) {
  const form = new FormData();
  form.append("idempotencyKey", idempotencyKey);
  form.append("file", file, file.name);
  return parseJsonOrThrow<{ id: string; originalName: string; mimeType: string; sizeBytes: number }>(
    await apiFetch("/project-cash-returns/evidence-file-uploads", {
      method: "POST",
      body: form
    }),
    "现金回流凭证上传失败，请重新选择文件"
  );
}

export async function registerProjectCashReturn(input: RegisterProjectCashReturnInput) {
  const data = await parseJsonOrThrow<{
    id: string;
    code: string;
    idempotencyKey: string;
    registrationId: string;
    sourceBatchId: string;
    registeredBalanceYuan: string;
  }>(
    await apiFetch("/project-cash-returns", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "项目现金回流登记失败，请核对后重试"
  );
  if (!data?.id || !data.registrationId || !data.sourceBatchId || data.idempotencyKey !== input.idempotencyKey) {
    throw new Error("项目现金回流回执尚未确认，请按原内容核对");
  }
  return data;
}

export async function reverseProjectCashReturn(id: string, input: ReverseProjectCashReturnInput) {
  return parseJsonOrThrow<{
    id: string;
    code: string;
    status: "reversed";
    reversedAt: string;
    reversalRegistrationId: string;
    registeredBalanceYuan: string;
  }>(
    await apiFetch(`/project-cash-returns/${encodeURIComponent(id)}/reversals`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "项目现金回流冲销失败，请核对公共现金可用余额后重试"
  );
}
