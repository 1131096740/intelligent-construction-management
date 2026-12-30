<script setup lang="ts">
import BusinessStatusSummary from "../../components/BusinessStatusSummary.vue";
import { chinaDateOnly, normalizeBusinessAmount, sumBusinessAmounts } from "@jiangkong/shared-domain";
import { computed, inject, onBeforeUnmount, reactive, ref, watch } from "vue";
import { getActiveStoreRegistry } from "../../stores/reactive-store";
import { routeLocationKey, useRouter } from "vue-router";
import { fetchApprovalProgress } from "../../api/approval-progress.api";
import {
  actOnPrincipalReturn,
  fetchPrincipalReturns,
  reversePrincipalReturnPayment,
  type PrincipalContributorSummary,
  type PrincipalReturnAction,
  type PrincipalReturnApplication,
  type PrincipalReturnCommand,
  type PrincipalReturnPayment,
  type PrincipalReturnSource
} from "../../api/fund-principal-return.api";
import DutySmsStatusPanel from "../../components/DutySmsStatusPanel.vue";
import BankFeeOptionalField from "../../components/BankFeeOptionalField.vue";
import DirectorProxyPaymentField from "../../components/DirectorProxyPaymentField.vue";
import JgVoidRemainingPaymentDialog from "../../components/JgVoidRemainingPaymentDialog.vue";
import JgVoidRemainingAfterPayField from "../../components/JgVoidRemainingAfterPayField.vue";
import { parseOptionalBankFeeYuanToCentsString } from "../../lib/bank-fee-input";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgMoneyInput from "../../components/JgMoneyInput.vue";
import { fetchBankFees, type BankFeeRecord } from "../../api/bank-fee.api";
import { fetchFundAccounts, type FundAccount } from "../../api/fund-account.api";
import { formatUnknownApiError } from "../../api/error-message";
import {
  buildUserFormDraftRoutePath,
  type UserFormDraftSummary
} from "../../api/user-form-draft.api";
import { useAuthStore } from "../../auth/auth.store";
import { useContinuousApprovalStore } from "../../stores/continuous-approval.store";
import JgFormDraftListPanel from "../../components/JgFormDraftListPanel.vue";
import {
  canExecuteFundAccount,
  normalizeDirectorProxyReason,
  requiresDirectorProxyReason,
  resolveEffectiveRoleKeys,
  resolvePaymentSubmitLabel,
  validateDirectorProxyReason
} from "../../lib/payment-execution-role";
import { roleLabels } from "../settings/approval-flow-readonly.config";
import { formatBeijingDateTime } from "../../lib/date-display";
import { formatYuanDisplay } from "../../lib/money";
import { formatLedgerMoney } from "./fund-account-ledger.helpers";
import { readPrincipalReturnCommand, runPrincipalReturnCommand } from "./principal-return-command";

const props = withDefaults(
  defineProps<{
    accounts?: FundAccount[];
    accountLoading?: boolean;
    applicationId?: string;
    canReturnToPrevious?: boolean | null;
    canReturnToPreviousByApplicationId?: Record<string, boolean>;
  }>(),
  {
    accounts: undefined,
    accountLoading: false,
    applicationId: undefined,
    canReturnToPrevious: null,
    canReturnToPreviousByApplicationId: undefined
  }
);
const emit = defineEmits<{
  refreshAccounts: [];
  approvalCompleted: [payload: { applicationId: string; action: PrincipalReturnAction }];
  mutated: [payload: { applicationId: string; kind: "act" | "pay" | "reverse"; action?: PrincipalReturnAction }];
}>();
const router = useRouter();
const injectedRoute = inject(routeLocationKey, null);
const auth = useAuthStore();
const effectiveRoles = computed(() => resolveEffectiveRoleKeys(auth.user));
const actorId = computed(() => auth.user?.id ?? "");
const actorScope = computed(() => JSON.stringify([actorId.value, auth.user?.roleKeys, auth.user?.globalRoleKeys]));
let actorVersion = 0;
onBeforeUnmount(() => { actorVersion++; });

const model = ref<Awaited<ReturnType<typeof fetchPrincipalReturns>>>();
const loading = ref(false);
const detailAccounts = ref<FundAccount[]>([]);
const accounts = computed(() => props.accounts ?? detailAccounts.value);
const expandedContributorKeys = reactive<Record<string, boolean>>({});
const resolvedCanReturnToPreviousByAppId = ref<Record<string, boolean>>({});

function canReturnToPreviousForDuty(
  application: PrincipalReturnApplication,
  duty: PrincipalReturnApplication["approvalDuties"][number]
): boolean {
  if (duty.nodeIndex < 1) return false;
  if (typeof props.canReturnToPrevious === "boolean") {
    return props.canReturnToPrevious;
  }
  if (
    props.canReturnToPreviousByApplicationId &&
    Object.prototype.hasOwnProperty.call(
      props.canReturnToPreviousByApplicationId,
      application.id
    )
  ) {
    return Boolean(props.canReturnToPreviousByApplicationId[application.id]);
  }
  return Boolean(resolvedCanReturnToPreviousByAppId.value[application.id]);
}

const MAX_PROGRESS_LOOKUP_CONCURRENCY = 4;

async function refreshRowReturnToPrevious(
  items: PrincipalReturnSource[],
  isCurrent: () => boolean
) {
  if (typeof props.canReturnToPrevious === "boolean") {
    resolvedCanReturnToPreviousByAppId.value = {};
    return;
  }
  const candidates = new Map<string, string>();
  for (const source of items) {
    for (const application of source.applications) {
      if (
        application.status === "pending" &&
        application.approvalInstanceId &&
        application.approvalDuties.some((duty) => duty.nodeIndex >= 1) &&
        !(
          props.canReturnToPreviousByApplicationId &&
          Object.prototype.hasOwnProperty.call(
            props.canReturnToPreviousByApplicationId,
            application.id
          )
        )
      ) {
        candidates.set(application.id, application.approvalInstanceId);
      }
    }
  }
  if (!candidates.size) {
    if (isCurrent()) resolvedCanReturnToPreviousByAppId.value = {};
    return;
  }
  if (isCurrent()) {
    resolvedCanReturnToPreviousByAppId.value = {};
  }
  const queue = Array.from(candidates.entries());
  const nextMap: Record<string, boolean> = {};
  const workerCount = Math.min(MAX_PROGRESS_LOOKUP_CONCURRENCY, queue.length);
  let cursor = 0;
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < queue.length && isCurrent()) {
        const currentIndex = cursor++;
        const [appId, instanceId] = queue[currentIndex]!;
        try {
          const progress = await fetchApprovalProgress(instanceId);
          if (isCurrent()) {
            nextMap[appId] = Boolean(progress?.canReturnToPrevious);
          }
        } catch {
          if (isCurrent()) {
            nextMap[appId] = false;
          }
        }
      }
    })
  );
  if (isCurrent()) {
    resolvedCanReturnToPreviousByAppId.value = nextMap;
  }
}

const BACKFILL_WRITE_ROLES = new Set(["comprehensive_director", "finance_staff", "finance_director"]);
const canBackfillRepayment = computed(() => {
  const globalRoles = auth.user?.globalRoleKeys ?? [];
  return globalRoles.some((role) => BACKFILL_WRITE_ROLES.has(role));
});

function resumeBackfillDraft(draft: UserFormDraftSummary) {
  void router.push(buildUserFormDraftRoutePath(draft.formKey, draft.id));
}

const visibleSources = computed(() => {
  const selectedId = props.applicationId;
  return (model.value?.items ?? []).flatMap((source) => {
    if (!selectedId) return [source];
    const applications = source.applications.filter((application) => application.id === selectedId);
    return applications.length ? [{ ...source, canApply: false, applications }] : [];
  });
});

const sourceByKey = computed(() => {
  const map = new Map<string, PrincipalReturnSource>();
  for (const source of visibleSources.value) {
    if (!source.delegatedOnly) {
      map.set(`${source.sourceKind}:${source.sourceId}`, source);
    }
  }
  return map;
});

const contributorSummaries = computed<PrincipalContributorSummary[]>(() => {
  if (props.applicationId) return [];
  return model.value?.contributorSummaries ?? [];
});

const groupedOriginKeys = computed(() => {
  const keys = new Set<string>();
  for (const summary of contributorSummaries.value) {
    for (const origin of summary.origins) {
      keys.add(`${origin.sourceKind}:${origin.sourceId}`);
    }
  }
  return keys;
});

const standaloneSources = computed(() => {
  if (props.applicationId) return visibleSources.value;
  return visibleSources.value.filter(
    (source) => source.delegatedOnly || !groupedOriginKeys.value.has(`${source.sourceKind}:${source.sourceId}`)
  );
});

const hasAnyVisibleContent = computed(
  () => contributorSummaries.value.length > 0 || standaloneSources.value.length > 0
);

const busy = ref(false);
const storageReady = ref(false);
const error = ref("");
const notice = ref("");
const pending = ref<PrincipalReturnCommand | null>(null);
const recoveryPassword = ref("");

