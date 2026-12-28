import { apiFetch } from "./api-fetch";
import {
  extractApiErrorMessage,
  extractResponseRequestId,
  formatApiErrorMessage
} from "./error-message";

export type ProjectFinancingQuotaStatus =
  | "draft"
  | "approval_pending"
  | "approved"
  | "rejected"
  | "terminated"
  | "abandoned";

export interface ProjectFinancingQuotaActionReadModel {
  key: string;
  label: string;
  kind: string;
  enabled: boolean;
  disabledReason: string | null;
  requiredAction: string;
  requiresPassword?: boolean;
  requiresFile?: boolean;
  requiresSelfReviewConfirmation?: boolean;
}

export interface ProjectFinancingQuotaPendingDuty {
  nodeIndex: number;
  name: string;
  roleKeys: string[];
  requiresSelfReviewConfirmation: boolean;
}

export interface ProjectFinancingQuotaApprovalReadModel {
  status: string;
  currentNodeIndex: number;
  currentNodeName: string | null;
  isParallel?: boolean;
  pendingDuties?: ProjectFinancingQuotaPendingDuty[];
  currentHandlerNames?: string[];
  currentHandlerMode?: "single" | "any" | "all";
  currentHandlerSubtitle?: string | null;
  myApprovalTurnState?: "current" | "upcoming" | "none" | null;
  nodesAheadCount?: number | null;
  myUpcomingNodeName?: string | null;
}

export interface ProjectFinancingQuotaUsageGroupReadModel {
  executionType: string;
  executionId: string;
  businessType: string;
  businessId: string;
  businessCode?: string | null;
  summary?: string | null;
  targetPath?: string | null;
  occurredAt: string;
  projectCashNetAmountCents: string;
  financingQuotaNetAmountCents: string;
  currentQuotaDebitAmountCents: string;
  currentQuotaCreditAmountCents: string;
  currentQuotaNetAmountCents: string;
}

export interface ProjectFinancingQuotaRowReadModel {
  id: string;
  amountCents: string;
  reason: string;
  validUntil: string | null;
  status: ProjectFinancingQuotaStatus;
  statusLabel: string;
  requestedByName: string | null;
  approvedByName: string | null;
  approvedAt: string | null;
  terminatedAt: string | null;
  terminatedByName: string | null;
  terminationReason: string | null;
  createdAt: string;
  updatedAt: string;
  isExpired: boolean;
  netUsedAmountCents: string;
  availableAmountCents: string;
  currentApproval: ProjectFinancingQuotaApprovalReadModel | null;
  canWithdrawApproval?: boolean;
  canEditDraft?: boolean;
  canResubmit?: boolean;
  canAbandonDraft?: boolean;
  currentHandlerNames?: string[];
  currentHandlerMode?: "single" | "any" | "all";
  currentHandlerSubtitle?: string | null;
  myApprovalTurnState?: "current" | "upcoming" | "none" | null;
  nodesAheadCount?: number | null;
  myUpcomingNodeName?: string | null;
  lifecycleToken: string;
  reviewAction: ProjectFinancingQuotaActionReadModel;
  terminateAction: ProjectFinancingQuotaActionReadModel;
  usageGroups: ProjectFinancingQuotaUsageGroupReadModel[];
}

export interface ProjectFinancingQuotaWorkbenchReadModel {
  project: {
    id: string;
    code: string;
    name: string;
  };
  policy: {
    allocationOrder: Array<"project_cash" | "financing_quota">;
    userSelectable: false;
  };
  summary: {
    quotaAmountCents: string;
    netUsedAmountCents: string;
    currentlyAvailableAmountCents: string;
  };
  requestAction: ProjectFinancingQuotaActionReadModel;
  canWithdrawAny?: boolean;
  canEditAnyDraft?: boolean;
  canResubmitAnyDraft?: boolean;
  canAbandonAnyDraft?: boolean;
  rows: ProjectFinancingQuotaRowReadModel[];
}

export type ProjectFinancingQuotaReviewDecision = "approve" | "reject" | "return_to_previous";

export interface ProjectFinancingQuotaReviewReceipt {
  kind: "applied" | "replayed";
  actionId: string;
  projectId: string;
  quotaId: string;
}

export interface ProjectFinancingQuotaReviewCapabilityReadModel {
  projectId: string;
  quotaId: string;
  status: ProjectFinancingQuotaStatus;
  lifecycleToken: string;
  reviewAction: ProjectFinancingQuotaActionReadModel;
}

export interface ProjectFinancingQuotaReviewResult {
  receipt: ProjectFinancingQuotaReviewReceipt;
  workbench: ProjectFinancingQuotaWorkbenchReadModel;
}

export interface ProjectFinancingQuotaReviewInput<TContext> {
  decision: ProjectFinancingQuotaReviewDecision;
  confirmationPassword: string;
  comment?: string;
  selfReviewReason?: string;
  requiresSelfReviewConfirmation: boolean;
  expectedNodeIndex?: number;
  actionId: string;
  lifecycleToken: string;
  context: TContext;
  isCurrent: (context: TContext) => boolean;
}

export interface ProjectFinancingQuotaReviewSubmission {
  projectId: string;
  quotaId: string;
  decision: ProjectFinancingQuotaReviewDecision;
  confirmationPassword: string;
  comment?: string;
  selfReviewReason?: string;
  requiresSelfReviewConfirmation: boolean;
  expectedNodeIndex?: number;
  actionId: string;
  lifecycleToken: string;
  isCurrent: () => boolean;
}

export interface ProjectFinancingQuotaReviewAttemptState {
  submission: ProjectFinancingQuotaReviewSubmission | null;
  reviewPromise: Promise<ProjectFinancingQuotaReviewResult> | null;
  preflightVerified: boolean;
  businessReceipt: ProjectFinancingQuotaReviewReceipt | null;
}

