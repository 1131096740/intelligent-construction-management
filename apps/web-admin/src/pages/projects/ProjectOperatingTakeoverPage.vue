<template>
  <section class="operating-takeover-page jg-responsive-detail">
    <div class="page-head">
      <div>
        <span class="page-eyebrow">项目经营</span>
        <h1>历史经营接管</h1>
        <p>按项目完成页面录入、粘贴或 Excel 预检，整批复核后再激活正式经营事实。</p>
      </div>
      <div class="actions">
        <t-button
          :loading="loading"
          @click="load"
        >
          刷新
        </t-button>
        <t-button
          v-if="POL_215_WRITE_UI_ENABLED"
          theme="primary"
          :disabled="!selectedProjectId"
          @click="downloadTemplate"
        >
          下载组合模板
        </t-button>
      </div>
    </div>

    <t-alert
      v-if="message"
      theme="error"
      :close="false"
    >
      {{ message }}
    </t-alert>

    <t-card
      class="panel"
      title="项目与场景"
    >
      <div class="filters">
        <label>
          <span>项目</span>
          <t-select
            v-model="selectedProjectId"
            :options="projectOptions"
            :loading="loadingProjects"
            @change="loadProject"
          />
        </label>
        <label>
          <span>接管场景</span>
          <t-select
            v-model="selectedSceneKey"
            :options="sceneOptions"
            :disabled="!selectedProjectId"
          />
        </label>
      </div>
      <p
        v-if="selectedScene"
        class="scene-description"
      >
        {{ selectedScene.description }}
      </p>
    </t-card>

    <t-card
      v-if="selectedProjectId"
      class="panel jg-table-region"
      title="历史应付与资金资料"
    >
      <p class="helper-text">
        可查已入库批次、证据分级和冲突。激活后，符合条件的 A、B 级资料进入正式经营账。C 级资料保留为缺口。
      </p>
      <t-alert
        class="financial-notice"
        theme="info"
        message="历史应付与资金资料在本页只供查询。"
      />
      <p v-if="mobile && loading" class="helper-text" role="status">正在读取历史应付与资金资料…</p>
      <div v-else-if="mobile && financialBatches.length" class="financial-cards" aria-label="历史应付与资金资料">
        <article v-for="row in financialBatches" :key="row.id" class="financial-card">
          <header>
            <strong>截止日 {{ row.asOfDate }}</strong>
            <t-tag variant="light">{{ financialBatchStatusLabel(row.status) }}</t-tag>
          </header>
          <dl>
            <div><dt>总行数</dt><dd>{{ row.totalRows }}</dd></div>
            <div><dt>修订</dt><dd>{{ row.revision }}</dd></div>
            <div><dt>A 级</dt><dd>{{ row.levelARows }}</dd></div>
            <div><dt>B 级</dt><dd>{{ row.levelBRows }}</dd></div>
            <div><dt>C 级缺口</dt><dd>{{ row.gapRows }}</dd></div>
            <div><dt>冲突阻断</dt><dd>{{ row.blockedRows }}</dd></div>
          </dl>
        </article>
      </div>
      <t-empty v-else-if="mobile" title="暂无历史应付与资金资料" />
      <t-table
        v-if="!mobile"
        row-key="id"
        :columns="financialBatchColumns"
        :data="financialBatches"
        :loading="loading"
        size="small"
        empty="暂无历史应付与资金资料"
      >
        <template #status="{ row }">
          {{ financialBatchStatusLabel(row.status) }}
        </template>
      </t-table>
    </t-card>

    <t-card
      v-if="selectedProjectId && POL_215_WRITE_UI_ENABLED"
      class="panel jg-table-region"
      title="页面录入 / 粘贴 / Excel 预检"
    >
      <div class="form-actions">
        <t-button
          variant="outline"
          :disabled="!selectedSceneKey"
          @click="openDraftCreate"
        >
          新增页面业务行
        </t-button>
        <span class="helper-text">可直接录入多行；批量复制粘贴和 Excel 预检使用同一套场景字段与校验。</span>
      </div>
      <t-table
        v-if="draftRows.length"
        :columns="draftColumns"
        :data="draftRows"
        size="small"
        class="draft-table"
        :scroll="{ x: 670 }"
      >
        <template #sceneKey="{ row }">
          {{ sceneLabel(row.sceneKey) }}
        </template>
        <template #businessRef="{ row }">
          {{ String(row.values.businessRef ?? "—") }}
        </template>
        <template #occurredAt="{ row }">
          {{ String(row.values.occurredAt ?? "—") }}
        </template>
        <template #amountYuan="{ row }">
          {{ String(row.values.amountYuan ?? "—") }}
        </template>
        <template #actions="{ rowIndex }">
          <t-space>
            <t-link @click="openDraftEdit(rowIndex)">
              编辑
            </t-link>
            <t-link
              theme="danger"
              @click="removeDraftRow(rowIndex)"
            >
              删除
            </t-link>
          </t-space>
        </template>
      </t-table>
      <t-upload
        :model-value="excelFiles"
        theme="file-flow"
        :multiple="false"
        :auto-upload="false"
        accept=".xlsx"
        :size-limit="{ size: 10 * 1024 * 1024, unit: 'B' }"
        @update:model-value="excelFiles = $event"
      />
      <div class="form-actions">
        <t-button
          :loading="submitting"
          @click="precheck"
        >
          预检（零写入）
        </t-button>
        <t-button
          :loading="submitting"
          :disabled="!excelFiles.length"
          @click="precheckExcel"
        >
          Excel 预检（零写入）
        </t-button>
        <t-button
          theme="primary"
          :loading="submitting"
          :disabled="!precheckResult || !canCreate"
          @click="createBatch"
        >
          {{ sourceError ? "重试生成整批草稿" : "生成整批草稿" }}
        </t-button>
      </div>
      <div
        v-if="sourceError"
        ref="sourceFeedback"
        class="upload-feedback"
      >
        <t-alert
          theme="error"
          :message="sourceError"
          role="alert"
        />
      </div>
      <t-alert
        v-if="precheckResult"
        theme="info"
        :close="false"
        class="precheck-result"
      >
        预检结果：{{ precheckResult.summary?.totalRows ?? 0 }} 行，阻断 {{ precheckResult.summary?.blockedRows ?? 0 }} 行，警告 {{ precheckResult.summary?.warningRows ?? 0 }} 行。
      </t-alert>
    </t-card>

    <t-card
      v-if="selectedProjectId"
      class="panel jg-table-region"
      title="接管批次"
    >
      <div v-if="mobile" class="batch-mobile-list">
        <BusinessMobileCards
          :items="mobileBatches"
          :loading="loading"
          empty-text="暂无历史经营接管批次"
          @open="openBatchById"
        />
      </div>
      <t-table
        v-else
        row-key="id"
        :columns="batchColumns"
        :data="batches"
        :loading="loading"
        size="small"
        empty="暂无历史经营接管批次"
        @row-click="openBatch"
      >
        <template #status="{ row }">
          {{ batchStatusLabel(row.status) }}
        </template>
        <template #actions="{ row }">
          <t-button size="small" variant="text" theme="primary" @click.stop="openBatchById(row.id)">查看批次</t-button>
        </template>
      </t-table>
    </t-card>

    <t-card
      v-if="detail"
      class="panel jg-table-region"
      title="批次行复核"
    >
      <div class="detail-head">
        <span>{{ detail.batchNo }} · {{ batchStatusLabel(detail.status) }} · 修订 {{ detail.revision }}</span>
        <t-popconfirm
          v-if="detail.canDeleteDraft"
          content="彻底删除此未确认接管草稿及其明细、附件关联？审计记录保留，删除后无法恢复。"
          confirm-btn="确认删除"
          cancel-btn="保留草稿"
          @confirm="deleteBatchDraft"
        >
          <t-button
            theme="danger"
            variant="outline"
            :disabled="actionSubmitting"
          >
            删除批次草稿
          </t-button>
        </t-popconfirm>
        <t-alert
          v-if="deleteBatchError"
          theme="error"
          :message="deleteBatchError"
          role="alert"
        />

        <div
          v-if="POL_215_WRITE_UI_ENABLED"
          class="form-actions"
        >
          <t-button
            v-if="canConfirmProfession('finance')"
            @click="requestConfirm('finance')"
          >
            财务确认
          </t-button>
          <t-button
            v-if="canConfirmProfession('contract')"
            @click="requestConfirm('contract')"
          >
            合同确认
          </t-button>
          <t-button
            v-if="canActivate"
            theme="primary"
            @click="requestActivate"
          >
            激活批次
          </t-button>
        </div>
      </div>
      <t-table
        row-key="id"
        :columns="rowColumns"
        :data="detail.rows"
        size="small"
        :scroll="{ x: 1160 }"
        :horizontal-scroll-affixed-bottom="true"
        empty="暂无接管行"
      >
        <template #sceneKey="{ row }">
          {{ sceneLabel(row.sceneKey) }}
        </template>
        <template #values="{ row }">
          {{ String(row.values.businessRef ?? "—") }}
        </template>
        <template #amountYuan="{ row }">
          {{ row.amountYuan ?? "—" }}
        </template>
        <template #issues="{ row }">
          {{ issueMessages(row) }}
        </template>
        <template #evidenceLevel="{ row }">
          {{ evidenceLabel(row.evidenceLevel) }}
        </template>
        <template #reviewStatus="{ row }">
          {{ reviewStatusLabel(row.reviewStatus) }}
        </template>
        <template #actions="{ row }">
          <t-space>
            <t-link
              v-if="POL_215_WRITE_UI_ENABLED"
              :disabled="detail.status === 'activated'"
              @click="openRowEdit(row)"
            >
              编辑
            </t-link>
            <t-link
              v-if="POL_215_WRITE_UI_ENABLED"
              :disabled="detail.status === 'activated'"
              @click="selectAttachmentTarget(row)"
            >
              附件
            </t-link>
          </t-space>
        </template>
      </t-table>
      <t-card
        v-if="POL_215_WRITE_UI_ENABLED"
        class="attachment-panel"
        title="批次附件与证据来源"
        :bordered="false"
      >
        <p class="helper-text">
          原始 Excel 已绑定到批次；可继续补充批次或具体行的依据文件。附件只保存文件关联，不把附件文件名写入 Excel 字段。
        </p>
        <div class="attachment-form">
          <div
            v-if="attachmentTargetRow"
            class="attachment-target"
          >
            当前附件目标：第 {{ attachmentTargetRow.rowNo }} 行 · {{ String(attachmentTargetRow.values.businessRef ?? "—") }}
            <t-link @click="clearAttachmentTarget">
              改为批次附件
            </t-link>
          </div>
          <t-input
            v-model="attachmentPurpose"
            :disabled="actionSubmitting"
            placeholder="附件用途，例如：付款凭据、对账单"
          />
          <t-upload
            :model-value="attachmentFiles"
            :disabled="actionSubmitting"
            theme="file-flow"
            :multiple="true"
            :auto-upload="false"
            @update:model-value="attachmentFiles = $event"
          />
          <t-button
            :loading="actionSubmitting"
            :disabled="!attachmentPurpose.trim() || !attachmentFiles.length"
            @click="attachFiles"
          >
            {{ attachmentError ? "重试上传" : attachmentTargetRow ? "关联到当前行" : "关联到批次" }}
          </t-button>
        </div>
        <div
          v-if="attachmentError"
          ref="attachmentFeedback"
          class="upload-feedback"
        >
          <t-alert
            theme="error"
            :message="attachmentError"
            role="alert"
          />
        </div>
        <t-alert
          v-if="attachmentSuccess"
          theme="success"
          :message="attachmentSuccess"
        />
        <ul v-if="detail.rows.some((row) => row.attachmentGroups.length)" class="attachment-list">
          <li v-for="group in detail.rows.flatMap((row) => row.attachmentGroups)" :key="group.id">
            {{ group.purpose }} · {{ group.links.length }} 份文件
          </li>
        </ul>
      </t-card>
    </t-card>
    <ContractRelationshipLedger :project-id="selectedProjectId" />
  </section>

  <t-dialog
    v-model:visible="draftDialogVisible"
    :header="draftRowIndex === null ? '新增页面业务行' : '编辑页面业务行'"
    width="min(720px, 94vw)"
    :confirm-btn="{ content: '保存行', loading: actionSubmitting }"
    @confirm="saveDraftRow"
  >
    <t-form label-align="top">
      <t-form-item label="接管场景">
        <t-select
          v-model="draftSceneKey"
          :options="sceneOptions"
          :disabled="draftRowIndex !== null"
        />
      </t-form-item>
      <BusinessEntryForm
        v-if="draftScene"
        v-model="draftPayload"
        :definition="draftScene"
      />
    </t-form>
  </t-dialog>

  <t-dialog
    v-model:visible="rowEditDialogVisible"
    header="编辑接管批次行"
    width="min(720px, 94vw)"
    :confirm-btn="{ content: '保存复核行', loading: actionSubmitting }"
    @confirm="saveRowEdit"
  >
    <t-form label-align="top">
      <BusinessEntryForm
        v-if="editingScene"
        v-model="editingPayload"
        :definition="editingScene"
      />
      <t-form-item label="重复说明">
        <t-input v-model="editingDuplicateNote" />
      </t-form-item>
      <t-form-item label="复核结论">
        <t-textarea
          v-model="editingReviewConclusion"
          :autosize="{ minRows: 2, maxRows: 4 }"
        />
      </t-form-item>
    </t-form>
  </t-dialog>

  <t-dialog
    v-model:visible="confirmationDialogVisible"
    header="确认专业复核"
    :confirm-btn="{ content: '确认提交', loading: actionSubmitting }"
    @confirm="confirm"
  >
    <t-alert
      theme="warning"
      :close="false"
    >
      本次将以当前批次版本提交{{ professionLabel(confirmationProfession) }}确认；提交后如需修改行，必须重新复核。
    </t-alert>
  </t-dialog>

  <t-dialog
    v-model:visible="activationDialogVisible"
    header="确认激活历史经营接管"
    :confirm-btn="{ content: '确认激活', loading: actionSubmitting }"
    @confirm="activate"
  >
    <t-alert
      theme="warning"
      :close="false"
    >
      激活后 A/B 级行将写入正式经营账，C 级行只保留为历史缺口；已激活原始行不能直接修改。
    </t-alert>
  </t-dialog>
