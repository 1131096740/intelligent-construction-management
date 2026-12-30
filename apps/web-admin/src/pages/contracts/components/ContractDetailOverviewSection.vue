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
          :class="{ 'contract-terms__long': isLongTermLabel(item.label) }"
        >
          <dt>{{ item.label }}</dt>
          <dd :class="{ 'jg-readable-prose': isLongTermLabel(item.label) }">
            <JgStatusTag
              v-if="item.badgeTone && item.value"
              :label="item.value"
              :tone="item.badgeTone"
              size="small"
            />
            <template v-else>{{ item.value }}</template>
          </dd>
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
    <div
      v-if="isCompact"
      class="contract-bill-mobile"
    >
      <JgMobileRecordCard
        v-for="(row, rowIndex) in notionBillRows"
        :key="row.id"
        :title="mobileBillRowTitle(row, rowIndex)"
        :amount="mobileBillRowAmount(row)"
        :amount-label="mobileBillRowAmount(row) ? '含税合价' : ''"
        :facts="mobileBillRowFacts(row)"
      />
      <div
        v-if="billTotals.length"
        class="contract-bill-mobile__totals"
      >
        <div
          v-for="total in billTotals"
          :key="total.label"
          class="contract-bill-mobile__total-item"
        >
          <span>{{ total.label }}</span>
          <strong>{{ total.value }}</strong>
        </div>
      </div>
    </div>
    <div
      v-else
      class="jg-table-region jg-table-region--wide"
    >
      <t-table
        row-key="id"
        size="small"
        :columns="alignedBillColumns"
        :data="notionBillRows"
      >
        <template
          v-for="column in alignedBillColumns"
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
          <span
            v-else
            :class="{ 'contract-bill-cell--numeric': column.source.type === 'number' }"
          >{{ formatNotionBillCell(column.source, row.cells[column.source.id]) || '—' }}</span>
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
    <p class="contract-clauses jg-readable-prose">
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
      v-for="group in visibleDocumentGroups"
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
    <div
      v-if="inlineGalleryItems.length"
      class="contract-document-gallery"
      aria-label="合同附件与图片直接预览"
    >
      <JgInlineFileGallery
        :items="inlineGalleryItems"
        preview-reason="合同审批资料在线预览"
        download-reason="合同审批资料下载"
      />
    </div>
    <p
      v-if="!inlineGalleryItems.length && !visibleDocumentGroups.length"
      class="contract-document-empty"
    >
      暂无文件
    </p>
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
        :blob="documentPreview.blob"
        :context-label="documentPreview.name"
      />
    </section>
  </section>
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, ref, watch } from "vue";
import { formatNotionBillCell } from "@jiangkong/shared-domain";
import type { BusinessSummaryTone } from "../../../components/business-status-summary.config";
import JgCopyText from "../../../components/JgCopyText.vue";
import JgInlineFileGallery from "../../../components/JgInlineFileGallery.vue";
import JgMobileRecordCard, { type JgMobileRecordFact } from "../../../components/JgMobileRecordCard.vue";
import JgStatusTag from "../../../components/JgStatusTag.vue";
import { useCompactViewport } from "../../../composables/useCompactViewport";
import type { InlineFileGalleryItem } from "../../../lib/inline-file-gallery";

function isCopyableFactLabel(label: string) {
  return /(?:银行账号|开户行|账户名称|统一社会信用代码|税号|编号|单号)/.test(label);
}

function isMonoFactLabel(label: string) {
  return /(?:银行账号|统一社会信用代码|税号|编号|单号)/.test(label);
}

function isLongTermLabel(label: string) {
  return ["质量要求", "合同约定结算条款", "付款条款"].includes(label);
}

const ContinuousPdfPreview = defineAsyncComponent(
  () => import("../../../components/files/ContinuousPdfPreview.vue")
);

export interface ContractOverviewFact {
  label: string;
  value?: string;
  badgeTone?: BusinessSummaryTone;
}

export interface ContractOverviewSummary {
  parties: Array<{ label: string; facts: ContractOverviewFact[] }>;
  terms: ContractOverviewFact[];
}

export interface ContractOverviewBillColumn {
  colKey: string;
  title: string;
  width: number;
  align?: "left" | "right" | "center";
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
  blob?: Blob | null;
  type: "pdf" | "image";
  objectUrl: boolean;
}

const props = withDefaults(defineProps<{
  contractSummary: ContractOverviewSummary | null;
  baseInfo: ContractOverviewFact[];
  notionBillRows: ContractOverviewBillRow[];
  billColumns: ContractOverviewBillColumn[];
  billTotals: ContractOverviewFact[];
  extraClausesText: string;
  documentGroups: ContractOverviewDocumentGroup[];
  inlineGalleryItems?: InlineFileGalleryItem[];
  documentPreview: ContractOverviewPreview | null;
  documentBusy: boolean;
}>(), {
  inlineGalleryItems: () => []
});