export interface ProjectFinancingQuotaReviewExecutionSubmission<TContext> {
  projectId: string;
  quotaId: string;
  confirmationPassword: string;
  comment?: string;
  selfReviewReason?: string;
  requiresSelfReviewConfirmation: boolean;
  expectedNodeIndex?: number;
  actionId: string;
  lifecycleToken: string;
  context: TContext;
}

export type ProjectFinancingQuotaReviewExecutionResult<TContext> =
  | { status: "not_started" }
  | { status: "stale"; context: TContext }
  | {
      status: "completed";
      context: TContext;
      result: ProjectFinancingQuotaReviewResult;
    }
  | { status: "failed"; context: TContext };

export interface ProjectFinancingQuotaReviewExecutionState<TContext> {
  promise: Promise<ProjectFinancingQuotaReviewExecutionResult<TContext>> | null;
}

export interface ExecuteProjectFinancingQuotaReviewActionInput<TContext> {
  decision: ProjectFinancingQuotaReviewDecision;
  attemptState: ProjectFinancingQuotaReviewAttemptState;
  capture: (
    decision: ProjectFinancingQuotaReviewDecision
  ) => ProjectFinancingQuotaReviewExecutionSubmission<TContext> | null;
  current: (context: TContext) => boolean;
  complete: (
    context: TContext,
    result: ProjectFinancingQuotaReviewResult
  ) => void | Promise<void>;
  fail: (context: TContext, error: unknown) => void | Promise<void>;
  finish: (context: TContext) => void;
}

export interface ProjectFinancingQuotaTerminationReceipt {
  kind: "applied" | "replayed";
  actionId: string;
  projectId: string;
  quotaId: string;
}

export interface ProjectFinancingQuotaTerminationCapabilityReadModel {
  projectId: string;
  quotaId: string;
  status: ProjectFinancingQuotaStatus;
  lifecycleToken: string;
  terminateAction: ProjectFinancingQuotaActionReadModel;
}

export interface ProjectFinancingQuotaTerminationResult {
  receipt: ProjectFinancingQuotaTerminationReceipt;
  workbench: ProjectFinancingQuotaWorkbenchReadModel;
}

export interface ProjectFinancingQuotaTerminationInput<TContext> {
  reason: string;
  confirmationPassword: string;
  actionId: string;
  lifecycleToken: string;
  context: TContext;
  isCurrent: (context: TContext) => boolean;
}

export interface ProjectFinancingQuotaTerminationSubmission {
  projectId: string;
  quotaId: string;
  reason: string;
  confirmationPassword: string;
  actionId: string;
  lifecycleToken: string;
  isCurrent: () => boolean;
}

export interface ProjectFinancingQuotaTerminationAttemptState {
  submission: ProjectFinancingQuotaTerminationSubmission | null;
  terminationPromise: Promise<ProjectFinancingQuotaTerminationResult> | null;
  preflightVerified: boolean;
  businessReceipt: ProjectFinancingQuotaTerminationReceipt | null;
}

export interface ProjectFinancingQuotaTerminationExecutionSubmission<TContext> {
  projectId: string;
  quotaId: string;
  reason: string;
  confirmationPassword: string;
  actionId: string;
  lifecycleToken: string;
  context: TContext;
}

export type ProjectFinancingQuotaTerminationExecutionResult<TContext> =
  | { status: "not_started" }
  | { status: "stale"; context: TContext }
  | {
      status: "completed";
      context: TContext;
      result: ProjectFinancingQuotaTerminationResult;
    }
  | { status: "failed"; context: TContext };

export interface ProjectFinancingQuotaTerminationExecutionState<TContext> {
  promise: Promise<ProjectFinancingQuotaTerminationExecutionResult<TContext>> | null;
}

export interface ExecuteProjectFinancingQuotaTerminationActionInput<TContext> {
  attemptState: ProjectFinancingQuotaTerminationAttemptState;
  capture: () => ProjectFinancingQuotaTerminationExecutionSubmission<TContext> | null;
  current: (context: TContext) => boolean;
  complete: (
    context: TContext,
    result: ProjectFinancingQuotaTerminationResult
  ) => void | Promise<void>;
  fail: (context: TContext, error: unknown) => void | Promise<void>;
  finish: (context: TContext) => void;
}

export class ProjectFinancingQuotaApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string | null
  ) {
    super(message);
    this.name = "ProjectFinancingQuotaApiError";
  }
}

export interface ProjectOverviewRequestOwner {
  begin(): number;
  isCurrent(requestId: number): boolean;
  invalidate(): void;
}