</template>

<script setup lang="ts">
import { useRoute } from "vue-router";
import ContractRelationshipLedger from "../../components/ContractRelationshipLedger.vue";
import type { BusinessEntryDraftPayload } from "@jiangkong/shared-domain";
import type { UploadFile } from "tdesign-vue-next";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import BusinessEntryForm from "../../components/BusinessEntryForm.vue";
import BusinessMobileCards, { type BusinessMobileCard } from "../../components/BusinessMobileCards.vue";
import { usePersonnelMobile } from "../organization/use-personnel-mobile";
import { fetchProjects, type ProjectOptionReadModel } from "../../api/core-flow-read.api";
import { formatUnknownApiError } from "../../api/error-message";
import {
  activateOperatingTakeover,
  addOperatingTakeoverAttachmentGroup,
  confirmOperatingTakeover,
  createOperatingTakeoverBatch,
  downloadOperatingTakeoverTemplate,
  fetchOperatingTakeoverBatches,
  fetchOperatingTakeoverCapability,
  fetchOperatingTakeoverDetail,
  deleteOperatingTakeoverDraft,
  fetchHistoricalFinancialTakeoverBatches,
  precheckOperatingTakeoverXlsx,
  updateOperatingTakeoverRow,
  uploadOperatingTakeoverSourceFile,
  type OperatingTakeoverBatchReadModel,
  type OperatingTakeoverDetailReadModel,
  type OperatingTakeoverPrecheckReadModel,
  type OperatingTakeoverProfession,
  type OperatingTakeoverRowReadModel,
  type OperatingTakeoverSceneReadModel,
  type HistoricalFinancialTakeoverBatchReadModel,
  precheckOperatingTakeover
} from "../../api/operating-takeover.api";

