<template>
  <section ref="pageRef" class="archive-page jg-responsive-ledger">
    <BusinessPageHeader title="资料库">
      <template #actions>
        <t-button
          theme="primary"
          size="small"
          :loading="bundleBusy || projectOptionsLoading"
          @click="openProjectBundleDialog"
        >
          打包下载项目档案 (ZIP)
        </t-button>
        <t-button
          theme="primary"
          size="small"
          @click="openBusinessArchive('/合同管理')"
        >
          去合同归档
        </t-button>
        <t-button
          variant="outline"
          size="small"
          @click="openBusinessArchive('/结算管理')"
        >
          去结算归档
        </t-button>
        <t-button
          variant="outline"
          size="small"
          @click="openBusinessArchive('/付款管理')"
        >
          去付款凭证
        </t-button>
        <JgBusinessRecordLink
          to="/审计日志"
          appearance="button-outline"
          size="small"
          label="查看下载审计"
        />
      </template>
    </BusinessPageHeader>

    <section class="jg-ledger-card archive-ledger-card">
      <div class="archive-kpi-strip">
        <div
          v-for="item in summaryValues"
          :key="item.label"
          class="archive-kpi-item"
        >
          <span class="archive-kpi-label">{{ item.label }}</span>
          <strong :class="['archive-kpi-value', `tone-${item.tone}`]">
            {{ item.value }}
          </strong>
        </div>
        <details class="archive-rules-toggle">
          <summary>下载与留痕说明</summary>
          <div class="archive-rules-body">
            <p
              v-for="rule in archiveRules"
              :key="rule"
            >
              {{ rule }}
            </p>
          </div>
        </details>
      </div>

      <div class="jg-ledger-card__toolbar archive-toolbar">
        <div class="archive-filter-grid">
          <label
            v-for="field in shownFilterFields"
            :key="field.key"
            :class="['filter-field', { keyword: field.type === 'keyword' }]"
          >
            <span>{{ field.label }}</span>
            <t-select
              v-if="field.type === 'select'"
              v-model="archiveFilters[field.key]"
              :options="filterOptions(field.key)"
              :placeholder="field.placeholder"
              size="small"
              clearable
            />
            <t-date-picker
              v-else-if="field.type === 'date'"
              v-model="archiveFilters[field.key]"
              value-type="YYYY-MM-DD"
              :placeholder="field.placeholder"
              size="small"
              clearable
            />
            <t-input
              v-else
              v-model="archiveFilters[field.key]"
              :placeholder="field.placeholder"
              size="small"
              clearable
              @enter="applyArchiveFilters"
            />
          </label>
        </div>
        <div class="archive-toolbar-actions">
          <div class="filter-actions">
            <t-button
              theme="primary"
              size="small"
              :loading="loading"
              @click="applyArchiveFilters"
            >
              查询
            </t-button>
            <t-button
              variant="outline"
              size="small"
              :disabled="loading"
              @click="resetArchiveFilters"
            >
              重置
            </t-button>
            <t-button
              variant="text"
              size="small"
              :aria-expanded="showAllFilters"
              @click="showAllFilters = !showAllFilters"
            >
              {{ showAllFilters ? "收起筛选" : "更多筛选" }}
            </t-button>
          </div>
          <div class="selection-inline">
            <span class="selection-count">已选 {{ selectedRows.length }} 份</span>
            <t-button
              theme="primary"
              variant="outline"
              size="small"
              :loading="packageBusy"
              :disabled="archivePackageSelectionMessage(selectedRows) !== ''"
              @click="openPackageDialog"
            >
              打包下载
            </t-button>
          </div>
        </div>
        <p
          v-if="selectedRows.length && archivePackageSelectionMessage(selectedRows)"
          class="selection-hint"
        >
          {{ archivePackageSelectionMessage(selectedRows) }}
        </p>
      </div>

      <div
        v-if="message"
        :class="['list-message', messageTone]"
        role="status"
      >
        {{ message }}
      </div>

      <div v-if="isCompact" class="record-cards" :aria-busy="loading">
        <div
          v-if="archiveRows.length"
          class="record-cards__bar"
        >
          <t-checkbox
            :checked="selectedRows.length === archiveRows.length"
            :indeterminate="selectedRows.length > 0 && selectedRows.length < archiveRows.length"
            :disabled="loading"
            @change="selectAllCards"
          >
            选择全部资料
          </t-checkbox>
          <span>共 {{ archiveRows.length }} 份</span>
        </div>
        <p
          v-if="loading"
          role="status"
        >
          正在读取资料…
        </p>
        <t-empty
          v-else-if="!archiveRows.length"
          title="没有符合条件的资料"
        />
        <BusinessRecordCard
          v-for="row in archiveRows"
          :key="row.id"
          :title="row.fileSource"
          :context="`${row.documentType} · ${row.project} · ${row.businessRef}`"
        >
          <template #selection>
            <t-checkbox
              :aria-label="`选择 ${row.fileSource}`"
              :checked="selectedRowKeys.includes(row.id)"
              @change="selectCard(row.id, $event === true)"
            />
          </template>
          <template #status>
            <t-tag
              size="small"
              :theme="statusTagTheme(row.statusTone)"
              variant="light"
            >
              {{ row.archiveStatus }}
            </t-tag>
          </template>
          <template #details>
            <dl>
              <dt>资料编号</dt><dd class="jg-mono-code">{{ row.documentNo }}</dd>
              <dt>合同分类</dt><dd>{{ row.contractRelationshipLabel || "—" }}</dd>
              <dt>合同</dt>
              <dd>
                <JgBusinessRecordLink
                  v-if="row.contractId"
                  business-type="contract"
                  :record-id="row.contractId"
                  :label="row.contractName || row.contractNo || '查看合同'"
                  :new-tab="true"
                />
                <template v-else>{{ row.contractName || "未关联合同" }}</template>
              </dd>
              <dt>单位</dt><dd>{{ row.counterpartyName || "未记录相对方" }}</dd>
              <dt>上传部门</dt><dd>{{ row.uploadDepartment }}</dd>
              <dt>上传人</dt><dd>{{ row.uploadedByName || "—" }}</dd>
              <dt>确认/入账人</dt><dd>{{ row.confirmedBy }}</dd>
              <dt>最近操作</dt><dd>{{ row.lastAction }}</dd>
            </dl>
          </template>
          <template #actions>
            <div class="archive-row-actions">
              <JgBusinessRecordLink
                v-if="resolveArchiveBusinessRecordRoute(row)"
                :to="resolveArchiveBusinessRecordRoute(row)"
                label="查看原单"
                :new-tab="true"
              />
              <ArchiveFileActions
                :row="row"
                :busy="fileBusyId === row.fileId"
                @open="openFile(row, $event)"
              />
              <t-button
                v-if="row.contractId"
                theme="primary"
                variant="text"
                :disabled="bundleBusy || projectOptionsLoading"
                @click="openContractBundleDialog(row)"
              >
                打包合同档案 (ZIP)
              </t-button>
            </div>
          </template>
        </BusinessRecordCard>
      </div>

      <div v-else class="ledger-panel jg-table-region jg-table-region--wide">
        <t-table
          row-key="id"
          size="small"
          hover
          :columns="archiveLedgerColumns"
          :data="archiveRows"
          :selected-row-keys="selectedRowKeys"
          empty="没有符合条件的资料，请调整筛选条件或回到业务单据补齐附件。"
          :loading="loading"
          :horizontal-scroll-affixed-bottom="true"
          :max-height="archiveRows.length >= 60 ? 640 : undefined"
          :scroll="{ type: 'virtual', rowHeight: 46, bufferSize: 20, threshold: 60, isFixedRowHeight: false }"
          @select-change="onSelectChange"
        >
          <template #documentNo="{ row }">
            <span class="jg-mono-code">{{ row.documentNo }}</span>
          </template>
          <template #archiveStatus="{ row }">
            <t-tag
              size="small"
              :theme="statusTagTheme(row.statusTone)"
              variant="light"
            >
              {{ row.archiveStatus }}
            </t-tag>
          </template>
          <template #counterpartyName="{ row }">
            {{ row.counterpartyName || "未记录相对方" }}
          </template>
          <template #contractName="{ row }">
            <JgBusinessRecordLink
              v-if="row.contractId"
              business-type="contract"
              :record-id="row.contractId"
              :label="row.contractName || row.contractNo || '查看合同'"
              :new-tab="true"
            />
            <template v-else>{{ row.contractName || "未关联合同" }}</template>
          </template>
          <template #businessRef="{ row }">
            <JgBusinessRecordLink
              :new-tab="true"
              :to="resolveArchiveBusinessRecordRoute(row)"
              :label="row.businessRef || '—'"
              mono
            />
          </template>
          <template #uploadedByName="{ row }">
            {{ row.uploadedByName || "—" }}
          </template>
          <template #operation="{ row }">
            <div class="archive-row-actions">
              <JgBusinessRecordLink
                v-if="resolveArchiveBusinessRecordRoute(row)"
                :to="resolveArchiveBusinessRecordRoute(row)"
                label="查看原单"
                :new-tab="true"
              />
              <ArchiveFileActions
                :row="row"
                :busy="fileBusyId === row.fileId"
                @open="openFile(row, $event)"
              />
              <t-button
                v-if="row.contractId"
                theme="primary"
                variant="text"
                :disabled="bundleBusy || projectOptionsLoading"
                @click="openContractBundleDialog(row)"
              >
                打包合同档案 (ZIP)
              </t-button>
            </div>
          </template>
        </t-table>
      </div>
    </section>

    <t-dialog
      v-model:visible="packageDialogVisible"
      role="dialog"
      aria-modal="true"
      aria-label="打包下载资料"
      header="打包下载资料"
      :confirm-btn="{ content: '确认打包下载', loading: packageBusy }"
      cancel-btn="取消"
      :close-on-overlay-click="false"
      width="520px"
      @confirm="confirmPackageDownload"
      @close="packageDialogVisible = false"
    >
      <p class="package-confirm-text">
        {{ packageConfirmText }}
      </p>
      <t-alert
        v-if="message && messageTone === 'danger'"
        class="package-error"
        theme="error"
        :message="message"
      />
    </t-dialog>
    <t-dialog
      :visible="Boolean(bundleTarget)"
      :header="bundleTarget?.type === 'contract' ? '打包合同档案' : '打包下载项目档案'"
      :confirm-btn="{
        content: '确认打包下载',
        loading: bundleBusy,
        disabled: !bundleTarget || (bundleTarget.type === 'project' && !bundleProjectId)
      }"
      :cancel-btn="{ content: '取消', disabled: bundleBusy }"
      :close-on-overlay-click="false"
      :close-on-esc-keydown="!bundleBusy"
      :close-btn="!bundleBusy"
      @confirm="confirmBundleDownload"
      @close="closeBundleDialog"
    >
      <p v-if="bundleTarget?.type === 'contract'">
        确认打包下载「{{ bundleTarget.label }}」的合同档案？
      </p>
      <t-form
        v-else
        label-align="top"
      >
        <t-form-item label="项目">
          <t-select
            v-model="bundleProjectId"
            :options="bundleProjectOptions"
            :disabled="bundleBusy"
            placeholder="请选择项目"
            filterable
          />
        </t-form-item>
      </t-form>
      <p>系统将把可下载的归档资料整理为 ZIP 文件，并记录本次下载。</p>
      <t-alert
        v-if="bundleError"
        theme="error"
        :message="bundleError"
      />
    </t-dialog>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref, shallowRef } from "vue";