export function createProjectOverviewRequestOwner(): ProjectOverviewRequestOwner {
  let currentRequestId = 0;
  return {
    begin() {
      currentRequestId += 1;
      return currentRequestId;
    },
    isCurrent(requestId) {
      return requestId === currentRequestId;
    },
    invalidate() {
      currentRequestId += 1;
    }
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringOrNull(value: unknown): value is string | null {
  return typeof value === "string" || value === null;
}

function isMoneyText(value: unknown): value is string {
  return typeof value === "string" && /^-?\d+$/.test(value);
}

function isActionReadModel(
  value: unknown
): value is ProjectFinancingQuotaActionReadModel {
  if (!isRecord(value)) return false;
  return (
    typeof value.key === "string" &&
    typeof value.label === "string" &&
    typeof value.kind === "string" &&
    typeof value.enabled === "boolean" &&
    isStringOrNull(value.disabledReason) &&
    typeof value.requiredAction === "string" &&
    (value.requiresPassword === undefined ||
      typeof value.requiresPassword === "boolean") &&
    (value.requiresFile === undefined || typeof value.requiresFile === "boolean") &&
    (value.requiresSelfReviewConfirmation === undefined ||
      typeof value.requiresSelfReviewConfirmation === "boolean")
  );
}

function isPendingDutyReadModel(
  value: unknown
): value is ProjectFinancingQuotaPendingDuty {
  if (!isRecord(value)) return false;
  return (
    Number.isInteger(value.nodeIndex) &&
    Number(value.nodeIndex) >= 0 &&
    typeof value.name === "string" &&
    value.name.trim().length > 0 &&
    Array.isArray(value.roleKeys) &&
    value.roleKeys.every((role) => typeof role === "string") &&
    typeof value.requiresSelfReviewConfirmation === "boolean"
  );
}

function isApprovalReadModel(
  value: unknown
): value is ProjectFinancingQuotaApprovalReadModel {
  if (!isRecord(value)) return false;
  return (
    typeof value.status === "string" &&
    Number.isInteger(value.currentNodeIndex) &&
    Number(value.currentNodeIndex) >= 0 &&
    isStringOrNull(value.currentNodeName) &&
    (value.isParallel === undefined || typeof value.isParallel === "boolean") &&
    (value.pendingDuties === undefined ||
      (Array.isArray(value.pendingDuties) &&
        value.pendingDuties.every(isPendingDutyReadModel)))
  );
}

function isUsageGroupReadModel(
  value: unknown
): value is ProjectFinancingQuotaUsageGroupReadModel {
  if (!isRecord(value)) return false;
  return (
    typeof value.executionType === "string" &&
    typeof value.executionId === "string" &&
    typeof value.businessType === "string" &&
    typeof value.businessId === "string" &&
    (value.businessCode === undefined || isStringOrNull(value.businessCode)) &&
    (value.summary === undefined || isStringOrNull(value.summary)) &&
    (value.targetPath === undefined || isStringOrNull(value.targetPath)) &&
    typeof value.occurredAt === "string" &&
    isMoneyText(value.projectCashNetAmountCents) &&
    isMoneyText(value.financingQuotaNetAmountCents) &&
    isMoneyText(value.currentQuotaDebitAmountCents) &&
    isMoneyText(value.currentQuotaCreditAmountCents) &&
    isMoneyText(value.currentQuotaNetAmountCents)
  );
}

function isQuotaStatus(value: unknown): value is ProjectFinancingQuotaStatus {
  return (
    value === "draft" ||
    value === "approval_pending" ||
    value === "approved" ||
    value === "rejected" ||
    value === "terminated" ||
    value === "abandoned"
  );
}

function isQuotaRowReadModel(
  value: unknown
): value is ProjectFinancingQuotaRowReadModel {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === "string" &&
    isMoneyText(value.amountCents) &&
    typeof value.reason === "string" &&
    isStringOrNull(value.validUntil) &&
    isQuotaStatus(value.status) &&
    typeof value.statusLabel === "string" &&
    isStringOrNull(value.requestedByName) &&
    isStringOrNull(value.approvedByName) &&
    isStringOrNull(value.approvedAt) &&
    isStringOrNull(value.terminatedAt) &&
    isStringOrNull(value.terminatedByName) &&
    isStringOrNull(value.terminationReason) &&
    typeof value.createdAt === "string" &&
    typeof value.updatedAt === "string" &&
    typeof value.isExpired === "boolean" &&
    isMoneyText(value.netUsedAmountCents) &&
    isMoneyText(value.availableAmountCents) &&
    (value.currentApproval === null || isApprovalReadModel(value.currentApproval)) &&
    isLifecycleToken(value.lifecycleToken) &&
    isActionReadModel(value.reviewAction) &&
    isActionReadModel(value.terminateAction) &&
    Array.isArray(value.usageGroups) &&
    value.usageGroups.every(isUsageGroupReadModel)
  );
}

function isWorkbenchReadModel(
  value: unknown,
  expectedProjectId: string
): value is ProjectFinancingQuotaWorkbenchReadModel {
  if (!isRecord(value)) return false;
  const { project, policy, summary } = value;
  return (
    isRecord(project) &&
    project.id === expectedProjectId &&
    typeof project.code === "string" &&
    typeof project.name === "string" &&
    isRecord(policy) &&
    Array.isArray(policy.allocationOrder) &&
    policy.allocationOrder.length === 2 &&
    policy.allocationOrder[0] === "project_cash" &&
    policy.allocationOrder[1] === "financing_quota" &&
    policy.userSelectable === false &&
    isRecord(summary) &&
    isMoneyText(summary.quotaAmountCents) &&
    isMoneyText(summary.netUsedAmountCents) &&
    isMoneyText(summary.currentlyAvailableAmountCents) &&
    isActionReadModel(value.requestAction) &&
    Array.isArray(value.rows) &&
    value.rows.every(isQuotaRowReadModel)
  );
}

function invalidReviewResponse(): ProjectFinancingQuotaApiError {
  return new ProjectFinancingQuotaApiError(
    "项目垫资额度审批回执与本次操作不一致，请刷新后核对",
    502,
    "PROJECT_FINANCING_QUOTA_INVALID_REVIEW_RESPONSE"
  );
}

function invalidTerminationResponse(): ProjectFinancingQuotaApiError {
  return new ProjectFinancingQuotaApiError(
    "项目垫资额度终止回执与本次操作不一致，请刷新后核对",
    502,
    "PROJECT_FINANCING_QUOTA_INVALID_TERMINATION_RESPONSE"
  );
}

async function responseError(
  response: Response,
  fallback: string
): Promise<ProjectFinancingQuotaApiError> {
  let message = "";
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
    message = formatApiErrorMessage("", response.status, fallback, requestId);
  }
  return new ProjectFinancingQuotaApiError(message, response.status, code);
}

export async function fetchProjectFinancingQuotaWorkbench(
  projectId: string
): Promise<ProjectFinancingQuotaWorkbenchReadModel> {
  const response = await apiFetch(
    `/projects/${encodeURIComponent(projectId)}/financing-quotas`
  );
  return parseProjectFinancingQuotaWorkbenchResponse(
    response,
    projectId,
    "读取项目垫资额度失败"
  );
}

