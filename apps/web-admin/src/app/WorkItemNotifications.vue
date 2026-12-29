<script setup lang="ts">
import { computed, ref } from "vue";
import type { WorkItemReadModel } from "../api/core-flow-read.api";
import type { BusinessSummaryTone } from "../components/business-status-summary.config";
import JgAmount from "../components/JgAmount.vue";
import JgBusinessRecordLink from "../components/JgBusinessRecordLink.vue";
import { normalizeMobileCardAmount } from "../components/JgMobileRecordCard.vue";
import JgNavIcon from "../components/JgNavIcon.vue";
import JgPartyPair from "../components/JgPartyPair.vue";
import JgStatusTag from "../components/JgStatusTag.vue";
import { useFocusTrap } from "../lib/use-focus-trap";
import {
  isSingleSideApprovalBusinessType,
  resolveApprovalPartyLabels
} from "../lib/approval-party-labels";
import {
  isSignedUploadWorkItem,
  resolveHomeWorkItemActionLabel,
  workItemBusinessTypeLabel
} from "../pages/home/home.config";

const props = defineProps<{
  header?: boolean;
  pending: WorkItemReadModel[];
  count: number;
  newest: WorkItemReadModel[];
  newestCount: number;
  offset: number;
  pageSize: number;
}>();
const emit = defineEmits<{ dismiss: []; page: [offset: number] }>();
const open = ref(false);
const latestOutsidePage = computed(() => {
  const [latest] = props.newest;
  return props.newest.length === 1 && !props.pending.some((item) => item.id === latest.id)
    ? latest
    : undefined;
});
const popupPanelRef = ref<HTMLElement | null>(null);
const toggle = ref<{ $el: HTMLElement }>();
const toggleEl = computed(() => toggle.value?.$el ?? null);
const popupPopperOptions = {
  modifiers: [
    {
      name: "preventOverflow",
      options: {
        boundary: "viewport",
        padding: 12
      }
    }
  ]
};
function close() {
  open.value = false;
}
useFocusTrap({
  active: open,
  containerRef: popupPanelRef,
  returnFocusRef: toggleEl,
  onEscape: close
});
function handleNoticeLinkClick() {
  open.value = false;
  emit("dismiss");
}

function resolveNoticeParties(item: WorkItemReadModel) {
  const payerName = item.payerName?.trim() || item.signingParty?.trim() || "";
  const payeeName = item.payeeName?.trim() || "";
  if (!payerName && !payeeName) return null;
  const labels = resolveApprovalPartyLabels(item.businessType ?? "");
  return {
    payerName: payerName || null,
    payeeName: payeeName || null,
    payerLabel: labels.payerLabel,
    payeeLabel: labels.payeeLabel,
    allowSingleSide: isSingleSideApprovalBusinessType(item.businessType)
  };
}

function resolveNoticeSummary(item: WorkItemReadModel): string {
  const summary = item.summary?.trim() || "";
  const title = item.title?.trim() || "";
  if (!summary || summary === title) return "";
  return summary;
}

function resolveNoticeAmount(item: WorkItemReadModel): string | null {
  const text = item.amountText?.trim() || "";
  if (!text || text === "-" || text === "—") return null;
  const normalized = normalizeMobileCardAmount(text);
  return typeof normalized === "string" && normalized.trim() ? normalized.trim() : null;
}

function resolveNoticeTone(item: WorkItemReadModel): BusinessSummaryTone {
  if (item.overdue || item.tone === "danger") return "danger";
  if (isSignedUploadWorkItem(item)) return "warning";
  if (item.tone === "warning") return "warning";
  if (item.tone === "success") return "success";
  if (item.tone === "primary") return "primary";
  return "default";
}

function resolveNoticeBusinessTypeLabel(item: WorkItemReadModel): string {
  return workItemBusinessTypeLabel(item);
}

function resolveNoticeActionLabel(item: WorkItemReadModel): string {
  return resolveHomeWorkItemActionLabel("pending", item);
}
</script>

