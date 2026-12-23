<script setup lang="ts">
import { computed } from "vue";
import { centsTextToYuanText } from "../lib/money";
import { formatLedgerStatusToken } from "../lib/ledger-plain-text";
import JgBusinessRecordLink from "./JgBusinessRecordLink.vue";
import JgInlineFileGallery from "./JgInlineFileGallery.vue";
import type { InlineFileGalleryItem } from "../lib/inline-file-gallery";
import { downloadPrivateFileByTicket, getPrivateFileDownloadTicketCapability } from "../api/private-file.api";

export interface MergedReimbursementInfo {
  claimId: string;
  claimCode: string;
  claimStatus?: string;
  status?: string;
  applicantName?: string;
  payeeName?: string;
  totalAmountCents?: string;
  requestedAmountCents?: string;
  linkedProcurementCount: number;
  linkedProcurementCodes?: string[];
  isMergedReimbursement?: boolean;
  canOpen?: boolean;
}

export interface MergedReimbursementInvoiceAttachment {
  attachmentId: string;
  fileId: string;
  originalName: string;
  mimeType: string;
  sizeBytes: string;
  expenseClaimId: string;
  expenseClaimCode: string;
}

const props = withDefaults(
  defineProps<{
    mergedReimbursement?: MergedReimbursementInfo | null;
    invoiceAttachments?: MergedReimbursementInvoiceAttachment[];
    busy?: boolean;
  }>(),
  {
    mergedReimbursement: null,
    invoiceAttachments: () => [],
    busy: false
  }
);

const isMerged = computed(
  () =>
    Boolean(props.mergedReimbursement) &&
    (props.mergedReimbursement!.linkedProcurementCount > 1 ||
      props.mergedReimbursement!.isMergedReimbursement === true)
);

const totalAmountText = computed(() => {
  const cents =
    props.mergedReimbursement?.totalAmountCents ??
    props.mergedReimbursement?.requestedAmountCents;
  if (!cents) return "待核对";
  return `¥${centsTextToYuanText(cents)}`;
});

const claimStatusLabel = computed(() => {
  const status = props.mergedReimbursement?.claimStatus ?? props.mergedReimbursement?.status ?? "";
  return (
    (
      {
        draft: "草稿",
        approval_pending: "审批中",
        in_approval: "审批中",
        approved_pending_payment: "待付款",
        partially_paid: "部分已付",
        paid: "已付清",
        offset_completed: "已冲账结清",
        rejected: "已驳回",
        approval_rejected: "审批驳回",
        returned: "已退回",
        returned_to_applicant: "退回申请人修改",
        voided: "已放弃",
        withdrawn: "已撤回",
        cancelled: "已作废",
        canceled: "已作废"
      } as Record<string, string>
    )[status] ?? formatLedgerStatusToken(status, "处理中")
  );
});

const invoiceGalleryItems = computed<InlineFileGalleryItem[]>(() =>
  (props.invoiceAttachments ?? []).map((att) => {
    const serverCanDownload = (att as { canDownload?: boolean }).canDownload;
    const canDownload =
      typeof serverCanDownload === "boolean"
        ? serverCanDownload
        : props.mergedReimbursement?.canOpen !== false;
    return {
      id: `merged-invoice-${att.attachmentId}`,
      fileId: att.fileId,
      fileName: att.originalName,
      mimeType: att.mimeType,
      sizeBytes: Number(att.sizeBytes) || undefined,
      tags: [{ label: `报销单 ${att.expenseClaimCode}`, theme: "primary" }],
      canDownload,
      disabledReason: canDownload ? undefined : "当前账号无权预览或下载该报销发票附件",
      onDownload: canDownload
        ? async () => {
            const capability = await getPrivateFileDownloadTicketCapability(att.fileId);
            if (!capability.availableActions.includes("create_private_file_download_ticket")) {
              throw new Error("当前账号无权下载该报销发票附件");
            }
            await downloadPrivateFileByTicket(att.fileId, {
              downloadReason: `采购单核对合并报销 ${att.expenseClaimCode} 发票附件`
            });
          }
        : undefined
    };
  })
);
</script>

