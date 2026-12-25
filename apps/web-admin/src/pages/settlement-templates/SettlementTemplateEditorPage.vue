<template>
  <section class="template-editor-page jg-responsive-workspace">
    <JgPageHeader
      :title="isCreateMode ? '新建结算模板' : '结算模板治理'"
      :description="isCreateMode ? '填写兼容规则并上传 XLSX 源文件。' : detail?.template.name"
    >
      <template #actions>
        <t-button
          variant="outline"
          @click="router.push('/结算模板工作台')"
        >
          返回结算模板工作台
        </t-button>
      </template>
    </JgPageHeader>

    <t-alert
      v-if="message"
      :theme="messageTone"
      :message="message"
    />

    <t-card
      title="模板与版本"
      :bordered="true"
    >
      <div
        v-if="!isCreateMode"
        class="version-picker"
      >
        <t-select
          v-model="selectedVersionId"
          label="当前版本"
          :options="versionOptions"
          :disabled="Boolean(busyAction)"
          @change="selectVersion"
        />
        <t-tag
          v-if="currentVersion"
          variant="light"
        >
          {{ currentVersion.status === "draft" ? `草稿修订 R${currentVersion.draftRevision}` : settlementTemplateStatusLabel(currentVersion.status) }}
        </t-tag>
      </div>
      <BusinessEntryForm
        v-if="editorDefinition"
        :key="currentVersion ? `${currentVersion.id}:${currentVersion.draftRevision}:${currentVersion.status}` : 'create'"
        v-model="entryDraft"
        :definition="editorDefinition"
        :readonly="Boolean(busyAction) || (!isCreateMode && !governance.canSave)"
      />

      <div class="source-row">
        <t-upload
          v-model="sourceFiles"
          theme="file-input"
          accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          :auto-upload="false"
          :before-upload="validateSourceUpload"
          :max="1"
          :disabled="Boolean(busyAction) || (!isCreateMode && !governance.canSave)"
          placeholder="仅支持 .xlsx 模板源文件"
          @change="handleSourceFilesChange"
        />
        <t-button
          v-if="isCreateMode"
          theme="primary"
          :loading="busyAction === 'save'"
          :disabled="!definition || Boolean(busyAction)"
          @click="createTemplate"
        >
          创建草稿
        </t-button>
        <t-button
          v-else-if="governance.canSave"
          theme="primary"
          :loading="busyAction === 'save'"
          :disabled="!definition || Boolean(busyAction)"
          @click="saveDraft"
        >
          保存新修订
        </t-button>
      </div>
      <t-alert
        theme="info"
        message="固定规则：工作表“本期结算明细”、普通清单不允许负数、必须包含证据说明列和经办人/审核人签字区。"
        class="rule-alert"
      />
    </t-card>

    <t-card
      v-if="currentVersion"
      title="检查与脱敏预览"
      :bordered="true"
    >
      <t-alert
        v-if="!governance.inspectionCurrent || !governance.previewCurrent"
        theme="warning"
        message="当前修订尚未完成有效检查和 XLSX/PDF 脱敏预览，不能提交发布。"
        class="governance-alert"
      />
      <div class="inspection-layout jg-workspace-scroll">
        <div class="inspection-card">
          <div class="section-head">
            <h3>模板检查</h3>
            <t-button
              variant="outline"
              :disabled="!governance.canInspect || isDirty || Boolean(busyAction)"
              :loading="busyAction === 'inspect'"
              @click="inspectCurrent"
            >
              执行检查
            </t-button>
          </div>
          <div
            v-if="currentVersion.inspectionReport"
            class="report-groups"
          >
            <div>
              <span>阻断项</span>
              <ul v-if="currentVersion.inspectionReport.blockingErrors.length">
                <li
                  v-for="item in currentVersion.inspectionReport.blockingErrors"
                  :key="item"
                >
                  {{ item }}
                </li>
              </ul>
              <strong
                v-else
                class="success-copy"
              >未发现阻断项</strong>
            </div>
            <div v-if="currentVersion.inspectionReport.warnings.length">
              <span>提醒</span>
              <ul>
                <li
                  v-for="item in currentVersion.inspectionReport.warnings"
                  :key="item"
                >
                  {{ item }}
                </li>
              </ul>
            </div>
          </div>
          <span
            v-else
            class="muted"
          >尚未检查当前修订。</span>
        </div>

        <div class="inspection-card">
          <div class="section-head">
            <h3>固定脱敏样张</h3>
            <t-button
              variant="outline"
              :disabled="!governance.canPreview || isDirty || Boolean(busyAction)"
              :loading="busyAction === 'preview'"
              @click="generatePreview"
            >
              生成 XLSX/PDF
            </t-button>
          </div>
          <span>{{ previewStatus }}</span>
          <t-space break-line>
            <t-button
              variant="outline"
              :disabled="!canDownloadPreview"
              :loading="busyAction === 'download-xlsx'"
              @click="downloadPreview('xlsx')"
            >
              下载 XLSX 样张
            </t-button>
            <t-button
              variant="outline"
              :disabled="!canDownloadPreview"
              :loading="busyAction === 'download-pdf'"
              @click="downloadPreview('pdf')"
            >
              下载 PDF 样张
            </t-button>
          </t-space>
        </div>
      </div>
    </t-card>

    <t-card
      v-if="currentVersion"
      title="版本动作"
      :bordered="true"
    >
      <BusinessDraftAction
        v-if="currentVersion.availableActions?.some(action => action.enabled)"
        class="version-lifecycle-action"
        :actions="currentVersion.availableActions ?? []"
        :blocked-reasons="currentVersion.blockedReasons ?? []"
        :subject="versionActionSubject"
        :execute="discardCurrentVersion"
        @completed="handleDiscardCompleted"
      />
      <div class="publication-row">
        <t-input
          v-model="publicationSummary"
          label="发布说明"
          :disabled="!governance.canPublish"
          placeholder="发布时必须说明本版本变化"
        />
        <t-space break-line>
          <t-button
            v-if="governance.canSubmit"
            :loading="busyAction === 'submit'"
            :disabled="isDirty"
            @click="submitCurrent"
          >
            提交发布
          </t-button>
          <t-button
            v-if="governance.canPublish"
            theme="primary"
            :disabled="!publicationSummary.trim()"
            @click="openConfirmation('publish')"
          >
            发布版本
          </t-button>
          <t-button
            v-if="governance.canStop"
            theme="danger"
            variant="outline"
            @click="openConfirmation('stop')"
          >
            停用版本
          </t-button>
          <t-button
            v-if="governance.canClone"
            theme="primary"
            :loading="busyAction === 'clone'"
            @click="cloneCurrent"
          >
            复制为新草稿
          </t-button>
        </t-space>
      </div>
    </t-card>

    <t-card
      v-if="currentVersion?.submissionEntrySnapshot"
      title="提交时的模板内容"
    >
      <p>兼容范围留空表示兼容全部；规则未显式填写表示沿用系统规则。</p>
      <BusinessEntryReadonlySnapshot :submitted-record="currentVersion.submissionEntrySnapshot" />
    </t-card>
    <t-card
      v-if="currentVersion?.publicationEntrySnapshot"
      title="发布时的模板内容"
    >
      <p>兼容范围未列明时适用于全部；未单独配置的安全检查仍按默认规则执行。</p>
      <BusinessEntryReadonlySnapshot
        :submitted-record="currentVersion.publicationEntrySnapshot"
        snapshot-stage-label="发布"
      />
    </t-card>
    <t-dialog
      attach="body"
      v-model:visible="confirmVisible"
      :header="confirmAction === 'publish' ? '确认发布结算模板' : '确认停用结算模板'"
      :confirm-btn="{ theme: confirmAction === 'stop' ? 'danger' : 'primary', loading: Boolean(busyAction) }"
      @confirm="confirmGovernanceAction"
    >
      {{ confirmAction === "publish"
        ? "发布后该版本将进入结算工作台推荐范围，请确认检查、样张和发布说明均已复核。"
        : "停用后新建结算将不再推荐该版本，已有结算仍保留版本追溯。" }}
    </t-dialog>
    <SensitiveActionDialog
      v-model="leaveDialogVisible"
      title="放弃未保存的结算模板修改？"
      description="继续后会丢弃尚未保存的兼容规则、源文件和当前页面填写内容。"
      confirm-text="放弃并离开"
      confirm-theme="danger"
      @confirm="resolveLeaveDecision(true)"
      @cancel="resolveLeaveDecision(false)"
    />
  </section>
