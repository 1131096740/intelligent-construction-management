export type RiskLevel = "clear" | "warning" | "danger";
export type MetricTone = "default" | "success" | "warning" | "danger";

export interface RiskSummaryMetric {
  key: string;
  label: string;
  valueCents?: string | null;
  valueText?: string | null;
  sublabel?: string | null;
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

export interface ApprovalRiskSummaryResult {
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

export interface ContractDiffResult {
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
