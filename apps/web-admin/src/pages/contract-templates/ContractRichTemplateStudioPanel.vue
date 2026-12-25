<template>
  <section
    class="studio"
    aria-label="合同正文模板工作室"
  >
    <t-alert
      theme="info"
      message="工作台第 1 步的多维清单和补充条款会自动写入合同正文及 A4 PDF。已保存的正文和归档文件保留原内容。"
    />
    <t-alert
      v-if="error"
      theme="error"
      :message="error"
    />
    <t-button
      v-if="error && !definitions.length"
      :loading="loading"
      @click="load"
    >
      读取合同正文模板
    </t-button>
    <t-loading
      v-if="loading && !definitions.length"
      :delay="200"
      text="正在读取合同正文模板"
    />
    <template v-if="selected && form">
      <label class="studio-field">
        <span>模板</span>
        <t-select
          v-model="selectedKey"
          :options="options"
          :disabled="busy"
        />
      </label>
      <t-space
        size="small"
        align="center"
        break-line
      >
        <t-tag
          variant="light"
          :theme="selected.customized ? 'success' : 'default'"
        >
          {{ selected.customized ? "已发布自定义版本" : "使用内置模板" }}
        </t-tag>
        <t-tag
          v-if="dirty"
          variant="light"
          theme="warning"
        >
          修改未发布
        </t-tag>
      </t-space>
      <label class="studio-field">
        <span>模板标题</span>
        <t-input
          v-model="form.title"
          :maxlength="200"
          :disabled="busy"
        />
      </label>
      <label class="studio-field">
        <span>合同开头</span>
        <t-textarea
          v-model="form.introduction"
          :maxlength="3000"
          :autosize="{ minRows: 2, maxRows: 6 }"
          :disabled="busy"
        />
      </label>
      <section class="studio">
        <h3>标准条款</h3>
        <t-card
          v-for="(clause, index) in form.clauses"
          :key="index"
          size="small"
        >
          <div class="studio">
            <label class="studio-field">
              <span>条款标题</span>
              <t-input
                v-model="clause[0]"
                :maxlength="120"
                :disabled="busy"
              />
            </label>
            <label class="studio-field">
              <span>条款内容</span>
              <t-textarea
                v-model="clause[1]"
                :maxlength="5000"
                :autosize="{ minRows: 2, maxRows: 8 }"
                :disabled="busy"
              />
            </label>
            <t-button
              variant="text"
              :disabled="busy"
              @click="form.clauses.splice(index, 1)"
            >
              移除条款
            </t-button>
          </div>
        </t-card>
        <t-button
          variant="outline"
          :disabled="busy || form.clauses.length >= 20"
          @click="form.clauses.push(['', ''])"
        >
          添加条款
        </t-button>
      </section>
      <label class="studio-field">
        <span>签署说明</span>
        <t-textarea
          v-model="form.signatureNote"
          :maxlength="1000"
          :disabled="busy"
        />
      </label>
      <t-space class="jg-responsive-actions">
        <t-button
          variant="outline"
          :loading="operation === 'preview'"
          :disabled="busy || !valid"
          @click="preview"
        >
          实时预览样稿 A4 PDF
        </t-button>
        <t-button
          theme="primary"
          :disabled="busy || !dirty || !valid"
          @click="writeError = ''; confirmation = 'publish'"
        >
          保存并发布
        </t-button>
        <t-button
          variant="outline"
          :disabled="busy || !selected.customized"
          @click="writeError = ''; confirmation = 'reset'"
        >
          重置为默认模板
        </t-button>
        <t-popconfirm
          content="重新读取会放弃本页未发布的修改。"
          confirm-btn="重新读取"
          cancel-btn="保留修改"
          @confirm="load"
        >
          <t-button
            variant="text"
            :disabled="busy"
          >
            重新读取已发布版本
          </t-button>
        </t-popconfirm>
      </t-space>
    </template>
  </section>
  <SensitiveActionDialog
    :model-value="confirmation !== null"
    :title="confirmation === 'reset' ? '恢复内置模板？' : '发布合同正文模板？'"
    :description="confirmation === 'reset' ? '后续生成正文时将使用内置条款。' : '后续生成正文时将使用这次发布的条款。'"
    :confirm-text="confirmation === 'reset' ? '确认恢复' : '确认发布'"
    :confirm-theme="confirmation === 'reset' ? 'danger' : 'primary'"
    :loading="operation === 'write'"
    :error="writeError"
    @update:model-value="value => { if (!value) { confirmation = null; writeError = ''; } }"
    @confirm="write"
  />
  <t-dialog
    attach="body"
    :visible="Boolean(previewUrl)"
    header="合同正文样张"
    width="min(960px, 94vw)"
    :footer="false"
    :destroy-on-close="true"
    @close="closePreview"
  >
    <ContinuousPdfPreview
      v-if="previewUrl"
      :url="previewUrl"
      :blob="previewBlob"
      context-label="合同正文样张 PDF"
      :allow-download="true"
      download-label="下载 PDF"
      @download="downloadPreviewBlob"
    />
  </t-dialog>
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref, shallowRef } from "vue";
import { saveBlob } from "../../api/core-flow-read.api";
import { toastSuccess } from "../../lib/feedback-toast";
import { useUnsavedChangesGuard } from "../../lib/use-unsaved-changes-guard";
import {
  getContractRichTemplateEditCapability, listContractRichTemplates, previewContractRichTemplate,
  publishContractRichTemplate, resetContractRichTemplate,
  type ContractHtmlTemplateKey, type ContractRichTemplateContent, type ContractRichTemplateDefinition
} from "../../api/contract-workbench.api";
import { formatUnknownApiError } from "../../api/error-message";
import SensitiveActionDialog from "../../components/SensitiveActionDialog.vue";
import { richContractTypeLabels } from "../contracts/contract-detail.config";

