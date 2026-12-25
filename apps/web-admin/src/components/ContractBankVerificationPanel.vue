<script setup lang="ts">
import { chinaDateOnly } from "@jiangkong/shared-domain";
import { useAuthStore } from "../auth/auth.store";
import DutySmsStatusPanel from "./DutySmsStatusPanel.vue";
import ApprovalDocumentDownload from "./approval/ApprovalDocumentDownload.vue";
import JgFullscreenActionPage from "./JgFullscreenActionPage.vue";
import ApprovalWithdrawDialog, { type ApprovalWithdrawFact } from "./ApprovalWithdrawDialog.vue";
import { broadcastWorkItemsMutated } from "../app/work-item-sync";
import {computed,onBeforeUnmount,reactive,ref,watch} from "vue";
import {
  abandonBankVerificationDraft,
  decideBankVerification,
  fetchBankVerifications,
  prepareBankVerification,
  resubmitBankVerificationDraft,
  updateBankVerificationDraft,
  withdrawBankVerification,
  type BankVerificationData
} from "../api/contract-bank-verification.api";
import {uploadPrivateFile,downloadPrivateFileByTicket} from "../api/core-flow-read.api";
import {formatUnknownApiError} from "../api/error-message";
import {yuanTextToCentsText,centsTextToYuanText} from "../lib/money";
const auth = useAuthStore();
const props=defineProps<{projectId:string}>(),emit=defineEmits<{changed:[]}>();
const page=ref(1),status=ref("pending_confirm");
const data=ref<BankVerificationData|null>(null),busy=ref(false),error=ref(""),show=ref(false),password=ref(""),file=ref<File|null>(null),fileId=ref<string>(),decision=ref<{id:string;decision:"confirm"|"return"}|null>(null);
const editingDraftId=ref<string|null>(null);
const withdrawTarget=ref<BankVerificationData["rows"][number]|null>(null);
const withdrawVisible=ref(false);
const withdrawBusy=ref(false);
const withdrawError=ref<string|null>(null);
const withdrawFacts=computed<ApprovalWithdrawFact[]>(()=>withdrawTarget.value?[
 {label:"开户公司",value:withdrawTarget.value.companyName},
 {label:"银行交易流水号",value:withdrawTarget.value.bankReference},
 {label:"金额",value:`${centsTextToYuanText(withdrawTarget.value.amountCents)} 元`,emphasis:true}
]:[]);
const statusLabels:Record<string,string>={draft:"草稿（已撤回）",pending_confirm:"待独立财务核验",confirmed:"已核验可办理收付",returned:"已退回",abandoned:"已放弃",cancelled:"已取消"};
const bankFileInput = ref<HTMLInputElement>();
const form=reactive({companyEntityId:"",accountNumber:"",bankReference:"",direction:"outflow",amountYuan:"",occurredAt:chinaDateOnly(new Date()),reason:""});let generation=0,key=crypto.randomUUID();
async function load(){const g=++generation;data.value=null;try{const r=await fetchBankVerifications(props.projectId,page.value,status.value);if(g===generation)data.value=r;}catch(c){if(g===generation)error.value=formatUnknownApiError(c,"银行核验读取失败");}}
function start(d:typeof decision.value=null){editingDraftId.value=null;decision.value=d;password.value="";file.value=null;fileId.value=undefined;form.accountNumber="";key=crypto.randomUUID();show.value=true;}
function startEditDraft(row:BankVerificationData["rows"][number]){editingDraftId.value=row.id;decision.value=null;password.value="";file.value=null;fileId.value=undefined;form.companyEntityId=row.companyEntityId??"";form.accountNumber="";form.bankReference=row.bankReference;form.direction=row.direction;form.amountYuan=centsTextToYuanText(row.amountCents);form.occurredAt=chinaDateOnly(new Date(row.occurredAt));form.reason=row.reason;show.value=true;}
function openWithdraw(row:BankVerificationData["rows"][number]){withdrawTarget.value=row;withdrawError.value=null;withdrawVisible.value=true;}
async function confirmWithdraw(withdrawReason:string){const row=withdrawTarget.value;if(!row||withdrawBusy.value)return;withdrawBusy.value=true;withdrawError.value=null;try{await withdrawBankVerificationWithCapability(row.id,withdrawReason?{reason:withdrawReason}:{});withdrawVisible.value=false;withdrawTarget.value=null;broadcastWorkItemsMutated(auth.user?.id,`/contract-bank-verifications/${row.id}/withdraw`);status.value="all";page.value=1;await load();emit("changed");}catch(c){withdrawError.value=formatUnknownApiError(c,"撤回银行流水核验失败");}finally{withdrawBusy.value=false;}}
async function saveDraft(resubmit:boolean){if(busy.value||!editingDraftId.value)return;const g=generation;busy.value=true;error.value="";try{if(file.value&&!fileId.value){fileId.value=(await uploadPrivateFileWithCapability(file.value,file.value.name)).id;if(g!==generation)return;}const payload={...(form.companyEntityId?{companyEntityId:form.companyEntityId}:{}),...(form.accountNumber.trim()?{accountNumber:form.accountNumber.trim()}:{}),bankReference:form.bankReference,direction:form.direction,amountCents:yuanTextToCentsText(form.amountYuan),occurredAt:`${form.occurredAt}T00:00:00+08:00`,...(fileId.value?{evidenceFileId:fileId.value}:{}),reason:form.reason};if(resubmit){await resubmitBankVerificationDraftWithCapability(editingDraftId.value,payload);broadcastWorkItemsMutated(auth.user?.id,`/contract-bank-verifications/${editingDraftId.value}/resubmit`);}else{await updateBankVerificationDraftWithCapability(editingDraftId.value,payload);}if(g!==generation)return;editingDraftId.value=null;show.value=false;form.accountNumber="";await load();emit("changed");}catch(c){if(g===generation)error.value=formatUnknownApiError(c,resubmit?"重新提交银行核验失败":"保存银行核验草稿失败");}finally{if(g===generation)busy.value=false;}}
async function resubmitDirect(row:BankVerificationData["rows"][number]){if(busy.value)return;busy.value=true;error.value="";try{await resubmitBankVerificationDraftWithCapability(row.id,{});broadcastWorkItemsMutated(auth.user?.id,`/contract-bank-verifications/${row.id}/resubmit`);await load();emit("changed");}catch(c){error.value=formatUnknownApiError(c,"重新提交银行核验失败");}finally{busy.value=false;}}
async function abandonDraft(row:BankVerificationData["rows"][number]){if(busy.value)return;busy.value=true;error.value="";try{await abandonBankVerificationDraftWithCapability(row.id,{});await load();emit("changed");}catch(c){error.value=formatUnknownApiError(c,"放弃银行核验草稿失败");}finally{busy.value=false;}}
function choose(e:Event){file.value=(e.target as HTMLInputElement).files?.[0]??null;fileId.value=undefined;}
async function save(){if(busy.value)return;if(editingDraftId.value){await saveDraft(true);return;}const g=generation,p=props.projectId;busy.value=true;error.value="";try{
 if(decision.value?.decision!=="return"){if(!file.value)throw new Error(decision.value?"请上传本人核对的开户名称及账号证明":"请上传银行交易回单");if(!fileId.value)fileId.value=(await uploadPrivateFileWithCapability(file.value,file.value.name)).id;if(g!==generation)return;}
 if(decision.value)await decideBankVerificationWithCapability(decision.value.id,{decision:decision.value.decision,holderEvidenceFileId:fileId.value,accountNumber:form.accountNumber,confirmationPassword:password.value});
 else await prepareBankVerificationWithCapability({projectId:p,companyEntityId:form.companyEntityId,accountNumber:form.accountNumber,bankReference:form.bankReference,direction:form.direction,amountCents:yuanTextToCentsText(form.amountYuan),occurredAt:`${form.occurredAt}T00:00:00+08:00`,evidenceFileId:fileId.value!,reason:form.reason,idempotencyKey:key,confirmationPassword:password.value});
 if(g!==generation)return;show.value=false;password.value="";form.accountNumber="";busy.value=false;await load();emit("changed");
 }catch(c){if(g===generation)error.value=formatUnknownApiError(c,"银行核验提交失败");}finally{if(g===generation)busy.value=false;}}
