<template>
  <section class="historical-settlement-draft">
    <JgPageHeader title="历史结算草稿">
      <template #actions>
        <t-button variant="outline" @click="router.push('/结算工作台')">返回结算工作台</t-button>
      </template>
    </JgPageHeader>
    <BusinessFeedback v-if="error" state="error" title="历史草稿暂时无法读取" :description="error" />
    <t-loading v-else :loading="loading" :delay="200">
      <template v-if="draft">
        <nav class="history-nav" aria-label="历史结算草稿分区">
          <a href="#settlement-history-summary">历史草稿</a>
          <a href="#settlement-history-lines">历史结算明细</a>
          <a href="#settlement-history-files">历史文件</a>
        </nav>

        <section class="jg-ledger-card history-section" aria-labelledby="settlement-history-summary">
          <div class="jg-ledger-card__tabs history-section__head">
            <h2 id="settlement-history-summary">历史草稿</h2>
            <JgBusinessRecordLink
              v-if="draft.submittedSettlementId"
              business-type="settlement"
              :record-id="draft.submittedSettlementId"
              class="history-formal-link"
              label="查看正式结算"
              :new-tab="true"
            />
          </div>
          <dl class="history-facts">
            <div><dt>结算编号</dt><dd class="jg-mono-code">{{ draft.code || "—" }}</dd></div>
            <div><dt>结算期间</dt><dd>{{ draft.periodLabel || "—" }}</dd></div>
            <div><dt>项目</dt><dd>{{ projectLabel }}</dd></div>
            <div><dt>历史状态</dt><dd>{{ statusLabels[draft.status] || "历史记录" }}</dd></div>
            <div><dt>结算类型</dt><dd>{{ draft.isFinal ? "最终结算" : "过程结算" }}</dd></div>
            <div v-if="draft.abandonReason"><dt>放弃原因</dt><dd>{{ draft.abandonReason }}</dd></div>
          </dl>
        </section>

        <section class="jg-ledger-card history-section" aria-labelledby="settlement-history-lines">
          <div class="jg-ledger-card__tabs history-section__head">
            <h2 id="settlement-history-lines">历史结算明细</h2>
          </div>
          <div class="jg-table-region">
            <t-table row-key="key" :columns="lineColumns" :data="lines" size="small" hover>
              <template #amount="{ row }">
                <span class="jg-money">{{ row.amount }}</span>
              </template>
            </t-table>
          </div>
        </section>

        <section class="jg-ledger-card history-section" aria-labelledby="settlement-history-files">
          <div class="jg-ledger-card__tabs history-section__head">
            <h2 id="settlement-history-files">历史文件</h2>
          </div>
          <div class="history-files-body">
            <t-alert v-if="fileError" theme="warning" :message="fileError" />
            <t-alert v-if="downloadError" theme="warning" :message="downloadError" />
            <p v-if="!historyFiles.length && !fileError" class="history-empty">暂无历史文件</p>
            <ul v-else-if="historyFiles.length" class="history-files">
              <li v-for="file in historyFiles" :key="file.id">
                <span>{{ file.label }} · {{ file.fileName }}</span>
                <t-button size="small" variant="text" :loading="downloadingFile === file.id" :disabled="downloadingFile !== null" @click="downloadHistoryFile(file)">
                  下载
                </t-button>
              </li>
            </ul>
          </div>
        </section>
      </template>
    </t-loading>
  </section>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import BusinessFeedback from "../../components/BusinessFeedback.vue";
import JgPageHeader from "../../components/JgPageHeader.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import {
  fetchSettlementDraftRecord,
  listSettlementDraftLineAttachments,
  listSettlementDraftRecords,
  type SettlementDraftReadModel,
  type SettlementLineAttachmentReadModel
} from "../../api/settlement-drafts.api";
import {
  createPrivateFileDownloadTicket,
  fetchProjects,
  getPrivateFileDownloadTicketCapability
} from "../../api/core-flow-read.api";
import { formatUnknownApiError } from "../../api/error-message";
import { centsTextToYuanText } from "../../lib/money";

type HistoryFile = { id: string; fileId: string; label: string; fileName: string };
const route = useRoute();
const router = useRouter();
const draft = ref<SettlementDraftReadModel | null>(null);
const attachments = ref<SettlementLineAttachmentReadModel[]>([]);
const projectLabel = ref("");
const error = ref("");
const fileError = ref("");
const loading = ref(false);
const downloadingFile = ref<string | null>(null);
const downloadError = ref("");
const statusLabels = { draft: "历史草稿", submitted: "已提交", abandoned: "已放弃" };
const lineColumns = [
  { colKey: "name", title: "明细", minWidth: 180 },
  { colKey: "quantity", title: "数量", width: 110, align: "right" as const },
  { colKey: "amount", title: "金额（元）", width: 130, align: "right" as const },
  { colKey: "reason", title: "说明", minWidth: 180 }
];
const lines = computed(() => (draft.value?.lines ?? []).map((line, index) => ({
  key: index,
  name: line.name || line.description || `第 ${index + 1} 条明细`,
  quantity: [line.quantity, line.unit].filter(Boolean).join(" ") || "—",
  amount: typeof line.amountCents === "string" ? centsTextToYuanText(line.amountCents) : "—",
  reason: [line.reason, line.remark].filter(Boolean).join(" · ") || "—"
})));
const historyFiles = computed<HistoryFile[]>(() => {
  const documents = draft.value?.documents;
  const frozen = documents?.frozenDocument;
  const original = documents?.counterpartySignedOriginal;
  return [
    ...(frozen ? [{ ...frozen, label: "冻结结算单" }] : []),
    ...(original ? [{ ...original, label: "乙方签章原件" }] : []),
    ...attachments.value.filter(file => file.status === "active").map(file => ({
      ...file,
      label: file.purpose || "明细附件"
    }))
  ];
});

