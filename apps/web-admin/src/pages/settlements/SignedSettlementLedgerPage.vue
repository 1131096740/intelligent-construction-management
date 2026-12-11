<script setup lang="ts">
import {
  CONTRACT_FULL_VIEW_GLOBAL_ROLE_KEYS,
  CONTRACT_FULL_VIEW_PROJECT_ROLE_KEYS,
  type RoleKey
} from "@jiangkong/shared-domain";
import { computed } from "vue";
import { useAuthStore } from "../../auth/auth.store";
import EmptyBusinessState from "../../components/EmptyBusinessState.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgWorkbenchShell from "../../components/JgWorkbenchShell.vue";
import { canExportContractSettlementLedger } from "../business-readonly-access";
import FullSettlementLedgerPanel from "./components/FullSettlementLedgerPanel.vue";

const FULL_SETTLEMENT_LEDGER_ROLE_SET = new Set<RoleKey>([
  ...CONTRACT_FULL_VIEW_GLOBAL_ROLE_KEYS,
  ...CONTRACT_FULL_VIEW_PROJECT_ROLE_KEYS
]);

const auth = useAuthStore();
const roleKeys = computed(() => auth.user?.roleKeys ?? []);
const canReadFullSettlementLedger = computed(() =>
  roleKeys.value.some((role) => FULL_SETTLEMENT_LEDGER_ROLE_SET.has(role))
);
const canExportLedger = computed(() =>
  canExportContractSettlementLedger(roleKeys.value)
);
const canRegisterSignedSettlement = computed(() =>
  roleKeys.value.some((role) => role === "contract_staff" || role === "contract_director")
);
</script>

<template>
  <JgWorkbenchShell title="结算台账">
    <template #actions>
      <JgBusinessRecordLink
        v-if="canRegisterSignedSettlement"
        to="/结算工作台/已签登记"
        appearance="button-primary"
        size="small"
        label="已签结算登记"
      />
    </template>

    <FullSettlementLedgerPanel
      v-if="canReadFullSettlementLedger"
      :can-export-ledger="canExportLedger"
    />

    <section
      v-else
      class="jg-ledger-card settlement-ledger-restricted"
    >
      <EmptyBusinessState
        title="当前岗位无权读取项目级结算金额台账"
        description="您可前往「结算工作台」查看与本人发起或参与审批相关的结算办理记录。"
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
