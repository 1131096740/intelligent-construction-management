import { apiFetch } from "./api-fetch";
import type {
  ContractDraftSubmissionResult, ContractDraftV2SubmissionIntent, ContractHtmlTemplateKey,
  ContractRichBodyDocument, ContractRichBodyPdf, ContractRichBodyRead
} from "./contract-workbench.api";
import { extractApiErrorMessage, extractResponseRequestId } from "./error-message";

import type { CanonicalContractTypeKey, NotionBillDocument } from "@jiangkong/shared-domain";
export type { NotionBillColumn, NotionBillDocument, NotionBillRow } from "@jiangkong/shared-domain";

export type SimpleContractTypeKey =
  | CanonicalContractTypeKey
  | "generic"
  | "change_supplement";

export type SimpleContractFormContractTypeKey = SimpleContractTypeKey | "";

export interface SimpleContractParty {
  companyId?: string | null;
  name: string;
  contactName?: string;
  contactPhone?: string;
  bankName?: string;
  bankAccountName?: string;
  bankAccountNo?: string;
}
export type SimpleContractChangeDirection = "increase" | "decrease" | "unchanged";
export type SimpleContractAmountNature = "fixed" | "uncapped";

export interface SimpleContractForm {
  contractName: string;
  contractNo: string;
  contractTypeKey: SimpleContractFormContractTypeKey;
  contractRelationship?: "in_ledger" | "upward" | "affiliate";
  amountNature?: SimpleContractAmountNature;
  advanceLimitYuan?: number | null;
  changeDirection?: SimpleContractChangeDirection;
  changeAmountDeltaYuan?: string | null;
  partyA: SimpleContractParty;
  partyB: SimpleContractParty;
  amountYuan: number | null;
  taxRatePercent: string;
  invoiceType: string;
  pricingMode: string;
  signDate: string;
  startDate: string;
  endDate: string;
  deliveryLocation: string;
  qualityRequirement: string;
  settlementMethod: string;
  paymentTermsText: string;
  extraClausesText: string;
}

export interface SimpleOriginalContractSummary {
  id: string;
  versionId: string;
  name: string;
  code: string;
  isUnlimited: boolean;
  currentEffectiveAmountYuan: string | null;
}
export type SimpleContractFilePurpose = "qualification" | "counterparty_scan";
export interface SimpleContractFile {
  id: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  contentSha256: string;
  downloadUrl: string;
}
interface SimpleContractFiles {
  qualificationFiles: SimpleContractFile[];
  counterpartyScans: SimpleContractFile[];
  readiness: {
    canSaveDraft: boolean;
    hasCoreFields: boolean;
    hasRichBody: boolean;
    hasCounterpartyScan: boolean;
    companySelectionValid?: boolean;
    canSubmitApproval: boolean;
    missingForApproval: string[];
  };
}
export interface SimpleContractWorkbench extends SimpleContractFiles {
  contract: { id: string; name: string; projectId: string; code?: string | null; temporaryCode?: string | null };
  version: {
    id: string;
    versionNo?: number;
    status: string;
    changeType: string;
    draftRevision: number;
    documentContentRevision: number;
    documentContentFingerprint: string | null;
    updatedAt: string;
  };
  form: SimpleContractForm;
  originalContract?: SimpleOriginalContractSummary | null;
  notionBill: NotionBillDocument;
  richBody: ContractRichBodyDocument | null;
  richBodyStale: boolean;
  lastApprovalOutcome?: "rejected" | "withdrawn" | null;
}
export interface SimpleContractSave {
  projectId?: string;
  form: Omit<SimpleContractForm, "partyA" | "partyB" | "contractTypeKey"> & {
    contractTypeKey: SimpleContractTypeKey;
    partyA?: SimpleContractParty;
    partyB?: SimpleContractParty;
  };
  notionBill: NotionBillDocument;
}

export class SimpleWorkbenchApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

async function ensureOk(response: Response, fallback: string) {
  if (response.ok) return;
  const body = await response.json().catch(() => null);
  const requestId = extractResponseRequestId(response.headers, body);
  throw new SimpleWorkbenchApiError(
    extractApiErrorMessage(body, response.status, fallback, requestId),
    response.status
  );
}

async function readJson<T>(response: Response, fallback: string): Promise<T> {
  await ensureOk(response, fallback);
  return response.json() as Promise<T>;
}

const jsonHeaders = { "Content-Type": "application/json" };

function multipart(file: File) {
  const body = new FormData();
  body.append("file", file);
  return body;
}

async function readBlob(response: Response, fallback: string, defaultName: string) {
  await ensureOk(response, fallback);
  const name = /filename\*=UTF-8''([^;]+)/iu.exec(response.headers.get("Content-Disposition") ?? "")?.[1];
  return { blob: await response.blob(), fileName: name ? decodeURIComponent(name) : defaultName };
}

export async function createSimpleContractDraft(payload: SimpleContractSave & { projectId: string; originalContractId?: string }) {
  return readJson<SimpleContractWorkbench>(await apiFetch("/contract-drafts/simple", { method: "POST", headers: jsonHeaders, body: JSON.stringify(payload) }), "新建合同草稿失败");
}

export async function fetchSimpleContractWorkbench(contractVersionId: string) {
  return readJson<SimpleContractWorkbench>(
    await apiFetch(`/contract-drafts/${encodeURIComponent(contractVersionId)}/simple`), "读取合同草稿失败"
  );
}

