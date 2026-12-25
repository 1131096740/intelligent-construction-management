<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { fetchContractDiff, type ContractDiffReadModel } from "../api/approval-insights.api";
import { formatUnknownApiError } from "../api/error-message";
import { computeTextDiffSegments } from "../lib/contract-diff";

const props = withDefaults(
  defineProps<{
    contractId: string;
    targetVersionId?: string;
    baseVersionId?: string;
    refreshKey?: string | number;
    preloaded?: ContractDiffReadModel | null;
  }>(),
  {
    targetVersionId: undefined,
    baseVersionId: undefined,
    refreshKey: "",
    preloaded: null
  }
);

const diff = ref<ContractDiffReadModel | null>(props.preloaded ?? null);
const loading = ref(false);
const loadFailed = ref(false);
const errorMessage = ref("");
const onlyChanged = ref(false);
let abortController: AbortController | null = null;

async function loadDiff() {
  if (props.preloaded) {
    abortController?.abort();
    abortController = null;
    diff.value = props.preloaded;
    loading.value = false;
    loadFailed.value = false;
    errorMessage.value = "";
    return;
  }
  if (!props.contractId) {
    abortController?.abort();
    abortController = null;
    diff.value = null;
    loading.value = false;
    loadFailed.value = false;
    errorMessage.value = "";
    return;
  }
  abortController?.abort();
  const controller = new AbortController();
  abortController = controller;
  loading.value = true;
  loadFailed.value = false;
  errorMessage.value = "";
  try {
    const fetched = await fetchContractDiff(
      props.contractId,
      {
        targetVersionId: props.targetVersionId,
        baseVersionId: props.baseVersionId
      },
      controller.signal
    );
    if (abortController !== controller) return;
    diff.value = fetched;
  } catch (error) {
    if (abortController !== controller || (error instanceof DOMException && error.name === "AbortError")) return;
    diff.value = null;
    loadFailed.value = true;
    errorMessage.value = formatUnknownApiError(error, "合同变更对照加载失败，请重试");
  } finally {
    if (abortController === controller) {
      loading.value = false;
    }
  }
}

onMounted(() => {
  void loadDiff();
});

watch(
  () => [props.contractId, props.targetVersionId, props.baseVersionId, props.refreshKey, props.preloaded],
  () => {
    void loadDiff();
  }
);

onBeforeUnmount(() => {
  abortController?.abort();
});

const visibleFields = computed(() => {
  const fields = diff.value?.fieldDiffs ?? [];
  return onlyChanged.value ? fields.filter((f) => f.changed) : fields;
});

const changedCount = computed(() => (diff.value?.fieldDiffs ?? []).filter((f) => f.changed).length);

function textSegments(before: string, after: string) {
  return computeTextDiffSegments(before, after);
}

function formatChangeDate(value: string | null | undefined): string {
  if (!value) return "";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return "";
  return parsed.toLocaleDateString("zh-CN", { timeZone: "Asia/Shanghai" });
}

function milestoneTag(status: string): { theme: "success" | "danger" | "warning" | "default"; label: string } {
  if (status === "added") return { theme: "success", label: "新增阶段" };
  if (status === "removed") return { theme: "danger", label: "删除阶段" };
  if (status === "changed") return { theme: "warning", label: "条款调整" };
  return { theme: "default", label: "未变化" };
}
</script>

