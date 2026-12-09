<template>
  <section
    v-if="mode === 'related'"
    class="tab-content"
    aria-label="付款关联记录"
  >
    <section class="content-panel">
      <header class="section-heading">
        <div>
          <h2>业务链路</h2>
          <p>查看当前付款关联的合同、结算及其他业务记录。</p>
        </div>
      </header>
      <div class="chain-links">
        <t-link
          v-for="link in chainLinks"
          :key="link.to"
          theme="primary"
          @click="emit('open-chain-link', link.to)"
        >
          {{ link.label }}
        </t-link>
        <EmptyBusinessState
          v-if="!chainLinks.length"
          title="暂无关联记录"
          description="当前付款暂无可跳转的关联业务记录。"
        />
      </div>
    </section>
  </section>

  <section
    v-else
    class="tab-content"
    aria-label="付款审计"
  >
    <section class="content-panel">
      <header class="section-heading">
        <div>
          <h2>审批与办理时间线</h2>
          <p>这里展示当前付款详情返回的时间线；全量安全审计请进入审计台账。</p>
        </div>
        <t-button
          variant="outline"
          @click="emit('open-chain-link', '/audit')"
        >
          打开审计台账
        </t-button>
      </header>
      <ApprovalTimeline :items="approvalTimeline" />
    </section>
  </section>
</template>

<script setup lang="ts">
import type { PaymentLifecycleDetailReadModel } from "../../../api/core-flow-read.api";
import ApprovalTimeline from "../../../components/ApprovalTimeline.vue";
import EmptyBusinessState from "../../../components/EmptyBusinessState.vue";

defineProps<{
  mode: "related" | "audit";
  chainLinks: Array<{ label: string; to: string }>;
  approvalTimeline: PaymentLifecycleDetailReadModel["approvalTimeline"];
}>();

const emit = defineEmits<{
  "open-chain-link": [to: string];
}>();
</script>

<style scoped>
.chain-links {
  gap: var(--jg-space-md);
}
</style>