const POL_215_WRITE_UI_ENABLED = true;

const projectOptions = ref<Array<{ label: string; value: string }>>([]);
const projects = ref<ProjectOptionReadModel[]>([]);
const scenes = ref<OperatingTakeoverSceneReadModel[]>([]);
const batches = ref<OperatingTakeoverBatchReadModel[]>([]);
const financialBatches = ref<HistoricalFinancialTakeoverBatchReadModel[]>([]);
const mobile = usePersonnelMobile();
const mobileBatches = computed<BusinessMobileCard[]>(() => batches.value.map(row => ({
  id: row.id,
  title: row.batchNo,
  status: batchStatusLabel(row.status),
  facts: [
    { label: "总行数", value: String(row.totalRows) },
    { label: "阻断", value: String(row.blockedRows) },
    { label: "警告", value: String(row.warningRows) }
  ],
  nextAction: "查看批次"
})));
const detail = ref<OperatingTakeoverDetailReadModel | null>(null);
const route = useRoute();
const selectedProjectId = ref(typeof route.query.projectId === "string" ? route.query.projectId : "");
const selectedSceneKey = ref("");
const excelFiles = ref<UploadFile[]>([]);
const sourceError = ref("");
const attachmentError = ref("");
const attachmentSuccess = ref("");
const sourceFeedback = ref<HTMLElement | null>(null);
const attachmentFeedback = ref<HTMLElement | null>(null);
watch(sourceError, (value) => {
  if (value) sourceFeedback.value?.scrollIntoView({ block: "nearest", inline: "nearest" });
}, { flush: "post" });
watch(attachmentError, (value) => {
  if (value) attachmentFeedback.value?.scrollIntoView({ block: "nearest", inline: "nearest" });
}, { flush: "post" });
let uploadGeneration = 0;
let uploadedFiles = new WeakMap<File, { key: string; id?: string }>();
async function uploadRetainedFile(projectId: string, file: File) {
  let receipt = uploadedFiles.get(file);
  if (!receipt) { receipt = { key: crypto.randomUUID() }; uploadedFiles.set(file, receipt); }
  if (!receipt.id) receipt.id = (await uploadOperatingTakeoverFileWithCapability(projectId, file, receipt.key)).id;
  return receipt.id;
}
function localUploadError(error: unknown, fallback: string) {
  return `${formatUnknownApiError(error, fallback)} 已保留所选文件，请重试；文件过大时请压缩后重新选择。`;
}
const pendingSourceFile = ref<File | null>(null);
const pendingSceneKey = ref<string | undefined>();
const draftRows = ref<Array<{ sceneKey: string; definitionVersion?: number; values: Record<string, unknown> }>>([]);
const pendingRows = ref<Array<{ sceneKey?: string; definitionVersion?: number; values: Record<string, unknown> }>>([]);
const precheckResult = ref<OperatingTakeoverPrecheckReadModel | null>(null);
const actions = ref<Record<string, boolean>>({});
const confirmationProfessions = ref<Record<OperatingTakeoverProfession, boolean>>({ contract: false, finance: false });
const loading = ref(false);
const loadingProjects = ref(false);
const submitting = ref(false);
const message = ref("");
const draftDialogVisible = ref(false);
const draftRowIndex = ref<number | null>(null);
const draftSceneKey = ref("");
const draftValues = ref<Record<string, string>>({});
const rowEditDialogVisible = ref(false);
const editingRow = ref<OperatingTakeoverRowReadModel | null>(null);
const editingValues = ref<Record<string, string>>({});
const editingReviewConclusion = ref("");
const attachmentFiles = ref<UploadFile[]>([]);
const attachmentPurpose = ref("");
const attachmentTargetRowId = ref<string | null>(null);
const confirmationDialogVisible = ref(false);
const confirmationProfession = ref<OperatingTakeoverProfession>("finance");
const activationDialogVisible = ref(false);
const actionSubmitting = ref(false);
const deleteBatchError = ref("");

