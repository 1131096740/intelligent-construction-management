<script setup lang="ts">
import { chinaDateOnly } from "@jiangkong/shared-domain";
import { useAuthStore } from "../auth/auth.store";
import DutySmsStatusPanel from "./DutySmsStatusPanel.vue";
import ApprovalDocumentDownload from "./approval/ApprovalDocumentDownload.vue";
import JgFullscreenActionPage from "./JgFullscreenActionPage.vue";
import ApprovalWithdrawDialog, { type ApprovalWithdrawFact } from "./ApprovalWithdrawDialog.vue";
import { broadcastWorkItemsMutated } from "../app/work-item-sync";
import { computed,onBeforeUnmount,ref,watch } from "vue";
import {
  abandonUpwardAmountDraft,
  decideUpwardAmount,
  fetchUpwardAmounts,
  prepareUpwardAmount,
  resubmitUpwardAmountDraft,
  updateUpwardAmountDraft,
  withdrawUpwardAmount,
  type UpwardAmountData
} from "../api/upward-contract-amount.api";
import { uploadPrivateFile } from "../api/core-flow-read.api";
import { formatUnknownApiError } from "../api/error-message";
import { yuanTextToCentsText,centsTextToYuanText } from "../lib/money";
import { formatBeijingDate } from "../lib/date-display";
import { CONTRACT_PRICING_MODE_OPTIONS, pricingModeToAmountNature } from "../lib/contract-pricing-mode";
const auth = useAuthStore();
const props=defineProps<{projectId:string}>(),emit=defineEmits<{changed:[]}>();
const data=ref<UpwardAmountData|null>(null),show=ref(false),busy=ref(false),error=ref("");
const contract=ref(""),pricingMode=ref("固定总价"),amount=ref(""),date=ref(chinaDateOnly(new Date())),reason=ref(""),password=ref("");
const file=ref<File|null>(null),fileId=ref<string|null>(null),decision=ref<{id:string;action:string}|null>(null);
const editingDraftId=ref<string|null>(null);
const withdrawTarget=ref<UpwardAmountData["revisions"][number]|null>(null);
const withdrawVisible=ref(false);
const withdrawBusy=ref(false);
const withdrawError=ref<string|null>(null);
const withdrawFacts=computed<ApprovalWithdrawFact[]>(()=>withdrawTarget.value?[
 {label:"对上合同",value:data.value?.contracts.find(c=>c.id===withdrawTarget.value?.contractId)?.label??withdrawTarget.value.contractId},
 {label:"修订金额",value:withdrawTarget.value.amountCents===null?"无固定总价":`${centsTextToYuanText(withdrawTarget.value.amountCents)} 元`,emphasis:true},
 {label:"生效日期",value:formatBeijingDate(withdrawTarget.value.effectiveAt)}
]:[]);
const decisionTarget = computed(() =>
  decision.value
    ? (data.value?.revisions.find((row) => row.id === decision.value?.id) ?? null)
    : null
);
const decisionContractLabel = computed(() => {
  if (!decisionTarget.value) return "";
  return (
    data.value?.contracts.find((c) => c.id === decisionTarget.value?.contractId)?.label ??
    decisionTarget.value.contractId
  );
});
const decisionAmountText = computed(() => {
  if (!decisionTarget.value) return "";
  return decisionTarget.value.amountCents === null
    ? "无固定总价"
    : `${centsTextToYuanText(decisionTarget.value.amountCents)} 元`;
});
const actionPageTitle = computed(() => {
  if (decision.value?.action === "confirm") return "对上合同金额修订 · 确认修订";
  if (decision.value?.action === "return") return "对上合同金额修订 · 退回补充";
  if (editingDraftId.value) return "编辑对上合同金额修订草稿";
  return "对上合同金额修订";
});
const actionSubmitLabel = computed(() => {
  if (decision.value?.action === "confirm") return "确认修订";
  if (decision.value?.action === "return") return "退回补充";
  if (editingDraftId.value) return "保存并重新提交核对";
  return "提交合同主管核对";
});
const statusLabels:Record<string,string>={draft:"草稿（已撤回）",pending_confirm:"待合同主管确认",confirmed:"已确认",returned:"已退回",abandoned:"已放弃",cancelled:"已取消"};
const amountFileInput = ref<HTMLInputElement>();
let key=crypto.randomUUID(),generation=0;
async function load(){const current=++generation;data.value=null;try{const result=await fetchUpwardAmounts(props.projectId);if(current===generation)data.value=result;}catch(cause){if(current===generation)error.value=formatUnknownApiError(cause,"金额修订读取失败");}}
function start(){editingDraftId.value=null;error.value="";contract.value="";pricingMode.value="固定总价";amount.value="";reason.value="";password.value="";file.value=null;fileId.value=null;decision.value=null;key=crypto.randomUUID();show.value=true;}
function startEditDraft(row:UpwardAmountData["revisions"][number]){editingDraftId.value=row.id;error.value="";decision.value=null;contract.value=row.contractId;pricingMode.value=row.amountNature==="uncapped"?"按实结算（无固定总价）":"固定总价";amount.value=row.amountCents!==null?centsTextToYuanText(row.amountCents):"";date.value=chinaDateOnly(new Date(row.effectiveAt));reason.value=row.reason;password.value="";file.value=null;fileId.value=null;show.value=true;}
function openWithdraw(row:UpwardAmountData["revisions"][number]){withdrawTarget.value=row;withdrawError.value=null;withdrawVisible.value=true;}
async function confirmWithdraw(withdrawReason:string){const row=withdrawTarget.value;if(!row||withdrawBusy.value)return;withdrawBusy.value=true;withdrawError.value=null;try{await withdrawUpwardAmountWithCapability(row.id,withdrawReason?{reason:withdrawReason}:{});withdrawVisible.value=false;withdrawTarget.value=null;broadcastWorkItemsMutated(auth.user?.id,`/upward-contract-amount-revisions/${row.id}/withdraw`);await load();emit("changed");}catch(cause){withdrawError.value=formatUnknownApiError(cause,"撤回金额修订失败");}finally{withdrawBusy.value=false;}}
async function saveDraft(resubmit:boolean){if(busy.value||!editingDraftId.value)return;const projectId=props.projectId,context=generation;busy.value=true;error.value="";try{if(file.value&&!fileId.value){fileId.value=(await uploadPrivateFileWithCapability(file.value,file.value.name)).id;if(projectId!==props.projectId||context!==generation)return;}const derivedNature=pricingModeToAmountNature(pricingMode.value);const payload={contractId:contract.value,amountNature:derivedNature,amountCents:derivedNature==="fixed"?yuanTextToCentsText(amount.value):null,effectiveAt:`${date.value}T00:00:00+08:00`,reason:reason.value,...(fileId.value?{evidenceFileId:fileId.value}:{})};if(resubmit){await resubmitUpwardAmountDraftWithCapability(editingDraftId.value,payload);broadcastWorkItemsMutated(auth.user?.id,`/upward-contract-amount-revisions/${editingDraftId.value}/resubmit`);}else{await updateUpwardAmountDraftWithCapability(editingDraftId.value,payload);}if(projectId!==props.projectId||context!==generation)return;editingDraftId.value=null;show.value=false;await load();emit("changed");}catch(cause){error.value=formatUnknownApiError(cause,resubmit?"重新提交金额修订失败":"保存金额修订草稿失败");}finally{busy.value=false;}}
async function resubmitDirect(row:UpwardAmountData["revisions"][number]){if(busy.value)return;busy.value=true;error.value="";try{await resubmitUpwardAmountDraftWithCapability(row.id,{});broadcastWorkItemsMutated(auth.user?.id,`/upward-contract-amount-revisions/${row.id}/resubmit`);await load();emit("changed");}catch(cause){error.value=formatUnknownApiError(cause,"重新提交金额修订失败");}finally{busy.value=false;}}
async function abandonDraft(row:UpwardAmountData["revisions"][number]){if(busy.value)return;busy.value=true;error.value="";try{await abandonUpwardAmountDraftWithCapability(row.id,{});await load();emit("changed");}catch(cause){error.value=formatUnknownApiError(cause,"放弃金额修订草稿失败");}finally{busy.value=false;}}
async function save(){if(busy.value)return;if(editingDraftId.value){await saveDraft(true);return;}const projectId=props.projectId,context=generation;busy.value=true;error.value="";try{
 if(decision.value)await decideUpwardAmountWithCapability(decision.value.id,decision.value.action,password.value);
 else {
  if(!file.value)throw new Error("请上传本次金额确认或修订依据");
  if(!fileId.value)fileId.value=(await uploadPrivateFileWithCapability(file.value,file.value.name)).id;
  if(projectId!==props.projectId||context!==generation)return;
  const previous=data.value?.revisions.filter(r=>r.contractId===contract.value&&r.status==='confirmed').sort((a,b)=>b.effectiveAt.localeCompare(a.effectiveAt)||(b.confirmedAt??"").localeCompare(a.confirmedAt??"")||b.id.localeCompare(a.id))[0];
  const derivedNature = pricingModeToAmountNature(pricingMode.value);
  await prepareUpwardAmountWithCapability({projectId,contractId:contract.value,...(previous?{supersedesId:previous.id}:{}),amountNature:derivedNature,...(derivedNature==='fixed'?{amountCents:yuanTextToCentsText(amount.value)}:{}),effectiveAt:`${date.value}T00:00:00+08:00`,reason:reason.value,evidenceFileId:fileId.value,confirmationPassword:password.value,idempotencyKey:key});
 }
 if(projectId!==props.projectId||context!==generation)return;
 show.value=false;password.value="";await load();emit("changed");
 }catch(cause){error.value=formatUnknownApiError(cause,"金额修订失败");}finally{busy.value=false;}}
