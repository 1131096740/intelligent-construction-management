<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { hasNavigationEntryAccess, type RoleKey } from "@jiangkong/shared-domain";
import { useRouter } from "vue-router";
import {
  fetchContractLedger,
  fetchPaymentLedger,
  fetchSettlementLedger
} from "../api/core-flow-read.api";
import {
  buildAuthorizedCommandItems,
  buildBusinessRecordCommandItems,
  groupCommandPaletteItems,
  isCommandPaletteShortcut,
  readRecentCommandRecords,
  type CommandPaletteItem
} from "../lib/command-palette";
import { openRouteInNewTab } from "../lib/new-tab-navigation";
import { useFocusTrap } from "../lib/use-focus-trap";
import type { AdminNavigationItem } from "../routes/route-records";
import JgNavIcon from "./JgNavIcon.vue";

const props = defineProps<{
  visible: boolean;
  disabled?: boolean;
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
const businessRecords = ref<CommandPaletteItem[]>([]);
const businessSearchLoading = ref(false);
let businessRecordsLoaded = false;
let businessSearchTimer: ReturnType<typeof setTimeout> | undefined;
let businessSearchRequestId = 0;
const BUSINESS_SEARCH_DEBOUNCE_MS = 250;
const paletteRef = ref<HTMLElement | null>(null);
const inputWrapRef = ref<HTMLElement | null>(null);
const listRef = ref<HTMLElement | null>(null);
const isPaletteOpen = computed(() => props.visible && !props.disabled);
const canReadContractLedger = computed(() =>
  hasNavigationEntryAccess("ledger_contract", props.roleKeys, props.globalRoleKeys ?? [])
);
const canReadSettlementLedger = computed(() =>
  hasNavigationEntryAccess("ledger_settlement", props.roleKeys, props.globalRoleKeys ?? [])
);
const canReadPaymentLedger = computed(() =>
  hasNavigationEntryAccess("ledger_payment", props.roleKeys, props.globalRoleKeys ?? [])
);
const canReadAnyBusinessLedger = computed(
  () => canReadContractLedger.value || canReadSettlementLedger.value || canReadPaymentLedger.value
);

useFocusTrap({
  active: isPaletteOpen,
  containerRef: paletteRef,
  initialFocus: () => inputWrapRef.value?.querySelector<HTMLInputElement>("input"),
  onEscape: close
});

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
    businessRecords: businessRecords.value,
    query: searchQuery.value
  })
);

function shouldTriggerBusinessSearch(rawQuery: string): boolean {
  const trimmed = rawQuery.trim();
  if (!trimmed) return false;
  if (/[\u4e00-\u9fff]/u.test(trimmed)) return true;
  return trimmed.length >= 2;
}

function clearBusinessSearchTimer() {
  if (businessSearchTimer) {
    clearTimeout(businessSearchTimer);
    businessSearchTimer = undefined;
  }
}

async function ensureBusinessRecordsLoaded(requestId: number) {
  if (businessRecordsLoaded || !isPaletteOpen.value || !canReadAnyBusinessLedger.value) return;
  businessSearchLoading.value = true;
  try {
    const [contractsRes, settlementsRes, paymentsRes] = await Promise.allSettled([
      canReadContractLedger.value ? fetchContractLedger() : Promise.resolve(null),
      canReadSettlementLedger.value ? fetchSettlementLedger() : Promise.resolve(null),
      canReadPaymentLedger.value ? fetchPaymentLedger() : Promise.resolve(null)
    ]);
    if (requestId !== businessSearchRequestId || !isPaletteOpen.value) return;
    const allSucceeded =
      contractsRes.status === "fulfilled" &&
      settlementsRes.status === "fulfilled" &&
      paymentsRes.status === "fulfilled";
    businessRecords.value = buildBusinessRecordCommandItems({
      contracts: contractsRes.status === "fulfilled" && contractsRes.value ? contractsRes.value.rows : [],
      settlements: settlementsRes.status === "fulfilled" && settlementsRes.value ? settlementsRes.value.rows : [],
      payments: paymentsRes.status === "fulfilled" && paymentsRes.value ? paymentsRes.value.rows : []
    });
    if (allSucceeded) {
      businessRecordsLoaded = true;
    }
  } catch {
    // 无权或网络异常时静默降级并允许下次重试，保证路由导航搜索始终瞬时可用。
    if (requestId === businessSearchRequestId) {
      businessRecords.value = [];
    }
  } finally {
    if (requestId === businessSearchRequestId) {
      businessSearchLoading.value = false;
    }
  }
}

const groupedPalette = computed(() => groupCommandPaletteItems(items.value));
const groupedSections = computed(() => groupedPalette.value.sections);
const visualItems = computed<CommandPaletteItem[]>(() => groupedPalette.value.visualItems);

const activeOptionId = computed(() => {
  const current = visualItems.value[activeIndex.value];
  return current ? `jg-cmd-opt-${activeIndex.value}` : undefined;
});

