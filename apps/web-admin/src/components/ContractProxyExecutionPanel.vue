<script setup lang="ts">
import { chinaDateOnly } from "@jiangkong/shared-domain";
import { useAuthStore } from "../auth/auth.store";
import DutySmsStatusPanel from "./DutySmsStatusPanel.vue";
import ApprovalDocumentDownload from "./approval/ApprovalDocumentDownload.vue";
import JgFullscreenActionPage from "./JgFullscreenActionPage.vue";
import {useRouter} from "vue-router";
import ApprovalWithdrawDialog, { type ApprovalWithdrawFact } from "./ApprovalWithdrawDialog.vue";
import { broadcastWorkItemsMutated } from "../app/work-item-sync";
import { computed,onBeforeUnmount,ref,watch } from "vue";
import {
  abandonContractProxyExecutionDraft,
  decideContractProxyExecution,
  fetchContractProxyExecutions,
  prepareContractProxyExecution,
  resubmitContractProxyExecutionDraft,
  updateContractProxyExecutionDraft,
  withdrawContractProxyExecution,
  type ProxyData,
  type ProxyEntry
} from "../api/contract-proxy-execution.api";
import { uploadPrivateFile } from "../api/core-flow-read.api";
import { formatUnknownApiError } from "../api/error-message";
import { centsTextToYuanText,yuanTextToCentsText } from "../lib/money";
import { openRouteInNewTab } from "../lib/new-tab-navigation";
const router=useRouter();
const auth = useAuthStore();
const props=defineProps<{projectId:string}>(),emit=defineEmits<{changed:[]}>();
const data=ref<ProxyData|null>(null),busy=ref(false),error=ref(""),show=ref(false);
const source=ref(""),payer=ref(""),kind=ref("payment"),original=ref<ProxyEntry|null>(null);
const bankObservation=ref(""),receivingBankObservation=ref("");
const amount=ref(""),date=ref(chinaDateOnly(new Date())),bank=ref(""),reason=ref(""),password=ref("");
const file=ref<File|null>(null),fileId=ref<string|null>(null),decision=ref<{id:string;action:"confirm"|"return"}|null>(null);
const editingDraftId=ref<string|null>(null);
const withdrawTarget=ref<ProxyEntry|null>(null);
const withdrawVisible=ref(false);
const withdrawBusy=ref(false);
const withdrawError=ref<string|null>(null);
const withdrawFacts=computed<ApprovalWithdrawFact[]>(()=>withdrawTarget.value?[
 {label:"往来类型",value:kinds[withdrawTarget.value.entryKind]??withdrawTarget.value.entryKind},
 {label:"关联结算",value:withdrawTarget.value.frozenSource.reference},
 {label:"金额",value:`${centsTextToYuanText(withdrawTarget.value.amountCents)} 元`,emphasis:true}
]:[]);
const proxyFileInput = ref<HTMLInputElement>();
const allocations=ref<Array<{sourceRef:string;amountYuan:string}>>([]),requestId=ref("");
const requestOptions=computed(()=>(data.value?.requests??[]).filter(r=>r.sourceRef===source.value).map(r=>({value:r.id,label:`${r.label} · 未执行 ${centsTextToYuanText(r.remainingCents)} 元`})));
let sequence=0,key=crypto.randomUUID();
const kinds:Record<string,string>={payment:"实际代付",refund:"原代付款退款",repayment:"归还代付款"};
const statuses:Record<string,string>={draft:"草稿（已撤回）",pending_confirm:"待财务主管核对",confirmed:"已确认",returned:"已退回",abandoned:"已放弃",cancelled:"已取消"};
async function load(){const current=++sequence;data.value=null;error.value="";try{const result=await fetchContractProxyExecutions(props.projectId);if(current===sequence)data.value=result;}catch(cause){if(current===sequence)error.value=formatUnknownApiError(cause,"代付往来读取失败");}}
function start(entryKind="payment",entry:ProxyEntry|null=null){if(entryKind==="repayment"&&entry?.frozenSource.debtor.kind==="participating_company"&&entry.frozenSource.actualPayer.kind==="participating_company"){openRouteInNewTab(router,{path:"/公司互转台账",query:{projectId:props.projectId,originalProxyId:entry.id}});return;}editingDraftId.value=null;allocations.value=entry?.frozenSource.allocations?.map(a=>({sourceRef:a.sourceRef,amountYuan:""}))??[];bankObservation.value="";receivingBankObservation.value="";requestId.value="";kind.value=entryKind;original.value=entry;source.value="";payer.value="";amount.value="";bank.value="";reason.value="";password.value="";file.value=null;fileId.value=null;decision.value=null;key=crypto.randomUUID();show.value=true;}
function startEditDraft(entry:ProxyEntry){editingDraftId.value=entry.id;decision.value=null;kind.value=entry.entryKind;original.value=entry.originalId?data.value?.entries.find(e=>e.id===entry.originalId)??null:null;source.value=entry.sourceRef??"";payer.value=entry.actualPayerKey??"";amount.value=centsTextToYuanText(entry.amountCents);date.value=chinaDateOnly(new Date(entry.occurredAt));bank.value=entry.bankReference??"";bankObservation.value=entry.bankObservationId??"";receivingBankObservation.value=entry.receivingBankObservationId??"";requestId.value=entry.paymentRequestId??"";reason.value=entry.reason;allocations.value=entry.frozenSource.allocations?.map(a=>({sourceRef:a.sourceRef,amountYuan:centsTextToYuanText(a.amountCents)}))??[];password.value="";file.value=null;fileId.value=null;show.value=true;}
function decide(entry:ProxyEntry,action:"confirm"|"return"){editingDraftId.value=null;decision.value={id:entry.id,action};password.value="";show.value=true;}
function openWithdraw(entry:ProxyEntry){withdrawTarget.value=entry;withdrawError.value=null;withdrawVisible.value=true;}
async function confirmWithdraw(withdrawReason:string){const entry=withdrawTarget.value;if(!entry||withdrawBusy.value)return;withdrawBusy.value=true;withdrawError.value=null;try{await withdrawContractProxyExecutionWithCapability(entry.id,withdrawReason?{reason:withdrawReason}:{});withdrawVisible.value=false;withdrawTarget.value=null;broadcastWorkItemsMutated(auth.user?.id,`/contract-proxy-executions/${entry.id}/withdraw`);await load();emit("changed");}catch(cause){withdrawError.value=formatUnknownApiError(cause,"撤回代付往来失败");}finally{withdrawBusy.value=false;}}
async function saveDraft(resubmit:boolean){if(busy.value||!editingDraftId.value)return;const projectId=props.projectId,context=sequence;busy.value=true;error.value="";try{if(file.value&&!fileId.value){fileId.value=(await uploadPrivateFileWithCapability(file.value,file.value.name)).id;if(projectId!==props.projectId||context!==sequence)return;}const payload={receivingBankObservationId:receivingBankObservation.value||null,bankObservationId:bankObservation.value||null,paymentRequestId:requestId.value||null,...(allocations.value.length?{allocations:allocations.value.map(a=>({sourceRef:a.sourceRef,amountCents:yuanTextToCentsText(a.amountYuan)}))}:{}),sourceRef:source.value,entryKind:kind.value,originalId:original.value?.id??null,amountCents:yuanTextToCentsText(amount.value),occurredAt:`${date.value}T00:00:00+08:00`,actualPayerKey:payer.value,bankReference:bank.value,...(fileId.value?{evidenceFileId:fileId.value}:{}),reason:reason.value};if(resubmit){await resubmitContractProxyExecutionDraftWithCapability(editingDraftId.value,payload);broadcastWorkItemsMutated(auth.user?.id,`/contract-proxy-executions/${editingDraftId.value}/resubmit`);}else{await updateContractProxyExecutionDraftWithCapability(editingDraftId.value,payload);}if(projectId!==props.projectId||context!==sequence)return;editingDraftId.value=null;show.value=false;await load();emit("changed");}catch(cause){error.value=formatUnknownApiError(cause,resubmit?"重新提交代付往来失败":"保存代付往来草稿失败");}finally{busy.value=false;}}
async function resubmitDirect(entry:ProxyEntry){if(busy.value)return;busy.value=true;error.value="";try{await resubmitContractProxyExecutionDraftWithCapability(entry.id,{});broadcastWorkItemsMutated(auth.user?.id,`/contract-proxy-executions/${entry.id}/resubmit`);await load();emit("changed");}catch(cause){error.value=formatUnknownApiError(cause,"重新提交代付往来失败");}finally{busy.value=false;}}
async function abandonDraft(entry:ProxyEntry){if(busy.value)return;busy.value=true;error.value="";try{await abandonContractProxyExecutionDraftWithCapability(entry.id,{});await load();emit("changed");}catch(cause){error.value=formatUnknownApiError(cause,"放弃代付往来草稿失败");}finally{busy.value=false;}}
function selectFile(event:Event){file.value=(event.target as HTMLInputElement).files?.[0]??null;fileId.value=null;}
async function save(){if(busy.value)return;if(editingDraftId.value){await saveDraft(true);return;}const projectId=props.projectId,context=sequence;busy.value=true;error.value="";try{
 if(decision.value)await decideContractProxyExecutionWithCapability(decision.value.id,decision.value.action,password.value);
 else {
  if(!file.value)throw new Error("请上传本次银行收付凭证");
  if(!fileId.value)fileId.value=(await uploadPrivateFileWithCapability(file.value,file.value.name)).id;
  if(projectId!==props.projectId||context!==sequence)return;
  await prepareContractProxyExecutionWithCapability({projectId,...(receivingBankObservation.value?{receivingBankObservationId:receivingBankObservation.value}:{}),...(bankObservation.value?{bankObservationId:bankObservation.value}:{}),sourceRef:source.value,...(requestId.value?{paymentRequestId:requestId.value}:{}),...(allocations.value.length?{allocations:allocations.value.map(a=>({sourceRef:a.sourceRef,amountCents:yuanTextToCentsText(a.amountYuan)}))}:{}),entryKind:kind.value,...(original.value?{originalId:original.value.id}:{}),amountCents:yuanTextToCentsText(amount.value),occurredAt:`${date.value}T00:00:00+08:00`,actualPayerKey:payer.value,bankReference:bank.value,evidenceFileId:fileId.value,reason:reason.value,idempotencyKey:key,confirmationPassword:password.value});
 }
 if(projectId!==props.projectId||context!==sequence)return;
 password.value="";show.value=false;await load();emit("changed");
 }catch(cause){error.value=formatUnknownApiError(cause,"代付往来办理失败");}finally{busy.value=false;}}