import { downloadContractArchiveBundle, downloadProjectArchiveBundle, getArchiveBundleCapability } from "../../api/archive-bundle.api";
import { formatUnknownApiError } from "../../api/error-message";
import { useRoute, useRouter } from "vue-router";
import {
  createArchiveDownloadPackage,
  createPrivateFileDownloadTicket,
  fetchArchives,
  fetchProjects,
  getArchiveDownloadPackageCapability,
  getPrivateFileDownloadTicketCapability,
  saveBlob
} from "../../api/core-flow-read.api";
import BusinessPageHeader from "../../components/BusinessPageHeader.vue";
import BusinessRecordCard from "../../components/BusinessRecordCard.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import { useCompactContainer } from "../../composables/useCompactViewport";
import { resolveArchiveBusinessRecordRoute } from "../../lib/business-record-route";
import { openRouteInNewTab, openUrlInNewTab } from "../../lib/new-tab-navigation";
import ArchiveFileActions from "./ArchiveFileActions.vue";
import type { ArchiveLedgerRow, ArchiveTone } from "./archive-list.config";
import {
  archiveFilterFields,
  archiveLedgerColumns,
  archivePackageConfirmMessage,
  archivePackageSelectionMessage,
  archivePackageSuccessMessage,
  archiveRules,
  archiveSummaryItems,
  emptyArchiveLedgerFilters
} from "./archive-list.config";

