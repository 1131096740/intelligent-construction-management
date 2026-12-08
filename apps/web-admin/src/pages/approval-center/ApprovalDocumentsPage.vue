<template>
  <section class="approval-documents jg-responsive-ledger">
    <BusinessPageHeader title="审批单留存" />
    <div
      v-if="error"
      class="document-error"
    >
      <t-alert
        theme="error"
        :message="error"
      />
      <t-button
        variant="outline"
        @click="load(nextCursor !== null)"
      >
        重试
      </t-button>
    </div>
    <t-alert
      v-if="downloadError"
      theme="error"
      :message="downloadError"
    />
    <section
      class="document-records jg-ledger-card"
      aria-labelledby="retained-documents-title"
      :aria-busy="loading"
    >
      <div class="jg-ledger-card__tabs document-records__head">
        <h2 id="retained-documents-title">
          已审批单据
        </h2>
        <span class="document-meta">共 {{ visibleItems.length }} 份</span>
      </div>
      <div class="jg-ledger-card__toolbar document-records__toolbar">
        <label class="document-filter document-filter--search">
          <span class="filter-label">搜索审批单</span>
          <t-input
            v-model="search"
            clearable
            placeholder="搜索事项、项目、单号、提交人或往来单位"
          />
        </label>
        <div class="document-filter document-filter--select">
          <t-select
            v-model="selectedDocType"
            clearable
            placeholder="全部单据类型"
            :options="docTypeOptions"
          />
        </div>
        <div class="document-filter document-filter--select">
          <t-select
            v-model="selectedProject"
            clearable
            filterable
            placeholder="全部所属项目"
            :options="projectOptions"
          />
        </div>
        <div class="document-filter document-filter--select">
          <t-select
            v-model="selectedApplicant"
            clearable
            filterable
            placeholder="全部提交人"
            :options="applicantOptions"
          />
        </div>
        <div class="document-filter document-filter--date">
          <t-date-range-picker
            v-model="dateRange"
            clearable
            value-type="YYYY-MM-DD"
            :placeholder="['开始日期', '结束日期']"
          />
        </div>
        <t-button
          v-if="hasActiveFilters"
          variant="text"
          size="small"
          @click="resetFilters"
        >
          重置
        </t-button>
      </div>
      <div
        v-if="selectedItems.length"
        class="document-batch-bar"
        role="region"
        aria-label="批量审批单操作"
      >
        <span class="document-batch-bar__count">
          已选 <strong>{{ selectedItems.length }}</strong> 份审批单（单次最多合并 50 份）
        </span>
        <div class="document-batch-bar__actions">
          <t-button
            theme="primary"
            variant="base"
            size="small"
            :loading="batchBusy === 'print'"
            :disabled="batchBusy !== null"
            @click="batchExport('print')"
          >
            批量合并打印
          </t-button>
          <t-button
            theme="primary"
            variant="outline"
            size="small"
            :loading="batchBusy === 'download'"
            :disabled="batchBusy !== null"
            @click="batchExport('download')"
          >
            批量合并下载 PDF
          </t-button>
          <t-button
            variant="text"
            size="small"
            :disabled="batchBusy !== null"
            @click="selectedIds = []"
          >
            清空已选
          </t-button>
        </div>
      </div>
      <p
        v-if="loading && !visibleItems.length"
        class="document-status"
        role="status"
      >
        正在读取审批单…
      </p>
      <div
        v-else-if="!visibleItems.length && !error"
        class="document-empty"
      >
        <t-empty
          :title="hasActiveFilters ? '没有匹配的审批单' : '暂无可留存的审批单'"
        />
      </div>
      <div
        v-if="visibleItems.length"
        class="document-table-wrap jg-table-region jg-table-region--wide"
      >
        <t-table
          class="document-table jg-ledger-card__table"
          row-key="id"
          size="small"
          :columns="columns"
          :data="visibleItems"
          :selected-row-keys="selectedIds"
          table-layout="fixed"
          :horizontal-scroll-affixed-bottom="true"
          @select-change="handleSelectChange"
        >
          <template #subject="{ row }">
            <t-button
              v-if="row.available"
              class="preview-link"
              theme="primary"
              variant="text"
              aria-haspopup="dialog"
              @click="openPreview(row, $event)"
            >
              {{ row.summary?.subject || row.title }}
            </t-button>
            <span v-else>{{ row.summary?.subject || row.title }}</span>
          </template>
          <template #project="{ row }">
            {{ row.summary?.projectName || "—" }}
          </template>
          <template #document="{ row }">
            <div class="document-identity">
              <span>{{ row.title }}</span>
              <span class="document-meta jg-mono-code">{{ row.code }}</span>
            </div>
          </template>
          <template #people="{ row }">
            <div class="document-identity">
              <span>{{ row.applicantName || "—" }}</span>
              <span
                v-if="handlerDisplayName(row)"
                class="document-meta"
              >经办：{{ handlerDisplayName(row) }}</span>
            </div>
          </template>
          <template #amount="{ row }">
            <div v-if="row.summary?.amount" class="document-amount">
              <strong>{{ row.summary.amount.value }}</strong>
              <span class="document-meta">{{ row.summary.amount.label }}</span>
            </div>
            <span v-else>—</span>
          </template>
          <template #details="{ row }">
            <dl v-if="row.summary?.contractTypeKey || row.summary?.details?.length" class="document-facts">
              <div v-if="row.summary.contractTypeKey">
                <dt>合同类型</dt><dd>{{ contractTypeLabel(row.summary.contractTypeKey) }}</dd>
              </div>
              <div v-for="field in row.summary.details" :key="field.label">
                <dt>{{ field.label }}</dt>
                <dd>
                  <t-tag
                    v-if="field.label === '预付预警'"
                    size="small"
                    theme="danger"
                    variant="light"
                  >
                    {{ field.value }}
                  </t-tag>
                  <template v-else>{{ field.value }}</template>
                </dd>
              </div>
            </dl>
            <span v-else>—</span>
          </template>
          <template #approvedAt="{ row }">
            <div class="document-completion">
              <time :datetime="row.approvedAt">{{ displayDate(row.approvedAt) }}</time>
              <time
                v-if="row.submittedAt"
                class="document-meta"
                :datetime="row.submittedAt"
              >提交 {{ displayDate(row.submittedAt) }}</time>
              <t-tag
                size="small"
                theme="success"
                variant="light"
              >
                审批完成
              </t-tag>
            </div>
          </template>
          <template #operation="{ row }">
            <div class="document-row-actions">
              <t-button
                v-if="row.targetPath"
                theme="primary"
                variant="text"
                size="small"
                @click="openOriginal(row)"
              >
                查看原单
              </t-button>
              <t-button
                v-if="row.available"
                theme="primary"
                variant="text"
                size="small"
                :loading="downloadingId === row.id"
                @click="download(row)"
              >
                下载 PDF
              </t-button>
              <span
                v-else
                class="unavailable-reason"
              >{{ row.unavailableReason }}</span>
            </div>
          </template>
        </t-table>
      </div>
      <ul
        v-if="visibleItems.length"
        class="document-cards"
      >
        <li
          v-for="item in visibleItems"
          :key="item.id"
          class="document-card"
        >
          <div class="card-heading">
            <div class="card-heading__lead">
              <t-checkbox
                v-if="item.available"
                :checked="selectedIdSet.has(item.id)"
                :aria-label="`勾选 ${item.code}`"
                @change="(checked: boolean) => toggleCardSelection(item.id, checked)"
              />
              <h3>
                <t-button
                  v-if="item.available"
                  class="preview-link"
                  theme="primary"
                  variant="text"
                  aria-haspopup="dialog"
                  @click="openPreview(item, $event)"
                >
                  {{ item.summary?.subject || item.title }}
                </t-button>
                <span v-else>{{ item.summary?.subject || item.title }}</span>
              </h3>
            </div>
            <t-tag
              size="small"
              theme="success"
              variant="light"
            >
              审批完成
            </t-tag>
          </div>
          <div class="card-identity document-meta">
            <span v-if="item.summary?.subject">{{ item.title }}</span>
            <span class="jg-mono-code">{{ item.code }}</span>
          </div>
          <dl class="document-facts">
            <div v-if="item.summary?.projectName"><dt>项目</dt><dd>{{ item.summary.projectName }}</dd></div>
            <div v-if="item.applicantName"><dt>提交人</dt><dd>{{ item.applicantName }}</dd></div>
            <div v-if="handlerDisplayName(item)"><dt>经办人</dt><dd>{{ handlerDisplayName(item) }}</dd></div>
            <div v-if="item.summary?.amount">
              <dt>{{ item.summary.amount.label }}</dt><dd><strong>{{ item.summary.amount.value }}</strong></dd>
            </div>
            <div v-if="item.summary?.contractTypeKey">
              <dt>合同类型</dt><dd>{{ contractTypeLabel(item.summary.contractTypeKey) }}</dd>
            </div>
            <div v-for="field in item.summary?.details" :key="field.label">
              <dt>{{ field.label }}</dt>
              <dd>
                <t-tag
                  v-if="field.label === '预付预警'"
                  size="small"
                  theme="danger"
                  variant="light"
                >
                  {{ field.value }}
                </t-tag>
                <template v-else>{{ field.value }}</template>
              </dd>
            </div>
          </dl>
          <div class="card-operation">
            <div class="card-operation__times">
              <time class="document-meta" :datetime="item.approvedAt">完成于 {{ displayDate(item.approvedAt) }}</time>
              <time
                v-if="item.submittedAt"
                class="document-meta"
                :datetime="item.submittedAt"
              >提交于 {{ displayDate(item.submittedAt) }}</time>
            </div>
            <div class="document-row-actions">
              <t-button
                v-if="item.targetPath"
                theme="primary"
                variant="text"
                size="small"
                @click="openOriginal(item)"
              >
                查看原单
              </t-button>
              <t-button
                v-if="item.available"
                theme="primary"
                variant="text"
                size="small"
                :loading="downloadingId === item.id"
                @click="download(item)"
              >
                下载 PDF
              </t-button>
              <span
                v-else
                class="unavailable-reason"
              >{{ item.unavailableReason }}</span>
            </div>
          </div>
        </li>
      </ul>
      <div
        v-if="visibleItems.length || nextCursor"
        class="jg-ledger-card__footer"
      >
        <span>共 {{ visibleItems.length }} 份留存审批单</span>
        <t-button
          v-if="nextCursor"
          class="load-more"
          size="small"
          :loading="loading"
          variant="outline"
          @click="load(true)"
        >
          继续加载
        </t-button>
      </div>
    </section>
    <ApprovalDocumentPreview
      v-if="previewItem"
      :item="previewItem"
      :downloading="downloadingId === previewItem.id"
      @close="closePreview"
      @download="download"
    />
  </section>
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import type { PrimaryTableCol } from "tdesign-vue-next";
import {
  approvalDocumentCapability,
  batchMergeApprovalDocuments,
  downloadRetainedApprovalDocument,
  listApprovalDocuments,
  type ApprovalDocumentBatchItem,
  type ApprovalDocumentItem
} from "../../api/approval-forms.api";
import { saveBlob } from "../../api/core-flow-read.api";
import { formatUnknownApiError } from "../../api/error-message";
import BusinessPageHeader from "../../components/BusinessPageHeader.vue";
import { printPdfBlob } from "../../lib/pdf-print";
import { contractTypeLabel } from "../contracts/contract-labels";
const ApprovalDocumentPreview = defineAsyncComponent(() => import("./ApprovalDocumentPreview.vue"));
const router = useRouter();

