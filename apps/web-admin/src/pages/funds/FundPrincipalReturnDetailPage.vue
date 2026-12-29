<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import {
  fetchPrincipalReturns,
  type PrincipalReturnApplication,
  type PrincipalReturnSource
} from "../../api/fund-principal-return.api";
import ApprovalProgressPanel from "../../components/ApprovalProgressPanel.vue";
import type { BusinessSummaryTone } from "../../components/business-status-summary.config";
import JgDetailHeader, {
  type JgDetailHeaderKpiItem,
  type JgDetailHeaderPartyFact
} from "../../components/JgDetailHeader.vue";
import JgWorkbenchShell from "../../components/JgWorkbenchShell.vue";
import { formatBeijingDateTime } from "../../lib/date-display";
import FundPrincipalReturns from "./FundPrincipalReturns.vue";

const route = useRoute();
const router = useRouter();
const applicationId = computed(() => String(route.params.applicationId ?? ""));
const canReturnToPrevious = ref(false);
const progressRefreshKey = ref(0);
const matchedEntry = ref<{
  source: PrincipalReturnSource;
  application: PrincipalReturnApplication;
} | null>(null);
let headerRequestSeq = 0;

const STATUS_LABELS: Record<PrincipalReturnApplication["status"], string> = {
  draft: "草稿",
  abandoned: "已放弃",
  pending: "审批中",
  approved: "已批准待付",
  partially_paid: "部分已付",
  paid: "已付清",
  rejected: "已驳回",
  withdrawn: "已撤回"
};

const SOURCE_KIND_LABELS: Record<PrincipalReturnSource["sourceKind"], string> = {
  advance_receipt: "垫资借款入账",
  payment_advance: "项目付款垫资",
  proxy_payment: "代付本金"
};

async function loadHeaderSummary() {
  const targetId = applicationId.value;
  const seq = ++headerRequestSeq;
  if (!targetId) {
    matchedEntry.value = null;
    return;
  }
  try {
    const model = await fetchPrincipalReturns(() => seq === headerRequestSeq && targetId === applicationId.value);
    if (seq !== headerRequestSeq || targetId !== applicationId.value) return;
    for (const source of model.items) {
      const application = source.applications.find((item) => item.id === targetId);
      if (application) {
        matchedEntry.value = { source, application };
        return;
      }
    }
    matchedEntry.value = null;
  } catch {
    if (seq === headerRequestSeq) {
      matchedEntry.value = null;
    }
  }
}

const headerStatusLabel = computed(() => {
  const status = matchedEntry.value?.application.status;
  return status ? STATUS_LABELS[status] : "查看详情";
});

const headerStatusTone = computed<BusinessSummaryTone>(() => {
  const status = matchedEntry.value?.application.status;
  if (status === "paid") return "success";
  if (status === "pending" || status === "approved" || status === "partially_paid") return "warning";
  if (status === "rejected" || status === "withdrawn") return "danger";
  return "default";
});

const headerEyebrowItems = computed<string[]>(() => {
  const entry = matchedEntry.value;
  if (!entry) return ["资金账户", "待归还本金"];
  return [
    entry.source.projectName || "公司统筹",
    SOURCE_KIND_LABELS[entry.source.sourceKind]
  ].filter(Boolean);
});

const headerPartyFacts = computed<JgDetailHeaderPartyFact[]>(() => {
  const entry = matchedEntry.value;
  if (!entry) return [];
  return [
    { label: "所属项目", value: entry.source.projectName || "公司统筹 / 未指定项目" },
    { label: "原出资方（收款方）", value: entry.source.contributorName },
    { label: "本金来源", value: SOURCE_KIND_LABELS[entry.source.sourceKind] }
  ];
});

