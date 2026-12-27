<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRouter } from "vue-router";
import {
  isSingleSideApprovalBusinessType,
  resolveApprovalPartyLabels
} from "../lib/approval-party-labels";
import { useContinuousApprovalStore } from "../stores/continuous-approval.store";
import JgAmount from "./JgAmount.vue";
import { normalizeMobileCardAmount } from "./JgMobileRecordCard.vue";
import JgPartyPair from "./JgPartyPair.vue";
import JgStatusTag from "./JgStatusTag.vue";

const router = useRouter();
const store = useContinuousApprovalStore();

const progressLabel = computed(
  () => `已处理 ${store.handledCount} / 共 ${store.totalCount}`
);

const activeEntry = computed(() => store.viewingEntry ?? store.currentEntry);

const activeEntryPartyLabels = computed(() =>
  resolveApprovalPartyLabels(activeEntry.value?.businessType ?? "")
);

const barRef = ref<HTMLElement | null>(null);
let barResizeObserver: ResizeObserver | null = null;
let lastShellEl: HTMLElement | null = null;

function applyContinuousBarOffset(value: string) {
  if (typeof document !== "undefined" && document.documentElement?.style) {
    document.documentElement.style.setProperty("--jg-layout-continuous-bar-offset", value);
  }
  const currentShell =
    barRef.value && typeof barRef.value.closest === "function"
      ? barRef.value.closest<HTMLElement>(".admin-shell")
      : null;
  if (lastShellEl && lastShellEl !== currentShell) {
    lastShellEl.style.removeProperty("--jg-layout-continuous-bar-offset");
  }
  lastShellEl = currentShell;
  if (currentShell) {
    if (value === "0px") {
      currentShell.style.setProperty("--jg-layout-continuous-bar-offset", "0px");
    } else {
      currentShell.style.setProperty("--jg-layout-continuous-bar-offset", value);
    }
  }
}

function clearContinuousBarOffset() {
  if (typeof document !== "undefined" && document.documentElement?.style) {
    document.documentElement.style.setProperty("--jg-layout-continuous-bar-offset", "0px");
  }
  if (lastShellEl) {
    lastShellEl.style.removeProperty("--jg-layout-continuous-bar-offset");
    lastShellEl = null;
  }
}

function syncContinuousBarOffset(measuredHeight?: number) {
  const el = barRef.value;
  if (!store.active || !el) {
    clearContinuousBarOffset();
    return;
  }
  if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
    const position = window.getComputedStyle(el).position;
    if (position === "static") {
      applyContinuousBarOffset("0px");
      return;
    }
  }
  const rect = typeof el.getBoundingClientRect === "function" ? el.getBoundingClientRect() : null;
  const rawHeight =
    (typeof measuredHeight === "number" && measuredHeight > 0 ? measuredHeight : 0) ||
    (rect && rect.height > 0 ? rect.height : 0) ||
    el.offsetHeight ||
    0;
  if (rawHeight > 0) {
    applyContinuousBarOffset(`${Math.ceil(rawHeight)}px`);
  }
}

function teardownBarResizeObserver() {
  barResizeObserver?.disconnect();
  barResizeObserver = null;
}

function setupBarResizeObserver() {
  teardownBarResizeObserver();
  const el = barRef.value;
  if (!store.active || !el) {
    clearContinuousBarOffset();
    return;
  }
  syncContinuousBarOffset();
  if (typeof ResizeObserver !== "undefined") {
    barResizeObserver = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1];
      const borderBoxHeight =
        Array.isArray(entry?.borderBoxSize) && entry.borderBoxSize[0]
          ? entry.borderBoxSize[0].blockSize
          : undefined;
      const height = borderBoxHeight || entry?.contentRect?.height;
      syncContinuousBarOffset(height);
    });
    barResizeObserver.observe(el);
  }
}

watch([() => store.active, barRef], setupBarResizeObserver, { flush: "post" });
onMounted(setupBarResizeObserver);
onBeforeUnmount(() => {
  teardownBarResizeObserver();
  clearContinuousBarOffset();
});

