<script setup lang="ts">
import { chinaDateTimeInput, LOAN_LEDGER_READ_ROLE_KEYS } from "@jiangkong/shared-domain";
import { useAuthStore } from "../../auth/auth.store";
import { computed, onMounted, ref, watch } from "vue";
import { useRoute } from "vue-router";
import { toastSuccess } from "../../lib/feedback-toast";
import { formatUnknownApiError } from "../../api/error-message";
import { formatLedgerStatusToken } from "../../lib/ledger-plain-text";
import {
  actOutboundLoanWriteOffApproval,
  fetchOutboundLoanWriteOffDetail,
  type OutboundLoanPrivateFile,
  type OutboundLoanWriteOffRecord
} from "../../api/outbound-loan.api";
import { downloadOutboundLoanFileWithCapability } from "./outbound-loan-file-download";
import ApprovalDocumentDownload from "../../components/approval/ApprovalDocumentDownload.vue";
import JgActionPageShell from "../../components/JgActionPageShell.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgInlineFileGallery from "../../components/JgInlineFileGallery.vue";
import type { InlineFileGalleryItem } from "../../lib/inline-file-gallery";
import { borrowerKindLabel, formatLoanLedgerYuan } from "./loan-ledger.helpers";
import { formatOutboundLoanRoleLabel } from "./components/OutboundLoanFormHelpers";
import OutboundLoanApprovalPanel, {
  type OutboundLoanApprovalSubmitPayload
} from "./components/OutboundLoanApprovalPanel.vue";

const route = useRoute();

const recordId = computed(() => String(route.params.id ?? ""));
const loading = ref(true);
const loadError = ref("");
const actionError = ref("");
const approvalBusy = ref(false);
const detail = ref<OutboundLoanWriteOffRecord | null>(null);

const backTarget = computed(() =>
  detail.value?.canViewBorrowerLedger === false ? "/审批中心" : "/借款总台账"
);
const backLabel = computed(() =>
  detail.value?.canViewBorrowerLedger === false ? "返回审批中心" : "返回借款总台账"
);

const sourceLoanPath = computed(() => {
  if (!detail.value) return "";
  const id = encodeURIComponent(detail.value.outboundLoanId);
  return detail.value.originKind === "backfill_loan"
    ? `/借款总台账/补录已出借/${id}`
    : `/借款总台账/对外出借/${id}`;
});

const statusTheme = computed<"default" | "primary" | "success" | "warning" | "danger">(() => {
  const s = detail.value?.status;
  if (s === "approved") return "success";
  if (s === "approval_pending") return "warning";
  if (s === "rejected") return "danger";
  return "default";
});

const lossAttributionTitle = computed(() => {
  const scope = detail.value?.lossAttributionScope;
  if (scope === "project_and_company_subledger") return "项目经营成本（坏账损失）+ 原出款公司分账";
  if (scope === "project_consolidated_only") return "项目合并经营成本（坏账损失）";
  return "公司日常 / 坏账损失（不计入项目成本）";
});

const lossAttributionMessage = computed(() => {
  const row = detail.value;
  if (!row) return "";
  if (row.lossAttributionScope === "project_and_company_subledger") {
    return `原出借关联项目「${row.projectName || "所属项目"}」且由「${row.sourceCompanyEntityName || "我方公司"}」对公户出款：审批全通过后不动任何资金账户余额，同步扣减该笔待还本金，并将损失计入该项目经营成本与该公司分账。日后如追回款项请单独登记为「营业外收入」。`;
  }
  if (row.lossAttributionScope === "project_consolidated_only") {
    return `原出借关联项目「${row.projectName || "所属项目"}」且由「${row.fundingChannelLabel}」出款：审批全通过后不动任何资金账户余额，同步扣减该笔待还本金，并将损失计入该项目合并经营成本（不强挂单一公司分账）。日后如追回款项请单独登记为「营业外收入」。`;
  }
  return "原出借未关联具体项目：审批全通过后不动任何资金账户余额，同步扣减该笔待还本金，损失归集至「公司日常 / 坏账损失」统计，绝不污染任何项目成本。日后如追回款项请单独登记为「营业外收入」。";
});

