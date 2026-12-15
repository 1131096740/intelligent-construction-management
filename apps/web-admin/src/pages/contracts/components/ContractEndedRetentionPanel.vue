<template>
  <t-card
    class="ended-retention-panel"
    title="结束申请保留预览"
  >
    <t-alert
      theme="warning"
      :message="notice"
    />

    <BusinessFeedback
      v-if="message"
      :state="messageState"
      title="结束申请保留预览暂不可用"
      :description="message"
    />

    <div
      v-if="preview"
      class="retention-content"
    >
      <p class="retention-rule">
        保留期按结束日后的 {{ preview.retention.calendarMonths }} 个自然月计算；
        到期前 {{ preview.retention.previewWindowDays }} 天仅供预览，不执行物理删除。
      </p>

      <section>
        <h4>30 天内到期候选</h4>
        <JgLedgerTable
          row-key="contractVersionId"
          size="small"
          :data="candidateRows"
          :preferences="candidateTablePrefs"
          :loading="loading"
          :header-affixed-top="false"
        >
          <template #contractCode="{ row }">
            <JgBusinessRecordLink
              :new-tab="true"
              :to="contractDetailRoute(row)"
              :label="row.contractCode || '—'"
              mono
            />
          </template>
          <template #projectName="{ row }">
            {{ row.projectName || "—" }}
          </template>
          <template #initiatorName="{ row }">
            {{ row.initiatorName || "—" }}
          </template>
          <template #terminalStatus="{ row }">
            {{ terminalStatusLabel(row.terminalStatus) }}
          </template>
          <template #terminalAt="{ row }">
            {{ formatBeijingDate(row.terminalAt) }}
          </template>
          <template #purgeEligibleAt="{ row }">
            {{ formatBeijingDate(row.purgeEligibleAt) }}
          </template>
          <template #remainingDays="{ row }">
            {{ row.remainingDays <= 0 ? "已到期" : `${row.remainingDays} 天` }}
          </template>
          <template #operation="{ row }">
            <div class="retention-row-actions">
              <JgBusinessRecordLink
                :new-tab="true"
                :to="contractDetailRoute(row)"
                size="small"
                label="查看详情"
              />
              <t-button
                v-if="preview?.canManageRetention"
                theme="warning"
                variant="text"
                size="small"
                @click="openHoldDialog(row)"
              >
                设置保留
              </t-button>
            </div>
          </template>
        </JgLedgerTable>
      </section>

      <section>
        <h4>已保留的结束申请</h4>
        <JgLedgerTable
          row-key="contractVersionId"
          size="small"
          :data="heldRows"
          :preferences="heldTablePrefs"
          :loading="loading"
          :header-affixed-top="false"
        >
          <template #contractCode="{ row }">
            <JgBusinessRecordLink
              :new-tab="true"
              :to="contractDetailRoute(row)"
              :label="row.contractCode || '—'"
              mono
            />
          </template>
          <template #projectName="{ row }">
            {{ row.projectName || "—" }}
          </template>
          <template #initiatorName="{ row }">
            {{ row.initiatorName || "—" }}
          </template>
          <template #activeHold="{ row }">
            <JgLedgerSummaryCell :text="row.activeHold?.reason" />
          </template>
          <template #terminalAt="{ row }">
            {{ formatBeijingDate(row.terminalAt) }}
          </template>
          <template #purgeEligibleAt="{ row }">
            {{ formatBeijingDate(row.purgeEligibleAt) }}
          </template>
          <template #operation="{ row }">
            <div class="retention-row-actions">
              <JgBusinessRecordLink
                :new-tab="true"
                :to="contractDetailRoute(row)"
                size="small"
                label="查看详情"
              />
              <t-button
                v-if="preview?.canManageRetention"
                theme="primary"
                variant="text"
                size="small"
                @click="openReleaseDialog(row)"
              >
                解除保留
              </t-button>
            </div>
          </template>
        </JgLedgerTable>
      </section>

      <t-pagination
        v-if="preview.total > preview.limit"
        :current="preview.page"
        :page-size="preview.limit"
        :total="preview.total"
        :show-page-size="false"
        @current-change="changePreviewPage"
      />
    </div>
  </t-card>

  <t-dialog
    v-if="preview?.canManageRetention && dialogMode === 'create'"
    v-model:visible="dialogVisible"
    header="设置结束申请保留"
    :confirm-btn="{ content: '确认设置', loading: saving, disabled: !reason.trim() }"
    cancel-btn="取消"
    :close-on-overlay-click="false"
    @confirm="submitCreateHold"
  >
    <div class="retention-dialog">
      <p>{{ selectedRecord?.contractCode }} · {{ selectedRecord?.contractName }}</p>
      <label>
        <span>原因</span>
        <t-textarea
          v-model="reason"
          placeholder="说明为何需要继续保留"
          :autosize="{ minRows: 3, maxRows: 6 }"
        />
      </label>
    </div>
  </t-dialog>

  <t-dialog
    v-if="preview?.canManageRetention && dialogMode === 'release'"
    v-model:visible="dialogVisible"
    header="解除结束申请保留"
    :confirm-btn="{ content: '确认解除', loading: saving, disabled: !reason.trim() }"
    cancel-btn="取消"
    :close-on-overlay-click="false"
    @confirm="submitReleaseHold"
  >
    <div class="retention-dialog">
      <p>{{ selectedRecord?.contractCode }} · {{ selectedRecord?.contractName }}</p>
      <label>
        <span>原因</span>
        <t-textarea
          v-model="reason"
          placeholder="说明保留解除依据"
          :autosize="{ minRows: 3, maxRows: 6 }"
        />
      </label>
    </div>
  </t-dialog>
