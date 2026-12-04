<template>
  <section class="delegation-page jg-responsive-ledger">
    <BusinessPageHeader title="审批委托台账">
      <template #actions>
        <t-button
          theme="primary"
          :disabled="!duties.length"
          @click="openCreate"
        >
          新建临时委托
        </t-button>
      </template>
    </BusinessPageHeader>

    <p class="delegation-scope">
      可为清单中的待审职责新建临时委托，包括零星材料、综合采购及资金余额复核。本人和受托人均可办理，任一人完成后对应待办同步结束。
    </p>
    <t-alert
      v-if="message"
      :theme="messageTheme"
      :message="message"
      class="readonly-alert"
    />

    <section
      class="delegation-records"
      aria-labelledby="delegation-records-title"
      :aria-busy="loading"
    >
      <h2 id="delegation-records-title">
        我的委托
      </h2>
      <p
        v-if="loading"
        role="status"
      >
        正在读取委托记录…
      </p>
      <t-empty
        v-else-if="!rows.length && !message"
        title="暂无委托记录"
      />
      <BusinessRecordCard
        v-for="row in rows"
        :key="row.id"
        :title="row.scopeLabel"
        :context="row.actingLabel"
      >
        <template #status>
          <t-tag
            size="small"
            :theme="row.enabled ? 'success' : 'default'"
            variant="light"
          >
            {{ row.enabled ? "生效中" : "已撤销" }}
          </t-tag>
          <t-tag
            v-if="row.enabled"
            size="small"
            :theme="row.deadlineTone"
            variant="light"
          >
            {{ row.deadlineLabel }}
          </t-tag>
        </template>
        <template #details>
          <dl>
            <dt>委托人</dt><dd>{{ row.fromUserName || row.fromUserId }}</dd>
            <dt>受托人</dt><dd>{{ row.toUserName || row.toUserId }}</dd>
            <dt>生效时间</dt><dd>{{ row.startsAt }}</dd>
            <dt>失效时间</dt><dd>{{ row.endsAt }}</dd>
          </dl>
        </template>
        <template
          v-if="(row.reviewPath && /^\/资金余额复核\/[^/]+$/.test(row.reviewPath)) || (row.fromUserId === auth.user?.id && row.enabled)"
          #actions
        >
          <t-button
            v-if="row.reviewPath && /^\/资金余额复核\/[^/]+$/.test(row.reviewPath)"
            variant="text"
            theme="primary"
            @click="$router.push(row.reviewPath)"
          >
            办理本次余额复核
          </t-button>
          <t-button
            v-if="row.fromUserId === auth.user?.id && row.enabled"
            variant="text"
            theme="primary"
            :disabled="saving"
            @click="revoke(row.id)"
          >
            撤销委托
          </t-button>
        </template>
      </BusinessRecordCard>
    </section>
    <t-dialog
      v-if="createVisible"
      v-model:visible="createVisible"
      role="dialog"
      aria-modal="true"
      aria-label="新建临时委托"
      header="新建临时委托"
      :close-on-overlay-click="false"
      :close-btn="!saving"
      width="560px"
    >
      <div class="delegation-form">
        <label>
          <span>待审批职责</span>
          <t-select
            v-model="draft.resourceId"
            :options="duties"
            placeholder="选择待审批职责"
            :disabled="saving"
            @change="loadRecipients"
          />
        </label>
        <label>
          <span>受托人</span>
          <t-select
            v-model="draft.toUserId"
            :options="recipients"
            placeholder="选择受托人"
            :disabled="saving || !draft.resourceId"
          />
        </label>
        <label>
          <span>生效时间（北京时间）</span>
          <t-date-picker
            v-model="draft.startsAt"
            enable-time-picker
            format="YYYY-MM-DD HH:mm"
            value-type="YYYY-MM-DD HH:mm"
            placeholder="选择生效时间"
            :disabled="saving"
          />
        </label>
        <label>
          <span>失效时间（北京时间）</span>
          <t-date-picker
            v-model="draft.endsAt"
            enable-time-picker
            format="YYYY-MM-DD HH:mm"
            value-type="YYYY-MM-DD HH:mm"
            placeholder="选择失效时间"
            :disabled="saving"
          />
        </label>
        <t-alert
          v-if="createError"
          theme="error"
          :message="createError"
        />
      </div>
      <template #footer>
        <t-button
          variant="outline"
          :disabled="saving"
          @click="createVisible = false"
        >
          取消
        </t-button>
        <t-button
          theme="primary"
          :loading="saving"
          @click="saveDelegation"
        >
          确认委托
        </t-button>
      </template>
    </t-dialog>
  </section>
