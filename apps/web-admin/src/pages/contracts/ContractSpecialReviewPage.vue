<template>
  <JgWorkbenchShell
    title="合同专项核对"
    subtitle="面向单项目的疑似重复合同履约复核与历史口径只读预检。"
    back-to="/合同工作台"
    back-label="返回合同工作台"
    skeleton="ledger"
  >
    <ContractSpecialReviewPanel />
  </JgWorkbenchShell>
</template>

<script setup lang="ts">
import JgWorkbenchShell from "../../components/JgWorkbenchShell.vue";
import ContractSpecialReviewPanel from "./components/ContractSpecialReviewPanel.vue";
</script>
