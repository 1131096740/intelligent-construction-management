import { apiFetch } from "./api-fetch";
import {
  extractApiErrorMessage,
  extractResponseRequestId,
  formatApiErrorMessage
} from "./error-message";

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
  let message = "";
  const headerRequestId = extractResponseRequestId(response.headers);
  try {
    const data = await response.clone().json();
    const requestId = extractResponseRequestId(response.headers, data);
    message = extractApiErrorMessage(data, response.status, fallback, requestId);
  } catch {
    message = formatApiErrorMessage("", response.status, fallback, headerRequestId);
  }
  throw new Error(message);
}
