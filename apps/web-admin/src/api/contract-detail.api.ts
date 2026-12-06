import type { ContractDetailReadModel } from "@jiangkong/shared-domain";
import { apiFetch } from "./api-fetch";
import type { ContractHtmlTemplateKey } from "./contract-workbench.api";
import { formatApiErrorMessage } from "./error-message";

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
  contractTypeKey: ContractHtmlTemplateKey;
  contractRelationship?: "in_ledger" | "upward" | "affiliate";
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

export interface ContractDetailBill {
  columns: Array<{
    id: string;
    name: string;
    type: "text" | "number" | "select" | "multi_select";
    options?: string[];
    width?: number;
    systemKey?: string;
  }>;
  rows: Array<{ id: string; cells: Record<string, string | number | string[]> }>;
  totalAmountYuan: number;
}

interface SimpleContractFile {
  id: string;
  originalName: string;
  mimeType: string;
}

export interface ContractDetailResponse extends ContractDetailReadModel {
  simpleForm?: SimpleContractForm;
  notionBill?: ContractDetailBill;
  qualificationFiles?: SimpleContractFile[];
  counterpartyScans?: SimpleContractFile[];
  richBody?: { pdfFileName: string | null; pdfDownloadUrl: string | null };
  canEditInSimpleWorkbench?: boolean;
}

export async function fetchSimpleContractFile(versionId: string, fileId: string, download: boolean) {
  const path = `/contract-drafts/${encodeURIComponent(versionId)}/simple/files/${encodeURIComponent(fileId)}`;
  const response = await apiFetch(download ? `${path}?download=1` : path);
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { message?: string } | null;
    throw new Error(formatApiErrorMessage(body?.message ?? "", response.status, "读取合同附件失败"));
  }
  const blob = await response.blob();
  if (!download && !/^(application\/pdf|image\/(jpeg|png|webp))$/iu.test(blob.type)) {
    throw new Error("当前文件格式无法在线预览，请下载查看");
  }
  return blob;
}
