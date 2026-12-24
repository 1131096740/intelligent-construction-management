import type {
  DetailActionReadModel,
  ProjectExpenseApprovalDetailReadModel
} from "@jiangkong/shared-domain";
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
  CreateProjectExpenseRequestPayload,
  PrivateFileDownloadTicketReadModel,
  PrivateFileReadModel,
  ProjectActionCapabilityReadModel,
  ProjectExpenseExecutionContext,
  ProjectExpenseExecutionRecordAttemptState,
  ProjectExpenseExecutionRecordSubmission,
  ProjectExpenseFinanceCompletionBaseline,
  ProjectExpenseFinanceContext,
  ProjectExpenseFinanceRecordAttemptState,
  ProjectExpenseFinanceRecordReadModel,
  ProjectExpenseFinanceRecordSubmission,
  RecordProjectExpenseExecutionPayload,
  RecordProjectExpenseExecutionWithUploadInput,
  RecordProjectExpenseFinancePayload,
  RecordProjectExpenseFinanceWithPreflightInput,
  RecordProjectExpensePurchaseExecutionPayload,
  ReviewProjectExpenseApprovalPayload,
  VoidProjectExpenseRequestPayload
} from "./core-flow-read.types";

async function ensureOk(response: Response, fallback: string): Promise<void> {
  if (response.ok) {
    return;
  }

  let message = `${fallback}：${response.status}`;
  let code: string | null = null;
  let requestId = extractResponseRequestId(response.headers);
  try {
    const data = (await response.clone().json()) as {
      code?: unknown;
      message?: unknown;
      errors?: unknown;
      requestId?: unknown;
    };
    requestId = extractResponseRequestId(response.headers, data);
    if (typeof data.code === "string") {
      code = data.code;
    }
    message = extractApiErrorMessage(data, response.status, fallback, requestId);
  } catch {
    // 响应体非 JSON，沿用兜底文案。
    message = formatApiErrorMessage(message, response.status, fallback, requestId);
  }

  throw new CoreFlowApiError(
    message,
    response.status,
    code
  );
}

async function readJson<T>(path: string, headers?: Record<string, string>, options?: Pick<ApiFetchInit, "retryUnauthorized" | "responseIsCurrent">): Promise<T> {
  const response = await apiFetch(path, headers || options ? { headers, ...options } : undefined);
  await ensureOk(response, "读取失败");
  return response.json() as Promise<T>;
}

async function postJson<TResponse>(path: string, body?: unknown, options?: Pick<ApiFetchInit, "retryUnauthorized" | "responseIsCurrent">): Promise<TResponse> {
  const response = await apiFetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {}),
    ...options
  });
  await ensureOk(response, "提交失败");
  return response.json() as Promise<TResponse>;
}

async function patchJson<TResponse>(path: string, body?: unknown, options?: Pick<ApiFetchInit, "retryUnauthorized" | "responseIsCurrent">): Promise<TResponse> {
  const response = await apiFetch(path, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {}),
    ...options
  });
  await ensureOk(response, "保存失败");
  return response.json() as Promise<TResponse>;
}

async function postForm<TResponse>(path: string, body: FormData, options?: Pick<ApiFetchInit, "retryUnauthorized" | "responseIsCurrent">): Promise<TResponse> {
  const response = await apiFetch(path, { method: "POST", body, ...options });
  await ensureOk(response, "上传失败");
  return response.json() as Promise<TResponse>;
}

function saveBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function projectDomainPrivateFileForm(
  file: Blob,
  fileName: string,
  fields?: Record<string, string>,
  idempotencyKey?: string
) {
  const form = new FormData();
  form.append("file", file, fileName);
  for (const [key, value] of Object.entries(fields ?? {})) {
    form.append(key, value);
  }
  if (idempotencyKey !== undefined) {
    form.append("idempotencyKey", idempotencyKey);
  }
  return form;
}

export function createProjectExpenseRequest(
  projectId: string,
  body: CreateProjectExpenseRequestPayload
) {
  return postJson<unknown>(`/projects/${projectId}/expense-requests`, body);
}

export function fetchProjectExpenseCreateCapability(projectId: string) {
  return readJson<ProjectActionCapabilityReadModel>(
    `/projects/${encodeURIComponent(projectId)}/expense-requests/create-capability`
  );
}

export interface ProjectExpenseActionCapabilityReadModel
  extends ProjectActionCapabilityReadModel {
  projectId: string;
  expenseRequestId: string;
}

export function fetchProjectExpenseActionCapability(
  projectId: string,
  expenseRequestId: string
) {
  return readJson<ProjectExpenseActionCapabilityReadModel>(
    `/projects/${encodeURIComponent(projectId)}/expense-requests/${encodeURIComponent(expenseRequestId)}/capability`
  );
}

export function fetchProjectExpenseApprovalDetail(
  projectId: string,
  expenseRequestId: string
) {
  return readJson<ProjectExpenseApprovalLifecycleDetailReadModel>(
    `/projects/${encodeURIComponent(projectId)}/expense-requests/${encodeURIComponent(expenseRequestId)}/approval-detail`
  );
}

export interface ProjectExpensePendingDuty {
  nodeIndex: number;
  name: string;
  roleKeys: string[];
  canSetApprovedAmount: boolean;
  requiresSelfReviewConfirmation: boolean;
}

export interface ProjectExpenseDraftContext {
  expectedExpenseUpdatedAt: string;
  paymentMethod: string | null;
  counterpartyName: string | null;
  counterpartyAccountName: string | null;
  counterpartyBankName: string | null;
  counterpartyBankAccount: string | null;
}

export type ProjectExpenseApprovalLifecycleDetailReadModel =
  ProjectExpenseApprovalDetailReadModel & {
    lifecycleUpdatedAt: string | null;
    hasPersistentDraft: boolean;
    paymentMethod?: string | null;
    counterpartyName?: string | null;
    counterpartyAccountName?: string | null;
    counterpartyBankName?: string | null;
    counterpartyBankAccount?: string | null;
    availableActions: DetailActionReadModel[];
    blockedReasons: string[];
    reviewApprovalContext: ProjectExpenseReviewApprovalCoordinates | null;
    isParallel?: boolean;
    pendingDuties?: ProjectExpensePendingDuty[];
    withdrawalContext: ProjectExpenseWithdrawalCoordinates | null;
    draftContext?: ProjectExpenseDraftContext | null;
    executionContext: ProjectExpenseExecutionContext | null;
    financeContext: ProjectExpenseFinanceContext | null;
  };

