<script setup lang="ts">
import { chinaDateOnly, chinaDateTimeInput } from "@jiangkong/shared-domain";
import { computed, nextTick, onMounted, provide, reactive, ref, watch } from "vue";
import type { DropdownOption } from "tdesign-vue-next";
import { getActiveStoreRegistry } from "../../stores/reactive-store";
import { useRoute, useRouter } from "vue-router";
import {
  abandonFundCorrection,
  confirmFundCorrection,
  fetchFundAccount,
  fetchFundAccounts,
  fetchFundAccountTabBadges,
  fetchFundBalanceRegistration,
  fetchFundReview,
  registerFundOpening,
  requestFundCorrection,
  resubmitFundCorrection,
  returnFundCorrection,
  updateFundCorrectionDraft,
  withdrawFundCorrection,
  type FundAccount,
  type FundAccountsReadModel,
  type FundAccountSource,
  type FundAccountTabBadges,
  type FundBalanceRegistration,
  type FundRegisteredPayment
} from "../../api/fund-account.api";
import ApprovalWithdrawDialog, { type ApprovalWithdrawFact } from "../../components/ApprovalWithdrawDialog.vue";
import { fetchFundAdvances, type FundAdvanceRecord } from "../../api/fund-account-advance.api";
import { fetchProjectCashReturns, type ProjectCashReturnRecord } from "../../api/fund-account-cash-return.api";
import { fetchNonOperatingIncomes, type NonOperatingIncomeRecord } from "../../api/non-operating-income.api";
import { fetchCompanyPoolReceipts, type CompanyPoolReceiptRecord } from "../../api/company-pool-receipt.api";
import { fetchContractLegacyDebtOffsets, type ContractLegacyDebtOffsetRecord } from "../../api/contract-legacy-debt-offset.api";
import { fetchOfflinePaidBackfills, type OfflineBackfillListItem } from "../../api/offline-paid-backfill.api";
import {
  fetchBankFees,
  type BankFeeRecord
} from "../../api/bank-fee.api";
import {
  fetchPrincipalRepaymentBackfills,
  type PrincipalRepaymentBackfillRecord
} from "../../api/principal-repayment-backfill.api";
import { buildUserFormDraftRoutePath, type UserFormDraftSummary } from "../../api/user-form-draft.api";
import { formatUnknownApiError } from "../../api/error-message";
import { useAuthStore } from "../../auth/auth.store";
import { useContinuousApprovalStore } from "../../stores/continuous-approval.store";
import { useUnsavedChangesGuard } from "../../lib/use-unsaved-changes-guard";
import BusinessStatusSummary from "../../components/BusinessStatusSummary.vue";
import DutySmsStatusPanel from "../../components/DutySmsStatusPanel.vue";
import JgFormDraftListPanel from "../../components/JgFormDraftListPanel.vue";
import JgMetricStrip from "../../components/JgMetricStrip.vue";
import JgMoneyInput from "../../components/JgMoneyInput.vue";
import JgStatusTag from "../../components/JgStatusTag.vue";
import ApprovalProgressPanel from "../../components/ApprovalProgressPanel.vue";
import JgWorkbenchShell from "../../components/JgWorkbenchShell.vue";
import PublicCashCustodianSetupAlert from "../../components/PublicCashCustodianSetupAlert.vue";
import FundAccountAdvanceReceipt from "./FundAccountAdvanceReceipt.vue";
import FundAdvanceReceiptsPanel from "./FundAdvanceReceiptsPanel.vue";
import FundProjectCashReturns from "./FundProjectCashReturns.vue";
import NonOperatingIncomesPanel from "./NonOperatingIncomesPanel.vue";
import CompanyPoolReceiptsPanel from "./CompanyPoolReceiptsPanel.vue";
import FundPrincipalReturns from "./FundPrincipalReturns.vue";
import FundAccountTransfers from "./FundAccountTransfers.vue";
import PublicCashHandoverPanel from "./PublicCashHandoverPanel.vue";
import FundAccountLedgerPanel from "./components/FundAccountLedgerPanel.vue";
import { openRouteInNewTab } from "../../lib/new-tab-navigation";
import { formatYuanDisplay } from "../../lib/money";
import {
  FUND_ACCOUNTS_ACTIVE_VIEW_KEY,
  LEDGER_BUSINESS_KIND_OPTIONS,
  buildFundAccountsPoolMetricItems,
  formatFundRegistrationKindLabel,
  formatFundRegistrationStatusLabel,
  type LedgerBusinessKindFilter
} from "./fund-account-ledger.helpers";
const auth = useAuthStore();
const route = useRoute();
const router = useRouter();
const isTargetReview = computed(() => typeof route.params.registrationId === "string");
const processedTarget = ref(false);
const targetReview = ref<FundBalanceRegistration | null>(null);
const data = ref<FundAccountsReadModel>({ accounts: [], projects: [], notice: "" });
const pendingBackfills = ref<OfflineBackfillListItem[]>([]);
const returnedBackfills = ref<OfflineBackfillListItem[]>([]);
const pendingCashReturns = ref<ProjectCashReturnRecord[]>([]);
const returnedCashReturns = ref<ProjectCashReturnRecord[]>([]);
const pendingAdvances = ref<FundAdvanceRecord[]>([]);
const returnedAdvances = ref<FundAdvanceRecord[]>([]);
const pendingNonOpIncomes = ref<NonOperatingIncomeRecord[]>([]);
const returnedNonOpIncomes = ref<NonOperatingIncomeRecord[]>([]);
const pendingCompanyPoolReceipts = ref<CompanyPoolReceiptRecord[]>([]);
const returnedCompanyPoolReceipts = ref<CompanyPoolReceiptRecord[]>([]);
const pendingLegacyDebtOffsets = ref<ContractLegacyDebtOffsetRecord[]>([]);
const pendingPrincipalBackfills = ref<PrincipalRepaymentBackfillRecord[]>([]);
const returnedPrincipalBackfills = ref<PrincipalRepaymentBackfillRecord[]>([]);
const pendingBankFees = ref<BankFeeRecord[]>([]);
const returnedBankFees = ref<BankFeeRecord[]>([]);
const emptyTabBadges = (): FundAccountTabBadges => ({
  offlineBackfills: { pending: 0, returned: 0 },
  cashReturns: { pending: 0, returned: 0 },
  advances: { pending: 0, returned: 0 },
  nonOpIncomes: { pending: 0, returned: 0 },
  companyPoolReceipts: { pending: 0, returned: 0 },
  legacyDebtOffsets: { pending: 0 },
  principalBackfills: { pending: 0, returned: 0 },
  bankFees: { pending: 0, returned: 0 }
});
const normalizeTabBadges = (raw?: Partial<FundAccountTabBadges> | null): FundAccountTabBadges => {
  const base = emptyTabBadges();
  if (!raw || typeof raw !== "object") return base;
  return {
    offlineBackfills: { pending: raw.offlineBackfills?.pending ?? 0, returned: raw.offlineBackfills?.returned ?? 0 },
    cashReturns: { pending: raw.cashReturns?.pending ?? 0, returned: raw.cashReturns?.returned ?? 0 },
    advances: { pending: raw.advances?.pending ?? 0, returned: raw.advances?.returned ?? 0 },
    nonOpIncomes: { pending: raw.nonOpIncomes?.pending ?? 0, returned: raw.nonOpIncomes?.returned ?? 0 },
    companyPoolReceipts: { pending: raw.companyPoolReceipts?.pending ?? 0, returned: raw.companyPoolReceipts?.returned ?? 0 },
    legacyDebtOffsets: { pending: raw.legacyDebtOffsets?.pending ?? 0 },
    principalBackfills: { pending: raw.principalBackfills?.pending ?? 0, returned: raw.principalBackfills?.returned ?? 0 },
    bankFees: { pending: raw.bankFees?.pending ?? 0, returned: raw.bankFees?.returned ?? 0 }
  };
};
const tabBadges = ref<FundAccountTabBadges>(emptyTabBadges());
const tabBadgesError = ref("");
const tabBadgesRetrying = ref(false);
const todoDetailsLoaded = ref(false);
const todoDetailsLoading = ref(false);
const todoDetailsError = ref("");
const fundAccountsSkeletonRowCol = [
  { width: "36%", height: "22px" },
  [{ width: "28%", height: "32px" }, { width: "22%", height: "32px" }],
  { width: "100%", height: "14px" },
  { width: "82%", height: "14px" }
];
const loading = ref(false);
const error = ref("");
const userRoleSet = computed(() => new Set([
  ...(auth.user?.globalRoleKeys ?? []),
  ...(auth.user?.roleKeys ?? [])
]));
const canOperateFundTabs = computed(() =>
  userRoleSet.value.has("finance_staff")
  || userRoleSet.value.has("finance_director")
  || userRoleSet.value.has("comprehensive_director")
);
const isAccountantReadonly = computed(() =>
  !canOperateFundTabs.value && userRoleSet.value.has("finance_accountant")
);
const canViewTransfersCustodyTab = computed(() =>
  canOperateFundTabs.value || isAccountantReadonly.value
);
const canRegisterNonOperatingIncome = computed(() =>
  data.value.accounts.some(account => account.canRegisterAdvance)
);
const canRegisterCashReturn = computed(() =>
  Boolean(data.value.accounts.find(account => account.kind === "public_cash")?.canRegisterCashReturn)
);
const receiptShortcutOptions = computed<DropdownOption[]>(() => {
  const options: DropdownOption[] = [];
  if (canRegisterCashReturn.value) {
    options.push({ content: "登记项目现金回流（含历史收款补录）", value: "cash-return" });
  }
  if (canRegisterNonOperatingIncome.value) {
    options.push(
      { content: "登记营业外收入（含历史收款补录）", value: "non-operating-income" },
      { content: "老项目回款 / 统筹资金入账", value: "company-pool-receipt" }
    );
  }
  return options;
});
const canViewInternalBank = computed(() =>
  ([
    "finance_director",
    "finance_staff",
    "finance_accountant",
    "comprehensive_director",
    "chairman",
    "general_manager",
    "deputy_general_manager"
  ] as const).some((role) => userRoleSet.value.has(role))
);
const VALID_FUND_TABS = new Set(["cash", "cash-returns", "advance-receipts", "non-operating-income", "company-pool-receipts", "company", "transfers", "principal-returns", "handover", "history"]);
const READONLY_FUND_TABS = new Set(["cash", "cash-returns", "advance-receipts", "non-operating-income", "company-pool-receipts", "company", "principal-returns", "history"]);
type FundAccountGroup = "accounts" | "receipts" | "transfers-custody" | "principal-returns" | "history";
function tabToGroup(tab: string): FundAccountGroup {
  if (tab === "cash" || tab === "company") return "accounts";
  if (tab === "cash-returns" || tab === "advance-receipts" || tab === "non-operating-income" || tab === "company-pool-receipts") return "receipts";
  if (tab === "transfers" || tab === "handover") return "transfers-custody";
  if (tab === "principal-returns") return "principal-returns";
  return "history";
}
function normalizeAllowedTab(tab: unknown): string {
  if (typeof tab !== "string" || !VALID_FUND_TABS.has(tab)) return "cash";
  if (!canOperateFundTabs.value && !READONLY_FUND_TABS.has(tab)) {
    if (canViewTransfersCustodyTab.value && (tab === "transfers" || tab === "handover")) {
      return tab;
    }
    return "history";
  }
  return tab;
}
const activeView = ref(normalizeAllowedTab(route.query.tab));
provide(FUND_ACCOUNTS_ACTIVE_VIEW_KEY, activeView);
const lastSubTabByGroup = reactive<Record<FundAccountGroup, string>>({
  accounts: activeView.value === "company" ? "company" : "cash",
  receipts: ["cash-returns", "advance-receipts", "non-operating-income", "company-pool-receipts"].includes(activeView.value) ? activeView.value : "cash-returns",
  "transfers-custody": activeView.value === "handover" ? "handover" : "transfers",
  "principal-returns": "principal-returns",
  history: "history"
});
watch(activeView, (nextView) => {
  lastSubTabByGroup[tabToGroup(nextView)] = nextView;
});
const activeGroup = computed<FundAccountGroup>({
  get: () => tabToGroup(activeView.value),
  set: (group) => {
    const candidate = lastSubTabByGroup[group];
    activeView.value = normalizeAllowedTab(candidate);
  }
});
const todoBannerExpanded = ref(false);
const ALLOWED_LEDGER_BUSINESS_KINDS = new Set<string>(
  Array.isArray(LEDGER_BUSINESS_KIND_OPTIONS)
    ? LEDGER_BUSINESS_KIND_OPTIONS.map((item) => item.value)
    : ["bank_fee", "bank_fee_reversal"]
);
function normalizeLedgerBusinessKindQuery(raw: unknown): LedgerBusinessKindFilter {
  const value = typeof raw === "string" ? raw.trim() : "";
  return ALLOWED_LEDGER_BUSINESS_KINDS.has(value) ? (value as LedgerBusinessKindFilter) : "";
}
const LEDGER_DATE_QUERY_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;
function normalizeLedgerDateQuery(raw: unknown): string {
  const value = typeof raw === "string" ? raw.trim() : "";
  return LEDGER_DATE_QUERY_PATTERN.test(value) ? value : "";
}
const ledgerScopeKey = ref(typeof route.query.account === "string" ? route.query.account : "");
const ledgerIncludeNonEffective = ref(route.query.includeNonEffective === "1");
const ledgerInitialBusinessKindGroup = ref<LedgerBusinessKindFilter>(
  normalizeLedgerBusinessKindQuery(route.query.businessKindGroup)
);
const ledgerInitialDateFrom = ref(normalizeLedgerDateQuery(route.query.dateFrom));
const ledgerInitialDateTo = ref(normalizeLedgerDateQuery(route.query.dateTo));
const ledgerInitialKeyword = ref(
  typeof route.query.q === "string" ? route.query.q.trim() : ""
);
const routeProjectId = computed(() =>
  typeof route.query.projectId === "string" ? route.query.projectId.trim() : ""
);
const publicCashNeedsCustodianSetup = computed(() =>
  Boolean(data.value.accounts.find(account => account.kind === "public_cash")?.needsCustodianSetup)
);
const editing = ref<FundAccount | null>(null);
const mode = ref<"opening" | "correction">("opening");
const saving = ref(false);
const formError = ref("");
const openingFormErrorRef = ref<HTMLElement | null>(null);
const success = ref("");
const sources = ref<FundAccountSource[]>([]);
const coveredExecutionIds = ref<string[]>([]);
const coverageConfirmed = ref(false);
const coveragePaymentLabel = (payment: FundRegisteredPayment) => `${payment.code} · ${payment.paidAt} · ${formatYuanDisplay(payment.amountYuan)} · ${payment.registeredByName} · ${payment.openingEvidence}`;
const coverageOptions = computed(() => (editing.value?.registeredPayments ?? []).map(payment=>({label:coveragePaymentLabel(payment),value:payment.executionId})));
const availableAmount = (value: string | null) => value === null ? "可用金额待核对" : formatYuanDisplay(value);
const lineageOptions = ref<Array<{label:string;value:string}>>([]);
const today = () => chinaDateOnly();
const form = reactive({ balanceYuan: "", asOfDate: today(), evidenceReference: "", reconciliationNote: "", reason: "", idempotencyKey: "", claimInitialCustody: true });
const review = ref<FundBalanceRegistration | null>(null);
const reviewNote = ref("");
const selfReviewReason = ref("");
const reviewCommandKey = ref("");
const withdrawal = ref<FundBalanceRegistration | null>(null);
const withdrawalCommandKey = ref("");
const editingDraftRegistration = ref<FundBalanceRegistration | null>(null);
const abandonTarget = ref<FundBalanceRegistration | null>(null);
const abandonReason = ref("");
const evidence = ref<FundBalanceRegistration | null>(null);
const password = ref("");
const shownAccounts = computed(() => data.value.accounts.filter(account => activeView.value === "cash" ? account.kind === "public_cash" : account.kind === "company"));
const history = computed(() => data.value.accounts.flatMap(account =>
  account.history.filter(row => row.id !== targetReview.value?.id).map(row => ({ account, row }))
));
const pendingReviewEntries = computed(() => history.value.filter(entry => entry.row.status === "pending_review"));
const pendingReviewCount = computed(() => pendingReviewEntries.value.length);
const pendingBackfillCount = computed(() => todoDetailsLoaded.value ? pendingBackfills.value.length : tabBadges.value.offlineBackfills.pending);
const pendingCashReturnCount = computed(() => todoDetailsLoaded.value ? pendingCashReturns.value.length : tabBadges.value.cashReturns.pending);
const pendingAdvanceCount = computed(() => todoDetailsLoaded.value ? pendingAdvances.value.length : tabBadges.value.advances.pending);
const pendingNonOpIncomeCount = computed(() => todoDetailsLoaded.value ? pendingNonOpIncomes.value.length : tabBadges.value.nonOpIncomes.pending);
const pendingCompanyPoolCount = computed(() => todoDetailsLoaded.value ? pendingCompanyPoolReceipts.value.length : tabBadges.value.companyPoolReceipts.pending);
const pendingLegacyDebtOffsetCount = computed(() => todoDetailsLoaded.value ? pendingLegacyDebtOffsets.value.length : tabBadges.value.legacyDebtOffsets.pending);
const pendingPrincipalBackfillCount = computed(() => todoDetailsLoaded.value ? pendingPrincipalBackfills.value.length : tabBadges.value.principalBackfills.pending);
const pendingBankFeeCount = computed(() => todoDetailsLoaded.value ? pendingBankFees.value.length : tabBadges.value.bankFees.pending);
const totalReturnedBadgeCount = computed(() =>
  todoDetailsLoaded.value
    ? myReturnedItems.value.length
    : tabBadges.value.offlineBackfills.returned
      + tabBadges.value.cashReturns.returned
      + tabBadges.value.advances.returned
      + tabBadges.value.nonOpIncomes.returned
      + tabBadges.value.companyPoolReceipts.returned
      + tabBadges.value.principalBackfills.returned
      + tabBadges.value.bankFees.returned
);
const totalPendingBannerCount = computed(() =>
  pendingReviewEntries.value.length
  + pendingBackfillCount.value
  + pendingCashReturnCount.value
  + pendingAdvanceCount.value
  + pendingNonOpIncomeCount.value
  + pendingCompanyPoolCount.value
  + pendingLegacyDebtOffsetCount.value
  + pendingPrincipalBackfillCount.value
  + pendingBankFeeCount.value
);
const pendingReceiptsCount = computed(
  () =>
    pendingCashReturnCount.value
    + pendingAdvanceCount.value
    + pendingNonOpIncomeCount.value
    + pendingCompanyPoolCount.value
);
const totalTodoBannerCount = computed(
  () => totalPendingBannerCount.value + totalReturnedBadgeCount.value
);
const poolSummaryItems = computed(() =>
  buildFundAccountsPoolMetricItems(data.value.accounts, {
    pending: totalPendingBannerCount.value,
    returned: totalReturnedBadgeCount.value
  })
);
const collapsedTodoSummary = computed(() => {
  const parts: string[] = [];
  if (totalPendingBannerCount.value > 0) {
    parts.push(`${totalPendingBannerCount.value} 条待财务主管复核`);
  }
  if (totalReturnedBadgeCount.value > 0) {
    parts.push(`${totalReturnedBadgeCount.value} 条已退回待修改`);
  }
  return parts.join(" · ");
});
const pendingBannerSummary = computed(() => {
  const parts: string[] = [];
  if (pendingReviewCount.value > 0) parts.push(`${pendingReviewCount.value} 条余额核对更正`);
  if (pendingBackfillCount.value > 0) parts.push(`${pendingBackfillCount.value} 条线下已付补录单`);
  if (pendingCashReturnCount.value > 0) parts.push(`${pendingCashReturnCount.value} 条项目现金回流`);
  if (pendingAdvanceCount.value > 0) parts.push(`${pendingAdvanceCount.value} 条垫资/借款`);
  if (pendingNonOpIncomeCount.value > 0) parts.push(`${pendingNonOpIncomeCount.value} 条营业外收入`);
  if (pendingCompanyPoolCount.value > 0) parts.push(`${pendingCompanyPoolCount.value} 条统筹资金入账`);
  if (pendingLegacyDebtOffsetCount.value > 0) parts.push(`${pendingLegacyDebtOffsetCount.value} 条老项目旧欠抵扣`);
  if (pendingPrincipalBackfillCount.value > 0) parts.push(`${pendingPrincipalBackfillCount.value} 条已归还本金补录`);
  if (pendingBankFeeCount.value > 0) parts.push(`${pendingBankFeeCount.value} 条历史银行扣费`);
  const detail = parts.length > 0 ? `（含 ${parts.join("、")}）` : "";
  return `当前共有 ${totalPendingBannerCount.value} 条待财务主管复核事项${detail}；复核通过前，系统余额仍按原有效登记显示。`;
});
const myReturnedItems = computed(() => {
  const items: Array<{
    key: string;
    title: string;
    subtitle: string;
    detailPath: string;
    editPath: string;
  }> = [];
  for (const item of returnedBackfills.value) {
    if (!item.canResubmit) continue;
    items.push({
      key: `ret-backfill:${item.id}`,
      title: `${item.accountName} · 线下补录（${item.code}）`,
      subtitle: `${item.businessTypeLabel} · ${formatYuanDisplay(item.paidAmountYuan)} · 付款日 ${item.paidOn}`,
      detailPath: `/线下已付补录/${encodeURIComponent(item.id)}`,
      editPath: `/线下已付补录/${encodeURIComponent(item.id)}/修改`
    });
  }
  for (const item of returnedCashReturns.value) {
    if (!item.canResubmit) continue;
    items.push({
      key: `ret-cr:${item.id}`,
      title: `${item.project?.name || "多项目混池（公司统筹）"} · 项目现金回流（${item.code}）`,
      subtitle: `实收 ${formatYuanDisplay(item.netCashReceivedYuan)} · 到账日 ${item.receivedOn}${item.returnReason ? ` · 退回原因：${item.returnReason}` : ""}`,
      detailPath: `/资金账户/项目现金回流/${encodeURIComponent(item.id)}`,
      editPath: `/资金账户/项目现金回流/${encodeURIComponent(item.id)}/修改`
    });
  }
  for (const item of returnedAdvances.value) {
    if (!item.canResubmit) continue;
    items.push({
      key: `ret-adv:${item.id}`,
      title: `${item.accountName} · 垫资/借款（${item.code}）`,
      subtitle: `本金 ${formatYuanDisplay(item.amountYuan)} · 到账日 ${item.receivedOn}${item.returnReason ? ` · 退回原因：${item.returnReason}` : ""}`,
      detailPath: `/资金账户/垫资借款/${encodeURIComponent(item.id)}`,
      editPath: `/资金账户/垫资借款/${encodeURIComponent(item.id)}/修改`
    });
  }
  for (const item of returnedNonOpIncomes.value) {
    if (!item.canResubmit) continue;
    items.push({
      key: `ret-noi:${item.id}`,
      title: `${item.accountName} · 营业外收入（${item.code}）`,
      subtitle: `${item.incomeCategoryLabel} · ${formatYuanDisplay(item.amountYuan)} · 到账日 ${item.receivedOn}${item.returnReason ? ` · 退回原因：${item.returnReason}` : ""}`,
      detailPath: `/资金账户/营业外收入/${encodeURIComponent(item.id)}`,
      editPath: `/资金账户/营业外收入/${encodeURIComponent(item.id)}/修改`
    });
  }
  for (const item of returnedCompanyPoolReceipts.value) {
    if (!item.canResubmit) continue;
    items.push({
      key: `ret-pool:${item.id}`,
      title: `${item.accountName} · 统筹资金入账（${item.code}）`,
      subtitle: `${item.receiptCategoryLabel} · ${formatYuanDisplay(item.amountYuan)} · 到账日 ${item.receivedOn}${item.returnReason ? ` · 退回原因：${item.returnReason}` : ""}`,
      detailPath: `/资金账户/统筹资金入账/${encodeURIComponent(item.id)}`,
      editPath: `/资金账户/统筹资金入账/${encodeURIComponent(item.id)}/修改`
    });
  }
  for (const item of returnedPrincipalBackfills.value) {
    if (!item.canResubmit) continue;
    const channelLabel =
      item.paymentChannel === "external_channel"
        ? (item.externalChannelLabel || "非系统外部渠道")
        : (item.accountName || item.paymentChannelLabel);
    const thirdPartyNote =
      item.thirdPartyPayeeEnabled && item.actualPayeeName
        ? ` · 第三方代收：${item.actualPayeeName}`
        : "";
    items.push({
      key: `ret-prb:${item.id}`,
      title: `${channelLabel} · 已归还本金补录（${item.code}）`,
      subtitle: `冲抵出资方：${item.contributorNameSnapshot}${thirdPartyNote} · ${formatYuanDisplay(item.amountYuan)} · 付款日 ${item.paidOn}${item.returnReason ? ` · 退回原因：${item.returnReason}` : ""}`,
      detailPath: `/资金账户/已归还本金补录/${encodeURIComponent(item.id)}`,
      editPath: `/资金账户/已归还本金补录/${encodeURIComponent(item.id)}/修改`
    });
  }
  for (const item of returnedBankFees.value) {
    if (!item.availableActions.canResubmit) continue;
    items.push({
      key: `ret-bf:${item.id}`,
      title: `${item.companyName} · 银行扣费（${item.code}）`,
      subtitle: `${item.feeCategoryLabel} · ${formatYuanDisplay(item.amountYuan)} · 扣费日 ${item.occurredOn}${item.returnReason ? ` · 退回原因：${item.returnReason}` : ""}`,
      detailPath: `/资金账户/银行扣费/${encodeURIComponent(item.id)}`,
      editPath: `/资金账户/银行扣费/${encodeURIComponent(item.id)}/修改`
    });
  }
  return items;
});
const targetMetrics = computed(() => {
  const row = targetReview.value;
  return row ? [
    { label: "本次核对余额", value: amount(row.balanceYuan) },
    { label: "核对日期", value: row.asOfDate },
    { label: "核对依据", value: row.evidenceReference },
    { label: "来源状态", value: !row.sources.length ? "未列明来源" : row.sources.some(source => source.sourceStatus === "pending") ? "来源待核对" : "已列明来源" }
  ] : [];
});
const projectOptions = computed(() => data.value.projects.map(project => ({ label: project.name, value: project.id })));
const projectName = (source: Pick<FundAccountSource, "projectStatus" | "projectId">) => source.projectStatus === "project" ? data.value.projects.find(project => project.id === source.projectId)?.name ?? "原登记项目" : source.projectStatus === "company_daily" ? "公司日常（不属于项目）" : "项目归属待核对";
const amount = (value: string | null) => value === null ? "余额待核对（未知）" : formatYuanDisplay(value);
let loadRevision = 0;
let tabBadgesRevision = 0;
let todoDetailsRevision = 0;
function clearTodoDetails() {
  pendingBackfills.value = [];
  returnedBackfills.value = [];
  pendingCashReturns.value = [];
  returnedCashReturns.value = [];
  pendingAdvances.value = [];
  returnedAdvances.value = [];
  pendingNonOpIncomes.value = [];
  returnedNonOpIncomes.value = [];
  pendingCompanyPoolReceipts.value = [];
  returnedCompanyPoolReceipts.value = [];
  pendingLegacyDebtOffsets.value = [];
  pendingPrincipalBackfills.value = [];
  returnedPrincipalBackfills.value = [];
  pendingBankFees.value = [];
  returnedBankFees.value = [];
  todoDetailsLoaded.value = false;
  todoDetailsError.value = "";
}
async function loadTodoDetails(badges: FundAccountTabBadges = tabBadges.value) {
  const ownRevision = ++todoDetailsRevision;
  const needReturned = canOperateFundTabs.value;
  const failedLabels: string[] = [];
  const runDetailTask = <T extends { items: unknown[] }>(
    enabled: boolean,
    label: string,
    request: () => Promise<T>,
    fallback: { items: T["items"] }
  ): Promise<{ ok: boolean; value: { items: T["items"] } }> => {
    if (!enabled) return Promise.resolve({ ok: true, value: fallback });
    return request().then(
      (value) => ({ ok: true, value }),
      () => {
        failedLabels.push(label);
        return { ok: false, value: fallback };
      }
    );
  };
  todoDetailsLoading.value = true;
  todoDetailsError.value = "";
  try {
    const [
      backfillRes,
      returnedBackfillRes,
      pendingCrRes,
      returnedCrRes,
      pendingAdvRes,
      returnedAdvRes,
      pendingNoiRes,
      returnedNoiRes,
      pendingPoolRes,
      returnedPoolRes,
      pendingLegacyOffsetRes,
      pendingPrbRes,
      returnedPrbRes,
      pendingBfRes,
      returnedBfRes
    ] = await Promise.all([
      runDetailTask(
        badges.offlineBackfills.pending > 0,
        "待复核线下补录",
        () => fetchOfflinePaidBackfills({ status: "pending_review" }),
        { items: [] as OfflineBackfillListItem[] }
      ),
      runDetailTask(
        needReturned && badges.offlineBackfills.returned > 0,
        "已退回线下补录",
        () => fetchOfflinePaidBackfills({ status: "returned" }),
        { items: [] as OfflineBackfillListItem[] }
      ),
      runDetailTask(
        badges.cashReturns.pending > 0,
        "待复核项目现金回流",
        () => fetchProjectCashReturns({ status: "pending_review", includeReversed: false }),
        { items: [] as ProjectCashReturnRecord[] }
      ),
      runDetailTask(
        needReturned && badges.cashReturns.returned > 0,
        "已退回项目现金回流",
        () => fetchProjectCashReturns({ status: "returned", includeReversed: false }),
        { items: [] as ProjectCashReturnRecord[] }
      ),
      runDetailTask(
        badges.advances.pending > 0,
        "待复核垫资借款",
        () => fetchFundAdvances({ status: "pending_review", includeReversed: false }),
        { items: [] as FundAdvanceRecord[] }
      ),
      runDetailTask(
        needReturned && badges.advances.returned > 0,
        "已退回垫资借款",
        () => fetchFundAdvances({ status: "returned", includeReversed: false }),
        { items: [] as FundAdvanceRecord[] }
      ),
      runDetailTask(
        badges.nonOpIncomes.pending > 0,
        "待复核营业外收入",
        () => fetchNonOperatingIncomes({ status: "pending_review", includeReversed: false }),
        { items: [] as NonOperatingIncomeRecord[] }
      ),
      runDetailTask(
        needReturned && badges.nonOpIncomes.returned > 0,
        "已退回营业外收入",
        () => fetchNonOperatingIncomes({ status: "returned", includeReversed: false }),
        { items: [] as NonOperatingIncomeRecord[] }
      ),
      runDetailTask(
        badges.companyPoolReceipts.pending > 0,
        "待复核统筹资金入账",
        () => fetchCompanyPoolReceipts({ status: "pending_review", includeReversed: false }),
        { items: [] as CompanyPoolReceiptRecord[] }
      ),
      runDetailTask(
        needReturned && badges.companyPoolReceipts.returned > 0,
        "已退回统筹资金入账",
        () => fetchCompanyPoolReceipts({ status: "returned", includeReversed: false }),
        { items: [] as CompanyPoolReceiptRecord[] }
      ),
      runDetailTask(
        badges.legacyDebtOffsets.pending > 0,
        "待复核老项目旧欠抵扣",
        () => fetchContractLegacyDebtOffsets({ status: "pending_review", includeReversed: false }),
        { items: [] as ContractLegacyDebtOffsetRecord[] }
      ),
      runDetailTask(
        badges.principalBackfills.pending > 0,
        "待复核已归还本金补录",
        () => fetchPrincipalRepaymentBackfills({ status: "pending_review", includeReversed: false }),
        { items: [] as PrincipalRepaymentBackfillRecord[] }
      ),
      runDetailTask(
        needReturned && badges.principalBackfills.returned > 0,
        "已退回已归还本金补录",
        () => fetchPrincipalRepaymentBackfills({ status: "returned", includeReversed: false }),
        { items: [] as PrincipalRepaymentBackfillRecord[] }
      ),
      runDetailTask(
        badges.bankFees.pending > 0,
        "待复核历史银行扣费",
        () => fetchBankFees({ status: "pending_review", includeReversed: false }),
        { items: [] as BankFeeRecord[] }
      ),
      runDetailTask(
        needReturned && badges.bankFees.returned > 0,
        "已退回历史银行扣费",
        () => fetchBankFees({ status: "returned", includeReversed: false }),
        { items: [] as BankFeeRecord[] }
      )
    ]);
    if (ownRevision !== todoDetailsRevision || isTargetReview.value) return;
    if (backfillRes.ok) pendingBackfills.value = Array.isArray(backfillRes.value?.items) ? backfillRes.value.items : [];
    if (returnedBackfillRes.ok) returnedBackfills.value = Array.isArray(returnedBackfillRes.value?.items) ? returnedBackfillRes.value.items : [];
    if (pendingCrRes.ok) pendingCashReturns.value = Array.isArray(pendingCrRes.value?.items) ? pendingCrRes.value.items : [];
    if (returnedCrRes.ok) returnedCashReturns.value = Array.isArray(returnedCrRes.value?.items) ? returnedCrRes.value.items : [];
    if (pendingAdvRes.ok) pendingAdvances.value = Array.isArray(pendingAdvRes.value?.items) ? pendingAdvRes.value.items : [];
    if (returnedAdvRes.ok) returnedAdvances.value = Array.isArray(returnedAdvRes.value?.items) ? returnedAdvRes.value.items : [];
    if (pendingNoiRes.ok) pendingNonOpIncomes.value = Array.isArray(pendingNoiRes.value?.items) ? pendingNoiRes.value.items : [];
    if (returnedNoiRes.ok) returnedNonOpIncomes.value = Array.isArray(returnedNoiRes.value?.items) ? returnedNoiRes.value.items : [];
    if (pendingPoolRes.ok) pendingCompanyPoolReceipts.value = Array.isArray(pendingPoolRes.value?.items) ? pendingPoolRes.value.items : [];
    if (returnedPoolRes.ok) returnedCompanyPoolReceipts.value = Array.isArray(returnedPoolRes.value?.items) ? returnedPoolRes.value.items : [];
    if (pendingLegacyOffsetRes.ok) pendingLegacyDebtOffsets.value = Array.isArray(pendingLegacyOffsetRes.value?.items) ? pendingLegacyOffsetRes.value.items : [];
    if (pendingPrbRes.ok) pendingPrincipalBackfills.value = Array.isArray(pendingPrbRes.value?.items) ? pendingPrbRes.value.items : [];
    if (returnedPrbRes.ok) returnedPrincipalBackfills.value = Array.isArray(returnedPrbRes.value?.items) ? returnedPrbRes.value.items : [];
    if (pendingBfRes.ok) pendingBankFees.value = Array.isArray(pendingBfRes.value?.items) ? pendingBfRes.value.items : [];
    if (returnedBfRes.ok) returnedBankFees.value = Array.isArray(returnedBfRes.value?.items) ? returnedBfRes.value.items : [];
    if (failedLabels.length > 0) {
      todoDetailsLoaded.value = false;
      todoDetailsError.value = `部分待办明细读取失败（${failedLabels.join("、")}），已保留原待办角标计数，请点击重试。`;
      return;
    }
    todoDetailsLoaded.value = true;
  } catch (failure) {
    if (ownRevision !== todoDetailsRevision || isTargetReview.value) return;
    todoDetailsLoaded.value = false;
    todoDetailsError.value = formatUnknownApiError(failure, "待办明细读取失败，已保留原待办角标计数，请点击重试。");
  } finally {
    if (ownRevision === todoDetailsRevision) todoDetailsLoading.value = false;
  }
}
async function retryTabBadges() {
  if (isTargetReview.value || tabBadgesRetrying.value) return;
  const ownBadges = ++tabBadgesRevision;
  tabBadgesRetrying.value = true;
  try {
    const badges = await fetchFundAccountTabBadges();
    if (ownBadges !== tabBadgesRevision || isTargetReview.value) return;
    tabBadges.value = normalizeTabBadges(badges);
    tabBadgesError.value = "";
    if (todoBannerExpanded.value) {
      await loadTodoDetails(tabBadges.value);
    } else {
      todoDetailsRevision += 1;
      clearTodoDetails();
    }
  } catch (failure) {
    if (ownBadges !== tabBadgesRevision || isTargetReview.value) return;
    tabBadgesError.value = formatUnknownApiError(failure, "待办角标数量读取失败，请点击重试。");
  } finally {
    if (ownBadges === tabBadgesRevision) tabBadgesRetrying.value = false;
  }
}
function toggleTodoBanner() {
  todoBannerExpanded.value = !todoBannerExpanded.value;
  if (todoBannerExpanded.value && !todoDetailsLoaded.value && !isTargetReview.value) {
    void loadTodoDetails();
  }
}
async function load() {
  const ownLoad = ++loadRevision;
  const targetRegistrationId = typeof route.params.registrationId === "string" ? route.params.registrationId : null;
  loading.value = true; error.value = "";
  try {
    if (targetRegistrationId) {
      activeView.value = "history";
      const receipt = await fetchFundReview(targetRegistrationId);
      if (ownLoad !== loadRevision || route.params.registrationId !== targetRegistrationId) return;
      if (!receipt.account) throw new Error("本次复核资料不完整，请刷新后重试");
      targetReview.value = receipt;
      data.value = { accounts: [receipt.account], projects: receipt.projects ?? [], notice: "本页仅显示本次复核和所需原有效登记，其他账户及无关历史不在本次办理范围内。" };
    } else {
      const ownBadges = ++tabBadgesRevision;
      const badgesPromise = fetchFundAccountTabBadges().then(
        (badges) => ({ ok: true as const, data: badges }),
        (failure) => ({ ok: false as const, error: failure })
      );
      const response = await fetchFundAccounts();
      if (ownLoad === loadRevision && !isTargetReview.value) data.value = response;
      const badgesOutcome = await badgesPromise;
      if (ownLoad !== loadRevision || ownBadges !== tabBadgesRevision || isTargetReview.value) return;
      if (badgesOutcome.ok) {
        tabBadges.value = normalizeTabBadges(badgesOutcome.data);
        tabBadgesError.value = "";
        if (todoBannerExpanded.value) {
          await loadTodoDetails(tabBadges.value);
        } else {
          todoDetailsRevision += 1;
          clearTodoDetails();
        }
      } else {
        tabBadgesError.value = formatUnknownApiError(badgesOutcome.error, "待办角标数量读取失败，请点击重试。");
        if (todoBannerExpanded.value) {
          await loadTodoDetails(tabBadges.value);
        }
      }
    }
  } catch (failure) { if (ownLoad === loadRevision) error.value = formatUnknownApiError(failure, "资金账户读取失败"); } finally { if (ownLoad === loadRevision) loading.value = false; }
}
let selectionRevision = 0;
let reviewRevision = 0;
const openingDialogBaseline = ref("");
function serializeOpeningDialog(): string {
  return JSON.stringify({
    balanceYuan: form.balanceYuan,
    asOfDate: form.asOfDate,
    evidenceReference: form.evidenceReference,
    reconciliationNote: form.reconciliationNote,
    reason: form.reason,
    claimInitialCustody: form.claimInitialCustody,
    coveredExecutionIds: coveredExecutionIds.value,
    coverageConfirmed: coverageConfirmed.value,
    sources: sources.value
  });
}
const hasUnsavedOpeningChanges = computed(
  () =>
    Boolean(openingDialogBaseline.value) &&
    serializeOpeningDialog() !== openingDialogBaseline.value
);
const openingUnsavedGuard = useUnsavedChangesGuard({
  isDirty: hasUnsavedOpeningChanges,
  message: "期初/余额核对弹窗中有未保存的填写内容，关闭后将丢失，确定要离开吗？"
});
async function open(account: FundAccount, kind: "opening" | "correction", draftReg: FundBalanceRegistration | null = null) {
  if (saving.value) return;
  editingDraftRegistration.value = draftReg;
  const revision = ++selectionRevision;
  try {
    const loadedAccount = await fetchFundAccount(account.scopeKey);
    if (revision !== selectionRevision) return;
    lineageOptions.value = loadedAccount.sources.map((original, no) => ({label: `原来源${no + 1}：${original.sourceName || "出资方待核对"} · ${original.amountYuan ? formatYuanDisplay(original.amountYuan) : "可用分摊待核对"}`, value: original.id!}));
    mode.value = kind; formError.value = ""; success.value = "";
    if (draftReg) {
      Object.assign(form, {
        balanceYuan: draftReg.balanceYuan ?? "",
        asOfDate: draftReg.asOfDate,
        evidenceReference: draftReg.evidenceReference,
        reconciliationNote: draftReg.reconciliationNote,
        reason: draftReg.reason,
        idempotencyKey: crypto.randomUUID(),
        claimInitialCustody: false
      });
      coveredExecutionIds.value = [...(draftReg.coveredExecutionIds ?? [])];
      coverageConfirmed.value = true;
      sources.value = draftReg.sources.map(source => ({
        amountYuan: source.amountYuan ?? "",
        sourceStatus: source.sourceStatus,
        sourceName: source.sourceName,
        projectStatus: source.projectStatus,
        projectId: source.projectId,
        previousSourceBatchId: source.previousSourceBatchId ?? null
      }));
    } else {
      Object.assign(form, {
        balanceYuan: kind === "correction" ? loadedAccount.balanceYuan ?? "" : "",
        asOfDate: today(),
        evidenceReference: "",
        reconciliationNote: "",
        reason: "",
        idempotencyKey: crypto.randomUUID(),
        claimInitialCustody: kind === "opening" && loadedAccount.kind === "public_cash" && Boolean(auth.user?.globalRoleKeys?.includes("comprehensive_director"))
      });
      coveredExecutionIds.value = []; coverageConfirmed.value = false;
      sources.value = kind === "correction" ? loadedAccount.sources.map(source => ({ amountYuan: source.amountYuan ?? "", sourceStatus: source.sourceStatus, sourceName: source.sourceName, projectStatus: source.projectStatus, projectId: source.projectId, previousSourceBatchId: source.id })) : [];
    }
    const permission = await fetchFundAccount(account.scopeKey);
    if (revision !== selectionRevision) return;
    if (permission.scopeKey !== loadedAccount.scopeKey || permission.currentRegistrationId !== loadedAccount.currentRegistrationId) throw new Error("原有效登记已变化，请刷新后重新核对，原依据不会被自动替换");
    editing.value = permission;
    openingDialogBaseline.value = serializeOpeningDialog();
  } catch (failure) { if (revision === selectionRevision) error.value = formatUnknownApiError(failure, "账户权限或余额已变化，请刷新后重试"); }
}
function addSource() { sources.value.push({ amountYuan: "", sourceStatus: "pending", sourceName: null, projectStatus: "pending", projectId: null, previousSourceBatchId: null }); }
const balanceInput = computed(() => ({
  ...form, scopeKey: editing.value!.scopeKey, balanceYuan: form.balanceYuan.trim() || null,
  sources: sources.value.map(source => ({ ...source, sourceName: source.sourceStatus === "known" ? source.sourceName : null, projectId: source.projectStatus === "project" ? source.projectId : null })),
  previousRegistrationId: editing.value!.currentRegistrationId ?? undefined,
  ...(mode.value === "opening" && editing.value?.kind === "public_cash" && form.claimInitialCustody ? { claimInitialCustody: true } : { claimInitialCustody: undefined }),
  ...(mode.value === "correction" ? {coveredExecutionIds:[...coveredExecutionIds.value]} : {})
}));
const openingFormErrorTick = ref(0);
watch(openingFormErrorTick, () => {
  if (!formError.value) return;
  void nextTick(() => {
    const dialogBody = openingFormErrorRef.value?.closest?.(".t-dialog__body");
    if (dialogBody) dialogBody.scrollTop = 0;
  });
});
const balanceFormValidationError = computed(() => {
  if (!form.asOfDate.trim()) return "请选择核对日期";
  if (!form.evidenceReference.trim()) return "请填写核对依据";
  if (!form.reconciliationNote.trim()) return "请填写核对说明";
  if (!form.reason.trim()) return "请填写登记或更正原因";
  return "";
});
async function submitOpeningBalance() {
  const validationError = balanceFormValidationError.value;
  if (validationError) { formError.value = validationError; openingFormErrorTick.value += 1; return; }
  saving.value = true; formError.value = "";
  const input = balanceInput.value;
  const request = registerFundOpening(input);
  await request.then(async () => {
    if (editing.value?.scopeKey === input.scopeKey && form.idempotencyKey === input.idempotencyKey) {
      editing.value = null;
      openingDialogBaseline.value = "";
    }
    success.value = "期初登记已保存，未新增收入，也未再次扣减历史支出"; await load();
  }, failure => { formError.value = formatUnknownApiError(failure, "登记失败，输入与重试凭据已保留"); openingFormErrorTick.value += 1; });
  saving.value = false;
}
async function submitCorrectionBalance() {
  const validationError = balanceFormValidationError.value;
  if (validationError) { formError.value = validationError; openingFormErrorTick.value += 1; return; }
  const coveredPaymentCount = coverageOptions.value.length;
  const coverageWasConfirmed = coverageConfirmed.value;
  if (coveredPaymentCount && !coverageWasConfirmed) { formError.value = "请明确本次核对金额已包含的实付清单，并确认未勾选实付继续扣减"; openingFormErrorTick.value += 1; return; }
  saving.value = true; formError.value = "";
  const input = balanceInput.value;
  const request = requestFundCorrection(input);
  await request.then(async () => {
    if (editing.value?.scopeKey === input.scopeKey && form.idempotencyKey === input.idempotencyKey) {
      editing.value = null;
      openingDialogBaseline.value = "";
    }
    success.value = "余额核对更正已提交，财务主管复核前有效余额保持原登记"; await load();
  }, failure => { formError.value = formatUnknownApiError(failure, "登记失败，输入与重试凭据已保留"); openingFormErrorTick.value += 1; });
  saving.value = false;
}
async function openReview(row: FundBalanceRegistration) {
  if (saving.value) return;
  const revision = ++reviewRevision;
  try {
    const loadedRegistration = await fetchFundReview(row.id);
    if (revision !== reviewRevision) return;
    review.value = loadedRegistration;
    reviewNote.value = ""; selfReviewReason.value = ""; reviewCommandKey.value = crypto.randomUUID(); password.value = ""; formError.value = "";
  } catch (failure) { if (revision === reviewRevision) error.value = formatUnknownApiError(failure, "更正权限或状态已变化，请刷新后重试"); }
}
const reviewInput = computed(() => ({ expectedApprovalInstanceId: review.value!.approvalInstanceId!, idempotencyKey: reviewCommandKey.value, reviewNote: reviewNote.value, selfReviewReason: review.value!.requiresSelfPassword ? selfReviewReason.value : undefined, confirmationPassword: review.value!.requiresSelfPassword ? password.value : undefined }));
async function confirm() {
  saving.value = true; formError.value = "";
  const registrationId = review.value!.id;
  const request = confirmFundCorrection(registrationId, reviewInput.value);
  await request.then(async () => {
    if (review.value?.id === registrationId) { review.value = null; password.value = ""; }
    success.value = "余额核对更正已复核，原登记与来源记录继续保留";
    await refreshAfterReview();
    if (getActiveStoreRegistry()) {
      await useContinuousApprovalStore().notifyActionCompleted(
        {
          action: "confirm",
          businessType: "fund_account_balance_registration",
          businessId: registrationId,
          routeFullPath: route.fullPath ?? ""
        },
        { userId: auth.user?.id }
      );
    }
  }, async failure => {
    if (getActiveStoreRegistry()) {
      const stolen = await useContinuousApprovalStore().handleActionErrorAndCheckStolen(failure, {
        action: "confirm",
        businessType: "fund_account_balance_registration",
        businessId: registrationId,
        routeFullPath: route.fullPath ?? ""
      });
      if (stolen.handledAsStolen) {
        if (review.value?.id === registrationId) { review.value = null; password.value = ""; }
        formError.value = "";
        return;
      }
    }
    formError.value = formatUnknownApiError(failure, "复核失败，请核对后重试");
  });
  saving.value = false;
}
async function returnBalanceCorrection() {
  saving.value = true; formError.value = "";
  const registrationId = review.value!.id;
  const request = returnFundCorrection(registrationId, reviewInput.value);
  await request.then(async () => {
    if (review.value?.id === registrationId) { review.value = null; password.value = ""; }
    success.value = "更正已退回，原有效余额保持不变；制单人可补齐依据后重新登记";
    await refreshAfterReview();
    if (getActiveStoreRegistry()) {
      await useContinuousApprovalStore().notifyActionCompleted(
        {
          action: "return",
          businessType: "fund_account_balance_registration",
          businessId: registrationId,
          routeFullPath: route.fullPath ?? ""
        },
        { userId: auth.user?.id }
      );
    }
  }, async failure => {
    if (getActiveStoreRegistry()) {
      const stolen = await useContinuousApprovalStore().handleActionErrorAndCheckStolen(failure, {
        action: "return",
        businessType: "fund_account_balance_registration",
        businessId: registrationId,
        routeFullPath: route.fullPath ?? ""
      });
      if (stolen.handledAsStolen) {
        if (review.value?.id === registrationId) { review.value = null; password.value = ""; }
        formError.value = "";
        return;
      }
    }
    formError.value = formatUnknownApiError(failure, "退回失败，请保留输入后重试");
  });
  saving.value = false;
}
async function withdrawFundCorrectionWithCapability(
  registrationId: string,
  payload: Parameters<typeof withdrawFundCorrection>[1]
) {
  const capability = await fetchFundBalanceRegistration(registrationId);
  const operationAllowed = capability.canWithdraw;
  if (!operationAllowed) throw new Error("当前余额更正单状态或岗位无权撤回");
  return withdrawFundCorrection(registrationId, payload);
}
async function updateFundCorrectionDraftWithCapability(
  registrationId: string,
  payload: Parameters<typeof updateFundCorrectionDraft>[1]
) {
  const capability = await fetchFundBalanceRegistration(registrationId);
  const operationAllowed = capability.canEditDraft;
  if (!operationAllowed) throw new Error("当前余额更正单状态或岗位不允许编辑草稿");
  return updateFundCorrectionDraft(registrationId, payload);
}
async function resubmitFundCorrectionWithCapability(
  registrationId: string,
  payload: Parameters<typeof resubmitFundCorrection>[1]
) {
  const capability = await fetchFundBalanceRegistration(registrationId);
  const operationAllowed = capability.canResubmit;
  if (!operationAllowed) throw new Error("当前余额更正单状态或岗位不允许重新提交");
  return resubmitFundCorrection(registrationId, payload);
}
async function abandonFundCorrectionWithCapability(
  registrationId: string,
  payload: Parameters<typeof abandonFundCorrection>[1]
) {
  const capability = await fetchFundBalanceRegistration(registrationId);
  const operationAllowed = capability.canAbandon;
  if (!operationAllowed) throw new Error("当前余额更正单状态或岗位不允许放弃草稿");
  return abandonFundCorrection(registrationId, payload);
}
async function openDraftEditById(registrationId: string) {
  if (saving.value) return;
  try {
    const currentReg = await fetchFundBalanceRegistration(registrationId);
    const ownerAccount = data.value.accounts.find(acc => acc.history.some(h => h.id === registrationId));
    if (!ownerAccount) throw new Error("未找到对应的资金账户，请刷新后重试");
    await open(ownerAccount, "correction", currentReg);
  } catch (failure) {
    error.value = formatUnknownApiError(failure, "草稿状态已变化，请刷新后重试");
  }
}
async function saveCorrectionDraftOnly() {
  const draft = editingDraftRegistration.value;
  if (!draft) return;
  const validationError = balanceFormValidationError.value;
  if (validationError) { formError.value = validationError; openingFormErrorTick.value += 1; return; }
  saving.value = true; formError.value = "";
  const input = balanceInput.value;
  try {
    await updateFundCorrectionDraftWithCapability(draft.id, {
      balanceYuan: input.balanceYuan,
      asOfDate: input.asOfDate,
      evidenceReference: input.evidenceReference,
      reconciliationNote: input.reconciliationNote,
      reason: input.reason,
      sources: input.sources,
      coveredExecutionIds: [...coveredExecutionIds.value]
    });
    editing.value = null;
    editingDraftRegistration.value = null;
    openingDialogBaseline.value = "";
    success.value = "余额核对更正草稿已保存";
    await load();
  } catch (failure) {
    formError.value = formatUnknownApiError(failure, "保存草稿失败，请核对填写内容后重试");
    openingFormErrorTick.value += 1;
  } finally {
    saving.value = false;
  }
}
async function submitCorrectionDraftResubmit() {
  const draft = editingDraftRegistration.value;
  if (!draft) return;
  const validationError = balanceFormValidationError.value;
  if (validationError) { formError.value = validationError; openingFormErrorTick.value += 1; return; }
  const coveredPaymentCount = coverageOptions.value.length;
  const coverageWasConfirmed = coverageConfirmed.value;
  if (coveredPaymentCount && !coverageWasConfirmed) { formError.value = "请明确本次核对金额已包含的实付清单，并确认未勾选实付继续扣减"; openingFormErrorTick.value += 1; return; }
  saving.value = true; formError.value = "";
  const input = balanceInput.value;
  try {
    await resubmitFundCorrectionWithCapability(draft.id, {
      balanceYuan: input.balanceYuan,
      asOfDate: input.asOfDate,
      evidenceReference: input.evidenceReference,
      reconciliationNote: input.reconciliationNote,
      reason: input.reason,
      sources: input.sources,
      coveredExecutionIds: [...coveredExecutionIds.value]
    });
    editing.value = null;
    editingDraftRegistration.value = null;
    openingDialogBaseline.value = "";
    success.value = "余额核对更正草稿已重新提交复核，财务主管复核前有效余额保持原登记";
    window.dispatchEvent(new CustomEvent("jg-work-items-sync"));
    await load();
  } catch (failure) {
    formError.value = formatUnknownApiError(failure, "重新提交复核失败，请核对填写内容后重试");
    openingFormErrorTick.value += 1;
  } finally {
    saving.value = false;
  }
}
async function openAbandonById(registrationId: string) {
  if (saving.value) return;
  const revision = ++reviewRevision;
  try {
    const current = await fetchFundBalanceRegistration(registrationId);
    if (revision !== reviewRevision) return;
    abandonTarget.value = current;
    abandonReason.value = "";
    formError.value = "";
  } catch (failure) {
    if (revision === reviewRevision) error.value = formatUnknownApiError(failure, "草稿状态已变化，请刷新后重试");
  }
}
function closeAbandon() {
  if (!saving.value) {
    abandonTarget.value = null;
    abandonReason.value = "";
  }
}
async function confirmAbandonCorrection() {
  const target = abandonTarget.value;
  if (!target) return;
  saving.value = true; formError.value = "";
  try {
    await abandonFundCorrectionWithCapability(target.id, abandonReason.value.trim() ? { reason: abandonReason.value.trim() } : {});
    abandonTarget.value = null;
    abandonReason.value = "";
    success.value = "余额核对更正草稿已放弃，原有效余额保持不变";
    window.dispatchEvent(new CustomEvent("jg-work-items-sync"));
    await refreshAfterReview();
  } catch (failure) {
    formError.value = formatUnknownApiError(failure, "放弃草稿失败，请刷新后重试");
  } finally {
    saving.value = false;
  }
}
async function openWithdrawal(row: FundBalanceRegistration) {
  if (saving.value) return;
  const revision = ++reviewRevision;
  try {
    const current = await fetchFundBalanceRegistration(row.id);
    if (revision !== reviewRevision) return;
    withdrawal.value = current; withdrawalCommandKey.value = crypto.randomUUID(); formError.value = "";
  } catch (failure) { if (revision === reviewRevision) error.value = formatUnknownApiError(failure, "撤回权限或状态已变化，请刷新后重试"); }
}
const withdrawalFacts = computed<ApprovalWithdrawFact[]>(() => {
  const current = withdrawal.value;
  if (!current) return [];
  return [
    { label: "核对日期", value: current.asOfDate },
    { label: "拟核对余额", value: amount(current.balanceYuan), emphasis: true },
    { label: "更正原因", value: current.reason }
  ];
});
async function withdrawBalanceCorrection(reasonText = "") {
  saving.value = true; formError.value = "";
  const registrationId = withdrawal.value!.id;
  const trimmed = reasonText.trim();
  const request = withdrawFundCorrectionWithCapability(registrationId, {
    expectedApprovalInstanceId: withdrawal.value!.approvalInstanceId!,
    idempotencyKey: withdrawalCommandKey.value,
    ...(trimmed ? { reviewNote: trimmed } : {})
  });
  await request.then(async () => {
    if (withdrawal.value?.id === registrationId) { withdrawal.value = null; }
    success.value = "更正已撤回至草稿状态，您可在流水记录中继续编辑重提或放弃；原有效余额保持不变";
    window.dispatchEvent(new CustomEvent("jg-work-items-sync"));
    await refreshAfterReview();
  }, failure => { formError.value = formatUnknownApiError(failure, "撤回失败，请保留输入和办理凭据后重试"); });
  saving.value = false;
}
async function openEvidence(row: FundBalanceRegistration) {
  try { evidence.value = await fetchFundBalanceRegistration(row.id); }
  catch (failure) { error.value = formatUnknownApiError(failure, "签批凭据读取失败"); }
}
function findHistoryRowById(registrationId: string): FundBalanceRegistration | null {
  return history.value.find(entry => entry.row.id === registrationId)?.row ?? null;
}
function openAccountLedger(scopeKey: string, includeNonEffective = false) {
  ledgerScopeKey.value = scopeKey;
  ledgerIncludeNonEffective.value = includeNonEffective;
  activeView.value = "history";
}
function canBackfillAccount(account: FundAccount): boolean {
  if (!account.currentRegistrationId) return false;
  const roles = new Set([
    ...(auth.user?.globalRoleKeys ?? []),
    ...(auth.user?.roleKeys ?? [])
  ]);
  if (account.kind === "public_cash") {
    return roles.has("comprehensive_director") || roles.has("finance_staff") || roles.has("finance_director");
  }
  return roles.has("finance_staff") || roles.has("finance_director");
}
function openOfflineBackfill(scopeKey: string) {
  void router.push({ path: "/线下已付补录/新建", query: { account: scopeKey } });
}
function openBankFeeCreate(scopeKey: string) {
  void router.push({ path: "/资金账户/银行扣费/新建", query: { account: scopeKey } });
}
function openOfflineBackfillDetail(id: string) {
  void router.push(`/线下已付补录/${encodeURIComponent(id)}`);
}
function openNonOperatingIncomeCreate() {
  void router.push("/资金账户/营业外收入/新建");
}
function openCompanyPoolReceiptCreate() {
  void router.push("/资金账户/统筹资金入账/新建");
}
function openCashReturnCreate() {
  void router.push("/资金账户/项目现金回流/新建");
}
function handleReceiptShortcut(option: DropdownOption) {
  if (option.value === "cash-return") openCashReturnCreate();
  else if (option.value === "non-operating-income") openNonOperatingIncomeCreate();
  else if (option.value === "company-pool-receipt") openCompanyPoolReceiptCreate();
}
function openInternalBankLedger() {
  void router.push("/资金账户/内部银行总表");
}
function openFundReceiptRoute(path: string) {
  if (path.startsWith("/资金账户/") || path.startsWith("/线下已付补录/")) {
    void router.push(path);
    return;
  }
  openRouteInNewTab(router, path);
}
function resumeFormDraft(draft: UserFormDraftSummary) {
  void router.push(buildUserFormDraftRoutePath(draft.formKey, draft.id));
}
function openEvidenceById(registrationId: string) {
  const row = findHistoryRowById(registrationId);
  if (row) void openEvidence(row);
}
function openReviewById(registrationId: string) {
  const row = findHistoryRowById(registrationId);
  if (row) void openReview(row);
}
function openWithdrawalById(registrationId: string) {
  const row = findHistoryRowById(registrationId);
  if (row) void openWithdrawal(row);
}
function openLedgerDetail(detailPath: string) {
  if (detailPath.startsWith("/资金账户?tab=")) {
    const tab = detailPath.slice("/资金账户?tab=".length).split("&")[0];
    if (
      VALID_FUND_TABS.has(tab) &&
      (canOperateFundTabs.value ||
        READONLY_FUND_TABS.has(tab) ||
        (canViewTransfersCustodyTab.value && (tab === "transfers" || tab === "handover")))
    ) {
      activeView.value = tab;
      return;
    }
    return;
  }
  if (detailPath.startsWith("/资金账户/") || detailPath.startsWith("/线下已付补录/")) {
    void router.push(detailPath);
    return;
  }
  openRouteInNewTab(router, detailPath);
}
function closeEvidence() { evidence.value = null; }
async function refreshAfterReview() {
  if (isTargetReview.value) { processedTarget.value = true; data.value = { accounts: [], projects: [], notice: "本次已办理。已保存的签批和余额结果不会因重复点击再次生效。" }; }
  else await load();
}
function closeWithdrawal() { if (!saving.value) { reviewRevision++; withdrawal.value = null; } }
async function closeEditing() {
  if (saving.value) return;
  const allow = await openingUnsavedGuard.requestClose();
  if (!allow) return;
  selectionRevision++;
  editing.value = null;
  openingDialogBaseline.value = "";
}
function closeReview() { if (!saving.value) { reviewRevision++; review.value = null; } }
watch(
  () => [
    route.query.tab,
    route.query.account,
    route.query.includeNonEffective,
    route.query.businessKindGroup,
    route.query.dateFrom,
    route.query.dateTo,
    route.query.q
  ],
  ([tab, account, includeNonEffective, businessKindGroup, dateFrom, dateTo, keyword]) => {
    if (!isTargetReview.value && typeof tab === "string" && VALID_FUND_TABS.has(tab)) {
      activeView.value = normalizeAllowedTab(tab);
    }
    if (!isTargetReview.value && typeof account === "string") {
      ledgerScopeKey.value = account;
    }
    if (!isTargetReview.value && includeNonEffective === "1") {
      ledgerIncludeNonEffective.value = true;
    }
    if (!isTargetReview.value && typeof businessKindGroup === "string") {
      ledgerInitialBusinessKindGroup.value = normalizeLedgerBusinessKindQuery(businessKindGroup);
    }
    if (!isTargetReview.value && typeof dateFrom === "string") {
      ledgerInitialDateFrom.value = normalizeLedgerDateQuery(dateFrom);
    }
    if (!isTargetReview.value && typeof dateTo === "string") {
      ledgerInitialDateTo.value = normalizeLedgerDateQuery(dateTo);
    }
    if (!isTargetReview.value && typeof keyword === "string") {
      ledgerInitialKeyword.value = keyword.trim();
    }
  }
);
watch(activeView, (nextTab) => {
  if (!isTargetReview.value && typeof router.replace === "function" && route.query.tab !== nextTab) {
    void router.replace({ query: { ...route.query, tab: nextTab } });
  }
});
watch(
  () => route.params.registrationId,
  () => {
    selectionRevision++;
    reviewRevision++;
    editing.value = null;
    editingDraftRegistration.value = null;
    openingDialogBaseline.value = "";
    review.value = null;
    reviewNote.value = "";
    selfReviewReason.value = "";
    password.value = "";
    withdrawal.value = null;
    abandonTarget.value = null;
    abandonReason.value = "";
    formError.value = "";
    error.value = "";
    success.value = "";
    processedTarget.value = false;
    targetReview.value = null;
    data.value = { accounts: [], projects: [], notice: "" };
    void load();
  }
);
onMounted(load);
</script>

