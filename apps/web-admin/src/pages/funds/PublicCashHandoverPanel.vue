<script setup lang="ts">
import { computed, inject, nextTick, ref, watch } from "vue";
import { getActiveStoreRegistry } from "../../stores/reactive-store";
import { routeLocationKey } from "vue-router";
import { chinaDateTimeInput } from "@jiangkong/shared-domain";
import { useAuthStore } from "../../auth/auth.store";
import { useContinuousApprovalStore } from "../../stores/continuous-approval.store";
import { formatUnknownApiError } from "../../api/error-message";
import {
  fetchPublicCashHandovers, PublicCashHandoverError, assertPublicCashHandoverReceipt,
  claimInitialPublicCashCustody, startPublicCashHandover, confirmPublicCashHandover,
  withdrawPublicCashHandover,
  type PublicCashHandover, type PublicCashHandoverCommand, type PublicCashHandoverReadModel
} from "../../api/public-cash-handover.api";
import ApprovalWithdrawDialog, { type ApprovalWithdrawFact } from "../../components/ApprovalWithdrawDialog.vue";
import JgMoneyInput from "../../components/JgMoneyInput.vue";
import JgStatusTag from "../../components/JgStatusTag.vue";
import SensitiveActionDialog from "../../components/SensitiveActionDialog.vue";
import type { SensitiveActionFact } from "../../components/sensitive-action-dialog.config";
import { scrollDeepLinkTargetIntoView } from "../../lib/deep-link-focus";
import { formatYuanDisplay } from "../../lib/money";
import { readSingleRouteQuery } from "../../lib/new-tab-navigation";

const props = withDefaults(defineProps<{ canOperate?: boolean }>(), { canOperate: true });
const canOperate = computed(() => props.canOperate);

const injectedRoute = inject(routeLocationKey, null);
const focusHandoverId = computed(() =>
  injectedRoute ? readSingleRouteQuery(injectedRoute.query, "handoverId") : ""
);
const autoSelectedHandoverId = ref("");
const auth = useAuthStore();
const actor = computed(() => auth.user?.id ?? "");
const model = ref<PublicCashHandoverReadModel>();
const pending = ref<PublicCashHandoverCommand | null>(null);
const loading = ref(false);
const saving = ref(false);
const error = ref("");
const success = ref("");
const toCustodianId = ref("");
const deliveredYuan = ref("");
const evidence = ref("");
const selected = ref<PublicCashHandover | null>(null);
const receivedYuan = ref("");
const handoverDialogMode = ref<"start" | "confirm" | null>(null);
const handoverDialogError = ref("");
const handoverDialogBusy = ref(false);
const withdrawTarget = ref<PublicCashHandover | null>(null);
const withdrawDialogVisible = ref(false);
const withdrawDialogBusy = ref(false);
const withdrawDialogError = ref("");
const restoredFromWithdraw = ref(false);
const storageKey = (actorId: string) => `jg:public-cash-handover:${actorId}`;
const amount = (value: string | null) => value === null ? "待核对" : formatYuanDisplay(value);
const statusText: Record<PublicCashHandover["status"], string> = {
  pending: "待新保管人确认",
  withdrawn: "已撤回（可修改重提）",
  superseded: "有新现金记录，须重新盘点",
  confirmed: "交接完成",
  awaiting_reconciliation: "交接完成，差额待核对"
};
const withdrawDialogFacts = computed<ApprovalWithdrawFact[]>(() => {
  if (!withdrawTarget.value) return [];
  return [
    { label: "交接方向", value: `${withdrawTarget.value.fromName} → ${withdrawTarget.value.toName}`, emphasis: true },
    { label: "交出金额", value: amount(withdrawTarget.value.deliveredYuan) },
    { label: "交付依据", value: withdrawTarget.value.evidenceReference }
  ];
});
const options = computed(() => model.value?.candidates.map(user => ({ value: user.id, label: user.name })) ?? []);

const claimAllowed = computed(() => model.value?.canClaimInitial === true && !pending.value);
const startAllowed = computed(() => model.value?.canStart === true && !pending.value);
const confirmAllowed = computed(() => !pending.value && model.value?.handovers.some(
  row => row.id === selected.value?.id && row.canConfirm
) === true);
const recoveryAllowed = computed(() => {
  const command = pending.value;
  if (!command || !model.value) return false;
  if (command.type === "claim") return model.value.canRecoverInitial;
  if (command.type === "start") return model.value.canStart || model.value.handovers.some(row => row.canRecoverStart);
  return model.value.handovers.some(row => row.id === command.handoverId && row.canRecoverConfirmation);
});

