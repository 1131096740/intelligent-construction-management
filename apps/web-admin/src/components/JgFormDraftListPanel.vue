<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { formatUnknownApiError } from "../api/error-message";
import {
  USER_FORM_DRAFT_SYNC_CHANNEL,
  broadcastUserFormDraftSync,
  deleteUserFormDraft,
  listUserFormDrafts,
  type UserFormDraftFormKey,
  type UserFormDraftSummary,
  type UserFormDraftSyncMessage
} from "../api/user-form-draft.api";

const props = withDefaults(
  defineProps<{
    formKey: UserFormDraftFormKey;
    scopeKey?: string;
    title?: string;
    emptyHidden?: boolean;
    collapsible?: boolean;
    defaultExpanded?: boolean;
    autoLoad?: boolean;
    activeDraftId?: string | null;
    channelName?: string;
  }>(),
  {
    scopeKey: undefined,
    title: "我的草稿",
    emptyHidden: true,
    collapsible: true,
    defaultExpanded: true,
    autoLoad: true,
    activeDraftId: null,
    channelName: USER_FORM_DRAFT_SYNC_CHANNEL
  }
);

const emit = defineEmits<{
  resume: [draft: UserFormDraftSummary];
  deleted: [draftId: string];
  loaded: [items: UserFormDraftSummary[]];
}>();

const senderId = `draft-panel-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const items = ref<UserFormDraftSummary[]>([]);
const loading = ref(false);
const errorMessage = ref("");
const expanded = ref(props.defaultExpanded);
const pendingDelete = ref<UserFormDraftSummary | null>(null);
const deleting = ref(false);
const deleteError = ref("");

const shouldRenderPanel = computed(() => {
  if (!props.emptyHidden) return true;
  return items.value.length > 0 || Boolean(errorMessage.value);
});

const deleteDialogVisible = computed({
  get: () => pendingDelete.value !== null,
  set: (value: boolean) => {
    if (!value && !deleting.value) {
      pendingDelete.value = null;
      deleteError.value = "";
    }
  }
});

function formatUpdatedAt(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "刚刚";
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${year}-${month}-${day} ${hh}:${mm}`;
}

async function refresh(): Promise<UserFormDraftSummary[]> {
  loading.value = true;
  errorMessage.value = "";
  try {
    const response = await listUserFormDrafts({
      formKey: props.formKey,
      ...(props.scopeKey ? { scopeKey: props.scopeKey } : {})
    });
    items.value = Array.isArray(response.items) ? response.items : [];
    emit("loaded", items.value);
    return items.value;
  } catch (error) {
    errorMessage.value = formatUnknownApiError(error, "加载草稿列表失败，请稍后重试。");
    return items.value;
  } finally {
    loading.value = false;
  }
}

function handleResume(item: UserFormDraftSummary) {
  emit("resume", item);
}

function requestDelete(item: UserFormDraftSummary) {
  deleteError.value = "";
  pendingDelete.value = item;
}

function cancelDelete() {
  if (deleting.value) return;
  pendingDelete.value = null;
  deleteError.value = "";
}

async function deleteUserFormDraftWithCapability(formKey: UserFormDraftFormKey, id: string) {
  const capability = await listUserFormDrafts({ formKey });
  const operationAllowed = capability.availableActions.includes("delete_draft");
  if (!operationAllowed) throw new Error("当前账号无权删除草稿");
  return deleteUserFormDraft(id);
}

async function confirmDelete() {
  const target = pendingDelete.value;
  if (!target || deleting.value) return;
  deleting.value = true;
  deleteError.value = "";
  try {
    await deleteUserFormDraftWithCapability(props.formKey, target.id);
    items.value = items.value.filter((entry) => entry.id !== target.id);
    pendingDelete.value = null;
    broadcastUserFormDraftSync(
      {
        type: "deleted",
        draftId: target.id,
        formKey: target.formKey,
        revision: target.revision + 1,
        senderId
      },
      props.channelName
    );
    emit("deleted", target.id);
    emit("loaded", items.value);
  } catch (error) {
    deleteError.value = formatUnknownApiError(error, "删除草稿失败，请稍后重试。");
  } finally {
    deleting.value = false;
  }
}

let channel: BroadcastChannel | null = null;
function bindSyncChannel() {
  if (typeof BroadcastChannel !== "function") return;
  try {
    channel = new BroadcastChannel(props.channelName);
    channel.onmessage = (event: MessageEvent) => {
      const msg = event.data as Partial<UserFormDraftSyncMessage> | null;
      if (!msg || typeof msg !== "object") return;
      if (msg.senderId === senderId) return;
      if (msg.formKey && msg.formKey !== props.formKey) return;
      if (msg.type === "updated" || msg.type === "deleted") {
        void refresh();
      }
    };
  } catch {
    channel = null;
  }
}

watch(
  () => [props.formKey, props.scopeKey] as const,
  () => {
    if (props.autoLoad) {
      void refresh();
    }
  }
);

onMounted(() => {
  bindSyncChannel();
  if (props.autoLoad) {
    void refresh();
  }
});

onBeforeUnmount(() => {
  if (channel) {
    try {
      channel.close();
    } catch {
      // Ignore channel close errors.
    }
    channel = null;
  }
});

defineExpose({
  refresh,
  items
});
</script>

