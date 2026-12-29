import { apiFetch } from "./api-fetch";
import type { ApiFetchInit } from "./http";
import {
  extractApiErrorMessage,
  extractResponseRequestId,
  formatApiErrorMessage
} from "./error-message";
import { CoreFlowApiError } from "./core-flow-http.helpers";
import type {
  CreatePrivateFileDownloadTicketPayload,
  PrivateFileDownloadTicketReadModel,
  PrivateFileReadModel
} from "./core-flow-read.types";

export const PRIVATE_FILE_PREVIEW_TIMEOUT_MS = 125_000;

const SAFE_PREVIEW_BLOB_MIMES = new Set([
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif"
]);

function normalizeBlobMimeType(mimeType: string | null | undefined): string {
  return (mimeType ?? "").split(";", 1)[0]?.trim().toLowerCase() ?? "";
}

function isSafeNewTabBlobMime(mimeType: string | null | undefined): boolean {
  return SAFE_PREVIEW_BLOB_MIMES.has(normalizeBlobMimeType(mimeType));
}

async function ensureOk(response: Response, fallback: string): Promise<void> {
  if (response.ok) {
    return;
  }

  let message = "";
  let code: string | null = null;
  let requestId = extractResponseRequestId(response.headers?.get("x-request-id"));
  try {
    const data = (await response.clone().json()) as {
      code?: unknown;
      message?: unknown;
      errors?: unknown;
      requestId?: unknown;
    };
    requestId = extractResponseRequestId(response.headers?.get("x-request-id"), data);
    if (typeof data.code === "string") {
      code = data.code;
    }
    message = extractApiErrorMessage(data, response.status, fallback, requestId);
  } catch {
    // 响应体非 JSON，走统一状态码中文兜底。
    message = formatApiErrorMessage("", response.status, fallback, requestId);
  }

  throw new CoreFlowApiError(
    message,
    response.status,
    code
  );
}

async function readJson<T>(
  path: string,
  headers?: Record<string, string>,
  options?: Pick<ApiFetchInit, "retryUnauthorized" | "responseIsCurrent" | "signal">
): Promise<T> {
  const response = await apiFetch(path, headers || options ? { headers, ...options } : undefined);
  await ensureOk(response, "读取失败");
  return response.json() as Promise<T>;
}

async function postJson<TResponse>(
  path: string,
  body?: unknown,
  options?: Pick<ApiFetchInit, "retryUnauthorized" | "responseIsCurrent" | "signal">
): Promise<TResponse> {
  const response = await apiFetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {}),
    ...options
  });
  await ensureOk(response, "提交失败");
  return response.json() as Promise<TResponse>;
}

async function postForm<TResponse>(path: string, body: FormData, options?: Pick<ApiFetchInit, "retryUnauthorized" | "responseIsCurrent">): Promise<TResponse> {
  const response = await apiFetch(path, { method: "POST", body, ...options });
  await ensureOk(response, "上传失败");
  return response.json() as Promise<TResponse>;
}

export function uploadPrivateFile(
  file: Blob,
  fileName: string,
  idempotencyKey?: string,
  responseIsCurrent?: () => boolean
) {
  const form = new FormData();
  form.append("file", file, fileName);
  if (idempotencyKey !== undefined) {
    form.append("idempotencyKey", idempotencyKey);
  }
  const options = responseIsCurrent ? { retryUnauthorized: false, responseIsCurrent } : undefined;
  return postForm<PrivateFileReadModel>("/files", form, options);
}

export interface DiscardUnlinkedPrivateFileResult {
  id: string;
  storageStatus: string;
  discarded: boolean;
}

export async function deleteUnlinkedPrivateFile(
  fileId: string
): Promise<DiscardUnlinkedPrivateFileResult> {
  const response = await apiFetch(`/files/${encodeURIComponent(fileId)}`, {
    method: "DELETE"
  });
  await ensureOk(response, "删除未绑定附件失败");
  return response.json() as Promise<DiscardUnlinkedPrivateFileResult>;
}


