import {
  isUpwardContractTypeKey,
  normalizeContractTypeKey,
  type BusinessEntryValidationResult,
  type DraftLedgerView,
  type OperatingProjectionExportFilters,
  type OperatingProjectionExportKind,
  type UpwardContractTypeKey
} from "@jiangkong/shared-domain";
import { apiFetch } from "./api-fetch";
import type { ApiFetchInit } from "./http";
import {
  extractApiErrorMessage,
  extractResponseRequestId,
  formatApiErrorMessage
} from "./error-message";
import { CoreFlowApiError } from "./core-flow-http.helpers";
import type {
  AssignProjectAffiliatePayload,
  ConfirmProjectAffiliateBusinessFactPayload,
  ConfirmProjectUpstreamFundFactPayload,
  ConfirmProjectUpstreamSettlementPayload,
  CreateProjectPayload,
  OperatingProjectionAggregateReadModel,
  PrivateFileReadModel,
  ProjectActionCapabilityReadModel,
  ProjectAffiliateBusinessEvidenceReadModel,
  ProjectAffiliateBusinessFactType,
  ProjectAffiliateBusinessFactsReadModel,
  ProjectAffiliateCompanyContractReadModel,
  ProjectAffiliateCompanyContractRecordAttemptState,
  ProjectAffiliateCompanyContractRecordSubmission,
  ProjectAffiliateCompanyContractsReadModel,
  ProjectAffiliateContractFactReadModel,
  ProjectAffiliateEntryKind,
  ProjectAffiliateMappingReportReadModel,
  ProjectAffiliatePaymentFactReadModel,
  ProjectAffiliateSettlementFactReadModel,
  ProjectConstructionEnterprisePaidEntryReadModel,
  ProjectConstructionEnterprisePaidSummaryReadModel,
  ProjectExpenseRequestListReadModel,
  ProjectOperatingOverviewReadModel,
  ProjectOptionReadModel,
  ProjectRosterRowReadModel,
  ProjectUpstreamFundFactPageReadModel,
  ProjectUpstreamFundFactReadModel,
  ProjectUpstreamFundReferenceOptionsReadModel,
  RecordProjectAffiliateCompanyContractPayload,
  RecordProjectAffiliateCompanyContractWithUploadInput,
  RecordProjectAffiliateContractFactPayload,
  RecordProjectAffiliatePaymentFactPayload,
  RecordProjectAffiliateSettlementFactPayload,
  RecordProjectUpstreamFundFactPayload,
  RecordProjectUpstreamSettlementPayload,
  SupplementProjectAffiliateBusinessEvidencePayload,
  UpdateProjectPayload,
  VoidProjectAffiliateContractFactPayload
} from "./core-flow-read.types";

async function ensureOk(response: Response, fallback: string): Promise<void> {
  if (response.ok) {
    return;
  }

  let message = "";
  let code: string | null = null;
  let requestId = extractResponseRequestId(response.headers?.get("x-request-id"));
  try {
    const data = (await response.clone().json()) as {
      code?: unknown;
      message?: unknown;
      errors?: unknown;
      requestId?: unknown;
    };
    requestId = extractResponseRequestId(response.headers?.get("x-request-id"), data);
    if (typeof data.code === "string") {
      code = data.code;
    }
    message = extractApiErrorMessage(data, response.status, fallback, requestId);
  } catch {
    // 响应体非 JSON，沿用兜底文案。
    message = formatApiErrorMessage("", response.status, fallback, requestId);
  }

  throw new CoreFlowApiError(
    message,
    response.status,
    code
  );
}

async function readJson<T>(path: string, headers?: Record<string, string>, options?: Pick<ApiFetchInit, "retryUnauthorized" | "responseIsCurrent">): Promise<T> {
  const response = await apiFetch(path, headers || options ? { headers, ...options } : undefined);
  await ensureOk(response, "读取失败");
  return response.json() as Promise<T>;
}

async function postJson<TResponse>(path: string, body?: unknown, options?: Pick<ApiFetchInit, "retryUnauthorized" | "responseIsCurrent">): Promise<TResponse> {
  const response = await apiFetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {}),
    ...options
  });
  await ensureOk(response, "提交失败");
  return response.json() as Promise<TResponse>;
}

