<template>
  <section class="payment-list-page jg-responsive-ledger">
    <FullPaymentLedgerPanel
      :can-export-ledger="canExportLedger"
      :initial-payment-query="initialPaymentQuery"
    />
  </section>
</template>

<script setup lang="ts">
import { computed } from "vue";
import { useRoute } from "vue-router";
import { useAuthStore } from "../../auth/auth.store";
import { canExportContractSettlementLedger } from "../business-readonly-access";
import FullPaymentLedgerPanel from "./components/FullPaymentLedgerPanel.vue";

const route = useRoute();
const auth = useAuthStore();

const canExportLedger = computed(() =>
  canExportContractSettlementLedger(auth.user?.roleKeys ?? [])
);

const initialPaymentQuery = computed(() => {
  const raw = route.query.payment;
  if (Array.isArray(raw)) {
    const first = raw.find((item) => typeof item === "string" && item.trim().length > 0);
    return typeof first === "string" ? first.trim() : "";
  }
  return typeof raw === "string" ? raw.trim() : "";
});
</script>