const reverseTarget = ref<{
  application: PrincipalReturnApplication;
  payment: PrincipalReturnPayment;
} | null>(null);
const reverseBusy = ref(false);
const reverseError = ref("");
const reverseForm = reactive({
  reason: "",
  confirmationPassword: "",
  idempotencyKey: ""
});
const reversedBankFeeNotice = ref<{
  scopeKey: string;
  paidOn: string;
  fee: BankFeeRecord | null;
  fallbackPath: string;
} | null>(null);
const attachedBankFeeByPaymentId = ref<Record<string, BankFeeRecord | null>>({});

function buildPrincipalReturnBankFeeLedgerPath(scopeKey: string, paidOn?: string): string {
  const params = new URLSearchParams();
  params.set("tab", "history");
  if (scopeKey.trim()) params.set("account", scopeKey.trim());
  params.set("businessKindGroup", "bank_fee");
  const normalizedPaidOn = paidOn?.trim() ?? "";
  if (/^\d{4}-\d{2}-\d{2}$/u.test(normalizedPaidOn)) {
    params.set("dateFrom", normalizedPaidOn);
    params.set("dateTo", normalizedPaidOn);
  }
  params.set("q", "垫资本金归还");
  return `/资金账户?${params.toString()}`;
}

function resolvePrincipalReturnBankFeePath(payment: PrincipalReturnPayment): string {
  const matched = attachedBankFeeByPaymentId.value[payment.id];
  if (matched?.id) {
    return `/资金账户/银行扣费/${encodeURIComponent(matched.id)}`;
  }
  return buildPrincipalReturnBankFeeLedgerPath(payment.scopeKey, payment.paidOn);
}

function resolvePrincipalReturnBankFeeLabel(payment: PrincipalReturnPayment): string {
  const matched = attachedBankFeeByPaymentId.value[payment.id];
  if (matched?.code) {
    return `查看关联银行手续费（${matched.code}）`;
  }
  return "查看关联银行手续费";
}

async function lookupPrincipalReturnAttachedBankFee(
  scopeKey: string,
  paymentId: string
): Promise<BankFeeRecord | null> {
  if (!scopeKey || scopeKey === "public_cash") return null;
  try {
    const result = await fetchBankFees({
      scopeKey,
      entryMode: "attached_to_payment",
      includeReversed: true
    });
    const matched =
      (result?.items ?? []).find(
        (item) =>
          item.sourceBusinessType === "principal_return_payment" &&
          item.sourceBusinessId === paymentId
      ) ?? null;
    if (matched) {
      attachedBankFeeByPaymentId.value = {
        ...attachedBankFeeByPaymentId.value,
        [paymentId]: matched
      };
    }
    return matched;
  } catch {
    return null;
  }
}
const statusNames = {
  draft: "草稿",
  abandoned: "已放弃",
  pending: "审批中",
  approved: "已批准待付",
  partially_paid: "部分已付",
  paid: "已付清",
  rejected: "已驳回",
  withdrawn: "已撤回"
};
const actionNames = {
  approve: "同意",
  reject: "驳回",
  return_to_previous: "退回上一审批节点重审",
  withdraw: "确认撤回本金归还申请",
  edit_draft: "编辑草稿",
  save_draft: "保存草稿",
  resubmit: "修改并重新提交审批",
  abandon: "确认放弃本金归还草稿",
  reduce: "核减批准金额",
  pay: "登记实际归还",
  apply: "发起归还申请"
};
type Selection =
  | { kind: "apply"; source: PrincipalReturnSource }
  | {
      kind: "act";
      application: PrincipalReturnApplication;
      action: PrincipalReturnAction;
      nodeIndex?: number;
      requiresSelfPassword?: boolean;
    }
  | { kind: "pay"; application: PrincipalReturnApplication };
const selected = ref<Selection | null>(null);
const needsPassword = computed(
  () =>
    selected.value?.kind === "pay" ||
    (selected.value?.kind === "act" &&
      (selected.value.action === "reduce" || selected.value.requiresSelfPassword))
);
const pendingNeedsPassword = computed(
  () =>
    pending.value?.kind === "pay" ||
    (pending.value?.kind === "act" && pending.value.requiresPassword)
);
const dialogTitle = computed(() =>
  selected.value?.kind === "act"
    ? actionNames[selected.value.action]
    : actionNames[selected.value?.kind ?? "apply"]
);
const form = reactive({
  amount: "",
  scopeKey: "",
  paidOn: chinaDateOnly(),
  note: "",
  directorProxyReason: "",
  bankFeeYuan: "",
  voidRemainingAfterPayment: false,
  voidRemainingReason: "",
  password: ""
});
const voidReturnTarget = ref<PrincipalReturnApplication | null>(null);
const voidReturnLoading = ref(false);
const voidReturnError = ref<string | null>(null);

function parsePrincipalYuanUnits(raw: string | null | undefined): bigint | null {
  if (raw === null || raw === undefined) return null;
  const cleaned = raw.replaceAll(",", "").trim();
  if (!cleaned) return null;
  const match = /^(\d+)(?:\.(\d{1,4}))?$/u.exec(cleaned);
  if (!match) return null;
  return BigInt(match[1]!) * 10_000n + BigInt((match[2] ?? "").padEnd(4, "0"));
}

function formatPrincipalUnitsToPlainYuan(units: bigint): string {
  const abs = units < 0n ? -units : units;
  return `${abs / 10_000n}.${(abs % 10_000n).toString().padStart(4, "0")}`;
}

function isZeroPrincipalYuan(raw: string | null | undefined): boolean {
  const units = parsePrincipalYuanUnits(raw);
  return units === null || units === 0n;
}

function principalReturnRemainingPlainYuan(app: PrincipalReturnApplication): string {
  const approvedUnits = parsePrincipalYuanUnits(app.approvedYuan ?? app.requestedYuan) ?? 0n;
  const paidUnits = parsePrincipalYuanUnits(app.paidYuan) ?? 0n;
  const rem = approvedUnits > paidUnits ? approvedUnits - paidUnits : 0n;
  return formatPrincipalUnitsToPlainYuan(rem);
}

function principalReturnShortClosedSummary(app: PrincipalReturnApplication): string {
  if (!app.closedShortAt && !app.closedShortReason) return "";
  const reqUnits = parsePrincipalYuanUnits(app.requestedYuan) ?? 0n;
  const effUnits = parsePrincipalYuanUnits(app.approvedYuan ?? app.paidYuan) ?? 0n;
  const voidedUnits = reqUnits > effUnits ? reqUnits - effUnits : 0n;
  const parts: string[] = [];
  if (voidedUnits > 0n) {
    parts.push(`已作废余款 ${formatYuanDisplay(formatPrincipalUnitsToPlainYuan(voidedUnits))}`);
  } else {
    parts.push("已按实结清（余款已作废）");
  }
  if (app.closedShortReason?.trim()) {
    parts.push(`原因：${app.closedShortReason.trim()}`);
  }
  if (app.closedShortAt) {
    parts.push(`时间：${formatBeijingDateTime(app.closedShortAt, { seconds: true })}`);
  }
  return parts.join(" · ");
}

const payRemainingAfterEnterYuan = computed<string | null>(() => {
  if (selected.value?.kind !== "pay") return null;
  const app = selected.value.application;
  const approvedUnits = parsePrincipalYuanUnits(app.approvedYuan ?? app.requestedYuan);
  const paidUnits = parsePrincipalYuanUnits(app.paidYuan);
  if (approvedUnits === null || paidUnits === null) return null;
  const totalRemUnits = approvedUnits - paidUnits;
  if (totalRemUnits <= 0n) return null;
  const enteredUnits = parsePrincipalYuanUnits(form.amount);
  if (enteredUnits === null || enteredUnits <= 0n || enteredUnits >= totalRemUnits) return null;
  return formatPrincipalUnitsToPlainYuan(totalRemUnits - enteredUnits);
});

watch(payRemainingAfterEnterYuan, (val) => {
  if (val === null) {
    form.voidRemainingAfterPayment = false;
    form.voidRemainingReason = "";
  }
});

function openVoidPrincipalReturnDialog(app: PrincipalReturnApplication) {
  voidReturnError.value = null;
  voidReturnTarget.value = app;
}

