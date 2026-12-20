import { apiFetch } from "./api-fetch";
import { CoreFlowApiError } from "./core-flow-http.helpers";
import { formatApiErrorMessage } from "./error-message";

export interface CounterpartyGlobalLedgerSummary {
  counterpartyCount: number;
  totalContractAmountYuan: string;
  totalSettledYuan: string;
  totalPaidYuan: string;
  totalPayableYuan?: string;
  totalRetentionWithheldYuan?: string;
  totalUnpaidPayableYuan: string;
  totalLegacyDebtOffsetYuan: string;
  totalSpotBalanceYuan: string;
  totalOutboundLoanReceivableYuan: string;
  totalInboundAdvancePayableYuan: string;
  totalUninvoicedYuan: string;
}

export interface CounterpartyGlobalLedgerRow {
  counterpartyKey: string;
  counterpartyName: string;
  projectCount: number;
  contractCount: number;
  contractAmountYuan: string;
  settledYuan: string;
  paidCashYuan: string;
  paidLoanOffsetYuan: string;
  paidTotalYuan: string;
  payableYuan?: string;
  retentionWithheldYuan?: string;
  unpaidPayableYuan: string;
  legacyDebtOffsetYuan: string;
  spotSupplierBalanceYuan: string;
  outboundLoanReceivableYuan: string;
  inboundAdvancePayableYuan: string;
  invoicedYuan: string;
  uninvoicedYuan: string;
  hasBilateralActivity: boolean;
}

export interface CounterpartyGlobalLedgerResponse {
  generatedAt: string;
  summary: CounterpartyGlobalLedgerSummary;
  rows: CounterpartyGlobalLedgerRow[];
}

export interface CounterpartyDetailContractItem {
  projectId: string;
  projectName: string;
  contractId: string;
  contractCode: string;
  contractName: string;
  categoryLabel: string;
  companyName: string;
  contractAmountYuan: string;
  settledYuan: string;
  paidCashYuan: string;
  paidLoanOffsetYuan: string;
  paidTotalYuan: string;
  payableYuan?: string;
  retentionWithheldYuan?: string;
  unpaidPayableYuan: string;
  legacyDebtOffsetYuan: string;
}

export interface CounterpartyDetailLegacyDebtOffsetItem {
  id: string;
  code: string;
  projectName: string;
  legacyProjectName: string;
  amountYuan: string;
  occurredOn: string;
}

export interface CounterpartyDetailSpotBalanceItem {
  id: string;
  projectName: string;
  amountYuan: string;
  note: string;
  occurredOn: string;
}

export interface CounterpartyDetailLoanItem {
  id: string;
  code: string;
  projectName: string;
  remainingPrincipalYuan: string;
}

export interface CounterpartyGlobalDetailResponse {
  counterpartyKey: string;
  counterpartyName: string;
  contracts: CounterpartyDetailContractItem[];
  legacyDebtOffsets: CounterpartyDetailLegacyDebtOffsetItem[];
  spotBalances: CounterpartyDetailSpotBalanceItem[];
  outboundLoans: CounterpartyDetailLoanItem[];
  inboundAdvances: CounterpartyDetailLoanItem[];
}

export interface CounterpartyGlobalLedgerQuery {
  keyword?: string;
  onlyWithBalance?: boolean;
}

export type ProjectsOverviewModeFilter =
  | "all"
  | "external_construction_enterprise"
  | "self_operated_general_contractor";

export interface ProjectsOverviewComparisonSummary {
  projectCount: number;
  totalOwnerIncomeYuan: string;
  totalNonOperatingIncomeYuan: string;
  totalConfirmedCostYuan: string;
  totalOperatingProfitYuan: string;
  totalOwnerReceivedYuan: string;
  totalAffiliateRetainedYuan: string;
  totalExternalPaidYuan: string;
  totalUnpaidPayableYuan: string;
  totalInternalBankNetPositionYuan: string;
}

export interface ProjectsOverviewComparisonRow {
  projectId: string;
  projectCode: string;
  projectName: string;
  executionMode: string;
  executionModeLabel: string;
  ownerContractAmountYuan: string | null;
  ownerSettledIncomeYuan: string;
  nonOperatingIncomeYuan: string;
  confirmedCostYuan: string;
  legacyDebtOffsetYuan: string;
  operatingProfitYuan: string;
  grossMarginPercent: string | null;
  ownerReceivedYuan: string;
  affiliateRetainedYuan: string;
  externalPaidYuan: string;
  unpaidPayableYuan: string;
  internalBankInflowYuan: string;
  internalBankOutflowYuan: string;
  internalBankNetPositionYuan: string;
  dataIncomplete: boolean;
}

