import { apiFetch } from "./api-fetch";
import { formatApiErrorMessage } from "./error-message";

export interface CreateContractBusinessScenarioPayload {
  code: string;
  name: string;
  description?: string;
}

export interface UpdateContractBusinessScenarioPayload {
  expectedRevision: number;
  name?: string;
  description?: string;
  active?: boolean;
}

export interface CreateContractScenarioMappingPayload {
  expectedScenarioRevision: number;
  businessTemplateVersionId: string;
  reason: string;
  priority?: number;
}

export interface UpdateContractScenarioMappingPayload {
  expectedRevision: number;
  reason?: string;
  priority?: number;
  active?: boolean;
}

export function listAvailableContractBusinessScenarios(projectId: string) {
  return readJson<unknown>(
    `/contract-business-scenarios/available?projectId=${encodeURIComponent(projectId)}`
  );
}

export function recommendContractScenarioTemplates(
  projectId: string,
  scenarioId: string,
  contractTypeKey: string
) {
  const query = new URLSearchParams({ projectId, scenarioId, contractTypeKey });
  return readJson<unknown>(`/contract-business-scenarios/recommendations?${query.toString()}`);
}

export function listContractScenarioGovernance() {
  return readJson<unknown>("/contract-business-scenarios");
}

async function readJson<T>(path: string): Promise<T> {
  const response = await apiFetch(path);
  await ensureOk(response, "读取合同业务场景失败");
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
    // 非 JSON 错误响应保留中文状态码兜底。
  }
  throw new Error(message);
}
