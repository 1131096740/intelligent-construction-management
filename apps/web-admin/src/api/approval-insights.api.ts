import { apiFetch } from "./api-fetch";
import { formatApiErrorMessage } from "./error-message";

export type RiskLevel = "clear" | "warning" | "danger";
export type MetricTone = "default" | "success" | "warning" | "danger";

export interface RiskSummaryMetric {
  key: string;
  label: string;
  valueCents?: string | null;
  valueText?: string | null;
  tone?: MetricTone;
}

export interface RiskSummaryProgress {
  label: string;
  currentCents: string;
  totalCents: string;
  percent: number;
  tone: MetricTone;
}

export interface RiskSummaryCompleteness {
  archiveStatus: "complete" | "pending" | "not_required";
  archiveLabel: string;
  invoiceStatus: "complete" | "partial" | "missing" | "not_required";
  invoiceLabel: string;
}

export interface RiskSummaryCounterparty {
  name: string | null;
  accountName: string | null;
  bankName: string | null;
  bankAccount: string | null;
  bankNameMismatch: boolean;
}

export interface RiskSummaryFlag {
  code: string;
  level: "danger" | "warning" | "info";
  title: string;
  detail: string;
}

export interface DuplicateFileHashMatch {
  matchKind: "duplicate_file_sha256";
  fileId: string;
  fileName: string;
  matchedFileName: string;
  sha256Prefix: string;
  businessType: string;
  businessId: string;
  businessCode: string;
  statusLabel: string;
  occurredAt: string;
  reason: string;
}

export interface NearDuplicateRecordMatch {
  matchKind: "near_duplicate_30d";
  businessType: string;
  businessId: string;
  businessCode: string;
  counterpartyName: string;
  amountCents: string;
  statusLabel: string;
  occurredAt: string;
  daysApart: number;
  reason: string;
}

export interface DuplicateRadarResult {
  hasDuplicates: boolean;
  fileHashMatches: DuplicateFileHashMatch[];
  nearDuplicateMatches: NearDuplicateRecordMatch[];
}

export interface ApprovalRiskSummary {
  businessType: string;
  businessId: string;
  businessCode: string;
  title: string;
  projectName: string | null;
  amountCents: string | null;
  amountLabel: string;
  metrics: RiskSummaryMetric[];
  progress: RiskSummaryProgress | null;
  completeness: RiskSummaryCompleteness;
  counterparty: RiskSummaryCounterparty | null;
  riskFlags: RiskSummaryFlag[];
  overallRiskLevel: RiskLevel;
  duplicateRadar: DuplicateRadarResult;
}

export interface ContractDiffField {
  key: string;
  label: string;
  kind: "money" | "text" | "multiline";
  before: string;
  after: string;
  changed: boolean;
  deltaText?: string | null;
}

export interface ContractDiffMilestone {
  status: "added" | "removed" | "changed" | "unchanged";
  stageName: string;
  beforeText: string | null;
  afterText: string | null;
}

export interface ContractSignedChangeDiffItem {
  id: string;
  sequenceNo: number;
  status: string;
  statusLabel: string;
  summary: string;
  beforeAmountYuan: string | null;
  afterAmountYuan: string | null;
  deltaAmountYuan: string;
  deltaPercent: number | null;
  beforePaymentAgreement: string | null;
  afterPaymentAgreement: string | null;
  createdAt: string;
}

export interface ContractDiffReadModel {
  contractId: string;
  hasDiff: boolean;
  sourceKind: "version" | "signed_change" | "none";
  baseLabel: string;
  targetLabel: string;
  changeReason: string | null;
  amountDeltaCents: string | null;
  amountDeltaPercent: number | null;
  fieldDiffs: ContractDiffField[];
  milestoneDiffs: ContractDiffMilestone[];
  signedChangeDiffs: ContractSignedChangeDiffItem[];
}

export interface DuplicateRadarQuery {
  businessType?: string;
  businessId?: string;
  projectId?: string;
  counterpartyName?: string;
  amountCents?: string;
  fileIds?: readonly string[];
}

async function readInsightJson<T>(response: Response, fallback: string): Promise<T> {
  if (!response.ok) {
    const payload: unknown = await response.json().catch(() => null);
    const message = payload && typeof payload === "object" && "message" in payload ? payload.message : null;
    const text =
      typeof message === "string"
        ? message
        : Array.isArray(message)
          ? message.filter((item): item is string => typeof item === "string").join("；")
          : "";
    throw new Error(formatApiErrorMessage(text, response.status, fallback));
  }
  return response.json() as Promise<T>;
}

export async function fetchApprovalRiskSummary(
  businessType: string,
  businessId: string,
  signal?: AbortSignal
): Promise<ApprovalRiskSummary> {
  const params = new URLSearchParams({
    businessType,
    businessId
  });
  return readInsightJson<ApprovalRiskSummary>(
    await apiFetch(`/approval-insights/risk-summary?${params.toString()}`, { signal }),
    "审批风控摘要读取失败"
  );
}

export async function fetchContractDiff(
  contractId: string,
  options: { targetVersionId?: string; baseVersionId?: string } = {},
  signal?: AbortSignal
): Promise<ContractDiffReadModel> {
  const params = new URLSearchParams();
  if (options.targetVersionId) params.set("targetVersionId", options.targetVersionId);
  if (options.baseVersionId) params.set("baseVersionId", options.baseVersionId);
  const query = params.toString() ? `?${params.toString()}` : "";
  return readInsightJson<ContractDiffReadModel>(
    await apiFetch(`/approval-insights/contract-diff/${encodeURIComponent(contractId)}${query}`, { signal }),
    "合同版本差异读取失败"
  );
}

export async function fetchDuplicateRadar(
  query: DuplicateRadarQuery,
  signal?: AbortSignal
): Promise<DuplicateRadarResult> {
  const params = new URLSearchParams();
  if (query.businessType) params.set("businessType", query.businessType);
  if (query.businessId) params.set("businessId", query.businessId);
  if (query.projectId) params.set("projectId", query.projectId);
  if (query.counterpartyName) params.set("counterpartyName", query.counterpartyName);
  if (query.amountCents) params.set("amountCents", query.amountCents);
  if (query.fileIds?.length) params.set("fileIds", query.fileIds.join(","));
  const qs = params.toString() ? `?${params.toString()}` : "";
  return readInsightJson<DuplicateRadarResult>(
    await apiFetch(`/approval-insights/duplicate-radar${qs}`, { signal }),
    "重复付款与发票核查读取失败"
  );
}
