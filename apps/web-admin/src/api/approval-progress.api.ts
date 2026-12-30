import { apiFetch } from "./api-fetch";
import { extractApiErrorMessage, extractResponseRequestId } from "./error-message";

export interface ApprovalPerson {
  id: string;
  name: string;
  isDelegated?: boolean;
  delegatedByUserId?: string;
  delegatedByName?: string;
  actedByUserId?: string;
  actedByName?: string;
  delegationNote?: string;
}
export interface ApprovalNodeRejection {
  id: string;
  actor: ApprovalPerson;
  role: string;
  action: "reject" | "return_to_applicant" | "return_to_previous";
  comment: string | null;
  actedAt: string;
}
export interface ApprovalRoundRejection {
  nodeName: string;
  actor: ApprovalPerson;
  action: "reject" | "return_to_applicant" | "return_to_previous";
  comment: string | null;
  actedAt: string;
  canResubmit: boolean;
}
export type ApprovalProgressQueueStage =
  | "pending_me"
  | "upcoming_me"
  | "approved_by_me"
  | "initiated_by_me"
  | "viewer";

export type ApprovalProgressListView =
  | "participant"
  | "viewable"
  | "all_active"
  | "ended";

export type ApprovalProgressEndedOutcome =
  | "approved"
  | "rejected_or_withdrawn"
  | "all";

export type ApprovalProgressStageFilter =
  | ApprovalProgressQueueStage
  | "viewer_only";

export interface ApprovalProgress {
  id: string;
  businessType: string;
  businessId: string;
  title: string;
  businessCode: string;
  projectId?: string | null;
  projectName: string;
  applicant: ApprovalPerson;
  status: string;
  createdAt: string;
  updatedAt?: string;
  currentNodeIndex: number;
  currentNodeName: string;
  myQueueStage?: ApprovalProgressQueueStage;
  myUpcomingNodeIndex?: number | null;
  myUpcomingNodeName?: string | null;
  nodesAheadCount?: number | null;
  totalNodeCount?: number;
  currentHandlerNames?: string[];
  currentHandlerMode?: "single" | "any" | "all";
  currentHandlerSubtitle?: string | null;
  targetPath?: string | null;
  businessTypeLabel?: string | null;
  summary?: string | null;
  summaryTags?: string[];
  amountCents?: number | string | null;
  amountText?: string | null;
  payerName?: string | null;
  payeeName?: string | null;
  handlerName?: string | null;
  applicantName?: string | null;
  purchaserName?: string | null;
  submittedAt?: string | null;
  resultLabel?: string | null;
  rejection?: ApprovalRoundRejection | null;
  nodes: Array<{ name: string; mode: string; status: string; participants: ApprovalPerson[]; pending: ApprovalPerson[]; legacyRoster: boolean;
    signatures?: Array<{ id: string; name: string; role: string; signedAt: string; isDelegated?: boolean; delegatedByUserId?: string; delegatedByName?: string; delegationNote?: string }>;
    rejection?: ApprovalNodeRejection | null }>;
  pendingRecipients: ApprovalPerson[]; remindableRecipients?: ApprovalPerson[]; reminderToken: string; canRemind: boolean; canInAppRemind?: boolean; remindChannel?: "sms" | "in_app" | null; reminderUnavailableReason: string | null; smsReminderUnavailableReason?: string | null; inAppReminderUnavailableReason?: string | null; nextRemindAt: string | null;
  channel?: "sms" | "in_app";
  remindedCount?: number;
  message?: string;
  parallelCompletion?: { completed: number; total: number };
  executionMode?: "serial" | "parallel";
  canReturnToPrevious?: boolean;
  viewerOnly: boolean;
  canHandle: boolean;
  canWithdraw?: boolean;
  withdrawHint?: string | null;
  history: Array<{ id: string; actor: ApprovalPerson; action: string; comment: string | null; createdAt: string; isDelegated?: boolean; delegatedByUserId?: string; delegatedByName?: string; delegatedToUserId?: string; delegatedToName?: string; delegationNote?: string }>;
  reminders: Array<{ id: string; actor: ApprovalPerson; createdAt: string; channel?: "sms" | "in_app"; note?: string; recipients: ApprovalPerson[]; results: Array<{ userId: string; status: string; message: string }>; pending: boolean }>;
}