</template>

<script setup lang="ts">
import type { BusinessEntryDraftPayload, BusinessEntrySceneDefinition } from "@jiangkong/shared-domain";
import { formatUnknownApiError } from "../../api/error-message";
import { formatBeijingDateTime } from "../../lib/date-display";
import JgPageHeader from "../../components/JgPageHeader.vue";
import BusinessEntryForm from "../../components/BusinessEntryForm.vue";
import BusinessEntryReadonlySnapshot from "../../components/BusinessEntryReadonlySnapshot.vue";
import type { UploadFile } from "tdesign-vue-next";
import { computed, onMounted, reactive, ref, shallowRef } from "vue";
import { useRoute, useRouter } from "vue-router";
import { uploadPrivateFile } from "../../api/core-flow-read.api";
import {
  fetchTemplateWorkbenchCapability,
  fetchTemplateVersionCapability,
  cloneSettlementTemplateVersion,
  createSettlementTemplate,
  discardSettlementTemplateVersion,
  downloadSettlementTemplatePreview,
  generateSettlementTemplatePreview,
  getSettlementTemplate,
  inspectSettlementTemplateVersion,
  publishSettlementTemplateVersion,
  stopSettlementTemplateVersion,
  submitSettlementTemplateVersion,
  updateSettlementTemplateVersion,
  type SettlementTemplateDetailReadModel,
  type SettlementTemplateVersionReadModel
} from "../../api/settlement-template-workbench.api";
import BusinessDraftAction, {
  type BusinessDraftActionRequest
} from "../../components/BusinessDraftAction.vue";
import SensitiveActionDialog from "../../components/SensitiveActionDialog.vue";
import { useUnsavedChangesGuard } from "../../lib/use-unsaved-changes-guard";
import {
  isValidSettlementTemplateXlsx,
  SETTLEMENT_TEMPLATE_XLSX_ERROR,
  settlementTemplateFixedRules,
  settlementTemplateGovernance,
  settlementTemplateStatusLabel
} from "./settlement-template.state";

