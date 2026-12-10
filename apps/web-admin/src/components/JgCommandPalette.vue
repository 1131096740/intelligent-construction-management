<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { RoleKey } from "@jiangkong/shared-domain";
import { useRouter } from "vue-router";
import {
  buildAuthorizedCommandItems,
  isCommandPaletteShortcut,
  readRecentCommandRecords,
  type CommandPaletteItem,
  type CommandPaletteItemKind
} from "../lib/command-palette";
import { openRouteInNewTab } from "../lib/new-tab-navigation";
import type { AdminNavigationItem } from "../routes/route-records";
import JgNavIcon from "./JgNavIcon.vue";

const props = defineProps<{
  visible: boolean;
  userId?: string | null;
  roleKeys?: readonly RoleKey[];
  globalRoleKeys?: readonly RoleKey[];
}>();

const emit = defineEmits<{
  "update:visible": [value: boolean];
  launchExternal: [item: AdminNavigationItem];
}>();

const router = useRouter();
const searchQuery = ref("");
const activeIndex = ref(0);
const inputWrapRef = ref<HTMLElement | null>(null);
const listRef = ref<HTMLElement | null>(null);
let previouslyFocused: HTMLElement | null = null;

const recentRecords = computed(() => {
  // Re-evaluate whenever dialog opens or userId changes
  if (!props.visible) return [];
  return readRecentCommandRecords(props.userId);
});

const items = computed(() =>
  buildAuthorizedCommandItems({
    roleKeys: props.roleKeys,
    globalRoleKeys: props.globalRoleKeys,
    recentRecords: recentRecords.value,
    query: searchQuery.value
  })
);

const groupedSections = computed(() => {
  const labels: Record<CommandPaletteItemKind, string> = {
    recent: "最近访问单据",
    quick_create: "快捷新建单据",
    navigation: "业务导航",
    global_search: "全局搜索"
  };
  const order: CommandPaletteItemKind[] = ["recent", "quick_create", "navigation", "global_search"];
  const sections: Array<{
    kind: CommandPaletteItemKind;
    label: string;
    entries: Array<{ item: CommandPaletteItem; flatIndex: number }>;
  }> = [];

  for (const kind of order) {
    const entries: Array<{ item: CommandPaletteItem; flatIndex: number }> = [];
    items.value.forEach((item, flatIndex) => {
      if (item.kind === kind) {
        entries.push({ item, flatIndex });
      }
    });
    if (entries.length) {
      sections.push({ kind, label: labels[kind], entries });
    }
  }
  return sections;
});

const activeOptionId = computed(() => {
  const current = items.value[activeIndex.value];
  return current ? `jg-cmd-opt-${activeIndex.value}` : undefined;
});

watch(items, (nextItems) => {
  if (!nextItems.length) {
    activeIndex.value = 0;
    return;
  }
  if (activeIndex.value >= nextItems.length) {
    activeIndex.value = 0;
  }
});

watch(searchQuery, () => {
  activeIndex.value = 0;
});

watch(
  () => props.visible,
  async (open) => {
    if (open) {
      previouslyFocused =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      searchQuery.value = "";
      activeIndex.value = 0;
      await nextTick();
      const inputEl = inputWrapRef.value?.querySelector<HTMLInputElement>("input");
      inputEl?.focus();
    } else if (previouslyFocused?.isConnected) {
      const target = previouslyFocused;
      previouslyFocused = null;
      await nextTick();
      target.focus();
    }
  }
);

function close() {
  emit("update:visible", false);
}

function handleGlobalKeydown(event: KeyboardEvent) {
  if (isCommandPaletteShortcut(event)) {
    event.preventDefault();
    emit("update:visible", !props.visible);
  }
}

function handlePaletteKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return;
  if (event.key === "Escape") {
    event.preventDefault();
    close();
    return;
  }
  if (!items.value.length) return;
  if (event.key === "ArrowDown") {
    event.preventDefault();
    activeIndex.value = (activeIndex.value + 1) % items.value.length;
    scrollActiveIntoView();
    return;
  }
  if (event.key === "ArrowUp") {
    event.preventDefault();
    activeIndex.value = (activeIndex.value - 1 + items.value.length) % items.value.length;
    scrollActiveIntoView();
    return;
  }
  if (event.key === "Enter") {
    event.preventDefault();
    const target = items.value[activeIndex.value];
    if (target) {
      selectItem(target);
    }
  }
}

function scrollActiveIntoView() {
  void nextTick(() => {
    const activeEl = listRef.value?.querySelector<HTMLElement>(".jg-cmd__option.is-active");
    activeEl?.scrollIntoView({ block: "nearest" });
  });
}

function selectItem(item: CommandPaletteItem) {
  close();
  if (item.externalAction && item.navigationItem) {
    emit("launchExternal", item.navigationItem);
    return;
  }
  const location = item.query ? { path: item.path, query: item.query } : item.path;
  if (item.openInNewTab) {
    openRouteInNewTab(router, location);
    return;
  }
  void router.push(location);
}

onMounted(() => {
  window.addEventListener("keydown", handleGlobalKeydown);
});

onBeforeUnmount(() => {
  window.removeEventListener("keydown", handleGlobalKeydown);
});
</script>

