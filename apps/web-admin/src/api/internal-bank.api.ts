import { apiFetch } from "./api-fetch";
import { CoreFlowApiError } from "./core-flow-http.helpers";
import { formatApiErrorMessage } from "./error-message";

export type InternalBankPositionStatus = "surplus" | "deficit" | "balanced";

export interface InternalBankPhysicalAccountItem {
  scopeKey: string;
  accountName: string;
  accountKind: "company" | "public_cash";
  companyEntityId: string | null;
  active: boolean;
  hasOpening: boolean;
  asOfDate: string | null;
  confirmedBalanceYuan: string | null;
  heldTransferAmountYuan: string;
  custodianLabel: string;
}

export interface InternalBankProjectPositionItem {
  projectId: string;
  projectCode: string | null;
  projectName: string;
  isActive: boolean;
  operatingMode: string | null;
  openingAttributedYuan: string;
  inflowYuan: string;
  outflowYuan: string;
  netPositionYuan: string;
  netPositionStatus: InternalBankPositionStatus;
  netPositionStatusLabel: string;
  comprehensivePositionYuan: string;
  comprehensivePositionStatus: InternalBankPositionStatus;
  comprehensivePositionStatusLabel: string;
  flowCount: number;
  inflowCount: number;
  outflowCount: number;
  lastOccurredDate: string | null;
}

export interface InternalBankPoolComponentSummary {
  projectsOpeningAttributedTotalYuan: string;
  projectsInflowTotalYuan: string;
  projectsOutflowTotalYuan: string;
  projectsNetPositionTotalYuan: string;
  projectsComprehensiveTotalYuan: string;
  companyDailyInflowYuan: string;
  companyDailyOutflowYuan: string;
  companyDailyNetYuan: string;
  companyDailyFlowCount: number;
  externalBorrowingInflowYuan: string;
  externalBorrowingRepaidYuan: string;
  externalBorrowingNetYuan: string;
  externalBorrowingFlowCount: number;
  outboundAndEmployeeLendingDisbursedYuan: string;
  outboundAndEmployeeLendingRepaidYuan: string;
  outboundAndEmployeeLendingUncollectedYuan: string;
  outboundAndEmployeeLendingPoolEffectYuan: string;
  outboundAndEmployeeLendingFlowCount: number;
  borrowingAndLendingPoolEffectYuan: string;
  openingUnallocatedPoolYuan: string;
  openingCompanyDailyYuan: string;
  companyPoolReceiptsNetYuan: string;
  companyPoolCashReturnsNetYuan: string;
  balanceCorrectionDeltaYuan: string;
  companyPoolAndUnallocatedTotalYuan: string;
}

export interface InternalBankReconciliationSummary {
  physicalTotalBalanceYuan: string;
  sumOfAllInternalPositionsYuan: string;
  reconciliationDiffYuan: string;
  isBalanced: boolean;
  statusLabel: string;
  inTransitTransferHeldYuan: string;
  interAccountTransferNetDeltaYuan: string;
  unknownBalanceAccountNames: string[];
  diffReasons: string[];
}

export interface InternalBankProjectFlowItem {
  id: string;
  occurredDate: string;
  recordedAt: string;
  accountScopeKey: string;
  accountName: string;
  businessKind: string;
  businessKindLabel: string;
  flowCategory: "inflow" | "outflow";
  signedChangeYuan: string;
  originalAmountYuan: string | null;
  businessCode: string | null;
  summary: string;
  payerName: string;
  payeeName: string;
  reason: string;
  evidenceReference: string | null;
  actorName: string;
  detailPath: string | null;
  detailActionLabel: string | null;
}