async function patchJson<TResponse>(path: string, body?: unknown): Promise<TResponse> {
  const response = await apiFetch(path, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {})
  });
  await ensureOk(response, "提交失败");
  return response.json() as Promise<TResponse>;
}

async function postForm<TResponse>(path: string, body: FormData, options?: Pick<ApiFetchInit, "retryUnauthorized" | "responseIsCurrent">): Promise<TResponse> {
  const response = await apiFetch(path, { method: "POST", body, ...options });
  await ensureOk(response, "上传失败");
  return response.json() as Promise<TResponse>;
}

function saveBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function projectDomainPrivateFileForm(
  file: Blob,
  fileName: string,
  fields?: Record<string, string>,
  idempotencyKey?: string
) {
  const form = new FormData();
  form.append("file", file, fileName);
  for (const [key, value] of Object.entries(fields ?? {})) {
    form.append(key, value);
  }
  if (idempotencyKey !== undefined) {
    form.append("idempotencyKey", idempotencyKey);
  }
  return form;
}

export function fetchProjects() {
  return readJson<ProjectOptionReadModel[]>("/projects");
}

export function fetchContractCreateProjects() {
  return readJson<ProjectOptionReadModel[]>("/projects/contract-create-options");
}

export function fetchProjectAffiliateMappingReport() {
  return readJson<ProjectAffiliateMappingReportReadModel>(
    "/projects/affiliate-mapping-report"
  );
}

export function assignProjectAffiliate(
  projectId: string,
  body: AssignProjectAffiliatePayload
) {
  return postJson<Record<string, unknown>>(
    `/projects/${encodeURIComponent(projectId)}/affiliate-assignment`,
    body
  );
}

export function fetchProjectRoster() {
  return readJson<ProjectRosterRowReadModel[]>("/projects/roster");
}

export function createProject(body: CreateProjectPayload) {
  return postJson<ProjectOptionReadModel>("/projects", body);
}

export function validateProjectCreation(body: CreateProjectPayload) {
  return postJson<BusinessEntryValidationResult & { warnings: string[] }>("/projects/create-validation", body);
}

export function fetchProjectCreateCapability() {
  return readJson<ProjectActionCapabilityReadModel>("/projects/create-capability");
}

export function updateProject(projectId: string, body: UpdateProjectPayload) {
  return patchJson<ProjectOptionReadModel>(`/projects/${projectId}`, body);
}

export function fetchProjectUpdateCapability(projectId: string) {
  return readJson<ProjectActionCapabilityReadModel>(
    `/projects/${encodeURIComponent(projectId)}/update-capability`
  );
}

export function fetchProjectOperatingOverview(projectId: string) {
  return readJson<ProjectOperatingOverviewReadModel>(`/projects/${projectId}/operating-funds-overview`);
}

export type ProjectSetOperatingProjectionV2 = Pick<OperatingProjectionAggregateReadModel,
  "scope" | "actualFunds" | "distribution" | "evidence" | "integrity"> & {
  commitments: { contractCommitmentCents: string | null; contractCommitmentYuan: string | null };
};

export function fetchProjectSetOperatingProjection(projectIds?: string[]): Promise<OperatingProjectionAggregateReadModel>;
export function fetchProjectSetOperatingProjection(projectIds: string[] | undefined, numericProtocolVersion: 2): Promise<ProjectSetOperatingProjectionV2>;
export function fetchProjectSetOperatingProjection(projectIds?: string[], numericProtocolVersion?: 2) {
  const query = new URLSearchParams({ scopeKind: "projects" });
  if (projectIds) query.set("projectIds", projectIds.join(","));
  if (numericProtocolVersion === 2) query.set("numericProtocolVersion", "2");
  return readJson<OperatingProjectionAggregateReadModel | ProjectSetOperatingProjectionV2>(
    `/operating-projections/as-of?${query.toString()}`
  );
}

export { OPERATING_PROJECTION_EXPORT_KINDS, type OperatingProjectionExportKind } from "@jiangkong/shared-domain";

