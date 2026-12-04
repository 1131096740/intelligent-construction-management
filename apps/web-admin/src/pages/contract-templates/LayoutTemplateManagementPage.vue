<template>
  <JgWorkbenchShell
    title="维护合同模板"
    description="上传 Word 源文件，选择自动填写位置并核对样张。"
  >
    <template #actions>
      <t-button
        variant="outline"
        @click="router.push('/合同模板库')"
      >
        返回模板库
      </t-button>
      <t-button
        v-if="creationCapability?.canCreate"
        theme="primary"
        @click="router.push('/合同模板库/版式/new/维护')"
      >
        上传Word模板
      </t-button>
    </template>
    <JgResultState
      :has-results="records.length > 0"
      :loading="loading"
      :error="message"
      empty-title="暂无 Word 模板"
      empty-description=""
      @retry="loadLayouts"
    >
      <div class="layout-list">
        <t-card
          v-for="record in records"
          :key="record.id"
          :title="record.name"
          bordered
        >
          <ul class="version-list">
            <li
              v-for="version in record.versions"
              :key="version.id"
              class="version-row"
            >
              <div class="version-facts">
                <strong>V{{ version.versionNo }}</strong>
                <t-tag
                  variant="light"
                  :theme="version.status === 'published' ? 'success' : 'default'"
                >
                  {{ templateStatusLabel(version.status) }}
                </t-tag>
              </div>
              <t-button
                variant="outline"
                @click="router.push({ path: `/合同模板库/版式/${record.id}/维护`, query: { versionId: version.id } })"
              >
                维护此版本
              </t-button>
            </li>
          </ul>
        </t-card>
      </div>
    </JgResultState>
  </JgWorkbenchShell>
</template>
<script setup lang="ts">
import { onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import { getLayoutCreationCapability, listMaintainedLayouts, type MaintainedLayout } from "../../api/contract-template-mapping.api";
import { formatUnknownApiError } from "../../api/error-message";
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
.layout-list {
  display: grid;
  gap: var(--jg-space-md);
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
  padding-block: var(--jg-space-sm);
}

.version-row + .version-row {
  border-top: var(--jg-border-width-base) solid var(--jg-color-border);
}
</style>
