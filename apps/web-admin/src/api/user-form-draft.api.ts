import { apiFetch } from "./api-fetch";
import { extractApiErrorMessage, extractResponseRequestId } from "./error-message";

export type UserFormDraftFormKey =
  | "fund_cash_return"
  | "fund_advance"
  | "non_operating_income"
  | "offline_paid_backfill"
  | "payment_request"
  | "temporary_contract_advance"
  | "project_fund_plan"
  | "company_pool_receipt"
  | "principal_repayment_backfill"
  | "bank_fee"
  | "contract_legacy_debt_offset"
  | "outbound_loan"
  | "outbound_loan_repayment"
  | "outbound_loan_backfill"
  | "loan_bilateral_offset";

export const USER_FORM_DRAFT_FORM_KEYS: readonly UserFormDraftFormKey[] = [
  "fund_cash_return",
  "fund_advance",
  "non_operating_income",
  "offline_paid_backfill",
  "payment_request",
  "temporary_contract_advance",
  "project_fund_plan",
  "company_pool_receipt",
  "principal_repayment_backfill",
  "bank_fee",
  "contract_legacy_debt_offset",
  "outbound_loan",
  "outbound_loan_repayment",
  "outbound_loan_backfill",
  "loan_bilateral_offset"
] as const;

export const USER_FORM_DRAFT_FORM_LABELS: Record<UserFormDraftFormKey, string> = {
  fund_cash_return: "项目现金回流草稿",
  fund_advance: "垫资与借款草稿",
  non_operating_income: "营业外收入草稿",
  offline_paid_backfill: "线下已付补录草稿",
  payment_request: "付款申请草稿",
  temporary_contract_advance: "待补合同暂付款草稿",
  project_fund_plan: "项目资金计划草稿",
  company_pool_receipt: "统筹资金入账草稿",
  principal_repayment_backfill: "已归还本金补录草稿",
  bank_fee: "银行扣费草稿",
  contract_legacy_debt_offset: "老项目旧欠抵扣草稿",
  outbound_loan: "对外出借草稿",
  outbound_loan_repayment: "收回本金草稿",
  outbound_loan_backfill: "补录已出借草稿",
  loan_bilateral_offset: "双向互抵草稿"
};

export const USER_FORM_DRAFT_TARGET_PATHS: Record<UserFormDraftFormKey, string> = {
  fund_cash_return: "/资金账户/项目现金回流/新建",
  fund_advance: "/资金账户/垫资借款/新建",
  non_operating_income: "/资金账户/营业外收入/新建",
  offline_paid_backfill: "/线下已付补录/新建",
  payment_request: "/付款工作台",
  temporary_contract_advance: "/待补合同暂付款",
  project_fund_plan: "/项目资金计划/新建",
  company_pool_receipt: "/资金账户/统筹资金入账/新建",
  principal_repayment_backfill: "/资金账户/已归还本金补录/新建",
  bank_fee: "/资金账户/银行扣费/新建",
  contract_legacy_debt_offset: "/合同管理/老项目旧欠抵扣/新建",
  outbound_loan: "/借款总台账/对外出借/新建",
  outbound_loan_repayment: "/借款总台账/收回本金/新建",
  outbound_loan_backfill: "/借款总台账/补录已出借/新建",
  loan_bilateral_offset: "/借款总台账/双向互抵/新建"
};

export interface UserFormDraftAttachmentInput {
  slotKey: string;
  fileId: string;
}

export interface UserFormDraftAttachmentItem {
  id: string;
  slotKey: string;
  fileId: string;
  originalName: string;
  sizeBytes: number;
  mimeType: string;
  createdAt: string;
}

