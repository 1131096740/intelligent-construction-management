<template>
  <section
    class="tab-content"
    aria-label="付款概览"
  >
    <section
      class="content-panel payment-core-card"
      aria-label="付款核心信息"
    >
      <header class="section-heading payment-core-card__head">
        <div>
          <h2>付款核心信息</h2>
        </div>
        <div
          v-if="headerMetaTags.length"
          class="payment-core-card__tags"
        >
          <t-tag
            v-for="tag in headerMetaTags"
            :key="`${tag.label}:${tag.value}`"
            size="small"
            :theme="tag.tone || 'default'"
            variant="light"
          >
            {{ tag.value }}
          </t-tag>
        </div>
      </header>

      <div
        v-if="hasPartiesBlock"
        class="payment-parties"
      >
        <section
          class="payment-party-box"
          aria-label="付款主体信息"
        >
          <h3>{{ isAffiliatePayment ? "甲方（施工企业付款主体）" : "甲方（付款主体）" }}</h3>
          <dl class="payment-party-facts">
            <div>
              <dt>付款主体</dt>
              <dd>{{ resolvedPayerCompanyName || "—" }}</dd>
            </div>
            <div v-if="resolvedProjectName">
              <dt>所属项目</dt>
              <dd>{{ resolvedProjectName }}</dd>
            </div>
            <div v-if="contractRelationshipLabel">
              <dt>合同分类</dt>
              <dd>{{ contractRelationshipLabel }}</dd>
            </div>
          </dl>
        </section>

        <section
          class="payment-party-box"
          aria-label="收款方信息"
        >
          <h3>乙方（收款方）</h3>
          <dl class="payment-party-facts">
            <div>
              <dt>收款单位</dt>
              <dd>{{ resolvedPayeeName || "—" }}</dd>
            </div>
            <div v-if="showDistinctAccountName">
              <dt>收款户名</dt>
              <dd>
                <JgCopyText
                  :text="resolvedPayeeAccountName"
                  label="收款户名"
                />
              </dd>
            </div>
            <div>
              <dt>开户行</dt>
              <dd>
                <JgCopyText
                  v-if="resolvedPayeeBankName"
                  :text="resolvedPayeeBankName"
                  label="开户行"
                />
                <span v-else>—</span>
              </dd>
            </div>
            <div>
              <dt>银行账号</dt>
              <dd>
                <JgCopyText
                  v-if="resolvedPayeeBankAccount"
                  :text="resolvedPayeeBankAccount"
                  label="收款银行账号"
                  mono
                />
                <span v-else>—</span>
              </dd>
            </div>
          </dl>
        </section>
      </div>

      <dl class="meta-grid payment-core-grid">
        <div v-if="resolvedProjectName && !hasPartiesBlock">
          <dt>所属项目</dt>
          <dd>{{ resolvedProjectName }}</dd>
        </div>

        <div
          v-if="contractDisplayText"
          class="payment-core-grid__contract"
        >
          <dt>关联合同</dt>
          <dd>
            <JgBusinessRecordLink
              v-if="contractRoute"
              :to="contractRoute"
              :label="contractDisplayText"
              :new-tab="true"
            />
            <span v-else>{{ contractDisplayText }}</span>
          </dd>
        </div>

        <div v-if="settlementBasisText">
          <dt>结算依据</dt>
          <dd>{{ settlementBasisText }}</dd>
        </div>

        <div v-if="resolvedApplicantName">
          <dt>经办人 / 申请人</dt>
          <dd>{{ resolvedApplicantName }}</dd>
        </div>

        <div v-if="formattedSubmittedAt">
          <dt>申请时间</dt>
          <dd>{{ formattedSubmittedAt }}</dd>
        </div>

        <div
          v-for="item in displayDetailItems"
          :key="item.label"
          :class="{ 'payment-core-grid__wide': item.wide }"
        >
          <dt>{{ item.label }}</dt>
          <dd :class="{ 'payment-agreement-text': item.multiline }">
            <JgCopyText
              v-if="isCopyablePaymentLabel(item.label)"
              :text="item.value"
              :label="item.label"
              :mono="isMonoPaymentLabel(item.label)"
            />
            <t-tag
              v-else-if="item.hasInvoiceConflict"
              size="small"
              variant="light"
              theme="warning"
            >
              {{ item.value }}
            </t-tag>
            <span v-else>{{ item.value }}</span>
          </dd>
        </div>
      </dl>
    </section>
  </section>
</template>