async function parseProjectFinancingQuotaWorkbenchResponse(
  response: Response,
  projectId: string,
  errorFallback: string
): Promise<ProjectFinancingQuotaWorkbenchReadModel> {
  if (!response.ok) {
    throw await responseError(response, errorFallback);
  }
  let data: unknown;
  try {
    data = JSON.parse(await response.clone().text()) as unknown;
  } catch {
    throw new ProjectFinancingQuotaApiError(
      "项目垫资额度数据格式异常，请刷新后重试",
      502,
      "PROJECT_FINANCING_QUOTA_INVALID_RESPONSE"
    );
  }
  if (!isWorkbenchReadModel(data, projectId)) {
    throw new ProjectFinancingQuotaApiError(
      "项目垫资额度数据格式异常，请刷新后重试",
      502,
      "PROJECT_FINANCING_QUOTA_INVALID_RESPONSE"
    );
  }
  return response.json() as Promise<ProjectFinancingQuotaWorkbenchReadModel>;
}

export function createProjectFinancingQuotaReviewAttemptState(): ProjectFinancingQuotaReviewAttemptState {
  return {
    submission: null,
    reviewPromise: null,
    preflightVerified: false,
    businessReceipt: null
  };
}

export function createProjectFinancingQuotaReviewExecutionState<TContext>(): ProjectFinancingQuotaReviewExecutionState<TContext> {
  return { promise: null };
}

export function createProjectFinancingQuotaTerminationAttemptState(): ProjectFinancingQuotaTerminationAttemptState {
  return {
    submission: null,
    terminationPromise: null,
    preflightVerified: false,
    businessReceipt: null
  };
}

export function createProjectFinancingQuotaTerminationExecutionState<TContext>(): ProjectFinancingQuotaTerminationExecutionState<TContext> {
  return { promise: null };
}

export async function fetchProjectFinancingQuotaReviewCapability(
  projectId: string,
  quotaId: string
): Promise<ProjectFinancingQuotaReviewCapabilityReadModel> {
  const normalizedProjectId = requiredText(projectId, "当前项目");
  const normalizedQuotaId = requiredText(quotaId, "垫资额度");
  const response = await apiFetch(
    `/projects/${encodeURIComponent(normalizedProjectId)}/financing-quotas/${encodeURIComponent(normalizedQuotaId)}/review-capability`
  );
  if (!response.ok) {
    throw await responseError(response, "读取项目垫资额度审批资格失败");
  }
  let data: unknown;
  try {
    data = JSON.parse(await response.clone().text()) as unknown;
  } catch {
    throw new ProjectFinancingQuotaApiError(
      "项目垫资额度审批资格数据格式异常，请刷新后重试",
      502,
      "PROJECT_FINANCING_QUOTA_INVALID_REVIEW_CAPABILITY_RESPONSE"
    );
  }
  if (
    !isReviewCapabilityReadModel(
      data,
      normalizedProjectId,
      normalizedQuotaId
    )
  ) {
    throw new ProjectFinancingQuotaApiError(
      "项目垫资额度审批资格数据格式异常，请刷新后重试",
      502,
      "PROJECT_FINANCING_QUOTA_INVALID_REVIEW_CAPABILITY_RESPONSE"
    );
  }
  return response.json() as Promise<ProjectFinancingQuotaReviewCapabilityReadModel>;
}

function isReviewCapabilityReadModel(
  value: unknown,
  expectedProjectId: string,
  expectedQuotaId: string
): value is ProjectFinancingQuotaReviewCapabilityReadModel {
  if (!isRecord(value)) return false;
  const expectedKeys = [
    "lifecycleToken",
    "projectId",
    "quotaId",
    "reviewAction",
    "status"
  ];
  return (
    Object.keys(value).sort().join("|") === expectedKeys.join("|") &&
    value.projectId === expectedProjectId &&
    value.quotaId === expectedQuotaId &&
    isQuotaStatus(value.status) &&
    isLifecycleToken(value.lifecycleToken) &&
    isActionReadModel(value.reviewAction)
  );
}

function projectFinancingQuotaReviewRow(
  workbench: ProjectFinancingQuotaWorkbenchReadModel,
  quotaId: string
): ProjectFinancingQuotaRowReadModel {
  const rows = workbench.rows.filter((row) => row.id === quotaId);
  if (rows.length !== 1) {
    throw new ProjectFinancingQuotaApiError(
      "项目垫资额度审批对象已变化，请刷新台账后重试",
      409,
      "PROJECT_FINANCING_QUOTA_REVIEW_TARGET_CHANGED"
    );
  }
  return rows[0]!;
}

function reviewProjectFinancingQuotaWithPreflight<TContext>(
  projectId: string,
  quotaId: string,
  input: ProjectFinancingQuotaReviewInput<TContext>,
  state: ProjectFinancingQuotaReviewAttemptState
): Promise<ProjectFinancingQuotaReviewResult> {
  if (state.reviewPromise) return state.reviewPromise;

  let submission: ProjectFinancingQuotaReviewSubmission;
  try {
    submission =
      state.submission ?? normalizeReviewSubmission(projectId, quotaId, input);
    if (submission.projectId !== projectId || submission.quotaId !== quotaId) {
      throw new Error("项目垫资额度审批对象已变化，请重新打开确认窗口");
    }
    state.submission = submission;
  } catch (error) {
    return Promise.reject(error);
  }

  const review = executeProjectFinancingQuotaReview(submission, state);
  state.reviewPromise = review;
  void review.catch(() => {
    if (state.reviewPromise === review) {
      state.reviewPromise = null;
    }
  });
  return review;
}

export function executeProjectFinancingQuotaReviewAction<TContext>(
  input: ExecuteProjectFinancingQuotaReviewActionInput<TContext>,
  state: ProjectFinancingQuotaReviewExecutionState<TContext>
): Promise<ProjectFinancingQuotaReviewExecutionResult<TContext>> {
  if (state.promise) return state.promise;
  const submission = input.capture(input.decision);
  if (!submission) {
    return Promise.resolve({ status: "not_started" });
  }

  const execution = executeCapturedProjectFinancingQuotaReview(
    input,
    submission
  ).finally(() => {
    if (state.promise === execution) {
      state.promise = null;
    }
  });
  state.promise = execution;
  return execution;
}

