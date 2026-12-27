<script setup lang="ts">
import { computed, getCurrentInstance, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { chinaDateOnly, type BusinessEntryDraftPayload, type BusinessEntrySceneDefinition } from "@jiangkong/shared-domain";
import { useCompactViewport } from "../../../composables/useCompactViewport";
import { vInputMode } from "../../../lib/input-mode";
import BusinessEntryGrid from "../../../components/BusinessEntryGrid.vue";
import JgMoneyInput from "../../../components/JgMoneyInput.vue";
import type { JgBusinessGridLiveEdit } from "../../../components/jg-business-grid.config";

export interface ExpenseClaimLineDraft extends Record<string, string> {
  expenseCategory: string;
  occurredOn: string;
  purpose: string;
  quantity: string;
  receiptCount: string;
  amountYuan: string;
  evidenceType: "invoice" | "receipt_or_other" | "none";
  noEvidenceReason: string;
  remark: string;
}

export interface DeletedExpenseClaimLineSnapshot {
  line: ExpenseClaimLineDraft;
  index: number;
  originalRowNumber: number;
  summary: string;
}

const LINE_DELETE_UNDO_MS = 6000;

const props = defineProps<{ definition: BusinessEntrySceneDefinition; modelValue: ExpenseClaimLineDraft[]; readonly?: boolean; amountDerivedFromLines?: boolean }>();
const emit = defineEmits<{
  "update:modelValue": [value: ExpenseClaimLineDraft[]];
  "live-edit": [edit: JgBusinessGridLiveEdit | null];
}>();
const entryGridRef = ref<{ commitActiveEdit?: () => Promise<void> } | null>(null);
const mobileCardsContainerRef = ref<HTMLElement | null>(null);
const isCompact = useCompactViewport();
const pendingDeletedLine = ref<DeletedExpenseClaimLineSnapshot | null>(null);
let undoTimer: ReturnType<typeof setTimeout> | undefined;
let nextLineKeySeq = 0;
const lineKeyMap = new WeakMap<ExpenseClaimLineDraft, string>();

function getLineKey(line: ExpenseClaimLineDraft): string {
  let key = lineKeyMap.get(line);
  if (!key) {
    key = `expense-line-${++nextLineKeySeq}`;
    lineKeyMap.set(line, key);
  }
  return key;
}

const definition = computed(() => ({ ...props.definition, fields: props.definition.fields.filter((field) => field.scope === "line") }));
const drafts = computed<BusinessEntryDraftPayload[]>({
  get: () => props.modelValue.map((line) => ({ sceneKey: definition.value.key, definitionVersion: definition.value.version, values: { ...line } })),
  set: (value) => replaceLines(value.map((draft) => Object.fromEntries(
    Object.entries(draft.values).map(([key, item]) => [key, String(item ?? "")])
  )))
});

function emptyLine(): ExpenseClaimLineDraft {
  return {
    expenseCategory: "",
    occurredOn: chinaDateOnly(new Date()),
    purpose: "",
    quantity: "",
    receiptCount: "1",
    amountYuan: "",
    evidenceType: "invoice",
    noEvidenceReason: "",
    remark: ""
  };
}

function updateLineField(index: number, field: keyof ExpenseClaimLineDraft, value: unknown) {
  const text = String(value ?? "");
  const next = props.modelValue.map((line, lineIndex) => {
    if (lineIndex !== index) return line;
    const updated: ExpenseClaimLineDraft = {
      ...line,
      [field]:
        field === "evidenceType"
          ? text === "none" || text === "receipt_or_other"
            ? text
            : "invoice"
          : text
    };
    lineKeyMap.set(updated, getLineKey(line));
    return updated;
  });
  emit("update:modelValue", next);
}

const evidenceTypeOptions = [
  { label: "发票", value: "invoice" },
  { label: "收据/其他凭证", value: "receipt_or_other" },
  { label: "暂无凭证（需填原因）", value: "none" }
];

async function scrollToAndFocusLine(targetIndex: number) {
  await nextTick();
  if (!isCompact.value) return;
  const container = mobileCardsContainerRef.value;
  if (!container || typeof container.querySelectorAll !== "function") return;
  const cards = container.querySelectorAll<HTMLElement>(".expense-claim-line-editor__card");
  const targetCard = cards[targetIndex] ?? cards[cards.length - 1];
  if (!targetCard) return;
  targetCard.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
  const focusTarget = targetCard.querySelector<HTMLElement>(
    "input:not([disabled]):not([readonly]), textarea:not([disabled]):not([readonly])"
  );
  focusTarget?.focus?.({ preventScroll: true });
}

function addLine() {
  const nextIndex = props.modelValue.length;
  emit("update:modelValue", [...props.modelValue, emptyLine()]);
  void scrollToAndFocusLine(nextIndex);
}

function formatDeletedLineSummary(line: ExpenseClaimLineDraft, index: number): string {
  const details: string[] = [];
  const category = line.expenseCategory.trim();
  const purpose = line.purpose.trim();
  const amount = line.amountYuan.trim();
  if (category) details.push(category);
  if (purpose) {
    details.push(purpose.length > 18 ? `${purpose.slice(0, 18)}…` : purpose);
  }
  if (amount) details.push(`${amount} 元`);
  const base = `已删除第 ${index + 1} 项费用明细`;
  return details.length > 0 ? `${base}（${details.join(" · ")}）` : base;
}

function clearUndoState() {
  if (undoTimer !== undefined) {
    clearTimeout(undoTimer);
    undoTimer = undefined;
  }
  pendingDeletedLine.value = null;
}

function removeLine(index: number) {
  if (props.readonly || props.modelValue.length <= 1) return;
  const target = props.modelValue[index];
  if (!target) return;
  clearUndoState();
  const snapshot: ExpenseClaimLineDraft = { ...target };
  lineKeyMap.set(snapshot, getLineKey(target));
  pendingDeletedLine.value = {
    line: snapshot,
    index,
    originalRowNumber: index + 1,
    summary: formatDeletedLineSummary(snapshot, index)
  };
  undoTimer = setTimeout(() => {
    undoTimer = undefined;
    pendingDeletedLine.value = null;
  }, LINE_DELETE_UNDO_MS);
  emit("update:modelValue", props.modelValue.filter((_line, lineIndex) => lineIndex !== index));
}

function undoRemoveLine() {
  const pending = pendingDeletedLine.value;
  if (!pending || props.readonly) return;
  const insertAt = Math.max(0, Math.min(pending.index, props.modelValue.length));
  const restoredLine: ExpenseClaimLineDraft = { ...pending.line };
  lineKeyMap.set(restoredLine, getLineKey(pending.line));
  const next = [
    ...props.modelValue.slice(0, insertAt),
    restoredLine,
    ...props.modelValue.slice(insertAt)
  ];
  clearUndoState();
  emit("update:modelValue", next);
  void scrollToAndFocusLine(insertAt);
}

watch(
  () => props.readonly,
  (isReadonly) => {
    if (isReadonly) clearUndoState();
  }
);

if (getCurrentInstance()) {
  onBeforeUnmount(() => {
    clearUndoState();
  });
}

function replaceLines(value: Record<string, string>[]) {
  emit("update:modelValue", value.map((line, index) => {
    const nextLine: ExpenseClaimLineDraft = {
      expenseCategory: line.expenseCategory ?? "",
      occurredOn: line.occurredOn ?? "",
      purpose: line.purpose ?? "",
      quantity: line.quantity ?? "",
      receiptCount: line.receiptCount ?? "0",
      amountYuan: line.amountYuan ?? "",
      evidenceType: line.evidenceType === "none" || line.evidenceType === "receipt_or_other" ? line.evidenceType : "invoice",
      noEvidenceReason: line.noEvidenceReason ?? "",
      remark: line.remark ?? ""
    };
    const prev = value.length === props.modelValue.length ? props.modelValue[index] : undefined;
    if (prev) {
      lineKeyMap.set(nextLine, getLineKey(prev));
    }
    return nextLine;
  }));
}

async function commitActiveEdit() {
  await entryGridRef.value?.commitActiveEdit?.();
}

defineExpose({
  emptyLine,
  commitActiveEdit,
  scrollToAndFocusLine,
  pendingDeletedLine,
  removeLine,
  undoRemoveLine,
  clearUndoState
});
</script>

<template>
  <section class="expense-claim-line-editor">
    <header>
      <div>
        <h3>费用明细</h3>
        <p>
          {{ amountDerivedFromLines
            ? "每行金额最多四位小数，申请金额由费用明细加总。"
            : "每行金额最多四位小数；保存时系统校验费用明细合计与申请金额完全一致。" }}
        </p>
      </div>
      <t-button
        v-if="!readonly"
        size="small"
        variant="outline"
        @click="addLine"
      >
        添加费用行
      </t-button>
    </header>
    <div
      v-if="pendingDeletedLine && !readonly"
      class="expense-claim-line-editor__undo-bar"
      role="status"
      aria-live="polite"
    >
      <span class="expense-claim-line-editor__undo-text">
        {{ pendingDeletedLine.summary }}
      </span>
      <div class="expense-claim-line-editor__undo-actions">
        <t-button
          size="small"
          theme="primary"
          variant="outline"
          @click="undoRemoveLine"
        >
          撤销删除
        </t-button>
        <t-button
          size="small"
          theme="default"
          variant="text"
          aria-label="关闭撤销提示"
          @click="clearUndoState"
        >
          知道了
        </t-button>
      </div>
    </div>
    <div class="expense-claim-line-editor__desktop">
      <BusinessEntryGrid
        ref="entryGridRef"
        v-model="drafts"
        :definition="definition"
        :readonly="readonly"
        @live-edit="emit('live-edit', $event)"
      />
    </div>
    <div
      ref="mobileCardsContainerRef"
      class="expense-claim-line-editor__mobile"
      aria-label="移动端费用明细卡片"
    >
      <article
        v-for="(line, index) in modelValue"
        :key="getLineKey(line)"
        class="expense-claim-line-editor__card"
      >
        <div class="expense-claim-line-editor__card-head">
          <strong>第 {{ index + 1 }} 项费用</strong>
          <t-button
            v-if="!readonly && modelValue.length > 1"
            size="small"
            theme="danger"
            variant="text"
            @click="removeLine(index)"
          >
            删除
          </t-button>
        </div>
        <div class="expense-claim-line-editor__card-grid">
          <label class="expense-claim-line-editor__field">
            <span>费用类别 *</span>
            <t-input
              :value="line.expenseCategory"
              :readonly="readonly"
              placeholder="如：差旅费 / 交通费 / 餐费"
              @change="updateLineField(index, 'expenseCategory', $event)"
            />
          </label>
          <label class="expense-claim-line-editor__field">
            <span>金额（元）*</span>
            <JgMoneyInput
              :model-value="line.amountYuan"
              unit="yuan"
              :max-decimals="4"
              required
              :readonly="readonly"
              placeholder="如 128.50"
              @update:model-value="updateLineField(index, 'amountYuan', $event)"
            />
          </label>
          <label class="expense-claim-line-editor__field">
            <span>用途说明 *</span>
            <t-input
              :value="line.purpose"
              :readonly="readonly"
              placeholder="简要说明这笔钱花在何处"
              @change="updateLineField(index, 'purpose', $event)"
            />
          </label>
          <label class="expense-claim-line-editor__field">
            <span>发生日期 *</span>
            <t-date-picker
              :value="line.occurredOn"
              :disabled="readonly"
              value-type="YYYY-MM-DD"
              format="YYYY-MM-DD"
              :allow-input="!isCompact"
              placeholder="选择或输入发生日期"
              @change="updateLineField(index, 'occurredOn', $event)"
            />
          </label>
        </div>
        <details class="expense-claim-line-editor__optional">
          <summary>更多选填（凭证类型、单据张数、数量、备注）</summary>
          <div class="expense-claim-line-editor__card-grid">
            <label class="expense-claim-line-editor__field">
              <span>凭证类型</span>
              <t-select
                :value="line.evidenceType"
                :disabled="readonly"
                :options="evidenceTypeOptions"
                @change="updateLineField(index, 'evidenceType', $event)"
              />
            </label>
            <label class="expense-claim-line-editor__field">
              <span>单据张数</span>
              <t-input
                v-input-mode="'numeric'"
                :value="line.receiptCount"
                :readonly="readonly"
                placeholder="默认 1"
                @change="updateLineField(index, 'receiptCount', $event)"
              />
            </label>
            <label
              v-if="line.evidenceType === 'none'"
              class="expense-claim-line-editor__field"
            >
              <span>无凭证原因 *</span>
              <t-input
                :value="line.noEvidenceReason"
                :readonly="readonly"
                placeholder="请说明为何没有发票或收据"
                @change="updateLineField(index, 'noEvidenceReason', $event)"
              />
            </label>
            <label class="expense-claim-line-editor__field">
              <span>数量（选填）</span>
              <t-input
                v-input-mode="'decimal'"
                :value="line.quantity"
                :readonly="readonly"
                placeholder="可留空"
                @change="updateLineField(index, 'quantity', $event)"
              />
            </label>
            <label class="expense-claim-line-editor__field">
              <span>备注（选填）</span>
              <t-input
                :value="line.remark"
                :readonly="readonly"
                placeholder="选填说明"
                @change="updateLineField(index, 'remark', $event)"
              />
            </label>
          </div>
        </details>
      </article>
    </div>
    <div
      v-if="!readonly && modelValue.length > 1"
      class="expense-claim-line-editor__actions expense-claim-line-editor__desktop"
      aria-label="费用行操作"
    >
      <t-button
        v-for="(_line, index) in modelValue"
        :key="index"
        size="small"
        theme="danger"
        variant="text"
        @click="removeLine(index)"
      >
        删除第 {{ index + 1 }} 行
      </t-button>
    </div>
  </section>
</template>

<style scoped>
.expense-claim-line-editor { display: grid; gap: var(--jg-space-md); min-width: 0; }
.expense-claim-line-editor > header { display: flex; flex-wrap: wrap; gap: var(--jg-space-md); align-items: flex-end; justify-content: space-between; }
.expense-claim-line-editor h3, .expense-claim-line-editor p { margin: 0; }
.expense-claim-line-editor h3 { color: var(--jg-color-text-primary); font-size: var(--jg-font-size-section-title); }
.expense-claim-line-editor p { margin-top: var(--jg-space-xs); color: var(--jg-color-text-tertiary); font-size: var(--jg-font-size-meta); }
.expense-claim-line-editor__actions { display: flex; flex-wrap: wrap; gap: var(--jg-space-sm); }
.expense-claim-line-editor__mobile { display: none; gap: var(--jg-space-md); }
.expense-claim-line-editor__card {
  display: grid;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-muted);
}
.expense-claim-line-editor__card-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
}
.expense-claim-line-editor__card-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
}
.expense-claim-line-editor__field {
  display: grid;
  gap: var(--jg-space-xs);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}