async function confirmVoidPrincipalReturnRemaining(payload: {
  reason: string;
  confirmationPassword: string;
}) {
  const app = voidReturnTarget.value;
  if (!app || voidReturnLoading.value) return;
  voidReturnLoading.value = true;
  voidReturnError.value = null;
  try {
    const scopeVersion = actorVersion;
    const isCurrent = () => scopeVersion === actorVersion;
    const freshModel = await fetchPrincipalReturns(isCurrent);
    if (!isCurrent()) return;
    const freshApp = freshModel.items
      .flatMap((source) => source.applications)
      .find((item) => item.id === app.id);
    if (!freshApp || !freshApp.canVoidRemaining || freshApp.revision !== app.revision) {
      throw new Error("当前本金归还申请状态或权限已变化，请刷新页面后核对");
    }
    await actOnPrincipalReturn(
      {
        idempotencyKey: crypto.randomUUID(),
        kind: "act",
        applicationId: freshApp.id,
        requiresPassword: true,
        input: {
          action: "reduce",
          expectedRevision: freshApp.revision,
          reducedYuan: freshApp.paidYuan,
          reason: payload.reason
        }
      },
      payload.confirmationPassword,
      isCurrent
    );
    if (!isCurrent()) return;
    voidReturnTarget.value = null;
    notice.value = isZeroPrincipalYuan(freshApp.paidYuan)
      ? "已整单作废该未付本金归还申请。"
      : "已按实结清并作废剩余未付本金。";
    await load();
    if (!isCurrent()) return;
    emit("mutated", {
      applicationId: freshApp.id,
      kind: "act",
      action: "reduce"
    });
  } catch (err) {
    voidReturnError.value = formatUnknownApiError(err, "作废本金归还剩余未付失败");
  } finally {
    voidReturnLoading.value = false;
  }
}
const allocations = ref<Record<string, string>>({});
const payerRegistrationId = ref<string | null>(null);
const allPayableScopeKeys = computed(() => [
  ...(model.value?.payableScopeKeys ?? []),
  ...(model.value?.directorProxyPayableScopeKeys ?? [])
]);
const payerAccounts = computed(() =>
  accounts.value.filter(
    (account) =>
      account.active &&
      account.currentRegistrationId &&
      account.balanceYuan !== null &&
      allPayableScopeKeys.value.includes(account.scopeKey) &&
      canExecuteFundAccount(account, effectiveRoles.value, {
        backendAllowsPublicCash: account.isPublicCashCustodian
      })
  )
);
const payer = computed(() => payerAccounts.value.find((account) => account.scopeKey === form.scopeKey));
const isDirectorProxy = computed(
  () =>
    selected.value?.kind === "pay" &&
    (requiresDirectorProxyReason(payer.value?.kind, effectiveRoles.value) ||
      Boolean(form.scopeKey && model.value?.directorProxyPayableScopeKeys?.includes(form.scopeKey)))
);
const dialogConfirmLabel = computed(() => {
  if (selected.value?.kind === "pay") {
    return resolvePaymentSubmitLabel(dialogTitle.value, isDirectorProxy.value);
  }
  if (selected.value?.kind === "act") {
    if (selected.value.action === "return_to_previous") return "确认退回上一节点";
    if (selected.value.action === "withdraw") return "确认撤回";
    if (selected.value.action === "abandon") return "确认放弃";
    if (selected.value.action === "edit_draft" || selected.value.action === "save_draft") return "保存草稿";
    if (selected.value.action === "resubmit") return "保存并重新提交审批";
  }
  return dialogTitle.value;
});
const payRowButtonLabel = computed(() =>
  resolvePaymentSubmitLabel(
    "登记实际归还",
    requiresDirectorProxyReason("company", effectiveRoles.value) &&
      payerAccounts.value.length > 0 &&
      payerAccounts.value.every((account) => account.kind === "company")
  )
);
const sources = computed(() =>
  (payer.value?.sources ?? []).filter(
    (source) => source.id && source.amountYuan !== null && normalizeBusinessAmount(source.amountYuan) !== "0.0000"
  )
);

watch(
  () => form.scopeKey,
  () => {
    payerRegistrationId.value = payer.value?.currentRegistrationId ?? null;
    allocations.value = {};
    if (payer.value?.kind !== "company") {
      form.bankFeeYuan = "";
    }
  }
);

function principalAmount(value: string | null | undefined) {
  return value === null || value === undefined ? "待核对" : formatLedgerMoney(value);
}

function remainingPrincipal(source: PrincipalReturnSource) {
  if (source.remainingPrincipalYuan !== undefined) {
    return formatLedgerMoney(source.remainingPrincipalYuan);
  }
  const paid = source.paidYuan === null ? null : `-${source.paidYuan}`;
  const remaining = sumBusinessAmounts([source.principalYuan, paid]);
  return remaining === null ? "待核对" : formatLedgerMoney(remaining);
}

const accountName = (scope: string) =>
  accounts.value.find((row) => row.scopeKey === scope)?.name ??
  (scope === "public_cash" ? "公共现金" : "原公司资金账户");

function contributorKindLabel(kind: string): string {
  const map: Record<string, string> = {
    company: "我方公司",
    construction_enterprise: "施工企业",
    person: "个人",
    other: "其他出资方"
  };
  return map[kind] ?? "其他出资方";
}

function backfillStatusLabel(status: string): string {
  const map: Record<string, string> = {
    pending_review: "待财务主管复核",
    returned: "已退回待修改",
    confirmed: "已生效",
    reversed: "已冲销",
    cancelled: "已放弃"
  };
  return map[status] ?? "状态待核对";
}

function backfillStatusTheme(status: string): "default" | "primary" | "success" | "warning" | "danger" {
  if (status === "confirmed") return "success";
  if (status === "pending_review") return "warning";
  if (status === "returned" || status === "reversed") return "danger";
  return "default";
}

function backfillChannelLabel(item: {
  paymentChannel: string;
  accountNameSnapshot: string | null;
  externalChannelLabel: string | null;
}): string {
  if (item.paymentChannel === "external_channel") {
    return `外部渠道：${item.externalChannelLabel || "历史外部付款"}`;
  }
  return item.accountNameSnapshot || (item.paymentChannel === "public_cash" ? "公共现金" : "公司对公户");
}

function toggleContributorExpanded(key: string) {
  expandedContributorKeys[key] = !expandedContributorKeys[key];
}

function openCreateBackfill(contributorKey?: string) {
  void router.push(
    contributorKey
      ? { path: "/资金账户/已归还本金补录/新建", query: { contributorKey } }
      : "/资金账户/已归还本金补录/新建"
  );
}

let version = 0;
async function load() {
  const token = ++version;
  const scopeVersion = actorVersion;
  const isCurrent = () => token === version && scopeVersion === actorVersion;
  loading.value = true;
  try {
    const result = await fetchPrincipalReturns(isCurrent);
    if (!isCurrent()) return;
    model.value = result;
    void refreshRowReturnToPrevious(result.items, isCurrent);
    const hasPayableScopes =
      result.payableScopeKeys.length > 0 || (result.directorProxyPayableScopeKeys?.length ?? 0) > 0;
    if (
      props.applicationId &&
      hasPayableScopes &&
      visibleSources.value.some((source) => source.applications.some((row) => row.canPay))
    ) {
      const balances = await fetchFundAccounts(isCurrent);
      if (isCurrent()) detailAccounts.value = balances.accounts;
    }
  } catch (failure) {
    if (isCurrent()) error.value = formatUnknownApiError(failure, "待归还账读取失败，请刷新重试");
  } finally {
    if (isCurrent()) loading.value = false;
  }
}

watch(
  actorScope,
  () => {
    const actor = actorId.value;
    actorVersion++;
    model.value = undefined;
    detailAccounts.value = [];
    resolvedCanReturnToPreviousByAppId.value = {};
    loading.value = false;
    busy.value = false;
    error.value = "";
    notice.value = "";
    selected.value = null;
    form.directorProxyReason = "";
    form.bankFeeYuan = "";
    form.voidRemainingAfterPayment = false;
    form.voidRemainingReason = "";
    form.password = "";
    voidReturnTarget.value = null;
    voidReturnError.value = null;
    recoveryPassword.value = "";
    storageReady.value = false;
    pending.value = null;
    if (!actor) return;
    try {
      pending.value = readPrincipalReturnCommand(actor);
      storageReady.value = Boolean(navigator.locks);
      if (!storageReady.value) error.value = "当前浏览器无法安全保存归还凭据";
    } catch (failure) {
      error.value = formatUnknownApiError(failure, "原归还凭据无法读取，请保留浏览器记录");
    }
    void load();
  },
  { immediate: true, flush: "sync" }
);

watch(
  () => props.applicationId,
  () => {
    selected.value = null;
    error.value = "";
    notice.value = "";
    form.directorProxyReason = "";
    form.bankFeeYuan = "";
    form.voidRemainingAfterPayment = false;
    form.voidRemainingReason = "";
    form.password = "";
    voidReturnTarget.value = null;
    voidReturnError.value = null;
    recoveryPassword.value = "";
    reverseTarget.value = null;
    reverseError.value = "";
    reverseForm.confirmationPassword = "";
  }
);

function open(selection: Selection) {
  if (busy.value || pending.value || !storageReady.value) return;
  error.value = "";
  notice.value = "";
  const prefillDraft =
    selection.kind === "act" &&
    (selection.action === "edit_draft" || selection.action === "save_draft" || selection.action === "resubmit");
  Object.assign(form, {
    amount: prefillDraft ? selection.application.requestedYuan : "",
    scopeKey: "",
    paidOn: chinaDateOnly(),
    note: prefillDraft ? (selection.application.reason ?? "") : "",
    directorProxyReason: "",
    bankFeeYuan: "",
    voidRemainingAfterPayment: false,
    voidRemainingReason: "",
    password: ""
  });
  allocations.value = {};
  selected.value = selection;
}