export interface ProjectExpenseReviewApprovalCoordinates {
  expectedExpenseUpdatedAt: string;
  expectedApprovalInstanceId: string;
  expectedNodeIndex: number;
  expectedApprovalUpdatedAt: string;
}

export type ProjectExpenseApprovalReviewActionDecision = "approve" | "reject" | "return_to_previous";

export interface ProjectExpenseApprovalReviewActionContext
  extends ProjectExpenseReviewApprovalCoordinates {
  ownerScope: string;
  routeGeneration: number;
  detailEpoch: number;
  dialogGeneration: number;
  operationId: number;
  projectId: string;
  expenseRequestId: string;
  decision: ProjectExpenseApprovalReviewActionDecision;
  requiresSelfReviewConfirmation: boolean;
  approvedAmountCents?: string;
  comment?: string;
  selfReviewReason?: string;
  confirmationPassword?: string;
}

export interface PrepareProjectExpenseApprovalReviewActionInput
  extends ProjectExpenseApprovalReviewActionContext {
  isCurrent: (
    context: ProjectExpenseApprovalReviewActionContext
  ) => boolean;
}

export type PrepareProjectExpenseApprovalReviewActionResult =
  | {
      status: "ready";
      context: ProjectExpenseApprovalReviewActionContext;
      preflight: ProjectExpenseApprovalLifecycleDetailReadModel;
    }
  | {
      status: "stale";
      context: ProjectExpenseApprovalReviewActionContext;
    };

export interface ExecuteProjectExpenseApprovalReviewActionInput {
  decision: ProjectExpenseApprovalReviewActionDecision;
  capture: (
    decision: ProjectExpenseApprovalReviewActionDecision
  ) => ProjectExpenseApprovalReviewActionContext | null;
  preflight: (
    context: ProjectExpenseApprovalReviewActionContext
  ) => Promise<PrepareProjectExpenseApprovalReviewActionResult>;
  current: (
    context: ProjectExpenseApprovalReviewActionContext,
    prepared: PrepareProjectExpenseApprovalReviewActionResult
  ) => boolean;
  complete: (
    context: ProjectExpenseApprovalReviewActionContext,
    response: unknown
  ) => void | Promise<void>;
  fail: (
    context: ProjectExpenseApprovalReviewActionContext,
    error: unknown
  ) => void | Promise<void>;
  finish: (context: ProjectExpenseApprovalReviewActionContext) => void;
}

export type ExecuteProjectExpenseApprovalReviewActionResult =
  | { status: "not_started" }
  | {
      status: "stale";
      context: ProjectExpenseApprovalReviewActionContext;
    }
  | {
      status: "completed";
      context: ProjectExpenseApprovalReviewActionContext;
      response: unknown;
    }
  | {
      status: "failed";
      context: ProjectExpenseApprovalReviewActionContext;
      error: unknown;
    };

export interface ProjectExpenseWithdrawalCoordinates {
  expectedExpenseUpdatedAt: string;
  expectedApprovalInstanceId: string;
  expectedNodeIndex: number;
  expectedApprovalUpdatedAt: string;
}

export interface ProjectExpenseWithdrawalActionContext
  extends ProjectExpenseWithdrawalCoordinates {
  action: "withdraw";
  ownerScope: string;
  routeGeneration: number;
  detailEpoch: number;
  dialogGeneration: number;
  operationId: number;
  projectId: string;
  expenseRequestId: string;
  reason?: string;
}

export interface PrepareProjectExpenseWithdrawalActionInput
  extends ProjectExpenseWithdrawalActionContext {
  isCurrent: (context: ProjectExpenseWithdrawalActionContext) => boolean;
}

export type PrepareProjectExpenseWithdrawalActionResult =
  | {
      status: "ready";
      context: ProjectExpenseWithdrawalActionContext;
      preflight: ProjectExpenseApprovalLifecycleDetailReadModel;
    }
  | {
      status: "stale";
      context: ProjectExpenseWithdrawalActionContext;
    };

export interface ExecuteProjectExpenseWithdrawalActionInput {
  action: "withdraw";
  capture: (
    action: "withdraw"
  ) => ProjectExpenseWithdrawalActionContext | null;
  preflight: (
    context: ProjectExpenseWithdrawalActionContext
  ) => Promise<PrepareProjectExpenseWithdrawalActionResult>;
  current: (
    context: ProjectExpenseWithdrawalActionContext,
    prepared: PrepareProjectExpenseWithdrawalActionResult
  ) => boolean;
  complete: (
    context: ProjectExpenseWithdrawalActionContext,
    response: unknown
  ) => void | Promise<void>;
  fail: (
    context: ProjectExpenseWithdrawalActionContext,
    error: unknown
  ) => void | Promise<void>;
  finish: (context: ProjectExpenseWithdrawalActionContext) => void;
}

export type ExecuteProjectExpenseWithdrawalActionResult =
  | { status: "not_started" }
  | {
      status: "stale";
      context: ProjectExpenseWithdrawalActionContext;
    }
  | {
      status: "completed";
      context: ProjectExpenseWithdrawalActionContext;
      response: unknown;
    }
  | {
      status: "failed";
      context: ProjectExpenseWithdrawalActionContext;
      error: unknown;
    };

export async function prepareProjectExpenseApprovalReviewAction(
  input: PrepareProjectExpenseApprovalReviewActionInput
): Promise<PrepareProjectExpenseApprovalReviewActionResult> {
  const context = normalizeProjectExpenseApprovalReviewAction(input);
  if (!input.isCurrent(context)) {
    return { status: "stale", context };
  }

  const preflight = await fetchProjectExpenseApprovalDetail(
    context.projectId,
    context.expenseRequestId
  );
  if (!input.isCurrent(context)) {
    return { status: "stale", context };
  }
  assertProjectExpenseApprovalReviewPreflight(context, preflight);
  if (!input.isCurrent(context)) {
    return { status: "stale", context };
  }

  return { status: "ready", context, preflight };
}

