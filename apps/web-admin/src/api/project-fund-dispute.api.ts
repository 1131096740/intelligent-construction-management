import { apiFetch } from "./api-fetch";
import { extractApiErrorMessage, extractResponseRequestId } from "./error-message";

export interface ProjectFundDisputeCapabilities {
  read: boolean;
  prepare: boolean;
  submit: boolean;
  attest: boolean;
  confirm: boolean;
  return: boolean;
}

export interface ProjectFundDisputeEntryReadModel {
  id: string;
  disputeId: string;
  sequenceNo: number;
  revision: number;
  entryKind: "establish" | "increase" | "release" | "technical_reversal";
  adjustsEntryId: string | null;
  amountCents: string;
  occurredAt: string;
  disputeSummary: string;
  resolutionBasisSummary: string | null;
  evidenceLevel: "A" | "B";
  evidenceFileId: string;
  evidenceSha256: string;
  status: "draft" | "submitted" | "attested" | "confirmed" | "returned" | "abandoned" | "cancelled";
  fingerprint: string;
  preparedByUserId: string;
  handlerName?: string | null;
  createdAt?: string | null;
  submittedByUserId: string | null;
  attestedByUserId: string | null;
  confirmedByUserId: string | null;
  confirmedAt: string | null;
  returnReason: string | null;
  canDeleteDraft?: boolean;
  canWithdraw?: boolean;
  canAbandon?: boolean;
  replacements: Array<{ operatingImpactEntryId: string; amountCents: string }>;
}

export interface ProjectFundDisputeReadModel {
  id: string;
  businessCode: string;
  disputeKind: "upstream" | "downstream" | "inter_subject" | "external_restriction";
  counterpartyKind: string;
  counterpartyId: string;
  counterpartyNameSnapshot: string;
  fundHolderKind: "construction_enterprise" | "participating_company";
  fundHolderId: string;
  custodianCompanyName?: string | null;
  handlerName?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  basisKind: string;
  basisBusinessIdOrEvidenceSha256: string;
  referenceCode: string;
  entries: ProjectFundDisputeEntryReadModel[];
}

export interface ProjectFundDisputeWorkbenchReadModel {
  projectId: string;
  capabilities: ProjectFundDisputeCapabilities;
  disputes: ProjectFundDisputeReadModel[];
}

async function readResponse<T>(response: Response, fallback: string): Promise<T> {
  if (response.ok) return response.json() as Promise<T>;
  let body: unknown = null;
  try {
    body = await response.clone().json();
  } catch {
    body = null;
  }
  const requestId = extractResponseRequestId(response.headers, body);
  throw new Error(extractApiErrorMessage(body, response.status, fallback, requestId));
}

async function read<T>(path: string, fallback: string): Promise<T> {
  return readResponse<T>(await apiFetch(path), fallback);
}

export function fetchProjectFundDisputeWorkbench(
  projectId: string,
  disputeId?: string
) {
  const query = new URLSearchParams({ projectId });
  if (disputeId) query.set("disputeId", disputeId);
  return read<ProjectFundDisputeWorkbenchReadModel>(
    `/project-fund-disputes/workbench?${query.toString()}`,
    "加载一般争议资金工作台失败"
  );
}

export async function fetchProjectFundDisputeCapabilities(projectId: string) {
  return (await fetchProjectFundDisputeWorkbench(projectId)).capabilities;
}

export function saveProjectFundDisputeDraft(body: Record<string, unknown>) {
  return apiFetch("/project-fund-disputes/drafts", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  }).then((response) => readResponse<ProjectFundDisputeEntryReadModel>(
    response,
    "保存一般争议资金草稿失败"
  ));
}

export function transitionProjectFundDispute(
  entryId: string,
  body: {
    action: "submit" | "attest" | "confirm" | "return";
    expectedRevision: number;
    expectedFingerprint: string;
    idempotencyKey: string;
    reason?: string;
  }
) {
  return apiFetch(
    `/project-fund-disputes/entries/${encodeURIComponent(entryId)}/transition`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    }
  ).then((response) => readResponse<ProjectFundDisputeEntryReadModel>(
    response,
    "处理一般争议资金失败"
  ));
}

export function deleteProjectFundDisputeDraft(entryId: string, expectedRevision: number) {
  return apiFetch(
    `/project-fund-disputes/entries/${encodeURIComponent(entryId)}/draft-deletion`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ expectedRevision })
    }
  ).then((response) => readResponse<{ id: string; deleted: boolean }>(
    response,
    "删除争议冻结资金草稿失败"
  ));
}

export function withdrawProjectFundDisputeEntry(
  entryId: string,
  body: {
    expectedRevision?: number;
    expectedFingerprint?: string;
    idempotencyKey?: string;
    reason?: string;
  }
) {
  return apiFetch(
    `/project-fund-disputes/entries/${encodeURIComponent(entryId)}/withdraw`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    }
  ).then((response) => readResponse<ProjectFundDisputeEntryReadModel>(
    response,
    "撤回争议冻结资金失败"
  ));
}

export function abandonProjectFundDisputeEntry(
  entryId: string,
  body: {
    expectedRevision?: number;
    expectedFingerprint?: string;
    idempotencyKey?: string;
    reason?: string;
  }
) {
  return apiFetch(
    `/project-fund-disputes/entries/${encodeURIComponent(entryId)}/abandon`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    }
  ).then((response) => readResponse<ProjectFundDisputeEntryReadModel>(
    response,
    "放弃争议冻结资金草稿失败"
  ));
}