const items = ref<ApprovalDocumentItem[]>([]);
const nextCursor = ref<string | null>(null);
const loading = ref(false);
const error = ref("");
const search = ref("");
const selectedDocType = ref<string>("");
const selectedProject = ref<string>("");
const selectedApplicant = ref<string>("");
const dateRange = ref<string[]>([]);
const selectedIds = ref<Array<string | number>>([]);
const batchBusy = ref<"print" | "download" | null>(null);

const docTypeOptions = computed(() => {
  const unique = [...new Set(items.value.map((item) => item.title).filter(Boolean))];
  return unique.map((title) => ({ label: title, value: title }));
});

const projectOptions = computed(() => {
  const unique = [...new Set(items.value.map((item) => item.summary?.projectName).filter((v): v is string => Boolean(v)))];
  return unique.map((name) => ({ label: name, value: name }));
});

const applicantOptions = computed(() => {
  const unique = [...new Set(items.value.map((item) => item.applicantName).filter((v): v is string => Boolean(v)))];
  return unique.map((name) => ({ label: name, value: name }));
});

const hasActiveFilters = computed(() =>
  Boolean(
    search.value.trim() ||
    selectedDocType.value ||
    selectedProject.value ||
    selectedApplicant.value ||
    (dateRange.value.length === 2 && (dateRange.value[0] || dateRange.value[1]))
  )
);

