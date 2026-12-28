<script setup lang="ts">
import type { BusinessEntryFieldDefinition } from "@jiangkong/shared-domain";
import type { SpotProcurementDetailReadModel } from "../../../api/spot-procurement.api";
import { formatBusinessEntryReadonlyValue } from "../../../lib/business-entry-adapters";
import { formatBeijingDateTime } from "../../../lib/date-display";
import JgBusinessHelp from "../../../components/JgBusinessHelp.vue";

type Snapshot = SpotProcurementDetailReadModel["entrySnapshots"][number];

const props = defineProps<{
  snapshots: Snapshot[];
  isDraft?: boolean;
}>();

function displayValue(field: BusinessEntryFieldDefinition, values: Record<string, unknown>) {
  return formatBusinessEntryReadonlyValue(field, values[field.key]);
}
</script>

<template>
  <section
    v-if="props.snapshots.length || props.isDraft"
    class="spot-entry-history"
    aria-label="采购申请提交记录"
  >
    <h3>
      历史提交记录
      <JgBusinessHelp
        v-if="props.snapshots.length"
        title="历史提交记录说明"
        text="以下内容来自提交时留存的资料快照（不可改），不随当前规则变化。"
      />
    </h3>
    <p v-if="!props.snapshots.length">
      当前尚处于草稿阶段，提交审批后会自动留存不可改的提交记录快照。
    </p>
    <article
      v-for="snapshot in snapshots"
      :key="`${snapshot.sceneKey}-${snapshot.versionNo}-${snapshot.lineNumber ?? 'header'}-${snapshot.revision}`"
    >
      <h4>V{{ snapshot.versionNo }} {{ snapshot.lineNumber === null ? "申请表头" : `材料明细第 ${snapshot.lineNumber} 行` }}</h4>
      <p>提交时间：{{ formatBeijingDateTime(snapshot.frozenAt, { seconds: true }) }}</p>
      <dl>
        <div
          v-for="field in snapshot.definitionSnapshot.fields"
          :key="field.key"
        >
          <dt>{{ field.label }}</dt><dd>{{ displayValue(field, snapshot.valuesSnapshot) }}</dd>
        </div>
      </dl>
    </article>
  </section>
</template>

<style scoped>
.spot-entry-history { display: grid; gap: var(--jg-space-md); min-width: 0; }
.spot-entry-history h3, .spot-entry-history h4, .spot-entry-history p { margin: 0; }
.spot-entry-history article { padding: var(--jg-space-md); border: 1px solid var(--jg-color-border); border-radius: var(--jg-radius-panel); }
.spot-entry-history dl { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--jg-space-md); }
.spot-entry-history dl div { min-width: 0; overflow-wrap: anywhere; }
.spot-entry-history dt { color: var(--jg-color-text-tertiary); }
.spot-entry-history dd { margin: var(--jg-space-xs) 0 0; }
@media (max-width: 767px) { .spot-entry-history dl { grid-template-columns: minmax(0, 1fr); } }
</style>