async function executeCapturedProjectFinancingQuotaReview<TContext>(
  input: ExecuteProjectFinancingQuotaReviewActionInput<TContext>,
  submission: ProjectFinancingQuotaReviewExecutionSubmission<TContext>
): Promise<ProjectFinancingQuotaReviewExecutionResult<TContext>> {
  const context = submission.context;
  try {
    const result = await reviewProjectFinancingQuotaWithPreflight(
      submission.projectId,
      submission.quotaId,
      {
        decision: input.decision,
        confirmationPassword: submission.confirmationPassword,
        ...(submission.comment ? { comment: submission.comment } : {}),
        ...(submission.selfReviewReason
          ? { selfReviewReason: submission.selfReviewReason }
          : {}),
        requiresSelfReviewConfirmation:
          submission.requiresSelfReviewConfirmation,
        ...(submission.expectedNodeIndex !== undefined
          ? { expectedNodeIndex: submission.expectedNodeIndex }
          : {}),
        actionId: submission.actionId,
        lifecycleToken: submission.lifecycleToken,
        context,
        isCurrent: input.current
      },
      input.attemptState
    );
    if (!input.current(context)) {
      return { status: "stale", context };
    }
    await input.complete(context, result);
    return { status: "completed", context, result };
  } catch (error) {
    await input.fail(context, error);
    return { status: "failed", context };
  } finally {
    input.finish(context);
  }
}

function normalizeReviewSubmission<TContext>(
  projectId: string,
  quotaId: string,
  input: ProjectFinancingQuotaReviewInput<TContext>
): ProjectFinancingQuotaReviewSubmission {
  if (!input.isCurrent(input.context)) {
    throw new Error("项目垫资额度审批上下文已失效，请重新读取当前项目");
  }
  const normalizedProjectId = requiredText(projectId, "当前项目");
  const normalizedQuotaId = requiredText(quotaId, "垫资额度");
  const actionId = requiredText(input.actionId, "审批操作键").toLowerCase();
  if (!isUuidV4(actionId)) {
    throw new Error("审批操作键格式异常，请重新打开确认窗口");
  }
  const lifecycleToken = requiredText(input.lifecycleToken, "审批生命周期标识");
  if (!isLifecycleToken(lifecycleToken)) {
    throw new Error("审批生命周期标识格式异常，请刷新台账后重试");
  }
  if (
    input.decision !== "approve" &&
    input.decision !== "reject" &&
    input.decision !== "return_to_previous"
  ) {
    throw new Error("项目垫资额度审批决定无效");
  }
  if (typeof input.requiresSelfReviewConfirmation !== "boolean") {
    throw new Error("项目垫资额度自审确认标识异常");
  }
  if (
    input.expectedNodeIndex !== undefined &&
    (!Number.isInteger(input.expectedNodeIndex) || input.expectedNodeIndex < 0)
  ) {
    throw new Error("审批节点序号异常，请重新打开确认窗口");
  }
  const confirmationPassword = input.confirmationPassword;
  if (!confirmationPassword.trim()) {
    throw new Error("请输入当前登录密码");
  }
  const comment = input.comment?.trim() || undefined;
  const selfReviewReason = input.selfReviewReason?.trim() || undefined;
  if (input.decision === "return_to_previous" && !comment) {
    throw new Error("退回上一节点时必须填写原因");
  }
  if (comment && Array.from(comment).length > 500) {
    throw new Error("审批意见不能超过 500 个字符");
  }
  if (selfReviewReason && Array.from(selfReviewReason).length > 500) {
    throw new Error("本人独立复核说明不能超过 500 个字符");
  }
  if (input.requiresSelfReviewConfirmation && !selfReviewReason) {
    throw new Error("请填写财务主管本人独立复核说明");
  }

  return {
    projectId: normalizedProjectId,
    quotaId: normalizedQuotaId,
    decision: input.decision,
    confirmationPassword,
    ...(comment ? { comment } : {}),
    ...(input.requiresSelfReviewConfirmation && selfReviewReason
      ? { selfReviewReason }
      : {}),
    requiresSelfReviewConfirmation: input.requiresSelfReviewConfirmation,
    ...(input.expectedNodeIndex !== undefined
      ? { expectedNodeIndex: input.expectedNodeIndex }
      : {}),
    actionId,
    lifecycleToken,
    isCurrent: () => input.isCurrent(input.context)
  };
}

async function executeProjectFinancingQuotaReview(
  submission: ProjectFinancingQuotaReviewSubmission,
  state: ProjectFinancingQuotaReviewAttemptState
): Promise<ProjectFinancingQuotaReviewResult> {
  if (state.businessReceipt) {
    return refreshReviewedQuota(submission, state.businessReceipt);
  }

  if (!state.preflightVerified) {
    await verifyReviewAction(submission);
    state.preflightVerified = true;
  }
  assertReviewCurrent(submission);
  let receipt: ProjectFinancingQuotaReviewReceipt;
  try {
    receipt = await postProjectFinancingQuotaReview(submission);
  } catch (error) {
    if (error instanceof ProjectFinancingQuotaApiError && error.status < 500) {
      state.submission = null;
      state.preflightVerified = false;
      state.businessReceipt = null;
    }
    throw error;
  }
  state.businessReceipt = receipt;
  assertReviewCurrent(submission);
  return refreshReviewedQuota(submission, receipt);
}

async function verifyReviewAction(
  submission: ProjectFinancingQuotaReviewSubmission
) {
  assertReviewCurrent(submission);
  const capability = await fetchProjectFinancingQuotaReviewCapability(
    submission.projectId,
    submission.quotaId
  );
  assertReviewCurrent(submission);
  if (
    capability.status !== "approval_pending" ||
    capability.lifecycleToken !== submission.lifecycleToken ||
    !reviewActionEnabled(
      capability.reviewAction,
      submission.requiresSelfReviewConfirmation
    )
  ) {
    throw new Error("项目垫资额度审批资格已变化，请刷新台账后重试");
  }
}

