<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import BusinessPageHeader from "../../components/BusinessPageHeader.vue";
import { centsTextToYuanText } from "../../lib/money";
import {
  fetchGlobalInvoiceCapabilities,
  fetchGlobalInvoiceEvidenceRepairImpacts,
  fetchGlobalInvoices,
  type GlobalInvoiceEvidenceRepairImpact,
  type GlobalInvoiceOption
} from "../../api/global-invoice.api";
import { formatUnknownApiError } from "../../api/error-message";

const loading = ref(true);
const message = ref("");
const canReadHistory = ref(false);
const globalInvoices = ref<GlobalInvoiceOption[]>([]);
const evidenceRepairImpacts = ref<GlobalInvoiceEvidenceRepairImpact[]>([]);

const invoiceColumns = [
  { colKey: "sellerName", title: "销售方名称", minWidth: 180 },
  { colKey: "identifier", title: "发票号/凭证号", minWidth: 150 },
  { colKey: "issueDate", title: "开票日期", width: 120 },
  { colKey: "directionLabel", title: "方向", width: 88 },
  { colKey: "amountText", title: "价税合计（元）", width: 140 },
  { colKey: "statusLabel", title: "状态", width: 100 },
  { colKey: "allocationCount", title: "历史分配笔数", width: 120 }
];

const impactColumns = [
  { colKey: "sellerName", title: "原发票销售方", minWidth: 160 },
  { colKey: "identifier", title: "原发票编号", minWidth: 140 },
  { colKey: "invalidatedAmountText", title: "受影响金额（元）", width: 150 },
  { colKey: "reasonCode", title: "触发原因", minWidth: 150 },
  { colKey: "resolutionStatus", title: "修复状态", width: 110 }
];

const invoiceDirectionLabel = (direction: string | null) => {
  if (direction === "inbound") return "进项";
  if (direction === "outbound") return "销项";
  return "未标注";
};

const invoiceStatusLabel = (status: string) => {
  if (status === "active") return "有效";
  if (status === "voided") return "已作废";
  if (status === "red_offset") return "已红冲";
  return status;
};

const invoiceRows = computed(() =>
  globalInvoices.value.map((invoice) => ({
    id: invoice.id,
    sellerName: invoice.sellerName,
    identifier: invoice.invoiceNumber || invoice.externalIdentifier || invoice.invoiceCode || "未显示编号",
    issueDate: invoice.issueDate,
    directionLabel: invoiceDirectionLabel(invoice.direction),
    amountText: centsTextToYuanText(invoice.totalAmountCents),
    statusLabel: invoiceStatusLabel(invoice.status),
    allocationCount: `${invoice.allocations.length} 笔`
  }))
);

const impactRows = computed(() =>
  evidenceRepairImpacts.value.map((impact) => ({
    id: impact.id,
    sellerName: impact.invalidatedInvoice?.sellerName ?? "历史原发票",
    identifier:
      impact.invalidatedInvoice?.invoiceNumber ||
      impact.invalidatedInvoice?.externalIdentifier ||
      impact.invalidatedInvoice?.invoiceCode ||
      "未显示编号",
    invalidatedAmountText: centsTextToYuanText(impact.invalidatedAmountCents),
    reasonCode: impact.reasonCode,
    resolutionStatus: impact.resolution ? "已解决" : "待修复"
  }))
);

const unresolvedImpactCount = computed(() => evidenceRepairImpacts.value.filter((impact) => !impact.resolution).length);
const resolvedImpactCount = computed(() => evidenceRepairImpacts.value.filter((impact) => Boolean(impact.resolution)).length);

onMounted(async () => {
  loading.value = true;
  message.value = "";
  try {
    const capability = await fetchGlobalInvoiceCapabilities();
    canReadHistory.value = capability.create || capability.correct;
    if (!canReadHistory.value) {
      message.value = "当前账号无权查看历史全局发票记录。";
      return;
    }
    const [invoices, impacts] = await Promise.all([
      fetchGlobalInvoices(),
      fetchGlobalInvoiceEvidenceRepairImpacts()
    ]);
    globalInvoices.value = invoices;
    evidenceRepairImpacts.value = impacts;
  } catch (error) {
    message.value = formatUnknownApiError(error, "加载历史全局发票记录失败");
  } finally {
    loading.value = false;
  }
});
</script>

<template>
  <section class="global-invoice-workbench jg-responsive-flow">
    <BusinessPageHeader title="历史全局发票记录" />
    <t-alert
      theme="warning"
      title="旧版全局发票登记与清分分配写入口已停用"
      message="本页面仅保留历史全局发票与发票证据修复记录的只读查看与审计追溯，不再支持新增、分配、作废、红字、重开或修复写入。"
    />
    <p v-if="message" class="result-message" role="status">{{ message }}</p>
    <t-card title="历史全局发票清单" class="panel">
      <t-table
        v-if="invoiceRows.length > 0"
        row-key="id"
        :data="invoiceRows"
        :columns="invoiceColumns"
        :loading="loading"
        size="small"
      />
      <t-empty v-else :description="loading ? '正在加载历史全局发票记录…' : '暂无历史全局发票记录'" />
    </t-card>
    <t-card title="历史发票证据修复状态" class="panel">
      <section class="status-strip" aria-label="发票证据修复状态">
        <t-tag theme="warning">待修复 {{ unresolvedImpactCount }} 项</t-tag>
        <t-tag theme="success">已解决 {{ resolvedImpactCount }} 项</t-tag>
      </section>
      <t-table
        v-if="impactRows.length > 0"
        row-key="id"
        :data="impactRows"
        :columns="impactColumns"
        :loading="loading"
        size="small"
      />
      <t-empty v-else :description="loading ? '正在加载历史发票证据修复记录…' : '暂无发票证据待修复记录'" />
    </t-card>
  </section>
</template>

<style scoped>
.global-invoice-workbench {
  display: grid;
  gap: var(--jg-space-lg);
  max-width: var(--jg-layout-detail-max-width);
}
.panel { min-width: 0; }
.status-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
  margin-bottom: var(--jg-space-md);
  color: var(--jg-color-text-secondary);
}
.result-message { margin: 0; overflow-wrap: anywhere; }
</style>
