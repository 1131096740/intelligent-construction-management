<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { formatUnknownApiError } from "../../api/error-message";
import {
  fetchLoanLedgerCompanyTransfers,
  fetchLoanLedgerEmployeeLoans,
  fetchLoanLedgerInbound,
  fetchLoanLedgerOutbound,
  fetchLoanLedgerSummary,
  type LoanLedgerCompanyTransferItem,
  type LoanLedgerCompanyTransferKind,
  type LoanLedgerCompanyTransfersResponse,
  type LoanLedgerEmployeeLoanItem,
  type LoanLedgerEmployeeLoansResponse,
  type LoanLedgerInboundItem,
  type LoanLedgerInboundResponse,
  type LoanLedgerOutboundBorrowerItem,
  type LoanLedgerOutboundByBorrowerResponse,
  type LoanLedgerOutboundByLoanResponse,
  type LoanLedgerOutboundLoanItem,
  type LoanLedgerOutboundView,
  type LoanLedgerSummaryResponse,
  type OutboundLoanEntryMode
} from "../../api/outbound-loan.api";
import { useAuthStore } from "../../auth/auth.store";
import {
  buildUserFormDraftRoutePath,
  type UserFormDraftSummary
} from "../../api/user-form-draft.api";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgFilterBar from "../../components/JgFilterBar.vue";
import JgFormDraftListPanel from "../../components/JgFormDraftListPanel.vue";
import JgLedgerCard from "../../components/JgLedgerCard.vue";
import JgLedgerTable from "../../components/JgLedgerTable.vue";
import JgMobileRecordCard, { type JgMobileRecordFact } from "../../components/JgMobileRecordCard.vue";
import JgPendingHandlerCell from "../../components/JgPendingHandlerCell.vue";
import {
  hasUpcomingApprovalTurn,
  type ApprovalTurnState
} from "../../components/jg-pending-handler.helpers";
import JgResultState from "../../components/JgResultState.vue";
import JgWorkbenchShell from "../../components/JgWorkbenchShell.vue";
import {
  LEDGER_PENDING_HANDLER_COLUMN_TITLE,
  sanitizeLedgerDisplayText
} from "../../lib/ledger-plain-text";
import {
  borrowerKindLabel,
  buildBilateralOffsetCreateRoute,
  buildLoanLedgerTabs,
  buildRepaymentCreateRoute,
  companyTransferStatusTagTheme,
  contributorKindLabel,
  formatLoanLedgerYuan,
  fundingChannelLabel,
  isPositiveYuan,
  normalizeLoanLedgerTab,
  outboundEntryModeLabel,
  outboundStatusTagTheme,
  resolveCompanyTransferDetailRoute,
  resolveLoanLedgerActionPermissions,
  sumLoanLedgerYuan,
  type LoanLedgerTabKey
} from "./loan-ledger.helpers";

const auth = useAuthStore();
const route = useRoute();
const router = useRouter();

const userRoleKeys = computed(() => [
  ...(auth.user?.globalRoleKeys ?? []),
  ...(auth.user?.roleKeys ?? [])
]);
const permissions = computed(() => resolveLoanLedgerActionPermissions(userRoleKeys.value));

function resumeFormDraft(draft: UserFormDraftSummary) {
  void router.push(buildUserFormDraftRoutePath(draft.formKey, draft.id));
}

function normalizeQueryString(raw: unknown): string {
  if (typeof raw === "string") return raw.trim();
  if (Array.isArray(raw) && typeof raw[0] === "string") return raw[0].trim();
  return "";
}

const initialCounterpartyKey = normalizeQueryString(route.query.counterpartyKey);
const initialKeyword = normalizeQueryString(route.query.q);

const activeTab = ref<LoanLedgerTabKey>(
  initialCounterpartyKey ? "outbound" : normalizeLoanLedgerTab(route.query.tab)
);
const summary = ref<LoanLedgerSummaryResponse | null>(null);
const summaryLoading = ref(false);
const summaryError = ref("");

const outboundView = ref<LoanLedgerOutboundView>(
  route.query.view === "by_loan" ? "by_loan" : "by_borrower"
);
const outboundFilters = reactive<{
  keyword: string;
  counterpartyKey: string;
  overdueOnly: boolean;
  onlyOutstanding: boolean;
  entryMode: "" | OutboundLoanEntryMode;
}>({
  keyword: activeTab.value === "outbound" ? initialKeyword : "",
  counterpartyKey: initialCounterpartyKey,
  overdueOnly: route.query.overdueOnly === "1" || route.query.overdueOnly === "true",
  onlyOutstanding: false,
  entryMode: ""
});
const outboundBorrowerData = ref<LoanLedgerOutboundByBorrowerResponse | null>(null);
const outboundLoanData = ref<LoanLedgerOutboundByLoanResponse | null>(null);
const outboundLoading = ref(false);
const outboundError = ref("");
const expandedBorrowerKeys = ref<string[]>([]);

const employeeFilters = reactive({
  keyword: activeTab.value === "employee" ? initialKeyword : "",
  onlyOutstanding: false
});
const employeeData = ref<LoanLedgerEmployeeLoansResponse | null>(null);
const employeeLoading = ref(false);
const employeeError = ref("");

const inboundFilters = reactive({
  keyword: activeTab.value === "inbound" ? initialKeyword : "",
  onlyOutstanding: false
});
const inboundData = ref<LoanLedgerInboundResponse | null>(null);
const inboundLoading = ref(false);
const inboundError = ref("");
const expandedInboundKeys = ref<string[]>([]);

const companyTransferFilters = reactive<{
  keyword: string;
  kind: "" | LoanLedgerCompanyTransferKind;
  onlyOutstanding: boolean;
}>({
  keyword: activeTab.value === "company_transfers" ? initialKeyword : "",
  kind: "",
  onlyOutstanding: false
});
const companyTransferData = ref<LoanLedgerCompanyTransfersResponse | null>(null);
const companyTransferLoading = ref(false);
const companyTransferError = ref("");
const expandedInternalAdvanceKeys = ref<string[]>([]);

const bilateralListExpanded = ref(false);

const ledgerTabs = computed(() => buildLoanLedgerTabs(summary.value));

const entryModeOptions = [
  { label: "全部来源类型", value: "" },
  { label: "审批放款", value: "approval" },
  { label: "补录已出借", value: "backfill" }
];

const transferKindOptions = [
  { label: "全部内部类型", value: "" },
  { label: "公司内部借款", value: "loan" },
  { label: "公司内部还款", value: "repayment" }
];

const hasOutboundFilters = computed(
  () =>
    Boolean(outboundFilters.keyword.trim()) ||
    Boolean(outboundFilters.counterpartyKey.trim()) ||
    outboundFilters.overdueOnly ||
    outboundFilters.onlyOutstanding ||
    Boolean(outboundFilters.entryMode)
);

const outboundCounterpartyLabel = computed(() => {
  const key = outboundFilters.counterpartyKey.trim();
  if (!key) return "";
  const matchedBorrower = outboundBorrowerData.value?.items.find(
    (item) => item.counterpartyKey === key
  );
  if (matchedBorrower?.borrowerName) return matchedBorrower.borrowerName;
  const matchedLoan = outboundLoanData.value?.items.find(
    (item) => item.counterpartyKey === key
  );
  if (matchedLoan?.borrowerName) return matchedLoan.borrowerName;
  const colonIdx = key.indexOf(":");
  if (colonIdx > 0 && colonIdx < key.length - 1) {
    return key.slice(colonIdx + 1);
  }
  return key;
});

const hasEmployeeFilters = computed(
  () => Boolean(employeeFilters.keyword.trim()) || employeeFilters.onlyOutstanding
);

const hasInboundFilters = computed(
  () => Boolean(inboundFilters.keyword.trim()) || inboundFilters.onlyOutstanding
);

const hasCompanyTransferFilters = computed(
  () =>
    Boolean(companyTransferFilters.keyword.trim()) ||
    Boolean(companyTransferFilters.kind) ||
    companyTransferFilters.onlyOutstanding
);

const outboundBorrowerColumns = [
  { colKey: "borrower", title: "借款人", minWidth: 220 },
  { colKey: "totalPrincipalYuan", title: "累计借出", width: 136, align: "right" as const },
  { colKey: "reductions", title: "已收回 / 抵扣 / 核销", minWidth: 230 },
  { colKey: "netRemainingPrincipalYuan", title: "当前净待还", width: 156, align: "right" as const },
  { colKey: "actions", title: "操作", width: 170 }
];

const outboundLoanColumns = [
  { colKey: "code", title: "单号与类型", minWidth: 200 },
  { colKey: "borrower", title: "借款人与项目", minWidth: 190 },
  { colKey: "amount", title: "申请 / 实放", width: 150, align: "right" as const },
  { colKey: "remaining", title: "当前剩余待还", width: 146, align: "right" as const },
  { colKey: "repay", title: "约定归还与逾期", width: 170 },
  { colKey: "currentHandler", title: LEDGER_PENDING_HANDLER_COLUMN_TITLE, minWidth: 160 },
  { colKey: "actions", title: "操作", width: 110, fixed: "right" as const }
];

const employeeLoanColumns = [
  { colKey: "employee", title: "员工与归属", minWidth: 210 },
  { colKey: "fundedAmountYuan", title: "累计放款", width: 132, align: "right" as const },
  { colKey: "settled", title: "报销冲抵 / 退回", minWidth: 190 },
  { colKey: "reservedOffsetAmountYuan", title: "在途报销占用", width: 132, align: "right" as const },
  { colKey: "balanceAmountYuan", title: "当前未清余额", width: 148, align: "right" as const },
  { colKey: "actions", title: "操作", width: 130 }
];

const inboundColumns = [
  { colKey: "contributor", title: "出资方", minWidth: 210 },
  { colKey: "totalPrincipalYuan", title: "累计借入", width: 136, align: "right" as const },
  { colKey: "formal", title: "正式已还 / 占额", minWidth: 180 },
  { colKey: "backfillAndBilateral", title: "补录已还 / 双向互抵", minWidth: 190 },
  { colKey: "netRemainingPrincipalYuan", title: "当前净待还", width: 156, align: "right" as const },
  { colKey: "actions", title: "操作", width: 150 }
];

const companyTransferColumns = [
  { colKey: "code", title: "单号与状态", minWidth: 190 },
  { colKey: "companies", title: "出款公司 → 收款公司", minWidth: 230 },
  { colKey: "amountYuan", title: "单据金额", width: 136, align: "right" as const },
  { colKey: "progress", title: "已收净额 / 在途 / 剩余未还", minWidth: 210, align: "right" as const },
  { colKey: "currentHandler", title: LEDGER_PENDING_HANDLER_COLUMN_TITLE, minWidth: 160 },
  { colKey: "reason", title: "调剂事由", minWidth: 180 },
  { colKey: "actions", title: "操作", width: 120, fixed: "right" as const }
];

const internalCompanyAdvanceColumns = [
  { colKey: "contributor", title: "我方出资公司", minWidth: 210 },
  { colKey: "totalPrincipalYuan", title: "累计垫资", width: 136, align: "right" as const },
  { colKey: "formal", title: "正式已还 / 占额", minWidth: 180 },
  { colKey: "backfill", title: "补录已还", width: 136, align: "right" as const },
  { colKey: "netRemainingPrincipalYuan", title: "当前净待还", width: 156, align: "right" as const },
  { colKey: "actions", title: "操作", width: 150 }
];

const internalCombinedOutstandingYuan = computed(() =>
  sumLoanLedgerYuan([
    summary.value?.companyInternalTransferLoanSummary.netOutstandingBalanceYuan,
    summary.value?.internalCompanyAdvanceSummary?.netRemainingPrincipalYuan
  ])
);