<template>
  <JgWorkbenchShell
    :title="isTargetReview ? '本次余额核对复核' : '资金账户'"
    :description="isTargetReview ? targetReview?.account?.name : '管理各公司账户余额与收款入账；公司间互转请至「公司互转台账」，对外借款请至「借款总台账」，明细流水请查「资金对账流水」。'"
  >
    <t-alert
      v-if="error"
      theme="error"
      :message="error"
    />
    <t-alert
      v-if="!isTargetReview && tabBadgesError"
      theme="error"
      :message="tabBadgesError"
      aria-label="待办角标读取失败提醒"
    >
      <template #operation>
        <t-button
          variant="outline"
          size="small"
          :loading="tabBadgesRetrying"
          @click="retryTabBadges"
        >
          重试
        </t-button>
      </template>
    </t-alert>
    <t-alert
      v-if="success"
      theme="success"
      :message="success"
    />
    <t-alert
      v-if="!isTargetReview && isAccountantReadonly"
      theme="info"
      message="当前为会计只读查账视图：可查阅全部资金账户余额、项目现金回流、垫资与借款、营业外收入、待归还本金及完整业务明细账并导出 Excel（.xlsx）对账单。"
    />
    <PublicCashCustodianSetupAlert
      :visible="!isTargetReview && publicCashNeedsCustodianSetup && activeView !== 'handover'"
      action-context="登记公共现金实付和项目现金回流"
      inline-action
      @action="activeView = 'handover'"
    />
    <JgMetricStrip
      v-if="!isTargetReview && (data.accounts.length > 0 || !loading)"
      :items="poolSummaryItems"
      aria-label="集团资金总池汇总"
      data-testid="fund-accounts-pool-summary"
    />
    <div
      v-if="!isTargetReview"
      class="fund-accounts__top-actions"
    >
      <FundAccountAdvanceReceipt
        v-if="!isTargetReview"
        :accounts="data.accounts"
        :projects="data.projects"
        :project-id="typeof route.query.advanceForProject === 'string' ? route.query.advanceForProject : undefined"
        @saved="load"
      />
      <t-dropdown
        v-if="activeGroup !== 'receipts' && receiptShortcutOptions.length > 0"
        :options="receiptShortcutOptions"
        trigger="click"
        @click="handleReceiptShortcut"
      >
        <t-button
          variant="outline"
          data-testid="fund-accounts-receipt-shortcuts-btn"
        >
          其他收款入账（含历史收款补录）
        </t-button>
      </t-dropdown>
      <t-button
        v-if="canViewInternalBank"
        theme="primary"
        variant="outline"
        data-testid="fund-accounts-internal-bank-btn"
        @click="openInternalBankLedger"
      >
        集团资金池与项目内部银行总表
      </t-button>
    </div>
    <section
      v-if="!isTargetReview && (totalTodoBannerCount > 0 || todoDetailsError)"
      class="fund-accounts__todo-summary"
      aria-label="资金待办摘要提醒"
    >
      <div class="fund-accounts__todo-summary-bar">
        <div class="fund-accounts__todo-summary-meta">
          <JgStatusTag
            v-if="totalPendingBannerCount > 0"
            :label="`待财务主管复核 ${totalPendingBannerCount}`"
            tone="warning"
            size="small"
          />
          <JgStatusTag
            v-if="totalReturnedBadgeCount > 0"
            :label="`已退回待修改 ${totalReturnedBadgeCount}`"
            tone="danger"
            size="small"
          />
          <span class="fund-accounts__todo-summary-text">{{ collapsedTodoSummary }}</span>
        </div>
        <div class="fund-accounts__actions">
          <t-button
            variant="outline"
            size="small"
            :aria-expanded="todoBannerExpanded"
            :loading="todoDetailsLoading"
            @click="toggleTodoBanner"
          >
            {{ todoBannerExpanded ? '收起待办明细' : '展开待办明细' }}
          </t-button>
        </div>
      </div>

      <t-alert
        v-if="todoBannerExpanded && todoDetailsError"
        theme="error"
        :message="todoDetailsError"
        aria-label="待办明细读取失败提醒"
      >
        <template #operation>
          <t-button
            variant="outline"
            size="small"
            :loading="todoDetailsLoading"
            @click="loadTodoDetails()"
          >
            重试
          </t-button>
        </template>
      </t-alert>

      <div
        v-if="todoBannerExpanded && todoDetailsLoading && !todoDetailsLoaded"
        class="fund-accounts__pending-banner"
        aria-busy="true"
      >
        <t-skeleton
          animation="gradient"
          :loading="true"
          theme="paragraph"
        />
      </div>

      <section
        v-if="todoBannerExpanded && !todoDetailsLoading && totalPendingBannerCount > 0"
        class="fund-accounts__pending-banner"
        aria-label="待财务主管复核提醒"
      >
        <header class="fund-accounts__pending-banner-head">
          <JgStatusTag
            label="待财务主管复核"
            tone="warning"
            size="small"
          />
          <span>{{ pendingBannerSummary }}</span>
        </header>
        <ul class="fund-accounts__pending-list">
          <li
            v-for="entry in pendingReviewEntries"
            :key="entry.row.id"
            class="fund-accounts__pending-item"
          >
            <div class="fund-accounts__pending-meta">
              <strong>{{ entry.account.name }}</strong>
              <span>拟更正为 {{ amount(entry.row.balanceYuan) }} · 核对日期 {{ entry.row.asOfDate }} · 登记人：{{ entry.row.createdByName || '原登记人员' }}</span>
              <span v-if="entry.row.pendingConfiguration">财务主管待配置，保留原登记等待补岗复核</span>
            </div>
            <div class="fund-accounts__actions">
              <t-button
                v-if="entry.row.canConfirm"
                theme="primary"
                size="small"
                @click="openReview(entry.row)"
              >
                处理复核
              </t-button>
              <t-button
                variant="outline"
                size="small"
                @click="openAccountLedger(entry.account.scopeKey, true)"
              >
                查看核对记录
              </t-button>
            </div>
          </li>
          <li
            v-for="item in pendingBackfills"
            :key="`backfill:${item.id}`"
            class="fund-accounts__pending-item"
          >
            <div class="fund-accounts__pending-meta">
              <strong>{{ item.accountName }} · 线下补录（{{ item.code }}）</strong>
              <span>{{ item.businessTypeLabel }} · 实付 {{ formatYuanDisplay(item.paidAmountYuan) }} · 付款日 {{ item.paidOn }} · 制单人：{{ item.createdByName }} · {{ item.summary }}</span>
            </div>
            <div class="fund-accounts__actions">
              <t-button
                v-if="item.canConfirm"
                theme="primary"
                size="small"
                @click="openOfflineBackfillDetail(item.id)"
              >
                去复核补录单
              </t-button>
              <t-button
                v-else
                variant="outline"
                size="small"
                @click="openOfflineBackfillDetail(item.id)"
              >
                查看补录详情
              </t-button>
            </div>
          </li>
          <li
            v-for="item in pendingCashReturns"
            :key="`cr:${item.id}`"
            class="fund-accounts__pending-item"
          >
            <div class="fund-accounts__pending-meta">
              <strong>{{ item.project?.name || '多项目混池（公司统筹）' }} · 项目现金回流（{{ item.code }}）</strong>
              <span>实收现金 {{ formatYuanDisplay(item.netCashReceivedYuan) }} · 到账日 {{ item.receivedOn }} · 制单人：{{ item.createdByName }}</span>
            </div>
            <div class="fund-accounts__actions">
              <t-button
                :theme="item.canConfirm ? 'primary' : 'default'"
                :variant="item.canConfirm ? 'base' : 'outline'"
                size="small"
                @click="openFundReceiptRoute(`/资金账户/项目现金回流/${encodeURIComponent(item.id)}`)"
              >
                {{ item.canConfirm ? '去复核回流单' : '查看回流详情' }}
              </t-button>
            </div>
          </li>
          <li
            v-for="item in pendingAdvances"
            :key="`adv:${item.id}`"
            class="fund-accounts__pending-item"
          >
            <div class="fund-accounts__pending-meta">
              <strong>{{ item.accountName }} · 垫资/借款（{{ item.code }}）</strong>
              <span>本金 {{ formatYuanDisplay(item.amountYuan) }} · 出资方：{{ item.contributorNameSnapshot || '待核对' }} · 到账日 {{ item.receivedOn }} · 制单人：{{ item.createdByName }}</span>
            </div>
            <div class="fund-accounts__actions">
              <t-button
                :theme="item.canConfirm ? 'primary' : 'default'"
                :variant="item.canConfirm ? 'base' : 'outline'"
                size="small"
                @click="openFundReceiptRoute(`/资金账户/垫资借款/${encodeURIComponent(item.id)}`)"
              >
                {{ item.canConfirm ? '去复核垫资单' : '查看垫资详情' }}
              </t-button>
            </div>
          </li>
          <li
            v-for="item in pendingNonOpIncomes"
            :key="`noi:${item.id}`"
            class="fund-accounts__pending-item"
          >
            <div class="fund-accounts__pending-meta">
              <strong>{{ item.accountName }} · 营业外收入（{{ item.code }}）</strong>
              <span>{{ item.incomeCategoryLabel }} · 实收 {{ formatYuanDisplay(item.amountYuan) }} · 到账日 {{ item.receivedOn }} · 制单人：{{ item.createdByName }}</span>
            </div>
            <div class="fund-accounts__actions">
              <t-button
                :theme="item.canConfirm ? 'primary' : 'default'"
                :variant="item.canConfirm ? 'base' : 'outline'"
                size="small"
                @click="openFundReceiptRoute(`/资金账户/营业外收入/${encodeURIComponent(item.id)}`)"
              >
                {{ item.canConfirm ? '去复核收入单' : '查看收入详情' }}
              </t-button>
            </div>
          </li>
          <li
            v-for="item in pendingCompanyPoolReceipts"
            :key="`pool:${item.id}`"
            class="fund-accounts__pending-item"
          >
            <div class="fund-accounts__pending-meta">
              <strong>{{ item.accountName }} · 统筹资金入账（{{ item.code }}）</strong>
              <span>{{ item.receiptCategoryLabel }} · {{ formatYuanDisplay(item.amountYuan) }} · 到账日 {{ item.receivedOn }} · 制单人：{{ item.createdByName }}</span>
            </div>
            <div class="fund-accounts__actions">
              <t-button
                :theme="item.canConfirm ? 'primary' : 'default'"
                :variant="item.canConfirm ? 'base' : 'outline'"
                size="small"
                @click="openFundReceiptRoute(`/资金账户/统筹资金入账/${encodeURIComponent(item.id)}`)"
              >
                {{ item.canConfirm ? '去复核统筹单' : '查看统筹详情' }}
              </t-button>
            </div>
          </li>
          <li
            v-for="item in pendingLegacyDebtOffsets"
            :key="`ldo:${item.id}`"
            class="fund-accounts__pending-item"
          >
            <div class="fund-accounts__pending-meta">
              <strong>{{ item.project.name }} · 老项目旧欠抵扣（{{ item.code }}）</strong>
              <span>所抵老项目：{{ item.legacyProjectName }} · 供应商：{{ item.supplierName }} · {{ formatYuanDisplay(item.amountYuan) }}</span>
            </div>
            <div class="fund-accounts__actions">
              <t-button
                :theme="item.canConfirm ? 'primary' : 'default'"
                :variant="item.canConfirm ? 'base' : 'outline'"
                size="small"
                @click="openFundReceiptRoute(`/合同管理/老项目旧欠抵扣/${encodeURIComponent(item.id)}`)"
              >
                {{ item.canConfirm ? '去复核抵扣单' : '查看抵扣详情' }}
              </t-button>
            </div>
          </li>
          <li
            v-for="item in pendingPrincipalBackfills"
            :key="`prb:${item.id}`"
            class="fund-accounts__pending-item"
          >
            <div class="fund-accounts__pending-meta">
              <strong>{{ item.paymentChannel === 'external_channel' ? (item.externalChannelLabel || '非系统外部渠道') : (item.accountName || item.paymentChannelLabel) }} · 已归还本金补录（{{ item.code }}）</strong>
              <span>
                冲抵出资方：{{ item.contributorNameSnapshot }}
                <template v-if="item.thirdPartyPayeeEnabled && item.actualPayeeName">
                  （第三方代收：{{ item.actualPayeeName }}）
                </template>
                · 归还 {{ formatYuanDisplay(item.amountYuan) }} · 付款日 {{ item.paidOn }} · 制单人：{{ item.createdByName }}
              </span>
            </div>
            <div class="fund-accounts__actions">
              <t-button
                :theme="item.canConfirm ? 'primary' : 'default'"
                :variant="item.canConfirm ? 'base' : 'outline'"
                size="small"
                @click="openFundReceiptRoute(`/资金账户/已归还本金补录/${encodeURIComponent(item.id)}`)"
              >
                {{ item.canConfirm ? '去复核本金补录' : '查看本金补录详情' }}
              </t-button>
            </div>
          </li>
          <li
            v-for="item in pendingBankFees"
            :key="`bf:${item.id}`"
            class="fund-accounts__pending-item"
          >
            <div class="fund-accounts__pending-meta">
              <strong>{{ item.companyName }} · 历史银行扣费（{{ item.code }}）</strong>
              <span>
                {{ item.feeCategoryLabel }} · {{ formatYuanDisplay(item.amountYuan) }} · 扣费日 {{ item.occurredOn }} · 制单人：{{ item.createdBy.name }}
              </span>
            </div>
            <div class="fund-accounts__actions">
              <t-button
                :theme="item.availableActions.canConfirm ? 'primary' : 'default'"
                :variant="item.availableActions.canConfirm ? 'base' : 'outline'"
                size="small"
                @click="openFundReceiptRoute(`/资金账户/银行扣费/${encodeURIComponent(item.id)}`)"
              >
                {{ item.availableActions.canConfirm ? '去复核银行扣费' : '查看银行扣费详情' }}
              </t-button>
            </div>
          </li>
        </ul>
      </section>

      <section
        v-if="todoBannerExpanded && !todoDetailsLoading && myReturnedItems.length > 0"
        class="fund-accounts__pending-banner"
        aria-label="已退回待修改提醒"
      >
        <header class="fund-accounts__pending-banner-head">
          <JgStatusTag
            label="已退回待修改"
            tone="danger"
            size="small"
          />
          <span>你有 {{ myReturnedItems.length }} 条被财务主管退回的历史收支补录单，可修改重提或进入详情作废放弃。</span>
        </header>
        <ul class="fund-accounts__pending-list">
          <li
            v-for="item in myReturnedItems"
            :key="item.key"
            class="fund-accounts__pending-item"
          >
            <div class="fund-accounts__pending-meta">
              <strong>{{ item.title }}</strong>
              <span>{{ item.subtitle }}</span>
            </div>
            <div class="fund-accounts__actions">
              <t-button
                theme="primary"
                size="small"
                @click="openFundReceiptRoute(item.editPath)"
              >
                修改并重提
              </t-button>
              <t-button
                variant="outline"
                size="small"
                @click="openFundReceiptRoute(item.detailPath)"
              >
                查看详情 / 作废
              </t-button>
            </div>
          </li>
        </ul>
      </section>
    </section>
    <section
      v-if="!isTargetReview"
      class="jg-ledger-card fund-accounts-ledger"
    >
      <div class="jg-ledger-card__tabs fund-accounts-ledger__head">
        <t-tabs
          v-model="activeGroup"
          scroll-position="center"
          class="fund-accounts__tabs"
        >
          <t-tab-panel
            value="accounts"
            label="账户总览与期初"
          />
          <t-tab-panel
            value="receipts"
            label="收款入账"
          >
            <template #label>
              <span class="fund-accounts__tab-label">
                <span>收款入账</span>
                <JgStatusTag
                  v-if="pendingReceiptsCount > 0"
                  :label="String(pendingReceiptsCount)"
                  tone="warning"
                  :dot="false"
                  size="small"
                />
              </span>
            </template>
          </t-tab-panel>
          <t-tab-panel
            v-if="canViewTransfersCustodyTab"
            value="transfers-custody"
            label="内部调拨与保管"
          />
          <t-tab-panel value="principal-returns">
            <template #label>
              <span class="fund-accounts__tab-label">
                <span>待归还本金</span>
                <JgStatusTag
                  v-if="pendingPrincipalBackfillCount > 0"
                  :label="String(pendingPrincipalBackfillCount)"
                  tone="warning"
                  :dot="false"
                  size="small"
                />
              </span>
            </template>
          </t-tab-panel>
          <t-tab-panel value="history">
            <template #label>
              <span class="fund-accounts__tab-label">
                <span>资金对账流水</span>
                <JgStatusTag
                  v-if="pendingReviewCount > 0"
                  :label="String(pendingReviewCount)"
                  tone="warning"
                  :dot="false"
                  size="small"
                />
              </span>
            </template>
          </t-tab-panel>
        </t-tabs>
      </div>
      <div
        v-if="activeGroup === 'accounts' || activeGroup === 'receipts' || (canViewTransfersCustodyTab && activeGroup === 'transfers-custody')"
        class="fund-accounts__subtabs"
        role="tablist"
        aria-label="子视图切换"
      >
        <template v-if="activeGroup === 'accounts'">
          <t-button
            :theme="activeView === 'cash' ? 'primary' : 'default'"
            :variant="activeView === 'cash' ? 'base' : 'outline'"
            size="small"
            role="tab"
            :aria-selected="activeView === 'cash'"
            @click="activeView = 'cash'"
          >
            公共现金
          </t-button>
          <t-button
            :theme="activeView === 'company' ? 'primary' : 'default'"
            :variant="activeView === 'company' ? 'base' : 'outline'"
            size="small"
            role="tab"
            :aria-selected="activeView === 'company'"
            @click="activeView = 'company'"
          >
            各公司资金
          </t-button>
        </template>
        <template v-else-if="activeGroup === 'receipts'">
          <t-button
            :theme="activeView === 'cash-returns' ? 'primary' : 'default'"
            :variant="activeView === 'cash-returns' ? 'base' : 'outline'"
            size="small"
            role="tab"
            :aria-selected="activeView === 'cash-returns'"
            @click="activeView = 'cash-returns'"
          >
            项目现金回流
            <JgStatusTag
              v-if="pendingCashReturnCount > 0"
              :label="String(pendingCashReturnCount)"
              tone="warning"
              :dot="false"
              size="small"
            />
          </t-button>
          <t-button
            :theme="activeView === 'advance-receipts' ? 'primary' : 'default'"
            :variant="activeView === 'advance-receipts' ? 'base' : 'outline'"
            size="small"
            role="tab"
            :aria-selected="activeView === 'advance-receipts'"
            @click="activeView = 'advance-receipts'"
          >
            垫资与借款
            <JgStatusTag
              v-if="pendingAdvanceCount > 0"
              :label="String(pendingAdvanceCount)"
              tone="warning"
              :dot="false"
              size="small"
            />
          </t-button>
          <t-button
            :theme="activeView === 'non-operating-income' ? 'primary' : 'default'"
            :variant="activeView === 'non-operating-income' ? 'base' : 'outline'"
            size="small"
            role="tab"
            :aria-selected="activeView === 'non-operating-income'"
            @click="activeView = 'non-operating-income'"
          >
            营业外收入
            <JgStatusTag
              v-if="pendingNonOpIncomeCount > 0"
              :label="String(pendingNonOpIncomeCount)"
              tone="warning"
              :dot="false"
              size="small"
            />
          </t-button>
          <t-button
            :theme="activeView === 'company-pool-receipts' ? 'primary' : 'default'"
            :variant="activeView === 'company-pool-receipts' ? 'base' : 'outline'"
            size="small"
            role="tab"
            :aria-selected="activeView === 'company-pool-receipts'"
            data-testid="fund-tab-company-pool-receipts"
            @click="activeView = 'company-pool-receipts'"
          >
            统筹资金入账
            <JgStatusTag
              v-if="pendingCompanyPoolCount > 0"
              :label="String(pendingCompanyPoolCount)"
              tone="warning"
              :dot="false"
              size="small"
            />
          </t-button>
        </template>
        <template v-else-if="canViewTransfersCustodyTab && activeGroup === 'transfers-custody'">
          <t-button
            :theme="activeView === 'transfers' ? 'primary' : 'default'"
            :variant="activeView === 'transfers' ? 'base' : 'outline'"
            size="small"
            role="tab"
            :aria-selected="activeView === 'transfers'"
            @click="activeView = 'transfers'"
          >
            资金转款
          </t-button>
          <t-button
            :theme="activeView === 'handover' ? 'primary' : 'default'"
            :variant="activeView === 'handover' ? 'base' : 'outline'"
            size="small"
            role="tab"
            :aria-selected="activeView === 'handover'"
            @click="activeView = 'handover'"
          >
            现金保管交接
          </t-button>
        </template>
      </div>
      <div class="fund-accounts-ledger__body">
        <details class="fund-accounts__rules-toggle">
          <summary>核对说明（未知余额请留空，不填零）</summary>
          <p>{{ data.notice || "余额、来源和项目归属分别核对。公共现金不属于任何公司。未知余额请留空，不填零；已知余额但来源或项目未明可分别标为待核对。" }}</p>
        </details>
        <FundProjectCashReturns
          v-if="activeView === 'cash-returns'"
          :accounts="data.accounts"
          :projects="data.projects"
          :show-list="true"
          :can-operate="canOperateFundTabs"
          @saved="load"
        />
        <FundAdvanceReceiptsPanel
          v-if="activeView === 'advance-receipts'"
          :accounts="data.accounts"
          :projects="data.projects"
          :initial-project-id="routeProjectId"
          :can-operate="canOperateFundTabs"
        />
        <NonOperatingIncomesPanel
          v-if="activeView === 'non-operating-income'"
          :accounts="data.accounts"
          :projects="data.projects"
          :can-operate="canOperateFundTabs"
        />
        <CompanyPoolReceiptsPanel
          v-if="activeView === 'company-pool-receipts'"
          :accounts="data.accounts"
          :can-operate="canOperateFundTabs"
        />
        <FundAccountTransfers
          v-if="canViewTransfersCustodyTab && activeView === 'transfers'"
          :accounts="data.accounts"
          :projects="data.projects"
          :account-loading="loading"
          :can-operate="canOperateFundTabs"
          @refresh-accounts="load"
        />
        <FundPrincipalReturns
          v-if="activeView === 'principal-returns'"
          :accounts="data.accounts"
          :account-loading="loading"
          @refresh-accounts="load"
        />
        <PublicCashHandoverPanel
          v-if="canViewTransfersCustodyTab && activeView === 'handover'"
          :can-operate="canOperateFundTabs"
        />
        <div
          v-if="(activeView === 'cash' || activeView === 'company') && loading && !data.accounts.length && !error"
          class="fund-accounts__cards"
        >
          <div
            class="fund-account-row"
            aria-busy="true"
            aria-label="正在加载资金账户"
          >
            <t-skeleton
              animation="gradient"
              :loading="true"
              :row-col="fundAccountsSkeletonRowCol"
            />
          </div>
        </div>
        <div
          v-else-if="activeView === 'cash' || activeView === 'company'"
          class="fund-accounts__cards"
        >
          <JgFormDraftListPanel
            v-if="canOperateFundTabs"
            form-key="offline_paid_backfill"
            title="我的线下已付补录草稿"
            @resume="resumeFormDraft"
          />
          <JgFormDraftListPanel
            v-if="canOperateFundTabs"
            form-key="bank_fee"
            title="我的银行扣费草稿"
            @resume="resumeFormDraft"
          />
          <article
            v-for="account in shownAccounts"
            :key="account.scopeKey"
            class="fund-account-row"
            :data-account="account.scopeKey"
          >
            <header class="fund-account-row__head">
              <div class="fund-account-row__title">
                <h3>{{ account.name }}</h3>
                <span>{{ account.kind === 'public_cash' ? '无所属公司 · ' : '' }}{{ account.custodianLabel }}{{ account.active ? '' : ' · 公司已停用，历史继续保留' }}</span>
              </div>
              <div class="fund-accounts__actions">
                <t-button
                  variant="outline"
                  size="small"
                  @click="openAccountLedger(account.scopeKey)"
                >
                  查看本账户明细
                </t-button>
                <t-button
                  v-if="canBackfillAccount(account)"
                  variant="outline"
                  size="small"
                  @click="openOfflineBackfill(account.scopeKey)"
                >
                  补录线下已付单据
                </t-button>
                <t-button
                  v-if="account.kind === 'company' && account.canRegisterBankFee"
                  variant="outline"
                  size="small"
                  @click="openBankFeeCreate(account.scopeKey)"
                >
                  登记银行扣费
                </t-button>
                <t-button
                  v-if="account.canRegisterOpening"
                  theme="primary"
                  size="small"
                  @click="open(account, 'opening')"
                >
                  登记期初
                </t-button>
                <t-button
                  v-if="account.canRequestCorrection"
                  variant="outline"
                  size="small"
                  @click="open(account, 'correction')"
                >
                  核对更正余额
                </t-button>
              </div>
            </header>
            <div class="fund-account-row__metrics">
              <div class="fund-account-metric">
                <span>系统登记余额</span>
                <strong class="fund-account-metric__balance jg-money">{{ amount(account.balanceYuan) }}</strong>
              </div>
              <div class="fund-account-metric">
                <span>最近核对</span>
                <strong class="jg-mono-code">{{ account.asOfDate || '尚未登记' }}</strong>
              </div>
            </div>
            <div class="fund-account-row__details">
              <div
                v-if="account.projectBalances.length"
                class="fund-account-breakdown"
              >
                <h4>项目归属金额</h4>
                <ul class="fund-accounts__sources">
                  <li
                    v-for="(project, index) in account.projectBalances"
                    :key="index"
                    class="fund-accounts__source-row"
                  >
                    <span>{{ projectName(project) }}</span>
                    <strong class="jg-money">{{ availableAmount(project.amountYuan) }}</strong>
                  </li>
                </ul>
              </div>
              <div class="fund-account-breakdown">
                <h4>来源与项目归属</h4>
                <p
                  v-if="account.sources.length === 0"
                  class="fund-account-row__muted"
                >
                  {{ account.balanceYuan === null ? '余额未知，来源金额暂不登记' : Number(account.balanceYuan) === 0 ? '已核余额为零，无来源金额' : '尚无可查看的来源金额' }}
                </p>
                <ul
                  v-else
                  class="fund-accounts__sources"
                >
                  <li
                    v-for="(source, index) in account.sources"
                    :key="source.id || index"
                    class="fund-accounts__source-row"
                  >
                    <span>{{ source.sourceStatus === 'known' ? source.sourceName : '出资方待核对' }} · {{ projectName(source) }}<span v-if="source.originalContributorName !== undefined"> · 原到账出资方：{{ source.originalContributorName || '待核对' }}</span><span v-if="source.pendingAllocation">（原核对 {{ formatYuanDisplay(source.reconciledAmountYuan) }}，实付分摊待核对）</span></span>
                    <strong class="jg-money">{{ availableAmount(source.amountYuan) }}</strong>
                  </li>
                </ul>
              </div>
            </div>
            <p
              v-if="account.unallocatedPaymentAmountYuan && account.unallocatedPaymentAmountYuan !== '0.0000'"
              class="fund-account-row__warn"
            >
              已扣实付 {{ formatYuanDisplay(account.unallocatedPaymentAmountYuan) }} 的来源分摊待核对；账户余额已扣减，不会再向各来源重复扣款。
            </p>
            <p class="fund-account-row__note">
              来源金额是同一余额的归属明细，不是另一份账户余额或新到账。
            </p>
          </article>
          <t-empty
            v-if="!loading && shownAccounts.length === 0"
            title="当前视图下暂无资金账户"
            :description="canOperateFundTabs ? '请先在公司主体资料中启用对应公司，再回来登记账户期初余额。' : '当前岗位为只读查账视图，暂无可查阅的资金账户记录。'"
          />
        </div>
        <FundAccountLedgerPanel
          v-else-if="activeView === 'history'"
          v-model:selected-scope-key="ledgerScopeKey"
          v-model:include-non-effective="ledgerIncludeNonEffective"
          :initial-business-kind-group="ledgerInitialBusinessKindGroup"
          :initial-date-from="ledgerInitialDateFrom"
          :initial-date-to="ledgerInitialDateTo"
          :initial-keyword="ledgerInitialKeyword"
          :accounts="data.accounts"
          :projects="data.projects"
          @open-evidence="openEvidenceById"
          @open-review="openReviewById"
          @open-withdrawal="openWithdrawalById"
          @open-draft-edit="openDraftEditById"
          @open-draft-abandon="openAbandonById"
          @open-delegations="openRouteInNewTab(router, '/委托台账')"
          @open-detail="openLedgerDetail"
          @open-transfers="activeView = 'transfers'"
        />
      </div>
    </section>
    <t-card
      v-if="processedTarget"
      title="本次办理已完成"
    >
      已保存本次处理结果。需要核对回执时，请保留原办理凭据使用原内容重试。
    </t-card>
    <section
      v-if="isTargetReview && targetReview && !processedTarget"
      class="fund-accounts__review"
      aria-label="本次核对资料"
    >
      <BusinessStatusSummary
        :items="targetMetrics"
        appearance="metrics"
      />
      <p v-if="targetReview.status === 'pending_review'">
        {{ targetReview.pendingConfiguration ? '财务主管待配置，保留原登记等待补岗复核' : '余额更正待复核' }}
      </p>
      <h2>本次已包含的实付</h2>
      <t-card
        v-for="payment in targetReview.coveredPayments ?? []"
        :key="payment.executionId"
        bordered
      >
        <div class="fund-accounts__payment">
          <strong>{{ payment.code }}</strong>
          <strong>{{ formatYuanDisplay(payment.amountYuan) }}</strong>
        </div>
        <p>{{ payment.paidAt }} · {{ payment.registeredByName }} · {{ payment.openingEvidence }}</p>
      </t-card>
      <p v-if="!targetReview.coveredPayments?.length">
        本次核对未列入实付。
      </p>
      <t-alert
        theme="info"
        message="核对通过后保留原登记。来源明细不计为新增到账或收入。"
      />
      <div
        v-if="targetReview.canConfirm || targetReview.canWithdraw || targetReview.canEditDraft || targetReview.canAbandon"
        class="fund-accounts__actions"
      >
        <t-button
          v-if="targetReview.canConfirm"
          @click="openReview(targetReview)"
        >
          复核余额更正
        </t-button>
        <t-button
          v-if="targetReview.canWithdraw"
          variant="outline"
          @click="openWithdrawal(targetReview)"
        >
          撤回本次更正
        </t-button>
        <t-button
          v-if="targetReview.canEditDraft"
          theme="primary"
          variant="outline"
          @click="openDraftEditById(targetReview.id)"
        >
          编辑草稿 / 重提
        </t-button>
        <t-button
          v-if="targetReview.canAbandon"
          theme="danger"
          variant="outline"
          @click="openAbandonById(targetReview.id)"
        >
          放弃草稿
        </t-button>
      </div>
      <t-card
        v-if="targetReview.sources.length"
        title="本次登记来源与项目归属"
        bordered
      >
        <ul class="fund-accounts__sources">
          <li
            v-for="(source, index) in targetReview.sources"
            :key="source.id || index"
          >
            {{ formatYuanDisplay(source.amountYuan) }} · {{ source.sourceStatus === 'known' ? source.sourceName : '出资方待核对' }} · {{ projectName(source) }}
          </li>
        </ul>
      </t-card>
      <p>登记人：{{ targetReview.createdByName || '原登记人员' }}</p>
      <p v-if="targetReview.confirmedByName">
        核对人：{{ targetReview.confirmedByName }}
      </p>
      <p v-if="targetReview.confirmedAt">
        核对登记时间（北京）：{{ chinaDateTimeInput(new Date(targetReview.confirmedAt)) }}
      </p>
      <p v-if="targetReview.reconciliationNote">
        核对说明：{{ targetReview.reconciliationNote }}
      </p>
      <p v-if="targetReview.reason">
        更正原因：{{ targetReview.reason }}
      </p>
      <p v-if="targetReview.reviewNote">
        复核结论：{{ targetReview.reviewNote }}
      </p>
      <p v-if="targetReview.closeReason">
        处理原因：{{ targetReview.closeReason }} · {{ targetReview.closedByName }}
      </p>
    </section>
    <section
      v-if="isTargetReview && !processedTarget && history.length"
      class="fund-accounts__cards"
      aria-label="原有效登记"
    >
      <h2>原有效登记</h2>
      <t-card
        v-for="entry in history"
        :key="entry.row.id"
        :title="entry.account.name"
      >
        <p>{{ formatFundRegistrationKindLabel(entry.row.kind) }} · {{ formatFundRegistrationStatusLabel(entry.row.status) }}</p>
        <p>{{ amount(entry.row.balanceYuan) }} · 核对日期 {{ entry.row.asOfDate }}</p>
        <p>依据：{{ entry.row.evidenceReference }}</p>
      </t-card>
    </section>
    <t-dialog
      attach="body"
      v-if="editing?.canRegisterBalance"
      :visible="true"
      :header="mode === 'opening' ? '登记核对后的期初余额' : '申请余额核对更正'"
      width="min(640px, 94vw)"
      :close-on-overlay-click="false"
      @close="closeEditing"
    >
      <div
        v-if="formError"
        ref="openingFormErrorRef"
        class="fund-accounts__dialog-error"
      >
        <t-alert
          theme="error"
          :message="formError"
        />
      </div>
      <t-alert
        theme="warning"
        message="先核对实际余额与依据。历史支出已包含在期初；差额不自动登记为收入。余额未知留空，已知为零才填0。核对日期须早于后续要从该账户登记付款的日期。"
      />
      <t-form
        :disabled="saving"
        label-align="top"
        class="fund-accounts__form"
      >
        <t-form-item label="系统登记余额（未知留空）">
          <JgMoneyInput
            v-model="form.balanceYuan"
            unit="yuan"
            :max-decimals="4"
            aria-label="系统登记余额"
            placeholder="未知请留空，最多四位小数"
            :disabled="saving"
          />
        </t-form-item>
        <t-form-item
          label="核对日期"
          required-mark
        >
          <t-date-picker
            v-model="form.asOfDate"
            value-type="YYYY-MM-DD"
            aria-label="核对日期"
            placeholder="请选择核对日期"
          />
        </t-form-item>
        <t-form-item
          label="核对依据"
          required-mark
        >
          <t-textarea
            v-model="form.evidenceReference"
            aria-label="核对依据"
            placeholder="实际现金实点表、财务账或对账凭据的可追溯出处"
          />
        </t-form-item>
        <t-form-item
          label="核对说明"
          required-mark
        >
          <t-textarea
            v-model="form.reconciliationNote"
            aria-label="核对说明"
            placeholder="例如：按对账单与实盘核对，历史支出已含在期初内"
          />
        </t-form-item>
        <t-form-item
          label="登记或更正原因"
          required-mark
        >
          <t-textarea
            v-model="form.reason"
            aria-label="登记或更正原因"
            placeholder="例如：系统启用首次登记公司资金期初"
          />
        </t-form-item>
        <t-form-item
          v-if="mode === 'opening' && editing?.kind === 'public_cash' && auth.user?.globalRoleKeys?.includes('comprehensive_director')"
          label="首任保管人确认"
        >
          <t-checkbox v-model="form.claimInitialCustody">
            同步登记本人为公共现金首任保管人（勾选后即可直接登记现金实付和项目现金回流）
          </t-checkbox>
        </t-form-item>
        <t-form-item v-if="mode === 'correction' && coverageOptions.length" label="本次核对已包含的实付">
          <div>
            <p>只勾选已包含在本次核对金额内的实付。待复核新增实付不自动并入，未覆盖部分继续扣减。</p>
            <t-checkbox-group v-model="coveredExecutionIds" :options="coverageOptions" aria-label="本次核对已包含的实付清单" @change="coverageConfirmed = false" />
            <t-checkbox v-model="coverageConfirmed" aria-label="确认实付覆盖清单">我已核对所选清单；未选任何实付表示本次没有覆盖实付。</t-checkbox>
          </div>
        </t-form-item>
        <t-alert
          theme="info"
          message="余额已知时，请点击下方「添加来源归属」逐项填写来源金额，合计须等于核对余额；来源和项目可分别待核对。"
        />
        <t-card
          v-for="(source, index) in sources"
          :key="index"
          :title="`来源归属 ${index + 1}`"
        >
          <t-form-item label="来源金额">
            <JgMoneyInput
              v-model="source.amountYuan"
              unit="yuan"
              :max-decimals="4"
              :aria-label="`来源金额${index + 1}`"
              placeholder="最多四位小数"
              :disabled="saving"
            />
          </t-form-item>
          <t-form-item
            label="出资方"
            tips="基本户历史混存分不清来源时可保持「出资方待核对」，仍可直接用于本公司项目费用与零星付款。"
          >
            <t-select
              v-model="source.sourceStatus"
              :options="[{ label: '出资方待核对', value: 'pending' }, { label: '出资方已知', value: 'known' }]"
            />
          </t-form-item>
          <t-form-item
            v-if="source.sourceStatus === 'known'"
            label="真实出资方名称"
          >
            <t-input
              v-model="source.sourceName"
              placeholder="如甲方单位、出资人或「基本户期初滚存余额」"
            />
          </t-form-item>
          <t-form-item
            label="项目归属"
            tips="分不清对应项目或属于基本户统筹周转时，选「项目归属待核对」或「公司日常」即可用于本公司项目付款。"
          >
            <t-select
              v-model="source.projectStatus"
              :options="[{ label: '项目归属待核对', value: 'pending' }, { label: '属于具体项目', value: 'project' }, { label: '公司日常', value: 'company_daily' }]"
            />
          </t-form-item>
          <t-form-item
            v-if="source.projectStatus === 'project'"
            label="真实所属项目"
          >
            <t-select
              v-model="source.projectId"
              :options="projectOptions"
              filterable
            />
          </t-form-item>
          <t-form-item
            v-if="mode === 'correction' && lineageOptions.length"
            label="对应原来源"
          >
            <t-select
              v-model="source.previousSourceBatchId"
              :options="lineageOptions"
            />
          </t-form-item>
          <t-button
            variant="text"
            theme="danger"
            @click="sources.splice(index, 1)"
          >
            移除此来源行
          </t-button>
        </t-card>
        <t-button
          variant="outline"
          @click="addSource"
        >
          添加来源归属
        </t-button>
      </t-form>
      <template #footer>
        <t-button
          variant="outline"
          :disabled="saving"
          @click="closeEditing"
        >
          取消
        </t-button>
        <t-button
          v-if="mode === 'opening'"
          :loading="saving"
          @click="submitOpeningBalance"
        >
          确认提交
        </t-button>
        <template v-else-if="editingDraftRegistration">
          <t-button
            variant="outline"
            :loading="saving"
            @click="saveCorrectionDraftOnly"
          >
            仅保存草稿
          </t-button>
          <t-button
            :loading="saving"
            @click="submitCorrectionDraftResubmit"
          >
            保存并重新提交复核
          </t-button>
        </template>
        <t-button
          v-else
          :loading="saving"
          @click="submitCorrectionBalance"
        >
          确认提交
        </t-button>
      </template>
    </t-dialog>
    <t-dialog
      attach="body"
      v-if="review?.canConfirm"
      :visible="true"
      header="处理余额核对更正"
      width="min(640px, 94vw)"
      :close-on-overlay-click="false"
      @close="closeReview"
    >
      <DutySmsStatusPanel
        v-if="auth.user?.id && review?.canConfirm && review.approvalInstanceId"
        :key="`${auth.user.id}:${review.id}:${review.approvalInstanceId}`"
        domain="fund-accounts/registrations"
        :business-id="review.id"
        :expected-approval-instance-id="review.approvalInstanceId"
      />
      <div class="fund-accounts__review">
        <t-alert
          theme="info"
          :message="`核对余额 ${amount(review.balanceYuan)}。仅下列冻结实付已包含在本次核对金额内，待审新增实付仍扣减。`"
        />
        <t-card
          v-for="payment in review.coveredPayments ?? []"
          :key="payment.executionId"
          bordered
        >
          <div class="fund-accounts__payment">
            <strong>{{ payment.code }}</strong>
            <strong>{{ formatYuanDisplay(payment.amountYuan) }}</strong>
          </div>
          <p>{{ payment.paidAt }} · {{ payment.registeredByName }} · {{ payment.openingEvidence }}</p>
        </t-card>
        <p v-if="!review.coveredPayments?.length">
          本次核对未列入实付。
        </p>
        <t-form label-align="top">
          <t-form-item label="复核结论">
            <t-textarea
              v-model="reviewNote"
              aria-label="复核结论"
              placeholder="请填写复核依据、差异原因与结论"
            />
          </t-form-item>
          <t-form-item
            v-if="review.requiresSelfPassword"
            label="自审原因"
          >
            <t-textarea
              v-model="selfReviewReason"
              aria-label="自审原因"
              placeholder="本人发起本次更正，请另行说明自审原因"
            />
          </t-form-item>
          <t-form-item
            v-if="review.requiresSelfPassword"
            label="本人当前密码"
          >
            <t-input
              v-model="password"
              type="password"
              aria-label="本人当前密码"
              placeholder="本人发起更正，须核验当前密码"
            />
          </t-form-item>
        </t-form>
        <t-alert
          theme="info"
          message="批准使用办理人本人当前有效的手写签名；临时受托人使用自己的签名，并保留所代表的职责身份。"
        />
      </div>
      <t-alert
        v-if="formError"
        theme="error"
        :message="formError"
      />
      <template #footer>
        <t-button
          variant="outline"
          :disabled="saving"
          @click="closeReview"
        >
          取消
        </t-button>
        <t-button
          v-if="review.canConfirm"
          variant="outline"
          theme="danger"
          :loading="saving"
          @click="returnBalanceCorrection"
        >
          退回制单人
        </t-button>
        <t-button
          v-if="review.canConfirm"
          :loading="saving"
          @click="confirm"
        >
          确认复核
        </t-button>
      </template>
    </t-dialog>
    <ApprovalWithdrawDialog
      :visible="Boolean(withdrawal?.canWithdraw)"
      title="撤回余额核对更正"
      :facts="withdrawalFacts"
      extra-hint="撤回后本次余额更正将退回「草稿」状态，原有效余额保持不变，您可编辑后重新提交或放弃。"
      :loading="saving"
      :error="formError || null"
      confirm-text="确认撤回"
      cancel-text="继续复核"
      @update:visible="(val) => { if (!val) closeWithdrawal(); }"
      @confirm="withdrawBalanceCorrection"
      @cancel="closeWithdrawal"
    />
    <t-dialog
      attach="body"
      v-if="abandonTarget"
      :visible="true"
      header="放弃余额核对更正草稿"
      width="min(520px, 94vw)"
      :close-on-overlay-click="false"
      :confirm-btn="{ content: '确认放弃', theme: 'danger', loading: saving }"
      :cancel-btn="{ content: '取消', disabled: saving }"
      @confirm="confirmAbandonCorrection"
      @close="closeAbandon"
    >
      <p>放弃后该草稿将标记为「已放弃」且不可再提交，原有效余额保持不变。</p>
      <t-textarea
        v-model="abandonReason"
        aria-label="放弃原因（选填）"
        placeholder="选填：可说明放弃原因"
      />
      <t-alert
        v-if="formError"
        theme="error"
        :message="formError"
      />
    </t-dialog>
    <t-dialog
      attach="body"
      v-if="evidence"
      :visible="true"
      header="本次核对与签批凭据"
      width="min(640px, 94vw)"
      :footer="false"
      @close="closeEvidence"
    >
      <p>核对日期：{{ evidence.asOfDate }} · {{ amount(evidence.balanceYuan) }}</p>
      <p>原依据：{{ evidence.evidenceReference }}</p>
      <p>本次核对已包含的冻结实付清单：</p>
      <ul>
        <li
          v-for="payment in evidence.coveredPayments ?? []"
          :key="payment.executionId"
        >
          {{ coveragePaymentLabel(payment) }}
        </li>
      </ul>
      <p v-if="!evidence.approvalEvidence?.length">
        本次为期初核对登记或尚未签批；核对依据与审计记录继续保留。
      </p>
      <p
        v-for="(item, index) in evidence.approvalEvidence"
        :key="index"
      >
        {{ item.action === 'approve' ? '批准' : item.action === 'reject' ? '退回' : '撤回' }} · {{ item.metadata?.approverName || evidence.confirmedByName || evidence.closedByName || evidence.createdByName }}{{ item.metadata?.representedName ? `（代表${item.metadata.representedName}）` : '' }} · {{ item.signed ? '已冻结本人手写签名' : '本动作不签名' }} · {{ chinaDateTimeInput(new Date(item.signedAt)) }}（北京）
      </p>
    </t-dialog>
    <ApprovalProgressPanel
      v-if="isTargetReview && typeof route.params.registrationId === 'string' && route.params.registrationId"
      business-type="fund_account_balance_registration"
      :business-id="route.params.registrationId"
      :refresh-key="`${route.params.registrationId}:${review?.status ?? ''}:${saving}`"
    />
  </JgWorkbenchShell>
