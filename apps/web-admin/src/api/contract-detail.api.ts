import type {
  ContractDetailReadModel,
  ContractSettlementMode,
  CorrectableEffectiveContractTypeKey,
  NotionBillDocument
} from "@jiangkong/shared-domain";
import { apiFetch } from "./api-fetch";
import { CoreFlowApiError } from "./core-flow-http.helpers";
import type { SimpleContractTypeKey } from "./simple-contract-workbench.api";
import {
  extractApiErrorCode,
  extractApiErrorMessage,
  extractResponseRequestId
} from "./error-message";

export interface SimpleContractParty {
  name: string;
  contactName?: string;
  contactPhone?: string;
  bankName?: string;
  bankAccountName?: string;
  bankAccountNo?: string;
}

export interface SimpleContractForm {
  contractName: string;
  contractNo: string;
  contractTypeKey: SimpleContractTypeKey;
  contractRelationship?: "in_ledger" | "upward" | "affiliate";
  amountNature?: "fixed" | "uncapped";
  advanceLimitYuan?: number | null;
  changeDirection?: "increase" | "decrease" | "unchanged";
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

interface SimpleContractFile {
  id: string;
  originalName: string;
  mimeType: string;
  canDownload?: boolean;
}

export interface ContractDetailResponse extends ContractDetailReadModel {
  canReadVersionFiles?: boolean;
  simpleForm?: SimpleContractForm;
  notionBill?: NotionBillDocument;
  qualificationFiles?: SimpleContractFile[];
  counterpartyScans?: SimpleContractFile[];
  richBody?: { pdfFileName: string | null; pdfDownloadUrl: string | null };
  canEditInSimpleWorkbench?: boolean;
}

export interface CorrectEffectiveContractTypePayload {
  targetContractTypeKey: CorrectableEffectiveContractTypeKey;
  reason: string;
  confirmationPassword: string;
}

export interface CorrectEffectiveContractTypeResult {
  contractId: string;
  contractVersionId: string;
  previousContractTypeKey: string;
  contractTypeKey: CorrectableEffectiveContractTypeKey;
  previousSettlementMode: ContractSettlementMode | null;
  settlementMode: ContractSettlementMode;
  settlementModeSource: "contract_director";
  settlementModeConfirmedByUserId: string;
  settlementModeConfirmedAt: string;
  reason: string;
}

export async function correctEffectiveContractType(
  contractVersionId: string,
  payload: CorrectEffectiveContractTypePayload
): Promise<CorrectEffectiveContractTypeResult> {
  const path = `/contracts/${encodeURIComponent(contractVersionId)}/type-correction`;
  const response = await apiFetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    const requestId = extractResponseRequestId(response.headers, body);
    const message = extractApiErrorMessage(
      body,
      response.status,
      "纠偏合同结算口径失败",
      requestId
    );
    throw new CoreFlowApiError(message, response.status, extractApiErrorCode(body));
  }
  return response.json() as Promise<CorrectEffectiveContractTypeResult>;
}

export async function fetchSimpleContractFile(versionId: string, fileId: string, download: boolean) {
  const path = `/contract-drafts/${encodeURIComponent(versionId)}/simple/files/${encodeURIComponent(fileId)}`;
  const response = await apiFetch(download ? `${path}?download=1` : path);
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(extractApiErrorMessage(body, response.status, "读取合同附件失败", extractResponseRequestId(response.headers, body)));
  }
  const blob = await response.blob();
  if (!download && !/^(application\/pdf|image\/(jpeg|png|webp))$/iu.test(blob.type)) {
    throw new Error("当前文件格式无法在线预览，请下载查看");
  }
  return blob;
}
