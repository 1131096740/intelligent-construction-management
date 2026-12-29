import { apiFetch } from "./api-fetch";
import { extractApiErrorMessage, extractResponseRequestId } from "./error-message";

export interface TransferEvent {
  id: string;
  kind: string;
  amountCents: string;
  occurredAt: string;
  outgoingEventId: string | null;
  canReconcile: boolean;
  canRefund?: boolean;
  remainingCents: string;
}

export type TransferApprovalFlow = "proxy_repayment_parallel" | "v2_parallel" | "standard";

export interface TransferApprovalDuty {
  nodeIndex: number;
  roleKeys: string[];
  requiresSelfPassword: boolean;
}

export interface RegisteredCompanyTransferExecutionAllocation {
  id?: string;
  sourceBatchId: string;
  receivedSourceBatchId?: string | null;
  amountCents: string;
  sourceName?: string | null;
  projectName?: string | null;
}

export interface RegisteredCompanyTransferExecution {
  id: string;
  transferId?: string;
  amountCents: string;
  paidOn: string;
  voucherFileId: string;
  executedByUserId?: string;
  executedByName?: string | null;
  executedAsDirectorProxy?: boolean;
  directorProxyReason?: string | null;
  status: "confirmed" | "reversed";
  reversedAt?: string | null;
  reversedByUserId?: string | null;
  reversedByName?: string | null;
  reversalReason?: string | null;
  createdAt?: string;
  allocations?: RegisteredCompanyTransferExecutionAllocation[];
}

export interface CompanyTransferAvailableSourceBatch {
  id: string;
  sourceStatus: "pending" | "known";
  sourceName: string | null;
  projectStatus: "pending" | "project" | "company_daily";
  projectId: string | null;
  projectName?: string | null;
  amountYuan: string | null;
  amountCents?: string | null;
  pendingAllocation?: boolean;
}

export interface CompanyTransferAvailableSourceGroup {
  groupKey: string;
  projectStatus: "pending" | "project" | "company_daily";
  projectId: string | null;
  projectName?: string | null;
  label: string;
  availableYuan: string;
  availableCents: string;
  batchCount: number;
  batches: CompanyTransferAvailableSourceBatch[];
}

export interface CompanyTransferFundAccountContext {
  accountId: string;
  scopeKey: string;
  companyName: string;
  currentRegistrationId: string | null;
  asOfDate: string | null;
  balanceYuan: string | null;
  hasPendingReview: boolean;
  availableSources: CompanyTransferAvailableSourceBatch[];
  availableSourceGroups?: CompanyTransferAvailableSourceGroup[];
}

export interface CompanyTransferRegisteredExecutionContext {
  transferId?: string;
  remainingCents?: string;
  source: CompanyTransferFundAccountContext;
  destination: CompanyTransferFundAccountContext;
  executeMode?: "cashier" | "director_proxy";
}

export interface ExecuteCompanyTransferRegisteredPayload {
  paidOn: string;
  amountCents: string;
  expectedSourceRegistrationId: string;
  expectedDestinationRegistrationId: string;
  sourceAllocations?: Array<{ sourceBatchId: string; amountCents: string }>;
  projectAllocations?: Array<{
    projectStatus: "project" | "pending" | "company_daily";
    projectId?: string | null;
    amountCents: string;
  }>;
  voucherFileId: string;
  bankFeeCents?: string;
  directorProxyReason?: string;
  voidRemainingAfterPayment?: boolean;
  voidRemainingReason?: string;
  confirmationPassword: string;
  idempotencyKey: string;
}

export interface VoidCompanyTransferRemainingPayload {
  reason: string;
  confirmationPassword: string;
}

export interface ReverseCompanyTransferRegisteredExecutionPayload {
  reason: string;
  confirmationPassword: string;
  idempotencyKey: string;
}