const emit = defineEmits<{
  "open-document": [file: ContractOverviewDocument, download: boolean];
  "close-preview": [];
}>();

const activeDocumentKey = ref<string | null>(null);
const isCompact = useCompactViewport();

const alignedBillColumns = computed(() =>
  props.billColumns.map((column) => ({
    ...column,
    align: column.align ?? (column.source.type === "number" ? ("right" as const) : ("left" as const))
  }))
);

const visibleDocumentGroups = computed(() => {
  if (!props.inlineGalleryItems.length) {
    return props.documentGroups;
  }
  const galleryKeys = new Set<string>();
  const galleryFileIds = new Set<string>();
  for (const item of props.inlineGalleryItems) {
    if (item.id) galleryKeys.add(item.id);
    if (item.fileId) galleryFileIds.add(item.fileId);
  }
  return props.documentGroups
    .map((group) => ({
      ...group,
      files: group.files.filter((file) => {
        const key = `${file.source}:${file.id}`;
        return !galleryKeys.has(key) && !galleryKeys.has(file.id) && !galleryFileIds.has(file.id);
      })
    }))
    .filter((group) => group.files.length > 0);
});

function formatBillCellValue(
  column: ContractOverviewBillColumn,
  raw: unknown
): string {
  return formatNotionBillCell(
    column.source,
    raw as Parameters<typeof formatNotionBillCell>[1]
  );
}

function mobileBillRowTitle(row: ContractOverviewBillRow, rowIndex: number): string {
  const nameCol = props.billColumns.find((col) => col.source.systemKey === "name") ?? props.billColumns[0];
  if (!nameCol) return `第 ${rowIndex + 1} 项`;
  const formatted = formatBillCellValue(nameCol, row.cells[nameCol.source.id]);
  return formatted || `第 ${rowIndex + 1} 项`;
}

function mobileBillRowAmount(row: ContractOverviewBillRow): string | undefined {
  const amountCol = props.billColumns.find((col) => col.source.systemKey === "amountInclTax");
  if (!amountCol) return undefined;
  const formatted = formatBillCellValue(amountCol, row.cells[amountCol.source.id]);
  return formatted || undefined;
}

function mobileBillRowFacts(row: ContractOverviewBillRow): JgMobileRecordFact[] {
  const nameCol = props.billColumns.find((col) => col.source.systemKey === "name") ?? props.billColumns[0];
  return props.billColumns
    .filter((col) => col !== nameCol && col.source.systemKey !== "amountInclTax")
    .map((col) => {
      const value =
        col.source.type === "multi_select"
          ? multiSelectValues(row.cells[col.source.id]).join("、") || "—"
          : formatBillCellValue(col, row.cells[col.source.id]) || "—";
      return {
        key: col.colKey,
        label: col.title,
        value,
        mono: col.source.type === "number"
      };
    });
}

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
  max-inline-size: var(--jg-layout-readable-line);
  line-height: var(--jg-line-height-relaxed);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.contract-bill-cell--numeric {
  font-variant-numeric: tabular-nums lining-nums;
  white-space: nowrap;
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

.contract-document-list li > span {
  flex: 1 1 160px;
  min-width: 0;
  overflow-wrap: anywhere;
}

.contract-document-preview > .section-heading {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
}

.contract-document-preview > .section-heading h3 {
  flex: 1 1 180px;
  min-width: 0;
  margin: 0;
  overflow-wrap: anywhere;
}

.contract-document-empty {
  color: var(--jg-color-text-secondary);
}

.contract-document-gallery {
  margin-top: var(--jg-space-md);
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

.contract-bill-mobile {
  display: grid;
  gap: var(--jg-space-sm);
}

.contract-bill-mobile__totals {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-xs) var(--jg-space-md);
  padding: var(--jg-space-sm) var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
  font-size: var(--jg-font-size-meta);
}

.contract-bill-mobile__total-item {
  display: grid;
  gap: var(--jg-space-xs);
}

.contract-bill-mobile__total-item span {
  color: var(--jg-color-text-tertiary);
}

.contract-bill-mobile__total-item strong {
  color: var(--jg-color-text-primary);
  font-variant-numeric: tabular-nums lining-nums;
}

@media (max-width: 767px) {
  .contract-document-preview > .section-heading {
    flex-direction: column;
    align-items: flex-start;
  }

  .contract-document-preview > .section-heading h3 {
    flex: 0 0 auto;
    width: 100%;
  }
}
</style>