const sceneOptions = computed(() => scenes.value.map((scene) => ({ label: scene.name, value: scene.key })));
const selectedScene = computed(() => scenes.value.find((scene) => scene.key === selectedSceneKey.value));
const canActivate = computed(() => actions.value.activate === true && detail.value?.status !== "activated");
const canCreate = computed(() => actions.value.create === true);
const draftScene = computed(() => scenes.value.find((scene) => scene.key === draftSceneKey.value));
const editingScene = computed(() => scenes.value.find((scene) => scene.key === editingRow.value?.sceneKey));
const draftPayload = computed<BusinessEntryDraftPayload>({
  get: () => ({ sceneKey: draftSceneKey.value, definitionVersion: draftScene.value?.version ?? 0, values: draftValues.value }),
  set: (payload) => { draftValues.value = stringValues(payload.values); }
});
const editingPayload = computed<BusinessEntryDraftPayload>({
  get: () => ({ sceneKey: editingRow.value?.sceneKey ?? "", definitionVersion: editingScene.value?.version ?? 0, values: editingValues.value }),
  set: (payload) => { editingValues.value = stringValues(payload.values); }
});
const attachmentTargetRow = computed(() => detail.value?.rows.find((row) => row.id === attachmentTargetRowId.value) ?? null);
const batchColumns = [
  { colKey: "batchNo", title: "批次编号", minWidth: 180 },
  { colKey: "status", title: "状态", width: 120 },
  { colKey: "totalRows", title: "总行数", width: 90 },
  { colKey: "blockedRows", title: "阻断", width: 90 },
  { colKey: "warningRows", title: "警告", width: 90 },
  { colKey: "actions", title: "操作", width: 110 }
];
const financialBatchColumns = [
  { colKey: "asOfDate", title: "截止日", width: 120 },
  { colKey: "status", title: "状态", width: 120 },
  { colKey: "totalRows", title: "总行数", width: 90 },
  { colKey: "levelARows", title: "A 级", width: 80 },
  { colKey: "levelBRows", title: "B 级", width: 80 },
  { colKey: "gapRows", title: "C 级缺口", width: 100 },
  { colKey: "blockedRows", title: "冲突阻断", width: 100 },
  { colKey: "revision", title: "修订", width: 80 }
];
const rowColumns = [
  { colKey: "rowNo", title: "行", width: 60 },
  { colKey: "sceneKey", title: "场景", minWidth: 160 },
  { colKey: "values", title: "业务编号", minWidth: 150 },
  { colKey: "occurredAt", title: "发生日期", width: 120 },
  { colKey: "amountYuan", title: "金额（元）", width: 120 },
  { colKey: "evidenceLevel", title: "证据", width: 80 },
  { colKey: "reviewStatus", title: "复核", width: 90 },
  { colKey: "issues", title: "问题", minWidth: 260 },
  { colKey: "actions", title: "操作", width: 100 }
];
const draftColumns = [
  { colKey: "sceneKey", title: "场景", minWidth: 160 },
  { colKey: "businessRef", title: "业务整理编号", minWidth: 150 },
  { colKey: "occurredAt", title: "发生日期", width: 120 },
  { colKey: "amountYuan", title: "金额（元）", width: 120 },
  { colKey: "actions", title: "操作", width: 120 }
];

