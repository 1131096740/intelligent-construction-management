import type { NotionBillDocument } from "@jiangkong/shared-domain";
import { apiFetch } from "./api-fetch";
import type { SimpleContractFile, SimpleContractForm } from "./simple-contract-workbench.api";

export type SimpleTakeoverStatus =
  | "draft"
  | "pending_finance"
  | "pending_review"
  | "returned"
  | "confirmed"
  | "voided"
  | "abandoned";

export interface SimpleTakeoverListItem {
  takeoverId: string;
  contractId: string;
  contractVersionId: string;
  projectId: string;
  projectName: string;
  contractNo: string;
  contractName: string;
  contractTypeKey: string;
  contractRelationship?: "in_ledger" | "affiliate" | "upward";
  partyAName?: string;
  counterparty: string;
  amountNature?: "fixed" | "uncapped";
  amountYuan: number | null;
  historicalSettledYuan: number;
  historicalPaidYuan: number;
  signedScanCount: number;
  takeoverStatus: SimpleTakeoverStatus;
  reviewComment: string | null;
  abandonReason?: string | null;
  abandonedAt?: string | null;
  createdByName: string;
  canEdit: boolean;
  canDeleteDraft?: boolean;
  canAbandon?: boolean;
  canFinanceReview: boolean;
  canReview: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface SimpleTakeoverSnapshot {
  takeover: {
    id: string;
    projectId: string;
    projectName: string;
    contractId: string;
    contractVersionId: string;
    takeoverStatus: SimpleTakeoverStatus;
    reviewComment: string | null;
    abandonReason?: string | null;
    abandonedAt?: string | null;
    historicalSettledYuan: number;
    historicalPaidYuan: number;
    financeConfirmedByName: string | null;
    financeConfirmedAt: string | null;
    historicalInitialSettlementId: string | null;
    submittedAt: string | null;
    confirmedAt: string | null;
    createdAt: string;
    updatedAt: string;
  };
  contract: {
    id: string;
    code: string | null;
    temporaryCode: string | null;
    name: string;
    contractTypeKey: string | null;
    counterparty: string;
    companyEntityName: string | null;
    source: string;
  };
  version: {
    id: string;
    versionNo: number;
    status: string;
    draftRevision: number;
    amountCents: string;
    amountYuan: string | null;
    effectiveAt: string | null;
    taxFactsFrozenAt: string | null;
  };
  form: SimpleContractForm;
  notionBill: NotionBillDocument;
  signedScans: SimpleContractFile[];
  canEdit: boolean;
  canDeleteDraft?: boolean;
  canAbandon?: boolean;
  canFinanceReview: boolean;
  canReview: boolean;
  requiresFinanceSelfReview?: boolean;
  requiresReviewSelfReview?: boolean;
  readiness: {
    canSaveDraft: boolean;
    canExportBill: boolean;
    hasCoreFields: boolean;
    hasSignedScans: boolean;
    canSubmitReview: boolean;
    missingForReview: string[];
  };
}

class SimpleTakeoverApiError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SimpleTakeoverApiError";
  }
}

async function readError(response: Response, fallback: string) {
  try {
    const payload = (await response.json()) as { message?: string | string[] };
    const message = Array.isArray(payload.message) ? payload.message[0] : payload.message;
    if (message?.trim()) return message.trim();
  } catch {
    // Keep Chinese fallback when body is not JSON.
  }
  return fallback;
}

async function json<T>(response: Response, fallback: string): Promise<T> {
  if (!response.ok) throw new SimpleTakeoverApiError(await readError(response, fallback));
  return (await response.json()) as T;
}

async function blob(response: Response, fallback: string): Promise<Blob> {
  if (!response.ok) throw new SimpleTakeoverApiError(await readError(response, fallback));
  return response.blob();
}

const enc = encodeURIComponent;

export interface SimpleTakeoverProjectParties {
  projectId: string;
  constructionEnterprise: {
    businessPartyId: string;
    name: string;
    creditCode: string | null;
  } | null;
  participatingCompanies: Array<{
    companyEntityId: string;
    companyName: string;
    companyCreditCode: string | null;
    effectiveFrom: string;
    status: "active" | "scheduled_inactive";
  }>;
}

export async function fetchSimpleTakeoverProjectParties(projectId: string) {
  return json<SimpleTakeoverProjectParties>(
    await apiFetch(`/contract-takeovers/simple/project-parties?projectId=${enc(projectId)}`),
    "读取项目签约主体失败"
  );
}

export async function listSimpleTakeovers(filters: { projectId?: string; status?: string } = {}) {
  const query = new URLSearchParams();
  if (filters.projectId) query.set("projectId", filters.projectId);
  if (filters.status) query.set("status", filters.status);
  const suffix = query.toString() ? `?${query.toString()}` : "";
  return json<SimpleTakeoverListItem[]>(
    await apiFetch(`/contract-takeovers/simple${suffix}`),
    "读取历史合同接管列表失败"
  );
}

export async function createSimpleTakeover(payload: {
  projectId: string;
  form: Partial<SimpleContractForm>;
  notionBill?: NotionBillDocument;
  historicalSettledYuan?: number;
  historicalPaidYuan?: number;
}) {
  return json<SimpleTakeoverSnapshot>(
    await apiFetch("/contract-takeovers/simple", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    }),
    "创建历史合同接管草稿失败"
  );
}