export async function downloadOperatingProjectionExport(body: {
  scopeKind: "project" | "company" | "projects";
  projectId?: string;
  projectIds?: string;
  companyEntityId?: string;
  asOf?: string;
  constructionEnterpriseId?: string;
  counterpartyId?: string;
  costCategoryCode?: string;
  sourceType?: string;
  exportKind: OperatingProjectionExportKind;
  confirmationPassword: string;
} & OperatingProjectionExportFilters): Promise<void> {
  const response = await apiFetch("/operating-projections/export", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...body, numericProtocolVersion: "2" })
  });
  await ensureOk(response, "导出经营投影失败");
  const blob = await response.blob();
  const disposition = response.headers.get("Content-Disposition") ?? "";
  const match = /filename\*=UTF-8''([^;]+)/.exec(disposition);
  const fileName = match
    ? decodeURIComponent(match[1])
    : `经营投影-${body.exportKind}.csv`;
  saveBlob(blob, fileName);
}

export function fetchProjectUpstreamFundFacts(
  projectId: string,
  query?: { cursor?: string; pageSize?: number }
) {
  const search = new URLSearchParams();
  if (query?.cursor) search.set("cursor", query.cursor);
  if (query?.pageSize !== undefined) search.set("pageSize", String(query.pageSize));
  const suffix = search.size ? `?${search.toString()}` : "";
  return readJson<ProjectUpstreamFundFactPageReadModel>(
    `/projects/${encodeURIComponent(projectId)}/upstream-fund-facts${suffix}`
  );
}

export function fetchProjectExpenseRequests(
  projectId: string,
  query?: { view: DraftLedgerView; page: number; pageSize: number }
) {
  const encodedProjectId = encodeURIComponent(projectId);
  const suffix = query
    ? `?${new URLSearchParams({
        view: query.view,
        page: String(query.page),
        pageSize: String(query.pageSize)
      }).toString()}`
    : "";
  return readJson<ProjectExpenseRequestListReadModel>(
    `/projects/${encodedProjectId}/expense-requests${suffix}`
  );
}

export function fetchProjectUpstreamFundRecordCapability(projectId: string) {
  return readJson<ProjectActionCapabilityReadModel>(
    `/projects/${encodeURIComponent(projectId)}/upstream-fund-facts/record-capability`
  );
}

export function fetchProjectUpstreamFundReferenceOptions(projectId: string) {
  return readJson<ProjectUpstreamFundReferenceOptionsReadModel>(
    `/projects/${encodeURIComponent(projectId)}/upstream-fund-facts/reference-options`
  );
}

export interface ProjectUpstreamFundConfirmationCapabilityReadModel
  extends ProjectActionCapabilityReadModel {
  projectId: string;
  fundFactId: string;
}

export function fetchProjectUpstreamFundConfirmationCapability(
  projectId: string,
  fundFactId: string
) {
  return readJson<ProjectUpstreamFundConfirmationCapabilityReadModel>(
    `/projects/${encodeURIComponent(projectId)}/upstream-fund-facts/${encodeURIComponent(fundFactId)}/confirmation-capability`
  );
}

export interface RecordProjectOwnerSettlementPayload {
  ownerName: string;
  settledAt: string;
  amountYuan: string;
  periodLabel?: string;
  remark?: string;
  voucherFileId: string;
  confirmationPassword?: string;
  idempotencyKey: string;
}

export interface RecordProjectOwnerSettlementResult {
  id: string;
  amountYuan: string;
  periodLabel?: string | null;
  remark?: string | null;
  settledAt?: string;
  ownerName?: string;
  isHistorical?: boolean;
}

export function fetchProjectOwnerSettlementCapability(projectId: string) {
  return readJson<{ projectId: string; availableActions: string[] }>(
    `/projects/${encodeURIComponent(projectId)}/owner-settlements/record-capability`
  );
}

export function uploadProjectOwnerSettlementFile(projectId: string, file: File, idempotencyKey?: string) {
  return postForm<PrivateFileReadModel>(
    `/projects/${encodeURIComponent(projectId)}/owner-settlements/file-uploads`,
    projectDomainPrivateFileForm(file, file.name, undefined, idempotencyKey)
  );
}

export function recordProjectOwnerSettlement(projectId: string, body: RecordProjectOwnerSettlementPayload) {
  return postJson<RecordProjectOwnerSettlementResult>(
    `/projects/${encodeURIComponent(projectId)}/owner-settlements`, body
  );
}

export function recordProjectUpstreamFundFact(
  projectId: string,
  body: RecordProjectUpstreamFundFactPayload
) {
  return postJson<ProjectUpstreamFundFactReadModel>(
    `/projects/${encodeURIComponent(projectId)}/upstream-fund-facts`,
    body
  );
}

