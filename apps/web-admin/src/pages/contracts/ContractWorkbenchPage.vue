<template>
  <main
    ref="workbenchRoot"
    class="contract-workbench jg-responsive-workspace"
    aria-label="合同工作台"
  >
    <header class="workbench-header">
      <div class="workbench-title">
        <t-button
          variant="text"
          size="small"
          @click="router.push('/合同工作台')"
        >
          ← 返回合同工作台
        </t-button>
        <h1>{{ workbenchHeadingTitle }}</h1>
        <t-tag
          v-if="!isUnavailableEditTarget"
          class="jg-mono-code"
          variant="light"
          theme="primary"
        >
          {{ form.contractNo || "保存后自动编号" }}
        </t-tag>
        <t-tag
          v-if="!isUnavailableEditTarget"
          variant="light"
          :theme="previousStatus || !editable ? 'warning' : 'default'"
        >
          {{ statusLabel }}
        </t-tag>
        <p
          v-if="!isUnavailableEditTarget"
          class="workbench-subtitle"
        >
          新建合同（送审）· 适用于尚未签章的表内合同，在线成文并经审批、用章与归档后生效。
        </p>
      </div>
      <div
        v-if="editable"
        class="workbench-actions"
      >
        <SimpleContractDraftActions
          v-if="snapshot && id"
          :key="id"
          :contract-id="snapshot.contract.id"
          :version-id="id"
          :contract-name="snapshot.contract.name"
          :disabled="Boolean(operation)"
          @busy="draftActionBusy = $event"
          @completed="router.push({ path: '/合同工作台', query: { tab: 'my_drafts' } })"
        />
        <span
          v-if="savedAt"
          class="save-time"
          role="status"
        >保存于 {{ dateFormat.format(new Date(savedAt)) }}</span>
        <div class="workbench-actions__desktop-btns">
          <t-button
            variant="outline"
            :disabled="!canSave || writeBusy"
            :loading="operation === 'save'"
            @click="saveDraft"
          >
            保存草稿
          </t-button>
          <t-button
            v-if="step === 1"
            theme="primary"
            :disabled="!canSave || writeBusy"
            :loading="operation === 'generate'"
            @click="advanceToBody"
          >
            保存并生成正文
          </t-button>
          <t-button
            v-else-if="step === 2"
            theme="primary"
            :disabled="writeBusy"
            @click="showStep(3)"
          >
            前往提交审批
          </t-button>
          <t-button
            v-else
            theme="primary"
            :disabled="!submitReady || writeBusy"
            :loading="operation === 'submit'"
            @click="submitStep?.requestSubmit()"
          >
            发起合同审批
          </t-button>
        </div>
      </div>
      <nav
        v-if="editable"
        aria-label="合同办理步骤"
        class="workbench-steps jg-workspace-scroll"
      >
        <t-button
          v-for="item in steps"
          :key="item.value"
          :theme="step === item.value ? 'primary' : 'default'"
          :variant="step === item.value ? 'base' : 'text'"
          :aria-current="step === item.value ? 'step' : undefined"
          @click="showStep(item.value)"
        >
          <span class="step-number">{{ item.value }}</span>{{ item.label }}
        </t-button>
      </nav>
    </header>

    <t-alert
      v-if="error"
      theme="error"
      :message="error"
      role="alert"
    >
      <template
        v-if="!editable && !snapshot && !fallbackContractDetail"
        #operation
      >
        <t-button
          variant="text"
          @click="load"
        >
          重试
        </t-button>
      </template>
    </t-alert>
    <t-alert
      v-if="projectError && editable"
      theme="warning"
      :message="projectError"
    >
      <template #operation>
        <t-button
          variant="text"
          @click="loadProjects"
        >
          重试读取项目
        </t-button>
      </template>
    </t-alert>
    <t-loading
      v-if="loading"
      :delay="200"
      text="正在读取合同资料"
    />
    <template v-else-if="editable">
      <t-alert
        v-if="previousStatus"
        theme="warning"
        :message="`此合同此前已${previousStatus === 'rejected' ? '退回' : '撤回'}，原有资料已保留。修改后可重新发起审批。`"
      />

      <div
        v-show="step === 1"
        class="workbench-step"
      >
        <SimpleContractStep1Form
          v-model:form="form"
          v-model:bill="notionBill"
          :project-id="projectId"
          :projects="projects"
          :party-a-options="partyAOptions"
          :original-contract="originalContractInfo"
          :version-id="id"
          :project-locked="Boolean(route.query.originalContractId || originalContractInfo || (snapshot && (snapshot.version.changeType !== 'original' || (snapshot.version.versionNo ?? 1) > 1)))"
          :contract-type-locked="Boolean(route.query.originalContractId)"
          mode="new_contract"
          :files="qualificationFiles"
          :pending="pendingQualifications"
          :disabled="writeBusy"
          @scope-change="changeCreationScope"
          @import-bill="requestImport"
          @export-bill="exportBill"
          @upload="queueFiles('qualification', $event)"
          @remove="removeFile"
        />
        <div class="bottom-actions">
          <t-button
            variant="outline"
            :disabled="!canSave || writeBusy"
            :loading="operation === 'save'"
            @click="saveDraft"
          >
            保存草稿
          </t-button>
          <t-button
            theme="primary"
            :disabled="!canSave || writeBusy"
            :loading="operation === 'generate'"
            @click="advanceToBody"
          >
            保存并前往第 2 步：生成正文 →
          </t-button>
        </div>
      </div>

      <SimpleContractStep2Body
        v-if="bodyMounted || step === 2"
        v-show="step === 2"
        :key="id"
        :version-id="id"
        :form-revision="snapshot?.version.draftRevision ?? 0"
        :stale="bodyStale"
        :can-save="canSave"
        :disabled="writeBusy"
        :prepare-form="saveDraft"
        @dirty-change="wordDirty = $event"
        @saved="bodySaved"
        @keep-body="keepBody"
        @generate-initial="advanceToBody"
        @next="showStep(3)"
      />

      <t-alert
        v-if="step === 3 && form.contractTypeKey !== 'change_supplement' && form.amountNature === 'uncapped'"
        theme="warning"
        title="无固定总价敞口合同送审提示"
        message="本合同为无固定总价敞口合同，不计入项目固定下游合同总额数值；请审批人重点核对单价及后续实际结算规模。"
      />
      <SimpleContractStep3Submit
        v-if="step === 3"
        ref="submitStep"
        :version-id="id"
        :has-core="hasCore"
        :has-saved-body="hasSavedBody"
        :scans="counterpartyScans"
        :qualifications="qualificationFiles"
        :pending="pendingScans"
        :disabled="writeBusy"
        :submitting="operation === 'submit'"
        @go-step="showStep"
        @upload="queueFiles('counterparty_scan', $event)"
        @remove="removeFile"
        @submit="submit"
      />
      <JgMobileStickyActionBar
        :visible="editable"
        :summary-label="mobileStickySummary"
        secondary-label="保存草稿"
        secondary-theme="default"
        :secondary-disabled="!canSave || writeBusy"
        :secondary-loading="operation === 'save'"
        :primary-label="mobilePrimaryActionLabel"
        :primary-disabled="mobilePrimaryActionDisabled"
        :primary-loading="mobilePrimaryActionLoading"
        aria-label="合同草稿移动端操作栏"
        @secondary="saveDraft"
        @primary="handleMobilePrimaryAction"
      />
    </template>
    <t-alert
      v-else-if="fallbackContractDetail"
      theme="info"
      :title="fallbackContractDetail.isEffective ? '该合同已生效，无需在草稿工作台编辑' : '当前合同无法在草稿工作台编辑'"
      :message="fallbackContractDetail.isEffective
        ? `「${fallbackContractDetail.title}」已生效并进入合同台账，请前往合同详情页查看正文、结算与付款进度。`
        : `「${fallbackContractDetail.title}」当前状态不可在草稿工作台编辑，请前往合同详情页查看当前办理进度。`"
    >
      <template #operation>
        <t-button
          theme="primary"
          variant="outline"
          size="small"
          @click="router.push(`/合同管理/${encodeURIComponent(fallbackContractDetail.id)}`)"
        >
          打开合同详情
        </t-button>
      </template>
    </t-alert>
    <t-alert
      v-else-if="snapshot"
      theme="info"
      :message="`当前合同状态为「${statusLabel}」，可前往合同详情查看进度和资料。`"
    >
      <template #operation>
        <t-button
          v-if="details"
          variant="text"
          theme="primary"
          @click="router.push(details)"
        >
          打开合同详情
        </t-button>
      </template>
    </t-alert>
    <t-dialog
      attach="body"
      :visible="Boolean(pendingImport)"
      header="导入合同清单"
      body="导入会替换当前清单，请确认已保留需要的内容。"
      :confirm-btn="{ content: '确认导入', theme: 'primary' }"
      @close="pendingImport = undefined"
      @confirm="confirmImport"
    />
  </main>
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useUnsavedChangesGuard } from "../../lib/unsaved-changes-guard";
import JgMobileStickyActionBar from "../../components/JgMobileStickyActionBar.vue";
import SimpleContractDraftActions from "./workbench/SimpleContractDraftActions.vue";
import SimpleContractStep1Form from "./workbench/SimpleContractStep1Form.vue";
import { useSimpleContractWorkbench } from "./workbench/use-simple-contract-workbench";