function close() {
  if (busy.value) return;
  selected.value = null;
  form.directorProxyReason = "";
  form.bankFeeYuan = "";
  form.voidRemainingAfterPayment = false;
  form.voidRemainingReason = "";
  form.password = "";
}

function positiveAmount(input: string) {
  const normalized = normalizeBusinessAmount(input.trim());
  if (!normalized || normalized === "0.0000") throw new Error("金额必须大于零");
  return normalized;
}

function makeCommand(selection: Selection, overrideAction?: PrincipalReturnAction): PrincipalReturnCommand {
  const idempotencyKey = crypto.randomUUID();
  const note = form.note.trim();
  const effectiveAction = selection.kind === "act" ? (overrideAction ?? selection.action) : null;
  const noteOptional = effectiveAction === "withdraw" || effectiveAction === "abandon";
  if (!noteOptional && !note) throw new Error("请填写办理说明或实付凭据");
  if (selection.kind === "apply") {
    const { sourceKind, sourceId } = selection.source;
    return {
      idempotencyKey,
      kind: "apply",
      input: { sourceKind, sourceId, amountYuan: positiveAmount(form.amount), reason: note }
    };
  }
  const { id: applicationId, revision: expectedRevision } = selection.application;
  if (needsPassword.value && !form.password) throw new Error("请输入确认密码");
  if (selection.kind === "act") {
    const action = effectiveAction!;
    const isDraftEditOrResubmit = action === "edit_draft" || action === "save_draft" || action === "resubmit";
    return {
      idempotencyKey,
      kind: "act",
      applicationId,
      requiresPassword: Boolean(needsPassword.value),
      input: {
        action,
        expectedRevision,
        nodeIndex: selection.nodeIndex,
        ...(note ? { reason: note } : {}),
        ...(isDraftEditOrResubmit ? { amountYuan: positiveAmount(form.amount) } : {}),
        reducedYuan: action === "reduce" ? positiveAmount(form.amount) : undefined
      }
    };
  }
  const currentAccount = payer.value;
  if (!currentAccount?.currentRegistrationId || !form.paidOn || props.accountLoading) {
    throw new Error("请核对实际付款账户及归还日期");
  }
  if (currentAccount.currentRegistrationId !== payerRegistrationId.value) {
    throw new Error("原有效登记已变化，请重新选择并核对付款账户");
  }
  const proxyError = validateDirectorProxyReason(form.directorProxyReason, isDirectorProxy.value);
  if (proxyError) throw new Error(proxyError);
  const normalizedProxyReason = normalizeDirectorProxyReason(
    form.directorProxyReason,
    isDirectorProxy.value
  );
  const bankFeeCents = parseOptionalBankFeeYuanToCentsString(
    form.bankFeeYuan,
    currentAccount.kind === "company"
  );
  const shouldVoidReturnRemaining =
    form.voidRemainingAfterPayment && payRemainingAfterEnterYuan.value !== null;
  const returnVoidReason = form.voidRemainingReason.trim();
  if (
    shouldVoidReturnRemaining &&
    (returnVoidReason.length < 2 || returnVoidReason.length > 500)
  ) {
    throw new Error("勾选作废剩余待付本金时，请填写作废原因（2-500字）");
  }
  const amountYuan = positiveAmount(form.amount);
  const sourceAllocations = sources.value.flatMap(({ id }) => {
    const rawAmount = allocations.value[id!] || "";
    return rawAmount.trim() ? [{ sourceBatchId: id!, amountYuan: positiveAmount(rawAmount) }] : [];
  });
  if (sumBusinessAmounts(sourceAllocations.map((line) => line.amountYuan)) !== amountYuan) {
    throw new Error("各来源分配合计必须等于实际归还金额");
  }
  return {
    idempotencyKey,
    kind: "pay",
    applicationId,
    input: {
      expectedRevision,
      scopeKey: currentAccount.scopeKey,
      expectedRegistrationId: currentAccount.currentRegistrationId,
      paidOn: form.paidOn,
      amountYuan,
      sourceAllocations,
      evidenceReference: note,
      ...(bankFeeCents ? { bankFeeCents } : {}),
      ...(normalizedProxyReason ? { directorProxyReason: normalizedProxyReason } : {}),
      ...(shouldVoidReturnRemaining
        ? { voidRemainingAfterPayment: true, voidRemainingReason: returnVoidReason }
        : {})
    }
  };
}

async function run(command: PrincipalReturnCommand, mode: "new" | "check" | "retry", password = "") {
  if (busy.value || !storageReady.value) return;
  const actor = actorId.value;
  const scopeVersion = actorVersion;
  const isCurrent = () => scopeVersion === actorVersion;
  busy.value = true;
  error.value = "";
  notice.value = "";
  try {
    const result = await runPrincipalReturnCommand(actor, command, mode, isCurrent, password);
    if (!isCurrent()) return;
    if (result.kind === "pending") {
      pending.value = result.command;
      selected.value = null;
      notice.value = "原办理结果待核对。请查询回执，或使用原内容继续办理。";
    } else if (result.kind === "rejected") {
      const isApprovalReviewAction =
        command.kind === "act" &&
        (command.input.action === "approve" ||
          command.input.action === "reject" ||
          command.input.action === "return_to_previous");
      if (isApprovalReviewAction && getActiveStoreRegistry()) {
        const stolen = await useContinuousApprovalStore().handleActionErrorAndCheckStolen(
          result.error,
          {
            action: command.input.action,
            businessType: "registered_principal_return",
            businessId: command.applicationId,
            routeFullPath: injectedRoute?.fullPath ?? ""
          }
        );
        if (stolen.handledAsStolen) {
          selected.value = null;
          error.value = "";
          notice.value = stolen.errorMessage;
          emit("mutated", {
            applicationId: command.applicationId,
            kind: "act",
            action: command.input.action
          });
          void load();
          return;
        }
      }
      error.value = formatUnknownApiError(result.error, "归还办理未提交，请核对原资料");
      void load();
    } else {
      pending.value = null;
      selected.value = null;
      form.directorProxyReason = "";
      form.bankFeeYuan = "";
      form.voidRemainingAfterPayment = false;
      form.voidRemainingReason = "";
      form.password = "";
      notice.value =
        result.kind === "recorded"
          ? "已核对到归还办理回执"
          : "本机原凭据已由其他页面处理，请查看最新待归还账";
      if (command.kind === "pay") emit("refreshAccounts");
      const isApprovalReviewAction =
        command.kind === "act" &&
        (command.input.action === "approve" ||
          command.input.action === "reject" ||
          command.input.action === "return_to_previous");
      if (isApprovalReviewAction) {
        await load();
        emit("approvalCompleted", {
          applicationId: command.applicationId,
          action: command.input.action
        });
        emit("mutated", {
          applicationId: command.applicationId,
          kind: "act",
          action: command.input.action
        });
        if (getActiveStoreRegistry()) {
          await useContinuousApprovalStore().notifyActionCompleted(
            {
              action: command.input.action,
              businessType: "registered_principal_return",
              businessId: command.applicationId,
              routeFullPath: injectedRoute?.fullPath ?? ""
            },
            { userId: auth.user?.id }
          );
        }
      } else if (command.kind === "act" || command.kind === "pay") {
        await load();
        emit("mutated", {
          applicationId: command.applicationId,
          kind: command.kind,
          ...(command.kind === "act" ? { action: command.input.action } : {})
        });
      } else {
        void load();
      }
    }
  } catch (failure) {
    if (isCurrent()) {
      error.value = formatUnknownApiError(failure, "原凭据无法安全处理，请保留浏览器记录");
    }
  } finally {
    if (isCurrent()) busy.value = false;
  }
}

function submit(overrideAction?: PrincipalReturnAction) {
  if (!selected.value || busy.value) return;
  try {
    const command = makeCommand(selected.value, overrideAction);
    const password = form.password;
    form.password = "";
    void run(command, "new", password);
  } catch (failure) {
    error.value = formatUnknownApiError(failure, "请核对办理内容");
  }
}

function recover(mode: "check" | "retry") {
  if (!pending.value || busy.value) return;
  const password = recoveryPassword.value;
  if (mode === "retry" && pendingNeedsPassword.value && !password) {
    error.value = "请重新输入确认密码";
    return;
  }
  recoveryPassword.value = "";
  void run(pending.value, mode, password);
}

function checkOriginal() {
  recover("check");
}

function retryOriginal() {
  recover("retry");
}

function dutyName(keys: string[]) {
  return (
    keys.flatMap((key) => (key in roleLabels ? [roleLabels[key as keyof typeof roleLabels]] : [])).join("、") ||
    "本次审批职责"
  );
}

async function reversePrincipalReturnPaymentWithCapability(
  applicationId: string,
  paymentId: string,
  input: Parameters<typeof reversePrincipalReturnPayment>[2],
  isCurrent: () => boolean
) {
  const capability = await fetchPrincipalReturns(isCurrent);
  const operationAllowed = capability.canReversePayment;
  if (!operationAllowed) {
    throw new Error("当前账号或资金状态不允许冲销该笔归还实付，请刷新后核对");
  }
  return reversePrincipalReturnPayment(applicationId, paymentId, input, isCurrent);
}

