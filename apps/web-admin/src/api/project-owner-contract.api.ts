import type { ProjectContractingMode } from "@jiangkong/shared-domain";
import { apiFetch } from "./api-fetch";
import { extractApiErrorMessage, extractResponseRequestId } from "./error-message";

async function ensureOk(response: Response, fallback: string) {
  if (response.ok) return;
  const body = await response.json().catch(() => null);
  const requestId = extractResponseRequestId(response.headers, body);
  throw new Error(extractApiErrorMessage(body, response.status, fallback, requestId));
}

export type ProjectOwnerContractStatus =
  | "draft"
  | "pending_confirm"
  | "effective"
  | "returned"
  | "withdrawn"
  | "voided"
  | "abandoned";

export interface ProjectOwnerContractSupplementReadModel {
  id: string;
  projectId: string;
  ownerContractId: string;
  supplementCode: string;
  supplementName: string;
  signedAt: string;
  changeDirection: "increase" | "decrease" | "unchanged";
  amountDeltaCents: string;
  summary: string;
  fileId: string;
  fileName?: string | null;
  fileMimeType?: string | null;
  documentVersion: number;
  fileContentSha256Snapshot: string;
  recordedByUserId: string;
  recordedByName?: string;
  recordedByRoleKey: string;
  status: ProjectOwnerContractStatus;
  confirmedByUserId: string | null;
  confirmedByName?: string | null;
  confirmedAt: string | null;
  selfConfirmed: boolean;
  selfConfirmReason: string | null;
  requiresSelfConfirmReason?: boolean;
  returnReason: string | null;
  returnedAt: string | null;
  withdrawReason: string | null;
  withdrawnAt: string | null;
  voidReason: string | null;
  voidedAt: string | null;
  availableActions?: string[];
  createdAt: string;
  updatedAt: string;
}

export interface ProjectOwnerContractItemReadModel {
  id: string;
  projectId: string;
  projectName?: string;
  ownerName: string;
  contractName: string;
  contractCode: string;
  signedAt: string;
  amountNature: "fixed" | "uncapped";
  amountCents: string | null;
  estimatedAmountCents: string | null;
  supplementDeltaCents: string;
  effectiveAmountCents: string | null;
  taxRateBps: number;
  pricingMethod: string;
  paymentTermsSummary: string;
  retentionSummary: string;
  affiliateAssignmentId: string | null;
  affiliateBusinessPartyVersionId: string | null;
  affiliateNameSnapshot: string | null;
  affiliateCreditCodeSnapshot: string | null;
  generalContractorCompanyEntityId?: string | null;
  generalContractorCompanyEntityVersionId?: string | null;
  generalContractorNameSnapshot?: string | null;
  generalContractorCreditCodeSnapshot?: string | null;
  contractorPartyKind?: "external_construction_enterprise" | "self_operated_company";
  contractorPartyName?: string | null;
  fileId: string;
  fileName?: string | null;
  fileMimeType?: string | null;
  documentVersion: number;
  fileContentSha256Snapshot: string | null;
  recordedByUserId: string;
  recordedByName: string;
  recordedByRoleKey: string;
  confirmedByUserId: string | null;
  confirmedByName: string | null;
  confirmedAt: string | null;
  selfConfirmed: boolean;
  selfConfirmReason: string | null;
  requiresSelfConfirmReason: boolean;
  /** @see ProjectOwnerContractStatus */
  status: string;
  returnReason: string | null;
  returnedAt: string | null;
  withdrawReason: string | null;
  withdrawnAt: string | null;
  voidReason: string | null;
  voidedAt: string | null;
  availableActions: string[];
  supplements: ProjectOwnerContractSupplementReadModel[];
  createdAt: string;
  updatedAt: string;
}

export interface ProjectOwnerContractsListResponse {
  project: {
    id: string;
    name: string;
    code: string;
    isActive: boolean;
    contractingMode?: ProjectContractingMode;
  };
  contractingMode?: ProjectContractingMode;
  constructionEnterprise: {
    assignmentId: string;
    name: string;
    unifiedSocialCreditCode: string | null;
  } | null;
  generalContractorCompany?: {
    companyEntityId: string;
    companyEntityVersionId: string;
    name: string;
    creditCode: string | null;
    unifiedSocialCreditCode: string | null;
  } | null;
  availableActions: string[];
  canSelfConfirm: boolean;
  summary: {
    totalCount: number;
    effectiveCount: number;
    pendingConfirmCount: number;
    effectiveFixedTotalCents: string;
    hasUncappedEffective: boolean;
  };
  contracts: ProjectOwnerContractItemReadModel[];
}

export interface VisibleOwnerContractsLedgerResponse {
  summary: {
    totalCount: number;
    effectiveCount: number;
    pendingConfirmCount: number;
    effectiveFixedTotalCents: string;
  };
  contracts: ProjectOwnerContractItemReadModel[];
}