const route = useRoute();
const router = useRouter();
const detail = ref<SettlementTemplateDetailReadModel | null>(null);
const selectedVersionId = ref("");
const sourceFiles = ref<UploadFile[]>([]);
const busyAction = ref("");
const message = ref("");
const messageTone = ref<"success" | "error">("success");
const publicationSummary = ref("");
const confirmVisible = ref(false);
const confirmAction = ref<"publish" | "stop">("publish");
const editorBaseline = ref("");
const lastValidVersionId = ref("");
const leaveDialogVisible = ref(false);
const allowNavigation = ref(false);
let resolvePendingLeave: ((decision: boolean) => void) | null = null;
const form = reactive({
  name: "",
  code: "",
  compatibleContractTypeKeys: [] as string[],
  compatibleAmountRoles: [] as string[],
  compatiblePricingModes: [] as string[],
  requiredColumns: [] as string[],
  evidenceRequiredColumns: ["证据说明"] as string[]
});

const definition = shallowRef<BusinessEntrySceneDefinition | null>(null);
const capability = shallowRef<{ availableActions: string[] } | null>(null);
const editorDefinition = computed(() => definition.value ? {
  ...definition.value,
  fields: definition.value.fields.filter(field => !["sourceFileName", "requirePrintArea", "rejectNegativeOrdinaryRows", "requireAdjustmentReason", "rejectFormula", "rejectMergedDataCells"].includes(field.key))
    .map(field => ({ ...field, readOnly: !isCreateMode.value && ["name", "code"].includes(field.key) }))
} : null);
const entryDraft = computed<BusinessEntryDraftPayload>({
  get: () => ({ sceneKey: "settlement_template_version", definitionVersion: definition.value?.version,
    values: { name: form.name, code: form.code, ...payloadCompatibility(), requiredColumns: form.requiredColumns, evidenceRequiredColumns: form.evidenceRequiredColumns } }),
  set: draft => {
    form.name = String(draft.values.name ?? ""); form.code = String(draft.values.code ?? "");
    for (const key of ["compatibleContractTypeKeys", "compatibleAmountRoles", "compatiblePricingModes", "requiredColumns", "evidenceRequiredColumns"] as const) {
      const value = draft.values[key];
      form[key] = Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
    }
  }
});
let uploadedSource: { file: File; id: string } | null = null;

function revision(version: SettlementTemplateVersionReadModel) {
  if (!definition.value) throw new Error("请等待模板填写规则加载完成");
  return { expectedRevision: version.draftRevision, definitionVersion: definition.value.version };
}