function openReversePayment(
  application: PrincipalReturnApplication,
  payment: PrincipalReturnPayment
) {
  if (busy.value || reverseBusy.value || pending.value) return;
  reverseError.value = "";
  reverseForm.reason = "";
  reverseForm.confirmationPassword = "";
  reverseForm.idempotencyKey = crypto.randomUUID();
  reverseTarget.value = { application, payment };
}

function closeReversePayment() {
  if (reverseBusy.value) return;
  reverseTarget.value = null;
  reverseForm.confirmationPassword = "";
  reverseError.value = "";
}

async function submitReversePayment() {
  if (!reverseTarget.value || reverseBusy.value) return;
  const reason = reverseForm.reason.trim();
  const password = reverseForm.confirmationPassword.trim();
  if (!reason) {
    reverseError.value = "请填写冲销作废原因";
    return;
  }
  if (!password) {
    reverseError.value = "请输入本人登录密码进行二次确认";
    return;
  }
  const { application, payment } = reverseTarget.value;
  const scopeVersion = actorVersion;
  const isCurrent = () => scopeVersion === actorVersion;
  reverseBusy.value = true;
  reverseError.value = "";
  error.value = "";
  notice.value = "";
  try {
    await reversePrincipalReturnPaymentWithCapability(
      application.id,
      payment.id,
      {
        expectedRevision: application.revision,
        ...(payment.currentAccountRegistrationId
          ? { expectedRegistrationId: payment.currentAccountRegistrationId }
          : {}),
        reason,
        confirmationPassword: password,
        idempotencyKey: reverseForm.idempotencyKey
      },
      isCurrent
    );
    if (!isCurrent()) return;
    reverseTarget.value = null;
    reverseForm.confirmationPassword = "";
    notice.value = "已冲销该笔本金归还实付，资金账户余额与待归还本金已同步恢复";
    if (payment.scopeKey !== "public_cash") {
      const matchedFee = await lookupPrincipalReturnAttachedBankFee(payment.scopeKey, payment.id);
      if (isCurrent()) {
        reversedBankFeeNotice.value = {
          scopeKey: payment.scopeKey,
          paidOn: payment.paidOn,
          fee: matchedFee,
          fallbackPath: buildPrincipalReturnBankFeeLedgerPath(payment.scopeKey, payment.paidOn)
        };
      }
    } else {
      reversedBankFeeNotice.value = null;
    }
    emit("refreshAccounts");
    await load();
    emit("mutated", {
      applicationId: application.id,
      kind: "reverse"
    });
  } catch (failure) {
    if (isCurrent()) {
      reverseError.value = formatUnknownApiError(failure, "冲销作废本金归还实付失败，请刷新核对");
    }
  } finally {
    if (isCurrent()) reverseBusy.value = false;
  }
}
</script>