function chooseFile(event:Event){file.value=(event.target as HTMLInputElement).files?.[0]??null;fileId.value=null;}
function decide(id:string,action:string){editingDraftId.value=null;error.value="";decision.value={id,action};password.value="";show.value=true;}
watch(()=>props.projectId,()=>{show.value=false;password.value="";void load();},{immediate:true});onBeforeUnmount(()=>{generation++;password.value="";});

async function prepareUpwardAmountWithCapability(arg0: Parameters<typeof prepareUpwardAmount>[0]) {
  const capability = await fetchUpwardAmounts(props.projectId);
  const operationAllowed = capability.canPrepare;
  if (!operationAllowed) throw new Error("当前账号没有本次办理权限，请刷新台账");
  return prepareUpwardAmount(arg0);
}
async function withdrawUpwardAmountWithCapability(arg0: Parameters<typeof withdrawUpwardAmount>[0], arg1?: Parameters<typeof withdrawUpwardAmount>[1]) {
  const capability = await fetchUpwardAmounts(props.projectId);
  const operationAllowed = capability.canPrepare;
  if (!operationAllowed) throw new Error("当前账号没有本次办理权限，请刷新台账");
  return withdrawUpwardAmount(arg0, arg1);
}
async function updateUpwardAmountDraftWithCapability(arg0: Parameters<typeof updateUpwardAmountDraft>[0], arg1: Parameters<typeof updateUpwardAmountDraft>[1]) {
  const capability = await fetchUpwardAmounts(props.projectId);
  const operationAllowed = capability.canPrepare;
  if (!operationAllowed) throw new Error("当前账号没有本次办理权限，请刷新台账");
  return updateUpwardAmountDraft(arg0, arg1);
}
async function resubmitUpwardAmountDraftWithCapability(arg0: Parameters<typeof resubmitUpwardAmountDraft>[0], arg1?: Parameters<typeof resubmitUpwardAmountDraft>[1]) {
  const capability = await fetchUpwardAmounts(props.projectId);
  const operationAllowed = capability.canPrepare;
  if (!operationAllowed) throw new Error("当前账号没有本次办理权限，请刷新台账");
  return resubmitUpwardAmountDraft(arg0, arg1);
}
async function abandonUpwardAmountDraftWithCapability(arg0: Parameters<typeof abandonUpwardAmountDraft>[0], arg1?: Parameters<typeof abandonUpwardAmountDraft>[1]) {
  const capability = await fetchUpwardAmounts(props.projectId);
  const operationAllowed = capability.canPrepare;
  if (!operationAllowed) throw new Error("当前账号没有本次办理权限，请刷新台账");
  return abandonUpwardAmountDraft(arg0, arg1);
}
async function decideUpwardAmountWithCapability(arg0: Parameters<typeof decideUpwardAmount>[0], arg1: Parameters<typeof decideUpwardAmount>[1], arg2: Parameters<typeof decideUpwardAmount>[2]) {
  const capability = await fetchUpwardAmounts(props.projectId);
  const operationAllowed = capability.canReview;
  if (!operationAllowed) throw new Error("当前账号没有本次办理权限，请刷新台账");
  return decideUpwardAmount(arg0, arg1, arg2);
}
async function uploadPrivateFileWithCapability(arg0: Parameters<typeof uploadPrivateFile>[0], arg1: Parameters<typeof uploadPrivateFile>[1]) {
  const capability = await fetchUpwardAmounts(props.projectId);
  const operationAllowed = capability.canPrepare;
  if (!operationAllowed) throw new Error("当前账号没有本次办理权限，请刷新台账");
  return uploadPrivateFile(arg0, arg1);
}
</script>
<template>
  <section
    class="upward-amount-panel"
    aria-label="对上合同金额修订"
  >
    <h3>对上合同金额确认与修订</h3>
    <p>补定金额、变更及更正均保留原记录。填写修订后的完整金额；不重复叠加原额，不影响已确认成本或应收。</p>
    <t-alert
      v-if="error"
      theme="error"
      :message="error"
    />
    <div
      v-if="data?.canPrepare"
      class="upward-amount-panel__actions"
    >
      <t-button
        variant="outline"
        @click="start"
      >
        追加对上金额确认或修订
      </t-button>
    </div>
    <div
      v-for="row in data?.revisions ?? []"
      :key="row.id"
      class="upward-amount-panel__row"
    >
      <p>{{ data?.contracts.find(c=>c.id===row.contractId)?.label }} · {{ row.amountCents===null?'无固定总价':`${centsTextToYuanText(row.amountCents)} 元` }} · {{ statusLabels[row.status] ?? row.status }} · 生效日期 {{ formatBeijingDate(row.effectiveAt) }}</p>
      <p>{{ row.reason }}</p>
      <div
        v-if="row.canConfirm || row.canWithdraw || (row.status==='draft' && (row.canEditDraft || row.canResubmit || row.canAbandon))"
        class="upward-amount-panel__row-actions"
      >
        <template v-if="row.canConfirm">
          <t-button @click="decide(row.id,'confirm')">
            核对确认
          </t-button>
          <t-button
            variant="text"
            @click="decide(row.id,'return')"
          >
            退回补充
          </t-button>
        </template>
        <t-button
          v-if="row.canWithdraw"
          variant="outline"
          theme="warning"
          :disabled="busy"
          @click="openWithdraw(row)"
        >
          撤回申请
        </t-button>
        <template v-if="row.status==='draft' && (row.canEditDraft || row.canResubmit || row.canAbandon)">
          <t-button
            v-if="row.canEditDraft"
            variant="outline"
            :disabled="busy"
            @click="startEditDraft(row)"
          >
            编辑草稿
          </t-button>
          <t-button
            v-if="row.canResubmit"
            theme="primary"
            :disabled="busy"
            @click="resubmitDirect(row)"
          >
            重新提交
          </t-button>
          <t-popconfirm
            v-if="row.canAbandon"
            content="确认放弃该对上合同金额修订草稿？放弃后将保留历史且不可再提交。"
            :confirm-btn="{ content: '确认放弃', theme: 'danger' }"
            cancel-btn="取消"
            @confirm="abandonDraft(row)"
          >
            <t-button
              variant="outline"
              theme="danger"
              :disabled="busy"
            >
              放弃草稿
            </t-button>
          </t-popconfirm>
        </template>
      </div>
      <DutySmsStatusPanel
        v-if="auth.user?.id && data?.canReview && row.canConfirm"
        :key="`${auth.user.id}:${row.id}`"
        domain="upward-contract-amount-revisions"
        :business-id="row.id"
      />
      <ApprovalDocumentDownload
        business-type="upward_contract_amount_revision"
        :business-id="row.id"
        :refresh-key="row.status"
      />
    </div>
    <JgFullscreenActionPage
      v-model:visible="show"
      :title="actionPageTitle"
      back-label="返回对上合同金额"
      :busy="busy"
    >
      <section class="jg-surface-panel upward-amount-action-panel">
        <t-alert
          v-if="error"
          theme="error"
          :message="error"
        />
        <t-form label-align="top">
          <template v-if="decision">
            <t-alert
              :theme="decision.action === 'return' ? 'warning' : 'info'"
              :message="decision.action === 'return'
                ? '请核对以下修订单据信息后再退回补充；退回后提交人需补充资料并重新提交。'
                : '请核对以下修订单据信息后再输入当前登录密码确认修订生效。'"
            />
            <section
              v-if="decisionTarget"
              class="upward-amount-decision-summary"
              aria-label="被核对修订单据摘要"
            >
              <t-descriptions
                bordered
                :column="1"
                size="small"
                title="待核对单据摘要"
              >
                <t-descriptions-item label="合同名称">
                  {{ decisionContractLabel }}
                </t-descriptions-item>
                <t-descriptions-item label="修订金额">
                  <span class="jg-money">{{ decisionAmountText }}</span>
                </t-descriptions-item>
                <t-descriptions-item label="生效日期">
                  {{ formatBeijingDate(decisionTarget.effectiveAt) }}
                </t-descriptions-item>
                <t-descriptions-item label="修订原因">
                  {{ decisionTarget.reason || '—' }}
                </t-descriptions-item>
              </t-descriptions>
            </section>
          </template>
          <template v-else>
            <t-form-item label="原对上合同">
              <t-select
                v-model="contract"
                :options="(data?.contracts??[]).map(c=>({value:c.id,label:c.label}))"
              />
            </t-form-item>
            <t-form-item label="修订后计价方式">
              <t-select
                v-model="pricingMode"
                :options="CONTRACT_PRICING_MODE_OPTIONS"
              />
            </t-form-item>
            <t-form-item
              v-if="pricingModeToAmountNature(pricingMode)==='fixed'"
              label="修订后完整金额（元）"
            >
              <t-input v-model="amount" />
            </t-form-item>
            <t-form-item label="生效日期">
              <t-date-picker v-model="date" />
            </t-form-item>
            <t-form-item label="金额确认或修订依据">
              <span class="jg-file-trigger">
                <!-- ui-rules-ignore: native-file-input; private evidence file selection. -->
                <input
                  ref="amountFileInput"
                  aria-label="上传对上金额修订依据"
                  type="file"
                  hidden
                  accept=".pdf,.png,.jpg,.jpeg"
                  :disabled="busy"
                  @change="chooseFile"
                >
                <t-button
                  variant="outline"
                  size="small"
                  :disabled="busy"
                  @click="amountFileInput?.click()"
                >
                  选择金额修订依据
                </t-button>
                <span v-if="file" class="jg-file-trigger__hint">{{ file.name }}</span>
              </span>
            </t-form-item>
            <t-form-item label="修订原因">
              <t-textarea v-model="reason" />
            </t-form-item>
          </template>
          <t-form-item
            v-if="!editingDraftId"
            label="当前登录密码"
          >
            <t-input
              v-model="password"
              type="password"
              autocomplete="current-password"
            />
          </t-form-item>
          <div class="upward-amount-form-actions">
            <t-button
              v-if="editingDraftId"
              variant="outline"
              :loading="busy"
              @click="saveDraft(false)"
            >
              保存草稿
            </t-button>
            <t-button
              theme="primary"
              :loading="busy"
              @click="save"
            >
              {{ actionSubmitLabel }}
            </t-button>
          </div>
        </t-form>
      </section>
    </JgFullscreenActionPage>
    <ApprovalWithdrawDialog
      v-model:visible="withdrawVisible"
      title="确认撤回对上合同金额修订"
      :facts="withdrawFacts"
      extra-hint="撤回后该金额修订将转为草稿，可修改后重新提交或放弃。"
      :loading="withdrawBusy"
      :error="withdrawError"
      @confirm="confirmWithdraw"
    />
  </section>
</template>

<style scoped>
.upward-amount-panel {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
  min-width: 0;
}
.upward-amount-panel__actions,
.upward-amount-panel__row-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
  min-width: 0;
}
.upward-amount-panel__row {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-xs);
  padding: var(--jg-space-md);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
  overflow-wrap: anywhere;
}
.upward-amount-action-panel {
  padding: var(--jg-space-xl);
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-md);
}
.upward-amount-decision-summary {
  margin-block: var(--jg-space-md);
  min-width: 0;
  overflow-wrap: anywhere;
}
.upward-amount-form-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}
@media (max-width: 767px) {
  .upward-amount-action-panel {
    padding: var(--jg-space-md);
  }
}
</style>