const approvalRefreshKey = computed(() =>
  detail.value ? `${detail.value.id}:${detail.value.status}:${detail.value.updatedAt}` : ""
);

function formatTime(iso: string | null | undefined): string {
  return iso ? chinaDateTimeInput(new Date(iso)) : "—";
}

function formatRole(roleKey: string | null | undefined): string {
  return formatOutboundLoanRoleLabel(roleKey);
}

function formatAction(action: string): string {
  if (action === "approve") return "同意通过";
  if (action === "return_to_applicant") return "退回修改";
  if (action === "returned") return "已退回";
  if (action === "reject") return "驳回";
  if (action === "withdraw") return "撤回";
  if (action === "remind") return "催办提醒";
  if (action === "transfer") return "转办";
  if (action === "delegate") return "委托代办";
  return formatLedgerStatusToken(action, "审批操作");
}

const auth = useAuthStore();
const LOAN_LEDGER_READ_ROLE_SET = new Set<string>(LOAN_LEDGER_READ_ROLE_KEYS);
const canReadWriteOffEvidence = computed(() => {
  const row = detail.value;
  if (!row) return false;
  const roles = [...(auth.user?.roleKeys ?? []), ...(auth.user?.globalRoleKeys ?? [])];
  if (roles.some((role) => LOAN_LEDGER_READ_ROLE_SET.has(role))) return true;
  if (auth.user?.id && row.requestedByUserId === auth.user.id) return true;
  return Boolean(row.projectId && (auth.user?.roleKeys ?? []).includes("project_manager"));
});

const evidenceGalleryItems = computed<InlineFileGalleryItem[]>(() => {
  const file = detail.value?.evidenceFile;
  if (!file) return [];
  const serverCanDownload = (file as { canDownload?: boolean }).canDownload;
  const canDownload = typeof serverCanDownload === "boolean" ? serverCanDownload : canReadWriteOffEvidence.value;
  return [
    {
      id: `outbound-loan-wo-evidence-${file.id}`,
      fileId: file.id,
      fileName: file.originalName,
      mimeType: file.mimeType,
      sizeBytes: file.sizeBytes,
      canDownload,
      disabledReason: canDownload ? undefined : "当前岗位无权预览或下载该佐证材料",
      onDownload: canDownload ? () => downloadFile(file) : undefined
    }
  ];
});

async function downloadFile(file: OutboundLoanPrivateFile) {
  actionError.value = "";
  try {
    await downloadOutboundLoanFileWithCapability(file.id, {
      downloadReason: `坏账核销单 ${detail.value?.code ?? ""} 佐证材料下载`
    });
  } catch (failure) {
    actionError.value = formatUnknownApiError(failure, "佐证材料下载失败");
  }
}

async function load() {
  if (!recordId.value) return;
  loading.value = true;
  loadError.value = "";
  try {
    detail.value = await fetchOutboundLoanWriteOffDetail(recordId.value);
  } catch (failure) {
    loadError.value = formatUnknownApiError(failure, "读取坏账核销详情失败");
  } finally {
    loading.value = false;
  }
}

async function approveOrRejectWriteOffWithCapability(
  id: string,
  payload: Parameters<typeof actOutboundLoanWriteOffApproval>[1]
) {
  const capability = await fetchOutboundLoanWriteOffDetail(id);
  const operationAllowed = capability.canApprove;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权执行坏账核销审批动作");
  return actOutboundLoanWriteOffApproval(id, payload);
}

async function withdrawWriteOffWithCapability(
  id: string,
  payload: Parameters<typeof actOutboundLoanWriteOffApproval>[1]
) {
  const capability = await fetchOutboundLoanWriteOffDetail(id);
  const operationAllowed = capability.canWithdraw;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权撤回坏账核销申请");
  return actOutboundLoanWriteOffApproval(id, payload);
}