const activeEntryAmount = computed(() => {
  const raw = activeEntry.value?.amountText?.trim() || "";
  if (!raw || raw === "-" || raw === "—") return null;
  const normalized = normalizeMobileCardAmount(raw);
  return typeof normalized === "string" && normalized.trim() ? normalized.trim() : null;
});

const hasActiveEntryContext = computed(() => {
  const entry = activeEntry.value;
  if (!entry) return false;
  return Boolean(
    entry.projectName?.trim() ||
    entry.payerName?.trim() ||
    entry.payeeName?.trim() ||
    entry.summary?.trim() ||
    entry.title?.trim() ||
    activeEntryAmount.value ||
    entry.currentNode?.trim()
  );
});

const countdownTargetMeta = computed(() => {
  const target = store.countdownTarget;
  if (!target) return "";
  return [
    target.projectName?.trim(),
    [target.payerName?.trim(), target.payeeName?.trim()].filter(Boolean).join(" → "),
    target.amountText?.trim(),
    target.currentNode?.trim()
  ]
    .filter(Boolean)
    .join(" · ");
});

const viewingCompletedLabel = computed(() => {
  const nextIndex = store.nextActionableIndex1Based;
  if (nextIndex > 0) {
    return `当前查看：已处理 · 可前往第 ${nextIndex} 条`;
  }
  return "当前查看：已处理";
});

const deferredCount = computed(() => store.deferredEntries.length);

function handleOpenQueueDrawer() {
  store.openDrawer();
}

function handleSkipCurrent() {
  void store.skipCurrentToDeferred({ router });
}

function handleExitBatch() {
  void store.exitBatch({ router });
}

function handleJumpToNextActionable() {
  void store.jumpToNextActionable({ router });
}

function handleGoToCountdownTargetNow() {
  void store.goToCountdownTargetNow();
}

function handleStayOnPage() {
  store.cancelCountdown("已留在本页，可随时点击进度打开队列切换");
}

function handleStartDeferredReview() {
  void store.startDeferredReview({ router });
}

function handleContinueRemainingGlobal() {
  void store.continueRemainingGlobalBatch({ router });
}

function handleRetryVerification() {
  void store.retryVerification();
}

function handleDismissNotice() {
  store.dismissNotice();
}
</script>