const headerKpiItems = computed<JgDetailHeaderKpiItem[]>(() => {
  const entry = matchedEntry.value;
  if (!entry) return [];
  const { application, source } = entry;
  const targetAmount = application.approvedYuan ?? application.requestedYuan;
  const items: JgDetailHeaderKpiItem[] = [
    {
      label: application.approvedYuan ? "批准归还本金" : "申请归还本金",
      value: targetAmount,
      isHero: true,
      tone: "outflow"
    },
    {
      label: "累计已归还",
      value: application.paidYuan
    }
  ];
  if (source.remainingPrincipalYuan) {
    items.push({
      label: "原垫资剩余待还",
      value: source.remainingPrincipalYuan
    });
  }
  return items;
});

const headerCurrentNode = computed(() => {
  const status = matchedEntry.value?.application.status;
  if (status === "pending") return "审批办理中";
  if (status === "approved" || status === "partially_paid") return "待财务实付登记";
  if (status === "paid") return "已全额归还";
  if (status === "draft") return "草稿待提交";
  return headerStatusLabel.value;
});

const headerNextStep = computed(() => {
  const status = matchedEntry.value?.application.status;
  if (status === "pending") return "核对原出资方与归还金额后完成审批";
  if (status === "approved" || status === "partially_paid") return "由财务人员选择付款账户登记实际归还";
  if (status === "paid") return "本金已付清，流水与凭证可随时查阅";
  if (status === "draft") return "完善内容后重新提交审批或放弃草稿";
  return "历史记录已保留完整留痕";
});

const headerShortClosedMessage = computed(() => {
  const app = matchedEntry.value?.application;
  if (!app || (!app.closedShortAt && !app.closedShortReason)) return "";
  const parts = [
    app.status === "withdrawn" || app.status === "abandoned"
      ? "本归还申请已整单作废"
      : "已按实结清并作废剩余未付本金"
  ];
  if (app.closedShortReason?.trim()) parts.push(`原因：${app.closedShortReason.trim()}`);
  if (app.closedShortAt) parts.push(`时间：${formatBeijingDateTime(app.closedShortAt, { seconds: true })}`);
  return parts.join(" · ");
});

watch(applicationId, () => {
  canReturnToPrevious.value = false;
  progressRefreshKey.value += 1;
  matchedEntry.value = null;
  void loadHeaderSummary();
});

function handleApprovalCompleted() {
  canReturnToPrevious.value = false;
  progressRefreshKey.value += 1;
  void loadHeaderSummary();
}

onMounted(() => {
  void loadHeaderSummary();
});

onBeforeUnmount(() => {
  headerRequestSeq += 1;
});
</script>

<template>
  <JgWorkbenchShell
    title="垫资本金归还"
    back-to="/资金账户?tab=principal-returns"
    back-label="← 返回资金账户"
    skeleton="detail"
  >
    <template #header>
      <JgDetailHeader
        collapsible
        :business-code="matchedEntry?.source.code || applicationId || '垫资本金归还'"
        :title="matchedEntry ? `垫资本金归还 · ${matchedEntry.source.contributorName}` : '垫资本金归还详情'"
        :status="headerStatusLabel"
        :status-tone="headerStatusTone"
        :eyebrow-items="headerEyebrowItems"
        :subtitle="matchedEntry?.application.reason || '垫资本金归还申请审批、实际付款登记与冲销留痕'"
        :party-facts="headerPartyFacts"
        :kpi-items="headerKpiItems"
        :owner="matchedEntry?.source.contributorName || '财务经办'"
        :current-node="headerCurrentNode"
        :next-step="headerNextStep"
        back-to="/资金账户?tab=principal-returns"
        back-label="返回资金账户"
      >
        <template #actions>
          <t-button
            variant="outline"
            size="small"
            @click="router.push('/资金账户?tab=principal-returns')"
          >
            返回资金账户
          </t-button>
        </template>
      </JgDetailHeader>
    </template>
    <t-alert
      v-if="headerShortClosedMessage"
      theme="info"
      :message="headerShortClosedMessage"
    />
    <FundPrincipalReturns
      :key="applicationId"
      :application-id="applicationId"
      :can-return-to-previous="canReturnToPrevious"
      @mutated="handleApprovalCompleted"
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