<script setup lang="ts">
import { computed } from "vue";
import JgBusinessRecordLink from "../../../components/JgBusinessRecordLink.vue";
import JgCopyText from "../../../components/JgCopyText.vue";
import { resolveInvoiceRequirementLabel } from "../../../components/JgInvoiceSlotCard.vue";
import { formatBeijingDateTime } from "../../../lib/date-display";
import {
  sanitizeOpeningSettlementDisplay,
  type PaymentDetailMetaItem
} from "../payment-detail.config";

const props = withDefaults(
  defineProps<{
    overviewMeta: PaymentDetailMetaItem[];
    baseInfo: Array<{ label: string; value: string }>;
    projectName?: string | null;
    contractCode?: string | null;
    contractName?: string | null;
    contractRoute?: string | null;
    payerCompanyName?: string | null;
    isAffiliatePayment?: boolean;
    payeeName?: string | null;
    payeeAccountName?: string | null;
    payeeBankName?: string | null;
    payeeBankAccount?: string | null;
    applicantName?: string | null;
    submittedAt?: string | null;
    paymentMatter?: string | null;
    amountCalculationExplanation?: string | null;
  }>(),
  {
    projectName: null,
    contractCode: null,
    contractName: null,
    contractRoute: null,
    payerCompanyName: null,
    isAffiliatePayment: false,
    payeeName: null,
    payeeAccountName: null,
    payeeBankName: null,
    payeeBankAccount: null,
    applicantName: null,
    submittedAt: null,
    paymentMatter: null,
    amountCalculationExplanation: null
  }
);

function findBaseValue(labels: readonly string[]): string {
  for (const label of labels) {
    const match = props.baseInfo.find((item) => item.label === label);
    if (match?.value?.trim()) return match.value.trim();
  }
  return "";
}

function isCopyablePaymentLabel(label: string) {
  return /(?:银行账号|账号|开户行|统一社会信用代码|税号|编号|单号)/.test(label);
}

function isMonoPaymentLabel(label: string) {
  return /(?:银行账号|账号|统一社会信用代码|税号|编号|单号)/.test(label);
}

const resolvedProjectName = computed(() =>
  props.projectName?.trim() || findBaseValue(["所属项目", "项目名称", "项目"])
);

const resolvedPayerCompanyName = computed(() =>
  props.payerCompanyName?.trim() ||
  findBaseValue(["施工企业（签约甲方）", "付款主体", "我方付款主体", "甲方"])
);

const resolvedPayeeName = computed(() =>
  props.payeeName?.trim() ||
  findBaseValue(["下游收款单位", "收款方", "收款方名称", "收款单位", "乙方"])
);

const resolvedPayeeAccountName = computed(() =>
  props.payeeAccountName?.trim() || findBaseValue(["收款户名", "账户名称"])
);

const showDistinctAccountName = computed(() =>
  Boolean(
    resolvedPayeeAccountName.value &&
    resolvedPayeeAccountName.value !== resolvedPayeeName.value
  )
);

const resolvedPayeeBankName = computed(() =>
  props.payeeBankName?.trim() || findBaseValue(["收款开户行", "开户行"])
);

const resolvedPayeeBankAccount = computed(() =>
  props.payeeBankAccount?.trim() || findBaseValue(["收款银行账号", "银行账号", "收款账号"])
);

const resolvedApplicantName = computed(() =>
  props.applicantName?.trim() || findBaseValue(["申请人", "经办人", "经办人 / 申请人"])
);

const formattedSubmittedAt = computed(() => {
  const raw = props.submittedAt?.trim();
  if (!raw) return "";
  return formatBeijingDateTime(raw);
});

const contractRelationshipLabel = computed(() =>
  props.overviewMeta.find((item) => item.label === "合同分类")?.value?.trim() || ""
);

const hasPartiesBlock = computed(() =>
  Boolean(
    resolvedPayerCompanyName.value ||
    resolvedPayeeName.value ||
    resolvedPayeeBankName.value ||
    resolvedPayeeBankAccount.value
  )
);

const contractDisplayText = computed(() => {
  const code = props.contractCode?.trim() || "";
  const name = props.contractName?.trim() || "";
  if (code && name) return `${code} · ${name}`;
  if (name) return name;
  if (code) return code;
  const fromBase = findBaseValue(["关联合同", "表外合同编号"]);
  if (fromBase) return sanitizeOpeningSettlementDisplay(fromBase);
  const fromMeta = props.overviewMeta.find((item) => item.label === "依据合同")?.value?.trim() ?? "";
  return fromMeta && fromMeta !== "原合同" ? fromMeta : "";
});