export interface TransferRow {
  protocolVersion?: 1 | 2;
  accountRemark?: string | null;
  registeredExecutions?: RegisteredCompanyTransferExecution[];
  canExecuteRegistered?: boolean;
  executeRegisteredMode?: "cashier" | "director_proxy" | null;
  canReverseRegistered?: boolean;
  repaymentDebtorCompanyId?: string;
  repaymentDebtorCompany?: string;
  onBehalfRepayment?: boolean;
  canReadOriginalDebtCorrections?: boolean;
  originalSource?: string | null;
  originalTransferId?: string | null;
  originalProxyId?: string | null;
  originalFundMovementRelationshipId?: string | null;
  originalInterEntityRelationshipId?: string | null;
  originalOperationalPaymentId?: string | null;
  approvalFlow?: TransferApprovalFlow;
  approvalDuties?: TransferApprovalDuty[];
  approvalActions: Array<{
    action: string;
    actorName: string;
    roleKey: string | null;
    at: string;
    comment: string | null;
    signed: boolean;
  }>;
  originalReference: string | null;
  approvedAt: string | null;
  approvedByUserId: string | null;
  id: string;
  code: string;
  kind: string;
  kindLabel: string;
  sourceCompanyId: string;
  destinationCompanyId: string;
  sourceCompany: string;
  destinationCompany: string;
  sourceProjectId: string | null;
  destinationProjectId: string | null;
  sourceScope: string;
  destinationScope: string;
  sourceAccountLast4: string | null;
  destinationAccountLast4: string | null;
  amountCents: string;
  voidedRemainingAmountCents?: string;
  closedShortAt?: string | null;
  closedShortReason?: string | null;
  canVoidRemaining?: boolean;
  sentCents: string;
  receivedCents: string;
  returnedCents: string;
  inTransitCents: string;
  status: string;
  statusLabel: string;
  reason: string;
  evidenceFileId: string | null;
  currentHandlerNames?: string[];
  currentHandlerMode?: "single" | "any" | "all";
  currentHandlerSubtitle?: string | null;
  myApprovalTurnState?: "current" | "upcoming" | "none" | null;
  nodesAheadCount?: number | null;
  myUpcomingNodeName?: string | null;
  canApprove: boolean;
  canWithdraw: boolean;
  canEditDraft?: boolean;
  canResubmit?: boolean;
  canAbandon?: boolean;
  canExecute: boolean;
  events: TransferEvent[];
}

export interface TransferData {
  originalSourceFound?: boolean;
  canDecide: boolean;
  canExecute: boolean;
  canReverseRegistered?: boolean;
  canReadEvidence: boolean;
  legacyOptions: Array<{
    approvalFlow?: TransferApprovalFlow;
    id: string;
    reference: string;
    legacyType: string;
    sourceCompanyId: string;
    destinationCompanyId: string;
    sourceProjectId: string;
    destinationProjectId: string;
    remainingCents: string;
    availableCents: string;
  }>;
  asOf: string;
  page: number;
  pageSize: number;
  total: number;
  rows: TransferRow[];
  projects: Array<{ id: string; name: string }>;
  companies: Array<{ id: string; name: string }>;
  payerCompanies?: Array<{ id: string; name: string }>;
  canCreate: boolean;
  canUseOwnFunds: boolean;
  originalLoans: Array<TransferRow & { remainingCents: string; availableCents: string }>;
  originalProxies: Array<{
    approvalFlow?: TransferApprovalFlow;
    id: string;
    projectId: string;
    amountCents: string;
    source: { debtor: { id: string; name: string }; actualPayer: { id: string; name: string }; reference: string };
  }>;
  balances: Array<{
    companyId: string;
    companyName: string;
    projectId: string | null;
    cashChangeCents: string;
    inTransitCents: string;
    receivableCents: string;
    payableCents: string;
    legacyReceivableCents?: string;
    legacyPayableCents?: string;
    onBehalfReceivableCents?: string;
    onBehalfPayableCents?: string;
  }>;
  notice: string;
}

async function read<T>(path: string): Promise<T> {
  const response = await apiFetch(path);
  if (response.ok) return response.json() as Promise<T>;
  const value = await response.json().catch(() => null);
  throw new Error(
    extractApiErrorMessage(value, response.status, "台账读取失败，请刷新后重试", extractResponseRequestId(response.headers, value))
  );
}

