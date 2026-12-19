<script setup lang="ts">
import type { ProjectOptionReadModel } from "../../api/core-flow-read.api";
import JgNavIcon from "../../components/JgNavIcon.vue";

withDefaults(
  defineProps<{
    projects: readonly ProjectOptionReadModel[];
    loading: boolean;
    errorMessage: string;
    canOpen?: boolean;
  }>(),
  { canOpen: true }
);
const emit = defineEmits<{ open: [projectId: string] }>();
</script>

<template>
  <section
    class="home-projects jg-surface-panel"
    aria-labelledby="home-projects-title"
  >
    <header class="jg-panel-header">
      <h2 id="home-projects-title">
        我的项目
      </h2>
      <span v-if="!loading && !errorMessage" class="home-projects__count">{{ projects.length }} 个项目</span>
    </header>

    <p
      v-if="errorMessage"
      class="home-projects__hint home-projects__hint--muted"
    >
      {{ errorMessage }}
    </p>

    <p
      v-else-if="loading"
      class="home-projects__hint"
    >
      正在读取项目…
    </p>

    <p
      v-else-if="!projects.length"
      class="home-projects__hint"
    >
      暂无项目
    </p>

    <ul
      v-else
      class="home-projects__grid"
    >
      <li
        v-for="project in projects"
        :key="project.id"
      >
        <t-button
          v-if="canOpen"
          variant="text"
          class="home-projects__card"
          @click="emit('open', project.id)"
        >
          <span class="home-projects__row">
            <JgNavIcon class="home-projects__icon" name="project" :size="15" />
            <span class="home-projects__meta">
              <strong>{{ project.name }}</strong>
              <small class="jg-mono-code">{{ project.code }}</small>
            </span>
            <JgNavIcon class="home-projects__arrow" name="chevron-right" :size="14" />
          </span>
        </t-button>
        <div
          v-else
          class="home-projects__card home-projects__card--readonly"
        >
          <span class="home-projects__row">
            <JgNavIcon class="home-projects__icon" name="project" :size="15" />
            <span class="home-projects__meta">
              <strong>{{ project.name }}</strong>
              <small class="jg-mono-code">{{ project.code }}</small>
            </span>
            <t-tag
              size="small"
              variant="light"
              theme="default"
              class="home-projects__readonly-tag"
            >
              已参与
            </t-tag>
          </span>
        </div>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.home-projects {
  display: grid;
  min-width: 0;
  overflow: hidden;
}
.home-projects__count {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  font-variant-numeric: tabular-nums;
}
.home-projects__hint {
  margin: 0;
  padding: var(--jg-space-lg);
  color: var(--jg-color-text-secondary);
}
.home-projects__hint--muted { color: var(--jg-color-text-tertiary); }
.home-projects__grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(300px, 100%), 1fr));
  gap: var(--jg-space-sm);
  margin: 0;
  padding: var(--jg-space-md);
  list-style: none;
  background: var(--jg-color-bg-surface);
}
.home-projects__grid li {
  background: var(--jg-color-bg-surface);
  border: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
  border-radius: var(--jg-radius-control);
  min-width: 0;
  overflow: hidden;
}
.home-projects__card {
  width: 100%;
  min-height: 48px;
  height: auto;
  padding: var(--jg-space-sm-plus) var(--jg-space-lg);
  text-align: left;
  white-space: normal;
  border-radius: 0;
}
.home-projects__card:hover {
  background: var(--jg-color-bg-muted);
}
.home-projects__card--readonly {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  cursor: default;
}
.home-projects__card--readonly:hover {
  background: var(--jg-color-bg-surface);
}
.home-projects__card :deep(.t-button__text) { width: 100%; }
.home-projects__row {
  display: flex;
  align-items: center;
  gap: var(--jg-space-sm);
  width: 100%;
  min-width: 0;
}
.home-projects__meta {
  display: grid;
  gap: var(--jg-space-xs);
  flex: 1 1 auto;
  min-width: 0;
}
.home-projects__icon { color: var(--jg-color-text-tertiary); flex-shrink: 0; }
.home-projects__card strong {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  line-height: 1.4;
}
.home-projects__card small {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-regular);
  flex-shrink: 0;
  white-space: nowrap;
}
.home-projects__readonly-tag {
  flex-shrink: 0;
}
.home-projects__arrow {
  margin-inline-start: auto;
  color: var(--jg-color-text-tertiary);
  flex-shrink: 0;
}
.home-projects__card:not(.home-projects__card--readonly):hover strong,
.home-projects__card:not(.home-projects__card--readonly):hover .home-projects__icon,
.home-projects__card:not(.home-projects__card--readonly):hover .home-projects__arrow {
  color: var(--jg-color-brand);
}
</style>