const ContinuousPdfPreview = defineAsyncComponent(() => import("../../components/files/ContinuousPdfPreview.vue"));

const definitions = ref<ContractRichTemplateDefinition[]>([]);
const drafts = ref<Partial<Record<ContractHtmlTemplateKey, ContractRichTemplateContent>>>({});
const selectedKey = ref<ContractHtmlTemplateKey>("material_purchase");
const loading = ref(false);
const error = ref("");
const writeError = ref("");
const operation = ref<"preview" | "write" | null>(null);
const confirmation = ref<"publish" | "reset" | null>(null);
const previewUrl = ref("");
const previewBlob = shallowRef<Blob | null>(null);
let active = true;
const selected = computed(() => definitions.value.find(item => item.key === selectedKey.value));
const options = computed(() => definitions.value.map(item => ({ value: item.key, label: richContractTypeLabels[item.key] })));
const form = computed(() => drafts.value[selectedKey.value]);
const busy = computed(() => loading.value || operation.value !== null);
const valid = computed(() => Boolean(form.value?.title.trim() &&
  form.value.clauses.every(([title, body]) => title.trim() && body.trim())));
const dirty = computed(() => JSON.stringify(form.value) !== JSON.stringify(selected.value?.content));
const hasAnyUnsavedDraft = computed(() =>
  definitions.value.some(
    (definition) =>
      drafts.value[definition.key] &&
      JSON.stringify(drafts.value[definition.key]) !== JSON.stringify(definition.content)
  )
);
useUnsavedChangesGuard({
  isDirty: hasAnyUnsavedDraft,
  message: "合同正文模板有未发布的修改，离开后修改将丢失，确定要离开吗？"
});

function copy(content: ContractRichTemplateContent): ContractRichTemplateContent {
  return { ...content, clauses: content.clauses.map(([title, body]) => [title, body]) };
}

async function load() {
  if (busy.value) return;
  loading.value = true;
  error.value = "";
  try {
    definitions.value = await listContractRichTemplates();
    for (const definition of definitions.value) {
      drafts.value[definition.key] = copy(definition.content);
    }
  } catch (failure) {
    error.value = formatUnknownApiError(failure, "读取合同正文模板失败，请重试");
  } finally {
    loading.value = false;
  }
}

async function publishWithCapability(definition: ContractRichTemplateDefinition, content: ContractRichTemplateContent) {
  const capability = await getContractRichTemplateEditCapability();
  const operationAllowed = capability.canEdit;
  if (!operationAllowed) throw new Error("当前账号无权维护合同正文模板");
  return publishContractRichTemplate(definition.key, definition.revision, content);
}

async function resetWithCapability(definition: ContractRichTemplateDefinition) {
  const capability = await getContractRichTemplateEditCapability();
  const operationAllowed = capability.canEdit;
  if (!operationAllowed) throw new Error("当前账号无权维护合同正文模板");
  return resetContractRichTemplate(definition.key, definition.revision);
}

async function previewWithCapability(key: ContractHtmlTemplateKey, content: ContractRichTemplateContent) {
  const capability = await getContractRichTemplateEditCapability();
  const operationAllowed = capability.canEdit;
  if (!operationAllowed) throw new Error("当前账号无权维护合同正文模板");
  return previewContractRichTemplate(key, content);
}

async function write() {
  const definition = selected.value;
  const content = form.value;
  const action = confirmation.value;
  if (!definition || !content || !action || busy.value) return;
  operation.value = "write";
  writeError.value = "";
  try {
    const updated = action === "publish"
      ? await publishWithCapability(definition, content)
      : await resetWithCapability(definition);
    definitions.value = definitions.value.map(item => item.key === updated.key ? updated : item);
    drafts.value[updated.key] = copy(updated.content);
    confirmation.value = null;
    toastSuccess(action === "publish" ? "合同正文模板已发布" : "已恢复内置模板");
  } catch (failure) {
    writeError.value = formatUnknownApiError(failure, "合同正文模板未保存，请核对后重试");
  } finally {
    operation.value = null;
  }
}

async function preview() {
  if (!form.value || busy.value) return;
  operation.value = "preview";
  error.value = "";
  try {
    const blob = await previewWithCapability(selectedKey.value, form.value);
    if (active) {
      closePreview();
      previewBlob.value = blob;
      previewUrl.value = URL.createObjectURL(blob);
    }
  } catch (failure) {
    error.value = formatUnknownApiError(failure, "生成合同正文样张失败，请重试");
  } finally {
    operation.value = null;
  }
}

function downloadPreviewBlob() {
  if (!previewBlob.value) return;
  const label = richContractTypeLabels[selectedKey.value] || "合同正文样张";
  saveBlob(previewBlob.value, `${label}-样张.pdf`);
}

function closePreview() {
  if (previewUrl.value) URL.revokeObjectURL(previewUrl.value);
  previewUrl.value = "";
  previewBlob.value = null;
}

onMounted(load);
onBeforeUnmount(() => {
  active = false;
  closePreview();
});
</script>

<style scoped>
.studio,
.studio-field {
  display: grid;
  gap: var(--jg-space-sm);
}

.studio h3 {
  margin: 0;
}
</style>