export function confirmProjectUpstreamFundFact(
  projectId: string,
  fundFactId: string,
  body: ConfirmProjectUpstreamFundFactPayload
) {
  return postJson<ProjectUpstreamFundFactReadModel>(
    `/projects/${encodeURIComponent(projectId)}/upstream-fund-facts/${encodeURIComponent(fundFactId)}/confirmation`,
    body
  );
}

export function fetchProjectAffiliateBusinessFacts(projectId: string) {
  return readJson<ProjectAffiliateBusinessFactsReadModel>(
    `/projects/${encodeURIComponent(projectId)}/affiliate-business-facts`
  );
}

export interface ProjectAffiliateRecordCapabilityReadModel {
  projectId: string;
  businessType: ProjectAffiliateBusinessFactType;
  entryKind: ProjectAffiliateEntryKind;
  adjustsFactId: string | null;
  availableActions: string[];
}

export function fetchProjectAffiliateRecordCapability(
  projectId: string,
  businessType: ProjectAffiliateBusinessFactType,
  entryKind: ProjectAffiliateEntryKind,
  adjustsFactId?: string
) {
  const query = new URLSearchParams({ businessType, entryKind });
  if (adjustsFactId) query.set("adjustsFactId", adjustsFactId);
  return readJson<ProjectAffiliateRecordCapabilityReadModel>(
    `/projects/${encodeURIComponent(projectId)}/affiliate-business-facts/record-capability?${query.toString()}`
  );
}

export interface ProjectAffiliateFactCapabilityReadModel {
  projectId: string;
  factId: string;
  businessType: ProjectAffiliateBusinessFactType;
  availableActions: string[];
}

export function fetchProjectAffiliateFactCapability(
  projectId: string,
  businessType: ProjectAffiliateBusinessFactType,
  factId: string
) {
  return readJson<ProjectAffiliateFactCapabilityReadModel>(
    `/projects/${encodeURIComponent(projectId)}/affiliate-business-facts/${encodeURIComponent(factId)}/capability?businessType=${encodeURIComponent(businessType)}`
  );
}

export function fetchProjectAffiliateCompanyContracts(projectId: string) {
  return readJson<ProjectAffiliateCompanyContractsReadModel>(
    `/projects/${encodeURIComponent(projectId)}/affiliate-company-contracts`
  );
}

export function recordProjectAffiliateCompanyContract(
  projectId: string,
  body: RecordProjectAffiliateCompanyContractPayload
) {
  return postJson<ProjectAffiliateCompanyContractReadModel>(
    `/projects/${encodeURIComponent(projectId)}/affiliate-company-contracts`,
    body
  );
}

export function confirmProjectAffiliateCompanyContract(
  projectId: string,
  contractId: string,
  body: ConfirmProjectAffiliateBusinessFactPayload
) {
  return postJson<ProjectAffiliateCompanyContractReadModel>(
    `/projects/${encodeURIComponent(projectId)}/affiliate-company-contracts/${encodeURIComponent(contractId)}/confirmation`,
    body
  );
}

export function recordProjectAffiliateContractFact(
  projectId: string,
  body: RecordProjectAffiliateContractFactPayload
) {
  return postJson<ProjectAffiliateContractFactReadModel>(
    `/projects/${encodeURIComponent(projectId)}/affiliate-contract-facts`,
    body
  );
}

export function confirmProjectAffiliateContractFact(
  projectId: string,
  factId: string,
  body: ConfirmProjectAffiliateBusinessFactPayload
) {
  return postJson<ProjectAffiliateContractFactReadModel>(
    `/projects/${encodeURIComponent(projectId)}/affiliate-contract-facts/${encodeURIComponent(factId)}/confirmation`,
    body
  );
}

export function voidProjectAffiliateContractFact(
  projectId: string,
  factId: string,
  body: VoidProjectAffiliateContractFactPayload
) {
  return postJson<ProjectAffiliateContractFactReadModel>(
    `/projects/${encodeURIComponent(projectId)}/affiliate-contract-facts/${encodeURIComponent(factId)}/void`,
    body
  );
}

export function recordProjectAffiliateSettlementFact(
  projectId: string,
  body: RecordProjectAffiliateSettlementFactPayload
) {
  return postJson<ProjectAffiliateSettlementFactReadModel>(
    `/projects/${encodeURIComponent(projectId)}/affiliate-settlement-facts`,
    body
  );
}