const settlementBasisText = computed(() => {
  const raw = findBaseValue(["关联结算", "已签结算依据", "关联表外结算"]);
  if (!raw) return "";
  return sanitizeOpeningSettlementDisplay(raw, props.contractCode);
});

const headerMetaTags = computed(() =>
  props.overviewMeta.filter(
    (item) =>
      item.value &&
      item.value !== "-" &&
      !["合同分类", "依据合同", "表外合同编号", "付款执行主体"].includes(item.label)
  )
);

const agreementText = computed(() =>
  props.baseInfo
    .filter((item) => item.label.includes("付款约定"))
    .map((item) => item.value)
    .join("；")
);

const DEDUPED_BASE_LABELS = new Set([
  "付款编号",
  "申请金额",
  "所属项目",
  "项目名称",
  "项目",
  "关联合同",
  "关联结算",
  "已签结算依据",
  "关联表外结算",
  "表外合同编号",
  "施工企业（签约甲方）",
  "付款主体",
  "我方付款主体",
  "下游收款单位",
  "收款方",
  "收款方名称",
  "收款单位",
  "收款户名",
  "账户名称",
  "收款开户行",
  "开户行",
  "收款银行账号",
  "银行账号",
  "收款账号",
  "申请人",
  "经办人",
  "经办人 / 申请人",
  "付款执行方式"
]);

const displayDetailItems = computed(() => {
  const result: Array<{
    label: string;
    value: string;
    wide: boolean;
    multiline: boolean;
    hasInvoiceConflict: boolean;
  }> = [];
  const seenLabels = new Set<string>();

  for (const item of props.baseInfo) {
    if (DEDUPED_BASE_LABELS.has(item.label)) continue;
    const label = item.label === "已付金额" ? "本笔已付金额" : item.label;
    if (seenLabels.has(label)) continue;
    let value = sanitizeOpeningSettlementDisplay(item.value, props.contractCode);
    if (!value) continue;
    let hasInvoiceConflict = false;
    if (label === "发票要求") {
      const resolved = resolveInvoiceRequirementLabel(value, agreementText.value);
      value = resolved.label;
      hasInvoiceConflict = resolved.hasConflict;
    }
    const isLong =
      label.includes("付款约定") ||
      label.includes("付款事项") ||
      label.includes("金额计算说明") ||
      label.includes("预付") ||
      value.length > 48;
    seenLabels.add(label);
    result.push({
      label,
      value,
      wide: isLong,
      multiline: label.includes("付款约定") || label.includes("说明") || label.includes("事项"),
      hasInvoiceConflict
    });
  }

  const extraMatter = props.paymentMatter?.trim();
  if (extraMatter && !seenLabels.has("本次付款事项") && !seenLabels.has("付款事由")) {
    result.push({
      label: "付款事由",
      value: extraMatter,
      wide: true,
      multiline: true,
      hasInvoiceConflict: false
    });
  }

  const extraCalc = props.amountCalculationExplanation?.trim();
  if (extraCalc && !seenLabels.has("金额计算说明")) {
    result.push({
      label: "金额计算说明",
      value: extraCalc,
      wide: true,
      multiline: true,
      hasInvoiceConflict: false
    });
  }

  return result;
});
</script>

<style scoped>
.payment-core-card {
  display: grid;
  gap: var(--jg-space-lg);
  overflow: hidden;
}

.payment-core-card__head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
}

.payment-core-card__tags {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-xs);
}

.payment-parties {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-md);
}

.payment-party-box {
  display: grid;
  align-content: start;
  gap: var(--jg-space-sm);
  min-width: 0;
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
}

.payment-party-box h3 {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold);
}

.payment-party-facts {
  display: grid;
  gap: var(--jg-space-sm);
  margin: 0;
}

.payment-party-facts > div {
  display: grid;
  grid-template-columns: 76px minmax(0, 1fr);
  gap: var(--jg-space-sm);
  align-items: baseline;
}

.payment-party-facts dt {
  color: var(--jg-color-text-muted);
  font-size: var(--jg-font-size-meta);
}

.payment-party-facts dd {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
  overflow-wrap: anywhere;
}

.payment-core-grid__wide {
  grid-column: 1 / -1;
}

.payment-agreement-text {
  white-space: pre-wrap;
}

@media (max-width: 767px) {
  .payment-parties {
    grid-template-columns: minmax(0, 1fr);
  }

  .payment-party-facts > div {
    grid-template-columns: minmax(0, 1fr);
    gap: var(--jg-space-xs);
  }

  .meta-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