async function evidence(row:BankVerificationData["rows"][number]){try{await downloadPrivateFileByTicketWithCapability(row.evidenceFileId,{downloadReason:"独立核验银行账户和交易依据"});}catch(c){error.value=formatUnknownApiError(c,"原交易依据下载失败，请稍后重试");}}
watch(()=>props.projectId,()=>{page.value=1;show.value=false;password.value="";form.accountNumber="";busy.value=false;void load();},{immediate:true});onBeforeUnmount(()=>{generation++;password.value="";form.accountNumber="";});

async function prepareBankVerificationWithCapability(arg0: Parameters<typeof prepareBankVerification>[0]) {
  const capability = await fetchBankVerifications(props.projectId,page.value,status.value);
  const operationAllowed = capability.canPrepare;
  if (!operationAllowed) throw new Error("当前账号没有本次办理权限，请刷新台账");
  return prepareBankVerification(arg0);
}
async function withdrawBankVerificationWithCapability(arg0: Parameters<typeof withdrawBankVerification>[0], arg1?: Parameters<typeof withdrawBankVerification>[1]) {
  const capability = await fetchBankVerifications(props.projectId,page.value,status.value);
  const operationAllowed = capability.canPrepare;
  if (!operationAllowed) throw new Error("当前账号没有本次办理权限，请刷新台账");
  return withdrawBankVerification(arg0, arg1);
}
async function updateBankVerificationDraftWithCapability(arg0: Parameters<typeof updateBankVerificationDraft>[0], arg1: Parameters<typeof updateBankVerificationDraft>[1]) {
  const capability = await fetchBankVerifications(props.projectId,page.value,status.value);
  const operationAllowed = capability.canPrepare;
  if (!operationAllowed) throw new Error("当前账号没有本次办理权限，请刷新台账");
  return updateBankVerificationDraft(arg0, arg1);
}
async function resubmitBankVerificationDraftWithCapability(arg0: Parameters<typeof resubmitBankVerificationDraft>[0], arg1?: Parameters<typeof resubmitBankVerificationDraft>[1]) {
  const capability = await fetchBankVerifications(props.projectId,page.value,status.value);
  const operationAllowed = capability.canPrepare;
  if (!operationAllowed) throw new Error("当前账号没有本次办理权限，请刷新台账");
  return resubmitBankVerificationDraft(arg0, arg1);
}
async function abandonBankVerificationDraftWithCapability(arg0: Parameters<typeof abandonBankVerificationDraft>[0], arg1?: Parameters<typeof abandonBankVerificationDraft>[1]) {
  const capability = await fetchBankVerifications(props.projectId,page.value,status.value);
  const operationAllowed = capability.canPrepare;
  if (!operationAllowed) throw new Error("当前账号没有本次办理权限，请刷新台账");
  return abandonBankVerificationDraft(arg0, arg1);
}
async function decideBankVerificationWithCapability(arg0: Parameters<typeof decideBankVerification>[0], arg1: Parameters<typeof decideBankVerification>[1]) {
  const capability = await fetchBankVerifications(props.projectId,page.value,status.value);
  const operationAllowed = capability.canReview;
  if (!operationAllowed) throw new Error("当前账号没有本次办理权限，请刷新台账");
  return decideBankVerification(arg0, arg1);
}
async function uploadPrivateFileWithCapability(arg0: Parameters<typeof uploadPrivateFile>[0], arg1: Parameters<typeof uploadPrivateFile>[1]) {
  const capability = await fetchBankVerifications(props.projectId,page.value,status.value);
  const operationAllowed = capability.canPrepare;
  if (!operationAllowed) throw new Error("当前账号没有本次办理权限，请刷新台账");
  return uploadPrivateFile(arg0, arg1);
}
async function downloadPrivateFileByTicketWithCapability(arg0: Parameters<typeof downloadPrivateFileByTicket>[0], arg1: Parameters<typeof downloadPrivateFileByTicket>[1]) {
  const capability = await fetchBankVerifications(props.projectId,page.value,status.value);
  const operationAllowed = capability.canReadEvidence;
  if (!operationAllowed) throw new Error("当前账号没有本次办理权限，请刷新台账");
  return downloadPrivateFileByTicket(arg0, arg1);
}
</script>
<template>
  <section
    id="银行流水核验"
    class="bank-verification-panel"
    aria-label="银行流水核验"
  >
    <h3>银行流水核验</h3>
    <p>财务经办提交银行回单，独立公司财务负责人核对账户开户名称、账号和交易后确认。核验不改变现金余额，办理实际收付时仅能认领一次。</p>
    <t-alert
      v-if="error"
      theme="error"
      :message="error"
    />
    <div class="bank-verification-panel__toolbar">
      <t-button
        v-if="data?.canPrepare"
        variant="outline"
        @click="start()"
      >
        提交银行流水核验
      </t-button>
      <t-select
        v-model="status"
        class="bank-verification-panel__status-select"
        :options="[{value:'pending_confirm',label:'待核验'},{value:'draft',label:'草稿'},{value:'confirmed',label:'已核验'},{value:'returned',label:'已退回'},{value:'abandoned',label:'已放弃'},{value:'all',label:'全部状态'}]"
        aria-label="核验状态"
        @change="page=1;load()"
      />
    </div>
    <t-pagination
      v-if="data"
      v-model="page"
      :total="data.total??0"
      :page-size="50"
      :show-page-size="false"
      @current-change="load"
    />
    <article
      v-for="r in data?.rows??[]"
      :key="r.id"
      class="bank-verification-panel__row"
    >
      <p>{{ r.companyName }} · 账号尾号 {{ r.accountLast4 }} · {{ r.direction==='inflow'?'到账':'出款' }} {{ centsTextToYuanText(r.amountCents) }} 元 · {{ new Date(r.occurredAt).toLocaleDateString('zh-CN',{timeZone:'Asia/Shanghai'}) }} · {{ statusLabels[r.status] ?? r.status }}</p>
      <p>银行交易流水号：{{ r.bankReference }} · {{ r.reason }}</p>
      <div
        v-if="r.canConfirm || r.canWithdraw || (r.status==='draft' && (r.canEditDraft || r.canResubmit || r.canAbandon))"
        class="bank-verification-panel__row-actions"
      >
        <template v-if="r.canConfirm">
          <t-button
            variant="text"
            @click="evidence(r)"
          >
            查看原银行回单
          </t-button>
          <t-button @click="start({id:r.id,decision:'confirm'})">
            核验账户及流水
          </t-button>
          <t-button
            variant="outline"
            @click="start({id:r.id,decision:'return'})"
          >
            退回重填
          </t-button>
        </template>
        <t-button
          v-if="r.canWithdraw"
          variant="outline"
          theme="warning"
          :disabled="busy"
          @click="openWithdraw(r)"
        >
          撤回申请
        </t-button>
        <template v-if="r.status==='draft' && (r.canEditDraft || r.canResubmit || r.canAbandon)">
          <t-button
            v-if="r.canEditDraft"
            variant="outline"
            :disabled="busy"
            @click="startEditDraft(r)"
          >
            编辑草稿
          </t-button>
          <t-button
            v-if="r.canResubmit"
            theme="primary"
            :disabled="busy"
            @click="resubmitDirect(r)"
          >
            重新提交
          </t-button>
          <t-popconfirm
            v-if="r.canAbandon"
            content="确认放弃该银行流水核验草稿？放弃后将保留历史且不可再提交。"
            :confirm-btn="{ content: '确认放弃', theme: 'danger' }"
            cancel-btn="取消"
            @confirm="abandonDraft(r)"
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
        v-if="auth.user?.id && data?.canReview && r.canConfirm && r.status === 'pending_confirm'"
        :key="`${auth.user.id}:${r.id}`"
        domain="contract-bank-verifications"
        :business-id="r.id"
      />
      <ApprovalDocumentDownload
        business-type="contract_bank_verification"
        :business-id="r.id"
        :refresh-key="r.status"
      />
    </article>
    <JgFullscreenActionPage
      v-model:visible="show"
      title="银行账户与交易核验"
      back-label="返回银行核验"
      :busy="busy"
    >
      <section class="jg-surface-panel bank-verification-action-panel">
        <t-alert
          v-if="error"
          theme="error"
          :message="error"
        />
        <t-form label-align="top">
        <template v-if="!decision">
          <t-form-item label="真实开户公司">
            <t-select
              v-model="form.companyEntityId"
              :options="data?.companies??[]"
            />
          </t-form-item>
          <t-form-item :label="editingDraftId ? '完整银行账号（留空则沿用原账号）' : '回单上的完整银行账号（仅保存摘要和尾号）'">
            <t-input
              v-model="form.accountNumber"
              autocomplete="off"
            />
          </t-form-item>
          <t-form-item label="银行交易流水号">
            <t-input v-model="form.bankReference" />
          </t-form-item>
          <t-form-item label="方向">
            <t-select
              v-model="form.direction"
              :options="[{value:'outflow',label:'出款'},{value:'inflow',label:'到账'}]"
            />
          </t-form-item>
          <t-form-item label="实际金额（元）">
            <t-input v-model="form.amountYuan" />
          </t-form-item>
          <t-form-item label="银行发生日期">
            <t-date-picker v-model="form.occurredAt" />
          </t-form-item>
          <t-form-item label="核验说明">
            <t-textarea v-model="form.reason" />
          </t-form-item>
        </template>
        <t-form-item
          v-if="decision?.decision==='confirm'"
          label="请按独立账户证明重新输入完整银行账号"
        >
          <t-input
            v-model="form.accountNumber"
            autocomplete="off"
          />
        </t-form-item>
        <t-form-item
          v-if="decision?.decision!=='return'"
          :label="decision?'本人核对的开户名称和账号证明（与原回单核对一致）':'银行交易回单'"
        >
          <span class="jg-file-trigger">
            <!-- ui-rules-ignore: native-file-input; private bank evidence picker. -->
            <input
              ref="bankFileInput"
              type="file"
              hidden
              accept=".pdf,.png,.jpg,.jpeg"
              aria-label="上传银行核验依据"
              :disabled="busy"
              @change="choose"
            >
            <t-button
              variant="outline"
              size="small"
              :disabled="busy"
              @click="bankFileInput?.click()"
            >
              选择银行核验依据
            </t-button>
            <span v-if="file" class="jg-file-trigger__hint">{{ file.name }}</span>
          </span>
        </t-form-item>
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
        <div class="bank-verification-form-actions">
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
            {{ decision ? '提交核验决定' : editingDraftId ? '保存并重新提交核验' : '提交独立核验' }}
          </t-button>
        </div>
        </t-form>
      </section>
    </JgFullscreenActionPage>
    <ApprovalWithdrawDialog
      v-model:visible="withdrawVisible"
      title="确认撤回银行流水核验"
      :facts="withdrawFacts"
      extra-hint="撤回后将释放该笔银行流水号占用并转为草稿，可修改后重新提交或放弃。"
      :loading="withdrawBusy"
      :error="withdrawError"
      @confirm="confirmWithdraw"
    />
  </section>
</template>

<style scoped>
.bank-verification-panel {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
  min-width: 0;
}
.bank-verification-panel__toolbar,
.bank-verification-panel__row-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
  min-width: 0;
}
.bank-verification-panel__toolbar :deep(.t-select__wrap) {
  flex: 0 1 200px;
  min-width: 160px;
}
.bank-verification-panel__row {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-xs);
  padding: var(--jg-space-md);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
  overflow-wrap: anywhere;
}
.bank-verification-action-panel {
  padding: var(--jg-space-xl);
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-md);
}
.bank-verification-form-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}
@media (max-width: 767px) {
  .bank-verification-panel__toolbar :deep(.t-select__wrap) {
    flex: 1 1 100%;
    min-width: 0;
  }
  .bank-verification-action-panel {
    padding: var(--jg-space-md);
  }
}
</style>