export async function executeProjectExpenseApprovalReviewAction(
  input: ExecuteProjectExpenseApprovalReviewActionInput
): Promise<ExecuteProjectExpenseApprovalReviewActionResult> {
  const context = input.capture(input.decision);
  if (!context) return { status: "not_started" };

  try {
    const prepared = await input.preflight(context);
    if (!input.current(context, prepared)) {
      return { status: "stale", context };
    }
    const response = await postJson<unknown>(
      `/projects/${encodeURIComponent(context.projectId)}/expense-requests/${encodeURIComponent(context.expenseRequestId)}/approval`,
      projectExpenseApprovalReviewActionPayload(context, input.decision)
    );
    if (!input.current(context, prepared)) {
      return { status: "stale", context };
    }
    await input.complete(context, response);
    return { status: "completed", context, response };
  } catch (error) {
    await input.fail(context, error);
    return { status: "failed", context, error };
  } finally {
    input.finish(context);
  }
}

function projectExpenseApprovalReviewActionPayload(
  context: ProjectExpenseApprovalReviewActionContext,
  decision: ProjectExpenseApprovalReviewActionDecision
): ReviewProjectExpenseApprovalPayload {
  if (
    context.decision !== decision ||
    ((decision === "reject" || decision === "return_to_previous") && !context.comment) ||
    (context.requiresSelfReviewConfirmation &&
      (!context.selfReviewReason || !context.confirmationPassword?.trim()))
  ) {
    throw new Error(
      "项目支出审批上下文无效，请重新读取当前申请后再操作"
    );
  }

  return {
    decision,
    ...(decision === "approve" && context.approvedAmountCents
      ? { approvedAmountCents: context.approvedAmountCents }
      : {}),
    ...(context.comment ? { comment: context.comment } : {}),
    ...(context.requiresSelfReviewConfirmation
      ? {
          selfReviewReason: context.selfReviewReason,
          confirmationPassword: context.confirmationPassword
        }
      : {}),
    expectedExpenseUpdatedAt: context.expectedExpenseUpdatedAt,
    expectedApprovalInstanceId: context.expectedApprovalInstanceId,
    expectedNodeIndex: context.expectedNodeIndex,
    expectedApprovalUpdatedAt: context.expectedApprovalUpdatedAt
  };
}

function normalizeProjectExpenseApprovalReviewAction(
  input: PrepareProjectExpenseApprovalReviewActionInput
): ProjectExpenseApprovalReviewActionContext {
  const ownerScope = input.ownerScope.trim();
  const projectId = input.projectId.trim();
  const expenseRequestId = input.expenseRequestId.trim();
  const expectedExpenseUpdatedAt = input.expectedExpenseUpdatedAt.trim();
  const expectedApprovalInstanceId =
    input.expectedApprovalInstanceId.trim();
  const expectedApprovalUpdatedAt =
    input.expectedApprovalUpdatedAt.trim();
  const approvedAmountCents =
    input.decision === "approve"
      ? input.approvedAmountCents?.trim() || undefined
      : undefined;
  const comment = input.comment?.trim() || undefined;
  const selfReviewReason = input.requiresSelfReviewConfirmation
    ? input.selfReviewReason?.trim() || undefined
    : undefined;
  const confirmationPassword = input.requiresSelfReviewConfirmation
    ? input.confirmationPassword
    : undefined;
  if (
    !ownerScope ||
    !projectId ||
    !expenseRequestId ||
    !expectedExpenseUpdatedAt ||
    !expectedApprovalInstanceId ||
    !expectedApprovalUpdatedAt ||
    !Number.isInteger(input.routeGeneration) ||
    input.routeGeneration < 0 ||
    !Number.isInteger(input.detailEpoch) ||
    input.detailEpoch < 0 ||
    !Number.isInteger(input.dialogGeneration) ||
    input.dialogGeneration < 0 ||
    !Number.isInteger(input.operationId) ||
    input.operationId < 1 ||
    !Number.isInteger(input.expectedNodeIndex) ||
    input.expectedNodeIndex < 0 ||
    (input.decision !== "approve" &&
      input.decision !== "reject" &&
      input.decision !== "return_to_previous") ||
    (approvedAmountCents !== undefined &&
      !/^(?:0|[1-9]\d*)$/.test(approvedAmountCents)) ||
    ((input.decision === "reject" || input.decision === "return_to_previous") && !comment) ||
    (input.requiresSelfReviewConfirmation &&
      (!selfReviewReason || !confirmationPassword?.trim()))
  ) {
    throw new Error(
      "项目支出审批上下文无效，请重新读取当前申请后再操作"
    );
  }

  return Object.freeze({
    ownerScope,
    routeGeneration: input.routeGeneration,
    detailEpoch: input.detailEpoch,
    dialogGeneration: input.dialogGeneration,
    operationId: input.operationId,
    projectId,
    expenseRequestId,
    expectedExpenseUpdatedAt,
    expectedApprovalInstanceId,
    expectedNodeIndex: input.expectedNodeIndex,
    expectedApprovalUpdatedAt,
    decision: input.decision,
    requiresSelfReviewConfirmation:
      input.requiresSelfReviewConfirmation,
    ...(approvedAmountCents ? { approvedAmountCents } : {}),
    ...(comment ? { comment } : {}),
    ...(selfReviewReason ? { selfReviewReason } : {}),
    ...(confirmationPassword ? { confirmationPassword } : {})
  });
}