function readPending(actorId: string) {
  const saved = localStorage.getItem(storageKey(actorId));
  if (!saved) return null;
  const command = JSON.parse(saved) as PublicCashHandoverCommand;
  if ((command.type !== "claim" && command.type !== "start" && command.type !== "confirm") || typeof command.input?.idempotencyKey !== "string") {
    throw new Error("原交接凭据无法读取，请保留浏览器记录");
  }
  return command;
}

async function load() {
  const owner = actor.value;
  if (!owner) return;
  loading.value = true;
  try {
    const next = await fetchPublicCashHandovers();
    if (actor.value === owner) model.value = next;
  } catch (failure) {
    if (actor.value === owner) error.value = formatUnknownApiError(failure, "现金交接资料读取失败");
  } finally {
    if (actor.value === owner) loading.value = false;
  }
}

watch(
  [focusHandoverId, () => model.value?.handovers, canOperate, pending],
  ([targetId, handovers, allowOperate, hasPending]) => {
    if (!targetId) {
      autoSelectedHandoverId.value = "";
      return;
    }
    const matched = handovers?.find(row => row.id === targetId);
    if (!matched) return;
    if (allowOperate && matched.canConfirm && !hasPending && autoSelectedHandoverId.value !== matched.id && !selected.value) {
      selected.value = matched;
      receivedYuan.value = "";
      autoSelectedHandoverId.value = matched.id;
    }
    void nextTick(() => {
      scrollDeepLinkTargetIntoView(matched.id);
    });
  },
  { immediate: true }
);

async function run(proposal?: PublicCashHandoverCommand) {
  const owner = actor.value;
  if (saving.value || !owner) return;
  saving.value = true;
  error.value = "";
  success.value = "";
  const key = storageKey(owner);
  const expectedPending = proposal ? null : pending.value;
  try {
    if (!navigator.locks) throw new Error("当前浏览器无法安全保存交接凭据");
    await navigator.locks.request(key, { mode: "exclusive" }, async () => {
      if (actor.value !== owner) return;
      const existing = readPending(owner);
      if (existing && (proposal || JSON.stringify(existing) !== JSON.stringify(expectedPending))) {
        pending.value = existing;
        return;
      }
      const command = existing ?? proposal;
      if (!command) { pending.value = null; return; }
      if (!existing) localStorage.setItem(key, JSON.stringify(command));
      pending.value = command;
      try {
        const result = command.type === "claim" ? await claimInitialPublicCashCustody(command.input)
          : command.type === "start" ? await startPublicCashHandover(command.input)
            : await confirmPublicCashHandover(command.handoverId, command.input);
        assertPublicCashHandoverReceipt(command, result);
        localStorage.removeItem(key);
        if (actor.value !== owner) return;
        pending.value = null;
        selected.value = null;
        toCustodianId.value = "";
        deliveredYuan.value = "";
        evidence.value = "";
        success.value = command.type === "claim" ? "已登记本人为首任保管人。"
          : command.type === "start" ? "交接已登记，等待指定的新保管人确认。" : "已记录实点并完成交接，请核对结果。";
        await load();
        if (command.type === "confirm" && getActiveStoreRegistry()) {
          await useContinuousApprovalStore().notifyActionCompleted(
            {
              action: "confirm",
              businessType: "public_cash_handover",
              businessId: command.handoverId,
              routeFullPath: injectedRoute?.fullPath ?? ""
            },
            { userId: auth.user?.id }
          );
        }
      } catch (failure) {
        const rejected = failure instanceof PublicCashHandoverError && (failure.superseded || (!existing && failure.definitive));
        if (rejected) localStorage.removeItem(key);
        if (actor.value !== owner) return;
        if (rejected) {
          pending.value = null;
          selected.value = null;
          if (command.type === "confirm" && getActiveStoreRegistry()) {
            const stolen = await useContinuousApprovalStore().handleActionErrorAndCheckStolen(
              failure,
              {
                action: "confirm",
                businessType: "public_cash_handover",
                businessId: command.handoverId,
                routeFullPath: injectedRoute?.fullPath ?? ""
              }
            );
            if (stolen.handledAsStolen) {
              error.value = "";
              success.value = stolen.errorMessage;
              await load();
              return;
            }
          }
          error.value = formatUnknownApiError(failure, "交接未保存，请刷新后重新盘点");
          await load();
        } else error.value = "结果尚未确认。请保留原凭据，按原内容重试。";
      }
    });
  } catch (failure) {
    if (actor.value === owner) error.value = formatUnknownApiError(failure, "交接办理失败，请保留原凭据");
  } finally {
    if (actor.value === owner) saving.value = false;
  }
}

