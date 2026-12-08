import { apiFetch } from "./api-fetch";
import { formatApiErrorMessage } from "./error-message";
import type { BusinessEntryFrozenSnapshot, DetailActionReadModel } from "@jiangkong/shared-domain";

export type SettlementTemplateVersionStatus = "draft" | "submitted" | "published" | "stopped" | "discarded";
export type SettlementTemplatePreviewStatus =
  | "queued"
  | "processing"
  | "succeeded"
  | "failed"
  | "stale";

export interface SettlementTemplateInspectionReadModel {
  sheetName: string;
  columns: string[];
  missingColumns: string[];
  duplicateColumns: string[];
  hasPrintArea: boolean;
  handlerSignatureRow: number | null;
  reviewerSignatureRow: number | null;
  blockingErrors: string[];
  warnings: string[];
  sourceRevision?: number;
}

export interface SettlementTemplatePreviewReadModel {
  id: string;
  status: SettlementTemplatePreviewStatus;
  sourceRevision: number;
  errorMessage: string | null;
  hasPreviewXlsx: boolean;
  hasPreviewPdf: boolean;
}

export interface SettlementTemplateVersionReadModel {
  id: string;
  settlementTemplateId: string;
  versionNo: number;
  status: SettlementTemplateVersionStatus;
  draftRevision: number;
  submissionEntrySnapshot?: BusinessEntryFrozenSnapshot | null;
  publicationEntrySnapshot?: BusinessEntryFrozenSnapshot | null;
  workbenchActions?: string[];
  compatibleContractTypeKeys: string[];
  compatibleAmountRoles: string[];
  compatiblePricingModes: string[];
  columnSchema: Record<string, unknown>;
  printRules: Record<string, unknown>;
  evidenceRules: Record<string, unknown>;
  anomalyRules: Record<string, unknown>;
  inspectionReport: SettlementTemplateInspectionReadModel | null;
  inspectionRevision: number | null;
  hasSourceXlsx: boolean;
  hasPreviewXlsx: boolean;
  hasPreviewPdf: boolean;
  changeSummary: string | null;
  publishedAt: string | null;
  stoppedAt: string | null;
  createdAt?: string;
  updatedAt?: string;
  discardedAt?: string | null;
  discardedByUserId?: string | null;
  discardReason?: string | null;
  availableActions?: DetailActionReadModel[];
  blockedReasons?: string[];
  latestPreview?: SettlementTemplatePreviewReadModel | null;
}

export interface SettlementTemplateReadModel {
  id: string;
  name: string;
  code: string;
  createdAt: string;
  updatedAt: string;
  versions: SettlementTemplateVersionReadModel[];
}

export interface SettlementTemplateDetailReadModel {
  template: Omit<SettlementTemplateReadModel, "versions">;
  versions: SettlementTemplateVersionReadModel[];
}

export interface SettlementTemplateCompatibilityPayload {
  compatibleContractTypeKeys: string[];
  compatibleAmountRoles: string[];
  compatiblePricingModes: string[];
}

export interface CreateSettlementTemplatePayload extends SettlementTemplateCompatibilityPayload {
  name: string;
  code: string;
  xlsxFileId: string;
  columnSchema: Record<string, unknown>;
  printRules: Record<string, unknown>;
  evidenceRules: Record<string, unknown>;
  anomalyRules: Record<string, unknown>;
}

export interface UpdateSettlementTemplateVersionPayload
  extends Partial<SettlementTemplateCompatibilityPayload> {
  expectedRevision: number;
  xlsxFileId?: string;
  columnSchema?: Record<string, unknown>;
  printRules?: Record<string, unknown>;
  evidenceRules?: Record<string, unknown>;
  anomalyRules?: Record<string, unknown>;
}

export interface SettlementTemplateRecommendationChoice {
  templateVersionId: string;
  templateName: string;
  templateCode: string;
  versionNo: number;
  reasons: string[];
}

export type SettlementTemplateRecommendationReadModel =
  | {
      selectionMode: "automatic";
      selected: SettlementTemplateRecommendationChoice;
      choices: SettlementTemplateRecommendationChoice[];
    }
  | {
      selectionMode: "choice_required";
      selected: null;
      choices: SettlementTemplateRecommendationChoice[];
    };

export function listSettlementTemplates(includeHistory = false) {
  return readJson<SettlementTemplateReadModel[]>(
    `/settlement-templates${includeHistory ? "?includeHistory=true" : ""}`
  );
}

export function getSettlementTemplate(templateId: string, includeHistory = false) {
  return readJson<SettlementTemplateDetailReadModel>(
    `/settlement-templates/${encodeURIComponent(templateId)}${includeHistory ? "?includeHistory=true" : ""}`
  );
}

export function fetchSettlementTemplateRecommendations(
  projectId: string,
  contractVersionId: string
) {
  return readJson<SettlementTemplateRecommendationReadModel>(
    `/settlement-workbench/projects/${encodeURIComponent(projectId)}/contract-versions/${encodeURIComponent(contractVersionId)}/template-recommendations`
  );
}

async function readJson<T>(path: string): Promise<T> {
  const response = await apiFetch(path);
  await ensureOk(response, "读取结算模板失败");
  return response.json() as Promise<T>;
}

async function ensureOk(response: Response, fallback: string) {
  if (response.ok) return;
  let message = `${fallback}：${response.status}`;
  try {
    const data = (await response.clone().json()) as { message?: unknown };
    const detail = Array.isArray(data.message)
      ? data.message.filter((item): item is string => typeof item === "string").join("；")
      : typeof data.message === "string"
        ? data.message
        : "";
    message = formatApiErrorMessage(detail, response.status, fallback);
  } catch {
    // 非 JSON 响应保留中文状态码兜底。
  }
  throw new Error(message);
}
