<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import {
  PERSONAL_TABLE_MAX_COLUMN_WIDTH,
  PERSONAL_TABLE_MIN_COLUMN_WIDTH
} from "../app/personal-table-preferences";
import { useFocusTrap } from "../lib/use-focus-trap";
import {
  moveVisibleColumnInOrder,
  type JgLedgerColumnSettingOption
} from "./jg-ledger-table.config";

export type LedgerColumnSettingOption = JgLedgerColumnSettingOption;

const props = withDefaults(
  defineProps<{
    columns: LedgerColumnSettingOption[];
    visibleColumnKeys: string[];
    columnOrder: string[];
    columnWidths: Record<string, number>;
    triggerMode?: "inline" | "popover";
    triggerLabel?: string;
    triggerVariant?: "text" | "outline" | "base" | "dashed";
    triggerSize?: "small" | "medium" | "large";
    showReset?: boolean;
    resetLabel?: string;
  }>(),
  {
    triggerMode: "inline",
    triggerLabel: "列设置",
    triggerVariant: "outline",
    triggerSize: "small",
    showReset: undefined,
    resetLabel: "恢复默认"
  }
);

const emit = defineEmits<{
  (event: "update:visibleColumnKeys", value: string[]): void;
  (event: "update:columnOrder", value: string[]): void;
  (event: "update:columnWidths", value: Record<string, number>): void;
  (event: "reset"): void;
}>();

const popupVisible = ref(false);
const focusTrapActive = ref(false);
let restoreFocusOnNextClose = false;
const triggerRef = ref<{ $el?: HTMLElement } | null>(null);
const popoverPanelRef = ref<HTMLElement | null>(null);
const triggerEl = computed(() => triggerRef.value?.$el ?? null);
const popoverPopperOptions = {
  modifiers: [
    {
      name: "preventOverflow",
      options: {
        boundary: "viewport",
        altAxis: true,
        padding: { top: 64, right: 16, bottom: 16, left: 16 }
      }
    },
    {
      name: "flip",
      enabled: true,
      options: {
        boundary: "viewport",
        padding: { top: 64, right: 16, bottom: 16, left: 16 },
        fallbackPlacements: ["top-end", "bottom-start", "top-start"]
      }
    }
  ]
};

function closePopup() {
  restoreFocusOnNextClose = true;
  popupVisible.value = false;
}

const focusTrap = useFocusTrap({
  active: focusTrapActive,
  containerRef: popoverPanelRef,
  onEscape: closePopup
});

watch(
  popupVisible,
  (open, wasOpen) => {
    if (open) {
      restoreFocusOnNextClose = false;
      focusTrapActive.value = true;
      return;
    }
    if (!wasOpen) return;
    const shouldRestore = restoreFocusOnNextClose;
    restoreFocusOnNextClose = false;
    focusTrap.deactivate(false);
    focusTrapActive.value = false;
    if (shouldRestore) {
      void nextTick(() => {
        if (!popupVisible.value && triggerEl.value?.isConnected) {
          triggerEl.value.focus({ preventScroll: true });
        }
      });
    }
  },
  { flush: "sync" }
);

const effectiveShowReset = computed(() =>
  props.showReset !== undefined ? props.showReset : props.triggerMode === "popover"
);

function isColumnVisible(column: LedgerColumnSettingOption): boolean {
  return Boolean(column.required) || props.visibleColumnKeys.includes(column.key);
}

const normalizedOrder = computed(() => {
  const knownKeys = new Set(props.columns.map((column) => column.key));
  const seen = new Set<string>();
  const ordered: string[] = [];

  for (const key of props.columnOrder) {
    if (!knownKeys.has(key) || seen.has(key)) continue;
    seen.add(key);
    ordered.push(key);
  }
  for (const column of props.columns) {
    if (!seen.has(column.key)) {
      seen.add(column.key);
      ordered.push(column.key);
    }
  }
  return ordered;
});

const orderedVisibleColumns = computed(() => {
  const byKey = new Map(props.columns.map((column) => [column.key, column]));
  return normalizedOrder.value
    .map((key) => byKey.get(key))
    .filter((column): column is LedgerColumnSettingOption => Boolean(column))
    .filter((column) => isColumnVisible(column));
});

function toggle(key: string, checked: boolean) {
  const required = props.columns.find((column) => column.key === key)?.required;
  if (required) return;
  if (checked) {
    if (props.visibleColumnKeys.includes(key)) return;
    emit("update:visibleColumnKeys", [...props.visibleColumnKeys, key]);
    return;
  }
  const nextKeys = props.visibleColumnKeys.filter((item) => item !== key);
  const requiredKeys = props.columns
    .filter((column) => column.required)
    .map((column) => column.key);
  const merged = Array.from(new Set([...nextKeys, ...requiredKeys]));
  emit("update:visibleColumnKeys", merged);
}