</template>

<style scoped>
.fund-accounts-ledger__head {
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--jg-space-sm) var(--jg-space-md);
}

.fund-accounts__tabs {
  flex: 0 0 100%;
  width: 100%;
  min-width: 0;
}

.fund-accounts__tabs :deep(.t-tabs__header) {
  background: transparent;
}

.fund-accounts__tabs :deep(.t-tabs__nav-container::after) {
  display: none;
}

.fund-accounts__tab-label {
  display: inline-flex;
  align-items: center;
  gap: var(--jg-space-xs);
}

.fund-accounts__subtabs {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
  padding: var(--jg-space-sm) var(--jg-space-lg);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
  background: var(--jg-color-bg-muted);
}

.fund-accounts__todo-summary {
  display: grid;
  gap: var(--jg-space-sm);
  min-width: 0;
}

.fund-accounts__todo-summary-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-sm) var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-warning);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-warning-soft);
}

.fund-accounts__todo-summary-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.fund-accounts__todo-summary-text {
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-primary);
}

.fund-accounts__pending-banner {
  display: grid;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-warning);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-warning-soft);
  min-width: 0;
}

.fund-accounts__pending-banner-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-primary);
}

.fund-accounts__pending-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: grid;
  gap: var(--jg-space-xs);
}

.fund-accounts__pending-item {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-sm) var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-surface);
}