function ruleUpdates(version?: SettlementTemplateVersionReadModel) {
  const changed = (current: string[], original: unknown) => JSON.stringify(current) !== JSON.stringify(Array.isArray(original) ? original : []);
  return {
    ...(!version || changed(form.requiredColumns, version.columnSchema.requiredColumns)
      ? { columnSchema: { ...(version?.columnSchema ?? settlementTemplateFixedRules.columnSchema), requiredColumns: [...form.requiredColumns] } } : {}),
    ...(!version || changed(form.evidenceRequiredColumns, version.evidenceRules.requiredColumns)
      ? { evidenceRules: { ...(version?.evidenceRules ?? {}), requiredColumns: [...form.evidenceRequiredColumns] } } : {})
  };
}



const isCreateMode = computed(() => !route.params.templateId);
const versions = computed(() => detail.value?.versions ?? []);
const currentVersion = computed(
  () => versions.value.find((version) => version.id === selectedVersionId.value) ?? null
);
const versionOptions = computed(() =>
  versions.value.map((version) => ({
    label: `V${version.versionNo} · ${settlementTemplateStatusLabel(version.status)}`,
    value: version.id
  }))
);
const governance = computed(() => {
  const actions = currentVersion.value?.workbenchActions ?? [];
  return { ...settlementTemplateGovernance(currentVersion.value ?? undefined),
    canSave: actions.includes("save_draft"), canInspect: actions.includes("inspect"), canPreview: actions.includes("preview"),
    canSubmit: actions.includes("submit"), canPublish: actions.includes("publish"), canStop: actions.includes("stop"), canClone: actions.includes("clone") };
});
const previewStatus = computed(() => {
  const preview = currentVersion.value?.latestPreview;
  if (!preview) return "尚未生成当前修订样张。";
  if (preview.status === "succeeded" && governance.value.previewCurrent) return "当前修订样张已生成。";
  const labels = {
    queued: "等待生成",
    processing: "生成中",
    succeeded: "样张已过期",
    failed: "生成失败",
    stale: "样张已过期"
  } as const;
  return labels[preview.status];
});
const canDownloadPreview = computed(
  () => governance.value.previewCurrent
);
const versionActionSubject = computed(() => ({
  businessCode: detail.value?.template.code ?? "—",
  name: `${detail.value?.template.name ?? "结算模板"} V${currentVersion.value?.versionNo ?? "—"}`,
  lastSavedAt: formatDateTime(currentVersion.value?.updatedAt),
  impactScope: "仅废弃当前从未提交的草稿版本；已发布版本和正式结算引用不受影响。"
}));
const isDirty = computed(() => Boolean(editorBaseline.value) && editorSnapshot() !== editorBaseline.value);
const leaveGuard = useUnsavedChangesGuard({
  isDirty: () => isDirty.value && !allowNavigation.value,
  confirmLeave: () => new Promise<boolean>((resolve) => {
    resolvePendingLeave?.(false);
    resolvePendingLeave = resolve;
    leaveDialogVisible.value = true;
  })
});

function editorSnapshot() {
  return JSON.stringify({
    name: form.name,
    code: form.code,
    compatibility: payloadCompatibility(),
    rules: { requiredColumns: form.requiredColumns, evidenceRequiredColumns: form.evidenceRequiredColumns },
    sourceFiles: sourceFiles.value.map((file) => file.name),
    publicationSummary: governance.value.canPublish ? publicationSummary.value : ""
  });
}

function syncEditorBaseline() {
  editorBaseline.value = editorSnapshot();
  lastValidVersionId.value = selectedVersionId.value;
}

function resolveLeaveDecision(decision: boolean) {
  leaveDialogVisible.value = false;
  const resolve = resolvePendingLeave;
  resolvePendingLeave = null;
  resolve?.(decision);
}

async function selectVersion() {
  if (!(await leaveGuard.requestClose())) {
    selectedVersionId.value = lastValidVersionId.value;
    return;
  }
  syncVersionForm();
  syncEditorBaseline();
}

function selectedFile() {
  const raw = sourceFiles.value[0]?.raw;
  return raw instanceof File ? raw : null;
}

function validateSourceUpload(file: UploadFile) {
  if (!isValidSettlementTemplateXlsx(file)) {
    showError(SETTLEMENT_TEMPLATE_XLSX_ERROR);
    return false;
  }
  if (messageTone.value === "error" && message.value === SETTLEMENT_TEMPLATE_XLSX_ERROR) {
    message.value = "";
  }
  return true;
}

function handleSourceFilesChange(files: UploadFile[]) {
  if (!files.length) return;
  const invalid = files.find((file) => !isValidSettlementTemplateXlsx(file));
  if (invalid) {
    sourceFiles.value = [];
    showError(SETTLEMENT_TEMPLATE_XLSX_ERROR);
  } else if (messageTone.value === "error" && message.value === SETTLEMENT_TEMPLATE_XLSX_ERROR) {
    message.value = "";
  }
}

