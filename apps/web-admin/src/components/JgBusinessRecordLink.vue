<script setup lang="ts">
import { computed, inject } from "vue";
import { routerKey, type RouteLocationRaw } from "vue-router";
import {
  resolveBusinessRecordRoute,
  type BusinessRecordRouteContext
} from "../lib/business-record-route";
import {
  isSafeInternalHref,
  NEW_TAB_ANCHOR_REL,
  resolveRouteHref
} from "../lib/new-tab-navigation";

export type JgBusinessRecordLinkAppearance =
  | "link"
  | "button-primary"
  | "button-outline"
  | "button-text"
  | "mobile-primary"
  | "block";

const props = withDefaults(
  defineProps<{
    to?: RouteLocationRaw | null;
    businessType?: string | null;
    recordId?: string | null;
    routeContext?: BusinessRecordRouteContext;
    label?: string;
    emptyText?: string;
    disabled?: boolean;
    mono?: boolean;
    appearance?: JgBusinessRecordLinkAppearance;
    size?: "small" | "medium";
    theme?: "primary" | "default";
    newTab?: boolean;
    stopPropagation?: boolean;
    title?: string;
    ariaLabel?: string;
  }>(),
  {
    to: null,
    businessType: null,
    recordId: null,
    routeContext: undefined,
    label: "",
    emptyText: "—",
    disabled: false,
    mono: false,
    appearance: "link",
    size: "medium",
    theme: "primary",
    newTab: false,
    stopPropagation: false,
    title: undefined,
    ariaLabel: undefined
  }
);

const emit = defineEmits<{
  click: [event: MouseEvent];
}>();

const router = inject(routerKey, null);

const targetLocation = computed<RouteLocationRaw | null>(() => {
  if (props.disabled) return null;
  if (props.to) return props.to;
  return resolveBusinessRecordRoute(
    props.businessType,
    props.recordId,
    props.routeContext
  );
});

const resolvedHref = computed(() => {
  const location = targetLocation.value;
  if (!location) return "";
  const href = resolveRouteHref(router, location);
  return isSafeInternalHref(href) ? href : "";
});

const isNavigable = computed(() => Boolean(resolvedHref.value));
const displayText = computed(() => props.label || props.emptyText);
const resolvedTitle = computed(() => {
  if (props.title !== undefined) return props.title;
  return props.mono ? displayText.value : undefined;
});
const anchorTarget = computed(() => (props.newTab ? "_blank" : undefined));
const anchorRel = computed(() => (props.newTab ? NEW_TAB_ANCHOR_REL : undefined));

function handleClick(event: MouseEvent) {
  if (props.stopPropagation) {
    event.stopPropagation();
  }
  emit("click", event);
  if (
    !props.newTab &&
    router &&
    targetLocation.value &&
    !event.defaultPrevented &&
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  ) {
    event.preventDefault();
    void router.push(targetLocation.value);
  }
}
</script>

<template>
  <t-link
    v-if="isNavigable && appearance === 'link'"
    :href="resolvedHref"
    :target="anchorTarget"
    :rel="anchorRel"
    :theme="theme"
    :size="size"
    hover="color"
    :title="resolvedTitle"
    :aria-label="ariaLabel"
    :class="['jg-business-link', 'jg-business-link--link', { 'jg-mono-code': mono, 'jg-business-link--mono': mono }]"
    @click="handleClick"
  >
    <slot>{{ displayText }}</slot>
  </t-link>
  <a
    v-else-if="isNavigable"
    :href="resolvedHref"
    :target="anchorTarget"
    :rel="anchorRel"
    :title="resolvedTitle"
    :aria-label="ariaLabel"
    :class="[
      'jg-business-link',
      `jg-business-link--${appearance}`,
      `jg-business-link--${size}`,
      `jg-business-link--theme-${theme}`,
      { 'jg-mono-code': mono, 'jg-business-link--mono': mono }
    ]"
    @click="handleClick"
  >
    <slot>{{ displayText }}</slot>
  </a>
  <span
    v-else
    :title="resolvedTitle"
    :class="['jg-business-link--plain', { 'jg-mono-code': mono, 'jg-business-link--mono': mono }]"
  >
    <slot>{{ displayText }}</slot>
  </span>