const handoverDialogFacts = computed<SensitiveActionFact[]>(() => {
  if (handoverDialogMode.value === "start") {
    const nextCustodianName = options.value.find((item) => item.value === toCustodianId.value)?.label ?? "新保管人";
    return [
      { label: "当前保管人", value: model.value?.currentCustodian?.name || "待核对" },
      { label: "新保管人", value: nextCustodianName },
      { label: "实际交出金额", value: formatYuanDisplay(deliveredYuan.value.trim()), emphasis: true },
      { label: "交付和盘点依据", value: evidence.value.trim() }
    ];
  }
  if (handoverDialogMode.value === "confirm" && selected.value) {
    return [
      { label: "交接方向", value: `${selected.value.fromName} → ${selected.value.toName}` },
      { label: "原交出金额", value: amount(selected.value.deliveredYuan) },
      { label: "实点接收金额", value: formatYuanDisplay(receivedYuan.value.trim()), emphasis: true },
      { label: "交接时系统余额", value: amount(selected.value.expectedBalanceYuan) }
    ];
  }
  return [];
});

function retryPending() { if (recoveryAllowed.value) void run(); }
function claim() {
  if (!claimAllowed.value || model.value?.revision == null) return;
  void run({ type: "claim", input: { idempotencyKey: crypto.randomUUID(), expectedRevision: model.value.revision } });
}
function openStartConfirm() {
  if (!startAllowed.value || model.value?.revision == null || !toCustodianId.value || !deliveredYuan.value.trim() || !evidence.value.trim() || saving.value) return;
  handoverDialogError.value = "";
  handoverDialogMode.value = "start";
}
function openReceiveConfirm() {
  if (!confirmAllowed.value || !selected.value || !receivedYuan.value.trim() || saving.value) return;
  handoverDialogError.value = "";
  handoverDialogMode.value = "confirm";
}
function closeHandoverDialog() {
  if (handoverDialogBusy.value || saving.value) return;
  handoverDialogError.value = "";
  handoverDialogMode.value = null;
}
function openWithdrawDialog(row: PublicCashHandover) {
  if (!row.canWithdraw || saving.value || withdrawDialogBusy.value) return;
  withdrawTarget.value = row;
  withdrawDialogError.value = "";
  withdrawDialogVisible.value = true;
}
function abandonWithdrawnDraft() {
  toCustodianId.value = "";
  deliveredYuan.value = "";
  evidence.value = "";
  restoredFromWithdraw.value = false;
  success.value = "已放弃本次公共现金交接草稿。";
}
async function withdrawPublicCashHandoverWithCapability(
  handoverId: string,
  reason: string
) {
  const capability = await fetchPublicCashHandovers();
  const operationAllowed = capability.canStart;
  if (!operationAllowed) throw new Error("当前岗位无权撤回公共现金交接");
  return withdrawPublicCashHandover(handoverId, reason);
}