export function confirmProjectAffiliateSettlementFact(
  projectId: string,
  factId: string,
  body: ConfirmProjectAffiliateBusinessFactPayload
) {
  return postJson<ProjectAffiliateSettlementFactReadModel>(
    `/projects/${encodeURIComponent(projectId)}/affiliate-settlement-facts/${encodeURIComponent(factId)}/confirmation`,
    body
  );
}

export function recordProjectAffiliatePaymentFact(
  projectId: string,
  body: RecordProjectAffiliatePaymentFactPayload
) {
  return postJson<ProjectAffiliatePaymentFactReadModel>(
    `/projects/${encodeURIComponent(projectId)}/affiliate-payment-facts`,
    body
  );
}

export function confirmProjectAffiliatePaymentFact(
  projectId: string,
  factId: string,
  body: ConfirmProjectAffiliateBusinessFactPayload
) {
  return postJson<ProjectAffiliatePaymentFactReadModel>(
    `/projects/${encodeURIComponent(projectId)}/affiliate-payment-facts/${encodeURIComponent(factId)}/confirmation`,
    body
  );
}

export interface RequestConstructionPaymentCorrectionPayload {
  sourceType:
    | "downstream_payment"
    | "affiliate_remittance_to_company"
    | "owner_payment_to_company"
    | "affiliate_deduction";
  originalFactId: string;
  correctionReason: string;
  idempotencyKey: string;
  amountCents?: string;
  occurredAt?: string;
  counterpartyName?: string;
  feeName?: string;
  contractLedgerId?: string;
  settlementLedgerId?: string;
  paymentRequestId?: string;
  companyEntityId?: string;
  affiliateCompanyContractId?: string;
  affiliateSettlementFactId?: string | null;
  invoiceRecordId?: string | null;
  evidenceFileId?: string;
  evidenceReference?: string;
  fundOpeningTreatment?: "post_opening_add" | "included_in_opening";
  description?: string;
}

export interface ConstructionPaymentCorrectionReadModel {
  sourceType:
    | "downstream_payment"
    | "affiliate_remittance_to_company"
    | "owner_payment_to_company"
    | "affiliate_deduction";
  originalFactId: string;
  reversalFactId: string;
  replacementFactId: string;
  correctionMode: "reversal_and_re_register";
  status: "pending_confirm";
  availableAction: "confirm_construction_payment_correction";
  crossedCorrection?: boolean;
  crossCorrectionWarning?: string | null;
  targetOpeningTreatment?: "post_opening_add" | "included_in_opening";
}

export interface ConfirmConstructionPaymentCorrectionPayload {
  confirmationPassword: string;
  confirmationActionId: string;
  selfReviewReason?: string;
  skipFundBalanceOnCrossCorrection?: boolean;
  fundBalanceSkippedReason?: string;
}

export interface ProjectConstructionEnterpriseDeductionReadModel {
  id: string;
  projectId: string;
  feeName: string;
  occurredAt: string;
  amountCents: string;
  direction: "increase" | "decrease";
  entryKind: "original" | "correction" | "reversal";
  adjustsFactId: string | null;
  status: "pending_confirm" | "confirmed";
  basisType: "written" | "oral";
  evidenceFileId: string | null;
  deductionCategory: "management_fee" | "tax" | "deposit" | "insurance" | "other" | null;
  counterpartyName: string;
  confirmedAt: string | null;
  createdAt: string;
}

export interface ProjectConstructionEnterpriseDeductionPendingCorrectionReadModel {
  originalFactId: string;
  reversalFactId: string;
  replacementFactId: string;
  feeName: string;
  amountCents: string;
  occurredAt: string;
  recordedByUserId: string;
}

export interface ProjectConstructionEnterpriseDeductionListItemReadModel
  extends ProjectConstructionEnterpriseDeductionReadModel {
  signedAmountCents: string;
  hasReversal: boolean;
  correctable: boolean;
  pendingCorrection?: ProjectConstructionEnterpriseDeductionPendingCorrectionReadModel | null;
}

export interface ProjectConstructionEnterpriseDeductionPageReadModel {
  projectId: string;
  items: ProjectConstructionEnterpriseDeductionListItemReadModel[];
  summary: {
    deductedCents: string;
    pendingCents: string;
  };
  nextCursor: string | null;
}

