<template>
  <section class="template-library">
    <BusinessPageHeader title="合同模板库" />
    <ContractRichTemplateStudioPanel v-if="canManageRichTemplates" />
    <t-alert
      v-else
      theme="info"
      message="请联系合同部主管维护合同正文模板。"
    />
  </section>
</template>

<script setup lang="ts">
import { computed } from "vue";
import { useAuthStore } from "../../auth/auth.store";
import BusinessPageHeader from "../../components/BusinessPageHeader.vue";
import ContractRichTemplateStudioPanel from "./ContractRichTemplateStudioPanel.vue";

const auth = useAuthStore();
const canManageRichTemplates = computed(() =>
  auth.user?.globalRoleKeys.some(role => role === "contract_director" || role === "super_admin") ?? false
);
</script>

<style scoped>
.template-library {
  display: grid;
  gap: var(--jg-space-lg);
  min-width: 0;
}
</style>
