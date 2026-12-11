<template>
  <JgWorkbenchShell title="维护合同模板">
    <template #actions>
      <t-button
        variant="outline"
        size="small"
        @click="router.push('/合同模板库')"
      >
        返回模板库
      </t-button>
      <JgBusinessRecordLink
        v-if="creationCapability?.canCreate"
        to="/合同模板库/版式/new/维护"
        appearance="button-primary"
        size="small"
        label="上传Word模板"
      />
    </template>
    <section class="jg-ledger-card layout-ledger">
      <div class="jg-ledger-card__tabs layout-ledger__head">
        <h2>Word 版式模板</h2>
        <span class="layout-ledger__count">共 {{ records.length }} 套</span>
      </div>
      <JgResultState
        :has-results="records.length > 0"
        :loading="loading"
        :error="message"
        empty-title="暂无 Word 模板"
        empty-description=""
        @retry="loadLayouts"
      >
        <div class="layout-list">
          <section
            v-for="record in records"
            :key="record.id"
            class="layout-group"
          >
            <header class="layout-group__head">
              <h3>{{ record.name }}</h3>
              <span>{{ record.versions.length }} 个版本</span>
            </header>
            <ul class="version-list">
              <li
                v-for="version in record.versions"
                :key="version.id"
                class="version-row"
              >
                <div class="version-facts">
                  <strong class="jg-mono-code">V{{ version.versionNo }}</strong>
                  <t-tag
                    size="small"
                    variant="light"
                    :theme="version.status === 'published' ? 'success' : 'default'"
                  >
                    {{ templateStatusLabel(version.status) }}
                  </t-tag>
                </div>
                <JgBusinessRecordLink
                  :new-tab="true"
                  :to="{ path: `/合同模板库/版式/${record.id}/维护`, query: { versionId: version.id } }"
                  size="small"
                  label="维护此版本"
                />
              </li>
            </ul>
          </section>
        </div>
      </JgResultState>
    </section>
  </JgWorkbenchShell>
</template>
<script setup lang="ts">
import { onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import { getLayoutCreationCapability, listMaintainedLayouts, type MaintainedLayout } from "../../api/contract-template-mapping.api";
import { formatUnknownApiError } from "../../api/error-message";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgResultState from "../../components/JgResultState.vue";
import JgWorkbenchShell from "../../components/JgWorkbenchShell.vue";
import { templateStatusLabel } from "../contracts/contract-labels";
const router = useRouter();
const records = ref<MaintainedLayout[]>([]);
const loading = ref(false);
const creationCapability = ref<{ canCreate: boolean } | null>(null);
const message = ref("");
async function loadLayouts() {
  loading.value = true;
  message.value = "";
  try {
    [records.value, creationCapability.value] = await Promise.all([listMaintainedLayouts(), getLayoutCreationCapability()]);
  } catch (error) {
    message.value = formatUnknownApiError(error, "模板读取失败");
  } finally {
    loading.value = false;
  }
}

onMounted(loadLayouts);
</script>
<style scoped>
.layout-ledger {
  min-width: 0;
}

.layout-ledger__head {
  min-height: 44px;
}

.layout-ledger__head h2 {
  margin: 0;
  font-size: var(--jg-font-size-section-title);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
}

.layout-ledger__count {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.layout-list {
  display: grid;
}

.layout-group {
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
}

.layout-group:last-child {
  border-bottom: 0;
}

.layout-group__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-sm) var(--jg-space-md);
  background: var(--jg-color-bg-muted);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
}

.layout-group__head h3 {
  margin: 0;
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
}

.layout-group__head span {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.version-list {
  padding: 0;
  margin: 0;
  list-style: none;
}

.version-row,
.version-facts {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}

.version-row {
  justify-content: space-between;
  padding: var(--jg-space-sm) var(--jg-space-md);
}

.version-row:hover {
  background: var(--jg-color-bg-muted);
}

.version-row + .version-row {
  border-top: var(--jg-border-width-base) solid var(--jg-color-border);
}
</style>