function payloadCompatibility() {
  return {
    compatibleContractTypeKeys: [...form.compatibleContractTypeKeys],
    compatibleAmountRoles: [...form.compatibleAmountRoles],
    compatiblePricingModes: [...form.compatiblePricingModes]
  };
}

function syncVersionForm() {
  const version = currentVersion.value;
  if (!version) return;
  form.compatibleContractTypeKeys = [...version.compatibleContractTypeKeys];
  form.compatibleAmountRoles = [...version.compatibleAmountRoles];
  form.compatiblePricingModes = [...version.compatiblePricingModes];
  sourceFiles.value = [];
  uploadedSource = null;
  form.requiredColumns = Array.isArray(version.columnSchema.requiredColumns) ? [...version.columnSchema.requiredColumns] as string[] : [];
  form.evidenceRequiredColumns = Array.isArray(version.evidenceRules.requiredColumns) ? [...version.evidenceRules.requiredColumns] as string[] : [];
  publicationSummary.value = version.changeSummary ?? "";
}

async function createTemplateWithCapability(body: Parameters<typeof createSettlementTemplate>[0]) {
  const actionCapability = await fetchTemplateWorkbenchCapability();
  const operationAllowed = actionCapability.availableActions.includes("create_template");
  if (!operationAllowed) throw new Error("当前不允许该操作，请刷新后重试");
  return createSettlementTemplate(body);
}

async function createTemplateWithSourceCapability(file: File, body: Omit<Parameters<typeof createSettlementTemplate>[0], "xlsxFileId">) {
  const actionCapability = await fetchTemplateWorkbenchCapability();
  const operationAllowed = actionCapability.availableActions.includes("create_template");
  if (!operationAllowed) throw new Error("当前不允许该操作，请刷新后重试");
  const uploaded = await uploadPrivateFile(file, file.name);
  uploadedSource = { file, id: uploaded.id };
  return createSettlementTemplate({ ...body, xlsxFileId: uploaded.id });
}

async function saveTemplateWithCapability(versionId: string, body: Parameters<typeof updateSettlementTemplateVersion>[1]) {
  const actionCapability = await fetchTemplateVersionCapability(versionId);
  const operationAllowed = actionCapability.workbenchActions.includes("save_draft");
  if (!operationAllowed) throw new Error("当前不允许该操作，请刷新后重试");
  return updateSettlementTemplateVersion(versionId, body);
}

async function saveTemplateWithSourceCapability(versionId: string, file: File, body: Parameters<typeof updateSettlementTemplateVersion>[1]) {
  const actionCapability = await fetchTemplateVersionCapability(versionId);
  const operationAllowed = actionCapability.workbenchActions.includes("save_draft");
  if (!operationAllowed) throw new Error("当前不允许该操作，请刷新后重试");
  const uploaded = await uploadPrivateFile(file, file.name);
  uploadedSource = { file, id: uploaded.id };
  return updateSettlementTemplateVersion(versionId, { ...body, xlsxFileId: uploaded.id });
}

async function inspectTemplateWithCapability(versionId: Parameters<typeof inspectSettlementTemplateVersion>[0], revisionInput: Parameters<typeof inspectSettlementTemplateVersion>[1]) {
  const actionCapability = await fetchTemplateVersionCapability(versionId);
  const operationAllowed = actionCapability.workbenchActions.includes("inspect");
  if (!operationAllowed) throw new Error("当前不允许该操作，请刷新后重试");
  return inspectSettlementTemplateVersion(versionId, revisionInput);
}

async function previewTemplateWithCapability(versionId: Parameters<typeof generateSettlementTemplatePreview>[0], revisionInput: Parameters<typeof generateSettlementTemplatePreview>[1]) {
  const actionCapability = await fetchTemplateVersionCapability(versionId);
  const operationAllowed = actionCapability.workbenchActions.includes("preview");
  if (!operationAllowed) throw new Error("当前不允许该操作，请刷新后重试");
  return generateSettlementTemplatePreview(versionId, revisionInput);
}

async function submitTemplateWithCapability(versionId: Parameters<typeof submitSettlementTemplateVersion>[0], revisionInput: Parameters<typeof submitSettlementTemplateVersion>[1]) {
  const actionCapability = await fetchTemplateVersionCapability(versionId);
  const operationAllowed = actionCapability.workbenchActions.includes("submit");
  if (!operationAllowed) throw new Error("当前不允许该操作，请刷新后重试");
  return submitSettlementTemplateVersion(versionId, revisionInput);
}