<template>
  <section class="principal-returns">
    <div
      v-if="!applicationId"
      class="principal-returns__toolbar"
    >
      <div class="principal-returns__toolbar-text">
        <p class="principal-returns__toolbar-title">
          按出资方跨项目统一滚动核算待归还本金
        </p>
        <p class="principal-returns__toolbar-desc">
          已发生的线下本金归还（不分接管前后）请点「补录已归还本金」逐笔登记，系统按借入时间从早到晚自动冲抵；尚未归还的剩余本金继续通过下方「发起归还申请」审批执行。
        </p>
      </div>
      <div class="principal-returns__toolbar-actions">
        <t-button
          v-if="canBackfillRepayment"
          theme="primary"
          @click="openCreateBackfill()"
        >
          补录已归还本金
        </t-button>
      </div>
    </div>

    <JgFormDraftListPanel
      v-if="canBackfillRepayment && !applicationId"
      form-key="principal_repayment_backfill"
      title="我的已归还本金补录草稿"
      @resume="resumeBackfillDraft"
    />

    <t-alert
      v-if="error && !selected"
      theme="error"
      :message="error"
    />
    <t-alert
      v-if="notice"
      theme="info"
      :message="notice"
    />
    <t-alert
      v-if="reversedBankFeeNotice"
      data-testid="principal-return-reversal-bank-fee-alert"
      theme="warning"
      :title="
        reversedBankFeeNotice.fee
          ? `关联随单银行手续费未自动冲销（${reversedBankFeeNotice.fee.code} · ${formatLedgerMoney(reversedBankFeeNotice.fee.amountYuan)} · ${reversedBankFeeNotice.fee.statusLabel}）`
          : '提示：本金归还冲销不会自动冲销关联的随单银行手续费'
      "
      :message="
        reversedBankFeeNotice.fee?.status === 'reversed'
          ? '该笔随单银行手续费已单独冲销，可点击右侧直达查看留痕记录。'
          : '按公司银行扣费记账口径，银行不退手续费，冲销本金归还默认保留原手续费；若该笔手续费确属误录，请点击右侧直达关联银行手续费记录由财务主管单独冲销。'
      "
    >
      <template #operation>
        <JgBusinessRecordLink
          :new-tab="true"
          :to="
            reversedBankFeeNotice.fee
              ? `/资金账户/银行扣费/${encodeURIComponent(reversedBankFeeNotice.fee.id)}`
              : reversedBankFeeNotice.fallbackPath
          "
          :label="
            reversedBankFeeNotice.fee
              ? `查看手续费单（${reversedBankFeeNotice.fee.code}）`
              : '前往资金明细查看银行手续费'
          "
          size="small"
        />
      </template>
    </t-alert>

    <t-card
      v-if="pending"
      title="原归还办理待核对"
    >
      <p>请先核对原回执。需要继续办理时沿用原登记内容。</p>
      <t-input
        v-if="pendingNeedsPassword"
        v-model="recoveryPassword"
        type="password"
        placeholder="重试时输入确认密码"
        autocomplete="off"
      />
      <div class="principal-returns__actions">
        <t-button
          variant="outline"
          :disabled="busy"
          @click="checkOriginal"
        >
          查询原回执
        </t-button>
        <t-button
          :loading="busy"
          @click="retryOriginal"
        >
          按原内容重试
        </t-button>
      </div>
    </t-card>

    <p v-if="model && !hasAnyVisibleContent">
      {{ applicationId ? '当前没有可查看的归还申请。' : '当前没有可查看的垫资本金或已归还补录记录。' }}
    </p>

    <t-card
      v-for="contributor in contributorSummaries"
      :key="contributor.contributorKey"
      :bordered="true"
    >
      <div class="principal-returns__contributor-head">
        <div class="principal-returns__contributor-title">
          <strong>{{ contributor.contributorName }}</strong>
          <t-tag
            size="small"
            variant="light"
          >
            {{ contributorKindLabel(contributor.contributorKind) }}
          </t-tag>
          <t-tag
            v-if="contributor.excessRepaidYuan !== '0.0000'"
            size="small"
            theme="warning"
            variant="light"
          >
            超还待核对差额 {{ formatLedgerMoney(contributor.excessRepaidYuan) }}
          </t-tag>
          <t-tag
            v-if="contributor.pendingBackfillCount > 0"
            size="small"
            theme="primary"
            variant="outline"
          >
            待复核补录 {{ contributor.pendingBackfillCount }} 笔（{{ formatLedgerMoney(contributor.pendingBackfillYuan) }}）
          </t-tag>
        </div>

        <div class="principal-returns__contributor-actions">
          <t-button
            v-if="canBackfillRepayment"
            size="small"
            theme="primary"
            variant="outline"
            @click="openCreateBackfill(contributor.contributorKey)"
          >
            补录已归还本金
          </t-button>
          <t-button
            size="small"
            variant="outline"
            @click="toggleContributorExpanded(contributor.contributorKey)"
          >
            {{
              expandedContributorKeys[contributor.contributorKey]
                ? '收起逐笔明细'
                : `展开明细（借入 ${contributor.origins.length} · 补录 ${contributor.backfills.length}）`
            }}
          </t-button>
        </div>
      </div>

      <BusinessStatusSummary
        :items="[
          { label: '累计借入本金', value: formatLedgerMoney(contributor.totalPrincipalYuan) },
          { label: '正式申请已还', value: formatLedgerMoney(contributor.totalFormalPaidYuan) },
          { label: '补录已归还', value: formatLedgerMoney(contributor.totalBackfillRepaidYuan) },
          { label: '双向互抵', value: formatLedgerMoney(contributor.totalBilateralOffsetYuan ?? '0.0000') },
          { label: '超还/待核对差额', value: formatLedgerMoney(contributor.excessRepaidYuan) },
          { label: '当前净待还本金', value: formatLedgerMoney(contributor.netRemainingPrincipalYuan) }
        ]"
        appearance="metrics"
      />

      <div
        v-if="expandedContributorKeys[contributor.contributorKey]"
        class="principal-returns__expanded"
      >
        <div class="principal-returns__section">
          <h3 class="principal-returns__subheading">
            一、逐笔借入本金与正式归还申请（按借入时间从早到晚滚动抵扣）
          </h3>
          <p
            v-if="!contributor.origins.length"
            class="principal-returns__muted"
          >
            该出资方暂未录入借入记录，当前补录已归还金额已暂挂为超还差额，后续补录借入将自动冲抵。
          </p>

          <div
            v-for="origin in contributor.origins"
            :key="`${origin.sourceKind}:${origin.sourceId}`"
            class="principal-returns__origin-card"
          >
            <div class="principal-returns__origin-head">
              <div class="principal-returns__origin-meta">
                <span class="jg-mono-code">{{ origin.occurredOn }}</span>
                <strong>{{ origin.projectName || (origin.projectId ? '原登记项目' : '公司日常') }}</strong>
                <t-tag
                  size="small"
                  variant="outline"
                >
                  {{ origin.sourceKind === 'payment_advance' ? '付款自动垫资' : '垫资与借款到账' }}
                </t-tag>
                <JgBusinessRecordLink
                  v-if="origin.sourceKind === 'advance_receipt'"
                  :to="`/资金账户/垫资借款/${encodeURIComponent(origin.sourceId)}`"
                  :label="origin.code || '查看借入单'"
                  :new-tab="false"
                />
              </div>

              <t-button
                v-if="sourceByKey.get(`${origin.sourceKind}:${origin.sourceId}`)?.canApply"
                size="small"
                :disabled="!storageReady || busy || !!pending"
                @click="open({ kind: 'apply', source: sourceByKey.get(`${origin.sourceKind}:${origin.sourceId}`)! })"
              >
                发起归还申请
              </t-button>
            </div>

            <div class="principal-returns__origin-nums">
              <span>有效本金：<strong class="jg-money">{{ formatLedgerMoney(origin.effectivePrincipalYuan) }}</strong></span>
              <span>补录滚动抵扣：<strong class="jg-money">{{ formatLedgerMoney(origin.backfillAllocatedYuan) }}</strong></span>
              <span>正式已还：<strong class="jg-money">{{ formatLedgerMoney(origin.formalPaidYuan) }}</strong></span>
              <span>在途占额：<strong class="jg-money">{{ formatLedgerMoney(origin.formalReservedYuan) }}</strong></span>
              <span>剩余待还：<strong class="jg-money">{{ formatLedgerMoney(origin.remainingPrincipalYuan) }}</strong></span>
              <span>可发起申请：<strong class="jg-money">{{ formatLedgerMoney(origin.availableForFormalApplyYuan) }}</strong></span>
            </div>

            <template v-if="sourceByKey.get(`${origin.sourceKind}:${origin.sourceId}`)?.applications.length">
              <div
                v-for="application in sourceByKey.get(`${origin.sourceKind}:${origin.sourceId}`)!.applications"
                :key="application.id"
                class="principal-returns__application"
              >
                <p>
                  <strong>{{ statusNames[application.status] }}</strong> · 申请 {{ formatLedgerMoney(application.requestedYuan) }}
                  <template v-if="application.approvedYuan !== null">
                    · 批准 {{ formatLedgerMoney(application.approvedYuan) }}
                  </template>
                  · 已付 {{ formatLedgerMoney(application.paidYuan) }}
                </p>
                <t-alert
                  v-if="principalReturnShortClosedSummary(application)"
                  theme="info"
                  :message="principalReturnShortClosedSummary(application)"
                />
                <ul v-if="application.payments.length">
                  <li
                    v-for="payment in application.payments"
                    :key="payment.id"
                  >
                    <div class="principal-returns__payment-line">
                      <span>
                        {{ payment.paidOn }} · {{ accountName(payment.scopeKey) }} · {{ formatLedgerMoney(payment.amountYuan) }} · {{ payment.evidenceReference }}
                      </span>
                      <t-tag
                        v-if="payment.status === 'reversed'"
                        size="small"
                        theme="danger"
                        variant="light"
                      >
                        已冲销
                      </t-tag>
                      <span
                        v-if="payment.status === 'reversed' && payment.reversalReason"
                        class="principal-returns__muted"
                      >
                        （原因：{{ payment.reversalReason }}）
                      </span>
                      <span
                        v-if="payment.status === 'reversed' && payment.scopeKey !== 'public_cash'"
                        class="principal-returns__muted"
                      >
                        冲销不自动冲减银行手续费，如系误录请单独核查：
                        <JgBusinessRecordLink
                          :new-tab="true"
                          :to="resolvePrincipalReturnBankFeePath(payment)"
                          :label="resolvePrincipalReturnBankFeeLabel(payment)"
                          size="small"
                        />
                      </span>
                      <t-button
                        v-if="payment.canReverse"
                        size="small"
                        theme="danger"
                        variant="outline"
                        :disabled="busy || reverseBusy || !!pending"
                        @click="openReversePayment(application, payment)"
                      >
                        冲销作废
                      </t-button>
                      <span
                        v-else-if="payment.reverseBlockedReason"
                        class="principal-returns__muted"
                      >
                        {{ payment.reverseBlockedReason }}
                      </span>
                    </div>
                    <ul v-if="payment.sourceAllocations?.length">
                      <li
                        v-for="line in payment.sourceAllocations"
                        :key="line.sourceBatchId"
                      >
                        {{ line.sourceLabel }} · {{ formatLedgerMoney(line.amountYuan) }}
                      </li>
                    </ul>
                  </li>
                </ul>
                <div class="principal-returns__actions">
                  <template
                    v-for="duty in application.approvalDuties"
                    :key="duty.nodeIndex"
                  >
                    <t-button
                      variant="outline"
                      :disabled="!storageReady || busy || !!pending"
                      @click="open({ kind: 'act', application, action: 'approve', nodeIndex: duty.nodeIndex, requiresSelfPassword: duty.requiresSelfPassword })"
                    >
                      同意（{{ dutyName(duty.roleKeys) }}）
                    </t-button>
                    <t-button
                      v-if="canReturnToPreviousForDuty(application, duty)"
                      theme="warning"
                      variant="outline"
                      :disabled="!storageReady || busy || !!pending"
                      @click="open({ kind: 'act', application, action: 'return_to_previous', nodeIndex: duty.nodeIndex, requiresSelfPassword: duty.requiresSelfPassword })"
                    >
                      退回上一节点
                    </t-button>
                    <t-button
                      variant="outline"
                      :disabled="!storageReady || busy || !!pending"
                      @click="open({ kind: 'act', application, action: 'reject', nodeIndex: duty.nodeIndex, requiresSelfPassword: duty.requiresSelfPassword })"
                    >
                      驳回（{{ dutyName(duty.roleKeys) }}）
                    </t-button>
                    <DutySmsStatusPanel
                      v-if="actorId"
                      :key="`${actorId}:${application.id}:review-${duty.nodeIndex}`"
                      domain="fund-accounts/principal-returns"
                      :business-id="application.id"
                      :duty-key="`review-${duty.nodeIndex}`"
                    />
                  </template>
                  <DutySmsStatusPanel
                    v-if="actorId && application.canPay"
                    :key="`${actorId}:${application.id}:pay`"
                    domain="fund-accounts/principal-returns"
                    :business-id="application.id"
                    duty-key="pay"
                  />
                  <t-button
                    v-if="application.canWithdraw"
                    theme="warning"
                    variant="outline"
                    :disabled="!storageReady || busy || !!pending"
                    @click="open({ kind: 'act', application, action: 'withdraw' })"
                  >
                    撤回申请
                  </t-button>
                  <t-button
                    v-if="application.canEditDraft"
                    theme="primary"
                    variant="outline"
                    :disabled="!storageReady || busy || !!pending"
                    @click="open({ kind: 'act', application, action: 'resubmit' })"
                  >
                    编辑草稿 / 重提
                  </t-button>
                  <t-button
                    v-if="application.canAbandon"
                    theme="danger"
                    variant="outline"
                    :disabled="!storageReady || busy || !!pending"
                    @click="open({ kind: 'act', application, action: 'abandon' })"
                  >
                    放弃申请
                  </t-button>
                  <t-button
                    v-if="application.canReduce"
                    variant="outline"
                    :disabled="!storageReady || busy || !!pending"
                    @click="open({ kind: 'act', application, action: 'reduce' })"
                  >
                    核减批准金额
                  </t-button>
                  <t-button
                    v-if="application.canPay"
                    :disabled="!storageReady || busy || !!pending || !payerAccounts.length"
                    @click="open({ kind: 'pay', application })"
                  >
                    {{ payRowButtonLabel }}
                  </t-button>
                  <t-button
                    v-if="application.canVoidRemaining"
                    theme="danger"
                    variant="outline"
                    :disabled="!storageReady || busy || !!pending || voidReturnLoading"
                    @click="openVoidPrincipalReturnDialog(application)"
                  >
                    {{ isZeroPrincipalYuan(application.paidYuan) ? "作废待付单" : "作废剩余未付" }}
                  </t-button>
                </div>
              </div>
            </template>
          </div>
        </div>

        <div class="principal-returns__section">
          <h3 class="principal-returns__subheading">
            二、已归还本金补录记录（滚动核销明细）
          </h3>
          <p
            v-if="!contributor.backfills.length"
            class="principal-returns__muted"
          >
            暂无已归还本金补录记录。
          </p>
          <div
            v-for="bf in contributor.backfills"
            :key="bf.id"
            class="principal-returns__backfill-row"
          >
            <div class="principal-returns__backfill-main">
              <span class="jg-mono-code">{{ bf.paidOn }}</span>
              <JgBusinessRecordLink
                :to="`/资金账户/已归还本金补录/${encodeURIComponent(bf.id)}`"
                :label="bf.code"
                :new-tab="false"
              />
              <strong class="jg-money">{{ formatLedgerMoney(bf.amountYuan) }}</strong>
              <t-tag
                size="small"
                :theme="backfillStatusTheme(bf.status)"
                variant="light"
              >
                {{ backfillStatusLabel(bf.status) }}
              </t-tag>
              <span class="principal-returns__muted">{{ backfillChannelLabel(bf) }}</span>
              <t-tag
                v-if="bf.thirdPartyPayeeEnabled"
                size="small"
                theme="warning"
                variant="light"
              >
                第三方代收：{{ bf.actualPayeeName }}
              </t-tag>
            </div>
            <p
              v-if="bf.thirdPartyPayeeEnabled && bf.thirdPartyPayeeBasis"
              class="principal-returns__muted"
            >
              代收依据：{{ bf.thirdPartyPayeeBasis }}
            </p>
          </div>
        </div>
      </div>
    </t-card>

    <t-card
      v-for="source in standaloneSources"
      :key="`${source.sourceKind}:${source.sourceId}`"
      :title="source.contributorName"
    >
      <p>{{ source.projectName || (source.projectId ? '原登记项目' : '公司日常（不属于项目）') }}</p>
      <BusinessStatusSummary
        v-if="!source.delegatedOnly"
        :items="[
          { label: '原本金', value: principalAmount(source.principalYuan) },
          { label: '已归还', value: principalAmount(source.paidYuan) },
          { label: '剩余本金', value: remainingPrincipal(source) },
          { label: '在途', value: principalAmount(source.reservedYuan) },
          { label: '可申请', value: principalAmount(source.availableYuan) }
        ]"
        appearance="metrics"
      />
      <JgBusinessRecordLink
        v-if="source.sourceKind === 'proxy_payment' && !source.delegatedOnly"
        :to="{ path: '/公司互转台账', query: { projectId: source.projectId ?? undefined, originalInterEntityRelationshipId: source.sourceId, view: 'history' } }"
        label="查看公司代付归还"
        :new-tab="true"
      />
      <t-button
        v-if="source.canApply"
        :disabled="!storageReady || busy || !!pending"
        @click="open({ kind: 'apply', source })"
      >
        发起归还申请
      </t-button>
      <h2
        v-if="source.applications.length"
        class="principal-returns__heading"
      >
        {{ applicationId ? '本次归还申请' : '归还申请与执行' }}
      </h2>
      <div
        v-for="application in source.applications"
        :key="application.id"
        class="principal-returns__application"
      >
        <p>
          <strong>{{ statusNames[application.status] }}</strong> · 申请 {{ formatYuanDisplay(application.requestedYuan) }}<template v-if="application.approvedYuan !== null">
            · 批准 {{ formatYuanDisplay(application.approvedYuan) }}
          </template> · 已付 {{ formatYuanDisplay(application.paidYuan) }}
        </p>
        <t-alert
          v-if="principalReturnShortClosedSummary(application)"
          theme="info"
          :message="principalReturnShortClosedSummary(application)"
        />
        <ul v-if="application.payments.length">
          <li
            v-for="payment in application.payments"
            :key="payment.id"
          >
            <div class="principal-returns__payment-line">
              <span>
                {{ payment.paidOn }} · {{ accountName(payment.scopeKey) }} · {{ formatYuanDisplay(payment.amountYuan) }} · {{ payment.evidenceReference }}
              </span>
              <t-tag
                v-if="payment.status === 'reversed'"
                size="small"
                theme="danger"
                variant="light"
              >
                已冲销
              </t-tag>
              <span
                v-if="payment.status === 'reversed' && payment.reversalReason"
                class="principal-returns__muted"
              >
                （原因：{{ payment.reversalReason }}）
              </span>
              <span
                v-if="payment.status === 'reversed' && payment.scopeKey !== 'public_cash'"
                class="principal-returns__muted"
              >
                冲销不自动冲减银行手续费，如系误录请单独核查：
                <JgBusinessRecordLink
                  :new-tab="true"
                  :to="resolvePrincipalReturnBankFeePath(payment)"
                  :label="resolvePrincipalReturnBankFeeLabel(payment)"
                  size="small"
                />
              </span>
              <t-button
                v-if="payment.canReverse"
                size="small"
                theme="danger"
                variant="outline"
                :disabled="busy || reverseBusy || !!pending"
                @click="openReversePayment(application, payment)"
              >
                冲销作废
              </t-button>
              <span
                v-else-if="payment.reverseBlockedReason"
                class="principal-returns__muted"
              >
                {{ payment.reverseBlockedReason }}
              </span>
            </div>
            <ul v-if="payment.sourceAllocations?.length">
              <li
                v-for="line in payment.sourceAllocations"
                :key="line.sourceBatchId"
              >
                {{ line.sourceLabel }} · {{ formatYuanDisplay(line.amountYuan) }}
              </li>
            </ul>
          </li>
        </ul>
        <div class="principal-returns__actions">
          <template
            v-for="duty in application.approvalDuties"
            :key="duty.nodeIndex"
          >
            <t-button
              variant="outline"
              :disabled="!storageReady || busy || !!pending"
              @click="open({ kind: 'act', application, action: 'approve', nodeIndex: duty.nodeIndex, requiresSelfPassword: duty.requiresSelfPassword })"
            >
              同意（{{ dutyName(duty.roleKeys) }}）
            </t-button>
            <t-button
              v-if="canReturnToPreviousForDuty(application, duty)"
              theme="warning"
              variant="outline"
              :disabled="!storageReady || busy || !!pending"
              @click="open({ kind: 'act', application, action: 'return_to_previous', nodeIndex: duty.nodeIndex, requiresSelfPassword: duty.requiresSelfPassword })"
            >
              退回上一节点
            </t-button>
            <t-button
              variant="outline"
              :disabled="!storageReady || busy || !!pending"
              @click="open({ kind: 'act', application, action: 'reject', nodeIndex: duty.nodeIndex, requiresSelfPassword: duty.requiresSelfPassword })"
            >
              驳回（{{ dutyName(duty.roleKeys) }}）
            </t-button>
            <DutySmsStatusPanel
              v-if="actorId"
              :key="`${actorId}:${application.id}:review-${duty.nodeIndex}`"
              domain="fund-accounts/principal-returns"
              :business-id="application.id"
              :duty-key="`review-${duty.nodeIndex}`"
            />
          </template>
          <DutySmsStatusPanel
            v-if="actorId && application.canPay"
            :key="`${actorId}:${application.id}:pay`"
            domain="fund-accounts/principal-returns"
            :business-id="application.id"
            duty-key="pay"
          />
          <t-button
            v-if="application.canWithdraw"
            theme="warning"
            variant="outline"
            :disabled="!storageReady || busy || !!pending"
            @click="open({ kind: 'act', application, action: 'withdraw' })"
          >
            撤回申请
          </t-button>
          <t-button
            v-if="application.canEditDraft"
            theme="primary"
            variant="outline"
            :disabled="!storageReady || busy || !!pending"
            @click="open({ kind: 'act', application, action: 'resubmit' })"
          >
            编辑草稿 / 重提
          </t-button>
          <t-button
            v-if="application.canAbandon"
            theme="danger"
            variant="outline"
            :disabled="!storageReady || busy || !!pending"
            @click="open({ kind: 'act', application, action: 'abandon' })"
          >
            放弃申请
          </t-button>
          <t-button
            v-if="application.canReduce"
            variant="outline"
            :disabled="!storageReady || busy || !!pending"
            @click="open({ kind: 'act', application, action: 'reduce' })"
          >
            核减批准金额
          </t-button>
          <t-button
            v-if="application.canPay"
            :disabled="!storageReady || busy || !!pending || !payerAccounts.length"
            @click="open({ kind: 'pay', application })"
          >
            {{ payRowButtonLabel }}
          </t-button>
          <t-button
            v-if="application.canVoidRemaining"
            theme="danger"
            variant="outline"
            :disabled="!storageReady || busy || !!pending || voidReturnLoading"
            @click="openVoidPrincipalReturnDialog(application)"
          >
            {{ isZeroPrincipalYuan(application.paidYuan) ? "作废待付单" : "作废剩余未付" }}
          </t-button>
        </div>
      </div>
    </t-card>

    <t-dialog
      attach="body"
      :visible="!!selected"
      :header="dialogTitle"
      :confirm-btn="{ content: dialogConfirmLabel, theme: selected?.kind === 'act' && selected.action === 'abandon' ? 'danger' : selected?.kind === 'act' && selected.action === 'withdraw' ? 'warning' : 'primary', loading: busy }"
      :close-on-overlay-click="false"
      @confirm="submit()"
      @close="close"
    >
      <t-alert
        v-if="error"
        theme="error"
        :message="error"
      />
      <t-alert
        v-if="selected?.kind === 'act' && selected.action === 'withdraw'"
        theme="info"
        message="撤回后将终止本轮审批并释放归还额度占用，单据自动退回「草稿」状态，您可修改金额或原因后重新提交审批，或放弃申请。"
      />
      <t-alert
        v-else-if="selected?.kind === 'act' && selected.action === 'abandon'"
        theme="warning"
        message="确认放弃后，本单据状态将变更为「已放弃」，不可再编辑或提交，操作记录将留痕备查。"
      />
      <t-form
        v-if="selected"
        label-align="top"
        @submit="submit()"
      >
        <t-form-item
          v-if="selected.kind !== 'act' || selected.action === 'reduce' || selected.action === 'edit_draft' || selected.action === 'save_draft' || selected.action === 'resubmit'"
          :label="selected.kind === 'act' && selected.action === 'reduce' ? '核减后的批准总额（元）' : '金额（元）'"
        >
          <JgMoneyInput
            v-model="form.amount"
            unit="yuan"
            :max-decimals="4"
            placeholder="最多四位小数"
          />
        </t-form-item>
        <template v-if="selected.kind === 'pay'">
          <t-form-item label="实际付款账户">
            <t-select
              v-model="form.scopeKey"
              :options="payerAccounts.map(account => ({ value: account.scopeKey, label: account.name }))"
            />
          </t-form-item>
          <t-form-item label="实际归还日期">
            <t-date-picker
              v-model="form.paidOn"
              format="YYYY-MM-DD"
              value-type="YYYY-MM-DD"
            />
          </t-form-item>
          <p v-if="payer && !sources.length">
            该账户没有已知可分配金额的来源。
          </p>
          <t-form-item
            v-for="(source, index) in sources"
            :key="source.id"
            :label="`来源 ${index + 1} · ${source.sourceName || '待核对来源'} · 可用 ${formatYuanDisplay(source.amountYuan)}`"
          >
            <JgMoneyInput
              :model-value="allocations[source.id!] ?? ''"
              unit="yuan"
              :max-decimals="4"
              placeholder="本次使用金额（元）"
              @update:model-value="(val) => (allocations[source.id!] = val)"
            />
          </t-form-item>
          <DirectorProxyPaymentField
            v-model="form.directorProxyReason"
            :visible="isDirectorProxy"
            :disabled="busy"
          />
          <BankFeeOptionalField
            v-model="form.bankFeeYuan"
            :visible="payer?.kind === 'company'"
            :disabled="busy"
            hint="仅从我方转出公司对公户余额额外扣减并归入「公司日常 / 财务费用」，绝不占用待归还本金额度。"
          />
          <JgVoidRemainingAfterPayField
            v-if="payRemainingAfterEnterYuan !== null"
            v-model:checked="form.voidRemainingAfterPayment"
            v-model:reason="form.voidRemainingReason"
            :remaining-after-pay-yuan-text="payRemainingAfterEnterYuan"
            :disabled="busy"
          />
        </template>
        <t-form-item
          :label="
            selected.kind === 'pay'
              ? '实付凭据'
              : selected.kind === 'act' && selected.action === 'return_to_previous'
                ? '退回上一节点原因（必填）'
                : selected.kind === 'act' && selected.action === 'withdraw'
                  ? '撤回原因（选填）'
                  : selected.kind === 'act' && selected.action === 'abandon'
                    ? '放弃原因（选填）'
                    : '办理说明'
          "
        >
          <t-textarea
            v-model="form.note"
            :placeholder="
              selected.kind === 'act' && selected.action === 'withdraw'
                ? '撤回原因（选填）'
                : selected.kind === 'act' && selected.action === 'abandon'
                  ? '放弃原因（选填）'
                  : ''
            "
          />
        </t-form-item>
        <t-form-item
          v-if="needsPassword"
          label="确认密码"
        >
          <t-input
            v-model="form.password"
            type="password"
            autocomplete="off"
          />
        </t-form-item>
        <div
          v-if="selected.kind === 'act' && selected.action === 'resubmit' && selected.application.canEditDraft"
          class="principal-returns__actions"
        >
          <t-button
            variant="outline"
            :loading="busy"
            @click="submit('edit_draft')"
          >
            仅保存草稿
          </t-button>
        </div>
      </t-form>
    </t-dialog>

    <t-dialog
      attach="body"
      :visible="!!reverseTarget"
      header="冲销作废本金归还实付"
      :confirm-btn="{ content: '确认冲销并回补余额', theme: 'danger', loading: reverseBusy }"
      cancel-btn="取消"
      :close-on-overlay-click="false"
      @confirm="submitReversePayment"
      @close="closeReversePayment"
    >
      <t-alert
        v-if="reverseError"
        theme="error"
        :message="reverseError"
      />
      <p
        v-if="reverseTarget"
        class="principal-returns__muted"
      >
        将冲销 {{ reverseTarget.payment.paidOn }} · {{ accountName(reverseTarget.payment.scopeKey) }} · {{ formatLedgerMoney(reverseTarget.payment.amountYuan) }} 的归还实付记录，同步回补原资金账户余额与来源批次，并恢复对应待归还本金。
      </p>
      <t-alert
        v-if="reverseTarget && reverseTarget.payment.scopeKey !== 'public_cash'"
        theme="info"
        message="提示：按公司银行扣费记账口径，冲销本金归还实付不会自动冲销随单银行手续费；如该笔手续费确属误录，冲销后请前往关联银行手续费记录由财务主管单独冲销。"
      />
      <t-form
        v-if="reverseTarget"
        label-align="top"
        @submit="submitReversePayment"
      >
        <t-form-item
          label="冲销原因"
          required-mark
        >
          <t-textarea
            v-model="reverseForm.reason"
            placeholder="请填写冲销作废原因（如录错账户、银行退票重付等）"
            :maxlength="1000"
          />
        </t-form-item>
        <t-form-item
          label="本人登录密码二次确认"
          required-mark
        >
          <t-input
            v-model="reverseForm.confirmationPassword"
            type="password"
            placeholder="请输入本人当前登录密码"
            autocomplete="off"
          />
        </t-form-item>
      </t-form>
    </t-dialog>
    <JgVoidRemainingPaymentDialog
      v-if="voidReturnTarget"
      :visible="Boolean(voidReturnTarget)"
      :loading="voidReturnLoading"
      :code="voidReturnTarget.id.slice(0, 8).toUpperCase()"
      title-label="本金归还申请单"
      :approved-yuan-text="voidReturnTarget.approvedYuan ?? voidReturnTarget.requestedYuan"
      :paid-yuan-text="voidReturnTarget.paidYuan"
      :remaining-yuan-text="principalReturnRemainingPlainYuan(voidReturnTarget)"
      :is-zero-paid="isZeroPrincipalYuan(voidReturnTarget.paidYuan)"
      :error-message="voidReturnError"
      @update:visible="(v) => { if (!v) { voidReturnTarget = null; voidReturnError = null; } }"
      @confirm="confirmVoidPrincipalReturnRemaining"
    />
  </section>
