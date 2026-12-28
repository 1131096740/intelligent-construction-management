import {
  type ApprovePaymentPlanInput,
  type CreatePaymentPlanInput,
  type DeletePaymentPlanInput,
  type PaymentPlanBalancePreview,
  type PaymentPlanCreateCapabilityResponse,
  type PaymentPlanDetailResponse,
  type PaymentPlanListQuery,
  type PaymentPlanListResponse,
  type PaymentPlanProjectCandidatesResponse,
  type PaymentPlanSummary,
  type RejectPaymentPlanInput,
  type SubmitPaymentPlanInput,
  type UpdatePaymentPlanInput,
  type WithdrawPaymentPlanInput
} from "@jiangkong/shared-domain";
import { apiFetch } from "./api-fetch";
import { extractApiErrorMessage, extractResponseRequestId } from "./error-message";

export interface DeletePaymentPlanResponse {
  id: string;
  deleted?: boolean;
  voided?: boolean;
  status?: string;
}

export interface PaymentPlanListItemWithHandlers extends PaymentPlanSummary {
  currentHandlerNames?: string[];
  currentHandlerMode?: "single" | "any" | "all";
  currentHandlerSubtitle?: string;
  myApprovalTurnState?: "current" | "upcoming" | "none";
  nodesAheadCount?: number | null;
  myUpcomingNodeName?: string | null;
}

export interface PaymentPlanListResponseWithHandlers
  extends Omit<PaymentPlanListResponse, "items"> {
  items: PaymentPlanListItemWithHandlers[];
}

async function ensureOk(response: Response, fallback: string): Promise<void> {
  if (response.ok) return;
  let data: Record<string, unknown> | null = null;
  try {
    const parsed = (await response.clone().json()) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      data = parsed as Record<string, unknown>;
    }
  } catch {
    data = null;
  }

  const requestId = extractResponseRequestId(response.headers?.get("x-request-id"), data);
  const message = extractApiErrorMessage(data, response.status, fallback, requestId);
  const error = new Error(message) as Error & { status?: number; requestId?: string | null };
  error.status = response.status;
  if (requestId) {
    error.requestId = requestId;
  }
  throw error;
}

export async function fetchPaymentPlanCreateCapability(
  projectId?: string
): Promise<PaymentPlanCreateCapabilityResponse> {
  const query = new URLSearchParams();
  if (projectId?.trim()) {
    query.set("projectId", projectId.trim());
  }
  const suffix = query.size ? `?${query.toString()}` : "";
  const response = await apiFetch(`/project-fund-plans/create-capability${suffix}`);
  await ensureOk(response, "读取项目资金计划编制权限失败");
  return response.json() as Promise<PaymentPlanCreateCapabilityResponse>;
}

export async function fetchPaymentPlanProjectCandidates(
  projectId: string,
  excludePlanId?: string
): Promise<PaymentPlanProjectCandidatesResponse> {
  const query = new URLSearchParams({ projectId: projectId.trim() });
  if (excludePlanId?.trim()) {
    query.set("excludePlanId", excludePlanId.trim());
  }
  const response = await apiFetch(`/project-fund-plans/project-candidates?${query.toString()}`);
  await ensureOk(response, "读取项目可付款合同候选失败");
  return response.json() as Promise<PaymentPlanProjectCandidatesResponse>;
}

export async function fetchPaymentPlanBalancePreview(
  projectId: string,
  excludePlanId?: string
): Promise<PaymentPlanBalancePreview> {
  const query = new URLSearchParams({ projectId: projectId.trim() });
  if (excludePlanId?.trim()) {
    query.set("excludePlanId", excludePlanId.trim());
  }
  const response = await apiFetch(`/project-fund-plans/balance-preview?${query.toString()}`);
  await ensureOk(response, "读取资金账户余额测算失败");
  return response.json() as Promise<PaymentPlanBalancePreview>;
}