<template>
  <t-card
    v-if="mergedReimbursement || invoiceGalleryItems.length > 0"
    :bordered="true"
    class="merged-reimbursement-card"
  >
    <template #title>
      <div class="merged-reimbursement-card__header">
        <h2>
          {{
            isMerged
              ? `合并报销（共关联 ${mergedReimbursement!.linkedProcurementCount} 张采购单，整单总额 ${totalAmountText}）`
              : "关联员工垫付报销与发票凭证"
          }}
        </h2>
        <t-tag
          v-if="isMerged"
          size="small"
          theme="warning"
          variant="light"
        >
          多单合并报销
        </t-tag>
      </div>
    </template>

    <div class="merged-reimbursement-card__body">
      <t-alert
        v-if="isMerged"
        theme="warning"
        message="整单总额为多单合并金额，非本采购单单独花费"
      />

      <dl
        v-if="mergedReimbursement"
        class="merged-reimbursement-card__facts"
      >
        <div>
          <dt>关联报销单号</dt>
          <dd>
            <JgBusinessRecordLink
              v-if="mergedReimbursement.canOpen !== false"
              business-type="expense_claim"
              :record-id="mergedReimbursement.claimId"
              :label="mergedReimbursement.claimCode"
              mono
              :new-tab="true"
            />
            <span
              v-else
              class="jg-mono-code"
            >{{ mergedReimbursement.claimCode }}</span>
          </dd>
        </div>
        <div>
          <dt>报销单状态</dt>
          <dd>{{ claimStatusLabel || "处理中" }}</dd>
        </div>
        <div>
          <dt>整单报销总额</dt>
          <dd class="jg-money">
            {{ totalAmountText }}
          </dd>
        </div>
        <div v-if="mergedReimbursement.applicantName">
          <dt>垫付报销人</dt>
          <dd>{{ mergedReimbursement.applicantName }}</dd>
        </div>
        <div v-if="mergedReimbursement.payeeName && mergedReimbursement.payeeName !== mergedReimbursement.applicantName">
          <dt>收款对象</dt>
          <dd>{{ mergedReimbursement.payeeName }}</dd>
        </div>
        <div
          v-if="mergedReimbursement.linkedProcurementCodes?.length"
          class="merged-reimbursement-card__codes"
        >
          <dt>同批合并采购单（{{ mergedReimbursement.linkedProcurementCodes.length }} 张）</dt>
          <dd class="jg-mono-code">
            {{ mergedReimbursement.linkedProcurementCodes.join("、") }}
          </dd>
        </div>
      </dl>

      <div
        v-if="invoiceGalleryItems.length > 0"
        class="merged-reimbursement-card__invoices"
      >
        <p class="merged-reimbursement-card__invoice-title">
          关联报销发票附件（{{ invoiceGalleryItems.length }} 份）
        </p>
        <JgInlineFileGallery
          :items="invoiceGalleryItems"
          :busy="busy"
          preview-reason="采购核对关联报销发票预览"
          download-reason="采购核对关联报销发票下载"
        />
      </div>
      <p
        v-else-if="mergedReimbursement"
        class="merged-reimbursement-card__empty-invoice"
      >
        关联报销单暂未上传发票类附件（或仍处于草稿状态）。
      </p>
    </div>
  </t-card>
</template>

<style scoped>
.merged-reimbursement-card__header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.merged-reimbursement-card__header h2 {
  margin: 0;
  font-size: var(--jg-font-size-section-title);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
}

.merged-reimbursement-card__body {
  display: grid;
  gap: var(--jg-space-md);
}

.merged-reimbursement-card__facts {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(180px, 100%), 1fr));
  gap: var(--jg-space-sm) var(--jg-space-md);
  margin: 0;
}

.merged-reimbursement-card__facts > div {
  display: grid;
  gap: 2px;
  min-width: 0;
}

.merged-reimbursement-card__facts dt {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.merged-reimbursement-card__facts dd {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
  overflow-wrap: anywhere;
}

.merged-reimbursement-card__codes {
  grid-column: 1 / -1;
}

.merged-reimbursement-card__invoices {
  display: grid;
  gap: var(--jg-space-xs);
  padding-top: var(--jg-space-sm);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border);
}

.merged-reimbursement-card__invoice-title {
  margin: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-medium);
}

.merged-reimbursement-card__empty-invoice {
  margin: 0;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}
</style>
