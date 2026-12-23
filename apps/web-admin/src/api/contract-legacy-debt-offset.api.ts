import { apiFetch } from "./api-fetch";
import { extractApiErrorMessage, extractResponseRequestId } from "./error-message";
import type {
  FundReceiptEvidenceFile,
  FundReceiptStatus
} from "./fund-account-advance.api";

export type ContractLegacyDebtOffsetSourceKind =
  | "inside_contract"
  | "outside_contract";

export type ContractLegacyDebtOffsetStatus = FundReceiptStatus | "draft";

export interface LegacyDebtOffsetInsideContractOption {
  id: string;
  code: string;
  name: string;
  counterparty: string;
  companyEntityId: string | null;
  companyEntityName: string | null;
  settledCostYuan: string;
  occupiedOffsetYuan: string;
  remainingOffsettableYuan: string;
}

export interface LegacyDebtOffsetOutsideContractOption {
  selectionKey: string;
  recordType: "affiliate_fact" | "contract";
  id: string;
  code: string;
  name: string;
  counterparty: string;
  affiliateName: string;
  settledCostYuan: string;
  occupiedOffsetYuan: string;
  remainingOffsettableYuan: string;
}

export interface ContractLegacyDebtOffsetOptions {
  projects: Array<{ id: string; code: string; name: string }>;
  project: { id: string; code: string; name: string } | null;
  insideContracts: LegacyDebtOffsetInsideContractOption[];
  outsideContracts: LegacyDebtOffsetOutsideContractOption[];
  companies: Array<{ id: string; name: string }>;
  directConfirmRequiresPassword: boolean;
  canCreate: boolean;
}

export interface ContractLegacyDebtOffsetRecord {
  id: string;
  code: string;
  status: ContractLegacyDebtOffsetStatus;
  statusLabel: string;
  revision: number;
  project: { id: string; code: string; name: string };
  sourceKind: ContractLegacyDebtOffsetSourceKind;
  sourceKindLabel: string;
  contractId: string | null;
  affiliateContractFactId: string | null;
  contractCodeSnapshot: string | null;
  contractNameSnapshot: string | null;
  linkedCompanyEntityId: string | null;
  linkedCompanyNameSnapshot: string | null;
  supplierName: string;
  legacyProjectName: string;
  amountCents: string;
  amountYuan: string;
  occurredOn: string;
  evidenceReference: string;
  evidenceFile: FundReceiptEvidenceFile | null;
  note: string | null;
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
  canWithdraw?: boolean;
  canEditDraft?: boolean;
  canResubmit: boolean;
  canCancel: boolean;
  canReverse: boolean;
  contractCostPosition?: {
    paperSettledYuan: string;
    confirmedOffsetYuan: string;
    pendingOffsetYuan: string;
    cashReturnOffsetYuan: string;
    remainingOffsettableYuan: string;
  };
}

export interface ContractLegacyDebtOffsetListResponse {
  items: ContractLegacyDebtOffsetRecord[];
  summary: {
    confirmedCount: number;
    pendingCount: number;
    totalConfirmedAmountCents: string;
    totalConfirmedAmountYuan: string;
    totalPendingAmountCents: string;
    totalPendingAmountYuan: string;
    bySupplier: Array<{
      supplierName: string;
      count: number;
      totalAmountCents: string;
      totalAmountYuan: string;
    }>;
    byLegacyProject: Array<{
      legacyProjectName: string;
      count: number;
      totalAmountCents: string;
      totalAmountYuan: string;
    }>;
  };
  canCreate: boolean;
  isFinanceDirector: boolean;
}

export interface ContractLegacyDebtOffsetSummaryResponse {
  contractId: string | null;
  affiliateContractFactId: string | null;
  paperSettledCents: string;
  paperSettledYuan: string;
  confirmedOffsetCents: string;
  confirmedOffsetYuan: string;
  pendingOffsetCents: string;
  pendingOffsetYuan: string;
  cashReturnOffsetCents: string;
  cashReturnOffsetYuan: string;
  realProjectCostCents: string;
  realProjectCostYuan: string;
  remainingOffsettableCents: string;
  remainingOffsettableYuan: string;
  confirmedCount: number;
  pendingCount: number;
  canCreate: boolean;
  items: ContractLegacyDebtOffsetRecord[];
}

