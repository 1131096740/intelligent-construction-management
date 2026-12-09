import { apiFetch } from "./api-fetch";
import { formatApiErrorMessage } from "./error-message";

async function ensureOk(response: Response, fallback: string) {
  if (response.ok) return;
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  const message =
    body && typeof body === "object" && "message" in body
      ? Array.isArray((body as { message?: unknown }).message)
        ? String((body as { message: unknown[] }).message[0] ?? "")
        : String((body as { message?: unknown }).message ?? "")
      : "";
  throw new Error(formatApiErrorMessage(message, response.status, fallback));
}

export type ExternalContractApplicationType = "outside" | "upward";

export type ExternalContractTypeKey =
  | "material_purchase"
  | "equipment_rental"
  | "labor_subcontract"
  | "professional_subcontract"
  | "generic_contract"
  | "general_settlement"
  | "general_direct_payment";

export type ExternalContractApplicationStatus =
  | "draft"
  | "in_approval"
  | "returned_for_revision"
  | "approved_pending_seal"
  | "seal_approved_pending_archive"
  | "pending_archive_confirm"
  | "effective"
  | "rejected"
  | "abandoned";

export interface ExternalContractApplicationListItem {
  id: string;
  applicationCode: string;
  paperContractNumber: string | null;
  applicationType: ExternalContractApplicationType;
  projectId: string;
  projectName: string;
  contractTypeKey: ExternalContractTypeKey;
  contractName: string;
  affiliateNameSnapshot: string;
  counterpartyName: string;
  companyEntityId: string | null;
  companyEntityNameSnapshot: string | null;
  amountNature: "fixed" | "uncapped";
  amountCents: string | null;
  status: ExternalContractApplicationStatus;
  applicantUserId: string;
  applicantName: string;
  signedAt: string | null;
  materializedAffiliateFactId: string | null;
  materializedAffiliateCompanyContractId: string | null;
  draftFileCount: number;
  signedFileCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface ExternalContractApplicationFileItem {
  id: string;
  fileId: string;
  fileRole: "draft_document" | "signed_archive";
  displayOrder: number;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  uploadedAt: string;
}

export interface ExternalContractApplicationDetail {
  id: string;
  applicationCode: string;
  paperContractNumber: string | null;
  applicationType: ExternalContractApplicationType;
  project: {
    id: string;
    name: string;
    code: string;
    isActive: boolean;
  };
  contractTypeKey: ExternalContractTypeKey;
  contractName: string;
  affiliateAssignmentId: string;
  affiliateNameSnapshot: string;
  affiliateCreditCodeSnapshot: string | null;
  counterpartyName: string;
  counterpartyVersionId: string | null;
  counterpartyContactName: string | null;
  counterpartyContactPhone: string | null;
  counterpartyBankName: string | null;
  counterpartyBankAccountName: string | null;
  counterpartyBankAccountNo: string | null;
  companyEntityId: string | null;
  companyEntityNameSnapshot: string | null;
  companyEntityCreditCodeSnapshot: string | null;
  amountNature: "fixed" | "uncapped";
  amountCents: string | null;
  taxRateBps: number | null;
  summary: string;
  paymentTermsSummary: string | null;
  advanceAllowed: boolean;
  advanceLimitCents: string | null;
  advanceTermsSummary: string | null;
  status: ExternalContractApplicationStatus;
  applicantUserId: string;
  applicantName: string;
  applicantRoleKey: string;
  submittedAt: string | null;
  approvedAt: string | null;
  sealConfirmedByUserId: string | null;
  sealConfirmedByName: string | null;
  sealConfirmedAt: string | null;
  sealComment: string | null;
  signedAt: string | null;
  archiveUploadedByUserId: string | null;
  archiveUploadedByName: string | null;
  archiveUploadedAt: string | null;
  archiveConfirmedByUserId: string | null;
  archiveConfirmedByName: string | null;
  archiveConfirmedAt: string | null;
  archiveSelfConfirmed: boolean;
  archiveSelfConfirmReason: string | null;
  requiresArchiveSelfConfirmReason?: boolean;
  canDirectArchiveConfirm?: boolean;
  materializedAffiliateFactId: string | null;
  materializedAffiliateCompanyContractId: string | null;
  draftFiles: ExternalContractApplicationFileItem[];
  signedFiles: ExternalContractApplicationFileItem[];
  approvalInstance: {
    id: string;
    status: string;
    currentNodeIndex: number;
    frozenNodes: Array<{
      name?: string;
      mode?: string;
      roleKeys?: string[];
      approvedRoleKeys?: string[];
    }>;
    actionLogs: Array<{
      id: string;
      actorUserId: string;
      actorName: string;
      approvedRoleKey: string | null;
      action: string;
      comment: string | null;
      createdAt: string;
    }>;
  } | null;
  ownerContractRisk: {
    status: "clear" | "missing_owner_contract" | "exceeds_owner_contract" | "uncapped_owner_contract";
    ownerContractAmountCents: string;
    downstreamContractAmountCents: string;
    excessAmountCents: string;
    requiresExplicitConfirmation: boolean;
    message: string;
  };
  reviewContext: {
    canReview: boolean;
    isLastApprovalNode: boolean;
    isSelfReview: boolean;
  };
  availableActions: string[];
  createdAt: string;
  updatedAt: string;
}

export interface CreateExternalContractApplicationPayload {
  applicationType: ExternalContractApplicationType;
  projectId: string;
  contractTypeKey: ExternalContractTypeKey;
  contractName: string;
  paperContractNumber?: string;
  counterpartyName?: string;
  counterpartyVersionId?: string;
  counterpartyContactName?: string;
  counterpartyContactPhone?: string;
  counterpartyBankName?: string;
  counterpartyBankAccountName?: string;
  counterpartyBankAccountNo?: string;
  companyEntityId?: string;
  amountNature: "fixed" | "uncapped";
  amountCents?: string;
  taxRateBps?: number;
  summary: string;
  paymentTermsSummary?: string;
  advanceAllowed?: boolean;
  advanceLimitCents?: string;
  advanceTermsSummary?: string;
  draftFileIds?: string[];
}

export type UpdateExternalContractApplicationPayload = Omit<
  CreateExternalContractApplicationPayload,
  "applicationType" | "projectId"
>;

interface RawExternalContractListItem extends Partial<ExternalContractApplicationListItem> {
  partyAName?: string | null;
  partyBName?: string | null;
}

interface RawExternalContractFileItem extends Partial<ExternalContractApplicationFileItem> {
  createdAt?: string;
}

interface RawExternalContractApproval {
  id: string;
  status: string;
  currentNodeIndex: number;
  nodes?: Array<{
    index?: number;
    name?: string;
    mode?: string;
    roleKeys?: string[];
    approvedRoleKeys?: string[];
  }>;
  frozenNodes?: Array<{
    name?: string;
    mode?: string;
    roleKeys?: string[];
    approvedRoleKeys?: string[];
  }>;
  actionLogs?: Array<{
    id: string;
    actorUserId: string;
    actorName: string;
    approvedRoleKey: string | null;
    action: string;
    comment: string | null;
    createdAt: string;
  }>;
}

interface RawExternalContractDetail
  extends Omit<
    Partial<ExternalContractApplicationDetail>,
    "draftFiles" | "signedFiles" | "approvalInstance"
  > {
  projectId?: string;
  projectName?: string;
  projectCode?: string;
  partyAName?: string | null;
  partyBName?: string | null;
  approval?: RawExternalContractApproval | null;
  approvalInstance?: RawExternalContractApproval | null;
  draftFiles?: RawExternalContractFileItem[];
  signedFiles?: RawExternalContractFileItem[];
}

function normalizeListItem(raw: RawExternalContractListItem): ExternalContractApplicationListItem {
  const applicationType = (raw.applicationType ?? "outside") as ExternalContractApplicationType;
  const partyA = raw.affiliateNameSnapshot ?? raw.partyAName ?? "";
  const partyB = raw.counterpartyName ?? raw.partyBName ?? "";
  return {
    id: raw.id ?? "",
    applicationCode: raw.applicationCode ?? "",
    paperContractNumber: raw.paperContractNumber ?? null,
    applicationType,
    projectId: raw.projectId ?? "",
    projectName: raw.projectName ?? "",
    contractTypeKey: (raw.contractTypeKey ?? "generic_contract") as ExternalContractTypeKey,
    contractName: raw.contractName ?? "",
    affiliateNameSnapshot: partyA,
    counterpartyName: partyB,
    companyEntityId: raw.companyEntityId ?? null,
    companyEntityNameSnapshot:
      raw.companyEntityNameSnapshot ?? (applicationType === "upward" ? (partyB || null) : null),
    amountNature: raw.amountNature === "uncapped" ? "uncapped" : "fixed",
    amountCents: raw.amountCents ?? null,
    status: (raw.status ?? "draft") as ExternalContractApplicationStatus,
    applicantUserId: raw.applicantUserId ?? "",
    applicantName: raw.applicantName ?? "",
    signedAt: raw.signedAt ?? null,
    materializedAffiliateFactId: raw.materializedAffiliateFactId ?? null,
    materializedAffiliateCompanyContractId: raw.materializedAffiliateCompanyContractId ?? null,
    draftFileCount: raw.draftFileCount ?? 0,
    signedFileCount: raw.signedFileCount ?? 0,
    createdAt: raw.createdAt ?? "",
    updatedAt: raw.updatedAt ?? ""
  };
}

function normalizeFileItem(
  raw: RawExternalContractFileItem,
  fallbackRole: "draft_document" | "signed_archive"
): ExternalContractApplicationFileItem {
  return {
    id: raw.id ?? "",
    fileId: raw.fileId ?? "",
    fileRole: raw.fileRole ?? fallbackRole,
    displayOrder: raw.displayOrder ?? 0,
    originalName: raw.originalName ?? "",
    mimeType: raw.mimeType ?? "",
    sizeBytes: raw.sizeBytes ?? 0,
    uploadedAt: raw.uploadedAt ?? raw.createdAt ?? ""
  };
}

function normalizeDetail(raw: RawExternalContractDetail): ExternalContractApplicationDetail {
  const rawApproval = raw.approvalInstance ?? raw.approval ?? null;
  const project = raw.project ?? {
    id: raw.projectId ?? "",
    name: raw.projectName ?? "",
    code: raw.projectCode ?? "",
    isActive: true
  };
  return {
    ...(raw as ExternalContractApplicationDetail),
    project,
    affiliateNameSnapshot: raw.affiliateNameSnapshot ?? raw.partyAName ?? "",
    counterpartyName: raw.counterpartyName ?? raw.partyBName ?? "",
    draftFiles: (raw.draftFiles ?? []).map((item) => normalizeFileItem(item, "draft_document")),
    signedFiles: (raw.signedFiles ?? []).map((item) => normalizeFileItem(item, "signed_archive")),
    approvalInstance: rawApproval
      ? {
          id: rawApproval.id,
          status: rawApproval.status,
          currentNodeIndex: rawApproval.currentNodeIndex,
          frozenNodes: rawApproval.frozenNodes ?? rawApproval.nodes ?? [],
          actionLogs: rawApproval.actionLogs ?? []
        }
      : null,
    availableActions: Array.isArray(raw.availableActions) ? raw.availableActions : []
  };
}

export async function listExternalContractApplications(params?: {
  projectId?: string;
  applicationType?: ExternalContractApplicationType;
  status?: string;
}): Promise<ExternalContractApplicationListItem[]> {
  const query = new URLSearchParams();
  if (params?.projectId) query.set("projectId", params.projectId);
  if (params?.applicationType) query.set("applicationType", params.applicationType);
  if (params?.status) query.set("status", params.status);
  const suffix = query.toString() ? `?${query.toString()}` : "";
  const response = await apiFetch(`/external-contract-applications${suffix}`);
  await ensureOk(response, "读取新签表外与对上合同申请列表失败");
  const payload = (await response.json()) as
    | RawExternalContractListItem[]
    | { items?: RawExternalContractListItem[] };
  const items = Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.items)
      ? payload.items
      : [];
  return items.map(normalizeListItem);
}