export interface RecordProjectConstructionEnterpriseDeductionPayload {
  feeName: string;
  amountCents: string;
  occurredAt: string;
  evidenceFileId?: string;
  idempotencyKey: string;
}

export function recordProjectConstructionEnterpriseDeduction(
  projectId: string,
  body: RecordProjectConstructionEnterpriseDeductionPayload
) {
  return postJson<ProjectConstructionEnterpriseDeductionReadModel>(
    `/projects/${encodeURIComponent(projectId)}/construction-enterprise-deductions`,
    body
  );
}

export function fetchProjectConstructionEnterpriseDeductions(
  projectId: string,
  input: { cursor?: string; pageSize?: number } = {}
) {
  const query = new URLSearchParams();
  if (input.cursor) query.set("cursor", input.cursor);
  if (input.pageSize !== undefined) query.set("pageSize", String(input.pageSize));
  const suffix = query.toString() ? `?${query.toString()}` : "";
  return readJson<ProjectConstructionEnterpriseDeductionPageReadModel>(
    `/projects/${encodeURIComponent(projectId)}/construction-enterprise-deductions${suffix}`
  );
}

export function fetchProjectConstructionEnterpriseDeductionCapability(projectId: string) {
  return readJson<{ projectId: string; availableActions: string[] }>(
    `/projects/${encodeURIComponent(projectId)}/construction-enterprise-deductions/capability`
  );
}

export function fetchConstructionEnterprisePaid(
  projectId: string,
  input: { cursor?: string; pageSize?: number } = {}
) {
  const query = new URLSearchParams();
  if (input.cursor) query.set("cursor", input.cursor);
  if (input.pageSize !== undefined) query.set("pageSize", String(input.pageSize));
  const suffix = query.toString() ? `?${query.toString()}` : "";
  return readJson<{
    projectId: string;
    items: ProjectConstructionEnterprisePaidEntryReadModel[];
    summary: ProjectConstructionEnterprisePaidSummaryReadModel;
    nextCursor: string | null;
  }>(`/projects/${encodeURIComponent(projectId)}/construction-enterprise-paid${suffix}`);
}

export function requestConstructionPaymentCorrection(
  projectId: string,
  body: RequestConstructionPaymentCorrectionPayload
) {
  return postJson<ConstructionPaymentCorrectionReadModel>(
    `/projects/${encodeURIComponent(projectId)}/construction-payment-corrections`,
    body
  );
}

export function fetchConstructionPaymentCorrectionCapability(projectId: string) {
  return readJson<{ projectId: string; availableActions: string[] }>(
    `/projects/${encodeURIComponent(projectId)}/construction-payment-corrections/capability`
  );
}

export function confirmConstructionPaymentCorrection(
  projectId: string,
  sourceType: string,
  originalFactId: string,
  body: ConfirmConstructionPaymentCorrectionPayload
) {
  return postJson<ConstructionPaymentCorrectionReadModel>(
    `/projects/${encodeURIComponent(projectId)}/construction-payment-corrections/${encodeURIComponent(sourceType)}/${encodeURIComponent(originalFactId)}/confirmation`,
    body
  );
}

export function supplementProjectAffiliateBusinessEvidence(
  projectId: string,
  factId: string,
  body: SupplementProjectAffiliateBusinessEvidencePayload
) {
  return postJson<ProjectAffiliateBusinessEvidenceReadModel>(
    `/projects/${encodeURIComponent(projectId)}/affiliate-business-facts/${encodeURIComponent(factId)}/evidence`,
    body
  );
}

export function recordProjectUpstreamSettlement(
  projectId: string,
  body: RecordProjectUpstreamSettlementPayload
) {
  return postJson<unknown>(
    `/projects/${encodeURIComponent(projectId)}/upstream-settlements`,
    body
  );
}

export function confirmProjectUpstreamSettlement(
  projectId: string,
  upstreamSettlementId: string,
  body: ConfirmProjectUpstreamSettlementPayload
) {
  return postJson<unknown>(
    `/projects/${encodeURIComponent(projectId)}/upstream-settlements/${encodeURIComponent(upstreamSettlementId)}/confirmation`,
    body
  );
}

