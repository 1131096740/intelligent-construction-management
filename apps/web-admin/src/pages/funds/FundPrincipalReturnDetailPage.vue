<script setup lang="ts">
import { computed } from "vue";
import { useRoute } from "vue-router";
import ApprovalProgressPanel from "../../components/ApprovalProgressPanel.vue";
import JgWorkbenchShell from "../../components/JgWorkbenchShell.vue";
import FundPrincipalReturns from "./FundPrincipalReturns.vue";

const route = useRoute();
const applicationId = computed(() => String(route.params.applicationId));
</script>

<template>
  <JgWorkbenchShell
    title="垫资本金归还"
    back-to="/资金账户"
    back-label="← 返回资金账户"
    skeleton="detail"
  >
    <FundPrincipalReturns
      :key="applicationId"
      :application-id="applicationId"
    />
    <ApprovalProgressPanel
      v-if="applicationId"
      business-type="registered_principal_return"
      :business-id="applicationId"
    />
  </JgWorkbenchShell>
</template>