async function publishTemplateWithCapability(versionId: Parameters<typeof publishSettlementTemplateVersion>[0], changeSummary: Parameters<typeof publishSettlementTemplateVersion>[1], revisionInput: Parameters<typeof publishSettlementTemplateVersion>[2]) {
  const actionCapability = await fetchTemplateVersionCapability(versionId);
  const operationAllowed = actionCapability.workbenchActions.includes("publish");
  if (!operationAllowed) throw new Error("当前不允许该操作，请刷新后重试");
  return publishSettlementTemplateVersion(versionId, changeSummary, revisionInput);
}

async function stopTemplateWithCapability(versionId: Parameters<typeof stopSettlementTemplateVersion>[0]) {
  const actionCapability = await fetchTemplateVersionCapability(versionId);
  const operationAllowed = actionCapability.workbenchActions.includes("stop");
  if (!operationAllowed) throw new Error("当前不允许该操作，请刷新后重试");
  return stopSettlementTemplateVersion(versionId);
}

async function cloneTemplateWithCapability(versionId: Parameters<typeof cloneSettlementTemplateVersion>[0]) {
  const actionCapability = await fetchTemplateVersionCapability(versionId);
  const operationAllowed = actionCapability.workbenchActions.includes("clone");
  if (!operationAllowed) throw new Error("当前不允许该操作，请刷新后重试");
  return cloneSettlementTemplateVersion(versionId);
}

async function downloadTemplateWithCapability(
  versionId: Parameters<typeof downloadSettlementTemplatePreview>[0],
  format: Parameters<typeof downloadSettlementTemplatePreview>[1],
  reason?: Parameters<typeof downloadSettlementTemplatePreview>[2]
) {
  const actionCapability = await fetchTemplateVersionCapability(versionId);
  const operationAllowed = actionCapability.workbenchActions.includes("download_preview");
  if (!operationAllowed) throw new Error("当前不允许该操作，请刷新后重试");
  return downloadSettlementTemplatePreview(versionId, format, reason);
}

async function discardTemplateWithCapability(versionId: Parameters<typeof discardSettlementTemplateVersion>[0], body: Parameters<typeof discardSettlementTemplateVersion>[1]) {
  const actionCapability = await fetchTemplateVersionCapability(versionId);
  const operationAllowed = actionCapability.availableActions.some(action => action.key === "discard_version" && action.enabled);
  if (!operationAllowed) throw new Error("当前不允许该操作，请刷新后重试");
  return discardSettlementTemplateVersion(versionId, body);
}





async function createTemplate() {
  if (busyAction.value || !definition.value || !capability.value?.availableActions.includes("create_template")) return;
  const file = selectedFile();
  if (!form.name.trim() || !form.code.trim()) return showError("请填写模板名称和编码。");
  if (!file) return showError("请选择 XLSX 模板源文件。");
  if (!isValidSettlementTemplateXlsx(file)) return showError(SETTLEMENT_TEMPLATE_XLSX_ERROR);
  busyAction.value = "save";
  try {
    const body = {
      name: form.name.trim(),
      code: form.code.trim(),
      definitionVersion: definition.value.version,
      ...payloadCompatibility(),
      ...settlementTemplateFixedRules,
      ...ruleUpdates()
    };
    const created = uploadedSource && uploadedSource.file === file
      ? await createTemplateWithCapability({ ...body, xlsxFileId: uploadedSource.id })
      : await createTemplateWithSourceCapability(file, body);
    allowNavigation.value = true;
    await router.replace(`/结算模板工作台/${encodeURIComponent(created.template.id)}`);
    allowNavigation.value = false;
    await loadDetail(created.version.id);
    showSuccess("结算模板草稿已创建。");
  } catch (error) {
    showError(formatUnknownApiError(error, "创建结算模板失败。"));
  } finally {
    allowNavigation.value = false;
    busyAction.value = "";
  }
}