async function request<T>(path: string, body?: unknown, method: "POST" | "PATCH" = "POST"): Promise<T> {
  const response = await apiFetch(
    path,
    body !== undefined ? { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}
  );
  const value = await response.json().catch(() => null);
  if (!response.ok) {
    throw Object.assign(
      new Error(extractApiErrorMessage(value, response.status, "公司互转办理失败", extractResponseRequestId(response.headers, value))),
      { status: response.status, code: value?.code }
    );
  }
  return value as T;
}

export function fetchCompanyTransfers(query: Record<string, string>) {
  return read<TransferData>(`/company-transfers?${new URLSearchParams(query)}`);
}

export function fetchCompanyTransfer(id: string) {
  return read<TransferRow>(`/company-transfers/${encodeURIComponent(id)}`);
}

export function createCompanyTransfer(body: unknown) {
  return request<{ id: string }>("/company-transfers", body);
}

export function saveCompanyTransferDraft(id: string, body: unknown) {
  return request<{ id: string; code: string; status: string }>(
    `/company-transfers/${encodeURIComponent(id)}/draft`,
    body,
    "PATCH"
  );
}

export function resubmitCompanyTransfer(id: string, body: unknown = {}) {
  return request<{ id: string; code: string; status: string }>(
    `/company-transfers/${encodeURIComponent(id)}/resubmit`,
    body
  );
}

export function abandonCompanyTransfer(id: string, body: { reason?: string } = {}) {
  return request<{ id: string; code: string; status: string }>(
    `/company-transfers/${encodeURIComponent(id)}/abandon`,
    body
  );
}

export function decideCompanyTransfer(id: string, body: unknown) {
  return request(`/company-transfers/${encodeURIComponent(id)}/decision`, body);
}

export function voidCompanyTransferRemaining(
  id: string,
  body: { reason: string; confirmationPassword: string }
) {
  return request<{
    transferId: string;
    code: string;
    status: string;
    amountCents: string;
    executedCents: string;
    voidedRemainingAmountCents: string;
    closedShortAt: string;
    closedShortReason: string;
  }>(`/company-transfers/${encodeURIComponent(id)}/void-remaining`, body);
}

export function executeCompanyTransfer(id: string, body: unknown) {
  return request(`/company-transfers/${encodeURIComponent(id)}/events`, body);
}

export function fetchCompanyTransferBanks(id: string, kind: string) {
  return read<Array<{ value: string; label: string }>>(
    `/company-transfers/${encodeURIComponent(id)}/banks?${new URLSearchParams({ kind })}`
  );
}

export function fetchCompanyTransferRegisteredExecutionContext(id: string) {
  return read<CompanyTransferRegisteredExecutionContext>(
    `/company-transfers/${encodeURIComponent(id)}/registered-execution-context`
  );
}

export async function uploadCompanyTransferEvidenceFile(
  file: Blob,
  fileName: string,
  idempotencyKey?: string
) {
  const form = new FormData();
  form.append("file", file, fileName);
  if (idempotencyKey) form.append("idempotencyKey", idempotencyKey);
  const response = await apiFetch("/company-transfers/evidence-file-uploads", {
    method: "POST",
    body: form
  });
  const value = await response.json().catch(() => null);
  if (!response.ok) {
    throw Object.assign(
      new Error(
        extractApiErrorMessage(
          value,
          response.status,
          "上传互转申请依据附件失败",
          extractResponseRequestId(response.headers, value)
        )
      ),
      { status: response.status, code: value?.code }
    );
  }
  return value as { id: string; originalName?: string; mimeType?: string; sizeBytes?: number };
}