function assertProjectExpenseApprovalReviewPreflight(
  context: ProjectExpenseApprovalReviewActionContext,
  preflight: ProjectExpenseApprovalLifecycleDetailReadModel
) {
  const enabledReviewActions = preflight.availableActions.filter(
    (action) => action.key === "review_approval" && action.enabled
  );
  const reviewAction = enabledReviewActions[0];
  const coordinates = preflight.reviewApprovalContext;
  const duties = preflight.pendingDuties ?? [];
  const matchedDuty = duties.length > 0
    ? duties.find((duty) => duty.nodeIndex === context.expectedNodeIndex)
    : null;
  const dutyMatches = duties.length > 0
    ? Boolean(
        matchedDuty &&
        matchedDuty.requiresSelfReviewConfirmation ===
          context.requiresSelfReviewConfirmation
      )
    : Boolean(
        reviewAction?.requiresSelfReviewConfirmation ===
          context.requiresSelfReviewConfirmation &&
        coordinates?.expectedNodeIndex === context.expectedNodeIndex
      );
  if (
    preflight.projectId !== context.projectId ||
    preflight.id !== context.expenseRequestId ||
    preflight.lifecycleUpdatedAt !== context.expectedExpenseUpdatedAt ||
    enabledReviewActions.length !== 1 ||
    !dutyMatches ||
    coordinates?.expectedExpenseUpdatedAt !==
      context.expectedExpenseUpdatedAt ||
    coordinates.expectedApprovalInstanceId !==
      context.expectedApprovalInstanceId ||
    coordinates.expectedApprovalUpdatedAt !==
      context.expectedApprovalUpdatedAt
  ) {
    throw new Error(
      "项目支出审批资格或坐标已变化，请重新读取当前申请"
    );
  }
}

export async function prepareProjectExpenseWithdrawalAction(
  input: PrepareProjectExpenseWithdrawalActionInput
): Promise<PrepareProjectExpenseWithdrawalActionResult> {
  const context = normalizeProjectExpenseWithdrawalAction(input);
  if (!input.isCurrent(context)) {
    return { status: "stale", context };
  }

  const preflight = await fetchProjectExpenseApprovalDetail(
    context.projectId,
    context.expenseRequestId
  );
  if (!input.isCurrent(context)) {
    return { status: "stale", context };
  }
  assertProjectExpenseWithdrawalPreflight(context, preflight);
  if (!input.isCurrent(context)) {
    return { status: "stale", context };
  }

  return { status: "ready", context, preflight };
}

export async function executeProjectExpenseWithdrawalAction(
  input: ExecuteProjectExpenseWithdrawalActionInput
): Promise<ExecuteProjectExpenseWithdrawalActionResult> {
  const context = input.capture(input.action);
  if (!context) return { status: "not_started" };

  try {
    const prepared = await input.preflight(context);
    if (!input.current(context, prepared)) {
      return { status: "stale", context };
    }
    const response = await postJson<unknown>(
      `/projects/${encodeURIComponent(context.projectId)}/expense-requests/${encodeURIComponent(context.expenseRequestId)}/approval-withdrawal`,
      projectExpenseWithdrawalPayload(context)
    );
    if (!input.current(context, prepared)) {
      return { status: "stale", context };
    }
    await input.complete(context, response);
    return { status: "completed", context, response };
  } catch (error) {
    await input.fail(context, error);
    return { status: "failed", context, error };
  } finally {
    input.finish(context);
  }
}

function projectExpenseWithdrawalPayload(
  context: ProjectExpenseWithdrawalActionContext
): ProjectExpenseWithdrawalCoordinates & { reason?: string } {
  if (context.action !== "withdraw") {
    throw new Error("项目支出撤回上下文无效，请重新读取当前申请");
  }
  const trimmedReason = context.reason?.trim();
  return {
    expectedExpenseUpdatedAt: context.expectedExpenseUpdatedAt,
    expectedApprovalInstanceId: context.expectedApprovalInstanceId,
    expectedNodeIndex: context.expectedNodeIndex,
    expectedApprovalUpdatedAt: context.expectedApprovalUpdatedAt,
    ...(trimmedReason ? { reason: trimmedReason } : {})
  };
}

function normalizeProjectExpenseWithdrawalAction(
  input: PrepareProjectExpenseWithdrawalActionInput
): ProjectExpenseWithdrawalActionContext {
  const ownerScope = input.ownerScope.trim();
  const projectId = input.projectId.trim();
  const expenseRequestId = input.expenseRequestId.trim();
  const expectedExpenseUpdatedAt =
    input.expectedExpenseUpdatedAt.trim();
  const expectedApprovalInstanceId =
    input.expectedApprovalInstanceId.trim();
  const expectedApprovalUpdatedAt =
    input.expectedApprovalUpdatedAt.trim();
  if (
    input.action !== "withdraw" ||
    !ownerScope ||
    !projectId ||
    !expenseRequestId ||
    !expectedExpenseUpdatedAt ||
    !expectedApprovalInstanceId ||
    !expectedApprovalUpdatedAt ||
    Number.isNaN(new Date(expectedExpenseUpdatedAt).getTime()) ||
    Number.isNaN(new Date(expectedApprovalUpdatedAt).getTime()) ||
    !Number.isInteger(input.routeGeneration) ||
    input.routeGeneration < 0 ||
    !Number.isInteger(input.detailEpoch) ||
    input.detailEpoch < 0 ||
    !Number.isInteger(input.dialogGeneration) ||
    input.dialogGeneration < 0 ||
    !Number.isInteger(input.operationId) ||
    input.operationId < 1 ||
    !Number.isInteger(input.expectedNodeIndex) ||
    input.expectedNodeIndex < 0
  ) {
    throw new Error("项目支出撤回上下文无效，请重新读取当前申请");
  }

  return Object.freeze({
    action: "withdraw",
    ownerScope,
    routeGeneration: input.routeGeneration,
    detailEpoch: input.detailEpoch,
    dialogGeneration: input.dialogGeneration,
    operationId: input.operationId,
    projectId,
    expenseRequestId,
    expectedExpenseUpdatedAt,
    expectedApprovalInstanceId,
    expectedNodeIndex: input.expectedNodeIndex,
    expectedApprovalUpdatedAt,
    ...(input.reason?.trim() ? { reason: input.reason.trim() } : {})
  });
}