export interface ProjectsOverviewComparisonResponse {
  generatedAt: string;
  summary: ProjectsOverviewComparisonSummary;
  rows: ProjectsOverviewComparisonRow[];
}

export interface ProjectsOverviewComparisonQuery {
  keyword?: string;
  mode?: ProjectsOverviewModeFilter;
}

export interface CompanySubledgerSummaryRow {
  companyId: string;
  companyName: string;
  registeredBalanceYuan: string | null;
  asOfDate: string | null;
  confirmedRevenueYuan: string;
  confirmedCostYuan: string;
  operatingProfitYuan: string;
  unpaidPayableYuan: string;
  invoicedYuan: string;
  uninvoicedYuan: string;
  netInterCompanyReceivableYuan: string;
}

export interface InterCompanyMatrixRow {
  debtorCompanyId: string;
  debtorCompanyName: string;
  creditorCompanyId: string;
  creditorCompanyName: string;
  transferLoanYuan: string;
  proxyPaymentYuan: string;
  outboundLoanOffsetYuan: string;
  totalDebtYuan: string;
}

export interface InterCompanyNetPairRow {
  companyAId: string;
  companyAName: string;
  companyBId: string;
  companyBName: string;
  aOwesBYuan: string;
  bOwesAYuan: string;
  netDebtorCompanyId: string | null;
  netDebtorCompanyName: string | null;
  netCreditorCompanyId: string | null;
  netCreditorCompanyName: string | null;
  netAmountYuan: string;
}

export interface CompaniesMatrixResponse {
  generatedAt: string;
  companies: CompanySubledgerSummaryRow[];
  matrix: InterCompanyMatrixRow[];
  netPairs: InterCompanyNetPairRow[];
}

export interface CompanyOverheadSummary {
  reimbursementExpenseYuan: string;
  generalProcurementYuan: string;
  bankFeeYuan: string;
  cashReturnFeeYuan: string;
  badDebtLossYuan: string;
  totalOverheadExpenseYuan: string;
  nonOperatingIncomeYuan: string;
  netCompanyOverheadYuan: string;
}

export interface CompanyOverheadMonthlyRow {
  month: string;
  reimbursementExpenseYuan: string;
  generalProcurementYuan: string;
  bankFeeYuan: string;
  cashReturnFeeYuan: string;
  badDebtLossYuan: string;
  totalOverheadExpenseYuan: string;
  nonOperatingIncomeYuan: string;
  netCompanyOverheadYuan: string;
}

export interface CompanyOverheadRecentItem {
  id: string;
  occurredOn: string;
  category: string;
  categoryLabel: string;
  companyOrAccountName: string;
  summary: string;
  amountYuan: string;
  direction: "expense" | "income";
  detailPath: string | null;
}

export interface CompanyOverheadReportResponse {
  generatedAt: string;
  year: number;
  month: number | null;
  summary: CompanyOverheadSummary;
  monthlyRows: CompanyOverheadMonthlyRow[];
  recentItems: CompanyOverheadRecentItem[];
}

export interface CompanyOverheadReportQuery {
  year?: number;
  month?: number | null;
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

function resolveDownloadFileName(response: Response, fallbackName: string): string {
  const disposition = response.headers.get("Content-Disposition") ?? "";
  const utf8Match = /filename\*=UTF-8''([^;]+)/iu.exec(disposition);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1]);
    } catch {
      return fallbackName;
    }
  }
  const plainMatch = /filename="?([^";]+)"?/iu.exec(disposition);
  if (plainMatch?.[1]?.trim()) {
    return plainMatch[1].trim();
  }
  return fallbackName;
}

async function downloadReportExcel(
  path: string,
  fallbackFileName: string,
  errorFallback: string
): Promise<{ fileName: string }> {
  const response = await apiFetch(path, { cache: "no-store" });
  if (!response.ok) {
    await parseJsonOrThrow<never>(response, errorFallback);
  }
  const blob = await response.blob();
  const fileName = resolveDownloadFileName(response, fallbackFileName);
  saveBlob(blob, fileName);
  return { fileName };
}

function buildCounterpartyQueryString(query: CounterpartyGlobalLedgerQuery = {}): string {
  const search = new URLSearchParams();
  if (query.keyword?.trim()) {
    search.set("keyword", query.keyword.trim());
  }
  if (query.onlyWithBalance !== undefined) {
    search.set("onlyWithBalance", String(Boolean(query.onlyWithBalance)));
  }
  return search.size ? `?${search.toString()}` : "";
}