onMounted(load);
onBeforeUnmount(() => { uploadGeneration += 1; });

watch([selectedProjectId, selectedSceneKey], () => {
  uploadGeneration += 1; uploadedFiles = new WeakMap(); sourceError.value = "";
  precheckResult.value = null;
  pendingRows.value = [];
  excelFiles.value = [];
  pendingSourceFile.value = null;
  pendingSceneKey.value = undefined;
  draftRows.value = [];
});

watch([selectedProjectId, () => detail.value?.id], () => {
  deleteBatchError.value = "";
  uploadGeneration += 1;
  attachmentFiles.value = []; attachmentPurpose.value = ""; attachmentTargetRowId.value = null;
  attachmentError.value = ""; attachmentSuccess.value = "";
});

async function load() {
  loadingProjects.value = true;
  message.value = "";
  try {
    projects.value = await fetchProjects();
    projectOptions.value = projects.value.map((project) => ({ label: `${project.code} · ${project.name}`, value: project.id }));
    if (!selectedProjectId.value && projectOptions.value[0]) selectedProjectId.value = projectOptions.value[0].value;
    if (selectedProjectId.value) await loadProject();
  } catch (error) {
    message.value = formatUnknownApiError(error, "加载历史经营接管失败");
  } finally {
    loadingProjects.value = false;
  }
}

async function loadProject() {
  if (!selectedProjectId.value) return;
  loading.value = true;
  try {
    const capability = await fetchOperatingTakeoverCapability(selectedProjectId.value);
    scenes.value = capability.scenes;
    actions.value = capability.actions;
    confirmationProfessions.value = capability.confirmationProfessions;
    if (!scenes.value.some((scene) => scene.key === selectedSceneKey.value)) selectedSceneKey.value = scenes.value[0]?.key ?? "";
    [batches.value, financialBatches.value] = await Promise.all([
      fetchOperatingTakeoverBatches(selectedProjectId.value),
      fetchHistoricalFinancialTakeoverBatches(selectedProjectId.value)
    ]);
    detail.value = null;
  } catch (error) {
    message.value = formatUnknownApiError(error, "加载历史经营接管场景失败");
  } finally {
    loading.value = false;
  }
}

async function precheck() {
  try {
    submitting.value = true;
    if (!draftRows.value.length) throw new Error("请先新增页面业务行或上传 Excel 文件");
    const values: Array<{ sceneKey?: string; definitionVersion?: number; values: Record<string, unknown> }> = draftRows.value;
    draftRows.value = values.map((row) => ({
      sceneKey: row.sceneKey ?? selectedSceneKey.value,
      definitionVersion: row.definitionVersion ?? scenes.value.find((scene) => scene.key === (row.sceneKey ?? selectedSceneKey.value))?.version,
      values: row.values
    }));
    pendingRows.value = draftRows.value.map((row) => ({
      sceneKey: row.sceneKey,
      definitionVersion: row.definitionVersion,
      values: row.values
    }));
    pendingSceneKey.value = selectedSceneKey.value || undefined;
    pendingSourceFile.value = null;
    precheckResult.value = await precheckOperatingTakeoverWithCapability(selectedProjectId.value, { sceneKey: selectedSceneKey.value, rows: pendingRows.value });
    message.value = "";
  } catch (error) {
    message.value = formatUnknownApiError(error, "预检失败");
  } finally {
    submitting.value = false;
  }
}

async function precheckExcel() {
  const raw = excelFiles.value[0]?.raw;
  if (!(raw instanceof File)) {
    message.value = "请选择 Excel 文件后再预检";
    return;
  }
  try {
    submitting.value = true;
    precheckResult.value = await precheckOperatingTakeoverXlsxWithCapability(selectedProjectId.value, raw);
    pendingRows.value = precheckResult.value.rows.map((row) => ({
      sceneKey: row.sceneKey,
      definitionVersion: row.definitionVersion ?? undefined,
      values: row.values
    }));
    pendingSceneKey.value = undefined;
    pendingSourceFile.value = raw;
    message.value = "";
  } catch (error) {
    message.value = formatUnknownApiError(error, "Excel 预检失败");
  } finally {
    submitting.value = false;
  }
}

