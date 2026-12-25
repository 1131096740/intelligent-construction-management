<template>
  <section class="company-entity-page jg-responsive-ledger">
    <JgPageHeader title="我方公司主体">
      <template #actions>
        <details class="company-rules-toggle">
          <summary>我方公司资料维护</summary>
          <p>综合部主管和董事长可新增、修改或启停主体；变更保留不可覆盖的历史版本，停用后不再用于新增业务。</p>
        </details>
        <t-button v-if="canMaintain" theme="primary" size="medium" @click="openCreate">新增我方公司</t-button>
      </template>
    </JgPageHeader>

    <t-alert
      v-if="maintenanceFeedback"
      :theme="maintenanceFeedback.theme"
      :message="maintenanceFeedback.text"
    />

    <section class="jg-ledger-card company-ledger-card">
      <div class="jg-ledger-card__tabs company-tabs-bar">
        <t-tabs v-model="filters.status" @change="load">
          <t-tab-panel value="all" label="全部主体" />
          <t-tab-panel value="active" label="启用中" />
          <t-tab-panel value="inactive" label="已停用" />
        </t-tabs>
      </div>

      <JgFilterBar
        v-model:keyword="filters.keyword"
        class="company-filter-bar"
        filter-mode="server"
        keyword-placeholder="搜索公司全称或统一社会信用代码（含历史版本）"
        keyword-aria-label="关键词"
        :show-search-button="true"
        :show-reset="true"
        :has-active-filters="Boolean(filters.keyword.trim())"
        :loading="loading"
        @search="load"
        @reset="resetKeywordFilter"
      />

      <BusinessFeedback
        v-if="errorMessage"
        state="error"
        title="主体台账加载失败"
        :description="errorMessage"
        action-label="重试"
        @action="load"
      />

      <div v-else-if="mobile" class="company-cards" :aria-busy="loading">
        <p v-if="loading && !rows.length" class="company-empty" role="status">正在读取公司主体…</p>
        <t-empty v-else-if="!rows.length" title="暂无符合条件的主体" />
        <article v-for="row in sortedRows" :key="row.id" class="company-card">
          <div class="company-card__heading">
            <h3>{{ row.name }}</h3>
            <t-tag :theme="row.isActive ? 'success' : 'default'" size="small" variant="light">
              {{ row.isActive ? '启用' : '停用' }}
            </t-tag>
          </div>
          <dl>
            <div>
              <dt>信用代码</dt>
              <dd>
                <JgCopyText
                  :text="row.unifiedSocialCreditCode"
                  label="统一社会信用代码"
                />
              </dd>
            </div>
            <div><dt>注册地址</dt><dd>{{ row.registeredAddress || '未填写' }}</dd></div>
            <div><dt>资料状态</dt><dd>{{ companyEntityDataStatusLabel(row.dataStatus) }}</dd></div>
            <div><dt>创建时间</dt><dd>{{ formatDateTime(row.createdAt) }}</dd></div>
            <div><dt>更新时间</dt><dd>{{ formatDateTime(row.updatedAt) }}</dd></div>
          </dl>
          <div class="company-card__actions">
            <t-button v-if="canMaintain" variant="text" size="small" @click="openEdit(row)">修改</t-button>
            <t-button
              v-if="canMaintain"
              variant="text"
              size="small"
              :theme="row.isActive ? 'danger' : 'primary'"
              @click="openStatusDialog(row)"
            >
              {{ row.isActive ? '停用' : '重新启用' }}
            </t-button>
            <t-button variant="text" size="small" theme="primary" @click="openHistory(row)">查看历史</t-button>
          </div>
        </article>
      </div>

      <div
        v-else
        class="jg-table-region jg-table-region--standard"
      >
        <JgLedgerTable
          row-key="id"
          size="small"
          scroll-mode="viewport"
          :table-content-width="tableContentWidth"
          :preferences="tablePrefs"
          :data="sortedRows"
          :loading="loading"
          empty="暂无符合条件的我方公司主体"
          @sort-change="onSortChange"
          @reset-preferences="onResetPreferences"
        >
          <template #toolbar-left>
            <span class="company-tabs-count">当前共 {{ sortedRows.length }} 家</span>
          </template>
          <template #unifiedSocialCreditCode="{ row }">
            <JgCopyText
              :text="row.unifiedSocialCreditCode"
              label="统一社会信用代码"
            />
          </template>
          <template #registeredAddress="{ row }">
            {{ row.registeredAddress || "未填写" }}
          </template>
          <template #dataStatus="{ row }">
            <t-tag size="small" variant="light" :theme="row.dataStatus === 'complete' ? 'success' : 'warning'">
              {{ companyEntityDataStatusLabel(row.dataStatus) }}
            </t-tag>
          </template>
          <template #isActive="{ row }">
            <t-tag size="small" variant="light" :theme="row.isActive ? 'success' : 'default'">
              {{ row.isActive ? "启用" : "停用" }}
            </t-tag>
          </template>
          <template #createdAt="{ row }">
            <span class="jg-mono-code">{{ formatDateTime(row.createdAt) }}</span>
          </template>
          <template #updatedAt="{ row }">
            <span class="jg-mono-code">{{ formatDateTime(row.updatedAt) }}</span>
          </template>
          <template #operation="{ row }">
            <t-space size="small">
              <t-button v-if="canMaintain" variant="text" size="small" @click="openEdit(row)">修改</t-button>
              <t-button
                v-if="canMaintain"
                variant="text"
                size="small"
                :theme="row.isActive ? 'danger' : 'primary'"
                @click="openStatusDialog(row)"
              >
                {{ row.isActive ? "停用" : "重新启用" }}
              </t-button>
              <t-button variant="text" size="small" theme="primary" @click="openHistory(row)">查看历史</t-button>
            </t-space>
          </template>
        </JgLedgerTable>
      </div>
    </section>

    <CompanyEntityFormDrawer
      v-model="formVisible"
      :entity="editingEntity"
      @dirty-change="formDirty = $event"
      @saved="afterSave"
    />
    <t-dialog
      attach="body"
      :visible="Boolean(statusEntity)"
      :header="statusEntity?.isActive ? '停用我方公司' : '重新启用我方公司'"
      :confirm-btn="{ content: statusEntity?.isActive ? '确认停用' : '确认启用', theme: statusEntity?.isActive ? 'danger' : 'primary', loading: savingStatus }"
      :close-on-overlay-click="false"
      :close-on-esc-keydown="!savingStatus"
      destroy-on-close
      :close-btn="!savingStatus"
      :cancel-btn="{ content: '取消', disabled: savingStatus }"
      @confirm="saveStatus"
      @cancel="closeStatusDialog"
      @close="closeStatusDialog"
    >
      <div class="company-status-dialog-body">
        <p v-if="statusEntity">
          {{
            statusEntity.isActive
              ? `停用「${statusEntity.name}」后不再用于新增业务，历史资料和业务记录保留。确认停用？`
              : `确认重新启用「${statusEntity.name}」？`
          }}
        </p>
        <t-alert
          v-if="statusDialogError"
          theme="error"
          :message="statusDialogError"
        />
      </div>
    </t-dialog>
    <CompanyEntityHistoryDrawer
      v-model="historyVisible"
      :entity-id="historyEntityId"
    />
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from "vue";
import type { TableSort } from "tdesign-vue-next";
import { useAuthStore } from "../../auth/auth.store";
import { useTablePreferences } from "../../app/use-table-preferences";
import type { PersonalTableSort } from "../../app/personal-table-preferences";
import {
  fetchCompanyEntityManagement,
  fetchCompanyEntityManagementCapability,
  updateCompanyEntityStatus,
  type CompanyEntityModel
} from "../../api/company-entity.api";
import { formatUnknownApiError } from "../../api/error-message";
import { formatBeijingDateTime } from "../../lib/date-display";
import { useUnsavedChangesGuard } from "../../lib/unsaved-changes-guard";
import BusinessFeedback from "../../components/BusinessFeedback.vue";
import JgPageHeader from "../../components/JgPageHeader.vue";
import JgFilterBar from "../../components/JgFilterBar.vue";
import JgCopyText from "../../components/JgCopyText.vue";
import JgLedgerTable from "../../components/JgLedgerTable.vue";
import { usePersonnelMobile } from "../organization/use-personnel-mobile";
import CompanyEntityFormDrawer from "./components/CompanyEntityFormDrawer.vue";
import CompanyEntityHistoryDrawer from "./components/CompanyEntityHistoryDrawer.vue";
import {
  COMPANY_ENTITY_LEDGER_COLUMNS,
  DEFAULT_COMPANY_ENTITY_SORT,
  companyEntityDataStatusLabel,
  createCompanyEntityRequestGate,
  parseCompanyEntitySortContext,
  resolveNextCompanyEntitySort,
  sortCompanyEntityRows
} from "./company-entity.config";