export async function getExternalContractApplicationDetail(
  applicationId: string
): Promise<ExternalContractApplicationDetail> {
  const response = await apiFetch(
    `/external-contract-applications/${encodeURIComponent(applicationId)}`
  );
  await ensureOk(response, "读取合同审批申请详情失败");
  const payload = (await response.json()) as RawExternalContractDetail;
  return normalizeDetail(payload);
}

export async function uploadExternalContractApplicationFile(
  file: File,
  idempotencyKey?: string
): Promise<{ id: string; originalName: string; sizeBytes: number; mimeType: string }> {
  const form = new FormData();
  form.append("file", file);
  if (idempotencyKey) form.append("idempotencyKey", idempotencyKey);
  const response = await apiFetch("/external-contract-applications/file-uploads", {
    method: "POST",
    body: form
  });
  await ensureOk(response, "上传合同文档失败");
  return (await response.json()) as {
    id: string;
    originalName: string;
    sizeBytes: number;
    mimeType: string;
  };
}

export async function createExternalContractApplication(
  body: CreateExternalContractApplicationPayload
): Promise<{ id: string; applicationCode: string; status: ExternalContractApplicationStatus }> {
  const response = await apiFetch("/external-contract-applications", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  await ensureOk(response, "创建新签合同申请失败");
  return (await response.json()) as {
    id: string;
    applicationCode: string;
    status: ExternalContractApplicationStatus;
  };
}

export async function updateExternalContractApplication(
  applicationId: string,
  body: UpdateExternalContractApplicationPayload
): Promise<{ id: string; applicationCode: string; status: ExternalContractApplicationStatus }> {
  const response = await apiFetch(
    `/external-contract-applications/${encodeURIComponent(applicationId)}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    }
  );
  await ensureOk(response, "更新合同申请草稿失败");
  return (await response.json()) as {
    id: string;
    applicationCode: string;
    status: ExternalContractApplicationStatus;
  };
}

export async function submitExternalContractApplication(
  applicationId: string
): Promise<{
  id: string;
  applicationCode: string;
  status: ExternalContractApplicationStatus;
  approvalInstanceId: string;
}> {
  const response = await apiFetch(
    `/external-contract-applications/${encodeURIComponent(applicationId)}/submit`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({})
    }
  );
  await ensureOk(response, "提交审批失败");
  return (await response.json()) as {
    id: string;
    applicationCode: string;
    status: ExternalContractApplicationStatus;
    approvalInstanceId: string;
  };
}

export async function reviewExternalContractApplication(
  applicationId: string,
  body: {
    decision: "approve" | "return_to_applicant" | "reject";
    comment?: string;
    ownerContractRiskConfirmed?: boolean;
    selfReviewReason?: string;
    confirmationPassword?: string;
  }
): Promise<{ id: string; applicationCode: string; status: ExternalContractApplicationStatus }> {
  const response = await apiFetch(
    `/external-contract-applications/${encodeURIComponent(applicationId)}/review`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    }
  );
  await ensureOk(response, "提交审批意见失败");
  return (await response.json()) as {
    id: string;
    applicationCode: string;
    status: ExternalContractApplicationStatus;
  };
}

export async function withdrawExternalContractApplication(
  applicationId: string,
  reason?: string
): Promise<{ id: string; applicationCode: string; status: ExternalContractApplicationStatus }> {
  const response = await apiFetch(
    `/external-contract-applications/${encodeURIComponent(applicationId)}/withdraw`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason })
    }
  );
  await ensureOk(response, "撤回审批申请失败");
  return (await response.json()) as {
    id: string;
    applicationCode: string;
    status: ExternalContractApplicationStatus;
  };
}

export async function abandonExternalContractApplication(
  applicationId: string,
  reason?: string
): Promise<{ id: string; applicationCode: string; status: ExternalContractApplicationStatus }> {
  const response = await apiFetch(
    `/external-contract-applications/${encodeURIComponent(applicationId)}/abandon`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason })
    }
  );
  await ensureOk(response, "放弃申请失败");
  return (await response.json()) as {
    id: string;
    applicationCode: string;
    status: ExternalContractApplicationStatus;
  };
}

export async function confirmExternalContractSeal(
  applicationId: string,
  body: { confirmationPassword: string; sealComment?: string }
): Promise<{ id: string; applicationCode: string; status: ExternalContractApplicationStatus }> {
  const response = await apiFetch(
    `/external-contract-applications/${encodeURIComponent(applicationId)}/confirm-seal`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    }
  );
  await ensureOk(response, "确认用章完成失败");
  return (await response.json()) as {
    id: string;
    applicationCode: string;
    status: ExternalContractApplicationStatus;
  };
}

export async function uploadExternalContractSignedArchive(
  applicationId: string,
  body: {
    signedAt: string;
    paperContractNumber?: string;
    signedFileIds: string[];
    confirmImmediately?: boolean;
    confirmationPassword?: string;
    selfConfirmReason?: string;
  }
): Promise<{
  id: string;
  applicationCode: string;
  status: ExternalContractApplicationStatus;
  materializedAffiliateFactId?: string | null;
  materializedAffiliateCompanyContractId?: string | null;
}> {
  const response = await apiFetch(
    `/external-contract-applications/${encodeURIComponent(applicationId)}/archive-upload`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    }
  );
  await ensureOk(response, "上传双方签章归档原件失败");
  return (await response.json()) as {
    id: string;
    applicationCode: string;
    status: ExternalContractApplicationStatus;
    materializedAffiliateFactId?: string | null;
    materializedAffiliateCompanyContractId?: string | null;
  };
}

export async function confirmExternalContractArchive(
  applicationId: string,
  body: {
    confirmationPassword: string;
    selfConfirmReason?: string;
    paperContractNumber?: string;
  }
): Promise<{
  id: string;
  applicationCode: string;
  status: ExternalContractApplicationStatus;
  materializedAffiliateFactId: string | null;
  materializedAffiliateCompanyContractId: string | null;
}> {
  const response = await apiFetch(
    `/external-contract-applications/${encodeURIComponent(applicationId)}/archive-confirm`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    }
  );
  await ensureOk(response, "确认归档生效失败");
  return (await response.json()) as {
    id: string;
    applicationCode: string;
    status: ExternalContractApplicationStatus;
    materializedAffiliateFactId: string | null;
    materializedAffiliateCompanyContractId: string | null;
  };
}

export const EXTERNAL_CONTRACT_STATUS_LABELS: Record<ExternalContractApplicationStatus, string> = {
  draft: "草稿",
  in_approval: "审批中",
  returned_for_revision: "退回修改",
  approved_pending_seal: "已通过待用章",
  seal_approved_pending_archive: "待上传双签归档",
  pending_archive_confirm: "待主管确认归档",
  effective: "已归档生效",
  rejected: "已驳回",
  abandoned: "已放弃"
};

export const EXTERNAL_CONTRACT_TYPE_LABELS: Record<ExternalContractTypeKey, string> = {
  material_purchase: "材料采购合同",
  equipment_rental: "设备租赁合同",
  labor_subcontract: "劳务分包合同",
  professional_subcontract: "专业分包合同",
  generic_contract: "通用合同",
  general_settlement: "通用结算类合同",
  general_direct_payment: "通用直接付款合同"
};