const SimpleContractStep2Body = defineAsyncComponent(() => import("./workbench/SimpleContractStep2Body.vue"));
const SimpleContractStep3Submit = defineAsyncComponent(() => import("./workbench/SimpleContractStep3Submit.vue"));

const route = useRoute();
const router = useRouter();
const {
  step, id, projectId, form, notionBill, projects, partyAOptions, snapshot, fallbackContractDetail, originalContractInfo, wordDirty, savedAt, previousStatus, loading, error, projectError,
  operation, qualificationFiles, counterpartyScans, pendingFiles, editable, canSave, hasCore, hasSavedBody,
  status, bodyStale, details, hasUnsavedChanges, load, loadProjects, changeCreationScope, saveDraft, advanceToBody, bodySaved, keepBody,
  queueFiles, removeFile, importBill, exportBill, submit
} = useSimpleContractWorkbench();

const steps = [
  { value: 1, label: "填写核心信息与清单" }, { value: 2, label: "生成和编辑正文" }, { value: 3, label: "核对并提交审批" }
];
const labels: Record<string, string> = {
  draft: "草稿", approval_rejected: "审批退回", in_approval: "审批中",
  approved_pending_seal: "待盖章", in_seal: "用印中", seal_approved_pending_archive: "待上传双签件",
  pending_archive_confirm: "待归档确认", effective: "已生效", superseded: "已替代",
  voided: "已作废", abandoned: "已放弃"
};
const dateFormat = new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "medium", timeZone: "Asia/Shanghai" });
const statusLabel = computed(() => labels[status.value] ?? "只读");
const isUnavailableEditTarget = computed(
  () =>
    Boolean(route.params.contractId) &&
    !loading.value &&
    !editable.value &&
    !snapshot.value &&
    !fallbackContractDetail.value &&
    Boolean(error.value)
);
const workbenchHeadingTitle = computed(() => {
  if (isUnavailableEditTarget.value) return "合同草稿暂不可用";
  return form.value.contractName || "新建表内合同（送审）";
});
const submitStep = ref<{ requestSubmit(): void }>();
const bodyMounted = ref(false);
const workbenchRoot = ref<HTMLElement>();
const draftActionBusy = ref(false);
const writeBusy = computed(() => Boolean(operation.value) || draftActionBusy.value);
const pendingImport = ref<File>();
const pendingQualifications = computed(() => pendingFiles.value.filter(file => file.purpose === "qualification"));
const pendingScans = computed(() => pendingFiles.value.filter(file => file.purpose === "counterparty_scan"));
const submitReady = computed(() => hasCore.value && hasSavedBody.value);
const mobileStickySummary = computed(() =>
  savedAt.value ? `保存于 ${dateFormat.format(new Date(savedAt.value))}` : `第 ${step.value} / 3 步 · ${statusLabel.value}`
);
const mobilePrimaryActionLabel = computed(() => {
  if (step.value === 1) return "保存并生成正文";
  if (step.value === 2) return "前往提交审批";
  return "发起合同审批";
});
const mobilePrimaryActionDisabled = computed(() => {
  if (step.value === 1) return !canSave.value || writeBusy.value;
  if (step.value === 2) return writeBusy.value;
  return !submitReady.value || writeBusy.value;
});
const mobilePrimaryActionLoading = computed(() => {
  if (step.value === 1) return operation.value === "generate";
  if (step.value === 3) return operation.value === "submit";
  return false;
});
function handleMobilePrimaryAction() {
  if (step.value === 1) {
    void advanceToBody();
    return;
  }
  if (step.value === 2) {
    showStep(3);
    return;
  }
  submitStep.value?.requestSubmit();
}
useUnsavedChangesGuard({
  isDirty: hasUnsavedChanges,
  message: "当前合同草稿有未保存的内容，离开后未保存的修改将丢失，确定要离开吗？"
});