const router = useRouter();
const pageRef = ref<HTMLElement | null>(null);
const isCompact = useCompactContainer(pageRef, 840);
const route = useRoute();
const message = ref("");
const messageTone = ref<"success" | "danger" | "default">("default");
const loading = ref(false);
const archiveRows = ref<ArchiveLedgerRow[]>([]);
const selectedRowKeys = ref<Array<string | number>>([]);
const fileBusyId = ref("");
const packageBusy = ref(false);
const bundleTarget = ref<{ type: "contract"; id: string; label: string } | { type: "project" } | null>(null);
const bundleProjectId = ref("");
const bundleProjectOptions = ref<Array<{ value: string; label: string }>>([]);
const projectOptionsLoading = ref(false);
const bundleBusy = ref(false);
const bundleError = ref("");
const packageDialogVisible = ref(false);
const packageConfirmText = ref("");
const archiveDownloadAction = shallowRef<{
  key: "create_private_file_download_ticket";
  enabled: boolean;
} | null>(null);
const archivePackageAction = shallowRef<{
  key: "download_archive_package";
  enabled: boolean;
} | null>(null);
const archiveFilters = reactive(emptyArchiveLedgerFilters());
const showAllFilters = ref(false);
const shownFilterFields = computed(() => {
  const primary = ["project", "documentType", "keyword"];
  return showAllFilters.value
    ? archiveFilterFields
    : archiveFilterFields.filter(field => primary.includes(field.key) || archiveFilters[field.key]);
});
const summary = ref({
  total: 0,
  contractArchives: 0,
  settlementArchives: 0,
  paymentFiles: 0,
  pending: 0
});