</template>

<script setup lang="ts">
import { formatUnknownApiError } from "../../api/error-message";
import { computed, onMounted, reactive, ref } from "vue";
import {
  listApprovalDelegations,
  fetchApprovalDelegationDutyOptions,
  fetchApprovalDelegationDutyCapability,
  fetchApprovalDelegationRevokeCapability,
  fetchApprovalDelegationUserOptions,
  createApprovalDelegation,
  revokeApprovalDelegation,
  type ApprovalDelegationReadModel
} from "../../api/core-flow-read.api";
import { useAuthStore } from "../../auth/auth.store";
import BusinessPageHeader from "../../components/BusinessPageHeader.vue";
import BusinessRecordCard from "../../components/BusinessRecordCard.vue";
import { mapDelegationLedgerRows } from "./delegation-list.config";

const auth = useAuthStore();
const rawRows = ref<ApprovalDelegationReadModel[]>([]);
const rows = computed(() => mapDelegationLedgerRows(rawRows.value, auth.user?.id));
const loading = ref(false);
const message = ref("");

const duties = ref<Awaited<ReturnType<typeof fetchApprovalDelegationDutyOptions>>>([]);
const recipients = ref<Array<{value: string; label: string}>>([]);
const draft = reactive({resourceId: "", toUserId: "", startsAt: "", endsAt: ""});
const createVisible = ref(false);
const saving = ref(false);
const createError = ref("");
const messageTheme = ref<"success" | "error">("error");
const recipientGeneration = ref(0);
function openCreate() {recipientGeneration.value++;Object.assign(draft, {resourceId: "", toUserId: "", startsAt: "", endsAt: ""}); recipients.value=[]; createError.value=""; createVisible.value=true;}
async function loadRecipients() {
  const own = ++recipientGeneration.value; const dutyId = draft.resourceId; draft.toUserId=""; recipients.value=[];
  try {const rows = await fetchApprovalDelegationUserOptions(dutyId); if (own === recipientGeneration.value && dutyId === draft.resourceId) recipients.value=rows.map(row=>({value:row.id,label:row.name}));}
  catch(error) {if(own===recipientGeneration.value) createError.value=formatUnknownApiError(error, "受托人读取失败，请重试");}
}
async function createDelegationWithCapability(input: Parameters<typeof createApprovalDelegation>[0] & {resourceId: string}) {
  const selectionGeneration = recipientGeneration.value;
  const optionReceipt = duties.value;
  const startsAtReceipt = draft.startsAt;
  const endsAtReceipt = draft.endsAt;
  const capability = await fetchApprovalDelegationDutyCapability(input.resourceId);
  const operationAllowed = capability.canDelegate;
  if (!operationAllowed) throw new Error("当前职责已不能委托，请刷新后重试");
  const dialogOpen = createVisible.value;
  const currentGeneration = recipientGeneration.value;
  const currentOptions = duties.value;
  const selectedResource = input.resourceId; const currentResource = draft.resourceId;
  const selectedRecipient = input.toUserId; const currentRecipient = draft.toUserId;
  const currentStarts = draft.startsAt; const currentEnds = draft.endsAt;
  const authorizedResource = capability.resourceId;
  const authorizedAction = capability.actionKey; const selectedAction = input.actionKey;
  const authorizedType = capability.resourceType; const selectedType = input.resourceType;
  if (!dialogOpen) throw new Error("本次委托窗口已关闭，请重新确认");
  if (selectionGeneration !== currentGeneration) throw new Error("职责选择已变化，请重新确认");
  if (optionReceipt !== currentOptions) throw new Error("职责清单已变化，请刷新后重选");
  if (selectedResource !== currentResource) throw new Error("职责选择已变化，请重新确认");
  if (selectedRecipient !== currentRecipient) throw new Error("受托人已变化，请重新确认");
  if (startsAtReceipt !== currentStarts) throw new Error("生效时间已变化，请重新确认");
  if (endsAtReceipt !== currentEnds) throw new Error("失效时间已变化，请重新确认");
  if (authorizedResource !== selectedResource) throw new Error("职责范围已变化，请刷新后重选");
  if (authorizedAction !== selectedAction) throw new Error("职责范围已变化，请刷新后重选");
  if (authorizedType !== selectedType) throw new Error("职责范围已变化，请刷新后重选");
  return createApprovalDelegation(input);
}
async function revokeDelegationWithCapability(id: string) {
  const capability = await fetchApprovalDelegationRevokeCapability(id);
  const operationAllowed = capability.canRevoke;
  if (!operationAllowed) throw new Error("当前无权撤销该委托，请刷新后重试");
  return revokeApprovalDelegation(id);
}
const delegationInput = computed(() => {
  if(!draft.resourceId||!draft.toUserId)throw new Error("请选择明确职责和受托人");
  const chinaTime=(value:string)=> {if(!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(value))throw new Error("请填写正确的起止时间"); const time=new Date(`${value.replace(" ","T")}:00+08:00`);if(!Number.isFinite(time.getTime()))throw new Error("请填写正确的起止时间");return time.toISOString();};
  const startsAt=chinaTime(draft.startsAt);const endsAt=chinaTime(draft.endsAt);if(endsAt<=startsAt)throw new Error("失效时间必须晚于生效时间");
  const selected = duties.value.find(option => option.value === draft.resourceId);
  if (!selected) throw new Error("所选职责已不在当前可委托清单，请刷新后重选");
  const { actionKey, resourceType } = selected;
  if (!((actionKey === "spot_procurement.approve" && resourceType === "spot_procurement_approval_duty") || (actionKey === "fund_account.balance.review" && resourceType === "fund_account_balance_review_duty") || (actionKey === "general_procurement.approve" && resourceType === "general_procurement_approval_duty"))) throw new Error("所选职责范围不完整或不受支持，请刷新后重选");
  const scope = actionKey === "spot_procurement.approve"
    ? { actionKey, resourceType: "spot_procurement_approval_duty" as const }
    : actionKey === "general_procurement.approve"
      ? { actionKey, resourceType: "general_procurement_approval_duty" as const }
      : { actionKey, resourceType: "fund_account_balance_review_duty" as const };
  return { ...scope, toUserId:draft.toUserId,startsAt,endsAt,resourceId:selected.value};
});
async function saveDelegation() {
  if(saving.value)return; createError.value="";
  try {
    const input = delegationInput.value;
    saving.value=true;
    await createDelegationWithCapability(input);
    createVisible.value=false;messageTheme.value="success";message.value="委托已保存，本人与受托人均可办理当前职责。";await loadDelegations();
  } catch(error){createError.value=formatUnknownApiError(error, "委托保存失败，请重试");}finally{saving.value=false;}
}
async function revoke(id:string) {
  if(saving.value)return;saving.value=true;
  try{await revokeDelegationWithCapability(id);messageTheme.value="success";message.value="委托已撤销，受托人不能再办理该职责。";await loadDelegations();}
  catch(error){messageTheme.value="error";message.value=formatUnknownApiError(error, "撤销失败，请重试");}finally{saving.value=false;}
}

async function loadDelegations() {
  loading.value = true;
  try {
    const [records, options] = await Promise.all([listApprovalDelegations(), fetchApprovalDelegationDutyOptions()]);
    rawRows.value = records; duties.value = options;
  } catch (error) {
    message.value = formatUnknownApiError(error, "加载委托失败");
  } finally {
    loading.value = false;
  }
}

onMounted(() => void loadDelegations());
</script>

<style scoped>
.delegation-page,
.delegation-records,
.delegation-form { display: grid; gap: var(--jg-space-md); min-width: 0; }

.delegation-records { gap: var(--jg-space-sm); }
.delegation-records h2 { margin: 0; font-size: var(--jg-font-size-section-title); }

.delegation-scope {
  margin: 0;
  padding: var(--jg-space-sm) var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
  color: var(--jg-color-text-secondary);
}

.delegation-form label { display: grid; min-width: 0; gap: var(--jg-space-xs); }
.delegation-form label > span { font-size: var(--jg-font-size-meta); color: var(--jg-color-text-secondary); }
.delegation-form :deep(.t-date-picker) { width: 100%; }
</style>