<template>
  <section
    v-if="diff?.hasDiff"
    class="jg-contract-diff jg-surface-panel"
    aria-label="合同版本与补充协议红绿对照"
  >
    <header class="jg-contract-diff__header">
      <div class="jg-contract-diff__heading">
        <h2>合同版本变更对照</h2>
        <t-tag
          size="small"
          theme="primary"
          variant="light"
        >
          {{ diff.baseLabel }} → {{ diff.targetLabel }}
        </t-tag>
        <t-tag
          size="small"
          theme="warning"
          variant="light"
        >
          {{ changedCount }} 项字段变化
        </t-tag>
      </div>
      <div class="jg-contract-diff__controls">
        <t-checkbox v-model="onlyChanged">
          仅看有变化项
        </t-checkbox>
      </div>
    </header>

    <p
      v-if="diff.changeReason"
      class="jg-contract-diff__reason"
    >
      变更说明：{{ diff.changeReason }}
    </p>

    <div class="jg-contract-diff__fields">
      <div
        v-for="field in visibleFields"
        :key="field.key"
        class="diff-row"
        :class="{ 'diff-row--changed': field.changed }"
      >
        <div class="diff-row__label">
          <span>{{ field.label }}</span>
          <t-tag
            v-if="field.deltaText"
            size="small"
            :theme="field.deltaText.startsWith('+') ? 'warning' : 'success'"
            variant="light"
            class="jg-money"
          >
            {{ field.deltaText }}
          </t-tag>
        </div>

        <div class="diff-row__columns">
          <div
            class="diff-cell"
            :class="{ 'diff-cell--removed': field.changed }"
          >
            <span class="diff-cell__caption">变更前</span>
            <div
              v-if="field.changed"
              class="diff-cell__text"
              :class="{ 'jg-money': field.kind === 'money' }"
            >
              <template
                v-for="(seg, idx) in textSegments(field.before, field.after).beforeSegments"
                :key="idx"
              >
                <del
                  v-if="seg.kind === 'removed'"
                  class="diff-token--removed"
                >{{ seg.text }}</del>
                <span v-else>{{ seg.text }}</span>
              </template>
            </div>
            <div
              v-else
              class="diff-cell__text"
              :class="{ 'jg-money': field.kind === 'money' }"
            >
              {{ field.before }}
            </div>
          </div>

          <div
            class="diff-cell"
            :class="{ 'diff-cell--added': field.changed }"
          >
            <span class="diff-cell__caption">变更后</span>
            <div
              v-if="field.changed"
              class="diff-cell__text"
              :class="{ 'jg-money': field.kind === 'money' }"
            >
              <template
                v-for="(seg, idx) in textSegments(field.before, field.after).afterSegments"
                :key="idx"
              >
                <ins
                  v-if="seg.kind === 'added'"
                  class="diff-token--added"
                >{{ seg.text }}</ins>
                <span v-else>{{ seg.text }}</span>
              </template>
            </div>
            <div
              v-else
              class="diff-cell__text"
              :class="{ 'jg-money': field.kind === 'money' }"
            >
              {{ field.after }}
            </div>
          </div>
        </div>
      </div>
    </div>

    <div
      v-if="diff.milestoneDiffs?.length"
      class="jg-contract-diff__section"
    >
      <h3 class="jg-contract-diff__sub-title">
        付款里程碑对照
      </h3>
      <div class="milestone-diff-list">
        <div
          v-for="m in diff.milestoneDiffs"
          :key="m.stageName"
          class="diff-row"
          :class="{ 'diff-row--changed': m.status !== 'unchanged' }"
        >
          <div class="diff-row__label">
            <span>{{ m.stageName }}</span>
            <t-tag
              size="small"
              :theme="milestoneTag(m.status).theme"
              variant="light"
            >
              {{ milestoneTag(m.status).label }}
            </t-tag>
          </div>
          <div class="diff-row__columns">
            <div
              class="diff-cell"
              :class="{ 'diff-cell--removed': m.status === 'removed' || m.status === 'changed' }"
            >
              <span class="diff-cell__caption">旧版约定</span>
              <div
                v-if="m.status === 'changed' && m.beforeText && m.afterText"
                class="diff-cell__text"
              >
                <template
                  v-for="(seg, idx) in textSegments(m.beforeText, m.afterText).beforeSegments"
                  :key="idx"
                >
                  <del
                    v-if="seg.kind === 'removed'"
                    class="diff-token--removed"
                  >{{ seg.text }}</del>
                  <span v-else>{{ seg.text }}</span>
                </template>
              </div>
              <div
                v-else
                class="diff-cell__text"
              >
                {{ m.beforeText ?? "—（无此阶段）" }}
              </div>
            </div>
            <div
              class="diff-cell"
              :class="{ 'diff-cell--added': m.status === 'added' || m.status === 'changed' }"
            >
              <span class="diff-cell__caption">新版约定</span>
              <div
                v-if="m.status === 'changed' && m.beforeText && m.afterText"
                class="diff-cell__text"
              >
                <template
                  v-for="(seg, idx) in textSegments(m.beforeText, m.afterText).afterSegments"
                  :key="idx"
                >
                  <ins
                    v-if="seg.kind === 'added'"
                    class="diff-token--added"
                  >{{ seg.text }}</ins>
                  <span v-else>{{ seg.text }}</span>
                </template>
              </div>
              <div
                v-else
                class="diff-cell__text"
              >
                {{ m.afterText ?? "—（已移除）" }}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <div
      v-if="diff.signedChangeDiffs?.length"
      class="jg-contract-diff__section"
    >
      <h3 class="jg-contract-diff__sub-title">
        {{ diff.sourceKind === "signed_change" ? "已签变更摘要记录" : "已签线下补充协议变动记录" }}（共 {{ diff.signedChangeDiffs.length }} 份）
      </h3>
      <ul class="signed-change-diff-list">
        <li
          v-for="item in diff.signedChangeDiffs"
          :key="item.id"
          class="signed-change-diff-item"
        >
          <div class="signed-change-diff-item__head">
            <div class="signed-change-diff-item__title">
              <strong>第 {{ item.sequenceNo }} 次补充 · {{ item.summary }}</strong>
              <span
                v-if="formatChangeDate(item.createdAt)"
                class="signed-change-diff-item__date"
              >{{ formatChangeDate(item.createdAt) }}</span>
            </div>
            <div class="signed-change-diff-item__tags">
              <t-tag
                v-if="item.deltaPercent !== null && item.deltaPercent !== undefined"
                size="small"
                :theme="item.deltaPercent >= 0 ? 'warning' : 'success'"
                variant="light"
                class="jg-money"
              >
                {{ item.deltaPercent >= 0 ? `+${item.deltaPercent.toFixed(2)}%` : `${item.deltaPercent.toFixed(2)}%` }}
              </t-tag>
              <t-tag
                size="small"
                :theme="item.status === 'approved' ? 'success' : item.status === 'rejected' ? 'danger' : 'warning'"
                variant="light"
              >
                {{ item.statusLabel }}
              </t-tag>
            </div>
          </div>
          <div class="signed-change-diff-item__amounts jg-money">
            <del class="diff-token--removed">原金额：{{ item.beforeAmountYuan ? `¥${item.beforeAmountYuan}` : "—" }}</del>
            <span aria-hidden="true">→</span>
            <ins class="diff-token--added">变更后：{{ item.afterAmountYuan ? `¥${item.afterAmountYuan}` : "—" }}（增减 ¥{{ item.deltaAmountYuan }}）</ins>
          </div>
          <div
            v-if="item.beforePaymentAgreement || item.afterPaymentAgreement"
            class="diff-row__columns signed-change-diff-item__agreement"
          >
            <div class="diff-cell diff-cell--removed">
              <span class="diff-cell__caption">原付款约定</span>
              <div class="diff-cell__text">
                <template
                  v-for="(seg, idx) in textSegments(item.beforePaymentAgreement ?? '', item.afterPaymentAgreement ?? '').beforeSegments"
                  :key="idx"
                >
                  <del
                    v-if="seg.kind === 'removed'"
                    class="diff-token--removed"
                  >{{ seg.text }}</del>
                  <span v-else>{{ seg.text }}</span>
                </template>
                <span v-if="!item.beforePaymentAgreement">—</span>
              </div>
            </div>
            <div class="diff-cell diff-cell--added">
              <span class="diff-cell__caption">新付款约定</span>
              <div class="diff-cell__text">
                <template
                  v-for="(seg, idx) in textSegments(item.beforePaymentAgreement ?? '', item.afterPaymentAgreement ?? '').afterSegments"
                  :key="idx"
                >
                  <ins
                    v-if="seg.kind === 'added'"
                    class="diff-token--added"
                  >{{ seg.text }}</ins>
                  <span v-else>{{ seg.text }}</span>
                </template>
                <span v-if="!item.afterPaymentAgreement">—</span>
              </div>
            </div>
          </div>
        </li>
      </ul>
    </div>
  </section>
  <section
    v-else-if="loadFailed"
    class="jg-contract-diff jg-surface-panel"
    aria-label="合同版本与补充协议红绿对照加载失败"
    role="alert"
  >
    <header class="jg-contract-diff__header">
      <div class="jg-contract-diff__heading">
        <h2>合同版本变更对照</h2>
        <t-tag
          size="small"
          theme="warning"
          variant="light"
        >
          加载失败
        </t-tag>
      </div>
    </header>
    <div class="jg-contract-diff__error">
      <t-alert
        theme="warning"
        :message="errorMessage || '合同变更对照加载失败，暂无法核对版本差异，请重试。'"
      />
      <t-button
        size="small"
        variant="outline"
        @click="loadDiff"
      >
        重试
      </t-button>
    </div>
  </section>