const summaryValues = computed(() => {
  const values = [
    summary.value.total,
    summary.value.contractArchives,
    summary.value.settlementArchives,
    summary.value.paymentFiles,
    summary.value.pending
  ];
  return archiveSummaryItems.map((item, index) => ({ ...item, value: String(values[index] ?? 0) }));
});
const selectedRows = computed(() =>
  archiveRows.value.filter((row) => selectedRowKeys.value.includes(row.id))
);

onMounted(() => {
  applyRouteProjectFilter(route.query.project);
  void loadArchives();
});

function showNotice(text: string, tone: "success" | "danger" | "default" = "default") {
  message.value = text;
  messageTone.value = tone;
}

function openBusinessArchive(path: string) {
  const project = archiveFilters.project.trim();
  openRouteInNewTab(router, project ? `${path}?project=${encodeURIComponent(project)}` : path);
}

function applyRouteProjectFilter(value: unknown) {
  if (typeof value !== "string" || !value.trim()) {
    return;
  }
  archiveFilters.project = value.trim();
}

function filterOptions(key: keyof typeof archiveFilters) {
  if (key !== "project" && key !== "documentType" && key !== "archiveStatus") return [];
  const selected = archiveFilters[key];
  const values = [...new Set(
    archiveRows.value
      .map((row) => (key === "project" ? row.project : key === "documentType" ? row.documentType : row.archiveStatus))
      .filter(Boolean)
  )];
  if (selected && !values.includes(selected)) values.unshift(selected);
  return values.map((value) => ({ label: value, value }));
}