export function uploadProjectUpstreamFundPrivateFile(
  projectId: string,
  file: Blob,
  fileName: string,
  idempotencyKey?: string
) {
  return postForm<PrivateFileReadModel>(
    `/projects/${encodeURIComponent(projectId)}/upstream-fund-facts/file-uploads`,
    projectDomainPrivateFileForm(file, fileName, undefined, idempotencyKey)
  );
}

export function uploadProjectAffiliateBusinessPrivateFile(
  projectId: string,
  businessType: ProjectAffiliateBusinessFactType,
  factId: string,
  file: Blob,
  fileName: string,
  idempotencyKey?: string
) {
  return postForm<PrivateFileReadModel>(
    `/projects/${encodeURIComponent(projectId)}/affiliate-business-facts/${encodeURIComponent(factId)}/evidence-file-uploads`,
    projectDomainPrivateFileForm(file, fileName, { businessType }, idempotencyKey)
  );
}

export function uploadProjectAffiliateContractPrivateFile(
  projectId: string,
  file: Blob,
  fileName: string,
  idempotencyKey?: string
) {
  return postForm<PrivateFileReadModel>(
    `/projects/${encodeURIComponent(projectId)}/affiliate-contract-facts/file-uploads`,
    projectDomainPrivateFileForm(file, fileName, undefined, idempotencyKey)
  );
}

export function uploadProjectAffiliateCompanyContractPrivateFile(
  projectId: string,
  file: Blob,
  fileName: string,
  idempotencyKey?: string
) {
  return postForm<PrivateFileReadModel>(
    `/projects/${encodeURIComponent(projectId)}/affiliate-company-contracts/file-uploads`,
    projectDomainPrivateFileForm(file, fileName, undefined, idempotencyKey)
  );
}

export function uploadProjectAffiliateSettlementPrivateFile(
  projectId: string,
  file: Blob,
  fileName: string,
  idempotencyKey?: string
) {
  return postForm<PrivateFileReadModel>(
    `/projects/${encodeURIComponent(projectId)}/affiliate-settlement-facts/file-uploads`,
    projectDomainPrivateFileForm(file, fileName, undefined, idempotencyKey)
  );
}

export function uploadProjectAffiliatePaymentPrivateFile(
  projectId: string,
  file: Blob,
  fileName: string,
  idempotencyKey?: string
) {
  return postForm<PrivateFileReadModel>(
    `/projects/${encodeURIComponent(projectId)}/affiliate-payment-facts/file-uploads`,
    projectDomainPrivateFileForm(file, fileName, undefined, idempotencyKey)
  );
}

export function createProjectAffiliateCompanyContractRecordAttemptState(): ProjectAffiliateCompanyContractRecordAttemptState {
  return {
    submission: null,
    uploadedFileId: null,
    uploadPromise: null,
    requestPromise: null
  };
}

export function recordProjectAffiliateCompanyContractWithUpload<TContext>(
  projectId: string,
  input: RecordProjectAffiliateCompanyContractWithUploadInput<TContext>,
  state: ProjectAffiliateCompanyContractRecordAttemptState
) {
  if (state.requestPromise) return state.requestPromise;
  let submission: ProjectAffiliateCompanyContractRecordSubmission;
  try {
    submission =
      state.submission ??
      normalizeAffiliateCompanyContractRecord(projectId, input);
    if (submission.projectId !== projectId) {
      throw new Error(
        "线下合同登记重试项目已变化，请重新打开登记窗口"
      );
    }
    state.submission = submission;
  } catch (error) {
    return Promise.reject(error);
  }
  const request = executeAffiliateCompanyContractRecord(
    projectId,
    submission,
    state
  );
  state.requestPromise = request;
  void request.catch(() => {
    if (state.requestPromise === request) {
      state.requestPromise = null;
    }
  });
  return request;
}