export interface InternalBankLedgerResponse {
  generatedAt: string;
  asOfDate: string | null;
  filters: {
    asOfDate: string | null;
    keyword: string;
    onlyWithPosition: boolean;
  };
  physicalAccounts: InternalBankPhysicalAccountItem[];
  physicalTotalBalanceYuan: string;
  projects: InternalBankProjectPositionItem[];
  totalProjectCount: number;
  filteredProjectCount: number;
  surplusProjectCount: number;
  surplusTotalYuan: string;
  deficitProjectCount: number;
  deficitTotalYuan: string;
  poolComponents: InternalBankPoolComponentSummary;
  reconciliation: InternalBankReconciliationSummary;
  caliberNote: string;
}

export interface InternalBankProjectFlowsResponse {
  asOfDate: string | null;
  project: InternalBankProjectPositionItem;
  flows: InternalBankProjectFlowItem[];
  totalCount: number;
}

export interface InternalBankLedgerQuery {
  asOfDate?: string;
  keyword?: string;
  onlyWithPosition?: boolean;
}

async function parseJsonOrThrow<T>(response: Response, fallback: string): Promise<T> {
  if (response.ok) {
    return (await response.json()) as T;
  }
  let message = fallback;
  let code: string | undefined;
  try {
    const body = (await response.json()) as { message?: string | string[]; code?: string };
    if (Array.isArray(body.message)) {
      message = body.message.join("；");
    } else if (typeof body.message === "string" && body.message.trim()) {
      message = body.message;
    }
    code = body.code;
  } catch {
    // Keep Chinese fallback message
  }
  throw new CoreFlowApiError(
    formatApiErrorMessage(message, response.status, fallback),
    response.status,
    code ?? null
  );
}

function buildInternalBankQueryString(query: InternalBankLedgerQuery = {}): string {
  const search = new URLSearchParams();
  if (query.asOfDate?.trim()) {
    search.set("asOfDate", query.asOfDate.trim());
  }
  if (query.keyword?.trim()) {
    search.set("keyword", query.keyword.trim());
  }
  if (query.onlyWithPosition !== undefined) {
    search.set("onlyWithPosition", String(Boolean(query.onlyWithPosition)));
  }
  return search.size ? `?${search.toString()}` : "";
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

export async function fetchInternalBankLedger(
  query: InternalBankLedgerQuery = {}
): Promise<InternalBankLedgerResponse> {
  const suffix = buildInternalBankQueryString(query);
  const response = await apiFetch(`/fund-account-internal-bank${suffix}`, {
    cache: "no-store"
  });
  return parseJsonOrThrow<InternalBankLedgerResponse>(
    response,
    "读取集团资金池与项目内部银行总表失败"
  );
}

export async function fetchInternalBankProjectFlows(
  projectId: string,
  asOfDate?: string
): Promise<InternalBankProjectFlowsResponse> {
  const search = new URLSearchParams();
  if (asOfDate?.trim()) {
    search.set("asOfDate", asOfDate.trim());
  }
  const suffix = search.size ? `?${search.toString()}` : "";
  const response = await apiFetch(
    `/fund-account-internal-bank/projects/${encodeURIComponent(projectId)}/flows${suffix}`,
    { cache: "no-store" }
  );
  return parseJsonOrThrow<InternalBankProjectFlowsResponse>(
    response,
    "读取项目内部银行资金明细失败"
  );
}

export async function exportInternalBankLedgerExcel(
  query: InternalBankLedgerQuery = {}
): Promise<{ fileName: string }> {
  const suffix = buildInternalBankQueryString(query);
  const response = await apiFetch(`/fund-account-internal-bank/export.xlsx${suffix}`, {
    cache: "no-store"
  });
  if (!response.ok) {
    await parseJsonOrThrow<never>(response, "导出集团资金池与项目内部银行总表失败");
  }
  const blob = await response.blob();
  const disposition = response.headers.get("Content-Disposition") ?? "";
  const match = /filename\*=UTF-8''([^;]+)/iu.exec(disposition);
  const fileName = match
    ? decodeURIComponent(match[1])
    : "集团资金池与项目内部银行总表.xlsx";
  saveBlob(blob, fileName);
  return { fileName };
}
