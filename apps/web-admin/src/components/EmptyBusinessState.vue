<script setup lang="ts">
import { computed } from "vue";
import JgBusinessRecordLink from "./JgBusinessRecordLink.vue";
import {
  normalizeEmptyBusinessStateActions,
  type EmptyBusinessStateAction
} from "./empty-business-state.config";

const props = defineProps<{
  title: string;
  description: string;
  actions?: EmptyBusinessStateAction[];
}>();

const visibleActions = computed(() => normalizeEmptyBusinessStateActions(props.actions ?? []));
</script>

<template>
  <t-empty
    :title="title"
    :description="description"
  >
    <template #actions>
      <t-space v-if="visibleActions.length">
        <JgBusinessRecordLink
          v-for="action in visibleActions"
          :key="action.label"
          :to="action.to"
          :appearance="action.primary ? 'button-primary' : 'button-outline'"
          :label="action.label"
        />
      </t-space>
    </template>
  </t-empty>
</template>