.fund-accounts__pending-meta {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.fund-accounts__pending-meta strong {
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
}

.fund-accounts__pending-meta span {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.fund-accounts__rules-toggle {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.fund-accounts__rules-toggle summary {
  cursor: pointer;
  user-select: none;
}

.fund-accounts__rules-toggle p {
  margin: var(--jg-space-xs) 0 var(--jg-space-sm);
  padding: var(--jg-space-xs) var(--jg-space-sm);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
}

.fund-accounts-ledger__body {
  padding: var(--jg-space-md);
  display: grid;
  gap: var(--jg-space-md);
  min-width: 0;
}

.fund-accounts__cards,
.fund-accounts__history,
.fund-accounts__form {
  display: grid;
  gap: var(--jg-space-md);
  min-width: 0;
}

.fund-account-row {
  display: grid;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-surface);
  min-width: 0;
}

.fund-account-row__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}

.fund-account-row__title {
  display: grid;
  gap: 2px;
  min-width: 0;
}

.fund-account-row__title h3 {
  margin: 0;
  font-size: var(--jg-font-size-section-title);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
}

.fund-account-row__title span {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-tertiary);
}

.fund-account-row__metrics {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-lg);
  padding: var(--jg-space-sm) var(--jg-space-md);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
}

.fund-account-metric {
  display: grid;
  gap: 2px;
}