<template>
  <t-dialog
    :visible="visible"
    class="jg-command-palette"
    :header="false"
    :footer="false"
    :close-btn="false"
    width="min(620px, calc(100vw - 24px))"
    placement="top"
    @close="close"
    @update:visible="(val: boolean) => emit('update:visible', val)"
  >
    <div
      class="jg-cmd"
      @keydown="handlePaletteKeydown"
    >
      <div
        ref="inputWrapRef"
        class="jg-cmd__input-bar"
      >
        <JgNavIcon
          name="search"
          :size="16"
          class="jg-cmd__search-icon"
        />
        <t-input
          v-model="searchQuery"
          class="jg-cmd__input"
          borderless
          clearable
          aria-label="搜索功能、新建单据或跳转全局搜索"
          role="combobox"
          aria-expanded="true"
          aria-controls="jg-cmd-listbox"
          :aria-activedescendant="activeOptionId"
          placeholder="搜索菜单、新建单据、最近访问，或回车直达全局搜索…"
        />
        <t-button
          variant="text"
          size="small"
          class="jg-cmd__esc-btn"
          aria-label="关闭快捷跳转面板"
          @click="close"
        >
          Esc
        </t-button>
      </div>

      <div
        id="jg-cmd-listbox"
        ref="listRef"
        class="jg-cmd__results"
        role="listbox"
        aria-label="快捷跳转候选列表"
      >
        <template v-if="groupedSections.length">
          <section
            v-for="section in groupedSections"
            :key="section.kind"
            class="jg-cmd__section"
          >
            <div class="jg-cmd__section-title">
              {{ section.label }}
            </div>
            <div
              v-for="entry in section.entries"
              :id="`jg-cmd-opt-${entry.flatIndex}`"
              :key="entry.item.id"
              role="option"
              :aria-selected="entry.flatIndex === activeIndex"
              :class="['jg-cmd__option', { 'is-active': entry.flatIndex === activeIndex }]"
              @mouseenter="activeIndex = entry.flatIndex"
              @click="selectItem(entry.item)"
            >
              <span class="jg-cmd__option-main">
                <JgNavIcon
                  :name="entry.item.icon"
                  :size="16"
                  class="jg-cmd__option-icon"
                />
                <span class="jg-cmd__option-text">
                  <span class="jg-cmd__option-title">{{ entry.item.title }}</span>
                  <span class="jg-cmd__option-subtitle">{{ entry.item.subtitle }}</span>
                </span>
              </span>
              <t-tag
                v-if="entry.item.openInNewTab"
                size="small"
                variant="light"
                theme="default"
              >
                新标签页
              </t-tag>
            </div>
          </section>
        </template>
        <div
          v-else
          class="jg-cmd__empty"
        >
          未找到匹配的授权功能或记录
        </div>
      </div>

      <footer class="jg-cmd__footer">
        <span>↑↓ 选择</span>
        <span>Enter 打开</span>
        <span>Esc 关闭</span>
      </footer>
    </div>
  </t-dialog>
</template>

<style scoped>
.jg-cmd {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
}

.jg-cmd__input-bar {
  display: flex;
  align-items: center;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-xs) 0 var(--jg-space-md);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
}

.jg-cmd__search-icon {
  color: var(--jg-color-text-tertiary);
}

.jg-cmd__input {
  flex: 1 1 auto;
  min-width: 0;
}

.jg-cmd__esc-btn {
  flex: 0 0 auto;
  color: var(--jg-color-text-tertiary);
  font-family: var(--jg-font-family-mono);
  font-size: var(--jg-font-size-mini);
}

.jg-cmd__results {
  max-height: min(420px, 55dvh);
  overflow-y: auto;
  padding: var(--jg-space-sm) 0;
}

.jg-cmd__section + .jg-cmd__section {
  margin-top: var(--jg-space-sm);
  padding-top: var(--jg-space-sm);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
}

.jg-cmd__section-title {
  padding: var(--jg-space-xs) var(--jg-space-sm);
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-medium);
}

.jg-cmd__option {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-md);
  min-height: 44px;
  padding: var(--jg-space-sm) var(--jg-space-md);
  border-radius: var(--jg-radius-control);
  cursor: pointer;
  color: var(--jg-color-text-primary);
}

.jg-cmd__option.is-active {
  background: var(--jg-color-bg-brand-soft);
  color: var(--jg-color-brand);
}

.jg-cmd__option-main {
  display: flex;
  align-items: center;
  gap: var(--jg-space-sm-plus);
  min-width: 0;
}

.jg-cmd__option-icon {
  color: var(--jg-color-text-secondary);
}

.jg-cmd__option.is-active .jg-cmd__option-icon {
  color: var(--jg-color-brand);
}

.jg-cmd__option-text {
  display: grid;
  gap: 2px;
  min-width: 0;
}

.jg-cmd__option-title {
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.jg-cmd__option-subtitle {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.jg-cmd__empty {
  padding: var(--jg-space-xl) var(--jg-space-md);
  text-align: center;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-body);
}

.jg-cmd__footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-md);
  padding-top: var(--jg-space-sm);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-mini);
}
</style>