const companyTransferHasResults = computed(
  () =>
    (companyTransferData.value?.items.length ?? 0) > 0 ||
    (companyTransferData.value?.internalCompanyAdvances?.length ?? 0) > 0
);

const outboundCurrentCountText = computed(() => {
  if (outboundView.value === "by_loan") {
    return `${outboundLoanData.value?.items.length ?? 0} 笔出借单`;
  }
  return `${outboundBorrowerData.value?.items.length ?? 0} 位借款人`;
});

const currentTabCountText = computed(() => {
  if (activeTab.value === "outbound") return outboundCurrentCountText.value;
  if (activeTab.value === "employee") return `${employeeData.value?.items.length ?? 0} 个暂支账户`;
  if (activeTab.value === "inbound") return `${inboundData.value?.items.length ?? 0} 位出资方`;
  const transferCount = companyTransferData.value?.items.length ?? 0;
  const internalAdvanceCount = companyTransferData.value?.internalCompanyAdvances?.length ?? 0;
  return internalAdvanceCount > 0
    ? `${transferCount} 笔内部互转 · ${internalAdvanceCount} 家内部公司垫资`
    : `${transferCount} 笔内部互转`;
});

const outboundHasResults = computed(() =>
  outboundView.value === "by_loan"
    ? (outboundLoanData.value?.items.length ?? 0) > 0
    : (outboundBorrowerData.value?.items.length ?? 0) > 0
);

let summaryReqId = 0;
let outboundReqId = 0;
let employeeReqId = 0;
let inboundReqId = 0;
let companyTransferReqId = 0;

async function loadSummary() {
  const reqId = ++summaryReqId;
  summaryLoading.value = true;
  summaryError.value = "";
  try {
    const res = await fetchLoanLedgerSummary();
    if (reqId !== summaryReqId) return;
    summary.value = res;
  } catch (failure) {
    if (reqId !== summaryReqId) return;
    summaryError.value = formatUnknownApiError(failure, "统一借款总台账汇总读取失败");
  } finally {
    if (reqId === summaryReqId) summaryLoading.value = false;
  }
}

async function loadOutbound() {
  const reqId = ++outboundReqId;
  outboundLoading.value = true;
  outboundError.value = "";
  try {
    if (outboundView.value === "by_loan") {
      const res = await fetchLoanLedgerOutbound({
        view: "by_loan",
        keyword: outboundFilters.keyword.trim() || undefined,
        counterpartyKey: outboundFilters.counterpartyKey.trim() || undefined,
        overdueOnly: outboundFilters.overdueOnly || undefined,
        onlyOutstanding: outboundFilters.onlyOutstanding || undefined,
        entryMode: outboundFilters.entryMode || undefined
      });
      if (reqId !== outboundReqId) return;
      outboundLoanData.value = res;
    } else {
      const res = await fetchLoanLedgerOutbound({
        view: "by_borrower",
        keyword: outboundFilters.keyword.trim() || undefined,
        counterpartyKey: outboundFilters.counterpartyKey.trim() || undefined,
        overdueOnly: outboundFilters.overdueOnly || undefined,
        onlyOutstanding: outboundFilters.onlyOutstanding || undefined
      });
      if (reqId !== outboundReqId) return;
      outboundBorrowerData.value = res;
    }
  } catch (failure) {
    if (reqId !== outboundReqId) return;
    outboundError.value = formatUnknownApiError(failure, "对外出借台账读取失败");
  } finally {
    if (reqId === outboundReqId) outboundLoading.value = false;
  }
}

async function loadEmployeeLoans() {
  const reqId = ++employeeReqId;
  employeeLoading.value = true;
  employeeError.value = "";
  try {
    const res = await fetchLoanLedgerEmployeeLoans({
      keyword: employeeFilters.keyword.trim() || undefined,
      onlyOutstanding: employeeFilters.onlyOutstanding || undefined
    });
    if (reqId !== employeeReqId) return;
    employeeData.value = res;
  } catch (failure) {
    if (reqId !== employeeReqId) return;
    employeeError.value = formatUnknownApiError(failure, "员工暂支台账读取失败");
  } finally {
    if (reqId === employeeReqId) employeeLoading.value = false;
  }
}

async function loadInbound() {
  const reqId = ++inboundReqId;
  inboundLoading.value = true;
  inboundError.value = "";
  try {
    const res = await fetchLoanLedgerInbound({
      keyword: inboundFilters.keyword.trim() || undefined,
      onlyOutstanding: inboundFilters.onlyOutstanding || undefined
    });
    if (reqId !== inboundReqId) return;
    inboundData.value = res;
  } catch (failure) {
    if (reqId !== inboundReqId) return;
    inboundError.value = formatUnknownApiError(failure, "外部垫资借入台账读取失败");
  } finally {
    if (reqId === inboundReqId) inboundLoading.value = false;
  }
}

async function loadCompanyTransfers() {
  const reqId = ++companyTransferReqId;
  companyTransferLoading.value = true;
  companyTransferError.value = "";
  try {
    const res = await fetchLoanLedgerCompanyTransfers({
      keyword: companyTransferFilters.keyword.trim() || undefined,
      kind: companyTransferFilters.kind || undefined,
      onlyOutstanding: companyTransferFilters.onlyOutstanding || undefined
    });
    if (reqId !== companyTransferReqId) return;
    companyTransferData.value = res;
  } catch (failure) {
    if (reqId !== companyTransferReqId) return;
    companyTransferError.value = formatUnknownApiError(failure, "公司内部互转借款台账读取失败");
  } finally {
    if (reqId === companyTransferReqId) companyTransferLoading.value = false;
  }
}

function loadActiveTabData() {
  if (activeTab.value === "outbound") {
    void loadOutbound();
  } else if (activeTab.value === "employee") {
    void loadEmployeeLoans();
  } else if (activeTab.value === "inbound") {
    void loadInbound();
  } else {
    void loadCompanyTransfers();
  }
}

function handleTabChange(next: string) {
  const normalized = normalizeLoanLedgerTab(next);
  activeTab.value = normalized;
  void router.replace({
    query: {
      ...route.query,
      tab: normalized
    }
  });
  loadActiveTabData();
}

function focusOverdueOutbound() {
  activeTab.value = "outbound";
  outboundFilters.overdueOnly = true;
  void router.replace({
    query: {
      ...route.query,
      tab: "outbound",
      overdueOnly: "1"
    }
  });
  void loadOutbound();
}

function stripQueryKeysFromRoute(keys: readonly string[]) {
  const hasAny = keys.some((key) => normalizeQueryString(route.query[key]));
  if (!hasAny) return;
  const nextQuery = { ...route.query };
  for (const key of keys) {
    delete nextQuery[key];
  }
  if (nextQuery.tab && normalizeLoanLedgerTab(nextQuery.tab) !== activeTab.value) {
    nextQuery.tab = activeTab.value;
  }
  void router.replace({ query: nextQuery });
}

function activeKeywordFilter(): { keyword: string } {
  if (activeTab.value === "outbound") return outboundFilters;
  if (activeTab.value === "employee") return employeeFilters;
  if (activeTab.value === "inbound") return inboundFilters;
  return companyTransferFilters;
}

function clearOutboundCounterpartyFilter() {
  outboundFilters.counterpartyKey = "";
  stripQueryKeysFromRoute(["counterpartyKey"]);
  void loadOutbound();
}

function resetOutboundFilters() {
  outboundFilters.keyword = "";
  outboundFilters.counterpartyKey = "";
  outboundFilters.overdueOnly = false;
  outboundFilters.onlyOutstanding = false;
  outboundFilters.entryMode = "";
  stripQueryKeysFromRoute(["counterpartyKey", "q"]);
  void loadOutbound();
}

function resetEmployeeFilters() {
  employeeFilters.keyword = "";
  employeeFilters.onlyOutstanding = false;
  stripQueryKeysFromRoute(["q"]);
  void loadEmployeeLoans();
}

function resetInboundFilters() {
  inboundFilters.keyword = "";
  inboundFilters.onlyOutstanding = false;
  stripQueryKeysFromRoute(["q"]);
  void loadInbound();
}

function resetCompanyTransferFilters() {
  companyTransferFilters.keyword = "";
  companyTransferFilters.kind = "";
  companyTransferFilters.onlyOutstanding = false;
  stripQueryKeysFromRoute(["q"]);
  void loadCompanyTransfers();
}

function toggleBorrowerExpand(counterpartyKey: string) {
  if (expandedBorrowerKeys.value.includes(counterpartyKey)) {
    expandedBorrowerKeys.value = expandedBorrowerKeys.value.filter((k) => k !== counterpartyKey);
  } else {
    expandedBorrowerKeys.value = [...expandedBorrowerKeys.value, counterpartyKey];
  }
}

function toggleInboundExpand(contributorKey: string) {
  if (expandedInboundKeys.value.includes(contributorKey)) {
    expandedInboundKeys.value = expandedInboundKeys.value.filter((k) => k !== contributorKey);
  } else {
    expandedInboundKeys.value = [...expandedInboundKeys.value, contributorKey];
  }
}

function toggleInternalAdvanceExpand(contributorKey: string) {
  if (expandedInternalAdvanceKeys.value.includes(contributorKey)) {
    expandedInternalAdvanceKeys.value = expandedInternalAdvanceKeys.value.filter(
      (k) => k !== contributorKey
    );
  } else {
    expandedInternalAdvanceKeys.value = [...expandedInternalAdvanceKeys.value, contributorKey];
  }
}

function goTo(path: string) {
  void router.push(path);
}

function hasLoanPendingHandler(row: {
  currentHandlerNames?: string[];
  currentHandlerSubtitle?: string | null;
  myApprovalTurnState?: ApprovalTurnState | null;
}): boolean {
  return Boolean(
    hasUpcomingApprovalTurn(row) ||
      (row.currentHandlerNames ?? []).some((name) => Boolean(name && name.trim())) ||
      row.currentHandlerSubtitle?.trim()
  );
}

function mobileOutboundBorrowerFacts(row: LoanLedgerOutboundBorrowerItem): JgMobileRecordFact[] {
  const facts: JgMobileRecordFact[] = [
    { key: "totalPrincipal", label: "累计借出", amount: row.totalPrincipalYuan },
    { key: "repayment", label: "直接收回", amount: row.totalConfirmedRepaymentYuan },
    { key: "contractOffset", label: "合同抵扣", amount: row.totalConfirmedContractOffsetYuan },
    { key: "bilateralOffset", label: "双向互抵", amount: row.totalConfirmedBilateralOffsetYuan }
  ];
  if (isPositiveYuan(row.totalConfirmedWriteOffYuan)) {
    facts.push({ key: "writeOff", label: "坏账核销", amount: row.totalConfirmedWriteOffYuan });
  }
  if (row.isOverdue) {
    facts.push({ key: "overdueAmount", label: "逾期金额", amount: row.overdueAmountYuan, amountTone: "risk" });
  }
  if (isPositiveYuan(row.excessReceivedYuan)) {
    facts.push({ key: "excessReceived", label: "超收待核对", amount: row.excessReceivedYuan });
  }
  return facts;
}

function mobileOutboundLoanFacts(row: LoanLedgerOutboundLoanItem): JgMobileRecordFact[] {
  const facts: JgMobileRecordFact[] = [
    { key: "project", label: "所属项目", value: row.projectName || "公司层面", fullWidth: true },
    { key: "amount", label: "申请总额", amount: row.amountYuan },
    { key: "principal", label: "实放本金", amount: row.confirmedPrincipalYuan },
    {
      key: "expectedRepayOn",
      label: "约定归还日",
      value: row.expectedRepayOn || "未约定归还日",
      mono: Boolean(row.expectedRepayOn)
    }
  ];
  if (isPositiveYuan(row.confirmedWriteOffYuan)) {
    facts.push({ key: "writeOff", label: "已核销", amount: row.confirmedWriteOffYuan });
  }
  return facts;
}