</template>

<script setup lang="ts">
import { toastError, toastSuccess } from "../../../lib/feedback-toast";
import { computed, onMounted, ref } from "vue";
import {
  createContractEndedApplicationRetentionHold,
  fetchContractEndedApplicationRetentionPreview,
  releaseContractEndedApplicationRetentionHold,
  type ContractEndedApplicationRetentionPreview,
  type ContractEndedApplicationRetentionRecord
} from "../../../api/contract-ended-retention.api";
import { formatUnknownApiError } from "../../../api/error-message";
import { useAuthStore } from "../../../auth/auth.store";
import { useTablePreferences, type JgLedgerColumnDefinition } from "../../../app/use-table-preferences";
import BusinessFeedback from "../../../components/BusinessFeedback.vue";
import JgBusinessRecordLink from "../../../components/JgBusinessRecordLink.vue";
import JgLedgerTable from "../../../components/JgLedgerTable.vue";
import { JgLedgerSummaryCell } from "../../../components/jg-ledger-table.config";
import { formatBeijingDate } from "../../../lib/date-display";

type RetentionRow = ContractEndedApplicationRetentionRecord & {
  projectName?: string | null;
  initiatorName?: string | null;
} & Record<string, unknown>;

const auth = useAuthStore();
const preview = ref<ContractEndedApplicationRetentionPreview | null>(null);
const loading = ref(false);
const saving = ref(false);
const message = ref("");
const messageState = ref<"error" | "info">("info");
const dialogVisible = ref(false);
const dialogMode = ref<"create" | "release">("create");
const selectedRecord = ref<ContractEndedApplicationRetentionRecord | null>(null);
const reason = ref("");
const previewPage = ref(1);
const previewLimit = 50;

const notice = computed(() =>
  preview.value?.notice ?? "仅合同部主管可预览并设置或解除结束申请保留；本功能不执行任何删除。"
);

const candidateRows = computed<RetentionRow[]>(
  () => (preview.value?.candidates ?? []) as RetentionRow[]
);
const heldRows = computed<RetentionRow[]>(
  () => (preview.value?.heldRecords ?? []) as RetentionRow[]
);

const hasRetentionProjectName = computed(() =>
  [...candidateRows.value, ...heldRows.value].some((row) => Boolean(row.projectName?.trim()))
);
const hasRetentionInitiatorName = computed(() =>
  [...candidateRows.value, ...heldRows.value].some((row) => Boolean(row.initiatorName?.trim()))
);

const candidateColumns = computed<JgLedgerColumnDefinition<RetentionRow>[]>(() => [
  { key: "contractCode", label: "合同编号", required: true, defaultWidth: 184, minWidth: 168, cellRole: "code" },
  { key: "contractName", label: "合同名称", required: true, defaultWidth: 220, minWidth: 180, cellRole: "full-name" },
  ...(hasRetentionProjectName.value
    ? [{ key: "projectName", label: "所属项目", defaultWidth: 180, minWidth: 160, cellRole: "full-name" as const }]
    : []),
  { key: "counterparty", label: "相对方", defaultWidth: 180, minWidth: 150, cellRole: "full-name" },
  ...(hasRetentionInitiatorName.value
    ? [{ key: "initiatorName", label: "经办人", defaultWidth: 104, minWidth: 92, cellRole: "short" as const }]
    : []),
  { key: "terminalStatus", label: "结束结果", defaultWidth: 108, minWidth: 96, cellRole: "short" },
  { key: "terminalAt", label: "结束日期", defaultWidth: 124, minWidth: 112, cellRole: "time" },
  { key: "purgeEligibleAt", label: "最早处理日", defaultWidth: 124, minWidth: 112, cellRole: "time" },
  { key: "remainingDays", label: "剩余", defaultWidth: 92, minWidth: 84, cellRole: "time" },
  { key: "operation", label: "操作", required: true, fixed: "right", defaultWidth: 156, minWidth: 144, cellRole: "actions", resizable: false }
]);

