<template>
  <section
    class="body-step"
    aria-label="生成和编辑正文"
  >
    <t-alert
      v-if="stale"
      theme="warning"
      message="第 1 步的核心信息、清单或额外条款已更新，当前正文仍保留您的手动版本。"
    >
      <template #operation>
        <div class="step-actions">
          <t-button
            size="small"
            variant="outline"
            :disabled="disabled || editor?.busy"
            @click="editor?.requestGenerate()"
          >
            按最新信息重新生成
          </t-button>
          <t-button
            size="small"
            variant="text"
            @click="$emit('keep-body')"
          >
            保留当前手改版
          </t-button>
        </div>
      </template>
    </t-alert>
    <ContractWordEditor
      v-if="versionId"
      :key="versionId"
      ref="editor"
      :contract-version-id="versionId"
      :form-revision="formRevision"
      :disabled="disabled"
      :prepare-form="prepareForm"
      hide-source-warning
      @dirty-change="$emit('dirty-change', $event)"
      @saved="(body, changed) => $emit('saved', body, changed)"
    />
    <t-alert
      v-else
      theme="info"
      message="先选择项目并填写合同名称，即可保存草稿和生成正文。"
    />
    <div class="step-actions">
      <t-button
        v-if="!versionId"
        theme="primary"
        :disabled="!canSave || disabled"
        @click="$emit('generate-initial')"
      >
        保存草稿并生成正文
      </t-button>
      <t-button
        theme="primary"
        variant="outline"
        :disabled="disabled"
        @click="$emit('next')"
      >
        下一步：上传乙方盖章件 →
      </t-button>
    </div>
  </section>
</template>

<script setup lang="ts">
import { ref } from "vue";
import ContractWordEditor from "./ContractWordEditor.vue";
import type { ContractRichBodyDocument } from "../../../api/contract-workbench.api";

defineProps<{
  versionId: string;
  formRevision: number;
  stale: boolean;
  canSave: boolean;
  disabled: boolean;
  prepareForm: () => Promise<boolean>;
}>();
defineEmits<{
  "dirty-change": [dirty: boolean];
  saved: [body: ContractRichBodyDocument, changed: boolean];
  "keep-body": [];
  "generate-initial": [];
  next: [];
}>();
const editor = ref<InstanceType<typeof ContractWordEditor>>();
</script>

<style scoped>
.body-step { display: grid; gap: var(--jg-space-md); min-width: 0; }
.step-actions { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: var(--jg-space-sm);
  padding: var(--jg-space-md) var(--jg-space-lg); background: var(--jg-color-bg-panel);
  border: 1px solid var(--jg-color-border); border-radius: var(--jg-radius-panel); }
</style>
