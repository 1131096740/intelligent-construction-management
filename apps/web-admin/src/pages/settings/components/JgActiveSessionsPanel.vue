<template>
  <t-card
    title="登录设备与在线会话"
    :bordered="true"
    class="jg-sessions-card"
  >
    <template #actions>
      <t-button
        v-if="otherSessionCount > 0 && sessionActionEnabled('revoke_other_sessions')"
        theme="danger"
        variant="outline"
        size="small"
        class="jg-session-revoke-others-btn"
        :loading="revokeOthersBusy"
        @click="openRevokeOthersDialog"
      >
        下线其他所有设备（{{ otherSessionCount }}）
      </t-button>
    </template>

    <t-alert
      v-if="errorMessage"
      theme="error"
      :message="errorMessage"
      class="jg-sessions-alert"
    >
      <template #operation>
        <t-button variant="text" size="small" @click="loadSessions">重试</t-button>
      </template>
    </t-alert>

    <t-alert
      v-if="feedbackMessage"
      :theme="feedbackTone"
      :message="feedbackMessage"
      class="jg-sessions-alert"
    />

    <t-skeleton
      v-if="loading && !sessions.length"
      :loading="true"
      theme="paragraph"
    />

    <div
      v-else-if="sessions.length && isCompact"
      class="jg-session-cards"
      aria-label="登录设备与在线会话列表"
    >
      <BusinessRecordCard
        v-for="row in sortedSessions"
        :key="row.id"
        :title="row.deviceLabel"
        :context="`IP：${row.ipAddress}`"
      >
        <template #status>
          <t-tag
            v-if="row.isCurrent"
            theme="primary"
            variant="light"
            size="small"
          >
            当前设备
          </t-tag>
          <span v-else class="jg-session-current-note">其他设备</span>
        </template>
        <template #details>
          <dl>
            <dt>登录时间</dt><dd class="jg-session-mono">{{ formatSessionTime(row.loginAt) }}</dd>
            <dt>最近活跃</dt><dd class="jg-session-mono">{{ formatSessionTime(row.lastActiveAt) }}</dd>
          </dl>
        </template>
        <template #actions>
          <span v-if="row.isCurrent" class="jg-session-current-note">本机使用中</span>
          <t-button
            v-else-if="sessionActionEnabled('revoke_session')"
            variant="outline"
            theme="danger"
            size="small"
            class="jg-session-action-btn"
            :loading="revokingId === row.id"
            @click="confirmSingleRevoke(row)"
          >
            下线
          </t-button>
        </template>
      </BusinessRecordCard>
    </div>

    <div v-else-if="sessions.length" class="jg-table-region">
      <JgLedgerTable
        row-key="id"
        size="small"
        table-width-mode="auto"
        :table-content-width="sessionsTableContentWidth"
        :preferences="tablePrefs"
        :data="sortedSessions"
        :loading="loading"
        @sort-change="onSortChange"
        @reset-preferences="onResetPreferences"
      >
        <template #device="{ row }">
          <div class="jg-session-device-cell">
            <strong>{{ row.deviceLabel }}</strong>
            <t-tag
              v-if="row.isCurrent"
              theme="primary"
              variant="light"
              size="small"
            >
              当前设备
            </t-tag>
          </div>
        </template>
        <template #ipAddress="{ row }">
          <span class="jg-session-mono">{{ row.ipAddress }}</span>
        </template>
        <template #loginAt="{ row }">
          <span class="jg-session-mono">{{ formatSessionTime(row.loginAt) }}</span>
        </template>
        <template #lastActiveAt="{ row }">
          <span class="jg-session-mono">{{ formatSessionTime(row.lastActiveAt) }}</span>
        </template>
        <template #action="{ row }">
          <span v-if="row.isCurrent" class="jg-session-current-note">本机使用中</span>
          <t-button
            v-else-if="sessionActionEnabled('revoke_session')"
            variant="text"
            theme="danger"
            size="small"
            class="jg-session-action-btn"
            :loading="revokingId === row.id"
            @click="confirmSingleRevoke(row)"
          >
            下线
          </t-button>
        </template>
      </JgLedgerTable>
    </div>

    <p v-else class="jg-sessions-empty">暂无其他活跃登录会话。</p>

    <t-dialog
      attach="body"
      v-if="sessionActionEnabled('revoke_other_sessions')"
      v-model:visible="revokeOthersDialogOpen"
      header="确认下线其他所有设备"
      :confirm-btn="{ content: '确认下线', theme: 'danger', loading: revokeOthersBusy }"
      :cancel-btn="{ content: '取消', disabled: revokeOthersBusy }"
      :close-btn="!revokeOthersBusy"
      :close-on-overlay-click="false"
      :close-on-esc-keydown="!revokeOthersBusy"
      theme="danger"
      @confirm="handleRevokeOthers"
      @cancel="closeRevokeOthersDialog"
      @close="closeRevokeOthersDialog"
    >
      <div class="jg-session-dialog-body">
        <p class="jg-session-confirm-text">
          确认立即下线除当前设备外的全部 {{ otherSessionCount }} 台在线设备？下线后这些设备将无法续期访问，本操作会写入安全审计日志。
        </p>
        <t-alert
          v-if="revokeOthersError"
          theme="error"
          :message="revokeOthersError"
        />
      </div>
    </t-dialog>

    <t-dialog
      attach="body"
      v-if="sessionActionEnabled('revoke_session')"
      v-model:visible="singleRevokeDialogOpen"
      header="确认下线该设备"
      :confirm-btn="{ content: '确认下线', theme: 'danger', loading: Boolean(revokingId) }"
      :cancel-btn="{ content: '取消', disabled: Boolean(revokingId) }"
      :close-btn="!revokingId"
      :close-on-overlay-click="false"
      :close-on-esc-keydown="!revokingId"
      theme="danger"
      @confirm="handleRevokeSingle"
      @cancel="closeSingleRevokeDialog"
      @close="closeSingleRevokeDialog"
    >
      <div class="jg-session-dialog-body">
        <p v-if="pendingRevokeTarget" class="jg-session-confirm-text">
          确认下线「{{ pendingRevokeTarget.deviceLabel }}」（IP：{{ pendingRevokeTarget.ipAddress }}）的登录会话？
        </p>
        <t-alert
          v-if="singleRevokeError"
          theme="error"
          :message="singleRevokeError"
        />
      </div>
    </t-dialog>
  </t-card>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, shallowRef } from "vue";
