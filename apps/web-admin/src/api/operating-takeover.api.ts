import type { OperatingTakeoverSceneDefinition } from "@jiangkong/shared-domain";
import { apiFetch } from "./api-fetch";
import { extractApiErrorMessage, extractResponseRequestId } from "./error-message";

export type OperatingTakeoverSceneReadModel = OperatingTakeoverSceneDefinition;

export type OperatingTakeoverProfession = "contract" | "finance";

export interface OperatingTakeoverBatchReadModel {
  id: string;
  projectId: string;
  batchNo: string;
  sourceFileId: string | null;
  sourceFileName: string | null;
  sceneKeys: string[];
  status: string;
  revision: number;
  totalRows: number;
  readyRows: number;
  blockedRows: number;
  warningRows: number;
  createdAt: string | null;
}

export interface OperatingTakeoverAttachmentGroupReadModel {
  id: string;
  rowId: string | null;
  purpose: string;
  links: Array<{ id: string; fileId: string }>;
}

export interface OperatingTakeoverRowReadModel {
  id: string;
  rowNo: number;
  sceneKey: string;
  definitionVersion: number;
  values: Record<string, unknown>;
  amountYuan: string | null;
  evidenceLevel: string;
  reviewStatus: string;
  duplicateStatus: string;
  duplicateNote: string | null;
  reviewConclusion: string | null;
  revision: number;
  issues: Array<{ message: string; severity: string }>;
  attachmentGroups: OperatingTakeoverAttachmentGroupReadModel[];
}

export interface OperatingTakeoverConfirmedProfessionReadModel {
  profession: OperatingTakeoverProfession;
  confirmedByUserId: string;
  confirmedByName: string;
  confirmedAt: string;
  revision: number;
}

export interface OperatingTakeoverDetailReadModel extends OperatingTakeoverBatchReadModel {
  canDeleteDraft?: boolean;
  canWithdraw?: boolean;
  canResubmit?: boolean;
  rows: OperatingTakeoverRowReadModel[];
  attachmentGroups?: OperatingTakeoverAttachmentGroupReadModel[];
  confirmations: Array<{ profession: string; revision: number; confirmedAt: string }>;
  requiredProfessions?: OperatingTakeoverProfession[];
  confirmedProfessions?: OperatingTakeoverConfirmedProfessionReadModel[];
  missingProfessions?: OperatingTakeoverProfession[];
  canActivateNow?: boolean;
  activateBlockedReason?: string | null;
  activation: { status: string; generatedFactIds: string[]; gapRowIds: string[] } | null;
}

export interface OperatingTakeoverPrecheckReadModel {
  summary: { totalRows: number; readyRows: number; blockedRows: number; warningRows: number };
  rows: Array<{ rowNo: number; sceneKey: string; definitionVersion: number | null; values: Record<string, unknown>; issues: Array<{ message: string; severity: string }> }>;
  zeroWrites: true;
  importFingerprint: string;
}

export interface OperatingTakeoverSourceFileReadModel {
  id: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  uploadedByUserId: string;
  createdAt: string;
}

export interface HistoricalFinancialTakeoverBatchReadModel {
  id: string;
  projectId: string;
  asOfDate: string;
  status: "prepared" | "applied_inactive" | "attested" | "activated" | "compensated";
  revision: number;
  manifestFingerprint: string;
  totalRows: number;
  levelARows: number;
  levelBRows: number;
  gapRows: number;
  blockedRows: number;
  createdAt: string;
}

async function ensureOk(response: Response, fallback: string): Promise<void> {
  if (!response.ok) {
    let payload: unknown = null;
    try {
      const body = (await response.clone().json()) as {
        message?: unknown;
        errors?: unknown;
        issues?: unknown;
        requestId?: unknown;
      };
      const combinedErrors = [
        ...(Array.isArray(body.errors) ? body.errors : []),
        ...(Array.isArray(body.issues) ? body.issues : [])
      ];
      payload = combinedErrors.length > 0 ? { ...body, errors: combinedErrors } : body;
    } catch {
      payload = null;
    }
    const requestId = extractResponseRequestId(response.headers, payload);
    throw new Error(extractApiErrorMessage(payload, response.status, fallback, requestId));
  }
}

async function readJson<T>(requestPath: string, fallback: string): Promise<T> {
  const response = await apiFetch(requestPath);
  await ensureOk(response, fallback);
  return response.json() as Promise<T>;
}