</template>

<style scoped>
.jg-contract-diff {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  overflow: hidden;
  container-name: jg-contract-diff;
  container-type: inline-size;
}

.jg-contract-diff__header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm) var(--jg-space-md);
  padding: var(--jg-space-md) var(--jg-space-lg);
  background: var(--jg-color-bg-muted);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
}

.jg-contract-diff__heading {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.jg-contract-diff__heading h2 {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-section-title);
  font-weight: var(--jg-font-weight-semibold);
}

.jg-contract-diff__reason {
  margin: 0;
  padding: var(--jg-space-sm) var(--jg-space-lg);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
}

.jg-contract-diff__error {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md) var(--jg-space-lg);
}

.jg-contract-diff__error :deep(.t-alert) {
  flex: 1 1 280px;
  min-width: 0;
}

.jg-contract-diff__fields,
.milestone-diff-list {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
}

.diff-row {
  display: grid;
  grid-template-columns: minmax(140px, 180px) minmax(0, 1fr);
  gap: var(--jg-space-md);
  padding: var(--jg-space-md) var(--jg-space-lg);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
}

.diff-row:last-child {
  border-bottom: 0;
}

.diff-row__label {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--jg-space-xs);
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
}

.diff-row__columns {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-sm);
  min-width: 0;
}

