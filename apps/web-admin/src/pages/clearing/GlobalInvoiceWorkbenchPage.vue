<script setup lang="ts">
import BusinessPageHeader from "../../components/BusinessPageHeader.vue";
import YuanMoneyInput from "../../components/YuanMoneyInput.vue";
import { centsTextToYuanText } from "../../lib/money";
import { computed, onMounted, reactive, ref } from "vue";
import { MessagePlugin, type UploadFile } from "tdesign-vue-next";
import {
  allocateGlobalInvoice,
  createGlobalInvoice,
  createRedGlobalInvoice,
  createReissueGlobalInvoice,
  fetchGlobalInvoiceCapabilities,
  fetchGlobalInvoiceEvidenceRepairImpacts,
  fetchGlobalInvoices,
  resolveGlobalInvoiceEvidenceRepairImpact,
  reverseGlobalInvoiceAllocation,
  voidGlobalInvoice
} from "../../api/global-invoice.api";
import { fetchClearingCapabilities, fetchClearingCases, type ClearingCaseReadModel } from "../../api/clearing.api";
import { fetchActiveCompanyEntities } from "../../api/company-entity.api";
import { uploadPrivateFile } from "../../api/core-flow-read.api";
import { formatUnknownApiError } from "../../api/error-message";
import { clearingCategoryLabel } from "./clearing-entry-definitions";

const submitting = ref(false);
const message = ref("");
const globalInvoiceCapabilities = ref({ create: false, correct: false });
const clearingCapabilities = ref<{ availableActions: string[] }>({ availableActions: [] });
const invoiceFiles = ref<UploadFile[]>([]);
const companyOptions = ref<Array<{ label: string; value: string }>>([]);
const globalInvoices = ref<Awaited<ReturnType<typeof fetchGlobalInvoices>>>([]);
const evidenceRepairImpacts = ref<Awaited<ReturnType<typeof fetchGlobalInvoiceEvidenceRepairImpacts>>>([]);
const clearingCases = ref<ClearingCaseReadModel[]>([]);
type SensitiveAction = "void" | "red" | "reissue" | "reverse" | "repair";
const confirmDialogVisible = ref(false);
const pendingSensitiveAction = ref<SensitiveAction | null>(null);
const invoiceForm = reactive({
  invoiceType: "vat_special", invoiceIdentityKind: "traditional", owningCompanyEntityId: "", direction: "inbound",
  sellerTaxId: "", buyerTaxId: "", invoiceCode: "", invoiceNumber: "",
  externalIdentifier: "", voucherType: "",
  issueDate: "", sellerName: "", buyerName: "", totalAmountCents: "",
  taxExclusiveAmountCents: "", taxAmountCents: "", taxRateSnapshot: "", fileId: ""
});
const allocationForm = reactive({ invoiceRecordId: "", clearingCaseId: "", clearingEventVersionId: "", amountCents: "", structuredReasonCode: "" });
const lifecycleForm = reactive({ invoiceRecordId: "", linkedInvoiceRecordId: "", reasonCode: "", blueAllocationId: "", amountCents: "" });
const reversalForm = reactive({ allocationId: "", amountCents: "", structuredReasonCode: "" });
const repairForm = reactive({ impactId: "", replacementInvoiceRecordId: "", reasonCode: "" });