function assertProjectExpenseWithdrawalPreflight(
  context: ProjectExpenseWithdrawalActionContext,
  preflight: ProjectExpenseApprovalLifecycleDetailReadModel
) {
  const enabledWithdrawActions = preflight.availableActions.filter(
    (action) => action.key === "withdraw" && action.enabled
  );
  const coordinates = preflight.withdrawalContext;
  if (
    preflight.projectId !== context.projectId ||
    preflight.id !== context.expenseRequestId ||
    preflight.lifecycleUpdatedAt !== context.expectedExpenseUpdatedAt ||
    enabledWithdrawActions.length !== 1 ||
    coordinates?.expectedExpenseUpdatedAt !==
      context.expectedExpenseUpdatedAt ||
    coordinates.expectedApprovalInstanceId !==
      context.expectedApprovalInstanceId ||
    coordinates.expectedNodeIndex !== context.expectedNodeIndex ||
    coordinates.expectedApprovalUpdatedAt !==
      context.expectedApprovalUpdatedAt
  ) {
    throw new Error(
      "项目支出撤回资格或坐标已变化，请重新读取当前申请"
    );
  }
}

export interface UpdateProjectExpenseDraftPayload {
  expectedExpenseUpdatedAt?: string;
  paymentSubject?: string;
  reason?: string;
  requestedAmountCents?: string;
  paymentMethod?: "cash" | "wechat" | "alipay" | "bank_transfer" | "other";
  counterpartyName?: string | null;
  counterpartyAccountName?: string | null;
  counterpartyBankName?: string | null;
  counterpartyBankAccount?: string | null;
}

export function updateProjectExpenseDraft(
  projectId: string,
  expenseRequestId: string,
  body: UpdateProjectExpenseDraftPayload
) {
  return patchJson<unknown>(
    `/projects/${encodeURIComponent(projectId)}/expense-requests/${encodeURIComponent(expenseRequestId)}/draft`,
    body
  );
}

export function resubmitProjectExpenseDraft(
  projectId: string,
  expenseRequestId: string,
  body?: { expectedExpenseUpdatedAt?: string }
) {
  return postJson<unknown>(
    `/projects/${encodeURIComponent(projectId)}/expense-requests/${encodeURIComponent(expenseRequestId)}/resubmit`,
    body ?? {}
  );
}

export function abandonProjectExpenseDraft(
  projectId: string,
  expenseRequestId: string,
  body?: { expectedExpenseUpdatedAt?: string; reason?: string }
) {
  return postJson<unknown>(
    `/projects/${encodeURIComponent(projectId)}/expense-requests/${encodeURIComponent(expenseRequestId)}/abandon`,
    body ?? {}
  );
}

export function voidProjectExpenseRequest(
  projectId: string,
  expenseRequestId: string,
  body: VoidProjectExpenseRequestPayload
) {
  return postJson<unknown>(
    `/projects/${projectId}/expense-requests/${expenseRequestId}/voiding`,
    body
  );
}

export function recordProjectExpenseExecution(
  projectId: string,
  expenseRequestId: string,
  body: RecordProjectExpenseExecutionPayload
) {
  return postJson<unknown>(
    `/projects/${encodeURIComponent(projectId)}/expense-requests/${encodeURIComponent(expenseRequestId)}/executions`,
    body
  );
}

export function recordProjectExpensePurchaseExecution(
  projectId: string,
  expenseRequestId: string,
  body: RecordProjectExpensePurchaseExecutionPayload
) {
  return postJson<unknown>(
    `/projects/${projectId}/expense-requests/${expenseRequestId}/purchase-execution`,
    body
  );
}

export function recordProjectExpenseFinance(
  projectId: string,
  expenseRequestId: string,
  body: RecordProjectExpenseFinancePayload
) {
  return postJson<ProjectExpenseFinanceRecordReadModel>(
    `/projects/${encodeURIComponent(projectId)}/expense-requests/${encodeURIComponent(expenseRequestId)}/finance-records`,
    body
  );
}

export function downloadProjectExpenseAttachment(
  projectId: string,
  expenseRequestId: string,
  body: CreatePrivateFileDownloadTicketPayload = {}
) {
  return postJson<PrivateFileDownloadTicketReadModel>(
    `/projects/${projectId}/expense-requests/${expenseRequestId}/attachment-download-ticket`,
    body
  );
}

export async function downloadProjectExpenseApprovalPdf(
  projectId: string,
  expenseRequestId: string,
  body: CreatePrivateFileDownloadTicketPayload = {}
): Promise<void> {
  const response = await apiFetch(`/projects/${encodeURIComponent(projectId)}/expense-requests/${encodeURIComponent(expenseRequestId)}/approval-pdf-download-ticket`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
  });
  await ensureOk(response, "下载审批单失败");
  const disposition = response.headers.get("Content-Disposition") ?? "";
  const name = /filename\*=UTF-8''([^;]+)/.exec(disposition)?.[1];
  saveBlob(await response.blob(), name ? decodeURIComponent(name) : "项目费用审批单.pdf");
}

export function uploadProjectExpensePrivateFile(
  projectId: string,
  file: Blob,
  fileName: string,
  idempotencyKey?: string
) {
  return postForm<PrivateFileReadModel>(
    `/projects/${encodeURIComponent(projectId)}/expense-requests/file-uploads`,
    projectDomainPrivateFileForm(file, fileName, undefined, idempotencyKey)
  );
}

export function uploadProjectExpenseExecutionPrivateFile(
  projectId: string,
  expenseRequestId: string,
  file: Blob,
  fileName: string,
  idempotencyKey?: string
) {
  return postForm<PrivateFileReadModel>(
    `/projects/${encodeURIComponent(projectId)}/expense-requests/${encodeURIComponent(expenseRequestId)}/execution-voucher-file-uploads`,
    projectDomainPrivateFileForm(file, fileName, undefined, idempotencyKey)
  );
}

export function createProjectExpenseExecutionRecordAttemptState(): ProjectExpenseExecutionRecordAttemptState {
  return {
    submission: null,
    confirmationPasswordRejected: false,
    preflightVerified: false,
    preflightPromise: null,
    uploadedFileId: null,
    uploadPromise: null,
    requestPromise: null
  };
}