<template>
  <section
    v-if="store.active"
    ref="barRef"
    class="jg-global-continuous-bar jg-no-print"
    aria-label="连续审批进度条"
    data-testid="jg-global-continuous-bar"
  >
    <div class="jg-global-continuous-bar__main">
      <div class="jg-global-continuous-bar__progress">
        <t-button
          variant="text"
          size="small"
          class="jg-global-continuous-bar__progress-btn"
          data-testid="continuous-bar-progress-btn"
          aria-label="查看连续审批队列清单"
          @click="handleOpenQueueDrawer"
        >
          <JgStatusTag
            label="连续审批"
            tone="primary"
            :dot="false"
          />
          <span class="jg-global-continuous-bar__count jg-money">{{ progressLabel }}</span>
          <span
            v-if="deferredCount > 0"
            class="jg-global-continuous-bar__deferred-meta"
          >
            （已暂缓 {{ deferredCount }}）
          </span>
        </t-button>

        <span
          v-if="store.filterSummary"
          class="jg-global-continuous-bar__filter-summary"
          :title="store.filterSummary"
        >
          {{ store.filterSummary }}
        </span>

        <div
          v-if="store.phase === 'viewing_completed'"
          class="jg-global-continuous-bar__viewing-banner"
          data-testid="continuous-bar-viewing-completed"
        >
          <JgStatusTag
            :label="viewingCompletedLabel"
            tone="default"
            :dot="false"
          />
          <t-button
            v-if="store.nextActionableIndex1Based > 0"
            theme="primary"
            variant="text"
            size="small"
            data-testid="continuous-bar-goto-next-btn"
            @click="handleJumpToNextActionable"
          >
            前往第 {{ store.nextActionableIndex1Based }} 条
          </t-button>
        </div>
      </div>

      <div class="jg-global-continuous-bar__actions">
        <t-button
          variant="outline"
          size="small"
          :disabled="!store.canSkipCurrent"
          data-testid="continuous-bar-skip-btn"
          @click="handleSkipCurrent"
        >
          跳过暂缓
        </t-button>
        <t-button
          variant="text"
          size="small"
          data-testid="continuous-bar-exit-btn"
          @click="handleExitBatch"
        >
          退出连审
        </t-button>
      </div>
    </div>

    <div
      v-if="activeEntry && hasActiveEntryContext && store.phase !== 'completed'"
      class="jg-global-continuous-bar__context"
      data-testid="continuous-bar-active-context"
    >
      <span
        v-if="activeEntry.projectName"
        class="jg-global-continuous-bar__context-project"
      >{{ activeEntry.projectName }}</span>
      <JgPartyPair
        v-if="activeEntry.payerName || activeEntry.payeeName"
        :payer-name="activeEntry.payerName"
        :payee-name="activeEntry.payeeName"
        :payer-label="activeEntryPartyLabels.payerLabel"
        :payee-label="activeEntryPartyLabels.payeeLabel"
        :allow-single-side="isSingleSideApprovalBusinessType(activeEntry.businessType)"
        layout="inline"
      />
      <span
        v-if="activeEntry.summary || activeEntry.title"
        class="jg-global-continuous-bar__context-summary"
      >{{ activeEntry.summary || activeEntry.title }}</span>
      <span
        v-if="activeEntry.businessCode"
        class="jg-mono-code jg-global-continuous-bar__context-code"
      >{{ activeEntry.businessCode }}</span>
      <JgAmount
        v-if="activeEntryAmount"
        :value="activeEntryAmount"
        align="left"
      />
      <JgStatusTag
        v-if="activeEntry.currentNode"
        :label="activeEntry.currentNode"
        tone="warning"
        variant="dot"
      />
    </div>

    <div
      v-if="store.phase === 'checking'"
      class="jg-global-continuous-bar__notice jg-global-continuous-bar__notice--info"
      role="status"
      data-testid="continuous-bar-checking"
    >
      <span>正在核对最新待办队列...</span>
    </div>

    <div
      v-else-if="store.phase === 'countdown' && store.countdownTarget"
      class="jg-global-continuous-bar__notice jg-global-continuous-bar__notice--info"
      role="status"
      data-testid="continuous-bar-countdown"
    >
      <div class="jg-global-continuous-bar__notice-text">
        <span v-if="!store.countdownPaused">
          2.5 秒后自动前往下一条：{{ store.countdownTarget.title }}
        </span>
        <span v-else>
          {{ store.countdownPauseReason || "自动跳转已暂停" }} · 下一条：{{ store.countdownTarget.title }}
        </span>
        <span
          v-if="countdownTargetMeta"
          class="jg-global-continuous-bar__sub-note"
        >
          （{{ countdownTargetMeta }}）
        </span>
        <span
          v-if="store.autoSkippedCount > 0 && store.statusMessage"
          class="jg-global-continuous-bar__sub-note"
        >
          （{{ store.statusMessage }}）
        </span>
      </div>
      <div class="jg-global-continuous-bar__notice-actions">
        <t-button
          theme="primary"
          size="small"
          data-testid="continuous-bar-jump-now-btn"
          @click="handleGoToCountdownTargetNow"
        >
          立即前往
        </t-button>
        <t-button
          variant="outline"
          size="small"
          data-testid="continuous-bar-stay-btn"
          @click="handleStayOnPage"
        >
          留在本页
        </t-button>
      </div>
    </div>

    <div
      v-else-if="store.phase === 'same_record_next'"
      class="jg-global-continuous-bar__notice jg-global-continuous-bar__notice--warning"
      role="status"
      data-testid="continuous-bar-same-record"
    >
      <span class="jg-global-continuous-bar__notice-text">
        本单下一节点仍需您继续办理（{{ store.sameRecordNextNodeLabel }}）
      </span>
      <div class="jg-global-continuous-bar__notice-actions">
        <t-button
          variant="outline"
          size="small"
          @click="handleDismissNotice"
        >
          知道了
        </t-button>
      </div>
    </div>

    <div
      v-else-if="store.phase === 'deferred_summary'"
      class="jg-global-continuous-bar__notice jg-global-continuous-bar__notice--warning"
      role="status"
      data-testid="continuous-bar-deferred-summary"
    >
      <span class="jg-global-continuous-bar__notice-text">
        主队列已审完，本批还有 {{ deferredCount }} 条已暂缓待办，回头处理前将重新核对最新状态。
      </span>
      <div class="jg-global-continuous-bar__notice-actions">
        <t-button
          theme="primary"
          size="small"
          data-testid="continuous-bar-review-deferred-btn"
          @click="handleStartDeferredReview"
        >
          核对并处理已暂缓（{{ deferredCount }}）
        </t-button>
        <t-button
          variant="outline"
          size="small"
          @click="handleExitBatch"
        >
          退出连审
        </t-button>
      </div>
    </div>

    <div
      v-else-if="store.phase === 'completed'"
      class="jg-global-continuous-bar__notice jg-global-continuous-bar__notice--success jg-global-continuous-bar__completed-card"
      role="status"
      data-testid="continuous-bar-completed"
    >
      <div
        class="jg-global-continuous-bar__completed-summary"
        data-testid="continuous-bar-completed-summary"
      >
        <div class="jg-global-continuous-bar__completed-metrics">
          <span class="jg-global-continuous-bar__completed-title">本轮连审小结</span>
          <span class="jg-global-continuous-bar__completed-stat jg-money">
            已处理 {{ store.handledCount }} 单
          </span>
          <span class="jg-global-continuous-bar__completed-stat jg-money">
            暂缓 {{ deferredCount }} 单
          </span>
        </div>
        <div class="jg-global-continuous-bar__notice-text">
          <span>
            {{ store.remainingGlobalCount > 0
              ? `本批连续审批已全部完成，您还有 ${store.remainingGlobalCount} 条其他可连审待办。`
              : "审批已提交，当前待办已全部处理完毕。" }}
          </span>
          <span
            v-if="store.autoSkippedCount > 0 && store.statusMessage"
            class="jg-global-continuous-bar__sub-note"
          >
            （{{ store.statusMessage }}）
          </span>
        </div>
      </div>
      <div class="jg-global-continuous-bar__notice-actions">
        <t-button
          v-if="store.remainingGlobalCount > 0"
          theme="primary"
          size="small"
          data-testid="continuous-bar-continue-global-btn"
          @click="handleContinueRemainingGlobal"
        >
          继续连审其余 {{ store.remainingGlobalCount }} 条
        </t-button>
        <t-button
          :theme="store.remainingGlobalCount > 0 ? 'default' : 'primary'"
          :variant="store.remainingGlobalCount > 0 ? 'outline' : 'base'"
          size="small"
          data-testid="continuous-bar-return-center-btn"
          @click="handleExitBatch"
        >
          返回审批中心
        </t-button>
      </div>
    </div>

    <div
      v-else-if="store.phase === 'error'"
      class="jg-global-continuous-bar__notice jg-global-continuous-bar__notice--error"
      role="alert"
      data-testid="continuous-bar-error"
    >
      <span class="jg-global-continuous-bar__notice-text">
        {{ store.errorMessage || "核对最新待办队列失败，请重试" }}
      </span>
      <div class="jg-global-continuous-bar__notice-actions">
        <t-button
          theme="primary"
          size="small"
          data-testid="continuous-bar-retry-btn"
          @click="handleRetryVerification"
        >
          重试核对
        </t-button>
        <t-button
          variant="outline"
          size="small"
          @click="handleExitBatch"
        >
          返回审批中心
        </t-button>
      </div>
    </div>

    <div
      v-else-if="store.phase === 'reviewing' && store.statusMessage"
      class="jg-global-continuous-bar__notice jg-global-continuous-bar__notice--info"
      role="status"
      data-testid="continuous-bar-status-note"
    >
      <span class="jg-global-continuous-bar__notice-text">
        {{ store.statusMessage }}
      </span>
      <div class="jg-global-continuous-bar__notice-actions">
        <t-button
          variant="text"
          size="small"
          @click="handleDismissNotice"
        >
          关闭提示
        </t-button>
      </div>
    </div>

    <div
      v-if="store.phase === 'countdown' && store.countdownTarget"
      class="jg-global-continuous-bar__mobile-toast jg-no-print"
      role="status"
      aria-live="polite"
      aria-label="连续审批跳转倒计时提示"
      data-testid="continuous-bar-mobile-countdown-toast"
    >
      <div class="jg-global-continuous-bar__mobile-toast-text">
        <span v-if="!store.countdownPaused">
          2.5 秒后自动前往下一条：{{ store.countdownTarget.title }}
        </span>
        <span v-else>
          {{ store.countdownPauseReason || "自动跳转已暂停" }} · 下一条：{{ store.countdownTarget.title }}
        </span>
        <span
          v-if="countdownTargetMeta"
          class="jg-global-continuous-bar__sub-note"
        >
          （{{ countdownTargetMeta }}）
        </span>
      </div>
      <div class="jg-global-continuous-bar__mobile-toast-actions">
        <t-button
          variant="outline"
          size="small"
          data-testid="continuous-bar-mobile-stay-btn"
          @click="handleStayOnPage"
        >
          留在本页
        </t-button>
        <t-button
          theme="primary"
          size="small"
          data-testid="continuous-bar-mobile-jump-now-btn"
          @click="handleGoToCountdownTargetNow"
        >
          立即下一条
        </t-button>
      </div>
    </div>
  </section>
