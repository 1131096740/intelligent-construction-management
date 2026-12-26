<template>
  <section
    class="word-editor"
    aria-label="合同正文"
    @keydown="handleShortcut"
  >
    <div class="word-actions">
      <t-select
        v-model="templateKey"
        aria-label="合同正文模板"
        :options="templates"
        :disabled="!editable || busy"
      />
      <t-button
        theme="primary"
        variant="outline"
        :loading="operation === 'generate'"
        :disabled="!editable || busy"
        @click="requestGenerate"
      >
        {{ body ? "重新生成正文" : "一键生成正文" }}
      </t-button>
      <t-button
        theme="primary"
        :loading="operation === 'save'"
        :disabled="!editable || !dirty || busy"
        @click="saveBody"
      >
        保存正文
      </t-button>
      <t-button
        variant="outline"
        :loading="operation === 'preview'"
        :disabled="!body || busy || (dirty && !editable)"
        @click="requestPdf(false)"
      >
        预览 PDF
      </t-button>
      <t-button
        variant="outline"
        :loading="operation === 'download'"
        :disabled="!body || busy || (dirty && !editable)"
        @click="requestPdf(true)"
      >
        生成并下载合同正文 PDF
      </t-button>
    </div>

    <p
      v-if="body || loading"
      class="word-status"
      role="status"
    >
      <template v-if="body">
        <strong v-if="dirty">正文有未保存修改</strong>
        <span v-else>正文已保存</span>
        <span>第 {{ body.revision }} 版</span>
        <span>保存于 {{ savedAt }}</span>
      </template>
      <span v-else>正在读取合同正文…</span>
    </p>

    <t-alert
      v-if="formChanged && !hideSourceWarning"
      theme="warning"
      message="合同关键信息已更新，可点击「重新生成正文」同步最新信息，或直接在下方手动调整。"
    />
    <t-alert
      v-if="error"
      theme="error"
      :message="error"
    />
    <t-button
      v-if="loadFailed"
      variant="outline"
      :disabled="busy"
      @click="refreshBody"
    >
      重新读取正文
    </t-button>
    <p
      v-if="!body && !loading && !error"
      class="word-status"
    >
      {{ editable ? "填写合同关键信息后，可生成并编辑合同正文。" : "当前合同还没有在线正文。" }}
    </p>
    <p
      v-if="pdfDownloaded"
      class="word-status"
      role="status"
    >
      已下载合同正文，可打印并交由乙方盖章后回传。
    </p>

    <div
      v-show="body"
      class="word-document"
    >
      <div
        v-if="editable"
        class="word-toolbar"
        role="toolbar"
        aria-label="正文格式"
      >
        <t-select
          :value="heading"
          aria-label="段落样式"
          size="small"
          :options="headings"
          :disabled="busy"
          @change="setHeading"
        />
        <div
          v-for="group in toolbar"
          :key="group[0].label"
          class="word-toolbar-group"
        >
          <t-button
            v-for="control in group"
            :key="control.label"
            size="small"
            :variant="control.active ? 'outline' : 'text'"
            :theme="control.active ? 'primary' : 'default'"
            :aria-pressed="control.active"
            :disabled="busy || control.available === false"
            @mousedown="retainToolbarSelection"
            @click="control.run()"
          >
            {{ control.label }}
          </t-button>
        </div>
      </div>
      <div class="word-desk">
        <EditorContent
          class="word-paper"
          :editor="editor"
        />
      </div>
    </div>

    <t-dialog
      attach="body"
      v-model:visible="confirmGenerate"
      header="重新生成合同正文"
      body="重新生成会用当前合同资料替换整份正文，手工修改将被覆盖。确定重新生成吗？"
      confirm-btn="确认重新生成"
      cancel-btn="保留当前正文"
      @confirm="generateBody"
    />
    <t-dialog
      attach="body"
      :visible="Boolean(previewUrl)"
      header="合同正文打印预览"
      width="min(960px, 94vw)"
      :footer="false"
      :destroy-on-close="true"
      @close="closePreview"
    >
      <ContinuousPdfPreview
        v-if="previewUrl"
        :url="previewUrl"
        :blob="previewBlob"
        context-label="合同正文 PDF 打印预览"
        :allow-download="true"
        download-label="下载 PDF"
        @download="downloadPreviewPdf"
      />
    </t-dialog>
  </section>
</template>

<script setup lang="ts">
import { defineAsyncComponent } from "vue";
import { EditorContent } from "@tiptap/vue-3";
import type { ContractRichBodyDocument } from "../../../api/contract-workbench.api";
import { useUnsavedChangesGuard } from "../../../lib/use-unsaved-changes-guard";
import { useContractWordEditor } from "./use-contract-word-editor";

const ContinuousPdfPreview = defineAsyncComponent(() => import("../../../components/files/ContinuousPdfPreview.vue"));

