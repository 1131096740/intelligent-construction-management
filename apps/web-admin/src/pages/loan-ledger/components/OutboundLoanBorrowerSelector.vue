<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type {
  OutboundLoanBorrowerKind,
  OutboundLoanBorrowerSuggestion,
  OutboundLoanOptionsResponse
} from "../../../api/outbound-loan.api";
import JgBusinessHelp from "../../../components/JgBusinessHelp.vue";
import JgBusinessRecordLink from "../../../components/JgBusinessRecordLink.vue";

const props = withDefaults(
  defineProps<{
    borrowerKind: OutboundLoanBorrowerKind | "";
    borrowerBusinessPartyId: string;
    borrowerUserId: string;
    borrowerName: string;
    options: OutboundLoanOptionsResponse | null;
    disabled?: boolean;
  }>(),
  {
    disabled: false
  }
);

const emit = defineEmits<{
  "update:borrowerKind": [value: OutboundLoanBorrowerKind | ""];
  "update:borrowerBusinessPartyId": [value: string];
  "update:borrowerUserId": [value: string];
  "update:borrowerName": [value: string];
}>();

const isEmployeeLoan = ref(Boolean(props.borrowerUserId));

watch(
  () => props.borrowerUserId,
  (next) => {
    if (next) isEmployeeLoan.value = true;
  }
);

watch(
  () => props.borrowerKind,
  (next) => {
    if (next !== "person") {
      isEmployeeLoan.value = false;
    }
  }
);

const borrowerKindOptions: Array<{ label: string; value: OutboundLoanBorrowerKind }> = [
  { label: "外部个人 / 包工头 / 员工个人借款", value: "person" },
  { label: "外部单位 / 合作方 / 供应商", value: "other" },
  { label: "施工企业", value: "construction_enterprise" }
];

const constructionEnterpriseOptions = computed(() =>
  (props.options?.constructionEnterprises ?? []).map((item) => ({
    label: item.name,
    value: item.id
  }))
);

const employeeOptions = computed(() =>
  (props.options?.employees ?? []).map((item) => ({
    label: item.phone ? `${item.name}（${item.phone}）` : item.name,
    value: item.id,
    name: item.name
  }))
);

const borrowerSuggestions = computed<OutboundLoanBorrowerSuggestion[]>(() => {
  if (props.borrowerKind !== "person" && props.borrowerKind !== "other") return [];
  return (props.options?.existingBorrowers ?? []).filter(
    (item) => item.borrowerKind === props.borrowerKind
  );
});

const borrowerNameSuggestionOptions = computed(() => {
  const seen = new Set<string>();
  const names: string[] = [];
  for (const item of borrowerSuggestions.value) {
    const trimmed = item.borrowerName.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      names.push(trimmed);
    }
  }
  return names;
});

function onKindChange(val: unknown) {
  const next = (typeof val === "string" ? val : "") as OutboundLoanBorrowerKind | "";
  emit("update:borrowerKind", next);
  emit("update:borrowerBusinessPartyId", "");
  emit("update:borrowerUserId", "");
  emit("update:borrowerName", "");
  isEmployeeLoan.value = false;
}

function onEmployeeToggle(checked: boolean) {
  isEmployeeLoan.value = checked;
  emit("update:borrowerUserId", "");
  emit("update:borrowerName", "");
}

function onEmployeeSelect(val: unknown) {
  const userId = typeof val === "string" ? val : "";
  emit("update:borrowerUserId", userId);
  const matched = props.options?.employees.find((item) => item.id === userId);
  emit("update:borrowerName", matched?.name ?? "");
}

function onEnterpriseSelect(val: unknown) {
  const partyId = typeof val === "string" ? val : "";
  emit("update:borrowerBusinessPartyId", partyId);
  const matched = props.options?.constructionEnterprises.find((item) => item.id === partyId);
  emit("update:borrowerName", matched?.name ?? "");
}