export async function fetchProjectOwnerContracts(
  projectId: string
): Promise<ProjectOwnerContractsListResponse> {
  const response = await apiFetch(
    `/projects/${encodeURIComponent(projectId)}/owner-contracts`
  );
  await ensureOk(response, "读取项目业主主合同失败");
  return response.json();
}

export async function fetchProjectOwnerContractDetail(
  projectId: string,
  ownerContractId: string
): Promise<ProjectOwnerContractItemReadModel> {
  const response = await apiFetch(
    `/projects/${encodeURIComponent(projectId)}/owner-contracts/${encodeURIComponent(ownerContractId)}`
  );
  await ensureOk(response, "读取业主主合同详情失败");
  return response.json();
}

export async function fetchVisibleOwnerContractsLedger(
  projectId?: string
): Promise<VisibleOwnerContractsLedgerResponse> {
  const qs = projectId ? `?projectId=${encodeURIComponent(projectId)}` : "";
  const response = await apiFetch(`/projects/owner-contracts/ledger${qs}`);
  await ensureOk(response, "读取业主主合同台账失败");
  return response.json();
}

export async function uploadProjectOwnerContractFile(
  projectId: string,
  file: File
): Promise<{ id: string; originalName: string }> {
  const form = new FormData();
  form.append("file", file);
  const response = await apiFetch(
    `/projects/${encodeURIComponent(projectId)}/owner-contracts/file-uploads`,
    { method: "POST", body: form }
  );
  await ensureOk(response, "上传业主主合同文件失败");
  return response.json();
}

export async function recordProjectOwnerContract(
  projectId: string,
  payload: {
    ownerName: string;
    contractName: string;
    contractCode: string;
    signedAt: string;
    amountNature?: "fixed" | "uncapped";
    amountCents?: string;
    estimatedAmountCents?: string;
    taxRateBps: number;
    pricingMethod: string;
    paymentTermsSummary: string;
    retentionSummary: string;
    fileId: string;
    confirmImmediately?: boolean;
    confirmationPassword?: string;
    selfConfirmReason?: string;
  }
) {
  const response = await apiFetch(
    `/projects/${encodeURIComponent(projectId)}/owner-contracts`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    }
  );
  await ensureOk(response, "登记业主主合同失败");
  return response.json();
}

export async function confirmProjectOwnerContract(
  projectId: string,
  ownerContractId: string,
  payload: { confirmationPassword: string; selfConfirmReason?: string }
) {
  const response = await apiFetch(
    `/projects/${encodeURIComponent(projectId)}/owner-contracts/${encodeURIComponent(ownerContractId)}/confirmation`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    }
  );
  await ensureOk(response, "确认业主主合同失败");
  return response.json();
}

export async function returnProjectOwnerContract(
  projectId: string,
  ownerContractId: string,
  reason: string
) {
  const response = await apiFetch(
    `/projects/${encodeURIComponent(projectId)}/owner-contracts/${encodeURIComponent(ownerContractId)}/return`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason })
    }
  );
  await ensureOk(response, "退回业主主合同失败");
  return response.json();
}

export async function withdrawProjectOwnerContract(
  projectId: string,
  ownerContractId: string,
  reason?: string
) {
  const response = await apiFetch(
    `/projects/${encodeURIComponent(projectId)}/owner-contracts/${encodeURIComponent(ownerContractId)}/withdraw`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(reason ? { reason } : {})
    }
  );
  await ensureOk(response, "撤回业主主合同失败");
  return response.json();
}

export interface UpdateProjectOwnerContractDraftPayload {
  ownerName?: string;
  contractName?: string;
  contractCode?: string;
  signedAt?: string;
  amountNature?: "fixed" | "uncapped";
  amountCents?: string | null;
  estimatedAmountCents?: string | null;
  taxRateBps?: number;
  pricingMethod?: string;
  paymentTermsSummary?: string;
  retentionSummary?: string;
  fileId?: string;
}

export async function updateProjectOwnerContractDraft(
  projectId: string,
  ownerContractId: string,
  payload: UpdateProjectOwnerContractDraftPayload
) {
  const response = await apiFetch(
    `/projects/${encodeURIComponent(projectId)}/owner-contracts/${encodeURIComponent(ownerContractId)}/draft`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    }
  );
  await ensureOk(response, "保存业主主合同草稿失败");
  return response.json();
}

export async function resubmitProjectOwnerContract(
  projectId: string,
  ownerContractId: string,
  payload: UpdateProjectOwnerContractDraftPayload = {}
) {
  const response = await apiFetch(
    `/projects/${encodeURIComponent(projectId)}/owner-contracts/${encodeURIComponent(ownerContractId)}/resubmit`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    }
  );
  await ensureOk(response, "重新提交业主主合同失败");
  return response.json();
}

export async function abandonProjectOwnerContract(
  projectId: string,
  ownerContractId: string,
  reason?: string
) {
  const response = await apiFetch(
    `/projects/${encodeURIComponent(projectId)}/owner-contracts/${encodeURIComponent(ownerContractId)}/abandon`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(reason ? { reason } : {})
    }
  );
  await ensureOk(response, "放弃业主主合同草稿失败");
  return response.json();
}