function idempotencyKey() { return crypto.randomUUID(); }
function invoiceLabel(invoice: (typeof globalInvoices.value)[number]) {
  const identifier = invoice.invoiceNumber || invoice.externalIdentifier || "未显示编号";
  return `${invoice.sellerName} · ${identifier} · ${invoice.issueDate} · ${centsTextToYuanText(invoice.totalAmountCents)} 元`;
}
const invoiceOptions = computed(() => globalInvoices.value.map((invoice) => ({ label: invoiceLabel(invoice), value: invoice.id })));
const clearingCaseOptions = computed(() => clearingCases.value.map((item) => ({ label: `${item.governedSubjectKey} · ${clearingCategoryLabel(item.category)} · ${item.status}`, value: item.id })));
const clearingVersionOptions = computed(() => {
  const clearingCase = clearingCases.value.find((item) => item.id === allocationForm.clearingCaseId);
  return (clearingCase?.events ?? []).flatMap((event) => event.versions)
    .filter((version) => Boolean(version.confirmation))
    .map((version) => ({ label: `第 ${version.versionNo} 版 · ${centsTextToYuanText(version.amountCents)} 元 · ${version.evidenceLevel} 级证据`, value: version.id }));
});
const allocationOptions = computed(() => globalInvoices.value.flatMap((invoice) => invoice.allocations.filter((allocation) => !allocation.reversesAllocationId).map((allocation) => ({ label: `${invoiceLabel(invoice)} · 已分配 ${centsTextToYuanText(allocation.amountCents)} 元`, value: allocation.id }))));
const replacementInvoiceOptions = computed(() => globalInvoices.value.filter((invoice) => invoice.status === "active" && ["global_clearing_invoice", "global_clearing_invoice_reissue"].includes(invoice.sourceBusinessType)).map((invoice) => ({ label: invoiceLabel(invoice), value: invoice.id })));
const evidenceRepairImpactOptions = computed(() => evidenceRepairImpacts.value.filter((impact) => !impact.resolution).map((impact) => ({ label: `${impact.invalidatedInvoice?.sellerName ?? "原发票"} · ${impact.invalidatedInvoice?.invoiceNumber ?? impact.invalidatedInvoice?.externalIdentifier ?? "未显示编号"} · 待修复 ${centsTextToYuanText(impact.invalidatedAmountCents)} 元`, value: impact.id })));
const unresolvedImpactCount = computed(() => evidenceRepairImpacts.value.filter((impact) => !impact.resolution).length);
const resolvedImpactCount = computed(() => evidenceRepairImpacts.value.filter((impact) => Boolean(impact.resolution)).length);
const selectedAllocationInvoice = computed(() => globalInvoices.value.find((invoice) => invoice.id === allocationForm.invoiceRecordId));
const selectedLifecycleInvoice = computed(() => globalInvoices.value.find((invoice) => invoice.id === lifecycleForm.invoiceRecordId));
const selectedLinkedInvoice = computed(() => globalInvoices.value.find((invoice) => invoice.id === lifecycleForm.linkedInvoiceRecordId));
const selectedReversalInvoice = computed(() => {
  const allocation = globalInvoices.value.flatMap((invoice) => invoice.allocations).find((item) => item.id === reversalForm.allocationId);
  return globalInvoices.value.find((invoice) => invoice.id === allocation?.invoiceRecordId);
});
const selectedRepairImpact = computed(() => evidenceRepairImpacts.value.find((impact) => impact.id === repairForm.impactId));
const selectedReplacementInvoice = computed(() => globalInvoices.value.find((invoice) => invoice.id === repairForm.replacementInvoiceRecordId));
const confirmationTitle = computed(() => ({ void: "确认追加发票作废事实", red: "确认追加红字发票", reissue: "确认追加重开发票", reverse: "确认追加反向清分分配", repair: "确认解决发票证据待修复事项" }[pendingSensitiveAction.value ?? "void"]));
const confirmationMessage = computed(() => ({ void: "作废只追加失效事实，不会删除原发票或既有清分事实。", red: "红字将逐笔占用所选蓝字分配的剩余可反向额度。", reissue: "重开会追加一张新发票事实，原发票与完整时间链保持不变。", reverse: "反向分配只追加逆向事实，不会改写原清分分配。", repair: "解决动作只追加证据修复记录；部分解决不会清除其他待修复事项。" }[pendingSensitiveAction.value ?? "void"]));
function requiredSelection<T>(value: T | undefined | null, messageText: string): T { if (!value) throw new Error(messageText); return value; }
async function invoicePayload(expectedRevision: number) {
  const file = invoiceFiles.value[0]?.raw;
  if (!(file instanceof File)) throw new Error("请先选择发票附件");
  const uploaded = await uploadInvoiceFileWithCapability(file, file.name);
  return { ...invoiceForm, fileId: uploaded.id, expectedRevision, idempotencyKey: idempotencyKey() };
}
async function uploadInvoiceFileWithCapability(file: File, fileName: string) {
  const capability = await fetchGlobalInvoiceCapabilities();
  const operationAllowed = capability.create;
  if (!operationAllowed) throw new Error("当前账号无权上传全局发票附件");
  return uploadPrivateFile(file, fileName);
}
async function refreshSelections() {
  const [companies, invoices, cases, impacts] = await Promise.all([fetchActiveCompanyEntities(), fetchGlobalInvoices(), fetchClearingCases(), fetchGlobalInvoiceEvidenceRepairImpacts()]);
  companyOptions.value = companies.map((company) => ({ label: company.name, value: company.id }));
  globalInvoices.value = invoices;
  clearingCases.value = cases;
  evidenceRepairImpacts.value = impacts;
}
async function submit(label: string, work: () => Promise<{ id: string }>) {
  submitting.value = true;
  message.value = "";
  try {
    await work();
    await refreshSelections();
    message.value = `${label}已追加，可在下方业务选择中继续处理。`;
    await MessagePlugin.success(message.value);
  } catch (error) {
    const detail = formatUnknownApiError(error, `${label}失败`);
    if (detail.includes("发票版本已变化")) {
      await refreshSelections().catch(() => undefined);
      message.value = "发票版本已变化，请刷新后重试";
    } else {
      message.value = detail;
    }
    await MessagePlugin.error(message.value);
  } finally { submitting.value = false; }
}
function create() { return submit("全局发票", async () => createGlobalInvoiceWithCapability(await invoicePayload(0))); }
function allocate() {
  const selected = requiredSelection(selectedAllocationInvoice.value, "请选择需要分配的全局发票");
  return submit("清分发票分配", () => allocateGlobalInvoiceWithCapability({ ...allocationForm, structuredReasonCode: allocationForm.structuredReasonCode || undefined, expectedRevision: selected.revision, idempotencyKey: idempotencyKey() }));
}
function requestSensitiveAction(action: SensitiveAction) {
  pendingSensitiveAction.value = action;
  confirmDialogVisible.value = true;
}
async function confirmSensitiveAction() {
  const action = pendingSensitiveAction.value;
  if (!action) return;
  confirmDialogVisible.value = false;
  pendingSensitiveAction.value = null;
  if (action === "void") await performVoidInvoice();
  if (action === "red") await performRedInvoice();
  if (action === "reissue") await performReissueInvoice();
  if (action === "reverse") await performReverseAllocation();
  if (action === "repair") await performEvidenceRepair();
}
function performVoidInvoice() {
  const selected = requiredSelection(selectedLifecycleInvoice.value, "请选择需要作废的全局发票");
  return submit("发票作废事实", () => voidGlobalInvoiceWithCapability(selected.id, { reasonCode: lifecycleForm.reasonCode, expectedRevision: selected.revision, idempotencyKey: idempotencyKey(), confirmVoid: true }));
}
function performRedInvoice() {
  const selected = requiredSelection(selectedLinkedInvoice.value, "请选择对应蓝字发票");
  return submit("红字发票", async () => createRedGlobalInvoiceWithCapability({ ...(await invoicePayload(selected.revision)), blueInvoiceRecordId: selected.id, reasonCode: lifecycleForm.reasonCode, confirmRed: true, blueAllocationReferences: [{ blueInvoiceAllocationId: lifecycleForm.blueAllocationId, amountCents: lifecycleForm.amountCents }] }));
}
function performReissueInvoice() {
  const selected = requiredSelection(selectedLinkedInvoice.value, "请选择需要重开的原发票");
  return submit("重开发票", async () => createReissueGlobalInvoiceWithCapability({ ...(await invoicePayload(selected.revision)), originalInvoiceRecordId: selected.id, reasonCode: lifecycleForm.reasonCode, confirmReissue: true }));
}
function performReverseAllocation() {
  const selected = requiredSelection(selectedReversalInvoice.value, "请选择需要反向的清分发票分配");
  return submit("反向清分分配", () => reverseGlobalInvoiceAllocationWithCapability(reversalForm.allocationId, {
    amountCents: reversalForm.amountCents,
    structuredReasonCode: reversalForm.structuredReasonCode,
    expectedRevision: selected.revision,
    idempotencyKey: idempotencyKey(),
    confirmReversal: true
  }));
}
async function performEvidenceRepair() {
  const selected = requiredSelection(selectedRepairImpact.value, "请选择待修复事项");
  const replacement = requiredSelection(selectedReplacementInvoice.value, "请选择替代蓝字或重开发票");
  const invalidatedInvoice = requiredSelection(selected.invalidatedInvoice, "原发票状态不完整，请刷新后重试");
  const globalCapability = await fetchGlobalInvoiceCapabilities();
  if (!globalCapability.correct) throw new Error("当前账号无权解决发票证据待修复事项");
  return submit("发票证据修复", () => resolveGlobalInvoiceEvidenceRepairImpactWithCapability(selected.id, {
    replacementInvoiceRecordId: replacement.id,
    replacementFileId: replacement.fileId,
    reasonCode: repairForm.reasonCode,
    expectedRevision: invalidatedInvoice.revision,
    idempotencyKey: idempotencyKey(),
    confirmRepair: true
  }));
}
async function createGlobalInvoiceWithCapability(body: Parameters<typeof createGlobalInvoice>[0]) {
  const capability = await fetchGlobalInvoiceCapabilities();
  const operationAllowed = capability.create;
  if (!operationAllowed) throw new Error("当前账号无权登记全局发票");
  return await createGlobalInvoice(body);
}
async function voidGlobalInvoiceWithCapability(invoiceRecordId: string, body: Parameters<typeof voidGlobalInvoice>[1]) {
  const capability = await fetchGlobalInvoiceCapabilities();
  const operationAllowed = capability.correct;
  if (!operationAllowed) throw new Error("当前账号无权追加发票作废");
  return await voidGlobalInvoice(invoiceRecordId, body);
}
async function createRedGlobalInvoiceWithCapability(body: Parameters<typeof createRedGlobalInvoice>[0]) {
  const capability = await fetchGlobalInvoiceCapabilities();
  const operationAllowed = capability.correct;
  if (!operationAllowed) throw new Error("当前账号无权追加红字发票");
  return await createRedGlobalInvoice(body);
}
async function createReissueGlobalInvoiceWithCapability(body: Parameters<typeof createReissueGlobalInvoice>[0]) {
  const capability = await fetchGlobalInvoiceCapabilities();
  const operationAllowed = capability.correct;
  if (!operationAllowed) throw new Error("当前账号无权重开发票");
  return await createReissueGlobalInvoice(body);
}
async function allocateGlobalInvoiceWithCapability(body: Parameters<typeof allocateGlobalInvoice>[0]) {
  const capability = await fetchClearingCapabilities();
  const operationAllowed = capability.availableActions.includes("clearing.confirm");
  if (!operationAllowed) throw new Error("当前账号无权追加清分分配");
  return allocateGlobalInvoice(body);
}
async function reverseGlobalInvoiceAllocationWithCapability(allocationId: string, body: Parameters<typeof reverseGlobalInvoiceAllocation>[1]) {
  const capability = await fetchClearingCapabilities();
  const operationAllowed = capability.availableActions.includes("clearing.confirm");
  if (!operationAllowed) throw new Error("当前账号无权反向清分分配");
  return reverseGlobalInvoiceAllocation(allocationId, body);
}
async function resolveGlobalInvoiceEvidenceRepairImpactWithCapability(impactId: string, body: Parameters<typeof resolveGlobalInvoiceEvidenceRepairImpact>[1]) {
  const capability = await fetchClearingCapabilities();
  const operationAllowed = capability.availableActions.includes("clearing.confirm");
  if (!operationAllowed) throw new Error("当前账号无权解决发票证据待修复事项");
  return await resolveGlobalInvoiceEvidenceRepairImpact(impactId, body);
}
onMounted(async () => {
  try {
    const [global, clearing] = await Promise.all([fetchGlobalInvoiceCapabilities(), fetchClearingCapabilities()]);
    globalInvoiceCapabilities.value = global;
    clearingCapabilities.value = clearing;
    await refreshSelections();
  } catch (error) {
    message.value = formatUnknownApiError(error, "加载操作权限失败");
  }
});
</script>