async function createBatch() {
  if (!precheckResult.value || submitting.value || !pendingRows.value.length) return;
  const generation = uploadGeneration;
  const projectId = selectedProjectId.value;
  const sceneKey = pendingSceneKey.value;
  const rows = pendingRows.value;
  try {
    submitting.value = true; sourceError.value = "";
    const sourceFileId = pendingSourceFile.value ? await uploadRetainedFile(projectId, pendingSourceFile.value) : undefined;
    if (generation !== uploadGeneration) return;
    // An upload receipt also allows recovery when batch creation succeeded but its response was lost.
    const existing = sourceFileId ? (await fetchOperatingTakeoverBatches(projectId)).find(batch => batch.sourceFileId === sourceFileId) : undefined;
    if (generation !== uploadGeneration) return;
    const created = existing ? await fetchOperatingTakeoverDetail(projectId, existing.id)
      : await createOperatingTakeoverBatchWithCapability(projectId, {
        ...(sceneKey ? { sceneKey } : {}), ...(sourceFileId ? { sourceFileId } : {}), rows
      });
    if (generation !== uploadGeneration) return;
    detail.value = created; pendingSourceFile.value = null;
    batches.value = await fetchOperatingTakeoverBatches(projectId);
  } catch (error) {
    if (generation === uploadGeneration) sourceError.value = localUploadError(error, "生成批次失败，请稍后重试");
  } finally { submitting.value = false; }
}

async function deleteOperatingTakeoverDraftWithCapability(projectId: string, batchId: string, revision: number) {
  const capability = await fetchOperatingTakeoverDetail(projectId, batchId);
  const matchesRequestedRevision = capability.revision === revision;
  if (!matchesRequestedRevision) throw new Error("当前接管草稿已变化，请刷新后核对");
  const operationAllowed = capability.canDeleteDraft;
  if (!operationAllowed) throw new Error("当前接管草稿不能删除，请刷新后核对");
  return deleteOperatingTakeoverDraft(projectId, batchId, revision);
}
async function deleteBatchDraft() {
  if (!detail.value || actionSubmitting.value) return;
  const context = { projectId: selectedProjectId.value, batchId: detail.value.id, revision: detail.value.revision };
  actionSubmitting.value = true; deleteBatchError.value = "";
  try {
    await deleteOperatingTakeoverDraftWithCapability(context.projectId, context.batchId, context.revision);
    if (selectedProjectId.value === context.projectId && detail.value?.id === context.batchId) {
      detail.value = null;
      batches.value = batches.value.filter(row => row.id !== context.batchId);
    }
  } catch (error) {
    if (detail.value?.id === context.batchId) deleteBatchError.value = formatUnknownApiError(error, "删除接管草稿失败，请刷新后重试");
  } finally { actionSubmitting.value = false; }
}

function openBatch({ row }: { row: OperatingTakeoverBatchReadModel }) {
  return openBatchById(row.id);
}

async function openBatchById(batchId: string) {
  detail.value = await fetchOperatingTakeoverDetail(selectedProjectId.value, batchId);
}

function canConfirmProfession(profession: OperatingTakeoverProfession) {
  return actions.value.confirm === true && confirmationProfessions.value[profession] === true && detail.value?.status !== "activated";
}

function requestConfirm(profession: OperatingTakeoverProfession) {
  confirmationProfession.value = profession;
  confirmationDialogVisible.value = true;
}

async function confirm() {
  if (!detail.value) return;
  try {
    actionSubmitting.value = true;
    await confirmOperatingTakeoverWithCapability(selectedProjectId.value, detail.value.id, { profession: confirmationProfession.value, expectedRevision: detail.value.revision, idempotencyKey: crypto.randomUUID() });
    detail.value = await fetchOperatingTakeoverDetail(selectedProjectId.value, detail.value.id);
    confirmationDialogVisible.value = false;
    message.value = "专业确认已提交";
  } catch (error) {
    message.value = formatUnknownApiError(error, "专业确认失败");
  } finally {
    actionSubmitting.value = false;
  }
}

function requestActivate() {
  activationDialogVisible.value = true;
}

async function activate() {
  if (!detail.value) return;
  try {
    actionSubmitting.value = true;
    await activateOperatingTakeoverWithCapability(selectedProjectId.value, detail.value.id, crypto.randomUUID());
    detail.value = await fetchOperatingTakeoverDetail(selectedProjectId.value, detail.value.id);
    batches.value = await fetchOperatingTakeoverBatches(selectedProjectId.value);
    activationDialogVisible.value = false;
    message.value = "历史经营接管批次已激活";
  } catch (error) {
    message.value = formatUnknownApiError(error, "激活历史经营接管失败");
  } finally {
    actionSubmitting.value = false;
  }
}

function openDraftCreate() {
  draftRowIndex.value = null;
  draftSceneKey.value = selectedSceneKey.value;
  draftValues.value = {};
  draftDialogVisible.value = true;
}

function openDraftEdit(rowIndex: number) {
  const row = draftRows.value[rowIndex];
  if (!row) return;
  draftRowIndex.value = rowIndex;
  draftSceneKey.value = row.sceneKey;
  draftValues.value = stringValues(row.values);
  draftDialogVisible.value = true;
}

function saveDraftRow() {
  if (!draftSceneKey.value) {
    message.value = "请选择接管场景";
    return;
  }
  const row = {
    sceneKey: draftSceneKey.value,
    definitionVersion: draftScene.value?.version,
    values: nonEmptyValues(draftValues.value)
  };
  if (draftRowIndex.value === null) draftRows.value.push(row);
  else draftRows.value.splice(draftRowIndex.value, 1, row);
  precheckResult.value = null;
  pendingRows.value = [];
  draftDialogVisible.value = false;
}

function removeDraftRow(rowIndex: number) {
  draftRows.value.splice(rowIndex, 1);
  precheckResult.value = null;
  pendingRows.value = [];
}

