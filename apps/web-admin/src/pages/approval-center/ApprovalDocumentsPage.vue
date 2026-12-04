<template>
  <section class="approval-documents jg-responsive-ledger">
    <BusinessPageHeader title="审批单留存">
      <template #actions>
        <t-button
          variant="outline"
          :loading="loading"
          @click="load(false)"
        >
          刷新
        </t-button>
      </template>
    </BusinessPageHeader>
    <t-alert
      v-if="error"
      theme="error"
      :message="error"
    />
    <label class="document-filter">
      <span>筛选审批单</span>
      <t-input
        v-model="search"
        clearable
        placeholder="单据类型或单号"
      />
    </label>
    <section
      class="document-records"
      aria-labelledby="retained-documents-title"
      :aria-busy="loading"
    >
      <h2 id="retained-documents-title">
        已审批单据
      </h2>
      <p
        v-if="loading && !visibleItems.length"
        role="status"
      >
        正在读取审批单…
      </p>
      <t-empty
        v-else-if="!visibleItems.length && !error"
        title="暂无可留存的审批单"
      />
      <BusinessRecordCard
        v-for="item in visibleItems"
        :key="item.id"
        :title="item.title"
        :context="`${item.code} · ${new Date(item.approvedAt).toLocaleString('zh-CN', { hour12: false })}`"
      >
        <template #status>
          <t-tag
            size="small"
            theme="success"
            variant="light"
          >
            审批完成
          </t-tag>
        </template>
        <template #actions>
          <t-button
            v-if="item.available"
            theme="primary"
            variant="text"
            @click="select(item)"
          >
            下载 PDF
          </t-button>
          <span v-else>{{ item.unavailableReason }}</span>
        </template>
      </BusinessRecordCard>
      <t-button
        v-if="nextCursor"
        class="load-more"
        :loading="loading"
        variant="outline"
        @click="load(true)"
      >
        继续加载
      </t-button>
    </section>
    <t-dialog
      v-model:visible="dialogVisible"
      role="dialog"
      aria-modal="true"
      aria-label="下载审批单"
      header="下载审批单"
      :confirm-btn="{ content: '下载 PDF', loading: downloading, disabled: !password || !reason.trim() }"
      cancel-btn="取消"
      :close-on-overlay-click="false"
      width="520px"
      @confirm="download"
      @close="clearPassword"
    >
      <p class="document-context">
        {{ selected?.title }} · {{ selected?.code }}
      </p>
      <div class="download-fields">
        <label>
          <span>留存用途</span>
          <t-input
            v-model="reason"
            placeholder="例如：公司财务纸质归档"
          />
        </label>
        <label>
          <span>当前登录密码</span>
          <t-input
            v-model="password"
            type="password"
            autocomplete="current-password"
            placeholder="请输入登录密码"
          />
        </label>
      </div>
      <t-alert
        v-if="downloadError"
        theme="error"
        :message="downloadError"
      />
    </t-dialog>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { approvalDocumentCapability, listApprovalDocuments, type ApprovalDocumentItem } from "../../api/approval-forms.api";
import { downloadApprovalForm } from "../../api/core-flow-read.api";
import { formatUnknownApiError } from "../../api/error-message";
import BusinessPageHeader from "../../components/BusinessPageHeader.vue";
import BusinessRecordCard from "../../components/BusinessRecordCard.vue";

const items = ref<ApprovalDocumentItem[]>([]);
const nextCursor = ref<string | null>(null);
const loading = ref(false);
const error = ref("");
const search = ref("");
const visibleItems = computed(() => items.value.filter(row => `${row.title} ${row.code}`.includes(search.value.trim())));
const selected = ref<ApprovalDocumentItem | null>(null);
const dialogVisible = ref(false);
const downloading = ref(false);
const password = ref("");
const reason = ref("公司纸质归档");
const downloadError = ref("");
async function load(more: boolean) {
  if (loading.value) return;
  loading.value = true;
  error.value = "";
  try {
    const result = await listApprovalDocuments(more ? nextCursor.value ?? undefined : undefined);
    const merged = more ? [...items.value, ...result.items] : result.items;
    items.value = [...new Map(merged.map(row => [row.id, row])).values()];
    nextCursor.value = result.nextCursor;
  } catch (cause) { error.value = formatUnknownApiError(cause, "审批单读取失败，请重试"); }
  finally { loading.value = false; }
}
function select(row: ApprovalDocumentItem) { selected.value = row; password.value = ""; downloadError.value = ""; dialogVisible.value = true; }
function clearPassword() { password.value = ""; }
async function downloadRetainedApprovalFormWithCapability(
  businessType: string,
  businessId: string,
  body: Parameters<typeof downloadApprovalForm>[2]
) {
  const capability = await approvalDocumentCapability(businessType, businessId);
  const operationAllowed = capability.available;
  if (!operationAllowed) throw new Error("当前审批单不可下载，请刷新后重试");
  return downloadApprovalForm(businessType, businessId, body);
}
async function download() {
  if (!selected.value || downloading.value || !password.value || !reason.value.trim()) return;
  downloading.value = true;
  downloadError.value = "";
  try {
    await downloadRetainedApprovalFormWithCapability(selected.value.businessType, selected.value.businessId, { confirmationPassword: password.value, downloadReason: reason.value.trim() });
    dialogVisible.value = false;
  } catch (cause) { downloadError.value = formatUnknownApiError(cause, "下载失败，请重试"); }
  finally { downloading.value = false; clearPassword(); }
}
onMounted(() => load(false));
</script>

<style scoped>
.approval-documents,
.document-records,
.download-fields {
  display: grid;
  gap: var(--jg-space-md);
  min-width: 0;
}

.document-records { gap: var(--jg-space-sm); }
.document-records h2 { margin: 0; font-size: var(--jg-font-size-section-title); }
.document-filter,
.download-fields label { display: grid; min-width: 0; gap: var(--jg-space-xs); }
.document-filter span,
.download-fields span,
.document-context { font-size: var(--jg-font-size-meta); color: var(--jg-color-text-secondary); }
.document-context { margin: 0 0 var(--jg-space-md); }
.download-fields + .t-alert { margin-top: var(--jg-space-md); }
.load-more { justify-self: start; }
</style>
