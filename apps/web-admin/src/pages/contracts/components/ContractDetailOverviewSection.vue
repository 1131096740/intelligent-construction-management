<template>
  <section class="content-panel overview-section">
    <header class="section-heading">
      <h2>合同基本信息</h2>
    </header>
    <template v-if="contractSummary">
      <div class="contract-parties">
        <section
          v-for="party in contractSummary.parties"
          :key="party.label"
        >
          <h3>{{ party.label }}</h3>
          <dl class="meta-grid">
            <div
              v-for="item in party.facts"
              :key="item.label"
            >
              <dt>{{ item.label }}</dt>
              <dd>
                <JgCopyText
                  v-if="isCopyableFactLabel(item.label)"
                  :text="item.value"
                  :label="item.label"
                  :mono="isMonoFactLabel(item.label)"
                />
                <template v-else>{{ item.value }}</template>
              </dd>
            </div>
          </dl>
        </section>
      </div>
      <dl class="meta-grid contract-terms">
        <div
          v-for="item in contractSummary.terms"
          :key="item.label"
          :class="{ 'contract-terms__long': ['质量要求', '结算方式', '付款条款'].includes(item.label) }"
        >
          <dt>{{ item.label }}</dt>
          <dd>{{ item.value }}</dd>
        </div>
      </dl>
    </template>
    <dl
      v-else
      class="meta-grid"
    >
      <div
        v-for="item in baseInfo"
        :key="item.label"
      >
        <dt>{{ item.label }}</dt>
        <dd>
          <JgCopyText
            v-if="isCopyableFactLabel(item.label)"
            :text="item.value"
            :label="item.label"
            :mono="isMonoFactLabel(item.label)"
          />
          <template v-else>{{ item.value }}</template>
        </dd>
      </div>
    </dl>
  </section>

  <section
    v-if="notionBillRows.length"
    class="content-panel"
  >
    <header class="section-heading">
      <h2>合同清单</h2>
    </header>
    <div class="jg-table-region jg-table-region--wide">
      <t-table
        row-key="id"
        size="small"
        :columns="billColumns"
        :data="notionBillRows"
        horizontal-scroll-affixed-bottom
      >
        <template
          v-for="column in billColumns"
          :key="column.colKey"
          #[column.colKey]="{ row }"
        >
          <t-space
            v-if="column.source.type === 'multi_select'"
            size="small"
            break-line
          >
            <t-tag
              v-for="option in multiSelectValues(row.cells[column.source.id])"
              :key="option"
              size="small"
              shape="round"
              variant="light"
              :theme="billOptionTheme(column.source.options, option)"
            >
              {{ option }}
            </t-tag>
          </t-space>
          <span v-else>{{ formatNotionBillCell(column.source, row.cells[column.source.id]) || '—' }}</span>
        </template>
        <template #footerSummary>
          <t-space
            size="small"
            break-line
          >
            <strong
              v-for="total in billTotals"
              :key="total.label"
            >{{ total.label }} {{ total.value }}</strong>
          </t-space>
        </template>
      </t-table>
    </div>
  </section>

  <section
    v-if="extraClausesText.trim()"
    class="content-panel content-panel--plain"
  >
    <header class="section-heading">
      <h2>补充条款</h2>
    </header>
    <p class="contract-clauses">
      {{ extraClausesText }}
    </p>
  </section>

  <section
    class="content-panel content-panel--plain"
    aria-label="合同文件与附件"
  >
    <header class="section-heading">
      <h2>合同文件与附件</h2>
    </header>
    <section
      v-for="group in documentGroups"
      :key="group.label"
      class="contract-document-group"
    >
      <h3>{{ group.label }}</h3>
      <ul
        v-if="group.files.length"
        class="contract-document-list"
      >
        <li
          v-for="file in group.files"
          :key="file.id"
        >
          <span>{{ file.name }}</span>
          <t-space size="small">
            <t-button
              v-if="file.previewType"
              size="small"
              theme="primary"
              variant="text"
              :aria-label="`预览 ${file.name}`"
              :loading="documentBusy && activeDocumentKey === `${file.id}:preview`"
              :disabled="documentBusy"
              @click="handleOpenDocument(file, false)"
            >
              预览
            </t-button>
            <t-button
              v-if="file.canDownload"
              size="small"
              theme="primary"
              variant="text"
              :aria-label="`下载 ${file.name}`"
              :loading="documentBusy && activeDocumentKey === `${file.id}:download`"
              :disabled="documentBusy"
              @click="handleOpenDocument(file, true)"
            >
              下载
            </t-button>
          </t-space>
        </li>
      </ul>
      <p
        v-else
        class="contract-document-empty"
      >
        暂无文件
      </p>
    </section>
    <section
      v-if="documentPreview"
      class="contract-document-preview"
      aria-label="合同文件预览"
    >
      <header class="section-heading">
        <h3>{{ documentPreview.name }}</h3>
        <t-button
          size="small"
          variant="text"
          @click="emit('close-preview')"
        >
          关闭预览
        </t-button>
      </header>
      <img
        v-if="documentPreview.type === 'image'"
        :src="documentPreview.url"
        :alt="documentPreview.name"
      >
      <ContinuousPdfPreview
        v-else
        :url="documentPreview.url"
        :context-label="documentPreview.name"
      />
    </section>
  </section>