.fund-account-metric span {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-tertiary);
}

.fund-account-metric strong,
.fund-account-history__amount {
  font-size: var(--jg-font-size-summary-value);
  font-weight: var(--jg-font-weight-bold);
  color: var(--jg-color-text-primary);
  font-variant-numeric: tabular-nums;
}

.fund-account-metric .fund-account-metric__balance {
  font-size: 22px;
  color: var(--jg-color-brand);
}

.fund-account-row__details {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 340px), 1fr));
  gap: var(--jg-space-md);
}

.fund-account-breakdown {
  padding: var(--jg-space-sm) var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-subtle);
  display: grid;
  align-content: start;
  gap: var(--jg-space-xs);
}

.fund-account-row__details h4 {
  margin: 0;
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-secondary);
}

.fund-account-row__warn {
  margin: 0;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-warning);
}

.fund-account-row__muted,
.fund-account-row__note {
  margin: 0;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-tertiary);
}

.fund-accounts__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-xs);
}

.fund-accounts__sources {
  margin: 0;
  padding: 0;
  list-style: none;
  display: grid;
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-primary);
}

.fund-accounts__source-row {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-xs) 0;
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
}

.fund-accounts__source-row:last-child {
  border-bottom: 0;
  padding-bottom: 0;
}

.fund-accounts__source-row strong {
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
  margin-inline-start: auto;
  text-align: right;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.fund-accounts__review { display: grid; gap: var(--jg-space-md); min-width: 0; }
.fund-accounts__review h2, .fund-accounts__review p { margin: 0; }
.fund-accounts__review h2 { font-size: var(--jg-font-size-section-title); }
.fund-accounts__payment { display: flex; flex-wrap: wrap; justify-content: space-between; gap: var(--jg-space-sm); }
.fund-accounts__payment strong { overflow-wrap: anywhere; }
.fund-accounts__top-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: var(--jg-space-sm);
}

@media (max-width: 767px) {
  .fund-accounts__top-actions {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    align-items: stretch;
    gap: var(--jg-space-xs);
  }
  .fund-accounts__top-actions > * { min-width: 0; width: 100%; }
  .fund-accounts__top-actions :deep(.fund-advance) { display: contents; }
  .fund-accounts__top-actions :deep(.fund-advance > .t-alert) { grid-column: 1 / -1; }
  .fund-accounts__top-actions :deep(.t-button) {
    width: 100%;
    height: auto;
    min-height: 44px;
    padding: var(--jg-space-xs) var(--jg-space-sm);
    white-space: normal;
    line-height: var(--jg-line-height-compact);
    text-align: center;
  }
  .fund-accounts__top-actions :deep(.t-button__text) { white-space: normal; }
}
.fund-accounts__dialog-error { margin-bottom: var(--jg-space-sm); }
p, li { overflow-wrap: anywhere; }
</style>