<template>
  <section class="global-invoice-workbench jg-responsive-flow">
    <BusinessPageHeader title="全局发票与清分分配" />
    <t-alert
      theme="info"
      message="发票头独立登记。项目、清分事项和版本记录在追加的分配事实中，后续更正保留原记录。"
    />
    <t-alert
      theme="info"
      title="证据与经济事实隔离"
      message="登记或分配发票不会自动生成成本、应付或资金影响。金额差异必须填写结构化原因，并由服务端校验 B 级双人确认。"
    />
    <p v-if="message" class="result-message" role="status">{{ message }}</p>
    <t-card title="登记全局发票" class="panel">
      <t-form label-align="top" @submit="create">
        <div class="form-grid">
          <label class="form-field">
            <span>发票类型</span>
            <t-select v-model="invoiceForm.invoiceType" :options="[{label:'增值税专用发票',value:'vat_special'},{label:'增值税普通发票',value:'vat_general'},{label:'其他受控凭证',value:'other'}]" />
          </label>
          <label class="form-field">
            <span>法定身份类型</span>
            <t-select v-model="invoiceForm.invoiceIdentityKind" :options="[{label:'传统发票（代码+号码）',value:'traditional'},{label:'数电票（20位号码）',value:'digital'},{label:'其他受控凭证',value:'other'}]" />
          </label>
          <label class="form-field">
            <span>方向</span>
            <t-select v-model="invoiceForm.direction" :options="[{label:'进项',value:'inbound'},{label:'销项',value:'outbound'}]" />
          </label>
          <label class="form-field">
            <span>我方公司主体</span>
            <t-select v-model="invoiceForm.owningCompanyEntityId" :options="companyOptions" filterable />
          </label>
          <label class="form-field">
            <span>开票日期（YYYY-MM-DD）</span>
            <t-input v-model="invoiceForm.issueDate" />
          </label>
          <label class="form-field">
            <span>销售方名称</span>
            <t-input v-model="invoiceForm.sellerName" />
          </label>
          <label class="form-field">
            <span>销售方税号</span>
            <t-input v-model="invoiceForm.sellerTaxId" />
          </label>
          <label class="form-field">
            <span>购买方名称</span>
            <t-input v-model="invoiceForm.buyerName" />
          </label>
          <label class="form-field">
            <span>购买方税号</span>
            <t-input v-model="invoiceForm.buyerTaxId" />
          </label>
          <label class="form-field">
            <span>发票代码</span>
            <t-input v-model="invoiceForm.invoiceCode" />
          </label>
          <label class="form-field">
            <span>发票号码</span>
            <t-input v-model="invoiceForm.invoiceNumber" />
          </label>
          <label class="form-field">
            <span>外部凭证编号（保留前导零）</span>
            <t-input v-model="invoiceForm.externalIdentifier" />
          </label>
          <label v-if="invoiceForm.invoiceIdentityKind === 'other'" class="form-field">
            <span>受控凭证类型</span>
            <t-input v-model="invoiceForm.voucherType" />
          </label>
          <label class="form-field">
            <span>不含税金额（元）</span>
            <YuanMoneyInput v-model="invoiceForm.taxExclusiveAmountCents" />
          </label>
          <label class="form-field">
            <span>税额（元）</span>
            <YuanMoneyInput v-model="invoiceForm.taxAmountCents" />
          </label>
          <label class="form-field">
            <span>价税合计（元）</span>
            <YuanMoneyInput v-model="invoiceForm.totalAmountCents" />
          </label>
          <label class="form-field">
            <span>票面税率快照（固定六位小数）</span>
            <t-input v-model="invoiceForm.taxRateSnapshot" placeholder="例如 13.000000" />
          </label>
          <div class="form-field form-grid__attachment">
            <span>发票附件</span>
            <t-upload
              v-model="invoiceFiles"
              theme="file-flow"
              :auto-upload="false"
              :multiple="false"
              accept=".pdf,.jpg,.jpeg,.png"
            />
          </div>
            </div>
        <t-button theme="primary" type="submit" :loading="submitting" :disabled="!globalInvoiceCapabilities.create">追加全局发票</t-button>
      </t-form>
    </t-card>
    <t-card title="绑定清分版本" class="panel">
      <t-form label-align="top" @submit="allocate">
        <div class="form-grid">
          <label class="form-field">
            <span>全局发票</span>
            <t-select v-model="allocationForm.invoiceRecordId" :options="invoiceOptions" filterable />
          </label>
          <label class="form-field">
            <span>清分事项</span>
            <t-select v-model="allocationForm.clearingCaseId" :options="clearingCaseOptions" filterable @change="allocationForm.clearingEventVersionId = ''" />
          </label>
          <label class="form-field">
            <span>已确认清分版本</span>
            <t-select v-model="allocationForm.clearingEventVersionId" :options="clearingVersionOptions" />
          </label>
          <label class="form-field">
            <span>分配金额（元）</span>
            <YuanMoneyInput v-model="allocationForm.amountCents" />
          </label>
          <label class="form-field">
            <span>金额差异结构化原因（有差异时必填）</span>
            <t-input v-model="allocationForm.structuredReasonCode" />
          </label>
        </div>
        <t-button theme="primary" type="submit" :loading="submitting" :disabled="!clearingCapabilities.availableActions.includes('clearing.confirm')">追加清分分配</t-button>
      </t-form>
    </t-card>
    <t-card title="反向清分分配" class="panel">
      <t-form label-align="top">
        <div class="form-grid">
          <label class="form-field">
            <span>原清分分配</span>
            <t-select v-model="reversalForm.allocationId" :options="allocationOptions" filterable />
          </label>
          <label class="form-field">
            <span>反向金额（元）</span>
            <YuanMoneyInput v-model="reversalForm.amountCents" />
          </label>
          <label class="form-field">
            <span>结构化更正原因</span>
            <t-input v-model="reversalForm.structuredReasonCode" />
          </label>
        </div>
        <t-button variant="outline" theme="danger" type="button" :loading="submitting" :disabled="!clearingCapabilities.availableActions.includes('clearing.confirm')" @click="requestSensitiveAction('reverse')">追加反向分配</t-button>
      </t-form>
    </t-card>
    <t-card title="追加作废、红字或重开" class="panel">
      <t-form label-align="top">
        <div class="form-grid">
          <label class="form-field">
            <span>作废目标发票</span>
            <t-select v-model="lifecycleForm.invoiceRecordId" :options="invoiceOptions" filterable />
          </label>
          <label class="form-field">
            <span>蓝字/原发票</span>
            <t-select v-model="lifecycleForm.linkedInvoiceRecordId" :options="invoiceOptions" filterable />
          </label>
          <label class="form-field">
            <span>结构化原因</span>
            <t-input v-model="lifecycleForm.reasonCode" />
          </label>
          <label class="form-field">
            <span>蓝字分配（红字必填）</span>
            <t-select v-model="lifecycleForm.blueAllocationId" :options="allocationOptions" filterable />
          </label>
          <label class="form-field">
            <span>红字引用金额（元）</span>
            <YuanMoneyInput v-model="lifecycleForm.amountCents" />
          </label>
        </div>
        <div class="actions">
          <t-button type="button" variant="outline" theme="danger" :loading="submitting" :disabled="!globalInvoiceCapabilities.correct" @click="requestSensitiveAction('void')">追加作废</t-button>
          <t-button type="button" variant="outline" :loading="submitting" :disabled="!globalInvoiceCapabilities.correct" @click="requestSensitiveAction('red')">追加红字</t-button>
          <t-button type="button" variant="outline" :loading="submitting" :disabled="!globalInvoiceCapabilities.correct" @click="requestSensitiveAction('reissue')">追加重开</t-button>
        </div>
      </t-form>
    </t-card>
    <t-card title="发票证据待修复" class="panel">
      <section class="status-strip" aria-label="发票证据修复状态">
        <t-tag theme="warning">待修复 {{ unresolvedImpactCount }} 项</t-tag>
        <t-tag theme="success">已解决 {{ resolvedImpactCount }} 项</t-tag>
        <span>部分解决不会清除其他待修复事项。</span>
      </section>
      <t-alert theme="warning" message="用有效、同公司且同方向、已绑定附件的蓝字或重开发票逐项修复。修复记录关联原清分事项和确认版本。" />
      <t-form class="repair-form" label-align="top">
        <div class="form-grid">
          <label class="form-field">
            <span>待修复事项</span>
            <t-select v-model="repairForm.impactId" :options="evidenceRepairImpactOptions" filterable />
          </label>
          <label class="form-field">
            <span>替代蓝字或重开发票</span>
            <t-select v-model="repairForm.replacementInvoiceRecordId" :options="replacementInvoiceOptions" filterable />
          </label>
          <label class="form-field">
            <span>证据修复原因</span>
            <t-input v-model="repairForm.reasonCode" />
          </label>
        </div>
        <t-button type="button" theme="primary" :loading="submitting" :disabled="!globalInvoiceCapabilities.correct || !clearingCapabilities.availableActions.includes('clearing.confirm')" @click="requestSensitiveAction('repair')">解决所选待修复事项</t-button>
      </t-form>
      <t-empty v-if="evidenceRepairImpacts.length === 0" description="暂无发票证据待修复记录" />
    </t-card>
    <t-dialog
      v-model:visible="confirmDialogVisible"
      :header="confirmationTitle"
      :confirm-btn="{ content: '确认追加', loading: submitting, theme: 'danger' }"
      cancel-btn="返回检查"
      @confirm="confirmSensitiveAction"
    >
      <t-alert theme="warning" title="请再次核对" :message="confirmationMessage" />
    </t-dialog>
  </section>
</template>

<style scoped>
.global-invoice-workbench {
  display: grid;
  gap: var(--jg-space-lg);
  max-width: var(--jg-layout-detail-max-width);
}
.panel { min-width: 0; }
.form-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--jg-space-md);
  margin-bottom: var(--jg-space-md);
}
.form-field {
  display: grid;
  align-content: start;
  gap: var(--jg-space-xs);
  min-width: 0;
}
.form-grid__attachment { grid-column: 1 / -1; }
.actions,
.status-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}
.status-strip {
  margin-bottom: var(--jg-space-md);
  color: var(--jg-color-text-secondary);
}
.repair-form { margin-top: var(--jg-space-md); }
.result-message { margin: 0; overflow-wrap: anywhere; }

@container jg-page (max-width: 840px) {
  .form-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@container jg-page (max-width: 620px) {
  .form-grid { grid-template-columns: minmax(0, 1fr); }
}
</style>