export async function fetchPaymentPlans(
  query: PaymentPlanListQuery = {}
): Promise<PaymentPlanListResponseWithHandlers> {
  const params = new URLSearchParams();
  if (query.projectId?.trim()) params.set("projectId", query.projectId.trim());
  if (query.status) params.set("status", query.status);
  if (query.periodType) params.set("periodType", query.periodType);
  if (query.keyword?.trim()) params.set("keyword", query.keyword.trim());
  if (query.mineOnly) params.set("mineOnly", "true");
  if (query.cursor?.trim()) params.set("cursor", query.cursor.trim());
  if (typeof query.limit === "number" && Number.isFinite(query.limit)) {
    params.set("limit", String(query.limit));
  }
  const suffix = params.size ? `?${params.toString()}` : "";
  const response = await apiFetch(`/project-fund-plans${suffix}`);
  await ensureOk(response, "加载项目资金计划台账失败");
  return response.json() as Promise<PaymentPlanListResponseWithHandlers>;
}

export async function fetchPaymentPlanDetail(
  planId: string
): Promise<PaymentPlanDetailResponse> {
  const response = await apiFetch(`/project-fund-plans/${encodeURIComponent(planId)}`);
  await ensureOk(response, "加载项目资金计划详情失败");
  return response.json() as Promise<PaymentPlanDetailResponse>;
}

export async function createPaymentPlan(
  input: CreatePaymentPlanInput
): Promise<PaymentPlanDetailResponse> {
  const response = await apiFetch("/project-fund-plans", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input)
  });
  await ensureOk(response, "创建项目资金计划失败");
  return response.json() as Promise<PaymentPlanDetailResponse>;
}

export async function updatePaymentPlan(
  planId: string,
  input: UpdatePaymentPlanInput & { projectId?: string }
): Promise<PaymentPlanDetailResponse> {
  const response = await apiFetch(`/project-fund-plans/${encodeURIComponent(planId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input)
  });
  await ensureOk(response, "保存项目资金计划失败");
  return response.json() as Promise<PaymentPlanDetailResponse>;
}

export async function deletePaymentPlan(
  planId: string,
  input: DeletePaymentPlanInput = {}
): Promise<DeletePaymentPlanResponse> {
  const response = await apiFetch(`/project-fund-plans/${encodeURIComponent(planId)}`, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input)
  });
  await ensureOk(response, "删除或作废项目资金计划失败");
  return response.json() as Promise<DeletePaymentPlanResponse>;
}

export async function submitPaymentPlan(
  planId: string,
  input: SubmitPaymentPlanInput
): Promise<PaymentPlanDetailResponse> {
  const response = await apiFetch(`/project-fund-plans/${encodeURIComponent(planId)}/submit`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input)
  });
  await ensureOk(response, "提交项目资金计划审批失败");
  return response.json() as Promise<PaymentPlanDetailResponse>;
}

export async function withdrawPaymentPlan(
  planId: string,
  input: WithdrawPaymentPlanInput = {}
): Promise<PaymentPlanDetailResponse> {
  const response = await apiFetch(`/project-fund-plans/${encodeURIComponent(planId)}/withdraw`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input)
  });
  await ensureOk(response, "撤回项目资金计划失败");
  return response.json() as Promise<PaymentPlanDetailResponse>;
}

export async function approvePaymentPlan(
  planId: string,
  input: ApprovePaymentPlanInput = {}
): Promise<PaymentPlanDetailResponse> {
  const response = await apiFetch(`/project-fund-plans/${encodeURIComponent(planId)}/approve`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input)
  });
  await ensureOk(response, "审批通过项目资金计划失败");
  return response.json() as Promise<PaymentPlanDetailResponse>;
}

export async function rejectPaymentPlan(
  planId: string,
  input: RejectPaymentPlanInput & { decision?: "reject" | "return_to_previous" }
): Promise<PaymentPlanDetailResponse> {
  const response = await apiFetch(`/project-fund-plans/${encodeURIComponent(planId)}/reject`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input)
  });
  await ensureOk(response, "驳回项目资金计划失败");
  return response.json() as Promise<PaymentPlanDetailResponse>;
}