<template>
  <section
    class="work-notices"
    :class="{ 'work-notices--header': header }"
    aria-label="待办通知"
    @keydown.esc="close"
  >
    <div
      v-if="!header"
      aria-live="polite"
      aria-atomic="true"
    >
      <div
        v-if="newestCount"
        class="work-notices__alert"
      >
        <div>
          <strong>有 {{ newestCount }} 项新待办</strong>
          <JgBusinessRecordLink
            v-if="newest.length === 1"
            :to="newest[0].targetPath"
            :new-tab="true"
            @click="emit('dismiss')"
          >
            {{ newest[0].title }} · {{ newest[0].businessCode }}
          </JgBusinessRecordLink>
          <span v-else>打开待办查看详情</span>
        </div>
        <t-button
          size="small"
          variant="text"
          @click="emit('dismiss')"
        >
          关闭提示
        </t-button>
      </div>
    </div>

    <t-popup
      v-model:visible="open"
      trigger="click"
      placement="bottom-right"
      attach="body"
      :overlay-class-name="header ? 'work-notices__popup work-notices__popup--header' : 'work-notices__popup'"
      :overlay-inner-style="{ padding: 0 }"
      :popper-options="popupPopperOptions"
      destroy-on-close
    >
      <t-button
        ref="toggle"
        :variant="header ? 'text' : 'outline'"
        :aria-expanded="open"
        :aria-label="header ? `消息，共 ${count} 项待办${newestCount ? `，${newestCount} 项新待办` : ''}` : `待办通知，共 ${count} 项`"
        aria-controls="work-notices-list"
      >
        <template v-if="header">
          <span class="work-notices__trigger">
            <JgNavIcon
              name="notification"
              :size="15"
            />
            <span class="work-notices__label">消息</span>
            <t-badge
              v-if="count > 0"
              class="work-notices__count-badge"
              :count="count"
              :max-count="99"
              size="small"
              data-testid="header-notices-badge"
            />
          </span>
        </template>
        <template v-else>
          <span class="work-notices__trigger">
            <JgNavIcon
              name="notification"
              :size="15"
            />
            <span>待办 {{ count }}</span>
          </span>
        </template>
      </t-button>

      <template #content>
        <div
          id="work-notices-list"
          ref="popupPanelRef"
          class="work-notices__list"
          role="dialog"
          aria-modal="true"
          aria-label="待办通知列表"
          tabindex="-1"
          @keydown.esc="close"
        >
          <h2>待我处理</h2>
          <div
            v-if="header && newestCount"
            class="work-notices__alert work-notices__alert--header"
            aria-live="polite"
          >
            <div>
              <strong>有 {{ newestCount }} 项新待办</strong>
              <template v-if="latestOutsidePage">
                <JgBusinessRecordLink
                  :to="latestOutsidePage.targetPath"
                  :new-tab="true"
                  @click="handleNoticeLinkClick"
                >
                  {{ latestOutsidePage.title }} · {{ latestOutsidePage.businessCode }}
                </JgBusinessRecordLink>
                <div class="work-notices__item-facts">
                  <t-tag
                    size="small"
                    :theme="isSignedUploadWorkItem(latestOutsidePage) ? 'warning' : 'default'"
                    variant="light"
                  >
                    {{ resolveNoticeBusinessTypeLabel(latestOutsidePage) }}
                  </t-tag>
                  <span v-if="latestOutsidePage.projectName" class="work-notices__item-project">
                    {{ latestOutsidePage.projectName }}
                  </span>
                  <JgAmount
                    v-if="resolveNoticeAmount(latestOutsidePage)"
                    :value="resolveNoticeAmount(latestOutsidePage)"
                    align="left"
                  />
                  <JgStatusTag
                    v-if="latestOutsidePage.currentNode"
                    :label="latestOutsidePage.currentNode"
                    :tone="resolveNoticeTone(latestOutsidePage)"
                    variant="dot"
                  />
                </div>
              </template>
            </div>
            <t-button
              size="small"
              variant="text"
              @click="emit('dismiss')"
            >
              关闭提示
            </t-button>
          </div>
          <p v-if="!count">
            当前没有待办。
          </p>
          <ol v-else class="work-notices__items">
            <li
              v-for="item in pending"
              :key="item.id"
              class="work-notices__item"
            >
              <div class="work-notices__item-head">
                <JgBusinessRecordLink
                  :new-tab="true"
                  :to="item.targetPath"
                  @click="handleNoticeLinkClick"
                >
                  {{ item.title }} · {{ item.businessCode }}
                </JgBusinessRecordLink>
                <JgStatusTag
                  v-if="item.currentNode"
                  :label="item.currentNode"
                  :tone="resolveNoticeTone(item)"
                  variant="dot"
                />
              </div>
              <div class="work-notices__item-facts">
                <t-tag
                  size="small"
                  :theme="isSignedUploadWorkItem(item) ? 'warning' : 'default'"
                  variant="light"
                >
                  {{ resolveNoticeBusinessTypeLabel(item) }}
                </t-tag>
                <span
                  v-if="item.projectName"
                  class="work-notices__item-project"
                >{{ item.projectName }}</span>
                <JgAmount
                  v-if="resolveNoticeAmount(item)"
                  :value="resolveNoticeAmount(item)"
                  align="left"
                />
              </div>
              <JgPartyPair
                v-if="resolveNoticeParties(item)"
                :payer-name="resolveNoticeParties(item)?.payerName"
                :payee-name="resolveNoticeParties(item)?.payeeName"
                :payer-label="resolveNoticeParties(item)?.payerLabel"
                :payee-label="resolveNoticeParties(item)?.payeeLabel"
                :allow-single-side="resolveNoticeParties(item)?.allowSingleSide"
                layout="inline"
                class="work-notices__item-parties"
              />
              <p
                v-if="resolveNoticeSummary(item)"
                class="work-notices__item-summary"
              >
                {{ resolveNoticeSummary(item) }}
              </p>
              <div class="work-notices__item-actions">
                <JgBusinessRecordLink
                  :new-tab="true"
                  :to="item.targetPath"
                  size="small"
                  :label="resolveNoticeActionLabel(item)"
                  @click="handleNoticeLinkClick"
                />
              </div>
            </li>
          </ol>
          <div
            v-if="count > pageSize"
            class="work-notices__pages"
            aria-label="待办分页"
          >
            <t-button
              size="small"
              variant="outline"
              :disabled="offset === 0"
              @click="emit('page', offset - pageSize)"
            >
              上一页
            </t-button>
            <span>第 {{ Math.floor(offset / pageSize) + 1 }} 页</span>
            <t-button
              size="small"
              variant="outline"
              :disabled="offset + pageSize >= count"
              @click="emit('page', offset + pageSize)"
            >
              下一页
            </t-button>
          </div>
        </div>
      </template>
    </t-popup>
  </section>