.expense-claim-line-editor__optional {
  border-top: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
  padding-top: var(--jg-space-xs);
}
.expense-claim-line-editor__optional summary {
  cursor: pointer;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  margin-bottom: var(--jg-space-xs);
}
.expense-claim-line-editor__undo-bar {
  position: sticky;
  top: var(--jg-space-xs);
  z-index: 20;
  isolation: isolate;
  overflow: hidden;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-sm) var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-warning);
  border-left-width: var(--jg-space-xs);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-surface);
  box-shadow: var(--jg-shadow-card);
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-compact);
}
.expense-claim-line-editor__undo-bar::before {
  content: "";
  position: absolute;
  inset: 0;
  z-index: -1;
  background: var(--jg-color-bg-warning-soft);
  opacity: 0.72;
  pointer-events: none;
}
.expense-claim-line-editor__undo-text {
  flex: 1 1 0%;
  min-width: 0;
  overflow-wrap: anywhere;
}
.expense-claim-line-editor__undo-actions {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: var(--jg-space-xs);
}
@media (max-width: 767px) {
  .expense-claim-line-editor > header { flex-direction: column; align-items: stretch; }
  .expense-claim-line-editor__desktop { display: none; }
  .expense-claim-line-editor__mobile { display: grid; }
  .expense-claim-line-editor__undo-bar {
    flex-direction: column;
    align-items: stretch;
  }
  .expense-claim-line-editor__undo-text {
    flex: none;
    width: 100%;
  }
  .expense-claim-line-editor__undo-actions {
    width: 100%;
    justify-content: flex-end;
  }
  .expense-claim-line-editor__undo-bar :deep(.t-button) { min-height: 44px; }
}
</style>
