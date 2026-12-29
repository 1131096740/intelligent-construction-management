<script setup lang="ts">
import {
  navigationEntryRoleKeys,
  type RoleKey
} from "@jiangkong/shared-domain";
import { computed } from "vue";
import { useAuthStore } from "../../auth/auth.store";
import JgResultState from "../../components/JgResultState.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgWorkbenchShell from "../../components/JgWorkbenchShell.vue";
import { canExportContractSettlementLedger } from "../business-readonly-access";
import FullSettlementLedgerPanel from "./components/FullSettlementLedgerPanel.vue";

const FULL_SETTLEMENT_LEDGER_ROLE_SET = computed(
  () => new Set<RoleKey>(navigationEntryRoleKeys("ledger_settlement") ?? [])
);

const auth = useAuthStore();
const roleKeys = computed(() => auth.user?.roleKeys ?? []);
const canReadFullSettlementLedger = computed(() =>
  roleKeys.value.some((role) => FULL_SETTLEMENT_LEDGER_ROLE_SET.value.has(role))
);
const canExportLedger = computed(() =>
  canExportContractSettlementLedger(roleKeys.value)
);
</script>

<template>
  <section
    v-if="canReadFullSettlementLedger"
    class="signed-settlement-ledger-page jg-responsive-ledger"
  >
    <FullSettlementLedgerPanel :can-export-ledger="canExportLedger" />
  </section>

  <JgWorkbenchShell
    v-else
    title="结算台账"
  >
    <section class="jg-ledger-card settlement-ledger-restricted">
      <JgResultState
        empty-title="当前岗位无权读取项目级结算金额台账"
        empty-description="您可前往「结算工作台」查看与本人发起或参与审批相关的结算办理记录。"
      />
      <div class="settlement-ledger-restricted__action">
        <JgBusinessRecordLink
          to="/结算工作台"
          appearance="button-outline"
          size="small"
          label="前往结算工作台"
        />
      </div>
    </section>
  </JgWorkbenchShell>
</template>

<style scoped>
.settlement-ledger-restricted {
  padding: var(--jg-space-lg);
  display: grid;
  gap: var(--jg-space-md);
  justify-items: center;
}

.settlement-ledger-restricted__action {
  display: flex;
  justify-content: center;
}
</style>