function mobileEmployeeLoanFacts(row: LoanLedgerEmployeeLoanItem): JgMobileRecordFact[] {
  const facts: JgMobileRecordFact[] = [
    { key: "project", label: "所属项目", value: row.projectName || "无项目（通用备用金）", fullWidth: true },
    { key: "funded", label: "累计放款", amount: row.fundedAmountYuan },
    { key: "offset", label: "报销冲抵", amount: row.offsetAmountYuan },
    { key: "repaid", label: "退回余款", amount: row.repaidAmountYuan },
    { key: "reserved", label: "在途报销占用", amount: row.reservedOffsetAmountYuan }
  ];
  if (row.expectedClearanceOn) {
    facts.push({ key: "expectedClearanceOn", label: "约定清账日", value: row.expectedClearanceOn, mono: true });
  }
  return facts;
}

function mobileInboundFacts(row: LoanLedgerInboundItem): JgMobileRecordFact[] {
  const facts: JgMobileRecordFact[] = [
    { key: "totalPrincipal", label: "累计借入", amount: row.totalPrincipalYuan },
    { key: "formalPaid", label: "正式已还", amount: row.totalFormalPaidYuan },
    { key: "formalReserved", label: "在途占额", amount: row.totalFormalReservedYuan },
    { key: "backfill", label: "补录已还", amount: row.totalBackfillRepaidYuan },
    { key: "bilateral", label: "双向互抵", amount: row.totalBilateralOffsetYuan }
  ];
  if (isPositiveYuan(row.excessRepaidYuan)) {
    facts.push({ key: "excessRepaid", label: "超还待核对", amount: row.excessRepaidYuan });
  }
  return facts;
}

function mobileCompanyTransferFacts(row: LoanLedgerCompanyTransferItem): JgMobileRecordFact[] {
  const facts: JgMobileRecordFact[] = [
    {
      key: "projects",
      label: "往来项目",
      value: `${row.sourceProjectName} → ${row.destinationProjectName}`,
      fullWidth: true
    },
    { key: "netReceived", label: "实收净额", amount: row.netReceivedYuan }
  ];
  if (isPositiveYuan(row.inTransitYuan)) {
    facts.push({ key: "inTransit", label: "在途调剂", amount: row.inTransitYuan });
  }
  if (row.kind === "loan" && row.remainingLoanYuan !== null) {
    facts.push({ key: "repaid", label: "已还金额", amount: row.repaidAgainstLoanYuan });
    facts.push({ key: "remaining", label: "剩余未还", amount: row.remainingLoanYuan });
  }
  if (row.originalTransferCode) {
    facts.push({ key: "originalCode", label: "归还原单", value: row.originalTransferCode, mono: true });
  }
  return facts;
}

function mobileInternalAdvanceFacts(row: LoanLedgerInboundItem): JgMobileRecordFact[] {
  return [
    { key: "totalPrincipal", label: "累计垫资", amount: row.totalPrincipalYuan },
    { key: "formalPaid", label: "正式已还", amount: row.totalFormalPaidYuan },
    { key: "formalReserved", label: "在途占额", amount: row.totalFormalReservedYuan },
    { key: "backfill", label: "补录已还", amount: row.totalBackfillRepaidYuan }
  ];
}

watch(outboundView, () => {
  expandedBorrowerKeys.value = [];
  if (activeTab.value === "outbound") {
    void loadOutbound();
  }
});

watch(
  () => route.query.tab,
  (raw) => {
    const normalized = normalizeLoanLedgerTab(raw);
    if (normalized !== activeTab.value) {
      activeTab.value = normalized;
      loadActiveTabData();
    }
  }
);

watch(
  () => route.query.counterpartyKey,
  (raw) => {
    const nextKey = normalizeQueryString(raw);
    if (nextKey === outboundFilters.counterpartyKey) return;
    outboundFilters.counterpartyKey = nextKey;
    if (nextKey) {
      activeTab.value = "outbound";
      void loadOutbound();
    } else if (activeTab.value === "outbound") {
      void loadOutbound();
    }
  }
);

watch(
  () => route.query.q,
  (raw) => {
    const nextKeyword = normalizeQueryString(raw);
    const target = activeKeywordFilter();
    if (nextKeyword === target.keyword) return;
    target.keyword = nextKeyword;
    loadActiveTabData();
  }
);

onMounted(() => {
  void loadSummary();
  loadActiveTabData();
});
</script>