.diff-cell {
  display: grid;
  gap: var(--jg-space-xs);
  padding: var(--jg-space-sm) var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-surface);
  min-width: 0;
}

.diff-cell--removed {
  background: var(--jg-color-bg-surface);
  border-color: var(--jg-color-border);
  border-inline-start: var(--jg-border-width-accent) solid var(--jg-color-danger);
}

.diff-cell--added {
  background: var(--jg-color-bg-surface);
  border-color: var(--jg-color-border);
  border-inline-start: var(--jg-border-width-accent) solid var(--jg-color-success);
}

.diff-cell__caption {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-mini);
}

.diff-cell__text {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  line-height: 1.5;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.diff-token--removed {
  padding-inline: 2px;
  border-radius: 2px;
  background: var(--jg-color-bg-danger-soft);
  color: var(--jg-color-danger);
  text-decoration: line-through;
}

.diff-token--added {
  padding-inline: 2px;
  border-radius: 2px;
  background: var(--jg-color-bg-success-soft);
  color: var(--jg-status-success-ink);
  font-weight: var(--jg-font-weight-semibold);
  text-decoration: none;
}

.jg-contract-diff__section {
  border-top: var(--jg-border-width-base) solid var(--jg-color-border);
}

.jg-contract-diff__sub-title {
  margin: 0;
  padding: var(--jg-space-sm) var(--jg-space-lg);
  background: var(--jg-color-bg-muted);
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
}

.signed-change-diff-list {
  list-style: none;
  margin: 0;
  padding: var(--jg-space-md) var(--jg-space-lg);
  display: grid;
  gap: var(--jg-space-sm);
}

.signed-change-diff-item {
  display: grid;
  gap: var(--jg-space-xs);
  padding: var(--jg-space-sm) var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
}

.signed-change-diff-item__head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  font-size: var(--jg-font-size-body);
}

.signed-change-diff-item__title,
.signed-change-diff-item__tags {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.signed-change-diff-item__date {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.signed-change-diff-item__amounts {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
  font-size: var(--jg-font-size-meta);
}

.signed-change-diff-item__agreement {
  margin-top: var(--jg-space-xs);
}

@container jg-contract-diff (max-width: 720px) {
  .diff-row {
    grid-template-columns: minmax(0, 1fr);
    gap: var(--jg-space-sm);
  }
  .diff-row__columns {
    grid-template-columns: minmax(0, 1fr);
  }
}

@container jg-page (max-width: 820px) {
  .diff-row {
    grid-template-columns: minmax(0, 1fr);
    gap: var(--jg-space-sm);
  }
  .diff-row__columns {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (max-width: 767px) {
  .diff-row {
    grid-template-columns: minmax(0, 1fr);
    gap: var(--jg-space-sm);
    padding: var(--jg-space-md);
  }
  .diff-row__columns {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