export function recordProjectExpenseExecutionWithUpload<TContext>(
  projectId: string,
  expenseRequestId: string,
  input: RecordProjectExpenseExecutionWithUploadInput<TContext>,
  state: ProjectExpenseExecutionRecordAttemptState
) {
  if (state.requestPromise) return state.requestPromise;
  let submission: ProjectExpenseExecutionRecordSubmission;
  try {
    const existingSubmission = state.submission;
    submission =
      existingSubmission && state.confirmationPasswordRejected
        ? Object.freeze({
            ...existingSubmission,
            confirmationPassword: requiredProjectExpenseExecutionText(
              input.confirmationPassword,
              "当前密码",
              false
            )
          })
        : existingSubmission ??
          normalizeProjectExpenseExecutionRecord(
            projectId,
            expenseRequestId,
            input
          );
    if (
      submission.projectId !== projectId.trim() ||
      submission.expenseRequestId !== expenseRequestId.trim()
    ) {
      throw new Error(
        "项目支出实付重试单据已变化，请重新打开确认窗口"
      );
    }
    state.submission = submission;
    state.confirmationPasswordRejected = false;
  } catch (error) {
    return Promise.reject(error);
  }

  const request = executeProjectExpenseExecutionRecord(
    submission,
    state
  );
  state.requestPromise = request;
  void request.catch(() => {
    if (state.requestPromise === request) {
      state.requestPromise = null;
    }
  });
  return request;
}

function normalizeProjectExpenseExecutionRecord<TContext>(
  projectId: string,
  expenseRequestId: string,
  input: RecordProjectExpenseExecutionWithUploadInput<TContext>
): ProjectExpenseExecutionRecordSubmission {
  if (!input.isCurrent(input.context)) {
    throw new Error(
      "项目支出实付上下文已失效，请重新读取当前单据"
    );
  }
  if (!(input.file instanceof Blob)) {
    throw new Error("项目支出实付凭证不能为空");
  }
  const normalizedIdempotencyKey =
    requiredProjectExpenseExecutionText(
      input.idempotencyKey,
      "项目支出实付幂等键"
    ).toLowerCase();
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(
      normalizedIdempotencyKey
    )
  ) {
    throw new Error("系统防重编号格式无效，请刷新页面后重试");
  }
  const amountCents = requiredProjectExpenseExecutionText(
    input.amountCents,
    "实付金额"
  );
  if (!/^[1-9]\d*$/u.test(amountCents)) {
    throw new Error("实付金额必须为正整数分");
  }
  const paidAt = requiredProjectExpenseExecutionText(
    input.paidAt,
    "实付时间"
  );
  if (Number.isNaN(new Date(paidAt).getTime())) {
    throw new Error("实付时间格式不正确");
  }
  return Object.freeze({
    projectId: requiredProjectExpenseExecutionText(
      projectId,
      "项目编号"
    ),
    expenseRequestId: requiredProjectExpenseExecutionText(
      expenseRequestId,
      "项目支出编号"
    ),
    amountCents,
    paidAt,
    confirmationPassword: requiredProjectExpenseExecutionText(
      input.confirmationPassword,
      "当前密码",
      false
    ),
    expectedExpenseUpdatedAt:
      requiredProjectExpenseExecutionText(
        input.expectedExpenseUpdatedAt,
        "项目支出版本"
      ),
    idempotencyKey: normalizedIdempotencyKey,
    file: input.file,
    fileName: requiredProjectExpenseExecutionText(
      input.fileName,
      "项目支出实付凭证文件名"
    ),
    isCurrent: () => input.isCurrent(input.context)
  });
}

async function executeProjectExpenseExecutionRecord(
  submission: ProjectExpenseExecutionRecordSubmission,
  state: ProjectExpenseExecutionRecordAttemptState
): Promise<unknown> {
  assertProjectExpenseExecutionCurrent(submission);
  await verifyProjectExpenseExecutionPreflight(submission, state);
  assertProjectExpenseExecutionCurrent(submission);

  let fileId = state.uploadedFileId;
  if (fileId === null) {
    const upload =
      state.uploadPromise ??
      uploadProjectExpenseExecutionPrivateFile(
        submission.projectId,
        submission.expenseRequestId,
        submission.file,
        submission.fileName,
        submission.idempotencyKey
      );
    state.uploadPromise = upload;
    try {
      const uploaded = await upload;
      assertProjectExpenseExecutionCurrent(submission);
      if (uploaded.id !== submission.idempotencyKey) {
        throw new Error(
          "项目支出实付凭证上传幂等响应不一致，请刷新后重试"
        );
      }
      fileId = uploaded.id;
      state.uploadedFileId = uploaded.id;
    } catch (error) {
      if (state.uploadPromise === upload) {
        state.uploadPromise = null;
      }
      throw error;
    }
  }
  assertProjectExpenseExecutionCurrent(submission);

  let response: unknown;
  try {
    response = await recordProjectExpenseExecution(
      submission.projectId,
      submission.expenseRequestId,
      {
        amountCents: submission.amountCents,
        paidAt: submission.paidAt,
        voucherFileId: fileId,
        confirmationPassword: submission.confirmationPassword,
        expectedExpenseUpdatedAt:
          submission.expectedExpenseUpdatedAt,
        idempotencyKey: submission.idempotencyKey
      }
    );
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.includes("当前密码不正确")
    ) {
      state.confirmationPasswordRejected = true;
    }
    throw error;
  }
  assertProjectExpenseExecutionCurrent(submission);
  return response;
}

async function verifyProjectExpenseExecutionPreflight(
  submission: ProjectExpenseExecutionRecordSubmission,
  state: ProjectExpenseExecutionRecordAttemptState
) {
  if (state.preflightVerified) return;
  const preflight =
    state.preflightPromise ??
    fetchProjectExpenseApprovalDetail(
      submission.projectId,
      submission.expenseRequestId
    );
  state.preflightPromise = preflight;
  let detail: ProjectExpenseApprovalLifecycleDetailReadModel;
  try {
    detail = await preflight;
  } catch (error) {
    if (state.preflightPromise === preflight) {
      state.preflightPromise = null;
    }
    throw error;
  }
  assertProjectExpenseExecutionCurrent(submission);
  const enabledActions = detail.availableActions.filter(
    (action) =>
      action.key === "record_execution" && action.enabled
  );
  if (
    detail.projectId !== submission.projectId ||
    detail.id !== submission.expenseRequestId ||
    enabledActions.length !== 1 ||
    detail.lifecycleUpdatedAt !==
      submission.expectedExpenseUpdatedAt ||
    detail.executionContext?.expectedExpenseUpdatedAt !==
      submission.expectedExpenseUpdatedAt
  ) {
    state.preflightPromise = null;
    throw new Error(
      "项目支出执行资格或版本已变化，请刷新详情后重试"
    );
  }
  state.preflightVerified = true;
}