const props = defineProps<{
  contractVersionId: string;
  formRevision: number;
  disabled?: boolean;
  hideSourceWarning?: boolean;
  prepareForm?: () => Promise<boolean>;
  /** Enable standalone route/beforeunload guard when not already wrapped by a parent form guard. */
  guardUnsaved?: boolean;
}>();
const emit = defineEmits<{ "dirty-change": [dirty: boolean]; saved: [document: ContractRichBodyDocument, formChanged: boolean] }>();

const {
  body, templateKey, formChanged, loading, loadFailed, dirty, error, operation, confirmGenerate, previewUrl, previewBlob,
  pdfDownloaded, editable, busy, editor, toolbar, heading, savedAt, templates, headings,
  setHeading, refreshBody, requestGenerate, generateBody, saveBody, handleShortcut, requestPdf, downloadPreviewPdf, closePreview
} = useContractWordEditor(props, emit);

useUnsavedChangesGuard({
  isDirty: () => Boolean(props.guardUnsaved && editable.value && dirty.value),
  message: "合同正文有未保存的修改，离开后修改将丢失，确定要离开吗？",
  guardRoute: Boolean(props.guardUnsaved)
});

function retainToolbarSelection(event: MouseEvent) {
  event.preventDefault();
}

defineExpose({ saveBody, requestGenerate, requestPdf, body, busy });
</script>

<style scoped>
.word-editor {
  --contract-paper-width: 210mm;
  --contract-paper-height: 297mm;
  --contract-paper-block-margin: 25mm;
  --contract-paper-inline-margin: 30mm;
  display: grid;
  gap: var(--jg-space-sm);
  min-width: 0;
}

.word-actions,
.word-status,
.word-toolbar,
.word-toolbar-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
}

.word-actions :deep(.t-select__wrap) { width: min(100%, 12rem); min-width: 0; }
.word-toolbar :deep(.t-select__wrap) { width: 7.5rem; min-width: 0; }

.word-status {
  margin: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--td-font-size-body-small);
}

.word-document {
  border: 1px solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  overflow: hidden;
}

.word-toolbar {
  padding: var(--jg-space-xs);
  border-bottom: 1px solid var(--jg-color-border);
  background: var(--jg-color-bg-panel);
}

.word-toolbar-group {
  padding-inline-end: var(--jg-space-xs);
  border-inline-end: 1px solid var(--jg-color-border);
}

.word-desk {
  padding: var(--jg-space-md);
  background: var(--jg-color-bg-page);
}

.word-paper {
  box-sizing: border-box;
  width: var(--contract-paper-width);
  min-height: var(--contract-paper-height);
  max-width: 100%;
  margin-inline: auto;
  border: 1px solid var(--jg-color-border);
  background: var(--jg-color-bg-panel);
  filter: drop-shadow(var(--jg-shadow-paper));
  color: var(--jg-color-text-primary);
  font-family: "Liberation Serif", "Times New Roman", "仿宋_GB2312", "FangSong_GB2312", "FangSong", "STFangsong", "Source Han Serif SC", "Noto Serif CJK SC", "Noto Serif SC", "Songti SC", "Noto Sans SC", "Noto Sans CJK SC", "PingFang SC", serif;
  font-size: 14pt;
  line-height: 25pt;
  font-synthesis: weight style;
}