export interface UserFormDraftSummary {
  id: string;
  formKey: UserFormDraftFormKey;
  schemaVersion: number;
  revision: number;
  title: string;
  amountText: string | null;
  projectId: string | null;
  scopeKey: string | null;
  attachmentCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface UserFormDraftDetail extends UserFormDraftSummary {
  payload: Record<string, unknown>;
  attachments: UserFormDraftAttachmentItem[];
}

export interface ListUserFormDraftsParams {
  formKey?: UserFormDraftFormKey;
  scopeKey?: string;
}

export type UserFormDraftAvailableAction = "create_draft" | "update_draft" | "delete_draft";

export interface ListUserFormDraftsResponse {
  items: UserFormDraftSummary[];
  availableActions: UserFormDraftAvailableAction[];
}

export interface CreateUserFormDraftInput {
  formKey: UserFormDraftFormKey;
  schemaVersion?: number;
  title: string;
  amountText?: string | null;
  projectId?: string | null;
  scopeKey?: string | null;
  payload: Record<string, unknown>;
  attachments?: UserFormDraftAttachmentInput[];
}

export interface UpdateUserFormDraftInput {
  expectedRevision: number;
  schemaVersion?: number;
  title?: string;
  amountText?: string | null;
  projectId?: string | null;
  scopeKey?: string | null;
  payload?: Record<string, unknown>;
  attachments?: UserFormDraftAttachmentInput[];
}

export interface DeleteUserFormDraftResponse {
  deleted: boolean;
  id: string;
}

export const USER_FORM_DRAFT_REVISION_CONFLICT_CODE = "USER_FORM_DRAFT_REVISION_CONFLICT" as const;

export const USER_FORM_DRAFT_SYNC_CHANNEL = "jg-user-form-draft-sync" as const;

export interface UserFormDraftSyncMessage {
  type: "updated" | "deleted";
  draftId: string;
  formKey?: UserFormDraftFormKey;
  revision: number;
  senderId: string;
}

export class UserFormDraftConflictError extends Error {
  readonly status = 409;
  readonly code = USER_FORM_DRAFT_REVISION_CONFLICT_CODE;
  readonly latestDraft: UserFormDraftDetail | null;
  readonly requestId: string | null;

  constructor(
    message: string,
    latestDraft: UserFormDraftDetail | null = null,
    requestId: string | null = null
  ) {
    super(message);
    this.name = "UserFormDraftConflictError";
    this.latestDraft = latestDraft;
    this.requestId = requestId;
  }
}

export function isUserFormDraftConflictError(error: unknown): error is UserFormDraftConflictError {
  return error instanceof UserFormDraftConflictError;
}

export function isUserFormDraftFormKey(value: unknown): value is UserFormDraftFormKey {
  return typeof value === "string" && (USER_FORM_DRAFT_FORM_KEYS as readonly string[]).includes(value);
}

const SENSITIVE_DRAFT_KEY_PATTERNS: readonly RegExp[] = [
  /pass(?:word|wd)/i,
  /(?:^|[_-])pwd(?:$|[_-])/i,
  /[a-z0-9]Pwd(?:$|[A-Z0-9_-])/
];

function isSensitiveDraftKey(key: string): boolean {
  return SENSITIVE_DRAFT_KEY_PATTERNS.some((pattern) => pattern.test(key));
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object") return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function stripSensitiveRecursive(value: unknown, seen: WeakSet<object>): unknown {
  if (Array.isArray(value)) {
    if (seen.has(value)) return [];
    seen.add(value);
    return value.map((item) => stripSensitiveRecursive(item, seen));
  }
  if (isPlainRecord(value)) {
    if (seen.has(value)) return {};
    seen.add(value);
    const cleaned: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (isSensitiveDraftKey(key)) {
        continue;
      }
      cleaned[key] = stripSensitiveRecursive(entry, seen);
    }
    return cleaned;
  }
  return value;
}

/**
 * 递归剥离草稿载荷中所有敏感密码键（大小写不敏感匹配 password / passwd），
 * 确保任何密码字段绝不离开浏览器或进入服务端草稿存储。
 */
export function stripSensitiveDraftFields<T>(payload: T): T {
  return stripSensitiveRecursive(payload, new WeakSet<object>()) as T;
}

/**
 * 通过同源 BroadcastChannel 向其他标签页广播草稿变更，缺失 BroadcastChannel 环境自动降级静默。
 */
export function broadcastUserFormDraftSync(
  message: UserFormDraftSyncMessage,
  channelName: string = USER_FORM_DRAFT_SYNC_CHANNEL
): boolean {
  if (typeof BroadcastChannel !== "function") {
    return false;
  }
  let channel: BroadcastChannel | null = null;
  try {
    channel = new BroadcastChannel(channelName);
    channel.postMessage(message);
    return true;
  } catch {
    return false;
  } finally {
    try {
      channel?.close();
    } catch {
      // Ignore channel close errors in restricted environments.
    }
  }
}

