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
  <section
    :class="[
      'jg-approval-detail-shell',
      { 'jg-approval-detail-shell--with-mobile-sticky': Boolean($slots['mobile-sticky']) }
    ]"
  >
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

    <div
      v-if="$slots['mobile-sticky']"
      class="jg-approval-detail-shell__mobile-sticky"
    >
      <slot name="mobile-sticky" />
    </div>
  </section>
</template>

<style scoped>
.jg-approval-detail-shell {
  container-name: jg-page;
  container-type: inline-size;
}

.jg-approval-detail-shell__mobile-sticky {
  min-width: 0;
}

@media (max-width: 767px) {
  .jg-approval-detail-shell--with-mobile-sticky {
    padding-bottom: var(--jg-space-lg);
  }
}
</style>