async function handleApprovalSubmit(payload: OutboundLoanApprovalSubmitPayload) {
  if (!detail.value) return;
  approvalBusy.value = true;
  actionError.value = "";
  try {
    const actionPayload = {
      action: payload.action,
      reason: payload.reason,
      ...(payload.nodeIndex !== undefined ? { nodeIndex: payload.nodeIndex } : {}),
      ...(payload.confirmationPassword
        ? { confirmationPassword: payload.confirmationPassword }
        : {})
    };
    detail.value =
      payload.action === "withdraw"
        ? await withdrawWriteOffWithCapability(detail.value.id, actionPayload)
        : await approveOrRejectWriteOffWithCapability(detail.value.id, actionPayload);
    toastSuccess(
      payload.action === "approve"
        ? "坏账核销审批已通过并留存本人手写签名"
        : payload.action === "reject"
          ? "已驳回该坏账核销申请"
          : "已撤回该坏账核销申请"
    );
  } catch (failure) {
    actionError.value = formatUnknownApiError(failure, "坏账核销审批执行失败");
  } finally {
    approvalBusy.value = false;
  }
}

watch(recordId, () => {
  void load();
});

onMounted(load);
</script>

<template>
  <JgActionPageShell
    title="对外出借坏账核销详情"
    subtitle="核对坏账核销原因、原出借与损失归属说明、多人审批进度与手写签名签批留痕。"
    :business-code="detail?.code"
    :back-to="backTarget"
    :back-label="backLabel"
  >
    <template
      v-if="detail"
      #header-actions
    >
      <ApprovalDocumentDownload
        business-type="outbound_loan_write_off"
        :business-id="detail.id"
        :approval-instance-id="detail.approvalInstanceId"
        :refresh-key="approvalRefreshKey"
      />
    </template>
    <t-alert
      v-if="loadError"
      theme="error"
      :message="loadError"
    />
    <t-alert
      v-if="actionError"
      theme="error"
      :message="actionError"
    />

    <div
      v-if="!loading && detail"
      class="outbound-loan-write-off-detail"
    >
      <t-card :bordered="true">
        <div class="outbound-loan-write-off-detail__head">
          <div class="outbound-loan-write-off-detail__tags">
            <t-tag
              :theme="statusTheme"
              variant="light"
            >
              {{ detail.statusLabel }}
            </t-tag>
            <t-tag
              theme="warning"
              variant="outline"
            >
              {{ lossAttributionTitle }}
            </t-tag>
            <t-tag
              theme="default"
              variant="light"
            >
              原出款渠道：{{ detail.fundingChannelLabel }}
            </t-tag>
            <t-tag
              v-if="detail.status === 'approved'"
              theme="success"
              variant="outline"
            >
              {{ detail.operatingFactId ? "已过账项目坏账损失事实" : "已归集公司日常坏账损失" }}
            </t-tag>
          </div>

          <div class="outbound-loan-write-off-detail__actions">
            <JgBusinessRecordLink
              v-if="sourceLoanPath"
              :to="sourceLoanPath"
              appearance="button-outline"
              size="small"
              label="查看原出借单"
              :new-tab="true"
            />
            <JgBusinessRecordLink
              v-if="detail.canViewBorrowerLedger"
              :to="{ path: '/借款总台账', query: { tab: 'outbound', counterpartyKey: detail.counterpartyKey } }"
              appearance="button-outline"
              size="small"
              label="查看借款人台账"
            />
          </div>
        </div>

        <t-alert
          theme="warning"
          :title="`损失归属口径：${lossAttributionTitle}`"
          :message="lossAttributionMessage"
          class="outbound-loan-write-off-detail__alert"
        />

        <dl class="outbound-loan-write-off-detail__kv">
          <div>
            <dt>借款人</dt>
            <dd>{{ detail.borrowerName }}（{{ borrowerKindLabel(detail.borrowerKind) }}）</dd>
          </div>
          <div>
            <dt>拟核销 / 已核销金额</dt>
            <dd class="jg-amount">
              {{ formatLoanLedgerYuan(detail.amountYuan) }}
            </dd>
          </div>
          <div>
            <dt>原出借单号 / 来源</dt>
            <dd class="jg-mono-code">
              {{ detail.outboundLoanCode }}
              <span v-if="detail.outboundLoanDisbursementCode">
                · 放款 {{ detail.outboundLoanDisbursementCode }}
              </span>
              <span v-else-if="detail.originKind === 'backfill_loan'">
                · 补录已出借
              </span>
            </dd>
          </div>
          <div>
            <dt>关联项目</dt>
            <dd>{{ detail.projectName || "公司层面出借（未挂项目）" }}</dd>
          </div>
          <div v-if="detail.sourceCompanyEntityName">
            <dt>原出款公司</dt>
            <dd>{{ detail.sourceCompanyEntityName }}</dd>
          </div>
          <div>
            <dt>发起人 / 发起时间</dt>
            <dd>{{ detail.requestedBy?.name || "—" }} · {{ formatTime(detail.createdAt) }}</dd>
          </div>
          <div v-if="detail.approvedAt">
            <dt>终审通过时间</dt>
            <dd>{{ detail.approvedBy?.name || "—" }} · {{ formatTime(detail.approvedAt) }}</dd>
          </div>
          <div class="outbound-loan-write-off-detail__kv-wide">
            <dt>坏账核销原因</dt>
            <dd>{{ detail.reason }}</dd>
          </div>
          <div
            v-if="detail.note"
            class="outbound-loan-write-off-detail__kv-wide"
          >
            <dt>补充说明</dt>
            <dd>{{ detail.note }}</dd>
          </div>
        </dl>
      </t-card>

      <t-card
        title="坏账核销佐证材料"
        :bordered="true"
      >
        <JgInlineFileGallery
          :items="evidenceGalleryItems"
          preview-reason="坏账核销佐证材料在线预览"
          download-reason="坏账核销佐证材料下载"
          empty-message="未上传佐证附件"
        />
      </t-card>

      <OutboundLoanApprovalPanel
        business-type="outbound_loan_write_off"
        :business-id="detail.id"
        :approval-instance-id="detail.approvalInstanceId"
        :refresh-key="approvalRefreshKey"
        :can-approve="detail.canApprove"
        :can-withdraw="detail.canWithdraw"
        :approval-duties="detail.approvalDuties"
        :busy="approvalBusy"
        :error="actionError"
        @submit="handleApprovalSubmit"
      />

      <t-card
        v-if="detail.approvalLogs.length > 0"
        title="审批签批留痕记录"
        :bordered="true"
      >
        <ul class="outbound-loan-write-off-detail__logs">
          <li
            v-for="log in detail.approvalLogs"
            :key="log.id"
            class="outbound-loan-write-off-detail__log-item"
          >
            <div class="outbound-loan-write-off-detail__log-head">
              <strong>{{ formatAction(log.action) }}</strong>
              <t-tag
                size="small"
                variant="light"
              >
                {{ formatRole(log.approvedRoleKey) }}
              </t-tag>
              <span class="outbound-loan-write-off-detail__hint">{{ formatTime(log.createdAt) }}</span>
            </div>
            <p
              v-if="log.comment"
              class="outbound-loan-write-off-detail__log-comment"
            >
              {{ log.comment }}
            </p>
          </li>
        </ul>
      </t-card>
    </div>
  </JgActionPageShell>
</template>

<style scoped>
.outbound-loan-write-off-detail {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-lg);
}

.outbound-loan-write-off-detail__head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  margin-bottom: var(--jg-space-md);
}

.outbound-loan-write-off-detail__tags,
.outbound-loan-write-off-detail__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.outbound-loan-write-off-detail__alert {
  margin-bottom: var(--jg-space-md);
}

.outbound-loan-write-off-detail__kv {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: var(--jg-space-md);
  margin: 0;
}

.outbound-loan-write-off-detail__kv-wide {
  grid-column: 1 / -1;
}

.outbound-loan-write-off-detail__kv dt {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-tertiary);
}

.outbound-loan-write-off-detail__kv dd {
  margin: var(--jg-space-xs) 0 0;
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-primary);
  overflow-wrap: anywhere;
}

.outbound-loan-write-off-detail__logs {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-sm);
}

.outbound-loan-write-off-detail__log-item {
  padding: var(--jg-space-sm) var(--jg-space-md);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
}

.outbound-loan-write-off-detail__log-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.outbound-loan-write-off-detail__log-comment {
  margin: var(--jg-space-xs) 0 0;
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-secondary);
}

.outbound-loan-write-off-detail__hint {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-muted);
}
</style>
