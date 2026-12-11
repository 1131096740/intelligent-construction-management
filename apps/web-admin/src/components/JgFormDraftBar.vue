<script setup lang="ts">
import { computed, unref, type MaybeRef } from "vue";
import type { UserFormDraftDetail } from "../api/user-form-draft.api";
import type { ServerFormDraftStatus } from "../composables/useServerFormDraft";

export interface JgFormDraftBarBinding {
  enabled: MaybeRef<boolean>;
  draftId: MaybeRef<string | null>;
  status: MaybeRef<ServerFormDraftStatus>;
  lastSavedAt: MaybeRef<string | null>;
  errorMessage: MaybeRef<string>;
  schemaVersionWarning: MaybeRef<string>;
  conflictLatestDraft: MaybeRef<UserFormDraftDetail | null>;
  restoring: MaybeRef<boolean>;
  hasUnsavedChanges: MaybeRef<boolean>;
  leaveDialogVisible: MaybeRef<boolean>;
  leaveActionPending: MaybeRef<boolean>;
  saveDraft: () => Promise<UserFormDraftDetail | null>;
  reloadLatestDraft: () => Promise<UserFormDraftDetail | null>;
  overwriteWithCurrent: () => Promise<UserFormDraftDetail | null>;
  confirmSaveAndLeave: () => Promise<void>;
  confirmDiscardAndLeave: () => void;
  cancelLeave: () => void;
}

const props = withDefaults(
  defineProps<{
    draft: JgFormDraftBarBinding;
    saveButtonText?: string;
    showSaveButton?: boolean;
    compact?: boolean;
    disabled?: boolean;
  }>(),
  {
    saveButtonText: "保存草稿",
    showSaveButton: true,
    compact: false,
    disabled: false
  }
);

const emit = defineEmits<{
  saved: [draft: UserFormDraftDetail];
  reloaded: [draft: UserFormDraftDetail];
  overwritten: [draft: UserFormDraftDetail];
}>();

const isEnabled = computed(() => Boolean(unref(props.draft.enabled)));
const draftId = computed(() => unref(props.draft.draftId));
const status = computed(() => unref(props.draft.status));
const lastSavedAt = computed(() => unref(props.draft.lastSavedAt));
const errorMessage = computed(() => unref(props.draft.errorMessage));
const schemaVersionWarning = computed(() => unref(props.draft.schemaVersionWarning));
const conflictLatestDraft = computed(() => unref(props.draft.conflictLatestDraft));
const restoring = computed(() => Boolean(unref(props.draft.restoring)));
const hasUnsavedChanges = computed(() => Boolean(unref(props.draft.hasUnsavedChanges)));
const leaveDialogVisible = computed(() => Boolean(unref(props.draft.leaveDialogVisible)));
const leaveActionPending = computed(() => Boolean(unref(props.draft.leaveActionPending)));

const isSaving = computed(() => status.value === "saving");
const isConflict = computed(() => status.value === "conflict");