function onSelectChange(keys: Array<string | number>) {
  selectedRowKeys.value = keys;
}

function selectAllCards(checked: boolean | Array<string | number>) {
  if (typeof checked === "boolean") onSelectChange(checked ? archiveRows.value.map(row => row.id) : []);
}

function selectCard(id: string, checked: boolean) {
  const keys = selectedRowKeys.value.filter(key => key !== id);
  onSelectChange(checked ? [...keys, id] : keys);
}

async function loadArchives() {
  loading.value = true;
  try {
    const result = await fetchArchives({
      project: archiveFilters.project,
      contract: archiveFilters.contract,
      counterparty: archiveFilters.counterparty,
      documentType: archiveFilters.documentType,
      archiveStatus: archiveFilters.archiveStatus,
      dateFrom: archiveFilters.dateFrom,
      dateTo: archiveFilters.dateTo,
      keyword: archiveFilters.keyword
    });
    archiveRows.value = result.rows;
    summary.value = result.summary;
    selectedRowKeys.value = selectedRowKeys.value.filter((key) =>
      result.rows.some((row) => row.id === key)
    );
    if (!message.value.startsWith("已")) {
      message.value = "";
    }
  } catch (error) {
    showNotice(formatUnknownApiError(error, "读取资料库失败"), "danger");
  } finally {
    loading.value = false;
  }
}

function applyArchiveFilters() {
  void loadArchives().then(() => {
    if (messageTone.value !== "danger") {
      showNotice(`已按当前条件筛选出 ${archiveRows.value.length} 条资料。`);
    }
  });
}

function resetArchiveFilters() {
  Object.assign(archiveFilters, emptyArchiveLedgerFilters());
  selectedRowKeys.value = [];
  showNotice("");
  void loadArchives();
}

async function createArchiveFileDownloadTicketWithCapability(
  fileId: string,
  accessMode: "preview" | "download"
) {
  const capability = await getPrivateFileDownloadTicketCapability(fileId);
  const operationAllowed = capability.availableActions.includes(
    "create_private_file_download_ticket"
  );
  if (!operationAllowed) throw new Error("当前账号无权读取该资料");
  archiveDownloadAction.value = capability.action;
  return createPrivateFileDownloadTicket(fileId, { accessMode });
}

async function downloadArchivePackageWithCapability(fileIds: string[]) {
  const capability = await getArchiveDownloadPackageCapability(fileIds);
  const operationAllowed = capability.availableActions.includes("download_archive_package");
  if (!operationAllowed) throw new Error("所选资料中有暂不可下载项，请取消选择后重试");
  archivePackageAction.value = capability.action;
  return createArchiveDownloadPackage(fileIds);
}

async function openFile(row: ArchiveLedgerRow, accessMode: "preview" | "download") {
  if (!row.canDownload || fileBusyId.value) return;
  fileBusyId.value = row.fileId;
  try {
    const ticket = await createArchiveFileDownloadTicketWithCapability(row.fileId, accessMode);
    openUrlInNewTab(apiDownloadUrl(ticket.downloadUrl));
    showNotice(accessMode === "preview"
      ? "已申请在线预览，请在新窗口查看。"
      : "已申请资料下载，实际下载可在审计日志查看。", "success");
  } catch (error) {
    showNotice(formatUnknownApiError(error, "读取资料下载权限失败"), "danger");
  } finally {
    fileBusyId.value = "";
  }
}