.word-paper :deep(.tiptap) {
  min-height: calc(var(--contract-paper-height) - 2px);
  padding: clamp(var(--jg-space-md), 5vw, var(--contract-paper-block-margin))
    clamp(var(--jg-space-sm), 4vw, var(--contract-paper-inline-margin));
  overflow-wrap: break-word;
}
.word-paper :deep(.tiptap:focus-visible) { outline: 2px solid var(--td-brand-color); outline-offset: -2px; }
.word-paper :deep(h1) {
  font-family: "Liberation Serif", "Times New Roman", "方正小标宋简体", "FZXiaoBiaoSong-B05S", "Source Han Serif SC", "Noto Serif CJK SC", "Noto Serif SC", "Songti SC", "STSong", "SimSun", "Noto Sans SC", "Noto Sans CJK SC", "PingFang SC", serif;
  font-size: 22pt;
  font-weight: 400;
  line-height: 25pt;
  text-align: center;
  text-indent: 0;
  margin: 0 0 12pt;
}
.word-paper :deep(h2) {
  font-family: "Liberation Sans", "Times New Roman", "方正黑体简体", "FZHei-B01S", "黑体", "SimHei", "Source Han Sans SC", "Noto Sans CJK SC", "Noto Sans SC", "WenQuanYi Zen Hei", "Heiti SC", "STHeiti", "PingFang SC", sans-serif;
  font-size: 14pt;
  font-weight: 400;
  line-height: 25pt;
  text-indent: 2em;
  margin: 6pt 0 0;
}
.word-paper :deep(h3) {
  font-family: "Liberation Serif", "Times New Roman", "楷体_GB2312", "KaiTi_GB2312", "KaiTi", "LXGW WenKai", "Kaiti SC", "STKaiti", "Source Han Serif SC", "Noto Serif CJK SC", "Noto Serif SC", "Noto Sans SC", "Noto Sans CJK SC", "PingFang SC", serif;
  font-size: 14pt;
  font-weight: 400;
  line-height: 25pt;
  text-indent: 2em;
  margin: 0;
}
.word-paper :deep(p) {
  margin: 0;
  text-indent: 2em;
  text-align: justify;
  text-justify: inter-ideograph;
  line-break: strict;
  line-height: 25pt;
}
.word-paper :deep(.contract-meta) { text-indent: 0; text-align: left; }
.word-paper :deep(ol),
.word-paper :deep(ul) { padding-left: 2em; margin: 0; }
.word-paper :deep(li) { line-height: 25pt; text-align: justify; }
.word-paper :deep(li p) { text-indent: 0; }
.word-paper :deep(table) {
  width: 100%;
  table-layout: fixed;
  border-collapse: collapse;
  margin: 6pt 0;
  font-size: 10.5pt;
  line-height: 1.4;
}
.word-paper :deep(th),
.word-paper :deep(td) { border: 1px solid var(--jg-color-border); padding: var(--jg-space-xs); vertical-align: middle; }
.word-paper :deep(th) { background: var(--jg-color-bg-muted); font-weight: 700; text-align: center; }
.word-paper :deep(td p),
.word-paper :deep(th p) { margin: 0; text-indent: 0; line-height: 1.4; text-align: left; }
.word-paper :deep(th p) { text-align: center; }
.word-paper :deep(.info-table tr > :first-child),
.word-paper :deep(.info-table tr > :first-child p) { text-align: center; }
.word-paper :deep(.info-table td),
.word-paper :deep(.info-table td p) { font-variant-numeric: tabular-nums lining-nums; }
.word-paper :deep(.info-table td.num-col),
.word-paper :deep(.info-table p.num-col) { text-align: right; white-space: nowrap; overflow-wrap: normal; font-variant-numeric: tabular-nums lining-nums; }
.word-paper :deep(.bill-table) { font-size: 9pt; }
.word-paper :deep(.bill-table td.num-col),
.word-paper :deep(.bill-table p.num-col) { text-align: right; white-space: nowrap; overflow-wrap: normal; font-variant-numeric: tabular-nums lining-nums; }
.word-paper :deep(.bill-table td.center-col),
.word-paper :deep(.bill-table p.center-col) { text-align: center; white-space: nowrap; overflow-wrap: normal; }
.word-paper :deep(.bill-table:not(.notion-bill-table) tr > :first-child),
.word-paper :deep(.bill-table:not(.notion-bill-table) tr > :first-child p) { text-align: center; font-variant-numeric: tabular-nums lining-nums; }
.word-paper :deep(.bill-table:not(.notion-bill-table) tbody td:nth-child(n+5)),
.word-paper :deep(.bill-table:not(.notion-bill-table) tbody td:nth-child(n+5) p),
.word-paper :deep(.bill-table:not(.notion-bill-table) tfoot td:nth-child(n+5)),
.word-paper :deep(.bill-table:not(.notion-bill-table) tfoot td:nth-child(n+5) p) { text-align: right; font-variant-numeric: tabular-nums lining-nums; }
.word-paper :deep(.notion-bill-table) { font-size: 8.5pt; line-height: 1.35; }
.word-paper :deep(.notion-bill-table th),
.word-paper :deep(.notion-bill-table td) { padding: 1.2mm 0.8mm; vertical-align: middle; }
.word-paper :deep(.notion-bill-table td.num-col),
.word-paper :deep(.notion-bill-table p.num-col) { text-align: right; white-space: nowrap; overflow-wrap: normal; font-variant-numeric: tabular-nums lining-nums; }
.word-paper :deep(.notion-bill-table td.center-col),
.word-paper :deep(.notion-bill-table p.center-col) { text-align: center; white-space: nowrap; overflow-wrap: normal; }
.word-paper :deep(.signature-table) { font-size: 12pt; line-height: 24pt; }
.word-paper :deep(.signature-table td) { height: 42mm; vertical-align: top; }
.word-paper :deep(.signature-table p) { text-indent: 0; line-height: 24pt; text-align: left; }
.word-paper :deep(.selectedCell) { outline: 2px solid var(--td-brand-color); outline-offset: -2px; }
.word-paper :deep(.contract-page-break) { border-top: 1px dashed var(--jg-color-border); margin: var(--jg-space-md) 0; }

@media (max-width: 767px) {
  .word-desk {
    padding: var(--jg-space-xs);
    overflow-x: auto;
    -webkit-overflow-scrolling: touch;
  }

  .word-paper :deep(.tableWrapper) {
    max-width: 100%;
    overflow-x: auto;
    -webkit-overflow-scrolling: touch;
  }

  .word-paper :deep(table) {
    display: block;
    max-width: 100%;
    overflow-x: auto;
    -webkit-overflow-scrolling: touch;
    table-layout: auto;
  }

  .word-paper :deep(.notion-bill-table th),
  .word-paper :deep(.notion-bill-table td) {
    min-width: 64px;
  }
}
</style>