</template>

<style scoped>
.principal-returns {
  display: grid;
  gap: var(--jg-space-lg);
  justify-items: start;
}

.principal-returns :deep(.t-card) {
  width: 100%;
}

.principal-returns__toolbar {
  width: 100%;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-md);
  padding: var(--jg-space-md);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
}

.principal-returns__toolbar-text {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-xs);
  max-width: 720px;
}

.principal-returns__toolbar-title {
  margin: 0;
  font-size: var(--jg-font-size-section-title);
  font-weight: 600;
  color: var(--jg-color-text-primary);
}

.principal-returns__toolbar-desc {
  margin: 0;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-muted);
}

.principal-returns__toolbar-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}

.principal-returns__contributor-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-md);
  margin-bottom: var(--jg-space-md);
}

.principal-returns__contributor-title,
.principal-returns__contributor-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.principal-returns__expanded {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-lg);
  margin-top: var(--jg-space-md);
  padding-top: var(--jg-space-md);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border);
}

.principal-returns__section {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-sm);
}

.principal-returns__subheading {
  margin: 0;
  font-size: var(--jg-font-size-body);
  font-weight: 600;
  color: var(--jg-color-text-primary);
}

.principal-returns__origin-card {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
}

.principal-returns__origin-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
}

.principal-returns__origin-meta,
.principal-returns__origin-nums {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-md);
  font-size: var(--jg-font-size-body);
}

.principal-returns__backfill-row {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-xs);
  padding: var(--jg-space-sm) var(--jg-space-md);
  border-radius: var(--jg-radius-control);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
}

.principal-returns__backfill-main {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
  font-size: var(--jg-font-size-body);
}

.principal-returns__muted {
  margin: 0;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-muted);
}

.principal-returns__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-md);
  margin-block: var(--jg-space-md);
}

.principal-returns__heading {
  font-size: var(--jg-font-size-section-title);
}

.principal-returns__application {
  overflow-wrap: anywhere;
  padding-block: var(--jg-space-sm);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border);
}

.principal-returns__payment-line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
}
</style>
