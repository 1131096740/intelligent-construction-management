<script setup lang="ts">
import { computed } from "vue";
import type { BusinessEntryDraftPayload, BusinessEntrySceneDefinition } from "@jiangkong/shared-domain";
import BusinessEntryForm from "../../../components/BusinessEntryForm.vue";

type PayeeFields = { payeeName: string; payeeAccountName: string; payeeBankName: string; payeeBankAccount: string };
const props = defineProps<{ definition: BusinessEntrySceneDefinition; modelValue: PayeeFields; isIncidental?: boolean; payeeNameError?: string }>();
const emit = defineEmits<{ "update:modelValue": [value: PayeeFields] }>();
function resolvePayeeFieldHint(key: string): string | undefined {
  if (key === "payeeName") {
    return props.isIncidental
      ? "必填：填写实际收款人或收款单位名称"
      : "实际收款人或收款单位名称（普通报销可留空）";
  }
  if (key === "payeeAccountName") {
    return "银行卡户名或对公账户名称";
  }
  if (key === "payeeBankName") {
    return "例如：中国建设银行贵阳某支行";
  }
  if (key === "payeeBankAccount") {
    return "填写完整银行卡号或对公账号";
  }
  return undefined;
}
const definition = computed(() => ({
  ...props.definition,
  name: "费用收款",
  fields: props.definition.fields.filter((field) => field.scope === "header"
    && ["payeeName", "payeeAccountName", "payeeBankName", "payeeBankAccount"].includes(field.key))
    .map((field) => {
      const formHint = resolvePayeeFieldHint(field.key);
      return {
        ...field,
        ...(field.key === "payeeName" && props.isIncidental ? { required: true } : {}),
        ...(formHint ? { display: { ...field.display, formHint } } : {})
      };
    })
}));
const draft = computed<BusinessEntryDraftPayload>({
  get: () => ({ sceneKey: definition.value.key, definitionVersion: definition.value.version, values: { ...props.modelValue } }),
  set: (value) => emit("update:modelValue", {
    payeeName: String(value.values.payeeName ?? ""),
    payeeAccountName: String(value.values.payeeAccountName ?? ""),
    payeeBankName: String(value.values.payeeBankName ?? ""),
    payeeBankAccount: String(value.values.payeeBankAccount ?? "")
  })
});
</script>

<template>
  <div class="expense-claim-payee-fields">
    <p class="expense-claim-payee-fields__hint">
      「收款对象」指实际收款人或收款单位；「收款账户名称」指银行卡户名或对公户名。普通报销若只填了收款户名，审批单和出纳付款也会自动识别该户名为收款方。
    </p>
    <BusinessEntryForm
      v-model="draft"
      :definition="definition"
      :errors="payeeNameError ? [{ fieldKey: 'payeeName', message: payeeNameError }] : []"
    />
  </div>
</template>

<style scoped>
.expense-claim-payee-fields {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
}

.expense-claim-payee-fields__hint {
  margin: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-body);
}
</style>
