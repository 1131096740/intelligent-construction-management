<template>
  <JgSlideDrawer
    v-model:visible="visible"
    title="主体历史"
    subtitle="不可覆盖的主体版本记录。"
    size="medium"
  >
    <section class="jg-surface-panel company-entity-history-panel">
      <BusinessFeedback
        v-if="loading"
        state="loading"
        title="正在加载历史"
        description="正在读取不可覆盖的主体版本。"
      />
      <BusinessFeedback
        v-else-if="errorMessage"
        state="error"
        title="历史加载失败"
        :description="errorMessage"
        action-label="重试"
        @action="load"
      />
      <div
        v-else-if="historyItems.length > 0"
        class="history-list"
      >
        <article
          v-for="item in historyItems"
          :key="item.id"
          class="history-item"
        >
          <header>
            <div>
              <strong>v{{ item.versionNo }} · {{ item.actionLabel }}</strong>
              <span>{{ item.createdAtLabel }}</span>
            </div>
            <t-tag
              variant="light-outline"
              :theme="item.isActive ? 'success' : 'default'"
            >
              {{ item.isActive ? "启用" : "停用" }}
            </t-tag>
          </header>
          <p>{{ item.actorName }} · {{ item.roleLabel }}</p>
          <dl>
            <template
              v-for="change in item.changes"
              :key="change.label"
            >
              <dt>{{ change.label }}</dt>
              <dd>{{ change.before }} → {{ change.after }}</dd>
            </template>
          </dl>
          <span
            v-if="item.changes.length === 0"
            class="no-change"
          >本版本为历史起点</span>
        </article>
      </div>
      <BusinessFeedback
        v-else
        state="info"
        title="暂无历史版本"
        description="当前主体尚未形成可展示的历史记录。"
      />
    </section>
  </JgSlideDrawer>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import {
  fetchCompanyEntityHistory,
  type CompanyEntityVersionModel
} from "../../../api/company-entity.api";
import { formatUnknownApiError } from "../../../api/error-message";
import BusinessFeedback from "../../../components/BusinessFeedback.vue";
import JgSlideDrawer from "../../../components/JgSlideDrawer.vue";
import { formatBeijingDateTime } from "../../../lib/date-display";
import {
  companyEntityActionLabel,
  companyEntityFieldChanges,
  companyEntityRoleLabel,
  createCompanyEntityRequestGate
} from "../company-entity.config";

const props = defineProps<{ modelValue: boolean; entityId: string | null }>();
const emit = defineEmits<{ "update:modelValue": [value: boolean] }>();
const visible = computed({
  get: () => props.modelValue,
  set: (value: boolean) => emit("update:modelValue", value)
});
const versions = ref<CompanyEntityVersionModel[]>([]);
const loading = ref(false);
const errorMessage = ref("");
const requestGate = createCompanyEntityRequestGate();

const historyItems = computed(() => versions.value.map((version, index) => ({
  id: version.id,
  versionNo: version.versionNo,
  actionLabel: companyEntityActionLabel(version.action),
  actorName: version.actorName,
  roleLabel: companyEntityRoleLabel(version.actorRoleKey),
  createdAtLabel: formatDateTime(version.createdAt),
  isActive: version.isActive,
  changes: companyEntityFieldChanges(version, versions.value[index + 1])
})));

watch(() => [props.modelValue, props.entityId] as const, ([isVisible]) => {
  if (isVisible) {
    void load();
    return;
  }
  requestGate.invalidate();
  versions.value = [];
  errorMessage.value = "";
  loading.value = false;
});

async function load() {
  const entityId = props.entityId;
  if (!entityId || !props.modelValue) return;
  const token = requestGate.begin(entityId);
  loading.value = true;
  errorMessage.value = "";
  versions.value = [];
  try {
    const result = await fetchCompanyEntityHistory(entityId);
    if (!requestGate.isCurrent(token, props.modelValue ? props.entityId ?? "" : "")) return;
    versions.value = [...result.versions].sort((a, b) => b.versionNo - a.versionNo);
  } catch (error) {
    if (!requestGate.isCurrent(token, props.modelValue ? props.entityId ?? "" : "")) return;
    errorMessage.value = formatUnknownApiError(error, "加载主体历史失败");
  } finally {
    if (requestGate.isCurrent(token, props.modelValue ? props.entityId ?? "" : "")) {
      loading.value = false;
    }
  }
}

function formatDateTime(value: string) {
  return formatBeijingDateTime(value, { seconds: true, emptyText: "时间已留痕" });
}
</script>

<style scoped>
.company-entity-history-panel {
  padding: var(--jg-space-xl);
  min-width: 0;
}

.history-list,
.history-item {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
  gap: var(--jg-space-md);
}

.history-item {
  padding: var(--jg-space-md);
  border: 1px solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  font-size: var(--jg-font-size-body);
}

.history-item header,
.history-item header > div {
  display: flex;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  min-width: 0;
}

.history-item header {
  flex-wrap: wrap;
  align-items: flex-start;
}

.history-item header > div {
  flex-direction: column;
  flex: 1 1 auto;
}

.history-item p,
.history-item dl {
  margin: 0;
  min-width: 0;
  overflow-wrap: anywhere;
}

.history-item p,
.history-item header span,
.no-change {
  color: var(--jg-color-text-tertiary);
}

.history-item dl {
  display: grid;
  grid-template-columns: minmax(100px, auto) minmax(0, 1fr);
  gap: var(--jg-space-xs) var(--jg-space-md);
}

.history-item dt,
.history-item dd {
  min-width: 0;
  overflow-wrap: anywhere;
}

.history-item dd {
  margin: 0;
}

@media (max-width: 767px) {
  .company-entity-history-panel {
    padding: var(--jg-space-md);
  }

  .history-item dl {
    grid-template-columns: minmax(0, 1fr);
    gap: var(--jg-space-xs);
  }
}
</style>