function move(key: string, direction: -1 | 1) {
  const visibleKeys = orderedVisibleColumns.value.map((column) => column.key);
  const nextOrder = moveVisibleColumnInOrder(normalizedOrder.value, visibleKeys, key, direction);
  const unchanged =
    nextOrder.length === normalizedOrder.value.length &&
    nextOrder.every((item, index) => item === normalizedOrder.value[index]);
  if (unchanged) return;
  emit("update:columnOrder", nextOrder);
}

function setWidth(key: string, value: string | number | undefined) {
  if (value === "" || value === undefined || value === null) {
    if (!(key in props.columnWidths)) return;
    const nextWidths = { ...props.columnWidths };
    delete nextWidths[key];
    emit("update:columnWidths", nextWidths);
    return;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return;
  emit("update:columnWidths", {
    ...props.columnWidths,
    [key]: Math.min(
      PERSONAL_TABLE_MAX_COLUMN_WIDTH,
      Math.max(PERSONAL_TABLE_MIN_COLUMN_WIDTH, Math.round(parsed))
    )
  });
}

function handleReset() {
  emit("reset");
}

function formatFixedHint(fixed?: "left" | "right"): string {
  if (fixed === "left") return "（固定左侧）";
  if (fixed === "right") return "（固定右侧）";
  return "";
}

function widthPlaceholder(column: LedgerColumnSettingOption): string {
  return column.defaultWidth ? String(column.defaultWidth) : "默认";
}
</script>

<template>
  <t-popup
    v-if="triggerMode === 'popover'"
    v-model:visible="popupVisible"
    trigger="click"
    placement="bottom-right"
    attach="body"
    :z-index="2550"
    :overlay-inner-style="{ padding: 0 }"
    :popper-options="popoverPopperOptions"
    destroy-on-close
  >
    <t-button
      ref="triggerRef"
      :variant="triggerVariant"
      :size="triggerSize"
      class="ledger-column-settings__trigger"
      :aria-expanded="popupVisible"
      aria-haspopup="dialog"
    >
      {{ triggerLabel }}
    </t-button>
    <template #content>
      <section
        ref="popoverPanelRef"
        class="ledger-column-settings ledger-column-settings--popover"
        role="dialog"
        aria-label="个人列视图设置"
        tabindex="-1"
        @keydown.esc="closePopup"
      >
        <header class="ledger-column-settings__header">
          <div class="ledger-column-settings__heading">
            <strong>个人列视图</strong>
            <span>只保存在本机；不改变数据含义、权限或他人设置。</span>
          </div>
          <div class="ledger-column-settings__header-actions">
            <t-button
              v-if="effectiveShowReset"
              size="small"
              variant="text"
              @click="handleReset"
            >
              {{ resetLabel }}
            </t-button>
            <t-button
              size="small"
              variant="text"
              aria-label="关闭列设置"
              @click="closePopup"
            >
              关闭
            </t-button>
          </div>
        </header>
        <div class="ledger-column-settings__visible">
          <t-checkbox
            v-for="column in columns"
            :key="column.key"
            :checked="isColumnVisible(column)"
            :disabled="Boolean(column.required)"
            @change="toggle(column.key, Boolean($event))"
          >
            {{ column.label }}{{ column.required ? "（必要）" : "" }}
          </t-checkbox>
        </div>
        <ol class="ledger-column-settings__order">
          <li
            v-for="(column, index) in orderedVisibleColumns"
            :key="column.key"
          >
            <span class="ledger-column-settings__col-label">
              {{ column.label }}<em
                v-if="column.fixed"
                class="ledger-column-settings__fixed-hint"
              >{{ formatFixedHint(column.fixed) }}</em>
            </span>
            <t-button
              size="small"
              variant="text"
              :disabled="index === 0"
              @click="move(column.key, -1)"
            >
              上移
            </t-button>
            <t-button
              size="small"
              variant="text"
              :disabled="index === orderedVisibleColumns.length - 1"
              @click="move(column.key, 1)"
            >
              下移
            </t-button>
            <t-input-number
              :value="columnWidths[column.key]"
              :placeholder="widthPlaceholder(column)"
              :min="PERSONAL_TABLE_MIN_COLUMN_WIDTH"
              :max="PERSONAL_TABLE_MAX_COLUMN_WIDTH"
              :step="10"
              size="small"
              theme="normal"
              aria-label="列宽"
              @change="setWidth(column.key, $event)"
            />
            <span class="ledger-column-settings__unit">像素</span>
          </li>
        </ol>
      </section>
    </template>
  </t-popup>

  <section
    v-else
    class="ledger-column-settings"
    aria-label="个人列视图设置"
  >
    <header class="ledger-column-settings__header">
      <div class="ledger-column-settings__heading">
        <strong>个人列视图</strong>
        <span>只保存在本机；不改变数据含义、权限或他人设置。</span>
      </div>
      <t-button
        v-if="effectiveShowReset"
        size="small"
        variant="text"
        @click="handleReset"
      >
        {{ resetLabel }}
      </t-button>
    </header>
    <div class="ledger-column-settings__visible">
      <t-checkbox
        v-for="column in columns"
        :key="column.key"
        :checked="isColumnVisible(column)"
        :disabled="Boolean(column.required)"
        @change="toggle(column.key, Boolean($event))"
      >
        {{ column.label }}{{ column.required ? "（必要）" : "" }}
      </t-checkbox>
    </div>
    <ol class="ledger-column-settings__order">
      <li
        v-for="(column, index) in orderedVisibleColumns"
        :key="column.key"
      >
        <span class="ledger-column-settings__col-label">
          {{ column.label }}<em
            v-if="column.fixed"
            class="ledger-column-settings__fixed-hint"
          >{{ formatFixedHint(column.fixed) }}</em>
        </span>
        <t-button
          size="small"
          variant="text"
          :disabled="index === 0"
          @click="move(column.key, -1)"
        >
          上移
        </t-button>
        <t-button
          size="small"
          variant="text"
          :disabled="index === orderedVisibleColumns.length - 1"
          @click="move(column.key, 1)"
        >
          下移
        </t-button>
        <t-input-number
          :value="columnWidths[column.key]"
          :placeholder="widthPlaceholder(column)"
          :min="PERSONAL_TABLE_MIN_COLUMN_WIDTH"
          :max="PERSONAL_TABLE_MAX_COLUMN_WIDTH"
          :step="10"
          size="small"
          theme="normal"
          aria-label="列宽"
          @change="setWidth(column.key, $event)"
        />
        <span class="ledger-column-settings__unit">像素</span>
      </li>
    </ol>
  </section>
</template>

<style scoped>
.ledger-column-settings {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
  padding: var(--jg-space-sm) 0;
  border-top: var(--jg-border-width-base) solid var(--jg-color-border);
}

.ledger-column-settings--popover {
  width: min(var(--jg-table-column-popup-width), calc(100dvw - var(--jg-space-xxl)));
  max-height: min(
    62dvh,
    calc(var(--jg-visible-height, 100dvh) - var(--jg-layout-header-height) - var(--jg-space-xxl)),
    420px
  );
  overflow-y: auto;
  overscroll-behavior: contain;
  -webkit-overflow-scrolling: touch;
  padding: var(--jg-space-sm) var(--jg-space-md);
  border-radius: var(--jg-radius-overlay);
  background: var(--jg-color-bg-surface);
  box-shadow: var(--jg-shadow-popover);
  border-top: 0;
}

.ledger-column-settings__header-actions {
  display: inline-flex;
  align-items: center;
  gap: var(--jg-space-xs);
  flex: 0 0 auto;
}

.ledger-column-settings__header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
}