watch(step, async value => {
  if (value === 2) bodyMounted.value = true;
  await nextTick();
  workbenchRoot.value?.scrollIntoView({ block: "start" });
});
watch(loading, value => { if (value) bodyMounted.value = false; });

function showStep(value: number) {
  step.value = value;
}

function requestImport(file: File) {
  if (notionBill.value.rows.length > 0 || notionBill.value.columns.some(column => !column.systemKey)) pendingImport.value = file;
  else void importBill(file);
}

function confirmImport() {
  const file = pendingImport.value;
  pendingImport.value = undefined;
  if (file) void importBill(file);
}
</script>

<style scoped>
.contract-workbench { display: grid; gap: var(--jg-space-md); max-width: var(--jg-layout-detail-max-width); margin-inline: auto; min-width: 0; }
.workbench-header { position: sticky; top: var(--jg-layout-header-height); z-index: var(--jg-z-summary-bar); display: flex; flex-wrap: wrap; align-items: center;
  justify-content: space-between; gap: var(--jg-space-md); padding: var(--jg-space-md-plus) var(--jg-space-lg);
  background: var(--jg-color-bg-panel); border: 1px solid var(--jg-color-border); border-radius: var(--jg-radius-panel); }
.workbench-title, .workbench-actions, .workbench-actions__desktop-btns, .bottom-actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--jg-space-sm); }
.workbench-title { flex: 1; min-width: 0; }
.workbench-title h1 { margin: 0; color: var(--jg-color-text-primary); font-size: var(--jg-font-size-page-title); font-weight: var(--jg-font-weight-semibold); line-height: var(--jg-line-height-title); overflow-wrap: anywhere; }
.workbench-subtitle { flex-basis: 100%; margin: 0; color: var(--jg-color-text-secondary); font-size: var(--jg-font-size-meta); line-height: var(--jg-line-height-body); }
.save-time { font-size: var(--jg-font-size-meta); color: var(--jg-color-text-tertiary); font-variant-numeric: tabular-nums; }
.workbench-steps { flex-basis: 100%; display: flex; flex-wrap: wrap; align-items: center; gap: var(--jg-space-xs);
  padding: var(--jg-space-xs); background: var(--jg-color-bg-muted); border: 1px solid var(--jg-color-border-subtle);
  border-radius: var(--jg-radius-panel); }