function assertProjectExpenseExecutionCurrent(
  submission: ProjectExpenseExecutionRecordSubmission
) {
  if (!submission.isCurrent()) {
    throw new Error(
      "项目支出实付上下文已失效，请重新读取当前单据"
    );
  }
}

function requiredProjectExpenseExecutionText(
  value: string,
  label: string,
  trim = true
) {
  const normalized = trim ? value.trim() : value;
  if (!normalized.trim()) throw new Error(`请填写${label}`);
  return normalized;
}

export type ProjectExpenseFinanceFailureDisposition =
  | "same_fact"
  | "password_only"
  | "restart";

export function projectExpenseFinanceFailureDisposition(
  error: unknown
): ProjectExpenseFinanceFailureDisposition {
  if (
    error instanceof Error &&
    error.message.includes("当前密码不正确")
  ) {
    return "password_only";
  }
  if (
    error instanceof CoreFlowApiError &&
    error.status >= 500
  ) {
    return "same_fact";
  }
  if (
    error instanceof Error &&
    /网络连接失败|网络请求失败|Failed to fetch|fetch failed|NetworkError|Load failed|ECONNREFUSED/iu.test(
      error.message
    )
  ) {
    return "same_fact";
  }
  return "restart";
}

export function createProjectExpenseFinanceRecordAttemptState(): ProjectExpenseFinanceRecordAttemptState {
  return {
    submission: null,
    confirmationPasswordRejected: false,
    preflightVerified: false,
    preflightPromise: null,
    requestPromise: null
  };
}

export function recordProjectExpenseFinanceWithPreflight<TContext>(
  projectId: string,
  expenseRequestId: string,
  input: RecordProjectExpenseFinanceWithPreflightInput<TContext>,
  state: ProjectExpenseFinanceRecordAttemptState
) {
  if (state.requestPromise) return state.requestPromise;
  let submission: ProjectExpenseFinanceRecordSubmission;
  try {
    const existingSubmission = state.submission;
    submission =
      existingSubmission && state.confirmationPasswordRejected
        ? Object.freeze({
            ...existingSubmission,
            confirmationPassword:
              requiredProjectExpenseFinanceText(
                input.confirmationPassword,
                "当前密码",
                false
              )
          })
        : existingSubmission ??
          normalizeProjectExpenseFinanceRecord(
            projectId,
            expenseRequestId,
            input
          );
    if (
      submission.projectId !== projectId.trim() ||
      submission.expenseRequestId !==
        expenseRequestId.trim()
    ) {
      throw new Error(
        "项目支出财务入账重试单据已变化，请重新打开确认窗口"
      );
    }
    state.submission = submission;
    state.confirmationPasswordRejected = false;
  } catch (error) {
    return Promise.reject(error);
  }

  const request = executeProjectExpenseFinanceRecord(
    submission,
    state
  );
  state.requestPromise = request;
  void request.catch((error) => {
    const disposition =
      projectExpenseFinanceFailureDisposition(error);
    if (disposition === "password_only") {
      state.confirmationPasswordRejected = true;
    } else if (disposition === "restart") {
      state.submission = null;
      state.confirmationPasswordRejected = false;
      state.preflightVerified = false;
      state.preflightPromise = null;
    }
    if (state.requestPromise === request) {
      state.requestPromise = null;
    }
  });
  return request;
}

function normalizeProjectExpenseFinanceRecord<TContext>(
  projectId: string,
  expenseRequestId: string,
  input: RecordProjectExpenseFinanceWithPreflightInput<TContext>
): ProjectExpenseFinanceRecordSubmission {
  if (!input.isCurrent(input.context)) {
    throw new Error(
      "项目支出财务入账上下文已失效，请重新读取当前单据"
    );
  }
  const idempotencyKey =
    requiredProjectExpenseFinanceText(
      input.idempotencyKey,
      "项目支出财务入账幂等键"
    ).toLowerCase();
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(
      idempotencyKey
    )
  ) {
    throw new Error(
      "系统防重编号格式无效，请刷新页面后重试"
    );
  }
  const amountCents = requiredProjectExpenseFinanceText(
    input.amountCents,
    "财务入账金额"
  );
  if (!/^[1-9]\d*$/u.test(amountCents)) {
    throw new Error("财务入账金额必须为正整数分");
  }
  const occurredAt = requiredProjectExpenseFinanceText(
    input.occurredAt,
    "财务入账时间"
  );
  if (Number.isNaN(new Date(occurredAt).getTime())) {
    throw new Error("财务入账时间格式不正确");
  }
  const expectedExpenseUpdatedAt =
    requiredProjectExpenseFinanceText(
      input.expectedExpenseUpdatedAt,
      "项目支出版本"
    );
  if (
    Number.isNaN(
      new Date(expectedExpenseUpdatedAt).getTime()
    )
  ) {
    throw new Error("项目支出版本格式不正确");
  }
  return Object.freeze({
    projectId: requiredProjectExpenseFinanceText(
      projectId,
      "项目编号"
    ),
    expenseRequestId:
      requiredProjectExpenseFinanceText(
        expenseRequestId,
        "项目支出编号"
      ),
    amountCents,
    occurredAt,
    confirmationPassword:
      requiredProjectExpenseFinanceText(
        input.confirmationPassword,
        "当前密码",
        false
      ),
    expectedExpenseUpdatedAt,
    idempotencyKey,
    isCurrent: () => input.isCurrent(input.context)
  });
}

