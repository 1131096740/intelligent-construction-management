<script setup lang="ts">
import { inject, ref, watch } from "vue";
import { routerKey } from "vue-router";
import type { AdminNavigationGroup, AdminNavigationItem } from "../routes/route-records";
import JgNavIcon, { type JgNavIconName } from "./JgNavIcon.vue";

const props = defineProps<{
  groups: AdminNavigationGroup[];
  activePath: string;
  counts: Record<string, number>;
  collapsed?: boolean;
  compactDrawer?: boolean;
}>();
const emit = defineEmits<{ navigate: [path: string]; external: [item: AdminNavigationItem] }>();
const router = inject(routerKey, null);
const prefetchedRoutes = new Set<string>();

function prefetchNavigationRoute(path: string) {
  if (!router || !path || path.startsWith("#") || prefetchedRoutes.has(path)) return;
  prefetchedRoutes.add(path);
  try {
    const resolved = router.resolve(path);
    for (const record of resolved.matched) {
      const loader = record.components?.default;
      if (typeof loader === "function") {
        void Promise.resolve((loader as () => unknown)()).catch(() => {
          prefetchedRoutes.delete(path);
        });
      }
    }
  } catch {
    prefetchedRoutes.delete(path);
  }
}

function buildInitialCollapsedGroups(
  groups: readonly AdminNavigationGroup[],
  activePath: string
): Record<string, boolean> {
  const initial: Record<string, boolean> = {};
  for (const group of groups) {
    const containsActive = group.items.some((item) => item.path === activePath);
    initial[group.label] = containsActive ? false : Boolean(group.defaultCollapsed);
  }
  return initial;
}

function buildInitialExpandedLowFrequencyGroups(
  groups: readonly AdminNavigationGroup[],
  activePath: string
): Record<string, boolean> {
  const initial: Record<string, boolean> = {};
  for (const group of groups) {
    if (group.items.some((item) => item.lowFrequency && item.path === activePath)) {
      initial[group.label] = true;
    }
  }
  return initial;
}

const collapsedGroups = ref<Record<string, boolean>>(
  buildInitialCollapsedGroups(props.groups, props.activePath)
);
const expandedLowFrequencyGroups = ref<Record<string, boolean>>(
  buildInitialExpandedLowFrequencyGroups(props.groups, props.activePath)
);

function lowFrequencyCount(group: AdminNavigationGroup): number {
  return group.items.filter((item) => item.lowFrequency).length;
}

function groupBadgeCount(group: AdminNavigationGroup): number {
  return group.items.reduce((sum, item) => {
    const count = props.counts[item.path] ?? 0;
    return count > 0 ? sum + count : sum;
  }, 0);
}

function lowFrequencyBadgeCount(group: AdminNavigationGroup): number {
  return group.items.reduce((sum, item) => {
    if (!item.lowFrequency || item.path === props.activePath) return sum;
    const count = props.counts[item.path] ?? 0;
    return count > 0 ? sum + count : sum;
  }, 0);
}

function isItemVisible(group: AdminNavigationGroup, item: AdminNavigationItem): boolean {
  if (!item.lowFrequency || props.collapsed) return true;
  if (expandedLowFrequencyGroups.value[group.label]) return true;
  return item.path === props.activePath;
}

function toggleLowFrequency(label: string) {
  expandedLowFrequencyGroups.value = {
    ...expandedLowFrequencyGroups.value,
    [label]: !expandedLowFrequencyGroups.value[label]
  };
}

watch(
  () => [props.compactDrawer, props.activePath, props.groups] as const,
  () => {
    const nextCollapsed = { ...collapsedGroups.value };
    let collapsedChanged = false;
    for (const group of props.groups) {
      if (!(group.label in nextCollapsed)) {
        nextCollapsed[group.label] = Boolean(group.defaultCollapsed);
        collapsedChanged = true;
      }
    }
    const activeGroup = props.groups.find((group) =>
      group.items.some((item) => item.path === props.activePath)
    );
    if (activeGroup && nextCollapsed[activeGroup.label] !== false) {
      nextCollapsed[activeGroup.label] = false;
      collapsedChanged = true;
    }
    if (collapsedChanged) {
      collapsedGroups.value = nextCollapsed;
    }
    if (
      activeGroup &&
      activeGroup.items.some((item) => item.lowFrequency && item.path === props.activePath) &&
      !expandedLowFrequencyGroups.value[activeGroup.label]
    ) {
      expandedLowFrequencyGroups.value = {
        ...expandedLowFrequencyGroups.value,
        [activeGroup.label]: true
      };
    }
  }
);
function toggleGroup(label: string) {
  collapsedGroups.value = { ...collapsedGroups.value, [label]: !collapsedGroups.value[label] };
}