function resetFilters() {
  search.value = "";
  selectedDocType.value = "";
  selectedProject.value = "";
  selectedApplicant.value = "";
  dateRange.value = [];
}

function handlerDisplayName(item: ApprovalDocumentItem): string {
  const handler = item.handlerName ?? item.summary?.handlerName;
  if (!handler || handler === item.applicantName) return "";
  return handler;
}

function openOriginal(item: ApprovalDocumentItem) {
  if (!item.targetPath) return;
  void router.push(item.targetPath);
}

function toLocalDateKey(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

const visibleItems = computed(() => {
  const query = search.value.trim().toLocaleLowerCase();
  const [startDate, endDate] = dateRange.value.length === 2 ? dateRange.value : ["", ""];
  return items.value.filter((item) => {
    if (selectedDocType.value && item.title !== selectedDocType.value) return false;
    if (selectedProject.value && item.summary?.projectName !== selectedProject.value) return false;
    if (selectedApplicant.value && item.applicantName !== selectedApplicant.value) return false;
    if (startDate || endDate) {
      const dateKey = toLocalDateKey(item.approvedAt);
      if (startDate && (!dateKey || dateKey < startDate)) return false;
      if (endDate && (!dateKey || dateKey > endDate)) return false;
    }
    if (!query) return true;
    const { title, code, applicantName, handlerName, summary } = item;
    return [
      title,
      code,
      applicantName ?? undefined,
      handlerName ?? summary?.handlerName,
      summary?.subject,
      summary?.projectName,
      summary?.contractTypeKey ? contractTypeLabel(summary.contractTypeKey) : undefined,
      ...(summary?.details?.map((field) => field.value) ?? [])
    ].some((value) => value?.toLocaleLowerCase().includes(query));
  });
});

const selectedIdSet = computed(() => new Set(selectedIds.value.map(String)));
const selectedItems = computed(() =>
  visibleItems.value.filter((item) => item.available && selectedIdSet.value.has(item.id))
);

function handleSelectChange(keys: Array<string | number>) {
  selectedIds.value = keys;
}

function toggleCardSelection(id: string, checked: boolean) {
  const next = new Set(selectedIds.value.map(String));
  if (checked) {
    next.add(id);
  } else {
    next.delete(id);
  }
  selectedIds.value = [...next];
}

const previewItem = ref<ApprovalDocumentItem | null>(null);
const columns: PrimaryTableCol<ApprovalDocumentItem>[] = [
  {
    colKey: "row-select",
    type: "multiple",
    width: 44,
    fixed: "left",
    checkProps: ({ row }) => ({ disabled: !row.available })
  },
  { colKey: "subject", title: "审批事项", width: 240, minWidth: 220 },
  { colKey: "project", title: "项目", width: 176, minWidth: 156 },
  { colKey: "document", title: "单据类型与单号", width: 184, minWidth: 168 },
  { colKey: "people", title: "提交人 / 经办人", width: 144, minWidth: 128 },
  { colKey: "amount", title: "金额", width: 152, minWidth: 136, align: "right" },
  { colKey: "details", title: "业务明细", width: 256, minWidth: 220 },
  { colKey: "approvedAt", title: "提交 / 完成时间", width: 176, minWidth: 160 },
  { colKey: "operation", title: "操作", width: 164, align: "right", fixed: "right" }
];
let previewTrigger: HTMLElement | null = null;
function openPreview(item: ApprovalDocumentItem, event: MouseEvent) {
  previewTrigger = event.currentTarget as HTMLElement;
  previewItem.value = item;
}
async function closePreview() {
  previewItem.value = null;
  await nextTick();
  previewTrigger?.focus();
  previewTrigger = null;
}
const dateFormat = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23"
});
function displayDate(value: string) { return dateFormat.format(new Date(value)); }
const downloadingId = ref<string | null>(null);
const downloadError = ref("");
async function load(more: boolean) {
  if (loading.value) return;
  loading.value = true;
  error.value = "";
  try {
    const result = await listApprovalDocuments(more ? nextCursor.value ?? undefined : undefined);
    const merged = more ? [...items.value, ...result.items] : result.items;
    items.value = [...new Map(merged.map((row) => [row.id, row])).values()];
    nextCursor.value = result.nextCursor;
  } catch (cause) { error.value = formatUnknownApiError(cause, "审批单读取失败，请重试"); }
  finally { loading.value = false; }
}
async function downloadRetainedApprovalFormWithCapability(item: ApprovalDocumentItem) {
  const capability = await approvalDocumentCapability(item.businessType, item.businessId, item.id);
  const operationAllowed = capability.available;
  if (!operationAllowed) throw new Error("当前审批单不可下载，请重新进入审批单留存");
  return downloadRetainedApprovalDocument(item);
}
async function download(item: ApprovalDocumentItem) {
  if (downloadingId.value || !item.available) return;
  downloadingId.value = item.id;
  downloadError.value = "";
  try {
    const { blob, fileName } = await downloadRetainedApprovalFormWithCapability(item);
    saveBlob(blob, fileName);
  } catch (cause) {
    downloadError.value = formatUnknownApiError(cause, "下载失败，请重试");
  } finally {
    downloadingId.value = null;
  }
}
async function batchMergeRetainedApprovalFormsWithCapability(
  first: ApprovalDocumentItem,
  payload: ApprovalDocumentBatchItem[]
) {
  const capability = await approvalDocumentCapability(first.businessType, first.businessId, first.id);
  const operationAllowed = capability.available;
  if (!operationAllowed) throw new Error("部分所选审批单当前不可下载，请刷新审批单留存页后重试");
  return batchMergeApprovalDocuments(payload);
}
async function batchExport(mode: "print" | "download") {
  if (batchBusy.value || !selectedItems.value.length) return;
  if (selectedItems.value.length > 50) {
    downloadError.value = "单次最多合并 50 份审批单，请减少勾选数量后重试";
    return;
  }
  const [first] = selectedItems.value;
  if (!first) return;
  batchBusy.value = mode;
  downloadError.value = "";
  try {
    const payload = selectedItems.value.map((item) => ({
      businessType: item.businessType,
      businessId: item.businessId,
      expectedApprovalInstanceId: item.id
    }));
    const { blob, fileName } = await batchMergeRetainedApprovalFormsWithCapability(first, payload);
    if (mode === "print") {
      printPdfBlob(blob);
    } else {
      saveBlob(blob, fileName);
    }
  } catch (cause) {
    downloadError.value = formatUnknownApiError(cause, "批量合并审批单失败，请重试");
  } finally {
    batchBusy.value = null;
  }
}
onMounted(() => load(false));
</script>

