<script setup lang="ts">
import { computed, ref } from "vue";
import type { WorkItemReadModel } from "../api/core-flow-read.api";
import JgBusinessRecordLink from "../components/JgBusinessRecordLink.vue";
import JgNavIcon from "../components/JgNavIcon.vue";

const props = defineProps<{ header?: boolean; pending: WorkItemReadModel[]; count: number; newest: WorkItemReadModel[]; newestCount: number; offset: number; pageSize: number }>();
const emit = defineEmits<{ dismiss: []; page: [offset: number] }>();
const open = ref(false);
const latestOutsidePage = computed(() => {
  const [latest] = props.newest;
  return props.newest.length === 1 && !props.pending.some(item => item.id === latest.id) ? latest : undefined;
});
const toggle = ref<{ $el: HTMLElement }>();
function close() {
  open.value = false;
  toggle.value?.$el.focus();
}
</script>

<template>
  <section
    class="work-notices"
    :class="{ 'work-notices--header': header }"
    aria-label="待办通知"
    @keydown.esc="close"
  >
    <div
      v-if="!header"
      aria-live="polite"
      aria-atomic="true"
    >
      <div
        v-if="newestCount"
        class="work-notices__alert"
      >
        <div>
          <strong>有 {{ newestCount }} 项新待办</strong>
          <JgBusinessRecordLink
            v-if="newest.length === 1"
            :to="newest[0].targetPath"
            @click="emit('dismiss')"
            :new-tab="true"
          >
            {{ newest[0].title }} · {{ newest[0].businessCode }}
          </JgBusinessRecordLink>
          <span v-else>打开待办查看详情</span>
        </div>
        <t-button
          size="small"
          variant="text"
          @click="emit('dismiss')"
        >
          关闭提示
        </t-button>
      </div>
    </div>
    <t-button
      ref="toggle"
      :variant="header ? 'text' : 'outline'"
      :aria-expanded="open"
      :aria-label="header ? `消息，共 ${count} 项待办${newestCount ? `，${newestCount} 项新待办` : ''}` : `待办通知，共 ${count} 项`"
      aria-controls="work-notices-list"
      @click="open = !open"
    >
      <template v-if="header">
        <span class="work-notices__trigger">
          <JgNavIcon
            name="notification"
            :size="15"
          />
          <span class="work-notices__label">消息</span>
          <span
            v-if="newestCount"
            class="work-notices__dot"
            aria-hidden="true"
          />
        </span>
      </template>
      <template v-else>
        <span class="work-notices__trigger">
          <JgNavIcon
            name="notification"
            :size="15"
          />
          <span>待办 {{ count }}</span>
        </span>
      </template>
    </t-button>
    <div
      v-if="open"
      id="work-notices-list"
      class="work-notices__list"
    >
      <h2>待我处理</h2>
      <div
        v-if="header && newestCount"
        class="work-notices__alert work-notices__alert--header"
        aria-live="polite"
      >
        <div>
          <strong>有 {{ newestCount }} 项新待办</strong>
          <JgBusinessRecordLink
            v-if="latestOutsidePage"
            :to="latestOutsidePage.targetPath"
            @click="open = false; emit('dismiss')"
            :new-tab="true"
          >
            {{ latestOutsidePage.title }} · {{ latestOutsidePage.businessCode }}
          </JgBusinessRecordLink>
        </div>
        <t-button
          size="small"
          variant="text"
          @click="emit('dismiss')"
        >
          关闭提示
        </t-button>
      </div>
      <p v-if="!count">
        当前没有待办。
      </p>
      <ol v-else>
        <li
          v-for="item in pending"
          :key="item.id"
        >
          <JgBusinessRecordLink
            :new-tab="true"
            :to="item.targetPath"
            @click="open = false; emit('dismiss')"
          >
            {{ item.title }} · {{ item.businessCode }}
          </JgBusinessRecordLink>
          <span>{{ item.projectName }} · {{ item.currentNode }}</span>
        </li>
      </ol>
      <div
        v-if="count > pageSize"
        class="work-notices__pages"
        aria-label="待办分页"
      >
        <t-button
          size="small"
          variant="outline"
          :disabled="offset === 0"
          @click="emit('page', offset - pageSize)"
        >
          上一页
        </t-button>
        <span>第 {{ Math.floor(offset / pageSize) + 1 }} 页</span>
        <t-button
          size="small"
          variant="outline"
          :disabled="offset + pageSize >= count"
          @click="emit('page', offset + pageSize)"
        >
          下一页
        </t-button>
      </div>
    </div>
  </section>
</template>

<style scoped>
.work-notices { position: fixed; inset-inline-end: var(--jg-space-lg); bottom: var(--jg-space-lg); z-index: 10; display: grid; justify-items: end; gap: var(--jg-space-xs); }
.work-notices__alert, .work-notices__list { box-sizing: border-box; background: var(--jg-color-bg-surface); border: var(--jg-border-width-base) solid var(--jg-color-border); border-radius: var(--jg-radius-control); padding: var(--jg-space-sm) var(--jg-space-md); overflow-wrap: anywhere; }
.work-notices__alert { display: flex; align-items: flex-start; gap: var(--jg-space-sm); max-width: min(26rem, calc(100vw - 2rem)); }
.work-notices__alert a, .work-notices__alert span, .work-notices__list li span { display: block; }
.work-notices__list { position: absolute; right: 0; bottom: calc(100% + var(--jg-space-xs)); width: min(25rem, calc(100vw - 2rem)); max-height: 55dvh; overflow-y: auto; }
.work-notices__list h2 { margin: 0; font-size: var(--jg-font-size-section-title); }
.work-notices__list ol { padding-inline-start: var(--jg-space-lg); }
.work-notices__list li { margin-block: var(--jg-space-sm); }
.work-notices__pages { display: flex; align-items: center; gap: var(--jg-space-sm); }
@media (max-width: 720px) {
  .work-notices { position: relative; inset: auto; justify-items: stretch; padding: var(--jg-space-xs) var(--jg-space-md); }
  .work-notices__alert { max-width: none; justify-content: space-between; }
  .work-notices > .t-button { justify-self: end; }
  .work-notices__list { inset-inline: var(--jg-space-md); top: 100%; bottom: auto; width: auto; }
}
.work-notices--header { position: relative; inset: auto; padding: 0; }
.work-notices--header > .t-button { min-height: 40px; padding-inline: var(--jg-space-xs); }
@media (max-width: 720px) {
  .work-notices--header > .t-button { min-width: 44px; min-height: 44px; padding: 0; }
  .work-notices--header .work-notices__label {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
  }
}
.work-notices--header .work-notices__list {
  inset: calc(100% + var(--jg-space-xs)) 0 auto auto;
  width: min(22rem, calc(100vw - 2rem));
}
@media (max-width: 480px) {
  .work-notices--header .work-notices__list {
    position: fixed;
    inset: var(--jg-layout-header-height) var(--jg-layout-content-padding-compact) auto;
    width: auto;
  }
}
.work-notices__alert--header { justify-content: space-between; padding-inline: 0; border: 0; }
.work-notices__trigger {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  line-height: 1;
}
.work-notices__dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--jg-color-danger);
}
@media (max-width: 620px) {
  .work-notices--header .work-notices__list {
    position: fixed;
    inset: 60px var(--jg-space-md) auto;
    width: auto;
  }
}
</style>