async function handleWithdrawConfirm(reason: string) {
  if (!withdrawTarget.value || withdrawDialogBusy.value || saving.value) return;
  withdrawDialogBusy.value = true;
  withdrawDialogError.value = "";
  error.value = "";
  success.value = "";
  try {
    const res = await withdrawPublicCashHandoverWithCapability(withdrawTarget.value.id, reason);
    withdrawDialogVisible.value = false;
    withdrawTarget.value = null;
    toCustodianId.value = res.draft.toCustodianId;
    deliveredYuan.value = res.draft.deliveredYuan;
    evidence.value = res.draft.evidenceReference;
    restoredFromWithdraw.value = true;
    success.value = "已撤回公共现金交接，原内容已回填至草稿表单，可修改后重新发起或放弃。";
    await load();
  } catch (failure) {
    withdrawDialogError.value = formatUnknownApiError(failure, "撤回公共现金交接失败");
  } finally {
    withdrawDialogBusy.value = false;
  }
}
async function start(values: { password: string }) {
  if (handoverDialogMode.value !== "start" || handoverDialogBusy.value || saving.value) return;
  handoverDialogBusy.value = true;
  handoverDialogError.value = "";
  try {
    await auth.verifyUnlockPassword(values.password);
    if (!startAllowed.value || model.value?.revision == null || !toCustodianId.value || !deliveredYuan.value.trim() || !evidence.value.trim()) {
      throw new Error("交接状态已变化，请核对后重试");
    }
    await run({
      type: "start",
      input: {
        idempotencyKey: crypto.randomUUID(),
        expectedRevision: model.value.revision,
        toCustodianId: toCustodianId.value,
        deliveredYuan: deliveredYuan.value.trim(),
        evidenceReference: evidence.value.trim()
      }
    });
    if (error.value) {
      handoverDialogError.value = error.value;
    } else {
      handoverDialogMode.value = null;
    }
  } catch (failure) {
    handoverDialogError.value = formatUnknownApiError(failure, "密码验证或现金交接办理失败");
  } finally {
    handoverDialogBusy.value = false;
  }
}
async function confirm(values: { password: string }) {
  if (handoverDialogMode.value !== "confirm" || handoverDialogBusy.value || saving.value) return;
  handoverDialogBusy.value = true;
  handoverDialogError.value = "";
  try {
    await auth.verifyUnlockPassword(values.password);
    if (!confirmAllowed.value || !selected.value || !receivedYuan.value.trim()) {
      throw new Error("待接收交接记录状态已变化，请刷新后重试");
    }
    await run({
      type: "confirm",
      handoverId: selected.value.id,
      input: {
        idempotencyKey: crypto.randomUUID(),
        receivedYuan: receivedYuan.value.trim()
      }
    });
    if (error.value) {
      handoverDialogError.value = error.value;
    } else {
      handoverDialogMode.value = null;
    }
  } catch (failure) {
    handoverDialogError.value = formatUnknownApiError(failure, "密码验证或现金交接办理失败");
  } finally {
    handoverDialogBusy.value = false;
  }
}
watch(actor, owner => {
  model.value = undefined;
  pending.value = null;
  selected.value = null;
  saving.value = false;
  error.value = "";
  success.value = "";
  if (!owner) return;
  try { pending.value = readPending(owner); }
  catch (failure) { error.value = formatUnknownApiError(failure, "交接凭据读取失败"); }
  void load();
}, { immediate: true });
</script>