function isDraftDetailShape(value: unknown): value is UserFormDraftDetail {
  return (
    isPlainRecord(value) &&
    typeof value.id === "string" &&
    typeof value.revision === "number" &&
    typeof value.formKey === "string"
  );
}

async function ensureOk(response: Response, fallback: string): Promise<void> {
  if (response.ok) return;

  let data: Record<string, unknown> | null = null;
  try {
    const parsed = (await response.clone().json()) as unknown;
    if (isPlainRecord(parsed)) {
      data = parsed;
    }
  } catch {
    data = null;
  }

  const requestId = extractResponseRequestId(response.headers?.get("x-request-id"), data);

  if (
    response.status === 409 &&
    (data?.code === USER_FORM_DRAFT_REVISION_CONFLICT_CODE || isDraftDetailShape(data?.latestDraft))
  ) {
    const conflictFallback = "该草稿已在其他页面更新，请刷新加载最新草稿或确认覆盖。";
    const resolvedMessage = extractApiErrorMessage(data, 409, conflictFallback, requestId);
    const latestDraft = isDraftDetailShape(data?.latestDraft) ? data.latestDraft : null;
    throw new UserFormDraftConflictError(resolvedMessage, latestDraft, requestId);
  }

  const resolvedMessage = extractApiErrorMessage(data, response.status, fallback, requestId);
  const error = new Error(resolvedMessage) as Error & { status?: number; requestId?: string | null };
  error.status = response.status;
  if (requestId) {
    error.requestId = requestId;
  }
  throw error;
}

export async function listUserFormDrafts(
  params: ListUserFormDraftsParams = {}
): Promise<ListUserFormDraftsResponse> {
  const query = new URLSearchParams();
  if (params.formKey) query.set("formKey", params.formKey);
  if (params.scopeKey) query.set("scopeKey", params.scopeKey);
  const suffix = query.size ? `?${query.toString()}` : "";
  const response = await apiFetch(`/user-form-drafts${suffix}`);
  await ensureOk(response, "加载草稿列表失败");
  return response.json() as Promise<ListUserFormDraftsResponse>;
}

export async function fetchUserFormDraft(id: string): Promise<UserFormDraftDetail> {
  const response = await apiFetch(`/user-form-drafts/${encodeURIComponent(id)}`);
  await ensureOk(response, "加载草稿详情失败");
  return response.json() as Promise<UserFormDraftDetail>;
}

export async function createUserFormDraft(
  body: CreateUserFormDraftInput
): Promise<UserFormDraftDetail> {
  const sanitizedBody: CreateUserFormDraftInput = {
    ...body,
    payload: stripSensitiveDraftFields(body.payload)
  };
  const response = await apiFetch("/user-form-drafts", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(sanitizedBody)
  });
  await ensureOk(response, "保存草稿失败");
  return response.json() as Promise<UserFormDraftDetail>;
}

export async function updateUserFormDraft(
  id: string,
  body: UpdateUserFormDraftInput
): Promise<UserFormDraftDetail> {
  const sanitizedBody: UpdateUserFormDraftInput = {
    ...body,
    ...(body.payload !== undefined ? { payload: stripSensitiveDraftFields(body.payload) } : {})
  };
  const response = await apiFetch(`/user-form-drafts/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(sanitizedBody)
  });
  await ensureOk(response, "更新草稿失败");
  return response.json() as Promise<UserFormDraftDetail>;
}

export async function deleteUserFormDraft(id: string): Promise<DeleteUserFormDraftResponse> {
  const response = await apiFetch(`/user-form-drafts/${encodeURIComponent(id)}`, {
    method: "DELETE"
  });
  await ensureOk(response, "删除草稿失败");
  return response.json() as Promise<DeleteUserFormDraftResponse>;
}

export function buildUserFormDraftRoutePath(
  formKey: UserFormDraftFormKey,
  draftId: string
): string {
  const basePath = USER_FORM_DRAFT_TARGET_PATHS[formKey];
  const query = new URLSearchParams({ draftId });
  return `${basePath}?${query.toString()}`;
}