function normalizeAffiliateCompanyContractRecord<TContext>(
  projectId: string,
  input: RecordProjectAffiliateCompanyContractWithUploadInput<TContext>
): ProjectAffiliateCompanyContractRecordSubmission {
  if (!input.isCurrent(input.context)) {
    throw new Error("线下合同登记上下文已失效，请重新读取当前项目");
  }
  const file = input.files[0]?.raw;
  if (!(file instanceof Blob)) {
    throw new Error("请上传已由双方线下签署的正式合同文件");
  }
  const rawContractType =
    typeof input.form.contractType === "string" ? input.form.contractType.trim() : "";
  let contractType: UpwardContractTypeKey = "other";
  if (rawContractType) {
    const normalized = normalizeContractTypeKey(rawContractType, {
      relationship: "upward"
    });
    if (!normalized || !isUpwardContractTypeKey(normalized)) {
      throw new Error("对上合同不支持直接付款合同，请选择有效的合同类型");
    }
    contractType = normalized;
  }
  return {
    projectId: requiredAffiliateCompanyContractRecordText(
      projectId,
      "当前项目"
    ),
    contractType,
    contractReference: requiredAffiliateCompanyContractRecordText(
      input.form.contractReference,
      "线下合同编号"
    ),
    contractName: requiredAffiliateCompanyContractRecordText(
      input.form.contractName,
      "线下合同名称"
    ),
    signedAt: requiredAffiliateCompanyContractRecordText(
      input.form.signedAt,
      "签订日期"
    ),
    amountNature: input.form.amountNature,
    amountCents: input.form.amountCents,
    rightsObligationsSummary:
      requiredAffiliateCompanyContractRecordText(
        input.form.rightsObligationsSummary,
        "双方权利义务摘要"
      ),
    companyEntityId: requiredAffiliateCompanyContractRecordText(
      input.form.companyEntityId,
      "我方签约主体"
    ),
    idempotencyKey: requiredAffiliateCompanyContractRecordText(
      input.idempotencyKey,
      "线下合同登记幂等键"
    ),
    file,
    fileName: requiredAffiliateCompanyContractRecordText(
      file.name ?? "",
      "已签合同文件名"
    ),
    isCurrent: () => input.isCurrent(input.context)
  };
}

async function executeAffiliateCompanyContractRecord(
  projectId: string,
  submission: ProjectAffiliateCompanyContractRecordSubmission,
  state: ProjectAffiliateCompanyContractRecordAttemptState
) {
  if (!submission.isCurrent()) {
    throw new Error("线下合同登记上下文已失效，请重新读取当前项目");
  }
  let fileId = state.uploadedFileId;
  if (fileId === null) {
    const upload =
      state.uploadPromise ??
      uploadProjectAffiliateCompanyContractPrivateFile(
        submission.projectId,
        submission.file,
        submission.fileName,
        submission.idempotencyKey
      );
    state.uploadPromise = upload;
    try {
      const uploaded = await upload;
      if (uploaded.id !== submission.idempotencyKey) {
        throw new Error(
          "文件上传幂等响应不一致，请刷新页面后重新登记"
        );
      }
      fileId = uploaded.id;
      state.uploadedFileId = uploaded.id;
    } catch (error) {
      if (state.uploadPromise === upload) {
        state.uploadPromise = null;
      }
      throw error;
    }
  }
  if (!submission.isCurrent()) {
    throw new Error("线下合同登记上下文已失效，请重新读取当前项目");
  }
  return recordProjectAffiliateCompanyContract(projectId, {
    contractType: submission.contractType,
    contractReference: submission.contractReference,
    contractName: submission.contractName,
    signedAt: submission.signedAt,
    amountNature: submission.amountNature,
    ...(submission.amountCents != null ? { amountCents: submission.amountCents } : {}),
    rightsObligationsSummary: submission.rightsObligationsSummary,
    companyEntityId: submission.companyEntityId,
    idempotencyKey: submission.idempotencyKey,
    fileId
  });
}

function requiredAffiliateCompanyContractRecordText(
  value: string,
  label: string
) {
  const normalized = value.trim();
  if (!normalized) throw new Error(`请填写${label}`);
  return normalized;
}

export function fetchContractFinancialBalances(input:{projectId?:string;companyEntityId?:string;asOf?:string}) {
 const query=new URLSearchParams({ numericProtocolVersion: "2" });
 if(input.companyEntityId)query.set("companyEntityId",input.companyEntityId);
 if(input.asOf)query.set("asOf",input.asOf);
 if(input.projectId)return readJson<OperatingProjectionAggregateReadModel>(`/operating-projections/project/${encodeURIComponent(input.projectId)}?${query}`);
 if(input.companyEntityId)return readJson<OperatingProjectionAggregateReadModel>(`/operating-projections/company/${encodeURIComponent(input.companyEntityId)}?${query}`);
 query.set("scopeKind","projects");
 return readJson<OperatingProjectionAggregateReadModel>(`/operating-projections/as-of?${query}`);
}