async function postProjectFinancingQuotaReview(
  submission: ProjectFinancingQuotaReviewSubmission
): Promise<ProjectFinancingQuotaReviewReceipt> {
  const response = await apiFetch(
    `/projects/${encodeURIComponent(submission.projectId)}/financing-quotas/${encodeURIComponent(submission.quotaId)}/approval`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        decision: submission.decision,
        confirmationPassword: submission.confirmationPassword,
        ...(submission.comment ? { comment: submission.comment } : {}),
        ...(submission.selfReviewReason
          ? { selfReviewReason: submission.selfReviewReason }
          : {}),
        ...(submission.expectedNodeIndex !== undefined
          ? { expectedNodeIndex: submission.expectedNodeIndex }
          : {}),
        actionId: submission.actionId,
        expectedLifecycleToken: submission.lifecycleToken
      })
    }
  );
  if (!response.ok) {
    throw await responseError(response, "审批项目垫资额度失败");
  }
  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw invalidReviewResponse();
  }
  if (!isReviewReceipt(data, submission)) {
    throw invalidReviewResponse();
  }
  return data;
}

async function refreshReviewedQuota(
  submission: ProjectFinancingQuotaReviewSubmission,
  receipt: ProjectFinancingQuotaReviewReceipt
): Promise<ProjectFinancingQuotaReviewResult> {
  assertReviewCurrent(submission);
  const workbench = await fetchProjectFinancingQuotaWorkbench(
    submission.projectId
  );
  const row = projectFinancingQuotaReviewRow(workbench, submission.quotaId);
  assertReviewCurrent(submission);
  if (row.lifecycleToken === submission.lifecycleToken) {
    throw new ProjectFinancingQuotaApiError(
      "项目垫资额度权威台账尚未显示本次审批，请手动刷新后核对",
      502,
      "PROJECT_FINANCING_QUOTA_REVIEW_NOT_AUTHORITATIVE"
    );
  }
  return { receipt, workbench };
}

function isReviewReceipt(
  value: unknown,
  submission: ProjectFinancingQuotaReviewSubmission
): value is ProjectFinancingQuotaReviewReceipt {
  if (!isRecord(value)) return false;
  const expectedKeys = ["actionId", "kind", "projectId", "quotaId"];
  return (
    Object.keys(value).sort().join("|") === expectedKeys.join("|") &&
    (value.kind === "applied" || value.kind === "replayed") &&
    value.actionId === submission.actionId &&
    value.projectId === submission.projectId &&
    value.quotaId === submission.quotaId
  );
}

export function reviewActionEnabled(
  action: ProjectFinancingQuotaActionReadModel,
  requiresSelfReviewConfirmation =
    action.requiresSelfReviewConfirmation === true
) {
  return (
    action.key === "review_financing_quota" &&
    action.enabled &&
    action.requiresPassword === true &&
    action.requiredAction === "project.financing_quota.approve" &&
    (action.requiresSelfReviewConfirmation === true) ===
      requiresSelfReviewConfirmation
  );
}

function assertReviewCurrent(
  submission: ProjectFinancingQuotaReviewSubmission
) {
  if (!submission.isCurrent()) {
    throw new Error("项目垫资额度审批上下文已失效，请重新读取当前项目");
  }
}

export async function fetchProjectFinancingQuotaTerminationCapability(
  projectId: string,
  quotaId: string
): Promise<ProjectFinancingQuotaTerminationCapabilityReadModel> {
  const normalizedProjectId = requiredText(projectId, "当前项目");
  const normalizedQuotaId = requiredText(quotaId, "垫资额度");
  const response = await apiFetch(
    `/projects/${encodeURIComponent(normalizedProjectId)}/financing-quotas/${encodeURIComponent(normalizedQuotaId)}/termination-capability`
  );
  if (!response.ok) {
    throw await responseError(response, "读取项目垫资额度终止资格失败");
  }
  let data: unknown;
  try {
    data = JSON.parse(await response.clone().text()) as unknown;
  } catch {
    throw new ProjectFinancingQuotaApiError(
      "项目垫资额度终止资格数据格式异常，请刷新后重试",
      502,
      "PROJECT_FINANCING_QUOTA_INVALID_TERMINATION_CAPABILITY_RESPONSE"
    );
  }
  if (
    !isTerminationCapabilityReadModel(
      data,
      normalizedProjectId,
      normalizedQuotaId
    )
  ) {
    throw new ProjectFinancingQuotaApiError(
      "项目垫资额度终止资格数据格式异常，请刷新后重试",
      502,
      "PROJECT_FINANCING_QUOTA_INVALID_TERMINATION_CAPABILITY_RESPONSE"
    );
  }
  return response.json() as Promise<ProjectFinancingQuotaTerminationCapabilityReadModel>;
}

function isTerminationCapabilityReadModel(
  value: unknown,
  expectedProjectId: string,
  expectedQuotaId: string
): value is ProjectFinancingQuotaTerminationCapabilityReadModel {
  if (!isRecord(value)) return false;
  const expectedKeys = [
    "lifecycleToken",
    "projectId",
    "quotaId",
    "status",
    "terminateAction"
  ];
  return (
    Object.keys(value).sort().join("|") === expectedKeys.join("|") &&
    value.projectId === expectedProjectId &&
    value.quotaId === expectedQuotaId &&
    isQuotaStatus(value.status) &&
    isLifecycleToken(value.lifecycleToken) &&
    isTerminationActionReadModel(value.terminateAction)
  );
}

function isTerminationActionReadModel(
  value: unknown
): value is ProjectFinancingQuotaActionReadModel {
  if (!isRecord(value)) return false;
  const expectedKeys = [
    "disabledReason",
    "enabled",
    "key",
    "kind",
    "label",
    "requiredAction",
    "requiresPassword"
  ];
  return (
    Object.keys(value).sort().join("|") === expectedKeys.join("|") &&
    value.key === "terminate_financing_quota" &&
    typeof value.label === "string" &&
    value.label.trim().length > 0 &&
    value.kind === "danger" &&
    typeof value.enabled === "boolean" &&
    (value.enabled
      ? value.disabledReason === null
      : typeof value.disabledReason === "string" &&
        value.disabledReason.trim().length > 0) &&
    value.requiredAction === "project.financing_quota.terminate" &&
    value.requiresPassword === true
  );
}