<style scoped>
.approval-documents {
  display: grid;
  gap: var(--jg-space-md);
  min-width: 0;
}

.document-records { min-width: 0; }
.document-records__head { min-height: 44px; }
.document-records h2 { margin: 0; font-size: var(--jg-font-size-section-title); font-weight: var(--jg-font-weight-semibold); color: var(--jg-color-text-primary); }
.document-records__toolbar { display: flex; align-items: center; gap: var(--jg-space-sm); flex-wrap: wrap; }
.document-filter--search { flex: 1 1 220px; max-inline-size: 22rem; }
.document-filter--select { flex: 0 1 180px; min-width: 150px; }
.document-filter--date { flex: 0 1 240px; min-width: 220px; }
.filter-label { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.document-filter :deep(.t-input--default) { border-color: var(--jg-color-border); }
.document-batch-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-sm) var(--jg-space-md);
  background: var(--jg-color-bg-muted);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
}
.document-batch-bar__count {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}
.document-batch-bar__count strong {
  color: var(--jg-color-text-primary);
}
.document-batch-bar__actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--jg-space-xs);
}
.document-error { display: flex; align-items: start; gap: var(--jg-space-sm); }
.document-error > :first-child { flex: 1; min-width: 0; }
.document-status { margin: 0; padding: var(--jg-space-lg); text-align: center; color: var(--jg-color-text-tertiary); font-size: var(--jg-font-size-meta); }
.document-empty { padding: var(--jg-space-xl) var(--jg-space-md); }
.document-table-wrap { display: none; }
.document-table :deep(th), .document-table :deep(td) {
  padding: var(--jg-space-sm) var(--jg-space-md);
  vertical-align: middle;
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-regular);
  overflow-wrap: anywhere;
}
.document-table :deep(th) { background: var(--jg-color-bg-muted); font-size: var(--jg-font-size-meta); font-weight: var(--jg-font-weight-semibold); color: var(--jg-color-text-secondary); }
.document-table :deep(td:last-child .t-button) { padding-inline: var(--jg-space-xs); }
.document-row-actions { display: inline-flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: var(--jg-space-xs); }
.document-identity, .document-amount, .document-completion { display: grid; gap: 3px; }
.document-completion { justify-items: start; }
.document-meta { color: var(--jg-color-text-secondary); font-size: var(--jg-font-size-meta); }
.document-amount, .document-completion, .document-facts { font-variant-numeric: tabular-nums; }
.document-amount strong { color: var(--jg-color-text-primary); }
.document-facts { display: grid; gap: 3px; margin: 0; font-size: var(--jg-font-size-meta); }
.document-facts > div { display: grid; grid-template-columns: 4em minmax(0, 1fr); gap: var(--jg-space-xs); }
.document-facts dt { color: var(--jg-color-text-tertiary); font-size: var(--jg-font-size-meta); }
.document-facts dd { margin: 0; color: var(--jg-color-text-secondary); }
.preview-link.t-button {
  height: auto;
  min-height: 28px;
  justify-content: flex-start;
  align-items: flex-start;
  padding-block: var(--jg-space-xs);
  padding-inline: 0;
  white-space: normal;
  word-break: break-word;
  overflow-wrap: anywhere;
  text-align: start;
  max-width: 100%;
  font: inherit;
  line-height: var(--jg-line-height-body);
  font-weight: var(--jg-font-weight-medium);
}
.preview-link :deep(.t-button__text) {
  white-space: normal;
  word-break: break-word;
  overflow-wrap: anywhere;
}
.preview-link.t-button:hover { background: transparent; text-decoration: underline; }
.preview-link:focus-visible {
  outline: var(--jg-border-width-accent) solid var(--jg-color-focus-outline);
  outline-offset: var(--jg-space-xs);
}
.document-cards { display: grid; gap: var(--jg-space-sm); list-style: none; margin: 0; padding: var(--jg-space-md); }
.document-card {
  display: grid;
  grid-template-rows: auto auto 1fr auto;
  gap: var(--jg-space-sm);
  min-width: 0;
  padding: var(--jg-space-md);
  background: var(--jg-color-bg-surface);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  overflow-wrap: anywhere;
}
.card-heading { display: flex; align-items: center; justify-content: space-between; gap: var(--jg-space-sm); }
.card-heading__lead { display: flex; align-items: center; gap: var(--jg-space-xs); min-width: 0; }
.card-heading h3 { min-width: 0; margin: 0; font-size: inherit; font-weight: var(--jg-font-weight-semibold); }
.card-heading > :last-child { flex-shrink: 0; }
.card-identity { display: flex; flex-wrap: wrap; gap: var(--jg-space-xs) var(--jg-space-sm); }
.document-card .document-facts { align-content: start; }
.unavailable-reason { color: var(--jg-color-text-secondary); font-size: var(--jg-font-size-meta); }
.card-operation { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: var(--jg-space-xs); padding-top: var(--jg-space-xs); border-top: var(--jg-border-width-base) solid var(--jg-color-border); }
.card-operation__times { display: grid; gap: 2px; }
.card-operation .t-button { flex-shrink: 0; }
.load-more { justify-self: start; }

@container jg-page (width >= 680px) {
  .document-cards { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@container jg-page (width >= 1080px) {
  .document-table-wrap { display: block; }
  .document-cards { display: none; }
}
@container jg-page (width < 620px) {
  .document-filter--search, .document-filter--select, .document-filter--date { max-inline-size: none; min-width: 0; flex: 1 1 100%; }
  .document-cards { padding: var(--jg-space-sm); }
  .card-heading .preview-link, .card-operation .t-button, .document-filter :deep(.t-input) {
    min-height: 44px;
  }
}
</style>