function openRowEdit(row: OperatingTakeoverRowReadModel) {
  editingRow.value = row;
  editingValues.value = stringValues(row.values);
  editingDuplicateNote.value = row.duplicateNote ?? "";
  editingReviewConclusion.value = row.reviewConclusion ?? "";
  rowEditDialogVisible.value = true;
}

function selectAttachmentTarget(row: OperatingTakeoverRowReadModel) {
  attachmentTargetRowId.value = row.id;
}

function clearAttachmentTarget() {
  attachmentTargetRowId.value = null;
}

const editingDuplicateNote = ref("");

async function saveRowEdit() {
  if (!detail.value || !editingRow.value) return;
  try {
    actionSubmitting.value = true;
    const capability = await fetchOperatingTakeoverCapability(selectedProjectId.value);
    if (capability.projectId !== selectedProjectId.value || !capability.availableActions.includes("manage")) {
      throw new Error("当前用户不能编辑历史经营接管行");
    }
    detail.value = await updateOperatingTakeoverRowWithCapability(selectedProjectId.value, detail.value.id, editingRow.value.id, {
      expectedRevision: editingRow.value.revision,
      values: nonEmptyValues(editingValues.value),
      duplicateNote: editingDuplicateNote.value.trim() || undefined,
      reviewConclusion: editingReviewConclusion.value.trim() || undefined
    });
    batches.value = await fetchOperatingTakeoverBatches(selectedProjectId.value);
    rowEditDialogVisible.value = false;
    message.value = "接管行已保存，专业确认需要重新提交";
  } catch (error) {
    message.value = formatUnknownApiError(error, "保存接管行失败");
  } finally {
    actionSubmitting.value = false;
  }
}

async function attachFiles() {
  if (!detail.value || actionSubmitting.value) return;
  const files = attachmentFiles.value.map((item) => item.raw).filter((file): file is File => file instanceof File);
  const purpose = attachmentPurpose.value.trim();
  if (!files.length || !purpose) return;
  const generation = uploadGeneration;
  const projectId = selectedProjectId.value;
  const batchId = detail.value.id;
  const rowId = attachmentTargetRowId.value;
  try {
    actionSubmitting.value = true; attachmentError.value = ""; attachmentSuccess.value = "";
    const capability = await fetchOperatingTakeoverCapability(projectId);
    if (capability.projectId !== projectId || !capability.availableActions.includes("file_upload")) {
      throw new Error("当前用户不能上传或关联历史经营接管附件");
    }
    const fileIds: string[] = [];
    for (const file of files) {
      if (generation !== uploadGeneration) return;
      fileIds.push(await uploadRetainedFile(projectId, file));
    }
    if (generation !== uploadGeneration) return;
    await addOperatingTakeoverAttachmentGroupWithCapability(projectId, batchId, { purpose, fileIds, ...(rowId ? { rowId } : {}) });
    if (generation !== uploadGeneration) return;
    attachmentFiles.value = []; attachmentPurpose.value = ""; attachmentTargetRowId.value = null;
    attachmentSuccess.value = "附件已关联到接管批次";
    const refreshed = await fetchOperatingTakeoverDetail(projectId, batchId);
    if (generation === uploadGeneration) detail.value = refreshed;
  } catch (error) {
    if (generation === uploadGeneration) attachmentError.value = attachmentSuccess.value
      ? "附件已关联，但列表刷新失败，请刷新批次查看。" : localUploadError(error, "附件上传或关联失败，请稍后重试");
  } finally { actionSubmitting.value = false; }
}

function stringValues(values: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(values).map(([key, value]) => [key, value === null || value === undefined ? "" : String(value)]));
}

function nonEmptyValues(values: Record<string, string>) {
  return Object.fromEntries(Object.entries(values).filter(([, value]) => value.trim() !== ""));
}

