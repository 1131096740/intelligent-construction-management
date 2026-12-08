<script setup lang="ts">
withDefaults(
  defineProps<{
    loading?: boolean;
    loadingLabel?: string;
    loadingDescription?: string;
    skeletonTabCount?: number;
    skeletonGridCount?: number;
  }>(),
  {
    loading: false,
    loadingLabel: "正在读取业务详情",
    loadingDescription: "",
    skeletonTabCount: 6,
    skeletonGridCount: 6
  }
);
</script>

<template>
  <section class="jg-approval-detail-shell">
    <slot name="header" />

    <section
      v-if="loading"
      class="detail-loading-skeleton"
      :aria-label="loadingLabel"
      aria-busy="true"
    >
      <div class="detail-loading-skeleton__tabs">
        <span
          v-for="tab in skeletonTabCount"
          :key="tab"
        />
      </div>
      <div class="detail-loading-skeleton__panel">
        <span class="detail-loading-skeleton__title" />
        <span class="detail-loading-skeleton__text" />
        <div class="detail-loading-skeleton__grid">
          <span
            v-for="item in skeletonGridCount"
            :key="item"
          />
        </div>
      </div>
      <p v-if="loadingDescription">
        {{ loadingDescription }}
      </p>
    </section>

    <slot />
  </section>
</template>