<template>
  <JgWorkbenchShell
    title="借款总台账"
    subtitle="统一汇总对外出借、员工暂支备用金、外部垫资借入，并与公司内部互转借款严格隔离核算。"
    skeleton="ledger"
  >
    <template #actions>
      <t-space
        v-if="!permissions.isReadOnly"
        size="small"
        break-line
      >
        <t-button
          v-if="permissions.canCreateApprovalLoan"
          theme="primary"
          @click="goTo('/借款总台账/对外出借/新建')"
        >
          发起对外出借
        </t-button>
        <t-button
          v-if="permissions.canCreateBackfillLoan"
          variant="outline"
          @click="goTo('/借款总台账/补录已出借/新建')"
        >
          补录已出借
        </t-button>
        <t-button
          v-if="permissions.canCreateRepayment"
          variant="outline"
          @click="goTo('/借款总台账/收回本金/新建')"
        >
          登记收回本金
        </t-button>
        <t-button
          v-if="permissions.canCreateBilateralOffset"
          variant="outline"
          @click="goTo('/借款总台账/双向互抵/新建')"
        >
          发起双向互抵
        </t-button>
      </t-space>
      <t-tag
        v-else
        theme="default"
        variant="light"
      >
        只读查账视图
      </t-tag>
    </template>

    <template #summary>
      <section
        class="loan-ledger__summary-section"
        aria-label="借贷总额汇总"
      >
        <t-alert
          v-if="summaryError"
          theme="error"
          :message="summaryError"
        >
          <template #operation>
            <t-button
              variant="text"
              size="small"
              @click="loadSummary"
            >
              重新加载
            </t-button>
          </template>
        </t-alert>

        <div class="loan-ledger__kpi-grid">
          <article
            class="loan-ledger__kpi-card loan-ledger__kpi-card--receivable"
            aria-label="应收借款总额"
          >
            <div class="loan-ledger__kpi-head">
              <span class="loan-ledger__kpi-label">应收借款总额（别人与员工欠我们）</span>
              <t-tag
                theme="primary"
                variant="light"
                size="small"
              >
                对外债权
              </t-tag>
            </div>
            <strong class="loan-ledger__kpi-amount jg-money">
              {{ summaryLoading && !summary ? "读取中…" : formatLoanLedgerYuan(summary?.receivableTotalYuan) }}
            </strong>
            <div class="loan-ledger__kpi-breakdown">
              <div class="loan-ledger__kpi-sub-item">
                <span>对外出借净待还（{{ summary?.outboundOutstandingBorrowerCount ?? 0 }} 位）</span>
                <strong class="jg-money">{{ formatLoanLedgerYuan(summary?.outboundLoanNetRemainingYuan) }}</strong>
              </div>
              <div class="loan-ledger__kpi-sub-item">
                <span>员工暂支未清余额（{{ summary?.employeeLoanOutstandingCount ?? 0 }} 户）</span>
                <strong class="jg-money">{{ formatLoanLedgerYuan(summary?.employeeLoanBalanceYuan) }}</strong>
              </div>
            </div>
            <div
              v-if="summary && (summary.overdueCount > 0 || summary.overdueOriginCount > 0)"
              class="loan-ledger__kpi-alert-row"
            >
              <t-tag
                theme="danger"
                variant="light"
                size="small"
              >
                已逾期 {{ summary.overdueCount }} 笔 · 逾期金额 {{ formatLoanLedgerYuan(summary.overdueAmountYuan) }}
              </t-tag>
              <t-button
                variant="text"
                theme="danger"
                size="small"
                @click="focusOverdueOutbound"
              >
                查看逾期明细
              </t-button>
            </div>
            <p
              v-if="summary && isPositiveYuan(summary.outboundExcessReceivedYuan)"
              class="loan-ledger__kpi-note"
            >
              另含对外出借超收/待核对差额 {{ formatLoanLedgerYuan(summary.outboundExcessReceivedYuan) }}（后续补录或新出借将自动优先抵扣）。
            </p>
          </article>

          <article
            class="loan-ledger__kpi-card loan-ledger__kpi-card--payable"
            aria-label="应付借入总额"
          >
            <div class="loan-ledger__kpi-head">
              <span class="loan-ledger__kpi-label">应付借入总额（外部垫资与借款）</span>
              <t-tag
                theme="warning"
                variant="light"
                size="small"
              >
                对外债务
              </t-tag>
            </div>
            <strong class="loan-ledger__kpi-amount jg-money">
              {{ summaryLoading && !summary ? "读取中…" : formatLoanLedgerYuan(summary?.payableTotalYuan) }}
            </strong>
            <div class="loan-ledger__kpi-breakdown">
              <div class="loan-ledger__kpi-sub-item">
                <span>外部垫资借入净待还（{{ summary?.inboundOutstandingContributorCount ?? 0 }} 位）</span>
                <strong class="jg-money">{{ formatLoanLedgerYuan(summary?.inboundAdvanceNetRemainingYuan) }}</strong>
              </div>
              <div class="loan-ledger__kpi-sub-item">
                <span>在途归还占额 / 可抵扣申请</span>
                <strong class="jg-money">
                  {{ formatLoanLedgerYuan(summary?.inboundFormalReservedYuan) }} / {{ formatLoanLedgerYuan(summary?.inboundAvailableForOffsetYuan) }}
                </strong>
              </div>
            </div>
            <div
              v-if="summary && isPositiveYuan(summary.inboundExcessRepaidYuan)"
              class="loan-ledger__kpi-alert-row"
            >
              <t-tag
                theme="warning"
                variant="light"
                size="small"
              >
                含超还待核对差额 {{ formatLoanLedgerYuan(summary.inboundExcessRepaidYuan) }}
              </t-tag>
            </div>
            <p class="loan-ledger__kpi-note">
              严格按外部借入口径汇总，绝不与上方对外出借或下方公司内部互转混算。
            </p>
          </article>

          <article
            class="loan-ledger__kpi-card loan-ledger__kpi-card--internal"
            aria-label="公司内部互转借款隔离统计"
          >
            <div class="loan-ledger__kpi-head">
              <span class="loan-ledger__kpi-label">公司内部互转与垫资未还余额</span>
              <t-tag
                theme="default"
                variant="light"
                size="small"
              >
                内部隔离
              </t-tag>
            </div>
            <strong class="loan-ledger__kpi-amount jg-money">
              {{
                summaryLoading && !summary
                  ? "读取中…"
                  : formatLoanLedgerYuan(internalCombinedOutstandingYuan)
              }}
            </strong>
            <div class="loan-ledger__kpi-breakdown">
              <div class="loan-ledger__kpi-sub-item">
                <span>
                  内部互转未还（{{ summary?.companyInternalTransferLoanSummary.outstandingLoanCount ?? 0 }} 笔 · 在途 {{ formatLoanLedgerYuan(summary?.companyInternalTransferLoanSummary.inTransitYuan) }}）
                </span>
                <strong class="jg-money">
                  {{ formatLoanLedgerYuan(summary?.companyInternalTransferLoanSummary.netOutstandingBalanceYuan) }}
                </strong>
              </div>
              <div class="loan-ledger__kpi-sub-item">
                <span>
                  内部公司垫资未还（{{ summary?.internalCompanyAdvanceSummary?.outstandingContributorCount ?? 0 }} 家）
                </span>
                <strong class="jg-money">
                  {{ formatLoanLedgerYuan(summary?.internalCompanyAdvanceSummary?.netRemainingPrincipalYuan) }}
                </strong>
              </div>
            </div>
            <p class="loan-ledger__kpi-note">
              公司内部跨账户往来，不计入上方对外应收/应付总额。
            </p>
          </article>
        </div>

        <t-alert
          v-if="summary && summary.bilateralMatchCount > 0"
          theme="warning"
          class="loan-ledger__bilateral-alert"
        >
          <template #message>
            <div class="loan-ledger__bilateral-body">
              <div class="loan-ledger__bilateral-header">
                <strong>
                  双向往来提醒：当前有 {{ summary.bilateralMatchCount }} 位往来对象同时存在「对外出借」与「外部垫资借入」未清余额（默认严格独立，不静默自动冲抵）
                </strong>
                <t-space
                  size="small"
                  break-line
                >
                  <t-button
                    variant="text"
                    size="small"
                    @click="bilateralListExpanded = !bilateralListExpanded"
                  >
                    {{ bilateralListExpanded ? "收起对象明细" : "查看双向对象明细" }}
                  </t-button>
                  <t-button
                    v-if="permissions.canCreateBilateralOffset"
                    theme="primary"
                    size="small"
                    @click="goTo('/借款总台账/双向互抵/新建')"
                  >
                    一键发起双向互抵
                  </t-button>
                </t-space>
              </div>
              <div
                v-if="bilateralListExpanded || summary.bilateralMatches.length <= 3"
                class="loan-ledger__bilateral-list"
              >
                <div
                  v-for="match in summary.bilateralMatches"
                  :key="match.counterpartyKey"
                  class="loan-ledger__bilateral-item"
                >
                  <div class="loan-ledger__bilateral-item-info">
                    <strong>{{ match.counterpartyName }}</strong>
                    <t-tag
                      size="small"
                      variant="light"
                      theme="default"
                    >
                      {{ borrowerKindLabel(match.counterpartyKind) }}
                    </t-tag>
                    <span class="loan-ledger__muted">
                      对方欠我们 <strong class="jg-money">{{ formatLoanLedgerYuan(match.outboundNetRemainingYuan) }}</strong>
                      · 我们欠对方 <strong class="jg-money">{{ formatLoanLedgerYuan(match.inboundNetRemainingYuan) }}</strong>
                      · {{ match.netDiffDirectionLabel }} <strong class="jg-money">{{ formatLoanLedgerYuan(match.referenceNetDiffYuan) }}</strong>
                      · 本次可互抵上限 <strong class="jg-money">{{ formatLoanLedgerYuan(match.maxBilateralOffsetYuan) }}</strong>
                    </span>
                  </div>
                  <t-button
                    v-if="permissions.canCreateBilateralOffset && match.canCreateBilateralOffset"
                    variant="outline"
                    size="small"
                    @click="goTo(buildBilateralOffsetCreateRoute(match.counterpartyKey))"
                  >
                    去双向互抵
                  </t-button>
                </div>
              </div>
            </div>
          </template>
        </t-alert>
      </section>
    </template>

    <div class="loan-ledger__draft-panels">
      <JgFormDraftListPanel
        v-if="permissions.canCreateApprovalLoan"
        form-key="outbound_loan"
        title="我的对外出借草稿"
        @resume="resumeFormDraft"
      />
      <JgFormDraftListPanel
        v-if="permissions.canCreateBackfillLoan"
        form-key="outbound_loan_backfill"
        title="我的补录已出借草稿"
        @resume="resumeFormDraft"
      />
      <JgFormDraftListPanel
        v-if="permissions.canCreateRepayment"
        form-key="outbound_loan_repayment"
        title="我的收回本金草稿"
        @resume="resumeFormDraft"
      />
      <JgFormDraftListPanel
        v-if="permissions.canCreateBilateralOffset"
        form-key="loan_bilateral_offset"
        title="我的双向互抵草稿"
        @resume="resumeFormDraft"
      />
    </div>

    <JgLedgerCard
      :tabs="ledgerTabs"
      :active-tab="activeTab"
      :count-text="currentTabCountText"
      aria-label="统一借款总台账明细"
      @tab-change="handleTabChange"
    >
      <template #toolbar>
        <!-- Tab 1: 别人欠我们（对外出借） -->
        <JgFilterBar
          v-if="activeTab === 'outbound'"
          v-model:keyword="outboundFilters.keyword"
          filter-mode="server"
          keyword-placeholder="搜索借款人、单号、项目或事由"
          keyword-aria-label="搜索对外出借"
          :has-active-filters="hasOutboundFilters"
          :loading="outboundLoading"
          show-search-button
          @search="loadOutbound"
          @reset="resetOutboundFilters"
        >
          <t-radio-group
            v-model="outboundView"
            variant="default-filled"
            size="medium"
          >
            <t-radio-button value="by_borrower">
              按借款人汇总
            </t-radio-button>
            <t-radio-button value="by_loan">
              按单据明细
            </t-radio-button>
          </t-radio-group>
          <t-select
            v-if="outboundView === 'by_loan'"
            v-model="outboundFilters.entryMode"
            :options="entryModeOptions"
            class="loan-ledger__filter-select"
            aria-label="筛选来源类型"
            @change="loadOutbound"
          />
          <div class="loan-ledger__filter-check">
            <t-checkbox
              v-model="outboundFilters.overdueOnly"
              @change="loadOutbound"
            >
              仅看已逾期
            </t-checkbox>
          </div>
          <div class="loan-ledger__filter-check">
            <t-checkbox
              v-model="outboundFilters.onlyOutstanding"
              @change="loadOutbound"
            >
              仅看未还清
            </t-checkbox>
          </div>
          <t-tag
            v-if="outboundFilters.counterpartyKey"
            theme="primary"
            variant="light"
            closable
            @close="clearOutboundCounterpartyFilter"
          >
            定位借款人：{{ outboundCounterpartyLabel }}
          </t-tag>
        </JgFilterBar>

        <!-- Tab 2: 员工欠我们（暂支备用金） -->
        <JgFilterBar
          v-else-if="activeTab === 'employee'"
          v-model:keyword="employeeFilters.keyword"
          filter-mode="server"
          keyword-placeholder="搜索员工姓名、项目或暂支单号"
          keyword-aria-label="搜索员工暂支备用金"
          :has-active-filters="hasEmployeeFilters"
          :loading="employeeLoading"
          show-search-button
          @search="loadEmployeeLoans"
          @reset="resetEmployeeFilters"
        >
          <div class="loan-ledger__filter-check">
            <t-checkbox
              v-model="employeeFilters.onlyOutstanding"
              @change="loadEmployeeLoans"
            >
              仅看未清余额
            </t-checkbox>
          </div>
        </JgFilterBar>

        <!-- Tab 3: 我们欠别人（外部垫资借入） -->
        <JgFilterBar
          v-else-if="activeTab === 'inbound'"
          v-model:keyword="inboundFilters.keyword"
          filter-mode="server"
          keyword-placeholder="搜索出资方名称、项目或垫资单号"
          keyword-aria-label="搜索外部垫资借入"
          :has-active-filters="hasInboundFilters"
          :loading="inboundLoading"
          show-search-button
          @search="loadInbound"
          @reset="resetInboundFilters"
        >
          <div class="loan-ledger__filter-check">
            <t-checkbox
              v-model="inboundFilters.onlyOutstanding"
              @change="loadInbound"
            >
              仅看未还清
            </t-checkbox>
          </div>
          <template #actions>
            <t-space
              v-if="!permissions.isReadOnly || permissions.canOpenFundAccounts"
              size="small"
              break-line
            >
              <t-button
                v-if="permissions.canCreateInboundAdvance"
                theme="primary"
                size="small"
                @click="goTo('/资金账户/垫资借款/新建')"
              >
                登记垫资与借款
              </t-button>
              <t-button
                v-if="permissions.canCreatePrincipalBackfill"
                variant="outline"
                size="small"
                @click="goTo('/资金账户/已归还本金补录/新建')"
              >
                补录已归还本金
              </t-button>
              <t-button
                v-if="permissions.canOpenFundAccounts"
                variant="outline"
                size="small"
                @click="goTo('/资金账户?tab=principal-returns')"
              >
                资金账户与归还申请
              </t-button>
            </t-space>
          </template>
        </JgFilterBar>

        <!-- Tab 4: 公司内部互转借款 -->
        <JgFilterBar
          v-else
          v-model:keyword="companyTransferFilters.keyword"
          filter-mode="server"
          keyword-placeholder="搜索互转单号、公司名称、项目或事由"
          keyword-aria-label="搜索公司内部互转借款"
          :has-active-filters="hasCompanyTransferFilters"
          :loading="companyTransferLoading"
          show-search-button
          @search="loadCompanyTransfers"
          @reset="resetCompanyTransferFilters"
        >
          <t-select
            v-model="companyTransferFilters.kind"
            :options="transferKindOptions"
            class="loan-ledger__filter-select"
            aria-label="筛选内部互转类型"
            @change="loadCompanyTransfers"
          />
          <div class="loan-ledger__filter-check">
            <t-checkbox
              v-model="companyTransferFilters.onlyOutstanding"
              @change="loadCompanyTransfers"
            >
              仅看未还清借款
            </t-checkbox>
          </div>
          <template #actions>
            <t-button
              variant="outline"
              size="small"
              @click="goTo('/公司互转台账')"
            >
              前往公司互转台账
            </t-button>
          </template>
        </JgFilterBar>
      </template>

      <template #banners>
        <t-alert
          v-if="activeTab === 'company_transfers'"
          theme="info"
          :message="companyTransferData?.isolationNotice || '公司内部跨账户往来，不计入上方对外应收/应付总额。'"
        />

        <div
          v-if="activeTab === 'outbound' && outboundView === 'by_borrower' && outboundBorrowerData"
          class="loan-ledger__tab-totals"
        >
          <span>累计借出 <strong class="jg-money">{{ formatLoanLedgerYuan(outboundBorrowerData.totals.totalPrincipalYuan) }}</strong></span>
          <span>直接收回 <strong class="jg-money">{{ formatLoanLedgerYuan(outboundBorrowerData.totals.totalConfirmedRepaymentYuan) }}</strong></span>
          <span>合同抵扣 <strong class="jg-money">{{ formatLoanLedgerYuan(outboundBorrowerData.totals.totalConfirmedContractOffsetYuan) }}</strong></span>
          <span>双向互抵 <strong class="jg-money">{{ formatLoanLedgerYuan(outboundBorrowerData.totals.totalConfirmedBilateralOffsetYuan) }}</strong></span>
          <span>坏账核销 <strong class="jg-money">{{ formatLoanLedgerYuan(outboundBorrowerData.totals.totalConfirmedWriteOffYuan) }}</strong></span>
          <span>当前净待还 <strong class="jg-money">{{ formatLoanLedgerYuan(outboundBorrowerData.totals.netRemainingPrincipalYuan) }}</strong></span>
          <span
            v-if="outboundBorrowerData.totals.overdueCount > 0"
            class="jg-money--risk"
          >
            逾期 {{ outboundBorrowerData.totals.overdueCount }} 笔 / {{ formatLoanLedgerYuan(outboundBorrowerData.totals.overdueAmountYuan) }}
          </span>
        </div>

        <div
          v-else-if="activeTab === 'outbound' && outboundView === 'by_loan' && outboundLoanData"
          class="loan-ledger__tab-totals"
        >
          <span>申请总额 <strong class="jg-money">{{ formatLoanLedgerYuan(outboundLoanData.totals.totalLoanAmountYuan) }}</strong></span>
          <span>有效实放本金 <strong class="jg-money">{{ formatLoanLedgerYuan(outboundLoanData.totals.totalPrincipalYuan) }}</strong></span>
          <span>累计减债 <strong class="jg-money">{{ formatLoanLedgerYuan(outboundLoanData.totals.totalAllocatedReductionYuan) }}</strong></span>
          <span>坏账核销 <strong class="jg-money">{{ formatLoanLedgerYuan(outboundLoanData.totals.totalConfirmedWriteOffYuan) }}</strong></span>
          <span>当前剩余待还 <strong class="jg-money">{{ formatLoanLedgerYuan(outboundLoanData.totals.netRemainingPrincipalYuan) }}</strong></span>
        </div>

        <div
          v-else-if="activeTab === 'employee' && employeeData"
          class="loan-ledger__tab-totals"
        >
          <span>累计放款 <strong class="jg-money">{{ formatLoanLedgerYuan(employeeData.totals.totalFundedYuan) }}</strong></span>
          <span>报销已冲抵 <strong class="jg-money">{{ formatLoanLedgerYuan(employeeData.totals.totalOffsetYuan) }}</strong></span>
          <span>已退回余款 <strong class="jg-money">{{ formatLoanLedgerYuan(employeeData.totals.totalRepaidYuan) }}</strong></span>
          <span>在途报销占用 <strong class="jg-money">{{ formatLoanLedgerYuan(employeeData.totals.totalReservedOffsetYuan) }}</strong></span>
          <span>当前未清余额 <strong class="jg-money">{{ formatLoanLedgerYuan(employeeData.totals.totalBalanceYuan) }}</strong></span>
        </div>

        <div
          v-else-if="activeTab === 'inbound' && inboundData"
          class="loan-ledger__tab-totals"
        >
          <span>累计借入 <strong class="jg-money">{{ formatLoanLedgerYuan(inboundData.totals.totalPrincipalYuan) }}</strong></span>
          <span>正式已还 <strong class="jg-money">{{ formatLoanLedgerYuan(inboundData.totals.totalFormalPaidYuan) }}</strong></span>
          <span>补录已还 <strong class="jg-money">{{ formatLoanLedgerYuan(inboundData.totals.totalBackfillRepaidYuan) }}</strong></span>
          <span>双向互抵 <strong class="jg-money">{{ formatLoanLedgerYuan(inboundData.totals.totalBilateralOffsetYuan) }}</strong></span>
          <span>当前净待还 <strong class="jg-money">{{ formatLoanLedgerYuan(inboundData.totals.netRemainingPrincipalYuan) }}</strong></span>
          <span
            v-if="isPositiveYuan(inboundData.totals.excessRepaidYuan)"
            class="loan-ledger__warning-text"
          >
            超还待核对差额 {{ formatLoanLedgerYuan(inboundData.totals.excessRepaidYuan) }}
          </span>
        </div>

        <div
          v-else-if="activeTab === 'company_transfers' && companyTransferData"
          class="loan-ledger__tab-totals"
        >
          <span>内部累计借出 <strong class="jg-money">{{ formatLoanLedgerYuan(companyTransferData.summary.totalLoanedYuan) }}</strong></span>
          <span>内部累计归还 <strong class="jg-money">{{ formatLoanLedgerYuan(companyTransferData.summary.totalRepaidYuan) }}</strong></span>
          <span>在途调剂 <strong class="jg-money">{{ formatLoanLedgerYuan(companyTransferData.summary.inTransitYuan) }}</strong></span>
          <span>内部互转净未还 <strong class="jg-money">{{ formatLoanLedgerYuan(companyTransferData.summary.netOutstandingBalanceYuan) }}</strong></span>
          <span v-if="companyTransferData.internalCompanyAdvanceSummary">
            内部公司垫资净待还
            <strong class="jg-money">
              {{ formatLoanLedgerYuan(companyTransferData.internalCompanyAdvanceSummary.netRemainingPrincipalYuan) }}
            </strong>
          </span>
        </div>
      </template>

      <!-- Desktop Tables -->
      <template #default>
        <!-- Tab 1 Desktop -->
        <JgResultState
          v-if="activeTab === 'outbound'"
          :loading="outboundLoading"
          :has-results="outboundHasResults"
          :error="outboundError"
          empty-title="暂无符合条件的对外出借记录"
          :empty-description="permissions.canCreateApprovalLoan ? '可调整筛选条件，或点击下方按钮发起新的对外出借。' : '当前岗位为只读查账视图，暂无可查阅的对外出借记录。'"
          :empty-actions="permissions.canCreateApprovalLoan ? [{ label: '发起对外出借', to: '/借款总台账/对外出借/新建', primary: true }] : []"
          @retry="loadOutbound"
        >
          <JgLedgerTable
            v-if="outboundView === 'by_borrower'"
            scroll-mode="viewport"
            table-width-mode="wide"
            row-key="counterpartyKey"
            :data="outboundBorrowerData?.items ?? []"
            :columns="outboundBorrowerColumns"
            :expanded-row-keys="expandedBorrowerKeys"
            :expand-icon="false"
            size="small"
            bordered
            hover
          >
            <template #borrower="{ row }">
              <div class="loan-ledger__cell-stack">
                <div class="loan-ledger__inline-tags">
                  <strong>{{ row.borrowerName }}</strong>
                  <t-tag
                    size="small"
                    theme="default"
                    variant="light"
                  >
                    {{ borrowerKindLabel(row.borrowerKind) }}
                  </t-tag>
                  <t-tag
                    v-if="row.isOverdue"
                    size="small"
                    theme="danger"
                    variant="light"
                  >
                    已逾期 {{ row.maxOverdueDays }} 天 · {{ row.overdueCount }} 笔
                  </t-tag>
                </div>
                <span class="loan-ledger__sub">
                  共 {{ row.loanCount }} 笔出借单 / {{ row.originCount }} 条有效放款来源
                </span>
              </div>
            </template>

            <template #totalPrincipalYuan="{ row }">
              <span class="jg-money">{{ formatLoanLedgerYuan(row.totalPrincipalYuan) }}</span>
            </template>

            <template #reductions="{ row }">
              <div class="loan-ledger__cell-stack">
                <span class="loan-ledger__sub">
                  直接收回 {{ formatLoanLedgerYuan(row.totalConfirmedRepaymentYuan) }}
                  · 合同抵扣 {{ formatLoanLedgerYuan(row.totalConfirmedContractOffsetYuan) }}
                </span>
                <span class="loan-ledger__sub">
                  双向互抵 {{ formatLoanLedgerYuan(row.totalConfirmedBilateralOffsetYuan) }}
                  · 坏账核销 {{ formatLoanLedgerYuan(row.totalConfirmedWriteOffYuan) }}
                </span>
              </div>
            </template>

            <template #netRemainingPrincipalYuan="{ row }">
              <div class="loan-ledger__cell-stack loan-ledger__cell-stack--right">
                <strong :class="row.isOverdue ? 'jg-money--risk' : 'jg-money'">
                  {{ formatLoanLedgerYuan(row.netRemainingPrincipalYuan) }}
                </strong>
                <span
                  v-if="row.isOverdue"
                  class="loan-ledger__sub jg-money--risk"
                >
                  逾期 {{ formatLoanLedgerYuan(row.overdueAmountYuan) }}
                </span>
                <span
                  v-if="isPositiveYuan(row.excessReceivedYuan)"
                  class="loan-ledger__sub loan-ledger__warning-text"
                >
                  超收 {{ formatLoanLedgerYuan(row.excessReceivedYuan) }}
                </span>
              </div>
            </template>

            <template #actions="{ row }">
              <t-space size="small">
                <t-button
                  variant="text"
                  theme="primary"
                  size="small"
                  @click="toggleBorrowerExpand(row.counterpartyKey)"
                >
                  {{ expandedBorrowerKeys.includes(row.counterpartyKey) ? "收起来源" : "查看明细" }}
                </t-button>
                <t-button
                  v-if="permissions.canCreateRepayment && isPositiveYuan(row.netRemainingPrincipalYuan)"
                  variant="text"
                  size="small"
                  @click="goTo(buildRepaymentCreateRoute(row.counterpartyKey))"
                >
                  收回本金
                </t-button>
              </t-space>
            </template>

            <template #expandedRow="{ row }">
              <div class="loan-ledger__expanded-list">
                <div
                  v-for="origin in row.origins"
                  :key="`${origin.originKind}:${origin.originId}`"
                  class="loan-ledger__expanded-item"
                >
                  <div class="loan-ledger__expanded-meta">
                    <span class="jg-mono-code">{{ origin.code || origin.originId }}</span>
                    <t-tag
                      size="small"
                      variant="light"
                      theme="default"
                    >
                      {{ origin.originKind === "backfill_loan" ? "补录已出借" : "审批放款" }}
                    </t-tag>
                    <span>{{ origin.occurredOn }} · {{ origin.projectName || "公司层面" }} · {{ fundingChannelLabel(origin.fundingChannel) }}</span>
                    <t-tag
                      v-if="origin.overdue?.isOverdue"
                      size="small"
                      theme="danger"
                      variant="light"
                    >
                      已逾期 {{ origin.overdue.overdueDays }} 天
                    </t-tag>
                  </div>
                  <div class="loan-ledger__expanded-numbers">
                    <span class="jg-money">原额 {{ formatLoanLedgerYuan(origin.principalYuan) }}</span>
                    <span class="jg-money">待还 {{ formatLoanLedgerYuan(origin.remainingPrincipalYuan) }}</span>
                    <JgBusinessRecordLink
                      :to="origin.detailRoute"
                      label="查看原单"
                    />
                  </div>
                </div>
              </div>
            </template>
          </JgLedgerTable>

          <JgLedgerTable
            v-else
            scroll-mode="viewport"
            table-width-mode="wide"
            row-key="id"
            :data="outboundLoanData?.items ?? []"
            :columns="outboundLoanColumns"
            size="small"
            bordered
            hover
          >
            <template #code="{ row }">
              <div class="loan-ledger__cell-stack">
                <div class="loan-ledger__inline-tags">
                  <strong class="jg-mono-code">{{ row.code }}</strong>
                  <t-tag
                    size="small"
                    theme="default"
                    variant="light"
                  >
                    {{ outboundEntryModeLabel(row.entryMode) }}
                  </t-tag>
                  <t-tag
                    size="small"
                    :theme="outboundStatusTagTheme(row.status)"
                    variant="light"
                  >
                    {{ sanitizeLedgerDisplayText(row.statusLabel, "—") }}
                  </t-tag>
                </div>
                <span class="loan-ledger__sub">{{ row.reason }}</span>
              </div>
            </template>

            <template #borrower="{ row }">
              <div class="loan-ledger__cell-stack">
                <strong>{{ row.borrowerName }}</strong>
                <span class="loan-ledger__sub">{{ row.projectName }}</span>
              </div>
            </template>

            <template #amount="{ row }">
              <div class="loan-ledger__cell-stack loan-ledger__cell-stack--right">
                <strong class="jg-money">{{ formatLoanLedgerYuan(row.amountYuan) }}</strong>
                <span class="loan-ledger__sub jg-money">实放 {{ formatLoanLedgerYuan(row.confirmedPrincipalYuan) }}</span>
              </div>
            </template>

            <template #remaining="{ row }">
              <div class="loan-ledger__cell-stack loan-ledger__cell-stack--right">
                <strong :class="row.isOverdue ? 'jg-money--risk' : 'jg-money'">
                  {{ formatLoanLedgerYuan(row.remainingPrincipalYuan) }}
                </strong>
                <span
                  v-if="isPositiveYuan(row.confirmedWriteOffYuan)"
                  class="loan-ledger__sub"
                >
                  已核销 {{ formatLoanLedgerYuan(row.confirmedWriteOffYuan) }}
                </span>
              </div>
            </template>

            <template #repay="{ row }">
              <div class="loan-ledger__cell-stack">
                <span class="jg-mono-code">{{ row.expectedRepayOn || "未约定归还日" }}</span>
                <t-tag
                  v-if="row.isOverdue"
                  size="small"
                  theme="danger"
                  variant="light"
                >
                  已逾期 {{ row.overdueDays }} 天
                </t-tag>
              </div>
            </template>

            <template #currentHandler="{ row }">
              <JgPendingHandlerCell
                :names="row.currentHandlerNames"
                :mode="row.currentHandlerMode"
                :subtitle="row.currentHandlerSubtitle"
                :my-approval-turn-state="row.myApprovalTurnState"
                :nodes-ahead-count="row.nodesAheadCount"
                :my-upcoming-node-name="row.myUpcomingNodeName"
              />
            </template>

            <template #actions="{ row }">
              <JgBusinessRecordLink
                :to="row.detailRoute"
                label="查看详情"
              />
            </template>
          </JgLedgerTable>
        </JgResultState>

        <!-- Tab 2 Desktop: 员工暂支备用金 -->
        <JgResultState
          v-else-if="activeTab === 'employee'"
          :loading="employeeLoading"
          :has-results="(employeeData?.items.length ?? 0) > 0"
          :error="employeeError"
          empty-title="暂无符合条件的员工暂支备用金记录"
          empty-description="员工工作备用金在「费用与报销工作台」发起并随报销自动冲账。"
          @retry="loadEmployeeLoans"
        >
          <JgLedgerTable
            scroll-mode="viewport"
            table-width-mode="wide"
            row-key="loanAccountId"
            :data="employeeData?.items ?? []"
            :columns="employeeLoanColumns"
            size="small"
            bordered
            hover
          >
            <template #employee="{ row }">
              <div class="loan-ledger__cell-stack">
                <div class="loan-ledger__inline-tags">
                  <strong>{{ row.employeeName }}</strong>
                  <t-tag
                    v-if="row.isOverdue"
                    size="small"
                    theme="danger"
                    variant="light"
                  >
                    已逾期 {{ row.overdueDays }} 天
                  </t-tag>
                </div>
                <span class="loan-ledger__sub">
                  {{ row.projectName }}
                  <template v-if="row.companyEntityName"> · {{ row.companyEntityName }}</template>
                  <template v-if="row.latestClaimCode"> · {{ row.latestClaimCode }}</template>
                </span>
              </div>
            </template>

            <template #fundedAmountYuan="{ row }">
              <span class="jg-money">{{ formatLoanLedgerYuan(row.fundedAmountYuan) }}</span>
            </template>

            <template #settled="{ row }">
              <div class="loan-ledger__cell-stack">
                <span class="loan-ledger__sub">报销冲抵 {{ formatLoanLedgerYuan(row.offsetAmountYuan) }}</span>
                <span class="loan-ledger__sub">退回余款 {{ formatLoanLedgerYuan(row.repaidAmountYuan) }}</span>
              </div>
            </template>

            <template #reservedOffsetAmountYuan="{ row }">
              <span class="jg-money">{{ formatLoanLedgerYuan(row.reservedOffsetAmountYuan) }}</span>
            </template>

            <template #balanceAmountYuan="{ row }">
              <div class="loan-ledger__cell-stack loan-ledger__cell-stack--right">
                <strong :class="row.isOverdue ? 'jg-money--risk' : 'jg-money'">
                  {{ formatLoanLedgerYuan(row.balanceAmountYuan) }}
                </strong>
                <span
                  v-if="row.expectedClearanceOn"
                  class="loan-ledger__sub jg-mono-code"
                >
                  约定 {{ row.expectedClearanceOn }}
                </span>
              </div>
            </template>

            <template #actions="{ row }">
              <JgBusinessRecordLink
                :to="row.detailRoute"
                label="查看原报销单"
              />
            </template>
          </JgLedgerTable>
        </JgResultState>

        <!-- Tab 3 Desktop: 我们欠别人（外部垫资借入） -->
        <JgResultState
          v-else-if="activeTab === 'inbound'"
          :loading="inboundLoading"
          :has-results="(inboundData?.items.length ?? 0) > 0"
          :error="inboundError"
          empty-title="暂无符合条件的外部垫资借入记录"
          :empty-description="permissions.canOpenFundAccounts ? '外部垫资与借款可在「资金账户」登记借入或补录已还本金。' : '当前岗位为只读查账视图，暂无可查阅的外部垫资借入记录。'"
          :empty-actions="permissions.canOpenFundAccounts ? [{ label: '前往资金账户', to: '/资金账户?tab=advance-receipts', primary: true }] : []"
          @retry="loadInbound"
        >
          <JgLedgerTable
            scroll-mode="viewport"
            table-width-mode="wide"
            row-key="contributorKey"
            :data="inboundData?.items ?? []"
            :columns="inboundColumns"
            :expanded-row-keys="expandedInboundKeys"
            :expand-icon="false"
            size="small"
            bordered
            hover
          >
            <template #contributor="{ row }">
              <div class="loan-ledger__cell-stack">
                <div class="loan-ledger__inline-tags">
                  <strong>{{ row.contributorName }}</strong>
                  <t-tag
                    size="small"
                    theme="default"
                    variant="light"
                  >
                    {{ contributorKindLabel(row.contributorKind) }}
                  </t-tag>
                </div>
                <span class="loan-ledger__sub">共 {{ row.originCount }} 笔有效借入来源</span>
              </div>
            </template>

            <template #totalPrincipalYuan="{ row }">
              <span class="jg-money">{{ formatLoanLedgerYuan(row.totalPrincipalYuan) }}</span>
            </template>

            <template #formal="{ row }">
              <div class="loan-ledger__cell-stack">
                <span class="loan-ledger__sub">正式已还 {{ formatLoanLedgerYuan(row.totalFormalPaidYuan) }}</span>
                <span class="loan-ledger__sub">在途占额 {{ formatLoanLedgerYuan(row.totalFormalReservedYuan) }}</span>
              </div>
            </template>

            <template #backfillAndBilateral="{ row }">
              <div class="loan-ledger__cell-stack">
                <span class="loan-ledger__sub">补录已还 {{ formatLoanLedgerYuan(row.totalBackfillRepaidYuan) }}</span>
                <span class="loan-ledger__sub">双向互抵 {{ formatLoanLedgerYuan(row.totalBilateralOffsetYuan) }}</span>
              </div>
            </template>

            <template #netRemainingPrincipalYuan="{ row }">
              <div class="loan-ledger__cell-stack loan-ledger__cell-stack--right">
                <strong class="jg-money">{{ formatLoanLedgerYuan(row.netRemainingPrincipalYuan) }}</strong>
                <span
                  v-if="isPositiveYuan(row.excessRepaidYuan)"
                  class="loan-ledger__sub loan-ledger__warning-text"
                >
                  超还 {{ formatLoanLedgerYuan(row.excessRepaidYuan) }}
                </span>
              </div>
            </template>

            <template #actions="{ row }">
              <t-space size="small">
                <t-button
                  variant="text"
                  theme="primary"
                  size="small"
                  @click="toggleInboundExpand(row.contributorKey)"
                >
                  {{ expandedInboundKeys.includes(row.contributorKey) ? "收起来源" : "查看明细" }}
                </t-button>
                <JgBusinessRecordLink
                  v-if="permissions.canOpenFundAccounts"
                  :to="row.detailRoute"
                  label="资金账户"
                />
              </t-space>
            </template>

            <template #expandedRow="{ row }">
              <div class="loan-ledger__expanded-list">
                <div
                  v-for="origin in row.origins"
                  :key="`${origin.sourceKind}:${origin.sourceId}`"
                  class="loan-ledger__expanded-item"
                >
                  <div class="loan-ledger__expanded-meta">
                    <span class="jg-mono-code">{{ origin.code || origin.sourceId }}</span>
                    <span>{{ origin.occurredOn }} · {{ origin.projectName || "公司层面" }} · {{ origin.accountName || "资金账户" }}</span>
                  </div>
                  <div class="loan-ledger__expanded-numbers">
                    <span class="jg-money">
                      原借入 {{ formatLoanLedgerYuan(origin.effectivePrincipalYuan) }}
                      <template v-if="isPositiveYuan(origin.historicalRepaidYuan)">
                        （原额 {{ formatLoanLedgerYuan(origin.originalAmountYuan) }} · 期初已还 {{ formatLoanLedgerYuan(origin.historicalRepaidYuan) }}）
                      </template>
                    </span>
                    <span class="jg-money">剩余 {{ formatLoanLedgerYuan(origin.remainingPrincipalYuan) }}</span>
                    <JgBusinessRecordLink
                      :to="origin.detailRoute"
                      label="查看原单"
                    />
                  </div>
                </div>
              </div>
            </template>
          </JgLedgerTable>
        </JgResultState>

        <!-- Tab 4 Desktop: 公司内部互转借款与内部公司垫资 -->
        <JgResultState
          v-else
          :loading="companyTransferLoading"
          :has-results="companyTransferHasResults"
          :error="companyTransferError"
          empty-title="暂无符合条件的公司内部互转与内部垫资记录"
          empty-description="我方旗下公司主体间的内部资金借调请在「公司互转台账」办理，内部公司垫资请在「资金账户」查看。"
          @retry="loadCompanyTransfers"
        >
          <div class="loan-ledger__internal-sections">
            <JgLedgerTable
              v-if="(companyTransferData?.items.length ?? 0) > 0"
              scroll-mode="viewport"
              table-width-mode="wide"
              row-key="id"
              :data="companyTransferData?.items ?? []"
              :columns="companyTransferColumns"
              size="small"
              bordered
              hover
            >
              <template #code="{ row }">
                <div class="loan-ledger__cell-stack">
                  <strong class="jg-mono-code">{{ row.code }}</strong>
                  <div class="loan-ledger__inline-tags">
                    <t-tag
                      size="small"
                      theme="default"
                      variant="light"
                    >
                      {{ row.kindLabel }}
                    </t-tag>
                    <t-tag
                      size="small"
                      :theme="companyTransferStatusTagTheme(row.status)"
                      variant="light"
                    >
                      {{ sanitizeLedgerDisplayText(row.statusLabel, "—") }}
                    </t-tag>
                  </div>
                </div>
              </template>

              <template #companies="{ row }">
                <div class="loan-ledger__cell-stack">
                  <strong>{{ row.sourceCompanyName }} → {{ row.destinationCompanyName }}</strong>
                  <span class="loan-ledger__sub">
                    {{ row.sourceProjectName }} → {{ row.destinationProjectName }}
                    <template v-if="row.originalTransferCode"> · 归还原单 {{ row.originalTransferCode }}</template>
                  </span>
                </div>
              </template>

              <template #amountYuan="{ row }">
                <strong class="jg-money">{{ formatLoanLedgerYuan(row.amountYuan) }}</strong>
              </template>

              <template #progress="{ row }">
                <div class="loan-ledger__cell-stack loan-ledger__cell-stack--right">
                  <span class="loan-ledger__sub jg-money">
                    实收净额 {{ formatLoanLedgerYuan(row.netReceivedYuan) }}
                    <template v-if="isPositiveYuan(row.inTransitYuan)">
                      · 在途 {{ formatLoanLedgerYuan(row.inTransitYuan) }}
                    </template>
                  </span>
                  <span
                    v-if="row.kind === 'loan' && row.remainingLoanYuan !== null"
                    class="loan-ledger__sub jg-money"
                  >
                    已还 {{ formatLoanLedgerYuan(row.repaidAgainstLoanYuan) }} · 剩余未还 {{ formatLoanLedgerYuan(row.remainingLoanYuan) }}
                  </span>
                </div>
              </template>

              <template #currentHandler="{ row }">
                <JgPendingHandlerCell
                  :names="row.currentHandlerNames"
                  :mode="row.currentHandlerMode"
                  :subtitle="row.currentHandlerSubtitle"
                  :my-approval-turn-state="row.myApprovalTurnState"
                  :nodes-ahead-count="row.nodesAheadCount"
                  :my-upcoming-node-name="row.myUpcomingNodeName"
                />
              </template>

              <template #reason="{ row }">
                <span class="loan-ledger__sub">{{ row.reason || "—" }}</span>
              </template>

              <template #actions="{ row }">
                <JgBusinessRecordLink
                  :to="resolveCompanyTransferDetailRoute(row)"
                  label="查看互转单"
                />
              </template>
            </JgLedgerTable>

            <section
              v-if="(companyTransferData?.internalCompanyAdvances?.length ?? 0) > 0"
              class="loan-ledger__internal-advance-section"
              aria-label="我方内部公司垫资与代付明细"
            >
              <div class="loan-ledger__internal-section-head">
                <strong>我方内部公司垫资与代付（内部隔离，不计入对外应付借入总额）</strong>
                <span class="loan-ledger__sub">
                  共 {{ companyTransferData?.internalCompanyAdvances?.length ?? 0 }} 家我方公司主体
                </span>
              </div>
              <JgLedgerTable
                scroll-mode="viewport"
                table-width-mode="wide"
                row-key="contributorKey"
                :data="companyTransferData?.internalCompanyAdvances ?? []"
                :columns="internalCompanyAdvanceColumns"
                :expanded-row-keys="expandedInternalAdvanceKeys"
                :expand-icon="false"
                size="small"
                bordered
                hover
              >
                <template #contributor="{ row }">
                  <div class="loan-ledger__cell-stack">
                    <div class="loan-ledger__inline-tags">
                      <strong>{{ row.contributorName }}</strong>
                      <t-tag
                        size="small"
                        theme="default"
                        variant="light"
                      >
                        我方内部公司
                      </t-tag>
                    </div>
                    <span class="loan-ledger__sub">共 {{ row.originCount }} 笔内部垫资来源</span>
                  </div>
                </template>

                <template #totalPrincipalYuan="{ row }">
                  <span class="jg-money">{{ formatLoanLedgerYuan(row.totalPrincipalYuan) }}</span>
                </template>

                <template #formal="{ row }">
                  <div class="loan-ledger__cell-stack">
                    <span class="loan-ledger__sub">正式已还 {{ formatLoanLedgerYuan(row.totalFormalPaidYuan) }}</span>
                    <span class="loan-ledger__sub">在途占额 {{ formatLoanLedgerYuan(row.totalFormalReservedYuan) }}</span>
                  </div>
                </template>

                <template #backfill="{ row }">
                  <span class="jg-money">{{ formatLoanLedgerYuan(row.totalBackfillRepaidYuan) }}</span>
                </template>

                <template #netRemainingPrincipalYuan="{ row }">
                  <strong class="jg-money">{{ formatLoanLedgerYuan(row.netRemainingPrincipalYuan) }}</strong>
                </template>

                <template #actions="{ row }">
                  <t-space size="small">
                    <t-button
                      variant="text"
                      theme="primary"
                      size="small"
                      @click="toggleInternalAdvanceExpand(row.contributorKey)"
                    >
                      {{ expandedInternalAdvanceKeys.includes(row.contributorKey) ? "收起来源" : "查看明细" }}
                    </t-button>
                    <JgBusinessRecordLink
                      v-if="permissions.canOpenFundAccounts"
                      :to="row.detailRoute"
                      label="资金账户"
                    />
                  </t-space>
                </template>

                <template #expandedRow="{ row }">
                  <div class="loan-ledger__expanded-list">
                    <div
                      v-for="origin in row.origins"
                      :key="`${origin.sourceKind}:${origin.sourceId}`"
                      class="loan-ledger__expanded-item"
                    >
                      <div class="loan-ledger__expanded-meta">
                        <span class="jg-mono-code">{{ origin.code || origin.sourceId }}</span>
                        <t-tag
                          size="small"
                          theme="default"
                          variant="light"
                        >
                          {{ origin.sourceKind === "payment_advance" ? "付款垫资" : "账户垫资" }}
                        </t-tag>
                        <span>{{ origin.occurredOn }} · {{ origin.projectName || "公司层面" }} · {{ origin.accountName || "资金账户" }}</span>
                      </div>
                      <div class="loan-ledger__expanded-numbers">
                        <span class="jg-money">
                          原垫资 {{ formatLoanLedgerYuan(origin.effectivePrincipalYuan) }}
                          <template v-if="isPositiveYuan(origin.historicalRepaidYuan)">
                            （原额 {{ formatLoanLedgerYuan(origin.originalAmountYuan) }} · 期初已还 {{ formatLoanLedgerYuan(origin.historicalRepaidYuan) }}）
                          </template>
                        </span>
                        <span class="jg-money">剩余 {{ formatLoanLedgerYuan(origin.remainingPrincipalYuan) }}</span>
                        <JgBusinessRecordLink
                          :to="origin.detailRoute"
                          label="查看原单"
                        />
                      </div>
                    </div>
                  </div>
                </template>
              </JgLedgerTable>
            </section>
          </div>
        </JgResultState>
      </template>

      <!-- Mobile Card Lists -->
      <template #mobile>
        <JgResultState
          v-if="activeTab === 'outbound'"
          :loading="outboundLoading"
          :has-results="outboundHasResults"
          :error="outboundError"
          empty-title="暂无符合条件的对外出借记录"
          :empty-description="permissions.canCreateApprovalLoan ? '可调整筛选条件，或点击下方按钮发起新的对外出借。' : '当前岗位为只读查账视图，暂无可查阅的对外出借记录。'"
          :empty-actions="permissions.canCreateApprovalLoan ? [{ label: '发起对外出借', to: '/借款总台账/对外出借/新建', primary: true }] : []"
          @retry="loadOutbound"
        >
          <div
            v-if="outboundView === 'by_borrower'"
            class="loan-ledger__mobile-list"
            aria-label="对外出借按借款人移动端卡片列表"
          >
            <JgMobileRecordCard
              v-for="row in outboundBorrowerData?.items ?? []"
              :key="row.counterpartyKey"
              :title="row.borrowerName"
              :subtitle="`共 ${row.loanCount} 笔出借单 / ${row.originCount} 条有效放款来源`"
              :risk="row.isOverdue"
              :amount="row.netRemainingPrincipalYuan"
              amount-label="当前净待还"
              :amount-tone="row.isOverdue ? 'risk' : 'neutral'"
              :facts="mobileOutboundBorrowerFacts(row)"
            >
              <template #tags>
                <t-tag
                  size="small"
                  theme="default"
                  variant="light"
                >
                  {{ borrowerKindLabel(row.borrowerKind) }}
                </t-tag>
                <t-tag
                  v-if="row.isOverdue"
                  size="small"
                  theme="danger"
                  variant="light"
                >
                  已逾期 {{ row.maxOverdueDays }} 天 · {{ row.overdueCount }} 笔
                </t-tag>
              </template>
              <template
                v-if="expandedBorrowerKeys.includes(row.counterpartyKey)"
                #extra
              >
                <div class="loan-ledger__expanded-list">
                  <div
                    v-for="origin in row.origins"
                    :key="`${origin.originKind}:${origin.originId}`"
                    class="loan-ledger__expanded-item"
                  >
                    <div class="loan-ledger__mobile-origin-info">
                      <span class="jg-mono-code">{{ origin.code || origin.originId }}</span>
                      <span class="loan-ledger__sub">
                        {{ origin.occurredOn }} · {{ origin.projectName || "公司层面" }} · {{ fundingChannelLabel(origin.fundingChannel) }} · 待还 {{ formatLoanLedgerYuan(origin.remainingPrincipalYuan) }}
                      </span>
                    </div>
                    <JgBusinessRecordLink
                      :to="origin.detailRoute"
                      label="查看原单"
                    />
                  </div>
                </div>
              </template>
              <template #actions>
                <t-button
                  variant="outline"
                  size="small"
                  @click="toggleBorrowerExpand(row.counterpartyKey)"
                >
                  {{ expandedBorrowerKeys.includes(row.counterpartyKey) ? "收起来源" : `查看 ${row.originCount} 条来源` }}
                </t-button>
                <t-button
                  v-if="permissions.canCreateRepayment && isPositiveYuan(row.netRemainingPrincipalYuan)"
                  theme="primary"
                  variant="outline"
                  size="small"
                  @click="goTo(buildRepaymentCreateRoute(row.counterpartyKey))"
                >
                  登记收回本金
                </t-button>
              </template>
            </JgMobileRecordCard>
          </div>

          <div
            v-else
            class="loan-ledger__mobile-list"
            aria-label="对外出借按单据移动端卡片列表"
          >
            <JgMobileRecordCard
              v-for="row in outboundLoanData?.items ?? []"
              :key="row.id"
              :title="row.borrowerName"
              :code="row.code"
              :subtitle="row.reason || undefined"
              :status-label="sanitizeLedgerDisplayText(row.statusLabel, '—')"
              :status-tone="outboundStatusTagTheme(row.status)"
              :risk="row.isOverdue"
              :amount="row.remainingPrincipalYuan"
              amount-label="当前剩余待还"
              :amount-tone="row.isOverdue ? 'risk' : 'neutral'"
              :facts="mobileOutboundLoanFacts(row)"
              primary-action-label="查看详情"
              :primary-action-to="row.detailRoute"
            >
              <template #tags>
                <t-tag
                  size="small"
                  theme="default"
                  variant="light"
                >
                  {{ outboundEntryModeLabel(row.entryMode) }}
                </t-tag>
                <t-tag
                  v-if="row.isOverdue"
                  size="small"
                  theme="danger"
                  variant="light"
                >
                  已逾期 {{ row.overdueDays }} 天
                </t-tag>
              </template>
              <template
                v-if="hasLoanPendingHandler(row)"
                #extra
              >
                <div class="loan-ledger__mobile-handler">
                  <span class="loan-ledger__sub">当前待办人</span>
                  <JgPendingHandlerCell
                    :names="row.currentHandlerNames"
                    :mode="row.currentHandlerMode"
                    :subtitle="row.currentHandlerSubtitle"
                    :my-approval-turn-state="row.myApprovalTurnState"
                    :nodes-ahead-count="row.nodesAheadCount"
                    :my-upcoming-node-name="row.myUpcomingNodeName"
                  />
                </div>
              </template>
            </JgMobileRecordCard>
          </div>
        </JgResultState>

        <JgResultState
          v-else-if="activeTab === 'employee'"
          :loading="employeeLoading"
          :has-results="(employeeData?.items.length ?? 0) > 0"
          :error="employeeError"
          empty-title="暂无符合条件的员工暂支备用金记录"
          @retry="loadEmployeeLoans"
        >
          <div
            class="loan-ledger__mobile-list"
            aria-label="员工暂支备用金移动端卡片列表"
          >
            <JgMobileRecordCard
              v-for="row in employeeData?.items ?? []"
              :key="row.loanAccountId"
              :title="row.employeeName"
              :code="row.latestClaimCode || undefined"
              :subtitle="row.companyEntityName || undefined"
              :status-label="row.isOverdue ? `已逾期 ${row.overdueDays} 天` : isPositiveYuan(row.balanceAmountYuan) ? '未清余额' : '已清账'"
              :status-tone="row.isOverdue ? 'danger' : isPositiveYuan(row.balanceAmountYuan) ? 'warning' : 'success'"
              :risk="row.isOverdue"
              :amount="row.balanceAmountYuan"
              amount-label="当前未清余额"
              :amount-tone="row.isOverdue ? 'risk' : 'neutral'"
              :facts="mobileEmployeeLoanFacts(row)"
              primary-action-label="查看原报销单"
              :primary-action-to="row.detailRoute"
            />
          </div>
        </JgResultState>

        <JgResultState
          v-else-if="activeTab === 'inbound'"
          :loading="inboundLoading"
          :has-results="(inboundData?.items.length ?? 0) > 0"
          :error="inboundError"
          empty-title="暂无符合条件的外部垫资借入记录"
          :empty-description="permissions.canOpenFundAccounts ? '外部垫资与借款可在「资金账户」登记借入或补录已还本金。' : '当前岗位为只读查账视图，暂无可查阅的外部垫资借入记录。'"
          :empty-actions="permissions.canOpenFundAccounts ? [{ label: '前往资金账户', to: '/资金账户?tab=advance-receipts', primary: true }] : []"
          @retry="loadInbound"
        >
          <div
            class="loan-ledger__mobile-list"
            aria-label="外部垫资借入移动端卡片列表"
          >
            <JgMobileRecordCard
              v-for="row in inboundData?.items ?? []"
              :key="row.contributorKey"
              :title="row.contributorName"
              :subtitle="`共 ${row.originCount} 笔有效借入来源`"
              :status-label="contributorKindLabel(row.contributorKind)"
              status-tone="default"
              :amount="row.netRemainingPrincipalYuan"
              amount-label="当前净待还"
              :facts="mobileInboundFacts(row)"
            >
              <template
                v-if="expandedInboundKeys.includes(row.contributorKey)"
                #extra
              >
                <div class="loan-ledger__expanded-list">
                  <div
                    v-for="origin in row.origins"
                    :key="`${origin.sourceKind}:${origin.sourceId}`"
                    class="loan-ledger__expanded-item"
                  >
                    <div class="loan-ledger__mobile-origin-info">
                      <span class="jg-mono-code">{{ origin.code || origin.sourceId }}</span>
                      <span class="loan-ledger__sub">
                        {{ origin.occurredOn }} · {{ origin.projectName || "公司层面" }} · 原借入 {{ formatLoanLedgerYuan(origin.effectivePrincipalYuan) }} · 剩余 {{ formatLoanLedgerYuan(origin.remainingPrincipalYuan) }}
                      </span>
                    </div>
                    <JgBusinessRecordLink
                      :to="origin.detailRoute"
                      label="查看原单"
                    />
                  </div>
                </div>
              </template>
              <template #actions>
                <t-button
                  variant="outline"
                  size="small"
                  @click="toggleInboundExpand(row.contributorKey)"
                >
                  {{ expandedInboundKeys.includes(row.contributorKey) ? "收起来源" : `查看 ${row.originCount} 条来源` }}
                </t-button>
                <JgBusinessRecordLink
                  v-if="permissions.canOpenFundAccounts"
                  :to="row.detailRoute"
                  appearance="button-outline"
                  size="small"
                  label="前往资金账户"
                />
              </template>
            </JgMobileRecordCard>
          </div>
        </JgResultState>

        <JgResultState
          v-else
          :loading="companyTransferLoading"
          :has-results="companyTransferHasResults"
          :error="companyTransferError"
          empty-title="暂无符合条件的公司内部互转与内部垫资记录"
          @retry="loadCompanyTransfers"
        >
          <div
            class="loan-ledger__mobile-list"
            aria-label="公司内部互转与垫资移动端卡片列表"
          >
            <JgMobileRecordCard
              v-for="row in companyTransferData?.items ?? []"
              :key="row.id"
              :title="`${row.sourceCompanyName} → ${row.destinationCompanyName}`"
              :code="row.code"
              :subtitle="row.reason || undefined"
              :status-label="sanitizeLedgerDisplayText(row.statusLabel, '—')"
              :status-tone="companyTransferStatusTagTheme(row.status)"
              :amount="row.amountYuan"
              amount-label="单据金额"
              :facts="mobileCompanyTransferFacts(row)"
              primary-action-label="查看互转单"
              :primary-action-to="resolveCompanyTransferDetailRoute(row)"
            >
              <template #tags>
                <t-tag
                  size="small"
                  theme="default"
                  variant="light"
                >
                  {{ row.kindLabel }}
                </t-tag>
              </template>
              <template
                v-if="hasLoanPendingHandler(row)"
                #extra
              >
                <div class="loan-ledger__mobile-handler">
                  <span class="loan-ledger__sub">当前待办人</span>
                  <JgPendingHandlerCell
                    :names="row.currentHandlerNames"
                    :mode="row.currentHandlerMode"
                    :subtitle="row.currentHandlerSubtitle"
                    :my-approval-turn-state="row.myApprovalTurnState"
                    :nodes-ahead-count="row.nodesAheadCount"
                    :my-upcoming-node-name="row.myUpcomingNodeName"
                  />
                </div>
              </template>
            </JgMobileRecordCard>

            <JgMobileRecordCard
              v-for="row in companyTransferData?.internalCompanyAdvances ?? []"
              :key="row.contributorKey"
              :title="row.contributorName"
              :subtitle="`共 ${row.originCount} 笔内部垫资来源（内部隔离，不计入对外应付借入总额）`"
              :amount="row.netRemainingPrincipalYuan"
              amount-label="当前净待还"
              :facts="mobileInternalAdvanceFacts(row)"
            >
              <template #tags>
                <t-tag
                  size="small"
                  theme="default"
                  variant="light"
                >
                  我方内部公司垫资
                </t-tag>
              </template>
              <template
                v-if="expandedInternalAdvanceKeys.includes(row.contributorKey)"
                #extra
              >
                <div class="loan-ledger__expanded-list">
                  <div
                    v-for="origin in row.origins"
                    :key="`${origin.sourceKind}:${origin.sourceId}`"
                    class="loan-ledger__expanded-item"
                  >
                    <div class="loan-ledger__mobile-origin-info">
                      <span class="jg-mono-code">{{ origin.code || origin.sourceId }}</span>
                      <span class="loan-ledger__sub">
                        {{ origin.occurredOn }} · {{ origin.projectName || "公司层面" }} · 原垫资 {{ formatLoanLedgerYuan(origin.effectivePrincipalYuan) }} · 剩余 {{ formatLoanLedgerYuan(origin.remainingPrincipalYuan) }}
                      </span>
                    </div>
                    <JgBusinessRecordLink
                      :to="origin.detailRoute"
                      label="查看原单"
                    />
                  </div>
                </div>
              </template>
              <template #actions>
                <t-button
                  variant="outline"
                  size="small"
                  @click="toggleInternalAdvanceExpand(row.contributorKey)"
                >
                  {{ expandedInternalAdvanceKeys.includes(row.contributorKey) ? "收起来源" : `查看 ${row.originCount} 条来源` }}
                </t-button>
                <JgBusinessRecordLink
                  v-if="permissions.canOpenFundAccounts"
                  :to="row.detailRoute"
                  appearance="button-outline"
                  size="small"
                  label="资金账户"
                />
              </template>
            </JgMobileRecordCard>
          </div>
        </JgResultState>
      </template>
    </JgLedgerCard>
  </JgWorkbenchShell>
