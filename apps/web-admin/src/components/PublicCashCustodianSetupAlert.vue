<script setup lang="ts">
import { useRouter } from "vue-router";
import { openRouteInNewTab } from "../lib/new-tab-navigation";

const props = withDefaults(
  defineProps<{
    visible?: boolean;
    actionContext?: string;
    buttonLabel?: string;
    inlineAction?: boolean;
  }>(),
  {
    visible: false,
    actionContext: "登记公共现金实付",
    buttonLabel: "前往确认首任保管人",
    inlineAction: false
  }
);

const emit = defineEmits<{
  action: [];
}>();

const router = useRouter();

function handleAction() {
  if (props.inlineAction) {
    emit("action");
    return;
  }
  openRouteInNewTab(router, { path: "/资金账户", query: { tab: "handover" } });
}
</script>

<template>
  <t-alert
    v-if="visible"
    class="public-cash-custodian-alert"
    theme="warning"
    :message="`公共现金尚未确认首任保管人，请先在「资金账户 → 现金保管交接」确认首任保管人后，即可${actionContext}。`"
  >
    <template #operation>
      <t-button
        size="small"
        variant="text"
        theme="primary"
        @click="handleAction"
      >
        {{ buttonLabel }}
      </t-button>
    </template>
  </t-alert>
</template>

<style scoped>
.public-cash-custodian-alert {
  margin-bottom: var(--jg-space-sm);
}
</style>
