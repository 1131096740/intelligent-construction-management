<script setup lang="ts">
import { useAuthStore } from "../auth/auth.store";
import DutySmsStatusPanel from "./DutySmsStatusPanel.vue";
import ApprovalDocumentDownload from "./approval/ApprovalDocumentDownload.vue";
import JgBusinessRecordLink from "./JgBusinessRecordLink.vue";
import ApprovalWithdrawDialog, { type ApprovalWithdrawFact } from "./ApprovalWithdrawDialog.vue";
import { broadcastWorkItemsMutated } from "../app/work-item-sync";
import {computed,onBeforeUnmount,reactive,ref,watch} from "vue";
import {
  abandonReceiptMatchDraft,
  decideReceiptMatch,
  fetchReceiptMatches,
  prepareReceiptMatch,
  resubmitReceiptMatchDraft,
  updateReceiptMatchDraft,
  withdrawReceiptMatch,
  type ReceiptMatchData
} from "../api/upward-receipt-match.api";
import {centsTextToYuanText,yuanTextToCentsText} from "../lib/money";
import {formatBeijingDate,todayBeijingDate} from "../lib/date-display";
import {formatUnknownApiError} from "../api/error-message";
const auth = useAuthStore();
const props=defineProps<{projectId:string}>(),emit=defineEmits<{changed:[]}>();
const data=ref<ReceiptMatchData|null>(null),error=ref(""),busy=ref(false),visible=ref(false),password=ref(""),key=ref(crypto.randomUUID());
const editingDraftId=ref<string|null>(null);
const withdrawTarget=ref<ReceiptMatchData["matches"][number]|null>(null);
const withdrawVisible=ref(false);
const withdrawBusy=ref(false);
const withdrawError=ref<string|null>(null);
const withdrawFacts=computed<ApprovalWithdrawFact[]>(()=>withdrawTarget.value?[
 {label:"核销类型",value:withdrawTarget.value.originalId?"解除匹配":"对上核销"},
 {label:"核销金额",value:`${centsTextToYuanText(withdrawTarget.value.amountCents)} 元`,emphasis:true},
 {label:"核对依据",value:withdrawTarget.value.reason}
]:[]);
const statusLabels:Record<string,string>={draft:"草稿（已撤回）",pending_confirm:"待财务确认",confirmed:"已确认",returned:"已退回",abandoned:"已放弃",cancelled:"已取消"};
const form=reactive({receiptFactId:"",settlementLedgerId:"",originalId:"",amountYuan:"",occurredAt:todayBeijingDate(),reason:""});
let generation=0;
const options=computed(()=>(data.value?.receipts??[]).map(r=>({value:r.id,label:`${formatBeijingDate(r.occurredAt)} 到账 ${centsTextToYuanText(r.amountCents)} 元；待匹配 ${centsTextToYuanText((BigInt(r.amountCents)-BigInt(r.matchedCents)).toString())} 元`})));
async function load(){const current=++generation;data.value=null;try{const result=await fetchReceiptMatches(props.projectId);if(current===generation)data.value=result;}catch(cause){if(current===generation)error.value=formatUnknownApiError(cause,"到账匹配读取失败");}}
watch(()=>props.projectId,()=>{editingDraftId.value=null;visible.value=false;password.value="";busy.value=false;error.value="";void load();},{immediate:true});onBeforeUnmount(()=>{generation++;});
function open(original?:ReceiptMatchData["matches"][number]){editingDraftId.value=null;Object.assign(form,{receiptFactId:original?.receiptFactId??"",settlementLedgerId:original?.settlementLedgerId??"",originalId:original?.id??"",amountYuan:"",occurredAt:todayBeijingDate(),reason:""});key.value=crypto.randomUUID();password.value="";visible.value=true;}
function startEditDraft(row:ReceiptMatchData["matches"][number]){editingDraftId.value=row.id;Object.assign(form,{receiptFactId:row.receiptFactId,settlementLedgerId:row.settlementLedgerId,originalId:row.originalId??"",amountYuan:centsTextToYuanText(row.amountCents),occurredAt:formatBeijingDate(row.occurredAt),reason:row.reason});password.value="";visible.value=true;}
function openWithdraw(row:ReceiptMatchData["matches"][number]){withdrawTarget.value=row;withdrawError.value=null;withdrawVisible.value=true;}
async function confirmWithdraw(withdrawReason:string){const row=withdrawTarget.value;if(!row||withdrawBusy.value)return;withdrawBusy.value=true;withdrawError.value=null;try{await withdrawReceiptMatchWithCapability(row.id,withdrawReason?{reason:withdrawReason}:{});withdrawVisible.value=false;withdrawTarget.value=null;broadcastWorkItemsMutated(auth.user?.id,`/upward-receipt-matches/${row.id}/withdraw`);await load();emit("changed");}catch(cause){withdrawError.value=formatUnknownApiError(cause,"撤回到账核销失败");}finally{withdrawBusy.value=false;}}
async function saveDraft(resubmit:boolean){if(busy.value||!editingDraftId.value)return;const context=generation;busy.value=true;error.value="";try{const payload={receiptFactId:form.receiptFactId,settlementLedgerId:form.settlementLedgerId,originalId:form.originalId||null,amountCents:yuanTextToCentsText(form.amountYuan),occurredAt:form.occurredAt,reason:form.reason};if(resubmit){await resubmitReceiptMatchDraftWithCapability(editingDraftId.value,payload);broadcastWorkItemsMutated(auth.user?.id,`/upward-receipt-matches/${editingDraftId.value}/resubmit`);}else{await updateReceiptMatchDraftWithCapability(editingDraftId.value,payload);}if(context!==generation)return;editingDraftId.value=null;visible.value=false;busy.value=false;await load();emit("changed");}catch(cause){if(context===generation)error.value=formatUnknownApiError(cause,resubmit?"重新提交核销失败":"保存核销草稿失败");}finally{if(context===generation)busy.value=false;}}
async function resubmitDirect(row:ReceiptMatchData["matches"][number]){if(busy.value)return;const context=generation;busy.value=true;error.value="";try{await resubmitReceiptMatchDraftWithCapability(row.id,{});if(context!==generation)return;broadcastWorkItemsMutated(auth.user?.id,`/upward-receipt-matches/${row.id}/resubmit`);busy.value=false;await load();emit("changed");}catch(cause){if(context===generation)error.value=formatUnknownApiError(cause,"重新提交核销失败");}finally{if(context===generation)busy.value=false;}}
async function abandonDraft(row:ReceiptMatchData["matches"][number]){if(busy.value)return;const context=generation;busy.value=true;error.value="";try{await abandonReceiptMatchDraftWithCapability(row.id,{});if(context!==generation)return;if(editingDraftId.value===row.id){editingDraftId.value=null;visible.value=false;}busy.value=false;await load();emit("changed");}catch(cause){if(context===generation)error.value=formatUnknownApiError(cause,"放弃核销草稿失败");}finally{if(context===generation)busy.value=false;}}
async function save(){if(busy.value)return;if(editingDraftId.value){await saveDraft(true);return;}const context=generation;busy.value=true;error.value="";try{await prepareReceiptMatchWithCapability({projectId:props.projectId,receiptFactId:form.receiptFactId,settlementLedgerId:form.settlementLedgerId,...(form.originalId?{originalId:form.originalId}:{}),amountCents:yuanTextToCentsText(form.amountYuan),occurredAt:form.occurredAt,reason:form.reason,confirmationPassword:password.value,idempotencyKey:key.value});if(context!==generation)return;visible.value=false;password.value="";busy.value=false;await load();emit("changed");}catch(cause){if(context===generation)error.value=formatUnknownApiError(cause,"核销登记失败");}finally{if(context===generation)busy.value=false;}}
async function decide(id:string,decision:string){if(busy.value)return;const context=generation;busy.value=true;error.value="";try{await decideReceiptMatchWithCapability(id,decision,password.value);if(context!==generation)return;password.value="";busy.value=false;await load();emit("changed");}catch(cause){if(context===generation)error.value=formatUnknownApiError(cause,"核销确认失败");}finally{if(context===generation)busy.value=false;}}