async function saveDraft() {
  const version = currentVersion.value;
  if (!version || busyAction.value || !version.workbenchActions?.includes("save_draft")) return;
  const pendingFile = selectedFile();
  if (pendingFile && !isValidSettlementTemplateXlsx(pendingFile)) {
    return showError(SETTLEMENT_TEMPLATE_XLSX_ERROR);
  }
  busyAction.value = "save";
  try {
    const file = selectedFile();
    const body = {
      ...revision(version),
      ...ruleUpdates(version),
      ...payloadCompatibility()
    };
    if (file && (!uploadedSource || uploadedSource.file !== file)) {
      await saveTemplateWithSourceCapability(version.id, file, body);
    } else {
      await saveTemplateWithCapability(version.id, { ...body, ...(file && uploadedSource ? { xlsxFileId: uploadedSource.id } : {}) });
    }
    await loadDetail(version.id);
    showSuccess("草稿新修订已保存，旧检查和旧样张已失效。");
  } catch (error) {
    showError(formatUnknownApiError(error, "保存结算模板失败。"));
  } finally {
    busyAction.value = "";
  }
}

async function inspectCurrent() {
  const version = currentVersion.value;
  if (isDirty.value) return showError("请先保存当前修改，再执行检查。");
  if (!version || busyAction.value || !version.workbenchActions?.includes("inspect")) return;
  busyAction.value = "inspect";
  try {
    await inspectTemplateWithCapability(version.id, revision(version));
    await loadDetail(version.id);
    showSuccess("当前修订检查完成。");
  } catch (error) {
    showError(formatUnknownApiError(error, "检查结算模板失败。"));
  } finally {
    busyAction.value = "";
  }
}

async function generatePreview() {
  const version = currentVersion.value;
  if (isDirty.value) return showError("请先保存当前修改，再生成预览。");
  if (!version || busyAction.value || !version.workbenchActions?.includes("preview")) return;
  busyAction.value = "preview";
  try {
    await previewTemplateWithCapability(version.id, revision(version));
    await loadDetail(version.id);
    showSuccess("当前修订的 XLSX/PDF 脱敏样张已生成。");
  } catch (error) {
    showError(formatUnknownApiError(error, "生成脱敏样张失败。"));
  } finally {
    busyAction.value = "";
  }
}

async function downloadPreview(format: "xlsx" | "pdf") {
  const version = currentVersion.value;
  if (!version || !canDownloadPreview.value || busyAction.value || !version.workbenchActions?.includes("download_preview")) return;
  busyAction.value = `download-${format}`;
  try {
    await downloadTemplateWithCapability(version.id, format);
    showSuccess(`${format.toUpperCase()} 脱敏样张已下载。`);
  } catch (error) {
    showError(formatUnknownApiError(error, "下载脱敏样张失败。"));
  } finally {
    busyAction.value = "";
  }
}

async function submitCurrent() {
  const version = currentVersion.value;
  if (isDirty.value) return showError("请先保存当前修改，再提交发布。");
  if (!version || busyAction.value || !version.workbenchActions?.includes("submit")) return;
  busyAction.value = "submit";
  try {
    await submitTemplateWithCapability(version.id, revision(version));
    await loadDetail(version.id);
    showSuccess("版本已提交发布。");
  } catch (error) {
    showError(formatUnknownApiError(error, "结算模板版本操作失败。"));
  } finally {
    busyAction.value = "";
  }
}

async function publishCurrent() {
  const version = currentVersion.value;
  if (!version || busyAction.value || !version.workbenchActions?.includes("publish")) return;
  busyAction.value = "publish";
  try {
    await publishTemplateWithCapability(version.id, publicationSummary.value.trim(), revision(version));
    await loadDetail(version.id);
    showSuccess("版本已发布。");
  } catch (error) {
    showError(formatUnknownApiError(error, "结算模板版本操作失败。"));
  } finally {
    busyAction.value = "";
    confirmVisible.value = false;
  }
}

async function stopCurrent() {
  const version = currentVersion.value;
  if (!version || busyAction.value || !version.workbenchActions?.includes("stop")) return;
  busyAction.value = "stop";
  try {
    await stopTemplateWithCapability(version.id);
    await loadDetail(version.id);
    showSuccess("版本已停用。");
  } catch (error) {
    showError(formatUnknownApiError(error, "结算模板版本操作失败。"));
  } finally {
    busyAction.value = "";
    confirmVisible.value = false;
  }
}

async function cloneCurrent() {
  const version = currentVersion.value;
  if (!version || busyAction.value || !version.workbenchActions?.includes("clone")) return;
  busyAction.value = "clone";
  try {
    const cloned = await cloneTemplateWithCapability(version.id);
    await loadDetail(cloned.id);
    showSuccess("已复制为新的结算模板草稿。");
  } catch (error) {
    showError(formatUnknownApiError(error, "结算模板版本操作失败。"));
  } finally {
    busyAction.value = "";
  }
}