const auth = useAuthStore();
const mobile = usePersonnelMobile();
const maintenanceActions = ref<string[]>([]);
const canMaintain = computed(() => maintenanceActions.value.includes("update_company_entity"));
const formVisible = ref(false);
const formDirty = ref(false);
const companyEntityLeaveGuard = useUnsavedChangesGuard({
  isDirty: computed(() => formVisible.value && formDirty.value),
  message: "我方公司主体资料表单正在编辑中，离开后未保存的内容将丢失，确定要离开吗？"
});
const editingEntity = ref<CompanyEntityModel | null>(null);
const statusEntity = ref<CompanyEntityModel | null>(null);
const statusDialogError = ref("");
const savingStatus = ref(false);
const maintenanceFeedback = ref<{ theme: "success" | "error"; text: string } | null>(null);
const rows = ref<CompanyEntityModel[]>([]);
const loading = ref(false);
const errorMessage = ref("");
const filters = reactive<{ keyword: string; status: "all" | "active" | "inactive" }>({
  keyword: "",
  status: "all"
});
const tablePrefs = useTablePreferences<CompanyEntityModel>({
  pageId: "company-entity-ledger",
  schemaVersion: 3,
  userId: () => auth.user?.id,
  columns: COMPANY_ENTITY_LEDGER_COLUMNS,
  defaultSort: DEFAULT_COMPANY_ENTITY_SORT
});
const tableContentWidth = computed(() => {
  const total = tablePrefs.resolvedColumns.value.reduce((sum, col) => {
    const raw = Number(col.width ?? col.minWidth ?? 120);
    return sum + (Number.isFinite(raw) && raw > 0 ? raw : 120);
  }, 0);
  return `${total}px`;
});
let lastEffectiveSort: PersonalTableSort = tablePrefs.sort.value
  ? { ...tablePrefs.sort.value }
  : { ...DEFAULT_COMPANY_ENTITY_SORT };