function openPackageDialog() {
  if (archivePackageSelectionMessage(selectedRows.value)) return;
  packageConfirmText.value = archivePackageConfirmMessage(selectedRows.value.length);
  showNotice("");
  packageDialogVisible.value = true;
}

async function confirmPackageDownload() {
  if (packageBusy.value) return;
  const rows = selectedRows.value;
  const selectionError = archivePackageSelectionMessage(rows);
  if (selectionError) {
    showNotice(selectionError, "danger");
    packageDialogVisible.value = false;
    return;
  }
  packageBusy.value = true;
  try {
    const result = await downloadArchivePackageWithCapability(rows.map((row) => row.fileId));
    saveBlob(result.blob, result.fileName);
    selectedRowKeys.value = [];
    packageDialogVisible.value = false;
    showNotice(archivePackageSuccessMessage(rows.length), "success");
  } catch (error) {
    showNotice(formatUnknownApiError(error, "打包下载失败"), "danger");
  } finally {
    packageBusy.value = false;
  }
}

async function openProjectBundleDialog() {
  if (bundleBusy.value || bundleTarget.value || projectOptionsLoading.value) return;
  projectOptionsLoading.value = true;
  try {
    const projects = await fetchProjects();
    if (!projects.length) {
      showNotice("当前没有可查看的项目", "danger");
      return;
    }
    bundleProjectOptions.value = projects.map(({ id, code, name }) => ({ value: id, label: `${code} ${name}` }));
    const filter = archiveFilters.project.trim();
    const matches = projects.filter(({ id, code, name }) => [id, code, name].includes(filter));
    bundleProjectId.value = matches.length === 1 ? matches[0].id : "";
    bundleError.value = "";
    bundleTarget.value = { type: "project" };
  } catch (error) {
    showNotice(formatUnknownApiError(error, "读取可查看项目失败"), "danger");
  } finally {
    projectOptionsLoading.value = false;
  }
}

function openContractBundleDialog(row: ArchiveLedgerRow) {
  if (!row.contractId || bundleBusy.value || projectOptionsLoading.value) return;
  bundleError.value = "";
  bundleTarget.value = { type: "contract", id: row.contractId, label: row.contractNo || row.contractName || row.businessRef };
}

function closeBundleDialog() {
  if (!bundleBusy.value) bundleTarget.value = null;
}

async function downloadContractBundleWithCapability(contractId: string) {
  const capability = await getArchiveBundleCapability("contract", contractId);
  const operationAllowed = capability.canDownload;
  if (!operationAllowed) throw new Error("当前账号无权下载该合同的归档资料");
  return downloadContractArchiveBundle(contractId);
}

async function downloadProjectBundleWithCapability(projectId: string) {
  const capability = await getArchiveBundleCapability("project", projectId);
  const operationAllowed = capability.canDownload;
  if (!operationAllowed) throw new Error("当前账号无权下载该项目的归档资料");
  return downloadProjectArchiveBundle(projectId);
}

async function confirmBundleDownload() {
  const target = bundleTarget.value;
  if (!target || bundleBusy.value || (target.type === "project" && !bundleProjectId.value)) return;
  bundleBusy.value = true;
  bundleError.value = "";
  try {
    const result = target.type === "contract"
      ? await downloadContractBundleWithCapability(target.id)
      : await downloadProjectBundleWithCapability(bundleProjectId.value);
    saveBlob(result.blob, result.fileName);
    bundleTarget.value = null;
    showNotice("档案已开始下载", "success");
  } catch (error) {
    bundleError.value = formatUnknownApiError(error, "打包下载档案失败，请重试");
  } finally {
    bundleBusy.value = false;
  }
}