watch(()=>props.projectId,()=>{show.value=false;password.value="";void load();},{immediate:true});onBeforeUnmount(()=>{sequence++;password.value="";});

async function prepareContractProxyExecutionWithCapability(arg0: Parameters<typeof prepareContractProxyExecution>[0]) {
  const capability = await fetchContractProxyExecutions(props.projectId);
  const operationAllowed = capability.canPrepare;
  if (!operationAllowed) throw new Error("当前账号没有本次办理权限，请刷新台账");
  return prepareContractProxyExecution(arg0);
}
async function withdrawContractProxyExecutionWithCapability(arg0: Parameters<typeof withdrawContractProxyExecution>[0], arg1?: Parameters<typeof withdrawContractProxyExecution>[1]) {
  const capability = await fetchContractProxyExecutions(props.projectId);
  const operationAllowed = capability.canPrepare;
  if (!operationAllowed) throw new Error("当前账号没有本次办理权限，请刷新台账");
  return withdrawContractProxyExecution(arg0, arg1);
}
async function updateContractProxyExecutionDraftWithCapability(arg0: Parameters<typeof updateContractProxyExecutionDraft>[0], arg1: Parameters<typeof updateContractProxyExecutionDraft>[1]) {
  const capability = await fetchContractProxyExecutions(props.projectId);
  const operationAllowed = capability.canPrepare;
  if (!operationAllowed) throw new Error("当前账号没有本次办理权限，请刷新台账");
  return updateContractProxyExecutionDraft(arg0, arg1);
}
async function resubmitContractProxyExecutionDraftWithCapability(arg0: Parameters<typeof resubmitContractProxyExecutionDraft>[0], arg1?: Parameters<typeof resubmitContractProxyExecutionDraft>[1]) {
  const capability = await fetchContractProxyExecutions(props.projectId);
  const operationAllowed = capability.canPrepare;
  if (!operationAllowed) throw new Error("当前账号没有本次办理权限，请刷新台账");
  return resubmitContractProxyExecutionDraft(arg0, arg1);
}
async function abandonContractProxyExecutionDraftWithCapability(arg0: Parameters<typeof abandonContractProxyExecutionDraft>[0], arg1?: Parameters<typeof abandonContractProxyExecutionDraft>[1]) {
  const capability = await fetchContractProxyExecutions(props.projectId);
  const operationAllowed = capability.canPrepare;
  if (!operationAllowed) throw new Error("当前账号没有本次办理权限，请刷新台账");
  return abandonContractProxyExecutionDraft(arg0, arg1);
}
async function decideContractProxyExecutionWithCapability(arg0: Parameters<typeof decideContractProxyExecution>[0], arg1: Parameters<typeof decideContractProxyExecution>[1], arg2: Parameters<typeof decideContractProxyExecution>[2]) {
  const capability = await fetchContractProxyExecutions(props.projectId);
  const operationAllowed = capability.canReview;
  if (!operationAllowed) throw new Error("当前账号没有本次办理权限，请刷新台账");
  return decideContractProxyExecution(arg0, arg1, arg2);
}
async function uploadPrivateFileWithCapability(arg0: Parameters<typeof uploadPrivateFile>[0], arg1: Parameters<typeof uploadPrivateFile>[1]) {
  const capability = await fetchContractProxyExecutions(props.projectId);
  const operationAllowed = capability.canPrepare;
  if (!operationAllowed) throw new Error("当前账号没有本次办理权限，请刷新台账");
  return uploadPrivateFile(arg0, arg1);
}
</script>
<template>
  <section
    aria-label="代付与往来归还"
    class="proxy-panel"
  >
    <h3>代付与往来归还</h3>
    <p>原签约分类和债务人保持不变。代付只核销一次下游欠款；归还只清偿主体往来。按已批准付款申请登记执行结果；已实际发生而未关联审批的款项须说明事后补录原因。</p>
    <t-alert
      v-if="error"
      theme="error"
      :message="error"
    />
    <t-button
      v-if="data?.canPrepare"
      variant="outline"
      :loading="busy"
      @click="start()"
    >
      登记真实代付
    </t-button>
    <article
      v-for="entry in data?.entries ?? []"
      :key="entry.id"
      class="proxy-panel__row"
    >
      <strong>{{ entry.frozenSource.contractRelationship==='inside'?'表内（我方签约）':'表外（施工企业签约）' }} · {{ kinds[entry.entryKind] }} · {{ statuses[entry.status] }}</strong>
      <p>{{ entry.frozenSource.reference }} · {{ centsTextToYuanText(entry.amountCents) }} 元</p>
      <p>原债务人：{{ entry.frozenSource.debtor.name }}；原代付方：{{ entry.frozenSource.actualPayer.name }}；下游：{{ entry.frozenSource.counterparty }}</p>
      <p>{{ entry.reason }}</p>
      <div
        v-if="entry.canConfirm || entry.canWithdraw || (entry.status==='draft' && (entry.canEditDraft || entry.canResubmit || entry.canAbandon)) || (data?.canPrepare && entry.status==='confirmed' && entry.entryKind==='payment')"
        class="proxy-panel__row-actions"
      >
        <template v-if="entry.canConfirm">
          <t-button @click="decide(entry,'confirm')">
            财务核对确认
          </t-button>
          <t-button
            variant="outline"
            @click="decide(entry,'return')"
          >
            退回补充
          </t-button>
        </template>
        <t-button
          v-if="entry.canWithdraw"
          variant="outline"
          theme="warning"
          :disabled="busy"
          @click="openWithdraw(entry)"
        >
          撤回申请
        </t-button>
        <template v-if="entry.status==='draft' && (entry.canEditDraft || entry.canResubmit || entry.canAbandon)">
          <t-button
            v-if="entry.canEditDraft"
            variant="outline"
            :disabled="busy"
            @click="startEditDraft(entry)"
          >
            编辑草稿
          </t-button>
          <t-button
            v-if="entry.canResubmit"
            theme="primary"
            :disabled="busy"
            @click="resubmitDirect(entry)"
          >
            重新提交
          </t-button>
          <t-popconfirm
            v-if="entry.canAbandon"
            content="确认放弃该代付及往来草稿？放弃后将保留历史且不可再提交。"
            :confirm-btn="{ content: '确认放弃', theme: 'danger' }"
            cancel-btn="取消"
            @confirm="abandonDraft(entry)"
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
        <template v-if="data?.canPrepare && entry.status==='confirmed' && entry.entryKind==='payment'">
          <t-button
            variant="text"
            @click="start('refund',entry)"
          >
            登记原款退款
          </t-button>
          <t-button
            variant="text"
            @click="start('repayment',entry)"
          >
            登记归还代付款
          </t-button>
        </template>
      </div>
      <DutySmsStatusPanel
        v-if="auth.user?.id && data?.canReview && entry.canConfirm"
        :key="`${auth.user.id}:${entry.id}`"
        domain="contract-proxy-executions"
        :business-id="entry.id"
      />
      <ApprovalDocumentDownload
        business-type="contract_proxy_execution"
        :business-id="entry.id"
        :refresh-key="entry.status"
      />
    </article>
    <JgFullscreenActionPage
      v-model:visible="show"
      :title="decision?'财务复核':kinds[kind]"
      back-label="返回代付往来"
      :busy="busy"
    >
      <section class="jg-surface-panel proxy-panel__action">
        <t-alert
          v-if="error"
          theme="error"
          :message="error"
        />
        <t-form label-align="top">
        <template v-if="!decision">
          <template v-if="kind==='payment'">
            <t-form-item label="原下游结算">
              <t-select
                v-model="source"
                :options="data?.sources ?? []"
                filterable
              />
            </t-form-item><t-form-item label="实际出款主体">
              <t-select
                v-model="payer"
                :options="data?.payers ?? []"
              />
            </t-form-item>
          </template>
          <t-form-item
            v-if="kind==='payment'"
            label="关联已批准付款申请（事后补录可留空并说明原因）"
          >
            <t-select
              v-model="requestId"
              :options="requestOptions"
              clearable
            />
          </t-form-item>
          <p v-if="kind!=='payment'">
            关联原代付：{{ original?.frozenSource.reference }}。后台按原冻结主体及未清往来余额核对。
          </p>
          <p v-if="allocations.length">
            本次流水只登记一次，分配合计必须等于实际金额；退款与归还也按原结算分配。
          </p>
          <div
            v-for="(allocation,index) in allocations"
            :key="index"
            class="proxy-panel__allocation"
          >
            <t-select
              v-model="allocation.sourceRef"
              aria-label="核销结算"
              :options="data?.sources ?? []"
            />
            <t-input
              v-model="allocation.amountYuan"
              aria-label="本结算核销金额（元）"
              placeholder="本结算核销金额（元）"
            />
            <t-button
              variant="text"
              @click="allocations.splice(index,1)"
            >
              移除本分配
            </t-button>
          </div>
          <t-button
            v-if="!requestId"
            variant="outline"
            @click="allocations.push({sourceRef:allocations.length?'':source,amountYuan:''})"
          >
            按多笔结算分配本次款项
          </t-button>
          <t-form-item label="实际金额（元）">
            <t-input v-model="amount" />
          </t-form-item>
          <t-form-item label="实际发生日期">
            <t-date-picker v-model="date" />
          </t-form-item>
          <t-form-item label="我方账户已核验银行流水（涉及公司账户必选）">
            <t-select
              v-model="bankObservation"
              :options="data?.observations??[]"
              filterable
              clearable
            />
          </t-form-item>
          <t-form-item
            v-if="kind==='repayment'"
            label="公司间归还：收款公司已核验流水"
          >
            <t-select
              v-model="receivingBankObservation"
              :options="data?.observations??[]"
              filterable
              clearable
              placeholder="双方均为我方公司时必选"
            />
          </t-form-item>
          <t-form-item label="银行流水号">
            <t-input v-model="bank" />
          </t-form-item>
          <t-form-item label="本次收付凭证">
            <span class="jg-file-trigger">
              <!-- ui-rules-ignore: native-file-input; private evidence file selection. -->
              <input
                ref="proxyFileInput"
                aria-label="上传代付凭证"
                type="file"
                hidden
                accept=".pdf,.jpg,.jpeg,.png"
                :disabled="busy"
                @change="selectFile"
              >
              <t-button
                variant="outline"
                size="small"
                :disabled="busy"
                @click="proxyFileInput?.click()"
              >
                选择代付凭证
              </t-button>
              <span v-if="file" class="jg-file-trigger__hint">{{ file.name }}</span>
            </span>
          </t-form-item>
          <t-form-item label="实际收付依据及事后登记原因">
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
        <div class="proxy-panel__form-actions">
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
            {{ decision ? '确认本次处理' : editingDraftId ? '保存并重新提交复核' : '提交财务复核' }}
          </t-button>
        </div>
        </t-form>
      </section>
    </JgFullscreenActionPage>
    <ApprovalWithdrawDialog
      v-model:visible="withdrawVisible"
      title="确认撤回代付及往来记录"
      :facts="withdrawFacts"
      extra-hint="撤回后将释放银行流水号占用并转为草稿，可修改后重新提交或放弃。"
      :loading="withdrawBusy"
      :error="withdrawError"
      @confirm="confirmWithdraw"
    />
  </section>
</template>
<style scoped>
.proxy-panel { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--jg-space-sm); margin-block: var(--jg-space-lg); min-width: 0; }
.proxy-panel__row { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--jg-space-xs); padding: var(--jg-space-md); border-bottom: var(--jg-border-width-base) solid var(--jg-color-border); overflow-wrap: anywhere; }
.proxy-panel__row-actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--jg-space-sm); min-width: 0; }
.proxy-panel__allocation { display: flex; flex-wrap: wrap; align-items: center; gap: var(--jg-space-sm); margin-bottom: var(--jg-space-sm); min-width: 0; }
.proxy-panel__allocation :deep(.t-select__wrap),
.proxy-panel__allocation :deep(.t-input__wrap) { flex: 1 1 180px; min-width: 0; }
.proxy-panel__action { padding: var(--jg-space-xl); display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--jg-space-md); }
.proxy-panel__form-actions { display: flex; flex-wrap: wrap; gap: var(--jg-space-sm); }
@media (max-width: 767px) {
  .proxy-panel__action { padding: var(--jg-space-md); }
}
</style>