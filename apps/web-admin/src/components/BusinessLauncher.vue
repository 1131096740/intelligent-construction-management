<script setup lang="ts">
import { computed } from "vue";
import { useAuthStore } from "../auth/auth.store";
import { visibleBusinessTasks } from "../app/business-navigation";
import { visibleAdminNavigationGroups } from "../routes/route-records";
import JgBusinessRecordLink from "./JgBusinessRecordLink.vue";
import JgNavIcon, { type JgNavIconName } from "./JgNavIcon.vue";

const auth = useAuthStore();
const tasks = computed(() =>
  visibleBusinessTasks(
    visibleAdminNavigationGroups(auth.user?.roleKeys, auth.user?.globalRoleKeys),
    auth.user?.roleKeys,
    auth.user?.globalRoleKeys
  )
);

function taskIcon(path: string): JgNavIconName {
  if (path === "/零星采购工作台" || path === "/综合采购申请") return "procurement";
  if (path === "/付款工作台" || path === "/其他项目付款") return "payment";
  if (path === "/费用与报销工作台" || path === "/历史费用核实入账") return "expense";
  if (path === "/合同工作台") return "contract";
  if (path === "/结算工作台") return "settlement";
  if (path === "/资金账户" || path === "/资金账户/内部银行总表" || path === "/统一资金办理工作台") return "fund";
  if (path === "/财务报表中心" || path === "/资金流水" || path === "/清分工作台") return "flow";
  if (path === "/公司互转台账" || path === "/借款总台账") return "transfer";
  if (path === "/项目经营") return "project";
  return "ledger";
}
</script>

<template>
  <section
    v-if="tasks.length"
    class="business-launcher jg-surface-panel"
    aria-labelledby="business-launcher-title"
  >
    <header class="jg-panel-header">
      <h2 id="business-launcher-title">
        业务入口
      </h2>
    </header>
    <div class="business-launcher__grid">
      <JgBusinessRecordLink
        v-for="task in tasks"
        :key="task.path"
        :to="task.path"
        appearance="block"
        class="business-launcher__entry"
      >
        <span class="business-launcher__body">
          <span class="business-launcher__title">
            <JgNavIcon class="business-launcher__icon" :name="taskIcon(task.path)" :size="15" />
            <strong>{{ task.label }}</strong>
          </span>
          <small>{{ task.description }}</small>
        </span>
      </JgBusinessRecordLink>
    </div>
  </section>
</template>

<style scoped>
.business-launcher {
  display: grid;
  min-width: 0;
  overflow: hidden;
}
.business-launcher__grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
  background: var(--jg-color-bg-surface);
}
.business-launcher__entry {
  height: auto;
  min-height: 68px;
  align-items: flex-start;
  padding: var(--jg-space-md-plus) var(--jg-space-lg);
  text-align: left;
  white-space: normal;
  background: var(--jg-color-bg-surface);
  border: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
  border-radius: var(--jg-radius-control);
}
.business-launcher__entry:hover {
  background: var(--jg-color-bg-muted);
}
.business-launcher__entry :deep(.t-button__text) { width: 100%; overflow-wrap: anywhere; }
.business-launcher__body {
  display: grid;
  gap: var(--jg-space-xs);
  width: 100%;
  min-width: 0;
}
.business-launcher__title {
  display: inline-flex;
  align-items: center;
  gap: var(--jg-space-sm);
  min-width: 0;
}
.business-launcher__icon {
  color: var(--jg-color-text-secondary);
}
.business-launcher__entry strong {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
}
.business-launcher__entry:hover strong,
.business-launcher__entry:hover .business-launcher__icon {
  color: var(--jg-color-brand);
}
.business-launcher__entry small {
  display: block;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-regular);
  line-height: 1.45;
}
@container jg-content (width >= 680px) {
  .business-launcher__grid { grid-template-columns: repeat(3, minmax(0, 1fr)); }
}
@container jg-content (width >= 1080px) {
  .business-launcher__grid { grid-template-columns: repeat(4, minmax(0, 1fr)); }
}
@container jg-content (width >= 1600px) {
  .business-launcher__grid { grid-template-columns: repeat(5, minmax(0, 1fr)); }
}
</style>