function buildProjectsOverviewQueryString(query: ProjectsOverviewComparisonQuery = {}): string {
  const search = new URLSearchParams();
  if (query.keyword?.trim()) {
    search.set("keyword", query.keyword.trim());
  }
  if (query.mode && query.mode !== "all") {
    search.set("mode", query.mode);
  } else if (query.mode === "all") {
    search.set("mode", "all");
  }
  return search.size ? `?${search.toString()}` : "";
}

function buildCompanyOverheadQueryString(query: CompanyOverheadReportQuery = {}): string {
  const search = new URLSearchParams();
  if (typeof query.year === "number" && Number.isInteger(query.year)) {
    search.set("year", String(query.year));
  }
  if (typeof query.month === "number" && Number.isInteger(query.month) && query.month >= 1 && query.month <= 12) {
    search.set("month", String(query.month));
  }
  return search.size ? `?${search.toString()}` : "";
}

export async function fetchCounterpartyGlobalLedger(
  query: CounterpartyGlobalLedgerQuery = {}
): Promise<CounterpartyGlobalLedgerResponse> {
  const suffix = buildCounterpartyQueryString(query);
  const response = await apiFetch(`/finance-reports/counterparties${suffix}`, {
    cache: "no-store"
  });
  return parseJsonOrThrow<CounterpartyGlobalLedgerResponse>(
    response,
    "读取供应商全局对账总账失败"
  );
}

export async function fetchCounterpartyGlobalDetail(
  counterpartyKey: string
): Promise<CounterpartyGlobalDetailResponse> {
  const search = new URLSearchParams({ counterpartyKey: counterpartyKey.trim() });
  const response = await apiFetch(`/finance-reports/counterparties/detail?${search.toString()}`, {
    cache: "no-store"
  });
  return parseJsonOrThrow<CounterpartyGlobalDetailResponse>(
    response,
    "读取供应商分项目对账明细失败"
  );
}

export async function exportCounterpartyGlobalLedgerExcel(
  query: CounterpartyGlobalLedgerQuery = {}
): Promise<{ fileName: string }> {
  const suffix = buildCounterpartyQueryString(query);
  return downloadReportExcel(
    `/finance-reports/counterparties/export.xlsx${suffix}`,
    "供应商全局对账总账.xlsx",
    "导出供应商全局对账总账失败"
  );
}

export async function fetchProjectsOverviewComparison(
  query: ProjectsOverviewComparisonQuery = {}
): Promise<ProjectsOverviewComparisonResponse> {
  const suffix = buildProjectsOverviewQueryString(query);
  const response = await apiFetch(`/finance-reports/projects-overview${suffix}`, {
    cache: "no-store"
  });
  return parseJsonOrThrow<ProjectsOverviewComparisonResponse>(
    response,
    "读取多项目经营盈亏与现金流对比总表失败"
  );
}

export async function exportProjectsOverviewComparisonExcel(
  query: ProjectsOverviewComparisonQuery = {}
): Promise<{ fileName: string }> {
  const suffix = buildProjectsOverviewQueryString(query);
  return downloadReportExcel(
    `/finance-reports/projects-overview/export.xlsx${suffix}`,
    "多项目经营盈亏与现金流对比总表.xlsx",
    "导出多项目经营对比总表失败"
  );
}

export async function fetchCompaniesMatrixReport(): Promise<CompaniesMatrixResponse> {
  const response = await apiFetch("/finance-reports/companies-matrix", {
    cache: "no-store"
  });
  return parseJsonOrThrow<CompaniesMatrixResponse>(
    response,
    "读取公司主体分账与法人往来矩阵表失败"
  );
}

export async function exportCompaniesMatrixExcel(): Promise<{ fileName: string }> {
  return downloadReportExcel(
    "/finance-reports/companies-matrix/export.xlsx",
    "公司主体分账与法人往来矩阵表.xlsx",
    "导出公司主体分账与法人往来矩阵表失败"
  );
}

export async function fetchCompanyOverheadReport(
  query: CompanyOverheadReportQuery = {}
): Promise<CompanyOverheadReportResponse> {
  const suffix = buildCompanyOverheadQueryString(query);
  const response = await apiFetch(`/finance-reports/company-overhead${suffix}`, {
    cache: "no-store"
  });
  return parseJsonOrThrow<CompanyOverheadReportResponse>(
    response,
    "读取公司日常费用与财务费用总表失败"
  );
}

export async function exportCompanyOverheadExcel(
  query: CompanyOverheadReportQuery = {}
): Promise<{ fileName: string }> {
  const suffix = buildCompanyOverheadQueryString(query);
  return downloadReportExcel(
    `/finance-reports/company-overhead/export.xlsx${suffix}`,
    "公司日常费用与财务费用总表.xlsx",
    "导出公司日常费用与财务费用总表失败"
  );
}