async function discardCurrentVersion(request: BusinessDraftActionRequest) {
  const version = currentVersion.value;
  if (!version || request.action !== "discard_version") {
    throw new Error("当前结算模板版本不支持该操作，请刷新后重试");
  }
  await discardTemplateWithCapability(version.id, {
    reason: request.reason,
    expectedRevision: version.draftRevision
  });
  await loadDetail(version.id);
}

function handleDiscardCompleted() {
  showSuccess("草稿版本已废弃，已提交、发布和引用记录均未改变。");
}

function openConfirmation(action: "publish" | "stop") {
  confirmAction.value = action;
  confirmVisible.value = true;
}

function confirmGovernanceAction() {
  if (confirmAction.value === "publish") void publishCurrent();
  else void stopCurrent();
}

async function loadDetail(preferredVersionId = "") {
  const templateId = String(route.params.templateId ?? "");
  if (!templateId || templateId === "new") return;
  detail.value = await getSettlementTemplate(templateId, true);
  form.name = detail.value.template.name;
  form.code = detail.value.template.code;
  selectedVersionId.value =
    detail.value.versions.find((version) => version.id === preferredVersionId)?.id ??
    detail.value.versions[0]?.id ??
    "";
  syncVersionForm();
  syncEditorBaseline();
}

function formatDateTime(value?: string) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "—"
    : formatBeijingDateTime(date, { seconds: true });
}

function showSuccess(value: string) {
  message.value = value;
  messageTone.value = "success";
}

function showError(value: string) {
  message.value = value;
  messageTone.value = "error";
}

onMounted(async () => {
  try {
    const result = await fetchTemplateWorkbenchCapability();
    capability.value = result;
    definition.value = result.definition;
  } catch (error) {
    showError(formatUnknownApiError(error, "加载模板填写规则失败"));
    return;
  }
  if (isCreateMode.value) {
    syncEditorBaseline();
    return;
  }
  try {
    await loadDetail();
  } catch (error) {
    showError(formatUnknownApiError(error, "加载结算模板失败。"));
  }
});
</script>

<style scoped>
.template-editor-page,
.inspection-layout {
  display: grid;
  gap: var(--jg-space-lg);
}

.template-editor-page {
  grid-template-columns: minmax(0, 1fr);
}

.template-editor-page > * {
  min-width: 0;
}

.source-row,
.section-head,
.publication-row,
.version-picker {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--jg-space-md);
}

.version-picker {
  justify-content: flex-start;
  margin-bottom: var(--jg-space-lg);
}

.version-picker :deep(.t-select__wrap) {
  width: fit-content;
  max-width: 100%;
  min-width: min(100%, 15rem);
}

.section-head h3 {
  margin: 0;
  font-size: var(--jg-font-size-body);
}

.muted,
.report-groups span {
  color: var(--jg-color-text-muted);
  font-size: var(--jg-font-size-meta);
}

.version-lifecycle-action,
.governance-alert {
  margin-bottom: var(--jg-space-md);
}

.source-row,
.rule-alert {
  margin-top: var(--jg-space-md);
}

.source-row :deep(.t-upload),
.publication-row > :first-child {
  flex: 1;
  min-width: 0;
}

.inspection-layout {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.inspection-card {
  display: grid;
  min-width: 0;
  align-content: start;
  gap: var(--jg-space-md);
  padding: var(--jg-space-md);
  background: var(--jg-color-bg-muted);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  overflow-wrap: anywhere;
}

.report-groups {
  display: grid;
  gap: var(--jg-space-md);
}

.report-groups ul {
  margin: var(--jg-space-xs) 0 0;
  padding-inline-start: var(--jg-space-lg);
}

.success-copy {
  display: block;
  margin-top: var(--jg-space-xs);
  color: var(--jg-color-success);
}

@container jg-page (max-width: 680px) {
  .inspection-layout {
    grid-template-columns: minmax(0, 1fr);
  }

  .source-row,
  .publication-row {
    align-items: flex-start;
    flex-direction: column;
  }

  .source-row :deep(.t-upload),
  .publication-row > :first-child {
    width: 100%;
  }
}

@media (max-width: 767px) {
  .inspection-layout {
    grid-template-columns: minmax(0, 1fr);
  }

  .source-row,
  .publication-row {
    align-items: flex-start;
    flex-direction: column;
  }

  .source-row :deep(.t-upload),
  .publication-row > :first-child {
    width: 100%;
  }
}
</style>