function iconForPath(path: string): JgNavIconName {
  if (path === "/首页") return "home";
  if (path === "/全局搜索") return "search";
  if (path === "/审批中心") return "approval";
  if (path === "/审批单留存" || path === "/资料库") return "archive";
  if (path === "/项目经营" || path === "/历史经营接管" || path === "/项目花名册") return "project";
  if (path === "/业主结算与收款") return "settlement";
  if (path === "/合同工作台" || path === "/合同工作台/已签补录" || path === "/历史合同接管" || path === "/合同管理/老项目旧欠抵扣") return "contract";
  if (path === "/结算工作台") return "settlement";
  if (path === "/合同模板库" || path === "/结算模板工作台") return "template";
  if (path === "/零星采购工作台" || path === "/综合采购申请") return "procurement";
  if (path === "/费用与报销工作台" || path === "/历史费用核实入账") return "expense";
  if (path === "/项目资金计划" || path === "/付款工作台" || path === "/其他项目付款" || path === "/待补合同暂付款") return "payment";
  if (
    path === "/资金账户" ||
    path === "/资金账户/内部银行总表" ||
    path === "/统一资金办理工作台" ||
    path === "/必要费用准备" ||
    path === "/一般争议资金"
  ) return "fund";
  if (path === "/财务报表中心" || path === "/资金流水" || path === "/清分工作台") return "flow";
  if (path === "/公司互转台账" || path === "/资金移动工作台" || path === "/资金执行案件") return "transfer";
  if (path === "/更正中心") return "correction";
  if (path === "/合同台账" || path === "/结算台账" || path === "/付款管理") return "ledger";
  if (path === "/审计日志") return "audit";
  if (path === "/我方公司主体" || path === "/合作单位档案" || path === "/business-parties") return "company";
  if (path === "/员工管理" || path === "/组织权限") return "users";
  if (path === "/系统配置") return "settings";
  return "ledger";
}
</script>

<template>
  <nav
    class="business-navigation"
    :class="{ 'business-navigation--collapsed': collapsed }"
    aria-label="业务导航"
  >
    <section
      v-for="group in groups"
      :key="group.label"
    >
      <div v-if="!collapsed" class="business-navigation__group-head">
        <h2>
          <t-button
            class="business-navigation__group-toggle"
            variant="text"
            :aria-expanded="!collapsedGroups[group.label]"
            :aria-label="
              collapsedGroups[group.label]
                ? `展开${group.label}${groupBadgeCount(group) > 0 ? `（${groupBadgeCount(group) > 99 ? '99+' : groupBadgeCount(group)}项待办）` : ''}`
                : `收起${group.label}`
            "
            @click="toggleGroup(group.label)"
          >
            <span class="business-navigation__group-toggle-inner">
              <span>{{ group.label }}</span>
              <span class="business-navigation__toggle-meta">
                <t-badge
                  v-if="collapsedGroups[group.label] && groupBadgeCount(group) > 0"
                  class="business-navigation__badge"
                  :count="groupBadgeCount(group)"
                  :max-count="99"
                />
                <JgNavIcon
                  :class="{ 'is-open': !collapsedGroups[group.label] }"
                  class="business-navigation__chevron"
                  name="chevron-right"
                  :size="13"
                />
              </span>
            </span>
          </t-button>
        </h2>
      </div>
      <div v-show="collapsed || !collapsedGroups[group.label]" class="business-navigation__list">
        <template
          v-for="item in group.items"
          :key="item.path"
        >
          <t-button
            v-if="item.externalAction"
            v-show="isItemVisible(group, item)"
            variant="text"
            class="business-navigation__item business-navigation__external"
            :title="collapsed ? item.label : undefined"
            :aria-label="`${item.label}（新窗口打开）`"
            @click="emit('external', item)"
          >
            <span class="business-navigation__label">
              <JgNavIcon :name="iconForPath(item.path)" :size="16" />
              <span v-if="!collapsed">{{ item.label }}</span>
            </span>
            <span
              v-if="!collapsed"
              class="business-navigation__external-icon"
              aria-hidden="true"
            >↗</span>
          </t-button>
          <router-link
            v-else
            v-show="isItemVisible(group, item)"
            :to="item.path"
            :title="collapsed ? (counts[item.path] > 0 ? `${item.label}（${counts[item.path] > 99 ? '99+' : counts[item.path]}）` : item.label) : undefined"
            :aria-label="collapsed ? item.label : undefined"
            :class="['business-navigation__item', { 'is-active': activePath === item.path }]"
            :aria-current="activePath === item.path ? 'page' : undefined"
            @mouseenter="prefetchNavigationRoute(item.path)"
            @focus="prefetchNavigationRoute(item.path)"
            @click="emit('navigate', item.path)"
          >
            <span class="business-navigation__label">
              <JgNavIcon :name="iconForPath(item.path)" :size="16" />
              <span v-if="!collapsed">{{ item.label }}</span>
            </span>
            <t-badge
              v-if="!collapsed && counts[item.path] > 0"
              class="business-navigation__badge"
              :count="counts[item.path]"
              :max-count="99"
            />
          </router-link>
        </template>
        <t-button
          v-if="!collapsed && lowFrequencyCount(group) > 0"
          variant="text"
          class="business-navigation__more-toggle"
          :aria-expanded="Boolean(expandedLowFrequencyGroups[group.label])"
          :aria-label="
            expandedLowFrequencyGroups[group.label]
              ? `收起${group.label}的更多专项与历史`
              : `展开${group.label}的更多专项与历史（${lowFrequencyCount(group)}）${lowFrequencyBadgeCount(group) > 0 ? `，含${lowFrequencyBadgeCount(group) > 99 ? '99+' : lowFrequencyBadgeCount(group)}项待办` : ''}`
          "
          @click="toggleLowFrequency(group.label)"
        >
          <span>
            {{
              expandedLowFrequencyGroups[group.label]
                ? "收起专项与历史"
                : `更多专项与历史（${lowFrequencyCount(group)}）`
            }}
          </span>
          <span class="business-navigation__toggle-meta">
            <t-badge
              v-if="!expandedLowFrequencyGroups[group.label] && lowFrequencyBadgeCount(group) > 0"
              class="business-navigation__badge"
              :count="lowFrequencyBadgeCount(group)"
              :max-count="99"
            />
            <JgNavIcon
              :class="{ 'is-open': Boolean(expandedLowFrequencyGroups[group.label]) }"
              class="business-navigation__chevron"
              name="chevron-right"
              :size="12"
            />
          </span>
        </t-button>
      </div>
    </section>
  </nav>