const sortedRows = computed(() => sortCompanyEntityRows(rows.value, tablePrefs.sort.value));

function onSortChange(context?: TableSort | { sortBy?: string; descending?: boolean } | null) {
  const nextSort = resolveNextCompanyEntitySort(
    parseCompanyEntitySortContext(context),
    lastEffectiveSort
  );
  tablePrefs.setSort(nextSort);
  lastEffectiveSort = tablePrefs.sort.value
    ? { ...tablePrefs.sort.value }
    : { ...DEFAULT_COMPANY_ENTITY_SORT };
}

function onResetPreferences() {
  lastEffectiveSort = tablePrefs.sort.value
    ? { ...tablePrefs.sort.value }
    : { ...DEFAULT_COMPANY_ENTITY_SORT };
}
const historyVisible = ref(false);
const historyEntityId = ref<string | null>(null);
const requestGate = createCompanyEntityRequestGate();

function resetKeywordFilter() {
  filters.keyword = "";
  void load();
}

async function load() {
  const snapshot = listRequestSnapshot();
  const token = requestGate.begin(snapshot);
  loading.value = true;
  errorMessage.value = "";
  try {
    const result = await fetchCompanyEntityManagement({
      keyword: filters.keyword.trim() || undefined,
      status: filters.status
    });
    if (!requestGate.isCurrent(token, listRequestSnapshot())) return;
    rows.value = result;
  } catch (error) {
    if (!requestGate.isCurrent(token, listRequestSnapshot())) return;
    rows.value = [];
    errorMessage.value = formatUnknownApiError(error, "加载我方公司主体失败");
  } finally {
    if (requestGate.isCurrent(token, listRequestSnapshot())) {
      loading.value = false;
    }
  }
}

function listRequestSnapshot() {
  return `${filters.status}\u0000${filters.keyword.trim()}`;
}

function openHistory(entity: CompanyEntityModel) {
  historyEntityId.value = entity.id;
  historyVisible.value = true;
}

function formatDateTime(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "时间已留痕" : formatBeijingDateTime(date, { seconds: true });
}