export type ApprovalProgressItem = ApprovalProgress;

export class ApprovalProgressApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

async function read<T>(response: Response): Promise<T> {
  if (!response.ok) {
    const payload: unknown = await response.json().catch(() => null);
    const requestId = extractResponseRequestId(response.headers, payload);
    throw new ApprovalProgressApiError(
      extractApiErrorMessage(payload, response.status, "审批进度读取或催办失败", requestId),
      response.status
    );
  }
  return response.json() as Promise<T>;
}

export async function fetchRelatedApprovals(
  input: {
    cursor?: string;
    businessType?: string;
    businessId?: string;
    view?: ApprovalProgressListView;
    stage?: ApprovalProgressStageFilter;
    outcome?: ApprovalProgressEndedOutcome;
    keyword?: string;
    docType?: string;
    projectId?: string;
    applicant?: string;
    dateFrom?: string;
    dateTo?: string;
  } = {},
  signal?: AbortSignal
) {
  // 默认参与范围不携带 view，保持既有链接与审计语义；viewable / all_active / ended 显式携带。
  const entries = Object.entries(input).filter((entry): entry is [string, string] =>
    Boolean(entry[1]) && !(entry[0] === "view" && entry[1] === "participant"));
  return read<{ items: ApprovalProgress[]; nextCursor: string | null }>(await apiFetch(`/approval-progress?${new URLSearchParams(entries)}`, { signal }));
}

export async function fetchApprovalProgress(
  instanceId: string,
  view: ApprovalProgressListView = "participant"
) {
  const query = view !== "participant" ? `?view=${encodeURIComponent(view)}` : "";
  return read<ApprovalProgress>(await apiFetch(`/approval-progress/${encodeURIComponent(instanceId)}${query}`));
}

export async function remindApprovalBySms(instanceId: string, requestId: string, reminderToken: string, recipientIds?: string[], note?: string) {
  return read<ApprovalProgress>(await apiFetch(`/approval-progress/${encodeURIComponent(instanceId)}/remind`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ requestId, reminderToken, recipientIds, ...(note !== undefined ? { note } : {}) })
  }));
}

export interface ApprovalWithdrawResponse {
  instanceId: string;
  businessType: string;
  businessId: string;
  status: "withdrawn";
  result?: unknown;
}

export async function withdrawApprovalInstance(instanceId: string, reason?: string) {
  const trimmedReason = typeof reason === "string" && reason.trim() ? reason.trim() : undefined;
  return read<ApprovalWithdrawResponse>(await apiFetch(`/approval-progress/${encodeURIComponent(instanceId)}/withdraw`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(trimmedReason ? { reason: trimmedReason } : {})
  }));
}

export interface ApprovalDelegationReadModel {
  reviewPath?: string;
  actionKey?: string | null;
  resourceType?: string | null;
  resourceId?: string | null;
  scopeLabel?: string;
  id: string;
  fromUserId: string;
  fromUserName?: string;
  toUserId: string;
  toUserName?: string;
  startsAt: string;
  endsAt: string;
  enabled: boolean;
  createdAt: string;
}

export interface UserOptionReadModel {
  id: string;
  name: string;
}

export type ApprovalDelegationDutyScope =
  | { actionKey: "spot_procurement.approve"; resourceType: "spot_procurement_approval_duty" }
  | { actionKey: "general_procurement.approve"; resourceType: "general_procurement_approval_duty" }
  | { actionKey: "fund_account.balance.review"; resourceType: "fund_account_balance_review_duty" }
  | { actionKey: "fund_account.principal_return.review"; resourceType: "registered_principal_return" };
export type CreateApprovalDelegationPayload = {
  resourceId?: string; toUserId: string; startsAt: string; endsAt: string;
} & (ApprovalDelegationDutyScope | { actionKey?: never; resourceType?: never });

export interface ApprovalRuleAssignmentsReadModel {
  projects: Array<{id: string; name: string}>;
  projectId: string | null;
  roles: Array<{roleKey: string; people: Array<{id: string; name: string}>; missing: boolean}>;
}