export async function fetchSimpleTakeover(takeoverId: string) {
  return json<SimpleTakeoverSnapshot>(
    await apiFetch(`/contract-takeovers/simple/${enc(takeoverId)}`),
    "读取历史合同接管详情失败"
  );
}

export async function saveSimpleTakeover(
  takeoverId: string,
  payload: {
    form: SimpleContractForm;
    notionBill: NotionBillDocument;
    historicalSettledYuan: number;
    historicalPaidYuan: number;
  }
) {
  return json<SimpleTakeoverSnapshot>(
    await apiFetch(`/contract-takeovers/simple/${enc(takeoverId)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    }),
    "保存历史合同接管草稿失败"
  );
}

export async function uploadSimpleTakeoverSignedScan(takeoverId: string, file: File) {
  const body = new FormData();
  body.append("file", file);
  return json<{
    file: SimpleContractFile;
    signedScans: SimpleContractFile[];
    readiness: SimpleTakeoverSnapshot["readiness"];
  }>(
    await apiFetch(`/contract-takeovers/simple/${enc(takeoverId)}/files`, {
      method: "POST",
      body
    }),
    "上传已签合同扫描件失败"
  );
}

export async function removeSimpleTakeoverSignedScan(takeoverId: string, fileId: string) {
  return json<{
    signedScans: SimpleContractFile[];
    readiness: SimpleTakeoverSnapshot["readiness"];
  }>(
    await apiFetch(`/contract-takeovers/simple/${enc(takeoverId)}/files/${enc(fileId)}`, {
      method: "DELETE"
    }),
    "删除已签合同扫描件失败"
  );
}

export async function fetchSimpleTakeoverSignedScanBlob(takeoverId: string, fileId: string, download = false) {
  return blob(
    await apiFetch(
      `/contract-takeovers/simple/${enc(takeoverId)}/files/${enc(fileId)}${download ? "?download=1" : ""}`
    ),
    "读取已签合同扫描件失败"
  );
}

export async function importSimpleTakeoverBill(takeoverId: string, file: File) {
  const body = new FormData();
  body.append("file", file);
  return json<{ notionBill: NotionBillDocument }>(
    await apiFetch(`/contract-takeovers/simple/${enc(takeoverId)}/bill/import-xlsx`, {
      method: "POST",
      body
    }),
    "导入历史合同清单失败"
  );
}

export async function exportSimpleTakeoverBill(takeoverId: string, notionBill: NotionBillDocument, contractName: string) {
  return blob(
    await apiFetch(`/contract-takeovers/simple/${enc(takeoverId)}/bill/export-xlsx`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ notionBill, contractName })
    }),
    "导出历史合同清单失败"
  );
}

export async function submitSimpleTakeoverReview(takeoverId: string) {
  return json<SimpleTakeoverSnapshot>(
    await apiFetch(`/contract-takeovers/simple/${enc(takeoverId)}/submit-review`, {
      method: "POST"
    }),
    "推送财务核对失败"
  );
}

export async function confirmSimpleTakeoverFinance(
  takeoverId: string,
  payload: {
    historicalSettledYuan: number;
    historicalPaidYuan: number;
    confirmationPassword?: string;
    selfReviewReason?: string;
  }
) {
  return json<SimpleTakeoverSnapshot>(
    await apiFetch(`/contract-takeovers/simple/${enc(takeoverId)}/finance-confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    }),
    "财务确认期初金额失败"
  );
}

export async function rejectSimpleTakeoverFinance(takeoverId: string, reason: string) {
  return json<SimpleTakeoverSnapshot>(
    await apiFetch(`/contract-takeovers/simple/${enc(takeoverId)}/finance-reject`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason })
    }),
    "财务退回修改失败"
  );
}

export async function rejectSimpleTakeoverReview(takeoverId: string, reason: string) {
  return json<SimpleTakeoverSnapshot>(
    await apiFetch(`/contract-takeovers/simple/${enc(takeoverId)}/reject-review`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason })
    }),
    "退回历史合同接管失败"
  );
}

export async function approveSimpleTakeoverReview(
  takeoverId: string,
  payload?: { confirmationPassword?: string; selfReviewReason?: string }
) {
  return json<SimpleTakeoverSnapshot>(
    await apiFetch(`/contract-takeovers/simple/${enc(takeoverId)}/approve-review`, {
      method: "POST",
      ...(payload
        ? {
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload)
          }
        : {})
    }),
    "复核通过并归档历史合同失败"
  );
}

export async function abandonSimpleTakeover(
  takeoverId: string,
  payload: { action: "delete_pristine_draft" | "abandon_application"; reason?: string }
) {
  return json<{
    takeoverId: string;
    status: "deleted" | "abandoned";
    action: "delete_pristine_draft" | "abandon_application";
    abandonedAt: string | null;
    alreadyEnded?: boolean;
  }>(
    await apiFetch(`/contract-takeovers/simple/${enc(takeoverId)}/abandonment`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    }),
    payload.action === "delete_pristine_draft" ? "删除历史合同接管草稿失败" : "放弃历史合同接管申请失败"
  );
}