import type { TableSort } from "tdesign-vue-next";
import {
  fetchActiveSessions,
  revokeActiveSession,
  revokeOtherActiveSessions,
  type ActiveSessionItem
} from "../../../api/auth-sessions.api";
import { formatUnknownApiError } from "../../../api/error-message";
import { formatBeijingDateTime } from "../../../lib/date-display";
import { useAuthStore } from "../../../auth/auth.store";
import { useCompactViewport } from "../../../composables/useCompactViewport";
import { useTablePreferences } from "../../../app/use-table-preferences";
import type { PersonalTableSort } from "../../../app/personal-table-preferences";
import BusinessRecordCard from "../../../components/BusinessRecordCard.vue";
import JgLedgerTable from "../../../components/JgLedgerTable.vue";
import {
  ACTIVE_SESSION_COLUMNS,
  DEFAULT_ACTIVE_SESSIONS_SORT,
  parseSettingsTableSortContext,
  resolveNextSettingsTableSort,
  sortActiveSessions
} from "../settings-ledger.config";

const props = defineProps<{
  preloaded?: ActiveSessionItem[];
}>();

const auth = useAuthStore();
const isCompact = useCompactViewport();
const sessions = ref<ActiveSessionItem[]>(props.preloaded ? [...props.preloaded] : []);
const sessionAvailableActions = shallowRef<Array<
  "revoke_session" | "revoke_other_sessions"