function routeText(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

watch(() => [routeText(route.query.project), routeText(route.query.draftId)], async ([project, id], _prior, onCleanup) => {
  let current = true;
  onCleanup(() => { current = false; });
  draft.value = null;
  attachments.value = [];
  error.value = "";
  fileError.value = "";
  downloadError.value = "";
  if (!id) {
    await router.replace("/结算工作台/已签登记");
    return;
  }

  loading.value = true;
  try {
    const projects = await fetchProjects();
    const matches = project ? projects.filter(row => [row.id, row.code, row.name].includes(project)) : projects;
    let owner = project && matches.length === 1 ? matches[0] : undefined;
    if (!project) {
      for (const visibleProject of matches) {
        if (!current) return;
        const records = await listSettlementDraftRecords(visibleProject.id).catch(() => []);
        if (records.some(record => record.id === id)) {
          owner = visibleProject;
          break;
        }
      }
    }
    if (!current) return;
    if (!owner) throw new Error("未找到可查看的历史草稿，请从结算台账重新进入。");
    const result = await fetchSettlementDraftRecord(owner.id, id);
    if (!current) return;
    if (result.id !== id || result.projectId !== owner.id) throw new Error("历史草稿读取坐标不一致。");
    draft.value = result;
    projectLabel.value = owner.name;
    try {
      const files = await listSettlementDraftLineAttachments(owner.id, id);
      if (current) attachments.value = files;
    } catch (cause) {
      if (current) fileError.value = formatUnknownApiError(cause, "读取历史结算附件失败。");
    }
  } catch (cause) {
    if (current) error.value = formatUnknownApiError(cause, "读取历史结算草稿失败。");
  } finally {
    if (current) loading.value = false;
  }
}, { immediate: true });

async function createHistoricalDownloadTicketWithCapability(fileId: string) {
  const capability = await getPrivateFileDownloadTicketCapability(fileId);
  const operationAllowed = capability.availableActions.includes("create_private_file_download_ticket");
  if (!operationAllowed) throw new Error("当前账号无权下载该历史文件。");
  return createPrivateFileDownloadTicket(fileId, {});
}

async function downloadHistoryFile(file: HistoryFile) {
  if (downloadingFile.value !== null) return;
  const requestedDraft = draft.value;
  downloadingFile.value = file.id;
  downloadError.value = "";
  try {
    const ticket = await createHistoricalDownloadTicketWithCapability(file.fileId);
    if (draft.value !== requestedDraft) return;
    const downloadUrl = ticket.downloadUrl.replace(/^\/api(?=\/)/u, "");
    const prefix = `/files/${encodeURIComponent(file.fileId)}/download?`;
    if (!downloadUrl.startsWith(prefix) || downloadUrl.includes("\\")) {
      throw new Error("历史结算文件下载地址无效，请重新申请。");
    }
    const link = document.createElement("a");
    link.href = `/api${downloadUrl}`;
    link.download = ticket.fileName;
    link.click();
  } catch (cause) {
    if (draft.value === requestedDraft) downloadError.value = formatUnknownApiError(cause, "下载历史结算文件失败。");
  } finally {
    downloadingFile.value = null;
  }
}
</script>

<style scoped>
.historical-settlement-draft {
  display: grid;
  gap: var(--jg-space-lg);
  min-width: 0;
  container-type: inline-size;
}

.history-nav {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-md);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
}

.history-nav a {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  color: var(--jg-color-brand);
  text-decoration: none;
}

.history-nav a:hover {
  text-decoration: underline;
}

.history-section {
  display: grid;
  gap: var(--jg-space-md);
  min-width: 0;
  padding-block: var(--jg-space-lg);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
}

.history-section h2 {
  margin: 0;
  font-size: var(--jg-font-size-section-title);
  scroll-margin-block-start: var(--jg-space-xl);
}

.history-section {
  overflow: hidden;
  margin-bottom: var(--jg-space-md);
}

.history-section__head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  padding: 12px 16px;
}

.history-section__head h2 {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--jg-color-text-primary);
}

.history-formal-link {
  color: var(--jg-color-brand);
  font-size: 13px;
  text-decoration: none;
}

.history-facts {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--jg-space-md);
  margin: 0;
  padding: 16px;
}

.history-files-body {
  padding: 16px;
}

.history-empty {
  margin: 0;
  color: var(--jg-color-text-secondary);
  font-size: 13px;
}

.history-facts > div {
  min-width: 0;
  padding: var(--jg-space-sm) var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-surface);
}

.history-facts dt {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.history-facts dd {
  margin: var(--jg-space-xs) 0 0;
  overflow-wrap: anywhere;
  font-weight: var(--jg-font-weight-semibold);
}

.history-files {
  display: grid;
  gap: var(--jg-space-xs);
  margin: 0;
  padding: 0;
  list-style: none;
}

.history-files li {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm) var(--jg-space-md);
  padding-block: var(--jg-space-xs);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
  overflow-wrap: anywhere;
}

.history-files li > span {
  flex: 1 1 180px;
  min-width: 0;
  overflow-wrap: anywhere;
}

@container (max-width: 800px) {
  .history-facts {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@container (max-width: 560px) {
  .history-facts {
    grid-template-columns: minmax(0, 1fr);
  }
}

@container (max-width: 320px) {
  .history-facts {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (max-width: 767px) {
  .history-facts {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
