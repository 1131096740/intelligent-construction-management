import { apiFetch } from "./api-fetch";
import { extractResponseRequestId, formatApiErrorMessage } from "./error-message";

async function readError(response: Response, fallback: string): Promise<string> {
  const raw = await response.text();
  let message = raw;
  let requestId = extractResponseRequestId(response);
  try {
    const parsed = JSON.parse(raw) as { message?: unknown; requestId?: unknown };
    if (typeof parsed.message === "string") message = parsed.message;
    else if (Array.isArray(parsed.message)) {
      message = parsed.message.filter((item): item is string => typeof item === "string").join("；");
    }
    if (typeof parsed.requestId === "string") requestId = parsed.requestId;
  } catch {
    // Keep raw text fallback
  }
  return formatApiErrorMessage(message, response.status, fallback, requestId);
}

export type SystemHealthIndicatorStatus = "ok" | "warning" | "error" | "neutral";

export interface SystemHealthIndicator {
  key: string;
  label: string;
  status: SystemHealthIndicatorStatus;
  statusLabel: string;
  value: string;
  detail: string;
}

export interface SystemHealthOverviewReadModel {
  checkedAt: string;
  overallStatus: "healthy" | "warning" | "critical";
  api: {
    status: "ok";
    uptimeSeconds: number;
    startedAt: string;
    nodeVersion: string;
    memory: {
      rssMb: number;
      heapUsedMb: number;
      heapTotalMb: number;
    };
    backgroundWorkersEnabled: boolean;
  };
  database: {
    status: "ok" | "degraded" | "error";
    latencyMs: number | null;
    appliedMigrationCount: number | null;
    latestMigrationName: string | null;
  };
  outbox: {
    status: "ok" | "warning";
    pendingCount: number;
    failedCount: number;
  };
  backupAndDrill: {
    status: "ok" | "warning" | "error" | "unconfigured";
    lastBackupAt: string | null;
    lastBackupStatus: string | null;
    lastBackupSizeBytes: number | null;
    lastRestoreDrillAt: string | null;
    lastRestoreDrillStatus: string | null;
    lastRestoreDrillSummary: string | null;
    certDaysRemaining: number | null;
    diskUsedPercent: number | null;
    summary: string;
  };
  security: {
    status: "ok" | "warning";
    windowDays: number;
    massDownloadAlertCount: number;
    failedLoginCount: number;
  };
  writeFreeze: {
    active: boolean;
    modules: string[];
  };
  indicators: SystemHealthIndicator[];
}

export async function fetchSystemHealthOverview(): Promise<SystemHealthOverviewReadModel> {
  const response = await apiFetch("/system-health/overview", { method: "GET" });
  if (!response.ok) {
    throw new Error(await readError(response, "读取系统健康概览失败"));
  }
  return response.json() as Promise<SystemHealthOverviewReadModel>;
}