> | null>(null);
const loading = ref(false);
const errorMessage = ref("");
const feedbackMessage = ref("");
const feedbackTone = ref<"success" | "warning">("success");
const revokeOthersDialogOpen = ref(false);
const revokeOthersBusy = ref(false);
const revokeOthersError = ref("");
const singleRevokeDialogOpen = ref(false);
const pendingRevokeTarget = ref<ActiveSessionItem | null>(null);
const singleRevokeError = ref("");
const revokingId = ref<string | null>(null);

const otherSessionCount = computed(
  () => sessions.value.filter((item) => !item.isCurrent).length
);

const tablePrefs = useTablePreferences<ActiveSessionItem>({
  pageId: "settings-active-sessions",
  schemaVersion: 3,
  userId: () => auth.user?.id,
  columns: ACTIVE_SESSION_COLUMNS,
  defaultSort: DEFAULT_ACTIVE_SESSIONS_SORT
});
const sessionsTableContentWidth = computed(() => {
  const total = tablePrefs.resolvedColumns.value.reduce((sum, col) => {
    const raw = Number(col.width ?? col.minWidth ?? 100);
    return sum + (Number.isFinite(raw) && raw > 0 ? raw : 100);
  }, 0);
  return `${total}px`;
});
let lastEffectiveSort: PersonalTableSort = tablePrefs.sort.value
  ? { ...tablePrefs.sort.value }
  : { ...DEFAULT_ACTIVE_SESSIONS_SORT };
const sortedSessions = computed(() =>
  sortActiveSessions(sessions.value, tablePrefs.sort.value)
);

function onSortChange(context?: TableSort | { sortBy?: string; descending?: boolean } | null) {
  const nextSort = resolveNextSettingsTableSort(
    parseSettingsTableSortContext(context),
    lastEffectiveSort,
    DEFAULT_ACTIVE_SESSIONS_SORT
  );
  tablePrefs.setSort(nextSort);
  lastEffectiveSort = tablePrefs.sort.value
    ? { ...tablePrefs.sort.value }
    : { ...DEFAULT_ACTIVE_SESSIONS_SORT };
}

function onResetPreferences() {
  lastEffectiveSort = tablePrefs.sort.value
    ? { ...tablePrefs.sort.value }
    : { ...DEFAULT_ACTIVE_SESSIONS_SORT };
}

function formatSessionTime(iso: string): string {
  return formatBeijingDateTime(iso, { seconds: false, emptyText: "—" });
}

function sessionActionEnabled(key: "revoke_session" | "revoke_other_sessions") {
  return sessionAvailableActions.value !== null
    && sessionAvailableActions.value.includes(key);
}

async function loadSessions() {
  loading.value = true;
  errorMessage.value = "";
  try {
    const result = await fetchActiveSessions();
    sessions.value = result.sessions;
    sessionAvailableActions.value = result.availableActions;
  } catch (error) {
    errorMessage.value = formatUnknownApiError(error, "读取在线设备清单失败，请稍后重试");
  } finally {
    loading.value = false;
  }
}

function openRevokeOthersDialog() {
  revokeOthersError.value = "";
  revokeOthersDialogOpen.value = true;
}

function closeRevokeOthersDialog() {
  if (revokeOthersBusy.value) return;
  revokeOthersError.value = "";
  revokeOthersDialogOpen.value = false;
}

function confirmSingleRevoke(item: ActiveSessionItem) {
  singleRevokeError.value = "";
  pendingRevokeTarget.value = item;
  singleRevokeDialogOpen.value = true;
}

function closeSingleRevokeDialog() {
  if (revokingId.value) return;
  singleRevokeError.value = "";
  singleRevokeDialogOpen.value = false;
  pendingRevokeTarget.value = null;
}

let revokeSinglePromise: Promise<void> | null = null;
let revokeOthersPromise: Promise<void> | null = null;