function openCreate() {
  editingEntity.value = null;
  companyEntityLeaveGuard.resetSubmitted();
  formVisible.value = true;
}
function openEdit(entity: CompanyEntityModel) {
  editingEntity.value = entity;
  companyEntityLeaveGuard.resetSubmitted();
  formVisible.value = true;
}
function openStatusDialog(entity: CompanyEntityModel) {
  statusDialogError.value = "";
  statusEntity.value = entity;
}
function closeStatusDialog() {
  if (savingStatus.value) return;
  statusDialogError.value = "";
  statusEntity.value = null;
}
async function afterSave(warning: string | null) {
  companyEntityLeaveGuard.markSubmitted();
  maintenanceFeedback.value = {
    theme: "success",
    text: warning || "我方公司资料已保存"
  };
  await load();
  companyEntityLeaveGuard.resetSubmitted();
}
async function loadCapability() {
  try { maintenanceActions.value = (await fetchCompanyEntityManagementCapability()).availableActions; }
  catch { maintenanceActions.value = []; }
}
async function saveStatus() {
  const entity = statusEntity.value;
  if (!entity || savingStatus.value) return;
  savingStatus.value = true;
  statusDialogError.value = "";
  maintenanceFeedback.value = null;
  try {
    await saveCompanyStatusWithCapability(entity.id, !entity.isActive);
    statusEntity.value = null;
    maintenanceFeedback.value = {
      theme: "success",
      text: entity.isActive ? "我方公司已停用，历史记录保留" : "我方公司已重新启用"
    };
    await load();
  } catch (error) {
    const errorText = formatUnknownApiError(error, "更新主体状态失败");
    statusDialogError.value = errorText;
    maintenanceFeedback.value = { theme: "error", text: errorText };
  } finally { savingStatus.value = false; }
}
onMounted(() => { void load(); void loadCapability(); });
watch(
  () => [filters.keyword, filters.status],
  () => {
    requestGate.invalidate();
    loading.value = false;
  },
  { flush: "sync" }
);
async function saveCompanyStatusWithCapability(id: string, isActive: boolean) {
  const capability = await fetchCompanyEntityManagementCapability();
  const operationAllowed = capability.availableActions.includes("update_company_entity_status");
  if (!operationAllowed) throw new Error("维护权限已变化，请刷新后重试");
  return updateCompanyEntityStatus(id, isActive);
}
</script>

<style scoped>
.company-entity-page {
  display: grid;
  gap: var(--jg-space-md);
  min-width: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
}

.company-rules-toggle {
  position: relative;
  font-size: 13px;
}

.company-rules-toggle summary {
  cursor: pointer;
  color: var(--jg-color-text-secondary);
  list-style: none;
  padding: 4px 10px;
  border: 1px solid var(--jg-color-border);
  border-radius: 4px;
  background: var(--jg-color-bg-panel);
}

.company-rules-toggle summary::-webkit-details-marker {
  display: none;
}

.company-rules-toggle p {
  position: absolute;
  right: 0;
  top: calc(100% + 6px);
  z-index: var(--jg-z-summary-bar);
  width: min(340px, 86vw);
  margin: 0;
  padding: 10px 12px;
  border: 1px solid var(--jg-color-border);
  border-radius: 4px;
  background: var(--jg-color-bg-panel);
  color: var(--jg-color-text-secondary);
  font-size: 12px;
  line-height: 1.5;
}

.company-ledger-card { overflow: hidden; }

.company-tabs-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-inline-end: 16px;
}

.company-tabs-count {
  font-size: 12px;
  color: var(--jg-color-text-secondary);
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

.company-toolbar {
  padding: 10px 16px;
}

.company-embedded-toolbar {
  width: 100%;
}

.company-filter-bar :deep(.jg-filter-bar__keyword) {
  flex: 1 1 380px;
  max-width: 440px;
}

.company-search-input {
  flex: 1 1 300px;
  max-width: 440px;
}

.company-empty {
  margin: 0;
  padding: 24px 16px;
  text-align: center;
  color: var(--jg-color-text-secondary);
}

.company-cards {
  display: grid;
  min-width: 0;
  gap: 10px;
  padding: 12px;
}

.company-card {
  display: grid;
  min-width: 0;
  gap: 8px;
  padding: 12px 14px;
  border: 1px solid var(--jg-color-border);
  border-radius: 4px;
  background: var(--jg-color-bg-panel);
  overflow-wrap: anywhere;
}

.company-card h3 {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--jg-color-text-primary);
}

.company-card__heading,
.company-card__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 8px;
}

.company-card__heading { justify-content: space-between; }
.company-card__actions {
  justify-content: flex-end;
  padding-top: 6px;
  border-top: 1px dashed var(--jg-color-border);
}

.company-card dl {
  display: grid;
  gap: 4px;
  margin: 0;
  font-size: 12px;
}

.company-card dt,
.company-card dd { display: inline; margin: 0; }
.company-card dt { margin-right: 8px; color: var(--jg-color-text-secondary); }

.company-status-dialog-body {
  display: grid;
  gap: var(--jg-space-md);
}

.company-status-dialog-body p {
  margin: 0;
  color: var(--jg-color-text-secondary);
}

@media (max-width: 767px) {
  .company-filter-bar :deep(.jg-filter-bar__keyword) {
    flex: 1 1 100%;
    max-width: 100%;
  }
  .company-tabs-count { display: none; }
  .company-rules-toggle p { left: 0; right: auto; }
}
</style>