function onNameInput(val: unknown) {
  const name = typeof val === "string" ? val : String(val ?? "");
  emit("update:borrowerName", name);
  const matched = borrowerSuggestions.value.find((item) => item.borrowerName.trim() === name.trim());
  if (props.borrowerKind === "other") {
    emit("update:borrowerBusinessPartyId", matched?.borrowerBusinessPartyId ?? "");
  }
}
</script>

<template>
  <div class="outbound-loan-borrower-selector">
    <div class="outbound-loan-borrower-selector__grid">
      <div class="outbound-loan-borrower-selector__field">
        <label class="outbound-loan-borrower-selector__label">
          借款人类型（必填）
          <JgBusinessHelp
            title="出借与内部借调边界说明"
            text="我方旗下公司之间互相借钱请走「公司互转台账」，请勿录入对外出借；员工工作备用金（后续靠报销自动冲账）请走「费用与报销工作台」。"
          />
          <JgBusinessRecordLink
            to="/公司互转台账"
            label="前往公司互转台账"
            size="small"
            :new-tab="true"
          />
        </label>
        <t-select
          :value="borrowerKind"
          :options="borrowerKindOptions"
          placeholder="请选择借款人类型"
          :disabled="disabled"
          @change="onKindChange"
        />
      </div>

      <div
        v-if="borrowerKind === 'construction_enterprise'"
        class="outbound-loan-borrower-selector__field"
      >
        <label class="outbound-loan-borrower-selector__label">施工企业（必填）</label>
        <t-select
          :value="borrowerBusinessPartyId"
          :options="constructionEnterpriseOptions"
          filterable
          placeholder="从施工企业资料库选择"
          :disabled="disabled"
          @change="onEnterpriseSelect"
        />
      </div>

      <div
        v-else-if="borrowerKind === 'person'"
        class="outbound-loan-borrower-selector__field"
      >
        <div class="outbound-loan-borrower-selector__label-row">
          <label class="outbound-loan-borrower-selector__label">
            {{ isEmployeeLoan ? "选择在职员工（必填）" : "借款人姓名（必填，支持已有姓名联想防写重）" }}
          </label>
          <t-checkbox
            :checked="isEmployeeLoan"
            :disabled="disabled"
            @change="onEmployeeToggle"
          >
            在职员工个人借款（非报销）
          </t-checkbox>
        </div>

        <t-select
          v-if="isEmployeeLoan"
          :value="borrowerUserId"
          :options="employeeOptions"
          filterable
          placeholder="选择系统内在职员工"
          :disabled="disabled"
          @change="onEmployeeSelect"
        />
        <t-auto-complete
          v-else
          :value="borrowerName"
          :options="borrowerNameSuggestionOptions"
          filterable
          highlight-keyword
          clearable
          placeholder="优先从已有借款人中选择，或直接输入姓名"
          :disabled="disabled"
          @change="onNameInput"
        />
      </div>

      <div
        v-else-if="borrowerKind === 'other'"
        class="outbound-loan-borrower-selector__field"
      >
        <label class="outbound-loan-borrower-selector__label">
          外部单位名称（必填，支持已有单位联想防写重）
        </label>
        <t-auto-complete
          :value="borrowerName"
          :options="borrowerNameSuggestionOptions"
          filterable
          highlight-keyword
          clearable
          placeholder="优先从已有往来单位中选择，或输入外部单位全称"
          :disabled="disabled"
          @change="onNameInput"
        />
      </div>
    </div>
  </div>
</template>

<style scoped>
.outbound-loan-borrower-selector {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-md);
}

.outbound-loan-borrower-selector__grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: var(--jg-space-md);
}

.outbound-loan-borrower-selector__field {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.outbound-loan-borrower-selector__label-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-xs);
}

.outbound-loan-borrower-selector__label {
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
  color: var(--jg-color-text-secondary);
}
</style>