async function prepareReceiptMatchWithCapability(arg0: Parameters<typeof prepareReceiptMatch>[0]) {
  const capability = await fetchReceiptMatches(props.projectId);
  const operationAllowed = capability.canPrepare;
  if (!operationAllowed) throw new Error("当前账号没有本次办理权限，请刷新台账");
  return prepareReceiptMatch(arg0);
}
async function withdrawReceiptMatchWithCapability(arg0: Parameters<typeof withdrawReceiptMatch>[0], arg1?: Parameters<typeof withdrawReceiptMatch>[1]) {
  const capability = await fetchReceiptMatches(props.projectId);
  const operationAllowed = capability.canPrepare;
  if (!operationAllowed) throw new Error("当前账号没有本次办理权限，请刷新台账");
  return withdrawReceiptMatch(arg0, arg1);
}
async function updateReceiptMatchDraftWithCapability(arg0: Parameters<typeof updateReceiptMatchDraft>[0], arg1: Parameters<typeof updateReceiptMatchDraft>[1]) {
  const capability = await fetchReceiptMatches(props.projectId);
  const operationAllowed = capability.canPrepare;
  if (!operationAllowed) throw new Error("当前账号没有本次办理权限，请刷新台账");
  return updateReceiptMatchDraft(arg0, arg1);
}
async function resubmitReceiptMatchDraftWithCapability(arg0: Parameters<typeof resubmitReceiptMatchDraft>[0], arg1?: Parameters<typeof resubmitReceiptMatchDraft>[1]) {
  const capability = await fetchReceiptMatches(props.projectId);
  const operationAllowed = capability.canPrepare;
  if (!operationAllowed) throw new Error("当前账号没有本次办理权限，请刷新台账");
  return resubmitReceiptMatchDraft(arg0, arg1);
}
async function abandonReceiptMatchDraftWithCapability(arg0: Parameters<typeof abandonReceiptMatchDraft>[0], arg1?: Parameters<typeof abandonReceiptMatchDraft>[1]) {
  const capability = await fetchReceiptMatches(props.projectId);
  const operationAllowed = capability.canPrepare;
  if (!operationAllowed) throw new Error("当前账号没有本次办理权限，请刷新台账");
  return abandonReceiptMatchDraft(arg0, arg1);
}
async function decideReceiptMatchWithCapability(arg0: Parameters<typeof decideReceiptMatch>[0], arg1: Parameters<typeof decideReceiptMatch>[1], arg2: Parameters<typeof decideReceiptMatch>[2]) {
  const capability = await fetchReceiptMatches(props.projectId);
  const operationAllowed = capability.canReview;
  if (!operationAllowed) throw new Error("当前账号没有本次办理权限，请刷新台账");
  return decideReceiptMatch(arg0, arg1, arg2);
}
</script>
<template>
  <section
    class="upward-receipt-match"
    aria-label="对上到账匹配与核销"
  >
    <h3>对上到账匹配与核销</h3>
    <p>先在资金执行登记真实银行到账并归入项目，再匹配对上结算。核销沿用原到账，不重复增加现金、收入或成本。</p>
    <div class="upward-receipt-match__actions">
      <JgBusinessRecordLink
        :new-tab="true"
        :to="{path:'/资金执行案件',query:{projectId}}"
        appearance="button-outline"
        label="登记或核对真实到账"
      />
      <t-button
        :disabled="!data?.receipts.length"
        @click="open()"
      >
        匹配对上应收
      </t-button>
    </div>
    <t-alert
      v-if="error"
      theme="error"
      :message="error"
    />
    <p
      v-for="item in options"
      :key="item.value"
    >
      {{ item.label }}
    </p>
    <t-form
      v-if="visible"
      label-align="top"
      @submit="save"
    >
      <t-form-item label="原实际到账">
        <t-select
          v-model="form.receiptFactId"
          :disabled="!!form.originalId"
          :options="options"
        />
      </t-form-item>
      <t-form-item label="对上结算">
        <t-select
          v-model="form.settlementLedgerId"
          :disabled="!!form.originalId"
          :options="(data?.settlements??[]).map(s=>({value:s.id,label:s.label}))"
        />
      </t-form-item>
      <t-form-item :label="form.originalId?'解除金额（元）':'本次核销（元）'">
        <t-input v-model="form.amountYuan" />
      </t-form-item>
      <t-form-item label="核销日期">
        <t-date-picker v-model="form.occurredAt" />
      </t-form-item>
      <t-form-item label="核对依据与原因">
        <t-textarea v-model="form.reason" />
      </t-form-item>
      <t-form-item
        v-if="!editingDraftId"
        label="确认密码"
      >
        <t-input
          v-model="password"
          type="password"
          autocomplete="new-password"
        />
      </t-form-item>
      <div class="upward-receipt-match__form-actions">
        <t-button
          v-if="editingDraftId"
          variant="outline"
          :loading="busy"
          @click="saveDraft(false)"
        >
          保存草稿
        </t-button>
        <t-button
          type="submit"
          theme="primary"
          :loading="busy"
        >
          {{ editingDraftId ? '保存并重新提交复核' : '提交财务复核' }}
        </t-button>
        <t-button
          variant="text"
          @click="visible=false;editingDraftId=null"
        >
          取消
        </t-button>
      </div>
    </t-form>
    <t-input
      v-if="data?.matches.some(r=>r.canConfirm) && !visible"
      v-model="password"
      type="password"
      placeholder="财务确认密码"
      autocomplete="new-password"
    />
    <article
      v-for="row in data?.matches??[]"
      :key="row.id"
      class="upward-receipt-match__row"
    >
      <p>{{ row.originalId?'解除匹配':'对上核销' }} · {{ centsTextToYuanText(row.amountCents) }} 元 · {{ statusLabels[row.status] ?? row.status }} · {{ row.reason }}</p>
      <div
        v-if="row.canConfirm || row.canWithdraw || (row.status==='draft' && (row.canEditDraft || row.canResubmit || row.canAbandon)) || (row.status==='confirmed' && !row.originalId)"
        class="upward-receipt-match__row-actions"
      >
        <template v-if="row.canConfirm">
          <t-button
            :loading="busy"
            @click="decide(row.id,'confirm')"
          >
            确认核销
          </t-button>
          <t-button
            variant="text"
            :loading="busy"
            @click="decide(row.id,'return')"
          >
            退回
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
            content="确认放弃该到账核销草稿？放弃后将保留历史且不可再提交。"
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
        <t-button
          v-if="row.status==='confirmed'&&!row.originalId"
          variant="text"
          @click="open(row)"
        >
          追加解除匹配
        </t-button>
      </div>
      <DutySmsStatusPanel
        v-if="auth.user?.id && data?.canReview && row.canConfirm"
        :key="`${auth.user.id}:${row.id}`"
        domain="upward-receipt-matches"
        :business-id="row.id"
      />
      <ApprovalDocumentDownload
        business-type="upward_receipt_match"
        :business-id="row.id"
        :refresh-key="row.status"
      />
    </article>
    <ApprovalWithdrawDialog
      v-model:visible="withdrawVisible"
      title="确认撤回对上到账核销"
      :facts="withdrawFacts"
      extra-hint="撤回后将释放本次到账核销额度并转为草稿，可修改后重新提交或放弃。"
      :loading="withdrawBusy"
      :error="withdrawError"
      @confirm="confirmWithdraw"
    />
  </section>
</template>

<style scoped>
.upward-receipt-match {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
  min-width: 0;
}
.upward-receipt-match__actions,
.upward-receipt-match__form-actions,
.upward-receipt-match__row-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
  min-width: 0;
}
.upward-receipt-match__row {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-xs);
  padding: var(--jg-space-md);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
  overflow-wrap: anywhere;
}
</style>