</template>

<style scoped>
.loan-ledger__summary-section {
  display: grid;
  gap: var(--jg-space-md);
}

.loan-ledger__kpi-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: var(--jg-space-md);
}

.loan-ledger__kpi-card {
  display: grid;
  align-content: start;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-lg);
  background: var(--jg-color-bg-surface);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
}

.loan-ledger__kpi-card--internal {
  background: var(--jg-color-bg-muted);
}

.loan-ledger__kpi-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
}

.loan-ledger__kpi-label {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-summary-label);
  font-weight: var(--jg-font-weight-medium);
}

.loan-ledger__kpi-amount {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-hero-amount);
  font-weight: var(--jg-font-weight-bold);
  line-height: var(--jg-line-height-tight);
}

.loan-ledger__kpi-breakdown {
  display: grid;
  gap: var(--jg-space-xs);
  padding-top: var(--jg-space-xs);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
}

.loan-ledger__kpi-sub-item {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--jg-space-xs) var(--jg-space-sm);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.loan-ledger__kpi-alert-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-xs);
}

.loan-ledger__kpi-note {
  margin: 0;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-body);
}

.loan-ledger__bilateral-body {
  display: grid;
  gap: var(--jg-space-sm);
  width: 100%;
}

.loan-ledger__bilateral-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
}