async function precheckOperatingTakeoverWithCapability(
  projectId: string,
  body: Parameters<typeof precheckOperatingTakeover>[1]
) {
  const capability = await fetchOperatingTakeoverCapability(projectId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("历史经营接管项目已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("manage");
  if (!operationAllowed) throw new Error("当前用户不能预检历史经营接管");
  return precheckOperatingTakeover(projectId, body);
}

async function precheckOperatingTakeoverXlsxWithCapability(
  projectId: string,
  file: File,
  sceneKey?: string
) {
  const capability = await fetchOperatingTakeoverCapability(projectId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("历史经营接管项目已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("manage");
  if (!operationAllowed) throw new Error("当前用户不能预检历史经营接管 Excel");
  return precheckOperatingTakeoverXlsx(projectId, file, sceneKey);
}

async function createOperatingTakeoverBatchWithCapability(
  projectId: string,
  body: Parameters<typeof createOperatingTakeoverBatch>[1]
) {
  const capability = await fetchOperatingTakeoverCapability(projectId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("历史经营接管项目已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("create");
  if (!operationAllowed) throw new Error("当前用户不能生成历史经营接管批次");
  return createOperatingTakeoverBatch(projectId, body);
}

async function confirmOperatingTakeoverWithCapability(
  projectId: string,
  batchId: string,
  body: Parameters<typeof confirmOperatingTakeover>[2]
) {
  const capability = await fetchOperatingTakeoverCapability(projectId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("历史经营接管项目已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("confirm");
  if (!operationAllowed) throw new Error("当前用户不能确认历史经营接管");
  return confirmOperatingTakeover(projectId, batchId, body);
}

async function activateOperatingTakeoverWithCapability(
  projectId: string,
  batchId: string,
  idempotencyKey: string
) {
  const capability = await fetchOperatingTakeoverCapability(projectId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("历史经营接管项目已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("activate");
  if (!operationAllowed) throw new Error("当前用户不能激活历史经营接管");
  return activateOperatingTakeover(projectId, batchId, idempotencyKey);
}

async function uploadOperatingTakeoverFileWithCapability(projectId: string, file: File, idempotencyKey?: string) {
  const capability = await fetchOperatingTakeoverCapability(projectId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("历史经营接管项目已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("file_upload");
  if (!operationAllowed) throw new Error("当前用户不能上传历史经营接管附件");
  return uploadOperatingTakeoverSourceFile(projectId, file, idempotencyKey);
}

async function updateOperatingTakeoverRowWithCapability(
  projectId: string,
  batchId: string,
  rowId: string,
  body: Parameters<typeof updateOperatingTakeoverRow>[3]
) {
  const capability = await fetchOperatingTakeoverCapability(projectId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("历史经营接管项目已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("manage");
  if (!operationAllowed) throw new Error("当前用户不能编辑历史经营接管行");
  return updateOperatingTakeoverRow(projectId, batchId, rowId, body);
}

async function addOperatingTakeoverAttachmentGroupWithCapability(
  projectId: string,
  batchId: string,
  body: Parameters<typeof addOperatingTakeoverAttachmentGroup>[2]
) {
  const capability = await fetchOperatingTakeoverCapability(projectId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("历史经营接管项目已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes("file_upload");
  if (!operationAllowed) throw new Error("当前用户不能关联历史经营接管附件");
  return addOperatingTakeoverAttachmentGroup(projectId, batchId, body);
}

async function downloadTemplate() {
  const blob = await downloadOperatingTakeoverTemplate(selectedProjectId.value);
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "历史经营接管-组合导入模板.xlsx";
  anchor.click();
  URL.revokeObjectURL(url);
}

function sceneLabel(key: string) {
  return scenes.value.find((scene) => scene.key === key)?.name ?? key;
}

function issueMessages(row: OperatingTakeoverRowReadModel) {
  return row.issues.map((issue) => issue.message).join("；") || "通过";
}

function batchStatusLabel(status: string) {
  return { draft: "草稿", under_review: "待复核", activated: "已激活" }[status as "draft" | "under_review" | "activated"] ?? "待识别状态";
}

function financialBatchStatusLabel(status: HistoricalFinancialTakeoverBatchReadModel["status"]) {
  return {
    prepared: "已准备",
    applied_inactive: "已导入待激活",
    attested: "已复核",
    activated: "已激活",
    compensated: "已补偿撤销"
  }[status];
}

function reviewStatusLabel(status: string) {
  return { pending: "待复核", accepted: "已接受", blocked: "已阻断", activated: "已激活" }[status as "pending" | "accepted" | "blocked" | "activated"] ?? "待识别状态";
}

function evidenceLabel(level: string | null) {
  return { A: "A 级", B: "B 级", C: "C 级" }[level ?? ""] ?? "未评级";
}

function professionLabel(profession: OperatingTakeoverProfession) {
  return profession === "contract" ? "合同专业" : "财务专业";
}
</script>

<style scoped>
.operating-takeover-page { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--jg-space-lg); min-width: 0; }
.page-head, .detail-head, .actions, .form-actions, .filters { display: flex; gap: var(--jg-space-md); align-items: center; justify-content: space-between; flex-wrap: wrap; }
.page-head { align-items: flex-start; }
.page-eyebrow { color: var(--jg-color-text-tertiary); font-size: var(--jg-font-size-meta); }
h1 { margin: var(--jg-space-xs) 0; font-size: var(--jg-font-size-page-title); }
.page-head p, .scene-description { margin: 0; color: var(--td-text-color-secondary); }
.filters { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); align-items: flex-end; }
.filters label { min-width: 0; display: grid; gap: var(--jg-space-xs); color: var(--jg-color-text-tertiary); font-size: var(--jg-font-size-meta); }
.scene-description, .financial-notice { margin-block: var(--jg-space-md); }
.financial-cards, .batch-mobile-list :deep(.business-mobile-cards) { display: grid; gap: var(--jg-space-md); }
.financial-card {
  min-width: 0;
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-md);
  overflow-wrap: anywhere;
}
.financial-card header { display: flex; flex-wrap: wrap; justify-content: space-between; gap: var(--jg-space-sm); }
.financial-card dl { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--jg-space-sm); margin-bottom: 0; }
.financial-card dt { color: var(--jg-color-text-secondary); }
.financial-card dd { margin: 0; font-variant-numeric: tabular-nums; }
.form-actions { justify-content: flex-start; margin-top: var(--jg-space-md); }
.precheck-result { margin-top: var(--jg-space-md); }
.helper-text { margin: 0; color: var(--jg-color-text-tertiary); font-size: var(--jg-font-size-meta); }
.draft-table, .attachment-panel { margin-top: var(--jg-space-md); }
.upload-feedback { scroll-margin-block: var(--jg-space-md); }
.attachment-form { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--jg-space-sm); }
.attachment-target { display: flex; gap: var(--jg-space-sm); align-items: center; color: var(--jg-color-text-secondary); font-size: var(--jg-font-size-meta); }
.attachment-list { display: grid; gap: var(--jg-space-xs); margin: var(--jg-space-md) 0 0; padding-left: var(--jg-space-lg); color: var(--jg-color-text-secondary); }
@container jg-page (max-width: 620px) {
  .page-head, .filters { display: grid; grid-template-columns: minmax(0, 1fr); }
  .actions, .form-actions { justify-content: flex-start; }
}
@media (max-width: 720px) { .page-head, .detail-head { align-items: stretch; } .actions, .actions .t-button { width: 100%; } .filters label { min-width: 100%; } }
</style>
