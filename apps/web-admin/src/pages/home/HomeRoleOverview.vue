<script setup lang="ts">
import JgNavIcon from "../../components/JgNavIcon.vue";
import type { RoleHomeProfile } from "./home-role-profile";

defineProps<{
  profile: RoleHomeProfile;
  userName: string;
}>();
</script>

<template>
  <section
    class="home-role-overview jg-surface-panel"
    :data-persona="profile.persona"
    aria-labelledby="home-role-overview-title"
  >
    <div class="home-role-overview__top">
      <div class="home-role-overview__intro">
        <div class="home-role-overview__eyebrow">
          <t-tag
            size="small"
            variant="light"
            :theme="profile.isOpsOnly ? 'warning' : 'primary'"
          >
            {{ profile.badge }}
          </t-tag>
          <span
            v-if="userName"
            class="home-role-overview__greeting"
          >你好，{{ userName }}</span>
        </div>
        <p
          id="home-role-overview-title"
          class="home-role-overview__title"
        >
          {{ profile.title }}
        </p>
        <p class="home-role-overview__subtitle">
          {{ profile.subtitle }}
        </p>
      </div>
    </div>

    <div
      v-if="profile.quickActions.length"
      class="home-role-overview__actions"
      aria-label="本岗位常用入口"
    >
      <router-link
        v-for="action in profile.quickActions"
        :key="action.path"
        :to="action.path"
        class="home-role-action"
      >
        <span class="home-role-action__icon">
          <JgNavIcon :name="action.icon" :size="18" />
        </span>
        <span class="home-role-action__body">
          <strong>{{ action.label }}</strong>
          <small>{{ action.description }}</small>
        </span>
        <JgNavIcon
          class="home-role-action__arrow"
          name="chevron-right"
          :size="15"
        />
      </router-link>
    </div>
  </section>
</template>

<style scoped>
.home-role-overview {
  display: grid;
  gap: var(--jg-space-md);
  padding: var(--jg-space-lg);
  min-width: 0;
}
.home-role-overview__top {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--jg-space-md) var(--jg-space-xl);
}
.home-role-overview__intro {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
  flex: 1 1 280px;
}
.home-role-overview__eyebrow {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}
.home-role-overview__greeting {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}
.home-role-overview__title {
  margin: 0;
  font-size: var(--jg-font-size-section-title);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
  line-height: var(--jg-line-height-title);
}
.home-role-overview__subtitle {
  margin: 0;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
  line-height: var(--jg-line-height-body);
}
.home-role-overview__actions {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(220px, 100%), 1fr));
  gap: var(--jg-space-sm);
}
.home-role-action {
  display: flex;
  align-items: center;
  gap: var(--jg-space-sm-plus);
  min-width: 0;
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-surface);
  text-decoration: none;
  color: var(--jg-color-text-primary);
  transition: border-color var(--jg-transition-fast), background-color var(--jg-transition-fast);
}
.home-role-action:hover {
  border-color: var(--jg-color-brand);
  background: var(--jg-color-bg-brand-soft);
}
.home-role-action:focus-visible {
  outline: var(--jg-border-width-accent) solid var(--jg-color-focus-outline);
  outline-offset: 2px;
}
.home-role-action__icon {
  display: grid;
  place-items: center;
  flex: 0 0 auto;
  inline-size: 36px;
  block-size: 36px;
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
  color: var(--jg-color-brand);
}
.home-role-action:hover .home-role-action__icon {
  background: var(--jg-color-bg-surface);
}
.home-role-action__body {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
  flex: 1 1 auto;
}
.home-role-action__body strong {
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
  color: var(--jg-color-text-primary);
  line-height: var(--jg-line-height-title);
}
.home-role-action__body small {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-tertiary);
  line-height: var(--jg-line-height-compact);
}
.home-role-action__arrow {
  flex: 0 0 auto;
  color: var(--jg-color-text-tertiary);
}
.home-role-action:hover .home-role-action__arrow {
  color: var(--jg-color-brand);
}
@media (max-width: 1023px), (pointer: coarse) {
  .home-role-action {
    min-height: 44px;
  }
}
</style>