</template>

<style scoped>
.jg-global-continuous-bar {
  position: sticky;
  top: var(--jg-layout-header-height);
  z-index: var(--jg-z-sticky-bar);
  width: 100%;
  box-sizing: border-box;
  background: var(--jg-color-bg-brand-soft);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
}

.jg-global-continuous-bar__main {
  box-sizing: border-box;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm) var(--jg-space-md);
  min-height: var(--jg-layout-continuous-bar-height);
  padding: var(--jg-space-xs) var(--jg-layout-content-padding);
}

.jg-global-continuous-bar__progress {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
  min-width: 0;
  flex: 1 1 auto;
}

.jg-global-continuous-bar__progress-btn {
  display: inline-flex;
  align-items: center;
  gap: var(--jg-space-xs);
  padding-inline: var(--jg-space-xs);
  min-width: 0;
}

.jg-global-continuous-bar__count {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-semibold);
}

.jg-global-continuous-bar__deferred-meta {
  color: var(--jg-color-warning);
  font-size: var(--jg-font-size-meta);
}

.jg-global-continuous-bar__filter-summary {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 320px;
}

.jg-global-continuous-bar__viewing-banner {
  display: inline-flex;
  align-items: center;
  gap: var(--jg-space-xs);
}

.jg-global-continuous-bar__actions {
  display: inline-flex;
  align-items: center;
  gap: var(--jg-space-sm);
  flex: 0 0 auto;
}

