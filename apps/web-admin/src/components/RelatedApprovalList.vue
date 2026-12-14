<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import { fetchRelatedApprovals, type ApprovalProgress } from "../api/approval-progress.api";
import ApprovalProgressPanel from "./ApprovalProgressPanel.vue";
const props = defineProps<{
  view?: "participant" | "viewable";
  introText?: string;
  emptyText?: string;
}>();
const items = ref<ApprovalProgress[]>([]);
const cursor = ref<string | null>(null);
const selected = ref("");
const loading = ref(false);
const error = ref("");
const refreshVersion = ref(0);
let generation = 0;
let controller: AbortController | null = null;
async function load(more = false) {
  if (loading.value) return;
  const own = ++generation;
  const request = new AbortController();
  controller = request;
  loading.value = true;
  error.value = "";
  try {
    let scanCursor = more ? cursor.value ?? undefined : undefined;
    const visited = new Set<string>();
    for (;;) {
      if (scanCursor) visited.add(scanCursor);
      const result = await fetchRelatedApprovals(scanCursor ? { cursor: scanCursor, view: props.view } : { view: props.view }, request.signal);
      if (own !== generation) return;
      if (result.nextCursor && visited.has(result.nextCursor)) throw new Error("审批列表翻页异常，请刷新后重试");
      if (result.items.length || !result.nextCursor) {
        if (more) {
          const existingIds = new Set(items.value.map((entry) => entry.id));
          const uniqueNew = result.items.filter((entry) => !existingIds.has(entry.id));
          if (!uniqueNew.length && result.nextCursor) {
            scanCursor = result.nextCursor;
            continue;
          }
          items.value = [...items.value, ...uniqueNew];
        } else {
          items.value = result.items;
          refreshVersion.value++;
        }
        cursor.value = result.nextCursor;
        return;
      }
      scanCursor = result.nextCursor;
    }
  } catch (cause) {
    if (own === generation && !request.signal.aborted) error.value = cause instanceof Error ? cause.message : "读取相关审批失败";
  } finally {
    if (own === generation) { loading.value = false; controller = null; }
  }
}
watch(
  () => props.view,
  () => {
    generation++;
    controller?.abort();
    controller = null;
    loading.value = false;
    error.value = "";
    items.value = [];
    cursor.value = null;
    selected.value = "";
    void load(false);
  }
);
onMounted(() => { void load(); });
onBeforeUnmount(() => { generation++; controller?.abort(); controller = null; });
</script>
<template>
  <section class="related-approvals">
    <div class="jg-ledger-card__toolbar related-approvals__toolbar">
      <span class="related-approvals__meta">{{ introText ?? "与你相关的审批流程" }} · 共 {{ items.length }} 项</span>
    </div>
    <div
      v-if="error"
      class="related-approvals__alert"
    >
      <t-alert
        theme="error"
        :message="error"
      >
        <template #operation>
          <t-button
            size="small"
            variant="text"
            :loading="loading"
            @click="load()"
          >
            重试
          </t-button>
        </template>
      </t-alert>
    </div>
    <p
      v-if="loading && !items.length"
      class="related-approvals__empty"
      role="status"
    >
      正在读取相关审批流程...
    </p>
    <p
      v-else-if="!loading && !error && !items.length"
      class="related-approvals__empty"
    >
      {{ emptyText ?? "暂无与你相关的审批流程。" }}
    </p>
    <div
      v-if="items.length"
      class="related-approvals__rows"
    >
      <article
        v-for="item in items"
        :key="item.id"
        class="related-approvals__row"
      >
        <div class="related-approvals__row-head">
          <div class="related-approvals__row-main">
            <strong>{{ item.title }}</strong>
            <span class="jg-mono-code">{{ item.businessCode }}</span>
          </div>
          <t-button
            variant="text"
            theme="primary"
            @click="selected = selected === item.id ? '' : item.id"
          >
            {{ selected === item.id ? '收起进度' : item.viewerOnly ? '查看完整进度' : '查看完整进度与短信催办' }}
          </t-button>
        </div>
        <p class="related-approvals__row-meta">
          {{ item.projectName }} · {{ item.applicant.name }}发起 · {{ item.currentNodeName }}<span v-if="item.parallelCompletion"> · 并联完成 {{ item.parallelCompletion.completed }}/{{ item.parallelCompletion.total }}</span>
          <span v-if="item.viewerOnly"> · 仅可查看审批进度</span>
        </p>
        <ApprovalProgressPanel
          v-if="selected === item.id"
          :instance-id="item.id"
          :refresh-key="String(refreshVersion)"
          :viewer="view === 'viewable'"
        />
      </article>
    </div>
    <div
      v-if="cursor"
      class="jg-ledger-card__footer"
    >
      <span>已加载 {{ items.length }} 条流程</span>
      <t-button
        size="small"
        variant="outline"
        :loading="loading"
        @click="load(true)"
      >
        加载更多流程
      </t-button>
    </div>
  </section>
</template>
<style scoped>
.related-approvals { display: grid; min-width: 0; overflow-wrap: anywhere; }
.related-approvals__toolbar { display: flex; align-items: center; justify-content: space-between; gap: var(--jg-space-sm); flex-wrap: wrap; }
.related-approvals__meta { font-size: var(--jg-font-size-meta); color: var(--jg-color-text-secondary); }
.related-approvals__alert { padding: var(--jg-space-sm) var(--jg-space-md); }
.related-approvals__empty { margin: 0; padding: var(--jg-space-xl) var(--jg-space-lg); text-align: center; color: var(--jg-color-text-tertiary); font-size: var(--jg-font-size-meta); }
.related-approvals__rows { display: grid; }
.related-approvals__row {
  display: grid;
  gap: var(--jg-space-xs);
  padding: var(--jg-space-md);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
}
.related-approvals__row:last-child { border-bottom: 0; }
.related-approvals__row-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  flex-wrap: wrap;
}
.related-approvals__row-main {
  display: flex;
  align-items: baseline;
  gap: var(--jg-space-sm);
  flex-wrap: wrap;
  min-width: 0;
}
.related-approvals__row-main strong { color: var(--jg-color-text-primary); font-size: var(--jg-font-size-body); }
.related-approvals__row-meta { margin: 0; color: var(--jg-color-text-secondary); font-size: var(--jg-font-size-meta); }
</style>
