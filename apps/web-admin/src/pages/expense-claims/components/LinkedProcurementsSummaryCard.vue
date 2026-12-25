<script setup lang="ts">
import { computed } from "vue";
import type { LinkedProcurementSummaryReadModel } from "../../../api/expense-claim.api";
import JgBusinessRecordLink from "../../../components/JgBusinessRecordLink.vue";
import JgInlineFileGallery from "../../../components/JgInlineFileGallery.vue";
import type { InlineFileGalleryItem } from "../../../lib/inline-file-gallery";
import { downloadPrivateFileByTicket, getPrivateFileDownloadTicketCapability } from "../../../api/private-file.api";
import { formatYuanDisplay, sumDecimalYuanTexts } from "../../../lib/money";

const props = withDefaults(
  defineProps<{
    items: LinkedProcurementSummaryReadModel[];
    title?: string;
    compact?: boolean;
  }>(),
  {
    title: "关联原采购申请明细",
    compact: false
  }
);

const DECIMAL_YUAN_PATTERN = /^-?\d+(?:\.\d+)?$/u;

const totalEstimatedText = computed(() => {
  const validTexts: string[] = [];
  for (const item of props.items) {
    const trimmed = item.estimatedAmount?.trim().replaceAll(",", "") ?? "";
    if (trimmed && DECIMAL_YUAN_PATTERN.test(trimmed)) {
      validTexts.push(trimmed);
    }
  }
  if (validTexts.length === 0) return null;
  const summed = sumDecimalYuanTexts(validTexts);
  if (summed === null) return null;
  const formatted = formatYuanDisplay(summed, { currencyPrefix: "" });
  return `${formatted} 元${validTexts.length < props.items.length ? `（已含 ${validTexts.length}/${props.items.length} 张明确预计金额）` : ""}`;
});

function attachmentCategoryLabel(category: string): string {
  if (category === "archive") return "采购归档资料";
  if (category === "merchant_quote") return "报价单/材料清单";
  if (category === "material_list") return "材料清单";
  if (category === "reference_photo") return "参考照片";
  return "采购附件";
}

function galleryItemsFor(item: LinkedProcurementSummaryReadModel): InlineFileGalleryItem[] {
  return item.attachments.map((att) => {
    const serverCanDownload = (att as { canDownload?: boolean }).canDownload;
    const canDownload = typeof serverCanDownload === "boolean" ? serverCanDownload : true;
    return {
      id: `${item.procurementId}-${att.fileId}`,
      fileId: att.fileId,
      fileName: att.originalName,
      mimeType: att.mimeType,
      sizeBytes: Number(att.sizeBytes) || undefined,
      tags: [{ label: attachmentCategoryLabel(att.category), theme: "primary" }],
      canDownload,
      disabledReason: canDownload ? undefined : "当前账号无权预览或下载该采购附件",
      onDownload: canDownload
        ? async () => {
            const capability = await getPrivateFileDownloadTicketCapability(att.fileId);
            if (!capability.availableActions.includes("create_private_file_download_ticket")) {
              throw new Error("当前账号无权下载该采购附件");
            }
            await downloadPrivateFileByTicket(att.fileId, {
              downloadReason: `报销单核对关联采购 ${item.code} 原附件`
            });
          }
        : undefined
    };
  });
}
</script>

<template>
  <t-card
    v-if="items.length > 0"
    :bordered="true"
    class="linked-procurements-card"
  >
    <template #title>
      <div class="linked-procurements-card__header">
        <span>{{ title }}（共 {{ items.length }} 张）</span>
        <t-tag
          v-if="items.length > 1"
          size="small"
          theme="primary"
          variant="light"
        >
          合并垫付报销
        </t-tag>
        <span
          v-if="totalEstimatedText"
          class="linked-procurements-card__estimate"
        >
          预计金额参考合计：{{ totalEstimatedText }}
        </span>
      </div>
    </template>

    <div class="linked-procurements-card__list">
      <article
        v-for="(item, index) in items"
        :key="item.linkId || item.procurementId"
        class="linked-procurements-card__item"
      >
        <div class="linked-procurements-card__item-head">
          <div class="linked-procurements-card__item-title">
            <span class="linked-procurements-card__index">#{{ index + 1 }}</span>
            <JgBusinessRecordLink
              :new-tab="true"
              :business-type="item.procurementKind === 'general' ? 'general_procurement' : 'spot_procurement'"
              :record-id="item.procurementId"
              :label="item.code"
              mono
            />
            <t-tag
              size="small"
              variant="light"
            >
              {{ item.procurementKind === "general" ? "综合采购" : "零星材料采购" }}
            </t-tag>
            <t-tag
              v-if="item.categoryLabel"
              size="small"
              variant="outline"
            >
              {{ item.categoryLabel }}
            </t-tag>
          </div>
          <span class="linked-procurements-card__amount">
            预计金额：{{ item.estimatedAmount?.trim() ? `${formatYuanDisplay(item.estimatedAmount.trim(), { currencyPrefix: "" })} 元` : "待明确" }}
          </span>
        </div>

        <dl class="linked-procurements-card__facts">
          <div>
            <dt>申请人</dt>
            <dd>{{ item.applicantName || "—" }}</dd>
          </div>
          <div v-if="item.handlerName">
            <dt>采购经办人</dt>
            <dd>{{ item.handlerName }}</dd>
          </div>
          <div v-if="item.companyName">
            <dt>申请单位</dt>
            <dd>{{ item.companyName }}</dd>
          </div>
          <div class="linked-procurements-card__reason">
            <dt>采购用途</dt>
            <dd>{{ item.reason || "未填写" }}</dd>
          </div>
        </dl>

        <div
          v-if="!compact && item.attachments.length > 0"
          class="linked-procurements-card__attachments"
        >
          <p class="linked-procurements-card__att-title">
            原采购附件（{{ item.attachments.length }} 份）
          </p>
          <JgInlineFileGallery
            :items="galleryItemsFor(item)"
            preview-reason="报销核对关联采购原附件在线预览"
            download-reason="报销核对关联采购原附件下载"
          />
        </div>
        <p
          v-else-if="!compact"
          class="linked-procurements-card__empty-att"
        >
          原采购单未附带电子附件。
        </p>
      </article>
    </div>
  </t-card>
</template>

<style scoped>
.linked-procurements-card__header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.linked-procurements-card__estimate {
  margin-left: auto;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-medium);
  font-variant-numeric: tabular-nums;
}

.linked-procurements-card__list {
  display: grid;
  gap: var(--jg-space-md);
}

.linked-procurements-card__item {
  display: grid;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-muted);
}

.linked-procurements-card__item-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
}

.linked-procurements-card__item-title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs) var(--jg-space-sm);
}

.linked-procurements-card__index {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  font-family: var(--jg-font-family-mono);
}

.linked-procurements-card__amount {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-semibold);
  font-variant-numeric: tabular-nums;
}

.linked-procurements-card__facts {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
  gap: var(--jg-space-xs) var(--jg-space-md);
  margin: 0;
}

.linked-procurements-card__facts > div {
  display: grid;
  gap: 2px;
}

.linked-procurements-card__facts dt {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.linked-procurements-card__facts dd {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  overflow-wrap: anywhere;
}

.linked-procurements-card__reason {
  grid-column: 1 / -1;
}

.linked-procurements-card__attachments {
  display: grid;
  gap: var(--jg-space-xs);
  padding-top: var(--jg-space-xs);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border);
}

.linked-procurements-card__att-title {
  margin: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-medium);
}

.linked-procurements-card__empty-att {
  margin: 0;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}
</style>