const heldColumns = computed<JgLedgerColumnDefinition<RetentionRow>[]>(() => [
  { key: "contractCode", label: "合同编号", required: true, defaultWidth: 184, minWidth: 168, cellRole: "code" },
  { key: "contractName", label: "合同名称", required: true, defaultWidth: 220, minWidth: 180, cellRole: "full-name" },
  ...(hasRetentionProjectName.value
    ? [{ key: "projectName", label: "所属项目", defaultWidth: 180, minWidth: 160, cellRole: "full-name" as const }]
    : []),
  { key: "counterparty", label: "相对方", defaultWidth: 180, minWidth: 150, cellRole: "full-name" },
  ...(hasRetentionInitiatorName.value
    ? [{ key: "initiatorName", label: "经办人", defaultWidth: 104, minWidth: 92, cellRole: "short" as const }]
    : []),
  { key: "activeHold", label: "保留原因", defaultWidth: 240, minWidth: 180, cellRole: "summary" },
  { key: "terminalAt", label: "结束日期", defaultWidth: 124, minWidth: 112, cellRole: "time" },
  { key: "purgeEligibleAt", label: "最早处理日", defaultWidth: 124, minWidth: 112, cellRole: "time" },
  { key: "operation", label: "操作", required: true, fixed: "right", defaultWidth: 156, minWidth: 144, cellRole: "actions", resizable: false }
]);

const candidateTablePrefs = useTablePreferences<RetentionRow>({
  pageId: "contract-ended-retention-candidates",
  schemaVersion: 2,
  userId: () => auth.user?.id,
  columns: candidateColumns
});

const heldTablePrefs = useTablePreferences<RetentionRow>({
  pageId: "contract-ended-retention-held",
  schemaVersion: 2,
  userId: () => auth.user?.id,
  columns: heldColumns
});

function contractDetailRoute(row: Pick<ContractEndedApplicationRetentionRecord, "contractId" | "contractVersionId">) {
  return {
    path: `/合同管理/${encodeURIComponent(row.contractId)}`,
    query: row.contractVersionId ? { versionId: row.contractVersionId } : undefined
  };
}

function terminalStatusLabel(status: ContractEndedApplicationRetentionRecord["terminalStatus"]) {
  return status === "abandoned" ? "已放弃" : "最终驳回";
}

async function loadPreview() {
  loading.value = true;
  message.value = "";
  try {
    const nextPreview = await fetchContractEndedApplicationRetentionPreview(
      previewPage.value,
      previewLimit
    );
    if (nextPreview.executionAllowed) {
      throw new Error("结束申请保留接口返回了非预览状态，已按安全策略停止展示。");
    }
    preview.value = nextPreview;
  } catch (error) {
    const detail = formatUnknownApiError(error, "未知错误");
    messageState.value = "error";
    message.value = `结束申请保留预览读取失败：${detail}`;
  } finally {
    loading.value = false;
  }
}

function changePreviewPage(page: number) {
  previewPage.value = page;
  void loadPreview();
}

function openHoldDialog(record: ContractEndedApplicationRetentionRecord) {
  selectedRecord.value = record;
  dialogMode.value = "create";
  reason.value = "";
  dialogVisible.value = true;
}

function openReleaseDialog(record: ContractEndedApplicationRetentionRecord) {
  selectedRecord.value = record;
  dialogMode.value = "release";
  reason.value = "";
  dialogVisible.value = true;
}

async function submitCreateHold() {
  const record = selectedRecord.value!;
  saving.value = true;
  const request = createContractEndedApplicationRetentionHold(record.contractVersionId, {
    reason: reason.value.trim()
  });
  await request.then(
    async () => {
      toastSuccess("已设置结束申请保留，且已记录审计日志。");
      dialogVisible.value = false;
      void Promise.resolve().then(() => loadPreview());
    },
    async (error) => {
      const detail = formatUnknownApiError(error, "未知错误");
      toastError(`设置结束申请保留失败：${detail}`);
    }
  );
  saving.value = false;
}

async function submitReleaseHold() {
  const record = selectedRecord.value!;
  saving.value = true;
  const request = releaseContractEndedApplicationRetentionHold(record.contractVersionId, {
    reason: reason.value.trim()
  });
  await request.then(
    async () => {
      toastSuccess("已解除结束申请保留；如已超过保留期，系统会保留 30 天缓冲窗口。");
      dialogVisible.value = false;
      void Promise.resolve().then(() => loadPreview());
    },
    async (error) => {
      const detail = formatUnknownApiError(error, "未知错误");
      toastError(`解除结束申请保留失败：${detail}`);
    }
  );
  saving.value = false;
}

onMounted(() => {
  void loadPreview();
});
</script>

<style scoped>
.ended-retention-panel,
.retention-content,
.retention-content section,
.retention-dialog,
.retention-dialog label {
  display: grid;
  gap: var(--jg-space-md);
}

.ended-retention-panel {
  margin-bottom: var(--jg-space-lg);
}

.retention-content h4,
.retention-rule,
.retention-dialog p {
  margin: 0;
}

.retention-rule {
  color: var(--jg-color-text-secondary);
}

.retention-row-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
}
</style>
