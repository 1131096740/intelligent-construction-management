import type {
  ExternalContractApplicationDetail,
  ExternalContractApplicationFileItem
} from "../../api/external-contract-application.api";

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

type RawExternalContractDetail = Omit<
  Partial<ExternalContractApplicationDetail>,
  "draftFiles" | "signedFiles" | "approvalInstance"
> & {
  projectId?: string;
  projectName?: string;
  projectCode?: string;
  partyAName?: string | null;
  partyBName?: string | null;
  approval?: RawExternalContractApproval | null;
  approvalInstance?: RawExternalContractApproval | null;
  draftFiles?: RawExternalContractFileItem[];
  signedFiles?: RawExternalContractFileItem[];
};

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

export function normalizeExternalContractDetail(
  detail: ExternalContractApplicationDetail
): ExternalContractApplicationDetail {
  const raw = detail as unknown as RawExternalContractDetail;
  const rawApproval = raw.approvalInstance ?? raw.approval ?? null;
  const project = raw.project ?? {
    id: raw.projectId ?? "",
    name: raw.projectName ?? "",
    code: raw.projectCode ?? "",
    isActive: true
  };
  return {
    ...detail,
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