function formatClockTime(iso: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

const savedTimeText = computed(() => formatClockTime(lastSavedAt.value));

const statusTagTheme = computed<"default" | "primary" | "success" | "warning" | "danger">(() => {
  if (restoring.value || isSaving.value) return "primary";
  if (isConflict.value) return "warning";
  if (status.value === "error") return "danger";
  if (draftId.value) return "success";
  return "default";
});

const statusTagLabel = computed(() => {
  if (restoring.value) return "正在恢复草稿…";
  if (isSaving.value) return "正在保存草稿…";
  if (isConflict.value) return "草稿版本冲突";
  if (status.value === "error") return "草稿保存异常";
  if (draftId.value) {
    return savedTimeText.value ? `草稿已保存 ${savedTimeText.value}` : "草稿已保存";
  }
  return "未保存草稿";
});

const statusHintText = computed(() => {
  if (restoring.value) return "正在读取服务端草稿并回填表单内容…";
  if (isSaving.value) return "正在将当前草稿同步到服务器，请稍候…";
  if (isConflict.value) return "该草稿已在其他页面更新，自动保存已暂停，请选择处理方式。";
  if (status.value === "error") return "请点击“保存草稿”重试，当前表单内容仍保留在页面中。";
  if (draftId.value) {
    return hasUnsavedChanges.value
      ? "检测到新改动，将在 30 秒内自动静默保存（正式提交后自动清理）。"
      : "已开启自动保存，可随时离开并在首页“我的草稿”继续填写。";
  }
  return "未填完可随时保存草稿，正式提交成功后会自动清理草稿。";
});

const conflictMessage = computed(() => {
  if (errorMessage.value) return errorMessage.value;
  const latestTime = formatClockTime(conflictLatestDraft.value?.updatedAt ?? null);
  return latestTime
    ? `该草稿已于 ${latestTime} 在其他页面更新。您可以加载最新草稿，或用当前页面内容覆盖。`
    : "该草稿已在其他页面更新。您可以加载最新草稿，或用当前页面内容覆盖。";
});

const leaveDialogDescription = computed(() =>
  draftId.value
    ? "当前草稿有尚未保存的最新改动。选择“保存为草稿并离开”将同步更新服务端草稿，稍后可在首页“我的草稿”继续填写。"
    : "当前表单有尚未提交的内容。保存为草稿后，可随时从首页“我的草稿”或当前业务入口继续填写。"
);

async function handleSave() {
  if (props.disabled || isSaving.value || restoring.value || isConflict.value) return;
  const saved = await props.draft.saveDraft();
  if (saved) {
    emit("saved", saved);
  }
}

async function handleReloadLatest() {
  if (isSaving.value || restoring.value) return;
  const reloaded = await props.draft.reloadLatestDraft();
  if (reloaded) {
    emit("reloaded", reloaded);
  }
}

async function handleOverwrite() {
  if (isSaving.value || restoring.value) return;
  const overwritten = await props.draft.overwriteWithCurrent();
  if (overwritten) {
    emit("overwritten", overwritten);
  }
}

function handleCancelLeave() {
  if (leaveActionPending.value) return;
  props.draft.cancelLeave();
}

function handleDiscardAndLeave() {
  if (leaveActionPending.value) return;
  props.draft.confirmDiscardAndLeave();
}

async function handleSaveAndLeave() {
  if (leaveActionPending.value) return;
  await props.draft.confirmSaveAndLeave();
}
</script>

<template>
  <section
    v-if="isEnabled"
    class="jg-form-draft-bar"
    :class="{ 'jg-form-draft-bar--compact': compact }"
    aria-label="表单草稿状态栏"
  >
    <div class="jg-form-draft-bar__row">
      <div class="jg-form-draft-bar__status">
        <t-tag
          size="small"
          variant="light"
          :theme="statusTagTheme"
        >
          {{ statusTagLabel }}
        </t-tag>
        <span class="jg-form-draft-bar__hint">{{ statusHintText }}</span>
      </div>
      <div class="jg-form-draft-bar__actions">
        <slot name="actions" />
        <t-button
          v-if="showSaveButton"
          size="small"
          variant="outline"
          theme="primary"
          :loading="isSaving"
          :disabled="disabled || isSaving || restoring || isConflict"
          @click="handleSave"
        >
          {{ saveButtonText }}
        </t-button>
      </div>
    </div>

    <t-alert
      v-if="schemaVersionWarning"
      class="jg-form-draft-bar__alert"
      theme="warning"
      title="草稿表单版本提示"
      :message="schemaVersionWarning"
    />

    <div
      v-if="isConflict"
      class="jg-form-draft-bar__conflict"
      role="alert"
    >
      <t-alert
        theme="warning"
        title="草稿已在其他页面更新"
        :message="conflictMessage"
      />
      <div class="jg-form-draft-bar__conflict-actions">
        <t-button
          size="small"
          theme="primary"
          :loading="restoring"
          :disabled="isSaving || restoring"
          @click="handleReloadLatest"
        >
          加载最新草稿
        </t-button>
        <t-button
          size="small"
          variant="outline"
          theme="warning"
          :loading="isSaving"
          :disabled="isSaving || restoring"
          @click="handleOverwrite"
        >
          用当前内容覆盖
        </t-button>
      </div>
    </div>

    <t-alert
      v-else-if="status === 'error' && errorMessage"
      class="jg-form-draft-bar__alert"
      theme="error"
      title="草稿操作未完成"
      :message="errorMessage"
    />

    <t-dialog
      :visible="leaveDialogVisible"
      header="离开前是否保存草稿？"
      :close-btn="!leaveActionPending"
      :close-on-overlay-click="false"
      :close-on-esc-keydown="!leaveActionPending"
      width="480px"
      @close="handleCancelLeave"
    >
      <div class="jg-form-draft-bar__leave-body">
        <p class="jg-form-draft-bar__leave-desc">
          {{ leaveDialogDescription }}
        </p>
      </div>
      <template #footer>
        <div class="jg-form-draft-bar__leave-footer">
          <t-button
            variant="outline"
            :disabled="leaveActionPending"
            @click="handleCancelLeave"
          >
            继续编辑
          </t-button>
          <t-button
            variant="outline"
            theme="danger"
            :disabled="leaveActionPending"
            @click="handleDiscardAndLeave"
          >
            直接放弃离开
          </t-button>
          <t-button
            theme="primary"
            :loading="leaveActionPending"
            :disabled="leaveActionPending"
            @click="handleSaveAndLeave"
          >
            保存为草稿并离开
          </t-button>
        </div>
      </template>
    </t-dialog>
  </section>
</template>

<style scoped>
.jg-form-draft-bar {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
  padding: var(--jg-space-sm-plus) var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-muted);
}

.jg-form-draft-bar--compact {
  padding: var(--jg-space-sm) var(--jg-space-md);
}

.jg-form-draft-bar__row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm) var(--jg-space-md);
}

.jg-form-draft-bar__status {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
  min-width: 0;
}

.jg-form-draft-bar__hint {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  line-height: 1.4;
}

.jg-form-draft-bar__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.jg-form-draft-bar__conflict {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
  padding: var(--jg-space-sm);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-warning-soft);
}

.jg-form-draft-bar__conflict-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.jg-form-draft-bar__leave-body {
  display: grid;
  gap: var(--jg-space-sm);
}

.jg-form-draft-bar__leave-desc {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  line-height: 1.55;
}

.jg-form-draft-bar__leave-footer {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: var(--jg-space-sm);
}
</style>