.jg-global-continuous-bar__context {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--jg-space-xs) var(--jg-space-md);
  padding: var(--jg-space-xs) var(--jg-layout-content-padding);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
  background: var(--jg-color-bg-surface);
  font-size: var(--jg-font-size-meta);
  min-width: 0;
}

.jg-global-continuous-bar__context-project {
  color: var(--jg-color-text-primary);
  font-weight: var(--jg-font-weight-semibold);
}

.jg-global-continuous-bar__context-summary {
  color: var(--jg-color-text-secondary);
  overflow-wrap: anywhere;
}

.jg-global-continuous-bar__context-code {
  color: var(--jg-color-text-tertiary);
}

.jg-global-continuous-bar__notice {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-xs) var(--jg-layout-content-padding);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border);
  font-size: var(--jg-font-size-meta);
}

.jg-global-continuous-bar__notice--info {
  background: var(--jg-color-bg-surface);
  color: var(--jg-color-text-primary);
}

.jg-global-continuous-bar__notice--warning {
  background: var(--jg-color-bg-warning-soft);
  color: var(--jg-status-warning-ink);
}

.jg-global-continuous-bar__notice--success {
  background: var(--jg-color-bg-success-soft);
  color: var(--jg-status-success-ink);
}

.jg-global-continuous-bar__completed-card {
  padding-block: var(--jg-space-sm);
}