</template>

<style scoped>
.jg-business-link {
  box-sizing: border-box;
  text-decoration: none;
  cursor: pointer;
}

.jg-business-link--link {
  font-weight: var(--jg-font-weight-medium);
}

.jg-business-link--link:hover {
  text-decoration: underline;
  text-underline-offset: 2px;
}

.jg-business-link--mono {
  display: inline-block;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  vertical-align: bottom;
}

.jg-business-link--mono :deep(.t-link__content) {
  display: inline-block;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  vertical-align: bottom;
}

.jg-business-link--button-primary,
.jg-business-link--button-outline,
.jg-business-link--button-text,
.jg-business-link--mobile-primary {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--jg-space-xs);
  height: var(--jg-layout-control-height);
  min-height: var(--jg-layout-control-height);
  padding: 0 var(--jg-space-md);
  border-radius: var(--jg-radius-control);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
  line-height: 1.25;
  white-space: nowrap;
}

.jg-business-link--small.jg-business-link--button-primary,
.jg-business-link--small.jg-business-link--button-outline,
.jg-business-link--small.jg-business-link--button-text {
  height: var(--jg-layout-control-height-sm);
  min-height: var(--jg-layout-control-height-sm);
  padding: 0 var(--jg-space-sm);
  font-size: var(--jg-font-size-meta);
}

.jg-business-link--button-primary {
  color: var(--jg-color-text-inverse);
  background: var(--jg-color-brand);
  border: var(--jg-border-width-base) solid var(--jg-color-brand);
}

.jg-business-link--button-primary:hover {
  background: var(--jg-color-brand-hover);
  border-color: var(--jg-color-brand-hover);
}

.jg-business-link--button-primary:active {
  background: var(--jg-color-brand-active);
  border-color: var(--jg-color-brand-active);
}

.jg-business-link--button-outline {
  color: var(--jg-color-text-primary);
  background: var(--jg-color-bg-surface);
  border: var(--jg-border-width-base) solid var(--jg-color-border-strong);
}

.jg-business-link--button-outline:hover {
  color: var(--jg-color-brand);
  border-color: var(--jg-color-brand);
  background: var(--jg-color-bg-muted);
}

.jg-business-link--button-text {
  padding-inline: var(--jg-space-xs);
  color: var(--jg-color-brand);
  background: transparent;
  border: var(--jg-border-width-base) solid transparent;
}

.jg-business-link--button-text:hover {
  color: var(--jg-color-brand-hover);
  background: var(--jg-color-bg-brand-soft);
}

.jg-business-link--mobile-primary {
  height: auto;
  min-height: 44px;
  padding: 0 var(--jg-space-md);
  color: var(--jg-color-brand);
  background: var(--jg-color-bg-brand-soft);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
}

.jg-business-link--mobile-primary.jg-business-link--theme-default {
  color: var(--jg-color-text-primary);
  background: var(--jg-color-bg-surface);
}

.jg-business-link--block {
  display: block;
  width: 100%;
  color: inherit;
}

.jg-business-link:focus-visible {
  outline: var(--jg-border-width-accent) solid var(--jg-color-focus-outline);
  outline-offset: 2px;
}

.jg-business-link--plain {
  color: inherit;
}

@media (max-width: 767px), (pointer: coarse) {
  .jg-business-link--button-primary,
  .jg-business-link--button-outline,
  .jg-business-link--button-text {
    min-height: 44px;
    min-width: 44px;
    height: auto;
  }

  .jg-business-link--link:not(.jg-business-link--mono) {
    position: relative;
  }

  .jg-business-link--link:not(.jg-business-link--mono)::before {
    content: "";
    position: absolute;
    inset: 50% auto auto 50%;
    min-width: 44px;
    width: 100%;
    min-height: 44px;
    transform: translate(-50%, -50%);
  }
}
</style>