.ledger-column-settings__heading {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
  align-items: baseline;
  min-width: 0;
}

.ledger-column-settings__heading span,
.ledger-column-settings__unit,
.ledger-column-settings__fixed-hint {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  font-style: normal;
}

.ledger-column-settings__visible {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-xs) var(--jg-space-lg);
}

.ledger-column-settings__order {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-xs);
  margin: 0;
  padding: 0;
  list-style: none;
}

.ledger-column-settings__order li {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
  align-items: center;
  min-width: 0;
}

.ledger-column-settings__col-label {
  min-width: 120px;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

@media (max-width: 767px) {
  .ledger-column-settings--popover {
    width: min(var(--jg-table-column-popup-width), calc(100dvw - var(--jg-space-lg)));
    padding: var(--jg-space-md) var(--jg-space-md) max(var(--jg-space-md), env(safe-area-inset-bottom));
  }

  .ledger-column-settings__header-actions :deep(.t-button),
  .ledger-column-settings__order :deep(.t-button) {
    min-width: 44px;
    min-height: 44px;
  }

  .ledger-column-settings__visible {
    gap: var(--jg-space-sm) var(--jg-space-md);
  }

  .ledger-column-settings__order li {
    gap: var(--jg-space-xs) var(--jg-space-sm);
    padding-block: var(--jg-space-xs);
    border-bottom: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
  }

  .ledger-column-settings__order li:last-child {
    border-bottom: 0;
  }

  .ledger-column-settings__col-label {
    flex: 1 0 100%;
    min-width: 0;
    color: var(--jg-color-text-primary);
    font-weight: var(--jg-font-weight-medium);
  }

  .ledger-column-settings__order :deep(.t-input-number) {
    width: 96px;
  }
}
</style>