.jg-global-continuous-bar__completed-summary {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
  flex: 1 1 auto;
}

.jg-global-continuous-bar__completed-metrics {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  column-gap: var(--jg-space-md);
  row-gap: var(--jg-space-xs);
}

.jg-global-continuous-bar__completed-title {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-compact);
  font-weight: var(--jg-font-weight-semibold);
}

.jg-global-continuous-bar__completed-stat {
  color: var(--jg-status-success-ink);
  font-size: var(--jg-font-size-compact);
  font-weight: var(--jg-font-weight-semibold);
}

.jg-global-continuous-bar__notice--error {
  background: var(--jg-color-bg-danger-soft);
  color: var(--jg-color-danger);
}

.jg-global-continuous-bar__notice-text {
  min-width: 0;
  flex: 1 1 auto;
  font-weight: var(--jg-font-weight-medium);
}

.jg-global-continuous-bar__sub-note {
  color: var(--jg-color-text-secondary);
  font-weight: var(--jg-font-weight-regular);
}

.jg-global-continuous-bar__notice-actions {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
  flex: 0 0 auto;
}

.jg-global-continuous-bar__mobile-toast {
  display: none;
}

@media (max-width: 1280px) {
  .jg-global-continuous-bar__main,
  .jg-global-continuous-bar__context,
  .jg-global-continuous-bar__notice {
    padding-inline: var(--jg-layout-content-padding-compact);
  }
}

@media (max-width: 767px) {
  .jg-global-continuous-bar {
    position: static;
    top: auto;
    z-index: auto;
    flex: 0 0 auto;
  }

  .jg-global-continuous-bar__main {
    flex-wrap: wrap;
    min-height: 42px;
    padding: var(--jg-space-xs) var(--jg-layout-content-padding-compact);
    gap: var(--jg-space-xs);
  }

  .jg-global-continuous-bar__progress {
    flex: 1 1 200px;
    gap: var(--jg-space-xs);
  }

  .jg-global-continuous-bar__progress-btn {
    white-space: nowrap;
  }

  .jg-global-continuous-bar__filter-summary {
    display: none;
  }

  .jg-global-continuous-bar__actions {
    gap: var(--jg-space-xs);
    margin-inline-start: auto;
  }

  .jg-global-continuous-bar__notice {
    padding: var(--jg-space-xs) var(--jg-layout-content-padding-compact);
  }

  .jg-global-continuous-bar__mobile-toast {
    position: fixed;
    left: var(--jg-space-md);
    right: var(--jg-space-md);
    bottom: calc(
      var(
        --jg-mobile-bottom-chrome-offset,
        calc(var(--jg-layout-mobile-bottom-nav-height, 60px) + env(safe-area-inset-bottom))
      ) + var(--jg-space-md)
    );
    z-index: var(--jg-z-sticky-bar);
    display: grid;
    gap: var(--jg-space-sm);
    padding: var(--jg-space-sm) var(--jg-space-md);
    background: var(--jg-color-bg-surface);
    border: var(--jg-border-width-base) solid var(--jg-color-border-control);
    border-radius: var(--jg-radius-overlay);
    box-shadow: var(--jg-shadow-popover);
  }

  .jg-global-continuous-bar__mobile-toast-text {
    color: var(--jg-color-text-primary);
    font-size: var(--jg-font-size-compact);
    font-weight: var(--jg-font-weight-medium);
    line-height: var(--jg-line-height-compact);
    overflow-wrap: anywhere;
  }

  .jg-global-continuous-bar__mobile-toast-actions {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--jg-space-sm);
  }
}
</style>