<template>
  <t-card title="公共现金保管交接">
    <t-space direction="vertical" size="medium">
      <t-alert v-if="error" theme="error" :message="error" />
      <t-alert v-if="success" theme="success" :message="success" />
      <p v-if="model">
        当前保管人 {{ model.currentCustodian?.name || '待核对' }}{{ model.currentCustodian?.isActive === false ? '（账号已停用）' : '' }}
      </p>
      <t-popconfirm v-if="canOperate && claimAllowed" content="确认由你本人担任公共现金首任保管人？" @confirm="claim">
        <t-button :loading="saving">登记本人为首任保管人</t-button>
      </t-popconfirm>
      <t-alert v-if="canOperate && pending" theme="warning" message="有一笔交接结果尚未确认，请按原内容重试。" />
      <t-button v-if="canOperate && recoveryAllowed" :loading="saving" @click="retryPending">按原凭据重试</t-button>
      <t-space v-if="canOperate && startAllowed" direction="vertical">
        <t-alert
          v-if="restoredFromWithdraw"
          theme="info"
          message="已从撤回记录回填草稿，可修改后重新发起交接或放弃草稿。"
        />
        <label>
          新保管人
          <t-select v-model="toCustodianId" :options="options" placeholder="选择新保管人" />
        </label>
        <label>
          实际交出金额（元）
          <JgMoneyInput
            v-model="deliveredYuan"
            unit="yuan"
            :max-decimals="4"
            required
          />
        </label>
        <label>
          交付和盘点依据
          <t-textarea v-model="evidence" :maxlength="1000" />
        </label>
        <t-space>
          <t-button :loading="saving" :disabled="!toCustodianId || !deliveredYuan.trim() || !evidence.trim()" @click="openStartConfirm">发起现金交接</t-button>
          <t-button v-if="restoredFromWithdraw" variant="outline" :disabled="saving" @click="abandonWithdrawnDraft">放弃草稿</t-button>
        </t-space>
      </t-space>
      <t-space v-if="canOperate && selected && confirmAllowed" direction="vertical">
        <p>原交出 {{ amount(selected.deliveredYuan) }}。请填写你实际点收的金额。</p>
        <label>
          实点接收金额（元）
          <JgMoneyInput
            v-model="receivedYuan"
            unit="yuan"
            :max-decimals="4"
            required
          />
        </label>
        <t-space>
          <t-button :loading="saving" :disabled="!receivedYuan.trim()" @click="openReceiveConfirm">确认实际接收</t-button>
          <t-button variant="outline" :disabled="saving" @click="selected = null">取消</t-button>
        </t-space>
      </t-space>
      <t-card
        v-for="row in model?.handovers"
        :key="row.id"
        :title="`${row.fromName} → ${row.toName}`"
        :data-deep-link-id="row.id"
        :data-deep-link-focus="focusHandoverId === row.id ? 'true' : undefined"
      >
        <JgStatusTag
          v-if="focusHandoverId === row.id"
          label="当前定位"
          tone="primary"
          size="small"
          :dot="false"
        />
        <p>{{ statusText[row.status] }} · {{ chinaDateTimeInput(new Date(row.createdAt)) }} · 发起人 {{ row.startedByName }}</p>
        <p>交出 {{ amount(row.deliveredYuan) }} · 交接时系统余额 {{ amount(row.expectedBalanceYuan) }}</p>
        <p>{{ row.evidenceReference }}</p>
        <p v-if="row.confirmation">
          实点 {{ amount(row.confirmation.amountReceivedYuan) }} · 账实差额 {{ amount(row.confirmation.discrepancyYuan) }} · 交付与实点差额 {{ amount(row.confirmation.handoverDifferenceYuan) }}
        </p>
        <p v-if="row.status === 'awaiting_reconciliation'">
          余额沿用原账，差额请由财务在公共现金发起余额核对更正。
        </p>
        <p v-if="row.withdrawReason">
          撤回原因：{{ row.withdrawReason }}
        </p>
        <t-space>
          <t-button
            v-if="canOperate && row.canConfirm && !pending"
            variant="outline"
            :disabled="saving"
            @click="selected = row; receivedYuan = ''"
          >
            核对并接收
          </t-button>
          <t-button
            v-if="canOperate && row.canWithdraw && !pending"
            theme="warning"
            variant="outline"
            :disabled="saving || withdrawDialogBusy"
            @click="openWithdrawDialog(row)"
          >
            撤回
          </t-button>
        </t-space>
      </t-card>
    </t-space>

    <ApprovalWithdrawDialog
      v-model:visible="withdrawDialogVisible"
      title="撤回公共现金交接"
      :facts="withdrawDialogFacts"
      extra-hint="撤回后接收方将无法再确认本笔交接，原交接内容将回填至草稿表单供修改重提或放弃。"
      :loading="withdrawDialogBusy"
      :error="withdrawDialogError"
      confirm-text="确认撤回"
      cancel-text="继续等待确认"
      @confirm="handleWithdrawConfirm"
    />

    <SensitiveActionDialog
      :model-value="handoverDialogMode === 'start'"
      title="确认发起公共现金交接"
      description="发起交接后将冻结当前盘点记录并通知新保管人实点确认，请输入当前登录密码确认。"
      :facts="handoverDialogFacts"
      confirm-text="确认发起交接"
      confirm-theme="primary"
      require-password
      :loading="handoverDialogBusy || saving"
      :error="handoverDialogError"
      @update:model-value="(visible) => { if (!visible) closeHandoverDialog(); }"
      @cancel="closeHandoverDialog"
      @confirm="start"
    />

    <SensitiveActionDialog
      :model-value="handoverDialogMode === 'confirm'"
      title="确认实际接收公共现金"
      description="确认实点接收后，公共现金保管责任将正式移交并写入审计台账，请输入当前登录密码确认。"
      :facts="handoverDialogFacts"
      confirm-text="确认实际接收"
      confirm-theme="primary"
      require-password
      :loading="handoverDialogBusy || saving"
      :error="handoverDialogError"
      @update:model-value="(visible) => { if (!visible) closeHandoverDialog(); }"
      @cancel="closeHandoverDialog"
      @confirm="confirm"
    />
  </t-card>
</template>