function apiDownloadUrl(url: string) {
  return url.startsWith("/api") ? url : `/api${url}`;
}

function statusTagTheme(tone: ArchiveTone) {
  const themeByTone = {
    default: "default",
    primary: "primary",
    warning: "warning",
    success: "success"
  } as const;

  return themeByTone[tone];
}
</script>

<style scoped>
.archive-page {
  display: grid;
  gap: var(--jg-space-md);
  min-width: 0;
}

.archive-ledger-card {
  overflow: hidden;
}

.archive-kpi-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 24px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--jg-border);
  background: var(--jg-bg-panel);
}

.archive-kpi-item {
  display: inline-flex;
  align-items: baseline;
  gap: 8px;
}

.archive-kpi-label {
  color: var(--jg-color-text-secondary);
  font-size: 12px;
}

.archive-kpi-value {
  font-size: 16px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--jg-text-strong);
}

.archive-kpi-value.tone-primary { color: var(--jg-brand); }
.archive-kpi-value.tone-success { color: var(--jg-color-success); }
.archive-kpi-value.tone-warning { color: var(--jg-color-warning); }

.archive-rules-toggle {
  margin-inline-start: auto;
  position: relative;
  font-size: 12px;
  color: var(--jg-color-text-secondary);
}

.archive-rules-toggle summary {
  cursor: pointer;
  color: var(--jg-brand);
  list-style: none;
}

.archive-rules-body {
  position: absolute;
  right: 0;
  top: calc(100% + 6px);
  z-index: 20;
  width: min(360px, 86vw);
  padding: 12px 14px;
  border: 1px solid var(--jg-border);
  border-radius: 4px;
  background: var(--jg-bg-panel);
  color: var(--jg-color-text-secondary);
  display: grid;
  gap: 6px;
}

.archive-rules-body p { margin: 0; line-height: 1.5; }

.archive-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: space-between;
  gap: 10px 16px;
}

.archive-filter-grid {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 8px 12px;
  flex: 1 1 560px;
}

.filter-field {
  display: grid;
  gap: 4px;
  min-width: 0;
  flex: 0 1 200px;
}
.filter-field.keyword { flex: 1 1 240px; max-width: 300px; }
.filter-field span { font-size: 12px; color: var(--jg-color-text-secondary); }

.archive-toolbar-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 16px;
}

.filter-actions,
.selection-inline {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.selection-count {
  font-size: 12px;
  color: var(--jg-color-text-secondary);
  font-variant-numeric: tabular-nums;
}

.selection-hint {
  margin: 0;
  font-size: 12px;
  color: var(--jg-color-text-secondary);
}

.archive-row-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-xs);
}

.selection-hint { color: var(--jg-color-text-secondary); }
.ledger-panel { min-width: 0; }
.ledger-panel :deep(.jg-mono-code) { white-space: nowrap; }
.record-cards { display: grid; gap: 10px; min-width: 0; padding: 12px; }
.record-cards__bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--jg-border);
  font-size: 12px;
  color: var(--jg-color-text-secondary);
}

.list-message {
  margin: 0;
  padding: 10px 16px;
  border-bottom: 1px solid var(--jg-border);
  background: var(--jg-color-bg-subtle);
  color: var(--jg-color-text-secondary);
  font-size: 13px;
}

.list-message.success { background: var(--jg-color-bg-success-soft); color: var(--jg-color-success); }
.list-message.danger { background: var(--jg-color-bg-danger-soft); color: var(--jg-color-danger); }
.package-confirm-text { margin: 0; color: var(--jg-color-text-secondary); }
.package-error { margin-top: var(--jg-space-sm); }

@container jg-page (max-width: 620px) {
  .archive-kpi-strip { gap: 8px 16px; }
  .archive-rules-toggle { margin-inline-start: 0; width: 100%; }
  .archive-rules-body { left: 0; right: auto; }
}
</style>