function projectFinancingQuotaTerminationRow(
  workbench: ProjectFinancingQuotaWorkbenchReadModel,
  quotaId: string
): ProjectFinancingQuotaRowReadModel {
  const rows = workbench.rows.filter((row) => row.id === quotaId);
  if (rows.length !== 1) {
    throw new ProjectFinancingQuotaApiError(
      "项目垫资额度终止对象已变化，请刷新台账后重试",
      409,
      "PROJECT_FINANCING_QUOTA_TERMINATION_TARGET_CHANGED"
    );
  }
  return rows[0]!;
}

function terminateProjectFinancingQuotaWithPreflight<TContext>(
  projectId: string,
  quotaId: string,
  input: ProjectFinancingQuotaTerminationInput<TContext>,
  state: ProjectFinancingQuotaTerminationAttemptState
): Promise<ProjectFinancingQuotaTerminationResult> {
  if (state.terminationPromise) return state.terminationPromise;

  let submission: ProjectFinancingQuotaTerminationSubmission;
  try {
    submission =
      state.submission ?? normalizeTerminationSubmission(projectId, quotaId, input);
    if (submission.projectId !== projectId || submission.quotaId !== quotaId) {
      throw new Error("项目垫资额度终止对象已变化，请重新打开确认窗口");
    }
    state.submission = submission;
  } catch (error) {
    return Promise.reject(error);
  }

  const termination = executeProjectFinancingQuotaTermination(
    submission,
    state
  );
  state.terminationPromise = termination;
  void termination.catch(() => {
    if (state.terminationPromise === termination) {
      state.terminationPromise = null;
    }
  });
  return termination;
}

export function executeProjectFinancingQuotaTerminationAction<TContext>(
  input: ExecuteProjectFinancingQuotaTerminationActionInput<TContext>,
  state: ProjectFinancingQuotaTerminationExecutionState<TContext>
): Promise<ProjectFinancingQuotaTerminationExecutionResult<TContext>> {
  if (state.promise) return state.promise;
  const submission = input.capture();
  if (!submission) {
    return Promise.resolve({ status: "not_started" });
  }

  const execution = executeCapturedProjectFinancingQuotaTermination(
    input,
    submission
  ).finally(() => {
    if (state.promise === execution) {
      state.promise = null;
    }
  });
  state.promise = execution;
  return execution;
}

async function executeCapturedProjectFinancingQuotaTermination<TContext>(
  input: ExecuteProjectFinancingQuotaTerminationActionInput<TContext>,
  submission: ProjectFinancingQuotaTerminationExecutionSubmission<TContext>
): Promise<ProjectFinancingQuotaTerminationExecutionResult<TContext>> {
  const context = submission.context;
  try {
    const result = await terminateProjectFinancingQuotaWithPreflight(
      submission.projectId,
      submission.quotaId,
      {
        reason: submission.reason,
        confirmationPassword: submission.confirmationPassword,
        actionId: submission.actionId,
        lifecycleToken: submission.lifecycleToken,
        context,
        isCurrent: input.current
      },
      input.attemptState
    );
    if (!input.current(context)) {
      return { status: "stale", context };
    }
    await input.complete(context, result);
    return { status: "completed", context, result };
  } catch (error) {
    await input.fail(context, error);
    return { status: "failed", context };
  } finally {
    input.finish(context);
  }
}

function normalizeTerminationSubmission<TContext>(
  projectId: string,
  quotaId: string,
  input: ProjectFinancingQuotaTerminationInput<TContext>
): ProjectFinancingQuotaTerminationSubmission {
  if (!input.isCurrent(input.context)) {
    throw new Error("项目垫资额度终止上下文已失效，请重新读取当前项目");
  }
  const normalizedProjectId = requiredText(projectId, "当前项目");
  const normalizedQuotaId = requiredText(quotaId, "垫资额度");
  const actionId = requiredText(input.actionId, "终止操作键").toLowerCase();
  if (!isUuidV4(actionId)) {
    throw new Error("终止操作键格式异常，请重新打开确认窗口");
  }
  const lifecycleToken = requiredText(input.lifecycleToken, "终止生命周期标识");
  if (!isLifecycleToken(lifecycleToken)) {
    throw new Error("终止生命周期标识格式异常，请刷新台账后重试");
  }
  const reason = requiredText(input.reason, "终止原因");
  if (Array.from(reason).length > 500) {
    throw new Error("终止原因不能超过 500 个字符");
  }
  const confirmationPassword = input.confirmationPassword;
  if (!confirmationPassword.trim()) {
    throw new Error("请输入当前登录密码");
  }

  return {
    projectId: normalizedProjectId,
    quotaId: normalizedQuotaId,
    reason,
    confirmationPassword,
    actionId,
    lifecycleToken,
    isCurrent: () => input.isCurrent(input.context)
  };
}

async function executeProjectFinancingQuotaTermination(
  submission: ProjectFinancingQuotaTerminationSubmission,
  state: ProjectFinancingQuotaTerminationAttemptState
): Promise<ProjectFinancingQuotaTerminationResult> {
  if (state.businessReceipt) {
    return refreshTerminatedQuota(submission, state.businessReceipt);
  }

  if (!state.preflightVerified) {
    await verifyTerminationAction(submission);
    state.preflightVerified = true;
  }
  assertTerminationCurrent(submission);
  let receipt: ProjectFinancingQuotaTerminationReceipt;
  try {
    receipt = await postProjectFinancingQuotaTermination(submission);
  } catch (error) {
    if (error instanceof ProjectFinancingQuotaApiError && error.status < 500) {
      state.submission = null;
      state.preflightVerified = false;
      state.businessReceipt = null;
    }
    throw error;
  }
  state.businessReceipt = receipt;
  assertTerminationCurrent(submission);
  return refreshTerminatedQuota(submission, receipt);
}