export interface CreateContractLegacyDebtOffsetInput {
  projectId: string;
  sourceKind: ContractLegacyDebtOffsetSourceKind;
  contractId?: string | null;
  affiliateContractFactId?: string | null;
  linkedCompanyEntityId?: string | null;
  supplierName?: string | null;
  legacyProjectName: string;
  amountYuan: string;
  occurredOn: string;
  evidenceReference: string;
  evidenceFileId?: string | null;
  note?: string | null;
  confirmationPassword?: string;
  idempotencyKey: string;
}

export interface ResubmitContractLegacyDebtOffsetInput {
  expectedRevision: number;
  projectId: string;
  sourceKind: ContractLegacyDebtOffsetSourceKind;
  contractId?: string | null;
  affiliateContractFactId?: string | null;
  linkedCompanyEntityId?: string | null;
  supplierName?: string | null;
  legacyProjectName: string;
  amountYuan: string;
  occurredOn: string;
  evidenceReference: string;
  evidenceFileId?: string | null;
  note?: string | null;
}

export type UpdateContractLegacyDebtOffsetDraftInput = Omit<
  ResubmitContractLegacyDebtOffsetInput,
  "expectedRevision"
> & {
  expectedRevision?: number;
};

export interface WithdrawContractLegacyDebtOffsetInput {
  reason?: string;
  note?: string;
}

export interface CancelContractLegacyDebtOffsetInput {
  expectedRevision?: number;
  cancelReason?: string;
  reason?: string;
  note?: string;
}

async function parseJsonOrThrow<T>(
  response: Response,
  fallback: string
): Promise<T> {
  if (response.ok) return response.json() as Promise<T>;
  const body = await response.json().catch(() => null);
  throw new Error(
    extractApiErrorMessage(
      body,
      response.status,
      fallback,
      extractResponseRequestId(response.headers, body)
    )
  );
}

export async function fetchContractLegacyDebtOffsetOptions(
  projectId?: string
): Promise<ContractLegacyDebtOffsetOptions> {
  const qs = projectId ? `?${new URLSearchParams({ projectId })}` : "";
  return parseJsonOrThrow<ContractLegacyDebtOffsetOptions>(
    await apiFetch(`/contract-legacy-debt-offsets/options${qs}`),
    "老项目旧欠抵扣核销选项读取失败，请刷新后重试"
  );
}

export async function fetchContractLegacyDebtOffsets(query?: {
  projectId?: string;
  contractId?: string;
  affiliateContractFactId?: string;
  supplierName?: string;
  legacyProjectName?: string;
  status?: ContractLegacyDebtOffsetStatus;
  includeReversed?: boolean;
}): Promise<ContractLegacyDebtOffsetListResponse> {
  const params = new URLSearchParams();
  if (query?.projectId) params.set("projectId", query.projectId);
  if (query?.contractId) params.set("contractId", query.contractId);
  if (query?.affiliateContractFactId) {
    params.set("affiliateContractFactId", query.affiliateContractFactId);
  }
  if (query?.supplierName) params.set("supplierName", query.supplierName);
  if (query?.legacyProjectName) {
    params.set("legacyProjectName", query.legacyProjectName);
  }
  if (query?.status) params.set("status", query.status);
  if (query?.includeReversed === false) params.set("includeReversed", "false");
  const suffix = params.toString() ? `?${params.toString()}` : "";
  return parseJsonOrThrow<ContractLegacyDebtOffsetListResponse>(
    await apiFetch(`/contract-legacy-debt-offsets${suffix}`),
    "老项目旧欠抵扣核销台账读取失败，请刷新后重试"
  );
}

export async function fetchContractLegacyDebtOffsetSummary(query: {
  contractId?: string;
  affiliateContractFactId?: string;
}): Promise<ContractLegacyDebtOffsetSummaryResponse> {
  const params = new URLSearchParams();
  if (query.contractId) params.set("contractId", query.contractId);
  if (query.affiliateContractFactId) {
    params.set("affiliateContractFactId", query.affiliateContractFactId);
  }
  return parseJsonOrThrow<ContractLegacyDebtOffsetSummaryResponse>(
    await apiFetch(`/contract-legacy-debt-offsets/contract-summary?${params}`),
    "合同老项目旧欠抵扣汇总读取失败"
  );
}