</template>

<style scoped>
.business-navigation {
  padding: var(--jg-space-sm) var(--jg-space-sm) var(--jg-space-xxl);
}
.business-navigation section + section {
  margin-top: var(--jg-space-sm-plus);
  padding-top: var(--jg-space-sm-plus);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
}
.business-navigation__group-head {
  padding: 0;
}
.business-navigation h2 {
  margin: 0;
  font-size: var(--jg-font-size-meta);
  line-height: 1.4;
  color: var(--jg-color-text-tertiary);
  font-weight: var(--jg-font-weight-medium);
}
.business-navigation__group-toggle {
  width: 100%;
  min-height: 36px;
  padding: 0 var(--jg-space-xs) 0 var(--jg-space-sm-plus);
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-medium);
  justify-content: space-between;
}
.business-navigation__group-toggle :deep(.t-button__text) {
  display: flex;
  width: 100%;
  align-items: center;
  justify-content: space-between;
}
.business-navigation__group-toggle-inner {
  display: flex;
  width: 100%;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
}
@media (max-width: 767px) {
  .business-navigation__group-toggle {
    min-height: 44px;
  }
}
.business-navigation__chevron.is-open {
  transform: rotate(90deg);
}
.business-navigation__list {
  display: grid;
  gap: 2px;
}
.business-navigation__item {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  width: 100%;
  min-height: 36px;
  text-align: left;
  padding: 6px var(--jg-space-sm-plus);
  border-radius: var(--jg-radius-control);
  font-size: var(--jg-font-size-body);
  white-space: normal;
  overflow-wrap: anywhere;
  text-decoration: none;
  color: var(--jg-color-text-secondary);
}
.business-navigation__external {
  border: 0;
  background: transparent;
  font: inherit;
  cursor: pointer;
}
.business-navigation__external-icon {
  flex: 0 0 auto;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-tertiary);
}
.business-navigation__label {
  display: inline-flex;
  align-items: center;
  gap: var(--jg-space-sm-plus);
  min-width: 0;
}
.business-navigation__badge {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
}
.business-navigation__badge :deep(.t-badge--circle),
.business-navigation__badge :deep(.t-badge--round),
.business-navigation__badge :deep(.t-badge--dot) {
  position: static;
  transform: none;
  font-variant-numeric: tabular-nums;
}
.business-navigation__toggle-meta {
  display: inline-flex;
  align-items: center;
  gap: var(--jg-space-xs);
  flex: 0 0 auto;
}
.business-navigation__more-toggle {
  justify-content: space-between;
  width: 100%;
  min-height: 32px;
  padding: 0 var(--jg-space-xs) 0 var(--jg-space-sm-plus);
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}
.business-navigation__more-toggle :deep(.t-button__text) {
  display: inline-flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  gap: var(--jg-space-xs);
}
.business-navigation__more-toggle:hover {
  color: var(--jg-color-text-primary);
}
.business-navigation__item:hover {
  background: var(--jg-color-bg-hover);
  color: var(--jg-color-text-primary);
}
.business-navigation__item:focus-visible {
  outline: var(--jg-border-width-accent) solid var(--jg-color-focus-outline);
  outline-offset: 2px;
}
.business-navigation__item.is-active {
  background: var(--jg-color-bg-brand-soft);
  color: var(--jg-color-brand);
  font-weight: var(--jg-font-weight-medium);
}
.business-navigation--collapsed .business-navigation__item {
  justify-content: center;
  padding: 8px 0;
}
@media (max-width: 1023px) {
  .business-navigation__more-toggle {
    min-height: 44px;
  }
}
@media (max-width: 767px) {
  .business-navigation__item { min-height: 44px; }
}
</style>
