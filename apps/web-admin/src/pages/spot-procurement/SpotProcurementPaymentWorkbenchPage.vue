<script setup lang="ts">
// Deprecated compatibility wrapper: SpotProcurementWorkbenchPage now embeds
// components/SpotProcurementPaymentTabPanel directly. Kept as a thin shim until
// P1-5 removes its registry entry from scripts/check-ui-rules.mjs.
import SpotProcurementPaymentTabPanel from "./components/SpotProcurementPaymentTabPanel.vue";
</script>

<template>
  <SpotProcurementPaymentTabPanel />
</template>