export function getPrivateFileDownloadTicketCapability(
  fileId: string,
  options?: Pick<ApiFetchInit, "signal">
) {
  return readJson<{
    availableActions: Array<
      "create_private_file_download_ticket" | "discard_unbound_private_file"
    >;
    action: {
      key: "create_private_file_download_ticket";
      enabled: boolean;
    };
  }>(
    `/files/${encodeURIComponent(fileId)}/download-ticket-capability`,
    undefined,
    options
  );
}

export function createPrivateFileDownloadTicket(
  fileId: string,
  body: CreatePrivateFileDownloadTicketPayload,
  options?: Pick<ApiFetchInit, "signal">
) {
  return postJson<PrivateFileDownloadTicketReadModel>(
    `/files/${encodeURIComponent(fileId)}/download-ticket`,
    body,
    options
  );
}

/**
 * 为私有文件创建短时下载票据并受控下载（blob）。
 * 内部完成能力检查、票据创建与下载，页面无需直接导航原始下载端点。
 */
export async function downloadPrivateFileByTicket(
  fileId: string,
  body: CreatePrivateFileDownloadTicketPayload,
  delivery?: "pdf-blob" | "preview-blob",
  options?: Pick<ApiFetchInit, "signal">
) {
  const capability = await getPrivateFileDownloadTicketCapability(fileId, options);
  const operationAllowed = capability.availableActions.includes(
    "create_private_file_download_ticket"
  );
  if (!operationAllowed) throw new Error("当前用户不能访问该文件");
  const ticket = await createPrivateFileDownloadTicket(fileId, body, options);
  if ((delivery === "pdf-blob" || delivery === "preview-blob") &&
    (!/^\/files\/[^/?#]+\/download\?/.test(ticket.downloadUrl) || ticket.downloadUrl.includes("\\"))) {
    throw new Error(
      delivery === "pdf-blob"
        ? "版式样张访问地址不正确，请重新申请"
        : "附件访问地址无效，请刷新后重试"
    );
  }
  const ticketFetchOptions: ApiFetchInit = {
    maxRetries: 0,
    ...(delivery === "preview-blob" ? { timeoutMs: PRIVATE_FILE_PREVIEW_TIMEOUT_MS } : {}),
    ...(options?.signal ? { signal: options.signal } : {})
  };
  const response = await apiFetch(ticket.downloadUrl, ticketFetchOptions);
  await ensureOk(response, delivery === "preview-blob" ? "查看文件失败" : "下载文件失败");
  if (delivery === "pdf-blob" && !/^application\/pdf(?:;|$)/i.test(response.headers.get("content-type") ?? "")) {
    throw new Error("版式样张格式不正确，请联系合同部核对");
  }
  const blob = await response.blob();
  if (delivery === "pdf-blob") {
    const safePdfBlob =
      normalizeBlobMimeType(blob.type) === "application/pdf"
        ? blob
        : new Blob([blob], { type: "application/pdf" });
    return { blob: safePdfBlob, fileName: ticket.fileName };
  }
  if (delivery === "preview-blob") {
    const rawMime =
      response.headers.get("content-type") ||
      blob.type ||
      ticket.mimeType ||
      "application/octet-stream";
    const normalizedMime = normalizeBlobMimeType(rawMime);
    if (!isSafeNewTabBlobMime(normalizedMime)) {
      const safeDownloadBlob = new Blob([blob], { type: "application/octet-stream" });
      triggerBlobDownload(safeDownloadBlob, ticket.fileName);
      return undefined;
    }
    const safePreviewBlob =
      blob.type === normalizedMime ? blob : new Blob([blob], { type: normalizedMime });
    return {
      blob: safePreviewBlob,
      fileName: ticket.fileName,
      mimeType: normalizedMime
    };
  }
  triggerBlobDownload(blob, ticket.fileName);
}

export interface ArchiveDownloadPackageCapability {
  availableActions: Array<"download_archive_package">;
  action: {
    key: "download_archive_package";
    enabled: boolean;
  };
  fileCount: number;
  totalBytes: number;
}

export function getArchiveDownloadPackageCapability(fileIds: string[]) {
  const query = fileIds.map((fileId) => encodeURIComponent(fileId)).join(",");
  return readJson<ArchiveDownloadPackageCapability>(
    `/files/download-package-capability?fileIds=${query}`
  );
}

function safeDecodeFileName(encoded: string | undefined, fallback: string): string {
  if (!encoded) return fallback;
  try {
    return decodeURIComponent(encoded);
  } catch {
    return fallback;
  }
}

/** 后端逐份鉴权后流式返回 ZIP，前端只负责保存。 */
export async function createArchiveDownloadPackage(fileIds: string[]) {
  const response = await apiFetch("/files/download-package", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fileIds })
  });
  await ensureOk(response, "打包下载失败");
  const disposition = response.headers.get("Content-Disposition") ?? "";
  const encodedName = /filename\*=UTF-8''([^;]+)/iu.exec(disposition)?.[1];
  return {
    blob: await response.blob(),
    fileName: safeDecodeFileName(encodedName, "资料库打包.zip")
  };
}


function triggerBlobDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}


// 审批单文件查看与下载：已登录用户在权限范围内直接获取带下载人水印 PDF（不再要求重复输入密码）。
// businessType：合同 contract_version + contractVersionId、结算 settlement + settlementId、付款 payment_request + paymentId。
export async function downloadApprovalForm(
  businessType: string,
  businessId: string,
  body: Partial<CreatePrivateFileDownloadTicketPayload> & {
    expectedApprovalInstanceId?: string;
    disposition?: "inline" | "attachment";
  } = {},
  options?: { save?: boolean; signal?: AbortSignal }
): Promise<{ blob: Blob; fileName: string }> {
  const response = await apiFetch(
    `/approval-forms/${encodeURIComponent(businessType)}/${encodeURIComponent(businessId)}/download`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: options?.signal,
      cache: "no-store"
    }
  );
  await ensureOk(response, body.disposition === "inline" ? "审批单预览读取失败" : "下载审批单失败");
  const blob = await response.blob();
  const disposition = response.headers.get("Content-Disposition") ?? "";
  const match = /filename\*=UTF-8''([^;]+)/.exec(disposition);
  const fileName = safeDecodeFileName(match?.[1], `审批单-${businessId}.pdf`);
  if (options?.save !== false) {
    triggerBlobDownload(blob, fileName);
  }
  return { blob, fileName };
}


export function uploadCanvasSignature(file: Blob) {
  const form = new FormData();
  form.append("file", file, "手写签名.png");
  return postForm<{ signatureFileId: string; signatureVersionId: string }>("/me/signature/canvas", form);
}

export interface CanvasSignatureCapabilitiesReadModel {
  availableActions: Array<
    "upload_canvas_signature" | "create_canvas_signature_handoff"
  >;
}

export function getCanvasSignatureCapabilities() {
  return readJson<CanvasSignatureCapabilitiesReadModel>(
    "/me/signature/canvas-capabilities"
  );
}

export interface CanvasSignatureHandoffReadModel {
  expiresAt: string;
  completedAt: string | null;
  signatureVersionId: string | null;
  availableActions: Array<"complete_canvas_signature_handoff">;
}

export function createCanvasSignatureHandoff() {
  return postJson<{ token: string; expiresAt: string }>("/me/signature/canvas-handoffs");
}

export function getCanvasSignatureHandoff(token: string) {
  return readJson<CanvasSignatureHandoffReadModel>(`/me/signature/canvas-handoffs/${encodeURIComponent(token)}`);
}

export function completeCanvasSignatureHandoff(token: string, file: Blob) {
  const form = new FormData();
  form.append("file", file, "手写签名.png");
  return postForm<{ signatureFileId: string; signatureVersionId: string }>(
    `/me/signature/canvas-handoffs/${encodeURIComponent(token)}/complete`, form
  );
}

export function getSignatureTicket() {
  return readJson<(PrivateFileDownloadTicketReadModel & { signatureSource: "canvas" | "legacy" }) | null>("/me/signature/ticket");
}