.workbench-steps :deep(.t-button) { border-radius: var(--jg-radius-control); font-weight: var(--jg-font-weight-medium); }
.step-number { display: inline-flex; align-items: center; justify-content: center; width: 18px; height: 18px;
  margin-inline-end: var(--jg-space-xs); border-radius: var(--jg-radius-pill); background: var(--jg-color-bg-subtle);
  color: var(--jg-color-text-secondary); font-size: var(--jg-font-size-mini); font-weight: var(--jg-font-weight-semibold);
  font-variant-numeric: tabular-nums; }
.workbench-steps :deep(.t-button--variant-base) .step-number { background: var(--jg-color-bg-brand-soft); color: var(--jg-color-brand); }
.workbench-step { display: grid; gap: var(--jg-space-md); min-width: 0; }
.bottom-actions { justify-content: flex-end; padding: var(--jg-space-md) var(--jg-space-lg);
  background: var(--jg-color-bg-panel); border: 1px solid var(--jg-color-border); border-radius: var(--jg-radius-panel); }
@media (max-width: 767px) {
  .workbench-header {
    position: static;
    top: auto;
    z-index: auto;
    gap: var(--jg-space-xs);
    padding: var(--jg-space-sm);
  }
  .workbench-title { flex-basis: 100%; }
  .workbench-title h1 { font-size: var(--jg-font-size-section-title); }
  .workbench-actions__desktop-btns,
  .bottom-actions { display: none; }
  .workbench-steps {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: var(--jg-space-xs);
    padding: var(--jg-space-xs);
  }
  .workbench-steps :deep(.t-button) {
    width: 100%;
    min-width: 0;
    height: auto;
    min-height: 44px;
    padding: var(--jg-space-xs);
    font-size: var(--jg-font-size-mini);
    line-height: 1.3;
    white-space: normal;
  }
  .workbench-steps :deep(.t-button__text) {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--jg-space-xs);
    text-align: center;
    white-space: normal;
  }
  .workbench-steps .step-number { margin-inline-end: 0; }
}
</style>