export async function fetchContractLegacyDebtOffsetDetail(
  id: string
): Promise<ContractLegacyDebtOffsetRecord> {
  return parseJsonOrThrow<ContractLegacyDebtOffsetRecord>(
    await apiFetch(`/contract-legacy-debt-offsets/${encodeURIComponent(id)}`),
    "老项目旧欠抵扣核销详情读取失败"
  );
}

export async function uploadContractLegacyDebtOffsetEvidence(
  file: File,
  idempotencyKey: string
): Promise<FundReceiptEvidenceFile> {
  const form = new FormData();
  form.append("idempotencyKey", idempotencyKey);
  form.append("file", file, file.name);
  return parseJsonOrThrow<FundReceiptEvidenceFile>(
    await apiFetch("/contract-legacy-debt-offsets/evidence-file-uploads", {
      method: "POST",
      body: form
    }),
    "老项目旧欠抵扣佐证文件上传失败"
  );
}

export async function createContractLegacyDebtOffset(
  input: CreateContractLegacyDebtOffsetInput
): Promise<ContractLegacyDebtOffsetRecord> {
  return parseJsonOrThrow<ContractLegacyDebtOffsetRecord>(
    await apiFetch("/contract-legacy-debt-offsets", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    }),
    "老项目旧欠抵扣核销提交失败"
  );
}

export async function withdrawContractLegacyDebtOffset(
  id: string,
  input?: WithdrawContractLegacyDebtOffsetInput
): Promise<ContractLegacyDebtOffsetRecord> {
  return parseJsonOrThrow<ContractLegacyDebtOffsetRecord>(
    await apiFetch(
      `/contract-legacy-debt-offsets/${encodeURIComponent(id)}/withdraw`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input ?? {})
      }
    ),
    "撤回核销单失败"
  );
}

export async function updateContractLegacyDebtOffsetDraft(
  id: string,
  input: UpdateContractLegacyDebtOffsetDraftInput
): Promise<ContractLegacyDebtOffsetRecord> {
  return parseJsonOrThrow<ContractLegacyDebtOffsetRecord>(
    await apiFetch(
      `/contract-legacy-debt-offsets/${encodeURIComponent(id)}/draft`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input)
      }
    ),
    "保存核销草稿失败"
  );
}

export async function resubmitContractLegacyDebtOffset(
  id: string,
  input: ResubmitContractLegacyDebtOffsetInput
): Promise<ContractLegacyDebtOffsetRecord> {
  return parseJsonOrThrow<ContractLegacyDebtOffsetRecord>(
    await apiFetch(
      `/contract-legacy-debt-offsets/${encodeURIComponent(id)}/resubmit`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input)
      }
    ),
    "修改重提失败"
  );
}

export async function confirmContractLegacyDebtOffset(
  id: string,
  input: { expectedRevision: number; reviewNote: string }
): Promise<ContractLegacyDebtOffsetRecord> {
  return parseJsonOrThrow<ContractLegacyDebtOffsetRecord>(
    await apiFetch(
      `/contract-legacy-debt-offsets/${encodeURIComponent(id)}/confirm`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input)
      }
    ),
    "复核确认失败"
  );
}

export async function returnContractLegacyDebtOffset(
  id: string,
  input: { expectedRevision: number; returnReason: string }
): Promise<ContractLegacyDebtOffsetRecord> {
  return parseJsonOrThrow<ContractLegacyDebtOffsetRecord>(
    await apiFetch(
      `/contract-legacy-debt-offsets/${encodeURIComponent(id)}/return`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input)
      }
    ),
    "退回核销单失败"
  );
}

export async function cancelContractLegacyDebtOffset(
  id: string,
  input?: CancelContractLegacyDebtOffsetInput
): Promise<ContractLegacyDebtOffsetRecord> {
  return parseJsonOrThrow<ContractLegacyDebtOffsetRecord>(
    await apiFetch(
      `/contract-legacy-debt-offsets/${encodeURIComponent(id)}/cancel`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input ?? {})
      }
    ),
    "作废放弃失败"
  );
}

export async function reverseContractLegacyDebtOffset(
  id: string,
  input: {
    reversalReason: string;
    confirmationPassword: string;
    idempotencyKey: string;
  }
): Promise<ContractLegacyDebtOffsetRecord> {
  return parseJsonOrThrow<ContractLegacyDebtOffsetRecord>(
    await apiFetch(
      `/contract-legacy-debt-offsets/${encodeURIComponent(id)}/reversals`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input)
      }
    ),
    "冲销作废失败"
  );
}