export async function saveSimpleContractWorkbench(contractVersionId: string, payload: SimpleContractSave) {
  return readJson<SimpleContractWorkbench>(
    await apiFetch(`/contract-drafts/${encodeURIComponent(contractVersionId)}/simple`, { method: "PUT", headers: jsonHeaders, body: JSON.stringify(payload) }), "保存合同草稿失败"
  );
}

export async function uploadSimpleContractFile(contractVersionId: string, purpose: SimpleContractFilePurpose, file: File) {
  return readJson<SimpleContractFiles & { file: SimpleContractFile }>(
    await apiFetch(`/contract-drafts/${encodeURIComponent(contractVersionId)}/simple/files?purpose=${purpose}`, { method: "POST", body: multipart(file) }),
    "上传合同附件失败"
  );
}

export async function deleteSimpleContractFile(contractVersionId: string, fileId: string) {
  return readJson<SimpleContractFiles>(
    await apiFetch(`/contract-drafts/${encodeURIComponent(contractVersionId)}/simple/files/${encodeURIComponent(fileId)}`, { method: "DELETE" }),
    "删除合同附件失败"
  );
}

export async function fetchSimpleContractFileBlob(contractVersionId: string, fileId: string, download = false) {
  const response = download
    ? await apiFetch(`/contract-drafts/${encodeURIComponent(contractVersionId)}/simple/files/${encodeURIComponent(fileId)}?download=1`)
    : await apiFetch(`/contract-drafts/${encodeURIComponent(contractVersionId)}/simple/files/${encodeURIComponent(fileId)}`);
  await ensureOk(response, "读取合同附件失败");
  const blob = await response.blob();
  if (!download && !/^(application\/pdf|image\/(jpeg|png|webp))$/iu.test(blob.type)) {
    throw new Error("附件格式不支持预览");
  }
  if (
    download &&
    !/^(application\/pdf|image\/(jpeg|png|webp)|application\/vnd\.ms-excel|application\/vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet)$/iu.test(blob.type)
  ) {
    throw new Error("附件格式不支持下载");
  }
  return blob;
}

export async function importSimpleBillXlsx(contractVersionId: string, file: File) {
  return readJson<{ notionBill: NotionBillDocument }>(
    await apiFetch(`/contract-drafts/${encodeURIComponent(contractVersionId)}/simple/bill/import-xlsx`, { method: "POST", body: multipart(file) }), "导入合同清单失败"
  );
}

export async function exportSimpleBillXlsx(contractVersionId: string, payload: { notionBill: NotionBillDocument; contractName: string }) {
  return readBlob(
    await apiFetch(`/contract-drafts/${encodeURIComponent(contractVersionId)}/simple/bill/export-xlsx`, { method: "POST", headers: jsonHeaders, body: JSON.stringify(payload) }),
    "导出合同清单失败", "合同清单.xlsx"
  );
}

type SavedBody = { document: ContractRichBodyDocument; formChangedSinceGenerate: boolean };

export async function getRichBody(contractVersionId: string) {
  return readJson<ContractRichBodyRead>(
    await apiFetch(`/contract-drafts/${encodeURIComponent(contractVersionId)}/rich-body`), "读取合同正文失败"
  );
}

export async function generateRichBody(contractVersionId: string, input: { templateKey?: ContractHtmlTemplateKey; expectedRevision?: number }) {
  return readJson<SavedBody>(
    await apiFetch(`/contract-drafts/${encodeURIComponent(contractVersionId)}/rich-body/generate`, { method: "POST", headers: jsonHeaders, body: JSON.stringify(input) }), "生成合同正文失败"
  );
}

export async function saveRichBody(contractVersionId: string, input: { html: string; title?: string; expectedRevision?: number }) {
  return readJson<SavedBody>(
    await apiFetch(`/contract-drafts/${encodeURIComponent(contractVersionId)}/rich-body`, { method: "PUT", headers: jsonHeaders, body: JSON.stringify(input) }), "保存合同正文失败"
  );
}

export async function generateRichBodyPdf(contractVersionId: string) {
  return readJson<ContractRichBodyPdf>(
    await apiFetch(`/contract-drafts/${encodeURIComponent(contractVersionId)}/rich-body/pdf`, { method: "POST" }), "生成合同正文 PDF 失败"
  );
}

export async function readRichBodyPdf(contractVersionId: string, download = false) {
  const response = download
    ? await apiFetch(`/contract-drafts/${encodeURIComponent(contractVersionId)}/rich-body/pdf?download=1`)
    : await apiFetch(`/contract-drafts/${encodeURIComponent(contractVersionId)}/rich-body/pdf`);
  const file = await readBlob(response, "读取合同正文 PDF 失败", "合同正文.pdf");
  if (file.blob.type !== "application/pdf") throw new Error("合同正文文件格式不正确");
  return file;
}

export async function submitRichContractForApproval(
  contractVersionId: string,
  payload: Extract<ContractDraftV2SubmissionIntent, { bodySource: "rich_html_pdf" }> & { idempotencyKey: string }
) {
  return readJson<ContractDraftSubmissionResult>(
    await apiFetch(`/contract-drafts/${encodeURIComponent(contractVersionId)}/submission`, { method: "POST", headers: jsonHeaders, body: JSON.stringify(payload) }), "发起合同审批失败"
  );
}

export async function listSimpleContractProjects() {
  return readJson<Array<{ id: string; code: string; name: string }>>(
    await apiFetch("/projects/contract-create-options"), "读取可新建合同的项目失败"
  );
}

export async function searchSimpleContractCompanies(query: string) {
  return readJson<Array<{ id: string; name: string; status: string }>>(
    await apiFetch(`/business-parties?query=${encodeURIComponent(query)}`), "搜索往来单位失败"
  );
}
