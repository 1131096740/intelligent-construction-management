<script setup lang="ts">
import { chinaDateOnly, chinaDateTimeInput } from "@jiangkong/shared-domain";
import { computed, inject, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { getActiveStoreRegistry } from "../../stores/reactive-store";
import { routeLocationKey } from "vue-router";
import { fetchFundAccountTransfers, type FundTransfer, type FundTransferAction, type FundTransferReadModel, type FundTransferStatus } from "../../api/fund-account-transfer.api";
import type { FundAccount, FundAvailableSource } from "../../api/fund-account.api";
import { formatUnknownApiError } from "../../api/error-message";
import BankFeeOptionalField from "../../components/BankFeeOptionalField.vue";
import ApprovalWithdrawDialog, { type ApprovalWithdrawFact } from "../../components/ApprovalWithdrawDialog.vue";
import DutySmsStatusPanel from "../../components/DutySmsStatusPanel.vue";
import JgMoneyInput from "../../components/JgMoneyInput.vue";
import JgStatusTag from "../../components/JgStatusTag.vue";
import { parseOptionalBankFeeYuanToCentsString } from "../../lib/bank-fee-input";
import { scrollDeepLinkTargetIntoView } from "../../lib/deep-link-focus";
import { formatYuanDisplay } from "../../lib/money";
import { readSingleRouteQuery } from "../../lib/new-tab-navigation";
import { useAuthStore } from "../../auth/auth.store";
import { useContinuousApprovalStore } from "../../stores/continuous-approval.store";
import { readFundTransferCommand, submitFundTransferCommand, type FundTransferCommand } from "./fund-transfer-command";

const props = withDefaults(
  defineProps<{
    accounts: FundAccount[];
    projects: Array<{ id: string; name: string }>;
    accountLoading: boolean;
    canOperate?: boolean;
  }>(),
  { canOperate: true }
);
const canOperate = computed(() => props.canOperate !== false);
const emit = defineEmits<{ refreshAccounts: [] }>();
const injectedRoute = inject(routeLocationKey, null);
const rootEl = ref<HTMLElement | null>(null);
const focusTransferId = computed(() =>
  injectedRoute ? readSingleRouteQuery(injectedRoute.query, "transferId") : ""
);
const auth = useAuthStore();
const actorId = computed(() => auth.user?.id ?? "");
const model = ref<FundTransferReadModel | null>(null);
const loading = ref(false);
const busy = ref(false);
const error = ref("");
const notice = ref("");
const pending = ref<FundTransferCommand | null>(null);
const storageReady = ref(false);

const direction = ref<"cash" | "company" | null>(null);
const selectedCompany = ref("");
const registrationAccounts = ref<FundAccount[]>([]);
const date = ref(chinaDateOnly());
const reference = ref("");
const bankFeeYuan = ref("");
const allocations = ref<Record<string, string>>({});
const selectedAction = ref<{ transfer: FundTransfer; action: FundTransferAction } | null>(null);
const withdrawTarget = ref<FundTransfer | null>(null);
const editingDraftTransfer = ref<FundTransfer | null>(null);
const abandonTarget = ref<FundTransfer | null>(null);
const abandonReason = ref("");
const statusLabel: Record<FundTransferStatus, string> = {
  draft: "草稿",
  pending_receipt: "待确认实收",
  rejected_held: "已驳回，资金仍待核对",
  received: "已确认实收",
  returned: "已确认实际退回",
  abandoned: "已放弃",
  cancelled: "已取消"
};
const actionLabel: Record<FundTransferAction | "register", string> = {
  register: "登记转出",
  confirm: "确认实际收到",
  reject: "驳回待核对",
  resubmit: "补充依据并重提",
  return: "确认资金实际退回",
  withdraw: "撤回至草稿",
  edit_draft: "保存草稿",
  abandon: "放弃转款",
  cancel: "取消转款"
};
const actionPrompt: Partial<Record<FundTransferAction, string>> = {
  confirm: "请核对实际收到的金额与本笔转款一致，再填写到账依据。",
  reject: "请填写差异或驳回原因。驳回后转出账户的资金仍不可用。",
  resubmit: "填写补充依据并请收款方重新核对，金额和资金来源继续沿用原登记。",
  return: "只有原资金已经实际退回转出账户时，才可填写退回凭据并确认。"
};
const label = (key: string) => props.accounts.find(account => account.scopeKey === key)?.name ?? (key === "public_cash" ? "公共现金" : "原公司资金账户");
const hasBalance = (account: FundAccount) => account.active && account.currentRegistrationId !== null && account.balanceYuan !== null;
const cash = computed(() => props.accounts.find(account => account.kind === "public_cash" && hasBalance(account)));
const companies = computed(() => props.accounts.filter(account => account.kind === "company" && hasBalance(account)));
const companyOptions = computed(() => registrationAccounts.value.filter(account => account.kind === "company")
  .map(account => ({ label: account.name, value: account.scopeKey })));
const registrationCash = computed(() => registrationAccounts.value.find(account => account.kind === "public_cash"));
const company = computed(() => registrationAccounts.value.find(account => account.scopeKey === selectedCompany.value));
const origin = computed(() => direction.value === "cash" ? registrationCash.value : company.value);
const destination = computed(() => direction.value === "cash" ? company.value : registrationCash.value);
const eligibleSources = (account?: FundAccount) => (account?.sources ?? []).filter(
  (source): source is FundAvailableSource & { id: string; amountYuan: string } =>
    Boolean(source.id) && source.amountYuan !== null && /[1-9]/u.test(source.amountYuan) && !source.amountYuan.startsWith("-") && !source.pendingAllocation
);
const sourceRows = computed(() => eligibleSources(origin.value));
const sourceLabel = (source: FundAvailableSource) => {
  const project = source.projectStatus === "project"
    ? props.projects.find(item => item.id === source.projectId)?.name ?? "原登记项目"
    : source.projectStatus === "company_daily" ? "公司日常" : "项目归属待核对";
  return `${source.sourceName || "出资方待核对"} · ${project} · 可用 ${formatYuanDisplay(source.amountYuan)}`;
};
const canTransferFrom = (scopeKey: string) => scopeKey === "public_cash"
  ? model.value?.canRegisterCash === true
  : model.value?.canRegisterCompany === true;
const registerAllowed = computed(() => Boolean(origin.value && canTransferFrom(origin.value.scopeKey)));
const actionAllowed = computed(() => {
  const selected = selectedAction.value;
  if (!selected) return false;
  const transfer = model.value?.transfers.find(row => row.id === selected.transfer.id && row.revision === selected.transfer.revision);
  return (selected.action === "resubmit" || selected.action === "return" ? transfer?.canResolveRejection : transfer?.canReceive) === true;
});
const recoveryAllowed = computed(() => {
  const command = pending.value;
  if (!command) return false;
  if (command.type === "register") return canTransferFrom(command.input.sourceScopeKey);
  const transfer = model.value?.transfers.find(row => row.id === command.transferId);
  if (!transfer) return false;
  const fromOrigin = command.input.action === "resubmit" || command.input.action === "return" || command.input.action === "withdraw" || command.input.action === "edit_draft" || command.input.action === "abandon" || command.input.action === "cancel";
  return canTransferFrom(fromOrigin ? transfer.sourceScopeKey : transfer.destinationScopeKey);
});
const draftOriginAccount = computed(() =>
  editingDraftTransfer.value
    ? props.accounts.find(account => account.scopeKey === editingDraftTransfer.value!.sourceScopeKey)
    : undefined
);
const draftSourceRows = computed(() => eligibleSources(draftOriginAccount.value));
const withdrawFacts = computed<ApprovalWithdrawFact[]>(() => {
  const target = withdrawTarget.value;
  if (!target) return [];
  return [
    { label: "转款方向", value: `${label(target.sourceScopeKey)} → ${label(target.destinationScopeKey)}` },
    { label: "转款金额", value: formatYuanDisplay(target.amountYuan), emphasis: true },
    { label: "转出日期", value: target.transferredOn }
  ];
});
const canDraft = computed(() => storageReady.value && !pending.value && !busy.value && !loading.value && !props.accountLoading);
const disabledRegister = computed(() => !canDraft.value || !cash.value || !companies.value.length);
const canDraftCompany = computed(() => companies.value.some(account => eligibleSources(account).length > 0));
let viewRevision = 0;

async function load() {
  const actor = actorId.value;
  const request = ++viewRevision;
  loading.value = true;
  error.value = "";
  try {
    const response = await fetchFundAccountTransfers();
    if (viewRevision === request && actorId.value === actor) model.value = response;
  } catch (failure) {
    if (viewRevision === request && actorId.value === actor) {
      model.value = null;
      error.value = formatUnknownApiError(failure, "转款记录读取失败，请刷新后重试");
    }
  } finally {
    if (viewRevision === request) loading.value = false;
  }
}

watch(
  [focusTransferId, () => model.value?.transfers],
  ([targetId, transfers]) => {
    if (!targetId || !transfers?.some(item => item.id === targetId)) return;
    void nextTick(() => {
      scrollDeepLinkTargetIntoView(targetId, rootEl.value);
    });
  },
  { immediate: true }
);

watch(actorId, actor => {
  viewRevision++;
  direction.value = null;
  selectedAction.value = null;
  model.value = null;
  pending.value = null;
  notice.value = "";
  error.value = "";
  storageReady.value = false;
  if (!actor) return;
  try {
    pending.value = readFundTransferCommand(actor);
    storageReady.value = Boolean(navigator.locks);
  } catch {
    storageReady.value = false;
  }
  void load();
}, { immediate: true });
onBeforeUnmount(() => { viewRevision++; });
watch(selectedCompany, () => { allocations.value = {}; });

function openRegistration(nextDirection: "cash" | "company") {
  if (!canOperate.value || disabledRegister.value || !(nextDirection === "cash" ? model.value?.canRegisterCash : model.value?.canRegisterCompany)) return;
  registrationAccounts.value = props.accounts.filter(hasBalance);
  direction.value = nextDirection;
  selectedCompany.value = "";
  reference.value = "";
  bankFeeYuan.value = "";
  allocations.value = {};
  date.value = chinaDateOnly();
  error.value = "";
}
function openAction(transfer: FundTransfer, action: FundTransferAction) {
  if (!canOperate.value || !canDraft.value || !(action === "resubmit" || action === "return" ? transfer.canResolveRejection : transfer.canReceive)) return;
  selectedAction.value = { transfer, action };
  reference.value = "";
  error.value = "";
}
function closeForm() {
  if (busy.value) return;
  direction.value = null;
  selectedAction.value = null;
  editingDraftTransfer.value = null;
  withdrawTarget.value = null;
  abandonTarget.value = null;
}
function openWithdrawDialog(transfer: FundTransfer) {
  if (!canOperate.value || !canDraft.value || !transfer.canWithdraw) return;
  withdrawTarget.value = transfer;
  error.value = "";
}
function confirmWithdrawTransfer(reasonText: string) {
  const target = withdrawTarget.value;
  if (!target || !canDraft.value) return;
  const trimmed = reasonText.trim();
  void submit({
    type: "action",
    transferId: target.id,
    input: {
      idempotencyKey: crypto.randomUUID(),
      expectedRevision: target.revision,
      action: "withdraw",
      ...(trimmed ? { evidenceReference: trimmed } : {})
    }
  });
}
function openDraftEdit(transfer: FundTransfer) {
  if (!canOperate.value || !canDraft.value || !transfer.canEditDraft) return;
  editingDraftTransfer.value = transfer;
  date.value = transfer.transferredOn;
  reference.value = transfer.evidenceReference;
  const nextAllocations: Record<string, string> = {};
  for (const line of transfer.lines ?? []) {
    nextAllocations[line.sourceBatchId] = line.amountYuan;
  }
  allocations.value = nextAllocations;
  error.value = "";
}
function submitDraftEdit(nextAction: "edit_draft" | "resubmit") {
  const target = editingDraftTransfer.value;
  if (!target || !canDraft.value) return;
  const lines = draftSourceRows.value.flatMap(source => {
    const amountYuan = allocations.value[source.id]?.trim();
    return amountYuan ? [{ sourceBatchId: source.id, amountYuan }] : [];
  });
  if (!reference.value.trim() || !date.value || !lines.length || lines.some(line =>
    !/^(?:0|[1-9][0-9]*)(?:\.[0-9]{1,4})?$/u.test(line.amountYuan) || !/[1-9]/u.test(line.amountYuan))) {
    error.value = "请填写转出日期、依据，并为所选来源填写大于零且最多四位小数的金额";
    return;
  }
  void submit({
    type: "action",
    transferId: target.id,
    input: {
      idempotencyKey: crypto.randomUUID(),
      expectedRevision: target.revision,
      action: nextAction,
      transferredOn: date.value,
      evidenceReference: reference.value.trim(),
      lines
    }
  });
}
function openAbandonDialog(transfer: FundTransfer) {
  if (!canOperate.value || !canDraft.value || !transfer.canAbandon) return;
  abandonTarget.value = transfer;
  abandonReason.value = "";
  error.value = "";
}
function confirmAbandonTransfer() {
  const target = abandonTarget.value;
  if (!target || !canDraft.value) return;
  const trimmed = abandonReason.value.trim();
  void submit({
    type: "action",
    transferId: target.id,
    input: {
      idempotencyKey: crypto.randomUUID(),
      expectedRevision: target.revision,
      action: "abandon",
      ...(trimmed ? { evidenceReference: trimmed } : {})
    }
  });
}
function parseTransferBankFeeCents(
  rawYuan: string,
  enabled: boolean
): { ok: true; bankFeeCents?: string } | { ok: false; message: string } {
  try {
    return {
      ok: true,
      bankFeeCents: parseOptionalBankFeeYuanToCentsString(rawYuan, enabled)
    };
  } catch (failure) {
    return {
      ok: false,
      message: failure instanceof Error ? failure.message : "银行手续费金额格式不正确"
    };
  }
}
function submitRegistration() {
  const from = origin.value;
  const to = destination.value;
  if (!registerAllowed.value || !from?.currentRegistrationId || !to || !canDraft.value) return;
  if (![from, to].every(account => props.accounts.some(current =>
    current.scopeKey === account.scopeKey && hasBalance(current) && current.currentRegistrationId === account.currentRegistrationId))) {
    error.value = "账户的有效登记已变化，请保留原依据并重新选择账户和资金来源";
    return;
  }
  const lines = sourceRows.value.flatMap(source => {
    const amountYuan = allocations.value[source.id]?.trim();
    return amountYuan ? [{ sourceBatchId: source.id, amountYuan }] : [];
  });
  if (!reference.value.trim() || !date.value || !lines.length || lines.some(line =>
    !/^(?:0|[1-9][0-9]*)(?:\.[0-9]{1,4})?$/u.test(line.amountYuan) || !/[1-9]/u.test(line.amountYuan))) {
    error.value = "请填写转出日期、依据，并为所选来源填写大于零且最多四位小数的金额";
    return;
  }
  const feeCheck = parseTransferBankFeeCents(bankFeeYuan.value, direction.value === "company");
  if (!feeCheck.ok) {
    error.value = feeCheck.message;
    return;
  }
  void submit({ type: "register", input: {
    sourceScopeKey: from.scopeKey, destinationScopeKey: to.scopeKey, expectedRegistrationId: from.currentRegistrationId,
    idempotencyKey: crypto.randomUUID(), transferredOn: date.value, evidenceReference: reference.value.trim(),
    bankFeeCents: feeCheck.bankFeeCents,
    lines
  } });
}
function submitAction() {
  if (!actionAllowed.value || !selectedAction.value || !canDraft.value) return;
  const { transfer, action } = selectedAction.value;
  if (!reference.value.trim()) { error.value = "请填写本次办理的实际依据或原因"; return; }
  void submit({ type: "action", transferId: transfer.id, input: {
    idempotencyKey: crypto.randomUUID(), expectedRevision: transfer.revision, action, evidenceReference: reference.value.trim()
  } });
}

function retryPending() {
  if (!recoveryAllowed.value) return;
  void submit(null);
}

async function submit(proposal: FundTransferCommand | null) {
  if (busy.value || !storageReady.value) return;
  const actor = actorId.value;
  const openedView = viewRevision;
  const expectedPending = proposal ? null : pending.value;
  const effectiveCommand = proposal ?? expectedPending;
  const reviewAction =
    effectiveCommand?.type === "action" &&
    (effectiveCommand.input.action === "confirm" ||
      effectiveCommand.input.action === "reject" ||
      effectiveCommand.input.action === "return")
      ? {
          action: effectiveCommand.input.action,
          transferId: effectiveCommand.transferId
        }
      : null;
  const isCurrent = () => actorId.value === actor && openedView === viewRevision;
  busy.value = true;
  error.value = "";
  notice.value = "";
  try {
    const result = await submitFundTransferCommand(actor, proposal, isCurrent, expectedPending);
    if (!isCurrent()) return;
    if (result.kind === "rejected") {
      if (reviewAction && getActiveStoreRegistry()) {
        const stolen = await useContinuousApprovalStore().handleActionErrorAndCheckStolen(
          result.error,
          {
            action: reviewAction.action,
            businessType: "registered_fund_transfer",
            businessId: reviewAction.transferId,
            routeFullPath: injectedRoute?.fullPath ?? ""
          }
        );
        if (stolen.handledAsStolen) {
          selectedAction.value = null;
          error.value = "";
          notice.value = stolen.errorMessage;
          await load();
          return;
        }
      }
      error.value = formatUnknownApiError(result.error, "转款未提交，请核对原资料");
      return;
    }
    direction.value = null;
    selectedAction.value = null;
    editingDraftTransfer.value = null;
    withdrawTarget.value = null;
    abandonTarget.value = null;
    if (result.kind === "unknown" || result.kind === "pending") {
      pending.value = result.command;
      return;
    }
    pending.value = null;
    if (result.kind === "saved") {
      notice.value = statusLabel[result.receipt.status];
      window.dispatchEvent(new CustomEvent("jg-work-items-sync"));
    }
    emit("refreshAccounts");
    await load();
    if (result.kind === "saved" && reviewAction && getActiveStoreRegistry()) {
      await useContinuousApprovalStore().notifyActionCompleted(
        {
          action: reviewAction.action,
          businessType: "registered_fund_transfer",
          businessId: reviewAction.transferId,
          routeFullPath: injectedRoute?.fullPath ?? ""
        },
        { userId: auth.user?.id }
      );
    }
    if (result.kind === "superseded" && actorId.value === actor && viewRevision === openedView + 1 && !error.value) {
      error.value = formatUnknownApiError(result.error, "转款已更新，请刷新后核对");
    }
  } catch (failure) {
    if (isCurrent()) error.value = formatUnknownApiError(failure, "原转款凭据尚未确认，请刷新后核对");
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <section
    ref="rootEl"
    class="fund-transfers"
    aria-label="资金转款"
  >
    <div
      v-if="canOperate"
      class="fund-transfers__actions"
    >
      <t-button
        v-if="model?.canRegisterCash"
        :disabled="disabledRegister || !eligibleSources(cash).length"
        @click="openRegistration('cash')"
      >
        现金转公司
      </t-button>
      <t-button
        v-if="model?.canRegisterCompany"
        :disabled="disabledRegister || !canDraftCompany"
        @click="openRegistration('company')"
      >
        公司转公共现金
      </t-button>
    </div>
    <t-alert
      v-if="!storageReady && actorId"
      theme="warning"
      message="当前无法安全读取或保存原转款凭据，请保留浏览器记录并刷新后核对。"
    />
    <t-alert
      v-if="notice"
      theme="success"
      :message="notice"
    />
    <t-alert
      v-if="error && !direction && !selectedAction"
      theme="error"
      :message="error"
    />
    <t-card
      v-if="canOperate && pending"
      title="原转款结果待核对"
    >
      <p>原内容和办理凭据已保留。使用原凭据获取结果，避免再次登记。</p>
      <t-button
        :loading="busy"
        :disabled="!recoveryAllowed || !storageReady || loading"
        @click="retryPending"
      >
        使用原凭据继续核对
      </t-button>
    </t-card>
    <t-alert
      v-else-if="model && (model.canRegisterCash || model.canRegisterCompany) && (!cash || !companies.length)"
      theme="info"
      message="两端均须有已核对的有效资金账户，未知余额请先核对。"
    />
    <template v-if="model">
      <t-empty
        v-if="!model.transfers.length"
        description="暂无转款记录"
      />
      <t-card
        v-for="transfer in model.transfers"
        :key="transfer.id"
        :title="`${label(transfer.sourceScopeKey)} → ${label(transfer.destinationScopeKey)}`"
        :data-deep-link-id="transfer.id"
        :data-deep-link-focus="focusTransferId === transfer.id ? 'true' : undefined"
      >
        <JgStatusTag
          v-if="focusTransferId === transfer.id"
          label="当前定位"
          tone="primary"
          size="small"
          :dot="false"
        />
        <p>{{ transfer.transferredOn }} · {{ formatYuanDisplay(transfer.amountYuan) }} · {{ statusLabel[transfer.status] }}</p>
        <p v-if="transfer.status === 'pending_receipt' || transfer.status === 'rejected_held'">
          转出资金已占用，收款账户尚未增加可用余额。
        </p>
        <p>转出依据：{{ transfer.evidenceReference }}</p>
        <ul v-if="transfer.actions.some(item => item.action !== 'register')">
          <li
            v-for="item in transfer.actions.filter(entry => entry.action !== 'register')"
            :key="item.createdAt + item.action"
          >
            {{ actionLabel[item.action] }} · {{ chinaDateTimeInput(new Date(item.createdAt)) }} · {{ item.evidenceReference }}
          </li>
        </ul>
        <DutySmsStatusPanel
          v-if="actorId && (transfer.canReceive || transfer.canResolveRejection)"
          :key="`${actorId}:${transfer.id}:${transfer.revision}`"
          domain="fund-account-transfers"
          :business-id="transfer.id"
        />
        <div
          v-if="canOperate && (transfer.canReceive || transfer.canResolveRejection || transfer.canWithdraw || transfer.canEditDraft || transfer.canAbandon)"
          class="fund-transfers__actions"
        >
          <template v-if="transfer.canReceive">
            <t-button
              :disabled="!canDraft"
              @click="openAction(transfer, 'confirm')"
            >
              确认实收
            </t-button>
            <t-button
              variant="outline"
              :disabled="!canDraft"
              @click="openAction(transfer, 'reject')"
            >
              驳回待核对
            </t-button>
          </template>
          <t-button
            v-if="transfer.canWithdraw"
            variant="outline"
            theme="warning"
            :disabled="!canDraft"
            @click="openWithdrawDialog(transfer)"
          >
            撤回至草稿
          </t-button>
          <template v-if="transfer.canEditDraft || transfer.canAbandon">
            <t-button
              v-if="transfer.canEditDraft"
              theme="primary"
              :disabled="!canDraft"
              @click="openDraftEdit(transfer)"
            >
              编辑草稿 / 重提
            </t-button>
            <t-button
              v-if="transfer.canAbandon"
              variant="outline"
              theme="danger"
              :disabled="!canDraft"
              @click="openAbandonDialog(transfer)"
            >
              放弃转款
            </t-button>
          </template>
          <template v-if="transfer.canResolveRejection">
            <t-button
              :disabled="!canDraft"
              @click="openAction(transfer, 'resubmit')"
            >
              补充依据并重提
            </t-button>
            <t-button
              variant="outline"
              :disabled="!canDraft"
              @click="openAction(transfer, 'return')"
            >
              确认实际退回
            </t-button>
          </template>
        </div>
      </t-card>
    </template>
    <t-dialog
      attach="body"
      v-if="direction"
      :visible="true"
      :header="direction === 'cash' ? '登记现金转公司' : '登记公司转公共现金'"
      width="min(640px, 94vw)"
      :close-on-overlay-click="false"
      :confirm-btn="{ content: '登记转出', disabled: !registerAllowed || !canDraft || !destination || !sourceRows.length, loading: busy }"
      :cancel-btn="{ content: '取消', disabled: busy }"
      @confirm="submitRegistration"
      @close="closeForm"
    >
      <div class="fund-transfers__form">
        <t-alert
          v-if="error"
          theme="error"
          :message="error"
        />
        <label>
          <span class="fund-transfers__field-label">{{ direction === 'cash' ? '收款公司' : '转出公司' }}<span class="fund-transfers__required" aria-hidden="true">*</span></span>
          <t-select
            v-model="selectedCompany"
            aria-label="选择公司"
            :options="companyOptions"
            :disabled="busy"
          />
        </label>
        <label>
          <span class="fund-transfers__field-label">转出日期<span class="fund-transfers__required" aria-hidden="true">*</span></span>
          <t-date-picker
            v-model="date"
            value-type="YYYY-MM-DD"
            aria-label="转出日期"
            :disabled="busy"
          />
        </label>
        <label
          v-for="source in sourceRows"
          :key="source.id"
        >
          {{ sourceLabel(source) }}
          <JgMoneyInput
            :model-value="allocations[source.id] ?? ''"
            unit="yuan"
            :max-decimals="4"
            :aria-label="`转出金额：${sourceLabel(source)}`"
            placeholder="未使用的来源留空"
            :disabled="busy"
            @update:model-value="(val) => (allocations[source.id] = val)"
          />
        </label>
        <p v-if="origin && !sourceRows.length">
          当前账户没有可明确分摊的资金来源，请先核对来源。
        </p>
        <BankFeeOptionalField
          v-model="bankFeeYuan"
          :visible="direction === 'company'"
          :disabled="busy"
          hint="仅从转出公司对公户余额额外扣减并归入「公司日常 / 财务费用」，绝不计入公共现金到账金额。"
        />
        <label>
          <span class="fund-transfers__field-label">转出依据<span class="fund-transfers__required" aria-hidden="true">*</span></span>
          <t-textarea
            v-model="reference"
            aria-label="转出依据"
            :maxlength="1000"
            :disabled="busy"
          />
        </label>
      </div>
    </t-dialog>
    <t-dialog
      attach="body"
      v-if="selectedAction"
      :visible="true"
      :header="actionLabel[selectedAction.action]"
      width="min(640px, 94vw)"
      :close-on-overlay-click="false"
      :confirm-btn="{ content: actionLabel[selectedAction.action], loading: busy, disabled: !actionAllowed || !canDraft }"
      :cancel-btn="{ content: '取消', disabled: busy }"
      @confirm="submitAction"
      @close="closeForm"
    >
      <div class="fund-transfers__form">
        <t-alert
          v-if="error"
          theme="error"
          :message="error"
        />
        <p>{{ label(selectedAction.transfer.sourceScopeKey) }} → {{ label(selectedAction.transfer.destinationScopeKey) }} · {{ formatYuanDisplay(selectedAction.transfer.amountYuan) }}</p>
        <p>{{ actionPrompt[selectedAction.action] }}</p>
        <label>
          <span class="fund-transfers__field-label">办理依据<span class="fund-transfers__required" aria-hidden="true">*</span></span>
          <t-textarea
            v-model="reference"
            :maxlength="1000"
            :disabled="busy"
          />
        </label>
      </div>
    </t-dialog>
    <ApprovalWithdrawDialog
      :visible="Boolean(withdrawTarget)"
      title="撤回资金转款"
      :facts="withdrawFacts"
      extra-hint="撤回后将释放转出账户占用资金并退回「草稿」状态，您可修改金额/来源明细后重新提交或放弃。"
      :loading="busy"
      :error="error || null"
      confirm-text="确认撤回"
      cancel-text="继续待收"
      @update:visible="(val) => { if (!val) closeForm(); }"
      @confirm="confirmWithdrawTransfer"
      @cancel="closeForm"
    />
    <t-dialog
      attach="body"
      v-if="editingDraftTransfer"
      :visible="true"
      header="编辑转款草稿"
      width="min(640px, 94vw)"
      :close-on-overlay-click="false"
      @close="closeForm"
    >
      <div class="fund-transfers__form">
        <t-alert
          v-if="error"
          theme="error"
          :message="error"
        />
        <p>{{ label(editingDraftTransfer.sourceScopeKey) }} → {{ label(editingDraftTransfer.destinationScopeKey) }}</p>
        <label>
          <span class="fund-transfers__field-label">转出日期<span class="fund-transfers__required" aria-hidden="true">*</span></span>
          <t-date-picker
            v-model="date"
            value-type="YYYY-MM-DD"
            aria-label="转出日期"
            :disabled="busy"
          />
        </label>
        <label
          v-for="source in draftSourceRows"
          :key="source.id"
        >
          {{ sourceLabel(source) }}
          <JgMoneyInput
            :model-value="allocations[source.id] ?? ''"
            unit="yuan"
            :max-decimals="4"
            :aria-label="`草稿转出金额：${sourceLabel(source)}`"
            placeholder="未使用的来源留空"
            :disabled="busy"
            @update:model-value="(val) => (allocations[source.id] = val)"
          />
        </label>
        <label>
          <span class="fund-transfers__field-label">转出依据<span class="fund-transfers__required" aria-hidden="true">*</span></span>
          <t-textarea
            v-model="reference"
            aria-label="草稿转出依据"
            :maxlength="1000"
            :disabled="busy"
          />
        </label>
      </div>
      <template #footer>
        <t-button
          variant="outline"
          :disabled="busy"
          @click="closeForm"
        >
          取消
        </t-button>
        <t-button
          variant="outline"
          :loading="busy"
          :disabled="!canDraft"
          @click="submitDraftEdit('edit_draft')"
        >
          仅保存草稿
        </t-button>
        <t-button
          theme="primary"
          :loading="busy"
          :disabled="!canDraft"
          @click="submitDraftEdit('resubmit')"
        >
          保存并重新提交
        </t-button>
      </template>
    </t-dialog>
    <t-dialog
      attach="body"
      v-if="abandonTarget"
      :visible="true"
      header="放弃资金转款草稿"
      width="min(520px, 94vw)"
      :close-on-overlay-click="false"
      :confirm-btn="{ content: '确认放弃', theme: 'danger', loading: busy, disabled: !canDraft }"
      :cancel-btn="{ content: '取消', disabled: busy }"
      @confirm="confirmAbandonTransfer"
      @close="closeForm"
    >
      <div class="fund-transfers__form">
        <t-alert
          v-if="error"
          theme="error"
          :message="error"
        />
        <p>放弃后该转款草稿将终止且不再占用资金，原记录保留留痕。</p>
        <t-textarea
          v-model="abandonReason"
          aria-label="放弃原因（选填）"
          placeholder="选填：可说明放弃原因"
          :maxlength="1000"
          :disabled="busy"
        />
      </div>
    </t-dialog>
  </section>
</template>

<style scoped>
.fund-transfers, .fund-transfers__form { display: grid; gap: var(--jg-space-md); margin-top: var(--jg-space-lg); min-width: 0; }
.fund-transfers__form label { display: grid; gap: var(--jg-space-xs); }
.fund-transfers__field-label { display: inline-flex; align-items: center; gap: var(--jg-space-xs); }
.fund-transfers__required { color: var(--jg-color-danger); font-weight: var(--jg-font-weight-semibold); }
.fund-transfers__actions { display: flex; flex-wrap: wrap; gap: var(--jg-space-sm); }
p, li { overflow-wrap: anywhere; }
</style>