</template>

<script setup lang="ts">
import { defineAsyncComponent, ref, watch } from "vue";
import { formatNotionBillCell } from "@jiangkong/shared-domain";
import JgCopyText from "../../../components/JgCopyText.vue";

function isCopyableFactLabel(label: string) {
  return /(?:银行账号|开户行|账户名称|统一社会信用代码|税号|编号|单号)/.test(label);
}

function isMonoFactLabel(label: string) {
  return /(?:银行账号|统一社会信用代码|税号|编号|单号)/.test(label);
}

const ContinuousPdfPreview = defineAsyncComponent(
  () => import("../../../components/files/ContinuousPdfPreview.vue")
);

export interface ContractOverviewFact {
  label: string;
  value?: string;
}

export interface ContractOverviewSummary {
  parties: Array<{ label: string; facts: ContractOverviewFact[] }>;
  terms: ContractOverviewFact[];
}

export interface ContractOverviewBillColumn {
  colKey: string;
  title: string;
  width: number;
  source: Parameters<typeof formatNotionBillCell>[0];
}

export interface ContractOverviewBillRow {
  id: string;
  cells: Record<string, unknown>;
}

export interface ContractOverviewDocument {
  id: string;
  name: string;
  source: "body" | "simple" | "scan" | "formal";
  canDownload: boolean;
  previewType?: "pdf" | "image";
}

export interface ContractOverviewDocumentGroup {
  label: string;
  files: ContractOverviewDocument[];
}

export interface ContractOverviewPreview {
  name: string;
  url: string;
  type: "pdf" | "image";
  objectUrl: boolean;
}

const props = defineProps<{
  contractSummary: ContractOverviewSummary | null;
  baseInfo: ContractOverviewFact[];
  notionBillRows: ContractOverviewBillRow[];
  billColumns: ContractOverviewBillColumn[];
  billTotals: ContractOverviewFact[];
  extraClausesText: string;
  documentGroups: ContractOverviewDocumentGroup[];
  documentPreview: ContractOverviewPreview | null;
  documentBusy: boolean;
}>();

const emit = defineEmits<{
  "open-document": [file: ContractOverviewDocument, download: boolean];
  "close-preview": [];
}>();

const activeDocumentKey = ref<string | null>(null);

watch(
  () => props.documentBusy,
  (busy) => {
    if (!busy) activeDocumentKey.value = null;
  }
);

function handleOpenDocument(file: ContractOverviewDocument, download: boolean) {
  activeDocumentKey.value = `${file.id}:${download ? "download" : "preview"}`;
  emit("open-document", file, download);
}

const billTagThemes = ["primary", "success", "warning", "danger"] as const;

function billOptionTheme(options: string[] | undefined, option: string) {
  const index = options?.indexOf(option) ?? -1;
  return billTagThemes[index < 0
    ? [...option].reduce((sum, character) => sum + (character.codePointAt(0) ?? 0), 0) % billTagThemes.length
    : index % billTagThemes.length];
}

function multiSelectValues(value: unknown): string[] {
  return Array.isArray(value) ? value.map((item) => String(item)) : [];
}
</script>

<style scoped>
.contract-parties {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, var(--jg-layout-template-card-min-width)), 1fr));
  gap: var(--jg-space-md);
}

.contract-parties > section {
  padding: var(--jg-space-md);
  background: var(--jg-color-bg-muted);
  border-radius: var(--jg-radius-panel);
}

.contract-parties h3,
.contract-document-group h3,
.contract-document-preview h3 {
  margin: 0 0 var(--jg-space-xs);
  font-size: var(--jg-font-size-body);
}

.meta-grid.contract-terms {
  margin-top: var(--jg-space-md);
}

.contract-terms__long {
  grid-column: 1 / -1;
}

.contract-terms__long dd,
.contract-clauses {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.contract-clauses,
.contract-document-empty {
  margin: 0;
}

.contract-document-group + .contract-document-group,
.contract-document-preview {
  margin-top: var(--jg-space-md);
  padding-top: var(--jg-space-md);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border);
}

.contract-document-list {
  list-style: none;
  margin: 0;
  padding: 0;
}

.contract-document-list li {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  overflow-wrap: anywhere;
}

.contract-document-empty {
  color: var(--jg-color-text-secondary);
}

.contract-document-preview img {
  max-width: 100%;
  max-height: 65vh;
  object-fit: contain;
}

.contract-pdf-preview {
  width: 100%;
  min-height: 50vh;
  border: 0;
}
</style>