async function verifyTerminationAction(
  submission: ProjectFinancingQuotaTerminationSubmission
) {
  assertTerminationCurrent(submission);
  const capability = await fetchProjectFinancingQuotaTerminationCapability(
    submission.projectId,
    submission.quotaId
  );
  assertTerminationCurrent(submission);
  if (
    capability.status !== "approved" ||
    capability.lifecycleToken !== submission.lifecycleToken ||
    !terminateActionEnabled(capability.terminateAction)
  ) {
    throw new Error("项目垫资额度终止资格已变化，请刷新台账后重试");
  }
}

async function postProjectFinancingQuotaTermination(
  submission: ProjectFinancingQuotaTerminationSubmission
): Promise<ProjectFinancingQuotaTerminationReceipt> {
  const response = await apiFetch(
    `/projects/${encodeURIComponent(submission.projectId)}/financing-quotas/${encodeURIComponent(submission.quotaId)}/termination`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        reason: submission.reason,
        confirmationPassword: submission.confirmationPassword,
        actionId: submission.actionId,
        expectedLifecycleToken: submission.lifecycleToken
      })
    }
  );
  if (!response.ok) {
    throw await responseError(response, "终止项目垫资额度失败");
  }
  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw invalidTerminationResponse();
  }
  if (!isTerminationReceipt(data, submission)) {
    throw invalidTerminationResponse();
  }
  return data;
}

async function refreshTerminatedQuota(
  submission: ProjectFinancingQuotaTerminationSubmission,
  receipt: ProjectFinancingQuotaTerminationReceipt
): Promise<ProjectFinancingQuotaTerminationResult> {
  assertTerminationCurrent(submission);
  const workbench = await fetchProjectFinancingQuotaWorkbench(
    submission.projectId
  );
  const row = projectFinancingQuotaTerminationRow(
    workbench,
    submission.quotaId
  );
  assertTerminationCurrent(submission);
  if (
    row.status !== "terminated" ||
    row.lifecycleToken === submission.lifecycleToken
  ) {
    throw new ProjectFinancingQuotaApiError(
      "项目垫资额度权威台账尚未显示本次终止，请手动刷新后核对",
      502,
      "PROJECT_FINANCING_QUOTA_TERMINATION_NOT_AUTHORITATIVE"
    );
  }
  return { receipt, workbench };
}

function isTerminationReceipt(
  value: unknown,
  submission: ProjectFinancingQuotaTerminationSubmission
): value is ProjectFinancingQuotaTerminationReceipt {
  if (!isRecord(value)) return false;
  const expectedKeys = ["actionId", "kind", "projectId", "quotaId"];
  return (
    Object.keys(value).sort().join("|") === expectedKeys.join("|") &&
    (value.kind === "applied" || value.kind === "replayed") &&
    value.actionId === submission.actionId &&
    value.projectId === submission.projectId &&
    value.quotaId === submission.quotaId
  );
}

export function terminateActionEnabled(
  action: ProjectFinancingQuotaActionReadModel
) {
  return (
    action.key === "terminate_financing_quota" &&
    action.enabled &&
    action.requiresPassword === true &&
    action.requiredAction === "project.financing_quota.terminate"
  );
}

function assertTerminationCurrent(
  submission: ProjectFinancingQuotaTerminationSubmission
) {
  if (!submission.isCurrent()) {
    throw new Error("项目垫资额度终止上下文已失效，请重新读取当前项目");
  }
}

function requiredText(value: string, label: string) {
  const normalized = value.trim();
  if (!normalized) throw new Error(`请填写${label}`);
  return normalized;
}

function isUuidV4(value: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(value);
}

function isLifecycleToken(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/u.test(value);
}

export async function withdrawProjectFinancingQuota(
  projectId: string,
  quotaId: string,
  body: { reason?: string } = {}
): Promise<{ id: string; projectId: string; status: string; approvalInstanceId: string }> {
  const response = await apiFetch(
    `/projects/${encodeURIComponent(projectId)}/financing-quotas/${encodeURIComponent(quotaId)}/withdrawal`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    }
  );
  if (!response.ok) {
    throw await responseError(response, "撤回项目垫资额度审批失败");
  }
  return response.json();
}

export async function updateProjectFinancingQuotaDraft(
  projectId: string,
  quotaId: string,
  body: { amountCents: string; reason: string; validUntil?: string | null; attachmentFileId?: string }
): Promise<{ id: string; projectId: string; status: string; amountCents: string; reason: string; validUntil: string | null }> {
  const response = await apiFetch(
    `/projects/${encodeURIComponent(projectId)}/financing-quotas/${encodeURIComponent(quotaId)}/draft`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    }
  );
  if (!response.ok) {
    throw await responseError(response, "保存项目垫资额度草稿失败");
  }
  return response.json();
}

export async function resubmitProjectFinancingQuota(
  projectId: string,
  quotaId: string,
  body: { amountCents?: string; reason?: string; validUntil?: string | null; attachmentFileId?: string } = {}
): Promise<{ id: string; projectId: string; status: string; approvalInstanceId: string }> {
  const response = await apiFetch(
    `/projects/${encodeURIComponent(projectId)}/financing-quotas/${encodeURIComponent(quotaId)}/resubmission`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    }
  );
  if (!response.ok) {
    throw await responseError(response, "重新提交项目垫资额度失败");
  }
  return response.json();
}

export async function abandonProjectFinancingQuota(
  projectId: string,
  quotaId: string,
  body: { reason?: string } = {}
): Promise<{ id: string; projectId: string; status: string }> {
  const response = await apiFetch(
    `/projects/${encodeURIComponent(projectId)}/financing-quotas/${encodeURIComponent(quotaId)}/abandonment`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    }
  );
  if (!response.ok) {
    throw await responseError(response, "放弃项目垫资额度草稿失败");
  }
  return response.json();
}