function handleRevokeSingle() {
  if (revokeSinglePromise) return revokeSinglePromise;
  const target = pendingRevokeTarget.value;
  if (!target) return;
  revokingId.value = target.id;
  feedbackMessage.value = "";
  singleRevokeError.value = "";
  const request = revokeActiveSession(target.id);
  revokeSinglePromise = request
    .then(async () => {
      singleRevokeDialogOpen.value = false;
      pendingRevokeTarget.value = null;
      singleRevokeError.value = "";
      feedbackTone.value = "success";
      feedbackMessage.value = `已下线设备「${target.deviceLabel}」。`;
      await loadSessions();
    })
    .catch((error: unknown) => {
      singleRevokeError.value = formatUnknownApiError(error, "下线设备失败，请稍后重试");
    })
    .finally(() => {
      revokingId.value = null;
      revokeSinglePromise = null;
    });
  return revokeSinglePromise;
}

function handleRevokeOthers() {
  if (revokeOthersPromise) return revokeOthersPromise;
  revokeOthersBusy.value = true;
  feedbackMessage.value = "";
  revokeOthersError.value = "";
  const request = revokeOtherActiveSessions(auth.refreshToken);
  revokeOthersPromise = request
    .then(async (result) => {
      revokeOthersDialogOpen.value = false;
      revokeOthersError.value = "";
      feedbackTone.value = "success";
      feedbackMessage.value =
        result.revokedCount > 0
          ? `已下线其他 ${result.revokedCount} 台设备，当前设备保持登录状态。`
          : "当前没有其他在线设备需要下线。";
      await loadSessions();
    })
    .catch((error: unknown) => {
      revokeOthersError.value = formatUnknownApiError(error, "下线其他设备失败，请稍后重试");
    })
    .finally(() => {
      revokeOthersBusy.value = false;
      revokeOthersPromise = null;
    });
  return revokeOthersPromise;
}

onMounted(() => {
  if (!props.preloaded) {
    void loadSessions();
  }
});
</script>

<style scoped>
.jg-sessions-card {
  margin-top: var(--jg-space-lg);
  border-radius: var(--jg-radius-panel);
  border-color: var(--jg-color-border);
  background: var(--jg-color-bg-surface);
}

.jg-sessions-alert {
  margin-bottom: var(--jg-space-md);
}

.jg-session-device-cell {
  display: flex;
  align-items: center;
  gap: var(--jg-space-sm);
  flex-wrap: wrap;
}

.jg-session-mono {
  font-family: var(--jg-font-family-mono);
  font-variant-numeric: tabular-nums;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
  white-space: nowrap;
}

.jg-session-current-note {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-tertiary);
}

.jg-session-dialog-body {
  display: grid;
  gap: var(--jg-space-md);
}

.jg-sessions-empty,
.jg-session-confirm-text {
  margin: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-body);
  line-height: var(--jg-line-height-body);
}

.jg-session-cards {
  display: grid;
  gap: var(--jg-space-sm);
  min-width: 0;
}

.jg-session-cards :deep(dl) {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: var(--jg-space-xs) var(--jg-space-md);
  margin: 0;
}

@media (max-width: 767px) {
  .jg-sessions-card :deep(.t-card__header) {
    flex-direction: column;
    align-items: stretch;
    gap: var(--jg-space-sm);
    padding: var(--jg-space-md);
  }

  .jg-sessions-card :deep(.t-card__header-wrapper) {
    flex: 0 1 auto;
    min-width: 0;
  }

  .jg-sessions-card :deep(.t-card__title) {
    word-break: normal;
    overflow-wrap: anywhere;
  }

  .jg-sessions-card :deep(.t-card__actions) {
    display: flex;
    flex-wrap: wrap;
    width: 100%;
    margin-left: 0;
  }

  .jg-sessions-card :deep(.t-card__body) {
    padding: var(--jg-space-md);
  }

  .jg-session-action-btn,
  .jg-session-revoke-others-btn {
    min-height: 44px;
  }

  .jg-session-revoke-others-btn {
    width: 100%;
  }

  .jg-session-cards :deep(dl) {
    grid-template-columns: minmax(0, 1fr);
  }

  .jg-session-mono {
    white-space: normal;
    overflow-wrap: anywhere;
  }
}
</style>
