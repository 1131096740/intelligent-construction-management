<script lang="ts">
export type JgAccountingRowEmphasis = "normal" | "subtotal" | "total";

export interface JgAccountingTableItem {
  label: string;
  value: string;
  helpTerm?: string;
  group?: string;
  emphasis?: JgAccountingRowEmphasis;
}
</script>

<script setup lang="ts">
import JgBusinessHelp from "./JgBusinessHelp.vue";

defineOptions({
  name: "JgAccountingTable"
});

const props = withDefaults(
  defineProps<{
    title: string;
    helpTerm?: string;
    items: readonly JgAccountingTableItem[];
    hiddenZeroCount?: number;
  }>(),
  {
    helpTerm: undefined,
    hiddenZeroCount: 0
  }
);

const EMPTY_VALUE_TOKENS = new Set(["", "-", "—", "暂无数据"]);

function isEmptyValue(value: string | null | undefined): boolean {
  const trimmed = typeof value === "string" ? value.trim() : "";
  return EMPTY_VALUE_TOKENS.has(trimmed);
}

function isGroupStart(index: number): boolean {
  if (index <= 0) return false;
  const currentGroup = props.items[index]?.group?.trim();
  const prevGroup = props.items[index - 1]?.group?.trim();
  return Boolean(currentGroup && prevGroup && currentGroup !== prevGroup);
}

function rowClasses(item: JgAccountingTableItem, index: number): string[] {
  const classes: string[] = [];
  if (isGroupStart(index)) {
    classes.push("jg-accounting-table__row--group-start");
  }
  if (item.emphasis === "subtotal") {
    classes.push("jg-accounting-table__row--subtotal");
  } else if (item.emphasis === "total") {
    classes.push("jg-accounting-table__row--total");
  }
  return classes;
}
</script>

<template>
  <section class="jg-accounting-table">
    <header class="jg-accounting-table__header">
      <h2 class="jg-accounting-table__title">
        <span>{{ title }}</span>
        <JgBusinessHelp
          v-if="helpTerm"
          :term="helpTerm"
        />
      </h2>
    </header>

    <dl
      v-if="items.length"
      class="jg-accounting-table__list"
    >
      <div
        v-for="(item, index) in items"
        :key="`${index}-${item.label}`"
        class="jg-accounting-table__row"
        :class="rowClasses(item, index)"
        :data-emphasis="item.emphasis ?? 'normal'"
        :data-group="item.group || undefined"
      >
        <dt class="jg-accounting-table__label">
          <span>{{ item.label }}</span>
          <JgBusinessHelp
            v-if="item.helpTerm"
            :term="item.helpTerm"
          />
        </dt>
        <dd
          v-if="isEmptyValue(item.value)"
          class="jg-accounting-table__value jg-accounting-table__value--empty jg-money"
          title="暂无数据"
        >
          —
        </dd>
        <dd
          v-else
          class="jg-accounting-table__value jg-money"
        >
          {{ item.value }}
        </dd>
      </div>
    </dl>

    <p
      v-else-if="hiddenZeroCount > 0"
      class="jg-accounting-table__zero-note"
    >
      本区块 {{ hiddenZeroCount }} 项明细当前均为 ¥0.00
    </p>

    <div
      v-if="$slots.footer"
      class="jg-accounting-table__footer"
    >
      <slot name="footer" />
    </div>
  </section>
</template>

<style scoped>
.jg-accounting-table {
  display: grid;
  align-content: start;
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
  padding: var(--jg-space-md) var(--jg-space-lg);
  background: var(--jg-color-bg-surface);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
}

.jg-accounting-table__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
}

.jg-accounting-table__title {
  display: inline-flex;
  align-items: center;
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-section-title);
  font-weight: var(--jg-font-weight-semibold);
  line-height: var(--jg-line-height-title);
}

.jg-accounting-table__list {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 0;
  width: 100%;
  max-width: 580px;
  margin: var(--jg-space-md) 0 0;
  padding: 0;
}

.jg-accounting-table__row {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--jg-space-xs) var(--jg-space-md);
  min-width: 0;
  overflow-wrap: anywhere;
}

.jg-accounting-table__row + .jg-accounting-table__row {
  margin-top: var(--jg-space-sm);
}

.jg-accounting-table__row + .jg-accounting-table__row--group-start {
  margin-top: var(--jg-space-md-plus);
}

.jg-accounting-table__row--subtotal {
  padding-top: var(--jg-space-sm);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border);
}

.jg-accounting-table__row--total {
  padding-top: var(--jg-space-sm);
  padding-bottom: var(--jg-space-xs);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border);
  border-bottom: 3px double var(--jg-color-border-strong);
}

.jg-accounting-table__label {
  display: inline-flex;
  align-items: center;
  min-width: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-compact);
  line-height: var(--jg-line-height-compact);
}

.jg-accounting-table__row--subtotal .jg-accounting-table__label,
.jg-accounting-table__row--total .jg-accounting-table__label {
  color: var(--jg-color-text-primary);
  font-weight: var(--jg-font-weight-medium);
}

.jg-accounting-table__value {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold);
  line-height: var(--jg-line-height-compact);
  text-align: right;
  font-variant-numeric: tabular-nums lining-nums;
}

.jg-accounting-table__row--total .jg-accounting-table__value {
  font-weight: var(--jg-font-weight-bold);
}

.jg-accounting-table__value--empty {
  color: var(--jg-color-text-tertiary);
  font-weight: var(--jg-font-weight-regular);
}

.jg-accounting-table__zero-note {
  margin: var(--jg-space-md) 0 0;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-body);
}

.jg-accounting-table__footer {
  margin-top: var(--jg-space-md);
}

@container jg-page (max-width: 620px) {
  .jg-accounting-table {
    padding: var(--jg-space-md);
  }

  .jg-accounting-table__row {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
  }

  .jg-accounting-table__value {
    text-align: left;
  }
}

@media (max-width: 767px) {
  .jg-accounting-table {
    padding: var(--jg-space-md);
  }

  .jg-accounting-table__row {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
  }

  .jg-accounting-table__value {
    text-align: left;
  }
}
</style>