<template>
  <section
    v-if="shouldRenderPanel"
    class="jg-draft-list-panel"
    aria-label="未提交草稿快捷列表"
  >
    <header class="jg-draft-list-panel__header">
      <div class="jg-draft-list-panel__title-group">
        <h3 class="jg-draft-list-panel__title">
          {{ title }}
        </h3>
        <t-tag
          size="small"
          variant="light"
          theme="primary"
        >
          {{ items.length }} 条
        </t-tag>
      </div>
      <div class="jg-draft-list-panel__header-actions">
        <t-button
          size="small"
          variant="text"
          :loading="loading"
          :disabled="loading"
          @click="refresh"
        >
          刷新
        </t-button>
        <t-button
          v-if="collapsible"
          size="small"
          variant="text"
          :aria-expanded="expanded"
          @click="expanded = !expanded"
        >
          {{ expanded ? "收起" : "展开" }}
        </t-button>
      </div>
    </header>

    <t-alert
      v-if="errorMessage"
      class="jg-draft-list-panel__alert"
      theme="error"
      title="草稿读取失败"
      :message="errorMessage"
    />

    <div
      v-if="expanded"
      class="jg-draft-list-panel__body"
    >
      <p
        v-if="!items.length && !loading && !errorMessage"
        class="jg-draft-list-panel__empty"
      >
        暂无已保存草稿
      </p>

      <ul
        v-else-if="items.length"
        class="jg-draft-list-panel__list"
      >
        <li
          v-for="item in items"
          :key="item.id"
          class="jg-draft-list-panel__item"
          :class="{ 'jg-draft-list-panel__item--active': activeDraftId === item.id }"
        >
          <div class="jg-draft-list-panel__item-main">
            <div class="jg-draft-list-panel__item-heading">
              <strong class="jg-draft-list-panel__item-title">{{ item.title || "未命名草稿" }}</strong>
              <t-tag
                v-if="activeDraftId === item.id"
                size="small"
                variant="light"
                theme="success"
              >
                当前编辑
              </t-tag>
            </div>
            <div class="jg-draft-list-panel__item-meta">
              <span
                v-if="item.amountText"
                class="jg-draft-list-panel__amount jg-money"
              >
                {{ item.amountText }}
              </span>
              <span v-if="item.attachmentCount > 0">附件 {{ item.attachmentCount }} 个</span>
              <span>更新于 {{ formatUpdatedAt(item.updatedAt) }}</span>
            </div>
          </div>

          <div class="jg-draft-list-panel__item-actions">
            <t-button
              size="small"
              theme="primary"
              variant="outline"
              @click="handleResume(item)"
            >
              继续编辑
            </t-button>
            <t-button
              size="small"
              theme="danger"
              variant="text"
              @click="requestDelete(item)"
            >
              删除
            </t-button>
          </div>
        </li>
      </ul>
    </div>

    <t-dialog
      v-model:visible="deleteDialogVisible"
      header="确认删除草稿？"
      :close-btn="!deleting"
      :close-on-overlay-click="false"
      :close-on-esc-keydown="!deleting"
      width="440px"
      @close="cancelDelete"
    >
      <div class="jg-draft-list-panel__delete-body">
        <p class="jg-draft-list-panel__delete-title">
          草稿摘要：<strong>{{ pendingDelete?.title || "未命名草稿" }}</strong>
        </p>
        <p
          v-if="pendingDelete?.amountText"
          class="jg-draft-list-panel__delete-meta"
        >
          草稿金额：<span class="jg-money">{{ pendingDelete.amountText }}</span>
        </p>
        <t-alert
          theme="warning"
          title="删除后无法恢复"
          message="删除仅移除这份未提交草稿，不会影响已正式提交的业务单据。"
        />
        <t-alert
          v-if="deleteError"
          theme="error"
          title="删除草稿失败"
          :message="deleteError"
        />
      </div>
      <template #footer>
        <div class="jg-draft-list-panel__delete-footer">
          <t-button
            variant="outline"
            :disabled="deleting"
            @click="cancelDelete"
          >
            取消
          </t-button>
          <t-button
            theme="danger"
            :loading="deleting"
            :disabled="deleting"
            @click="confirmDelete"
          >
            确认删除
          </t-button>
        </div>
      </template>
    </t-dialog>
  </section>
</template>

<style scoped>
.jg-draft-list-panel {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-surface);
}

.jg-draft-list-panel__header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
}

.jg-draft-list-panel__title-group {
  display: inline-flex;
  align-items: center;
  gap: var(--jg-space-sm);
}

.jg-draft-list-panel__title {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-section-title);
  font-weight: var(--jg-font-weight-semibold);
}

.jg-draft-list-panel__header-actions {
  display: inline-flex;
  align-items: center;
  gap: var(--jg-space-xs);
}

.jg-draft-list-panel__empty {
  margin: 0;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.jg-draft-list-panel__list {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-xs);
  margin: 0;
  padding: 0;
  list-style: none;
}

.jg-draft-list-panel__item {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm) var(--jg-space-md);
  padding: var(--jg-space-sm) var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
}

.jg-draft-list-panel__item--active {
  border-color: var(--jg-color-brand);
  background: var(--jg-color-bg-brand-soft);
}

.jg-draft-list-panel__item-main {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
  flex: 1 1 240px;
}

.jg-draft-list-panel__item-heading {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.jg-draft-list-panel__item-title {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
  overflow-wrap: anywhere;
}

.jg-draft-list-panel__item-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm) var(--jg-space-md);
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.jg-draft-list-panel__amount {
  color: var(--jg-color-text-primary);
  font-weight: var(--jg-font-weight-semibold);
}

.jg-draft-list-panel__item-actions {
  display: inline-flex;
  align-items: center;
  gap: var(--jg-space-xs);
  flex-shrink: 0;
}

.jg-draft-list-panel__delete-body {
  display: grid;
  gap: var(--jg-space-sm);
}

.jg-draft-list-panel__delete-title,
.jg-draft-list-panel__delete-meta {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
}

.jg-draft-list-panel__delete-footer {
  display: flex;
  justify-content: flex-end;
  gap: var(--jg-space-sm);
}
</style>