async function postJson<T>(requestPath: string, body: unknown, fallback: string): Promise<T> {
  const response = await apiFetch(requestPath, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  await ensureOk(response, fallback);
  return response.json() as Promise<T>;
}

async function patchJson<T>(requestPath: string, body: unknown, fallback: string): Promise<T> {
  const response = await apiFetch(requestPath, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  await ensureOk(response, fallback);
  return response.json() as Promise<T>;
}

async function postFormData<T>(requestPath: string, body: FormData, fallback: string): Promise<T> {
  const response = await apiFetch(requestPath, { method: "POST", body });
  await ensureOk(response, fallback);
  return response.json() as Promise<T>;
}

function path(projectId: string, suffix = "") {
  return `/projects/${encodeURIComponent(projectId)}/operating-takeovers${suffix}`;
}

export function fetchOperatingTakeoverCapability(projectId: string) {
  return readJson<{ projectId: string; scenes: OperatingTakeoverSceneReadModel[]; actions: Record<string, boolean>; availableActions: string[]; confirmationProfessions: Record<OperatingTakeoverProfession, boolean> }>(path(projectId, "/capability"), "加载历史经营接管能力失败");
}

export function fetchOperatingTakeoverBatches(projectId: string) {
  return readJson<OperatingTakeoverBatchReadModel[]>(path(projectId), "加载历史经营接管批次失败");
}

export function fetchHistoricalFinancialTakeoverBatches(projectId: string) {
  return readJson<HistoricalFinancialTakeoverBatchReadModel[]>(
    path(projectId, "/historical-financial/manifests"),
    "加载历史应付与资金接管批次失败"
  );
}

export function fetchOperatingTakeoverDetail(projectId: string, batchId: string) {
  return readJson<OperatingTakeoverDetailReadModel>(path(projectId, `/${encodeURIComponent(batchId)}`), "加载历史经营接管详情失败");
}

export function precheckOperatingTakeover(projectId: string, body: { sceneKey?: string; rows: Array<{ sceneKey?: string; definitionVersion?: number; values: Record<string, unknown> }> }) {
  return postJson<OperatingTakeoverPrecheckReadModel>(path(projectId, "/precheck"), body, "历史经营接管预检失败");
}

export function precheckOperatingTakeoverXlsx(projectId: string, file: File, sceneKey?: string) {
  const formData = new FormData();
  formData.append("file", file);
  const query = sceneKey ? `?sceneKey=${encodeURIComponent(sceneKey)}` : "";
  return postFormData<OperatingTakeoverPrecheckReadModel>(path(projectId, `/precheck-xlsx${query}`), formData, "历史经营接管 Excel 预检失败");
}

export function uploadOperatingTakeoverSourceFile(projectId: string, file: File, idempotencyKey?: string) {
  const formData = new FormData();
  formData.append("file", file);
  if (idempotencyKey) formData.append("idempotencyKey", idempotencyKey);
  return postFormData<OperatingTakeoverSourceFileReadModel>(path(projectId, "/files"), formData, "上传历史经营接管原始文件失败");
}

export function createOperatingTakeoverBatch(projectId: string, body: { batchNo?: string; sceneKey?: string; sourceFileId?: string; rows: Array<{ sceneKey?: string; definitionVersion?: number; values: Record<string, unknown> }> }) {
  return postJson<OperatingTakeoverDetailReadModel>(path(projectId), body, "创建历史经营接管批次失败");
}

export function updateOperatingTakeoverRow(projectId: string, batchId: string, rowId: string, body: { expectedRevision: number; values: Record<string, unknown>; duplicateNote?: string; reviewConclusion?: string }) {
  return patchJson<OperatingTakeoverDetailReadModel>(path(projectId, `/${encodeURIComponent(batchId)}/rows/${encodeURIComponent(rowId)}`), body, "保存历史经营接管行失败");
}

export function confirmOperatingTakeover(projectId: string, batchId: string, body: { profession: OperatingTakeoverProfession; expectedRevision: number; idempotencyKey: string }) {
  return postJson<unknown>(path(projectId, `/${encodeURIComponent(batchId)}/confirmations`), body, "历史经营接管专业确认失败");
}

export function activateOperatingTakeover(projectId: string, batchId: string, idempotencyKey: string) {
  return postJson<unknown>(path(projectId, `/${encodeURIComponent(batchId)}/activation`), { idempotencyKey }, "历史经营接管激活失败");
}

export function addOperatingTakeoverAttachmentGroup(projectId: string, batchId: string, body: { purpose: string; rowId?: string; fileIds: string[] }) {
  return postJson<unknown>(path(projectId, `/${encodeURIComponent(batchId)}/attachments`), body, "关联历史经营接管附件失败");
}

export async function downloadOperatingTakeoverTemplate(projectId: string, sceneKey?: string) {
  const query = sceneKey ? `?sceneKey=${encodeURIComponent(sceneKey)}` : "";
  const response = await apiFetch(path(projectId, `/workbook-template${query}`));
  await ensureOk(response, "下载历史经营接管模板失败");
  return response.blob();
}

export async function deleteOperatingTakeoverDraft(projectId: string, batchId: string, expectedRevision: number) {
  const current = await fetchOperatingTakeoverDetail(projectId, batchId);
  if (current.id !== batchId || !current.canDeleteDraft || current.revision !== expectedRevision) throw new Error("当前接管草稿不能删除，请刷新后核对");
  return postJson<{ id: string; deleted: boolean }>(`/projects/${encodeURIComponent(projectId)}/operating-takeovers/${encodeURIComponent(batchId)}/draft-deletion`, { expectedRevision }, "删除接管草稿失败，请刷新后重试");
}

export function withdrawOperatingTakeoverBatch(
  projectId: string,
  batchId: string,
  body: { expectedRevision?: number; reason?: string } = {}
) {
  const trimmed = typeof body.reason === "string" ? body.reason.trim() : "";
  return postJson<OperatingTakeoverDetailReadModel>(
    path(projectId, `/${encodeURIComponent(batchId)}/withdraw`),
    {
      ...(body.expectedRevision !== undefined ? { expectedRevision: body.expectedRevision } : {}),
      ...(trimmed ? { reason: trimmed } : {})
    },
    "撤回历史经营接管批次失败"
  );
}

export function submitOperatingTakeoverBatch(
  projectId: string,
  batchId: string,
  body: { expectedRevision?: number } = {}
) {
  return postJson<OperatingTakeoverDetailReadModel>(
    path(projectId, `/${encodeURIComponent(batchId)}/submit`),
    body,
    "重新提交历史经营接管批次失败"
  );
}