function syncSearchInputAria() {
  const wrapEl = inputWrapRef.value;
  if (!wrapEl || typeof wrapEl.querySelector !== "function") return;
  const inputEl = wrapEl.querySelector<HTMLInputElement>("input");
  if (!inputEl || typeof inputEl.setAttribute !== "function") return;
  inputEl.setAttribute("role", "combobox");
  inputEl.setAttribute("aria-label", "搜索功能、新建单据或跳转全局搜索");
  inputEl.setAttribute("aria-expanded", isPaletteOpen.value ? "true" : "false");
  inputEl.setAttribute("aria-controls", "jg-cmd-listbox");
  inputEl.setAttribute("aria-autocomplete", "list");
  if (activeOptionId.value) {
    inputEl.setAttribute("aria-activedescendant", activeOptionId.value);
  } else {
    inputEl.removeAttribute("aria-activedescendant");
  }
}

watch(
  [isPaletteOpen, activeOptionId],
  () => {
    void nextTick(syncSearchInputAria);
  },
  { immediate: true, flush: "post" }
);

watch(visualItems, (nextItems) => {
  if (!nextItems.length) {
    activeIndex.value = 0;
    return;
  }
  if (activeIndex.value >= nextItems.length) {
    activeIndex.value = 0;
  }
});

watch(searchQuery, (nextQuery) => {
  activeIndex.value = 0;
  clearBusinessSearchTimer();
  if (
    !isPaletteOpen.value ||
    businessRecordsLoaded ||
    !canReadAnyBusinessLedger.value ||
    !shouldTriggerBusinessSearch(nextQuery)
  ) {
    return;
  }
  const requestId = ++businessSearchRequestId;
  businessSearchTimer = setTimeout(() => {
    businessSearchTimer = undefined;
    void ensureBusinessRecordsLoaded(requestId);
  }, BUSINESS_SEARCH_DEBOUNCE_MS);
});

watch(
  isPaletteOpen,
  (open) => {
    clearBusinessSearchTimer();
    businessSearchRequestId += 1;
    businessSearchLoading.value = false;
    if (open) {
      searchQuery.value = "";
      activeIndex.value = 0;
    }
  }
);

watch(
  [() => props.userId, () => props.roleKeys, () => props.globalRoleKeys],
  () => {
    clearBusinessSearchTimer();
    businessSearchRequestId += 1;
    businessRecordsLoaded = false;
    businessRecords.value = [];
    businessSearchLoading.value = false;
  },
  { deep: true }
);

watch(
  () => props.disabled,
  (isDisabled) => {
    if (isDisabled && props.visible) {
      emit("update:visible", false);
    }
  }
);

function close() {
  emit("update:visible", false);
}

function handleGlobalKeydown(event: KeyboardEvent) {
  if (props.disabled) {
    if (isCommandPaletteShortcut(event)) {
      event.preventDefault();
    }
    return;
  }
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
  if (!visualItems.value.length) return;
  if (event.key === "ArrowDown") {
    event.preventDefault();
    activeIndex.value = (activeIndex.value + 1) % visualItems.value.length;
    scrollActiveIntoView();
    return;
  }
  if (event.key === "ArrowUp") {
    event.preventDefault();
    activeIndex.value = (activeIndex.value - 1 + visualItems.value.length) % visualItems.value.length;
    scrollActiveIntoView();
    return;
  }
  if (event.key === "Enter") {
    event.preventDefault();
    const target = visualItems.value[activeIndex.value];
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
  syncSearchInputAria();
});

onBeforeUnmount(() => {
  clearBusinessSearchTimer();
  businessSearchRequestId += 1;
  window.removeEventListener("keydown", handleGlobalKeydown);
});
</script>

<template>
  <t-dialog
    :visible="isPaletteOpen"
    attach="body"
    class="jg-command-palette"
    :header="false"
    :footer="false"
    :close-btn="false"
    :close-on-esc-keydown="false"
    width="min(620px, calc(100dvw - 24px))"
    placement="top"
    @close="close"
    @update:visible="(val: boolean) => emit('update:visible', val)"
  >
    <div
      ref="paletteRef"
      class="jg-cmd"
      role="dialog"
      aria-modal="true"
      aria-label="快捷跳转与全局搜索"
      tabindex="-1"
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
          placeholder="搜索菜单（支持拼音如 ht / hetong / fk）、项目、合同/结算/付款编号…"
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
        <div
          v-if="businessSearchLoading"
          class="jg-cmd__loading"
          role="status"
        >
          正在检索可访问的项目与业务单据…
        </div>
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

      <footer
        class="jg-cmd__footer"
        aria-label="键盘快捷键速查"
      >
        <span>↑↓ 选择</span>
        <span>Enter 打开</span>
        <span>Esc 关闭</span>
        <span>⌘/Ctrl+K 唤起</span>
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
  max-height: min(420px, calc(var(--jg-visible-height, 100dvh) - 160px));
  overflow-y: auto;
  overscroll-behavior: contain;
  -webkit-overflow-scrolling: touch;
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

.jg-cmd__loading {
  padding: var(--jg-space-xs) var(--jg-space-sm);
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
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

@media (max-width: 767px) {
  .jg-cmd__results {
    max-height: min(420px, calc(var(--jg-visible-height, 100dvh) - 120px));
  }

  .jg-cmd__esc-btn {
    min-width: 44px;
    min-height: 44px;
  }

  .jg-cmd__footer {
    display: none;
  }
}
</style>
