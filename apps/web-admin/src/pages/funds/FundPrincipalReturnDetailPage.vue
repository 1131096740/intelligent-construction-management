<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useRoute } from "vue-router";
import ApprovalProgressPanel from "../../components/ApprovalProgressPanel.vue";
import JgWorkbenchShell from "../../components/JgWorkbenchShell.vue";
import FundPrincipalReturns from "./FundPrincipalReturns.vue";

const route = useRoute();
const applicationId = computed(() => String(route.params.applicationId ?? ""));
const canReturnToPrevious = ref(false);
const progressRefreshKey = ref(0);

watch(applicationId, () => {
  canReturnToPrevious.value = false;
  progressRefreshKey.value += 1;
});

function handleApprovalCompleted() {
  canReturnToPrevious.value = false;
  progressRefreshKey.value += 1;
}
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
      :can-return-to-previous="canReturnToPrevious"
      @approval-completed="handleApprovalCompleted"
    />
    <ApprovalProgressPanel
      v-if="applicationId"
      business-type="registered_principal_return"
      :business-id="applicationId"
      :refresh-key="`${applicationId}:${progressRefreshKey}`"
      @loaded="canReturnToPrevious = Boolean($event?.canReturnToPrevious)"
    />
  </JgWorkbenchShell>
</template>