.loan-ledger__bilateral-list {
  display: grid;
  gap: var(--jg-space-xs);
  padding-top: var(--jg-space-xs);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
}

.loan-ledger__bilateral-item {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
}

.loan-ledger__bilateral-item-info {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
}

.loan-ledger__filter-select {
  width: var(--jg-layout-form-field-min-width-wide);
}

.loan-ledger__filter-check {
  display: inline-flex;
  align-items: center;
  min-height: var(--jg-layout-control-height);
}

.loan-ledger__tab-totals {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm) var(--jg-space-lg);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.loan-ledger__internal-sections {
  display: grid;
  gap: var(--jg-space-lg);
}

.loan-ledger__internal-advance-section {
  display: grid;
  gap: var(--jg-space-sm);
}

.loan-ledger__internal-section-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
}

.loan-ledger__cell-stack {
  display: grid;
  gap: var(--jg-space-xs);
}

.loan-ledger__cell-stack--right {
  justify-items: end;
}

.loan-ledger__inline-tags {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
}

.loan-ledger__sub,
.loan-ledger__muted {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-body);
}

.loan-ledger__warning-text {
  color: var(--jg-status-warning-ink);
}

.loan-ledger__expanded-list {
  display: grid;
  gap: var(--jg-space-xs);
  padding: var(--jg-space-sm) var(--jg-space-md);
  background: var(--jg-color-bg-muted);
  border-radius: var(--jg-radius-control);
}

.loan-ledger__expanded-item {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  font-size: var(--jg-font-size-meta);
}

.loan-ledger__expanded-meta,
.loan-ledger__expanded-numbers {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.loan-ledger__mobile-list {
  display: grid;
  gap: var(--jg-space-sm);
}

.loan-ledger__mobile-handler {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
  padding-top: var(--jg-space-xs);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
}

.loan-ledger__mobile-origin-info {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
  flex: 1 1 180px;
}

.loan-ledger__mobile-origin-info > .jg-mono-code {
  color: var(--jg-color-text-primary);
}

.loan-ledger__draft-panels {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-sm);
}

.loan-ledger__draft-panels:empty {
  display: none;
}

.loan-ledger__mobile-list :deep(.jg-mobile-record-card__footer) {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

@media (max-width: 767px) {
  .loan-ledger__kpi-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .loan-ledger__kpi-card {
    padding: var(--jg-space-md);
  }

  .loan-ledger__kpi-sub-item {
    flex-direction: column;
    align-items: flex-start;
  }

  .loan-ledger__kpi-sub-item > .jg-money {
    white-space: normal;
    overflow-wrap: anywhere;
  }

  .loan-ledger__filter-select {
    width: 100%;
  }
}
</style>