async function executeProjectExpenseFinanceRecord(
  submission: ProjectExpenseFinanceRecordSubmission,
  state: ProjectExpenseFinanceRecordAttemptState
): Promise<ProjectExpenseFinanceRecordReadModel> {
  assertProjectExpenseFinanceCurrent(submission);
  await verifyProjectExpenseFinancePreflight(
    submission,
    state
  );
  assertProjectExpenseFinanceCurrent(submission);
  const response = await recordProjectExpenseFinance(
    submission.projectId,
    submission.expenseRequestId,
    {
      amountCents: submission.amountCents,
      occurredAt: submission.occurredAt,
      confirmationPassword:
        submission.confirmationPassword,
      expectedExpenseUpdatedAt:
        submission.expectedExpenseUpdatedAt,
      idempotencyKey: submission.idempotencyKey
    }
  );
  assertProjectExpenseFinanceCurrent(submission);
  assertProjectExpenseFinanceRecordResponse(
    response,
    submission
  );
  return response;
}

function assertProjectExpenseFinanceRecordResponse(
  response: ProjectExpenseFinanceRecordReadModel,
  submission: ProjectExpenseFinanceRecordSubmission
) {
  if (
    !response ||
    typeof response.id !== "string" ||
    !response.id.trim() ||
    response.idempotencyKey !== submission.idempotencyKey ||
    response.projectId !== submission.projectId ||
    response.projectExpenseRequestId !==
      submission.expenseRequestId ||
    response.paymentRequestId !== null ||
    response.settlementId !== null ||
    response.direction !== "outflow" ||
    response.amountCents !== submission.amountCents ||
    typeof response.occurredAt !== "string" ||
    Number.isNaN(new Date(response.occurredAt).getTime()) ||
    new Date(response.occurredAt).getTime() !==
      new Date(submission.occurredAt).getTime() ||
    typeof response.createdByUserId !== "string" ||
    !response.createdByUserId.trim()
  ) {
    throw new Error(
      "项目支出财务入账响应与本次持久事实不一致，请刷新后核对"
    );
  }
}

export function projectExpenseFinanceCompletionIsAuthoritative(
  detail: ProjectExpenseApprovalLifecycleDetailReadModel,
  baseline: ProjectExpenseFinanceCompletionBaseline
) {
  const baselinePaid = projectExpenseFinanceCents(
    baseline.expectedPaidAmountCents
  );
  const baselineRecorded = projectExpenseFinanceCents(
    baseline.expectedFinanceRecordedAmountCents
  );
  const baselineRemaining = projectExpenseFinanceCents(
    baseline.expectedFinanceRemainingAmountCents
  );
  const submittedAmount = projectExpenseFinanceCents(
    baseline.amountCents
  );
  const latestPaid = projectExpenseFinanceCents(
    detail.paidAmountCents
  );
  const latestRecorded = projectExpenseFinanceCents(
    detail.financeRecordedAmountCents
  );
  const latestRemaining = projectExpenseFinanceCents(
    detail.financeRemainingAmountCents
  );
  if (
    baselinePaid === null ||
    baselineRecorded === null ||
    baselineRemaining === null ||
    submittedAmount === null ||
    latestPaid === null ||
    latestRecorded === null ||
    latestRemaining === null ||
    submittedAmount <= 0n
  ) {
    return false;
  }
  const enabledActions = detail.availableActions.filter(
    (action) =>
      action.key === "record_finance" && action.enabled
  );
  const contextMatches =
    enabledActions.length === 1
      ? detail.financeContext?.expectedExpenseUpdatedAt ===
        detail.lifecycleUpdatedAt
      : enabledActions.length === 0 &&
        detail.financeContext === null;
  return (
    detail.projectId === baseline.projectId &&
    detail.id === baseline.expenseRequestId &&
    typeof detail.lifecycleUpdatedAt === "string" &&
    Boolean(detail.lifecycleUpdatedAt) &&
    detail.lifecycleUpdatedAt !==
      baseline.expectedExpenseUpdatedAt &&
    baselineRemaining ===
      baselinePaid - baselineRecorded &&
    latestPaid >= baselinePaid &&
    latestRecorded >=
      baselineRecorded + submittedAmount &&
    latestRecorded <= latestPaid &&
    latestRemaining === latestPaid - latestRecorded &&
    enabledActions.length <= 1 &&
    contextMatches
  );
}

function projectExpenseFinanceCents(
  value: string
): bigint | null {
  if (!/^(0|[1-9]\d*)$/u.test(value)) {
    return null;
  }
  return BigInt(value);
}

async function verifyProjectExpenseFinancePreflight(
  submission: ProjectExpenseFinanceRecordSubmission,
  state: ProjectExpenseFinanceRecordAttemptState
) {
  if (state.preflightVerified) return;
  const preflight =
    state.preflightPromise ??
    fetchProjectExpenseApprovalDetail(
      submission.projectId,
      submission.expenseRequestId
    );
  state.preflightPromise = preflight;
  let detail: ProjectExpenseApprovalLifecycleDetailReadModel;
  try {
    detail = await preflight;
  } catch (error) {
    if (state.preflightPromise === preflight) {
      state.preflightPromise = null;
    }
    throw error;
  }
  assertProjectExpenseFinanceCurrent(submission);
  const enabledActions = detail.availableActions.filter(
    (action) =>
      action.key === "record_finance" && action.enabled
  );
  if (
    detail.projectId !== submission.projectId ||
    detail.id !== submission.expenseRequestId ||
    enabledActions.length !== 1 ||
    detail.lifecycleUpdatedAt !==
      submission.expectedExpenseUpdatedAt ||
    detail.financeContext?.expectedExpenseUpdatedAt !==
      submission.expectedExpenseUpdatedAt
  ) {
    state.preflightPromise = null;
    throw new Error(
      "项目支出财务入账资格或版本已变化，请刷新详情后重试"
    );
  }
  state.preflightVerified = true;
}

function assertProjectExpenseFinanceCurrent(
  submission: ProjectExpenseFinanceRecordSubmission
) {
  if (!submission.isCurrent()) {
    throw new Error(
      "项目支出财务入账上下文已失效，请重新读取当前单据"
    );
  }
}

function requiredProjectExpenseFinanceText(
  value: string,
  label: string,
  trim = true
) {
  const normalized = trim ? value.trim() : value;
  if (!normalized.trim()) throw new Error(`请填写${label}`);
  return normalized;
}