export async function voidProjectOwnerContract(
  projectId: string,
  ownerContractId: string,
  payload: { confirmationPassword: string; reason: string }
) {
  const response = await apiFetch(
    `/projects/${encodeURIComponent(projectId)}/owner-contracts/${encodeURIComponent(ownerContractId)}/void`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    }
  );
  await ensureOk(response, "作废业主主合同失败");
  return response.json();
}

export async function recordProjectOwnerContractSupplement(
  projectId: string,
  ownerContractId: string,
  payload: {
    supplementCode: string;
    supplementName: string;
    signedAt: string;
    changeDirection: "increase" | "decrease" | "unchanged";
    amountDeltaCents?: string;
    summary: string;
    fileId: string;
    confirmImmediately?: boolean;
    confirmationPassword?: string;
    selfConfirmReason?: string;
  }
) {
  const response = await apiFetch(
    `/projects/${encodeURIComponent(projectId)}/owner-contracts/${encodeURIComponent(ownerContractId)}/supplements`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    }
  );
  await ensureOk(response, "登记业主主合同补充协议失败");
  return response.json();
}

export async function confirmProjectOwnerContractSupplement(
  projectId: string,
  ownerContractId: string,
  supplementId: string,
  payload: { confirmationPassword: string; selfConfirmReason?: string }
) {
  const response = await apiFetch(
    `/projects/${encodeURIComponent(projectId)}/owner-contracts/${encodeURIComponent(ownerContractId)}/supplements/${encodeURIComponent(supplementId)}/confirmation`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    }
  );
  await ensureOk(response, "确认业主主合同补充协议失败");
  return response.json();
}

export async function returnProjectOwnerContractSupplement(
  projectId: string,
  ownerContractId: string,
  supplementId: string,
  reason: string
) {
  const response = await apiFetch(
    `/projects/${encodeURIComponent(projectId)}/owner-contracts/${encodeURIComponent(ownerContractId)}/supplements/${encodeURIComponent(supplementId)}/return`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason })
    }
  );
  await ensureOk(response, "退回业主主合同补充协议失败");
  return response.json();
}

export async function withdrawProjectOwnerContractSupplement(
  projectId: string,
  ownerContractId: string,
  supplementId: string,
  reason?: string
) {
  const response = await apiFetch(
    `/projects/${encodeURIComponent(projectId)}/owner-contracts/${encodeURIComponent(ownerContractId)}/supplements/${encodeURIComponent(supplementId)}/withdraw`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(reason ? { reason } : {})
    }
  );
  await ensureOk(response, "撤回业主主合同补充协议失败");
  return response.json();
}

export interface UpdateProjectOwnerContractSupplementDraftPayload {
  supplementCode?: string;
  supplementName?: string;
  signedAt?: string;
  changeDirection?: "increase" | "decrease" | "unchanged";
  amountDeltaCents?: string | null;
  summary?: string;
  fileId?: string;
}

export async function updateProjectOwnerContractSupplementDraft(
  projectId: string,
  ownerContractId: string,
  supplementId: string,
  payload: UpdateProjectOwnerContractSupplementDraftPayload
) {
  const response = await apiFetch(
    `/projects/${encodeURIComponent(projectId)}/owner-contracts/${encodeURIComponent(ownerContractId)}/supplements/${encodeURIComponent(supplementId)}/draft`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    }
  );
  await ensureOk(response, "保存补充协议草稿失败");
  return response.json();
}

export async function resubmitProjectOwnerContractSupplement(
  projectId: string,
  ownerContractId: string,
  supplementId: string,
  payload: UpdateProjectOwnerContractSupplementDraftPayload = {}
) {
  const response = await apiFetch(
    `/projects/${encodeURIComponent(projectId)}/owner-contracts/${encodeURIComponent(ownerContractId)}/supplements/${encodeURIComponent(supplementId)}/resubmit`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    }
  );
  await ensureOk(response, "重新提交补充协议失败");
  return response.json();
}

export async function abandonProjectOwnerContractSupplement(
  projectId: string,
  ownerContractId: string,
  supplementId: string,
  reason?: string
) {
  const response = await apiFetch(
    `/projects/${encodeURIComponent(projectId)}/owner-contracts/${encodeURIComponent(ownerContractId)}/supplements/${encodeURIComponent(supplementId)}/abandon`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(reason ? { reason } : {})
    }
  );
  await ensureOk(response, "放弃补充协议草稿失败");
  return response.json();
}

export async function voidProjectOwnerContractSupplement(
  projectId: string,
  ownerContractId: string,
  supplementId: string,
  payload: { confirmationPassword: string; reason: string }
) {
  const response = await apiFetch(
    `/projects/${encodeURIComponent(projectId)}/owner-contracts/${encodeURIComponent(ownerContractId)}/supplements/${encodeURIComponent(supplementId)}/void`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    }
  );
  await ensureOk(response, "作废业主主合同补充协议失败");
  return response.json();
}
