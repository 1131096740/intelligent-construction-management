<script setup lang="ts">
import { computed } from "vue";
import { useAuthStore } from "../../auth/auth.store";
import { visibleAdminNavigationGroups } from "../../routes/navigation-menu";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgNavIcon, { type JgNavIconName } from "../../components/JgNavIcon.vue";
import { buildHomeLauncherTasks } from "./home-role-profile";

const props = withDefaults(
  defineProps<{
    excludePaths?: readonly string[];
  }>(),
  {
    excludePaths: () => []
  }
);

const auth = useAuthStore();
const tasks = computed(() =>
  buildHomeLauncherTasks(
    visibleAdminNavigationGroups(auth.user?.roleKeys, auth.user?.globalRoleKeys),
    auth.user?.roleKeys,
    auth.user?.globalRoleKeys,
    props.excludePaths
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
    class="home-business-launcher jg-surface-panel"
    aria-labelledby="home-business-launcher-title"
  >
    <header class="jg-panel-header">
      <h2 id="home-business-launcher-title">
        更多业务入口
      </h2>
    </header>
    <div class="home-business-launcher__grid">
      <JgBusinessRecordLink
        v-for="task in tasks"
        :key="task.path"
        :to="task.path"
        appearance="block"
        class="home-business-launcher__entry"
      >
        <span class="home-business-launcher__body">
          <span class="home-business-launcher__title">
            <JgNavIcon class="home-business-launcher__icon" :name="taskIcon(task.path)" :size="15" />
            <strong>{{ task.label }}</strong>
          </span>
          <small>{{ task.description }}</small>
        </span>
      </JgBusinessRecordLink>
    </div>
  </section>
</template>

<style scoped>
.home-business-launcher {
  display: grid;
  min-width: 0;
  overflow: hidden;
}
.home-business-launcher__grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
  background: var(--jg-color-bg-surface);
}
.home-business-launcher__entry {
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
.home-business-launcher__entry:hover {
  background: var(--jg-color-bg-muted);
}
.home-business-launcher__entry :deep(.t-button__text) {
  width: 100%;
  overflow-wrap: anywhere;
}
.home-business-launcher__body {
  display: grid;
  gap: var(--jg-space-xs);
  width: 100%;
  min-width: 0;
}
.home-business-launcher__title {
  display: inline-flex;
  align-items: center;
  gap: var(--jg-space-sm);
  min-width: 0;
}
.home-business-launcher__icon {
  color: var(--jg-color-text-secondary);
}
.home-business-launcher__entry strong {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
}
.home-business-launcher__entry:hover strong,
.home-business-launcher__entry:hover .home-business-launcher__icon {
  color: var(--jg-color-brand);
}
.home-business-launcher__entry small {
  display: block;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-regular);
  line-height: 1.45;
}
@container jg-content (width >= 680px) {
  .home-business-launcher__grid {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}
@container jg-content (width >= 800px) {
  .home-business-launcher__grid {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
}
@container jg-content (width >= 1600px) {
  .home-business-launcher__grid {
    grid-template-columns: repeat(5, minmax(0, 1fr));
  }
}
</style>