</template>

<style scoped>
.work-notices {
  position: fixed;
  inset-inline-end: var(--jg-space-lg);
  bottom: var(--jg-space-lg);
  z-index: var(--jg-z-header);
  display: grid;
  justify-items: end;
  gap: var(--jg-space-xs);
}
.work-notices__alert,
.work-notices__list {
  box-sizing: border-box;
  background: var(--jg-color-bg-surface);
  border-radius: var(--jg-radius-control);
  padding: var(--jg-space-sm) var(--jg-space-md);
  overflow-wrap: anywhere;
}
.work-notices__alert {
  display: flex;
  align-items: flex-start;
  gap: var(--jg-space-sm);
  max-width: min(26rem, calc(100vw - 2rem));
  border: var(--jg-border-width-base) solid var(--jg-color-border);
}
.work-notices__alert a,
.work-notices__alert span,
.work-notices__list li span {
  display: block;
}
.work-notices__list {
  width: min(24rem, calc(100vw - 2rem));
  max-height: 55dvh;
  overflow-y: auto;
}
.work-notices__list h2 {
  margin: 0;
  font-size: var(--jg-font-size-section-title);
}
.work-notices__list ol {
  margin: var(--jg-space-xs) 0;
  padding-inline-start: var(--jg-space-lg);
}
.work-notices__list li {
  margin-block: var(--jg-space-sm);
}
.work-notices__item {
  display: grid;
  gap: var(--jg-space-xs);
  padding-bottom: var(--jg-space-sm);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
}
.work-notices__item:last-child {
  padding-bottom: 0;
  border-bottom: 0;
}
.work-notices__item-head,
.work-notices__item-facts {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--jg-space-xs) var(--jg-space-sm);
  min-width: 0;
}
.work-notices__item-project {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}
.work-notices__item-summary {
  margin: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-compact);
  overflow-wrap: anywhere;
}
.work-notices__item-actions {
  display: flex;
  justify-content: flex-end;
}
.work-notices__pages {
  display: flex;
  align-items: center;
  gap: var(--jg-space-sm);
}
.work-notices--header {
  position: relative;
  inset: auto;
  padding: 0;
}
.work-notices--header :deep(.t-button) {
  min-height: 40px;
  padding-inline: var(--jg-space-xs);
}
.work-notices__alert--header {
  justify-content: space-between;
  padding-inline: 0;
  border: 0;
}
.work-notices__trigger {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: var(--jg-space-xs);
  line-height: 1;
}
.work-notices__count-badge {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
}
.work-notices__count-badge :deep(.t-badge--circle),
.work-notices__count-badge :deep(.t-badge--round) {
  position: static;
  transform: none;
  font-variant-numeric: tabular-nums;
}
@media (max-width: 767px) {
  .work-notices {
    position: relative;
    inset: auto;
    justify-items: stretch;
    padding: var(--jg-space-xs) var(--jg-space-md);
  }
  .work-notices__alert {
    max-width: none;
    justify-content: space-between;
  }
  .work-notices--header {
    padding: 0;
  }
  .work-notices--header :deep(.t-button) {
    min-width: 44px;
    min-height: 44px;
    padding: 0;
  }
  .work-notices--header .work-notices__label {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
  }
  .work-notices--header .work-notices__trigger {
    justify-content: center;
    min-width: 44px;
    min-height: 44px;
  }
  .work-notices--header .work-notices__count-badge {
    position: absolute;
    top: 2px;
    inset-inline-end: 0;
    transform: translate(18%, -12%);
  }
  :global(.work-notices__popup--header.t-popup) {
    position: fixed !important;
    left: var(--jg-space-md) !important;
    right: var(--jg-space-md) !important;
    top: calc(var(--jg-visible-top, 0px) + var(--jg-layout-header-height) + var(--jg-space-sm)) !important;
    width: calc(100vw - 24px);
    max-width: calc(100vw - 24px);
    transform: none !important;
  }
  :global(.work-notices__popup--header .work-notices__list) {
    width: calc(100vw - 24px);
    max-width: 100%;
    max-height: min(55dvh, calc(var(--jg-visible-height, 100dvh) - var(--jg-layout-header-height) - var(--jg-space-xl)));
  }
}
</style>