export async function uploadCompanyTransferRegisteredVoucher(
  id: string,
  file: Blob,
  fileName: string,
  idempotencyKey?: string
) {
  const form = new FormData();
  form.append("file", file, fileName);
  if (idempotencyKey) form.append("idempotencyKey", idempotencyKey);
  const response = await apiFetch(
    `/company-transfers/${encodeURIComponent(id)}/registered-executions/voucher-uploads`,
    { method: "POST", body: form }
  );
  const value = await response.json().catch(() => null);
  if (!response.ok) {
    throw Object.assign(
      new Error(extractApiErrorMessage(value, response.status, "上传互转银行回单失败", extractResponseRequestId(response.headers, value))),
      { status: response.status, code: value?.code }
    );
  }
  return value as { id: string; originalName?: string };
}

export function executeCompanyTransferRegistered(
  id: string,
  body: ExecuteCompanyTransferRegisteredPayload
) {
  return request<{ id: string; status?: string }>(
    `/company-transfers/${encodeURIComponent(id)}/registered-executions`,
    body
  );
}

export function reverseCompanyTransferRegisteredExecution(
  id: string,
  executionId: string,
  body: ReverseCompanyTransferRegisteredExecutionPayload
) {
  return request<{ id: string; status?: string }>(
    `/company-transfers/${encodeURIComponent(id)}/registered-executions/${encodeURIComponent(executionId)}/reversal`,
    body
  );
}

export async function exportCompanyTransfers(query: Record<string, string>) {
  const response = await apiFetch(`/company-transfers/export?${new URLSearchParams(query)}`);
  if (!response.ok) {
    const value = await response.json().catch(() => null);
    throw new Error(extractApiErrorMessage(value, response.status, "互转台账导出失败", extractResponseRequestId(response.headers, value)));
  }
  const url = URL.createObjectURL(await response.blob());
  const a = document.createElement("a");
  a.href = url;
  a.download = "公司互转台账.xlsx";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function fetchCompanyTransferCapabilities(
  projectId: string,
  page: number,
  companyId: string,
  asOf: string,
  originalSource = ""
) {
  return read<TransferData>(
    `/company-transfers?${new URLSearchParams({
      page: String(page),
      ...(projectId ? { projectId } : {}),
      ...(companyId ? { companyId } : {}),
      ...(asOf ? { asOf } : {}),
      ...(originalSource ? { originalSource } : {})
    })}`
  );
}

export interface TransferOriginalDebtCorrection {
  id: string;
  targetOriginalSource: string;
  targetReference?: string;
  reason: string;
  status: "pending" | "confirmed" | "superseded";
  requiresSelfReview: boolean;
  requestedAt: string;
  confirmedAt: string | null;
}

export interface TransferOriginalDebtCorrections {
  canRequest: boolean;
  canConfirm: boolean;
  originalSource: string;
  originalReference?: string;
  result?: { id: string; status: string };
  corrections: TransferOriginalDebtCorrection[];
  candidates: Array<{ originalSource: string; reference: string; availableCents: string }>;
}

export function fetchCompanyTransferOriginalDebtCorrections(id: string, eventId: string, idempotencyKey?: string) {
  const suffix = idempotencyKey ? `?${new URLSearchParams({ idempotencyKey })}` : "";
  return read<TransferOriginalDebtCorrections>(
    `/company-transfers/${encodeURIComponent(id)}/events/${encodeURIComponent(eventId)}/original-debt-corrections${suffix}`
  );
}

export function requestCompanyTransferOriginalDebtCorrection(
  id: string,
  eventId: string,
  body: { targetOriginalSource: string; reason: string; idempotencyKey: string }
) {
  return request<{ id: string; status: string }>(
    `/company-transfers/${encodeURIComponent(id)}/events/${encodeURIComponent(eventId)}/original-debt-corrections`,
    body
  );
}

export function confirmCompanyTransferOriginalDebtCorrection(
  id: string,
  eventId: string,
  correctionId: string,
  body: { idempotencyKey: string; confirmationPassword: string; selfReviewReason?: string }
) {
  return request<{ id: string; status: string }>(
    `/company-transfers/${encodeURIComponent(id)}/events/${encodeURIComponent(eventId)}/original-debt-corrections/${encodeURIComponent(correctionId)}/confirm`,
    body
  );
}
